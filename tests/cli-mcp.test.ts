import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "../src/cli.ts";
import { handleMcpRequest, KIKU_MCP_TOOLS } from "../src/mcp.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { createKikuUi } from "../src/ui.ts";
import { parseContractBoundary } from "../src/contract.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");

let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";
let engine: KikuOracleEngine;

beforeAll(async () => {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/broken") {
        return new Response(readFileSync(join(FIXTURES, "broken-app", "index.html"), "utf8"), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      return new Response("ok");
    },
  });
  baseUrl = `http://127.0.0.1:${server.port}`;
  engine = new KikuOracleEngine();
  await engine.ensureBrowser();
});

afterAll(async () => {
  await engine.close();
  server.stop(true);
});

describe("MCP protocol, CLI exit codes, and kiku() Stage 3 helper", () => {
  test("MCP exposes 3 tools and runs kiku_verify -> kiku_inspect_violation -> kiku_probe_widget", async () => {
    const listRes = await handleMcpRequest(engine, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    expect((listRes.result as { tools: typeof KIKU_MCP_TOOLS }).tools.map((t) => t.name)).toEqual([
      "kiku_verify",
      "kiku_probe_widget",
      "kiku_inspect_violation",
    ]);

    const verifyRes = await handleMcpRequest(engine, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "kiku_verify", arguments: { url: `${baseUrl}/broken` } },
    });
    const report = (verifyRes.result as { structuredContent: { violations: { id: string }[] } })
      .structuredContent;
    expect(report.violations.length).toBeGreaterThan(0);

    const inspectRes = await handleMcpRequest(engine, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "kiku_inspect_violation",
        arguments: { violationId: report.violations[0]!.id },
      },
    });
    expect(inspectRes.error).toBeUndefined();

    const probeRes = await handleMcpRequest(engine, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "kiku_probe_widget",
        arguments: { url: `${baseUrl}/broken`, triggerSelector: "#anc-pop-trigger" },
      },
    });
    expect(probeRes.error).toBeUndefined();
  });

  test("CLI returns exit code 2 for missing verify url and 0 for help", async () => {
    expect(await runCli(["--help"])).toBe(0);
    expect(await runCli(["verify"])).toBe(2);
  });

  test("createKikuUi resolves contract role classes cleanly", async () => {
    const contract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });
    const kiku = createKikuUi(contract);
    const cls = kiku("button", { variant: "primary", size: "md" }, "w-full");
    expect(cls).toContain("bg-surface-accent");
    expect(cls).toContain("focus-visible:outline-2");
    expect(cls).toContain("w-full");
  });
});
