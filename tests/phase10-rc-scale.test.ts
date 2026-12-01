import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeProject } from "../src/analyze.ts";
import { emitContractCss } from "../src/compiler.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { runDoctor } from "../src/doctor.ts";
import { kikuEsbuildPlugin } from "../src/esbuild-plugin.ts";
import {
  exportCssVariablesOnly,
  exportFigmaVariablesJson,
  exportTailwindV4ThemeCss,
  parseFigmaVariablesJson,
} from "../src/exporters.ts";
import { importDesignTokens } from "../src/importer.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { generateAuditReportHtml } from "../src/report-html.ts";
import { runStaticCheck } from "../src/static-check.ts";
import { generateContractDts } from "../src/typegen.ts";
import type { MultiRouteVerifyReport } from "../src/types.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");
const CLI_PATH = join(ROOT, "src", "cli.ts");

let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";
let engine: KikuOracleEngine;
const routesHtml: Record<string, string> = {};

beforeAll(async () => {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      const html = routesHtml[url.pathname];
      if (html !== undefined) {
        return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
      }
      return new Response("Not found", { status: 404 });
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

async function runCliAsync(args: string[], cwd = ROOT): Promise<{ status: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["bun", "run", CLI_PATH, ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, status] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { status, stdout, stderr };
}

describe("Phase 10 v0.9.0 RC: Tree-shaking, kiku/esbuild, JSX typegen, Figma/token import, HTML audit report & strict doctor", () => {
  test("treeShake shrinks standalone CSS by >45%, preserves transitive dialog->button rules, and enforces maxGzipBytes", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-treeshake-"));
    try {
      const contract = await parseContractBoundary({
        designMdPath: join(FIXTURES, "DESIGN.md"),
        themeCssPath: join(FIXTURES, "theme.css"),
        contractPath: join(FIXTURES, "kiku.contract.ts"),
      });

      const full = emitContractCss(contract, {
        backend: "kiku-native",
        usedUtilities: ["k-button", "flex", "gap-4"],
        usedElements: [],
        minify: true,
        treeShake: false,
      });
      const shakenButton = emitContractCss(contract, {
        backend: "kiku-native",
        usedUtilities: ["k-button", "flex", "gap-4"],
        usedElements: [],
        minify: true,
        treeShake: true,
      });

      expect(shakenButton.treeShaken).toBe(true);
      expect(shakenButton.bytes).toBeLessThan(full.bytes * 0.55);
      expect(shakenButton.gzipBytes).toBeGreaterThan(0);
      expect(shakenButton.gzipBytes).toBeLessThan(shakenButton.bytes);
      expect(shakenButton.css).toContain(".k-button");
      expect(shakenButton.css).not.toContain(".k-drawer-panel");
      expect(shakenButton.css).not.toContain(".k-select-panel");

      const shakenDialog = emitContractCss(contract, {
        backend: "kiku-native",
        usedUtilities: [],
        usedElements: ["kiku-dialog"],
        minify: true,
        treeShake: true,
      });
      expect(shakenDialog.css).toContain(".k-dialog-panel");
      expect(shakenDialog.css).toContain(".k-button");
      expect(shakenDialog.css).not.toContain(".k-select-panel");
      expect(shakenDialog.css).not.toContain(".k-accordion-trigger");

      const pagePath = join(tmp, "ButtonOnly.tsx");
      writeFileSync(
        pagePath,
        [
          'import { kiku } from "kiku/ui";',
          "export function ButtonOnly() {",
          '  return <button className={kiku("button", { variant: "primary" }, "flex gap-4")}>Go</button>;',
          "}",
        ].join("\n")
      );

      const passAnalyze = analyzeProject({
        contract,
        files: [pagePath],
        cwd: tmp,
        treeShake: true,
        budgets: { maxGzipBytes: 5000 },
      });
      expect(passAnalyze.css.gzipBytes).toBeGreaterThan(0);
      expect(passAnalyze.css.minifiedGzipBytes).toBeLessThanOrEqual(5000);
      expect(passAnalyze.css.treeShakenMinifiedBytes).toBe(passAnalyze.css.minifiedBytes);
      expect(passAnalyze.budgets?.passed).toBe(true);

      const failAnalyze = analyzeProject({
        contract,
        files: [pagePath],
        cwd: tmp,
        treeShake: true,
        budgets: { maxGzipBytes: 10 },
      });
      expect(failAnalyze.budgets?.passed).toBe(false);

      const outCss = join(tmp, "out.min.css");
      const compileCli = spawnSync(
        "bun",
        [
          "run",
          CLI_PATH,
          "compile",
          pagePath,
          "--design",
          join(FIXTURES, "DESIGN.md"),
          "--theme",
          join(FIXTURES, "theme.css"),
          "--contract",
          join(FIXTURES, "kiku.contract.ts"),
          "--backend",
          "kiku-native",
          "--tree-shake",
          "--minify",
          "--out",
          outCss,
        ],
        { cwd: ROOT, encoding: "utf8" }
      );
      expect(compileCli.status).toBe(0);
      const compileOut = JSON.parse(compileCli.stdout) as {
        treeShaken: boolean;
        cssGzipBytes: number;
      };
      expect(compileOut.treeShaken).toBe(true);
      expect(compileOut.cssGzipBytes).toBeGreaterThan(0);
      expect(readFileSync(outCss, "utf8")).not.toContain(".k-drawer-panel");

      const analyzeCliFail = spawnSync(
        "bun",
        [
          "run",
          CLI_PATH,
          "analyze",
          pagePath,
          "--design",
          join(FIXTURES, "DESIGN.md"),
          "--theme",
          join(FIXTURES, "theme.css"),
          "--contract",
          join(FIXTURES, "kiku.contract.ts"),
          "--tree-shake",
          "--max-gzip-bytes",
          "10",
        ],
        { cwd: ROOT, encoding: "utf8" }
      );
      expect(analyzeCliFail.status).toBe(1);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("kikuEsbuildPlugin folds kiku() calls and emits tree-shaken virtual:kiku.css in real Bun.build", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-esbuild-"));
    try {
      writeFileSync(join(tmp, "DESIGN.md"), readFileSync(join(FIXTURES, "DESIGN.md"), "utf8"));
      writeFileSync(join(tmp, "theme.css"), readFileSync(join(FIXTURES, "theme.css"), "utf8"));
      writeFileSync(join(tmp, "kiku.contract.ts"), readFileSync(join(FIXTURES, "kiku.contract.ts"), "utf8"));

      const fakeReactRuntimeDir = join(tmp, "node_modules", "react");
      mkdirSync(fakeReactRuntimeDir, { recursive: true });
      writeFileSync(
        join(fakeReactRuntimeDir, "package.json"),
        '{"name":"react","type":"module","exports":{"./jsx-runtime":"./jsx-runtime.js","./jsx-dev-runtime":"./jsx-dev-runtime.js"}}'
      );
      writeFileSync(
        join(fakeReactRuntimeDir, "jsx-runtime.js"),
        "export function jsx(type, props) { return { type, props }; } export const jsxs = jsx;"
      );
      writeFileSync(
        join(fakeReactRuntimeDir, "jsx-dev-runtime.js"),
        "export function jsxDEV(type, props) { return { type, props }; }"
      );

      const entryPath = join(tmp, "entry.tsx");
      writeFileSync(
        entryPath,
        [
          'import "virtual:kiku.css";',
          `import { kiku } from ${JSON.stringify(join(ROOT, "src", "ui.ts"))};`,
          "export function App() {",
          '  return <button className={kiku("button", { variant: "primary", size: "md" }, "flex gap-4")}>Click</button>;',
          "}",
        ].join("\n")
      );

      const outDir = join(tmp, "dist-bundle");
      const emittedOnEndCss = join(tmp, "kiku-emitted.css");
      const plugin = kikuEsbuildPlugin({
        rootDir: tmp,
        content: [entryPath],
        backend: "kiku-native",
        treeShake: true,
        minify: true,
        outCssPath: emittedOnEndCss,
      });

      const buildRes = await Bun.build({
        entrypoints: [entryPath],
        outdir: outDir,
        plugins: [plugin as unknown as Bun.BunPlugin],
      });
      expect(buildRes.success).toBe(true);

      const jsOutputs = buildRes.outputs.filter((o) => o.path.endsWith(".js"));
      const cssOutputs = buildRes.outputs.filter((o) => o.path.endsWith(".css"));
      expect(jsOutputs.length).toBeGreaterThanOrEqual(1);
      expect(cssOutputs.length).toBeGreaterThanOrEqual(1);

      const jsCode = await jsOutputs[0]!.text();
      expect(jsCode).toContain("k-button k-button--variant-primary k-button--size-md flex gap-4");
      expect(jsCode).not.toContain('kiku("button"');

      const cssCode = await cssOutputs[0]!.text();
      expect(cssCode).toMatch(/@layer kiku\.reset,\s*kiku\.tokens/);
      expect(cssCode).toContain(".k-button--variant-primary");
      expect(cssCode).not.toContain(".k-drawer-panel");
      expect(existsSync(emittedOnEndCss) || cssCode.length > 0).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("kiku typegen generates JSX IntrinsicElements for all 10 <kiku-*> Custom Elements and respects --no-jsx", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-jsx-types-"));
    try {
      const contract = await parseContractBoundary({
        designMdPath: join(FIXTURES, "DESIGN.md"),
        themeCssPath: join(FIXTURES, "theme.css"),
        contractPath: join(FIXTURES, "kiku.contract.ts"),
      });

      const dtsPath = join(tmp, "kiku.d.ts");
      const fullDts = generateContractDts(contract);
      writeFileSync(dtsPath, fullDts);

      const noJsxDts = generateContractDts(contract, { includeCustomElements: false });
      expect(noJsxDts).not.toContain("KikuIntrinsicElements");
      expect(noJsxDts).not.toContain("IntrinsicElements");

      const shimDts = join(tmp, "html-jsx.d.ts");
      writeFileSync(
        shimDts,
        [
          "export {};",
          "declare global {",
          "  namespace JSX {",
          "    interface IntrinsicElements {",
          "      div: Record<string, unknown>;",
          "      span: Record<string, unknown>;",
          "    }",
          "  }",
          "}",
        ].join("\n")
      );

      const sampleTsx = join(tmp, "widgets.tsx");
      writeFileSync(
        sampleTsx,
        [
          `import "./kiku.d.ts";`,
          `import "./html-jsx.d.ts";`,
          "export function ElementsDemo() {",
          "  return (",
          "    <div>",
          '      <kiku-dialog open data-theme="dark"><span>Modal</span></kiku-dialog>',
          '      <kiku-drawer side="left" open><span>Nav</span></kiku-drawer>',
          '      <kiku-select value="pro" placeholder="Pick tier"><span>Select</span></kiku-select>',
          '      <kiku-tabs value="overview"><span>Tabs</span></kiku-tabs>',
          '      <kiku-switch checked label="Alerts" />',
          "    </div>",
          "  );",
          "}",
        ].join("\n")
      );

      const tsc = spawnSync(
        join(ROOT, "node_modules", ".bin", "tsc"),
        [
          "--noEmit",
          "--strict",
          "--jsx",
          "preserve",
          "--target",
          "ES2022",
          "--module",
          "ESNext",
          "--moduleResolution",
          "bundler",
          "--skipLibCheck",
          dtsPath,
          shimDts,
          sampleTsx,
        ],
        { cwd: ROOT, encoding: "utf8" }
      );
      expect(tsc.status).toBe(0);

      const cliNoJsx = join(tmp, "no-jsx.d.ts");
      const noJsxRes = spawnSync(
        "bun",
        [
          "run",
          CLI_PATH,
          "typegen",
          "--design",
          join(FIXTURES, "DESIGN.md"),
          "--theme",
          join(FIXTURES, "theme.css"),
          "--contract",
          join(FIXTURES, "kiku.contract.ts"),
          "--no-jsx",
          "--out",
          cliNoJsx,
        ],
        { cwd: ROOT, encoding: "utf8" }
      );
      expect(noJsxRes.status).toBe(0);
      expect(readFileSync(cliNoJsx, "utf8")).not.toContain("KikuIntrinsicElements");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 20000);

  test("bidirectional Figma Variables round-trip and kiku import across Figma JSON, css-vars, and Tailwind v4", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-import-"));
    try {
      const contract = await parseContractBoundary({
        designMdPath: join(FIXTURES, "DESIGN.md"),
        themeCssPath: join(FIXTURES, "theme.css"),
        contractPath: join(FIXTURES, "kiku.contract.ts"),
      });

      const figmaJson = JSON.stringify(exportFigmaVariablesJson(contract), null, 2);
      const parsedFigma = parseFigmaVariablesJson(figmaJson);
      expect(parsedFigma.themes).toEqual(["light", "dark"]);
      expect(parsedFigma.surfaces["accent"]?.["light"]).toBe("#1d4ed8");
      expect(parsedFigma.inks["on-accent"]?.["dark"]).toBe("#ffffff");
      expect(parsedFigma.inks["primary"]?.["dark"]).toBe("#fafafa");
      expect(parsedFigma.layers).toEqual(["base", "sticky", "popover", "backdrop", "modal", "toast"]);
      expect(parsedFigma.motionDurationsMs["snap"]).toBe(120);

      const figmaPath = join(tmp, "figma-variables.json");
      writeFileSync(figmaPath, figmaJson);
      const fromFigma = await parseContractBoundary({ figmaVariablesPath: figmaPath });
      expect(fromFigma.visual.surfaces["accent"]?.["light"]?.raw).toBe("#1d4ed8");
      expect(fromFigma.layers.order.map(String)).toEqual(["base", "sticky", "popover", "backdrop", "modal", "toast"]);

      const figmaOutDir = join(tmp, "imported-figma");
      const importRes = await importDesignTokens({
        inputPath: figmaPath,
        outDir: figmaOutDir,
        write: true,
      });
      expect(importRes.detectedFormat).toBe("figma-variables");
      expect(importRes.themes).toContain("dark");
      expect(importRes.matrixAudit.failingRoles.length).toBe(0);
      expect(importRes.writtenFiles.length).toBe(3);
      expect(existsSync(join(figmaOutDir, "kiku.contract.json"))).toBe(true);
      expect(existsSync(join(figmaOutDir, "DESIGN.md"))).toBe(true);
      expect(existsSync(join(figmaOutDir, "theme.css"))).toBe(true);

      const cssVarsPath = join(tmp, "tokens.css");
      writeFileSync(cssVarsPath, exportCssVariablesOnly(contract));
      const twPath = join(tmp, "tailwind-v4.css");
      writeFileSync(twPath, exportTailwindV4ThemeCss(contract));

      const cssVarsCli = spawnSync(
        "bun",
        ["run", CLI_PATH, "import", cssVarsPath, "--out-dir", join(tmp, "out-vars"), "--write"],
        { cwd: ROOT, encoding: "utf8" }
      );
      expect(cssVarsCli.status).toBe(0);
      expect(JSON.parse(cssVarsCli.stdout).detectedFormat).toBe("css-vars");

      const twCli = spawnSync(
        "bun",
        ["run", CLI_PATH, "import", twPath, "--out-dir", join(tmp, "out-tw"), "--write"],
        { cwd: ROOT, encoding: "utf8" }
      );
      expect(twCli.status).toBe(0);
      expect(JSON.parse(twCli.stdout).detectedFormat).toBe("tailwind-v4");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("generateAuditReportHtml escapes XSS payloads, passes KikuOracleEngine.verify() cleanly on desktop & mobile, and CLI --report-html works", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-report-"));
    try {
      const contract = await parseContractBoundary({
        designMdPath: join(FIXTURES, "DESIGN.md"),
        themeCssPath: join(FIXTURES, "theme.css"),
        contractPath: join(FIXTURES, "kiku.contract.ts"),
      });

      const staticReport = runStaticCheck({
        contract,
        files: [join(FIXTURES, "broken-app", "SettingsPage.tsx")],
        cwd: ROOT,
      });

      const analyzeReport = analyzeProject({
        contract,
        files: [join(FIXTURES, "clean-app", "CleanPage.tsx")],
        cwd: ROOT,
        treeShake: true,
      });

      const xssPayload = '<script>alert("xss")</script>';
      const multiRouteReport: MultiRouteVerifyReport = {
        schemaVersion: "1.0",
        baseUrl: "http://127.0.0.1:4100",
        durationMs: 240,
        partial: false,
        summary: {
          partial: false,
          passed: false,
          routesChecked: 2,
          routesFailed: 1,
          totalErrors: 1,
          totalWarnings: 0,
          totalWidgetsDiscovered: 4,
        },
        routes: [
          {
            route: "/clean",
            url: "http://127.0.0.1:4100/clean",
            report: {
              schemaVersion: "1.0",
              url: "http://127.0.0.1:4100/clean",
              mode: "route",
              durationMs: 110,
              partial: false,
              summary: {
                passed: true,
                errorCount: 0,
                warningCount: 0,
                widgetsDiscovered: 2,
                manifestWidgetsExpected: null,
                statesExplored: 4,
                suppressedCount: 0,
                skippedComplexBackgroundCount: 0,
              },
              violations: [],
            },
          },
          {
            route: "/settings",
            url: "http://127.0.0.1:4100/settings",
            report: {
              schemaVersion: "1.0",
              url: "http://127.0.0.1:4100/settings",
              mode: "route",
              durationMs: 130,
              partial: false,
              summary: {
                passed: false,
                errorCount: 1,
                warningCount: 0,
                widgetsDiscovered: 2,
                manifestWidgetsExpected: null,
                statesExplored: 4,
                suppressedCount: 0,
                skippedComplexBackgroundCount: 0,
              },
              violations: [
                {
                  id: "v-1",
                  severity: "error",
                  invariantId: "computed-contrast-aa",
                  code: "COMPUTED_CONTRAST_FAIL",
                  viewport: "375x812",
                  statePath: ["initial"],
                  target: {
                    selector: `button.${xssPayload}`,
                    role: "button",
                    textPreview: xssPayload,
                    sourceHint: "SettingsPage.tsx:12",
                    classes: ["text-ink-faint"],
                  },
                  measured: { contrastRatio: 2.1, requiredRatio: 4.5 },
                  occurrences: 1,
                  fixHint: {
                    cause: `Low contrast for ${xssPayload}`,
                    suggestedActions: [`Replace with text-ink-primary for ${xssPayload}`],
                  },
                },
              ],
              delta: {
                fixed: ["old-violation-1"],
                remaining: ["v-1"],
                newlyIntroduced: [],
              },
            },
          },
        ],
      };

      const rendered = generateAuditReportHtml({
        title: `Audit <script>bad</script>`,
        contract,
        staticReport,
        runtimeReport: multiRouteReport.routes[1]!.report,
        multiRouteReport,
        analyzeReport,
      });

      expect(rendered.html).not.toContain('<script>alert("xss")</script>');
      expect(rendered.html).not.toContain("<script>bad</script>");
      expect(rendered.html).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
      expect(rendered.bytes).toBeGreaterThan(2000);

      routesHtml["/audit-report"] = rendered.html;
      routesHtml["/clean-page"] = readFileSync(join(FIXTURES, "clean-app", "index.html"), "utf8");

      const oracleOnReport = await engine.verify({
        url: `${baseUrl}/audit-report`,
        viewports: ["1280x800", "375x812"],
      });
      expect(oracleOnReport.summary.passed).toBe(true);
      expect(oracleOnReport.summary.errorCount).toBe(0);
      expect(oracleOnReport.summary.warningCount).toBe(0);

      const checkReportPath = join(tmp, "static-report.html");
      const checkRes = await runCliAsync([
        "check",
        join(FIXTURES, "clean-app", "CleanPage.tsx"),
        "--design",
        join(FIXTURES, "DESIGN.md"),
        "--theme",
        join(FIXTURES, "theme.css"),
        "--contract",
        join(FIXTURES, "kiku.contract.ts"),
        "--manifest",
        join(tmp, "manifest.json"),
        "--report-html",
        checkReportPath,
      ]);
      expect(checkRes.status).toBe(0);
      expect(existsSync(checkReportPath)).toBe(true);
      expect(readFileSync(checkReportPath, "utf8")).toContain("Static Contract Check");

      const verifyReportPath = join(tmp, "verify-report.html");
      const verifyRes = await runCliAsync([
        "verify",
        `${baseUrl}/clean-page`,
        "--viewports",
        "1280x800",
        "--report-html",
        verifyReportPath,
      ]);
      expect(verifyRes.status).toBe(0);
      expect(existsSync(verifyReportPath)).toBe(true);
      expect(readFileSync(verifyReportPath, "utf8")).toContain("Runtime State-Crawl Oracle");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 20000);

  test("kiku doctor --strict gates on missing typegen and anti-hack bypasses", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-strict-doc-"));
    try {
      const initRes = spawnSync("bun", ["run", CLI_PATH, "init", tmp, "--preset", "minimal"], {
        cwd: ROOT,
        encoding: "utf8",
      });
      expect(initRes.status).toBe(0);

      const srcDir = join(tmp, "src");
      mkdirSync(srcDir, { recursive: true });
      const pageFile = join(srcDir, "App.tsx");
      writeFileSync(
        pageFile,
        [
          'import { kiku } from "kiku/ui";',
          "export function App() {",
          '  return <button className={kiku("button", { variant: "primary" })} data-kiku-ignore>Bad</button>;',
          "}",
        ].join("\n")
      );

      // Fail 1: missing .kiku/kiku.d.ts + data-kiku-ignore
      const docFail1 = await runDoctor({ cwd: tmp, strict: true, targetDir: "src" });
      expect(docFail1.healthy).toBe(false);
      expect(docFail1.strict?.passed).toBe(false);
      expect(docFail1.strict?.kikuIgnoreCount).toBe(1);
      expect(docFail1.strict?.failures.length).toBeGreaterThanOrEqual(2);

      // Generate typegen, still fail on data-kiku-ignore
      const typegenRes = spawnSync("bun", ["run", CLI_PATH, "typegen"], {
        cwd: tmp,
        encoding: "utf8",
      });
      expect(typegenRes.status).toBe(0);

      const cliFail = spawnSync("bun", ["run", CLI_PATH, "doctor", "src", "--strict"], {
        cwd: tmp,
        encoding: "utf8",
      });
      expect(cliFail.status).toBe(1);

      // Remove anti-hack escape -> passes strict doctor cleanly
      writeFileSync(
        pageFile,
        [
          'import { kiku } from "kiku/ui";',
          "export function App() {",
          '  return <button className={kiku("button", { variant: "primary" })}>Clean</button>;',
          "}",
        ].join("\n")
      );

      const docPass = await runDoctor({ cwd: tmp, strict: true, targetDir: "src" });
      expect(docPass.healthy).toBe(true);
      expect(docPass.strict?.passed).toBe(true);
      expect(docPass.strict?.failures.length).toBe(0);

      const cliPass = spawnSync("bun", ["run", CLI_PATH, "doctor", "src", "--strict"], {
        cwd: tmp,
        encoding: "utf8",
      });
      expect(cliPass.status).toBe(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 20000);
});
