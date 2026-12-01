import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { emitContractCss, LAYER_ORDER, transformSource } from "../src/compiler.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { KikuOracleEngine } from "../src/oracle.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");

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

describe("kiku orthogonal @layer compiler & AST transform", () => {
  test("scope contains token and color-scheme declarations in all theme modes", async () => {
    for (const themeSwitchStrategy of ["media", "data-theme", "class"] as const) {
      const contract = await parseContractBoundary({ contractInput: {
        themeSwitchStrategy, surfaces: { card: { light: "#fff", dark: "#111", "high-contrast": "#000" } },
      } });
      const scoped = emitContractCss(contract, { scope: ".kiku-pilot" }).css;
      const global = emitContractCss(contract).css;
      expect(scoped).not.toContain(":root");
      expect(scoped).toContain(".kiku-pilot");
      expect(global).toContain(":root");
      const tokenLayer = scoped.split("@layer kiku.tokens {")[1]!.split("@layer")[0]!;
      const selectors = [...tokenLayer.matchAll(/^ *([^@\s].*?) \{\s*\n/gm)].map(match => match[1]);
      expect(selectors.length).toBeGreaterThan(1);
      expect(selectors.every(selector => selector!.includes(".kiku-pilot"))).toBe(true);
      expect(tokenLayer).toContain("color-scheme: dark");
    }
  });

  test("folds static literal kiku() calls to 0-byte strings, rewrites dynamic variants to __kikuLookup, and injects dev-only data-kiku-src", async () => {
    const contract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });

    const source = `import { kiku } from "kiku/ui";
export function Demo({ danger }: { danger: boolean }) {
  return (
    <div className="flex gap-4 p-6">
      <button className={kiku("button", { variant: "primary", size: "md" }, "md:w-auto")}>
        Static
      </button>
      <button className={kiku("button", { variant: danger ? "ghost" : "primary" }, "w-full")}>
        Dynamic
      </button>
    </div>
  );
}`;

    const prod = transformSource(source, join(ROOT, "Demo.tsx"), contract, {
      devInstrumentation: false,
      cwd: ROOT,
    });
    expect(prod.staticFolds).toBe(1);
    expect(prod.dynamicLookups).toBe(1);
    expect(prod.instrumentedElements).toBe(0);
    expect(prod.code).toContain('"k-button k-button--variant-primary k-button--size-md md:w-auto"');
    expect(prod.code).toContain('__kikuLookup("button"');
    expect(prod.code).toContain('import { kiku, __kikuLookup } from "kiku/ui";');
    const scoped = transformSource(source.replace('"kiku/ui"', '"@sakimyto/kiku/ui"'), join(ROOT, "Demo.tsx"), contract);
    expect(scoped.code).toContain('import { kiku, __kikuLookup } from "@sakimyto/kiku/ui";');
    const noImport = transformSource(source.slice(source.indexOf("\n") + 1), join(ROOT, "Demo.tsx"), contract);
    expect(noImport.code).toContain('import { __kikuLookup } from "@sakimyto/kiku/ui";');
    expect(prod.code).not.toContain("data-kiku-src");
    expect(prod.usedUtilities).toContain("md:w-auto");
    expect(prod.usedUtilities).toContain("flex");

    const dev = transformSource(source, join(ROOT, "Demo.tsx"), contract, {
      devInstrumentation: true,
      cwd: ROOT,
    });
    expect(dev.instrumentedElements).toBe(3);
    expect(dev.code).toContain('data-kiku-src="Demo.tsx:');
  });

  test("emits 7-layer kiku-native standalone CSS and renders in real Chromium with passing kiku verify", async () => {
    const contract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });

    const emitted = emitContractCss(contract, {
      backend: "kiku-native",
      usedUtilities: ["bg-surface-canvas", "text-ink-primary", "flex", "gap-4", "p-6", "md:w-auto"],
    });

    expect(emitted.css).toContain(`@layer ${LAYER_ORDER.join(", ")};`);
    expect(emitted.css).toContain("--kiku-surface-accent: #1d4ed8;");
    expect(emitted.css).toContain(".k-button--variant-primary");
    expect(emitted.css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(emitted.css).toContain(".md\\:w-auto");
    expect(emitted.emittedRoleRules).toBeGreaterThanOrEqual(3);
    expect(emitted.emittedLayoutRules).toBeGreaterThanOrEqual(5);

    // Load generated standalone CSS (no Tailwind at all!) into Chromium and verify real layout + colors
    servedHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <style>${emitted.css}</style>
</head>
<body class="bg-surface-canvas text-ink-primary">
  <main class="flex gap-4 p-6">
    <button style="min-height:44px;border:none;" class="k-button k-button--variant-primary k-button--size-md md:w-auto">
      Standalone CSS Button
    </button>
  </main>
</body>
</html>`;

    const report = await engine.verify({
      url: `${baseUrl}/`,
      viewports: ["1280x800", "375x812"],
      contract,
    });

    expect(report.summary.passed).toBe(true);
    expect(report.violations.filter((v) => v.severity === "error")).toEqual([]);
  });

  test("emits container queries (@container/@md:), grid-cols, dark: variants, and multi-pseudo selectors", async () => {
    const contract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });

    const emitted = emitContractCss(contract, {
      backend: "kiku-native",
      usedUtilities: [
        "@container",
        "@md:grid-cols-2",
        "grid-cols-1",
        "dark:bg-surface-card",
        "hover:focus-visible:outline-2",
        "shadow-md",
        "-top-2",
      ],
    });

    expect(emitted.css).toContain("container-type: inline-size;");
    expect(emitted.css).toContain("@container (min-width: 28rem)");
    expect(emitted.css).toContain("grid-template-columns: repeat(2, minmax(0, 1fr));");
    expect(emitted.css).toContain(".dark .dark\\:bg-surface-card");
    expect(emitted.css).toContain(":hover:focus-visible");
    expect(emitted.css).toContain("top: -8px;");
  });
});
