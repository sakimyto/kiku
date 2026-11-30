import {
  existsSync,
  type FSWatcher,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  watch,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { emitContractCss, transformSource } from "./compiler.ts";
import { parseContractBoundary } from "./contract.ts";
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

function collectWatchSources(target: string): string[] {
  const abs = resolve(target);
  if (!existsSync(abs)) return [];
  const st = statSync(abs);
  if (st.isFile()) return [abs];
  const results: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (entry === "node_modules" || entry.startsWith(".") || entry === "dist") continue;
      const full = join(dir, entry);
      const est = statSync(full);
      if (est.isDirectory()) walk(full);
      else if (/\.(tsx|jsx|html|htm|astro|svelte|vue)$/i.test(entry)) results.push(full);
    }
  };
  walk(abs);
  return results;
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
  const designMdPath = options.designMdPath ?? join(cwd, "DESIGN.md");
  const themeCssPath = options.themeCssPath ?? join(cwd, "theme.css");
  const tsContract = join(cwd, "kiku.contract.ts");
  const jsonContract = join(cwd, "kiku.contract.json");
  const contractPath =
    options.contractPath ??
    (existsSync(tsContract) ? tsContract : existsSync(jsonContract) ? jsonContract : tsContract);

  const rebuild = async (): Promise<WatchBuildResult> => {
    const start = performance.now();
    const contract = await parseContractBoundary({
      designMdPath: existsSync(designMdPath) ? designMdPath : undefined,
      themeCssPath: existsSync(themeCssPath) ? themeCssPath : undefined,
      contractPath: existsSync(contractPath) ? contractPath : undefined,
    });

    const files = collectWatchSources(absTarget);
    const used = new Set<string>();
    const usedElements = new Set<string>();
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      const tr = transformSource(src, f, contract, { devInstrumentation: false, cwd });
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

    mkdirSync(dirname(absOutCss), { recursive: true });
    writeFileSync(absOutCss, emitted.css);

    if (absOutDts) {
      mkdirSync(dirname(absOutDts), { recursive: true });
      writeFileSync(absOutDts, generateContractDts(contract));
    }

    return {
      filesScanned: files.length,
      usedUtilitiesCount: used.size,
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
      } catch {
        // Ignore transient partial file writes during watch
      }
    }, options.debounceMs ?? 60);
  };

  const watchDirs = new Set<string>();
  const targetDirToWatch = existsSync(absTarget)
    ? statSync(absTarget).isDirectory()
      ? absTarget
      : dirname(absTarget)
    : cwd;
  watchDirs.add(targetDirToWatch);
  watchDirs.add(dirname(resolve(contractPath)));

  for (const dir of watchDirs) {
    if (!existsSync(dir)) continue;
    try {
      const w = watch(dir, { recursive: process.platform === "darwin" || process.platform === "win32" }, (_evt, filename) => {
        if (!filename) {
          scheduleRebuild();
          return;
        }
        const fStr = String(filename);
        if (
          fStr.startsWith(".kiku") ||
          fStr.startsWith("dist") ||
          fStr === absOutCss.split("/").pop()
        ) {
          return;
        }
        if (
          /\.(tsx|jsx|html|htm|astro|svelte|vue|css|md|ts|json)$/i.test(fStr)
        ) {
          scheduleRebuild();
        }
      });
      watchers.push(w);
    } catch {
      // Ignore platforms without watch support on deleted dirs
    }
  }

  return {
    initial,
    rebuild,
    stop: () => {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      for (const w of watchers) {
        try {
          w.close();
        } catch {
          // ignore
        }
      }
      watchers.length = 0;
    },
  };
}
