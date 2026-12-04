import { existsSync, readFileSync } from "node:fs";
import ts from "typescript";
import { emitContractCss, LAYER_ORDER } from "./compiler.ts";
import { liftSourceFiles } from "./lift.ts";
import { isTemplateFile, parseTemplateFile, type TemplateElementNode } from "./template-parser.ts";
import type { CompiledContract } from "./types.ts";

export interface AnalyzeBudgets {
  readonly maxCssBytes?: number;
  readonly maxMinifiedCssBytes?: number;
  readonly maxGzipBytes?: number;
  readonly minAdoptionPct?: number;
  readonly maxUnusedTokens?: number;
}

export interface AnalyzeBudgetResult {
  readonly passed: boolean;
  readonly failures: readonly string[];
}

export interface AnalyzeProjectOptions {
  readonly contract: CompiledContract;
  readonly files: readonly string[];
  readonly cwd: string;
  readonly treeShake?: boolean;
  readonly budgets?: AnalyzeBudgets;
}

export interface AnalyzeReport {
  readonly contractHash: string;
  readonly filesScanned: number;
  readonly adoption: {
    readonly totalElements: number;
    readonly kikuRoleElements: number;
    readonly rawUtilityElements: number;
    readonly roleAdoptionPct: number;
    readonly liftCandidatesCount: number;
    readonly migrationReadinessScore: number;
  };
  readonly tokens: {
    readonly tokenCoveragePct: number;
    readonly usedSurfaces: readonly string[];
    readonly unusedSurfaces: readonly string[];
    readonly usedInks: readonly string[];
    readonly unusedInks: readonly string[];
    readonly usedBorders: readonly string[];
    readonly unusedBorders: readonly string[];
    readonly usedRoles: readonly string[];
    readonly unusedRoles: readonly string[];
    readonly usedLayers: readonly string[];
    readonly unusedLayers: readonly string[];
  };
  readonly css: {
    readonly totalBytes: number;
    readonly minifiedBytes: number;
    readonly gzipBytes: number;
    readonly minifiedGzipBytes: number;
    readonly treeShakenMinifiedBytes: number;
    readonly treeShakenGzipBytes: number;
    readonly emittedRoleRules: number;
    readonly emittedLayoutRules: number;
    readonly layerBytes: Readonly<Record<(typeof LAYER_ORDER)[number], number>>;
  };
  readonly topUtilities: ReadonlyArray<{ readonly utility: string; readonly count: number }>;
  readonly budgets?: AnalyzeBudgetResult;
}

const KIKU_CUSTOM_ELEMENTS = new Set([
  "kiku-dialog",
  "kiku-popover",
  "kiku-tabs",
  "kiku-menu",
  "kiku-accordion",
  "kiku-toast",
  "kiku-switch",
  "kiku-tooltip",
  "kiku-drawer",
  "kiku-select",
  "kiku-combobox",
  "kiku-alert-dialog",
]);

function extractJsxClassMetadata(
  expr: ts.Expression
): { classes: string[]; kikuRole?: string } {
  const classes: string[] = [];
  if (ts.isParenthesizedExpression(expr)) {
    return extractJsxClassMetadata(expr.expression);
  }
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    classes.push(...expr.text.split(/\s+/).filter(Boolean));
    return { classes };
  }
  if (ts.isTemplateExpression(expr)) {
    classes.push(...expr.head.text.split(/\s+/).filter(Boolean));
    for (const span of expr.templateSpans) {
      classes.push(...extractJsxClassMetadata(span.expression).classes);
      classes.push(...span.literal.text.split(/\s+/).filter(Boolean));
    }
    return { classes };
  }
  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
      classes.push(...extractJsxClassMetadata(expr.right).classes);
      return { classes };
    }
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
      classes.push(...extractJsxClassMetadata(expr.left).classes);
      classes.push(...extractJsxClassMetadata(expr.right).classes);
      return { classes };
    }
  }
  if (ts.isObjectLiteralExpression(expr)) {
    for (const prop of expr.properties) {
      if (ts.isPropertyAssignment(prop)) {
        if (ts.isStringLiteral(prop.name) || ts.isNoSubstitutionTemplateLiteral(prop.name)) {
          classes.push(...prop.name.text.split(/\s+/).filter(Boolean));
        } else if (ts.isIdentifier(prop.name)) {
          classes.push(prop.name.text);
        }
      }
    }
    return { classes };
  }
  if (ts.isArrayLiteralExpression(expr)) {
    for (const el of expr.elements) {
      if (ts.isExpression(el)) classes.push(...extractJsxClassMetadata(el).classes);
    }
    return { classes };
  }
  if (ts.isConditionalExpression(expr)) {
    classes.push(...extractJsxClassMetadata(expr.whenTrue).classes);
    classes.push(...extractJsxClassMetadata(expr.whenFalse).classes);
    return { classes };
  }
  if (
    ts.isCallExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    ["cn", "clsx", "cx", "twMerge", "classNames", "classnames"].includes(expr.expression.text)
  ) {
    for (const arg of expr.arguments) {
      classes.push(...extractJsxClassMetadata(arg).classes);
    }
    return { classes };
  }
  if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) && expr.expression.text === "kiku") {
    const roleArg = expr.arguments[0];
    const extraClasses: string[] = [];
    for (const arg of expr.arguments.slice(2)) {
      extraClasses.push(...extractJsxClassMetadata(arg).classes);
    }
    return {
      classes: extraClasses,
      kikuRole: roleArg && ts.isStringLiteral(roleArg) ? roleArg.text : undefined,
    };
  }
  return { classes };
}

function measureLayerBytes(css: string): Record<(typeof LAYER_ORDER)[number], number> {
  const out = Object.fromEntries(LAYER_ORDER.map((l) => [l, 0])) as Record<
    (typeof LAYER_ORDER)[number],
    number
  >;

  for (const layerName of LAYER_ORDER) {
    const marker = `@layer ${layerName} {`;
    const start = css.indexOf(marker);
    if (start === -1) continue;
    let depth = 0;
    let end = start;
    for (let i = start + marker.length - 1; i < css.length; i++) {
      const ch = css[i];
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    if (end > start) {
      out[layerName] = Buffer.byteLength(css.slice(start, end), "utf8");
    }
  }
  return out;
}

function extractBaseAndStripAlpha(raw: string): string {
  let depth = 0;
  let lastColon = -1;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "[") depth++;
    else if (ch === "]" && depth > 0) depth--;
    else if (ch === ":" && depth === 0) lastColon = i;
  }
  const base = lastColon === -1 ? raw : raw.slice(lastColon + 1);
  const slashIdx = base.indexOf("/");
  if (slashIdx !== -1 && /^\d{1,3}$/.test(base.slice(slashIdx + 1))) {
    return base.slice(0, slashIdx);
  }
  return base;
}

/** Analyze bundle layer sizes, token utilization coverage, role adoption %, and Tailwind lift readiness. */
export function analyzeProject(options: AnalyzeProjectOptions): AnalyzeReport {
  const { contract, files, cwd } = options;

  let totalElements = 0;
  let kikuRoleElements = 0;
  const utilityCounts = new Map<string, number>();
  const usedUtilities = new Set<string>();
  const usedElements = new Set<string>();
  const usedRolesSet = new Set<string>();

  const recordClassToken = (cls: string) => {
    usedUtilities.add(cls);
    utilityCounts.set(cls, (utilityCounts.get(cls) ?? 0) + 1);
    for (const roleName of Object.keys(contract.roles)) {
      if (cls === `k-${roleName}`) usedRolesSet.add(roleName);
    }
  };

  const recordRoleRecipe = (roleName: string) => {
    if (!Object.hasOwn(contract.roles, roleName)) return;
    usedRolesSet.add(roleName);
    const recipe = contract.roles[roleName];
    if (!recipe) return;
    for (const c of recipe.base) usedUtilities.add(c);
    if (recipe.variants) {
      for (const valMap of Object.values(recipe.variants)) {
        for (const clsList of Object.values(valMap)) {
          for (const c of clsList) usedUtilities.add(c);
        }
      }
    }
    if (recipe.compoundVariants) {
      for (const cv of recipe.compoundVariants) {
        for (const c of cv.classes) usedUtilities.add(c);
      }
    }
  };

  for (const filePath of files) {
    if (!existsSync(filePath)) continue;
    const src = readFileSync(filePath, "utf8");

    if (isTemplateFile(filePath)) {
      const parsed = parseTemplateFile(src, filePath);
      const visitTemplate = (node: TemplateElementNode) => {
        const lowerTag = node.tag.toLowerCase();
        if (lowerTag.includes("-")) usedElements.add(lowerTag);
        const isKikuTag = KIKU_CUSTOM_ELEMENTS.has(lowerTag);
        const hasClasses = node.classes.length > 0;
        const hasRoleClass = node.classes.some((c) => {
          const m = c.match(/^k-([a-zA-Z0-9_-]+)/);
          return Boolean(m?.[1] && (Object.hasOwn(contract.roles, m[1]) || KIKU_CUSTOM_ELEMENTS.has(`kiku-${m[1]}`)));
        });

        if (hasClasses || isKikuTag) {
          totalElements++;
          if (isKikuTag || hasRoleClass) {
            kikuRoleElements++;
            if (isKikuTag) {
              const shortRole = lowerTag.slice("kiku-".length);
              if (Object.hasOwn(contract.roles, shortRole)) recordRoleRecipe(shortRole);
              if (lowerTag === "kiku-dialog") {
                usedUtilities.add("layer-backdrop");
                usedUtilities.add("layer-modal");
              } else if (lowerTag === "kiku-popover" || lowerTag === "kiku-menu") {
                usedUtilities.add("layer-popover");
              } else if (lowerTag === "kiku-toast") {
                usedUtilities.add("layer-toast");
              }
            }
          }
          for (const cls of node.classes) recordClassToken(cls);
        }

        for (const child of node.children) visitTemplate(child);
      };
      for (const root of parsed.roots) visitTemplate(root);
      continue;
    }

    const sf = ts.createSourceFile(
      filePath,
      src,
      ts.ScriptTarget.Latest,
      true,
      filePath.endsWith(".tsx") || filePath.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );

    const visitTsx = (node: ts.Node) => {
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const opening = ts.isJsxElement(node) ? node.openingElement : node;
        const tagText = opening.tagName.getText(sf).toLowerCase();
        if (tagText.includes("-")) usedElements.add(tagText);
        const isKikuTag = KIKU_CUSTOM_ELEMENTS.has(tagText);
        let classAttr: ts.JsxAttribute | undefined;
        for (const prop of opening.attributes.properties) {
          if (
            ts.isJsxAttribute(prop) &&
            ts.isIdentifier(prop.name) &&
            (prop.name.text === "className" || prop.name.text === "class")
          ) {
            classAttr = prop;
            break;
          }
        }

        if (classAttr?.initializer || isKikuTag) {
          let meta: { classes: string[]; kikuRole?: string } = { classes: [] };
          if (classAttr?.initializer) {
            if (ts.isStringLiteral(classAttr.initializer)) {
              meta = { classes: classAttr.initializer.text.split(/\s+/).filter(Boolean) };
            } else if (
              ts.isJsxExpression(classAttr.initializer) &&
              classAttr.initializer.expression
            ) {
              meta = extractJsxClassMetadata(classAttr.initializer.expression);
            }
          }
          const hasRoleClass = meta.classes.some((c) => c.startsWith("k-"));
          if (meta.classes.length > 0 || meta.kikuRole || isKikuTag) {
            totalElements++;
            if (meta.kikuRole || hasRoleClass || isKikuTag) {
              kikuRoleElements++;
              if (meta.kikuRole) recordRoleRecipe(meta.kikuRole);
              if (isKikuTag) {
                const shortRole = tagText.slice("kiku-".length);
                if (shortRole in contract.roles) recordRoleRecipe(shortRole);
              }
            }
            for (const cls of meta.classes) recordClassToken(cls);
          }
        }
      }
      ts.forEachChild(node, visitTsx);
    };
    visitTsx(sf);
  }

  for (const r of usedRolesSet) recordRoleRecipe(r);

  const usedSurfacesSet = new Set<string>();
  const usedInksSet = new Set<string>();
  const usedBordersSet = new Set<string>();
  const usedLayersSet = new Set<string>();

  for (const raw of usedUtilities) {
    const base = extractBaseAndStripAlpha(raw);
    if (base.startsWith("bg-surface-")) {
      const k = base.slice("bg-surface-".length);
      if (contract.visual.surfaces[k]) usedSurfacesSet.add(k);
    } else if (
      base.startsWith("from-surface-") ||
      base.startsWith("via-surface-") ||
      base.startsWith("ring-surface-") ||
      base.startsWith("accent-surface-") ||
      base.startsWith("fill-surface-") ||
      base.startsWith("caret-surface-") ||
      base.startsWith("decoration-surface-")
    ) {
      const k = base.slice(base.indexOf("-surface-") + "-surface-".length);
      if (contract.visual.surfaces[k]) usedSurfacesSet.add(k);
    } else if (base.startsWith("to-surface-")) {
      const k = base.slice("to-surface-".length);
      if (contract.visual.surfaces[k]) usedSurfacesSet.add(k);
    } else if (base.startsWith("outline-surface-")) {
      const k = base.slice("outline-surface-".length);
      if (contract.visual.surfaces[k]) usedSurfacesSet.add(k);
    } else if (
      base.startsWith("text-ink-") ||
      base.startsWith("fill-ink-") ||
      base.startsWith("stroke-ink-") ||
      base.startsWith("caret-ink-") ||
      base.startsWith("decoration-ink-")
    ) {
      const k = base.slice(base.indexOf("-ink-") + "-ink-".length);
      if (contract.visual.inks[k]) usedInksSet.add(k);
    } else if (
      base.startsWith("border-border-") ||
      base.startsWith("ring-border-") ||
      base.startsWith("divide-border-") ||
      base.startsWith("outline-border-") ||
      base.startsWith("stroke-border-") ||
      base.startsWith("decoration-border-")
    ) {
      const k = base.slice(base.indexOf("-border-") + "-border-".length);
      if (contract.visual.borders[k]) usedBordersSet.add(k);
    } else if (base.startsWith("layer-")) {
      const k = base.slice("layer-".length);
      if (contract.layers.order.map(String).includes(k)) usedLayersSet.add(k);
    }
  }

  const allSurfaces = Object.keys(contract.visual.surfaces);
  const allInks = Object.keys(contract.visual.inks);
  const allBorders = Object.keys(contract.visual.borders);
  const allRoles = Object.keys(contract.roles);
  const allLayers = contract.layers.order.map(String);

  const splitUsage = (all: readonly string[], used: ReadonlySet<string>) => ({
    used: all.filter((k) => used.has(k)),
    unused: all.filter((k) => !used.has(k)),
  });

  const surf = splitUsage(allSurfaces, usedSurfacesSet);
  const ink = splitUsage(allInks, usedInksSet);
  const border = splitUsage(allBorders, usedBordersSet);
  const roleUsage = splitUsage(allRoles, usedRolesSet);
  const layerUsage = splitUsage(allLayers, usedLayersSet);

  const totalTokens =
    allSurfaces.length + allInks.length + allBorders.length + allRoles.length + allLayers.length;
  const usedTokenCount =
    surf.used.length +
    ink.used.length +
    border.used.length +
    roleUsage.used.length +
    layerUsage.used.length;
  const tokenCoveragePct =
    totalTokens === 0 ? 100 : Number(((usedTokenCount / totalTokens) * 100).toFixed(1));

  const usedUtilityList = Array.from(usedUtilities);
  const usedElementList = Array.from(usedElements);
  const useTreeShake = Boolean(options.treeShake);

  const unmin = emitContractCss(contract, {
    backend: "kiku-native",
    usedUtilities: usedUtilityList,
    usedElements: usedElementList,
    minify: false,
    treeShake: useTreeShake,
  });
  const min = emitContractCss(contract, {
    backend: "kiku-native",
    usedUtilities: usedUtilityList,
    usedElements: usedElementList,
    minify: true,
    treeShake: useTreeShake,
  });
  const shakenMin = useTreeShake
    ? min
    : emitContractCss(contract, {
        backend: "kiku-native",
        usedUtilities: usedUtilityList,
        usedElements: usedElementList,
        minify: true,
        treeShake: true,
      });

  const liftRes = liftSourceFiles({
    files,
    contract,
    cwd,
    write: false,
  });

  const liftCandidatesCount = liftRes.elementsPromoted + liftRes.cvaExtractedCount;
  const rawUtilityElements = totalElements - kikuRoleElements;
  const roleAdoptionPct =
    totalElements === 0 ? 100 : Number(((kikuRoleElements / totalElements) * 100).toFixed(1));
  const liftCleanPct =
    totalElements === 0
      ? 100
      : Math.max(0, 100 - Math.round((liftCandidatesCount / totalElements) * 100));
  const migrationReadinessScore = Math.round(
    roleAdoptionPct * 0.5 + tokenCoveragePct * 0.25 + liftCleanPct * 0.25
  );

  const topUtilities = Array.from(utilityCounts.entries())
    .map(([utility, count]) => ({ utility, count }))
    .sort((a, b) => b.count - a.count || a.utility.localeCompare(b.utility))
    .slice(0, 15);

  let budgetsResult: AnalyzeBudgetResult | undefined;
  const b = options.budgets;
  if (
    b &&
    (b.maxCssBytes !== undefined ||
      b.maxMinifiedCssBytes !== undefined ||
      b.maxGzipBytes !== undefined ||
      b.minAdoptionPct !== undefined ||
      b.maxUnusedTokens !== undefined)
  ) {
    const failures: string[] = [];
    if (b.maxCssBytes !== undefined && unmin.bytes > b.maxCssBytes) {
      failures.push(`css.totalBytes (${unmin.bytes}) exceeds maxCssBytes (${b.maxCssBytes})`);
    }
    if (b.maxMinifiedCssBytes !== undefined && min.bytes > b.maxMinifiedCssBytes) {
      failures.push(
        `css.minifiedBytes (${min.bytes}) exceeds maxMinifiedCssBytes (${b.maxMinifiedCssBytes})`
      );
    }
    if (b.maxGzipBytes !== undefined && min.gzipBytes > b.maxGzipBytes) {
      failures.push(
        `css.minifiedGzipBytes (${min.gzipBytes}) exceeds maxGzipBytes (${b.maxGzipBytes})`
      );
    }
    if (b.minAdoptionPct !== undefined && roleAdoptionPct < b.minAdoptionPct) {
      failures.push(
        `adoption.roleAdoptionPct (${roleAdoptionPct}%) is below minAdoptionPct (${b.minAdoptionPct}%)`
      );
    }
    const unusedTotal =
      surf.unused.length +
      ink.unused.length +
      border.unused.length +
      roleUsage.unused.length +
      layerUsage.unused.length;
    if (b.maxUnusedTokens !== undefined && unusedTotal > b.maxUnusedTokens) {
      failures.push(`unused tokens (${unusedTotal}) exceeds maxUnusedTokens (${b.maxUnusedTokens})`);
    }
    budgetsResult = { passed: failures.length === 0, failures };
  }

  return {
    contractHash: contract.contractHash,
    filesScanned: files.length,
    adoption: {
      totalElements,
      kikuRoleElements,
      rawUtilityElements,
      roleAdoptionPct,
      liftCandidatesCount,
      migrationReadinessScore,
    },
    tokens: {
      tokenCoveragePct,
      usedSurfaces: surf.used,
      unusedSurfaces: surf.unused,
      usedInks: ink.used,
      unusedInks: ink.unused,
      usedBorders: border.used,
      unusedBorders: border.unused,
      usedRoles: roleUsage.used,
      unusedRoles: roleUsage.unused,
      usedLayers: layerUsage.used,
      unusedLayers: layerUsage.unused,
    },
    css: {
      totalBytes: unmin.bytes,
      minifiedBytes: min.bytes,
      gzipBytes: unmin.gzipBytes,
      minifiedGzipBytes: min.gzipBytes,
      treeShakenMinifiedBytes: shakenMin.bytes,
      treeShakenGzipBytes: shakenMin.gzipBytes,
      emittedRoleRules: unmin.emittedRoleRules,
      emittedLayoutRules: unmin.emittedLayoutRules,
      layerBytes: measureLayerBytes(unmin.css),
    },
    topUtilities,
    ...(budgetsResult ? { budgets: budgetsResult } : {}),
  };
}

export function formatAnalyzePretty(report: AnalyzeReport): string {
  const lines: string[] = [
    `kiku analyze (contract ${report.contractHash}, ${report.filesScanned} files)`,
    `Adoption: ${report.adoption.kikuRoleElements}/${report.adoption.totalElements} kiku elements (${report.adoption.roleAdoptionPct}%), readiness ${report.adoption.migrationReadinessScore}/100, lift candidates: ${report.adoption.liftCandidatesCount}`,
    `Tokens:   ${report.tokens.tokenCoveragePct}% coverage (unused surfaces: ${report.tokens.unusedSurfaces.join(", ") || "none"}; unused inks: ${report.tokens.unusedInks.join(", ") || "none"})`,
    `CSS:      ${report.css.totalBytes} bytes (${report.css.minifiedBytes} minified, ${report.css.minifiedGzipBytes} gzip; tree-shaken: ${report.css.treeShakenMinifiedBytes}B / ${report.css.treeShakenGzipBytes}B gzip), ${report.css.emittedRoleRules} role rules, ${report.css.emittedLayoutRules} layout rules`,
    `Layers:   ${Object.entries(report.css.layerBytes).map(([k, v]) => `${k}=${v}B`).join(", ")}`,
  ];
  if (report.budgets) {
    lines.push(
      `Budgets:  ${report.budgets.passed ? "PASSED" : `FAILED (${report.budgets.failures.join("; ")})`}`
    );
  }
  return lines.join("\n");
}
