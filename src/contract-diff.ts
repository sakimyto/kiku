import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseContractBoundary } from "./contract.ts";
import { auditContractMatrix, type RoleContrastFailure } from "./doctor.ts";
import type { CompiledContract } from "./types.ts";

export type ContractChangeKind =
  | "theme-added" | "theme-removed" | "token-added" | "token-removed" | "token-modified"
  | "layer-added" | "layer-removed" | "layer-reordered"
  | "role-added" | "role-removed" | "role-modified" | "variant-added" | "variant-removed"
  | "contrast-regression" | "contrast-improved";

export interface ContractChange {
  readonly kind: ContractChangeKind;
  readonly category: "theme" | "surface" | "ink" | "border" | "space" | "radius" | "typeScale" | "layer" | "motion" | "role" | "contrast";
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

const fKey = (f: RoleContrastFailure): string => `${f.role}|${f.branch}|${f.theme}|${f.surface}|${f.ink}`;

function compareColorMaps(
  category: "surface" | "ink" | "border",
  beforeMap: Readonly<Record<string, Readonly<Record<string, { readonly raw: string }>>>>,
  afterMap: Readonly<Record<string, Readonly<Record<string, { readonly raw: string }>>>>,
  changes: ContractChange[]
): void {
  for (const key of Array.from(new Set([...Object.keys(beforeMap), ...Object.keys(afterMap)])).sort()) {
    const bt = beforeMap[key], at = afterMap[key];
    if (bt && !at) {
      changes.push({ kind: "token-removed", category, target: `${category}.${key}`, breaking: true, before: Object.keys(bt).join(", "), message: `Removed ${category} token "${key}"` });
      continue;
    }
    if (!bt && at) {
      changes.push({ kind: "token-added", category, target: `${category}.${key}`, breaking: false, after: Object.keys(at).join(", "), message: `Added ${category} token "${key}"` });
      continue;
    }
    if (!bt || !at) continue;
    for (const theme of Array.from(new Set([...Object.keys(bt), ...Object.keys(at)])).sort()) {
      const bv = bt[theme]?.raw, av = at[theme]?.raw;
      if (bv && !av) changes.push({ kind: "token-removed", category, target: `${category}.${key}.${theme}`, breaking: true, before: bv, message: `Removed ${category}.${key} for theme "${theme}"` });
      else if (!bv && av) changes.push({ kind: "token-added", category, target: `${category}.${key}.${theme}`, breaking: false, after: av, message: `Added ${category}.${key} (${av}) for theme "${theme}"` });
      else if (bv && av && bv.toLowerCase() !== av.toLowerCase()) changes.push({ kind: "token-modified", category, target: `${category}.${key}.${theme}`, breaking: false, before: bv, after: av, message: `Modified ${category}.${key} (${theme}): ${bv} -> ${av}` });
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
  for (const key of Array.from(new Set([...Object.keys(beforeMap), ...Object.keys(afterMap)])).sort()) {
    const bv = beforeMap[key], av = afterMap[key];
    if (bv !== undefined && av === undefined) changes.push({ kind: "token-removed", category, target: `${category}.${key}`, breaking: true, before: serialize(bv), message: `Removed ${category} token "${key}"` });
    else if (bv === undefined && av !== undefined) changes.push({ kind: "token-added", category, target: `${category}.${key}`, breaking: false, after: serialize(av), message: `Added ${category} token "${key}"` });
    else if (bv !== undefined && av !== undefined) {
      const bs = serialize(bv), as = serialize(av);
      if (bs !== as) changes.push({ kind: "token-modified", category, target: `${category}.${key}`, breaking: false, before: bs, after: as, message: `Modified ${category}.${key}: ${bs} -> ${as}` });
    }
  }
}

/** Compare two compiled kiku contracts for breaking removals, layer reorderings, and contrast regressions. */
export function diffContracts(before: CompiledContract, after: CompiledContract): ContractDiffReport {
  const changes: ContractChange[] = [];

  const bThemes = new Set(before.visual.themes.map(String));
  const aThemes = new Set(after.visual.themes.map(String));
  for (const t of Array.from(bThemes).sort()) if (!aThemes.has(t)) changes.push({ kind: "theme-removed", category: "theme", target: `theme.${t}`, breaking: true, before: t, message: `Removed theme "${t}"` });
  for (const t of Array.from(aThemes).sort()) if (!bThemes.has(t)) changes.push({ kind: "theme-added", category: "theme", target: `theme.${t}`, breaking: false, after: t, message: `Added theme "${t}"` });

  compareColorMaps("surface", before.visual.surfaces, after.visual.surfaces, changes);
  compareColorMaps("ink", before.visual.inks, after.visual.inks, changes);
  compareColorMaps("border", before.visual.borders, after.visual.borders, changes);
  compareFlatRecord("space", before.visual.space, after.visual.space, (v) => `${v}px`, changes);
  compareFlatRecord("radius", before.visual.radius, after.visual.radius, (v) => `${v}px`, changes);
  compareFlatRecord("typeScale", before.visual.typeScale, after.visual.typeScale, (v) => `${v.fontSizePx}px/${v.lineHeight}`, changes);
  compareFlatRecord("motion", before.motion.tokens, after.motion.tokens, (v) => `${v.durationMs}ms [${v.properties.join(",")}]`, changes);

  const bLayers = before.layers.order.map(String), aLayers = after.layers.order.map(String);
  const bLayerSet = new Set(bLayers), aLayerSet = new Set(aLayers);
  for (const l of bLayers) if (!aLayerSet.has(l)) changes.push({ kind: "layer-removed", category: "layer", target: `layer.${l}`, breaking: true, before: l, message: `Removed z-index layer "${l}"` });
  for (const l of aLayers) if (!bLayerSet.has(l)) changes.push({ kind: "layer-added", category: "layer", target: `layer.${l}`, breaking: false, after: l, message: `Added z-index layer "${l}"` });
  const cB = bLayers.filter((l) => aLayerSet.has(l)), cA = aLayers.filter((l) => bLayerSet.has(l));
  if (cB.join(",") !== cA.join(",")) {
    changes.push({ kind: "layer-reordered", category: "layer", target: "layers.order", breaking: true, before: cB.join(" < "), after: cA.join(" < "), message: `Layer stacking order changed: [${cB.join(" < ")}] -> [${cA.join(" < ")}]` });
  }

  for (const rn of Array.from(new Set([...Object.keys(before.roles), ...Object.keys(after.roles)])).sort()) {
    const br = before.roles[rn], ar = after.roles[rn];
    if (br && !ar) { changes.push({ kind: "role-removed", category: "role", target: `role.${rn}`, breaking: true, before: rn, message: `Removed role "${rn}"` }); continue; }
    if (!br && ar) { changes.push({ kind: "role-added", category: "role", target: `role.${rn}`, breaking: false, after: rn, message: `Added role "${rn}"` }); continue; }
    if (!br || !ar) continue;
    for (const [sub, bv, av, label] of [
      ["base", br.base.join(" "), ar.base.join(" "), `base recipe for role "${rn}"`],
      ["defaultVariants", JSON.stringify(br.defaultVariants ?? {}), JSON.stringify(ar.defaultVariants ?? {}), `defaultVariants for role "${rn}"`],
      ["compoundVariants", JSON.stringify(br.compoundVariants ?? []), JSON.stringify(ar.compoundVariants ?? []), `compoundVariants for role "${rn}"`],
    ] as const) {
      if (bv !== av) changes.push({ kind: "role-modified", category: "role", target: `role.${rn}.${sub}`, breaking: false, before: bv, after: av, message: `Modified ${label}` });
    }
    const bVars = br.variants ?? {}, aVars = ar.variants ?? {};
    for (const axis of Array.from(new Set([...Object.keys(bVars), ...Object.keys(aVars)])).sort()) {
      const bOpts = bVars[axis] ?? {}, aOpts = aVars[axis] ?? {};
      for (const opt of Array.from(new Set([...Object.keys(bOpts), ...Object.keys(aOpts)])).sort()) {
        const bc = bOpts[opt], ac = aOpts[opt];
        if (bc && !ac) changes.push({ kind: "variant-removed", category: "role", target: `role.${rn}.${axis}.${opt}`, breaking: true, before: bc.join(" "), message: `Removed variant ${axis}="${opt}" from role "${rn}"` });
        else if (!bc && ac) changes.push({ kind: "variant-added", category: "role", target: `role.${rn}.${axis}.${opt}`, breaking: false, after: ac.join(" "), message: `Added variant ${axis}="${opt}" to role "${rn}"` });
        else if (bc && ac && bc.join(" ") !== ac.join(" ")) changes.push({ kind: "role-modified", category: "role", target: `role.${rn}.${axis}.${opt}`, breaking: false, before: bc.join(" "), after: ac.join(" "), message: `Modified variant ${axis}="${opt}" for role "${rn}"` });
      }
    }
  }

  const bMat = auditContractMatrix(before), aMat = auditContractMatrix(after);
  const bFail = new Set(bMat.failingRoles.map(fKey)), aFail = new Set(aMat.failingRoles.map(fKey));
  const contrastRegressions: RoleContrastFailure[] = [];
  for (const f of aMat.failingRoles) {
    if (!bFail.has(fKey(f))) {
      contrastRegressions.push(f);
      changes.push({ kind: "contrast-regression", category: "contrast", target: `${f.role}.${f.branch}.${f.theme}`, breaking: true, after: `${f.ratio}:1 (< ${f.required}:1)`, message: `Contrast regression on ${f.role} (${f.branch}, ${f.theme}): text-ink-${f.ink} on bg-surface-${f.surface} dropped to ${f.ratio}:1 (< ${f.required}:1)` });
    }
  }
  for (const f of bMat.failingRoles) {
    if (!aFail.has(fKey(f))) changes.push({ kind: "contrast-improved", category: "contrast", target: `${f.role}.${f.branch}.${f.theme}`, breaking: false, before: `${f.ratio}:1`, message: `Contrast failure fixed on ${f.role} (${f.branch}, ${f.theme})` });
  }

  const breaking = changes.filter((c) => c.breaking);
  const nonBreaking = changes.filter((c) => !c.breaking);
  return {
    beforeHash: before.contractHash, afterHash: after.contractHash,
    identical: before.contractHash === after.contractHash && changes.length === 0,
    compatible: breaking.length === 0, changes, breaking, nonBreaking, contrastRegressions,
    summary: { totalChanges: changes.length, breakingCount: breaking.length, nonBreakingCount: nonBreaking.length, contrastRegressionsCount: contrastRegressions.length },
  };
}

/** Load a compiled contract from a project directory or a contract/tokens/theme/DESIGN.md file. */
export async function loadContractFromPath(targetPath: string): Promise<CompiledContract> {
  const abs = resolve(targetPath);
  if (!existsSync(abs)) throw new Error(`Contract path not found: ${abs}`);
  if (statSync(abs).isDirectory()) {
    const tsC = join(abs, "kiku.contract.ts"), jsonC = join(abs, "kiku.contract.json");
    return parseContractBoundary({
      designMdPath: join(abs, "DESIGN.md"), themeCssPath: join(abs, "theme.css"),
      contractPath: existsSync(tsC) ? tsC : existsSync(jsonC) ? jsonC : tsC, tokensJsonPath: join(abs, "tokens.json"),
    });
  }
  const lower = abs.toLowerCase();
  if (lower.endsWith(".json")) {
    const raw = JSON.parse(readFileSync(abs, "utf8")) as Record<string, unknown>;
    if (typeof raw["contractHash"] === "string" && raw["visual"] && typeof (raw["visual"] as Record<string, unknown>)["surfaces"] === "object") {
      return raw as unknown as CompiledContract;
    }
    if ("roles" in raw || "extends" in raw || "surfaces" in raw || "inks" in raw || "layers" in raw || (typeof raw["$schema"] === "string" && raw["$schema"].includes("contract"))) {
      return parseContractBoundary({ contractPath: abs });
    }
    return parseContractBoundary({ tokensJsonPath: abs });
  }
  if (lower.endsWith(".md")) return parseContractBoundary({ designMdPath: abs });
  if (lower.endsWith(".css")) return parseContractBoundary({ themeCssPath: abs });
  return parseContractBoundary({ contractPath: abs });
}

export function formatContractDiffPretty(report: ContractDiffReport): string {
  const lines = [
    `kiku contract diff (${report.beforeHash} -> ${report.afterHash})`,
    `status: ${report.compatible ? "COMPATIBLE" : "BREAKING"} (${report.summary.breakingCount} breaking, ${report.summary.nonBreakingCount} non-breaking)`,
  ];
  if (report.changes.length === 0) return [...lines, "No contract differences detected."].join("\n");
  for (const c of report.changes) lines.push(`${c.breaking ? "[BREAKING]" : "[info]    "} ${c.kind} (${c.target}): ${c.message}`);
  return lines.join("\n");
}
