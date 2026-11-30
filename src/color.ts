import type { NormalizedColor, RgbaColor } from "./types.ts";

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function srgbChannelToLinear(c255: number): number {
  const c = clamp(c255 / 255, 0, 1);
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgbChannel(c: number): number {
  const clamped = clamp(c, 0, 1);
  const v =
    clamped <= 0.0031308
      ? 12.92 * clamped
      : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.round(clamp(v, 0, 1) * 255);
}

export function relativeLuminance(rgba: RgbaColor): number {
  const r = srgbChannelToLinear(rgba.r);
  const g = srgbChannelToLinear(rgba.g);
  const b = srgbChannelToLinear(rgba.b);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(fg: RgbaColor, bg: RgbaColor): number {
  const effectiveFg = fg.a < 1 ? alphaComposite(fg, bg) : fg;
  const l1 = relativeLuminance(effectiveFg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  // Floor, not round, to two decimals: a ratio of 4.496 must not report as meeting 4.5. No nudge before the floor: some
  // 8-bit pairs miss 3, 4.5 or 7 by 6e-14, and black on white is exactly 21 in floats (docs/invariants/core.md C4b).
  return Math.floor(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
}

export function alphaComposite(fg: RgbaColor, bg: RgbaColor): RgbaColor {
  const fa = clamp(fg.a, 0, 1);
  const ba = clamp(bg.a, 0, 1);
  const alpha = fa + ba * (1 - fa);
  if (alpha <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  const mix = (f: number, b: number) => Math.round((clamp(f, 0, 255) * fa + clamp(b, 0, 255) * ba * (1 - fa)) / alpha);
  return { r: mix(fg.r, bg.r), g: mix(fg.g, bg.g), b: mix(fg.b, bg.b), a: alpha };
}

export function rgbaToOklch(
  rgba: RgbaColor
): readonly [l: number, c: number, h: number, alpha: number] {
  const r = srgbChannelToLinear(rgba.r);
  const g = srgbChannelToLinear(rgba.g);
  const b = srgbChannelToLinear(rgba.b);

  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);

  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const bVal = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;

  const C = Math.sqrt(a * a + bVal * bVal);
  let H = (Math.atan2(bVal, a) * 180) / Math.PI;
  if (H < 0) H += 360;
  if (C < 1e-6) H = 0;

  return [
    Number(L.toFixed(4)),
    Number(C.toFixed(4)),
    Number(H.toFixed(2)),
    Number(rgba.a.toFixed(3)),
  ];
}

export function oklchToRgba(L: number, C: number, H: number, alpha = 1): RgbaColor {
  const hRad = (H * Math.PI) / 180;
  const a = C * Math.cos(hRad);
  const b = C * Math.sin(hRad);

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const r = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bl = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

  return {
    r: linearToSrgbChannel(r),
    g: linearToSrgbChannel(g),
    b: linearToSrgbChannel(bl),
    a: clamp(alpha, 0, 1),
  };
}

export function oklchDistance(
  c1: readonly [number, number, number, number],
  c2: readonly [number, number, number, number]
): number {
  const a1 = c1[1] * Math.cos((c1[2] * Math.PI) / 180);
  const b1 = c1[1] * Math.sin((c1[2] * Math.PI) / 180);
  const a2 = c2[1] * Math.cos((c2[2] * Math.PI) / 180);
  const b2 = c2[1] * Math.sin((c2[2] * Math.PI) / 180);
  const dL = c1[0] - c2[0];
  const da = a1 - a2;
  const db = b1 - b2;
  return Number(Math.sqrt(dL * dL + da * da + db * db).toFixed(4));
}

function assertFinite(raw: string, ...values: number[]): void {
  if (!values.every(Number.isFinite)) throw new Error(`Unsupported CSS color format: ${raw}`);
}

const NAMED_COLORS: Readonly<Record<string, string>> = {
  white: "#ffffff",
  black: "#000000",
  transparent: "rgba(0, 0, 0, 0)",
};

export function parseCssColor(raw: string): NormalizedColor {
  const input = raw.trim().toLowerCase();
  const mapped = NAMED_COLORS[input] ?? input;

  if (mapped.startsWith("#")) {
    const hex = mapped.slice(1);
    if (!/^[0-9a-f]*$/.test(hex)) throw new Error(`Invalid hex color: ${raw}`);
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 1;
    if (hex.length === 3) {
      r = parseInt(hex[0]! + hex[0]!, 16);
      g = parseInt(hex[1]! + hex[1]!, 16);
      b = parseInt(hex[2]! + hex[2]!, 16);
    } else if (hex.length === 4) {
      r = parseInt(hex[0]! + hex[0]!, 16);
      g = parseInt(hex[1]! + hex[1]!, 16);
      b = parseInt(hex[2]! + hex[2]!, 16);
      a = parseInt(hex[3]! + hex[3]!, 16) / 255;
    } else if (hex.length === 6) {
      r = parseInt(hex.slice(0, 2), 16);
      g = parseInt(hex.slice(2, 4), 16);
      b = parseInt(hex.slice(4, 6), 16);
    } else if (hex.length === 8) {
      r = parseInt(hex.slice(0, 2), 16);
      g = parseInt(hex.slice(2, 4), 16);
      b = parseInt(hex.slice(4, 6), 16);
      a = parseInt(hex.slice(6, 8), 16) / 255;
    } else {
      throw new Error(`Invalid hex color: ${raw}`);
    }
    const rgba: RgbaColor = { r, g, b, a };
    return {
      raw: raw.trim(),
      rgba,
      oklch: rgbaToOklch(rgba),
      relativeLuminance: relativeLuminance(rgba),
    };
  }

  const rgbMatch = mapped.match(
    /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/
  );
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    let a = 1;
    if (rgbMatch[4]) {
      a = rgbMatch[4].endsWith("%")
        ? Number(rgbMatch[4].slice(0, -1)) / 100
        : Number(rgbMatch[4]);
    }
    assertFinite(raw, r, g, b, a);
    const rgba: RgbaColor = { r: clamp(r, 0, 255), g: clamp(g, 0, 255), b: clamp(b, 0, 255), a: clamp(a, 0, 1) };
    return {
      raw: raw.trim(),
      rgba,
      oklch: rgbaToOklch(rgba),
      relativeLuminance: relativeLuminance(rgba),
    };
  }

  const hslMatch = mapped.match(
    /^hsla?\(\s*(-?[\d.]+)(deg|rad|grad|turn)?\s*[,\s]\s*([\d.]+)%\s*[,\s]\s*([\d.]+)%(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/
  );
  if (hslMatch) {
    let h = Number(hslMatch[1]);
    const unit = hslMatch[2];
    if (unit === "rad") h = (h * 180) / Math.PI;
    else if (unit === "grad") h = h * 0.9;
    else if (unit === "turn") h = h * 360;
    h = ((h % 360) + 360) % 360;
    const s = clamp(Number(hslMatch[3]) / 100, 0, 1);
    const l = clamp(Number(hslMatch[4]) / 100, 0, 1);
    let a = 1;
    if (hslMatch[5]) {
      a = hslMatch[5].endsWith("%")
        ? Number(hslMatch[5].slice(0, -1)) / 100
        : Number(hslMatch[5]);
    }
    assertFinite(raw, h, Number(hslMatch[3]), Number(hslMatch[4]), a);
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    let r1 = 0;
    let g1 = 0;
    let b1 = 0;
    if (h < 60) [r1, g1, b1] = [c, x, 0];
    else if (h < 120) [r1, g1, b1] = [x, c, 0];
    else if (h < 180) [r1, g1, b1] = [0, c, x];
    else if (h < 240) [r1, g1, b1] = [0, x, c];
    else if (h < 300) [r1, g1, b1] = [x, 0, c];
    else [r1, g1, b1] = [c, 0, x];
    const rgba: RgbaColor = {
      r: Math.round(clamp((r1 + m) * 255, 0, 255)),
      g: Math.round(clamp((g1 + m) * 255, 0, 255)),
      b: Math.round(clamp((b1 + m) * 255, 0, 255)),
      a: clamp(a, 0, 1),
    };
    return {
      raw: raw.trim(),
      rgba,
      oklch: rgbaToOklch(rgba),
      relativeLuminance: relativeLuminance(rgba),
    };
  }

  const oklchMatch = mapped.match(
    /^oklch\(\s*([\d.]+%?)\s+([\d.]+)\s+(-?[\d.]+)(?:deg)?(?:\s*\/\s*([\d.]+%?))?\s*\)$/
  );
  if (oklchMatch) {
    const rawL = oklchMatch[1]!;
    const L = clamp(rawL.endsWith("%") ? Number(rawL.slice(0, -1)) / 100 : Number(rawL), 0, 1);
    const C = Number(oklchMatch[2]);
    const H = ((Number(oklchMatch[3]) % 360) + 360) % 360;
    let a = 1;
    if (oklchMatch[4]) {
      a = oklchMatch[4].endsWith("%")
        ? Number(oklchMatch[4].slice(0, -1)) / 100
        : Number(oklchMatch[4]);
    }
    assertFinite(raw, L, C, H, a);
    const rgba = oklchToRgba(L, C, H, a);
    return {
      raw: raw.trim(),
      rgba,
      oklch: [Number(L.toFixed(4)), Number(C.toFixed(4)), Number(H.toFixed(2)), a],
      relativeLuminance: relativeLuminance(rgba),
    };
  }

  throw new Error(`Unsupported CSS color format: ${raw}`);
}
