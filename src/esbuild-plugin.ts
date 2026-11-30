import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { emitContractCss, transformSource } from "./compiler.ts";
import { collectUiSourceFiles, loadProjectContract, UI_FILE_RE } from "./project-scan.ts";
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
  onResolve: (options: { readonly filter: RegExp; readonly namespace?: string }, callback: (args: EsbuildOnResolveArgsLike) => unknown) => void;
  onLoad: (options: { readonly filter: RegExp; readonly namespace?: string }, callback: (args: EsbuildOnLoadArgsLike) => unknown) => void;
  onEnd?: (callback: (result: unknown) => unknown) => void;
}

export interface EsbuildPluginLike {
  readonly name: string;
  setup: (build: EsbuildPluginBuildLike) => void | Promise<void>;
}

/** Zero-dependency esbuild / Bun.build / tsup plugin for `kiku()` static folding and virtual CSS emission. */
export function kikuEsbuildPlugin(options: KikuEsbuildPluginOptions = {}): EsbuildPluginLike {
  const rootDir = resolve(options.rootDir ?? process.cwd());
  let cachedContract: CompiledContract | null = null;
  const usedByFile = new Map<string, Set<string>>();
  const elementsByFile = new Map<string, Set<string>>();

  const ensureContract = async (): Promise<CompiledContract> =>
    (cachedContract ??= await loadProjectContract({ ...options, rootDir }));

  const emitVirtualCss = async (): Promise<string> => {
    const contract = await ensureContract();
    if (usedByFile.size === 0 || options.content) {
      for (const filePath of collectUiSourceFiles(options.content?.length ? options.content : [rootDir])) {
        if (usedByFile.has(filePath)) continue;
        const tr = transformSource(readFileSync(filePath, "utf8"), filePath, contract, { devInstrumentation: Boolean(options.dev), cwd: rootDir });
        usedByFile.set(filePath, new Set(tr.usedUtilities));
        elementsByFile.set(filePath, new Set(tr.usedElements));
      }
    }
    const allUtilities = new Set<string>(), allElements = new Set<string>();
    for (const s of usedByFile.values()) for (const u of s) allUtilities.add(u);
    for (const s of elementsByFile.values()) for (const e of s) allElements.add(e);
    return emitContractCss(contract, {
      backend: options.backend ?? "kiku-native",
      usedUtilities: Array.from(allUtilities),
      usedElements: Array.from(allElements),
      minify: options.minify,
      scope: options.scope,
      treeShake: options.treeShake,
    }).css;
  };

  return {
    name: "kiku",
    setup(build) {
      build.onResolve({ filter: /^virtual:kiku\.css$/ }, () => ({ path: KIKU_ESBUILD_VIRTUAL_CSS_ID, namespace: "kiku-css" }));
      build.onLoad({ filter: UI_FILE_RE }, async (args) => {
        if ((args.namespace && args.namespace !== "file") || args.path.includes("node_modules") || !existsSync(args.path)) return undefined;
        const contract = await ensureContract();
        const tr = transformSource(readFileSync(args.path, "utf8"), args.path, contract, { devInstrumentation: Boolean(options.dev), cwd: rootDir });
        usedByFile.set(args.path, new Set(tr.usedUtilities));
        elementsByFile.set(args.path, new Set(tr.usedElements));
        const lower = args.path.toLowerCase();
        return { contents: tr.code, loader: lower.endsWith(".tsx") ? "tsx" : lower.endsWith(".jsx") ? "jsx" : "text" };
      });
      build.onLoad({ filter: /.*/, namespace: "kiku-css" }, async () => ({ contents: await emitVirtualCss(), loader: "css" }));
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
