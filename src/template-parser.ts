import { computeLspLineStarts, offsetToLspLineCol } from "./line-col.ts";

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
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

export function isTemplateFile(filePath: string): boolean {
  return /\.(html|htm|astro|svelte|vue)$/i.test(filePath);
}

function maskPreservingNewlines(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    out += ch === "\n" || ch === "\r" ? ch : " ";
  }
  return out;
}

function scanBalancedBraces(text: string, start: number): number {
  const len = text.length;
  let i = start + 1;
  let depth = 1;
  while (i < len && depth > 0) {
    const c = text[i]!;
    if (c === '"' || c === "'") {
      const q = c;
      i++;
      while (i < len && text[i] !== q) {
        if (text[i] === "\\") i += 2;
        else i++;
      }
      if (i < len) i++;
      continue;
    }
    if (c === "`") {
      i++;
      while (i < len) {
        if (text[i] === "\\") {
          i += 2;
          continue;
        }
        if (text[i] === "`") {
          i++;
          break;
        }
        if (text[i] === "$" && text[i + 1] === "{") {
          i = scanBalancedBraces(text, i + 1);
          continue;
        }
        i++;
      }
      continue;
    }
    if (c === "/" && text[i + 1] === "/") {
      i += 2;
      while (i < len && text[i] !== "\n" && text[i] !== "\r") i++;
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      i = close === -1 ? len : close + 2;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") depth--;
    i++;
  }
  return i;
}

/**
 * Find non-markup spans (Astro frontmatter, HTML comments, `<script>`/`<style>` raw-text blocks)
 * in a single left-to-right pass while respecting quoted tag attributes and avoiding custom elements
 * like `<style-guide>` or `<script-loader>`.
 */
export function findTemplateSkippedSpans(
  sourceText: string,
  filePath: string
): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  const len = sourceText.length;
  let i = 0;

  if (filePath.toLowerCase().endsWith(".astro")) {
    const fm = sourceText.match(/^\s*---[\s\S]*?---/);
    if (fm && fm.index !== undefined) {
      spans.push({ start: fm.index, end: fm.index + fm[0].length });
      i = fm.index + fm[0].length;
    }
  }

  while (i < len) {
    if (sourceText.startsWith("<!--", i)) {
      const close = sourceText.indexOf("-->", i + 4);
      const end = close === -1 ? len : close + 3;
      spans.push({ start: i, end });
      i = end;
      continue;
    }

    if (sourceText[i] === "<" && i + 1 < len && /[a-zA-Z]/.test(sourceText[i + 1]!)) {
      const tagStart = i;
      let j = i + 1;
      while (j < len && /[a-zA-Z0-9_.:-]/.test(sourceText[j]!)) j++;
      const tagName = sourceText.slice(i + 1, j).toLowerCase();

      // Advance to the end of this opening tag, respecting quoted attributes and `{...}` expressions.
      let selfClosing = false;
      while (j < len) {
        const ch = sourceText[j]!;
        if (ch === '"' || ch === "'") {
          const q = ch;
          j++;
          while (j < len && sourceText[j] !== q) j++;
          if (j < len) j++;
          continue;
        }
        if (ch === "{") {
          j = scanBalancedBraces(sourceText, j);
          continue;
        }
        if (ch === "/" && sourceText[j + 1] === ">") {
          selfClosing = true;
          j += 2;
          break;
        }
        if (ch === ">") {
          j++;
          break;
        }
        j++;
      }

      if ((tagName === "script" || tagName === "style") && !selfClosing) {
        const closeRe = new RegExp(`<\\/${tagName}\\s*>`, "gi");
        closeRe.lastIndex = j;
        const closeMatch = closeRe.exec(sourceText);
        const end = closeMatch ? closeMatch.index + closeMatch[0].length : len;
        spans.push({ start: tagStart, end });
        i = end;
        continue;
      }

      i = j;
      continue;
    }

    i++;
  }

  return spans;
}

function preprocessTemplate(sourceText: string, filePath: string): string {
  const spans = findTemplateSkippedSpans(sourceText, filePath);
  if (spans.length === 0) return sourceText;
  let out = "";
  let cursor = 0;
  for (const s of spans) {
    if (s.start > cursor) out += sourceText.slice(cursor, s.start);
    out += maskPreservingNewlines(sourceText.slice(s.start, s.end));
    cursor = s.end;
  }
  if (cursor < sourceText.length) out += sourceText.slice(cursor);
  return out;
}

function extractQuotedLiterals(expr: string): string[] {
  const out: string[] = [];
  const regex = /(["'`])((?:\\.|(?!\1)[\s\S])*?)\1/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(expr)) !== null) {
    const raw = m[2]!.replace(/\$\{[\s\S]*?\}/g, " ");
    for (const cls of raw.split(/\s+/).filter(Boolean)) {
      out.push(cls);
    }
  }
  return out;
}

function parseAttributes(rawAttrs: string): {
  attrs: Map<string, string | true>;
  classes: string[];
} {
  const attrs = new Map<string, string | true>();
  const classes: string[] = [];
  const len = rawAttrs.length;
  let i = 0;

  while (i < len) {
    while (i < len && /\s/.test(rawAttrs[i]!)) i++;
    if (i >= len) break;

    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(rawAttrs[i]!)) i++;
    const name = rawAttrs.slice(nameStart, i);
    if (!name) {
      i++;
      continue;
    }

    while (i < len && /\s/.test(rawAttrs[i]!)) i++;
    if (rawAttrs[i] !== "=") {
      attrs.set(name, true);
      continue;
    }

    i++; // skip '='
    while (i < len && /\s/.test(rawAttrs[i]!)) i++;

    let rawValue = "";
    const ch = rawAttrs[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      const valStart = i;
      while (i < len && rawAttrs[i] !== quote) i++;
      rawValue = rawAttrs.slice(valStart, i);
      if (i < len && rawAttrs[i] === quote) i++;
    } else if (ch === "{") {
      let depth = 0;
      const valStart = i;
      while (i < len) {
        const c = rawAttrs[i]!;
        if (c === '"' || c === "'") {
          const q = c;
          i++;
          while (i < len && rawAttrs[i] !== q) {
            if (rawAttrs[i] === "\\") i += 2;
            else i++;
          }
        } else if (c === "{") {
          depth++;
        } else if (c === "}") {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
        i++;
      }
      rawValue = rawAttrs.slice(valStart, i);
    } else {
      const valStart = i;
      while (i < len && !/[\s/>]/.test(rawAttrs[i]!)) i++;
      rawValue = rawAttrs.slice(valStart, i);
    }

    attrs.set(name, rawValue);

    if (name === "class") {
      const hasTemplateBraces = rawValue.includes("{") && rawValue.includes("}");
      if (hasTemplateBraces) {
        const staticPart = rawValue.replace(/\{[\s\S]*?\}/g, " ");
        for (const cls of staticPart.split(/\s+/).filter(Boolean)) classes.push(cls);
        classes.push(...extractQuotedLiterals(rawValue));
      } else {
        for (const cls of rawValue.split(/\s+/).filter(Boolean)) classes.push(cls);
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
  const lineStarts = computeLspLineStarts(cleaned);
  const roots: TemplateElementNode[] = [];
  const stack: TemplateElementNode[] = [];
  const allUtilitiesSet = new Set<string>();
  const usedElementsSet = new Set<string>();

  const len = cleaned.length;
  let i = 0;

  while (i < len) {
    if (cleaned[i] !== "<") {
      i++;
      continue;
    }

    const next = cleaned[i + 1];
    if (!next || next === "!" || next === "?") {
      i++;
      continue;
    }

    const tagStart = i;
    i++; // past '<'

    const isClosing = cleaned[i] === "/";
    if (isClosing) i++;

    const nameStart = i;
    if (i >= len || !/[a-zA-Z]/.test(cleaned[i]!)) continue;
    while (i < len && /[a-zA-Z0-9_.:-]/.test(cleaned[i]!)) i++;
    const tag = cleaned.slice(nameStart, i);
    if (!tag) continue;

    // Scan forward until matching '>' outside quotes and { ... } expressions
    let braceDepth = 0;
    let inQuote: string | null = null;
    const attrStart = i;
    while (i < len) {
      const ch = cleaned[i]!;
      if (inQuote) {
        if (ch === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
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
    const rawInside = cleaned.slice(attrStart, i);
    i++; // consume '>'

    const lowerTag = tag.toLowerCase();
    if (isClosing) {
      for (let s = stack.length - 1; s >= 0; s--) {
        if (stack[s]!.tag.toLowerCase() === lowerTag) {
          stack.length = s;
          break;
        }
      }
      continue;
    }

    const selfClosing = rawInside.trimEnd().endsWith("/") || VOID_TAGS.has(lowerTag);
    const attrSlice = rawInside.trimEnd().endsWith("/")
      ? rawInside.trimEnd().slice(0, -1)
      : rawInside;

    const { attrs, classes } = parseAttributes(attrSlice);
    for (const cls of classes) allUtilitiesSet.add(cls);
    if (lowerTag.includes("-")) usedElementsSet.add(lowerTag);

    const { line, col } = offsetToLspLineCol(lineStarts, tagStart);
    const node: TemplateElementNode = {
      tag,
      line,
      col,
      attrs,
      classes,
      children: [],
    };

    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(node);
    else roots.push(node);

    if (!selfClosing) {
      stack.push(node);
    }
  }

  return {
    roots,
    allUtilities: Array.from(allUtilitiesSet),
    usedElements: Array.from(usedElementsSet),
  };
}
