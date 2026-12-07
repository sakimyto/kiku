# Changelog

## [0.1.0] - 2026-12-06

**Zero-test live UI state oracle & design-contract checker for Tailwind CSS and AI-built interfaces.**

### Core Package, CLI & Multi-Framework Adoption
- **Four public package exports**: `.`, `./ui`, `./vite`, and `./oracle` (with CommonJS compatibility on Node 20/22/24 and zero `playwright-core` type leakage in `dist/oracle.d.ts`).
- **11 supported CLI commands**: `init`, `add`, `check`, `verify`, `audit`, `compile`, `typegen`, `context`, `mcp`, `doctor`, and `version`.
- **`kiku add` multi-framework 100-component scaffolding**: `kiku add <id...> [--format html|react|vue] [--out dir] [--list] [--dry-run] [--force]` emits zero-dependency **HTML**, **React (TSX)** (parsed and verified across all 100 components via TypeScript TSX AST), or **Vue SFC** components from Kiku Reference.
- **Contract-free `check` defaults**: reports likely bugs without imposing style-state or z-index policies unless a contract is loaded or `--strict-policy` is passed. `check --fix` and `lift` exit `2` without rewriting files.
- **Deterministic exit codes & budgets**: `0` pass, `1` findings or failed routes, `2` invalid CLI usage or command failure, `3` incomplete verification (`partial: true` with structured `partialReasons[]`). Supports `--budget <ms>`, `--browser chromium|firefox|webkit`, `--allow-redirects`, and RFC 8089 SARIF file URIs.
- **Cross-platform hardening (Windows / macOS / Linux × Node 20 / 22 / 24)**: strips UTF-8 BOMs across `DESIGN.md`, JSON contracts, DTCG tokens, Figma JSON, and imported JSON; normalizes symlink/junction `cwd` paths in native diagnostics and `data-kiku-src`; shims `import.meta.filename` parity on Node 20; ignores non-source noise in recursive `compile --watch` and guards permission errors in nested source walks.

### Real-Browser Oracle & Formal Verification
- **32 real-browser Oracle ViolationCodes** with 0% false positives across full open ShadowRoot traversal (including per-DOM-root ARIA ID scoping and Shadow DOM accessible-name resolution), **WCAG 2.2 SC 2.4.11 Focus Not Obscured (`FOCUS_OBSCURED`)** across downward Tab and scrolled Shift+Tab passes, **nested overlay Escape cascade detection (`NESTED_ESCAPE_CLOSED_PARENT`)**, **deterministic root-cause grouping (`rootCauses[]`) & anti-starvation 3-tier prioritization** (preventing repeated instances of one broken color token/sticky header/clipping ancestor from starving other distinct root causes out of the `<= 2,000`-token report for 1-turn AI convergence), `<summary>` phrasing descendants, grid-balance checks (`UNBALANCED_GRID_ROW`), WCAG 2.5.8 24px spacing exception, in-flow `role="tabpanel"` checks, SPA query navigation, redirect settling, and 12/12 Stateful WAI-ARIA Model-Based Tests (MBT).
- **198 / 199 verified invariants (99.5%)** across static analysis, color/contrast, compiler, and real-browser Oracle suites — including **60 / 60 core invariants (100%)** and full `browser-probe.ts` ↔ `color.ts` parity after eliminating the final `C4d` float64 boundary counterexample via an exact lazy `BigInt` tie-breaker in both `contrastRatio` and the in-browser probe (exhaustively verified across all `2^24 × (2^24 + 1) / 2` opaque sRGB pairs × 2,000 two-decimal grid thresholds `1.01..21.00`).
- **`kiku-native` Tailwind v4 compiler & parity diff**: scope-aware TSX dynamic class extraction (following relative imports, array writes, inline memo callbacks, and `// kiku-dynamic-ok`), `--audit [--strict]`, `--compare-css` computed-style parity diff including `::before`/`::after`, and Vite 6/7 HMR + `extends` tracking.

### Closed-Loop AI & MCP Integration
- **8 JSON-RPC stdio MCP tools**: `kiku_check`, `kiku_verify`, `kiku_audit`, `kiku_propose_fix`, `kiku_probe_widget`, `kiku_inspect_violation`, `kiku_find_component` (with `format: "html" | "react" | "vue"`), and `kiku_generate_palette`, plus contract resources and offline catalog `kiku://components`.
- **`kiku_propose_fix` closed-loop self-healing**: generates deterministic unified diffs from cached runtime Oracle violations across **10 auto-patchable violation codes** (`POSITIVE_TABINDEX`, `INVALID_ARIA_STATE`, `MISSING_ACCESSIBLE_NAME`, `TAP_TARGET_TOO_SMALL`, `COMPUTED_CONTRAST_FAIL`, `OVERLAY_OCCLUDED`, `FOCUS_RING_INVISIBLE`, `REDUCED_MOTION_IGNORED`, `BROKEN_MEDIA` aspect-ratio distortion, and `HORIZONTAL_SCROLL`/`VIEWPORT_CLIPPING`), strictly scoped to the violating opening tag with manual fallback on ambiguity, plus optional workspace-contained `apply: true` before re-verification via `kiku_probe_widget`.

### Kiku Reference OSS, Brand Identity & Bilingual Free Web Service (`kiku.sakimyto.com`)
- **Official brand mark (`assets/kiku-mark.svg`)**: single-source, zero-mask, diagonal-symmetric 10-blade Kiriko hanko SVG unifying 菊 and 規矩 across site header/footer, light/dark adaptive `/favicon.svg`, `/logo.svg`, 1200×630 OGP cards, and adaptive `<picture>` READMEs.
- **MIT-licensed Kiku Reference** (`design-system/`): **100 verified zero-Tailwind components** (65 Zero-JS native HTML/CSS + 35 opt-in progressive JS extensions), 1,414 light/dark contrast checks, **100-Component Kit Builder Basket** (`kiku add ...`), and a portable zero-Tailwind starter archive (`kiku-reference-v0.1.0.tar.gz`).
- **Studio 4.2, Palette 2.0, Live Page Auditor 3.2 & Bug Lab 2.0** (`kiku.sakimyto.com` EN + `/ja/` JA):
  - **Studio**: isolated `inert` `sandbox="allow-scripts"` real-browser live audit + Health Score (0–100) + 1-click & per-card `Fix this` across 8 live violation classes (`POSITIVE_TABINDEX`, `INVALID_ARIA_STATE`, `TAP_TARGET_TOO_SMALL`, `MISSING_ACCESSIBLE_NAME`, `COMPUTED_CONTRAST_FAIL`, `BROKEN_ARIA_REFERENCE`, `HORIZONTAL_OVERFLOW`/`VIEWPORT_CLIPPING`, and `BROKEN_MEDIA` distortion) + inherited-surface contrast repair + LCS `.diff` patch + `Peek before` A/B preview + pure-CSS A11y `X-Ray` + embeddable `Badge` SVG + Undo (`Alt+Shift+Z`).
  - **Palette & Converter**: WCAG AA Light/Dark generator + linear-RGB CVD simulator + APCA `Lc` + OKLCH Contrast Pair Solver (`#contrast-lab`) + Live SaaS Mini-App preview + Swatch Grid + `:root` CSS & AA fail alerts.
  - **Live Page Auditor Bookmarklet**: 14-check Shadow-DOM HUD (`POSITIVE_TABINDEX`, per-root `DUPLICATE_ID`, filter chips, escaped Markdown export, SPA `MutationObserver` Watch mode, `j`/`k`/`Esc` stepping, and non-destructive Landmarks + sequential Tab-Order X-Ray with single-stop native radio groups).
  - **Bug Lab & Setup**: 20 named interactive Broken ↔ Fixed exhibits with category filters & runnable Studio specimens, plus 1-line CLI guided setup (`--ai agents` for Codex).
  - All 18 localized routes pass light/dark real-browser self-verification with 0 errors and 0 warnings.

### CI & Release Infrastructure
- 12 GitHub Actions checks (9 required): Ubuntu `verify` (full test suite + benchmarks + site self-verify), 3-engine `cross-engine` (Chromium/Firefox/WebKit), Windows/macOS `xplat-native` (including macOS WebKit parity), and 8-leg Node 20/22/24 packed-tarball `consumer-smoke` (including UTF-8 BOM and Node `--watch` checks) across Ubuntu/macOS/Windows.
- Automated `release.yml` gated on `verify` (including docs hygiene and invariants summary checks), `cross-engine`, `consumer-smoke`, and `xplat-native` (Windows/macOS + WebKit parity), with npm provenance (`--provenance --access public`) and SHA-256 checksummed Kiku Reference starter release assets.

### Non-Goals
- `kiku` does not replace your framework, component library, Tailwind, or business-logic tests, and does not guarantee full accessibility or state coverage.
