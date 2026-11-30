// Implicit invariants of the source-analysis and tooling modules, each with a verdict:
// tested (seeded generator), exhaustive (finite domain), deductive (argument in the comment),
// or counterexample (`test.failing`: the property, pinned to a minimal input; it flips when the bug is fixed).
// Generator, oracles and long enumerations live in scripts/audit/invariants-tooling.ts.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import * as A from "../scripts/audit/invariants-tooling.ts";
import { applyStaticFixes } from "../src/autofix.ts";
import { generateStandaloneBundle } from "../src/bundle.ts";
import { runCli } from "../src/cli.ts";
import { transformSource } from "../src/compiler.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { kikuEsbuildPlugin } from "../src/esbuild-plugin.ts";
import { buildLineStarts, offsetToLineCol, scanFastJsx } from "../src/jsx-scanner.ts";
import { liftSourceFiles } from "../src/lift.ts";
import { createLspStreamParser, encodeLspMessage, handleLspMessage, KikuLspSession, type LspMessage } from "../src/lsp.ts";
import { handleMcpRequest } from "../src/mcp.ts";
import { collectUiSourceFiles } from "../src/project-scan.ts";
import { generateAuditReportHtml } from "../src/report-html.ts";
import { runStaticCheck } from "../src/static-check.ts";
import { parseTemplateFile } from "../src/template-parser.ts";
import { analyzeProject } from "../src/analyze.ts";
import { generatePlaygroundHtml } from "../src/playground.ts";
import { processCssWithKiku } from "../src/postcss-plugin.ts";
import { prepareKikuNextAssets } from "../src/next-plugin.ts";
import { generateContractDts } from "../src/typegen.ts";
import { kikuVitePlugin } from "../src/vite-plugin.ts";
import type { StaticCheckResult } from "../src/types.ts";

const ROOT = join(import.meta.dir, "..");
const CLI = join(ROOT, "src", "cli.ts");
const contract = await A.loadMinimalContract();
const withTmp = <T>(fn: (dir: string) => T): T => {
  const dir = mkdtempSync(join(tmpdir(), "kiku-inv-"));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
};
const staticOf = (src: string, path = "/v/a.tsx"): StaticCheckResult =>
  runStaticCheck({ contract, files: [path], cwd: "/v", inMemoryFiles: new Map([[path, src]]) });
/** Differential holds or the fast path declined the file; a fix of either kind flips the pinned test. */
const staticAgrees = (src: string) => expect(["taken", "fallback"]).toContain(A.checkStaticDifferential(contract, src));
const compilerAgrees = (src: string) => expect(["taken", "fallback"]).toContain(A.checkCompilerDifferential(contract, src, true));
const hazardOnly = (h: string): A.GenOpts => ({ allow: new Set([h]), fallback: 0, boost: h });

// ---------------------------------------------------------------------------
// jsx-scanner.ts: the fast path equals the TypeScript AST path whenever it returns non-null
// ---------------------------------------------------------------------------
describe("jsx-scanner: differential against TypeScript (hazard-free TSX grammar)", () => {
  // SCAN-NODES / SCAN-OFFSET / SCAN-KIKU, tested. Covers: comments and strings holding `<div className=`,
  // templates with substitutions, generic arrows `<T,>`, comparisons and division, type casts, CRLF, tabs,
  // astral text, entities, fragments, self-closing, member and namespaced tags, multi-line className strings and
  // templates, cn/clsx/cx/twMerge with &&, ternaries, identifiers and member access, kiku() in attributes and at
  // top level, spreads, style objects. Not covered: the hazards listed in scripts/audit (each pinned below).
  test("SCAN-NODES: elements, offsets, line/col, attributes and kiku() spans equal the TS AST", () => {
    let taken = 0;
    A.forAll(A.arbProgram(A.SAFE), (p) => { if (A.checkScannerAgainstTs(A.renderProgram(p)) === "taken") taken++; }, { runs: 400, seed: 0x5ca1, label: "SCAN-NODES" });
    expect(taken).toBeGreaterThan(300);
  });
  test("STATIC-EQUIV: runStaticCheck fast path result (diagnostics + manifest) equals the forced AST path", () => {
    let taken = 0;
    A.forAll(A.arbProgram(A.SAFE), (p) => { if (A.checkStaticDifferential(contract, A.renderProgram(p)) === "taken") taken++; }, { runs: 250, seed: 0x57a7, label: "STATIC-EQUIV" });
    expect(taken).toBeGreaterThan(150);
  });
  test("COMPILER-EQUIV: transformSource fast path (code, folds, utilities, elements) equals the forced AST path", () => {
    let taken = 0;
    A.forAll(A.arbProgram(A.SAFE), (p) => { if (A.checkCompilerDifferential(contract, A.renderProgram(p), true) === "taken") taken++; }, { runs: 250, seed: 0xc0de, label: "COMPILER-EQUIV" });
    A.forAll(A.arbProgram(A.SAFE), (p) => { A.checkCompilerDifferential(contract, A.renderProgram(p), false); }, { runs: 80, seed: 0xc0df });
    expect(taken).toBeGreaterThan(150);
  });
  test("the forcing tricks really reach the AST path without changing it", () => {
    const src = `const a = <div className="z-10" />;`;
    expect(A.staticFastReason(src + A.FORCE_AST_STATIC_SUFFIX)).toBe("adapter");
    expect(scanFastJsx(A.FORCE_AST_COMPILER_PREFIX + src, { collectKikuCalls: true })).toBeNull();
    expect(staticOf(src).diagnostics).toEqual(staticOf(src + A.FORCE_AST_STATIC_SUFFIX).diagnostics);
  });

  // Each checker can fail: one hazard enabled, or a deliberately broken scanner, is rejected.
  test("checkers reject a known hazard and a broken scanner", () => {
    expect(() => A.forAll(A.arbProgram(hazardOnly("jsx-escape")), (p) => { A.checkScannerAgainstTs(A.renderProgram(p)); }, { runs: 200 })).toThrow(/SCAN|differ/);
    expect(() => A.forAll(A.arbProgram(hazardOnly("helper-nonstring")), (p) => { A.checkStaticDifferential(contract, A.renderProgram(p)); }, { runs: 200 })).toThrow(/runStaticCheck/);
    expect(() => A.forAll(A.arbProgram(hazardOnly("attr-jsx")), (p) => { A.checkCompilerDifferential(contract, A.renderProgram(p), true); }, { runs: 200 })).toThrow(/transformSource/);
    const offByOne = ((code: string, o?: { collectKikuCalls?: boolean }) => {
      const r = scanFastJsx(code, o);
      if (!r) return r;
      const bump = (ns: readonly any[]): any[] => ns.map((n) => ({ ...n, col: n.col + 1, children: bump(n.children) }));
      return { ...r, roots: bump(r.roots) };
    }) as typeof scanFastJsx;
    expect(() => A.checkScannerAgainstTs(`const a = <div className="p-4" />;`, offByOne)).toThrow(/differ/);
  });
});

describe("jsx-scanner: pinned counterexamples (one bug each)", () => {
  // Highest impact: the compiler's fast path never looks inside attribute expressions (jsx-scanner.ts:348-375
  // only skips them), while the AST visitor (compiler.ts, ts.forEachChild) does. Tree-shaken CSS loses the class.
  test.failing("COMPILER-EQUIV attr-jsx: classes of JSX passed as a prop reach usedUtilities", () => {
    const fast = transformSource(`const a = <A icon={<b className="p-4" />} />;`, "/v/a.tsx", contract, {});
    expect(fast.usedUtilities).toContain("p-4");
  });
  test.failing("COMPILER-EQUIV attr-jsx: a custom element in a render prop reaches usedElements", () => {
    const fast = transformSource(`const a = <A render={() => <kiku-dialog />} />;`, "/v/a.tsx", contract, {});
    expect(fast.usedElements).toContain("kiku-dialog");
  });
  // Fast path checks a cn() conditional's strings only; the AST marks `undefined`/identifier operands dynamic,
  // which sets display "unknown" and suppresses layout checks (static-check.ts:160, :376). Fast reports gap-2.
  test.failing("STATIC-EQUIV helper-nonstring: `cond ? \"x\" : undefined` inside cn() is dynamic", () => {
    staticAgrees(`const a = <div className={cn("gap-2", open ? "ring" : undefined)} />;`);
  });
  test.failing("STATIC-EQUIV helper-compare: a comparison operand string is not a class", () => {
    staticAgrees(`const a = <div><span className={cn(pos === "relative" && "top-0")} /></div>;`);
  });
  // JSX attribute strings have no escapes; the scanner's skipString/unquote treat `\` as one (jsx-scanner.ts:84,120).
  test.failing("STATIC-EQUIV jsx-escape: a backslash in a JSX attribute string is literal", () => {
    staticAgrees(`const a = <div className="z-10\\tz-20" />;`);
  });
  test.failing("STATIC-EQUIV js-escape: \\u escapes in a className string expression are decoded", () => {
    staticAgrees(`const a = <div className={"z-10\\u0020flex"} />;`);
  });
  // Regex literal after `)` or `}` is read as division (jsx-scanner.ts:289), its quote opens a string, JSX is skipped.
  test.failing("STATIC-EQUIV regex-after-paren: JSX after `if (x) /'/` is still checked", () => {
    staticAgrees(`if (a) /'/.test(s);\nconst el = <div className="z-10" />;\nconst t = 'y';\n`);
  });
  test.failing("STATIC-EQUIV regex-after-brace: JSX after `{}\\n/\"/` is still checked", () => {
    staticAgrees(`function f() {}\n/"/.test(s);\nconst a = <div className="z-10" />;\nconst b = "";\n`);
  });
  test.failing("STATIC-EQUIV template-jsx: JSX inside a template substitution is checked", () => {
    staticAgrees("const s = `${<div className=\"z-10\" />}`;\n");
  });
  test.failing("STATIC-EQUIV generic-tag: `<Foo<T> />` is checked", () => {
    staticAgrees(`const a = <Foo<string> className="bg-ink-primary" />;\n`);
  });
  test.failing("STATIC-EQUIV space-tag: `< div>` (valid TSX) is checked", () => {
    staticAgrees(`const a = < div className="z-10">it's</ div>;\n`);
  });
  // Static style objects are matched by regex (jsx-scanner.ts:258-261), the AST reads properties (static-check.ts:667-678).
  test.failing("STATIC-EQUIV style-cond: `display: c ? \"block\" : \"none\"` sets display like the AST", () => {
    staticAgrees(`const a = <div><span style={{ display: open ? "block" : "none" }} className="mt-2" /></div>;`);
  });
  test.failing("STATIC-EQUIV style-quoted-key: `\"display\": \"block\"` sets display", () => {
    staticAgrees(`const a = <div><span style={{ "display": "block" }} className="mt-2" /></div>;`);
  });
  test.failing("STATIC-EQUIV style-template: `display: \\`block\\`` sets display", () => {
    staticAgrees("const a = <div><span style={{ display: `block` }} className=\"mt-2\" /></div>;");
  });
  test.failing("STATIC-EQUIV style-nested: a nested object's display key is ignored", () => {
    staticAgrees(`const a = <div><span style={{ a: { display: "block" } }} className="mt-2" /></div>;`);
  });
  test.failing("STATIC-EQUIV style-case: `Display` is not `display`", () => {
    staticAgrees(`const a = <div><span style={{ Display: "block" }} className="mt-2" /></div>;`);
  });
  // buildLineStarts counts LF only (jsx-scanner.ts:45-48); TypeScript also breaks lines at CR, U+2028, U+2029, so
  // the fast and AST paths disagree. For CR the fast side is wrong (LSP counts CR); for U+2028 the AST side is.
  test.failing("LINECOL-TS: the fast and AST paths agree on line numbers for CR and U+2028", () => {
    expect(A.lineColAgreesWithTs("a\u2028b")).toBe(true);
    expect(A.lineColAgreesWithTs("a\rb")).toBe(true);
  });
});

describe("jsx-scanner: line/column mapping", () => {
  // LINECOL-ROUNDTRIP, exhaustive: 3906 strings over {a, LF, CR, TAB, astral} of length <= 5, every offset 0..len.
  // Deductive too: buildLineStarts lists 0 and i+1 for each LF (ascending); the binary search (:51-59) keeps the
  // invariant starts[lo-1] <= offset < starts[hi+1], so it returns the last start <= offset; line = its index + 1,
  // and col - 1 = offset - start. CR, TAB and surrogate pairs are ordinary code units, so col is UTF-16 based.
  test("LINECOL-ROUNDTRIP: offsetToLineCol inverts buildLineStarts on every offset", () => {
    let n = 0;
    for (const s of A.allStrings(["a", "\n", "\r", "\t", "\u{1F600}"], 5)) { A.checkLineColRoundTrip(s); n++; }
    expect(n).toBe(3906);
    expect(() => A.checkLineColRoundTrip("a\nb", (st, o) => ({ ...offsetToLineCol(st, o), col: offsetToLineCol(st, o).col + (o > 2 ? 1 : 0) }))).toThrow();
  });
});

// ---------------------------------------------------------------------------
// static-check.ts
// ---------------------------------------------------------------------------
describe("static-check", () => {
  // STATIC-ORDER, tested: the diagnostic multiset does not depend on file order. Deductive: files are checked
  // one at a time from the same immutable rootContext (:611); the shared caches (:54, :84) memoize pure functions
  // keyed by everything they read, so each file's diagnostics depend only on (file, contract).
  const orderInvariant = (ps: readonly A.GProgram[], extract: (r: any) => unknown[]) => {
    const files = new Map(ps.map((p, i) => [`/v/f${i}.tsx`, A.renderProgram(p)]));
    const keys = [...files.keys()];
    const norm = (r: any) => extract(r).map((d) => JSON.stringify(d)).sort();
    const a = A.staticResult(contract, files, keys);
    A.assertEq(norm(A.staticResult(contract, files, [...keys].reverse())), norm(a), "result depends on file order");
    A.assertEq(A.staticResult(contract, files, keys), a, "two identical runs differ");
    return extract(a).length;
  };
  test("STATIC-ORDER: diagnostics as a multiset are independent of file order; runs are deterministic", () => {
    const arb: A.Arb<A.GProgram[]> = { gen: (r) => [0, 1, 2].map(() => A.genProgram(r, A.SAFE)) };
    let seen = 0;
    A.forAll(arb, (ps) => { seen += orderInvariant(ps, (r) => r.diagnostics); }, { runs: 60, seed: 0x0de7 });
    expect(seen).toBeGreaterThan(100);
    // The same checker rejects an order-dependent field (interactive target ids, pinned below).
    const btn = (cls: string): A.GProgram => ({ pre: [], post: [], crlf: false, roots: [{ ctx: 0, node: { k: "el", tag: "button", attrs: [{ t: `className="${cls}"`, tags: [], nl: false }], kids: [], self: true, inline: true } }] });
    expect(() => orderInvariant([btn("p-2"), btn("p-4")], (r) => r.manifest.interactiveTargets.map((t: any) => `${t.id}@${t.src}`))).toThrow(/file order/);
  });
  // Ids are `${role}:${slot}:${global index}` (:521), so the id bound to an element changes with file order.
  test.failing("STATIC-TARGET-IDS: the (id, src) pairs in the manifest do not depend on file order", () => {
    const files = new Map([["/v/a.tsx", `const a = <button className="p-2" />;`], ["/v/b.tsx", `const b = <button className="p-4" />;`]]);
    const pairs = (order: string[]) => (A.staticResult(contract, files, order) as any).manifest.interactiveTargets.map((t: any) => `${t.id}@${t.src}`).sort();
    expect(pairs(["/v/a.tsx", "/v/b.tsx"])).toEqual(pairs(["/v/b.tsx", "/v/a.tsx"]));
  });
  // STATIC-POS, tested on both paths: every TSX diagnostic's line/col is inside the file and on the element's "<".
  const pointsAtLt = (src: string, diags: readonly { code: string; line: number; col: number }[]) => {
    const lines = src.split("\n");
    for (const d of diags) if (lines[d.line - 1]?.[d.col - 1] !== "<") throw new Error(`${d.code} at ${d.line}:${d.col} is not on "<"`);
    return diags.length;
  };
  test("STATIC-POS: every diagnostic points at the '<' of the element it reports", () => {
    let seen = 0;
    A.forAll(A.arbProgram(A.SAFE), (p) => {
      const src = A.renderProgram(p);
      for (const text of [src, src + A.FORCE_AST_STATIC_SUFFIX]) seen += pointsAtLt(src, staticOf(text).diagnostics);
    }, { runs: 150, seed: 0x9051 });
    expect(seen).toBeGreaterThan(200);
    const src = `const a = <div className="z-10" />;`;
    expect(() => pointsAtLt(src, staticOf(src).diagnostics.map((d) => ({ ...d, col: d.col + 1 })))).toThrow();
  });
  // STATIC-CWD (doc: FAILED -> FIXED). Deductive: cwd = options.cwd ?? process.cwd() (:607) and relative() always
  // receives two strings (:621). The label holds.
  test("STATIC-CWD: runStaticCheck works without cwd", () => {
    const r = runStaticCheck({ contract, files: ["/v/a.tsx"], inMemoryFiles: new Map([["/v/a.tsx", `const a = <div className="z-10" />;`]]) });
    expect(r.diagnostics[0]?.code).toBe("RAW_ZINDEX_FORBIDDEN");
  });
  // STATIC-FALSE-POS (doc: PROVED). The doc's three classes are unbounded, so this is tested, not a proof: 28
  // hand-picked cases on both paths (4 flex/grid parents x 5 sizing utilities on <span>, 5 mutually exclusive
  // same-group pairs, 3 custom layer names). "PROVED" overstates sampling. Outside these classes the fast path
  // does false-positive (helper-nonstring, style-* above), so the general "no false positive" claim fails.
  test("STATIC-FALSE-POS: 28 cases from the doc's three classes never false-positive (tested, both paths)", () => {
    const srcs: string[] = [];
    for (const parent of ["flex", "grid", "inline-flex", "[&>span]:block"]) for (const u of ["mt-2", "w-4", "my-1", "mb-2", "max-w-4"]) srcs.push(`const a = <div className="${parent}"><span className="${u}">x</span></div>;`);
    for (const [x, y] of [["p-2", "p-4"], ["flex", "block"], ["z-10", "z-20"], ["bg-surface-card", "bg-surface-canvas"], ["relative", "absolute"]]) srcs.push(`const a = <div className={cn(flag ? "${x}" : "${y}")} />;`);
    for (const l of ["layer-foo", "layer-x1", "layer-"]) srcs.push(`const a = <div><div className="${l}" /></div>;`);
    for (const s of srcs) for (const t of [s, s + A.FORCE_AST_STATIC_SUFFIX]) {
      const bad = staticOf(t).diagnostics.filter((d) => d.code !== "RAW_ZINDEX_FORBIDDEN");
      expect({ src: s, bad }).toEqual({ src: s, bad: [] });
    }
    expect(srcs.length).toBe(28);
  });
  // SUPPRESS-SCOPE, deductive: data-kiku-ignore is read only through hasAttr of the element itself (:309, :519)
  // and is not stored in ElementContext (:535-542), so it never suppresses another element. There is no
  // comment-style suppression in this module at all.
  test("SUPPRESS-SCOPE: data-kiku-ignore suppresses only its own element", () => {
    const t = (src: string) => staticOf(src).manifest.interactiveTargets.map((x) => x.role);
    expect(t(`const a = <div data-kiku-ignore><button className="p-2" /></div>;`)).toEqual(["button"]);
    expect(t(`const a = <div><button data-kiku-ignore className="p-2" /><button className="p-2" /></div>;`)).toEqual(["button"]);
  });
});

// ---------------------------------------------------------------------------
// autofix.ts
// ---------------------------------------------------------------------------
describe("autofix", () => {
  // AUTOFIX-TOUCH, tested here (exhaustive over the 144-config domain in scripts/audit): writes only files that
  // have a patch and only lines named by a diagnostic. Deductive: writeFileSync runs only when `modified`
  // (:97-99), which is set only when a diagnostic's own line changed (:90-93).
  test("AUTOFIX-TOUCH: only reported lines of reported files change", async () => {
    const rng = new A.Rng(0xf1f1);
    for (let i = 0; i < 25; i++) {
      const r = await A.runFixRound(contract, { "a.tsx": A.renderProgram(A.genProgram(rng, A.SAFE)), "b.tsx": "export const B = 1;\n" });
      expect(r.touchedOk).toBe(true);
    }
    const broken: typeof applyStaticFixes = (o) => {
      const res = applyStaticFixes(o);
      for (const f of o.files) writeFileSync(f, `// touched\n${readFileSync(f, "utf8")}`);
      return res;
    };
    expect((await A.runFixRound(contract, { "a.tsx": `const a = <div className="z-10" />;\n` }, broken)).touchedOk).toBe(false);
  });
  // AUTOFIX-MONO (doc: PROVED), counterexample from the exhaustive domain (10/144 configs): the fix rewrites the
  // first `text-ink-primary` on the line (autofix.ts:73-75), which belongs to the element that passed.
  // The doc also lists COLOR_ROLE_MISUSE and INVALID_CSS_INERT_PROP as fixable; autofix.ts:47 handles neither.
  test.failing("AUTOFIX-MONO: a fix round never increases the diagnostic count", async () => {
    const r = await A.runFixRound(contract, { "a.tsx": `export const A = () => <div><div className="bg-surface-canvas"><p className="text-ink-primary">a</p></div><div className="bg-surface-accent"><p className="text-ink-primary">b</p></div></div>;\n` });
    expect(r.after).toBeLessThanOrEqual(r.before);
  });
  test.failing("AUTOFIX-IDEMP: after one fix round nothing fixable remains", async () => {
    const r = await A.runFixRound(contract, { "a.tsx": `export const A = () => <div><div className="bg-surface-canvas"><p className="text-ink-primary">a</p></div><div className="bg-surface-accent"><p className="text-ink-primary">b</p></div></div>;\n` });
    expect(r.secondPatches).toBe(0);
  });
  // The CONFLICTING_UTILITY regex (:86) removes the first whitespace-delimited `flex` on the line, here an identifier.
  test.failing("AUTOFIX-REPARSE: fixed output re-parses", async () => {
    const r = await A.runFixRound(contract, { "a.tsx": `const flex = <div className="flex block" />;\n` });
    expect(r.reparses).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// template-parser.ts
// ---------------------------------------------------------------------------
describe("template-parser", () => {
  // TPL-OFFSET, tested + deductive: maskNewlines replaces each non-LF UTF-16 code unit with one space (:26, no `u`
  // flag), so `cleaned` has the same length and the same LF offsets as the source; line starts computed on
  // cleaned (:108) are the source's line starts, so every (line, col) maps back to the source offset.
  test("TPL-OFFSET: nodes map back to '<tag' in the original .html/.vue/.svelte/.astro source", () => {
    A.forAll({ gen: (r) => A.genTemplate(r, false) }, (s) => A.checkTemplateOffsets(s), { runs: 400, seed: 0x7e3 });
    const shifted = ((src: string, f: string) => {
      const r = parseTemplateFile(src, f);
      return { ...r, roots: r.roots.map((n) => ({ ...n, col: n.col + 1 })) };
    }) as typeof parseTemplateFile;
    expect(() => A.checkTemplateOffsets({ src: `<div class="p-4"></div>`, ext: ".html", real: [{ off: 0, tag: "div" }] }, shifted)).toThrow();
  });
  test.failing("TPL-NONELEMENT: text `<3` is not an element", () => {
    expect(parseTemplateFile(`<p>I <3 you</p>`, "/v/a.html").roots[0]!.children).toEqual([]);
  });
  // Comments are masked before scripts (:32-33), so "<!--" inside a <script> string masks real markup.
  test.failing("TPL-SCRIPT-COMMENT: `<!--` inside a script string does not hide the next element", () => {
    const r = parseTemplateFile(`<script>const s = "<!--";</script><div class="z-10"></div>-->`, "/v/a.html");
    expect(r.roots.map((n) => n.tag)).toContain("div");
  });
});

// ---------------------------------------------------------------------------
// lsp.ts
// ---------------------------------------------------------------------------
const arbMessages: A.Arb<{ msgs: LspMessage[]; cuts: number[]; zeros: number[] }> = {
  gen: (r) => {
    const str = () => Array.from({ length: r.int(0, 12) }, () => r.pick(["a", "\u3042", "\u{1F600}", "Content-Length: 5\r\n\r\n", "\\", "\"", "\n", "\ud800"])).join("");
    const msgs = Array.from({ length: r.int(1, 5) }, (_, i) => ({ jsonrpc: "2.0" as const, id: i, method: str(), params: { text: str(), n: r.int(-5, 5) } }));
    return { msgs, cuts: Array.from({ length: r.int(0, 30) }, () => r.int(1, 400)), zeros: Array.from({ length: r.int(0, 2) }, () => r.int(0, msgs.length)) };
  },
};
function feedAll(bytes: Buffer, cuts: readonly number[]): LspMessage[] {
  const got: LspMessage[] = [], feed = createLspStreamParser((m) => got.push(m));
  const points = [...new Set(cuts.filter((c) => c < bytes.length))].sort((a, b) => a - b);
  let prev = 0;
  for (const p of [...points, bytes.length]) { feed(bytes.subarray(prev, p)); prev = p; }
  return got;
}
describe("lsp", () => {
  // LSP-FRAMING (doc: PROVED), deductive + tested. Argument: let the buffer start at a frame boundary. The header
  // prefix "Content-Length: N" contains no CR/LF, so the first "\r\n\r\n" in the buffer (:412) is this frame's
  // header end, and it exists only once the whole header has arrived. N = Buffer.byteLength of the body (:402-403),
  // so slicing [h+4, h+4+N) (:416-419) is exactly the body and leaves the buffer at the next boundary; if fewer
  // bytes arrived it waits (:417). JSON.stringify is well-formed (lone surrogates become \u escapes), so the body
  // round-trips through UTF-8. Holds for every chunking and every JSON-roundtrippable message. A zero-length frame
  // is skipped by the JSON.parse catch without desync. The label holds for frames this encoder writes.
  test("LSP-FRAMING: any chunking of encoded frames (plus zero-length frames) decodes to the same messages", () => {
    A.forAll(arbMessages, ({ msgs, cuts, zeros }) => {
      const parts: Buffer[] = [];
      msgs.forEach((m, i) => { if (zeros.includes(i)) parts.push(Buffer.from("Content-Length: 0\r\n\r\n")); parts.push(encodeLspMessage(m)); });
      A.assertEq(feedAll(Buffer.concat(parts), cuts), msgs, "decoded messages differ");
    }, { runs: 400, seed: 0x15b });
    const broken = (m: LspMessage) => { const b = JSON.stringify(m); return Buffer.from(`Content-Length: ${b.length}\r\n\r\n${b}`); };
    expect(() => A.forAll(arbMessages, ({ msgs, cuts }) => { A.assertEq(feedAll(Buffer.concat(msgs.map(broken)), cuts), msgs, "x"); }, { runs: 200 })).toThrow();
  });
  // The length regex (:414) is not anchored to a header line, so another header ending in "content-length" wins.
  test.failing("LSP-HEADER: a header named X-Content-Length does not override Content-Length", () => {
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "x" }));
    expect(feedAll(Buffer.concat([Buffer.from(`X-Content-Length: 3\r\nContent-Length: ${body.length}\r\n\r\n`), body]), []).length).toBe(1);
  });
  // LSP-UTF16, tested: ranges are UTF-16 code-unit offsets into the line (astral text before the element).
  test("LSP-UTF16: diagnostic ranges index the line in UTF-16 code units", async () => {
    const session = new KikuLspSession({ contract, cwd: tmpdir() });
    const rng = new A.Rng(0x16);
    let checked = 0;
    for (let i = 0; i < 60; i++) {
      const pad = Array.from({ length: rng.int(0, 4) }, () => rng.pick(["\u{1F600}", "\u3042", "\t", "a"])).join("");
      const cls = rng.pick(["z-10", "bg-ink-primary", "text-surface-card", "flex block"]);
      const text = `const s = "${pad}"; const a = <div className="${cls}" />;`;
      const [msg] = await handleLspMessage(session, { jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri: `file:///v/u${i}.tsx`, text } } });
      for (const d of (msg!.params as any).diagnostics) {
        const tok = d.data.offendingToken;
        if (tok) expect(text.slice(d.range.start.character, d.range.end.character)).toBe(tok);
        else expect(text[d.range.start.character]).toBe("<");
        checked++;
        // A UTF-8 byte offset (the classic framing mistake) lands elsewhere whenever non-ASCII text precedes it.
        if (/[^\x00-\x7f]/.test(pad)) expect(Buffer.byteLength(text.slice(0, d.range.start.character))).not.toBe(d.range.start.character);
      }
    }
    expect(checked).toBeGreaterThan(50);
  });
  // findTokenCol is indexOf (:114-116): "z-10" is found inside "hover:z-10", so the quick fix edits the wrong token.
  test.failing("LSP-TOKEN-RANGE: a diagnostic range covers a whole class token", async () => {
    const session = new KikuLspSession({ contract, cwd: tmpdir() });
    const text = `const a = <div className="hover:z-10 z-10" />;`;
    const [msg] = await handleLspMessage(session, { jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri: "file:///v/t.tsx", text } } });
    const d = (msg!.params as any).diagnostics.find((x: any) => x.code === "RAW_ZINDEX_FORBIDDEN");
    expect(/[\s"']/.test(text[d.range.start.character - 1]!)).toBe(true);
  });
  // LSP-ID, tested: every request (id present) gets a reply carrying that id. The stdio server additionally turns a
  // thrown handler into a -32603 reply with the id (:435-441), so at the protocol level this is deductive.
  const lspAnswersIds = async (handle: typeof handleLspMessage) => {
    const session = new KikuLspSession({ contract, cwd: tmpdir() });
    const rng = new A.Rng(0x1d);
    const methods = ["initialize", "shutdown", "textDocument/completion", "textDocument/hover", "textDocument/formatting", "textDocument/codeAction", "nope/x"];
    for (let i = 0; i < 200; i++) {
      const id = rng.bool() ? rng.int(0, 1e6) : `s${i}`;
      const params = rng.pick([undefined, {}, { textDocument: { uri: "file:///v/none.tsx" }, position: { line: rng.int(-2, 3), character: rng.int(-2, 99) } }, { textDocument: 5 }]);
      const out = await handle(session, { jsonrpc: "2.0", id, method: rng.pick(methods), params: params as any });
      if (!out.some((m) => m.id === id)) throw new Error(`no reply with id ${id}`);
    }
  };
  test("LSP-ID: handleLspMessage answers each request with its id", async () => {
    await lspAnswersIds(handleLspMessage);
    await expect(lspAnswersIds(async (se, m) => (await handleLspMessage(se, m)).map((r) => ({ ...r, id: null })))).rejects.toThrow(/no reply/);
  });
  test.failing("LSP-NEVER-THROW: handleLspMessage resolves for a malformed codeAction range", async () => {
    const session = new KikuLspSession({ contract, cwd: tmpdir() });
    await handleLspMessage(session, { jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri: "file:///v/r.tsx", text: `const a = <div className="z-10" />;` } } });
    await handleLspMessage(session, { jsonrpc: "2.0", id: 1, method: "textDocument/codeAction", params: { textDocument: { uri: "file:///v/r.tsx" }, range: 5 as any } });
  });
});

// ---------------------------------------------------------------------------
// mcp.ts and cli.ts
// ---------------------------------------------------------------------------
const fakeEngine = { getCachedViolation: () => undefined, verify: async () => ({ ok: true }) } as any;
describe("mcp", () => {
  // MCP-ID, tested over well-formed requests: the response carries the request id.
  const mcpAnswersIds = async (handle: typeof handleMcpRequest) => {
    const rng = new A.Rng(0x3c9);
    for (let i = 0; i < 150; i++) {
      const id = rng.pick([rng.int(0, 99), `r${i}`, null]);
      const method = rng.pick(["initialize", "tools/list", "resources/list", "resources/read", "tools/call", "x/y"]);
      const params = rng.pick([{}, { uri: rng.pick(["kiku://contract/compact", "kiku://contract/rules", "kiku://nope"]) }, { name: rng.pick(["kiku_inspect_violation", "nope", "kiku_verify"]), arguments: { violationId: "v", url: "http://x" } }]);
      const res = await handle(fakeEngine, { jsonrpc: "2.0", id, method, params }, contract);
      if (res.id !== id) throw new Error(`reply id ${res.id} for request ${id}`);
    }
  };
  test("MCP-ID: each well-formed request is answered with its id", async () => {
    await mcpAnswersIds(handleMcpRequest);
    await expect(mcpAnswersIds(async (e, r, c) => ({ ...(await handleMcpRequest(e, r, c)), id: 0 }))).rejects.toThrow(/reply id/);
  });
  // `req.id` (:60) and String(params.uri/name) (:66, :75) run outside the try.
  test.failing("MCP-NEVER-THROW: a null request is answered, not thrown", async () => {
    await handleMcpRequest(fakeEngine, null as any, contract);
  });
  test.failing("MCP-NEVER-THROW: a uri whose toString is not callable keeps the request id", async () => {
    const res = await handleMcpRequest(fakeEngine, { jsonrpc: "2.0", id: 7, method: "resources/read", params: { uri: { toString: 1 } } }, contract);
    expect(res.id).toBe(7);
  });
  // JSON-RPC 2.0 section 4.1: a notification (no id) must not be answered; MCP clients send notifications/initialized.
  test.failing("MCP-NOTIFY: notifications get no response", async () => {
    const res = await handleMcpRequest(fakeEngine, { jsonrpc: "2.0", method: "notifications/initialized" }, contract);
    expect(res).toBeUndefined();
  });
  // startMcpStdioServer resolves once the listener is attached (mcp.ts:110-128); cli.ts:454 then calls
  // process.exit(0), so `kiku mcp` exits before reading stdin.
  test.failing("MCP-SERVE: `kiku mcp` answers a request on stdin", () => {
    withTmp((dir) => {
      const r = spawnSync(process.execPath, [CLI, "mcp"], { cwd: dir, input: `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`, encoding: "utf8", timeout: 20000 });
      expect(r.stdout).toContain(`"id":1`);
    });
  }, 30000);
});

describe("cli", () => {
  // CLI-EXIT, exhaustive over the command names that resolve through Object.prototype (cli.ts:437 looks up a
  // plain object): Object.getOwnPropertyNames(Object.prototype), 12 names in Bun. toString returns a string,
  // isPrototypeOf returns false, constructor returns an object, and process.exit receives that.
  test.failing("CLI-EXIT: every command name returns exit code 0, 1 or 2", async () => {
    const out: Record<string, unknown> = {};
    const log = console.log, err = console.error;
    console.log = () => {}; console.error = () => {};
    try { for (const name of Object.getOwnPropertyNames(Object.prototype)) out[name] = await runCli([name]); } finally { console.log = log; console.error = err; }
    for (const [name, code] of Object.entries(out)) expect({ name, ok: code === 0 || code === 1 || code === 2 }).toEqual({ name, ok: true });
  });
  test("CLI-EXIT: unknown command names return 2 (tested)", async () => {
    const err = console.error;
    console.error = () => {};
    try {
      const rng = new A.Rng(0xc11);
      for (let i = 0; i < 50; i++) expect(await runCli([`zz${Array.from({ length: rng.int(1, 6) }, () => rng.pick(["a", "-", "_", "9"])).join("")}`])).toBe(2);
    } finally { console.error = err; }
  });
  // collectSourceFiles (cli.ts:62-77) stats every entry with statSync, which throws on a dangling symlink.
  test.failing("CLI-DANGLING: a dangling symlink in the target does not make `kiku check` exit 2", () => {
    withTmp((dir) => {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "kiku.contract.json"), JSON.stringify({ extends: "minimal" }));
      writeFileSync(join(dir, "src", "ok.tsx"), `export const C = () => <div className="p-4" />;\n`);
      symlinkSync(join(dir, "missing.tsx"), join(dir, "src", "dangling.tsx"));
      const r = spawnSync(process.execPath, [CLI, "check", "src", "--manifest", join(dir, "m.json")], { cwd: dir, encoding: "utf8", timeout: 20000 });
      expect(r.status).toBe(0);
    });
  }, 30000);
});

// ---------------------------------------------------------------------------
// project-scan.ts, report-html.ts, lift.ts, typegen.ts, bundle.ts, plugins
// ---------------------------------------------------------------------------
describe("project-scan", () => {
  // Termination holds only because statSync fails at the OS symlink limit (ELOOP, 32 on macOS); until then each
  // level of a cycle re-lists the same file.
  test.failing("SCAN-FILES-UNIQUE: a symlink cycle lists each real file once", () => {
    withTmp((dir) => {
      mkdirSync(join(dir, "a"));
      writeFileSync(join(dir, "a", "x.tsx"), "export {};\n");
      symlinkSync("..", join(dir, "a", "loop"));
      expect(collectUiSourceFiles([dir]).length).toBe(1);
    });
  });
  test("SCAN-IGNORE: node_modules, dot dirs and dist are skipped at every depth (deductive, :43)", () => {
    withTmp((dir) => {
      for (const d of ["src/node_modules", "src/.cache", "src/dist", "src/ok"]) mkdirSync(join(dir, d), { recursive: true });
      for (const d of ["src/node_modules", "src/.cache", "src/dist", "src/ok"]) writeFileSync(join(dir, d, "x.tsx"), "export {};\n");
      expect(collectUiSourceFiles([dir])).toEqual([join(dir, "src", "ok", "x.tsx")]);
    });
  });
});

const scripts = (html: string) => (html.match(/<script\b/gi) ?? []).length;
describe("report-html", () => {
  // REPORT-XSS (doc: PROVED) for text and attribute contexts, tested: hostile strings in every diagnostic field and
  // the title never add a tag. Deductive for those contexts: every string interpolated into markup goes through esc
  // (:21-22) or badge; the unescaped interpolations are numbers and fixed literals. The doc's claim is too broad:
  // the <style> context takes contract text unescaped (pinned below).
  test("REPORT-XSS: hostile diagnostic strings and titles never create markup", () => {
    const hostile = ["</style><script>x()</script>", `"><img src=x onerror=y>`, "'><svg onload=z>", "</title><b>", "&lt;script&gt;", "]]><!--"];
    const rng = new A.Rng(0x55);
    for (let i = 0; i < 80; i++) {
      const h = () => rng.pick(hostile) + rng.pick(["", "a", "\u{1F600}"]);
      const staticReport: any = { passed: false, durationMs: 1, filesScanned: 1, manifest: { contractHash: h() }, diagnostics: [{ code: h(), severity: "error", file: h(), line: 1, col: 1, message: h(), theme: h(), allowedReplacements: [{ token: h(), ratio: 1 }] }] };
      const html = generateAuditReportHtml({ title: h(), staticReport }).html;
      expect(scripts(html)).toBe(2);
      expect(/<(img|svg|b)\b/i.test(html)).toBe(false);
    }
    const naive = (s: string) => `<p>${s}</p><script></script><script></script>`;
    expect(scripts(naive(hostile[0]!))).not.toBe(2);
  });
  test.failing("REPORT-XSS-STYLE: a contract role name cannot close <style> and inject a script", async () => {
    const c = await parseContractBoundary({ contractInput: { extends: "minimal", roles: { "x</style><script>alert(1)</script>": { base: ["p-4"] } } } as any });
    expect(scripts(generateAuditReportHtml({ contract: c }).html)).toBe(2);
  });
});

describe("lift", () => {
  // LIFT-IDEMP, tested + deductive: only string-literal className values are promoted (:122, :128) and the
  // replacement is a JsxExpression `{kiku(...)}`, so a second pass finds nothing to promote.
  test("LIFT-IDEMP: a second lift promotes nothing and the output re-parses", () => {
    const rng = new A.Rng(0x11f7);
    const base = contract.roles["button"]!.base, extras = ["p-4", "m-1", "gap-2", "bg-surface-accent", "text-ink-on-accent", "px-4", "py-2", "text-sm"];
    let promoted = 0;
    withTmp((dir) => {
      for (let i = 0; i < 40; i++) {
        const classes = rng.shuffle([...base.slice(0, rng.int(2, base.length)), ...Array.from({ length: rng.int(1, 5) }, () => rng.pick(extras))]).join(" ");
        const f = join(dir, `l${i}.tsx`);
        writeFileSync(f, `export const L = () => <button className="${classes}">x</button>;\n`);
        promoted += liftSourceFiles({ files: [f], contract, cwd: dir, write: true }).elementsPromoted;
        expect(A.syntaxOk(A.parseTsx(readFileSync(f, "utf8")))).toBe(true);
        expect(liftSourceFiles({ files: [f], contract, cwd: dir, write: true }).elementsPromoted).toBe(0);
      }
      // A first pass that does not write leaves work for the second pass, and the check sees it.
      const g = join(dir, "g.tsx");
      writeFileSync(g, `export const L = () => <button className="${base.join(" ")} p-4">x</button>;\n`);
      liftSourceFiles({ files: [g], contract, cwd: dir, write: false });
      expect(liftSourceFiles({ files: [g], contract, cwd: dir, write: false }).elementsPromoted).toBeGreaterThan(0);
    });
    expect(promoted).toBeGreaterThan(10);
  });
  const liftOne = async (roles: Record<string, unknown>, src: string): Promise<string> => {
    const c = await parseContractBoundary({ contractInput: { extends: "minimal", roles } as any });
    return withTmp((dir) => { const f = join(dir, "a.tsx"); writeFileSync(f, src); liftSourceFiles({ files: [f], contract: c, cwd: dir, write: true }); return readFileSync(f, "utf8"); });
  };
  // Variant keys are printed bare (:147); the contract accepts "data-state".
  test.failing("LIFT-REPARSE: lifted output parses when a variant key is not an identifier", async () => {
    const out = await liftOne({ btn: { base: ["p-4", "m-1", "rounded-md"], variants: { "data-state": { on: ["z-10"] } } } }, `export const L = () => <button data-role="btn" className="p-4 m-1 rounded-md z-10 gap-2" />;\n`);
    expect(A.syntaxOk(A.parseTsx(out))).toBe(true);
  });
  // The import is inserted at offset 0 (:164), ahead of the directive, which then stops being a directive.
  test.failing("LIFT-DIRECTIVE: \"use client\" stays the first statement", async () => {
    const out = await liftOne({ btn: { base: ["p-4", "m-1", "rounded-md"] } }, `"use client";\nexport const L = () => <button data-role="btn" className="p-4 m-1 rounded-md gap-2 z-10" />;\n`);
    expect(out.startsWith(`"use client";`)).toBe(true);
  });
  // baseHits >= 3 (:145) promotes even when a base class is missing; kiku() then renders the whole base.
  test.failing("LIFT-CLASSSET: lifting preserves the element's rendered utility set", async () => {
    const roles = { btn: { base: ["p-4", "m-1", "rounded-md", "flex"] } };
    const out = await liftOne(roles, `export const L = () => <button data-role="btn" className="p-4 m-1 rounded-md z-10 gap-2" />;\n`);
    const c = await parseContractBoundary({ contractInput: { extends: "minimal", roles } as any });
    const extra = out.match(/kiku\("btn", \{\}, "([^"]*)"\)/)?.[1] ?? "";
    expect([...c.roles["btn"]!.base, ...extra.split(" ")].sort()).toEqual(["p-4", "m-1", "rounded-md", "z-10", "gap-2"].sort());
  });
});

describe("typegen, bundle", () => {
  // TYPEGEN-PARSE, tested + deductive: every contract-derived name is emitted through JSON.stringify (:4, :47-48),
  // a valid TS string literal for any string; the hash goes into a line comment and is hex.
  test("TYPEGEN-PARSE: generated .d.ts has no syntax errors for hostile names", async () => {
    const hostile = ["a\"b", "x\ny", "\u2028", "*/", "`${x}`", "\\", "k-1 2", "</script>"];
    const roles: Record<string, unknown> = {};
    hostile.forEach((h, i) => { roles[`r${i}${h}`] = { base: ["p-4"], variants: { [`v${h}`]: { [`o${h}`]: ["m-1"] } } }; });
    const c = await parseContractBoundary({ contractInput: { extends: "minimal", roles } as any });
    const sf = ts.createSourceFile("k.d.ts", generateContractDts(c), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    expect(A.syntaxOk(sf)).toBe(true);
    const broken = generateContractDts(c).replace(/"r0a\\"b"/, "r0a\"b");
    expect(A.syntaxOk(ts.createSourceFile("k.d.ts", broken, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS))).toBe(false);
  });
  // BUNDLE-SRI, deductive + tested: integrity and bytes are computed from Buffer.from(content, "utf8") (:40-46),
  // and writeFileSync writes the same string as UTF-8 (:123), so the file on disk hashes to the manifest value.
  test("BUNDLE-SRI: every written file matches its integrity and byte count", () => {
    withTmp((dir) => {
      const b = generateStandaloneBundle({ contract, outDir: dir, write: true, treeShake: true, usedUtilities: ["p-4", "\u{1F600}"] });
      const check = (name: string, integrity: string, bytes: number) => {
        const buf = readFileSync(join(dir, name));
        return `sha256-${createHash("sha256").update(buf).digest("base64")}` === integrity && buf.length === bytes;
      };
      for (const f of b.files) expect(check(f.filename, f.integrity, f.bytes)).toBe(true);
      writeFileSync(join(dir, b.files[0]!.filename), "tampered");
      expect(check(b.files[0]!.filename, b.files[0]!.integrity, b.files[0]!.bytes)).toBe(false);
    });
  });
});

describe("build plugins", () => {
  const project = (dir: string) => {
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "kiku.contract.json"), JSON.stringify({ extends: "minimal" }));
    writeFileSync(join(dir, "src", "a.tsx"), `export const A = () => <div className="flex gap-2 p-4"><kiku-dialog className="z-10" /></div>;\n`);
    writeFileSync(join(dir, "src", "b.tsx"), `export const B = () => <span className="grid m-1">x</span>;\n`);
    return ["a.tsx", "b.tsx"].map((f) => join(dir, "src", f));
  };
  const esbuildCss = async (dir: string, opts: object) => {
    let load: any;
    kikuEsbuildPlugin({ rootDir: dir, ...opts }).setup({ onResolve() {}, onLoad(o: any, cb: any) { if (o.namespace === "kiku-css") load = cb; } } as any);
    return (await load({ path: "virtual:kiku.css", namespace: "kiku-css" })).contents as string;
  };
  const viteCss = async (dir: string, files: string[], opts: object) => {
    const v = kikuVitePlugin(opts);
    v.configResolved({ command: "build", root: dir });
    for (const f of files) await v.transform(readFileSync(f, "utf8"), f);
    return (await v.load("\0virtual:kiku.css"))!;
  };
  // Layout rules follow usedUtilities order, which is transform order in Vite and readdir order elsewhere; equal-
  // specificity utilities (flex vs grid) then cascade differently.
  test.failing("PLUGIN-SAME-CSS: Vite emits the same CSS whatever order modules are transformed in", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kiku-inv-plug-"));
    try {
      const files = project(dir), o = { backend: "kiku-native" as const, treeShake: true };
      expect(await viteCss(dir, files, o)).toBe(await viteCss(dir, [...files].reverse(), o));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  // vite-plugin.ts:60 defaults to "tailwind-v4"; esbuild (:70), postcss (:31) and next (:40) default to "kiku-native".
  test.failing("PLUGIN-DEFAULTS: Vite and esbuild emit the same CSS for the same project with default options", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kiku-inv-plug-"));
    try {
      const files = project(dir);
      expect((await viteCss(dir, files, {})).length).toBe((await esbuildCss(dir, {})).length);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("build plugins: agreement", () => {
  // PLUGIN-AGREE, tested on one project: with the backend fixed, esbuild (virtual module), PostCSS and the Next
  // helper emit the same CSS, because all three use collectUiSourceFiles order + transformSource + emitContractCss.
  test("PLUGIN-AGREE: esbuild, PostCSS and Next emit the same CSS for the same project and backend", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kiku-inv-plug-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "kiku.contract.json"), JSON.stringify({ extends: "minimal" }));
      writeFileSync(join(dir, "src", "a.tsx"), `export const A = () => <div className="flex gap-2 p-4"><kiku-dialog className="z-10" /></div>;\n`);
      writeFileSync(join(dir, "src", "b.vue"), `<template><div class="grid col-span-2"></div></template>\n`);
      const o = { rootDir: dir, backend: "kiku-native" as const, treeShake: true };
      let load: any;
      kikuEsbuildPlugin(o).setup({ onResolve() {}, onLoad(x: any, cb: any) { if (x.namespace === "kiku-css") load = cb; } } as any);
      const esb = ((await load({ path: "virtual:kiku.css", namespace: "kiku-css" })).contents as string).trim();
      const post = (await processCssWithKiku("", o)).css.trim();
      const next = await prepareKikuNextAssets({ ...o, outCssPath: join(dir, "o", "k.css"), outDtsPath: join(dir, "o", "k.d.ts") });
      expect(esb.length).toBeGreaterThan(500);
      expect(post).toBe(esb);
      expect(readFileSync(next.cssPath, "utf8").trim()).toBe(esb);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

// ---------------------------------------------------------------------------
// Prototype keys on plain-object lookup maps (the class of the doc's INV-PROTOTYPE-POLLUTION, fixed only in ui.ts).
// Each is exhaustive over Object.getOwnPropertyNames(Object.prototype) (12 names in Bun) at one site.
// ---------------------------------------------------------------------------
const PROTO = Object.getOwnPropertyNames(Object.prototype);
const throwers = (fn: (name: string) => unknown) => PROTO.filter((n) => { try { fn(n); return false; } catch { return true; } });
describe("prototype keys", () => {
  test("PROTO domain is the 12 Object.prototype names", () => expect(PROTO.length).toBe(12));
  // static-check.ts:496 `dataRole in contract.interactions`, then :520 reads spec.slots of a function.
  test.failing("STATIC-PROTO-ROLE: runStaticCheck does not throw on data-role=<prototype name>", () => {
    expect(throwers((n) => staticOf(`const a = <div data-role="${n}" />;`))).toEqual([]);
  });
  // static-check.ts:315 `contract.roles[role]` is Object.prototype.toString etc.; :320 spreads recipe.base.
  test.failing("STATIC-PROTO-KIKU: runStaticCheck does not throw on kiku(<prototype name>)", () => {
    expect(throwers((n) => staticOf(`const a = <div className={kiku("${n}")} />;`))).toEqual([]);
  });
  // static-check.ts:369 `lowerTag in KIKU_EL_ROLES` is true for <constructor />, :505 makes the role a function.
  test.failing("STATIC-PROTO-TAG: runStaticCheck does not throw on a lowercase prototype-named tag", () => {
    expect(throwers((n) => staticOf(`const a = <${n.toLowerCase()} />;`))).toEqual([]);
  });
  // lsp.ts:272 `contract.roles[rk]`: hovering the word `constructor` in any class throws.
  test.failing("LSP-PROTO-HOVER: hover on a prototype name resolves", async () => {
    const session = new KikuLspSession({ contract, cwd: tmpdir() });
    const text = PROTO.join(" ");
    await handleLspMessage(session, { jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri: "file:///v/h.tsx", text } } });
    const bad: string[] = [];
    let off = 0;
    for (const n of PROTO) {
      try { await handleLspMessage(session, { jsonrpc: "2.0", id: 1, method: "textDocument/hover", params: { textDocument: { uri: "file:///v/h.tsx" }, position: { line: 0, character: off } } }); } catch { bad.push(n); }
      off += n.length + 1;
    }
    expect(bad).toEqual([]);
  });
  // analyze.ts:132 `cls.slice(2) in contract.roles`, then recordRole iterates r.base of a function.
  test.failing("ANALYZE-PROTO: analyzeProject does not throw on className k-<prototype name>", () => {
    withTmp((dir) => {
      const f = join(dir, "a.tsx");
      expect(throwers((n) => { writeFileSync(f, `export const A = () => <div className="k-${n}" />;\n`); analyzeProject({ contract, files: [f], cwd: dir }); })).toEqual([]);
    });
  });
  // lift.ts:127 `options.contract.roles[role]` for data-role, then :135 iterates recipe.base.
  test.failing("LIFT-PROTO: liftSourceFiles does not throw on data-role=<prototype name>", () => {
    withTmp((dir) => {
      const f = join(dir, "a.tsx");
      expect(throwers((n) => { writeFileSync(f, `export const A = () => <button data-role="${n}" className="a b c d e" />;\n`); liftSourceFiles({ files: [f], contract, cwd: dir }); })).toEqual([]);
    });
  });
});

describe("playground", () => {
  // playground.ts interpolates emitContractCss output into <style> unescaped, like report-html.ts:133.
  test.failing("PLAYGROUND-XSS-STYLE: a contract role name cannot close <style> and inject a script", async () => {
    const base = scripts(generatePlaygroundHtml(contract).html);
    const c = await parseContractBoundary({ contractInput: { extends: "minimal", roles: { "x</style><script>alert(1)</script>": { base: ["p-4"] } } } as any });
    expect(scripts(generatePlaygroundHtml(c).html)).toBe(base);
  });
});
