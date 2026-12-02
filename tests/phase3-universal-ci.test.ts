import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runClosedLoopRepairBenchmark } from "../scripts/repair-benchmark.ts";
import { applyStaticFixes } from "../src/autofix.ts";
import { emitContractCss, transformSource } from "../src/compiler.ts";
import { parseContractBoundary } from "../src/contract.ts";
import {
  formatMultiRoutePretty,
  formatMultiRouteSarif,
  formatOraclePretty,
  formatOracleSarif,
  formatStaticPretty,
  formatStaticSarif,
} from "../src/formatters.ts";
import { runStaticCheck } from "../src/static-check.ts";
import { parseTemplateFile } from "../src/template-parser.ts";
import { generateContractDts } from "../src/typegen.ts";
import type { KikuOracleReport, MultiRouteVerifyReport } from "../src/types.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");

describe("Phase 3: typed kiku(), universal templates, CSS minifier, SARIF, and deterministic autofix", () => {
  test("defineContract + createKiku strictly rejects unknown roles/variants at TypeScript compile time", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-typed-"));
    try {
      const sampleTs = join(tmp, "typed-check.ts");
      writeFileSync(
        sampleTs,
        [
          `import { defineContract } from "${join(ROOT, "src", "types.ts")}";`,
          `import { createKiku } from "${join(ROOT, "src", "ui.ts")}";`,
          `const contract = defineContract({`,
          `  roles: {`,
          `    button: {`,
          `      base: ["inline-flex"],`,
          `      variants: { variant: { primary: ["bg-surface-accent"], ghost: ["bg-surface-canvas"] }, size: { md: ["px-4"] } },`,
          `      ownedProperties: ["background"],`,
          `    },`,
          `  },`,
          `});`,
          `const k = createKiku(contract);`,
          `export const ok = k("button", { variant: "primary", size: "md" }, "w-full");`,
          `// @ts-expect-error unknown role`,
          `export const badRole = k("modal", {});`,
          `// @ts-expect-error unknown variant value`,
          `export const badVariant = k("button", { variant: "neon" });`,
        ].join("\n")
      );

      const tsc = spawnSync(
        join(ROOT, "node_modules", ".bin", "tsc"),
        ["--noEmit", "--strict", "--target", "ES2022", "--module", "ESNext", "--moduleResolution", "bundler", "--allowImportingTsExtensions", "--skipLibCheck", sampleTs],
        { cwd: ROOT, encoding: "utf8" }
      );
      expect(tsc.status).toBe(0);

      const contract = await parseContractBoundary({
        designMdPath: join(FIXTURES, "DESIGN.md"),
        themeCssPath: join(FIXTURES, "theme.css"),
        contractPath: join(FIXTURES, "kiku.contract.ts"),
      });
      const dts = generateContractDts(contract);
      expect(dts).toContain("export type KikuSurfaceToken =");
      expect(dts).toContain("export interface KikuRoleVariants");
      expect(dts).toContain('declare module "@sakimyto/kiku/ui"');
      expect(dts).toContain('"primary" | "ghost"');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("scans .html, .vue, .svelte, and .astro templates and emits minified kiku-native CSS", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-templates-"));
    try {
      const htmlPath = join(tmp, "card.html");
      const vuePath = join(tmp, "Panel.vue");
      const sveltePath = join(tmp, "Drawer.svelte");
      const astroPath = join(tmp, "Hero.astro");

      writeFileSync(
        htmlPath,
        [
          '<section class="bg-surface-card p-4">',
          '  <p class="text-ink-faint text-sm">Low contrast text</p>',
          '  <div class="overflow-hidden relative" data-role="popover">',
          '    <div data-slot="panel" class="absolute z-[99] bg-surface-canvas">Clipped</div>',
          "  </div>",
          "</section>",
        ].join("\n")
      );
      writeFileSync(
        vuePath,
        [
          "<template>",
          '  <div class="group space-y-4 aspect-video">',
          '    <p class="line-clamp-2 group-hover:opacity-100 transition-opacity duration-200">Text</p>',
          "  </div>",
          "</template>",
          '<script setup>const bad = "<div class=\\"z-[50]\\">";</script>',
        ].join("\n")
      );
      writeFileSync(
        sveltePath,
        [
          '<div class="bg-surface-card"><div class="bg-surface-card"><div class="bg-surface-card p-2">Deep</div></div></div>',
        ].join("\n")
      );
      writeFileSync(
        astroPath,
        [
          "---",
          'const title = "Hero";',
          "---",
          '<article class:list={["bg-surface-canvas", "p-6"]}>',
          '  <span class="w-24 text-ink-primary">Inert width on inline</span>',
          "</article>",
        ].join("\n")
      );

      const contract = await parseContractBoundary({
        designMdPath: join(FIXTURES, "DESIGN.md"),
        themeCssPath: join(FIXTURES, "theme.css"),
        contractPath: join(FIXTURES, "kiku.contract.ts"),
      });

      const res = runStaticCheck({
        contract,
        files: [htmlPath, vuePath, sveltePath, astroPath],
        cwd: tmp,
      });

      const codes = new Set(res.diagnostics.map((d) => d.code));
      expect(codes.has("TREE_CONTRAST_FAIL")).toBe(true);
      expect(codes.has("RAW_ZINDEX_FORBIDDEN")).toBe(true);
      expect(codes.has("STATIC_CLIP_RISK")).toBe(true);
      expect(codes.has("DEEP_CARD_NESTING")).toBe(true);
      expect(codes.has("INVALID_CSS_INERT_PROP")).toBe(true);

      // Script raw text in Vue should be masked out (no z-[50] false positive from JS string)
      expect(res.diagnostics.filter((d) => d.file === "Panel.vue")).toHaveLength(0);

      // Verify line number in Astro accounts for preserved frontmatter lines
      const astroDiag = res.diagnostics.find((d) => d.file === "Hero.astro");
      expect(astroDiag?.line).toBe(5);

      const vueParsed = parseTemplateFile(readFileSync(vuePath, "utf8"), vuePath);
      const vueTr = transformSource(readFileSync(vuePath, "utf8"), vuePath, contract);
      expect(vueParsed.allUtilities).toContain("space-y-4");
      expect(vueTr.usedUtilities).toContain("group-hover:opacity-100");

      const normalCss = emitContractCss(contract, {
        backend: "kiku-native",
        usedUtilities: vueTr.usedUtilities,
      });
      const minCss = emitContractCss(contract, {
        backend: "kiku-native",
        usedUtilities: vueTr.usedUtilities,
        minify: true,
      });
      expect(minCss.bytes).toBeLessThan(normalCss.bytes);
      expect(minCss.css).toContain(".space-y-4>:not([hidden])~:not([hidden]){margin-top:16px}");
      expect(minCss.css).toContain(".group:hover .group-hover\\:opacity-100");
      expect(minCss.css).toContain("-webkit-line-clamp:2");
      expect(minCss.css).toContain("aspect-ratio:16 / 9");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("SARIF 2.1.0 and pretty formatters plus deterministic internal autofix", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-fix-sarif-"));
    try {
      const tsxPath = join(tmp, "SettingsPage.tsx");
      copyFileSync(join(FIXTURES, "broken-app", "SettingsPage.tsx"), tsxPath);
      const manifestPath = join(tmp, ".kiku", "manifest.json");
      mkdirSync(join(tmp, ".kiku"), { recursive: true });

      const contract = await parseContractBoundary({
        designMdPath: join(FIXTURES, "DESIGN.md"),
        themeCssPath: join(FIXTURES, "theme.css"),
        contractPath: join(FIXTURES, "kiku.contract.ts"),
      });

      const before = runStaticCheck({ contract, files: [tsxPath], cwd: tmp, manifestPath });
      const pretty = formatStaticPretty(before);
      expect(pretty).toContain("SettingsPage.tsx:");
      expect(pretty).toContain("TREE_CONTRAST_FAIL");

      const sarif = JSON.parse(formatStaticSarif(before)) as {
        version: string;
        runs: { tool: { driver: { name: string } }; results: { ruleId: string }[] }[];
      };
      expect(sarif.version).toBe("2.1.0");
      expect(sarif.runs[0]!.tool.driver.name).toBe("kiku");
      expect(sarif.runs[0]!.results.length).toBe(before.diagnostics.length);

      const dryRun = applyStaticFixes({
        files: [tsxPath],
        diagnostics: before.diagnostics,
        contract,
        cwd: tmp,
        write: false,
      });
      expect(dryRun.fixesApplied).toBeGreaterThanOrEqual(3);

      const applied = applyStaticFixes({
        files: [tsxPath],
        diagnostics: before.diagnostics,
        contract,
        cwd: tmp,
        write: true,
      });
      expect(applied.filesModified).toBe(1);
      expect(applied.fixesApplied).toBeGreaterThanOrEqual(3);

      const after = runStaticCheck({ contract, files: [tsxPath], cwd: tmp, manifestPath });
      expect(after.diagnostics.some((d) => d.code === "RAW_ZINDEX_FORBIDDEN")).toBe(false);
      expect(after.diagnostics.some((d) => d.code === "CONFLICTING_UTILITY" && d.line === 13)).toBe(
        false
      );
      expect(after.diagnostics.some((d) => d.code === "ANTI_HACK_REGRESSION")).toBe(false);
      expect(after.diagnostics.length).toBeLessThan(before.diagnostics.length);

      const mockOracle: KikuOracleReport = {
        schemaVersion: "1.0",
        url: "http://localhost:3000",
        mode: "route",
        durationMs: 120,
        partial: false,
        summary: {
          passed: false,
          errorCount: 1,
          warningCount: 0,
          widgetsDiscovered: 1,
          manifestWidgetsExpected: 1,
          statesExplored: 2,
          suppressedCount: 0,
          skippedComplexBackgroundCount: 0,
        },
        violations: [
          {
            id: "abc123",
            severity: "error",
            invariantId: "computed-contrast-aa",
            code: "COMPUTED_CONTRAST_FAIL",
            viewport: "1280x800",
            statePath: ["initial", "theme:light"],
            target: {
              selector: ".note",
              role: null,
              textPreview: "Note",
              sourceHint: "src/App.tsx:12",
              classes: ["text-ink-faint"],
            },
            measured: { ratio: 2.3 },
            occurrences: 1,
            fixHint: { cause: "Contrast too low", suggestedActions: ["Switch to text-ink-primary"] },
          },
        ],
      };
      expect(formatOraclePretty(mockOracle)).toContain("COMPUTED_CONTRAST_FAIL");
      const oSarif = JSON.parse(formatOracleSarif(mockOracle)) as {
        version: string;
        runs: { results: { locations: { physicalLocation: { region: { startLine: number } } }[] }[] }[];
      };
      expect(oSarif.version).toBe("2.1.0");
      expect(oSarif.runs[0]!.results[0]!.locations[0]!.physicalLocation.region.startLine).toBe(12);

      const unfinished = { ...mockOracle, partial: true, summary: { ...mockOracle.summary, passed: true, errorCount: 0 }, violations: [] };
      expect(formatOraclePretty(unfinished)).toContain("kiku verify: INCOMPLETE");
      expect(formatOraclePretty({ ...mockOracle, partial: true })).toContain("FAILED (partial)");
      expect(JSON.parse(formatOracleSarif(unfinished)).runs[0].properties.partial).toBe(true);
      const routes: MultiRouteVerifyReport = {
        schemaVersion: "1.0", baseUrl: mockOracle.url, durationMs: 120,
        routes: [{ route: "/slow", url: mockOracle.url + "/slow", report: unfinished }],
        partial: true,
        summary: { partial: true, passed: true, routesChecked: 1, routesFailed: 0, totalErrors: 0, totalWarnings: 0, totalWidgetsDiscovered: 1 },
      };
      expect(formatMultiRoutePretty(routes)).toContain("[INCOMPLETE] /slow");
      expect(formatMultiRoutePretty(routes)).toContain("kiku verify --routes: INCOMPLETE");
      expect(JSON.parse(formatMultiRouteSarif(routes)).runs[0].properties.partialRoutes).toEqual(["/slow"]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("closed-loop repair converges to 0 errors with 0 newly introduced regressions", async () => {
    const res = await runClosedLoopRepairBenchmark();
    expect(res.staticClosedLoop.pass).toBe(true);
    expect(res.runtimeClosedLoop.pass).toBe(true);
    expect(res.runtimeClosedLoop.finalErrors).toBe(0);
    expect(res.runtimeClosedLoop.newlyIntroducedTotal).toBe(0);
    expect(res.runtimeClosedLoop.maxDeltaFixed).toBeGreaterThanOrEqual(4);
  });
});
