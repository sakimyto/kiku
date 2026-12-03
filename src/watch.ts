import { type FSWatcher, mkdirSync, readdirSync, watch, writeFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { compileProject, type CompileProjectOptions } from "./compile-project.ts";
import { getContractDependencies } from "./contract.ts";
import { isSourceDirectory } from "./source-walker.ts";
import { generateContractDts } from "./typegen.ts";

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

const sourceExtension = /\.(tsx?|jsx?|[cm][jt]s|html?|astro|svelte|vue|css)$/i;

function excluded(name: string) {
  return name.startsWith(".") || name === "node_modules";
}

function sourceDirectories(root: string): string[] {
  const dirs = [root];
  for (const dir of dirs) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && !excluded(entry.name)) dirs.push(resolve(dir, entry.name));
    }
  }
  return dirs;
}

export async function watchKikuProject(options: CompileProjectOptions & {
  readonly outCssPath: string;
  readonly outDtsPath?: string;
  readonly debounceMs?: number;
  readonly onRebuild?: (res: WatchBuildResult) => void;
}): Promise<WatchController> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const target = resolve(cwd, options.targetDir);
  const sourceRoot = isSourceDirectory(target) ? target : dirname(target);
  const absOutCss = resolve(cwd, options.outCssPath);
  const absOutDts = options.outDtsPath ? resolve(cwd, options.outDtsPath) : undefined;
  const watchers = new Map<string, FSWatcher>();
  let inputs = new Set<string>();
  let recursive = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let building = false;
  let pending = false;

  function reportError(err: unknown) {
    console.error(JSON.stringify({ event: "error", message: err instanceof Error ? err.message : String(err) }));
  }

  function schedule() {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (building) {
        pending = true;
        return;
      }
      building = true;
      try {
        const result = await rebuild();
        if (!stopped) options.onRebuild?.(result);
      } catch (err) {
        reportError(err);
      } finally {
        building = false;
        if (pending) {
          pending = false;
          schedule();
        }
      }
    }, options.debounceMs ?? 60);
  }

  function addWatcher(dir: string, deep: boolean) {
    if (watchers.has(dir)) return;
    const watcher = watch(dir, { recursive: deep }, (event, filename) => {
      if (!filename) return schedule();
      const path = resolve(dir, filename);
      if (path === absOutCss || path === absOutDts) return;
      if (inputs.has(path)) return schedule();
      const parts = relative(sourceRoot, path).split(sep);
      if (parts.some(excluded) || (target !== sourceRoot && path !== target)) return;
      if (sourceExtension.test(path) || (event === "rename" && isSourceDirectory(path))) schedule();
    });
    watcher.on("error", reportError);
    watchers.set(dir, watcher);
  }

  function syncWatchers() {
    if (stopped) return;
    if (recursive) {
      try {
        addWatcher(sourceRoot, true);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM") throw err;
        recursive = false;
      }
    }
    const dirs = new Set(recursive ? [sourceRoot] : sourceDirectories(sourceRoot));
    for (const path of inputs) dirs.add(dirname(path));
    for (const dir of dirs) addWatcher(dir, false);
    for (const [dir, watcher] of watchers) {
      if (!dirs.has(dir)) {
        watcher.close();
        watchers.delete(dir);
      }
    }
  }

  async function rebuild(): Promise<WatchBuildResult> {
    const start = performance.now();
    const project = await compileProject(options);
    const emitted = project.emitCss();
    inputs = new Set([...project.inputs, ...(project.contractPath ? getContractDependencies(project.contractPath) : [])]);
    syncWatchers();
    mkdirSync(dirname(absOutCss), { recursive: true });
    writeFileSync(absOutCss, emitted.css);
    if (absOutDts) {
      mkdirSync(dirname(absOutDts), { recursive: true });
      writeFileSync(absOutDts, generateContractDts(project.contract));
    }
    return {
      filesScanned: project.files.length,
      usedUtilitiesCount: project.usedUtilities.length,
      cssBytes: emitted.bytes,
      cssGzipBytes: emitted.gzipBytes,
      outCssPath: absOutCss,
      ...(absOutDts ? { outDtsPath: absOutDts } : {}),
      contractHash: project.contract.contractHash,
      durationMs: Number((performance.now() - start).toFixed(2)),
    };
  }

  function stop() {
    stopped = true;
    clearTimeout(timer);
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
  }

  try {
    return { initial: await rebuild(), rebuild, stop };
  } catch (err) {
    stop();
    throw err;
  }
}
