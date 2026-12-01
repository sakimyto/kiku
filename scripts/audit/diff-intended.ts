// Classifier: a difference is "intended" only when a predicate tied to one of the listed changes
// (CHANGELOG.md, "Unreleased") explains it. Predicates look at the case input and both outputs; none of
// them waives a whole export.
//
// What a predicate proves: the difference has the shape its change predicts. It does not prove the new
// value is right. That rests on each fix's property test (scripts/audit/red-green.ts) and on the invariant
// suites. Run one fix at a time with --intended <ids> (scripts/audit/staged-differential.ts) so a
// difference caused by one fix cannot be explained by another fix's predicate.
//
// Known to be loose: a solver result may move by 2 per colour channel or 0.02 per coordinate without the predicate
// re-solving it, a palette ink is checked for direction and not for amount, and the sort predicate asks the two trees'
// own sorters about each swapped pair, so it cannot see a fault inside the new sorter (BUG-10 and BUG-11 test that).
//
// `hash-canonical` (the key-sorted contractHash of af4260c) and `hash-canonical-revert` (its revert) are off unless
// --intended names them. After the revert a contract hashes as it did on d0333f1, so a hash may differ from the
// baseline only next to an explained change of the contract's content. The staged run names each one for its own step.
import { createHash } from "node:crypto";
import type { KikuOracleReport, MultiRouteVerifyReport } from "../../src/types.ts";
import { isDeepStrictEqual } from "node:util";
import { gzipSync } from "node:zlib";
import { HASH_PAIRS, ORACLE, SCRIPT_PAIRS, type Case, type LeafDiff, type Outcome } from "./diff-core.ts";

export type IntendedId =
  | "color-parse" // rejects NaN-producing input, clamps channels, accepts negative hues
  | "alpha-clamp"
  | "contrast-floor"
  | "palette-aaa"
  | "hash-canonical" // af4260c: key-sorted contractHash (off by default)
  | "hash-canonical-revert" // contractHash follows key order again (off by default)
  | "static-cwd"
  | "oracle-navigation-recovery"
  | "partial-report-format"
  | "partial-report-html"
  | "sort-order" // code-unit tie-break and `light:` rank
  | "elements-script"; // history only: a withdrawn refactor changed the embedded custom-elements script's text (off by default)

export const INTENDED_IDS: readonly IntendedId[] = ["color-parse", "alpha-clamp", "contrast-floor", "palette-aaa", "hash-canonical", "hash-canonical-revert", "static-cwd", "sort-order", "elements-script", "oracle-navigation-recovery", "partial-report-format", "partial-report-html"];
const OFF_BY_DEFAULT: readonly IntendedId[] = ["hash-canonical", "hash-canonical-revert", "elements-script"];

export const DEFAULT_INTENDED: readonly IntendedId[] = INTENDED_IDS.filter((id) => !OFF_BY_DEFAULT.includes(id));
/** Predicates that may explain a difference in this run. Set by --intended; without it, DEFAULT_INTENDED. */
const ENABLED = new Set<IntendedId>(DEFAULT_INTENDED);
const HASH_CHANGE_IDS: readonly IntendedId[] = ["hash-canonical", "hash-canonical-revert"];
export function setEnabledIntended(ids: readonly IntendedId[]): void {
  ENABLED.clear();
  for (const id of ids) ENABLED.add(id);
}

export type Verdict =
  | { readonly kind: "same" }
  | { readonly kind: "intended"; readonly ids: readonly IntendedId[] }
  | { readonly kind: "unexplained"; readonly residual: readonly LeafDiff[] };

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

/** A number in `s` at `at` is a contrast ratio: written as "4.49:1", or named ratio or contrast just before it. */
function inRatioContext(s: string, at: number, len: number): boolean {
  return s.startsWith(":1", at + len) || /ratio|contrast/i.test(s.slice(Math.max(0, at - 24), at));
}

/** Two strings equal except for decimal numbers, each a round->floor step of a number that is a contrast ratio. */
function stringIsFloorStep(o: string, n: string): boolean {
  const re = /\d+\.\d+|\d+/g;
  if (o.replace(re, "#") !== n.replace(re, "#")) return false;
  const a = [...o.matchAll(re)], b = [...n.matchAll(re)];
  let changed = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]![0], y = b[i]![0];
    if (x === y) continue;
    if (!x.includes(".") && !y.includes(".")) return false;
    if (!isFloorOfRound(Number(x), Number(y)) || !inRatioContext(n, b[i]!.index, y.length)) return false;
    changed++;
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

/** Could the two sort changes (code-unit tie-break, `light:` rank) swap these two tokens?
 * Not checked: that the two tokens sit in the same layer group, which the sort compares first. */
export function sortChangeExplainsPair(x: string, y: string): boolean {
  const vx = variantsOf(x), vy = variantsOf(y);
  // `light:` left the unknown-variant rank to sit next to `dark:`, so it can only trade places with another variant token
  if ((vx.includes("light") && vy.length > 0) || (vy.includes("light") && vx.length > 0)) return true;
  const differs = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0) !== Math.sign(a.localeCompare(b));
  // the tie-break runs on the variant prefix first, and on the whole token only when the prefixes are equal
  const sx = vx.join(":"), sy = vy.join(":");
  if (sx !== sy) return sx !== "" && sy !== "" && differs(sx, sy);
  return differs(x, y);
}

/** The two trees' own sorters, each given only these two tokens, order them as observed: old puts `x` first, new puts `y` first. */
function sortersSwap(x: string, y: string): boolean {
  if (!ORACLE.sortOld || !ORACLE.sortNew) return false;
  const first = (sort: (classes: string) => string) => { try { return sort(`${x} ${y}`).trim().split(/\s+/)[0]; } catch { return undefined; } };
  return first(ORACLE.sortOld) === x && first(ORACLE.sortNew) === y;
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
      if (posB.get(wa[p]!)! > posB.get(wa[q]!)! && !(sortChangeExplainsPair(wa[p]!, wa[q]!) && sortersSwap(wa[p]!, wa[q]!))) return false;
    }
    changed = true;
    i = j;
  }
  return changed;
}

/** The composite the fixed alphaComposite documents: inputs clamped to their ranges, channels rounded. */
function clampedComposite(fg: any, bg: any): { r: number; g: number; b: number; a: number } {
  const cl = (x: number, hi: number) => Math.min(hi, Math.max(0, x));
  const fa = cl(fg.a, 1), ba = cl(bg.a, 1), a = fa + ba * (1 - fa);
  if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  const mix = (f: number, b: number) => Math.round((cl(f, 255) * fa + cl(b, 255) * ba * (1 - fa)) / a);
  return { r: mix(fg.r, bg.r), g: mix(fg.g, bg.g), b: mix(fg.b, bg.b), a };
}
const sameRgba = (x: any, y: any) => !!x && x.r === y.r && x.g === y.g && x.b === y.b && near(x.a, y.a);

/** Exact ratio by the code's luminance formula; a translucent fg is composited with clamped channels (alpha-clamp). */
function clampedContrast(fg: any, bg: any): number {
  return exactContrast(fg.a < 1 ? clampedComposite(fg, bg) : fg, bg);
}

// ---------- predicates ----------
type CasePred = (c: Case, o: Outcome, n: Outcome) => boolean;

/** An oklch() colour whose hue is negative: the one spelling the parser newly accepts. */
const NEG_OKLCH_HUE = /^(oklch\(\s*[\d.]+%?\s+[\d.]+\s+)(-[\d.]+)(.*)$/i;
const MALFORMED_NUM = /\d*\.\d*\.|(^|[^\d.])\.([^\d.]|$)/;
const wrapHue = (h: number) => ((h % 360) + 360) % 360;

/** Every field of the new value except `raw` equals what the new parser returns for a canonical spelling of the colour. */
function matchesCanonical(nv: unknown, canonical: string): boolean {
  if (!ORACLE.parseNew) return false;
  let want: unknown;
  try { want = ORACLE.parseNew(canonical); } catch { return false; }
  const strip = (v: any) => { const { raw: _raw, ...rest } = v ?? {}; return JSON.stringify(rest); };
  return strip(nv) === strip(want);
}

export function colorChangeExplains(input: string, o: Outcome, n: Outcome): boolean {
  const s = input.trim();
  if (o.ok && hasNaN(o.value) && !n.ok) return true; // NaN-producing input now rejected
  if (o.ok && !n.ok && /^#/.test(s) && /[^#0-9a-f]/i.test(s)) return true; // partial-parseInt hex now rejected
  if (!o.ok && n.ok) {
    // a negative oklch() hue is accepted, as the colour with that hue wrapped into [0, 360)
    const m = NEG_OKLCH_HUE.exec(s);
    return !!m && matchesCanonical(n.value, `${m[1]}${wrapHue(Number(m[2]))}${m[3]}`);
  }
  if (o.ok && n.ok) {
    const ov = o.value as any, nv = n.value as any;
    const orgba = ov?.rgba, nrgba = nv?.rgba;
    if (!rgbaInRange(nrgba) || !orgba) return false;
    // rgba channels: new is exactly the clamp of old, at least one old channel was out of range, and everything
    // else in the new value is what the new parser derives from those clamped channels
    const cl = (x: number, hi: number) => Math.min(hi, Math.max(0, x));
    const clampRel = !rgbaInRange(orgba) && (["r", "g", "b"] as const).every((k) => nrgba[k] === cl(orgba[k], 255)) && Math.abs(nrgba.a - cl(orgba.a, 1)) < 1e-6;
    if (clampRel) return matchesCanonical(nv, `rgba(${nrgba.r}, ${nrgba.g}, ${nrgba.b}, ${nrgba.a})`);
    // an out-of-range OKLCH lightness or hue: new is the colour with lightness clamped and hue wrapped
    const m = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+(-?[\d.]+)(?:deg)?(\s*\/\s*[\d.%]+)?\s*\)$/i.exec(s);
    if (m) {
      const L = Number(m[1]) / (m[2] ? 100 : 1), H = Number(m[4]);
      if (L > 1 || H >= 360 || H < 0) return matchesCanonical(nv, `oklch(${cl(L, 1)} ${m[3]} ${wrapHue(H)}${m[5] ?? ""})`);
    }
  }
  return false;
}

// Each of these fixtures has exactly one separately reachable dialog, #bd.
const delayedNavigationCases = new Set([
  "verify navigation later-timer-0", "verify navigation later-reload-30",
  "verify navigation later-veil-30", "verify navigation later-armed-veil", "verify navigation later-meta-refresh",
]);
const dialogErrors = ["ESCAPE_NOT_CLOSED", "FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE"];
const emptyNavigationReport = {
  passed: true, errorCount: 0, warningCount: 0, widgetsDiscovered: 2, codes: [], violations: [], partial: false,
};
const recoveredNavigationReport = {
  ...emptyNavigationReport, passed: false, errorCount: 3, codes: dialogErrors,
  violations: dialogErrors.map((code) => `error ${code} 1280x800 #bd`),
};

const CASE_PREDS: [IntendedId, CasePred][] = [
  ["partial-report-html", (c, o, n) => {
    if (c.exp !== "generateAuditReportHtml" || c.label !== "generateAuditReportHtml runtime" ||
        !o.ok || !n.ok || !isDeepStrictEqual(o.logs, n.logs)) return false;
    const { rep, multi } = c.input as { rep: KikuOracleReport; multi: MultiRouteVerifyReport };
    const routeReports = multi.routes.map(entry => entry.report);
    const routesPartial = routeReports.some(report => report.partial);
    if (!rep.partial && !routesPartial) return false;
    const before = o.value as { html: string; bytes: number; passed: boolean };
    if (typeof before?.html !== "string") return false;
    const partial = [true, routesPartial, ...routeReports.map(report => report.partial)];
    let index = 0;
    const html = before.html.replace(/<span class="badge badge-(pass|fail)">(?:PASSED|[0-9]+ FAILED|FAILED|PASS|FAIL)<\/span>/g,
      (badge, tone: "pass" | "fail") => {
        const position = index++;
        if (!partial[position]) return badge;
        if (tone === "pass") return '<span class="badge badge-warn">INCOMPLETE</span>';
        return `<span class="badge badge-fail">${position < 2 ? "FAILED" : "FAIL"} (partial)</span>`;
      });
    return index === partial.length && isDeepStrictEqual(n.value, { html, bytes: Buffer.byteLength(html), passed: false });
  }],
  ["partial-report-format", (c, o, n) => {
    if (!["formatOraclePretty", "formatOracleSarif", "formatMultiRoutePretty", "formatMultiRouteSarif"].includes(c.exp) ||
        !o.ok || !n.ok || typeof o.value !== "string" || typeof n.value !== "string" || !isDeepStrictEqual(o.logs, n.logs)) return false;
    const report = c.input as KikuOracleReport | MultiRouteVerifyReport;
    if (!report || typeof report !== "object" || !("summary" in report)) return false;
    const routes = "routes" in report ? report.routes.filter(r => r.report.partial) : [];
    if ("partial" in report ? !report.partial : !routes.length) return false;
    if (c.exp.endsWith("Sarif")) {
      const before = JSON.parse(o.value), after = JSON.parse(n.value);
      const props = "routes" in report ? { partial: true, partialRoutes: routes.map(r => r.route) } : { partial: true };
      if (!isDeepStrictEqual(after.runs?.[0]?.properties, props)) return false;
      delete after.runs[0].properties;
      return isDeepStrictEqual(before, after);
    }
    const expected = o.value.split("\n").map(line => {
      if (line.startsWith("kiku verify: ") || line.startsWith("kiku verify --routes: ")) {
        return line.replace(/: (PASSED|FAILED) /, report.summary.passed ? ": INCOMPLETE " : ": FAILED (partial) ");
      }
      for (const r of routes) {
        const status = r.report.summary.passed ? "PASS" : "FAIL";
        if (line.startsWith(`[${status}] ${r.route} (${r.url})`)) {
          return line.replace(`[${status}]`, r.report.summary.passed ? "[INCOMPLETE]" : "[FAIL (partial)]");
        }
      }
      return line;
    }).join("\n");
    return n.value === expected;
  }],
  ["oracle-navigation-recovery", (c, o, n) => {
    if (c.exp !== "KikuOracleEngine" || c.tags?.kind !== "oracle-navigation" || !delayedNavigationCases.has(c.label)) return false;
    const missedDialog = o.ok ? isDeepStrictEqual(o.value, emptyNavigationReport)
      : o.error === "evaluate: Execution context was destroyed, most likely because of a navigation";
    return missedDialog && n.ok && isDeepStrictEqual(n.value, recoveredNavigationReport) && isDeepStrictEqual(o.logs, n.logs);
  }],
  ["color-parse", (c, o, n) => c.exp === "parseCssColor" && typeof c.input === "string" && colorChangeExplains(c.input, o, n)],
  ["alpha-clamp", (c, o, n) => {
    if ((c.exp !== "alphaComposite" && c.exp !== "contrastRatio") || !o.ok || !n.ok) return false;
    const [fg, bg] = c.input as any[];
    if (rgbaInRange(fg) && rgbaInRange(bg)) return false;
    // new is exactly the composite of the clamped inputs, and at least one input was out of range
    if (c.exp === "alphaComposite") return sameRgba(n.value, clampedComposite(fg, bg));
    // contrastRatio composites a translucent fg first. Until the floor change it rounded to two decimals, so this
    // applies only to a run that does not also allow contrast-floor: the staged step for this one fix.
    return !ENABLED.has("contrast-floor") && fg.a < 1 && near(n.value as number, Number(clampedContrast(fg, bg).toFixed(2)));
  }],
  ["contrast-floor", (c, o, n) => {
    if (c.exp !== "contrastRatio" || !o.ok || !n.ok) return false;
    const [fg, bg] = c.input as any[];
    const x = clampedContrast(fg, bg);
    // the rule contrastRatio uses now (no nudge). 80fba2a floored with `+ 1e-12`; the two differ only for a ratio that
    // misses a grid point by less than 1e-12, and no differential case has one (the staged run checks that step).
    const floored = Math.floor(x * 100) / 100;
    // with a translucent, out-of-range fg the old composite used unclamped channels, so old may differ by more than a step
    const compositeWasClamped = fg.a < 1 && (!rgbaInRange(fg) || !rgbaInRange(bg));
    return Number.isFinite(x) && near(n.value as number, floored) && (compositeWasClamped || Math.abs((o.value as number) - floored) <= 0.011) && (o.value as number) !== (n.value as number);
  }],
  ["color-parse", (_c, o, n) => {
    // any export: old rejected a colour string that the claimed parser change now accepts
    const m = !o.ok ? /Unsupported CSS color format: (.+)$/.exec(o.error) : null;
    if (m && n.ok && NEG_OKLCH_HUE.test(m[1]!.trim())) return true;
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
  ["hash-canonical-revert", (c, o, n) => {
    // the same pair in the other direction: old (key-sorted) hashes agree, new hashes differ
    if (!(c.input as any)?.hashOrder || !o.ok || !n.ok) return false;
    const ov = o.value as any, nv = n.value as any;
    return ov.a === ov.b && ov.equal === true && nv.a !== nv.b && nv.equal === false;
  }],
];

type LeafPred = (c: Case, d: LeafDiff, all: readonly LeafDiff[], o: Outcome, n: Outcome) => boolean;

const HEX6 = /^#[0-9a-f]{6}$/i;
const hexRgb = (h: string) => ({ r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16) });

/** AAA palettes (minNormalContrast >= 7): the inks and high-contrast surfaces the fix re-solves may move, and only
 * away from what they are read against (darker on the light and high-contrast themes, lighter on dark). */
function paletteAaaLeaf(c: Case, d: LeafDiff, n: Outcome): boolean {
  const inp = c.input as any;
  if (c.exp !== "generateAccessiblePalette" || !(inp?.minNormalContrast >= 7) || !n.ok) return false;
  const moved =
    /\.(secondary)\.(light|dark)$/.exec(d.path) ??
    /\.inks\.(secondary|muted|danger|success)\.(high-contrast)$/.exec(d.path) ??
    /\.surfaces\.(accent|danger|success)\.(high-contrast)$/.exec(d.path);
  if (moved) {
    if (typeof d.old !== "string" || typeof d.new !== "string" || !HEX6.test(d.old) || !HEX6.test(d.new)) return false;
    const lo = lum(hexRgb(d.old)), ln = lum(hexRgb(d.new));
    return moved[2] === "dark" ? ln > lo : ln < lo;
  }
  const row = /^\$\.(contrastChecks|checks)\[(\d+)\]/.exec(d.path);
  if (row && typeof d.old === "number" && typeof d.new === "number") {
    const entry = (n.value as any)[row[1]!][Number(row[2])];
    const ink = Array.isArray(entry) ? entry[2] : entry?.ink;
    return /secondary|muted/.test(String(ink)) && d.new >= d.old;
  }
  if (typeof d.old === "string" && typeof d.new === "string") {
    // generated text: the same lines, where a differing line names a re-solved token and differs only in a hex colour
    const mask = (l: string) => l.replace(/#[0-9a-fA-F]{6}\b/g, "#");
    const A = d.old.split("\n"), B = d.new.split("\n");
    return A.length === B.length && A.some((l, i) => l !== B[i]) && A.every((l, i) => l === B[i] || (/secondary|muted|danger|success|accent/.test(l) && mask(l) === mask(B[i]!)));
  }
  return false;
}

const HEX12 = /^[0-9a-f]{12}$/;
const HASH_FIELD = /\.(contractHash|hash|beforeHash|afterHash)$/;
const HASH_LINE = /^(\s*"(?:contractHash|hash|beforeHash|afterHash)":\s*")([0-9a-f]{12})(",?)$/;

/** Old hashes seen with two different new hashes. An old hash fixes the contract's content, so its new hash has to be one value. */
const HASH_CONFLICTS = new Set<string>();
/** new hash -> old hash, and new hashes seen with two old ones. Reverting the key-sorted hash turns one old hash into one
 * new hash per key order, so there the new hash is the one that fixes the content and must pair with a single old hash. */
const HASH_BACK = new Map<string, string>();
const BACK_CONFLICTS = new Set<string>();
function learnHash(o: string, n: string): void {
  const prev = HASH_PAIRS.get(o);
  if (prev !== undefined && prev !== n) HASH_CONFLICTS.add(o);
  else HASH_PAIRS.set(o, n);
  const back = HASH_BACK.get(n);
  if (back !== undefined && back !== o) BACK_CONFLICTS.add(n);
  else HASH_BACK.set(n, o);
}

/** Serialized JSON (CLI stdout, a written file): a line that is one hash field differing only in its value pairs the two hashes. */
function learnHashLines(o: string, n: string): void {
  const A = o.split("\n"), B = n.split("\n");
  if (A.length !== B.length) return;
  for (let i = 0; i < A.length; i++) {
    if (A[i] === B[i]) continue;
    const a = HASH_LINE.exec(A[i]!), b = HASH_LINE.exec(B[i]!);
    if (a && b && a[1] === b[1] && a[3] === b[3]) learnHash(a[2]!, b[2]!);
  }
}
/** Exports whose result is solved against contrastRatio: floor instead of round moves a solution by a step. */
const SOLVERS = new Set(["solveOklchForContrast", "generateAccessiblePalette", "importDesignTokens", "scaffoldProject", "KIKU_PRESETS"]);

function hexDelta(a: string, b: string): number {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const x = p(a), y = p(b);
  return Math.max(...x.map((v, i) => Math.abs(v - y[i]!)));
}

/** Strings equal except colours within 2 per channel (hex, or the numbers inside rgb()/hsl()/oklch()) and bare decimals
 * within 0.02, which is what a contrast re-solve moves. A bare integer (a spacing step, a count) may not change. */
function isSolverStep(o: string, n: string): boolean {
  const re = /#[0-9a-fA-F]{6}\b|(?:rgba?|hsla?|oklch)\([^)]*\)|-?\d+\.\d+|-?\d+/g;
  if (o.replace(re, "#") !== n.replace(re, "#")) return false;
  const a = o.match(re) ?? [], b = n.match(re) ?? [];
  const nums = (t: string) => t.match(/-?\d+\.\d+|-?\d+/g) ?? [];
  let changed = false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!, y = b[i]!;
    if (x === y) continue;
    changed = true;
    if (x.startsWith("#") && y.startsWith("#")) { if (hexDelta(x, y) > 2) return false; continue; }
    if (/^[a-z]+\(/.test(x) && /^[a-z]+\(/.test(y)) {
      const p = nums(x), q = nums(y);
      if (x.replace(/-?\d+\.\d+|-?\d+/g, "#") !== y.replace(/-?\d+\.\d+|-?\d+/g, "#")) return false;
      if (p.some((v, k) => Math.abs(Number(v) - Number(q[k])) > (v.includes(".") || q[k]!.includes(".") ? 0.02 : 2))) return false;
      continue;
    }
    if (!x.includes(".") && !y.includes(".")) return false;
    if (Math.abs(Number(x) - Number(y)) > 0.02) return false;
  }
  return changed;
}

/** Number leaves a contrast re-solve can move: a colour channel, an OKLCH coordinate, a ratio. */
const SOLVED_NUMBER = /(\.(r|g|b|l|c|h)|\.oklch\[\d\]|[rR]atio)$/;

const LEAF_PREDS: [IntendedId, LeafPred][] = [
  // the case runs the check twice: without cwd, which used to throw, and with cwd = process.cwd(). The fix is
  // explained only when the new result without cwd is the new result with it.
  ["static-cwd", (c, d, _all, o, n) => {
    if (c.label !== "runStaticCheck no cwd" || !d.path.startsWith("$.noCwd") || !o.ok || !n.ok) return false;
    const ov = o.value as any, nv = n.value as any;
    return typeof ov?.noCwd?.threw === "string" && /path|argument|string/i.test(ov.noCwd.threw) && JSON.stringify(nv?.noCwd) === JSON.stringify(nv?.withCwd);
  }],
  ["palette-aaa", (c, d, _all, _o, n) => paletteAaaLeaf(c, d, n)],
  ["hash-canonical", (_c, d) => typeof d.old === "string" && typeof d.new === "string" && d.old !== d.new && !HASH_CONFLICTS.has(d.old) && (substituteHashes(d.old) === d.new || (HASH_FIELD.test(d.path) && HASH_PAIRS.get(d.old) === d.new))],
  ["hash-canonical-revert", (_c, d) => typeof d.old === "string" && typeof d.new === "string" && d.old !== d.new && !BACK_CONFLICTS.has(d.new) && (HASH_FIELD.test(d.path) ? HEX12.test(d.new) && HASH_BACK.get(d.new) === d.old : substituteHashes(d.old) === d.new)],
  ["elements-script", (_c, d) => {
    if (typeof d.old !== "string" || typeof d.new !== "string") return false;
    const swapped = substituteScripts(d.old);
    return swapped !== d.old && substituteHashes(swapped) === d.new;
  }],
  ["sort-order", (_c, d) => typeof d.old === "string" && typeof d.new === "string" && isSortReorder(substituteHashes(d.old), d.new)],
  ["contrast-floor", (_c, d) => {
    // a reported ratio, not a threshold: a path that ends in a minimum or a required value is never one
    if (typeof d.old === "number" && typeof d.new === "number") return /(ratio|actual|contrast)$/i.test(d.path) && isFloorOfRound(d.old, d.new);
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
    if (typeof d.old === "number" && typeof d.new === "number") return SOLVED_NUMBER.test(d.path) && Math.abs(d.old - d.new) <= (/\.(r|g|b)$/.test(d.path) ? 2 : /[rR]atio$/.test(d.path) ? 0.1 : 0.02);
    return typeof d.old === "string" && typeof d.new === "string" && isSolverStep(substituteHashes(d.old), d.new);
  }],
];

/** Sizes and digests of content. A new value is explained only when it is the size or digest of a content
 * string that the same new output carries, so a wrong digest, or a digest that moved without its content, is not. */
const DERIVED = /\.(integrity|bytes|gzipBytes)$/;
const DERIVED_LINE = /^\s*"(integrity|bytes|gzipBytes)":\s*(.+?),?$/;

/** JSON text of every size and digest that some content string in `value` has. */
function derivedValuesOf(value: unknown): Set<string> {
  const out = new Set<string>();
  const add = (content: string) => {
    const buf = Buffer.from(content, "utf8");
    out.add(JSON.stringify(buf.length));
    out.add(JSON.stringify(gzipSync(buf, { level: 9 }).length));
    out.add(JSON.stringify(`sha256-${createHash("sha256").update(buf).digest("base64")}`));
  };
  const walk = (v: unknown, key: string, depth: number) => {
    if (depth > 8) return;
    if (typeof v === "string") { if (key === "content" || /\.(js|css|json|html|ts|md)$/.test(key)) add(v); return; }
    if (Array.isArray(v)) { for (const x of v) walk(x, key, depth + 1); return; }
    if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, k, depth + 1);
  };
  walk(value, "", 0);
  return out;
}

/** A manifest serialized into one string: after hash substitution only size and digest lines differ, each to a verified value. */
function isDerivedText(o: string, n: string, verified: () => Set<string>): boolean {
  const A = substituteHashes(o).split("\n"), B = n.split("\n");
  if (A.length !== B.length) return false;
  let changed = false;
  for (let i = 0; i < A.length; i++) {
    if (A[i] === B[i]) continue;
    const a = DERIVED_LINE.exec(A[i]!), b = DERIVED_LINE.exec(B[i]!);
    if (!a || !b || a[1] !== b[1] || !verified().has(b[2]!)) return false;
    changed = true;
  }
  return changed;
}

export function classify(c: Case, o: Outcome, n: Outcome, diffs: readonly LeafDiff[]): Verdict {
  if (diffs.length === 0) return { kind: "same" };
  for (const [id, p] of CASE_PREDS) if (ENABLED.has(id) && p(c, o, n)) return { kind: "intended", ids: [id] };
  // learn hash pairs this case exposes in hash fields, so the same hash inside strings substitutes too
  for (const d of diffs) {
    if (typeof d.old !== "string" || typeof d.new !== "string") continue;
    if (HASH_FIELD.test(d.path) && HEX12.test(d.old) && HEX12.test(d.new)) learnHash(d.old, d.new);
    else learnHashLines(d.old, d.new);
  }
  const ids = new Set<IntendedId>();
  const residual: LeafDiff[] = [];
  const derived: LeafDiff[] = [];
  let verifiedSet: Set<string> | undefined;
  const verified = () => (verifiedSet ??= n.ok ? derivedValuesOf(n.value) : new Set<string>());
  // A contract hash is a digest of the contract's content. When no predicate for a change to the hash itself is
  // allowed, a new hash is explained only next to an explained change of content in the same case.
  const hashFollows: LeafDiff[] = [];
  const hashOnly = (d: LeafDiff) => typeof d.old === "string" && typeof d.new === "string" && d.old !== d.new && !HASH_CONFLICTS.has(d.old) && ((HASH_FIELD.test(d.path) && HASH_PAIRS.get(d.old) === d.new) || substituteHashes(d.old) === d.new);
  for (const d of diffs) {
    if (DERIVED.test(d.path)) {
      if (verified().has(JSON.stringify(d.new))) derived.push(d); else residual.push(d);
      continue;
    }
    if (!HASH_CHANGE_IDS.some((id) => ENABLED.has(id)) && hashOnly(d)) { hashFollows.push(d); continue; }
    if (typeof d.old === "string" && typeof d.new === "string" && isDerivedText(d.old, d.new, verified)) { derived.push(d); continue; }
    const hit = LEAF_PREDS.find(([id, p]) => ENABLED.has(id) && p(c, d, diffs, o, n));
    if (hit) ids.add(hit[0]); else residual.push(d);
  }
  // sizes, digests and hashes follow content: with no explained content change in the case there is nothing for them to follow
  if (residual.length === 0 && (ids.size > 0 || derived.length + hashFollows.length === 0)) return { kind: "intended", ids: [...ids] };
  return { kind: "unexplained", residual: [...residual, ...derived, ...hashFollows] };
}
