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
| STATIC-REACH | static-check · `runStaticCheck` | Every JSX element TypeScript sees whose className is a static string gets exactly one `RAW_ZINDEX_FORBIDDEN` per raw z-index token, at its position. | tested | 300 runs, seed `0x5ca1`, full hazard grammar including JSX in props and U+2028; 0 failures. Mutant (drops one diagnostic) rejected. |
| STATIC-ATTR-JSX | static-check · `runStaticCheck` visitor | An element written inside another element's prop is checked. Reference: every JSX element TypeScript sees. | tested | Fixed: visitor also walks `opening.attributes.properties` (`tests/invariants-tooling.test.ts`). |
| COMPILER-REACH | compiler · `transformSource` | Every static class token and custom-element tag reaches `usedUtilities`/`usedElements` wherever the JSX is written; the output parses and keeps the element count; each inserted `data-kiku-src` names the element's line. | tested + deductive | 250 runs (dev) + 80 (no dev), seeds `0xc0de`/`0xc0df`, full hazard grammar including U+2028; 0 failures. Deductive for reach: the visitor calls `ts.forEachChild` on every node. Mutants rejected. |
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
| STATIC-POS | static-check | Every diagnostic's line:col, read with the LSP convention, is the `<` of a JSX element. | tested | 200 runs, seed `0x9051`, full hazard grammar including U+2028 and lone CR. Mutant (col + 1) rejected. |
| LINECOL-LF-CRLF | static-check, compiler, LSP, template parser | All four tools report the LSP-convention position for text containing LF, CRLF, TAB and astral characters. | exhaustive | All 156 prefixes of length ≤ 3 over {a, LF, CRLF, TAB, astral} in the test; 0 disagree. Mutants rejected. |
| LINECOL | all four | The same, over {a, LF, CR, CRLF, TAB, astral, U+2028}. | exhaustive | Fixed via shared `src/line-col.ts` LSP line/col convention: 0 disagreements across static, compiler, LSP, and template parser (`scripts/audit/invariants-tooling.ts`). |
| LINECOL-LSP-CR | lsp · `toLspDiagnostic` | After a lone CR the diagnostic range is on the offending token. | tested | Fixed: `lsp.ts` splits lines with `splitLspLines` (`/\r\n|\r|\n/`). |
| LINECOL-LSP-LS | lsp | After U+2028 the diagnostic range is on the token. | tested | Fixed: `static-check.ts` and `lsp.ts` share the LSP line convention (`U+2028` is not a line break). |
| LINECOL-STATIC | static-check | U+2028 does not shift the reported line. Reference: LSP convention. | tested | Fixed: `static-check.ts` uses `computeLspLineStarts` / `offsetToLspLineCol`. |
| LINECOL-COMPILER | compiler | U+2028 does not shift the `data-kiku-src` line. Reference: LSP convention. | tested | Fixed: `compiler.ts` uses `computeLspLineStarts` / `offsetToLspLineCol`. |
| LINECOL-TEMPLATE-CR | template-parser · `computeLineStarts` | A lone CR starts a new line in `.html`/`.vue`/`.svelte`/`.astro`. | tested | Fixed: `template-parser.ts` uses `computeLspLineStarts` and preserves `\r` in `maskPreservingNewlines`. |
| TPL-OFFSET | template-parser · `parseTemplateFile` | Every node's line:col points at `<tag` in the original source, for exactly the real elements. | tested + deductive | 400 runs, seed `0x7e3`. Mutant (col + 1) rejected. |

### Class formatter (`kiku fmt`)

| Id | Module · function | Invariant | Verdict | Evidence / counterexample |
|---|---|---|---|---|
| FMT-PRESERVE | format-classes · `formatSourceClasses` | Formatting keeps each class list's token set (it only reorders and drops duplicate tokens, which the DOM ignores), the output parses, and a second format changes nothing. | tested | 300 runs, seed `0xf0f0`, full hazard grammar including JSX attribute backslashes; 0 failures. Mutant rejected. |
| FMT-BACKSLASH | format-classes · `quoteLiteralWithOriginalStyle` | A backslash in a JSX attribute class survives formatting. | tested | Fixed: JSX attribute string literals preserve backslashes verbatim without JS escaping (`tests/invariants-tooling.test.ts`). |
| FMT-TPL-ATTR | format-classes · `formatTemplateClasses` | `class=` inside another attribute's value is not rewritten. | tested | Fixed: template formatter parses opening-tag attributes sequentially instead of matching `class=` across raw text (`tests/invariants-tooling.test.ts`). |

### Static check: other properties

| Id | Module · function | Invariant | Verdict | Evidence / counterexample |
|---|---|---|---|---|
| STATIC-ORDER | static-check | The diagnostic multiset does not depend on file order, and identical runs are identical. | tested + deductive | 60 runs of 3 files, seed `0x0de7`. Argument: each file gets a fresh `rootContext` and diagnostics never read shared arrays. Mutant rejected. |
| STATIC-TARGET-IDS | static-check · interactive targets | The (id, src) pairs in the manifest do not depend on file order. | tested | Fixed: target ids use `${role}:${slot}:${src}:${col}` instead of a global index (`tests/invariants-tooling.test.ts`). |
| STATIC-CWD | static-check | `runStaticCheck` works without `cwd`. | deductive | `cwd = process.cwd()` is a destructuring default (static-check.ts:1236), so `relative()` (:1253) always gets two strings. |
| STATIC-FALSE-POS | static-check | No false positives for blockified children, mutually exclusive branches, and custom layer names. | tested | 28 hand-picked cases: 4 flex/grid parents × 5 sizing utilities on `<span>`, 5 exclusive pairs in a ternary, 3 layer names. These classes are unbounded. |
| SUPPRESS-SCOPE | static-check | `data-kiku-ignore` suppresses only its own element. | deductive + tested | Read only through the element's own `hasAttr` (static-check.ts:541, :1161) and not passed to children. Two cases. |

### Autofix (`kiku check --fix`)

| Id | Module · function | Invariant | Verdict | Evidence / counterexample |
|---|---|---|---|---|
| AUTOFIX-TOUCH | autofix · `applyStaticFixes` | Only reported lines of reported files change. | exhaustive + tested + deductive | 0 of 144 configurations in the finite domain (3 surfaces × 4 inks, two elements on one line, squared); 25 generated files in the test. The file is written only when `modifiedFile` (autofix.ts:145-149), which is set only when a diagnostic's own line changed (:89, :132-134). Mutant (touches every file) rejected. |
| AUTOFIX-MONO | autofix | A fix round never increases the diagnostic count. | tested | Fixed in Round 4: `applyStaticFixes` scopes replacements to the diagnostic's own element class attribute and exact token boundaries; verified on the prior 2-element same-line counterexample (`tests/invariants-tooling.test.ts`). |
| AUTOFIX-IDEMP | autofix | After one fix round nothing fixable remains. | tested | Fixed in Round 4: element-scoped replacements plus single-pass conflict-group convergence (`flex block grid` -> `grid`); verified on both the prior contrast counterexample and 3-way conflict regression (`tests/invariants-tooling.test.ts`, `tests/r4-adapters-lsp-importer.test.ts`). |
| AUTOFIX-REPARSE | autofix | Fixed output parses. | tested | Fixed in Round 4: `CONFLICTING_UTILITY` edits stay inside the element's class attribute string so surrounding identifiers like `const flex = ...` are never rewritten (`tests/invariants-tooling.test.ts`). |

### Template parser

| Id | Module · function | Invariant | Verdict | Evidence / counterexample |
|---|---|---|---|---|
| TPL-NONELEMENT | template-parser | Text `<3` is not an element. | tested | Fixed: opening/closing tag names must begin with an ASCII letter `[a-zA-Z]`; 0/300 mis-parses in hazard audit (`tests/invariants-tooling.test.ts`, `scripts/audit/invariants-tooling.ts`). |
| TPL-SCRIPT-COMMENT | template-parser · `preprocessTemplate` | `<!--` inside a `<script>` string does not hide the following markup. | tested | Fixed: single left-to-right alternation masks `<script>`/`<style>` and HTML comments in encounter order (`tests/invariants-tooling.test.ts`). |

### LSP

| Id | Module · function | Invariant | Verdict | Evidence / counterexample |
|---|---|---|---|---|
| LSP-FRAMING | lsp · `createLspStreamParser` | Any chunking of encoded frames, plus zero-length frames, decodes to the same messages. | deductive + tested | 400 runs, seed `0x15b`, strings with multi-byte, astral, lone surrogates, quotes and embedded headers. Mutant rejected. |
| LSP-HEADER | lsp · `createLspStreamParser` | A header named `X-Content-Length` does not override `Content-Length`. | tested | Fixed: header regex anchored to header line start `(?:^|\r?\n)content-length` (`tests/invariants-tooling.test.ts`). |
| LSP-UTF16 | lsp · `toLspDiagnostic` | Diagnostic ranges index the line in UTF-16 code units. | tested | 60 documents with astral, kana, tab and ASCII padding, seed `0x16`; also asserts a UTF-8 byte offset would be wrong. |
| LSP-TOKEN-RANGE | lsp · `findTokenSpan` | A diagnostic range covers a whole class token. | tested | Fixed: `findTokenSpan` matches whole class-token boundaries first and expands variant-prefixed tokens to the full token (`tests/invariants-tooling.test.ts`). |
| LSP-ID | lsp · `handleLspMessage` | Every request gets a reply carrying its id. | tested + deductive | 200 requests over 7 methods and malformed params, seed `0x1d`. Mutant (drops ids) rejected. |
| LSP-NEVER-THROW | lsp · `handleLspMessage` | `handleLspMessage` resolves for a malformed `codeAction` range. | tested | Fixed in Round 4: malformed `range` values (e.g. `range: 5`) are validated safely and resolve cleanly instead of throwing (`tests/invariants-tooling.test.ts`). |
| LSP-PROTO-HOVER | lsp · hover | Hover on a word that is an `Object.prototype` name resolves. | tested | Fixed in Round 4: `contract.roles` lookup checks `Object.hasOwn`, so all 12 `Object.prototype` names including `constructor` resolve cleanly (`tests/invariants-tooling.test.ts`). |

### MCP and CLI

| Id | Module · function | Invariant | Verdict | Evidence / counterexample |
|---|---|---|---|---|
| MCP-ID | mcp · `handleMcpRequest` | Each well-formed request is answered with its id. | tested | 150 requests over 6 methods, seed `0x3c9`. Mutant rejected. |
| MCP-NEVER-THROW-NULL | mcp · `handleMcpRequest` | A null request is answered, not thrown. | tested | Fixed: non-object requests return JSON-RPC `-32600 Invalid Request` (`tests/invariants-tooling.test.ts`). |
| MCP-NEVER-THROW-URI | mcp · `handleMcpRequest` | A `uri` whose `toString` is not callable keeps the request id. | tested | Fixed: `safeParamString` validates `uri`/`name` inside `try/catch` and returns `-32602` preserving `id` (`tests/invariants-tooling.test.ts`). |
| MCP-NOTIFY | mcp · `handleMcpRequest` | A notification (no id) gets no response (JSON-RPC 2.0 §4.1). | tested | Fixed: requests without `id` return `undefined` and stdio skips writing (`tests/invariants-tooling.test.ts`). |
| MCP-SERVE | cli · `mcp` | `kiku mcp` answers a request on stdin. | tested (fixed in v2.0.0) | Previously exited 0 with empty stdout because `startMcpStdioServer` resolved on listener attach. Fixed in v2.0.0: waits for stdin EOF and flushes stdout before exiting. |
| CLI-EXIT-PROTO | cli · `runCli` | Every `Object.prototype` name as a command returns 2. | exhaustive + deductive | 12 names. `runCli` dispatches with an if-chain of string compares (cli.ts:189-1031). |
| CLI-EXIT-UNKNOWN | cli · `runCli` | Random unknown command names return 2. | tested | 50 names, seed `0xc11`. |
| HARNESS-LOOP-GUARD | harness · `evaluateAgentHook` | Stop hooks with `stop_hook_active: true`, Cursor non-completed status (including missing/`null`), or `loop_count >= maxLoops` always return `{}` immediately. | tested | Verified across Claude, Cursor, and Codex even on broken workspaces (`tests/harness.test.ts`); loop-guard mutant rejected. |
| HARNESS-LOOPBACK-URL | harness · `validateLoopbackHarnessUrl` / `oracle` `loopbackOnly` | Only clean `http(s)` URLs on `localhost`, `127.0.0.1`, or `[::1]` without credentials, fragments, or shell metacharacters are accepted, and `stop --url` enforces context-wide HTTP(S)/WebSocket/popup loopback boundaries across Chromium and Firefox while updating document URLs across same-loopback 30x redirects. | tested | Verified against SSRF hosts, credentials, fragments, `%`/shell metacharacters, `window.open()`/`target="_blank"`/WebSocket `localhost.` leaks (including 3× Firefox popup stress checks), `localhost.` 302 hops, and relative `<script src="ui.js">` resolution after same-loopback 302 (`tests/harness.test.ts`); permissive URL mutant rejected. |
| HARNESS-MERGE-IDEMP | harness · `writeHarnessFiles` / `planHarnessFiles` | Installing hooks validates all targets and nested hook entries before writing, preserves unrelated settings, file permissions, custom/chained hooks, separates incompatible mixed matchers, deduplicates managed kiku entries (including quoted multi-query `&` URLs), refuses symlinks/hardlinks, and fails closed on invalid configs unless `--force`. | tested | Verified across `.claude/settings.json`, `.cursor/hooks.json`, and `.codex/hooks.json`, including `0600` mode preservation, `hooks: [null]` / `command: 42` preflight rejection, incompatible `matcher` separation, and quoted `?x=1&y=2` idempotency (`tests/harness.test.ts`). |
| HARNESS-CONTAINMENT | harness · `evaluateAgentHook` / `resolveProjectSources` / `collectSources` / `contract` / `cli` | `post-edit` (excluding non-patch shell heredocs) and `stop` restrict file discovery, directory traversal before `readdirSync`, CSS auto-discovery and local `@import`s, `kiku.contract.*`, contract `extends`, and resolved local TS/CJS contract imports (Node, Bun, and static CJS `require` graph including extensionless `.js`/`.cjs` before reading target files) to canonical workspace roots; isolate all contract stdout output (including `console.*`, Bun variadic `console.write`, dynamic `import(spec)`, `node_modules` ESM `node:console`/`console`, `console[Symbol.asyncIterator]`, `console._stdout`/`_stderr`, `console.Console`, `process.stdout.write`/`end`, `fs.writeSync(1, ...)`, `stdio: "inherit"` child processes, and delayed timers) to stderr on both Node and Bun via a unified authenticated IPC worker piping child FD 1 to parent stderr governed by a shared process-wide coordinator (`Symbol.for("kiku.hookCoordinator.v1")`: preserving `--no-env-file` on Bun, zero parent global mutation, backpressure-bounded stderr forwarding with ref-counted `error` protection until all in-flight writes settle including deferred `EPIPE` detach, shared single-set `newListener` + synchronous `process.emit` signal forwarding preventing concurrent loops and sync `prependOnceListener` races, two-way `ack` handshake, unref'd parent-PID watchdog closing post-ACK orphans, abnormal-disconnect self-termination, and fail-closed early-exit handling); emit single-line stdout JSON; and never write `.kiku/manifest.json`. Note: this is loader/discovery containment, not an OS/VM sandbox for arbitrary code written inside an in-workspace contract. | tested | Verified across `apply_patch` vs `shell` heredocs, symlinked `--target`/`src`/`src/assets` (0 `readdirSync` calls outside root via Node `fs` instrumentation), `kiku.contract.json` `extends` traversal/symlink refusal, local TS/CJS (explicit `.cjs`, extensionless `.js`, symlinked) import escapes (exit 2 and 0 side effects in Node & Bun; 0 external `readFileSync` calls verified via Node `fs` instrumentation), delayed-timer noisy contracts (`console.log`/`count`/`group`/`dirxml`, dynamic `import(id)`, `node_modules` ESM `node:console`, variadic Bun `console.write`, `console[Symbol.asyncIterator]`/`_stdout`/`_stderr`, `new console.Console(...)`, `process.stdout.write`/`end`, `fs.writeSync(1, ...)`, and `stdio: "inherit"` subprocesses in Node & Bun TS/dist), `--no-env-file` `.env` isolation, pre-ACK and post-ACK `SIGTERM`/`SIGKILL` orphan prevention (`KIKU_HOOK_PPID` cleared before contract execution), single-fire late-registered `on()`, `prependOnceListener()`, and synchronous `process.emit("SIGINT")` forwarding, concurrent `Promise.all([runCli, runCli])` without `newListener` loops, 4 MiB backpressure-bounded stderr forwarding (`backpressureCount >= 1`), immediate and 250ms-delayed closed `stderr` pipe (`EPIPE`, including 64 KiB/128 KiB + Cursor `stderrNote`) across Node & Bun, forged IPC/`--internal-hook-worker`/`process.exit(0)` fail-closed checks on Node & Bun, non-writable `console.table` (configurable & non-configurable) zero-mutation and listener/`process.emit` cleanup on Node & Bun, malformed/oversize stdin, and static+live probes (`tests/harness.test.ts`). |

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
| WALK-AGREE | cli vs the other five | `kiku check` scans the same files as the build plugins. Reference: the plugins' file set. | tested | Fixed: `cli.ts` and `compile-project.ts` skip `dist` via `collectSources`, matching all plugins (`tests/invariants-tooling.test.ts`, `scripts/audit/invariants-tooling.ts`). |
| WATCH-SELF-TRIGGER | watch · `watchKikuProject` | Writing the output does not trigger another rebuild. | tested (audit only) | Fixed: `watch.ts` filters canonical `absOutCss` and `absOutDts` paths before scheduling; darwin probe shows 1–2 rebuilds (no loop) for inside-target, outside-target, and `.kiku/` outputs. |
| WATCH-DEFAULT-OUT | watch | With the default `.kiku/` output, one edit gives one rebuild. | tested (audit only) | darwin: 1 rebuild after one source edit. |

### Report, playground, lift, typegen, bundle, plugins

| Id | Module · function | Invariant | Verdict | Evidence / counterexample |
|---|---|---|---|---|
| REPORT-XSS | report-html · `generateAuditReportHtml` | Hostile diagnostic strings and titles never create markup in text and attribute contexts. | tested + deductive | 80 reports with 6 hostile payloads, seed `0x55`. Mutant rejected. |
| REPORT-XSS-STYLE | report-html | A contract role name cannot close `<style>` and inject a script. | tested | The inline CSS encoder replaces the opening angle bracket of case-insensitive style end tags with a CSS escape before HTML interpolation. |
| PLAYGROUND-XSS-STYLE | playground · `generatePlaygroundHtml` | A contract role name cannot close the playground style block. | tested | Uses the same inline CSS encoder as the report. |
| LIFT-IDEMP | lift · `liftSourceFiles` | A second lift promotes nothing, and the output parses. | tested + deductive | 40 buttons, seed `0x11f7`. Only string-literal className values are promoted and the replacement is a JSX expression. |
| LIFT-REPARSE | lift | Lifted output parses when a variant key is not an identifier. | tested | Fixed: non-identifier variant keys are serialized with `JSON.stringify` (`tests/invariants-tooling.test.ts`). |
| LIFT-DIRECTIVE | lift | `"use client"` stays the first statement. | tested | Fixed: `import { kiku }` is inserted after leading directive prologues (`tests/invariants-tooling.test.ts`). |
| LIFT-CLASSSET | lift | Lifting preserves the element's rendered utility set. | tested | Fixed: `liftSourceFiles` promotes only when all classes in `recipe.base` are present on the element (`tests/invariants-tooling.test.ts`). |
| LIFT-PROTO | lift | `liftSourceFiles` does not throw on `data-role="<prototype name>"`. | exhaustive | Fixed: `Object.hasOwn(options.contract.roles, roleCandidate)` guards all 12 `Object.prototype` names (`tests/invariants-tooling.test.ts`). |
| TYPEGEN-PARSE | typegen · `generateContractDts` | The generated `.d.ts` parses for hostile role, variant and option names. | tested + deductive | 8 hostile names. Every name goes through `JSON.stringify`. Mutant rejected. |
| BUNDLE-SRI | bundle · `generateStandaloneBundle` | Every written file matches its integrity hash and byte count. | tested + deductive | Integrity and size come from `Buffer.from(content, "utf8")`. Tampered file rejected. |
| PLUGIN-AGREE | esbuild, postcss, next | With the backend fixed, the three emit the same CSS for the same project. | tested | One project with `.tsx` and `.vue`, `kiku-native`, tree-shaken. |
| PLUGIN-SAME-CSS | vite-plugin | Vite emits the same CSS whatever order modules are transformed in. | tested | Fixed: deterministic project scanning emits identical CSS regardless of module transform order (`tests/invariants-tooling.test.ts`). |
| PLUGIN-DEFAULTS | vite vs esbuild | With default options Vite and esbuild emit the same CSS. | tested | Fixed: `kikuVitePlugin` defaults to `"kiku-native"` matching esbuild, PostCSS, and Next (`tests/invariants-tooling.test.ts`). |

### `Object.prototype` names on plain-object lookups

Each row is exhaustive over `Object.getOwnPropertyNames(Object.prototype)`, 12 names in Bun (PROTO-DOMAIN asserts the size).

| Id | Module · function | Invariant | Verdict | Evidence / counterexample |
|---|---|---|---|---|
| PROTO-DOMAIN | test harness | The domain has 12 names. | exhaustive | `toString`, `toLocaleString`, `valueOf`, `hasOwnProperty`, `propertyIsEnumerable`, `isPrototypeOf`, four legacy accessors, `__proto__`, `constructor`. |
| STATIC-PROTO-ROLE | static-check | `runStaticCheck` does not throw on `data-role="<name>"`. | exhaustive | Fixed: `Object.hasOwn(contract.interactions, ...)` and `Object.hasOwn(spec.slots, ...)` guard all 12 names (`tests/invariants-tooling.test.ts`). |
| STATIC-PROTO-KIKU | static-check | `runStaticCheck` does not throw on `kiku("<name>")`. | exhaustive | Fixed: `Object.hasOwn(contract.roles, roleCall.role)` guards all 12 names (`tests/invariants-tooling.test.ts`). |
| STATIC-PROTO-TAG | static-check | `runStaticCheck` does not throw on a lowercase prototype-named tag. | exhaustive + deductive | The tag reaches only string compares, a Set and two Maps, never a plain-object lookup. |
| ANALYZE-PROTO-CLASS | analyze · `analyzeProject` | No throw on `className="k-<name>"`. | exhaustive + deductive | Class tokens match roles through `Object.keys`. |
| ANALYZE-PROTO-KIKU | analyze · `analyzeProject` | No throw on `kiku("<name>")`. | exhaustive | Fixed: `recordRoleRecipe` checks `Object.hasOwn(contract.roles, roleName)` across all 12 names (`tests/invariants-tooling.test.ts`). |

## Counterexamples ranked by user impact

All 17 ranked tooling counterexample groups have been fixed and converted to permanent regression tests in `tests/invariants-tooling.test.ts`:

1. ~~AUTOFIX-REPARSE, AUTOFIX-MONO, AUTOFIX-IDEMP~~ Fixed.
2. ~~MCP-SERVE, MCP-NOTIFY, MCP-NEVER-THROW-NULL, MCP-NEVER-THROW-URI~~ Fixed.
3. ~~WALK-DANGLING, WALK-CYCLE, WALK-AGREE~~ Fixed.
4. ~~LIFT-REPARSE, LIFT-DIRECTIVE, LIFT-CLASSSET, LIFT-PROTO~~ Fixed.
5. ~~REPORT-XSS-STYLE, PLAYGROUND-XSS-STYLE~~ Fixed.
6. ~~STATIC-ATTR-JSX, STATIC-TARGET-IDS, STATIC-PROTO-ROLE, STATIC-PROTO-KIKU, ANALYZE-PROTO-KIKU~~ Fixed.
7. ~~WATCH-SELF-TRIGGER~~ Fixed.
8. ~~PLUGIN-SAME-CSS, PLUGIN-DEFAULTS~~ Fixed.
9. ~~FMT-BACKSLASH, FMT-TPL-ATTR~~ Fixed.
10. ~~TPL-SCRIPT-COMMENT, TPL-NONELEMENT~~ Fixed.
11. ~~LSP-HEADER, LSP-TOKEN-RANGE, LSP-NEVER-THROW, LSP-PROTO-HOVER~~ Fixed.
12. ~~LINECOL, LINECOL-STATIC, LINECOL-COMPILER, LINECOL-LSP-CR, LINECOL-LSP-LS, LINECOL-TEMPLATE-CR~~ Fixed.

## Not settled

- The ternary `style={{ display: c ? "block" : "none" }}`. The static check takes the first branch (`extractStringValues(...)[0]`, static-check.ts:62-70, used at :1411). There is no specification of whether a conditional display should be treated as unknown, so there is no invariant to test. The earlier test only compared two implementations and was removed.
- Duplicate listing under a symlink cycle in the PostCSS and esbuild walkers. It follows from the code, but neither entry point reports a file count, and the walkers are not exported, so it is not observed.
- WATCH-SELF-TRIGGER on Linux. `fs.watch` is recursive only on darwin and win32 (watch.ts:160), and the probe ran on darwin only.
- The LINECOL rows for U+2028, STATIC-ATTR-JSX and WALK-AGREE depend on a chosen reference (the LSP line convention, every JSX element TypeScript sees, the plugins' file set). A maintainer may decide that `tsc` numbering, children-only checking, or scanning `dist/` is intended. The tests then document behaviour rather than a defect.
- LSP-FRAMING is deductive only for frames that `encodeLspMessage` writes. Frames from other clients with extra headers are covered only by LSP-HEADER.
- AUTOFIX-TOUCH and AUTOFIX-REPARSE are exhaustive only on the 144-configuration domain; outside it they are tested on 25 generated files.

## Rerun

```sh
bun test tests/invariants-tooling.test.ts                       # 72 tests, 0 open counterexamples
KIKU_INV_SHOW=1 bun test tests/invariants-tooling.test.ts       # runs all 72 tests as plain checks (0 fail)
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
