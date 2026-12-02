import { join } from "node:path";
import { generateAiRules } from "./ai-rules.ts";
import {
  getCatalogComponentById,
  getCatalogComponents,
  getCatalogSummary,
  type CatalogComponent,
} from "./catalog.ts";
import { formatCompactContract, parseContractBoundary } from "./contract.ts";
import { auditContractMatrix } from "./doctor.ts";
import { KikuOracleEngine } from "./oracle.ts";
import type { CompiledContract } from "./types.ts";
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

export const KIKU_MCP_TOOLS = [
  {
    name: "kiku_verify",
    description:
      "Run deterministic zero-test state-crawl UI verification against a URL and return KikuOracleReport JSON.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string" },
        viewports: { type: "array", items: { type: "string" } },
        manifestPath: { type: "string" },
        storageStatePath: { type: "string" },
        mode: { type: "string", enum: ["route", "component"] },
        blockMutations: { type: "string", enum: ["probe-only", "always"] },
      },
      required: ["url"],
    },
  },
  {
    name: "kiku_probe_widget",
    description:
      "Re-verify a single interactive widget by trigger selector for fast (<500ms) self-repair loops.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string" },
        triggerSelector: { type: "string" },
        viewport: { type: "string" },
        storageStatePath: { type: "string" },
      },
      required: ["url", "triggerSelector"],
    },
  },
  {
    name: "kiku_inspect_violation",
    description: "Inspect detailed diagnostics and fix hints for a cached violationId.",
    inputSchema: {
      type: "object",
      properties: {
        violationId: { type: "string" },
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

async function resolveDefaultContract(): Promise<CompiledContract> {
  const cwd = process.cwd();
  return parseContractBoundary({
    designMdPath: join(cwd, "DESIGN.md"),
    themeCssPath: join(cwd, "theme.css"),
    contractPath: join(cwd, "kiku.contract.ts"),
  });
}

export async function handleMcpRequest(
  engine: KikuOracleEngine,
  req: McpRequest,
  contract?: CompiledContract
): Promise<McpResponse> {
  const id = req.id ?? null;

  if (req.method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        serverInfo: { name: "kiku-mcp", version: KIKU_VERSION },
        capabilities: { tools: {}, resources: {} },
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
    const uri = String(req.params?.["uri"] ?? "");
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
    const name = String(req.params?.["name"] ?? "");
    const args = (req.params?.["arguments"] ?? {}) as Record<string, unknown>;

    try {
      if (name === "kiku_verify") {
        const report = await engine.verify({
          url: String(args["url"]),
          viewports: Array.isArray(args["viewports"])
            ? args["viewports"].map(String)
            : undefined,
          manifestPath: args["manifestPath"] ? String(args["manifestPath"]) : undefined,
          storageStatePath: args["storageStatePath"] ? String(args["storageStatePath"]) : undefined,
          mode: args["mode"] === "component" ? "component" : "route",
          blockMutations: args["blockMutations"] === "always" ? "always" : "probe-only",
          contract,
        });
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(report) }],
            structuredContent: report,
          },
        };
      }

      if (name === "kiku_probe_widget") {
        const report = await engine.verify({
          url: String(args["url"]),
          viewports: args["viewport"] ? [String(args["viewport"])] : ["1280x800"],
          targetSelector: String(args["triggerSelector"]),
          storageStatePath: args["storageStatePath"] ? String(args["storageStatePath"]) : undefined,
          contract,
          timeoutBudgetMs: 1000,
        });
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(report) }],
            structuredContent: report,
          },
        };
      }

      if (name === "kiku_inspect_violation") {
        const v = engine.getCachedViolation(String(args["violationId"]));
        if (!v) {
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: `Unknown violationId: ${String(args["violationId"])}` },
          };
        }
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(v) }],
            structuredContent: v,
          },
        };
      }

      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Unknown tool: ${name}` },
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
      };
    }
  }

  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Unknown method: ${req.method}` },
  };
}

export async function startMcpStdioServer(): Promise<void> {
  const engine = new KikuOracleEngine();
  let cachedContract: CompiledContract | undefined;
  try {
    cachedContract = await resolveDefaultContract();
  } catch {
    cachedContract = undefined;
  }

  const decoder = new TextDecoder();
  let buffer = "";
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
        const res = await handleMcpRequest(engine, req, cachedContract);
        await writeLine(res);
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
      buffer += decoder.decode(chunk, { stream: true });
      let nlIdx: number;
      while ((nlIdx = buffer.indexOf("\n")) !== -1) {
        processLine(buffer.slice(0, nlIdx));
        buffer = buffer.slice(nlIdx + 1);
      }
    };

    const onEnd = () => {
      const tail = (buffer + decoder.decode()).trim();
      buffer = "";
      if (tail) processLine(tail);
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
