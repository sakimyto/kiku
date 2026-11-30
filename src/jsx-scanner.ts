export interface FastJsxAttr {
  readonly name: string;
  readonly kind: "bool" | "str" | "expr";
  readonly value: string;
}

export interface FastJsxNode {
  readonly tag: string;
  readonly tagStart: number;
  readonly tagEnd: number;
  readonly line: number;
  readonly col: number;
  readonly attrs: ReadonlyMap<string, FastJsxAttr>;
  readonly children: FastJsxNode[];
}

export interface FastKikuCall {
  readonly start: number;
  readonly end: number;
  readonly role: string;
  readonly variants: Record<string, string>;
  readonly extras: string[];
}

export interface FastScanResult {
  readonly roots: readonly FastJsxNode[];
  readonly kikuCalls: readonly FastKikuCall[];
}

export interface FastExtractedClasses {
  readonly classes: string[];
  readonly conditionalClasses: Set<string>;
  readonly hasDynamicClasses: boolean;
  readonly roleCall?: { readonly role: string; readonly variantsList: Record<string, string>[]; readonly extraClasses: string[] };
}

const JSX_PREV_KW = new Set(["return", "yield", "await", "typeof", "void", "case", "throw", "else", "do", "in", "of", "export", "default"]);
const CLASS_HELPERS = new Set(["cn", "clsx", "cx", "twMerge", "classNames", "classnames"]);

const isIdentStart = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
const isIdentPart = (c: number) => isIdentStart(c) || (c >= 48 && c <= 57);
const isTagPart = (c: number) => isIdentPart(c) || c === 45 || c === 46 || c === 58;
const isWs = (c: number) => c === 32 || c === 9 || c === 10 || c === 13;

export function buildLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

export function offsetToLineCol(starts: readonly number[], offset: number): { line: number; col: number } {
  let lo = 0, hi = starts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid]! <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  const idx = Math.max(0, lo - 1);
  return { line: idx + 1, col: offset - starts[idx]! + 1 };
}

function skipComment(code: string, i: number): number {
  const n = code.length, c1 = code.charCodeAt(i + 1);
  if (c1 === 47) { i += 2; while (i < n && code.charCodeAt(i) !== 10) i++; return i; }
  if (c1 === 42) { i += 2; while (i < n && !(code.charCodeAt(i) === 42 && code.charCodeAt(i + 1) === 47)) i++; return i + 2; }
  return i;
}

function skipWsAndComments(code: string, i: number): number {
  const n = code.length;
  while (i < n) {
    const c = code.charCodeAt(i);
    if (isWs(c)) i++;
    else if (c === 47 && (code.charCodeAt(i + 1) === 47 || code.charCodeAt(i + 1) === 42)) i = skipComment(code, i);
    else break;
  }
  return i;
}

function skipString(code: string, i: number): number {
  const q = code.charCodeAt(i++), n = code.length;
  while (i < n) {
    const c = code.charCodeAt(i);
    if (c === 92) { i += 2; continue; }
    if (c === q) return i + 1;
    i++;
  }
  return n;
}

function skipTemplate(code: string, i: number): number {
  const n = code.length;
  i++;
  while (i < n) {
    const c = code.charCodeAt(i);
    if (c === 92) { i += 2; continue; }
    if (c === 96) return i + 1;
    if (c === 36 && code.charCodeAt(i + 1) === 123) { i = skipBalanced(code, i + 1, 123, 125); continue; }
    i++;
  }
  return n;
}

function skipBalanced(code: string, i: number, openCh: number, closeCh: number): number {
  const n = code.length;
  let depth = 0;
  while (i < n) {
    const c = code.charCodeAt(i);
    if (c === 34 || c === 39) { i = skipString(code, i); continue; }
    if (c === 96) { i = skipTemplate(code, i); continue; }
    if (c === 47 && (code.charCodeAt(i + 1) === 47 || code.charCodeAt(i + 1) === 42)) { i = skipComment(code, i); continue; }
    if (c === openCh) depth++;
    else if (c === closeCh && --depth === 0) return i + 1;
    i++;
  }
  return n;
}

const unquote = (raw: string): string =>
  raw.includes("\\") ? raw.replace(/\\(['"`\\nrt])/g, (_, ch) => (ch === "n" ? "\n" : ch === "r" ? "\r" : ch === "t" ? "\t" : ch)) : raw;

/** Parse a static `kiku("role", { v: "a" }, "extra")` call expression. Returns null if dynamic/complex. */
export function parseStaticKikuCall(expr: string): { role: string; variants: Record<string, string>; extras: string[] } | null {
  let i = skipWsAndComments(expr, 0);
  if (!expr.startsWith("kiku", i) || isIdentPart(expr.charCodeAt(i + 4))) return null;
  i = skipWsAndComments(expr, i + 4);
  if (expr.charCodeAt(i) !== 40) return null;
  i = skipWsAndComments(expr, i + 1);

  const q0 = expr.charCodeAt(i);
  if (q0 !== 34 && q0 !== 39) return null;
  const end0 = skipString(expr, i);
  const role = unquote(expr.slice(i + 1, end0 - 1));
  i = skipWsAndComments(expr, end0);

  const variants: Record<string, string> = {}, extras: string[] = [];
  const finish = (p: number) => (skipWsAndComments(expr, p) === expr.length ? { role, variants, extras } : null);
  if (expr.charCodeAt(i) === 41) return finish(i + 1);
  if (expr.charCodeAt(i) !== 44) return null;
  i = skipWsAndComments(expr, i + 1);
  if (expr.charCodeAt(i) === 41) return finish(i + 1);

  if (expr.startsWith("undefined", i) && !isIdentPart(expr.charCodeAt(i + 9))) {
    i = skipWsAndComments(expr, i + 9);
  } else if (expr.charCodeAt(i) === 123) {
    i = skipWsAndComments(expr, i + 1);
    while (i < expr.length && expr.charCodeAt(i) !== 125) {
      if (!isIdentStart(expr.charCodeAt(i))) return null;
      const ks = i;
      while (i < expr.length && isIdentPart(expr.charCodeAt(i))) i++;
      const key = expr.slice(ks, i);
      i = skipWsAndComments(expr, i);
      if (expr.charCodeAt(i) !== 58) return null;
      i = skipWsAndComments(expr, i + 1);
      const qv = expr.charCodeAt(i);
      if (qv !== 34 && qv !== 39) return null;
      const ev = skipString(expr, i);
      variants[key] = unquote(expr.slice(i + 1, ev - 1));
      i = skipWsAndComments(expr, ev);
      if (expr.charCodeAt(i) === 44) i = skipWsAndComments(expr, i + 1);
      else if (expr.charCodeAt(i) !== 125) return null;
    }
    if (expr.charCodeAt(i) !== 125) return null;
    i = skipWsAndComments(expr, i + 1);
  } else return null;

  const parseExtra = (pos: number): number | null => {
    pos = skipWsAndComments(expr, pos);
    const ch = expr.charCodeAt(pos);
    if (ch === 34 || ch === 39 || ch === 96) {
      const end = ch === 96 ? skipTemplate(expr, pos) : skipString(expr, pos);
      const inner = expr.slice(pos + 1, end - 1);
      if (ch === 96 && inner.includes("${")) return null;
      for (const tok of unquote(inner).split(/\s+/)) if (tok) extras.push(tok);
      return end;
    }
    if (ch === 91) {
      pos = skipWsAndComments(expr, pos + 1);
      while (pos < expr.length && expr.charCodeAt(pos) !== 93) {
        const next = parseExtra(pos);
        if (next === null) return null;
        pos = skipWsAndComments(expr, next);
        if (expr.charCodeAt(pos) === 44) pos = skipWsAndComments(expr, pos + 1);
        else if (expr.charCodeAt(pos) !== 93) return null;
      }
      return expr.charCodeAt(pos) === 93 ? pos + 1 : null;
    }
    return null;
  };

  while (expr.charCodeAt(i) === 44) {
    i = skipWsAndComments(expr, i + 1);
    if (expr.charCodeAt(i) === 41) break;
    const next = parseExtra(i);
    if (next === null) return null;
    i = skipWsAndComments(expr, next);
  }
  return expr.charCodeAt(i) === 41 ? finish(i + 1) : null;
}

/** Fast expression analyzer for JSX `className={...}` expressions. Returns null to trigger TS AST fallback. */
export function extractFastClassesFromExpr(rawExpr: string): FastExtractedClasses | null {
  const trimmed = rawExpr.trim();
  if (!trimmed) return { classes: [], conditionalClasses: new Set(), hasDynamicClasses: false };
  const c0 = trimmed.charCodeAt(0);
  if (((c0 === 34 || c0 === 39) && skipString(trimmed, 0) === trimmed.length) ||
      (c0 === 96 && skipTemplate(trimmed, 0) === trimmed.length && !trimmed.includes("${"))) {
    return { classes: unquote(trimmed.slice(1, -1)).split(/\s+/).filter(Boolean), conditionalClasses: new Set(), hasDynamicClasses: false };
  }
  if (trimmed.startsWith("kiku(")) {
    const p = parseStaticKikuCall(trimmed);
    return p ? { classes: p.extras, conditionalClasses: new Set(), hasDynamicClasses: false, roleCall: { role: p.role, variantsList: [p.variants], extraClasses: p.extras } } : null;
  }
  if (/^[a-zA-Z_$][a-zA-Z0-9_$.]*$/.test(trimmed)) return { classes: [], conditionalClasses: new Set(), hasDynamicClasses: true };

  const callMatch = trimmed.match(/^([a-zA-Z_$][a-zA-Z0-9_$]*)\(([\s\S]*)\)$/);
  if (!callMatch || !CLASS_HELPERS.has(callMatch[1]!) || callMatch[2]!.includes("{") || callMatch[2]!.includes("`") || /[a-zA-Z_$][a-zA-Z0-9_$]*\s*\(/.test(callMatch[2]!)) return null;

  const inner = callMatch[2]!, classes: string[] = [], conditionalClasses = new Set<string>(), parts: string[] = [];
  let hasDynamicClasses = false, start = 0, depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner.charCodeAt(i);
    if (ch === 34 || ch === 39) { i = skipString(inner, i) - 1; continue; }
    if (ch === 40 || ch === 91) depth++;
    else if (ch === 41 || ch === 93) depth--;
    else if (ch === 44 && depth === 0) { parts.push(inner.slice(start, i).trim()); start = i + 1; }
  }
  parts.push(inner.slice(start).trim());
  for (const part of parts) {
    if (!part) continue;
    const pc = part.charCodeAt(0);
    if ((pc === 34 || pc === 39) && skipString(part, 0) === part.length) {
      for (const t of unquote(part.slice(1, -1)).split(/\s+/)) if (t) classes.push(t);
    } else if (/^[a-zA-Z_$][a-zA-Z0-9_$.]*$/.test(part)) hasDynamicClasses = true;
    else if (part.includes("&&") || part.includes("?") || part.includes("||") || part.includes("??")) {
      const strRe = /(["'])((?:\\.|(?!\1)[^\\\r\n])*)\1/g;
      let m: RegExpExecArray | null, found = false;
      while ((m = strRe.exec(part)) !== null) {
        found = true;
        for (const t of unquote(m[2]!).split(/\s+/)) if (t) { classes.push(t); conditionalClasses.add(t); }
      }
      if (!found) hasDynamicClasses = true;
    } else return null;
  }
  return { classes, conditionalClasses, hasDynamicClasses };
}

/** Parse static `style={{ display: "flex", position: "relative" }}` object literal. Returns null to fallback. */
export function parseFastInlineStyleExpr(rawExpr: string): {
  display?: "block" | "inline" | "flex" | "grid" | "inline-flex" | "inline-grid" | "unknown";
  position?: "static" | "relative" | "absolute" | "fixed" | "sticky";
  hasDynamic: boolean;
} | null {
  const s = rawExpr.trim();
  if (!s.startsWith("{") || !s.endsWith("}")) return /^[a-zA-Z_$][a-zA-Z0-9_$.]*$/.test(s) ? { hasDynamic: true } : null;
  const body = s.slice(1, -1);
  if (body.includes("...")) return null;
  const dm = body.match(/\bdisplay\s*:\s*["']([a-z-]+)["']/i)?.[1]?.toLowerCase();
  const display = dm === "flex" || dm === "inline-flex" || dm === "grid" || dm === "inline-grid" || dm === "block" || dm === "inline" ? dm : dm === "inline-block" ? "block" : undefined;
  const pm = body.match(/\bposition\s*:\s*["']([a-z-]+)["']/i)?.[1]?.toLowerCase();
  const position = pm === "static" || pm === "relative" || pm === "absolute" || pm === "fixed" || pm === "sticky" ? pm : undefined;
  return { display, position, hasDynamic: false };
}

/** 1-pass zero-AST TSX/JSX scanner. Returns `null` on ambiguous constructs so callers safely fall back to `ts.createSourceFile`. */
export function scanFastJsx(code: string, options?: { collectKikuCalls?: boolean }): FastScanResult | null {
  const n = code.length, lineStarts = buildLineStarts(code), roots: FastJsxNode[] = [], stack: FastJsxNode[] = [], kikuCalls: FastKikuCall[] = [];
  const wantKiku = Boolean(options?.collectKikuCalls);
  let i = 0, prevChar = 0, prevIdent = "";

  const isJsxContext = () =>
    stack.length > 0 || (prevIdent !== "" && JSX_PREV_KW.has(prevIdent)) || prevChar === 0 ||
    prevChar === 40 || prevChar === 91 || prevChar === 123 || prevChar === 44 || prevChar === 61 ||
    prevChar === 58 || prevChar === 63 || prevChar === 38 || prevChar === 124 || prevChar === 33 || prevChar === 59 || prevChar === 62;

  const pushNode = (node: FastJsxNode, open: boolean) => {
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(node); else roots.push(node);
    if (open) stack.push(node);
  };

  while (i < n) {
    const c = code.charCodeAt(i);
    if (stack.length > 0 && c !== 60 && c !== 123) { i++; continue; }

    if (stack.length === 0 && c === 47) {
      const next = code.charCodeAt(i + 1);
      if (next === 47 || next === 42) { i = skipComment(code, i); continue; }
      if (isJsxContext() && prevChar !== 41 && prevChar !== 93) return null;
    }
    if (stack.length === 0 && (c === 34 || c === 39 || c === 96)) {
      i = c === 96 ? skipTemplate(code, i) : skipString(code, i);
      prevChar = c; prevIdent = ""; continue;
    }
    if (stack.length > 0 && c === 123) {
      const end = skipBalanced(code, i, 123, 125), inner = code.slice(i + 1, end - 1);
      if (inner.includes("<") || (wantKiku && inner.includes("kiku("))) return null;
      i = end; continue;
    }
    if (wantKiku && stack.length === 0 && c === 107 && code.startsWith("kiku", i) && !isIdentPart(code.charCodeAt(i - 1)) && !isIdentPart(code.charCodeAt(i + 4))) {
      const after = skipWsAndComments(code, i + 4);
      if (code.charCodeAt(after) === 40 && prevIdent !== "function" && prevIdent !== "import") {
        const end = skipBalanced(code, after, 40, 41), parsed = parseStaticKikuCall(code.slice(i, end));
        if (!parsed) return null;
        kikuCalls.push({ start: i, end, ...parsed });
        i = end; prevChar = 41; prevIdent = ""; continue;
      }
    }
    if (stack.length === 0 && isIdentStart(c)) {
      const start = i;
      while (i < n && isIdentPart(code.charCodeAt(i))) i++;
      prevIdent = code.slice(start, i); prevChar = code.charCodeAt(i - 1); continue;
    }

    if (c === 60 && isJsxContext()) {
      const c1 = code.charCodeAt(i + 1);
      if (c1 === 62) {
        const { line, col } = offsetToLineCol(lineStarts, i);
        pushNode({ tag: "", tagStart: i, tagEnd: i + 1, line, col, attrs: new Map(), children: [] }, true);
        i += 2; prevChar = 62; prevIdent = ""; continue;
      }
      if (c1 === 47 && code.charCodeAt(i + 2) === 62) {
        if (stack.length === 0 || stack[stack.length - 1]!.tag !== "") return null;
        stack.pop(); i += 3; prevChar = 62; prevIdent = ""; continue;
      }
      if (c1 === 47 && isIdentStart(code.charCodeAt(i + 2))) {
        let p = i + 2;
        while (p < n && isTagPart(code.charCodeAt(p))) p++;
        const closeTag = code.slice(i + 2, p);
        p = skipWsAndComments(code, p);
        if (code.charCodeAt(p) !== 62 || stack.length === 0 || stack[stack.length - 1]!.tag !== closeTag) return null;
        stack.pop(); i = p + 1; prevChar = 62; prevIdent = ""; continue;
      }
      if (isIdentStart(c1)) {
        const tagStart = i;
        let p = i + 1;
        while (p < n && isTagPart(code.charCodeAt(p))) p++;
        const tag = code.slice(i + 1, p), tagEnd = p, afterTag = code.charCodeAt(p);
        if (!isWs(afterTag) && afterTag !== 47 && afterTag !== 62) { i++; prevChar = 60; prevIdent = ""; continue; }

        const attrs = new Map<string, FastJsxAttr>();
        let selfClosing = false;
        while (p < n) {
          p = skipWsAndComments(code, p);
          const ch = code.charCodeAt(p);
          if (ch === 62) { p++; break; }
          if (ch === 47 && code.charCodeAt(p + 1) === 62) { selfClosing = true; p += 2; break; }
          if (ch === 123) {
            const end = skipBalanced(code, p, 123, 125);
            if (wantKiku && code.slice(p, end).includes("kiku(")) return null;
            p = end; continue;
          }
          if (!isIdentStart(ch)) return null;
          const ns = p;
          while (p < n && (isIdentPart(code.charCodeAt(p)) || code.charCodeAt(p) === 45 || code.charCodeAt(p) === 58)) p++;
          const attrName = code.slice(ns, p);
          p = skipWsAndComments(code, p);
          if (code.charCodeAt(p) !== 61) { attrs.set(attrName, { name: attrName, kind: "bool", value: "" }); continue; }
          p = skipWsAndComments(code, p + 1);
          const vc = code.charCodeAt(p);
          if (vc === 34 || vc === 39) {
            const end = skipString(code, p);
            attrs.set(attrName, { name: attrName, kind: "str", value: unquote(code.slice(p + 1, end - 1)) });
            p = end;
          } else if (vc === 123) {
            const end = skipBalanced(code, p, 123, 125), exprText = code.slice(p + 1, end - 1);
            if (wantKiku && exprText.includes("kiku(")) {
              const trimmed = exprText.trim(), parsed = parseStaticKikuCall(trimmed);
              if (!parsed) return null;
              const off = exprText.indexOf(trimmed);
              kikuCalls.push({ start: p + 1 + off, end: p + 1 + off + trimmed.length, ...parsed });
            }
            attrs.set(attrName, { name: attrName, kind: "expr", value: exprText });
            p = end;
          } else return null;
        }
        const { line, col } = offsetToLineCol(lineStarts, tagStart);
        pushNode({ tag, tagStart, tagEnd, line, col, attrs, children: [] }, !selfClosing);
        i = p; prevChar = 62; prevIdent = ""; continue;
      }
    }
    if (!isWs(c)) { prevChar = c; prevIdent = ""; }
    i++;
  }
  if (stack.length !== 0) return null;

  const unwrap = (nodes: readonly FastJsxNode[]): FastJsxNode[] => {
    const out: FastJsxNode[] = [];
    for (const nd of nodes) {
      if (nd.tag === "") out.push(...unwrap(nd.children));
      else { if (nd.children.length > 0) nd.children.splice(0, nd.children.length, ...unwrap(nd.children)); out.push(nd); }
    }
    return out;
  };
  return { roots: unwrap(roots), kikuCalls };
}
