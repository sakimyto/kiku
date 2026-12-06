import type { NormalizedColor, RgbaColor } from "./types.ts";

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function clampAlpha(alpha: number): number {
  return Number.isFinite(alpha) ? clamp(alpha, 0, 1) : alpha > 0 ? 1 : 0;
}

function srgbChannelToLinear(c255: number): number {
  const c = clamp(c255 / 255, 0, 1);
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgbChannel(c: number): number {
  if (!Number.isFinite(c)) return c > 0 ? 255 : 0;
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

const EXACT_CONTRAST_SCALE = 329460n * 10n ** 40n;
let exactLinearTable: readonly bigint[] | undefined;

function getExactLinearTable(): readonly bigint[] {
  if (exactLinearTable) return exactLinearTable;
  exactLinearTable = Array.from({ length: 256 }, (_, c) => {
    if (c <= 10) return (BigInt(c) * 100n * EXACT_CONTRAST_SCALE) / 329460n;
    if (c === 255) return EXACT_CONTRAST_SCALE;
    const p = BigInt(1000 * c + 14025);
    const q = 269025n;
    const n = (p ** 12n * EXACT_CONTRAST_SCALE ** 5n) / q ** 12n;
    let x = 1n << BigInt(Math.ceil(n.toString(2).length / 5) + 1);
    for (;;) {
      const y = (4n * x + n / x ** 4n) / 5n;
      if (y >= x) return x;
      x = y;
    }
  });
  return exactLinearTable;
}

function isByteChannel(v: number): boolean {
  return Number.isInteger(v) && v >= 0 && v <= 255;
}

function exactSrgbLuminanceScaled(c: RgbaColor): bigint {
  const table = getExactLinearTable();
  return 2126n * table[c.r]! + 7152n * table[c.g]! + 722n * table[c.b]!;
}

export function contrastRatio(fg: RgbaColor, bg: RgbaColor): number {
  const effectiveFg = fg.a < 1 ? alphaComposite(fg, bg) : fg;
  const l1 = relativeLuminance(effectiveFg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  // Floor, not round, to two decimals: a ratio of 4.496 must not report as meeting 4.5.
  // Outside 1e-9 in scaled (x100) units (= 1e-11 in ratio), float64 cannot cross a 0.01 grid line
  // (proven max float64 ratio error <= 6.5e-13, i.e. <= 6.5e-11 scaled).
  // Inside that narrow band for 8-bit sRGB channels, settle the boundary with exact BigInt arithmetic (C4d).
  const scaled = ((lighter + 0.05) / (darker + 0.05)) * 100;
  const floored = Math.floor(scaled);
  const frac = scaled - floored;
  if (
    (frac <= 1e-9 || frac >= 1 - 1e-9) &&
    isByteChannel(effectiveFg.r) &&
    isByteChannel(effectiveFg.g) &&
    isByteChannel(effectiveFg.b) &&
    isByteChannel(bg.r) &&
    isByteChannel(bg.g) &&
    isByteChannel(bg.b)
  ) {
    const y1 = exactSrgbLuminanceScaled(effectiveFg);
    const y2 = exactSrgbLuminanceScaled(bg);
    const hi = y1 >= y2 ? y1 : y2;
    const lo = y1 >= y2 ? y2 : y1;
    const k = Math.round(scaled);
    const offset = 500n * EXACT_CONTRAST_SCALE;
    return 100n * (hi + offset) >= BigInt(k) * (lo + offset) ? k / 100 : (k - 1) / 100;
  }
  return floored / 100;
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

  let hRounded = Number(H.toFixed(2));
  if (!Number.isFinite(hRounded) || hRounded >= 360 || hRounded < 0 || Object.is(hRounded, -0)) hRounded = 0;

  return [
    Number(L.toFixed(4)),
    Number(C.toFixed(4)),
    hRounded,
    Number(rgba.a.toFixed(3)),
  ];
}

function oklabLmsToRgba(l_: number, m_: number, s_: number, alpha: number): RgbaColor {
  const safeA = clampAlpha(alpha);
  if (Number.isNaN(l_) || Number.isNaN(m_) || Number.isNaN(s_)) {
    return { r: 0, g: 0, b: 0, a: safeA };
  }
  // Scaling (l_, m_, s_) by k > 0 preserves the sign of every linear RGB channel after cubing while preventing Inf - Inf = NaN.
  const maxAbs = Math.max(Math.abs(l_), Math.abs(m_), Math.abs(s_));
  if (!Number.isFinite(maxAbs)) {
    l_ = Number.isFinite(l_) ? 0 : l_ > 0 ? 1e6 : -1e6;
    m_ = Number.isFinite(m_) ? 0 : m_ > 0 ? 1e6 : -1e6;
    s_ = Number.isFinite(s_) ? 0 : s_ > 0 ? 1e6 : -1e6;
  } else if (maxAbs > 1e6) {
    const scale = 1e6 / maxAbs;
    l_ *= scale;
    m_ *= scale;
    s_ *= scale;
  }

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
    a: safeA,
  };
}

export function oklchToRgba(L: number, C: number, H: number, alpha = 1): RgbaColor {
  const hRad = (H * Math.PI) / 180;
  const a = C * Math.cos(hRad);
  const b = C * Math.sin(hRad);

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  return oklabLmsToRgba(l_, m_, s_, alpha);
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

function parseCssChannel(token: string, pctScale: number): number {
  if (token === "none") return 0;
  return token.endsWith("%") ? (Number(token.slice(0, -1)) / 100) * pctScale : Number(token);
}

function parseCssAngleDeg(token: string, unit?: string): number {
  if (token === "none") return 0;
  let deg = Number(token);
  if (unit === "rad") deg = (deg * 180) / Math.PI;
  else if (unit === "grad") deg = deg * 0.9;
  else if (unit === "turn") deg = deg * 360;
  return ((deg % 360) + 360) % 360;
}

function parseCssAlpha(token?: string): number {
  if (token === undefined) return 1;
  if (token === "none") return 0;
  return token.endsWith("%") ? Number(token.slice(0, -1)) / 100 : Number(token);
}

function oklabToRgba(L: number, a: number, b: number, alpha = 1): RgbaColor {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  return oklabLmsToRgba(l_, m_, s_, alpha);
}

function labToRgba(L: number, a: number, b: number, alpha = 1): RgbaColor {
  // CSS Color 4: CIE Lab (D50) -> XYZ D50 -> Bradford XYZ D65 -> linear sRGB
  const safeA = clampAlpha(alpha);
  if (Number.isNaN(L) || Number.isNaN(a) || Number.isNaN(b)) {
    return { r: 0, g: 0, b: 0, a: safeA };
  }
  const kappa = 24389 / 27;
  const epsilon = 216 / 24389;
  let f1 = (L + 16) / 116;
  let f0 = a / 500 + f1;
  let f2 = f1 - b / 200;
  const maxF = Math.max(Math.abs(f0), Math.abs(f1), Math.abs(f2));
  let fScaled = false;
  if (!Number.isFinite(maxF)) {
    f0 = Number.isFinite(f0) ? 0 : f0 > 0 ? 1e6 : -1e6;
    f1 = Number.isFinite(f1) ? 0 : f1 > 0 ? 1e6 : -1e6;
    f2 = Number.isFinite(f2) ? 0 : f2 > 0 ? 1e6 : -1e6;
    fScaled = true;
  } else if (maxF > 1e100) {
    const scale = 1e100 / maxF;
    f0 *= scale;
    f1 *= scale;
    f2 *= scale;
    fScaled = true;
  }
  let xr = f0 * f0 * f0 > epsilon ? f0 * f0 * f0 : (116 * f0 - 16) / kappa;
  let yr = fScaled
    ? (f1 * f1 * f1 > epsilon ? f1 * f1 * f1 : (116 * f1 - 16) / kappa)
    : (L > kappa * epsilon ? f1 * f1 * f1 : L / kappa);
  let zr = f2 * f2 * f2 > epsilon ? f2 * f2 * f2 : (116 * f2 - 16) / kappa;
  const maxXyz = Math.max(Math.abs(xr), Math.abs(yr), Math.abs(zr));
  if (!Number.isFinite(maxXyz)) {
    xr = Number.isFinite(xr) ? 0 : xr > 0 ? 1e6 : -1e6;
    yr = Number.isFinite(yr) ? 0 : yr > 0 ? 1e6 : -1e6;
    zr = Number.isFinite(zr) ? 0 : zr > 0 ? 1e6 : -1e6;
  } else if (maxXyz > 1e100) {
    const scale = 1e100 / maxXyz;
    xr *= scale;
    yr *= scale;
    zr *= scale;
  }
  const x50 = xr * 0.3457 / 0.3585;
  const y50 = yr;
  const z50 = zr * (1 - 0.3457 - 0.3585) / 0.3585;
  // Bradford D50 -> D65
  const x65 = 0.9554734527042182 * x50 - 0.023098536874261423 * y50 + 0.0632593086610217 * z50;
  const y65 = -0.028369706963208136 * x50 + 1.0099954580058226 * y50 + 0.021041398966943008 * z50;
  const z65 = 0.012314001688319899 * x50 - 0.020507696433477912 * y50 + 1.3303659366080753 * z50;
  // XYZ D65 -> linear sRGB
  const r = 3.2409699419045226 * x65 - 1.537383177570094 * y65 - 0.4986107602930034 * z65;
  const g = -0.9692436362808796 * x65 + 1.8759675015077202 * y65 + 0.04155505740717559 * z65;
  const bl = 0.05563007969699366 * x65 - 0.20397695888897652 * y65 + 1.0569715142428786 * z65;
  return {
    r: linearToSrgbChannel(r),
    g: linearToSrgbChannel(g),
    b: linearToSrgbChannel(bl),
    a: safeA,
  };
}

function srgbTransferToLinear(c: number): number {
  const sign = c < 0 ? -1 : 1;
  const abs = Math.abs(c);
  return sign * (abs <= 0.04045 ? abs / 12.92 : Math.pow((abs + 0.055) / 1.055, 2.4));
}

function colorSpaceToRgba(space: string, c1: number, c2: number, c3: number, alpha: number): RgbaColor | null {
  if (space === "srgb") {
    return {
      r: Math.round(clamp(c1, 0, 1) * 255),
      g: Math.round(clamp(c2, 0, 1) * 255),
      b: Math.round(clamp(c3, 0, 1) * 255),
      a: clamp(alpha, 0, 1),
    };
  }
  if (space === "srgb-linear") {
    return {
      r: linearToSrgbChannel(c1),
      g: linearToSrgbChannel(c2),
      b: linearToSrgbChannel(c3),
      a: clamp(alpha, 0, 1),
    };
  }
  if (space === "display-p3") {
    const lr = srgbTransferToLinear(c1);
    const lg = srgbTransferToLinear(c2);
    const lb = srgbTransferToLinear(c3);
    // Display P3 linear -> linear sRGB
    const r = 1.2249401762805588 * lr - 0.22494017628055877 * lg;
    const g = -0.04205695470968816 * lr + 1.0420569547096881 * lg;
    const b = -0.01963755459033443 * lr - 0.07863604555063195 * lg + 1.0982736001409665 * lb;
    return {
      r: linearToSrgbChannel(r),
      g: linearToSrgbChannel(g),
      b: linearToSrgbChannel(b),
      a: clamp(alpha, 0, 1),
    };
  }
  if (space === "xyz" || space === "xyz-d65") {
    const r = 3.2409699419045226 * c1 - 1.537383177570094 * c2 - 0.4986107602930034 * c3;
    const g = -0.9692436362808796 * c1 + 1.8759675015077202 * c2 + 0.04155505740717559 * c3;
    const b = 0.05563007969699366 * c1 - 0.20397695888897652 * c2 + 1.0569715142428786 * c3;
    return {
      r: linearToSrgbChannel(r),
      g: linearToSrgbChannel(g),
      b: linearToSrgbChannel(b),
      a: clamp(alpha, 0, 1),
    };
  }
  if (space === "xyz-d50") {
    const x65 = 0.9554734527042182 * c1 - 0.023098536874261423 * c2 + 0.0632593086610217 * c3;
    const y65 = -0.028369706963208136 * c1 + 1.0099954580058226 * c2 + 0.021041398966943008 * c3;
    const z65 = 0.012314001688319899 * c1 - 0.020507696433477912 * c2 + 1.3303659366080753 * c3;
    const r = 3.2409699419045226 * x65 - 1.537383177570094 * y65 - 0.4986107602930034 * z65;
    const g = -0.9692436362808796 * x65 + 1.8759675015077202 * y65 + 0.04155505740717559 * z65;
    const b = 0.05563007969699366 * x65 - 0.20397695888897652 * y65 + 1.0569715142428786 * z65;
    return {
      r: linearToSrgbChannel(r),
      g: linearToSrgbChannel(g),
      b: linearToSrgbChannel(b),
      a: clamp(alpha, 0, 1),
    };
  }
  if (space === "a98-rgb") {
    const toLin = (v: number) => (v < 0 ? -1 : 1) * Math.pow(Math.abs(v), 563 / 256);
    const lr = toLin(c1), lg = toLin(c2), lb = toLin(c3);
    const r = 1.3983557489661276 * lr - 0.3983557489661276 * lg;
    const g = lg;
    const b = -0.04293829733118824 * lg + 1.0429382973311882 * lb;
    return { r: linearToSrgbChannel(r), g: linearToSrgbChannel(g), b: linearToSrgbChannel(b), a: clamp(alpha, 0, 1) };
  }
  if (space === "rec2020") {
    const alpha2020 = 1.09929682680944;
    const beta2020 = 0.018053968510807;
    const toLin = (v: number) => {
      const sign = v < 0 ? -1 : 1;
      const abs = Math.abs(v);
      return sign * (abs < beta2020 * 4.5 ? abs / 4.5 : Math.pow((abs + alpha2020 - 1) / alpha2020, 1 / 0.45));
    };
    const lr = toLin(c1), lg = toLin(c2), lb = toLin(c3);
    const r = 1.6604910021084354 * lr - 0.5876411387885495 * lg - 0.07284986331988588 * lb;
    const g = -0.12455047452159074 * lr + 1.1328998971259603 * lg - 0.008349422604369477 * lb;
    const b = -0.018150763354905303 * lr - 0.10057889800800739 * lg + 1.1187296613629127 * lb;
    return { r: linearToSrgbChannel(r), g: linearToSrgbChannel(g), b: linearToSrgbChannel(b), a: clamp(alpha, 0, 1) };
  }
  if (space === "prophoto-rgb") {
    const toLin = (v: number) => {
      const sign = v < 0 ? -1 : 1;
      const abs = Math.abs(v);
      return sign * (abs <= 16 / 512 ? abs / 16 : Math.pow(abs, 1.8));
    };
    const lr = toLin(c1), lg = toLin(c2), lb = toLin(c3);
    const x50 = 0.7977604896723027 * lr + 0.13518583717574031 * lg + 0.0313493495815248 * lb;
    const y50 = 0.2880711282292934 * lr + 0.7118432178101014 * lg + 0.00008565396060525902 * lb;
    const z50 = 0.8251046025104601 * lb;
    return colorSpaceToRgba("xyz-d50", x50, y50, z50, alpha);
  }
  return null;
}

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

  const num = "[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:e[+-]?\\d+)?";
  const oklchRe = new RegExp(`^oklch\\(\\s*(none|${num}%?)\\s+(none|${num}%?)\\s+(none|${num})(deg|rad|grad|turn)?(?:\\s*\\/\\s*(none|${num}%?))?\\s*\\)$`);
  const oklchMatch = mapped.match(oklchRe);
  if (oklchMatch) {
    const L = clamp(parseCssChannel(oklchMatch[1]!, 1), 0, 1);
    const C = Math.max(0, parseCssChannel(oklchMatch[2]!, 0.4));
    const H = parseCssAngleDeg(oklchMatch[3]!, oklchMatch[4]);
    const a = clamp(parseCssAlpha(oklchMatch[5]), 0, 1);
    assertFinite(raw, L, C, H, a);
    const rgba = oklchToRgba(L, C, H, a);
    return {
      raw: raw.trim(),
      rgba,
      oklch: rgbaToOklch(rgba),
      relativeLuminance: relativeLuminance(rgba),
    };
  }

  const oklabRe = new RegExp(`^oklab\\(\\s*(none|${num}%?)\\s+(none|${num}%?)\\s+(none|${num}%?)(?:\\s*\\/\\s*(none|${num}%?))?\\s*\\)$`);
  const oklabMatch = mapped.match(oklabRe);
  if (oklabMatch) {
    const L = clamp(parseCssChannel(oklabMatch[1]!, 1), 0, 1);
    const aCh = parseCssChannel(oklabMatch[2]!, 0.4);
    const bCh = parseCssChannel(oklabMatch[3]!, 0.4);
    const alpha = clamp(parseCssAlpha(oklabMatch[4]), 0, 1);
    assertFinite(raw, L, aCh, bCh, alpha);
    const rgba = oklabToRgba(L, aCh, bCh, alpha);
    return {
      raw: raw.trim(),
      rgba,
      oklch: rgbaToOklch(rgba),
      relativeLuminance: relativeLuminance(rgba),
    };
  }

  const labRe = new RegExp(`^lab\\(\\s*(none|${num}%?)\\s+(none|${num}%?)\\s+(none|${num}%?)(?:\\s*\\/\\s*(none|${num}%?))?\\s*\\)$`);
  const labMatch = mapped.match(labRe);
  if (labMatch) {
    const L = clamp(parseCssChannel(labMatch[1]!, 100), 0, 100);
    const aCh = parseCssChannel(labMatch[2]!, 125);
    const bCh = parseCssChannel(labMatch[3]!, 125);
    const alpha = clamp(parseCssAlpha(labMatch[4]), 0, 1);
    assertFinite(raw, L, aCh, bCh, alpha);
    const rgba = labToRgba(L, aCh, bCh, alpha);
    return {
      raw: raw.trim(),
      rgba,
      oklch: rgbaToOklch(rgba),
      relativeLuminance: relativeLuminance(rgba),
    };
  }

  const lchRe = new RegExp(`^lch\\(\\s*(none|${num}%?)\\s+(none|${num}%?)\\s+(none|${num})(deg|rad|grad|turn)?(?:\\s*\\/\\s*(none|${num}%?))?\\s*\\)$`);
  const lchMatch = mapped.match(lchRe);
  if (lchMatch) {
    const L = clamp(parseCssChannel(lchMatch[1]!, 100), 0, 100);
    const C = Math.max(0, parseCssChannel(lchMatch[2]!, 150));
    const H = parseCssAngleDeg(lchMatch[3]!, lchMatch[4]);
    const alpha = clamp(parseCssAlpha(lchMatch[5]), 0, 1);
    assertFinite(raw, L, C, H, alpha);
    const hRad = (H * Math.PI) / 180;
    const rgba = labToRgba(L, C * Math.cos(hRad), C * Math.sin(hRad), alpha);
    return {
      raw: raw.trim(),
      rgba,
      oklch: rgbaToOklch(rgba),
      relativeLuminance: relativeLuminance(rgba),
    };
  }

  const colorFnRe = new RegExp(`^color\\(\\s*([a-z0-9-]+)\\s+(none|${num}%?)\\s+(none|${num}%?)\\s+(none|${num}%?)(?:\\s*\\/\\s*(none|${num}%?))?\\s*\\)$`);
  const colorFnMatch = mapped.match(colorFnRe);
  if (colorFnMatch) {
    const space = colorFnMatch[1]!;
    const c1 = parseCssChannel(colorFnMatch[2]!, 1);
    const c2 = parseCssChannel(colorFnMatch[3]!, 1);
    const c3 = parseCssChannel(colorFnMatch[4]!, 1);
    const alpha = clamp(parseCssAlpha(colorFnMatch[5]), 0, 1);
    assertFinite(raw, c1, c2, c3, alpha);
    const rgba = colorSpaceToRgba(space, c1, c2, c3, alpha);
    if (rgba) {
      return {
        raw: raw.trim(),
        rgba,
        oklch: rgbaToOklch(rgba),
        relativeLuminance: relativeLuminance(rgba),
      };
    }
  }

  throw new Error(`Unsupported CSS color format: ${raw}`);
}
