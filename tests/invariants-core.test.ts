// Fast property tests for implicit invariants of the pure core modules.
// Exhaustive checks (2^24 colors, class-order triples, palettes, round trips) live in
// scripts/audit/invariants-core.ts. `test.failing` marks a counterexample on the current code:
// the test passes while the bug exists and flips to a failure when the bug is fixed.
// Verdicts and evidence for every test are listed in docs/invariants/core.md.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { generateStandaloneBundle } from "../src/bundle.ts";
import { alphaComposite, contrastRatio, oklchDistance, oklchToRgba, parseCssColor, relativeLuminance, rgbaToOklch } from "../src/color.ts";
import { emitContractCss, minifyCss, transformSource } from "../src/compiler.ts";
import { parseContractBoundary, parseTailwindThemeCss } from "../src/contract.ts";
import { diffContracts } from "../src/contract-diff.ts";
import { auditContractMatrix, runDoctor } from "../src/doctor.ts";
import { parseDtcgTokens } from "../src/dtcg.ts";
import { parseFigmaVariablesJson } from "../src/exporters.ts";
import { formatSourceClasses, sortKikuClasses } from "../src/format-classes.ts";
import { importDesignTokens } from "../src/importer.ts";
import { solveOklchForContrast } from "../src/palette.ts";
import { generateContractJsonSchema } from "../src/schema.ts";
import { generateContractDts } from "../src/typegen.ts";
import { createKiku, kiku } from "../src/ui.ts";
import { __kikuLookup } from "../src/ui.ts";
import type { CompiledContract, ContractInput, RgbaColor, RoleRecipe } from "../src/types.ts";

// ---------------------------------------------------------------------------
// Seeded generator harness (copied from tests/property-based.test.ts, not imported).
// ---------------------------------------------------------------------------
class Rng {
  private state: number;
  constructor(seed: number) { this.state = seed >>> 0 || 1; }
  next(): number { let x = this.state; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; this.state = x >>> 0; return this.state / 0x100000000; }
  int(min: number, max: number): number { return min + Math.floor(this.next() * (max - min + 1)); }
  float(min: number, max: number): number { return min + this.next() * (max - min); }
  pick<T>(items: readonly T[]): T { return items[this.int(0, items.length - 1)]!; }
  bool(): boolean { return this.next() < 0.5; }
  shuffle<T>(items: readonly T[]): T[] {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) { const j = this.int(0, i); [out[i], out[j]] = [out[j]!, out[i]!]; }
    return out;
  }
}
function forAll<T>(gen: (rng: Rng) => T, predicate: (val: T) => boolean | void, opts: { runs?: number; seed?: number } = {}): void {
  const rng = new Rng(opts.seed ?? 0x51a7c3d1);
  for (let i = 0; i < (opts.runs ?? 200); i++) {
    const sample = gen(rng);
    let res: boolean | void;
    try { res = predicate(sample); } catch (err) { throw new Error(`run ${i + 1}: ${JSON.stringify(sample)}: ${String(err)}`); }
    if (res === false) throw new Error(`run ${i + 1}: property false for ${JSON.stringify(sample)}`);
  }
}
async function forAllAsync<T>(gen: (rng: Rng) => T, predicate: (val: T) => Promise<boolean | void>, opts: { runs?: number; seed?: number } = {}): Promise<void> {
  const rng = new Rng(opts.seed ?? 0x9e3779b9);
  for (let i = 0; i < (opts.runs ?? 40); i++) {
    const sample = gen(rng);
    if ((await predicate(sample)) === false) throw new Error(`run ${i + 1}: property false for ${JSON.stringify(sample)}`);
  }
}
const byte = (r: Rng) => r.int(0, 255);
const color = (r: Rng): RgbaColor => ({ r: byte(r), g: byte(r), b: byte(r), a: 1 });

// Fixtures: built at module scope so a setup failure fails the file instead of satisfying a test.failing.
const k3Role = { k3pad: { base: ["p-4"], ownedProperties: [] } };
const k3a = await parseContractBoundary({ contractInput: { roles: k3Role } });
const k3b = await parseContractBoundary({ contractInput: { roles: k3Role }, designMdContent: "---\nspacing:\n  4: 20px\n---\n" });
const k3RadiusRole = { k3r: { base: ["rounded-md"], ownedProperties: [] } };
const k3RadiusA = await parseContractBoundary({ contractInput: { roles: k3RadiusRole } });
const k3RadiusB = await parseContractBoundary({ contractInput: { roles: k3RadiusRole }, designMdContent: "---\nrounded:\n  md: 10px\n---\n" });
const k3TypeRole = { k3t: { base: ["text-sm"], ownedProperties: [] } };
const k3TypeA = await parseContractBoundary({ contractInput: { roles: k3TypeRole } });
const k3TypeB = await parseContractBoundary({ contractInput: { roles: k3TypeRole }, designMdContent: "---\ntypography:\n  sm:\n    fontSize: 15px\n---\n" });
const themeOrderA: ContractInput = { surfaces: { canvas: { light: "#fff", sepia: "#eee", hc: "#000" } } };
const themeOrderB: ContractInput = { surfaces: { canvas: { light: "#fff", hc: "#000", sepia: "#eee" } } };
const k3ThemesA = await parseContractBoundary({ contractInput: themeOrderA });
const k3ThemesB = await parseContractBoundary({ contractInput: themeOrderB });
const roleOrderA: ContractInput = { roles: { a: { base: ["p-2"], ownedProperties: [] }, b: { base: ["p-4"], ownedProperties: [] } } };
const roleOrderB: ContractInput = { roles: { b: { base: ["p-4"], ownedProperties: [] }, a: { base: ["p-2"], ownedProperties: [] } } };
const k3RolesA = await parseContractBoundary({ contractInput: roleOrderA });
const k3RolesB = await parseContractBoundary({ contractInput: roleOrderB });
const k3ContrastRole = { k3c: { base: ["bg-surface-canvas", "text-ink-primary"], ownedProperties: [] } };
const k3ContrastA = await parseContractBoundary({ contractInput: { roles: k3ContrastRole, surfaces: { canvas: "#ffffff" }, inks: { primary: "#767676" } } });
const k3ContrastB = await parseContractBoundary({ contractInput: { roles: k3ContrastRole, surfaces: { canvas: "#ffffff" }, inks: { primary: "#767676" }, contrast: { normalTextMin: 7 } } });
/** Writes `.kiku/kiku.d.ts` for contract A, rewrites kiku.contract.json to B, and asks runDoctor whether the .d.ts is fresh. */
async function doctorAfterEdit(a: ContractInput, b: ContractInput): Promise<{ upToDate: boolean; written: string; regenerated: string }> {
  const dir = mkdtempSync(join(tmpdir(), "kiku-inv-core-"));
  try {
    const contractPath = join(dir, "kiku.contract.json");
    writeFileSync(contractPath, JSON.stringify(a));
    mkdirSync(join(dir, ".kiku"));
    const written = generateContractDts(await parseContractBoundary({ contractPath }));
    writeFileSync(join(dir, ".kiku", "kiku.d.ts"), written);
    writeFileSync(contractPath, JSON.stringify(b));
    const report = await runDoctor({ cwd: dir });
    return { upToDate: report.typegen.upToDate, written, regenerated: generateContractDts(await parseContractBoundary({ contractPath })) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const doctorRoleOrder = await doctorAfterEdit(roleOrderA, roleOrderB);
const doctorThemeOrder = await doctorAfterEdit(themeOrderA, themeOrderB);
const doctorInkAdded = await doctorAfterEdit(themeOrderA, { ...themeOrderA, inks: { primary: "#111" } });
const proto = await parseContractBoundary({ contractInput: { roles: { x8: { base: ["p-constructor", "constructor:p-2", "text-constructor"], ownedProperties: [] } } } });
const protoMotion = await parseContractBoundary({ contractInput: { roles: { x8m: { base: ["motion-constructor"], ownedProperties: [] } } } });
const x2 = await parseContractBoundary({ contractInput: { roles: { x2alias: { base: ["p-2"], ownedProperties: [] } } } });
const x4 = await parseContractBoundary({ contractInput: { roles: { x4mut: { base: ["p-4"], ownedProperties: [] } } } });
const foldRoles = { button: { base: [], defaultVariants: { variant: "primary" }, ownedProperties: [] } as RoleRecipe };
const foldContract = await parseContractBoundary({ contractInput: { roles: foldRoles } });
const cls = await parseContractBoundary({ contractInput: { themeSwitchStrategy: "class", surfaces: { canvas: { light: "#fff", dark: "#000" } } } });
const med = await parseContractBoundary({ contractInput: { themeSwitchStrategy: "media", surfaces: { canvas: { light: "#fff", dark: "#000" } } } });
const x12 = await parseContractBoundary({ contractInput: { roles: { x12key: { base: ["p-2"], ownedProperties: [] } } } });
const extendsInput = { extends: [{ roles: { btn: { base: [], defaultVariants: { size: "md" }, ownedProperties: [] } } }], roles: {} };
const extendsContract = await parseContractBoundary({ contractInput: extendsInput as ContractInput });
const imported = await importDesignTokens({ content: ":root { --color-bg: #ffffff; --color-text: #000000; }" });

// ---------------------------------------------------------------------------
// color.ts
// ---------------------------------------------------------------------------
describe("color.ts invariants", () => {
  // C13: alphaComposite returns channels in [0,255], alpha in [0,1]; a=1 gives fg, a=0 over opaque bg gives bg (color.ts:38-45).
  const compositeLaws = (fn: typeof alphaComposite) => (s: { fg: RgbaColor; bg: RgbaColor }) => {
    const o = fn(s.fg, s.bg);
    const inRange = [o.r, o.g, o.b].every((v) => Number.isInteger(v) && v >= 0 && v <= 255) && o.a >= 0 && o.a <= 1;
    const fgOpaque = fn({ ...s.fg, a: 1 }, s.bg), fgClear = fn({ ...s.fg, a: 0 }, { ...s.bg, a: 1 });
    const clampB = (v: number) => Math.min(255, Math.max(0, Math.round(v)));
    return inRange && fgOpaque.r === clampB(s.fg.r) && fgClear.r === clampB(s.bg.r) && fgClear.g === clampB(s.bg.g);
  };
  const compositeGen = (r: Rng) => ({
    fg: { r: r.float(-50, 320), g: r.float(-50, 320), b: r.float(-50, 320), a: r.float(-0.5, 1.5) },
    bg: { r: r.float(-50, 320), g: r.float(-50, 320), b: r.float(-50, 320), a: r.float(-0.5, 1.5) },
  });
  test("C13 alphaComposite range and identity laws", () => forAll(compositeGen, compositeLaws(alphaComposite), { runs: 2000 }));
  test("C13 checker rejects a composite without input clamping", () => {
    const unclamped: typeof alphaComposite = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g, b: fg.b, a: fg.a });
    expect(() => forAll(compositeGen, compositeLaws(unclamped), { runs: 200 })).toThrow();
  });

  // C10: parseCssColor never returns non-finite numbers even for absurdly large chroma inputs.
  test("C10 parseCssColor returns finite numbers for oklch(0.5 8e102 30)", () => {
    const c = parseCssColor(`oklch(0.5 8${"0".repeat(102)} 30)`);
    expect([c.rgba.r, c.rgba.g, c.rgba.b, c.relativeLuminance].every(Number.isFinite)).toBe(true);
  });
  // C11: NormalizedColor.oklch[2] lies in [0,360) after rounding.
  test("C11 parseCssColor hue of oklch(0.5 0.1 359.999) stays below 360", () => {
    expect(parseCssColor("oklch(0.5 0.1 359.999)").oklch[2]).toBeLessThan(360);
  });
  // C8: rgbaToOklch hue lies in [0,360) after rounding.
  test("C8 rgbaToOklch hue of rgb(48,1,21) stays below 360", () => {
    expect(rgbaToOklch({ r: 48, g: 1, b: 21, a: 1 })[2]).toBeLessThan(360);
  });
  // C12: NormalizedColor.oklch describes the gamut-clamped NormalizedColor.rgba.
  const outOfGamut = parseCssColor("oklch(0.7 0.4 150)");
  test("C12 oklch field of oklch(0.7 0.4 150) matches its rgba", () => {
    expect(oklchDistance(outOfGamut.oklch, rgbaToOklch(outOfGamut.rgba))).toBeLessThan(0.01);
  });
  // C14: a caller mutating a parsed color never changes a later parse. parseCssColor builds a fresh object on every
  // call (color.ts:128-262 has no shared state), so this guards against a memoizing cache that hands out its entries.
  const aliasKey = "rgb( 7, 8, 9 )";
  test("C14 mutating a parsed color does not change the next parse of the same string", () => {
    const first = parseCssColor(aliasKey);
    (first.rgba as { r: number }).r = 200;
    expect(parseCssColor(aliasKey).rgba.r).toBe(7);
  });
  // C4b: contrastRatio reports a ratio >= T only when the real ratio is >= T. contrastRatio floors with no nudge
  // (color.ts:36); the all-pairs search in the audit script proves this for T = 3, 4.5, 7 and 21. The pairs below are the
  // nearest misses, which an earlier `+ 1e-12` before flooring reported as meeting T; they are checked here with exact
  // rational arithmetic, so float error cannot explain the result.
  const SCALE = 10n ** 40n;
  /** floor(WCAG linear(c) * SCALE), exact: x^2.4 is the integer 5th root of x^12 scaled by SCALE^5. */
  const linExact = (c: number): bigint => {
    if (c <= 10) return (BigInt(c) * 100n * SCALE) / (255n * 1292n); // c/255 <= 0.04045: c/255/12.92
    const p = BigInt(1000 * c + 14025), q = 269025n; // (c/255 + 0.055) / 1.055 = p / q
    const n = (p ** 12n * SCALE ** 5n) / q ** 12n;
    let x = 1n << BigInt(Math.ceil(n.toString(2).length / 5) + 1);
    for (;;) { const y = (4n * x + n / x ** 4n) / 5n; if (y >= x) return x; x = y; }
  };
  /** Luminance * 10000 * SCALE, exact up to a few units. */
  const lumExactWith = (kr: bigint) => (hex: string) => { const { r, g, b } = parseCssColor(hex).rgba; return kr * linExact(r) + 7152n * linExact(g) + 722n * linExact(b); };
  /** Sign of real ratio minus T for T = tn / 10, as -1, 0 or 1. */
  const exactRatioVsWith = (lum: (hex: string) => bigint) => (lighter: string, darker: string, tn: bigint) => {
    const diff = 10n * (lum(lighter) + 500n * SCALE) - tn * (lum(darker) + 500n * SCALE);
    return diff > 0n ? 1 : diff < 0n ? -1 : 0;
  };
  const exactRatioVs = exactRatioVsWith(lumExactWith(2126n));
  const oracleAgrees = (vs: typeof exactRatioVs) => (s: { a: RgbaColor; b: RgbaColor; tn: bigint }) => {
    const hex = (c: RgbaColor) => `#${[c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
    const [hi, lo] = relativeLuminance(s.a) >= relativeLuminance(s.b) ? [s.a, s.b] : [s.b, s.a];
    const R = (relativeLuminance(hi) + 0.05) / (relativeLuminance(lo) + 0.05), T = Number(s.tn) / 10;
    return Math.abs(R - T) <= 1e-9 || vs(hex(hi), hex(lo), s.tn) === Math.sign(R - T);
  };
  // Pairs near a threshold, so the sign comparison is not decided by the ratio being far from T.
  const nearGen = (r: Rng) => { const tn = r.pick([30n, 45n, 70n]); const b = color(r); const a = solveOklchForContrast(r.float(0, 360), r.float(0, 0.2), b, Number(tn) / 10, r.bool() ? "darker" : "lighter").rgba; return { a, b, tn }; };
  test("C4b exact oracle agrees with the float ratio wherever they are more than 1e-9 apart", () => forAll(nearGen, oracleAgrees(exactRatioVs), { runs: 300 }));
  test("C4b checker rejects an oracle with a wrong red coefficient", () =>
    expect(() => forAll(nearGen, oracleAgrees(exactRatioVsWith(lumExactWith(2200n))), { runs: 300 })).toThrow());
  const C4B_NEAREST_MISSES = [["#89bb09", "#8212db", 30n], ["#898cb8", "#3e2217", 45n], ["#63d2ad", "#013740", 70n]] as const;
  for (const [lighter, darker, tn] of C4B_NEAREST_MISSES) {
    test(`C4b contrastRatio(${lighter}, ${darker}) reports ${Number(tn) / 10} only if the real ratio is at least ${Number(tn) / 10}`, () => {
      const reported = contrastRatio(parseCssColor(lighter).rgba, parseCssColor(darker).rgba);
      expect(reported < Number(tn) / 10 || exactRatioVs(lighter, darker, tn) >= 0).toBe(true);
    });
  }
  // C4d: the 6 former float64 grid-boundary pairs plus the closest-ever sub-grid miss (#48d275 on #691a88, 6.4e-18 below 5.11).
  const C4D_GRID_BOUNDARY_PAIRS = [
    ["#f19dd8", "#699bb9", 151n, 1.50],
    ["#bee071", "#a45ce3", 270n, 2.69],
    ["#818513", "#293b0d", 307n, 3.06],
    ["#dc26b5", "#29047e", 353n, 3.52],
    ["#5ff9af", "#af169b", 459n, 4.58],
    ["#7afbe0", "#8f0511", 760n, 7.60],
    ["#48d275", "#691a88", 511n, 5.10],
  ] as const;
  const exactRatioVsGrid = (lighter: string, darker: string, k: bigint) => {
    const lum = lumExactWith(2126n);
    const diff = 100n * (lum(lighter) + 500n * SCALE) - k * (lum(darker) + 500n * SCALE);
    return diff > 0n ? 1 : diff < 0n ? -1 : 0;
  };
  for (const [lighter, darker, k, expected] of C4D_GRID_BOUNDARY_PAIRS) {
    test(`C4d contrastRatio(${lighter}, ${darker}) matches exact grid threshold ${Number(k) / 100}`, () => {
      const a = parseCssColor(lighter).rgba;
      const b = parseCssColor(darker).rgba;
      const reported = contrastRatio(a, b);
      expect(reported).toBe(expected);
      expect(contrastRatio(b, a)).toBe(expected);
      expect(reported >= Number(k) / 100).toBe(exactRatioVsGrid(lighter, darker, k) >= 0);
    });
  }
  // C5/C6 deductive (color.ts:29-35): for opaque fg no composite runs, max/min selection makes the ratio symmetric,
  // and (Y+0.05)/(Y'+0.05) with Y,Y' in [0,1] lies in [1,21]; flooring keeps 1 and 21 exact.
  test("C5 contrastRatio symmetric and within [1,21] on opaque pairs", () =>
    forAll((r) => ({ a: color(r), b: color(r) }), ({ a, b }) => {
      const x = contrastRatio(a, b);
      return x === contrastRatio(b, a) && x >= 1 && x <= 21;
    }, { runs: 3000 }));
});

// ---------------------------------------------------------------------------
// palette.ts
// ---------------------------------------------------------------------------
describe("palette.ts invariants", () => {
  // P1: the reported ratio is the true (floored) contrast of the returned hex, and it meets the target
  // unless the solver fell back to black/white (palette.ts:60-90: bestRatio is only assigned a ratio >= target).
  type SolverCase = { hue: number; chroma: number; bg: RgbaColor; target: number; dir: "darker" | "lighter" };
  const solverGen = (r: Rng): SolverCase => ({ hue: r.float(0, 360), chroma: r.float(0, 0.4), bg: color(r), target: r.float(1, 21), dir: r.bool() ? "darker" : "lighter" });
  const solverPost = (solve: typeof solveOklchForContrast) => (s: SolverCase) => {
    const out = solve(s.hue, s.chroma, s.bg, s.target, s.dir);
    const real = contrastRatio(parseCssColor(out.hex).rgba, s.bg);
    const fallback = out.hex === (s.dir === "darker" ? "#000000" : "#ffffff");
    return real === out.ratio && (out.ratio >= s.target || fallback);
  };
  test("P1 solveOklchForContrast reports the true ratio and meets the target or falls back", () =>
    forAll(solverGen, solverPost(solveOklchForContrast), { runs: 1500 }));
  test("P1 checker rejects a solver that over-reports its ratio by 0.01", () => {
    const lying: typeof solveOklchForContrast = (...a) => { const o = solveOklchForContrast(...a); return { ...o, ratio: o.ratio + 0.01 }; };
    expect(() => forAll(solverGen, solverPost(lying), { runs: 50 })).toThrow();
  });
});

// ---------------------------------------------------------------------------
// contract.ts
// ---------------------------------------------------------------------------
type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
function shuffleKeys(v: Json, r: Rng): Json {
  if (Array.isArray(v)) return v.map((x) => shuffleKeys(x, r));
  if (v === null || typeof v !== "object") return v;
  return Object.fromEntries(r.shuffle(Object.entries(v)).map(([k, x]) => [k, shuffleKeys(x, r)]));
}
describe("contract.ts invariants", () => {
  // K4: after parseContractBoundary every color token has an entry for every theme (contract.ts:849-861).
  const themeFilled = (c: CompiledContract) =>
    [c.visual.surfaces, c.visual.inks, c.visual.borders].every((t) => Object.values(t).every((m) => c.visual.themes.every((th) => m[th] !== undefined)));
  const contractGen = (r: Rng): ContractInput => {
    const themes = r.shuffle(["light", "dark", "hc", "sepia"]).slice(0, r.int(1, 4));
    const tok = () => Object.fromEntries(r.shuffle(themes).slice(0, r.int(1, themes.length)).map((t) => [t, `#${r.int(0, 0xffffff).toString(16).padStart(6, "0")}`]));
    return { surfaces: { canvas: tok(), card: tok() }, inks: { primary: tok() }, borders: { default: tok() } };
  };
  test("K4 every token is filled for every theme", () => forAllAsync(contractGen, async (i) => themeFilled(await parseContractBoundary({ contractInput: i })), { runs: 60 }));
  test("K4 checker rejects a contract with one theme entry removed", async () => {
    const c = await parseContractBoundary({ contractInput: { surfaces: { canvas: { light: "#fff", dark: "#000" } } } });
    const broken = { ...c, visual: { ...c.visual, surfaces: { canvas: { light: c.visual.surfaces["canvas"]!["light"]! } } } } as CompiledContract;
    expect(themeFilled(broken)).toBe(false);
  });

  // K3: equal contractHash implies equal emitted CSS and equal generated .d.ts (ignoring the hash comment line). The hash
  // is sha256 of JSON.stringify({ themes, defaultTheme if "dark", themeSwitchStrategy, surfaces, inks, borders, layers,
  // motion, aesthetics, interactions, roles }) (contract.ts:990-1003), in the order the contract lists them, which is the
  // order emitContractCss and generateContractDts write (typegen.ts:13-30). It omits visual.space, visual.radius,
  // visual.typeScale and visual.contrast: the first three pairs are minimal counterexamples (identical hash, different
  // output). The two order pairs guard against a key-sorted hash coming back (it gave them one hash).
  const dtsBody = (c: CompiledContract) => generateContractDts(c).replace(/contractHash: \w+/, "");
  const sameHashSameOutput = (a: CompiledContract, b: CompiledContract) =>
    a.contractHash !== b.contractHash || (emitContractCss(a).css === emitContractCss(b).css && dtsBody(a) === dtsBody(b));
  test("K3 equal hash implies equal output: DESIGN.md spacing 4 = 20px", () => expect(sameHashSameOutput(k3a, k3b)).toBe(true));
  test("K3 equal hash implies equal output: DESIGN.md rounded md = 10px", () => expect(sameHashSameOutput(k3RadiusA, k3RadiusB)).toBe(true));
  test("K3 equal hash implies equal output: DESIGN.md typography sm = 15px", () => expect(sameHashSameOutput(k3TypeA, k3TypeB)).toBe(true));
  test("K3 equal hash implies equal output: two roles listed in the other order", () => expect(sameHashSameOutput(k3RolesA, k3RolesB)).toBe(true));
  test("K3 equal hash implies equal output: themes listed in the other order", () => expect(sameHashSameOutput(k3ThemesA, k3ThemesB)).toBe(true));
  // K3e: a bundle manifest identifies its CSS: equal manifest contractHash implies equal kiku.css integrity (bundle.ts:147-160).
  test("K3e equal bundle manifest contractHash implies equal kiku.css", () => {
    const m = (c: CompiledContract) => JSON.parse(generateStandaloneBundle({ contract: c }).manifestJson) as { contractHash: string; files: Record<string, { integrity: string }> };
    const [a, b] = [m(k3a), m(k3b)];
    expect(a.contractHash !== b.contractHash || a.files["kiku.css"]!.integrity === b.files["kiku.css"]!.integrity).toBe(true);
  });
  // K3d: runDoctor calls .kiku/kiku.d.ts up to date exactly when `kiku typegen` would write the same file. It checks only
  // that the file contains `contractHash: <hash>` (doctor.ts:259-261), so a K3 hole that reached the .d.ts would make it
  // call a stale file fresh. The remaining K3 holes (space, radius, typeScale) do not reach the .d.ts; the two reorderings
  // guard against a key-sorted hash, which made doctor call both files fresh. The control is an added ink.
  const doctorTruthful = (d: { upToDate: boolean; written: string; regenerated: string }) => d.upToDate === (d.regenerated === d.written);
  test("K3d doctor is truthful about .d.ts freshness after two roles are reordered", () => expect(doctorTruthful(doctorRoleOrder)).toBe(true));
  test("K3d doctor is truthful about .d.ts freshness after the themes are reordered", () => expect(doctorTruthful(doctorThemeOrder)).toBe(true));
  test("K3d control: doctor is truthful about .d.ts freshness after an ink is added", () => {
    expect(doctorTruthful(doctorInkAdded)).toBe(true);
    expect(doctorInkAdded.upToDate).toBe(false);
  });
  // K3c: equal contractHash implies an equal audit verdict. The contrast thresholds are outside the hash (see K3), and
  // auditContractMatrix reads them, so `kiku doctor` reports one `contract.hash` with two verdicts. Minimal pair: ink
  // #767676 on #ffffff (4.54:1) with normalTextMin 4.5 versus 7. The thresholds change no CSS and no .d.ts (first test),
  // so this hole is not a K3 counterexample.
  test("K3c contrast thresholds change neither the CSS nor the .d.ts", () => {
    expect(emitContractCss(k3ContrastB).css).toBe(emitContractCss(k3ContrastA).css);
    expect(dtsBody(k3ContrastB)).toBe(dtsBody(k3ContrastA));
  });
  test("K3c equal hash implies an equal audit verdict", () => {
    const failing = (c: CompiledContract) => auditContractMatrix(c).failingRoles.length;
    expect(k3ContrastA.contractHash !== k3ContrastB.contractHash || failing(k3ContrastA) === failing(k3ContrastB)).toBe(true);
  });
  // K3b: emitContractCss reflects the contract it is given, even after a contract with the same hash was emitted.
  // emitContractCss keeps no state between calls (compiler.ts:1504 onward), so the K3 hole cannot serve stale CSS here.
  test("K3b emitContractCss reflects the new spacing after the old contract was emitted", () => {
    emitContractCss(k3a);
    expect(emitContractCss(k3b).css).toContain("padding: 20px;");
  });
  // K5: a key reordering of the contract input that changes the emitted CSS or the .d.ts changes contractHash. The emitter
  // and the type generator write tokens and themes in contract order, so the hash keeps that order (contract.ts:990-1003).
  // Generator: K4's, with every key level of the input shuffled. The checker must reject a key-sorted hash, the change
  // that was reverted.
  const k5Gen = (r: Rng) => ({ input: contractGen(r), seed: r.int(1, 1e9) });
  const k5Body = (c: CompiledContract) => `${emitContractCss(c).css}\n${dtsBody(c)}`;
  const k5Holds = (hashOf: (c: CompiledContract) => string) => async (s: { input: ContractInput; seed: number }) => {
    const shuffled = shuffleKeys(s.input as Json, new Rng(s.seed)) as ContractInput;
    const [a, b] = await Promise.all([parseContractBoundary({ contractInput: s.input }), parseContractBoundary({ contractInput: shuffled })]);
    return k5Body(a) === k5Body(b) || hashOf(a) !== hashOf(b);
  };
  test("K5 a key reordering that changes the output changes contractHash", () => forAllAsync(k5Gen, k5Holds((c) => c.contractHash), { runs: 60 }));
  test("K5 checker rejects a hash over key-sorted JSON of the compiled contract", async () => {
    const sorted = (v: unknown): unknown =>
      Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])])) : v;
    await expect(forAllAsync(k5Gen, k5Holds((c) => JSON.stringify(sorted([[...c.visual.themes].sort(), c.visual.surfaces, c.visual.inks, c.visual.borders]))), { runs: 60 })).rejects.toThrow();
  });
  // K5b: without a "light" entry the missing light value is filled deterministically regardless of key order.
  test("K5b reordering the keys of a token without a light entry keeps the light color", async () => {
    const a = await parseContractBoundary({ contractInput: { surfaces: { canvas: { dark: "#000", hc: "#fff" } } } });
    const b = await parseContractBoundary({ contractInput: { surfaces: { canvas: { hc: "#fff", dark: "#000" } } } });
    expect(b.visual.surfaces["canvas"]!["light"]!.raw).toBe(a.visual.surfaces["canvas"]!["light"]!.raw);
  });
});

// ---------------------------------------------------------------------------
// compiler.ts
// ---------------------------------------------------------------------------
type Triple = string;
/** Splits a selector list on top-level commas (outside (), [] and quotes). */
function splitSelectorList(sel: string): string[] {
  const parts: string[] = [];
  let depth = 0, quote = "", start = 0;
  for (let i = 0; i < sel.length; i++) {
    const c = sel[i]!;
    if (quote) { if (c === quote) quote = ""; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) { parts.push(sel.slice(start, i).trim()); start = i + 1; }
  }
  parts.push(sel.slice(start).trim());
  return parts;
}
/** Flattens emitted CSS into "context | selector | property:value" triples (whitespace-normalized). */
function cssTriples(css: string): Set<Triple> {
  const out = new Set<Triple>();
  const stack: string[] = [];
  let buf = "";
  for (const ch of css.replace(/\/\*[\s\S]*?\*\//g, "")) {
    if (ch === "{") { stack.push(buf.trim().replace(/\s+/g, " ")); buf = ""; }
    else if (ch === "}") {
      const sel = stack.pop() ?? "";
      for (const one of splitSelectorList(sel)) for (const d of buf.split(";")) if (d.includes(":")) out.add(`${stack.join(" > ")} | ${one} | ${d.replace(/\s+/g, " ").trim()}`);
      buf = "";
    } else if (ch === ";" && stack.length === 0) buf = "";
    else buf += ch;
  }
  return out;
}
const UTILS = ["k-button", "k-dialog-panel", "k-tab", "k-switch", "k-toast-item", "k-combobox-input", "k-select-option", "k-cardx", "p-2", "px-4", "hover:bg-surface-card", "md:flex", "text-sm", "rounded-md", "dark:text-ink-primary"];
const ELEMENTS = ["kiku-dialog", "kiku-tabs", "kiku-accordion", "kiku-cardx", "div"];
const subsetRoles: Record<string, RoleRecipe> = {
  cardx: { base: ["p-2", "bg-surface-card", "hover:opacity-90"], variants: { tone: { a: ["text-ink-primary"], b: ["k-tab"] } }, ownedProperties: [] },
  button: { base: ["px-4"], ownedProperties: [] },
};
const subsetContract = await parseContractBoundary({ contractInput: { roles: subsetRoles, surfaces: { card: { light: "#eee", dark: "#111" } }, inks: { primary: "#111" } } });

describe("compiler.ts invariants", () => {
  // X6b: the tree-shaken stylesheet is a subset of the full one at (context, selector, declaration) granularity.
  type ShakeCase = { u: string[]; e: string[]; backend: "tailwind-v4" | "kiku-native" };
  const shakeGen = (r: Rng): ShakeCase => ({ u: r.shuffle(UTILS).slice(0, r.int(0, 6)), e: r.shuffle(ELEMENTS).slice(0, r.int(0, 2)), backend: r.bool() ? "kiku-native" : "tailwind-v4" });
  const subsetHolds = (shake: (s: ShakeCase) => string) => (s: ShakeCase) => {
    const full = cssTriples(emitContractCss(subsetContract, { backend: s.backend, usedUtilities: s.u, usedElements: s.e }).css);
    for (const t of cssTriples(shake(s))) if (!full.has(t)) throw new Error(`not in full CSS: ${t}`);
    return true;
  };
  const realShake = (s: ShakeCase) => emitContractCss(subsetContract, { backend: s.backend, usedUtilities: s.u, usedElements: s.e, treeShake: true }).css;
  test("X6b tree-shaken CSS is a (context, single selector, declaration) subset of full CSS", () => forAll(shakeGen, subsetHolds(realShake), { runs: 150 }));
  test("X6b checker rejects a shaker that adds one declaration", () =>
    expect(() => forAll(shakeGen, subsetHolds((s) => `${realShake(s)}\n.k-x {\n  color: red;\n}\n`), { runs: 5 })).toThrow());
  // X6a: every tree-shaken rule text appears verbatim in the full CSS.
  test("X6a every tree-shaken rule text appears verbatim in the full CSS", () => {
    const full = emitContractCss(subsetContract, { scope: ".x6a" }).css;
    const shaken = emitContractCss(subsetContract, { scope: ".x6a", treeShake: true, usedUtilities: ["k-dialog-panel"] }).css;
    expect(full).toContain("kiku-dialog {\n  display: inline-block;\n}");
    expect(shaken).toContain("kiku-dialog {\n  display: inline-block;\n}");
  });

  // X5 (deductive): emitContractCss (compiler.ts:1504 onward) and its helpers read no clock, randomness, environment
  // or module-level mutable state, only (contract, options) and constant tables; compiler.ts has no Date, Math.random,
  // process.env or cache map. So it is deterministic. This is a smoke check, not a property test.
  test("X5 smoke: emitContractCss deterministic across calls with other contracts in between", () => {
    const opts = { backend: "kiku-native" as const, usedUtilities: UTILS, minify: true };
    const a = emitContractCss(subsetContract, opts).css;
    emitContractCss(k3b, opts);
    emitContractCss(foldContract);
    expect(emitContractCss(subsetContract, opts).css).toBe(a);
  });

  // X7: minifyCss is idempotent and keeps the set of declarations, on emitted CSS.
  type MinCase = { u: string[]; backend: "tailwind-v4" | "kiku-native"; scope: string };
  const minGen = (r: Rng): MinCase => ({ u: r.shuffle(UTILS).slice(0, r.int(0, 8)), backend: r.bool() ? "kiku-native" : "tailwind-v4", scope: r.pick(["", ".app", "#root"]) });
  const minLaws = (min: (css: string) => string) => (s: MinCase) => {
    const raw = emitContractCss(subsetContract, { backend: s.backend, usedUtilities: s.u, scope: s.scope }).css;
    const once = min(raw);
    if (min(once) !== once) throw new Error("not idempotent");
    // Only whitespace a minifier may remove: runs collapse to one space, and spaces next to { } ; , > ~ or after ":" go.
    const legal = (t: string) => t.replace(/\s+/g, " ").replace(/\s*([{};,>~])\s*/g, "$1").replace(/:\s+/g, ":").trim();
    const norm = (set: Set<string>) => [...set].map(legal).sort().join("\n");
    return norm(cssTriples(raw)) === norm(cssTriples(once));
  };
  test("X7 minifyCss idempotent and declaration-preserving on emitted CSS", () => forAll(minGen, minLaws(minifyCss), { runs: 60 }));
  test("X7 checker rejects a minifier that drops the last declaration of each rule", () =>
    expect(() => forAll(minGen, minLaws((c) => minifyCss(c).replace(/;[^;{}]*}/g, "}")), { runs: 5 })).toThrow());
  test("X7 checker rejects a minifier that deletes every space (.dark .k-x -> .dark.k-x)", () =>
    expect(() => forAll(minGen, minLaws((c) => minifyCss(c).replace(/ /g, "")), { runs: 5 })).toThrow());
  test("X7 checker rejects a non-idempotent minifier", () => expect(() => forAll(minGen, minLaws((c) => minifyCss(c).replace(";", ";;")), { runs: 3 })).toThrow());
  // X7b: a literal placeholder-like token in the input survives minification via collision-free sentinel selection.
  test("X7b minifyCss keeps a literal __KIKU_STR_0__ token", () => expect(minifyCss('a{content:"x";b:__KIKU_STR_0__}')).toContain("__KIKU_STR_0__"));

  // X8: compiler lookup tables are consulted for own keys only.
  test("X8 emitted CSS never contains Object.prototype values", () => {
    const css = emitContractCss(proto).css;
    expect(css).not.toContain("[native code]");
    expect(css).not.toContain("undefinedpx");
  });
  test("X8 motion-constructor does not crash emitContractCss", () => expect(() => emitContractCss(protoMotion)).not.toThrow());

  // X2: mutating a returned EmitCssResult never changes a later result. emitContractCss builds a new result per call
  // (see X5); this guards against a result cache that hands out its entries.
  test("X2 mutating a returned EmitCssResult does not change the next result", () => {
    (emitContractCss(x2).layerOrder as string[]).push("injected");
    expect(emitContractCss(x2).layerOrder).not.toContain("injected");
  });
  // X4: a contract mutated after it was emitted emits its new values. resolveSpaceDecl reads contract.visual.space on
  // every call (compiler.ts:76-77); this guards against a declaration cache keyed by the contract object.
  test("X4 a contract mutated after compile emits its new spacing", () => {
    emitContractCss(x4);
    (x4.visual.space as Record<string, number>)["4"] = 99;
    expect(emitContractCss(x4).css).toContain("padding: 99px;");
  });

  // X9: the static fold of a literal kiku() call equals createKiku(contract) at runtime, for non-empty variant values.
  type FoldCase = { defaults: Record<string, string>; variants: Record<string, string>; extras: string[] };
  const foldGen = (r: Rng): FoldCase => {
    const axes = ["variant", "size", "tone"];
    const val = () => r.pick(["primary", "ghost", "sm", "md", "x1"]);
    return {
      defaults: Object.fromEntries(r.shuffle(axes).slice(0, r.int(0, 2)).map((a) => [a, val()])),
      variants: Object.fromEntries(r.shuffle(axes).slice(0, r.int(0, 3)).map((a) => [a, val()])),
      extras: r.shuffle(["p-2", "mt-1", "md:flex", "hover:opacity-90"]).slice(0, r.int(0, 2)),
    };
  };
  const foldEq = (runtime: (roles: Record<string, RoleRecipe>) => (...a: never[]) => string) => async (s: FoldCase) => {
    const roles = { btn: { base: [], defaultVariants: s.defaults, ownedProperties: [] } as RoleRecipe };
    const c = await parseContractBoundary({ contractInput: { roles } });
    const lit = Object.entries(s.variants).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(", ");
    const code = transformSource(`const x = kiku("btn", { ${lit} }${s.extras.map((e) => `, ${JSON.stringify(e)}`).join("")});`, "f.ts", c).code;
    const folded = JSON.parse(code.match(/^const x = (".*");$/)![1]!) as string;
    return folded === (runtime(roles) as (...a: unknown[]) => string)("btn", s.variants, ...s.extras);
  };
  test("X9 static fold equals createKiku output", () => forAllAsync(foldGen, foldEq((roles) => createKiku({ roles })), { runs: 80 }));
  test("X9 checker rejects a runtime that ignores defaultVariants", async () => {
    await expect(forAllAsync(foldGen, foldEq(() => __kikuLookup as never), { runs: 80 })).rejects.toThrow();
  });
  // An explicit empty variant suppresses the default class in both paths.
  test("X9b fold of kiku(\"button\", { variant: \"\" }) equals createKiku", () => {
    const code = transformSource(`const x = kiku("button", { variant: "" });`, "f.ts", foldContract).code;
    expect(JSON.parse(code.match(/^const x = (".*");$/)![1]!)).toBe(createKiku({ roles: foldRoles })("button", { variant: "" } as never));
  });
  // X10: the same call yields the same classes whether its variant argument is a literal or a variable.
  test("X10 kiku(\"button\", {}) and kiku(\"button\", v) with v = {} give the same classes", () => {
    const lit = transformSource(`const x = kiku("button", {});`, "f.ts", foldContract).code;
    const dyn = transformSource(`const v = {};\nconst x = kiku("button", v);`, "f.ts", foldContract).code;
    const literal = JSON.parse(lit.match(/^const x = (".*");$/)![1]!) as string;
    const body = dyn.replace(/^import[^\n]*\n/, "");
    const dynamic = new Function("__kikuLookup", `${body}\nreturn x;`)(__kikuLookup) as string;
    expect(dynamic).toBe(literal);
  });
});

describe("compiler.ts invariants (argument identity, fold oracles)", () => {
  // X12: emitContractCss(c, { usedUtilities: ["k-button k-input"] }) does not depend on an earlier call with
  // ["k-button", "k-input"]. No state is kept between calls (see X5); this guards against a cache key that joins the
  // list with " " and so collides on these two arguments.
  test("X12 usedUtilities [\"k-button k-input\"] is not served the CSS of [\"k-button\", \"k-input\"]", () => {
    const fresh = emitContractCss(x12, { treeShake: true, usedUtilities: ["k-button k-input"] }).css;
    emitContractCss(x12, { treeShake: true, usedUtilities: ["k-button", "k-input"] });
    expect(emitContractCss(x12, { treeShake: true, usedUtilities: ["k-button k-input"] }).css).toBe(fresh);
  });
  // The same object-inherited default is used by the compiler and explicit runtime helper.
  test("X9c fold equals createKiku for a role whose defaultVariants come from extends", () => {
    const code = transformSource(`const x = kiku("btn", {});`, "f.ts", extendsContract).code;
    expect(JSON.parse(code.match(/^const x = (".*");$/)![1]!)).toBe(createKiku(extendsInput as never)("btn", {}));
  });
  test("X10 dynamic role and variants honor inherited defaults and explicit overrides", () => {
    const code = transformSource(
      'const x = kiku(role, vars, "w-full");', "f.ts", extendsContract,
    ).code.replace(/^import[^\n]*\n/, "");
    const run = new Function("__kikuLookup", "role", "vars", `${code}\nreturn x;`);
    expect(run(__kikuLookup, "btn", { size: undefined })).toBe("k-btn k-btn--size-md w-full");
    expect(run(__kikuLookup, "btn", { size: "lg" })).toBe("k-btn k-btn--size-lg w-full");
  });
  // The stock button default is also understood by the standalone helper.
  test("X10b fold of kiku(\"button\", {}) equals the stock kiku export", () => {
    const code = transformSource(`const x = kiku("button", {});`, "f.ts", foldContract).code;
    expect(JSON.parse(code.match(/^const x = (".*");$/)![1]!)).toBe(kiku("button", {}));
    expect(kiku("button", {})).toBe("k-button k-button--variant-primary");
  });
});

// ---------------------------------------------------------------------------
// format-classes.ts
// ---------------------------------------------------------------------------
const FMT_VOCAB = ["flex", "p-2", "px-4", "w-full", "bg-surface-card", "text-sm", "hover:bg-surface-card", "md:flex", "dark:text-ink-primary",
  "[&_li>span]:text-sm", "aria-[expanded=true]:opacity-50", "data-[state=open]:block", "unsafe-x", "k-button", "@md:grid", "relative", "-top-1", "light:hidden"];
describe("format-classes.ts invariants", () => {
  // F3: idempotent, permutation-invariant, and set-preserving on realistic classes (exhaustive pair/triple checks are in the script).
  const sortLaws = (sort: (s: string) => string) => (toks: string[]) => {
    const once = sort(toks.join(" "));
    const set = (s: string) => [...new Set(s.split(/\s+/).filter(Boolean))].sort().join(" ");
    return sort(once) === once && sort([...toks].reverse().join("  ")) === once && set(once) === set(toks.join(" "));
  };
  const tokGen = (r: Rng) => Array.from({ length: r.int(2, 9) }, () => r.pick(FMT_VOCAB));
  test("F3 sortKikuClasses idempotent, permutation-invariant, set-preserving", () => forAll(tokGen, sortLaws(sortKikuClasses), { runs: 2000 }));
  test("F3 checker rejects a sort with one inverted rule", () => {
    const broken = (s: string) => Array.from(new Set(s.trim().split(/\s+/))).sort((a, b) => {
      const c = a < b ? -1 : a > b ? 1 : 0;
      return a.includes(":") || b.includes(":") ? -c : c;
    }).join(" ");
    expect(() => forAll(tokGen, sortLaws(broken), { runs: 2000 })).toThrow();
  });
  // F2: unrestricted variant names including Object.prototype keys sort deterministically via Object.hasOwn.
  test("F2 sort output does not depend on input order with a constructor: variant", () => {
    const toks = ["sm:p-2", "active:p-2", "constructor:p-2"];
    expect(sortKikuClasses(toks.join(" "))).toBe(sortKikuClasses([...toks].reverse().join(" ")));
  });
  // F4 (deductive): every whitespace separator is treated alike, because sortKikuClasses splits on /\s+/
  // (format-classes.ts:142) and \f, \v, U+00A0 and the other ECMAScript WhiteSpace code points are all in \s.
  test("F4 classes separated by a form feed are sorted like space-separated ones", () => expect(sortKikuClasses("p-2\fflex")).toBe(sortKikuClasses("p-2 flex")));
  // F6: formatSourceClasses is idempotent.
  test("F6 formatSourceClasses idempotent on generated JSX", () => forAll((r) => {
    const attrs = Array.from({ length: r.int(1, 4) }, () => `<div className="${tokGen(r).join(" ")}" />`);
    return `export const A = () => (<>${attrs.join("")}{kiku("btn", {}, "${tokGen(r).join(" ")}")}</>);`;
  }, (code) => { const once = formatSourceClasses(code, "a.tsx").code; return formatSourceClasses(once, "a.tsx").code === once; }, { runs: 300 }));
  test("F6 checker rejects a formatter that reverses classes on every pass", () => {
    const flip = (code: string) => code.replace(/className="([^"]*)"/g, (_, v: string) => `className="${v.split(" ").reverse().join(" ")}"`);
    expect(() => forAll((r) => `<div className="${Array.from(new Set(tokGen(r))).join(" ")}" />`, (code) => flip(flip(code)) === flip(code) || code.split(" ").length < 3, { runs: 300 })).toThrow();
  });
});

// ---------------------------------------------------------------------------
// contract-diff.ts, schema.ts, importer.ts
// ---------------------------------------------------------------------------
const MIRROR: Record<string, string> = {
  "theme-added": "theme-removed", "theme-removed": "theme-added", "token-added": "token-removed", "token-removed": "token-added",
  "token-modified": "token-modified", "layer-added": "layer-removed", "layer-removed": "layer-added", "layer-reordered": "layer-reordered",
  "role-added": "role-removed", "role-removed": "role-added", "role-modified": "role-modified", "variant-added": "variant-removed",
  "variant-removed": "variant-added", "contrast-regression": "contrast-improved", "contrast-improved": "contrast-regression",
};
const diffInputGen = (r: Rng): ContractInput => ({
  surfaces: Object.fromEntries(r.shuffle(["canvas", "card", "accent"]).slice(0, r.int(1, 3)).map((k) => [k, { light: r.pick(["#ffffff", "#f4f4f5", "#1d4ed8"]), ...(r.bool() ? { dark: r.pick(["#000000", "#18181b"]) } : {}) }])),
  inks: Object.fromEntries(r.shuffle(["primary", "muted"]).slice(0, r.int(1, 2)).map((k) => [k, r.pick(["#09090b", "#777777", "#fafafa"])])),
  layers: r.shuffle(["base", "popover", "modal", "toast"]).slice(0, r.int(1, 4)),
  roles: Object.fromEntries(r.shuffle(["card", "btn"]).slice(0, r.int(0, 2)).map((k) => [k, {
    base: [r.pick(["bg-surface-canvas", "bg-surface-card", "bg-surface-accent"]), r.pick(["text-ink-primary", "text-ink-muted"])],
    variants: { tone: Object.fromEntries(r.shuffle(["a", "b"]).slice(0, r.int(0, 2)).map((v) => [v, [r.pick(["p-2", "p-4"])]])) },
    ownedProperties: [],
  }])),
});
describe("contract-diff.ts, schema.ts, importer.ts invariants", () => {
  const mirrorHolds = (diff: typeof diffContracts) => async (s: { a: ContractInput; b: ContractInput }) => {
    const [a, b] = await Promise.all([parseContractBoundary({ contractInput: s.a }), parseContractBoundary({ contractInput: s.b })]);
    if (diff(a, a).changes.length !== 0) return false;
    const key = (k: string, t: string) => `${k}@${t}`;
    const ab = diff(a, b).changes.map((c) => key(MIRROR[c.kind]!, c.target)).sort();
    const ba = diff(b, a).changes.map((c) => key(c.kind, c.target)).sort();
    return ab.join("\n") === ba.join("\n");
  };
  const pairGen = (r: Rng) => ({ a: diffInputGen(r), b: diffInputGen(r) });
  // D1/D2: diff(a,a) is empty and diff(a,b) mirrors diff(b,a) kind-by-kind and target-by-target.
  test("D1/D2 diffContracts(a,a) empty and diff(a,b) mirrors diff(b,a)", () => forAllAsync(pairGen, mirrorHolds(diffContracts), { runs: 60 }));
  test("D2 checker rejects a diff that reports every change as an addition", async () => {
    const lossy: typeof diffContracts = (x, y) => { const d = diffContracts(x, y); return { ...d, changes: d.changes.map((c) => ({ ...c, kind: "token-added" as const })) }; };
    await expect(forAllAsync(pairGen, mirrorHolds(lossy), { runs: 60 })).rejects.toThrow();
  });
  // D3: compatible=true with no changes means no consumer-visible change (including themeSwitchStrategy & aesthetics).
  test("D3 a themeSwitchStrategy change is reported by diffContracts", () => expect(diffContracts(cls, med).changes.length).toBeGreaterThan(0));

  // S1: the contract JSON schema (additionalProperties: false) accepts every ContractInput key.
  const typesPath = new URL("../src/types.ts", import.meta.url).pathname;
  const typesSf = ts.createSourceFile(typesPath, readFileSync(typesPath, "utf8"), ts.ScriptTarget.Latest, true);
  const ci = typesSf.statements.find((s): s is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(s) && s.name.text === "ContractInput");
  if (!ci) throw new Error("ContractInput not found in src/types.ts");
  const inputKeys = ci.members.map((m) => m.name?.getText(typesSf).replace(/^"|"$/g, "") ?? "");
  const schemaKeys = Object.keys((generateContractJsonSchema() as { properties: Record<string, unknown> }).properties);
  test("S1 contract schema lists every ContractInput key", () => expect(inputKeys.filter((k) => !schemaKeys.includes(k))).toEqual([]));
  // S2: the $schema URL the importer writes matches generateContractJsonSchema().$id.
  test("S2 importer $schema equals generateContractJsonSchema().$id", () =>
    expect(imported.contractInput.$schema).toBe((generateContractJsonSchema() as { $id: string }).$id));

  // Hardening regressions from independent Wave 2 core audit
  test("R2k Figma dotted/slashed primitive keys split cleanly while keeping decimal tokens", () => {
    const parsed = parseFigmaVariablesJson(JSON.stringify({
      variables: {
        v1: { name: "space.0.5", resolvedType: "FLOAT", valuesByMode: { m1: 2 } },
        v2: { name: "space.4", resolvedType: "FLOAT", valuesByMode: { m1: 16 } },
        v3: { name: "space/1.5", resolvedType: "FLOAT", valuesByMode: { m1: 6 } },
        v4: { name: "radius.2xl", resolvedType: "FLOAT", valuesByMode: { m1: 24 } },
      },
    }));
    expect(parsed.spacing["0.5"]).toBe(2);
    expect(parsed.spacing["4"]).toBe(16);
    expect(parsed.spacing["1.5"]).toBe(6);
    expect(parsed.radius["2xl"]).toBe(24);
  });

  test("C10/C11 huge negative Lab and infinite OKLCH stay finite and monotonic", () => {
    expect(parseCssColor("lab(-1e10 0 0)").rgba).toEqual({ r: 0, g: 0, b: 0, a: 1 });
    expect(oklchToRgba(Infinity, 0, 0)).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(oklchToRgba(-Infinity, 0, 0)).toEqual({ r: 0, g: 0, b: 0, a: 1 });
    expect(oklchToRgba(0.5, 0.1, 120, Number.NaN).a).toBe(0);
  });

  test("R3 parseTailwindThemeCss handles compound @media queries, CSS strings with braces, and :root,:host", () => {
    const css = `
      @media screen and (prefers-color-scheme: dark) {
        .note { content: "}"; }
        :root, :host { --color-surface-canvas: #09090b; }
        [data-theme="light"]:root { --color-surface-canvas: #ffffff; }
      }
      :root { --color-surface-canvas: #fafafa; }
    `;
    const parsed = parseTailwindThemeCss(css);
    expect(parsed.darkColors["surface-canvas"]).toBe("#09090b");
    expect(parsed.lightColors["surface-canvas"]).toBe("#fafafa");
  });

  test("X7b minifyCss survives comment-split sentinel token and escaped quotes in selectors", () => {
    const out = minifyCss('a{content:"x";b:__KIKU_/**/STR_0_0__}');
    expect(out).toContain('content:"x"');
    expect(out).toContain("__KIKU_STR_0_0__");

    const esc = minifyCss(`.content-\\[\\'a\\'\\]:before { content: 'a: b; /* c */'; }`);
    expect(esc).toContain(`'a: b; /* c */'`);
  });

  test("R1m parseDtcgTokens rejects cubicBezier with out-of-range x coordinates", () => {
    const parsed = parseDtcgTokens(JSON.stringify({
      motion: {
        bad: { $type: "cubicBezier", $value: [-0.2, 0, 1.5, 1] },
        good: { $type: "cubicBezier", $value: [0.2, -0.5, 0.8, 1.4] },
      },
    }));
    expect(parsed.motionEasings["bad"]).toBeUndefined();
    expect(parsed.motionEasings["good"]).toEqual([0.2, -0.5, 0.8, 1.4]);
  });
});
