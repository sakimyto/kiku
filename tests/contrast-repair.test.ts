import { expect, test } from "bun:test";
import { parseCssColor } from "../src/color.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { contrastRepair } from "../src/contrast-repair.ts";

// Reference for neutral sRGB only. No library luminance, contrast or ranking code.
function lightness(byte: number) {
  const v = byte / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function sample(dark: boolean, background: number, required: number) {
  const color = `rgb(${background},${background},${background})`;
  return {
    statePath: dark ? ["initial", "theme:dark"] : ["initial"],
    measured: { color, effectiveBg: color, required },
    fixHint: { cause: "Unreadable", suggestedActions: [] },
  };
}

test("every pair of 8-bit grey inks meets the strictest light and dark background, in either order", async () => {
  const { visual } = await parseContractBoundary({ contractInput: { inks: { label: "#111" } } });
  const greys = Array.from({ length: 256 }, (_, i) => ({
    ink: parseCssColor(`rgb(${i},${i},${i})`),
    luminance: lightness(i) + 0.05,
  }));
  const failures = [sample(false, 255, 3), sample(true, 0, 3), sample(false, 230, 4.5), sample(true, 25, 4.5)];
  const reversed = [...failures].reverse();
  const ratios = new WeakMap();
  let eligible = 0;
  for (const light of greys) {
    for (const dark of greys) {
      const candidate = { ...visual, inks: { label: { light: light.ink, dark: dark.ink } } };
      const minimum = Math.min((lightness(230) + 0.05) / light.luminance, dark.luminance / (lightness(25) + 0.05));
      const expected = minimum >= 4.5 ? Math.floor(minimum * 100) / 100 : undefined;
      const forward = contrastRepair(failures, candidate, ratios)?.contrast;
      const backward = contrastRepair(reversed, candidate, ratios)?.contrast;
      if (forward?.ratio !== expected || backward?.ratio !== expected ||
          (expected && (forward?.token !== "text-ink-label" || backward?.token !== forward.token))) {
        throw Error(JSON.stringify({ light: light.ink.raw, dark: dark.ink.raw, expected, forward, backward }));
      }
      if (expected) eligible++;
    }
  }
  expect(eligible).toBe(104 * 127); // light 0..103, dark 129..255
}, 15000);

test("a literal RGB candidate must pass after conversion to browser byte channels", async () => {
  for (const [n, expected] of [[118.4, "text-foreground"], [118.6, undefined]] as const) {
    const { visual } = await parseContractBoundary({
      themeCssContent: `@theme inline { --color-foreground:rgb(${n} ${n} ${n}) }`,
    });
    const repair = contrastRepair([sample(false, 255, 4.5)], visual, new WeakMap());
    expect(repair?.contrast?.token).toBe(expected);
  }
});
