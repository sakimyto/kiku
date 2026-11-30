import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { relative } from "node:path";
import { isTemplateFile } from "./template-parser.ts";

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

const VARIANT_ORDER: Readonly<Record<string, number>> = {
  sm: 10, md: 11, lg: 12, xl: 13, "2xl": 14,
  "@sm": 20, "@md": 21, "@lg": 22, "@xl": 23,
  before: 30, after: 31, placeholder: 32, selection: 33,
  hover: 40, "hover-device": 41, focus: 42, "focus-visible": 43, "focus-within": 44, active: 45, checked: 46,
  open: 50, starting: 51, "group-hover": 55, "group-focus-within": 56, "peer-focus": 57, "peer-checked": 58,
  first: 60, last: 61, "not-first": 62, "not-last": 63, even: 64, odd: 65, only: 66, empty: 67,
  disabled: 70, invalid: 71, inert: 72,
  light: 79, dark: 80, rtl: 81, ltr: 82, "motion-safe": 83, "motion-reduce": 84, "forced-colors": 85, print: 86,
};

const BUCKET_RE: readonly RegExp[] = [
  /^k-/,
  /^(@container|block$|inline$|inline-block$|flex|inline-flex$|grid|inline-grid$|hidden$|columns-|col-|row-|auto-|items-|justify-|content-(start|center|between|around|evenly)$|place-|self-|order-|grow|shrink|basis-|gap)/,
  /^(static|relative|absolute|fixed|sticky|inset-|layer-|isolate$|-?(top|right|bottom|left|start|end)-)/,
  /^(w-|h-|size-|min-|max-|aspect-|p-|px-|py-|pt-|pr-|pb-|pl-|ps-|pe-|m-|mx-|my-|mt-|mr-|mb-|ml-|ms-|me-|space-|scroll-)/,
  /^(bg-|from-|via-|to-|border|divide-|rounded|shadow|ring|outline|accent-|caret-|fill-|stroke-)/,
  /^(text-|font-|leading-|tracking-|uppercase$|capitalize$|italic$|underline|no-underline$|line-through$|decoration-|truncate$|line-clamp-|whitespace-|break-|hyphens-|tabular-nums$|antialiased$|list-)/,
  /^(motion-|transition|duration-|ease-|animate-|scale-|-?translate-|rotate-|opacity-|blur-|backdrop-|overflow-|overscroll-|snap-|scrollbar-|object-|cursor-|pointer-events-|select-|touch-|resize-|appearance-|sr-only$|not-sr-only$|view-transition-|content-empty$)/,
];

const asciiCmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function splitClassTokens(raw: string): { variants: string[]; base: string } {
  const colonIdx = raw.indexOf(":");
  if (colonIdx === -1) return { variants: [], base: raw };
  const parts: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c === 91 /* '[' */) depth++;
    else if (c === 93 /* ']' */ && depth > 0) depth--;
    else if (c === 58 /* ':' */ && depth === 0) {
      parts.push(raw.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(raw.slice(start));
  return { variants: parts.slice(0, -1), base: parts[parts.length - 1] ?? raw };
}

function resolveBucket(base: string): number {
  for (let i = 0; i < BUCKET_RE.length; i++) if (BUCKET_RE[i]!.test(base)) return i;
  return 7;
}

function resolveVariantRank(first: string): number {
  const exact = VARIANT_ORDER[first];
  if (exact !== undefined) return exact;
  if (first.charCodeAt(0) === 64 /* '@' */) {
    const bp = first.split("/")[0]!;
    return bp in VARIANT_ORDER ? VARIANT_ORDER[bp]! + 0.5 : 25;
  }
  if (first.startsWith("aria-")) return 47;
  if (first.startsWith("data-")) return 48;
  if (first.startsWith("has-[")) return 53;
  return 75;
}

const SORT_CACHE = new Map<string, string>();
const MAX_SORT_CACHE = 4096;

/** Deterministically deduplicate and sort class tokens according to kiku's orthogonal 7-layer cascade. */
export function sortKikuClasses(input: string): string {
  const cached = SORT_CACHE.get(input);
  if (cached !== undefined) return cached;

  const trimmed = input.trim();
  if (!trimmed) return "";
  if (trimmed.indexOf(" ") === -1 && trimmed.indexOf("\t") === -1 && trimmed.indexOf("\n") === -1) {
    return trimmed;
  }

  const tokens = trimmed.split(/\s+/);
  const seen = new Set<string>();
  const keyed: Array<{ tok: string; g: number; vr: number; vs: string; b: number }> = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (!tok || seen.has(tok)) continue;
    seen.add(tok);
    const { variants, base } = splitClassTokens(tok);
    const hasVar = variants.length > 0;
    keyed.push({
      tok,
      g: base.startsWith("unsafe-") ? 2 : hasVar ? 1 : 0,
      vr: hasVar ? resolveVariantRank(variants[0]!) : 0,
      vs: hasVar ? variants.join(":") : "",
      b: resolveBucket(base),
    });
  }

  keyed.sort((a, b) =>
    a.g - b.g || a.vr - b.vr || asciiCmp(a.vs, b.vs) || a.b - b.b || asciiCmp(a.tok, b.tok)
  );
  const out = keyed.map((k) => k.tok).join(" ");
  if (SORT_CACHE.size >= MAX_SORT_CACHE) SORT_CACHE.clear();
  SORT_CACHE.set(input, out);
  return out;
}

const quoteLike = (orig: string, sorted: string): string =>
  orig.charCodeAt(0) === 39 ? `'${sorted.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'` : JSON.stringify(sorted);

function applyEdits(code: string, edits: Array<{ start: number; end: number; text: string }>): FormatSourceResult {
  if (edits.length === 0) return { code, changed: false, formattedAttributes: 0 };
  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let out = code;
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return { code: out, changed: out !== code, formattedAttributes: edits.length };
}

function formatTemplateClasses(code: string, filePath: string): FormatSourceResult {
  const spans: Array<[number, number]> = [];
  if (filePath.toLowerCase().endsWith(".astro")) {
    const fm = code.match(/^\s*---[\s\S]*?---/);
    if (fm && fm.index !== undefined) spans.push([fm.index, fm.index + fm[0].length]);
  }
  const blockRe = /<script\b[^>]*>[\s\S]*?<\/script\s*>|<style\b[^>]*>[\s\S]*?<\/style\s*>|<!--[\s\S]*?-->/gi;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(code)) !== null) spans.push([m.index, m.index + m[0].length]);
  const edits: Array<{ start: number; end: number; text: string }> = [];
  const attrRe = /(?:^|[\s<])class\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  while ((m = attrRe.exec(code)) !== null) {
    if (spans.some(([s, e]) => m!.index >= s && m!.index < e)) continue;
    const rawVal = m[1] ?? m[2];
    if (!rawVal || /[{}<>]/.test(rawVal)) continue;
    const sorted = sortKikuClasses(rawVal);
    if (sorted === rawVal) continue;
    const q = m[1] !== undefined ? '"' : "'";
    const start = m.index + m[0].indexOf(q) + 1;
    edits.push({ start, end: start + rawVal.length, text: sorted });
  }
  return applyEdits(code, edits);
}

/** Zero-TS-parser fast scanner for TSX/JSX/TS className/class literals and kiku() extra class args. */
export function formatSourceClasses(code: string, filePath: string): FormatSourceResult {
  if (isTemplateFile(filePath)) return formatTemplateClasses(code, filePath);
  if (!code.includes("className") && !code.includes("class=") && !code.includes("kiku(")) {
    return { code, changed: false, formattedAttributes: 0 };
  }

  const edits: Array<{ start: number; end: number; text: string }> = [];
  const n = code.length;
  const isIdent = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95 || c === 36;
  const skipWs = (p: number) => { while (p < n && (code.charCodeAt(p) <= 32)) p++; return p; };
  const readStr = (p: number): { end: number; val: string } | null => {
    const q = code.charCodeAt(p);
    if (q !== 34 && q !== 39) return null;
    let j = p + 1;
    let esc = false;
    while (j < n) {
      const c = code.charCodeAt(j);
      if (esc) { esc = false; j++; continue; }
      if (c === 92) { esc = true; j++; continue; }
      if (c === q) return { end: j + 1, val: code.slice(p + 1, j) };
      if (c === 10 || c === 13) return null;
      j++;
    }
    return null;
  };
  const pushLit = (start: number, end: number, val: string) => {
    if (!val.trim() || val.includes("\\")) return;
    const sorted = sortKikuClasses(val);
    if (sorted !== val) edits.push({ start, end, text: quoteLike(code.slice(start, end), sorted) });
  };

  let i = 0;
  while (i < n) {
    const c = code.charCodeAt(i);
    // Skip comments
    if (c === 47 && i + 1 < n) {
      const next = code.charCodeAt(i + 1);
      if (next === 47) { i = code.indexOf("\n", i + 2); if (i === -1) break; i++; continue; }
      if (next === 42) { i = code.indexOf("*/", i + 2); if (i === -1) break; i += 2; continue; }
    }
    // Skip standalone strings / templates (avoid matching inside string literals)
    if (c === 34 || c === 39) {
      const s = readStr(i);
      i = s ? s.end : i + 1;
      continue;
    }
    if (c === 96) {
      i++;
      while (i < n) {
        const tc = code.charCodeAt(i);
        if (tc === 92) { i += 2; continue; }
        if (tc === 96) { i++; break; }
        i++;
      }
      continue;
    }

    // Match className= or class=
    if (c === 99 /* 'c' */ && (i === 0 || !isIdent(code.charCodeAt(i - 1)))) {
      let kwLen = 0;
      if (code.startsWith("className", i) && !isIdent(code.charCodeAt(i + 9))) kwLen = 9;
      else if (code.startsWith("class", i) && !isIdent(code.charCodeAt(i + 5))) kwLen = 5;
      if (kwLen > 0) {
        let p = skipWs(i + kwLen);
        if (code.charCodeAt(p) === 61 /* '=' */) {
          p = skipWs(p + 1);
          const direct = readStr(p);
          if (direct) { pushLit(p, direct.end, direct.val); i = direct.end; continue; }
          if (code.charCodeAt(p) === 123 /* '{' */) {
            const inner = skipWs(p + 1);
            const lit = readStr(inner);
            if (lit && code.charCodeAt(skipWs(lit.end)) === 125 /* '}' */) {
              pushLit(inner, lit.end, lit.val);
              i = skipWs(lit.end) + 1;
              continue;
            }
          }
        }
      }
    }

    // Match kiku("role", variants, "extra1", "extra2")
    if (c === 107 /* 'k' */ && code.startsWith("kiku", i) && (i === 0 || !isIdent(code.charCodeAt(i - 1))) && !isIdent(code.charCodeAt(i + 4))) {
      let p = skipWs(i + 4);
      if (code.charCodeAt(p) === 40 /* '(' */) {
        p++;
        let depth = 1, argIdx = 0;
        let argStart = skipWs(p);
        while (p < n && depth > 0) {
          const ch = code.charCodeAt(p);
          if (ch === 34 || ch === 39) {
            const s = readStr(p);
            if (s) {
              if (depth === 1 && argIdx >= 2 && p === argStart) {
                const after = skipWs(s.end);
                if (code.charCodeAt(after) === 44 || code.charCodeAt(after) === 41) pushLit(p, s.end, s.val);
              }
              p = s.end;
              continue;
            }
          }
          if (ch === 40 || ch === 123 || ch === 91) depth++;
          else if (ch === 41 || ch === 125 || ch === 93) depth--;
          else if (ch === 44 && depth === 1) { argIdx++; argStart = skipWs(p + 1); }
          p++;
        }
        i = p;
        continue;
      }
    }
    i++;
  }

  return applyEdits(code, edits);
}

/** Format class attributes across source files (`--write` persists edits, otherwise dry check). */
export function formatFiles(options: {
  readonly files: readonly string[];
  readonly cwd: string;
  readonly write: boolean;
}): FormatFilesResult {
  const changedFiles: string[] = [];
  let formattedAttributes = 0;
  for (const filePath of options.files) {
    if (!existsSync(filePath)) continue;
    const res = formatSourceClasses(readFileSync(filePath, "utf8"), filePath);
    if (res.changed) {
      changedFiles.push(relative(options.cwd, filePath) || filePath);
      formattedAttributes += res.formattedAttributes;
      if (options.write) writeFileSync(filePath, res.code);
    }
  }
  return { write: options.write, filesScanned: options.files.length, filesChanged: changedFiles.length, formattedAttributes, changedFiles };
}
