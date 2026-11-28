# kiku (規矩)

[日本語](README.ja.md)

A contract-driven UI CSS compiler and live state oracle built to replace Tailwind utility soup, runtime `tailwind-merge` workarounds, and blind screenshot debugging.

`kiku` ingests `DESIGN.md` and Tailwind CSS v4 `@theme` stylesheets into a single compiled contract, compiles orthogonal 7-layer CSS, folds typed `kiku()` calls at build time, and runs a zero-test Playwright state-crawl oracle against live DOM geometry, focus traps, keyboard navigation, and anti-slop structural budgets.

## Why kiku

- **Universal Core CSS, ecosystem plugins & dual Node.js + Bun runtime.** Runs natively on both Node.js (`>=20`) and Bun from compiled ESM `dist/` + `.d.ts` builds (`package.json` `exports`: `.`, `./ui`, `./primitives`, `./vite`, `./postcss`, `./next`, `./oracle`; `kiku-0.3.0.tgz` = `104,505 bytes` packed across `76` files). Includes `kikuPostcssPlugin` (`@kiku;` expansion), `withKiku` for Next.js/Webpack, and `kiku compile --watch`. Static compilation, linting, `typegen`, `doctor`, `lift`, and `primitives` require zero browser runtime dependencies (`playwright-core` is an optional lazy-loaded peer for `./oracle` / `verify`).
- **Curated WCAG-AA presets, `kiku doctor`, and GitHub SARIF CI.** Scaffold zero-config themes with `kiku init --preset minimal|editorial|industrial --ci --mcp` (all presets verified AA `>= 4.5:1` across light & dark modes) and audit runtime + contrast matrices with `kiku doctor`.
- **Orthogonal 7-layer cascade (`@layer kiku.*`).** Visual role styles (`kiku.role.base`, `kiku.role.variant`) and layout utilities (`kiku.layout`) own disjoint CSS properties. Contract Lock rejects property overrides at compile time so `tailwind-merge` and `cva` boilerplate disappear.
- **Two-mode compilation, strict typed `createKiku()`, and production CSS compiler.** Static literal `kiku("button", { variant: "primary", size: "md" }, "w-full")` calls fold to constant class strings (`0` runtime bytes), while `createKiku(contract)` + `kiku typegen` reject invalid roles and variant values at TypeScript compile time. `kiku-native` emits standalone CSS (`--minify` supported) with Grid (`grid-cols-[...]`, `grid-rows-*`), Container Queries (`@container`/`@md:`), `@starting-style` (`starting:`), `dark:`, `space-y-*`/`divide-y`, fractional sizing (`w-1/2`, `h-dvh`), safe arbitrary geometry (`w-[calc(...)]`), `peer-focus:`, `group-hover:`, `focus-within:`, `first:`/`last:`/`even:`/`odd:`, `line-clamp-*`, `backdrop-blur-*`, and multi-pseudo selectors while blocking arbitrary colors (`bg-[#...]`) and raw `z-[...]`.
- **Universal multi-framework template scanning & CI output (`SARIF` + `--fix`).** Scans `.tsx`, `.jsx`, `.html`, `.htm`, `.astro`, `.svelte`, and `.vue` templates with parent-child contrast, layout, and anti-hack checks, outputs `--format json|pretty|sarif` (SARIF 2.1.0), and provides safe single-line autofixes (`kiku check --fix`).
- **Migration codemod (`kiku lift`).** Extracts `cva()` variant recipes into typed `kiku.contract.ts` definitions and promotes verbose button/input class strings into compact `kiku()` calls (`72.7%` class-token reduction on migration fixtures).
- **8 contract-baked primitives & HTML/React adapters (`kiku/primitives`).** Framework-agnostic primitives (`buttonAttrs`, `fieldAttrs`, `dialogAttrs`, `popoverAttrs`, `tabsAttrs`, `menuAttrs`, `accordionAttrs`, `toastAttrs`), DOM helpers (`toHtmlAttrs`, `toReactProps`), and `KIKU_PRIMITIVES_RUNTIME_SCRIPT` for Escape restore, focus trapping, and arrow navigation without Radix or Tailwind dependencies.
- **Zero-test live state oracle (`kiku verify`).** Discovers interactive triggers across Base UI, Radix UI, Ark/Zag, and native `<dialog>` / `[popover]` / `[commandfor]` elements, probes open/close/Tab/Arrow/Escape transitions across desktop and mobile viewports, and detects clipping, overlap, occlusion, focus leaks, and contrast failures without writing E2E scripts or reading screenshots.
- **AI convergence & anti-hack guards.** Returns compact (`<= 2,000` token) JSON reports with OKLCH contract token fix suggestions, run-over-run `delta` diffs (`fixed`, `remaining`, `newlyIntroduced`), an MCP resource (`kiku://contract/compact`, `150` est. tokens), and `ANTI_HACK_REGRESSION` checks that catch deleted widgets or added ignore attributes.
- **Built-in AI slop guardrails.** Opt-in `aesthetics` budgets enforce surface nesting depth (`<= 2`), primary CTA count per viewport (`<= 2`), heading-to-body ratio (`>= 1.25`), and prose measure (`<= 75ch`).

## Quick Start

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

# Initialize curated preset (minimal | editorial | industrial) with GitHub CI & MCP config
node dist/cli.js init --preset editorial --ci --mcp

# Run environment, WCAG AA contrast matrix, and typegen health check
node dist/cli.js doctor

# Print compact <=300-token contract summary or generate strict .d.ts types
node dist/cli.js context --design fixtures/DESIGN.md --theme fixtures/theme.css --contract fixtures/kiku.contract.ts
node dist/cli.js typegen --out .kiku/kiku.d.ts

# Run static checks across .tsx/.jsx/.html/.astro/.svelte/.vue with pretty/SARIF output or --fix
node dist/cli.js check fixtures/broken-app/SettingsPage.tsx --format pretty
node dist/cli.js check src --format sarif > kiku.sarif
node dist/cli.js check src --fix

# Fold static kiku() calls and emit 7-layer CSS (--minify, --watch)
node dist/cli.js compile fixtures/clean-app/CleanPage.tsx --backend kiku-native --minify --out .kiku/kiku.css
node dist/cli.js compile src --backend kiku-native --watch --out .kiku/kiku.css

# Extract cva() recipes and lift verbose Tailwind class strings to kiku()
node dist/cli.js lift src --write

# Run zero-test runtime state-crawl oracle (or full static+runtime audit)
node dist/cli.js verify http://localhost:3000/settings --viewports 1280x800,375x812
node dist/cli.js audit src --url http://localhost:3000/settings

# Build the zero-Tailwind interactive showcase app using kiku-native + kiku/primitives
bun run examples/showcase-app/build-showcase.ts

# Start JSON-RPC stdio MCP server (3 tools + kiku://contract/compact resource)
node dist/cli.js mcp
```

## Measured Results (2026-11-29)

Observed locally via `bun run build && bun run typecheck && bun test && bun run bench && bun run bench:repair && npm pack --dry-run --json` (`37 pass / 0 fail / 253 expect()` across 11 test files, `0` TypeScript errors, `dist/` built as `72` files / `24` JS + `24` `.d.ts` modules, `npm pack` `76` files / `104,505 bytes` packed):

| Metric | Measured Result | Target | Status |
|---|---|---|---|
| Runtime bug detection (`broken-app`) | `13 / 13` classes (`100%`) | `>= 9 / 10` | PASS |
| Static check categories (`SettingsPage.tsx`) | `9` categories (+ multi-framework `.html`/`.vue`/`.svelte`/`.astro`) | Full coverage | PASS |
| False positive rate (`clean-app`) | `0.00%` (`0` errors, `0` warnings) | `< 5%` | PASS |
| Static check median latency | `1.70ms` | `<= 200ms` | PASS |
| Full route `kiku verify` median (2 viewports) | `310.44ms` | `< 2,000ms` | PASS |
| Single `kiku_probe_widget` median | `147.27ms` | `< 500ms` | PASS |
| 50-row table verify (`table50`) | `235.06ms` (`2` sampled triggers, row-50 clip caught) | `< 2,000ms` | PASS |
| `kiku-native` standalone CSS size | `6,253 bytes` (`17` role rules, `13` layout rules) | Compact | PASS |
| Zero-Tailwind showcase (`kiku/primitives` + `kiku-native`) | `7,939 bytes` CSS, `5` widgets, `0` errors, `0` warnings (`506.25ms`) | Clean verify | PASS |
| `kiku lift` class-token reduction | `72.7%` (`11` classes to `3`) | Reduction | PASS |
| Compact MCP contract (`kiku://contract/compact`) | `598 chars` (`150` est. tokens) | `<= 300` tokens | PASS |
| Max oracle payload (`13` violation classes) | `1,935` est. tokens (`7,962` bytes) | `<= 2,000` tokens | PASS |
| Closed-loop repair benchmark (`bench:repair`) | Static `18 -> 14` (`3` autofixes, `0` anti-hack); Runtime `9 -> 0` in `1` repair iteration (`1,378` total tokens, `0` regressions) | Convergent | PASS |
| Mutation safety (`probe-only`) | Initial GraphQL `POST` preserved, probe `POST` blocked | Safe | PASS |
| Anti-hack resistance | `4` static + `3` runtime regressions caught | `0` bypasses | PASS |

Unverified scope for the next step: live npm registry publish (not published yet) and multi-agent LLM head-to-head repair trials on external production apps.

## Architecture Docs

- Design specification (Japanese): [docs/concept-and-design.md](docs/concept-and-design.md)
