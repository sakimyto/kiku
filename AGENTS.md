# kiku repository principles

[Feature Map](docs/FEATURE_MAP.md)

## Single vertical axis

**kiku** focuses on one core unit: **Zero-test UI State Oracle × Design Contract**. It catches broken UI states after real user interaction (click, Tab, Shift+Tab, Escape, arrow keys, scroll, dark-mode switch) with 0% false positives on measured Clean Twin benchmarks, deterministic low-token output, source-line attribution, and 1-turn AI convergence via `delta`.

**Design Contract** means reading project expectations and token repair candidates from `kiku.contract.ts`, `DESIGN.md`, Tailwind v4 `@theme`, or CSS custom properties.

Every PR must deepen this axis: detection accuracy, 0% FP on clean fixtures, dynamic state coverage, root-cause clarity, speed, determinism, or formal verification.

## Non-goals and frozen surface

1. **Frozen peripheral surface (compatibility only, do not expand)**:
   - 13 frozen CLI commands: `add`, `compile`, `typegen`, `palette`, `fmt`, `import`, `bundle`, `diff`, `analyze`, `schema`, `export`, `playground`, `lsp` (`lift` is disabled; the other 13 of 27 CLI commands are core).
   - 2 peripheral MCP tools: `kiku_find_component`, `kiku_generate_palette`.
   - 2 package exports: `./ui`, `./vite`.
2. **No component-library race**: no new framework copy-paste emitters, no Kiku Reference expansion past its showcase, no browser kit downloaders.
3. **No generic design/color tools**: no theme generators, palette studios, or standalone CVD toys.
4. **No shallow copies**: no general JS/TS linting (ESLint/Biome), SEO/perf auditing (Lighthouse), or business-logic E2E tests.
5. **No speculative rewrites**: keep `check --fix` and `lift` disabled in v0.1.0; win on evidence, exact repair hints, and `delta`.
6. **No website sprawl**: `kiku.sakimyto.com` proves the dynamic oracle and onboards users to the CLI and MCP server.

## Daily maintenance

The [daily oracle and security loop](.loop/kiku-daily.md) owns the recurring trigger, checks, and recovery rules.

## Quality gates

- Run `bun run typecheck && bun run build && python3 scripts/check-agent-docs-hygiene.py && bun run scripts/audit/invariants-summary.ts --check` before opening a PR.
- Never weaken tests, invariants, or false-positive bars to make a check pass.
- Never push directly to `main`; merge via PR with all required CI checks green.
