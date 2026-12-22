// SPDX-License-Identifier: MIT
import { inflateSync } from "node:zlib";
export interface Bitmap {
  width: number;
  height: number;
  bpp: number;
  data: Uint8Array;
}
export function decodePng(buf: Buffer): Bitmap {
  let p = 8,
    width = 0,
    height = 0,
    bpp = 0;
  const idat: Buffer[] = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p),
      type = buf.toString("latin1", p + 4, p + 8),
      body = buf.subarray(p + 8, p + 8 + len);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      if (body[8] !== 8 || body[12] !== 0 || (body[9] !== 2 && body[9] !== 6)) throw new Error("unsupported png");
      bpp = body[9] === 6 ? 4 : 3;
    } else if (type === "IDAT") idat.push(body);
    p += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat)),
    stride = width * bpp,
    data = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)]!,
      src = y * (stride + 1) + 1,
      dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? data[dst + x - bpp]! : 0,
        b = y ? data[dst + x - stride]! : 0,
        c = x >= bpp && y ? data[dst + x - stride - bpp]! : 0;
      let pred = 0;
      if (f === 1) pred = a;
      else if (f === 2) pred = b;
      else if (f === 3) pred = (a + b) >> 1;
      else if (f === 4) {
        const q = a + b - c,
          pa = Math.abs(q - a),
          pb = Math.abs(q - b),
          pc = Math.abs(q - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      data[dst + x] = raw[src + x]! + pred;
    }
  }
  return { width, height, bpp, data };
}
