import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../src/cli.ts";
import { formatComponentCode, getCatalogComponents, htmlToJsx } from "../src/catalog.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { handleMcpRequest, KIKU_MCP_RESOURCES, KIKU_MCP_TOOLS } from "../src/mcp.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { parseSourceHint, proposeRuntimeFixFromText } from "../src/propose-fix.ts";
import { createKikuUi } from "../src/ui.ts";
import { detectStack } from "../src/project-stack.ts";
import { referenceAssets, referenceAssetSha256 } from "../src/reference-assets.ts";
import { generateSetupKit, type SetupStack } from "../site/setup-generator.ts";
import ts from "typescript";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");

function withTempProject(check: (dir: string) => void): void {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "kiku-onboarding-"));
  try {
    check(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function onboardingCli(dir: string, ...args: string[]): string {
  const result = Bun.spawnSync([process.execPath, join(ROOT, "src", "cli.ts"), ...args], { cwd: dir });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  return result.stdout.toString();
}

describe("CLI onboarding", () => {
  test("copies the reference assets once, even when components are forced", () => withTempProject(dir => {
    writeFileSync(join(dir, "package.json"), '{"dependencies":{"vue":"^3"}}');
    const add = (...args: string[]) => JSON.parse(onboardingCli(dir, "add", "buttons", "--out", "components", ...args));
    const result = add("--format", "react");
    expect(Object.keys(result).slice(0, 4)).toEqual(["format", "outDir", "dryRun", "files"]);
    expect(result).toMatchObject({
      format: "react", formatSource: "flag", detectedStack: { framework: "vue", format: "vue" },
    });
    const out = join(dir, "components");
    expect(result.assets).toEqual(["kiku.css", "theme.js"].map(name => ({ name, path: join(out, name), status: "written" })));
    for (const name of ["kiku.css", "theme.js"] as const) {
      expect(readFileSync(join(out, name), "utf8")).toBe(referenceAssets[name]);
    }
    expect(existsSync(join(out, "patterns.js"))).toBe(false);
    expect(result.nextSteps[0]).toContain('import "./components/kiku.css";');
    expect(result.nextSteps.at(-1)).toBe("Verify the result: kiku verify http://localhost:5173 --crawl");
    const css = join(out, "kiku.css");
    writeFileSync(css, "/* custom styles */");
    expect(add("--format", "vue").assets.map((asset: { status: string }) => asset.status)).toEqual(["exists", "exists"]);
    writeFileSync(join(out, "KikuButtons.vue"), "custom component");
    const forced = add("--format", "vue", "--force");
    expect(forced.files[0].status).toBe("written");
    expect(forced.assets.map((asset: { status: string }) => asset.status)).toEqual(["exists", "exists"]);
    expect(readFileSync(css, "utf8")).toBe("/* custom styles */");
    expect(readFileSync(join(out, "KikuButtons.vue"), "utf8")).toContain("<template>");
  }));

  test("ships patterns only for JS extensions and explains when they bind", () => withTempProject(dir => {
    const { id } = getCatalogComponents({ layer: "js-extension" })[0]!;
    for (const format of ["html", "react", "vue"]) {
      const result = JSON.parse(onboardingCli(dir, "add", "buttons", id, "--format", format, "--out", format));
      const path = join(dir, format, "patterns.js");
      expect(result.assets.at(-1)).toEqual({ name: "patterns.js", path, status: "written" });
      expect(readFileSync(path, "utf8")).toBe(referenceAssets["patterns.js"]);
      if (format === "html") {
        expect(result.nextSteps[0]).toBe('Add <link rel="stylesheet" href="html/kiku.css"> to <head>');
        expect(result.nextSteps).toContain("Load html/patterns.js with defer to enable JS-extension behaviour.");
      } else {
        expect(result.nextSteps.join("\n")).toContain("it does not re-bind components mounted later");
      }
    }
    for (const [name, contents] of Object.entries(referenceAssets)) {
      expect(createHash("sha256").update(contents).digest("hex")).toBe(referenceAssetSha256[name as keyof typeof referenceAssets]);
    }
  }));

  test("--no-assets writes only components and --dry-run creates nothing", () => withTempProject(dir => {
    const { id } = getCatalogComponents({ layer: "js-extension" })[0]!;
    const dryRun = JSON.parse(onboardingCli(dir, "add", "buttons", id, "--out", "components", "--dry-run"));
    expect(dryRun.files.map((file: { status: string }) => file.status)).toEqual(["dry-run", "dry-run"]);
    expect(dryRun.assets.map((asset: { status: string }) => asset.status)).toEqual(["dry-run", "dry-run", "dry-run"]);
    expect(readdirSync(dir)).toEqual([]);

    const noAssets = JSON.parse(onboardingCli(dir, "add", "buttons", "--out", "components", "--no-assets"));
    expect(noAssets.assets).toEqual([]);
    expect(readdirSync(join(dir, "components"))).toEqual(["KikuButtons.tsx"]);
    const noAssetsDryRun = JSON.parse(onboardingCli(dir, "add", "buttons", "--out", "unused", "--no-assets", "--dry-run"));
    expect(noAssetsDryRun.assets).toEqual([]);
    expect(existsSync(join(dir, "unused"))).toBe(false);
  }));

  test.each([
    ['{"dependencies":{"vue":"^3"}}', "KikuButtons.vue", "detected", "vue"],
    ['{"dependencies":{"next":"15"}}', "KikuButtons.tsx", "detected", "next"],
    ["{}", "kiku-buttons.html", "detected", "html"],
    [null, "KikuButtons.tsx", "default", null],
    ["{ broken", "KikuButtons.tsx", "default", null],
  ])("chooses the scaffold format for manifest %s", (manifest, filename, formatSource, framework) => withTempProject(dir => {
    if (manifest !== null) writeFileSync(join(dir, "package.json"), manifest);
    const result = JSON.parse(onboardingCli(dir, "add", "buttons"));
    expect(result.formatSource).toBe(formatSource);
    expect(result.detectedStack?.framework ?? null).toBe(framework);
    expect(existsSync(join(dir, "src", "components", "kiku", filename))).toBe(true);
  }));

  test("detects dependency precedence and package managers without searching parent directories", () => withTempProject(dir => {
    const manifest = join(dir, "package.json");
    const stack = (data: unknown) => {
      writeFileSync(manifest, JSON.stringify(data));
      return detectStack(dir);
    };
    writeFileSync(join(dir, "bun.lockb"), "");
    expect(stack({})?.packageManager).toBe("bun");
    writeFileSync(join(dir, "bun.lock"), "");
    rmSync(join(dir, "bun.lockb"));
    expect(detectStack(dir)?.packageManager).toBe("bun");
    writeFileSync(join(dir, "yarn.lock"), "");
    expect(detectStack(dir)?.packageManager).toBe("yarn");
    writeFileSync(join(dir, "pnpm-lock.yaml"), "");
    expect(detectStack(dir)?.packageManager).toBe("pnpm");
    expect(stack({ packageManager: "npm@11.0.0" })?.packageManager).toBe("npm");
    expect(stack({ packageManager: "unknown@1" })?.packageManager).toBe("pnpm");
    expect(stack({ dependencies: { vite: "*" }, devDependencies: { vue: "*" }, peerDependencies: { next: "*" } })).toEqual({
      framework: "next", format: "react", packageJson: manifest, packageManager: "pnpm", devUrl: "http://localhost:3000",
      confidentDevUrl: "http://localhost:3000",
    });
    const child = join(dir, "nested");
    mkdirSync(child);
    expect(detectStack(child)).toBeNull();
    expect(stack(null)).toBeNull();
    expect(stack({ dependencies: null, devDependencies: ["vue"] })).toMatchObject({ framework: "html", devUrl: null });
    writeFileSync(manifest, "\uFEFF" + JSON.stringify({ dependencies: { vue: "^3" } }));
    expect(detectStack(dir)).toMatchObject({ framework: "vue", format: "vue", devUrl: "http://localhost:5173" });
  }));

  test.each([
    [["nuxt", "vue"], "nuxt", "vue", 3000],
    [["astro", "@astrojs/react", "@astrojs/vue"], "astro", "react", 4321],
    [["astro", "@astrojs/vue"], "astro", "vue", 4321],
    [["astro"], "astro", "html", 4321],
    [["@sveltejs/kit", "react", "vite"], "svelte", "html", 5173],
    [["svelte", "vue"], "svelte", "html", 5173],
    [["vue", "react"], "vue", "vue", 5173],
    [["react"], "react", "react", 3000],
    [["preact", "vite"], "react", "react", 5173],
    [["vite"], "vite", "html", 5173],
  ] as const)("detects %j dependencies", (names, framework, format, port) => withTempProject(dir => {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: Object.fromEntries(names.map(name => [name, "*"])) }));
    expect(detectStack(dir)).toMatchObject({ framework, format, devUrl: "http://localhost:" + port, packageManager: "npm" });
  }));

  test.each([
    ["next", "nextjs"], ["vite", "vite"], ["astro", "astro"], ["vue", "vue-svelte"], ["svelte", "vue-svelte"],
  ] satisfies [string, SetupStack][])("uses the setup kit port for %s", (dependency, stack) => withTempProject(dir => {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: { [dependency]: "*" } }));
    const kit = generateSetupKit({ stack, tool: "codex", lang: "en" });
    const detected = detectStack(dir);
    expect(detected?.devUrl).toBeTruthy();
    expect(kit.summary.match(/port (\d+)/)?.[1]).toBe(new URL(detected!.devUrl!).port);
  }));

  test("init detects the target project's stack without scaffolding reference assets", () => withTempProject(dir => {
    const target = join(dir, "app");
    mkdirSync(target);
    writeFileSync(join(dir, "package.json"), '{"dependencies":{"next":"*"}}');
    writeFileSync(join(target, "package.json"), '{"dependencies":{"vue":"*"}}');
    const result = JSON.parse(onboardingCli(dir, "init", target, "--mcp"));
    expect(Object.keys(result).slice(0, 4)).toEqual(["status", "contractPath", "createdFiles", "skippedFiles"]);
    expect(result).toMatchObject({
      status: "initialized", contractPath: join(target, "kiku.contract.ts"),
      detectedStack: { framework: "vue", devUrl: "http://localhost:5173" },
      nextSteps: [
        "kiku add buttons modal (detected format: vue)", "kiku check src --format pretty",
        "npx playwright-core install chromium", "kiku verify http://localhost:5173 --crawl",
        "Restart your MCP client so it loads .mcp.json",
      ],
    });
    expect(readdirSync(target).sort()).toEqual([".mcp.json", "kiku.contract.ts", "package.json"]);
    const fallback = JSON.parse(onboardingCli(dir, "init", "plain"));
    expect(fallback.detectedStack).toBeNull();
    expect(fallback.nextSteps[0]).toBe("kiku add buttons modal (default format: react)");
    expect(fallback.nextSteps.at(-1)).toBe("kiku verify http://localhost:3000 --crawl");
    expect(readdirSync(join(dir, "plain"))).toEqual(["kiku.contract.ts"]);
  }));

  test("help advertises --no-assets", () => withTempProject(dir => {
    expect(onboardingCli(dir, "--help")).toContain("--no-assets");
  }));

  test("init -> add all 100 components -> check passes with zero errors across react, vue, and html", () => {
    const ids = JSON.parse(onboardingCli(ROOT, "add", "--list")).components.map((c: { id: string }) => c.id);
    expect(ids).toHaveLength(100);
    for (const format of ["react", "vue", "html"] as const) {
      withTempProject(dir => {
        onboardingCli(dir, "init");
        onboardingCli(dir, "add", ...ids, "--format", format, "--out", "src/kiku");
        const checked = JSON.parse(onboardingCli(dir, "check", "src/kiku"));
        expect(checked.passed, `${format}: ${JSON.stringify(checked.diagnostics)}`).toBe(true);
        expect(checked.filesScanned).toBe(100);
        expect(checked.diagnostics).toEqual([]);
      });
    }
  });

  test("add suggests close component IDs on typos and omits hints when unrelated", () => withTempProject(dir => {
    const cliPath = join(ROOT, "src", "cli.ts");
    const typo = Bun.spawnSync([process.execPath, cliPath, "add", "tabs"], { cwd: dir });
    expect(typo.exitCode).toBe(2);
    const typoErr = typo.stderr.toString();
    expect(typoErr).toContain("Unknown component id(s): tabs (did you mean:");
    expect(typoErr).toContain("css-tabs");
    expect(typoErr).toContain("aria-tabs");

    const unrelated = Bun.spawnSync([process.execPath, cliPath, "add", "zzzzqzx"], { cwd: dir });
    expect(unrelated.exitCode).toBe(2);
    const unrelatedErr = unrelated.stderr.toString();
    expect(unrelatedErr).toContain("Unknown component id(s): zzzzqzx.");
    expect(unrelatedErr).not.toContain("did you mean:");

    const singleChar = Bun.spawnSync([process.execPath, cliPath, "add", "a"], { cwd: dir });
    expect(singleChar.exitCode).toBe(2);
    expect(singleChar.stderr.toString()).not.toContain("did you mean:");
  }));
});

let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";
let engine: KikuOracleEngine;
let crawlFixed = false;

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
      if (url.pathname === "/crawl-a") {
        const faint = crawlFixed ? "" : '<p id="crawl-a-faint" style="color:#9ca3af;background:#fff">Low A</p>';
        return new Response(
          `<!doctype html><html><body style="background:#fff;color:#111"><main><a href="/crawl-b">Next</a>${faint}</main></body></html>`,
          { headers: { "content-type": "text/html; charset=utf-8" } },
        );
      }
      if (url.pathname === "/crawl-b") {
        const faint = crawlFixed ? "" : '<p id="crawl-b-faint" style="color:#9ca3af;background:#fff">Low B</p>';
        return new Response(
          `<!doctype html><html><body style="background:#fff;color:#111"><main><h1>Route B</h1>${faint}</main></body></html>`,
          { headers: { "content-type": "text/html; charset=utf-8" } },
        );
      }
      if (url.pathname === "/redirect-clean") {
        return new Response(null, { status: 302, headers: { location: "/clean" } });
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
  test("MCP exposes eight tools and four resources and executes verify -> inspect -> probe -> audit -> catalog -> palette -> propose_fix", async () => {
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
      "kiku_propose_fix",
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
        params: { name: "kiku_find_component", arguments: { id: firstId, format: "react" } },
      },
      contract
    );
    const byIdBody = (byIdRes.result as { structuredContent: { format: string; component: { id: string; html: string; code: string } } }).structuredContent;
    expect(byIdBody.component.id).toBe(firstId);
    expect(byIdBody.format).toBe("react");
    expect(byIdBody.component.code).toContain("export function Kiku");
    expect(byIdBody.component.code).toContain("className=");

    const vueByIdRes = await handleMcpRequest(
      engine,
      {
        jsonrpc: "2.0",
        id: 91,
        method: "tools/call",
        params: { name: "kiku_find_component", arguments: { id: firstId, format: "vue" } },
      },
      contract
    );
    expect((vueByIdRes.result as { structuredContent: { component: { code: string } } }).structuredContent.component.code).toContain("<template>");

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

    // kiku_propose_fix: deterministic unified diff from cached runtime violation + apply inside temp workspace
    const contrastViolation = (verifyRes.result as { structuredContent: { violations: { id: string; code: string }[] } })
      .structuredContent.violations.find((v) => v.code === "COMPUTED_CONTRAST_FAIL" || v.code === "TAP_TARGET_TOO_SMALL");
    expect(contrastViolation).toBeDefined();
    const fixCwd = process.cwd();
    const fixDir = mkdtempSync(join(tmpdir(), "kiku-propose-fix-"));
    try {
      process.chdir(fixDir);
      writeFileSync(
        join(fixDir, "Target.tsx"),
        'export function Target() {\n  return <button className="text-ink-faint px-2 py-1">Go</button>;\n}\n',
        "utf8",
      );
      const dryFix = await handleMcpRequest(
        engine,
        {
          jsonrpc: "2.0",
          id: 11,
          method: "tools/call",
          params: {
            name: "kiku_propose_fix",
            arguments: { violationId: contrastViolation!.id, filePath: "Target.tsx", line: 2 },
          },
        },
        contract
      );
      const dryBody = (dryFix.result as { structuredContent: { patchAvailable: boolean; applied: boolean; unifiedDiff: string | null } }).structuredContent;
      expect(dryBody.patchAvailable).toBe(true);
      expect(dryBody.applied).toBe(false);
      expect(dryBody.unifiedDiff).toContain("--- a/Target.tsx");

      const applyFix = await handleMcpRequest(
        engine,
        {
          jsonrpc: "2.0",
          id: 111,
          method: "tools/call",
          params: {
            name: "kiku_propose_fix",
            arguments: { violationId: contrastViolation!.id, filePath: "Target.tsx", line: 2, apply: true },
          },
        },
        contract
      );
      expect((applyFix.result as { structuredContent: { applied: boolean } }).structuredContent.applied).toBe(true);
      expect(readFileSync(join(fixDir, "Target.tsx"), "utf8")).not.toContain('className="text-ink-faint px-2 py-1"');

      // CLI `kiku add` in React & Vue formats + skip existing without --force
      expect(await runCli(["add", "buttons", "--format", "react", "--out", "components"])).toBe(0);
      const addedTsx = readFileSync(join(fixDir, "components", "KikuButtons.tsx"), "utf8");
      expect(addedTsx).toContain("export function KikuButtons()");
      expect(addedTsx).toContain("className=");
      expect(await runCli(["add", "buttons", "--format", "vue", "--out", "components"])).toBe(0);
      expect(readFileSync(join(fixDir, "components", "KikuButtons.vue"), "utf8")).toContain("<template>");
      expect(await runCli(["add", "nonexistent-component-id"])).toBe(2);
      expect(await runCli(["add", "buttons", "--format", "svelte"])).toBe(2);
    } finally {
      process.chdir(fixCwd);
      rmSync(fixDir, { recursive: true, force: true });
    }
  });

  test("Wave 7 hardening: all 100 catalog components emit valid TSX and proposeRuntimeFix handles edge cases safely", () => {
    const all = getCatalogComponents();
    expect(all).toHaveLength(100);
    for (const entry of all) {
      const tsx = formatComponentCode(entry, "react");
      const sf = ts.createSourceFile(`${entry.id}.tsx`, tsx, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TSX);
      const parseDiagnostics = (sf as unknown as { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics ?? [];
      expect(parseDiagnostics, `TSX parse errors in ${entry.id}`).toEqual([]);
      expect(tsx).not.toMatch(/\bstyle="/);
    }

    // proposeRuntimeFix edge cases
    expect(parseSourceHint("http://localhost:3000")).toBeNull();
    const mkViolation = (code: any, measured: Record<string, string | number> = {}, suggestedActions: string[] = []) => ({
      id: "v1", severity: "error" as const, invariantId: "a11y-valid-aria-state" as const, code,
      viewport: "1280x800", statePath: [], occurrences: 1,
      target: { selector: "#x", role: "button", textPreview: null, sourceHint: null, classes: [] },
      measured, fixHint: { cause: "test", suggestedActions },
    });
    // 1. OVERLAY_OCCLUDED handles z-[999] and -z-10 cleanly
    const z1 = proposeRuntimeFixFromText({
      violation: mkViolation("OVERLAY_OCCLUDED"), filePath: "A.tsx", line: 1,
      sourceText: '<div className="fixed z-[999] p-4">Modal</div>',
    });
    expect(z1.proposal.afterLine).toBe('<div className="fixed layer-modal p-4">Modal</div>');
    const z2 = proposeRuntimeFixFromText({
      violation: mkViolation("OVERLAY_OCCLUDED"), filePath: "A.tsx", line: 1,
      sourceText: '<div className="fixed -z-10 p-4">Modal</div>',
    });
    expect(z2.proposal.afterLine).toBe('<div className="fixed layer-modal p-4">Modal</div>');
    // 2. TAP_TARGET_TOO_SMALL rewrites recognized cn() helpers in-place without duplicating className={...},
    //    and declines opaque dynamic expressions like styles.btn
    const cnDyn = proposeRuntimeFixFromText({
      violation: mkViolation("TAP_TARGET_TOO_SMALL"), filePath: "A.tsx", line: 1,
      sourceText: '<button className={cn("btn", active)}>Go</button>',
    });
    expect(cnDyn.proposal.patchAvailable).toBe(true);
    expect(cnDyn.proposal.afterLine).toBe('<button className={cn("btn min-h-11 min-w-11", active)}>Go</button>');
    const opaqueDyn = proposeRuntimeFixFromText({
      violation: mkViolation("TAP_TARGET_TOO_SMALL"), filePath: "A.tsx", line: 1,
      sourceText: '<button className={styles.btn}>Go</button>',
    });
    expect(opaqueDyn.proposal.patchAvailable).toBe(false);
    // 3. INVALID_ARIA_STATE refuses to rewrite non-boolean aria-sort="off" to "false"
    const nonBool = proposeRuntimeFixFromText({
      violation: mkViolation("INVALID_ARIA_STATE", { attribute: "aria-sort", value: "off" }),
      filePath: "A.tsx", line: 1, sourceText: '<th aria-sort="off">Col</th>',
    });
    expect(nonBool.proposal.patchAvailable).toBe(false);
    // 4. MISSING_ACCESSIBLE_NAME refuses generic placeholder without id/name/title
    const noId = proposeRuntimeFixFromText({
      violation: mkViolation("MISSING_ACCESSIBLE_NAME"), filePath: "A.tsx", line: 1,
      sourceText: '<button type="button"></button>',
    });
    expect(noId.proposal.patchAvailable).toBe(false);
    // 5. POSITIVE_TABINDEX handles +1 and ignores data-tabindex
    const posTab = proposeRuntimeFixFromText({
      violation: mkViolation("POSITIVE_TABINDEX"), filePath: "A.tsx", line: 1,
      sourceText: '<button data-tabindex="9" tabIndex={+3}>Go</button>',
    });
    expect(posTab.proposal.afterLine).toBe('<button data-tabindex="9" tabIndex={0}>Go</button>');
    // 6. OVERLAY_OCCLUDED handles z-[-1] and avoids duplicate layer-modal
    const zNeg = proposeRuntimeFixFromText({
      violation: mkViolation("OVERLAY_OCCLUDED"), filePath: "A.tsx", line: 1,
      sourceText: '<div className="fixed z-[-1] layer-modal p-4">Modal</div>',
    });
    expect(zNeg.proposal.afterLine).toBe('<div className="fixed layer-modal p-4">Modal</div>');
    // 7. COMPUTED_CONTRAST_FAIL replaces text-white/60 and strips conflicting dark:text-*
    const contrast = proposeRuntimeFixFromText({
      violation: mkViolation("COMPUTED_CONTRAST_FAIL", {}, ["Use text-ink-primary for AA contrast"]),
      filePath: "A.tsx", line: 1,
      sourceText: '<p className="text-white/60 dark:text-slate-400 text-sm">Hi</p>',
    });
    expect(contrast.proposal.afterLine).toBe('<p className="text-ink-primary text-sm">Hi</p>');
    // 8. htmlToJsx converts indented comments with apostrophes and */ cleanly, and ignores data-type
    const commentJsx = htmlToJsx("<div>\n  <!-- user's */ note -->\n  <input data-type=\"hidden\" value=\"abc\">\n</div>");
    expect(commentJsx).toContain("{/* user's *\\/ note */}");
    expect(commentJsx).toContain('defaultValue="abc"');
    const commentSf = ts.createSourceFile("Comment.tsx", `export const C = () => (${commentJsx});`, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TSX);
    expect((commentSf as unknown as { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics ?? []).toEqual([]);
    // 9. Multi-element lines scope class/attr edits strictly to the violating element (or bail to manual when ambiguous)
    const scopedTap = proposeRuntimeFixFromText({
      violation: {
        ...mkViolation("TAP_TARGET_TOO_SMALL"),
        target: { selector: "#save", role: "button", textPreview: "Save", sourceHint: null, classes: [] },
      },
      filePath: "A.tsx", line: 1,
      sourceText: '<div className="toolbar"><button id="save">Save</button></div>',
    });
    expect(scopedTap.proposal.afterLine).toBe('<div className="toolbar"><button className="min-h-11 min-w-11" id="save">Save</button></div>');
    const ambiguousTap = proposeRuntimeFixFromText({
      violation: {
        ...mkViolation("TAP_TARGET_TOO_SMALL"),
        target: { selector: "button", role: "button", textPreview: "A", sourceHint: null, classes: [] },
      },
      filePath: "A.tsx", line: 1,
      sourceText: '<div className="toolbar"><button>A</button><button>B</button></div>',
    });
    expect(ambiguousTap.proposal.patchAvailable).toBe(false);
    const scopedContrast = proposeRuntimeFixFromText({
      violation: {
        ...mkViolation("COMPUTED_CONTRAST_FAIL", {}, ["Use text-ink-primary"]),
        target: { selector: "#caption", role: "paragraph", textPreview: "Note", sourceHint: null, classes: [] },
      },
      filePath: "A.tsx", line: 1,
      sourceText: '<div className="text-slate-400"><p id="caption" className="text-gray-400">Note</p></div>',
    });
    expect(scopedContrast.proposal.afterLine).toBe('<div className="text-slate-400"><p id="caption" className="text-ink-primary">Note</p></div>');
    const ambiguousOverlay = proposeRuntimeFixFromText({
      violation: {
        ...mkViolation("OVERLAY_OCCLUDED"),
        target: { selector: "#other", role: "dialog", textPreview: null, sourceHint: null, classes: [] },
      },
      filePath: "A.tsx", line: 1,
      sourceText: '<div className="fixed z-10"><span className="z-20">Hi</span></div>',
    });
    expect(ambiguousOverlay.proposal.patchAvailable).toBe(false);
    // 10. Expanded deterministic fixes: FOCUS_RING_INVISIBLE, REDUCED_MOTION_IGNORED, BROKEN_MEDIA (distortion only), HORIZONTAL_SCROLL / VIEWPORT_CLIPPING
    const focusRing = proposeRuntimeFixFromText({
      violation: mkViolation("FOCUS_RING_INVISIBLE"),
      filePath: "A.tsx", line: 1,
      sourceText: '<button className="px-4 outline-none focus:outline-0">Save</button>',
    });
    expect(focusRing.proposal.afterLine).toBe('<button className="px-4 focus-visible:outline-2">Save</button>');
    const reducedMotion = proposeRuntimeFixFromText({
      violation: mkViolation("REDUCED_MOTION_IGNORED"),
      filePath: "A.tsx", line: 1,
      sourceText: '<div className="transition-transform sm:animate-pulse">Card</div>',
    });
    expect(reducedMotion.proposal.afterLine).toBe('<div className="transition-transform sm:animate-pulse motion-reduce:transition-none motion-reduce:animate-none">Card</div>');
    const mediaDistort = proposeRuntimeFixFromText({
      violation: mkViolation("BROKEN_MEDIA", { reason: "aspect-ratio-distortion", distortionRatio: 1.9 }),
      filePath: "A.tsx", line: 1,
      sourceText: '<img src="/hero.jpg" className="w-full h-40 object-fill" alt="Hero" />',
    });
    expect(mediaDistort.proposal.afterLine).toBe('<img src="/hero.jpg" className="w-full h-40 object-cover" alt="Hero" />');
    const media404 = proposeRuntimeFixFromText({
      violation: mkViolation("BROKEN_MEDIA", { reason: "broken-image", naturalWidth: 0 }),
      filePath: "A.tsx", line: 1,
      sourceText: '<img src="/missing.jpg" className="w-full h-40" alt="Hero" />',
    });
    expect(media404.proposal.patchAvailable).toBe(false);
    const hScroll = proposeRuntimeFixFromText({
      violation: mkViolation("HORIZONTAL_SCROLL"),
      filePath: "page.html", line: 1,
      sourceText: '<div class="w-[900px]">Wide</div>',
    });
    expect(hScroll.proposal.afterLine).toBe('<div class="w-[900px] max-w-full">Wide</div>');
    const hScrollAlreadyMax = proposeRuntimeFixFromText({
      violation: mkViolation("VIEWPORT_CLIPPING"),
      filePath: "A.tsx", line: 1,
      sourceText: '<div className="max-w-lg">Panel</div>',
    });
    expect(hScrollAlreadyMax.proposal.patchAvailable).toBe(false);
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
      ["kiku_propose_fix", { violationId: "missing" }],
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

  test("MCP supports CLI-parity crawl, routes, budgetMs, allowRedirects, browser, and isolated widget-probe delta", async () => {
    const contract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });
    const call = (name: string, args: Record<string, unknown>) =>
      handleMcpRequest(engine, { jsonrpc: "2.0", id: 201, method: "tools/call", params: { name, arguments: args } }, contract);

    crawlFixed = false;
    const crawl1 = (await call("kiku_verify", {
      url: `${baseUrl}/crawl-a`,
      crawl: true,
      maxRoutes: 5,
      viewports: ["1280x800"],
      browser: "chromium",
      budgetMs: 4000,
    })).result as { isError?: boolean; structuredContent: { summary: { routesChecked: number; totalErrors: number; passed: boolean }; routes: { route: string; report: { summary: { errorCount: number } } }[]; delta?: unknown } };
    expect(crawl1.isError).toBeUndefined();
    expect(crawl1.structuredContent.summary.routesChecked).toBe(2);
    expect(crawl1.structuredContent.summary.totalErrors).toBeGreaterThanOrEqual(2);
    expect(crawl1.structuredContent.routes.map((r) => r.route)).toEqual(["/crawl-a", "/crawl-b"]);
    expect(crawl1.structuredContent.delta).toBeUndefined();

    crawlFixed = true;
    const crawl2 = (await call("kiku_verify", {
      url: `${baseUrl}/crawl-a`,
      crawl: true,
      maxRoutes: 5,
      viewports: ["1280x800"],
      browser: "chromium",
      budgetMs: 4000,
    })).result as { isError?: boolean; structuredContent: { summary: { routesChecked: number; totalErrors: number; passed: boolean }; routes: { route: string; report: { delta?: { fixed: string[] } } }[]; delta?: { fixed: string[]; remaining: string[]; newlyIntroduced: string[] } } };
    expect(crawl2.isError).toBeUndefined();
    expect(crawl2.structuredContent.summary).toMatchObject({ passed: true, routesChecked: 2, totalErrors: 0 });
    expect(crawl2.structuredContent.delta?.fixed.length).toBeGreaterThanOrEqual(2);
    expect(crawl2.structuredContent.delta?.newlyIntroduced).toEqual([]);
    expect(crawl2.structuredContent.routes.every((r) => r.report.delta !== undefined)).toBe(true);

    crawlFixed = false;
    const routesRes = (await call("kiku_verify", {
      url: baseUrl,
      routes: ["/clean", "/crawl-a"],
      viewports: ["1280x800"],
    })).result as { isError?: boolean; structuredContent: { summary: { routesChecked: number; routesFailed: number } } };
    expect(routesRes.isError).toBeUndefined();
    expect(routesRes.structuredContent.summary).toMatchObject({ routesChecked: 2, routesFailed: 1 });

    const redirectRes = (await call("kiku_verify", {
      url: `${baseUrl}/redirect-clean`,
      viewports: ["1280x800"],
      allowRedirects: true,
    })).result as { isError?: boolean; structuredContent: { finalUrl?: string; summary: { passed: boolean } } };
    expect(redirectRes.isError).toBeUndefined();
    expect(redirectRes.structuredContent.finalUrl).toBe(`${baseUrl}/clean`);
    expect(redirectRes.structuredContent.summary.passed).toBe(true);

    const auditCrawlRes = (await call("kiku_audit", {
      url: `${baseUrl}/crawl-a`,
      target: "fixtures/clean-app/CleanPage.tsx",
      crawl: true,
      maxRoutes: 5,
      viewports: ["1280x800"],
      budgetMs: 4000,
    })).result as { isError?: boolean; structuredContent: { passed: boolean; summary: { routesChecked: number; routesFailed: number; runtimeErrors: number } } };
    expect(auditCrawlRes.isError).toBeUndefined();
    expect(auditCrawlRes.structuredContent.passed).toBe(false);
    expect(auditCrawlRes.structuredContent.summary).toMatchObject({ routesChecked: 2, routesFailed: 2 });

    // kiku_probe_widget uses a widget-scoped delta key so it never corrupts full-route delta state
    const isolatedEngine = new KikuOracleEngine();
    await isolatedEngine.ensureBrowser();
    try {
      const full1 = (await handleMcpRequest(isolatedEngine, {
        jsonrpc: "2.0", id: 210, method: "tools/call",
        params: { name: "kiku_verify", arguments: { url: `${baseUrl}/broken`, viewports: ["1280x800"] } },
      }, contract)).result as { structuredContent: { violations: { id: string }[] } };
      expect(full1.structuredContent.violations.length).toBeGreaterThanOrEqual(2);

      const probe = (await handleMcpRequest(isolatedEngine, {
        jsonrpc: "2.0", id: 211, method: "tools/call",
        params: { name: "kiku_probe_widget", arguments: { url: `${baseUrl}/broken`, triggerSelector: "#anc-pop-trigger", budgetMs: 2000, browser: "chromium" } },
      }, contract)).result as { isError?: boolean; structuredContent: { delta?: unknown } };
      expect(probe.isError).toBeUndefined();
      expect(probe.structuredContent.delta).toBeUndefined();

      const full2 = (await handleMcpRequest(isolatedEngine, {
        jsonrpc: "2.0", id: 212, method: "tools/call",
        params: { name: "kiku_verify", arguments: { url: `${baseUrl}/broken`, viewports: ["1280x800"] } },
      }, contract)).result as { structuredContent: { delta?: { fixed: string[]; newlyIntroduced: string[]; remaining: string[] } } };
      expect(full2.structuredContent.delta?.fixed).toEqual([]);
      expect(full2.structuredContent.delta?.newlyIntroduced).toEqual([]);
      expect(full2.structuredContent.delta?.remaining.length).toBe(full1.structuredContent.violations.length);

      // Initial manifest-backed widget probe must NOT write top-level url/violationIds into last-oracle.json
      const snapDir = mkdtempSync(join(realpathSync(tmpdir()), "kiku-probe-snap-"));
      const firstProcessEngine = new KikuOracleEngine();
      await firstProcessEngine.ensureBrowser();
      try {
        const manifestPath = join(snapDir, "kiku.manifest.json");
        const probeFirst = await firstProcessEngine.verify({
          url: `${baseUrl}/broken`,
          targetSelector: "#anc-pop-trigger",
          viewports: ["1280x800"],
          manifestPath,
          contract,
        });
        expect(probeFirst.delta).toBeUndefined();
        const snapPath = join(snapDir, "last-oracle.json");
        const initialSnap = JSON.parse(readFileSync(snapPath, "utf8")) as {
          url?: string;
          violationIds?: string[];
          routes?: Record<string, string[]>;
        };
        expect(initialSnap.url).toBeUndefined();
        expect(initialSnap.violationIds).toBeUndefined();
        expect(Object.keys(initialSnap.routes ?? {})).toEqual([`${baseUrl}/broken##target=#anc-pop-trigger`]);

        // Fresh engine modeling next CLI process: first full-route verify must NOT falsely diff against widget probe baseline
        const nextProcessEngine = new KikuOracleEngine();
        await nextProcessEngine.ensureBrowser();
        try {
          const firstFullAfterProbe = await nextProcessEngine.verify({
            url: `${baseUrl}/broken`,
            viewports: ["1280x800"],
            manifestPath,
            contract,
          });
          expect(firstFullAfterProbe.violations.length).toBeGreaterThanOrEqual(2);
          expect(firstFullAfterProbe.delta).toBeUndefined();

          const secondProbe = await nextProcessEngine.verify({
            url: `${baseUrl}/broken`,
            targetSelector: "#anc-pop-trigger",
            viewports: ["1280x800"],
            manifestPath,
            contract,
          });
          expect(secondProbe.delta).toBeDefined();
          expect(secondProbe.delta?.newlyIntroduced).toEqual([]);
        } finally {
          await nextProcessEngine.close();
        }
      } finally {
        await firstProcessEngine.close();
        rmSync(snapDir, { recursive: true, force: true });
      }
    } finally {
      await isolatedEngine.close();
    }
  }, 60_000);
});
