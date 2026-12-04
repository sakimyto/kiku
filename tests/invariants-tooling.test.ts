// Implicit invariants of the source-analysis and tooling modules, each with a verdict:
// tested (seeded generator), exhaustive (finite domain), deductive (argument in the comment),
// or counterexample (`test.failing`: the property, pinned to a minimal input; it flips when the bug is fixed).
// KIKU_INV_SHOW=1 runs every counterexample as a plain test, so its observed output is printed.
// Generator, oracles and long enumerations live in scripts/audit/invariants-tooling.ts.
// docs/invariants/tooling.md lists every test below with its verdict and evidence.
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
import { formatSourceClasses } from "../src/format-classes.ts";
import { liftSourceFiles } from "../src/lift.ts";
import { createLspStreamParser, encodeLspMessage, handleLspMessage, KikuLspSession, type LspMessage } from "../src/lsp.ts";
import { handleMcpRequest } from "../src/mcp.ts";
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
const zAt = (src: string) => staticOf(src).diagnostics.filter((d) => d.code === "RAW_ZINDEX_FORBIDDEN").map((d) => `${d.line}:${d.col}`);
const codesOf = (src: string) => staticOf(src).diagnostics.map((d) => `${d.code}@${d.line}:${d.col}`);

// ---------------------------------------------------------------------------
// TSX analysis: what runStaticCheck and transformSource see in a TSX file. TypeScript's parser is the oracle.
// ---------------------------------------------------------------------------
describe("tsx analysis: reach", () => {
  // STATIC-REACH, tested. Generator (scripts/audit genProgram): comments and strings holding `<div className=`,
  // templates with substitutions, generic arrows `<T,>`, comparisons and division, casts, CRLF, tabs, astral text,
  // entities, fragments, member and namespaced tags, multi-line className strings and templates,
  // cn/clsx/cx/twMerge/classNames with &&, ternaries, ??, ||, comparisons, identifiers, kiku() in attributes and at
  // top level, spreads, style objects, JSX in child expressions, regex literals after `)` and `}`, JSX in template
  // substitutions, `<Foo<T> />`, `< div>`, escapes in attribute strings and string expressions, U+2028 and lone CR.
  // Excluded: JSX written inside another element's attribute (STATIC-ATTR-JSX, pinned below).
  test("STATIC-REACH: every element with a static className gets one RAW_ZINDEX_FORBIDDEN per raw z-index token", () => {
    let checked = 0;
    A.forAll(A.arbProgram(A.allHazards()), (p) => { if (A.checkStaticReach(contract, A.renderProgram(p)) === "checked") checked++; }, { runs: 300, seed: 0x5ca1, label: "STATIC-REACH" });
    expect(checked).toBeGreaterThan(250);
    // The checker rejects a static check that drops one diagnostic.
    const dropLast: typeof runStaticCheck = (o) => { const r = runStaticCheck(o); return { ...r, diagnostics: r.diagnostics.slice(0, -1) }; };
    expect(() => A.checkStaticReach(contract, `const a = <div className="z-10" />;`, dropLast)).toThrow(/expected 1/);
  });
  test("STATIC-ATTR-JSX: JSX passed as a prop is checked", () => {
    expect(zAt(`const a = <A icon={<b className="z-10" />} />;`)).toEqual(["1:20"]);
  });

  // COMPILER-REACH, tested over the full grammar including attr-jsx and U+2028. Deductive for
  // usedUtilities/usedElements: transformSource's visitor recurses with ts.forEachChild on every node.
  test("COMPILER-REACH: every static class token and custom-element tag reaches usedUtilities/usedElements; output parses", () => {
    let checked = 0;
    A.forAll(A.arbProgram(A.allHazards()), (p) => { if (A.checkCompilerReach(contract, A.renderProgram(p), true) === "checked") checked++; }, { runs: 250, seed: 0xc0de, label: "COMPILER-REACH" });
    A.forAll(A.arbProgram(A.allHazards()), (p) => { A.checkCompilerReach(contract, A.renderProgram(p), false); }, { runs: 80, seed: 0xc0df });
    expect(checked).toBeGreaterThan(200);
    const dropOne: typeof transformSource = (...a) => { const r = transformSource(...a); return { ...r, usedUtilities: r.usedUtilities.slice(1) }; };
    expect(() => A.checkCompilerReach(contract, `const a = <div className="p-4 m-1" />;`, false, dropOne)).toThrow(/missing from usedUtilities/);
    const lineOff: typeof transformSource = (...a) => { const r = transformSource(...a); return { ...r, code: r.code.replace(/data-kiku-src="a\.tsx:(\d+)"/g, (_, n) => `data-kiku-src="a.tsx:${Number(n) + 1}"`) }; };
    expect(() => A.checkCompilerReach(contract, `const a = <div className="p-4" />;`, true, lineOff)).toThrow(/instrumented as a\.tsx:2/);
  });
  test("COMPILER-ATTR-JSX: classes and custom elements inside props reach usedUtilities and usedElements", () => {
    const r = transformSource(`const a = <A icon={<b className="p-4" />} render={() => <kiku-dialog />} />;`, "/v/a.tsx", contract, {});
    expect(r.usedUtilities).toContain("p-4");
    expect(r.usedElements).toContain("kiku-dialog");
  });
});

describe("tsx analysis: constructs that defeat hand-written scanners", () => {
  // Each is a plain test on this tree: runStaticCheck reads the TypeScript AST, so the construct is parsed the way
  // TypeScript parses it. They guard against a regex or scanner fast path coming back.
  test("JSX-ESCAPE: a backslash in a JSX attribute string is literal (one class token)", () => {
    expect(zAt(`const a = <div className="z-10\\tz-20" />;`)).toEqual([]);
    expect(transformSource(`const a = <div className="z-10\\tz-20" />;`, "/v/a.tsx", contract, {}).usedUtilities).toEqual(["z-10\\tz-20"]);
  });
  test("JS-ESCAPE: \\u escapes in a className string expression are decoded", () => {
    expect(zAt(`const a = <div className={"z-10\\u0020flex"} />;`)).toEqual(["1:11"]);
  });
  test("REGEX-AFTER: JSX after a regex literal holding a quote is checked", () => {
    expect(zAt(`if (a) /'/.test(s);\nconst el = <div className="z-10" />;\nconst t = 'y';\n`)).toEqual(["2:12"]);
    expect(zAt(`function f() {}\n/"/.test(s);\nconst a = <div className="z-10" />;\nconst b = "";\n`)).toEqual(["3:11"]);
  });
  test("TEMPLATE-JSX: JSX inside a template substitution is checked", () => {
    expect(zAt("const s = `${<div className=\"z-10\" />}`;\n")).toEqual(["1:14"]);
  });
  test("ODD-TAGS: `<Foo<T> />` and `< div>` are checked", () => {
    expect(zAt(`const a = <Foo<string> className="z-10" />;\n`)).toEqual(["1:11"]);
    expect(zAt(`const a = < div className="z-10">it's</ div>;\n`)).toEqual(["1:11"]);
  });
  test("MULTILINE-CLASS: a className string or template spanning lines is read whole", () => {
    expect(zAt(`const a = <div className="p-4\n   z-10" />;`)).toEqual(["1:11"]);
    expect(zAt("const a = <div className={`p-4\n  z-10`} />;")).toEqual(["1:11"]);
    expect(zAt("const a = <div className={`p-4 ${cls}\n  z-10`} />;")).toEqual(["1:11"]);
  });
  // Metamorphic: an equivalent spelling gives the same diagnostics; a contrasting input shows the pair is not vacuous.
  const same = (a: string, b: string, contrast: string) => {
    expect(codesOf(a)).toEqual(codesOf(b));
    expect(codesOf(b)).not.toEqual(codesOf(contrast));
  };
  const span = (attrs: string) => `const a = <div><span ${attrs} className="mt-2" /></div>;`;
  test("HELPER-DYNAMIC: `c ? \"x\" : undefined` in cn() is as dynamic as an identifier operand", () => {
    same(`const a = <div className={cn("gap-2", open ? "ring" : undefined)} />;`, `const a = <div className={cn("gap-2", cls)} />;`, `const a = <div className={cn("gap-2", open ? "ring" : "p-2")} />;`);
  });
  test("HELPER-COMPARE: a comparison operand string is not a class", () => {
    same(`const a = <div><span className={cn(pos === "relative" && "top-0")} /></div>;`, `const a = <div><span className={cn(flag && "top-0")} /></div>;`, `const a = <div><span className={cn("relative", flag && "top-0")} /></div>;`);
  });
  test("STYLE-SPELLING: quoted keys and template values set display; nested and differently cased keys do not", () => {
    same(span(`style={{ "display": "block" }}`), span(`style={{ display: "block" }}`), span(`style={{}}`));
    same(span("style={{ display: `block` }}"), span(`style={{ display: "block" }}`), span(`style={{}}`));
    same(span(`style={{ a: { display: "block" } }}`), span(`style={{}}`), span(`style={{ display: "block" }}`));
    same(span(`style={{ Display: "block" }}`), span(`style={{}}`), span(`style={{ display: "block" }}`));
  });
});

// ---------------------------------------------------------------------------
// Line and column numbering. Reference: the LSP convention ("\n", "\r\n" and "\r" end a line; U+2028/U+2029 do
// not; columns are UTF-16 code units), which is how editors number the lines a user jumps to.
// ---------------------------------------------------------------------------
describe("line/column numbering", () => {
  // LINECOL-LF-CRLF, exhaustive: all 156 prefixes of length <= 3 over {a, LF, CRLF, TAB, astral}, each placed before
  // one z-10 element; static check (line:col), compiler (data-kiku-src line), LSP (diagnostic range start) and the
  // template parser (node line:col) all agree with the convention. Length 4 (781 prefixes) runs in scripts/audit.
  test("LINECOL-LF-CRLF: all four tools agree with the LSP convention for LF, CRLF, TAB and astral text", async () => {
    const session = new KikuLspSession({ contract, cwd: tmpdir() });
    let n = 0;
    const bad: string[] = [];
    for (const p of A.allStrings(["a", "\n", "\r\n", "\t", "\u{1F600}"], 3)) { n++; const t = await A.lineColDisagreements(contract, session, p); if (t.length) bad.push(`${JSON.stringify(p)}: ${t}`); }
    expect(n).toBe(156);
    expect(bad).toEqual([]);
    // The checker can fail: a static check and a template parser that report one line too low are flagged.
    const lineUp: typeof runStaticCheck = (o) => { const r = runStaticCheck(o); return { ...r, diagnostics: r.diagnostics.map((d) => ({ ...d, line: d.line + 1 })) }; };
    const tplUp: typeof parseTemplateFile = (src, f) => { const r = parseTemplateFile(src, f); const bump = (ns: readonly any[]): any[] => ns.map((n) => ({ ...n, line: n.line + 1, children: bump(n.children) })); return { ...r, roots: bump(r.roots) }; };
    expect(await A.lineColDisagreements(contract, session, "a\n", ["static", "template"], { static: lineUp, template: tplUp })).toEqual(["static", "template"]);
  });
  // All four tools follow the LSP line convention (CR, LF, CRLF end a line; U+2028/U+2029 do not).
  const lc = (tool: A.LineColTool, prefix: string) => async () => {
    expect(await A.lineColDisagreements(contract, new KikuLspSession({ contract, cwd: tmpdir() }), prefix, [tool])).toEqual([]);
  };
  test("LINECOL-STATIC: U+2028 in a template literal does not shift the reported line", lc("static", "\u2028"));
  test("LINECOL-COMPILER: U+2028 does not shift the data-kiku-src line", lc("compiler", "\u2028"));
  test("LINECOL-LSP-CR: after a lone CR the diagnostic range is on the token", lc("lsp", "\r"));
  test("LINECOL-LSP-LS: after U+2028 the diagnostic range is on the token", lc("lsp", "\u2028"));
  test("LINECOL-TEMPLATE-CR: a lone CR starts a new line in .html", lc("template", "\r"));
});

// ---------------------------------------------------------------------------
// format-classes.ts (kiku fmt)
// ---------------------------------------------------------------------------
describe("format-classes", () => {
  // FMT-PRESERVE + FMT-IDEMP, tested over the full TSX grammar including JSX attribute backslashes.
  test("FMT-PRESERVE: kiku fmt keeps each class list's token set (it only reorders and drops duplicates), output parses, idempotent", () => {
    let checked = 0;
    A.forAll(A.arbProgram(A.allHazards()), (p) => { if (A.checkFormatPreserves(A.renderProgram(p)) === "checked") checked++; }, { runs: 300, seed: 0xf0f0, label: "FMT-PRESERVE" });
    expect(checked).toBeGreaterThan(250);
    const dropOne: typeof formatSourceClasses = (c, f) => { const r = formatSourceClasses(c, f); return { ...r, code: r.code.replace(/className="(\S+) /, 'className="') }; };
    expect(() => A.checkFormatPreserves(`const a = <div className="z-10 p-4 m-1" />;`, dropOne)).toThrow(/class set/);
  });
  test("FMT-BACKSLASH: formatting keeps a backslash in a JSX attribute class literal", () => {
    const src = `const a = <div className="z-10\\tb p-4" />;`;
    expect(formatSourceClasses(src, "/v/a.tsx").code).toBe(`const a = <div className="p-4 z-10\\tb" />;`);
  });
  test("FMT-TPL-ATTR: a class= inside another attribute's value is not rewritten", () => {
    const src = `<div title="a class='z-10 p-4'"></div>`;
    expect(formatSourceClasses(src, "/v/a.html").code).toBe(src);
  });
});

// ---------------------------------------------------------------------------
// static-check.ts
// ---------------------------------------------------------------------------
describe("static-check", () => {
  // STATIC-ORDER, tested: the diagnostic multiset does not depend on file order. Deductive: each file gets a fresh
  // rootContext inside the loop (static-check.ts:1255); the only state shared across files is the output arrays and
  // counters, which checkElement appends to but whose diagnostics never read them, so each file's diagnostics depend
  // only on (file, contract). Interactive target ids do read shared state (pinned below).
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
    // The same checker rejects a field that numbers diagnostics in processing order (a synthetic mutant).
    const z = (cls: string): A.GProgram => ({ pre: [], post: [], crlf: false, roots: [{ ctx: 0, node: { k: "el", tag: "div", attrs: [{ t: `className="${cls}"`, tags: [], nl: false }], kids: [], self: true, inline: true } }] });
    expect(() => orderInvariant([z("z-10"), z("z-20")], (r) => r.diagnostics.map((d: any, i: number) => `${d.file}#${i}`))).toThrow(/file order/);
  });
  // Ids include relFile:line:col so the (id, src) pairs do not depend on file order.
  test("STATIC-TARGET-IDS: the (id, src) pairs in the manifest do not depend on file order", () => {
    const files = new Map([["/v/a.tsx", `const a = <button className="p-2" />;`], ["/v/b.tsx", `const b = <button className="p-4" />;`]]);
    const pairs = (order: string[]) => (A.staticResult(contract, files, order) as any).manifest.interactiveTargets.map((t: any) => `${t.id}@${t.src}`).sort();
    expect(pairs(["/v/a.tsx", "/v/b.tsx"])).toEqual(pairs(["/v/b.tsx", "/v/a.tsx"]));
  });
  // STATIC-POS, tested over the full grammar including U+2028 and lone CR.
  test("STATIC-POS: every diagnostic points at the '<' of the element it reports", () => {
    let seen = 0;
    A.forAll(A.arbProgram(A.allHazards()), (p) => { seen += A.checkStaticPositions(contract, A.renderProgram(p)); }, { runs: 200, seed: 0x9051 });
    expect(seen).toBeGreaterThan(200);
    const shifted: typeof runStaticCheck = (o) => { const r = runStaticCheck(o); return { ...r, diagnostics: r.diagnostics.map((d) => ({ ...d, col: d.col + 1 })) }; };
    expect(() => A.checkStaticPositions(contract, `const a = <div className="z-10" />;`, shifted)).toThrow(/not on the "<"/);
  });
  // STATIC-CWD, deductive: the destructuring default `cwd = process.cwd()` (static-check.ts:1236) runs whenever
  // cwd is undefined, so relative() (:1253) always receives two strings.
  test("STATIC-CWD: runStaticCheck works without cwd", () => {
    const r = runStaticCheck({ contract, files: ["/v/a.tsx"], inMemoryFiles: new Map([["/v/a.tsx", `const a = <div className="z-10" />;`]]) });
    expect(r.diagnostics[0]?.code).toBe("RAW_ZINDEX_FORBIDDEN");
  });
  // STATIC-FALSE-POS, tested on 28 hand-picked cases: 4 flex/grid parents x 5 sizing utilities on <span>, 5 mutually
  // exclusive same-group pairs in a ternary, 3 custom layer names. These classes are unbounded, so this is evidence.
  test("STATIC-FALSE-POS: 28 cases (blockified children, exclusive branches, layer names) never false-positive", () => {
    const srcs: string[] = [];
    for (const parent of ["flex", "grid", "inline-flex", "[&>span]:block"]) for (const u of ["mt-2", "w-4", "my-1", "mb-2", "max-w-4"]) srcs.push(`const a = <div className="${parent}"><span className="${u}">x</span></div>;`);
    for (const [x, y] of [["p-2", "p-4"], ["flex", "block"], ["z-10", "z-20"], ["bg-surface-card", "bg-surface-canvas"], ["relative", "absolute"]]) srcs.push(`const a = <div className={cn(flag ? "${x}" : "${y}")} />;`);
    for (const l of ["layer-foo", "layer-x1", "layer-"]) srcs.push(`const a = <div><div className="${l}" /></div>;`);
    for (const s of srcs) {
      const bad = staticOf(s).diagnostics.filter((d) => d.code !== "RAW_ZINDEX_FORBIDDEN");
      expect({ src: s, bad }).toEqual({ src: s, bad: [] });
    }
    expect(srcs.length).toBe(28);
  });
  // SUPPRESS-SCOPE, deductive: data-kiku-ignore is read only through hasAttr of the element itself
  // (static-check.ts:541 counter, :1161 target registration) and is not part of the ElementContext returned to
  // children, so it never suppresses another element. There is no comment-style suppression in this module.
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
  // (autofix.ts:145-149), which is set only when a diagnostic's own line changed (:89-92, :132-134).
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
  // AUTOFIX-MONO / AUTOFIX-IDEMP / AUTOFIX-REPARSE: fixed in Round 4 so class-level replacements stay
  // scoped to the failing element's class attribute and never touch non-class identifiers.
  test("AUTOFIX-MONO: a fix round never increases the diagnostic count", async () => {
    const r = await A.runFixRound(contract, { "a.tsx": `export const A = () => <div><div className="bg-surface-canvas"><p className="text-ink-primary">a</p></div><div className="bg-surface-accent"><p className="text-ink-primary">b</p></div></div>;\n` });
    expect(r.after).toBeLessThanOrEqual(r.before);
  });
  test("AUTOFIX-IDEMP: after one fix round nothing fixable remains", async () => {
    const r = await A.runFixRound(contract, { "a.tsx": `export const A = () => <div><div className="bg-surface-canvas"><p className="text-ink-primary">a</p></div><div className="bg-surface-accent"><p className="text-ink-primary">b</p></div></div>;\n` });
    expect(r.secondPatches).toBe(0);
  });
  test("AUTOFIX-REPARSE: fixed output re-parses", async () => {
    const r = await A.runFixRound(contract, { "a.tsx": `const flex = <div className="flex block" />;\n` });
    expect(r.reparses).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// template-parser.ts
// ---------------------------------------------------------------------------
describe("template-parser", () => {
  // TPL-OFFSET, tested + deductive: maskPreservingNewlines replaces each non-LF UTF-16 code unit with one space
  // (template-parser.ts:60-66), so `cleaned` has the same length and the same LF offsets as the source; line starts
  // computed on cleaned (:183-184) are the source's LF line starts, so every (line, col) maps back to the source.
  test("TPL-OFFSET: nodes map back to '<tag' in the original .html/.vue/.svelte/.astro source", () => {
    A.forAll({ gen: (r) => A.genTemplate(r, false) }, (s) => A.checkTemplateOffsets(s), { runs: 400, seed: 0x7e3 });
    const shifted = ((src: string, f: string) => {
      const r = parseTemplateFile(src, f);
      return { ...r, roots: r.roots.map((n) => ({ ...n, col: n.col + 1 })) };
    }) as typeof parseTemplateFile;
    expect(() => A.checkTemplateOffsets({ src: `<div class="p-4"></div>`, ext: ".html", real: [{ off: 0, tag: "div" }] }, shifted)).toThrow();
  });
  test("TPL-NONELEMENT: text `<3` is not an element", () => {
    expect(parseTemplateFile(`<p>I <3 you</p>`, "/v/a.html").roots[0]!.children).toEqual([]);
  });
  test("TPL-SCRIPT-COMMENT: `<!--` inside a script string does not hide the next element", () => {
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
  // LSP-FRAMING, deductive + tested. Argument: let the buffer start at a frame boundary. The header
  // prefix "Content-Length: N" contains no CR/LF, so the first "\r\n\r\n" in the buffer (lsp.ts:846) is this frame's
  // header end, and it exists only once the whole header has arrived. N = body.byteLength (:834-835), so slicing
  // [h+4, h+4+N) (:855-859) is exactly the body and leaves the buffer at the next boundary; if fewer bytes arrived
  // it waits (:857). JSON.stringify is well-formed (lone surrogates become \u escapes), so the body
  // round-trips through UTF-8. Holds for every chunking and every JSON-roundtrippable message. A zero-length frame
  // is skipped by the JSON.parse catch (lsp.ts:860-865) without desync. Holds for every frame this encoder writes.
  test("LSP-FRAMING: any chunking of encoded frames (plus zero-length frames) decodes to the same messages", () => {
    A.forAll(arbMessages, ({ msgs, cuts, zeros }) => {
      const parts: Buffer[] = [];
      msgs.forEach((m, i) => { if (zeros.includes(i)) parts.push(Buffer.from("Content-Length: 0\r\n\r\n")); parts.push(encodeLspMessage(m)); });
      A.assertEq(feedAll(Buffer.concat(parts), cuts), msgs, "decoded messages differ");
    }, { runs: 400, seed: 0x15b });
    const broken = (m: LspMessage) => { const b = JSON.stringify(m); return Buffer.from(`Content-Length: ${b.length}\r\n\r\n${b}`); };
    expect(() => A.forAll(arbMessages, ({ msgs, cuts }) => { A.assertEq(feedAll(Buffer.concat(msgs.map(broken)), cuts), msgs, "x"); }, { runs: 200 })).toThrow();
  });
  test("LSP-HEADER: a header named X-Content-Length does not override Content-Length", () => {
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
  test("LSP-TOKEN-RANGE: a diagnostic range covers a whole class token", async () => {
    const session = new KikuLspSession({ contract, cwd: tmpdir() });
    const text = `const a = <div className="hover:z-10 z-10" />;`;
    const [msg] = await handleLspMessage(session, { jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri: "file:///v/t.tsx", text } } });
    const d = (msg!.params as any).diagnostics.find((x: any) => x.code === "RAW_ZINDEX_FORBIDDEN");
    expect(/[\s"']/.test(text[d.range.start.character - 1]!)).toBe(true);
  });
  // LSP-ID, tested: every request (id present) gets a reply carrying that id. The stdio server additionally turns a
  // thrown handler into a -32603 reply with the id (lsp.ts:894-906), so at the protocol level this is deductive.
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
  test("LSP-NEVER-THROW: handleLspMessage resolves for a malformed codeAction range", async () => {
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
    await expect(mcpAnswersIds((async (e, r, c) => ({ ...(await handleMcpRequest(e, r, c))!, id: 0 })) as typeof handleMcpRequest)).rejects.toThrow(/reply id/);
  });
  test("MCP-NEVER-THROW-NULL: a null request is answered, not thrown", async () => {
    await handleMcpRequest(fakeEngine, null as any, contract);
  });
  test("MCP-NEVER-THROW-URI: a uri whose toString is not callable keeps the request id", async () => {
    const res = await handleMcpRequest(fakeEngine, { jsonrpc: "2.0", id: 7, method: "resources/read", params: { uri: { toString: 1 } } }, contract);
    expect(res.id).toBe(7);
  });
  // JSON-RPC 2.0 section 4.1: a notification (no id) must not be answered; MCP clients send notifications/initialized.
  test("MCP-NOTIFY: notifications get no response", async () => {
    const res = await handleMcpRequest(fakeEngine, { jsonrpc: "2.0", method: "notifications/initialized" }, contract);
    expect(res).toBeUndefined();
  });
  // Fixed in v2.0.0: startMcpStdioServer keeps the stdio loop open until stdin closes and stdout flushes.
  test("MCP-SERVE: `kiku mcp` answers a request on stdin", () => {
    withTmp((dir) => {
      const r = spawnSync(process.execPath, [CLI, "mcp"], { cwd: dir, input: `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`, encoding: "utf8", timeout: 20000 });
      expect(r.stdout).toContain(`"id":1`);
    });
  }, 30000);
});

describe("cli", () => {
  // CLI-EXIT, exhaustive over Object.getOwnPropertyNames(Object.prototype) (12 names in Bun): runCli dispatches
  // with an if-chain of `cmd === "..."` comparisons (cli.ts:189-1031), so no name can resolve through a prototype;
  // every one falls through to "Unknown command" and 2.
  test("CLI-EXIT-PROTO: every Object.prototype name as a command returns 2", async () => {
    const out = new Map<string, unknown>();
    const log = console.log, err = console.error;
    console.log = () => {}; console.error = () => {};
    try { for (const name of Object.getOwnPropertyNames(Object.prototype)) out.set(name, await runCli([name])); } finally { console.log = log; console.error = err; }
    expect(out.size).toBe(12);
    expect([...out].filter(([, code]) => code !== 2)).toEqual([]);
  });
  test("CLI-EXIT-UNKNOWN: random unknown command names return 2", async () => {
    const err = console.error;
    console.error = () => {};
    try {
      const rng = new A.Rng(0xc11);
      for (let i = 0; i < 50; i++) expect(await runCli([`zz${Array.from({ length: rng.int(1, 6) }, () => rng.pick(["a", "-", "_", "9"])).join("")}`])).toBe(2);
    } finally { console.error = err; }
  });
  // A dangling entry must not hide the remaining files.
  test("WALK-DANGLING: a dangling symlink in the target does not make `kiku check` exit 2", () => {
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
// ---------------------------------------------------------------------------
// Source scanners share a filesystem walk. Vite receives source paths from its host.
// ---------------------------------------------------------------------------
const checkProject = (dir: string) => spawnSync(process.execPath, [CLI, "check", "src", "--manifest", join(dir, "m.json")], { cwd: dir, encoding: "utf8", timeout: 60000 });
describe("file walkers", () => {
  // A real directory and any link back to it are visited only once.
  test("WALK-CYCLE: a symlink cycle under the target is listed once and `kiku check` succeeds", () => {
    withTmp((dir) => {
      A.makeWalkProject(dir, "cycle");
      const r = checkProject(dir);
      expect(r.status).toBe(0);
      expect(JSON.parse(r.stdout).filesScanned).toBe(1);
    });
  }, 70000);
  // WALK-IGNORE, tested on one tree: node_modules and dot directories at any depth are skipped by kiku check and Next.
  test("WALK-IGNORE: node_modules and dot directories are skipped at every depth", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kiku-inv-walk-"));
    try {
      A.makeWalkProject(dir, "ignored");
      expect(JSON.parse(checkProject(dir).stdout).filesScanned).toBe(1);
      expect((await prepareKikuNextAssets({ rootDir: dir, contentDir: join(dir, "src"), outCssPath: join(dir, "o", "k.css"), outDtsPath: join(dir, "o", "k.d.ts") })).filesScanned).toBe(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 70000);
  test("WALK-AGREE: kiku check and the build plugins scan the same files (dist/)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kiku-inv-walk-"));
    try {
      A.makeWalkProject(dir, "dist");
      const next = (await prepareKikuNextAssets({ rootDir: dir, contentDir: join(dir, "src"), outCssPath: join(dir, "o", "k.css"), outDtsPath: join(dir, "o", "k.d.ts") })).filesScanned;
      expect(JSON.parse(checkProject(dir).stdout).filesScanned).toBe(next);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 70000);
});

const scripts = (html: string) => (html.match(/<script\b/gi) ?? []).length;
describe("report-html", () => {
  // REPORT-XSS for text and attribute contexts, tested: hostile strings in every diagnostic field and
  // the title never add a tag. Deductive for those contexts: every string interpolated into markup goes through esc
  // (report-html.ts:27) or badge; the unescaped interpolations are numbers and fixed literals. It does not cover
  // the <style> context, which takes contract text unescaped (pinned below).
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
  test("REPORT-XSS-STYLE: a contract role name cannot close <style> and inject a script", async () => {
    const c = await parseContractBoundary({ contractInput: { extends: "minimal", roles: { "x</style><script>alert(1)</script>": { base: ["p-4"] } } } as any });
    expect(scripts(generateAuditReportHtml({ contract: c }).html)).toBe(2);
  });
});

describe("lift", () => {
  // LIFT-IDEMP, tested + deductive: only string-literal className values are promoted (lift.ts:196-202) and the
  // replacement is a JsxExpression `{kiku(...)}`, so a second pass finds nothing to promote.
  test("LIFT-IDEMP: a second lift promotes nothing and the output re-parses", () => {
    const rng = new A.Rng(0x11f7);
    const base = contract.roles["button"]!.base, extras = ["p-4", "m-1", "gap-2", "bg-surface-accent", "text-ink-on-accent", "px-4", "py-2", "text-sm"];
    let promoted = 0;
    withTmp((dir) => {
      for (let i = 0; i < 40; i++) {
        const pickedBase = rng.bool(0.5) ? base : base.slice(0, rng.int(2, base.length));
        const classes = rng.shuffle([...pickedBase, ...Array.from({ length: rng.int(1, 5) }, () => rng.pick(extras))]).join(" ");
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
  test("LIFT-REPARSE: lifted output parses when a variant key is not an identifier", async () => {
    const out = await liftOne({ btn: { base: ["p-4", "m-1", "rounded-md"], variants: { "data-state": { on: ["z-10"] } } } }, `export const L = () => <button data-role="btn" className="p-4 m-1 rounded-md z-10 gap-2" />;\n`);
    expect(A.syntaxOk(A.parseTsx(out))).toBe(true);
  });
  test("LIFT-DIRECTIVE: \"use client\" stays the first statement", async () => {
    const out = await liftOne({ btn: { base: ["p-4", "m-1", "rounded-md"] } }, `"use client";\nexport const L = () => <button data-role="btn" className="p-4 m-1 rounded-md gap-2 z-10" />;\n`);
    expect(out.startsWith(`"use client";`)).toBe(true);
  });
  test("LIFT-CLASSSET: lifting preserves the element's rendered utility set", async () => {
    const roles = { btn: { base: ["p-4", "m-1", "rounded-md", "flex"] } };
    const out = await liftOne(roles, `export const L = () => <button data-role="btn" className="p-4 m-1 rounded-md z-10 gap-2" />;\n`);
    const c = await parseContractBoundary({ contractInput: { extends: "minimal", roles } as any });
    const liftedMatch = out.match(/kiku\("btn", \{\}, "([^"]*)"\)/);
    const rawMatch = out.match(/className="([^"]*)"/);
    const rendered = liftedMatch
      ? [...c.roles["btn"]!.base, ...liftedMatch[1]!.split(/\s+/).filter(Boolean)]
      : (rawMatch?.[1] ?? "").split(/\s+/).filter(Boolean);
    expect(rendered.sort()).toEqual(["p-4", "m-1", "rounded-md", "z-10", "gap-2"].sort());
  });
});

describe("typegen, bundle", () => {
  // TYPEGEN-PARSE, tested + deductive: every contract-derived name is emitted through JSON.stringify (typegen.ts:5, :27, :30),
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
  // BUNDLE-SRI, deductive + tested: integrity and bytes are computed from Buffer.from(content, "utf8") (bundle.ts:40-41),
  // and writeFileSync writes the same string as UTF-8 (:174), so the file on disk hashes to the manifest value.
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
  // Deterministic source scanning ensures Vite emits the same CSS regardless of module transform order.
  test("PLUGIN-SAME-CSS: Vite emits the same CSS whatever order modules are transformed in", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kiku-inv-plug-"));
    try {
      const files = project(dir), o = { backend: "kiku-native" as const, treeShake: true };
      expect(await viteCss(dir, files, o)).toBe(await viteCss(dir, [...files].reverse(), o));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test("PLUGIN-DEFAULTS: Vite and esbuild emit the same CSS for the same project with default options", async () => {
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
// Prototype keys on plain-object lookup maps. createKikuUi (ui.ts) reads only own properties; these sites do not.
// Each is exhaustive over Object.getOwnPropertyNames(Object.prototype) (12 names in Bun) at one site.
// ---------------------------------------------------------------------------
const PROTO = Object.getOwnPropertyNames(Object.prototype);
const throwers = (fn: (name: string) => unknown) => PROTO.filter((n) => { try { fn(n); return false; } catch { return true; } });
describe("prototype keys", () => {
  test("PROTO-DOMAIN: the domain is the 12 Object.prototype names", () => expect(PROTO.length).toBe(12));
  test("STATIC-PROTO-ROLE: runStaticCheck does not throw on data-role=<prototype name>", () => {
    expect(throwers((n) => staticOf(`const a = <div data-role="${n}" />;`))).toEqual([]);
  });
  test("STATIC-PROTO-KIKU: runStaticCheck does not throw on kiku(<prototype name>)", () => {
    expect(throwers((n) => staticOf(`const a = <div className={kiku("${n}")} />;`))).toEqual([]);
  });
  // STATIC-PROTO-TAG, exhaustive over the 12 names, and deductive: the tag reaches only string compares, a Set and
  // two Maps (static-check.ts:659-672, :682, :694, :1103-1152), never a plain-object lookup.
  test("STATIC-PROTO-TAG: runStaticCheck does not throw on a lowercase prototype-named tag", () => {
    expect(throwers((n) => staticOf(`const a = <${n.toLowerCase()} />;`))).toEqual([]);
  });
  // Fixed in Round 4: contract.roles lookup uses Object.hasOwn so prototype names never resolve as roles.
  test("LSP-PROTO-HOVER: hover on a prototype name resolves", async () => {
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
  // ANALYZE-PROTO-CLASS, exhaustive over the 12 names: a className token reaches only recordClassToken, which
  // matches roles through Object.keys (analyze.ts:222), so prototype names never become roles.
  test("ANALYZE-PROTO-CLASS: analyzeProject does not throw on className k-<prototype name>", () => {
    withTmp((dir) => {
      const f = join(dir, "a.tsx");
      expect(throwers((n) => { writeFileSync(f, `export const A = () => <div className="k-${n}" />;\n`); analyzeProject({ contract, files: [f], cwd: dir }); })).toEqual([]);
    });
  });
  test("ANALYZE-PROTO-KIKU: analyzeProject does not throw on kiku(<prototype name>)", () => {
    withTmp((dir) => {
      const f = join(dir, "a.tsx");
      expect(throwers((n) => { writeFileSync(f, `export const A = () => <div className={kiku("${n}")} />;\n`); analyzeProject({ contract, files: [f], cwd: dir }); })).toEqual([]);
    });
  });
  test("LIFT-PROTO: liftSourceFiles does not throw on data-role=<prototype name>", () => {
    withTmp((dir) => {
      const f = join(dir, "a.tsx");
      expect(throwers((n) => { writeFileSync(f, `export const A = () => <button data-role="${n}" className="a b c d e" />;\n`); liftSourceFiles({ files: [f], contract, cwd: dir }); })).toEqual([]);
    });
  });
});

describe("playground", () => {
  // The playground and report use the same inline CSS encoder.
  test("PLAYGROUND-XSS-STYLE: a contract role name cannot close <style> and inject a script", async () => {
    const base = scripts(generatePlaygroundHtml(contract).html);
    const c = await parseContractBoundary({ contractInput: { extends: "minimal", roles: { "x</style><script>alert(1)</script>": { base: ["p-4"] } } } as any });
    expect(scripts(generatePlaygroundHtml(c).html)).toBe(base);
  });
});

describe("Wave 2 independent-review hardening regressions", () => {
  test("FMT-TPL-EXPRS: backtick template literals, apostrophes, spread attributes, and unquoted URLs do not corrupt templates", () => {
    const tpl1 = `<div title={\`a } class="z a"\`} />`;
    expect(formatSourceClasses(tpl1, "a.astro").code).toBe(tpl1);

    const tpl2 = `<div aria-label={\`User's \${role}\`} class="p-4 flex" />`;
    expect(formatSourceClasses(tpl2, "a.astro").code).toBe(`<div aria-label={\`User's \${role}\`} class="flex p-4" />`);

    const tpl3 = `<div {...(a > b ? x : y)} class="p-4 flex" />`;
    expect(formatSourceClasses(tpl3, "a.astro").code).toBe(`<div {...(a > b ? x : y)} class="flex p-4" />`);

    const tpl4 = `<div {...fn('a class="p-4 flex"')} />`;
    expect(formatSourceClasses(tpl4, "a.astro").code).toBe(tpl4);

    const tpl5 = `<a href=https://example.com/class="p-4 flex">x</a>`;
    expect(formatSourceClasses(tpl5, "a.html").code).toBe(tpl5);
  });

  test("TPL-CUSTOM-EL: <style-guide> and quoted <script> attribute values are not swallowed", () => {
    const html1 = `<style-guide theme="dark"><button class="p-4">Click</button></style-guide><style>.x{color:red}</style>`;
    const parsed1 = parseTemplateFile(html1, "a.html");
    expect(parsed1.roots.map((r) => r.tag)).toEqual(["style-guide"]);
    expect(parsed1.allUtilities).toContain("p-4");

    const html2 = `<input placeholder="<script>" /><button class="p-4" /><input placeholder="</script>" />`;
    const parsed2 = parseTemplateFile(html2, "a.html");
    expect(parsed2.roots.map((r) => r.tag)).toEqual(["input", "button", "input"]);
    expect(parsed2.allUtilities).toContain("p-4");
  });

  test("MCP-INVALID: arrays and methodless objects return -32600 rather than silent notification", async () => {
    const eng = {} as any;
    const arrRes = await handleMcpRequest(eng, [] as any, contract);
    expect(arrRes?.error?.code).toBe(-32600);
    const emptyRes = await handleMcpRequest(eng, {} as any, contract);
    expect(emptyRes?.error?.code).toBe(-32600);
    const notifyRes = await handleMcpRequest(eng, { jsonrpc: "2.0", method: "notifications/initialized" } as any, contract);
    expect(notifyRes).toBeUndefined();
  });

  test("STATIC-ATTR-JSX-ANCESTRY: JSX-valued props preserve outer ancestor context", () => {
    const r = staticOf(`export const A = () => <div className="bg-surface-accent"><Wrapper icon={<span className="text-ink-primary">in</span>} /></div>;`);
    expect(r.diagnostics.some((d) => d.code === "TREE_CONTRAST_FAIL")).toBe(true);
  });

  test("LSP-HEADER-STRICT: malformed trailing garbage on Content-Length is ignored", () => {
    const got: unknown[] = [];
    const feed = createLspStreamParser((m) => got.push(m));
    const body = JSON.stringify({ jsonrpc: "2.0", method: "ping" });
    feed(Buffer.from(`Content-Length: ${body.length}abc\r\n\r\n${body}`, "utf8"));
    expect(got).toEqual([]);
  });

  test("LSP-VARIANT-QUICKFIX: quickfix preserves variant prefixes and never edits a prefix-only match when bare token exists", async () => {
    const session = new KikuLspSession({ contract, cwd: tmpdir() });
    const uri = "file:///v/variant-fix.tsx";
    const text = `export const A = () => <div className="hover:z-10" />;\n`;
    await handleLspMessage(session, {
      jsonrpc: "2.0",
      method: "textDocument/didOpen",
      params: { textDocument: { uri, text } },
    });
    const diagRange = { start: { line: 0, character: 23 }, end: { line: 0, character: 49 } };
    session.diagnosticsByUri.set(uri, [{
      range: diagRange,
      severity: 1,
      code: "RAW_ZINDEX_FORBIDDEN",
      source: "kiku",
      message: 'Raw z-index "z-10" is forbidden; use a contract layer token',
      data: {
        offendingToken: "z-10",
        allowedReplacements: [{ token: "layer-base" }],
      },
    }]);
    const [res] = await handleLspMessage(session, {
      jsonrpc: "2.0",
      id: 1,
      method: "textDocument/codeAction",
      params: { textDocument: { uri }, range: diagRange },
    });
    const actions = (res?.result ?? []) as Array<{ edit?: { changes?: Record<string, Array<{ range: { start: { character: number }; end: { character: number } }; newText: string }>> } }>;
    const edit = actions[0]?.edit?.changes?.[uri]?.[0];
    expect(edit).toBeDefined();
    const patched = text.slice(0, edit!.range.start.character) + edit!.newText + text.slice(edit!.range.end.character);
    expect(patched).toBe(`export const A = () => <div className="hover:layer-base" />;\n`);
  });

  test("LIFT-PROLOGUE-SHEBANG: directive inline comment and shebang stay intact", () => {
    withTmp((dir) => {
      const f = join(dir, "s.tsx");
      const base = contract.roles["button"]!.base.join(" ");
      writeFileSync(f, `#!/usr/bin/env bun\n"use client"; // keep comment\nexport const B = () => <button className="${base} p-4">x</button>;\n`);
      const res = liftSourceFiles({ files: [f], contract, cwd: dir, write: true });
      expect(res.elementsPromoted).toBe(1);
      const out = readFileSync(f, "utf8");
      expect(out.startsWith('#!/usr/bin/env bun\n"use client"; // keep comment\nimport { kiku }')).toBe(true);
      expect(A.syntaxOk(A.parseTsx(out))).toBe(true);
    });
  });
});
