// Runtime-module invariant audit: long enumerations behind tests/invariants-runtime.test.ts.
//
//   bun run scripts/audit/invariants-runtime.ts            # all enumerations, JSON summary on stdout
//   bun run scripts/audit/invariants-runtime.ts lum         # one family: lum | rgb | alpha | composite | compositeRounded
// Exits 1 when lum, rgb, alpha or compositeRounded has a mismatch; "composite" is a known counterexample and does not fail.
//
// The probe's colour functions cannot import src/color.ts, so this file slices them out of the shipped
// BROWSER_PROBE_SCRIPT string and evaluates the slice. What runs here is the text that runs in the page.
import { BROWSER_PROBE_SCRIPT } from "../../src/browser-probe.ts";
import { alphaComposite, contrastRatio, parseCssColor, relativeLuminance } from "../../src/color.ts";
import type { RgbaColor } from "../../src/types.ts";

export interface ProbeColorFns {
  parseRgba(s: string): RgbaColor | null;
  composite(fg: RgbaColor, bg: RgbaColor): RgbaColor;
  lum(c: RgbaColor): number;
  contrast(fg: RgbaColor, bg: RgbaColor): number;
}

/** The probe's colour code runs from the canvas-context cache to just before isVisible (browser-probe.ts:8-112). */
export const PROBE_COLOR_START = "let _colorCanvasCtx = null;";
export const PROBE_COLOR_END = "function isVisible(el)";

/** Body of a `new Function("document", body)` that returns the probe's colour functions, sliced from a probe script. */
export function probeColorSource(script: string = BROWSER_PROBE_SCRIPT): string {
  const start = script.indexOf(PROBE_COLOR_START), end = script.indexOf(PROBE_COLOR_END);
  if (start < 0 || end <= start) throw new Error("probe colour slice markers not found; the probe was restructured");
  return script.slice(start, end) + "\nreturn { parseRgba, composite, lum: luminance, contrast };";
}

/** Evaluate the sliced colour code. `document` is stubbed so the canvas fallback returns null. */
export function sliceProbeColorFns(script: string = BROWSER_PROBE_SCRIPT): ProbeColorFns {
  return new Function("document", probeColorSource(script))({ createElement: () => ({ getContext: () => null }) }) as ProbeColorFns;
}

export const ALPHA_DENOM = 255;

/** Chromium serializes a legacy-colour alpha as the shortest decimal that maps back to the same 8-bit value (measured: 0.123456 -> "0.12", 0.0039 -> "0.004"). */
export function chromiumAlphaString(k: number): string {
  for (let digits = 0; digits <= 6; digits++) {
    const s = Number((k / ALPHA_DENOM).toFixed(digits)).toString();
    if (Math.round(Number(s) * ALPHA_DENOM) === k) return s;
  }
  return String(k / ALPHA_DENOM);
}

const fmt = (c: RgbaColor) => `rgba(${c.r}, ${c.g}, ${c.b}, ${c.a})`;

/** INV-PARITY-LUM: probe luminance(c) is bit-identical to color.ts for every 8-bit sRGB colour (2^24 colours). */
export function enumerateLuminance(p = sliceProbeColorFns()): { domain: number; mismatches: number; first: string | null } {
  let mismatches = 0, first: string | null = null;
  for (let r = 0; r < 256; r++) for (let g = 0; g < 256; g++) for (let b = 0; b < 256; b++) {
    const c = { r, g, b, a: 1 };
    if (!Object.is(p.lum(c), relativeLuminance(c))) { mismatches++; first ??= fmt(c); }
  }
  return { domain: 256 ** 3, mismatches, first };
}

/** INV-PARITY-PARSE-RGB: both parsers map every Chromium `rgb(r, g, b)` string (2^24) to the same channels. */
export function enumerateRgbParse(p = sliceProbeColorFns()): { domain: number; mismatches: number; first: string | null } {
  let mismatches = 0, first: string | null = null;
  for (let r = 0; r < 256; r++) for (let g = 0; g < 256; g++) for (let b = 0; b < 256; b++) {
    const s = `rgb(${r}, ${g}, ${b})`;
    const a = p.parseRgba(s), c = parseCssColor(s).rgba;
    if (!a || a.r !== c.r || a.g !== c.g || a.b !== c.b || a.a !== c.a) { mismatches++; first ??= s; }
  }
  return { domain: 256 ** 3, mismatches, first };
}

/** INV-PARITY-PARSE-ALPHA: every Chromium alpha string (256) on every grey (256) parses to the same rgba. */
export function enumerateAlphaParse(p = sliceProbeColorFns()): { domain: number; mismatches: number; first: string | null } {
  let mismatches = 0, first: string | null = null;
  for (let k = 0; k <= 255; k++) for (let v = 0; v < 256; v++) {
    const s = k === 255 ? `rgb(${v}, ${v}, ${v})` : `rgba(${v}, ${v}, ${v}, ${chromiumAlphaString(k)})`;
    const a = p.parseRgba(s), c = parseCssColor(s).rgba;
    if (!a || a.r !== c.r || a.g !== c.g || a.b !== c.b || a.a !== c.a) { mismatches++; first ??= s; }
  }
  return { domain: 256 * 256, mismatches, first };
}

export interface CompositeEnumeration {
  domain: number; ratioMismatches: number; verdictFlips45: number; verdictFlips30: number;
  firstFlip45: { fg: string; bg: string; probe: number; colorTs: number } | null;
}

/**
 * INV-PARITY-CONTRAST-ALPHA: for translucent grey text on an opaque grey background, both copies give the same
 * floored ratio. Domain: fg grey 0..255 x bg grey 0..255 x every Chromium alpha string with 0 < alpha < 1 (254),
 * i.e. 256*256*254 = 16,646,144 triples. The opaque background is the only kind the probe ever passes (effectiveBackground starts from opaque white).
 */
type ContrastFn = (fg: RgbaColor, bg: RgbaColor) => number;
export function enumerateCompositeContrast(probeContrast: ContrastFn = sliceProbeColorFns().contrast, colorTsContrast: ContrastFn = contrastRatio): CompositeEnumeration {
  let ratioMismatches = 0, verdictFlips45 = 0, verdictFlips30 = 0;
  let firstFlip45: CompositeEnumeration["firstFlip45"] = null;
  for (let k = 1; k <= 254; k++) {
    const a = Number(chromiumAlphaString(k));
    for (let f = 0; f < 256; f++) for (let b = 0; b < 256; b++) {
      const fg = { r: f, g: f, b: f, a }, bg = { r: b, g: b, b: b, a: 1 };
      const x = probeContrast(fg, bg), y = colorTsContrast(fg, bg);
      if (x !== y) {
        ratioMismatches++;
        if ((x < 4.5) !== (y < 4.5)) { verdictFlips45++; firstFlip45 ??= { fg: fmt(fg), bg: fmt(bg), probe: x, colorTs: y }; }
        if ((x < 3) !== (y < 3)) verdictFlips30++;
      }
    }
  }
  return { domain: 256 * 256 * 254, ratioMismatches, verdictFlips45, verdictFlips30, firstFlip45 };
}

/** The probe composite rounded per channel, i.e. what color.ts does. Used to show the mismatch has exactly one cause. */
export function roundedProbeContrast(p = sliceProbeColorFns()) {
  return (fg: RgbaColor, bg: RgbaColor) => {
    const c = fg.a < 1 ? alphaComposite(fg, bg) : fg;
    return p.contrast({ ...c, a: 1 }, bg);
  };
}

if (import.meta.main) {
  const only = process.argv[2];
  const p = sliceProbeColorFns();
  const out: Record<string, unknown> = {};
  const run = (name: string, fn: () => unknown) => {
    if (only && only !== name) return;
    const t = performance.now();
    out[name] = { ...(fn() as object), ms: Math.round(performance.now() - t) };
  };
  run("lum", () => enumerateLuminance(p));
  run("rgb", () => enumerateRgbParse(p));
  run("alpha", () => enumerateAlphaParse(p));
  run("composite", () => enumerateCompositeContrast(p.contrast));
  run("compositeRounded", () => ({
    ...enumerateCompositeContrast(roundedProbeContrast(p)),
    note: "probe lum on a color.ts-rounded composite vs color.ts: 0 mismatches means per-channel rounding is the only difference",
  }));
  console.log(JSON.stringify(out, null, 2));
  // Verdict: the exhaustive invariants (lum, rgb, alpha, compositeRounded) must have 0 mismatches. "composite" is the
  // INV-PARITY-CONTRAST-ALPHA counterexample and is expected to have mismatches.
  const bad = (["lum", "rgb", "alpha", "compositeRounded"] as const).filter((k) => {
    const r = out[k] as { mismatches?: number; ratioMismatches?: number } | undefined;
    return r !== undefined && (r.mismatches ?? r.ratioMismatches ?? 0) !== 0;
  });
  if (bad.length > 0) { console.error(`invariant broken: ${bad.join(", ")}`); process.exit(1); }
}
