---
name: kiku
description: Zero-test real-browser dynamic UI state oracle and 1-way design-contract verifier for web interfaces (React, Solid 2.0, Effect UI, Next.js, Vue, Svelte, Astro, Web Components). Use whenever building, reviewing, or verifying web UI so hidden post-interaction bugs (open modals/popovers/menus/comboboxes/tooltips, keyboard Tab/Shift+Tab/Escape/Arrow/Space, dark mode, 200% zoom, form submit, pixel contrast) are caught deterministically with 0% false positives.
---

# Kiku — Zero-Test Dynamic UI State Oracle & Design Contract

Use `kiku` to replace prose UI review checklists with deterministic verification across both **source authoring** (1-way design contract) and **real-browser dynamic interaction states** (0% false positives, `<= 2,000`-token structured JSON, exact `file:line` source attribution, and 1-turn `delta` convergence).

## Closed-Loop Workflow

1. **Fast source check (<100ms, zero browser):**
   ```sh
   npx -p @sakimyto/kiku kiku check src
   ```
   - Without a `kiku.contract.ts`, `kiku check` reports objective bugs only (`CONFLICTING_UTILITY`, `INVALID_CSS_INERT_PROP`, etc.) across `.tsx`, `.jsx` (React `className`, Solid 2.0 `class` + `classList`), `.vue`, `.svelte`, `.astro`, and `.html`.
   - With `kiku.contract.ts` (or `--strict-policy`), `kiku check` enforces **one canonical way to style UI**: token-only surfaces/inks/borders, layer tokens instead of raw `z-index`, required interaction states (`focus-visible`, `disabled`), and `ownedProperties` on `kiku("role", variants)` recipes.

2. **1-command real-browser dynamic state verification (zero hand-written tests):**
   ```sh
   npx -y -p @sakimyto/kiku -p playwright-core kiku verify http://localhost:3000 \
     --cmd "npm run dev" \
     --crawl \
     --screenshots-dir .kiku/shots \
     --report-html .kiku/verify.html
   ```
   - `--cmd` starts the dev server if the target URL is not yet reachable and tears down the entire process tree on exit or `SIGINT`/`SIGTERM`.
   - `--crawl` (`--max-routes N`, default 12) discovers same-origin `<a href>` routes automatically during baseline inspection with zero extra page loads (skipping binary assets and `/logout` paths).
   - Probes `dialog`, `popover`, `menu`, `combobox`, `tabs`, `accordion`, `disclosure`, `switch`, `tooltip` (WCAG 1.4.13), `form` empty-submit validation, `:hover`, `dark mode`, `200%` text-zoom reflow, and rendered pixel contrast over gradients and `backdrop-filter` glassmorphism across desktop (`1280x800`) and mobile (`375x812`).

3. **1-turn convergence via `rootCauses[]` and `delta`:**
   - Fix each distinct group in `rootCauses[]` using `target.sourceHint` (`file:line`) and `fixHint.suggestedActions` (never add `data-kiku-ignore` or `data-allow-overflow`—`ANTI_HACK_REGRESSION` flags them).
   - Re-run `kiku verify` and confirm `summary.errorCount === 0`, `partial === false` (exit code `0`), and `delta.newlyIntroduced.length === 0`.

## MCP Server Mode

When connected over stdio (`npx -y -p @sakimyto/kiku -p playwright-core kiku mcp`), prefer the typed MCP tools:
- `kiku_check` / `kiku_verify` / `kiku_audit`: `kiku_verify` and `kiku_audit` support full CLI-parity arguments (`{ url, crawl: true, maxRoutes, routes, budgetMs, browser, allowRedirects }`) and automatically track session `delta` (`fixed`, `remaining`, `newlyIntroduced`) across repeated single- and multi-route calls without leaving files behind.
- `kiku_probe_widget` (sub-500ms targeted re-check of one selector while iterating; scoped cleanly so it does not overwrite the full-route `delta` baseline)
- `kiku_propose_fix` (`apply: true, verify: true` applies a deterministic patch and automatically rolls back byte-for-byte if real-browser re-verification fails to clear the violation or introduces any regression)

## Optional beta feedback

Only when the user asks to share a case, draft one public issue for `sakimyto/kiku` with the default title and the four categorical answers from [the beta form](https://github.com/sakimyto/kiku/issues/new?template=beta.yml). Ask about missing choices. Exclude free text, names, URLs, code, IDs, logs, screenshots and credentials. Stop if this is a security issue or identifying information would be exposed.

Check for duplicates using only the categories. Show the posting account, repository, exact title and body. Explain that GitHub makes the username public. Require explicit consent for that exact post and reuse of the scenario in regression tests. If the user needs anonymity or the posting identity is unknown, do not submit. After approval, create at most one issue. Check the result by reading it back and never retry an uncertain submission.
