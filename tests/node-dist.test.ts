import { beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");
const DIST_CLI = join(ROOT, "dist", "cli.js");

describe("Node.js dist build and zero-browser core boundary", () => {
  beforeAll(() => {
    if (!existsSync(DIST_CLI)) {
      const build = spawnSync("bun", ["run", "scripts/build.ts"], {
        cwd: ROOT,
        encoding: "utf8",
      });
      if (build.status !== 0) {
        throw new Error(`Build failed: ${build.stderr}`);
      }
    }
  }, 20000);

  test(
    "node dist/cli.js executes context, check --format sarif, compile --minify, and typegen without Bun",
    () => {
      const tmp = mkdtempSync(join(tmpdir(), "kiku-node-cli-"));
      try {
        const help = spawnSync("node", [DIST_CLI, "--help"], { cwd: ROOT, encoding: "utf8" });
        expect(help.status).toBe(0);
        expect(help.stdout).toContain("kiku typegen");
        expect(help.stdout).toContain("--minify");
        expect(help.stdout).toContain("kiku lsp");
        expect(help.stdout).toContain("--routes");
        expect(help.stdout).toContain("kiku palette");
        expect(help.stdout).toContain("kiku fmt");
        expect(help.stdout).toContain("kiku import");
        expect(help.stdout).toContain("kiku bundle");
        expect(help.stdout).toContain("--typed-properties");
        expect(help.stdout).toContain("--tree-shake");
        expect(help.stdout).toContain("--report-html");
        expect(help.stdout).toContain("--strict");
        expect(help.stdout).toContain("--no-jsx");

        const ctx = spawnSync(
          "node",
          [
            DIST_CLI,
            "context",
            "--design",
            join(FIXTURES, "DESIGN.md"),
            "--theme",
            join(FIXTURES, "theme.css"),
            "--contract",
            join(FIXTURES, "kiku.contract.ts"),
          ],
          { cwd: ROOT, encoding: "utf8" }
        );
        expect(ctx.status).toBe(0);
        expect(ctx.stdout).toContain("# kiku compact contract");

        const dtsPath = join(tmp, "kiku.d.ts");
        const typegen = spawnSync(
          "node",
          [
            DIST_CLI,
            "typegen",
            "--design",
            join(FIXTURES, "DESIGN.md"),
            "--theme",
            join(FIXTURES, "theme.css"),
            "--contract",
            join(FIXTURES, "kiku.contract.ts"),
            "--out",
            dtsPath,
          ],
          { cwd: ROOT, encoding: "utf8" }
        );
        expect(typegen.status).toBe(0);
        expect(existsSync(dtsPath)).toBe(true);
        expect(readFileSync(dtsPath, "utf8")).toContain("KikuRoleVariants");

        const htmlFile = join(tmp, "Broken.html");
        writeFileSync(
          htmlFile,
          '<section class="bg-surface-card"><p class="text-ink-faint text-sm">Low</p></section>'
        );
        const sarifCheck = spawnSync(
          "node",
          [
            DIST_CLI,
            "check",
            htmlFile,
            "--design",
            join(FIXTURES, "DESIGN.md"),
            "--theme",
            join(FIXTURES, "theme.css"),
            "--contract",
            join(FIXTURES, "kiku.contract.ts"),
            "--manifest",
            join(tmp, "manifest.json"),
            "--format",
            "sarif",
          ],
          { cwd: ROOT, encoding: "utf8" }
        );
        expect(sarifCheck.status).toBe(1);
        const parsedSarif = JSON.parse(sarifCheck.stdout) as {
          version: string;
          runs: { results: unknown[] }[];
        };
        expect(parsedSarif.version).toBe("2.1.0");
        expect(parsedSarif.runs[0]!.results.length).toBeGreaterThan(0);

        const minOut = join(tmp, "kiku.min.css");
        const compileRes = spawnSync(
          "node",
          [
            DIST_CLI,
            "compile",
            join(FIXTURES, "clean-app", "CleanPage.tsx"),
            "--design",
            join(FIXTURES, "DESIGN.md"),
            "--theme",
            join(FIXTURES, "theme.css"),
            "--contract",
            join(FIXTURES, "kiku.contract.ts"),
            "--backend",
            "kiku-native",
            "--minify",
            "--out",
            minOut,
          ],
          { cwd: ROOT, encoding: "utf8" }
        );
        expect(compileRes.status).toBe(0);
        expect(readFileSync(minOut, "utf8")).not.toContain("\n  ");
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    },
    15000
  );

  test(
    "core dist entrypoints work in Node.js even when playwright-core is NOT installed",
    () => {
      const tmp = mkdtempSync(join(tmpdir(), "kiku-no-pw-"));
      try {
        const nm = join(tmp, "node_modules");
        mkdirSync(nm, { recursive: true });
        const pkgDir = join(nm, "kiku");
        mkdirSync(pkgDir, { recursive: true });
        cpSync(join(ROOT, "dist"), join(pkgDir, "dist"), { recursive: true });
        copyFileSync(join(ROOT, "package.json"), join(pkgDir, "package.json"));
        symlinkSync(join(ROOT, "node_modules", "typescript"), join(nm, "typescript"));

        const script = [
          'import { parseContractBoundary, emitContractCss, generateAccessiblePalette, sortKikuClasses, exportFigmaVariablesJson, parseFigmaVariablesJson, importDesignTokens, parseTailwindV3Config, generateStandaloneBundle, generateAuditReportHtml } from "kiku";',
          'import { kiku as kikuUi } from "kiku/ui";',
          'import { buttonAttrs, comboboxAttrs, alertDialogAttrs } from "kiku/primitives";',
          'import { defineKikuElements, KIKU_ELEMENT_TAGS } from "kiku/elements";',
          'import { createThemeController, getThemeInitScript } from "kiku/theme";',
          'import { kikuVitePlugin } from "kiku/vite";',
          'import { kikuEsbuildPlugin } from "kiku/esbuild";',
          'import { KikuOracleEngine } from "kiku/oracle";',
          `const contract = await parseContractBoundary({ designMdPath: ${JSON.stringify(join(FIXTURES, "DESIGN.md"))}, themeCssPath: ${JSON.stringify(join(FIXTURES, "theme.css"))} });`,
          'const css = emitContractCss(contract, { backend: "kiku-native", minify: true, emitTypedProperties: true });',
          'const shaken = emitContractCss(contract, { backend: "kiku-native", minify: true, treeShake: true, usedUtilities: ["k-button", "flex"], usedElements: [] });',
          'const bundle = generateStandaloneBundle({ contract });',
          'const tw3 = parseTailwindV3Config("export default { darkMode: \\"class\\", theme: { extend: { colors: { background: \\"#ffffff\\", foreground: \\"#09090b\\" } } } };");',
          'const figmaObj = exportFigmaVariablesJson(contract);',
          'const parsedFigma = parseFigmaVariablesJson(figmaObj);',
          'const importedFigma = await importDesignTokens({ content: JSON.stringify(figmaObj) });',
          'const reportHtml = generateAuditReportHtml({ contract });',
          'const pal = generateAccessiblePalette({ brand: "#2563eb" });',
          'const sortedCls = sortKikuClasses("hover:opacity-90 text-sm bg-surface-card flex k-button");',
          'const cls = kikuUi("button", { variant: "primary" }, "w-full");',
          'const btn = buttonAttrs({ variant: "primary" });',
          'const cb = comboboxAttrs({ id: "cb" });',
          'const ad = alertDialogAttrs({ id: "ad" });',
          'const elReg = defineKikuElements();',
          'const themeCtrl = createThemeController({ defaultTheme: "dark" });',
          'const themeResolved = themeCtrl.getResolvedTheme();',
          'const initSnippet = getThemeInitScript({ strategy: "data-theme" });',
          'themeCtrl.destroy();',
          'const plugin = kikuVitePlugin();',
          'const esbuildPlugin = kikuEsbuildPlugin();',
          'let oracleErr = "";',
          'const eng = new KikuOracleEngine();',
          'try { await eng.ensureBrowser(); } catch (e) { oracleErr = e.message; } finally { await eng.close(); }',
          'console.log(JSON.stringify({ bytes: css.bytes, hasAtProp: css.css.includes("@property --kiku-surface-canvas"), bundleFiles: bundle.files.length, tw3Canvas: tw3.surfaces.canvas?.light, cbRole: cb.input.role, adRole: ad.panel.role, shakenBytes: shaken.bytes, shakenGzip: shaken.gzipBytes, shakenFlag: shaken.treeShaken, hasDrawerInShaken: shaken.css.includes(".k-drawer-panel"), figmaThemes: parsedFigma.themes.length, importedFormat: importedFigma.detectedFormat, hasHtmlTag: reportHtml.html.includes("<html"), palOk: pal.contrastChecks.every((c) => c.passed), sortedCls, cls, hasType: btn.type, elTagCount: KIKU_ELEMENT_TAGS.length, elRegistered: elReg.registered.length, themeResolved, hasColorScheme: initSnippet.includes("colorScheme"), pluginName: plugin.name, esbuildPluginName: esbuildPlugin.name, oracleErr }));',
        ].join("\n");

        const run = spawnSync("node", ["--input-type=module", "-e", script], {
          cwd: tmp,
          encoding: "utf8",
        });
        expect(run.status).toBe(0);
        const out = JSON.parse(run.stdout) as {
          bytes: number;
          hasAtProp: boolean;
          bundleFiles: number;
          tw3Canvas: string;
          cbRole: string;
          adRole: string;
          shakenBytes: number;
          shakenGzip: number;
          shakenFlag: boolean;
          hasDrawerInShaken: boolean;
          figmaThemes: number;
          importedFormat: string;
          hasHtmlTag: boolean;
          palOk: boolean;
          sortedCls: string;
          cls: string;
          hasType: string;
          elTagCount: number;
          elRegistered: number;
          themeResolved: string;
          hasColorScheme: boolean;
          pluginName: string;
          esbuildPluginName: string;
          oracleErr: string;
        };
        expect(out.bytes).toBeGreaterThan(1000);
        expect(out.hasAtProp).toBe(true);
        expect(out.bundleFiles).toBe(6);
        expect(out.tw3Canvas).toBe("#ffffff");
        expect(out.cbRole).toBe("combobox");
        expect(out.adRole).toBe("alertdialog");
        expect(out.shakenFlag).toBe(true);
        expect(out.shakenBytes).toBeLessThan(out.bytes);
        expect(out.shakenGzip).toBeGreaterThan(0);
        expect(out.hasDrawerInShaken).toBe(false);
        expect(out.figmaThemes).toBeGreaterThanOrEqual(2);
        expect(out.importedFormat).toBe("figma-variables");
        expect(out.hasHtmlTag).toBe(true);
        expect(out.palOk).toBe(true);
        expect(out.sortedCls).toBe("k-button flex bg-surface-card text-sm hover:opacity-90");
        expect(out.cls).toContain("k-button--variant-primary");
        expect(out.hasType).toBe("button");
        expect(out.elTagCount).toBe(12);
        expect(out.elRegistered).toBe(0);
        expect(out.themeResolved).toBe("dark");
        expect(out.hasColorScheme).toBe(true);
        expect(out.pluginName).toBe("kiku");
        expect(out.esbuildPluginName).toBe("kiku");
        expect(out.oracleErr).toContain("playwright-core");
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    },
    15000
  );
});
