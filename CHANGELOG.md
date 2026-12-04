# Changelog

## [0.1.0] - 2026-12-05

**Zero-test live UI state oracle & design-contract checker for Tailwind CSS and AI-built interfaces.**

### Core Package, CLI & Multi-Framework Adoption
- **Four public package exports**: `.`, `./ui`, `./vite`, and `./oracle` (with CommonJS compatibility on Node 20/22/24 and zero `playwright-core` type leakage in `dist/oracle.d.ts`).
- **11 supported CLI commands**: `init`, `add`, `check`, `verify`, `audit`, `compile`, `typegen`, `context`, `mcp`, `doctor`, and `version`.
- **`kiku add` multi-framework 100-component scaffolding**: `kiku add <id...> [--format html|react|vue] [--out dir] [--list] [--dry-run] [--force]` emits zero-dependency **HTML**, **React (TSX)** (parsed and verified across all 100 components via TypeScript TSX AST), or **Vue SFC** components from Kiku Reference.
- **Contract-free `check` defaults**: reports likely bugs without imposing style-state or z-index policies unless a contract is loaded or `--strict-policy` is passed. `check --fix` and `lift` exit `2` without rewriting files.
- **Deterministic exit codes & budgets**: `0` pass, `1` findings or failed routes, `2` invalid CLI usage or command failure, `3` incomplete verification (`partial: true` with structured `partialReasons[]`). Supports `--budget <ms>`, `--browser chromium|firefox|webkit`, `--allow-redirects`, and RFC 8089 SARIF file URIs.

### Real-Browser Oracle & Formal Verification
- **30 real-browser Oracle ViolationCodes** with 0% false positives across open ShadowRoot traversal, `<summary>` phrasing descendants, grid-balance checks (`UNBALANCED_GRID_ROW`), WCAG 2.5.8 24px spacing exception, in-flow `role="tabpanel"` checks, SPA query navigation, redirect settling, and 12/12 Stateful WAI-ARIA Model-Based Tests (MBT).
- **197 / 199 verified invariants (99.0%)** across static analysis, color/contrast, compiler, and real-browser Oracle suites.
- **`kiku-native` Tailwind v4 compiler & parity diff**: scope-aware TSX dynamic class extraction (following relative imports, array writes, inline memo callbacks, and `// kiku-dynamic-ok`), `--audit [--strict]`, `--compare-css` computed-style parity diff including `::before`/`::after`, and Vite 6/7 HMR + `extends` tracking.

### Closed-Loop AI & MCP Integration
- **8 JSON-RPC stdio MCP tools**: `kiku_check`, `kiku_verify`, `kiku_audit`, `kiku_propose_fix`, `kiku_probe_widget`, `kiku_inspect_violation`, `kiku_find_component` (with `format: "html" | "react" | "vue"`), and `kiku_generate_palette`, plus contract resources and offline catalog `kiku://components`.
- **`kiku_propose_fix` closed-loop self-healing**: generates deterministic unified diffs from cached runtime Oracle violations (strictly scoped to the violating opening tag with manual fallback on ambiguity) and supports optional workspace-contained `apply: true` before re-verification via `kiku_probe_widget`.

### Kiku Reference OSS & Bilingual Free Web Service (`kiku.sakimyto.com`)
- **MIT-licensed Kiku Reference** (`design-system/`): **100 verified zero-Tailwind components** (65 Zero-JS native HTML/CSS + 35 opt-in progressive JS extensions), 1,414 light/dark contrast checks, and a portable zero-Tailwind starter archive (`kiku-reference-v0.1.0.tar.gz`).
- **Studio 2.0 & Bug Lab** (`kiku.sakimyto.com` EN + `/ja/` JA): isolated `inert` `sandbox="allow-scripts"` real-browser 12-check live audit + `ResizeObserver` viewport sync + 375px/Dark toggles, 100-component `<dialog>` Specimen & HTML/React/Vue Code Inspector, 12-check Shadow-DOM Live Page Auditor bookmarklet, **20 named interactive Broken ↔ Fixed Bug Lab exhibits**, and 18 localized routes passing light/dark real-browser self-verification with 0 errors and 0 warnings.

### CI & Release Infrastructure
- 9 required GitHub Actions checks: Ubuntu `verify` (674 tests + benchmarks + site self-verify), 3-engine `cross-engine` (Chromium/Firefox/WebKit), Windows/macOS `xplat-native`, and Node 20/22/24 packed-tarball `consumer-smoke` across Ubuntu/macOS/Windows.
- Automated `release.yml` with npm provenance (`--provenance --access public`) and SHA-256 checksummed Kiku Reference starter release assets.

### Non-Goals
- `kiku` does not replace your framework, component library, Tailwind, or business-logic tests, and does not guarantee full accessibility or state coverage.
