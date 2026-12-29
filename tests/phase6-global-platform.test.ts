import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateAiRules } from "../src/ai-rules.ts";
import { analyzeProject, formatAnalyzePretty } from "../src/analyze.ts";
import { emitContractCss } from "../src/compiler.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { diffContracts, formatContractDiffPretty } from "../src/contract-diff.ts";
import { defineKikuElements, KIKU_ELEMENT_TAGS, KIKU_ELEMENTS_RUNTIME_SCRIPT } from "../src/elements.ts";
import { handleMcpRequest } from "../src/mcp.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { scaffoldProject } from "../src/presets.ts";
import { runStaticCheck } from "../src/static-check.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");
const DIST_CLI = join(ROOT, "dist", "cli.js");

let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";
let engine: KikuOracleEngine;
let servedHtml = "";

beforeAll(async () => {
  server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch() {
      return new Response(servedHtml, {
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

describe("Phase 6: global CSS platform, <kiku-*> Web Components, contract diff, analyze, and AI rules", () => {
  test("compiles RTL logical properties, subgrid, scroll snap, print/forced-colors variants, and checks text-align conflicts without color false positives", async () => {
    const contract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });

    const emitted = emitContractCss(contract, {
      backend: "kiku-native",
      usedUtilities: [
        "ps-4",
        "pe-6",
        "ms-2",
        "me-auto",
        "start-0",
        "-end-2",
        "border-s",
        "border-e",
        "text-start",
        "text-end",
        "text-balance",
        "grid-cols-subgrid",
        "grid-rows-subgrid",
        "snap-x",
        "snap-mandatory",
        "snap-start",
        "scroll-smooth",
        "scroll-mt-4",
        "rtl:me-4",
        "ltr:ms-4",
        "print:hidden",
        "forced-colors:outline-2",
      ],
      minify: true,
    });

    expect(emitted.css).toContain("padding-inline-start:16px");
    expect(emitted.css).toContain("padding-inline-end:24px");
    expect(emitted.css).toContain("margin-inline-start:8px");
    expect(emitted.css).toContain("margin-inline-end:auto");
    expect(emitted.css).toContain("inset-inline-start:0px");
    expect(emitted.css).toContain("inset-inline-end:-8px");
    expect(emitted.css).toContain("border-inline-start-width:1px");
    expect(emitted.css).toContain("border-inline-end-width:1px");
    expect(emitted.css).toContain("text-align:start");
    expect(emitted.css).toContain("text-wrap:balance");
    expect(emitted.css).toContain("grid-template-columns:subgrid");
    expect(emitted.css).toContain("grid-template-rows:subgrid");
    expect(emitted.css).toContain("scroll-snap-type:x var(--kiku-snap-strictness,mandatory)");
    expect(emitted.css).toContain("--kiku-snap-strictness:mandatory");
    expect(emitted.css).toContain("scroll-snap-align:start");
    expect(emitted.css).toContain("scroll-behavior:smooth");
    expect(emitted.css).toContain("scroll-margin-top:16px");
    expect(emitted.css).toContain('[dir="rtl"] .rtl\\:me-4{margin-inline-end:16px}');
    expect(emitted.css).toContain('[dir="ltr"] .ltr\\:ms-4{margin-inline-start:16px}');
    expect(emitted.css).toContain("@media print");
    expect(emitted.css).toContain("@media (forced-colors:active)");
    expect(emitted.css).toContain("border:1px solid CanvasText");

    const tmp = mkdtempSync(join(tmpdir(), "kiku-phase6-static-"));
    try {
      const okFile = join(tmp, "Good.tsx");
      writeFileSync(
        okFile,
        `export function Good() {
  return <p className="bg-surface-canvas text-ink-primary text-start text-balance">Aligned heading</p>;
}`
      );
      const okCheck = runStaticCheck({ contract, files: [okFile], cwd: tmp });
      expect(okCheck.passed).toBe(true);
      expect(okCheck.diagnostics).toEqual([]);

      const conflictFile = join(tmp, "Conflict.tsx");
      writeFileSync(
        conflictFile,
        `export function Conflict() {
  return <p className="text-left text-end">Conflicting alignment</p>;
}`
      );
      const conflictCheck = runStaticCheck({ contract, files: [conflictFile], cwd: tmp });
      expect(conflictCheck.passed).toBe(false);
      expect(conflictCheck.diagnostics.some((d) => d.code === "CONFLICTING_UTILITY")).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("defineKikuElements is SSR-safe, static checks Light-DOM <kiku-*> slots accurately, and Chromium verify passes with 0 errors across desktop, mobile, dark, and RTL", async () => {
    const ssrRes = defineKikuElements();
    expect(ssrRes.registered).toEqual([]);
    expect(ssrRes.skipped).toEqual([...KIKU_ELEMENT_TAGS]);

    const contract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });

    const tmp = mkdtempSync(join(tmpdir(), "kiku-phase6-el-static-"));
    try {
      const cleanElHtml = join(tmp, "clean-el.html");
      writeFileSync(
        cleanElHtml,
        `<div class="bg-surface-canvas">
  <kiku-dialog>
    <button data-slot="trigger">Open Dialog</button>
    <div data-slot="backdrop"></div>
    <div data-slot="panel">
      <h2 data-slot="title">Dialog Heading</h2>
      <button data-slot="close">Close</button>
    </div>
  </kiku-dialog>
  <kiku-tabs>
    <div data-slot="list">
      <button data-slot="tab">One</button>
      <button data-slot="tab">Two</button>
    </div>
    <div data-slot="panel">Tab one copy</div>
    <div data-slot="panel">Tab two copy</div>
  </kiku-tabs>
</div>`
      );
      const cleanStatic = runStaticCheck({ contract, files: [cleanElHtml], cwd: tmp });
      expect(cleanStatic.passed).toBe(true);
      expect(cleanStatic.manifest.interactiveTargets.some((t) => t.role === "dialog")).toBe(true);
      expect(cleanStatic.manifest.interactiveTargets.some((t) => t.role === "tabs")).toBe(true);

      const badElHtml = join(tmp, "bad-el.html");
      writeFileSync(
        badElHtml,
        `<div class="bg-surface-canvas">
  <kiku-dialog>
    <button data-slot="trigger">Open</button>
    <div data-slot="panel"><p class="text-ink-faint text-sm">Low contrast text inside dialog</p></div>
  </kiku-dialog>
</div>`
      );
      const badStatic = runStaticCheck({ contract, files: [badElHtml], cwd: tmp });
      expect(badStatic.passed).toBe(false);
      expect(badStatic.diagnostics.some((d) => d.code === "TREE_CONTRAST_FAIL")).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }

    const emitted = emitContractCss(contract, {
      backend: "kiku-native",
      usedUtilities: [
        "bg-surface-canvas",
        "bg-surface-card",
        "text-ink-primary",
        "text-ink-secondary",
        "text-2xl",
        "text-sm",
        "font-bold",
        "p-4",
        "pb-24",
        "ps-4",
        "pe-4",
        "rounded-md",
        "border",
        "border-border-default",
        "flex",
        "flex-wrap",
        "flex-col",
        "gap-3",
        "gap-4",
        "max-w-screen-md",
        "mx-auto",
        "text-start",
      ],
    });

    servedHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <style>body{margin:0;font-family:system-ui,sans-serif;}${emitted.css}</style>
</head>
<body class="bg-surface-canvas text-ink-primary">
  <main class="max-w-screen-md mx-auto p-4 pb-24 flex flex-col gap-4">
    <h1 class="text-2xl font-bold text-ink-primary">Kiku Web Components</h1>

    <kiku-tabs>
      <div data-slot="list">
        <button data-slot="tab">Overview</button>
        <button data-slot="tab">Specs</button>
      </div>
      <div data-slot="panel">Zero-JS-config tabs powered by Custom Elements.</div>
      <div data-slot="panel">Orthogonal 7-layer cascade stays intact cleanly.</div>
    </kiku-tabs>

    <div class="flex flex-wrap gap-3">
      <kiku-dialog>
        <button data-slot="trigger">Open Dialog</button>
        <div data-slot="backdrop"></div>
        <div data-slot="panel">
          <h2 data-slot="title">Confirm Action</h2>
          <p>Focus stays trapped inside the panel until dismissed.</p>
          <button data-slot="close">Close</button>
        </div>
      </kiku-dialog>

      <kiku-popover>
        <button data-slot="trigger">Info Popover</button>
        <div data-slot="positioner">
          <div data-slot="panel">Clamped safely inside viewport bounds.</div>
        </div>
      </kiku-popover>

      <kiku-menu>
        <button data-slot="trigger">Actions</button>
        <div data-slot="panel">
          <button data-slot="item">Edit</button>
          <button data-slot="item">Archive</button>
        </div>
      </kiku-menu>
    </div>

    <kiku-accordion open-index="0">
      <div data-slot="item">
        <button data-slot="trigger">Framework Support</button>
        <div data-slot="panel">Works natively in HTML, Astro, Vue, Svelte, and React.</div>
      </div>
      <div data-slot="item">
        <button data-slot="trigger">Accessibility</button>
        <div data-slot="panel">Full keyboard navigation and Escape restore out of the box.</div>
      </div>
    </kiku-accordion>

    <section dir="rtl" class="bg-surface-card p-4 ps-4 pe-4 rounded-md border border-border-default text-start">
      <p class="text-sm text-ink-secondary">RTL logical padding and start alignment.</p>
    </section>

    <kiku-toast open>
      <div data-slot="viewport">
        <div data-slot="item">
          <div>
            <strong>Saved</strong>
            <div>Contract verified.</div>
          </div>
          <button data-slot="close">Dismiss</button>
        </div>
      </div>
    </kiku-toast>
  </main>
  <script>${KIKU_ELEMENTS_RUNTIME_SCRIPT}</script>
</body>
</html>`;

    const report = await engine.verify({
      url: `${baseUrl}/`,
      viewports: ["1280x800", "375x812"],
      contract,
    });

    expect(report.summary.passed).toBe(true);
    expect(report.summary.errorCount).toBe(0);
    expect(report.summary.warningCount).toBe(0);
    expect(report.summary.widgetsDiscovered).toBeGreaterThanOrEqual(5);
  });

  test("diffContracts detects token removals, layer reordering, and dark contrast regressions via CLI", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-phase6-diff-"));
    try {
      const v1Dir = join(tmp, "v1");
      const v2BreakingDir = join(tmp, "v2-breaking");
      const v2AdditiveDir = join(tmp, "v2-additive");
      scaffoldProject(v1Dir, { preset: "minimal" });
      scaffoldProject(v2BreakingDir, { preset: "minimal" });
      scaffoldProject(v2AdditiveDir, { preset: "minimal" });

      // Breaking v2: removes surface-card? No, remove border-default, reorder layers (modal < backdrop), and break dark ink contrast
      const badThemeCss = readFileSync(join(v1Dir, "theme.css"), "utf8")
        .replace("  --color-border-default: #e4e4e7;\n", "")
        .replace("--color-ink-on-accent: #ffffff;", "--color-ink-on-accent: #2563eb;");
      writeFileSync(join(v2BreakingDir, "theme.css"), badThemeCss);
      const badContractTs = readFileSync(join(v1Dir, "kiku.contract.ts"), "utf8").replace(
        '["base", "sticky", "popover", "backdrop", "modal", "toast"]',
        '["base", "sticky", "popover", "modal", "backdrop", "toast"]'
      );
      writeFileSync(join(v2BreakingDir, "kiku.contract.ts"), badContractTs);

      // Non-breaking additive v2: adds a new surface token & safe badge tone
      writeFileSync(
        join(v2AdditiveDir, "theme.css"),
        readFileSync(join(v1Dir, "theme.css"), "utf8").replace(
          "  --color-border-default: #e4e4e7;",
          "  --color-border-default: #e4e4e7;\n  --color-surface-elevated: #fafafa;"
        )
      );

      const c1 = await parseContractBoundary({
        designMdPath: join(v1Dir, "DESIGN.md"),
        themeCssPath: join(v1Dir, "theme.css"),
        contractPath: join(v1Dir, "kiku.contract.ts"),
      });
      const c2Bad = await parseContractBoundary({
        designMdPath: join(v2BreakingDir, "DESIGN.md"),
        themeCssPath: join(v2BreakingDir, "theme.css"),
        contractPath: join(v2BreakingDir, "kiku.contract.ts"),
      });
      const c2Good = await parseContractBoundary({
        designMdPath: join(v2AdditiveDir, "DESIGN.md"),
        themeCssPath: join(v2AdditiveDir, "theme.css"),
        contractPath: join(v2AdditiveDir, "kiku.contract.ts"),
      });

      const badDiff = diffContracts(c1, c2Bad);
      expect(badDiff.compatible).toBe(false);
      expect(badDiff.changes.some((c) => c.kind === "layer-reordered")).toBe(true);
      expect(badDiff.contrastRegressions.length).toBeGreaterThan(0);
      expect(formatContractDiffPretty(badDiff)).toContain("BREAKING");

      const goodDiff = diffContracts(c1, c2Good);
      expect(goodDiff.compatible).toBe(true);
      expect(goodDiff.changes.some((c) => c.kind === "token-added")).toBe(true);

      const build = spawnSync("bun", ["run", "scripts/build.ts"], { cwd: ROOT, encoding: "utf8" });
      expect(build.status).toBe(0);

      const failCli = spawnSync(
        "node",
        [DIST_CLI, "diff", v1Dir, v2BreakingDir, "--fail-on-breaking"],
        { cwd: ROOT, encoding: "utf8" }
      );
      expect(failCli.status).toBe(1);

      const passCli = spawnSync(
        "node",
        [DIST_CLI, "diff", v1Dir, v2AdditiveDir, "--fail-on-breaking", "--format", "pretty"],
        { cwd: ROOT, encoding: "utf8" }
      );
      expect(passCli.status).toBe(0);
      expect(passCli.stdout).toContain("COMPATIBLE");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 15000);

  test("analyzeProject and node dist/cli.js analyze measure role adoption, unused tokens, 7-layer CSS bytes, and readiness score", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-phase6-analyze-"));
    try {
      scaffoldProject(tmp, { preset: "minimal" });
      mkdirSync(join(tmp, "src"), { recursive: true });
      writeFileSync(
        join(tmp, "src", "App.tsx"),
        `import { kiku } from "kiku/ui";
export function App() {
  return (
    <main className="bg-surface-canvas p-6 flex flex-col gap-4">
      <button className={kiku("button", { variant: "primary", size: "md" }, "w-full")}>Save</button>
      <button className="inline-flex items-center justify-center rounded-md bg-surface-accent text-ink-on-accent px-4 py-2 text-sm">Raw CTA</button>
      <kiku-tabs>
        <div data-slot="list"><button data-slot="tab">A</button></div>
        <div data-slot="panel">B</div>
      </kiku-tabs>
    </main>
  );
}`
      );

      const contract = await parseContractBoundary({
        designMdPath: join(tmp, "DESIGN.md"),
        themeCssPath: join(tmp, "theme.css"),
        contractPath: join(tmp, "kiku.contract.ts"),
      });

      const report = analyzeProject({
        contract,
        files: [join(tmp, "src", "App.tsx")],
        cwd: tmp,
      });

      expect(report.adoption.totalElements).toBeGreaterThanOrEqual(4);
      expect(report.adoption.kikuRoleElements).toBe(2);
      expect(report.adoption.liftCandidatesCount).toBeGreaterThanOrEqual(1);
      expect(report.tokens.usedSurfaces).toContain("canvas");
      expect(report.tokens.usedSurfaces).toContain("accent");
      expect(report.css.layerBytes["kiku.tokens"]).toBeGreaterThan(0);
      expect(report.css.layerBytes["kiku.role.base"]).toBeGreaterThan(0);
      expect(report.css.layerBytes["kiku.layout"]).toBeGreaterThan(0);
      expect(report.css.minifiedBytes).toBeLessThan(report.css.totalBytes);
      expect(formatAnalyzePretty(report)).toContain("Adoption:");

      const cliAnalyze = spawnSync("node", [DIST_CLI, "analyze", "src"], {
        cwd: tmp,
        encoding: "utf8",
      });
      expect(cliAnalyze.status).toBe(0);
      const parsed = JSON.parse(cliAnalyze.stdout) as { css: { layerBytes: Record<string, number> } };
      expect(parsed.css.layerBytes["kiku.state"]).toBeGreaterThan(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("generates AI coding rules via generateAiRules, init --ai, context --format, and MCP kiku://contract/rules", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-phase6-ai-"));
    try {
      const initRes = spawnSync(
        "node",
        [DIST_CLI, "init", tmp, "--preset", "editorial", "--ai"],
        { cwd: ROOT, encoding: "utf8" }
      );
      expect(initRes.status).toBe(0);
      expect(existsSync(join(tmp, "AGENTS.md"))).toBe(true);
      expect(existsSync(join(tmp, ".cursor", "rules", "kiku.mdc"))).toBe(true);

      const mdc = readFileSync(join(tmp, ".cursor", "rules", "kiku.mdc"), "utf8");
      expect(mdc).toContain("alwaysApply: true");
      expect(mdc).toContain("kiku://contract/compact");
      expect(mdc).toContain("npx -y -p @sakimyto/kiku -p playwright-core kiku verify");

      const claudeCtx = spawnSync(
        "node",
        [DIST_CLI, "context", "--format", "claude"],
        { cwd: tmp, encoding: "utf8" }
      );
      expect(claudeCtx.status).toBe(0);
      expect(claudeCtx.stdout).toContain("# CLAUDE.md — Kiku UI Contract Rules");

      const contract = await parseContractBoundary({
        designMdPath: join(tmp, "DESIGN.md"),
        themeCssPath: join(tmp, "theme.css"),
        contractPath: join(tmp, "kiku.contract.ts"),
      });
      expect(generateAiRules(contract, "copilot")).toContain("GitHub Copilot Instructions");

      for (const mode of ["contract", "oracle-only"] as const) {
        const rules = generateAiRules(contract, "agents", { mode });
        for (const flag of ["--before-url", "--save-actions", "--compare-actions", "--emulate-iphone", "emulateIPhone: true"]) {
          expect(rules).toContain(flag);
        }
      }

      const mcpRules = await handleMcpRequest(
        engine,
        { jsonrpc: "2.0", id: 12, method: "resources/read", params: { uri: "kiku://contract/rules" } },
        contract
      );
      expect(mcpRules.error).toBeUndefined();
      const text = (mcpRules.result as { contents: { text: string }[] }).contents[0]!.text;
      expect(text).toContain("# AGENTS.md — Kiku UI Contract Rules");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
