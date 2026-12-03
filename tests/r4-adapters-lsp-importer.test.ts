import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyStaticFixes } from "../src/autofix.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { kikuEsbuildPlugin, type EsbuildOnLoadArgsLike, type KikuEsbuildPluginOptions } from "../src/esbuild-plugin.ts";
import { importDesignTokens } from "../src/importer.ts";
import { createLspStreamParser, encodeLspMessage, filePathToLspUri, handleLspMessage, KikuLspSession, type LspMessage } from "../src/lsp.ts";
import { prepareKikuNextAssets } from "../src/next-plugin.ts";
import { processCssWithKiku } from "../src/postcss-plugin.ts";
import { runStaticCheck } from "../src/static-check.ts";
import { kikuVitePlugin, RESOLVED_VIRTUAL_CSS_ID } from "../src/vite-plugin.ts";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "kiku r4 ")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
const put = (name: string, content: string) => writeFileSync(join(dir, name), content);
const esbuild = async (options: KikuEsbuildPluginOptions) => {
  let load!: (args: EsbuildOnLoadArgsLike) => unknown;
  await kikuEsbuildPlugin(options).setup({
    onResolve() {},
    onLoad(filter, cb) { if (filter.namespace === "kiku-css") load = cb; },
  });
  const result = await load({ path: "virtual:kiku.css", namespace: "kiku-css" }) as { contents: string };
  return result.contents.trim();
};
const adapters = {
  esbuild,
  next: async (options: KikuEsbuildPluginOptions) =>
    readFileSync((await prepareKikuNextAssets(options)).cssPath, "utf8").trim(),
  postcss: async (options: KikuEsbuildPluginOptions) => (await processCssWithKiku("@kiku;", options)).css.trim(),
};

for (const [name, build] of Object.entries(adapters)) {
  test(name + " compiles the same native theme, tsconfig alias and module utilities as Vite", async () => {
    mkdirSync(join(dir, "src"));
    put("src/theme.css", '@import "tailwindcss"; @theme { --spacing-special: 3vw; }');
    put("tsconfig.json", '{"compilerOptions":{"paths":{"#classes":["./src/classes.ts"]}}}');
    put("src/classes.ts", 'export const sizes = "mt-24 p-special";');
    put("src/unreferenced.ts", 'export const wrapperClass = "mx-16";');
    put("src/view.tsx", 'import { sizes } from "#classes"; export const view = <div className={sizes} />;');
    const css = await build({ rootDir: dir, backend: "kiku-native" });
    const vite = kikuVitePlugin({ backend: "kiku-native" });
    vite.configResolved({ command: "build", root: dir });
    await vite.buildStart();
    expect(css).toBe((await vite.load(RESOLVED_VIRTUAL_CSS_ID))!.trim());
    for (const text of [".mx-16", ".mt-24", ".p-special", "padding: var(--spacing-special)"]) expect(css).toContain(text);
    put("src/theme.css", "@theme { --spacing-special: 5vw; }");
    expect(await build({ rootDir: dir })).toContain("--spacing-special: 5vw");
    for (const field of ["themeCssPath", "contractPath", "designMdPath", "tokensJsonPath"]) {
      await expect(build({ rootDir: dir, [field]: "missing" })).rejects.toThrow(field);
    }
  });
}

test("LSP notices transitive contract edits, default contract changes and imported CSS", async () => {
  put("value.ts", 'export const tint = "#123456";');
  put("colors.ts", 'export { tint } from "./value.ts";');
  put("kiku.contract.ts", 'import { tint } from "./colors.ts"; export default { surfaces: { card: tint } };');
  const session = new KikuLspSession({ cwd: dir });
  const first = await session.ensureContract();
  expect(first.visual.surfaces.card?.light?.raw).toBe("#123456");
  expect(await session.ensureContract()).toBe(first);
  put("value.ts", 'export const tint = "#abcdef";');
  expect((await session.ensureContract()).visual.surfaces.card?.light?.raw).toBe("#abcdef");
  rmSync(join(dir, "kiku.contract.ts"));
  put("kiku.contract.json", '{"surfaces":{"card":"#778899"}}');
  expect((await session.ensureContract()).visual.surfaces.card?.light?.raw).toBe("#778899");
  put("theme.css", '@import "./base.css";');
  put("base.css", '@theme { --spacing-wide: 12px; }');
  const before = await session.ensureContract();
  put("base.css", '@theme { --spacing-wide: 24px; }');
  expect(await session.ensureContract()).not.toBe(before);
  for (const [file, content] of [["DESIGN.md", "---\nspacing:\n  wide: 12px\n---"],
    ["tokens.json", '{"brand":{"$type":"color","$value":"#778899"}}']] as const) {
    const previous = await session.ensureContract();
    put(file, content);
    expect(await session.ensureContract()).not.toBe(previous);
  }
});

test("LSP accepts encoded file URIs and survives invalid envelopes, URIs, positions and ranges", async () => {
  const session = new KikuLspSession({ cwd: dir, contract: await parseContractBoundary({}) });
  const send = (method: string, params: Record<string, unknown>) =>
    handleLspMessage(session, { jsonrpc: "2.0", id: 7, method, params });
  for (const raw of [null, 42, [], { jsonrpc: "1.0" }]) {
    expect((await handleLspMessage(session, raw as LspMessage))[0]?.error?.code).toBe(-32600);
  }
  const uri = filePathToLspUri(join(dir, "space #é.tsx"));
  expect(uri).toContain("%23");
  const text = 'constructor <div className="z-20" />';
  for (const valid of [uri, "file:///c%3A/src/foo%20bar.tsx", ...(process.platform === "win32" ? ["file://server/share/test.tsx"] : [])]) {
    await send("textDocument/didOpen", { textDocument: { uri: valid, text } });
    expect(session.documents.get(valid)?.filePath).toBe(fileURLToPath(valid));
  }
  const count = session.documents.size;
  for (const invalid of ["untitled:doc", "https://example.invalid", "file:///%xx", {}, 17]) {
    await send("textDocument/didOpen", { textDocument: { uri: invalid, text } });
    expect(session.documents.size).toBe(count);
  }
  for (const position of [{ line: 0, character: 0 }, {}, { line: "constructor", character: 0 }]) {
    expect((await send("textDocument/hover", { textDocument: { uri }, position }))[0]?.result).toBeNull();
  }
  expect((await send("textDocument/codeAction", { textDocument: { uri }, range: 1 }))[0]?.result).toEqual([]);
});

test("stdio continues dispatching after malformed JSON and a null JSON-RPC message", () => {
  const frames = Buffer.concat([
    Buffer.from("Content-Length: 1\r\n\r\n{Content-Length: 4\r\n\r\nnull"),
    encodeLspMessage({ jsonrpc: "2.0", id: 17, method: "initialize" }),
    encodeLspMessage({ jsonrpc: "2.0", method: "exit" }),
  ]);
  const proc = Bun.spawnSync([process.execPath, join(import.meta.dir, "../src/cli.ts"), "lsp"], { cwd: dir, stdin: frames });
  expect(proc.exitCode).toBe(0);
  const replies: LspMessage[] = [];
  createLspStreamParser(reply => replies.push(reply))(proc.stdout);
  expect(replies.map(reply => reply.id)).toEqual([null, 17]);
});

test("Figma REST aliases resolve across collections and reject cycles, malformed colors and missing modes", async () => {
  const alias = (id: string) => ({ type: "VARIABLE_ALIAS", id });
  const figma = (source: unknown) => JSON.stringify({ meta: {
    variableCollections: { primitives: { defaultModeId: "p", modes: [{ modeId: "p", name: "Default" }] } },
    variables: {
      a: { name: "surface/brand", resolvedType: "COLOR", valuesByMode: { light: alias("b") } },
      b: { name: "surface/base", variableCollectionId: "primitives", resolvedType: "COLOR", valuesByMode: source },
    },
  } }, null, 2).replace(/\n/g, "\r\n");
  const result = await importDesignTokens({ content: figma({ p: { r: 1, g: 0, b: 0 } }) });
  expect(result.contractInput.surfaces?.brand).toEqual({ light: "#ff0000" });
  for (const [source, reason] of [[{ p: alias("a") }, /cyclic/i], [{ p: alias("gone") }, /unknown/i],
    [{ p: { r: false } }, /invalid/i], [null, /mode/i]] as const) {
    await expect(importDesignTokens({ content: figma(source) })).rejects.toThrow(reason);
  }
  await expect(importDesignTokens({ content: '{"collections":' })).rejects.toThrow();
});

test("CSS imports preserve multiline declarations, ignore comments and resolve forward aliases", async () => {
  put("theme.css", '@import "tailwindcss";\r\n@import "./vars.css";');
  put("vars.css", [
    "/* @theme { --color-surface-ghost: #fff; } */",
    "@theme inline { @keyframes fade { to { opacity: 0 } } --color-surface-card: var(--paint) }",
    ":root { --paint: rgb(", "  10 20 30", "); /* --spacing-ghost: 90px; */ --spacing-wide: 2rem }",
  ].join("\r\n"));
  const result = await importDesignTokens({ inputPath: join(dir, "theme.css") });
  expect(result.detectedFormat).toBe("tailwind-v4");
  expect(result.compiled.visual.surfaces.card?.light?.rgba).toMatchObject({ r: 10, g: 20, b: 30 });
  expect(result.compiled.visual.surfaces.ghost).toBeUndefined();
  expect(result.compiled.visual.space.wide).toBe(32);
  const selectorFirst = await importDesignTokens({ content: '[data-theme="dark"] { --color-surface-card: #345; }' });
  expect(selectorFirst.compiled.visual.surfaces.card?.dark?.raw).toBe("#345");
});

test("autofix scopes same-line fixes to the reported element and preserves CRLF and escaped targets", async () => {
  const cwd = join(dir, "project");
  mkdirSync(cwd);
  const outside = join(dir, "outside.html");
  const inside = join(cwd, "page.html");
  const source = '<main>\r\n<div title="z-20"></div><b title="z-20" class="z-20"></b><i class="z-30"></i>\r\n</main>\r\n';
  writeFileSync(outside, source);
  writeFileSync(inside, source);
  symlinkSync(dir, join(cwd, "linked"), "junction");
  const files = [inside, join(cwd, "linked/outside.html")];
  const contract = await parseContractBoundary({});
  const { diagnostics } = runStaticCheck({ cwd, contract, files });
  const result = applyStaticFixes({ cwd, files, diagnostics, contract, write: true });
  expect(result.filesModified).toBe(1);
  expect(result.fixesApplied).toBe(2);
  expect(readFileSync(outside, "utf8")).toBe(source);
  expect(readFileSync(inside, "utf8")).toBe(source.replace('class="z-20"', 'class="layer-sticky"').replace('class="z-30"', 'class="layer-popover"'));
});
