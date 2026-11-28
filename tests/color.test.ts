import { describe, expect, test } from "bun:test";
import { contrastRatio, oklchDistance, parseCssColor } from "../src/color.ts";

describe("color normalization and WCAG contrast", () => {
  test("computes accurate WCAG 2.1 contrast ratio for black on white", () => {
    const black = parseCssColor("#000000");
    const white = parseCssColor("#ffffff");
    expect(contrastRatio(black.rgba, white.rgba)).toBe(21);
  });

  test("detects low-contrast gray pair below 4.5:1", () => {
    const faint = parseCssColor("#a1a1aa");
    const card = parseCssColor("#f4f4f5");
    const ratio = contrastRatio(faint.rgba, card.rgba);
    expect(ratio).toBeLessThan(3);
  });

  test("parses oklch() and computes positive color distance", () => {
    const a = parseCssColor("oklch(0.62 0.22 250)");
    const b = parseCssColor("#ffffff");
    expect(a.rgba.b).toBeGreaterThan(a.rgba.r);
    expect(oklchDistance(a.oklch, b.oklch)).toBeGreaterThan(0.2);
  });
});
