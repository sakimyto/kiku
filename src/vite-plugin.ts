import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  collectNativeModuleFiles, compileSourceFiles, emitContractCss, parseNativeTheme, transformSource,
  type SourceCompilation,
} from "./compiler.ts";
import { getContractDependencies, parseContractBoundary } from "./contract.ts";
import { collectSources, isSourceDirectory } from "./source-walker.ts";
import type { CompileBackend, CompiledContract } from "./types.ts";

export interface KikuVitePluginOptions {
  readonly designMdPath?: string;
  readonly themeCssPath?: string;
  readonly contractPath?: string;
  readonly backend?: CompileBackend;
  readonly srcDir?: string;
  readonly scope?: string;
  readonly treeShake?: boolean;
  readonly devInstrumentation?: boolean;
}

type Usage = Pick<SourceCompilation, "usedUtilities" | "usedElements">;

function sameMembers(before: readonly string[], after: readonly string[]): boolean {
  const seen = new Set(before);
  return seen.size === new Set(after).size && after.every(item => seen.has(item));
}

interface DevServer<Module> {
  moduleGraph: {
    getModuleById(id: string): Module | undefined;
    invalidateModule(mod: Module): void;
  };
  reloadModule?(mod: Module): Promise<void>;
}

export interface KikuVitePlugin {
  readonly name: string;
  readonly enforce: "pre";
  configResolved: (config: { command: "serve" | "build"; root?: string }) => void;
  buildStart: () => Promise<void>;
  configureServer: <Module>(server: DevServer<Module>) => void;
  resolveId: (id: string) => string | null;
  load: (id: string) => Promise<string | null>;
  transform: (
    code: string,
    id: string
  ) => Promise<{ code: string; map: null } | null>;
  handleHotUpdate: <Module>(ctx: {
    file: string;
    server?: DevServer<Module>;
    modules?: Module[];
  }) => Module[] | void;
}

export const VIRTUAL_CSS_ID = "virtual:kiku.css";
export const RESOLVED_VIRTUAL_CSS_ID = "\0virtual:kiku.css";

/** Zero-dependency Vite / Rollup / Rolldown plugin for kiku. */
export function kikuVitePlugin(options: KikuVitePluginOptions = {}): KikuVitePlugin {
  let isDev = false;
  let rootDir = process.cwd();
  const native = options.backend === "kiku-native";
  let cachedContract: Promise<CompiledContract> | undefined;
  let scanned = false;
  let themeCssPath: string | undefined;
  let refreshCss: (() => Promise<void>) | undefined;
  const contractDeps = new Set<string>();
  const usage = new Map<string, Usage>();


  function findTheme(): string | undefined {
    const conventional = resolve(rootDir, options.themeCssPath ?? "theme.css");
    if (existsSync(conventional)) return conventional;
    if (!native || options.themeCssPath) return undefined;
    const entries = collectSources([rootDir], { cssOnly: true }).filter(path =>
      /(?:^|[;{}])\s*@import\s+(["'])tailwindcss\1(?=\s|;|$)/m.test(
        readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "")
      )
    );
    if (entries.length > 1) throw new Error("Multiple Tailwind CSS entries found. Set themeCssPath to select one.");
    return entries[0];
  }

  async function loadContract(): Promise<CompiledContract> {
    const designMdPath = resolve(rootDir, options.designMdPath ?? "DESIGN.md");
    themeCssPath = findTheme();
    const tsContract = join(rootDir, "kiku.contract.ts");
    const jsonContract = join(rootDir, "kiku.contract.json");
    const contractPath =
      (options.contractPath && resolve(rootDir, options.contractPath)) ??
      (existsSync(tsContract) ? tsContract : existsSync(jsonContract) ? jsonContract : tsContract);
    const boundary = await parseContractBoundary({
      designMdPath: existsSync(designMdPath) ? designMdPath : undefined,
      themeCssPath,
      tokensJsonPath: native ? join(rootDir, "tokens.json") : undefined,
      contractPath: existsSync(contractPath) ? contractPath : undefined,
    });
    contractDeps.clear();
    if (existsSync(contractPath)) {
      contractDeps.add(contractPath);
      try {
        contractDeps.add(realpathSync(contractPath));
      } catch {
        // ignore
      }
      for (const dep of getContractDependencies(contractPath)) {
        contractDeps.add(dep);
      }
    }
    return native && themeCssPath ? { ...boundary, theme: parseNativeTheme(themeCssPath) } : boundary;
  }

  const ensureContract = () => cachedContract ??= loadContract();

  function scan(contract: CompiledContract) {
    if (!native || scanned) return;
    const src = join(rootDir, "src");
    const dir = resolve(rootDir, options.srcDir ?? (isSourceDirectory(src) ? src : rootDir));
    const files = [
      ...collectSources(options.srcDir ? [dir] : [rootDir], { excludeTests: true }),
      ...collectNativeModuleFiles(dir),
    ];
    for (const path of files) {
      if (!usage.has(path)) {
        usage.set(path, compileSourceFiles([path], contract, { cwd: rootDir, discoverClassHelpers: true }));
      }
    }
    scanned = true;
  }

  function updateUsage(path: string, { usedUtilities, usedElements }: Usage) {
    const previous = usage.get(path);
    usage.set(path, { usedUtilities, usedElements });
    return !sameMembers(previous?.usedUtilities ?? [], usedUtilities) ||
      !sameMembers(previous?.usedElements ?? [], usedElements);
  }

  return {
    name: "kiku",
    enforce: "pre",

    configResolved(config) {
      isDev = config.command === "serve";
      if (config.root) rootDir = config.root;
    },

    async buildStart() {
      if (native) {
        usage.clear();
        scanned = false;
        cachedContract = undefined;
        scan(await ensureContract());
      }
    },

    configureServer(server) {
      refreshCss = async () => {
        const mod = server.moduleGraph.getModuleById(RESOLVED_VIRTUAL_CSS_ID);
        if (mod) {
          server.moduleGraph.invalidateModule(mod);
          await server.reloadModule?.(mod);
        }
      };
    },

    resolveId(id) {
      if (id === VIRTUAL_CSS_ID || id.startsWith(`${VIRTUAL_CSS_ID}?`)) {
        return RESOLVED_VIRTUAL_CSS_ID;
      }
      return null;
    },

    async load(id) {
      if (id !== RESOLVED_VIRTUAL_CSS_ID && !id.startsWith(`${RESOLVED_VIRTUAL_CSS_ID}?`)) {
        return null;
      }
      const contract = await ensureContract();
      scan(contract);
      const allUtilities = new Set<string>();
      const allElements = new Set<string>();
      for (const { usedUtilities, usedElements } of usage.values()) {
        for (const cls of usedUtilities) allUtilities.add(cls);
        for (const el of usedElements) allElements.add(el);
      }
      for (const cls of contract.theme?.safelist ?? []) allUtilities.add(cls);
      const emitted = emitContractCss(contract, {
        nativeParity: native,
        backend: options.backend ?? "tailwind-v4",
        usedUtilities: Array.from(allUtilities),
        usedElements: Array.from(allElements),
        scope: options.scope,
        treeShake: options.treeShake,
      });
      return emitted.css;
    },

    async transform(code, id) {
      const cleanId = id.split("?")[0] ?? id;
      if (
        cleanId.includes("node_modules") ||
        cleanId.startsWith("\0") ||
        (!/\.(tsx|jsx|html|htm|astro|svelte|vue)$/i.test(cleanId) && !(native && /\.[cm]?[jt]s$/i.test(cleanId)))
      ) {
        return null;
      }
      const contract = await ensureContract();
      const res = transformSource(code, cleanId, contract, {
        devInstrumentation: options.devInstrumentation ?? isDev,
        cwd: rootDir,
        discoverClassHelpers: native,
      });
      if (updateUsage(cleanId, res) && native && isDev) await refreshCss?.();

      if (res.staticFolds === 0 && res.dynamicLookups === 0 && res.instrumentedElements === 0) {
        return null;
      }
      return { code: res.code, map: null };
    },

    handleHotUpdate(ctx) {
      const f = ctx.file;
      let canonical = f;
      try {
        canonical = realpathSync(f);
      } catch {
        // ignore missing file
      }
      if (
        f === themeCssPath ||
        canonical === themeCssPath ||
        contractDeps.has(f) ||
        contractDeps.has(canonical) ||
        f.endsWith("DESIGN.md") ||
        f.endsWith("theme.css") ||
        f.endsWith("kiku.contract.ts") ||
        f.endsWith("kiku.contract.json")
      ) {
        cachedContract = undefined;
        if (native) {
          scanned = false;
          usage.clear();
        }
        const mod = ctx.server?.moduleGraph?.getModuleById(RESOLVED_VIRTUAL_CSS_ID);
        if (mod) {
          ctx.server?.moduleGraph.invalidateModule(mod);
          return [...new Set([...(ctx.modules ?? []), mod])];
        }
      }
    },
  };
}

export function loadContractSyncFallback(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}
