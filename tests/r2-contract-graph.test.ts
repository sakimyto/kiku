import { afterEach, beforeEach, expect, test } from "bun:test";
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
