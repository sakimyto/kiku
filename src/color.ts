import type { NormalizedColor, RgbaColor } from "./types.ts";

const clamp = (v: number, min: number, max: number): number => (v < min ? min : v > max ? max : v);

// Precomputed 256-entry sRGB -> linear LUT (eliminates Math.pow on 99.9% of calls)
const SRGB_LUT = new Float64Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_LUT[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function srgbToLin(c255: number): number {
  const idx = c255 | 0;
  if (idx === c255 && idx >= 0 && idx <= 255) return SRGB_LUT[idx]!;
  const c = clamp(c255 / 255, 0, 1);
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linToSrgb(c: number): number {
  const cl = clamp(c, 0, 1);
  const v = cl <= 0.0031308 ? 12.92 * cl : 1.055 * Math.pow(cl, 1 / 2.4) - 0.055;
  return Math.round(clamp(v, 0, 1) * 255);
}

export function relativeLuminance(rgba: RgbaColor): number {
  return 0.2126 * srgbToLin(rgba.r) + 0.7152 * srgbToLin(rgba.g) + 0.0722 * srgbToLin(rgba.b);
}

/** Conservative WCAG contrast ratio (floored to 2 decimals so sub-AA ratios like 4.496 never round up to 4.50). */
export function contrastRatio(fg: RgbaColor, bg: RgbaColor): number {
  const eff = fg.a < 1 ? alphaComposite(fg, bg) : fg;
  const l1 = relativeLuminance(eff);
  const l2 = relativeLuminance(bg);
  const ratio = l1 > l2 ? (l1 + 0.05) / (l2 + 0.05) : (l2 + 0.05) / (l1 + 0.05);
  return Math.floor((ratio + 1e-12) * 100) / 100;
}

export function alphaComposite(fg: RgbaColor, bg: RgbaColor): RgbaColor {
  const fa = clamp(fg.a, 0, 1);
  const ba = clamp(bg.a, 0, 1);
  const alpha = fa + ba * (1 - fa);
  if (alpha <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  const fr = clamp(fg.r, 0, 255);
  const fgG = clamp(fg.g, 0, 255);
  const fb = clamp(fg.b, 0, 255);
  const br = clamp(bg.r, 0, 255);
  const bgG = clamp(bg.g, 0, 255);
  const bb = clamp(bg.b, 0, 255);
  const bScale = ba * (1 - fa);
  return {
    r: clamp(Math.round((fr * fa + br * bScale) / alpha), 0, 255),
    g: clamp(Math.round((fgG * fa + bgG * bScale) / alpha), 0, 255),
    b: clamp(Math.round((fb * fa + bb * bScale) / alpha), 0, 255),
    a: clamp(alpha, 0, 1),
  };
}

export function rgbaToOklch(rgba: RgbaColor): readonly [l: number, c: number, h: number, alpha: number] {
  const r = srgbToLin(rgba.r), g = srgbToLin(rgba.g), b = srgbToLin(rgba.b);
  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const bv = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
  const C = Math.hypot(a, bv);
  let H = C < 1e-6 ? 0 : (Math.atan2(bv, a) * 180) / Math.PI;
  if (H < 0) H += 360;
  return [
    Math.round(clamp(L, 0, 1) * 10000) / 10000,
    Math.round(C * 10000) / 10000,
    Math.round((H >= 360 ? 0 : H) * 100) / 100,
    Math.round(clamp(rgba.a, 0, 1) * 1000) / 1000,
  ];
}

export function oklchToRgba(L: number, C: number, H: number, alpha = 1): RgbaColor {
  const hRad = (H * Math.PI) / 180;
  const a = C * Math.cos(hRad), b = C * Math.sin(hRad);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
  return {
    r: linToSrgb(+4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: linToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: linToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
    a: clamp(alpha, 0, 1),
  };
}

export function oklchDistance(
  c1: readonly [number, number, number, number],
  c2: readonly [number, number, number, number]
): number {
  const h1 = (c1[2] * Math.PI) / 180, h2 = (c2[2] * Math.PI) / 180;
  const dL = c1[0] - c2[0];
  const da = c1[1] * Math.cos(h1) - c2[1] * Math.cos(h2);
  const db = c1[1] * Math.sin(h1) - c2[1] * Math.sin(h2);
  return Math.round(Math.sqrt(dL * dL + da * da + db * db) * 10000) / 10000;
}

const NAMED_COLORS: Readonly<Record<string, string>> = {
  white: "#ffffff",
  black: "#000000",
  transparent: "rgba(0, 0, 0, 0)",
};

const STRICT_NUM = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const RGB_RE = /^rgba?\(\s*([^\s,]+)\s*[,\s]\s*([^\s,]+)\s*[,\s]\s*([^\s,/]+)(?:\s*[,/]\s*([^\s)]+))?\s*\)$/;
const HSL_RE = /^hsla?\(\s*([+-]?(?:\d+\.?\d*|\.\d+))(deg|rad|grad|turn)?\s*[,\s]\s*([+-]?(?:\d+\.?\d*|\.\d+))%\s*[,\s]\s*([+-]?(?:\d+\.?\d*|\.\d+))%(?:\s*[,/]\s*([^\s)]+))?\s*\)$/;
const OKLCH_RE = /^oklch\(\s*([+-]?(?:\d+\.?\d*|\.\d+)(%)?)\s+([+-]?(?:\d+\.?\d*|\.\d+))\s+([+-]?(?:\d+\.?\d*|\.\d+))(deg|rad|grad|turn)?(?:\s*\/\s*([^\s)]+))?\s*\)$/;

function hexDigit(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 97 && code <= 102) return code - 87;
  if (code >= 65 && code <= 70) return code - 55;
  return -1;
}

function parseAlpha(s: string | undefined): number {
  if (!s) return 1;
  const pct = s.endsWith("%");
  const numStr = pct ? s.slice(0, -1) : s;
  if (!STRICT_NUM.test(numStr)) return Number.NaN;
  const v = Number(numStr);
  return clamp(pct ? v / 100 : v, 0, 1);
}

function normalizeAngleDeg(val: number, unit?: string): number {
  let h = unit === "rad" ? (val * 180) / Math.PI : unit === "grad" ? val * 0.9 : unit === "turn" ? val * 360 : val;
  h = ((h % 360) + 360) % 360;
  return h >= 360 ? 0 : h;
}

const COLOR_CACHE = new Map<string, NormalizedColor>();
const MAX_COLOR_CACHE = 2048;

function cacheAndReturn(key: string, val: NormalizedColor): NormalizedColor {
  if (COLOR_CACHE.size >= MAX_COLOR_CACHE) COLOR_CACHE.clear();
  COLOR_CACHE.set(key, val);
  return val;
}

export function parseCssColor(raw: string): NormalizedColor {
  const cached = COLOR_CACHE.get(raw);
  if (cached) return cached;
  const trimmed = raw.trim();
  const input = trimmed.toLowerCase();
  const mapped = NAMED_COLORS[input] ?? input;

  if (mapped.charCodeAt(0) === 35 /* '#' */) {
    const len = mapped.length - 1;
    let r = 0, g = 0, b = 0, a = 1;
    if (len === 3 || len === 4) {
      const d0 = hexDigit(mapped.charCodeAt(1));
      const d1 = hexDigit(mapped.charCodeAt(2));
      const d2 = hexDigit(mapped.charCodeAt(3));
      const d3 = len === 4 ? hexDigit(mapped.charCodeAt(4)) : 15;
      if ((d0 | d1 | d2 | d3) < 0) throw new Error(`Invalid hex color: ${raw}`);
      r = d0 * 17; g = d1 * 17; b = d2 * 17; a = (d3 * 17) / 255;
    } else if (len === 6 || len === 8) {
      const d0 = hexDigit(mapped.charCodeAt(1)), d1 = hexDigit(mapped.charCodeAt(2));
      const d2 = hexDigit(mapped.charCodeAt(3)), d3 = hexDigit(mapped.charCodeAt(4));
      const d4 = hexDigit(mapped.charCodeAt(5)), d5 = hexDigit(mapped.charCodeAt(6));
      const d6 = len === 8 ? hexDigit(mapped.charCodeAt(7)) : 15;
      const d7 = len === 8 ? hexDigit(mapped.charCodeAt(8)) : 15;
      if ((d0 | d1 | d2 | d3 | d4 | d5 | d6 | d7) < 0) throw new Error(`Invalid hex color: ${raw}`);
      r = (d0 << 4) | d1; g = (d2 << 4) | d3; b = (d4 << 4) | d5; a = ((d6 << 4) | d7) / 255;
    } else {
      throw new Error(`Invalid hex color: ${raw}`);
    }
    const rgba: RgbaColor = { r, g, b, a };
    return cacheAndReturn(raw, { raw: trimmed, rgba, oklch: rgbaToOklch(rgba), relativeLuminance: relativeLuminance(rgba) });
  }

  const rgbM = mapped.match(RGB_RE);
  if (rgbM) {
    if (!STRICT_NUM.test(rgbM[1]!) || !STRICT_NUM.test(rgbM[2]!) || !STRICT_NUM.test(rgbM[3]!)) {
      throw new Error(`Unsupported CSS color format: ${raw}`);
    }
    const a = parseAlpha(rgbM[4]);
    if (Number.isNaN(a)) throw new Error(`Unsupported CSS color format: ${raw}`);
    const rgba: RgbaColor = {
      r: Math.round(clamp(Number(rgbM[1]), 0, 255)),
      g: Math.round(clamp(Number(rgbM[2]), 0, 255)),
      b: Math.round(clamp(Number(rgbM[3]), 0, 255)),
      a,
    };
    return cacheAndReturn(raw, { raw: trimmed, rgba, oklch: rgbaToOklch(rgba), relativeLuminance: relativeLuminance(rgba) });
  }

  const hslM = mapped.match(HSL_RE);
  if (hslM) {
    const a = parseAlpha(hslM[5]);
    if (Number.isNaN(a)) throw new Error(`Unsupported CSS color format: ${raw}`);
    const h = normalizeAngleDeg(Number(hslM[1]), hslM[2]);
    const s = clamp(Number(hslM[3]) / 100, 0, 1);
    const l = clamp(Number(hslM[4]) / 100, 0, 1);
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    const [r1, g1, b1] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    const rgba: RgbaColor = {
      r: Math.round(clamp((r1 + m) * 255, 0, 255)),
      g: Math.round(clamp((g1 + m) * 255, 0, 255)),
      b: Math.round(clamp((b1 + m) * 255, 0, 255)),
      a,
    };
    return cacheAndReturn(raw, { raw: trimmed, rgba, oklch: rgbaToOklch(rgba), relativeLuminance: relativeLuminance(rgba) });
  }

  const okM = mapped.match(OKLCH_RE);
  if (okM) {
    const a = parseAlpha(okM[6]);
    if (Number.isNaN(a)) throw new Error(`Unsupported CSS color format: ${raw}`);
    const L = clamp(okM[2] ? Number(okM[1]!.slice(0, -1)) / 100 : Number(okM[1]), 0, 1);
    const C = Math.max(0, Number(okM[3]));
    const H = normalizeAngleDeg(Number(okM[4]), okM[5]);
    const rgba = oklchToRgba(L, C, H, a);
    return cacheAndReturn(raw, {
      raw: trimmed,
      rgba,
      oklch: [Math.round(L * 10000) / 10000, Math.round(C * 10000) / 10000, Math.round(H * 100) / 100, a],
      relativeLuminance: relativeLuminance(rgba),
    });
  }

  throw new Error(`Unsupported CSS color format: ${raw}`);
}
