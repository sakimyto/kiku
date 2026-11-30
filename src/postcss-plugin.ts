import { resolve } from "node:path";
import { emitContractCss, minifyCss } from "./compiler.ts";
import { loadProjectContract, scanProjectUsage } from "./project-scan.ts";
import type { CompileBackend } from "./types.ts";

export interface KikuPostcssOptions {
  readonly rootDir?: string;
  readonly content?: readonly string[];
  readonly designMdPath?: string;
  readonly themeCssPath?: string;
  readonly contractPath?: string;
  readonly backend?: CompileBackend;
  readonly minify?: boolean;
  readonly scope?: string;
  readonly treeShake?: boolean;
}

export interface KikuPostcssProcessResult {
  readonly css: string;
  readonly bytes: number;
  readonly contractHash: string;
  readonly usedUtilitiesCount: number;
}

/** Process raw CSS text, expanding `@kiku;` (or prepending) using the compiled contract and scanned utilities. */
export async function processCssWithKiku(inputCss: string, options: KikuPostcssOptions = {}): Promise<KikuPostcssProcessResult> {
  const rootDir = resolve(options.rootDir ?? process.cwd());
  const contract = await loadProjectContract({ ...options, rootDir });
  const scan = scanProjectUsage(options.content?.length ? options.content : [rootDir], contract, rootDir);
  const emitted = emitContractCss(contract, {
    backend: options.backend ?? "kiku-native",
    usedUtilities: scan.usedUtilities,
    usedElements: scan.usedElements,
    minify: options.minify,
    scope: options.scope,
    treeShake: options.treeShake,
  });

  const raw = /@kiku\s*;/i.test(inputCss) ? inputCss.replace(/@kiku\s*;/gi, emitted.css) : `${emitted.css}\n${inputCss}`;
  const css = options.minify ? `${minifyCss(raw)}\n` : raw;
  return { css, bytes: Buffer.byteLength(css, "utf8"), contractHash: contract.contractHash, usedUtilitiesCount: scan.usedUtilities.length };
}

export interface PostcssRootLike {
  walkAtRules: (name: string, cb: (atRule: { replaceWith: (node: unknown) => void }) => void) => void;
  prepend: (node: unknown) => void;
}

export interface PostcssHelperLike {
  postcss: { parse: (css: string) => unknown };
}

export interface KikuPostcssPlugin {
  readonly postcssPlugin: "kiku";
  Once: (root: PostcssRootLike, helper: PostcssHelperLike) => Promise<void>;
}

/** Zero-dependency PostCSS 8 plugin that expands `@kiku;` into compiled 7-layer contract CSS. */
export function kikuPostcssPlugin(options: KikuPostcssOptions = {}): KikuPostcssPlugin {
  return {
    postcssPlugin: "kiku",
    async Once(root, helper) {
      const parsed = helper.postcss.parse((await processCssWithKiku("", options)).css);
      let replaced = false;
      root.walkAtRules("kiku", (atRule) => { atRule.replaceWith(parsed); replaced = true; });
      if (!replaced) root.prepend(parsed);
    },
  };
}
