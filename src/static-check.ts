import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import ts from "typescript";
import { contrastRatio, oklchDistance } from "./color.ts";
import { computeLspLineStarts, offsetToLspLineCol } from "./line-col.ts";
import { isTemplateFile, parseTemplateFile, type TemplateElementNode } from "./template-parser.ts";
import type {
  AntiHackBaseline,
  CanonicalState,
  CompiledContract,
  DomAdapterKind,
  InteractionRole,
  InteractiveTargetEntry,
  KikuManifest,
  ReplacementHint,
  StaticCheckResult,
  StaticDiagnostic,
  UnknownContrastEntry,
} from "./types.ts";

const INLINE_TAGS = new Set(["span", "a", "strong", "em", "code", "label", "small", "b", "i"]);

interface ElementContext {
  readonly surface: string | "unknown";
  readonly surfaceLine: number | null;
  readonly surfaceNestingDepth: number;
  readonly surfaceUnknownReason?: UnknownContrastEntry["reason"];
  readonly display: "block" | "inline" | "flex" | "grid" | "inline-flex" | "inline-grid" | "unknown";
  readonly childDisplayHint?: ReadonlyMap<string, ElementContext["display"]>;
  readonly position: "static" | "relative" | "absolute" | "fixed" | "sticky";
  readonly clipsOverflow: boolean;
  readonly overflowClipLine: number | null;
  readonly interactionRole: InteractionRole | null;
  readonly insideKikuElement?: boolean;
}

interface ParsedClassToken {
  readonly raw: string;
  readonly variants: readonly string[];
  readonly base: string;
  readonly stateKey: string;
}

// Match complete utility values. Component names can share the same prefix.
function isPositionOffset(base: string, contract: CompiledContract): boolean {
  const match = /^(?:top|right|bottom|left|inset(?:-(?:x|y|inline|block|s|e))?)-(.+)$/.exec(base);
  if (!match) return false;
  const value = match[1]!;
  return /^(?:auto|px|full|\d+(?:\.\d+|\/\d+)?|\[.+\]|\(--.+\))$/.test(value) ||
    Object.hasOwn(contract.visual.space, value);
}

function isFlexChildUtility(base: string): boolean {
  if (base === "grow" || base === "shrink") return true;
  const match = /^(flex|grow|shrink)-(.+)$/.exec(base);
  if (!match) return false;
  const value = match[2]!;
  return /^(?:\d+(?:\.\d+)?|\[.+\]|\(--.+\))$/.test(value) ||
    (match[1] === "flex" && /^(?:auto|initial|none|\d+\/\d+)$/.test(value));
}

function parseClassToken(raw: string): ParsedClassToken {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "[") depth++;
    else if (ch === "]" && depth > 0) depth--;
    else if (ch === ":" && depth === 0) {
      parts.push(raw.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(raw.slice(start));
  const base = parts[parts.length - 1] ?? raw;
  const variants = parts.slice(0, -1);
  return { raw, variants, base, stateKey: variants.join(":") };
}

function extractStringValues(expr: ts.Expression): string[] {
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return [expr.text];
  }
  if (ts.isConditionalExpression(expr)) {
    return [...extractStringValues(expr.whenTrue), ...extractStringValues(expr.whenFalse)];
  }
  return [];
}

const CLASS_HELPER_NAMES = new Set(["cn", "clsx", "cx", "twMerge", "classNames", "classnames"]);

function extractClassStringsFromExpr(
  expr: ts.Expression,
  inConditional = false
): {
  classes: string[];
  conditionalClasses: Set<string>;
  hasDynamicClasses: boolean;
  roleCall?: {
    role: string;
    variantsList: Record<string, string>[];
    extraClasses: string[];
  };
} {
  const classes: string[] = [];
  const conditionalClasses = new Set<string>();
  let hasDynamicClasses = false;

  const pushTokens = (raw: string, cond: boolean) => {
    for (const tok of raw.split(/\s+/).filter(Boolean)) {
      classes.push(tok);
      if (cond) conditionalClasses.add(tok);
    }
  };

  if (ts.isParenthesizedExpression(expr)) {
    return extractClassStringsFromExpr(expr.expression, inConditional);
  }

  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    pushTokens(expr.text, inConditional);
    return { classes, conditionalClasses, hasDynamicClasses };
  }

  // Template literal with interpolations: `flex items-center ${cond ? "opacity-100" : "opacity-30"}`
  if (ts.isTemplateExpression(expr)) {
    pushTokens(expr.head.text, inConditional);
    for (const span of expr.templateSpans) {
      const sub = extractClassStringsFromExpr(span.expression, true);
      classes.push(...sub.classes);
      for (const c of sub.conditionalClasses) conditionalClasses.add(c);
      if (sub.hasDynamicClasses) hasDynamicClasses = true;
      pushTokens(span.literal.text, inConditional);
    }
    return { classes, conditionalClasses, hasDynamicClasses };
  }

  // Logical expressions: cond && "class", a || "fallback", a ?? "fallback"
  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
      const right = extractClassStringsFromExpr(expr.right, true);
      classes.push(...right.classes);
      for (const c of right.conditionalClasses) conditionalClasses.add(c);
      if (right.hasDynamicClasses) hasDynamicClasses = true;
      return { classes, conditionalClasses, hasDynamicClasses };
    }
    if (
      op === ts.SyntaxKind.BarBarToken ||
      op === ts.SyntaxKind.QuestionQuestionToken
    ) {
      const left = extractClassStringsFromExpr(expr.left, true);
      const right = extractClassStringsFromExpr(expr.right, true);
      classes.push(...left.classes, ...right.classes);
      for (const c of left.conditionalClasses) conditionalClasses.add(c);
      for (const c of right.conditionalClasses) conditionalClasses.add(c);
      if (left.hasDynamicClasses || right.hasDynamicClasses) hasDynamicClasses = true;
      return { classes, conditionalClasses, hasDynamicClasses };
    }
  }

  // Object literal inside class helper or SolidJS classList: { "flex items-center": isRow, "p-4": true }
  if (ts.isObjectLiteralExpression(expr)) {
    for (const prop of expr.properties) {
      if (ts.isSpreadAssignment(prop)) {
        hasDynamicClasses = true;
        continue;
      }
      if (ts.isPropertyAssignment(prop)) {
        if (ts.isComputedPropertyName(prop.name)) {
          hasDynamicClasses = true;
          continue;
        }
        const isUncond = !inConditional && prop.initializer.kind === ts.SyntaxKind.TrueKeyword;
        if (ts.isStringLiteral(prop.name) || ts.isNoSubstitutionTemplateLiteral(prop.name)) {
          pushTokens(prop.name.text, !isUncond);
        } else if (ts.isIdentifier(prop.name)) {
          pushTokens(prop.name.text, !isUncond);
        }
      } else if (ts.isShorthandPropertyAssignment(prop)) {
        pushTokens(prop.name.text, true);
      }
    }
    return { classes, conditionalClasses, hasDynamicClasses };
  }

  // Literal array: ["a", "b"]
  if (ts.isArrayLiteralExpression(expr)) {
    for (const el of expr.elements) {
      if (ts.isExpression(el)) {
        const sub = extractClassStringsFromExpr(el, inConditional);
        classes.push(...sub.classes);
        for (const c of sub.conditionalClasses) conditionalClasses.add(c);
        if (sub.hasDynamicClasses) hasDynamicClasses = true;
      }
    }
    return { classes, conditionalClasses, hasDynamicClasses };
  }

  // Simple ternary: cond ? "a" : "b"
  if (ts.isConditionalExpression(expr)) {
    const t = extractClassStringsFromExpr(expr.whenTrue, true);
    const f = extractClassStringsFromExpr(expr.whenFalse, true);
    classes.push(...t.classes, ...f.classes);
    for (const c of t.conditionalClasses) conditionalClasses.add(c);
    for (const c of f.conditionalClasses) conditionalClasses.add(c);
    if (t.hasDynamicClasses || f.hasDynamicClasses) hasDynamicClasses = true;
    return { classes, conditionalClasses, hasDynamicClasses };
  }

  // Common class-merging helpers: cn("flex", buttonVariants(...), active && "bg-surface-card")
  if (
    ts.isCallExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    CLASS_HELPER_NAMES.has(expr.expression.text)
  ) {
    for (const arg of expr.arguments) {
      const sub = extractClassStringsFromExpr(arg, inConditional);
      classes.push(...sub.classes);
      for (const c of sub.conditionalClasses) conditionalClasses.add(c);
      if (sub.hasDynamicClasses) hasDynamicClasses = true;
    }
    return { classes, conditionalClasses, hasDynamicClasses };
  }

  // Stage 3 zero-runtime typed function: kiku("button", { variant: "primary", size: "md" }, "w-full")
  if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) && expr.expression.text === "kiku") {
    const roleArg = expr.arguments[0];
    const variantArg = expr.arguments[1];
    const extraArgs = expr.arguments.slice(2);
    if (roleArg && ts.isStringLiteral(roleArg)) {
      let variantsList: Record<string, string>[] = [{}];
      if (variantArg && ts.isObjectLiteralExpression(variantArg)) {
        for (const prop of variantArg.properties) {
          if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name)) {
            const possibleVals = extractStringValues(prop.initializer);
            if (possibleVals.length > 0) {
              const nextList: Record<string, string>[] = [];
              for (const existing of variantsList) {
                for (const val of possibleVals) {
                  if (nextList.length < 8) {
                    nextList.push({ ...existing, [prop.name.text]: val });
                  }
                }
              }
              variantsList = nextList;
            }
          }
        }
      }
      const extraClasses: string[] = [];
      for (const arg of extraArgs) {
        const sub = extractClassStringsFromExpr(arg, inConditional);
        extraClasses.push(...sub.classes);
        for (const c of sub.conditionalClasses) conditionalClasses.add(c);
        if (sub.hasDynamicClasses) hasDynamicClasses = true;
      }
      return {
        classes: extraClasses,
        conditionalClasses,
        hasDynamicClasses,
        roleCall: { role: roleArg.text, variantsList, extraClasses },
      };
    }
  }

  // Opaque runtime class source (e.g., buttonVariants(...), className prop, helper call)
  if (
    ts.isCallExpression(expr) ||
    ts.isIdentifier(expr) ||
    ts.isPropertyAccessExpression(expr) ||
    ts.isElementAccessExpression(expr)
  ) {
    hasDynamicClasses = true;
  }

  return { classes, conditionalClasses, hasDynamicClasses };
}

function parseStaticColorToken(
  raw: string,
  prefix: string
): { key: string; alpha: number } | null {
  if (!raw.startsWith(prefix)) return null;
  const rest = raw.slice(prefix.length);
  const slashIdx = rest.indexOf("/");
  if (slashIdx === -1) return { key: rest, alpha: 100 };
  const key = rest.slice(0, slashIdx);
  const rawAlpha = rest.slice(slashIdx + 1);
  if (!/^\d{1,3}$/.test(rawAlpha)) return { key: rest, alpha: 100 };
  const alpha = Number(rawAlpha);
  if (alpha < 0 || alpha > 100) return { key: rest, alpha: 100 };
  return { key, alpha };
}

function contractTextSize(contract: CompiledContract | undefined, base: string): string | undefined {
  if (!contract || !base.startsWith("text-")) return undefined;
  const name = base.slice(5).split("/", 1)[0]!;
  if (Object.hasOwn(contract.visual.typeScale, name) || contract.visual.unresolvedTextSizes?.includes(name)) {
    return name;
  }
  return undefined;
}

function resolvePropertyGroup(base: string, contract?: CompiledContract): string | null {
  if (/^p-/.test(base)) return "padding";
  if (/^px-/.test(base)) return "padding-x";
  if (/^py-/.test(base)) return "padding-y";
  if (/^m-/.test(base)) return "margin";
  if (
    /^bg-(?:gradient|linear|radial|conic)-/.test(base) ||
    base === "bg-none" ||
    /^bg-\[(?:image:|(?:url|linear-gradient|radial-gradient|conic-gradient)\()/i.test(base)
  ) {
    return "background-image";
  }
  if (/^bg-(auto|cover|contain)$/.test(base)) return "background-size";
  if (/^bg-(bottom|center|left|left-bottom|left-top|right|right-bottom|right-top|top)$/.test(base)) {
    return "background-position";
  }
  if (/^bg-(repeat|no-repeat|repeat-x|repeat-y|repeat-round|repeat-space)$/.test(base)) {
    return "background-repeat";
  }
  if (/^bg-clip-(border|padding|content|text)$/.test(base)) return "background-clip";
  if (/^bg-origin-(border|padding|content)$/.test(base)) return "background-origin";
  if (/^bg-(fixed|local|scroll)$/.test(base)) return "background-attachment";
  if (/^bg-blend-/.test(base)) return "background-blend-mode";
  if (/^bg-/.test(base)) return "background";
  if (/^text-(left|center|right|justify|start|end)$/.test(base)) return "text-align";
  if (/^text-(wrap|nowrap|balance|pretty)$/.test(base)) return "text-wrap";
  if (/^text-(ellipsis|clip)$/.test(base)) return "text-overflow";
  if (
    /^text-(?:fluid-)?(xs|sm|base|lg|xl|[2-9]xl)$/.test(base) ||
    /^text-\[(?:length:|clamp\(|calc\(|min\(|max\(|\d)/.test(base) ||
    contractTextSize(contract, base) !== undefined
  ) {
    return "font-size";
  }
  if (/^text-shadow-/.test(base)) return "text-shadow";
  if (/^text-/.test(base)) return "color";
  const roundedDir = base.match(/^rounded-(tl|tr|bl|br|ss|se|es|ee|t|b|l|r|s|e)(?:-|$)/);
  if (roundedDir) return `border-radius-${roundedDir[1]}`;
  if (/^rounded(-|$)/.test(base)) return "border-radius";
  if (/^(block|inline|inline-block|flex|inline-flex|grid|inline-grid|hidden)$/.test(base)) {
    return "display";
  }
  if (/^(static|relative|absolute|fixed|sticky)$/.test(base)) return "position";
  if (/^(z-|layer-)/.test(base)) return "z-index";
  return null;
}

function mapPropertyForLock(base: string): string | null {
  if (/^bg-/.test(base)) return "background";
  if (/^text-(ink-|surface-|border-|#|[a-z]+-\d)/.test(base)) return "color";
  if (/^rounded/.test(base)) return "border-radius";
  if (/^(z-|layer-)/.test(base)) return "layer";
  if (/^(duration-|ease-|transition|motion-)/.test(base)) return "motion";
  return null;
}

function detectImportAdapters(sf: ts.SourceFile): {
  adapters: Set<DomAdapterKind>;
  importedSymbolToAdapter: Map<string, { adapter: DomAdapterKind; role?: InteractionRole; slot?: string }>;
} {
  const adapters = new Set<DomAdapterKind>(["native"]);
  const importedSymbolToAdapter = new Map<
    string,
    { adapter: DomAdapterKind; role?: InteractionRole; slot?: string }
  >();

  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const mod = stmt.moduleSpecifier.text;
    let adapter: DomAdapterKind | null = null;
    if (mod.startsWith("@base-ui/")) adapter = "base-ui";
    else if (mod.startsWith("@radix-ui/")) adapter = "radix";
    else if (mod.startsWith("@ark-ui/") || mod.startsWith("@zag-js/")) adapter = "ark-zag";
    if (!adapter) continue;

    adapters.add(adapter);
    const clause = stmt.importClause;
    if (!clause) continue;
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const el of clause.namedBindings.elements) {
        const local = el.name.text;
        const lower = local.toLowerCase();
        let role: InteractionRole | undefined;
        if (lower.includes("dialog")) role = "dialog";
        else if (lower.includes("popover")) role = "popover";
        else if (lower.includes("menu") || lower.includes("dropdown")) role = "menu";
        else if (lower.includes("tabs")) role = "tabs";
        importedSymbolToAdapter.set(local, { adapter, role });
      }
    }
  }

  return { adapters, importedSymbolToAdapter };
}

function findBestInkReplacements(
  contract: CompiledContract,
  surfaceKey: string,
  currentInkKey: string,
  theme: string,
  requiredRatio: number
): ReplacementHint[] {
  const surfaceColor = contract.visual.surfaces[surfaceKey]?.[theme];
  const currentInkColor = contract.visual.inks[currentInkKey]?.[theme];
  if (!surfaceColor) return [];

  const candidates: ReplacementHint[] = [];
  for (const [inkKey, themeMap] of Object.entries(contract.visual.inks)) {
    const candidateColor = themeMap[theme];
    if (!candidateColor) continue;
    const ratio = contrastRatio(candidateColor.rgba, surfaceColor.rgba);
    if (ratio >= requiredRatio) {
      const delta = currentInkColor
        ? oklchDistance(currentInkColor.oklch, candidateColor.oklch)
        : 0;
      candidates.push({
        token: `text-ink-${inkKey}`,
        ratio,
        oklchDelta: delta,
      });
    }
  }

  return candidates
    .sort((a, b) => (a.oklchDelta ?? 0) - (b.oklchDelta ?? 0))
    .slice(0, 3);
}

function hasStateCoverage(
  tokens: readonly ParsedClassToken[],
  state: CanonicalState
): boolean {
  if (state === "default") return true;
  for (const t of tokens) {
    const v = t.variants;
    switch (state) {
      case "hover":
        if (v.includes("hover")) return true;
        break;
      case "focus-visible":
        if (v.includes("focus-visible") || v.includes("focus")) return true;
        break;
      case "disabled":
        if (v.includes("disabled") || v.includes("data-[disabled]") || v.includes("aria-disabled")) {
          return true;
        }
        break;
      case "invalid":
        if (
          v.includes("invalid") ||
          v.includes("aria-invalid") ||
          v.includes("data-[invalid]") ||
          v.includes("aria-[invalid=true]")
        ) {
          return true;
        }
        break;
      case "open":
        if (
          v.includes("open") ||
          v.includes("data-[open]") ||
          v.includes("data-[state=open]") ||
          v.includes("popover-open")
        ) {
          return true;
        }
        break;
      case "closing":
        if (
          v.includes("data-[ending-style]") ||
          v.includes("data-[state=closed]") ||
          v.includes("data-[closed]")
        ) {
          return true;
        }
        break;
      case "expanded":
        if (
          v.includes("aria-expanded") ||
          v.includes("data-[popup-open]") ||
          v.includes("data-[state=open]")
        ) {
          return true;
        }
        break;
      case "selected":
        if (
          v.includes("aria-selected") ||
          v.includes("data-[selected]") ||
          v.includes("data-[state=active]")
        ) {
          return true;
        }
        break;
      case "highlighted":
        if (v.includes("data-[highlighted]") || v.includes("focus-visible") || v.includes("focus")) {
          return true;
        }
        break;
      default:
        if (v.includes(state)) return true;
    }
  }
  return false;
}

export interface StaticCheckOptions {
  readonly contract: CompiledContract;
  readonly files: readonly string[];
  readonly cwd?: string;
  readonly manifestPath?: string;
  readonly acceptBaseline?: boolean;
  /** Defaults to full policy enforcement for direct library calls. */
  readonly enforcePolicy?: boolean;
  readonly inMemoryFiles?: ReadonlyMap<string, string>;
}

interface StaticCheckCounters {
  unsafeClassCount: number;
  kikuIgnoreCount: number;
  allowOverflowCount: number;
}

interface ElementInspectionInput {
  readonly enforcePolicy: boolean;
  readonly isCaseInsensitiveHtml?: boolean;
  readonly tagText: string;
  readonly line: number;
  readonly col: number;
  readonly relFile: string;
  readonly src: string;
  readonly contract: CompiledContract;
  readonly parentCtx: ElementContext;
  readonly isCustomComponent: boolean;
  readonly rawClasses: readonly string[];
  readonly conditionalClasses?: ReadonlySet<string>;
  readonly hasDynamicClasses?: boolean;
  readonly hasDynamicInlineStyle?: boolean;
  readonly inlineStyleDisplay?: ElementContext["display"];
  readonly inlineStylePosition?: ElementContext["position"];
  readonly roleCall?: {
    readonly role: string;
    readonly variantsList: Record<string, string>[];
    readonly extraClasses: string[];
  };
  readonly hasAttr: (name: string) => boolean;
  readonly getAttrString: (name: string) => string | undefined;
  readonly importedSymbolToAdapter: ReadonlyMap<
    string,
    { adapter: DomAdapterKind; role?: InteractionRole; slot?: string }
  >;
  readonly diagnostics: StaticDiagnostic[];
  readonly interactiveTargets: InteractiveTargetEntry[];
  readonly staticUnknownContrastNodes: UnknownContrastEntry[];
  readonly counters: StaticCheckCounters;
}

function checkElement(input: ElementInspectionInput): ElementContext {
  const {
    isCaseInsensitiveHtml = false,
    tagText,
    line,
    col,
    relFile,
    src,
    contract,
    parentCtx,
    isCustomComponent,
    rawClasses,
    conditionalClasses,
    hasDynamicClasses,
    hasDynamicInlineStyle,
    inlineStyleDisplay,
    inlineStylePosition,
    roleCall,
    hasAttr,
    getAttrString,
    importedSymbolToAdapter,
    diagnostics,
    interactiveTargets,
    staticUnknownContrastNodes,
    counters,
    enforcePolicy,
  } = input;

  if (hasAttr("data-kiku-ignore")) counters.kikuIgnoreCount++;
  if (hasAttr("data-allow-overflow")) counters.allowOverflowCount++;

  // Expand contract recipe classes when kiku(...) is called (including ternary variant branches)
  let effectiveClasses = [...rawClasses];
  const variantClassBranches: string[][] = [];
  if (roleCall) {
    const recipe = Object.hasOwn(contract.roles, roleCall.role)
      ? contract.roles[roleCall.role]
      : undefined;
    if (recipe) {
      const mergedVariantClasses = new Set<string>(recipe.base);
      for (const variantCombo of roleCall.variantsList) {
        const resolvedCombo: Record<string, string> = {
          ...(recipe.defaultVariants ?? {}),
          ...variantCombo,
        };
        const branchClasses = [...recipe.base];
        for (const [vk, vv] of Object.entries(resolvedCombo)) {
          const vAxis =
            recipe.variants && Object.hasOwn(recipe.variants, vk)
              ? recipe.variants[vk]
              : undefined;
          const vClasses = vAxis && Object.hasOwn(vAxis, vv) ? vAxis[vv] : undefined;
          if (vClasses) {
            for (const vc of vClasses) {
              mergedVariantClasses.add(vc);
              branchClasses.push(vc);
            }
          }
        }
        if (recipe.compoundVariants) {
          for (const cv of recipe.compoundVariants) {
            if (Object.entries(cv.when).every(([k, v]) => resolvedCombo[k] === v)) {
              for (const cc of cv.classes) {
                mergedVariantClasses.add(cc);
                branchClasses.push(cc);
              }
            }
          }
        }
        variantClassBranches.push(branchClasses);
      }
      // Contract Lock check on extraClasses
      for (const extra of roleCall.extraClasses) {
        const parsed = parseClassToken(extra);
        const prop = mapPropertyForLock(parsed.base);
        if (prop && recipe.ownedProperties.includes(prop)) {
          diagnostics.push({
            code: "ROLE_PROPERTY_OVERRIDE_FORBIDDEN",
            severity: "error",
            file: relFile,
            line,
            col,
            message: `kiku("${roleCall.role}") owns "${prop}" and forbids override "${extra}"`,
            context: { role: roleCall.role, property: prop, className: extra },
          });
        }
      }
      effectiveClasses = [...Array.from(mergedVariantClasses), ...roleCall.extraClasses];
    }
  }

  // Check per-branch variant contrast when multiple ternary branches exist
  if (roleCall && variantClassBranches.length > 1) {
    for (const branchClasses of variantClassBranches) {
      let bSurf: string | null = null;
      let bSurfAlpha = 100;
      let bInk: string | null = null;
      let bInkAlpha = 100;
      let bScale = "base";
      for (const cls of branchClasses) {
        const surfParsed = parseStaticColorToken(cls, "bg-surface-");
        if (surfParsed && contract.visual.surfaces[surfParsed.key]) {
          bSurf = surfParsed.key;
          bSurfAlpha = surfParsed.alpha;
          continue;
        }
        const size = contractTextSize(contract, cls);
        if (size !== undefined) {
          bScale = size;
          continue;
        }
        const inkParsed = parseStaticColorToken(cls, "text-ink-");
        if (inkParsed && contract.visual.inks[inkParsed.key]) {
          bInk = inkParsed.key;
          bInkAlpha = inkParsed.alpha;
          continue;
        }
      }
      if (bSurf && bSurfAlpha === 100 && bInk) {
        const req = contract.visual.typeScale[bScale]?.isLargeText
          ? contract.visual.contrast.largeTextMin
          : contract.visual.contrast.normalTextMin;
        for (const theme of contract.visual.themes) {
          const bg = contract.visual.surfaces[bSurf]?.[theme];
          const fg = contract.visual.inks[bInk]?.[theme];
          if (!bg || !fg) continue;
          const effFg = bInkAlpha < 100 ? { ...fg.rgba, a: fg.rgba.a * (bInkAlpha / 100) } : fg.rgba;
          const ratio = contrastRatio(effFg, bg.rgba);
          if (ratio < req) {
            const inkSuffix = bInkAlpha < 100 ? `/${bInkAlpha}` : "";
            diagnostics.push({
              code: "TREE_CONTRAST_FAIL",
              severity: "error",
              file: relFile,
              line,
              col,
              theme,
              message: `Variant branch contrast ${ratio}:1 for text-ink-${bInk}${inkSuffix} on bg-surface-${bSurf} (${theme}) is below ${req}:1`,
              measured: { ratio, required: req },
              allowedReplacements: findBestInkReplacements(contract, bSurf, bInk, theme, req),
            });
          }
        }
      }
    }
  }

  for (const cls of effectiveClasses) {
    if (cls.startsWith("unsafe-")) counters.unsafeClassCount++;
  }

  const tokens = effectiveClasses.map(parseClassToken);
  const baseTokens = tokens.filter((t) => t.variants.length === 0);

  const lowerTag = tagText.toLowerCase();
  const isKikuElHost =
    lowerTag === "kiku-dialog" ||
    lowerTag === "kiku-popover" ||
    lowerTag === "kiku-tabs" ||
    lowerTag === "kiku-menu" ||
    lowerTag === "kiku-accordion" ||
    lowerTag === "kiku-toast" ||
    lowerTag === "kiku-switch" ||
    lowerTag === "kiku-tooltip" ||
    lowerTag === "kiku-drawer" ||
    lowerTag === "kiku-select" ||
    lowerTag === "kiku-combobox" ||
    lowerTag === "kiku-alert-dialog";
  const effectiveCustomComponent = isCustomComponent && !isKikuElHost;

  // Determine element's own context
  const parentIsFlexOrGrid =
    parentCtx.display === "flex" ||
    parentCtx.display === "inline-flex" ||
    parentCtx.display === "grid" ||
    parentCtx.display === "inline-grid";
  const inheritedChildDisplay =
    parentCtx.childDisplayHint?.get(lowerTag) ?? parentCtx.childDisplayHint?.get("*");
  let ownSurface: string | "unknown" = effectiveCustomComponent ? "unknown" : parentCtx.surface;
  let ownSurfaceLine = effectiveCustomComponent ? null : parentCtx.surfaceLine;
  let ownSurfaceNestingDepth = effectiveCustomComponent ? 0 : parentCtx.surfaceNestingDepth;
  // Per CSS Display Level 3 (Flexbox §4 / Grid §6), direct children of flex/grid containers are automatically blockified.
  let ownDisplay: ElementContext["display"] =
    effectiveCustomComponent || hasDynamicClasses || hasDynamicInlineStyle
      ? "unknown"
      : inlineStyleDisplay
        ? inlineStyleDisplay
        : inheritedChildDisplay
          ? inheritedChildDisplay
          : INLINE_TAGS.has(tagText)
            ? parentIsFlexOrGrid
              ? "block"
              : parentCtx.display === "unknown"
                ? "unknown"
                : "inline"
            : "block";
  let ownPosition: ElementContext["position"] = inlineStylePosition ?? "static";
  let hasFloatBlockification = false;
  let hasConditionalFlexOrGrid = false;
  const ownChildDisplayHint = new Map<string, ElementContext["display"]>();
  if (parentCtx.insideKikuElement) {
    const preSlot = getAttrString("data-slot");
    if (
      (preSlot === "panel" &&
        (parentCtx.interactionRole === "dialog" ||
          parentCtx.interactionRole === "popover" ||
          parentCtx.interactionRole === "menu")) ||
      preSlot === "positioner" ||
      preSlot === "backdrop" ||
      preSlot === "viewport"
    ) {
      ownPosition = "fixed";
      if (preSlot === "panel" || preSlot === "positioner") {
        if (contract.visual.surfaces["canvas"]) ownSurface = "canvas";
      }
    } else if (preSlot === "item" && !parentCtx.interactionRole) {
      if (contract.visual.surfaces["card"]) ownSurface = "card";
    }
  }
  let ownClipsOverflow = parentCtx.clipsOverflow;
  let ownClipLine = parentCtx.overflowClipLine;
  let ownInk: string | null = null;
  let ownInkAlpha = 100;
  let ownTextScale: string = "base";
  let isBold = false;
  let surfaceUnknownReason: UnknownContrastEntry["reason"] = effectiveCustomComponent
    ? "cross-component-boundary"
    : (parentCtx.surfaceUnknownReason ?? "cross-component-boundary");

  // Track conflicting utilities within same stateKey (unconditional tokens only — ternary/&& branches are intentional overrides)
  const seenGroups = new Map<string, string>();
  for (const t of tokens) {
    // Capture parent arbitrary child-selector display rules like `[&>article]:flex` or `[&>*]:grid`
    for (const v of t.variants) {
      const childSel = v.match(/^\[&(?:>|_)([a-zA-Z0-9*_-]+)\]$/);
      if (childSel) {
        const targetTag = childSel[1]!.toLowerCase();
        if (
          t.base === "flex" ||
          t.base === "inline-flex" ||
          t.base === "grid" ||
          t.base === "inline-grid" ||
          t.base === "block"
        ) {
          ownChildDisplayHint.set(targetTag, t.base);
        }
      }
    }

    if (conditionalClasses?.has(t.raw)) continue;
    const group = resolvePropertyGroup(t.base, contract);
    if (group) {
      const key = `${t.stateKey}::${group}`;
      const prev = seenGroups.get(key);
      if (prev && prev !== t.raw) {
        diagnostics.push({
          code: "CONFLICTING_UTILITY",
          severity: "error",
          file: relFile,
          line,
          col,
          message: `Conflicting utilities for "${group}": "${prev}" and "${t.raw}"`,
          context: { group, first: prev, second: t.raw },
        });
      } else {
        seenGroups.set(key, t.raw);
      }
    }
  }

  for (const t of baseTokens) {
    const b = t.base;

    // Color role misuse checks
    if (b.startsWith("bg-ink-") || b.startsWith("bg-border-")) {
      diagnostics.push({
        code: "COLOR_ROLE_MISUSE",
        severity: "error",
        file: relFile,
        line,
        col,
        message: `Background cannot use non-surface token "${b}"`,
        allowedReplacements: Object.keys(contract.visual.surfaces)
          .slice(0, 3)
          .map((s) => ({ token: `bg-surface-${s}` })),
      });
    } else if (b.startsWith("text-surface-")) {
      diagnostics.push({
        code: "COLOR_ROLE_MISUSE",
        severity: "error",
        file: relFile,
        line,
        col,
        message: `Text cannot use surface token "${b}"`,
        allowedReplacements: Object.keys(contract.visual.inks)
          .slice(0, 3)
          .map((i) => ({ token: `text-ink-${i}` })),
      });
    } else if (/^(from|via|to)-(ink-|border-|\[#)/.test(b)) {
      const gradDir = b.split("-")[0] ?? "from";
      diagnostics.push({
        code: "COLOR_ROLE_MISUSE",
        severity: "error",
        file: relFile,
        line,
        col,
        message: `Gradient stop "${b}" must use a contract surface token (e.g., ${gradDir}-surface-*)`,
        allowedReplacements: Object.keys(contract.visual.surfaces)
          .slice(0, 3)
          .map((s) => ({ token: `${gradDir}-surface-${s}` })),
      });
    }

    if (b.startsWith("bg-surface-")) {
      const parsed = parseStaticColorToken(b, "bg-surface-");
      if (parsed && contract.visual.surfaces[parsed.key]) {
        const surf = parsed.key;
        ownSurfaceLine = line;
        if (parsed.alpha < 100) {
          ownSurface = "unknown";
          surfaceUnknownReason = "dynamic-surface";
        } else {
          ownSurface = surf;
          surfaceUnknownReason = "cross-component-boundary";
          if (surf !== "canvas") {
            ownSurfaceNestingDepth = parentCtx.surfaceNestingDepth + 1;
            if (
              contract.aesthetics.enabled &&
              ownSurfaceNestingDepth > contract.aesthetics.maxSurfaceNestingDepth
            ) {
              diagnostics.push({
                code: "DEEP_CARD_NESTING",
                severity: "warn",
                file: relFile,
                line,
                col,
                message: `Non-canvas surface nesting depth ${ownSurfaceNestingDepth} exceeds max ${contract.aesthetics.maxSurfaceNestingDepth}`,
                measured: {
                  depth: ownSurfaceNestingDepth,
                  maxAllowed: contract.aesthetics.maxSurfaceNestingDepth,
                },
              });
            }
          }
        }
      }
    } else if (b.startsWith("text-")) {
      const scale = contractTextSize(contract, b);
      if (scale !== undefined) {
        ownTextScale = scale;
      } else {
        const parsed = parseStaticColorToken(b, "text-ink-");
        if (parsed && contract.visual.inks[parsed.key]) {
          ownInk = parsed.key;
          ownInkAlpha = parsed.alpha;
        }
      }
    }

    if (b === "font-bold" || b === "font-semibold") isBold = true;

    const isCond = Boolean(conditionalClasses?.has(t.raw));
    if (b === "flex") {
      if (isCond) hasConditionalFlexOrGrid = true;
      else ownDisplay = "flex";
    } else if (b === "inline-flex") {
      if (isCond) hasConditionalFlexOrGrid = true;
      else ownDisplay = "inline-flex";
    } else if (b === "grid") {
      if (isCond) hasConditionalFlexOrGrid = true;
      else ownDisplay = "grid";
    } else if (b === "inline-grid") {
      if (isCond) hasConditionalFlexOrGrid = true;
      else ownDisplay = "inline-grid";
    } else if (b === "block" || b === "inline-block" || /^line-clamp-\d+$/.test(b)) {
      if (!isCond) ownDisplay = "block";
    } else if (b === "inline") {
      if (!isCond && !parentIsFlexOrGrid) ownDisplay = "inline";
    }

    if (b === "float-left" || b === "float-right" || b === "float-start" || b === "float-end") {
      hasFloatBlockification = true;
    }

    if (b === "relative" || b === "absolute" || b === "fixed" || b === "sticky") {
      ownPosition = b;
    }

    if (b === "overflow-hidden" || b === "overflow-clip") {
      ownClipsOverflow = true;
      ownClipLine = line;
    }
  }

  // Per CSS 2.1 §9.7, absolute/fixed positioning and floats automatically blockify inline elements.
  if (
    ownDisplay === "inline" &&
    (ownPosition === "absolute" || ownPosition === "fixed" || hasFloatBlockification)
  ) {
    ownDisplay = "block";
  }

  // Responsive flex/grid variants (e.g. `sm:flex`, `md:grid`) or conditional flex/grid mean display is dynamic for children
  const hasResponsiveFlexOrGrid = tokens.some(
    (t) =>
      t.variants.length > 0 &&
      (t.base === "flex" || t.base === "inline-flex" || t.base === "grid" || t.base === "inline-grid")
  );
  if (
    (hasConditionalFlexOrGrid || hasResponsiveFlexOrGrid) &&
    ownDisplay !== "flex" &&
    ownDisplay !== "inline-flex" &&
    ownDisplay !== "grid" &&
    ownDisplay !== "inline-grid"
  ) {
    ownDisplay = "unknown";
  }

  // 1. Contextual contrast check (same element + same-file direct parent)
  if (ownInk) {
    if (ownSurface === "unknown") {
      staticUnknownContrastNodes.push({
        src,
        inkToken: ownInkAlpha < 100 ? `${ownInk}/${ownInkAlpha}` : ownInk,
        textScale: ownTextScale,
        reason: surfaceUnknownReason,
      });
    } else {
      const scaleInfo = contract.visual.typeScale[ownTextScale];
      const isLarge =
        (scaleInfo?.isLargeText ?? false) ||
        ((scaleInfo?.fontSizePx ?? 16) >= 18.66 && isBold);
      const required = isLarge
        ? contract.visual.contrast.largeTextMin
        : contract.visual.contrast.normalTextMin;

      for (const theme of contract.visual.themes) {
        const bg = contract.visual.surfaces[ownSurface]?.[theme];
        const fg = contract.visual.inks[ownInk]?.[theme];
        if (!bg || !fg) continue;
        const effectiveFg =
          ownInkAlpha < 100 ? { ...fg.rgba, a: fg.rgba.a * (ownInkAlpha / 100) } : fg.rgba;
        const ratio = contrastRatio(effectiveFg, bg.rgba);
        if (ratio < required) {
          const inkSuffix = ownInkAlpha < 100 ? `/${ownInkAlpha}` : "";
          diagnostics.push({
            code: "TREE_CONTRAST_FAIL",
            severity: "error",
            file: relFile,
            line,
            col,
            theme,
            message: `Contrast ratio ${ratio}:1 for text-ink-${ownInk}${inkSuffix} on bg-surface-${ownSurface} (${theme}) is below ${required}:1`,
            context: {
              inheritedSurface: `surface.${ownSurface} (${bg.raw})`,
              surfaceSourceLine: ownSurfaceLine,
              ink: `ink.${ownInk}${inkSuffix} (${fg.raw})`,
              textScale: ownTextScale,
            },
            measured: { ratio, required },
            allowedReplacements: findBestInkReplacements(
              contract,
              ownSurface,
              ownInk,
              theme,
              required
            ),
          });
        }
      }
    }
  }

  // 2. Invalid CSS inert properties & direct-parent dependencies
  for (const t of baseTokens) {
    const b = t.base;

    if (ownDisplay === "inline" && /^(w|h|min-w|max-w|my|mt|mb)-/.test(b)) {
      diagnostics.push({
        code: "INVALID_CSS_INERT_PROP",
        severity: "error",
        file: relFile,
        line,
        col,
        message: `Utility "${b}" has no effect on inline element <${tagText}>`,
        allowedReplacements: [{ token: "inline-block", reason: "enable box sizing" }],
      });
    }

    if (
      ownDisplay !== "flex" &&
      ownDisplay !== "inline-flex" &&
      ownDisplay !== "grid" &&
      ownDisplay !== "inline-grid" &&
      ownDisplay !== "unknown" &&
      /^(gap-|gap-x-|gap-y-|justify-|items-)/.test(b)
    ) {
      diagnostics.push({
        code: "INVALID_CSS_INERT_PROP",
        severity: "error",
        file: relFile,
        line,
        col,
        message: `Layout utility "${b}" requires flex or grid display`,
        allowedReplacements: [{ token: "flex" }, { token: "grid" }],
      });
    }

    const isContractLayerToken =
      b.startsWith("layer-") &&
      (contract.layers.order as readonly string[]).includes(b.slice("layer-".length));
    if (
      ownPosition === "static" &&
      !hasDynamicClasses &&
      !hasDynamicInlineStyle &&
      (isPositionOffset(b, contract) ||
        (!parentIsFlexOrGrid &&
          parentCtx.display !== "unknown" &&
          (/^z-(?:\d+|auto|\[.+\])$/.test(b) || isContractLayerToken)))
    ) {
      diagnostics.push({
        code: "INVALID_CSS_INERT_PROP",
        severity: "error",
        file: relFile,
        line,
        col,
        message: `Position utility "${b}" has no effect on static element`,
        allowedReplacements: [{ token: "relative" }],
      });
    }

    if (
      parentCtx.display !== "flex" &&
      parentCtx.display !== "inline-flex" &&
      parentCtx.display !== "unknown" &&
      isFlexChildUtility(b)
    ) {
      diagnostics.push({
        code: "INVALID_PARENT_DEPENDENCY",
        severity: "error",
        file: relFile,
        line,
        col,
        message: `Flex child utility "${b}" requires a flex parent`,
      });
    }

    if (
      parentCtx.display !== "grid" &&
      parentCtx.display !== "inline-grid" &&
      parentCtx.display !== "unknown" &&
      /^(col-span-|row-span-|col-start-|row-start-)/.test(b)
    ) {
      diagnostics.push({
        code: "INVALID_PARENT_DEPENDENCY",
        severity: "error",
        file: relFile,
        line,
        col,
        message: `Grid child utility "${b}" requires a grid parent`,
      });
    }

    // Raw z-index forbidden
    if (enforcePolicy && /^z-(\d+|\[.+\])$/.test(b)) {
      diagnostics.push({
        code: "RAW_ZINDEX_FORBIDDEN",
        severity: "error",
        file: relFile,
        line,
        col,
        message: `Raw z-index "${b}" is forbidden; use a contract layer token`,
        allowedReplacements: contract.layers.order.map((l) => ({ token: `layer-${l}` })),
      });
    }
  }

  // 3. Implicit & explicit interaction role detection (Anti-Hack fixed roles)
  let role: InteractionRole | null = null;
  let slot = "root";
  let adapter: DomAdapterKind = "native";

  const dataRole = getAttrString("data-role");
  const dataSlot = getAttrString("data-slot");
  if (roleCall && Object.hasOwn(contract.interactions, roleCall.role)) {
    role = roleCall.role as InteractionRole;
  } else if (dataRole && Object.hasOwn(contract.interactions, dataRole)) {
    role = dataRole as InteractionRole;
  }
  if (dataSlot) {
    slot = dataSlot;
    if (!role && parentCtx.interactionRole) {
      role = parentCtx.interactionRole;
    }
  }

  const isNativeHtmlDialog = isCaseInsensitiveHtml ? lowerTag === "dialog" : tagText === "dialog";
  // Native HTML implicit role detection (cannot be bypassed by deleting data-role)
  if (!role) {
    const rootTag = tagText.split(".")[0]!;
    const imp = importedSymbolToAdapter.get(rootTag);
    if (imp) {
      adapter = imp.adapter;
      role = imp.role ?? null;
      const sub = tagText.split(".")[1]?.toLowerCase();
      if (sub === "trigger") slot = "trigger";
      else if (sub === "popup" || sub === "content") slot = "panel";
      else if (sub === "backdrop") slot = "backdrop";
      else if (sub === "close") slot = "close";
      else if (sub === "title") slot = "title";
      else if (sub === "item") slot = "item";
      else if (sub === "tab") slot = "tab";
      else if (sub === "list") slot = "list";
    } else if (lowerTag === "kiku-dialog" || lowerTag === "kiku-drawer" || lowerTag === "kiku-alert-dialog") {
      role = "dialog";
      slot = "root";
    } else if (lowerTag === "kiku-popover") {
      role = "popover";
      slot = "root";
    } else if (lowerTag === "kiku-tabs") {
      role = "tabs";
      slot = "root";
    } else if (lowerTag === "kiku-menu" || lowerTag === "kiku-select" || lowerTag === "kiku-combobox") {
      role = "menu";
      slot = "root";
    } else if (tagText === "button") {
      if (hasAttr("commandfor") && hasAttr("command")) {
        const cmd = getAttrString("command") ?? "";
        if (cmd === "show-modal") {
          role = "dialog";
          slot = "trigger";
        } else if (cmd.includes("popover")) {
          role = "popover";
          slot = "trigger";
        } else {
          role = "button";
          slot = "root";
        }
      } else if (hasAttr("popovertarget")) {
        role = "popover";
        slot = "trigger";
      } else {
        role = "button";
        slot = "root";
      }
    } else if (tagText === "input" || tagText === "select" || tagText === "textarea") {
      role = "input";
      slot = "root";
    } else if (isNativeHtmlDialog) {
      role = "dialog";
      slot = "panel";
    } else if (hasAttr("popover")) {
      role = "popover";
      slot = "panel";
    }
  }

  if (role && !hasAttr("data-kiku-ignore")) {
    const spec = contract.interactions[role];
    interactiveTargets.push({
      id: `${role}:${slot}:${src}:${col}`,
      src,
      role,
      slot,
      adapter,
      invariants: spec.invariants,
    });

    const slotSpec = Object.hasOwn(spec.slots, slot) ? spec.slots[slot] : undefined;
    if (slotSpec) {
      if (enforcePolicy && !(parentCtx.insideKikuElement && Boolean(dataSlot))) {
        for (const reqState of slotSpec.requiredStyleStates) {
          // Native HTML <dialog> closes immediately without an animated closing attribute.
          if (reqState === "closing" && adapter === "native" && isNativeHtmlDialog) {
            continue;
          }
          if (!hasStateCoverage(tokens, reqState)) {
            diagnostics.push({
              code: "MISSING_INTERACTION_STATE",
              severity: "error",
              file: relFile,
              line,
              col,
              message: `Missing required "${reqState}" style on ${role}.${slot} (<${tagText}>)`,
              context: { role, slot, missingState: reqState },
            });
          }
        }
      }

      if (
        slotSpec.forbiddenAncestorOverflowHidden &&
        parentCtx.clipsOverflow &&
        ownPosition !== "fixed"
      ) {
        diagnostics.push({
          code: "STATIC_CLIP_RISK",
          severity: "error",
          file: relFile,
          line,
          col,
          message: `${role}.${slot} sits inside overflow-hidden ancestor (line ${parentCtx.overflowClipLine})`,
          context: { ancestorClipLine: parentCtx.overflowClipLine },
        });
      }
    }
  }

  if (ownPosition === "sticky" && parentCtx.clipsOverflow) {
    diagnostics.push({
      code: "STATIC_CLIP_RISK",
      severity: "error",
      file: relFile,
      line,
      col,
      message: `sticky element sits inside overflow-hidden ancestor (line ${parentCtx.overflowClipLine})`,
    });
  }

  return {
    surface: ownSurface,
    surfaceLine: ownSurfaceLine,
    surfaceNestingDepth: ownSurfaceNestingDepth,
    surfaceUnknownReason,
    display: ownDisplay,
    ...(ownChildDisplayHint.size > 0 ? { childDisplayHint: ownChildDisplayHint } : {}),
    position: ownPosition,
    clipsOverflow: ownClipsOverflow,
    overflowClipLine: ownClipLine,
    interactionRole: role ?? parentCtx.interactionRole,
    insideKikuElement: isKikuElHost || Boolean(parentCtx.insideKikuElement),
  };
}

function emptyScan() {
  const diagnostics: StaticDiagnostic[] = [];
  const interactiveTargets: InteractiveTargetEntry[] = [];
  const staticUnknownContrastNodes: UnknownContrastEntry[] = [];
  const detectedAdapters = new Set<DomAdapterKind>(["native"]);

  const counters: StaticCheckCounters = {
    unsafeClassCount: 0,
    kikuIgnoreCount: 0,
    allowOverflowCount: 0,
  };

  return { diagnostics, interactiveTargets, staticUnknownContrastNodes, detectedAdapters, counters };
}

type Scan = ReturnType<typeof emptyScan>;
type FileCache = Map<string, { text: string; scan: Scan }>;

function mergeScan(total: Scan, file: Scan) {
  for (const d of file.diagnostics) total.diagnostics.push(d);
  for (const t of file.interactiveTargets) total.interactiveTargets.push(t);
  for (const n of file.staticUnknownContrastNodes) total.staticUnknownContrastNodes.push(n);
  for (const adapter of file.detectedAdapters) total.detectedAdapters.add(adapter);
  total.counters.unsafeClassCount += file.counters.unsafeClassCount;
  total.counters.kikuIgnoreCount += file.counters.kikuIgnoreCount;
  total.counters.allowOverflowCount += file.counters.allowOverflowCount;
}

/** Reuse one checker per project. Pass the complete ordered file list on every call. */
export function createStaticCheckSession(): (options: StaticCheckOptions) => StaticCheckResult {
  let cache: FileCache = new Map();
  let contract: CompiledContract | undefined;
  let cwd: string | undefined;
  let policy: boolean | undefined;
  return (options) => {
    const root = options.cwd ?? process.cwd();
    const enforce = options.enforcePolicy ?? true;
    const previous = contract === options.contract && root === cwd && policy === enforce ? cache : new Map();
    const next: FileCache = new Map();
    const result = checkProject(options, { previous, next });
    cache = next;
    contract = options.contract;
    cwd = root;
    policy = enforce;
    return result;
  };
}

export function runStaticCheck(options: StaticCheckOptions): StaticCheckResult {
  return checkProject(options);
}

function checkProject(options: StaticCheckOptions, cache?: { previous: FileCache; next: FileCache }): StaticCheckResult {
  const start = performance.now();
  const { contract, files, cwd = process.cwd() } = options;
  const total = emptyScan();
  for (const filePath of files) {
    const inMem = options.inMemoryFiles?.get(filePath);
    if (inMem === undefined && !existsSync(filePath)) continue;
    const sourceText = inMem !== undefined ? inMem : readFileSync(filePath, "utf8");
    const hit = cache?.previous.get(filePath);
    if (cache && hit && hit.text === sourceText) {
      mergeScan(total, hit.scan);
      cache.next.set(filePath, hit);
      continue;
    }
    const scan = cache ? emptyScan() : total;
    if (cache) cache.next.set(filePath, { text: sourceText, scan });
    const { diagnostics, interactiveTargets, staticUnknownContrastNodes, detectedAdapters, counters } = scan;
    const relFile = (relative(cwd, filePath) || filePath).replaceAll("\\", "/");

    const rootContext: ElementContext = {
      surface: contract.visual.surfaces["canvas"] ? "canvas" : "unknown",
      surfaceLine: null,
      surfaceNestingDepth: 0,
      display: "unknown",
      position: "static",
      clipsOverflow: false,
      overflowClipLine: null,
      interactionRole: null,
    };

    const parseInlineCssStyleString = (
      styleText: string | undefined
    ): { display?: ElementContext["display"]; position?: ElementContext["position"] } => {
      if (!styleText) return {};
      let display: ElementContext["display"] | undefined;
      let position: ElementContext["position"] | undefined;
      const dMatch = styleText.match(/(?:^|;)\s*display\s*:\s*([a-z-]+)/i);
      if (dMatch) {
        const v = dMatch[1]!.toLowerCase();
        if (v === "flex" || v === "inline-flex" || v === "grid" || v === "inline-grid" || v === "block" || v === "inline") {
          display = v;
        } else if (v === "inline-block") {
          display = "block";
        }
      }
      const pMatch = styleText.match(/(?:^|;)\s*position\s*:\s*([a-z-]+)/i);
      if (pMatch) {
        const v = pMatch[1]!.toLowerCase();
        if (v === "static" || v === "relative" || v === "absolute" || v === "fixed" || v === "sticky") {
          position = v;
        }
      }
      return { display, position };
    };

    if (isTemplateFile(filePath)) {
      const parsed = parseTemplateFile(sourceText, filePath);
      const isCaseInsensitiveHtml = /\.(html|htm)$/i.test(filePath);
      const emptyAdapters = new Map<
        string,
        { adapter: DomAdapterKind; role?: InteractionRole; slot?: string }
      >();
      const visitTemplateNode = (node: TemplateElementNode, parentCtx: ElementContext) => {
        const rawStyle = node.attrs.get("style");
        const parsedStyle = parseInlineCssStyleString(
          typeof rawStyle === "string" ? rawStyle : undefined
        );
        const nextCtx = checkElement({
          isCaseInsensitiveHtml,
          tagText: node.tag,
          line: node.line,
          col: node.col,
          relFile,
          src: `${relFile}:${node.line}`,
          contract,
          parentCtx,
          isCustomComponent: /^[A-Z]/.test(node.tag) || node.tag.includes("-"),
          rawClasses: node.classes,
          inlineStyleDisplay: parsedStyle.display,
          inlineStylePosition: parsedStyle.position,
          hasAttr: (name) => node.attrs.has(name),
          getAttrString: (name) => {
            const v = node.attrs.get(name);
            return typeof v === "string" ? v : undefined;
          },
          importedSymbolToAdapter: emptyAdapters,
          diagnostics,
          interactiveTargets,
          staticUnknownContrastNodes,
          counters,
          enforcePolicy: options.enforcePolicy ?? true,
        });
        for (const child of node.children) {
          visitTemplateNode(child, nextCtx);
        }
      };
      for (const root of parsed.roots) {
        visitTemplateNode(root, rootContext);
      }
      if (cache) mergeScan(total, scan);
      continue;
    }

    const sf = ts.createSourceFile(
      filePath,
      sourceText,
      ts.ScriptTarget.Latest,
      true,
      filePath.endsWith(".tsx") || filePath.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );
    const lineStarts = computeLspLineStarts(sourceText);

    const { adapters, importedSymbolToAdapter } = detectImportAdapters(sf);
    for (const a of adapters) detectedAdapters.add(a);

    const visit = (node: ts.Node, parentCtx: ElementContext) => {
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const opening = ts.isJsxElement(node) ? node.openingElement : node;
        const tagText = opening.tagName.getText(sf);
        const { line, col } = offsetToLspLineCol(lineStarts, opening.getStart(sf));
        const src = `${relFile}:${line}`;

        const attrs = new Map<string, ts.JsxAttribute>();
        for (const prop of opening.attributes.properties) {
          if (ts.isJsxAttribute(prop) && ts.isIdentifier(prop.name)) {
            attrs.set(prop.name.text, prop);
          }
        }

        const isCustomComponent = /^[A-Z]/.test(tagText);
        let rawClasses: string[] = [];
        let conditionalClasses: ReadonlySet<string> | undefined;
        let hasDynamicClasses = false;
        let roleCall:
          | { role: string; variantsList: Record<string, string>[]; extraClasses: string[] }
          | undefined;

        const classAttr = attrs.get("className") ?? attrs.get("class");
        if (classAttr?.initializer) {
          if (ts.isStringLiteral(classAttr.initializer)) {
            rawClasses = classAttr.initializer.text.split(/\s+/).filter(Boolean);
          } else if (
            ts.isJsxExpression(classAttr.initializer) &&
            classAttr.initializer.expression
          ) {
            const extracted = extractClassStringsFromExpr(classAttr.initializer.expression);
            rawClasses = extracted.classes;
            conditionalClasses = extracted.conditionalClasses;
            hasDynamicClasses = extracted.hasDynamicClasses;
            roleCall = extracted.roleCall;
          }
        }

        const classListAttr = attrs.get("classList");
        if (
          classListAttr?.initializer &&
          ts.isJsxExpression(classListAttr.initializer) &&
          classListAttr.initializer.expression
        ) {
          const extracted = extractClassStringsFromExpr(classListAttr.initializer.expression);
          rawClasses = [...rawClasses, ...extracted.classes];
          if (extracted.conditionalClasses.size > 0) {
            const merged = new Set<string>(conditionalClasses ?? []);
            for (const c of extracted.conditionalClasses) merged.add(c);
            conditionalClasses = merged;
          }
          if (extracted.hasDynamicClasses) hasDynamicClasses = true;
        }

        let inlineStyleDisplay: ElementContext["display"] | undefined;
        let inlineStylePosition: ElementContext["position"] | undefined;
        let hasDynamicInlineStyle = false;
        const styleAttr = attrs.get("style");
        if (styleAttr?.initializer) {
          if (ts.isStringLiteral(styleAttr.initializer)) {
            const parsedStyle = parseInlineCssStyleString(styleAttr.initializer.text);
            inlineStyleDisplay = parsedStyle.display;
            inlineStylePosition = parsedStyle.position;
          } else if (
            ts.isJsxExpression(styleAttr.initializer) &&
            styleAttr.initializer.expression
          ) {
            if (ts.isObjectLiteralExpression(styleAttr.initializer.expression)) {
              for (const prop of styleAttr.initializer.expression.properties) {
                if (ts.isSpreadAssignment(prop)) {
                  hasDynamicInlineStyle = true;
                  continue;
                }
                if (!ts.isPropertyAssignment(prop)) continue;
                const propName = ts.isIdentifier(prop.name)
                  ? prop.name.text
                  : ts.isStringLiteral(prop.name)
                    ? prop.name.text
                    : null;
                const vals = extractStringValues(prop.initializer);
                const val = vals[0]?.toLowerCase();
                if (propName === "position" && val) {
                  if (
                    val === "static" ||
                    val === "relative" ||
                    val === "absolute" ||
                    val === "fixed" ||
                    val === "sticky"
                  ) {
                    inlineStylePosition = val;
                  }
                } else if (propName === "display" && val) {
                  if (
                    val === "flex" ||
                    val === "inline-flex" ||
                    val === "grid" ||
                    val === "inline-grid" ||
                    val === "block" ||
                    val === "inline"
                  ) {
                    inlineStyleDisplay = val;
                  } else if (val === "inline-block") {
                    inlineStyleDisplay = "block";
                  }
                }
              }
            } else {
              hasDynamicInlineStyle = true;
            }
          }
        }

        const nextCtx = checkElement({
          tagText,
          line,
          col,
          relFile,
          src,
          contract,
          parentCtx,
          isCustomComponent,
          rawClasses,
          conditionalClasses,
          hasDynamicClasses,
          hasDynamicInlineStyle,
          inlineStyleDisplay,
          inlineStylePosition,
          roleCall,
          hasAttr: (name) => attrs.has(name),
          getAttrString: (name) => {
            const init = attrs.get(name)?.initializer;
            return init && ts.isStringLiteral(init) ? init.text : undefined;
          },
          importedSymbolToAdapter,
          diagnostics,
          interactiveTargets,
          staticUnknownContrastNodes,
          counters,
          enforcePolicy: options.enforcePolicy ?? true,
        });

        // Also inspect JSX elements passed inside attributes (e.g. icon={<b ... />} or render props).
        for (const prop of opening.attributes.properties) {
          visit(prop, parentCtx);
        }

        if (ts.isJsxElement(node)) {
          for (const child of node.children) {
            visit(child, nextCtx);
          }
        }
        return;
      }

      ts.forEachChild(node, (child) => visit(child, parentCtx));
    };

    visit(sf, rootContext);
    if (cache) mergeScan(total, scan);
  }

  // Consumers may mutate reports. Keep cached diagnostics and nested manifest entries private.
  const { diagnostics, interactiveTargets, staticUnknownContrastNodes, detectedAdapters, counters } =
    cache ? structuredClone(total) : total;
  const currentBaseline: AntiHackBaseline = {
    widgetCount: interactiveTargets.length,
    unsafeClassCount: counters.unsafeClassCount,
    kikuIgnoreCount: counters.kikuIgnoreCount,
    allowOverflowCount: counters.allowOverflowCount,
  };

  // Anti-hack regression check against prior manifest
  if (options.manifestPath && existsSync(options.manifestPath) && !options.acceptBaseline) {
    try {
      const prev = JSON.parse(readFileSync(options.manifestPath, "utf8")) as KikuManifest;
      const pb = prev.antiHackBaseline;
      if (pb) {
        if (currentBaseline.unsafeClassCount > pb.unsafeClassCount) {
          diagnostics.push({
            code: "ANTI_HACK_REGRESSION",
            severity: "error",
            file: options.manifestPath,
            line: 1,
            col: 1,
            message: `unsafe-* class count increased from ${pb.unsafeClassCount} to ${currentBaseline.unsafeClassCount}`,
            measured: { previous: pb.unsafeClassCount, current: currentBaseline.unsafeClassCount },
          });
        }
        if (currentBaseline.kikuIgnoreCount > pb.kikuIgnoreCount) {
          diagnostics.push({
            code: "ANTI_HACK_REGRESSION",
            severity: "error",
            file: options.manifestPath,
            line: 1,
            col: 1,
            message: `data-kiku-ignore count increased from ${pb.kikuIgnoreCount} to ${currentBaseline.kikuIgnoreCount}`,
            measured: { previous: pb.kikuIgnoreCount, current: currentBaseline.kikuIgnoreCount },
          });
        }
        if (currentBaseline.allowOverflowCount > pb.allowOverflowCount) {
          diagnostics.push({
            code: "ANTI_HACK_REGRESSION",
            severity: "error",
            file: options.manifestPath,
            line: 1,
            col: 1,
            message: `data-allow-overflow count increased from ${pb.allowOverflowCount} to ${currentBaseline.allowOverflowCount}`,
            measured: {
              previous: pb.allowOverflowCount,
              current: currentBaseline.allowOverflowCount,
            },
          });
        }
        if (currentBaseline.widgetCount < pb.widgetCount) {
          diagnostics.push({
            code: "ANTI_HACK_REGRESSION",
            severity: "error",
            file: options.manifestPath,
            line: 1,
            col: 1,
            message: `Interactive target count dropped from ${pb.widgetCount} to ${currentBaseline.widgetCount} without --accept-baseline`,
            measured: { previous: pb.widgetCount, current: currentBaseline.widgetCount },
          });
        }
      }
    } catch {
      // Ignore corrupt prior manifest
    }
  }

  const manifest: KikuManifest = {
    version: 1,
    contractHash: contract.contractHash,
    adapters: Array.from(detectedAdapters),
    interactiveTargets,
    staticUnknownContrastNodes,
    antiHackBaseline: currentBaseline,
  };

  if (options.manifestPath) {
    mkdirSync(dirname(options.manifestPath), { recursive: true });
    // Preserve previous antiHackBaseline unless acceptBaseline or first write so subsequent runs still catch regressions
    let baselineToStore = currentBaseline;
    if (existsSync(options.manifestPath) && !options.acceptBaseline) {
      try {
        const prev = JSON.parse(readFileSync(options.manifestPath, "utf8")) as KikuManifest;
        if (prev.antiHackBaseline) baselineToStore = prev.antiHackBaseline;
      } catch {
        // use currentBaseline
      }
    }
    const storedManifest: KikuManifest = {
      ...manifest,
      antiHackBaseline: baselineToStore,
    };
    writeFileSync(options.manifestPath, JSON.stringify(storedManifest, null, 2));
  }

  const errorCount = diagnostics.filter((d) => d.severity === "error").length;

  return {
    passed: errorCount === 0,
    durationMs: Number((performance.now() - start).toFixed(2)),
    filesScanned: files.length,
    diagnostics,
    manifest,
  };
}
