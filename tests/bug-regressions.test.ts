// One property test per fixed bug (ids and fix commits in scripts/audit/bugs.ts).
// KIKU_SRC points the imports at another tree's src/, so scripts/audit/red-green.ts can run the same
// properties against the pre-fix tree (must fail) and the current tree (must pass).
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { KikuOracleReport } from "../src/types.ts";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { bugTest, check, control, forAll, mustNotThrow, need, shrinkArray, shrinkString, type Rng } from "../scripts/audit/pbt-harness.ts";

const SRC = resolve(import.meta.dir, process.env.KIKU_SRC ?? "../src");
const modules = [
  "color", "compiler", "contract", "format-classes", "importer", "oracle",
  "palette", "static-check", "typegen", "ui", "vite-plugin",
];
// Historical trees may predate individual internal modules. Leave those exports
// absent so need() can still identify unsupported cases during red/green runs.
const moduleFiles = modules.map(name => join(SRC, name + ".ts")).filter(existsSync);
const K = Object.assign({}, ...await Promise.all(moduleFiles.map(path => import(path)))) as Record<string, unknown>;

type Fn = (...args: any[]) => any;
const fn = (name: string) => need<Fn>(K, name);

// BUG-07 was withdrawn (listed in NOT_REPRODUCIBLE in scripts/audit/bugs.ts). emitContractCss and generateContractDts write roles, variants,
// tokens and themes in the order the contract lists them, so contractHash has to depend on that order. What holds instead,
// and what a key-sorted hash breaks: whenever a reordering changes the emitted CSS or the generated .d.ts, it changes the hash.
const colorPool = ["#ffffff", "#0f172a", "#f4f4f5", "#1d4ed8", "#09090b", "#e4e4e7", "#18181b", "#fafafa"];
const classPool = ["p-2", "p-4", "flex", "rounded-md", "text-ink-primary", "bg-surface-canvas"];
type Table = Record<string, Record<string, string>>;
type Roles = Record<string, { base: string[]; variants?: Record<string, Record<string, string[]>>; ownedProperties: string[] }>;
function genOrderedContract(rng: Rng): { surfaces: Table; inks: Table; borders: Table; roles: Roles } {
  const themes = rng.shuffle(["light", "dark", "hc", "sepia"]).slice(0, rng.int(1, 4));
  const token = () => Object.fromEntries(rng.shuffle(themes).slice(0, rng.int(1, themes.length)).map((t) => [t, rng.pick(colorPool)]));
  const table = (first: string, prefix: string, extra: number): Table => {
    const o: Table = { [first]: token() };
    for (let i = rng.int(0, extra); i > 0; i--) o[`${prefix}${rng.ident(2, 5)}`] = token();
    return o;
  };
  const roles: Roles = {};
  for (let i = rng.int(1, 3); i > 0; i--) {
    const variants: Record<string, Record<string, string[]>> = {};
    for (let a = rng.int(0, 2); a > 0; a--) {
      const vals: Record<string, string[]> = {};
      for (let v = rng.int(2, 3); v > 0; v--) vals[`v${rng.ident(1, 3)}`] = [rng.pick(classPool)];
      variants[`x${rng.ident(1, 3)}`] = vals;
    }
    roles[`r${rng.ident(2, 5)}`] = { base: [rng.pick(classPool)], ...(Object.keys(variants).length ? { variants } : {}), ownedProperties: [] };
  }
  return { surfaces: table("canvas", "s", 3), inks: table("primary", "i", 2), borders: table("default", "b", 2), roles };
}
function shuffled<T>(rng: Rng, obj: Record<string, T>, inner: (v: T) => T = (v) => v): Record<string, T> {
  return Object.fromEntries(rng.shuffle(Object.keys(obj)).map((k) => [k, inner(obj[k]!)]));
}
/** The same contract with the keys of roles, variant axes, variant values, token tables and theme maps reordered. */
function reorderContract(rng: Rng, c: ReturnType<typeof genOrderedContract>): ReturnType<typeof genOrderedContract> {
  const tbl = (t: Table) => shuffled(rng, t, (m) => shuffled(rng, m));
  const roles = shuffled(rng, c.roles, (r) => (r.variants ? { ...r, variants: shuffled(rng, r.variants, (vals) => shuffled(rng, vals)) } : r));
  return { surfaces: tbl(c.surfaces), inks: tbl(c.inks), borders: tbl(c.borders), roles };
}

test("BUG-07 (withdrawn): a key reordering that changes the emitted CSS or the .d.ts changes contractHash", async () => {
  const parse = fn("parseContractBoundary");
  const css = fn("emitContractCss");
  const dts = fn("generateContractDts");
  const dtsBody = (c: { contractHash: string }) => (dts(c) as string).replace(/contractHash: \w+/, "");
  let outputChanged = 0;
  const runs = 60;
  await forAll(
    { gen: (rng) => { const base = genOrderedContract(rng); return { base, permuted: reorderContract(rng, base) }; } },
    async ({ base, permuted }) => {
      const a = await parse({ contractInput: base });
      const b = await parse({ contractInput: permuted });
      if (css(a).css === css(b).css && dtsBody(a) === dtsBody(b)) return;
      outputChanged++;
      check(a.contractHash !== b.contractHash, `output differs but both hash to ${a.contractHash}`);
    },
    { runs, seed: 7 }
  );
  control(outputChanged >= runs / 4, `only ${outputChanged}/${runs} reorderings changed the output`);
});

// ---------------------------------------------------------------------------
// Independent WCAG 2.x oracle (never the tree's own contrastRatio, which BUG-05 is about)
// ---------------------------------------------------------------------------
const lin = (c: number) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const lum = (c: { r: number; g: number; b: number }) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
const hexRgb = (h: string) => {
  const n = parseInt(h.slice(1, 7), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
};
function exactRatio(a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
const finite = (...xs: unknown[]) => xs.every((x) => typeof x === "number" && Number.isFinite(x));

// BUG-01: malformed hex digits / numbers must not produce NaN.
bugTest("BUG-01", async () => {
  const parse = fn("parseCssColor");
  const hexChars = "0123456789abcdefABCDEF";
  const junk = "gGxz.-+ ";
  await forAll(
    {
      gen: (rng) => {
        const kind = rng.int(0, 3);
        if (kind === 0) {
          const len = rng.pick([3, 4, 6, 8]);
          let s = "#";
          for (let i = 0; i < len; i++) s += rng.bool(0.25) ? rng.pick([...junk]) : rng.pick([...hexChars]);
          return s;
        }
        const num = () => {
          const n = String(rng.int(0, 255));
          const r = rng.int(0, 4);
          return r === 0 ? `${n}..${rng.int(0, 9)}` : r === 1 ? `${n}.${rng.int(0, 9)}.${rng.int(0, 9)}` : r === 2 ? "." : n;
        };
        if (kind === 1) return `rgb(${num()}, ${num()}, ${num()})`;
        if (kind === 2) return `hsl(${num()}, ${rng.int(0, 100)}%, ${rng.int(0, 100)}%)`;
        return `oklch(0.${rng.int(1, 9)} 0.1 ${num()})`;
      },
      shrink: (s) => shrinkString(s, 2),
    },
    (raw) => {
      let c: any;
      try {
        c = parse(raw);
      } catch {
        return; // rejecting is allowed
      }
      check(finite(c.rgba.r, c.rgba.g, c.rgba.b, c.rgba.a, c.relativeLuminance, ...c.oklch), `parseCssColor(${raw}) returned non-finite ${JSON.stringify(c.rgba)}`);
    },
    { runs: 400, seed: 101 }
  );
});

// BUG-02: accepted colors are clamped to the sRGB / OKLCH domain.
bugTest("BUG-02", async () => {
  const parse = fn("parseCssColor");
  await forAll(
    {
      gen: (rng) => {
        if (rng.bool()) {
          // Percentage channels are rejected by every tree (unsupported syntax, not this bug), so numbers only.
          const ch = () => String(rng.int(0, 400));
          const a = rng.float(0, 2).toFixed(2);
          const form = rng.int(0, 2);
          return form === 0 ? `rgb(${ch()}, ${ch()}, ${ch()})` : form === 1 ? `rgba(${ch()}, ${ch()}, ${ch()}, ${a})` : `rgb(${ch()} ${ch()} ${ch()} / ${a})`;
        }
        return `oklch(${rng.float(0, 1.6).toFixed(3)} ${rng.float(0, 0.4).toFixed(3)} ${rng.int(0, 1080)})`;
      },
    },
    (raw) => {
      const c = parse(raw); // the bug is clamping: a throw here is a crash, not a red
      const { r, g, b, a } = c.rgba;
      check([r, g, b].every((x: number) => x >= 0 && x <= 255) && a >= 0 && a <= 1, `rgba out of range ${JSON.stringify(c.rgba)}`);
      check(c.oklch[0] >= 0 && c.oklch[0] <= 1 && c.oklch[1] >= 0 && c.oklch[2] >= 0 && c.oklch[2] < 360, `oklch out of range ${JSON.stringify(c.oklch)}`);
    },
    { runs: 300, seed: 202 }
  );
});

// BUG-03: negative CSS angles are valid and equal their positive equivalent.
bugTest("BUG-03", async () => {
  const parse = fn("parseCssColor");
  await forAll(
    {
      gen: (rng) => ({ L: rng.float(0.05, 0.95).toFixed(3), C: rng.float(0, 0.3).toFixed(3), H: -rng.int(1, 719), unit: rng.pick(["", "deg"]) }),
      shrink: (v) => (v.H < -1 ? [{ ...v, H: Math.ceil(v.H / 2) }] : []),
    },
    async ({ L, C, H, unit }) => {
      const positive = parse(`oklch(${L} ${C} ${(((H % 360) + 360) % 360)}${unit})`); // control: must parse on every tree
      const negative = await mustNotThrow(`parseCssColor(oklch(${L} ${C} ${H}${unit}))`, () => parse(`oklch(${L} ${C} ${H}${unit})`));
      check(JSON.stringify(negative.rgba) === JSON.stringify(positive.rgba), `H=${H} gives ${JSON.stringify(negative.rgba)} vs ${JSON.stringify(positive.rgba)}`);
    },
    { runs: 120, seed: 303 }
  );
});

// BUG-04: alphaComposite stays in range for out-of-range alpha / channels.
bugTest("BUG-04", async () => {
  const comp = fn("alphaComposite");
  await forAll(
    {
      gen: (rng) => ({
        fg: { r: rng.int(-60, 320), g: rng.int(-60, 320), b: rng.int(-60, 320), a: Number(rng.float(-0.6, 1.8).toFixed(2)) },
        bg: { r: rng.int(0, 255), g: rng.int(0, 255), b: rng.int(0, 255), a: 1 },
      }),
      shrink: (v) => (["r", "g", "b"] as const).filter((k) => v.fg[k] !== 0).map((k) => ({ ...v, fg: { ...v.fg, [k]: 0 } })),
    },
    ({ fg, bg }) => {
      const o = comp(fg, bg);
      check([o.r, o.g, o.b].every((x: number) => x >= 0 && x <= 255) && o.a >= 0 && o.a <= 1, `alphaComposite -> ${JSON.stringify(o)}`);
    },
    { runs: 300, seed: 404 }
  );
});

// BUG-05: contrastRatio floors to 2 decimals: it is at most the WCAG ratio and within 0.01 below it. "At most" allows
// 1e-14, a few rounding steps of a ratio up to 21, which a floor can overshoot at a two-decimal grid point
// (docs/invariants/core.md C4d). The nearest misses below sit 6e-14 and more below their threshold. Every fourth sample is
// one of the three pairs whose exact ratio falls short of 3, 4.5 or 7 by less than 1e-12, which a `+ 1e-12` nudge before
// flooring reports as meeting the threshold.
const NEAREST_MISSES = [["#89bb09", "#8212db"], ["#898cb8", "#3e2217"], ["#63d2ad", "#013740"]] as const;
bugTest("BUG-05", async () => {
  const ratio = fn("contrastRatio");
  const rgb = (rng: Rng) => ({ r: rng.int(0, 255), g: rng.int(0, 255), b: rng.int(0, 255), a: 1 });
  const miss = (rng: Rng) => { const [l, d] = rng.pick(NEAREST_MISSES); return { fg: { ...hexRgb(l), a: 1 }, bg: { ...hexRgb(d), a: 1 } }; };
  await forAll(
    { gen: (rng) => (rng.int(0, 3) === 0 ? miss(rng) : { fg: rgb(rng), bg: rgb(rng) }) },
    ({ fg, bg }) => {
      const reported = ratio(fg, bg);
      const exact = exactRatio(fg, bg);
      check(reported <= exact + 1e-14 && reported > exact - 0.01 - 1e-9, `reported ${reported} vs exact ${exact}`);
    },
    { runs: 400, seed: 505 }
  );
});

// BUG-06: every pair the palette checks meets the requested minNormalContrast (exact ratio, own oracle).
bugTest("BUG-06", async () => {
  const gen = fn("generateAccessiblePalette");
  await forAll(
    { gen: (rng) => ({ brand: rng.hex(), min: Number(rng.float(4.5, 8).toFixed(2)), hc: rng.bool() }) },
    ({ brand, min, hc }) => {
      const pal = gen({ brand, minNormalContrast: min, includeHighContrast: hc });
      for (const c of pal.contrastChecks) {
        if (c.theme === "high-contrast") continue;
        const fg = pal.contractInput.inks[c.ink]?.[c.theme];
        const bg = pal.contractInput.surfaces[c.surface]?.[c.theme];
        if (!fg || !bg) throw new Error(`palette check ${c.ink}/${c.surface} names a missing token`);
        const r = exactRatio(hexRgb(fg), hexRgb(bg));
        check(r >= min, `${c.theme} ink-${c.ink} on surface-${c.surface}: ${r.toFixed(3)} < ${min}`);
      }
    },
    { runs: 40, seed: 606 }
  );
});

// BUG-08: runStaticCheck without cwd works and equals the run with cwd = process.cwd().
bugTest("BUG-08", async () => {
  const parse = fn("parseContractBoundary");
  const run = fn("runStaticCheck");
  const contract = await parse({ contractInput: { surfaces: { canvas: "#ffffff" }, inks: { primary: "#09090b" } } });
  const pool = ["p-4", "flex", "gap-2", "z-[50]", "text-ink-primary", "bg-surface-canvas", "block", "grid", "mt-2", "w-full"];
  await forAll(
    {
      gen: (rng) => {
        const cls = Array.from({ length: rng.int(1, 4) }, () => rng.pick(pool)).join(" ");
        return { file: `/virtual/${rng.ident(3, 8)}.tsx`, src: `export const C = () => <div className="${cls}">x</div>;` };
      },
    },
    async ({ file, src }) => {
      const files = [file];
      const withCwd = run({ contract, files, cwd: process.cwd(), inMemoryFiles: new Map([[file, src]]) }); // control
      const without = await mustNotThrow("runStaticCheck without cwd", () => run({ contract, files, inMemoryFiles: new Map([[file, src]]) }));
      check(JSON.stringify(without.diagnostics) === JSON.stringify(withCwd.diagnostics), "diagnostics differ without cwd");
    },
    { runs: 30, seed: 808 }
  );
});

// BUG-09 / LIVE-01: createKikuUi treats Object.prototype names as undefined roles, variant keys and values.
const PROTO_KEYS = ["toString", "constructor", "valueOf", "hasOwnProperty", "isPrototypeOf", "toLocaleString", "propertyIsEnumerable", "__proto__"];
const arbRecipe = {
  gen: (rng: Rng) => {
    const vkey = `v${rng.ident(2, 4)}`;
    const role = `r${rng.ident(2, 5)}`;
    const roles = { [role]: { base: [`base-${rng.ident(2, 5)}`], variants: { [vkey]: { [`o${rng.ident(2, 4)}`]: [`c-${rng.ident(2, 5)}`] } } } };
    return { roles, role, vkey, probe: rng.pick(PROTO_KEYS), plain: `zz${rng.ident(3, 6)}` };
  },
};
bugTest("BUG-09", async () => {
  const mk = fn("createKikuUi");
  await forAll(
    arbRecipe,
    async ({ roles, role, probe, plain }) => {
      const k = mk({ roles });
      control(k(plain, {}) === `k-${plain}`, `control: unknown role ${plain} -> ${k(plain, {})}`); // same tree, ordinary name
      const roleOut = await mustNotThrow(`kikuRecipe(${probe})`, () => k(probe, {}));
      check(roleOut === `k-${probe}`, `prototype role ${probe} -> ${JSON.stringify(roleOut)}`);
      if (probe === "__proto__") return; // cannot be an own key of a variants object literal
      const keyOut = await mustNotThrow(`variant key ${probe}`, () => k(role, { [probe]: "toString" }));
      check(keyOut === k(role, {}), `variant key ${probe}: ${JSON.stringify(keyOut)} vs ${JSON.stringify(k(role, {}))}`);
    },
    { runs: 80, seed: 909 }
  );
});

// LIVE-01: 7b994a0 guarded the variant key but not the variant value: recipe.variants[k][v] with
// v = "toString" read Object.prototype and spread a function. Fixed together with BUG-09.
bugTest("LIVE-01", async () => {
  const mk = fn("createKikuUi");
  await forAll(
    arbRecipe,
    async ({ roles, role, vkey, probe }) => {
      const k = mk({ roles });
      const out = await mustNotThrow(`kikuRecipe(${role}, { ${vkey}: ${probe} })`, () => k(role, { [vkey]: probe }));
      check(out === k(role, {}), `variant ${vkey}=${probe}: ${JSON.stringify(out)} vs ${JSON.stringify(k(role, {}))}`);
    },
    { runs: 80, seed: 919 }
  );
});

// BUG-10: light: is ranked next to dark:, never interleaved with unknown variants.
bugTest("BUG-10", async () => {
  const sort = fn("sortKikuClasses");
  const known = ["hover", "focus", "md", "rtl", "print", "disabled", "first"];
  await forAll(
    {
      gen: (rng) => {
        const toks = new Set<string>(["light:p-4", "dark:p-4"]);
        for (let i = 0; i < rng.int(1, 6); i++) {
          const v = rng.bool() ? rng.pick(known) : `${rng.ident(1, 1, "mnopqrstuvwxyz")}${rng.ident(1, 6)}`; // unknown variants
          toks.add(`${v}:${rng.pick(["p-2", "mt-1", "text-sm", "flex"])}`);
        }
        return rng.shuffle([...toks]);
      },
      shrink: (xs) => shrinkArray(xs, 2).filter((s) => s.includes("light:p-4") && s.includes("dark:p-4")),
    },
    (toks) => {
      const out = sort(toks.join(" ")).split(" ");
      const theme = out.map((t: string, i: number) => (/^(light|dark):/.test(t) ? i : -1)).filter((i: number) => i >= 0);
      check(theme[theme.length - 1]! - theme[0]! === theme.length - 1, `light:/dark: not adjacent in ${out.join(" ")}`);
    },
    { runs: 200, seed: 1010 }
  );
});

// BUG-11: ties are broken by code-unit order (locale-independent), not localeCompare.
bugTest("BUG-11", async () => {
  const sort = fn("sortKikuClasses");
  await forAll(
    {
      gen: (rng) => {
        const toks = new Set<string>();
        for (let i = 0; i < rng.int(2, 7); i++) toks.add(`${rng.pick(["", "-", "_", "Z", "Q", "q", "z"])}zq${rng.ident(1, 4, "aAbB-_")}`);
        return [...toks];
      },
      shrink: (xs) => shrinkArray(xs, 2),
    },
    (toks) => {
      const out = sort(toks.join(" "));
      const expected = [...toks].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join(" ");
      check(out === expected, `${out} != ${expected}`);
    },
    { runs: 200, seed: 1111 }
  );
});

// ---------------------------------------------------------------------------
// 1a849f4: importer and static-check fixes (pre-fix tree 285086a)
// ---------------------------------------------------------------------------
const SEMANTIC_ALIASES: readonly { names: readonly string[]; bucket: "surfaces" | "inks" | "borders"; key: string; light: boolean }[] = [
  { names: ["bg", "background"], bucket: "surfaces", key: "canvas", light: true },
  { names: ["surface", "card"], bucket: "surfaces", key: "card", light: true },
  { names: ["text", "fg", "foreground", "ink"], bucket: "inks", key: "primary", light: false },
  { names: ["border"], bucket: "borders", key: "default", light: true },
];
bugTest("BUG-18", async () => {
  const imp = fn("importDesignTokens");
  await forAll(
    {
      gen: (rng) =>
        SEMANTIC_ALIASES.filter(() => rng.bool(0.8)).map((a) => {
          const c = a.light ? rng.int(236, 255) : rng.int(0, 40); // high contrast, so the importer never repairs it
          return { name: rng.pick(a.names), bucket: a.bucket, key: a.key, value: `#${[c, c, c].map((x) => x.toString(16).padStart(2, "0")).join("")}` };
        }),
      shrink: (xs) => shrinkArray(xs),
    },
    async (decls) => {
      if (decls.length === 0) return;
      const css = `:root { ${decls.map((d) => `--${d.name}: ${d.value};`).join(" ")} }`;
      const res = await imp({ format: "css-vars", content: css });
      for (const d of decls) {
        const got = res.compiled.visual[d.bucket][d.key]?.light?.raw;
        check(got === d.value, `--${d.name}: ${d.value} imported as ${d.bucket}.${d.key} = ${got}`);
      }
    },
    { runs: 40, seed: 1818 }
  );
});

bugTest("BUG-19", async () => {
  const imp = fn("importDesignTokens");
  await forAll(
    {
      gen: (rng) => Array.from({ length: rng.int(1, 3) }, () => ({ key: String(rng.int(13, 99)), px: rng.int(1, 400) })),
      shrink: (xs) => shrinkArray(xs),
    },
    async (spaces) => {
      const css = `:root { --bg: #ffffff; --text: #111111; ${spaces.map((s) => `--space-${s.key}: ${s.px}px;`).join(" ")} }`;
      const res = await imp({ format: "css-vars", content: css });
      const last = new Map(spaces.map((s) => [s.key, s.px]));
      for (const [key, px] of last) check(res.compiled.visual.space[key] === px, `--space-${key}: ${px}px imported as ${res.compiled.visual.space[key]}`);
    },
    { runs: 40, seed: 1919 }
  );
});

// Static-check helper: diagnostics of one code for a snippet nested in a block parent (known display).
async function minimalContract() {
  return fn("parseContractBoundary")({ contractInput: { surfaces: { canvas: "#ffffff" }, inks: { primary: "#09090b" } } });
}
// Static-check fixtures are real files: inMemoryFiles did not exist in the oldest trees.
const FIXTURE_DIR = mkdtempSync(join(tmpdir(), "kiku-bugreg-src-"));
afterAll(() => rmSync(FIXTURE_DIR, { recursive: true, force: true }));
let fixtureSeq = 0;
function staticDiags(contract: unknown, src: string, code: string): string[] {
  const file = join(FIXTURE_DIR, `F${++fixtureSeq}.tsx`);
  writeFileSync(file, src);
  const res = fn("runStaticCheck")({ contract, files: [file], cwd: FIXTURE_DIR });
  return res.diagnostics.filter((d: any) => d.code === code).map((d: any) => d.message);
}
function inertFor(contract: unknown, cls: string): string[] {
  return staticDiags(contract, `export function C() { return (<div className="block"><div className="${cls}">x</div></div>); }`, "INVALID_CSS_INERT_PROP");
}

bugTest("BUG-20", async () => {
  const contract = await minimalContract();
  await forAll(
    { gen: (rng) => ({ custom: `gap${rng.bool(0.3) ? "" : rng.ident(1, 6)}`, real: rng.pick(["gap-2", "gap-4", "gap-x-3", "gap-y-1"]) }) },
    ({ custom, real }) => {
      control(inertFor(contract, `block ${real}`).length > 0, `control: ${real} on a block element is not reported`);
      const diags = inertFor(contract, `block ${custom}`);
      check(diags.length === 0, `custom class "${custom}" reported: ${diags[0]}`);
    },
    { runs: 60, seed: 2020 }
  );
});

bugTest("BUG-21", async () => {
  const contract: any = await minimalContract();
  const layers: string[] = [...contract.layers.order];
  await forAll(
    {
      gen: (rng) => {
        let name = rng.ident(1, 6);
        while (layers.includes(name)) name += "x";
        return { custom: rng.bool() ? `layer-${name}` : `z-${name}`, real: rng.bool() ? `layer-${rng.pick(layers)}` : rng.pick(["z-10", "z-50", "z-[5]", "z-auto"]) };
      },
    },
    ({ custom, real }) => {
      control(inertFor(contract, real).length > 0, `control: ${real} on a static element is not reported`);
      const diags = inertFor(contract, custom);
      check(diags.length === 0, `custom class "${custom}" reported: ${diags[0]}`);
    },
    { runs: 60, seed: 2121 }
  );
});

// ---------------------------------------------------------------------------
// Browser rows: KikuOracleEngine from the tree under test, on generated pages.
// One page holds several generated cases plus a must-report control; a page load is one forAll run.
// Shrinking tries each case alone (one page load per candidate).
// ---------------------------------------------------------------------------
type TestPage = string | (() => string | Promise<string>);
const pages = new Map<string, TestPage>();
let server: ReturnType<typeof Bun.serve> | undefined;
let engine: any;
const testOracle = () => engine ??= new (need<any>(K, "KikuOracleEngine"))();
let pageSeq = 0;
afterAll(async () => {
  await engine?.close();
  server?.stop(true);
});
/** How the page's URL is written: the navigation rows vary it, since a fragment changes what a goto to it does. */
type UrlForm = "plain" | "fragment" | "query-fragment" | "redirect";
const URL_FORMS: UrlForm[] = ["plain", "fragment", "query-fragment", "redirect"];
async function reportForHtml(html: TestPage, opts: Record<string, unknown> = {}, form: UrlForm = "plain"): Promise<KikuOracleReport> {
  server ??= Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      // targets the navigation rows send triggers to: a redirect to /p/..., an attachment and a 204
      if (path.startsWith("/r/")) return new Response(null, { status: 302, headers: { location: path.slice(2) + new URL(req.url).search } });
      if (path === "/tab-setup") {
        const delay = Number(new URL(req.url).searchParams.get("delay"));
        return Bun.sleep(delay).then(() => new Response("ready"));
      }
      if (path === "/poll-body") {
        return new Response(new ReadableStream({
          async start(controller) {
            controller.enqueue(new Uint8Array([114]));
            await Bun.sleep(95);
            controller.close();
          },
        }));
      }
      if (path === "/pending-get") {
        return new Promise<Response>(resolve => {
          const finish = () => resolve(new Response(null, { status: 204 }));
          if (req.signal.aborted) finish();
          else req.signal.addEventListener("abort", finish, { once: true });
        });
      }
      if (path === "/attachment") return new Response("a,b\n", { headers: { "content-type": "text/csv", "content-disposition": "attachment; filename=a.csv" } });
      if (path === "/no-content") return new Response(null, { status: 204 });
      if (path === "/octet") return new Response("bin", { headers: { "content-type": "application/octet-stream" } });
      if (path === "/scan.tiff") return new Response("II*", { headers: { "content-type": "image/tiff" } });
      const body = pages.get(path) ?? `<!doctype html><html><body><p>navigated to ${path}</p></body></html>`;
      return new Response(typeof body === "function" ? await body() : body, { headers: { "content-type": "text/html; charset=utf-8" } });
    },
  });
  const path = `/p/${++pageSeq}`;
  pages.set(path, html);
  const at = { plain: path, fragment: `${path}#top`, "query-fragment": `${path}?x=1#/route`, redirect: `/r${path}#top` }[form];
  return testOracle().verify({ allowRedirects: form === "redirect", url: `http://127.0.0.1:${server.port}${at}`, ...opts });
}
async function verifyHtml(html: TestPage, opts: Record<string, unknown> = {}, form: UrlForm = "plain"): Promise<any[]> {
  const report = await reportForHtml(html, { viewports: ["1280x800"], ...opts }, form);
  return [...report.violations];
}
const doc = (css: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:24px;background:#ffffff;color:#111111;font-family:sans-serif} ${css}</style></head><body><main><h1 style="font-size:32px">Cases</h1>${body}</main></body></html>`;
const hits = (vs: any[], code: string, id: string, initialOnly = false) =>
  vs.some(
    (v) =>
      v.code === code &&
      (v.target?.selector === `#${id}` || v.target?.selector?.startsWith(`#${id} `)) &&
      (!initialOnly || (v.statePath ?? []).join(">") === "initial")
  );
function singles<T>(xs: readonly T[]): T[][] {
  return xs.length > 1 ? xs.map((x) => [x]) : [];
}
const BROWSER = { runs: 3, maxShrinks: 8 };

// BUG-05B: the browser probe floors contrast too: text whose exact ratio is in [4.495, 4.5) is reported. Each sample has
// five colors on white and the nearest miss at 4.5 (#898cb8 on #3e2217, 3.5e-13 short), which a nudge before flooring hides.
bugTest(
  "BUG-05B",
  async () => {
    await forAll(
      {
        gen: (rng) => {
          const cases: [string, string][] = [];
          while (cases.length < 5) {
            const c = { r: rng.int(0, 255), g: rng.int(0, 255), b: rng.int(0, 255) };
            const r = exactRatio(c, { r: 255, g: 255, b: 255 });
            if (r >= 4.495 && r < 4.5) cases.push([`#${[c.r, c.g, c.b].map((x) => x.toString(16).padStart(2, "0")).join("")}`, "#ffffff"]);
          }
          return [...cases, ["#898cb8", "#3e2217"] as [string, string]];
        },
        shrink: singles,
      },
      async (pairs) => {
        const body = pairs.map(([c, bg], i) => `<p id="c${i}" style="color:${c};background:${bg};font-size:16px">near threshold ${i}</p>`).join("") + `<p id="ctl" style="color:#999999;font-size:16px">control</p>`;
        const vs = await verifyHtml(doc("", body));
        if (!hits(vs, "COMPUTED_CONTRAST_FAIL", "ctl")) throw new Error("control #999 on white not reported");
        pairs.forEach(([c, bg], i) => check(hits(vs, "COMPUTED_CONTRAST_FAIL", `c${i}`), `${c} on ${bg} (exact ${exactRatio(hexRgb(c), hexRgb(bg)).toPrecision(15)}) not reported`));
      },
      { ...BROWSER, seed: 5050 }
    );
  },
  { timeout: 120_000 }
);

// BUG-12 / LIVE-03: a focus indicator drawn by a child SVG shape's stroke is not FOCUS_RING_INVISIBLE.
const SVG_SHAPES = [
  (cls: string) => `<rect class="${cls}" x="4" y="4" width="140" height="40" fill="#f4f4f5" stroke="#d4d4d8" stroke-width="1"></rect>`,
  (cls: string) => `<circle class="${cls}" cx="70" cy="24" r="20" fill="#f4f4f5" stroke="#d4d4d8" stroke-width="1"></circle>`,
  (cls: string) => `<ellipse class="${cls}" cx="70" cy="24" rx="60" ry="18" fill="#f4f4f5" stroke="#d4d4d8" stroke-width="1"></ellipse>`,
  (cls: string) => `<path class="${cls}" d="M4 4 H144 V44 H4 Z" fill="#f4f4f5" stroke="#d4d4d8" stroke-width="1"></path>`,
  (cls: string) => `<polygon class="${cls}" points="4,4 144,4 144,44 4,44" fill="#f4f4f5" stroke="#d4d4d8" stroke-width="1"></polygon>`,
];
interface SvgCase { shape: number; decoys: number; depth: number; change: "stroke" | "stroke-width" | "both"; color: string; width: number }
function genSvgCase(rng: Rng, decoys: [number, number]): SvgCase {
  const d = rng.int(decoys[0], decoys[1]);
  return { shape: rng.int(0, SVG_SHAPES.length - 1), decoys: d, depth: rng.int(0, Math.max(0, Math.min(2, 5 - d))), change: rng.pick(["stroke", "stroke-width", "both"] as const), color: rng.hex(), width: rng.int(2, 6) };
}
async function svgFocusProperty(cases: SvgCase[]): Promise<void> {
  let css = "#ctl:focus-visible{outline:none}";
  const svgs = cases.map((c, i) => {
    css += `#c${i}:focus-visible{outline:none} #c${i}:focus-visible .ind{${c.change !== "stroke-width" ? `stroke:${c.color};` : ""}${c.change !== "stroke" ? `stroke-width:${c.width}px;` : ""}}`;
    let inner = SVG_SHAPES[c.shape]!("ind");
    for (let d = 0; d < c.depth; d++) inner = `<g>${inner}</g>`;
    const icon = Array.from({ length: c.decoys }, (_, k) => `<path d="M${2 + k} 2 h2 v2 h-2 Z" fill="#111111"></path>`).join(""); // icon paths before the ring
    return `<svg width="160" height="52" viewBox="0 0 160 52"><a id="c${i}" href="#c${i}">${icon}${inner}<text x="16" y="30" font-size="14" fill="#111111">svg link ${i}</text></a></svg>`;
  });
  const ctl = `<svg width="160" height="52" viewBox="0 0 160 52"><a id="ctl" href="#ctl">${SVG_SHAPES[0]!("x")}<text x="16" y="30" font-size="14" fill="#111111">control</text></a></svg>`;
  const vs = await verifyHtml(doc(css, svgs.join("") + ctl));
  if (!hits(vs, "FOCUS_RING_INVISIBLE", "ctl")) throw new Error("control SVG link without indicator not reported");
  cases.forEach((c, i) => check(!hits(vs, "FOCUS_RING_INVISIBLE", `c${i}`), `SVG link with child ${c.change} indicator reported: ${JSON.stringify(c)}`));
}
// The indicator is among the first six shape/g descendants (decoys + wrappers + itself <= 6).
bugTest("BUG-12", () => forAll({ gen: (rng) => Array.from({ length: 5 }, () => genSvgCase(rng, [0, 5])), shrink: singles }, svgFocusProperty, { ...BROWSER, seed: 1212 }), { timeout: 120_000 });
// LIVE-03: the ring may follow any number of icon paths. Log-uniform in [0, 8190], so most cases exceed the old cap of 6.
bugTest(
  "LIVE-03",
  () =>
    forAll(
      { gen: (rng) => Array.from({ length: 3 }, () => ({ ...genSvgCase(rng, [0, 0]), decoys: Math.floor(2 ** rng.float(0, 13)) - 1, depth: rng.int(0, 2) })), shrink: singles },
      svgFocusProperty,
      { ...BROWSER, seed: 1213 }
    ),
  { timeout: 120_000 }
);

// BUG-13: a focus indicator drawn by the immediate parent via :has(:focus-visible) is not FOCUS_RING_INVISIBLE.
bugTest(
  "BUG-13",
  async () => {
    await forAll(
      {
        gen: (rng) =>
          Array.from({ length: 5 }, () => ({
            wrapper: rng.pick(["label", "div", "span"] as const),
            type: rng.pick(["text", "checkbox", "radio"] as const),
            ring: rng.pick(["outline", "box-shadow", "border-color"] as const),
            color: rng.hex(),
          })),
        shrink: singles,
      },
      async (cases) => {
        let css = "#ctl:focus-visible{outline:none} .w{display:inline-flex;gap:8px;padding:10px;border:1px solid #d4d4d8;margin:4px}";
        const body = cases.map((c, i) => {
          const rule = c.ring === "outline" ? `outline:2px solid ${c.color}` : c.ring === "box-shadow" ? `box-shadow:0 0 0 3px ${c.color}` : `border-color:${c.color}`;
          css += `#c${i}:focus-visible{outline:none} .w${i}:has(input:focus-visible){${rule}}`;
          return `<${c.wrapper} class="w w${i}"><input id="c${i}" type="${c.type}" name="n${i}" aria-label="case ${i}"><span>case ${i}</span></${c.wrapper}>`;
        });
        const ctl = `<label class="w"><input id="ctl" type="checkbox" aria-label="control"><span>control</span></label>`;
        const vs = await verifyHtml(doc(css, body.join("") + ctl));
        if (!hits(vs, "FOCUS_RING_INVISIBLE", "ctl")) throw new Error("control input without indicator not reported");
        cases.forEach((c, i) => check(!hits(vs, "FOCUS_RING_INVISIBLE", `c${i}`), `input with parent :has() ${c.ring} ring reported: ${JSON.stringify(c)}`));
      },
      { ...BROWSER, seed: 1313 }
    );
  },
  { timeout: 120_000 }
);

// BUG-14 / LIVE-02: a trigger that navigates or reloads does not abort verify() or hide other widgets' findings.
const brokenMenu = `<button type="button" id="t1" aria-expanded="false" aria-controls="m1" style="min-height:44px" onclick="var m=document.getElementById('m1');m.hidden=!m.hidden;this.setAttribute('aria-expanded',String(!m.hidden))">Menu</button><div id="m1" role="menu" hidden style="position:absolute;left:2000px;top:10px;width:300px;background:#fff"><button role="menuitem">Item</button></div>`;
const NAV_JS = {
  reload: "location.reload()",
  href: "location.href='/elsewhere'",
  "async-href": "setTimeout(function(){location.href='/elsewhere'},0)",
  "async-reload": "setTimeout(function(){location.reload()},30)",
} as const;
type NavMode = keyof typeof NAV_JS;
const NAV_MODES = Object.keys(NAV_JS) as NavMode[];
// menuAt: how many navigating triggers come before the menu in document order, which is also probe order.
interface NavCase { navs: NavMode[]; menuAt: number }
const navTrigger = (m: NavMode, i: number) => `<button type="button" class="nav${i}" aria-haspopup="menu" aria-expanded="false" style="min-height:44px" onclick="${NAV_JS[m]}">nav ${i}</button>`;
async function navigationProperty({ navs, menuAt }: NavCase, requireFinding = true): Promise<void> {
  const solo = await verifyHtml(doc("", brokenMenu)); // control on the same tree: the menu alone is reported
  if (!hits(solo, "VIEWPORT_CLIPPING", "m1")) throw new Error("control: off-screen menu alone not reported");
  const triggers = navs.map(navTrigger);
  triggers.splice(menuAt, 0, brokenMenu);
  const vs = await mustNotThrow(`verify() with ${navs.join(",")} triggers`, () => verifyHtml(doc("", triggers.join(""))));
  if (requireFinding) check(hits(vs, "VIEWPORT_CLIPPING", "m1"), `menu finding lost with ${navs.join(",")} triggers (menu after ${menuAt})`);
}
const shrinkNavCase = (v: NavCase): NavCase[] => (v.navs.length > 1 ? v.navs.map((_, i) => ({ navs: v.navs.filter((_, k) => k !== i), menuAt: i < v.menuAt ? v.menuAt - 1 : v.menuAt })) : []);
bugTest(
  "BUG-14",
  () =>
    forAll(
      {
        gen: (rng) => {
          const navs = Array.from({ length: rng.int(1, 2) }, () => rng.pick(["reload", "href"] as NavMode[]));
          return { navs, menuAt: rng.bool() ? 0 : navs.length };
        },
        shrink: shrinkNavCase,
      },
      // The fix's claim: verify() survives the navigation (pre-fix it threw). LIVE-04 adds the other widget's finding.
      (v) => navigationProperty(v, false),
      { ...BROWSER, seed: 1414 }
    ),
  { timeout: 120_000 }
);
// A synchronous navigation used to lose the next menu intermittently.
bugTest(
  "LIVE-04",
  () => forAll({ gen: (rng) => ({ navs: [rng.pick(["reload", "href"] as NavMode[])], menuAt: rng.int(0, 1) }) }, (v) => navigationProperty(v), { runs: 8, seed: 1416 }),
  { timeout: 240_000 }
);
// LIVE-02: all four modes, one to three navigating triggers, the menu at any position among them. Seed 1416's six
// runs draw every mode, the menu first, between and last, a three-trigger page and a deferred navigation before the menu.
bugTest(
  "LIVE-02",
  () =>
    forAll(
      {
        gen: (rng) => {
          const navs = Array.from({ length: rng.int(1, 3) }, () => rng.pick(NAV_MODES));
          return { navs, menuAt: rng.int(0, navs.length) };
        },
        shrink: shrinkNavCase,
      },
      navigationProperty,
      { runs: 6, maxShrinks: 8, seed: 1416 }
    ),
  { timeout: 240_000 }
);

// A synchronous navigation dismisses its panel. Deferred navigations are exercised by LIVE-02 and LIVE-07.
// Each skipped trigger opens an off-screen panel first, so inspecting it would report that panel. Distinct classes
// keep discoverWidgets from sampling identical triggers away.
test("synchronous navigation skips the dismissed panel and preserves findings on the next menu", async () => {
  const opens = (id: string) => `var p=document.getElementById('${id}');p.hidden=false;this.setAttribute('aria-expanded','true');`;
  const panel = (id: string, role: string) => `<div id="${id}" role="${role}" hidden style="position:absolute;left:2000px;top:10px;width:300px;background:#fff"><button>in ${id}</button></div>`;
  const body =
    `<a id="lnk" href="/elsewhere" aria-haspopup="dialog" aria-expanded="false" aria-controls="p1" onclick="${opens("p1")}">link</a>${panel("p1", "dialog")}` +
    `<button type="button" class="t2" aria-haspopup="menu" aria-expanded="false" aria-controls="p2" onclick="${opens("p2")}location.href='/elsewhere'">href</button>${panel("p2", "menu")}` +
    `<button type="button" class="t3" aria-haspopup="menu" aria-expanded="false" aria-controls="p3" onclick="${opens("p3")}location.reload()">reload</button>${panel("p3", "menu")}` +
    `<div role="tablist"><button role="tab" aria-selected="true" onclick="location.href='/a'">A</button><button role="tab" aria-selected="false" onclick="location.href='/b'">B</button></div>` +
    `<button type="button" class="t4" aria-haspopup="menu" aria-expanded="false" onclick="history.pushState({},'','/pushed')">push</button>` +
    `<button type="button" class="t6" aria-haspopup="menu" aria-expanded="false" onclick="document.getElementById('veil').hidden=false;location.href='/elsewhere'">veil</button>` +
    `<div id="veil" hidden style="position:fixed;inset:0;background:#fff;z-index:10"></div>` +
    brokenMenu;
  const vs = await verifyHtml(doc("", body));
  const reported = (id: string) => vs.filter((v) => v.target?.selector === `#${id}` || v.target?.selector?.startsWith(`#${id} `)).map((v) => v.code);
  expect({ p1: reported("p1"), p2: reported("p2"), p3: reported("p3"), tabNav: vs.filter((v) => v.code === "KEYBOARD_NAV_BROKEN" && v.target?.role === "tab").length }).toEqual({ p1: [], p2: [], p3: [], tabNav: 0 });
  expect(hits(vs, "VIEWPORT_CLIPPING", "m1")).toBe(true);
}, 120_000);

// LIVE-05 / LIVE-06 / LIVE-07: the review's inputs for the navigation blocking. Each page holds the broken dialog #bd
// (focus stays on its trigger, Tab leaves it, Escape does not close it) and one trigger A that navigates.
const DIALOG_CODES = ["ESCAPE_NOT_CLOSED", "FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE"];
const dialogPanel = (id: string, top: number) => `<div id="${id}" role="dialog" aria-modal="true" hidden style="position:fixed;left:200px;top:${top}px;width:300px;background:#fff"><button>a ${id}</button><button>b ${id}</button></div>`;
const openDialog = (id: string) => `var d=document.getElementById('${id}');if(d){d.hidden=false;this.setAttribute('aria-expanded','true')}`;
const dialogB = `<button type="button" id="tb" aria-haspopup="dialog" aria-controls="bd" aria-expanded="false" style="min-height:44px;padding:0 12px" onclick="${openDialog("bd")}">open bd</button>${dialogPanel("bd", 100)}`;
const veilJs = "var v=document.createElement('div');v.id='veil';v.textContent='Loading';v.style.cssText='position:fixed;inset:0;background:#fff;z-index:99';document.body.appendChild(v);";
/** Error findings as "code target", sorted: the comparison the rows make against a control page. */
const errorsOf = (vs: any[]) => vs.filter((v) => v.severity === "error").map((v) => `${v.code} ${v.target?.selector}`).sort();
const codesOn = (vs: readonly any[], id: string) => vs.filter((v) => v.severity === "error" && (v.target?.selector === `#${id}` || v.target?.selector?.startsWith(`#${id} `))).map((v) => v.code).sort();
/** A before or after #bd in document order, which is probe order (both are dialog triggers). */
const page2 = (a: string, aFirst: boolean, head = "") => doc("", head + (aFirst ? a + dialogB : dialogB + a));

bugTest("NAV-01", async () => {
  for (const method of ["submit", "requestSubmit"] as const) {
    await forAll(
      { gen: (rng) => rng.pick(URL_FORMS) },
      async (form) => {
        const submitter = `<form method="get" action="/elsewhere"><button type="button" aria-haspopup="dialog" aria-controls="ad" aria-expanded="false" onclick="${openDialog("ad")};this.form.${method}()">Save</button>${dialogPanel("ad", 300)}</form>`;
        const vs = await verifyHtml(page2(submitter, true), {}, form);
        check(codesOn(vs, "ad").length === 0, `${method} reported the dismissed dialog`);
        check(codesOn(vs, "bd").join() === DIALOG_CODES.join(), `${method} lost findings on the reachable dialog`);
      },
      { runs: 2, seed: 801 }
    );
  }
}, { timeout: 120_000 });

bugTest("NAV-02", async () => {
  await forAll(
    { gen: (rng) => rng.ident(2, 8) },
    async (suffix) => {
      const trigger = `<button type="button" aria-haspopup="dialog" onclick="location.href='/first-${suffix}';location.href='/second-${suffix}'">Go</button>`;
      const vs = await verifyHtml(page2(trigger, true));
      check(codesOn(vs, "bd").join() === DIALOG_CODES.join(), "superseded navigation lost findings on the reachable dialog");
    },
    { runs: 2, seed: 802 }
  );
}, { timeout: 120_000 });

bugTest("NAV-03", async () => {
  const dialogA = `<button type="button" id="ta" aria-haspopup="dialog" aria-controls="ad" aria-expanded="false" onclick="${openDialog("ad")}">Open A</button>${dialogPanel("ad", 300)}`;
  const onLoad = `<script>addEventListener("load", () => { location.href = "/attachment" })</script>`;
  await forAll(
    { gen: (rng) => ({ aFirst: rng.bool(), form: rng.pick(URL_FORMS) }) },
    async ({ aFirst, form }) => {
      const findings = await verifyHtml(page2(dialogA, aFirst, onLoad), {}, form);
      for (const id of ["ad", "bd"]) {
        check(codesOn(findings, id).join() === DIALOG_CODES.join(), `load-time download lost findings on #${id}`);
      }
    },
    { runs: 3, seed: 803 }
  );
}, { timeout: 120_000 });

const triggerA = (handler: string) =>
  `<button id="ta" type="button" aria-haspopup="dialog" aria-expanded="false" aria-controls="ad" onclick="${handler}">Open A</button>`;
const faintPanel = dialogPanel("ad", 300).replace("</div>", '<p id="faint" style="color:#ccc;background:white">label</p></div>');

test.each([0, 30])("a panel dismissed by a %i ms navigation contributes no errors", async (ms) => {
  const a = triggerA(`${openDialog("ad")};setTimeout(()=>location.assign('/elsewhere'),${ms})`) + faintPanel;
  const vs = await verifyHtml(page2(a, true));
  expect(codesOn(vs, "bd")).toEqual(DIALOG_CODES);
  expect(codesOn(vs, "ad")).toEqual([]);
  expect(codesOn(vs, "faint")).toEqual([]);
});

test.each(["escape", "outside"])("a panel reachable until %s keeps its visible defects", async (action) => {
  const close = action === "escape"
    ? "document.addEventListener('keydown',e=>{if(e.key==='Escape')location.assign('/elsewhere')})"
    : "document.addEventListener('click',e=>{if(e.clientX===2 && e.clientY===2)location.assign('/elsewhere')})";
  const vs = await verifyHtml(page2(triggerA(`${openDialog("ad")};${close}`) + faintPanel, true));
  expect(codesOn(vs, "bd")).toEqual(DIALOG_CODES);
  expect(codesOn(vs, "faint")).toEqual(["COMPUTED_CONTRAST_FAIL"]);
  expect(codesOn(vs, "ad")).toEqual(action === "escape" ? DIALOG_CODES.filter(code => code !== "ESCAPE_NOT_CLOSED") : DIALOG_CODES);
});

test("a nested menu that navigates preserves findings already visible on its parent dialog", async () => {
  const menu = `<button type="button" aria-haspopup="menu" aria-controls="m" onclick="location.assign('/elsewhere')">menu</button><div role="menu" id="m" hidden>menu</div>`;
  const parent = faintPanel.replace("</div>", menu + "</div>") + triggerA(openDialog("ad"));
  const vs = await verifyHtml(page2(parent, true));
  expect(codesOn(vs, "bd")).toEqual(DIALOG_CODES);
  expect(codesOn(vs, "ad")).toEqual(["FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE"]);
  expect(codesOn(vs, "faint")).toEqual(["COMPUTED_CONTRAST_FAIL"]);
  expect(vs.some(v => v.code === "FOCUS_NOT_RESTORED")).toBe(false);
});

test("an earlier widget navigating on Escape cannot hide the next dialog's Escape finding", async () => {
  const arm = triggerA("document.addEventListener('keydown',e=>{if(e.key==='Escape')location.assign('/elsewhere')})");
  expect(codesOn(await verifyHtml(page2(arm, true)), "bd")).toEqual(DIALOG_CODES);
});

test("recovery finds the original trigger when the page changes widget order on reload", async () => {
  const link = triggerA("location.assign('/elsewhere')");
  let loads = 0;
  const vs = await verifyHtml(() => page2(link, loads++ === 0));
  expect(loads).toBeGreaterThan(1);
  expect(codesOn(vs, "bd")).toEqual(DIALOG_CODES);
});

bugTest("NAV-04", async () => {
  const link = triggerA("location.assign('/elsewhere')");
  await forAll(
    { gen: rng => ({ count: rng.int(1, 200), reorder: rng.pick([false, true]) }) },
    async ({ count, reorder }) => {
      let loads = 0;
      const vs = await verifyHtml(() => {
        const aFirst = ++loads === 1 || !reorder;
        return page2(link, aFirst).replace('id="tb"', "").replace(">open bd<", `>Open (${count + loads})<`);
      });
      check(codesOn(vs, "bd").join() === DIALOG_CODES.join(), "lost dialog findings after its trigger label changed");
    },
    { runs: 4, seed: 804 }
  );
}, { timeout: 120_000 });

bugTest("NAV-05", async () => {
  for (const busy of ['<div aria-busy="true"></div>', '<script>fetch("/pending-get")</script>']) {
    await forAll(
      { gen: rng => rng.ident(3, 8) },
      async suffix => {
        const links = [1, 2].map(i =>
          `<button class="go-${i}" type="button" aria-haspopup="dialog" onclick="location.assign('/away-${i}-${suffix}')">Go ${i}</button>`
        ).join("");
        const report = await reportForHtml(doc("button{min-height:44px;min-width:44px}", busy + links + dialogB));
        const codes = codesOn(report.violations, "bd");
        const onBothScreens = DIALOG_CODES.every(code => report.violations.some(v =>
          v.code === code && v.target.selector === "#bd" &&
          ["1280x800", "375x812"].every(size => v.viewport.split(",").includes(size))
        ));
        check(!report.partial && !report.summary.passed && onBothScreens,
          `reachable dialog on busy page: partial=${report.partial}, passed=${report.summary.passed}, codes=${codes}`);
      },
      { runs: 2, seed: 805 }
    );
  }
}, { timeout: 60_000 });

const cleanDialog = `<button id="open-clean" aria-haspopup="dialog" aria-controls="clean" onclick="clean.showModal(); closeClean.focus()">Open</button>
  <dialog id="clean" onkeydown="if(event.key==='Tab'){event.preventDefault(); closeClean.focus()}"><button id="closeClean" onclick="clean.close()">Close</button></dialog>`;

async function checkTabSetup(minMs: number, maxMs: number, preceding = "", documentDelayMs = 0) {
  // A navigation returns to the same markup before the script that wires ArrowRight is ready.
  const tabs = '<div role="tablist"><button id="first" role="tab" aria-selected="true">First</button><button id="second" role="tab" aria-selected="false">Second</button></div>';
  const link = triggerA("location.assign('/elsewhere')");
  for (const working of [true, false]) {
    await forAll({ gen: rng => rng.int(minMs, maxMs) }, async delay => {
      const handler = `<script>fetch('/tab-setup?delay=${delay}').then(() => {
        if (${working}) document.querySelector('[role=tablist]').addEventListener('keydown', e => {
          if (e.key !== 'ArrowRight') return;
          const first = document.getElementById('first'), second = document.getElementById('second');
          const next = first.getAttribute('aria-selected') !== 'true';
          first.setAttribute('aria-selected', String(next));
          second.setAttribute('aria-selected', String(!next));
        });
      });</script>`;
      const html = doc("button{min-height:44px;min-width:44px}", preceding + link + tabs + handler);
      const report = await reportForHtml(documentDelayMs ? async () => {
        await Bun.sleep(documentDelayMs);
        return html;
      } : html);
      const errors = report.violations.filter(v => v.code === "KEYBOARD_NAV_BROKEN").length;
      check(!report.partial && errors === (working ? 0 : 2),
        `documentDelayMs=${documentDelayMs}, delay=${delay}, working=${working}, tab errors=${errors}, partial=${report.partial}, ` +
        `durationMs=${report.durationMs}, partialReasons=${JSON.stringify(report.partialReasons)}`);
    }, { runs: 2, seed: 806 });
  }
}

bugTest("NAV-06", () => checkTabSetup(200, 260), { timeout: 60_000 });
bugTest("NAV-10", () => checkTabSetup(750, 820), { timeout: 60_000 });

bugTest("NAV-14", () => checkTabSetup(750, 820, cleanDialog), { timeout: 60_000 });

test("a slow return still checks the original tab before replaying a navigation", () =>
  checkTabSetup(750, 820, cleanDialog, 105), 60_000);

test.each([
  ["standalone", "", false, true],
  ["busy with dialog", cleanDialog, true, true],
  ["dialog without navigation", cleanDialog, false, true],
  ["broken handler after replacement", cleanDialog, false, false],
] as const)("tab input uses the hydrated controls (%s)", async (_, preceding, busy, working) => {
  const tabs = `<div role="tablist" aria-busy="${busy}">
    <button role="tab" aria-selected="true">First</button>
    <button role="tab" aria-selected="false">Second</button>
  </div>`;
  const hydrate = `<script>fetch("/tab-setup?delay=510").then(() => {
    const placeholder = document.querySelector("[role=tablist]");
    const ready = placeholder.cloneNode(true);
    ready.removeAttribute("aria-busy");
    if (${working}) ready.onkeydown = e => {
      if (e.key !== "ArrowRight") return;
      for (const tab of ready.children) tab.setAttribute("aria-selected", String(tab.getAttribute("aria-selected") !== "true"));
    };
    placeholder.replaceWith(ready);
  });</script>`;
  const report = await reportForHtml(doc("button{min-height:44px;min-width:44px}", preceding + tabs + hydrate));
  expect(report.partial).toBe(false);
  expect(report.violations.filter(v => v.code === "KEYBOARD_NAV_BROKEN")).toHaveLength(working ? 0 : 2);
});

bugTest("NAV-15", async () => {
  const escape = "document.addEventListener('keydown', e => { if(e.key === 'Escape') location.assign('/away') })";
  const tabs = '<div role="tablist"><button role="tab" aria-selected="true">First</button><button role="tab" aria-selected="false">Second</button></div>';
  const bind = `document.querySelector('[role=tablist]').onkeydown = e => {
    if (e.key === 'ArrowRight') for (const tab of document.querySelectorAll('[role=tab]')) {
      tab.setAttribute('aria-selected', String(tab.getAttribute('aria-selected') !== 'true'));
    }
  }`;
  const checkLatency = async (latency: number) => {
    for (const working of [true, false]) {
      const init = `<script>fetch('/pending-get');fetch('/tab-setup?delay=790').then(() => { ${working ? bind : ""} });</script>`;
      const html = doc("button{min-height:44px;min-width:44px}", triggerA(openDialog("ad") + ";" + escape) +
        dialogPanel("ad", 240).replace("left:200px", "left:24px") + tabs + init);
      const report = await reportForHtml(async () => { await Bun.sleep(latency); return html; });
      const errors = report.violations.filter(v => v.code === "KEYBOARD_NAV_BROKEN");
      check(errors.length === (working ? 0 : 2), `working=${working}, tab errors=${errors.length}`);
      check(working || !report.partial, `the broken control was not fully observed: latency=${latency}, durationMs=${report.durationMs}, partialReasons=${JSON.stringify(report.partialReasons)}`);
      for (const code of ["FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE"]) {
        const hit = report.violations.find(v => v.code === code && v.target.selector === "#ad");
        check(hit?.viewport.split(",").sort().join() === "1280x800,375x812",
          `lost ${code} on #ad: working=${working}, durationMs=${report.durationMs}, ` +
          `observed=${hit?.viewport ?? "none"}, partialReasons=${JSON.stringify(report.partialReasons)}, ` +
          `dialogEvidence=${JSON.stringify(report.violations.filter(v => v.target.selector === "#ad").map(v => [v.code, v.viewport]))}`);
      }
    }
  };
  await forAll({ gen: rng => rng.int(235, 285) }, checkLatency, { runs: 2, seed: 815 });
  // A slower document must still leave time for the return and replay inside the default budget.
  await checkLatency(360);
}, { timeout: 60_000 });

test("waiting on a broken tab leaves time to replay visible dialog findings on a slow document", async () => {
  const onEscape = "document.addEventListener('keydown', e => { if(e.key === 'Escape') location.assign('/away') })";
  const tabs = '<div role="tablist"><button role="tab" aria-selected="true">First</button><button role="tab">Second</button></div>';
  const page = doc("button{min-height:44px;min-width:44px}", triggerA(openDialog("ad") + ";" + onEscape) +
    dialogPanel("ad", 240).replace("left:200px", "left:24px") + tabs + '<script>fetch("/pending-get")</script>');
  const report = await reportForHtml(async () => { await Bun.sleep(200); return page; });
  expect(report.partial).toBe(false);
  expect(report.violations.filter(v => v.code === "KEYBOARD_NAV_BROKEN")).toHaveLength(2);
  for (const code of ["FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE"]) {
    const hit = report.violations.find(v => v.code === code && v.target.selector === "#ad");
    expect(hit?.viewport.split(",").sort()).toEqual(["1280x800", "375x812"]);
  }
});

test("a pending background GET on the original page does not stand in for keyboard setup on return", async () => {
  const link = triggerA("location.assign('/elsewhere')");
  const tabs = '<div role="tablist"><button id="one" role="tab" aria-selected="true">One</button><button id="two" role="tab" aria-selected="false">Two</button></div>';
  const setup = `<script>
    function bind() { document.querySelector('[role=tablist]').onkeydown = event => {
      if (event.key === 'ArrowRight') for (const tab of document.querySelectorAll('[role=tab]')) {
        tab.setAttribute('aria-selected', String(tab.getAttribute('aria-selected') !== 'true'));
      }
    }; }
    if (sessionStorage.visited) fetch('/tab-setup?delay=240').then(bind);
    else { sessionStorage.visited = '1'; fetch('/pending-get'); bind(); }
  </script>`;
  const report = await reportForHtml(doc("button{min-height:44px;min-width:44px}", link + tabs + setup));
  expect(report.violations.some(v => v.code === "KEYBOARD_NAV_BROKEN")).toBe(false);
  expect(report.partial).toBe(false);
});

test("background traffic on return does not hide a genuinely broken tab", async () => {
  const link = triggerA("location.assign('/elsewhere')");
  const tabs = '<div role="tablist"><button role="tab" aria-selected="true">One</button><button role="tab" aria-selected="false">Two</button></div>';
  const held = '<script>if (sessionStorage.visited) fetch("/pending-get"); sessionStorage.visited = "1";</script>';
  const report = await reportForHtml(doc("button{min-height:44px;min-width:44px}", link + tabs + held));
  expect(report.violations.filter(v => v.code === "KEYBOARD_NAV_BROKEN")).toHaveLength(2);
  expect(report.partial).toBe(false);
});

bugTest("NAV-09", async () => {
  const nav = triggerA("location.assign('/away')");
  const tabs = '<div role="tablist"><button role="tab" aria-selected="true">First</button><button role="tab" aria-selected="false">Second</button></div>';
  await forAll({ gen: rng => rng.int(360, 440) }, async top => {
    const dialogs = Array.from({ length: 4 }, (_, n) =>
      `<button id="o${n}" class="open-${n}" aria-haspopup="dialog" aria-controls="d${n}" onclick="${openDialog("d" + n)}">Open ${n}</button>` +
      dialogPanel("d" + n, top).replace("left:200px", "left:24px")
    ).join("");
    // Opening a disclosure can change the page's tab behavior after the broken state was probed.
    const disclosure = `<details><summary onclick="document.querySelector('[role=tablist]').onkeydown = () => {
      for (const tab of document.querySelectorAll('[role=tab]')) tab.setAttribute('aria-selected', String(tab.getAttribute('aria-selected') !== 'true'));
    }">Settings</summary></details>`;
    for (const later of ["", disclosure]) {
      const report = await reportForHtml(doc("button{min-height:44px;min-width:44px}", nav + tabs +
        '<script>fetch("/pending-get")</script>' + dialogs + later));
      const keys = report.violations.filter(v => v.code === "KEYBOARD_NAV_BROKEN");
      check(keys.length === 2 && !report.partial, `later disclosure=${Boolean(later)}, tab errors=${keys.length}, partial=${report.partial}`);
      for (let n = 0; n < 4; n++) for (const code of DIALOG_CODES) {
        const hit = report.violations.find(v => v.code === code && v.target.selector === "#d" + n);
        check(hit?.viewport.split(",").sort().join() === "1280x800,375x812", `lost ${code} on #d${n}`);
      }
    }
  }, { runs: 1, seed: 809 });
}, { timeout: 60_000 });

test("a later disclosure cannot erase a real keyboard error when an unrelated GET finishes", async () => {
  const tabs = '<div role="tablist"><button role="tab" aria-selected="true">One</button><button role="tab" aria-selected="false">Two</button></div>';
  const bind = `document.querySelector("[role=tablist]").onkeydown = e => {
    if(e.key === "ArrowRight") for(const tab of document.querySelectorAll("[role=tab]")) {
      tab.setAttribute("aria-selected", String(tab.getAttribute("aria-selected") !== "true"));
    }
  }`;
  for (const healthy of [false, true]) {
    const setup = `<script>fetch('/tab-setup?delay=780').then(() => { ${healthy ? bind : ""} });</script>`;
    const disclosure = `<details><summary onclick='${bind}'>Settings</summary></details>`;
    const report = await reportForHtml(doc("button{min-height:44px;min-width:44px}",
      cleanDialog + triggerA("location.assign('/away')") + tabs + setup + '<script>fetch("/pending-get")</script>' + disclosure));
    expect(report.violations.filter(v => v.code === "KEYBOARD_NAV_BROKEN")).toHaveLength(healthy ? 0 : 2);
    expect(report.partial).toBe(false);
  }
}, 10_000);

const anonymousDialog = '<button class="twin" aria-haspopup="dialog" onclick="const d=document.getElementById(\'bd\');d.hidden=false;d.setAttribute(\'data-open\',\'\')">Open</button>';
const anonymousTwin = '<button class="twin" aria-haspopup="dialog">Open</button>';

async function checkLateAnonymousDialog(signalsBusy: boolean) {
  // Both buttons have the same visible label, structure and adapter. Neither identifies a panel.
  const link = triggerA("location.assign('/elsewhere')");
  await forAll({ gen: rng => rng.int(135, 175) }, async delay => {
    const mount = `<div id="twins" ${signalsBusy ? 'aria-busy="true"' : ""}>${anonymousTwin}</div><template id="late">${anonymousDialog}</template>
      <script>setTimeout(() => {
        const twins = document.getElementById('twins');
        twins.prepend(document.getElementById('late').content.cloneNode(true));
        twins.removeAttribute('aria-busy');
      }, ${delay});</script>`;
    const report = await reportForHtml(doc("button{min-height:44px;min-width:44px}", link + mount + dialogPanel("bd", 100)));
    check(!report.partial && DIALOG_CODES.every(code => report.violations.some(v =>
      v.code === code && v.target.selector === "#bd" && ["1280x800", "375x812"].every(size => v.viewport.split(",").includes(size))
    )), `late anonymous dialog: partial=${report.partial}, findings=${codesOn(report.violations, "bd")}`);
  }, { runs: 2, seed: 807 });
}

bugTest("NAV-07", () => checkLateAnonymousDialog(true), { timeout: 60_000 });
bugTest("NAV-11", () => checkLateAnonymousDialog(false), { timeout: 60_000 });

bugTest("NAV-16", async () => {
  await forAll({ gen: rng => rng.int(775, 820) }, async delay => {
    for (const slowReturn of [false, true]) {
      const startup = `<template id="late">${anonymousDialog}</template><script>
        fetch('/pending-get');
        const delay = sessionStorage.returning && ${slowReturn} ? 3500 : ${delay};
        sessionStorage.returning = "1";
        setTimeout(() => document.querySelector("main").append(late.content.cloneNode(true)), delay);
      </script>`;
      const report = await reportForHtml(doc("button{min-height:44px;min-width:44px}",
        triggerA("location.assign('/away')") + startup + dialogPanel("bd", 240).replace("left:200px", "left:24px")));
      check(report.partial === slowReturn, `slowReturn=${slowReturn}, partial=${report.partial}`);
      if (slowReturn) {
        check(codesOn(report.violations, "bd").length === 0, "an unvisited panel contributed findings");
      } else {
        for (const code of DIALOG_CODES) {
          const hit = report.violations.find(v => v.code === code && v.target.selector === "#bd");
          check(hit?.viewport.split(",").sort().join() === "1280x800,375x812", `lost ${code} on #bd`);
        }
      }
    }
  }, { runs: 2, seed: 816 });
}, { timeout: 60_000 });

bugTest("NAV-17", async () => {
  await forAll({ gen: rng => rng.int(3200, 4000) }, async lateDelay => {
    for (const [readyWidget, late] of [[false, false], [false, true], [true, false], [true, true]] as const) {
      const delay = late ? lateDelay : 160;
      const startup = `<template id="late">${anonymousDialog}</template><script>
        setTimeout(() => setTimeout(() => document.querySelector("main").append(late.content.cloneNode(true)), ${delay}), 350);
      </script>`;
      const report = await reportForHtml(doc("button{min-height:44px;min-width:44px}",
        (readyWidget ? triggerA("location.assign('/away')") : "") + startup + dialogPanel("bd", 240)),
        { viewports: ["1280x800"] });
      check(report.partial === late, `readyWidget=${readyWidget}, delay=${delay}, partial=${report.partial}`);
      check(codesOn(report.violations, "bd").join() === (late ? "" : DIALOG_CODES.join()),
        `readyWidget=${readyWidget}, delay=${delay}, findings=${codesOn(report.violations, "bd")}`);
    }
  }, { runs: 2, seed: 817 });
}, { timeout: 30_000 });

test("a cancelled startup timer leaves a complete empty inventory", async () => {
  const report = await reportForHtml(doc("", `<script>
    const id = setTimeout(() => document.querySelector("main").append(document.createElement("button")), 3500);
    setTimeout(() => clearInterval(id), 350);
  </script>`), { viewports: ["1280x800"] });
  expect(report.partial).toBe(false);
  expect(report.summary.widgetsDiscovered).toBe(0);
});

bugTest("NAV-18", async () => {
  await forAll({ gen: rng => rng.int(190, 230) }, async delay => {
    for (const render of [true, false]) {
      const body = `<template id="late">${anonymousDialog}</template><script>
        let ticks = 0;
        const tick = () => {
          if (++ticks === 3 && ${render}) document.querySelector("main").append(late.content.cloneNode(true));
          ${render ? `setTimeout(tick, ${delay})` : `Promise.resolve().then(() => setTimeout(tick, ${delay}))`};
        };
        setTimeout(tick, ${delay});
        setTimeout(() => {}, 60000);
      </script>`;
      const report = await reportForHtml(doc("button{min-height:44px;min-width:44px}", body + dialogPanel("bd", 240)), { viewports: ["1280x800"] });
      check(render || !report.partial, "a poll that did not render a widget should be complete");
      check(codesOn(report.violations, "bd").join() === (render ? DIALOG_CODES.join() : ""),
        `render=${render}, findings=${codesOn(report.violations, "bd")}`);
    }
  }, { runs: 2, seed: 818 });
}, { timeout: 30_000 });

bugTest("NAV-19", async () => {
  await forAll({ gen: rng => rng.int(150, 180) }, async inner => {
    for (const blocked of [false, true]) {
      const cover = blocked ? '<div aria-hidden="true" style="position:fixed;inset:0;z-index:5"></div>' : "";
      const startup = `<template id="late">${anonymousDialog}${cover}</template><script>
        setTimeout(() => setTimeout(() => document.querySelector("main").append(late.content.cloneNode(true)), ${inner}), 350);
      </script>`;
      const report = await reportForHtml(doc("button{min-height:44px;min-width:44px}",
        triggerA("location.assign('/away')") + startup + dialogPanel("bd", 240)), { viewports: ["1280x800"] });
      check(report.summary.widgetsDiscovered === 2, `expected both triggers, found ${report.summary.widgetsDiscovered}`);
      check(report.partial === blocked, `blocked=${blocked}, partial=${report.partial}`);
      check(codesOn(report.violations, "bd").join() === (blocked ? "" : DIALOG_CODES.join()),
        `blocked=${blocked}, findings=${codesOn(report.violations, "bd")}`);
    }
  }, { runs: 2, seed: 819 });
}, { timeout: 30_000 });

bugTest("NAV-20", async () => {
  await forAll({ gen: rng => rng.int(275, 300) }, async delay => {
    for (const keepPolling of [false, true]) {
      const tabs = `<div role="tablist" onkeydown="if(event.key==='ArrowRight')this.querySelectorAll('[role=tab]').forEach(tab=>tab.setAttribute('aria-selected', String(tab.getAttribute('aria-selected')!=='true')))">
        <button role="tab" aria-selected="true">One</button><button role="tab" aria-selected="false">Two</button></div>`;
      const startup = `<template id="first">${tabs}</template><template id="late">${anonymousDialog}</template><script>
        let ticks = 0;
        const mount = template => document.querySelector('main').append(template.content.cloneNode(true));
        const tick = () => {
          ticks++;
          if (ticks === 2) mount(first);
          if (ticks === 4) mount(late);
          if (${keepPolling} || ticks < 4) setTimeout(tick, ${delay});
        };
        setTimeout(tick, ${delay});
      </script>`;
      const report = await reportForHtml(doc("button{min-height:44px;min-width:44px}", startup + dialogPanel("bd", 240)), { viewports: ["1280x800"] });
      check(codesOn(report.violations, "bd").join() === DIALOG_CODES.join(),
        `keepPolling=${keepPolling}, partial=${report.partial}, findings=${codesOn(report.violations, "bd")}`);
      check(!report.violations.some(v => v.code === "KEYBOARD_NAV_BROKEN"), "the earlier tabs are healthy");
      check(keepPolling || !report.partial, "a poll that finished should be complete");
    }
  }, { runs: 2, seed: 820 });
}, { timeout: 30_000 });

bugTest("NAV-21", async () => {
  // Model an existing replay reserve so the late tick still straddles the old
  // and new discovery cutoffs, but real input has slack under browser load.
  const timeoutBudgetMs = 3000;
  await testOracle().ensureBrowser();
  // After page setup, tick four (~1500 ms) is between the two observation
  // cutoffs (1375 ms with the old reserve, 1625 ms with the current reserve).
  await forAll({ gen: rng => rng.int(375, 376) }, async delay => {
    const startedAt = Date.now();
    const report = await reportForHtml(doc("button{min-height:44px;min-width:44px}", `
      <template id="first">${dialogB.replaceAll("bd", "early").replace('id="tb"', 'id="trigger-early"')}</template>
      <template id="late">${dialogB}</template>
      <script>
        window.__kikuInputReserveMs = Math.max(0, ${timeoutBudgetMs - 1675} - (Date.now() - ${startedAt}));
        let ticks = 0;
        function tick() {
          if (++ticks === 3) document.querySelector("main").append(first.content.cloneNode(true));
          if (ticks === 4) document.querySelector("main").append(late.content.cloneNode(true));
          else setTimeout(tick, ${delay});
        }
        setTimeout(tick, ${delay});
      </script>`), { viewports: ["1280x800"], timeoutBudgetMs });
    for (const id of ["early", "bd"]) {
      check(codesOn(report.violations, id).join() === DIALOG_CODES.join(),
        `#${id}: partial=${report.partial}, findings=${codesOn(report.violations, id)}`);
    }
    check(!report.partial, "both dialogs were inspected and the poll ended");
  }, { runs: 2, seed: 821 });
}, { timeout: 30_000 });

bugTest("NAV-22", async () => {
  const scenarios = [
    { interval: 240, request: "/poll-body", render: true },
    { interval: 300, request: "/poll-body", render: true },
    { interval: 240, request: "/tab-setup?delay=80", render: true, staged: true },
    { interval: 300, request: "/tab-setup?delay=80", render: true, staged: true },
    { interval: 240, request: "/poll-body", render: false, slowThird: true },
    { interval: 300, request: "/poll-body", render: false, slowThird: true },
    { interval: 300, request: "/poll-body", render: true, slowThird: true, busy: true },
  ];
  for (const scenario of scenarios) await forAll({ gen: () => scenario }, async sample => {
    const { interval, request, render, staged = false, slowThird = false, busy = false } = sample;
    const body = `<template id="early-dialog">${dialogB.replaceAll("bd", "early").replace('id="tb"', 'id="trigger-early"')}</template>
      <template id="late">${dialogB}</template>${busy ? '<div aria-busy="true"></div>' : ""}<script>
      let ticks = 0;
      async function tick() {
        const reply = await fetch(${slowThird} && ticks === 2 ? "/tab-setup?delay=2000" : ${JSON.stringify(request)});
        await reply.text();
        ticks++;
        if (ticks === 2 && ${staged}) document.querySelector("main").append(document.getElementById("early-dialog").content.cloneNode(true));
        if (ticks === 3 && ${render}) document.querySelector("main").append(late.content.cloneNode(true));
        else setTimeout(tick, ${interval});
      }
      tick();
    </script>`;
    const report = await reportForHtml(doc("button{min-height:44px;min-width:44px}", body), { viewports: ["1280x800"] });
    const label = `interval=${interval}, request=${request}, render=${render}, slowThird=${slowThird}`;
    check(codesOn(report.violations, "bd").join() === (render && !slowThird ? DIALOG_CODES.join() : ""),
      `${label}, partial=${report.partial}, findings=${codesOn(report.violations, "bd")}`);
    check(codesOn(report.violations, "early").join() === (staged ? DIALOG_CODES.join() : ""), `${label}: lost earlier findings`);
    check(report.partial === busy, `${label}: expected partial=${busy}, got ${report.partial}`);
  }, { runs: 1, seed: 822 });
}, { timeout: 30_000 });

bugTest("NAV-23", async () => {
  for (const scenario of ["staged", "quiet", "busy"] as const) {
    await forAll({ gen: () => scenario }, async mode => {
      const report = await reportForHtml(doc("button{min-height:44px;min-width:44px}", `
        <template id="first">${dialogB.replaceAll("bd", "early").replace('id="tb"', 'id="trigger-early"')}</template>
        <template id="late">${dialogB}</template>
        ${mode === "busy" ? '<div aria-busy="true"></div>' : ""}
        <script>
          const main = document.querySelector("main");
          let ticks = 0;
          async function tick() {
            await null;
            await Promise.resolve();
            const reply = await fetch(${mode !== "staged"} && ticks === 2 ? "/pending-get" : "/poll-body");
            await reply.text();
            ticks++;
            if (${mode === "staged"} && ticks === 2) main.append(first.content.cloneNode(true));
            if (${mode === "staged"} && ticks === 3) main.append(late.content.cloneNode(true));
            else setTimeout(tick, 240);
          }
          setTimeout(tick, 240);
        </script>`), { viewports: ["1280x800"], timeoutBudgetMs: 3000 });
      for (const id of ["early", "bd"]) {
        const codes = codesOn(report.violations, id);
        check(codes.join() === (mode === "staged" ? DIALOG_CODES.join() : ""),
          `${mode} #${id}: partial=${report.partial}, findings=${codes}`);
      }
      check(report.partial === (mode === "busy"), `${mode}: partial=${report.partial}`);
    }, { runs: 1, seed: 823 });
  }
}, { timeout: 30_000 });

bugTest("NAV-24", async () => {
  for (const count of [1, 2]) await forAll({ gen: () => count }, async clones => {
    const report = await reportForHtml(doc("button{min-height:44px;min-width:44px}", `
      <template id="late">${dialogB}</template>
      <script>
        setTimeout(async () => {
          let reply = await fetch("/poll-body");
          for (let i = 0; i < ${clones}; i++) reply = reply.clone();
          await reply.text();
          document.querySelector("main").append(late.content.cloneNode(true));
        }, 420);
      </script>`), { viewports: ["1280x800"] });
    const codes = codesOn(report.violations, "bd");
    check(codes.join() === DIALOG_CODES.join(),
      `${clones} clone(s): partial=${report.partial}, findings=${codes}`);
    check(!report.partial, "the clone read completed and the dialog was inspected");
  }, { runs: 1, seed: 824 });
}, { timeout: 30_000 });

test("an independent GET in an untracked task due on the same tick does not inherit timer origin", async () => {
  const emptyBody = `<script>
    function tick() { setTimeout(tick, 300); }
    setTimeout(tick, 300);
    setTimeout(() => { void fetch("/pending-get"); }, "300");
  </script>`;
  const emptyReport = await reportForHtml(doc("", emptyBody), { viewports: ["1280x800"] });
  expect(emptyReport.partial).toBe(true);

  const dialogBody = `<template id="late">${dialogB}</template>
    <script>
      let n = 0;
      function tick() {
        if (++n === 3) document.querySelector("main").append(late.content.cloneNode(true));
        else setTimeout(tick, 300);
      }
      setTimeout(tick, 300);
      setTimeout(() => { void fetch("/pending-get"); }, "300");
    </script>`;
  const dialogReport = await reportForHtml(doc("button{min-height:44px;min-width:44px}", dialogBody), { viewports: ["1280x800"], timeoutBudgetMs: 3000 });
  expect(codesOn(dialogReport.violations, "bd")).toEqual(DIALOG_CODES);
  expect(dialogReport.partial).toBe(false);
}, { timeout: 30_000 });

test("a long timer still leaves startup incomplete when the page advertises busy", async () => {
  const body = `<div aria-busy="true"></div><script>setTimeout(() => {}, 60000)</script>`;
  const report = await reportForHtml(doc("", body), { viewports: ["1280x800"] });
  expect(report.partial).toBe(true);
});

test("polling can finish tab setup within the observation budget", async () => {
  const body = `<div id="tabs" role="tablist"><button role="tab" aria-selected="true">First</button><button role="tab" aria-selected="false">Second</button></div>
    <script>
      let ticks = 0;
      const tick = () => {
        if (++ticks === 3) tabs.onkeydown = event => {
          if (event.key === 'ArrowRight') tabs.querySelectorAll('[role=tab]').forEach(tab => {
            tab.setAttribute('aria-selected', String(tab.getAttribute('aria-selected') !== 'true'));
          });
        };
        setTimeout(tick, 240);
      };
      setTimeout(tick, 240);
    </script>`;
  const report = await reportForHtml(doc("button{min-height:44px;min-width:44px}", body), { viewports: ["1280x800"] });
  expect(report.partial).toBe(false);
  expect(report.violations.filter(v => v.code === "KEYBOARD_NAV_BROKEN")).toEqual([]);
}, { timeout: 30_000 });

test("an intentionally disabled dialog trigger does not make verification incomplete", async () => {
  const body = `<button disabled aria-haspopup="dialog" aria-controls="bd">Unavailable</button>${dialogPanel("bd", 240)}`;
  const report = await reportForHtml(doc("", body), { viewports: ["1280x800"] });
  expect(report.partial).toBe(false);
  expect(codesOn(report.violations, "bd")).toEqual([]);
});

test("startup with no discoverable widgets and an unresolved GET is incomplete", async () => {
  const report = await reportForHtml(doc("", `<script>fetch('/pending-get')</script>`), { viewports: ["1280x800"] });
  expect(report.partial).toBe(true);
  expect(report.summary.widgetsDiscovered).toBe(0);
  expect(report.violations).toEqual([]);
});

test("startup discovery can follow a slow GET without a timer or busy attribute", async () => {
  const append = `<template id="late">${anonymousDialog}</template><script>
    fetch("/tab-setup?delay=780").then(() => document.querySelector("main").append(late.content.cloneNode(true)));
  </script>`;
  const report = await reportForHtml(doc("button{min-height:44px;min-width:44px}", append + dialogPanel("bd", 240).replace("left:200px", "left:24px")));
  expect(codesOn(report.violations, "bd")).toEqual(DIALOG_CODES);
  expect(report.partial).toBe(false);
}, { timeout: 30_000 });

test("slow keyboard setup and a late dialog share the default budget with a long-poll", async () => {
  const tabs = '<div role="tablist"><button role="tab" aria-selected="true">One</button><button role="tab" aria-selected="false">Two</button></div>';
  const init = `<div id="mount">${anonymousTwin}</div><template id="late">${anonymousDialog}</template><script>
    fetch("/pending-get");
    setTimeout(() => mount.prepend(late.content.cloneNode(true)), 800);
    fetch("/tab-setup?delay=800").then(() => { document.querySelector('[role=tablist]').onkeydown = e => {
      if (e.key === 'ArrowRight') for (const tab of document.querySelectorAll('[role=tab]')) {
        tab.setAttribute('aria-selected', String(tab.getAttribute('aria-selected') !== 'true'));
      }
    }; });
  </script>`;
  const report = await reportForHtml(doc("button{min-height:44px;min-width:44px}",
    cleanDialog + triggerA("location.assign('/away')") + tabs + init + dialogPanel("bd", 240)));
  expect(report.violations.some(v => v.code === "KEYBOARD_NAV_BROKEN")).toBe(false);
  for (const code of DIALOG_CODES) {
    const hit = report.violations.find(v => v.code === code && v.target.selector === "#bd");
    expect(hit?.viewport.split(",").sort()).toEqual(["1280x800", "375x812"]);
  }
  expect(report.partialReasons ?? []).toEqual([]);
  expect(report.partial).toBe(false);
}, { timeout: 30_000 });

const shortLivedDialog = (opener: string, extra = "") => doc("button{min-height:44px;min-width:44px}",
  opener + '<button type="button">Outside</button>' + dialogPanel("bd", 240).replace("left:200px", "left:24px") + extra);

test("removing the opener during activation or Tab leaves the same broken dialog testable", async () => {
  for (const [when, linked] of [["click", true], ["click", false], ["keydown", true], ["keydown", false]] as const) {
    const open = linked ? anonymousDialog.replace('class="twin"', 'class="twin" aria-controls="bd"') : anonymousDialog;
    const script = `<script>document.addEventListener("${when}", e => {
      if (e.type === "click" || e.key === "Tab" && !bd.hidden) document.querySelector(".twin")?.remove();
    })</script>`;
    const report = await reportForHtml(shortLivedDialog(open, script));
    const detail = JSON.stringify({ when, linked, reasons: report.partialReasons, codes: codesOn(report.violations, "bd") });
    expect(report.partial, detail).toBe(false);
    expect(codesOn(report.violations, "bd"), detail).toEqual(DIALOG_CODES);
    for (const hit of report.violations.filter(v => v.target.selector === "#bd")) {
      expect(hit.viewport.split(",").sort(), detail).toEqual(["1280x800", "375x812"]);
    }
  }
}, 30_000);

test("a detached opener cannot borrow a different open dialog", async () => {
  const elsewhere = '<div role="dialog" aria-modal="true" id="elsewhere" data-open>Different dialog</div>';
  for (const [link, action] of [
    ['aria-controls="bd"', ""],
    ['aria-controls="elsewhere"', ""],
    ["", ""],
    ["", "bd.hidden=false; elsewhere.hidden=false;"],
  ]) {
    const opener = `<button type="button" aria-haspopup="dialog" ${link} onclick="${action} this.remove()">Open</button>`;
    const report = await reportForHtml(shortLivedDialog(opener, action ? elsewhere.replace("<div", "<div hidden") : elsewhere));
    expect(report.violations.filter(v => DIALOG_CODES.includes(v.code))).toEqual([]);
    expect(report.partialReasons ?? []).toContain("widget-unavailable");
  }
}, 15_000);

test("a dialog opener lost while the page settles cannot yield a clean report", async () => {
  const load = `<script>
    fetch('/tab-setup?delay=400');
    requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector('.twin').remove()));
  </script>`;
  for (const state of ["", "hidden", "disabled", "data-kiku-ignore"]) {
    const html = shortLivedDialog(anonymousDialog.replace("<button", "<button " + state), load);
    const report = await reportForHtml(html, { viewports: ["375x812"] });
    expect(report.partial, state).toBe(state === "");
    if (!state) expect(report.partialReasons ?? []).toContain("widget-unavailable");
    expect(codesOn(report.violations, "bd")).toEqual([]);
  }
}, 15_000);

test("a startup replacement must retain the same declared dialog", async () => {
  const opener = anonymousDialog.replace('class="twin"', 'class="twin" id="launch" aria-controls="bd"');
  for (const change of ["replace", "hide", "retarget"]) {
    const html = shortLivedDialog(opener, `<script>
      fetch('/tab-setup?delay=350');
      requestAnimationFrame(() => {
        const next = launch.cloneNode(true);
        if ("${change}" === "hide") { launch.hidden = true; return; }
        if ("${change}" === "retarget") next.setAttribute('aria-controls', 'other');
        launch.replaceWith(next);
      });
    </script>`);
    const result = await reportForHtml(html, { viewports: ["375x812"] });
    expect(result.partialReasons ?? [], change).toEqual(change === "replace" ? [] : ["widget-unavailable"]);
    if (change === "replace") expect(codesOn(result.violations, "bd")).toEqual(DIALOG_CODES);
  }
}, 15_000);

bugTest("NAV-13", async () => {
  await forAll({ gen: rng => rng.int(360, 440) }, async delay => {
    const remove = `<script>setTimeout(() => document.querySelector(".twin").remove(), ${delay})</script>`;
    const report = await reportForHtml(doc("button{min-height:44px;min-width:44px}",
      anonymousDialog + dialogPanel("bd", 240).replace("left:200px", "left:24px") + remove));
    check(!report.partial && DIALOG_CODES.every(code => report.violations.some(v =>
      v.code === code && v.target.selector === "#bd" && ["1280x800", "375x812"].every(size => v.viewport.includes(size)))),
      `transient trigger: partial=${report.partial}, findings=${codesOn(report.violations, "bd")}`);
  }, { runs: 2, seed: 813 });
}, { timeout: 60_000 });

bugTest("NAV-12", async () => {
  await forAll({ gen: rng => rng.int(720, 790) }, async delay => {
    // The server returns a different widget on a separate request for the same URL.
    for (const primaryAddsGoodTwin of [false, true]) {
      let visits = 0;
      const report = await reportForHtml(() => {
        const late = ++visits <= 2 ? (primaryAddsGoodTwin ? anonymousTwin : "") : anonymousDialog;
        const body = `<div id="group">${anonymousTwin}</div><template id="late">${late}</template>
          <script>setTimeout(() => group.prepend(late.content.cloneNode(true)), ${delay})</script>`;
        return doc("button{min-height:44px;min-width:44px}", body + dialogPanel("bd", 240));
      });
      check(!report.partial && !report.violations.some(v => v.target.selector === "#bd"),
        `primary adds good twin=${primaryAddsGoodTwin}, observations=${codesOn(report.violations, "bd")}, partial=${report.partial}`);
    }
  }, { runs: 1, seed: 812 });
}, { timeout: 60_000 });

test("a late anonymous button is matched by its actual insertion when the two documents order it differently", async () => {
  let visits = 0;
  const report = await reportForHtml(() => {
    const insert = ++visits <= 2 ? "append" : "prepend";
    const body = `<div id="mount">${anonymousTwin}</div><template id="late">${anonymousDialog}</template>
      <script>setTimeout(() => mount.${insert}(late.content.cloneNode(true)), 780)</script>`;
    return doc("button{min-height:44px;min-width:44px}", body + dialogPanel("bd", 240).replace("left:200px", "left:24px"));
  });
  expect(codesOn(report.violations, "bd")).toEqual(DIALOG_CODES);
  expect(report.partial).toBe(false);
});

test("a late startup timer does not turn buttons created by a probe click into initial widgets", async () => {
  const open = `<button id="early" aria-haspopup="dialog" onclick="this.after(late.content.cloneNode(true))">Open</button>`;
  const body = open + `<template id="late">${anonymousDialog}</template><script>setTimeout(() => {}, 750)</script>` + dialogPanel("bd", 240);
  const report = await reportForHtml(doc("", body));
  expect(codesOn(report.violations, "bd")).toEqual([]);
});

test("a surviving anonymous trigger is still checked when its sibling never returns", async () => {
  const link = triggerA("location.assign('/elsewhere')");
  let loads = 0;
  const report = await reportForHtml(() => doc("button{min-height:44px;min-width:44px}",
    link + anonymousDialog + (++loads === 1 ? anonymousTwin : "") + dialogPanel("bd", 100)
  ), { viewports: ["1280x800"] });
  expect(codesOn(report.violations, "bd")).toEqual(DIALOG_CODES);
  expect(report.partial).toBe(true);
});

bugTest("NAV-08", async () => {
  await forAll({ gen: rng => rng.bool() ? ["first", "second"] : ["one", "two", "three"] }, async groups => {
    let body = '<div aria-busy="true"></div>';
    for (const group of groups) {
      const sibling = `<button class="${group}" aria-haspopup="dialog">Open</button>`;
      body += `<button class="nav-${group}" aria-haspopup="dialog" onclick="location.assign('/away')">Leave</button>`;
      body += sibling + `<script>if (!sessionStorage.visited) document.write(${JSON.stringify(sibling)});</script>`;
    }
    const modal = `<button id="real" aria-haspopup="dialog" aria-controls="bd" onclick="${openDialog("bd")}">Open dialog</button>`;
    const report = await reportForHtml(doc("button{min-height:44px;min-width:44px}", body +
      '<script>sessionStorage.visited="1"</script>' + modal + dialogPanel("bd", 180)));
    check(report.partial, "incomplete anonymous group was treated as complete");
    for (const code of DIALOG_CODES) {
      const hit = report.violations.find(v => v.code === code && v.target.selector === "#bd");
      check(hit?.viewport.split(",").sort().join() === "1280x800,375x812", `lost ${code} on the later dialog: ${hit?.viewport}`);
    }
  }, { runs: 2, seed: 808 });
}, { timeout: 60_000 });

test("recovery discovers a previously visible dialog rendered asynchronously on return", async () => {
  let loads = 0;
  const link = triggerA("location.assign('/elsewhere')");
  const late = `<div id="mount" aria-busy="true"></div><template id="content">${dialogB}</template>
    <script>setTimeout(() => {
      const mount = document.querySelector("#mount");
      mount.replaceChildren(document.querySelector("#content").content.cloneNode(true));
      mount.removeAttribute("aria-busy");
    }, 150)</script>`;
  const vs = await verifyHtml(() => doc("", link + (++loads === 1 ? dialogB : late)));
  expect(codesOn(vs, "bd")).toEqual(DIALOG_CODES);
});

// LIVE-05: navigating after changing the page must not hide the next dialog, including on fragment URLs.
const SELF_NAV = {
  href: (fx: string) => `<button type="button" class="na" aria-haspopup="dialog" style="min-height:44px" onclick="${fx}location.href='/elsewhere'">A</button>`,
  assign: (fx: string) => `<button type="button" class="na" aria-haspopup="dialog" style="min-height:44px" onclick="${fx}location.assign('/elsewhere?q=1')">A</button>`,
  replace: (fx: string) => `<button type="button" class="na" aria-haspopup="dialog" style="min-height:44px" onclick="${fx}location.replace('/elsewhere')">A</button>`,
  reload: (fx: string) => `<button type="button" class="na" aria-haspopup="dialog" style="min-height:44px" onclick="${fx}location.reload()">A</button>`,
  link: (fx: string) => `<a class="na" href="/elsewhere" aria-haspopup="dialog" onclick="${fx}">A</a>`,
  "form-get": (fx: string) => `<form method="get" action="/elsewhere"><input type="hidden" name="q" value="1"><button class="na" aria-haspopup="dialog" style="min-height:44px" onclick="${fx}">A</button></form>`,
} as const;
type SelfNav = keyof typeof SELF_NAV;
const SELF_NAVS = Object.keys(SELF_NAV) as SelfNav[];
interface FreshCase { form: UrlForm; nav: SelfNav; effect: "remove" | "veil"; aFirst: boolean }
bugTest(
  "LIVE-05",
  async () => {
    const solo = new Map<UrlForm, any[]>();
    let run5 = 0;
    await forAll(
      {
        // run i draws navigation kind i and URL form i, so 8 runs cover every one of each; the effect is random
        gen: (rng): FreshCase => {
          const i = run5++;
          return { form: URL_FORMS[i % URL_FORMS.length]!, nav: SELF_NAVS[i % SELF_NAVS.length]!, effect: rng.pick(["remove", "veil"] as const), aFirst: i % 4 !== 3 };
        },
      },
      async ({ form, nav, effect, aFirst }) => {
        if (!solo.has(form)) solo.set(form, await verifyHtml(doc("", dialogB), {}, form));
        control(codesOn(solo.get(form)!, "bd").join() === DIALOG_CODES.join(), `#bd alone at a ${form} URL reports ${codesOn(solo.get(form)!, "bd")}`);
        const fx = effect === "remove" ? "document.getElementById('bd').remove();" : veilJs;
        const vs = await verifyHtml(page2(SELF_NAV[nav](fx), aFirst), {}, form);
        check(codesOn(vs, "bd").join() === DIALOG_CODES.join(), `#bd reports [${codesOn(vs, "bd")}] after a trigger that ${effect === "remove" ? "removes it" : "shows a veil"} and navigates (${nav})`);
      },
      { runs: 8, seed: 505 }
    );
  },
  { timeout: 240_000 }
);

// LIVE-06: A opens its own broken dialog #ad on click, and its click starts a navigation that leaves the document in
// place, so A's dialog is open and must be inspected like any trigger's.
const STAYS = {
  mailto: () => `<a id="ta" href="mailto:someone@example.com" aria-haspopup="dialog" aria-controls="ad" aria-expanded="false" onclick="${openDialog("ad")}">mail</a>`,
  tel: () => `<a id="ta" href="tel:+10000000000" aria-haspopup="dialog" aria-controls="ad" aria-expanded="false" onclick="${openDialog("ad")}">call</a>`,
  download: () => `<a id="ta" href="/file.bin" download aria-haspopup="dialog" aria-controls="ad" aria-expanded="false" onclick="${openDialog("ad")}">download</a>`,
  attachment: () => `<a id="ta" href="/attachment" aria-haspopup="dialog" aria-controls="ad" aria-expanded="false" onclick="${openDialog("ad")}">export</a>`,
  "no-content": () => `<a id="ta" href="/no-content" aria-haspopup="dialog" aria-controls="ad" aria-expanded="false" onclick="${openDialog("ad")}">ping</a>`,
  "form-post": () => `<form method="post" action="/submit"><button id="ta" aria-haspopup="dialog" aria-controls="ad" aria-expanded="false" style="min-height:44px" onclick="${openDialog("ad")}">save</button></form>`,
  "page-cancels": () => `<a id="ta" href="/cancelled" aria-haspopup="dialog" aria-controls="ad" aria-expanded="false" onclick="${openDialog("ad")}">cancel</a>`,
  // types Chromium downloads without a Content-Disposition header
  octet: () => `<a id="ta" href="/octet" aria-haspopup="dialog" aria-controls="ad" aria-expanded="false" onclick="${openDialog("ad")}">binary</a>`,
  tiff: () => `<a id="ta" href="/scan.tiff" aria-haspopup="dialog" aria-controls="ad" aria-expanded="false" onclick="${openDialog("ad")}">scan</a>`,
} as const;
type Stays = keyof typeof STAYS;
const CANCELS = `<script>navigation.addEventListener("navigate", function (e) { if (e.destination.url.indexOf("/cancelled") >= 0) e.preventDefault(); });</script>`;
bugTest(
  "LIVE-06",
  async () => {
    // control on the same tree: the same two dialogs behind triggers that do not navigate are both reported
    const plain = await verifyHtml(page2(`<button type="button" id="ta" aria-haspopup="dialog" aria-controls="ad" aria-expanded="false" style="min-height:44px" onclick="${openDialog("ad")}">plain</button>${dialogPanel("ad", 300)}`, true));
    control(codesOn(plain, "ad").join() === DIALOG_CODES.join() && codesOn(plain, "bd").join() === DIALOG_CODES.join(), `plain page reports #ad [${codesOn(plain, "ad")}] #bd [${codesOn(plain, "bd")}]`);
    let run6 = 0;
    await forAll(
      // run i draws kind i, so every kind runs once; the order and the URL form are random
      { gen: (rng) => ({ kind: (Object.keys(STAYS) as Stays[])[run6++ % Object.keys(STAYS).length]!, aFirst: rng.bool(), form: rng.pick(URL_FORMS) }) },
      async ({ kind, aFirst, form }) => {
        const vs = await verifyHtml(page2(STAYS[kind]() + dialogPanel("ad", 300), aFirst, kind === "page-cancels" ? CANCELS : ""), {}, form);
        check(codesOn(vs, "ad").join() === DIALOG_CODES.join(), `${kind} trigger's dialog #ad reports [${codesOn(vs, "ad")}]`);
        check(codesOn(vs, "bd").join() === DIALOG_CODES.join(), `#bd reports [${codesOn(vs, "bd")}] next to a ${kind} trigger`);
      },
      { runs: Object.keys(STAYS).length, seed: 606 }
    );
  },
  { timeout: 240_000 }
);

// LIVE-07: A's navigation lands later. "timer": A's click shows the veil (or not) and navigates after `delay` ms.
// "armed": A's click arms the page, and the next click anywhere (B's) shows the veil and navigates from a timer, so it
// lands while B is probed. Whatever lands when, the page's findings must equal those of the page without A.
const LATER_NAV = { href: "location.href='/elsewhere'", reload: "location.reload()", assign: "location.assign('/elsewhere')", blank: "location.href='about:blank'" } as const;
type LaterNav = keyof typeof LATER_NAV;
const LATER_NAVS = Object.keys(LATER_NAV) as LaterNav[];
interface LaterCase { form: UrlForm; mode: "timer" | "armed"; nav: LaterNav; veil: boolean; delay: number; aFirst: boolean }
const laterTrigger = ({ mode, nav, veil, delay }: LaterCase) => {
  const later = `${veil ? veilJs : ""}setTimeout(function(){${LATER_NAV[nav]}},${delay});`;
  const js = mode === "timer" ? later : `document.addEventListener('click',function f(){document.removeEventListener('click',f,true);${later}},true);`;
  return `<button type="button" id="na" aria-haspopup="dialog" style="min-height:44px;padding:0 12px" onclick="${js}">A</button>`;
};
bugTest(
  "LIVE-07",
  async () => {
    const without = new Map<UrlForm, string[]>();
    let run7 = 0;
    await forAll(
      {
        // run i: timer or armed in turn, each navigation kind twice, a veil on two runs in three, delay 0/30/150 in turn;
        // the URL form is random
        gen: (rng): LaterCase => {
          const i = run7++;
          return { form: rng.pick(URL_FORMS), mode: i % 2 === 0 ? "timer" : "armed", nav: LATER_NAVS[(i >> 1) % LATER_NAVS.length]!, veil: i % 3 !== 2, delay: [0, 30, 150][i % 3]!, aFirst: i % 4 !== 3 };
        },
      },
      async (c) => {
        if (!without.has(c.form)) {
          const solo = await verifyHtml(doc("", dialogB), {}, c.form);
          control(codesOn(solo, "bd").join() === DIALOG_CODES.join(), `#bd alone at a ${c.form} URL reports [${codesOn(solo, "bd")}]`);
          without.set(c.form, errorsOf(solo));
        }
        const want = without.get(c.form)!;
        const got = errorsOf(await mustNotThrow("verify()", () => verifyHtml(page2(laterTrigger(c), c.aFirst), {}, c.form)));
        check(got.join("|") === want.join("|"), `errors [${got.join(", ")}], without the navigating trigger [${want.join(", ")}]`);
      },
      { runs: 8, seed: 707 }
    );
  },
  { timeout: 300_000 }
);

// BUG-15: text that overflows a box with overflow: visible is not TEXT_OVERFLOW_CLIP.
bugTest(
  "BUG-15",
  () =>
    forAll(
      {
        gen: (rng) => Array.from({ length: 5 }, () => ({ w: rng.int(40, 160), h: rng.int(12, 40), words: rng.int(6, 20), nowrap: rng.bool(), axis: rng.pick(["overflow", "overflow-x", "overflow-y"] as const) })),
        shrink: singles,
      },
      async (cases) => {
        const box = (id: string, c: (typeof cases)[number], ov: string) =>
          `<div style="margin:0 0 80px"><div id="${id}" style="width:${c.w}px;height:${c.h}px;${c.axis}:${ov};${c.nowrap ? "white-space:nowrap;" : ""}font-size:16px">${"overflowing words ".repeat(c.words)}</div></div>`;
        const body = cases.map((c, i) => box(`c${i}`, c, "visible")).join("") + box("ctl", { ...cases[0]!, axis: "overflow" }, "hidden");
        const vs = await verifyHtml(doc("", body));
        if (!hits(vs, "TEXT_OVERFLOW_CLIP", "ctl")) throw new Error("control overflow:hidden box not reported");
        cases.forEach((c, i) => check(!hits(vs, "TEXT_OVERFLOW_CLIP", `c${i}`), `overflow:visible box reported: ${JSON.stringify(c)}`));
      },
      { ...BROWSER, seed: 1515 }
    ),
  { timeout: 120_000 }
);

// BUG-16: clipped text inside an aria-hidden="true" subtree is not TEXT_OVERFLOW_CLIP.
bugTest(
  "BUG-16",
  () =>
    forAll(
      { gen: (rng) => Array.from({ length: 5 }, () => ({ w: rng.int(40, 120), depth: rng.int(0, 2), words: rng.int(4, 12) })), shrink: singles },
      async (cases) => {
        const clipped = (id: string, c: (typeof cases)[number]) => `<div id="${id}" style="width:${c.w}px;height:20px;overflow:hidden;white-space:nowrap;font-size:16px">${"ticker ¥12,000 ".repeat(c.words)}</div>`;
        const body = cases
          .map((c, i) => {
            if (c.depth === 0) return clipped(`c${i}`, c).replace("<div ", '<div aria-hidden="true" ');
            let inner = clipped(`c${i}`, c);
            for (let d = 0; d < c.depth; d++) inner = `<div${d === c.depth - 1 ? ' aria-hidden="true"' : ""}>${inner}</div>`;
            return `<div style="margin-bottom:40px">${inner}</div>`;
          })
          .join("") + clipped("ctl", cases[0]!);
        const vs = await verifyHtml(doc("", body));
        if (!hits(vs, "TEXT_OVERFLOW_CLIP", "ctl")) throw new Error("control clipped text without aria-hidden not reported");
        cases.forEach((c, i) => check(!hits(vs, "TEXT_OVERFLOW_CLIP", `c${i}`), `aria-hidden clipped text reported: ${JSON.stringify(c)}`));
      },
      { ...BROWSER, seed: 1616 }
    ),
  { timeout: 120_000 }
);

// BUG-17: a <summary> inside a closed outer <details> is not visible, so it is never checked for contrast.
bugTest(
  "BUG-17",
  () =>
    forAll(
      { gen: (rng) => Array.from({ length: 6 }, () => Array.from({ length: rng.int(2, 3) }, () => rng.bool())), shrink: singles },
      async (chains) => {
        // chain[k] = open flag of the k-th <details>, outermost first; the low-contrast text is the innermost <summary>.
        // Only the initial state counts: the oracle legitimately reports it again after clicking a disclosure open.
        const body = chains
          .map((open, i) => {
            let inner = `<summary id="c${i}" style="color:#bbbbbb">nested summary ${i}</summary><p>body</p>`;
            for (let k = open.length - 1; k >= 0; k--) {
              inner = `<details${open[k] ? " open" : ""}>${k === open.length - 1 ? inner : `<summary>outer ${i}.${k}</summary><div>${inner}</div>`}</details>`;
            }
            return inner;
          })
          .join("");
        const vs = await verifyHtml(doc("", body + `<p id="ctl" style="color:#bbbbbb">control</p>`));
        if (!hits(vs, "COMPUTED_CONTRAST_FAIL", "ctl")) throw new Error("control low-contrast text not reported");
        chains.forEach((open, i) => {
          const visible = open.slice(0, -1).every(Boolean);
          check(hits(vs, "COMPUTED_CONTRAST_FAIL", `c${i}`, true) === visible, `summary under details chain ${JSON.stringify(open)}: visible=${visible} but reported=${!visible}`);
        });
      },
      { ...BROWSER, seed: 1717 }
    ),
  { timeout: 120_000 }
);

// ---------------------------------------------------------------------------
// 285086a: static-check and theme-CSS fixes (pre-fix tree ed98b71)
// ---------------------------------------------------------------------------
function diagsFor(contract: unknown, jsx: string, code: string): string[] {
  const src = `declare function cn(...a: unknown[]): string;\ndeclare function buttonVariants(o: Record<string, string>): string;\ndeclare const styles: Record<string, string>;\nexport function C({ className, style, ok }: { className: string; style: Record<string, string>; ok: boolean }) { return (${jsx}); }`;
  return staticDiags(contract, src, code);
}
async function contractFromThemeCss(css: string): Promise<any> {
  const dir = mkdtempSync(join(tmpdir(), "kiku-bugreg-"));
  try {
    writeFileSync(join(dir, "theme.css"), css);
    return await fn("parseContractBoundary")({ themeCssPath: join(dir, "theme.css") });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const LAYOUT_ON_INLINE = ["justify-between", "justify-center", "items-center", "gap-2", "gap-4"];

bugTest("BUG-22", async () => {
  const contract = await minimalContract();
  const opaque = ['buttonVariants({ variant: "outline" })', "className", "styles.button", 'styles["button"]'];
  await forAll(
    { gen: (rng) => ({ src: rng.pick(opaque), layout: rng.pick(LAYOUT_ON_INLINE), tag: rng.pick(["a", "span", "label"]) }) },
    ({ src, layout, tag }) => {
      const el = (cls: string) => `<div className="block"><${tag} className={${cls}}>x</${tag}></div>`;
      control(diagsFor(contract, el(`cn("${layout}")`), "INVALID_CSS_INERT_PROP").length > 0, `control: ${layout} on a plain <${tag}> is not reported`);
      const d = diagsFor(contract, el(`cn(${src}, "${layout}")`), "INVALID_CSS_INERT_PROP");
      check(d.length === 0, `cn(${src}, "${layout}") on <${tag}> reported: ${d[0]}`);
    },
    { runs: 40, seed: 2222 }
  );
});

bugTest("BUG-23", async () => {
  const contract: any = await minimalContract();
  const styles = ["style", "{ ...style }", '{ ...style, color: "red" }'];
  await forAll(
    { gen: (rng) => ({ style: rng.pick(styles), cls: rng.bool() ? `layer-${rng.pick(contract.layers.order as string[])}` : rng.pick(["z-10", "z-50", "top-0", "inset-0"]) }) },
    ({ style, cls }) => {
      control(diagsFor(contract, `<div className="block"><div className="${cls}">x</div></div>`, "INVALID_CSS_INERT_PROP").length > 0, `control: ${cls} without style is not reported`);
      const d = diagsFor(contract, `<div className="block"><div style={${style}} className="${cls}">x</div></div>`, "INVALID_CSS_INERT_PROP");
      check(d.length === 0, `style={${style}} + ${cls} reported: ${d[0]}`);
    },
    { runs: 40, seed: 2323 }
  );
});

bugTest("BUG-24", async () => {
  const contract = await minimalContract();
  await forAll(
    { gen: (rng) => ({ n: rng.int(1, 6), sizing: rng.pick(["w-24", "h-6", "mt-1", "mb-2", "my-1", "w-8", "h-11"]) }) },
    ({ n, sizing }) => {
      control(diagsFor(contract, `<div className="block"><span className="${sizing}">x</span></div>`, "INVALID_CSS_INERT_PROP").length > 0, `control: ${sizing} on inline <span> is not reported`);
      const d = diagsFor(contract, `<div className="block"><span className="line-clamp-${n} ${sizing}">x</span></div>`, "INVALID_CSS_INERT_PROP");
      check(d.length === 0, `line-clamp-${n} ${sizing} on <span> reported: ${d[0]}`);
    },
    { runs: 40, seed: 2424 }
  );
});

bugTest("BUG-25", async () => {
  const contract = await minimalContract();
  const vals = ["normal", "center", "start", "end", "between", "around", "evenly", "baseline", "stretch"];
  await forAll(
    { gen: (rng) => ({ v: rng.pick(vals), tag: rng.pick(["div", "summary", "section", "p"]) }) },
    ({ v, tag }) => {
      control(diagsFor(contract, `<div className="block"><${tag} className="justify-center">x</${tag}></div>`, "INVALID_CSS_INERT_PROP").length > 0, `control: justify-center on block <${tag}> is not reported`);
      const d = diagsFor(contract, `<div className="block"><${tag} className="content-${v}">x</${tag}></div>`, "INVALID_CSS_INERT_PROP");
      check(d.length === 0, `content-${v} on block <${tag}> reported: ${d[0]}`);
    },
    { runs: 40, seed: 2525 }
  );
});

bugTest("BUG-26", async () => {
  await forAll(
    { gen: (rng) => ({ name: `t${rng.ident(2, 6)}`, px: rng.int(10, 48), color: rng.pick(["text-ink-primary", "text-gray-400", "text-white"]) }) },
    async ({ name, px, color }) => {
      const contract = await contractFromThemeCss(`@theme { --text-${name}: ${px}px; --color-surface-canvas: #ffffff; --color-ink-primary: #111111; }`);
      control(diagsFor(contract, `<p className="text-red-500 text-blue-500">x</p>`, "CONFLICTING_UTILITY").length > 0, "two text colors are not CONFLICTING_UTILITY");
      const d = diagsFor(contract, `<p className="text-${name} ${color}">x</p>`, "CONFLICTING_UTILITY");
      check(d.length === 0, `typeScale text-${name} with ${color} reported: ${d[0]}`);
    },
    { runs: 25, seed: 2626 }
  );
});

bugTest("BUG-27", async () => {
  const MODS = ["inline", "static", "reference", "default"];
  await forAll(
    {
      gen: (rng) => ({ mods: Array.from({ length: rng.int(1, 3) }, () => rng.pick(MODS)), name: `t${rng.ident(2, 6)}`, px: rng.int(10, 48) }),
      shrink: (v) => (v.mods.length > 1 ? v.mods.map((m) => ({ ...v, mods: [m] })) : []),
    },
    async ({ mods, name, px }) => {
      const c = await contractFromThemeCss(`@theme { --text-ctl: 13px; }\n@theme ${mods.join(" ")} { --text-${name}: ${px}px; }`);
      control(c.visual.typeScale["ctl"]?.fontSizePx === 13, "plain @theme block not parsed"); // fixture is valid on this tree
      check(c.visual.typeScale[name]?.fontSizePx === px, `@theme ${mods.join(" ")} { --text-${name}: ${px}px } -> ${JSON.stringify(c.visual.typeScale[name])}`);
    },
    { runs: 25, seed: 2727 }
  );
});

bugTest("BUG-28", async () => {
  await forAll(
    { gen: (rng) => ({ name: `t${rng.ident(2, 6)}`, px: rng.int(10, 48), sub: rng.pick(["line-height", "letter-spacing", "font-weight"]) }) },
    async ({ name, px, sub }) => {
      const c = await contractFromThemeCss(`@theme { --text-${name}: ${px}px; --text-${name}--${sub}: 1.5; }`);
      check(c.visual.typeScale[name]?.fontSizePx === px, `--text-${name} lost`);
      check(c.visual.typeScale[`${name}--${sub}`] === undefined, `--text-${name}--${sub} became a type scale entry`);
    },
    { runs: 25, seed: 2828 }
  );
});

bugTest("BUG-29", async () => {
  await forAll(
    { gen: (rng) => ({ hex: `#${rng.int(0xe0, 0xff).toString(16)}${rng.int(0xe0, 0xff).toString(16)}${rng.int(0xe0, 0xff).toString(16)}`, palette: `p${rng.ident(2, 6)}`, selfRef: rng.bool(), selfFirst: rng.bool() }) },
    async ({ hex, palette, selfRef, selfFirst }) => {
      const selfBlock = selfRef ? "@theme inline reference { --color-background: var(--color-background); }\n" : "";
      const root = `:root { --${palette}: ${hex}; --color-background: var(--${palette}); --color-foreground: #111111; }\n`;
      const ctl = await contractFromThemeCss(`:root { --color-background: ${hex}; --color-foreground: #111111; }`);
      control(ctl.visual.surfaces["canvas"]?.["light"]?.raw === hex, "a concrete --color-background is not imported");
      const c = await mustNotThrow("parseContractBoundary with a var() color alias", () => contractFromThemeCss(selfFirst ? selfBlock + root : root + selfBlock));
      const got = c.visual.surfaces["canvas"]?.["light"]?.raw;
      check(got === hex, `--color-background: var(--${palette}) with --${palette}: ${hex} imported as ${got}`);
    },
    { runs: 30, seed: 2929 }
  );
});

// ---------------------------------------------------------------------------
// ed98b71: static-check false positives (pre-fix tree 3fee5a4). Each family: the generated snippet gets no
// diagnostic of `code`, and a control snippet on the same tree does.
// ---------------------------------------------------------------------------
function staticFamily(id: string, seed: number, code: string, gen: (rng: Rng) => { jsx: string; ctl: string }): void {
  bugTest(id, async () => {
    const contract = await minimalContract();
    await forAll(
      { gen },
      ({ jsx, ctl }) => {
        control(diagsFor(contract, ctl, code).length > 0, `${code} not reported for ${ctl}`);
        const d = diagsFor(contract, jsx, code);
        check(d.length === 0, `${jsx} -> ${d[0]}`);
      },
      { runs: 40, seed }
    );
  });
}
const INLINE_TAGS = ["span", "label", "a", "em", "strong", "small"];
const SIZING = ["w-4", "h-6", "mt-2", "mb-1", "w-24", "h-3"];
const wrap = (parent: string, tag: string, cls: string) => `<div className="${parent}"><${tag} className="${cls}">x</${tag}></div>`;

staticFamily("BUG-30", 3030, "INVALID_CSS_INERT_PROP", (rng) => {
  const [t, u] = [rng.pick(INLINE_TAGS), rng.pick(SIZING)];
  return { jsx: wrap(rng.pick(["flex", "inline-flex", "grid", "inline-grid"]), t, u), ctl: wrap("block", t, u) };
});
staticFamily("BUG-31", 3131, "CONFLICTING_UTILITY", (rng) => {
  const [a, b] = rng.pick([["block", "hidden"], ["flex", "hidden"], ["text-red-500", "text-blue-500"], ["p-2", "p-4"], ["bg-gray-900", "bg-white"]] as const);
  const form = rng.int(0, 3);
  const cls =
    form === 0 ? `{ok ? "${a}" : "${b}"}` : form === 1 ? `{\`m-1 \${ok ? "${a}" : "${b}"}\`}` : form === 2 ? `{cn("${a}", ok && "${b}")}` : `{cn({ "${a}": ok, "${b}": !ok })}`;
  return { jsx: `<div className=${cls}>x</div>`, ctl: `<div className="${a} ${b}">x</div>` };
});
staticFamily("BUG-32", 3232, "CONFLICTING_UTILITY", (rng) => {
  const color = rng.pick(["bg-gray-900", "bg-red-500", "bg-white"]);
  const other = rng.pick(["bg-cover", "bg-contain", "bg-auto", "bg-center", "bg-top", "bg-no-repeat", "bg-repeat-x", "bg-fixed", "bg-clip-text", "bg-origin-border", "bg-linear-to-r", "bg-radial-[at_50%]", "bg-blend-multiply"]);
  return { jsx: `<div className="${color} ${other}">x</div>`, ctl: `<div className="${color} bg-blue-500">x</div>` };
});
staticFamily("BUG-33", 3333, "CONFLICTING_UTILITY", (rng) => {
  const color = rng.pick(["text-gray-400", "text-white", "text-red-500"]);
  const other = rng.pick(["text-ellipsis", "text-clip", "text-5xl", "text-6xl", "text-7xl", "text-8xl", "text-9xl", `text-[${rng.int(8, 40)}px]`, "text-[clamp(1rem,2vw,2rem)]"]);
  return { jsx: `<p className="${color} ${other}">x</p>`, ctl: `<p className="${color} text-blue-500">x</p>` };
});
staticFamily("BUG-34", 3434, "CONFLICTING_UTILITY", (rng) => {
  const dirs = rng.shuffle(["tl", "tr", "bl", "br", "ss", "se", "es", "ee"]);
  const size = () => rng.pick(["sm", "md", "lg", "xl", "none"]);
  return { jsx: `<div className="rounded-${dirs[0]}-${size()} rounded-${dirs[1]}-${size()}">x</div>`, ctl: `<div className="rounded-${dirs[0]}-sm rounded-${dirs[0]}-lg">x</div>` };
});
staticFamily("BUG-35", 3535, "INVALID_CSS_INERT_PROP", (rng) => {
  const [child, mode, u, t] = [rng.pick(["article", "li", "section", "div"]), rng.pick(["flex", "grid"]), rng.pick(SIZING), rng.pick(INLINE_TAGS)];
  const sel = rng.bool() ? child : "*";
  const inner = `<${child}><${t} className="${u}">x</${t}></${child}>`;
  return { jsx: `<div className="[&>${sel}]:${mode}">${inner}</div>`, ctl: `<div className="block">${inner}</div>` };
});
staticFamily("BUG-36", 3636, "INVALID_CSS_INERT_PROP", (rng) => {
  const [t, u] = [rng.pick(INLINE_TAGS), rng.pick(["w-3", "h-3", "w-24", "h-6"])];
  return { jsx: wrap("relative", t, `${rng.pick(["absolute", "fixed", "float-left", "float-right"])} ${u}`), ctl: wrap("relative", t, u) };
});
staticFamily("BUG-37", 3737, "INVALID_CSS_INERT_PROP", (rng) => {
  const cls = rng.pick(["z-10", "z-50", "z-[5]", "layer-modal", "layer-popover"]);
  return { jsx: wrap(rng.pick(["flex", "grid", "inline-flex"]), "div", cls), ctl: wrap("block", "div", cls) };
});
staticFamily("BUG-38", 3838, "INVALID_CSS_INERT_PROP", (rng) => {
  const kind = rng.int(0, 2);
  if (kind === 0) {
    const [t, u] = [rng.pick(INLINE_TAGS), rng.pick(SIZING)];
    const v = rng.pick(["block", "flex", "grid", "inline-block"]);
    return { jsx: `<div className="block"><${t} style={{ display: "${v}" }} className="${u}">x</${t}></div>`, ctl: wrap("block", t, u) };
  }
  const cls = rng.pick(["z-10", "layer-modal", "top-0", "inset-0"]);
  const pos = rng.pick(["relative", "absolute", "fixed", "sticky"]);
  return { jsx: `<div className="block"><div style={{ position: "${pos}" }} className="${cls}">x</div></div>`, ctl: wrap("block", "div", cls) };
});
staticFamily("BUG-39", 3939, "INVALID_CSS_INERT_PROP", (rng) => {
  const [t, u] = [rng.pick(INLINE_TAGS), rng.pick(SIZING)];
  const parent = rng.pick(["md:flex", "sm:grid", "lg:inline-flex"]);
  return { jsx: wrap(parent, t, u), ctl: wrap("block", t, u) };
});
staticFamily("BUG-40", 4040, "INVALID_CSS_INERT_PROP", (rng) => {
  const [t, u] = [rng.pick(INLINE_TAGS), rng.pick(SIZING)];
  return { jsx: `<${t} className="${u}">x</${t}>`, ctl: wrap("block", t, u) }; // jsx is the root of an exported component
});

// BUG-41: dev instrumentation adds data-kiku-src to intrinsic elements only.
bugTest("BUG-41", async () => {
  const transform = fn("transformSource");
  const contract = await minimalContract();
  const comps = ["React.Fragment", "Ctx.Provider", "Card", "Layout", "motion.div"];
  const intrinsic = ["div", "span", "section", "p", "ul", "li"];
  await forAll(
    {
      gen: (rng) => {
        const tags = Array.from({ length: rng.int(2, 6) }, () => (rng.bool() ? rng.pick(comps) : rng.pick(intrinsic)));
        return tags;
      },
      shrink: (xs) => shrinkArray(xs),
    },
    (tags) => {
      let jsx = "x";
      for (const t of [...tags].reverse()) jsx = `<${t}>${jsx}</${t}>`;
      const src = `import React from "react";\ndeclare const Ctx: any, Card: any, Layout: any, motion: any;\nexport function C() { return (<div>${jsx}</div>); }`;
      const out = transform(src, "/virtual/C.tsx", contract, { devInstrumentation: true, cwd: "/virtual" }).code as string;
      control(out.includes("<div data-kiku-src="), "root <div> got no data-kiku-src");
      for (const t of new Set(tags)) {
        const has = out.includes(`<${t} data-kiku-src=`);
        check(has === intrinsic.includes(t), `<${t}> ${has ? "got" : "did not get"} data-kiku-src`);
      }
    },
    { runs: 40, seed: 4141 }
  );
});

// BUG-46 (318503b): text-align / text-wrap utilities are their own groups, never conflicting with a text color.
staticFamily("BUG-46", 4646, "CONFLICTING_UTILITY", (rng) => {
  const color = rng.pick(["text-ink-primary", "text-gray-400", "text-red-500"]);
  const other = rng.pick(["text-left", "text-center", "text-right", "text-start", "text-end", "text-wrap", "text-balance", "text-pretty", "text-nowrap"]);
  return { jsx: `<p className="${other} ${color}">x</p>`, ctl: `<p className="text-left text-center ${color}">x</p>` }; // two alignments conflict on every tree
});

// ---------------------------------------------------------------------------
// ed98b71 / ecd7cbf browser rows
// ---------------------------------------------------------------------------
function oklchLinear(L: number, C: number, H: number): [number, number, number] {
  const h = (H * Math.PI) / 180;
  const [a, b] = [C * Math.cos(h), C * Math.sin(h)];
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}
// BUG-42: oklch() computed colors are decoded: text is reported iff its exact ratio on white is below 4.5.
bugTest(
  "BUG-42",
  () =>
    forAll(
      {
        gen: (rng) => {
          const cases: { css: string; ratio: number }[] = [];
          while (cases.length < 6) {
            const [L, C, H] = [Number(rng.float(0.2, 0.9).toFixed(3)), Number(rng.float(0, 0.2).toFixed(3)), Number(rng.float(0, 360).toFixed(2))];
            const lin = oklchLinear(L, C, H);
            if (lin.some((x) => x < 0.001 || x > 0.999)) continue; // in gamut only
            const ratio = 1.05 / (0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2] + 0.05);
            if (ratio > 4.0 && ratio < 5.2) continue; // stay clear of the threshold
            cases.push({ css: `oklch(${L} ${C} ${H})`, ratio: Number(ratio.toFixed(3)) });
          }
          return cases;
        },
        shrink: singles,
      },
      async (cases) => {
        const body = cases.map((c, i) => `<p id="c${i}" style="color:${c.css};font-size:16px">oklch text ${i}</p>`).join("") + `<p id="ctl" style="color:#bbbbbb">control</p>`;
        const vs = await verifyHtml(doc("", body));
        if (!hits(vs, "COMPUTED_CONTRAST_FAIL", "ctl")) throw new Error("control #bbb text not reported");
        cases.forEach((c, i) => check(hits(vs, "COMPUTED_CONTRAST_FAIL", `c${i}`) === c.ratio < 4.5, `${c.css} (exact ${c.ratio}) reported=${hits(vs, "COMPUTED_CONTRAST_FAIL", `c${i}`)}`));
      },
      { ...BROWSER, seed: 4242 }
    ),
  { timeout: 120_000 }
);

// BUG-43: text clipped by -webkit-line-clamp or overflow:hidden does not ELEMENT_OVERLAP the next block.
bugTest(
  "BUG-43",
  () =>
    forAll(
      { gen: (rng) => Array.from({ length: 4 }, () => ({ clamp: rng.bool(), lines: rng.int(1, 3), w: rng.int(160, 320), words: rng.int(30, 60), gap: rng.int(0, 8) })), shrink: singles },
      async (cases) => {
        const body = cases
          .map((c, i) => {
            const clip = c.clamp ? `display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:${c.lines};overflow:hidden;` : `height:${Math.round(c.lines * 19.6)}px;overflow:hidden;`;
            return `<div style="border:1px solid #e4e4e7;padding:12px;margin:12px 0"><p id="c${i}" style="${clip}font-size:14px;line-height:1.4;max-width:${c.w}px;margin:0">${"clamped words ".repeat(c.words)}</p><p id="n${i}" style="margin:${c.gap}px 0 0;font-size:14px">next block ${i}</p></div>`;
          })
          .join("");
        const ctl = `<div style="position:relative;height:40px"><span id="ctl" style="position:absolute;left:0;top:0;font-size:16px">overlap control A</span><span style="position:absolute;left:4px;top:2px;font-size:16px">overlap control B</span></div>`;
        const vs = await verifyHtml(doc("", body + ctl));
        if (!vs.some((v) => v.code === "ELEMENT_OVERLAP" && JSON.stringify(v).includes("overlap control"))) throw new Error("control overlapping spans not reported");
        cases.forEach((c, i) => check(!hits(vs, "ELEMENT_OVERLAP", `c${i}`) && !hits(vs, "ELEMENT_OVERLAP", `n${i}`), `clipped text overlaps next block: ${JSON.stringify(c)}`));
      },
      { ...BROWSER, seed: 4343 }
    ),
  { timeout: 120_000 }
);

// BUG-44: an in-flow <details> opened below the fold or under a fixed banner is not VIEWPORT_CLIPPING / OVERLAY_OCCLUDED.
bugTest(
  "BUG-44",
  () =>
    forAll(
      { gen: (rng) => ({ spacer: rng.int(480, 760), lines: rng.int(2, 8), banner: rng.pick([0, 40, 56]), card: rng.bool() }) },
      async (c) => {
        const banner = c.banner ? `<div style="position:fixed;bottom:0;left:0;right:0;height:${c.banner}px;background:#f4f4f5;color:#111111;padding:8px">banner</div>` : "";
        const details = `<details id="d0"${c.card ? ' style="border:1px solid #e4e4e7;border-radius:12px;padding:16px"' : ""}><summary style="min-height:44px;cursor:pointer">FAQ question</summary><div>${Array.from({ length: c.lines }, (_, k) => `<p>answer line ${k}</p>`).join("")}<a href="#top" style="display:inline-block;padding:4px 12px">Browse</a></div></details>`;
        const vs = await verifyHtml(doc("", brokenMenu + `<div style="height:${c.spacer}px"></div>${details}${banner}`));
        if (!hits(vs, "VIEWPORT_CLIPPING", "m1")) throw new Error("control off-screen menu not reported");
        const bad = vs.filter((v) => (v.code === "VIEWPORT_CLIPPING" || v.code === "OVERLAY_OCCLUDED") && !String(v.target?.selector).startsWith("#m1") && !String(v.target?.selector).startsWith("#t1"));
        check(bad.length === 0, `in-flow details reported ${bad.map((v) => `${v.code}@${v.target?.selector}`).join(",")}`);
      },
      { runs: 4, seed: 4444 }
    ),
  { timeout: 120_000 }
);

// BUG-45: buttons, badges and pill links inside cards do not count as nested cards (DEEP_CARD_NESTING).
bugTest(
  "BUG-45",
  () =>
    forAll(
      { gen: (rng) => Array.from({ length: 3 }, () => ({ kind: rng.pick(["button", "a", "span"] as const), radius: rng.pick(["9999px", "999px", "16px"]), pad: `${rng.int(2, 8)}px ${rng.int(8, 16)}px` })), shrink: singles },
      async (pills) => {
        const card = (inner: string, id = "") => `<div${id ? ` id="${id}"` : ""} style="border:1px solid #e4e4e7;border-radius:12px;padding:16px;margin:8px;background:#ffffff">${inner}</div>`;
        const pill = (p: (typeof pills)[number], i: number) => {
          const st = `display:inline-block;border:1px solid #d4d4d8;border-radius:${p.radius};padding:${p.pad};font-size:14px;color:#111111;background:#ffffff;min-height:24px`;
          return p.kind === "button" ? `<button id="c${i}" type="button" style="${st}">pill ${i}</button>` : p.kind === "a" ? `<a id="c${i}" href="#x" style="${st}">pill ${i}</a>` : `<span id="c${i}" style="${st}">pill ${i}</span>`;
        };
        const good = card(card(`<p>inner card</p>${pills.map(pill).join(" ")}`));
        const ctl = card(card(card("<p>three deep</p>", "ctl")));
        const vs = await verifyHtml(doc("", good + ctl));
        if (!vs.some((v) => v.code === "DEEP_CARD_NESTING")) throw new Error("control: three nested cards not reported");
        pills.forEach((p, i) => check(!hits(vs, "DEEP_CARD_NESTING", `c${i}`), `pill ${JSON.stringify(p)} counted as a nested card`));
      },
      { ...BROWSER, seed: 4545 }
    ),
  { timeout: 120_000 }
);

// BUG-47 (ecd7cbf): getMenuHighlightState follows data-highlighted, so a menu whose ArrowDown moves the highlight
// is never KEYBOARD_NAV_BROKEN, even when another item carries a static aria-selected / data-active.
// The highlight moves by data-highlighted alone (focus stays on the trigger, no aria-activedescendant).
const menuJs = (arrow: boolean) =>
  `<script>document.addEventListener('click',function(e){var t=e.target.closest('[aria-haspopup=menu]');if(!t)return;var m=document.getElementById(t.getAttribute('aria-controls'));m.hidden=!m.hidden;t.setAttribute('aria-expanded',String(!m.hidden));if(!m.hidden){var f=m.querySelector('[data-init]')||m.querySelector('[role=menuitem]');f.setAttribute('data-highlighted','');}});` +
  (arrow ? `document.addEventListener('keydown',function(e){if(e.key!=='ArrowDown'&&e.key!=='ArrowUp')return;var m=document.querySelector('[role=menu]:not([hidden])');if(!m)return;var it=[].slice.call(m.querySelectorAll('[role=menuitem]'));var i=it.findIndex(function(x){return x.hasAttribute('data-highlighted')});it.forEach(function(x){x.removeAttribute('data-highlighted')});var n=it[(i+(e.key==='ArrowDown'?1:it.length-1))%it.length];n.setAttribute('data-highlighted','');e.preventDefault();});` : "") +
  `document.addEventListener('keydown',function(e){if(e.key!=='Escape')return;document.querySelectorAll('[role=menu]').forEach(function(m){if(!m.hidden){m.hidden=true;var t=document.querySelector('[aria-controls='+m.id+']');t.setAttribute('aria-expanded','false');t.focus();}});});</script>`;
bugTest(
  "BUG-47",
  async () => {
    const menu = (id: string, items: number, init: number, staticAt: number, attr: string) =>
      `<button type="button" id="t${id}" aria-haspopup="menu" aria-expanded="false" aria-controls="${id}" style="min-height:44px">Menu ${id}</button><div id="${id}" role="menu" hidden style="background:#ffffff;border:1px solid #e4e4e7;width:220px">` +
      Array.from({ length: items }, (_, k) => `<button type="button" role="menuitem" tabindex="-1" ${k === staticAt ? attr : ""} ${k === init ? "data-init" : ""} style="display:block;min-height:44px;width:100%">item ${k}</button>`).join("") +
      `</div>`;
    const solo = await verifyHtml(doc("", menu("mctl", 3, 0, -1, "")).replace("</main>", `</main>${menuJs(false)}`));
    if (!vs0(solo)) throw new Error("control: a menu without ArrowDown handling is not KEYBOARD_NAV_BROKEN");
    await forAll(
      {
        gen: (rng) => {
          const items = rng.int(3, 6);
          return { items, init: rng.int(0, items - 2), staticAt: rng.int(0, items - 1), attr: rng.pick(['aria-selected="true"', "data-active"]) };
        },
      },
      async (c) => {
        const vs = await verifyHtml(doc("", menu("m2", c.items, c.init, c.staticAt, c.attr)).replace("</main>", `</main>${menuJs(true)}`));
        check(!vs0(vs), `menu ${JSON.stringify(c)} reported KEYBOARD_NAV_BROKEN`);
      },
      { runs: 6, seed: 4747 }
    );
  },
  // The 7b994a0 rewrite broke this by going back to one combined querySelector; the restored d0333f1 probe passes.
  { timeout: 180_000 }
);
const vs0 = (vs: any[]) => vs.some((v) => v.code === "KEYBOARD_NAV_BROKEN");

// BUG-48 (ed98b71): the Vite plugin resolves virtual:kiku.css with any query suffix (?inline, ?url, ?direct, ...).
bugTest("BUG-48", async () => {
  const plugin = fn("kikuVitePlugin")({});
  const id = need<string>(K, "VIRTUAL_CSS_ID");
  const resolved = need<string>(K, "RESOLVED_VIRTUAL_CSS_ID");
  control(plugin.resolveId(id) === resolved, `plain ${id} does not resolve`);
  await forAll(
    { gen: (rng) => `${rng.pick(["inline", "url", "direct", "raw", "used", "t"])}${rng.bool() ? `=${rng.int(0, 99)}` : ""}${rng.bool() ? `&${rng.ident(1, 5)}` : ""}` },
    (query) => {
      const r = plugin.resolveId(`${id}?${query}`);
      check(r === resolved, `resolveId("${id}?${query}") -> ${JSON.stringify(r)}`);
    },
    { runs: 40, seed: 4848 }
  );
});
