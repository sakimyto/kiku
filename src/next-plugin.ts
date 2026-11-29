import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { emitContractCss, transformSource } from "./compiler.ts";
import { parseContractBoundary } from "./contract.ts";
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

function collectFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (cur: string) => {
    for (const entry of readdirSync(cur)) {
      if (entry === "node_modules" || entry.startsWith(".") || entry === "dist") continue;
      const full = join(cur, entry);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (/\.(tsx|jsx|html|htm|astro|svelte|vue)$/i.test(entry)) out.push(full);
    }
  };
  walk(dir);
  return out;
}

/** Generate `.kiku/kiku.css` and `.kiku/kiku.d.ts` for Next.js / Webpack builds. */
export async function prepareKikuNextAssets(
  options: KikuNextOptions = {}
): Promise<KikuNextPrepareResult> {
  const rootDir = resolve(options.rootDir ?? process.cwd());
  const contentDir = resolve(options.contentDir ?? rootDir);
  const designMdPath = options.designMdPath ?? join(rootDir, "DESIGN.md");
  const themeCssPath = options.themeCssPath ?? join(rootDir, "theme.css");
  const tsContract = join(rootDir, "kiku.contract.ts");
  const jsonContract = join(rootDir, "kiku.contract.json");
  const contractPath =
    options.contractPath ??
    (existsSync(tsContract) ? tsContract : existsSync(jsonContract) ? jsonContract : tsContract);
  const outCssPath = resolve(options.outCssPath ?? join(rootDir, ".kiku", "kiku.css"));
  const outDtsPath = resolve(options.outDtsPath ?? join(rootDir, ".kiku", "kiku.d.ts"));

  const contract = await parseContractBoundary({
    designMdPath: existsSync(designMdPath) ? designMdPath : undefined,
    themeCssPath: existsSync(themeCssPath) ? themeCssPath : undefined,
    contractPath: existsSync(contractPath) ? contractPath : undefined,
  });

  const files = collectFiles(contentDir);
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
