// Old-vs-new differential test of every public export of kiku.
// usage: bun run scripts/audit/differential.ts [<baseline checkout>] [--seed N] [--scale N] [--corpus DIR]
//        [--only REGEX] [--no-browser] [--no-cli] [--self-check] [--json FILE] [--scratch DIR]
// The baseline comes from the first positional argument or KIKU_BASELINE.
// Exit 0: no unexplained difference. Exit 1: at least one. Exit 2: usage or harness failure.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  Rng, SCRIPT_PAIRS, capture, diffNature, diffShape, diffWindow, loadTree, outcomeDiffs, scratchDir, setNormRoots, short, surfaceOf,
  type Case, type Env, type LeafDiff, type Outcome, type RunCtx, type Side, type Tree,
} from "./diff-core.ts";
import { INTENDED_IDS, classify, type IntendedId, type Verdict } from "./diff-intended.ts";
import { valueSuites } from "./diff-suite-values.ts";
import { behaviorSuites } from "./diff-suite-behavior.ts";
import { browserSuites, elementsSelfCheck } from "./diff-suite-browser.ts";

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const opt = (name: string): string | undefined => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const VALUE_FLAGS = new Set(["--seed", "--scale", "--corpus", "--only", "--json", "--scratch"]);
const positional = argv.filter((a, i) => !a.startsWith("--") && !VALUE_FLAGS.has(argv[i - 1] ?? ""));

const ROOT = resolve(import.meta.dir, "../..");
const baseArg = positional[0] ?? process.env.KIKU_BASELINE;
if (!baseArg) {
  console.error("usage: differential.ts <baseline checkout> (or KIKU_BASELINE) [--seed N] [--scale N] [--corpus DIR] [--self-check]");
  process.exit(2);
}
const BASE = resolve(baseArg);
const SEED = Number(opt("seed") ?? 20261130);
const SCALE = Number(opt("scale") ?? 1);
const ONLY = opt("only") ? new RegExp(opt("only")!) : null;
const SELF_CHECK = flag("self-check");
const SCRATCH = scratchDir(opt("scratch"));
const RUN_DIR = join(SCRATCH, `run-${SEED}`);
rmSync(RUN_DIR, { recursive: true, force: true });
mkdirSync(RUN_DIR, { recursive: true });

// Run from an empty scratch directory: an export that resolves a relative path against process.cwd() then
// writes into scratch, never into either checkout.
const JSON_OUT = opt("json") ? resolve(opt("json")!) : undefined;
const CORPUS = opt("corpus") ? resolve(opt("corpus")!) : undefined;
const CWD = join(RUN_DIR, "cwd");
mkdirSync(CWD, { recursive: true });
process.chdir(CWD);

setNormRoots([[BASE, "<TREE>"], [ROOT, "<TREE>"], [RUN_DIR, "<WORK>"], [SCRATCH, "<SCRATCH>"]]);


const env: Env = {
  rng: new Rng(SEED), seed: SEED, scale: SCALE, root: ROOT, base: BASE, runDir: RUN_DIR,
  corpus: CORPUS, noBrowser: flag("no-browser") || SELF_CHECK, noCli: flag("no-cli") || SELF_CHECK, selfCheck: SELF_CHECK,
};

const oldT = await loadTree(BASE, "old");
const newT = await loadTree(ROOT, "new");

// The custom-elements script is generated from one function now, so its text differs wherever it is embedded.
{
  const o = String(oldT.idx.KIKU_ELEMENTS_RUNTIME_SCRIPT ?? "").trim(), n = String(newT.idx.KIKU_ELEMENTS_RUNTIME_SCRIPT ?? "").trim();
  if (o && n && o !== n) SCRIPT_PAIRS.push([o, n]);
}

// ---------- surface ----------
const SURFACE = surfaceOf(newT);
const SURFACE_NAMES = [...new Set(SURFACE.map((s) => s.name))].sort();
const entriesOf = new Map<string, string[]>();
for (const s of SURFACE) entriesOf.set(s.name, [...(entriesOf.get(s.name) ?? []), s.entry]);
const surfaceIssues: string[] = [];
{
  const key = (x: { entry: string; name: string; type: string }) => `${x.entry}:${x.name}:${x.type}`;
  const A = new Set(surfaceOf(oldT).map(key)), B = new Set(SURFACE.map(key));
  for (const x of A) if (!B.has(x)) surfaceIssues.push(`only in old: ${x}`);
  for (const x of B) if (!A.has(x)) surfaceIssues.push(`only in new: ${x}`);
  // Each sub-entry export should be the same binding as the "." export in both trees, so "." cases cover it.
  for (const t of [oldT, newT]) for (const [entry, mod] of Object.entries(t.entries)) {
    if (entry === ".") continue;
    for (const name of Object.keys(mod)) if (mod[name] !== t.idx[name]) surfaceIssues.push(`${t.side}: ${entry}:${name} is not the "." binding`);
  }
}

/** Drops the menu's End key from src/elements.ts (the regression the review found on the module path). */
const MENU_END_MUTANT = (src: string) => src.replace(/e\.key === "End" && this\.items\.length > 0/, 'e.key === "__no_End__" && this.items.length > 0');

const KNOWN_REGRESSION_LABEL = "known regression: multi-line className";
const KNOWN_REGRESSION_SRC = `export const A = () => <div className="p-4 flex\n  m-2 items-center" />;\n`;

// ---------- self-check perturbations ----------
// Wrap one new-tree export so it is wrong for one known input. The harness must report each as unexplained.
interface Perturbation { readonly name: string; readonly exp: string; readonly label: string; readonly wrap: (f: any) => any }
const PERTURBATIONS: Perturbation[] = [
  // a plain case with no intended change nearby
  { name: "plain", exp: "toHtmlAttrs", label: "self-check toHtmlAttrs", wrap: (f) => (p: any) => { const r = f(p); return p?.["data-self-check"] ? { ...r, "data-extra": "1" } : r; } },
  // a case that already sits on an intended predicate (channel clamp): a wrong clamp must still be unexplained
  { name: "on-intended", exp: "parseCssColor", label: "self-check parseCssColor clamp", wrap: (f) => (s: string) => { const r = f(s); return s === "rgb(300, 0, 0)" ? { ...r, rgba: { ...r.rgba, r: 254 } } : r; } },
  // a contrast value one grid step too low still counts as wrong when it is not the floor of the exact ratio
  { name: "on-intended-2", exp: "contrastRatio", label: "self-check contrastRatio", wrap: (f) => (a: any, b: any) => { const r = f(a, b); return a?.r === 100 && a?.g === 123 && a?.b === 125 ? r - 0.01 : r; } },
  // a reorder that the claimed sort change cannot explain must not hide behind the sort-order predicate
  { name: "on-intended-3", exp: "sortKikuClasses", label: "self-check sortKikuClasses", wrap: (f) => (s: string) => { const r = f(s); return s === "[&_li]:p-1 [&_li>span]:p-2 flex" ? r.split(" ").reverse().join(" ") : r; } },
  // a regression found by hand in a discarded rewrite: a className that spans lines is left unformatted
  { name: "multi-line", exp: "formatSourceClasses", label: KNOWN_REGRESSION_LABEL, wrap: (f) => (code: string, file: string) => (code === KNOWN_REGRESSION_SRC ? { code, changed: false, formattedAttributes: 0 } : f(code, file)) },
];
function perturbed(t: Tree): Tree {
  const idx = { ...t.idx };
  for (const p of PERTURBATIONS) idx[p.exp] = p.wrap(t.idx[p.exp]);
  return { ...t, idx, entries: { ...t.entries, ".": idx } };
}

// ---------- run ----------
interface Result {
  readonly c: Case;
  readonly o: Outcome;
  readonly n: Outcome;
  readonly v: Verdict;
  readonly noisy: boolean;
  readonly noise?: readonly LeafDiff[];
}

let caseSeq = 0;
function ctxFor(side: Side, id: number): RunCtx {
  let k = 0;
  return { side, work: () => { const d = join(RUN_DIR, `c${id}`, `${side}-${k++}`); mkdirSync(d, { recursive: true }); return d; } };
}

async function runCase(c: Case, o: Tree, n: Tree): Promise<Result> {
  const id = caseSeq++;
  const ov = await capture(() => c.run(o, ctxFor("old", id)));
  const nv = await capture(() => c.run(n, ctxFor("new", id)));
  let noisy = false;
  let noise: LeafDiff[] | undefined;
  if (c.control !== false) {
    const o2 = await capture(() => c.run(o, ctxFor("old2", id)));
    noise = outcomeDiffs(ov, o2);
    noisy = noise.length > 0;
  }
  const diffs = noisy ? [] : outcomeDiffs(ov, nv);
  // still record how new compares, so an inconclusive case is not silently "identical"
  return { c, o: ov, n: nv, v: noisy ? { kind: "same" } : classify(c, ov, nv, diffs), noisy, noise };
}

function classKey(r: Result): string {
  if (r.v.kind !== "unexplained") return "";
  const kind = r.o.ok && r.n.ok ? "value" : !r.o.ok && !r.n.ok ? "both-threw" : r.o.ok ? "new-throws" : "old-throws";
  const rank = (s: string) => (/~(text|added|removed|value|kind|code-tokens|code-line-count)$/.test(s) ? 0 : /~(code-order|number)$/.test(s) ? 1 : 2);
  const shapes = [...new Set(r.v.residual.map((d) => `${diffShape(d)}~${diffNature(d)}`))].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1)).slice(0, 3);
  return `${r.c.exp} | ${kind} | ${shapes.join(" ; ")}`;
}

const inputSize = (x: unknown) => JSON.stringify(x)?.length ?? 0;

/** Delta-debug a string input (or its `src` field) down to a smaller input with the same class key. */
// Shrinking keeps a TS/TSX input free of parse errors if it started that way, so repros stay real code.
const ts = (await import(join(ROOT, "node_modules/typescript/lib/typescript.js"))).default;
function parseErrors(src: string, path: string): number {
  if (!/\.(tsx|jsx|ts)$/.test(path)) return 0;
  const kind = path.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.TSX;
  return (ts.createSourceFile(path, src, ts.ScriptTarget.Latest, false, kind) as any).parseDiagnostics.length;
}

async function shrink(r: Result, budget = 160): Promise<Result> {
  if (!r.c.remake) return r;
  const path = typeof (r.c.input as any)?.path === "string" ? (r.c.input as any).path : "x.txt";
  const keepValid = typeof (r.c.input as any)?.src === "string" && parseErrors((r.c.input as any).src, path) === 0;
  const key = classKey(r);
  const get = (inp: any): string | undefined => (typeof inp === "string" ? inp : typeof inp?.src === "string" ? inp.src : undefined);
  const set = (inp: any, s: string) => (typeof inp === "string" ? s : { ...inp, src: s });
  let best = r;
  let tries = 0;
  const attempt = async (s: string): Promise<boolean> => {
    if (tries++ >= budget) return false;
    if (keepValid && parseErrors(s, path) > 0) return false;
    const c2 = r.c.remake!(set(best.c.input, s));
    const r2 = await runCase(c2, oldT, newT);
    if (classKey(r2) === key) { best = r2; return true; }
    return false;
  };
  for (const unit of ["\n", " ", ""]) {
    let progress = true;
    while (progress && tries < budget) {
      progress = false;
      const s = get(best.c.input);
      if (s === undefined) return best;
      const parts = unit === "" ? [...s] : s.split(unit);
      if (parts.length < 2) break;
      for (let chunk = Math.max(1, parts.length >> 1); chunk >= 1 && tries < budget; chunk >>= 1) {
        for (let i = 0; i + chunk <= parts.length && tries < budget; i += chunk) {
          const cand = [...parts.slice(0, i), ...parts.slice(i + chunk)].join(unit);
          if (cand.length < (get(best.c.input)?.length ?? 0) && (await attempt(cand))) { progress = true; break; }
        }
        if (progress) break;
      }
      if (unit === "" && get(best.c.input)!.length > 400) break;
    }
  }
  return best;
}

async function collect(o: Tree, n: Tree): Promise<Case[]> {
  const all: Case[] = [];
  for (const s of [...valueSuites, ...behaviorSuites, ...(env.noBrowser ? [] : browserSuites)]) {
    const cases = await s(env, { old: o, new: n });
    for (const c of cases) if (!ONLY || ONLY.test(c.exp)) all.push(c);
  }
  return all;
}

async function runAll(o: Tree, n: Tree, cases: Case[]): Promise<Result[]> {
  const out: Result[] = [];
  let lastLog = performance.now();
  for (let i = 0; i < cases.length; i++) {
    out.push(await runCase(cases[i]!, o, n));
    if (performance.now() - lastLog > 15000) { console.error(`  … ${i + 1}/${cases.length} cases`); lastLog = performance.now(); }
  }
  return out;
}

// ---------- self-check mode ----------
if (SELF_CHECK) {
  const pn = perturbed(newT);
  const cases: Case[] = [
    { exp: "toHtmlAttrs", label: "self-check toHtmlAttrs", input: { "data-self-check": true, id: "x" }, run: (t, _c) => t.idx.toHtmlAttrs({ "data-self-check": true, id: "x" }) },
    { exp: "parseCssColor", label: "self-check parseCssColor clamp", input: "rgb(300, 0, 0)", run: (t) => t.idx.parseCssColor("rgb(300, 0, 0)") },
    { exp: "sortKikuClasses", label: "self-check sortKikuClasses", input: "[&_li]:p-1 [&_li>span]:p-2 flex", run: (t) => t.idx.sortKikuClasses("[&_li]:p-1 [&_li>span]:p-2 flex") },
    { exp: "contrastRatio", label: "self-check contrastRatio", input: [{ r: 100, g: 123, b: 125, a: 1 }, { r: 255, g: 255, b: 255, a: 1 }], run: (t) => t.idx.contrastRatio({ r: 100, g: 123, b: 125, a: 1 }, { r: 255, g: 255, b: 255, a: 1 }) },
    knownRegressionCase(),
  ];
  const clean = await runAll(oldT, newT, cases);
  const dirty = await runAll(oldT, pn, cases);
  let ok = true;
  console.log("self-check: each perturbation must turn its case into an unexplained difference");
  for (let i = 0; i < cases.length; i++) {
    const a = clean[i]!, b = dirty[i]!;
    const pass = b.v.kind === "unexplained" && a.v.kind !== "unexplained";
    ok &&= pass;
    console.log(`  ${pass ? "PASS" : "FAIL"}  ${PERTURBATIONS.find((p) => p.exp === cases[i]!.exp)!.name.padEnd(14)} ${cases[i]!.label.padEnd(34)} unperturbed=${a.v.kind}${a.v.kind === "intended" ? `(${a.v.ids.join(",")})` : ""} perturbed=${b.v.kind}`);
  }
  // The classifier on its own: an embedded-script swap is explained only when everything around the script is unchanged,
  // and a size or digest change is never explained without a content change that is.
  const leaf = (path: string, o: unknown, n: unknown): LeafDiff => ({ path, old: o, new: n });
  const syn: Case = { exp: "generateStandaloneBundle", label: "self-check classifier", input: null, run: () => null };
  const res: Outcome = { ok: true, value: null, logs: [] };
  SCRIPT_PAIRS.push(["/*old-script*/", "/*new-script*/"]);
  const verdict = (diffs: LeafDiff[]) => classify(syn, res, res, diffs).kind;
  const unit: [string, string, string][] = [
    ["script swapped, rest equal", verdict([leaf("$.files[3].content", "a;/*old-script*/;b", "a;/*new-script*/;b"), leaf("$.files[3].integrity", "sha256-x", "sha256-y")]), "intended"],
    ["script swapped, rest changed", verdict([leaf("$.files[3].content", "a;/*old-script*/;b", "a;/*new-script*/;c")]), "unexplained"],
    ["digest changed, content equal", verdict([leaf("$.files[3].integrity", "sha256-x", "sha256-y")]), "unexplained"],
    ["manifest text: digest line only", verdict([leaf("$.manifestJson", '{\n  "bytes": 1,\n  "name": "a"\n}', '{\n  "bytes": 2,\n  "name": "a"\n}')]), "unexplained"],
    ["manifest text: other line changed", verdict([leaf("$.files[3].content", "/*old-script*/", "/*new-script*/"), leaf("$.manifestJson", '{\n  "bytes": 1,\n  "name": "a"\n}', '{\n  "bytes": 2,\n  "name": "b"\n}')]), "unexplained"],
  ];
  for (const [name, got, want] of unit) {
    ok &&= got === want;
    console.log(`  ${got === want ? "PASS" : "FAIL"}  classifier     ${name.padEnd(34)} ${got} (want ${want})`);
  }
  // The element comparison in Chromium: the menu Home/End scenario on the module path, with End handling removed from the
  // new tree's src/elements.ts before it is bundled. Clean must be identical to old, the mutant must differ.
  const el = await elementsSelfCheck(oldT, newT, MENU_END_MUTANT);
  const elPass = el.mutantApplied && el.clean === 0 && el.perturbed > 0;
  ok &&= elPass;
  console.log(`  ${elPass ? "PASS" : "FAIL"}  elements       ${"module menu without End".padEnd(34)} mutant applied=${el.mutantApplied} clean diffs=${el.clean} perturbed diffs=${el.perturbed}`);
  rmSync(RUN_DIR, { recursive: true, force: true });
  process.exit(ok ? 0 : 1);
}

function knownRegressionCase(): Case {
  return { exp: "formatSourceClasses", label: KNOWN_REGRESSION_LABEL, input: KNOWN_REGRESSION_SRC, run: (t) => t.idx.formatSourceClasses(KNOWN_REGRESSION_SRC, "Known.tsx") };
}

// ---------- full run ----------
const t0 = performance.now();
const cases = [knownRegressionCase(), ...(await collect(oldT, newT))];
console.error(`differential: ${cases.length} cases, seed ${SEED}, scale ${SCALE}`);
const results = await runAll(oldT, newT, cases);

// shrink one representative per unexplained class
const classes = new Map<string, Result[]>();
for (const r of results) { const k = classKey(r); if (k) classes.set(k, [...(classes.get(k) ?? []), r]); }
const repro = new Map<string, Result>();
for (const [k, rs] of classes) {
  const smallest = rs.reduce((a, b) => (inputSize(b.c.input) < inputSize(a.c.input) ? b : a));
  repro.set(k, await shrink(smallest));
}

// ---------- report ----------
console.log(`kiku differential  baseline=${BASE}  seed=${SEED}  scale=${SCALE}  cases=${results.length}  ${((performance.now() - t0) / 1000).toFixed(1)}s`);
console.log(`replay: bun run scripts/audit/differential.ts ${BASE} --seed ${SEED} --scale ${SCALE}${env.corpus ? ` --corpus ${env.corpus}` : ""}`);
console.log("");

interface Row { cases: number; same: number; intended: number; unexplained: number; noisy: number; bothThrew: number; kinds: Set<string> }
const rows = new Map<string, Row>(SURFACE_NAMES.map((n) => [n, { cases: 0, same: 0, intended: 0, unexplained: 0, noisy: 0, bothThrew: 0, kinds: new Set() }]));
const extraRows = new Map<string, Row>();
for (const r of results) {
  const row = rows.get(r.c.exp) ?? extraRows.get(r.c.exp) ?? (extraRows.set(r.c.exp, { cases: 0, same: 0, intended: 0, unexplained: 0, noisy: 0, bothThrew: 0, kinds: new Set() }), extraRows.get(r.c.exp)!);
  row.cases++;
  if (r.c.tags?.kind) row.kinds.add(String(r.c.tags.kind));
  if (!r.o.ok && !r.n.ok) row.bothThrew++;
  if (r.noisy) row.noisy++;
  else if (r.v.kind === "same") row.same++;
  else if (r.v.kind === "intended") row.intended++;
  else row.unexplained++;
}
const fmtRow = (name: string, r: Row) => {
  const status = r.cases === 0 ? "NO CASES" : r.unexplained ? `${r.unexplained} unexplained` : r.noisy ? `${r.noisy} inconclusive` : r.intended ? `${r.intended} intended` : "identical";
  return `${name.padEnd(32)} ${String(r.cases).padStart(6)}  ${status.padEnd(18)} ${r.intended ? `intended=${r.intended} ` : ""}${r.noisy ? `inconclusive=${r.noisy} ` : ""}${r.bothThrew ? `both-threw=${r.bothThrew} ` : ""}${r.kinds.size ? `[${[...r.kinds].join(",")}]` : ""}${(entriesOf.get(name)?.length ?? 0) > 1 ? ` entries=${entriesOf.get(name)!.join(" ")}` : ""}`;
};
console.log(`${"export".padEnd(32)} ${"cases".padStart(6)}  result`);
for (const [name, r] of rows) console.log(fmtRow(name, r));
for (const [name, r] of extraRows) console.log(fmtRow(`(internal) ${name}`, r));

console.log("");
console.log(`surface: ${SURFACE.length} entry:name pairs in new, ${surfaceIssues.length} issue(s)`);
for (const s of surfaceIssues) console.log(`  SURFACE ${s}`);

// scanner fast-path share across generated TSX
const tsx = results.filter((r) => r.c.tags?.fastPath !== undefined && (r.c.exp === "transformSource" || r.c.exp === "runStaticCheck"));
if (tsx.length) {
  const fast = tsx.filter((r) => r.c.tags!.fastPath === true);
  console.log(`scanner (transformSource + runStaticCheck only): ${fast.length}/${tsx.length} TSX cases stayed on the scanFastJsx path (${((100 * fast.length) / tsx.length).toFixed(0)}%); unexplained on fast path: ${fast.filter((r) => r.v.kind === "unexplained").length}, on fallback: ${tsx.filter((r) => r.c.tags!.fastPath === false && r.v.kind === "unexplained").length}`);
}

console.log("");
console.log("intended-change classes (hit counts by predicate):");
const intendedHits = new Map<IntendedId, Map<string, number>>(INTENDED_IDS.map((id) => [id, new Map()]));
for (const r of results) if (r.v.kind === "intended") for (const id of r.v.ids) { const m = intendedHits.get(id)!; m.set(r.c.exp, (m.get(r.c.exp) ?? 0) + 1); }
for (const [id, m] of intendedHits) {
  const total = [...m.values()].reduce((a, b) => a + b, 0);
  console.log(`  ${id.padEnd(15)} ${String(total).padStart(5)}  ${[...m].map(([e, k]) => `${e}=${k}`).join(" ")}`);
}

console.log("");
console.log(`unexplained difference classes: ${classes.size}`);
let k = 0;
for (const [key, rs] of [...classes].sort((a, b) => b[1].length - a[1].length)) {
  const r = repro.get(key)!;
  const d = r.v.kind === "unexplained" ? r.v.residual : [];
  console.log(`\n[U${++k}] ${key}`);
  const origins = new Map<string, number>();
  for (const x of rs) { const o = String(x.c.tags?.origin ?? x.c.tags?.kind ?? "-"); origins.set(o, (origins.get(o) ?? 0) + 1); }
  const fp = rs.filter((x) => x.c.tags?.fastPath === true).length;
  const valid = rs.filter((x) => x.c.tags?.parses === true).length;
  console.log(`  hits: ${rs.length} case(s); by origin: ${[...origins].map(([o, k]) => `${o}=${k}`).join(" ")}${rs.some((x) => x.c.tags?.fastPath !== undefined) ? `; on scanner fast path: ${fp}` : ""}${rs.some((x) => x.c.tags?.parses !== undefined) ? `; on input that parses cleanly: ${valid}` : ""}; labels: ${[...new Set(rs.map((x) => x.c.label))].slice(0, 3).join(" | ")}`);
  if (r.c.tags?.parseErrors !== undefined || (typeof (r.c.input as any)?.src === "string" && typeof (r.c.input as any)?.path === "string")) console.log(`  repro parses cleanly as ${(r.c.input as any).path?.split(".").pop()}: ${parseErrors((r.c.input as any).src ?? "", (r.c.input as any).path ?? "x.txt") === 0}`);
  console.log(`  minimal input: ${short(r.c.input, 600)}`);
  for (const x of d.slice(0, 3)) {
    if (typeof x.old === "string" && typeof x.new === "string" && (x.old.split("\n").length > 6 || x.new.split("\n").length > 6)) {
      const A = x.old.split("\n"), B = x.new.split("\n"), SA = new Set(A), SB = new Set(B);
      const onlyO = A.filter((l) => !SB.has(l)), onlyN = B.filter((l) => !SA.has(l));
      console.log(`  ${x.path}  (${A.length} vs ${B.length} lines; ${onlyO.length} only-old, ${onlyN.length} only-new${onlyO.length + onlyN.length === 0 ? ", same lines in another order" : ""})`);
      for (const l of onlyO.slice(0, 4)) console.log(`    - ${short(l, 200)}`);
      for (const l of onlyN.slice(0, 4)) console.log(`    + ${short(l, 200)}`);
      continue;
    }
    const w = diffWindow(x.old, x.new);
    console.log(`  ${x.path}\n    old: ${w ? w[0] : short(x.old, 400)}\n    new: ${w ? w[1] : short(x.new, 400)}`);
  }
  if (d.length > 3) console.log(`  … ${d.length - 3} more differing leaves`);
}

const noisy = results.filter((r) => r.noisy);
console.log("");
console.log(`inconclusive (old disagreed with itself on a rerun, so old-vs-new was not compared): ${noisy.length}`);
for (const r of noisy) console.log(`  ${r.c.label}: old-vs-old differs at ${[...new Set((r.noise ?? []).map((d) => diffShape(d)))].slice(0, 4).join(", ")}; old-vs-new would differ at ${outcomeDiffs(r.o, r.n).length} leaves`);
const traces = results.filter((r) => r.c.label.startsWith("interaction trace"));
for (const r of traces) {
  const m = (x: Outcome) => (x.ok ? JSON.stringify((x.value as any)?.meta) : `threw ${x.error}`);
  console.log(`runtime trace ${r.c.label}: old ${m(r.o)} new ${m(r.n)} -> ${r.noisy ? "inconclusive" : r.v.kind}`);
}

// The element comparison proves nothing on a case that was inconclusive (old disagreed with itself) or on a bundle
// that behaves differently from the per-file transpile of the same source, so both fail the run.
const elementFailures: string[] = [];
for (const r of results) {
  if (r.c.tags?.kind === "elements" && r.noisy) elementFailures.push(`inconclusive: ${r.c.label}`);
  if (r.c.tags?.kind === "elements-parity") for (const x of [r.o, r.n]) {
    if (!x.ok) elementFailures.push(`bundle parity threw: ${x.error}`);
    else for (const m of (x.value as any).mismatches ?? []) elementFailures.push(`bundle parity mismatch: ${m}`);
  }
}
const elementCases = results.filter((r) => r.c.tags?.kind === "elements");
if (elementCases.length) {
  const by = (p: string) => elementCases.filter((r) => r.c.tags?.path === p);
  for (const p of ["module", "script"]) console.log(`elements ${p} path: ${by(p).length} cases, ${by(p).filter((r) => r.v.kind === "same" && !r.noisy).length} identical, ${by(p).filter((r) => r.v.kind === "intended").length} intended, ${by(p).filter((r) => r.v.kind === "unexplained").length} unexplained, ${by(p).filter((r) => r.noisy).length} inconclusive`);
}
for (const f of elementFailures) console.log(`  ELEMENTS ${f}`);

const zero = [...rows].filter(([, r]) => r.cases === 0).map(([n]) => n);
console.log("");
console.log(`exports with zero cases (${zero.length}): ${zero.length ? zero.join(", ") : "none"}`);

const jsonOut = JSON_OUT;
if (jsonOut) {
  writeFileSync(jsonOut, JSON.stringify({
    seed: SEED, scale: SCALE, surfaceIssues, zero,
    classes: [...classes].map(([key, rs]) => ({ key, hits: rs.length, repro: { label: repro.get(key)!.c.label, input: repro.get(key)!.c.input, old: repro.get(key)!.o, new: repro.get(key)!.n, residual: (repro.get(key)!.v as any).residual } })),
    rows: Object.fromEntries([...rows].map(([n, r]) => [n, { ...r, kinds: [...r.kinds] }])),
  }, null, 2));
}

rmSync(RUN_DIR, { recursive: true, force: true });
const unexplained = classes.size + surfaceIssues.length + elementFailures.length;
process.exit(unexplained > 0 ? 1 : 0);

