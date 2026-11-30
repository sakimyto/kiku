import { buildLineStarts, offsetToLineCol } from "./jsx-scanner.ts";

export interface TemplateElementNode {
  readonly tag: string;
  readonly line: number;
  readonly col: number;
  readonly attrs: ReadonlyMap<string, string | true>;
  readonly classes: readonly string[];
  readonly children: TemplateElementNode[];
}

export interface ParsedTemplateResult {
  readonly roots: readonly TemplateElementNode[];
  readonly allUtilities: readonly string[];
  readonly usedElements: readonly string[];
}

const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);

export function isTemplateFile(filePath: string): boolean {
  return /\.(html|htm|astro|svelte|vue)$/i.test(filePath);
}

const maskNewlines = (text: string): string => text.replace(/[^\n]/g, " ");

function preprocessTemplate(sourceText: string, filePath: string): string {
  let out = sourceText;
  if (filePath.toLowerCase().endsWith(".astro")) out = out.replace(/^\s*---[\s\S]*?---/, maskNewlines);
  return out
    .replace(/<!--[\s\S]*?-->/g, maskNewlines)
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, maskNewlines);
}

function extractQuotedLiterals(expr: string): string[] {
  const out: string[] = [];
  const re = /(["'`])((?:\\.|(?!\1)[\s\S])*?)\1/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(expr)) !== null) {
    for (const cls of m[2]!.replace(/\$\{[\s\S]*?\}/g, " ").split(/\s+/)) if (cls) out.push(cls);
  }
  return out;
}

function parseAttributes(rawAttrs: string): { attrs: Map<string, string | true>; classes: string[] } {
  const attrs = new Map<string, string | true>();
  const classes: string[] = [];
  const len = rawAttrs.length;
  let i = 0;

  while (i < len) {
    while (i < len && /\s/.test(rawAttrs[i]!)) i++;
    if (i >= len) break;
    const ns = i;
    while (i < len && !/[\s=/>]/.test(rawAttrs[i]!)) i++;
    const name = rawAttrs.slice(ns, i);
    if (!name) { i++; continue; }
    while (i < len && /\s/.test(rawAttrs[i]!)) i++;
    if (rawAttrs[i] !== "=") { attrs.set(name, true); continue; }
    i++;
    while (i < len && /\s/.test(rawAttrs[i]!)) i++;

    let rawValue = "";
    const ch = rawAttrs[i];
    if (ch === '"' || ch === "'") {
      const vs = ++i;
      while (i < len && rawAttrs[i] !== ch) i++;
      rawValue = rawAttrs.slice(vs, i);
      if (i < len && rawAttrs[i] === ch) i++;
    } else if (ch === "{") {
      let depth = 0;
      const vs = i;
      while (i < len) {
        const c = rawAttrs[i]!;
        if (c === '"' || c === "'") {
          i++;
          while (i < len && rawAttrs[i] !== c) i += rawAttrs[i] === "\\" ? 2 : 1;
        } else if (c === "{") depth++;
        else if (c === "}" && --depth === 0) { i++; break; }
        i++;
      }
      rawValue = rawAttrs.slice(vs, i);
    } else {
      const vs = i;
      while (i < len && !/[\s/>]/.test(rawAttrs[i]!)) i++;
      rawValue = rawAttrs.slice(vs, i);
    }

    attrs.set(name, rawValue);
    if (name === "class") {
      if (rawValue.includes("{") && rawValue.includes("}")) {
        for (const cls of rawValue.replace(/\{[\s\S]*?\}/g, " ").split(/\s+/)) if (cls) classes.push(cls);
        classes.push(...extractQuotedLiterals(rawValue));
      } else {
        for (const cls of rawValue.split(/\s+/)) if (cls) classes.push(cls);
      }
    } else if (name === ":class" || name === "v-bind:class" || name === "class:list") {
      classes.push(...extractQuotedLiterals(rawValue));
    }
  }
  return { attrs, classes };
}

/** Parse `.html`, `.htm`, `.astro`, `.svelte`, and `.vue` templates with accurate 1-based line/col tracking. */
export function parseTemplateFile(sourceText: string, filePath: string): ParsedTemplateResult {
  const cleaned = preprocessTemplate(sourceText, filePath);
  const lineStarts = buildLineStarts(cleaned);
  const roots: TemplateElementNode[] = [];
  const stack: TemplateElementNode[] = [];
  const allUtilitiesSet = new Set<string>();
  const usedElementsSet = new Set<string>();

  const len = cleaned.length;
  let i = 0;
  while (i < len) {
    if (cleaned.charCodeAt(i) !== 60) { i++; continue; }
    const next = cleaned[i + 1];
    if (!next || next === "!" || next === "?") { i++; continue; }

    const tagStart = i++;
    const isClosing = cleaned[i] === "/";
    if (isClosing) i++;
    const ns = i;
    while (i < len && /[a-zA-Z0-9_.:-]/.test(cleaned[i]!)) i++;
    const tag = cleaned.slice(ns, i);
    if (!tag) continue;

    let braceDepth = 0;
    let inQuote: string | null = null;
    const attrStart = i;
    while (i < len) {
      const ch = cleaned[i]!;
      if (inQuote) {
        if (ch === "\\" && i + 1 < len) { i += 2; continue; }
        if (ch === inQuote) inQuote = null;
      } else {
        if (ch === '"' || ch === "'") inQuote = ch;
        else if (ch === "{") braceDepth++;
        else if (ch === "}" && braceDepth > 0) braceDepth--;
        else if (ch === ">" && braceDepth === 0) break;
      }
      i++;
    }
    if (i >= len) break;
    const rawInside = cleaned.slice(attrStart, i++);
    const lowerTag = tag.toLowerCase();

    if (isClosing) {
      for (let s = stack.length - 1; s >= 0; s--) {
        if (stack[s]!.tag.toLowerCase() === lowerTag) { stack.length = s; break; }
      }
      continue;
    }

    const trimmed = rawInside.trimEnd();
    const selfClosing = trimmed.endsWith("/") || VOID_TAGS.has(lowerTag);
    const { attrs, classes } = parseAttributes(trimmed.endsWith("/") ? trimmed.slice(0, -1) : rawInside);
    for (const cls of classes) allUtilitiesSet.add(cls);
    if (lowerTag.includes("-")) usedElementsSet.add(lowerTag);

    const { line, col } = offsetToLineCol(lineStarts, tagStart);
    const node: TemplateElementNode = { tag, line, col, attrs, classes, children: [] };
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(node); else roots.push(node);
    if (!selfClosing) stack.push(node);
  }

  return { roots, allUtilities: Array.from(allUtilitiesSet), usedElements: Array.from(usedElementsSet) };
}
