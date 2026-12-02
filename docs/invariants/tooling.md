# Tooling invariants

This section covers the source-analysis and tooling modules: the static check (`src/static-check.ts`), the compiler transform (`transformSource` in `src/compiler.ts`), the class formatter (`src/format-classes.ts`, `kiku fmt`), the template parser (`src/template-parser.ts`), autofix (`src/autofix.ts`, `kiku check --fix`), lift (`src/lift.ts`), the LSP and MCP servers, the CLI, the six file walkers, watch, the HTML report, the playground, typegen, the bundle, and the Vite, esbuild, PostCSS and Next plugins.

Tests: `tests/invariants-tooling.test.ts`. Generator, oracles and long enumerations: `scripts/audit/invariants-tooling.ts`. Line numbers refer to the current tree.

Verdicts:

- `deductive`: an argument from the code that covers the whole domain.
- `exhaustive`: a finite domain, fully enumerated. The size is given.
- `tested`: a seeded property test or a fixed set of cases. This is evidence, not a proof. The coverage is given.
- `counterexample`: a minimal input that breaks the invariant today. It is a `test.failing`, which passes while the defect exists and fails once it is fixed. With `KIKU_INV_SHOW=1` every counterexample runs as a plain test, so the observed output is printed.

References. TypeScript's parser is the oracle for what a TSX file contains. For positions the reference is the LSP convention: `\n`, `\r\n` and `\r` end a line, U+2028 and U+2029 do not, and columns count UTF-16 code units. That is how editors number the line a user jumps to. Where a row's invariant depends on a reference that was chosen rather than given, the row says so.

The TSX generator (`genProgram`) covers: comments and strings containing `<div className=`, templates with substitutions, generic arrows `<T,>`, comparisons and division, casts, CRLF, tabs, astral text, entities, fragments, member and namespaced tags, multi-line className strings and templates, `cn`/`clsx`/`cx`/`twMerge`/`classNames` with `&&`, `||`, `??`, ternaries and comparisons, identifiers, `kiku()` in attributes and at top level, spreads, style objects, JSX in child expressions and in props, regex literals after `)` and `}`, JSX in template substitutions, `<Foo<T> />`, `< div>`, backslashes in attribute strings, `\u` escapes in string expressions, U+2028 and lone CR. It does not generate duplicate attributes, JSX namespaces with expressions, decorators, or files over a few dozen lines. Each property names the constructs it excludes.

Every checker is also run once against a deliberately broken variant (a mutant), and the test asserts that the checker rejects it.

## Table

### TSX analysis: static check and compiler transform

| Id | Module · function | Invariant | Verdict | Evidence / counterexample |
|---|---|---|---|---|
| STATIC-REACH | static-check · `runStaticCheck` | Every JSX element TypeScript sees whose className is a static string gets exactly one `RAW_ZINDEX_FORBIDDEN` per raw z-index token, at its position. | tested | 300 runs, seed `0x5ca1`, all constructs except JSX inside props; full audit 2238 samples, 0 failures. Mutant (drops one diagnostic) rejected. |
| STATIC-ATTR-JSX | static-check · `runStaticCheck` visitor | An element written inside another element's prop is checked. Reference: every JSX element TypeScript sees. | counterexample | `const a = <A icon={<b className="z-10" />} />;` gives no diagnostic; expected one at 1:20. The visitor recurses only into `node.children` (static-check.ts:1472-1477). Users get no diagnostics for icon props and render props. Full audit: 406 of 762 samples with JSX in props. |
| COMPILER-REACH | compiler · `transformSource` | Every static class token and custom-element tag reaches `usedUtilities`/`usedElements` wherever the JSX is written; the output parses and keeps the element count; each inserted `data-kiku-src` names the element's line. | tested + deductive | 250 runs (dev) + 80 (no dev), seeds `0xc0de`/`0xc0df`, U+2028 excluded (see LINECOL-COMPILER); full audit 2819 samples, 0 failures. Deductive for reach: the visitor calls `ts.forEachChild` on every node (compiler.ts:2003). Mutants (drops a utility; shifts `data-kiku-src` by one line) rejected. |
| COMPILER-ATTR-JSX | compiler · `transformSource` | Classes and custom elements inside props reach `usedUtilities` and `usedElements`. | tested | `icon={<b className="p-4" />}` and `render={() => <kiku-dialog />}`. |
| JSX-ESCAPE | static-check, compiler | A backslash in a JSX attribute string is literal, so `"z-10\tz-20"` is one class. | tested | No `RAW_ZINDEX_FORBIDDEN`; `usedUtilities` is `["z-10\\tz-20"]`. |
| JS-ESCAPE | static-check | `\u` escapes in a className string expression are decoded. | tested | `{"z-10 flex"}` reports z-10 at 1:11. |
| REGEX-AFTER | static-check | JSX after a regex literal containing a quote, after `)` or `}`, is checked. | tested | Two inputs, both report z-10 at the right line. |
| TEMPLATE-JSX | static-check | JSX inside a template substitution is checked. | tested | `` `${<div className="z-10" />}` `` reports 1:14. |
| ODD-TAGS | static-check | `<Foo<string> />` and `< div>` are checked. | tested | Both report 1:11. |
| MULTILINE-CLASS | static-check | A className string or template that spans lines is read whole. | tested | String, template, and template with a substitution. |
| HELPER-DYNAMIC | static-check · `extractClassStringsFromExpr` | `c ? "x" : undefined` inside `cn()` is as dynamic as an identifier operand. | tested | Same diagnostics as `cn("gap-2", cls)`, different from `cn("gap-2", c ? "ring" : "p-2")`. |
| HELPER-COMPARE | static-check | The string operand of a comparison is not a class. | tested | `cn(pos === "relative" && "top-0")` gives the same diagnostics as `cn(flag && "top-0")`, different from `cn("relative", flag && "top-0")`. |
| STYLE-SPELLING | static-check · style object | Quoted keys and template values set `display`; nested objects and differently cased keys do not. | tested | Four equivalence pairs, each with a contrasting input so the pair is not vacuous. |

### Line and column numbering

| Id | Module · function | Invariant | Verdict | Evidence / counterexample |
|---|---|---|---|---|
| STATIC-POS | static-check | Every diagnostic's line:col, read with the LSP convention, is the `<` of a JSX element. | tested | 200 runs, seed `0x9051`, U+2028 and lone CR excluded; full audit 15068 diagnostics. Mutant (col + 1) rejected. |
| LINECOL-LF-CRLF | static-check, compiler, LSP, template parser | All four tools report the LSP-convention position for text containing LF, CRLF, TAB and astral characters. | exhaustive | All 156 prefixes of length ≤ 3 over {a, LF, CRLF, TAB, astral} in the test; all 781 of length ≤ 4 in the full audit; 0 disagree. Mutants (static check and template parser one line low) rejected. |
| LINECOL | all four | The same, over {a, LF, CR, CRLF, TAB, astral, U+2028}. | counterexample | Full audit, all 400 prefixes of length ≤ 3: static 141, compiler 141, LSP 233 and template 128 disagree. The four rows below pin the minimal inputs. |
| LINECOL-LSP-CR | lsp · `toLspDiagnostic` | After a lone CR the diagnostic range is on the offending token. | counterexample | Input ``const t = `\r`;`` then the element: the range is line 2 (0-based), the right line because TypeScript counts the CR, but character 0..0 instead of 26..30. The LSP finds the line text with `text.split("\n")` (lsp.ts:187-190), reads another line and cannot find the token. The squiggle sits at the start of the line. |
| LINECOL-LSP-LS | lsp | After U+2028 the range is on the token. | counterexample | Input ``const t = `\u2028`;`` then the element: the range is line 2 (0-based), the empty line below the element, at character 0, instead of line 1, characters 26..30. |
| LINECOL-STATIC | static-check | U+2028 does not shift the reported line. Reference: LSP convention. | counterexample | Input ``const t = `\u2028`;`` then the element: `kiku check` reports 3:11, the editor shows the element on line 2. TypeScript's `getLineAndCharacterOfPosition` (static-check.ts:1350) counts U+2028 as a line break, as `tsc` does. |
| LINECOL-COMPILER | compiler | U+2028 does not shift the `data-kiku-src` line. Reference: LSP convention. | counterexample | Same input: `data-kiku-src="a.tsx:3"`, expected 2 (compiler.ts:1991). |
| LINECOL-TEMPLATE-CR | template-parser · `computeLineStarts` | A lone CR starts a new line in `.html`/`.vue`/`.svelte`/`.astro`. | counterexample | `<p>\r</p><div class="z-10">` puts the div at 1:9, expected 2:5. `computeLineStarts` counts LF only (template-parser.ts:37-43). |
| TPL-OFFSET | template-parser · `parseTemplateFile` | Every node's line:col points at `<tag` in the original source, for exactly the real elements. | tested + deductive | 400 runs, seed `0x7e3`; full audit 3000. Argument: `maskPreservingNewlines` replaces each non-LF UTF-16 code unit with one space (template-parser.ts:60-66), so the masked text has the source's length and LF offsets. Mutant (col + 1) rejected. |

### Class formatter (`kiku fmt`)

| Id | Module · function | Invariant | Verdict | Evidence / counterexample |
|---|---|---|---|---|
| FMT-PRESERVE | format-classes · `formatSourceClasses` | Formatting keeps each class list's token set (it only reorders and drops duplicate tokens, which the DOM ignores), the output parses, and a second format changes nothing. | tested | 300 runs, seed `0xf0f0`, backslashes in attribute strings excluded; full audit 2392 samples, 0 failures. A token multiset would fail on `"flex flex"`, which the formatter dedups; this invariant is about the DOM class set on purpose. Mutant (drops a token) rejected. |
| FMT-BACKSLASH | format-classes · `quoteLiteralWithOriginalStyle` | A backslash in a JSX attribute class survives formatting. | counterexample | `className="z-10\tb p-4"` becomes `className="p-4 z-10\\tb"`: JSX attribute strings have no escapes, but the new value goes through `JSON.stringify` (format-classes.ts:180) or the single-quote escaper (:178). `kiku fmt --write` renames the class. Full audit: 245 of 608 samples. |
| FMT-TPL-ATTR | format-classes · `formatTemplateClasses` | `class=` inside another attribute's value is not rewritten. | counterexample | `<div title="a class='z-10 p-4'">` becomes `title="a class='p-4 z-10'"`. The regex accepts `class=` after any whitespace (format-classes.ts:210). Changes visible text. |

### Static check: other properties

| Id | Module · function | Invariant | Verdict | Evidence / counterexample |
|---|---|---|---|---|
| STATIC-ORDER | static-check | The diagnostic multiset does not depend on file order, and identical runs are identical. | tested + deductive | 60 runs of 3 files, seed `0x0de7`. Argument: each file gets a fresh `rootContext` (static-check.ts:1255) and diagnostics never read the shared arrays. Mutant (numbers diagnostics in processing order) rejected. |
| STATIC-TARGET-IDS | static-check · interactive targets | The (id, src) pairs in the manifest do not depend on file order. | counterexample | Two files with one `<button>` each. Order a,b: `button:root:1@a.tsx:1`, `button:root:2@b.tsx:1`; order b,a: `button:root:1@b.tsx:1`, `button:root:2@a.tsx:1`. The id is a global index (static-check.ts:1164), so an id handed to `kiku verify` names a different element when the file order changes. |
| STATIC-CWD | static-check | `runStaticCheck` works without `cwd`. | deductive | `cwd = process.cwd()` is a destructuring default (static-check.ts:1236), so `relative()` (:1253) always gets two strings. |
| STATIC-FALSE-POS | static-check | No false positives for blockified children, mutually exclusive branches, and custom layer names. | tested | 28 hand-picked cases: 4 flex/grid parents × 5 sizing utilities on `<span>`, 5 exclusive pairs in a ternary, 3 layer names. These classes are unbounded. |
| SUPPRESS-SCOPE | static-check | `data-kiku-ignore` suppresses only its own element. | deductive + tested | Read only through the element's own `hasAttr` (static-check.ts:541, :1161) and not passed to children. Two cases. |

### Autofix (`kiku check --fix`)

| Id | Module · function | Invariant | Verdict | Evidence / counterexample |
|---|---|---|---|---|
| AUTOFIX-TOUCH | autofix · `applyStaticFixes` | Only reported lines of reported files change. | exhaustive + tested + deductive | 0 of 144 configurations in the finite domain (3 surfaces × 4 inks, two elements on one line, squared); 25 generated files in the test. The file is written only when `modifiedFile` (autofix.ts:145-149), which is set only when a diagnostic's own line changed (:89, :132-134). Mutant (touches every file) rejected. |
| AUTOFIX-MONO | autofix | A fix round never increases the diagnostic count. | counterexample | 10 of 144 configurations. Minimal: `<div className="bg-surface-canvas"><p className="text-ink-primary">a</p></div><div className="bg-surface-accent"><p className="text-ink-primary">b</p></div>` on one line: 1 `TREE_CONTRAST_FAIL` before, 2 after. The fix replaces the first `text-ink-primary` on the line (autofix.ts:102-106), which belongs to the element that passed. |
| AUTOFIX-IDEMP | autofix | After one fix round nothing fixable remains. | counterexample | 27 of 144 configurations; the input above still has 2 fixable patches. |
| AUTOFIX-REPARSE | autofix | Fixed output parses. | counterexample | `const flex = <div className="flex block" />;` becomes `const = <div className="flex block" />;`. The `CONFLICTING_UTILITY` regex (autofix.ts:124-127) removes the first whitespace-delimited `flex` on the line, here the variable name. `kiku check --fix` writes a file that no longer compiles. In the 144-configuration domain 0 outputs fail to parse. |

### Template parser

| Id | Module · function | Invariant | Verdict | Evidence / counterexample |
|---|---|---|---|---|
| TPL-NONELEMENT | template-parser | Text `<3` is not an element. | counterexample | `<p>I <3 you</p>` parses with a child element `3`. Full audit: 1492 of 3000 hazard templates mis-parse. |
| TPL-SCRIPT-COMMENT | template-parser · `preprocessTemplate` | `<!--` inside a `<script>` string does not hide the following markup. | counterexample | `<script>const s = "<!--";</script><div class="z-10"></div>-->` yields only `script`. Comments are masked before scripts (template-parser.ts:73-74), so the div is never checked. |

### LSP

| Id | Module · function | Invariant | Verdict | Evidence / counterexample |
|---|---|---|---|---|
| LSP-FRAMING | lsp · `createLspStreamParser` | Any chunking of encoded frames, plus zero-length frames, decodes to the same messages. | deductive + tested | 400 runs, seed `0x15b`, strings with multi-byte, astral, lone surrogates, quotes and embedded headers. Argument: the header contains no CR/LF, so the first `\r\n\r\n` (lsp.ts:846) ends this frame's header; N is the body's byte length (:834-835); the slice (:855-859) is exactly the body and it waits for missing bytes (:857). Holds for frames this encoder writes. Mutant (length in UTF-16 units) rejected. |
| LSP-HEADER | lsp · `createLspStreamParser` | A header named `X-Content-Length` does not override `Content-Length`. | counterexample | `X-Content-Length: 3\r\nContent-Length: 37\r\n\r\n` plus a 37-byte body decodes 0 messages, expected 1. The regex (lsp.ts:849) is not anchored to a header line. |
| LSP-UTF16 | lsp · `toLspDiagnostic` | Diagnostic ranges index the line in UTF-16 code units. | tested | 60 documents with astral, kana, tab and ASCII padding, seed `0x16`; also asserts a UTF-8 byte offset would be wrong. |
| LSP-TOKEN-RANGE | lsp · `findTokenColumn` | A diagnostic range covers a whole class token. | counterexample | `className="hover:z-10 z-10"`: the range is characters 32..36, the `z-10` inside `hover:z-10`. `findTokenColumn` is `indexOf` of the token quoted in the message, which is the class base (lsp.ts:173-177). The quick fix edits a fragment of a token. |
| LSP-ID | lsp · `handleLspMessage` | Every request gets a reply carrying its id. | tested + deductive | 200 requests over 7 methods and malformed params, seed `0x1d`. The stdio server turns a thrown handler into a -32603 reply with the id (lsp.ts:894-906). Mutant (drops ids) rejected. |
| LSP-NEVER-THROW | lsp · `handleLspMessage` | `handleLspMessage` resolves for a malformed `codeAction` range. | counterexample | `range: 5` throws `undefined is not an object (evaluating 'b.start.line')`. Over stdio the client gets a -32603 error instead of an empty result. |
| LSP-PROTO-HOVER | lsp · hover | Hover on a word that is an `Object.prototype` name resolves. | counterexample (exhaustive domain) | All 12 names throw, e.g. hovering `constructor` throws `undefined is not an object (evaluating 'recipe.base.join')`. `contract.roles[roleKey]` (lsp.ts:515) returns the inherited function. |

### MCP and CLI

| Id | Module · function | Invariant | Verdict | Evidence / counterexample |
|---|---|---|---|---|
| MCP-ID | mcp · `handleMcpRequest` | Each well-formed request is answered with its id. | tested | 150 requests over 6 methods, seed `0x3c9`. Mutant rejected. |
| MCP-NEVER-THROW-NULL | mcp · `handleMcpRequest` | A null request is answered, not thrown. | counterexample | Throws `null is not an object (evaluating 'req.id')` (mcp.ts:92). Over stdio the server's catch replies with id null (:288-294). |
| MCP-NEVER-THROW-URI | mcp · `handleMcpRequest` | A `uri` whose `toString` is not callable keeps the request id. | counterexample | `params.uri = { toString: 1 }` throws `TypeError: No default value`; `String()` runs outside the try (mcp.ts:115, :180). |
| MCP-NOTIFY | mcp · `handleMcpRequest` | A notification (no id) gets no response (JSON-RPC 2.0 §4.1). | counterexample | `notifications/initialized` is answered with `{"id":null,"error":{"code":-32601,...}}`. |
| MCP-SERVE | cli · `mcp` | `kiku mcp` answers a request on stdin. | tested (fixed in v2.0.0) | Previously exited 0 with empty stdout because `startMcpStdioServer` resolved on listener attach. Fixed in v2.0.0: waits for stdin EOF and flushes stdout before exiting. |
| CLI-EXIT-PROTO | cli · `runCli` | Every `Object.prototype` name as a command returns 2. | exhaustive + deductive | 12 names. `runCli` dispatches with an if-chain of string compares (cli.ts:189-1031). |
| CLI-EXIT-UNKNOWN | cli · `runCli` | Random unknown command names return 2. | tested | 50 names, seed `0xc11`. |

### File walkers

Six modules each carry their own copy of the same recursive walk: `cli.ts` `collectSourceFiles`, `watch.ts` `collectWatchSources`, `doctor.ts` `collectDoctorSourceFiles` (used only with `--strict`), `next-plugin.ts` `collectFiles`, `esbuild-plugin.ts` `collectSourceFiles` and `postcss-plugin.ts` `collectContentFiles`. None is exported. The first four call `statSync` on every entry with no try/catch; the plugin pair calls `existsSync` first. The full audit probes all six entry points.

| Id | Module · function | Invariant | Verdict | Evidence / counterexample |
|---|---|---|---|---|
| WALK-DANGLING | Shared source walker | A dangling symlink under the target does not stop the scan. | tested | Missing targets and unresolved links are skipped. The CLI succeeds when a valid source file sits next to a dangling symlink. |
| WALK-CYCLE | Shared source walker | A symlink cycle under the target is listed once and the scan succeeds. | tested | Canonical directory paths are marked before descent. In the CLI fixture with `src/a/loop -> ..`, only one file is scanned. Vite has no filesystem walker and receives source paths from Vite. |
| WALK-IGNORE | all six | `node_modules` and dot directories are skipped at every depth. | tested + deductive | One tree with `node_modules`, `.cache`, `a/node_modules` and `a/.git`: check and Next scan 1 file, the others do not fail. Every walker tests the entry name before recursing. |
| WALK-TEST-OPT-IN | Shared source walker and CLI | Check and audit exclude test sources unless opted in. The shared walker does not otherwise change its file set. | tested | The pilot test scans mixed-case test suffixes, a spec file, a helper in `__tests__` and ordinary source. |
| THEME-ENTRY | CLI and contract boundary | An explicit or conventional theme takes precedence. Auto-discovery never chooses among multiple Tailwind entries. Font-size classification does not require a numeric size. | tested | The pilot test uses a local token import, a fluid size, a line-height modifier, an ambiguous entry pair and a real color conflict. |
| ROOT-EXPORTS | Node package root | The package root exposes only the explicit core runtime API. | tested | The Node distribution test imports the packaged entrypoint and compares all its runtime export keys. |
| WALK-AGREE | cli vs the other five | `kiku check` scans the same files as the build plugins. Reference: the plugins' file set. | counterexample | With `src/dist/y.tsx` present, `kiku check src` scans 2 files and the Next helper 1. `cli.ts:123` does not skip `dist`, the other five do. `kiku check` reports diagnostics for build output such as `dist/index.html`. |
| WATCH-SELF-TRIGGER | watch · `watchKikuProject` | Writing the output does not trigger another rebuild. | counterexample (audit only) | darwin, `--out src/out/kiku.css` or `public/kiku.css`: 33 to 39 rebuilds in 2 s after one source edit, over three runs. The filter (watch.ts:165-170) compares only the bare basename and the `.kiku`/`dist` prefixes, and recursive events carry relative paths. Timing-dependent, so it lives in the audit script only. |
| WATCH-DEFAULT-OUT | watch | With the default `.kiku/` output, one edit gives one rebuild. | tested (audit only) | darwin: 1 rebuild in 2 s. |

### Report, playground, lift, typegen, bundle, plugins

| Id | Module · function | Invariant | Verdict | Evidence / counterexample |
|---|---|---|---|---|
| REPORT-XSS | report-html · `generateAuditReportHtml` | Hostile diagnostic strings and titles never create markup in text and attribute contexts. | tested + deductive | 80 reports with 6 hostile payloads, seed `0x55`. Every string interpolated into markup goes through `escapeHtml` (report-html.ts:27) or a badge. Does not cover the `<style>` context. Mutant (unescaped) rejected. |
| REPORT-XSS-STYLE | report-html | A contract role name cannot close `<style>` and inject a script. | tested | The inline CSS encoder replaces the opening angle bracket of case-insensitive style end tags with a CSS escape before HTML interpolation. The hostile role fixture does not create a script node. |
| PLAYGROUND-XSS-STYLE | playground · `generatePlaygroundHtml` | A contract role name cannot close the playground style block. | tested | Uses the same inline CSS encoder as the report. The hostile role fixture does not create an extra script node. |
| LIFT-IDEMP | lift · `liftSourceFiles` | A second lift promotes nothing, and the output parses. | tested + deductive | 40 buttons, seed `0x11f7`. Only string-literal className values are promoted (lift.ts:196-202) and the replacement is a JSX expression. |
| LIFT-REPARSE | lift | Lifted output parses when a variant key is not an identifier. | counterexample | Contract variant `data-state`: output `kiku("btn", { data-state: "on" }, "gap-2")`; the first parse error, `',' expected`, is at `-state`. Variant keys are printed bare (lift.ts:232). `kiku lift --write` writes a file that does not compile. |
| LIFT-DIRECTIVE | lift | `"use client"` stays the first statement. | counterexample | Output starts with `import { kiku } from "@sakimyto/kiku/ui";\n"use client";`. The import is inserted at offset 0 (lift.ts:266-270), so the directive stops being a directive and Next treats the module as a server component. |
| LIFT-CLASSSET | lift | Lifting preserves the element's rendered utility set. | counterexample | Role base `p-4 m-1 rounded-md flex`, element `p-4 m-1 rounded-md z-10 gap-2`: output `kiku("btn", {}, "z-10 gap-2")` renders `flex`, which the element did not have. `matchedBaseCount >= 3` (lift.ts:229) promotes with a base class missing. |
| LIFT-PROTO | lift | `liftSourceFiles` does not throw on `data-role="<prototype name>"`. | counterexample (exhaustive domain) | All 12 names throw, e.g. `undefined is not an object (evaluating 'b of recipe.base')` (lift.ts:193, :210). |
| TYPEGEN-PARSE | typegen · `generateContractDts` | The generated `.d.ts` parses for hostile role, variant and option names. | tested + deductive | 8 hostile names. Every name goes through `JSON.stringify` (typegen.ts:5, :27, :30). Mutant (unquoted name) rejected. |
| BUNDLE-SRI | bundle · `generateStandaloneBundle` | Every written file matches its integrity hash and byte count. | tested + deductive | Integrity and size come from `Buffer.from(content, "utf8")` (bundle.ts:40-41), and the same string is written as UTF-8 (:174). Tampered file rejected. |
| PLUGIN-AGREE | esbuild, postcss, next | With the backend fixed, the three emit the same CSS for the same project. | tested | One project with `.tsx` and `.vue`, `kiku-native`, tree-shaken. |
| PLUGIN-SAME-CSS | vite-plugin | Vite emits the same CSS whatever order modules are transformed in. | counterexample | Two files transformed a,b vs b,a: 10 lines differ, e.g. `.flex {display: flex}` and `.grid {display: grid}` swap places. Rules of equal specificity then cascade differently between a dev server and a build. |
| PLUGIN-DEFAULTS | vite vs esbuild | With default options Vite and esbuild emit the same CSS. | counterexample | 16166 vs 16294 bytes. Vite defaults to `tailwind-v4` (vite-plugin.ts:96), the others to `kiku-native` (esbuild-plugin.ts:126, postcss-plugin.ts:77, next-plugin.ts:79). With the backend set explicitly to `tailwind-v4` the outputs are equal; with `kiku-native` the rule sets are equal and only the order differs (as in PLUGIN-SAME-CSS). |

### `Object.prototype` names on plain-object lookups

Each row is exhaustive over `Object.getOwnPropertyNames(Object.prototype)`, 12 names in Bun (PROTO-DOMAIN asserts the size).

| Id | Module · function | Invariant | Verdict | Evidence / counterexample |
|---|---|---|---|---|
| PROTO-DOMAIN | test harness | The domain has 12 names. | exhaustive | `toString`, `toLocaleString`, `valueOf`, `hasOwnProperty`, `propertyIsEnumerable`, `isPrototypeOf`, four legacy accessors, `__proto__`, `constructor`. |
| STATIC-PROTO-ROLE | static-check | `runStaticCheck` does not throw on `data-role="<name>"`. | counterexample | e.g. `constructor` throws `undefined is not an object (evaluating 'spec.slots[slot]')`: `dataRole in contract.interactions` is true (static-check.ts:1091), then :1172. `kiku check` exits 2. |
| STATIC-PROTO-KIKU | static-check | `runStaticCheck` does not throw on `kiku("<name>")`. | counterexample | e.g. `toString` throws `Spread syntax requires ...iterable not be null or undefined` (static-check.ts:548, :556). |
| STATIC-PROTO-TAG | static-check | `runStaticCheck` does not throw on a lowercase prototype-named tag. | exhaustive + deductive | The tag reaches only string compares, a Set and two Maps (static-check.ts:659-672, :682, :694, :1103-1152). |
| ANALYZE-PROTO-CLASS | analyze · `analyzeProject` | No throw on `className="k-<name>"`. | exhaustive + deductive | Class tokens match roles through `Object.keys` (analyze.ts:222). |
| ANALYZE-PROTO-KIKU | analyze · `analyzeProject` | No throw on `kiku("<name>")`. | counterexample | All 12 throw `undefined is not an object (evaluating 'c of recipe.base')`: `recordRoleRecipe` reads `contract.roles[name]` (analyze.ts:227-231). `kiku analyze` exits 2. |

## Counterexamples ranked by user impact

1. AUTOFIX-REPARSE: `kiku check --fix` writes a file that no longer compiles (`const flex = ...` loses its name).
2. MCP-SERVE: `kiku mcp` exits at once with no output, so the MCP server cannot be used from the CLI.
3. AUTOFIX-MONO, AUTOFIX-IDEMP: `--fix` changes the ink of the element that passed and leaves the failing one; the error count goes up.
4. ~~WALK-DANGLING, WALK-CYCLE: one broken or looping symlink under the target makes `kiku check`, `doctor --strict`, `watch` and the Next helper fail with exit 2 or a thrown error.~~ Fixed in v0.1.0.
5. LIFT-REPARSE, LIFT-DIRECTIVE, LIFT-CLASSSET: `kiku lift --write` writes unparsable code, breaks `"use client"`, or adds classes the element did not have.
6. ~~REPORT-XSS-STYLE, PLAYGROUND-XSS-STYLE: a contract role name runs a script when the report or playground is opened. This needs control of the contract.~~ Fixed in v0.1.0.
7. STATIC-ATTR-JSX: elements passed as props (icons, render props) are never checked, so their violations go unreported.
8. STATIC-PROTO-ROLE, STATIC-PROTO-KIKU, ANALYZE-PROTO-KIKU, LIFT-PROTO, LSP-PROTO-HOVER: a role or word named like an `Object.prototype` member crashes check, analyze or lift (exit 2), or makes hover fail.
9. WATCH-SELF-TRIGGER: `kiku watch` with an output path outside `.kiku/` rebuilds continuously.
10. PLUGIN-SAME-CSS, PLUGIN-DEFAULTS: Vite's CSS depends on module order and on a different default backend, so cascades can differ between bundlers or between dev and build.
11. FMT-BACKSLASH, FMT-TPL-ATTR: `kiku fmt --write` renames a class containing a backslash, or rewrites text inside another attribute.
12. WALK-AGREE: `kiku check` reports diagnostics for files under `dist/`.
13. STATIC-TARGET-IDS: manifest target ids change with file order, so ids handed to `kiku verify` can name another element.
14. TPL-SCRIPT-COMMENT, TPL-NONELEMENT: markup after `"<!--"` in a script is not checked; `<3` in text becomes an element.
15. LSP-TOKEN-RANGE, LINECOL-LSP-CR, LINECOL-LSP-LS: the editor squiggle covers part of a token, or sits at column 0 on a line that does not exist.
16. LINECOL-STATIC, LINECOL-COMPILER, LINECOL-TEMPLATE-CR: one line off after U+2028 (TSX) or a lone CR (templates). The TSX numbering matches `tsc`, so this is lower than the LSP cases.
17. MCP-NOTIFY, MCP-NEVER-THROW-NULL, MCP-NEVER-THROW-URI, LSP-HEADER, LSP-NEVER-THROW: protocol edge cases. The client gets an error reply, a reply it cannot match, or a dropped frame.

## Not settled

- The ternary `style={{ display: c ? "block" : "none" }}`. The static check takes the first branch (`extractStringValues(...)[0]`, static-check.ts:62-70, used at :1411). There is no specification of whether a conditional display should be treated as unknown, so there is no invariant to test. The earlier test only compared two implementations and was removed.
- Duplicate listing under a symlink cycle in the PostCSS and esbuild walkers. It follows from the code, but neither entry point reports a file count, and the walkers are not exported, so it is not observed.
- WATCH-SELF-TRIGGER on Linux. `fs.watch` is recursive only on darwin and win32 (watch.ts:160), and the probe ran on darwin only.
- The LINECOL rows for U+2028, STATIC-ATTR-JSX and WALK-AGREE depend on a chosen reference (the LSP line convention, every JSX element TypeScript sees, the plugins' file set). A maintainer may decide that `tsc` numbering, children-only checking, or scanning `dist/` is intended. The tests then document behaviour rather than a defect.
- LSP-FRAMING is deductive only for frames that `encodeLspMessage` writes. Frames from other clients with extra headers are covered only by LSP-HEADER.
- AUTOFIX-TOUCH and AUTOFIX-REPARSE are exhaustive only on the 144-configuration domain; outside it they are tested on 25 generated files.

## Rerun

```sh
bun test tests/invariants-tooling.test.ts                       # 72 tests: 36 plain, 36 pinned counterexamples
KIKU_INV_SHOW=1 bun test tests/invariants-tooling.test.ts       # shows the 36 counterexamples' observed output (36 fail)
bun run scripts/audit/invariants-tooling.ts --quick              # 300 runs, LINECOL length 2, no watch probe
bun run scripts/audit/invariants-tooling.ts                      # 3000 runs, LINECOL length 3 and 4, watch probe
bunx tsc --noEmit -p .
```

The audit script exits 1 when a property that must hold fails, or when a violation is not in its `KNOWN` list.

## Defects the rewrite introduced that these tests now guard against

- JSX-ESCAPE, JS-ESCAPE, REGEX-AFTER, TEMPLATE-JSX, ODD-TAGS, MULTILINE-CLASS, HELPER-DYNAMIC, HELPER-COMPARE, STYLE-SPELLING, COMPILER-ATTR-JSX: the hand-written TSX scanner misread these constructs. Here the TypeScript AST handles them.
- CLI-EXIT-PROTO: command lookup in a plain object let `constructor` and similar names resolve to functions.
- STATIC-PROTO-TAG: a tag-to-role table read with `in` made `<constructor />` crash the static check.
- ANALYZE-PROTO-CLASS: `cls.slice(2) in contract.roles` made `className="k-constructor"` crash analyze. The `kiku("constructor")` path crashes in this tree too (ANALYZE-PROTO-KIKU).
- LINECOL (lone CR in TSX): the scanner counted LF only. Here TSX positions handle CR; the template parser and the LSP still do not.
- Symlink cycles: the rewrite's shared walker terminated and listed files repeatedly. Here four walkers fail with ELOOP instead (WALK-CYCLE).
