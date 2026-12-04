import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  collectNativeModuleFiles, compileSourceFiles, emitContractCss, parseNativeTheme, transformSource,
  type SourceCompilation,
} from "./compiler.ts";
import { readCssWithLocalImports, getContractDependencies, parseContractBoundary } from "./contract.ts";
import { resolveProjectSources } from "./project-sources.ts";
import { canonicalPath, collectSources, isSourceDirectory } from "./source-walker.ts";
import type { CompileBackend, CompiledContract } from "./types.ts";

export interface KikuVitePluginOptions {
  readonly designMdPath?: string;
  readonly themeCssPath?: string;
  readonly contractPath?: string;
  readonly tokensJsonPath?: string;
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
  watcher?: { add(paths: string[]): unknown };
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
  watchChange: (id: string, change: { event: "create" | "update" | "delete" }) => Promise<void>;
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
  const backend: CompileBackend = options.backend ?? "kiku-native";
  const native = backend === "kiku-native";
  let cachedContract: Promise<CompiledContract> | undefined;
  let scanned = false;
  let watcher: DevServer<unknown>["watcher"];
  let refreshCss: (() => Promise<void>) | undefined;
  const watchedPaths = new Set<string>();
  const usage = new Map<string, Usage>();
  const knownFiles = new Set<string>();

  const aliases = new Map<string, string>();
  function fileKey(id: string, deleted = false): string {
    const logical = resolve(rootDir, id);
    if (deleted) return aliases.get(logical) ?? canonicalPath(logical);
    const previous = aliases.get(logical);
    const canonical = canonicalPath(logical);
    aliases.set(logical, canonical);
    if (previous && previous !== canonical && ![...aliases.values()].includes(previous)) {
      usage.delete(previous);
      knownFiles.delete(previous);
    }
    return canonical;
  }

  function watchConfigFiles(configFiles?: readonly string[]) {
    if (!configFiles?.length) return;
    const added: string[] = [];
    for (const file of configFiles) {
      const canonical = canonicalPath(file);
      for (const entry of [file, canonical]) {
        if (!watchedPaths.has(entry)) {
          watchedPaths.add(entry);
          added.push(entry);
        }
      }
    }
    if (added.length) watcher?.add(added);
  }

  async function loadContract(): Promise<CompiledContract> {
    const sources = resolveProjectSources({ cwd: rootDir, target: options.srcDir, explicit: options });
    const boundary = await parseContractBoundary(sources);
    const dependencies = sources.contractPath ? getContractDependencies(sources.contractPath) : [];
    watchedPaths.clear();
    const cssInputs = new Set<string>();
    if (sources.themeCssPath) readCssWithLocalImports(sources.themeCssPath, undefined, cssInputs);
    for (const path of [...Object.values(sources), ...dependencies, ...cssInputs]) {
      if (path) {
        watchedPaths.add(path);
        watchedPaths.add(fileKey(path));
      }
    }
    watcher?.add([...watchedPaths]);
    const { themeCssPath } = sources;
    return native && themeCssPath ? { ...boundary, theme: parseNativeTheme(themeCssPath) } : boundary;
  }

  const ensureContract = () => cachedContract ??= loadContract();

  function scan(contract: CompiledContract) {
    if (!native || scanned) return;
    const src = join(rootDir, "src");
    const dir = resolve(rootDir, options.srcDir ?? (isSourceDirectory(src) ? src : rootDir));
    const files = new Set<string>([
      ...collectSources(options.srcDir ? [dir] : [rootDir], { excludeTests: true }),
      ...collectNativeModuleFiles(dir),
    ]);
    // Preserve transformed modules outside srcDir (e.g. shared workspace components) across rescans.
    for (const file of knownFiles) {
      if (existsSync(file)) files.add(file);
      else knownFiles.delete(file);
    }
    for (const path of files) {
      const key = fileKey(path);
      if (!usage.has(key)) {
        const compiled = compileSourceFiles([path], contract, { cwd: rootDir, discoverClassHelpers: true });
        watchConfigFiles(compiled.configFiles);
        usage.set(key, compiled);
      }
    }
    scanned = true;
  }

  function updateUsage(path: string, { usedUtilities, usedElements }: Usage) {
    knownFiles.add(path);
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

    async watchChange(id, { event }) {
      if (id.startsWith("\0")) return;
      const path = id.split("?")[0] ?? id;
      const key = fileKey(path, event === "delete");
      const watchedInput = watchedPaths.has(path) || watchedPaths.has(key);
      if (watchedInput) {
        cachedContract = undefined;
        if (native) {
          usage.clear();
          scanned = false;
        }
        if (isDev) await refreshCss?.();
        return;
      }
      if (event === "delete") {
        for (const [alias, canonical] of aliases) if (canonical === key) aliases.delete(alias);
        knownFiles.delete(key);
        if (native) {
          const had = usage.has(key);
          usage.clear();
          scanned = false;
          if (had && isDev) await refreshCss?.();
        } else if (usage.delete(key) && isDev) {
          await refreshCss?.();
        }
      } else if (native && (usage.has(key) || /\.(?:[cm]?[jt]sx?|html?|astro|svelte|vue)$/i.test(path))) {
        // Clear cached importer extractions too so helper module edits invalidate callers.
        usage.clear();
        scanned = false;
        if (isDev) await refreshCss?.();
      }
    },

    async buildStart() {
      aliases.clear();
      knownFiles.clear();
      if (native) {
        usage.clear();
        scanned = false;
      }
      cachedContract = undefined;
      scan(await ensureContract());
    },

    configureServer(server) {
      watcher = server.watcher;
      watcher?.add([...watchedPaths]);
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
        backend,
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
      watchConfigFiles(res.configFiles);
      if (updateUsage(fileKey(cleanId), res) && native && isDev) await refreshCss?.();

      if (res.staticFolds === 0 && res.dynamicLookups === 0 && res.instrumentedElements === 0) {
        return null;
      }
      return { code: res.code, map: null };
    },

    handleHotUpdate(ctx) {
      const f = ctx.file;
      const canonical = fileKey(f, !existsSync(f));
      if (
        watchedPaths.has(f) || watchedPaths.has(canonical) ||
        ["DESIGN.md", "theme.css", "tokens.json", "kiku.contract.ts", "kiku.contract.json"]
          .some(name => canonicalPath(resolve(rootDir, name)) === canonical)
      ) {
        cachedContract = undefined;
        if (native) {
          scanned = false;
          usage.clear();
        }
      } else if (native && (usage.has(canonical) || /\.(?:[cm]?[jt]sx?|html?|astro|svelte|vue)$/i.test(f))) {
        // HTML, helper modules, and aliased files can receive HMR and invalidate callers.
        usage.clear();
        scanned = false;
      } else {
        return;
      }
      const mod = ctx.server?.moduleGraph?.getModuleById(RESOLVED_VIRTUAL_CSS_ID);
      if (mod) {
        ctx.server?.moduleGraph.invalidateModule(mod);
        return [...new Set([...(ctx.modules ?? []), mod])];
      }
    },
  };
}

export function loadContractSyncFallback(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}
