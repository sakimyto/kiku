import { lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const SOURCE_FILE = /\.(tsx|jsx|html|htm|astro|svelte|vue)$/i;

export function isSupportedUiSourceFile(filePath: string): boolean {
  return SOURCE_FILE.test(filePath);
}

export function isTestSourcePath(relPosixPath: string): boolean {
  const segments = relPosixPath.split("/").filter((s) => s.length > 0 && s !== ".");
  const file = segments.at(-1) ?? "";
  return /\.(test|spec)\.[^.]+$/i.test(file) || segments.slice(0, -1).includes("__tests__");
}

export function hasIgnoredDirectorySegment(relPosixPath: string, includeDist = false): boolean {
  const segments = relPosixPath.split("/").filter((s) => s.length > 0 && s !== ".");
  return segments.some(
    (seg) => seg.startsWith(".") || seg === "node_modules" || (!includeDist && seg === "dist")
  );
}

function statSourcePath(path: string) {
  const entry = lstatSync(path);
  return entry.isSymbolicLink() ? statSync(realpathSync(path)) : entry;
}

function skipMissing(error: unknown, allowPermission = false): void {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") return;
  if (allowPermission && (code === "EACCES" || code === "EPERM" || code === "EBUSY")) return;
  throw error;
}

export function isSourceDirectory(path: string): boolean {
  try {
    return statSourcePath(path).isDirectory();
  } catch (error) {
    skipMissing(error, true);
    return false;
  }
}

/** Keep a deleted leaf comparable with paths reached through an existing directory alias. */
export function canonicalPath(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync.native(absolute);
  } catch (error) {
    skipMissing(error, true);
    const parent = dirname(absolute);
    return parent === absolute ? absolute : join(canonicalPath(parent), basename(absolute));
  }
}

export function isWithin(root: string, file: string): boolean {
  const rel = relative(root, file);
  return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

// The CLI passes the collected list through to formatFiles. Retain its explicit
// roots so a nested junction cannot expand the scope of a write.
const collectionRoots = new WeakMap<readonly string[], readonly string[]>();
export function sourceRoots(files: readonly string[]): readonly string[] | undefined {
  return collectionRoots.get(files);
}

/** Follow directory links once per canonical directory, including across content roots. */
export function collectSources(
  roots: readonly string[],
  options: { includeDist?: boolean; allowAnyRootFile?: boolean; excludeTests?: boolean; cssOnly?: boolean; containmentRoot?: string } = {},
): string[] {
  const files: string[] = [];
  const visitedDirs = new Set<string>();
  const canonContainment = options.containmentRoot ? canonicalPath(options.containmentRoot) : undefined;

  const walk = (path: string, root = false) => {
    try {
      const stat = statSourcePath(path);
      if (stat.isFile()) {
        if (canonContainment && !isWithin(canonContainment, realpathSync.native(path))) return;
        if (!root && options.excludeTests && /\.(test|spec)\.[^.]+$/i.test(basename(path))) return;
        if ((options.cssOnly ? /\.css$/i : SOURCE_FILE).test(path) || (root && options.allowAnyRootFile)) files.push(path);
        return;
      }
      if (!stat.isDirectory() || (!root && options.excludeTests && basename(path) === "__tests__")) return;
      const canonical = realpathSync.native(path);
      if (canonContainment && !isWithin(canonContainment, canonical)) return;
      if (visitedDirs.has(canonical)) return;
      const entries = readdirSync(path);
      visitedDirs.add(canonical);
      for (const entry of entries) {
        if (entry.startsWith(".") || entry === "node_modules" || (!options.includeDist && entry === "dist")) continue;
        walk(join(path, entry));
      }
    } catch (error) {
      skipMissing(error, !root);
    }
  };

  for (const root of roots) walk(resolve(root), true);
  collectionRoots.set(files, roots.map(root => resolve(root)));
  return files;
}
