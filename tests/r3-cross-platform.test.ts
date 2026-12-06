import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { applyStaticFixes } from "../src/autofix.ts";
import { compileProject } from "../src/compile-project.ts";
import { transformSource } from "../src/compiler.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { formatFiles } from "../src/format-classes.ts";
import { resolveProjectSources } from "../src/project-sources.ts";
import { canonicalPath, collectSources } from "../src/source-walker.ts";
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
    { os: "windows-latest", node: 20 }, { os: "windows-latest", node: 22 }, { os: "windows-latest", node: 24 },
    { os: "macos-latest", node: 20 }, { os: "macos-latest", node: 24 },
  ] } });
  expect(smoke.steps.map(step => step.run)).toContain("node scripts/consumer-smoke.mjs");
  const native = workflow.jobs["xplat-native"]!;
  expect(native.strategy).toEqual({ "fail-fast": false, matrix: { os: ["windows-latest", "macos-latest"] } });
  const nativeRuns = native.steps.map(step => step.run ?? "").join("\n");
  expect(nativeRuns).toContain("tests/r3-dogfood-oracle-doctor.test.ts");
  expect(nativeRuns).toContain("playwright-core install webkit");
  expect(nativeRuns).toContain("tests/cross-engine.test.ts");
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
    await Bun.sleep(50);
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

test("UTF-8 BOM in DESIGN.md, JSON contracts, DTCG tokens, Figma JSON, and imported JSON preserves identical contractHash", async () => {
  const md = [
    "---",
    "colors:",
    "  surface-canvas: \"#ffffff\"",
    "  ink-primary: \"#111827\"",
    "typography:",
    "  body:",
    "    fontSize: 16px",
    "    lineHeight: 1.5",
    "---",
    "# Brand",
  ].join("\n");
  const contractObj = { roles: { bomRole: { base: ["block"], ownedProperties: ["display"] } } };
  const tokensObj = { color: { surface: { canvas: { $type: "color", $value: "#ffffff" } } } };
  const figmaObj = { variables: [] };

  put("DESIGN.plain.md", md);
  put("DESIGN.bom.md", "\uFEFF" + md);
  put("plain.contract.json", JSON.stringify(contractObj));
  put("bom.contract.json", "\uFEFF" + JSON.stringify(contractObj));
  put("plain.tokens.json", JSON.stringify(tokensObj));
  put("bom.tokens.json", "\uFEFF" + JSON.stringify(tokensObj));
  put("plain.figma.json", JSON.stringify(figmaObj));
  put("bom.figma.json", "\uFEFF" + JSON.stringify(figmaObj));

  const plain = await parseContractBoundary({
    designMdPath: path("DESIGN.plain.md"),
    contractPath: path("plain.contract.json"),
    tokensJsonPath: path("plain.tokens.json"),
    figmaVariablesPath: path("plain.figma.json"),
  });
  const withBom = await parseContractBoundary({
    designMdPath: path("DESIGN.bom.md"),
    contractPath: path("bom.contract.json"),
    tokensJsonPath: path("bom.tokens.json"),
    figmaVariablesPath: path("bom.figma.json"),
  });
  expect(withBom.contractHash).toBe(plain.contractHash);
  expect(withBom.roles.bomRole).toBeDefined();

  // Direct content inputs with BOM must also match
  const fromContent = await parseContractBoundary({
    designMdContent: "\uFEFF" + md,
    contractInput: contractObj,
    tokensJsonContent: "\uFEFF" + JSON.stringify(tokensObj),
    figmaVariablesContent: "\uFEFF" + JSON.stringify(figmaObj),
  });
  expect(fromContent.contractHash).toBe(plain.contractHash);

  // TS contract importing a BOM-prefixed JSON file via data-URL loader
  put("imported.bom.json", "\uFEFF" + JSON.stringify({ roles: { importedBom: { base: ["flex"] } } }));
  put("bom-importer.contract.ts", 'import parent from "./imported.bom.json"; export default parent;\n');
  const imported = await parseContractBoundary({ contractPath: path("bom-importer.contract.ts") });
  expect(imported.roles.importedBom).toBeDefined();
});

test("logical symlink cwd keeps unresolved helper diagnostics and data-kiku-src inside project", async () => {
  mkdirSync(path("proj/src"), { recursive: true });
  linkDir("proj", "alias-proj");
  const aliasCwd = path("alias-proj");
  const realApp = realpathSync(path("proj")) + "/src/App.tsx";
  put("proj/src/theme.ts", "export const cls = (flag: boolean) => flag ? unknownHelper() : 'mt-12';\n");
  put("proj/src/App.tsx", 'import { cls } from "./theme";\nexport function App({ x }: { x: boolean }) { return <main className={cls(x)}>Hi</main>; }\n');

  const compiled = await compileProject({ cwd: aliasCwd, targetDir: "src", backend: "kiku-native" });
  const unresolved = compiled.unresolved ?? [];
  expect(unresolved.length).toBeGreaterThan(0);
  for (const item of unresolved) {
    expect(item.file).not.toContain("..");
  }
  expect(unresolved.some(item => item.file === "src/theme.ts")).toBe(true);

  const contract = await parseContractBoundary({});
  const transformed = transformSource(
    readFileSync(path("proj/src/App.tsx"), "utf8"),
    realApp,
    contract,
    { cwd: aliasCwd, devInstrumentation: true },
  );
  expect(transformed.code).toContain('data-kiku-src="src/App.tsx:');
  expect(transformed.code).not.toContain("..");
});

test("watch ignores non-source files on recursive watchers and rebuilds when a directory symlink is deleted", async () => {
  mkdirSync(path("src"), { recursive: true });
  mkdirSync(path("ext"), { recursive: true });
  put("src/app.html", '<main class="mt-12">Init</main>\n');
  put("ext/extra.html", '<section class="p-24">Linked</section>\n');
  linkDir("ext", "src/linked");
  let rebuilds = 0;
  const ctl = await watchKikuProject({
    cwd,
    targetDir: "src",
    backend: "kiku-native",
    outCssPath: path("out.css"),
    debounceMs: 30,
    onRebuild() { rebuilds++; },
  });
  try {
    expect(readFileSync(path("out.css"), "utf8")).toContain(".p-24 {");
    await Bun.sleep(150);
    const baseline = rebuilds;
    put("src/notes.txt", "hello");
    put("src/notes.txt", "updated");
    put("src/img.png", "fake-png");
    rmSync(path("src/notes.txt"));
    rmSync(path("src/img.png"));
    await Bun.sleep(300);
    expect(rebuilds).toBe(baseline);

    // Deleting a directory symlink / junction beneath sourceRoot must still trigger a rebuild
    rmSync(path("src/linked"), { recursive: true });
    const deadline = Date.now() + 4000;
    while (readFileSync(path("out.css"), "utf8").includes(".p-24 {")) {
      if (Date.now() > deadline) throw new Error("Timed out waiting for symlink deletion rebuild");
      await Bun.sleep(25);
    }
    expect(rebuilds).toBeGreaterThan(baseline);
  } finally {
    ctl.stop();
  }
}, 15000);

test("data-URL TS contract loader exposes import.meta.filename matching the real file path", async () => {
  put("meta.contract.ts", 'export default { layers: [typeof import.meta.filename === "string" && import.meta.filename.endsWith("meta.contract.ts") ? "meta-ok" : "meta-missing"] };\n');
  const compiled = await parseContractBoundary({ contractPath: path("meta.contract.ts") });
  expect(compiled.layers.order.map(String)).toContain("meta-ok");
});

test("collectSources skips unreadable nested subdirectories while still failing on unreadable roots", () => {
  if (process.platform === "win32" || (typeof process.getuid === "function" && process.getuid() === 0)) return;
  mkdirSync(path("scan/good"), { recursive: true });
  mkdirSync(path("scan/locked"), { recursive: true });
  put("scan/good/page.html", "<main>ok</main>");
  put("scan/locked/secret.html", "<main>no</main>");
  const lockedDir = path("scan/locked");
  chmodSync(lockedDir, 0o000);
  try {
    const found = collectSources([path("scan")]);
    expect(found).toContain(path("scan/good/page.html"));
    expect(found.some(f => f.includes("secret.html"))).toBe(false);
    expect(canonicalPath(join(lockedDir, "secret.html"))).toContain("secret.html");
    expect(() => collectSources([lockedDir])).toThrow();
  } finally {
    chmodSync(lockedDir, 0o755);
  }
});
