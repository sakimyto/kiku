import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseContractBoundary } from "./contract.ts";
import { auditContractMatrix, type RoleContrastFailure } from "./doctor.ts";
import type { CompiledContract } from "./types.ts";

export type ContractChangeKind =
  | "theme-added"
  | "theme-removed"
  | "token-added"
  | "token-removed"
  | "token-modified"
  | "layer-added"
  | "layer-removed"
  | "layer-reordered"
  | "role-added"
  | "role-removed"
  | "role-modified"
  | "variant-added"
  | "variant-removed"
  | "contrast-regression"
  | "contrast-improved";

export interface ContractChange {
  readonly kind: ContractChangeKind;
  readonly category:
    | "theme"
    | "surface"
    | "ink"
    | "border"
    | "space"
    | "radius"
    | "typeScale"
    | "layer"
    | "motion"
    | "aesthetics"
    | "role"
    | "contrast";
  readonly target: string;
  readonly breaking: boolean;
  readonly before?: string;
  readonly after?: string;
  readonly message: string;
}

export interface ContractDiffReport {
  readonly beforeHash: string;
  readonly afterHash: string;
  readonly identical: boolean;
  readonly compatible: boolean;
  readonly changes: readonly ContractChange[];
  readonly breaking: readonly ContractChange[];
  readonly nonBreaking: readonly ContractChange[];
  readonly contrastRegressions: readonly RoleContrastFailure[];
  readonly summary: {
    readonly totalChanges: number;
    readonly breakingCount: number;
    readonly nonBreakingCount: number;
    readonly contrastRegressionsCount: number;
  };
}

function failureKey(f: RoleContrastFailure): string {
  return `${f.role}|${f.branch}|${f.theme}|${f.surface}|${f.ink}`;
}

function compareColorMaps(
  category: "surface" | "ink" | "border",
  beforeMap: Readonly<Record<string, Readonly<Record<string, { readonly raw: string }>>>>,
  afterMap: Readonly<Record<string, Readonly<Record<string, { readonly raw: string }>>>>,
  changes: ContractChange[]
): void {
  const keys = new Set([...Object.keys(beforeMap), ...Object.keys(afterMap)]);
  for (const key of Array.from(keys).sort()) {
    const bThemes = beforeMap[key];
    const aThemes = afterMap[key];
    if (bThemes && !aThemes) {
      changes.push({
        kind: "token-removed",
        category,
        target: `${category}.${key}`,
        breaking: true,
        before: Object.keys(bThemes).join(", "),
        message: `Removed ${category} token "${key}"`,
      });
      continue;
    }
    if (!bThemes && aThemes) {
      changes.push({
        kind: "token-added",
        category,
        target: `${category}.${key}`,
        breaking: false,
        after: Object.keys(aThemes).join(", "),
        message: `Added ${category} token "${key}"`,
      });
      continue;
    }
    if (!bThemes || !aThemes) continue;
    const allThemes = new Set([...Object.keys(bThemes), ...Object.keys(aThemes)]);
    for (const theme of Array.from(allThemes).sort()) {
      const bVal = bThemes[theme]?.raw;
      const aVal = aThemes[theme]?.raw;
      if (bVal && !aVal) {
        changes.push({
          kind: "token-removed",
          category,
          target: `${category}.${key}.${theme}`,
          breaking: true,
          before: bVal,
          message: `Removed ${category}.${key} for theme "${theme}"`,
        });
      } else if (!bVal && aVal) {
        changes.push({
          kind: "token-added",
          category,
          target: `${category}.${key}.${theme}`,
          breaking: false,
          after: aVal,
          message: `Added ${category}.${key} (${aVal}) for theme "${theme}"`,
        });
      } else if (bVal && aVal && bVal.toLowerCase() !== aVal.toLowerCase()) {
        changes.push({
          kind: "token-modified",
          category,
          target: `${category}.${key}.${theme}`,
          breaking: false,
          before: bVal,
          after: aVal,
          message: `Modified ${category}.${key} (${theme}): ${bVal} -> ${aVal}`,
        });
      }
    }
  }
}

function compareFlatRecord<T>(
  category: "space" | "radius" | "typeScale" | "motion",
  beforeMap: Readonly<Record<string, T>>,
  afterMap: Readonly<Record<string, T>>,
  serialize: (val: T) => string,
  changes: ContractChange[]
): void {
  const keys = new Set([...Object.keys(beforeMap), ...Object.keys(afterMap)]);
  for (const key of Array.from(keys).sort()) {
    const bVal = beforeMap[key];
    const aVal = afterMap[key];
    if (bVal !== undefined && aVal === undefined) {
      changes.push({
        kind: "token-removed",
        category,
        target: `${category}.${key}`,
        breaking: true,
        before: serialize(bVal),
        message: `Removed ${category} token "${key}"`,
      });
    } else if (bVal === undefined && aVal !== undefined) {
      changes.push({
        kind: "token-added",
        category,
        target: `${category}.${key}`,
        breaking: false,
        after: serialize(aVal),
        message: `Added ${category} token "${key}"`,
      });
    } else if (bVal !== undefined && aVal !== undefined) {
      const bs = serialize(bVal);
      const as = serialize(aVal);
      if (bs !== as) {
        changes.push({
          kind: "token-modified",
          category,
          target: `${category}.${key}`,
          breaking: false,
          before: bs,
          after: as,
          message: `Modified ${category}.${key}: ${bs} -> ${as}`,
        });
      }
    }
  }
}

/** Compare two compiled kiku contracts for breaking removals, layer reorderings, and contrast regressions. */
export function diffContracts(
  before: CompiledContract,
  after: CompiledContract
): ContractDiffReport {
  const changes: ContractChange[] = [];

  // 1. Themes
  const bThemes = new Set(before.visual.themes.map(String));
  const aThemes = new Set(after.visual.themes.map(String));
  for (const t of Array.from(bThemes).sort()) {
    if (!aThemes.has(t)) {
      changes.push({
        kind: "theme-removed",
        category: "theme",
        target: `theme.${t}`,
        breaking: true,
        before: t,
        message: `Removed theme "${t}"`,
      });
    }
  }
  for (const t of Array.from(aThemes).sort()) {
    if (!bThemes.has(t)) {
      changes.push({
        kind: "theme-added",
        category: "theme",
        target: `theme.${t}`,
        breaking: false,
        after: t,
        message: `Added theme "${t}"`,
      });
    }
  }
  const commonThemesBefore = before.visual.themes.map(String).filter((t) => aThemes.has(t));
  const commonThemesAfter = after.visual.themes.map(String).filter((t) => bThemes.has(t));
  if (
    commonThemesBefore.length !== commonThemesAfter.length ||
    commonThemesBefore.some((t, i) => t !== commonThemesAfter[i])
  ) {
    changes.push({
      kind: "token-modified",
      category: "theme",
      target: "themes.order",
      breaking: false,
      before: commonThemesBefore.join(", "),
      after: commonThemesAfter.join(", "),
      message: `Theme order changed: [${commonThemesBefore.join(", ")}] -> [${commonThemesAfter.join(", ")}]`,
    });
  }
  if (before.visual.themeSwitchStrategy !== after.visual.themeSwitchStrategy) {
    changes.push({
      kind: "token-modified",
      category: "theme",
      target: "theme.themeSwitchStrategy",
      breaking: true,
      before: before.visual.themeSwitchStrategy,
      after: after.visual.themeSwitchStrategy,
      message: `Changed themeSwitchStrategy: ${before.visual.themeSwitchStrategy} -> ${after.visual.themeSwitchStrategy}`,
    });
  }
  if ((before.visual.defaultTheme ?? "light") !== (after.visual.defaultTheme ?? "light")) {
    const bDef = before.visual.defaultTheme ?? "light";
    const aDef = after.visual.defaultTheme ?? "light";
    changes.push({
      kind: "token-modified",
      category: "theme",
      target: "theme.defaultTheme",
      breaking: true,
      before: bDef,
      after: aDef,
      message: `Changed defaultTheme: ${bDef} -> ${aDef}`,
    });
  }

  // 2. Visual tokens
  compareColorMaps("surface", before.visual.surfaces, after.visual.surfaces, changes);
  compareColorMaps("ink", before.visual.inks, after.visual.inks, changes);
  compareColorMaps("border", before.visual.borders, after.visual.borders, changes);
  compareFlatRecord("space", before.visual.space, after.visual.space, (v) => `${v}px`, changes);
  compareFlatRecord("radius", before.visual.radius, after.visual.radius, (v) => `${v}px`, changes);
  compareFlatRecord(
    "typeScale",
    before.visual.typeScale,
    after.visual.typeScale,
    (v) => `${v.fontSizePx}px/${v.lineHeight}`,
    changes
  );
  compareFlatRecord(
    "motion",
    before.motion.tokens,
    after.motion.tokens,
    (v) => `${v.durationMs}ms cubic-bezier(${v.easing.join(",")}) [${v.properties.join(",")}]`,
    changes
  );

  // 2b. Aesthetics contract
  const aestheticsKeys = [
    "enabled",
    "maxSurfaceNestingDepth",
    "maxPrimaryCtaPerViewport",
    "minHeadingBodyRatio",
    "maxProseLineWidthCh",
    "disallowSplitColorHeading",
    "disallowCenteredHero",
    "maxBadgesPerViewport",
    "maxCardBorderRadiusPx",
  ] as const;
  for (const key of aestheticsKeys) {
    const bv = before.aesthetics[key];
    const av = after.aesthetics[key];
    if (bv !== av) {
      changes.push({
        kind: "token-modified",
        category: "aesthetics",
        target: `aesthetics.${key}`,
        breaking: false,
        before: String(bv),
        after: String(av),
        message: `Modified aesthetics.${key}: ${String(bv)} -> ${String(av)}`,
      });
    }
  }

  // 3. Layer membership & relative order
  const bLayers = before.layers.order.map(String);
  const aLayers = after.layers.order.map(String);
  const aLayerSet = new Set(aLayers);
  const bLayerSet = new Set(bLayers);

  for (const layer of bLayers) {
    if (!aLayerSet.has(layer)) {
      changes.push({
        kind: "layer-removed",
        category: "layer",
        target: `layer.${layer}`,
        breaking: true,
        before: layer,
        message: `Removed z-index layer "${layer}"`,
      });
    }
  }
  for (const layer of aLayers) {
    if (!bLayerSet.has(layer)) {
      changes.push({
        kind: "layer-added",
        category: "layer",
        target: `layer.${layer}`,
        breaking: false,
        after: layer,
        message: `Added z-index layer "${layer}"`,
      });
    }
  }

  const commonBefore = bLayers.filter((l) => aLayerSet.has(l));
  const commonAfter = aLayers.filter((l) => bLayerSet.has(l));
  if (
    commonBefore.length !== commonAfter.length ||
    commonBefore.some((l, i) => l !== commonAfter[i])
  ) {
    changes.push({
      kind: "layer-reordered",
      category: "layer",
      target: "layers.order",
      breaking: true,
      before: commonBefore.join(" < "),
      after: commonAfter.join(" < "),
      message: `Layer stacking order changed: [${commonBefore.join(" < ")}] -> [${commonAfter.join(" < ")}]`,
    });
  }

  // 4. Roles & variants
  const bRoleOrder = Object.keys(before.roles);
  const aRoleOrder = Object.keys(after.roles);
  const aRoleSet = new Set(aRoleOrder);
  const bRoleSet = new Set(bRoleOrder);
  const commonRolesBefore = bRoleOrder.filter((r) => aRoleSet.has(r));
  const commonRolesAfter = aRoleOrder.filter((r) => bRoleSet.has(r));
  if (
    commonRolesBefore.length !== commonRolesAfter.length ||
    commonRolesBefore.some((r, i) => r !== commonRolesAfter[i])
  ) {
    changes.push({
      kind: "role-modified",
      category: "role",
      target: "roles.order",
      breaking: false,
      before: commonRolesBefore.join(", "),
      after: commonRolesAfter.join(", "),
      message: `Role order changed: [${commonRolesBefore.join(", ")}] -> [${commonRolesAfter.join(", ")}]`,
    });
  }
  const roleKeys = new Set([...bRoleOrder, ...aRoleOrder]);
  for (const roleName of Array.from(roleKeys).sort()) {
    const bRole = before.roles[roleName];
    const aRole = after.roles[roleName];
    if (bRole && !aRole) {
      changes.push({
        kind: "role-removed",
        category: "role",
        target: `role.${roleName}`,
        breaking: true,
        before: roleName,
        message: `Removed role "${roleName}"`,
      });
      continue;
    }
    if (!bRole && aRole) {
      changes.push({
        kind: "role-added",
        category: "role",
        target: `role.${roleName}`,
        breaking: false,
        after: roleName,
        message: `Added role "${roleName}"`,
      });
      continue;
    }
    if (!bRole || !aRole) continue;

    if (bRole.base.join(" ") !== aRole.base.join(" ")) {
      changes.push({
        kind: "role-modified",
        category: "role",
        target: `role.${roleName}.base`,
        breaking: false,
        before: bRole.base.join(" "),
        after: aRole.base.join(" "),
        message: `Modified base recipe for role "${roleName}"`,
      });
    }

    const bDefStr = JSON.stringify(bRole.defaultVariants ?? {});
    const aDefStr = JSON.stringify(aRole.defaultVariants ?? {});
    if (bDefStr !== aDefStr) {
      changes.push({
        kind: "role-modified",
        category: "role",
        target: `role.${roleName}.defaultVariants`,
        breaking: false,
        before: bDefStr,
        after: aDefStr,
        message: `Modified defaultVariants for role "${roleName}"`,
      });
    }

    const bCompStr = JSON.stringify(bRole.compoundVariants ?? []);
    const aCompStr = JSON.stringify(aRole.compoundVariants ?? []);
    if (bCompStr !== aCompStr) {
      changes.push({
        kind: "role-modified",
        category: "role",
        target: `role.${roleName}.compoundVariants`,
        breaking: false,
        before: bCompStr,
        after: aCompStr,
        message: `Modified compoundVariants for role "${roleName}"`,
      });
    }

    const bVars = bRole.variants ?? {};
    const aVars = aRole.variants ?? {};
    const varAxes = new Set([...Object.keys(bVars), ...Object.keys(aVars)]);
    for (const axis of Array.from(varAxes).sort()) {
      const bOpts = bVars[axis] ?? {};
      const aOpts = aVars[axis] ?? {};
      const optKeys = new Set([...Object.keys(bOpts), ...Object.keys(aOpts)]);
      for (const opt of Array.from(optKeys).sort()) {
        const bCls = bOpts[opt];
        const aCls = aOpts[opt];
        if (bCls && !aCls) {
          changes.push({
            kind: "variant-removed",
            category: "role",
            target: `role.${roleName}.${axis}.${opt}`,
            breaking: true,
            before: bCls.join(" "),
            message: `Removed variant ${axis}="${opt}" from role "${roleName}"`,
          });
        } else if (!bCls && aCls) {
          changes.push({
            kind: "variant-added",
            category: "role",
            target: `role.${roleName}.${axis}.${opt}`,
            breaking: false,
            after: aCls.join(" "),
            message: `Added variant ${axis}="${opt}" to role "${roleName}"`,
          });
        } else if (bCls && aCls && bCls.join(" ") !== aCls.join(" ")) {
          changes.push({
            kind: "role-modified",
            category: "role",
            target: `role.${roleName}.${axis}.${opt}`,
            breaking: false,
            before: bCls.join(" "),
            after: aCls.join(" "),
            message: `Modified variant ${axis}="${opt}" for role "${roleName}"`,
          });
        }
      }
    }
  }

  // 5. Contrast audit comparison
  const beforeMatrix = auditContractMatrix(before);
  const afterMatrix = auditContractMatrix(after);
  const beforeFailureKeys = new Set(beforeMatrix.failingRoles.map(failureKey));
  const afterFailureKeys = new Set(afterMatrix.failingRoles.map(failureKey));
  const contrastRegressions: RoleContrastFailure[] = [];

  for (const f of afterMatrix.failingRoles) {
    if (!beforeFailureKeys.has(failureKey(f))) {
      contrastRegressions.push(f);
      changes.push({
        kind: "contrast-regression",
        category: "contrast",
        target: `${f.role}.${f.branch}.${f.theme}`,
        breaking: true,
        after: `${f.ratio}:1 (< ${f.required}:1)`,
        message: `Contrast regression on ${f.role} (${f.branch}, ${f.theme}): text-ink-${f.ink} on bg-surface-${f.surface} dropped to ${f.ratio}:1 (< ${f.required}:1)`,
      });
    }
  }
  for (const f of beforeMatrix.failingRoles) {
    if (!afterFailureKeys.has(failureKey(f))) {
      changes.push({
        kind: "contrast-improved",
        category: "contrast",
        target: `${f.role}.${f.branch}.${f.theme}`,
        breaking: false,
        before: `${f.ratio}:1`,
        message: `Contrast failure fixed on ${f.role} (${f.branch}, ${f.theme})`,
      });
    }
  }

  const breaking = changes.filter((c) => c.breaking);
  const nonBreaking = changes.filter((c) => !c.breaking);

  return {
    beforeHash: before.contractHash,
    afterHash: after.contractHash,
    identical: before.contractHash === after.contractHash && changes.length === 0,
    compatible: breaking.length === 0,
    changes,
    breaking,
    nonBreaking,
    contrastRegressions,
    summary: {
      totalChanges: changes.length,
      breakingCount: breaking.length,
      nonBreakingCount: nonBreaking.length,
      contrastRegressionsCount: contrastRegressions.length,
    },
  };
}

/** Load a compiled contract from a project directory or a contract/tokens/theme/DESIGN.md file. */
export async function loadContractFromPath(targetPath: string): Promise<CompiledContract> {
  const abs = resolve(targetPath);
  if (!existsSync(abs)) {
    throw new Error(`Contract path not found: ${abs}`);
  }
  const st = statSync(abs);
  if (st.isDirectory()) {
    const tsContract = join(abs, "kiku.contract.ts");
    const jsonContract = join(abs, "kiku.contract.json");
    return parseContractBoundary({
      designMdPath: join(abs, "DESIGN.md"),
      themeCssPath: join(abs, "theme.css"),
      contractPath: existsSync(tsContract) ? tsContract : existsSync(jsonContract) ? jsonContract : tsContract,
      tokensJsonPath: join(abs, "tokens.json"),
    });
  }
  const lower = abs.toLowerCase();
  if (lower.endsWith(".json")) {
    const raw = JSON.parse(readFileSync(abs, "utf8")) as Record<string, unknown>;
    if (
      typeof raw["contractHash"] === "string" &&
      raw["visual"] &&
      typeof (raw["visual"] as Record<string, unknown>)["surfaces"] === "object"
    ) {
      return raw as unknown as CompiledContract;
    }
    if (
      "roles" in raw ||
      "extends" in raw ||
      "surfaces" in raw ||
      "inks" in raw ||
      "layers" in raw ||
      (typeof raw["$schema"] === "string" && raw["$schema"].includes("contract"))
    ) {
      return parseContractBoundary({ contractPath: abs });
    }
    return parseContractBoundary({ tokensJsonPath: abs });
  }
  if (lower.endsWith(".md")) {
    return parseContractBoundary({ designMdPath: abs });
  }
  if (lower.endsWith(".css")) {
    return parseContractBoundary({ themeCssPath: abs });
  }
  return parseContractBoundary({ contractPath: abs });
}

export function formatContractDiffPretty(report: ContractDiffReport): string {
  const lines: string[] = [
    `kiku contract diff (${report.beforeHash} -> ${report.afterHash})`,
    `status: ${report.compatible ? "COMPATIBLE" : "BREAKING"} (${report.summary.breakingCount} breaking, ${report.summary.nonBreakingCount} non-breaking)`,
  ];
  if (report.changes.length === 0) {
    lines.push("No contract differences detected.");
    return lines.join("\n");
  }
  for (const c of report.changes) {
    const badge = c.breaking ? "[BREAKING]" : "[info]    ";
    lines.push(`${badge} ${c.kind} (${c.target}): ${c.message}`);
  }
  return lines.join("\n");
}
