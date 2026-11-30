import { existsSync, readFileSync } from "node:fs";
import { emitContractCss, transformSource } from "./compiler.ts";
import { loadProjectContract, UI_FILE_RE } from "./project-scan.ts";
import type { CompileBackend, CompiledContract } from "./types.ts";

export interface KikuVitePluginOptions {
  readonly designMdPath?: string;
  readonly themeCssPath?: string;
  readonly contractPath?: string;
  readonly backend?: CompileBackend;
  readonly scope?: string;
  readonly treeShake?: boolean;
  readonly devInstrumentation?: boolean;
}

export interface KikuVitePlugin {
  readonly name: string;
  readonly enforce: "pre";
  configResolved: (config: { command: "serve" | "build"; root?: string }) => void;
  resolveId: (id: string) => string | null;
  load: (id: string) => Promise<string | null>;
  transform: (code: string, id: string) => Promise<{ code: string; map: null } | null>;
  handleHotUpdate: (ctx: {
    file: string;
    server?: { moduleGraph?: { getModuleById: (id: string) => unknown; invalidateModule: (mod: unknown) => void } };
  }) => unknown[] | void;
}

export const VIRTUAL_CSS_ID = "virtual:kiku.css";
export const RESOLVED_VIRTUAL_CSS_ID = "\0virtual:kiku.css";

/** Zero-dependency Vite / Rollup / Rolldown plugin for kiku. */
export function kikuVitePlugin(options: KikuVitePluginOptions = {}): KikuVitePlugin {
  let isDev = false;
  let rootDir = process.cwd();
  let cachedContract: CompiledContract | null = null;
  const usedByFile = new Map<string, Set<string>>();
  const elementsByFile = new Map<string, Set<string>>();

  const ensureContract = async (): Promise<CompiledContract> =>
    (cachedContract ??= await loadProjectContract({ ...options, rootDir }));

  return {
    name: "kiku",
    enforce: "pre",
    configResolved(config) {
      isDev = config.command === "serve";
      if (config.root) rootDir = config.root;
    },
    resolveId(id) {
      return id === VIRTUAL_CSS_ID || id.startsWith(`${VIRTUAL_CSS_ID}?`) ? RESOLVED_VIRTUAL_CSS_ID : null;
    },
    async load(id) {
      if (id !== RESOLVED_VIRTUAL_CSS_ID && !id.startsWith(`${RESOLVED_VIRTUAL_CSS_ID}?`)) return null;
      const contract = await ensureContract();
      const allUtilities = new Set<string>(), allElements = new Set<string>();
      for (const s of usedByFile.values()) for (const c of s) allUtilities.add(c);
      for (const s of elementsByFile.values()) for (const e of s) allElements.add(e);
      return emitContractCss(contract, {
        backend: options.backend ?? "tailwind-v4",
        usedUtilities: Array.from(allUtilities),
        usedElements: Array.from(allElements),
        scope: options.scope,
        treeShake: options.treeShake,
      }).css;
    },
    async transform(code, id) {
      const cleanId = id.split("?")[0] ?? id;
      if (cleanId.includes("node_modules") || !UI_FILE_RE.test(cleanId)) return null;
      const contract = await ensureContract();
      const res = transformSource(code, cleanId, contract, { devInstrumentation: options.devInstrumentation ?? isDev, cwd: rootDir });
      usedByFile.set(cleanId, new Set(res.usedUtilities));
      elementsByFile.set(cleanId, new Set(res.usedElements));
      if (res.staticFolds === 0 && res.dynamicLookups === 0 && res.instrumentedElements === 0) return null;
      return { code: res.code, map: null };
    },
    handleHotUpdate(ctx) {
      if (/(?:DESIGN\.md|theme\.css|kiku\.contract\.(?:ts|json))$/.test(ctx.file)) {
        cachedContract = null;
        const mod = ctx.server?.moduleGraph?.getModuleById(RESOLVED_VIRTUAL_CSS_ID);
        if (mod) {
          ctx.server?.moduleGraph?.invalidateModule(mod);
          return [mod];
        }
      }
    },
  };
}

export function loadContractSyncFallback(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}
