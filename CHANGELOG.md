# Changelog

## 0.1.0 — Initial public release

**Zero-test live UI state oracle & design-contract checker for Tailwind CSS and AI-built interfaces.**

- Four public package exports: `.`, `./ui`, `./vite`, and `./oracle`. The supported CLI is `init`, `check`, `verify`, `audit`, `compile`, `typegen`, `context`, `mcp`, `doctor`, and `version`.
- Contract-free `check` reports likely bugs without imposing required style-state or z-index policies. Load a contract or pass `--strict-policy` to enforce those rules. `check --fix` and `lift` exit `2` without rewriting files.
- `verify --budget <ms>` (also `--timeout-budget-ms`) sets a per-route probe budget. Multi-route reports preserve completed routes when another route fails to open, and expose `partial` at both the report and summary levels. Exit codes are `0` success, `1` findings or failed routes, `2` command error, and `3` incomplete with no confirmed error or failed route.
- Large JSON reports drain to stdout before Node exits. Browser probes keep widget identities through rescans and build unique, escaped selectors. Offline reports keep contract CSS inside the style block.
- Tailwind v4 coexistence is the default. Scoped compilation contains tokens and color scheme, and literal and dynamic calls use the same contract defaults. Experimental `kiku-native` targets greenfield static sites.
- kiku does not replace your framework, component library, Tailwind, or business-logic tests. It does not guarantee full accessibility or state coverage.
