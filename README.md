# kiku (規矩)

[日本語](README.ja.md)

A contract-driven UI CSS compiler and live state oracle built to replace Tailwind utility soup, runtime `tailwind-merge` workarounds, and blind screenshot debugging.

`kiku` ingests `DESIGN.md` and Tailwind CSS v4 `@theme` stylesheets into a single compiled contract, compiles orthogonal 7-layer CSS, folds typed `kiku()` calls at build time, and runs a zero-test Playwright state-crawl oracle against live DOM geometry, focus traps, keyboard navigation, and anti-slop structural budgets.

## Why kiku

- **v2.0.0.** Install `@sakimyto/kiku` and keep using the `kiku` CLI. This release improves late-widget detection and distinguishes incomplete verification from a pass. The CLI, editor integrations, SARIF, and standalone bundles now report the same version.
- **v1.1.0 Production Hardening (Battle-Tested on 336-File React 19 / Vite 7 / Tailwind v4 / Cloudflare Workers App).** Full CSS Color Level 4 `hsl()`/`hsla()` and Chromium `oklch()`/`color(srgb ...)` contrast decoding, dark-default (`:root` dark + `html.light`/`.light` + `light:` variant) end-to-end support, local CSS `@import` + `@theme static`/`reference` + custom `--text-*` type-scale parsing, CSS Display Level 3 flex/grid/`line-clamp-*`/absolute blockification, `TemplateExpression`/`cn()`/`buttonVariants()` AST extraction, clipped `Range` overlap checks, and intrinsic-only React 19 `data-kiku-src` instrumentation.
- **v1.0.0 Stable CSS Platform (`@property`, Fluid `clamp()`, CDN Bundle + SRI, Tailwind v3 AST Import, 12 Elements / 14 Primitives).** Emit top-level typed `@property` color registrations (`--typed-properties`) for smooth CSS color transitions, responsive fluid `clamp()` typography/spacing (`text-fluid-sm`..`4xl`, `p-fluid`, `gap-fluid`), `backdrop:` / `popover-open:` / `supports-[...]:`, and `overscroll-*` / `touch-*` / `content-auto` / `field-sizing-content` / `interpolate-size`. Generate drop-in static/CDN bundles with SHA-256 SRI hashes (`kiku bundle`), migrate legacy Tailwind v3 `tailwind.config.{js,ts}` files safely via AST without executing code (`kiku import tailwind.config.ts`), and ship 12 Light-DOM Web Components (`<kiku-combobox>`, `<kiku-alert-dialog>`, plus 10 core widgets).
- **Tree-Shaken Layer-2 CSS, `gzipBytes` Budgets, `@sakimyto/kiku/esbuild`, & Custom Element JSX Types.** `emitContractCss(..., { treeShake: true, usedUtilities, usedElements })` drops unused roles and built-in Layer-2 widget CSS while keeping transitive runtime dependencies (such as `.k-button` inside `<kiku-dialog>`), and reports native `gzipBytes` telemetry with enforceable `--max-gzip-bytes` budgets in `kiku analyze`. Bundle with zero external deps via `@sakimyto/kiku/esbuild` (`virtual:kiku.css` across `esbuild` / `Bun.build` / `tsup`), and emit typed `<kiku-*>` `JSX.IntrinsicElements` directly in `kiku typegen` (`--no-jsx` opt-out).
- **Bidirectional Design-Tool Token Import (`kiku import`), HTML Audit Report (`--report-html`), & Strict Gate (`kiku doctor --strict`).** Round-trip Figma Variables JSON (`parseFigmaVariablesJson` / `figmaVariablesPath`), W3C DTCG JSON, `:root`/dark CSS variables, or Tailwind v4 `@theme` directly into `kiku.contract.json` + `DESIGN.md` + `theme.css` via `kiku import`. Export offline, XSS-escaped audit dashboards via `--report-html <path>` on `check`/`verify`/`audit` (self-verified by `kiku verify`), and gate releases with `kiku doctor [target] --strict`.
- **Mathematical OKLCH Accessible Palette Generator (`kiku palette`, `kiku init --brand`).** Generate full `light`, `dark`, and optional WCAG AAA `high-contrast` token palettes from any single CSS brand seed (`#hex` or `oklch(...)`). Binary search over OKLCH lightness with automatic sRGB gamut chroma decay guarantees every semantic surface/ink/accent/danger/success pairing passes `auditContractMatrix` and `kiku doctor`.
- **Deterministic 7-Layer Class Formatter (`kiku fmt` + LSP `textDocument/formatting`).** Deduplicate and canonically order TSX `className`, `kiku()` extra classes, and static `.html`/`.astro`/`.svelte`/`.vue` `class="..."` attributes (`role -> layout -> position/layer -> sizing/spacing -> surface/border -> typography -> motion -> variants -> unsafe-*`) without touching framework `{...}` expressions (`--check` in CI or `--write` locally / on editor format).
- **Zero-Dep IDE Language Server (`kiku lsp`), Theme Switcher (`@sakimyto/kiku/theme`), & Multi-Route/CI Governance.** Run `npx @sakimyto/kiku lsp` for live unsaved-buffer diagnostics, contract role/variant/token completions, interactive WCAG contrast ratio hover tables, `quickfix` edits, and formatting. Switch themes with zero dark-mode FOUC via SSR-safe `createThemeController()` and `<600`-byte `getThemeInitScript()`, verify multiple routes in one warm browser (`kiku verify <url> --routes /,/settings` with JSON/pretty/SARIF), and gate PR builds on enforceable `kiku analyze` budgets (`--max-css-bytes`, `--min-adoption`, `--max-unused-tokens`).
- **Modern Native CSS & Design Tool Exporters (`css-vars`, `figma-variables`).** `kiku-native` emits automatic `color-scheme: light/dark` declarations, `color-mix(in oklab, ...)` `/0..100` opacity modifiers, named container queries (`@container/sidebar` + `@md/sidebar:`), View Transitions (`view-transition-[...]`), SVG/caret/decoration contract colors (`fill-ink-*`, `stroke-border-*`, `caret-surface-*`, `decoration-*`), contract-only gradients (`bg-gradient-to-*`, `from|via|to-surface-*`), `before:`/`after:`/`selection:`/`aria-current:`/`hover-device:`/`group-focus-within:`/`peer-checked:`, scrollbar/list utilities, and tree-shaken `@keyframes kiku-spin`/`kiku-pulse` outside `@scope`. `kiku export` outputs DTCG (`dtcg`), CSS variables only (`css-vars`), Figma Variables JSON (`figma-variables`), standalone scoped CSS (`css`), Tailwind v4 (`tailwind-v4`), JSON IR (`json`), or typed `as const` TypeScript (`ts`).
- **Zero-Framework Web Components (`@sakimyto/kiku/elements`, 12 elements) & Global CSS Platform.** Call `defineKikuElements()` (SSR-safe no-op in Node.js) or drop in `KIKU_ELEMENTS_RUNTIME_SCRIPT` / `kiku bundle` for Light-DOM `<kiku-dialog>`, `<kiku-alert-dialog>`, `<kiku-popover>`, `<kiku-tabs>`, `<kiku-menu>`, `<kiku-accordion>`, `<kiku-toast>`, `<kiku-switch>`, `<kiku-tooltip>`, `<kiku-drawer>`, `<kiku-select>`, and `<kiku-combobox>` styled by `@layer kiku.role.base` + `kiku.state` out of the box across HTML, Astro, Vue, Svelte, HTMX, and React. `kiku-native` also compiles RTL/i18n logical properties, CSS Subgrid, scroll snap, `has-[...]`, `2xl:`, and `@media (forced-colors: active)` defaults.
- **Enterprise Contract Inheritance (`extends`), `kiku.contract.json`, & JSON Schema.** Extend curated presets (`"minimal" | "editorial" | "industrial"`), shared repo `.json`/`.ts` files, or layered base contracts with cycle protection, and validate configs in IDEs via Draft 2020-12 JSON Schema (`kiku schema --kind contract|dtcg`). `RoleRecipe` supports zero-runtime `defaultVariants` and `compoundVariants` across AST folding, `createKiku()`, `@layer kiku.role.variant` CSS, `kiku check`, `kiku doctor`, and `kiku diff`.
- **Contract Diff Governance (`kiku diff`), Bundle Analytics (`kiku analyze`), & AI Coding Rules (`--ai`).** Detect breaking token removals, layer reorderings, and theme contrast regressions in PR CI (`kiku diff <before> <after> --fail-on-breaking`), measure `kiku()` role adoption %, unused contract tokens, and 7-layer CSS byte budgets (`kiku analyze src --format pretty`), and generate `AGENTS.md`, `CLAUDE.md`, `.cursor/rules/kiku.mdc`, or `.github/copilot-instructions.md` (`kiku init --ai`, `kiku context --format cursor`, MCP `kiku://contract/rules`).
- **Universal Core CSS, W3C DTCG (`tokens.json`), & multi-theme engine.** Runs natively on both Node.js (`>=20`) and Bun from compiled ESM `dist/` + `.d.ts` builds (41 JavaScript files and 41 declarations in `dist/`, 87 files in the npm tarball, no declaration maps). Static compilation, linting, `import`, `bundle`, `palette`, `fmt`, `lsp`, `theme`, `schema`, `typegen`, `doctor`, `diff`, `analyze`, `report-html`, `playground`, `lift`, `primitives`, `elements`, and bundler plugins (`vite`, `esbuild`, `postcss`, `next`) require zero browser runtime dependencies (`playwright-core` is an optional lazy-loaded peer for `./oracle` / `verify`).
- **Offline interactive playground, WCAG presets & GitHub SARIF CI.** Generate a zero-server HTML contrast-matrix and primitive playground with `kiku playground` (verified by `kiku verify` at `0` errors / `0` warnings across desktop, mobile, and dark mode), scaffold AA-verified presets with `kiku init --preset minimal|editorial|industrial --ci --mcp --ai`, and run full diagnostics with `kiku doctor`.
- **Orthogonal 7-layer cascade (`@layer kiku.*`).** Visual role styles (`kiku.role.base`, `kiku.role.variant`) and layout utilities (`kiku.layout`) own disjoint CSS properties. Contract Lock rejects property overrides at compile time so `tailwind-merge` and `cva` boilerplate disappear.
- **Two-mode compilation, strict typed `createKiku()`, and production CSS compiler.** Static literal `kiku("button", { variant: "primary", size: "md" }, "w-full")` calls fold to constant class strings (`0` runtime bytes), while `createKiku(contract)` + `kiku typegen` reject invalid roles and variant values at TypeScript compile time. `kiku-native` emits standalone CSS (`--minify` supported) with Grid (`grid-cols-[...]`, `grid-rows-*`), Container Queries (`@container`/`@md:`), `@starting-style` (`starting:`), `dark:`, `space-y-*`/`divide-y`, fractional sizing (`w-1/2`, `h-dvh`), safe arbitrary geometry (`w-[calc(...)]`), `peer-focus:`, `group-hover:`, `focus-within:`, `first:`/`last:`/`even:`/`odd:`, `line-clamp-*`, `backdrop-blur-*`, and multi-pseudo selectors while blocking arbitrary colors (`bg-[#...]`) and raw `z-[...]`.
- **Universal multi-framework template scanning & CI output (`SARIF` + `--fix`).** Scans `.tsx`, `.jsx`, `.html`, `.htm`, `.astro`, `.svelte`, and `.vue` templates with parent-child contrast, layout, and anti-hack checks, outputs `--format json|pretty|sarif` (SARIF 2.1.0), and provides safe single-line autofixes (`kiku check --fix`).
- **Migration codemod (`kiku lift`).** Extracts `cva()` variant recipes into typed `kiku.contract.ts` definitions and promotes verbose button/input class strings into compact `kiku()` calls (`72.7%` class-token reduction on migration fixtures).
- **14 contract-baked primitives & HTML/React adapters (`@sakimyto/kiku/primitives`).** Framework-agnostic primitives (`buttonAttrs`, `fieldAttrs`, `dialogAttrs`, `alertDialogAttrs`, `popoverAttrs`, `tabsAttrs`, `menuAttrs`, `accordionAttrs`, `toastAttrs`, `switchAttrs`, `tooltipAttrs`, `drawerAttrs`, `selectAttrs`, `comboboxAttrs`), DOM helpers (`toHtmlAttrs`, `toReactProps`), and `KIKU_PRIMITIVES_RUNTIME_SCRIPT` for Escape restore, focus trapping, switch toggles, drawer slide-overs, live combobox filtering, alert dialog confirmation, and listbox/menu arrow navigation without Radix or Tailwind dependencies.
- **Zero-test live state oracle (`kiku verify`).** Discovers interactive triggers across Base UI, Radix UI, Ark/Zag, and native `<dialog>` / `[popover]` / `[commandfor]` elements, probes open/close/Tab/Arrow/Escape transitions across desktop and mobile viewports, and detects clipping, overlap, occlusion, focus leaks, and contrast failures without writing E2E scripts or reading screenshots.
- **AI convergence & anti-hack guards.** Returns compact (`<= 2,000` token) JSON reports with OKLCH contract token fix suggestions, run-over-run `delta` diffs (`fixed`, `remaining`, `newlyIntroduced`), an MCP resource (`kiku://contract/compact`, `150` est. tokens), and `ANTI_HACK_REGRESSION` checks that catch deleted widgets or added ignore attributes.
- **Built-in AI slop guardrails.** Opt-in `aesthetics` budgets enforce surface nesting depth (`<= 2`), primary CTA count per viewport (`<= 2`), heading-to-body ratio (`>= 1.25`), and prose measure (`<= 75ch`).

## Quick Start

For an existing project (Node.js 20+):

```bash
npm install @sakimyto/kiku
npx @sakimyto/kiku --version
```

To work from a source checkout:

```bash
bun install
bun run build
bun run typecheck
bun test
bun run bench
bun run bench:repair
```

## CLI Commands

```bash
# Run via Bun or compiled Node.js dist/cli.js
node dist/cli.js --help
node dist/cli.js --version

# Initialize curated preset OR generate AA/AAA OKLCH palette from any brand color
node dist/cli.js init --preset editorial --ci --mcp --ai
node dist/cli.js init --brand "#2563eb" --high-contrast --ai
node dist/cli.js palette "#2563eb" --high-contrast --format figma-variables

# Deterministically format TSX & template class order (or gate CI with --check)
node dist/cli.js fmt src --write
node dist/cli.js fmt src --check

# Import existing Figma Variables, W3C DTCG, CSS variables, Tailwind v4 @theme, or Tailwind v3 tailwind.config.*
node dist/cli.js import figma-variables.json --out-dir ./imported --write
node dist/cli.js import tailwind.config.ts --out-dir ./migrated --write

# Build a zero-bundler CDN / static-host bundle (CSS, minified CSS, runtime JS, zero-FOUC init, SRI manifest)
node dist/cli.js bundle --typed-properties --out-dir dist/kiku

# Run environment, WCAG AA contrast matrix, typegen freshness, and strict readiness gate
node dist/cli.js doctor src --strict

# Analyze role adoption %, unused contract tokens, 7-layer CSS + gzip byte breakdown, and enforce CI budgets
node dist/cli.js analyze src --tree-shake --format pretty --max-gzip-bytes 8000 --min-adoption 70

# Compare two contract versions and fail CI on breaking removals, layer shifts, or contrast regressions
node dist/cli.js diff ./v1 ./v2 --fail-on-breaking --format pretty

# Generate offline playground, Draft 2020-12 JSON Schema, and export tokens (DTCG | Figma | CSS Vars | Tailwind v4 | TS | Scoped CSS)
node dist/cli.js playground --out .kiku/playground.html
node dist/cli.js schema --kind contract --out .kiku/contract.schema.json
node dist/cli.js export --format dtcg --out tokens.json
node dist/cli.js export --format figma-variables --out figma-variables.json
node dist/cli.js export --format css-vars --out .kiku/tokens.css
node dist/cli.js export --format tailwind-v4 --out theme.css
node dist/cli.js export --format ts --out tokens.ts
node dist/cli.js export --format css --scope ".kiku-app" --out .kiku/scoped.css

# Print compact <=300-token contract summary, AI rules (--format cursor|claude|agents|copilot), or .d.ts types
node dist/cli.js context --design fixtures/DESIGN.md --theme fixtures/theme.css --contract fixtures/kiku.contract.ts
node dist/cli.js context --format cursor
node dist/cli.js typegen --out .kiku/kiku.d.ts

# Run static checks across .tsx/.jsx/.html/.astro/.svelte/.vue with pretty/SARIF output or --fix
node dist/cli.js check fixtures/broken-app/SettingsPage.tsx --format pretty
node dist/cli.js check src --format sarif > kiku.sarif
node dist/cli.js check src --fix

# Fold static kiku() calls and emit tree-shaken 7-layer CSS (--minify, --tree-shake, --watch)
node dist/cli.js compile fixtures/clean-app/CleanPage.tsx --backend kiku-native --tree-shake --minify --out .kiku/kiku.css
node dist/cli.js compile src --backend kiku-native --watch --out .kiku/kiku.css

# Extract cva() recipes and lift verbose Tailwind class strings to kiku()
node dist/cli.js lift src --write

# Run zero-test runtime state-crawl oracle (with offline HTML audit report) across single or multiple routes
node dist/cli.js verify http://localhost:3000 --routes /,/settings --viewports 1280x800,375x812 --report-html .kiku/verify-report.html
node dist/cli.js audit src --url http://localhost:3000/settings --report-html .kiku/audit-report.html

# Start zero-dependency stdio Language Server Protocol (LSP) or MCP server
node dist/cli.js lsp
node dist/cli.js mcp

# Build the zero-Tailwind interactive showcase app using kiku-native + @sakimyto/kiku/primitives
bun run examples/showcase-app/build-showcase.ts
```

`kiku verify` (including `--routes`) and `kiku audit` return `0` for a complete check with no errors, `1` for confirmed errors, `2` for invalid usage or an execution error, and `3` for an incomplete check with no confirmed errors. In the oracle JSON, check `partial` on each report alongside `summary.passed`.

## Measured Results

The table records baseline measurements from earlier implementation phases, not v2.0.0 performance guarantees.

| Metric | Measured / Verified Result | Target | Status |
|---|---|---|---|
| Runtime bug detection (`broken-app`) | `13 / 13` classes (`100%`) | `>= 9 / 10` | PASS |
| Static check categories (`SettingsPage.tsx`) | `9` categories (+ alpha contrast, fluid clamp, HTML/Vue/Svelte/Astro, 12 `<kiku-*>`, `compoundVariants`) | Full coverage | PASS |
| False positive rate (`clean-app`) | `0.00%` (`0` errors, `0` warnings) | `< 5%` | PASS |
| Latency gates (`static` / `verify` / `probe` / `table50`) | `0.74ms` static; `279.42ms` verify, `121.78ms` probe, `205.91ms` table50 | `< 200ms` / `< 2,000ms` / `< 500ms` | PASS |
| 50-row table verify (`table50`) | `2` sampled triggers, row-50 clipping caught | `< 2,000ms` | PASS |
| `kiku-native` full CSS size | `15,885 bytes` (`40` role rules including 12 `<kiku-*>` widgets, `13` layout rules; `--tree-shake` cuts single-widget output `>45%`) | Compact | PASS |
| Zero-Tailwind showcase (`@sakimyto/kiku/primitives` + `kiku-native`) | `17,571 bytes` CSS, `5` widgets, `0` errors, `0` warnings | Clean verify | PASS |
| Phase 11 `v1.0.0` (`@property`, fluid clamp, `kiku bundle` + SRI, Tailwind v3 AST import, 12 Elements) | Typed `@property`, fluid `clamp()`, standalone CDN bundle + SHA-256 SRI verified in Chromium (`0` errors), AST-safe `tailwind.config.ts` import, `<kiku-combobox>` + `<kiku-alert-dialog>` verified in Chromium (`0` errors / `0` warnings) | Verified | PASS |
| Phase 10 RC (`treeShake`, `@sakimyto/kiku/esbuild`, JSX types, `import`, `--report-html`, `doctor --strict`) | Layer-2 tree-shaking + `gzipBytes`, `Bun.build` `virtual:kiku.css` folding, `<kiku-*>` JSX `tsc` check, Figma/CSS-vars/Tailwind round-trip, offline HTML audit report self-verified at `0` errors / `0` warnings | Verified | PASS |
| Palette, Formatter & Elements (`phase9`) | AA/AAA OKLCH seed solver, `kiku fmt` + LSP format, Figma/CSS-vars, `<kiku-drawer>` + `<kiku-select>` verified in Chromium (`0` errors) | Verified | PASS |
| LSP, Theme Runtime & Multi-Route Verify (`phase8`) | LSP stdio/quickfix, zero-FOUC `@sakimyto/kiku/theme`, `--routes` SARIF & `analyze` CI budgets verified | Verified | PASS |
| Web Components & `@scope` verify (`@sakimyto/kiku/elements`) | Full Light-DOM widgets + RTL card + `@scope (.kiku-app)` isolation verified in Chromium (`0` errors, `0` warnings) | Clean verify | PASS |
| `kiku lift` class-token reduction | `72.7%` (`11` classes to `3`) | Reduction | PASS |
| Compact MCP contract (`kiku://contract/compact`) | `598 chars` (`150` est. tokens) | `<= 300` tokens | PASS |
| Max oracle payload (`13` violation classes) | `1,922` est. tokens (`7,911` bytes) | `<= 2,000` tokens | PASS |
| Closed-loop repair benchmark (`bench:repair`) | Static `18 -> 14` (`3` autofixes, `0` anti-hack); Runtime `9 -> 0` in `1` repair iteration (`1,378` total tokens, `0` regressions) | Convergent | PASS |
| Mutation safety (`probe-only`) | Initial GraphQL `POST` preserved, probe `POST` blocked | Safe | PASS |
| Anti-hack resistance | `4` static + `3` runtime regressions caught | `0` bypasses | PASS |

Unverified scope for the next step: live npm registry publish (not published yet) and multi-agent LLM head-to-head repair trials on external production apps.

## Docs

- Getting started: [docs/getting-started.md](docs/getting-started.md)
- Migrating from Tailwind CSS + cva + tailwind-merge: [docs/migration-from-tailwind.md](docs/migration-from-tailwind.md)
- Changelog: [CHANGELOG.md](CHANGELOG.md)
- Design specification (Japanese): [docs/concept-and-design.md](docs/concept-and-design.md)
