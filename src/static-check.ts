import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import ts from "typescript";
import { contrastRatio, oklchDistance } from "./color.ts";
import { extractFastClassesFromExpr, parseFastInlineStyleExpr, scanFastJsx, type FastJsxNode } from "./jsx-scanner.ts";
import { isTemplateFile, parseTemplateFile, type TemplateElementNode } from "./template-parser.ts";
import type {
  AntiHackBaseline, CanonicalState, CompiledContract, DomAdapterKind, InteractionRole,
  InteractiveTargetEntry, KikuManifest, ReplacementHint, StaticCheckResult,
  StaticDiagnostic, StaticDiagnosticCode, UnknownContrastEntry,
} from "./types.ts";

const INLINE_TAGS = new Set(["span", "a", "strong", "em", "code", "label", "small", "b", "i"]);
const CLASS_HELPER_NAMES = new Set(["cn", "clsx", "cx", "twMerge", "classNames", "classnames"]);
const KIKU_EL_ROLES: Readonly<Record<string, InteractionRole | null>> = {
  "kiku-dialog": "dialog", "kiku-drawer": "dialog", "kiku-alert-dialog": "dialog",
  "kiku-popover": "popover", "kiku-tabs": "tabs", "kiku-menu": "menu", "kiku-select": "menu",
  "kiku-combobox": "menu", "kiku-accordion": null, "kiku-toast": null, "kiku-switch": null, "kiku-tooltip": null,
};
const ADAPTER_SUB_SLOTS: Readonly<Record<string, string>> = {
  trigger: "trigger", popup: "panel", content: "panel", backdrop: "backdrop",
  close: "close", title: "title", item: "item", tab: "tab", list: "list",
};
const STATE_VARIANT_MAP: Readonly<Record<string, readonly string[]>> = {
  hover: ["hover"], "focus-visible": ["focus-visible", "focus"],
  disabled: ["disabled", "data-[disabled]", "aria-disabled"],
  invalid: ["invalid", "aria-invalid", "data-[invalid]", "aria-[invalid=true]"],
  open: ["open", "data-[open]", "data-[state=open]", "popover-open"],
  closing: ["data-[ending-style]", "data-[state=closed]", "data-[closed]"],
  expanded: ["aria-expanded", "data-[popup-open]", "data-[state=open]"],
  selected: ["aria-selected", "data-[selected]", "data-[state=active]"],
  highlighted: ["data-[highlighted]", "focus-visible", "focus"],
};

type DisplayKind = "block" | "inline" | "flex" | "grid" | "inline-flex" | "inline-grid" | "unknown";
type PositionKind = "static" | "relative" | "absolute" | "fixed" | "sticky";

interface ElementContext {
  readonly surface: string | "unknown";
  readonly surfaceLine: number | null;
  readonly surfaceNestingDepth: number;
  readonly surfaceUnknownReason?: UnknownContrastEntry["reason"];
  readonly display: DisplayKind;
  readonly childDisplayHint?: ReadonlyMap<string, DisplayKind>;
  readonly position: PositionKind;
  readonly clipsOverflow: boolean;
  readonly overflowClipLine: number | null;
  readonly interactionRole: InteractionRole | null;
  readonly insideKikuElement?: boolean;
}

interface ParsedClassToken { readonly raw: string; readonly variants: readonly string[]; readonly base: string; readonly stateKey: string; }

const TOKEN_PARSE_CACHE = new Map<string, ParsedClassToken>();
function parseClassToken(raw: string): ParsedClassToken {
  const hit = TOKEN_PARSE_CACHE.get(raw);
  if (hit) return hit;
  let tok: ParsedClassToken;
  if (!raw.includes(":")) tok = { raw, variants: [], base: raw, stateKey: "" };
  else {
    const parts: string[] = [];
    let depth = 0, start = 0;
    for (let i = 0; i < raw.length; i++) {
      const c = raw.charCodeAt(i);
      if (c === 91) depth++;
      else if (c === 93 && depth > 0) depth--;
      else if (c === 58 && depth === 0) { parts.push(raw.slice(start, i)); start = i + 1; }
    }
    parts.push(raw.slice(start));
    const variants = parts.slice(0, -1);
    tok = { raw, variants, base: parts[parts.length - 1] ?? raw, stateKey: variants.join(":") };
  }
  if (TOKEN_PARSE_CACHE.size >= 4096) TOKEN_PARSE_CACHE.clear();
  TOKEN_PARSE_CACHE.set(raw, tok);
  return tok;
}

interface ContractStaticIndex {
  readonly layers: Set<string>;
  readonly replacements: Map<string, ReplacementHint[]>;
  readonly propGroups: Map<string, string | null>;
  readonly contrasts: Map<string, number>;
}
const CONTRACT_IDX = new WeakMap<CompiledContract, ContractStaticIndex>();
function getContractIndex(contract: CompiledContract): ContractStaticIndex {
  let idx = CONTRACT_IDX.get(contract);
  if (!idx) {
    idx = { layers: new Set<string>(contract.layers.order as readonly string[]), replacements: new Map(), propGroups: new Map(), contrasts: new Map() };
    CONTRACT_IDX.set(contract, idx);
  }
  return idx;
}

function extractStringValues(expr: ts.Expression): string[] {
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return [expr.text];
  if (ts.isConditionalExpression(expr)) return [...extractStringValues(expr.whenTrue), ...extractStringValues(expr.whenFalse)];
  return [];
}

function extractClassStringsFromExpr(expr: ts.Expression, inCond = false): {
  classes: string[]; conditionalClasses: Set<string>; hasDynamicClasses: boolean;
  roleCall?: { role: string; variantsList: Record<string, string>[]; extraClasses: string[] };
} {
  const classes: string[] = [], conditionalClasses = new Set<string>();
  let hasDynamicClasses = false;
  const push = (raw: string, cond: boolean) => { for (const t of raw.split(/\s+/)) if (t) { classes.push(t); if (cond) conditionalClasses.add(t); } };
  const merge = (sub: ReturnType<typeof extractClassStringsFromExpr>) => {
    classes.push(...sub.classes);
    for (const c of sub.conditionalClasses) conditionalClasses.add(c);
    if (sub.hasDynamicClasses) hasDynamicClasses = true;
  };
  const ret = () => ({ classes, conditionalClasses, hasDynamicClasses });

  if (ts.isParenthesizedExpression(expr)) return extractClassStringsFromExpr(expr.expression, inCond);
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) { push(expr.text, inCond); return ret(); }
  if (ts.isTemplateExpression(expr)) {
    push(expr.head.text, inCond);
    for (const span of expr.templateSpans) { merge(extractClassStringsFromExpr(span.expression, true)); push(span.literal.text, inCond); }
    return ret();
  }
  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) { merge(extractClassStringsFromExpr(expr.right, true)); return ret(); }
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
      merge(extractClassStringsFromExpr(expr.left, true)); merge(extractClassStringsFromExpr(expr.right, true)); return ret();
    }
  }
  if (ts.isObjectLiteralExpression(expr)) {
    for (const p of expr.properties) {
      if (ts.isPropertyAssignment(p) && (ts.isStringLiteral(p.name) || ts.isNoSubstitutionTemplateLiteral(p.name) || ts.isIdentifier(p.name))) push(p.name.text, true);
    }
    return ret();
  }
  if (ts.isArrayLiteralExpression(expr)) { for (const el of expr.elements) if (ts.isExpression(el)) merge(extractClassStringsFromExpr(el, inCond)); return ret(); }
  if (ts.isConditionalExpression(expr)) { merge(extractClassStringsFromExpr(expr.whenTrue, true)); merge(extractClassStringsFromExpr(expr.whenFalse, true)); return ret(); }
  if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression)) {
    if (CLASS_HELPER_NAMES.has(expr.expression.text)) { for (const a of expr.arguments) merge(extractClassStringsFromExpr(a, inCond)); return ret(); }
    if (expr.expression.text === "kiku") {
      const [roleArg, variantArg, ...extraArgs] = expr.arguments;
      if (roleArg && ts.isStringLiteral(roleArg)) {
        let variantsList: Record<string, string>[] = [{}];
        if (variantArg && ts.isObjectLiteralExpression(variantArg)) {
          for (const prop of variantArg.properties) {
            if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name)) {
              const vals = extractStringValues(prop.initializer);
              if (vals.length > 0) {
                const next: Record<string, string>[] = [];
                for (const ex of variantsList) for (const v of vals) if (next.length < 8) next.push({ ...ex, [prop.name.text]: v });
                variantsList = next;
              }
            }
          }
        }
        const extraClasses: string[] = [];
        for (const a of extraArgs) { const sub = extractClassStringsFromExpr(a, inCond); extraClasses.push(...sub.classes); for (const c of sub.conditionalClasses) conditionalClasses.add(c); if (sub.hasDynamicClasses) hasDynamicClasses = true; }
        return { classes: extraClasses, conditionalClasses, hasDynamicClasses, roleCall: { role: roleArg.text, variantsList, extraClasses } };
      }
    }
  }
  if (ts.isCallExpression(expr) || ts.isIdentifier(expr) || ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) hasDynamicClasses = true;
  return ret();
}

function parseStaticColorToken(raw: string, prefix: string): { key: string; alpha: number } | null {
  if (!raw.startsWith(prefix)) return null;
  const rest = raw.slice(prefix.length), idx = rest.indexOf("/");
  if (idx === -1) return { key: rest, alpha: 100 };
  const rawAlpha = rest.slice(idx + 1);
  if (!/^\d{1,3}$/.test(rawAlpha)) return { key: rest, alpha: 100 };
  const alpha = Number(rawAlpha);
  return alpha <= 100 ? { key: rest.slice(0, idx), alpha } : { key: rest, alpha: 100 };
}

function resolvePropertyGroup(base: string, contract?: CompiledContract): string | null {
  if (base.startsWith("p-")) return "padding";
  if (base.startsWith("px-")) return "padding-x";
  if (base.startsWith("py-")) return "padding-y";
  if (base.startsWith("m-")) return "margin";
  if (base.startsWith("bg-")) {
    if (base === "bg-none" || /^bg-(?:gradient|linear|radial|conic)-/.test(base)) return "background-image";
    if (/^bg-(auto|cover|contain)$/.test(base)) return "background-size";
    if (/^bg-(bottom|center|left|left-bottom|left-top|right|right-bottom|right-top|top)$/.test(base)) return "background-position";
    if (/^bg-(repeat|no-repeat|repeat-x|repeat-y|repeat-round|repeat-space)$/.test(base)) return "background-repeat";
    if (/^bg-clip-(border|padding|content|text)$/.test(base)) return "background-clip";
    if (/^bg-origin-(border|padding|content)$/.test(base)) return "background-origin";
    if (/^bg-(fixed|local|scroll)$/.test(base)) return "background-attachment";
    return base.startsWith("bg-blend-") ? "background-blend-mode" : "background";
  }
  if (base.startsWith("text-")) {
    if (/^text-(left|center|right|justify|start|end)$/.test(base)) return "text-align";
    if (/^text-(wrap|nowrap|balance|pretty)$/.test(base)) return "text-wrap";
    if (/^text-(ellipsis|clip)$/.test(base)) return "text-overflow";
    if (/^text-(?:fluid-)?(xs|sm|base|lg|xl|[2-9]xl)$/.test(base) || /^text-\[(?:length:|clamp\(|calc\(|min\(|max\(|\d)/.test(base) || Boolean(contract?.visual.typeScale[base.slice(5)])) return "font-size";
    return "color";
  }
  if (base.startsWith("rounded")) {
    const dir = base.match(/^rounded-(tl|tr|bl|br|ss|se|es|ee|t|b|l|r|s|e)(?:-|$)/);
    if (dir) return `border-radius-${dir[1]}`;
    if (base === "rounded" || base.startsWith("rounded-")) return "border-radius";
  }
  if (/^(block|inline|inline-block|flex|inline-flex|grid|inline-grid|hidden)$/.test(base)) return "display";
  if (/^(static|relative|absolute|fixed|sticky)$/.test(base)) return "position";
  if (base.startsWith("z-") || base.startsWith("layer-")) return "z-index";
  return null;
}

function resolvePropertyGroupCached(base: string, contract: CompiledContract, idx: ContractStaticIndex): string | null {
  const hit = idx.propGroups.get(base);
  if (hit !== undefined) return hit;
  const val = resolvePropertyGroup(base, contract);
  if (idx.propGroups.size < 4096) idx.propGroups.set(base, val);
  return val;
}

function getCachedContrast(idx: ContractStaticIndex, surface: string, ink: string, inkAlpha: number, theme: string, fgRgba: { r: number; g: number; b: number; a: number }, bgRgba: { r: number; g: number; b: number; a: number }): number {
  const key = `${surface}|${ink}|${inkAlpha}|${theme}`, hit = idx.contrasts.get(key);
  if (hit !== undefined) return hit;
  const ratio = contrastRatio(inkAlpha < 100 ? { ...fgRgba, a: fgRgba.a * (inkAlpha / 100) } : fgRgba, bgRgba);
  idx.contrasts.set(key, ratio);
  return ratio;
}

function mapPropertyForLock(base: string): string | null {
  if (base.startsWith("bg-")) return "background";
  if (/^text-(ink-|surface-|border-|#|[a-z]+-\d)/.test(base)) return "color";
  if (base.startsWith("rounded")) return "border-radius";
  if (base.startsWith("z-") || base.startsWith("layer-")) return "layer";
  return /^(duration-|ease-|transition|motion-)/.test(base) ? "motion" : null;
}

function detectImportAdapters(sf: ts.SourceFile) {
  const adapters = new Set<DomAdapterKind>(["native"]);
  const importedSymbolToAdapter = new Map<string, { adapter: DomAdapterKind; role?: InteractionRole; slot?: string }>();
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const mod = stmt.moduleSpecifier.text;
    const adapter: DomAdapterKind | null = mod.startsWith("@base-ui/") ? "base-ui" : mod.startsWith("@radix-ui/") ? "radix" : mod.startsWith("@ark-ui/") || mod.startsWith("@zag-js/") ? "ark-zag" : null;
    if (!adapter) continue;
    adapters.add(adapter);
    if (stmt.importClause?.namedBindings && ts.isNamedImports(stmt.importClause.namedBindings)) {
      for (const el of stmt.importClause.namedBindings.elements) {
        const local = el.name.text, l = local.toLowerCase();
        const role: InteractionRole | undefined = l.includes("dialog") ? "dialog" : l.includes("popover") ? "popover" : l.includes("menu") || l.includes("dropdown") ? "menu" : l.includes("tabs") ? "tabs" : undefined;
        importedSymbolToAdapter.set(local, { adapter, role });
      }
    }
  }
  return { adapters, importedSymbolToAdapter };
}

function findBestInkReplacements(contract: CompiledContract, surfaceKey: string, currentInkKey: string, theme: string, req: number): ReplacementHint[] {
  const idx = getContractIndex(contract), key = `${surfaceKey}|${currentInkKey}|${theme}|${req}`;
  const cached = idx.replacements.get(key);
  if (cached) return cached;
  const surfaceColor = contract.visual.surfaces[surfaceKey]?.[theme];
  const curInk = contract.visual.inks[currentInkKey]?.[theme];
  if (!surfaceColor) return [];
  const out: ReplacementHint[] = [];
  for (const [inkKey, tm] of Object.entries(contract.visual.inks)) {
    const c = tm[theme];
    if (!c) continue;
    const ratio = contrastRatio(c.rgba, surfaceColor.rgba);
    if (ratio >= req) out.push({ token: `text-ink-${inkKey}`, ratio, oklchDelta: curInk ? oklchDistance(curInk.oklch, c.oklch) : 0 });
  }
  const top = out.sort((a, b) => (a.oklchDelta ?? 0) - (b.oklchDelta ?? 0)).slice(0, 3);
  idx.replacements.set(key, top);
  return top;
}

const hasStateCoverage = (tokens: readonly ParsedClassToken[], state: CanonicalState): boolean =>
  state === "default" || tokens.some((t) => t.variants.some((v) => (STATE_VARIANT_MAP[state] ?? [state]).includes(v)));

export interface StaticCheckOptions {
  readonly contract: CompiledContract;
  readonly files: readonly string[];
  readonly cwd?: string;
  readonly manifestPath?: string;
  readonly acceptBaseline?: boolean;
  readonly inMemoryFiles?: ReadonlyMap<string, string>;
}

interface StaticCheckCounters { unsafeClassCount: number; kikuIgnoreCount: number; allowOverflowCount: number; }

interface ElementInspectionInput {
  readonly tagText: string; readonly line: number; readonly col: number; readonly relFile: string; readonly src: string;
  readonly contract: CompiledContract; readonly parentCtx: ElementContext; readonly isCustomComponent: boolean;
  readonly rawClasses: readonly string[]; readonly conditionalClasses?: ReadonlySet<string>;
  readonly hasDynamicClasses?: boolean; readonly hasDynamicInlineStyle?: boolean;
  readonly inlineStyleDisplay?: DisplayKind; readonly inlineStylePosition?: PositionKind;
  readonly roleCall?: { readonly role: string; readonly variantsList: Record<string, string>[]; readonly extraClasses: string[] };
  readonly hasAttr: (name: string) => boolean; readonly getAttrString: (name: string) => string | undefined;
  readonly importedSymbolToAdapter: ReadonlyMap<string, { adapter: DomAdapterKind; role?: InteractionRole; slot?: string }>;
  readonly diagnostics: StaticDiagnostic[]; readonly interactiveTargets: InteractiveTargetEntry[];
  readonly staticUnknownContrastNodes: UnknownContrastEntry[]; readonly counters: StaticCheckCounters;
}

const isFlexOrGrid = (d: DisplayKind) => d === "flex" || d === "inline-flex" || d === "grid" || d === "inline-grid";

function checkElement(input: ElementInspectionInput): ElementContext {
  const {
    tagText, line, col, relFile, src, contract, parentCtx, isCustomComponent, rawClasses,
    conditionalClasses, hasDynamicClasses, hasDynamicInlineStyle, inlineStyleDisplay, inlineStylePosition,
    roleCall, hasAttr, getAttrString, importedSymbolToAdapter, diagnostics, interactiveTargets, staticUnknownContrastNodes, counters,
  } = input;

  const diag = (code: StaticDiagnosticCode, message: string, extra?: Partial<StaticDiagnostic>) =>
    diagnostics.push({ code, severity: "error", file: relFile, line, col, message, ...extra });

  if (hasAttr("data-kiku-ignore")) counters.kikuIgnoreCount++;
  if (hasAttr("data-allow-overflow")) counters.allowOverflowCount++;

  let effectiveClasses: readonly string[] = rawClasses;
  const variantBranches: string[][] = [];
  if (roleCall) {
    const recipe = contract.roles[roleCall.role];
    if (recipe) {
      const merged = new Set<string>(recipe.base);
      for (const combo of roleCall.variantsList) {
        const resolved: Record<string, string> = { ...(recipe.defaultVariants ?? {}), ...combo };
        const branch = [...recipe.base];
        for (const [vk, vv] of Object.entries(resolved)) {
          for (const vc of recipe.variants?.[vk]?.[vv] ?? []) { merged.add(vc); branch.push(vc); }
        }
        for (const cv of recipe.compoundVariants ?? []) {
          if (Object.entries(cv.when).every(([k, v]) => resolved[k] === v)) { for (const cc of cv.classes) { merged.add(cc); branch.push(cc); } }
        }
        variantBranches.push(branch);
      }
      for (const extra of roleCall.extraClasses) {
        const prop = mapPropertyForLock(parseClassToken(extra).base);
        if (prop && recipe.ownedProperties.includes(prop)) {
          diag("ROLE_PROPERTY_OVERRIDE_FORBIDDEN", `kiku("${roleCall.role}") owns "${prop}" and forbids override "${extra}"`, { context: { role: roleCall.role, property: prop, className: extra } });
        }
      }
      effectiveClasses = [...merged, ...roleCall.extraClasses];
    }
  }

  if (roleCall && variantBranches.length > 1) {
    for (const branch of variantBranches) {
      let bSurf: string | null = null, bSurfA = 100, bInk: string | null = null, bInkA = 100, bScale = "base";
      for (const cls of branch) {
        const sp = parseStaticColorToken(cls, "bg-surface-");
        if (sp && contract.visual.surfaces[sp.key]) { bSurf = sp.key; bSurfA = sp.alpha; continue; }
        const ip = parseStaticColorToken(cls, "text-ink-");
        if (ip && contract.visual.inks[ip.key]) { bInk = ip.key; bInkA = ip.alpha; continue; }
        if (cls.startsWith("text-") && contract.visual.typeScale[cls.slice(5)]) bScale = cls.slice(5);
      }
      if (bSurf && bSurfA === 100 && bInk) {
        const req = contract.visual.typeScale[bScale]?.isLargeText ? contract.visual.contrast.largeTextMin : contract.visual.contrast.normalTextMin;
        for (const theme of contract.visual.themes) {
          const bg = contract.visual.surfaces[bSurf]?.[theme], fg = contract.visual.inks[bInk]?.[theme];
          if (!bg || !fg) continue;
          const ratio = contrastRatio(bInkA < 100 ? { ...fg.rgba, a: fg.rgba.a * (bInkA / 100) } : fg.rgba, bg.rgba);
          if (ratio < req) diag("TREE_CONTRAST_FAIL", `Variant branch contrast ${ratio}:1 for text-ink-${bInk}${bInkA < 100 ? `/${bInkA}` : ""} on bg-surface-${bSurf} (${theme}) is below ${req}:1`, { theme, measured: { ratio, required: req }, allowedReplacements: findBestInkReplacements(contract, bSurf, bInk, theme, req) });
        }
      }
    }
  }

  const tokens: ParsedClassToken[] = [], baseTokens: ParsedClassToken[] = [];
  for (const cls of effectiveClasses) {
    if (cls.startsWith("unsafe-")) counters.unsafeClassCount++;
    const tok = parseClassToken(cls);
    tokens.push(tok);
    if (tok.variants.length === 0) baseTokens.push(tok);
  }

  const lowerTag = tagText.toLowerCase(), isKikuElHost = lowerTag in KIKU_EL_ROLES;
  const effCustom = isCustomComponent && !isKikuElHost, parentFG = isFlexOrGrid(parentCtx.display);
  const inheritedDisp = parentCtx.childDisplayHint?.get(lowerTag) ?? parentCtx.childDisplayHint?.get("*");

  let ownSurface: string | "unknown" = effCustom ? "unknown" : parentCtx.surface;
  let ownSurfaceLine = effCustom ? null : parentCtx.surfaceLine;
  let ownSurfaceDepth = effCustom ? 0 : parentCtx.surfaceNestingDepth;
  let ownDisplay: DisplayKind = effCustom || hasDynamicClasses || hasDynamicInlineStyle
    ? "unknown" : inlineStyleDisplay ?? inheritedDisp ?? (INLINE_TAGS.has(tagText) ? (parentFG ? "block" : parentCtx.display === "unknown" ? "unknown" : "inline") : "block");
  let ownPosition: PositionKind = inlineStylePosition ?? "static";
  let hasFloat = false, hasCondFG = false, hasRespFG = false;
  let ownChildDispHint: Map<string, DisplayKind> | undefined;
  const cIdx = getContractIndex(contract);

  if (parentCtx.insideKikuElement) {
    const preSlot = getAttrString("data-slot");
    if ((preSlot === "panel" && (parentCtx.interactionRole === "dialog" || parentCtx.interactionRole === "popover" || parentCtx.interactionRole === "menu")) || preSlot === "positioner" || preSlot === "backdrop" || preSlot === "viewport") {
      ownPosition = "fixed";
      if ((preSlot === "panel" || preSlot === "positioner") && contract.visual.surfaces["canvas"]) ownSurface = "canvas";
    } else if (preSlot === "item" && !parentCtx.interactionRole && contract.visual.surfaces["card"]) ownSurface = "card";
  }

  let ownClips = parentCtx.clipsOverflow, ownClipLine = parentCtx.overflowClipLine;
  let ownInk: string | null = null, ownInkA = 100, ownTextScale = "base", isBold = false;
  let surfUnknownReason: UnknownContrastEntry["reason"] = effCustom ? "cross-component-boundary" : (parentCtx.surfaceUnknownReason ?? "cross-component-boundary");

  const seenGroups = tokens.length > 1 ? new Map<string, string>() : null;
  for (const t of tokens) {
    if (t.variants.length > 0) {
      if (t.base === "flex" || t.base === "inline-flex" || t.base === "grid" || t.base === "inline-grid") hasRespFG = true;
      for (const v of t.variants) {
        const m = v.charCodeAt(0) === 91 ? v.match(/^\[&(?:>|_)([a-zA-Z0-9*_-]+)\]$/) : null;
        if (m && (t.base === "flex" || t.base === "inline-flex" || t.base === "grid" || t.base === "inline-grid" || t.base === "block")) {
          (ownChildDispHint ??= new Map()).set(m[1]!.toLowerCase(), t.base);
        }
      }
    }
    if (!seenGroups || conditionalClasses?.has(t.raw)) continue;
    const group = resolvePropertyGroupCached(t.base, contract, cIdx);
    if (group) {
      const key = t.stateKey ? `${t.stateKey}::${group}` : group, prev = seenGroups.get(key);
      if (prev && prev !== t.raw) diag("CONFLICTING_UTILITY", `Conflicting utilities for "${group}": "${prev}" and "${t.raw}"`, { context: { group, first: prev, second: t.raw } });
      else seenGroups.set(key, t.raw);
    }
  }

  for (const t of baseTokens) {
    const b = t.base;
    if (b.startsWith("bg-ink-") || b.startsWith("bg-border-")) {
      diag("COLOR_ROLE_MISUSE", `Background cannot use non-surface token "${b}"`, { allowedReplacements: Object.keys(contract.visual.surfaces).slice(0, 3).map((s) => ({ token: `bg-surface-${s}` })) });
    } else if (b.startsWith("text-surface-")) {
      diag("COLOR_ROLE_MISUSE", `Text cannot use surface token "${b}"`, { allowedReplacements: Object.keys(contract.visual.inks).slice(0, 3).map((i) => ({ token: `text-ink-${i}` })) });
    } else if (/^(from|via|to)-(ink-|border-|\[#)/.test(b)) {
      const dir = b.split("-")[0] ?? "from";
      diag("COLOR_ROLE_MISUSE", `Gradient stop "${b}" must use a contract surface token (e.g., ${dir}-surface-*)`, { allowedReplacements: Object.keys(contract.visual.surfaces).slice(0, 3).map((s) => ({ token: `${dir}-surface-${s}` })) });
    }

    if (b.startsWith("bg-surface-")) {
      const p = parseStaticColorToken(b, "bg-surface-");
      if (p && contract.visual.surfaces[p.key]) {
        ownSurfaceLine = line;
        if (p.alpha < 100) { ownSurface = "unknown"; surfUnknownReason = "dynamic-surface"; }
        else {
          ownSurface = p.key; surfUnknownReason = "cross-component-boundary";
          if (p.key !== "canvas") {
            ownSurfaceDepth = parentCtx.surfaceNestingDepth + 1;
            if (contract.aesthetics.enabled && ownSurfaceDepth > contract.aesthetics.maxSurfaceNestingDepth) {
              diag("DEEP_CARD_NESTING", `Non-canvas surface nesting depth ${ownSurfaceDepth} exceeds max ${contract.aesthetics.maxSurfaceNestingDepth}`, { severity: "warn", measured: { depth: ownSurfaceDepth, maxAllowed: contract.aesthetics.maxSurfaceNestingDepth } });
            }
          }
        }
      }
    } else if (b.startsWith("text-ink-")) {
      const p = parseStaticColorToken(b, "text-ink-");
      if (p && contract.visual.inks[p.key]) { ownInk = p.key; ownInkA = p.alpha; }
    } else if (b.startsWith("text-") && contract.visual.typeScale[b.slice(5)]) ownTextScale = b.slice(5);

    if (b === "font-bold" || b === "font-semibold") isBold = true;
    const isCond = Boolean(conditionalClasses?.has(t.raw));
    if (b === "flex" || b === "inline-flex" || b === "grid" || b === "inline-grid") { if (isCond) hasCondFG = true; else ownDisplay = b; }
    else if (b === "block" || b === "inline-block" || /^line-clamp-\d+$/.test(b)) { if (!isCond) ownDisplay = "block"; }
    else if (b === "inline" && !isCond && !parentFG) ownDisplay = "inline";
    if (b === "float-left" || b === "float-right" || b === "float-start" || b === "float-end") hasFloat = true;
    if (b === "relative" || b === "absolute" || b === "fixed" || b === "sticky") ownPosition = b;
    if (b === "overflow-hidden" || b === "overflow-clip") { ownClips = true; ownClipLine = line; }
  }

  if (ownDisplay === "inline" && (ownPosition === "absolute" || ownPosition === "fixed" || hasFloat)) ownDisplay = "block";
  if ((hasCondFG || hasRespFG) && !isFlexOrGrid(ownDisplay)) ownDisplay = "unknown";

  if (ownInk) {
    if (ownSurface === "unknown") staticUnknownContrastNodes.push({ src, inkToken: ownInkA < 100 ? `${ownInk}/${ownInkA}` : ownInk, textScale: ownTextScale, reason: surfUnknownReason });
    else {
      const sc = contract.visual.typeScale[ownTextScale];
      const req = ((sc?.isLargeText ?? false) || ((sc?.fontSizePx ?? 16) >= 18.66 && isBold)) ? contract.visual.contrast.largeTextMin : contract.visual.contrast.normalTextMin;
      for (const theme of contract.visual.themes) {
        const bg = contract.visual.surfaces[ownSurface]?.[theme], fg = contract.visual.inks[ownInk]?.[theme];
        if (!bg || !fg) continue;
        const ratio = getCachedContrast(cIdx, ownSurface, ownInk, ownInkA, theme, fg.rgba, bg.rgba);
        if (ratio < req) {
          const suf = ownInkA < 100 ? `/${ownInkA}` : "";
          diag("TREE_CONTRAST_FAIL", `Contrast ratio ${ratio}:1 for text-ink-${ownInk}${suf} on bg-surface-${ownSurface} (${theme}) is below ${req}:1`, {
            theme, context: { inheritedSurface: `surface.${ownSurface} (${bg.raw})`, surfaceSourceLine: ownSurfaceLine, ink: `ink.${ownInk}${suf} (${fg.raw})`, textScale: ownTextScale },
            measured: { ratio, required: req }, allowedReplacements: findBestInkReplacements(contract, ownSurface, ownInk, theme, req),
          });
        }
      }
    }
  }

  const ownFG = isFlexOrGrid(ownDisplay);
  for (const t of baseTokens) {
    const b = t.base;
    if (ownDisplay === "inline" && /^(w|h|min-w|max-w|my|mt|mb)-/.test(b)) diag("INVALID_CSS_INERT_PROP", `Utility "${b}" has no effect on inline element <${tagText}>`, { allowedReplacements: [{ token: "inline-block", reason: "enable box sizing" }] });
    if (!ownFG && ownDisplay !== "unknown" && /^(gap-|gap-x-|gap-y-|justify-|items-)/.test(b)) diag("INVALID_CSS_INERT_PROP", `Layout utility "${b}" requires flex or grid display`, { allowedReplacements: [{ token: "flex" }, { token: "grid" }] });
    const isLayer = b.startsWith("layer-") && cIdx.layers.has(b.slice(6));
    if (ownPosition === "static" && !hasDynamicClasses && !hasDynamicInlineStyle && (/^(top|right|bottom|left|inset)-/.test(b) || (!parentFG && parentCtx.display !== "unknown" && (/^z-(?:\d+|auto|\[.+\])$/.test(b) || isLayer)))) {
      diag("INVALID_CSS_INERT_PROP", `Position utility "${b}" has no effect on static element`, { allowedReplacements: [{ token: "relative" }] });
    }
    if (parentCtx.display !== "flex" && parentCtx.display !== "inline-flex" && parentCtx.display !== "unknown" && /^(flex-1|flex-auto|flex-initial|flex-none|grow|shrink)/.test(b)) diag("INVALID_PARENT_DEPENDENCY", `Flex child utility "${b}" requires a flex parent`);
    if (parentCtx.display !== "grid" && parentCtx.display !== "inline-grid" && parentCtx.display !== "unknown" && /^(col-span-|row-span-|col-start-|row-start-)/.test(b)) diag("INVALID_PARENT_DEPENDENCY", `Grid child utility "${b}" requires a grid parent`);
    if (/^z-(\d+|\[.+\])$/.test(b)) diag("RAW_ZINDEX_FORBIDDEN", `Raw z-index "${b}" is forbidden; use a contract layer token`, { allowedReplacements: contract.layers.order.map((l) => ({ token: `layer-${l}` })) });
  }

  let role: InteractionRole | null = null, slot = "root", adapter: DomAdapterKind = "native";
  const dataRole = getAttrString("data-role"), dataSlot = getAttrString("data-slot");
  if (roleCall && roleCall.role in contract.interactions) role = roleCall.role as InteractionRole;
  else if (dataRole && dataRole in contract.interactions) role = dataRole as InteractionRole;
  if (dataSlot) { slot = dataSlot; if (!role && parentCtx.interactionRole) role = parentCtx.interactionRole; }

  if (!role) {
    const dotIdx = tagText.indexOf("."), imp = importedSymbolToAdapter.get(dotIdx === -1 ? tagText : tagText.slice(0, dotIdx));
    if (imp) {
      adapter = imp.adapter; role = imp.role ?? null;
      const sub = dotIdx === -1 ? undefined : tagText.slice(dotIdx + 1).toLowerCase();
      if (sub && ADAPTER_SUB_SLOTS[sub]) slot = ADAPTER_SUB_SLOTS[sub]!;
    } else if (isKikuElHost && KIKU_EL_ROLES[lowerTag]) role = KIKU_EL_ROLES[lowerTag]!;
    else if (tagText === "button") {
      if (hasAttr("commandfor") && hasAttr("command")) {
        const cmd = getAttrString("command") ?? "";
        if (cmd === "show-modal") { role = "dialog"; slot = "trigger"; }
        else if (cmd.includes("popover")) { role = "popover"; slot = "trigger"; }
        else role = "button";
      } else if (hasAttr("popovertarget")) { role = "popover"; slot = "trigger"; }
      else role = "button";
    } else if (tagText === "input" || tagText === "select" || tagText === "textarea") role = "input";
    else if (tagText === "dialog") { role = "dialog"; slot = "panel"; }
    else if (hasAttr("popover")) { role = "popover"; slot = "panel"; }
  }

  if (role && !hasAttr("data-kiku-ignore")) {
    const spec = contract.interactions[role], slotSpec = spec.slots[slot];
    interactiveTargets.push({ id: `${role}:${slot}:${interactiveTargets.length + 1}`, src, role, slot, adapter, invariants: spec.invariants });
    if (slotSpec) {
      if (!(parentCtx.insideKikuElement && Boolean(dataSlot))) {
        for (const reqState of slotSpec.requiredStyleStates) {
          if (!hasStateCoverage(tokens, reqState)) diag("MISSING_INTERACTION_STATE", `Missing required "${reqState}" style on ${role}.${slot} (<${tagText}>)`, { context: { role, slot, missingState: reqState } });
        }
      }
      if (slotSpec.forbiddenAncestorOverflowHidden && parentCtx.clipsOverflow && ownPosition !== "fixed") {
        diag("STATIC_CLIP_RISK", `${role}.${slot} sits inside overflow-hidden ancestor (line ${parentCtx.overflowClipLine})`, { context: { ancestorClipLine: parentCtx.overflowClipLine } });
      }
    }
  }
  if (ownPosition === "sticky" && parentCtx.clipsOverflow) diag("STATIC_CLIP_RISK", `sticky element sits inside overflow-hidden ancestor (line ${parentCtx.overflowClipLine})`);

  return {
    surface: ownSurface, surfaceLine: ownSurfaceLine, surfaceNestingDepth: ownSurfaceDepth,
    surfaceUnknownReason: surfUnknownReason, display: ownDisplay,
    ...(ownChildDispHint?.size ? { childDisplayHint: ownChildDispHint } : {}),
    position: ownPosition, clipsOverflow: ownClips, overflowClipLine: ownClipLine,
    interactionRole: role ?? parentCtx.interactionRole,
    insideKikuElement: isKikuElHost || Boolean(parentCtx.insideKikuElement),
  };
}

function parseInlineCssStyleString(styleText: string | undefined): { display?: DisplayKind; position?: PositionKind } {
  if (!styleText) return {};
  const dm = styleText.match(/(?:^|;)\s*display\s*:\s*([a-z-]+)/i)?.[1]?.toLowerCase();
  const display: DisplayKind | undefined = dm === "flex" || dm === "inline-flex" || dm === "grid" || dm === "inline-grid" || dm === "block" || dm === "inline" ? dm : dm === "inline-block" ? "block" : undefined;
  const pm = styleText.match(/(?:^|;)\s*position\s*:\s*([a-z-]+)/i)?.[1]?.toLowerCase();
  const position: PositionKind | undefined = pm === "static" || pm === "relative" || pm === "absolute" || pm === "fixed" || pm === "sticky" ? pm : undefined;
  return { display, position };
}

const EMPTY_ADAPTERS = new Map<string, { adapter: DomAdapterKind; role?: InteractionRole; slot?: string }>();

function tryFastStaticCheckFile(
  sourceText: string, relFile: string, contract: CompiledContract, rootContext: ElementContext,
  diagnostics: StaticDiagnostic[], interactiveTargets: InteractiveTargetEntry[],
  staticUnknownContrastNodes: UnknownContrastEntry[], counters: StaticCheckCounters
): boolean {
  if (sourceText.includes("@base-ui/") || sourceText.includes("@radix-ui/") || sourceText.includes("@ark-ui/") || sourceText.includes("@zag-js/")) return false;
  const scanned = scanFastJsx(sourceText);
  if (!scanned) return false;

  const preParsed = new Map<FastJsxNode, { rawClasses: string[]; conditionalClasses?: ReadonlySet<string>; hasDynamicClasses: boolean; roleCall?: ElementInspectionInput["roleCall"]; inlineStyleDisplay?: DisplayKind; inlineStylePosition?: PositionKind; hasDynamicInlineStyle: boolean }>();
  const prepare = (nodes: readonly FastJsxNode[]): boolean => {
    for (const node of nodes) {
      let rawClasses: string[] = [], conditionalClasses: ReadonlySet<string> | undefined, hasDynamicClasses = false, roleCall: ElementInspectionInput["roleCall"] | undefined;
      const clsAttr = node.attrs.get("className") ?? node.attrs.get("class");
      if (clsAttr?.kind === "str") rawClasses = clsAttr.value.split(/\s+/).filter(Boolean);
      else if (clsAttr?.kind === "expr") {
        const ext = extractFastClassesFromExpr(clsAttr.value);
        if (!ext) return false;
        rawClasses = ext.classes; conditionalClasses = ext.conditionalClasses; hasDynamicClasses = ext.hasDynamicClasses; roleCall = ext.roleCall;
      }
      let inlineStyleDisplay: DisplayKind | undefined, inlineStylePosition: PositionKind | undefined, hasDynamicInlineStyle = false;
      const styleAttr = node.attrs.get("style");
      if (styleAttr?.kind === "str") { const ps = parseInlineCssStyleString(styleAttr.value); inlineStyleDisplay = ps.display; inlineStylePosition = ps.position; }
      else if (styleAttr?.kind === "expr") {
        const ps = parseFastInlineStyleExpr(styleAttr.value);
        if (!ps) return false;
        inlineStyleDisplay = ps.display; inlineStylePosition = ps.position; hasDynamicInlineStyle = ps.hasDynamic;
      }
      preParsed.set(node, { rawClasses, conditionalClasses, hasDynamicClasses, roleCall, inlineStyleDisplay, inlineStylePosition, hasDynamicInlineStyle });
      if (node.children.length > 0 && !prepare(node.children)) return false;
    }
    return true;
  };
  if (!prepare(scanned.roots)) return false;

  const visitFast = (node: FastJsxNode, parentCtx: ElementContext) => {
    const p = preParsed.get(node)!;
    const nextCtx = checkElement({
      tagText: node.tag, line: node.line, col: node.col, relFile, src: `${relFile}:${node.line}`,
      contract, parentCtx, isCustomComponent: /^[A-Z]/.test(node.tag), ...p,
      hasAttr: (name) => node.attrs.has(name),
      getAttrString: (name) => { const a = node.attrs.get(name); return a?.kind === "str" ? a.value : undefined; },
      importedSymbolToAdapter: EMPTY_ADAPTERS, diagnostics, interactiveTargets, staticUnknownContrastNodes, counters,
    });
    for (const child of node.children) visitFast(child, nextCtx);
  };
  for (const root of scanned.roots) visitFast(root, rootContext);
  return true;
}

export function runStaticCheck(options: StaticCheckOptions): StaticCheckResult {
  const start = performance.now(), { contract, files } = options, cwd = options.cwd ?? process.cwd();
  const diagnostics: StaticDiagnostic[] = [], interactiveTargets: InteractiveTargetEntry[] = [], staticUnknownContrastNodes: UnknownContrastEntry[] = [];
  const detectedAdapters = new Set<DomAdapterKind>(["native"]);
  const counters: StaticCheckCounters = { unsafeClassCount: 0, kikuIgnoreCount: 0, allowOverflowCount: 0 };
  const rootContext: ElementContext = {
    surface: contract.visual.surfaces["canvas"] ? "canvas" : "unknown",
    surfaceLine: null, surfaceNestingDepth: 0, display: "unknown", position: "static",
    clipsOverflow: false, overflowClipLine: null, interactionRole: null,
  };

  for (const filePath of files) {
    const inMem = options.inMemoryFiles?.get(filePath);
    if (inMem === undefined && !existsSync(filePath)) continue;
    const sourceText = inMem !== undefined ? inMem : readFileSync(filePath, "utf8");
    const relFile = relative(cwd, filePath) || filePath;

    if (isTemplateFile(filePath)) {
      const visitTpl = (node: TemplateElementNode, parentCtx: ElementContext) => {
        const rawStyle = node.attrs.get("style"), ps = parseInlineCssStyleString(typeof rawStyle === "string" ? rawStyle : undefined);
        const nextCtx = checkElement({
          tagText: node.tag, line: node.line, col: node.col, relFile, src: `${relFile}:${node.line}`,
          contract, parentCtx, isCustomComponent: /^[A-Z]/.test(node.tag) || node.tag.includes("-"),
          rawClasses: node.classes, inlineStyleDisplay: ps.display, inlineStylePosition: ps.position,
          hasAttr: (name) => node.attrs.has(name),
          getAttrString: (name) => { const v = node.attrs.get(name); return typeof v === "string" ? v : undefined; },
          importedSymbolToAdapter: EMPTY_ADAPTERS, diagnostics, interactiveTargets, staticUnknownContrastNodes, counters,
        });
        for (const child of node.children) visitTpl(child, nextCtx);
      };
      for (const root of parseTemplateFile(sourceText, filePath).roots) visitTpl(root, rootContext);
      continue;
    }

    if (tryFastStaticCheckFile(sourceText, relFile, contract, rootContext, diagnostics, interactiveTargets, staticUnknownContrastNodes, counters)) continue;

    const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, filePath.endsWith(".tsx") || filePath.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const { adapters, importedSymbolToAdapter } = detectImportAdapters(sf);
    for (const a of adapters) detectedAdapters.add(a);

    const visit = (node: ts.Node, parentCtx: ElementContext) => {
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const opening = ts.isJsxElement(node) ? node.openingElement : node, tagText = opening.tagName.getText(sf);
        const pos = sf.getLineAndCharacterOfPosition(opening.getStart(sf)), line = pos.line + 1, col = pos.character + 1;
        const attrs = new Map<string, ts.JsxAttribute>();
        for (const p of opening.attributes.properties) if (ts.isJsxAttribute(p) && ts.isIdentifier(p.name)) attrs.set(p.name.text, p);

        let rawClasses: string[] = [], conditionalClasses: ReadonlySet<string> | undefined, hasDynamicClasses = false, roleCall: ElementInspectionInput["roleCall"] | undefined;
        const ca = attrs.get("className") ?? attrs.get("class");
        if (ca?.initializer) {
          if (ts.isStringLiteral(ca.initializer)) rawClasses = ca.initializer.text.split(/\s+/).filter(Boolean);
          else if (ts.isJsxExpression(ca.initializer) && ca.initializer.expression) {
            const ext = extractClassStringsFromExpr(ca.initializer.expression);
            rawClasses = ext.classes; conditionalClasses = ext.conditionalClasses; hasDynamicClasses = ext.hasDynamicClasses; roleCall = ext.roleCall;
          }
        }
        let inlineStyleDisplay: DisplayKind | undefined, inlineStylePosition: PositionKind | undefined, hasDynamicInlineStyle = false;
        const sa = attrs.get("style");
        if (sa?.initializer) {
          if (ts.isStringLiteral(sa.initializer)) { const ps = parseInlineCssStyleString(sa.initializer.text); inlineStyleDisplay = ps.display; inlineStylePosition = ps.position; }
          else if (ts.isJsxExpression(sa.initializer) && sa.initializer.expression) {
            if (ts.isObjectLiteralExpression(sa.initializer.expression)) {
              for (const prop of sa.initializer.expression.properties) {
                if (ts.isSpreadAssignment(prop)) { hasDynamicInlineStyle = true; continue; }
                if (!ts.isPropertyAssignment(prop)) continue;
                const pn = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : null;
                const val = extractStringValues(prop.initializer)[0]?.toLowerCase();
                if (pn === "position" && (val === "static" || val === "relative" || val === "absolute" || val === "fixed" || val === "sticky")) inlineStylePosition = val;
                else if (pn === "display" && val) {
                  if (val === "flex" || val === "inline-flex" || val === "grid" || val === "inline-grid" || val === "block" || val === "inline") inlineStyleDisplay = val;
                  else if (val === "inline-block") inlineStyleDisplay = "block";
                }
              }
            } else hasDynamicInlineStyle = true;
          }
        }
        const nextCtx = checkElement({
          tagText, line, col, relFile, src: `${relFile}:${line}`, contract, parentCtx, isCustomComponent: /^[A-Z]/.test(tagText),
          rawClasses, conditionalClasses, hasDynamicClasses, hasDynamicInlineStyle, inlineStyleDisplay, inlineStylePosition, roleCall,
          hasAttr: (name) => attrs.has(name),
          getAttrString: (name) => { const init = attrs.get(name)?.initializer; return init && ts.isStringLiteral(init) ? init.text : undefined; },
          importedSymbolToAdapter, diagnostics, interactiveTargets, staticUnknownContrastNodes, counters,
        });
        if (ts.isJsxElement(node)) for (const child of node.children) visit(child, nextCtx);
        return;
      }
      ts.forEachChild(node, (child) => visit(child, parentCtx));
    };
    visit(sf, rootContext);
  }

  const currentBaseline: AntiHackBaseline = { widgetCount: interactiveTargets.length, ...counters };
  let prevBaseline: AntiHackBaseline | undefined;
  if (options.manifestPath && existsSync(options.manifestPath) && !options.acceptBaseline) {
    try { prevBaseline = (JSON.parse(readFileSync(options.manifestPath, "utf8")) as KikuManifest).antiHackBaseline; } catch { /* ignore */ }
  }
  if (prevBaseline && options.manifestPath) {
    const pushInc = (cur: number, prev: number, label: string) => {
      if (cur > prev) diagnostics.push({ code: "ANTI_HACK_REGRESSION", severity: "error", file: options.manifestPath!, line: 1, col: 1, message: `${label} count increased from ${prev} to ${cur}`, measured: { previous: prev, current: cur } });
    };
    pushInc(currentBaseline.unsafeClassCount, prevBaseline.unsafeClassCount, "unsafe-* class");
    pushInc(currentBaseline.kikuIgnoreCount, prevBaseline.kikuIgnoreCount, "data-kiku-ignore");
    pushInc(currentBaseline.allowOverflowCount, prevBaseline.allowOverflowCount, "data-allow-overflow");
    if (currentBaseline.widgetCount < prevBaseline.widgetCount) {
      diagnostics.push({ code: "ANTI_HACK_REGRESSION", severity: "error", file: options.manifestPath, line: 1, col: 1, message: `Interactive target count dropped from ${prevBaseline.widgetCount} to ${currentBaseline.widgetCount} without --accept-baseline`, measured: { previous: prevBaseline.widgetCount, current: currentBaseline.widgetCount } });
    }
  }

  const manifest: KikuManifest = { version: 1, contractHash: contract.contractHash, adapters: Array.from(detectedAdapters), interactiveTargets, staticUnknownContrastNodes, antiHackBaseline: currentBaseline };
  if (options.manifestPath) {
    mkdirSync(dirname(options.manifestPath), { recursive: true });
    writeFileSync(options.manifestPath, JSON.stringify({ ...manifest, antiHackBaseline: prevBaseline ?? currentBaseline }, null, 2));
  }
  return { passed: diagnostics.every((d) => d.severity !== "error"), durationMs: Number((performance.now() - start).toFixed(2)), filesScanned: files.length, diagnostics, manifest };
}
