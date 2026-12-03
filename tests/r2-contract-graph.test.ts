import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getContractDependencies, parseContractBoundary } from "../src/contract.ts";
import { kikuVitePlugin, RESOLVED_VIRTUAL_CSS_ID } from "../src/vite-plugin.ts";

let dir: string;
let contractPath: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kiku-graph-"));
  symlinkSync(".", join(dir, "alias"), "dir");
  contractPath = join(dir, "alias", "kiku.contract.ts");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
function put(name: string, text: string) { writeFileSync(join(dir, name), text); }

for (const spec of ["./t.ts", "./t", "./t.js"]) {
  test("loads and refreshes nested TypeScript and ESM helpers via " + spec, async () => {
    mkdirSync(join(dir, "lib"));
    put("kiku.contract.ts", 'import { defineContract as define } from "@sakimyto/kiku"; import { color } from "' + spec + '"; export default define({surfaces:{canvas:color}});');
    put("t.ts", 'export {color} from "./lib/b";');
    put("lib/b.ts", 'import {base} from "./palette.mjs"; enum Color { Canvas = "#123456" }; export const color = base || Color.Canvas;');
    put("lib/palette.mjs", 'export const base = "";');
    const load = async () => (await parseContractBoundary({ contractPath })).visual.surfaces.canvas?.light?.raw;
    expect(await load()).toBe("#123456");
    expect(getContractDependencies(contractPath)).toContain(join(dir, "alias", "lib", "palette.mjs"));
    put("lib/palette.mjs", 'export const base = "#654321";');
    expect(await load()).toBe("#654321");
  });
}

test("reports import cycles and syntax locations in helpers", async () => {
  put("kiku.contract.ts", 'import "./a"; export default {};');
  put("a.ts", 'import "./kiku.contract.ts";');
  await expect(parseContractBoundary({ contractPath })).rejects.toThrow(/Cyclic contract import: .*kiku\.contract\.ts -> .*a\.ts -> .*kiku\.contract\.ts/);
  put("a.ts", "\nexport const broken = ;");
  await expect(parseContractBoundary({ contractPath })).rejects.toThrow(/Contract syntax error at .*a\.ts:2:\d+:/);
});

test("Vite refreshes custom design, tokens and inherited contracts", async () => {
  const design = (color: string) => '---\ncolors:\n  surface-design: "' + color + '"\n---\n';
  const tokens = (color: string) => JSON.stringify({ color: { "surface-token": { $type: "color", $value: color } } });
  const parent = (color: string) => 'import {helper} from "./helper"; export default { extends:"./grand.json", surfaces:{ helper, parent:"' + color + '"} };';
  put("guide.md", design("#112233"));
  put("tokens.json", tokens("#223344"));
  put("kiku.contract.ts", 'export default {extends:"./parent.ts"};');
  put("parent.ts", parent("#334455"));
  put("helper.ts", 'export const helper = "#445566";');
  put("grand.json", '{"surfaces":{"grand":"#556677"}}');
  const plugin = kikuVitePlugin({ designMdPath: "guide.md" });
  plugin.configResolved({ root: dir, command: "serve" });
  await plugin.buildStart();
  const deps = getContractDependencies(join(dir, "kiku.contract.ts"));
  for (const file of ["parent.ts", "helper.ts", "grand.json"]) expect(deps).toContain(realpathSync(join(dir, file)));
  const css = () => plugin.load(RESOLVED_VIRTUAL_CSS_ID);
  for (const [file, next, before, after] of [
    ["guide.md", design("#221100"), "#112233", "#221100"],
    ["tokens.json", tokens("#332211"), "#223344", "#332211"],
    ["parent.ts", parent("#443322"), "#334455", "#443322"],
    ["grand.json", '{"surfaces":{"grand":"#665544"}}', "#556677", "#665544"],
  ] as const) {
    expect(await css()).toContain(before);
    put(file, next);
    const server = { moduleGraph: { getModuleById: () => "virtual", invalidateModule() {} } };
    expect(plugin.handleHotUpdate({ file: realpathSync(join(dir, file)), server })).toEqual(["virtual"]);
    expect(await css()).toContain(after);
  }
});

for (const option of ["themeCssPath", "designMdPath", "contractPath"] as const) {
  test("buildStart reports missing " + option, async () => {
    const plugin = kikuVitePlugin({ [option]: "missing" });
    plugin.configResolved({ root: dir, command: "build" });
    await expect(plugin.buildStart()).rejects.toThrow("kiku: " + option + " does not exist: " + join(dir, "missing"));
  });
}

test("Node loads contracts using JSON imports, CJS, import.meta, createRequire, and ESM/dual packages", () => {
  const cli = join(import.meta.dir, "../dist/cli.js");
  put("package.json", '{"name":"contract-compat"}');
  put("tokens.x.json", '{"canvas":"#111111"}');
  put("tk.json", '{"canvas":"#222222"}');
  put("t.cjs", 'module.exports = { canvas: "#333333" };\n');
  put("u.js", 'module.exports = { canvas: "#666666" };\n');
  put("cjs-req-u-ext.cjs", 'module.exports = require("./u.js");\n');
  put("cjs-req-u-bare.cjs", 'module.exports = require("./u");\n');
  put("cjs-cycle-a.cjs", 'exports.canvas = "#777777"; require("./cjs-cycle-b.cjs");\n');
  put("cjs-cycle-b.cjs", 'exports.other = require("./cjs-cycle-a.cjs").canvas;\n');
  mkdirSync(join(dir, "node_modules/esm-only"), { recursive: true });
  put("node_modules/esm-only/package.json", '{"name":"esm-only","type":"module","exports":{".":{"import":"./index.mjs"}}}');
  put("node_modules/esm-only/index.mjs", 'export const canvas = "#444444";\n');
  mkdirSync(join(dir, "node_modules/dual-pkg"), { recursive: true });
  put("node_modules/dual-pkg/package.json", '{"name":"dual-pkg","exports":{".":{"import":"./esm.mjs","require":"./cjs.cjs"}}}');
  put("node_modules/dual-pkg/esm.mjs", 'export const canvas = "#555555";\n');
  put("node_modules/dual-pkg/cjs.cjs", 'module.exports = { canvas: { notAString: true } };\n');
  mkdirSync(join(dir, "node_modules/module-field-pkg/esm"), { recursive: true });
  put("node_modules/module-field-pkg/package.json", '{"name":"module-field-pkg","main":"./cjs.js","module":"./esm/index.js"}');
  put("node_modules/module-field-pkg/cjs.js", 'exports.canvas = "#888888";\n');
  put("node_modules/module-field-pkg/esm/index.js", 'export const canvas = "#badbad";\n');
  mkdirSync(join(dir, "node_modules/dir-main-pkg/lib"), { recursive: true });
  put("node_modules/dir-main-pkg/package.json", '{"name":"dir-main-pkg","main":"lib"}');
  put("node_modules/dir-main-pkg/lib/index.js", 'exports.canvas = "#999999";\n');

  const cases: Array<[string, string, string]> = [
    ["json-import", 'import t from "./tokens.x.json" with { type: "json" }; export default { surfaces: { canvas: t.canvas } };', "#111111"],
    ["import-meta-url", 'import { readFileSync } from "node:fs"; const t = JSON.parse(readFileSync(new URL("./tk.json", import.meta.url), "utf8")); export default { surfaces: { canvas: t.canvas } };', "#222222"],
    ["import-meta-dirname", 'import { readFileSync } from "node:fs"; const t = JSON.parse(readFileSync(import.meta.dirname + "/tk.json", "utf8")); export default { surfaces: { canvas: t.canvas } };', "#222222"],
    ["create-require-cjs", 'import { createRequire } from "node:module"; const req = createRequire(import.meta.url); const t = req("./t.cjs"); export default { surfaces: { canvas: t.canvas } };', "#333333"],
    ["create-require-cjs-js", 'import { createRequire } from "node:module"; const req = createRequire(import.meta.url); const t = req("./u.js"); export default { surfaces: { canvas: t.canvas } };', "#666666"],
    ["cjs-import", 'import t from "./t.cjs"; export default { surfaces: { canvas: t.canvas } };', "#333333"],
    ["cjs-js-import", 'import t from "./u.js"; export default { surfaces: { canvas: t.canvas } };', "#666666"],
    ["cjs-require-u-js", 'import t from "./cjs-req-u-ext.cjs"; export default { surfaces: { canvas: t.canvas } };', "#666666"],
    ["cjs-require-u-bare", 'import t from "./cjs-req-u-bare.cjs"; export default { surfaces: { canvas: t.canvas } };', "#666666"],
    ["cjs-mutual-cycle", 'import t from "./cjs-cycle-a.cjs"; export default { surfaces: { canvas: t.canvas } };', "#777777"],
    ["esm-only-pkg", 'import { canvas } from "esm-only"; export default { surfaces: { canvas } };', "#444444"],
    ["dual-pkg", 'import { canvas } from "dual-pkg"; export default { surfaces: { canvas } };', "#555555"],
    ["module-field-pkg", 'import { canvas } from "module-field-pkg"; export default { surfaces: { canvas } };', "#888888"],
    ["dir-main-pkg", 'import { canvas } from "dir-main-pkg"; export default { surfaces: { canvas } };', "#999999"],
  ];

  for (const [label, source, expectedHex] of cases) {
    put("kiku.contract.ts", source + "\n");
    const run = spawnSync("node", [cli, "export", "--format", "css-vars"], { cwd: dir, encoding: "utf8" });
    expect(run.stderr, label).toBe("");
    expect(run.status, label).toBe(0);
    expect(run.stdout, label).toContain(expectedHex);
  }
}, 30_000);
