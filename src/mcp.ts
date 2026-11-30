import { join } from "node:path";
import { generateAiRules } from "./ai-rules.ts";
import { formatCompactContract, parseContractBoundary } from "./contract.ts";
import { auditContractMatrix } from "./doctor.ts";
import { KikuOracleEngine } from "./oracle.ts";
import type { CompiledContract } from "./types.ts";

export interface McpRequest { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown>; }
export interface McpResponse { jsonrpc: "2.0"; id: string | number | null; result?: unknown; error?: { code: number; message: string }; }

export const KIKU_MCP_TOOLS = [
  {
    name: "kiku_verify",
    description: "Run deterministic zero-test state-crawl UI verification against a URL and return KikuOracleReport JSON.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string" }, viewports: { type: "array", items: { type: "string" } },
        manifestPath: { type: "string" }, storageStatePath: { type: "string" },
        mode: { type: "string", enum: ["route", "component"] }, blockMutations: { type: "string", enum: ["probe-only", "always"] },
      },
      required: ["url"],
    },
  },
  {
    name: "kiku_probe_widget",
    description: "Re-verify a single interactive widget by trigger selector for fast (<500ms) self-repair loops.",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string" }, triggerSelector: { type: "string" }, viewport: { type: "string" }, storageStatePath: { type: "string" } },
      required: ["url", "triggerSelector"],
    },
  },
  {
    name: "kiku_inspect_violation",
    description: "Inspect detailed diagnostics and fix hints for a cached violationId.",
    inputSchema: { type: "object", properties: { violationId: { type: "string" } }, required: ["violationId"] },
  },
] as const;

export const KIKU_MCP_RESOURCES = [
  {
    uri: "kiku://contract/compact",
    name: "Compact Kiku Design Contract",
    description: "Compact <=300-token summary of design tokens, layers, motion, roles, and aesthetics budgets.",
    mimeType: "text/plain",
  },
] as const;

const resolveDefaultContract = (): Promise<CompiledContract> => {
  const cwd = process.cwd();
  return parseContractBoundary({ designMdPath: join(cwd, "DESIGN.md"), themeCssPath: join(cwd, "theme.css"), contractPath: join(cwd, "kiku.contract.ts") });
};

const okRes = (id: string | number | null, result: unknown): McpResponse => ({ jsonrpc: "2.0", id, result });
const errRes = (id: string | number | null, code: number, message: string): McpResponse => ({ jsonrpc: "2.0", id, error: { code, message } });
const toolRes = (id: string | number | null, data: unknown): McpResponse => okRes(id, { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data });

export async function handleMcpRequest(engine: KikuOracleEngine, req: McpRequest, contract?: CompiledContract): Promise<McpResponse> {
  const id = req.id ?? null;
  if (req.method === "initialize") return okRes(id, { protocolVersion: "2024-11-05", serverInfo: { name: "kiku-mcp", version: "1.1.0" }, capabilities: { tools: {}, resources: {} } });
  if (req.method === "resources/list") return okRes(id, { resources: KIKU_MCP_RESOURCES });
  if (req.method === "tools/list") return okRes(id, { tools: KIKU_MCP_TOOLS });

  if (req.method === "resources/read") {
    const uri = String(req.params?.["uri"] ?? "");
    const resolved = contract ?? (await resolveDefaultContract());
    if (uri === "kiku://contract/compact") return okRes(id, { contents: [{ uri, mimeType: "text/plain", text: formatCompactContract(resolved) }] });
    if (uri === "kiku://contract/matrix") return okRes(id, { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(auditContractMatrix(resolved), null, 2) }] });
    if (uri === "kiku://contract/rules") return okRes(id, { contents: [{ uri, mimeType: "text/markdown", text: generateAiRules(resolved, "agents") }] });
    return errRes(id, -32602, `Unknown resource uri: ${uri}`);
  }

  if (req.method === "tools/call") {
    const name = String(req.params?.["name"] ?? "");
    const args = (req.params?.["arguments"] ?? {}) as Record<string, unknown>;
    try {
      if (name === "kiku_verify") {
        return toolRes(id, await engine.verify({
          url: String(args["url"]),
          viewports: Array.isArray(args["viewports"]) ? args["viewports"].map(String) : undefined,
          manifestPath: args["manifestPath"] ? String(args["manifestPath"]) : undefined,
          storageStatePath: args["storageStatePath"] ? String(args["storageStatePath"]) : undefined,
          mode: args["mode"] === "component" ? "component" : "route",
          blockMutations: args["blockMutations"] === "always" ? "always" : "probe-only",
          contract,
        }));
      }
      if (name === "kiku_probe_widget") {
        return toolRes(id, await engine.verify({
          url: String(args["url"]),
          viewports: args["viewport"] ? [String(args["viewport"])] : ["1280x800"],
          targetSelector: String(args["triggerSelector"]),
          storageStatePath: args["storageStatePath"] ? String(args["storageStatePath"]) : undefined,
          contract, timeoutBudgetMs: 1000,
        }));
      }
      if (name === "kiku_inspect_violation") {
        const v = engine.getCachedViolation(String(args["violationId"]));
        return v ? toolRes(id, v) : errRes(id, -32602, `Unknown violationId: ${String(args["violationId"])}`);
      }
      return errRes(id, -32601, `Unknown tool: ${name}`);
    } catch (err) {
      return errRes(id, -32000, err instanceof Error ? err.message : String(err));
    }
  }
  return errRes(id, -32601, `Unknown method: ${req.method}`);
}

export async function startMcpStdioServer(): Promise<void> {
  const engine = new KikuOracleEngine();
  let cachedContract: CompiledContract | undefined;
  try { cachedContract = await resolveDefaultContract(); } catch { cachedContract = undefined; }
  const decoder = new TextDecoder();
  let buffer = "";
  process.stdin.on("data", async (chunk: Buffer) => {
    buffer += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      try { process.stdout.write(JSON.stringify(await handleMcpRequest(engine, JSON.parse(line) as McpRequest, cachedContract)) + "\n"); }
      catch (err) { process.stdout.write(JSON.stringify(errRes(null, -32700, err instanceof Error ? err.message : "Parse error")) + "\n"); }
    }
  });
  process.on("SIGINT", async () => { await engine.close(); process.exit(0); });
}
