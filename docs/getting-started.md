# Getting started with kiku

**Zero-test live UI state oracle & design-contract checker for Tailwind CSS and AI-built interfaces.**

Start with an existing Tailwind v4 app. You can run a check before writing a contract or changing any components.

## 1. Check your source

Install on Node.js 20 or newer and run this from your app root.

```sh
npm install -D @sakimyto/kiku
npx kiku check src --format pretty
```

By default, contract-free `check` reports bugs such as conflicting utilities or properties that have no effect. It skips the policy-only "required style state" and "raw z-index" rules. Use `--strict-policy` to enable them without a contract. JSON is the default output, and SARIF is also available. The default manifest location is `.kiku/manifest.json`. Use `--manifest path` to choose another location.

## 2. Check the UI a browser renders

Install Chromium, start the app as usual and use a dev or staging URL you control. The verification exercises real interaction states.

```sh
npm install -D playwright-core
npx playwright-core install chromium
npx kiku verify http://localhost:5173 --routes /,/settings --budget 3000 --report-html .kiku/verify.html
```

Leave out `--routes` to verify just the URL you pass. `--budget <ms>` (alias `--timeout-budget-ms <ms>`) accepts a positive integer and sets the probe budget per route. The default is 2000 ms. This is not a wall-clock deadline for launching Chromium or navigating. A route that fails to open has an `error` record in the JSON. Other routes still return their reports. Both `partial` and `summary.partial` explain incomplete multi-route runs.

| Exit | Meaning |
| --- | --- |
| `0` | Complete with no errors, or command succeeded. |
| `1` | Confirmed findings, failed route, or failed check. Takes precedence over partial. |
| `2` | Invalid arguments or command-level failure. |
| `3` | Incomplete verification with no confirmed error or failed route. |

## 3. Add a contract when you need policy

```sh
npx kiku init --preset minimal
npx kiku check src
npx kiku audit src --url http://localhost:5173 --report-html .kiku/audit.html
```

The CLI discovers `kiku.contract.ts` or `kiku.contract.json` in the working directory. Alternatively pass `--contract path`. Any loaded contract enables policy checks. Tailwind v4 remains your utility compiler. `kiku compile --out .kiku/kiku.css` emits contract CSS. `--scope .kiku-pilot` confines emitted tokens and styling to a pilot area. `--backend kiku-native` is experimental and intended for greenfield static sites.

The focused CLI consists of `init`, `check`, `verify`, `audit`, `compile`, `typegen`, `context`, `mcp`, `doctor`, and `version`. Use `typegen` for role and variant declarations, `context` for the contract summary, `mcp` for agent integration, and `doctor` to diagnose setup.

The four public exports are `@sakimyto/kiku` (`.`), `@sakimyto/kiku/ui` (`./ui`), `@sakimyto/kiku/vite` (`./vite`), and `@sakimyto/kiku/oracle` (`./oracle`). Use `createKiku(contract)` if untransformed code needs custom defaults. Pass an object contract, including object inheritance, or a compiled contract if its inheritance uses paths or preset names.

kiku does not replace Tailwind, your framework, your business-logic tests or an accessibility audit. It does not rewrite your app. `check --fix` and `lift` are disabled in v0.1.0. Use JSON diagnostics to apply changes explicitly.

[Adopting kiku alongside Tailwind](migration-from-tailwind.md)
