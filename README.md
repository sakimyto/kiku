# kiku (規矩)

**Zero-test live UI state oracle & design-contract checker for Tailwind CSS and AI-built interfaces.**

Keep your Tailwind classes and components. Use `kiku check` to catch source-level bugs and `kiku verify` to exercise the UI a browser actually renders. Add a design contract when you want project-specific rules for roles, tokens and interaction styles. No hand-written test cases are required for the built-in probes.

[日本語](README.ja.md) · [Site & Live Report](https://kiku.sakimyto.com) · [Getting started](docs/getting-started.md) · [Adopting kiku alongside Tailwind](docs/migration-from-tailwind.md)

## Try it on an existing app

Requires Node.js 20 or newer.

```sh
npm install -D @sakimyto/kiku
npx kiku check src --format pretty
```

Without a `kiku.contract.ts` or `kiku.contract.json`, `check` reports bugs such as conflicting utilities and inert CSS. It does not require style states or ban raw z-index values unless you load a contract or opt in with `--strict-policy`.

For live checks, install Chromium and point kiku at an already running app you control.

```sh
npm install -D playwright-core
npx playwright-core install chromium
npx kiku verify http://localhost:5173 --routes /,/settings --budget 3000 --report-html .kiku/verify.html
```

The oracle probes recognized UI states and measures outcomes such as keyboard focus, clipping, contrast and touch target size. The budget is in milliseconds per route. Use JSON (default) for automation, `--format pretty` for a terminal, or `--format sarif` for code scanning.

## CLI

| Command | What it does |
| --- | --- |
| `init` | Scaffold a contract, with optional `--ci`, `--mcp` (writes `.mcp.json`), and `--ai` rules. |
| `check` | Check source and write the handoff manifest. Use `--include-tests` to scan tests too. |
| `verify` | Probe a running page or route list (`--browser chromium\|firefox\|webkit`, `--allow-redirects`). Fails on HTTP 4xx/5xx main documents. |
| `audit` | Combine static findings with a live verification report (`--browser`, `--format`, `--allow-redirects`, `--include-tests`). |
| `compile` | Emit contract CSS. Use `--out` to save it, `--scope` to isolate it, `--backend kiku-native --audit [--strict]` to audit CLI-extracted candidate coverage and unresolved dynamic paths without writing files, or `--compare-css <baseline.css> --compare-url <url>` (with optional `--browser`, `--allow-redirects`, and `--compare-report-html`) to diff computed styles including `::before`/`::after`. |
| `typegen` | Generate TypeScript contract declarations. |
| `context` | Print contract context for people and coding agents. |
| `mcp` | Serve `kiku_check`, `kiku_verify`, `kiku_probe_widget`, `kiku_inspect_violation`, contract resources, and the offline verified component catalog (`kiku://components`) over JSON-RPC stdio. |
| `doctor` | Check the environment and contract. |
| `version` | Print the installed version. |

Exit codes are `0` for success, `1` for findings or a failed route in a multi-route run, `2` for invalid usage or a command-level failure, and `3` for incomplete verification without a confirmed error or failed route. A report can contain both errors and `partial: true` and exit `1`. Multi-route JSON exposes `partial` at the top level and under `summary`. Partial JSON reports include `partialReasons` such as `budget-exhausted` or `disabled-trigger-timeout`.

`check` and `audit` skip `*.test.*`, `*.spec.*` and `__tests__/` by default. For `check`, `audit`, `compile`, `context`, `typegen`, `doctor`, MCP and Vite, theme discovery uses an explicit theme path when available (`--theme <path>` in the CLI or `themeCssPath` in Vite), then `./theme.css`, then a unique CSS entry under the target (or `./src` for the default target) that imports `tailwindcss`. If several entries match, use `--theme` to select one.

Native `compile --backend kiku-native --audit --strict` exits `1` for unresolved class paths. The audit groups them by reason. A `// kiku-dynamic-ok` comment on the diagnostic line or immediately above it acknowledges that location. See [native extraction and CLI diagnostics](docs/getting-started.md#native-extraction-and-cli-diagnostics).

## Four public imports

| Import | Use |
| --- | --- |
| `@sakimyto/kiku` (`.`) | Contract loading, static checks, CSS compilation and audit reports. |
| `@sakimyto/kiku/ui` (`./ui`) | `kiku()` and contract-bound class helpers. |
| `@sakimyto/kiku/vite` (`./vite`) | Vite integration. |
| `@sakimyto/kiku/oracle` (`./oracle`) | The live oracle engine and verification options. |

Tailwind v4 coexistence is the default. The `kiku-native` compiler backend is experimental and intended for greenfield static sites.

## What kiku does not do

- It does not replace Tailwind, React, your component library, or business-logic tests.
- It does not guarantee complete route, state or accessibility coverage. It probes supported states and reports incomplete runs.
- It does not automatically repair your source. `check --fix` and the `lift` codemod are disabled in v0.1.0. Review JSON diagnostics and apply fixes explicitly.

[MIT license](LICENSE) · [Changelog](CHANGELOG.md)

## Reference system and site

[Kiku Reference](design-system/) is the MIT, zero-Tailwind design system used on the official site: **80 verified components** (**50 Zero-JS native HTML/CSS** + **30 opt-in zero-dependency JS extensions**) and **1,142 audited light/dark contrast checks** (114 distinct theme/token pairs). Open the [portable starter](design-system/starter/) without npm, query all 80 verified HTML snippets offline through `kiku mcp` (`kiku://components`), or fetch them at [`https://kiku.sakimyto.com/data/components.json`](https://kiku.sakimyto.com/data/components.json). Run `bun run site:build` to generate and check all English and Japanese routes in Chromium. The [build report](https://kiku.sakimyto.com/report/) describes what the probes cover.
