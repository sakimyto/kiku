#!/usr/bin/env node
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { collectSources, isSourceDirectory } from "./source-walker.ts";
import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { generateAiRules, writeAiRulesFiles, type AiRulesTarget, type InitContractMode } from "./ai-rules.ts";
import { analyzeProject, formatAnalyzePretty } from "./analyze.ts";
import { applyStaticFixes } from "./autofix.ts";
import { generateStandaloneBundle } from "./bundle.ts";
import {
  componentFileName,
  formatComponentCode,
  getCatalogComponentById,
  getCatalogComponents,
  getCatalogSummary,
  type ComponentCodeFormat,
} from "./catalog.ts";
import { analyzeNativeReadiness, emitContractCss, transformSource } from "./compiler.ts";
import { formatCompactContract, parseContractBoundary } from "./contract.ts";
import { diffContracts, formatContractDiffPretty, loadContractFromPath } from "./contract-diff.ts";
import { runDoctor } from "./doctor.ts";
import { exportDtcgTokens } from "./dtcg.ts";
import {
  exportCssVariablesOnly,
  exportFigmaVariablesJson,
  exportTailwindV4ThemeCss,
  exportTypeScriptTokens,
} from "./exporters.ts";
import { formatFiles } from "./format-classes.ts";
import {
  evaluateAgentHook,
  HARNESS_CLIENTS,
  planHarnessFiles,
  readHookStdin,
  validateLoopbackHarnessUrl,
  writeHarnessFiles,
  type EvaluateAgentHookOptions,
  type HarnessClient,
  type HarnessTarget,
  type HookEvent,
} from "./harness.ts";
import { importDesignTokens, type TokenImportFormat } from "./importer.ts";
import { compareCssParity, generateParityReportHtml } from "./parity.ts";
import { generateAccessiblePalette } from "./palette.ts";
import {
  formatAuditCompact,
  formatMultiRouteCompact,
  formatOracleCompact,
  formatStaticCompact,
  formatMultiRoutePretty,
  formatMultiRouteSarif,
  formatOraclePretty,
  formatOracleSarif,
  formatStaticPretty,
  formatStaticSarif,
  type OutputFormat,
} from "./formatters.ts";
import { generatePlaygroundHtml } from "./playground.ts";
import { generateGithubCiWorkflow, type KikuPresetName, scaffoldProject } from "./presets.ts";
import { findContainedContract, resolveProjectSources } from "./project-sources.ts";
import { detectStack } from "./project-stack.ts";
import { generateAuditReportHtml } from "./report-html.ts";
import { generateContractJsonSchema, generateDtcgJsonSchema } from "./schema.ts";
import { withManagedServer } from "./server-runner.ts";
import { runStaticCheck } from "./static-check.ts";
import { generateContractDts } from "./typegen.ts";
import type { BrowserEngine, CompileBackend } from "./types.ts";
import { compileProject } from "./compile-project.ts";
import { watchKikuProject } from "./watch.ts";
import { KIKU_PACKAGE_NAME, KIKU_VERSION } from "./version.ts";

function getFlag(args: readonly string[], name: string): string | undefined {
  const prefix = `${name}=`;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === name) return args[i + 1];
    if (arg.startsWith(prefix)) return arg.slice(prefix.length);
  }
  return undefined;
}

function hasFlag(args: readonly string[], name: string): boolean {
  return args.some(arg => arg === name || arg === `${name}=true`);
}

function valueFlagMatches(args: readonly string[], name: string): string[] {
  return args.filter(arg => arg === name || arg.startsWith(`${name}=`));
}

function parseList(value: string): string[] {
  return value.split(",").map(item => item.trim()).filter(Boolean);
}

function getBrowserFlag(args: readonly string[]): BrowserEngine | undefined {
  const matches = valueFlagMatches(args, "--browser");
  if (matches.length === 0) return undefined;
  const value = getFlag(args, "--browser");
  if (matches.length === 1 && (value === "chromium" || value === "firefox" || value === "webkit")) return value;
  throw new Error("--browser requires one engine: chromium, firefox, or webkit");
}

function verificationExitCode(passed: boolean, partial: boolean): number {
  if (!passed) return 1;
  return partial ? 3 : 0;
}

function parsePositiveIntFlag(args: readonly string[], flag: string, unitLabel = ""): number | undefined {
  if (!valueFlagMatches(args, flag).length) return undefined;
  const inlineArg = args.find((arg) => arg.startsWith(`${flag}=`));
  const raw = inlineArg !== undefined ? inlineArg.slice(flag.length + 1) : getFlag(args, flag);
  const trimmed = raw?.trim() ?? "";
  const parsed = /^[1-9]\d*$/.test(trimmed) ? Number(trimmed) : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${flag} requires a positive integer${unitLabel}`);
  }
  return parsed;
}

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  const curr = new Array<number>(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
      if (curr[j]! < rowMin) rowMin = curr[j]!;
    }
    if (rowMin > 2) return 3;
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j]!;
  }
  return prev[b.length]!;
}

function suggestComponentIds(query: string): string[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const qTokens = q.split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
  const scored: { id: string; score: number }[] = [];
  for (const c of getCatalogComponents()) {
    const id = c.id.toLowerCase();
    const name = c.name.toLowerCase();
    const idParts = id.split("-");
    let score = 0;
    if (id.includes(q)) score = 100 - (id.length - q.length);
    else if (q.length >= 3 && q.includes(id)) score = 80;
    else if (name.includes(q)) score = 70;
    else if (qTokens.length > 0) {
      const hits = qTokens.filter((t) => idParts.some((p) => p.includes(t) || t.includes(p)) || name.includes(t)).length;
      if (hits > 0) score = 40 + hits * 10;
    }
    if (score === 0 && q.length >= 3) {
      const dist = editDistance(q, id);
      if (dist <= 2) score = 30 - dist * 5;
    }
    if (score > 0) scored.push({ id: c.id, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, 3)
    .map((entry) => entry.id);
}

interface HookWorkerRequest {
  readonly token: string;
  readonly options: EvaluateAgentHookOptions;
}

interface HookWorkerReply {
  readonly token: string;
  readonly ok: boolean;
  readonly output?: Record<string, unknown>;
  readonly stderrNote?: string;
  readonly error?: string;
}

interface HookWorkerAck {
  readonly token: string;
  readonly ack: true;
}

async function runHookWorker(expectedParentPid: number): Promise<void> {
  const sendIpc = process.send?.bind(process);
  const disconnectIpc = process.disconnect?.bind(process);
  if (!sendIpc) {
    process.exitCode = 2;
    return;
  }
  const isParentGone = (): boolean => {
    if (!Number.isSafeInteger(expectedParentPid) || expectedParentPid <= 0) return false;
    if (process.platform !== "win32" && process.ppid !== expectedParentPid) return true;
    try {
      process.kill(expectedParentPid, 0);
      return false;
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === "ESRCH";
    }
  };
  if (!process.connected || isParentGone()) {
    process.exit(130);
  }
  const parentWatchdog = setInterval(() => {
    if (isParentGone()) {
      process.exit(130);
    }
  }, 50);
  parentWatchdog.unref();
  let parentAckedCompletion = false;
  let finishedEvaluation = false;
  let activeToken = "";
  process.on("disconnect", () => {
    if (!parentAckedCompletion) {
      process.exit(130);
    }
  });
  await new Promise<void>((resolveDone) => {
    const onMessage = async (msg: unknown) => {
      if (!msg || typeof msg !== "object" || Array.isArray(msg)) return;
      const rec = msg as Record<string, unknown>;
      if (rec.ack === true) {
        if (finishedEvaluation && activeToken.length > 0 && rec.token === activeToken) {
          parentAckedCompletion = true;
          process.off("message", onMessage);
          disconnectIpc?.();
          resolveDone();
        }
        return;
      }
      if (activeToken.length > 0) return;
      const token = typeof rec.token === "string" ? rec.token : "";
      const options = rec.options as EvaluateAgentHookOptions | undefined;
      if (!token || !options || typeof options !== "object" || Array.isArray(options)) {
        parentAckedCompletion = true;
        process.exitCode = 2;
        process.off("message", onMessage);
        disconnectIpc?.();
        resolveDone();
        return;
      }
      activeToken = token;
      try {
        const result = await evaluateAgentHook(options);
        finishedEvaluation = true;
        process.exitCode = 0;
        sendIpc(
          {
            token,
            ok: true,
            output: result.output,
            ...(result.stderrNote ? { stderrNote: result.stderrNote } : {}),
          } satisfies HookWorkerReply,
          (err) => {
            if (err && !parentAckedCompletion) {
              process.exit(130);
            }
          }
        );
      } catch (err) {
        finishedEvaluation = true;
        process.exitCode = 2;
        sendIpc(
          {
            token,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          } satisfies HookWorkerReply,
          (err) => {
            if (err && !parentAckedCompletion) {
              process.exit(130);
            }
          }
        );
      }
    };
    process.on("message", onMessage);
  });
}

interface HookProcessCoordinator {
  beginWorker(child: ChildProcess, resumeChild: () => void): void;
  isStderrBroken(): boolean;
  writeStderr(chunk: Buffer | string): boolean;
  endWorker(child: ChildProcess, resumeChild: () => void): Promise<void>;
}

const HOOK_COORDINATOR_SYM = Symbol.for("kiku.hookCoordinator.v1");

function getHookProcessCoordinator(): HookProcessCoordinator {
  const g = globalThis as Record<symbol, unknown>;
  const existing = g[HOOK_COORDINATOR_SYM] as HookProcessCoordinator | undefined;
  if (existing) return existing;

  const children = new Set<ChildProcess>();
  const resumeCallbacks = new Set<() => void>();
  const signalHandlers = new Map<NodeJS.Signals, () => void>();
  const forwardedSignals: readonly NodeJS.Signals[] =
    process.platform === "win32" ? ["SIGINT", "SIGTERM"] : ["SIGTERM", "SIGINT", "SIGHUP"];
  let signalsInstalled = false;
  let reorderingSignals = false;
  let savedEmitOwn = false;
  let savedEmitDesc: PropertyDescriptor | undefined;
  let wrappedEmitFn: typeof process.emit | undefined;

  let activeStderrWorkers = 0;
  let inFlightStderrWrites = 0;
  let stderrErrorAttached = false;
  let stderrBroken = false;
  const zeroInFlightWaiters = new Set<() => void>();

  const notifyZeroInFlight = () => {
    if (inFlightStderrWrites <= 0) {
      for (const waiter of [...zeroInFlightWaiters]) {
        waiter();
      }
      zeroInFlightWaiters.clear();
    }
  };

  const maybeDetachStderrError = () => {
    if (stderrErrorAttached && activeStderrWorkers === 0 && inFlightStderrWrites <= 0) {
      stderrErrorAttached = false;
      stderrBroken = false;
      process.stderr.off("error", onStderrError);
    }
  };

  const scheduleDeferredStderrDetach = () => {
    const imm = setImmediate(maybeDetachStderrError);
    (imm as { unref?: () => void }).unref?.();
  };

  const onStderrError = () => {
    stderrBroken = true;
    for (const resume of [...resumeCallbacks]) {
      resume();
    }
    scheduleDeferredStderrDetach();
  };

  const ensureStderrErrorAttached = () => {
    if (!stderrErrorAttached) {
      stderrErrorAttached = true;
      process.stderr.on("error", onStderrError);
    }
  };

  const onNewSignalListener = (ev: string | symbol) => {
    if (reorderingSignals || !signalsInstalled || typeof ev !== "string") return;
    const fn = signalHandlers.get(ev as NodeJS.Signals);
    if (!fn) return;
    queueMicrotask(() => {
      if (!signalsInstalled) return;
      if (process.listeners(ev as NodeJS.Signals)[0] === fn) return;
      reorderingSignals = true;
      try {
        process.off(ev as NodeJS.Signals, fn);
        process.prependListener(ev as NodeJS.Signals, fn);
      } finally {
        reorderingSignals = false;
      }
    });
  };

  const uninstallSignals = () => {
    if (!signalsInstalled) return;
    signalsInstalled = false;
    reorderingSignals = true;
    try {
      process.off("newListener", onNewSignalListener);
      for (const [sig, fn] of signalHandlers) {
        process.off(sig, fn);
      }
      signalHandlers.clear();
      if (wrappedEmitFn && process.emit === wrappedEmitFn) {
        if (savedEmitOwn && savedEmitDesc) {
          Object.defineProperty(process, "emit", savedEmitDesc);
        } else {
          delete (process as unknown as Record<string, unknown>).emit;
        }
      }
      wrappedEmitFn = undefined;
    } finally {
      reorderingSignals = false;
    }
  };

  const installSignals = () => {
    if (signalsInstalled) return;
    signalsInstalled = true;
    reorderingSignals = true;
    try {
      savedEmitOwn = Object.hasOwn(process, "emit");
      savedEmitDesc = Object.getOwnPropertyDescriptor(process, "emit");
      const baseEmit = process.emit;
      try {
        const nextEmit = function (this: NodeJS.Process, ev: string | symbol, ...args: unknown[]) {
          if (!reorderingSignals && signalsInstalled && typeof ev === "string") {
            const fn = signalHandlers.get(ev as NodeJS.Signals);
            if (fn && process.listeners(ev as NodeJS.Signals)[0] !== fn) {
              reorderingSignals = true;
              try {
                process.off(ev as NodeJS.Signals, fn);
                process.prependListener(ev as NodeJS.Signals, fn);
              } finally {
                reorderingSignals = false;
              }
            }
          }
          return (baseEmit as (this: NodeJS.Process, event: string | symbol, ...rest: unknown[]) => boolean).apply(
            this,
            [ev, ...args]
          );
        } as typeof process.emit;
        Object.defineProperty(process, "emit", {
          value: nextEmit,
          writable: true,
          configurable: true,
          enumerable: savedEmitDesc?.enumerable ?? false,
        });
        wrappedEmitFn = nextEmit;
      } catch {
        wrappedEmitFn = undefined;
      }
      for (const sig of forwardedSignals) {
        const fn = () => {
          for (const activeChild of children) {
            try {
              activeChild.kill("SIGTERM");
            } catch {
              // Child already exited.
            }
          }
          uninstallSignals();
          if (process.listenerCount(sig) === 0) {
            try {
              process.kill(process.pid, sig);
            } catch {
              process.exit(sig === "SIGINT" ? 130 : sig === "SIGHUP" ? 129 : 143);
            }
          }
        };
        signalHandlers.set(sig, fn);
        process.prependListener(sig, fn);
      }
      process.on("newListener", onNewSignalListener);
    } finally {
      reorderingSignals = false;
    }
  };

  const coordinator: HookProcessCoordinator = {
    beginWorker(child, resumeChild) {
      children.add(child);
      installSignals();
      if (activeStderrWorkers === 0 && inFlightStderrWrites <= 0) {
        stderrBroken = false;
      }
      activeStderrWorkers++;
      resumeCallbacks.add(resumeChild);
      ensureStderrErrorAttached();
    },
    isStderrBroken() {
      return stderrBroken || process.stderr.destroyed || !process.stderr.writable;
    },
    writeStderr(chunk) {
      if (coordinator.isStderrBroken()) return true;
      ensureStderrErrorAttached();
      inFlightStderrWrites++;
      let settled = false;
      return process.stderr.write(chunk, (err) => {
        if (settled) return;
        settled = true;
        inFlightStderrWrites--;
        notifyZeroInFlight();
        if (err) {
          stderrBroken = true;
          for (const resume of [...resumeCallbacks]) {
            resume();
          }
          scheduleDeferredStderrDetach();
        } else {
          maybeDetachStderrError();
        }
      });
    },
    async endWorker(child, resumeChild) {
      resumeCallbacks.delete(resumeChild);
      children.delete(child);
      if (children.size === 0) {
        uninstallSignals();
      }
      if (inFlightStderrWrites > 0 && !coordinator.isStderrBroken()) {
        let waiterRef: (() => void) | undefined;
        await Promise.race([
          new Promise<void>((resolveWait) => {
            waiterRef = resolveWait;
            zeroInFlightWaiters.add(resolveWait);
          }),
          new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, 20)),
        ]);
        if (waiterRef) {
          zeroInFlightWaiters.delete(waiterRef);
        }
      }
      activeStderrWorkers--;
      maybeDetachStderrError();
    },
  };
  g[HOOK_COORDINATOR_SYM] = coordinator;
  return coordinator;
}

async function runHookInIsolatedWorker(
  options: EvaluateAgentHookOptions,
  cwd: string
): Promise<{ readonly output: Record<string, unknown>; readonly stderrNote?: string }> {
  const cliEntry = fileURLToPath(import.meta.url);
  const token = randomUUID();
  const workerEnv: NodeJS.ProcessEnv = {
    ...process.env,
    KIKU_HOOK_WORKER: "1",
    KIKU_HOOK_PPID: String(process.pid),
  };
  const workerArgs = process.versions.bun
    ? ["--no-env-file", cliEntry, "--internal-hook-worker"]
    : cliEntry.endsWith(".ts") && process.execArgv.includes("--experimental-strip-types")
      ? ["--experimental-strip-types", cliEntry, "--internal-hook-worker"]
      : [cliEntry, "--internal-hook-worker"];
  const child = spawn(process.execPath, workerArgs, {
    cwd,
    env: workerEnv,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  const coordinator = getHookProcessCoordinator();
  let waitingForStderrDrain = false;
  const onStderrDrain = () => {
    waitingForStderrDrain = false;
    process.stderr.off("drain", onStderrDrain);
    process.stderr.off("close", onStderrDrain);
    child.stdout?.resume();
    child.stderr?.resume();
  };
  coordinator.beginWorker(child, onStderrDrain);
  const forwardToStderr = (chunk: Buffer | string) => {
    const ok = coordinator.writeStderr(chunk);
    if (!ok && !waitingForStderrDrain && !coordinator.isStderrBroken()) {
      waitingForStderrDrain = true;
      child.stdout?.pause();
      child.stderr?.pause();
      process.stderr.once("drain", onStderrDrain);
      process.stderr.once("close", onStderrDrain);
    }
  };
  child.stdout?.on("data", forwardToStderr);
  child.stderr?.on("data", forwardToStderr);

  let reply: HookWorkerReply | undefined;
  let sendError: Error | undefined;
  child.on("message", (msg: unknown) => {
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) return;
    const rec = msg as Partial<HookWorkerReply>;
    if (rec.token !== token || typeof rec.ok !== "boolean") return;
    if (reply !== undefined) return;
    reply = rec as HookWorkerReply;
    if (child.connected) {
      child.send({ token, ack: true } satisfies HookWorkerAck, () => {
        // Worker disconnects after receiving ack (or may have already exited).
      });
    }
  });
  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolveExit, rejectExit) => {
      child.once("error", rejectExit);
      child.once("close", (code, signal) => resolveExit({ code, signal }));
    }
  );
  try {
    child.send({ token, options } satisfies HookWorkerRequest, (err) => {
      if (err) {
        sendError = err;
        try {
          child.kill("SIGTERM");
        } catch {
          // Ignore if already exited.
        }
      }
    });
    const { code, signal } = await exitPromise;
    if (sendError) {
      throw sendError;
    }
    if (!reply) {
      const detail = signal ? `signal ${signal}` : `exit code ${code ?? "unknown"}`;
      throw new Error(`kiku hook worker exited unexpectedly (${detail})`);
    }
    if (!reply.ok) {
      throw new Error(reply.error || `kiku hook worker failed (exit code ${code ?? 2})`);
    }
    if (code !== 0) {
      throw new Error(`kiku hook worker exited with non-zero status (${code ?? "unknown"})`);
    }
    if (!reply.output || typeof reply.output !== "object" || Array.isArray(reply.output)) {
      throw new Error("kiku hook worker returned invalid output");
    }
    if (typeof reply.stderrNote === "string" && reply.stderrNote.length > 0) {
      forwardToStderr(`${reply.stderrNote}\n`);
    }
    return { output: reply.output };
  } finally {
    onStderrDrain();
    await coordinator.endWorker(child, onStderrDrain);
  }
}

const isDirectRun = (() => {
  if ((import.meta as { main?: boolean }).main) return true;
  const arg1 = process.argv[1];
  if (!arg1) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(arg1));
  } catch {
    return fileURLToPath(import.meta.url) === resolve(arg1);
  }
})();

type FlagSpec = "boolean" | "value" | readonly string[];
type CommandFlags = Readonly<Record<string, FlagSpec>>;
const bool = "boolean";
const value = "value";
const contractFlags = { design: value, theme: value, contract: value, tokens: value } as const;
const reportFlags = { manifest: value, "accept-baseline": bool, "report-html": value, format: ["json", "pretty", "sarif", "compact"] } as const;
const liveFlags = {
  browser: ["chromium", "firefox", "webkit"], "allow-redirects": bool,
  viewports: value, "storage-state": value, budget: value, "timeout-budget-ms": value,
  cmd: value, "server-timeout": value, crawl: bool, "max-routes": value, "screenshots-dir": value,
} as const;
const staticFlags = { ...contractFlags, "include-tests": bool, "strict-policy": bool } as const;
const cssFlags = { scope: value, "typed-properties": bool, "tree-shake": bool } as const;
const aiTargets = ["agents", "claude", "cursor", "copilot"] as const;
const draftFlags = { outcome: value, code: value, control: value, action: value, timing: value, "confirm-consent": bool } as const;
const commands: Readonly<Record<string, CommandFlags>> = {
  version: {}, "-v": {}, "--version": {}, "-h": {}, "--help": {},
  init: {
    preset: ["minimal", "editorial", "industrial"],
    brand: value,
    "high-contrast": bool,
    mcp: bool,
    ci: bool,
    force: bool,
    ai: [...aiTargets, "all"],
    harness: [...HARNESS_CLIENTS, "all"],
    contract: bool,
    "no-url": bool,
    url: value,
  },
  add: { format: ["html", "react", "vue"], out: value, "no-assets": bool, list: bool, "dry-run": bool, force: bool, layer: ["zero-js", "js-extension"], category: value },
  palette: { brand: value, name: value, "high-contrast": bool, out: value,
    format: ["summary", "contract-json", "contract-ts", "design-md", "dtcg", "css", "css-vars", "figma-variables", "tailwind-v4", "ts"] },
  fmt: { check: bool, write: bool },
  import: { from: ["auto", "figma-variables", "dtcg", "css-vars", "tailwind-v4", "tailwind-config"], "out-dir": value, write: bool },
  bundle: { ...contractFlags, ...cssFlags, "out-dir": value },
  demo: { format: ["pretty", "json"] },
  feedback: { ...draftFlags, replay: bool, browser: liveFlags.browser, format: ["json", "pretty"] },
  doctor: { design: value, theme: value, contract: value, strict: bool, target: value },
  context: { ...contractFlags, format: ["compact", ...aiTargets] },
  diff: { format: ["json", "pretty"], "fail-on-breaking": bool },
  analyze: { ...contractFlags, format: ["json", "pretty"], "tree-shake": bool, "max-css-bytes": value,
    "max-minified-css-bytes": value, "max-gzip-bytes": value, "min-adoption": value, "max-unused-tokens": value },
  schema: { kind: ["contract", "dtcg"], out: value },
  export: { ...contractFlags, format: ["dtcg", "css", "css-vars", "figma-variables", "json", "tailwind-v4", "ts"],
    scope: value, "typed-properties": bool, minify: bool, out: value },
  playground: { ...contractFlags, title: value, out: value },
  typegen: { ...contractFlags, out: value, "no-jsx": bool },
  compile: { ...contractFlags, ...cssFlags, "include-tests": bool, backend: ["tailwind-v4", "kiku-native"], out: value, dev: bool,
    minify: bool, watch: bool, audit: bool, strict: bool, dts: value, "compare-css": value,
    "compare-url": value, "compare-html": value, "compare-report-html": value, viewports: value,
    browser: liveFlags.browser, "allow-redirects": bool },
  lift: { write: bool }, check: { ...staticFlags, ...reportFlags, fix: bool, "fix-dry-run": bool },
  verify: { ...reportFlags, ...liveFlags, target: value, mode: ["route", "component"],
    "emulate-iphone": bool,
    "block-mutations": ["probe-only", "always"], routes: value,
    "before-url": value, "save-actions": value, "compare-actions": value },
  "probe-menu": { target: value, budget: value },
  "probe-size": { target: value, observe: value, "min-height": value, viewport: value, budget: value },
  audit: { ...staticFlags, ...reportFlags, ...liveFlags, url: value, routes: value },
  lsp: contractFlags, mcp: {},
  hook: { ...staticFlags, target: value, url: value, budget: value, "max-loops": value, browser: liveFlags.browser },
};

export const CORE_CLI_COMMANDS = [
  "init", "verify", "check", "audit", "mcp", "hook", "demo",
  "context", "doctor", "feedback", "probe-size", "probe-menu", "version",
] as const;
export const FROZEN_CLI_COMMANDS = [
  "add", "compile", "typegen", "palette", "fmt", "import", "bundle",
  "diff", "analyze", "schema", "export", "playground", "lsp",
] as const;
export const DISABLED_CLI_COMMANDS = ["lift"] as const;
export const REGISTERED_CLI_COMMANDS: readonly string[] = Object.freeze(
  Object.keys(commands).filter((key) => !key.startsWith("-")),
);

function validateArguments(cmd: string, args: readonly string[]): string[] {
  const positionals: string[] = [];
  const seen = new Set<string>();
  const flags = commands[cmd]!;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }
    const equals = arg.indexOf("=");
    const flag = equals < 0 ? arg : arg.slice(0, equals);
    const name = flag.slice(2);
    if (!flag.startsWith("--") || !Object.hasOwn(flags, name)) {
      if (cmd === "feedback") throw new Error("Unknown flag for feedback. See kiku feedback --help");
      throw new Error(`Unknown flag for ${cmd}: ${flag}`);
    }
    const spec = flags[name];
    let raw = equals < 0 ? undefined : arg.slice(equals + 1);
    if (spec !== "boolean" || cmd === "feedback") {
      if (seen.has(flag)) throw new Error(`Repeated flag for ${cmd}: ${flag}`);
      seen.add(flag);
    }
    if (spec === "boolean") {
      if (name === "confirm-consent" && raw !== undefined) throw new Error("--confirm-consent takes no value");
      if (raw !== undefined && raw !== "true" && raw !== "false") throw new Error(`${flag} expects true or false`);
      continue;
    }
    if (raw === undefined) {
      const next = args[i + 1];
      if ((name === "ai" || name === "harness") && (!next || next.startsWith("-"))) continue;
      if (next !== undefined && !next.startsWith("-")) raw = args[++i];
    }
    if (!raw?.trim()) {
      if (name === "budget" || name === "timeout-budget-ms" || name === "server-timeout") {
        throw new Error(`${flag} requires a positive integer in milliseconds`);
      }
      if (name === "max-routes" || name === "max-loops") {
        throw new Error(`${flag} requires a positive integer`);
      }
      throw new Error(`${flag} requires a value`);
    }
    if (Array.isArray(spec) && !spec.includes(raw)) {
      if (name === "browser") throw new Error("--browser requires one engine: chromium, firefox, or webkit");
      if (cmd === "feedback") throw new Error(`Invalid ${flag}. Expected ${spec.join(", ")}`);
      throw new Error(`Invalid ${flag}: ${raw}. Expected ${spec.join(", ")}`);
    }
  }
  const maxArgs = cmd === "add" ? Infinity
    : ["version", "-v", "--version", "mcp", "lsp", "demo", "schema", "export", "playground"].includes(cmd)
      ? 0 : cmd === "diff" || cmd === "feedback" || cmd === "hook" ? 2 : 1;
  if (cmd === "feedback") {
    const subcommand = positionals[0];
    const pack = subcommand === "pack";
    const validArgs = pack ? positionals.length === 2 && !!positionals[1]
      : (subcommand === "gaps" || subcommand === "draft") && positionals.length === 1;
    if (!validArgs || (!pack && (seen.has("--replay") || seen.has("--browser")))
      || (subcommand !== "draft" && Object.keys(draftFlags).some(name => seen.has(`--${name}`)))) {
      throw new Error("Usage: kiku feedback pack <file> | gaps | draft --outcome <choice> [--format json|pretty]. See kiku feedback --help");
    }
    if (seen.has("--browser") && !hasFlag(args, "--replay")) {
      throw new Error("feedback --browser requires --replay");
    }
  }
  if (cmd === "hook") {
    const client = positionals[0];
    const event = positionals[1];
    if (positionals.length !== 2 || !HARNESS_CLIENTS.includes(client as HarnessClient) || (event !== "post-edit" && event !== "stop")) {
      throw new Error(
        "Usage: kiku hook <claude|cursor|codex> <post-edit|stop> [--target dir] [--url <loopback-url>] [--strict-policy] [--include-tests] [--budget ms] [--max-loops n] [--browser chromium|firefox|webkit]"
      );
    }
    if (seen.has("--url")) {
      if (event !== "stop") throw new Error("hook --url is only supported with the stop event");
      validateLoopbackHarnessUrl(getFlag(args, "--url")!);
    }
    if (seen.has("--target") && !existsSync(resolve(process.cwd(), getFlag(args, "--target")!))) {
      throw new Error(`Target does not exist: ${getFlag(args, "--target")}`);
    }
    if (seen.has("--max-loops")) parsePositiveIntFlag(args, "--max-loops", "");
    if (seen.has("--budget")) parsePositiveIntFlag(args, "--budget", " in milliseconds");
  }
  if (cmd === "init" && hasFlag(args, "--no-url") && !seen.has("--harness")) {
    throw new Error("init --no-url requires --harness");
  }
  if (cmd === "init" && seen.has("--url")) {
    if (hasFlag(args, "--no-url")) throw new Error("--url and --no-url cannot be used together");
    if (!seen.has("--harness")) throw new Error("init --url requires --harness");
    validateLoopbackHarnessUrl(getFlag(args, "--url")!);
  }
  if (positionals.length > maxArgs) throw new Error(`Unexpected argument for ${cmd}: ${positionals[maxArgs]}`);
  if (seen.has("--budget") && seen.has("--timeout-budget-ms")) {
    throw new Error("--budget and --timeout-budget-ms cannot be used together");
  }
  if (cmd === "compile") {
    const dependencies = [
      { flags: ["--viewports", "--compare-url", "--compare-html", "--compare-report-html", "--browser", "--allow-redirects"],
        requirement: "--compare-css", met: seen.has("--compare-css") },
      { flags: ["--dts"], requirement: "--watch", met: hasFlag(args, "--watch") },
      { flags: ["--strict", "--audit"], requirement: "--backend kiku-native", met: getFlag(args, "--backend") === "kiku-native" },
    ];
    for (const { flags, requirement, met } of dependencies) {
      const flag = flags.find(flag => seen.has(flag) || hasFlag(args, flag));
      if (flag && !met) throw new Error(`compile ${flag} requires ${requirement}`);
    }
  }
  for (const flag of ["--design", "--theme", "--tokens", "--contract", "--storage-state", "--compare-css", "--compare-html"]) {
    if (!seen.has(flag)) continue;
    const path = getFlag(args, flag)!;
    if (!existsSync(resolve(process.cwd(), path))) throw new Error(`${flag} path does not exist: ${path}`);
  }
  const pathCommands = ["check", "compile", "audit", "fmt", "import", "bundle", "context", "typegen", "doctor", "analyze", "diff"];
  if (pathCommands.includes(cmd)) {
    const targets = cmd === "diff" ? positionals.slice(0, 2) : [positionals[0] ?? (cmd === "doctor" ? getFlag(args, "--target") : undefined)];
    for (const target of targets) {
      if (target !== undefined && !existsSync(target)) throw new Error(`Target does not exist: ${target}`);
    }
  }
  return positionals;
}

function parseOutputFormat(args: readonly string[]): OutputFormat {
  const f = getFlag(args, "--format");
  if (f === "pretty" || f === "sarif" || f === "compact") return f;
  return "json";
}

function collectSourceFiles(target: string, options: { excludeTests?: boolean } = {}): string[] {
  return collectSources([target], { allowAnyRootFile: true, ...options });
}

function findContractFile(args: readonly string[], cwd: string): string | undefined {
  const explicit = getFlag(args, "--contract");
  return resolveProjectSources({ cwd, explicit: { contractPath: explicit } }).contractPath;
}

function findThemeCss(args: readonly string[], cwd: string, target?: string): string | undefined {
  const explicit = getFlag(args, "--theme");
  return resolveProjectSources({ cwd, target: target ?? ".", explicit: { themeCssPath: explicit } }).themeCssPath;
}

async function loadContractFromFlags(
  args: readonly string[], cwd: string, contractPath?: string, target?: string, themeCssPath?: string
) {
  const sources = resolveProjectSources({
    cwd,
    target: target ?? ".",
    explicit: {
      designMdPath: getFlag(args, "--design"),
      themeCssPath: themeCssPath ?? getFlag(args, "--theme"),
      contractPath: contractPath ?? getFlag(args, "--contract"),
      tokensJsonPath: getFlag(args, "--tokens"),
    },
  });
  return parseContractBoundary(sources);
}

export async function runCli(argv: readonly string[]): Promise<number> {
  const cmd = argv[0];
  const rest = argv.slice(1);

  if (!cmd || cmd === "--help" || cmd === "-h" || (Object.hasOwn(commands, cmd) && (rest.includes("--help") || rest.includes("-h")))) {
    console.log(
      [
        "kiku - Zero-test UI State Oracle & Design Contract checker",
        "",
        "Core commands (UI State Oracle & Design Contract):",
        `  ${CORE_CLI_COMMANDS.join(", ")}`,
        "",
        "Frozen / compatibility commands (maintained, not expanded):",
        `  ${FROZEN_CLI_COMMANDS.join(", ")}`,
        "",
        "Disabled commands (v0.1.0):",
        `  ${DISABLED_CLI_COMMANDS.join(", ")}`,
        "",
        "Command reference:",
        "  kiku init [dir] [--preset minimal|editorial|industrial] [--ai [agents|claude|cursor|copilot|all]] [--harness [claude|cursor|codex|all]] [--contract] [--url <loopback-url> | --no-url]  Scaffold a contract or install hooks (--harness skips contract creation by default)",
        "  kiku add <id...> [--format html|react|vue (default: detected from package.json)] [--out dir] [--no-assets] [--list] [--dry-run] [--force]  [frozen/compat] Copy verified Kiku Reference components into your project",
        "  kiku check [target] [--contract path] [--strict-policy] [--include-tests] [--format json|pretty|sarif|compact]  Check source",
        "  kiku feedback pack <file> [--replay] [--browser chromium|firefox|webkit] [--format json|pretty]  Validate an OFP capsule locally and optionally replay it. Nothing is sent.",
        "    kiku feedback gaps [--format json|pretty]  List the known failure shapes this version misses. No browser runs.",
        "    kiku feedback draft --outcome <choice> [--code <CODE>] [--control <choice>] [--action <choice>] [--timing <choice>] [--confirm-consent] [--format json|pretty]",
        "      Prepare a local beta report. Nothing is sent. Without --code, supply all four choices. Explicit choices override code suggestions.",
        "      Use --confirm-consent only after explicit user consent to publish the exact post and GitHub username publicly and reuse the scenario in regression tests.",
        ...(await import("./ofp.ts")).betaDraftHelp,
        "  kiku demo [--format pretty|json]  Verify a local dialog before and after a repair in Chromium",
        "  kiku verify <url> [--cmd \"npm run dev\"] [--crawl] [--max-routes N] [--routes /,/settings] [--budget <ms>] [--browser chromium|firefox|webkit] [--allow-redirects] [--screenshots-dir dir] [--report-html path] [--format json|pretty|sarif|compact]  Probe live UI states",
        "    [--emulate-iphone]  Use Chromium iPhone emulation to check touch scrolling in dialogs on one route",
        "    [--before-url <base> | --save-actions <file> | --compare-actions <file>]  Compare interaction checks on local builds",
        "  kiku probe-size <url> --target <selector> --observe <selector> [--min-height <px>] [--viewport WxH] [--budget <ms>]  Check size stability or minimum height after a click",
        "  kiku probe-menu <url> --target <selector> [--budget <ms>]  Compare checked menu items on reopen after Escape and Tab",
        "  kiku audit [target] --url <url> [--cmd \"npm run dev\"] [--crawl] [--include-tests] [--browser chromium|firefox|webkit] [--allow-redirects] [--format json|pretty|sarif|compact] [--screenshots-dir dir] [--report-html path]  Run static and live checks together",
        "  kiku compile [target] [--backend tailwind-v4|kiku-native] [--out path] [--scope selector] [--minify] [--tree-shake] [--typed-properties] [--audit] [--strict]  [frozen/compat] Emit contract CSS or audit native candidates",
        "    compile --backend kiku-native --compare-css baseline.css (--compare-url url | --compare-html file) [--viewports 375x812,1280x800] [--browser chromium|firefox|webkit] [--allow-redirects] [--compare-report-html path]",
        "  kiku typegen [target] [--out path] [--no-jsx]  [frozen/compat] Generate TypeScript declarations",
        "  kiku context [target] [--format compact|agents|claude|cursor|copilot]  Print contract context",
        "  kiku mcp  Start the JSON-RPC stdio MCP server",
        "  kiku hook <claude|cursor|codex> <post-edit|stop> [--url <loopback-url>] [--strict-policy]  Evaluate agent lifecycle hooks (JSON on stdout)",
        "  kiku doctor [target] [--strict]  Check the environment and contract",
        "  kiku version (also --version, -v)  Print the installed version",
      ].join("\n")
    );
    return 0;
  }

  let positionals: string[] = [];
  try {
    if (cmd && Object.hasOwn(commands, cmd)) positionals = validateArguments(cmd, rest);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 2;
  }

  if (cmd === "--version" || cmd === "-v" || cmd === "version") {
    console.log(KIKU_VERSION);
    return 0;
  }

  try {
    const cwd = process.cwd();

    if (cmd === "feedback" && positionals[0] === "draft") {
      const { createBetaDraft, formatBetaDraft } = await import("./ofp.ts");
      const draft = createBetaDraft({
        outcome: getFlag(rest, "--outcome"), code: getFlag(rest, "--code"),
        control: getFlag(rest, "--control"), action: getFlag(rest, "--action"), timing: getFlag(rest, "--timing"),
        confirmConsent: hasFlag(rest, "--confirm-consent"),
      });
      console.log(parseOutputFormat(rest) === "pretty" ? formatBetaDraft(draft) : JSON.stringify(draft));
      return 0;
    }

    if (cmd === "feedback" && positionals[0] === "gaps") {
      const report = (await import("./ofp.ts")).listOfpGaps();
      console.log(parseOutputFormat(rest) === "pretty" ? [
        `${report.protocol} · ${report.shapes} known shapes · ${report.caught} caught · ${report.gaps.length} missed`,
        ...report.gaps.map(gap => `${gap.preset} · ${gap.source}`),
      ].join("\n") : JSON.stringify(report));
      return 0;
    }

    if (cmd === "feedback") {
      const { describeOfpCapsule, formatOfpPack, parseOfpCapsule } = await import("./ofp.ts");
      const path = positionals[1]!;
      let raw: string;
      let fd: number | undefined;
      try {
        fd = openSync(path, "r");
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.size > 4096) throw new Error();
        const buffer = Buffer.allocUnsafe(4097);
        let bytesRead = 0;
        while (bytesRead < 4097) {
          const chunk = readSync(fd, buffer, bytesRead, 4097 - bytesRead, null);
          if (chunk === 0) break;
          bytesRead += chunk;
        }
        if (bytesRead > 4096) throw new Error();
        raw = buffer.subarray(0, bytesRead).toString("utf8");
      } catch {
        throw new Error("Expected a readable OFP capsule file of at most 4096 bytes");
      } finally {
        if (fd !== undefined) closeSync(fd);
      }
      const value = parseOfpCapsule(raw);
      value.env.engine = getBrowserFlag(rest) ?? value.env.engine;
      const result = hasFlag(rest, "--replay")
        ? await (await import("./ofp-runner.ts")).packOfpCapsule(value)
        : { ...describeOfpCapsule(value), replayed: false as const };
      console.log(parseOutputFormat(rest) === "pretty" ? formatOfpPack(result) : JSON.stringify(result));
      return 0;
    }

    if (cmd === "demo") {
      const { runRepairDemo } = await import("./repair-demo.ts");
      const result = await runRepairDemo();
      console.log(getFlag(rest, "--format") === "json" ? JSON.stringify(result) : [
        "Local dialog · Chromium",
        `1. ${result.code} — keyboard focus escaped the modal`,
        "2. Renamed the button — the same failure remains",
        "3. Kept Tab and Shift+Tab inside — repair verified, no new findings",
        `Findings: ${result.counts.join(" → ")}`,
      ].join("\n"));
      return 0;
    }

    if (cmd === "init") {
      const targetDirArg = positionals[0] ?? ".";
      const dir = resolve(targetDirArg);
      const presetArg = getFlag(rest, "--preset");
      const preset = presetArg as KikuPresetName | undefined;
      const brand = getFlag(rest, "--brand");
      const highContrast = hasFlag(rest, "--high-contrast");
      const harnessValue = getFlag(rest, "--harness");
      const harnessTarget = valueFlagMatches(rest, "--harness").length
        ? (!harnessValue || harnessValue.startsWith("-") ? "all" : (harnessValue as HarnessTarget))
        : undefined;
      const detectedStack = detectStack(dir);
      const explicitUrl = getFlag(rest, "--url");
      const disableUrl = hasFlag(rest, "--no-url");
      const includeMcp = hasFlag(rest, "--mcp") || Boolean(harnessTarget);
      const includeCi = hasFlag(rest, "--ci");
      const force = hasFlag(rest, "--force");

      const aiValue = getFlag(rest, "--ai");
      const explicitAiTarget = valueFlagMatches(rest, "--ai").length
        ? (!aiValue || aiValue.startsWith("-") ? "default" : aiValue as AiRulesTarget | "all")
        : undefined;
      const harnessAiMap: Record<HarnessTarget, AiRulesTarget | "all"> = {
        claude: "claude",
        cursor: "cursor",
        codex: "agents",
        all: "all",
      };
      const aiTarget = explicitAiTarget ?? (harnessTarget ? harnessAiMap[harnessTarget] : undefined);

      const harnessOptions = {
        url: disableUrl ? undefined : explicitUrl ?? detectedStack?.confidentDevUrl ?? undefined,
        preserveExistingUrl: !disableUrl && explicitUrl === undefined,
        force,
      };
      // Preflight harness config validation before writing any contract/MCP/AI files.
      if (harnessTarget) planHarnessFiles(dir, harnessTarget, harnessOptions);

      const explicitContractRequested = hasFlag(rest, "--contract") || Boolean(preset) || Boolean(brand);
      const discovered = harnessTarget && !explicitContractRequested
        ? { contractPath: findContainedContract(dir), containmentRoot: dir }
        : undefined;
      const scaffolded = discovered ? undefined : scaffoldProject(dir, {
        preset,
        brand,
        highContrast,
        mcp: includeMcp,
        ci: includeCi,
        force,
      });
      const contractPath = scaffolded?.contractPath ?? discovered?.contractPath ?? null;
      const mode: InitContractMode = contractPath ? "contract" : "oracle-only";
      const createdFiles = [...(scaffolded?.createdFiles ?? [])];
      const skippedFiles = [...(scaffolded?.skippedFiles ?? [])];

      function writeInitFile(file: string, content: string, overwrite = false) {
        for (let cur = file; ; cur = dirname(cur)) {
          const stat = lstatSync(cur, { throwIfNoEntry: false });
          if (stat && (stat.isSymbolicLink() || (cur === file && stat.nlink > 1))) {
            skippedFiles.push(file);
            return;
          }
          if (cur === dir || dirname(cur) === cur) break;
        }
        mkdirSync(dirname(file), { recursive: true });
        try {
          writeFileSync(file, content, { flag: overwrite ? "w" : "wx" });
          createdFiles.push(file);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
          skippedFiles.push(file);
        }
      }
      if (discovered && includeCi) {
        writeInitFile(join(dir, ".github", "workflows", "kiku.yml"), generateGithubCiWorkflow(), force);
      }

      const mcpConfig = {
        mcpServers: {
          kiku: { command: "npx", args: ["-y", "-p", KIKU_PACKAGE_NAME, "-p", "playwright-core", "kiku", "mcp"] },
        },
      };
      if (includeMcp) {
        writeInitFile(join(dir, ".mcp.json"), JSON.stringify(mcpConfig, null, 2) + "\n");
      }

      if (aiTarget) {
        const sources = discovered ?? {
          designMdPath: existsSync(join(dir, "DESIGN.md")) ? join(dir, "DESIGN.md") : undefined,
          themeCssPath: existsSync(join(dir, "theme.css")) ? join(dir, "theme.css") : undefined,
          contractPath: scaffolded?.contractPath,
        };
        const loadedContract = await parseContractBoundary(mode === "oracle-only" ? {} : sources);
        const aiRes = writeAiRulesFiles(dir, loadedContract, aiTarget, { force, mode });
        createdFiles.push(...aiRes.createdFiles);
        skippedFiles.push(...aiRes.skippedFiles);
      }

      const harnessRes = harnessTarget
        ? writeHarnessFiles(dir, harnessTarget, harnessOptions)
        : undefined;
      const harnessUrl = harnessRes?.url;
      if (harnessRes) {
        createdFiles.push(...harnessRes.createdFiles);
        skippedFiles.push(...harnessRes.skippedFiles);
      }

      const nextSteps = mode === "contract" ? [
        "kiku add buttons modal (" + (detectedStack ? "detected format: " + detectedStack.format : "default format: react") + ")",
        "kiku check src --format pretty",
      ] : [];
      nextSteps.push("npx playwright-core install chromium");
      if (harnessTarget && !disableUrl && !harnessUrl && !detectedStack?.confidentDevUrl) {
        nextSteps.push("Set the live stop URL with kiku init --harness " + harnessTarget + " --url http://localhost:<port>");
      } else {
        nextSteps.push("kiku verify " + (harnessUrl ?? detectedStack?.devUrl ?? "http://localhost:3000") + " --crawl");
      }
      if (includeMcp) nextSteps.push("Restart your MCP client so it loads .mcp.json");
      if (harnessRes) {
        if (harnessRes.installedClients.length > 0) {
          nextSteps.push(`Hooks installed for ${harnessRes.installedClients.join(", ")}`);
        }
        if (harnessRes.refusedClients.length > 0) {
          nextSteps.push(`Skipped unsafe hook target(s) (symlink/hardlink): ${harnessRes.refusedClients.join(", ")}`);
        }
        if (harnessRes.installedClients.includes("codex")) {
          nextSteps.push("In Codex CLI, enable hooks via /hooks or [features] hooks in config");
        }
        if (harnessUrl && harnessRes.installedClients.length > 0) {
          nextSteps.push(`Live stop-gate configured for ${harnessUrl}`);
        }
      }

      console.log(
        JSON.stringify(
          {
            status: "initialized",
            contractPath,
            createdFiles,
            skippedFiles,
            ...(harnessRes ? { updatedFiles: harnessRes.updatedFiles } : {}),
            ...(preset ? { preset } : {}),
            ...(brand ? { brand } : {}),
            ...(aiTarget ? { ai: aiTarget } : {}),
            ...(harnessTarget ? { harness: harnessTarget, mode } : {}),
            ...(harnessUrl ? { harnessUrl } : {}),
            ...(includeMcp ? { mcpConfig } : {}),
            ...(includeMcp && process.platform === "win32" ? {
              mcpLaunchHint: "If your MCP client cannot launch npx on Windows, set command to cmd.exe and prepend /d, /c, npx to args.",
            } : {}),
            detectedStack,
            nextSteps,
          },
          null,
          2
        )
      );
      return 0;
    }

    if (cmd === "add") {
      const listMode = hasFlag(rest, "--list") || positionals.length === 0;
      const layerArg = getFlag(rest, "--layer") as "zero-js" | "js-extension" | undefined;
      const categoryArg = getFlag(rest, "--category");
      if (listMode) {
        const components = getCatalogComponents({ layer: layerArg, category: categoryArg });
        const summary = getCatalogSummary();
        console.log(
          JSON.stringify(
            {
              total: summary.total,
              matched: components.length,
              categories: summary.categories,
              components: components.map(({ id, name, layer, category, summary: desc }) => ({
                id,
                name,
                layer,
                category,
                summary: desc,
              })),
            },
            null,
            2,
          ),
        );
        return 0;
      }

      const outDir = resolve(cwd, getFlag(rest, "--out") ?? "src/components/kiku");
      const dryRun = hasFlag(rest, "--dry-run");
      const force = hasFlag(rest, "--force");
      const uniqueIds = [...new Set(positionals)];
      const unknown = uniqueIds.filter((id) => !getCatalogComponentById(id));
      if (unknown.length > 0) {
        const formatted = unknown.map((id) => {
          const suggestions = suggestComponentIds(id);
          return suggestions.length > 0 ? `${id} (did you mean: ${suggestions.join(", ")}?)` : id;
        });
        console.error(`Unknown component id(s): ${formatted.join(", ")}. Run \`kiku add --list\` to see all 100 IDs.`);
        return 2;
      }

      const detectedStack = detectStack(cwd);
      const requestedFormat = getFlag(rest, "--format") as ComponentCodeFormat | undefined;
      const format = requestedFormat ?? detectedStack?.format ?? "react";
      const formatSource = requestedFormat ? "flag" : detectedStack ? "detected" : "default";
      const files: { id: string; path: string; status: "written" | "dry-run" | "skipped"; layer: string }[] = [];
      for (const id of uniqueIds) {
        const entry = getCatalogComponentById(id)!;
        const filePath = join(outDir, componentFileName(entry.id, format));
        const code = formatComponentCode(entry, format);
        if (existsSync(filePath) && !force) {
          files.push({ id: entry.id, path: filePath, status: "skipped", layer: entry.layer });
          continue;
        }
        if (!dryRun) {
          mkdirSync(dirname(filePath), { recursive: true });
          writeFileSync(filePath, code, "utf8");
        }
        files.push({ id: entry.id, path: filePath, status: dryRun ? "dry-run" : "written", layer: entry.layer });
      }
      const needsPatterns = files.some(file => file.layer === "js-extension");
      const assets: { name: string; path: string; status: "written" | "exists" | "dry-run" }[] = [];
      if (!hasFlag(rest, "--no-assets")) {
        const names: ("kiku.css" | "theme.js" | "patterns.js")[] = ["kiku.css", "theme.js"];
        if (needsPatterns) names.push("patterns.js");
        if (dryRun) {
          for (const name of names) assets.push({ name, path: join(outDir, name), status: "dry-run" });
        } else {
          const { referenceAssets } = await import("./reference-assets.ts");
          for (const name of names) {
            const path = join(outDir, name);
            try {
              writeFileSync(path, referenceAssets[name], { encoding: "utf8", flag: "wx" });
              assets.push({ name, path, status: "written" });
            } catch (err) {
              if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
              assets.push({ name, path, status: "exists" });
            }
          }
        }
      }

      const relRaw = (name: string) => relative(cwd, join(outDir, name));
      const rel = (name: string) => relRaw(name).split(sep).join("/");
      const stylesheetRaw = relRaw("kiku.css");
      const stylesheet = stylesheetRaw.split(sep).join("/");
      const importPath = isAbsolute(stylesheetRaw) || stylesheet.startsWith("../") ? stylesheet : "./" + stylesheet;
      const nextSteps = [
        format === "html"
          ? `Add <link rel="stylesheet" href="${stylesheet}"> to <head>`
          : `Import the stylesheet once in your entry (path relative to app root; adjust from src/main.tsx, app/layout.tsx or src/main.ts): import "${importPath}";`,
        `Dark mode follows [data-theme] on <html>. Load ${rel("theme.js")} in <head> or set data-theme yourself.`,
        "kiku.css declares @layer kiku.reset … kiku.unsafe, including a global reset and [hidden]{display:none !important}. Load it before your app CSS; with layered frameworks such as Tailwind v4, layer order follows first declaration, so import kiku.css first.",
      ];
      if (needsPatterns) nextSteps.push(format === "html"
        ? `Load ${rel("patterns.js")} with defer to enable JS-extension behaviour.`
        : "patterns.js enhances components already in the DOM when it runs; it does not re-bind components mounted later. For client-rendered routes prefer Zero-JS components (kiku add --list --layer zero-js) or load patterns.js after mount.");
      if (detectedStack?.devUrl) nextSteps.push(`Verify the result: kiku verify ${detectedStack.devUrl} --crawl`);

      console.log(JSON.stringify({ format, outDir, dryRun, files, formatSource, detectedStack, assets, nextSteps }, null, 2));
      return 0;
    }

    if (cmd === "palette") {
      const brand = positionals[0] ?? getFlag(rest, "--brand");
      if (!brand) {
        console.error("Usage: kiku palette <brandColor> [--name Brand] [--high-contrast] [--format summary|contract-json|contract-ts|design-md|dtcg|css|css-vars|figma-variables|tailwind-v4|ts] [--out path]");
        return 2;
      }
      const name = getFlag(rest, "--name");
      const highContrast = hasFlag(rest, "--high-contrast");
      const fmt = getFlag(rest, "--format") ?? "summary";
      const outPath = getFlag(rest, "--out");
      const pal = generateAccessiblePalette({
        brand,
        name,
        includeHighContrast: highContrast,
      });

      let content: string;
      if (fmt === "contract-ts") {
        content = pal.contractTs;
      } else if (fmt === "design-md") {
        content = pal.designMd;
      } else if (fmt === "tailwind-v4") {
        content = pal.themeCss;
      } else if (fmt === "contract-json") {
        content = JSON.stringify(pal.contractInput, null, 2);
      } else if (
        fmt === "dtcg" ||
        fmt === "css" ||
        fmt === "css-vars" ||
        fmt === "figma-variables" ||
        fmt === "ts"
      ) {
        const compiled = await parseContractBoundary({ contractInput: pal.contractInput });
        if (fmt === "dtcg") content = JSON.stringify(exportDtcgTokens(compiled), null, 2);
        else if (fmt === "css") content = emitContractCss(compiled, { backend: "kiku-native" }).css;
        else if (fmt === "css-vars") content = exportCssVariablesOnly(compiled);
        else if (fmt === "figma-variables") content = JSON.stringify(exportFigmaVariablesJson(compiled), null, 2);
        else content = exportTypeScriptTokens(compiled);
      } else {
        content = JSON.stringify(
          {
            brandInput: pal.brandInput,
            name: pal.name,
            themes: pal.themes,
            surfaces: pal.surfaces,
            inks: pal.inks,
            borders: pal.borders,
            allContrastChecksPassed: pal.contrastChecks.every((c) => c.passed),
            contrastChecks: pal.contrastChecks,
          },
          null,
          2
        );
      }

      if (outPath) {
        const resolvedOut = resolve(outPath);
        mkdirSync(dirname(resolvedOut), { recursive: true });
        writeFileSync(resolvedOut, content);
        console.log(
          JSON.stringify(
            {
              generated: true,
              format: fmt,
              outPath: resolvedOut,
              bytes: Buffer.byteLength(content, "utf8"),
            },
            null,
            2
          )
        );
      } else {
        console.log(content);
      }
      return 0;
    }

    if (cmd === "fmt") {
      const target = positionals[0] ?? ".";
      const checkOnly = hasFlag(rest, "--check");
      const write = hasFlag(rest, "--write") && !checkOnly;
      const files = collectSourceFiles(target);
      const res = formatFiles({ files, cwd, write });
      console.log(JSON.stringify(res, null, 2));
      if (checkOnly && res.filesChanged > 0) return 1;
      return 0;
    }

    if (cmd === "import") {
      const inputPath = positionals[0];
      if (!inputPath) {
        console.error(
          "Usage: kiku import <file> [--from auto|figma-variables|dtcg|css-vars|tailwind-v4] [--out-dir <dir>] [--write]"
        );
        return 2;
      }
      const fromArg = (getFlag(rest, "--from") ?? "auto") as TokenImportFormat;
      const outDir = getFlag(rest, "--out-dir") ?? ".";
      const write = hasFlag(rest, "--write");
      const imported = await importDesignTokens({
        inputPath: resolve(inputPath),
        format: fromArg,
        outDir: resolve(outDir),
        write,
      });
      console.log(
        JSON.stringify(
          {
            imported: true,
            detectedFormat: imported.detectedFormat,
            contractHash: imported.compiled.contractHash,
            themes: imported.themes,
            surfacesCount: imported.surfacesCount,
            inksCount: imported.inksCount,
            bordersCount: imported.bordersCount,
            failingRolesCount: imported.matrixAudit.failingRoles.length,
            writtenFiles: imported.writtenFiles,
          },
          null,
          2
        )
      );
      return 0;
    }

    if (cmd === "bundle") {
      const targetArg = positionals[0];
      const outDir = resolve(getFlag(rest, "--out-dir") ?? join(cwd, ".kiku", "bundle"));
      const treeShake = hasFlag(rest, "--tree-shake");
      const emitTypedProperties = hasFlag(rest, "--typed-properties");
      const scope = getFlag(rest, "--scope");
      const contract = await loadContractFromFlags(rest, cwd);

      const usedSet = new Set<string>();
      const usedElementSet = new Set<string>();
      if (targetArg) {
        for (const filePath of collectSourceFiles(targetArg)) {
          const src = readFileSync(filePath, "utf8");
          const tr = transformSource(src, filePath, contract, { devInstrumentation: false, cwd });
          for (const u of tr.usedUtilities) usedSet.add(u);
          for (const el of tr.usedElements) usedElementSet.add(el);
        }
      }

      const bundled = generateStandaloneBundle({
        contract,
        usedUtilities: targetArg ? Array.from(usedSet) : undefined,
        usedElements: targetArg ? Array.from(usedElementSet) : undefined,
        scope,
        treeShake,
        emitTypedProperties,
        outDir,
        write: true,
      });

      console.log(
        JSON.stringify(
          {
            bundled: true,
            version: bundled.version,
            contractHash: bundled.contractHash,
            outDir,
            files: bundled.files.map((f) => ({
              filename: f.filename,
              bytes: f.bytes,
              gzipBytes: f.gzipBytes,
              integrity: f.integrity,
            })),
          },
          null,
          2
        )
      );
      return 0;
    }

    if (cmd === "doctor") {
      const strict = hasFlag(rest, "--strict");
      const targetDir = positionals[0] ?? getFlag(rest, "--target");
      const report = await runDoctor({
        cwd,
        designMdPath: getFlag(rest, "--design"),
        themeCssPath: getFlag(rest, "--theme"),
        contractPath: getFlag(rest, "--contract"),
        strict,
        targetDir,
      });
      console.log(JSON.stringify(report, null, 2));
      return report.healthy ? 0 : 1;
    }

    if (cmd === "context") {
      const fmt = getFlag(rest, "--format") ?? "compact";
      const contract = await loadContractFromFlags(rest, cwd, undefined, positionals[0] ?? ".");
      if (fmt === "compact") {
        console.log(formatCompactContract(contract));
      } else {
        console.log(generateAiRules(contract, fmt as AiRulesTarget));
      }
      return 0;
    }

    if (cmd === "diff") {
      const beforePath = positionals[0];
      const afterPath = positionals[1];
      if (!beforePath || !afterPath) {
        console.error("Usage: kiku diff <before> <after> [--format json|pretty] [--fail-on-breaking]");
        return 2;
      }
      const beforeContract = await loadContractFromPath(beforePath);
      const afterContract = await loadContractFromPath(afterPath);
      const report = diffContracts(beforeContract, afterContract);
      const fmt = getFlag(rest, "--format") ?? "json";
      if (fmt === "pretty") {
        console.log(formatContractDiffPretty(report));
      } else {
        console.log(JSON.stringify(report, null, 2));
      }
      if (hasFlag(rest, "--fail-on-breaking") && !report.compatible) {
        return 1;
      }
      return 0;
    }

    if (cmd === "analyze") {
      const target = positionals[0] ?? ".";
      const parseBudgetFlag = (flag: string): number | undefined => {
        const raw = getFlag(rest, flag);
        if (raw === undefined) return undefined;
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0) {
          throw new Error(`Invalid numeric value for ${flag}: "${raw}"`);
        }
        return n;
      };
      const maxCssBytes = parseBudgetFlag("--max-css-bytes");
      const maxMinifiedCssBytes = parseBudgetFlag("--max-minified-css-bytes");
      const maxGzipBytes = parseBudgetFlag("--max-gzip-bytes");
      const minAdoptionPct = parseBudgetFlag("--min-adoption");
      const maxUnusedTokens = parseBudgetFlag("--max-unused-tokens");
      const treeShake = hasFlag(rest, "--tree-shake");
      const hasBudgets =
        maxCssBytes !== undefined ||
        maxMinifiedCssBytes !== undefined ||
        maxGzipBytes !== undefined ||
        minAdoptionPct !== undefined ||
        maxUnusedTokens !== undefined;

      const contract = await loadContractFromFlags(rest, cwd);
      const files = collectSourceFiles(target);
      const report = analyzeProject({
        contract,
        files,
        cwd,
        treeShake,
        ...(hasBudgets
          ? {
              budgets: {
                maxCssBytes,
                maxMinifiedCssBytes,
                maxGzipBytes,
                minAdoptionPct,
                maxUnusedTokens,
              },
            }
          : {}),
      });
      const fmt = getFlag(rest, "--format") ?? "json";
      if (fmt === "pretty") {
        console.log(formatAnalyzePretty(report));
      } else {
        console.log(JSON.stringify(report, null, 2));
      }
      return report.budgets && !report.budgets.passed ? 1 : 0;
    }

    if (cmd === "schema") {
      const kind = getFlag(rest, "--kind") ?? "contract";
      const schemaObj =
        kind === "dtcg" ? generateDtcgJsonSchema() : generateContractJsonSchema();
      const content = JSON.stringify(schemaObj, null, 2);
      const outPath = getFlag(rest, "--out");
      if (outPath) {
        const resolvedOut = resolve(outPath);
        mkdirSync(dirname(resolvedOut), { recursive: true });
        writeFileSync(resolvedOut, content);
        console.log(
          JSON.stringify(
            {
              generated: true,
              kind,
              outPath: resolvedOut,
              bytes: Buffer.byteLength(content, "utf8"),
            },
            null,
            2
          )
        );
      } else {
        console.log(content);
      }
      return 0;
    }

    if (cmd === "export") {
      const contract = await loadContractFromFlags(rest, cwd);
      const format = getFlag(rest, "--format") ?? "dtcg";
      const outPath = getFlag(rest, "--out");
      const minify = hasFlag(rest, "--minify");
      const scope = getFlag(rest, "--scope");
      const emitTypedProperties = hasFlag(rest, "--typed-properties");

      let content: string;
      if (format === "css") {
        content = emitContractCss(contract, {
          backend: "kiku-native",
          minify,
          scope,
          emitTypedProperties,
        }).css;
      } else if (format === "css-vars") {
        content = exportCssVariablesOnly(contract);
      } else if (format === "figma-variables") {
        content = JSON.stringify(exportFigmaVariablesJson(contract), null, 2);
      } else if (format === "json") {
        content = JSON.stringify(contract, null, 2);
      } else if (format === "tailwind-v4") {
        content = exportTailwindV4ThemeCss(contract);
      } else if (format === "ts") {
        content = exportTypeScriptTokens(contract);
      } else {
        content = JSON.stringify(exportDtcgTokens(contract), null, 2);
      }

      if (outPath) {
        const resolvedOut = resolve(outPath);
        mkdirSync(dirname(resolvedOut), { recursive: true });
        writeFileSync(resolvedOut, content);
        console.log(
          JSON.stringify(
            {
              exported: true,
              format,
              outPath: resolvedOut,
              bytes: Buffer.byteLength(content, "utf8"),
            },
            null,
            2
          )
        );
      } else {
        console.log(content);
      }
      return 0;
    }

    if (cmd === "playground") {
      const contract = await loadContractFromFlags(rest, cwd);
      const outPath = resolve(getFlag(rest, "--out") ?? join(cwd, ".kiku", "playground.html"));
      const generated = generatePlaygroundHtml(contract, { title: getFlag(rest, "--title") });
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, generated.html);
      console.log(
        JSON.stringify(
          {
            generated: true,
            outPath,
            cssBytes: generated.cssBytes,
            matrixRows: generated.matrixRows,
            themes: generated.themes,
          },
          null,
          2
        )
      );
      return 0;
    }

    if (cmd === "typegen") {
      const contract = await loadContractFromFlags(rest, cwd, undefined, positionals[0] ?? ".");
      const outPath = resolve(getFlag(rest, "--out") ?? join(cwd, ".kiku", "kiku.d.ts"));
      const includeCustomElements = !hasFlag(rest, "--no-jsx");
      const dts = generateContractDts(contract, { includeCustomElements });
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, dts);
      console.log(
        JSON.stringify(
          {
            generated: true,
            outPath,
            contractHash: contract.contractHash,
            roles: Object.keys(contract.roles),
            includeCustomElements,
            bytes: Buffer.byteLength(dts, "utf8"),
          },
          null,
          2
        )
      );
      return 0;
    }

    if (cmd === "compile") {
      const target = positionals[0] ?? ".";
      const backendArg = getFlag(rest, "--backend");
      const backend: CompileBackend =
        backendArg === "kiku-native" ? "kiku-native" : "tailwind-v4";
      const outCssPath = getFlag(rest, "--out");
      const devInstrumentation = hasFlag(rest, "--dev");
      const minify = hasFlag(rest, "--minify");
      const treeShake = hasFlag(rest, "--tree-shake");
      const emitTypedProperties = hasFlag(rest, "--typed-properties");
      const scope = getFlag(rest, "--scope");
      const watchMode = hasFlag(rest, "--watch");

      const audit = hasFlag(rest, "--audit");
      if (audit && (backend !== "kiku-native" || watchMode)) {
        throw new Error("compile --audit requires --backend kiku-native and cannot be used with --watch");
      }
      const compareFlags = ["--compare-css", "--compare-url", "--compare-html", "--compare-report-html"] as const;
      const compare = compareFlags.some(flag => valueFlagMatches(rest, flag).length > 0);
      const browser = getBrowserFlag(rest);
      const [baselinePath, compareUrl, compareHtml, compareReportHtml] = compareFlags.map(flag => getFlag(rest, flag));
      const compareViewports = getFlag(rest, "--viewports");
      if (compare && (!baselinePath || (compareUrl === undefined) === (compareHtml === undefined) ||
          backend !== "kiku-native" || audit || watchMode)) {
        throw new Error("compile --compare-css requires --backend kiku-native and exactly one of --compare-url or --compare-html, without --watch or --audit");
      }
      const themePath = findThemeCss(rest, cwd, target);

      const project = {
        targetDir: target, cwd, backend, devInstrumentation, minify, treeShake, emitTypedProperties, scope,
        includeTests: hasFlag(rest, "--include-tests"),
        designMdPath: getFlag(rest, "--design"), themeCssPath: themePath,
        contractPath: getFlag(rest, "--contract"), tokensJsonPath: getFlag(rest, "--tokens"),
      };
      if (watchMode) {
        const controller = await watchKikuProject({
          ...project,
          outCssPath: outCssPath ?? join(cwd, ".kiku", "kiku.css"),
          outDtsPath: getFlag(rest, "--dts"),
          onRebuild(res) {
            console.log(JSON.stringify({ event: "rebuilt", ...res }));
          },
        });
        console.log(JSON.stringify({ event: "watching", ...controller.initial }));
        await new Promise<void>((resPromise) => {
          const shutdown = () => {
            controller.stop();
            resPromise();
          };
          process.once("SIGINT", shutdown);
          process.once("SIGTERM", shutdown);
        });
        return 0;
      }

      const { contract, files, candidates, unresolved = [], acknowledged = [], staticFolds, dynamicLookups, instrumentedElements, emitCss } =
        await compileProject(project);
      if (unresolved.length) {
        const hint = audit ? "" : " Run compile --backend kiku-native --audit for details.";
        console.error(`Native class extraction is incomplete at ${unresolved.length} location(s).${hint}`);
      }
      const nativeExit = unresolved.length && hasFlag(rest, "--strict") ? 1 : 0;
      if (audit) {
        console.log(JSON.stringify({
          backend, filesTransformed: files.length,
          nativeReadiness: analyzeNativeReadiness(candidates, contract, unresolved, acknowledged),
        }, null, 2));
        return nativeExit;
      }

      const emitted = emitCss();

      const parity = baselinePath === undefined ? undefined : await compareCssParity({
        baselineCss: readFileSync(resolve(baselinePath), "utf8"),
        candidateCss: emitted.css,
        browser,
        allowRedirects: hasFlag(rest, "--allow-redirects"),
        viewports: compareViewports ? parseList(compareViewports) : undefined,
        ...(compareUrl !== undefined ? { url: compareUrl } : { html: readFileSync(resolve(compareHtml!), "utf8") }),
      });

      if (outCssPath) {
        mkdirSync(dirname(resolve(outCssPath)), { recursive: true });
        writeFileSync(resolve(outCssPath), emitted.css);
      }

      if (parity) {
        if (compareReportHtml) {
          const path = resolve(compareReportHtml);
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, generateParityReportHtml(parity));
        }
        console.log(JSON.stringify({ nativeReadiness: analyzeNativeReadiness(candidates, contract, unresolved, acknowledged), parity }, null, 2));
        return parity.mismatchedProperties === 0 ? nativeExit : 1;
      }

      console.log(
        JSON.stringify(
          {
            backend: emitted.backend,
            minify,
            treeShaken: emitted.treeShaken,
            filesTransformed: files.length,
            staticFolds,
            dynamicLookups,
            instrumentedElements,
            cssBytes: emitted.bytes,
            cssGzipBytes: emitted.gzipBytes,
            emittedRoleRules: emitted.emittedRoleRules,
            emittedLayoutRules: emitted.emittedLayoutRules,
            ...(outCssPath ? { outPath: resolve(outCssPath) } : {}),
          },
          null,
          2
        )
      );
      return nativeExit;
    }

    if (cmd === "lift") {
      console.error("The lift codemod is disabled in v0.1.0 to avoid unsafe TSX rewrites.");
      return 2;
    }

    if (cmd === "check") {
      if (hasFlag(rest, "--fix")) {
        console.error("--fix is disabled in v0.1.0 to avoid unsafe TSX rewrites; run kiku check --format json and apply fixes explicitly");
        return 2;
      }
      const target = positionals[0] ?? ".";
      const manifestPath = getFlag(rest, "--manifest") ?? join(cwd, ".kiku", "manifest.json");
      const acceptBaseline = hasFlag(rest, "--accept-baseline");
      const format = parseOutputFormat(rest);
      const fixDryRun = hasFlag(rest, "--fix-dry-run");
      const reportHtmlPath = getFlag(rest, "--report-html");

      const contractPath = findContractFile(rest, cwd);
      const contract = await loadContractFromFlags(rest, cwd, contractPath, target);
      const files = collectSourceFiles(target, { excludeTests: !hasFlag(rest, "--include-tests") });
      const result = runStaticCheck({
        contract,
        files,
        cwd,
        manifestPath,
        acceptBaseline,
        enforcePolicy: contractPath !== undefined || hasFlag(rest, "--strict-policy"),
      });

      const fixResult = fixDryRun ? applyStaticFixes({
        files,
        diagnostics: result.diagnostics,
        contract,
        cwd,
        write: false,
      }) : undefined;

      if (reportHtmlPath) {
        const resolvedReport = resolve(reportHtmlPath);
        const rendered = generateAuditReportHtml({ contract, staticReport: result });
        mkdirSync(dirname(resolvedReport), { recursive: true });
        writeFileSync(resolvedReport, rendered.html);
      }

      if (format === "compact") {
        console.log(formatStaticCompact(result));
      } else if (format === "pretty") {
        console.log(formatStaticPretty(result));
      } else if (format === "sarif") {
        console.log(formatStaticSarif(result));
      } else {
        console.log(
          JSON.stringify(
            fixResult ? { ...result, autofix: fixResult } : result,
            null,
            2
          )
        );
      }
      return result.passed ? 0 : 1;
    }

    if (cmd === "probe-menu" || cmd === "probe-size") {
      const url = positionals[0];
      const target = getFlag(rest, "--target");
      if (!url || !target) throw new Error(`${cmd} requires <url> and --target <selector>`);
      const budgetMs = parsePositiveIntFlag(rest, "--budget", " in milliseconds");
      const { KikuOracleEngine, requireHttpUrl } = await import("./oracle.ts");
      requireHttpUrl(url);
      const engine = new KikuOracleEngine();
      try {
        if (cmd === "probe-size") {
          const observe = getFlag(rest, "--observe");
          if (!observe) throw new Error("probe-size requires --observe <selector>");
          const minHeight = parsePositiveIntFlag(rest, "--min-height", " in CSS pixels");
          const { parseViewport } = await import("./probe-page.ts");
          const viewport = parseViewport(getFlag(rest, "--viewport") ?? "1280x800");
          const { probeSize } = await import("./size-probe.ts");
          const browser = await engine.ensureBrowser<import("playwright-core").Browser>();
          const result = await probeSize(browser, url, { target, observe, minHeight, viewport, budgetMs });
          console.log(JSON.stringify(result));
          return result.verdict === "met" ? 0 : result.verdict === "violated" ? 1 : 2;
        }
        const { probeMenuSelection } = await import("./menu-selection.ts");
        const browser = await engine.ensureBrowser<import("playwright-core").Browser>();
        const result = await probeMenuSelection(browser, url, target, budgetMs ?? 15000);
        console.log(JSON.stringify(result));
        return result.verdict === "retained" ? 0 : result.verdict === "lost" ? 1 : 2;
      } finally {
        await engine.close();
      }
    }

    if (cmd === "verify") {
      const browser = getBrowserFlag(rest);
      const timeoutBudgetMs =
        parsePositiveIntFlag(rest, "--budget", " in milliseconds") ??
        parsePositiveIntFlag(rest, "--timeout-budget-ms", " in milliseconds");
      const serverTimeoutMs = parsePositiveIntFlag(rest, "--server-timeout", " in milliseconds");
      const maxRoutes = parsePositiveIntFlag(rest, "--max-routes", "");
      const url = positionals[0];
      if (!url) {
        console.error("Missing required <url> argument");
        return 2;
      }
      const viewportsArg = getFlag(rest, "--viewports");
      const manifestPath = getFlag(rest, "--manifest");
      const storageStatePath = getFlag(rest, "--storage-state");
      const targetSelector = getFlag(rest, "--target");
      const mode = getFlag(rest, "--mode") === "component" ? "component" : "route";
      const blockMutations =
        getFlag(rest, "--block-mutations") === "always" ? "always" : "probe-only";
      const acceptBaseline = hasFlag(rest, "--accept-baseline");
      const routesArg = getFlag(rest, "--routes");
      const crawlMode = hasFlag(rest, "--crawl");
      const cmdArg = getFlag(rest, "--cmd");
      const screenshotsDir = getFlag(rest, "--screenshots-dir");
      const reportHtmlPath = getFlag(rest, "--report-html");
      const captureScreenshots = Boolean(reportHtmlPath || screenshotsDir);
      const format = parseOutputFormat(rest);

      const beforeUrl = getFlag(rest, "--before-url");
      const emulateIPhone = hasFlag(rest, "--emulate-iphone");
      if (emulateIPhone && (crawlMode || routesArg !== undefined || (browser && browser !== "chromium"))) {
        throw new Error("--emulate-iphone requires Chromium and a single verify URL");
      }
      const save = getFlag(rest, "--save-actions");
      const compare = getFlag(rest, "--compare-actions");
      const review = beforeUrl || save || compare ? await import("./action-review.ts") : undefined;
      if (review && (crawlMode || routesArg || maxRoutes || manifestPath || storageStatePath || acceptBaseline ||
          hasFlag(rest, "--allow-redirects") || getFlag(rest, "--block-mutations") === "probe-only" ||
          captureScreenshots || mode !== "route")) {
        throw new Error("Action review requires one route, blocked mutations and no redirects, credentials, manifests or captures");
      }
      const request = review?.prepareActionReview(url, beforeUrl, save, compare);

      return await withManagedServer(
        { url, command: cmdArg, cwd, timeoutMs: serverTimeoutMs },
        async () => {
          const { KikuOracleEngine } = await import("./oracle.ts");
          const engine = new KikuOracleEngine({ browser });
          try {
            if (crawlMode || routesArg !== undefined) {
              const report = crawlMode
                ? await engine.crawlAndVerify(url, {
                    maxRoutes,
                    seedRoutes: routesArg !== undefined ? parseList(routesArg) : undefined,
                    viewports: viewportsArg ? parseList(viewportsArg) : undefined,
                    manifestPath,
                    storageStatePath,
                    targetSelector,
                    mode,
                    blockMutations,
                    acceptBaseline,
                    allowRedirects: hasFlag(rest, "--allow-redirects"),
                    timeoutBudgetMs,
                    captureScreenshots,
                    screenshotsDir,
                  })
                : await engine.verifyRoutes(url, parseList(routesArg!), {
                    viewports: viewportsArg ? parseList(viewportsArg) : undefined,
                    manifestPath,
                    storageStatePath,
                    targetSelector,
                    mode,
                    blockMutations,
                    acceptBaseline,
                    allowRedirects: hasFlag(rest, "--allow-redirects"),
                    timeoutBudgetMs,
                    captureScreenshots,
                    screenshotsDir,
                  });
              if (reportHtmlPath) {
                const resolvedReport = resolve(reportHtmlPath);
                const allIds = report.routes.flatMap((r) => r.report.violations.map((v) => v.id));
                const rendered = generateAuditReportHtml({
                  multiRouteReport: report,
                  screenshotsByViolationId: engine.getViolationScreenshots(allIds),
                });
                mkdirSync(dirname(resolvedReport), { recursive: true });
                writeFileSync(resolvedReport, rendered.html);
              }
              if (format === "compact") {
                console.log(formatMultiRouteCompact(report));
              } else if (format === "pretty") {
                console.log(formatMultiRoutePretty(report));
              } else if (format === "sarif") {
                console.log(formatMultiRouteSarif(report));
              } else {
                console.log(JSON.stringify(report, null, 2));
              }
              return verificationExitCode(report.summary.passed, report.partial);
            }

            const options: import("./oracle.ts").VerifyOptions = {
              url,
              emulateIPhone,
              viewports: viewportsArg ? parseList(viewportsArg) : undefined,
              manifestPath,
              storageStatePath,
              targetSelector,
              mode,
              blockMutations,
              acceptBaseline,
              allowRedirects: hasFlag(rest, "--allow-redirects"),
              timeoutBudgetMs,
              captureScreenshots,
              screenshotsDir,
            };
            const report = request && review
              ? await review.reviewActions(engine, options, request)
              : await engine.verify(options);
            if (reportHtmlPath) {
              const resolvedReport = resolve(reportHtmlPath);
              const rendered = generateAuditReportHtml({
                runtimeReport: report,
                screenshotsByViolationId: engine.getViolationScreenshots(
                  report.violations.map((v) => v.id)
                ),
              });
              mkdirSync(dirname(resolvedReport), { recursive: true });
              writeFileSync(resolvedReport, rendered.html);
            }
            if (format === "compact") {
              console.log(formatOracleCompact(report));
            } else if (format === "pretty") {
              console.log(formatOraclePretty(report));
            } else if (format === "sarif") {
              console.log(formatOracleSarif(report));
            } else {
              console.log(JSON.stringify(report, null, 2));
            }
            return verificationExitCode(report.summary.passed, report.partial);
          } finally {
            await engine.close();
          }
        }
      );
    }

    if (cmd === "audit") {
      const target = positionals[0] ?? ".";
      const url = getFlag(rest, "--url");
      if (!url) {
        const format = getFlag(rest, "--format");
        console.error("Missing required --url <url> flag for audit" + (format ? " with --format " + format : ""));
        return 2;
      }
      const timeoutBudgetMs =
        parsePositiveIntFlag(rest, "--budget", " in milliseconds") ??
        parsePositiveIntFlag(rest, "--timeout-budget-ms", " in milliseconds");
      const serverTimeoutMs = parsePositiveIntFlag(rest, "--server-timeout", " in milliseconds");
      const maxRoutes = parsePositiveIntFlag(rest, "--max-routes", "");
      const browser = getBrowserFlag(rest);
      const manifestPath = getFlag(rest, "--manifest") ?? join(cwd, ".kiku", "manifest.json");
      const viewportsArg = getFlag(rest, "--viewports");
      const storageStatePath = getFlag(rest, "--storage-state");
      const acceptBaseline = hasFlag(rest, "--accept-baseline");
      const routesArg = getFlag(rest, "--routes");
      const crawlMode = hasFlag(rest, "--crawl");
      const cmdArg = getFlag(rest, "--cmd");
      const screenshotsDir = getFlag(rest, "--screenshots-dir");
      const reportHtmlPath = getFlag(rest, "--report-html");
      const captureScreenshots = Boolean(reportHtmlPath || screenshotsDir);

      const contractPath = findContractFile(rest, cwd);
      const contract = await loadContractFromFlags(rest, cwd, contractPath, target);
      const files = collectSourceFiles(target, { excludeTests: !hasFlag(rest, "--include-tests") });
      const staticResult = runStaticCheck({
        contract,
        files,
        cwd,
        manifestPath,
        acceptBaseline,
        enforcePolicy: contractPath !== undefined || hasFlag(rest, "--strict-policy"),
      });

      return await withManagedServer(
        { url, command: cmdArg, cwd, timeoutMs: serverTimeoutMs },
        async () => {
          const { KikuOracleEngine } = await import("./oracle.ts");
          const engine = new KikuOracleEngine({ browser });
          try {
            if (crawlMode || routesArg !== undefined) {
              const multiRouteReport = crawlMode
                ? await engine.crawlAndVerify(url, {
                    maxRoutes,
                    seedRoutes: routesArg !== undefined ? parseList(routesArg) : undefined,
                    viewports: viewportsArg ? parseList(viewportsArg) : undefined,
                    manifestPath,
                    contract,
                    storageStatePath,
                    acceptBaseline,
                    allowRedirects: hasFlag(rest, "--allow-redirects"),
                    timeoutBudgetMs,
                    captureScreenshots,
                    screenshotsDir,
                  })
                : await engine.verifyRoutes(url, parseList(routesArg!), {
                    viewports: viewportsArg ? parseList(viewportsArg) : undefined,
                    manifestPath,
                    contract,
                    storageStatePath,
                    acceptBaseline,
                    allowRedirects: hasFlag(rest, "--allow-redirects"),
                    timeoutBudgetMs,
                    captureScreenshots,
                    screenshotsDir,
                  });
              if (reportHtmlPath) {
                const resolvedReport = resolve(reportHtmlPath);
                const allIds = multiRouteReport.routes.flatMap((r) =>
                  r.report.violations.map((v) => v.id)
                );
                const rendered = generateAuditReportHtml({
                  contract,
                  staticReport: staticResult,
                  multiRouteReport,
                  screenshotsByViolationId: engine.getViolationScreenshots(allIds),
                });
                mkdirSync(dirname(resolvedReport), { recursive: true });
                writeFileSync(resolvedReport, rendered.html);
              }
              const passed = staticResult.passed && multiRouteReport.summary.passed;
              const format = parseOutputFormat(rest);
              if (format === "compact") {
                console.log(formatAuditCompact(staticResult, multiRouteReport));
              } else if (format === "pretty") {
                console.log(formatStaticPretty(staticResult) + "\n" + formatMultiRoutePretty(multiRouteReport));
              } else if (format === "sarif") {
                const sarif = JSON.parse(formatStaticSarif(staticResult));
                sarif.runs.push(...JSON.parse(formatMultiRouteSarif(multiRouteReport)).runs);
                console.log(JSON.stringify(sarif, null, 2));
              } else {
                console.log(
                  JSON.stringify(
                    {
                      passed: passed && !multiRouteReport.partial,
                      static: staticResult,
                      runtime: multiRouteReport,
                    },
                    null,
                    2
                  )
                );
              }
              return verificationExitCode(passed, multiRouteReport.partial);
            }

            const runtimeReport = await engine.verify({
              url,
              viewports: viewportsArg ? parseList(viewportsArg) : undefined,
              manifestPath,
              contract,
              storageStatePath,
              acceptBaseline,
              allowRedirects: hasFlag(rest, "--allow-redirects"),
              timeoutBudgetMs,
              captureScreenshots,
              screenshotsDir,
            });
            if (reportHtmlPath) {
              const resolvedReport = resolve(reportHtmlPath);
              const rendered = generateAuditReportHtml({
                contract,
                staticReport: staticResult,
                runtimeReport,
                screenshotsByViolationId: engine.getViolationScreenshots(
                  runtimeReport.violations.map((v) => v.id)
                ),
              });
              mkdirSync(dirname(resolvedReport), { recursive: true });
              writeFileSync(resolvedReport, rendered.html);
            }
            const passed = staticResult.passed && runtimeReport.summary.passed;
            const format = parseOutputFormat(rest);
            if (format === "compact") {
              console.log(formatAuditCompact(staticResult, runtimeReport));
            } else if (format === "pretty") {
              console.log(formatStaticPretty(staticResult) + "\n" + formatOraclePretty(runtimeReport));
            } else if (format === "sarif") {
              const sarif = JSON.parse(formatStaticSarif(staticResult));
              sarif.runs.push(...JSON.parse(formatOracleSarif(runtimeReport)).runs);
              console.log(JSON.stringify(sarif, null, 2));
            } else {
              console.log(JSON.stringify({ passed: passed && !runtimeReport.partial, static: staticResult, runtime: runtimeReport }, null, 2));
            }
            return verificationExitCode(passed, runtimeReport.partial);
          } finally {
            await engine.close();
          }
        }
      );
    }

    if (cmd === "lsp") {
      const { startLspStdioServer } = await import("./lsp.ts");
      await startLspStdioServer({
        cwd,
        designMdPath: getFlag(rest, "--design"),
        themeCssPath: getFlag(rest, "--theme"),
        contractPath: getFlag(rest, "--contract"),
        tokensJsonPath: getFlag(rest, "--tokens"),
      });
      return 0;
    }

    if (cmd === "mcp") {
      const { startMcpStdioServer } = await import("./mcp.ts");
      await startMcpStdioServer();
      return 0;
    }

    if (cmd === "hook") {
      const client = positionals[0] as HarnessClient;
      const event = positionals[1] as HookEvent;
      const { raw, truncated } = await readHookStdin(process.stdin);
      const hookOptions: EvaluateAgentHookOptions = {
        client,
        event,
        cwd,
        target: getFlag(rest, "--target"),
        rawStdin: raw,
        stdinTruncated: truncated,
        contractPath: getFlag(rest, "--contract"),
        designMdPath: getFlag(rest, "--design"),
        themeCssPath: getFlag(rest, "--theme"),
        tokensJsonPath: getFlag(rest, "--tokens"),
        strictPolicy: hasFlag(rest, "--strict-policy"),
        includeTests: hasFlag(rest, "--include-tests"),
        url: getFlag(rest, "--url"),
        budgetMs: parsePositiveIntFlag(rest, "--budget", " in milliseconds"),
        maxLoops: parsePositiveIntFlag(rest, "--max-loops", ""),
        browser: getBrowserFlag(rest),
      };
      const result = await runHookInIsolatedWorker(hookOptions, cwd);
      process.stdout.write(`${JSON.stringify(result.output)}\n`);
      return 0;
    }

    console.error(`Unknown command: ${cmd}`);
    return 2;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 2;
  }
}

if (isDirectRun) {
  if (
    process.argv[2] === "--internal-hook-worker" &&
    process.env.KIKU_HOOK_WORKER === "1" &&
    typeof process.send === "function"
  ) {
    const expectedParentPid = Number(process.env.KIKU_HOOK_PPID || "0");
    delete process.env.KIKU_HOOK_WORKER;
    delete process.env.KIKU_HOOK_PPID;
    await runHookWorker(expectedParentPid);
  } else {
    // Let Node drain piped stdout before exiting, including large JSON reports.
    process.exitCode = await runCli(process.argv.slice(2));
  }
}
