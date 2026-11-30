import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { emitContractCss } from "./compiler.ts";
import { loadProjectContract, scanProjectUsage } from "./project-scan.ts";
import { generateContractDts } from "./typegen.ts";
import type { CompileBackend } from "./types.ts";

export interface KikuNextOptions {
  readonly rootDir?: string;
  readonly contentDir?: string;
  readonly designMdPath?: string;
  readonly themeCssPath?: string;
  readonly contractPath?: string;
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
export async function prepareKikuNextAssets(options: KikuNextOptions = {}): Promise<KikuNextPrepareResult> {
  const rootDir = resolve(options.rootDir ?? process.cwd());
  const contentDir = resolve(options.contentDir ?? rootDir);
  const outCssPath = resolve(options.outCssPath ?? join(rootDir, ".kiku", "kiku.css"));
  const outDtsPath = resolve(options.outDtsPath ?? join(rootDir, ".kiku", "kiku.d.ts"));

  const contract = await loadProjectContract({ ...options, rootDir });
  const scan = scanProjectUsage([contentDir], contract, rootDir);
  const emitted = emitContractCss(contract, {
    backend: options.backend ?? "kiku-native",
    usedUtilities: scan.usedUtilities,
    usedElements: scan.usedElements,
    minify: options.minify,
    scope: options.scope,
    treeShake: options.treeShake,
  });

  mkdirSync(dirname(outCssPath), { recursive: true });
  writeFileSync(outCssPath, emitted.css);
  mkdirSync(dirname(outDtsPath), { recursive: true });
  writeFileSync(outDtsPath, generateContractDts(contract));

  return { cssPath: outCssPath, dtsPath: outDtsPath, cssBytes: emitted.bytes, contractHash: contract.contractHash, filesScanned: scan.files.length };
}

export interface WebpackCompilerLike {
  hooks: {
    beforeCompile?: { tapPromise: (name: string, fn: () => Promise<void>) => void };
    watchRun?: { tapPromise: (name: string, fn: () => Promise<void>) => void };
  };
}

export interface NextWebpackConfigLike {
  plugins?: unknown[];
  [key: string]: unknown;
}

/** Zero-dependency Next.js config wrapper (`withKiku(nextConfig, options)`) regenerating CSS & types cleanly. */
export function withKiku<T extends Record<string, unknown>>(nextConfig: T = {} as T, options: KikuNextOptions = {}): T {
  const userWebpack = nextConfig["webpack"] as ((config: NextWebpackConfigLike, ctx: unknown) => NextWebpackConfigLike) | undefined;
  return {
    ...nextConfig,
    webpack(config: NextWebpackConfigLike, ctx: unknown) {
      config.plugins = [...(config.plugins ?? []), {
        apply(compiler: WebpackCompilerLike) {
          compiler.hooks.beforeCompile?.tapPromise("KikuNextPlugin", async () => { await prepareKikuNextAssets(options); });
          compiler.hooks.watchRun?.tapPromise("KikuNextPlugin", async () => { await prepareKikuNextAssets(options); });
        },
      }];
      return userWebpack ? userWebpack(config, ctx) : config;
    },
  };
}
