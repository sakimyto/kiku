import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { contrastRatio } from "./color.ts";
import { splitLspLines } from "./line-col.ts";
import { resolveProjectSources } from "./project-sources.ts";
import { canonicalPath } from "./source-walker.ts";
import { getContractDependencies, parseContractBoundary, readCssWithLocalImports } from "./contract.ts";
import { formatSourceClasses } from "./format-classes.ts";
import { runStaticCheck } from "./static-check.ts";
import type { CompiledContract, ReplacementHint, StaticDiagnostic } from "./types.ts";
import { KIKU_VERSION } from "./version.ts";

export interface LspPosition {
  readonly line: number;
  readonly character: number;
}

export interface LspRange {
  readonly start: LspPosition;
  readonly end: LspPosition;
}

export interface LspDiagnostic {
  readonly range: LspRange;
  readonly severity: 1 | 2 | 3 | 4;
  readonly code: string;
  readonly source: "kiku";
  readonly message: string;
  readonly data?: {
    readonly allowedReplacements?: readonly ReplacementHint[];
    readonly offendingToken?: string | null;
  };
}

export interface LspCompletionItem {
  readonly label: string;
  readonly kind: number;
  readonly detail?: string;
  readonly documentation?: { readonly kind: "markdown"; readonly value: string };
  readonly insertText?: string;
}

export interface LspCodeAction {
  readonly title: string;
  readonly kind: "quickfix";
  readonly isPreferred?: boolean;
  readonly diagnostics: readonly LspDiagnostic[];
  readonly edit: {
    readonly changes: Record<string, ReadonlyArray<{ readonly range: LspRange; readonly newText: string }>>;
  };
}

export interface LspMessage {
  readonly jsonrpc: "2.0";
  readonly id?: string | number | null;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

export interface OpenDocument {
  readonly uri: string;
  readonly filePath: string;
  text: string;
  version: number;
}

export interface KikuLspSessionOptions {
  readonly cwd?: string;
  readonly contract?: CompiledContract;
  readonly designMdPath?: string;
  readonly themeCssPath?: string;
  readonly contractPath?: string;
  readonly tokensJsonPath?: string;
}

const CONTRACT_FILENAMES = new Set([
  "DESIGN.md",
  "theme.css",
  "kiku.contract.ts",
  "kiku.contract.json",
  "tokens.json",
]);

function uriToFilePath(uri: unknown): string | undefined {
  if (typeof uri !== "string") return undefined;
  try {
    const url = new URL(uri);
    // Bun accepts malformed percent escapes that Node rejects.
    decodeURIComponent(url.pathname);
    const path = fileURLToPath(url);
    return path.includes("\0") ? undefined : path;
  } catch {
    return undefined;
  }
}

function validPosition(pos: LspPosition | undefined): pos is LspPosition {
  return !!pos && Number.isSafeInteger(pos.line) && pos.line >= 0 &&
    Number.isSafeInteger(pos.character) && pos.character >= 0;
}

function dependencySignature(paths: Iterable<string>): string {
  return JSON.stringify(Array.from(paths, path => {
    try {
      return [path, createHash("sha256").update(readFileSync(path)).digest("hex")];
    } catch {
      return [path, "missing"];
    }
  }));
}

function splitVariantPrefix(raw: string): { prefix: string; base: string } {
  let depth = 0;
  let lastColon = -1;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "[") depth++;
    else if (ch === "]" && depth > 0) depth--;
    else if (ch === ":" && depth === 0) lastColon = i;
  }
  if (lastColon === -1) return { prefix: "", base: raw };
  return {
    prefix: raw.slice(0, lastColon + 1),
    base: raw.slice(lastColon + 1),
  };
}

function parseColorAlphaSuffix(raw: string, prefix: string): { key: string; alpha: number } | null {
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

function extractTokenAtPosition(text: string, pos: LspPosition): { token: string; range: LspRange } | null {
  const lines = splitLspLines(text);
  const lineText = lines[pos.line];
  if (lineText === undefined) return null;
  const delim = /[\s"'`<>(){}[\]=,;]/;
  let start = Math.max(0, Math.min(pos.character, lineText.length));
  if (start === lineText.length && start > 0) start--;
  // Handle brackets cleanly inside arbitrary utilities like data-[open]: or aspect-[4/3]
  const isTokenChar = (idx: number): boolean => {
    const ch = lineText[idx];
    if (!ch) return false;
    if (ch === "[" || ch === "]") return true;
    return !delim.test(ch);
  };
  if (!isTokenChar(start) && start > 0 && isTokenChar(start - 1)) {
    start--;
  }
  if (!isTokenChar(start)) return null;
  let left = start;
  while (left > 0 && isTokenChar(left - 1)) left--;
  let right = start + 1;
  while (right < lineText.length && isTokenChar(right)) right++;
  const token = lineText.slice(left, right);
  if (!token) return null;
  return {
    token,
    range: {
      start: { line: pos.line, character: left },
      end: { line: pos.line, character: right },
    },
  };
}

function extractOffendingToken(diag: StaticDiagnostic, lineText: string): string | null {
  if (diag.code === "TREE_CONTRAST_FAIL") {
    const m = diag.message.match(/\bfor\s+(text-ink-[a-zA-Z0-9_-]+(?:\/\d{1,3})?)/);
    if (m?.[1] && lineText.includes(m[1])) return m[1];
  }
  if (diag.code === "CONFLICTING_UTILITY") {
    const second = diag.context?.["second"];
    if (typeof second === "string" && lineText.includes(second)) return second;
    const first = diag.context?.["first"];
    if (typeof first === "string" && lineText.includes(first)) return first;
  }
  const quoted = diag.message.match(/"([^"]+)"/)?.[1];
  if (quoted && lineText.includes(quoted)) return quoted;
  return null;
}

function findTokenSpan(
  lineText: string,
  token: string,
  preferCol: number
): { start: number; end: number } | null {
  const isBoundary = (ch: string | undefined) =>
    ch === undefined || /[\s"'`{}]/.test(ch);
  const findWhole = (from: number): number => {
    let idx = lineText.indexOf(token, Math.max(0, from));
    while (idx !== -1) {
      const before = idx > 0 ? lineText[idx - 1] : undefined;
      const after = idx + token.length < lineText.length ? lineText[idx + token.length] : undefined;
      if (isBoundary(before) && isBoundary(after)) return idx;
      idx = lineText.indexOf(token, idx + 1);
    }
    return -1;
  };
  const wholeAfter = findWhole(preferCol);
  if (wholeAfter !== -1) return { start: wholeAfter, end: wholeAfter + token.length };
  const wholeAny = findWhole(0);
  if (wholeAny !== -1) return { start: wholeAny, end: wholeAny + token.length };

  // Token may be a base class inside a variant-prefixed token (e.g. `hover:z-10`); require `:` before and boundary after.
  const findVariantPrefixed = (from: number): { start: number; end: number } | null => {
    let idx = lineText.indexOf(token, Math.max(0, from));
    while (idx !== -1) {
      const before = idx > 0 ? lineText[idx - 1] : undefined;
      const after = idx + token.length < lineText.length ? lineText[idx + token.length] : undefined;
      if (before === ":" && isBoundary(after)) {
        let start = idx;
        while (start > 0 && !isBoundary(lineText[start - 1])) start--;
        return { start, end: idx + token.length };
      }
      idx = lineText.indexOf(token, idx + 1);
    }
    return null;
  };
  return findVariantPrefixed(preferCol) ?? findVariantPrefixed(0);
}

function rangesOverlap(a: LspRange, b: LspRange): boolean {
  if (a.end.line < b.start.line || a.start.line > b.end.line) return false;
  if (a.end.line === b.start.line && a.end.character < b.start.character) return false;
  if (a.start.line === b.end.line && a.start.character > b.end.character) return false;
  return true;
}

function toLspDiagnostic(diag: StaticDiagnostic, text: string): LspDiagnostic {
  const lines = splitLspLines(text);
  const zeroLine = Math.max(0, diag.line - 1);
  const zeroCol = Math.max(0, diag.col - 1);
  const lineText = lines[zeroLine] ?? "";
  const offendingToken = extractOffendingToken(diag, lineText);

  let startChar = Math.min(zeroCol, lineText.length);
  let endChar = lineText.length;
  if (offendingToken) {
    const span = findTokenSpan(lineText, offendingToken, zeroCol);
    if (span) {
      startChar = span.start;
      endChar = span.end;
    }
  }

  return {
    range: {
      start: { line: zeroLine, character: startChar },
      end: { line: zeroLine, character: endChar },
    },
    severity: diag.severity === "error" ? 1 : 2,
    code: diag.code,
    source: "kiku",
    message: diag.theme ? `[${diag.theme}] ${diag.message}` : diag.message,
    data: {
      ...(diag.allowedReplacements ? { allowedReplacements: diag.allowedReplacements } : {}),
      offendingToken,
    },
  };
}

/** Stateful LSP session holding open documents, cached contract, and published diagnostics. */
export class KikuLspSession {
  cwd: string;
  private pinnedContract: CompiledContract | null;
  private cachedContract: CompiledContract | null = null;
  private readonly options: KikuLspSessionOptions;
  readonly documents = new Map<string, OpenDocument>();
  readonly diagnosticsByUri = new Map<string, LspDiagnostic[]>();
  shutdownRequested = false;

  constructor(options: KikuLspSessionOptions = {}) {
    this.cwd = resolve(options.cwd ?? process.cwd());
    this.options = options;
    this.pinnedContract = options.contract ?? null;
    this.cachedContract = options.contract ?? null;
  }

  invalidateContract(): void {
    if (!this.pinnedContract) {
      this.cachedContract = null;
    }
  }

  private dependencies = new Set<string>();
  private signature = "";
  private sourcesKey = "";

  isContractInput(path: string): boolean {
    const resolved = resolve(path);
    const canonical = canonicalPath(resolved);
    return CONTRACT_FILENAMES.has(basename(resolved)) ||
      this.dependencies.has(resolved) ||
      this.dependencies.has(canonical);
  }

  async ensureContract(): Promise<CompiledContract> {
    if (this.pinnedContract) return this.pinnedContract;
    const sources = resolveProjectSources({ cwd: this.cwd, explicit: this.options });
    const conventionalTheme = join(this.cwd, "src", "theme.css");
    if (!sources.themeCssPath && existsSync(conventionalTheme)) sources.themeCssPath = conventionalTheme;
    const key = JSON.stringify(sources);
    if (this.cachedContract && this.sourcesKey === key &&
        this.signature === dependencySignature(this.dependencies)) return this.cachedContract;

    const loaded = await parseContractBoundary(sources);
    const rawDeps = new Set(Object.values(sources).filter((p): p is string => !!p));
    if (sources.themeCssPath) readCssWithLocalImports(sources.themeCssPath, undefined, rawDeps);
    if (sources.contractPath) {
      for (const path of getContractDependencies(sources.contractPath)) rawDeps.add(path);
    }
    const dependencies = new Set<string>();
    for (const dep of rawDeps) {
      dependencies.add(dep);
      dependencies.add(canonicalPath(dep));
    }
    this.dependencies = dependencies;
    this.sourcesKey = key;
    this.signature = dependencySignature(dependencies);
    this.cachedContract = loaded;
    return loaded;
  }

  async diagnoseDocument(doc: OpenDocument): Promise<LspDiagnostic[]> {
    const contract = await this.ensureContract();
    const res = runStaticCheck({
      contract,
      files: [doc.filePath],
      cwd: this.cwd,
      inMemoryFiles: new Map([[doc.filePath, doc.text]]),
    });
    const converted = res.diagnostics.map((d) => toLspDiagnostic(d, doc.text));
    this.diagnosticsByUri.set(doc.uri, converted);
    return converted;
  }
}

function buildCompletionItems(
  contract: CompiledContract,
  text: string,
  pos: LspPosition
): LspCompletionItem[] {
  const lines = splitLspLines(text);
  const line = lines[pos.line] ?? "";
  const before = line.slice(0, Math.max(0, pos.character));

  // 1. Inside kiku("...": role names
  const roleCallMatch = before.match(/kiku\(\s*["']([a-zA-Z0-9_-]*)$/);
  if (roleCallMatch) {
    const prefix = roleCallMatch[1] ?? "";
    return Object.entries(contract.roles)
      .filter(([name]) => name.startsWith(prefix))
      .map(([name, recipe]) => ({
        label: name,
        kind: 13,
        detail: `kiku role (${recipe.base.join(" ")})`,
        documentation: {
          kind: "markdown",
          value: `**Role \`${name}\`**\n- Base: \`${recipe.base.join(" ")}\`${
            recipe.variants
              ? `\n- Variants: \`${Object.keys(recipe.variants).join("`, `")}\``
              : ""
          }`,
        },
      }));
  }

  // 2. Inside kiku("role", { variantKey: "value...
  const variantValMatch = before.match(
    /kiku\(\s*["']([a-zA-Z0-9_-]+)["']\s*,\s*\{[^}]*\b([a-zA-Z0-9_-]+)\s*:\s*["']([a-zA-Z0-9_-]*)$/
  );
  if (variantValMatch) {
    const roleName = variantValMatch[1]!;
    const varKey = variantValMatch[2]!;
    const prefix = variantValMatch[3] ?? "";
    const recipe = Object.hasOwn(contract.roles, roleName) ? contract.roles[roleName] : undefined;
    const valMap = recipe?.variants && Object.hasOwn(recipe.variants, varKey) ? recipe.variants[varKey] : undefined;
    if (valMap) {
      return Object.entries(valMap)
        .filter(([v]) => v.startsWith(prefix))
        .map(([v, classes]) => ({
          label: v,
          kind: 20,
          detail: classes.join(" "),
        }));
    }
  }

  // 3. Inside kiku("role", { variantKey...
  const variantKeyMatch = before.match(
    /kiku\(\s*["']([a-zA-Z0-9_-]+)["']\s*,\s*\{([^}]*)$/
  );
  if (variantKeyMatch) {
    const roleName = variantKeyMatch[1]!;
    const bodyBefore = variantKeyMatch[2] ?? "";
    const partialMatch = bodyBefore.match(/([a-zA-Z0-9_-]*)$/);
    const prefix = partialMatch?.[1] ?? "";
    const recipe = Object.hasOwn(contract.roles, roleName) ? contract.roles[roleName] : undefined;
    if (recipe?.variants) {
      return Object.entries(recipe.variants)
        .filter(([vk]) => vk.startsWith(prefix))
        .map(([vk, vals]) => ({
          label: vk,
          kind: 5,
          detail: `values: ${Object.keys(vals).join(" | ")}`,
        }));
    }
  }

  // 4. Utility & token class completions
  const tokMatch = before.match(/([a-zA-Z0-9_@/:.\-\[\]]*)$/);
  const rawToken = tokMatch?.[1] ?? "";
  const { prefix: variantPrefix, base: basePrefix } = splitVariantPrefix(rawToken);
  const items: LspCompletionItem[] = [];

  const pushColorToken = (
    token: string,
    kindLabel: string,
    themeMap: Readonly<Record<string, { raw: string }>>
  ) => {
    if (basePrefix && !token.startsWith(basePrefix)) return;
    const summary = Object.entries(themeMap)
      .map(([t, c]) => `${t}:${c.raw}`)
      .join(" | ");
    items.push({
      label: `${variantPrefix}${token}`,
      kind: 16,
      detail: `${kindLabel} (${summary})`,
      insertText: token,
    });
  };

  for (const [k, map] of Object.entries(contract.visual.surfaces)) {
    pushColorToken(`bg-surface-${k}`, "surface bg", map);
    pushColorToken(`from-surface-${k}`, "gradient from", map);
    pushColorToken(`via-surface-${k}`, "gradient via", map);
    pushColorToken(`to-surface-${k}`, "gradient to", map);
    pushColorToken(`ring-surface-${k}`, "ring color", map);
    pushColorToken(`outline-surface-${k}`, "outline color", map);
    pushColorToken(`accent-surface-${k}`, "accent color", map);
  }
  for (const [k, map] of Object.entries(contract.visual.inks)) {
    pushColorToken(`text-ink-${k}`, "ink text", map);
  }
  for (const [k, map] of Object.entries(contract.visual.borders)) {
    pushColorToken(`border-border-${k}`, "border color", map);
    pushColorToken(`ring-border-${k}`, "ring border", map);
    pushColorToken(`divide-border-${k}`, "divide color", map);
  }

  contract.layers.order.forEach((layer, idx) => {
    const token = `layer-${layer}`;
    if (basePrefix && !token.startsWith(basePrefix)) return;
    items.push({
      label: `${variantPrefix}${token}`,
      kind: 21,
      detail: `z-index: ${(idx + 1) * 10}`,
      insertText: token,
    });
  });

  for (const [k, m] of Object.entries(contract.motion.tokens)) {
    const token = `motion-${k}`;
    if (basePrefix && !token.startsWith(basePrefix)) continue;
    items.push({
      label: `${variantPrefix}${token}`,
      kind: 12,
      detail: `${m.durationMs}ms cubic-bezier(${m.easing.join(", ")})`,
      insertText: token,
    });
  }

  for (const [k, px] of Object.entries(contract.visual.radius)) {
    const token = `rounded-${k}`;
    if (basePrefix && !token.startsWith(basePrefix)) continue;
    items.push({
      label: `${variantPrefix}${token}`,
      kind: 12,
      detail: `border-radius: ${px}px`,
      insertText: token,
    });
  }

  for (const roleName of Object.keys(contract.roles)) {
    const token = `k-${roleName}`;
    if (basePrefix && !token.startsWith(basePrefix)) continue;
    items.push({
      label: token,
      kind: 13,
      detail: `kiku role .k-${roleName}`,
    });
  }

  return items;
}

function buildHoverMarkdown(
  contract: CompiledContract,
  token: string
): string | null {
  const { base } = splitVariantPrefix(token);
  const minNormal = contract.visual.contrast.normalTextMin;

  const surf = parseColorAlphaSuffix(base, "bg-surface-");
  if (surf && Object.hasOwn(contract.visual.surfaces, surf.key)) {
    const themeMap = contract.visual.surfaces[surf.key]!;
    const lines = [`**kiku surface: \`${surf.key}\`${surf.alpha < 100 ? ` (${surf.alpha}% alpha)` : ""}**`];
    for (const [theme, col] of Object.entries(themeMap)) {
      lines.push(`- **${theme}**: \`${col.raw}\` (\`oklch(${col.oklch.slice(0, 3).join(" ")})\`)`);
    }
    const primaryTheme = contract.visual.themes[0] ?? "light";
    const bgCol = themeMap[primaryTheme];
    if (bgCol && surf.alpha === 100) {
      lines.push("", `| Ink (${primaryTheme}) | Ratio | AA (${minNormal}:1) |`, "|---|---|---|");
      for (const [inkKey, inkMap] of Object.entries(contract.visual.inks)) {
        const fgCol = inkMap[primaryTheme];
        if (!fgCol) continue;
        const r = contrastRatio(fgCol.rgba, bgCol.rgba);
        lines.push(`| \`text-ink-${inkKey}\` | ${r}:1 | ${r >= minNormal ? "PASS" : "FAIL"} |`);
      }
    }
    return lines.join("\n");
  }

  const ink = parseColorAlphaSuffix(base, "text-ink-");
  if (ink && Object.hasOwn(contract.visual.inks, ink.key)) {
    const themeMap = contract.visual.inks[ink.key]!;
    const lines = [`**kiku ink: \`${ink.key}\`${ink.alpha < 100 ? ` (${ink.alpha}% alpha)` : ""}**`];
    for (const [theme, col] of Object.entries(themeMap)) {
      lines.push(`- **${theme}**: \`${col.raw}\` (\`oklch(${col.oklch.slice(0, 3).join(" ")})\`)`);
    }
    const primaryTheme = contract.visual.themes[0] ?? "light";
    const fgCol = themeMap[primaryTheme];
    if (fgCol) {
      const effFg =
        ink.alpha < 100 ? { ...fgCol.rgba, a: fgCol.rgba.a * (ink.alpha / 100) } : fgCol.rgba;
      lines.push("", `| Surface (${primaryTheme}) | Ratio | AA (${minNormal}:1) |`, "|---|---|---|");
      for (const [surfKey, surfMap] of Object.entries(contract.visual.surfaces)) {
        const bgCol = surfMap[primaryTheme];
        if (!bgCol) continue;
        const r = contrastRatio(effFg, bgCol.rgba);
        lines.push(`| \`bg-surface-${surfKey}\` | ${r}:1 | ${r >= minNormal ? "PASS" : "FAIL"} |`);
      }
    }
    return lines.join("\n");
  }

  const border =
    parseColorAlphaSuffix(base, "border-border-") ??
    parseColorAlphaSuffix(base, "ring-border-") ??
    parseColorAlphaSuffix(base, "divide-border-") ??
    parseColorAlphaSuffix(base, "outline-border-");
  if (border && Object.hasOwn(contract.visual.borders, border.key)) {
    const themeMap = contract.visual.borders[border.key]!;
    const lines = [`**kiku border: \`${border.key}\`**`];
    for (const [theme, col] of Object.entries(themeMap)) {
      lines.push(`- **${theme}**: \`${col.raw}\` (\`oklch(${col.oklch.slice(0, 3).join(" ")})\`)`);
    }
    return lines.join("\n");
  }

  if (base.startsWith("layer-")) {
    const layer = base.slice("layer-".length);
    const idx = contract.layers.order.indexOf(layer as never);
    if (idx !== -1) {
      return `**kiku layer: \`${layer}\`**\n- Stack order: ${idx + 1}/${contract.layers.order.length}\n- \`z-index: ${(idx + 1) * 10}\``;
    }
  }

  if (base.startsWith("motion-")) {
    const key = base.slice("motion-".length);
    const m = Object.hasOwn(contract.motion.tokens, key) ? contract.motion.tokens[key] : undefined;
    if (m) {
      return `**kiku motion: \`${key}\`**\n- Duration: \`${m.durationMs}ms\`\n- Easing: \`cubic-bezier(${m.easing.join(", ")})\`\n- Properties: \`${m.properties.join(", ")}\``;
    }
  }

  const roleKey = base.startsWith("k-") ? base.slice(2) : base;
  const recipe = Object.hasOwn(contract.roles, roleKey) ? contract.roles[roleKey] : undefined;
  if (recipe) {
    const lines = [
      `**kiku role: \`${roleKey}\`**`,
      `- Base: \`${recipe.base.join(" ")}\``,
      `- Owned properties: \`${recipe.ownedProperties.join(", ")}\``,
    ];
    if (recipe.variants) {
      for (const [vk, valMap] of Object.entries(recipe.variants)) {
        lines.push(`- Variant \`${vk}\`: \`${Object.keys(valMap).join(" | ")}\``);
      }
    }
    if (recipe.defaultVariants) {
      lines.push(
        `- Defaults: ${Object.entries(recipe.defaultVariants)
          .map(([k, v]) => `\`${k}=${v}\``)
          .join(", ")}`
      );
    }
    return lines.join("\n");
  }

  return null;
}

const PREFIXED_ENABLER_TOKENS = new Set([
  "inline-block",
  "flex",
  "grid",
  "relative",
]);

function buildCodeActions(
  doc: OpenDocument,
  diagnostics: readonly LspDiagnostic[],
  requestedRange: LspRange
): LspCodeAction[] {
  const actions: LspCodeAction[] = [];
  const lines = splitLspLines(doc.text);

  for (const diag of diagnostics) {
    if (!rangesOverlap(diag.range, requestedRange)) continue;
    const replacements = diag.data?.allowedReplacements;
    if (!replacements || replacements.length === 0) continue;

    const lineText = lines[diag.range.start.line] ?? "";
    const offending = diag.data?.offendingToken ?? null;

    let editRange = diag.range;
    let spanText = offending;
    if (offending) {
      const span = findTokenSpan(lineText, offending, diag.range.start.character);
      if (span) {
        editRange = {
          start: { line: diag.range.start.line, character: span.start },
          end: { line: diag.range.start.line, character: span.end },
        };
        spanText = lineText.slice(span.start, span.end);
      }
    }
    const variantPrefix =
      offending && spanText && spanText.endsWith(`:${offending}`)
        ? spanText.slice(0, spanText.length - offending.length)
        : "";

    replacements.forEach((rep, idx) => {
      const isPrefixEnabler =
        diag.code === "INVALID_CSS_INERT_PROP" && PREFIXED_ENABLER_TOKENS.has(rep.token) && offending;
      const replacementToken =
        variantPrefix && !rep.token.includes(":") ? `${variantPrefix}${rep.token}` : rep.token;
      const newText = isPrefixEnabler ? `${rep.token} ${spanText ?? offending}` : replacementToken;
      const titleSuffix = rep.ratio !== undefined ? ` (${rep.ratio}:1)` : "";
      actions.push({
        title: isPrefixEnabler
          ? `kiku: add "${rep.token}" before "${spanText ?? offending}"`
          : `kiku: replace with "${replacementToken}"${titleSuffix}`,
        kind: "quickfix",
        isPreferred: idx === 0,
        diagnostics: [diag],
        edit: {
          changes: {
            [doc.uri]: [{ range: editRange, newText }],
          },
        },
      });
    });
  }

  return actions;
}

/** Handle a single LSP JSON-RPC request or notification and return zero or more outgoing messages. */
export async function handleLspMessage(
  session: KikuLspSession,
  msg: LspMessage
): Promise<LspMessage[]> {
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string" ||
      (msg.id != null && typeof msg.id !== "string" && typeof msg.id !== "number")) {
    return [{ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } }];
  }
  try {
    return await dispatchLspMessage(session, msg);
  } catch (error) {
    return msg.id == null ? [] : [{ jsonrpc: "2.0", id: msg.id,
      error: { code: -32603, message: error instanceof Error ? error.message : "Internal error" } }];
  }
}

async function dispatchLspMessage(session: KikuLspSession, msg: LspMessage): Promise<LspMessage[]> {
  const id = msg.id ?? null;
  const method = msg.method ?? "";
  const params = msg.params ?? {};

  if (method === "initialize") {
    const rootUri = typeof params["rootUri"] === "string" ? params["rootUri"] : undefined;
    const rootPath = typeof params["rootPath"] === "string" ? params["rootPath"] : undefined;
    const root = uriToFilePath(rootUri);
    if (root) {
      session.cwd = root;
    } else if (rootPath) {
      session.cwd = resolve(rootPath);
    }
    return [
      {
        jsonrpc: "2.0",
        id,
        result: {
          serverInfo: { name: "kiku-lsp", version: KIKU_VERSION },
          capabilities: {
            textDocumentSync: {
              openClose: true,
              change: 1,
              save: { includeText: true },
            },
            completionProvider: {
              resolveProvider: false,
              triggerCharacters: ["-", ":", '"', "'", "/", " "],
            },
            hoverProvider: true,
            codeActionProvider: {
              codeActionKinds: ["quickfix"],
            },
            documentFormattingProvider: true,
          },
        },
      },
    ];
  }

  if (method === "initialized" || method === "exit") {
    return [];
  }

  if (method === "shutdown") {
    session.shutdownRequested = true;
    return [{ jsonrpc: "2.0", id, result: null }];
  }

  if (method === "textDocument/didOpen") {
    const td = params["textDocument"] as { uri?: string; text?: string; version?: number } | undefined;
    const filePath = uriToFilePath(td?.uri);
    if (!td?.uri || !filePath || typeof td.text !== "string") return [];
    const doc: OpenDocument = {
      uri: td.uri,
      filePath,
      text: td.text,
      version: td.version ?? 1,
    };
    session.documents.set(td.uri, doc);
    const diagnostics = await session.diagnoseDocument(doc);
    return [
      {
        jsonrpc: "2.0",
        method: "textDocument/publishDiagnostics",
        params: { uri: doc.uri, version: doc.version, diagnostics },
      },
    ];
  }

  if (method === "textDocument/didChange") {
    const td = params["textDocument"] as { uri?: string; version?: number } | undefined;
    const changes = params["contentChanges"] as ReadonlyArray<{ text?: string }> | undefined;
    const filePath = uriToFilePath(td?.uri);
    if (!td?.uri || !filePath || !Array.isArray(changes) || changes.length === 0) return [];
    const latestText = changes[changes.length - 1]?.text;
    if (typeof latestText !== "string") return [];
    const existing = session.documents.get(td.uri);
    const doc: OpenDocument = existing
      ? { ...existing, text: latestText, version: td.version ?? existing.version + 1 }
      : {
          uri: td.uri,
          filePath,
          text: latestText,
          version: td.version ?? 1,
        };
    session.documents.set(td.uri, doc);
    const diagnostics = await session.diagnoseDocument(doc);
    return [
      {
        jsonrpc: "2.0",
        method: "textDocument/publishDiagnostics",
        params: { uri: doc.uri, version: doc.version, diagnostics },
      },
    ];
  }

  if (method === "textDocument/didSave") {
    const td = params["textDocument"] as { uri?: string } | undefined;
    if (!td?.uri) return [];
    const filePath = uriToFilePath(td.uri);
    if (!filePath) return [];
    const savedText = typeof params["text"] === "string" ? params["text"] : undefined;
    const out: LspMessage[] = [];

    if (session.isContractInput(filePath)) {
      session.invalidateContract();
      for (const doc of session.documents.values()) {
        const diagnostics = await session.diagnoseDocument(doc);
        out.push({
          jsonrpc: "2.0",
          method: "textDocument/publishDiagnostics",
          params: { uri: doc.uri, version: doc.version, diagnostics },
        });
      }
      return out;
    }

    const doc = session.documents.get(td.uri);
    if (doc) {
      if (savedText !== undefined) doc.text = savedText;
      const diagnostics = await session.diagnoseDocument(doc);
      out.push({
        jsonrpc: "2.0",
        method: "textDocument/publishDiagnostics",
        params: { uri: doc.uri, version: doc.version, diagnostics },
      });
    }
    return out;
  }

  if (method === "textDocument/didClose") {
    const td = params["textDocument"] as { uri?: string } | undefined;
    if (!td?.uri) return [];
    session.documents.delete(td.uri);
    session.diagnosticsByUri.delete(td.uri);
    return [
      {
        jsonrpc: "2.0",
        method: "textDocument/publishDiagnostics",
        params: { uri: td.uri, diagnostics: [] },
      },
    ];
  }

  if (method === "textDocument/completion") {
    const td = params["textDocument"] as { uri?: string } | undefined;
    const position = params["position"] as LspPosition | undefined;
    if (!td?.uri || !validPosition(position)) {
      return [{ jsonrpc: "2.0", id, result: [] }];
    }
    const doc = session.documents.get(td.uri);
    if (!doc) return [{ jsonrpc: "2.0", id, result: [] }];
    const contract = await session.ensureContract();
    const items = buildCompletionItems(contract, doc.text, position);
    return [{ jsonrpc: "2.0", id, result: { isIncomplete: false, items } }];
  }

  if (method === "textDocument/hover") {
    const td = params["textDocument"] as { uri?: string } | undefined;
    const position = params["position"] as LspPosition | undefined;
    if (!td?.uri || !validPosition(position)) {
      return [{ jsonrpc: "2.0", id, result: null }];
    }
    const doc = session.documents.get(td.uri);
    if (!doc) return [{ jsonrpc: "2.0", id, result: null }];
    const found = extractTokenAtPosition(doc.text, position);
    if (!found) return [{ jsonrpc: "2.0", id, result: null }];
    const contract = await session.ensureContract();
    const md = buildHoverMarkdown(contract, found.token);
    if (!md) return [{ jsonrpc: "2.0", id, result: null }];
    return [
      {
        jsonrpc: "2.0",
        id,
        result: {
          contents: { kind: "markdown", value: md },
          range: found.range,
        },
      },
    ];
  }

  if (method === "textDocument/codeAction") {
    const td = params["textDocument"] as { uri?: string } | undefined;
    const range = params["range"] as LspRange | undefined;
    if (!td?.uri || !validPosition(range?.start) || !validPosition(range?.end)) return [{ jsonrpc: "2.0", id, result: [] }];
    const doc = session.documents.get(td.uri);
    const diags = session.diagnosticsByUri.get(td.uri) ?? [];
    if (!doc || diags.length === 0) return [{ jsonrpc: "2.0", id, result: [] }];
    const actions = buildCodeActions(doc, diags, range);
    return [{ jsonrpc: "2.0", id, result: actions }];
  }

  if (method === "textDocument/formatting") {
    const td = params["textDocument"] as { uri?: string } | undefined;
    if (!td?.uri) return [{ jsonrpc: "2.0", id, result: [] }];
    const doc = session.documents.get(td.uri);
    if (!doc) return [{ jsonrpc: "2.0", id, result: [] }];
    const formatted = formatSourceClasses(doc.text, doc.filePath);
    if (!formatted.changed) return [{ jsonrpc: "2.0", id, result: [] }];
    const lines = splitLspLines(doc.text);
    const lastLine = Math.max(0, lines.length - 1);
    const lastChar = (lines[lastLine] ?? "").length;
    return [
      {
        jsonrpc: "2.0",
        id,
        result: [
          {
            range: {
              start: { line: 0, character: 0 },
              end: { line: lastLine, character: lastChar },
            },
            newText: formatted.code,
          },
        ],
      },
    ];
  }

  if (msg.id !== undefined && msg.id !== null) {
    return [
      {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      },
    ];
  }
  return [];
}

/** Encode an LSP JSON-RPC payload with standard Content-Length framing. */
export function encodeLspMessage(msg: LspMessage): Buffer {
  const body = Buffer.from(JSON.stringify(msg), "utf8");
  const header = Buffer.from(`Content-Length: ${body.byteLength}\r\n\r\n`, "ascii");
  return Buffer.concat([header, body]);
}

const MAX_LSP_HEADER_BYTES = 16 * 1024;
const MAX_LSP_CONTENT_BYTES = 16 * 1024 * 1024;
const MAX_LSP_OVERFLOW_LINE_BYTES = 128;
const LSP_HEADER_END = Buffer.from("\r\n\r\n");
const LSP_CONTENT_LENGTH_LINE = /^content-length[ \t]*:[ \t]*(\d+)[ \t]*\r?$/i;

/** Incremental Content-Length stream parser supporting chunk splits and multi-byte UTF-8 payloads. */
export function createLspStreamParser(onMessage: (msg: LspMessage) => void): (chunk: Buffer) => void {
  const headerLine = Buffer.alloc(MAX_LSP_HEADER_BYTES + 1); // Allow the line's trailing CR.
  let headerBytes = 0;
  let headerOverflow = false;
  let delimiterBytes = 0;
  let lineBytes = 0;
  let lineLimit = headerLine.length;
  let contentLength: number | undefined;
  let remaining = 0;
  let body: Buffer | null = null;
  let bodyOffset = 0;

  return (chunk: Buffer) => {
    let offset = 0;
    while (offset < chunk.length) {
      if (remaining === 0) {
        const byte = chunk[offset++]!;
        if (!headerOverflow) {
          headerBytes++;
          headerOverflow = headerBytes > MAX_LSP_HEADER_BYTES + LSP_HEADER_END.length;
        }
        // Keep the first matching length, even when its line crosses the header limit.
        // Once beyond the limit, retain only short new lines to recover the body boundary.
        if (contentLength === undefined) {
          if (byte === 10) {
            if (lineBytes > 0 && lineBytes <= lineLimit) {
              const match = LSP_CONTENT_LENGTH_LINE.exec(headerLine.toString("latin1", 0, lineBytes));
              if (match) contentLength = Number(match[1]);
            }
            lineBytes = 0;
            if (headerBytes >= MAX_LSP_HEADER_BYTES) lineLimit = MAX_LSP_OVERFLOW_LINE_BYTES;
          } else if (lineBytes <= lineLimit) {
            if (lineBytes < lineLimit) headerLine[lineBytes] = byte;
            lineBytes++;
          }
        }
        delimiterBytes = byte === LSP_HEADER_END[delimiterBytes] ? delimiterBytes + 1 : byte === 13 ? 1 : 0;
        if (delimiterBytes < LSP_HEADER_END.length) continue;

        const length = contentLength;
        const accept = !headerOverflow;
        headerBytes = 0;
        headerOverflow = false;
        delimiterBytes = 0;
        lineBytes = 0;
        lineLimit = headerLine.length;
        contentLength = undefined;
        if (length === undefined || !Number.isSafeInteger(length) || length <= 0) continue;
        remaining = length;
        if (accept && length <= MAX_LSP_CONTENT_BYTES) body = Buffer.allocUnsafe(length);
        continue;
      }

      const consumed = Math.min(remaining, chunk.length - offset);
      if (body) {
        chunk.copy(body, bodyOffset, offset, offset + consumed);
        bodyOffset += consumed;
      }
      offset += consumed;
      remaining -= consumed;
      if (remaining !== 0 || !body) continue;

      const complete = body;
      body = null;
      bodyOffset = 0;
      try {
        onMessage(JSON.parse(complete.toString("utf8")) as LspMessage);
      } catch {
        // Ignore malformed JSON-RPC frame
      }
    }
  };
}

/** Start a Content-Length stdio LSP server until exit notification or stdin EOF. */
export async function startLspStdioServer(options: KikuLspSessionOptions = {}): Promise<void> {
  const session = new KikuLspSession(options);

  await new Promise<void>((resolveDone) => {
    const { stdin, stdout } = process;
    let queue = Promise.resolve();
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      stdin.off("data", onData);
      stdin.off("end", onEnd);
      stdin.off("error", finish);
      stdin.pause();
      stdin.unref?.();
      process.off("SIGINT", finish);
      process.off("SIGTERM", finish);
      // A pending write can still emit its error after shutdown starts.
      void queue.then(() => stdout.off("error", finish));
      resolveDone();
    };

    const feed = createLspStreamParser((msg) => {
      queue = queue.then(async () => {
        if (settled) return;
        if (msg?.jsonrpc === "2.0" && msg.method === "exit") {
          finish();
          return;
        }
        const replies = await handleLspMessage(session, msg);
        for (const reply of replies) {
          if (settled) return;
          const written = await new Promise<boolean>((resolveWrite) => {
            stdout.write(encodeLspMessage(reply), (error) => resolveWrite(!error));
          });
          if (!written) {
            finish();
            return;
          }
        }
      }).catch(finish);
    });

    const onData = (chunk: Buffer | string) => {
      stdin.pause();
      feed(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
      void queue.then(() => { if (!settled) stdin.resume(); });
    };
    const onEnd = () => { void queue.then(finish); };
    stdout.on("error", finish);
    stdin.on("error", finish);
    stdin.on("end", onEnd);
    process.once("SIGINT", finish);
    process.once("SIGTERM", finish);
    stdin.on("data", onData);
    stdin.resume();
  });
}

export function filePathToLspUri(filePath: string): string {
  return pathToFileURL(filePath).toString();
}
