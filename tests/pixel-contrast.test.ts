import { deflateSync } from "node:zlib";
import { describe, expect, test } from "bun:test";
import {
  decodePngRgba,
  evaluateComplexContrastCandidate,
  type ComplexContrastCandidate,
  type DecodedPng,
} from "../src/pixel-contrast.ts";

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

function encodeTestPng(width: number, height: number, rgba: Uint8Array, colorType: 2 | 6 = 6, filterType = 0): Uint8Array {
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  const packed = new Uint8Array(height * stride);
  for (let i = 0; i < width * height; i++) {
    packed[i * bpp] = rgba[i * 4]!;
    packed[i * bpp + 1] = rgba[i * 4 + 1]!;
    packed[i * bpp + 2] = rgba[i * 4 + 2]!;
    if (bpp === 4) packed[i * bpp + 3] = rgba[i * 4 + 3]!;
  }
  for (let y = 0; y < height; y++) {
    const rowOut = y * (stride + 1);
    const rowIn = y * stride;
    const prevIn = (y - 1) * stride;
    raw[rowOut] = filterType;
    for (let x = 0; x < stride; x++) {
      const cur = packed[rowIn + x]!;
      const a = x >= bpp ? packed[rowIn + x - bpp]! : 0;
      const b = y > 0 ? packed[prevIn + x]! : 0;
      const c = x >= bpp && y > 0 ? packed[prevIn + x - bpp]! : 0;
      let val = cur;
      if (filterType === 1) val = (cur - a) & 0xff;
      else if (filterType === 2) val = (cur - b) & 0xff;
      else if (filterType === 3) val = (cur - ((a + b) >>> 1)) & 0xff;
      else if (filterType === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        val = (cur - pr) & 0xff;
      }
      raw[rowOut + 1 + x] = val;
    }
  }
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const c1 = pngChunk("IHDR", ihdr);
  const c2 = pngChunk("IDAT", deflateSync(raw));
  const c3 = pngChunk("IEND", new Uint8Array(0));
  const total = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let pos = 0;
  for (const part of [sig, c1, c2, c3]) {
    total.set(part, pos);
    pos += part.length;
  }
  return total;
}

function makeCandidate(fg: [number, number, number], width = 200, height = 40): ComplexContrastCandidate {
  return {
    id: "c-0",
    target: { selector: "#hero", role: "p", textPreview: "Headline", sourceHint: null, classes: [] },
    fg: { r: fg[0], g: fg[1], b: fg[2], a: 1 },
    colorCss: `rgb(${fg[0]}, ${fg[1]}, ${fg[2]})`,
    fontSizePx: 16,
    required: 4.5,
    rects: [{ x: 0, y: 0, width, height }],
  };
}

describe("pixel-contrast PNG decoder & complex-background evaluator", () => {
  test("decodes RGB and RGBA PNGs across all 5 scanline filter types and rejects invalid inputs", () => {
    const w = 16;
    const h = 12;
    const rgba = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 4;
        rgba[off] = (x * 15 + y * 3) & 0xff;
        rgba[off + 1] = (y * 20) & 0xff;
        rgba[off + 2] = ((x + y) * 9) & 0xff;
        rgba[off + 3] = 255;
      }
    }
    for (const colorType of [2, 6] as const) {
      for (const filter of [0, 1, 2, 3, 4]) {
        const encoded = encodeTestPng(w, h, rgba, colorType, filter);
        const decoded = decodePngRgba(encoded);
        expect(decoded).not.toBeNull();
        expect(decoded!.width).toBe(w);
        expect(decoded!.height).toBe(h);
        expect(decoded!.rgba).toEqual(rgba);
      }
    }
    expect(decodePngRgba(new Uint8Array([1, 2, 3, 4]))).toBeNull();
  });

  test("distinguishes readable dark gradients, unreadable light/split gradients, and noisy checkerboards with 0% FP", () => {
    const w = 200;
    const h = 40;
    const buildPng = (pixel: (x: number, y: number) => [number, number, number]): DecodedPng => {
      const rgba = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const [r, g, b] = pixel(x, y);
          const off = (y * w + x) * 4;
          rgba[off] = r;
          rgba[off + 1] = g;
          rgba[off + 2] = b;
          rgba[off + 3] = 255;
        }
      }
      return { width: w, height: h, rgba };
    };

    // 1. Clean dark gradient (#0f172a -> #1e3a8a) + white text -> PASS
    const darkGrad = buildPng((x) => {
      const t = x / (w - 1);
      return [Math.round(15 + 15 * t), Math.round(23 + 35 * t), Math.round(42 + 96 * t)];
    });
    expect(evaluateComplexContrastCandidate(darkGrad, w, h, makeCandidate([255, 255, 255]))).toEqual({
      status: "pass",
    });

    // 2. Pastel light gradient (#e0f2fe -> #f0f9ff) + white text -> FAIL
    const pastelGrad = buildPng((x) => {
      const t = x / (w - 1);
      return [Math.round(224 + 16 * t), Math.round(242 + 7 * t), Math.round(254 + t)];
    });
    const pastelRes = evaluateComplexContrastCandidate(pastelGrad, w, h, makeCandidate([255, 255, 255]));
    expect(pastelRes.status).toBe("fail");
    if (pastelRes.status === "fail") {
      expect(pastelRes.ratio).toBeLessThan(1.5);
    }

    // 3. Smooth split gradient (dark navy -> pure white) with glyph runs on both ends -> FAIL on unreadable right glyph run
    const splitGrad = buildPng((x) => {
      const t = x / (w - 1);
      return [Math.round(15 + 240 * t), Math.round(23 + 232 * t), Math.round(42 + 213 * t)];
    });
    const splitCandidate: ComplexContrastCandidate = {
      ...makeCandidate([255, 255, 255]),
      rects: [
        { x: 4, y: 8, width: 40, height: 20 },
        { x: 150, y: 8, width: 44, height: 20 },
      ],
    };
    const splitRes = evaluateComplexContrastCandidate(splitGrad, w, h, splitCandidate);
    expect(splitRes.status).toBe("fail");

    // 4. Preserved-whitespace counterexample: black -> white (40%-60%) -> black.
    //    - A single pooled bounding box spanning whitespace must NOT fail (conservatively skipped).
    //    - Tight glyph-run rects strictly on the black ends PASS with 0% FP.
    const blackWhiteBlack = buildPng((x) => {
      const t = x / (w - 1);
      if (t <= 0.4) {
        const u = t / 0.4;
        const c = Math.round(255 * u);
        return [c, c, c];
      }
      if (t <= 0.6) return [255, 255, 255];
      const u = (1 - t) / 0.4;
      const c = Math.round(255 * u);
      return [c, c, c];
    });
    expect(
      evaluateComplexContrastCandidate(blackWhiteBlack, w, h, makeCandidate([255, 255, 255]))
    ).toEqual({ status: "skip" });
    expect(
      evaluateComplexContrastCandidate(blackWhiteBlack, w, h, {
        ...makeCandidate([255, 255, 255]),
        rects: [
          { x: 2, y: 8, width: 12, height: 20 },
          { x: 186, y: 8, width: 12, height: 20 },
        ],
      })
    ).toEqual({ status: "pass" });

    // 5. High-frequency noisy checkerboard (#000 / #fff alternating blocks) + white text -> SKIP (0% FP)
    const noisy = buildPng((x, y) => ((Math.floor(x / 6) + Math.floor(y / 6)) % 2 === 0 ? [0, 0, 0] : [255, 255, 255]));
    expect(evaluateComplexContrastCandidate(noisy, w, h, makeCandidate([255, 255, 255]))).toEqual({
      status: "skip",
    });

    // 6. Retina 2x DPR scaling maps logical viewport rect cleanly
    const res2x = evaluateComplexContrastCandidate(pastelGrad, w / 2, h / 2, makeCandidate([255, 255, 255], w / 2, h / 2));
    expect(res2x.status).toBe("fail");
  });
});
