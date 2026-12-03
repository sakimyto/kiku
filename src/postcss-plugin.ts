import { existsSync } from "node:fs";
import { resolveProjectSources } from "./project-sources.ts";
import { collectSources, isSourceDirectory } from "./source-walker.ts";
import { join, resolve } from "node:path";
import { collectNativeModuleFiles, compileSourceFiles, emitContractCss, parseNativeTheme, minifyCss } from "./compiler.ts";
import { parseContractBoundary } from "./contract.ts";
import type { CompileBackend } from "./types.ts";

export interface KikuPostcssOptions {
  readonly rootDir?: string;
  readonly content?: readonly string[];
  readonly designMdPath?: string;
  readonly themeCssPath?: string;
  readonly contractPath?: string;
  readonly tokensJsonPath?: string;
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
export async function processCssWithKiku(
  inputCss: string,
  options: KikuPostcssOptions = {}
): Promise<KikuPostcssProcessResult> {
  const rootDir = resolve(options.rootDir ?? process.cwd());
  const native = (options.backend ?? "kiku-native") === "kiku-native";
  const sources = resolveProjectSources({ cwd: rootDir, explicit: options });
  const conventionalTheme = join(rootDir, "src", "theme.css");
  if (!sources.themeCssPath && existsSync(conventionalTheme)) sources.themeCssPath = conventionalTheme;
  const boundary = await parseContractBoundary(sources);
  const contract = native && sources.themeCssPath
    ? { ...boundary, theme: parseNativeTheme(sources.themeCssPath) } : boundary;
  const roots = options.content?.length
    ? options.content.map(entry => {
        const resolved = resolve(rootDir, entry);
        if (!existsSync(resolved)) throw new Error(`kiku: content path does not exist: ${resolved}`);
        return resolved;
      })
    : [rootDir];
  const src = join(rootDir, "src");
  const moduleRoots = !options.content?.length && isSourceDirectory(src) ? [src] : roots;
  const files = collectSources(roots, { excludeTests: native, allowAnyRootFile: native });
  if (native) {
    for (const root of moduleRoots.filter(isSourceDirectory)) files.push(...collectNativeModuleFiles(root));
  }
  const usage = compileSourceFiles(files, contract, { cwd: rootDir, discoverClassHelpers: native });

  const emitted = emitContractCss(contract, {
    backend: options.backend ?? "kiku-native",
    nativeParity: native,
    usedUtilities: usage.usedUtilities,
    usedElements: usage.usedElements,
    minify: options.minify,
    scope: options.scope,
    treeShake: options.treeShake,
  });

  const hasDirective = /@kiku\s*;/i.test(inputCss);
  const rawCombined = hasDirective
    ? inputCss.replace(/@kiku\s*;/gi, () => emitted.css)
    : `${emitted.css}\n${inputCss}`;
  const css = options.minify ? minifyCss(rawCombined) + "\n" : rawCombined;

  return {
    css,
    bytes: Buffer.byteLength(css, "utf8"),
    contractHash: contract.contractHash,
    usedUtilitiesCount: usage.usedUtilities.length,
  };
}

export interface PostcssRootLike {
  walkAtRules: (
    name: string,
    cb: (atRule: { replaceWith: (node: unknown) => void }) => void
  ) => void;
  prepend: (node: unknown) => void;
}

export interface PostcssHelperLike {
  postcss: {
    parse: (css: string) => unknown;
  };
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
      const result = await processCssWithKiku("", options);
      const parsed = helper.postcss.parse(result.css);
      let replaced = false;
      root.walkAtRules("kiku", (atRule) => {
        atRule.replaceWith(parsed);
        replaced = true;
      });
      if (!replaced) {
        root.prepend(parsed);
      }
    },
  };
}
