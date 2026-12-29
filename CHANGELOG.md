# Changelog

## [Unreleased]

- Detect menu searches that match hidden decorations and listboxes blocked by an inert wrapper. Keep an existing dialog separate when checking Escape in a second dialog.
- Add opt-in [Chromium touch checks](docs/action-review.md#check-a-dialog-with-touch) to single-URL `verify` and MCP `kiku_verify`. `MODAL_SCROLL_BLOCKED` requires a cancelled drag and a successful wheel scroll on the same axis.
- Detect exposed inactive tab panels, stale combobox expansion, and checked state changes on ARIA-disabled controls. With `--emulate-iphone`, also flag listboxes that open on click but close or stay closed on tap.
- [Replay 56 Headless UI changes](docs/upstream-replay.md). Chromium reproduced 52 differences and verified 19 repairs across 18 of 34 control and action pairs.
- Keep observing a pending Escape handler when fast Firefox or WebKit frames finish before a short close timer. The 120 ms observation deadline stays in place.
- Check light and dark text on the initial page and in opened panels at every requested viewport. Keep a failed dynamic check open when the text cannot be measured again.
- Accept explicit `--theme`, `--design`, `--tokens` and `--contract` inputs to `verify`. Resolve CSS aliases across local imports and refresh MCP evidence after a palette edit.
- Include contrast repair candidates in compact and changes replies. Check each failing background and the local value of CSS variables. Reserve room for repeat verification IDs in dense reports.

## [0.1.18] - 2026-12-24

- Publish all changes prepared for `0.1.17` on npm, GitHub Releases, and the Official MCP Registry (`v0.1.17` was tagged at `e931918` and deployed to `kiku.sakimyto.com`, but its release workflow hit the 45-minute job timeout before npm publication).
- Align `.github/workflows/release.yml` `verify.timeout-minutes` with `.github/workflows/ci.yml` (`60` minutes) and add a shared-job timeout parity test ([#164](https://github.com/sakimyto/kiku/pull/164)).

## [0.1.17] - 2026-12-24

- Add `kiku feedback draft` to generate zero-telemetry, four-field issue drafts locally with two-phase public consent (`--confirm-consent`), accepting all 42 violation codes (with suggested inputs for 11) and zero secret echo ([#162](https://github.com/sakimyto/kiku/pull/162)).
- Fix a race between Worker registration and WebSocket guard injection by draining requesting-frame bindings (bounded to 1 s) before routing Worker scripts, and separate cold `page.goto` timeouts in the OFP runner for Windows Firefox stability ([#161](https://github.com/sakimyto/kiku/pull/161)).
- Look at an overlay for three frames after Escape in Firefox, as in WebKit. Firefox reported `ESCAPE_NOT_CLOSED` for an overlay that closed after 20 ms. In exchange, Firefox no longer reports a menu that closes after 20 ms and opens again 100 ms later, or one that needs 80 ms to close on a busy page ([#159](https://github.com/sakimyto/kiku/pull/159)).
- Add `crawl`, `max-routes`, and `block-mutations` inputs to the official GitHub Action; probe same-page `#fragment` ARIA link tabs; preserve Escape close deadlines and Firefox shadow measurements; and refine inline prose link, default button, and heading warnings ([#151](https://github.com/sakimyto/kiku/pull/151)).
- Preserve hash routes, image-optimizer asset URLs, and initial page GETs, styles, scripts, and icons with sign-out names when reopening a page to find dialogs.
- Block logout requests from embedded frames and loopback fetch redirects during dialog discovery. Restore non-ASCII locale cookies between WebKit viewports.
- Discover MicroModal links with `data-custom-open` and preserve ARIA checks on modal triggers. Check focus return only when a declarative opener can receive focus.
- Skip unmarked sign-out and account deletion buttons. Block delayed navigation, popups, tab closure and common logout requests during dialog discovery, including while another viewport runs.
- Restore script-set theme and locale cookies even when the server echoes them. Keep server-rotated sessions across redirects and loopback checks.
- Avoid reporting `FOCUS_TRAP_ESCAPE` when Tab stays in browser chrome for a native modal with no focusable controls.
- Keep the original route and HTTP status for `--crawl`. Reopen the page if a form or an earlier navigation blocks a dialog trigger.
- Finish form and tooltip checks across parallel viewports before trying unmarked buttons. Restore browser storage so theme switches do not affect later viewports.
- Reserve time for later viewports before trying optional checks. Ignore fetch cancellations caused by a probe reload.
- Keep Escape checks for modal toggles that also use `aria-expanded`. Exclude text outside an open popup’s scrollport from clipping reports.
- Respect non-modal `dialog.show()` behavior. Let `delta` confirm repairs when a dialog becomes non-modal or a popover becomes an in-flow disclosure.
- Keep Escape checks for nested popups while ignoring decorative badges and inline grids in disclosures.
- Detect clipped inline text without flagging fully displaced replacement text or adjacent heading line boxes. Check contrast for links in disabled labels and text beside disabled inputs.
- `kiku init --harness` now verifies UI states without creating a design contract by default. Use `--contract` to scaffold one.
- Detect local ports from `scripts.dev` and preserve each existing stop hook’s `--url` on reruns. Use `--no-url` to disable live checks.
- Show interaction steps in hook feedback and keep the full `Recheck:` command when the error list is long.

## [0.1.16] - 2026-12-19

- Add `kiku init --harness` and `kiku hook` for Claude Code, Cursor and Codex CLI. Check edited UI files and optionally run real-browser checks against a loopback URL when the agent stops ([#144](https://github.com/sakimyto/kiku/pull/144)).
- Isolate hook execution in Node and Bun workers so project logs stay out of the JSON response.

## [0.1.15] - 2026-12-18

- Add Official MCP Registry manifest (`server.json`, schema `2025-12-11`) and `package.json#mcpName` (`io.github.sakimyto/kiku`) so `@sakimyto/kiku` can be published and discovered in the Official MCP Registry over `stdio` ([#140](https://github.com/sakimyto/kiku/pull/140)).
- Add GitHub Actions Marketplace branding (`icon: check-circle`, `color: green`) to `action.yml` ([#140](https://github.com/sakimyto/kiku/pull/140)).
- Restructure `README.md` and `README.ja.md` around a 30-second zero-app `kiku demo` quickstart, one-command MCP configs for Claude Code, Codex CLI, Cursor, and VS Code, and the measured two-route benchmark comparison; add copyable MCP setup tabs to the bilingual homepage (`site/content.ts`) with regression tests (`tests/distribution-manifests.test.ts`) ([#140](https://github.com/sakimyto/kiku/pull/140)).

## [0.1.14] - 2026-12-18

- Align `ANCESTOR_CLIPPING` detection with real browser painting across fixed containing blocks, top-layer popovers/dialogs, `display: contents`, live `overflow-clip-margin` compositor behavior, and non-rectangular or concave `clip-path` boundaries using zero-DOM-mutation `adoptedStyleSheets` and WAAPI live probes, gated on all three engines in CI and release workflows ([#137](https://github.com/sakimyto/kiku/pull/137)).
- Check ArrowUp/ArrowDown navigation in vertical `menuitemcheckbox` and `menuitemradio` menus across Chromium, Firefox, and WebKit while excluding horizontal, nested, disabled, and hidden items ([#135](https://github.com/sakimyto/kiku/pull/135)).
- Detect keyboard-opened collapsed listboxes that mount options late without activating any option, using a witness arrow key to preserve the 0% false-positive bar (verifying Headless UI #3721 and raising the OFP registry to 7 of 8 confirmed shapes; only `programmatic-dom-click` remains intentionally missed), and run the OFP registry across all three engines on Linux, macOS, and Windows CI ([#131](https://github.com/sakimyto/kiku/pull/131), [#133](https://github.com/sakimyto/kiku/pull/133)).
- Stop reporting `FOCUS_TRAP_ESCAPE` when a native or inert-backed modal cycles focus through browser chrome while continuing to report escapes into page content in both directions across all three engines ([#131](https://github.com/sakimyto/kiku/pull/131)).
- Validate `ofp/1` package capsules for public npm packages with pinned versions (untracked locally, fail-closed `--replay` without installing packages), report `known` upstream expectations and `registry` agreement in `kiku feedback pack`, and list known missed shapes offline with `kiku feedback gaps` ([#126](https://github.com/sakimyto/kiku/pull/126), [#131](https://github.com/sakimyto/kiku/pull/131)).

## [0.1.13] - 2026-12-16

- Audit compactly with `compact` and `changes` modes, shorter MCP schemas, and bounded MCP stdio frames ([#111](https://github.com/sakimyto/kiku/pull/111)).
- Limit LSP frames and harden offline HTML and playground CSP, source-map boundary and SSRF protections, symlink-safe snapshots, and production site security headers ([#112](https://github.com/sakimyto/kiku/pull/112), [#114](https://github.com/sakimyto/kiku/pull/114), [#123](https://github.com/sakimyto/kiku/pull/123)).
- Keep Chromium, Firefox, and WebKit oracles stable across pending-animation scrubs, strict-CSP classic Blob workers, first-page WebKit bindings, per-scan borderline style caching, macOS Escape delivery, and zero-skip cross-engine CI gates ([#107](https://github.com/sakimyto/kiku/pull/107), [#109](https://github.com/sakimyto/kiku/pull/109), [#114](https://github.com/sakimyto/kiku/pull/114), [#116](https://github.com/sakimyto/kiku/pull/116), [#118](https://github.com/sakimyto/kiku/pull/118), [#122](https://github.com/sakimyto/kiku/pull/122)).
- Pack and validate OFP v1 allowlist feedback capsules locally with optional browser replay; nothing is sent ([#119](https://github.com/sakimyto/kiku/pull/119)).
- Initialize the documentation site theme inline and measure canonical documentation site visits without query strings or fragments (absent from the CLI, MCP server, and starter; skipped on local previews, GPC, and DNT) ([#113](https://github.com/sakimyto/kiku/pull/113), [#120](https://github.com/sakimyto/kiku/pull/120)).

## [0.1.12] - 2026-12-14

- Keep keyboard focus on the main content after using the skip link on a component deep link, even if the preview loads late or fails.
- Recheck a page or widget against its saved compact MCP result even after another visit to the same URL. An action that cannot be repeated leaves the repair unverified.
- Reproduce a [modal focus escape](https://kiku.sakimyto.com/lab/#bug=focus-escape) and find the matching CLI and MCP checks in the READMEs and agent skill.
- Read the symptoms and before-and-after measurements for all 20 UI examples in English or Japanese without running JavaScript. The same examples are available as Markdown.

## [0.1.11] - 2026-12-14

- Compare keyboard actions across two local builds with `verify --before-url`, or save and replay them across edits with `--save-actions` and `--compare-actions`. [Review the evidence](docs/action-review.md) for each check in the CLI or a GitHub Actions summary.
- Use `format: "changes"` for a single page or widget in MCP. Each recheck runs the browser again and reports added, updated and removed findings against the selected snapshot.
- Preserve the last complete snapshot on missing actions, HTTP errors, truncated results or reduced coverage. A `same` reply preserves open findings.
- Verify the same dialog before a change, after a cosmetic edit and after a repair with `kiku demo`.
- Check horizontal and vertical tabs, including manual activation and delayed focus. Incomplete first observations cannot seed a baseline.
- Extend the [upstream replay](docs/upstream-replay.md) to ten published fixes and add [Radix UI tab controls](docs/upstream-replay.md#normal-tab-controls).

## [0.1.10] - 2026-12-13

- Detect focused controls hidden behind opaque toolbars that appear on Tab. Check rounded corners, clipping and transparency, and report the covered edge when measurable.
- Preserve the previous comparison when a blocked control disappears or its visibility cannot be confirmed. Try the [three-visit CSS example](https://github.com/sakimyto/kiku/blob/v0.1.10/docs/css-focus.md) to compare a thicker outline with a layout repair.
- Avoid reading computed styles on unrelated elements during keyboard focus preparation.

- Check Home and End on populated, closed comboboxes against a native input. Track each key independently across repairs.
- Detect cancelled Tab in focused virtual menus and fix backward Tab in the reference menus.
- Add a [seven-case replay](docs/upstream-replay.md) of published UI fixes, [component checks](docs/component-evidence.md) and a public beta demo.

## [0.1.9] - 2026-12-13

- Add `createStaticCheckSession` for editors that keep source text in memory. Unchanged files reuse their analysis while every check rebuilds the report and verifies the saved baseline.
- Distinguish custom class names from position and flex utilities in static checks.
- Check focus containment in modal drawers mounted after activation and provide compact repair results through MCP. Require matching interaction evidence before reporting a modal repair.
- Preserve Studio drafts and compare repairs under matching browser settings.

## [0.1.8] - 2026-12-11

### Security

- Disable service workers in runtime verification and its observer to keep network interception predictable.
- Copy a standalone Live Auditor script from Studio for console use, with no runtime download. Existing standalone bookmarks still work.
- Clarify executable contract trust boundaries and consistently escape playground HTML.

### Runtime verification
- Preserve focus findings when slow tab setup and a navigation replay share the same verification budget.
- Preserve the last complete Oracle baseline when verification is partial so `delta` cannot report unverified fixes ([#71](https://github.com/sakimyto/kiku/pull/71)).
- Recover eligible Firefox overlay click timeouts from observed input delivery and check Escape from actual key delivery ([#71](https://github.com/sakimyto/kiku/pull/71)).

### Kiku Reference
- Refresh the website and packaged Reference starter with Material 3 Expressive, including updated accessible color roles, typography, and interaction checks ([#66](https://github.com/sakimyto/kiku/pull/66)).
- Move the Reference downloads to `/downloads/v0.1.8` and redirect earlier download URLs to their matching current files.

## [0.1.7] - 2026-12-11

### Motion / Exit-Animation Oracle, Phase 2d Tooltip Stability & Reference Polish
- **Page-wide reduced-motion & bounded finite Escape exit-animation oracle (`src/oracle.ts`, `src/browser-probe.ts`, `design-system/reference.css`, [#61](https://github.com/sakimyto/kiku/pull/61))**: detect active CSS/WAAPI motion page-wide under `prefers-reduced-motion: reduce` (`REDUCED_MOTION_IGNORED`) while ignoring static declarations, zero-duration/frozen/finished/stationary no-ops, and unpainted or clipped elements; settle finite Escape exit animations within a 350ms cap from Escape press (excluding infinite spinners) before verifying closure and focus restoration; add `transition: none` under `@media (prefers-reduced-motion: reduce)` in Kiku Reference CSS so running transitions cancel immediately.
- **Phase 2d tooltip scroll-into-view & transform/RTL stability (`src/oracle.ts`, [#59](https://github.com/sakimyto/kiku/pull/59))**: scroll off-screen tooltip triggers into view before focus/hover using CSS Transforms Level 2 matrix accumulation, Sutherland-Hodgman convex clipping, and synchronous WAAPI probes with instant ancestor scroll restoration across RTL and `scroll-behavior: smooth` containers, eliminating intermittent macOS WebKit `VIEWPORT_CLIPPING` false positives.
- **Kiku Reference & site onboarding polish (`site/`, `design-system/`, [#62](https://github.com/sakimyto/kiku/pull/62))**: structured 3-column responsive footer with quiet self-audit status (zero heading overlap at 320px/200% text zoom), Home Pre-footer CTA band, zero-shift generation-token copy feedback (`copyStatusSlot`, `copyLatest`, `copyWithFeedback`), compositor-only (`opacity`/`transform`) `@starting-style` overlay entrance motion, and Pure-MIT zero-CDN optical typography (`font-optical-sizing: auto`, `font-kerning: normal`, `tabular-nums`).
- **Download redirects (`site/routes.ts`)**: advance `downloadDir` to `downloads/v0.1.7` and redirect `/downloads/v0.1.0`–`v0.1.6` (`301`) to `/downloads/v0.1.7`.

## [0.1.6] - 2026-12-10

### Real-Site Dogfooding Fixes
- **Strict-CSP bypass in live oracle & observer (`src/oracle.ts`, [#54](https://github.com/sakimyto/kiku/pull/54))**: set `bypassCSP: true` on Playwright browser contexts in `kiku verify` and its observer so sites enforcing strict `script-src` / `default-src` CSP (such as `nm2.link`) evaluate the read-only UI probe without console CSP violations or evaluation failures.
- **`text-shadow-*` classification (`src/static-check.ts`, [#54](https://github.com/sakimyto/kiku/pull/54))**: match `text-shadow-*` utilities before generic `text-*` color classes so pairing text color (`text-red-500`) with text shadow (`text-shadow-lg`) no longer raises false `CLASS_CONFLICT` diagnostics.
- **Structured pseudo-element focus ring check (`src/browser-probe.ts`, `src/oracle.ts`, [#54](https://github.com/sakimyto/kiku/pull/54))**: keep `::before` / `::after` focus indicator styles out of `nonRingSig` and evaluate pseudo outline/box-shadow/border widths and contrast directly, detecting `transparent`, `0px`, and low-contrast pseudo focus rings while accepting valid accessible pseudo rings (with 6 new dogfooding regressions and broken variants).
- **Inline / `-webkit-line-clamp` ancestor clip propagation (`src/browser-probe.ts`, [#54](https://github.com/sakimyto/kiku/pull/54))**: intersect `getDirectTextRects` with overflowing non-visible / `-webkit-line-clamp` ancestor clips for `inline` and `display: contents` children so intentional single-line / clamped ellipsis clipping does not trigger false `ELEMENT_OVERLAP`.
- **Download redirects (`site/routes.ts`)**: advance `downloadDir` to `downloads/v0.1.6` and redirect `/downloads/v0.1.0`–`v0.1.5` (`301`) to `/downloads/v0.1.6`.

## [0.1.5] - 2026-12-10

### MCP Convergence Parity & MOAT Benchmark
- **Full MCP ↔ CLI dynamic-oracle parity (`src/mcp.ts`, `src/oracle.ts`, `src/types.ts`)**: extend `kiku_verify` and `kiku_audit` with `crawl`, `maxRoutes` (`1..100`), `routes`, `budgetMs`, `browser` (`chromium|firefox|webkit`), and `allowRedirects`, and extend `kiku_probe_widget` with `budgetMs`, `browser`, and `allowRedirects`. Add multi-route aggregated `delta` summaries (`fixed`, `remaining`, `newlyIntroduced`) across repeated `crawl` / `verifyRoutes` calls while normalizing URL cache keys and scoping `kiku_probe_widget` to `##target=<selector>` so single-widget probes never overwrite full-route `delta` baselines.
- **Reproducible head-to-head MOAT paradigm benchmark (`scripts/moat-benchmark.ts`, `bun run bench:moat`, `site/data.ts`, `site/content.ts`)**: proves `kiku_verify` (`crawl: true`) catches **10 / 10 (100%)** seeded UI defects across 2 crawled routes with **0 (0.0%)** Clean Twin false positives in **1** MCP tool call and **2,081** serialized report tokens (vs **1 / 10 (10%)** on an initial-DOM static linter and **40** tool calls / **12,566** context tokens = `4,916` ARIA snapshot text tokens + `7,650` estimated PNG vision tokens on a generic browser MCP loop), plus 1-turn `delta` convergence (`11 -> 0` errors, `0` newly introduced regressions). Published on `/report/`, `/ja/report/`, `/data/benchmarks.json`, `README.md`, and `README.ja.md`, and enforced in CI (`ci.yml`, `release.yml`).
- **Static-check & onboarding polish (`src/static-check.ts`, `src/cli.ts`, `skills/kiku/SKILL.md`, `src/ai-rules.ts`)**: keep JSX PascalCase `<Dialog data-role="dialog" data-slot="panel">` enforcing `"closing"` while lowercase native `<dialog>` and case-insensitive HTML `<DIALOG>` skip JS-only `"closing"`; require `>= 2` characters before emitting `kiku add` ID suggestions; document one-call `kiku_verify({ url, crawl: true })` and isolated `delta` in bundled agent rules.
- **Download redirects (`site/routes.ts`)**: advance `downloadDir` to `downloads/v0.1.5` and redirect `/downloads/v0.1.0`–`v0.1.4` (`301`) to `/downloads/v0.1.5`.

## [0.1.4] - 2026-12-10

### Fixes & Onboarding DX
- **Native `<dialog>` static-check parity (`src/static-check.ts`)**: stop requiring JS-only animated `"closing"` variants (`data-[ending-style]` / `data-[state=closed]` / `data-[closed]`) on native HTML `<dialog>` elements (which close immediately), while preserving `"open"` enforcement on native `<dialog>` and `"closing"` enforcement on custom/JS-adapter dialog panels. Fixes a day-1 onboarding failure where `kiku init` → `kiku add buttons modal` → `kiku check src` failed on Kiku's own `KikuModal` (and 8 other native dialog components); all 100 Kiku Reference components now pass `init` → `add` → `check` with 0 errors across React, Vue, and HTML.
- **Helpful `kiku add` suggestions (`src/cli.ts`)**: unknown component IDs now suggest up to 3 closest catalog matches (e.g. `kiku add tabs` suggests `css-tabs`, `aria-tabs`) while keeping exit code `2` and clean output for unrelated inputs.
- **WebKit document-identity stability (`src/oracle.ts`)**: replace `performance.timeOrigin` document-identity checks with an immutable per-document `window.__kikuDocumentId` counter so WebKit's `MonotonicTime::approximate<WallTime>()` `±1ms` boundary flips no longer abort click retries or panel inspection mid-document, while preserving same-URL `location.reload()` detection.
- **Download redirects & guards (`site/build.ts`, `tests/site-build.test.ts`)**: add bare-folder `301` rules (`/downloads/v0.1.{0,1,2,3}` → `/downloads/v0.1.4/patterns.html`) alongside `/*` splat rules and guard `previousDownloadDirs` against missing `CHANGELOG.md` releases and self-redirect loops.

## [0.1.3] - 2026-12-09

### Release Infrastructure & Fixes
- **Tokenless OIDC Staged Publishing (`release.yml`)**: switch tokenless Trusted Publishing runs (when `NPM_TOKEN` is unset) to `npm stage publish .release/*.tgz --provenance --access public` with an explicit `npm >= 11.15.0` version check and GitHub Step Summary 2FA approval instructions, matching npm's recommended proof-of-presence security posture.
- **Includes all `0.1.2` site & starter fixes** (PR #47 / `v0.1.2` was deployed to `kiku.sakimyto.com` from `main` but not published to npm because direct OIDC `npm publish` was intentionally disabled in favor of staged publishing): `copy-code-block` `playwright-core` snippet + starter/catalog sync, `docs/migration-from-tailwind.md` update, and Cloudflare `_redirects` (`301`) from `/downloads/v0.1.0/*`, `/downloads/v0.1.1/*`, and `/downloads/v0.1.2/*` to `/downloads/v0.1.3/:splat`.

## [0.1.1] - 2026-12-09

### Fixes & Onboarding
- **`kiku init --mcp` live browser readiness**: `.mcp.json` and `init --mcp` JSON output now emit `npx -y -p @sakimyto/kiku -p playwright-core kiku mcp` so `kiku_verify` and `kiku_audit` resolve the optional peer dependency `playwright-core` automatically in projects that have not installed it locally.
- **`kiku init --ai` & bundled Agent Skill (`skills/kiku/SKILL.md`)**: update live `verify` and `mcp` examples to pass `-y -p @sakimyto/kiku -p playwright-core` so copy-pasted commands work out of the box from a clean project.
- **Website & README live npm onboarding**: switch `kiku.sakimyto.com`, the 60-second Setup Kit generator, Studio URL Launchpad, and EN/JA READMEs to live `@sakimyto/kiku` npm commands with `playwright-core` regression guards across all built HTML routes, bundled docs, and generated YAML/JSON/TOML configs.

## [0.1.0] - 2026-12-09

**Zero-test real-browser dynamic UI state oracle & design-contract checker for AI-built and Tailwind CSS interfaces.**

### Core Package, CLI & Multi-Framework Adoption
- **Four public package exports**: `.`, `./ui`, `./vite`, and `./oracle` (with CommonJS compatibility on Node 20/22/24 and zero `playwright-core` type leakage in `dist/oracle.d.ts`).
- **11 supported CLI commands**: `init`, `add`, `check`, `verify`, `audit`, `compile`, `typegen`, `context`, `mcp`, `doctor`, and `version`.
- **Zero-setup 1-command server lifecycle & same-origin BFS route crawler**: `kiku verify` and `kiku audit` support `--cmd "<dev-command>"` (`--server-timeout <ms>`) to auto-start and cleanly tear down a detached dev-server process tree (including `SIGINT`/`SIGTERM`/`SIGHUP` signal cleanup), plus `--crawl` (`--max-routes <N>`) to discover and verify same-origin `<a href>` routes automatically without extra page navigations (skipping binary assets and destructive `/logout`/`/signout` paths).
- **Zero-harness Agent Skill & Solid 2.0 `classList` support**: ships `skills/kiku/SKILL.md` (`npx skills add sakimyto/kiku`) in both the repository and npm package, and extends TypeScript JSX static analysis & `kiku-native` utility extraction to Solid 2.0 `classList={{ ... }}` alongside `class` and `className`.
- **`kiku init` & `kiku add` stack auto-detection and companion reference scaffolding**: `kiku init` reports detected framework/package manager and copyable `nextSteps` in JSON while preserving backward-compatible keys; `kiku add <id...> [--format html|react|vue] [--out dir] [--no-assets] [--list] [--dry-run] [--force]` auto-detects the target format from `package.json`, emits zero-dependency **HTML**, **React (TSX)** (parsed and verified across all 100 components via TypeScript TSX AST), or **Vue SFC** components, and writes only the needed Kiku Reference assets (`kiku.css`, `theme.js`, and `patterns.js` when a JS-extension component is requested) without overwriting existing files even under `--force`.
- **Contract-free `check` defaults**: reports likely bugs without imposing style-state or z-index policies unless a contract is loaded or `--strict-policy` is passed. `check --fix` and `lift` exit `2` without rewriting files.
- **Deterministic exit codes & budgets**: `0` pass, `1` findings or failed routes, `2` invalid CLI usage or command failure, `3` incomplete verification (`partial: true` with structured `partialReasons[]`). Supports `--budget <ms>`, `--browser chromium|firefox|webkit`, `--allow-redirects`, and RFC 8089 SARIF file URIs.
- **Cross-platform hardening (Windows / macOS / Linux × Node 20 / 22 / 24)**: strips UTF-8 BOMs across `DESIGN.md`, JSON contracts, DTCG tokens, Figma JSON, and imported JSON; normalizes symlink/junction `cwd` paths in native diagnostics and `data-kiku-src`; shims `import.meta.filename` parity on Node 20; ignores non-source noise in recursive `compile --watch` and guards permission errors in nested source walks.

### Real-Browser Oracle & Formal Verification
- **32 real-browser Oracle ViolationCodes** with 0% false positives across full open ShadowRoot traversal (including open ShadowRoot widget discovery & probing for Lit/Shoelace/Web Components, per-DOM-root ARIA ID scoping, Shadow DOM accessible-name resolution, Shadow-crossing host background contrast inheritance, and composed focus tracking), **3-step dynamic state-graph exploration** (discovering and probing modals/popovers/menus newly revealed inside inactive tabs, accordions, and `<details>` disclosures with exact minimal `statePath`), **safe client-side form empty-submit validation probing** (catching low-contrast validation messages, dangling `aria-errormessage`/`aria-describedby` references, and invalid `aria-invalid` states while blocking navigation and write mutations), **rendered-pixel contrast verification over gradients, hero images, and `backdrop-filter` glassmorphism** (zero-dependency PNG decoder + single text-masked viewport capture + discrete second-derivative noise guard eliminating `skippedComplexBackgroundCount` on resolvable gradients while staying 0% FP on noisy photos and `text-shadow` overlays), **WCAG 2.2 non-text 3:1 focus-ring contrast verification** (outline and crisp box-shadow rings, skipping UA `auto` halos and complex backdrops for 0% FP), **WCAG 1.4.4 / 1.4.10 200% text-zoom reflow verification** (`zoom:200%` clipping & horizontal overflow on desktop viewports `>= 640px`), **`:hover` contrast regression probing** (transition-settled hover evaluation on interactive controls), **WCAG 2.2 SC 2.4.11 Focus Not Obscured (`FOCUS_OBSCURED`)** across downward Tab and scrolled Shift+Tab passes, **nested overlay Escape cascade detection (`NESTED_ESCAPE_CLOSED_PARENT`)**, **alternate-theme (dark mode) contrast rescanning inside opened dialogs/popovers/menus/tabpanels**, **bidirectional (`Tab` + `Shift+Tab`) modal focus-trap checks**, **mouse-only non-native overlay trigger detection (`Enter`/`Space` keyboard activation)**, **deterministic root-cause grouping (`rootCauses[]`) & anti-starvation 3-tier prioritization** (preventing repeated instances of one broken color token/sticky header/clipping ancestor from starving other distinct root causes out of the `<= 2,000`-token report for 1-turn AI convergence), `<summary>` phrasing descendants, grid-balance checks (`UNBALANCED_GRID_ROW`), WCAG 2.5.8 24px spacing exception, in-flow `role="tabpanel"` checks, SPA query navigation, redirect settling, and 12/12 Stateful WAI-ARIA Model-Based Tests (MBT).
- **198 / 199 verified invariants (99.5%)** across static analysis, color/contrast, compiler, and real-browser Oracle suites — including **60 / 60 core invariants (100%)** and full `browser-probe.ts` ↔ `color.ts` parity after eliminating the final `C4d` float64 boundary counterexample via an exact lazy `BigInt` tie-breaker in both `contrastRatio` and the in-browser probe (exhaustively verified across all `2^24 × (2^24 + 1) / 2` opaque sRGB pairs × 2,000 two-decimal grid thresholds `1.01..21.00`).
- **`kiku-native` Tailwind v4 compiler & parity diff**: scope-aware TSX dynamic class extraction (following relative imports, array writes, inline memo callbacks, and `// kiku-dynamic-ok`), `--audit [--strict]`, `--compare-css` computed-style parity diff including `::before`/`::after`, and Vite 6/7 HMR + `extends` tracking.
- **6-framework production 0.0%-FP corpus benchmark (`bun run bench:corpus`)**: verifies 0.0% false positives (`0` errors, `0` warnings, `0` skipped complex backgrounds) and 100% seeded bug detection across paired Clean/Broken apps for React 19 + Radix + Vite `.map`, Next.js App Router + glassmorphism, Vue 3 SFC 3-step `Tabs -> Modal -> Popover`, Astro + gradient + 200% zoom reflow, Svelte 5 + form validation + `:hover`, and Lit/Shoelace open Shadow DOM.
- **Executive Compliance HTML Report 2.0, Visual Failure Evidence & SARIF 2.1.0 clause tags**: maps all 32 runtime and 11 static diagnostic codes to **WCAG 2.2 (Level A & AA)**, **EU EAA / EN 301 549**, and **JIS X 8341-3:2016** clauses (`src/compliance.ts`), captures red-bounding-box annotated PNG snapshots right at the moment dynamic states fail (`--screenshots-dir <dir>` + out-of-band offline `<canvas>` embedding and 1-click **Download Evidence PNG** in `--report-html` without inflating the `<= 2,000`-token JSON stdout/MCP payload), and adds a Standards & Compliance Matrix, 1-click **Copy AI Fix Prompt**, formula-safe **Download Compliance CSV**, 1-click **Copy Verified Badge Markdown**, and compliance rule tags in `--format sarif`.
- **Complete interactive widget coverage (`combobox`, `switch`, `tooltip` WCAG 1.4.13 AA)**: extends dynamic real-browser probing to `role="combobox"` (click/`ArrowDown` popup open, `ArrowDown` option/`aria-activedescendant` movement, `Escape` dismissal, and open-listbox clipping/occlusion/dark-mode contrast), `role="switch"` (0%-FP `Space` key toggle verification when mouse click toggles `aria-checked`/`.checked`), and `role="tooltip"` (focus/hover reveal, `pointer-events: none`-safe stacking occlusion, clipping, contrast, and causal DOM-mutation detection for JS tooltip `Escape` dismissibility under WCAG 2.2 SC 1.4.13).

### Closed-Loop AI & MCP Integration
- **8 JSON-RPC stdio MCP tools**: `kiku_check`, `kiku_verify`, `kiku_audit`, `kiku_propose_fix`, `kiku_probe_widget`, `kiku_inspect_violation`, `kiku_find_component` (with `format: "html" | "react" | "vue"`), and `kiku_generate_palette`, plus contract resources and offline catalog `kiku://components`.
- **Zero-config live dev-server source attribution**: automatically resolves `target.sourceHint` (`file:line` or `file`) directly from running dev servers without installing a build plugin — supporting React 18 (`_debugSource`), React 19 (`_debugStack` with `node_modules` filtering, `_debugOwner` fallback, and zero-dependency ECMA-426 Source Map v3 VLQ resolution for inline/external `.map` files with strict file-only fallback when unmapped), Vue 3 (`__vueParentComponent.type.__file`), Astro (`data-astro-source-file`/`loc`), Svelte 4/5 (`__svelte_meta.loc`), and generic `data-source-loc`/`data-loc`, normalized safely to workspace-relative paths across Vite, Next.js Webpack, Turbopack, RSC, and `file://` URLs without leaking local home paths.
- **`kiku_propose_fix` 2.0 closed-loop self-healing**: generates deterministic unified diffs across **10 auto-patchable violation codes** (`POSITIVE_TABINDEX`, `INVALID_ARIA_STATE`, `MISSING_ACCESSIBLE_NAME`, `TAP_TARGET_TOO_SMALL`, `COMPUTED_CONTRAST_FAIL` with `theme:dark` `dark:` prefix isolation, `OVERLAY_OCCLUDED`, `FOCUS_RING_INVISIBLE`, `REDUCED_MOTION_IGNORED`, `BROKEN_MEDIA` aspect-ratio distortion, and `HORIZONTAL_SCROLL`/`VIEWPORT_CLIPPING`), supporting **multi-line JSX opening tags**, **`cn()`/`clsx()`/`twMerge()`/`classNames()`/`cx()` & static template-literal class helpers** (leaving dynamic/conditional expressions untouched), optional workspace-contained `apply: true`, and **`verify: true` real-browser re-verification with automatic byte-for-byte rollback** on non-fix or regression.

### Kiku Reference OSS, Brand Identity & Bilingual Free Web Service (`kiku.sakimyto.com`)
- **Official brand mark (`assets/kiku-mark.svg`)**: single-source, zero-mask, diagonal-symmetric 10-blade Kiriko hanko SVG unifying 菊 and 規矩 across site header/footer, light/dark adaptive `/favicon.svg`, `/logo.svg`, 1200×630 OGP cards, and adaptive `<picture>` READMEs.
- **MIT-licensed Kiku Reference** (`design-system/`): **100 verified zero-Tailwind components** (65 Zero-JS native HTML/CSS + 35 opt-in progressive JS extensions), 1,414 light/dark contrast checks, **100-Component Kit Builder Basket** (`kiku add ...`), and a portable zero-Tailwind starter archive (`kiku-reference-v0.1.0.tar.gz`).
- **Studio 4.2, Palette 2.0, Live Page Auditor 3.2 & Bug Lab 2.0** (`kiku.sakimyto.com` EN + `/ja/` JA):
  - **Studio**: isolated `inert` `sandbox="allow-scripts"` real-browser live audit + Health Score (0–100) + 1-click & per-card `Fix this` across 8 live violation classes (`POSITIVE_TABINDEX`, `INVALID_ARIA_STATE`, `TAP_TARGET_TOO_SMALL`, `MISSING_ACCESSIBLE_NAME`, `COMPUTED_CONTRAST_FAIL`, `BROKEN_ARIA_REFERENCE`, `HORIZONTAL_OVERFLOW`/`VIEWPORT_CLIPPING`, and `BROKEN_MEDIA` distortion) + inherited-surface contrast repair + LCS `.diff` patch + `Peek before` A/B preview + pure-CSS A11y `X-Ray` + embeddable `Badge` SVG + Undo (`Alt+Shift+Z`).
  - **Palette & Converter**: WCAG AA Light/Dark generator + linear-RGB CVD simulator + APCA `Lc` + OKLCH Contrast Pair Solver (`#contrast-lab`) + Live SaaS Mini-App preview + Swatch Grid + `:root` CSS & AA fail alerts.
  - **Live Page Auditor & Zero-Billing URL Launchpad**: 14-check Shadow-DOM HUD (`POSITIVE_TABINDEX`, per-root `DUPLICATE_ID`, filter chips, escaped Markdown export, SPA `MutationObserver` Watch mode, `j`/`k`/`Esc` stepping, and non-destructive Landmarks + sequential Tab-Order X-Ray with single-stop native radio groups), plus an instant **Audit Any URL Launchpad** in Studio (`#url-launchpad`) generating POSIX-quoted CLI commands, 1-line DevTools Console Live HUD loaders, and GitHub Actions PR gates (with browser-local CORS HTML sandbox preview when readable), a zero-dependency `/badge/verified.svg` CDN badge, and GitHub Sponsors OSS tiers.
  - **Bilingual keyboard-first navigation & global search**: persistent `⌘K` / `/` search dialog across all 18 EN/JA routes with offline page fallback, persistent 100-component sidebar with `Preview | Code` tabs and previous/next navigation, 3-column Docs with table-of-contents scrollspy, and grouped Bug Lab sidebar with responsive detail stage.
  - **Bug Lab & Setup**: 20 named interactive Broken ↔ Fixed exhibits with category filters & runnable Studio specimens, plus 1-line CLI guided setup (`--ai agents` for Codex).
  - All 18 localized routes pass light/dark real-browser self-verification with 0 errors and 0 warnings.

### CI & Release Infrastructure
- 12 GitHub Actions checks (9 required): Ubuntu `verify` (full test suite + benchmarks + site self-verify), 3-engine `cross-engine` (Chromium/Firefox/WebKit), Windows/macOS `xplat-native` (including macOS WebKit parity), and 8-leg Node 20/22/24 packed-tarball `consumer-smoke` (including UTF-8 BOM and Node `--watch` checks) across Ubuntu/macOS/Windows.
- Hardened Cloudflare auto-deploy (`deploy-site.yml`): fail-closed configuration guard on `sakimyto/kiku`, independent generated-artifact existence checks, and structured Wrangler NDJSON rollout verification confirming 100% live traffic.
- Automated `release.yml` gated on `verify` (including docs hygiene, invariants summary, catalog sync, and Ubuntu Playwright font parity), `cross-engine`, `consumer-smoke`, and `xplat-native` (Windows/macOS + WebKit parity), with npm provenance (`--provenance --access public`) and SHA-256 checksummed Kiku Reference starter release assets.

### Non-Goals
- `kiku` does not replace your framework, component library, Tailwind, or business-logic tests, and does not guarantee full accessibility or state coverage.
