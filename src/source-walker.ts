import { lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const SOURCE_FILE = /\.(tsx|jsx|html|htm|astro|svelte|vue)$/i;

function statSourcePath(path: string) {
  const entry = lstatSync(path);
  return entry.isSymbolicLink() ? statSync(realpathSync(path)) : entry;
}

function skipMissing(error: unknown): void {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code !== "ENOENT" && code !== "ENOTDIR" && code !== "ELOOP") throw error;
}

export function isSourceDirectory(path: string): boolean {
  try {
    return statSourcePath(path).isDirectory();
  } catch (error) {
    skipMissing(error);
    return false;
  }
}

/** Follow directory links once per canonical directory, including across content roots. */
export function collectSources(
  roots: readonly string[],
  options: { includeDist?: boolean; allowAnyRootFile?: boolean; excludeTests?: boolean; cssOnly?: boolean } = {},
): string[] {
  const files: string[] = [];
  const visitedDirs = new Set<string>();

  const walk = (path: string, root = false) => {
    try {
      const stat = statSourcePath(path);
      if (stat.isFile()) {
        if (!root && options.excludeTests && /\.(test|spec)\.[^.]+$/i.test(basename(path))) return;
        if ((options.cssOnly ? /\.css$/i : SOURCE_FILE).test(path) || (root && options.allowAnyRootFile)) files.push(path);
        return;
      }
      if (!stat.isDirectory() || (!root && options.excludeTests && basename(path) === "__tests__")) return;
      const canonical = realpathSync(path);
      if (visitedDirs.has(canonical)) return;
      const entries = readdirSync(path);
      visitedDirs.add(canonical);
      for (const entry of entries) {
        if (entry.startsWith(".") || entry === "node_modules" || (!options.includeDist && entry === "dist")) continue;
        walk(join(path, entry));
      }
    } catch (error) {
      skipMissing(error);
    }
  };

  for (const root of roots) walk(resolve(root), true);
  return files;
}
