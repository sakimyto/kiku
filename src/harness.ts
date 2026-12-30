import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parseContractBoundary } from "./contract.ts";
import { resolveProjectSources } from "./project-sources.ts";
import { interactionRepair } from "./root-causes.ts";
import {
  canonicalPath,
  collectSources,
  hasIgnoredDirectorySegment,
  isSupportedUiSourceFile,
  isTestSourcePath,
  isWithin,
} from "./source-walker.ts";
import { runStaticCheck } from "./static-check.ts";
import type { BrowserEngine, KikuOracleReport, OracleViolation, StaticDiagnostic } from "./types.ts";
import { KIKU_PACKAGE_NAME } from "./version.ts";

export type HarnessClient = "claude" | "cursor" | "codex";
export type HarnessTarget = HarnessClient | "all";
export type HookEvent = "post-edit" | "stop";

export const HARNESS_CLIENTS: readonly HarnessClient[] = ["claude", "cursor", "codex"];
export const MAX_HOOK_STDIN_BYTES = 2 * 1024 * 1024;
export const MAX_HOOK_CONFIG_BYTES = 1024 * 1024;
export const MAX_HOOK_FEEDBACK_CHARS = 1500;

const CONTROL_OR_SPACE_RE = /[\x00-\x20\x7f\s]/;
const SHELL_META_RE = /['"`\\%;$|<>(){}!*~]/;
const NON_PRINTABLE_ASCII_RE = /[^\x21-\x7e]/;
const NORMALIZED_LOOPBACK_URL_RE =
  /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?:\/[A-Za-z0-9._/@:+-]*)?(?:\?[A-Za-z0-9._/@:+&=-]*)?$/;

export interface WriteHarnessOptions {
  readonly preserveExistingUrl?: boolean;
  readonly url?: string;
  readonly strictPolicy?: boolean;
  readonly force?: boolean;
}

export interface WriteHarnessResult {
  readonly clients: readonly HarnessClient[];
  readonly installedClients: readonly HarnessClient[];
  readonly refusedClients: readonly HarnessClient[];
  readonly createdFiles: readonly string[];
  readonly updatedFiles: readonly string[];
  readonly skippedFiles: readonly string[];
  readonly url?: string;
}

export interface EvaluateAgentHookOptions {
  readonly client: HarnessClient;
  readonly event: HookEvent;
  readonly cwd?: string;
  readonly target?: string;
  readonly payload?: Record<string, unknown>;
  readonly rawStdin?: string;
  readonly stdinTruncated?: boolean;
  readonly contractPath?: string;
  readonly designMdPath?: string;
  readonly themeCssPath?: string;
  readonly tokensJsonPath?: string;
  readonly strictPolicy?: boolean;
  readonly includeTests?: boolean;
  readonly url?: string;
  readonly budgetMs?: number;
  readonly maxLoops?: number;
  readonly browser?: BrowserEngine;
  readonly emulateIPhone?: boolean;
}

export interface HookEvaluationResult {
  readonly output: Record<string, unknown>;
  readonly blocked: boolean;
  readonly staticErrorCount: number;
  readonly liveErrorCount: number;
  readonly filesChecked: number;
  readonly skippedReason?: string;
  readonly stderrNote?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function sanitizeNormalizedOriginPathname(raw: string, parsed: URL): string {
  const pathname = parsed.pathname === "/" && !raw.endsWith("/") && !parsed.search ? "" : parsed.pathname;
  return `${parsed.origin}${pathname}${parsed.search}`;
}

/** Validate and normalize a strict loopback http(s) URL safe for SSRF-free CLI/hook embedding. */
export function validateLoopbackHarnessUrl(raw: string): string {
  if (
    typeof raw !== "string" ||
    raw.length === 0 ||
    raw !== raw.trim() ||
    CONTROL_OR_SPACE_RE.test(raw) ||
    SHELL_META_RE.test(raw) ||
    NON_PRINTABLE_ASCII_RE.test(raw)
  ) {
    throw new Error(
      "Harness --url must be a clean loopback URL (http(s)://localhost, 127.0.0.1, or [::1]) without spaces, quotes, or shell metacharacters"
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid harness --url: ${raw}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Harness --url must use http or https: ${raw}`);
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("Harness --url must not contain credentials");
  }
  if (parsed.hash !== "") {
    throw new Error("Harness --url must not contain a URL fragment (#...)");
  }
  if (parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1" && parsed.hostname !== "[::1]") {
    throw new Error(
      `Harness --url must target a loopback host (localhost, 127.0.0.1, or [::1]), got: ${parsed.hostname}`
    );
  }
  if (parsed.port !== "") {
    const portNum = Number(parsed.port);
    if (!/^\d{1,5}$/.test(parsed.port) || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new Error(`Invalid port in harness --url: ${parsed.port}`);
    }
  }

  const normalized = sanitizeNormalizedOriginPathname(raw, parsed);
  if (!NORMALIZED_LOOPBACK_URL_RE.test(normalized)) {
    throw new Error(`Harness --url contains unsupported characters: ${normalized}`);
  }
  return normalized;
}

export function validateHookLiveOptions(
  { event, url, browser, emulateIPhone }: Pick<EvaluateAgentHookOptions, "event" | "url" | "browser" | "emulateIPhone">
): string | undefined {
  if (emulateIPhone && (event !== "stop" || !url || (browser !== undefined && browser !== "chromium"))) {
    throw new Error("hook --emulate-iphone requires the stop event, a loopback --url and Chromium");
  }
  if (url === undefined) return undefined;
  if (event !== "stop") throw new Error("hook --url is only supported with the stop event");
  return validateLoopbackHarnessUrl(url);
}

/** Build the deterministic CLI command string installed into agent hook configs. */
export function buildHarnessHookCommand(
  client: HarnessClient,
  event: HookEvent,
  options: { readonly url?: string; readonly strictPolicy?: boolean } = {}
): string {
  const parts: string[] = [];
  if (event === "stop" && options.url !== undefined) {
    const normalizedUrl = validateLoopbackHarnessUrl(options.url);
    parts.push(
      "npx",
      "-y",
      "-p",
      KIKU_PACKAGE_NAME,
      "-p",
      "playwright-core",
      "kiku",
      "hook",
      client,
      event,
      "--url",
      `"${normalizedUrl}"`
    );
  } else {
    parts.push("npx", "-y", KIKU_PACKAGE_NAME, "hook", client, event);
  }
  if (options.strictPolicy) parts.push("--strict-policy");
  return parts.join(" ");
}

/** Identify whether a configured hook command is an unmodified kiku-managed hook command. */
function parseKikuHookCommand(command: unknown, client: HarnessClient, event: HookEvent): { url?: string } | null {
  if (typeof command !== "string") return null;
  const trimmed = command.trim();
  if (/[;|`$<>()\r\n\\]/.test(trimmed)) return null;
  const prefix = "(?:npx\\s+(?:-y\\s+)?(?:-p\\s+@sakimyto\\/kiku\\s+-p\\s+playwright-core\\s+kiku|@sakimyto\\/kiku|kiku)|kiku)";
  const urlPart = event === "stop" ? '(?:\\s+--url\\s+(?:"([^"\\s\']+)"|([^\\s"\'&]+)))?' : "";
  const match = new RegExp(`^${prefix}\\s+hook\\s+${client}\\s+${event}${urlPart}(?:\\s+--strict-policy)?$`).exec(trimmed);
  if (!match) return null;
  const rawUrl = match[1] ?? match[2];
  if (rawUrl === undefined) return {};
  try {
    return { url: validateLoopbackHarnessUrl(rawUrl) };
  } catch {
    return null;
  }
}

export function isKikuHookCommand(command: unknown, client: HarnessClient, event: HookEvent): boolean {
  return parseKikuHookCommand(command, client, event) !== null;
}

function existingStopHook(config: Record<string, unknown>, client: HarnessClient): { url?: string } | undefined {
  const hooks = ownProp(config, "hooks");
  if (!isPlainObject(hooks)) return;
  const rules = ownProp(hooks, client === "cursor" ? "stop" : "Stop");
  if (!Array.isArray(rules)) return;
  for (const rule of rules) {
    if (!isPlainObject(rule)) continue;
    const entries = client === "cursor" ? [rule] : ownProp(rule, "hooks");
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (!isPlainObject(entry)) continue;
      const parsed = parseKikuHookCommand(ownProp(entry, "command"), client, "stop");
      if (parsed) return parsed;
    }
  }
}

function matcherCoversRequired(existingMatcher: unknown, requiredMatcher: string): boolean {
  if (typeof existingMatcher !== "string") return false;
  const trimmed = existingMatcher.trim();
  if (!trimmed) return false;
  if (trimmed === "*" || trimmed === ".*") return true;
  const existingBranches = new Set(
    trimmed
      .split("|")
      .map((part) => part.trim())
      .filter(Boolean)
  );
  return requiredMatcher
    .split("|")
    .map((part) => part.trim())
    .filter(Boolean)
    .every((tok) => existingBranches.has(tok));
}

function mergeRuleHookEventArray(
  existingRawList: unknown,
  relPath: string,
  client: HarnessClient,
  event: HookEvent,
  matcher: string | undefined,
  desiredEntry: { readonly type: "command"; readonly command: string; readonly timeout: number }
): Record<string, unknown>[] {
  if (existingRawList !== undefined && !Array.isArray(existingRawList)) {
    throw new Error(`Invalid hooks entry in ${relPath} for ${client} ${event}: expected array`);
  }
  const rules = existingRawList ? [...existingRawList] : [];
  const outRules: Record<string, unknown>[] = [];
  let insertedOrUpdated = false;

  for (const rule of rules) {
    if (!isPlainObject(rule)) {
      throw new Error(`Invalid hook rule object in ${relPath} for ${client} ${event}`);
    }
    const ruleMatcher = ownProp(rule, "matcher");
    if (ruleMatcher !== undefined && typeof ruleMatcher !== "string") {
      throw new Error(`Invalid hook matcher in ${relPath} for ${client} ${event}: expected string`);
    }
    const ruleHooks = ownProp(rule, "hooks");
    if (!Array.isArray(ruleHooks)) {
      throw new Error(`Invalid nested hooks array in ${relPath} for ${client} ${event}`);
    }

    for (const h of ruleHooks) {
      if (!isPlainObject(h)) {
        throw new Error(`Invalid hook entry in ${relPath} for ${client} ${event}: expected object`);
      }
      const hType = ownProp(h, "type");
      if (hType !== undefined && (typeof hType !== "string" || hType.trim().length === 0)) {
        throw new Error(`Invalid hook type in ${relPath} for ${client} ${event}`);
      }
      const hCommand = ownProp(h, "command");
      if (hCommand !== undefined && (typeof hCommand !== "string" || hCommand.trim().length === 0)) {
        throw new Error(`Invalid hook command in ${relPath} for ${client} ${event}`);
      }
      if ((hType === undefined || hType === "command") && (typeof hCommand !== "string" || hCommand.trim().length === 0)) {
        throw new Error(`Missing hook command in ${relPath} for ${client} ${event}`);
      }
      const hTimeout = ownProp(h, "timeout");
      if (hTimeout !== undefined && (typeof hTimeout !== "number" || !Number.isFinite(hTimeout) || hTimeout <= 0)) {
        throw new Error(`Invalid hook timeout in ${relPath} for ${client} ${event}`);
      }
    }

    const ruleHasOther = ruleHooks.some(
      (h) => !isKikuHookCommand(ownProp(h as Record<string, unknown>, "command"), client, event)
    );
    const ruleCompatible =
      matcher !== undefined
        ? !ruleHasOther || matcherCoversRequired(ruleMatcher, matcher)
        : !ruleHasOther || ruleMatcher === undefined;

    const nextHooks: Record<string, unknown>[] = [];
    let ruleHadKiku = false;
    let ruleKeptOther = false;
    for (const h of ruleHooks as Record<string, unknown>[]) {
      if (isKikuHookCommand(ownProp(h, "command"), client, event)) {
        ruleHadKiku = true;
        if (ruleCompatible && !insertedOrUpdated) {
          nextHooks.push({ ...h, ...desiredEntry });
          insertedOrUpdated = true;
        }
      } else {
        ruleKeptOther = true;
        nextHooks.push({ ...h });
      }
    }

    if (!ruleHadKiku || ruleKeptOther || nextHooks.length > 0) {
      const nextRule: Record<string, unknown> = { ...rule, hooks: nextHooks };
      if (ruleHadKiku && !ruleKeptOther) {
        if (matcher) {
          nextRule.matcher = matcher;
        } else {
          delete nextRule.matcher;
        }
      }
      outRules.push(nextRule);
    }
  }

  if (!insertedOrUpdated) {
    outRules.push(
      matcher
        ? { matcher, hooks: [{ ...desiredEntry }] }
        : { hooks: [{ ...desiredEntry }] }
    );
  }
  return outRules;
}

function mergeCursorHookArray(
  existingRawList: unknown,
  relPath: string,
  event: HookEvent,
  desiredEntry: { readonly command: string; readonly timeout: number; readonly loop_limit?: number }
): Record<string, unknown>[] {
  if (existingRawList !== undefined && !Array.isArray(existingRawList)) {
    throw new Error(`Invalid hooks array in ${relPath} for cursor ${event}`);
  }
  const list = existingRawList ? [...existingRawList] : [];
  const out: Record<string, unknown>[] = [];
  let insertedOrUpdated = false;

  for (const entry of list) {
    if (!isPlainObject(entry)) {
      throw new Error(`Invalid hook entry in ${relPath} for cursor ${event}`);
    }
    const entryCommand = ownProp(entry, "command");
    if (typeof entryCommand !== "string" || entryCommand.trim().length === 0) {
      throw new Error(`Invalid hook command in ${relPath} for cursor ${event}`);
    }
    const entryTimeout = ownProp(entry, "timeout");
    if (entryTimeout !== undefined && (typeof entryTimeout !== "number" || !Number.isFinite(entryTimeout) || entryTimeout <= 0)) {
      throw new Error(`Invalid hook timeout in ${relPath} for cursor ${event}`);
    }
    if (isKikuHookCommand(entryCommand, "cursor", event)) {
      if (!insertedOrUpdated) {
        out.push({ ...entry, ...desiredEntry });
        insertedOrUpdated = true;
      }
    } else {
      out.push({ ...entry });
    }
  }

  if (!insertedOrUpdated) {
    out.push({ ...desiredEntry });
  }
  return out;
}

function hasInternalSymlinkOrEscape(absDir: string, canonDir: string, outPath: string): boolean {
  for (let current = outPath; current !== absDir; current = dirname(current)) {
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
      return true;
    }
    const parent = dirname(current);
    if (parent === current) break;
  }
  return !isWithin(canonDir, canonicalPath(outPath));
}

function mergeHarnessConfig(
  client: HarnessClient,
  relPath: string,
  existingObj: Record<string, unknown>,
  options: { readonly url?: string; readonly strictPolicy?: boolean }
): Record<string, unknown> {
  const postEditCmd = buildHarnessHookCommand(client, "post-edit", { strictPolicy: options.strictPolicy });
  const stopCmd = buildHarnessHookCommand(client, "stop", {
    url: options.url,
    strictPolicy: options.strictPolicy,
  });
  const stopTimeout = options.url ? 45 : 30;

  const existingHooksRaw = ownProp(existingObj, "hooks");
  if (existingHooksRaw !== undefined && !isPlainObject(existingHooksRaw)) {
    throw new Error(`Invalid "hooks" object in ${relPath}`);
  }
  const existingHooks: Record<string, unknown> = existingHooksRaw ? { ...existingHooksRaw } : {};

  if (client === "cursor") {
    const version = ownProp(existingObj, "version");
    if (version !== undefined && version !== 1) {
      throw new Error(`Unsupported Cursor hooks version in ${relPath}: expected 1, got ${String(version)}`);
    }
    return {
      ...existingObj,
      version: 1,
      hooks: {
        ...existingHooks,
        afterFileEdit: mergeCursorHookArray(ownProp(existingHooks, "afterFileEdit"), relPath, "post-edit", {
          command: postEditCmd,
          timeout: 15,
        }),
        stop: mergeCursorHookArray(ownProp(existingHooks, "stop"), relPath, "stop", {
          command: stopCmd,
          timeout: stopTimeout,
          loop_limit: 3,
        }),
      },
    };
  }

  const matcher = client === "claude" ? "Write|Edit|MultiEdit" : "apply_patch|Write|Edit";
  return {
    ...existingObj,
    hooks: {
      ...existingHooks,
      PostToolUse: mergeRuleHookEventArray(ownProp(existingHooks, "PostToolUse"), relPath, client, "post-edit", matcher, {
        type: "command",
        command: postEditCmd,
        timeout: 15,
      }),
      Stop: mergeRuleHookEventArray(ownProp(existingHooks, "Stop"), relPath, client, "stop", undefined, {
        type: "command",
        command: stopCmd,
        timeout: stopTimeout,
      }),
    },
  };
}

interface PlannedHarnessAction {
  readonly client: HarnessClient;
  readonly outPath: string;
  readonly status: "create" | "update" | "unchanged" | "refused";
  readonly content?: string;
  readonly mode?: number;
}

interface HarnessPlan {
  readonly absDir: string;
  readonly actions: readonly PlannedHarnessAction[];
  readonly summary: WriteHarnessResult;
}

function buildHarnessPlan(
  dir: string,
  target: HarnessTarget,
  options: WriteHarnessOptions = {}
): HarnessPlan {
  const normalizedUrl = options.url !== undefined ? validateLoopbackHarnessUrl(options.url) : undefined;
  const clients: readonly HarnessClient[] = target === "all" ? [...HARNESS_CLIENTS] : [target];
  const absDir = resolve(dir);
  const canonDir = canonicalPath(absDir);

  const relPathByClient: Record<HarnessClient, string> = {
    claude: join(".claude", "settings.json"),
    cursor: join(".cursor", "hooks.json"),
    codex: join(".codex", "hooks.json"),
  };

  const actions: PlannedHarnessAction[] = [];
  const installedUrls = new Set<string | undefined>();
  const installedClients: HarnessClient[] = [];
  const refusedClients: HarnessClient[] = [];
  const createdFiles: string[] = [];
  const updatedFiles: string[] = [];
  const skippedFiles: string[] = [];

  for (const client of clients) {
    const relPath = relPathByClient[client];
    const outPath = join(absDir, relPath);

    if (hasInternalSymlinkOrEscape(absDir, canonDir, outPath)) {
      actions.push({ client, outPath, status: "refused" });
      refusedClients.push(client);
      skippedFiles.push(outPath);
      continue;
    }

    for (let parentDir = dirname(outPath); parentDir !== absDir; parentDir = dirname(parentDir)) {
      const parentStat = lstatSync(parentDir, { throwIfNoEntry: false });
      if (parentStat && !parentStat.isDirectory()) {
        throw new Error(`Expected directory for hook config at ${relative(absDir, parentDir) || parentDir}`);
      }
      const nextParent = dirname(parentDir);
      if (nextParent === parentDir) break;
    }

    const stat = lstatSync(outPath, { throwIfNoEntry: false });
    if (stat) {
      if (!stat.isFile()) {
        throw new Error(`Refusing to overwrite non-regular hook config at ${relPath}`);
      }
      if (stat.nlink > 1) {
        actions.push({ client, outPath, status: "refused" });
        refusedClients.push(client);
        skippedFiles.push(outPath);
        continue;
      }
      if (stat.size > MAX_HOOK_CONFIG_BYTES) {
        throw new Error(`Existing hook config ${relPath} exceeds ${MAX_HOOK_CONFIG_BYTES} bytes`);
      }

      const existingRaw = readFileSync(outPath, "utf8");
      let merged: Record<string, unknown>;
      let url = normalizedUrl;
      try {
        const parsed: unknown = JSON.parse(existingRaw);
        if (!isPlainObject(parsed)) {
          throw new Error("root must be a JSON object");
        }
        const existing = options.preserveExistingUrl ? existingStopHook(parsed, client) : undefined;
        if (existing) url = existing.url;
        merged = mergeHarnessConfig(client, relPath, parsed, {
          url,
          strictPolicy: options.strictPolicy,
        });
      } catch (err) {
        if (!options.force) {
          const msg = err instanceof Error ? err.message : String(err);
          throw new Error(`Cannot safely merge kiku hooks into ${relPath}: ${msg}. Re-run with --force to replace.`);
        }
        merged = mergeHarnessConfig(client, relPath, {}, {
          url,
          strictPolicy: options.strictPolicy,
        });
      }

      const nextRaw = JSON.stringify(merged, null, 2) + "\n";
      installedClients.push(client);
      installedUrls.add(url);
      if (nextRaw === existingRaw) {
        actions.push({ client, outPath, status: "unchanged" });
        skippedFiles.push(outPath);
        continue;
      }
      actions.push({ client, outPath, status: "update", content: nextRaw, mode: stat.mode & 0o777 });
      updatedFiles.push(outPath);
      continue;
    }

    const merged = mergeHarnessConfig(client, relPath, {}, {
      url: normalizedUrl,
      strictPolicy: options.strictPolicy,
    });
    const nextRaw = JSON.stringify(merged, null, 2) + "\n";
    actions.push({ client, outPath, status: "create", content: nextRaw });
    installedClients.push(client);
    installedUrls.add(normalizedUrl);
    createdFiles.push(outPath);
  }

  const url = installedUrls.size === 1 ? [...installedUrls][0] : normalizedUrl;
  return {
    absDir,
    actions,
    summary: {
      clients,
      installedClients,
      refusedClients,
      createdFiles,
      updatedFiles,
      skippedFiles,
      ...(url ? { url } : {}),
    },
  };
}

/** Validate existing hook files and compute planned writes without mutating the workspace. */
export function planHarnessFiles(
  dir: string,
  target: HarnessTarget,
  options: WriteHarnessOptions = {}
): WriteHarnessResult {
  return buildHarnessPlan(dir, target, options).summary;
}

/**
 * Write or idempotently merge kiku lifecycle hook configurations for Claude Code,
 * Cursor, and Codex CLI without clobbering existing settings or following symlinks/hardlinks.
 */
export function writeHarnessFiles(
  dir: string,
  target: HarnessTarget,
  options: WriteHarnessOptions = {}
): WriteHarnessResult {
  const plan = buildHarnessPlan(dir, target, options);
  const writes = plan.actions.filter((a) => a.status === "create" || a.status === "update");
  if (writes.length > 0) {
    mkdirSync(plan.absDir, { recursive: true });
  }

  for (const action of writes) {
    if (action.status === "create") {
      mkdirSync(dirname(action.outPath), { recursive: true });
      writeFileSync(action.outPath, action.content!, { flag: "wx" });
      continue;
    }
    const tmpPath = join(dirname(action.outPath), `.kiku-hook-${process.pid}-${randomUUID().slice(0, 8)}.tmp`);
    try {
      writeFileSync(tmpPath, action.content!, { flag: "wx", mode: action.mode ?? 0o600 });
      if (process.platform !== "win32" && action.mode !== undefined) {
        chmodSync(tmpPath, action.mode);
      }
      renameSync(tmpPath, action.outPath);
    } catch (err) {
      try {
        unlinkSync(tmpPath);
      } catch {
        // ignore cleanup failure
      }
      throw err;
    }
  }

  return plan.summary;
}

/** Bound stdin reads for lifecycle hooks to prevent unbounded memory consumption. */
export async function readHookStdin(
  stream: NodeJS.ReadableStream,
  maxBytes = MAX_HOOK_STDIN_BYTES
): Promise<{ readonly raw: string; readonly truncated: boolean }> {
  if ((stream as { isTTY?: boolean }).isTTY) {
    return { raw: "", truncated: false };
  }
  return await new Promise((resolvePromise, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const cleanup = () => {
      stream.removeListener("data", onData);
      stream.removeListener("end", onEnd);
      stream.removeListener("error", onError);
    };

    const finish = (result: { readonly raw: string; readonly truncated: boolean }) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise(result);
    };

    const onData = (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        chunks.length = 0;
        (stream as { pause?: () => void }).pause?.();
        finish({ raw: "", truncated: true });
        return;
      }
      chunks.push(buf);
    };

    const onEnd = () => {
      finish({ raw: Buffer.concat(chunks, totalBytes).toString("utf8"), truncated: false });
    };

    const onError = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    stream.on("data", onData);
    stream.once("end", onEnd);
    stream.once("error", onError);
  });
}

function pushPathCandidate(seen: Set<string>, out: string[], raw: unknown): void {
  if (typeof raw !== "string") return;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\0") || seen.has(trimmed)) return;
  seen.add(trimmed);
  out.push(trimmed);
}

function extractPatchPaths(patchText: string, seen: Set<string>, out: string[]): void {
  if (!patchText.includes("*** ")) return;
  for (const re of [/^\*\*\* (?:Update|Add) File:\s*([^\r\n]+?)\s*$/gm, /^\*\*\* Move to:\s*([^\r\n]+?)\s*$/gm]) {
    for (const match of patchText.matchAll(re)) {
      pushPathCandidate(seen, out, match[1]);
    }
  }
}

/** Extract edited file paths from Claude Code, Cursor, or Codex CLI hook JSON payloads. */
export function extractEditedPaths(client: HarnessClient, payload: Record<string, unknown>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  pushPathCandidate(seen, out, ownProp(payload, "file_path"));
  pushPathCandidate(seen, out, ownProp(payload, "filePath"));

  const toolInput = ownProp(payload, "tool_input");
  if (isPlainObject(toolInput)) {
    pushPathCandidate(seen, out, ownProp(toolInput, "file_path"));
    pushPathCandidate(seen, out, ownProp(toolInput, "path"));
    const edits = ownProp(toolInput, "edits");
    if (Array.isArray(edits)) {
      for (const edit of edits) {
        if (!isPlainObject(edit)) continue;
        pushPathCandidate(seen, out, ownProp(edit, "file_path"));
        pushPathCandidate(seen, out, ownProp(edit, "path"));
      }
    }
  }

  const toolResponse = ownProp(payload, "tool_response");
  if (isPlainObject(toolResponse)) {
    pushPathCandidate(seen, out, ownProp(toolResponse, "filePath"));
    pushPathCandidate(seen, out, ownProp(toolResponse, "file_path"));
  }

  const rawToolName = ownProp(payload, "tool_name");
  const toolName = typeof rawToolName === "string" && rawToolName.trim().length > 0 ? rawToolName.trim() : undefined;
  const isApplyPatchTool = toolName === "apply_patch";
  const hasExplicitNonPatchTool = toolName !== undefined && !isApplyPatchTool;

  const patchText = ownProp(payload, "patch");
  const toolInputPatch = isPlainObject(toolInput) ? ownProp(toolInput, "patch") : undefined;
  for (const explicitPatch of [patchText, toolInputPatch]) {
    if (typeof explicitPatch === "string") extractPatchPaths(explicitPatch, seen, out);
  }

  if (!hasExplicitNonPatchTool) {
    const toolInputRaw = typeof toolInput === "string" ? toolInput : undefined;
    const toolInputInput = isPlainObject(toolInput) ? ownProp(toolInput, "input") : undefined;
    const toolInputRawInput = isPlainObject(toolInput) ? ownProp(toolInput, "raw_input") : undefined;
    const toolInputCommand = isPlainObject(toolInput) ? ownProp(toolInput, "command") : undefined;
    for (const candidatePatch of [toolInputRaw, toolInputInput, toolInputRawInput, toolInputCommand]) {
      if (typeof candidatePatch !== "string") continue;
      if (isApplyPatchTool || candidatePatch.trimStart().startsWith("*** Begin Patch")) {
        extractPatchPaths(candidatePatch, seen, out);
      }
    }
  }

  return out;
}

/** Resolve candidate paths strictly within the workspace root and filter to supported UI files. */
export function filterWorkspaceUiFiles(
  projectRoot: string,
  candidates: readonly string[],
  options: { readonly baseDir?: string; readonly includeTests?: boolean } = {}
): string[] {
  const canonicalRoot = canonicalPath(projectRoot);
  let effectiveBase = canonicalRoot;
  if (options.baseDir) {
    const resolvedBase = canonicalPath(resolve(canonicalRoot, options.baseDir));
    if (isWithin(canonicalRoot, resolvedBase)) {
      effectiveBase = resolvedBase;
    }
  }

  const seen = new Set<string>();
  const files: string[] = [];

  for (const candidate of candidates) {
    const trimmed = candidate.trim();
    if (!trimmed || trimmed.includes("\0")) continue;
    const resolved = isAbsolute(trimmed) ? resolve(trimmed) : resolve(effectiveBase, trimmed);
    let real: string;
    try {
      const stat = statSync(resolved);
      if (!stat.isFile()) continue;
      real = canonicalPath(resolved);
    } catch {
      continue;
    }

    if (!isWithin(canonicalRoot, real)) continue;
    const relPosix = relative(canonicalRoot, real).replace(/\\/g, "/");
    if (hasIgnoredDirectorySegment(relPosix, false)) continue;
    if (!isSupportedUiSourceFile(real)) continue;
    if (!options.includeTests && isTestSourcePath(relPosix)) continue;

    if (!seen.has(real)) {
      seen.add(real);
      files.push(real);
    }
  }

  return files;
}

/** Perform a fast TCP loopback check so offline dev servers skip cleanly with 0% false positives. */
export async function isLoopbackServerReachable(url: string, timeoutMs = 500): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const rawHost = parsed.hostname;
  const host = rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost;
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;

  return await new Promise<boolean>((resolvePromise) => {
    let settled = false;
    const finish = (reachable: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeAllListeners();
      socket.on("error", () => {});
      socket.destroy();
      resolvePromise(reachable);
    };

    const socket = createConnection({
      host,
      port,
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: Math.min(250, timeoutMs),
    });

    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

function isNavigationError(err: Error): boolean {
  const msg = err.message;
  return (
    msg.includes("ECONNREFUSED") ||
    msg.includes("ERR_CONNECTION_REFUSED") ||
    msg.includes("ERR_CONNECTION_RESET") ||
    msg.includes("ERR_BLOCKED_BY_CLIENT") ||
    msg.includes("ECONNRESET") ||
    err.name === "RouteNavigationError" ||
    err.constructor?.name === "RouteNavigationError" ||
    msg.startsWith("Could not open ")
  );
}

function truncateInline(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return clean.slice(0, Math.max(0, maxLen - 3)) + "...";
}

function formatStaticErrorLine(d: StaticDiagnostic, cwd: string): string {
  const rel = isAbsolute(d.file) ? (relative(cwd, d.file).replace(/\\/g, "/") || d.file) : d.file.replace(/\\/g, "/");
  const repl =
    d.allowedReplacements && d.allowedReplacements.length > 0
      ? ` (use: ${d.allowedReplacements.slice(0, 2).map((r) => r.token).join(", ")})`
      : "";
  return `- [static] ${d.code} ${rel}:${d.line}:${d.col}: ${truncateInline(d.message, 140)}${repl}`;
}

function formatLiveErrorLine(v: OracleViolation): string {
  const where = v.target.sourceHint ?? v.target.selector;
  const repair = interactionRepair(v) || v.fixHint.suggestedActions[0];
  const action = repair ? ` -> ${truncateInline(repair, 140)}` : "";
  const steps = v.statePath.length ? ` [steps: ${truncateInline(v.statePath.join(" -> "), 60)}]` : "";
  return `- [live] ${v.code} (${v.viewport})${steps} ${truncateInline(where, 60)}: ${truncateInline(v.fixHint.cause, 120)}${action}`;
}

export function formatHookFeedback(
  staticErrors: readonly StaticDiagnostic[],
  liveErrors: readonly OracleViolation[],
  options: { readonly cwd: string; readonly url?: string; readonly emulateIPhone?: boolean; readonly maxChars?: number }
): string {
  const maxChars = options.maxChars ?? MAX_HOOK_FEEDBACK_CHARS;
  const sortedStatic = [...staticErrors].sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.col - b.col || a.code.localeCompare(b.code)
  );
  const sortedLive = [...liveErrors].sort(
    (a, b) =>
      a.viewport.localeCompare(b.viewport) ||
      a.code.localeCompare(b.code) ||
      a.target.selector.localeCompare(b.target.selector) ||
      a.id.localeCompare(b.id)
  );

  const maxShown = 6;
  let takeStatic = sortedStatic.length;
  let takeLive = sortedLive.length;
  if (takeStatic + takeLive > maxShown) {
    if (sortedStatic.length > 0 && sortedLive.length > 0) {
      takeStatic = Math.min(sortedStatic.length, 3);
      takeLive = Math.min(sortedLive.length, maxShown - takeStatic);
      takeStatic = Math.min(sortedStatic.length, maxShown - takeLive);
    } else {
      takeStatic = Math.min(sortedStatic.length, maxShown);
      takeLive = Math.min(sortedLive.length, maxShown);
    }
  }

  const header = `kiku verification failed (${sortedStatic.length} static, ${sortedLive.length} live error(s)):`;
  const touch = options.emulateIPhone || sortedLive.some(v =>
    v.code === "MODAL_SCROLL_BLOCKED" ||
    (v.code === "INVALID_ARIA_STATE" && (v.measured.key === "touch" || v.measured.touchClosed))
  );
  const footer = (sortedLive.length > 0 || touch) && options.url
    ? `Recheck: kiku verify "${options.url}"${touch ? " --emulate-iphone" : ""} --block-mutations always --format compact`
    : "Recheck: npx @sakimyto/kiku check --format pretty";
  const lines = [
    ...sortedStatic.slice(0, takeStatic).map((d) => formatStaticErrorLine(d, options.cwd)),
    ...sortedLive.slice(0, takeLive).map((v) => formatLiveErrorLine(v)),
  ];
  while (true) {
    const hidden = sortedStatic.length + sortedLive.length - lines.length;
    const summary = hidden ? `...and ${hidden} more error(s).\n` : "";
    const tail = summary + footer;
    const body = [header, ...lines].join("\n");
    if (body.length + 1 + tail.length <= maxChars) return body + "\n" + tail;
    if (!lines.length) return tail.length <= maxChars ? tail : footer.slice(0, maxChars);
    lines.pop();
  }
}

function liveProbeNote(report: KikuOracleReport, emulateIPhone = false): string | undefined {
  const notes: string[] = [];
  if (report.partial) {
    const reasons = truncateInline([...new Set(report.partialReasons)].sort().join(", "), 150);
    notes.push(reasons ? `partial verification (${reasons})` : "partial verification");
  }
  if (emulateIPhone) {
    const { skippedTouchModalCount, skippedTouchModals }: KikuOracleReport["summary"] & {
      readonly skippedTouchModals?: number;
    } = report.summary;
    const skipped = skippedTouchModalCount ?? skippedTouchModals ?? 0;
    if (skipped > 0) notes.push(`touch scroll skipped (${skipped})`);
  }
  return notes.length ? `kiku hook: ${notes.join(". ")}.` : undefined;
}

function checkStopLoopGuard(
  client: HarnessClient,
  payload: Record<string, unknown>,
  maxLoops: number
): string | undefined {
  if ((client === "claude" || client === "codex") && ownProp(payload, "stop_hook_active") === true) {
    return "stop-hook-active";
  }
  if (client === "cursor") {
    const status = ownProp(payload, "status");
    if (status !== "completed") {
      return `cursor-status-${typeof status === "string" ? status : "missing"}`;
    }
    const loopCount = ownProp(payload, "loop_count");
    if (typeof loopCount === "number" && (!Number.isFinite(loopCount) || loopCount >= maxLoops)) {
      return "cursor-loop-limit";
    }
  }
  return undefined;
}

/**
 * Evaluate a Claude Code, Cursor, or Codex CLI lifecycle hook (`post-edit` or `stop`)
 * using read-only static checks and an optional loopback real-browser oracle on `stop`.
 */
export async function evaluateAgentHook(options: EvaluateAgentHookOptions): Promise<HookEvaluationResult> {
  const validatedUrl = validateHookLiveOptions(options);
  if (options.stdinTruncated) {
    return {
      output: {},
      blocked: false,
      staticErrorCount: 0,
      liveErrorCount: 0,
      filesChecked: 0,
      skippedReason: "stdin-too-large",
      stderrNote: "kiku hook: stdin payload exceeded size limit; skipping.",
    };
  }

  let payload: Record<string, unknown> = {};
  if (options.payload !== undefined) {
    payload = options.payload;
  } else if (options.rawStdin !== undefined && options.rawStdin.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(options.rawStdin);
      if (!isPlainObject(parsed)) {
        return {
          output: {},
          blocked: false,
          staticErrorCount: 0,
          liveErrorCount: 0,
          filesChecked: 0,
          skippedReason: "invalid-stdin-json",
          stderrNote: "kiku hook: expected JSON object on stdin; skipping.",
        };
      }
      payload = parsed;
    } catch {
      return {
        output: {},
        blocked: false,
        staticErrorCount: 0,
        liveErrorCount: 0,
        filesChecked: 0,
        skippedReason: "invalid-stdin-json",
        stderrNote: "kiku hook: invalid JSON payload on stdin; skipping.",
      };
    }
  }

  if (options.event === "stop") {
    const loopGuardReason = checkStopLoopGuard(options.client, payload, options.maxLoops ?? 3);
    if (loopGuardReason) {
      return {
        output: {},
        blocked: false,
        staticErrorCount: 0,
        liveErrorCount: 0,
        filesChecked: 0,
        skippedReason: loopGuardReason,
      };
    }
  }

  const projectRoot = resolve(options.cwd ?? process.cwd());
  const canonRoot = canonicalPath(projectRoot);
  const rawPayloadCwd = ownProp(payload, "cwd");
  let payloadBaseDir = projectRoot;
  if (typeof rawPayloadCwd === "string" && rawPayloadCwd.trim().length > 0) {
    const resolvedPayloadCwd = resolve(projectRoot, rawPayloadCwd);
    if (isWithin(canonRoot, canonicalPath(resolvedPayloadCwd))) {
      payloadBaseDir = resolvedPayloadCwd;
    }
  }

  let files: string[] = [];
  if (options.event === "post-edit") {
    const candidates = extractEditedPaths(options.client, payload);
    files = filterWorkspaceUiFiles(projectRoot, candidates, {
      baseDir: payloadBaseDir,
      includeTests: options.includeTests,
    });
    if (files.length === 0) {
      return {
        output: {},
        blocked: false,
        staticErrorCount: 0,
        liveErrorCount: 0,
        filesChecked: 0,
        skippedReason: "no-ui-files",
      };
    }
  } else {
    const scanTarget = options.target ? canonicalPath(resolve(projectRoot, options.target)) : canonRoot;
    if (isWithin(canonRoot, scanTarget) && existsSync(scanTarget)) {
      const rawFiles = collectSources([scanTarget], {
        allowAnyRootFile: true,
        excludeTests: !options.includeTests,
        containmentRoot: canonRoot,
      });
      const seenFiles = new Set<string>();
      for (const file of rawFiles) {
        const real = canonicalPath(file);
        if (!isWithin(canonRoot, real)) continue;
        if (!seenFiles.has(real)) {
          seenFiles.add(real);
          files.push(real);
        }
      }
    }
  }

  const safeTarget =
    options.target && isWithin(canonRoot, canonicalPath(resolve(projectRoot, options.target)))
      ? canonicalPath(resolve(projectRoot, options.target))
      : ".";

  const sources = resolveProjectSources({
    cwd: canonRoot,
    target: safeTarget,
    containWithinCwd: true,
    explicit: {
      designMdPath: options.designMdPath ? resolve(projectRoot, options.designMdPath) : undefined,
      themeCssPath: options.themeCssPath ? resolve(projectRoot, options.themeCssPath) : undefined,
      contractPath: options.contractPath ? resolve(projectRoot, options.contractPath) : undefined,
      tokensJsonPath: options.tokensJsonPath ? resolve(projectRoot, options.tokensJsonPath) : undefined,
    },
  });
  const contract = await parseContractBoundary({ ...sources, containmentRoot: canonRoot });
  const enforcePolicy = sources.contractPath !== undefined || Boolean(options.strictPolicy);

  let staticErrors: StaticDiagnostic[] = [];
  if (files.length > 0) {
    const staticResult = runStaticCheck({
      contract,
      files,
      cwd: canonRoot,
      manifestPath: undefined,
      enforcePolicy,
    });
    staticErrors = staticResult.diagnostics.filter((d) => d.severity === "error");
  }

  let liveErrors: OracleViolation[] = [];
  let stderrNote: string | undefined;

  if (options.event === "stop" && validatedUrl) {
    const reachable = await isLoopbackServerReachable(validatedUrl);
    if (!reachable) {
      stderrNote = `kiku hook: local server ${validatedUrl} is not reachable; start your dev server to run live UI state checks.`;
    } else {
      const { KikuOracleEngine } = await import("./oracle.ts");
      const engine = new KikuOracleEngine({ browser: options.browser });
      try {
        const report = await engine.verify({
          url: validatedUrl,
          browser: options.browser,
          contract,
          ...(options.emulateIPhone ? { emulateIPhone: true } : { viewports: ["1280x800", "375x812"] }),
          blockMutations: "always",
          allowRedirects: true,
          loopbackOnly: true,
          timeoutBudgetMs: options.budgetMs ?? 10000,
        });
        liveErrors = report.violations.filter((v) => v.severity === "error");
        stderrNote = liveProbeNote(report, options.emulateIPhone);
      } catch (err) {
        if (!(err instanceof Error)) throw err;
        const msg = err.message;
        if (/Cannot find (?:module|package) ['"]playwright-core['"]|ERR_MODULE_NOT_FOUND.*playwright-core/i.test(msg) ||
            /Executable doesn't exist|download new browsers|npx playwright(?:-core)? install/i.test(msg)) {
          const browser = options.browser ?? "chromium";
          const name = { chromium: "Chromium", firefox: "Firefox", webkit: "WebKit" }[browser];
          stderrNote = `kiku hook: live browser probe skipped (${name} not installed; run "npx playwright-core install ${browser}").`;
        } else if (isNavigationError(err) || /browserType\.launch|Failed to launch|Target page, context or browser has been closed/i.test(msg)) {
          stderrNote = `kiku hook: live browser probe skipped (${truncateInline(msg, 120)}).`;
        } else {
          throw err;
        }
      } finally {
        await engine.close();
      }
    }
  }

  if (staticErrors.length === 0 && liveErrors.length === 0) {
    return {
      output: {},
      blocked: false,
      staticErrorCount: 0,
      liveErrorCount: 0,
      filesChecked: files.length,
      ...(stderrNote ? { stderrNote } : {}),
    };
  }

  const reason = formatHookFeedback(staticErrors, liveErrors, {
    cwd: canonRoot,
    url: validatedUrl,
    emulateIPhone: options.emulateIPhone,
    maxChars: MAX_HOOK_FEEDBACK_CHARS,
  });

  if (options.client === "cursor") {
    if (options.event === "post-edit") {
      return {
        output: {},
        blocked: false,
        staticErrorCount: staticErrors.length,
        liveErrorCount: liveErrors.length,
        filesChecked: files.length,
        stderrNote: reason,
      };
    }
    return {
      output: { followup_message: reason },
      blocked: true,
      staticErrorCount: staticErrors.length,
      liveErrorCount: liveErrors.length,
      filesChecked: files.length,
      ...(stderrNote ? { stderrNote } : {}),
    };
  }

  return {
    output: { decision: "block", reason },
    blocked: true,
    staticErrorCount: staticErrors.length,
    liveErrorCount: liveErrors.length,
    filesChecked: files.length,
    ...(stderrNote ? { stderrNote } : {}),
  };
}
