# Adopt kiku alongside Tailwind

**Zero-test live UI state oracle & design-contract checker for Tailwind CSS and AI-built interfaces.**

Keep Tailwind v4 as your utility compiler. kiku adds a source check, browser evidence and an optional design contract. Adding it does not require a Tailwind, framework or component migration.

1. Run `npx kiku check src --format json` before adding a contract. Without a contract it reports likely bugs and leaves raw z-index and required style states alone. Use `--strict-policy` to preview those rules.
2. Identify the routes and UI states you want the oracle to probe. Install `playwright-core` alongside `@sakimyto/kiku` (or run `npx -y -p @sakimyto/kiku -p playwright-core kiku verify ...`), start the app, and run `npx kiku verify http://localhost:5173 --routes /,/settings --budget 3000`. The budget is in milliseconds per route. Exit `0` means success, `1` means findings or failed routes, `2` means invalid usage or a command failure, and `3` means incomplete without a confirmed error or failed route. Read `partial` alongside the findings.
3. Add a contract with `kiku init` when you want common rules for colors, layers or styles. `check` discovers a root `kiku.contract.ts` or `kiku.contract.json`, and `--contract path` selects another file. To aggregate static and runtime evidence, use `kiku audit src --url http://localhost:5173`.
4. Pilot contract classes in one area. Compile CSS with `kiku compile src --out .kiku/kiku.css --scope .kiku-pilot`, or use the Vite integration. Keep existing utilities for layout. `kiku typegen` gives you type declarations and `kiku context` gives your team and coding agents a summary.

The supported CLI is `init`, `check`, `verify`, `audit`, `compile`, `typegen`, `context`, `mcp`, `doctor`, and `version`. The supported package entry points are `@sakimyto/kiku` (`.`), `@sakimyto/kiku/ui` (`./ui`), `@sakimyto/kiku/vite` (`./vite`), and `@sakimyto/kiku/oracle` (`./oracle`).

`kiku-native` is an experimental CSS backend for greenfield static sites. It is not a drop-in replacement for Tailwind v4 or its ecosystem. kiku does not redesign or mechanically migrate your classes, replace tests for business behavior, or certify accessibility. `check --fix` and `lift` are disabled in v0.1.0. Review reported findings and edit source explicitly.

[Full setup and command examples](getting-started.md)

## Recheck contrast across themes

The [source build example](../README.md#recheck-a-dark-checkout-drawer-with-your-existing-css) uses a local cart and an existing stylesheet. You can keep your app's palette and component names.

```css
:root { --background: white; --foreground: #111; --hint: #222 }
[data-theme="dark"] { --background: #111; --foreground: white }
body { background: var(--background); color: var(--foreground) }
@media (max-width: 600px) { #total { color: var(--hint) } }
```

Open a drawer containing `#total`. On a narrow screen the label stays dark when the background changes to `#111`. In the compact report, look for `COMPUTED_CONTRAST_FAIL`, the click in `steps`, and `fix.token`. Replace `var(--hint)` with `var(--foreground)` in the rule for `#total`. If the project uses `@theme inline { --color-foreground: var(--foreground) }`, the equivalent utility is `text-foreground`.

The candidate has to meet the threshold on every failing background. kiku checks direct CSS variables, inline aliases and channel values such as `hsl(var(--brand))` at the failing element. For a regular `@theme` utility it also checks the generated `--color-*` property when present. Tailwind may omit an unused property until the next build, so recompile after adding the utility. The reported ratio is the lowest prediction. CSS specificity and other states can still affect the result. A complex background or incompatible palettes can leave a finding without a suggested token.

Run the same command with the same manifest path to compare visits across CLI processes. A changed palette or a switch from `.dark` to `.theme-dark` starts a new comparison. If the button now opens a different panel or the failing label is hidden at one of the tested widths, kiku returns `contrast-recheck-incomplete`.

On the initial page, after opening a panel, and after switching or restoring a theme, kiku waits for text color, background, visibility and font metrics to settle. Each wait uses up to 600 ms of the remaining visit budget. The check follows visible text through slots in open shadow roots. An `aria-hidden` label can still be visible and fail contrast. If you see `theme-transition-incomplete`, keep the last complete result and retry with a stable theme. In MCP, send the saved `recheck` to the same tool. [Replay the three-browser experiment](concept-and-design.md#theme-repair).
