// Classifier: a difference is "intended" only when a predicate tied to one of the listed changes
// (CHANGELOG.md, "Unreleased") explains it. Predicates look at the case input and both outputs; none of
// them waives a whole export.
import { HASH_PAIRS, SCRIPT_PAIRS, type Case, type LeafDiff, type Outcome } from "./diff-core.ts";

export type IntendedId =
  | "color-parse" // rejects NaN-producing input, clamps channels, accepts negative hues
  | "alpha-clamp"
  | "contrast-floor"
  | "palette-aaa"
  | "hash-canonical"
  | "static-cwd"
  | "proto-keys"
  | "sort-order" // code-unit tie-break and `light:` rank
  | "elements-script" // the embedded custom-elements script is now generated from the one bootstrap function
  | "elements-missing-slots" // script path: open/close/toggle on a widget with missing slots is a no-op, not a TypeError
  | "elements-names"; // script path: internal method and field names on element instances follow the module's

export const INTENDED_IDS: readonly IntendedId[] = ["color-parse", "alpha-clamp", "contrast-floor", "palette-aaa", "hash-canonical", "static-cwd", "proto-keys", "sort-order", "elements-script", "elements-missing-slots", "elements-names"];

export type Verdict =
  | { readonly kind: "same" }
  | { readonly kind: "intended"; readonly ids: readonly IntendedId[] }
  | { readonly kind: "unexplained"; readonly residual: readonly LeafDiff[] };

const PROTO_KEYS = new Set(Object.getOwnPropertyNames(Object.prototype).concat(["__proto__"]));

// ---------- helpers ----------
const hasNaN = (v: unknown): boolean => JSON.stringify(v ?? null).includes("<NaN>");
const inByte = (x: unknown) => typeof x === "number" && x >= 0 && x <= 255;
const in01 = (x: unknown) => typeof x === "number" && x >= 0 && x <= 1;
const rgbaInRange = (c: any) => c && inByte(c.r) && inByte(c.g) && inByte(c.b) && in01(c.a);

function lin(c: number): number {
  const s = Math.min(1, Math.max(0, c / 255));
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}
const lum = (c: { r: number; g: number; b: number }) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
export function exactContrast(a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }): number {
  const la = lum(a), lb = lum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
const near = (x: number, y: number) => Math.abs(x - y) < 1e-9;

/** old rounded to 2 decimals, new floored: new = old - 0.01 at most, and new sits on the 0.01 grid. */
function isFloorOfRound(o: number, n: number): boolean {
  const d = o - n;
  return d > 1e-9 && d <= 0.01 + 1e-9 && near(Math.round(n * 100), n * 100);
}

function numbersIn(s: string): string[] { return s.match(/\d+\.\d+|\d+/g) ?? []; }

/** Two strings equal except for decimal numbers where each pair is a round->floor step. */
function stringIsFloorStep(o: string, n: string): boolean {
  const re = /\d+\.\d+|\d+/g;
  if (o.replace(re, "#") !== n.replace(re, "#")) return false;
  const a = numbersIn(o), b = numbersIn(n);
  let changed = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    const x = Number(a[i]), y = Number(b[i]);
    if (a[i]!.includes(".") || b[i]!.includes(".")) { if (!isFloorOfRound(x, y)) return false; changed++; }
    else return false;
  }
  return changed > 0;
}

function substituteHashes(s: string): string {
  let out = s;
  for (const [o, n] of HASH_PAIRS) if (out.includes(o)) out = out.split(o).join(n);
  return out;
}

/** Swap each old embedded runtime script for the new one. Everything around the script has to match by itself. */
function substituteScripts(s: string): string {
  let out = s;
  for (const [o, n] of SCRIPT_PAIRS) if (out.includes(o)) out = out.split(o).join(n);
  return out;
}

// ---------- class order ----------
function variantsOf(tok: string): string[] {
  const parts: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < tok.length; i++) {
    const c = tok[i];
    if (c === "[") depth++;
    else if (c === "]") depth--;
    else if (c === ":" && depth === 0) { parts.push(tok.slice(start, i)); start = i + 1; }
  }
  return parts;
}

/** Could the claimed sort changes (code-unit tie-break, `light:` rank) swap these two tokens? */
export function sortChangeExplainsPair(x: string, y: string): boolean {
  if (variantsOf(x).includes("light") || variantsOf(y).includes("light")) return true;
  const cu = x < y ? -1 : x > y ? 1 : 0;
  const lc = Math.sign(x.localeCompare(y));
  if (cu !== lc) return true;
  // tie-break may run on the variant prefix rather than the whole token
  const vx = variantsOf(x).join(":"), vy = variantsOf(y).join(":");
  const cuv = vx < vy ? -1 : vx > vy ? 1 : 0;
  return cuv !== Math.sign(vx.localeCompare(vy));
}

/** Split into class-ish tokens and separators (whitespace, and quote/brace characters outside [...]).
 * Whitespace always separates: sortKikuClasses splits on it, so no class token spans it, even inside an unclosed [. */
function splitClassText(s: string): string[] {
  const out: string[] = [];
  let cur = "", depth = 0, i = 0;
  while (i < s.length) {
    const c = s[i]!;
    if (c === "[") depth++;
    else if (c === "]" && depth > 0) depth--;
    if (/\s/.test(c) || (depth === 0 && /["'`{}]/.test(c))) {
      out.push(cur);
      let sep = "";
      while (i < s.length && /[\s"'`{}]/.test(s[i]!)) sep += s[i++];
      out.push(sep);
      cur = "";
      depth = 0;
      continue;
    }
    cur += c;
    i++;
  }
  out.push(cur);
  return out;
}

/** Same separator skeleton, same tokens per changed window, every swapped pair explained by the sort change. */
export function isSortReorder(o: string, n: string): boolean {
  const A = splitClassText(o), B = splitClassText(n);
  if (A.length !== B.length) return false;
  for (let i = 1; i < A.length; i += 2) if (A[i] !== B[i]) return false;
  const a = A.filter((_, i) => i % 2 === 0), b = B.filter((_, i) => i % 2 === 0);
  let i = 0, changed = false;
  while (i < a.length) {
    if (a[i] === b[i]) { i++; continue; }
    // the window ends at the first point where both sides hold the same tokens; a token can stay put inside it
    const same = (j: number) => [...a.slice(i, j)].sort().join("\0") === [...b.slice(i, j)].sort().join("\0");
    let j = i + 1;
    while (j <= a.length && !same(j)) j++;
    if (j > a.length) return false;
    const wa = a.slice(i, j), wb = b.slice(i, j);
    if (wa.some((t) => /[<>=()]/.test(t.replace(/\[[^\]]*\]/g, "")))) return false;
    const posB = new Map(wb.map((t, k) => [t, k]));
    for (let p = 0; p < wa.length; p++) for (let q = p + 1; q < wa.length; q++) {
      if (posB.get(wa[p]!)! > posB.get(wa[q]!)! && !sortChangeExplainsPair(wa[p]!, wa[q]!)) return false;
    }
    changed = true;
    i = j;
  }
  return changed;
}

/** Exact ratio by the code's luminance formula; a translucent fg is composited with clamped channels (alpha-clamp). */
function clampedContrast(fg: any, bg: any): number {
  const cl = (x: number, hi: number) => Math.min(hi, Math.max(0, x));
  let eff = fg;
  if (fg.a < 1) {
    const fa = cl(fg.a, 1), ba = cl(bg.a, 1), a = fa + ba * (1 - fa);
    const mix = (f: number, b: number) => (a <= 0 ? 0 : Math.round((cl(f, 255) * fa + cl(b, 255) * ba * (1 - fa)) / a));
    eff = { r: mix(fg.r, bg.r), g: mix(fg.g, bg.g), b: mix(fg.b, bg.b), a };
  }
  return exactContrast(eff, bg);
}

// ---------- predicates ----------
type CasePred = (c: Case, o: Outcome, n: Outcome) => boolean;

const NEG_HUE = /^(hsla?|oklch|lch|hwb)\(\s*[^,\s/)]+[\s,]+[^,\s/)]+[\s,]+-\d|^hsla?\(\s*-\d|^hwb\(\s*-\d/i;

/** A hue written with a CSS Color 4 angle unit, which INV-COLOR-BOUNDS says must be accepted. */
const HUE_UNIT = /^(hsla?|oklch|lch|hwb)\(.*\d(deg|rad|turn|grad)\b/i;
const NEG_CHANNEL = /^(rgba?|hsla?)\((.*[\s,/])?\s*-\d/i;
const MALFORMED_NUM = /\d*\.\d*\.|(^|[^\d.])\.([^\d.]|$)/;

export function colorChangeExplains(input: string, o: Outcome, n: Outcome): boolean {
  const s = input.trim();
  if (o.ok && hasNaN(o.value) && !n.ok) return true; // NaN-producing input now rejected
  if (o.ok && !n.ok && /^#/.test(s) && /[^#0-9a-f]/i.test(s)) return true; // partial-parseInt hex now rejected
  if (!o.ok && n.ok && (NEG_HUE.test(s) || HUE_UNIT.test(s) || NEG_CHANNEL.test(s)) && rgbaInRange((n.value as any)?.rgba)) return true; // negative/unit hue accepted, negative channel clamped
  if (o.ok && n.ok) {
    const ov = o.value as any, nv = n.value as any;
    const orgba = ov?.rgba ?? ov, nrgba = nv?.rgba ?? nv;
    if (!rgbaInRange(nrgba) || !orgba) return false;
    // rgba channels: new is exactly the clamp of old, and at least one old channel was out of range
    const cl = (x: number, hi: number) => Math.min(hi, Math.max(0, x));
    const clampRel = !rgbaInRange(orgba) && (["r", "g", "b"] as const).every((k) => nrgba[k] === cl(orgba[k], 255) || (orgba[k] >= 0 && orgba[k] <= 255 ? nrgba[k] === orgba[k] : false)) && Math.abs(nrgba.a - cl(orgba.a, 1)) < 1e-6;
    if (clampRel) return true;
    // an out-of-range OKLCH lightness or hue: new oklch is the clamp / modulo of the parsed value
    const m = /^oklch\(\s*([\d.]+)(%?)\s+([\d.-]+)\s+(-?[\d.]+)(deg)?\s*(?:\/\s*[\d.%]+\s*)?\)$/i.exec(s);
    if (m) {
      const L = Number(m[1]) / (m[2] ? 100 : 1), C = Number(m[3]), H = Number(m[4]);
      const want = [cl(L, 1), Math.max(0, C), ((H % 360) + 360) % 360];
      const got = Array.isArray(nv?.oklch) ? nv.oklch : null;
      const outOfRange = L > 1 || L < 0 || C < 0 || H >= 360 || H < 0;
      if (outOfRange && got && Math.abs(got[0] - want[0]!) < 0.01 && Math.abs(got[1] - want[1]!) < 0.01 && Math.abs(got[2] - want[2]!) < 0.5) return true;
    }
  }
  return false;
}

const CASE_PREDS: [IntendedId, CasePred][] = [
  ["color-parse", (c, o, n) => c.exp === "parseCssColor" && typeof c.input === "string" && colorChangeExplains(c.input, o, n)],
  ["alpha-clamp", (c, o, n) => {
    if ((c.exp !== "alphaComposite" && c.exp !== "contrastRatio") || !o.ok || !n.ok) return false;
    const [fg, bg] = c.input as any[];
    const outOfRange = !rgbaInRange(fg) || !rgbaInRange(bg);
    if (c.exp === "alphaComposite") return outOfRange && rgbaInRange(n.value);
    // contrastRatio composites a translucent fg first: same 2-decimal rounding, now over the clamped composite
    return c.exp === "contrastRatio" && fg.a < 1 && outOfRange && near(n.value as number, Number(clampedContrast(fg, bg).toFixed(2)));
  }],
  ["contrast-floor", (c, o, n) => {
    if (c.exp !== "contrastRatio" || !o.ok || !n.ok) return false;
    const [fg, bg] = c.input as any[];
    const x = clampedContrast(fg, bg);
    const floored = Math.floor((x + 1e-12) * 100) / 100;
    // with a translucent, out-of-range fg the old composite used unclamped channels, so old may differ by more than a step
    const clampedComposite = fg.a < 1 && (!rgbaInRange(fg) || !rgbaInRange(bg));
    return Number.isFinite(x) && near(n.value as number, floored) && (clampedComposite || Math.abs((o.value as number) - floored) <= 0.011) && (o.value as number) !== (n.value as number);
  }],
  ["color-parse", (_c, o, n) => {
    // any export: old rejected a colour string that the claimed parser change now accepts
    const m = !o.ok ? /Unsupported CSS color format: (.+)$/.exec(o.error) : null;
    if (m && n.ok && (NEG_HUE.test(m[1]!.trim()) || HUE_UNIT.test(m[1]!.trim()) || NEG_CHANNEL.test(m[1]!.trim()))) return true;
    // any export: a partial-parseInt hex the old code accepted is now rejected by the strict hex check
    const h = !n.ok ? /^Invalid hex color: (#\S+)$/.exec(n.error) : null;
    if (h && /[^#0-9a-f]/i.test(h[1]!) && (o.ok || /NaN/.test(o.error))) return true;
    // any export: a colour with a malformed number (1..2, 1.2.3, a lone dot) that old parsed to NaN is now rejected
    const u = !n.ok ? /^Unsupported CSS color format: (.+)$/.exec(n.error) : null;
    if (u && o.ok && MALFORMED_NUM.test(u[1]!)) return true;
    return false;
  }],
  ["hash-canonical", (c, o, n) => {
    // the documented A/B key-order pair: old hashes differ, new hashes agree
    if (!(c.input as any)?.hashOrder || !o.ok || !n.ok) return false;
    const ov = o.value as any, nv = n.value as any;
    return ov.a !== ov.b && nv.a === nv.b && nv.equal === true;
  }],
  ["static-cwd", (c, o, n) => c.exp === "runStaticCheck" && !(c.input as any)?.cwd && !o.ok && /path|argument|string/i.test(o.error) && n.ok],
  ["proto-keys", (c, o, n) => {
    if (!["createKiku", "kiku", "createKikuUi", "__kikuLookup"].includes(c.exp)) return false;
    const keys = (c.input as any)?.protoProbe as string[] | undefined;
    if (!keys?.some((k) => PROTO_KEYS.has(k))) return false;
    // old leaked an inherited member (a function's source, "[object", or threw on it); new did not
    const leak = (x: Outcome) => !x.ok || /native code|\[object |function |<fn /.test(JSON.stringify(x.value));
    return leak(o) && !leak(n);
  }],
];

type LeafPred = (c: Case, d: LeafDiff, all: readonly LeafDiff[], o: Outcome, n: Outcome) => boolean;

/** AAA palettes (minNormalContrast >= 7): only the secondary and muted inks may move, and only to more contrast. */
function paletteAaaLeaf(c: Case, d: LeafDiff, n: Outcome): boolean {
  const inp = c.input as any;
  if (c.exp !== "generateAccessiblePalette" || !(inp?.minNormalContrast >= 7) || !n.ok) return false;
  if (/\.inks\.(secondary|muted)\./.test(d.path)) return true;
  const row = /^\$\.(contrastChecks|checks)\[(\d+)\]/.exec(d.path);
  if (row && typeof d.old === "number" && typeof d.new === "number") {
    const entry = (n.value as any)[row[1]!][Number(row[2])];
    const ink = Array.isArray(entry) ? entry[2] : entry?.ink;
    return /secondary|muted/.test(String(ink)) && d.new >= d.old;
  }
  if (typeof d.old === "string" && typeof d.new === "string") {
    const A = d.old.split("\n"), B = d.new.split("\n");
    return A.length === B.length && A.every((l, i) => l === B[i] || /secondary|muted/.test(l));
  }
  return false;
}

const HEX12 = /^[0-9a-f]{12}$/;
const HASH_FIELD = /\.(contractHash|hash|beforeHash|afterHash)$/;
const HASH_LINE = /^(\s*"(?:contractHash|hash|beforeHash|afterHash)":\s*")([0-9a-f]{12})(",?)$/;

/** Serialized JSON (CLI stdout, a written file): a line that is one hash field differing only in its value pairs the two hashes. */
function learnHashLines(o: string, n: string): void {
  const A = o.split("\n"), B = n.split("\n");
  if (A.length !== B.length) return;
  for (let i = 0; i < A.length; i++) {
    if (A[i] === B[i]) continue;
    const a = HASH_LINE.exec(A[i]!), b = HASH_LINE.exec(B[i]!);
    if (a && b && a[1] === b[1] && a[3] === b[3]) HASH_PAIRS.set(a[2]!, b[2]!);
  }
}
/** Exports whose result is solved against contrastRatio: floor instead of round moves a solution by a step. */
const SOLVERS = new Set(["solveOklchForContrast", "generateAccessiblePalette", "importDesignTokens", "scaffoldProject", "KIKU_PRESETS"]);

function hexDelta(a: string, b: string): number {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const x = p(a), y = p(b);
  return Math.max(...x.map((v, i) => Math.abs(v - y[i]!)));
}

/** Strings equal except hex colours within 2 per channel and decimals within 0.02 (a contrast re-solve). */
function isSolverStep(o: string, n: string): boolean {
  const re = /#[0-9a-fA-F]{6}\b|-?\d+\.\d+|-?\d+/g;
  if (o.replace(re, "#") !== n.replace(re, "#")) return false;
  const a = o.match(re) ?? [], b = n.match(re) ?? [];
  let changed = false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    changed = true;
    if (a[i]!.startsWith("#") && b[i]!.startsWith("#")) { if (hexDelta(a[i]!, b[i]!) > 2) return false; }
    else if (Math.abs(Number(a[i]) - Number(b[i])) > (a[i]!.includes(".") ? 0.02 : 2)) return false;
  }
  return changed;
}

/** "<host>.<method>:<result>" items of the missing-slots scenario: old threw a TypeError, new returned, nothing else differs. */
function missingSlotsLeaf(c: Case, d: LeafDiff): boolean {
  if (c.tags?.exception !== "missing-slots" || c.tags?.path !== "script" || !/\.steps\[\d+\]\.note$/.test(d.path) || typeof d.old !== "string" || typeof d.new !== "string") return false;
  const A = d.old.split(", "), B = d.new.split(", ");
  return A.length === B.length && A.some((a, i) => a !== B[i]) && A.every((a, i) => a === B[i] || (/^[\w-]+\.(open|close|toggle):threw TypeError$/.test(a) && B[i] === a.replace(/:threw TypeError$/, ":ok")));
}

const LEAF_PREDS: [IntendedId, LeafPred][] = [
  ["elements-missing-slots", (c, d) => missingSlotsLeaf(c, d)],
  // only the names listing of the names scenario on the script path; every other leaf of that case must still match
  ["elements-names", (c, d) => c.tags?.exception === "names" && c.tags?.path === "script" && /\.steps\[\d+\]\.note$/.test(d.path) && typeof d.old === "string" && typeof d.new === "string"],
  ["palette-aaa", (c, d, _all, _o, n) => paletteAaaLeaf(c, d, n)],
  ["hash-canonical", (_c, d) => typeof d.old === "string" && typeof d.new === "string" && d.old !== d.new && (substituteHashes(d.old) === d.new || (HASH_FIELD.test(d.path) && HEX12.test(d.old) && HEX12.test(d.new)))],
  ["elements-script", (_c, d) => {
    if (typeof d.old !== "string" || typeof d.new !== "string") return false;
    const swapped = substituteScripts(d.old);
    return swapped !== d.old && substituteHashes(swapped) === d.new;
  }],
  ["sort-order", (_c, d) => typeof d.old === "string" && typeof d.new === "string" && isSortReorder(substituteHashes(d.old), d.new)],
  ["contrast-floor", (_c, d) => {
    if (typeof d.old === "number" && typeof d.new === "number") return /ratio|contrast|actual|min/i.test(d.path) && isFloorOfRound(d.old, d.new);
    if (typeof d.old === "string" && typeof d.new === "string") return stringIsFloorStep(substituteHashes(d.old), d.new);
    return false;
  }],
  ["color-parse", (_c, d) => {
    // a parsed colour channel deep inside a result: new is the clamp of an out-of-range old value
    if (typeof d.old !== "number" || typeof d.new !== "number" || !/\.rgba\.(r|g|b|a)$/.test(d.path)) return false;
    const hi = d.path.endsWith(".a") ? 1 : 255;
    return (d.old > hi || d.old < 0) && d.new === Math.min(hi, Math.max(0, d.old));
  }],
  ["contrast-floor", (c, d) => {
    if (!SOLVERS.has(c.exp)) return false;
    if (typeof d.old === "number" && typeof d.new === "number") return Math.abs(d.old - d.new) <= (/\.(r|g|b)$/.test(d.path) ? 2 : /ratio$/.test(d.path) ? 0.1 : 0.02);
    return typeof d.old === "string" && typeof d.new === "string" && isSolverStep(substituteHashes(d.old), d.new);
  }],
];

/** Sizes and digests of content: explained only when every content leaf of the case is explained. */
const DERIVED = /(integrity|[bB]ytes|gzip\w*|sha\w*)$/;
const DERIVED_LINE = /^\s*"(integrity|bytes|gzipBytes)":/;

/** A manifest serialized into one string: after hash substitution only its size and digest lines differ. */
function isDerivedText(o: string, n: string): boolean {
  const A = substituteHashes(o).split("\n"), B = n.split("\n");
  if (A.length !== B.length) return false;
  let changed = false;
  for (let i = 0; i < A.length; i++) {
    if (A[i] === B[i]) continue;
    if (!DERIVED_LINE.test(A[i]!) || DERIVED_LINE.exec(A[i]!)![1] !== DERIVED_LINE.exec(B[i]!)?.[1]) return false;
    changed = true;
  }
  return changed;
}

export function classify(c: Case, o: Outcome, n: Outcome, diffs: readonly LeafDiff[]): Verdict {
  if (diffs.length === 0) return { kind: "same" };
  for (const [id, p] of CASE_PREDS) if (p(c, o, n)) return { kind: "intended", ids: [id] };
  // learn hash pairs this case exposes in hash fields, so the same hash inside strings substitutes too
  for (const d of diffs) {
    if (typeof d.old !== "string" || typeof d.new !== "string") continue;
    if (HASH_FIELD.test(d.path) && HEX12.test(d.old) && HEX12.test(d.new)) HASH_PAIRS.set(d.old, d.new);
    else learnHashLines(d.old, d.new);
  }
  const ids = new Set<IntendedId>();
  const residual: LeafDiff[] = [];
  const derived: LeafDiff[] = [];
  for (const d of diffs) {
    if (DERIVED.test(d.path) || (typeof d.old === "string" && typeof d.new === "string" && isDerivedText(d.old, d.new))) { derived.push(d); continue; }
    const hit = LEAF_PREDS.find(([, p]) => p(c, d, diffs, o, n));
    if (hit) ids.add(hit[0]); else residual.push(d);
  }
  if (residual.length === 0 && (ids.size > 0 || derived.length === 0)) return { kind: "intended", ids: [...ids] };
  return { kind: "unexplained", residual: [...residual, ...derived] };
}
