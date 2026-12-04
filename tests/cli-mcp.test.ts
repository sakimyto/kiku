import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../src/cli.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { handleMcpRequest, KIKU_MCP_RESOURCES, KIKU_MCP_TOOLS } from "../src/mcp.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { createKikuUi } from "../src/ui.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");

let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";
let engine: KikuOracleEngine;

beforeAll(async () => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/broken") {
        return new Response(readFileSync(join(FIXTURES, "broken-app", "index.html"), "utf8"), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      if (url.pathname === "/clean") {
        return new Response(readFileSync(join(FIXTURES, "clean-app", "index.html"), "utf8"), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      if (url.pathname === "/over-budget") {
        await Bun.sleep(2200);
        const label = url.searchParams.has("error") ? '<p style="color:#ccc;background:#fff">Faint</p>' : "";
        return new Response(`<!doctype html><button type="button" style="min-width:44px;min-height:44px">Ready</button>${label}`, {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      return new Response("<!doctype html><main>ok</main>", {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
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

describe("MCP protocol, resources, CLI commands, and kiku() Stage 3 helper", () => {
  test("MCP exposes seven tools and four resources and executes verify -> inspect -> probe -> audit -> catalog -> palette", async () => {
    const contract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });

    const listRes = await handleMcpRequest(
      engine,
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      contract
    );
    expect((listRes.result as { tools: typeof KIKU_MCP_TOOLS }).tools.map((t) => t.name)).toEqual([
      "kiku_verify",
      "kiku_probe_widget",
      "kiku_inspect_violation",
      "kiku_check",
      "kiku_audit",
      "kiku_find_component",
      "kiku_generate_palette",
    ]);

    const resList = await handleMcpRequest(
      engine,
      { jsonrpc: "2.0", id: 2, method: "resources/list" },
      contract
    );
    expect(
      (resList.result as { resources: typeof KIKU_MCP_RESOURCES }).resources.map((r) => r.uri)
    ).toEqual(["kiku://contract/compact", "kiku://contract/matrix", "kiku://contract/rules", "kiku://components"]);

    const resRead = await handleMcpRequest(
      engine,
      { jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "kiku://contract/compact" } },
      contract
    );
    const compactText = (resRead.result as { contents: { text: string }[] }).contents[0]!.text;
    expect(compactText.length).toBeLessThanOrEqual(1200);
    expect(compactText).toContain("kiku compact contract");

    const verifyRes = await handleMcpRequest(
      engine,
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "kiku_verify", arguments: { url: `${baseUrl}/broken` } },
      },
      contract
    );
    const report = (verifyRes.result as { structuredContent: { violations: { id: string }[] } })
      .structuredContent;
    expect(report.violations.length).toBeGreaterThan(0);

    const inspectRes = await handleMcpRequest(
      engine,
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "kiku_inspect_violation",
          arguments: { violationId: report.violations[0]!.id },
        },
      },
      contract
    );
    expect(inspectRes.error).toBeUndefined();

    const probeRes = await handleMcpRequest(
      engine,
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: {
          name: "kiku_probe_widget",
          arguments: { url: `${baseUrl}/broken`, triggerSelector: "#anc-pop-trigger" },
        },
      },
      contract
    );
    expect(probeRes.error).toBeUndefined();

    // kiku_audit: unified static + runtime audit
    const auditRes = await handleMcpRequest(
      engine,
      {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: {
          name: "kiku_audit",
          arguments: {
            url: `${baseUrl}/clean`,
            target: "fixtures/clean-app/CleanPage.tsx",
            viewports: ["1280x800"],
          },
        },
      },
      contract
    );
    const auditBody = (auditRes.result as { structuredContent: { passed: boolean; summary: { totalErrors: number; staticErrors: number; runtimeErrors: number } } }).structuredContent;
    expect(auditBody.passed).toBe(true);
    expect(auditBody.summary).toMatchObject({ staticErrors: 0, runtimeErrors: 0, totalErrors: 0 });

    // kiku_find_component: search + exact lookup
    const findRes = await handleMcpRequest(
      engine,
      {
        jsonrpc: "2.0",
        id: 8,
        method: "tools/call",
        params: { name: "kiku_find_component", arguments: { query: "stepper", layer: "js-extension" } },
      },
      contract
    );
    const findBody = (findRes.result as { structuredContent: { catalogTotal: number; matchedTotal: number; components: { id: string; html?: string }[] } }).structuredContent;
    expect(findBody.catalogTotal).toBe(100);
    expect(findBody.matchedTotal).toBeGreaterThanOrEqual(2);
    expect(findBody.components[0]?.html).toContain("<");

    const firstId = findBody.components[0]!.id;
    const byIdRes = await handleMcpRequest(
      engine,
      {
        jsonrpc: "2.0",
        id: 9,
        method: "tools/call",
        params: { name: "kiku_find_component", arguments: { id: firstId } },
      },
      contract
    );
    expect((byIdRes.result as { structuredContent: { component: { id: string; html: string } } }).structuredContent.component.id).toBe(firstId);

    // kiku_generate_palette: AA & AAA contrast-verified OKLCH palette
    const palRes = await handleMcpRequest(
      engine,
      {
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: "kiku_generate_palette", arguments: { brand: "#2563eb", target: "aaa" } },
      },
      contract
    );
    const palBody = (palRes.result as { structuredContent: { allPassed: boolean; minRatio: number; brandHex: string; outputs: { themeCss: string; contractTs: string; dtcgJson: string } } }).structuredContent;
    expect(palBody.allPassed).toBe(true);
    expect(palBody.brandHex).toBe("#2563eb");
    expect(palBody.minRatio).toBeGreaterThanOrEqual(7);
    expect(palBody.outputs.themeCss).toContain("--color-surface-accent");
    expect(palBody.outputs.contractTs).toContain("defineContract");
    expect(JSON.parse(palBody.outputs.dtcgJson)).toHaveProperty("color.surface");
  });

  test("ping, browser-free check, and tool errors use MCP result envelopes", async () => {
    const call = (name: string, args: Record<string, unknown>) => handleMcpRequest(engine, {
      jsonrpc: "2.0", id: 12, method: "tools/call", params: { name, arguments: args },
    });
    expect(await handleMcpRequest(engine, { jsonrpc: "2.0", id: "p", method: "ping" }))
      .toEqual({ jsonrpc: "2.0", id: "p", result: {} });
    const response = await call("kiku_check", { target: "fixtures/clean-app/index.html" });
    expect(response.result).toMatchObject({ structuredContent: { filesScanned: 1 } });
    for (const [name, args] of [
      ["kiku_verify", { url: "invalid" }],
      ["kiku_audit", { url: "invalid" }],
      ["kiku_inspect_violation", {}],
      ["kiku_inspect_violation", { violationId: "missing" }],
      ["kiku_find_component", { id: "does-not-exist" }],
      ["kiku_find_component", { limit: 0 }],
      ["kiku_generate_palette", { brand: "not-a-color" }],
    ] as const) {
      expect(await call(name, args)).toMatchObject({
        id: 12, result: { isError: true, content: [{ type: "text", text: expect.any(String) }] },
      });
    }
    for (const path of ["../escape", "/etc/hosts"]) {
      for (const [name, args] of [
        ["kiku_verify", { url: baseUrl, manifestPath: path }],
        ["kiku_verify", { url: baseUrl, storageStatePath: path }],
        ["kiku_audit", { url: baseUrl, target: path }],
        ["kiku_audit", { url: baseUrl, manifestPath: path }],
        ["kiku_probe_widget", { url: baseUrl, triggerSelector: "button", storageStatePath: path }],
        ["kiku_check", { target: path }],
      ] as const) {
        expect(await call(name, args)).toMatchObject({
          result: { isError: true, content: [{ type: "text", text: expect.stringContaining("outside") }] },
        });
      }
    }
    expect((await call("missing", {})).error?.code).toBe(-32601);
  });

  test("check rejects links outside cwd and honors includeTests", async () => {
    const cwd = process.cwd();
    const temp = mkdtempSync(join(tmpdir(), "kiku-check-"));
    try {
      process.chdir(temp);
      writeFileSync("example.test.tsx", "export const UI = () => <main />;");
      const check = (args: Record<string, unknown>) => handleMcpRequest(engine, {
        jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "kiku_check", arguments: args },
      });
      expect((await check({})).result).toMatchObject({ structuredContent: { filesScanned: 0 } });
      expect((await check({ includeTests: true })).result).toMatchObject({ structuredContent: { filesScanned: 1 } });
      symlinkSync(cwd, "linked", "dir");
      expect((await check({ target: "linked" })).result).toMatchObject({ isError: true });
      expect((await check({})).result).toMatchObject({ isError: true });
    } finally {
      process.chdir(cwd);
      rmSync(temp, { recursive: true, force: true });
    }
  });

  test("contract updates follow JSON edits, TS precedence and in-place TS edits", async () => {
    const cwd = process.cwd();
    const temp = mkdtempSync(join(tmpdir(), "kiku-contract-"));
    const compact = async () => {
      const reply = await handleMcpRequest(engine, { jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "kiku://contract/compact" } });
      return (reply.result as { contents: { text: string }[] }).contents[0]!.text;
    };
    try {
      process.chdir(temp);
      for (const [index, layer] of ["json-one", "json-two", "ts-one", "ts-two"].entries()) {
        const ts = layer.startsWith("ts");
        const path = ts ? "kiku.contract.ts" : "kiku.contract.json";
        writeFileSync(path, (ts ? "export default " : "") + JSON.stringify({ layers: [layer] }));
        utimesSync(path, 100 + index, 100 + index);
        expect(await compact()).toContain("layer-" + layer);
      }
      writeFileSync("DESIGN.md", '---\ncolors:\n  surface-ledger: "#123456"\n---\n');
      expect(await compact()).toContain("bg-surface-ledger");
      writeFileSync("theme.css", "@theme { --color-surface-preview: #987654; }");
      expect(await compact()).toContain("bg-surface-preview");
      rmSync("kiku.contract.ts");
      expect(await compact()).toContain("layer-json-two");
    } finally {
      process.chdir(cwd);
      rmSync(temp, { recursive: true, force: true });
    }
  });

  test("CLI runs init --mcp, context, compile --backend kiku-native, audit, and error exit codes", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-cli-"));
    try {
      expect(await runCli(["--help"])).toBe(0);
      expect(await runCli(["verify"])).toBe(2);
      expect(await runCli(["init", tmp, "--mcp"])).toBe(0);
      expect(existsSync(join(tmp, "kiku.contract.ts"))).toBe(true);

      expect(
        await runCli([
          "context",
          "--design",
          join(FIXTURES, "DESIGN.md"),
          "--theme",
          join(FIXTURES, "theme.css"),
          "--contract",
          join(FIXTURES, "kiku.contract.ts"),
        ])
      ).toBe(0);

      const outCss = join(tmp, "kiku.css");
      expect(
        await runCli([
          "compile",
          join(FIXTURES, "clean-app", "CleanPage.tsx"),
          "--design",
          join(FIXTURES, "DESIGN.md"),
          "--theme",
          join(FIXTURES, "theme.css"),
          "--contract",
          join(FIXTURES, "kiku.contract.ts"),
          "--backend",
          "kiku-native",
          "--out",
          outCss,
        ])
      ).toBe(0);
      expect(existsSync(outCss)).toBe(true);
      const css = readFileSync(outCss, "utf8");
      expect(css).toContain("@layer kiku.reset, kiku.tokens");
      expect(css).toContain(".k-button--variant-primary");

      expect(
        await runCli([
          "audit",
          join(FIXTURES, "clean-app", "CleanPage.tsx"),
          "--url",
          `${baseUrl}/clean`,
          "--design",
          join(FIXTURES, "DESIGN.md"),
          "--theme",
          join(FIXTURES, "theme.css"),
          "--contract",
          join(FIXTURES, "kiku.contract.ts"),
          "--manifest",
          join(tmp, "manifest.json"),
          "--accept-baseline",
        ])
      ).toBe(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("CLI exit status distinguishes incomplete verification from pass and confirmed errors", async () => {
    const invoke = async (args: string[]) => {
      const child = Bun.spawn([process.execPath, join(ROOT, "src", "cli.ts"), ...args], { stdout: "pipe", stderr: "pipe" });
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
      ]);
      expect(stderr).toBe("");
      return { exitCode, text: stdout };
    };
    const verify = ["verify", `${baseUrl}/over-budget`, "--viewports", "1280x800"];
    const single = await invoke([...verify, "--format", "json"]);
    expect(JSON.parse(single.text)).toMatchObject({ partial: true, summary: { errorCount: 0 } });
    expect(single.exitCode).toBe(3);

    const multi = await invoke(["verify", baseUrl, "--routes", "/,/over-budget", "--format", "sarif", "--viewports", "1280x800"]);
    expect(JSON.parse(multi.text).runs[0].properties.partialRoutes).toEqual(["/over-budget"]);
    expect(multi.exitCode).toBe(3);

    const larger = await invoke([...verify, "--budget", "5000"]);
    expect(JSON.parse(larger.text)).toMatchObject({ partial: false, summary: { errorCount: 0 } });
    expect(larger.exitCode).toBe(0);

    const jsonRoutes = await invoke(["verify", baseUrl, "--routes", "/,/over-budget",
      "--timeout-budget-ms", "1500", "--viewports", "1280x800"]);
    expect(JSON.parse(jsonRoutes.text)).toMatchObject({
      partial: true,
      summary: { partial: true, passed: true, routesChecked: 2 },
      routes: [{ report: { partial: false } }, { report: { partial: true } }],
    });
    expect(jsonRoutes.exitCode).toBe(3);

    const error = await invoke(["verify", `${baseUrl}/over-budget?error`, "--format", "pretty", "--viewports", "1280x800"]);
    expect(error.text).toContain("FAILED (partial)");
    expect(error.exitCode).toBe(1);

    const tmp = mkdtempSync(join(tmpdir(), "kiku-incomplete-audit-"));
    try {
      const reportPath = join(tmp, "audit.html");
      const audit = await invoke([
        "audit", join(FIXTURES, "clean-app", "CleanPage.tsx"), "--url", `${baseUrl}/over-budget`,
        "--viewports", "1280x800", "--design", join(FIXTURES, "DESIGN.md"),
        "--theme", join(FIXTURES, "theme.css"), "--contract", join(FIXTURES, "kiku.contract.ts"),
        "--manifest", join(tmp, "manifest.json"), "--accept-baseline", "--report-html", reportPath,
      ]);
      expect(JSON.parse(audit.text)).toMatchObject({ passed: false, static: { passed: true }, runtime: { partial: true } });
      expect(audit.exitCode).toBe(3);
      expect(readFileSync(reportPath, "utf8")).toContain('badge-warn">INCOMPLETE</span>');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  test("verify rejects missing, non-positive, fractional and non-finite budgets before navigation", async () => {
    const original = console.error;
    const errors: string[] = [];
    console.error = (message: string) => errors.push(message);
    try {
      for (const flag of ["--budget", "--timeout-budget-ms"]) {
        for (const value of ["", "0", "-1", "1.5", "Infinity", "NaN", "1e30"]) {
          expect(await runCli(["verify", baseUrl, flag, ...(value ? [value] : [])])).toBe(2);
          expect(errors.pop()).toBe(flag + " requires a positive integer in milliseconds");
        }
      }
    } finally {
      console.error = original;
    }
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
