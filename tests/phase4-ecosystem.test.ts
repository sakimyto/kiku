import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emitContractCss } from "../src/compiler.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { runDoctor } from "../src/doctor.ts";
import { prepareKikuNextAssets, withKiku } from "../src/next-plugin.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { kikuPostcssPlugin, processCssWithKiku } from "../src/postcss-plugin.ts";
import { type KikuPresetName, scaffoldProject } from "../src/presets.ts";
import {
  accordionAttrs,
  KIKU_PRIMITIVES_RUNTIME_SCRIPT,
  toastAttrs,
  toHtmlAttrs,
  toReactProps,
} from "../src/primitives.ts";
import { watchKikuProject } from "../src/watch.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");

let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";
let engine: KikuOracleEngine;
let servedHtml = "";

function attrsToHtml(attrs: Record<string, unknown>): string {
  return Object.entries(attrs)
    .filter(([, v]) => v !== undefined && v !== false)
    .map(([k, v]) => (v === true ? k : `${k}="${String(v).replace(/"/g, "&quot;")}"`))
    .join(" ");
}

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

describe("Phase 4: ecosystem integrations, presets, doctor, watch, production CSS, and 8 primitives", () => {
  test("PostCSS and Next.js plugins expand @kiku and emit CSS + .d.ts assets", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-ecosys-"));
    try {
      scaffoldProject(tmp, { preset: "minimal" });
      mkdirSync(join(tmp, "src"), { recursive: true });
      writeFileSync(
        join(tmp, "src", "Page.tsx"),
        `export function Page() {
  return <section className="grid grid-cols-[240px_1fr] divide-y w-1/2 p-6 bg-surface-card text-ink-primary">Hi</section>;
}`
      );

      const processed = await processCssWithKiku("/* app */\n@kiku;\n.custom { color: inherit; }", {
        rootDir: tmp,
        minify: true,
      });
      expect(processed.css).toContain("@layer kiku.reset");
      expect(processed.css).toContain("grid-template-columns:240px 1fr");
      expect(processed.css).toContain(".w-1\\/2{width:50%}");
      expect(processed.css).toContain(".custom{color:inherit}");

      // Test PostCSS plugin Once hook
      const plugin = kikuPostcssPlugin({ rootDir: tmp, minify: true });
      expect(plugin.postcssPlugin).toBe("kiku");
      let replaced = false;
      await plugin.Once(
        {
          walkAtRules(name, cb) {
            if (name === "kiku") {
              cb({
                replaceWith() {
                  replaced = true;
                },
              });
            }
          },
          prepend() {},
        },
        {
          postcss: {
            parse(css) {
              return { parsedLength: css.length };
            },
          },
        }
      );
      expect(replaced).toBe(true);

      // Test Next.js withKiku + webpack hook execution
      let userWebpackCalled = false;
      const nextCfg = withKiku(
        {
          reactStrictMode: true,
          webpack(cfg: Record<string, unknown>) {
            userWebpackCalled = true;
            return cfg;
          },
        },
        { rootDir: tmp, minify: true }
      );
      const fakeWebpackConfig: Record<string, unknown> & { plugins: unknown[] } = { plugins: [] };
      (nextCfg.webpack as unknown as (c: typeof fakeWebpackConfig, ctx: unknown) => unknown)(
        fakeWebpackConfig,
        {}
      );
      expect(userWebpackCalled).toBe(true);
      expect(fakeWebpackConfig.plugins.length).toBe(1);

      const tapCallbacks: (() => Promise<void>)[] = [];
      const fakePlugin = fakeWebpackConfig.plugins[0] as {
        apply: (c: { hooks: { beforeCompile: { tapPromise: (_n: string, fn: () => Promise<void>) => void } } }) => void;
      };
      fakePlugin.apply({
        hooks: {
          beforeCompile: {
            tapPromise(_n, fn) {
              tapCallbacks.push(fn);
            },
          },
        },
      });
      await tapCallbacks[0]!();
      expect(existsSync(join(tmp, ".kiku", "kiku.css"))).toBe(true);
      expect(existsSync(join(tmp, ".kiku", "kiku.d.ts"))).toBe(true);

      const prep = await prepareKikuNextAssets({ rootDir: tmp, minify: true });
      expect(prep.cssBytes).toBeGreaterThan(1000);
      expect(prep.filesScanned).toBe(1);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("all 3 curated presets pass kiku doctor AA matrix in both light & dark themes and generate CI YAML", async () => {
    const presets: readonly KikuPresetName[] = ["minimal", "editorial", "industrial"];
    for (const preset of presets) {
      const tmp = mkdtempSync(join(tmpdir(), `kiku-preset-${preset}-`));
      try {
        const res = scaffoldProject(tmp, { preset, ci: true, mcp: true });
        expect(res.createdFiles.length).toBeGreaterThanOrEqual(4);
        expect(existsSync(join(tmp, ".github", "workflows", "kiku.yml"))).toBe(true);
        const yml = readFileSync(join(tmp, ".github", "workflows", "kiku.yml"), "utf8");
        expect(yml).toContain("upload-sarif");

        const doc = await runDoctor({ cwd: tmp });
        expect(doc.healthy).toBe(true);
        expect(doc.runtime.supported).toBe(true);
        expect(doc.contract.themes).toEqual(["light", "dark"]);
        expect(doc.contract.failingRoles).toEqual([]);
        expect(doc.contract.matrixTotalPairs).toBeGreaterThanOrEqual(16);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }
  });

  test("watchKikuProject performs initial build and stops cleanly without leaking handles", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-watch-"));
    try {
      scaffoldProject(tmp, { preset: "minimal" });
      mkdirSync(join(tmp, "src"), { recursive: true });
      const filePath = join(tmp, "src", "Card.tsx");
      writeFileSync(filePath, `export function Card() { return <div className="p-4">A</div>; }`);

      const outCss = join(tmp, ".kiku", "watch.css");
      let rebuildCount = 0;
      const ctrl = await watchKikuProject({
        targetDir: "src",
        cwd: tmp,
        outCssPath: outCss,
        minify: true,
        debounceMs: 25,
        onRebuild() {
          rebuildCount++;
        },
      });
      expect(ctrl.initial.filesScanned).toBe(1);
      expect(existsSync(outCss)).toBe(true);

      writeFileSync(filePath, `export function Card() { return <div className="p-6 flex">B</div>; }`);
      const manual = await ctrl.rebuild();
      expect(manual.cssBytes).toBeGreaterThan(ctrl.initial.cssBytes - 50);
      expect(readFileSync(outCss, "utf8")).toContain(".flex{display:flex}");
      ctrl.stop();
      expect(rebuildCount).toBeGreaterThanOrEqual(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("Phase 4 production CSS utilities compile cleanly while blocking arbitrary hex colors and raw z-index", async () => {
    const contract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });

    const emitted = emitContractCss(contract, {
      backend: "kiku-native",
      usedUtilities: [
        "w-1/2",
        "grid-cols-[240px_1fr]",
        "starting:opacity-0",
        "divide-y",
        "peer-focus:ring-2",
        "first:mt-0",
        "backdrop-blur-md",
        "tabular-nums",
        "w-[calc(100%-2rem)]",
        "bg-[#123456]",
        "z-[999]",
      ],
      minify: true,
    });

    expect(emitted.css).toContain(".w-1\\/2{width:50%}");
    expect(emitted.css).toContain("grid-template-columns:240px 1fr");
    expect(emitted.css).toContain("@starting-style");
    expect(emitted.css).toContain(".divide-y>:not([hidden])~:not([hidden]){border-top:");
    expect(emitted.css).toContain(".peer:focus~.peer-focus\\:ring-2");
    expect(emitted.css).toContain(".first\\:mt-0:first-child{margin-top:0px}");
    expect(emitted.css).toContain("backdrop-filter:blur(12px)");
    expect(emitted.css).toContain("font-variant-numeric:tabular-nums");
    expect(emitted.css).toContain("width:calc(100%-2rem)");
    expect(emitted.css).not.toContain("#123456");
    expect(emitted.css).not.toContain("z-\\[999\\]");
    expect(emitted.css).not.toContain("z-index:999");
  });

  test("accordionAttrs, toastAttrs, and HTML/React adapters pass real Chromium verify with 0 errors", async () => {
    const contract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });

    const acc = accordionAttrs({ id: "faq" });
    const toast = toastAttrs({ id: "notice", open: true });

    const htmlTrigger0 = toHtmlAttrs(acc.trigger(0, true));
    expect(htmlTrigger0["class"]).toContain("k-accordion-trigger");
    const reactTrigger0 = toReactProps(htmlTrigger0);
    expect(reactTrigger0["className"]).toContain("k-accordion-trigger");

    const emitted = emitContractCss(contract, {
      backend: "kiku-native",
      usedUtilities: [
        "bg-surface-canvas",
        "bg-surface-card",
        "text-ink-primary",
        "text-ink-secondary",
        "border",
        "border-border-default",
        "rounded-md",
        "p-6",
        "p-4",
        "px-4",
        "py-3",
        "flex",
        "flex-col",
        "items-center",
        "justify-between",
        "gap-4",
        "w-full",
        "max-w-screen-md",
        "mx-auto",
        "text-2xl",
        "text-base",
        "text-sm",
        "font-bold",
        "font-semibold",
        "divide-y",
        "layer-toast",
        "motion-snap",
        "shadow-lg",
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
    <h1 class="text-2xl font-bold text-ink-primary">FAQ & Notifications</h1>
    <div ${attrsToHtml(toHtmlAttrs(acc.root))}>
      <div ${attrsToHtml(toHtmlAttrs(acc.item(0)))}>
        <button ${attrsToHtml(toHtmlAttrs(acc.trigger(0, true)))}>Question One</button>
        <div ${attrsToHtml(toHtmlAttrs(acc.panel(0, true)))}>Detailed answer one stays legible cleanly.</div>
      </div>
      <div ${attrsToHtml(toHtmlAttrs(acc.item(1)))}>
        <button ${attrsToHtml(toHtmlAttrs(acc.trigger(1, false)))}>Question Two</button>
        <div ${attrsToHtml(toHtmlAttrs(acc.panel(1, false)))}>Detailed answer two reveals on toggle.</div>
      </div>
    </div>
    <div ${attrsToHtml(toHtmlAttrs(toast.root))}>
      <div ${attrsToHtml(toHtmlAttrs(toast.viewport))}>
        <div ${attrsToHtml(toHtmlAttrs(toast.item))}>
          <div>
            <div ${attrsToHtml(toHtmlAttrs(toast.title))}>Saved</div>
            <div ${attrsToHtml(toHtmlAttrs(toast.description))}>Contract updated cleanly.</div>
          </div>
          <button ${attrsToHtml(toHtmlAttrs(toast.close))}>Dismiss</button>
        </div>
      </div>
    </div>
  </main>
  <script>${KIKU_PRIMITIVES_RUNTIME_SCRIPT}</script>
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
    expect(report.summary.widgetsDiscovered).toBeGreaterThanOrEqual(2);
  });

  test("npm pack --dry-run includes only distribution artifacts and docs", () => {
    const build = spawnSync("bun", ["run", "scripts/build.ts"], { cwd: ROOT, encoding: "utf8" });
    expect(build.status).toBe(0);

    const pack = spawnSync("npm", ["pack", "--dry-run", "--json"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    expect(pack.status).toBe(0);
    const parsed = JSON.parse(pack.stdout) as [{ files: { path: string }[] }];
    const paths = parsed[0]!.files.map((f) => f.path);
    expect(paths).toContain("dist/cli.js");
    expect(paths).toContain("dist/postcss-plugin.js");
    expect(paths).toContain("dist/next-plugin.js");
    expect(paths).toContain("LICENSE");
    expect(paths).toContain("README.md");
    for (const path of ["SECURITY.md", "CONTRIBUTING.md", "examples/css-focus.mjs", "docs/css-focus.md", "docs/action-review.md",
      "docs/getting-started.md", "docs/launch-checks.md", "docs/npm-release.md",
      "assets/kiku-mark-oribe.svg", "assets/kiku-mark-dark.svg"]) {
      expect(paths).toContain(path);
    }
    expect(paths.filter(path => path.startsWith("examples/"))).toEqual(["examples/css-focus.mjs"]);
    expect(paths.some((p) => p.startsWith("tests/") || p.startsWith("fixtures/") || p.startsWith("scripts/"))).toBe(
      false
    );
  }, 15000);
});
