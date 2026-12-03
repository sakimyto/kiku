import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolveProjectSources } from "./project-sources.ts";
import { collectSources, isSourceDirectory } from "./source-walker.ts";
import { dirname, join, resolve } from "node:path";
import { collectNativeModuleFiles, compileSourceFiles, emitContractCss, parseNativeTheme, transformSource } from "./compiler.ts";
import { getContractDependencies, parseContractBoundary, readCssWithLocalImports } from "./contract.ts";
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

/** Zero-dependency esbuild / Bun.build / tsup plugin for `kiku()` static folding and virtual CSS emission. */
export function kikuEsbuildPlugin(
  options: KikuEsbuildPluginOptions = {}
): EsbuildPluginLike {
  const rootDir = resolve(options.rootDir ?? process.cwd());
  let cachedContract: CompiledContract | null = null;
  let cachedSourcesKey = "";
  let cachedDepSig = "";
  let trackedDeps = new Set<string>();
  const native = (options.backend ?? "kiku-native") === "kiku-native";
  const loadedFiles = new Set<string>();

  const depSignature = (deps: ReadonlySet<string>): string =>
    [...deps].sort().map(p => {
      try {
        return `${p}:${createHash("sha256").update(readFileSync(p)).digest("hex")}`;
      } catch {
        return `${p}:missing`;
      }
    }).join("|");

  const ensureContract = async (): Promise<CompiledContract> => {
    const sources = resolveProjectSources({ cwd: rootDir, explicit: options });
    const conventionalTheme = join(rootDir, "src", "theme.css");
    if (!sources.themeCssPath && existsSync(conventionalTheme)) sources.themeCssPath = conventionalTheme;
    const sourcesKey = JSON.stringify(sources);
    if (cachedContract && cachedSourcesKey === sourcesKey && cachedDepSig === depSignature(trackedDeps)) {
      return cachedContract;
    }
    const boundary = await parseContractBoundary(sources);
    const deps = new Set(Object.values(sources).filter((p): p is string => !!p));
    if (sources.themeCssPath) readCssWithLocalImports(sources.themeCssPath, undefined, deps);
    if (sources.contractPath) {
      for (const dep of getContractDependencies(sources.contractPath)) deps.add(dep);
    }
    trackedDeps = deps;
    cachedSourcesKey = sourcesKey;
    cachedDepSig = depSignature(deps);
    cachedContract = native && sources.themeCssPath
      ? { ...boundary, theme: parseNativeTheme(sources.themeCssPath) } : boundary;
    return cachedContract;
  };

  const emitVirtualCss = async (): Promise<string> => {
    const contract = await ensureContract();
    const files = new Set([...loadedFiles].filter(path => existsSync(path)));
    if (native || !files.size || options.content) {
      const roots = options.content?.length
        ? options.content.map(entry => {
            const resolved = resolve(rootDir, entry);
            if (!existsSync(resolved)) throw new Error(`kiku: content path does not exist: ${resolved}`);
            return resolved;
          })
        : [rootDir];
      const src = join(rootDir, "src");
      const moduleRoots = !options.content?.length && isSourceDirectory(src) ? [src] : roots;
      for (const file of collectSources(roots, { excludeTests: native, allowAnyRootFile: native })) files.add(file);
      if (native) {
        for (const root of moduleRoots.filter(isSourceDirectory)) {
          for (const file of collectNativeModuleFiles(root)) files.add(file);
        }
      }
    }
    const usage = compileSourceFiles([...files], contract, { cwd: rootDir, discoverClassHelpers: native });
    const emitted = emitContractCss(contract, {
      backend: options.backend ?? "kiku-native",
      nativeParity: native,
      usedUtilities: usage.usedUtilities,
      usedElements: usage.usedElements,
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
            discoverClassHelpers: native,
            cwd: rootDir,
          });
          loadedFiles.add(args.path);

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
