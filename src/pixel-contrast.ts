import { inflateSync } from "node:zlib";
import { contrastRatio, relativeLuminance } from "./color.ts";
import type { RgbaColor } from "./types.ts";

export interface DecodedPng {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

export interface PixelRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ComplexContrastCandidate {
  readonly id: string;
  readonly target: {
    readonly selector: string;
    readonly role: string | null;
    readonly textPreview: string | null;
    readonly sourceHint: string | null;
    readonly classes: string[];
  };
  readonly fg: RgbaColor;
  readonly colorCss: string;
  readonly fontSizePx: number;
  readonly required: number;
  readonly rects: readonly PixelRect[];
}

export type ComplexContrastResult =
  | { readonly status: "pass" }
  | { readonly status: "skip" }
  | {
      readonly status: "fail";
      readonly ratio: number;
      readonly effectiveBg: string;
      readonly worstRatio: number;
    };

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_PNG_DIM = 8192;
const MAX_PNG_PIXELS = 32_000_000;

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Zero-dependency 8-bit non-interlaced PNG decoder (color types 0, 2, 3, 4, 6) backed by `node:zlib`.
 */
export function decodePngRgba(buffer: Uint8Array): DecodedPng | null {
  if (buffer.byteLength < 33) return null;
  for (let i = 0; i < 8; i++) {
    if (buffer[i] !== PNG_SIG[i]) return null;
  }

  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let interlace = 0;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idatChunks: Uint8Array[] = [];

  while (offset + 12 <= buffer.byteLength) {
    const length = view.getUint32(offset, false);
    const typeOffset = offset + 4;
    const dataOffset = offset + 8;
    const endOffset = dataOffset + length;
    if (endOffset + 4 > buffer.byteLength) return null;

    const c0 = buffer[typeOffset]!;
    const c1 = buffer[typeOffset + 1]!;
    const c2 = buffer[typeOffset + 2]!;
    const c3 = buffer[typeOffset + 3]!;
    const chunkType = String.fromCharCode(c0, c1, c2, c3);

    if (chunkType === "IHDR") {
      if (length !== 13) return null;
      width = view.getUint32(dataOffset, false);
      height = view.getUint32(dataOffset + 4, false);
      bitDepth = buffer[dataOffset + 8]!;
      colorType = buffer[dataOffset + 9]!;
      const compression = buffer[dataOffset + 10]!;
      const filter = buffer[dataOffset + 11]!;
      interlace = buffer[dataOffset + 12]!;
      if (
        width <= 0 ||
        height <= 0 ||
        width > MAX_PNG_DIM ||
        height > MAX_PNG_DIM ||
        width * height > MAX_PNG_PIXELS ||
        bitDepth !== 8 ||
        compression !== 0 ||
        filter !== 0 ||
        interlace !== 0
      ) {
        return null;
      }
    } else if (chunkType === "PLTE") {
      palette = buffer.subarray(dataOffset, endOffset);
    } else if (chunkType === "tRNS") {
      trns = buffer.subarray(dataOffset, endOffset);
    } else if (chunkType === "IDAT") {
      idatChunks.push(buffer.subarray(dataOffset, endOffset));
    } else if (chunkType === "IEND") {
      break;
    }

    offset = endOffset + 4;
  }

  if (width === 0 || height === 0 || idatChunks.length === 0) return null;

  const bytesPerPixel =
    colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 || colorType === 3 ? 1 : 0;
  if (bytesPerPixel === 0) return null;
  if (colorType === 3 && !palette) return null;

  const totalIdatLen = idatChunks.reduce((acc, c) => acc + c.byteLength, 0);
  const packed = new Uint8Array(totalIdatLen);
  let pos = 0;
  for (const chunk of idatChunks) {
    packed.set(chunk, pos);
    pos += chunk.byteLength;
  }

  let inflated: Buffer;
  try {
    inflated = inflateSync(packed);
  } catch {
    return null;
  }

  const stride = width * bytesPerPixel;
  if (inflated.byteLength < height * (stride + 1)) return null;

  const raw = new Uint8Array(height * stride);
  let inPos = 0;
  for (let y = 0; y < height; y++) {
    const filterType = inflated[inPos++]!;
    const rowOffset = y * stride;
    const prevOffset = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const filt = inflated[inPos++]!;
      const a = x >= bytesPerPixel ? raw[rowOffset + x - bytesPerPixel]! : 0;
      const b = y > 0 ? raw[prevOffset + x]! : 0;
      const c = x >= bytesPerPixel && y > 0 ? raw[prevOffset + x - bytesPerPixel]! : 0;
      let val: number;
      if (filterType === 0) val = filt;
      else if (filterType === 1) val = (filt + a) & 0xff;
      else if (filterType === 2) val = (filt + b) & 0xff;
      else if (filterType === 3) val = (filt + ((a + b) >>> 1)) & 0xff;
      else if (filterType === 4) val = (filt + paeth(a, b, c)) & 0xff;
      else return null;
      raw[rowOffset + x] = val;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  if (colorType === 6) {
    rgba.set(raw);
  } else if (colorType === 2) {
    let src = 0;
    let dst = 0;
    for (let i = 0; i < width * height; i++) {
      rgba[dst++] = raw[src++]!;
      rgba[dst++] = raw[src++]!;
      rgba[dst++] = raw[src++]!;
      rgba[dst++] = 255;
    }
  } else if (colorType === 0) {
    let dst = 0;
    for (let i = 0; i < width * height; i++) {
      const g = raw[i]!;
      rgba[dst++] = g;
      rgba[dst++] = g;
      rgba[dst++] = g;
      rgba[dst++] = 255;
    }
  } else if (colorType === 4) {
    let src = 0;
    let dst = 0;
    for (let i = 0; i < width * height; i++) {
      const g = raw[src++]!;
      const a = raw[src++]!;
      rgba[dst++] = g;
      rgba[dst++] = g;
      rgba[dst++] = g;
      rgba[dst++] = a;
    }
  } else if (colorType === 3 && palette) {
    let dst = 0;
    for (let i = 0; i < width * height; i++) {
      const idx = raw[i]!;
      const pIdx = idx * 3;
      rgba[dst++] = palette[pIdx] ?? 0;
      rgba[dst++] = palette[pIdx + 1] ?? 0;
      rgba[dst++] = palette[pIdx + 2] ?? 0;
      rgba[dst++] = trns && idx < trns.byteLength ? trns[idx]! : 255;
    }
  }

  return { width, height, rgba };
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx]!;
}

/**
 * Evaluate rendered background pixels underneath actual non-whitespace glyph-run rects
 * for a text element over a complex CSS background (`linear-gradient`, `radial-gradient`,
 * `background-image`, `backdrop-filter`).
 *
 * Strict 0% false-positive policy:
 * - Each rect in `candidate.rects` represents a tight non-whitespace glyph run and is evaluated independently.
 * - Fails only when a glyph run is uniformly unreadable (`p95 < required` across the pixels directly behind
 *   those glyphs), AND when some runs pass while others fail, requires smooth background curvature
 *   (`p90Curvature <= 0.12`) so high-frequency photographic / checkerboard noise never false-positives.
 * - Passes when every sampled glyph run has `p10 >= required`.
 * - Mixed / high-frequency backgrounds where glyph unreadability is not established return `"skip"` (0% FP).
 */
export function evaluateComplexContrastCandidate(
  png: DecodedPng,
  viewportWidth: number,
  viewportHeight: number,
  candidate: ComplexContrastCandidate
): ComplexContrastResult {
  if (viewportWidth <= 0 || viewportHeight <= 0 || candidate.rects.length === 0) {
    return { status: "skip" };
  }

  const scaleX = png.width / viewportWidth;
  const scaleY = png.height / viewportHeight;
  const secondDiffs: number[] = [];

  interface RunVerdict {
    readonly status: "pass" | "fail" | "skip";
    readonly ratio: number;
    readonly worstRatio: number;
    readonly effectiveBg: string;
  }

  const runVerdicts: RunVerdict[] = [];

  for (const rect of candidate.rects) {
    const padX = rect.width >= 6 ? 1 : 0;
    const padY = rect.height >= 6 ? 1 : 0;
    const x0 = Math.max(0, Math.floor((rect.x + padX) * scaleX));
    const y0 = Math.max(0, Math.floor((rect.y + padY) * scaleY));
    const x1 = Math.min(png.width - 1, Math.floor((rect.x + rect.width - padX) * scaleX));
    const y1 = Math.min(png.height - 1, Math.floor((rect.y + rect.height - padY) * scaleY));
    if (x1 <= x0 || y1 <= y0) continue;

    const spanX = x1 - x0;
    const spanY = y1 - y0;
    const cols = Math.min(20, Math.max(3, Math.round(spanX / 6) + 1));
    const rows = Math.min(10, Math.max(3, Math.round(spanY / 4) + 1));
    const rowLums: number[][] = [];
    const runSamples: Array<{ ratio: number; r: number; g: number; b: number }> = [];

    for (let ry = 0; ry < rows; ry++) {
      const py = rows === 1 ? y0 : Math.min(y1, Math.round(y0 + (spanY * ry) / (rows - 1)));
      const curRow: number[] = [];
      for (let cx = 0; cx < cols; cx++) {
        const px = cols === 1 ? x0 : Math.min(x1, Math.round(x0 + (spanX * cx) / (cols - 1)));
        const off = (py * png.width + px) * 4;
        const r = png.rgba[off]!;
        const g = png.rgba[off + 1]!;
        const b = png.rgba[off + 2]!;
        const bg: RgbaColor = { r, g, b, a: 1 };
        const ratio = contrastRatio(candidate.fg, bg);
        const lum = relativeLuminance(bg);
        runSamples.push({ ratio, r, g, b });
        curRow.push(lum);
        if (cx >= 2) {
          secondDiffs.push(Math.abs(curRow[cx]! - 2 * curRow[cx - 1]! + curRow[cx - 2]!));
        }
        if (ry >= 2) {
          secondDiffs.push(Math.abs(lum - 2 * rowLums[ry - 1]![cx]! + rowLums[ry - 2]![cx]!));
        }
      }
      rowLums.push(curRow);
    }

    if (runSamples.length < 4) continue;
    runSamples.sort((a, b) => a.ratio - b.ratio);
    const ratios = runSamples.map((s) => s.ratio);
    const p10 = percentile(ratios, 0.1);
    const p50Sample = runSamples[Math.floor((runSamples.length - 1) * 0.5)]!;
    const p95 = percentile(ratios, 0.95);

    if (p10 >= candidate.required) {
      runVerdicts.push({
        status: "pass",
        ratio: p50Sample.ratio,
        worstRatio: ratios[0]!,
        effectiveBg: `rgb(${p50Sample.r}, ${p50Sample.g}, ${p50Sample.b})`,
      });
    } else if (p95 < candidate.required) {
      // Virtually every background pixel directly underneath this glyph run fails WCAG AA.
      runVerdicts.push({
        status: "fail",
        ratio: p50Sample.ratio,
        worstRatio: ratios[0]!,
        effectiveBg: `rgb(${p50Sample.r}, ${p50Sample.g}, ${p50Sample.b})`,
      });
    } else {
      runVerdicts.push({
        status: "skip",
        ratio: p50Sample.ratio,
        worstRatio: ratios[0]!,
        effectiveBg: `rgb(${p50Sample.r}, ${p50Sample.g}, ${p50Sample.b})`,
      });
    }
  }

  if (runVerdicts.length === 0) return { status: "skip" };

  if (runVerdicts.every((v) => v.status === "pass")) {
    return { status: "pass" };
  }

  const failingRuns = runVerdicts.filter((v) => v.status === "fail");
  if (failingRuns.length > 0) {
    const allFailed = failingRuns.length === runVerdicts.length;
    if (!allFailed) {
      // Partial-run failure: confirm smooth background (gradient / frosted glass) so a single tiny word
      // landing inside one bright tile of a busy checkerboard/photo does not false-positive.
      secondDiffs.sort((a, b) => a - b);
      const p90Curvature = secondDiffs.length > 0 ? percentile(secondDiffs, 0.9) : Infinity;
      if (p90Curvature > 0.12) return { status: "skip" };
    }
    failingRuns.sort((a, b) => a.ratio - b.ratio);
    const worst = failingRuns[0]!;
    return {
      status: "fail",
      ratio: worst.ratio,
      worstRatio: worst.worstRatio,
      effectiveBg: worst.effectiveBg,
    };
  }

  return { status: "skip" };
}
