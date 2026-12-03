import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { applyStaticFixes } from "../src/autofix.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { formatFiles } from "../src/format-classes.ts";
import { resolveProjectSources } from "../src/project-sources.ts";
import { collectSources } from "../src/source-walker.ts";
import { kikuVitePlugin, RESOLVED_VIRTUAL_CSS_ID } from "../src/vite-plugin.ts";
import { watchKikuProject } from "../src/watch.ts";

let cwd: string;
beforeEach(() => { cwd = mkdtempSync(join(tmpdir(), "kiku r3 ")); });
afterEach(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 5 }));
const path = (name: string) => join(cwd, name);
const put = (name: string, text: string) => writeFileSync(path(name), text);
function linkDir(source: string, alias: string) {
  symlinkSync(path(source), path(alias), "junction");
}

test("CI exercises the packed CLI and native suites on each supported runner", () => {
  const workflow = Bun.YAML.parse(readFileSync(join(import.meta.dir, "../.github/workflows/ci.yml"), "utf8")) as {
    jobs: Record<string, { strategy: unknown; steps: { uses?: string; run?: string }[] }>;
  };
  const smoke = workflow.jobs["consumer-smoke"]!;
  expect(smoke.strategy).toEqual({ "fail-fast": false, matrix: { include: [
    { os: "ubuntu-latest", node: 20 }, { os: "ubuntu-latest", node: 22 }, { os: "ubuntu-latest", node: 24 },
    { os: "windows-latest", node: 22 }, { os: "macos-latest", node: 20 },
  ] } });
  expect(smoke.steps.map(step => step.run)).toContain("node scripts/consumer-smoke.mjs");
  const native = workflow.jobs["xplat-native"]!;
  expect(native.strategy).toEqual({ "fail-fast": false, matrix: { os: ["windows-latest", "macos-latest"] } });
  for (const job of [smoke, native]) {
    expect(job.steps.map(step => step.run)).toContain("bun run build");
    for (const step of job.steps) if (step.uses) expect(step.uses).toMatch(/@[a-f0-9]{40}$/);
  }
});

test("Vite uses one CSS contribution for scan, aliased transform, HMR and deleted paths", async () => {
  mkdirSync(path("src"));
  linkDir("src", "alias");
  const source = (cls: string) => '<main class="' + cls + '"></main>';
  put("src/app.html", source("mt-12"));
  const plugin = kikuVitePlugin({ backend: "kiku-native", srcDir: "src" });
  plugin.configResolved({ command: "serve", root: cwd });
  await plugin.buildStart();
  const css = () => plugin.load(RESOLVED_VIRTUAL_CSS_ID);
  expect(await css()).toContain(".mt-12 {");
  const alias = path("alias/app.html").replaceAll("\\", "/");
  await plugin.transform(source("p-24"), alias + "?v=1");
  expect(await css()).not.toContain(".mt-12 {");
  expect(await css()).toContain(".p-24 {");
  put("alias/app.html", source("p-12"));
  plugin.handleHotUpdate({ file: alias });
  expect(await css()).not.toContain(".p-24 {");
  expect(await css()).toContain(".p-12 {");
  rmSync(path("alias"), { recursive: true });
  rmSync(path("src/app.html"));
  await plugin.watchChange(alias, { event: "delete" });
  expect(await css()).not.toContain(".p-12 {");
});

test("fmt preflights the explicit target and permits read-only traversal", () => {
  mkdirSync(path("src"));
  mkdirSync(path("shared"));
  linkDir("shared", "src/external");
  const html = '<main class="p-4 grid"></main>';
  put("src/a.html", html);
  put("shared/app.html", html);
  const files = collectSources([path("src")]);
  expect(formatFiles({ files, cwd, write: false }).filesChanged).toBe(2);
  expect(() => formatFiles({ files, cwd, write: true })).toThrow("outside target");
  expect(readFileSync(path("shared/app.html"), "utf8")).toBe(html);
  expect(readFileSync(path("src/a.html"), "utf8")).toBe(html);
});

test("project root discovery recognizes aliases to cwd", () => {
  mkdirSync(path("src"));
  mkdirSync(path("elsewhere"));
  put("src/app.css", '@import "tailwindcss";');
  put("elsewhere/other.css", '@import "tailwindcss";');
  linkDir(".", "alias");
  expect(resolveProjectSources({ cwd, target: "alias" }).themeCssPath).toBe(path("alias/src/app.css"));
});

test("autofix resolves nested relative diagnostics and preserves CRLF", async () => {
  mkdirSync(path("src"));
  const file = path("src/app.html");
  const html = '<main>\r\n<div class="z-20"></div>\r\n</main>\r\n';
  writeFileSync(file, html);
  const result = applyStaticFixes({
    files: [file], cwd, write: true, contract: await parseContractBoundary({}),
    diagnostics: [{ file: "src/app.html", line: 2, col: 1, severity: "error", code: "RAW_ZINDEX_FORBIDDEN", message: 'Raw z-index "z-20"' }],
  });
  expect(result.fixesApplied).toBe(1);
  expect(readFileSync(file, "utf8")).toBe(html.replace("z-20", "layer-sticky"));
});

for (const runtime of ["bun", "node"]) {
  test(runtime + " reloads transitive CJS and resolves file URLs and encoded relative imports", () => {
    put("nested.cjs", "module.exports = { color: '#112233' };");
    put("value.cjs", "module.exports = require('./nested.cjs');");
    put("my tokens.mjs", 'export default "#123456";');
    put("file helper.mjs", 'export default "#445566";');
    put("kiku.contract.ts", [
      'import token from "./my%20tokens.mjs";',
      'import other from ' + JSON.stringify(pathToFileURL(path("file helper.mjs")).href) + ';',
      'import cjs from "./value.cjs";',
      'export default {surfaces:{canvas: cjs.color, token, other}};',
    ].join("\n"));
    const loader = pathToFileURL(join(import.meta.dir, "../dist/contract.js")).href;
    const script = [
      'import { getContractDependencies, parseContractBoundary } from ' + JSON.stringify(loader) + ';',
      'import assert from "node:assert/strict"; import { realpathSync, writeFileSync } from "node:fs";',
      'for (const color of ["#778899", "#aabbcc"]) {',
      'writeFileSync("nested.cjs", "module.exports = " + JSON.stringify({color, interface: "strict-ok", public: 1}));',
      'const {visual} = await parseContractBoundary({contractPath:"kiku.contract.ts"});',
      'assert.equal(visual.surfaces.token.light.raw, "#123456");',
      'assert.equal(visual.surfaces.other.light.raw, "#445566");',
      'assert.equal(visual.surfaces.canvas.light.raw, color);',
      'assert.ok(getContractDependencies("kiku.contract.ts").includes(realpathSync("nested.cjs"))); }',
    ].join("\n");
    execFileSync(runtime === "bun" ? process.execPath : "node", ["--input-type=module", "-e", script], { cwd });
  });
}

test("Vite invalidates callers on helper edit, preserves external transformed modules, and drops old target when a symlink retargets", async () => {
  mkdirSync(path("src"), { recursive: true });
  mkdirSync(path("shared"), { recursive: true });
  put("src/theme.ts", 'export const base = "mt-12";');
  put("src/page.tsx", 'import { base } from "./theme"; export const P = () => <div className={base} />;');
  put("shared/Widget.tsx", 'export const W = () => <aside className="p-20" />;');
  put("old.html", '<div class="p-14"></div>');
  put("new.html", '<div class="p-24"></div>');
  if (process.platform !== "win32") symlinkSync(path("old.html"), path("src/alias.html"));
  const plugin = kikuVitePlugin({ backend: "kiku-native", srcDir: "src" });
  plugin.configResolved?.({ command: "serve", root: cwd } as never);
  await plugin.buildStart?.();
  await plugin.transform?.('export const W = () => <aside className="p-20" />;', path("shared/Widget.tsx"));
  let css = await plugin.load?.(RESOLVED_VIRTUAL_CSS_ID) ?? "";
  expect(css).toContain(".mt-12 {");
  expect(css).toContain(".p-20 {");
  if (process.platform !== "win32") expect(css).toContain(".p-14 {");

  put("src/theme.ts", 'export const base = "mt-24";');
  await plugin.watchChange?.(path("src/theme.ts"), { event: "update" });
  await plugin.transform?.('export const base = "mt-24";', path("src/theme.ts"));
  css = await plugin.load?.(RESOLVED_VIRTUAL_CSS_ID) ?? "";
  expect(css).toContain(".mt-24 {");
  expect(css).toContain(".p-20 {");
  expect(css).not.toContain(".mt-12 {");

  if (process.platform !== "win32") {
    rmSync(path("src/alias.html"));
    symlinkSync(path("new.html"), path("src/alias.html"));
    plugin.handleHotUpdate?.({ file: path("src/alias.html"), modules: [], server: { moduleGraph: { getModuleById: () => undefined, invalidateModule() {} } } } as never);
    await plugin.transform?.('<div class="p-24"></div>', path("src/alias.html"));
    css = await plugin.load?.(RESOLVED_VIRTUAL_CSS_ID) ?? "";
    expect(css).toContain(".p-24 {");
    expect(css).not.toContain(".p-14 {");
  }
});

test("watch rebuilds when tsconfig paths change", async () => {
  mkdirSync(path("src"), { recursive: true });
  put("src/a.ts", 'export const box = "mt-12";');
  put("src/b.ts", 'export const box = "mt-24";');
  put("src/view.tsx", 'import { box } from "#theme"; export const View = () => <div className={box} />;');
  put("tsconfig.json", JSON.stringify({ compilerOptions: { paths: { "#theme": ["./src/a.ts"] } } }));
  const ctl = await watchKikuProject({ cwd, targetDir: "src", outCssPath: "out.css", debounceMs: 20 });
  async function waitFor(assertion: (css: string) => boolean) {
    const deadline = Date.now() + 4000;
    while (!assertion(readFileSync(path("out.css"), "utf8"))) {
      if (Date.now() > deadline) throw new Error("Timed out waiting for tsconfig watch rebuild");
      await Bun.sleep(25);
    }
  }
  try {
    await waitFor(css => css.includes(".mt-12 {"));
    put("tsconfig.json", JSON.stringify({ compilerOptions: { paths: { "#theme": ["./src/b.ts"] } } }));
    await waitFor(css => css.includes(".mt-24 {") && !css.includes(".mt-12 {"));
  } finally { ctl.stop(); }
}, 15000);

test("watch tracks transitive external CSS and directory deletion and recreation", async () => {
  mkdirSync(path("src/nested"), { recursive: true });
  mkdirSync(path("shared"));
  mkdirSync(path("tokens"));
  put("src/nested/app.html", '<main class="mt-12"></main>');
  put("theme.css", '@import "./shared/index.css";');
  put("shared/index.css", '@import "../tokens/colors.css";');
  const theme = (color: string) => "@theme { --color-surface-canvas: " + color + "; }";
  put("tokens/colors.css", theme("#123456"));
  linkDir("src", "alias");
  let builds = 0;
  const ctl = await watchKikuProject({ cwd, targetDir: "src", outCssPath: "alias/out.css", debounceMs: 20, onRebuild() { builds++; } });
  async function waitFor(assertion: (css: string) => boolean) {
    const deadline = Date.now() + 4000;
    while (!assertion(readFileSync(path("src/out.css"), "utf8"))) {
      if (Date.now() > deadline) throw new Error("Timed out waiting for watch output");
      await Bun.sleep(25);
    }
  }
  try {
    await waitFor(css => css.includes(".mt-12 {") && css.includes("#123456"));
    put("tokens/colors.css", theme("#abcdef"));
    await waitFor(css => css.includes("#abcdef"));
    rmSync(path("src/nested"), { recursive: true });
    await waitFor(css => !css.includes(".mt-12 {"));
    mkdirSync(path("src/nested"));
    put("src/nested/app.html", '<main class="p-24"></main>');
    await waitFor(css => css.includes(".p-24 {"));
    put("src/nested/app.html", '<main class="p-8"></main>');
    await waitFor(css => css.includes(".p-8 {") && !css.includes(".p-24 {"));
    // Let any trailing coalesced OS watcher pulse from the final edit settle, then confirm
    // writing to the symlinked output file does not trigger a self-rebuild loop.
    await Bun.sleep(100);
    const count = builds;
    await Bun.sleep(250);
    expect(builds).toBe(count);
  } finally { ctl.stop(); }
}, 20000);
