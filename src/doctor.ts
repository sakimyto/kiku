import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { contrastRatio } from "./color.ts";
import { parseContractBoundary } from "./contract.ts";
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
    readonly playwrightInstalled: boolean;
    readonly chromiumExecutablePath: string | null;
  };
  readonly typegen: {
    readonly dtsPath: string;
    readonly exists: boolean;
    readonly upToDate: boolean;
  };
}

function findDoctorChromium(): string | null {
  const customDir = process.env["PLAYWRIGHT_BROWSERS_PATH"];
  const defaultCacheDir =
    process.platform === "darwin"
      ? join(homedir(), "Library", "Caches", "ms-playwright")
      : process.platform === "win32"
        ? join(process.env["LOCALAPPDATA"] ?? join(homedir(), "AppData", "Local"), "ms-playwright")
        : join(homedir(), ".cache", "ms-playwright");
  const cacheDir = customDir || defaultCacheDir;
  if (existsSync(cacheDir)) {
    const entries = readdirSync(cacheDir).sort().reverse();
    for (const e of entries) {
      if (e.startsWith("chromium_headless_shell-") || e.startsWith("chromium-")) {
        return join(cacheDir, e);
      }
    }
  }
  return null;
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
  } = {}
): Promise<DoctorReport> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const designMdPath = options.designMdPath ?? join(cwd, "DESIGN.md");
  const themeCssPath = options.themeCssPath ?? join(cwd, "theme.css");
  const contractPath = options.contractPath ?? join(cwd, "kiku.contract.ts");

  const filesFound = [designMdPath, themeCssPath, contractPath].filter((p) => existsSync(p));
  const contract = await parseContractBoundary({
    designMdPath: existsSync(designMdPath) ? designMdPath : undefined,
    themeCssPath: existsSync(themeCssPath) ? themeCssPath : undefined,
    contractPath: existsSync(contractPath) ? contractPath : undefined,
  });

  const matrix = auditContractMatrix(contract);
  const major = Number(process.versions.node.split(".")[0] ?? 0);
  const supported = Number.isFinite(major) && major >= 20;

  let playwrightInstalled = false;
  try {
    const req = createRequire(import.meta.url);
    req.resolve("playwright-core");
    playwrightInstalled = true;
  } catch {
    playwrightInstalled = false;
  }

  const dtsPath = join(cwd, ".kiku", "kiku.d.ts");
  const dtsExists = existsSync(dtsPath);
  const dtsUpToDate =
    dtsExists && readFileSync(dtsPath, "utf8").includes(`contractHash: ${contract.contractHash}`);

  return {
    healthy: supported && matrix.failingRoles.length === 0,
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
      chromiumExecutablePath: findDoctorChromium(),
    },
    typegen: {
      dtsPath,
      exists: dtsExists,
      upToDate: dtsUpToDate,
    },
  };
}
