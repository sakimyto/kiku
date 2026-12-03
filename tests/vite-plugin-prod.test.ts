import { afterEach, expect, mock, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kikuVitePlugin, RESOLVED_VIRTUAL_CSS_ID } from "../src/vite-plugin.ts";

const repo = join(import.meta.dir, "..");
const fixtures: string[] = [];
function project() {
  const root = mkdtempSync(join(tmpdir(), "kiku-vite-"));
  fixtures.push(root);
  mkdirSync(join(root, "src"));
  return root;
}
afterEach(() => {
  for (const path of fixtures.splice(0)) rmSync(path, { recursive: true, force: true });
});

test("native CSS loaded before transforms matches the compile CLI byte for byte", async () => {
  const root = project();
  writeFileSync(join(root, "src/styles.css"), `@import "tailwindcss";
@theme { --color-brand: #aabbcc; }
@source inline("italic");`);
  writeFileSync(join(root, "src/card.tsx"), 'export const Card = () => <div className="bg-brand text-red-500 hover:flex w-[17px]" />;');
  writeFileSync(join(root, "src/entry.html"), '<main class="grid gap-2"></main>');
  writeFileSync(join(root, "src/helper.ts"), 'export const cls = clsx("p-4", { hidden: flag });');
  const out = join(root, "output.css");
  execFileSync(process.execPath, [join(repo, "src/cli.ts"), "compile", "src", "--backend", "kiku-native", "--out", out], { cwd: root });
  const expected = readFileSync(out, "utf8");
  for (const selector of [".bg-brand", ".text-red-500", ".hover\\:flex", ".w-\\[17px\\]", ".grid", ".gap-2", ".p-4", ".hidden", ".italic", "--color-brand"]) {
    expect(expected).toContain(selector);
  }
  for (const buildStart of [true, false]) {
    const plugin = kikuVitePlugin({ backend: "kiku-native" });
    plugin.configResolved({ root, command: "build" });
    if (buildStart) await plugin.buildStart();
    expect(await plugin.load(RESOLVED_VIRTUAL_CSS_ID)).toBe(expected);
  }
});

test("dev replaces one file's classes and refreshes virtual CSS only on a usage change", async () => {
  const root = project();
  const path = join(root, "src/card.tsx");
  const source = (classes: string, label: string) => `export const Card = () => <p className="${classes}">${label}</p>;`;
  writeFileSync(path, source("p-2", "Before"));
  const plugin = kikuVitePlugin({ backend: "kiku-native" });
  plugin.configResolved({ command: "serve", root });
  const mod = { id: RESOLVED_VIRTUAL_CSS_ID };
  const invalidateModule = mock((_node: typeof mod) => {});
  const reloadModule = mock(async (_node: typeof mod) => {});
  plugin.configureServer({ moduleGraph: { getModuleById: id => id === mod.id ? mod : undefined, invalidateModule }, reloadModule });
  await plugin.buildStart();
  await plugin.transform(source("p-2", "Same classes"), path);
  expect(invalidateModule).toHaveBeenCalledTimes(0);
  await plugin.transform(source("grid p-4", "Changed"), path);
  expect(invalidateModule).toHaveBeenCalledWith(mod);
  expect(reloadModule).toHaveBeenCalledWith(mod);
  const css = await plugin.load(mod.id);
  expect(css).toContain(".p-4");
  expect(css).not.toContain(".p-2 {");
  await plugin.transform(source("p-4 grid", "Reordered"), path);
  expect(invalidateModule).toHaveBeenCalledTimes(1);
});

test("dev reloads edited kiku.contract.ts and serves updated CSS tokens", async () => {
  const root = project();
  const contractFile = join(root, "kiku.contract.ts");
  writeFileSync(contractFile, 'export default { surfaces: { canvas: "#010203" } };\n');
  writeFileSync(join(root, "src/app.tsx"), 'export const App = () => <div className="bg-surface-canvas p-2" />;\n');
  const plugin = kikuVitePlugin({ backend: "kiku-native" });
  plugin.configResolved({ command: "serve", root });
  await plugin.buildStart();
  const css1 = await plugin.load(RESOLVED_VIRTUAL_CSS_ID);
  expect(css1).toContain("#010203");
  writeFileSync(contractFile, 'export default { surfaces: { canvas: "#0a0b0c" } };\n');
  const mod = { id: RESOLVED_VIRTUAL_CSS_ID };
  const invalidateModule = mock((_node: typeof mod) => {});
  plugin.handleHotUpdate({
    file: contractFile,
    modules: [],
    server: { moduleGraph: { getModuleById: id => id === mod.id ? mod : undefined, invalidateModule } },
  });
  expect(invalidateModule).toHaveBeenCalledWith(mod);
  const css2 = await plugin.load(RESOLVED_VIRTUAL_CSS_ID);
  expect(css2).toContain("#0a0b0c");
  expect(css2).not.toContain("#010203");
});

test("Node dev reloads CSS when only a relative .ts file imported by kiku.contract.ts changes", () => {
  const root = project();
  const tokensFile = join(root, "tokens.ts");
  const contractFile = join(root, "kiku.contract.ts");
  writeFileSync(join(root, "package.json"), '{"name":"vite-dep-hmr"}');
  writeFileSync(tokensFile, 'export const canvas: string = "#010203";\n');
  writeFileSync(contractFile, 'import { canvas } from "./tokens.ts";\nexport default { surfaces: { canvas } };\n');
  writeFileSync(join(root, "src/app.tsx"), 'export const App = () => <div className="bg-surface-canvas p-2" />;\n');
  const script = `
    import { writeFileSync } from "node:fs";
    import { kikuVitePlugin, RESOLVED_VIRTUAL_CSS_ID } from ${JSON.stringify(join(repo, "dist/vite-plugin.js"))};
    const root = ${JSON.stringify(root)};
    const tokensFile = ${JSON.stringify(tokensFile)};
    for (const backend of ["tailwind-v4", "kiku-native"]) {
      writeFileSync(tokensFile, 'export const canvas: string = "#010203";\\n');
      const plugin = kikuVitePlugin({ backend });
      plugin.configResolved({ command: "serve", root });
      await plugin.buildStart();
      const css1 = await plugin.load(RESOLVED_VIRTUAL_CSS_ID);
      if (!css1?.includes("#010203")) throw new Error(backend + " missing initial token");
      writeFileSync(tokensFile, 'export const canvas: string = "#0a0b0c";\\n');
      let invalidated = false;
      const mod = { id: RESOLVED_VIRTUAL_CSS_ID };
      const returned = plugin.handleHotUpdate({
        file: tokensFile,
        modules: [],
        server: {
          moduleGraph: {
            getModuleById: id => id === mod.id ? mod : undefined,
            invalidateModule: () => { invalidated = true; },
          },
        },
      });
      if (!invalidated || !Array.isArray(returned) || !returned.includes(mod)) {
        throw new Error(backend + " handleHotUpdate did not invalidate virtual CSS for relative import");
      }
      const css2 = await plugin.load(RESOLVED_VIRTUAL_CSS_ID);
      if (!css2?.includes("#0a0b0c") || css2.includes("#010203")) {
        throw new Error(backend + " served stale CSS after relative import edit");
      }
    }
  `;
  const out = execFileSync("node", ["--input-type=module", "-e", script], { cwd: root, encoding: "utf8" });
  expect(out).toBe("");
});

test("Vite hooks accept the plugin under node16 and bundler resolution", () => {
  const root = project();
  const file = join(root, "consumer.mts");
  writeFileSync(file, `
    import { kikuVitePlugin } from ${JSON.stringify(join(repo, "src/vite-plugin.ts"))};
    interface ModuleNode { id: string | null; url: string }
    interface ViteDevServer {
      moduleGraph: {
        getModuleById(id: string): ModuleNode | undefined;
        invalidateModule(mod: ModuleNode, seen?: Set<ModuleNode>): void;
      };
      reloadModule(mod: ModuleNode): Promise<void>;
    }
    interface HmrContext { file: string; server: ViteDevServer; modules: ModuleNode[]; read(): Promise<string> }
    interface VitePlugin {
      name: string;
      enforce?: "pre" | "post";
      configResolved?(config: { command: "build" | "serve"; root: string }): void;
      configureServer?(server: ViteDevServer): void;
      buildStart?(options: object): Promise<void> | void;
      resolveId?(id: string, importer?: string): string | null;
      load?(id: string): Promise<string | null>;
      transform?(code: string, id: string): Promise<{ code: string; map: null } | null>;
      handleHotUpdate?(ctx: HmrContext): ModuleNode[] | void | Promise<ModuleNode[] | void>;
    }
    const p: VitePlugin = kikuVitePlugin();
  `);
  for (const resolution of ["node16", "bundler"]) {
    execFileSync(join(repo, "node_modules/.bin/tsc"), [
      "--noEmit", "--strict", "--skipLibCheck", "--target", "es2022", "--allowImportingTsExtensions",
      "--moduleResolution", resolution, "--module", resolution === "node16" ? "node16" : "esnext",
      "--types", "bun", "--typeRoots", join(repo, "node_modules/@types"), file,
    ], { cwd: root, stdio: "inherit" });
  }
}, 30_000);
