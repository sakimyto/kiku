import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { emitContractCss, transformSource } from "./compiler.ts";
import { parseContractBoundary } from "./contract.ts";
import type { CompileBackend, CompiledContract } from "./types.ts";

export const KIKU_ESBUILD_VIRTUAL_CSS_ID = "virtual:kiku.css";

export interface KikuEsbuildPluginOptions {
  readonly rootDir?: string;
  readonly content?: readonly string[];
  readonly designMdPath?: string;
  readonly themeCssPath?: string;
  readonly contractPath?: string;
  readonly tokensJsonPath?: string;
  readonly backend?: CompileBackend;
  readonly dev?: boolean;
  readonly minify?: boolean;
  readonly scope?: string;
  readonly treeShake?: boolean;
  readonly outCssPath?: string;
}

export interface EsbuildOnResolveArgsLike {
  readonly path: string;
  readonly importer?: string;
  readonly namespace?: string;
}

export interface EsbuildOnLoadArgsLike {
  readonly path: string;
  readonly namespace?: string;
}

export interface EsbuildPluginBuildLike {
  onResolve: (
    options: { readonly filter: RegExp; readonly namespace?: string },
    callback: (args: EsbuildOnResolveArgsLike) => unknown
  ) => void;
  onLoad: (
    options: { readonly filter: RegExp; readonly namespace?: string },
    callback: (args: EsbuildOnLoadArgsLike) => unknown
  ) => void;
  onEnd?: (callback: (result: unknown) => unknown) => void;
}

export interface EsbuildPluginLike {
  readonly name: string;
  setup: (build: EsbuildPluginBuildLike) => void | Promise<void>;
}

function collectSourceFiles(roots: readonly string[]): string[] {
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

/** Zero-dependency esbuild / Bun.build / tsup plugin for `kiku()` static folding and virtual CSS emission. */
export function kikuEsbuildPlugin(
  options: KikuEsbuildPluginOptions = {}
): EsbuildPluginLike {
  const rootDir = resolve(options.rootDir ?? process.cwd());
  let cachedContract: CompiledContract | null = null;
  const usedByFile = new Map<string, Set<string>>();
  const elementsByFile = new Map<string, Set<string>>();

  const ensureContract = async (): Promise<CompiledContract> => {
    if (cachedContract) return cachedContract;
    const designMdPath = options.designMdPath ?? join(rootDir, "DESIGN.md");
    const themeCssPath = options.themeCssPath ?? join(rootDir, "theme.css");
    const tsContract = join(rootDir, "kiku.contract.ts");
    const jsonContract = join(rootDir, "kiku.contract.json");
    const contractPath =
      options.contractPath ??
      (existsSync(tsContract) ? tsContract : existsSync(jsonContract) ? jsonContract : tsContract);
    const tokensJsonPath = options.tokensJsonPath ?? join(rootDir, "tokens.json");

    cachedContract = await parseContractBoundary({
      designMdPath: existsSync(designMdPath) ? designMdPath : undefined,
      themeCssPath: existsSync(themeCssPath) ? themeCssPath : undefined,
      contractPath: existsSync(contractPath) ? contractPath : undefined,
      tokensJsonPath: existsSync(tokensJsonPath) ? tokensJsonPath : undefined,
    });
    return cachedContract;
  };

  const scanFallbackIfNeeded = (contract: CompiledContract) => {
    if (usedByFile.size > 0 && !options.content) return;
    const scanRoots = options.content && options.content.length > 0 ? options.content : [rootDir];
    for (const filePath of collectSourceFiles(scanRoots)) {
      if (usedByFile.has(filePath)) continue;
      const src = readFileSync(filePath, "utf8");
      const tr = transformSource(src, filePath, contract, {
        devInstrumentation: Boolean(options.dev),
        cwd: rootDir,
      });
      usedByFile.set(filePath, new Set(tr.usedUtilities));
      elementsByFile.set(filePath, new Set(tr.usedElements));
    }
  };

  const emitVirtualCss = async (): Promise<string> => {
    const contract = await ensureContract();
    scanFallbackIfNeeded(contract);
    const allUtilities = new Set<string>();
    for (const set of usedByFile.values()) {
      for (const u of set) allUtilities.add(u);
    }
    const allElements = new Set<string>();
    for (const set of elementsByFile.values()) {
      for (const el of set) allElements.add(el);
    }
    const emitted = emitContractCss(contract, {
      backend: options.backend ?? "kiku-native",
      usedUtilities: Array.from(allUtilities),
      usedElements: Array.from(allElements),
      minify: options.minify,
      scope: options.scope,
      treeShake: options.treeShake,
    });
    return emitted.css;
  };

  return {
    name: "kiku",
    setup(build) {
      build.onResolve({ filter: /^virtual:kiku\.css$/ }, () => ({
        path: KIKU_ESBUILD_VIRTUAL_CSS_ID,
        namespace: "kiku-css",
      }));

      build.onLoad(
        { filter: /\.(tsx|jsx|html|htm|astro|svelte|vue)$/i },
        async (args) => {
          if (
            (args.namespace && args.namespace !== "file") ||
            args.path.includes("node_modules") ||
            !existsSync(args.path)
          ) {
            return undefined;
          }
          const contract = await ensureContract();
          const code = readFileSync(args.path, "utf8");
          const tr = transformSource(code, args.path, contract, {
            devInstrumentation: Boolean(options.dev),
            cwd: rootDir,
          });
          usedByFile.set(args.path, new Set(tr.usedUtilities));
          elementsByFile.set(args.path, new Set(tr.usedElements));

          const loader = args.path.toLowerCase().endsWith(".tsx")
            ? "tsx"
            : args.path.toLowerCase().endsWith(".jsx")
              ? "jsx"
              : "text";
          return { contents: tr.code, loader };
        }
      );

      build.onLoad({ filter: /.*/, namespace: "kiku-css" }, async () => {
        const css = await emitVirtualCss();
        return { contents: css, loader: "css" };
      });

      if (build.onEnd && options.outCssPath) {
        const resolvedOut = resolve(rootDir, options.outCssPath);
        build.onEnd(async () => {
          const css = await emitVirtualCss();
          mkdirSync(dirname(resolvedOut), { recursive: true });
          writeFileSync(resolvedOut, css);
        });
      }
    },
  };
}
