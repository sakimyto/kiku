import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { resolveProjectSources } from "./project-sources.ts";
import { collectSources } from "./source-walker.ts";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { contrastRatio } from "./color.ts";
import { parseContractBoundary } from "./contract.ts";
import { runStaticCheck } from "./static-check.ts";
import type { CompiledContract } from "./types.ts";

export interface RoleContrastFailure {
  readonly role: string;
  readonly branch: string;
  readonly theme: string;
  readonly surface: string;
  readonly ink: string;
  readonly ratio: number;
  readonly required: number;
}

export interface ContractMatrixAudit {
  readonly totalPairs: number;
  readonly passingAaNormal: number;
  readonly passingAaLarge: number;
  readonly passingAaa: number;
  readonly failingRoles: readonly RoleContrastFailure[];
}

export interface DoctorReport {
  readonly healthy: boolean;
  readonly runtime: {
    readonly nodeVersion: string;
    readonly major: number;
    readonly supported: boolean;
  };
  readonly contract: {
    readonly hash: string;
    readonly themes: readonly string[];
    readonly filesFound: readonly string[];
    readonly surfacesCount: number;
    readonly inksCount: number;
    readonly rolesCount: number;
    readonly matrixTotalPairs: number;
    readonly matrixPassingAaNormal: number;
    readonly failingRoles: readonly RoleContrastFailure[];
  };
  readonly oracle: {
    readonly ready: boolean;
    readonly hint: string;
    readonly playwrightInstalled: boolean;
    readonly chromiumExecutablePath: string | null;
  };
  readonly typegen: {
    readonly dtsPath: string;
    readonly exists: boolean;
    readonly upToDate: boolean;
  };
  readonly strict?: {
    readonly enabled: boolean;
    readonly passed: boolean;
    readonly failures: readonly string[];
    readonly staticErrors?: number;
    readonly unsafeClassCount?: number;
    readonly kikuIgnoreCount?: number;
  };
}

function collectDoctorSourceFiles(target: string): string[] {
  return collectSources([target], { allowAnyRootFile: true });
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function findDoctorChromium(pinned: string): string | null {
  const custom = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (custom === "0") return isExecutable(pinned) ? pinned : null;
  const cache = custom ? resolve(process.env.INIT_CWD || process.cwd(), custom)
    : process.platform === "darwin" ? join(homedir(), "Library", "Caches", "ms-playwright")
    : process.platform === "win32" ? join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "ms-playwright")
    : join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "ms-playwright");
  if ((!custom || pinned.startsWith(cache + sep)) && isExecutable(pinned)) return pinned;

  const binaries = process.platform === "darwin"
    ? ["arm64", "x64"].flatMap(arch => [
        `chrome-headless-shell-mac-${arch}/chrome-headless-shell`,
        `chrome-mac-${arch}/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
      ])
    : process.platform === "win32" ? ["chrome-headless-shell-win64/chrome-headless-shell.exe", "chrome-win64/chrome.exe", "chrome-win/chrome.exe"]
    : ["chrome-headless-shell-linux64/chrome-headless-shell", "chrome-headless-shell-linux-arm64/chrome-headless-shell", "chrome-linux64/chrome", "chrome-linux-arm64/chrome", "chrome-linux/chrome"];
  if (statSync(cache, { throwIfNoEntry: false })?.isDirectory()) {
    for (const entry of readdirSync(cache)) {
      if (!/^chromium(?:_headless_shell)?-/.test(entry)) continue;
      const executable = binaries.map(file => join(cache, entry, file)).find(isExecutable);
      if (executable) return executable;
    }
  }
  return !custom && process.platform === "linux" ? ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"].find(isExecutable) ?? null : null;
}

/** Compute contrast pass coverage across all surface × ink × theme tuples and role variant combinations. */
export function auditContractMatrix(contract: CompiledContract): ContractMatrixAudit {
  let totalPairs = 0;
  let passingAaNormal = 0;
  let passingAaLarge = 0;
  let passingAaa = 0;

  for (const theme of contract.visual.themes) {
    for (const sMap of Object.values(contract.visual.surfaces)) {
      const sCol = sMap[theme];
      if (!sCol) continue;
      for (const iMap of Object.values(contract.visual.inks)) {
        const iCol = iMap[theme];
        if (!iCol) continue;
        totalPairs++;
        const ratio = contrastRatio(iCol.rgba, sCol.rgba);
        if (ratio >= contract.visual.contrast.largeTextMin) passingAaLarge++;
        if (ratio >= contract.visual.contrast.normalTextMin) passingAaNormal++;
        if (ratio >= 7.0) passingAaa++;
      }
    }
  }

  const failingRoles: RoleContrastFailure[] = [];
  for (const [roleName, recipe] of Object.entries(contract.roles)) {
    const branches: { label: string; classes: string[] }[] = [
      { label: "base", classes: [...recipe.base] },
    ];
    if (recipe.defaultVariants) {
      const defClasses = [...recipe.base];
      for (const [vk, vv] of Object.entries(recipe.defaultVariants)) {
        const vc = recipe.variants?.[vk]?.[vv];
        if (vc) defClasses.push(...vc);
      }
      branches.push({ label: "defaultVariants", classes: defClasses });
    }
    if (recipe.variants) {
      for (const [vk, valMap] of Object.entries(recipe.variants)) {
        for (const [vv, vClasses] of Object.entries(valMap)) {
          branches.push({
            label: `${vk}=${vv}`,
            classes: [...recipe.base, ...vClasses],
          });
        }
      }
    }
    if (recipe.compoundVariants) {
      for (const cv of recipe.compoundVariants) {
        const resolved = { ...(recipe.defaultVariants ?? {}), ...cv.when };
        const compClasses = [...recipe.base];
        for (const [vk, vv] of Object.entries(resolved)) {
          const vc = recipe.variants?.[vk]?.[vv];
          if (vc) compClasses.push(...vc);
        }
        compClasses.push(...cv.classes);
        const label = Object.entries(cv.when)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => `${k}=${v}`)
          .join("+");
        branches.push({
          label: `compound(${label})`,
          classes: compClasses,
        });
      }
    }

    for (const branch of branches) {
      let surf: string | null = null;
      let ink: string | null = null;
      let scale = "base";
      for (const cls of branch.classes) {
        if (cls.startsWith("bg-surface-")) surf = cls.slice("bg-surface-".length);
        else if (cls.startsWith("text-ink-")) ink = cls.slice("text-ink-".length);
        else if (cls.startsWith("text-") && contract.visual.typeScale[cls.slice(5)]) {
          scale = cls.slice(5);
        }
      }
      if (!surf || !ink) continue;
      const required = contract.visual.typeScale[scale]?.isLargeText
        ? contract.visual.contrast.largeTextMin
        : contract.visual.contrast.normalTextMin;

      for (const theme of contract.visual.themes) {
        const bg = contract.visual.surfaces[surf]?.[theme];
        const fg = contract.visual.inks[ink]?.[theme];
        if (!bg || !fg) continue;
        const ratio = contrastRatio(fg.rgba, bg.rgba);
        if (ratio < required) {
          failingRoles.push({
            role: roleName,
            branch: branch.label,
            theme,
            surface: surf,
            ink,
            ratio,
            required,
          });
        }
      }
    }
  }

  return {
    totalPairs,
    passingAaNormal,
    passingAaLarge,
    passingAaa,
    failingRoles,
  };
}

/** Run zero-browser environment and contract health diagnostics (`kiku doctor`). */
export async function runDoctor(
  options: {
    readonly cwd?: string;
    readonly designMdPath?: string;
    readonly themeCssPath?: string;
    readonly contractPath?: string;
    readonly strict?: boolean;
    readonly targetDir?: string;
    readonly tokensJsonPath?: string;
  } = {}
): Promise<DoctorReport> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const sources = resolveProjectSources({ cwd, target: options.targetDir, explicit: options });
  const filesFound = Object.values(sources).filter((path): path is string => !!path);
  const contract = await parseContractBoundary(sources);

  const matrix = auditContractMatrix(contract);
  const major = Number(process.versions.node.split(".")[0] ?? 0);
  const supported = Number.isFinite(major) && major >= 20;

  let playwrightInstalled = false;
  let chromiumExecutablePath: string | null = null;
  try {
    const req = createRequire(import.meta.url);
    const { chromium } = req("playwright-core") as typeof import("playwright-core");
    playwrightInstalled = true;
    chromiumExecutablePath = findDoctorChromium(chromium.executablePath());
  } catch {
    // The oracle is optional for static checks.
  }

  const dtsPath = join(cwd, ".kiku", "kiku.d.ts");
  const dtsExists = existsSync(dtsPath);
  const dtsUpToDate =
    dtsExists && readFileSync(dtsPath, "utf8").includes(`contractHash: ${contract.contractHash}`);

  let healthy = supported && matrix.failingRoles.length === 0;
  let strictReport: DoctorReport["strict"];
  if (options.strict) {
    const failures: string[] = [];
    if (!supported) {
      failures.push(`Unsupported Node.js runtime ${process.version}; >= 20 required`);
    }
    if (matrix.failingRoles.length > 0) {
      failures.push(
        `${matrix.failingRoles.length} role contrast pair(s) failed contract AA/AAA thresholds`
      );
    }
    if (!dtsExists) {
      failures.push(`TypeScript definitions missing at ${dtsPath}; run \`kiku typegen\``);
    } else if (!dtsUpToDate) {
      failures.push(`TypeScript definitions stale at ${dtsPath}; re-run \`kiku typegen\``);
    }

    let staticErrors: number | undefined;
    let unsafeClassCount: number | undefined;
    let kikuIgnoreCount: number | undefined;

    if (options.targetDir) {
      const files = collectDoctorSourceFiles(resolve(cwd, options.targetDir));
      const staticRes = runStaticCheck({ contract, files, cwd });
      staticErrors = staticRes.diagnostics.filter((d) => d.severity === "error").length;
      unsafeClassCount = staticRes.manifest.antiHackBaseline.unsafeClassCount;
      kikuIgnoreCount = staticRes.manifest.antiHackBaseline.kikuIgnoreCount;
      if (staticErrors > 0) {
        failures.push(`${staticErrors} static contract error(s) found in ${options.targetDir}`);
      }
      if (unsafeClassCount > 0) {
        failures.push(`${unsafeClassCount} \`unsafe-*\` escape class(es) forbidden in strict mode`);
      }
      if (kikuIgnoreCount > 0) {
        failures.push(`${kikuIgnoreCount} \`data-kiku-ignore\` bypass attribute(s) forbidden in strict mode`);
      }
    }

    strictReport = {
      enabled: true,
      passed: failures.length === 0,
      failures,
      ...(staticErrors !== undefined ? { staticErrors } : {}),
      ...(unsafeClassCount !== undefined ? { unsafeClassCount } : {}),
      ...(kikuIgnoreCount !== undefined ? { kikuIgnoreCount } : {}),
    };
    healthy = healthy && strictReport.passed;
  }

  return {
    healthy,
    runtime: {
      nodeVersion: process.version,
      major,
      supported,
    },
    contract: {
      hash: contract.contractHash,
      themes: contract.visual.themes,
      filesFound,
      surfacesCount: Object.keys(contract.visual.surfaces).length,
      inksCount: Object.keys(contract.visual.inks).length,
      rolesCount: Object.keys(contract.roles).length,
      matrixTotalPairs: matrix.totalPairs,
      matrixPassingAaNormal: matrix.passingAaNormal,
      failingRoles: matrix.failingRoles,
    },
    oracle: {
      playwrightInstalled,
      chromiumExecutablePath,
      ready: chromiumExecutablePath !== null,
      hint: chromiumExecutablePath ? "Chromium is available." : "npm i -D playwright-core && npx playwright-core install chromium",
    },
    typegen: {
      dtsPath,
      exists: dtsExists,
      upToDate: dtsUpToDate,
    },
    ...(strictReport ? { strict: strictReport } : {}),
  };
}
