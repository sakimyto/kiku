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
import {
  alphaComposite,
  auditContractMatrix,
  contrastRatio,
  createKiku,
  diffContracts,
  kiku,
  emitContractCss,
  formatSourceClasses,
  generateContractDts,
  generateStandaloneBundle,
  generateContractJsonSchema,
  importDesignTokens,
  minifyCss,
  oklchDistance,
  parseContractBoundary,
  parseCssColor,
  relativeLuminance,
  rgbaToOklch,
  runDoctor,
  solveOklchForContrast,
  sortKikuClasses,
  transformSource,
} from "../src/index.ts";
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

/** Loads the non-exported canonicalJson from the exact source text of src/contract.ts. */
function canonicalJsonFromSource(): (v: unknown) => string {
  const path = new URL("../src/contract.ts", import.meta.url).pathname;
  const sf = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  const decl = sf.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === "canonicalJson");
  if (!decl) throw new Error("canonicalJson not found in src/contract.ts");
  return new Function(`${ts.transpile(decl.getText(sf), { target: ts.ScriptTarget.ES2022 })}\nreturn canonicalJson;`)() as (v: unknown) => string;
}
const canonicalJson = canonicalJsonFromSource();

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

  // C10: parseCssColor never returns non-finite numbers. assertFinite (color.ts:251) accepts the finite chroma 8e102,
  // then oklchToRgba cubes it to +Infinity and -Infinity (color.ts:88-90), r = Inf - Inf = NaN (color.ts:92), and
  // clamp passes NaN through (color.ts:3-5, 13-18). Minimal on this tree: 103 digits, observed rgba.r = NaN.
  test.failing("C10 parseCssColor returns finite numbers for oklch(0.5 8e102 30)", () => {
    const c = parseCssColor(`oklch(0.5 8${"0".repeat(102)} 30)`);
    expect([c.rgba.r, c.rgba.g, c.rgba.b, c.relativeLuminance].every(Number.isFinite)).toBe(true);
  });
  // C11: NormalizedColor.oklch[2] lies in [0,360). The hue is wrapped into [0,360) (color.ts:244) and then rounded
  // to 2 decimals (color.ts:256), so 359.999 is stored as 360.
  test.failing("C11 parseCssColor hue of oklch(0.5 0.1 359.999) stays below 360", () => {
    expect(parseCssColor("oklch(0.5 0.1 359.999)").oklch[2]).toBeLessThan(360);
  });
  // C8: rgbaToOklch hue lies in [0,360). The hue is wrapped by `if (H < 0) H += 360` (color.ts:68) and then rounded
  // to 2 decimals (color.ts:74); the full 2^24 sweep in the audit script counts every color that lands on 360.
  test.failing("C8 rgbaToOklch hue of rgb(48,1,21) stays below 360", () => {
    expect(rgbaToOklch({ r: 48, g: 1, b: 21, a: 1 })[2]).toBeLessThan(360);
  });
  // C12: NormalizedColor.oklch describes NormalizedColor.rgba. The oklch branch stores the requested coordinates
  // (color.ts:256), not those of the gamut-clamped rgba (color.ts:252). Observed: oklch [0.7,0.4,150] for rgb(0,214,0),
  // whose own OKLCH is [0.7591,0.2583,142.5] (distance 0.1592).
  const outOfGamut = parseCssColor("oklch(0.7 0.4 150)");
  test.failing("C12 oklch field of oklch(0.7 0.4 150) matches its rgba", () => {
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
  // C4b: contrastRatio reports a ratio >= T only when the real ratio is >= T. The `+ 1e-12` before flooring (color.ts:35)
  // lifts real ratios within 1e-12 below T to T. The full 2^48-pair search in the audit script finds such pairs at
  // T = 3, 4.5 and 7; the minimal one at 4.5 is checked here with exact rational arithmetic, so float error cannot explain it.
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
  test.failing("C4b contrastRatio(#898cb8, #3e2217) reports 4.5 only if the real ratio is at least 4.5", () => {
    const reported = contrastRatio(parseCssColor("#898cb8").rgba, parseCssColor("#3e2217").rgba);
    expect(reported < 4.5 || exactRatioVs("#898cb8", "#3e2217", 45n) >= 0).toBe(true);
  });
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
const KEYS = ["a", "b", "aa", "A", "0", "10", "2", "__proto__x", "x.y", "\"q", "é", ""];
function genJson(r: Rng, depth = 0): Json {
  const k = r.int(0, depth > 2 ? 3 : 5);
  if (k === 0) return null;
  if (k === 1) return r.bool();
  if (k === 2) return r.pick([0, 1, -1, 0.5, 1e21, 123456789]);
  if (k === 3) return r.pick(["", "a", "{}", "[]", "\"", "a,b", "é"]);
  if (k === 4) return Array.from({ length: r.int(0, 3) }, () => genJson(r, depth + 1));
  const o: Record<string, Json> = {};
  for (let i = r.int(0, 4); i > 0; i--) o[r.pick(KEYS)] = genJson(r, depth + 1);
  return o;
}
function shuffleKeys(v: Json, r: Rng): Json {
  if (Array.isArray(v)) return v.map((x) => shuffleKeys(x, r));
  if (v === null || typeof v !== "object") return v;
  return Object.fromEntries(r.shuffle(Object.entries(v)).map(([k, x]) => [k, shuffleKeys(x, r)]));
}
const sortedDeep = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sortedDeep) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortedDeep((v as Record<string, unknown>)[k])])) : v;

describe("contract.ts invariants", () => {
  // K1: canonicalJson is invariant under key insertion order (contract.ts:241 sorts keys by code unit at every level).
  const orderInvariant = (fn: (v: unknown) => string) => (s: { v: Json; seed: number }) => fn(s.v) === fn(shuffleKeys(s.v, new Rng(s.seed)));
  const orderGen = (r: Rng) => ({ v: genJson(r), seed: r.int(1, 1e9) });
  test("K1 canonicalJson is key-order invariant", () => forAll(orderGen, orderInvariant(canonicalJson), { runs: 3000 }));
  test("K1 checker rejects JSON.stringify", () => expect(() => forAll(orderGen, orderInvariant(JSON.stringify), { runs: 3000 })).toThrow());

  // K2: on JSON values (no undefined, NaN, -0, functions) JSON.parse is a left inverse of canonicalJson, so it is injective.
  const leftInverse = (fn: (v: unknown) => string) => (v: Json) => Bun.deepEquals(JSON.parse(fn(v)), sortedDeep(v), true);
  test("K2 JSON.parse inverts canonicalJson on JSON values", () => forAll((r) => genJson(r), leftInverse(canonicalJson), { runs: 3000 }));
  test("K2 checker rejects a case-folding serializer", () =>
    expect(() => forAll((r) => genJson(r), leftInverse((v) => canonicalJson(v).toLowerCase()), { runs: 3000 })).toThrow());
  // K2b: outside JSON values, an `undefined` array member serializes to nothing (JSON.stringify(undefined) is
  // undefined, joined as ""), so [undefined] and [] collide (contract.ts:238-239). ContractInput from JSON cannot hold it.
  test.failing("K2b canonicalJson distinguishes [undefined] from []", () => expect(canonicalJson([undefined])).not.toBe(canonicalJson([])));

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
  // is sha256 of canonicalJson({ sorted themes, defaultTheme if "dark", themeSwitchStrategy, surfaces, inks, borders,
  // layers, motion, aesthetics, interactions, roles }) (contract.ts:999-1012). It omits visual.space, visual.radius,
  // visual.typeScale and visual.contrast, and canonicalJson sorts keys while emitContractCss and generateContractDts
  // iterate surfaces, inks, borders, motion tokens, roles, variants and themes in insertion order (typegen.ts:13-30).
  // Each pair below is a minimal counterexample: identical hash, different output.
  const dtsBody = (c: CompiledContract) => generateContractDts(c).replace(/contractHash: \w+/, "");
  const sameHashSameOutput = (a: CompiledContract, b: CompiledContract) =>
    a.contractHash !== b.contractHash || (emitContractCss(a).css === emitContractCss(b).css && dtsBody(a) === dtsBody(b));
  test.failing("K3 equal hash implies equal output: DESIGN.md spacing 4 = 20px", () => expect(sameHashSameOutput(k3a, k3b)).toBe(true));
  test.failing("K3 equal hash implies equal output: DESIGN.md rounded md = 10px", () => expect(sameHashSameOutput(k3RadiusA, k3RadiusB)).toBe(true));
  test.failing("K3 equal hash implies equal output: DESIGN.md typography sm = 15px", () => expect(sameHashSameOutput(k3TypeA, k3TypeB)).toBe(true));
  test.failing("K3 equal hash implies equal output: two roles listed in the other order", () => expect(sameHashSameOutput(k3RolesA, k3RolesB)).toBe(true));
  test.failing("K3 equal hash implies equal output: themes listed in the other order", () => expect(sameHashSameOutput(k3ThemesA, k3ThemesB)).toBe(true));
  // K3e: a bundle manifest identifies its CSS: equal manifest contractHash implies equal kiku.css integrity (bundle.ts:147-160).
  test.failing("K3e equal bundle manifest contractHash implies equal kiku.css", () => {
    const m = (c: CompiledContract) => JSON.parse(generateStandaloneBundle({ contract: c }).manifestJson) as { contractHash: string; files: Record<string, { integrity: string }> };
    const [a, b] = [m(k3a), m(k3b)];
    expect(a.contractHash !== b.contractHash || a.files["kiku.css"]!.integrity === b.files["kiku.css"]!.integrity).toBe(true);
  });
  // K3d: runDoctor calls .kiku/kiku.d.ts up to date exactly when `kiku typegen` would write the same file. It checks only
  // that the file contains `contractHash: <hash>` (doctor.ts:259-261), so each K3 hole that reaches the .d.ts makes it
  // call a stale file fresh. The control (an added ink, which the hash covers) shows the check works otherwise.
  const doctorTruthful = (d: { upToDate: boolean; written: string; regenerated: string }) => d.upToDate === (d.regenerated === d.written);
  test.failing("K3d doctor is truthful about .d.ts freshness after two roles are reordered", () => expect(doctorTruthful(doctorRoleOrder)).toBe(true));
  test.failing("K3d doctor is truthful about .d.ts freshness after the themes are reordered", () => expect(doctorTruthful(doctorThemeOrder)).toBe(true));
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
  test.failing("K3c equal hash implies an equal audit verdict", () => {
    const failing = (c: CompiledContract) => auditContractMatrix(c).failingRoles.length;
    expect(k3ContrastA.contractHash !== k3ContrastB.contractHash || failing(k3ContrastA) === failing(k3ContrastB)).toBe(true);
  });
  // K3b: emitContractCss reflects the contract it is given, even after a contract with the same hash was emitted.
  // emitContractCss keeps no state between calls (compiler.ts:1504 onward), so the K3 hole cannot serve stale CSS here.
  test("K3b emitContractCss reflects the new spacing after the old contract was emitted", () => {
    emitContractCss(k3a);
    expect(emitContractCss(k3b).css).toContain("padding: 20px;");
  });
  // K5: contractHash does not depend on the key order of the contract input when every color token has a "light"
  // entry. Theme order is canonicalized for the hash (sorted theme list and canonicalJson, contract.ts:999-1000); the
  // generator is K4's with "light" forced into every token: 1-4 themes, 4 tokens, every key level shuffled.
  const k5Gen = (r: Rng) => {
    const input = contractGen(r);
    const withLight = (m: Record<string, string>) => ({ light: "#808080", ...m });
    for (const table of [input.surfaces, input.inks, input.borders] as Record<string, Record<string, string>>[]) for (const k of Object.keys(table)) table[k] = withLight(table[k]!);
    return { input, seed: r.int(1, 1e9) };
  };
  const k5Holds = (hashOf: (c: CompiledContract, input: ContractInput) => string) => async (s: { input: ContractInput; seed: number }) => {
    const shuffled = shuffleKeys(s.input as Json, new Rng(s.seed)) as ContractInput;
    const [a, b] = await Promise.all([parseContractBoundary({ contractInput: s.input }), parseContractBoundary({ contractInput: shuffled })]);
    return hashOf(a, s.input) === hashOf(b, shuffled);
  };
  test("K5 contractHash is invariant under key order of the contract input", () => forAllAsync(k5Gen, k5Holds((c) => c.contractHash), { runs: 60 }));
  test("K5 checker rejects a hash over JSON.stringify of the input", async () => {
    await expect(forAllAsync(k5Gen, k5Holds((_, input) => JSON.stringify(input)), { runs: 60 })).rejects.toThrow();
  });
  // K5b: without a "light" entry the missing light value is filled from the first-listed entry
  // (`entries["light"] ?? Object.values(entries)[0]`, contract.ts:852), so key order changes the compiled contract,
  // its hash and the default theme's CSS. Observed: { dark: "#000", hc: "#fff" } gives a light canvas of #000,
  // { hc: "#fff", dark: "#000" } gives #fff.
  test.failing("K5b reordering the keys of a token without a light entry keeps the light color", async () => {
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
  // X6a: rule texts are not a subset, because grouped selector lists depend on the active widget set (compiler.ts:1568-1576):
  // the full CSS writes "kiku-dialog, kiku-popover, ... {", the shaken CSS writes "kiku-dialog {".
  test.failing("X6a every tree-shaken rule text appears verbatim in the full CSS", () => {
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
  // X7b: a literal placeholder in the input is replaced by the first protected string (compiler.ts:1148-1151, 1162).
  test.failing("X7b minifyCss keeps a literal __KIKU_STR_0__ token", () => expect(minifyCss('a{content:"x";b:__KIKU_STR_0__}')).toContain("__KIKU_STR_0__"));

  // X8: compiler lookup tables are consulted for own keys only. Counterexample: `in`/[] lookups reach Object.prototype:
  // space (compiler.ts:76), radius (242, 249, 256), motion (271-274), typeScale (466), breakpoints (961-962).
  // Observed: "padding: function Object() { [native code] }px;", "font-size: undefinedpx;", and for
  // motion-constructor a TypeError "undefined is not an object (evaluating 'm.properties.join')".
  test.failing("X8 emitted CSS never contains Object.prototype values", () => {
    const css = emitContractCss(proto).css;
    expect(css).not.toContain("[native code]");
    expect(css).not.toContain("undefinedpx");
  });
  test.failing("X8 motion-constructor does not crash emitContractCss", () => expect(() => emitContractCss(protoMotion)).not.toThrow());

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
  // X9b: with an empty-string variant value the fold emits "k-button k-button--variant-" (compiler.ts:1948-1950) but
  // the runtime skips falsy values (ui.ts:35) and returns "k-button".
  test.failing("X9b fold of kiku(\"button\", { variant: \"\" }) equals createKiku", () => {
    const code = transformSource(`const x = kiku("button", { variant: "" });`, "f.ts", foldContract).code;
    expect(JSON.parse(code.match(/^const x = (".*");$/)![1]!)).toBe(createKiku({ roles: foldRoles })("button", { variant: "" } as never));
  });
  // X10: the same call yields the same classes whether its variant argument is a literal or a variable.
  // The dynamic rewrite calls __kikuLookup (compiler.ts:1960-1966), which never applies defaultVariants (ui.ts:28-41).
  // Observed: literal "k-button k-button--variant-primary", dynamic "k-button".
  test.failing("X10 kiku(\"button\", {}) and kiku(\"button\", v) with v = {} give the same classes", () => {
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
  // X9c: with `extends`, the fold reads the merged roles (compiler.ts:1944) but createKiku reads only the input's own
  // roles (ui.ts:62, 74). Observed: fold "k-btn k-btn--size-md", runtime "k-btn".
  test.failing("X9c fold equals createKiku for a role whose defaultVariants come from extends", () => {
    const code = transformSource(`const x = kiku("btn", {});`, "f.ts", extendsContract).code;
    expect(JSON.parse(code.match(/^const x = (".*");$/)![1]!)).toBe(createKiku(extendsInput as never)("btn", {}));
  });
  // X10b: with the stock `kiku` export as the runtime, folding a literal call adds defaultVariants that the
  // untransformed program never applies (ui.ts:43-57 delegates to __kikuLookup). Observed: "k-button k-button--variant-primary"
  // versus "k-button".
  test.failing("X10b fold of kiku(\"button\", {}) equals the stock kiku export", () => {
    const code = transformSource(`const x = kiku("button", {});`, "f.ts", foldContract).code;
    expect(JSON.parse(code.match(/^const x = (".*");$/)![1]!)).toBe(kiku("button", {}));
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
  // F2: unrestricted, a variant named after an Object.prototype key passes `first in VARIANT_ORDER` and ranks as a
  // function (format-classes.ts:123), the rank subtraction yields NaN (format-classes.ts:166), and the output depends
  // on input order. Observed: "sm:p-2 active:p-2 constructor:p-2" versus "constructor:p-2 sm:p-2 active:p-2" reversed.
  test.failing("F2 sort output does not depend on input order with a constructor: variant", () => {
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
  // D3: compatible=true means no consumer-visible change. Counterexample: switching the theme strategy changes how
  // dark mode is selected but produces no change entry: diffContracts (contract-diff.ts:184-437) never reads
  // visual.themeSwitchStrategy. Observed: 0 changes, compatible=true, for themeSwitchStrategy "class" versus "media".
  test.failing("D3 a themeSwitchStrategy change is reported by diffContracts", () => expect(diffContracts(cls, med).changes.length).toBeGreaterThan(0));

  // S1: the contract JSON schema (additionalProperties: false) accepts every ContractInput key. Counterexample: defaultTheme
  // is a ContractInput key (types.ts) but not a schema property, so an editor using the schema flags a valid contract.
  const typesPath = new URL("../src/types.ts", import.meta.url).pathname;
  const typesSf = ts.createSourceFile(typesPath, readFileSync(typesPath, "utf8"), ts.ScriptTarget.Latest, true);
  const ci = typesSf.statements.find((s): s is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(s) && s.name.text === "ContractInput");
  if (!ci) throw new Error("ContractInput not found in src/types.ts");
  const inputKeys = ci.members.map((m) => m.name?.getText(typesSf).replace(/^"|"$/g, "") ?? "");
  const schemaKeys = Object.keys((generateContractJsonSchema() as { properties: Record<string, unknown> }).properties);
  test.failing("S1 contract schema lists every ContractInput key", () => expect(inputKeys.filter((k) => !schemaKeys.includes(k))).toEqual([]));
  // S2: the $schema URL the importer writes is the $id of the schema kiku generates. Observed: importer.ts:856 writes
  // https://kiku-ui.dev/..., schema.ts:15 declares https://kiku.dev/....
  test.failing("S2 importer $schema equals generateContractJsonSchema().$id", () =>
    expect(imported.contractInput.$schema).toBe((generateContractJsonSchema() as { $id: string }).$id));
});
