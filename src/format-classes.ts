import { existsSync, realpathSync, readFileSync, writeFileSync } from "node:fs";
import { relative } from "node:path";
import { isWithin, sourceRoots } from "./source-walker.ts";
import ts from "typescript";
import { findTemplateSkippedSpans, isTemplateFile } from "./template-parser.ts";

export interface FormatSourceResult {
  readonly code: string;
  readonly changed: boolean;
  readonly formattedAttributes: number;
}

export interface FormatFilesResult {
  readonly write: boolean;
  readonly filesScanned: number;
  readonly filesChanged: number;
  readonly formattedAttributes: number;
  readonly changedFiles: readonly string[];
}

function splitClassTokens(raw: string): { variants: string[]; base: string } {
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
  return { variants: parts.slice(0, -1), base };
}

function resolveBaseLayerBucket(base: string): number {
  if (/^k-/.test(base)) return 0;
  if (
    /^(@container|block$|inline$|inline-block$|flex|inline-flex$|grid|inline-grid$|hidden$|columns-|col-|row-|auto-|items-|justify-|content-(start|center|between|around|evenly)$|place-|self-|order-|grow|shrink|basis-|gap)/.test(
      base
    )
  ) {
    return 1;
  }
  if (/^(static|relative|absolute|fixed|sticky|inset-|layer-|isolate$|-?(top|right|bottom|left|start|end)-)/.test(base)) {
    return 2;
  }
  if (/^(w-|h-|size-|min-|max-|aspect-|p-|px-|py-|pt-|pr-|pb-|pl-|ps-|pe-|m-|mx-|my-|mt-|mr-|mb-|ml-|ms-|me-|space-|scroll-)/.test(base)) {
    return 3;
  }
  if (/^(bg-|from-|via-|to-|border|divide-|rounded|shadow|ring|outline|accent-|caret-|fill-|stroke-)/.test(base)) {
    return 4;
  }
  if (
    /^(text-|font-|leading-|tracking-|uppercase$|capitalize$|italic$|underline|no-underline$|line-through$|decoration-|truncate$|line-clamp-|whitespace-|break-|hyphens-|tabular-nums$|antialiased$|list-)/.test(
      base
    )
  ) {
    return 5;
  }
  if (
    /^(motion-|transition|duration-|ease-|animate-|scale-|-?translate-|rotate-|opacity-|blur-|backdrop-|overflow-|overscroll-|snap-|scrollbar-|object-|cursor-|pointer-events-|select-|touch-|resize-|appearance-|sr-only$|not-sr-only$|view-transition-|content-empty$)/.test(
      base
    )
  ) {
    return 6;
  }
  return 7;
}

const VARIANT_ORDER: Readonly<Record<string, number>> = {
  sm: 10,
  md: 11,
  lg: 12,
  xl: 13,
  "2xl": 14,
  "@sm": 20,
  "@md": 21,
  "@lg": 22,
  "@xl": 23,
  before: 30,
  after: 31,
  placeholder: 32,
  selection: 33,
  hover: 40,
  "hover-device": 41,
  focus: 42,
  "focus-visible": 43,
  "focus-within": 44,
  active: 45,
  checked: 46,
  open: 50,
  starting: 51,
  "group-hover": 55,
  "group-focus-within": 56,
  "peer-focus": 57,
  "peer-checked": 58,
  first: 60,
  last: 61,
  "not-first": 62,
  "not-last": 63,
  even: 64,
  odd: 65,
  only: 66,
  empty: 67,
  disabled: 70,
  invalid: 71,
  inert: 72,
  light: 79,
  dark: 80,
  rtl: 81,
  ltr: 82,
  "motion-safe": 83,
  "motion-reduce": 84,
  "forced-colors": 85,
  print: 86,
};

function resolveVariantRank(variants: readonly string[]): number {
  const first = variants[0] ?? "";
  if (Object.hasOwn(VARIANT_ORDER, first)) return VARIANT_ORDER[first]!;
  if (first.startsWith("@")) {
    const bp = first.split("/")[0]!;
    if (Object.hasOwn(VARIANT_ORDER, bp)) return VARIANT_ORDER[bp]! + 0.5;
    return 25;
  }
  if (first.startsWith("aria-")) return 47;
  if (first.startsWith("data-")) return 48;
  if (first.startsWith("has-[")) return 53;
  return 75;
}

/** Locale-independent order, so `kiku fmt` gives the same output on every machine. */
function codeUnitCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Deterministically deduplicate and sort class tokens according to kiku's orthogonal 7-layer cascade. */
export function sortKikuClasses(input: string): string {
  const tokens = input.trim().split(/\s+/).filter(Boolean);
  if (tokens.length <= 1) return tokens[0] ?? "";

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const t of tokens) {
    if (!seen.has(t)) {
      seen.add(t);
      unique.push(t);
    }
  }

  const keyed = unique.map((tok) => {
    const { variants, base } = splitClassTokens(tok);
    const isUnsafe = base.startsWith("unsafe-");
    const groupOrder = isUnsafe ? 2 : variants.length > 0 ? 1 : 0;
    const variantRank = variants.length > 0 ? resolveVariantRank(variants) : 0;
    const variantStr = variants.join(":");
    const bucket = resolveBaseLayerBucket(base);
    return { tok, groupOrder, variantRank, variantStr, bucket };
  });

  keyed.sort((a, b) => {
    if (a.groupOrder !== b.groupOrder) return a.groupOrder - b.groupOrder;
    if (a.variantRank !== b.variantRank) return a.variantRank - b.variantRank;
    if (a.variantStr !== b.variantStr) return codeUnitCompare(a.variantStr, b.variantStr);
    if (a.bucket !== b.bucket) return a.bucket - b.bucket;
    return codeUnitCompare(a.tok, b.tok);
  });

  return keyed.map((k) => k.tok).join(" ");
}

function quoteLiteralWithOriginalStyle(
  originalSlice: string,
  sorted: string,
  isJsxAttributeLiteral = false
): string {
  const q = originalSlice[0] === "'" ? "'" : '"';
  if (isJsxAttributeLiteral) {
    // JSX attribute string literals do not interpret backslash escapes, so preserve backslashes verbatim.
    if (!sorted.includes(q)) return `${q}${sorted}${q}`;
    const alt = q === "'" ? '"' : "'";
    if (!sorted.includes(alt)) return `${alt}${sorted}${alt}`;
    return originalSlice;
  }
  if (q === "'") {
    return `'${sorted.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
  }
  return JSON.stringify(sorted);
}

interface TextReplacement {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

function consumeJsTemplateLiteral(code: string, start: number): number {
  const len = code.length;
  let i = start + 1;
  while (i < len) {
    const c = code[i]!;
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "`") return i + 1;
    if (c === "$" && code[i + 1] === "{") {
      i = consumeBalancedBraces(code, i + 1);
      continue;
    }
    i++;
  }
  return len;
}

function consumeBalancedBraces(code: string, start: number): number {
  const len = code.length;
  let i = start + 1;
  let depth = 1;
  while (i < len && depth > 0) {
    const c = code[i]!;
    if (c === '"' || c === "'") {
      const q = c;
      i++;
      while (i < len && code[i] !== q) {
        if (code[i] === "\\") i += 2;
        else i++;
      }
      if (i < len) i++;
      continue;
    }
    if (c === "`") {
      i = consumeJsTemplateLiteral(code, i);
      continue;
    }
    if (c === "/" && code[i + 1] === "/") {
      i += 2;
      while (i < len && code[i] !== "\n" && code[i] !== "\r") i++;
      continue;
    }
    if (c === "/" && code[i + 1] === "*") {
      const close = code.indexOf("*/", i + 2);
      i = close === -1 ? len : close + 2;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") depth--;
    i++;
  }
  return i;
}

function formatTemplateClasses(code: string, filePath: string): FormatSourceResult {
  const skipped = findTemplateSkippedSpans(code, filePath);
  const findSkippedEnd = (pos: number): number => {
    for (const s of skipped) {
      if (pos >= s.start && pos < s.end) return s.end;
    }
    return -1;
  };
  const edits: TextReplacement[] = [];
  const len = code.length;
  let i = 0;

  while (i < len) {
    const skipEnd = findSkippedEnd(i);
    if (skipEnd !== -1) {
      i = skipEnd;
      continue;
    }
    if (code[i] !== "<") {
      i++;
      continue;
    }
    // Opening tag name must start with ASCII letter
    if (i + 1 >= len || !/[a-zA-Z]/.test(code[i + 1]!)) {
      i++;
      continue;
    }
    i++; // past '<'
    while (i < len && /[a-zA-Z0-9_.:-]/.test(code[i]!)) i++;

    // Scan attributes inside this opening tag only, so `class=` inside another attribute's value is ignored.
    while (i < len) {
      while (i < len && /\s/.test(code[i]!)) i++;
      const innerSkip = findSkippedEnd(i);
      if (innerSkip !== -1) {
        i = innerSkip;
        break;
      }
      if (i >= len || code[i] === ">") {
        if (i < len) i++;
        break;
      }
      if (code[i] === "/" && code[i + 1] === ">") {
        i += 2;
        break;
      }
      // Astro/Svelte spread (`{...props}`) or shorthand (`{id}`) attribute expression
      if (code[i] === "{") {
        i = consumeBalancedBraces(code, i);
        continue;
      }
      const nameStart = i;
      while (i < len && !/[\s=/>{]/.test(code[i]!)) i++;
      const attrName = code.slice(nameStart, i);
      if (!attrName) {
        i++;
        continue;
      }
      while (i < len && /\s/.test(code[i]!)) i++;
      if (code[i] !== "=") continue;
      i++; // past '='
      while (i < len && /\s/.test(code[i]!)) i++;
      if (i >= len) break;

      const ch = code[i]!;
      if (ch === '"' || ch === "'") {
        const quote = ch;
        const valStart = i + 1;
        i++;
        while (i < len && code[i] !== quote) i++;
        const valEnd = i;
        if (i < len && code[i] === quote) i++;
        if (attrName === "class") {
          const rawVal = code.slice(valStart, valEnd);
          if (!/[{}<>]/.test(rawVal)) {
            const trimmed = rawVal.trim();
            if (trimmed) {
              const sorted = sortKikuClasses(trimmed);
              if (sorted !== rawVal) {
                edits.push({ start: valStart, end: valEnd, text: sorted });
              }
            }
          }
        }
      } else if (ch === "{") {
        i = consumeBalancedBraces(code, i);
      } else {
        while (i < len && !/[\s>]/.test(code[i]!) && !(code[i] === "/" && code[i + 1] === ">")) i++;
      }
    }
  }

  if (edits.length === 0) {
    return { code, changed: false, formattedAttributes: 0 };
  }
  edits.sort((a, b) => b.start - a.start);
  let out = code;
  for (const e of edits) {
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
  }
  return { code: out, changed: out !== code, formattedAttributes: edits.length };
}

/** Deterministically sort kiku utility/role classes in TSX/JSX/TS or HTML/Astro/Svelte/Vue source files. */
export function formatSourceClasses(code: string, filePath: string): FormatSourceResult {
  if (isTemplateFile(filePath)) {
    return formatTemplateClasses(code, filePath);
  }

  const sf = ts.createSourceFile(
    filePath,
    code,
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith(".tsx") || filePath.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );

  const edits: TextReplacement[] = [];

  const pushStringLiteralSort = (lit: ts.StringLiteral, isJsxAttributeLiteral = false) => {
    const raw = lit.text;
    if (!raw.trim()) return;
    const sorted = sortKikuClasses(raw);
    if (sorted === raw) return;
    const start = lit.getStart(sf);
    const end = lit.getEnd();
    edits.push({
      start,
      end,
      text: quoteLiteralWithOriginalStyle(code.slice(start, end), sorted, isJsxAttributeLiteral),
    });
  };

  const visit = (node: ts.Node) => {
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name)) {
      const name = node.name.text;
      if ((name === "className" || name === "class") && node.initializer) {
        if (ts.isStringLiteral(node.initializer)) {
          pushStringLiteralSort(node.initializer, true);
        } else if (
          ts.isJsxExpression(node.initializer) &&
          node.initializer.expression &&
          ts.isStringLiteral(node.initializer.expression)
        ) {
          pushStringLiteralSort(node.initializer.expression, false);
        }
      }
    }

    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "kiku"
    ) {
      for (const extra of node.arguments.slice(2)) {
        if (ts.isStringLiteral(extra)) {
          pushStringLiteralSort(extra);
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);

  if (edits.length === 0) {
    return { code, changed: false, formattedAttributes: 0 };
  }

  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let out = code;
  for (const e of edits) {
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
  }
  return { code: out, changed: out !== code, formattedAttributes: edits.length };
}

/** Format class attributes across source files (`--write` persists edits, otherwise dry check). */
export function formatFiles(options: {
  readonly files: readonly string[];
  readonly cwd: string;
  readonly write: boolean;
}): FormatFilesResult {
  const changedFiles: string[] = [];
  let formattedAttributes = 0;

  const targets = new Map<string, string>();
  if (options.write) {
    const roots = (sourceRoots(options.files) ?? [options.cwd]).filter(existsSync).map(path => realpathSync.native(path));
    for (const file of options.files) {
      if (!existsSync(file)) continue;
      const target = realpathSync.native(file);
      if (!roots.some(root => isWithin(root, target))) throw new Error("Refusing to format outside target: " + file);
      targets.set(file, target);
    }
  }
  for (const filePath of options.files) {
    const target = options.write ? targets.get(filePath) : filePath;
    if (!target || !existsSync(target)) continue;
    const src = readFileSync(target, "utf8");
    const res = formatSourceClasses(src, filePath);
    if (res.changed) {
      changedFiles.push(relative(options.cwd, filePath) || filePath);
      formattedAttributes += res.formattedAttributes;
      if (options.write) {
        writeFileSync(target, res.code);
      }
    }
  }

  return {
    write: options.write,
    filesScanned: options.files.length,
    filesChanged: changedFiles.length,
    formattedAttributes,
    changedFiles,
  };
}
