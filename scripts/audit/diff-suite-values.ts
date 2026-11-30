// Value suites: pure (or file-local) exports compared by their return value on identical inputs.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { contractFor, type Case, type Env, type RunCtx, type Sources, type Suite, type Tree, Rng } from "./diff-core.ts";
import * as G from "./diff-gen.ts";

const n = (env: Env, base: number) => Math.max(1, Math.round(base * env.scale));

/** Fixture contract of a tree (DESIGN.md + theme.css + kiku.contract.ts under its own fixtures/). */
export const fixtureSources = (t: Tree): Sources => ({ paths: { designMdPath: join(t.root, "fixtures/DESIGN.md"), themeCssPath: join(t.root, "fixtures/theme.css"), contractPath: join(t.root, "fixtures/kiku.contract.ts") } });
// `paths` differ per tree, so the fixture is keyed by name for hash pairing.
export function contractOf(t: Tree, spec: Sources | "fixture"): Promise<any> {
  return spec === "fixture" ? contractFor(t, fixtureSources(t), "fixture") : contractFor(t, spec);
}

/** Replace function-valued props with their results on a few probe arguments, so they compare by value. */
export function expandFns(v: unknown, depth = 0): unknown {
  if (depth > 6 || v === null || typeof v !== "object") {
    if (typeof v === "function") {
      const out: Record<string, unknown> = {};
      for (const a of [0, 1, 2, "x"]) { try { out[`(${JSON.stringify(a)})`] = expandFns((v as (x: unknown) => unknown)(a), depth + 1); } catch (e) { out[`(${JSON.stringify(a)})`] = `throws ${(e as Error).message}`; } }
      return out;
    }
    return v;
  }
  if (Array.isArray(v)) return v.map((x) => expandFns(x, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expandFns(x, depth + 1)]));
}

export function writeTree(dir: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) { const p = join(dir, rel); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); }
}

/** Snapshot of a directory tree's text files (what a file-writing export left behind). */
export function readTreeText(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    if (!existsSync(d)) return;
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) { if (name !== "node_modules") walk(p); } else out[p.slice(dir.length + 1)] = readFileSync(p, "utf8");
    }
  };
  walk(dir);
  return out;
}

function corpusFiles(env: Env, limit: number): { path: string; src: string }[] {
  if (!env.corpus) return [];
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      if (name === "node_modules" || name.startsWith(".") || name === "dist" || name === "build") continue;
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p); else if (/\.(tsx|jsx)$/.test(name)) out.push(p);
    }
  };
  walk(env.corpus);
  return out.slice(0, limit).map((p) => ({ path: p.slice(env.corpus!.length + 1), src: readFileSync(p, "utf8") }));
}

function fixtureTsx(env: Env): { path: string; src: string }[] {
  const out: { path: string; src: string }[] = [];
  for (const app of ["anti-hack-app", "broken-app", "clean-app"]) for (const f of readdirSync(join(env.root, "fixtures", app))) {
    if (/\.(tsx|html)$/.test(f)) out.push({ path: `${app}/${f}`, src: readFileSync(join(env.root, "fixtures", app, f), "utf8") });
  }
  return out;
}

const GEN_ROLES = ["button", "card", "badge", "toolbar", "constructor", "toString", "x-y"];

// ---------- TSX family: the scanner's consumers ----------
async function tsxSuite(env: Env, trees: { old: Tree; new: Tree }): Promise<Case[]> {
  const r = env.rng.fork();
  // The hand-written scanner only exists in trees that carry the 7b994a0 rewrite. Without it there is no fast path to tag.
  const scanner = existsSync(join(env.root, "src/jsx-scanner.ts")) ? await trees.new.mod("src/jsx-scanner.ts") : null;
  const fastStatic = (s: string): boolean | undefined => (scanner ? scanner.scanFastJsx(s) !== null : undefined);
  const fastKiku = (s: string): boolean | undefined => (scanner ? scanner.scanFastJsx(s, { collectKikuCalls: true }) !== null : undefined);
  const ts = (await import(join(env.root, "node_modules/typescript/lib/typescript.js"))).default;
  const parses = (src: string, path: string) => !/\.(tsx|jsx|ts)$/.test(path) || (ts.createSourceFile(path, src, ts.ScriptTarget.Latest, false, path.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.TSX) as any).parseDiagnostics.length === 0;
  const genContract = { input: { roles: { button: { base: ["inline-flex", "p-2"], variants: { variant: { primary: ["bg-surface-accent"], ghost: ["bg-surface-canvas"] }, size: { md: ["px-4"], sm: ["px-2"] } }, defaultVariants: { size: "md" } }, card: { base: ["rounded-md", "p-4"] }, badge: { base: ["text-sm"], variants: { tone: { neutral: ["text-ink-secondary"] } } }, toolbar: { base: ["flex", "gap-2"] } } } };
  const contracts: (Sources | "fixture")[] = ["fixture", genContract];

  const sources: { path: string; src: string; origin: string }[] = [];
  for (const f of fixtureTsx(env)) sources.push({ ...f, origin: "fixture" });
  const corpus = corpusFiles(env, 400);
  for (const f of corpus) sources.push({ ...f, origin: "corpus" });
  for (let i = 0; i < n(env, 900); i++) sources.push({ path: `gen/G${i}.${r.pick(["tsx", "tsx", "tsx", "jsx", "ts"])}`, src: G.tsxFile(r, { roles: GEN_ROLES }), origin: "gen" });
  const fastCorpus = scanner ? corpus.filter((f) => fastStatic(f.src)) : corpus;
  for (let i = 0; i < n(env, 300) && fastCorpus.length; i++) { const f = r.pick(fastCorpus); sources.push({ path: `mut/${i}-${f.path.replace(/\//g, "_")}`, src: G.mutateTsx(r, f.src), origin: "corpus-mutant" }); }
  const fixtures = fixtureTsx(env).filter((f) => f.path.endsWith(".tsx"));
  for (let i = 0; i < n(env, 120); i++) { const f = r.pick(fixtures); sources.push({ path: `mutfx/${i}-${f.path.replace(/\//g, "_")}`, src: G.mutateTsx(r, f.src), origin: "fixture-mutant" }); }
  for (let i = 0; i < n(env, 80); i++) { const t = G.templateFile(r, { roles: GEN_ROLES }); sources.push({ path: `tpl/T${i}-${t.path.replace(/\//g, "_")}`, src: t.src, origin: "template" }); }

  const cases: Case[] = [];
  for (const s of sources) {
    const tags = { fastPath: s.origin === "template" ? undefined : fastStatic(s.src), origin: s.origin, kind: s.origin, parses: parses(s.src, s.path) };
    const ci = cases.length % 2;
    const fmt = (src: string): Case => ({ exp: "formatSourceClasses", label: `formatSourceClasses ${s.origin}`, input: { path: s.path, src }, tags, remake: (i) => fmt(i.src), run: (t) => t.idx.formatSourceClasses(src, s.path) });
    cases.push(fmt(s.src));
    const st = (src: string, cwdMode: "virtual" | "none"): Case => ({
      exp: "runStaticCheck", label: `runStaticCheck ${s.origin}`, input: { path: s.path, src, contract: ci, cwd: cwdMode === "none" ? undefined : "/virtual-kiku" }, tags, remake: (i) => st(i.src, cwdMode),
      run: async (t) => {
        const contract = await contractOf(t, contracts[ci]!);
        const file = cwdMode === "none" ? join(process.cwd(), s.path) : join("/virtual-kiku", s.path);
        const res = t.idx.runStaticCheck({ contract, files: [file], ...(cwdMode === "none" ? {} : { cwd: "/virtual-kiku" }), inMemoryFiles: new Map([[file, src]]) });
        return { passed: res.passed, filesScanned: res.filesScanned, diagnostics: res.diagnostics, manifest: res.manifest };
      },
    });
    cases.push(st(s.src, "virtual"));
    if (s.origin !== "corpus") {
      const tr = (src: string, dev: boolean, ci: number): Case => ({
        exp: "transformSource", label: `transformSource ${s.origin}${dev ? " dev" : ""}`, input: { path: s.path, src, dev, contract: ci }, remake: (i) => tr(i.src, dev, ci),
        tags: { ...tags, fastPath: s.origin === "template" ? undefined : fastKiku(src) },
        run: async (t) => t.idx.transformSource(src, join("/virtual-kiku", s.path), await contractOf(t, contracts[ci]!), { devInstrumentation: dev, cwd: "/virtual-kiku" }),
      });
      cases.push(tr(s.src, r.bool(0.4), r.int(0, 1)));
    }
    if (s.origin === "template") {
      const tp = (src: string): Case => ({ exp: "parseTemplateFile", label: "parseTemplateFile", input: { path: s.path, src }, remake: (i) => tp(i.src), run: (t) => t.idx.parseTemplateFile(src, s.path) });
      cases.push(tp(s.src));
    }
  }
  // corpus under transformSource too, but only a sample (compare-corpus.ts already covers all 367)
  for (const f of corpus.slice(0, n(env, 60))) cases.push({ exp: "transformSource", label: "transformSource corpus", input: { path: f.path, src: f.src }, tags: { fastPath: fastKiku(f.src), kind: "corpus" }, run: async (t) => t.idx.transformSource(f.src, join("/virtual-kiku", f.path), await contractOf(t, "fixture"), { cwd: "/virtual-kiku" }) });
  // a missing cwd used to throw. The case also runs with cwd = process.cwd(), so the classifier can require the two new results to agree.
  for (const f of fixtures.slice(0, 2)) cases.push({ exp: "runStaticCheck", label: "runStaticCheck no cwd", input: { path: f.path, cwd: undefined }, run: async (t) => {
    const file = join(process.cwd(), "__virtual__", f.path);
    const contract = await contractOf(t, "fixture");
    const check = (extra: object) => { const res = t.idx.runStaticCheck({ contract, files: [file], inMemoryFiles: new Map([[file, f.src]]), ...extra }); return { passed: res.passed, diagnostics: res.diagnostics }; };
    let noCwd: unknown;
    try { noCwd = check({}); } catch (e) { noCwd = { threw: e instanceof Error ? e.message : String(e) }; }
    return { withCwd: check({ cwd: process.cwd() }), noCwd };
  } });
  // same path, new content: stale per-path caches would show here
  const seqSrcs = Array.from({ length: n(env, 12) }, () => G.tsxFile(r, { roles: GEN_ROLES }));
  cases.push({ exp: "runStaticCheck", label: "runStaticCheck same-path sequence", input: { srcs: seqSrcs }, tags: { kind: "sequence" }, run: async (t) => {
    const contract = await contractOf(t, "fixture");
    return seqSrcs.map((src) => t.idx.runStaticCheck({ contract, files: ["/virtual-kiku/Same.tsx"], cwd: "/virtual-kiku", inMemoryFiles: new Map([["/virtual-kiku/Same.tsx", src]]) }).diagnostics);
  } });
  cases.push({ exp: "transformSource", label: "transformSource same-path sequence", input: { srcs: seqSrcs }, tags: { kind: "sequence" }, run: async (t) => {
    const contract = await contractOf(t, "fixture");
    return seqSrcs.map((src) => t.idx.transformSource(src, "/virtual-kiku/Same.tsx", contract, { cwd: "/virtual-kiku" }));
  } });
  // className-looking text outside JSX: comments, strings, templates, other attributes
  const lookalikes = [
    `// <div className="p-4 flex">\nexport const A = 1;\n`,
    `const s = 'className="p-4 flex"';\n`,
    `const t = \`<div className="p-4 flex">\`;\n`,
    `/* className="m-2 flex" */ export const B = () => <b className="p-4 flex" />;\n`,
    `export const C = () => <Foo myClassName="p-4 flex" className="p-4 flex" />;\n`,
    `export const D = () => <div data-x='className="p-4 flex"' />;\n`,
    `export const E = () => <div className="p-4\tflex" />;\n`,
    `export const F = () => <div className="p-4\rflex m-2" />;\n`,
    `export const G = () => <div className="p-4 flex" {...{ className: "m-2 flex" }} />;\n`,
    `export const H = () => <div className={"p-4 flex"} />;\n`,
    `export const I = () => <div className={cn("p-4 flex", on && "m-2 flex")} />;\n`,
    `export const J = () => <div className={kiku("button", {}, "p-4 flex")} />;\n`,
  ];
  for (const src of lookalikes) for (const ext of ["tsx", "ts"]) cases.push({ exp: "formatSourceClasses", label: "formatSourceClasses lookalike", input: { src, ext }, tags: { kind: "lookalike", parses: parses(src, `L.${ext}`) }, run: (t) => t.idx.formatSourceClasses(src, `/virtual-kiku/L.${ext}`) });
  cases.push({ exp: "isTemplateFile", label: "isTemplateFile", input: null, run: (t) => ["a.html", "a.HTM", "a.vue", "a.svelte", "a.astro", "a.tsx", "a.jsx", "a.ts", "a.html.tsx", "x.Vue", ""].map((p) => t.idx.isTemplateFile(p)) });
  return cases;
}

// ---------- class strings ----------
function classSuite(env: Env): Case[] {
  const r = env.rng.fork();
  const cases: Case[] = [];
  const fixed = ["", "   ", "p-2 m-2", "dark:bg-surface-card light:bg-surface-canvas bg-white", "[&_li]:p-1 [&_li>span]:p-2", "hover:p-2 focus:p-2 p-2", "B a A b", "p-2\n  m-2", "a-b a_b a.b", "md:hover:p-2 hover:md:p-2"];
  const mk = (s: string): Case => ({ exp: "sortKikuClasses", label: "sortKikuClasses", input: s, remake: mk, run: (t) => t.idx.sortKikuClasses(s) });
  for (const s of fixed) cases.push(mk(s));
  for (let i = 0; i < n(env, 1500); i++) cases.push(mk(G.classList(r, 1, 12)));
  return cases;
}

// ---------- colour ----------
function colorSuite(env: Env): Case[] {
  const r = env.rng.fork();
  const cases: Case[] = [];
  const fixed = ["#gggggg", "rgb(1..2, 0, 0)", "hsl(1..2, 50%, 50%)", "rgb(300, 0, 0)", "oklch(1.5 0.2 720)", "oklch(0.5 0.2 -30)", "hsl(-60, 50%, 50%)", "rgb(100, 123, 125)", "#FFF", "#ffff", "#11223344", "transparent", "currentColor", "  RED ", "rgb(255 0 0 / 50%)", "hsl(120deg 100% 25%)", "hsl(0.5turn 50% 50%)", "oklch(62% 0.2 250)", "oklch(0.6 0.2 250 / 0.5)", "rgba(0,0,0,.5)", "rgb(0, 0, 0, 0.5)", "#12345", ""];
  const mk = (s: string): Case => ({ exp: "parseCssColor", label: "parseCssColor", input: s, run: (t) => t.idx.parseCssColor(s) });
  for (const s of fixed) cases.push(mk(s));
  for (let i = 0; i < n(env, 1200); i++) cases.push(mk(G.cssColor(r)));
  // the parse cache returns shared objects in new: a caller mutation must not leak into the next parse
  cases.push({ exp: "parseCssColor", label: "parseCssColor result mutation then reparse", input: "#123456", tags: { kind: "cache" }, run: (t) => { const a = t.idx.parseCssColor("#123456"); try { a.rgba.r = 0; } catch { /* frozen is fine */ } return t.idx.parseCssColor("#123456"); } });
  const pairs = [[{ r: 100, g: 123, b: 125, a: 1 }, { r: 255, g: 255, b: 255, a: 1 }], [{ r: 255, g: 0, b: 0, a: 1.5 }, { r: 0, g: 0, b: 0, a: 1 }], [{ r: 0, g: 0, b: 0, a: 1 }, { r: 255, g: 255, b: 255, a: 1 }]];
  for (let i = 0; i < n(env, 700); i++) pairs.push([G.rgba(r), G.rgba(r)]);
  for (const [a, b] of pairs) {
    cases.push({ exp: "contrastRatio", label: "contrastRatio", input: [a, b], run: (t) => t.idx.contrastRatio(a, b) });
    cases.push({ exp: "alphaComposite", label: "alphaComposite", input: [a, b], run: (t) => t.idx.alphaComposite(a, b) });
    cases.push({ exp: "relativeLuminance", label: "relativeLuminance", input: a, run: (t) => t.idx.relativeLuminance(a) });
    cases.push({ exp: "rgbaToOklch", label: "rgbaToOklch", input: a, run: (t) => t.idx.rgbaToOklch(a) });
    cases.push({ exp: "rgbaToHex", label: "rgbaToHex", input: a, run: (t) => t.idx.rgbaToHex(a) });
  }
  for (let i = 0; i < n(env, 400); i++) {
    const L = r.pick([r.next(), r.next(), 1.2, -0.1, 0, 1]), C = r.pick([r.next() * 0.4, 0, 0.5, -0.1]), H = r.pick([r.int(0, 359), -30, 720, r.next() * 360]), A = r.pick([undefined, 1, 0.5, 1.5]);
    cases.push({ exp: "oklchToRgba", label: "oklchToRgba", input: [L, C, H, A], run: (t) => t.idx.oklchToRgba(L, C, H, A) });
    const c1 = [r.next(), r.next() * 0.4, r.int(0, 359), 1] as const, c2 = [r.next(), r.next() * 0.4, r.pick([r.int(0, 359), 370, -10]), r.pick([1, 0.5])] as const;
    cases.push({ exp: "oklchDistance", label: "oklchDistance", input: [c1, c2], run: (t) => t.idx.oklchDistance(c1, c2) });
  }
  for (let i = 0; i < n(env, 250); i++) {
    const hue = r.int(0, 359), chroma = r.pick([0, 0.05, 0.12, 0.2, 0.37]), bg = G.rgba(r), target = r.pick([3, 4.5, 7, 21, 1]), dir = r.pick(["darker", "lighter"]), startL = r.pick([undefined, 0.5, 0.9, 0.1]);
    cases.push({ exp: "solveOklchForContrast", label: "solveOklchForContrast", input: [hue, chroma, bg, target, dir, startL], run: (t) => t.idx.solveOklchForContrast(hue, chroma, bg, target, dir, startL) });
  }
  for (let i = 0; i < n(env, 160); i++) {
    const o: Record<string, unknown> = { brand: r.bool(0.85) ? r.pick(["#2563eb", "#16a34a", "#dc2626", "#777777", "#000000", "#ffffff", "#facc15", "oklch(0.6 0.2 300)"]) : G.cssColor(r) };
    if (r.bool(0.3)) o.minNormalContrast = r.pick([4.5, 7, 3]);
    if (r.bool(0.3)) o.target = r.pick(["AA", "AAA"]);
    if (r.bool(0.3)) o.includeHighContrast = r.bool();
    if (r.bool(0.2)) o.neutralTint = r.pick([0, 0.01, 0.05]);
    if (r.bool(0.2)) o.strategy = r.pick(["class", "attribute", "media"]);
    if (r.bool(0.2)) o.name = "Gen";
    cases.push({ exp: "generateAccessiblePalette", label: `generateAccessiblePalette${o.target === "AAA" || (o.minNormalContrast as number) >= 7 ? " AAA" : ""}`, input: o, run: (t) => t.idx.generateAccessiblePalette(structuredClone(o)) });
  }
  return cases;
}

// ---------- contracts and everything that renders one ----------
async function contractSuite(env: Env, trees: { old: Tree; new: Tree }): Promise<Case[]> {
  const r = env.rng.fork();
  const specs: (Sources | "fixture")[] = ["fixture"];
  for (let i = 0; i < n(env, 70); i++) specs.push(G.contractSpec(r));
  // same contract, permuted key order: canonical hashing
  for (let i = 0; i < n(env, 10); i++) { const input = G.contractInput(r); specs.push({ input }, { input: JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(input).reverse()))) }); }
  const presetNames = Object.keys(trees.new.idx.KIKU_PRESETS);
  for (const preset of [...presetNames, "nope"]) specs.push({ input: { extends: `kiku/presets/${preset}` } });
  const palR = new Rng(env.seed ^ 0x5eed);
  const paletteSpecs: { brand: string; target?: string }[] = Array.from({ length: n(env, 8) }, () => ({ brand: palR.pick(["#2563eb", "#16a34a", "#9333ea", "#ea580c"]), ...(palR.bool(0.4) ? { target: "AAA" } : {}) }));

  const cases: Case[] = [];
  const C = (t: Tree, s: Sources | "fixture") => contractOf(t, s);
  for (const [si, s] of specs.entries()) {
    const label = s === "fixture" ? "fixture" : s.input && "extends" in (s.input as object) ? `preset ${(s.input as any).extends}` : `gen${si}`;
    cases.push({ exp: "parseContractBoundary", label: `parseContractBoundary ${label}`, input: s, run: (t) => C(t, s) });
    const each = (exp: string, run: (t: Tree, c: any) => unknown) => cases.push({ exp, label: `${exp} ${label}`, input: s, run: async (t) => run(t, await C(t, s)) });
    each("formatCompactContract", (t, c) => t.idx.formatCompactContract(c));
    each("auditContractMatrix", (t, c) => t.idx.auditContractMatrix(c));
    each("generateContractDts", (t, c) => [t.idx.generateContractDts(c), t.idx.generateContractDts(c, { includeCustomElements: false })]);
    each("exportDtcgTokens", (t, c) => t.idx.exportDtcgTokens(c));
    each("exportTailwindV4ThemeCss", (t, c) => t.idx.exportTailwindV4ThemeCss(c));
    each("exportTypeScriptTokens", (t, c) => t.idx.exportTypeScriptTokens(c));
    each("exportCssVariablesOnly", (t, c) => t.idx.exportCssVariablesOnly(c));
    each("exportFigmaVariablesJson", (t, c) => t.idx.exportFigmaVariablesJson(c));
    each("generateAiRules", (t, c) => ["agents", "claude", "cursor", "copilot"].map((target) => t.idx.generateAiRules(c, target)));
    each("generatePlaygroundHtml", (t, c) => [t.idx.generatePlaygroundHtml(c), t.idx.generatePlaygroundHtml(c, { title: "<T & 'x'>" })]);
    each("generateAuditReportHtml", (t, c) => t.idx.generateAuditReportHtml({ contract: c, title: "Audit <x>" }));
    const shake = r.bool(0.5);
    each("generateStandaloneBundle", (t, c) => t.idx.generateStandaloneBundle({ contract: c, ...(shake ? { treeShake: true, usedElements: ["kiku-dialog"], usedUtilities: ["p-2", "bg-surface-card"] } : {}) }));
    each("diffContracts", async (t, c) => { const other = await C(t, specs[(si + 1) % specs.length]!); const d1 = t.idx.diffContracts(c, other), d2 = t.idx.diffContracts(c, c); return [d1, d2]; });
    each("formatContractDiffPretty", async (t, c) => { const other = await C(t, specs[(si + 1) % specs.length]!); return t.idx.formatContractDiffPretty(t.idx.diffContracts(c, other)); });
    // proto-key probes through the runtime class builder
    each("createKiku", (t, c) => {
      const k = t.idx.createKiku(c);
      const roles = [...Object.keys(c.roles), "missing"];
      return roles.flatMap((role) => [k(role), k(role, {}), k(role, { variant: "primary", size: "sm" }, "mt-2", false, null, "p-1")]);
    });
    each("createKikuUi", (t, c) => { const k = t.idx.createKikuUi(c); return Object.keys(c.roles).map((role) => k(role, { variant: "ghost" }, "x")); });
  }
  // emitContractCss option matrix on a handful of contracts
  const backends = ["tailwind-v4", "kiku-native", "tailwind-v3", "css-vars", "bogus"];
  for (const s of specs.slice(0, n(env, 14))) for (let i = 0; i < 10; i++) {
    const o: Record<string, unknown> = { backend: r.pick(backends) };
    if (r.bool(0.4)) o.minify = true;
    if (r.bool(0.3)) o.scope = r.pick([".app", "#root", " ", ".a{b}", "[data-kiku]"]);
    if (r.bool(0.5)) o.treeShake = true;
    if (r.bool(0.5)) o.usedUtilities = r.some(["p-2", "bg-surface-card", "text-ink-primary", "hover:bg-surface-accent", "k-button", "layer-modal", "md:flex", "z-50", "rounded-md", "p-2 m-2"], 0, 6);
    if (r.bool(0.4)) o.usedElements = r.some(["kiku-dialog", "kiku-tabs", "kiku-menu", "kiku-toast", "kiku-nope"], 0, 3);
    if (r.bool(0.3)) o.emitTypedProperties = true;
    if (r.bool(0.1)) for (const k of Object.keys(o)) if (r.bool(0.5)) delete o[k];
    cases.push({ exp: "emitContractCss", label: "emitContractCss matrix", input: { spec: s, o }, run: async (t) => t.idx.emitContractCss(await C(t, s), structuredClone(o)) });
  }
  // contracts that differ only outside the hash payload (spacing, radius, type scale, contrast, theme order):
  // a cache keyed by contractHash would hand back the first contract's CSS for the second
  const hashBlind: Sources[] = [
    { designMd: "---\nname: A\nspacing:\n  sm: 8px\n  md: 16px\n---\n", input: { roles: { card: { base: ["p-sm", "gap-md", "rounded-md"] } } } },
    { designMd: "---\nname: A\nspacing:\n  sm: 10px\n  md: 20px\n---\n", input: { roles: { card: { base: ["p-sm", "gap-md", "rounded-md"] } } } },
    { designMd: "---\nname: A\nrounded:\n  md: 8px\n---\n", input: { roles: { card: { base: ["rounded-md"] } } } },
    { designMd: "---\nname: A\nrounded:\n  md: 2px\n---\n", input: { roles: { card: { base: ["rounded-md"] } } } },
    { designMd: "---\nname: A\ntypography:\n  body-md:\n    fontSize: 16px\n    lineHeight: 1.5\n---\n", input: { roles: { card: { base: ["text-body-md"] } } } },
    { designMd: "---\nname: A\ntypography:\n  body-md:\n    fontSize: 18px\n    lineHeight: 1.6\n---\n", input: { roles: { card: { base: ["text-body-md"] } } } },
    { input: { contrast: { normalTextMin: 4.5 }, roles: { card: { base: ["p-2"] } } } },
    { input: { contrast: { normalTextMin: 7 }, roles: { card: { base: ["p-2"] } } } },
    { input: { roles: { b: { base: ["p-2"], variants: { size: { sm: ["px-1"] }, tone: { a: ["text-ink-primary"] } } } } } },
    { input: { roles: { b: { base: ["p-2"], variants: { tone: { a: ["text-ink-primary"] }, size: { sm: ["px-1"] } } } } } },
  ];
  for (const backend of ["tailwind-v4", "kiku-native"]) {
    cases.push({ exp: "emitContractCss", label: `emitContractCss hash-blind sequence ${backend}`, input: { hashBlind, backend }, tags: { kind: "cache" }, run: async (t) => {
      const out = [];
      for (const s of hashBlind) { const c = await C(t, s); out.push({ hash: c.contractHash, space: c.visual.space, radius: c.visual.radius, css: t.idx.emitContractCss(c, { backend }).css }); }
      return out;
    } });
  }
  cases.push({ exp: "emitContractCss", label: "emitContractCss after contract mutation", input: null, tags: { kind: "cache" }, run: async (t) => {
    const c = structuredClone(await C(t, hashBlind[0]!));
    const a = t.idx.emitContractCss(c, { backend: "kiku-native" }).css;
    c.roles.card.base = ["p-md"];
    c.visual.space = { ...c.visual.space, sm: "99px" };
    const b = t.idx.emitContractCss(c, { backend: "kiku-native" }).css;
    return { a, b, changed: a !== b };
  } });
  // minifyCss on real emitted CSS and hand-written CSS
  const cssInputs = ["", "a { color: red; }", "/* c */ a  >  b { margin : 0 auto ; }\n\n@media (min-width: 1px) { .x { content: \"a  b\" } }", ".a::after{content:'  /* not a comment */  '}", "a{b:c}/*x*/ /*y*/", "@layer kiku.reset, kiku.tokens;\n:root { --x: calc( 1px + 2px ); }", ".a { background: url( \"x y.png\" ) }"];
  for (const s of cssInputs) cases.push({ exp: "minifyCss", label: "minifyCss", input: s, run: (t) => t.idx.minifyCss(s) });
  for (const s of specs.slice(0, n(env, 6))) cases.push({ exp: "minifyCss", label: "minifyCss emitted", input: s, run: async (t) => t.idx.minifyCss(t.idx.emitContractCss(await C(t, s)).css) });
  // palette outputs as contract inputs
  for (const p of paletteSpecs) {
    cases.push({ exp: "generateAccessiblePalette", label: `palette->contract ${p.target ?? "AA"}`, input: p, run: async (t) => { const pal = t.idx.generateAccessiblePalette(p); const c = await t.idx.parseContractBoundary({ contractInput: pal.contractInput ?? pal.contract ?? pal }); return { audit: t.idx.auditContractMatrix(c), hash: c.contractHash }; } });
  }
  // runtime class builders with Object.prototype names (INV-PROTOTYPE-POLLUTION)
  const protoKeys = ["constructor", "toString", "__proto__", "valueOf", "hasOwnProperty"];
  for (const role of [...protoKeys, "button"]) for (const vk of [undefined, ...protoKeys, "variant"]) {
    const input = { protoProbe: [role, vk].filter(Boolean), role, vk };
    cases.push({ exp: "createKiku", label: "createKiku proto probe", input, run: async (t) => { const k = t.idx.createKiku((await C(t, "fixture")).roles ? { roles: (await C(t, "fixture")).roles } : undefined); return k(role, vk ? { [vk]: "primary" } : undefined); } });
  }
  for (const [role, v] of [["button", { variant: "primary" }], ["toString", undefined], ["card", { a: "b", c: undefined }], ["", {}], ["x", { "__proto__": "y" }]] as const) {
    cases.push({ exp: "__kikuLookup", label: "__kikuLookup", input: { role, v, protoProbe: [role] }, run: (t) => [t.idx.__kikuLookup(role, v), t.idx.__kikuLookup(role, v, "mt-2", false, null, undefined, "p-1")] });
    cases.push({ exp: "kiku", label: "kiku (unregistered)", input: { role, v, protoProbe: [role] }, run: (t) => [t.idx.kiku(role, v), t.idx.kiku(role, v, "m-2")] });
  }
  // counterexamples an earlier document listed as fixed, each must show its claimed change
  const fixtureInput = async (t: Tree) => (await t.mod("fixtures/kiku.contract.ts")).default;
  for (const role of ["constructor", "toString", "valueOf", "__proto__", "hasOwnProperty"]) cases.push({ exp: "createKiku", label: "doc counterexample createKiku(contract)(protoKey)", input: { protoProbe: [role], role }, tags: { kind: "doc" }, run: async (t) => { const k = t.idx.createKiku(await fixtureInput(t)); return [k(role), k("button", { [role]: "x" }), k("button", { variant: role })]; } });
  const hashA = { surfaces: { canvas: "#ffffff", card: "#f4f4f5", accent: "#1d4ed8" } }, hashB = { surfaces: { accent: "#1d4ed8", card: "#f4f4f5", canvas: "#ffffff" } };
  cases.push({ exp: "parseContractBoundary", label: "doc counterexample contractHash key order", input: { hashOrder: [hashA, hashB] }, tags: { kind: "doc" }, run: async (t) => { const a = await t.idx.parseContractBoundary({ contractInput: hashA }), b = await t.idx.parseContractBoundary({ contractInput: hashB }); return { a: a.contractHash, b: b.contractHash, equal: a.contractHash === b.contractHash }; } });
  for (const brand of ["#2563eb", "#16a34a", "#dc2626"]) cases.push({ exp: "generateAccessiblePalette", label: "doc counterexample AAA palette audit", input: { brand, minNormalContrast: 7, aaa: true }, tags: { kind: "doc" }, run: async (t) => {
    const pal = t.idx.generateAccessiblePalette({ brand, minNormalContrast: 7 });
    const c = await t.idx.parseContractBoundary({ contractInput: { ...pal.contractInput, contrast: { normalTextMin: 7, largeTextMin: 4.5 } } });
    const audit = t.idx.auditContractMatrix(c);
    return { failingRoles: audit.failingRoles, secondary: pal.inks?.secondary, checks: pal.contrastChecks.filter((x: any) => /secondary|muted/.test(x.ink)).map((x: any) => ({ theme: x.theme, surface: x.surface, ink: x.ink, ratio: x.ratio, passed: x.passed })) };
  } });
  cases.push({ exp: "createKiku", label: "createKiku no contract", input: null, run: (t) => { const k = t.idx.createKiku(); return [k("button"), k("button", { variant: "primary" }, "p-2")]; } });
  cases.push({ exp: "defineContract", label: "defineContract identity", input: null, run: (t) => { const x = { roles: { a: { base: ["p-2"] } } }; return { same: t.idx.defineContract(x) === x, v: t.idx.defineContract(x) }; } });
  return cases;
}

// ---------- importers and parsers ----------
function importerSuite(env: Env): Case[] {
  const r = env.rng.fork();
  const cases: Case[] = [];
  for (let i = 0; i < n(env, 80); i++) {
    const md = G.designMd(r), css = G.themeCss(r), dtcg = G.dtcgJson(r), figma = G.figmaJson(r), tw3 = G.tailwindV3Config(r), vars = G.cssVarsFile(r);
    cases.push({ exp: "parseDesignMd", label: "parseDesignMd", input: md, remake: (s) => ({ exp: "parseDesignMd", label: "parseDesignMd", input: s, run: (t: Tree) => t.idx.parseDesignMd(s) }), run: (t) => t.idx.parseDesignMd(md) });
    cases.push({ exp: "parseTailwindThemeCss", label: "parseTailwindThemeCss", input: css, run: (t) => t.idx.parseTailwindThemeCss(css) });
    cases.push({ exp: "parseTailwindThemeCss", label: "parseTailwindThemeCss css-vars", input: vars, run: (t) => t.idx.parseTailwindThemeCss(vars) });
    cases.push({ exp: "parseDtcgTokens", label: "parseDtcgTokens", input: dtcg, run: (t) => t.idx.parseDtcgTokens(dtcg) });
    cases.push({ exp: "parseFigmaVariablesJson", label: "parseFigmaVariablesJson", input: figma, run: (t) => t.idx.parseFigmaVariablesJson(structuredClone(figma)) });
    cases.push({ exp: "parseTailwindV3Config", label: "parseTailwindV3Config", input: tw3, run: (t) => t.idx.parseTailwindV3Config(tw3) });
    const fmtPick: [string, string][] = [["auto", dtcg], ["dtcg", dtcg], ["auto", JSON.stringify(figma)], ["figma-variables", JSON.stringify(figma)], ["auto", tw3], ["tailwind-config", tw3], ["auto", css], ["tailwind-v4", css], ["auto", vars], ["css-vars", vars]];
    const [format, content] = r.pick(fmtPick);
    cases.push({ exp: "importDesignTokens", label: `importDesignTokens ${format}`, input: { format, content }, run: (t) => t.idx.importDesignTokens({ content, format }) });
    cases.push({ exp: "importDesignTokens", label: "importDesignTokens write", input: { format, content, write: true }, tags: { kind: "files" }, run: async (t, ctx) => { const dir = ctx.work(); const res = await t.idx.importDesignTokens({ content, format, outDir: dir, write: true }); return { res, files: readTreeText(dir) }; } });
  }
  cases.push({ exp: "parseFigmaVariablesJson", label: "parseFigmaVariablesJson bad", input: null, run: (t) => [null, undefined, 1, "x", [], {}].map((x) => { try { return t.idx.parseFigmaVariablesJson(x); } catch (e) { return `throws ${(e as Error).message}`; } }) });
  // @import chains, including a cycle and a missing file
  cases.push({ exp: "readCssWithLocalImports", label: "readCssWithLocalImports chain", input: null, tags: { kind: "files" }, run: (t, ctx) => {
    const d = ctx.work();
    writeTree(d, { "a.css": `@import "./b.css";\n@import url("./c.css");\n@import 'tailwindcss';\n.a{}`, "b.css": `@import "./a.css";\n.b{}`, "c.css": `@import "./sub/d.css" layer(x);\n.c{}`, "sub/d.css": `@import "../missing.css";\n.d{}` });
    return [t.idx.readCssWithLocalImports(join(d, "a.css")), (() => { try { return t.idx.readCssWithLocalImports(join(d, "nope.css")); } catch (e) { return `throws ${(e as Error).message}`; } })()];
  } });
  cases.push({ exp: "generateContractJsonSchema", label: "generateContractJsonSchema", input: null, run: (t) => t.idx.generateContractJsonSchema() });
  cases.push({ exp: "generateDtcgJsonSchema", label: "generateDtcgJsonSchema", input: null, run: (t) => t.idx.generateDtcgJsonSchema() });
  cases.push({ exp: "generateGithubCiWorkflow", label: "generateGithubCiWorkflow", input: null, run: (t) => t.idx.generateGithubCiWorkflow() });
  for (const o of [undefined, {}, { strategy: "class" }, { strategy: "data-theme" }, { strategy: "attribute", baseTheme: "dark", storageKey: "k'\"</script>" }, { strategy: "media", defaultTheme: "system" }, { strategy: "class", baseTheme: "dark", defaultTheme: "dark" }]) {
    cases.push({ exp: "getThemeInitScript", label: "getThemeInitScript", input: o ?? null, run: (t) => t.idx.getThemeInitScript(o && structuredClone(o)) });
  }
  return cases;
}

// ---------- primitives ----------
function primitiveSuite(env: Env): Case[] {
  const r = env.rng.fork();
  const cases: Case[] = [];
  const ids = ["a", "dlg-1", "x y", "<id>", ""];
  const mk = (exp: string, opts: unknown, extra?: unknown) => cases.push({ exp, label: exp, input: { opts, extra }, run: (t) => expandFns(extra === undefined ? t.idx[exp](structuredClone(opts)) : t.idx[exp](structuredClone(opts), extra)) });
  for (let i = 0; i < 6; i++) {
    const id = r.pick(ids);
    mk("buttonAttrs", r.pick([undefined, {}, { variant: "ghost", size: "sm" }, { disabled: true, primary: true }]), r.pick([undefined, "mt-2", ""]));
    mk("fieldAttrs", { id, invalid: r.bool(), disabled: r.bool() }, r.pick([undefined, "w-full"]));
    mk("dialogAttrs", { id, closeLabel: r.pick([undefined, "Close"]) });
    mk("popoverAttrs", { id });
    mk("tabsAttrs", { id });
    mk("menuAttrs", { id });
    mk("accordionAttrs", { id });
    mk("toastAttrs", { id, closeLabel: r.pick([undefined, "Dismiss"]), open: r.bool() });
    mk("switchAttrs", { id, checked: r.bool(), disabled: r.bool(), label: r.pick([undefined, "Wi-Fi"]) });
    mk("tooltipAttrs", { id });
    mk("drawerAttrs", { id, side: r.pick([undefined, "left", "right"]), closeLabel: r.pick([undefined, "Close"]) });
    mk("selectAttrs", { id, label: r.pick([undefined, "Pick"]) });
    mk("comboboxAttrs", { id, label: r.pick([undefined, "Search"]), placeholder: r.pick([undefined, "Type…"]) });
    mk("alertDialogAttrs", { id, cancelLabel: r.pick([undefined, "No"]), confirmLabel: r.pick([undefined, "Yes"]) });
  }
  const props = [{}, { className: "a b", htmlFor: "x", tabIndex: 0, disabled: true, hidden: false, "aria-expanded": "false", onClick: () => 1, style: { color: "red" }, n: 3, u: undefined, z: null }, { "data-x": 0, checked: true, value: "" }, { "data-self-check": true, id: "x" }];
  for (const p of props) {
    cases.push({ exp: "toHtmlAttrs", label: "toHtmlAttrs", input: Object.keys(p), run: (t) => t.idx.toHtmlAttrs(p) });
    cases.push({ exp: "toReactProps", label: "toReactProps", input: Object.keys(p), run: (t) => t.idx.toReactProps(p) });
  }
  return cases;
}

// ---------- constants ----------
function constantSuite(): Case[] {
  const names = ["DEFAULT_DOM_ADAPTERS", "DEFAULT_INTERACTIONS", "DEFAULT_LAYERS", "DEFAULT_MOTION_TOKENS", "INVARIANT_TO_VIOLATIONS", "VIOLATION_TO_INVARIANT", "KIKU_ELEMENT_TAGS", "KIKU_ESBUILD_VIRTUAL_CSS_ID", "KIKU_MCP_RESOURCES", "KIKU_MCP_TOOLS", "KIKU_PRESETS", "LAYER_ORDER", "RESOLVED_VIRTUAL_CSS_ID", "VIRTUAL_CSS_ID"];
  const cases: Case[] = names.map((name) => ({ exp: name, label: `${name} value`, input: null, run: (t: Tree) => t.idx[name] }));
  // Runtime scripts were rewritten: string equality is no test. Here only "is it valid JS"; behaviour is in the browser suite.
  for (const name of ["KIKU_ELEMENTS_RUNTIME_SCRIPT", "KIKU_PRIMITIVES_RUNTIME_SCRIPT"]) cases.push({ exp: name, label: `${name} parses`, input: null, tags: { kind: "syntax" }, run: (t) => { try { new Function(t.idx[name]); return "parses"; } catch (e) { return `syntax error ${(e as Error).message}`; } } });
  return cases;
}

// ---------- file-writing project APIs (each side gets its own copy) ----------
const PROJECT_FILES = (t: Tree): Record<string, string> => ({
  "DESIGN.md": readFileSync(join(t.root, "fixtures/DESIGN.md"), "utf8"),
  "theme.css": readFileSync(join(t.root, "fixtures/theme.css"), "utf8"),
  "kiku.contract.ts": readFileSync(join(t.root, "fixtures/kiku.contract.ts"), "utf8").replace("../src/types.ts", join(t.root, "src/types.ts")),
  "src/Settings.tsx": readFileSync(join(t.root, "fixtures/broken-app/SettingsPage.tsx"), "utf8"),
  "src/Clean.tsx": readFileSync(join(t.root, "fixtures/clean-app/CleanPage.tsx"), "utf8"),
  "src/Hacked.tsx": readFileSync(join(t.root, "fixtures/anti-hack-app/HackedPage.tsx"), "utf8"),
});

export function makeProject(t: Tree, ctx: RunCtx, extra: Record<string, string> = {}): string {
  const d = ctx.work();
  writeTree(d, { ...PROJECT_FILES(t), ...extra });
  return d;
}

/** The project tree with the absolute kiku import rewritten back, so both sides compare equal. */
export function projectSnapshot(t: Tree, d: string): Record<string, string> {
  const out = readTreeText(d);
  for (const k of Object.keys(out)) out[k] = out[k]!.split(join(t.root, "src/types.ts")).join("<kiku>/types.ts");
  return out;
}

function projectSuite(env: Env, trees: { old: Tree; new: Tree }): Case[] {
  const r = env.rng.fork();
  const cases: Case[] = [];
  const contractPaths = (d: string) => ({ designMdPath: join(d, "DESIGN.md"), themeCssPath: join(d, "theme.css"), contractPath: join(d, "kiku.contract.ts") });
  const genFiles = (rr: Rng, k: number) => Object.fromEntries(Array.from({ length: k }, (_, i) => [`src/gen/G${i}.tsx`, G.tsxFile(rr, { roles: ["button"] })]));
  for (let i = 0; i < n(env, 12); i++) {
    const extra = genFiles(r.fork(), 3);
    const files = ["src/Settings.tsx", "src/Clean.tsx", "src/Hacked.tsx", ...Object.keys(extra)];
    const write = r.bool(0.5);
    cases.push({ exp: "applyStaticFixes", label: `applyStaticFixes ${write ? "write" : "dry"}`, input: { extra, write }, tags: { kind: "files" }, run: async (t, ctx) => {
      const d = makeProject(t, ctx, extra);
      const contract = await t.idx.parseContractBoundary(contractPaths(d));
      const abs = files.map((f) => join(d, f));
      const sc = t.idx.runStaticCheck({ contract, files: abs, cwd: d });
      const res = t.idx.applyStaticFixes({ files: abs, diagnostics: sc.diagnostics, contract, cwd: d, write });
      return { res, files: projectSnapshot(t, d) };
    } });
    cases.push({ exp: "liftSourceFiles", label: `liftSourceFiles ${write ? "write" : "dry"}`, input: { extra, write }, tags: { kind: "files" }, run: async (t, ctx) => {
      const d = makeProject(t, ctx, extra);
      const contract = await t.idx.parseContractBoundary(contractPaths(d));
      const res = t.idx.liftSourceFiles({ files: files.map((f) => join(d, f)), contract, cwd: d, write });
      return { res, files: projectSnapshot(t, d) };
    } });
    cases.push({ exp: "formatFiles", label: `formatFiles ${write ? "write" : "check"}`, input: { extra, write }, tags: { kind: "files" }, run: (t, ctx) => {
      const d = makeProject(t, ctx, extra);
      const res = t.idx.formatFiles({ files: files.map((f) => join(d, f)), cwd: d, write, check: !write });
      return { res, files: projectSnapshot(t, d) };
    } });
    const treeShake = r.bool();
    cases.push({ exp: "analyzeProject", label: "analyzeProject", input: { extra, treeShake }, tags: { kind: "files" }, run: async (t, ctx) => {
      const d = makeProject(t, ctx, extra);
      const contract = await t.idx.parseContractBoundary(contractPaths(d));
      const rep = t.idx.analyzeProject({ contract, files: files.map((f) => join(d, f)), cwd: d, treeShake, ...(i % 3 === 0 ? { budgets: { maxCssBytes: 100, maxUnsafeClasses: 0 } } : {}) });
      return { rep, pretty: t.idx.formatAnalyzePretty(rep) };
    } });
  }
  cases.push({ exp: "formatAnalyzePretty", label: "formatAnalyzePretty fixture", input: null, run: async (t, ctx) => { const d = makeProject(t, ctx); const c = await t.idx.parseContractBoundary(contractPaths(d)); return t.idx.formatAnalyzePretty(t.idx.analyzeProject({ contract: c, files: [join(d, "src/Settings.tsx")], cwd: d })); } });
  for (const strict of [false, true]) cases.push({ exp: "runDoctor", label: `runDoctor strict=${strict}`, input: { strict }, tags: { kind: "files" }, run: async (t, ctx) => { const d = makeProject(t, ctx); return t.idx.runDoctor({ cwd: d, strict, targetDir: "src" }); } });
  cases.push({ exp: "runDoctor", label: "runDoctor empty dir", input: null, tags: { kind: "files" }, run: async (t, ctx) => t.idx.runDoctor({ cwd: ctx.work() }) });
  for (const preset of [...Object.keys(trees.new.idx.KIKU_PRESETS), "nope"]) {
    const o = { preset, ci: r.bool(), mcp: r.bool(), ...(r.bool(0.3) ? { brand: "#16a34a" } : {}), ...(r.bool(0.2) ? { highContrast: true } : {}) };
    cases.push({ exp: "scaffoldProject", label: `scaffoldProject ${preset}`, input: o, tags: { kind: "files" }, run: (t, ctx) => { const d = ctx.work(); const res = t.idx.scaffoldProject(d, o); const again = (() => { try { return t.idx.scaffoldProject(d, o); } catch (e) { return `throws ${(e as Error).message}`; } })(); return { res, again, files: readTreeText(d) }; } });
  }
  for (const target of ["agents", "claude", "cursor", "copilot", "all"]) for (const force of [false, true]) {
    cases.push({ exp: "writeAiRulesFiles", label: `writeAiRulesFiles ${target}`, input: { target, force }, tags: { kind: "files" }, run: async (t, ctx) => { const d = ctx.work(); writeTree(d, { "AGENTS.md": "# mine\n" }); const c = await contractOf(t, "fixture"); const res = t.idx.writeAiRulesFiles(d, c, target, { force }); return { res, files: readTreeText(d) }; } });
  }
  cases.push({ exp: "generateStandaloneBundle", label: "generateStandaloneBundle write", input: null, tags: { kind: "files" }, run: async (t, ctx) => { const d = ctx.work(); const res = t.idx.generateStandaloneBundle({ contract: await contractOf(t, "fixture"), outDir: d, write: true, scope: ".app" }); return { res, files: readTreeText(d) }; } });
  for (const kind of ["ts", "json", "dir", "design-md", "missing", "tokens"]) {
    cases.push({ exp: "loadContractFromPath", label: `loadContractFromPath ${kind}`, input: kind, tags: { kind: "files" }, run: async (t, ctx) => {
      const d = makeProject(t, ctx, { "kiku.contract.json": JSON.stringify({ roles: { card: { base: ["p-2"] } } }), "tokens.json": G.dtcgJson(new Rng(3)) });
      const p = kind === "ts" ? join(d, "kiku.contract.ts") : kind === "json" ? join(d, "kiku.contract.json") : kind === "dir" ? d : kind === "design-md" ? join(d, "DESIGN.md") : kind === "tokens" ? join(d, "tokens.json") : join(d, "nope.ts");
      return t.idx.loadContractFromPath(p);
    } });
  }
  cases.push({ exp: "loadContractSyncFallback", label: "loadContractSyncFallback", input: null, run: (t) => [t.idx.loadContractSyncFallback(join(t.root, "fixtures/DESIGN.md")), t.idx.loadContractSyncFallback("/nope/nope")] });
  return cases;
}

// ---------- formatters on shared inputs ----------
async function formatterSuite(env: Env, trees: { old: Tree; new: Tree }): Promise<Case[]> {
  // The input report is produced once by the OLD tree and fed to both formatters, so only the formatter differs.
  const r = env.rng.fork();
  const cases: Case[] = [];
  const contract = await contractOf(trees.old, "fixture");
  const reports: unknown[] = [];
  for (const f of fixtureTsx(env).filter((x) => x.path.endsWith(".tsx"))) {
    const file = join("/virtual-kiku", f.path);
    const res = trees.old.idx.runStaticCheck({ contract, files: [file], cwd: "/virtual-kiku", inMemoryFiles: new Map([[file, f.src]]) });
    reports.push({ ...res, durationMs: 12.5 });
  }
  reports.push({ passed: true, durationMs: 1, filesScanned: 0, diagnostics: [], manifest: { version: 1, widgets: [] } });
  for (const rep of reports) {
    cases.push({ exp: "formatStaticPretty", label: "formatStaticPretty", input: rep, run: (t) => t.idx.formatStaticPretty(structuredClone(rep)) });
    cases.push({ exp: "formatStaticSarif", label: "formatStaticSarif", input: rep, run: (t) => [t.idx.formatStaticSarif(structuredClone(rep)), t.idx.formatStaticSarif(structuredClone(rep), "9.9.9")] });
    cases.push({ exp: "generateAuditReportHtml", label: "generateAuditReportHtml static", input: rep, run: async (t) => t.idx.generateAuditReportHtml({ contract: await contractOf(t, "fixture"), staticReport: structuredClone(rep) }) });
  }
  const codes = ["VIEWPORT_CLIPPING", "OVERLAY_OCCLUDED", "FOCUS_NOT_MOVED_IN", "ESCAPE_NOT_CLOSED", "FOCUS_RING_INVISIBLE", "TAP_TARGET_TOO_SMALL", "COMPUTED_CONTRAST_FAIL", "ELEMENT_OVERLAP", "HORIZONTAL_SCROLL"];
  for (let i = 0; i < n(env, 12); i++) {
    const violations = Array.from({ length: r.int(0, 4) }, (_, k) => {
      const code = r.pick(codes);
      return { id: `v${k}`, severity: r.pick(["error", "warn"]), invariantId: trees.old.idx.VIOLATION_TO_INVARIANT[code], code, viewport: r.pick(["1280x800", "375x812"]), statePath: r.some(["open:menu", "focus:button", "dark"], 0, 2), target: { selector: r.pick(["#a", "button.x", "div > span <b>"]), role: r.pick([null, "button"]), textPreview: r.pick([null, "Save & \"go\""]), sourceHint: r.pick([null, "Settings.tsx:12"]), classes: r.some(["p-2", "text-ink-muted"], 0, 2) }, measured: r.pick([{}, { ratio: 4.49, required: 4.5 }, { width: 30, height: 30 }]), occurrences: r.int(1, 3), fixHint: { cause: "c <x>", suggestedActions: r.some(["use text-ink-primary", "raise layer"], 0, 2) } };
    });
    const rep = { schemaVersion: "1.0", url: "http://127.0.0.1:1/x", mode: r.pick(["route", "component"]), durationMs: 5, partial: r.bool(0.2), summary: { passed: violations.every((v) => v.severity !== "error"), errorCount: violations.filter((v) => v.severity === "error").length, warningCount: violations.filter((v) => v.severity === "warn").length, widgetsDiscovered: r.int(0, 5), manifestWidgetsExpected: r.pick([null, 3]), statesExplored: r.int(0, 9), suppressedCount: 0, skippedComplexBackgroundCount: r.int(0, 1) }, violations, ...(r.bool(0.3) ? { delta: { fixed: ["a"], remaining: [], newlyIntroduced: ["b"] } } : {}) };
    const multi = { schemaVersion: "1.0", baseUrl: "http://127.0.0.1:1", durationMs: 9, summary: { passed: rep.summary.passed, routesChecked: 2, routesFailed: rep.summary.passed ? 0 : 1, totalErrors: rep.summary.errorCount, totalWarnings: rep.summary.warningCount, totalWidgetsDiscovered: 2 }, routes: [{ route: "/x", url: rep.url, report: rep }, { route: "/y", url: "http://127.0.0.1:1/y", report: { ...rep, violations: [] } }] };
    cases.push({ exp: "formatOraclePretty", label: "formatOraclePretty synthetic", input: rep, run: (t) => t.idx.formatOraclePretty(structuredClone(rep)) });
    cases.push({ exp: "formatOracleSarif", label: "formatOracleSarif synthetic", input: rep, run: (t) => t.idx.formatOracleSarif(structuredClone(rep), "1.0.0") });
    cases.push({ exp: "formatMultiRoutePretty", label: "formatMultiRoutePretty synthetic", input: multi, run: (t) => t.idx.formatMultiRoutePretty(structuredClone(multi)) });
    cases.push({ exp: "formatMultiRouteSarif", label: "formatMultiRouteSarif synthetic", input: multi, run: (t) => t.idx.formatMultiRouteSarif(structuredClone(multi)) });
    cases.push({ exp: "generateAuditReportHtml", label: "generateAuditReportHtml runtime", input: { rep, multi }, run: (t) => t.idx.generateAuditReportHtml({ title: "R <&>", runtimeReport: structuredClone(rep), multiRouteReport: structuredClone(multi) }) });
  }
  return cases;
}

export const valueSuites: Suite[] = [
  (env, trees) => tsxSuite(env, trees),
  (env) => classSuite(env),
  (env) => colorSuite(env),
  (env, trees) => contractSuite(env, trees),
  (env) => importerSuite(env),
  (env) => primitiveSuite(env),
  () => constantSuite(),
  (env, trees) => projectSuite(env, trees),
  (env, trees) => formatterSuite(env, trees),
];
