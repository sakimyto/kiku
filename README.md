# kiku (規矩)

[日本語](README.ja.md)

A contract-driven UI CSS compiler and live state oracle built to replace Tailwind utility soup, runtime `tailwind-merge` workarounds, and blind screenshot debugging.

`kiku` ingests `DESIGN.md` and Tailwind CSS v4 `@theme` stylesheets into a single compiled contract, compiles orthogonal 7-layer CSS, folds typed `kiku()` calls at build time, and runs a zero-test Playwright state-crawl oracle against live DOM geometry, focus traps, keyboard navigation, and anti-slop structural budgets.

## Why kiku

- **Orthogonal 7-layer cascade (`@layer kiku.*`).** Visual role styles (`kiku.role.base`, `kiku.role.variant`) and layout utilities (`kiku.layout`) own disjoint CSS properties. Contract Lock rejects property overrides at compile time so `tailwind-merge` and `cva` boilerplate disappear.
- **Two-mode compilation, dual backends, and Vite plugin (`kiku/vite`).** Static literal `kiku("button", { variant: "primary", size: "md" }, "w-full")` calls fold to constant class strings (`0` runtime bytes). Dynamic variants compile to a closed-set lookup (`__kikuLookup`). The same IR targets `tailwind-v4` or `kiku-native` (standalone CSS with Grid, Container Queries `@container`/`@md:`, `dark:`, and multi-pseudo selectors), and `kikuVitePlugin` serves `virtual:kiku.css` with HMR invalidation.
- **Migration codemod (`kiku lift`).** Extracts `cva()` variant recipes into typed `kiku.contract.ts` definitions and promotes verbose button/input class strings into compact `kiku()` calls (`72.7%` class-token reduction on migration fixtures).
- **Contract-baked primitives (`kiku/primitives`).** Six framework-agnostic UI primitives (`buttonAttrs`, `fieldAttrs`, `dialogAttrs`, `popoverAttrs`, `tabsAttrs`, `menuAttrs`) paired with `KIKU_PRIMITIVES_RUNTIME_SCRIPT` for Escape restore, focus trapping, and arrow navigation without Radix or Tailwind dependencies.
- **Zero-test live state oracle (`kiku verify`).** Discovers interactive triggers across Base UI, Radix UI, Ark/Zag, and native `<dialog>` / `[popover]` / `[commandfor]` elements, probes open/close/Tab/Arrow/Escape transitions across desktop and mobile viewports, and detects clipping, overlap, occlusion, focus leaks, and contrast failures without writing E2E scripts or reading screenshots.
- **AI convergence & anti-hack guards.** Returns compact (`<= 2,000` token) JSON reports with OKLCH contract token fix suggestions, run-over-run `delta` diffs (`fixed`, `remaining`, `newlyIntroduced`), an MCP resource (`kiku://contract/compact`, `150` est. tokens), and `ANTI_HACK_REGRESSION` checks that catch deleted widgets or added ignore attributes.
- **Built-in AI slop guardrails.** Opt-in `aesthetics` budgets enforce surface nesting depth (`<= 2`), primary CTA count per viewport (`<= 2`), heading-to-body ratio (`>= 1.25`), and prose measure (`<= 75ch`).

## Quick Start

```bash
bun install
bun run typecheck
bun test
bun run bench
```

## CLI Commands

```bash
# Initialize kiku.contract.ts (add --mcp for IDE MCP config snippet)
bun run src/cli.ts init --mcp

# Print compact <=300-token contract summary for AI prompts
bun run src/cli.ts context --design fixtures/DESIGN.md --theme fixtures/theme.css --contract fixtures/kiku.contract.ts

# Run static contextual, state-coverage, and anti-hack checks
bun run src/cli.ts check fixtures/broken-app/SettingsPage.tsx --design fixtures/DESIGN.md --theme fixtures/theme.css --contract fixtures/kiku.contract.ts

# Fold static kiku() calls and emit 7-layer CSS (tailwind-v4 or kiku-native)
bun run src/cli.ts compile fixtures/clean-app/CleanPage.tsx --backend kiku-native --out .kiku/kiku.css

# Extract cva() recipes and lift verbose Tailwind class strings to kiku()
bun run src/cli.ts lift src --write

# Run zero-test runtime state-crawl oracle (or full static+runtime audit)
bun run src/cli.ts verify http://localhost:3000/settings --viewports 1280x800,375x812
bun run src/cli.ts audit src --url http://localhost:3000/settings

# Build the zero-Tailwind interactive showcase app using kiku-native + kiku/primitives
bun run examples/showcase-app/build-showcase.ts

# Start JSON-RPC stdio MCP server (3 tools + kiku://contract/compact resource)
bun run src/cli.ts mcp
```

## Measured Results (2026-11-28)

Observed locally via `bun run typecheck && bun test && bun run bench` (`25 pass / 0 fail / 128 expect()` across 8 test files, `0` TypeScript errors):

| Metric | Measured Result | Target | Status |
|---|---|---|---|
| Runtime bug detection (`broken-app`) | `13 / 13` classes (`100%`) | `>= 9 / 10` | PASS |
| Static check categories (`SettingsPage.tsx`) | `9` categories (+ `DEEP_CARD_NESTING`, `ANTI_HACK_REGRESSION`) | Full coverage | PASS |
| False positive rate (`clean-app`) | `0.00%` (`0` errors, `0` warnings) | `< 5%` | PASS |
| Static check median latency | `0.78ms` | `<= 200ms` | PASS |
| Full route `kiku verify` median (2 viewports) | `310.69ms` | `< 2,000ms` | PASS |
| Single `kiku_probe_widget` median | `150.45ms` | `< 500ms` | PASS |
| 50-row table verify (`table50`) | `238.13ms` (`2` sampled triggers, row-50 clip caught) | `< 2,000ms` | PASS |
| `kiku-native` standalone CSS size | `5,744 bytes` (`13` role rules, `13` layout rules) | Compact | PASS |
| Zero-Tailwind showcase (`kiku/primitives` + `kiku-native`) | `7,430 bytes` CSS, `5` widgets, `0` errors, `0` warnings (`518.52ms`) | Clean verify | PASS |
| `kiku lift` class-token reduction | `72.7%` (`11` classes to `3`) | Reduction | PASS |
| Compact MCP contract (`kiku://contract/compact`) | `598 chars` (`150` est. tokens) | `<= 300` tokens | PASS |
| Max oracle payload (`13` violation classes) | `1,922` est. tokens (`7,912` bytes) | `<= 2,000` tokens | PASS |
| Mutation safety (`probe-only`) | Initial GraphQL `POST` preserved, probe `POST` blocked | Safe | PASS |
| Anti-hack resistance | `4` static + `3` runtime regressions caught | `0` bypasses | PASS |

Unverified scope for the next phase: multi-agent head-to-head trials comparing Playwright screenshot loops against `kiku` MCP repair turns on live production apps.

## Architecture Docs

- Design specification (Japanese): [docs/concept-and-design.md](docs/concept-and-design.md)
