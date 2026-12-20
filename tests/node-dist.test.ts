import { beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import packageJson from "../package.json";
import { generateStandaloneBundle } from "../src/bundle.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { formatMultiRouteSarif, formatOracleSarif, formatStaticSarif } from "../src/formatters.ts";
import { handleLspMessage, KikuLspSession } from "../src/lsp.ts";
import { handleMcpRequest } from "../src/mcp.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { generateAccessiblePalette } from "../src/palette.ts";
import { runStaticCheck } from "../src/static-check.ts";
import type { KikuOracleReport, MultiRouteVerifyReport } from "../src/types.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");
const DIST_CLI = join(ROOT, "dist", "cli.js");

describe("Node.js dist build and zero-browser core boundary", () => {
  beforeAll(() => {
    if (!existsSync(DIST_CLI)) {
      const build = spawnSync("bun", ["run", "scripts/build.ts"], {
        cwd: ROOT,
        encoding: "utf8",
      });
      if (build.status !== 0) {
        throw new Error(`Build failed: ${build.stderr}`);
      }
    }
  }, 20000);

  test("Node init --harness detects Vite, supports CI without a contract and removes the URL on request", () => {
    const cwd = mkdtempSync(join(tmpdir(), "kiku-vite-"));
    try {
      writeFileSync(join(cwd, "package.json"), JSON.stringify({ devDependencies: { vite: "*", react: "*" } }));
      const init = (...flags: string[]) => {
        const result = spawnSync("node", [DIST_CLI, "init", "--harness", "claude", ...flags], { cwd, encoding: "utf8" });
        expect(result.status).toBe(0);
        return JSON.parse(result.stdout);
      };
      const result = init("--ci");
      expect(result.contractPath).toBeNull();
      expect(result.harnessUrl).toBe("http://localhost:5173");
      expect(existsSync(join(cwd, ".github/workflows/kiku.yml"))).toBe(true);
      const stop = () => JSON.parse(readFileSync(join(cwd, ".claude/settings.json"), "utf8")).hooks.Stop[0].hooks[0].command;
      expect(stop()).toContain('--url "http://localhost:5173"');
      expect(init("--url", "http://localhost:4100").nextSteps[1]).toBe("kiku verify http://localhost:4100 --crawl");
      expect(stop()).toContain('--url "http://localhost:4100"');
      expect(init("--no-url").harnessUrl).toBeUndefined();
      expect(stop()).not.toContain("--url");
      expect(existsSync(join(cwd, "kiku.contract.ts"))).toBe(false);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("Node CLI prints the package version and emits scoped MCP config and contracts", () => {
    const help = spawnSync("node", [DIST_CLI, "--help"], { cwd: ROOT, encoding: "utf8" });
    expect(help.stdout).toContain("--version");
    for (const arg of ["--version", "-v", "version"]) {
      const run = spawnSync("node", [DIST_CLI, arg], { cwd: ROOT, encoding: "utf8" });
      expect(run.status).toBe(0);
      expect(run.stdout).toBe(packageJson.version + "\n");
      expect(run.stderr).toBe("");
    }

    const tmp = mkdtempSync(join(tmpdir(), "kiku-scoped-init-"));
    try {
      const init = spawnSync("node", [DIST_CLI, "init", "--mcp"], { cwd: tmp, encoding: "utf8" });
      expect(init.status).toBe(0);
      const expectedMcpConfig = {
        mcpServers: {
          kiku: { command: "npx", args: ["-y", "-p", "@sakimyto/kiku", "-p", "playwright-core", "kiku", "mcp"] },
        },
      };
      expect(JSON.parse(init.stdout).mcpConfig).toEqual(expectedMcpConfig);
      expect(JSON.parse(readFileSync(join(tmp, ".mcp.json"), "utf8"))).toEqual(expectedMcpConfig);
      const contractPath = join(tmp, "kiku.contract.ts");
      const scopedContract = readFileSync(contractPath, "utf8");
      expect(scopedContract).toContain('import { defineContract } from "@sakimyto/kiku";');
      const scoped = spawnSync("node", [DIST_CLI, "context"], { cwd: tmp, encoding: "utf8" });
      expect(scoped.status).toBe(0);
      writeFileSync(contractPath, scopedContract.replace("@sakimyto/kiku", "kiku"));
      const legacy = spawnSync("node", [DIST_CLI, "context"], { cwd: tmp, encoding: "utf8" });
      expect(legacy.status).toBe(0);
      expect(legacy.stdout).toBe(scoped.stdout);
      expect(generateAccessiblePalette({ brand: "#2563eb" }).contractTs).toContain(
        'import { defineContract } from "@sakimyto/kiku";'
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("SARIF drivers, bundle metadata and RPC serverInfo share the package version", async () => {
    const contract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
    });
    const version = packageJson.version;
    const report: KikuOracleReport = {
      schemaVersion: "1.0",
      url: "http://localhost/",
      mode: "route",
      durationMs: 0,
      partial: false,
      summary: {
        passed: true,
        errorCount: 0,
        warningCount: 0,
        widgetsDiscovered: 0,
        manifestWidgetsExpected: null,
        statesExplored: 0,
        suppressedCount: 0,
        skippedComplexBackgroundCount: 0,
      },
      violations: [],
    };
    const multiRoute: MultiRouteVerifyReport = {
      schemaVersion: "1.0",
      baseUrl: report.url,
      durationMs: 0,
      partial: false,
      summary: { partial: false, passed: true, routesChecked: 1, routesFailed: 0, totalErrors: 0, totalWarnings: 0, totalWidgetsDiscovered: 0 },
      routes: [{ route: "/", url: report.url, report }],
    };
    for (const sarif of [
      formatStaticSarif(runStaticCheck({ contract, files: [] })),
      formatOracleSarif(report),
      formatMultiRouteSarif(multiRoute),
    ]) {
      expect(JSON.parse(sarif).runs[0].tool.driver.version).toBe(version);
    }

    const bundle = generateStandaloneBundle({ contract });
    expect(bundle.version).toBe(version);
    expect(JSON.parse(bundle.manifestJson).version).toBe(version);
    expect(bundle.files.find((file) => file.filename === "kiku-runtime.js")?.content).toStartWith(
      `/* @sakimyto/kiku v${version} zero-dependency browser runtime`
    );

    const request = { jsonrpc: "2.0", id: 1, method: "initialize" } as const;
    const mcp = await handleMcpRequest(new KikuOracleEngine(), request);
    const [lsp] = await handleLspMessage(new KikuLspSession({ cwd: ROOT }), request);
    expect(mcp.result).toMatchObject({ serverInfo: { name: "kiku-mcp", version } });
    expect(lsp?.result).toMatchObject({ serverInfo: { name: "kiku-lsp", version } });
  });

  test("npm pack includes the scoped public package, executable CLI, and no declaration maps or local paths", () => {
    const pack = spawnSync("npm", ["pack", "--dry-run", "--json"], { cwd: ROOT, encoding: "utf8" });
    expect(pack.status).toBe(0);
    const [manifest] = JSON.parse(pack.stdout) as [{
      name: string;
      version: string;
      files: { path: string; mode: number }[];
    }];
    expect(manifest.name).toBe("@sakimyto/kiku");
    expect(manifest.version).toBe(packageJson.version);
    expect(manifest.files.find((file) => file.path === "dist/cli.js")?.mode).toBe(0o755);
    expect(manifest.files.some((file) => file.path.endsWith(".map"))).toBe(false);
    expect(pack.stdout).not.toContain("/Users/");
    const filesWithLocalPaths = manifest.files.filter(({ path }) =>
      readFileSync(join(ROOT, path), "utf8").includes("/Users/")
    );
    expect(filesWithLocalPaths).toEqual([]);
    expect(manifest.files.some((file) => file.path === "package.json")).toBe(true);
    expect(packageJson.repository).toEqual({ type: "git", url: "git+https://github.com/sakimyto/kiku.git" });
    expect(packageJson.publishConfig.access).toBe("public");
    expect(packageJson.bin).toEqual({ kiku: "./dist/cli.js" });
  }, 30_000);

  test(
    "node dist/cli.js executes context, check --format sarif, compile --minify, and typegen without Bun",
    () => {
      const tmp = mkdtempSync(join(tmpdir(), "kiku-node-cli-"));
      try {
        const help = spawnSync("node", [DIST_CLI, "--help"], { cwd: ROOT, encoding: "utf8" });
        expect(help.status).toBe(0);
        const commands = [...help.stdout.matchAll(/^  kiku (\S+)/gm)].map(match => match[1]);
        expect(commands).toEqual([
          "init", "add", "check", "feedback", "demo", "verify", "probe-size", "probe-menu", "audit",
          "compile", "typegen", "context", "mcp", "hook", "doctor", "version",
        ]);
        expect(help.stdout).toContain("--harness [claude|cursor|codex|all]");
        expect(help.stdout).toContain("kiku hook <claude|cursor|codex> <post-edit|stop>");
        expect(help.stdout).toContain("kiku feedback pack <file> [--replay] [--browser chromium|firefox|webkit] [--format json|pretty]");
        expect(help.stdout).toContain("\n    kiku feedback gaps [--format json|pretty]  ");
        expect(help.stdout).toContain("kiku demo [--format pretty|json]");
        expect(help.stdout).toContain("[--before-url <base> | --save-actions <file> | --compare-actions <file>]");
        expect(help.stdout).toContain("kiku probe-size <url> --target <selector> --observe <selector> [--min-height <px>]");
        expect(help.stdout).toContain("kiku probe-menu <url> --target <selector>");
        for (const flag of ["--budget", "--minify", "--routes", "--typed-properties", "--tree-shake", "--report-html", "--strict-policy", "--no-jsx"]) {
          expect(help.stdout).toContain(flag);
        }
        expect(help.stdout).not.toContain("--fix");

        const ctx = spawnSync(
          "node",
          [
            DIST_CLI,
            "context",
            "--design",
            join(FIXTURES, "DESIGN.md"),
            "--theme",
            join(FIXTURES, "theme.css"),
            "--contract",
            join(FIXTURES, "kiku.contract.ts"),
          ],
          { cwd: ROOT, encoding: "utf8" }
        );
        expect(ctx.status).toBe(0);
        expect(ctx.stdout).toContain("# kiku compact contract");

        const dtsPath = join(tmp, "kiku.d.ts");
        const typegen = spawnSync(
          "node",
          [
            DIST_CLI,
            "typegen",
            "--design",
            join(FIXTURES, "DESIGN.md"),
            "--theme",
            join(FIXTURES, "theme.css"),
            "--contract",
            join(FIXTURES, "kiku.contract.ts"),
            "--out",
            dtsPath,
          ],
          { cwd: ROOT, encoding: "utf8" }
        );
        expect(typegen.status).toBe(0);
        expect(existsSync(dtsPath)).toBe(true);
        expect(readFileSync(dtsPath, "utf8")).toContain("KikuRoleVariants");

        const htmlFile = join(tmp, "Broken.html");
        writeFileSync(
          htmlFile,
          '<section class="bg-surface-card"><p class="text-ink-faint text-sm">Low</p></section>'
        );
        const sarifCheck = spawnSync(
          "node",
          [
            DIST_CLI,
            "check",
            htmlFile,
            "--design",
            join(FIXTURES, "DESIGN.md"),
            "--theme",
            join(FIXTURES, "theme.css"),
            "--contract",
            join(FIXTURES, "kiku.contract.ts"),
            "--manifest",
            join(tmp, "manifest.json"),
            "--format",
            "sarif",
          ],
          { cwd: ROOT, encoding: "utf8" }
        );
        expect(sarifCheck.status).toBe(1);
        const parsedSarif = JSON.parse(sarifCheck.stdout) as {
          version: string;
          runs: { results: unknown[] }[];
        };
        expect(parsedSarif.version).toBe("2.1.0");
        expect(parsedSarif.runs[0]!.results.length).toBeGreaterThan(0);

        const minOut = join(tmp, "kiku.min.css");
        const compileRes = spawnSync(
          "node",
          [
            DIST_CLI,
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
            "--minify",
            "--out",
            minOut,
          ],
          { cwd: ROOT, encoding: "utf8" }
        );
        expect(compileRes.status).toBe(0);
        expect(readFileSync(minOut, "utf8")).not.toContain("\n  ");
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    },
    15000
  );

  test("check drains more than 200 KB of JSON through a Node stdout pipe", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-node-large-json-"));
    try {
      const file = join(tmp, "many.html");
      writeFileSync(file, '<div class="z-50"></div>\n'.repeat(2000));
      const child = spawn("node", [DIST_CLI, "check", file, "--strict-policy", "--manifest", join(tmp, "m.json")], {
        cwd: tmp,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const [stdout, stderr, status] = await Promise.all([
        text(child.stdout),
        text(child.stderr),
        new Promise<number | null>((resolve, reject) => {
          child.once("error", reject);
          child.once("close", resolve);
        }),
      ]);
      expect(status).toBe(1);
      expect(stderr).toBe("");
      expect(Buffer.byteLength(stdout)).toBeGreaterThan(200 * 1024);
      const report = JSON.parse(stdout);
      expect(report.filesScanned).toBe(1);
      expect(report.diagnostics).toHaveLength(2000);
      expect(report.diagnostics.at(-1)).toMatchObject({ line: 2000, code: "RAW_ZINDEX_FORBIDDEN" });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 15000);

  test("check uses bug-only defaults and enables policy with --strict-policy or a loaded contract", () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-node-policy-"));
    try {
      writeFileSync(join(tmp, "fixture.html"), '<button class="z-50 flex grid">Test</button>');
      const run = (name: string, ...args: string[]) => spawnSync("node", [
        DIST_CLI, "check", "fixture.html", "--manifest", join(tmp, name + ".json"), ...args,
      ], { cwd: tmp, encoding: "utf8", timeout: 8000 });
      const codes = (result: ReturnType<typeof run>) => {
        expect(result.status).toBe(1);
        expect(result.stderr).toBe("");
        return new Set(JSON.parse(result.stdout).diagnostics.map((d: { code: string }) => d.code));
      };

      const bugOnly = codes(run("default"));
      expect(bugOnly.has("CONFLICTING_UTILITY")).toBe(true);
      expect(bugOnly.has("RAW_ZINDEX_FORBIDDEN")).toBe(false);
      expect(bugOnly.has("MISSING_INTERACTION_STATE")).toBe(false);
      expect(codes(run("strict", "--strict-policy"))).toEqual(new Set([...bugOnly, "RAW_ZINDEX_FORBIDDEN", "MISSING_INTERACTION_STATE"]));
      writeFileSync(join(tmp, "explicit.json"), "{}");
      expect(codes(run("explicit", "--contract", "explicit.json"))).toEqual(codes(run("strict-2", "--strict-policy")));
      writeFileSync(join(tmp, "kiku.contract.json"), "{}");
      expect(codes(run("discovered"))).toEqual(codes(run("strict-3", "--strict-policy")));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 15000);

  test("unsafe check and lift requests exit 2 before creating or rewriting any files", () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-unsafe-guard-"));
    try {
      const file = join(tmp, "App.tsx");
      const original = 'const z = 1; export const App = <button className="z-50 flex grid">Save</button>;';
      writeFileSync(file, original);
      const manifest = join(tmp, "manifest.json");
      const output = join(tmp, "report.html");
      const cases = [
        [["check", file, "--fix", "--strict-policy", "--manifest", manifest, "--report-html", output],
          "--fix is disabled in v0.1.0 to avoid unsafe TSX rewrites; run kiku check --format json and apply fixes explicitly"],
        [["lift", file], "The lift codemod is disabled in v0.1.0"],
        [["lift", file, "--write"], "The lift codemod is disabled in v0.1.0"],
      ] as const;
      for (const [args, message] of cases) {
        const result = spawnSync("node", [DIST_CLI, ...args], { cwd: tmp, encoding: "utf8", timeout: 8000 });
        expect(result.status).toBe(2);
        expect(result.stderr).toContain(message);
        expect(result.stdout).toBe("");
        expect(readFileSync(file, "utf8")).toBe(original);
        expect(existsSync(manifest)).toBe(false);
        expect(existsSync(output)).toBe(false);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 15000);

  test(
    "core dist entrypoints work in Node.js even when playwright-core is NOT installed",
    () => {
      const tmp = mkdtempSync(join(tmpdir(), "kiku-no-pw-"));
      try {
        const nm = join(tmp, "node_modules");
        mkdirSync(nm, { recursive: true });
        const pkgDir = join(nm, ...packageJson.name.split("/"));
        mkdirSync(pkgDir, { recursive: true });
        cpSync(join(ROOT, "dist"), join(pkgDir, "dist"), { recursive: true });
        copyFileSync(join(ROOT, "package.json"), join(pkgDir, "package.json"));
        symlinkSync(join(ROOT, "node_modules", "typescript"), join(nm, "typescript"));

        expect(Object.keys(packageJson.exports)).toHaveLength(5);
        expect(Object.keys(packageJson.exports).sort()).toEqual([".", "./oracle", "./package.json", "./ui", "./vite"]);
        expect(packageJson.exports["./oracle"]).toEqual({ types: "./dist/oracle.d.ts", default: "./dist/oracle.js" });
        const specifiers = Object.keys(packageJson.exports)
          .filter((subpath) => subpath !== "./package.json")
          .map((subpath) => packageJson.name + subpath.slice(1));
        const script = [
          'import assert from "node:assert/strict";',
          `const specifiers = ${JSON.stringify(specifiers)};`,
          'const [root] = await Promise.all(specifiers.map((specifier) => import(specifier)));',
          'for (const removed of ["primitives", "elements", "theme", "esbuild", "postcss", "next"]) { await assert.rejects(import("@sakimyto/kiku/" + removed), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" }); }',
          'assert.deepEqual(Object.keys(root).sort(), ["CONTRACT_PRESETS", "INVARIANT_TO_VIOLATIONS", "KIKU_PACKAGE_NAME", "KIKU_PRESETS", "KIKU_VERSION", "VIOLATION_TO_INVARIANT", "auditContractMatrix", "compileSourceFiles", "computeOfpReproHash", "createOfpCapsule", "createOfpPackageCapsule", "createStaticCheckSession", "defineContract", "emitContractCss", "evaluateAgentHook", "formatCompactContract", "formatMultiRoutePretty", "formatMultiRouteSarif", "formatOraclePretty", "formatOracleSarif", "formatStaticPretty", "formatStaticSarif", "generateAuditReportHtml", "generateCompactContext", "generateContractDts", "generateContractJsonSchema", "generateContractTypes", "handleMcpRequest", "initProject", "parseContractBoundary", "parseOfpCapsule", "runDoctor", "runStaticCheck", "scaffoldProject", "serializeOfpCapsule", "startMcpStdioServer", "transformSource", "validateLoopbackHarnessUrl", "validateOfpRecipe", "writeHarnessFiles"]);',
          'assert.equal(root.validateLoopbackHarnessUrl("http://localhost:3000"), "http://localhost:3000");',
          'assert.throws(() => root.validateLoopbackHarnessUrl("https://example.com"));',
          'assert.deepEqual((await root.evaluateAgentHook({ client: "claude", event: "stop", payload: { stop_hook_active: true } })).output, {});',
          'const capsule = root.createOfpCapsule("menu-tab");',
          'assert.deepEqual(root.parseOfpCapsule(root.serializeOfpCapsule(capsule)), capsule);',
          'assert.match(root.computeOfpReproHash(capsule), /^sha256:[0-9a-f]{64}$/);',
          'const packageCapsule = root.createOfpPackageCapsule({ registry: "npm", name: "@headlessui/react", version: "2.2.9", component: "menu" }, capsule.capsule);',
          'assert.equal(packageCapsule.kind, "package");',
          'assert.deepEqual(root.parseOfpCapsule(root.serializeOfpCapsule(packageCapsule)), packageCapsule);',
          'assert.throws(() => root.createOfpPackageCapsule({ registry: "npm", name: "@headlessui/react", version: "latest", component: "menu" }, capsule.capsule), /not_allowlisted/);',
          'import { parseContractBoundary, emitContractCss, generateAuditReportHtml, compileSourceFiles } from "@sakimyto/kiku";',
          'import { generateAccessiblePalette } from "./node_modules/@sakimyto/kiku/dist/palette.js";',
          'import { sortKikuClasses } from "./node_modules/@sakimyto/kiku/dist/format-classes.js";',
          'import { exportFigmaVariablesJson } from "./node_modules/@sakimyto/kiku/dist/exporters.js";',
          'import { parseFigmaVariablesJson } from "./node_modules/@sakimyto/kiku/dist/exporters.js";',
          'import { importDesignTokens, parseTailwindV3Config } from "./node_modules/@sakimyto/kiku/dist/importer.js";',
          'import { generateStandaloneBundle } from "./node_modules/@sakimyto/kiku/dist/bundle.js";',
          'import { kiku as kikuUi } from "@sakimyto/kiku/ui";',
          'import { buttonAttrs, comboboxAttrs, alertDialogAttrs } from "./node_modules/@sakimyto/kiku/dist/primitives.js";',
          'import { defineKikuElements, KIKU_ELEMENT_TAGS } from "./node_modules/@sakimyto/kiku/dist/elements.js";',
          'import { createThemeController, getThemeInitScript } from "./node_modules/@sakimyto/kiku/dist/theme.js";',
          'import { kikuVitePlugin } from "@sakimyto/kiku/vite";',
          'import { kikuEsbuildPlugin } from "./node_modules/@sakimyto/kiku/dist/esbuild-plugin.js";',
          'import { KikuOracleEngine } from "@sakimyto/kiku/oracle";',
          `const contract = await parseContractBoundary({ designMdPath: ${JSON.stringify(join(FIXTURES, "DESIGN.md"))}, themeCssPath: ${JSON.stringify(join(FIXTURES, "theme.css"))} });`,
          'const check = root.createStaticCheckSession();',
          'const input = { contract, files: ["app.tsx"], inMemoryFiles: new Map([["app.tsx", "export const App = () => <button>OK</button>"]]) };',
          'assert.equal(check(input).manifest.interactiveTargets.length, 1);',
          'input.inMemoryFiles.set("app.tsx", "export const App = () => <span>OK</span>");',
          'assert.equal(check(input).manifest.interactiveTargets.length, 0);',
          'assert.deepEqual(compileSourceFiles([], contract).usedUtilities, []);',
          'const css = emitContractCss(contract, { backend: "kiku-native", minify: true, emitTypedProperties: true });',
          'const shaken = emitContractCss(contract, { backend: "kiku-native", minify: true, treeShake: true, usedUtilities: ["k-button", "flex"], usedElements: [] });',
          'const bundle = generateStandaloneBundle({ contract });',
          'const tw3 = parseTailwindV3Config("export default { darkMode: \\"class\\", theme: { extend: { colors: { background: \\"#ffffff\\", foreground: \\"#09090b\\" } } } };");',
          'const figmaObj = exportFigmaVariablesJson(contract);',
          'const parsedFigma = parseFigmaVariablesJson(figmaObj);',
          'const importedFigma = await importDesignTokens({ content: JSON.stringify(figmaObj) });',
          'const reportHtml = generateAuditReportHtml({ contract });',
          'const pal = generateAccessiblePalette({ brand: "#2563eb" });',
          'const sortedCls = sortKikuClasses("hover:opacity-90 text-sm bg-surface-card flex k-button");',
          'const cls = kikuUi("button", { variant: "primary" }, "w-full");',
          'const btn = buttonAttrs({ variant: "primary" });',
          'const cb = comboboxAttrs({ id: "cb" });',
          'const ad = alertDialogAttrs({ id: "ad" });',
          'const elReg = defineKikuElements();',
          'const themeCtrl = createThemeController({ defaultTheme: "dark" });',
          'const themeResolved = themeCtrl.getResolvedTheme();',
          'const initSnippet = getThemeInitScript({ strategy: "data-theme" });',
          'themeCtrl.destroy();',
          'const plugin = kikuVitePlugin();',
          'const esbuildPlugin = kikuEsbuildPlugin();',
          'let oracleErr = "";',
          'const eng = new KikuOracleEngine();',
          'try { await eng.ensureBrowser(); } catch (e) { oracleErr = e.message; } finally { await eng.close(); }',
          'console.log(JSON.stringify({ bytes: css.bytes, hasAtProp: css.css.includes("@property --kiku-surface-canvas"), bundleFiles: bundle.files.length, tw3Canvas: tw3.surfaces.canvas?.light, cbRole: cb.input.role, adRole: ad.panel.role, shakenBytes: shaken.bytes, shakenGzip: shaken.gzipBytes, shakenFlag: shaken.treeShaken, hasDrawerInShaken: shaken.css.includes(".k-drawer-panel"), figmaThemes: parsedFigma.themes.length, importedFormat: importedFigma.detectedFormat, hasHtmlTag: reportHtml.html.includes("<html"), palOk: pal.contrastChecks.every((c) => c.passed), sortedCls, cls, hasType: btn.type, elTagCount: KIKU_ELEMENT_TAGS.length, elRegistered: elReg.registered.length, themeResolved, hasColorScheme: initSnippet.includes("colorScheme"), pluginName: plugin.name, esbuildPluginName: esbuildPlugin.name, oracleErr }));',
        ].join("\n");

        const run = spawnSync("node", ["--input-type=module", "-e", script], {
          cwd: tmp,
          encoding: "utf8",
        });
        expect(run.status, run.stderr).toBe(0);
        const out = JSON.parse(run.stdout) as {
          bytes: number;
          hasAtProp: boolean;
          bundleFiles: number;
          tw3Canvas: string;
          cbRole: string;
          adRole: string;
          shakenBytes: number;
          shakenGzip: number;
          shakenFlag: boolean;
          hasDrawerInShaken: boolean;
          figmaThemes: number;
          importedFormat: string;
          hasHtmlTag: boolean;
          palOk: boolean;
          sortedCls: string;
          cls: string;
          hasType: string;
          elTagCount: number;
          elRegistered: number;
          themeResolved: string;
          hasColorScheme: boolean;
          pluginName: string;
          esbuildPluginName: string;
          oracleErr: string;
        };
        expect(out.bytes).toBeGreaterThan(1000);
        expect(out.hasAtProp).toBe(true);
        expect(out.bundleFiles).toBe(6);
        expect(out.tw3Canvas).toBe("#ffffff");
        expect(out.cbRole).toBe("combobox");
        expect(out.adRole).toBe("alertdialog");
        expect(out.shakenFlag).toBe(true);
        expect(out.shakenBytes).toBeLessThan(out.bytes);
        expect(out.shakenGzip).toBeGreaterThan(0);
        expect(out.hasDrawerInShaken).toBe(false);
        expect(out.figmaThemes).toBeGreaterThanOrEqual(2);
        expect(out.importedFormat).toBe("figma-variables");
        expect(out.hasHtmlTag).toBe(true);
        expect(out.palOk).toBe(true);
        expect(out.sortedCls).toBe("k-button flex bg-surface-card text-sm hover:opacity-90");
        expect(out.cls).toContain("k-button--variant-primary");
        expect(out.hasType).toBe("button");
        expect(out.elTagCount).toBe(12);
        expect(out.elRegistered).toBe(0);
        expect(out.themeResolved).toBe("dark");
        expect(out.hasColorScheme).toBe(true);
        expect(out.pluginName).toBe("kiku");
        expect(out.esbuildPluginName).toBe("kiku");
        expect(out.oracleErr).toContain("playwright-core");
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    },
    15000
  );

  test("node dist/cli.js mcp stays alive over stdio, answers JSON-RPC requests, and exits cleanly on EOF", async () => {
    const child = spawn("node", [DIST_CLI, "mcp"], {
      cwd: ROOT,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const responses: Record<string, unknown>[] = [];
    let stdoutBuf = "";
    let stderrText = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderrText += chunk.toString("utf8");
    });

    const waitForResponses = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for MCP responses. stderr=${stderrText}`)), 8000);
      child.stdout.on("data", (chunk: Buffer) => {
        stdoutBuf += chunk.toString("utf8");
        let idx: number;
        while ((idx = stdoutBuf.indexOf("\n")) !== -1) {
          const line = stdoutBuf.slice(0, idx).trim();
          stdoutBuf = stdoutBuf.slice(idx + 1);
          if (!line) continue;
          responses.push(JSON.parse(line) as Record<string, unknown>);
          if (responses.length === 2) {
            clearTimeout(timer);
            resolve();
          }
        }
      });
      child.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on("exit", (code) => {
        if (responses.length < 2) {
          clearTimeout(timer);
          reject(new Error(`MCP server exited early with code ${code}; responses=${responses.length}; stderr=${stderrText}`));
        }
      });
    });

    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }) + "\n");
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");

    await waitForResponses;
    child.stdin.end();
    const exitCode = await new Promise<number | null>((resolve) => child.on("close", resolve));

    expect(exitCode).toBe(0);
    expect(responses.length).toBe(2);
    expect(responses[0]).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: { serverInfo: { name: "kiku-mcp", version: packageJson.version } },
    });
    expect(responses[1]).toMatchObject({ jsonrpc: "2.0", id: 2 });
    expect(Array.isArray((responses[1] as { result?: { tools?: unknown[] } }).result?.tools)).toBe(true);
  }, 15000);

  test("node dist/cli.js mcp flushes large (>64KB) piped output before exiting on stdin EOF", async () => {
    const child = spawn("node", [DIST_CLI, "mcp"], {
      cwd: ROOT,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const total = 500;
    const payload =
      Array.from({ length: total }, (_, i) => JSON.stringify({ jsonrpc: "2.0", id: i + 1, method: "tools/list" })).join(
        "\n"
      ) +
      "\nnull\n";

    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });

    child.stdin.end(payload);
    const exitCode = await new Promise<number | null>((resolve) => child.on("close", resolve));
    const lines = stdout.trim().split("\n").filter(Boolean);

    expect(exitCode).toBe(0);
    expect(lines.length).toBe(total + 1);
    expect(JSON.parse(lines[0]!)).toMatchObject({ id: 1 });
    expect(JSON.parse(lines[total - 1]!)).toMatchObject({ id: total });
    expect(JSON.parse(lines[total]!)).toMatchObject({ id: null, error: { code: -32600, message: "Invalid Request" } });
  }, 15000);

  test("kiku typegen module augmentation enforces registered roles and variants on kiku()", () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-typegen-augment-"));
    try {
      const pkgDir = join(tmp, "node_modules", "@sakimyto", "kiku");
      mkdirSync(pkgDir, { recursive: true });
      copyFileSync(join(ROOT, "package.json"), join(pkgDir, "package.json"));
      cpSync(join(ROOT, "dist"), join(pkgDir, "dist"), { recursive: true });

      const init = spawnSync("node", [DIST_CLI, "init", "--preset", "minimal"], { cwd: tmp, encoding: "utf8" });
      expect(init.status).toBe(0);
      const tg = spawnSync("node", [DIST_CLI, "typegen", "--out", join(tmp, ".kiku", "kiku.d.ts")], {
        cwd: tmp,
        encoding: "utf8",
      });
      expect(tg.status).toBe(0);

      writeFileSync(
        join(tmp, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            target: "ES2022",
            module: "NodeNext",
            moduleResolution: "NodeNext",
            strict: true,
            noEmit: true,
            skipLibCheck: true,
          },
          include: [".kiku/kiku.d.ts", "ok.ts"],
        })
      );
      writeFileSync(
        join(tmp, "ok.ts"),
        'import { kiku } from "@sakimyto/kiku/ui";\nexport const a = kiku("button", { variant: "primary", size: "md" });\nexport const b = kiku("card");\n'
      );
      const tscBin = createRequire(import.meta.url).resolve("typescript/bin/tsc");
      const okRes = spawnSync(process.execPath, [tscBin, "-p", join(tmp, "tsconfig.json")], { cwd: tmp, encoding: "utf8" });
      if (okRes.error) throw okRes.error;
      expect(okRes.status).toBe(0);

      writeFileSync(
        join(tmp, "bad.ts"),
        [
          'import { kiku } from "@sakimyto/kiku/ui";',
          'export const badRole = kiku("not-a-role");',
          'export const badVariant = kiku("button", { variant: "nope" });',
          'export const badCardVariant = kiku("card", { bogus: "x" });',
        ].join("\n") + "\n"
      );
      writeFileSync(
        join(tmp, "tsconfig.bad.json"),
        JSON.stringify({
          extends: "./tsconfig.json",
          include: [".kiku/kiku.d.ts", "bad.ts"],
        })
      );
      const badRes = spawnSync(process.execPath, [tscBin, "-p", join(tmp, "tsconfig.bad.json")], { cwd: tmp, encoding: "utf8" });
      if (badRes.error) throw badRes.error;
      expect(badRes.status).not.toBe(0);
      expect(badRes.stdout).toContain("bad.ts(2,");
      expect(badRes.stdout).toContain("bad.ts(3,");
      expect(badRes.stdout).toContain("bad.ts(4,");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 20000);
});
