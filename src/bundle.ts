import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { emitContractCss } from "./compiler.ts";
import { exportDtcgTokens } from "./dtcg.ts";
import { KIKU_ELEMENTS_RUNTIME_SCRIPT } from "./elements.ts";
import { KIKU_PRIMITIVES_RUNTIME_SCRIPT } from "./primitives.ts";
import { getThemeInitScript } from "./theme.ts";
import type { CompiledContract } from "./types.ts";

export interface StandaloneBundleFile {
  readonly filename: string;
  readonly bytes: number;
  readonly gzipBytes: number;
  readonly integrity: string;
  readonly content: string;
}

export interface StandaloneBundleOptions {
  readonly contract: CompiledContract;
  readonly usedUtilities?: readonly string[];
  readonly usedElements?: readonly string[];
  readonly scope?: string;
  readonly treeShake?: boolean;
  readonly emitTypedProperties?: boolean;
  readonly outDir?: string;
  readonly write?: boolean;
}

export interface StandaloneBundleResult {
  readonly contractHash: string;
  readonly version: "1.1.0";
  readonly files: readonly StandaloneBundleFile[];
  readonly manifestJson: string;
  readonly writtenFiles: readonly string[];
}

function buildFileEntry(filename: string, content: string): StandaloneBundleFile {
  const buf = Buffer.from(content, "utf8");
  return {
    filename,
    bytes: buf.length,
    gzipBytes: gzipSync(buf, { level: 9 }).length,
    integrity: `sha256-${createHash("sha256").update(buf).digest("base64")}`,
    content,
  };
}

function buildBrowserThemeRuntimeScript(contract: CompiledContract): string {
  return `(() => {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const strategy = ${JSON.stringify(contract.visual.themeSwitchStrategy)}, themes = ${JSON.stringify(contract.visual.themes.map(String))}, k = "kiku-theme";
  const apply = (theme) => {
    const r = theme === "system" ? (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : theme;
    const el = document.documentElement;
    el.classList.remove("dark");
    for (const t of themes) if (t !== "light" && t !== "dark") el.classList.remove("theme-" + t);
    if (strategy === "data-theme") el.setAttribute("data-theme", r);
    else {
      if (strategy === "class" && r === "dark") el.classList.add("dark");
      if (r !== "light" && r !== "dark") { el.classList.add("theme-" + r); el.setAttribute("data-theme", r); }
      else el.removeAttribute("data-theme");
    }
    el.style.colorScheme = r === "dark" ? "dark" : "light";
    return r;
  };
  window.kikuTheme = {
    getTheme() { try { return localStorage.getItem(k) || "system"; } catch (_) { return "system"; } },
    setTheme(next) { try { localStorage.setItem(k, next); } catch (_) {} return apply(next); },
    toggle() { const el = document.documentElement; return this.setTheme(el.getAttribute("data-theme") === "dark" || el.classList.contains("dark") ? "light" : "dark"); },
  };
})();\n`;
}

/** Generate a zero-dependency CDN / static-host bundle (CSS, minified CSS, browser runtime, zero-FOUC theme init, DTCG tokens, SRI manifest). */
export function generateStandaloneBundle(options: StandaloneBundleOptions): StandaloneBundleResult {
  const { contract } = options;
  const cssOpts = {
    backend: "kiku-native" as const,
    usedUtilities: options.usedUtilities,
    usedElements: options.usedElements,
    scope: options.scope,
    treeShake: options.treeShake,
    emitTypedProperties: options.emitTypedProperties,
  };
  const unminCss = emitContractCss(contract, { ...cssOpts, minify: false });
  const minCss = emitContractCss(contract, { ...cssOpts, minify: true });
  const themeInitJs = `${getThemeInitScript({ strategy: contract.visual.themeSwitchStrategy, defaultTheme: "system" })}\n`;
  const runtimeJs = [
    "/* kiku v1.0.0 zero-dependency browser runtime (Web Components + Primitives + Theme API) */",
    buildBrowserThemeRuntimeScript(contract),
    KIKU_ELEMENTS_RUNTIME_SCRIPT.trim(),
    KIKU_PRIMITIVES_RUNTIME_SCRIPT.trim(),
    "",
  ].join("\n");

  const assets: StandaloneBundleFile[] = [
    buildFileEntry("kiku.css", unminCss.css),
    buildFileEntry("kiku.min.css", minCss.css),
    buildFileEntry("kiku-theme-init.js", themeInitJs),
    buildFileEntry("kiku-runtime.js", runtimeJs),
    buildFileEntry("kiku.tokens.json", `${JSON.stringify(exportDtcgTokens(contract), null, 2)}\n`),
  ];

  const manifestJson = `${JSON.stringify({
    schema: "kiku.bundle.v1",
    version: "1.1.0",
    contractHash: contract.contractHash,
    themes: contract.visual.themes,
    themeSwitchStrategy: contract.visual.themeSwitchStrategy,
    treeShaken: minCss.treeShaken,
    files: Object.fromEntries(assets.map((f) => [f.filename, { bytes: f.bytes, gzipBytes: f.gzipBytes, integrity: f.integrity }])),
  }, null, 2)}\n`;
  const allFiles = [...assets, buildFileEntry("kiku.manifest.json", manifestJson)];

  const writtenFiles: string[] = [];
  if (options.write && options.outDir) {
    const absDir = resolve(options.outDir);
    mkdirSync(absDir, { recursive: true });
    for (const f of allFiles) {
      const target = join(absDir, f.filename);
      writeFileSync(target, f.content);
      writtenFiles.push(target);
    }
  }
  return { contractHash: contract.contractHash, version: "1.1.0", files: allFiles, manifestJson, writtenFiles };
}
