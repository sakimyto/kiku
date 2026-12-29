# Getting started with kiku

**Zero-test live UI state oracle & design-contract checker for Tailwind CSS and AI-built interfaces.**

Start with [a single HTML and CSS example](css-focus.md) or an existing app. You can check keyboard behavior before writing a contract or changing any components. Tailwind is optional.

## 1. Check your source

Install on Node.js 20 or newer and run this from your app root.

```sh
npm install -D @sakimyto/kiku
npx kiku check src --format pretty
```

By default, contract-free `check` reports bugs such as conflicting utilities or properties that have no effect. It skips the policy-only "required style state" and "raw z-index" rules. Use `--strict-policy` to enable them without a contract. JSON is the default output, and SARIF is also available. The default manifest location is `.kiku/manifest.json`. Use `--manifest path` to choose another location.

## 2. Check the UI a browser renders

Install Chromium, start the app as usual and use a dev or staging URL you control. Verification clicks live controls. Use disposable data and a test account. Read the [trust boundaries](../SECURITY.md) before running project code or sharing reports.

```sh
npm install -D playwright-core
npx playwright-core install chromium
npx kiku verify http://localhost:5173 --block-mutations always --routes /,/settings --budget 3000 --report-html .kiku/verify.html
```

Leave out `--routes` to verify just the URL you pass. `--budget <ms>` (alias `--timeout-budget-ms <ms>`) accepts a positive integer and sets the probe budget per route. The default is 2000 ms. This is not a wall-clock deadline for launching Chromium or navigating. A route that fails to open has an `error` record in the JSON. Other routes still return their reports. Both `partial` and `summary.partial` explain incomplete multi-route runs.

| Exit | Meaning |
| --- | --- |
| `0` | Complete with no errors, or command succeeded. |
| `1` | Confirmed findings, failed route, or failed check. Takes precedence over partial. |
| `2` | Invalid arguments or command-level failure. |
| `3` | Incomplete verification with no confirmed error or failed route. |

### Verify theme changes from a source build

Use `verify --theme src/app.css` to include the app's light and dark palettes. You can also pass `--design DESIGN.md`, `--tokens tokens.json` or `--contract kiku.contract.ts`. These `verify` flags are unreleased. A missing file or a directory makes `verify` exit with code 2 before it starts a managed server. Only pass trusted code to `--contract`. A URL alone does not load a contract file. Follow the [cart example](../README.md#recheck-a-dark-checkout-drawer-with-your-existing-css) to compare two runs.

### Prepare optional beta feedback

For a false alarm on a focus trap, run `npx kiku feedback draft --outcome false-alarm --code FOCUS_TRAP_ESCAPE`. Check the four choices in the JSON output. To override suggestions or report a missed interaction without a code, supply `--control`, `--action` and `--timing`. Run `npx kiku feedback --help` for the choices.

Review the `title` and full `markdownBody` before posting to `sakimyto/kiku`. Both boxes start unchecked. Posting makes your GitHub username and choices public. Only if you agree to both statements, including reuse in regression tests, rerun the same command with `--confirm-consent`. This checks both boxes. Neither command sends anything. If you post, use only the confirmed `title` and `markdownBody`. The form link opens a blank form.

## 3. Add a contract when you need policy

```sh
npx kiku init --preset minimal
npx kiku check src
npx kiku audit src --url http://localhost:5173 --report-html .kiku/audit.html
```

The CLI discovers `kiku.contract.ts` or `kiku.contract.json` in the working directory. Alternatively pass `--contract path`. Any loaded contract enables policy checks. Tailwind v4 remains your utility compiler. `kiku compile --out .kiku/kiku.css` emits contract CSS. `--scope .kiku-pilot` confines emitted tokens and styling to a pilot area. `--backend kiku-native` is experimental and intended for greenfield static sites.

Common CLI commands include `init`, `add`, `check`, `verify`, `audit`, `compile`, `typegen`, `context`, `mcp`, `doctor`, and `version`. Use `add` to copy zero-dependency HTML/React/Vue components from Kiku Reference, `typegen` for role and variant declarations, `context` for the contract summary, `mcp` for agent integration, and `doctor` to diagnose setup.

The package exposes its metadata at `@sakimyto/kiku/package.json`. The four JavaScript entry points are `@sakimyto/kiku` (`.`), `@sakimyto/kiku/ui` (`./ui`), `@sakimyto/kiku/vite` (`./vite`), and `@sakimyto/kiku/oracle` (`./oracle`). Use `createKiku(contract)` if untransformed code needs custom defaults. Pass an object contract, including object inheritance, or a compiled contract if its inheritance uses paths or preset names.

kiku does not replace Tailwind, your framework, your business-logic tests or an accessibility audit. It does not rewrite your app. `check --fix` and `lift` are disabled in v0.1.0. Use JSON diagnostics to apply changes explicitly.

[Adopting kiku alongside Tailwind](migration-from-tailwind.md)

## Copy a verified component

Run these commands from your app root.

```sh
npx kiku add buttons modal --dry-run
npx kiku add buttons modal
```

By default, Kiku reads the root `package.json` to select HTML, React, or Vue. If there is no readable manifest, it falls back to React. Use `--format html|react|vue` to override detection or `--out` to change the default output directory, `src/components/kiku`.

Along with the components, Kiku copies `kiku.css` and `theme.js`. It adds `patterns.js` only for JS-extension components. These assets are never overwritten, even with `--force`. Use `--no-assets` to supply the assets yourself or `--dry-run` to preview the output without writing files.

Follow the `nextSteps` in the command's JSON output. The suggested paths are relative to the app root. Adjust the stylesheet import to be relative to your entry file. Load `kiku.css` before your app's stylesheet because it includes a global reset and declares CSS layers. The optional `theme.js` sets `data-theme` on the root element. `patterns.js` enhances only the elements present when it runs. For React or Vue routes that mount later, choose a Zero-JS component (`npx kiku add --list --layer zero-js`) or load the script after mount.

## Native extraction and CLI diagnostics

Run `kiku compile src --backend kiku-native --audit --strict` to check which class values the extractor can follow. It reads relative project imports reached from class expressions, including named and default exports. The audit reports each unresolved file and line, plus counts in `unresolvedByReason`.

| Reason | What reached the class expression |
| --- | --- |
| `dynamic-fragment` | Part of a class token comes from an interpolation, concatenation or string transformation. |
| `opaque-call` | The analyzer cannot follow the function that supplies the class. |
| `external-import` | The class depends on a package outside the project. |
| `unfollowed-import` | A project import, alias or export could not be followed. |
| `depth-cap`, `cyclic-cap` | The property path or cyclic traversal exceeded the analysis limit. |
| `dynamic-property-write` | A tracked property write has an unknown key or value. |

Prefer complete literal alternatives for dynamic classes. When another source supplies the CSS, add `// kiku-dynamic-ok` on the reported line or the line immediately above it. That diagnostic moves to `acknowledged`. Strict mode exits `1` while any entries remain in `unresolved`. Ambient declarations and runtime data with no visible call can still be invisible to the extractor.

Invalid invocations exit `2`. Check explicitly supplied input paths, extra positional arguments, repeated value flags, and conflicting budget flags. For `compile`, comparison options require `--compare-css`, `--dts` requires `--watch`, and `--audit` and `--strict` require `--backend kiku-native`.
