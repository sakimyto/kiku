import { relative } from "node:path";
import ts from "typescript";
import type {
  CompileBackend,
  CompiledContract,
  EmitCssResult,
  TransformResult,
} from "./types.ts";

export const LAYER_ORDER = [
  "kiku.reset",
  "kiku.tokens",
  "kiku.role.base",
  "kiku.role.variant",
  "kiku.layout",
  "kiku.state",
  "kiku.unsafe",
] as const;

const RESPONSIVE_PREFIXES: Readonly<Record<string, number>> = {
  sm: 640,
  md: 768,
  lg: 1024,
  xl: 1280,
};

const STATE_PSEUDO_MAP: Readonly<Record<string, string>> = {
  hover: ":hover",
  active: ":active",
  "focus-visible": ":focus-visible",
  focus: ":focus",
  disabled: ':disabled, &[aria-disabled="true"], &[data-disabled]',
  invalid: ':invalid, &[aria-invalid="true"], &[data-invalid]',
  open: '&[open], &:popover-open, &[data-open], &[data-state="open"]',
  "aria-expanded": '&[aria-expanded="true"], &[data-popup-open]',
  "aria-selected": '&[aria-selected="true"], &[data-selected], &[data-state="active"]',
};

function escapeCssIdent(cls: string): string {
  return cls.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
}

function resolveSpaceDecl(contract: CompiledContract, val: string): string | null {
  if (val === "auto") return "auto";
  if (val === "full") return "100%";
  if (val === "px") return "1px";
  if (val in contract.visual.space) {
    return `${contract.visual.space[val]}px`;
  }
  const num = Number(val);
  if (Number.isFinite(num)) return `${num * 4}px`;
  return null;
}

function utilityToDecls(base: string, contract: CompiledContract): string[] {
  if (base.startsWith("bg-surface-")) {
    const key = base.slice("bg-surface-".length);
    if (contract.visual.surfaces[key]) {
      return [`background-color: var(--kiku-surface-${key});`];
    }
  }
  if (base.startsWith("text-ink-")) {
    const key = base.slice("text-ink-".length);
    if (contract.visual.inks[key]) {
      return [`color: var(--kiku-ink-${key});`];
    }
  }
  if (base.startsWith("border-border-")) {
    const key = base.slice("border-border-".length);
    if (contract.visual.borders[key]) {
      return [`border-color: var(--kiku-border-${key});`];
    }
  }
  if (base === "border") return ["border-width: 1px;", "border-style: solid;"];
  if (base.startsWith("rounded-")) {
    const key = base.slice("rounded-".length);
    const val = contract.visual.radius[key];
    if (val !== undefined) return [`border-radius: var(--kiku-radius-${key}, ${val}px);`];
  }
  if (base === "rounded") {
    const val = contract.visual.radius["md"] ?? 8;
    return [`border-radius: var(--kiku-radius-md, ${val}px);`];
  }
  if (base.startsWith("layer-")) {
    const key = base.slice("layer-".length);
    if (contract.layers.order.includes(key as never)) {
      return [`z-index: var(--kiku-layer-${key});`];
    }
  }
  if (base.startsWith("motion-")) {
    const key = base.slice("motion-".length);
    const m = contract.motion.tokens[key];
    if (m) {
      return [
        `transition-property: ${m.properties.join(", ")};`,
        `transition-duration: var(--kiku-motion-${key}-duration);`,
        `transition-timing-function: var(--kiku-motion-${key}-easing);`,
      ];
    }
  }

  // Spacing utilities
  const spacePrefixes: ReadonlyArray<[string, string[]]> = [
    ["px-", ["padding-left", "padding-right"]],
    ["py-", ["padding-top", "padding-bottom"]],
    ["pt-", ["padding-top"]],
    ["pr-", ["padding-right"]],
    ["pb-", ["padding-bottom"]],
    ["pl-", ["padding-left"]],
    ["p-", ["padding"]],
    ["mx-", ["margin-left", "margin-right"]],
    ["my-", ["margin-top", "margin-bottom"]],
    ["mt-", ["margin-top"]],
    ["mr-", ["margin-right"]],
    ["mb-", ["margin-bottom"]],
    ["ml-", ["margin-left"]],
    ["m-", ["margin"]],
    ["gap-x-", ["column-gap"]],
    ["gap-y-", ["row-gap"]],
    ["gap-", ["gap"]],
  ];
  for (const [pref, props] of spacePrefixes) {
    if (base.startsWith(pref)) {
      const val = resolveSpaceDecl(contract, base.slice(pref.length));
      if (val) return props.map((p) => `${p}: ${val};`);
    }
  }

  // Sizing
  if (base === "w-full") return ["width: 100%;"];
  if (base === "w-auto") return ["width: auto;"];
  if (base === "h-full") return ["height: 100%;"];
  if (base === "h-auto") return ["height: auto;"];
  if (base.startsWith("w-")) {
    const v = resolveSpaceDecl(contract, base.slice(2));
    if (v) return [`width: ${v};`];
  }
  if (base.startsWith("h-")) {
    const v = resolveSpaceDecl(contract, base.slice(2));
    if (v) return [`height: ${v};`];
  }
  if (base.startsWith("max-w-")) {
    const k = base.slice(6);
    const maxMap: Readonly<Record<string, string>> = {
      xs: "20rem",
      sm: "24rem",
      md: "28rem",
      lg: "32rem",
      xl: "36rem",
      "2xl": "42rem",
      full: "100%",
      prose: `${contract.aesthetics.maxProseLineWidthCh}ch`,
    };
    if (maxMap[k]) return [`max-width: ${maxMap[k]};`];
  }

  // Typography
  if (base.startsWith("text-")) {
    const scale = contract.visual.typeScale[base.slice(5)];
    if (scale) {
      return [`font-size: ${scale.fontSizePx}px;`, `line-height: ${scale.lineHeight};`];
    }
  }
  if (base === "font-medium") return ["font-weight: 500;"];
  if (base === "font-semibold") return ["font-weight: 600;"];
  if (base === "font-bold") return ["font-weight: 700;"];
  if (base === "truncate") {
    return ["overflow: hidden;", "text-overflow: ellipsis;", "white-space: nowrap;"];
  }

  // Display, flex/grid, position, overflow, interactive
  const staticMap: Readonly<Record<string, string[]>> = {
    block: ["display: block;"],
    inline: ["display: inline;"],
    "inline-block": ["display: inline-block;"],
    flex: ["display: flex;"],
    "inline-flex": ["display: inline-flex;"],
    grid: ["display: grid;"],
    "inline-grid": ["display: inline-grid;"],
    hidden: ["display: none;"],
    "flex-col": ["flex-direction: column;"],
    "flex-row": ["flex-direction: row;"],
    "flex-wrap": ["flex-wrap: wrap;"],
    "flex-1": ["flex: 1 1 0%;"],
    grow: ["flex-grow: 1;"],
    "shrink-0": ["flex-shrink: 0;"],
    "items-center": ["align-items: center;"],
    "items-start": ["align-items: flex-start;"],
    "items-end": ["align-items: flex-end;"],
    "justify-center": ["justify-content: center;"],
    "justify-between": ["justify-content: space-between;"],
    "justify-start": ["justify-content: flex-start;"],
    "justify-end": ["justify-content: flex-end;"],
    static: ["position: static;"],
    relative: ["position: relative;"],
    absolute: ["position: absolute;"],
    fixed: ["position: fixed;"],
    sticky: ["position: sticky;"],
    "inset-0": ["inset: 0;"],
    "overflow-hidden": ["overflow: hidden;"],
    "overflow-clip": ["overflow: clip;"],
    "overflow-auto": ["overflow: auto;"],
    "overflow-x-auto": ["overflow-x: auto;"],
    "overflow-y-auto": ["overflow-y: auto;"],
    "cursor-pointer": ["cursor: pointer;"],
    "outline-none": ["outline: 2px solid transparent;", "outline-offset: 2px;"],
    "outline-2": ["outline-style: solid;", "outline-width: 2px;", "outline-offset: 2px;"],
    "ring-2": ["box-shadow: 0 0 0 2px currentColor;"],
  };
  if (staticMap[base]) return staticMap[base]!;

  if (base.startsWith("opacity-")) {
    const n = Number(base.slice("opacity-".length));
    if (Number.isFinite(n)) return [`opacity: ${n / 100};`];
  }

  return [];
}

function buildSelectorForState(baseSelector: string, variants: readonly string[]): {
  selector: string;
  mediaQuery: string | null;
  hasStateVariant: boolean;
} {
  let mediaQuery: string | null = null;
  const pseudos: string[] = [];
  let hasStateVariant = false;

  for (const v of variants) {
    if (RESPONSIVE_PREFIXES[v]) {
      mediaQuery = `@media (min-width: ${RESPONSIVE_PREFIXES[v]}px)`;
    } else if (STATE_PSEUDO_MAP[v]) {
      hasStateVariant = true;
      pseudos.push(STATE_PSEUDO_MAP[v]!);
    } else if (v.startsWith("data-[")) {
      hasStateVariant = true;
      const inner = v.slice("data-[".length, -1);
      pseudos.push(`[data-${inner}]`);
    } else if (v.startsWith("aria-[")) {
      hasStateVariant = true;
      const inner = v.slice("aria-[".length, -1);
      pseudos.push(`[aria-${inner}]`);
    }
  }

  if (pseudos.length === 0) {
    return { selector: baseSelector, mediaQuery, hasStateVariant };
  }

  const expanded: string[] = [];
  const first = pseudos[0]!;
  for (const part of first.split(",").map((s) => s.trim())) {
    const cleanPart = part.startsWith("&") ? part.slice(1) : part;
    expanded.push(`${baseSelector}${cleanPart}`);
  }
  return { selector: expanded.join(", "), mediaQuery, hasStateVariant };
}

function emitTokenVariables(contract: CompiledContract): string {
  const lightVars: string[] = [];
  const darkVars: string[] = [];

  for (const [k, map] of Object.entries(contract.visual.surfaces)) {
    if (map["light"]) lightVars.push(`  --kiku-surface-${k}: ${map["light"].raw};`);
    if (map["dark"]) darkVars.push(`  --kiku-surface-${k}: ${map["dark"].raw};`);
  }
  for (const [k, map] of Object.entries(contract.visual.inks)) {
    if (map["light"]) lightVars.push(`  --kiku-ink-${k}: ${map["light"].raw};`);
    if (map["dark"]) darkVars.push(`  --kiku-ink-${k}: ${map["dark"].raw};`);
  }
  for (const [k, map] of Object.entries(contract.visual.borders)) {
    if (map["light"]) lightVars.push(`  --kiku-border-${k}: ${map["light"].raw};`);
    if (map["dark"]) darkVars.push(`  --kiku-border-${k}: ${map["dark"].raw};`);
  }
  for (const [k, px] of Object.entries(contract.visual.space)) {
    lightVars.push(`  --kiku-space-${k}: ${px}px;`);
  }
  for (const [k, px] of Object.entries(contract.visual.radius)) {
    lightVars.push(`  --kiku-radius-${k}: ${px}px;`);
  }
  contract.layers.order.forEach((layer, idx) => {
    lightVars.push(`  --kiku-layer-${layer}: ${(idx + 1) * 10};`);
  });
  for (const [k, m] of Object.entries(contract.motion.tokens)) {
    lightVars.push(`  --kiku-motion-${k}-duration: ${m.durationMs}ms;`);
    lightVars.push(`  --kiku-motion-${k}-easing: cubic-bezier(${m.easing.join(", ")});`);
  }

  const chunks: string[] = [];
  chunks.push(`:root {\n${lightVars.join("\n")}\n}`);

  if (darkVars.length > 0) {
    if (contract.visual.themeSwitchStrategy === "media") {
      chunks.push(`@media (prefers-color-scheme: dark) {\n  :root {\n${darkVars.map((l) => "  " + l).join("\n")}\n  }\n}`);
    } else if (contract.visual.themeSwitchStrategy === "data-theme") {
      chunks.push(`[data-theme="dark"] {\n${darkVars.join("\n")}\n}`);
    } else {
      chunks.push(`.dark {\n${darkVars.join("\n")}\n}`);
    }
  }

  return chunks.join("\n\n");
}

function collectClassRules(
  selector: string,
  classes: readonly string[],
  contract: CompiledContract
): { baseRules: string[]; stateRules: string[] } {
  const baseDecls: string[] = [];
  const stateBuckets = new Map<string, string[]>();

  for (const raw of classes) {
    const parts = raw.split(":");
    const base = parts[parts.length - 1] ?? raw;
    const variants = parts.slice(0, -1);
    const decls = utilityToDecls(base, contract);
    if (decls.length === 0) continue;

    if (variants.length === 0) {
      baseDecls.push(...decls);
    } else {
      const target = buildSelectorForState(selector, variants);
      const key = `${target.mediaQuery ?? ""}||${target.selector}`;
      const list = stateBuckets.get(key) ?? [];
      list.push(...decls);
      stateBuckets.set(key, list);
    }
  }

  const baseRules: string[] = [];
  if (baseDecls.length > 0) {
    baseRules.push(`${selector} {\n${baseDecls.map((d) => `  ${d}`).join("\n")}\n}`);
  }

  const stateRules: string[] = [];
  for (const [key, decls] of stateBuckets.entries()) {
    const [media, sel] = key.split("||");
    const rule = `${sel} {\n${decls.map((d) => `  ${d}`).join("\n")}\n}`;
    stateRules.push(media ? `${media} {\n${rule}\n}` : rule);
  }

  return { baseRules, stateRules };
}

export function emitContractCss(
  contract: CompiledContract,
  options?: { backend?: CompileBackend; usedUtilities?: readonly string[] }
): EmitCssResult {
  const backend: CompileBackend = options?.backend ?? "tailwind-v4";
  const layerHeader = `@layer ${LAYER_ORDER.join(", ")};`;

  const roleBaseRules: string[] = [];
  const roleVariantRules: string[] = [];
  const stateRules: string[] = [];

  for (const [role, recipe] of Object.entries(contract.roles)) {
    const baseSel = `.k-${role}`;
    const baseOut = collectClassRules(baseSel, recipe.base, contract);
    roleBaseRules.push(...baseOut.baseRules);
    stateRules.push(...baseOut.stateRules);

    if (recipe.variants) {
      for (const [vk, valMap] of Object.entries(recipe.variants)) {
        for (const [vv, classes] of Object.entries(valMap)) {
          const varSel = `.k-${role}--${vk}-${vv}`;
          const varOut = collectClassRules(varSel, classes, contract);
          roleVariantRules.push(...varOut.baseRules);
          stateRules.push(...varOut.stateRules);
        }
      }
    }
  }

  // Always enforce contract reducedMotion inside @layer kiku.state
  if (contract.motion.reducedMotion === "instant") {
    stateRules.push(
      `@media (prefers-reduced-motion: reduce) {\n  *, *::before, *::after {\n    transition-duration: 0ms !important;\n    animation-duration: 0ms !important;\n  }\n}`
    );
  } else {
    stateRules.push(
      `@media (prefers-reduced-motion: reduce) {\n  *, *::before, *::after {\n    transition-property: opacity !important;\n    animation-duration: 0ms !important;\n  }\n}`
    );
  }

  const layoutRules: string[] = [];
  if (backend === "kiku-native" && options?.usedUtilities) {
    const seen = new Set<string>();
    for (const raw of options.usedUtilities) {
      if (seen.has(raw) || raw.startsWith("k-")) continue;
      seen.add(raw);
      const parts = raw.split(":");
      const base = parts[parts.length - 1] ?? raw;
      const variants = parts.slice(0, -1);
      const decls = utilityToDecls(base, contract);
      if (decls.length === 0) continue;
      const classSel = `.${escapeCssIdent(raw)}`;
      const built = buildSelectorForState(classSel, variants);
      const rule = `${built.selector} {\n${decls.map((d) => `  ${d}`).join("\n")}\n}`;
      const wrapped = built.mediaQuery ? `${built.mediaQuery} {\n${rule}\n}` : rule;
      if (built.hasStateVariant) stateRules.push(wrapped);
      else layoutRules.push(wrapped);
    }
  }

  const sections: string[] = [
    layerHeader,
    `@layer kiku.reset {\n  *, *::before, *::after { box-sizing: border-box; }\n}`,
    `@layer kiku.tokens {\n${emitTokenVariables(contract)}\n}`,
    `@layer kiku.role.base {\n${roleBaseRules.join("\n")}\n}`,
    `@layer kiku.role.variant {\n${roleVariantRules.join("\n")}\n}`,
    ...(layoutRules.length > 0 ? [`@layer kiku.layout {\n${layoutRules.join("\n")}\n}`] : [`@layer kiku.layout {}`]),
    `@layer kiku.state {\n${stateRules.join("\n")}\n}`,
  ];

  const css = sections.join("\n\n") + "\n";

  return {
    css,
    backend,
    bytes: Buffer.byteLength(css, "utf8"),
    layerOrder: [...LAYER_ORDER],
    emittedRoleRules: roleBaseRules.length + roleVariantRules.length,
    emittedLayoutRules: layoutRules.length,
  };
}

function collectLiterals(expr: ts.Expression): string[] | null {
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return expr.text.split(/\s+/).filter(Boolean);
  }
  if (ts.isArrayLiteralExpression(expr)) {
    const out: string[] = [];
    for (const el of expr.elements) {
      if (!ts.isExpression(el)) return null;
      const sub = collectLiterals(el);
      if (!sub) return null;
      out.push(...sub);
    }
    return out;
  }
  return null;
}

function collectPossibleLiterals(expr: ts.Expression): string[] {
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return expr.text.split(/\s+/).filter(Boolean);
  }
  if (ts.isArrayLiteralExpression(expr)) {
    const out: string[] = [];
    for (const el of expr.elements) {
      if (ts.isExpression(el)) out.push(...collectPossibleLiterals(el));
    }
    return out;
  }
  if (ts.isConditionalExpression(expr)) {
    return [
      ...collectPossibleLiterals(expr.whenTrue),
      ...collectPossibleLiterals(expr.whenFalse),
    ];
  }
  return [];
}

interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export function transformSource(
  code: string,
  filePath: string,
  contract: CompiledContract,
  options?: { devInstrumentation?: boolean; cwd?: string }
): TransformResult {
  const sf = ts.createSourceFile(
    filePath,
    code,
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith(".tsx") || filePath.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );

  const relFile = options?.cwd ? relative(options.cwd, filePath) || filePath : filePath;
  const devInstrumentation = Boolean(options?.devInstrumentation);

  const edits: TextEdit[] = [];
  const usedUtilities = new Set<string>();
  let staticFolds = 0;
  let dynamicLookups = 0;
  let instrumentedElements = 0;
  let hasLookupImport = false;
  let kikuImportDecl: ts.ImportDeclaration | null = null;

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && stmt.importClause?.namedBindings && ts.isNamedImports(stmt.importClause.namedBindings)) {
      for (const el of stmt.importClause.namedBindings.elements) {
        if (el.name.text === "__kikuLookup") hasLookupImport = true;
        if (el.name.text === "kiku") kikuImportDecl = stmt;
      }
    }
  }

  const visit = (node: ts.Node) => {
    // 1. Collect class utilities and transform kiku(...) calls
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name)) {
      const attrName = node.name.text;
      if ((attrName === "className" || attrName === "class") && node.initializer) {
        if (ts.isStringLiteral(node.initializer)) {
          for (const cls of node.initializer.text.split(/\s+/).filter(Boolean)) {
            usedUtilities.add(cls);
          }
        } else if (ts.isJsxExpression(node.initializer) && node.initializer.expression) {
          const expr = node.initializer.expression;
          if (!ts.isCallExpression(expr) || !ts.isIdentifier(expr.expression) || expr.expression.text !== "kiku") {
            for (const cls of collectPossibleLiterals(expr)) {
              usedUtilities.add(cls);
            }
          }
        }
      }
    }

    // 2. Transform kiku(...) calls anywhere
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "kiku") {
      const roleArg = node.arguments[0];
      const variantArg = node.arguments[1];
      const extraArgs = node.arguments.slice(2);

      let canStaticFold = Boolean(roleArg && ts.isStringLiteral(roleArg));
      const roleName = roleArg && ts.isStringLiteral(roleArg) ? roleArg.text : "";

      const staticVariants: Record<string, string> = {};
      if (variantArg) {
        if (ts.isObjectLiteralExpression(variantArg)) {
          for (const prop of variantArg.properties) {
            if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && ts.isStringLiteral(prop.initializer)) {
              staticVariants[prop.name.text] = prop.initializer.text;
            } else {
              canStaticFold = false;
            }
          }
        } else {
          canStaticFold = false;
        }
      }

      const staticExtras: string[] = [];
      for (const extra of extraArgs) {
        const lits = collectLiterals(extra);
        if (lits) {
          staticExtras.push(...lits);
          for (const c of lits) usedUtilities.add(c);
        } else {
          canStaticFold = false;
          for (const c of collectPossibleLiterals(extra)) usedUtilities.add(c);
        }
      }

      if (canStaticFold) {
        const classes = [`k-${roleName}`];
        for (const [vk, vv] of Object.entries(staticVariants)) {
          classes.push(`k-${roleName}--${vk}-${vv}`);
        }
        classes.push(...staticExtras);
        edits.push({
          start: node.getStart(sf),
          end: node.getEnd(),
          text: JSON.stringify(classes.join(" ").trim()),
        });
        staticFolds++;
      } else {
        edits.push({
          start: node.expression.getStart(sf),
          end: node.expression.getEnd(),
          text: "__kikuLookup",
        });
        dynamicLookups++;
      }
    }

    // 3. Dev-only AST instrumentation: data-kiku-src="rel/path:line"
    if (devInstrumentation && (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))) {
      let alreadyHasSrc = false;
      for (const prop of node.attributes.properties) {
        if (ts.isJsxAttribute(prop) && ts.isIdentifier(prop.name) && prop.name.text === "data-kiku-src") {
          alreadyHasSrc = true;
          break;
        }
      }
      if (!alreadyHasSrc) {
        const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        const insertPos = node.tagName.getEnd();
        edits.push({
          start: insertPos,
          end: insertPos,
          text: ` data-kiku-src="${relFile}:${pos.line + 1}"`,
        });
        instrumentedElements++;
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);

  // Inject __kikuLookup import only when dynamic lookups exist
  if (dynamicLookups > 0 && !hasLookupImport) {
    if (
      kikuImportDecl?.importClause?.namedBindings &&
      ts.isNamedImports(kikuImportDecl.importClause.namedBindings)
    ) {
      const elements = kikuImportDecl.importClause.namedBindings.elements;
      const last = elements[elements.length - 1];
      if (last) {
        edits.push({
          start: last.getEnd(),
          end: last.getEnd(),
          text: ", __kikuLookup",
        });
      }
    } else {
      edits.push({
        start: 0,
        end: 0,
        text: 'import { __kikuLookup } from "kiku/ui";\n',
      });
    }
  }

  // Apply non-overlapping edits from end to start
  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let output = code;
  for (const edit of edits) {
    output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);
  }

  return {
    code: output,
    staticFolds,
    dynamicLookups,
    instrumentedElements,
    usedUtilities: Array.from(usedUtilities),
  };
}
