import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { emitContractCss, minifyCss, transformSource } from "./compiler.ts";
import { parseContractBoundary } from "./contract.ts";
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

function collectContentFiles(roots: readonly string[]): string[] {
  const out: string[] = [];
  const walk = (p: string) => {
    if (!existsSync(p)) return;
    const st = statSync(p);
    if (st.isFile()) {
      if (/\.(tsx|jsx|html|htm|astro|svelte|vue)$/i.test(p)) out.push(p);
      return;
    }
    for (const entry of readdirSync(p)) {
      if (entry === "node_modules" || entry.startsWith(".") || entry === "dist") continue;
      walk(join(p, entry));
    }
  };
  for (const r of roots) walk(resolve(r));
  return out;
}

/** Process raw CSS text, expanding `@kiku;` (or prepending) using the compiled contract and scanned utilities. */
export async function processCssWithKiku(
  inputCss: string,
  options: KikuPostcssOptions = {}
): Promise<KikuPostcssProcessResult> {
  const rootDir = resolve(options.rootDir ?? process.cwd());
  const designMdPath = options.designMdPath ?? join(rootDir, "DESIGN.md");
  const themeCssPath = options.themeCssPath ?? join(rootDir, "theme.css");
  const tsContract = join(rootDir, "kiku.contract.ts");
  const jsonContract = join(rootDir, "kiku.contract.json");
  const contractPath =
    options.contractPath ??
    (existsSync(tsContract) ? tsContract : existsSync(jsonContract) ? jsonContract : tsContract);

  const contract = await parseContractBoundary({
    designMdPath: existsSync(designMdPath) ? designMdPath : undefined,
    themeCssPath: existsSync(themeCssPath) ? themeCssPath : undefined,
    contractPath: existsSync(contractPath) ? contractPath : undefined,
  });

  const scanRoots = options.content && options.content.length > 0 ? options.content : [rootDir];
  const files = collectContentFiles(scanRoots);
  const used = new Set<string>();
  const usedElements = new Set<string>();

  for (const f of files) {
    const src = readFileSync(f, "utf8");
    const tr = transformSource(src, f, contract, { devInstrumentation: false, cwd: rootDir });
    for (const u of tr.usedUtilities) used.add(u);
    for (const el of tr.usedElements) usedElements.add(el);
  }

  const emitted = emitContractCss(contract, {
    backend: options.backend ?? "kiku-native",
    usedUtilities: Array.from(used),
    usedElements: Array.from(usedElements),
    minify: options.minify,
    scope: options.scope,
    treeShake: options.treeShake,
  });

  const hasDirective = /@kiku\s*;/i.test(inputCss);
  const rawCombined = hasDirective
    ? inputCss.replace(/@kiku\s*;/gi, emitted.css)
    : `${emitted.css}\n${inputCss}`;
  const css = options.minify ? minifyCss(rawCombined) + "\n" : rawCombined;

  return {
    css,
    bytes: Buffer.byteLength(css, "utf8"),
    contractHash: contract.contractHash,
    usedUtilitiesCount: used.size,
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
