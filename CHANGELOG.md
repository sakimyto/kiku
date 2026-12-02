# Changelog

## 0.1.0 — Initial public release

**Zero-test live UI state oracle & design-contract checker for Tailwind CSS and AI-built interfaces.**

- Four public package exports: `.`, `./ui`, `./vite`, and `./oracle`. The supported CLI is `init`, `check`, `verify`, `audit`, `compile`, `typegen`, `context`, `mcp`, `doctor`, and `version`.
- Contract-free `check` reports likely bugs without imposing required style-state or z-index policies. Load a contract or pass `--strict-policy` to enforce those rules. `check --fix` and `lift` exit `2` without rewriting files.
- `verify --budget <ms>` (also `--timeout-budget-ms`) sets a per-route probe budget. Multi-route reports preserve completed routes when another route fails to open, and expose `partial` at both the report and summary levels. Exit codes are `0` success, `1` findings or failed routes, `2` command error, and `3` incomplete with no confirmed error or failed route.
- Large JSON reports drain to stdout before Node exits. Browser probes keep widget identities through rescans and build unique, escaped selectors. Offline reports keep contract CSS inside the style block.
- Tailwind v4 coexistence is the default, with automatic `@import "tailwindcss"` theme entry discovery, `@theme` token parsing, and default test-file exclusion (`--include-tests` to opt in). Scoped compilation contains tokens and color scheme, and literal and dynamic calls use the same contract defaults. Experimental `kiku-native` targets greenfield static sites.
- Real-world SPA oracle hardening: in-flow `role="tabpanel"` vertical checks, WCAG 2.5.8 24px spacing exception, same-document query navigation handling, disabled-trigger retry, and structured `partialReasons[]`.
- Includes the MIT-licensed [Kiku Reference](design-system/) design system (**42 verified components**: 28 Zero-JS native HTML/CSS primitives in Chromium + 14 opt-in zero-dependency JS extensions, 408 light/dark contrast checks across 108 distinct colour pairs, zero-Tailwind portable starter tested on Node 20–26) and the bilingual self-verified documentation site at [kiku.sakimyto.com](https://kiku.sakimyto.com) (with machine-readable `/data/components.json`).
- `kiku-native` Tailwind v4 compiler expansion & read-only candidate audit (`kiku compile src --backend kiku-native --theme ... --audit`): emits full Tailwind v4 color palettes with `/opacity` (`color-mix`), variants (`light:`, `dark:`, `aria-*:`, `data-[...]:`, `group-*`, `peer-*`, `has-[...]:`, `@sm:`..`@xl:`), arbitrary values, and `@theme` tokens while preserving explicit contract values (`88.02%` single-command CLI / `100%` direct compiler rule-emission coverage on Tailwind 4.3 recognized candidates from production `sakimyto.com`).
- kiku does not replace your framework, component library, Tailwind, or business-logic tests. It does not guarantee full accessibility or state coverage.
