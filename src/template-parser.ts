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

function computeLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") starts.push(i + 1);
  }
  return starts;
}

function offsetToLineCol(lineStarts: readonly number[], offset: number): { line: number; col: number } {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid]! <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  const lineIdx = Math.max(0, lo - 1);
  return {
    line: lineIdx + 1,
    col: offset - lineStarts[lineIdx]! + 1,
  };
}

function maskPreservingNewlines(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    out += text[i] === "\n" ? "\n" : " ";
  }
  return out;
}

function preprocessTemplate(sourceText: string, filePath: string): string {
  let out = sourceText;
  if (filePath.toLowerCase().endsWith(".astro")) {
    out = out.replace(/^\s*---[\s\S]*?---/, (m) => maskPreservingNewlines(m));
  }
  out = out.replace(/<!--[\s\S]*?-->/g, (m) => maskPreservingNewlines(m));
  out = out.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, (m) =>
    maskPreservingNewlines(m)
  );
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
  const lineStarts = computeLineStarts(cleaned);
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

    const { line, col } = offsetToLineCol(lineStarts, tagStart);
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
