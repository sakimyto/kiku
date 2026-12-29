import { createHash, randomBytes } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { resolveProjectSources } from "./project-sources.ts";
import { runStaticCheck } from "./static-check.ts";
import { generateAiRules } from "./ai-rules.ts";
import {
  formatComponentCode,
  getCatalogComponentById,
  getCatalogComponents,
  getCatalogSummary,
  type CatalogComponent,
  type ComponentCodeFormat,
} from "./catalog.ts";
import { parseCssColor } from "./color.ts";
import { formatCompactContract, parseContractBoundary, getContractDependencies, readCssWithLocalImports } from "./contract.ts";
import { auditContractMatrix } from "./doctor.ts";
import { exportDtcgTokens } from "./dtcg.ts";
import { KikuOracleEngine } from "./oracle.ts";
import { reportChecks } from "./oracle-delta.ts";
import { generateAccessiblePalette, rgbaToHex } from "./palette.ts";
import { parseSourceHint, proposeRuntimeFixFromText } from "./propose-fix.ts";
import {
  compactStatic, compactVerification, findingChanges, matchesVerificationReceipt, routeChanges,
  staticChanges, staticReceipt, verificationReceipt, verificationView,
  type FindingBaseline, type RouteBaseline, type StaticBaseline,
} from "./compact-oracle-report.ts";
import type { CompiledContract, KikuOracleReport, MultiRouteVerifyReport, StaticCheckResult } from "./types.ts";
import { KIKU_VERSION } from "./version.ts";

export interface McpRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface McpResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

// Shared protocol instructions are sent once during MCP initialization.
const replyInstructions = [
  "verify, probe_widget, check and audit default to full. With compact, send the receipt as ifMatch or set remember for a session handle.",
  "With changes or remembered compact, rerun with recheck alone. Keep the prior decision (including failures) on same or incomplete.",
  "Save the new recheck. Match base before patching. Audit patches omit unchanged halves.",
  "Reset on snapshots (no base, or explicit findings or routes). Delete removed IDs and replace or add upsert by ID.",
  "Replace changedRoutes by scope. Restore indices in restored from the initial clean routes (zero-based).",
].join(" ");

const verifyReplyFields = {
  remember: { type: "boolean" },
  recheck: { type: "string" },
  format: { enum: ["full", "compact", "changes"] },
  ifMatch: { type: "string" },
} as const;

const replayOnly = { required: ["recheck"], maxProperties: 1 } as const;
const freshRequest = { not: { required: ["recheck"] } } as const;
const urlOrReplay = [{ required: ["url"], ...freshRequest }, replayOnly] as const;

export const KIKU_MCP_TOOLS = [
  {
    name: "kiku_verify",
    description: "Verify UI states. iPhone emulation requires one URL and Chromium.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        ...verifyReplyFields,
        url: { type: "string" },
        emulateIPhone: { type: "boolean" },
        crawl: { type: "boolean" },
        maxRoutes: { type: "number" },
        routes: { type: "array", items: { type: "string" } },
        viewports: { type: "array", items: { type: "string" } },
        budgetMs: { type: "number" },
        browser: { enum: ["chromium", "firefox", "webkit"] },
        allowRedirects: { type: "boolean" },
        manifestPath: { type: "string" },
        storageStatePath: { type: "string" },
        mode: { enum: ["route", "component"] },
        blockMutations: { enum: ["probe-only", "always"] },
      },
      oneOf: urlOrReplay,
    },
  },
  {
    name: "kiku_probe_widget",
    description: "Probe one widget.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        ...verifyReplyFields,
        url: { type: "string" },
        triggerSelector: { type: "string" },
        viewport: { type: "string" },
        budgetMs: { type: "number" },
        browser: { enum: ["chromium", "firefox", "webkit"] },
        allowRedirects: { type: "boolean" },
        storageStatePath: { type: "string" },
      },
      oneOf: [
        { required: ["url", "triggerSelector"], ...freshRequest },
        replayOnly,
      ],
    },
  },
  {
    name: "kiku_inspect_violation",
    description: "Inspect cached finding.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        violationId: { type: "string" },
        detail: { enum: ["full", "fixHint"] },
      },
      required: ["violationId"],
    },
  },
  {
    name: "kiku_check",
    description: "Check source.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        ...verifyReplyFields,
        target: { type: "string" },
        strictPolicy: { type: "boolean" },
        includeTests: { type: "boolean" },
      },
      oneOf: [freshRequest, replayOnly],
    },
  },
  {
    name: "kiku_audit",
    description: "Check source and verify UI.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        ...verifyReplyFields,
        url: { type: "string" },
        target: { type: "string" },
        crawl: { type: "boolean" },
        maxRoutes: { type: "number" },
        routes: { type: "array", items: { type: "string" } },
        viewports: { type: "array", items: { type: "string" } },
        budgetMs: { type: "number" },
        browser: { enum: ["chromium", "firefox", "webkit"] },
        allowRedirects: { type: "boolean" },
        strictPolicy: { type: "boolean" },
        includeTests: { type: "boolean" },
        manifestPath: { type: "string" },
        storageStatePath: { type: "string" },
        mode: { enum: ["route", "component"] },
        blockMutations: { enum: ["probe-only", "always"] },
      },
      oneOf: urlOrReplay,
    },
  },
  {
    name: "kiku_find_component",
    description: "Search Kiku Reference.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        id: { type: "string" },
        query: { type: "string" },
        layer: { enum: ["zero-js", "js-extension"] },
        category: { type: "string" },
        format: { enum: ["html", "react", "vue"] },
        limit: { type: "number" },
        includeHtml: { type: "boolean" },
      },
    },
  },
  {
    name: "kiku_generate_palette",
    description: "Generate accessible palette.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        brand: { type: "string" },
        name: { type: "string" },
        target: { enum: ["aa", "aaa"] },
        includeHighContrast: { type: "boolean" },
      },
      required: ["brand"],
    },
  },
  {
    name: "kiku_propose_fix",
    description: "Preview patch. Optional apply and verify with rollback.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        violationId: { type: "string" },
        filePath: { type: "string" },
        line: { type: "number" },
        apply: { type: "boolean" },
        verify: { type: "boolean" },
        url: { type: "string" },
        settleMs: { type: "number" },
      },
      required: ["violationId"],
    },
  },
] as const;

export const KIKU_MCP_RESOURCES = [
  {
    uri: "kiku://contract/compact",
    name: "Compact Kiku Design Contract",
    description:
      "Compact <=300-token summary of design tokens, layers, motion, roles, and aesthetics budgets.",
    mimeType: "text/plain",
  },
  { uri: "kiku://contract/matrix", name: "Contract audit matrix", mimeType: "application/json" },
  { uri: "kiku://contract/rules", name: "Contract rules", mimeType: "text/markdown" },
  { uri: "kiku://components", name: "Kiku Reference component catalog", mimeType: "application/json" },
] as const;

const CATALOG_URI = "kiku://components";
const CATALOG_RESOURCE_TEMPLATES = [
  {
    uriTemplate: CATALOG_URI,
    name: "Kiku Reference component catalog",
    description: "Browse verified components and counts by layer.",
  },
  {
    uriTemplate: `${CATALOG_URI}/{layer}`,
    name: "Kiku Reference components by layer",
    description: "Browse the zero-js or js-extension layer.",
  },
  {
    uriTemplate: `${CATALOG_URI}/search/{query}`,
    name: "Search Kiku Reference components",
    description: "Search by keyword and get matching verified HTML snippets.",
  },
  {
    uriTemplate: `${CATALOG_URI}/item/{id}`,
    name: "Kiku Reference component",
    description: "Get verified HTML, semantic classes, and behavior notes for a component ID.",
  },
].map((template) => ({ ...template, mimeType: "application/json" }));

function getCatalogComponentIndex(layer?: CatalogComponent["layer"]) {
  return getCatalogComponents({ layer }).map(({ html, ...entry }) => entry);
}

function readCatalogResource(uri: string) {
  if (uri === CATALOG_URI) {
    return { ...getCatalogSummary(), components: getCatalogComponentIndex() };
  }
  if (!uri.startsWith(`${CATALOG_URI}/`)) return undefined;

  const match = /^(?:(search|item)\/)?([^/?#]+)$/.exec(uri.slice(CATALOG_URI.length + 1));
  if (!match?.[2]) return undefined;
  const [, route, encoded] = match;
  let value: string;
  try {
    value = decodeURIComponent(encoded);
  } catch {
    return undefined;
  }

  if (route === "search") {
    const components = getCatalogComponents({ query: value });
    return { query: value, total: components.length, components };
  }
  if (route === undefined && (value === "zero-js" || value === "js-extension")) {
    const components = getCatalogComponentIndex(value);
    return { layer: value, total: components.length, components };
  }
  return getCatalogComponentById(value);
}

function assertInside(root: string, path: string) {
  const rel = relative(root, path);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) {
    throw new Error("Path is outside the working directory");
  }
}

// Validate each existing ancestor, including links, even if the leaf does not exist yet.
function workspacePath(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("Expected a nonempty path");
  const cwd = process.cwd();
  const path = resolve(cwd, value);
  assertInside(cwd, path);
  const root = realpathSync(cwd);
  let current = root;
  try {
    for (const part of relative(cwd, path).split(sep)) {
      current = join(current, part);
      if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
        current = realpathSync(current);
        assertInside(root, current);
      }
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") throw missingPath(path);
    throw error;
  }
  return current;
}

function missingPath(path: string) {
  return Object.assign(new Error(`Path does not exist: ${relative(process.cwd(), path)}`), { code: "ENOENT" });
}

function checkFiles(target: string, includeTests: boolean): string[] {
  const files: string[] = [];
  const seen = new Set<string>();
  function visit(path: string, root: boolean) {
    let canonical: string;
    try {
      canonical = workspacePath(path);
    } catch (error) {
      if (!root && (error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    const stat = statSync(canonical, { throwIfNoEntry: false });
    if (!stat) {
      if (root) throw missingPath(path);
      return;
    }
    if (stat.isFile() && (root || /\.(tsx|jsx|html?|astro|svelte|vue)$/i.test(path))) {
      files.push(canonical);
    } else if (stat.isDirectory() && !seen.has(canonical)) {
      seen.add(canonical);
      for (const name of readdirSync(canonical)) {
        if (name.startsWith(".") || name === "node_modules") continue;
        if (!includeTests && (name === "__tests__" || /\.(test|spec)\.[^.]+$/i.test(name))) continue;
        visit(join(canonical, name), false);
      }
    }
  }
  visit(target, true);
  return files;
}

let cachedContract: { key: string; value: CompiledContract } | undefined;

async function resolveDefaultContract(target?: string): Promise<CompiledContract> {
  const cwd = process.cwd();
  const sources = resolveProjectSources({ cwd, target });
  // Hash exactly the CSS sent to the parser, including nested imports whose
  // creation, removal or edit leaves the entry file untouched.
  const themeCssContent = sources.themeCssPath ? readCssWithLocalImports(sources.themeCssPath) : undefined;
  const cssDigest = themeCssContent && createHash("sha256").update(themeCssContent).digest("hex");
  function cacheKey() {
    const deps = sources.contractPath ? getContractDependencies(sources.contractPath) : [];
    const paths = [...new Set([...Object.values(sources), ...deps].filter((p): p is string => !!p))];
    return JSON.stringify([cwd, cssDigest, paths.map(path => [path,
      statSync(path, { bigint: true, throwIfNoEntry: false })?.mtimeNs.toString()])]);
  }
  const key = cacheKey();
  if (cachedContract?.key === key) return cachedContract.value;
  const value = await parseContractBoundary({ ...sources, themeCssContent });
  // A new dependency or concurrent edit needs a stable read before caching.
  if (cacheKey() === key) cachedContract = { key, value };
  return value;
}

function validateArgs(toolName: string, args: Record<string, unknown>) {
  const schema = KIKU_MCP_TOOLS.find(tool => tool.name === toolName)!.inputSchema;
  if ("oneOf" in schema && Object.hasOwn(args, "recheck")) {
    if (Object.keys(args).length !== 1) throw new Error("recheck must be the only argument");
  } else {
    const fresh = "oneOf" in schema ? schema.oneOf[0] : schema;
    const required = "required" in fresh ? fresh.required : [];
    for (const key of required) if (!Object.hasOwn(args, key)) throw new Error(`${key} is required`);
  }
  const properties: Record<string, { type?: string; items?: { type: string }; enum?: readonly string[] }> = schema.properties;
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(properties, key)) throw new Error(`Unknown argument: ${key}`);
    const rule = properties[key]!;
    // String enums already constrain the JSON type. Keep the original type error for non-strings.
    const type = rule.type ?? "string";
    if (type === "array") {
      if (!Array.isArray(value)) throw new Error(`${key} must be an array`);
      if (value.some(item => typeof item !== rule.items?.type)) throw new Error(`${key} items must be ${rule.items?.type}`);
    } else if (typeof value !== type || (type === "number" && !Number.isFinite(value as number))) {
      throw new Error(`${key} must be ${type}`);
    }
    if (rule.enum && !rule.enum.includes(value as string)) {
      throw new Error(`${key} must be one of ${rule.enum.join(", ")}`);
    }
  }
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name} must be a nonempty string`);
  return value;
}

function toolUrl(value: unknown): string {
  const url = requiredString(value, "url");
  if (!["http:", "https:"].includes(new URL(url).protocol)) throw new Error("Expected an HTTP(S) URL");
  return url;
}

function optionalBudgetMs(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new Error("budgetMs must be a positive integer");
  }
  return value;
}

function optionalMaxRoutes(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 100) {
    throw new Error("maxRoutes must be an integer between 1 and 100");
  }
  return value;
}

function optionalBrowser(value: unknown): "chromium" | "firefox" | "webkit" | undefined {
  return value === undefined ? undefined : (value as "chromium" | "firefox" | "webkit");
}

function toolResult(id: McpResponse["id"], value: unknown): McpResponse {
  return {
    jsonrpc: "2.0",
    id,
    result: { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value },
  };
}

type RuntimeReport = KikuOracleReport | MultiRouteVerifyReport;
type RuntimeBaseline = RouteBaseline | FindingBaseline;
type Baseline = RuntimeBaseline | { static: StaticBaseline; runtime?: RuntimeBaseline };
type Prior = { handle: string; baseline: Baseline };
type SingleReplay = NonNullable<Parameters<KikuOracleEngine["verify"]>[1]>;
type RouteReplay = NonNullable<Parameters<KikuOracleEngine["verifyRoutes"]>[3]>;
type RememberedVerification = {
  tool: string;
  cwd: string;
  args: Record<string, unknown>;
  baseline?: Baseline;
  replay?: SingleReplay;
  routeReplay?: RouteReplay;
};
const recentVerifications = new WeakMap<KikuOracleEngine, Map<string, RememberedVerification>>();
const maxRechecks = 64;

function rememberVerification(engine: KikuOracleEngine, entry: RememberedVerification,
  report?: RuntimeReport, handle?: string) {
  // Another visit can replace the engine's URL baseline before this handle is used.
  if (report) {
    if ("routes" in report) {
      entry.routeReplay = report.routes.map(({ url, report }) => {
        const checks = reportChecks.get(report);
        if (!checks) throw new Error("Cannot save a recheck with missing route evidence");
        return { url, scope: checks.scope, failed: checks.failed, ids: report.violations.map(v => v.id) };
      });
    } else {
      const checks = reportChecks.get(report);
      if (checks) entry.replay = { scope: checks.scope, failed: checks.failed, ids: report.violations.map(v => v.id) };
    }
  }
  const recent = recentVerifications.get(engine) ?? new Map<string, RememberedVerification>();
  recentVerifications.set(engine, recent);
  if (handle) recent.delete(handle);
  else {
    // Decimal encodes in at most seven number tokens. Evidence is compared with the full digest.
    do { handle = randomBytes(8).readBigUInt64BE().toString(); } while (recent.has(handle));
  }
  recent.set(handle, entry);
  if (recent.size > maxRechecks) recent.delete(recent.keys().next().value!);
  return handle;
}

function sameResult(id: McpResponse["id"]): McpResponse {
  return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "same" }], structuredContent: { same: true } } };
}

function runtimeChanges(report: RuntimeReport, contract: CompiledContract, last?: RuntimeBaseline) {
  return "routes" in report
    ? routeChanges(report, contract, last && "routes" in last ? last : undefined)
    : findingChanges(report, contract, last && "findings" in last ? last : undefined);
}

function compactResult(engine: KikuOracleEngine, tool: string, id: McpResponse["id"], args: Record<string, unknown>,
  report: RuntimeReport | undefined, render: (ifMatch: unknown) => "same" | Record<string, unknown>) {
  // A conditional request can register a previously stateless receipt, or register again after eviction.
  const entries = recentVerifications.get(engine);
  const cwd = process.cwd();
  const knownReceipt = (receipt: unknown) => entries && Array.from(entries).find(([, entry]) =>
    entry.tool === tool && entry.cwd === cwd && entry.args.ifMatch === receipt)?.[0];
  const registering = args.remember === true && args.ifMatch && !knownReceipt(args.ifMatch);
  const reply = render(registering ? undefined : args.ifMatch);
  if (reply === "same") return sameResult(id);
  if (args.remember !== true || typeof reply.receipt !== "string") return toolResult(id, reply);
  const handle = rememberVerification(engine, { tool, cwd, args: { ...args, ifMatch: reply.receipt } }, report, knownReceipt(reply.receipt));
  return toolResult(id, { ...reply, recheck: handle });
}

function verificationResult(engine: KikuOracleEngine, tool: string, id: McpResponse["id"], args: Record<string, unknown>, contract: CompiledContract,
  report: KikuOracleReport | MultiRouteVerifyReport, prior?: Prior): McpResponse {
  if (args.format === "changes") {
    const last = prior?.baseline;
    const result = runtimeChanges(report, contract, last && !("static" in last) ? last : undefined);
    if (result === "same") return sameResult(id);
    if (!result.baseline) return toolResult(id, result.body);
    const recheck = rememberVerification(engine, { tool, cwd: process.cwd(), args, baseline: result.baseline }, report);
    const patch = "routes" in report ? "changedRoutes" in result.body : !("findings" in result.body);
    const base = patch ? prior?.handle : undefined;
    return toolResult(id, { ...result.body, ...(base && { base }), recheck });
  }
  if (args.format !== "compact") return toolResult(id, report);
  return compactResult(engine, tool, id, args, report, ifMatch => compactVerification(report, { ...args, ifMatch }, contract));
}

function checkResult(engine: KikuOracleEngine, id: McpResponse["id"], args: Record<string, unknown>,
  contract: CompiledContract, report: StaticCheckResult, prior?: Prior) {
  const tool = "kiku_check";
  if (args.format === "compact") {
    return compactResult(engine, tool, id, args, undefined, ifMatch => {
      const receipt = staticReceipt(report, contract, args);
      return receipt === ifMatch ? "same" : { ...compactStatic(report), receipt };
    });
  }
  if (args.format !== "changes") return toolResult(id, report);
  const last = prior && "static" in prior.baseline ? prior.baseline.static : undefined;
  const result = staticChanges(report, contract, last);
  if (result === "same") return sameResult(id);
  const recheck = rememberVerification(engine, { tool, cwd: process.cwd(), args, baseline: { static: result.baseline } });
  return toolResult(id, { ...result.body, ...(last?.scope === result.baseline.scope && { base: prior?.handle }), recheck });
}

function auditResult(engine: KikuOracleEngine, id: McpResponse["id"], args: Record<string, unknown>,
  contract: CompiledContract, check: StaticCheckResult, report: RuntimeReport, prior?: Prior) {
  const tool = "kiku_audit";
  const staticErrors = check.diagnostics.filter(d => d.severity === "error").length;
  const staticWarnings = check.diagnostics.length - staticErrors;
  const live = report.summary;
  const runtimeErrors = "totalErrors" in live ? live.totalErrors : live.errorCount;
  const summary = {
    staticErrors, staticWarnings, runtimeErrors,
    runtimeWarnings: "totalWarnings" in live ? live.totalWarnings : live.warningCount,
    ...("routesChecked" in live && { routesChecked: live.routesChecked, routesFailed: live.routesFailed }),
    partial: report.partial, totalErrors: staticErrors + runtimeErrors,
  };
  const passed = check.passed && live.passed && !report.partial;
  const incomplete = (reasons?: readonly string[]) => ({
    passed: false, summary: { ...summary, partial: true },
    incomplete: reasons?.length ? reasons : ["unverified-runtime"],
  });
  if (args.format === "compact") {
    return compactResult(engine, tool, id, args, report, ifMatch => {
      // Only the combined receipt can acknowledge this audit. Never expose a half-receipt.
      const liveReceipt = verificationReceipt(report, args, contract);
      const receipt = liveReceipt && staticReceipt(check, contract, args, liveReceipt);
      if (matchesVerificationReceipt(report, receipt, ifMatch)) return "same";
      return { ...(receipt ? { passed, summary, receipt } : incomplete(report.partialReasons)),
        static: compactStatic(check), runtime: verificationView(report) };
    });
  }
  if (args.format !== "changes") return toolResult(id, { passed, summary, static: check, runtime: report });

  const last = prior && "static" in prior.baseline ? prior.baseline : undefined;
  const runtime = runtimeChanges(report, contract, last?.runtime);
  if (runtime !== "same" && !runtime.baseline) {
    return toolResult(id, { ...incomplete(runtime.body.incomplete), static: compactStatic(check), runtime: runtime.body });
  }
  const source = staticChanges(check, contract, last?.static);
  if (source === "same" && runtime === "same") return sameResult(id);
  // Both halves advance atomically. Reuse the unchanged half from this exact handle.
  const baseline = {
    static: source === "same" ? last!.static : source.baseline,
    runtime: runtime === "same" ? last!.runtime : runtime.baseline,
  };
  const recheck = rememberVerification(engine, { tool, cwd: process.cwd(), args, baseline }, report);
  return toolResult(id, { passed, summary, ...(source !== "same" && { static: source.body }),
    ...(runtime !== "same" && { runtime: runtime.body }),
    ...(last?.static.scope === baseline.static.scope && { base: prior?.handle }), recheck });
}

function safeParamString(value: unknown, field: string): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  throw new Error(`${field} must be a string`);
}

export async function handleMcpRequest(
  engine: KikuOracleEngine,
  req: McpRequest & { readonly id: string | number | null },
  contract?: CompiledContract
): Promise<McpResponse>;
export async function handleMcpRequest(
  engine: KikuOracleEngine,
  req: McpRequest,
  contract?: CompiledContract
): Promise<McpResponse | undefined>;
export async function handleMcpRequest(
  engine: KikuOracleEngine,
  req: McpRequest,
  contract?: CompiledContract
): Promise<McpResponse | undefined> {
  if (!req || typeof req !== "object" || Array.isArray(req)) {
    return {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid Request" },
    };
  }
  const hasId = Object.hasOwn(req, "id") && req.id !== undefined;
  if (typeof req.method !== "string" || req.method.length === 0) {
    return {
      jsonrpc: "2.0",
      id: hasId ? req.id! : null,
      error: { code: -32600, message: "Invalid Request" },
    };
  }
  // JSON-RPC 2.0 §4.1: a notification (valid request object with no id) must not receive a response.
  if (!hasId) {
    return undefined;
  }
  const id = req.id!;

  if (req.method === "ping") return { jsonrpc: "2.0", id, result: {} };

  if (req.method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        serverInfo: { name: "kiku-mcp", version: KIKU_VERSION },
        capabilities: { tools: {}, resources: {} },
        instructions: replyInstructions,
      },
    };
  }

  if (req.method === "resources/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: { resources: KIKU_MCP_RESOURCES },
    };
  }

  if (req.method === "resources/templates/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: { resourceTemplates: CATALOG_RESOURCE_TEMPLATES },
    };
  }

  if (req.method === "resources/read") {
    let uri: string;
    try {
      uri = safeParamString(req.params?.["uri"], "uri");
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: err instanceof Error ? err.message : "Invalid params" },
      };
    }
    if (uri === "kiku://contract/compact") {
      const resolved = contract ?? (await resolveDefaultContract());
      return {
        jsonrpc: "2.0",
        id,
        result: {
          contents: [
            {
              uri,
              mimeType: "text/plain",
              text: formatCompactContract(resolved),
            },
          ],
        },
      };
    }
    if (uri === "kiku://contract/matrix") {
      const resolved = contract ?? (await resolveDefaultContract());
      return {
        jsonrpc: "2.0",
        id,
        result: {
          contents: [
            {
              uri,
              mimeType: "application/json",
              text: JSON.stringify(auditContractMatrix(resolved), null, 2),
            },
          ],
        },
      };
    }
    if (uri === "kiku://contract/rules") {
      const resolved = contract ?? (await resolveDefaultContract());
      return {
        jsonrpc: "2.0",
        id,
        result: {
          contents: [
            {
              uri,
              mimeType: "text/markdown",
              text: generateAiRules(resolved, "agents"),
            },
          ],
        },
      };
    }
    const catalogResource = readCatalogResource(uri);
    if (catalogResource !== undefined) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          contents: [{ uri, mimeType: "application/json", text: JSON.stringify(catalogResource) }],
        },
      };
    }
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32602, message: `Unknown resource uri: ${uri}` },
    };
  }

  if (req.method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: { tools: KIKU_MCP_TOOLS },
    };
  }

  if (req.method === "tools/call") {
    let name: string;
    try {
      name = safeParamString(req.params?.["name"], "name");
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: err instanceof Error ? err.message : "Invalid params" },
      };
    }
    if (!KIKU_MCP_TOOLS.some(tool => tool.name === name)) {
      return { jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown tool: ${name}` } };
    }
    try {
      const raw = req.params?.["arguments"];
      if (raw !== undefined && (!raw || typeof raw !== "object" || Array.isArray(raw))) {
        throw new Error("Tool arguments must be an object");
      }
      let args = (raw ?? {}) as Record<string, unknown>;
      validateArgs(name, args);
      if (args.remember === true || args.format === "changes") args = structuredClone(args);
      let prior: Prior | undefined;
      let replay: RememberedVerification["replay"];
      let routeReplay: RememberedVerification["routeReplay"];
      if (typeof args.recheck === "string") {
        const entries = recentVerifications.get(engine);
        const entry = entries?.get(args.recheck);
        if (!entries || !entry || entry.tool !== name || entry.cwd !== process.cwd()) {
          throw new Error("Unknown recheck handle for this session, tool or workspace. Resend the original request.");
        }
        if (entry.baseline) prior = { handle: args.recheck, baseline: entry.baseline };
        replay = entry.replay;
        routeReplay = entry.routeReplay;
        entries.delete(args.recheck);
        entries.set(args.recheck, entry);
        args = entry.args;
      }
      if (args.remember === true && args.format !== "compact") throw new Error("remember requires format compact");
      if (args.ifMatch !== undefined && (args.format !== "compact" || !/^[A-Za-z0-9_-]{22}$/.test(String(args.ifMatch)))) {
        throw new Error("ifMatch requires format compact and a 22-character receipt");
      }
      if (name === "kiku_verify") {
        const url = toolUrl(args["url"]);
        const manifestPath = args.manifestPath === undefined ? undefined : workspacePath(args.manifestPath);
        if (manifestPath) workspacePath(join(dirname(manifestPath), "last-oracle.json"));
        const maxRoutes = optionalMaxRoutes(args["maxRoutes"]);
        const timeoutBudgetMs = optionalBudgetMs(args["budgetMs"]);
        const browser = optionalBrowser(args["browser"]);
        const allowRedirects = args["allowRedirects"] === true ? true : undefined;
        const routesArg = Array.isArray(args["routes"]) ? args["routes"].map(String) : undefined;
        const emulateIPhone = args.emulateIPhone === true;
        if (emulateIPhone && (args.crawl === true || routesArg !== undefined || (browser && browser !== "chromium"))) {
          throw new Error("emulateIPhone requires Chromium and a single verify URL");
        }
        if (args.format === "changes" && args.crawl !== true && routesArg?.length === 0) {
          throw new Error("format changes requires a nonempty routes list when supplied");
        }
        const commonOpts = {
          viewports: Array.isArray(args["viewports"])
            ? args["viewports"].map(String)
            : undefined,
          manifestPath,
          storageStatePath: args.storageStatePath === undefined ? undefined : workspacePath(args.storageStatePath),
          mode: (args["mode"] === "component" ? "component" : "route") as "route" | "component",
          blockMutations: (args["blockMutations"] === "always" ? "always" : "probe-only") as "probe-only" | "always",
          timeoutBudgetMs,
          browser,
          allowRedirects,
          contract: contract ?? (await resolveDefaultContract()),
        };
        const report = args["crawl"] === true
          ? await engine.crawlAndVerify(url, {
              ...commonOpts,
              maxRoutes,
              seedRoutes: routesArg,
            }, routeReplay)
          : routesArg !== undefined
            ? await engine.verifyRoutes(url, routesArg, commonOpts, routeReplay)
            : await engine.verify({ url, ...commonOpts, emulateIPhone }, replay);
        return verificationResult(engine, name, id, args, commonOpts.contract, report, prior);
      }

      if (name === "kiku_probe_widget") {
        const resolved = contract ?? (await resolveDefaultContract());
        const report = await engine.verify({
          url: toolUrl(args["url"]),
          viewports: args["viewport"] ? [String(args["viewport"])] : ["1280x800"],
          targetSelector: requiredString(args.triggerSelector, "triggerSelector"),
          storageStatePath: args.storageStatePath === undefined ? undefined : workspacePath(args.storageStatePath),
          contract: resolved,
          timeoutBudgetMs: optionalBudgetMs(args["budgetMs"]) ?? 1000,
          browser: optionalBrowser(args["browser"]),
          allowRedirects: args["allowRedirects"] === true ? true : undefined,
        }, replay);
        return verificationResult(engine, name, id, args, resolved, report, prior);
      }

      if (name === "kiku_check") {
        const target = workspacePath(args.target === undefined ? "." : args.target);
        const files = checkFiles(target, args.includeTests === true);
        const resolved = contract ?? (await resolveDefaultContract(target));
        const report = runStaticCheck({
          files,
          contract: resolved,
          enforcePolicy: args.strictPolicy === true || ["kiku.contract.ts", "kiku.contract.json"].some(
            file => statSync(file, { throwIfNoEntry: false })?.isFile()
          ),
        });
        return checkResult(engine, id, args, resolved, report, prior);
      }

      if (name === "kiku_audit") {
        const url = toolUrl(args["url"]);
        const target = workspacePath(args.target === undefined ? "." : args.target);
        const manifestPath = args.manifestPath === undefined ? undefined : workspacePath(args.manifestPath);
        if (manifestPath) workspacePath(join(dirname(manifestPath), "last-oracle.json"));
        const storageStatePath = args.storageStatePath === undefined ? undefined : workspacePath(args.storageStatePath);
        const maxRoutes = optionalMaxRoutes(args["maxRoutes"]);
        const timeoutBudgetMs = optionalBudgetMs(args["budgetMs"]);
        const browser = optionalBrowser(args["browser"]);
        const allowRedirects = args["allowRedirects"] === true ? true : undefined;
        const routesArg = Array.isArray(args["routes"]) ? args["routes"].map(String) : undefined;
        const resolved = contract ?? (await resolveDefaultContract(target));
        const staticReport = runStaticCheck({
          files: checkFiles(target, args.includeTests === true),
          contract: resolved,
          enforcePolicy: args.strictPolicy === true || ["kiku.contract.ts", "kiku.contract.json"].some(
            file => statSync(file, { throwIfNoEntry: false })?.isFile()
          ),
        });
        if (args.format === "changes" && args.crawl !== true && routesArg?.length === 0) {
          throw new Error("format changes requires a nonempty routes list when supplied");
        }
        const commonOpts = {
          viewports: Array.isArray(args["viewports"]) ? args["viewports"].map(String) : undefined,
          manifestPath,
          storageStatePath,
          mode: (args["mode"] === "component" ? "component" : "route") as "route" | "component",
          blockMutations: (args["blockMutations"] === "always" ? "always" : "probe-only") as "probe-only" | "always",
          timeoutBudgetMs,
          browser,
          allowRedirects,
          contract: resolved,
        };
        const runtime = args.crawl === true
          ? await engine.crawlAndVerify(url, { ...commonOpts, maxRoutes, seedRoutes: routesArg }, routeReplay)
          : routesArg !== undefined
            ? await engine.verifyRoutes(url, routesArg, commonOpts, routeReplay)
            : await engine.verify({ url, ...commonOpts }, replay);
        return auditResult(engine, id, args, resolved, staticReport, runtime, prior);
      }

      if (name === "kiku_find_component") {
        const format = (args.format as ComponentCodeFormat | undefined) ?? "html";
        if (args.id !== undefined) {
          const componentId = requiredString(args.id, "id").trim();
          const component = getCatalogComponentById(componentId);
          if (!component) throw new Error(`Unknown component id: ${componentId}`);
          return toolResult(id, {
            total: 1,
            format,
            component: { ...component, code: formatComponentCode(component, format) },
          });
        }
        const limitRaw = args.limit === undefined ? 10 : (args.limit as number);
        if (typeof limitRaw !== "number" || !Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > 100) {
          throw new Error("limit must be an integer between 1 and 100");
        }
        const matched = getCatalogComponents({
          layer: args.layer as CatalogComponent["layer"] | undefined,
          category: typeof args.category === "string" ? args.category : undefined,
          query: typeof args.query === "string" ? args.query : undefined,
        });
        const sliced = matched.slice(0, limitRaw);
        const includeHtml = args.includeHtml !== undefined ? args.includeHtml === true : sliced.length <= 10;
        const summary = getCatalogSummary();
        return toolResult(id, {
          catalogTotal: summary.total,
          matchedTotal: matched.length,
          returned: sliced.length,
          format,
          categories: summary.categories,
          components: includeHtml
            ? sliced.map((entry) => ({ ...entry, code: formatComponentCode(entry, format) }))
            : sliced.map(({ html: _html, ...entry }) => entry),
        });
      }

      if (name === "kiku_generate_palette") {
        const brand = requiredString(args.brand, "brand").trim();
        const parsedBrand = parseCssColor(brand);
        const target = args.target === "aaa" ? "aaa" : "aa";
        const minNormalContrast = target === "aaa" ? 7 : 4.5;
        const palette = generateAccessiblePalette({
          brand,
          name: typeof args.name === "string" && args.name.trim() ? args.name.trim() : "brand",
          minNormalContrast,
          includeHighContrast: args.includeHighContrast === true,
        });
        const compiled = await parseContractBoundary({ contractInput: palette.contractInput });
        const dtcg = exportDtcgTokens(compiled);
        const minRatio = palette.contrastChecks.reduce((acc, c) => Math.min(acc, c.ratio), 21);
        return toolResult(id, {
          brandInput: palette.brandInput,
          brandHex: rgbaToHex(parsedBrand.rgba),
          target,
          minNormalContrast,
          allPassed: palette.contrastChecks.every((c) => c.passed),
          minRatio,
          themes: palette.themes,
          surfaces: palette.surfaces,
          inks: palette.inks,
          borders: palette.borders,
          contrastChecks: palette.contrastChecks,
          outputs: {
            themeCss: palette.themeCss,
            contractTs: palette.contractTs,
            dtcgJson: JSON.stringify(dtcg, null, 2),
          },
        });
      }

      if (name === "kiku_propose_fix") {
        const violationId = requiredString(args.violationId, "violationId");
        const violation = engine.getCachedViolation(violationId);
        if (!violation) throw new Error(`Unknown violationId: ${violationId}`);
        const parsedHint = parseSourceHint(violation.target.sourceHint);
        const explicitFile = args.filePath !== undefined;
        const rawFile = explicitFile ? requiredString(args.filePath, "filePath") : parsedHint?.file ?? null;
        // Only inherit sourceHint.line when using sourceHint's own file (never mix a caller filePath with another file's line).
        const lineArg = args.line !== undefined ? (args.line as number) : explicitFile ? null : parsedHint?.line ?? null;
        if (lineArg !== null && (!Number.isInteger(lineArg) || lineArg < 1)) {
          throw new Error("line must be a positive integer");
        }
        let resolvedFile: string | null = null;
        let displayFile: string | null = null;
        let sourceText: string | null = null;
        if (rawFile !== null) {
          if (explicitFile) {
            resolvedFile = workspacePath(rawFile);
            const stat = statSync(resolvedFile, { throwIfNoEntry: false });
            if (!stat?.isFile()) throw new Error(`Target is not an existing file: ${rawFile}`);
            displayFile = relative(process.cwd(), resolvedFile) || rawFile;
            sourceText = readFileSync(resolvedFile, "utf8");
          } else {
            try {
              // Auto-resolved sourceHint from a webpage is restricted to UI source extensions (never dotfiles like .env).
              if (/\.(?:[cm]?[jt]sx?|html?|vue|svelte|astro|mdx?)$/i.test(rawFile)) {
                const candidate = workspacePath(rawFile);
                const stat = statSync(candidate, { throwIfNoEntry: false });
                if (stat?.isFile()) {
                  resolvedFile = candidate;
                  displayFile = relative(process.cwd(), candidate) || rawFile;
                  sourceText = readFileSync(candidate, "utf8");
                }
              }
            } catch {
              // Unresolvable runtime sourceHint falls back safely to manual guidance instead of throwing.
            }
          }
        }
        if (args.verify !== undefined && typeof args.verify !== "boolean") {
          throw new Error("verify must be a boolean");
        }
        if (args.verify === true && args.apply !== true) {
          throw new Error("verify: true requires apply: true");
        }
        if (
          args.settleMs !== undefined &&
          (typeof args.settleMs !== "number" || !Number.isFinite(args.settleMs) || args.settleMs < 0 || args.settleMs > 5000)
        ) {
          throw new Error("settleMs must be a number between 0 and 5000");
        }
        const cachedCtx = args.verify === true ? engine.getCachedViolationContext(violationId) : undefined;
        let verifyUrl: string | null = null;
        let prevIdsSnapshot: readonly string[] | undefined;
        if (args.verify === true) {
          verifyUrl = args.url !== undefined ? requiredString(args.url, "url") : cachedCtx?.url ?? null;
          if (!verifyUrl) {
            throw new Error("verify: true requires url when cached verify context is unavailable");
          }
          let parsedVerifyUrl: URL;
          try {
            parsedVerifyUrl = new URL(verifyUrl);
          } catch {
            throw new Error(`Invalid verification url: ${verifyUrl}`);
          }
          if (parsedVerifyUrl.protocol !== "http:" && parsedVerifyUrl.protocol !== "https:") {
            throw new Error(`Verification url must use http or https: ${verifyUrl}`);
          }
          if (cachedCtx) {
            const cachedParsed = new URL(cachedCtx.url);
            if (
              parsedVerifyUrl.origin !== cachedParsed.origin ||
              parsedVerifyUrl.pathname !== cachedParsed.pathname
            ) {
              throw new Error(
                `Verification url must match cached route (${cachedParsed.origin}${cachedParsed.pathname})`
              );
            }
          }
          prevIdsSnapshot = engine.getCachedViolationIds(verifyUrl, cachedCtx?.targetSelector);
          if (prevIdsSnapshot === undefined) {
            throw new Error(`No cached verify baseline found for verification url: ${verifyUrl}`);
          }
        }
        const { proposal, updatedSource } = proposeRuntimeFixFromText({
          violation,
          filePath: displayFile,
          line: resolvedFile ? lineArg : null,
          sourceText,
        });
        let applied = false;
        let verification:
          | {
              verified: boolean;
              rolledBack: boolean;
              fixed: boolean;
              partial: boolean;
              remainingErrors: number;
              newlyIntroduced: readonly string[];
            }
          | undefined;
        if (args.apply === true && proposal.patchAvailable && updatedSource !== null && resolvedFile !== null) {
          // Re-verify canonical workspace containment right before writing.
          const safeTarget = workspacePath(resolvedFile);
          const originalSource = sourceText ?? readFileSync(safeTarget, "utf8");
          writeFileSync(safeTarget, updatedSource, "utf8");
          applied = true;

          if (args.verify === true && verifyUrl) {
            const settleMs = typeof args.settleMs === "number" ? Math.round(args.settleMs) : 0;
            try {
              if (settleMs > 0) {
                await new Promise((r) => setTimeout(r, settleMs));
              }
              const recheck = await engine.verify({
                url: verifyUrl,
                viewports: cachedCtx?.viewports ? [...cachedCtx.viewports] : [violation.viewport],
                emulateIPhone: cachedCtx?.emulateIPhone,
                browser: cachedCtx?.browser,
                contract: cachedCtx?.contract,
                allowRedirects: cachedCtx?.allowRedirects,
                timeoutBudgetMs: Math.max(2000, cachedCtx?.timeoutBudgetMs ?? 2000),
                storageStatePath: cachedCtx?.storageStatePath,
                mode: cachedCtx?.mode,
                targetSelector: cachedCtx?.targetSelector,
                blockMutations: cachedCtx?.blockMutations,
                aesthetics: cachedCtx?.aesthetics,
                manifestPath: cachedCtx?.manifestPath,
                acceptBaseline: cachedCtx?.acceptBaseline,
              });
              const fixed = !recheck.partial && recheck.delta?.fixed.includes(violation.id) === true;
              const newlyIntroduced = recheck.delta?.newlyIntroduced ?? [];
              const verified = fixed && recheck.delta !== undefined && newlyIntroduced.length === 0;
              if (!verified) {
                writeFileSync(safeTarget, originalSource, "utf8");
                engine.restoreCachedViolationIds(verifyUrl, prevIdsSnapshot, cachedCtx?.targetSelector);
                applied = false;
              }
              verification = {
                verified,
                rolledBack: !verified,
                fixed,
                partial: recheck.partial,
                remainingErrors: recheck.summary.errorCount,
                newlyIntroduced,
              };
            } catch (err) {
              writeFileSync(safeTarget, originalSource, "utf8");
              engine.restoreCachedViolationIds(verifyUrl, prevIdsSnapshot, cachedCtx?.targetSelector);
              throw err;
            }
          }
        }
        return toolResult(id, { ...proposal, applied, ...(verification ? { verification } : {}) });
      }

      const violationId = requiredString(args.violationId, "violationId");
      const violation = engine.getCachedViolation(violationId);
      if (!violation) throw new Error(`Unknown violationId: ${violationId}`);
      return toolResult(id, args.detail === "fixHint" ? { id: violation.id, fixHint: violation.fixHint } : violation);
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }], isError: true },
      };
    }
  }

  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Unknown method: ${req.method}` },
  };
}

const MAX_MCP_LINE_BYTES = 16 * 1024 * 1024;

export async function startMcpStdioServer(): Promise<void> {
  const engine = new KikuOracleEngine();
  let buffer = Buffer.alloc(0);
  let bytes = 0;
  let draining = false;
  const resetLine = () => {
    bytes = 0;
    if (buffer.length > 64 * 1024) buffer = Buffer.alloc(0);
  };
  let queue: Promise<void> = Promise.resolve();
  let stdoutClosed = false;

  const writeLine = (payload: McpResponse): Promise<void> => {
    if (stdoutClosed || process.stdout.destroyed) return Promise.resolve();
    const line = JSON.stringify(payload) + "\n";
    if (process.stdout.write(line)) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = () => {
        process.stdout.off("drain", done);
        process.stdout.off("error", done);
        process.stdout.off("close", done);
        resolve();
      };
      process.stdout.once("drain", done);
      process.stdout.once("error", done);
      process.stdout.once("close", done);
    });
  };

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line) return;
    queue = queue.then(async () => {
      if (stdoutClosed) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch (err) {
        await writeLine({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: err instanceof Error ? err.message : "Parse error" },
        });
        return;
      }
      if (Array.isArray(parsed)) return;
      if (!parsed || typeof parsed !== "object") {
        await writeLine({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid Request" },
        });
        return;
      }
      const req = parsed as McpRequest;
      // JSON-RPC notifications (no id) must not emit a response
      if (req.id === undefined) return;
      try {
        const res = await handleMcpRequest(engine, req);
        if (res !== undefined) await writeLine(res);
      } catch (err) {
        await writeLine({
          jsonrpc: "2.0",
          id: req.id ?? null,
          error: { code: -32603, message: err instanceof Error ? err.message : "Internal error" },
        });
      }
    });
  };

  await new Promise<void>((resolve) => {
    let closed = false;
    const flushStdout = () =>
      stdoutClosed || process.stdout.destroyed
        ? Promise.resolve()
        : new Promise<void>((done) => {
            const finish = () => {
              process.stdout.off("error", finish);
              process.stdout.off("close", finish);
              done();
            };
            process.stdout.once("error", finish);
            process.stdout.once("close", finish);
            process.stdout.write("", finish);
          });

    const shutdown = (immediate = false) => {
      if (closed) return;
      closed = true;
      process.stdin.off("data", onData);
      process.stdin.off("end", onEnd);
      process.stdin.off("close", onEnd);
      process.stdin.off("error", onStreamError);
      process.stdout.off("error", onStdoutError);
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
      const finish = async () => {
        if (!immediate) {
          await queue.catch(() => {});
          await flushStdout();
        }
        try {
          await engine.close();
        } catch {
          // ignore close errors during shutdown
        }
        resolve();
      };
      void finish();
    };

    const onData = (chunk: Buffer) => {
      // Split on LF before decoding. Grow geometrically even for one-byte writes.
      for (let start = 0; start < chunk.length;) {
        const newline = chunk.indexOf(10, start);
        const end = newline < 0 ? chunk.length : newline;
        const size = bytes + end - start;
        if (!draining && size > MAX_MCP_LINE_BYTES) {
          draining = true;
          resetLine();
          queue = queue.then(() => writeLine({ jsonrpc: "2.0", id: null, error: {
            code: -32600, message: `Maximum request frame size is ${MAX_MCP_LINE_BYTES} bytes`,
          } }));
        }
        if (!draining) {
          if (size > buffer.length) {
            const next = Buffer.allocUnsafe(Math.min(MAX_MCP_LINE_BYTES, Math.max(size, buffer.length * 2, 4096)));
            buffer.copy(next, 0, 0, bytes);
            buffer = next;
          }
          chunk.copy(buffer, bytes, start, end);
          bytes = size;
          if (newline >= 0) processLine(buffer.toString("utf8", 0, bytes));
        }
        if (newline < 0) break;
        resetLine();
        draining = false;
        start = newline + 1;
      }
    };

    const onEnd = () => {
      if (bytes && !draining) processLine(buffer.toString("utf8", 0, bytes));
      resetLine();
      shutdown(false);
    };

    const onStreamError = () => {
      shutdown(true);
    };

    const onStdoutError = () => {
      stdoutClosed = true;
      shutdown(true);
    };

    const onSignal = () => {
      shutdown(true);
    };

    process.stdin.on("data", onData);
    process.stdin.on("end", onEnd);
    process.stdin.on("close", onEnd);
    process.stdin.on("error", onStreamError);
    process.stdout.on("error", onStdoutError);
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    process.stdin.resume();
  });
}
