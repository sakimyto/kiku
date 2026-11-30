import { existsSync, type FSWatcher, mkdirSync, statSync, watch, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { emitContractCss } from "./compiler.ts";
import { loadProjectContract, scanProjectUsage } from "./project-scan.ts";
import { generateContractDts } from "./typegen.ts";
import type { CompileBackend } from "./types.ts";

export interface WatchBuildResult {
  readonly filesScanned: number;
  readonly usedUtilitiesCount: number;
  readonly cssBytes: number;
  readonly cssGzipBytes: number;
  readonly outCssPath: string;
  readonly outDtsPath?: string;
  readonly contractHash: string;
  readonly durationMs: number;
}

export interface WatchController {
  readonly initial: WatchBuildResult;
  readonly rebuild: () => Promise<WatchBuildResult>;
  readonly stop: () => void;
}

/** Watch project source and contract files, rebuilding contract CSS (and optional `.d.ts`) incrementally. */
export async function watchKikuProject(options: {
  readonly targetDir: string;
  readonly cwd?: string;
  readonly designMdPath?: string;
  readonly themeCssPath?: string;
  readonly contractPath?: string;
  readonly backend?: CompileBackend;
  readonly outCssPath: string;
  readonly outDtsPath?: string;
  readonly minify?: boolean;
  readonly scope?: string;
  readonly treeShake?: boolean;
  readonly debounceMs?: number;
  readonly onRebuild?: (res: WatchBuildResult) => void;
}): Promise<WatchController> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const absTarget = resolve(cwd, options.targetDir);
  const absOutCss = resolve(cwd, options.outCssPath);
  const absOutDts = options.outDtsPath ? resolve(cwd, options.outDtsPath) : undefined;
  const contractPath = options.contractPath ?? join(cwd, "kiku.contract.ts");

  const rebuild = async (): Promise<WatchBuildResult> => {
    const start = performance.now();
    const contract = await loadProjectContract({
      rootDir: cwd,
      designMdPath: options.designMdPath,
      themeCssPath: options.themeCssPath,
      contractPath: options.contractPath,
    });
    const scan = scanProjectUsage([absTarget], contract, cwd);
    const emitted = emitContractCss(contract, {
      backend: options.backend ?? "kiku-native",
      usedUtilities: scan.usedUtilities,
      usedElements: scan.usedElements,
      minify: options.minify,
      scope: options.scope,
      treeShake: options.treeShake,
    });

    mkdirSync(dirname(absOutCss), { recursive: true });
    writeFileSync(absOutCss, emitted.css);
    if (absOutDts) {
      mkdirSync(dirname(absOutDts), { recursive: true });
      writeFileSync(absOutDts, generateContractDts(contract));
    }
    return {
      filesScanned: scan.files.length,
      usedUtilitiesCount: scan.usedUtilities.length,
      cssBytes: emitted.bytes,
      cssGzipBytes: emitted.gzipBytes,
      outCssPath: absOutCss,
      ...(absOutDts ? { outDtsPath: absOutDts } : {}),
      contractHash: contract.contractHash,
      durationMs: Number((performance.now() - start).toFixed(2)),
    };
  };

  const initial = await rebuild();
  const watchers: FSWatcher[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const scheduleRebuild = () => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      if (stopped) return;
      try {
        const res = await rebuild();
        if (!stopped) options.onRebuild?.(res);
      } catch { /* ignore transient partial writes */ }
    }, options.debounceMs ?? 60);
  };

  const watchDirs = new Set<string>([
    existsSync(absTarget) ? (statSync(absTarget).isDirectory() ? absTarget : dirname(absTarget)) : cwd,
    dirname(resolve(contractPath)),
  ]);
  const outBase = absOutCss.split("/").pop();
  for (const dir of watchDirs) {
    if (!existsSync(dir)) continue;
    try {
      watchers.push(watch(dir, { recursive: process.platform === "darwin" || process.platform === "win32" }, (_e, fn) => {
        if (!fn) { scheduleRebuild(); return; }
        const s = String(fn);
        if (s.startsWith(".kiku") || s.startsWith("dist") || s === outBase) return;
        if (/\.(tsx|jsx|html|htm|astro|svelte|vue|css|md|ts|json)$/i.test(s)) scheduleRebuild();
      }));
    } catch { /* ignore unsupported watch dir */ }
  }

  return {
    initial,
    rebuild,
    stop: () => {
      stopped = true;
      if (timer) { clearTimeout(timer); timer = null; }
      for (const w of watchers) { try { w.close(); } catch { /* ignore */ } }
      watchers.length = 0;
    },
  };
}
