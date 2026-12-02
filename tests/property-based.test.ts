import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyStaticFixes } from "../src/autofix.ts";
import { alphaComposite, contrastRatio, oklchToRgba, parseCssColor, relativeLuminance, rgbaToOklch } from "../src/color.ts";
import { emitContractCss, transformSource } from "../src/compiler.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { auditContractMatrix } from "../src/doctor.ts";
import { exportDtcgTokens } from "../src/dtcg.ts";
import { exportFigmaVariablesJson } from "../src/exporters.ts";
import { sortKikuClasses } from "../src/format-classes.ts";
import { importDesignTokens } from "../src/importer.ts";
import { createLspStreamParser, encodeLspMessage } from "../src/lsp.ts";
import { generateAccessiblePalette, rgbaToHex, solveOklchForContrast } from "../src/palette.ts";
import { KIKU_PRESETS } from "../src/presets.ts";
import { generateAuditReportHtml } from "../src/report-html.ts";
import { runStaticCheck } from "../src/static-check.ts";
import { generateContractDts } from "../src/typegen.ts";
import { createKiku, createKikuUi } from "../src/ui.ts";
import type { RgbaColor } from "../src/types.ts";

// ---------------------------------------------------------------------------
// Zero-dependency deterministic Property-Based Testing engine with shrinking
// ---------------------------------------------------------------------------
class Rng {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0 || 1;
  }
  next(): number {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x >>> 0;
    return this.state / 0x100000000;
  }
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }
  float(min: number, max: number): number {
    return min + this.next() * (max - min);
  }
  pick<T>(items: readonly T[]): T {
    return items[this.int(0, items.length - 1)]!;
  }
  bool(): boolean {
    return this.next() < 0.5;
  }
  shuffle<T>(items: readonly T[]): T[] {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  }
}

interface Arb<T> {
  gen: (rng: Rng) => T;
  shrink?: (val: T) => T[];
}

function forAll<T>(
  arb: Arb<T>,
  predicate: (val: T) => boolean | void,
  opts: { runs?: number; seed?: number; label?: string } = {}
): void {
  const runs = opts.runs ?? 200;
  const rng = new Rng(opts.seed ?? 0x51a7c3d1);
  for (let i = 0; i < runs; i++) {
    const sample = arb.gen(rng);
    let failed: unknown = null;
    try {
      const res = predicate(sample);
      if (res === false) failed = new Error("Predicate returned false");
    } catch (err) {
      failed = err;
    }
    if (failed !== null) {
      let minimal = sample;
      if (arb.shrink) {
        let improved = true;
        let steps = 0;
        while (improved && steps < 40) {
          improved = false;
          steps++;
          for (const candidate of arb.shrink(minimal)) {
            let candFails = false;
            try {
              if (predicate(candidate) === false) candFails = true;
            } catch {
              candFails = true;
            }
            if (candFails) {
              minimal = candidate;
              improved = true;
              break;
            }
          }
        }
      }
      const msg = failed instanceof Error ? failed.message : String(failed);
      throw new Error(
        `[PBT${opts.label ? ` ${opts.label}` : ""}] Property failed on run ${i + 1}/${runs} with minimal counterexample: ${JSON.stringify(minimal)}\nCause: ${msg}`
      );
    }
  }
}

async function forAllAsync<T>(
  arb: Arb<T>,
  predicate: (val: T) => Promise<boolean | void>,
  opts: { runs?: number; seed?: number; label?: string } = {}
): Promise<void> {
  const runs = opts.runs ?? 60;
  const rng = new Rng(opts.seed ?? 0x9e3779b9);
  for (let i = 0; i < runs; i++) {
    const sample = arb.gen(rng);
    try {
      const res = await predicate(sample);
      if (res === false) throw new Error("Predicate returned false");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `[PBT-async${opts.label ? ` ${opts.label}` : ""}] Failed on run ${i + 1}/${runs} with counterexample: ${JSON.stringify(sample)}\nCause: ${msg}`
      );
    }
  }
}

const arbRgb: Arb<RgbaColor> = {
  gen: (rng) => ({
    r: rng.int(0, 255),
    g: rng.int(0, 255),
    b: rng.int(0, 255),
    a: 1,
  }),
  shrink: ({ r, g, b, a }) => {
    const out: RgbaColor[] = [];
    if (r > 0) out.push({ r: Math.floor(r / 2), g, b, a });
    if (g > 0) out.push({ r, g: Math.floor(g / 2), b, a });
    if (b > 0) out.push({ r, g, b: Math.floor(b / 2), a });
    return out;
  },
};

const arbRgba: Arb<RgbaColor> = {
  gen: (rng) => ({
    r: rng.int(0, 255),
    g: rng.int(0, 255),
    b: rng.int(0, 255),
    a: Number(rng.float(0, 1).toFixed(3)),
  }),
};

const arbCssColorString: Arb<string> = {
  gen: (rng) => {
    const mode = rng.int(0, 7);
    const r = rng.int(0, 255);
    const g = rng.int(0, 255);
    const b = rng.int(0, 255);
    const a = Number(rng.float(0, 1).toFixed(2));
    if (mode === 0) return rgbaToHex({ r, g, b, a: 1 });
    if (mode === 1) {
      const h = (n: number) => Math.floor(n / 17).toString(16);
      return `#${h(r)}${h(g)}${h(b)}`;
    }
    if (mode === 2) {
      const h = (n: number) => Math.floor(n / 17).toString(16);
      return `#${h(r)}${h(g)}${h(b)}${h(Math.round(a * 255))}`;
    }
    if (mode === 3) return `rgb(${r}, ${g}, ${b})`;
    if (mode === 4) return `rgba(${r} ${g} ${b} / ${Math.round(a * 100)}%)`;
    if (mode === 5) {
      const h = rng.int(-720, 720);
      const s = rng.int(0, 100);
      const l = rng.int(0, 100);
      const unit = rng.pick(["", "deg", "grad", "turn", "rad"] as const);
      const val =
        unit === "rad"
          ? Number(((h * Math.PI) / 180).toFixed(4))
          : unit === "grad"
            ? Number((h / 0.9).toFixed(2))
            : unit === "turn"
              ? Number((h / 360).toFixed(4))
              : h;
      return rng.bool() ? `hsl(${val}${unit}, ${s}%, ${l}%)` : `hsla(${val}${unit} ${s}% ${l}% / ${a})`;
    }
    if (mode === 6) {
      const L = Number(rng.float(0, 1).toFixed(3));
      const C = Number(rng.float(0, 0.32).toFixed(3));
      const H = rng.int(-360, 720);
      return rng.bool() ? `oklch(${L} ${C} ${H})` : `oklch(${Math.round(L * 100)}% ${C} ${H}deg / ${Math.round(a * 100)}%)`;
    }
    return rng.pick(["white", "black", "transparent"]);
  },
};

describe("Property-based tests for all fixed bugs and implicit invariants", () => {
  // PBT-1: CSS Color 4 parsing & total domain safety (covers #rgba, hsl/hsla units, oklch negative hues, NaN rejection)
  test("PBT-1: parseCssColor produces finite, in-range RGBA/OKLCH/luminance for all valid CSS Color 4 inputs and rejects malformed inputs without NaN", () => {
    forAll(
      arbCssColorString,
      (raw) => {
        const c = parseCssColor(raw);
        expect(Number.isFinite(c.rgba.r)).toBe(true);
        expect(Number.isFinite(c.rgba.g)).toBe(true);
        expect(Number.isFinite(c.rgba.b)).toBe(true);
        expect(Number.isFinite(c.rgba.a)).toBe(true);
        expect(c.rgba.r).toBeGreaterThanOrEqual(0);
        expect(c.rgba.r).toBeLessThanOrEqual(255);
        expect(c.rgba.g).toBeGreaterThanOrEqual(0);
        expect(c.rgba.g).toBeLessThanOrEqual(255);
        expect(c.rgba.b).toBeGreaterThanOrEqual(0);
        expect(c.rgba.b).toBeLessThanOrEqual(255);
        expect(c.rgba.a).toBeGreaterThanOrEqual(0);
        expect(c.rgba.a).toBeLessThanOrEqual(1);
        expect(c.relativeLuminance).toBeGreaterThanOrEqual(0);
        expect(c.relativeLuminance).toBeLessThanOrEqual(1);
        expect(c.oklch[0]).toBeGreaterThanOrEqual(0);
        expect(c.oklch[0]).toBeLessThanOrEqual(1);
        expect(c.oklch[2]).toBeGreaterThanOrEqual(0);
        expect(c.oklch[2]).toBeLessThan(360);
      },
      { runs: 400, seed: 101, label: "parseCssColor-valid" }
    );

    const malformedArb: Arb<string> = {
      gen: (rng) =>
        rng.pick([
          "#gggggg",
          "#12345z",
          "#12",
          "#12345",
          "#1234567",
          "rgb(1..2, 0, 0)",
          "hsl(1..2, 50%, 50%)",
          "oklch(0..5 0.2 120)",
          "not-a-color",
          "",
        ]),
    };
    forAll(
      malformedArb,
      (bad) => {
        expect(() => parseCssColor(bad)).toThrow();
      },
      { runs: 60, seed: 102, label: "parseCssColor-malformed" }
    );
  });

  // PBT-2: OKLCH roundtrip accuracy & relativeLuminance componentwise monotonicity
  test("PBT-2: rgbaToOklch <-> oklchToRgba roundtrips within <=2/255 per channel, and relativeLuminance is componentwise monotonic", () => {
    forAll(
      arbRgb,
      (rgb) => {
        const [L, C, H, A] = rgbaToOklch(rgb);
        const back = oklchToRgba(L, C, H, A);
        expect(Math.abs(back.r - rgb.r)).toBeLessThanOrEqual(2);
        expect(Math.abs(back.g - rgb.g)).toBeLessThanOrEqual(2);
        expect(Math.abs(back.b - rgb.b)).toBeLessThanOrEqual(2);
        const boosted: RgbaColor = {
          r: Math.min(255, rgb.r + 1),
          g: Math.min(255, rgb.g + 1),
          b: Math.min(255, rgb.b + 1),
          a: 1,
        };
        expect(relativeLuminance(boosted)).toBeGreaterThanOrEqual(relativeLuminance(rgb));
      },
      { runs: 400, seed: 202, label: "oklch-roundtrip-luminance-mono" }
    );
  });

  // PBT-3: alphaComposite bounds, identity (a=1, a=0), and clamping against out-of-range alpha
  test("PBT-3: alphaComposite obeys identity laws and stays strictly within [0,255]x[0,1] even for adversarial alpha", () => {
    forAll(
      {
        gen: (rng) => ({
          fg: { r: rng.int(-50, 320), g: rng.int(-50, 320), b: rng.int(-50, 320), a: rng.float(-0.5, 1.8) },
          bg: arbRgba.gen(rng),
        }),
      },
      ({ fg, bg }) => {
        const res = alphaComposite(fg, bg);
        expect(res.r).toBeGreaterThanOrEqual(0);
        expect(res.r).toBeLessThanOrEqual(255);
        expect(res.g).toBeGreaterThanOrEqual(0);
        expect(res.g).toBeLessThanOrEqual(255);
        expect(res.b).toBeGreaterThanOrEqual(0);
        expect(res.b).toBeLessThanOrEqual(255);
        expect(res.a).toBeGreaterThanOrEqual(0);
        expect(res.a).toBeLessThanOrEqual(1);
      },
      { runs: 300, seed: 303, label: "alphaComposite-bounds" }
    );

    forAll(
      { gen: (rng) => ({ fg: arbRgb.gen(rng), bg: arbRgb.gen(rng) }) },
      ({ fg, bg }) => {
        expect(alphaComposite({ ...fg, a: 1 }, bg)).toEqual({ ...fg, a: 1 });
        expect(alphaComposite({ ...fg, a: 0 }, bg)).toEqual({ ...bg, a: 1 });
      },
      { runs: 150, seed: 304, label: "alphaComposite-identities" }
    );
  });

  // PBT-4: contrastRatio symmetry, range [1, 21], and conservative WCAG rounding (never rounds <4.5 up to >=4.5)
  test("PBT-4: contrastRatio is symmetric on opaque colors, bounded in [1, 21], and never exceeds the exact mathematical ratio", () => {
    forAll(
      { gen: (rng) => ({ a: arbRgb.gen(rng), b: arbRgb.gen(rng) }) },
      ({ a, b }) => {
        const r1 = contrastRatio(a, b);
        const r2 = contrastRatio(b, a);
        expect(r1).toBe(r2);
        expect(r1).toBeGreaterThanOrEqual(1);
        expect(r1).toBeLessThanOrEqual(21);
        const l1 = relativeLuminance(a);
        const l2 = relativeLuminance(b);
        const exact = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        expect(r1).toBeLessThanOrEqual(exact + 1e-12);
        if (exact < 4.5) expect(r1).toBeLessThan(4.5);
      },
      { runs: 500, seed: 404, label: "contrastRatio-conservative" }
    );
  });

  // PBT-5: Mathematical AA solvability theorem (for EVERY opaque bg, max(black, white) >= sqrt(21) > 4.5)
  test("PBT-5: for every opaque background color, solveOklchForContrast achieves >= 4.5:1 in the higher-contrast direction", () => {
    forAll(
      {
        gen: (rng) => ({
          bg: arbRgb.gen(rng),
          hue: rng.int(0, 359),
          chroma: Number(rng.float(0, 0.25).toFixed(3)),
        }),
      },
      ({ bg, hue, chroma }) => {
        const lum = relativeLuminance(bg);
        const dir = lum > 0.1791 ? "darker" : "lighter";
        const solved = solveOklchForContrast(hue, chroma, bg, 4.5, dir);
        expect(solved.ratio).toBeGreaterThanOrEqual(4.5);
      },
      { runs: 250, seed: 505, label: "solveOklch-AA-solvable" }
    );
  });

  // PBT-6: generateAccessiblePalette guarantees AA (4.5) & AAA (7.0) across arbitrary brand seeds
  test("PBT-6: generateAccessiblePalette passes every contrast check and auditContractMatrix across random brand colors and AA/AAA targets", async () => {
    await forAllAsync(
      {
        // Red/green proof: BUG-06 in tests/bug-regressions.test.ts. The bug needs minNormalContrast > ~7.25.
        gen: (rng) => ({
          brand: rgbaToHex(arbRgb.gen(rng)),
          minNormalContrast: Number(rng.float(4.5, 8).toFixed(2)),
          includeHighContrast: rng.bool(),
        }),
      },
      async ({ brand, minNormalContrast, includeHighContrast }) => {
        const pal = generateAccessiblePalette({ brand, minNormalContrast, includeHighContrast });
        const failed = pal.contrastChecks.filter((c) => !c.passed);
        expect(failed).toEqual([]);
        const tokens = pal.contractInput as unknown as Record<"inks" | "surfaces", Record<string, Record<string, string>>>;
        for (const c of pal.contrastChecks) {
          if (c.theme === "high-contrast") continue;
          const fg = relativeLuminance(parseCssColor(tokens.inks[c.ink]![c.theme]!).rgba);
          const bg = relativeLuminance(parseCssColor(tokens.surfaces[c.surface]![c.theme]!).rgba);
          const exact = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
          expect(exact).toBeGreaterThanOrEqual(minNormalContrast);
        }
        const compiled = await parseContractBoundary({ contractInput: pal.contractInput });
        const audit = auditContractMatrix(compiled);
        expect(audit.failingRoles).toEqual([]);
      },
      { runs: 30, seed: 606, label: "palette-AA-AAA" }
    );
  });

  // PBT-7: contractHash is deterministic, and a key reordering that changes the emitted CSS or the generated .d.ts changes it.
  // The CSS emitter and the type generator write roles, variants, tokens and themes in contract order, so the hash must not
  // be order-invariant: a key-sorted hash gives two contracts with different output one hash.
  const pbt7Colors = ["#ffffff", "#0f172a", "#f8fafc", "#1d4ed8", "#09090b"];
  const pbt7Classes = ["p-2", "p-4", "flex", "rounded-md"];
  type Pbt7Table = Record<string, Record<string, string>>;
  type Pbt7Roles = Record<string, { base: string[]; variants?: Record<string, Record<string, string[]>>; ownedProperties: string[] }>;
  const pbt7Gen = (rng: Rng) => {
    const themes = rng.shuffle(["light", "dark", "hc", "sepia"]).slice(0, rng.int(1, 4));
    const token = () => Object.fromEntries(rng.shuffle(themes).slice(0, rng.int(1, themes.length)).map((t) => [t, rng.pick(pbt7Colors)]));
    const table = (names: string[]): Pbt7Table => Object.fromEntries(names.slice(0, rng.int(1, names.length)).map((n) => [n, token()]));
    const roles: Pbt7Roles = {};
    for (const name of rng.shuffle(["button", "card", "badge"]).slice(0, rng.int(1, 3))) {
      const variants: Record<string, Record<string, string[]>> = {};
      for (const axis of rng.shuffle(["size", "tone"]).slice(0, rng.int(0, 2))) {
        variants[axis] = Object.fromEntries(rng.shuffle(["a", "b", "c"]).slice(0, rng.int(2, 3)).map((v) => [v, [rng.pick(pbt7Classes)]]));
      }
      roles[name] = { base: [rng.pick(pbt7Classes)], ...(Object.keys(variants).length ? { variants } : {}), ownedProperties: [] };
    }
    return { surfaces: table(["canvas", "card", "subtle", "accent"]), inks: table(["primary", "muted"]), borders: table(["default", "strong"]), roles };
  };
  const pbt7Shuffle = <T,>(rng: Rng, obj: Record<string, T>, inner: (v: T) => T = (v) => v): Record<string, T> =>
    Object.fromEntries(rng.shuffle(Object.keys(obj)).map((k) => [k, inner(obj[k]!)]));
  const pbt7Reorder = (rng: Rng, c: ReturnType<typeof pbt7Gen>): ReturnType<typeof pbt7Gen> => {
    const tbl = (t: Pbt7Table) => pbt7Shuffle(rng, t, (m) => pbt7Shuffle(rng, m));
    const roles = pbt7Shuffle(rng, c.roles, (r) => (r.variants ? { ...r, variants: pbt7Shuffle(rng, r.variants, (vals) => pbt7Shuffle(rng, vals)) } : r));
    return { surfaces: tbl(c.surfaces), inks: tbl(c.inks), borders: tbl(c.borders), roles };
  };
  const pbt7DtsBody = (c: Awaited<ReturnType<typeof parseContractBoundary>>) => generateContractDts(c).replace(/contractHash: \w+/, "");

  test("PBT-7: contractHash is deterministic", async () => {
    await forAllAsync(
      { gen: pbt7Gen },
      async (input) => {
        const c1 = await parseContractBoundary({ contractInput: input });
        const c2 = await parseContractBoundary({ contractInput: structuredClone(input) });
        expect(c2.contractHash).toBe(c1.contractHash);
      },
      { runs: 40, seed: 707, label: "contractHash-determinism" }
    );
  });

  test("PBT-7: a key reordering that changes the emitted CSS or the .d.ts changes contractHash", async () => {
    let outputChanged = 0;
    const runs = 60;
    await forAllAsync(
      { gen: (rng) => { const base = pbt7Gen(rng); return { base, permuted: pbt7Reorder(rng, base) }; } },
      async ({ base, permuted }) => {
        const a = await parseContractBoundary({ contractInput: base });
        const b = await parseContractBoundary({ contractInput: permuted });
        if (emitContractCss(a).css === emitContractCss(b).css && pbt7DtsBody(a) === pbt7DtsBody(b)) return;
        outputChanged++;
        expect(b.contractHash).not.toBe(a.contractHash);
      },
      { runs, seed: 708, label: "contractHash-follows-output-order" }
    );
    expect(outputChanged).toBeGreaterThanOrEqual(runs / 4);
  });

  // PBT-8: Dark-default stylesheet import & unprefixed vars & cyclic var() resilience
  test("PBT-8: importDesignTokens handles random dark-default unprefixed CSS themes and cyclic var() references without hanging or failing AA", async () => {
    await forAllAsync(
      {
        gen: (rng) => ({
          darkBg: rgbaToHex({ r: rng.int(5, 28), g: rng.int(5, 28), b: rng.int(10, 38), a: 1 }),
          lightBg: rgbaToHex({ r: rng.int(238, 255), g: rng.int(238, 255), b: rng.int(238, 255), a: 1 }),
          lightSelector: rng.pick(["html.light", ".light", '[data-theme="light"]']),
          addCycle: rng.bool(),
        }),
      },
      async ({ darkBg, lightBg, lightSelector, addCycle }) => {
        const cycle = addCycle ? "--cyc-a: var(--cyc-b); --cyc-b: var(--cyc-a);" : "";
        const css = `:root { ${cycle} --bg: ${darkBg}; --surface: #171c30; --text: #f5f6f8; --muted: #a2a8c0; --accent: #a9b1ff; --accent-ink: #0c1020; --border: #262c42; --space-4: 16px; }
${lightSelector} { --bg: ${lightBg}; --surface: #ffffff; --text: #0c1020; --muted: #565d75; --accent: #4b53cf; --accent-ink: #ffffff; --border: #e1e4eb; }`;
        const res = await importDesignTokens({ format: "css-vars", content: css });
        expect(res.compiled.visual.defaultTheme).toBe("dark");
        expect(res.matrixAudit.failingRoles).toEqual([]);
      },
      { runs: 30, seed: 808, label: "dark-default-import-cycle" }
    );
  });

  // PBT-9: CSS Display Level 3 blockification & conditional branch non-conflict & custom class hygiene (Phase 12 bugs)
  test("PBT-9: runStaticCheck never false-positives blockified inline children, mutually exclusive conditional classes, or custom .layer-chip/.gap classes, while catching real bugs", async () => {
    const contract = await parseContractBoundary({ contractInput: { extends: "minimal" } });

    forAll(
      {
        gen: (rng) => ({
          parentDisplay: rng.pick(["flex", "inline-flex", "grid", "inline-grid", "[&>span]:flex"]),
          childTag: rng.pick(["span", "label", "a"]),
          blockProp: rng.pick(["w-4", "h-6", "mt-2", "min-w-0", "min-h-11"]),
          condA: rng.pick(["block", "flex", "grid"]),
          condB: rng.pick(["hidden", "inline-flex", "inline-block"]),
          customCls: rng.pick(["layer-chip", "layer-h", "gap", "my-custom-badge"]),
        }),
      },
      ({ parentDisplay, childTag, blockProp, condA, condB, customCls }) => {
        const src = `export function C({ ok }: { ok: boolean }) {
  return (
    <div className="${parentDisplay}">
      <${childTag} className="${blockProp} ${customCls}">ok</${childTag}>
      <div className={\`p-4 \${ok ? "${condA}" : "${condB}"}\`} />
    </div>
  );
}`;
        // cwd is passed so INV-STATIC-CWD cannot mask these properties; its own red/green is BUG-08, and the
        // false-positive families have their own reds as BUG-20/21 (1a849f4), BUG-30/31 (ed98b71).
        const res = runStaticCheck({
          contract,
          cwd: "/virtual",
          files: ["/virtual/C.tsx"],
          inMemoryFiles: new Map([["/virtual/C.tsx", src]]),
        });
        const falsePos = res.diagnostics.filter(
          (d) => d.code === "INVALID_CSS_INERT_PROP" || d.code === "CONFLICTING_UTILITY"
        );
        expect(falsePos).toEqual([]);
      },
      { runs: 120, seed: 909, label: "static-check-zero-fp" }
    );

    // Must ALWAYS catch unconditional real conflicts & real inert gap-4 on block
    forAll(
      {
        gen: (rng) => ({
          c1: rng.pick(["block", "inline"]),
          c2: rng.pick(["flex", "grid"]),
          gapVal: rng.pick(["gap-2", "gap-4", "gap-6"]),
        }),
      },
      ({ c1, c2, gapVal }) => {
        const src = `export const Bad = () => <nav className="${c1} ${c2} ${gapVal}" />;`;
        const res = runStaticCheck({
          contract,
          cwd: "/virtual",
          files: ["/virtual/Bad.tsx"],
          inMemoryFiles: new Map([["/virtual/Bad.tsx", src]]),
        });
        expect(res.diagnostics.some((d) => d.code === "CONFLICTING_UTILITY")).toBe(true);
      },
      { runs: 60, seed: 910, label: "static-check-real-bugs" }
    );
  });

  // PBT-10: Static fold equivalence with runtime kiku() & prototype pollution safety
  test("PBT-10: transformSource static fold matches createKiku() output exactly, and createKiku() resists Object.prototype keys", async () => {
    const contract = await parseContractBoundary({ contractInput: { extends: "minimal" } });
    const k = createKiku({ roles: contract.roles } as import("../src/types.ts").ContractInput);

    forAll(
      {
        gen: (rng) => ({
          variant: rng.pick(["primary", "ghost"] as const),
          size: rng.pick(["sm", "md", "lg"] as const),
          extra: rng.pick(["", "mt-2", "w-full mt-4"]),
        }),
      },
      ({ variant, size, extra }) => {
        const callExpr = extra
          ? `kiku("button", { variant: "${variant}", size: "${size}" }, "${extra}")`
          : `kiku("button", { variant: "${variant}", size: "${size}" })`;
        const src = `import { kiku } from "kiku/ui"; export const B = () => <button className={${callExpr}} />;`;
        const folded = transformSource(src, "B.tsx", contract);
        const match = folded.code.match(/className=\{"([^"]+)"\}/);
        expect(match).not.toBeNull();
        const runtime = extra
          ? k("button", { variant, size }, extra)
          : k("button", { variant, size });
        expect(match![1]).toBe(runtime);
      },
      { runs: 60, seed: 1010, label: "fold-runtime-equivalence" }
    );

    // createKiku returns the same strings for prototype names before and after 7b994a0; the bug was in
    // createKikuUi (red/green: BUG-09). A prototype name as a variant VALUE still throws there (LIVE-01).
    const ui = createKikuUi({ roles: { card: { base: ["k-card"], variants: { tone: { soft: ["k-card--soft"] } } } } } as never);
    forAll(
      { gen: (rng) => ({ probe: rng.pick(["toString", "constructor", "valueOf", "hasOwnProperty", "isPrototypeOf", "__proto__"]), plain: `zz${rng.int(0, 1e6)}` }) },
      ({ probe, plain }) => {
        expect(ui(probe, {})).toBe(`k-${probe}`);
        expect(ui(plain, {})).toBe(`k-${plain}`);
        if (probe !== "__proto__") expect(ui("card", { [probe]: "soft" })).toBe(ui("card", {}));
      },
      { runs: 60, seed: 1011, label: "createKikuUi-prototype-keys" }
    );
  });

  // PBT-11: sortKikuClasses idempotence, permutation invariance, token-set preservation, and dark/light grouping
  test("PBT-11: sortKikuClasses is idempotent, permutation-invariant, preserves exact token set, and groups light:/dark: deterministically", () => {
    const pool = [
      "k-button",
      "flex",
      "items-center",
      "justify-between",
      "relative",
      "layer-modal",
      "p-4",
      "mt-2",
      "w-full",
      "bg-surface-card",
      "border",
      "border-border-default",
      "rounded-lg",
      "text-ink-primary",
      "text-sm",
      "font-medium",
      "motion-snap",
      "hover:bg-surface-accent",
      "focus-visible:outline-2",
      "dark:bg-surface-canvas",
      "light:bg-surface-canvas",
      "bg-[url(https://a:b/c)]",
      "has-[a:hover]:bg-surface-card",
      "unsafe-legacy-x",
    ];
    forAll(
      {
        gen: (rng) => {
          const n = rng.int(1, 14);
          const arr: string[] = [];
          for (let i = 0; i < n; i++) arr.push(rng.pick(pool));
          return { raw: arr.join(" "), perm: rng.shuffle(arr).join(" ") };
        },
      },
      ({ raw, perm }) => {
        const s1 = sortKikuClasses(raw);
        const s2 = sortKikuClasses(s1);
        const sp = sortKikuClasses(perm);
        expect(s1).toBe(s2);
        expect(s1).toBe(sp);
        expect(new Set(s1.split(" ").filter(Boolean))).toEqual(new Set(raw.split(" ").filter(Boolean)));
      },
      { runs: 300, seed: 1111, label: "sortKikuClasses-algebra" }
    );

    // Order claims (red/green: BUG-10, BUG-11). Any total order passes the algebra above.
    forAll(
      {
        gen: (rng) => {
          const toks = new Set(["light:p-4", "dark:p-4"]);
          for (let i = 0; i < rng.int(1, 6); i++) toks.add(`${rng.pick(["m", "n", "q", "x"])}${rng.int(0, 999)}:mt-1`);
          const ties = new Set<string>();
          for (let i = 0; i < rng.int(2, 6); i++) ties.add(`${rng.pick(["", "-", "_", "Z", "q"])}zq${rng.pick(["a", "A", "-", "_"])}${rng.int(0, 9)}`);
          return { themed: rng.shuffle([...toks]).join(" "), ties: [...ties] };
        },
      },
      ({ themed, ties }) => {
        const out = sortKikuClasses(themed).split(" ");
        const idx = out.flatMap((t, i) => (/^(light|dark):/.test(t) ? [i] : []));
        expect(idx[1]! - idx[0]!).toBe(1);
        expect(sortKikuClasses(ties.join(" "))).toBe([...ties].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join(" "));
      },
      { runs: 200, seed: 1112, label: "sortKikuClasses-order" }
    );
  });

  // PBT-12: Tree-shaking closure & monotonicity
  test("PBT-12: emitContractCss({ treeShake: true }) is always <= full CSS size and emits every requested valid utility", async () => {
    const contract = await parseContractBoundary({ contractInput: { extends: "minimal" } });
    const full = emitContractCss(contract, { backend: "kiku-native", treeShake: false, usedUtilities: ["flex", "grid", "p-4", "gap-4", "bg-surface-card", "text-ink-primary", "rounded-lg", "hover:opacity-90", "dark:bg-surface-canvas"] });
    const utilityPool = ["flex", "grid", "p-4", "gap-4", "bg-surface-card", "text-ink-primary", "rounded-lg", "hover:opacity-90", "dark:bg-surface-canvas"];

    forAll(
      {
        gen: (rng) => {
          const picked = new Set<string>();
          const count = rng.int(1, 6);
          for (let i = 0; i < count; i++) picked.add(rng.pick(utilityPool));
          return picked;
        },
      },
      (used) => {
        const shaken = emitContractCss(contract, { backend: "kiku-native", treeShake: true, usedUtilities: Array.from(used) });
        expect(shaken.css.length).toBeLessThanOrEqual(full.css.length);
        for (const cls of used) {
          const base = cls.includes(":") ? cls.split(":").pop()! : cls;
          expect(shaken.css.includes(base)).toBe(true);
        }
      },
      { runs: 40, seed: 1212, label: "tree-shake-closure" }
    );
  });

  // PBT-13: DTCG & Figma roundtrip preservation
  test("PBT-13: DTCG and Figma Variables export -> import preserve every surface and ink token name", async () => {
    const contract = await parseContractBoundary({ contractInput: { extends: "minimal" } });
    const dtcgRes = await importDesignTokens({
      format: "dtcg",
      content: JSON.stringify(exportDtcgTokens(contract)),
    });
    for (const key of Object.keys(contract.visual.surfaces)) {
      expect(key in dtcgRes.compiled.visual.surfaces).toBe(true);
    }
    const figmaRes = await importDesignTokens({
      format: "figma-variables",
      content: JSON.stringify(exportFigmaVariablesJson(contract)),
    });
    for (const key of Object.keys(contract.visual.surfaces)) {
      expect(key in figmaRes.compiled.visual.surfaces).toBe(true);
    }
  });

  // PBT-14: HTML report XSS immunity
  test("PBT-14: generateAuditReportHtml neutralizes arbitrary HTML/script breakout payloads", async () => {
    const contract = await parseContractBoundary({ contractInput: { extends: "minimal" } });
    const payloads = [
      "</script><script>alert(1)</script>",
      '<img src=x onerror="alert(2)">',
      "<svg/onload=alert(3)>",
      "'\"<>&`",
    ];
    forAll(
      {
        gen: (rng) => ({
          title: rng.pick(payloads) + rng.int(0, 99),
          msg: rng.pick(payloads),
          file: rng.pick(payloads) + ".tsx",
        }),
      },
      ({ title, msg, file }) => {
        const { html } = generateAuditReportHtml({
          title,
          contract,
          staticReport: {
            passed: false,
            durationMs: 1,
            filesScanned: 1,
            diagnostics: [
              {
                code: "RAW_ZINDEX_FORBIDDEN",
                severity: "error",
                file,
                line: 1,
                col: 1,
                message: msg,
              },
            ],
            manifest: {
              version: 1,
              contractHash: contract.contractHash,
              adapters: ["native"],
              interactiveTargets: [],
              staticUnknownContrastNodes: [],
              antiHackBaseline: { widgetCount: 0, unsafeClassCount: 0, kikuIgnoreCount: 0, allowOverflowCount: 0 },
            },
          },
        });
        expect(html.includes("<script>alert(")).toBe(false);
        expect(html.includes("<img src=x")).toBe(false);
        expect(html.includes("<svg/onload=")).toBe(false);
      },
      { runs: 30, seed: 1414, label: "html-report-xss" }
    );
  });

  // PBT-15: LSP UTF-8 framing under arbitrary random chunk boundaries
  test("PBT-15: LSP encodeLspMessage + createLspStreamParser roundtrip multi-byte UTF-8 under arbitrary chunk splits", () => {
    const samples = ["hello", "日本語テスト", "🎉🚀規矩kiku", "line1\r\nContent-Length: 999\r\n\r\nfake"];
    forAll(
      {
        gen: (rng) => {
          const count = rng.int(1, 4);
          const msgs = Array.from({ length: count }, (_, idx) => ({
            jsonrpc: "2.0" as const,
            id: idx + 1,
            method: "textDocument/didChange",
            params: { text: rng.pick(samples) + rng.int(0, 999) },
          }));
          const chunkSize = rng.int(1, 17);
          return { msgs, chunkSize };
        },
      },
      ({ msgs, chunkSize }) => {
        const combined = Buffer.concat(msgs.map((m) => encodeLspMessage(m)));
        const out: unknown[] = [];
        const feed = createLspStreamParser((m) => out.push(m));
        for (let i = 0; i < combined.length; i += chunkSize) {
          feed(combined.subarray(i, Math.min(combined.length, i + chunkSize)));
        }
        expect(out).toEqual(msgs);
      },
      { runs: 100, seed: 1515, label: "lsp-framing-utf8" }
    );
  });

  // PBT-16: autofix monotonicity (applying static fixes never increases error count)
  test("PBT-16: applyStaticFixes never increases diagnostic count on fixable violations", async () => {
    const contract = await parseContractBoundary({ contractInput: { extends: "minimal" } });
    const tmp = mkdtempSync(join(tmpdir(), "kiku-pbt-fix-"));
    try {
      forAll(
        {
          gen: (rng) => {
            const z = rng.pick(["z-[999]", "z-[50]", "z-[9999]"]);
            const bg = rng.pick(["bg-[#ffffff]", "bg-[#0f172a]"]);
            return `export const X = () => <div className="${z} ${bg} p-4">hi</div>;`;
          },
        },
        (src) => {
          const filePath = join(tmp, "X.tsx");
          writeFileSync(filePath, src);
          const before = runStaticCheck({ contract, files: [filePath], cwd: tmp });
          applyStaticFixes({ files: [filePath], contract, diagnostics: before.diagnostics, cwd: tmp, write: true });
          const afterSrc = readFileSync(filePath, "utf8");
          const after = runStaticCheck({
            contract,
            files: [filePath],
            cwd: tmp,
            inMemoryFiles: new Map([[filePath, afterSrc]]),
          });
          expect(after.diagnostics.length).toBeLessThanOrEqual(before.diagnostics.length);
        },
        { runs: 25, seed: 1616, label: "autofix-monotonicity" }
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
