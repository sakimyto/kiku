import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolveProjectSources } from "./project-sources.ts";
import { collectSources, isSourceDirectory } from "./source-walker.ts";
import { dirname, join, resolve } from "node:path";
import { collectNativeModuleFiles, compileSourceFiles, emitContractCss, parseNativeTheme } from "./compiler.ts";
import { parseContractBoundary } from "./contract.ts";
import { generateContractDts } from "./typegen.ts";
import type { CompileBackend } from "./types.ts";

export interface KikuNextOptions {
  readonly rootDir?: string;
  readonly contentDir?: string;
  readonly designMdPath?: string;
  readonly themeCssPath?: string;
  readonly contractPath?: string;
  readonly tokensJsonPath?: string;
  readonly backend?: CompileBackend;
  readonly outCssPath?: string;
  readonly outDtsPath?: string;
  readonly minify?: boolean;
  readonly scope?: string;
  readonly treeShake?: boolean;
}

export interface KikuNextPrepareResult {
  readonly cssPath: string;
  readonly dtsPath: string;
  readonly cssBytes: number;
  readonly contractHash: string;
  readonly filesScanned: number;
}

/** Generate `.kiku/kiku.css` and `.kiku/kiku.d.ts` for Next.js / Webpack builds. */
export async function prepareKikuNextAssets(
  options: KikuNextOptions = {}
): Promise<KikuNextPrepareResult> {
  const rootDir = resolve(options.rootDir ?? process.cwd());
  const contentDir = options.contentDir ? resolve(rootDir, options.contentDir) : rootDir;
  if (options.contentDir && !existsSync(contentDir)) {
    throw new Error(`kiku: contentDir does not exist: ${contentDir}`);
  }
  const outCssPath = resolve(rootDir, options.outCssPath ?? join(".kiku", "kiku.css"));
  const outDtsPath = resolve(rootDir, options.outDtsPath ?? join(".kiku", "kiku.d.ts"));
  const native = (options.backend ?? "kiku-native") === "kiku-native";
  const sources = resolveProjectSources({ cwd: rootDir, explicit: options });
  const conventionalTheme = join(rootDir, "src", "theme.css");
  if (!sources.themeCssPath && existsSync(conventionalTheme)) sources.themeCssPath = conventionalTheme;
  const boundary = await parseContractBoundary(sources);
  const contract = native && sources.themeCssPath
    ? { ...boundary, theme: parseNativeTheme(sources.themeCssPath) } : boundary;
  const roots = [contentDir];
  const src = join(rootDir, "src");
  const moduleRoots = !options.contentDir && isSourceDirectory(src) ? [src] : roots;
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
  const dts = generateContractDts(contract);

  mkdirSync(dirname(outCssPath), { recursive: true });
  writeFileSync(outCssPath, emitted.css);
  mkdirSync(dirname(outDtsPath), { recursive: true });
  writeFileSync(outDtsPath, dts);

  return {
    cssPath: outCssPath,
    dtsPath: outDtsPath,
    cssBytes: emitted.bytes,
    contractHash: contract.contractHash,
    filesScanned: files.length,
  };
}

export interface WebpackCompilerLike {
  hooks: {
    beforeCompile?: {
      tapPromise: (name: string, fn: () => Promise<void>) => void;
    };
    watchRun?: {
      tapPromise: (name: string, fn: () => Promise<void>) => void;
    };
  };
}

export interface NextWebpackConfigLike {
  plugins?: unknown[];
  [key: string]: unknown;
}

/** Zero-dependency Next.js config wrapper (`withKiku(nextConfig, options)`) regenerating CSS & types cleanly. */
export function withKiku<T extends Record<string, unknown>>(
  nextConfig: T = {} as T,
  options: KikuNextOptions = {}
): T {
  const userWebpack = nextConfig["webpack"] as
    | ((config: NextWebpackConfigLike, ctx: unknown) => NextWebpackConfigLike)
    | undefined;

  return {
    ...nextConfig,
    webpack(config: NextWebpackConfigLike, ctx: unknown) {
      const kikuWebpackPlugin = {
        apply(compiler: WebpackCompilerLike) {
          compiler.hooks.beforeCompile?.tapPromise("KikuNextPlugin", async () => {
            await prepareKikuNextAssets(options);
          });
          compiler.hooks.watchRun?.tapPromise("KikuNextPlugin", async () => {
            await prepareKikuNextAssets(options);
          });
        },
      };
      config.plugins = [...(config.plugins ?? []), kikuWebpackPlugin];
      return userWebpack ? userWebpack(config, ctx) : config;
    },
  };
}
