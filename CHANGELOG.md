# Changelog

## 1.0.0 (Phase 11 — Global Production Release)
- Added typed CSS `@property` registration (`emitContractCss(..., { emitTypedProperties: true })`, `--typed-properties` on `compile`/`export`/`bundle`), fluid `clamp()` responsive typography & spacing (`text-fluid-sm`..`4xl`, `p-fluid`, `px-fluid`, `py-fluid`, `gap-fluid`), next-gen platform utilities (`overscroll-*`, `touch-*`, `isolate`, `content-auto`, `field-sizing-content`, `interpolate-size`), and `backdrop:` / `popover-open:` / `supports-[...]:` variants.
- Added zero-dependency CDN / static-host bundle generator (`src/bundle.ts`, `generateStandaloneBundle`, `kiku bundle`): emits `kiku.css`, `kiku.min.css`, `kiku-theme-init.js` (zero-FOUC), `kiku-runtime.js` (all 12 Light-DOM Web Components + 14 Primitives + `window.kikuTheme`), `kiku.tokens.json`, and `kiku.manifest.json` with SHA-256 Subresource Integrity (SRI) hashes.
- Added AST-safe Tailwind CSS v3 `tailwind.config.{js,ts,mjs}` importer (`parseTailwindV3Config` in `src/importer.ts`, `kiku import tailwind.config.ts --from tailwind-config`): extracts colors, spacing, borderRadius, and `darkMode` statically via TypeScript AST with zero code execution.
- Expanded `kiku/primitives` to 14 primitives (`comboboxAttrs`, `alertDialogAttrs`) and `kiku/elements` to 12 Light-DOM Web Components (`<kiku-combobox>` live filtering + keyboard selection, `<kiku-alert-dialog>` WAI-ARIA backdrop-click immunity + safe Cancel-first focus + Escape restore), fully integrated with `--tree-shake`, `kiku typegen` JSX types, `static-check`, `analyze`, and Chromium `kiku verify`.
- Synchronized MCP, LSP, and SARIF driver version metadata to `1.0.0`.

## 0.9.0 (Phase 10)
- Added dead-code Layer-2 built-in & role tree-shaking (`src/compiler.ts`: declarative `BUILTIN_WIDGET_SPECS` with transitive `alsoRequires`, `usedElements` collection across `transformSource` / `template-parser` / plugins / `watch`, `emitContractCss(..., { treeShake: true })`) plus native `gzipBytes` telemetry (`node:zlib`) and `--max-gzip-bytes` / `--tree-shake` enforcement in `kiku analyze` and `kiku compile`.
- Added zero-dependency esbuild / Bun.build plugin (`src/esbuild-plugin.ts`, exported at `kiku/esbuild`) with virtual `"virtual:kiku.css"`, AST folding, `treeShake`, and optional `outCssPath`, plus `<kiku-*>` Custom Element `JSX.IntrinsicElements` definitions in `kiku typegen` (`--no-jsx` opt-out).
- Added bidirectional Figma Variables JSON parser & multi-format token importer (`parseFigmaVariablesJson` in `src/exporters.ts`, `figmaVariablesPath` in `parseContractBoundary`, and `src/importer.ts` + `kiku import` supporting `auto`, `figma-variables`, `dtcg`, `css-vars`, and `tailwind-v4`).
- Added self-contained, offline, XSS-escaped HTML audit & verification dashboard generator (`src/report-html.ts`, `--report-html <path>` on `kiku check`, `kiku verify`, and `kiku audit`) supporting Light/Dark toggling, multi-route & static findings, delta regression badges, and bundle analytics — self-verified by `KikuOracleEngine` (`0` errors, `0` warnings).
- Added strict production readiness gate (`kiku doctor [target] --strict`) checking Node runtime, contrast matrix, `.kiku/kiku.d.ts` freshness, static errors, `unsafe-*` escapes, and `data-kiku-ignore` bypasses.

## 0.8.0 (Phase 9)
- Added mathematical OKLCH accessible palette generator (`src/palette.ts`, `kiku palette`, `kiku init --brand <color> [--high-contrast]`): binary-searches OKLCH lightness with automatic gamut chroma decay across `light`, `dark`, and optional WCAG AAA `high-contrast` themes so semantic surface/ink/accent/danger/success pairs mathematically satisfy `auditContractMatrix`.
- Added deterministic 7-layer class formatter (`src/format-classes.ts`, `kiku fmt [target] [--write] [--check]`, and LSP `textDocument/formatting`): deduplicates and orders TSX `className`, `kiku()` extra classes, and static template classes (`role -> layout -> position/layer -> sizing/spacing -> surface/border -> typography -> motion -> variants -> unsafe-*`) without touching framework `{...}` expressions.
- Expanded modern CSS utilities & multi-platform exporters (`src/compiler.ts`, `src/exporters.ts`, `kiku export --format css-vars|figma-variables`): added named `@container/<name>` + `@md/<name>:`, SVG/caret/decoration contract color utilities (`fill-ink-*`, `stroke-border-*`, `caret-surface-*`, `decoration-*`), `view-transition-[name]`, `before:`/`after:`/`selection:`/`aria-current:`/`aria-busy:`/`inert:`/`empty:`/`only:`/`not-first:`/`hover-device:` variants, scrollbar/list/layout utilities, `:root`/dark CSS variables-only export (`exportCssVariablesOnly`), and structured Figma Variables JSON (`exportFigmaVariablesJson`).
- Expanded `kiku/primitives` to 12 primitives (`drawerAttrs`, `selectAttrs`) and `kiku/elements` to 10 Light-DOM Web Components (`<kiku-drawer>`, `<kiku-select>` with focus trapping, left/right slide sides, viewport-clamped listbox positioning, and keyboard navigation verified in Chromium), and fixed `browser-probe.ts` `getMenuHighlightState` + Layer-2 `.k-select-option[data-highlighted]` contrast specificity.

## 0.7.0 (Phase 8)
- Added native modern CSS capabilities (`src/compiler.ts`, `src/static-check.ts`): automatic `color-scheme: light` / `color-scheme: dark` declarations on theme blocks, `color-mix(in oklab, var(--kiku-*) <pct>%, transparent)` opacity modifiers (`/0`..`/100`), contract-only gradients (`bg-gradient-to-r|b|br|t`, `from-surface-*`, `via-surface-*`, `to-surface-*`), `ring-surface-*`/`ring-border-*`/`outline-surface-*`/`outline-border-*`/`divide-border-*`/`accent-surface-*`, tree-shaken `@keyframes kiku-spin` & `kiku-pulse` emitted inside `@layer kiku.state` outside `@scope`, `group-focus-within:`/`peer-checked:`, and static alpha-composited contrast + gradient/rounded conflict precision.
- Added zero-dependency SSR-safe theme switcher runtime and zero-FOUC inline `<head>` script (`src/theme.ts`, exported at `kiku/theme`): `createThemeController()` and `<600`-byte `getThemeInitScript()`.
- Added zero-dependency Language Server Protocol server (`src/lsp.ts`, `kiku lsp`) supporting `textDocument/publishDiagnostics` (via `inMemoryFiles`), contract role/variant/token completions, interactive hover WCAG contrast tables, and `quickfix` code actions.
- Added warm-browser multi-route verification (`KikuOracleEngine.verifyRoutes()`, `kiku verify <url> --routes /a,/b` with JSON/pretty/SARIF output) and enforceable CI bundle/adoption/unused-token budgets in `kiku analyze` (`--max-css-bytes`, `--max-minified-css-bytes`, `--min-adoption`, `--max-unused-tokens`).

## 0.6.0 (Phase 7)
- Added contract inheritance (`extends`: preset names `"minimal" | "editorial" | "industrial"`, relative `.ts`/`.json` paths, arrays, inline objects, with DFS cycle detection) plus non-TS `kiku.contract.json` support across `parseContractBoundary`, `doctor`, `diff`, CLI, Vite, PostCSS, Next.js, and Watch.
- Added JSON Schema Draft 2020-12 generator (`src/schema.ts`, `kiku schema --kind contract|dtcg [--out]`) for IDE autocompletion on `kiku.contract.json` and W3C DTCG `tokens.json`.
- Added zero-runtime `defaultVariants` and `compoundVariants` support across `createKiku()`, AST static folding (`transformSource`), `@layer kiku.role.variant` CSS generation, `static-check`, `analyze`, `diff`, and `auditContractMatrix`.
- Added native CSS `@scope` isolation (`emitContractCss(..., { scope })`, `kiku compile --scope`, `kiku export --format css --scope`, plus `scope` plugin option) to prevent kiku rules from leaking into legacy host markup during gradual migrations.
- Expanded `kiku-native` utilities & variants: `2xl:`, `@xl:`, `rounded-full`/`rounded-none`/`rounded-t-*`/`rounded-b-*`, `aspect-[w/h]`, `checked:`, `aria-checked:`, `placeholder:`, `motion-safe:`, `motion-reduce:`, bracket-safe `has-[...]`, grid flow/basis utilities, and centering offsets/transforms.
- Added multi-platform token exporters (`src/exporters.ts`, `kiku export --format tailwind-v4|ts`) for round-trip Tailwind v4 `@theme` CSS and typed `as const` TypeScript tokens.
- Expanded `kiku/primitives` to 10 primitives (`switchAttrs`, `tooltipAttrs` + runtime controllers) and `kiku/elements` to 8 Light-DOM Web Components (`<kiku-switch>`, `<kiku-tooltip>`).

## 0.5.0 (Phase 6)
- Added zero-dependency Light-DOM Custom Elements (`kiku/elements`: `<kiku-dialog>`, `<kiku-popover>`, `<kiku-tabs>`, `<kiku-menu>`, `<kiku-accordion>`, `<kiku-toast>`) with SSR-safe `defineKikuElements()` and `KIKU_ELEMENTS_RUNTIME_SCRIPT`, built-in `@layer kiku.role.base` defaults, RTL-aware tab keyboard navigation, and full `kiku check` + Chromium `kiku verify` support.
- Added global CSS platform utilities in `kiku-native`: i18n/RTL logical properties (`ps-*`, `pe-*`, `ms-*`, `me-*`, `start-*`, `-end-*`, `border-s`/`border-e`, `inset-inline-0`/`inset-block-0`, `text-start`, `text-end`, `text-balance`, `text-pretty`), CSS Subgrid (`grid-cols-subgrid`, `grid-rows-subgrid`), scroll snap & margin/padding (`snap-x`/`snap-y`/`snap-both`, `snap-mandatory`/`snap-proximity`, `snap-start`/`snap-center`/`snap-end`/`snap-always`, `scroll-smooth`, `scroll-mt-*`/`scroll-mb-*`/`scroll-pt-*`/`scroll-pb-*`), and `rtl:` / `ltr:` / `print:` / `forced-colors:` variants plus built-in `@media (forced-colors: active)` accessibility defaults.
- Fixed `text-left` / `text-center` / `text-right` / `text-start` / `text-end` and `text-wrap` / `text-balance` / `text-pretty` property grouping in `static-check` so alignment/wrap utilities detect conflicts accurately without tripping color checks.
- Added semantic contract diff governance (`src/contract-diff.ts`, `kiku diff <before> <after> [--fail-on-breaking]`) catching removed tokens/roles/variants, z-index layer reorderings, and theme contrast regressions in CI.
- Added bundle and migration analytics (`src/analyze.ts`, `kiku analyze [target] [--format json|pretty]`) reporting role adoption %, token coverage, 7-layer CSS byte breakdown, top utilities, lift candidates, and migration readiness score.
- Added AI coding rules generator (`src/ai-rules.ts`, `kiku init --ai [target]`, `kiku context --format agents|claude|cursor|copilot`, MCP `kiku://contract/rules`) emitting ready-to-drop rules for `AGENTS.md`, `CLAUDE.md`, `.cursor/rules/kiku.mdc`, and `.github/copilot-instructions.md`.

## 0.4.0 (Phase 5)
- Added W3C Design Tokens Community Group (`tokens.json`) bidirectional import/export (`src/dtcg.ts`, `kiku export --format dtcg|css|json`).
- Added multi-brand and high-contrast multi-theme CSS variable compilation (`emitTokenVariables` supporting custom `[data-theme="..."]`, `.theme-*`, and `@media (prefers-contrast: more)`).
- Added zero-server interactive contract playground generator (`kiku playground`, `src/playground.ts`) verified by `KikuOracleEngine`.
- Updated MCP server (`kiku://contract/matrix` resource + version `0.4.0`) and added open-source onboarding guides.

## 0.3.0 (Phase 4)
- Added PostCSS (`kiku/postcss`) and Next.js/Webpack (`kiku/next`) zero-dependency integrations.
- Added curated WCAG-AA presets (`minimal`, `editorial`, `industrial`), `kiku init --ci` GitHub SARIF workflow generator, `kiku doctor`, and `kiku compile --watch`.
- Extended `kiku-native` utilities (`w-1/2`, `h-dvh`, `grid-cols-[...]`, `grid-rows-*`, `divide-y`, `starting:`, `peer-focus:`, `first:`/`last:`, `backdrop-blur-*`).
- Expanded `kiku/primitives` to 8 components with `accordionAttrs`, `toastAttrs`, `toHtmlAttrs`, and `toReactProps`.

## 0.2.0 (Phase 3)
- Added Node.js (`>=20`) + Bun dual ESM build (`dist/*.js` + `dist/*.d.ts`) and isolated zero-browser core boundary (optional lazy-loaded `playwright-core`).
- Added compile-time strict `createKiku(defineContract(...))` and `kiku typegen`.
- Added `.html`, `.htm`, `.astro`, `.svelte`, and `.vue` template checking, `minifyCss` (`--minify`), SARIF 2.1.0 / Pretty formatters, `kiku check --fix`, and closed-loop repair benchmark.

## 0.1.0 (Phase 0 - Phase 2)
- Initial orthogonal 7-layer CSS compiler (`tailwind-v4` & `kiku-native`), AST `kiku()` static folder, `kikuVitePlugin`, `kiku lift`, 6 UI primitives, zero-Tailwind showcase, and Playwright state-crawl oracle + MCP server.
