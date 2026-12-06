// Exhaustive and slow invariant checks for the pure core modules.
// usage: bun run scripts/audit/invariants-core.ts [--quick]
//   --quick  runs the sRGB cube checks on a 52^3 sub-lattice instead of all 2^24 colors.
//
// Prints one line per invariant: id, verdict, status, counts. Exits 1 when an invariant that is not
// listed in KNOWN_COUNTEREXAMPLES is violated or when a checker fails to reject its deliberately broken
// variant. A known counterexample that stops reproducing prints KNOWN-CEX-GONE (update the list) but
// does not change the exit code.
import { readFileSync } from "node:fs";
import ts from "typescript";
import { contrastRatio, oklchToRgba, parseCssColor, relativeLuminance, rgbaToOklch } from "../../src/color.ts";
import { emitContractCss } from "../../src/compiler.ts";
import { parseContractBoundary } from "../../src/contract.ts";
import { diffContracts } from "../../src/contract-diff.ts";
import { auditContractMatrix } from "../../src/doctor.ts";
import { exportDtcgTokens } from "../../src/dtcg.ts";
import { exportCssVariablesOnly, exportFigmaVariablesJson, exportTailwindV4ThemeCss } from "../../src/exporters.ts";
import { sortKikuClasses } from "../../src/format-classes.ts";
import { importDesignTokens } from "../../src/importer.ts";
import { generateAccessiblePalette, rgbaToHex } from "../../src/palette.ts";
import { KIKU_PRESETS } from "../../src/presets.ts";
import { generateContractDts } from "../../src/typegen.ts";
import type { CompiledContract, ContractInput, RgbaColor } from "../../src/types.ts";

const QUICK = process.argv.includes("--quick");
const STEP = QUICK ? 5 : 1;

type Verdict = "deductive" | "exhaustive" | "tested" | "counterexample";
const KNOWN_COUNTEREXAMPLES = new Set<string>([]);
let exitCode = 0;
function report(id: string, verdict: Verdict, ok: boolean, detail: string): void {
  const known = KNOWN_COUNTEREXAMPLES.has(id);
  let status = ok ? "ok" : "VIOLATED";
  if (known && ok) status = "KNOWN-CEX-GONE";
  else if (known && !ok) status = "known-cex";
  else if (!ok) exitCode = 1;
  console.log(`${id.padEnd(34)} ${verdict.padEnd(14)} ${status.padEnd(14)} ${detail}`);
}
function mustReject(family: string, rejected: boolean): void {
  console.log(`${`  broken-variant:${family}`.padEnd(34)} ${"".padEnd(14)} ${(rejected ? "rejected" : "NOT-REJECTED").padEnd(14)}`);
  if (!rejected) exitCode = 1;
}

// ---------------------------------------------------------------------------
// Family 1: luminance, contrast, OKLCH, hex over the sRGB cube.
// ---------------------------------------------------------------------------
interface ColorImpl {
  lum(c: RgbaColor): number;
  cr(fg: RgbaColor, bg: RgbaColor): number;
  toOklch(c: RgbaColor): readonly [number, number, number, number];
  fromOklch(L: number, C: number, H: number): RgbaColor;
  toHex(c: RgbaColor): string;
  parseHex(s: string): RgbaColor;
}
const REAL: ColorImpl = {
  lum: relativeLuminance, cr: contrastRatio, toOklch: rgbaToOklch,
  fromOklch: (L, C, H) => oklchToRgba(L, C, H), toHex: rgbaToHex, parseHex: (s) => parseCssColor(s).rgba,
};

// Independent reference: written from the WCAG 2.x definition, not from color.ts.
const REF_LIN = Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
const refLum = (r: number, g: number, b: number) => 0.2126 * REF_LIN[r]! + 0.7152 * REF_LIN[g]! + 0.0722 * REF_LIN[b]!;
const THRESHOLDS = [3, 4.5, 7] as const;
const WHITE: RgbaColor = { r: 255, g: 255, b: 255, a: 1 };
const BLACK: RgbaColor = { r: 0, g: 0, b: 0, a: 1 };

interface CubeStats {
  n: number;
  lumBad: number; lumMin: number; lumMax: number; monoViolations: number; monoPairs: number;
  unsound: number; incomplete: number; minGap: Record<string, number>; maxErr: number; overshoot: number; nudgeChanged: number; asym: number;
  oklchBad: number; hueOut: number; hueOutExample: string; rtHist: number[]; rtMaxExample: string;
  hexBad: number;
  aaaWhiteMaxY: number; aaaBlackMinY: number; aaaImpossible: number;
}
function cubeCheck(impl: ColorImpl, step: number, opts: { hex: boolean }): CubeStats {
  const s: CubeStats = {
    n: 0, lumBad: 0, lumMin: Infinity, lumMax: -Infinity, monoViolations: 0, monoPairs: 0,
    unsound: 0, incomplete: 0, minGap: { "3": Infinity, "4.5": Infinity, "7": Infinity }, maxErr: 0, overshoot: 0, nudgeChanged: 0, asym: 0,
    oklchBad: 0, hueOut: 0, hueOutExample: "", rtHist: [0, 0, 0, 0, 0], rtMaxExample: "", hexBad: 0,
    aaaWhiteMaxY: -1, aaaBlackMinY: 2, aaaImpossible: 0,
  };
  let rtMax = -1;
  for (let r = 0; r < 256; r += step) for (let g = 0; g < 256; g += step) for (let b = 0; b < 256; b += step) {
    s.n++;
    const c: RgbaColor = { r, g, b, a: 1 };
    const L = impl.lum(c);
    if (!Number.isFinite(L) || L < 0 || L > 1) s.lumBad++;
    if (L < s.lumMin) s.lumMin = L;
    if (L > s.lumMax) s.lumMax = L;
    for (const [dr, dg, db] of [[step, 0, 0], [0, step, 0], [0, 0, step]] as const) {
      if (r + dr > 255 || g + dg > 255 || b + db > 255) continue;
      s.monoPairs++;
      if (impl.lum({ r: r + dr, g: g + dg, b: b + db, a: 1 }) < L) s.monoViolations++;
    }
    const Y = refLum(r, g, b);
    for (const [bg, Yb] of [[WHITE, 1], [BLACK, 0]] as const) {
      const F = impl.cr(c, bg);
      if (F !== impl.cr(bg, c)) s.asym++;
      const R = Y > Yb ? (Y + 0.05) / (Yb + 0.05) : (Yb + 0.05) / (Y + 0.05);
      if (R - F > s.maxErr) s.maxErr = R - F;
      if (F > R + 1e-12) s.overshoot++;
      if (Math.floor(R * 100) !== Math.floor((R + 1e-12) * 100)) s.nudgeChanged++; // what the old `+ 1e-12` would change
      for (const T of THRESHOLDS) {
        if (F >= T && R < T) s.unsound++;
        if (R >= T && F < T) s.incomplete++;
        const gap = Math.abs(R - T);
        if (gap < s.minGap[String(T)]!) s.minGap[String(T)] = gap;
      }
    }
    // AAA band: c as background, best foreground is white or black.
    const vsW = impl.cr(WHITE, c), vsB = impl.cr(BLACK, c);
    if (vsW >= 7 && Y > s.aaaWhiteMaxY) s.aaaWhiteMaxY = Y;
    if (vsB >= 7 && Y < s.aaaBlackMinY) s.aaaBlackMinY = Y;
    if (vsW < 7 && vsB < 7) s.aaaImpossible++;

    const o = impl.toOklch(c);
    if (!o.every(Number.isFinite) || o[0] < 0 || o[0] > 1 || o[1] < 0) s.oklchBad++;
    if (o[2] < 0 || o[2] >= 360) { s.hueOut++; if (!s.hueOutExample) s.hueOutExample = `rgb(${r},${g},${b})->H=${o[2]}`; }
    const back = impl.fromOklch(o[0], o[1], o[2]);
    const err = Math.max(Math.abs(back.r - r), Math.abs(back.g - g), Math.abs(back.b - b));
    s.rtHist[Math.min(err, 4)]!++;
    if (err > rtMax) { rtMax = err; s.rtMaxExample = `rgb(${r},${g},${b})->rgb(${back.r},${back.g},${back.b})`; }
    if (opts.hex) {
      const p = impl.parseHex(impl.toHex(c));
      if (p.r !== r || p.g !== g || p.b !== b || p.a !== 1) s.hexBad++;
    }
  }
  return s;
}

function runColorFamily(): void {
  // C1: LUT equals the formula and is strictly increasing, domain = 256 byte values.
  let lutBad = 0, lutNonIncreasing = 0;
  for (let i = 0; i < 256; i++) {
    const viaLib = relativeLuminance({ r: i, g: i, b: i, a: 1 });
    if (viaLib !== refLum(i, i, i)) lutBad++;
    if (i > 0 && !(REF_LIN[i]! > REF_LIN[i - 1]!)) lutNonIncreasing++;
  }
  report("C1-lut-formula-increasing", "exhaustive", lutBad === 0 && lutNonIncreasing === 0, `domain=256 gray levels, mismatches=${lutBad}, non-increasing steps=${lutNonIncreasing}`);
  let gammaBad = 0;
  for (let i = 0; i < 256; i++) if (0.2126 * (i / 255) ** 2.2 + 0.7152 * (i / 255) ** 2.2 + 0.0722 * (i / 255) ** 2.2 !== refLum(i, i, i)) gammaBad++;
  mustReject("lut-pure-gamma-2.2", gammaBad > 0);

  const t0 = performance.now();
  const s = cubeCheck(REAL, STEP, { hex: true });
  const secs = ((performance.now() - t0) / 1000).toFixed(1);
  const dom = `domain=${s.n} opaque colors${QUICK ? " (QUICK lattice)" : ""} in ${secs}s`;
  const v: Verdict = QUICK ? "tested" : "exhaustive";
  report("C2-lum-range", v, s.lumBad === 0, `${dom}, out-of-[0,1]=${s.lumBad}, min=${s.lumMin}, max=${s.lumMax}`);
  report("C3-lum-monotone", v, s.monoViolations === 0, `adjacent pairs=${s.monoPairs}, decreasing=${s.monoViolations}`);
  report("C4-contrast-floor-sound", v, s.unsound === 0 && s.incomplete === 0 && s.overshoot === 0 && s.maxErr < 0.01,
    `vs white+black, T=3/4.5/7: unsound=${s.unsound} incomplete=${s.incomplete} overshoot=${s.overshoot} maxErr=${s.maxErr.toExponential(3)} ` +
    `minGap3=${s.minGap["3"]!.toExponential(2)} minGap4.5=${s.minGap["4.5"]!.toExponential(2)} minGap7=${s.minGap["7"]!.toExponential(2)} nudgeChanged=${s.nudgeChanged}`);
  report("C5-contrast-symmetric-opaque", v, s.asym === 0, `asymmetric pairs=${s.asym} of ${2 * s.n}`);
  report("C7-oklch-roundtrip-bound", v, s.rtHist[3]! + s.rtHist[4]! === 0,
    `max-channel-error histogram [0,1,2,3,>=4]=[${s.rtHist.join(",")}], worst ${s.rtMaxExample}`);
  report("C8-oklch-hue-range", v, s.hueOut === 0 && s.oklchBad === 0, `H outside [0,360)=${s.hueOut} (${s.hueOutExample}), other range faults=${s.oklchBad}`);
  report("C9-hex-roundtrip", v, s.hexBad === 0, `parseCssColor(rgbaToHex(c)) != c: ${s.hexBad}`);
  report("C15-aaa-band", v, s.aaaWhiteMaxY <= 0.1 && s.aaaBlackMinY >= 0.3,
    `max bg Y with white>=7: ${s.aaaWhiteMaxY.toFixed(6)}, min bg Y with black>=7: ${s.aaaBlackMinY.toFixed(6)}, bg colors with no AAA fg: ${s.aaaImpossible}`);

  // Broken variants, run through the same checker on the coarse lattice.
  const coarse = 15;
  const wrongCoef: ColorImpl = { ...REAL, lum: (c) => 0.3126 * REF_LIN[c.r]! + 0.7152 * REF_LIN[c.g]! + 0.0722 * REF_LIN[c.b]! };
  mustReject("lum-wrong-coefficient(range)", cubeCheck(wrongCoef, coarse, { hex: false }).lumBad > 0);
  const negCoef: ColorImpl = { ...REAL, lum: (c) => 0.2126 * REF_LIN[c.r]! + 0.7152 * REF_LIN[c.g]! - 0.0722 * REF_LIN[c.b]! };
  mustReject("lum-negative-coefficient(monotone)", cubeCheck(negCoef, coarse, { hex: false }).monoViolations > 0);
  const roundedCr: ColorImpl = {
    ...REAL, cr: (fg, bg) => {
      const l1 = relativeLuminance(fg), l2 = relativeLuminance(bg);
      return Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2));
    },
  };
  mustReject("contrast-round-not-floor", cubeCheck(roundedCr, 1, { hex: false }).unsound > 0);
  const coarseL: ColorImpl = { ...REAL, toOklch: (c) => { const o = rgbaToOklch(c); return [Math.round(o[0] * 100) / 100, o[1], o[2], o[3]]; } };
  mustReject("oklch-L-rounded-to-2dp", cubeCheck(coarseL, coarse, { hex: false }).rtHist[3]! + cubeCheck(coarseL, coarse, { hex: false }).rtHist[4]! > 0);
  const rawHue: ColorImpl = { ...REAL, toOklch: (c) => { const o = rgbaToOklch(c); return [o[0], o[1], o[2] > 180 ? o[2] - 360 : o[2], o[3]]; } };
  mustReject("oklch-hue-not-wrapped", cubeCheck(rawHue, coarse, { hex: false }).hueOut > 0);
  const nibbleHex: ColorImpl = { ...REAL, toHex: (c) => rgbaToHex({ ...c, r: c.r & 0xf0 }) };
  mustReject("hex-drops-low-nibble", cubeCheck(nibbleHex, coarse, { hex: true }).hexBad > 0);
}

// C4b/C4c: for every pair of opaque sRGB colors, the floored contrastRatio F meets a threshold T only if the exact ratio
// R does (C4b, soundness) and whenever it does (C4c, completeness). T is 3, 4.5, 7, and 21 (black on white).
// The proof has three parts:
//  1. Search. For a fixed darker luminance Yd the float ratio (Yl+0.05)/(Yd+0.05) increases with Yl, and so does F, so
//     for each T only the lighter luminances that bracket T*(Yd+0.05)-0.05 decide whether some pair is misreported.
//     A two-pointer sweep over the sorted luminances visits every bracketing pair, and also every pair whose float
//     ratio lies within NEAR of T. contrastRatio computes the same float expression (color.ts:30-36).
//  2. Error bound. The float ratio differs from the exact one by less than floatErrorBound(R), derived from the measured
//     error of the 256 channel values plus the rounding of each operation. It is below NEAR, so outside NEAR the sign
//     of float R - T is the sign of exact R - T, and the sweep's float comparison decides those pairs.
//  3. Exact check. Every pair within NEAR of T is decided with integer arithmetic (EXACT_*), and F is compared with that.
// C4d runs the same sweep for every two-decimal grid point in (1, 21].
const NEAR = 1e-12;
// Exact WCAG luminance, scaled. lin(c) = c / 255 / 12.92 = 100c / 329460 for c <= 10, and lin(255) = 1, are exact
// integers at this scale; every other channel is ((c/255 + 0.055) / 1.055)^2.4, floored, with an error below one unit.
const EXACT_SCALE = 329460n * 10n ** 40n;
const EXACT_RATIONAL = (c: number) => c <= 10 || c === 255;
const EXACT_LIN: bigint[] = Array.from({ length: 256 }, (_, c) => {
  if (c <= 10) return (BigInt(c) * 100n * EXACT_SCALE) / 329460n;
  if (c === 255) return EXACT_SCALE;
  const p = BigInt(1000 * c + 14025), q = 269025n; // (c/255 + 0.055) / 1.055 = p / q
  const n = (p ** 12n * EXACT_SCALE ** 5n) / q ** 12n; // x^2.4 = (x^12)^(1/5)
  let x = 1n << BigInt(Math.ceil(n.toString(2).length / 5) + 1);
  for (;;) { const y = (4n * x + n / x ** 4n) / 5n; if (y >= x) return x; x = y; }
});
type ExactOracle = (lighter: number, darker: number, k: number) => { sign: number; gap: number } | null;
/** Sign and size of exact R - k/100 for two colors given as 0xRRGGBB, or null when the integer error could decide it. */
export function exactOracleWith(kr: bigint): ExactOracle {
  const y = (c: number) => kr * EXACT_LIN[c >> 16]! + 7152n * EXACT_LIN[(c >> 8) & 255]! + 722n * EXACT_LIN[c & 255]!; // Y * 10^4 * SCALE
  const rational = (c: number) => EXACT_RATIONAL(c >> 16) && EXACT_RATIONAL((c >> 8) & 255) && EXACT_RATIONAL(c & 255);
  return (l, d, k) => {
    const den = 100n * (y(d) + 500n * EXACT_SCALE);
    const diff = 100n * (y(l) + 500n * EXACT_SCALE) - BigInt(k) * (y(d) + 500n * EXACT_SCALE);
    const abs = diff < 0n ? -diff : diff;
    if (!(rational(l) && rational(d)) && abs <= BigInt(100 + k) * 10_000n) return null;
    return { sign: diff > 0n ? 1 : diff < 0n ? -1 : 0, gap: Number((diff * 10n ** 30n) / den) / 1e30 };
  };
}
const EXACT = exactOracleWith(2126n);
/** Largest |float lin(c) - exact lin(c)| over the 256 channel values (REF_LIN equals color.ts, checked by C1 and below). */
function linError(): number {
  let worst = 0;
  for (let c = 0; c < 256; c++) {
    const x = REF_LIN[c]!;
    if (x === 0) continue;
    const e = Math.floor(Math.log2(x)) - 52, m = BigInt(x / 2 ** e); // x = m * 2^e exactly, m < 2^53
    const scaled = e >= 0 ? m * EXACT_SCALE * 2n ** BigInt(e) : (m * EXACT_SCALE) / 2n ** BigInt(-e);
    const units = scaled - EXACT_LIN[c]!;
    worst = Math.max(worst, (Math.abs(Number(units)) + 2) / Number(EXACT_SCALE));
  }
  return worst;
}
/** |float ratio - exact ratio| < floatErrorBound(R) for every opaque pair. Y = sum of three rounded products and two
 * rounded sums (each rounding <= 2^-53 for values <= 1, coefficient errors <= 2^-55 each: 2^-50 covers them); then
 * Y + 0.05 (0.05 off by <= 2^-58, one rounding <= 2^-53); then one rounded division. */
function floatErrorBoundWith(eLin: number): (R: number) => number {
  const eN = eLin + 2 ** -50 + 2 ** -58 + 2 ** -53;
  return (R) => (eN * (1 + R + 1e-9)) / (0.05 - eN) + (R + 1e-9) * 2 ** -53;
}

/** The luminances of `colors` in ascending order, and the color at each position (equal luminances keep both colors). */
function sortedByLuminance(colors: Uint32Array): { ys: Float64Array; cs: Uint32Array } {
  const lum = Float64Array.from(colors, (c) => relativeLuminance({ r: c >> 16, g: (c >> 8) & 255, b: c & 255, a: 1 }));
  const ys = Float64Array.from(lum).sort();
  const cs = new Uint32Array(ys.length), taken = new Uint8Array(ys.length);
  for (let i = 0; i < lum.length; i++) {
    let lo = 0, hi = ys.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (ys[mid]! < lum[i]!) lo = mid + 1; else hi = mid; }
    while (taken[lo]) lo++;
    taken[lo] = 1;
    cs[lo] = colors[i]!;
  }
  return { ys, cs };
}
let SORTED_CACHE: { colors: Uint32Array; ys: Float64Array; cs: Uint32Array } | undefined;
function sortedCached(colors: Uint32Array) {
  if (SORTED_CACHE?.colors !== colors) SORTED_CACHE = { colors, ...sortedByLuminance(colors) };
  return SORTED_CACHE;
}
interface SweepRow { below: number; above: number; unsound: number; incomplete: number; near: number; unresolved: number; maxDev: number; maxAbs: number; libMismatch: number; ex: string }
/** The reported ratio of a pair, given its float ratio R and the two colors (0xRRGGBB, lighter first). */
type Reported = (R: number, lighter: number, darker: number) => number;
const rgbOf = (c: number): RgbaColor => ({ r: c >> 16, g: (c >> 8) & 255, b: c & 255, a: 1 });
const REAL_REPORTED: Reported = (_R, l, d) => contrastRatio(rgbOf(l), rgbOf(d));
const formula = (f: (R: number) => number): Reported => (R) => f(R);
/** Sweep every grid ratio k/100 in ks over all pairs of `colors` (0xRRGGBB, any order). With `crossCheck`, every pair
 * within NEAR also compares `reported` with it (libMismatch). */
export function contrastSweep(colors: Uint32Array, ks: readonly number[], reported: Reported, oracle: ExactOracle, bound: (R: number) => number, crossCheck?: Reported) {
  const { ys, cs } = sortedCached(colors);
  const n = ys.length;
  const out = new Map<number, SweepRow>();
  for (const k of ks) {
    const G = k / 100;
    const row: SweepRow = { below: Infinity, above: Infinity, unsound: 0, incomplete: 0, near: 0, unresolved: 0, maxDev: 0, maxAbs: 0, libMismatch: 0, ex: "" };
    const judge = (j: number, i: number) => {
      const R = (ys[j]! + 0.05) / (ys[i]! + 0.05);
      let sign = Math.sign(R - G), gap = R - G;
      const F = reported(R, cs[j]!, cs[i]!);
      if (Math.abs(R - G) < NEAR) {
        row.near++;
        if (crossCheck && crossCheck(R, cs[j]!, cs[i]!) !== F) row.libMismatch++;
        const e = oracle(cs[j]!, cs[i]!, k);
        if (!e) { row.unresolved++; return; }
        sign = e.sign; gap = e.gap;
        row.maxDev = Math.max(row.maxDev, Math.abs((R - G) - e.gap) / bound(G));
        row.maxAbs = Math.max(row.maxAbs, Math.abs((R - G) - e.gap));
      }
      if (sign < 0) row.below = Math.min(row.below, -gap); else row.above = Math.min(row.above, gap);
      if (F >= G !== sign >= 0) {
        if (sign < 0) row.unsound++; else row.incomplete++;
        if (!row.ex) row.ex = `#${cs[j]!.toString(16).padStart(6, "0")} on #${cs[i]!.toString(16).padStart(6, "0")} reports ${F}, exact R ${sign < 0 ? "<" : ">="} ${G}`;
      }
    };
    let j = 0;
    for (let i = 0; i < n; i++) {
      const yd = ys[i]!;
      if (G * (yd + 0.05) - 0.05 > 1 + 1e-9) break;
      if (j < i) j = i;
      while (j < n && (ys[j]! + 0.05) / (yd + 0.05) < G) j++;
      // the bracketing pair on each side, then any further pair whose float ratio is still within NEAR
      for (let m = j - 1; m >= i && (m === j - 1 || G - (ys[m]! + 0.05) / (yd + 0.05) < NEAR); m--) judge(m, i);
      for (let m = j; m < n && (m === j || (ys[m]! + 0.05) / (yd + 0.05) - G < NEAR); m++) judge(m, i);
    }
    out.set(k, row);
  }
  return out;
}
const LIB_FLOOR = formula((R) => Math.floor(R * 100) / 100); // the rule at color.ts:36
// The pairs that reported a threshold they miss under the old `+ 1e-12` rule, one per threshold (lighter, darker), found
// by the full search. QUICK mode adds them to its lattice.
export const C4B_PAIRS = [["#89bb09", "#8212db", 3], ["#898cb8", "#3e2217", 4.5], ["#63d2ad", "#013740", 7]] as const;
// The six pairs the plain floor misjudges at other two-decimal grid points (C4d), found by the full search.
export const C4D_PAIRS = [["#f19dd8", "#699bb9"], ["#bee071", "#a45ce3"], ["#818513", "#293b0d"], ["#dc26b5", "#29047e"], ["#5ff9af", "#af169b"], ["#7afbe0", "#8f0511"]] as const;
function sweepColors(): Uint32Array {
  const extra = QUICK ? [...C4B_PAIRS, ...C4D_PAIRS].flatMap(([l, d]) => [l, d]).map((h) => parseInt(h.slice(1), 16)) : [];
  const out: number[] = [];
  for (let r = 0; r < 256; r += STEP) for (let g = 0; g < 256; g += STEP) for (let b = 0; b < 256; b += STEP) out.push((r << 16) | (g << 8) | b);
  // 0 and 255 on every channel (black, white) are on the lattice; the C4b colors are added once
  return Uint32Array.from(new Set([...out, ...extra]));
}
function runContrastPairFamily(): void {
  const colors = sweepColors();
  let lumMismatch = 0;
  for (const c of colors) if (relativeLuminance({ r: c >> 16, g: (c >> 8) & 255, b: c & 255, a: 1 }) !== refLum(c >> 16, (c >> 8) & 255, c & 255)) lumMismatch++;
  const eLin = linError();
  const bound = floatErrorBoundWith(eLin);
  console.log(`    float error: max |lin(c) - exact| = ${eLin.toExponential(3)}, bound on |float R - exact R| at R = 3/4.5/7/21: ${[3, 4.5, 7, 21].map((R) => bound(R).toExponential(2)).join("/")}, NEAR = ${NEAR}, colors where relativeLuminance != reference: ${lumMismatch}`);
  for (const [l, d, T] of C4B_PAIRS) console.log(`    C4b pair T=${T}: contrastRatio(${l}, ${d}) = ${contrastRatio(parseCssColor(l).rgba, parseCssColor(d).rgba)}, float R = ${(parseCssColor(l).relativeLuminance + 0.05) / (parseCssColor(d).relativeLuminance + 0.05)}, exact R - T = ${EXACT(parseInt(l.slice(1), 16), parseInt(d.slice(1), 16), Math.round(T * 100))!.gap.toExponential(3)}`);
  const v: Verdict = QUICK ? "tested" : "exhaustive";
  const dom = (secs: string) => `domain=all ${colors.length}*(${colors.length}+1)/2 unordered opaque pairs${QUICK ? " (QUICK lattice + the C4b and C4d colors)" : ""} in ${secs}s`;
  const KS = [300, 450, 700, 2100];
  const t0 = performance.now();
  const res = contrastSweep(colors, KS, REAL_REPORTED, EXACT, bound);
  const secs = ((performance.now() - t0) / 1000).toFixed(1);
  const rows = KS.map((k) => res.get(k)!);
  const exactOk = lumMismatch === 0 && bound(21) < NEAR && rows.every((r) => r.unresolved === 0 && r.maxDev <= 1);
  const show = (k: number, r: SweepRow) => `T=${k / 100}: ${r.unsound}/${r.incomplete} (nearest exact R below by ${r.below.toExponential(3)}, above by ${r.above.toExponential(3)}, ${r.near} pairs within NEAR checked exactly)`;
  report("C4b-contrast-sound-all-pairs", v, exactOk && rows.every((r) => r.unsound === 0),
    `${dom(secs)}; pairs reported as meeting T whose exact R misses it: ${KS.map((k, i) => `T=${k / 100}: ${rows[i]!.unsound}`).join(", ")}`);
  report("C4c-contrast-complete-all-pairs", v, exactOk && rows.every((r) => r.incomplete === 0),
    `pairs with exact R >= T reported below T: ${KS.map((k, i) => `T=${k / 100}: ${rows[i]!.incomplete}`).join(", ")}; unsound/incomplete and margins: ${KS.map((k, i) => show(k, rows[i]!)).join("; ")}; unresolved=${rows.reduce((a, r) => a + r.unresolved, 0)}, max |float R - exact R| on those pairs = ${Math.max(...rows.map((r) => r.maxAbs)).toExponential(2)} (${Math.max(...rows.map((r) => r.maxDev)).toFixed(4)} of the bound)`);
  // Broken variants: the old `+ 1e-12` nudge and rounding are unsound, flooring minus 0.01 is incomplete, and an exact
  // oracle with a wrong red coefficient disagrees with the float ratio by more than the error bound.
  const nudged = contrastSweep(colors, KS, formula((R) => Math.floor((R + 1e-12) * 100) / 100), EXACT, bound);
  mustReject("contrast-floor-plus-1e-12(all-pairs)", KS.some((k) => nudged.get(k)!.unsound > 0));
  mustReject("contrast-round-not-floor(all-pairs)", KS.some((k) => contrastSweep(colors, [k], formula((R) => Number(R.toFixed(2))), EXACT, bound).get(k)!.unsound > 0));
  mustReject("contrast-floor-minus-0.01(all-pairs)", KS.some((k) => contrastSweep(colors, [k], formula((R) => Math.floor(R * 100) / 100 - 0.01), EXACT, bound).get(k)!.incomplete > 0));
  mustReject("contrast-exact-oracle-wrong-coefficient", KS.some((k) => contrastSweep(colors, [k], LIB_FLOOR, exactOracleWith(2200n), bound).get(k)!.maxDev > 1));

  // C4d: the same for every two-decimal grid point in (1, 21]. Ratio 1 is deductive: F >= 1 because R >= 1 in floats.
  // Calling contrastRatio for all 2000 grid points uses the identical fast-path outside 1e-9 of a grid boundary and calls
  // contrastRatio directly on every pair within NEAR of a grid point, cross-checking REAL_REPORTED on every near pair.
  const GRID = Array.from({ length: 2000 }, (_, i) => 101 + i);
  const GRID_REPORTED: Reported = (R, l, d) => {
    const s = R * 100;
    const f = Math.floor(s);
    return s - f > 1e-9 && s - f < 1 - 1e-9 ? f / 100 : REAL_REPORTED(R, l, d);
  };
  const t1 = performance.now();
  const grid = contrastSweep(colors, GRID, GRID_REPORTED, EXACT, bound, REAL_REPORTED);
  const gsecs = ((performance.now() - t1) / 1000).toFixed(1);
  let unsound = 0, incomplete = 0, unresolved = 0, near = 0, libMismatch = 0, maxAbs = 0, below = Infinity, belowAt = 0, ex = "";
  for (const [k, r] of grid) {
    unsound += r.unsound; incomplete += r.incomplete; unresolved += r.unresolved; near += r.near; libMismatch += r.libMismatch; maxAbs = Math.max(maxAbs, r.maxAbs);
    if (r.below < below) { below = r.below; belowAt = k; }
    if (!ex && r.ex) ex = r.ex;
  }
  if (libMismatch > 0 || unresolved > 0) { console.log(`  C4d harness fault: rule != contrastRatio on ${libMismatch} near pairs, unresolved=${unresolved}`); exitCode = 1; }
  report("C4d-contrast-grid-all-pairs", v, unsound + incomplete === 0,
    `${dom(gsecs)}, 2000 grid points 1.01..21: unsound=${unsound} incomplete=${incomplete} (first: ${ex || "none"}), ${near} pairs within NEAR checked exactly (rule = contrastRatio on all), unresolved=${unresolved}; nearest exact R below a grid point by ${below.toExponential(3)} (at ${belowAt / 100}), against a measured float error of up to ${maxAbs.toExponential(2)} (bound ${bound(21).toExponential(2)})`);
  const plainFloorGrid = contrastSweep(colors, [151, 270, 307, 353, 459, 760], LIB_FLOOR, EXACT, bound);
  mustReject("contrast-plain-float-floor-grid(all-pairs)", [151, 270, 307, 353, 459, 760].some((k) => {
    const row = plainFloorGrid.get(k)!;
    return row.unsound + row.incomplete > 0;
  }));
}

// ---------------------------------------------------------------------------
// Family 2: parseCssColor totality over generated strings (counterexample family).
// ---------------------------------------------------------------------------
function finiteColor(parse: (s: string) => { rgba: RgbaColor; oklch: readonly number[]; relativeLuminance: number }, s: string): boolean {
  let c;
  try { c = parse(s); } catch { return true; }
  return [c.rgba.r, c.rgba.g, c.rgba.b, c.rgba.a, ...c.oklch, c.relativeLuminance].every(Number.isFinite);
}
function runParseFamily(): void {
  // Minimize: smallest digit count d such that some "oklch(0.5 <d-digit chroma> <hue>)" is non-finite.
  let minimal = "";
  outer: for (let d = 1; d <= 120; d++) {
    for (let lead = 1; lead <= 9; lead++) {
      for (const hue of [0, 30, 45, 90, 120, 180, 210, 270, 300, 330]) {
        const s = `oklch(0.5 ${lead}${"0".repeat(d - 1)} ${hue})`;
        if (!finiteColor(parseCssColor, s)) { minimal = `oklch(0.5 ${lead}e${d - 1} ${hue}) written as ${d} digits`; break outer; }
      }
    }
  }
  report("C10-parse-finite", "tested", minimal === "", minimal ? `minimal: ${minimal}, observed rgba NaN` : "no non-finite output found");
  mustReject("parse-returns-NaN-on-hsl", !finiteColor((s) => ({ ...parseCssColor(s), relativeLuminance: s.startsWith("hsl") ? Number.NaN : 0 }), "hsl(0, 0%, 0%)"));
}

// ---------------------------------------------------------------------------
// Family 3: sortKikuClasses ordering (pairwise relation derived from the real sort).
// ---------------------------------------------------------------------------
const VARIANTS = ["", "sm:", "md:", "2xl:", "@md:", "@lg/card:", "hover:", "focus-visible:", "dark:", "light:", "md:hover:", "aria-[expanded=true]:",
  "data-[state=open]:", "has-[>img]:", "[&_li>span]:", "[&:nth-child(3)]:", "group-hover:", "motion-reduce:", "unknownvariant:", "disabled:"];
const BASES = ["k-button", "flex", "grid", "relative", "p-2", "px-4", "w-full", "bg-surface-card", "text-sm", "text-ink-primary", "rounded-md",
  "transition", "opacity-50", "unsafe-x", "custom-thing", "[mask-type:luminance]", "-top-1"];
export const REALISTIC_VOCAB = VARIANTS.flatMap((v) => BASES.map((b) => v + b));
const PROTO_VOCAB = [...REALISTIC_VOCAB.filter((_, i) => i % 7 === 0), "constructor:p-2", "toString:p-2", "__proto__:p-2", "hasOwnProperty:flex"];

/** Returns violations of: antisymmetry of the derived order, transitivity over all triples, and permutation invariance over all triples. */
export function checkStrictWeakOrder(sort: (s: string) => string, vocab: readonly string[], triples: boolean) {
  const n = vocab.length;
  const less: boolean[][] = vocab.map(() => new Array<boolean>(n).fill(false));
  let antisym = 0;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const ij = sort(`${vocab[i]} ${vocab[j]}`), ji = sort(`${vocab[j]} ${vocab[i]}`);
    if (ij !== ji) antisym++;
    const iFirst = ij.startsWith(`${vocab[i]} `);
    less[i]![j] = iFirst; less[j]![i] = !iFirst;
  }
  let intrans = 0, example = "";
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    if (!less[i]![j]) continue;
    for (let k = 0; k < n; k++) if (less[j]![k] && !less[i]![k] && i !== k) { intrans++; if (!example) example = `${vocab[i]} < ${vocab[j]} < ${vocab[k]} but not ${vocab[i]} < ${vocab[k]}`; }
  }
  let permVariant = 0;
  if (triples) {
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) for (let k = j + 1; k < n; k++) {
      const t = [vocab[i]!, vocab[j]!, vocab[k]!];
      const ref = sort(t.join(" "));
      for (const p of [[0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) if (sort(p.map((x) => t[x]).join(" ")) !== ref) { permVariant++; break; }
    }
  }
  return { n, antisym, intrans, example, permVariant };
}
function brokenSort(s: string): string {
  // Copy of the real ordering with one inverted rule: ASCII order flips when either token has a variant.
  const toks = Array.from(new Set(s.trim().split(/\s+/)));
  const hasVar = (t: string) => t.includes(":");
  return toks.sort((a, b) => { const c = a < b ? -1 : a > b ? 1 : 0; return hasVar(a) || hasVar(b) ? -c : c; }).join(" ");
}
function runSortFamily(): void {
  const r = checkStrictWeakOrder(sortKikuClasses, REALISTIC_VOCAB, false);
  report("F1-sort-strict-weak-order", "exhaustive", r.antisym === 0 && r.intrans === 0,
    `domain=${r.n} realistic classes (${r.n * (r.n - 1) / 2} pairs, ${r.n ** 3} triples), order-dependent pairs=${r.antisym}, intransitive triples=${r.intrans}`);
  const sub = REALISTIC_VOCAB.filter((_, i) => i % 3 === 0);
  const rp = checkStrictWeakOrder(sortKikuClasses, sub, true);
  report("F3-sort-permutation-invariant", "exhaustive", rp.permVariant === 0, `domain=all ${rp.n * (rp.n - 1) * (rp.n - 2) / 6} 3-subsets of ${rp.n} classes x 6 orders, order-dependent=${rp.permVariant}`);
  const pr = checkStrictWeakOrder(sortKikuClasses, PROTO_VOCAB, true);
  report("F2-sort-order-unrestricted", "exhaustive", pr.intrans === 0 && pr.permVariant === 0,
    `vocab incl Object.prototype variant names: intransitive=${pr.intrans} (${pr.example}), order-dependent 3-subsets=${pr.permVariant}`);
  const br = checkStrictWeakOrder(brokenSort, REALISTIC_VOCAB.slice(0, 60), false);
  mustReject("sort-one-inverted-rule", br.intrans > 0);
}

// ---------------------------------------------------------------------------
// Family 4: contractHash coverage and diff completeness (one perturbation table).
// ---------------------------------------------------------------------------
const TBL_ROLE = { base: ["p-4", "rounded-md", "text-sm", "max-w-prose", "bg-surface-canvas", "motion-snap", "layer-modal"], ownedProperties: [] };
const TBL2_ROLE = { base: ["p-2"], ownedProperties: [] };
const ROLE_FOR_TABLE: ContractInput["roles"] = { tbl: TBL_ROLE, tbl2: TBL2_ROLE };
const BASE_INPUT: ContractInput = { roles: ROLE_FOR_TABLE, surfaces: { canvas: { light: "#ffffff", dark: "#000000", contrast: "#eeeeee" } }, inks: { primary: { light: "#111111", dark: "#fafafa", contrast: "#000000" } } };
const PERTURBATIONS: ReadonlyArray<readonly [string, ContractInput, string?]> = [
  ["space", BASE_INPUT, "---\nspacing:\n  4: 20px\n---\n"],
  ["radius", BASE_INPUT, "---\nrounded:\n  md: 10px\n---\n"],
  ["typeScale", BASE_INPUT, "---\ntypography:\n  sm:\n    fontSize: 15px\n---\n"],
  ["contrast", { ...BASE_INPUT, contrast: { normalTextMin: 7, largeTextMin: 4.5, uiComponentMin: 4.5 } }],
  ["themes-order", { ...BASE_INPUT, surfaces: { canvas: { light: "#ffffff", contrast: "#eeeeee", dark: "#000000" } } }],
  ["roles-order", { ...BASE_INPUT, roles: { tbl2: TBL2_ROLE, tbl: TBL_ROLE } }],
  ["surface-color", { ...BASE_INPUT, surfaces: { canvas: { light: "#fefefe", dark: "#000000", contrast: "#eeeeee" } } }],
  ["strategy", { ...BASE_INPUT, themeSwitchStrategy: "media" }],
  ["aesthetics", { ...BASE_INPUT, aesthetics: { maxProseLineWidthCh: 60 } }],
  ["motion-easing", { ...BASE_INPUT, motion: { tokens: { snap: { durationMs: 120, easing: [0.4, 0, 1, 1], properties: ["opacity"] } } } }],
  ["layers", { ...BASE_INPUT, layers: ["base", "modal", "popover"] }],
];
const dtsBody = (c: CompiledContract) => generateContractDts(c).replace(/contractHash: \w+/, "");
export async function perturbationTable(hashOf: (c: CompiledContract) => string) {
  const base = await parseContractBoundary({ contractInput: BASE_INPUT });
  const baseCss = emitContractCss(base).css, baseDts = dtsBody(base);
  const rows: { field: string; hashChanged: boolean; cssChanged: boolean; dtsChanged: boolean; diffListed: boolean }[] = [];
  for (const [field, input, md] of PERTURBATIONS) {
    const p = await parseContractBoundary({ contractInput: input, ...(md ? { designMdContent: md } : {}) });
    rows.push({ field, hashChanged: hashOf(p) !== hashOf(base), cssChanged: emitContractCss(p).css !== baseCss, dtsChanged: dtsBody(p) !== baseDts, diffListed: diffContracts(base, p).changes.length > 0 });
  }
  return rows;
}
async function runHashFamily(): Promise<void> {
  const rows = await perturbationTable((c) => c.contractHash);
  const holes = rows.filter((r) => (r.cssChanged || r.dtsChanged) && !r.hashChanged).map((r) => `${r.field}${r.dtsChanged ? "(css+dts)" : "(css)"}`);
  for (const r of rows) console.log(`    field=${r.field.padEnd(14)} hashChanged=${r.hashChanged} cssChanged=${r.cssChanged} dtsChanged=${r.dtsChanged} diffListsChange=${r.diffListed}`);
  report("K3-hash-covers-css-inputs", "tested", holes.length === 0, `CSS or .d.ts changes but hash does not: [${holes.join(", ")}]`);
  // Checker sanity: a hash over the whole visual+layers+motion+aesthetics+roles object covers every row.
  const { createHash } = await import("node:crypto");
  const full = (c: CompiledContract) => createHash("sha256").update(JSON.stringify([c.visual, c.layers, c.motion, c.aesthetics, c.roles])).digest("hex");
  const fixedRows = await perturbationTable(full);
  const controlOk = fixedRows.every((r) => !(r.cssChanged || r.dtsChanged) || r.hashChanged);
  console.log(`  ${"control:full-hash-has-no-holes".padEnd(32)} ${"".padEnd(14)} ${controlOk ? "ok" : "NOT-OK"}`);
  if (!controlOk) exitCode = 1;
  mustReject("hash-constant", (await perturbationTable(() => "x")).some((r) => (r.cssChanged || r.dtsChanged) && !r.hashChanged));
  const silent = rows.filter((r) => r.cssChanged && !r.diffListed).map((r) => r.field);
  report("D3-diff-compatible-complete", "tested", silent.length === 0, `CSS changes but diffContracts lists nothing (prints "No contract differences detected."): [${silent.join(", ")}]`);
}

// ---------------------------------------------------------------------------
// Family 5: palette generation (tested; 2^24 brands x options is not feasible here).
// ---------------------------------------------------------------------------
class Rng {
  private s: number;
  constructor(seed: number) { this.s = seed >>> 0 || 1; }
  next(): number { let x = this.s; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; this.s = x >>> 0; return this.s / 0x100000000; }
  int(a: number, b: number): number { return a + Math.floor(this.next() * (b - a + 1)); }
}
export async function paletteCheck(gen: typeof generateAccessiblePalette, brands: readonly string[], opts: { minNormalContrast?: number; includeHighContrast?: boolean }) {
  let ownFail = 0, auditFail = 0, aaaFail = 0, example = "";
  for (const brand of brands) {
    const p = gen({ brand, ...opts });
    if (p.contrastChecks.some((c) => !c.passed)) { ownFail++; if (!example) example = brand; }
    const compiled = await parseContractBoundary({ contractInput: p.contractInput });
    if (auditContractMatrix(compiled).failingRoles.length > 0) { auditFail++; if (!example) example = brand; }
    if (opts.minNormalContrast === 7 && p.contrastChecks.some((c) => c.ratio < 7)) { aaaFail++; if (!example) example = brand; }
  }
  return { ownFail, auditFail, aaaFail, example };
}
async function runPaletteFamily(): Promise<void> {
  const rng = new Rng(0x7a11e7);
  const brands: string[] = [];
  const hex = (r: number, g: number, b: number) => rgbaToHex({ r, g, b, a: 1 });
  for (let i = 0; i < (QUICK ? 60 : 600); i++) brands.push(hex(rng.int(0, 255), rng.int(0, 255), rng.int(0, 255)));
  for (let v = 0; v < 256; v += 17) brands.push(hex(v, v, v)); // achromatic branch (C < 0.02)
  for (const y of ["#ffff00", "#d4ff00", "#ffe066", "#a3e635", "#facc15", "#00ffff"]) brands.push(y); // bright branch (L >= 0.72, C > 0.04)
  const kinds = { achromatic: 0, bright: 0, other: 0 };
  for (const b of brands) { const [L, C] = parseCssColor(b).oklch; if (C < 0.02) kinds.achromatic++; else if (L >= 0.72 && C > 0.04) kinds.bright++; else kinds.other++; }
  const cover = `brands=${brands.length} (achromatic=${kinds.achromatic}, bright=${kinds.bright}, other=${kinds.other})`;
  for (const hc of [false, true]) {
    const aa = await paletteCheck(generateAccessiblePalette, brands, { includeHighContrast: hc });
    report(`P2-palette-AA${hc ? "-hc" : ""}`, "tested", aa.ownFail + aa.auditFail === 0, `${cover}, own-check fails=${aa.ownFail}, audit fails=${aa.auditFail} ${aa.example}`);
    const aaa = await paletteCheck(generateAccessiblePalette, brands, { minNormalContrast: 7, includeHighContrast: hc });
    report(`P3-palette-AAA${hc ? "-hc" : ""}`, "tested", aaa.ownFail + aaa.auditFail + aaa.aaaFail === 0, `${cover}, minNormalContrast=7: own=${aaa.ownFail} audit=${aaa.auditFail} below7=${aaa.aaaFail} ${aaa.example}`);
  }
  const broken: typeof generateAccessiblePalette = (o) => {
    const p = generateAccessiblePalette(o);
    const inks = { ...p.contractInput.inks, primary: p.contractInput.surfaces!["card"]! };
    return { ...p, contractInput: { ...p.contractInput, inks } };
  };
  mustReject("palette-ink-equals-surface", (await paletteCheck(broken, brands.slice(0, 3), {})).auditFail > 0);
}

// ---------------------------------------------------------------------------
// Family 6: export -> import round trips (colors per theme, space, radius, motion).
// ---------------------------------------------------------------------------
type Snap = { colors: Record<string, string>; space: Record<string, number>; radius: Record<string, number>; easing: Record<string, string> };
function snap(c: CompiledContract): Snap {
  const colors: Record<string, string> = {};
  for (const [b, m] of [["s", c.visual.surfaces], ["i", c.visual.inks], ["b", c.visual.borders]] as const) {
    for (const [k, tm] of Object.entries(m)) for (const [t, v] of Object.entries(tm)) colors[`${b}.${k}.${t}`] = v.raw.toLowerCase();
  }
  const easing = Object.fromEntries(Object.entries(c.motion.tokens).map(([k, m]) => [k, m.easing.join(",")]));
  return { colors, space: { ...c.visual.space }, radius: { ...c.visual.radius }, easing };
}
function snapDiff(a: Snap, b: Snap, parts: readonly (keyof Snap)[]): string[] {
  const out: string[] = [];
  for (const part of parts) {
    const x = a[part] as Record<string, unknown>, y = b[part] as Record<string, unknown>;
    for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) if (String(x[k]) !== String(y[k])) out.push(`${part}.${k}: ${String(x[k])} -> ${String(y[k])}`);
  }
  return out;
}
const RT_INPUTS: ContractInput[] = (["class", "data-theme", "media"] as const).flatMap((strategy) => (["light", "dark"] as const).map((defaultTheme) => ({
  themeSwitchStrategy: strategy, defaultTheme,
  surfaces: { canvas: { light: "#ffffff", dark: "#09090b", hc: "#ffffff" }, card: { light: "#f4f4f5", dark: "rgb(24, 24, 27)" } },
  inks: { primary: { light: "#09090b", dark: "#fafafa", hc: "#000000" }, "on-accent": "#ffffff" },
  borders: { default: { light: "#e4e4e7", dark: "#27272a" } },
  motion: { tokens: { snap: { durationMs: 120, easing: [0.2, 0, 0, 1], properties: ["opacity"] }, bounce: { durationMs: 300, easing: [0.3, 1.4, 0.6, 1], properties: ["transform"] } } },
})));
type Pair = (c: CompiledContract) => Promise<CompiledContract>;
export async function roundTrip(pair: Pair, parts: readonly (keyof Snap)[], designMd?: string) {
  const failures: string[] = [];
  for (const input of RT_INPUTS) {
    const c = await parseContractBoundary({ contractInput: input, ...(designMd ? { designMdContent: designMd } : {}) });
    const d = snapDiff(snap(c), snap(await pair(c)), parts);
    if (d.length) failures.push(`${input.themeSwitchStrategy}/${input.defaultTheme}: ${d.slice(0, 2).join("; ")}`);
  }
  return failures;
}
const PAIRS: Record<string, Pair> = {
  dtcg: async (c) => parseContractBoundary({ tokensJsonContent: JSON.stringify(exportDtcgTokens(c)) }),
  figma: async (c) => parseContractBoundary({ figmaVariablesContent: JSON.stringify(exportFigmaVariablesJson(c)) }),
  tailwind: async (c) => parseContractBoundary({ themeCssContent: exportTailwindV4ThemeCss(c) }),
  cssvars: async (c) => (await importDesignTokens({ content: exportCssVariablesOnly(c) })).compiled,
  "dtcg-import": async (c) => (await importDesignTokens({ content: JSON.stringify(exportDtcgTokens(c)), format: "dtcg" })).compiled,
  "figma-import": async (c) => (await importDesignTokens({ content: JSON.stringify(exportFigmaVariablesJson(c)) })).compiled,
  "tailwind-import": async (c) => (await importDesignTokens({ content: exportTailwindV4ThemeCss(c) })).compiled,
};
async function runRoundTripFamily(): Promise<void> {
  const colorsSpace = ["colors", "space", "radius"] as const;
  const dt = await roundTrip(PAIRS.dtcg!, colorsSpace);
  report("R1-dtcg-roundtrip", "tested", dt.length === 0, `6 fixed contracts (3 strategies x 2 default themes, themes light/dark/hc, one rgb() color): ${dt.length ? dt[0] : "colors/space/radius preserved"}`);
  const dtE = await roundTrip(PAIRS.dtcg!, ["easing"]);
  report("R1-dtcg-roundtrip-motion", "tested", dtE.length === 0, dtE[0] ?? "easing preserved");
  const fg = await roundTrip(PAIRS.figma!, colorsSpace);
  report("R2-figma-roundtrip", "tested", fg.length === 0, fg[0] ?? "colors/space/radius preserved on 6 contracts");
  const fgK = await roundTrip(PAIRS.figma!, ["space"], "---\nspacing:\n  0.5: 2px\n---\n");
  report("R2-figma-roundtrip-space-keys", "tested", fgK.length === 0, fgK[0] ?? "space key 0.5 preserved");
  const tw = await roundTrip(PAIRS.tailwind!, colorsSpace);
  report("R3-tailwind-roundtrip-media", "tested", tw.length === 0, `${tw.length}/6 fail: ${tw[0] ?? "colors/space/radius preserved"}`);
  const cv = await roundTrip(PAIRS.cssvars!, colorsSpace);
  report("R4-cssvars-roundtrip-media", "tested", cv.length === 0, `${cv.length}/6 fail: ${cv[0] ?? "colors/space/radius preserved"}`);
  for (const name of ["dtcg-import", "figma-import", "tailwind-import"] as const) {
    const f = await roundTrip(PAIRS[name]!, colorsSpace);
    report(`R5-${name}-roundtrip`, "tested", f.length === 0, `${f.length}/6 fail via importDesignTokens: ${f[0] ?? "colors/space/radius preserved"}`);
  }
  const dropDark: Pair = async (c) => {
    const json = exportDtcgTokens(c) as { color: Record<string, Record<string, { $extensions?: unknown }>> };
    for (const g of Object.values(json.color)) for (const t of Object.values(g)) delete t.$extensions;
    return parseContractBoundary({ tokensJsonContent: JSON.stringify(json) });
  };
  mustReject("roundtrip-exporter-drops-dark", (await roundTrip(dropDark, colorsSpace)).length > 0);
}

// ---------------------------------------------------------------------------
// Family 7: presets (finite domain of 3) and old-document numbers.
// ---------------------------------------------------------------------------
async function runPresetFamily(): Promise<void> {
  const fails: string[] = [];
  for (const [name, b] of Object.entries(KIKU_PRESETS)) {
    const c = await parseContractBoundary({ contractInput: { extends: name } });
    const f = auditContractMatrix(c).failingRoles;
    if (f.length) fails.push(`${name}: ${f.length}`);
    void b;
  }
  report("PR1-presets-pass-AA", "exhaustive", fails.length === 0, `domain=3 presets x themes, failing roles: ${fails.join(", ") || "none"}`);
  const bad = await parseContractBoundary({ contractInput: { extends: "minimal", inks: { primary: { light: "#f4f4f5", dark: "#18181b" } } } });
  mustReject("preset-ink-equals-card", auditContractMatrix(bad).failingRoles.length > 0);
}
/** Reference numbers printed for docs/invariants/core.md (no pass/fail). */
function runReferenceNumbers(): void {
  const lum = (h: string) => parseCssColor(h).relativeLuminance;
  const exact = (y1: number, y2: number) => (Math.max(y1, y2) + 0.05) / (Math.min(y1, y2) + 0.05);
  const y100 = relativeLuminance({ r: 100, g: 123, b: 125, a: 1 });
  console.log(`  ref: rgb(100,123,125) Y=${y100.toFixed(5)} exact-vs-white=${exact(y100, 1).toFixed(5)} floored=${contrastRatio({ r: 100, g: 123, b: 125, a: 1 }, WHITE)}`);
  const ystar = Math.sqrt(1.05 * 0.05) - 0.05;
  console.log(`  ref: sqrt(21)=${Math.sqrt(21).toFixed(8)} Y*=${ystar.toFixed(8)} Y(#757575)=${lum("#757575").toFixed(5)} Y(#767676)=${lum("#767676").toFixed(5)} Y(#777777)=${lum("#777777").toFixed(5)}`);
  console.log(`  ref: #777777 vs white floored=${contrastRatio(WHITE, parseCssColor("#777777").rgba)} rounded=${exact(1, lum("#777777")).toFixed(2)} vs black floored=${contrastRatio(BLACK, parseCssColor("#777777").rgba)} rounded=${exact(0, lum("#777777")).toFixed(2)}`);
  console.log(`  ref: AAA band white>=7 iff Y<=${(1.05 / 7 - 0.05).toFixed(4)}, black>=7 iff Y>=${(7 * 0.05 - 0.05).toFixed(4)}`);
  const t = 0.04045;
  console.log(`  ref: f(0.04045-)=${(t / 12.92).toPrecision(12)} f(0.04045+)=${(((t + 0.055) / 1.055) ** 2.4).toPrecision(12)} jump=${(((t + 0.055) / 1.055) ** 2.4 - t / 12.92).toExponential(3)}`);
  let lat = 0;
  for (let r = 0; r < 256; r += 17) for (let g = 0; g < 256; g += 17) for (let b = 0; b < 256; b += 17) {
    const o = rgbaToOklch({ r, g, b, a: 1 }), back = oklchToRgba(o[0], o[1], o[2]);
    lat = Math.max(lat, Math.abs(back.r - r), Math.abs(back.g - g), Math.abs(back.b - b));
  }
  console.log(`  ref: 16^3 lattice (step 17) roundtrip max error=${lat}`);
  const L = (h: string) => parseCssColor(h).oklch[0];
  const p = generateAccessiblePalette({ brand: "#3366cc" });
  console.log(`  ref: palette OKLCH L light canvas/card/subtle=${L(p.surfaces["canvas"]!["light"]!)}/${L(p.surfaces["card"]!["light"]!)}/${L(p.surfaces["subtle"]!["light"]!)} dark=${L(p.surfaces["canvas"]!["dark"]!)}/${L(p.surfaces["card"]!["dark"]!)}/${L(p.surfaces["subtle"]!["dark"]!)}`);
}

// types.ts: VIOLATION_TO_INVARIANT inverts INVARIANT_TO_VIOLATIONS, which is only correct when every ViolationCode
// appears under exactly one invariant (`satisfies` checks only the other direction).
export function violationInverseFaults(forward: Readonly<Record<string, readonly string[]>>, inverse: Readonly<Record<string, string>>, codes: readonly string[]): string[] {
  const faults: string[] = [];
  for (const code of codes) {
    const owners = Object.entries(forward).filter(([, cs]) => cs.includes(code)).map(([inv]) => inv);
    if (owners.length !== 1) faults.push(`${code} owned by ${owners.length}`);
    else if (inverse[code] !== owners[0]) faults.push(`${code} inverse=${inverse[code]}`);
  }
  for (const k of Object.keys(inverse)) if (!codes.includes(k)) faults.push(`extra ${k}`);
  return faults;
}
async function runTypesFamily(): Promise<void> {
  const { INVARIANT_TO_VIOLATIONS, VIOLATION_TO_INVARIANT } = await import("../../src/types.ts");
  const path = new URL("../../src/types.ts", import.meta.url).pathname;
  const sf = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  const alias = sf.statements.find((s): s is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(s) && s.name.text === "ViolationCode");
  if (!alias || !ts.isUnionTypeNode(alias.type)) throw new Error("ViolationCode union not found in src/types.ts");
  const codes = alias.type.types.map((t) => t.getText(sf).replace(/^"|"$/g, ""));
  const faults = violationInverseFaults(INVARIANT_TO_VIOLATIONS, VIOLATION_TO_INVARIANT, codes);
  report("T1-violation-map-bijective", "exhaustive", faults.length === 0, `domain=${codes.length} ViolationCode members, faults=${faults.join(", ") || "none"}`);
  mustReject("violation-code-under-two-invariants",
    violationInverseFaults({ ...INVARIANT_TO_VIOLATIONS, "no-text-clip": ["TEXT_OVERFLOW_CLIP", "VIEWPORT_CLIPPING"] }, VIOLATION_TO_INVARIANT, codes).length > 0);
}

async function main(): Promise<void> {
  console.log(`invariants-core ${QUICK ? "(QUICK)" : "(full)"} bun ${Bun.version}`);
  runColorFamily();
  runContrastPairFamily();
  runParseFamily();
  runSortFamily();
  await runHashFamily();
  await runPaletteFamily();
  await runRoundTripFamily();
  await runPresetFamily();
  await runTypesFamily();
  runReferenceNumbers();
  console.log(exitCode === 0 ? "RESULT: all unlisted invariants hold, all known counterexamples reproduce" : "RESULT: FAILURE (see VIOLATED / KNOWN-CEX-GONE / NOT-REJECTED lines)");
  process.exit(exitCode);
}
await main();
