// Implicit invariants of the browser-runtime modules: browser-probe.ts, oracle.ts, elements.ts, primitives.ts, theme.ts.
// Each describe block names an invariant id. Verdicts: deductive (argument in the comment, rerun as a check), exhaustive
// (finite domain enumerated, size in the test name), tested (seeded generator), counterexample (test.failing: the body
// asserts the invariant, so it fails today and the suite stays green; it flips when the bug is fixed).
// Long enumerations live in scripts/audit/invariants-runtime.ts.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import ts from "typescript";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { BROWSER_PROBE_SCRIPT } from "../src/browser-probe.ts";
import { contrastRatio, parseCssColor, relativeLuminance } from "../src/color.ts";
import { KIKU_ELEMENT_TAGS, KIKU_ELEMENTS_RUNTIME_SCRIPT } from "../src/elements.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import {
  accordionAttrs, alertDialogAttrs, buttonAttrs, comboboxAttrs, dialogAttrs, drawerAttrs, fieldAttrs, menuAttrs,
  popoverAttrs, KIKU_PRIMITIVES_RUNTIME_SCRIPT, selectAttrs, switchAttrs, tabsAttrs, toastAttrs, toHtmlAttrs, toReactProps,
  tooltipAttrs,
} from "../src/primitives.ts";
import { createThemeController, getThemeInitScript } from "../src/theme.ts";
import {
  chromiumAlphaString, enumerateAlphaParse, enumerateCompositeContrast, enumerateLuminance, probeColorSource, roundedProbeContrast,
  sliceProbeColorFns,
} from "../scripts/audit/invariants-runtime.ts";

const ROOT = join(import.meta.dir, "..");
// KIKU_INV_SHOW=1 runs every counterexample as a plain test, so its observed output is printed.
const failing = process.env["KIKU_INV_SHOW"] ? test : test.failing;

// ---------------------------------------------------------------------------
// Seeded generator harness (copied from tests/property-based.test.ts, not imported: that file is being edited elsewhere)
// ---------------------------------------------------------------------------
class Rng {
  private state: number;
  constructor(seed: number) { this.state = seed >>> 0 || 1; }
  next(): number { let x = this.state; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; this.state = x >>> 0; return this.state / 0x100000000; }
  int(min: number, max: number): number { return min + Math.floor(this.next() * (max - min + 1)); }
  pick<T>(items: readonly T[]): T { return items[this.int(0, items.length - 1)]!; }
  bool(p = 0.5): boolean { return this.next() < p; }
}
interface Arb<T> { gen: (rng: Rng) => T; shrink?: (val: T) => T[] }
function forAll<T>(arb: Arb<T>, predicate: (val: T) => boolean | void, opts: { runs?: number; seed?: number; label?: string } = {}): void {
  const runs = opts.runs ?? 200, rng = new Rng(opts.seed ?? 0x51a7c3d1);
  const fails = (v: T) => { try { return predicate(v) === false; } catch { return true; } };
  for (let i = 0; i < runs; i++) {
    const sample = arb.gen(rng);
    if (!fails(sample)) continue;
    let minimal = sample;
    for (let improved = true, steps = 0; improved && steps < 40; steps++) {
      improved = false;
      for (const c of arb.shrink?.(minimal) ?? []) if (fails(c)) { minimal = c; improved = true; break; }
    }
    throw new Error(`[PBT ${opts.label ?? ""}] failed on run ${i + 1}/${runs}; minimal counterexample: ${JSON.stringify(minimal)}`);
  }
}
async function forAllAsync<T>(arb: Arb<T>, predicate: (val: T) => Promise<boolean | void>, opts: { runs?: number; seed?: number; label?: string } = {}): Promise<number> {
  const runs = opts.runs ?? 30, rng = new Rng(opts.seed ?? 0x9e3779b9);
  for (let i = 0; i < runs; i++) {
    const sample = arb.gen(rng);
    let res: boolean | void;
    try { res = await predicate(sample); } catch (err) { throw new Error(`[PBT-async ${opts.label ?? ""}] run ${i + 1}/${runs} threw on ${JSON.stringify(sample)}: ${err instanceof Error ? err.message : String(err)}`); }
    if (res === false) throw new Error(`[PBT-async ${opts.label ?? ""}] run ${i + 1}/${runs} false on ${JSON.stringify(sample)}`);
  }
  return runs;
}

// ===========================================================================
// 1. Probe colour copy vs src/color.ts (Node; the probe text is sliced from BROWSER_PROBE_SCRIPT)
// ===========================================================================
describe("probe colour parity with color.ts", () => {
  const probe = sliceProbeColorFns();

  // INV-PARITY-LUM, exhaustive: 2^24 colours, bit-identical luminance. The probe's luminance (browser-probe.ts:97-103) and
  // srgbChannelToLinear + relativeLuminance (color.ts:7-26) evaluate the same expression on the same double v/255 (the clamp in
  // color.ts is the identity on 0..255) and sum the same three products in the same order. Bit-identical luminance then gives
  // bit-identical ratios for opaque fg: both take Math.max/Math.min of the two luminances and floor with the same
  // Math.floor(r * 100) / 100 rule (the contrast functions in browser-probe.ts and color.ts).
  test("INV-PARITY-LUM exhaustive over 16,777,216 sRGB colours", () => {
    expect(enumerateLuminance(probe)).toEqual({ domain: 16_777_216, mismatches: 0, first: null });
  }, 30_000);

  test("INV-PARITY-LUM checker rejects a probe with one wrong coefficient (mutant)", () => {
    const src = BROWSER_PROBE_SCRIPT.replace("0.7152 * ch[1]", "0.7153 * ch[1]");
    expect(src).not.toBe(BROWSER_PROBE_SCRIPT);
    const mutant = sliceProbeColorFns(src);
    expect(enumerateLuminance(mutant).mismatches).toBeGreaterThan(0);
  }, 30_000);

  // INV-PARITY-PARSE-ALPHA, exhaustive: Chromium serializes legacy alpha as the shortest decimal for the 8-bit value
  // (measured in the browser block below). 256 alpha strings x 256 greys. The full 2^24 rgb() enumeration takes ~25 s and
  // lives in the script (`bun run scripts/audit/invariants-runtime.ts rgb`, last run: 0 mismatches).
  test("INV-PARITY-PARSE-ALPHA exhaustive over 65,536 Chromium rgb()/rgba() strings", () => {
    expect(enumerateAlphaParse(probe)).toEqual({ domain: 65_536, mismatches: 0, first: null });
  });

  test("INV-PARITY-PARSE-RGB tested on 20,000 seeded rgb() strings (full 2^24 in the script)", () => {
    forAll({ gen: (r) => ({ r: r.int(0, 255), g: r.int(0, 255), b: r.int(0, 255) }) }, ({ r, g, b }) => {
      const s = `rgb(${r}, ${g}, ${b})`, a = probe.parseRgba(s), c = parseCssColor(s).rgba;
      return a !== null && a.r === c.r && a.g === c.g && a.b === c.b && a.a === c.a;
    }, { runs: 20_000, label: "parse-rgb" });
  });

  // INV-PARITY-CONTRAST-ALPHA, counterexample. The probe composites without rounding (browser-probe.ts:86-95); color.ts rounds
  // each composited channel (color.ts:38-45). Full enumeration (script, "composite"): 16,646,144 grey triples, 8,457,472 ratio
  // mismatches, 8,675 verdict flips at 4.5 and 14,026 at 3.0. With color.ts rounding applied to the probe composite the
  // mismatch count is 0 ("compositeRounded"), so rounding is the only cause. Not covered: the probe's effective background is
  // itself an unrounded composite of translucent layers (browser-probe.ts:179-202), so real backgrounds can be fractional.
  failing("INV-PARITY-CONTRAST-ALPHA: translucent text gets the same floored ratio from both copies", () => {
    const fg = { r: 254, g: 254, b: 254, a: 0.45 }, bg = { r: 16, g: 16, b: 16, a: 1 };
    // observed: probe 4.5 (passes AA), color.ts 4.49 (fails AA)
    expect(probe.contrast(fg, bg)).toBe(contrastRatio(fg, bg));
  });

  test("INV-PARITY-CONTRAST-ALPHA: rounding is the only cause (seeded 200,000 grey triples, 0 mismatches)", () => {
    const rounded = roundedProbeContrast(probe);
    forAll({ gen: (r) => ({ f: r.int(0, 255), b: r.int(0, 255), k: r.int(1, 254) }) }, ({ f, b, k }) => {
      const fg = { r: f, g: f, b: f, a: Number(chromiumAlphaString(k)) }, bgc = { r: b, g: b, b: b, a: 1 };
      return rounded(fg, bgc) === contrastRatio(fg, bgc);
    }, { runs: 200_000, label: "rounded-composite" });
  });

  test("INV-PARITY-CONTRAST-ALPHA checker rejects a deliberately wrong contrast function (mutant)", () => {
    const wrong = (fg: { r: number; g: number; b: number; a: number }, bg: typeof fg) => Math.floor(((relativeLuminance(fg) + 0.06) / (relativeLuminance(bg) + 0.05)) * 100) / 100;
    expect(enumerateCompositeContrast(probe.contrast, wrong).ratioMismatches).toBeGreaterThan(0);
  }, 30_000);
});

// ===========================================================================
// 2. Theme controller vs init script (Node, fake DOM; globals restored in finally)
// ===========================================================================
class FakeClassList extends Array<string> {
  add(...t: string[]) { for (const x of t) if (!this.includes(x)) this.push(x); }
  remove(...t: string[]) { for (const x of t) { const i = this.indexOf(x); if (i >= 0) this.splice(i, 1); } }
  contains(x: string) { return this.includes(x); }
}
class FakeEl {
  classList = new FakeClassList();
  attrs = new Map<string, string>();
  style = { colorScheme: "" };
  setAttribute(n: string, v: string) { this.attrs.set(n, String(v)); }
  removeAttribute(n: string) { this.attrs.delete(n); }
  state() { return JSON.stringify({ cls: [...this.classList].sort(), dataTheme: this.attrs.get("data-theme") ?? null, colorScheme: this.style.colorScheme }); }
}
type StorageMode = "ok" | "getItem-throws" | "accessor-throws";
interface ThemeEnv {
  store: Map<string, string>; dark: boolean; mode: StorageMode; setItemThrows: boolean; el: FakeEl;
  mediaListeners: Set<() => void>; storageListeners: Set<(ev: { key: string | null; newValue: string | null }) => void>;
}
function makeEnv(stored: string | null, dark: boolean, mode: StorageMode = "ok"): ThemeEnv {
  const store = new Map<string, string>();
  if (stored !== null) store.set("kiku-theme", stored);
  return { store, dark, mode, setItemThrows: false, el: new FakeEl(), mediaListeners: new Set(), storageListeners: new Set() };
}
const fakeStorage = (env: ThemeEnv) => ({
  getItem: (k: string) => { if (env.mode === "getItem-throws") throw new DOMException("denied", "SecurityError"); return env.store.get(k) ?? null; },
  setItem: (k: string, v: string) => { if (env.setItemThrows) throw new Error("QuotaExceededError"); env.store.set(k, v); },
  clear: () => env.store.clear(),
});
const fakeMatchMedia = (env: ThemeEnv) => () => ({
  get matches() { return env.dark; },
  addEventListener: (_: string, f: () => void) => env.mediaListeners.add(f),
  removeEventListener: (_: string, f: () => void) => env.mediaListeners.delete(f),
});
function withThemeGlobals<T>(env: ThemeEnv, fn: () => T): T {
  const g = globalThis as Record<string, unknown>;
  const saved = ["localStorage", "window", "document"].map((k) => [k, Object.getOwnPropertyDescriptor(g, k)] as const);
  try {
    Object.defineProperty(g, "localStorage", { configurable: true, get: () => { if (env.mode === "accessor-throws") throw new DOMException("denied", "SecurityError"); return fakeStorage(env); } });
    Object.defineProperty(g, "window", { configurable: true, writable: true, value: {
      matchMedia: fakeMatchMedia(env),
      addEventListener: (t: string, f: (ev: { key: string | null; newValue: string | null }) => void) => { if (t === "storage") env.storageListeners.add(f); },
      removeEventListener: (t: string, f: (ev: { key: string | null; newValue: string | null }) => void) => { if (t === "storage") env.storageListeners.delete(f); },
    } });
    Object.defineProperty(g, "document", { configurable: true, writable: true, value: { documentElement: env.el } });
    return fn();
  } finally {
    for (const [k, d] of saved) { if (d) Object.defineProperty(g, k, d); else delete g[k]; }
  }
}
/** Run the generated init script against the fake env. `with` resolves its free names (localStorage, matchMedia, document) from env. */
function runInitScript(script: string, env: ThemeEnv): void {
  const scope = {
    get localStorage() { if (env.mode === "accessor-throws") throw new DOMException("denied", "SecurityError"); return fakeStorage(env); },
    matchMedia: fakeMatchMedia(env),
    document: { documentElement: env.el },
  };
  // eslint-disable-next-line no-new-func
  new Function("scope", `with (scope) { ${script} }`)(scope);
}
const THEME_STRATEGIES = ["class", "data-theme", "media"] as const;
const THEME_BASES = ["light", "dark"] as const;
const THEME_DEFAULTS = ["light", "dark", "system", "ocean"] as const;
const THEME_STORED = [null, "light", "dark", "system", "ocean"] as const;
const themeOpts = (strategy: (typeof THEME_STRATEGIES)[number], baseTheme: (typeof THEME_BASES)[number], defaultTheme: string) =>
  ({ strategy, baseTheme, defaultTheme, themes: ["light", "dark", "ocean"] });
function initVsController(stored: string | null, def: string, strategy: (typeof THEME_STRATEGIES)[number], base: (typeof THEME_BASES)[number], dark: boolean, script = getThemeInitScript({ strategy, baseTheme: base, defaultTheme: def }), mode: StorageMode = "ok") {
  const a = makeEnv(stored, dark, mode), b = makeEnv(stored, dark, mode);
  runInitScript(script, a);
  withThemeGlobals(b, () => createThemeController({ ...themeOpts(strategy, base, def), target: b.el }).destroy());
  return { init: a.el.state(), controller: b.el.state() };
}

describe("theme controller and init script", () => {
  // INV-THEME-INIT-EQ, exhaustive: stored {absent, light, dark, system, ocean} x default {light, dark, system, ocean} x
  // strategy {class, data-theme, media} x base {light, dark} x prefers-dark {no, yes} = 240 configurations.
  test("INV-THEME-INIT-EQ exhaustive over 240 configurations: init script leaves the same DOM state as the controller", () => {
    const bad: unknown[] = [];
    let n = 0;
    for (const stored of THEME_STORED) for (const def of THEME_DEFAULTS) for (const s of THEME_STRATEGIES) for (const base of THEME_BASES) for (const dark of [false, true]) {
      n++;
      const r = initVsController(stored, def, s, base, dark);
      if (r.init !== r.controller) bad.push({ stored, def, s, base, dark, ...r });
    }
    expect(n).toBe(240);
    expect(bad).toEqual([]);
  });

  test("INV-THEME-INIT-EQ checker rejects an init script with the colour scheme inverted (mutant)", () => {
    const s = "class", base = "light";
    const original = getThemeInitScript({ strategy: s, baseTheme: base });
    const mutant = original.replace('e.style.colorScheme=r==="dark"?"dark":"light"', 'e.style.colorScheme=r==="dark"?"light":"dark"');
    expect(mutant).not.toBe(original);
    const r = initVsController(null, "system", s, base, true, mutant);
    expect(r.init).not.toBe(r.controller);
  });

  // Counterexample: theme.ts:135 uses `??` (keeps ""), the init script uses `||` (theme.ts:238/240, "" falls back to the default).
  failing("INV-THEME-INIT-EQ: a stored empty string gives the same state from both paths", () => {
    const r = initVsController("", "system", "class", "light", false);
    // observed: init {"cls":[],"dataTheme":null,"colorScheme":"light"}, controller {"cls":["theme-"],"dataTheme":"","colorScheme":"light"}
    expect(r.controller).toBe(r.init);
  });

  // Counterexample (flash on load): when getItem throws, the init script's single try (theme.ts:238/240) applies nothing, while
  // readStoredTheme (theme.ts:42-49) catches and the controller applies the default. With prefers-dark the page paints light first.
  failing("INV-THEME-INIT-EQ: with getItem denied, init script and controller leave the same state", () => {
    const r = initVsController(null, "system", "class", "light", true, undefined, "getItem-throws");
    // observed: init {"cls":[],"dataTheme":null,"colorScheme":""}, controller {"cls":["dark"],"dataTheme":null,"colorScheme":"dark"}
    expect(r.init).toBe(r.controller);
  });

  // Counterexample: theme.ts:43 (and :52) evaluates `typeof localStorage` outside the try. In a sandboxed iframe or with storage blocked,
  // reading the localStorage accessor throws SecurityError (measured in Chromium in the browser block below).
  failing("INV-THEME-NO-THROW: createThemeController never throws when storage access is denied", () => {
    const env = makeEnv(null, false, "accessor-throws");
    expect(() => withThemeGlobals(env, () => createThemeController({ target: env.el }).destroy())).not.toThrow();
  });

  // INV-THEME-HISTORY, tested: after any sequence of setTheme / cycleTheme / prefers-color-scheme change / storage event /
  // setItem failure, the target's state equals a fresh controller's state for the same (theme, media), and resolvedTheme
  // equals resolveMode(theme). Generator: 1..12 ops, themes {light, dark, system, ocean}, all three strategies and both bases.
  // Not covered: storage events with key null (see the next counterexample), arbitrary theme strings.
  type ThemeOp = { op: "set"; v: string } | { op: "cycle" } | { op: "media" } | { op: "storage"; v: string | null } | { op: "quota" };
  const opArb: Arb<{ s: (typeof THEME_STRATEGIES)[number]; base: (typeof THEME_BASES)[number]; ops: ThemeOp[] }> = {
    gen: (r) => ({
      s: r.pick(THEME_STRATEGIES), base: r.pick(THEME_BASES),
      ops: Array.from({ length: r.int(1, 12) }, (): ThemeOp => {
        const k = r.int(0, 4), v = r.pick(["light", "dark", "system", "ocean"]);
        return k === 0 ? { op: "set", v } : k === 1 ? { op: "cycle" } : k === 2 ? { op: "media" } : k === 3 ? { op: "storage", v: r.bool(0.2) ? null : v } : { op: "quota" };
      }),
    }),
    shrink: (x) => x.ops.map((_, i) => ({ ...x, ops: x.ops.filter((_, j) => j !== i) })),
  };
  const runOps = (x: { s: (typeof THEME_STRATEGIES)[number]; base: (typeof THEME_BASES)[number]; ops: ThemeOp[] }, broken = false) => {
    const env = makeEnv(null, false);
    return withThemeGlobals(env, () => {
      const c = createThemeController({ ...themeOpts(x.s, x.base, "system"), target: env.el });
      for (const o of x.ops) {
        if (o.op === "set") c.setTheme(o.v);
        else if (o.op === "cycle") c.cycleTheme();
        else if (o.op === "media") { env.dark = !env.dark; for (const f of env.mediaListeners) f(); }
        else if (o.op === "storage") { if (o.v === null) env.store.delete("kiku-theme"); else env.store.set("kiku-theme", o.v); for (const f of env.storageListeners) f({ key: "kiku-theme", newValue: o.v }); }
        else env.setItemThrows = !env.setItemThrows;
        if (broken && o.op === "media") env.el.classList.add("stale");
      }
      const fresh = makeEnv(c.getTheme(), env.dark);
      const expected = withThemeGlobals(fresh, () => { const f = createThemeController({ ...themeOpts(x.s, x.base, "system"), target: fresh.el }); f.destroy(); return { state: fresh.el.state(), resolved: f.getResolvedTheme() }; });
      c.destroy();
      return env.el.state() === expected.state && c.getResolvedTheme() === expected.resolved;
    });
  };
  test("INV-THEME-HISTORY tested over 400 seeded op sequences", () => { forAll(opArb, (x) => runOps(x), { runs: 400, label: "theme-history" }); });
  test("INV-THEME-HISTORY checker rejects a controller that leaks a class on media change (mutant)", () => {
    expect(() => forAll(opArb, (x) => runOps(x, true), { runs: 400, label: "theme-history-mutant" })).toThrow(/minimal counterexample/);
  });

  // Counterexample: theme.ts:173 drops storage events whose key is not storageKey, including key null from localStorage.clear().
  failing("INV-THEME-STORAGE-SYNC: after another tab clears storage, getTheme() equals storage ?? default", () => {
    const env = makeEnv("dark", false);
    const theme = withThemeGlobals(env, () => {
      const c = createThemeController({ target: env.el });
      env.store.clear();
      for (const f of env.storageListeners) f({ key: null, newValue: null });
      const t = c.getTheme(); c.destroy(); return t;
    });
    expect(theme).toBe("system"); // observed: "dark"; a reload would show "system"
  });
});

// ===========================================================================
// 3. Primitive attribute builders (Node)
// ===========================================================================
type Attrs = Record<string, unknown>;
type Part = { builder: string; part: string; attrs: Attrs };
function flattenBuilder(builder: string, out: Record<string, unknown>): Part[] {
  const parts: Part[] = [];
  for (const [part, v] of Object.entries(out)) {
    if (typeof v === "function") {
      const f = v as (...a: unknown[]) => Attrs;
      if (part === "option") for (const val of ["a", "b"]) for (const sel of [false, true]) parts.push({ builder, part: `${part}(${val},${sel})`, attrs: f(val, sel) });
      else for (const i of [0, 1, 2]) for (const sel of [false, true]) parts.push({ builder, part: `${part}(${i},${sel})`, attrs: f(i, sel) });
    } else parts.push({ builder, part, attrs: v as Attrs });
  }
  return parts;
}
/** Every builder over its finite option space (booleans, enums, and a two-value pool for each optional string). */
function allBuilderOutputs(): { builder: string; parts: Part[] }[] {
  const outs: { builder: string; parts: Part[] }[] = [];
  const add = (builder: string, o: Record<string, unknown>) => outs.push({ builder, parts: flattenBuilder(builder, o) });
  const B = [false, true], S = [undefined, "Label"];
  for (const variant of ["primary", "ghost"]) for (const size of ["sm", "md"]) for (const disabled of B) add("button", { button: buttonAttrs({ variant, size, disabled }) });
  for (const invalid of B) for (const disabled of B) add("field", { field: fieldAttrs({ id: "f", invalid, disabled }) });
  for (const closeLabel of S) add("dialog", dialogAttrs({ id: "d", closeLabel }));
  add("popover", popoverAttrs({ id: "p" }));
  add("tabs", tabsAttrs({ id: "t" }));
  add("menu", menuAttrs({ id: "m" }));
  add("accordion", accordionAttrs({ id: "a" }));
  for (const open of B) for (const closeLabel of S) add("toast", toastAttrs({ id: "o", open, closeLabel }));
  for (const checked of B) for (const disabled of B) for (const label of S) add("switch", switchAttrs({ id: "s", checked, disabled, label }));
  add("tooltip", tooltipAttrs({ id: "tt" }));
  for (const side of [undefined, "left", "right"] as const) for (const closeLabel of S) add("drawer", drawerAttrs({ id: "dr", side, closeLabel }));
  for (const label of S) add("select", selectAttrs({ id: "se", label }));
  for (const label of S) for (const placeholder of S) add("combobox", comboboxAttrs({ id: "c", label, placeholder }));
  for (const cancelLabel of S) for (const confirmLabel of S) add("alertDialog", alertDialogAttrs({ id: "ad", cancelLabel, confirmLabel }));
  return outs;
}
// WAI-ARIA 1.2 (https://www.w3.org/TR/wai-aria-1.2/), restricted to the attributes the builders emit. Globals usable on any
// role: aria-controls, aria-describedby, aria-hidden, aria-live, plus naming (aria-label, aria-labelledby) except on generic
// (role "generic": aria-label and aria-labelledby are listed as prohibited). aria-disabled, aria-haspopup and aria-invalid are no longer
// global in 1.2 and are listed per role from each role's "Supported States and Properties" (inherited ones included).
const ARIA_GLOBAL = new Set(["aria-controls", "aria-describedby", "aria-hidden", "aria-live"]);
const ARIA_NAMING = new Set(["aria-label", "aria-labelledby"]);
const ARIA_ROLE: Record<string, { allowed: string[]; required?: string[] }> = {
  button: { allowed: ["aria-disabled", "aria-expanded", "aria-haspopup", "aria-pressed"] },
  textbox: { allowed: ["aria-disabled", "aria-invalid", "aria-autocomplete"] },
  combobox: { allowed: ["aria-autocomplete", "aria-disabled", "aria-expanded", "aria-haspopup", "aria-invalid"], required: ["aria-expanded", "aria-controls"] },
  dialog: { allowed: ["aria-modal"] }, alertdialog: { allowed: ["aria-modal"] },
  tab: { allowed: ["aria-disabled", "aria-expanded", "aria-haspopup", "aria-selected"] },
  tablist: { allowed: [] }, tabpanel: { allowed: [] }, menu: { allowed: [] }, tooltip: { allowed: [] }, status: { allowed: [] },
  menuitem: { allowed: ["aria-disabled", "aria-expanded", "aria-haspopup"] },
  switch: { allowed: ["aria-checked", "aria-disabled"], required: ["aria-checked"] },
  listbox: { allowed: ["aria-disabled", "aria-invalid"] },
  option: { allowed: ["aria-checked", "aria-disabled", "aria-selected"], required: ["aria-selected"] },
  generic: { allowed: [] },
};
const ARIA_VALUES: Record<string, string[]> = {
  "aria-haspopup": ["false", "true", "menu", "listbox", "tree", "grid", "dialog"], "aria-expanded": ["true", "false"],
  "aria-selected": ["true", "false"], "aria-checked": ["true", "false", "mixed"], "aria-modal": ["true", "false"],
  "aria-live": ["off", "polite", "assertive"], "aria-autocomplete": ["inline", "list", "both", "none"],
  "aria-disabled": ["true", "false"], "aria-invalid": ["true", "false", "grammar", "spelling"], "aria-hidden": ["true", "false"],
};
/** Role a part renders with: explicit role, else <button type=button>, <input type=text>, the field builder's <input>, else a <div>. */
const partRole = (p: Part) => (typeof p.attrs.role === "string" ? p.attrs.role : p.attrs.type === "button" ? "button" : p.attrs.type === "text" || p.builder === "field" ? "textbox" : "generic");
function ariaViolations(outs: { builder: string; parts: Part[] }[]): string[] {
  const v: string[] = [];
  for (const { builder, parts } of outs) {
    // A part called with selected=true and selected=false is one element and keeps its id; any other repeat is a collision.
    const owner = new Map<string, string>();
    for (const p of parts) {
      if (typeof p.attrs.id !== "string") continue;
      const el = p.part.replace(/,(true|false)\)$/, ")");
      if (owner.has(p.attrs.id) && owner.get(p.attrs.id) !== el) v.push(`${builder}.${p.part}: duplicate id ${p.attrs.id}`);
      owner.set(p.attrs.id, el);
    }
    const idSet = new Set(owner.keys());
    for (const p of parts) {
      const role = partRole(p), spec = ARIA_ROLE[role];
      if (!spec) { v.push(`${builder}.${p.part}: unknown role ${role}`); continue; }
      for (const [k, val] of Object.entries(p.attrs)) {
        if (!k.startsWith("aria-")) continue;
        const ok = ARIA_GLOBAL.has(k) || spec.allowed.includes(k) || (ARIA_NAMING.has(k) && role !== "generic");
        if (!ok) v.push(`${builder}.${p.part}: ${k} not allowed on role ${role}`);
        if (ARIA_VALUES[k] && !ARIA_VALUES[k]!.includes(String(val))) v.push(`${builder}.${p.part}: ${k}=${String(val)} invalid`);
        if (["aria-controls", "aria-labelledby", "aria-describedby"].includes(k)) for (const ref of String(val).split(/\s+/)) if (!idSet.has(ref)) v.push(`${builder}.${p.part}: ${k} -> ${ref} not returned by the builder`);
      }
      for (const req of spec.required ?? []) if (!(req in p.attrs)) v.push(`${builder}.${p.part}: role ${role} requires ${req}`);
    }
  }
  return v;
}

describe("primitive attribute builders", () => {
  const outs = allBuilderOutputs();
  const isAccordionPanelNaming = (s: string) => s.startsWith("accordion.panel(") && s.includes("aria-labelledby not allowed on role generic");

  // INV-PRIM-ARIA, exhaustive over the finite option space: 47 builder outputs, every part, every index 0..2 x selected.
  test(`INV-PRIM-ARIA exhaustive over ${outs.length} builder outputs: valid ARIA, IDREFs resolve, ids unique (accordion panel excepted)`, () => {
    expect(outs.length).toBe(47);
    expect(ariaViolations(outs).filter((s) => !isAccordionPanelNaming(s))).toEqual([]);
  });

  test("INV-PRIM-ARIA checker rejects a dialog whose trigger points at a missing panel id (mutant)", () => {
    const d = dialogAttrs({ id: "d" });
    const broken = [{ builder: "dialog", parts: flattenBuilder("dialog", { ...d, trigger: { ...d.trigger, "aria-controls": "d-pane" } }) }];
    expect(ariaViolations(broken)).toContain("dialog.trigger: aria-controls -> d-pane not returned by the builder");
  });

  // Counterexample: accordionAttrs().panel sets aria-labelledby but no role (primitives.ts:174-180), so as a <div> it is role
  // generic, where ARIA 1.2 prohibits naming. tabsAttrs().panel sets role=tabpanel and passes. Holds unless the host is <section>.
  failing("INV-PRIM-ARIA: accordion panel carries only ARIA its role allows", () => {
    expect(ariaViolations(outs).filter(isAccordionPanelNaming)).toEqual([]);
  });

  // Counterexample: comboboxAttrs option ids replace every char outside [a-zA-Z0-9_-] with "-" (primitives.ts:381), so distinct
  // values can share an id and aria-activedescendant then names the wrong option. Generator: value pairs from ASCII + kana/kanji.
  failing("INV-PRIM-COMBO-ID: distinct option values get distinct ids", () => {
    const c = comboboxAttrs({ id: "c" });
    const chars = ["a", "b", "-", " ", ".", "東", "京", "大", "阪"];
    forAll({
      gen: (r) => [Array.from({ length: r.int(1, 3) }, () => r.pick(chars)).join(""), Array.from({ length: r.int(1, 3) }, () => r.pick(chars)).join("")] as [string, string],
      shrink: ([a, b]) => [[a.slice(1), b.slice(1)], [a.slice(0, -1), b.slice(0, -1)], [a.slice(1), b], [a, b.slice(1)], [a.slice(0, -1), b], [a, b.slice(0, -1)]].filter(([x, y]) => x!.length > 0 && y!.length > 0) as [string, string][],
    }, ([a, b]) => a === b || c.option(a).id !== c.option(b).id, { runs: 300, label: "combobox-id" });
    // observed minimal: ["-","大"] -> both "c-opt--"; real-world: option("東京").id === option("大阪").id === "c-opt---"
  });

  // INV-PRIM-ADAPTERS, exhaustive over the same 47 outputs: toHtmlAttrs and toReactProps expose the same attributes with the
  // same string values (keys mapped class<->className, for<->htmlFor, tabindex<->tabIndex).
  const norm = (k: string) => (k === "className" ? "class" : k === "htmlFor" ? "for" : k === "tabIndex" ? "tabindex" : k);
  const adaptersAgree = (props: Attrs, html = toHtmlAttrs, react = toReactProps) => {
    const h = html(props), r = react(props);
    const rk = Object.entries(r).filter(([, v]) => v !== false).map(([k, v]) => [norm(k), v === true ? true : String(v)] as const);
    return JSON.stringify(Object.entries(h).sort()) === JSON.stringify([...rk].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
  };
  test("INV-PRIM-ADAPTERS exhaustive over every builder part", () => {
    for (const { parts } of outs) for (const p of parts) expect(adaptersAgree(p.attrs)).toBe(true);
  });
  test("INV-PRIM-ADAPTERS checker rejects a React adapter that drops `hidden` (mutant)", () => {
    const dropHidden = (p: Readonly<Record<string, unknown>>) => { const o = toReactProps(p); delete o["hidden"]; return o; };
    expect(outs.flatMap((o) => o.parts).some((p) => !adaptersAgree(p.attrs, toHtmlAttrs, dropHidden))).toBe(true);
  });
  // Counterexample outside the builders' own output: an aria state passed as boolean false is dropped by toHtmlAttrs
  // (primitives.ts:463) but rendered as "false" by React (primitives.ts:482). aria-expanded absent means "not expandable",
  // "false" means "collapsed".
  failing("INV-PRIM-ADAPTERS: caller props with boolean aria states render the same through both adapters", () => {
    expect(toHtmlAttrs({ "aria-expanded": false })).toEqual({ "aria-expanded": "false" }); // observed: {}
  });
});

// ===========================================================================
// Browser fixtures: one Chromium for every browser case, one server with per-test routes
// ===========================================================================
const routes = new Map<string, (req: Request) => Response | Promise<Response>>();
let server: ReturnType<typeof Bun.serve>;
let base = "";
let engine: KikuOracleEngine;
let browser: Browser;
let ctx: BrowserContext;
let page: Page;
let scratch = "";
const html = (body: string) => () => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });
const noScriptClose = (s: string) => s.replace(/<\/script/gi, "<\\/script");
let pageSeq = 0;
async function load(body: string, p: Page = page): Promise<string> {
  const path = `/case-${++pageSeq}`;
  routes.set(path, html(body));
  await p.goto(base + path, { waitUntil: "load" });
  return path;
}

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), "kiku-inv-runtime-"));
  server = Bun.serve({
    port: 0,
    async fetch(req) { const h = routes.get(new URL(req.url).pathname); return h ? h(req) : new Response("not found", { status: 404 }); },
  });
  base = `http://127.0.0.1:${server.port}`;
  engine = new KikuOracleEngine();
  browser = await engine.ensureBrowser();
  ctx = await browser.newContext({ viewport: { width: 400, height: 300 } });
  page = await ctx.newPage();
}, 60_000);

afterAll(async () => {
  await ctx?.close().catch(() => {});
  await engine?.close();
  server?.stop(true);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

// ===========================================================================
// 4. Browser probe in Chromium
// ===========================================================================
interface OverlapBox { id: string; x: number; y: number; w: number; h: number; lines: 1 | 2; parent: string | null; group: "base" | "L1" | "IG"; own: boolean; ariaHidden: boolean; noPointer: boolean }
interface OverlapCase { boxes: OverlapBox[] }
type MRect = { left: number; top: number; right: number; bottom: number; width: number; height: number };

const overlapArb: Arb<OverlapCase> = {
  gen: (r) => {
    const boxes: OverlapBox[] = [];
    const n = r.int(4, 12);
    for (let i = 0; i < n; i++) {
      // integer grid, small extents: top ties, the `area <= 4` edge and the `<= 0.05` ratio edge all occur
      const parent = i > 0 && r.bool(0.15) ? boxes[r.int(0, i - 1)]! : null;
      const group = parent ? parent.group : r.pick(["base", "base", "base", "L1", "IG"] as const);
      boxes.push({
        id: `b${i}`, x: r.int(0, 24), y: r.int(0, 24), w: r.int(3, 12), h: r.int(3, 10), lines: r.bool(0.15) ? 2 : 1,
        parent: parent?.id ?? null, group, own: r.bool(0.1), ariaHidden: r.bool(0.07), noPointer: r.bool(0.07),
      });
    }
    return { boxes };
  },
};
function overlapHtml(c: OverlapCase): string {
  const kids = (pid: string | null, group: string) => c.boxes.filter((b) => b.parent === pid && (pid !== null || b.group === group));
  const box = (b: OverlapBox): string => {
    const p = b.parent ? c.boxes.find((x) => x.id === b.parent)! : null;
    const left = b.x - (p ? p.x : 0), top = b.y - (p ? p.y : 0), H = b.h * b.lines;
    const style = `left:${left}px;top:${top}px;width:${b.w}px;height:${H}px;font:40px/${b.h}px monospace;${b.own ? "z-index:2;" : ""}${b.noPointer ? "pointer-events:none;" : ""}`;
    const text = b.lines === 2 ? "MMMMMMMMMMMM<br>MMMMMMMMMMMM" : "MMMMMMMMMMMM";
    return `<div class="b" id="${b.id}" style="${style}"${b.ariaHidden ? ' aria-hidden="true"' : ""}>${text}${kids(b.id, b.group).map(box).join("")}</div>`;
  };
  return kids(null, "base").map(box).join("") +
    `<div id="L1" style="position:absolute;left:0;top:0;z-index:1">${kids(null, "L1").map(box).join("")}</div>` +
    `<div id="IG" data-kiku-ignore style="position:absolute;left:0;top:0">${kids(null, "IG").map(box).join("")}</div>`;
}
const ancestors = (c: OverlapCase, id: string): OverlapBox[] => { const out: OverlapBox[] = []; for (let b = c.boxes.find((x) => x.id === id)!; b.parent; ) { b = c.boxes.find((x) => x.id === b.parent)!; out.push(b); } return out; };
/** Model of layerBucket (browser-probe.ts:245-260) for the generated boxes: own z-index > 0, then the nearest ancestor with one, then "base". */
const bucketOf = (c: OverlapCase, b: OverlapBox) => { for (const x of [b, ...ancestors(c, b.id)]) if (x.own) return "#" + x.id; return b.group === "L1" ? "#L1" : "base"; };
/** Reference for the overlap rule (browser-probe.ts:239-243, 595-623) over the generated box model. Returns [target, collidesWith]. */
function bruteForceOverlaps(c: OverlapCase, measured: { id: string; rects: MRect[] }[], ratioMin = 0.05): [string, string][] {
  const tb: { id: string; rect: MRect; bucket: string }[] = [];
  for (const m of measured) {
    const b = c.boxes.find((x) => x.id === m.id)!, chain = [b, ...ancestors(c, b.id)];
    if (b.group === "IG" || chain.some((x) => x.ariaHidden || x.noPointer)) continue;
    for (const rect of m.rects) tb.push({ id: b.id, rect, bucket: bucketOf(c, b) });
  }
  const area = (a: MRect, b: MRect) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  const out: [string, string][] = [];
  for (let i = 0; i < tb.length; i++) for (let j = i + 1; j < tb.length; j++) {
    const a = tb[i]!, b = tb[j]!;
    if (a.id === b.id) continue;
    if (ancestors(c, b.id).some((x) => x.id === a.id) || ancestors(c, a.id).some((x) => x.id === b.id)) continue;
    if (a.bucket !== b.bucket) continue;
    const ar = area(a.rect, b.rect);
    if (ar <= 4) continue;
    const minArea = Math.min(a.rect.width * a.rect.height, b.rect.width * b.rect.height);
    if (minArea <= 0 || ar / minArea <= ratioMin) continue;
    out.push([b.id, a.id]); // [target, collidesWith]
  }
  return out;
}
const unordered = (ps: [string, string][]) => ps.map(([a, b]) => (a < b ? `${a}|${b}` : `${b}|${a}`)).sort();
const ordered = (ps: [string, string][]) => ps.map(([a, b]) => `${a}<${b}`).sort();

const OVERLAP_SKELETON = `<!doctype html><html><head><style>body{margin:0}.b{position:absolute;overflow:hidden;white-space:nowrap;color:#000}</style></head><body></body></html>`;
async function runOverlapCase(c: OverlapCase) {
  return page.evaluate((markup) => {
    document.body.innerHTML = markup;
    const measured = Array.from(document.querySelectorAll<HTMLElement>(".b")).map((el) => {
      // same rect rule as getDirectTextRects (browser-probe.ts:204-237) for an overflow:hidden box
      const box = el.getBoundingClientRect(), rects: { left: number; top: number; right: number; bottom: number; width: number; height: number }[] = [];
      for (const node of Array.from(el.childNodes)) {
        if (node.nodeType !== 3 || !node.textContent?.trim()) continue;
        const range = document.createRange(); range.selectNodeContents(node);
        for (const r of Array.from(range.getClientRects())) {
          const left = Math.max(r.left, box.left), top = Math.max(r.top, box.top), right = Math.min(r.right, box.right), bottom = Math.min(r.bottom, box.bottom);
          if (right - left > 1 && bottom - top > 1) rects.push({ left, top, right, bottom, width: right - left, height: bottom - top });
        }
      }
      return { id: el.id, rects };
    });
    const before = document.body.innerHTML;
    const r1 = window.__kikuProbe.scanGeometry({});
    const r2 = window.__kikuProbe.scanGeometry({});
    const pairs = r1.findings.filter((f) => f.code === "ELEMENT_OVERLAP").map((f) => [f.target.selector.slice(1), String(f.measured["collidesWith"]).slice(1)]);
    return { measured, pairs: pairs as [string, string][], idempotent: JSON.stringify(r1) === JSON.stringify(r2), domUnchanged: document.body.innerHTML === before };
  }, overlapHtml(c));
}
async function installProbe(script = BROWSER_PROBE_SCRIPT) {
  await page.evaluate(() => { delete (window as { __kikuProbe?: unknown }).__kikuProbe; });
  await page.addScriptTag({ content: script });
}

describe("browser probe", () => {
  beforeAll(async () => { await load(OVERLAP_SKELETON); await installProbe(); }, 30_000);

  // INV-OVERLAP-MODEL, tested. scanGeometry pairs every two collected text rects in document order (browser-probe.ts:595-622)
  // and reports a pair when the elements differ, neither contains the other, both share a layerBucket (browser-probe.ts:245-260),
  // the intersection is > 4 px^2 and its ratio to the smaller rect is > 0.05. The target is the later element in document order
  // and collidesWith the earlier one. Rects come only from elements outside [data-kiku-ignore] and [aria-hidden="true"] whose
  // computed pointer-events is not none (browser-probe.ts:371-383, 551-556). The reference below applies that rule to the
  // generated box model, not to the DOM, and is compared with target/collidesWith order kept. 60 seeded pages (seed 0x5eed1).
  // Generator covers: top ties, the 4 px^2 and 5% edges, z-index layers, own stacking, pointer-events:none, aria-hidden,
  // data-kiku-ignore, nesting, two-line boxes. Not covered: fractional coordinates, transforms, fixed/sticky and the other
  // layerBucket roots (dialog, popover, [data-slot=panel]), inputs. Threshold: the code uses a ratio > 5% of the smaller
  // box (browser-probe.ts, the overlap pass). An earlier document said 20%, and a 20% reference is rejected below.
  test("INV-OVERLAP-MODEL tested: probe overlap pairs, in order, equal the model of the overlap rule (60 pages), and INV-PROBE-SCAN-IDEMPOTENT", async () => {
    let pairsSeen = 0;
    const runs = await forAllAsync(overlapArb, async (c) => {
      const r = await runOverlapCase(c);
      // precondition: the rects the reference uses are the boxes we placed (single-line boxes)
      for (const b of c.boxes) if (b.lines === 1) {
        const m = r.measured.find((x) => x.id === b.id)!;
        expect(m.rects).toEqual([{ left: b.x, top: b.y, right: b.x + b.w, bottom: b.y + b.h, width: b.w, height: b.h }]);
      }
      pairsSeen += r.pairs.length;
      expect(ordered(r.pairs)).toEqual(ordered(bruteForceOverlaps(c, r.measured)));
      expect(r.idempotent).toBe(true);
      expect(r.domUnchanged).toBe(true);
    }, { runs: 60, seed: 0x5eed1, label: "overlap" });
    expect(runs).toBe(60);
    expect(pairsSeen).toBeGreaterThan(30); // the generator actually produces overlaps
  }, 60_000);

  test("INV-OVERLAP-MODEL checker rejects a 20% reference (the documented threshold), a 20% probe and a probe with swapped orientation (mutants)", async () => {
    const differs = (c: OverlapCase, r: Awaited<ReturnType<typeof runOverlapCase>>, ratio = 0.05) => JSON.stringify(ordered(r.pairs)) !== JSON.stringify(ordered(bruteForceOverlaps(c, r.measured, ratio)));
    let rejected20 = false;
    for (let seed = 1; seed <= 40 && !rejected20; seed++) { const c = overlapArb.gen(new Rng(seed)); rejected20 = differs(c, await runOverlapCase(c), 0.2); }
    expect(rejected20).toBe(true);
    const mutants = [
      BROWSER_PROBE_SCRIPT.replace("area / minArea <= 0.05) continue;", "area / minArea <= 0.2) continue;"),
      BROWSER_PROBE_SCRIPT.replace("collidesWith: buildSelector(a.el),", "collidesWith: buildSelector(b.el),"),
    ];
    for (const broken of mutants) {
      expect(broken).not.toBe(BROWSER_PROBE_SCRIPT);
      await installProbe(broken);
      let rejected = false;
      try {
        for (let seed = 1; seed <= 40 && !rejected; seed++) { const c = overlapArb.gen(new Rng(seed)); rejected = differs(c, await runOverlapCase(c)); }
      } finally { await installProbe(); }
      expect(rejected).toBe(true);
    }
  }, 90_000);

  // INV-OVERLAP-ORIENTATION: the target is the later element in document order, whatever the vertical order. The violation id
  // hashes code|target selector|viewport (oracle.ts:344-349), so a target chosen by layout order would change ids when only
  // positions change. Minimal case: the first element in the document sits below the second.
  test("INV-OVERLAP-ORIENTATION: target is the later element in document order", async () => {
    const c: OverlapCase = { boxes: [
      { id: "b0", x: 0, y: 5, w: 10, h: 10, lines: 1, parent: null, group: "base", own: false, ariaHidden: false, noPointer: false },
      { id: "b1", x: 0, y: 0, w: 10, h: 10, lines: 1, parent: null, group: "base", own: false, ariaHidden: false, noPointer: false },
    ] };
    const r = await runOverlapCase(c);
    expect(ordered(r.pairs)).toEqual(["b1<b0"]);
    expect(ordered(r.pairs)).toEqual(ordered(bruteForceOverlaps(c, r.measured)));
  });

  // INV-PROBE-NO-THROW, tested on one page holding each hostile structure: open shadow root with text, SVG text, iframe,
  // zero-size and 1px boxes, closed <details>, a detached subtree referenced from window, MathML, contenteditable, a widget
  // inside a shadow host. Every probe entry point the oracle calls is invoked, including on every discovered widget.
  test("INV-PROBE-NO-THROW: every probe entry point returns on shadow DOM, SVG, iframes, zero-size and detached nodes", async () => {
    await load(`<!doctype html><body>
      <div id="host"></div>
      <svg width="80" height="30"><text x="2" y="20" id="st">svg text</text><g tabindex="0"><rect width="5" height="5"/></g></svg>
      <iframe srcdoc="<p>inner</p>" width="60" height="30"></iframe>
      <div style="width:0;height:0">zero</div><div style="width:1px;height:1px;overflow:hidden">tiny</div>
      <details><summary>sum</summary><p>closed body</p></details>
      <math><mi>x</mi></math><div contenteditable>edit me</div>
      <div data-role="popover"><button data-slot="trigger">p</button><div data-slot="panel" style="display:block">panel</div></div>
      <button aria-haspopup="menu" aria-controls="missing">ghost</button><div role="tablist"><button role="tab">t</button></div>
      <script>
        document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = "<p>shadow text</p><button aria-haspopup='dialog'>s</button>";
        const d = document.createElement("div"); d.innerHTML = "<button aria-haspopup='menu'>detached</button>"; window.__detached = d;
      </script></body>`);
    await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
    const res = await page.evaluate(async () => {
      const P = window.__kikuProbe;
      await P.waitUntilSettled(100);
      P.scanGeometry({ isMobile: true, aesthetics: { enabled: true, maxSurfaceNestingDepth: 1, maxPrimaryCtaPerViewport: 1, minHeadingBodyRatio: 1.25, maxProseLineWidthCh: 75 } });
      P.scanGeometry({ contrastOnly: true }); P.scanGeometry({ rootSelector: "#host" });
      const ws = P.discoverWidgets();
      for (const w of ws) {
        const insp = P.inspectOpenPanel(w.triggerSelector, w.adapter, w.kind, true);
        P.getMenuHighlightState(w.triggerSelector, w.adapter, w.kind); P.getTabSelectionState(w.triggerSelector); P.isStillOpen(w.triggerSelector, w.adapter, w.kind);
        if (insp.panelSelector) { P.isFocusInside(insp.panelSelector); P.getFallbackCloseSelector(insp.panelSelector, w.triggerSelector); }
        P.isFocusOnTrigger(w.triggerSelector);
      }
      P.listFocusablePreFocus(); (document.querySelector("svg g") as SVGGElement).focus(); P.captureActiveFocusVisual();
      return ws.length;
    });
    expect(res).toBeGreaterThan(0);
  }, 30_000);

  // Counterexample: discoverWidgets numbers from rawWidgets.length (browser-probe.ts:709) per call. The oracle calls it again
  // scoped to an open dialog panel (oracle.ts:936), so nested triggers reuse w-1..w-n and the nested trigger selector resolves
  // to the outer trigger: the nested widget is never probed.
  failing("INV-PROBE-WID-UNIQUE: data-kiku-wid stays unique after scoped rediscovery, and each selector finds its own trigger", async () => {
    await load(`<!doctype html><body><div data-role="dialog"><button data-slot="trigger">d</button><div data-slot="panel" id="panel"><div data-role="popover"><button data-slot="trigger">p</button><div data-slot="panel">x</div></div></div></div></body>`);
    await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
    const r = await page.evaluate(() => {
      window.__kikuProbe.discoverWidgets();
      const nested = window.__kikuProbe.discoverWidgets("#panel");
      return { wids: Array.from(document.querySelectorAll("[data-kiku-wid]")).map((e) => e.getAttribute("data-kiku-wid")), nestedResolvesTo: document.querySelector(nested[0]!.triggerSelector)?.textContent };
    });
    expect(r).toEqual({ wids: ["w-1", "w-2"], nestedResolvesTo: "p" }); // observed { wids: ["w-1","w-1"], nestedResolvesTo: "d" }
  });

  // INV-PROBE-SELECTOR-ROUNDTRIP: document.querySelector(buildSelector(el)) === el. Deductive for elements with an id
  // (browser-probe.ts:141, CSS.escape is exact and ids are unique by HTML rule). Counterexample otherwise: data-kiku-src and
  // data-slot selectors (browser-probe.ts:142-145) are neither unique nor escaped. JSX instrumentation gives every tag on one source line the
  // same data-kiku-src, and Windows paths contain backslashes. The oracle feeds these selectors back into isFocusInside and
  // dedupes violations by them (isFocusInside at oracle.ts:904, the code|selector dedup key at oracle.ts:1109).
  const BS_START = "function buildSelector(el) {", BS_END = "function targetMeta(el)";
  const bsSlice = () => { const s = BROWSER_PROBE_SCRIPT, i = s.indexOf(BS_START), j = s.indexOf(BS_END); if (i < 0 || j <= i) throw new Error("buildSelector markers missing"); return s.slice(i, j); };
  const treeArb: Arb<string> = {
    gen: (r) => {
      const node = (d: number): string => {
        const tag = r.pick(["div", "span", "p", "button"]), attrs: string[] = [];
        if (r.bool(0.15)) attrs.push(`id="${r.pick(["a", "x y", "1z", "q:r"])}${r.int(0, 999)}"`);
        if (r.bool(0.3)) attrs.push(`data-kiku-src="${r.pick(["src/A.tsx:1", "src/A.tsx:2", "src\\\\B.tsx:3"])}"`);
        if (r.bool(0.3)) attrs.push(`data-slot="${r.pick(["panel", "trigger"])}"`);
        const kids = d < 3 ? Array.from({ length: r.int(0, 3) }, () => node(d + 1)).join("") : "";
        return `<${tag} ${attrs.join(" ")}>${kids}</${tag}>`;
      };
      return Array.from({ length: r.int(1, 4) }, () => node(0)).join("");
    },
  };
  const roundTrip = (markup: string) => page.evaluate(({ markup, src }) => {
    const bs = new Function(src + "\nreturn buildSelector;")() as (el: Element) => string;
    document.body.innerHTML = markup;
    for (const el of Array.from(document.body.querySelectorAll("*"))) {
      const sel = bs(el);
      let hit: Element | null | string;
      try { hit = document.querySelector(sel); } catch { hit = "throws"; }
      if (hit !== el) return { el: el.outerHTML.slice(0, 80), sel, hit: typeof hit === "string" ? hit : hit?.outerHTML.slice(0, 80) ?? null };
    }
    return null;
  }, { markup, src: bsSlice() });

  test("INV-PROBE-SELECTOR-ROUNDTRIP tested for id-only trees (40 seeded pages with a unique id on every element)", async () => {
    let k = 0;
    await forAllAsync({ gen: (r) => treeArb.gen(r).replace(/<(\w+) /g, (_m, t) => `<${t} id="u${k++}" `).replace(/ id="[^u][^"]*"/g, "") }, async (m) => (await roundTrip(m)) === null, { runs: 40, label: "selector-id" });
  }, 30_000);
  test("INV-PROBE-SELECTOR-ROUNDTRIP checker rejects a selector builder that drops the id branch (mutant)", async () => {
    expect(bsSlice()).toContain('if (el.id) return "#" + CSS.escape(el.id);');
    const r = await page.evaluate(({ src }) => {
      const bs = new Function(src.replace('if (el.id) return "#" + CSS.escape(el.id);', "") + "\nreturn buildSelector;")() as (el: Element) => string;
      document.body.innerHTML = '<p id="a" data-slot="panel"></p><p id="b" data-slot="panel"></p>';
      return document.querySelector(bs(document.getElementById("b")!)) === document.getElementById("b");
    }, { src: bsSlice() });
    expect(r).toBe(false);
  });
  failing("INV-PROBE-SELECTOR-ROUNDTRIP: every element round-trips (seeded random trees, 40 pages)", async () => {
    await forAllAsync(treeArb, async (m) => (await roundTrip(m)) === null, { runs: 40, label: "selector" });
  }, 30_000);
  failing("INV-PROBE-SELECTOR-ROUNDTRIP minimal: two data-slot twins", async () => {
    expect(await roundTrip('<i data-slot="panel"></i><i data-slot="panel"></i>')).toBeNull(); // observed: sel i[data-slot="panel"] hits the 1st
  });
  failing("INV-PROBE-SELECTOR-ROUNDTRIP minimal: a Windows-path data-kiku-src", async () => {
    expect(await roundTrip('<b data-kiku-src="src\\App.tsx:3"></b>')).toBeNull(); // observed: hit null (\A is read as a CSS escape)
  });
  failing("INV-PROBE-SELECTOR-ROUNDTRIP impact: isFocusInside(selector of an open panel) is true while focus is in that panel", async () => {
    await load(`<!doctype html><body><div data-slot="panel"><button>a</button></div><div data-slot="panel"><button id="x">b</button></div></body>`);
    await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
    const r = await page.evaluate((src) => {
      const bs = new Function(src + "\nreturn buildSelector;")() as (el: Element) => string;
      (document.getElementById("x") as HTMLElement).focus();
      return window.__kikuProbe.isFocusInside(bs(document.querySelectorAll("[data-slot=panel]")[1]!));
    }, bsSlice());
    expect(r).toBe(true); // observed false: the oracle would report FOCUS_TRAP_ESCAPE for a dialog that traps correctly
  });

  // Colour syntaxes as Chromium's getComputedStyle returns them (measured, not assumed).
  test("precondition: Chromium serializes each 8-bit alpha as chromiumAlphaString(k) (256 values)", async () => {
    await load(`<!doctype html><body><i id="x">t</i></body>`);
    const got = await page.evaluate(() => Array.from({ length: 256 }, (_, k) => { const el = document.getElementById("x")!; el.style.color = `rgba(1, 2, 3, ${k / 255})`; const c = getComputedStyle(el).color; const m = c.startsWith("rgba") ? c.match(/,\s*([\d.]+)\)$/) : null; return m ? m[1] : "1"; }));
    expect(got).toEqual(Array.from({ length: 256 }, (_, k) => chromiumAlphaString(k)));
  });
  const COLOR_SYNTAX = ["#123", "#1234", "rgb(10.4, 20.6, 30.5)", "rgb(10 20 30 / 50%)", "hsl(120 50% 50% / .3)", "hwb(120 10% 10%)", "rebeccapurple", "transparent", "currentcolor",
    "oklch(0.5 0.1 120)", "oklch(50% 0.1 120 / 50%)", "oklch(0.5 0 none)", "oklab(0.5 0.1 0.1)", "lab(50% 20 30)", "lch(50% 30 120)",
    "color(srgb 0.5 0.5 0.5)", "color(display-p3 1 0 0)", "color-mix(in srgb, red, blue)", "color-mix(in oklab, black 50%, transparent)"];
  /** [computed string, the probe's parse of it run in the page with the real canvas fallback]. */
  const computedColors = () => {
    const body = probeColorSource();
    return page.evaluate(({ xs, body }) => {
      const { parseRgba } = new Function("document", body)(document) as { parseRgba: (c: string) => unknown };
      return xs.map((s) => { const el = document.getElementById("x")!; el.style.color = ""; el.style.color = s; const c = getComputedStyle(el).color; return [c, parseRgba(c)] as const; });
    }, { xs: COLOR_SYNTAX, body });
  };
  const parses = (s: string) => { try { return parseCssColor(s).rgba; } catch { return null; } };
  test("INV-PARITY-PARSE-COMPUTED: on every legacy rgb()/rgba() string Chromium returns, both parsers agree", async () => {
    await load(`<!doctype html><body><i id="x">t</i></body>`);
    const legacy = (await computedColors()).filter(([c]) => c.startsWith("rgb"));
    expect(legacy.length).toBe(9);
    for (const [c, p] of legacy) expect(p).toEqual(parses(c)!);
  });
  // Counterexample: the probe accepts oklch with `none`, oklab, lab, lch and color() (regex or canvas fallback, browser-probe.ts:9-84);
  // color.ts throws on all of them. findRuntimeContrastSuggestions re-parses measured.color with color.ts (oracle.ts:161-163) inside a try, so these
  // colours silently lose the ranked ink suggestions. Tailwind v4 opacity modifiers compile to color-mix(in oklab ...).
  failing("INV-PARITY-PARSE-COMPUTED: color.ts parses every computed colour the probe accepts", async () => {
    await load(`<!doctype html><body><i id="x">t</i></body>`);
    const rejected = (await computedColors()).filter(([c, p]) => p !== null && parses(c) === null).map(([c]) => c);
    // observed: ["oklch(0.5 0 none)","oklab(0.5 0.1 0.1)","lab(50 20 30)","lch(50 30 120)","color(srgb 0.5 0.5 0.5)","color(display-p3 1 0 0)","color(srgb 0.5 0 0.5)","oklab(0 0 0 / 0.5)"]
    expect(rejected).toEqual([]);
  });
});

// ===========================================================================
// 5. Custom elements (elements.ts) and the primitives runtime script
// ===========================================================================
/** Names the TypeScript checker cannot resolve in a classic script with ES2022 + DOM libs. Any module-scope capture shows up here. */
function unresolvedNames(script: string): string[] {
  const fileName = join(ROOT, "__kiku_runtime_check__.js");
  const options: ts.CompilerOptions = { allowJs: true, checkJs: true, noEmit: true, target: ts.ScriptTarget.ES2022, lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"], types: [], skipLibCheck: true };
  const host = ts.createCompilerHost(options), getSf = host.getSourceFile.bind(host);
  host.getSourceFile = (f, lang, ...rest) => (f === fileName ? ts.createSourceFile(f, script, lang) : getSf(f, lang, ...rest));
  host.fileExists = (f) => f === fileName || ts.sys.fileExists(f);
  host.readFile = (f) => (f === fileName ? script : ts.sys.readFile(f));
  const program = ts.createProgram([fileName], options, host);
  // 2304 Cannot find name, 2552 ... Did you mean, 2662/2663 ... Did you mean the (static) member
  return program.getSemanticDiagnostics(program.getSourceFile(fileName)).filter((d) => [2304, 2552, 2662, 2663].includes(d.code)).map((d) => ts.flattenDiagnosticMessageText(d.messageText, " "));
}
/** src/elements.ts emitted by tsc with tsconfig.build.json's target and module (what dist/ ships), without touching dist/.
 *  Served at /elements.js; the module path of every test below imports it. */
const tscElementsFiles = ["elements"] as const;
const tscElementsJs = new Map<string, string>();
const tscElement = (name: (typeof tscElementsFiles)[number]) => {
  if (!tscElementsJs.has(name)) tscElementsJs.set(name, ts.transpileModule(readFileSync(join(ROOT, `src/${name}.ts`), "utf8"), { fileName: `${name}.ts`, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, rewriteRelativeImportExtensions: true } }).outputText);
  return tscElementsJs.get(name)!;
};
const serveTscElements = () => { for (const f of tscElementsFiles) routes.set(`/${f}.js`, () => new Response(tscElement(f), { headers: { "content-type": "text/javascript" } })); };
const OVERLAY_CSS = `<style>kiku-dialog [data-slot=panel]:not([data-open]),kiku-popover [data-slot=panel]:not([data-open]),kiku-menu [data-slot=panel]:not([data-open]),kiku-select [data-slot=panel]:not([data-open]),kiku-combobox [data-slot=panel]:not([data-open]),kiku-tooltip [data-slot=panel]:not([data-open]){display:none}</style>`;
const RT_TAG = `<script>${noScriptClose(KIKU_ELEMENTS_RUNTIME_SCRIPT)}</script>`;
/** src/elements.ts implements the twelve elements twice: the classes inside defineKikuElements() (the module path) and the
 *  hand-written KIKU_ELEMENTS_RUNTIME_SCRIPT (the script path). A test that names a path drives that implementation only. */
type ElPath = "module" | "script";
const EL_PATHS = ["module", "script"] as const;
const bootFor = (path: ElPath) => path === "module"
  ? `<script type="module">import { defineKikuElements } from "/elements.js"; defineKikuElements(); window.__ready = 1;</script>`
  : `${RT_TAG}<script>window.__ready = 1;</script>`;
/** Loads `body` with the elements of one path defined at the end of <body>, and waits until the boot script has run. */
async function loadOn(path: ElPath, body: string, head = OVERLAY_CSS): Promise<void> {
  serveTscElements();
  await load(`<!doctype html><head>${head}</head><body>${body}${bootFor(path)}</body>`);
  await page.waitForFunction(() => (window as { __ready?: number }).__ready === 1, null, { timeout: 20_000 });
}
/** The same markup and the same steps on each path, one after the other in the shared page. */
async function onBothPaths<T>(body: string, observe: (path: ElPath) => Promise<T>, head?: string): Promise<{ module: T; script: T }> {
  const out: Partial<Record<ElPath, T>> = {};
  for (const path of EL_PATHS) { await loadOn(path, body, head); out[path] = await observe(path); }
  return out as { module: T; script: T };
}
const both = <T,>(v: T) => ({ module: v, script: v });
const WIDGETS = `
<kiku-dialog><button data-slot="trigger" id="dt">Dialog</button><div data-slot="panel" id="dp"><h2 data-slot="title">T</h2><button id="da">A</button><button id="db">B</button><button data-slot="close" id="dc">x</button></div></kiku-dialog>
<kiku-tabs><div data-slot="list"><button data-slot="tab" id="t0">a</button><button data-slot="tab" id="t1">b</button><button data-slot="tab" id="t2">c</button></div><div data-slot="panel">pa</div><div data-slot="panel">pb</div><div data-slot="panel">pc</div></kiku-tabs>
<kiku-menu><button data-slot="trigger" id="mt">Menu</button><div data-slot="panel" id="mp"><button data-slot="item">m1</button><button data-slot="item">m2</button><button data-slot="item">m3</button></div></kiku-menu>
<kiku-accordion><button data-slot="trigger" id="a0">x</button><div data-slot="panel">ax</div><button data-slot="trigger" id="a1">y</button><div data-slot="panel">ay</div></kiku-accordion>
<kiku-select><button data-slot="trigger" id="st">pick</button><div data-slot="panel" id="sp"><button data-slot="item">One</button><button data-slot="item">Two</button><button data-slot="item">Three</button></div></kiku-select>
<kiku-popover><button data-slot="trigger" id="pt">Pop</button><div data-slot="panel" id="pp"><button id="pb">in</button></div></kiku-popover>
<kiku-combobox><input data-slot="input" id="ci"><div data-slot="panel" id="cp"><div data-slot="option">alpha</div><div data-slot="option">beta</div><div data-slot="option">gamma</div></div></kiku-combobox>
<kiku-switch aria-label="Wifi"></kiku-switch>`;
const FOCUS_START = ["#dt", "#t0", "#mt", "#a0", "#st", "#pt", "#ci"];
const KEYS = ["Tab", "Shift+Tab", "Enter", " ", "Escape", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End", "a"];
/** One snapshot for the keyboard-contract invariants. "Visible" means the attribute state kiku's CSS keys on (data-open / hidden), not layout. */
const contractState = () => page.evaluate(() => {
  const active = document.activeElement as HTMLElement | null;
  const dp = document.getElementById("dp")!;
  const tabsOk = Array.from(document.querySelectorAll("kiku-tabs")).every((t) => {
    const tabs = Array.from(t.querySelectorAll('[role="tab"]'));
    const stops = tabs.filter((x) => x.getAttribute("tabindex") === "0"), sel = tabs.filter((x) => x.getAttribute("aria-selected") === "true");
    const shown = Array.from(t.querySelectorAll('[role="tabpanel"]')).filter((p) => !p.hasAttribute("hidden"));
    return stops.length === 1 && sel.length === 1 && stops[0] === sel[0] && shown.length === 1 && shown[0]!.id === sel[0]!.getAttribute("aria-controls");
  });
  const expandedOk = Array.from(document.querySelectorAll("[aria-expanded][aria-controls]")).every((tr) => {
    const p = document.getElementById(tr.getAttribute("aria-controls")!);
    if (!p) return false;
    const open = tr.closest("kiku-accordion") ? !p.hasAttribute("hidden") : p.hasAttribute("data-open");
    return (tr.getAttribute("aria-expanded") === "true") === open;
  });
  const sw = document.querySelector("kiku-switch")!, ctrl = sw.querySelector('[role="switch"]')!;
  const switchOk = (ctrl.getAttribute("aria-checked") === "true") === ctrl.hasAttribute("data-checked") && ctrl.hasAttribute("data-checked") === sw.hasAttribute("checked");
  const open = ["dp", "pp", "mp", "sp", "cp"].filter((id) => document.getElementById(id)!.hasAttribute("data-open"));
  return { active: active?.id ?? "", modalTrapped: !dp.hasAttribute("data-open") || dp.contains(active), tabsOk, expandedOk, switchOk, open };
});
const TRIGGER_OF: Record<string, string> = { dp: "dt", pp: "pt", mp: "mt", sp: "st", cp: "ci" };
const attrSnap = () => page.evaluate(() => Array.from(document.querySelectorAll("body *")).filter((e) => e.tagName !== "SCRIPT").map((e) => e.tagName + Array.from(e.attributes).filter((a) => a.name !== "style").map((a) => ` ${a.name}=${a.value}`).sort().join("")).join("\n"));
const activeId = () => page.evaluate(() => document.activeElement?.id ?? "");
const highlighted = () => page.evaluate(() => Array.from(document.querySelectorAll("[data-highlighted]")).map((e) => e.textContent));

// INV-EL-SAME-PATHS, counterexample. Every place found where the two implementations of src/elements.ts disagree, each with
// the result observed on each path. Found by reading the classes against the script element by element and lifecycle
// callback by lifecycle callback, and by replaying the differential suite's seeded sequences on both paths of this one tree
// (which surfaced nothing beyond this list). It is what was found, not a proof that nothing else differs.
interface PathDisagreement { readonly id: string; readonly body: string; readonly observe: (path: ElPath) => Promise<unknown>; readonly module: unknown; readonly script: unknown }
const SLOTLESS_CALLS = ["open", "close", "toggle", "selectTab", "toggleItem", "setChecked", "selectValue", "=value"] as const;
const PATH_DISAGREEMENTS: PathDisagreement[] = [
  {
    // KikuElementBase subclasses return when dataset.kikuElMounted === "1"; the script's classes return on any non-empty value.
    id: "mount flag with a value other than 1",
    body: `<kiku-dialog id="h" data-kiku-el-mounted="yes"><button data-slot="trigger" id="dt">Open</button><div data-slot="panel" id="dp"><button>A</button></div></kiku-dialog>`,
    observe: async () => { await page.click("#dt"); return page.evaluate(() => ({ flag: document.getElementById("h")!.dataset.kikuElMounted, open: document.getElementById("dp")!.hasAttribute("data-open") })); },
    module: { flag: "1", open: true }, script: { flag: "yes", open: false },
  },
  {
    // KikuDialogElement calls ensureId(title) before it checks aria-labelledby; the script calls eid(tl) only when the panel has none.
    id: "dialog title id when the panel has aria-labelledby",
    body: `<span id="mine">Mine</span><kiku-dialog><button data-slot="trigger">Open</button><div data-slot="panel" aria-labelledby="mine"><h2 data-slot="title">T</h2></div></kiku-dialog><kiku-popover><button data-slot="trigger">P</button><div data-slot="panel">x</div></kiku-popover>`,
    observe: () => page.evaluate(() => ({ title: document.querySelector("h2")!.id, popoverPanel: document.querySelector("kiku-popover [data-slot=panel]")!.id })),
    module: { title: "kiku-dlg-title-2", popoverPanel: "kiku-pop-panel-3" }, script: { title: "", popoverPanel: "kiku-pop-panel-2" },
  },
  {
    // KikuTabsElement queries [data-slot=list] and falls back to [role=tablist]; the script takes the first match of either.
    id: "tabs list lookup with a role=tablist before the list slot",
    body: `<kiku-tabs><div role="tablist"><button role="tab">r1</button><button role="tab">r2</button></div><div data-slot="list"><button data-slot="tab">s1</button><button data-slot="tab">s2</button></div><div data-slot="panel">p1</div><div data-slot="panel">p2</div></kiku-tabs>`,
    observe: () => page.evaluate(() => Array.from(document.querySelectorAll("[aria-selected]")).map((t) => `${t.textContent}=${t.getAttribute("aria-selected")}`)),
    module: ["s1=true", "s2=false"], script: ["r1=true", "r2=false"],
  },
  {
    // KikuTabsElement maps a non-finite default-index to 0; the script clamps Infinity to the last tab.
    id: "tabs default-index=Infinity",
    body: `<kiku-tabs default-index="Infinity"><div data-slot="list"><button data-slot="tab">a</button><button data-slot="tab">b</button><button data-slot="tab">c</button></div></kiku-tabs>`,
    observe: () => page.evaluate(() => document.querySelector('[aria-selected="true"]')!.textContent),
    module: "a", script: "c",
  },
  {
    // KikuMenuElement's panel keydown handles Home and End; the script's menu handles neither, so the keys keep their default.
    id: "menu Home and End",
    body: WIDGETS,
    observe: async () => {
      await page.evaluate(() => { (window as unknown as { __prevented: boolean[] }).__prevented = []; window.addEventListener("keydown", (e) => (window as unknown as { __prevented: boolean[] }).__prevented.push(e.defaultPrevented)); });
      await page.click("#mt"); await page.keyboard.press("End"); const afterEnd = await highlighted();
      await page.keyboard.press("ArrowUp"); await page.keyboard.press("Home");
      return { afterEnd, afterHome: await highlighted(), prevented: await page.evaluate(() => (window as unknown as { __prevented: boolean[] }).__prevented) };
    },
    module: { afterEnd: ["m3"], afterHome: ["m1"], prevented: [true, true, true] }, script: { afterEnd: ["m1"], afterHome: ["m3"], prevented: [false, true, false] },
  },
  {
    // KikuSwitchElement labels a created control with aria-label ?? text; the script uses aria-label || text.
    id: "switch with aria-label empty",
    body: `<kiku-switch aria-label="">Wifi</kiku-switch>`,
    observe: () => page.evaluate(() => document.querySelector('[role="switch"]')!.getAttribute("aria-label")),
    module: null, script: "Wifi",
  },
  {
    // KikuSelectElement.selectIndex takes data-value ?? text; the script's selectIndex takes data-value || text.
    id: "select option with data-value empty",
    body: `<kiku-select id="s"><button data-slot="trigger" id="st">Pick</button><div data-slot="panel"><button data-slot="item" data-value="" id="o0">Nothing</button><button data-slot="item">Some</button></div></kiku-select>`,
    observe: async () => { await page.click("#st"); await page.click("#o0"); return page.evaluate(() => { const s = document.getElementById("s") as HTMLElement & { value: string }; return { attr: s.getAttribute("value"), value: s.value }; }); },
    module: { attr: "", value: "" }, script: { attr: "Nothing", value: "Nothing" },
  },
  {
    // The value getter: data-value ?? value ?? "" on the module path, data-value || value || "" on the script path.
    id: "select value getter with data-value empty",
    body: `<kiku-select id="s" data-value="" value="x"><button data-slot="trigger">Pick</button><div data-slot="panel"><button data-slot="item" data-value="a">A</button></div></kiku-select>`,
    observe: () => page.evaluate(() => (document.getElementById("s") as HTMLElement & { value: string }).value),
    module: "", script: "x",
  },
  {
    // KikuComboboxElement matches the value attribute and chooses with data-value ?? text; the script with data-value || text.
    id: "combobox option with data-value empty",
    body: `<kiku-combobox id="c" value=""><input data-slot="input" id="ci"><div data-slot="panel"><div data-slot="option" data-value="" id="o0">none</div><div data-slot="option">alpha</div></div></kiku-combobox>`,
    observe: async () => {
      const initial = await page.inputValue("#ci");
      await page.click("#ci"); await page.click("#o0");
      return { initial, chosen: await page.evaluate(() => document.getElementById("c")!.getAttribute("value")) };
    },
    module: { initial: "none", chosen: "" }, script: { initial: "", chosen: "none" },
  },
  {
    // KikuComboboxElement calls preventDefault on every ArrowUp; the script only when an option is visible.
    id: "combobox ArrowUp with no visible option",
    body: WIDGETS,
    observe: async () => { await page.focus("#ci"); await page.keyboard.type("zzz"); await page.keyboard.press("ArrowUp"); return page.evaluate(() => (document.getElementById("ci") as HTMLInputElement).selectionStart); },
    module: 3, script: 0,
  },
  {
    // KikuMenuElement keeps activeIdx (a class field) across disconnect and reconnect; the script sets _idx = 0 in connectedCallback.
    id: "menu highlight index after the element is removed and inserted again",
    body: WIDGETS,
    observe: async () => {
      await page.click("#mt"); await page.keyboard.press("ArrowDown");
      await page.evaluate(() => { const m = document.querySelector("kiku-menu")!; m.remove(); document.body.append(m); (m.querySelector("[data-slot=item]") as HTMLElement).focus(); });
      await page.keyboard.press("ArrowDown");
      return highlighted();
    },
    module: ["m3"], script: ["m2"],
  },
  {
    // The same for KikuSelectElement.highlightedIdx against the script's _idx.
    id: "select highlight index after the element is removed and inserted again",
    body: WIDGETS,
    observe: async () => {
      await page.click("#st"); await page.keyboard.press("ArrowDown");
      await page.evaluate(() => { const s = document.querySelector("kiku-select")!; s.remove(); document.body.append(s); (s.querySelector("[data-slot=item]") as HTMLElement).focus(); });
      await page.keyboard.press("ArrowDown");
      return highlighted();
    },
    module: ["Three"], script: ["Two"],
  },
  {
    // The classes initialise their fields to null or [] and every public method checks them; the script's methods read
    // this._pn, this._tabs, this._trigs or this._opts, which stay undefined until a mount with slots.
    id: "public calls on an element with no slots or never connected",
    body: KIKU_ELEMENT_TAGS.map((tag) => `<${tag}></${tag}>`).join(""),
    observe: () => page.evaluate(({ tags, calls }) => {
      const threw: string[] = [];
      for (const tag of tags) for (const [state, el] of [["no slots", document.querySelector(tag)!], ["never connected", document.createElement(tag)]] as const) {
        const h = el as unknown as Record<string, unknown>;
        for (const c of calls) {
          try {
            if (c === "=value") { if ("value" in h) h.value = "x"; }
            else if (typeof h[c] === "function") (h[c] as (a: unknown) => void).call(h, c === "setChecked" ? true : c === "selectValue" ? "x" : 0);
          } catch (e) { threw.push(`${state} ${tag}.${c} ${(e as Error).constructor.name}`); }
        }
      }
      return threw;
    }, { tags: [...KIKU_ELEMENT_TAGS], calls: [...SLOTLESS_CALLS] }),
    module: [],
    script: [
      ...["kiku-dialog", "kiku-popover", "kiku-tabs", "kiku-menu", "kiku-accordion", "kiku-drawer", "kiku-select"].flatMap((tag) => ["no slots", "never connected"].flatMap((state) => ({
        "kiku-dialog": ["open", "close", "toggle"], "kiku-popover": ["open", "close", "toggle"], "kiku-menu": ["open", "close", "toggle"], "kiku-drawer": ["open", "close", "toggle"],
        "kiku-tabs": ["selectTab"], "kiku-accordion": state === "never connected" ? ["toggleItem"] : [], "kiku-select": ["selectValue", "=value"],
      } as Record<string, string[]>)[tag]!.map((c) => `${state} ${tag}.${c} TypeError`))),
    ],
  },
  {
    // The script stores defineAll at window.__kikuDefineElements and, when that name is already truthy, calls it instead of
    // defining. Named access on window makes an element with that id truthy: the call throws and nothing is registered.
    id: "an element with id __kikuDefineElements",
    body: `<div id="__kikuDefineElements"></div><kiku-switch aria-label="s"></kiku-switch>`,
    observe: () => page.evaluate(() => ({ defined: customElements.get("kiku-switch") !== undefined, controls: document.querySelectorAll('[role="switch"]').length })),
    module: { defined: true, controls: 1 }, script: { defined: false, controls: 0 },
  },
  {
    // Internal names: the classes are named and use fields such as triggerEl and methods such as listen, highlight and
    // filterOptions; the script's classes are anonymous and use _tr, on, _hi, hi and filter. Only the script sets a global.
    id: "class names, instance member names and the global the script sets",
    body: WIDGETS,
    observe: () => page.evaluate(() => {
      const names = (h: Element) => { const n = new Set(Object.getOwnPropertyNames(h)); for (let p = Object.getPrototypeOf(h); p && p !== HTMLElement.prototype; p = Object.getPrototypeOf(p)) for (const x of Object.getOwnPropertyNames(p)) n.add(x); return [...n].sort(); };
      return { dialogClass: customElements.get("kiku-dialog")!.name, dialog: names(document.querySelector("kiku-dialog")!), comboboxFilter: ["filterOptions", "filter"].filter((m) => typeof (document.querySelector("kiku-combobox") as unknown as Record<string, unknown>)[m] === "function"), global: typeof (window as { __kikuDefineElements?: unknown }).__kikuDefineElements };
    }),
    module: { dialogClass: "KikuDialogElement", dialog: ["backdropEl", "cleanups", "close", "connectedCallback", "constructor", "disconnectedCallback", "listen", "open", "panelEl", "toggle", "triggerEl"], comboboxFilter: ["filterOptions"], global: "undefined" },
    script: { dialogClass: "", dialog: ["_bd", "_offs", "_pn", "_tr", "close", "connectedCallback", "constructor", "disconnectedCallback", "on", "open", "toggle"], comboboxFilter: ["filter"], global: "function" },
  },
];

describe("custom elements", () => {
  // INV-EL-CLOSED, deductive by static check. KIKU_ELEMENTS_RUNTIME_SCRIPT is a hand-written template literal in
  // src/elements.ts whose one substitution, FOCUSABLE_SELECTOR, is filled in when the module is evaluated, so the shipped
  // text holds the selector itself. The TypeScript checker parses that text as a classic script and resolves every
  // identifier against ES2022 + DOM globals and the script's own scopes: no unresolved name means the script reads nothing
  // from elements.ts (ensureId, addMissingClasses, nextUid ...). The tsc emit (what dist ships) exports the same string.
  test("INV-EL-CLOSED: KIKU_ELEMENTS_RUNTIME_SCRIPT has no free name beyond ES2022 + DOM globals, and the tsc emit exports the same text", async () => {
    expect(unresolvedNames(KIKU_ELEMENTS_RUNTIME_SCRIPT)).toEqual([]);
    for (const f of tscElementsFiles) writeFileSync(join(scratch, `${f}.js`), tscElement(f));
    const mod = (await import(join(scratch, "elements.js"))) as { KIKU_ELEMENTS_RUNTIME_SCRIPT: string };
    expect(mod.KIKU_ELEMENTS_RUNTIME_SCRIPT).toBe(KIKU_ELEMENTS_RUNTIME_SCRIPT);
  }, 60_000);
  test("INV-EL-CLOSED checker rejects a script that calls the module's ensureId instead of its own eid (mutant)", () => {
    const mutant = KIKU_ELEMENTS_RUNTIME_SCRIPT.replace("eid(pn, 'kiku-dlg-panel')", "ensureId(pn, 'kiku-dlg-panel')");
    expect(mutant).not.toBe(KIKU_ELEMENTS_RUNTIME_SCRIPT);
    expect(unresolvedNames(mutant).join(" ")).toContain("ensureId");
  }, 60_000);

  // INV-EL-IDEMPOTENT-DEFINE. Deductive. Module path: defineKikuElements() loops over KIKU_ELEMENT_TAGS and calls
  // reg.define(tag) only when reg.get(tag) is undefined, so a call after any earlier definition defines nothing and lists
  // every tag as skipped. Script path: the first load stores its defineAll at window.__kikuDefineElements; a later load
  // finds it and calls it instead of building new classes, and defineAll wraps each customElements.define in
  // `if (!customElements.get(tag))`. Either way each tag keeps its first class, and listeners are bound only in
  // connectedCallback, which the browser runs once per insertion of an element whatever the number of define attempts.
  // Precondition on the script path: no element named __kikuDefineElements (see INV-EL-SAME-PATHS). Tested: both orders.
  test("INV-EL-IDEMPOTENT-DEFINE: defineKikuElements twice, then the runtime script twice: one registration, one listener", async () => {
    serveTscElements();
    await load(`<!doctype html><body>${WIDGETS}<script type="module">
      import { defineKikuElements, KIKU_ELEMENTS_RUNTIME_SCRIPT as RT } from "/elements.js";
      const r1 = defineKikuElements(), cls = customElements.get("kiku-accordion"), r2 = defineKikuElements();
      (0, eval)(RT); (0, eval)(RT);
      window.__res = { r1, r2, sameClass: customElements.get("kiku-accordion") === cls, global: typeof window.__kikuDefineElements };
    </script></body>`);
    await page.waitForFunction(() => (window as { __res?: unknown }).__res);
    const res = await page.evaluate(() => (window as unknown as { __res: unknown }).__res);
    expect(res).toEqual({ r1: { registered: [...KIKU_ELEMENT_TAGS], skipped: [] }, r2: { registered: [], skipped: [...KIKU_ELEMENT_TAGS] }, sameClass: true, global: "function" });
    await page.click("#a0");
    expect(await page.getAttribute("#a0", "aria-expanded")).toBe("true");
  }, 30_000);
  test("INV-EL-IDEMPOTENT-DEFINE: the runtime script twice, then defineKikuElements: one registration, one listener", async () => {
    serveTscElements();
    await load(`<!doctype html><body>${WIDGETS}${RT_TAG}<script>window.__cls = customElements.get("kiku-accordion");</script>${RT_TAG}<script type="module">
      import { defineKikuElements } from "/elements.js";
      window.__res = { r: defineKikuElements(), sameClass: customElements.get("kiku-accordion") === window.__cls };
    </script></body>`);
    await page.waitForFunction(() => (window as { __res?: unknown }).__res);
    expect(await page.evaluate(() => (window as unknown as { __res: unknown }).__res)).toEqual({ r: { registered: [], skipped: [...KIKU_ELEMENT_TAGS] }, sameClass: true });
    await page.click("#a0");
    expect(await page.getAttribute("#a0", "aria-expanded")).toBe("true");
  }, 30_000);

  // INV-EL-SAME-PATHS. The control pins each recorded observation, so a page that fails to boot or a step that times out
  // cannot pass for a disagreement; each counterexample then asserts that the two paths agree on that entry.
  test("INV-EL-SAME-PATHS control: each listed disagreement is observed as recorded on each path", async () => {
    for (const d of PATH_DISAGREEMENTS) expect({ id: d.id, ...(await onBothPaths(d.body, d.observe)) }).toEqual({ id: d.id, module: d.module, script: d.script });
  }, 180_000);
  for (const d of PATH_DISAGREEMENTS) {
    failing(`INV-EL-SAME-PATHS (${d.id}): the module path and the runtime-script path agree`, async () => {
      const obs = await onBothPaths(d.body, d.observe);
      expect(obs.script).toEqual(obs.module);
    }, 60_000);
  }
  // Not a disagreement on this file: the generated-id counter. nextUid is module scope and the script's uid lives in the
  // closure that a second load reuses through window.__kikuDefineElements, so a second define or load followed by a late
  // insert numbers ids the same way on both paths.
  test("INV-EL-SAME-PATHS control: a second define or load, then a late insert, gives the same ids on both paths", async () => {
    const ids = await onBothPaths(`<kiku-dialog><button data-slot="trigger">Open</button><div data-slot="panel"><button>A</button></div></kiku-dialog>`, async (path) => {
      if (path === "module") await page.addScriptTag({ type: "module", content: `import { defineKikuElements } from "/elements.js"; defineKikuElements(); window.__again = 1;` });
      else await page.addScriptTag({ content: `${KIKU_ELEMENTS_RUNTIME_SCRIPT}; window.__again = 1;` });
      await page.waitForFunction(() => (window as { __again?: number }).__again === 1);
      await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", `<kiku-popover><button data-slot="trigger">P</button><div data-slot="panel">x</div></kiku-popover><kiku-tabs><div data-slot="list"><button data-slot="tab">a</button></div><div data-slot="panel">p</div></kiku-tabs>`));
      return page.evaluate(() => Array.from(document.querySelectorAll("[id]")).map((e) => e.id));
    });
    expect(ids.module).toEqual(["kiku-dlg-panel-1", "kiku-pop-panel-2", "kiku-tab-0-3", "kiku-tabpanel-0-4"]);
    expect(ids.script).toEqual(ids.module);
  }, 60_000);

  // INV-EL-KEYBOARD, tested on each path: 25 seeded sequences of 10 real key presses from a random trigger, on markup whose
  // focusables are all visible. After every key: an open modal holds focus; each tablist has exactly one tab stop, one
  // selected tab and one shown panel; aria-expanded equals the panel's open attribute for every trigger; the switch's three
  // checked flags agree; and an overlay that Escape closed returns focus to its trigger. Not covered: pointer input, nested
  // widgets, hidden focusables.
  for (const path of EL_PATHS) {
    test(`INV-EL-KEYBOARD tested over 25 sequences x 10 keys (${path} path)`, async () => {
      await loadOn(path, WIDGETS);
      await forAllAsync({ gen: (r) => ({ start: r.pick(FOCUS_START), keys: Array.from({ length: 10 }, () => r.pick(KEYS)) }) }, async ({ start, keys }) => {
        await page.reload(); await page.waitForFunction(() => (window as { __ready?: number }).__ready === 1); await page.focus(start);
        for (const key of keys) {
          const before = await contractState();
          await page.keyboard.press(key);
          const after = await contractState();
          expect({ key, ...after, open: undefined, active: undefined }).toEqual({ key, modalTrapped: true, tabsOk: true, expandedOk: true, switchOk: true, open: undefined, active: undefined });
          if (key === "Escape") for (const id of before.open) if (!after.open.includes(id)) expect(after.active).toBe(TRIGGER_OF[id]!);
        }
      }, { runs: 25, seed: 0xc0ffee, label: `keyboard-${path}` });
    }, 180_000);
  }
  // The mutant edits the script text, so it runs on the script path only.
  test("INV-EL-KEYBOARD checker rejects a dialog whose Tab trap is removed (mutant, script path)", async () => {
    // the dialog is the first class in the script, so the first Tab branch is its trap
    const mutant = KIKU_ELEMENTS_RUNTIME_SCRIPT.replace("if (e.key === 'Tab') {", "if (e.key === '__no_Tab__') {");
    expect(mutant).not.toBe(KIKU_ELEMENTS_RUNTIME_SCRIPT);
    await load(`<!doctype html><head>${OVERLAY_CSS}</head><body>${WIDGETS}<script>${noScriptClose(mutant)}</script></body>`);
    await page.click("#dt");
    for (let i = 0; i < 3; i++) await page.keyboard.press("Tab");
    expect((await contractState()).modalTrapped).toBe(false);
  }, 30_000);

  // The counterexamples below are defects of both implementations. Each runs the same markup and steps on both paths and
  // asserts the invariant for both, so KIKU_INV_SHOW=1 prints the observation of each path.

  // Counterexample: the dialog's panel keydown handler (KikuDialogElement, and the script's kiku-dialog class) traps Tab by
  // comparing activeElement with the last match of FOCUSABLE_SELECTOR, which matches input[type=hidden] and display:none
  // buttons. A form ending in a hidden input lets Tab leave the open modal. Drawer and alert dialog share the handler text.
  failing("INV-EL-MODAL-TRAP: Tab from the last visible control of an open dialog stays inside (trailing hidden input)", async () => {
    const obs = await onBothPaths(`<kiku-dialog><button data-slot="trigger" id="dt">Open</button><div data-slot="panel" id="dp"><button id="da">A</button><button id="db">B</button><input type="hidden" name="csrf" value="1"></div></kiku-dialog><button id="after">after</button>`, async () => {
      await page.click("#dt"); await page.keyboard.press("Tab");
      const first = await activeId();
      await page.keyboard.press("Tab");
      return [first, await activeId()];
    });
    expect(obs).toEqual(both(["db", "da"])); // observed ["db", "after"] on both paths
  }, 60_000);
  // Counterexample: open() focuses the panel when it has no focusable child, and the panel has tabindex=-1 (set in
  // connectedCallback), so a click on its padding focuses it too. Shift+Tab from the panel is not trapped, because the
  // handler only wraps when activeElement is the first focusable.
  failing("INV-EL-MODAL-TRAP: Shift+Tab with focus on the dialog panel itself stays inside", async () => {
    const obs = await onBothPaths(`<kiku-dialog><button data-slot="trigger" id="dt">Open</button><div data-slot="panel" id="dp"><button id="da">A</button></div></kiku-dialog>`, async () => {
      await page.click("#dt");
      await page.evaluate(() => (document.getElementById("dp") as HTMLElement).focus());
      await page.keyboard.press("Shift+Tab");
      return page.evaluate(() => document.getElementById("dp")!.contains(document.activeElement));
    });
    expect(obs).toEqual(both(true)); // observed false on both paths: focus leaves the panel
  }, 60_000);
  // Same trap code is duplicated in KIKU_PRIMITIVES_RUNTIME_SCRIPT (primitives.ts:539-554), so markup from dialogAttrs has it too.
  failing("INV-EL-MODAL-TRAP (primitives runtime): Tab from the last visible control stays inside", async () => {
    const a = dialogAttrs({ id: "pd" }), at = (o: Record<string, unknown>) => Object.entries(toHtmlAttrs(o)).map(([k, v]) => (v === true ? k : `${k}="${v}"`)).join(" ");
    await load(`<!doctype html><body><div ${at(a.root)}><button ${at(a.trigger)}>Open</button><div ${at(a.panel)}><h2 ${at(a.title)}>T</h2><button id="pa">A</button><button ${at(a.close)} id="pc">x</button><input type="hidden" name="t"></div></div><button id="after">after</button><script>${noScriptClose(KIKU_PRIMITIVES_RUNTIME_SCRIPT)}</script></body>`);
    await page.click('[data-slot="trigger"]'); await page.keyboard.press("Tab"); await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.getElementById("pd-panel")!.contains(document.activeElement))).toBe(true); // observed: #after
  }, 30_000);

  // Counterexample, script path only: connectedCallback sets the mount flag before it looks for slots and never retries. With
  // the runtime script in <head>, the parser runs connectedCallback before the children exist: the dialog returns early for
  // missing slots and stays inert, and the switch builds a second control next to the author's. A <script type="module"> is
  // deferred, so the same placement does not reach the module path; the next test measures the shared cause on both paths.
  failing("INV-EL-PARSE-ORDER: the runtime script in <head> gives working widgets", async () => {
    await load(`<!doctype html><head>${RT_TAG}</head><body><kiku-dialog><button data-slot="trigger" id="dt">Open</button><div data-slot="panel" id="dp"><button>A</button></div></kiku-dialog><kiku-switch aria-label="s"><button role="switch">x</button></kiku-switch></body>`);
    await page.click("#dt");
    expect(await page.evaluate(() => ({ open: document.getElementById("dp")!.hasAttribute("data-open"), switches: document.querySelectorAll('kiku-switch [role="switch"]').length })))
      .toEqual({ open: true, switches: 1 }); // observed { open: false, switches: 2 }
  }, 30_000);
  failing("INV-EL-PARSE-ORDER (children after connect): a host inserted before its children gives working widgets", async () => {
    const obs = await onBothPaths("", async () => {
      await page.evaluate(() => {
        const d = document.createElement("kiku-dialog"), s = document.createElement("kiku-switch");
        s.setAttribute("aria-label", "s");
        document.body.append(d, s);
        d.insertAdjacentHTML("beforeend", `<button data-slot="trigger" id="dt">Open</button><div data-slot="panel" id="dp"><button>A</button></div>`);
        s.insertAdjacentHTML("beforeend", `<button role="switch">x</button>`);
      });
      await page.click("#dt");
      return page.evaluate(() => ({ open: document.getElementById("dp")!.hasAttribute("data-open"), switches: document.querySelectorAll('kiku-switch [role="switch"]').length }));
    });
    expect(obs).toEqual(both({ open: true, switches: 1 })); // observed { open: false, switches: 2 } on both paths
  }, 60_000);
  // Counterexample: the accordion collects its triggers with this.querySelectorAll('[data-slot="trigger"]'), which includes a
  // nested accordion's triggers; outer and inner both bind a click toggler to the inner trigger, so one click toggles twice.
  failing("INV-EL-NESTED-ACCORDION: one click on a nested accordion trigger opens its panel", async () => {
    const obs = await onBothPaths(`<kiku-accordion><button data-slot="trigger" id="o0">O</button><div data-slot="panel"><kiku-accordion><button data-slot="trigger" id="i0">I</button><div data-slot="panel" id="ip">in</div></kiku-accordion></div></kiku-accordion>`, async () => {
      await page.click("#o0"); await page.click("#i0");
      return page.evaluate(() => [document.getElementById("i0")!.getAttribute("aria-expanded"), document.getElementById("ip")!.hasAttribute("hidden")]);
    });
    expect(obs).toEqual(both(["true", false])); // observed ["false", true] on both paths
  }, 60_000);
  // Counterexample: the tabs pair tabs with this.querySelectorAll('[data-slot="panel"], [role="tabpanel"]') by index, which
  // includes a nested tabs' panels; the outer second tab controls the inner first panel and the outer second panel is never hidden.
  failing("INV-EL-NESTED-TABS: each outer tab controls its own outer panel", async () => {
    const obs = await onBothPaths(`<kiku-tabs><div data-slot="list"><button data-slot="tab" id="o0">A</button><button data-slot="tab" id="o1">B</button></div><div data-slot="panel" id="op0"><kiku-tabs><div data-slot="list"><button data-slot="tab">a</button><button data-slot="tab">b</button></div><div data-slot="panel" id="ip0">ia</div><div data-slot="panel" id="ip1">ib</div></kiku-tabs></div><div data-slot="panel" id="op1">B body</div></kiku-tabs>`,
      () => page.evaluate(() => [document.getElementById("o1")!.getAttribute("aria-controls"), document.getElementById("op1")!.hasAttribute("hidden")]));
    expect(obs).toEqual(both(["op1", true])); // observed ["ip0", false] on both paths
  }, 60_000);
  // Counterexample: connectedCallback clamps default-index to [0, tabs - 1] but does not truncate it, and selectTab marks the
  // tab whose index equals it exactly, so a non-integer index selects no tab.
  failing("INV-EL-ROVING: kiku-tabs default-index=\"1.5\" still leaves exactly one tab stop", async () => {
    const obs = await onBothPaths(`<kiku-tabs default-index="1.5"><div data-slot="list"><button data-slot="tab">a</button><button data-slot="tab">b</button><button data-slot="tab">c</button></div></kiku-tabs>`,
      () => page.evaluate(() => document.querySelectorAll('[role="tab"][tabindex="0"]').length));
    expect(obs).toEqual(both(1)); // observed 0 on both paths
  }, 60_000);
  // Counterexample: ensureId (module) and eid (script) assign prefix + "-" + counter without checking the document, so an
  // author id of the same shape is duplicated.
  failing("INV-EL-ID-UNIQUE: generated ids never duplicate an id already in the document", async () => {
    const obs = await onBothPaths(`<p id="kiku-tab-0-1">author</p><kiku-tabs><div data-slot="list"><button data-slot="tab">a</button></div><div data-slot="panel">p</div></kiku-tabs>`,
      () => page.evaluate(() => document.querySelectorAll('[id="kiku-tab-0-1"]').length));
    expect(obs).toEqual(both(1)); // observed 2 on both paths
  }, 60_000);
  // INV-EL-OPEN-CLOSE-RESTORE: open then Escape returns every attribute to its post-mount value. Holds for dialog, popover
  // and menu on both paths (checked here). Counterexample for select and combobox: close() leaves data-highlighted on the
  // highlighted option; select, combobox and tooltip also keep the inline left/top their open() wrote.
  test("INV-EL-OPEN-CLOSE-RESTORE holds for dialog, popover and menu on both paths (style attribute excluded)", async () => {
    for (const path of EL_PATHS) {
      await loadOn(path, WIDGETS);
      for (const t of ["#dt", "#pt", "#mt"]) {
        const before = await attrSnap();
        await page.click(t); await page.keyboard.press("Escape");
        expect({ path, t, after: await attrSnap() }).toEqual({ path, t, after: before });
      }
    }
  }, 60_000);
  failing("INV-EL-OPEN-CLOSE-RESTORE: select open then Escape restores attributes (style excluded)", async () => {
    const obs = await onBothPaths(WIDGETS, async () => { const before = (await attrSnap()).split("\n"); await page.click("#st"); await page.keyboard.press("Escape"); return (await attrSnap()).split("\n").filter((l) => !before.includes(l)); });
    expect(obs).toEqual(both([])); // observed on both paths: the first option's line, now with data-highlighted=
  }, 60_000);
  failing("INV-EL-OPEN-CLOSE-RESTORE: combobox open then Escape restores attributes (style excluded)", async () => {
    const obs = await onBothPaths(WIDGETS, async () => { const before = (await attrSnap()).split("\n"); await page.click("#ci"); await page.keyboard.press("Escape"); return (await attrSnap()).split("\n").filter((l) => !before.includes(l)); });
    expect(obs).toEqual(both([])); // observed on both paths: the first option's line, now with data-highlighted=
  }, 60_000);
  failing("INV-EL-OPEN-CLOSE-RESTORE strict: tooltip, select and combobox leave no inline style after open then close", async () => {
    const obs = await onBothPaths(`${WIDGETS}<kiku-tooltip><button data-slot="anchor" id="ta">tip</button><div data-slot="panel" id="tp">hello</div></kiku-tooltip>`, async () => {
      await page.focus("#ta"); await page.keyboard.press("Escape");
      await page.click("#st"); await page.keyboard.press("Escape");
      await page.click("#ci"); await page.keyboard.press("Escape");
      return page.evaluate(() => ["tp", "sp", "cp"].filter((id) => document.getElementById(id)!.hasAttribute("style")));
    });
    expect(obs).toEqual(both([])); // observed ["tp","sp","cp"] on both paths
  }, 60_000);
  // Counterexample: the combobox input's keydown handler highlights on ArrowUp without checking that the panel is open (the
  // ArrowDown branch opens it first), and highlight sets aria-activedescendant while aria-expanded is "false".
  failing("INV-EL-COMBOBOX: aria-activedescendant is set only while the listbox is expanded", async () => {
    const obs = await onBothPaths(WIDGETS, async () => {
      await page.focus("#ci"); await page.keyboard.press("ArrowUp");
      return page.evaluate(() => { const i = document.getElementById("ci")!; return i.getAttribute("aria-expanded") === "true" || !i.hasAttribute("aria-activedescendant"); });
    });
    expect(obs).toEqual(both(true)); // observed false on both paths
  }, 60_000);
});

// ===========================================================================
// 6. Theme controller in a real sandboxed iframe (grounds INV-THEME-NO-THROW)
// ===========================================================================
describe("theme controller in Chromium", () => {
  failing("INV-THEME-NO-THROW in Chromium: createThemeController() inside a sandboxed iframe returns a controller", async () => {
    const js = ts.transpileModule(readFileSync(join(ROOT, "src/theme.ts"), "utf8"), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText.replace(/^export /gm, "");
    const doc = `<script>${noScriptClose(js)};try{createThemeController();parent.postMessage("ok","*")}catch(e){parent.postMessage("threw:"+e.name,"*")}</script>`;
    routes.set("/sandboxed", html(doc));
    await load(`<!doctype html><body><script>addEventListener("message", (e) => { window.__msg = e.data; });</script><iframe sandbox="allow-scripts" src="/sandboxed"></iframe></body>`);
    await page.waitForFunction(() => (window as { __msg?: string }).__msg);
    expect(await page.evaluate(() => (window as unknown as { __msg: string }).__msg)).toBe("ok"); // observed "threw:SecurityError"
  }, 30_000);
});

// ===========================================================================
// 7. Oracle engine: routes (sequential), viewports (concurrent in one context), contexts, shared state
// ===========================================================================
const ORACLE_PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>body{margin:0;font:16px sans-serif}</style></head><body><main><p id="low" style="color:#aaa;background:#fff">low contrast text</p><button id="b">Go</button></main></body></html>`;
const otherContexts = () => browser.contexts().filter((c) => c !== ctx).length;
async function waitFor(cond: () => boolean, ms: number) { const t = Date.now(); while (!cond() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 25)); return cond(); }
const shape = (r: Awaited<ReturnType<KikuOracleEngine["verify"]>>) => ({
  summary: { ...r.summary },
  violations: r.violations.map((v) => ({ code: v.code, selector: v.target.selector, severity: v.severity, measured: v.measured, viewports: v.viewport.split(",").sort().join(","), occurrences: v.occurrences })),
});
function holdRoute(path: string, body = ORACLE_PAGE) {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  routes.set(path, async () => { await gate; return html(body)(); });
  return release;
}

describe("oracle engine", () => {
  // INV-ORACLE-CTX-CLOSED, deductive: verify creates the context at oracle.ts:431-436 and the only code between it and the
  // try/finally at :1037-1041 is literal declarations (438-447) and two function definitions (addFinding, runViewport), none of
  // which can throw, so every path that created a context closes it (pages close with it).
  // Tested on the error path: an unreachable URL rejects verify and leaves no context open.
  test("INV-ORACLE-CTX-CLOSED: a rejected verify leaves no browser context open", async () => {
    await expect(engine.verify({ url: "http://127.0.0.1:1/" })).rejects.toThrow();
    expect(otherContexts()).toBe(0);
  }, 30_000);

  // INV-ORACLE-ROUTE-ORDER, deductive: verifyRoutes visits the routes in a for...of loop that awaits each verify before the
  // next starts and pushes the entry after that await (oracle.ts:1246-1265), so entries are in list order and route
  // completion order is list order. INV-ORACLE-ROUTE-INDEPENDENT, tested: each route of a three-route run gives the same
  // report shape as the same page verified alone (viewport order normalized: it is timing-dependent, see
  // INV-ORACLE-ID-DETERMINISTIC). Not covered: routes whose pages differ, storageState, manifests.
  test("INV-ORACLE-ROUTE-ORDER and INV-ORACLE-ROUTE-INDEPENDENT: entries in list order, each equal to the route verified alone", async () => {
    for (const r of ["/pool-a", "/pool-b", "/pool-c", "/alone"]) routes.set(r, html(ORACLE_PAGE));
    const multi = await engine.verifyRoutes(base, ["/pool-a", "/pool-b", "/pool-c"]);
    expect(multi.routes.map((e) => e.route)).toEqual(["/pool-a", "/pool-b", "/pool-c"]);
    const alone = shape(await engine.verify({ url: `${base}/alone` }));
    for (const e of multi.routes) expect(shape(e.report)).toEqual(alone);
    expect(alone.violations.some((v) => v.code === "COMPUTED_CONTRAST_FAIL")).toBe(true);
  }, 90_000);

  // The order checker can fail: a concurrent pool that stores entries in completion order (a model, not this tree's code)
  // gives a different order when the server holds the first route until the third has been served.
  test("INV-ORACLE-ROUTE-ORDER checker rejects a pool that stores entries in completion order (mutant)", async () => {
    const release = holdRoute("/mut-a");
    routes.set("/mut-b", html(ORACLE_PAGE));
    routes.set("/mut-c", () => { setTimeout(release, 50); return html(ORACLE_PAGE)(); });
    const list = ["/mut-a", "/mut-b", "/mut-c"], entries: string[] = [];
    let cursor = 0;
    await Promise.all(Array.from({ length: 3 }, async () => { while (cursor < list.length) { const i = cursor++; await engine.verify({ url: base + list[i] }); entries.push(list[i]!); } }));
    expect(entries).not.toEqual(list);
  }, 90_000);

  // Counterexample: the violation id hashes code|selector|viewport but not the URL (oracle.ts:344-349, 453), and
  // lastViolationsById is shared by every route (oracle.ts:353, 1164-1166). Two routes with the same finding share one id, and getCachedViolation(id) returns
  // whichever route finished last.
  failing("INV-ORACLE-ID-PER-ROUTE: getCachedViolation(id) returns the violation of the route that reported that id", async () => {
    routes.set("/same-a", html(ORACLE_PAGE)); routes.set("/same-b", html(ORACLE_PAGE.replace("<main>", '<main data-route="b">')));
    const multi = await engine.verifyRoutes(base, ["/same-a", "/same-b"], { viewports: ["1280x800"] }); // one viewport: no order race
    const [a, b] = multi.routes.map((e) => e.report.violations.find((v) => v.code === "COMPUTED_CONTRAST_FAIL")!);
    expect(a!.id).not.toBe(b!.id); // observed: equal ids, so one route's cached violation is shadowed by the other's
  }, 60_000);

  // Counterexample: verifyRoutes awaits each verify with no try around it (oracle.ts:1246-1265). One unreachable route rejects
  // the whole call and the reports of the routes already verified are lost. Minimal input: one good route, then one unreachable.
  // Contexts do not leak on this path (INV-ORACLE-CTX-CLOSED), so only the lost report breaks the invariant.
  failing("INV-ORACLE-ROUTE-ISOLATION: one unreachable route does not lose the other routes' reports", async () => {
    routes.set("/iso-ok", html(ORACLE_PAGE));
    const res = await engine.verifyRoutes(base, ["/iso-ok", "http://127.0.0.1:1/"]).then((r) => r, (e: unknown) => e);
    const observed = { rejected: res instanceof Error, contextsOpenAtReturn: otherContexts() };
    expect(observed).toEqual({ rejected: false, contextsOpenAtReturn: 0 }); // observed { rejected: true, contextsOpenAtReturn: 0 }
  }, 60_000);
  // INV-ORACLE-ROUTE-CTX-CLOSED, deductive: routes run one at a time and each verify closes its own context
  // (INV-ORACLE-CTX-CLOSED), so when the rejection reaches the caller no context is open. Tested on the input above, with the
  // good route served 500 ms late so that an implementation running routes concurrently would still have it in flight.
  test("INV-ORACLE-ROUTE-CTX-CLOSED: a rejected verifyRoutes leaves no browser context open", async () => {
    routes.set("/iso-slow", async () => { await new Promise((r) => setTimeout(r, 500)); return html(ORACLE_PAGE)(); });
    await expect(engine.verifyRoutes(base, ["/iso-slow", "http://127.0.0.1:1/"])).rejects.toThrow();
    expect(otherContexts()).toBe(0);
  }, 60_000);

  // Counterexample: every route writes the same <manifest dir>/last-oracle.json (oracle.ts:1205-1222), and a route only reads
  // it when snap.url matches (oracle.ts:411-424). Routes run in list order, so the file always holds the route verified just
  // before: in the next process the first route reads the previous run's last route, and every later route reads the route
  // just before it in this run. No route of a run with two or more routes gets a delta from disk. The in-memory map is cleared to model the next CLI process.
  test("INV-ORACLE-DELTA control: a route verified alone gets a delta in the next process", async () => {
    const manifestPath = join(scratch, "solo", "kiku.manifest.json");
    routes.set("/solo", html(ORACLE_PAGE));
    await engine.verify({ url: `${base}/solo`, manifestPath });
    (engine as unknown as { lastViolationIdsByUrl: Map<string, string[]> }).lastViolationIdsByUrl.clear();
    expect((await engine.verify({ url: `${base}/solo`, manifestPath })).delta).toBeDefined();
  }, 60_000);
  failing("INV-ORACLE-DELTA: in the next process every route of a multi-route run gets its delta", async () => {
    const manifestPath = join(scratch, "multi", "kiku.manifest.json");
    routes.set("/lo-a", html(ORACLE_PAGE)); routes.set("/lo-b", html(ORACLE_PAGE));
    await engine.verifyRoutes(base, ["/lo-a", "/lo-b"], { manifestPath });
    (engine as unknown as { lastViolationIdsByUrl: Map<string, string[]> }).lastViolationIdsByUrl.clear();
    const second = await engine.verifyRoutes(base, ["/lo-a", "/lo-b"], { manifestPath });
    expect(second.routes.filter((e) => e.report.delta !== undefined).length).toBe(2); // observed 0
  }, 60_000);

  // Counterexample: ensureBrowser checks this.browser before two awaits and assigns after them (oracle.ts:356-372). Two verify()
  // calls on a fresh engine both launch Chromium; the first instance is overwritten and close() never reaches it.
  failing("INV-ORACLE-ONE-BROWSER: concurrent verify() on a fresh engine launches one browser and close() closes it", async () => {
    const e2 = new KikuOracleEngine(), launched: Browser[] = [];
    let cur: Browser | null = null;
    Object.defineProperty(e2, "browser", { configurable: true, get: () => cur, set: (b: Browser | null) => { if (b) launched.push(b); cur = b; } });
    routes.set("/c1", html(ORACLE_PAGE)); routes.set("/c2", html(ORACLE_PAGE));
    try {
      await Promise.all([e2.verify({ url: `${base}/c1` }), e2.verify({ url: `${base}/c2` })]);
      await e2.close();
      expect({ launched: launched.length, stillConnected: launched.filter((b) => b.isConnected()).length }).toEqual({ launched: 1, stillConnected: 0 }); // observed { launched: 2, stillConnected: 1 }
    } finally {
      for (const b of launched) if (b.isConnected()) await b.close();
    }
  }, 90_000);

  // Counterexample: both viewports run concurrently (Promise.all, oracle.ts:1038) and push into one rawViolations array; dedup
  // keeps the first push (oracle.ts:1107-1121), whose id hashes that push's viewport (oracle.ts:453). The same page and finding
  // get a different id depending on which viewport finished its scan first, so `delta` reports fixed + newlyIntroduced for an
  // unchanged page. The server forces the order: the slow viewport's parser-blocking script is held until the other viewport's
  // widget click sends a beacon.
  failing("INV-ORACLE-ID-DETERMINISTIC: a finding present in both viewports gets the same id whichever viewport finishes first", async () => {
    let slow = 0, beacon: () => void = () => {};
    routes.set("/vp", html(`<!doctype html><html><head><script>document.write('<script src="/vhold.js?w=' + innerWidth + '"><\\/script>')</script></head><body><p id="low" style="color:#aaa">low contrast text</p><details><summary onclick="fetch('/beacon?w=' + innerWidth)">more</summary>x</details></body></html>`));
    routes.set("/vhold.js", async (req) => {
      if (Number(new URL(req.url).searchParams.get("w")) === slow) await Promise.race([new Promise<void>((r) => { beacon = r; }), new Promise((r) => setTimeout(r, 8000))]);
      return new Response("", { headers: { "content-type": "text/javascript" } });
    });
    routes.set("/beacon", (req) => { if (Number(new URL(req.url).searchParams.get("w")) !== slow) beacon(); return new Response("ok"); });
    const idOf = async (slowWidth: number) => {
      slow = slowWidth;
      const r = await engine.verify({ url: `${base}/vp?slow=${slowWidth}` });
      const v = r.violations.find((x) => x.code === "COMPUTED_CONTRAST_FAIL" && x.target.selector === "#low")!;
      return { id: v.id, viewport: v.viewport };
    };
    const desktopLast = await idOf(1280), mobileLast = await idOf(375);
    expect(desktopLast).toEqual(mobileLast); // observed ids differ: viewport "375x812,1280x800" vs "1280x800,375x812"
  }, 60_000);
});
