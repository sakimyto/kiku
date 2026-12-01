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
import { KIKU_PACKAGE_NAME, KIKU_VERSION } from "./version.ts";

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
  readonly version: string;
  readonly files: readonly StandaloneBundleFile[];
  readonly manifestJson: string;
  readonly writtenFiles: readonly string[];
}

function buildFileEntry(filename: string, content: string): StandaloneBundleFile {
  const buf = Buffer.from(content, "utf8");
  const digest = createHash("sha256").update(buf).digest("base64");
  return {
    filename,
    bytes: buf.length,
    gzipBytes: gzipSync(buf, { level: 9 }).length,
    integrity: `sha256-${digest}`,
    content,
  };
}

function buildBrowserThemeRuntimeScript(contract: CompiledContract): string {
  const strategy = contract.visual.themeSwitchStrategy;
  const themes = contract.visual.themes.map(String);
  return `(() => {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const strategy = ${JSON.stringify(strategy)};
  const themes = ${JSON.stringify(themes)};
  const storageKey = "kiku-theme";
  function apply(theme) {
    const resolved = theme === "system"
      ? (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
      : theme;
    const el = document.documentElement;
    el.classList.remove("dark");
    for (const t of themes) {
      if (t !== "light" && t !== "dark") el.classList.remove("theme-" + t);
    }
    if (strategy === "data-theme") {
      el.setAttribute("data-theme", resolved);
    } else {
      if (strategy === "class" && resolved === "dark") el.classList.add("dark");
      if (resolved !== "light" && resolved !== "dark") {
        el.classList.add("theme-" + resolved);
        el.setAttribute("data-theme", resolved);
      } else {
        el.removeAttribute("data-theme");
      }
    }
    el.style.colorScheme = resolved === "dark" ? "dark" : "light";
    return resolved;
  }
  window.kikuTheme = {
    getTheme() {
      try { return localStorage.getItem(storageKey) || "system"; } catch (_) { return "system"; }
    },
    setTheme(next) {
      try { localStorage.setItem(storageKey, next); } catch (_) {}
      return apply(next);
    },
    toggle() {
      const el = document.documentElement;
      const isDark = el.getAttribute("data-theme") === "dark" || el.classList.contains("dark");
      return this.setTheme(isDark ? "light" : "dark");
    },
  };
})();\n`;
}

/** Generate a zero-dependency CDN / static-host bundle (CSS, minified CSS, browser runtime, zero-FOUC theme init, DTCG tokens, SRI manifest). */
export function generateStandaloneBundle(
  options: StandaloneBundleOptions
): StandaloneBundleResult {
  const { contract } = options;
  const unminCss = emitContractCss(contract, {
    backend: "kiku-native",
    usedUtilities: options.usedUtilities,
    usedElements: options.usedElements,
    minify: false,
    scope: options.scope,
    treeShake: options.treeShake,
    emitTypedProperties: options.emitTypedProperties,
  });
  const minCss = emitContractCss(contract, {
    backend: "kiku-native",
    usedUtilities: options.usedUtilities,
    usedElements: options.usedElements,
    minify: true,
    scope: options.scope,
    treeShake: options.treeShake,
    emitTypedProperties: options.emitTypedProperties,
  });

  const themeInitJs =
    getThemeInitScript({
      strategy: contract.visual.themeSwitchStrategy,
      defaultTheme: "system",
    }) + "\n";

  const runtimeJs = [
    `/* ${KIKU_PACKAGE_NAME} v${KIKU_VERSION} zero-dependency browser runtime (Web Components + Primitives + Theme API) */`,
    buildBrowserThemeRuntimeScript(contract),
    KIKU_ELEMENTS_RUNTIME_SCRIPT.trim(),
    KIKU_PRIMITIVES_RUNTIME_SCRIPT.trim(),
    "",
  ].join("\n");

  const tokensJson = JSON.stringify(exportDtcgTokens(contract), null, 2) + "\n";

  const assetFiles: StandaloneBundleFile[] = [
    buildFileEntry("kiku.css", unminCss.css),
    buildFileEntry("kiku.min.css", minCss.css),
    buildFileEntry("kiku-theme-init.js", themeInitJs),
    buildFileEntry("kiku-runtime.js", runtimeJs),
    buildFileEntry("kiku.tokens.json", tokensJson),
  ];

  const manifestPayload = {
    schema: "kiku.bundle.v1",
    version: KIKU_VERSION,
    contractHash: contract.contractHash,
    themes: contract.visual.themes,
    themeSwitchStrategy: contract.visual.themeSwitchStrategy,
    treeShaken: minCss.treeShaken,
    files: Object.fromEntries(
      assetFiles.map((f) => [
        f.filename,
        {
          bytes: f.bytes,
          gzipBytes: f.gzipBytes,
          integrity: f.integrity,
        },
      ])
    ),
  };
  const manifestJson = JSON.stringify(manifestPayload, null, 2) + "\n";
  const allFiles = [...assetFiles, buildFileEntry("kiku.manifest.json", manifestJson)];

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

  return {
    contractHash: contract.contractHash,
    version: KIKU_VERSION,
    files: allFiles,
    manifestJson,
    writtenFiles,
  };
}
