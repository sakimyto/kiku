---
name: kiku
description: Use kiku to test keyboard accessibility and verify UI repairs in a real browser without writing tests. Check for Tab escaping a modal, focus hidden behind sticky headers, missing focus return after Escape, broken arrow keys in menus, and dark mode contrast issues. Also checks CSS and Tailwind design contracts. Available as the @sakimyto/kiku CLI and MCP server.
---

# Kiku — Zero-Test Dynamic UI State Oracle & Design Contract

Use `kiku verify` or the `kiku_verify` MCP tool on a disposable test build. For one trigger, use `kiku_probe_widget`. Recheck the same target after editing and inspect `delta` for fixed, remaining and new findings. A partial run cannot confirm a repair.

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

After `kiku feedback pack <file> --replay`, read `registry`. Report a replay only when it is `disagrees`. `agrees` means kiku already knows this result. `known.verdict` is `no_control` where the capsule's own control does not work. A replay there exits 2. Report it only when the message says it is worth reporting. A result with zero findings does not cover the failure shapes that `kiku feedback gaps` lists. A `kind: "package"` capsule is valid local input for a public npm package and pinned version, but it is `untracked`; `--replay` supports built-in presets only, exits 2, and installs nothing.

Only when the user asks to share a case, prepare one local draft for [the beta form](https://github.com/sakimyto/kiku/issues/new?template=beta.yml). Stop if this is a security issue or identifying information would be exposed.

Use `kiku feedback draft --outcome false-alarm --code FOCUS_TRAP_ESCAPE` for a false alarm on a focus trap. Always use the user's actual outcome. Check the suggested choices against the observation. Supply `--control`, `--action` and `--timing` to override suggestions or draft without a code. Ask about missing choices. The command sends nothing.

1. Run `kiku feedback draft` without `--confirm-consent`. Check for duplicates using only the categories. Show the user the posting GitHub username, `sakimyto/kiku`, the exact `title` and the full `markdownBody`, including both unchecked statements. Explain that the username and choices will be public. Wait for explicit approval of that exact public post and both statements, including reuse in regression tests. If the user needs anonymity or the posting identity is unknown, do not submit.
2. Only after approval, rerun the same command with `--confirm-consent`. Verify that `consented` is `true` and only the two checkboxes changed in the post. Use only `title` and `markdownBody` from this second JSON output to create at most one public issue in `sakimyto/kiku`. Exclude free text, names, URLs, code, IDs, logs, screenshots and credentials. Read the issue back and never retry an uncertain submission.
