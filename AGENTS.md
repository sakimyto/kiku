# kiku (規矩) — Repository Principles

## Single Vertical Axis (Where We Win 100x)

**kiku** wins on one narrow, unbeatable axis:
> **Zero-test real-browser dynamic state oracle × design contract** — catching broken UI states that only appear after real user interaction (click, Tab, Shift+Tab, Escape, arrow keys, scroll, dark-mode switch) with **0% false positives**, deterministic low-token output, exact source-line attribution, and 1-turn AI convergence via `delta`.

Every PR must deepen this vertical axis (accuracy, 0% FP, real-browser dynamic state coverage, root-cause clarity, speed, determinism, or formal verification).

## Non-Goals (Intentional Boundaries — Do NOT Expand Horizontally)

1. **No component-library race**: do not add new framework copy-paste emitters (Svelte/Astro/Angular/etc.), expand Kiku Reference beyond a minimal verified showcase, or build browser kit downloaders.
2. **No generic design/color tool race**: do not build theme generators (e.g., shadcn theme builders), multi-color palette studios, or standalone CVD toys.
3. **No shallow copies of existing tools**: do not encroach on general JS/TS linting (ESLint/Biome), SEO/perf auditing (Lighthouse), or business-logic E2E tests.
4. **No risky speculative rewrites**: keep `check --fix` and `lift` disabled in v0.1.0; win on 0%-FP evidence, exact root-cause hints, and deterministic `delta` verification.
5. **No website toolbox sprawl**: `kiku.sakimyto.com` exists strictly to prove kiku's dynamic-oracle power in seconds and onboard users to the CLI/MCP.

## Daily maintenance

The [daily oracle and security loop](.loop/kiku-daily.md) owns the recurring trigger, checks, and recovery rules.

## Quality Gates

- Run `bun run typecheck && bun run build && python3 scripts/check-agent-docs-hygiene.py && bun run scripts/audit/invariants-summary.ts --check` before opening a PR.
- Never weaken tests, invariants, or false-positive bars to make a check pass.
- Never push directly to `main`; merge via PR with all required CI checks green.
