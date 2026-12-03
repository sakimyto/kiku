import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyStaticFixes } from "../src/autofix.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { KIKU_ESBUILD_VIRTUAL_CSS_ID, kikuEsbuildPlugin, type EsbuildOnLoadArgsLike, type KikuEsbuildPluginOptions } from "../src/esbuild-plugin.ts";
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
  const multi = await importDesignTokens({
    content: [
      ':root { --color-surface-card: #ffffff; }',
      'body[data-theme="dark"] { --color-surface-card: #000000; }',
      '[data-theme="dark"], [data-theme="sepia"] { --color-surface-panel: #abcdef; }',
      'html.dark, html.light { --color-ink-accent: #123456; }',
    ].join("\n"),
  });
  expect(multi.compiled.visual.surfaces.card?.light?.raw).toBe("#ffffff");
  expect(multi.compiled.visual.surfaces.card?.dark?.raw).toBe("#000000");
  expect(multi.compiled.visual.surfaces.panel?.dark?.raw).toBe("#abcdef");
  expect(multi.compiled.visual.surfaces.panel?.sepia?.raw).toBe("#abcdef");
  expect(multi.compiled.visual.inks.accent?.dark?.raw).toBe("#123456");
  expect(multi.compiled.visual.inks.accent?.light?.raw).toBe("#123456");
});

test("autofix scopes same-line fixes to the reported element and preserves CRLF and escaped targets", async () => {
  const cwd = join(dir, "project");
  mkdirSync(cwd);
  const outside = join(dir, "outside.html");
  const inside = join(cwd, "page.html");
  const source = [
    "<main>",
    '<div title="z-20"></div><b title="z-20" class="[--stack:z-20] z-20"></b><i class="z-30"></i><span class="flex block grid"></span><em class="flex block hover:flex hover:grid"></em>',
    '<p class="flex block flex"></p><u class="flex block grid block"></u><s class="p-2 p-4 m-2 m-4"></s>',
    '<a class="md:hover:flex md:hover:grid bg-[url(https://a.test/x.png)] bg-[#fff]"></a><q class="bg-[url(https://a.test/1.png)] bg-[url(https://a.test/2.png)]"></q>',
    "</main>",
    "",
  ].join("\r\n");
  writeFileSync(outside, source);
  writeFileSync(inside, source);
  symlinkSync(dir, join(cwd, "linked"), "junction");
  const files = [inside, join(cwd, "linked/outside.html")];
  const contract = await parseContractBoundary({});
  const firstCheck = runStaticCheck({ cwd, contract, files });
  const result = applyStaticFixes({ cwd, files, diagnostics: firstCheck.diagnostics, contract, write: true });
  expect(result.filesModified).toBe(1);
  expect(readFileSync(outside, "utf8")).toBe(source);
  const rewritten = readFileSync(inside, "utf8");
  expect(rewritten).toContain('class="[--stack:z-20] layer-sticky"');
  expect(rewritten).toContain('class="layer-popover"');
  expect(rewritten).toContain('class="grid"');
  expect(rewritten).toContain('class="block hover:grid"');
  expect(rewritten).toContain('<p class="flex"></p>');
  expect(rewritten).toContain('<u class="block"></u>');
  expect(rewritten).toContain('<s class="p-4 m-4"></s>');
  expect(rewritten).toContain('<a class="md:hover:grid bg-[url(https://a.test/x.png)] bg-[#fff]"></a>');
  expect(rewritten).toContain('<q class="bg-[url(https://a.test/2.png)]"></q>');
  // Second round must be a no-op (strict idempotence even for 3-way & repeated conflicts).
  const secondCheck = runStaticCheck({ cwd, contract, files: [inside] });
  const secondFix = applyStaticFixes({ cwd, files: [inside], diagnostics: secondCheck.diagnostics, contract, write: false });
  expect(secondFix.fixesApplied).toBe(0);
});

test("adapters resolve relative content paths from rootDir, reject missing content paths, and esbuild refreshes edited themes", async () => {
  const app = join(dir, "child-app");
  mkdirSync(join(app, "src"), { recursive: true });
  writeFileSync(join(app, "theme.css"), "@theme { --spacing-special: 3vw; }");
  writeFileSync(join(app, "src/App.tsx"), 'export const App = () => <div className="mt-24 p-special" />;');

  const esbuildPlugin = kikuEsbuildPlugin({ rootDir: app, content: ["src"], backend: "kiku-native" });
  let virtualLoader: ((args: { path: string; namespace?: string }) => Promise<{ contents: string }>) | undefined;
  await esbuildPlugin.setup({
    onResolve() {},
    onLoad(opts, cb) { if (opts.namespace === "kiku-css") virtualLoader = cb as typeof virtualLoader; },
  });
  const firstCss = (await virtualLoader!({ path: KIKU_ESBUILD_VIRTUAL_CSS_ID, namespace: "kiku-css" })).contents;
  expect(firstCss).toContain(".mt-24 {");
  expect(firstCss).toContain("3vw");

  // Editing theme.css must invalidate the cached contract on the same plugin instance.
  await Bun.sleep(15);
  writeFileSync(join(app, "theme.css"), "@theme { --spacing-special: 5vw; }");
  const secondCss = (await virtualLoader!({ path: KIKU_ESBUILD_VIRTUAL_CSS_ID, namespace: "kiku-css" })).contents;
  expect(secondCss).toContain("5vw");
  expect(secondCss).not.toContain("3vw");

  const nextRes = await prepareKikuNextAssets({ rootDir: app, contentDir: "src", backend: "kiku-native" });
  expect(readFileSync(nextRes.cssPath, "utf8")).toContain(".mt-24 {");
  const postcssRes = await processCssWithKiku("@kiku;", { rootDir: app, content: ["src"], backend: "kiku-native" });
  expect(postcssRes.css).toContain(".mt-24 {");

  await expect(prepareKikuNextAssets({ rootDir: app, contentDir: "missing-src" })).rejects.toThrow("contentDir does not exist");
  await expect(processCssWithKiku("@kiku;", { rootDir: app, content: ["missing-src"] })).rejects.toThrow("content path does not exist");
});

test("LSP matches symlinked transitive contract dependencies on save", async () => {
  const realApp = join(dir, "real-lsp");
  const aliasApp = join(dir, "alias-lsp");
  mkdirSync(realApp, { recursive: true });
  symlinkSync(realApp, aliasApp, "junction");
  writeFileSync(join(realApp, "palette.ts"), 'export const ink = "#777777";');
  writeFileSync(join(realApp, "kiku.contract.ts"), 'import { ink } from "./palette"; export default { surfaces: { canvas: "#ffffff" }, inks: { muted: ink } };');
  const session = new KikuLspSession({ cwd: realApp });
  await session.ensureContract();
  expect(session.isContractInput(join(aliasApp, "palette.ts"))).toBe(true);
});
