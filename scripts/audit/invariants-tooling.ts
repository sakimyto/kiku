// Invariant audit for the source-analysis and tooling modules: static check, compiler transform, class
// formatter, template parser, autofix, lift, LSP, MCP, CLI, file walkers, watch, report, typegen, bundle, plugins.
//
// usage: bun run scripts/audit/invariants-tooling.ts [--quick] [--runs N] [--seed S]
//
// Prints one line per invariant: id, verdict, counts. Exits 1 when an invariant is violated and the
// violation is not one of the KNOWN counterexamples below (tests/invariants-tooling.test.ts pins each
// known one as `test.failing`), or when a property that must hold fails. --quick uses 300 runs and skips
// the watch timing probe. This module also exports the generator and checkers that the test uses.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { applyStaticFixes } from "../../src/autofix.ts";
import { transformSource } from "../../src/compiler.ts";
import { parseContractBoundary } from "../../src/contract.ts";
import { formatSourceClasses } from "../../src/format-classes.ts";
import { handleLspMessage, KikuLspSession } from "../../src/lsp.ts";
import { runStaticCheck } from "../../src/static-check.ts";
import { parseTemplateFile } from "../../src/template-parser.ts";
import type { CompiledContract, StaticCheckResult } from "../../src/types.ts";

// ---------------------------------------------------------------------------
// Seeded generator + shrinker harness (same shape as tests/property-based.test.ts, copied, not imported)
// ---------------------------------------------------------------------------
export class Rng {
  private state: number;
  constructor(seed: number) { this.state = seed >>> 0 || 1; }
  next(): number {
    let x = this.state;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    this.state = x >>> 0;
    return this.state / 0x100000000;
  }
  int(min: number, max: number): number { return min + Math.floor(this.next() * (max - min + 1)); }
  pick<T>(items: readonly T[]): T { return items[this.int(0, items.length - 1)]!; }
  bool(p = 0.5): boolean { return this.next() < p; }
  shuffle<T>(items: readonly T[]): T[] {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) { const j = this.int(0, i); [out[i], out[j]] = [out[j]!, out[i]!]; }
    return out;
  }
}

export interface Arb<T> { gen: (rng: Rng) => T; shrink?: (val: T) => T[]; show?: (val: T) => string }

/** A predicate returns true/void (pass), false or throws (fail). */
export type Pred<T> = (val: T) => boolean | void;

export function shrinkFailure<T>(arb: Arb<T>, sample: T, predicate: Pred<T>): T {
  const fails = (v: T) => { try { return predicate(v) === false; } catch { return true; } };
  let minimal = sample, improved = true, steps = 0;
  while (improved && steps < 200 && arb.shrink) {
    improved = false; steps++;
    for (const cand of arb.shrink(minimal)) if (fails(cand)) { minimal = cand; improved = true; break; }
  }
  return minimal;
}

export function forAll<T>(arb: Arb<T>, predicate: Pred<T>, opts: { runs?: number; seed?: number; label?: string } = {}): void {
  const runs = opts.runs ?? 200, rng = new Rng(opts.seed ?? 0x51a7c3d1);
  for (let i = 0; i < runs; i++) {
    const sample = arb.gen(rng);
    let failed: unknown = null;
    try { if (predicate(sample) === false) failed = new Error("Predicate returned false"); } catch (err) { failed = err; }
    if (failed !== null) {
      const minimal = shrinkFailure(arb, sample, predicate);
      let cause = failed instanceof Error ? failed.message : String(failed);
      try { predicate(minimal); } catch (err) { cause = err instanceof Error ? err.message : String(err); }
      const shown = arb.show ? arb.show(minimal) : JSON.stringify(minimal);
      throw new Error(`[PBT${opts.label ? ` ${opts.label}` : ""}] failed on run ${i + 1}/${runs}; minimal counterexample:\n${shown}\nCause: ${cause}`);
    }
  }
}

export const deepEq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
export function assertEq(actual: unknown, expected: unknown, what: string): void {
  if (!deepEq(actual, expected)) throw new Error(`${what}\n  actual:   ${JSON.stringify(actual)}\n  expected: ${JSON.stringify(expected)}`);
}

// ---------------------------------------------------------------------------
// TSX grammar. A program is a structure; it is rendered to text, so shrinking stays syntactic.
// Some constructs carry a tag. HAZARDS are constructs that defeat a regex or a hand-written scanner
// (escapes, regex literals, JSX in odd places, unusual line terminators, style spellings); they are off
// unless allowed, so a property can name exactly which constructs it covers. "fb-*" tags mark other
// uncommon constructs (JSX in child expressions, object/ternary/template classes, adapters); their weight
// is scaled by GenOpts.fallback.
// ---------------------------------------------------------------------------
export const HAZARDS = [
  "jsx-escape", "js-escape", "regex-after-paren", "regex-after-brace", "template-jsx", "generic-tag", "space-tag",
  "line-sep", "lone-cr", "helper-nonstring", "helper-compare", "style-cond", "style-quoted-key", "style-template",
  "style-nested", "style-case", "attr-jsx",
] as const;
export type Hazard = (typeof HAZARDS)[number];
export const FALLBACK_FEATURES = [
  "fb-child-jsx", "fb-child-lt", "fb-comment-child-jsx", "fb-regex-eq", "fb-ternary-class", "fb-template-class",
  "fb-object-class", "fb-generic-extends", "fb-fn-type", "fb-kiku-child", "fb-kiku-dynamic", "fb-adapter",
] as const;

type Tag = string;
interface GAttr { readonly t: string; readonly tags: readonly Tag[]; readonly nl: boolean }
type GNode =
  | { readonly k: "el"; readonly tag: string; readonly attrs: readonly GAttr[]; readonly kids: readonly GNode[]; readonly self: boolean; readonly inline: boolean }
  | { readonly k: "frag"; readonly kids: readonly GNode[] }
  | { readonly k: "text"; readonly t: string }
  | { readonly k: "raw"; readonly t: string; readonly tags: readonly Tag[] };
interface GStmt { readonly t: string; readonly tags: readonly Tag[] }
interface GRoot { readonly ctx: number; readonly node: GNode }
export interface GProgram { readonly pre: readonly GStmt[]; readonly roots: readonly GRoot[]; readonly post: readonly GStmt[]; readonly crlf: boolean }

export interface GenOpts {
  /** Hazards that may be generated. Empty set = the hazard-free subgrammar. */
  readonly allow: ReadonlySet<string>;
  /** Probability multiplier for the uncommon "fb-*" constructs (0 disables them). */
  readonly fallback: number;
  /** Boost one tag so one-feature-at-a-time samples contain it. */
  readonly boost?: string;
}
export const SAFE: GenOpts = { allow: new Set(), fallback: 0.15 };
/** Every hazard except the listed ones. */
export const allBut = (...except: string[]): GenOpts => ({ allow: new Set<string>(HAZARDS.filter((h) => !except.includes(h))), fallback: 0.15 });
export const allHazards = (fallback = 0.15): GenOpts => ({ allow: new Set<string>(HAZARDS), fallback });

const CLASSES = [
  "flex", "block", "inline", "grid", "inline-flex", "gap-2", "items-center", "justify-between", "p-4", "p-2", "m-1", "mt-2", "w-4",
  "top-0", "relative", "absolute", "sticky", "z-10", "z-20", "layer-base", "bg-surface-canvas", "bg-surface-card", "bg-surface-accent",
  "bg-ink-primary", "text-ink-primary", "text-ink-muted", "text-ink-on-accent", "text-ink-secondary/50", "hover:bg-surface-card",
  "focus-visible:ring", "disabled:opacity-50", "overflow-hidden", "flex-1", "col-span-2", "[&>span]:block", "font-bold", "text-lg",
  "unsafe-x", "md:flex", "data-[state=open]:block", "from-ink-primary", "text-surface-card", "inline-block",
];
const TAGS = ["div", "span", "p", "button", "input", "a", "section", "label", "dialog", "kiku-dialog", "kiku-tabs", "Foo", "Foo.Bar", "svg:rect"];
const TEXTS = ["hello", "it's", "a &amp; b", "\u{1F600} ok \u{1D4B3}", "// not a comment", "/* nor this */", "tab\there", "x = y", "don\"t", "&nbsp;"];

interface Choice<T> { readonly w: number; readonly tag?: Tag; readonly gen: (r: Rng) => T }
function choose<T>(r: Rng, opts: GenOpts, choices: readonly Choice<T>[]): { v: T; tags: Tag[] } {
  const ok = choices.map((c) => {
    if (!c.tag) return c.w;
    if (c.tag.startsWith("fb-")) return opts.boost === c.tag ? c.w * 30 : c.w * opts.fallback;
    if (!opts.allow.has(c.tag)) return 0;
    return opts.boost === c.tag ? c.w * 30 : c.w;
  });
  const total = ok.reduce((a, b) => a + b, 0);
  let x = r.next() * total;
  for (let i = 0; i < choices.length; i++) {
    x -= ok[i]!;
    if (x < 0 || i === choices.length - 1) {
      const c = ok[i]! > 0 ? choices[i]! : choices.find((_, j) => ok[j]! > 0)!;
      return { v: c.gen(r), tags: c.tag ? [c.tag] : [] };
    }
  }
  throw new Error("unreachable");
}

const clsList = (r: Rng, max = 4) => Array.from({ length: r.int(1, max) }, () => r.pick(CLASSES)).join(" ");
const q = (s: string) => JSON.stringify(s);

function genHelperArg(r: Rng, o: GenOpts): { t: string; tags: Tag[] } {
  const c = choose(r, o, [
    { w: 4, gen: (rr) => q(clsList(rr, 2)) },
    { w: 2, gen: (rr) => `flag && ${q(rr.pick(CLASSES))}` },
    { w: 2, gen: (rr) => `!open && ${q(rr.pick(CLASSES))}` },
    { w: 2, gen: (rr) => `flag ? ${q(rr.pick(CLASSES))} : ${q(rr.pick(CLASSES))}` },
    { w: 1, gen: () => "cls" },
    { w: 1, gen: () => "props.className" },
    { w: 2, tag: "helper-nonstring", gen: (rr) => rr.pick([`flag ? ${q(rr.pick(CLASSES))} : undefined`, `cls || ${q(rr.pick(CLASSES))}`, `cls ?? ${q(rr.pick(CLASSES))}`]) },
    { w: 2, tag: "helper-compare", gen: (rr) => `kind === ${q(rr.pick(CLASSES))} && ${q(rr.pick(CLASSES))}` },
    { w: 1, tag: "fb-object-class", gen: (rr) => `{ ${q(rr.pick(CLASSES))}: flag }` },
  ]);
  return { t: c.v, tags: c.tags };
}

function genClassAttr(r: Rng, o: GenOpts, nl: string): GAttr {
  const name = r.bool(0.85) ? "className" : "class";
  const c = choose(r, o, [
    { w: 5, gen: (rr) => q(clsList(rr)) },
    { w: 1, gen: (rr) => `"${clsList(rr, 2)}${nl}    ${clsList(rr, 2)}"` },
    { w: 1, gen: (rr) => `'${clsList(rr)}'` },
    { w: 2, gen: (rr) => `{${q(clsList(rr))}}` },
    { w: 1, gen: (rr) => `{\`${clsList(rr, 2)}${nl}  ${clsList(rr, 2)}\`}` },
    { w: 1, gen: () => "{cls}" },
    { w: 2, gen: (rr) => `{kiku("button", { variant: ${q(rr.pick(["primary", "ghost"]))} }, ${q(clsList(rr, 2))})}` },
    { w: 1, gen: () => `{kiku("card")}` },
    { w: 1, tag: "jsx-escape", gen: (rr) => `"${rr.pick(CLASSES)} ${rr.pick(CLASSES)}\\t${rr.pick(CLASSES)}"` },
    { w: 1, tag: "js-escape", gen: (rr) => `{"${rr.pick(CLASSES)}\\u0020${rr.pick(CLASSES)}"}` },
    { w: 1, tag: "fb-ternary-class", gen: (rr) => `{flag ? ${q(rr.pick(CLASSES))} : ${q(rr.pick(CLASSES))}}` },
    { w: 1, tag: "fb-template-class", gen: (rr) => `{\`${rr.pick(CLASSES)} \${cls}\`}` },
    { w: 1, tag: "fb-kiku-dynamic", gen: () => `{kiku("button", { variant: v })}` },
  ]);
  if (c.tags.length || r.bool(0.6) === false) return { t: `${name}=${c.v}`, tags: c.tags, nl: r.bool(0.2) };
  const helper = r.pick(["cn", "clsx", "cx", "twMerge", "classNames"]);
  const args = Array.from({ length: r.int(1, 3) }, () => genHelperArg(r, o));
  return { t: `${name}={${helper}(${args.map((a) => a.t).join(", ")})}`, tags: args.flatMap((a) => a.tags), nl: r.bool(0.2) };
}

function genStyleAttr(r: Rng, o: GenOpts): GAttr {
  const c = choose(r, o, [
    { w: 3, gen: (rr) => `style={{ display: ${q(rr.pick(["flex", "grid", "block", "inline", "inline-block"]))} }}` },
    { w: 2, gen: (rr) => `style={{ position: ${q(rr.pick(["relative", "absolute", "static", "sticky"]))}, color: "red" }}` },
    { w: 1, gen: () => "style={s}" },
    { w: 1, gen: () => "style={{}}" },
    { w: 1, gen: (rr) => `style="display: ${rr.pick(["flex", "block"])}; position: relative"` },
    { w: 1, tag: "style-cond", gen: () => `style={{ display: open ? "block" : "none" }}` },
    { w: 1, tag: "style-quoted-key", gen: () => `style={{ "display": "block" }}` },
    { w: 1, tag: "style-template", gen: () => "style={{ display: `block` }}" },
    { w: 1, tag: "style-nested", gen: () => `style={{ a: { display: "block" } }}` },
    { w: 1, tag: "style-case", gen: () => `style={{ Display: "block" }}` },
  ]);
  return { t: c.v, tags: c.tags, nl: r.bool(0.2) };
}

function genMiscAttr(r: Rng, o: GenOpts): GAttr {
  const c = choose(r, o, [
    { w: 2, gen: (rr) => `data-role=${q(rr.pick(["button", "dialog", "menu", "nope"]))}` },
    { w: 2, gen: (rr) => `data-slot=${q(rr.pick(["trigger", "panel", "item"]))}` },
    { w: 1, gen: () => "data-kiku-ignore" },
    { w: 1, gen: () => "data-allow-overflow" },
    { w: 1, gen: () => "disabled" },
    { w: 1, gen: () => "popover" },
    { w: 1, gen: () => "{...props}" },
    { w: 1, gen: () => "onClick={() => go({ a: 1 })}" },
    { w: 1, gen: () => `title="a // b /* c */ 'q'"` },
    { w: 1, gen: () => `aria-label='x "y"'` },
    { w: 1, gen: () => `alt="a &amp; b &#x3C;"` },
    { w: 1, gen: () => `data-x={kiku("badge")}` },
    { w: 1, tag: "attr-jsx", gen: (rr) => rr.pick([`icon={<b className="p-4 z-10" />}`, `render={() => <kiku-toast className="text-ink-muted" />}`]) },
  ]);
  return { t: c.v, tags: c.tags, nl: r.bool(0.2) };
}

function genNode(r: Rng, o: GenOpts, depth: number, nl: string): GNode {
  if (depth > 0 && r.bool(0.25)) return { k: "text", t: r.pick(TEXTS) };
  if (depth > 0 && r.bool(0.15)) {
    const c = choose(r, o, [
      { w: 3, gen: () => "{x}" },
      { w: 2, gen: () => `{"str with 'quote' and // slash"}` },
      { w: 2, gen: () => "{/* plain comment */}" },
      { w: 2, gen: () => `{flag ? "a" : "b"}` },
      { w: 2, gen: () => "{items.map((i) => i.name)}" },
      { w: 1, gen: () => "{`t ${x} u`}" },
      { w: 2, tag: "fb-child-jsx", gen: (rr) => `{flag && <i className=${q(rr.pick(CLASSES))} />}` },
      { w: 1, tag: "fb-child-lt", gen: () => `{"a < b"}` },
      { w: 1, tag: "fb-comment-child-jsx", gen: () => `{/* <b className="z-10" /> */}` },
      { w: 1, tag: "fb-kiku-child", gen: () => `{kiku("badge")}` },
    ]);
    return { k: "raw", t: c.v, tags: c.tags };
  }
  if (depth > 0 && r.bool(0.08)) return { k: "frag", kids: Array.from({ length: r.int(1, 2) }, () => genNode(r, o, depth + 1, nl)) };
  const tag = r.pick(TAGS);
  const attrs: GAttr[] = [];
  if (r.bool(0.85)) attrs.push(genClassAttr(r, o, nl));
  if (r.bool(0.3)) attrs.push(genStyleAttr(r, o));
  for (let i = r.int(0, 2); i > 0; i--) attrs.push(genMiscAttr(r, o));
  const self = depth >= 3 || r.bool(0.3);
  const kids = self ? [] : Array.from({ length: r.int(0, 3) }, () => genNode(r, o, depth + 1, nl));
  return { k: "el", tag, attrs: r.shuffle(attrs), kids, self: self || false, inline: r.bool(0.4) };
}

const SAFE_PRE: readonly string[] = [
  `import { cn, clsx, cx, twMerge, classNames, kiku } from "./lib";`,
  `const flag = true, open = false, x = "", kind = "a", cls = "p-4", s = {}, props = { className: "" }, items: { name: string }[] = [], v = "primary";`,
  `// <div className="z-10" /> in a line comment`,
  `/* <span className="bg-ink-primary">x</span> in a block comment */`,
  `const sq = '<div className="z-10">';`,
  "const tq = `<p className=\"z-10\">${x}</p>`;",
  `const ratio = (a: number, b: number) => (a < b ? a / b : b / a);`,
  `const gen = <T,>(v: T): T => v;`,
  `function typed(m: Map<string, Array<number>>): Record<string, number> { return {}; }`,
  `const big = 0x1f + 1e3 / 2;`,
  `const k1 = kiku("card");`,
  `const k2 = kiku('button', { variant: "ghost", size: "md" }, ["p-4", "m-1"], "z-10");`,
  `type Props = { a?: string; b: Array<string> };`,
  `const astral = "\u{1F600}\u{1D4B3}";`,
  `\t// tab-indented comment with "quote`,
  `const asCast = (x as unknown) as string;`,
  `enum E { A = 1, B }`,
];
function genStmt(r: Rng, o: GenOpts): GStmt {
  const c = choose(r, o, [
    { w: SAFE_PRE.length * 2, gen: (rr) => rr.pick(SAFE_PRE) },
    { w: 1, tag: "regex-after-paren", gen: () => `if (flag) /'/.test(x);` },
    { w: 1, tag: "regex-after-brace", gen: () => `if (flag) {}\n/"/.test(x);` },
    { w: 1, tag: "template-jsx", gen: () => "const tj = `${flag ? <i className=\"z-10\" /> : \"\"}`;" },
    { w: 1, tag: "line-sep", gen: () => "// sep\u2028line" },
    { w: 1, tag: "lone-cr", gen: () => "// cr\rline" },
    { w: 1, tag: "generic-tag", gen: () => `const gt = <Foo<string> className="bg-ink-primary" />;` },
    { w: 1, tag: "space-tag", gen: () => `const sp = < div className="z-10">ok</ div>;` },
    { w: 1, tag: "fb-regex-eq", gen: () => `const re = /<div className="z-10">'"{}/g;` },
    { w: 1, tag: "fb-generic-extends", gen: () => `const ge = <T extends object>(v: T) => v;` },
    { w: 1, tag: "fb-fn-type", gen: () => `let fnType: <T>(v: T) => T;` },
    { w: 1, tag: "fb-adapter", gen: () => `import { Dialog } from "@radix-ui/react-dialog";` },
  ]);
  return { t: c.v, tags: c.tags };
}

export function genProgram(r: Rng, o: GenOpts): GProgram {
  const crlf = r.bool(0.25), nl = crlf ? "\r\n" : "\n";
  const pre = [{ t: SAFE_PRE[0]!, tags: [] as Tag[] }, { t: SAFE_PRE[1]!, tags: [] as Tag[] }, ...Array.from({ length: r.int(0, 3) }, () => genStmt(r, o))];
  const roots = Array.from({ length: r.int(1, 3) }, () => ({ ctx: r.int(0, 5), node: genNode(r, o, 0, nl) }));
  const post = Array.from({ length: r.int(0, 2) }, () => genStmt(r, o));
  return { pre, roots, post, crlf };
}

function renderNode(n: GNode, nl: string, ind: string): string {
  if (n.k === "text" || n.k === "raw") return n.t;
  const kidsOf = (kids: readonly GNode[], inline: boolean) =>
    inline ? kids.map((c) => renderNode(c, nl, ind)).join("") : kids.map((c) => `${nl}${ind}  ${renderNode(c, nl, `${ind}  `)}`).join("") + nl + ind;
  if (n.k === "frag") return `<>${kidsOf(n.kids, true)}</>`;
  const attrs = n.attrs.map((a) => (a.nl ? `${nl}${ind}  ${a.t}` : ` ${a.t}`)).join("");
  if (n.self) return `<${n.tag}${attrs} />`;
  return `<${n.tag}${attrs}>${n.kids.length ? kidsOf(n.kids, n.inline) : ""}</${n.tag}>`;
}

export function renderProgram(p: GProgram): string {
  const nl = p.crlf ? "\r\n" : "\n";
  const fix = (s: string) => (p.crlf ? s.replace(/\r?\n/g, "\r\n") : s);
  const roots = p.roots.map((rt, i) => {
    const node = renderNode(rt.node, nl, "  ");
    switch (rt.ctx) {
      case 0: return `const e${i} = (${nl}  ${node}${nl});`;
      case 1: return `export function C${i}() {${nl}  return ${node};${nl}}`;
      case 2: return `const f${i} = () => ${node};`;
      case 3: return `const g${i} = flag ? ${node} : null;`;
      case 4: return `const h${i} = [${node}];`;
      default: return `const j${i} = flag && ${node};`;
    }
  });
  return [...p.pre.map((s) => fix(s.t)), ...roots, ...p.post.map((s) => fix(s.t)), ""].join(nl);
}

function nodeTags(n: GNode): Tag[] {
  if (n.k === "text") return [];
  if (n.k === "raw") return [...n.tags];
  if (n.k === "frag") return n.kids.flatMap(nodeTags);
  return [...n.attrs.flatMap((a) => a.tags), ...n.kids.flatMap(nodeTags)];
}
export function programTags(p: GProgram): Set<Tag> {
  return new Set([...p.pre, ...p.post].flatMap((s) => s.tags).concat(p.roots.flatMap((r) => nodeTags(r.node))));
}

function shrinkNode(n: GNode): GNode[] {
  if (n.k !== "el" && n.k !== "frag") return [];
  const out: GNode[] = [];
  const kids = n.kids;
  for (let i = 0; i < kids.length; i++) {
    if (kids[i]!.k === "el") out.push(kids[i]!);
    out.push({ ...n, kids: kids.filter((_, j) => j !== i) } as GNode);
  }
  if (n.k === "el") {
    for (let i = 0; i < n.attrs.length; i++) out.push({ ...n, attrs: n.attrs.filter((_, j) => j !== i) });
    for (let i = 0; i < n.attrs.length; i++) if (n.attrs[i]!.nl) out.push({ ...n, attrs: n.attrs.map((a, j) => (j === i ? { ...a, nl: false } : a)) });
    if (!n.inline) out.push({ ...n, inline: true });
    if (n.tag !== "div") out.push({ ...n, tag: "div" });
  }
  for (let i = 0; i < kids.length; i++) for (const s of shrinkNode(kids[i]!)) out.push({ ...n, kids: kids.map((c, j) => (j === i ? s : c)) } as GNode);
  return out;
}

export function shrinkProgram(p: GProgram): GProgram[] {
  const out: GProgram[] = [];
  for (let i = 0; i < p.roots.length; i++) if (p.roots.length > 1) out.push({ ...p, roots: p.roots.filter((_, j) => j !== i) });
  for (let i = 0; i < p.pre.length; i++) out.push({ ...p, pre: p.pre.filter((_, j) => j !== i) });
  for (let i = 0; i < p.post.length; i++) out.push({ ...p, post: p.post.filter((_, j) => j !== i) });
  if (p.crlf) out.push({ ...p, crlf: false });
  for (let i = 0; i < p.roots.length; i++) {
    if (p.roots[i]!.ctx !== 0) out.push({ ...p, roots: p.roots.map((rt, j) => (j === i ? { ...rt, ctx: 0 } : rt)) });
    for (const s of shrinkNode(p.roots[i]!.node)) out.push({ ...p, roots: p.roots.map((rt, j) => (j === i ? { ...rt, node: s } : rt)) });
  }
  return out;
}

export const arbProgram = (o: GenOpts): Arb<GProgram> => ({
  gen: (r) => genProgram(r, o),
  shrink: shrinkProgram,
  show: (p) => `${JSON.stringify(renderProgram(p))}\ntags: ${JSON.stringify([...programTags(p)])}`,
});

// ---------------------------------------------------------------------------
// Oracles. TypeScript's parser is the reference for what a TSX file contains; the LSP line convention
// ("\n", "\r\n" and "\r" end a line, U+2028/U+2029 do not, columns count UTF-16 code units) is the
// reference for positions, because that is how editors and the LSP client number lines.
// ---------------------------------------------------------------------------
export const parseTsx = (src: string): ts.SourceFile => ts.createSourceFile("/v/a.tsx", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
export const syntaxOk = (sf: ts.SourceFile): boolean => ((sf as unknown as { parseDiagnostics: unknown[] }).parseDiagnostics ?? []).length === 0;

export function lspLineStarts(text: string): number[] {
  const out = [0];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13) { if (text.charCodeAt(i + 1) === 10) i++; out.push(i + 1); } else if (c === 10) out.push(i + 1);
  }
  return out;
}
/** 1-based (line, col) of an offset under the LSP convention. */
export function lspLineCol(text: string, offset: number): { line: number; col: number } {
  const starts = lspLineStarts(text);
  let line = 0;
  while (line + 1 < starts.length && starts[line + 1]! <= offset) line++;
  return { line: line + 1, col: offset - starts[line]! + 1 };
}
export function lspOffset(text: string, line: number, col: number): number {
  const starts = lspLineStarts(text);
  return line >= 1 && line <= starts.length ? starts[line - 1]! + col - 1 : -1;
}

export interface TsEl {
  readonly start: number;
  readonly tag: string;
  /** The element is written inside another element's attribute (`icon={<b />}`, `render={() => <x-y />}`). */
  readonly inAttr: boolean;
  /** Tokens of a static className/class string (`"..."`, `{"..."}`, `{\`...\`}` without substitutions), else null. */
  readonly classTokens: readonly string[] | null;
  readonly kikuSrc?: string;
}
const tokens = (s: string) => s.split(/\s+/).filter(Boolean);
/** Every JSX element TypeScript sees anywhere in the file, in document order. */
export function tsAllElements(sf: ts.SourceFile): TsEl[] {
  const out: TsEl[] = [];
  const visit = (node: ts.Node, inAttr: boolean) => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const op = ts.isJsxElement(node) ? node.openingElement : node;
      const byName = new Map<string, ts.JsxAttribute>();
      for (const a of op.attributes.properties) if (ts.isJsxAttribute(a) && ts.isIdentifier(a.name)) byName.set(a.name.text, a);
      const init = (byName.get("className") ?? byName.get("class"))?.initializer;
      let classTokens: string[] | null = null;
      if (init && ts.isStringLiteral(init)) classTokens = tokens(init.text);
      else if (init && ts.isJsxExpression(init) && init.expression && (ts.isStringLiteral(init.expression) || ts.isNoSubstitutionTemplateLiteral(init.expression))) classTokens = tokens(init.expression.text);
      const src = byName.get("data-kiku-src")?.initializer;
      out.push({ start: op.getStart(sf), tag: op.tagName.getText(sf), inAttr, classTokens, ...(src && ts.isStringLiteral(src) ? { kikuSrc: src.text } : {}) });
    }
    const next = inAttr || ts.isJsxAttributes(node);
    ts.forEachChild(node, (c) => visit(c, next));
  };
  visit(sf, false);
  return out;
}

/** The base of a class token: what follows the last ":" outside brackets (static-check parseClassToken). */
export function classBase(tok: string): string {
  let depth = 0, start = 0;
  for (let i = 0; i < tok.length; i++) {
    const ch = tok[i];
    if (ch === "[") depth++;
    else if (ch === "]" && depth > 0) depth--;
    else if (ch === ":" && depth === 0) start = i + 1;
  }
  return tok.slice(start);
}
export const isRawZIndex = (tok: string): boolean => /^z-(\d+|\[.+\])$/.test(classBase(tok));

let contractPromise: Promise<CompiledContract> | null = null;
export const loadMinimalContract = (): Promise<CompiledContract> => (contractPromise ??= parseContractBoundary({ contractInput: { extends: "minimal" } }));

export function staticResult(contract: CompiledContract, files: ReadonlyMap<string, string>, order?: readonly string[]): unknown {
  const res: StaticCheckResult = runStaticCheck({ contract, files: order ?? [...files.keys()], cwd: "/v", inMemoryFiles: files });
  return { passed: res.passed, filesScanned: res.filesScanned, diagnostics: res.diagnostics, manifest: res.manifest };
}
type StaticFn = typeof runStaticCheck;

/**
 * STATIC-REACH: for every JSX element TypeScript sees whose className is a static string, runStaticCheck reports
 * exactly one RAW_ZINDEX_FORBIDDEN per raw z-index token, at that element's position. Positions are compared with
 * TypeScript's own numbering here, so this property is about reach; STATIC-POS and LINECOL check the numbering.
 */
export function checkStaticReach(contract: CompiledContract, src: string, check: StaticFn = runStaticCheck): "discard" | "checked" {
  const sf = parseTsx(src);
  if (!syntaxOk(sf)) return "discard";
  const res = check({ contract, files: ["/v/a.tsx"], cwd: "/v", inMemoryFiles: new Map([["/v/a.tsx", src]]) });
  const at = new Map<string, number>();
  for (const d of res.diagnostics) if (d.code === "RAW_ZINDEX_FORBIDDEN") at.set(`${d.line}:${d.col}`, (at.get(`${d.line}:${d.col}`) ?? 0) + 1);
  for (const el of tsAllElements(sf)) {
    if (!el.classTokens) continue;
    const lc = sf.getLineAndCharacterOfPosition(el.start), key = `${lc.line + 1}:${lc.character + 1}`;
    const want = el.classTokens.filter(isRawZIndex).length, got = at.get(key) ?? 0;
    if (got !== want) throw new Error(`<${el.tag}> at ${key}${el.inAttr ? " (inside an attribute)" : ""}: ${got} RAW_ZINDEX_FORBIDDEN, expected ${want}`);
  }
  return "checked";
}

/** STATIC-POS: every diagnostic's (line, col), read with the LSP convention, is the "<" of a JSX element. */
export function checkStaticPositions(contract: CompiledContract, src: string, check: StaticFn = runStaticCheck): number {
  const sf = parseTsx(src);
  if (!syntaxOk(sf)) return 0;
  const starts = new Set(tsAllElements(sf).map((e) => e.start));
  const diags = check({ contract, files: ["/v/a.tsx"], cwd: "/v", inMemoryFiles: new Map([["/v/a.tsx", src]]) }).diagnostics;
  for (const d of diags) {
    const off = lspOffset(src, d.line, d.col);
    if (src[off] !== "<" || !starts.has(off)) throw new Error(`${d.code} at ${d.line}:${d.col} is not on the "<" of an element`);
  }
  return diags.length;
}

/**
 * COMPILER-REACH: transformSource collects every token of every static className string and every custom-element
 * tag, wherever the JSX is written (children, attributes, render props, template substitutions); its output parses;
 * and with devInstrumentation each inserted data-kiku-src names the element's LSP line.
 */
export function checkCompilerReach(contract: CompiledContract, src: string, dev: boolean, transform: typeof transformSource = transformSource): "discard" | "checked" {
  const sf = parseTsx(src);
  if (!syntaxOk(sf)) return "discard";
  const r = transform(src, "/v/a.tsx", contract, { devInstrumentation: dev, cwd: "/v" });
  const used = new Set(r.usedUtilities), els = new Set(r.usedElements), before = tsAllElements(sf);
  for (const el of before) {
    for (const t of el.classTokens ?? []) if (!used.has(t)) throw new Error(`class "${t}" of <${el.tag}>${el.inAttr ? " (inside an attribute)" : ""} missing from usedUtilities`);
    if (el.tag.includes("-") && !els.has(el.tag.toLowerCase())) throw new Error(`<${el.tag}> missing from usedElements`);
  }
  const outSf = parseTsx(r.code);
  if (!syntaxOk(outSf)) throw new Error("transformSource output does not parse");
  const after = tsAllElements(outSf);
  if (after.length !== before.length) throw new Error(`transformSource changed the element count ${before.length} -> ${after.length}`);
  if (dev) after.forEach((el, i) => {
    if (el.kikuSrc === undefined || before[i]!.kikuSrc !== undefined) return;
    const want = `a.tsx:${lspLineCol(src, before[i]!.start).line}`;
    if (el.kikuSrc !== want) throw new Error(`<${el.tag}> instrumented as ${el.kikuSrc}, expected ${want}`);
  });
  return "checked";
}

// ---------------------------------------------------------------------------
// Line/column agreement across tools (LINECOL)
// ---------------------------------------------------------------------------
export const LINECOL_ALPHABET = ["a", "\n", "\r", "\r\n", "\t", "\u{1F600}", "\u2028"] as const;
export function* allStrings(alphabet: readonly string[], maxLen: number): Generator<string> {
  for (let len = 0; len <= maxLen; len++) {
    const idx = new Array<number>(len).fill(0);
    while (true) {
      yield idx.map((i) => alphabet[i]).join("");
      let p = len - 1;
      while (p >= 0 && ++idx[p]! === alphabet.length) { idx[p] = 0; p--; }
      if (p < 0) break;
    }
  }
}
export type LineColTool = "static" | "compiler" | "lsp" | "template";
export interface LineColImpls { readonly static?: StaticFn; readonly transform?: typeof transformSource; readonly lsp?: typeof handleLspMessage; readonly template?: typeof parseTemplateFile }
/** Places one z-10 element after `prefix` (inside a template literal for TSX, inside <p> for HTML) and returns the tools whose position disagrees with the LSP convention. */
export async function lineColDisagreements(contract: CompiledContract, session: KikuLspSession, prefix: string, only?: readonly LineColTool[], impl: LineColImpls = {}): Promise<LineColTool[]> {
  const want = (t: LineColTool) => !only || only.includes(t);
  const bad: LineColTool[] = [];
  const tsx = "const t = `" + prefix + "`;\nconst a = <div className=\"z-10\" />;\n";
  const lt = tsx.indexOf("<div"), tok = tsx.indexOf("z-10"), exp = lspLineCol(tsx, lt), expTok = lspLineCol(tsx, tok);
  if (want("static")) {
    const d = (impl.static ?? runStaticCheck)({ contract, files: ["/v/a.tsx"], cwd: "/v", inMemoryFiles: new Map([["/v/a.tsx", tsx]]) }).diagnostics.find((x) => x.code === "RAW_ZINDEX_FORBIDDEN");
    if (!d || d.line !== exp.line || d.col !== exp.col) bad.push("static");
  }
  if (want("compiler")) {
    const m = (impl.transform ?? transformSource)(tsx, "/v/a.tsx", contract, { devInstrumentation: true, cwd: "/v" }).code.match(/data-kiku-src="a\.tsx:(\d+)"/);
    if (Number(m?.[1]) !== exp.line) bad.push("compiler");
  }
  if (want("lsp")) {
    const [msg] = await (impl.lsp ?? handleLspMessage)(session, { jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri: "file:///v/lc.tsx", text: tsx } } });
    const d = ((msg?.params as { diagnostics?: { code: string; range: { start: { line: number; character: number } } }[] })?.diagnostics ?? []).find((x) => x.code === "RAW_ZINDEX_FORBIDDEN");
    if (!d || d.range.start.line !== expTok.line - 1 || d.range.start.character !== expTok.col - 1) bad.push("lsp");
  }
  if (want("template")) {
    const html = `<p>${prefix}</p><div class="z-10"></div>`, e = lspLineCol(html, html.indexOf("<div"));
    const nodes: { tag: string; line: number; col: number; children: readonly unknown[] }[] = [];
    const walk = (ns: readonly { tag: string; line: number; col: number; children: readonly unknown[] }[]) => { for (const n of ns) { nodes.push(n); walk(n.children as never); } };
    walk((impl.template ?? parseTemplateFile)(html, "/v/a.html").roots as never);
    const div = nodes.find((n) => n.tag === "div");
    if (!div || div.line !== e.line || div.col !== e.col) bad.push("template");
  }
  return bad;
}

// ---------------------------------------------------------------------------
// Class formatter (kiku fmt)
// ---------------------------------------------------------------------------
/** The class lists the formatter may rewrite, as TypeScript reads them, in document order. */
export function formattableClassLists(sf: ts.SourceFile): string[][] {
  const out: string[][] = [];
  const visit = (n: ts.Node) => {
    if (ts.isJsxAttribute(n) && ts.isIdentifier(n.name) && (n.name.text === "className" || n.name.text === "class") && n.initializer) {
      const i = n.initializer;
      if (ts.isStringLiteral(i)) out.push(tokens(i.text));
      else if (ts.isJsxExpression(i) && i.expression && ts.isStringLiteral(i.expression)) out.push(tokens(i.expression.text));
    }
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "kiku") for (const a of n.arguments.slice(2)) if (ts.isStringLiteral(a)) out.push(tokens(a.text));
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}
/**
 * FMT-PRESERVE + FMT-IDEMP: formatting keeps each class list's token set (order and duplicates do not change the
 * DOM class set), keeps the file parseable, and is idempotent.
 */
export function checkFormatPreserves(src: string, fmt: typeof formatSourceClasses = formatSourceClasses): "discard" | "checked" {
  const sf = parseTsx(src);
  if (!syntaxOk(sf)) return "discard";
  const out = fmt(src, "/v/a.tsx").code, outSf = parseTsx(out);
  if (!syntaxOk(outSf)) throw new Error("formatted output does not parse");
  const sets = (ls: string[][]) => ls.map((l) => [...new Set(l)].sort());
  assertEq(sets(formattableClassLists(outSf)), sets(formattableClassLists(sf)), "formatter changed the class set of a class list");
  if (fmt(out, "/v/a.tsx").code !== out) throw new Error("formatter is not idempotent");
  return "checked";
}

// ---------------------------------------------------------------------------
// Template parser
// ---------------------------------------------------------------------------
export interface TplSample { readonly src: string; readonly ext: string; readonly real: readonly { off: number; tag: string }[] }
export function genTemplate(r: Rng, hazards: boolean): TplSample {
  const ext = r.pick([".html", ".vue", ".svelte", ".astro"]);
  const nl = r.bool(0.3) ? "\r\n" : "\n";
  let src = "";
  const real: { off: number; tag: string }[] = [];
  if (ext === ".astro" && r.bool(0.6)) src += `---${nl}const a = "<div class='z-10'>";${nl}---${nl}`;
  const pieces = r.int(2, 8);
  for (let i = 0; i < pieces; i++) {
    const kind = r.int(0, hazards ? 9 : 7);
    if (kind <= 2) {
      const tag = r.pick(["div", "span", "p", "kiku-dialog", "Foo", "button"]);
      real.push({ off: src.length, tag });
      const cls = ext === ".vue" && r.bool(0.3) ? ` :class="{ 'p-4': a, 'z-10': b }"` : ext === ".svelte" && r.bool(0.3) ? ` class="p-2 {a ? 'z-10' : ''}"` : ` class="${clsList(r)}"`;
      src += `<${tag}${cls}${r.bool(0.3) ? ` data-x='a>b'` : ""}${r.bool(0.2) ? " />" : ">"}`;
    } else if (kind === 3) src += r.pick(["</div>", "</span>", "</p>"]);
    else if (kind === 4) src += r.pick(["hello", "\u{1F600}\u{1D4B3} astral", "tab\t", nl, "a &lt; b"]);
    else if (kind === 5) src += `<!-- <div class="z-10"> -->`;
    else if (kind === 6) src += `<script>if (a < b) { x = "<span class='z-10'>"; }</script>`;
    else if (kind === 7) src += `<style>.a > b { color: red; }</style>`;
    else if (kind === 8) src += "I <3 you";
    else src += `<script>const s = "<!--";</script><b>text</b>-->`;
  }
  return { src, ext, real };
}
/** TPL-OFFSET: every node's (line, col) points at "<tag" in the original source and at a real element. */
export function checkTemplateOffsets(s: TplSample, parse: typeof parseTemplateFile = parseTemplateFile): void {
  const lines = s.src.split("\n");
  const seen: { off: number; tag: string }[] = [];
  const starts = [0];
  for (let i = 0; i < s.src.length; i++) if (s.src[i] === "\n") starts.push(i + 1);
  const walk = (ns: readonly { tag: string; line: number; col: number; children: readonly unknown[] }[]) => {
    for (const n of ns) {
      if (!(lines[n.line - 1] ?? "").slice(n.col - 1).startsWith(`<${n.tag}`)) throw new Error(`${n.tag}@${n.line}:${n.col} is not on "<${n.tag}"`);
      seen.push({ off: starts[n.line - 1]! + n.col - 1, tag: n.tag });
      walk(n.children as never);
    }
  };
  walk(parse(s.src, `/v/a${s.ext}`).roots as never);
  assertEq(seen.map((x) => x.off).sort((a, b) => a - b), s.real.map((x) => x.off), "template nodes differ from the real elements");
}

// ---------------------------------------------------------------------------
// Autofix
// ---------------------------------------------------------------------------
export interface FixRun { readonly before: number; readonly after: number; readonly patches: number; readonly reparses: boolean; readonly touchedOk: boolean; readonly secondPatches: number }
export async function runFixRound(contract: CompiledContract, files: Record<string, string>, fix: typeof applyStaticFixes = applyStaticFixes): Promise<FixRun> {
  const dir = mkdtempSync(join(tmpdir(), "kiku-inv-fix-"));
  try {
    const paths = Object.keys(files).map((f) => join(dir, f));
    Object.entries(files).forEach(([f, t]) => writeFileSync(join(dir, f), t));
    const r1 = runStaticCheck({ contract, files: paths, cwd: dir });
    const fx = fix({ files: paths, diagnostics: r1.diagnostics, contract, cwd: dir, write: true });
    const r2 = runStaticCheck({ contract, files: paths, cwd: dir });
    let reparses = true, touchedOk = true;
    const diagLines = new Map<string, Set<number>>();
    for (const d of r1.diagnostics) { const k = join(dir, d.file); (diagLines.get(k) ?? diagLines.set(k, new Set()).get(k)!).add(d.line); }
    for (const [f, t] of Object.entries(files)) {
      const p = join(dir, f), now = readFileSync(p, "utf8");
      if (!syntaxOk(parseTsx(now))) reparses = false;
      const a = t.split("\n"), b = now.split("\n");
      if (a.length !== b.length) touchedOk = false;
      a.forEach((l, i) => { if (l !== b[i] && !diagLines.get(p)?.has(i + 1)) touchedOk = false; });
    }
    const fx2 = applyStaticFixes({ files: paths, diagnostics: r2.diagnostics, contract, cwd: dir, write: false });
    return { before: r1.diagnostics.length, after: r2.diagnostics.length, patches: fx.fixesApplied, reparses, touchedOk, secondPatches: fx2.fixesApplied };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Finite domain for AUTOFIX-MONO: two (surface, ink) elements on one line. 3 surfaces x 4 inks, squared = 144. */
export function* autofixDomain(contract: CompiledContract): Generator<string> {
  const S = Object.keys(contract.visual.surfaces), I = Object.keys(contract.visual.inks);
  for (const s1 of S) for (const i1 of I) for (const s2 of S) for (const i2 of I) {
    yield `export const A = () => <div><div className="bg-surface-${s1}"><p className="text-ink-${i1}">a</p></div><div className="bg-surface-${s2}"><p className="text-ink-${i2}">b</p></div></div>;\n`;
  }
}

// ---------------------------------------------------------------------------
// File walkers. Six modules carry their own copy of the same recursive walk (cli.ts collectSourceFiles,
// watch.ts collectWatchSources, doctor.ts collectDoctorSourceFiles, next-plugin.ts collectFiles,
// esbuild-plugin.ts collectSourceFiles, postcss-plugin.ts collectContentFiles); none is exported, so they are
// probed through the public entry points.
// ---------------------------------------------------------------------------
export type WalkFixture = "cycle" | "dangling" | "dist" | "ignored";
export function makeWalkProject(dir: string, kind: WalkFixture): void {
  mkdirSync(join(dir, "src", "a"), { recursive: true });
  writeFileSync(join(dir, "kiku.contract.json"), JSON.stringify({ extends: "minimal" }));
  writeFileSync(join(dir, "src", "a", "x.tsx"), `export const X = () => <div className="p-4" />;\n`);
  if (kind === "cycle") symlinkSync("..", join(dir, "src", "a", "loop"));
  if (kind === "dangling") symlinkSync(join(dir, "missing.tsx"), join(dir, "src", "dangling.tsx"));
  if (kind === "dist" || kind === "ignored") {
    for (const d of kind === "dist" ? ["dist"] : ["node_modules", ".cache", "a/node_modules", "a/.git"]) {
      mkdirSync(join(dir, "src", d), { recursive: true });
      writeFileSync(join(dir, "src", d, "y.tsx"), `export const Y = () => <div className="m-1" />;\n`);
    }
  }
}
/**
 * Files scanned by each entry point for `<dir>/src` (-1: did not fail, count not observable), or the error it
 * failed with. doctor walks only with --strict; its exit 1 means "unhealthy" (no typegen output here), not a crash.
 */
export async function probeWalkers(dir: string): Promise<Record<string, number | string>> {
  const { spawnSync } = await import("node:child_process");
  const out: Record<string, number | string> = {};
  const cli = join(import.meta.dir, "..", "..", "src", "cli.ts");
  const r = spawnSync(process.execPath, [cli, "check", "src", "--manifest", join(dir, "m.json")], { cwd: dir, encoding: "utf8", timeout: 60000 });
  try { out["cli check"] = (JSON.parse(r.stdout) as { filesScanned: number }).filesScanned; } catch { out["cli check"] = `exit ${r.status}: ${r.stderr.trim().split("\n")[0]!.slice(0, 60)}`; }
  const dr = spawnSync(process.execPath, [cli, "doctor", "src", "--strict"], { cwd: dir, encoding: "utf8", timeout: 60000 });
  out["doctor --strict"] = dr.status === 0 || dr.status === 1 ? -1 : `exit ${dr.status}: ${dr.stderr.trim().split("\n")[0]!.slice(0, 60)}`;
  const attempt = async (name: string, fn: () => Promise<number>) => { try { out[name] = await fn(); } catch (e) { out[name] = `throws ${(e as NodeJS.ErrnoException).code ?? (e as Error).message.slice(0, 40)}`; } };
  const { prepareKikuNextAssets } = await import("../../src/next-plugin.ts");
  await attempt("next", async () => (await prepareKikuNextAssets({ rootDir: dir, contentDir: join(dir, "src"), outCssPath: join(dir, "o", "k.css"), outDtsPath: join(dir, "o", "k.d.ts") })).filesScanned);
  const { watchKikuProject } = await import("../../src/watch.ts");
  await attempt("watch", async () => { const c = await watchKikuProject({ targetDir: "src", cwd: dir, contractPath: join(dir, "kiku.contract.json"), outCssPath: join(dir, ".kiku", "k.css") }); c.stop(); return c.initial.filesScanned; });
  const { processCssWithKiku } = await import("../../src/postcss-plugin.ts");
  await attempt("postcss", async () => { await processCssWithKiku("", { rootDir: dir, content: [join(dir, "src")] }); return -1; });
  const { kikuEsbuildPlugin } = await import("../../src/esbuild-plugin.ts");
  await attempt("esbuild", async () => {
    let load: ((a: { path: string; namespace: string }) => Promise<{ contents: string }>) | undefined;
    kikuEsbuildPlugin({ rootDir: dir, content: [join(dir, "src")] }).setup({ onResolve() {}, onLoad(o: { namespace?: string }, cb: never) { if (o.namespace === "kiku-css") load = cb; } } as never);
    await load!({ path: "virtual:kiku.css", namespace: "kiku-css" });
    return -1;
  });
  return out;
}

// ---------------------------------------------------------------------------
// Audit main
// ---------------------------------------------------------------------------
/**
 * Known counterexamples. Each is pinned as test.failing in tests/invariants-tooling.test.ts, except
 * WATCH-SELF-TRIGGER, which is timing-dependent and lives only here.
 */
export const KNOWN = new Set([
  "STATIC-ATTR-JSX", "LINECOL", "LINECOL-COMPILER", "TPL-NONELEMENT", "AUTOFIX-MONO", "AUTOFIX-IDEMP", "AUTOFIX-REPARSE",
  "WATCH-SELF-TRIGGER", "WALK-CYCLE", "WALK-DANGLING", "WALK-AGREE", "FMT-BACKSLASH",
]);

async function main(): Promise<number> {
  const quick = process.argv.includes("--quick");
  const flag = (n: string, d: number) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? Number(process.argv[i + 1]) : d; };
  const RUNS = flag("runs", quick ? 300 : 3000), SEED = flag("seed", 0x7a11ed);
  const contract = await loadMinimalContract();
  let unexpected = 0;
  const line = (id: string, verdict: string, detail: string, violated: boolean) => {
    const known = violated && KNOWN.has(id);
    if (violated && !known) unexpected++;
    console.log(`${id.padEnd(22)} ${verdict.padEnd(15)} ${detail}${violated ? (known ? "  [known counterexample]" : "  [UNEXPECTED VIOLATION]") : ""}`);
  };

  // 1. TSX properties over the grammar, bucketed by the hazards a sample contains.
  for (const [id, check, excluded] of [
    ["STATIC-REACH", (s: string) => checkStaticReach(contract, s), ["attr-jsx"]],
    ["COMPILER-REACH", (s: string) => checkCompilerReach(contract, s, true), ["line-sep"]],
    ["FMT-PRESERVE", (s: string) => checkFormatPreserves(s), ["jsx-escape"]],
  ] as const) {
    const byHazard = new Map<string, { n: number; bad: number; example?: string }>();
    let mustHoldFail = "";
    const rng = new Rng(SEED);
    for (let i = 0; i < RUNS; i++) {
      const p = genProgram(rng, allHazards()), tags = [...programTags(p)].filter((t) => !t.startsWith("fb-")), src = renderProgram(p);
      let bad = "";
      try { if (check(src) === "discard") continue; } catch (e) { bad = (e as Error).message.split("\n")[0]!; }
      const hit = tags.filter((t) => (excluded as readonly string[]).includes(t));
      if (bad && hit.length === 0) mustHoldFail ||= `${JSON.stringify(renderProgram(shrinkFailure(arbProgram(allBut(...excluded)), p, (x) => { check(renderProgram(x)); })))}: ${bad}`;
      const key = hit.length ? hit.join("+") : "(rest)";
      const b = byHazard.get(key) ?? { n: 0, bad: 0 };
      b.n++; if (bad) { b.bad++; b.example ??= src; }
      byHazard.set(key, b);
    }
    const summary = [...byHazard].sort().map(([t, b]) => `${t}=${b.bad}/${b.n}`).join(" ");
    line(id, mustHoldFail ? "counterexample" : "tested", `failing/checked samples over the full grammar, by excluded hazard: ${summary}${mustHoldFail ? ` FAIL ${mustHoldFail}` : ""}`, Boolean(mustHoldFail));
    for (const [key, b] of byHazard) if (key !== "(rest)" && b.bad > 0) {
      const pinned = { "attr-jsx": "STATIC-ATTR-JSX", "line-sep": "LINECOL-COMPILER", "jsx-escape": "FMT-BACKSLASH" }[key as string] ?? key;
      line(`  ${pinned}`.trimStart(), "counterexample", `${b.bad}/${b.n} samples with ${key} break ${id}; first ${JSON.stringify(b.example)}`, true);
    }
  }
  {
    const rng = new Rng(SEED ^ 0x9051);
    let n = 0, fail = "";
    for (let i = 0; i < RUNS; i++) {
      const src = renderProgram(genProgram(rng, allBut("line-sep", "lone-cr")));
      try { n += checkStaticPositions(contract, src); } catch (e) { fail ||= `${JSON.stringify(src)}: ${(e as Error).message}`; }
    }
    line("STATIC-POS", "tested", `${n} diagnostics on "<" (U+2028 and lone CR excluded; see LINECOL)${fail ? ` FAIL ${fail}` : ""}`, Boolean(fail));
  }

  // 2. LINECOL, exhaustive over prefixes.
  {
    const session = new KikuLspSession({ contract, cwd: tmpdir() });
    const maxLen = quick ? 2 : 3;
    const perTool: Record<string, number> = { static: 0, compiler: 0, lsp: 0, template: 0 }, first: Record<string, string> = {};
    let n = 0;
    for (const p of allStrings(LINECOL_ALPHABET, maxLen)) {
      n++;
      for (const t of await lineColDisagreements(contract, session, p)) { perTool[t]!++; first[t] ??= JSON.stringify(p); }
    }
    const bad = Object.values(perTool).some((v) => v > 0);
    line("LINECOL", bad ? "counterexample" : "exhaustive", `${n} prefixes over {a,LF,CR,CRLF,TAB,astral,LS} len<=${maxLen}; disagreeing: ${Object.entries(perTool).map(([k, v]) => `${k}=${v}${first[k] ? ` (first ${first[k]})` : ""}`).join(" ")}`, bad);
    const safe = ["a", "\n", "\r\n", "\t", "\u{1F600}"];
    let m = 0, safeBad = 0;
    for (const p of allStrings(safe, maxLen + 1)) { m++; if ((await lineColDisagreements(contract, session, p)).length) safeBad++; }
    line("LINECOL-LF-CRLF", "exhaustive", `${m} prefixes over {a,LF,CRLF,TAB,astral} len<=${maxLen + 1}: ${safeBad} disagree`, safeBad > 0);
  }

  // 3. Template parser.
  {
    const rng = new Rng(SEED);
    let safeBad = "", hz = 0;
    for (let i = 0; i < RUNS; i++) { const s = genTemplate(rng, false); try { checkTemplateOffsets(s); } catch (e) { safeBad ||= `${JSON.stringify(s.src)} ${(e as Error).message.split("\n")[0]}`; } }
    for (let i = 0; i < RUNS; i++) { const s = genTemplate(rng, true); try { checkTemplateOffsets(s); } catch { hz++; } }
    line("TPL-OFFSET", "tested", `${RUNS} templates without "<3" text or "<!--" in <script>${safeBad ? ` FAIL ${safeBad}` : " hold"}`, Boolean(safeBad));
    line("TPL-NONELEMENT", "counterexample", `${hz}/${RUNS} templates with "<3" text or "<!--" inside <script> mis-parse`, hz > 0);
  }

  // 4. Autofix over the finite two-elements-on-one-line domain.
  {
    let n = 0, mono = 0, reparse = 0, touched = 0, idem = 0, first = "";
    for (const src of autofixDomain(contract)) {
      n++;
      const r = await runFixRound(contract, { "a.tsx": src });
      if (r.after > r.before) { mono++; first ||= src.trim(); }
      if (!r.reparses) reparse++;
      if (!r.touchedOk) touched++;
      if (r.patches > 0 && r.secondPatches > 0) idem++;
    }
    line("AUTOFIX-MONO", mono ? "counterexample" : "exhaustive", `${mono}/${n} configurations increase the diagnostic count; first ${first}`, mono > 0);
    line("AUTOFIX-TOUCH", "exhaustive", `${touched}/${n} configurations changed a line without a diagnostic`, touched > 0);
    line("AUTOFIX-IDEMP", idem ? "counterexample" : "exhaustive", `${idem}/${n} configurations still have fixable patches after one fix round`, idem > 0);
    line("AUTOFIX-REPARSE-DOMAIN", "exhaustive", `${reparse}/${n} outputs fail to re-parse in this domain`, reparse > 0);
  }

  // 5. File walkers.
  for (const kind of ["cycle", "dangling", "dist", "ignored"] as const) {
    const dir = mkdtempSync(join(tmpdir(), "kiku-inv-walk-"));
    try {
      makeWalkProject(dir, kind);
      const got = await probeWalkers(dir);
      const shown = Object.entries(got).map(([k, v]) => `${k}=${v === -1 ? "ok" : v}`).join(", ");
      const counts = Object.values(got).filter((v): v is number => typeof v === "number" && v >= 0);
      const failed = Object.values(got).some((v) => typeof v === "string");
      if (kind === "cycle") line("WALK-CYCLE", failed || counts.some((c) => c !== 1) ? "counterexample" : "tested", shown, failed || counts.some((c) => c !== 1));
      if (kind === "dangling") line("WALK-DANGLING", failed ? "counterexample" : "tested", shown, failed);
      if (kind === "dist") line("WALK-AGREE", new Set(counts).size > 1 ? "counterexample" : "tested", `src/dist/y.tsx present: ${shown}`, new Set(counts).size > 1);
      if (kind === "ignored") line("WALK-IGNORE", "tested", `node_modules and dot dirs present: ${shown}`, failed || counts.some((c) => c !== 1));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }

  // 6. Watch self-trigger. Timing-dependent (fs.watch, recursive only on darwin/win32), so it lives here and not in
  // the test file. Deductive part: the filter (watch.ts:165-170) drops only names starting ".kiku"/"dist" and the
  // bare out-CSS basename; recursive events carry relative paths ("out/kiku.css"), and the contract's directory
  // (the project root by default) is watched too (:154-155), so any non-default out path re-triggers a rebuild.
  if (!quick) {
    const { watchKikuProject } = await import("../../src/watch.ts");
    for (const [label, css, dts] of [["inside target", "src/out/kiku.css", "src/kiku.d.ts"], ["outside target (e.g. --out public/kiku.css)", "public/kiku.css", "public/kiku.d.ts"], ["default .kiku/", ".kiku/kiku.css", ".kiku/kiku.d.ts"]] as const) {
      const dir = mkdtempSync(join(tmpdir(), "kiku-inv-watch-"));
      try {
        mkdirSync(join(dir, "src"));
        writeFileSync(join(dir, "kiku.contract.json"), JSON.stringify({ extends: "minimal" }));
        writeFileSync(join(dir, "src", "a.tsx"), `export const A = () => <div className="p-4" />;\n`);
        let rebuilds = 0;
        const ctrl = await watchKikuProject({ targetDir: "src", cwd: dir, contractPath: join(dir, "kiku.contract.json"), outCssPath: css, outDtsPath: dts, debounceMs: 20, onRebuild: () => { rebuilds++; } });
        await new Promise((r) => setTimeout(r, 300));
        writeFileSync(join(dir, "src", "a.tsx"), `export const A = () => <div className="p-2" />;\n`);
        await new Promise((r) => setTimeout(r, 2000));
        ctrl.stop();
        const loop = rebuilds > 3, isDefault = label.startsWith("default");
        line(isDefault ? "WATCH-DEFAULT-OUT" : "WATCH-SELF-TRIGGER", loop ? "counterexample" : rebuilds === 0 ? "inconclusive" : "tested",
          `${process.platform}: ${rebuilds} rebuilds in 2 s after one source edit, outputs ${label}`, loop);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }
  }
  console.log(`\n${unexpected === 0 ? "OK" : "FAIL"}: ${unexpected} unexpected violation(s)`);
  return unexpected === 0 ? 0 : 1;
}

if (import.meta.main) process.exit(await main());
