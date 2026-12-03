import { type FSWatcher, mkdirSync, readdirSync, statSync, watch, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { compileProject, type CompileProjectOptions } from "./compile-project.ts";
import { readCssWithLocalImports, getContractDependencies } from "./contract.ts";
import { canonicalPath, isSourceDirectory } from "./source-walker.ts";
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
  const dirs = new Set<string>();
  if (isSourceDirectory(root)) dirs.add(canonicalPath(root));
  for (const dir of dirs) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = resolve(dir, entry.name);
      if (!excluded(entry.name) && (entry.isDirectory() || entry.isSymbolicLink() && isSourceDirectory(path))) {
        dirs.add(canonicalPath(path));
      }
    }
  }
  return [...dirs];
}

export async function watchKikuProject(options: CompileProjectOptions & {
  readonly outCssPath: string;
  readonly outDtsPath?: string;
  readonly debounceMs?: number;
  readonly onRebuild?: (res: WatchBuildResult) => void;
}): Promise<WatchController> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const target = resolve(cwd, options.targetDir);
  const directoryTarget = isSourceDirectory(target);
  const sourceRoot = directoryTarget ? target : dirname(target);
  const absOutCss = resolve(cwd, options.outCssPath);
  const absOutDts = options.outDtsPath ? resolve(cwd, options.outDtsPath) : undefined;
  const watchers = new Map<string, { watcher: FSWatcher; ino: bigint }>();
  let inputs = new Set<string>();
  let sourceDirs = new Set<string>();
  let anchors = new Set<string>();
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
        try { syncWatchers(); } catch (watchError) { reportError(watchError); }
      } finally {
        building = false;
        if (pending) {
          pending = false;
          schedule();
        }
      }
    }, options.debounceMs ?? 60);
  }

  function syncWatchers() {
    if (stopped) return;
    sourceDirs = new Set(directoryTarget ? sourceDirectories(sourceRoot) : [canonicalPath(sourceRoot), dirname(canonicalPath(target))]);
    const dirs = new Set(sourceDirs);
    anchors = new Set<string>();
    // Watch the nearest existing parent as well, so a removed directory can return.
    for (const path of [sourceRoot, ...inputs, ...Array.from(inputs, path => dirname(path))]) {
      let child = canonicalPath(path);
      let parent = dirname(child);
      while (!isSourceDirectory(parent) && dirname(parent) !== parent) {
        child = parent;
        parent = dirname(child);
      }
      dirs.add(parent);
      anchors.add(child);
    }

    for (const [dir, { watcher, ino }] of watchers) {
      if (!dirs.has(dir) || statSync(dir, { bigint: true, throwIfNoEntry: false })?.ino !== ino) {
        watcher.close();
        watchers.delete(dir);
      }
    }
    for (const dir of dirs) {
      if (watchers.has(dir)) continue;
      const stat = statSync(dir, { bigint: true, throwIfNoEntry: false });
      if (!stat?.isDirectory()) continue;
      const watcher = watch(dir, (event, filename) => {
        if (!filename) return schedule();
        const path = canonicalPath(resolve(dir, filename));
        if (path === canonicalPath(absOutCss) || (absOutDts && path === canonicalPath(absOutDts))) return;
        if (inputs.has(path) || anchors.has(path)) return schedule();
        if (!sourceDirs.has(dir) || excluded(filename) || (!directoryTarget && path !== canonicalPath(target))) return;
        if (sourceExtension.test(path) || (event === "rename" && (sourceDirs.has(path) || isSourceDirectory(path)))) schedule();
      });
      watcher.on("error", err => {
        watcher.close();
        if (watchers.get(dir)?.watcher === watcher) watchers.delete(dir);
        reportError(err);
        schedule();
      });
      watchers.set(dir, { watcher, ino: stat.ino });
    }
  }

  async function rebuild(): Promise<WatchBuildResult> {
    const start = performance.now();
    const project = await compileProject(options);
    const emitted = project.emitCss();
    inputs = new Set([...project.inputs, ...(project.contractPath ? getContractDependencies(project.contractPath) : [])]);
    readCssWithLocalImports(resolve(cwd, options.themeCssPath ?? "theme.css"), undefined, inputs);
    inputs = new Set([...inputs].flatMap(path => [path, canonicalPath(path)]));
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
    for (const { watcher } of watchers.values()) watcher.close();
    watchers.clear();
  }

  try {
    return { initial: await rebuild(), rebuild, stop };
  } catch (err) {
    stop();
    throw err;
  }
}
