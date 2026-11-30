// Invariant audit for the source-analysis and tooling modules (scanner, static-check, compiler caller,
// template parser, autofix, lift, LSP, MCP, CLI, project scan, watch, report, typegen, bundle, plugins).
//
// usage: bun run scripts/audit/invariants-tooling.ts [--runs N] [--seed S]
//
// Prints one line per invariant: id, verdict, counts. Exits 1 when an invariant is violated and the
// violation is not one of the KNOWN counterexamples below (tests/invariants-tooling.test.ts pins each
// known one as `test.failing`). This module also exports the generator and checkers that the test uses.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { applyStaticFixes } from "../../src/autofix.ts";
import { transformSource } from "../../src/compiler.ts";
import { parseContractBoundary } from "../../src/contract.ts";
import { buildLineStarts, extractFastClassesFromExpr, offsetToLineCol, parseFastInlineStyleExpr, scanFastJsx, type FastJsxNode } from "../../src/jsx-scanner.ts";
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
// Every construct carries tags: a Hazard (a known divergence, off unless allowed) or a fallback
// feature "fb-*" (makes the fast path return null; correct but uninteresting for the differential).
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
  /** Probability multiplier for fallback features (0 disables them). */
  readonly fallback: number;
  /** Boost one tag so one-feature-at-a-time samples contain it. */
  readonly boost?: string;
}
export const SAFE: GenOpts = { allow: new Set(), fallback: 0.15 };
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
    { w: 1, tag: "jsx-escape", gen: (rr) => `"${rr.pick(CLASSES)}\\t${rr.pick(CLASSES)}"` },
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
// Oracles
// ---------------------------------------------------------------------------
export const parseTsx = (src: string): ts.SourceFile => ts.createSourceFile("/v/a.tsx", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
export const syntaxOk = (sf: ts.SourceFile): boolean => ((sf as unknown as { parseDiagnostics: unknown[] }).parseDiagnostics ?? []).length === 0;

export interface FlatEl { readonly tagStart: number; readonly tag: string; readonly depth: number; readonly line: number; readonly col: number; readonly attrs: Record<string, string> }

/** The elements runStaticCheck's AST visitor visits (static-check.ts:646-694): JSX children are visited, attributes are not. */
export function tsVisitedElements(sf: ts.SourceFile): FlatEl[] {
  const out: FlatEl[] = [];
  const visit = (node: ts.Node, depth: number) => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const op = ts.isJsxElement(node) ? node.openingElement : node, start = op.getStart(sf);
      const lc = sf.getLineAndCharacterOfPosition(start), attrs: Record<string, string> = {};
      for (const a of op.attributes.properties) {
        if (!ts.isJsxAttribute(a) || !ts.isIdentifier(a.name)) continue;
        const init = a.initializer;
        attrs[a.name.text] = !init ? "bool:" : ts.isStringLiteral(init) ? `str:${init.text}` : `expr:${sf.text.slice(init.getStart(sf) + 1, init.getEnd() - 1)}`;
      }
      out.push({ tagStart: start, tag: op.tagName.getText(sf), depth, line: lc.line + 1, col: lc.character + 1, attrs });
      if (ts.isJsxElement(node)) for (const c of node.children) visit(c, depth + 1);
      return;
    }
    ts.forEachChild(node, (c) => visit(c, depth));
  };
  visit(sf, 0);
  return out;
}

export function flattenFast(roots: readonly FastJsxNode[]): FlatEl[] {
  const out: FlatEl[] = [];
  const walk = (ns: readonly FastJsxNode[], depth: number) => {
    for (const n of ns) {
      const attrs: Record<string, string> = {};
      for (const [k, a] of n.attrs) if (!k.includes(":")) attrs[k] = `${a.kind}:${a.value}`;
      out.push({ tagStart: n.tagStart, tag: n.tag, depth, line: n.line, col: n.col, attrs });
      walk(n.children, depth + 1);
    }
  };
  walk(roots, 0);
  return out;
}

export interface KikuCallOracle { readonly start: number; readonly end: number; readonly role: string; readonly variants: Record<string, string>; readonly extras: string[] }
/** Every `kiku(...)` call TypeScript sees; `null` entries mark calls with non-literal arguments. */
export function tsKikuCalls(sf: ts.SourceFile): (KikuCallOracle | null)[] {
  const out: (KikuCallOracle | null)[] = [];
  const strs = (e: ts.Expression): string[] | null =>
    ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e) ? e.text.split(/\s+/).filter(Boolean)
      : ts.isArrayLiteralExpression(e) ? (e.elements.every((x) => ts.isExpression(x) && strs(x) !== null) ? e.elements.flatMap((x) => strs(x as ts.Expression)!) : null) : null;
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "kiku") {
      const [role, vars, ...extra] = n.arguments;
      const variants: Record<string, string> = {};
      let ok = Boolean(role && ts.isStringLiteral(role));
      if (vars && !(ts.isIdentifier(vars) && vars.text === "undefined")) {
        if (ts.isObjectLiteralExpression(vars)) {
          for (const p of vars.properties) {
            if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && ts.isStringLiteral(p.initializer)) variants[p.name.text] = p.initializer.text;
            else ok = false;
          }
        } else ok = false;
      }
      const ex: string[] = [];
      for (const e of extra) { const s = strs(e); if (s) ex.push(...s); else ok = false; }
      out.push(ok ? { start: n.getStart(sf), end: n.getEnd(), role: (role as ts.StringLiteral).text, variants, extras: ex } : null);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** SCAN-NODES + SCAN-OFFSET + SCAN-KIKU: whenever scanFastJsx returns non-null, it equals the TS oracle. */
export function checkScannerAgainstTs(src: string, scan: typeof scanFastJsx = scanFastJsx): "discard" | "fallback" | "taken" {
  const sf = parseTsx(src);
  if (!syntaxOk(sf)) return "discard";
  const fast = scan(src);
  if (!fast) return "fallback";
  const got = flattenFast(fast.roots), want = tsVisitedElements(sf);
  for (const el of got) {
    if (src[el.tagStart] !== "<" || src.slice(el.tagStart + 1, el.tagStart + 1 + el.tag.length) !== el.tag) throw new Error(`offset ${el.tagStart} is not on "<${el.tag}"`);
  }
  assertEq(got, want, "scanner elements (tagStart, tag, depth, line, col, attrs) differ from TypeScript");
  const withKiku = scan(src, { collectKikuCalls: true });
  if (withKiku) {
    const oracle = tsKikuCalls(sf);
    if (oracle.some((c) => c === null)) throw new Error("scanner accepted a file with a dynamic kiku() call");
    const norm = (cs: readonly { start: number; end: number; role: string; variants: Record<string, string>; extras: string[] }[]) =>
      [...cs].map(({ start, end, role, variants, extras }) => ({ start, end, role, variants, extras })).sort((a, b) => a.start - b.start);
    assertEq(norm(withKiku.kikuCalls), norm(oracle as KikuCallOracle[]), "kiku() call spans/arguments differ from TypeScript");
  }
  return "taken";
}

// ---------------------------------------------------------------------------
// Callers: static-check and compiler, fast path vs forced AST path
// ---------------------------------------------------------------------------
let contractPromise: Promise<CompiledContract> | null = null;
export const loadMinimalContract = (): Promise<CompiledContract> => (contractPromise ??= parseContractBoundary({ contractInput: { extends: "minimal" } }));

const ADAPTER_RE = /@base-ui\/|@radix-ui\/|@ark-ui\/|@zag-js\//;
/** Replicates the acceptance conditions of tryFastStaticCheckFile (static-check.ts:561-589). */
export function staticFastReason(src: string): "taken" | "adapter" | "scanner-null" | "class-expr" | "style-expr" {
  if (ADAPTER_RE.test(src)) return "adapter";
  const s = scanFastJsx(src);
  if (!s) return "scanner-null";
  let reason: "taken" | "class-expr" | "style-expr" = "taken";
  const walk = (ns: readonly FastJsxNode[]) => {
    for (const n of ns) {
      if (reason !== "taken") return;
      const c = n.attrs.get("className") ?? n.attrs.get("class"), st = n.attrs.get("style");
      if (c?.kind === "expr" && !extractFastClassesFromExpr(c.value)) reason = "class-expr";
      else if (st?.kind === "expr" && !parseFastInlineStyleExpr(st.value)) reason = "style-expr";
      walk(n.children);
    }
  };
  walk(s.roots);
  return reason;
}

/** Replicates tryFastTransformSource's acceptance (compiler.ts:790-819). */
export function compilerFastReason(src: string): "taken" | "scanner-null" | "class-expr" {
  const s = scanFastJsx(src, { collectKikuCalls: true });
  if (!s) return "scanner-null";
  let ok = true;
  const walk = (ns: readonly FastJsxNode[]) => {
    for (const n of ns) {
      const c = n.attrs.get("className") ?? n.attrs.get("class");
      if (c?.kind === "expr" && !c.value.trim().startsWith("kiku(") && !extractFastClassesFromExpr(c.value.trim())) ok = false;
      if (ok) walk(n.children);
    }
  };
  walk(s.roots);
  return ok ? "taken" : "class-expr";
}

/** A trailing comment naming an adapter package makes tryFastStaticCheckFile bail (static-check.ts:561) without changing the TS AST. */
export const FORCE_AST_STATIC_SUFFIX = "\n// @base-ui/\n";
/** A leading regex statement makes scanFastJsx bail at offset 0 (jsx-scanner.ts:289, prevChar 0); no newline, so line numbers are unchanged. */
export const FORCE_AST_COMPILER_PREFIX = "/(?:)/;";

export function staticResult(contract: CompiledContract, files: ReadonlyMap<string, string>, order?: readonly string[]): unknown {
  const res: StaticCheckResult = runStaticCheck({ contract, files: order ?? [...files.keys()], cwd: "/v", inMemoryFiles: files });
  return { passed: res.passed, filesScanned: res.filesScanned, diagnostics: res.diagnostics, manifest: res.manifest };
}

export function checkStaticDifferential(contract: CompiledContract, src: string): "discard" | "fallback" | "taken" {
  if (!syntaxOk(parseTsx(src))) return "discard";
  if (staticFastReason(src) !== "taken") return "fallback";
  const fast = staticResult(contract, new Map([["/v/a.tsx", src]]));
  const ast = staticResult(contract, new Map([["/v/a.tsx", src + FORCE_AST_STATIC_SUFFIX]]));
  assertEq(fast, ast, "runStaticCheck fast path result differs from the TypeScript AST path");
  return "taken";
}

export function checkCompilerDifferential(contract: CompiledContract, src: string, dev: boolean): "discard" | "fallback" | "taken" {
  if (!syntaxOk(parseTsx(src))) return "discard";
  if (compilerFastReason(src) !== "taken") return "fallback";
  const forced = FORCE_AST_COMPILER_PREFIX + src;
  if (scanFastJsx(forced, { collectKikuCalls: true }) !== null) throw new Error("forcing prefix did not force the AST path");
  const f = transformSource(src, "/v/a.tsx", contract, { devInstrumentation: dev, cwd: "/v" });
  const a = transformSource(forced, "/v/a.tsx", contract, { devInstrumentation: dev, cwd: "/v" });
  const norm = (t: typeof f, code: string) => ({ code, staticFolds: t.staticFolds, dynamicLookups: t.dynamicLookups, instrumentedElements: t.instrumentedElements, usedUtilities: [...t.usedUtilities].sort(), usedElements: [...t.usedElements].sort() });
  const aCode = a.code.startsWith(FORCE_AST_COMPILER_PREFIX) ? a.code.slice(FORCE_AST_COMPILER_PREFIX.length) : `<<prefix moved>>${a.code}`;
  assertEq(norm(f, f.code), norm(a, aCode), "transformSource fast path result differs from the TypeScript AST path");
  return "taken";
}

// ---------------------------------------------------------------------------
// Line/column mapping
// ---------------------------------------------------------------------------
/** LINECOL-ROUNDTRIP: for every offset in [0, len], offsetToLineCol inverts buildLineStarts. */
export function checkLineColRoundTrip(text: string, toLc: typeof offsetToLineCol = offsetToLineCol): void {
  const starts = buildLineStarts(text);
  let nl = 0;
  for (let o = 0; o <= text.length; o++) {
    const { line, col } = toLc(starts, o);
    if (line !== nl + 1 || col < 1 || starts[line - 1]! + col - 1 !== o) throw new Error(`offset ${o} in ${JSON.stringify(text)} -> ${line}:${col}`);
    if (text.charCodeAt(o) === 10) nl++;
  }
}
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
/** LINECOL-TS: scanner line/col equals TypeScript's for every offset. */
export function lineColAgreesWithTs(text: string): boolean {
  const starts = buildLineStarts(text), sf = ts.createSourceFile("x.ts", text, ts.ScriptTarget.Latest, false);
  for (let o = 0; o <= text.length; o++) {
    const a = offsetToLineCol(starts, o), b = sf.getLineAndCharacterOfPosition(o);
    if (a.line !== b.line + 1 || a.col !== b.character + 1) return false;
  }
  return true;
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
// Audit main
// ---------------------------------------------------------------------------
/** Counterexamples already pinned as test.failing in tests/invariants-tooling.test.ts. */
export const KNOWN = new Set([
  "SCAN-NODES", "STATIC-EQUIV", "COMPILER-EQUIV", "LINECOL-TS", "TPL-NONELEMENT", "AUTOFIX-MONO", "AUTOFIX-REPARSE", "AUTOFIX-IDEMP", "WATCH-SELF-TRIGGER", "SCAN-FILES-UNIQUE",
]);

async function main(): Promise<number> {
  const flag = (n: string, d: number) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? Number(process.argv[i + 1]) : d; };
  const RUNS = flag("runs", 3000), SEED = flag("seed", 0x7a11ed);
  const contract = await loadMinimalContract();
  let unexpected = 0;
  const line = (id: string, verdict: string, detail: string, violated: boolean) => {
    const known = violated && KNOWN.has(id);
    if (violated && !known) unexpected++;
    console.log(`${id.padEnd(22)} ${verdict.padEnd(15)} ${detail}${violated ? (known ? "  [known counterexample]" : "  [UNEXPECTED VIOLATION]") : ""}`);
  };

  // 1. Differentials over the hazard-free grammar (must hold) and the full grammar (bucketed by hazard).
  for (const [id, check] of [
    ["SCAN-NODES", (s: string) => checkScannerAgainstTs(s)],
    ["STATIC-EQUIV", (s: string) => checkStaticDifferential(contract, s)],
    ["COMPILER-EQUIV", (s: string) => checkCompilerDifferential(contract, s, true)],
  ] as const) {
    const counts = { discard: 0, fallback: 0, taken: 0 };
    let safeFail = "";
    const rng = new Rng(SEED);
    for (let i = 0; i < RUNS; i++) {
      const p = genProgram(rng, SAFE);
      try { counts[check(renderProgram(p))]++; } catch (e) { safeFail ||= `${JSON.stringify(renderProgram(shrinkFailure(arbProgram(SAFE), p, (x) => { check(renderProgram(x)); })))}: ${(e as Error).message.split("\n")[0]}`; }
    }
    line(`${id}/safe`, "tested", `${counts.taken} fast-path samples equal (fallback ${counts.fallback}, invalid ${counts.discard})${safeFail ? ` FAIL ${safeFail}` : ""}`, Boolean(safeFail));
    const byHazard = new Map<string, { n: number; bad: number; example?: string }>();
    let untagged = "";
    const rng2 = new Rng(SEED ^ 0x55);
    for (let i = 0; i < RUNS; i++) {
      const p = genProgram(rng2, allHazards()), tags = [...programTags(p)].filter((t) => !t.startsWith("fb-")), src = renderProgram(p);
      let bad = false;
      try { if (check(src) !== "taken") continue; } catch { bad = true; }
      if (bad && tags.length === 0) untagged ||= JSON.stringify(src);
      // Attribute a mismatch to a hazard only when it is the sample's sole hazard.
      const key = tags.length === 0 ? "(none)" : tags.length === 1 ? tags[0]! : "(several)";
      const b = byHazard.get(key) ?? { n: 0, bad: 0 };
      b.n++; if (bad) { b.bad++; b.example ??= src; }
      byHazard.set(key, b);
    }
    const summary = [...byHazard].sort().map(([t, b]) => `${t}=${b.bad}/${b.n}`).join(" ");
    const anyBad = [...byHazard.values()].some((b) => b.bad > 0);
    line(id, anyBad ? "counterexample" : "tested", `mismatching/fast-path samples, by sole hazard: ${summary}`, anyBad);
    if (untagged) { unexpected++; console.log(`  UNEXPECTED untagged mismatch: ${untagged}`); }
  }

  // 2. One-feature-at-a-time fallback attribution (the scanner returns a bare null).
  for (const feature of [...FALLBACK_FEATURES, ...HAZARDS]) {
    const o: GenOpts = { allow: new Set(HAZARDS.includes(feature as Hazard) ? [feature] : []), fallback: 0, boost: feature };
    const rng = new Rng(SEED ^ feature.length * 7919);
    const reasons: Record<string, number> = {}, mism = { scan: 0, static: 0, compiler: 0 };
    let n = 0;
    for (let i = 0; i < 400; i++) {
      const p = genProgram(rng, o), tags = programTags(p);
      if (!tags.has(feature) || tags.size !== 1) continue;
      const src = renderProgram(p);
      if (!syntaxOk(parseTsx(src))) continue;
      n++;
      const r = `static:${staticFastReason(src)} compiler:${compilerFastReason(src)}`;
      reasons[r] = (reasons[r] ?? 0) + 1;
      for (const [k, c] of [["scan", () => checkScannerAgainstTs(src)], ["static", () => checkStaticDifferential(contract, src)], ["compiler", () => checkCompilerDifferential(contract, src, true)]] as const) {
        try { c(); } catch { mism[k]++; }
      }
    }
    console.log(`FEATURE ${feature.padEnd(20)} n=${n} ${Object.entries(reasons).map(([k, v]) => `${k}=${v}`).join(" ")} | mismatches scan=${mism.scan} static=${mism.static} compiler=${mism.compiler}`);
  }
  {
    const rng = new Rng(SEED), reasons: Record<string, number> = {};
    for (let i = 0; i < RUNS; i++) {
      const src = renderProgram(genProgram(rng, SAFE));
      if (!syntaxOk(parseTsx(src))) continue;
      const r = `static:${staticFastReason(src)}`;
      reasons[r] = (reasons[r] ?? 0) + 1;
    }
    console.log(`FEATURE safe-grammar-mix          ${Object.entries(reasons).map(([k, v]) => `${k}=${v}`).join(" ")}`);
  }

  // 3. Exhaustive line/column domains.
  {
    let n = 0, bad = 0;
    for (const s of allStrings(["a", "\n", "\r", "\t", "\u{1F600}"], 6)) { n++; try { checkLineColRoundTrip(s); } catch { bad++; } }
    line("LINECOL-ROUNDTRIP", "exhaustive", `${n} strings over {a,LF,CR,TAB,astral} len<=6, every offset; ${bad} violations`, bad > 0);
    let m = 0, mism = 0, first = "";
    for (const s of allStrings(["a", "\n", "\r", "\u2028"], 5)) { m++; if (!lineColAgreesWithTs(s)) { mism++; first ||= JSON.stringify(s); } }
    line("LINECOL-TS", mism ? "counterexample" : "exhaustive", `${mism}/${m} strings over {a,LF,CR,LS} len<=5 disagree with TypeScript; first ${first}`, mism > 0);
  }

  // 4. Template parser.
  {
    const rng = new Rng(SEED);
    let safeBad = "", hz = 0;
    for (let i = 0; i < RUNS; i++) { const s = genTemplate(rng, false); try { checkTemplateOffsets(s); } catch (e) { safeBad ||= `${JSON.stringify(s.src)} ${(e as Error).message.split("\n")[0]}`; } }
    for (let i = 0; i < RUNS; i++) { const s = genTemplate(rng, true); try { checkTemplateOffsets(s); } catch { hz++; } }
    line("TPL-OFFSET", "tested", `${RUNS} hazard-free templates${safeBad ? ` FAIL ${safeBad}` : " hold"}`, Boolean(safeBad));
    line("TPL-NONELEMENT", "counterexample", `${hz}/${RUNS} templates with "<3" text or "<!--" inside <script> mis-parse`, hz > 0);
  }

  // 5. Autofix over the finite two-elements-on-one-line domain.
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

  // 6. Watch self-trigger. Timing-dependent (fs.watch, recursive only on darwin/win32), so it lives here and not in
  // the test file. Deductive part: the filter (watch.ts:108-112) drops only names starting ".kiku"/"dist" and the
  // bare out-CSS basename; recursive events carry relative paths ("out/kiku.css"), and the contract's directory
  // (the project root by default) is watched too (:100-103), so any non-default out path re-triggers a rebuild.
  {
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

  // 7. Symlink cycles in both file walkers.
  {
    const { collectUiSourceFiles } = await import("../../src/project-scan.ts");
    const dir = mkdtempSync(join(tmpdir(), "kiku-inv-sym-"));
    try {
      mkdirSync(join(dir, "a"));
      writeFileSync(join(dir, "a", "x.tsx"), "export {};\n");
      symlinkSync("..", join(dir, "a", "loop"));
      const files = collectUiSourceFiles([dir]);
      line("SCAN-FILES-UNIQUE", files.length > 1 ? "counterexample" : "tested", `collectUiSourceFiles terminates (OS ELOOP limit) and lists 1 real file ${files.length} times`, files.length > 1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  console.log(`\n${unexpected === 0 ? "OK" : "FAIL"}: ${unexpected} unexpected violation(s)`);
  return unexpected === 0 ? 0 : 1;
}

if (import.meta.main) process.exit(await main());
