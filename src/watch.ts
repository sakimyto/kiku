import { type FSWatcher, mkdirSync, readdirSync, statSync, watch, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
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

function safeStat(path: string) {
  try {
    return statSync(path, { bigint: true, throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

function symlinkedSubdirectories(root: string): { targets: string[]; links: string[] } {
  const targets = new Set<string>();
  const links = new Set<string>();
  const visited = new Set<string>();
  const walk = (dir: string) => {
    const canonical = canonicalPath(dir);
    if (visited.has(canonical)) return;
    visited.add(canonical);
    let entries;
    try {
      entries = readdirSync(canonical, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (excluded(entry.name)) continue;
      const child = resolve(canonical, entry.name);
      if (entry.isSymbolicLink() && isSourceDirectory(child)) {
        links.add(child);
        const target = canonicalPath(child);
        targets.add(target);
        walk(target);
      } else if (entry.isDirectory()) {
        walk(child);
      }
    }
  };
  if (isSourceDirectory(root)) walk(root);
  return { targets: [...targets], links: [...links] };
}

function sourceDirectories(root: string): string[] {
  const dirs = new Set<string>();
  if (isSourceDirectory(root)) dirs.add(canonicalPath(root));
  for (const dir of dirs) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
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
  const nativeRecursive = process.platform === "win32" || process.platform === "darwin";
  const absOutCss = resolve(cwd, options.outCssPath);
  const absOutDts = options.outDtsPath ? resolve(cwd, options.outDtsPath) : undefined;
  const watchers = new Map<string, { watcher: FSWatcher; ino: bigint; recursive: boolean }>();
  let inputs = new Set<string>();
  let sourceDirs = new Set<string>();
  let dirLinks = new Set<string>();
  let recursiveDirs = new Set<string>();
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
    // On Windows/macOS, watch sourceRoot recursively instead of opening handles on every nested subdirectory,
    // avoiding Windows delete-pending EPERM locks when nested directories are removed and recreated.
    recursiveDirs = new Set<string>();
    const dirs = new Set<string>();
    const linkedSubdirs = directoryTarget ? symlinkedSubdirectories(sourceRoot) : { targets: [], links: [] };
    dirLinks = new Set(linkedSubdirs.links);
    if (directoryTarget && nativeRecursive) {
      if (isSourceDirectory(sourceRoot)) {
        const rootCanonical = canonicalPath(sourceRoot);
        recursiveDirs.add(rootCanonical);
        dirs.add(rootCanonical);
      }
      for (const linked of linkedSubdirs.targets) {
        recursiveDirs.add(linked);
        dirs.add(linked);
      }
    } else {
      for (const d of sourceDirs) dirs.add(d);
    }
    const coveredByRecursive = (dir: string) =>
      [...recursiveDirs].some(root => dir === root || dir.startsWith(root.endsWith(sep) ? root : root + sep));
    anchors = new Set<string>();
    // Watch the nearest existing parent as well, so a removed directory can return.
    for (const path of [sourceRoot, ...inputs, ...Array.from(inputs, path => dirname(path))]) {
      let child = canonicalPath(path);
      let parent = dirname(child);
      while (!isSourceDirectory(parent) && dirname(parent) !== parent) {
        child = parent;
        parent = dirname(child);
      }
      if (!coveredByRecursive(parent)) dirs.add(parent);
      anchors.add(child);
    }

    for (const [dir, { watcher, ino, recursive }] of watchers) {
      const wantRecursive = recursiveDirs.has(dir);
      if (!dirs.has(dir) || recursive !== wantRecursive || safeStat(dir)?.ino !== ino) {
        watcher.close();
        watchers.delete(dir);
      }
    }
    for (const dir of dirs) {
      if (watchers.has(dir)) continue;
      const stat = safeStat(dir);
      if (!stat?.isDirectory()) continue;
      const recursive = recursiveDirs.has(dir);
      const anchorChanged = (p: string) => {
        const existing = watchers.get(p);
        if (!existing) return true;
        const current = safeStat(p);
        return !current?.isDirectory() || current.ino !== existing.ino;
      };
      const watcher = watch(dir, { recursive }, (event, filename) => {
        try {
          if (!filename) return schedule();
          const path = canonicalPath(resolve(dir, filename));
          if (path === canonicalPath(absOutCss) || (absOutDts && path === canonicalPath(absOutDts))) return;
          if (inputs.has(path) || (anchors.has(path) && anchorChanged(path))) return schedule();
          if ((!recursive && !sourceDirs.has(dir)) || filename.split(/[\\/]/).some(excluded) || (!directoryTarget && path !== canonicalPath(target))) return;
          if (sourceExtension.test(path) || (event === "rename" && (sourceDirs.has(path) || dirLinks.has(path) || isSourceDirectory(path)))) schedule();
        } catch {
          schedule();
        }
      });
      watcher.on("error", err => {
        watcher.close();
        if (watchers.get(dir)?.watcher === watcher) watchers.delete(dir);
        reportError(err);
        schedule();
      });
      watchers.set(dir, { watcher, ino: stat.ino, recursive });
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
