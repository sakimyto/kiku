import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emitContractCss, transformSource } from "../src/compiler.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { auditContractMatrix } from "../src/doctor.ts";
import { KIKU_ELEMENT_TAGS, KIKU_ELEMENTS_RUNTIME_SCRIPT } from "../src/elements.ts";
import { exportTailwindV4ThemeCss, exportTypeScriptTokens } from "../src/exporters.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { switchAttrs, tooltipAttrs } from "../src/primitives.ts";
import { generateContractJsonSchema, generateDtcgJsonSchema } from "../src/schema.ts";
import { defineContract } from "../src/types.ts";
import { createKiku, createKikuUi } from "../src/ui.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");
const DIST_CLI = join(ROOT, "dist", "cli.js");

let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";
let engine: KikuOracleEngine;
let servedHtml = "";

beforeAll(async () => {
  server = Bun.serve({
    port: 0,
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

describe("Phase 7: contract extends & JSON schema, compoundVariants, @scope, exporters, and 8 Web Components", () => {
  test("resolves kiku.contract.json extends preset + file chains, rejects cyclic extends, and emits Draft 2020-12 schemas", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-phase7-extends-"));
    try {
      const baseJsonPath = join(tmp, "base.contract.json");
      writeFileSync(
        baseJsonPath,
        JSON.stringify(
          {
            extends: "minimal",
            surfaces: {
              accent: { light: "#0f766e", dark: "#0f766e" },
            },
            roles: {
              alert: {
                base: ["rounded-md", "p-4"],
                variants: {
                  tone: {
                    accent: ["bg-surface-accent", "text-ink-on-accent"],
                  },
                },
                defaultVariants: { tone: "accent" },
                ownedProperties: ["background", "color"],
              },
            },
          },
          null,
          2
        )
      );

      const childJsonPath = join(tmp, "kiku.contract.json");
      writeFileSync(
        childJsonPath,
        JSON.stringify(
          {
            extends: "./base.contract.json",
            roles: {
              pill: {
                base: ["inline-flex", "items-center", "rounded-full", "px-3", "py-1"],
                ownedProperties: ["border-radius"],
              },
            },
          },
          null,
          2
        )
      );

      const contract = await parseContractBoundary({ contractPath: childJsonPath });
      expect(contract.visual.surfaces["canvas"]?.["light"]?.raw).toBe("#ffffff");
      expect(contract.visual.surfaces["accent"]?.["light"]?.raw).toBe("#0f766e");
      expect(contract.roles["pill"]).toBeDefined();

      // Cycle detection: a.json -> b.json -> a.json
      const cycA = join(tmp, "cyc-a.json");
      const cycB = join(tmp, "cyc-b.json");
      writeFileSync(cycA, JSON.stringify({ extends: "./cyc-b.json" }));
      writeFileSync(cycB, JSON.stringify({ extends: "./cyc-a.json" }));
      let cycleErr = "";
      try {
        await parseContractBoundary({ contractPath: cycA });
      } catch (e) {
        cycleErr = e instanceof Error ? e.message : String(e);
      }
      expect(cycleErr).toContain("Cyclic contract extends");

      // JSON Schema generation & CLI
      const cSchema = generateContractJsonSchema();
      const dSchema = generateDtcgJsonSchema();
      expect(cSchema["$schema"]).toBe("https://json-schema.org/draft/2020-12/schema");
      expect(dSchema["$schema"]).toBe("https://json-schema.org/draft/2020-12/schema");

      const schemaOut = join(tmp, "contract.schema.json");
      const schemaCli = spawnSync(
        "node",
        [DIST_CLI, "schema", "--kind", "contract", "--out", schemaOut],
        { cwd: ROOT, encoding: "utf8" }
      );
      expect(schemaCli.status).toBe(0);
      expect(JSON.parse(readFileSync(schemaOut, "utf8"))["title"]).toBe("Kiku UI Contract");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("supports zero-runtime defaultVariants + compoundVariants in AST fold, runtime kiku(), CSS emission, and doctor audit", async () => {
    const rawInput = defineContract({
      surfaces: {
        canvas: "#ffffff",
        card: "#f4f4f5",
        accent: "#1d4ed8",
        warning: "#fef08a",
      },
      inks: {
        primary: "#09090b",
        onAccent: "#ffffff",
        mutedLight: "#e4e4e7",
      },
      roles: {
        button: {
          base: ["inline-flex", "items-center", "rounded-md"],
          variants: {
            variant: {
              primary: ["bg-surface-accent", "text-ink-on-accent"],
              warn: ["bg-surface-warning", "text-ink-primary"],
            },
            size: {
              md: ["px-4", "py-2", "text-sm"],
              lg: ["px-6", "py-3", "text-lg"],
            },
          },
          defaultVariants: {
            variant: "primary",
            size: "md",
          },
          compoundVariants: [
            {
              when: { variant: "primary", size: "lg" },
              classes: ["shadow-xl", "tracking-wide"],
            },
            {
              when: { variant: "warn", size: "lg" },
              classes: ["text-ink-mutedLight"],
            },
          ],
          ownedProperties: ["background", "color", "border-radius"],
        },
      },
    });

    const contract = await parseContractBoundary({ contractInput: rawInput });
    const runtimeKiku = createKiku(rawInput);
    expect(runtimeKiku("button")).toBe("k-button k-button--variant-primary k-button--size-md");
    expect(runtimeKiku("button", { size: "lg" })).toBe(
      "k-button k-button--variant-primary k-button--size-lg"
    );

    const recipeExpand = createKikuUi(contract);
    const expandedCompound = recipeExpand("button", { size: "lg" });
    expect(expandedCompound).toContain("shadow-xl");
    expect(expandedCompound).toContain("tracking-wide");

    const tsxSrc = `import { kiku } from "kiku/ui";
export function Demo() {
  return <button className={kiku("button")}>Submit</button>;
}`;
    const tr = transformSource(tsxSrc, "Demo.tsx", contract);
    expect(tr.staticFolds).toBe(1);
    expect(tr.code).toContain('"k-button k-button--variant-primary k-button--size-md"');

    const emitted = emitContractCss(contract, { backend: "kiku-native", usedUtilities: [] });
    expect(emitted.css).toContain(
      ".k-button.k-button--size-lg.k-button--variant-primary {\n  box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1);\n  letter-spacing: 0.025em;\n}"
    );

    const audit = auditContractMatrix(contract);
    expect(
      audit.failingRoles.some((f) => f.branch === "compound(size=lg+variant=warn)")
    ).toBe(true);
  });

  test("CSS @scope isolates kiku rules inside Chromium without leaking to legacy sibling DOM + exports tailwind-v4 and ts tokens", async () => {
    const contract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });

    const scopedCss = emitContractCss(contract, {
      backend: "kiku-native",
      usedUtilities: [
        "rounded-full",
        "aspect-[4/3]",
        "2xl:grid-cols-4",
        "@xl:p-6",
        "checked:opacity-100",
        "has-[:checked]:border-border-default",
        "motion-safe:transition-opacity",
        "-translate-x-1/2",
      ],
      scope: ".kiku-app",
      minify: true,
    });

    expect(scopedCss.css).toContain("@scope (.kiku-app){");
    expect(scopedCss.css).toContain(".rounded-full{border-radius:9999px}");
    expect(scopedCss.css).toContain(".aspect-\\[4\\/3\\]{aspect-ratio:4 / 3}");
    expect(scopedCss.css).toContain("@media (min-width:1536px)");
    expect(scopedCss.css).toContain("@container (min-width:36rem)");
    expect(scopedCss.css).toContain(":has(:checked)");
    expect(scopedCss.css).toContain(":checked");
    expect(scopedCss.css).toContain("@media (prefers-reduced-motion:no-preference)");
    expect(scopedCss.css).toContain("transform:translateX(-50%)");

    servedHtml = `<!doctype html>
<html>
<head><meta charset="utf-8" /><style>${scopedCss.css}</style></head>
<body>
  <button id="outside-btn" class="k-button k-button--variant-primary">Legacy Outside</button>
  <div class="kiku-app">
    <button id="inside-btn" class="k-button k-button--variant-primary">Scoped Inside</button>
  </div>
</body>
</html>`;

    const browser = await engine.ensureBrowser();
    const page = await browser.newPage();
    try {
      await page.goto(`${baseUrl}/`);
      const heights = await page.evaluate(() => ({
        outsideMinH: getComputedStyle(document.getElementById("outside-btn")!).minHeight,
        insideMinH: getComputedStyle(document.getElementById("inside-btn")!).minHeight,
      }));
      expect(heights.insideMinH).toBe("44px");
      expect(heights.outsideMinH).not.toBe("44px");
    } finally {
      await page.close();
    }

    // Multi-platform token exporters + CLI round-trip
    const twCss = exportTailwindV4ThemeCss(contract);
    expect(twCss).toContain("@theme {");
    expect(twCss).toContain("--color-surface-canvas:");
    const roundTripped = await parseContractBoundary({ themeCssContent: twCss });
    expect(roundTripped.visual.surfaces["accent"]?.["light"]?.raw).toBe(
      contract.visual.surfaces["accent"]?.["light"]?.raw
    );
    expect(roundTripped.visual.themes.map(String)).toContain("dark");

    const tsTokens = exportTypeScriptTokens(contract);
    expect(tsTokens).toContain("export const kikuTokens =");
    expect(tsTokens).toContain("export type KikuSurfaceToken =");

    const tmp = mkdtempSync(join(tmpdir(), "kiku-phase7-export-"));
    try {
      const tsOut = join(tmp, "tokens.ts");
      const cliTs = spawnSync(
        "node",
        [
          DIST_CLI,
          "export",
          "--format",
          "ts",
          "--design",
          join(FIXTURES, "DESIGN.md"),
          "--theme",
          join(FIXTURES, "theme.css"),
          "--contract",
          join(FIXTURES, "kiku.contract.ts"),
          "--out",
          tsOut,
        ],
        { cwd: ROOT, encoding: "utf8" }
      );
      expect(cliTs.status).toBe(0);
      expect(readFileSync(tsOut, "utf8")).toContain("export type KikuTheme =");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("8-element suite (<kiku-switch> & <kiku-tooltip> + switchAttrs/tooltipAttrs) toggles via mouse/keyboard and passes Chromium kiku verify cleanly", async () => {
    expect(KIKU_ELEMENT_TAGS.length).toBeGreaterThanOrEqual(8);
    expect(KIKU_ELEMENT_TAGS).toContain("kiku-switch");
    expect(KIKU_ELEMENT_TAGS).toContain("kiku-tooltip");
    expect(switchAttrs({ id: "sw-a", checked: true }).control["aria-checked"]).toBe("true");
    expect(tooltipAttrs({ id: "tip-a" }).panel["role"]).toBe("tooltip");

    const contract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });

    const emitted = emitContractCss(contract, {
      backend: "kiku-native",
      usedUtilities: [
        "bg-surface-canvas",
        "bg-surface-card",
        "text-ink-primary",
        "text-ink-secondary",
        "text-2xl",
        "text-base",
        "text-sm",
        "font-bold",
        "p-6",
        "p-4",
        "rounded-md",
        "border",
        "border-border-default",
        "flex",
        "items-center",
        "justify-between",
        "flex-col",
        "gap-4",
        "max-w-screen-md",
        "mx-auto",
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
  <main class="max-w-screen-md mx-auto p-6 flex flex-col gap-4">
    <h1 class="text-2xl font-bold text-ink-primary">Controls & Hints</h1>

    <section class="bg-surface-card p-4 rounded-md border border-border-default flex items-center justify-between gap-4">
      <div>
        <div class="text-base text-ink-primary">Auto dark check</div>
        <div class="text-sm text-ink-secondary">Verify both themes on save</div>
      </div>
      <kiku-switch id="alerts-switch" aria-label="Toggle dark verification"></kiku-switch>
    </section>

    <section class="flex items-center gap-4">
      <kiku-tooltip id="help-tip">
        <button data-slot="anchor">Keyboard Shortcuts</button>
        <div data-slot="panel">Press Space to toggle switches or Escape to dismiss.</div>
      </kiku-tooltip>
    </section>
  </main>
  <script>${KIKU_ELEMENTS_RUNTIME_SCRIPT}</script>
</body>
</html>`;

    const browser = await engine.ensureBrowser();
    const page = await browser.newPage();
    try {
      await page.goto(`${baseUrl}/`);
      const switchCtrl = page.locator('#alerts-switch [role="switch"]');
      expect(await switchCtrl.getAttribute("aria-checked")).toBe("false");
      await switchCtrl.click();
      expect(await switchCtrl.getAttribute("aria-checked")).toBe("true");
      await switchCtrl.press("Space");
      expect(await switchCtrl.getAttribute("aria-checked")).toBe("false");

      const tipAnchor = page.locator('#help-tip [data-slot="anchor"]');
      const tipPanel = page.locator('#help-tip [role="tooltip"]');
      await tipAnchor.focus();
      expect(await tipPanel.getAttribute("data-open")).toBe("");
      await tipAnchor.press("Escape");
      expect(await tipPanel.getAttribute("data-open")).toBeNull();
    } finally {
      await page.close();
    }

    const report = await engine.verify({
      url: `${baseUrl}/`,
      viewports: ["1280x800", "375x812"],
      contract,
    });

    expect(report.summary.passed).toBe(true);
    expect(report.summary.errorCount).toBe(0);
    expect(report.summary.warningCount).toBe(0);
  });
});
