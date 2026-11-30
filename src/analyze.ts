import { existsSync, readFileSync } from "node:fs";
import ts from "typescript";
import { emitContractCss, LAYER_ORDER } from "./compiler.ts";
import { KIKU_ELEMENT_TAGS } from "./elements.ts";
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

export interface AnalyzeBudgetResult { readonly passed: boolean; readonly failures: readonly string[]; }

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
    readonly totalElements: number; readonly kikuRoleElements: number; readonly rawUtilityElements: number;
    readonly roleAdoptionPct: number; readonly liftCandidatesCount: number; readonly migrationReadinessScore: number;
  };
  readonly tokens: {
    readonly tokenCoveragePct: number;
    readonly usedSurfaces: readonly string[]; readonly unusedSurfaces: readonly string[];
    readonly usedInks: readonly string[]; readonly unusedInks: readonly string[];
    readonly usedBorders: readonly string[]; readonly unusedBorders: readonly string[];
    readonly usedRoles: readonly string[]; readonly unusedRoles: readonly string[];
    readonly usedLayers: readonly string[]; readonly unusedLayers: readonly string[];
  };
  readonly css: {
    readonly totalBytes: number; readonly minifiedBytes: number; readonly gzipBytes: number;
    readonly minifiedGzipBytes: number; readonly treeShakenMinifiedBytes: number; readonly treeShakenGzipBytes: number;
    readonly emittedRoleRules: number; readonly emittedLayoutRules: number;
    readonly layerBytes: Readonly<Record<(typeof LAYER_ORDER)[number], number>>;
  };
  readonly topUtilities: ReadonlyArray<{ readonly utility: string; readonly count: number }>;
  readonly budgets?: AnalyzeBudgetResult;
}

const KIKU_CUSTOM_ELEMENTS = new Set<string>(KIKU_ELEMENT_TAGS);
const CLASS_HELPERS = new Set(["cn", "clsx", "cx", "twMerge", "classNames", "classnames"]);

function extractJsxClassMetadata(expr: ts.Expression): { classes: string[]; kikuRole?: string } {
  const classes: string[] = [];
  if (ts.isParenthesizedExpression(expr)) return extractJsxClassMetadata(expr.expression);
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return { classes: expr.text.split(/\s+/).filter(Boolean) };
  if (ts.isTemplateExpression(expr)) {
    classes.push(...expr.head.text.split(/\s+/).filter(Boolean));
    for (const s of expr.templateSpans) classes.push(...extractJsxClassMetadata(s.expression).classes, ...s.literal.text.split(/\s+/).filter(Boolean));
    return { classes };
  }
  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return { classes: extractJsxClassMetadata(expr.right).classes };
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
      return { classes: [...extractJsxClassMetadata(expr.left).classes, ...extractJsxClassMetadata(expr.right).classes] };
    }
  }
  if (ts.isObjectLiteralExpression(expr)) {
    for (const p of expr.properties) {
      if (ts.isPropertyAssignment(p) && (ts.isStringLiteral(p.name) || ts.isNoSubstitutionTemplateLiteral(p.name) || ts.isIdentifier(p.name))) {
        classes.push(...p.name.text.split(/\s+/).filter(Boolean));
      }
    }
    return { classes };
  }
  if (ts.isArrayLiteralExpression(expr)) return { classes: expr.elements.flatMap((e) => (ts.isExpression(e) ? extractJsxClassMetadata(e).classes : [])) };
  if (ts.isConditionalExpression(expr)) return { classes: [...extractJsxClassMetadata(expr.whenTrue).classes, ...extractJsxClassMetadata(expr.whenFalse).classes] };
  if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression)) {
    if (CLASS_HELPERS.has(expr.expression.text)) return { classes: expr.arguments.flatMap((a) => extractJsxClassMetadata(a).classes) };
    if (expr.expression.text === "kiku") {
      const [roleArg, , ...extras] = expr.arguments;
      return {
        classes: extras.flatMap((a) => extractJsxClassMetadata(a).classes),
        kikuRole: roleArg && ts.isStringLiteral(roleArg) ? roleArg.text : undefined,
      };
    }
  }
  return { classes };
}

function measureLayerBytes(css: string): Record<(typeof LAYER_ORDER)[number], number> {
  const out = Object.fromEntries(LAYER_ORDER.map((l) => [l, 0])) as Record<(typeof LAYER_ORDER)[number], number>;
  for (const name of LAYER_ORDER) {
    const marker = `@layer ${name} {`, start = css.indexOf(marker);
    if (start === -1) continue;
    let depth = 0, end = start;
    for (let i = start + marker.length - 1; i < css.length; i++) {
      if (css.charCodeAt(i) === 123) depth++;
      else if (css.charCodeAt(i) === 125 && --depth === 0) { end = i + 1; break; }
    }
    if (end > start) out[name] = Buffer.byteLength(css.slice(start, end), "utf8");
  }
  return out;
}

function extractBaseNoAlpha(raw: string): string {
  let depth = 0, lastColon = -1;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c === 91) depth++; else if (c === 93 && depth > 0) depth--; else if (c === 58 && depth === 0) lastColon = i;
  }
  const base = lastColon === -1 ? raw : raw.slice(lastColon + 1);
  const s = base.indexOf("/");
  return s !== -1 && /^\d{1,3}$/.test(base.slice(s + 1)) ? base.slice(0, s) : base;
}

/** Analyze bundle layer sizes, token utilization coverage, role adoption %, and Tailwind lift readiness. */
export function analyzeProject(options: AnalyzeProjectOptions): AnalyzeReport {
  const { contract, files, cwd } = options;
  let totalElements = 0, kikuRoleElements = 0;
  const utilityCounts = new Map<string, number>();
  const usedUtilities = new Set<string>();
  const usedElements = new Set<string>();
  const usedRolesSet = new Set<string>();

  const recordTok = (cls: string) => {
    usedUtilities.add(cls);
    utilityCounts.set(cls, (utilityCounts.get(cls) ?? 0) + 1);
    if (cls.startsWith("k-") && cls.slice(2) in contract.roles) usedRolesSet.add(cls.slice(2));
  };
  const recordRole = (rn: string) => {
    usedRolesSet.add(rn);
    const r = contract.roles[rn];
    if (!r) return;
    for (const c of r.base) usedUtilities.add(c);
    for (const vm of Object.values(r.variants ?? {})) for (const list of Object.values(vm)) for (const c of list) usedUtilities.add(c);
    for (const cv of r.compoundVariants ?? []) for (const c of cv.classes) usedUtilities.add(c);
  };

  for (const fp of files) {
    if (!existsSync(fp)) continue;
    const src = readFileSync(fp, "utf8");
    if (isTemplateFile(fp)) {
      const visitTpl = (node: TemplateElementNode) => {
        const tag = node.tag.toLowerCase();
        if (tag.includes("-")) usedElements.add(tag);
        const isKiku = KIKU_CUSTOM_ELEMENTS.has(tag);
        const hasRole = node.classes.some((c) => { const m = c.match(/^k-([a-zA-Z0-9_-]+)/); return Boolean(m?.[1] && (m[1] in contract.roles || KIKU_CUSTOM_ELEMENTS.has(`kiku-${m[1]}`))); });
        if (node.classes.length > 0 || isKiku) {
          totalElements++;
          if (isKiku || hasRole) {
            kikuRoleElements++;
            if (isKiku) {
              const short = tag.slice(5);
              if (short in contract.roles) recordRole(short);
              if (tag === "kiku-dialog") { usedUtilities.add("layer-backdrop"); usedUtilities.add("layer-modal"); }
              else if (tag === "kiku-popover" || tag === "kiku-menu") usedUtilities.add("layer-popover");
              else if (tag === "kiku-toast") usedUtilities.add("layer-toast");
            }
          }
          for (const cls of node.classes) recordTok(cls);
        }
        for (const ch of node.children) visitTpl(ch);
      };
      for (const root of parseTemplateFile(src, fp).roots) visitTpl(root);
      continue;
    }

    const sf = ts.createSourceFile(fp, src, ts.ScriptTarget.Latest, true, fp.endsWith(".tsx") || fp.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const visit = (node: ts.Node) => {
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const opening = ts.isJsxElement(node) ? node.openingElement : node;
        const tag = opening.tagName.getText(sf).toLowerCase();
        if (tag.includes("-")) usedElements.add(tag);
        const isKiku = KIKU_CUSTOM_ELEMENTS.has(tag);
        const clsAttr = opening.attributes.properties.find(
          (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && ts.isIdentifier(p.name) && (p.name.text === "className" || p.name.text === "class")
        );
        if (clsAttr?.initializer || isKiku) {
          const meta = !clsAttr?.initializer ? { classes: [] as string[] }
            : ts.isStringLiteral(clsAttr.initializer) ? { classes: clsAttr.initializer.text.split(/\s+/).filter(Boolean) }
            : ts.isJsxExpression(clsAttr.initializer) && clsAttr.initializer.expression ? extractJsxClassMetadata(clsAttr.initializer.expression)
            : { classes: [] as string[] };
          if (meta.classes.length > 0 || meta.kikuRole || isKiku) {
            totalElements++;
            if (meta.kikuRole || isKiku || meta.classes.some((c) => c.startsWith("k-"))) {
              kikuRoleElements++;
              if (meta.kikuRole) recordRole(meta.kikuRole);
              if (isKiku && tag.slice(5) in contract.roles) recordRole(tag.slice(5));
            }
            for (const cls of meta.classes) recordTok(cls);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  for (const r of usedRolesSet) recordRole(r);

  const usedS = new Set<string>(), usedI = new Set<string>(), usedB = new Set<string>(), usedL = new Set<string>();
  const allL = contract.layers.order.map(String), layerSet = new Set(allL);
  for (const raw of usedUtilities) {
    const base = extractBaseNoAlpha(raw);
    const sm = base.match(/^(?:bg|from|via|to|ring|outline|accent|fill|caret|decoration)-surface-(.+)$/);
    if (sm && contract.visual.surfaces[sm[1]!]) usedS.add(sm[1]!);
    const im = base.match(/^(?:text|fill|stroke|caret|decoration)-ink-(.+)$/);
    if (im && contract.visual.inks[im[1]!]) usedI.add(im[1]!);
    const bm = base.match(/^(?:border|ring|divide|outline|stroke|decoration)-border-(.+)$/);
    if (bm && contract.visual.borders[bm[1]!]) usedB.add(bm[1]!);
    if (base.startsWith("layer-") && layerSet.has(base.slice(6))) usedL.add(base.slice(6));
  }

  const split = (all: readonly string[], used: ReadonlySet<string>) => ({ used: all.filter((k) => used.has(k)), unused: all.filter((k) => !used.has(k)) });
  const surf = split(Object.keys(contract.visual.surfaces), usedS);
  const ink = split(Object.keys(contract.visual.inks), usedI);
  const border = split(Object.keys(contract.visual.borders), usedB);
  const roleUsage = split(Object.keys(contract.roles), usedRolesSet);
  const layerUsage = split(allL, usedL);

  const totalTokens = surf.used.length + surf.unused.length + ink.used.length + ink.unused.length + border.used.length + border.unused.length + roleUsage.used.length + roleUsage.unused.length + layerUsage.used.length + layerUsage.unused.length;
  const usedTokenCount = surf.used.length + ink.used.length + border.used.length + roleUsage.used.length + layerUsage.used.length;
  const tokenCoveragePct = totalTokens === 0 ? 100 : Number(((usedTokenCount / totalTokens) * 100).toFixed(1));

  const utilList = Array.from(usedUtilities), elList = Array.from(usedElements), tsFlag = Boolean(options.treeShake);
  const unmin = emitContractCss(contract, { backend: "kiku-native", usedUtilities: utilList, usedElements: elList, minify: false, treeShake: tsFlag });
  const min = emitContractCss(contract, { backend: "kiku-native", usedUtilities: utilList, usedElements: elList, minify: true, treeShake: tsFlag });
  const shakenMin = tsFlag ? min : emitContractCss(contract, { backend: "kiku-native", usedUtilities: utilList, usedElements: elList, minify: true, treeShake: true });

  const liftRes = liftSourceFiles({ files, contract, cwd, write: false });
  const liftCandidatesCount = liftRes.elementsPromoted + liftRes.cvaExtractedCount;
  const roleAdoptionPct = totalElements === 0 ? 100 : Number(((kikuRoleElements / totalElements) * 100).toFixed(1));
  const liftCleanPct = totalElements === 0 ? 100 : Math.max(0, 100 - Math.round((liftCandidatesCount / totalElements) * 100));
  const migrationReadinessScore = Math.round(roleAdoptionPct * 0.5 + tokenCoveragePct * 0.25 + liftCleanPct * 0.25);

  const topUtilities = Array.from(utilityCounts.entries())
    .map(([utility, count]) => ({ utility, count }))
    .sort((a, b) => b.count - a.count || (a.utility < b.utility ? -1 : a.utility > b.utility ? 1 : 0))
    .slice(0, 15);

  let budgetsResult: AnalyzeBudgetResult | undefined;
  const b = options.budgets;
  if (b && Object.values(b).some((v) => v !== undefined)) {
    const failures: string[] = [];
    if (b.maxCssBytes !== undefined && unmin.bytes > b.maxCssBytes) failures.push(`css.totalBytes (${unmin.bytes}) exceeds maxCssBytes (${b.maxCssBytes})`);
    if (b.maxMinifiedCssBytes !== undefined && min.bytes > b.maxMinifiedCssBytes) failures.push(`css.minifiedBytes (${min.bytes}) exceeds maxMinifiedCssBytes (${b.maxMinifiedCssBytes})`);
    if (b.maxGzipBytes !== undefined && min.gzipBytes > b.maxGzipBytes) failures.push(`css.minifiedGzipBytes (${min.gzipBytes}) exceeds maxGzipBytes (${b.maxGzipBytes})`);
    if (b.minAdoptionPct !== undefined && roleAdoptionPct < b.minAdoptionPct) failures.push(`adoption.roleAdoptionPct (${roleAdoptionPct}%) is below minAdoptionPct (${b.minAdoptionPct}%)`);
    const unusedTotal = surf.unused.length + ink.unused.length + border.unused.length + roleUsage.unused.length + layerUsage.unused.length;
    if (b.maxUnusedTokens !== undefined && unusedTotal > b.maxUnusedTokens) failures.push(`unused tokens (${unusedTotal}) exceeds maxUnusedTokens (${b.maxUnusedTokens})`);
    budgetsResult = { passed: failures.length === 0, failures };
  }

  return {
    contractHash: contract.contractHash, filesScanned: files.length,
    adoption: { totalElements, kikuRoleElements, rawUtilityElements: totalElements - kikuRoleElements, roleAdoptionPct, liftCandidatesCount, migrationReadinessScore },
    tokens: { tokenCoveragePct, usedSurfaces: surf.used, unusedSurfaces: surf.unused, usedInks: ink.used, unusedInks: ink.unused, usedBorders: border.used, unusedBorders: border.unused, usedRoles: roleUsage.used, unusedRoles: roleUsage.unused, usedLayers: layerUsage.used, unusedLayers: layerUsage.unused },
    css: { totalBytes: unmin.bytes, minifiedBytes: min.bytes, gzipBytes: unmin.gzipBytes, minifiedGzipBytes: min.gzipBytes, treeShakenMinifiedBytes: shakenMin.bytes, treeShakenGzipBytes: shakenMin.gzipBytes, emittedRoleRules: unmin.emittedRoleRules, emittedLayoutRules: unmin.emittedLayoutRules, layerBytes: measureLayerBytes(unmin.css) },
    topUtilities,
    ...(budgetsResult ? { budgets: budgetsResult } : {}),
  };
}

export function formatAnalyzePretty(report: AnalyzeReport): string {
  const lines = [
    `kiku analyze (contract ${report.contractHash}, ${report.filesScanned} files)`,
    `Adoption: ${report.adoption.kikuRoleElements}/${report.adoption.totalElements} kiku elements (${report.adoption.roleAdoptionPct}%), readiness ${report.adoption.migrationReadinessScore}/100, lift candidates: ${report.adoption.liftCandidatesCount}`,
    `Tokens:   ${report.tokens.tokenCoveragePct}% coverage (unused surfaces: ${report.tokens.unusedSurfaces.join(", ") || "none"}; unused inks: ${report.tokens.unusedInks.join(", ") || "none"})`,
    `CSS:      ${report.css.totalBytes} bytes (${report.css.minifiedBytes} minified, ${report.css.minifiedGzipBytes} gzip; tree-shaken: ${report.css.treeShakenMinifiedBytes}B / ${report.css.treeShakenGzipBytes}B gzip), ${report.css.emittedRoleRules} role rules, ${report.css.emittedLayoutRules} layout rules`,
    `Layers:   ${Object.entries(report.css.layerBytes).map(([k, v]) => `${k}=${v}B`).join(", ")}`,
  ];
  if (report.budgets) lines.push(`Budgets:  ${report.budgets.passed ? "PASSED" : `FAILED (${report.budgets.failures.join("; ")})`}`);
  return lines.join("\n");
}
