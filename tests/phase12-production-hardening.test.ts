import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeProject } from "../src/analyze.ts";
import { contrastRatio, parseCssColor } from "../src/color.ts";
import { emitContractCss, transformSource } from "../src/compiler.ts";
import { parseContractBoundary, parseTailwindThemeCss } from "../src/contract.ts";
import { auditContractMatrix } from "../src/doctor.ts";
import { exportCssVariablesOnly, exportTailwindV4ThemeCss } from "../src/exporters.ts";
import { importDesignTokens } from "../src/importer.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { runStaticCheck } from "../src/static-check.ts";
import { createThemeController, getThemeInitScript } from "../src/theme.ts";

let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";
let servedHtml = "";
let engine: KikuOracleEngine;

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

describe("Phase 12 v1.1.0: Production hardening from real-world 336-file React/Vite/Tailwind app dogfooding", () => {
  test("parseCssColor supports CSS Color 4 hsl()/hsla() (comma, space/slash, turn/rad/grad) and 4-digit hex", () => {
    const legacy = parseCssColor("hsl(220, 14%, 96%)");
    expect(legacy.rgba.r).toBeGreaterThan(235);
    expect(legacy.rgba.a).toBe(1);

    const modern = parseCssColor("hsl(222.2 84% 4.9% / 0.5)");
    expect(modern.rgba.r).toBeLessThan(20);
    expect(modern.rgba.a).toBe(0.5);

    const turnRed = parseCssColor("hsl(0turn 100% 50% / 100%)");
    expect(turnRed.rgba).toEqual({ r: 255, g: 0, b: 0, a: 1 });

    const hex4 = parseCssColor("#0f08");
    expect(hex4.rgba.g).toBe(255);
    expect(hex4.rgba.a).toBeCloseTo(136 / 255, 3);

    expect(contrastRatio(parseCssColor("hsl(0 0% 100%)").rgba, parseCssColor("hsl(222 47% 11%)").rgba)).toBeGreaterThan(14);
  });

  test("static-check obeys CSS Display Level 3 blockification, template literals, cn(), inline style, and Tailwind font-size/bg groups with zero false positives", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-p12-static-"));
    try {
      const samplePath = join(tmp, "RealWorld.tsx");
      writeFileSync(
        samplePath,
        `import { cn } from "./utils";
export function EvidenceBadge() {
  return <span className="inline-block shrink-0 text-xs">Confirmed</span>;
}

export function RealWorld({ active, dragging }: { active: boolean; dragging: boolean }) {
  return (
    <div className="bg-cover bg-center bg-no-repeat bg-gray-900 rounded-tl-md rounded-tr-md">
      <h1 className="text-6xl text-gray-400 text-ellipsis">Title</h1>
      <p className="text-[10px] text-gray-500 content-auto">Caption</p>

      {/* Flex & grid children are automatically blockified (CSS Display Level 3) */}
      <ul className="flex items-start gap-2">
        <li>
          <div className="flex items-center gap-3">
            <span className="mt-0.5 w-8 h-6 shrink-0">g</span>
            <label className="w-24 my-1">Gravity</label>
          </div>
        </li>
      </ul>

      {/* Template literal className with interpolation */}
      <div className={\`flex items-center gap-3 \${active ? "opacity-100 text-white" : "opacity-30 text-gray-400"}\`}>
        <span className="w-24 shrink-0">Slit</span>
        <div className="flex-1">Slider</div>
      </div>

      {/* cn() helper with conditional overrides must not false-positive CONFLICTING_UTILITY */}
      <div className={cn("text-gray-400", active && "text-white", { "flex": active })}>
        <span className="shrink-0">Item</span>
      </div>

      {/* Parent arbitrary child-selector [&>article]:flex */}
      <div className="[&>article]:flex">
        <article>
          <span className="w-6 shrink-0">1</span>
        </article>
      </div>

      {/* Absolute/fixed inline elements are blockified (CSS 2.1 §9.7) */}
      <div className="relative">
        <span className="absolute w-3 h-3 top-0 right-0" />
      </div>

      {/* Inline style position allows z-index / layer without INVALID_CSS_INERT_PROP */}
      <div style={{ position: "absolute" }} className={dragging ? "layer-modal" : "layer-popover"}>
        Draggable
      </div>

      {/* Genuine bug: duplicate unconditional light: color variant */}
      <a className="text-gray-400 light:text-gray-600 hover:text-gray-100 light:text-gray-900" href="/">
        Real Bug
      </a>
    </div>
  );
}`
      );

      const contract = await parseContractBoundary({
        contractInput: {
          surfaces: { canvas: "#030712" },
          inks: { primary: "#f3f4f6" },
        },
      });

      const res = runStaticCheck({ contract, files: [samplePath], cwd: tmp });
      const nonInteraction = res.diagnostics.filter((d) => d.code !== "MISSING_INTERACTION_STATE");
      expect(nonInteraction.length).toBe(1);
      expect(nonInteraction[0]?.code).toBe("CONFLICTING_UTILITY");
      expect(nonInteraction[0]?.message).toContain("light:text-gray-600");
      expect(nonInteraction[0]?.message).toContain("light:text-gray-900");

      // compiler & analyze also extract classes from template literals and cn()
      const tf = transformSource(
        `export function X({ ok }: { ok: boolean }) { return <div className={\`flex \${ok ? "gap-4" : "gap-2"}\`}><React.Fragment><span className={cn("p-4", ok && "rounded-md")}>hi</span></React.Fragment></div>; }`,
        samplePath,
        contract,
        { devInstrumentation: true, cwd: tmp }
      );
      expect(tf.usedUtilities).toContain("flex");
      expect(tf.usedUtilities).toContain("gap-4");
      expect(tf.usedUtilities).toContain("gap-2");
      expect(tf.usedUtilities).toContain("p-4");
      expect(tf.usedUtilities).toContain("rounded-md");
      // devInstrumentation never injects data-kiku-src onto React.Fragment
      expect(tf.code).not.toContain("<React.Fragment data-kiku-src");
      expect(tf.code).toContain("<div data-kiku-src=");
      expect(tf.code).toContain("<span data-kiku-src=");

      const analyzed = analyzeProject({ contract, files: [samplePath], cwd: tmp });
      expect(analyzed.adoption.totalElements).toBeGreaterThanOrEqual(10);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("dark-default stylesheets (:root dark + html.light) import cleanly, pass AA doctor, compile light: variant, and rescan light mode in Chromium oracle", async () => {
    const darkDefaultCss = `
:root {
  --color-bg: #030712;
  --color-surface: rgb(17 24 39 / 0.5);
  --color-text: rgb(243 244 246);
  --color-text-muted: rgb(156 163 175);
  --color-border: rgb(31 41 55);
  --color-accent: #6366f1;
}
html.light {
  --color-bg: #ffffff;
  --color-surface: rgb(249 250 251 / 0.5);
  --color-text: rgb(17 24 39);
  --color-text-muted: rgb(75 85 99);
  --color-border: rgb(229 231 235);
}
`;

    // 1. parseTailwindThemeCss detects dark-default and maps exact bg/text/border/surface roles
    const parsedTheme = parseTailwindThemeCss(darkDefaultCss);
    expect(parsedTheme.detectedDefaultTheme).toBe("dark");
    expect(parsedTheme.darkColors["bg"]).toBe("#030712");
    expect(parsedTheme.lightColors["bg"]).toBe("#ffffff");

    // 2. importDesignTokens classifies exact tokens, sets defaultTheme:"dark", and generates AA-passing starter role
    const imported = await importDesignTokens({ content: darkDefaultCss, format: "auto" });
    expect(imported.contractInput.defaultTheme).toBe("dark");
    expect(imported.contractInput.themeSwitchStrategy).toBe("class");
    expect(imported.compiled.visual.defaultTheme).toBe("dark");
    expect(imported.compiled.visual.surfaces["canvas"]?.["dark"]?.raw).toBe("#030712");
    expect(imported.compiled.visual.surfaces["canvas"]?.["light"]?.raw).toBe("#ffffff");
    expect(imported.compiled.visual.inks["primary"]?.["dark"]?.raw).toBe("rgb(243 244 246)");
    expect(imported.compiled.visual.inks["primary"]?.["light"]?.raw).toBe("rgb(17 24 39)");
    expect(imported.compiled.visual.borders["default"]?.["light"]?.raw).toBe("rgb(229 231 235)");
    expect(imported.matrixAudit.failingRoles).toEqual([]);

    // 3. Reloading written contract + theme.css + DESIGN.md preserves exact contractHash and AA health
    const tmp = mkdtempSync(join(tmpdir(), "kiku-p12-dark-"));
    try {
      const written = await importDesignTokens({
        content: darkDefaultCss,
        format: "auto",
        outDir: tmp,
        write: true,
      });
      const reloaded = await parseContractBoundary({
        designMdPath: join(tmp, "DESIGN.md"),
        themeCssPath: join(tmp, "theme.css"),
        contractPath: join(tmp, "kiku.contract.json"),
      });
      expect(reloaded.contractHash).toBe(written.compiled.contractHash);
      expect(auditContractMatrix(reloaded).failingRoles).toEqual([]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }

    // 4. Compiler emits dark :root, .light override, and light: variant selector
    const emitted = emitContractCss(imported.compiled, {
      backend: "kiku-native",
      usedUtilities: ["bg-surface-canvas", "text-ink-primary", "light:text-ink-muted"],
    });
    expect(emitted.css).toContain("color-scheme: dark;");
    expect(emitted.css).toContain("--kiku-surface-canvas: #030712;");
    expect(emitted.css).toContain(".light {\n  color-scheme: light;");
    expect(emitted.css).toContain("--kiku-surface-canvas: #ffffff;");
    expect(emitted.css).toContain(".light .light\\:text-ink-muted");

    const twExport = exportTailwindV4ThemeCss(imported.compiled);
    expect(twExport).toContain("--color-surface-canvas: #030712;");
    expect(twExport).toContain(".light {\n");

    const cssVarsOnly = exportCssVariablesOnly(imported.compiled);
    expect(cssVarsOnly).toContain("color-scheme: dark;");
    expect(cssVarsOnly).toContain(".light {\n  color-scheme: light;");

    // 5. Theme controller with baseTheme:"dark" toggles .light class cleanly
    const classes = new Set<string>();
    const fakeEl = {
      classList: {
        add: (...t: string[]) => t.forEach((c) => classes.add(c)),
        remove: (...t: string[]) => t.forEach((c) => classes.delete(c)),
      },
      setAttribute: () => {},
      removeAttribute: () => {},
      style: { colorScheme: "" },
    };
    const ctrl = createThemeController({
      strategy: "class",
      baseTheme: "dark",
      defaultTheme: "dark",
      target: fakeEl,
    });
    expect(classes.has("light")).toBe(false);
    ctrl.setTheme("light");
    expect(classes.has("light")).toBe(true);
    expect(fakeEl.style.colorScheme).toBe("light");
    ctrl.setTheme("dark");
    expect(classes.has("light")).toBe(false);
    expect(getThemeInitScript({ strategy: "class", baseTheme: "dark", defaultTheme: "dark" })).toContain(
      'e.classList.add("light")'
    );
    ctrl.destroy();

    // 6. Real Chromium KikuOracleEngine catches a light-mode-only contrast bug on a dark-default page!
    servedHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    :root { background: #030712; color: #f3f4f6; }
    html.light { background: #ffffff; color: #111827; }
    .broken-in-light { color: #e5e7eb; }
  </style>
</head>
<body style="margin:0;padding:24px;font-family:sans-serif;">
  <main>
    <h1 style="font-size:32px;margin:0 0 12px;">Dark Default Page</h1>
    <p class="broken-in-light" style="font-size:16px;">Readable on dark, invisible on light</p>
  </main>
</body>
</html>`;

    const report = await engine.verify({
      url: `${baseUrl}/`,
      viewports: ["1280x800"],
      contract: imported.compiled,
    });
    const lightContrastBug = report.violations.find(
      (v) => v.code === "COMPUTED_CONTRAST_FAIL" && v.statePath.includes("theme:light")
    );
    expect(lightContrastBug).toBeDefined();
  }, 20000);

  test("Chromium browser probe decodes CSS Color 4 oklch() accurately and avoids false overlap/clip/card-nesting on line-clamp and <details>", async () => {
    servedHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; padding: 24px; background: #030712; color: #f3f4f6; font-family: sans-serif; }
    .pill-btn { background: oklch(0.511 0.262 276.966); color: #ffffff; border: none; border-radius: 9999px; padding: 12px 16px; min-height: 44px; font-size: 14px; }
    .low-contrast-oklch { color: oklch(0.551 0.027 264.364); font-size: 14px; }
    .clamp2 { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; font-size: 14px; line-height: 1.4; max-width: 240px; }
    .card { border: 1px solid #1f2937; border-radius: 12px; padding: 16px; margin-top: 16px; }
    .spacer { height: 680px; }
    .fixed-banner { position: fixed; bottom: 0; left: 0; right: 0; height: 48px; background: #111827; color: #f3f4f6; padding: 12px; }
    .chip-link { display: inline-block; border: 1px solid #374151; border-radius: 9999px; padding: 4px 12px; color: #f3f4f6; text-decoration: none; }
  </style>
</head>
<body>
  <main>
    <h1 style="font-size:32px;margin:0 0 12px;">Tailwind v4 OKLCH &amp; Disclosure Probe</h1>
    <button type="button" class="pill-btn">All (60)</button>
    <p class="low-contrast-oklch">Genuine gray-500 contrast fail on dark canvas</p>
    <div class="card">
      <p class="clamp2">Line one text that is long enough to wrap onto line two and line three and line four and line five so Range rects extend past the two-line clamp box.</p>
      <p style="margin-top:8px;font-size:14px;">Read series →</p>
    </div>
    <div class="spacer"></div>
    <div class="card">
      <details class="card">
        <summary style="cursor:pointer;">FAQ Question</summary>
        <div style="padding-top:12px;">
          <p style="margin:0 0 8px;">FAQ answer body that extends below viewport fold when opened.</p>
          <a href="#top" class="chip-link">Browse Topics</a>
        </div>
      </details>
    </div>
  </main>
  <div class="fixed-banner">Language banner</div>
</body>
</html>`;

    const report = await engine.verify({
      url: `${baseUrl}/`,
      viewports: ["1280x800"],
    });

    // 1. oklch(0.511 0.262 276.966) indigo-600 + white must NOT falsely fail contrast
    expect(
      report.violations.some(
        (v) => v.code === "COMPUTED_CONTRAST_FAIL" && v.target.textPreview === "All (60)"
      )
    ).toBe(false);

    // 2. oklch(0.551 0.027 264.364) gray-500 on #030712 MUST accurately fail contrast (~4.16 < 4.5)
    const realOklchFail = report.violations.find(
      (v) =>
        v.code === "COMPUTED_CONTRAST_FAIL" &&
        v.target.textPreview?.includes("Genuine gray-500")
    );
    expect(realOklchFail).toBeDefined();
    expect(Number(realOklchFail!.measured["ratio"])).toBeGreaterThan(3.5);
    expect(Number(realOklchFail!.measured["ratio"])).toBeLessThan(4.5);

    // 3. Zero false positives for line-clamp overlap, in-flow <details> clip/occlusion, or pill link card nesting
    expect(report.violations.filter((v) => v.code === "ELEMENT_OVERLAP")).toEqual([]);
    expect(report.violations.filter((v) => v.code === "VIEWPORT_CLIPPING")).toEqual([]);
    expect(report.violations.filter((v) => v.code === "OVERLAY_OCCLUDED")).toEqual([]);
    expect(report.violations.filter((v) => v.code === "DEEP_CARD_NESTING")).toEqual([]);
  }, 20000);

  test("follows local @import CSS, parses @theme static/reference tokens, classifies custom --text-* typeScale, and handles cn(buttonVariants()), line-clamp-2, content-center, and dynamic style", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-p12-tw4-modular-"));
    try {
      writeFileSync(
        join(tmp, "tokens.css"),
        `@theme {
  --palette-gray-500: #7a8097;
  --color-gray-500: var(--palette-gray-500);
}
@theme inline reference {
  --color-background: var(--color-background);
}
@theme static {
  --text-heading: 24px;
  --text-heading--line-height: 1.5;
  --text-body: 16px;
  --text-ui: 16px;
}
:root {
  --color-background: #0c1020;
  --color-foreground: #f5f6f8;
}
html.light {
  --color-background: #ffffff;
  --color-foreground: #111629;
}
`
      );
      writeFileSync(
        join(tmp, "app.css"),
        `@import "tailwindcss";
@import "./tokens.css";
`
      );
      const tsxPath = join(tmp, "ModernTw4.tsx");
      writeFileSync(
        tsxPath,
        `import { cn } from "./utils";
declare function buttonVariants(o: Record<string, string>): string;
export function ModernTw4({ style }: { style: Record<string, string> }) {
  const badge = <span className="min-w-0 truncate text-ui">Standalone</span>;
  return (
    <div>
      <h2 className="text-heading text-foreground">Heading</h2>
      <p className="text-body text-muted-foreground">Body copy</p>
      <a href="/" className={cn(buttonVariants({ variant: "outline" }), "mt-4 justify-between")}>
        Action
      </a>
      <details>
        <summary className="min-h-12 content-center">Block align-content</summary>
        <span className="mt-1 line-clamp-2">Clamped inline blockified</span>
      </details>
      <div style={style} className="layer-modal">Dynamic inline style</div>
      {badge}
      {/* Real bugs that MUST still be caught */}
      <button type="button" className="block flex justify-center">Conflict</button>
      <nav className="mt-16 gap-4"><a href="/">Prev</a></nav>
    </div>
  );
}`
      );

      const contract = await parseContractBoundary({ themeCssPath: join(tmp, "app.css") });
      expect(contract.visual.defaultTheme).toBe("dark");
      expect(contract.visual.typeScale["heading"]?.fontSizePx).toBe(24);
      expect(contract.visual.typeScale["body"]?.fontSizePx).toBe(16);
      expect(contract.visual.typeScale["heading--line-height"]).toBeUndefined();
      expect(contract.visual.surfaces["canvas"]?.["dark"]?.raw).toBe("#0c1020");
      expect(contract.visual.surfaces["canvas"]?.["light"]?.raw).toBe("#ffffff");

      const res = runStaticCheck({ contract, files: [tsxPath], cwd: tmp });
      const nonInteraction = res.diagnostics.filter((d) => d.code !== "MISSING_INTERACTION_STATE");
      expect(nonInteraction.length).toBe(2);
      expect(nonInteraction.some((d) => d.code === "CONFLICTING_UTILITY" && d.message.includes('"block"'))).toBe(true);
      expect(nonInteraction.some((d) => d.code === "INVALID_CSS_INERT_PROP" && d.message.includes('"gap-4"'))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("imports unprefixed semantic CSS variables (painting-history pattern), avoids false inert errors on custom .layer-chip/.gap classes, and survives full-page navigation during oracle probe", async () => {
    const vanillaCss = `
:root {
  color-scheme: dark;
  --gray-100: #eceef3;
  --gray-400: #a2a8c0;
  --gray-700: #262c42;
  --gray-800: #171c30;
  --gray-950: #0c1020;
  --accent-300: #a9b1ff;
  --accent-700: #4b53cf;
  --bg: var(--gray-950);
  --surface: var(--gray-800);
  --border: var(--gray-700);
  --text: var(--gray-100);
  --muted: var(--gray-400);
  --accent: var(--accent-300);
  --accent-ink: var(--gray-950);
  --space-1: 4px;
  --space-4: 16px;
}
html.light {
  --bg: #f5f6f8;
  --surface: #ffffff;
  --border: #e1e4eb;
  --text: #0c1020;
  --muted: #565d75;
  --accent: var(--accent-700);
  --accent-ink: #ffffff;
}
`;
    const imp = await importDesignTokens({ content: vanillaCss, format: "css-vars" });
    expect(imp.compiled.visual.defaultTheme).toBe("dark");
    expect(imp.compiled.visual.surfaces["canvas"]?.["dark"]?.raw).toBe("#0c1020");
    expect(imp.compiled.visual.surfaces["canvas"]?.["light"]?.raw).toBe("#f5f6f8");
    expect(imp.compiled.visual.inks["on-accent"]?.["light"]?.raw).toBe("#ffffff");
    expect(imp.compiled.visual.space["4"]).toBe(16);
    expect(imp.matrixAudit.failingRoles).toEqual([]);

    const tmp = mkdtempSync(join(tmpdir(), "kiku-p12-customcss-"));
    try {
      const f = join(tmp, "CustomCss.tsx");
      writeFileSync(
        f,
        `export function CustomCss() {
  return (
    <div className="gap">
      <span className="layer-chip">Layer label</span>
      <span className="layer-h">Heading</span>
    </div>
  );
}`
      );
      const res = runStaticCheck({ contract: imp.compiled, files: [f], cwd: tmp });
      expect(res.diagnostics.filter((d) => d.code === "INVALID_CSS_INERT_PROP")).toEqual([]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }

    // Chromium oracle survives full-page navigation on widget click, ignores overflow:visible CJK overhang,
    // ignores aria-hidden decorative tickers, and hides nested <details><summary> inside closed outer <details>.
    servedHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    body { margin: 0; padding: 24px; background: #0c1020; color: #eceef3; font-family: sans-serif; }
    .cjk-head { font-size: 32px; line-height: 1.2; overflow: visible; }
    .ticker { width: 80px; height: 20px; overflow: hidden; white-space: nowrap; }
  </style>
</head>
<body>
  <main>
    <h1 class="cjk-head">チームの毎日を、少し軽く。</h1>
    <div aria-hidden="true" class="ticker">¥12,000 ¥24,000 ¥36,000 decorative ticker</div>
    <a href="/navigated-page" role="button" aria-expanded="false" style="display:inline-flex;min-height:44px;align-items:center;color:#a9b1ff;">Navigate trigger</a>
    <details>
      <summary style="min-height:44px;cursor:pointer;">Outer closed</summary>
      <div>
        <details>
          <summary>Nested hidden summary</summary>
          <p>Nested body</p>
        </details>
      </div>
    </details>
  </main>
</body>
</html>`;

    const report = await engine.verify({
      url: `${baseUrl}/`,
      viewports: ["1280x800"],
      contract: imp.compiled,
    });
    expect(report.violations.filter((v) => v.code === "TEXT_OVERFLOW_CLIP")).toEqual([]);
    expect(report.violations.filter((v) => v.code === "ELEMENT_OVERLAP")).toEqual([]);
  }, 20000);

  test("recognizes SVG child-shape focus indicators and parent :has(:focus-visible) rings while still catching truly invisible focus rings", async () => {
    servedHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    body { margin: 0; padding: 24px; background: #0c1020; color: #eceef3; font-family: sans-serif; }
    .rx-node a:focus-visible { outline: none; }
    .rx-node a:focus-visible .rx-box { stroke: #a9b1ff; stroke-width: 3px; }
    .dead-svg a:focus-visible { outline: none; }
    .seg-label { display: inline-flex; align-items: center; gap: 8px; padding: 10px 14px; border: 1px solid #3c4257; border-radius: 8px; }
    .seg-label:has(input:focus-visible) { outline: 2px solid #a9b1ff; outline-offset: 2px; }
    .seg-label input:focus-visible { outline: none; }
  </style>
</head>
<body>
  <main>
    <h1 style="font-size:32px;margin:0 0 16px;">SVG and wrapper focus indicator test</h1>
    <svg width="360" height="80" viewBox="0 0 360 80">
      <g class="rx-node">
        <a href="#good-svg">
          <rect class="rx-box" x="4" y="4" width="150" height="44" rx="6" fill="#171c30" stroke="#3c4257" stroke-width="1"></rect>
          <text x="16" y="30" fill="#eceef3" font-size="14">Good SVG Link</text>
        </a>
      </g>
      <g class="dead-svg">
        <a href="#bad-svg">
          <rect x="180" y="4" width="150" height="44" rx="6" fill="#171c30" stroke="#3c4257" stroke-width="1"></rect>
          <text x="192" y="30" fill="#eceef3" font-size="14">Broken SVG Link</text>
        </a>
      </g>
    </svg>
    <div style="margin-top:16px;">
      <label class="seg-label">
        <input type="radio" name="mode" value="a" />
        <span>Parent-ring radio</span>
      </label>
    </div>
  </main>
</body>
</html>`;

    const report = await engine.verify({
      url: `${baseUrl}/`,
      viewports: ["1280x800"],
    });
    const focusFails = report.violations.filter((v) => v.code === "FOCUS_RING_INVISIBLE");
    expect(focusFails.some((v) => v.target.textPreview?.includes("Good SVG Link"))).toBe(false);
    expect(focusFails.some((v) => v.target.selector.includes("input"))).toBe(false);
    expect(focusFails.some((v) => v.target.textPreview?.includes("Broken SVG Link"))).toBe(true);
  }, 20000);
});
