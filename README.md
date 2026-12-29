<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/kiku-mark-dark.svg" />
    <img src="assets/kiku-mark-oribe.svg" alt="kiku" width="56" height="56" />
  </picture>
</p>

# kiku: Zero-test UI State Oracle × Design Contract

[![npm version](https://img.shields.io/npm/v/@sakimyto/kiku)](https://www.npmjs.com/package/@sakimyto/kiku) [![MIT license](https://img.shields.io/badge/license-MIT-green)](LICENSE) [![Node.js >=20](https://img.shields.io/badge/node-%3E%3D20-green)](package.json) [![CI](https://github.com/sakimyto/kiku/actions/workflows/ci.yml/badge.svg)](https://github.com/sakimyto/kiku/actions/workflows/ci.yml)

**Press Tab. The checkout button disappears behind a toolbar.** kiku presses the key in a real browser and shows what covered the button. Fix the CSS and run again. `delta` confirms what cleared in one turn.

**Day 0, zero config.** Run `kiku verify`, `kiku init --harness`, or `kiku mcp` against a running app built with plain HTML, Tailwind CSS, shadcn, React, Vue, Next.js, or Astro. You do not need to write test scripts or change your styling stack. kiku opens modals, menus, forms, and dark mode to catch focus escapes, obscured focus, clipping, and low contrast, with source locations when available.

**Optional Design Contract.** Pair the oracle with your existing Tailwind v4 `@theme`, CSS custom properties, `DESIGN.md`, or `kiku.contract.ts`. The oracle reads those layer and token expectations to check project rules and emit deterministic token repair hints verified by `delta`. CSS compilation (`compile`) and component copying (`add`) are frozen compatibility commands, not a Tailwind replacement requirement.

In the [two-route benchmark](#why-a-ui-state-oracle-measured-benchmark), one MCP call caught all 10 seeded defects with 0% false positives on the Clean Twin control. One repair turn took `delta` from 11 findings to 0.

[日本語](README.ja.md) · [Free Web Studio](https://kiku.sakimyto.com/studio/) · [20 AI Bugs & Setup](https://kiku.sakimyto.com/lab/) · [Site & Live Report](https://kiku.sakimyto.com) · [Getting started](docs/getting-started.md) · [Adopting kiku alongside Tailwind](docs/migration-from-tailwind.md)

## Quickstart (30 seconds)

With Node.js 20+, run the local demo without an app. The first Chromium download can take longer.

```sh
npx -y -p @sakimyto/kiku -p playwright-core -c "playwright-core install chromium && kiku demo"
```

[See how Tab escapes a modal dialog](https://kiku.sakimyto.com/lab/#bug=focus-escape) or run `npx kiku demo` after installing kiku and Chromium. The local demo needs no app. Renaming the button leaves `FOCUS_TRAP_ESCAPE` in place. Keeping Tab and Shift+Tab inside clears it. Expect 1 → 1 → 0 findings.

### Check a running app

Use Node.js 20+ in a project you trust. Start a disposable development build and replace the URL with your own.

```sh
npm install -D @sakimyto/kiku playwright-core
npx playwright-core install chromium
npx kiku verify http://localhost:3000 --format pretty --block-mutations always
```

To start the development server and crawl same-origin links in one command, run this with the server stopped.

```sh
npx kiku verify http://localhost:3000 --cmd "npm run dev" --crawl --block-mutations always
```

`verify` clicks controls and exercises forms. Even with mutation blocking, a GET can change data. Use a [test account and disposable data](SECURITY.md). Exit 1 means findings or a failed route, 2 a command error and 3 incomplete coverage without a confirmed error.

## Connect to your AI coding agent (MCP & Skill)

Choose one client. For browser checks, run `npx -y playwright-core install chromium` once. Merge the `kiku` entry into any existing configuration.

**Claude Code**

```sh
claude mcp add kiku -- npx -y -p @sakimyto/kiku -p playwright-core kiku mcp
```

**Codex CLI**

```sh
codex mcp add kiku -- npx -y -p @sakimyto/kiku -p playwright-core kiku mcp
```

**Cursor** (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "kiku": { "command": "npx", "args": ["-y", "-p", "@sakimyto/kiku", "-p", "playwright-core", "kiku", "mcp"] }
  }
}
```

**VS Code** (`.vscode/mcp.json`)

```json
{
  "servers": {
    "kiku": { "type": "stdio", "command": "npx", "args": ["-y", "-p", "@sakimyto/kiku", "-p", "playwright-core", "kiku", "mcp"] }
  }
}
```

The npm package includes an [Agent Skill](skills/kiku/SKILL.md). Ask your agent to run `kiku_verify` on your local test app, fix the reported focus issue and rerun the same check to inspect `delta`.

### Agent verification harness (`init --harness` & `hook`)

`init --harness` installs checks for Claude Code, Cursor, and Codex CLI without adding a design contract unless you request one with `--contract`.
In Codex CLI, enable hooks with `/hooks` or set `hooks = true` under `[features]`.
The stop hook keeps each client’s existing URL. For new hooks, kiku checks the dev script and framework defaults.
If the port or protocol is unclear, pass `--url`. Use `--no-url` to disable live checks.
If the server is offline or Chromium is missing, static checks still run and the hook explains how to resume live checks.

```sh
npx @sakimyto/kiku init --harness
npx @sakimyto/kiku init --harness claude --url http://localhost:3100
```

## Why a UI State Oracle? (Measured Benchmark)

Measured locally at [`588f695`](https://github.com/sakimyto/kiku/blob/588f6953721ceb371aeeedc6682e98c10293fb4f/scripts/moat-benchmark.ts) via `bun run bench:moat` on a 2-route interactive app with 10 distinct defects (9 post-interaction, dark-mode, scroll, empty-submit form, or gradient pixel-contrast bugs + 1 initial-DOM defect) and a paired 0-defect Clean Twin:

| Approach | Tool Calls | Defects Caught (of 10) | Clean Twin FP | Context Payload |
| --- | --- | --- | --- | --- |
| **Initial-DOM Static Linter** | `2` | **`1 / 10` (`10%`)** — misses 9 dynamic / pixel / multi-route defects | `0` | Static CSS geometry only |
| **Generic Browser MCP Loop** (ARIA + PNG screenshots) | `40` | Visual / manual LLM inference only (no contrast/clipping/occlusion math) | — | **`12,566` tokens** (`4,916` ARIA text + `7,650` vision tokens across 10 PNGs) |
| **`kiku_verify` MCP** (`crawl: true`, zero test code) | **`1`** (**40× fewer**) | **`10 / 10` (`100%`)** across 2 crawled routes | **`0` (`0.0%`)** | **`2,095` tokens** (`2.3×` smaller than ARIA text alone, **`6.0×` smaller** with PNGs) + 1-turn `delta` (`11 -> 0`) |

Token counts are estimates. This run used 765 tokens per screenshot and one token per four UTF-16 code units. The ARIA snapshots weighed `19,664` bytes and the serialized kiku response weighed `8,378` bytes. Report size varies with timing fields.

## Free Web Studio & 20 AI UI Bugs Lab

Try both in your browser without signing in. Your input stays in the browser.

- [Free Web Studio](https://kiku.sakimyto.com/studio/) checks pasted HTML, JSX and Tailwind. Copy a fix prompt or use the bookmarklet on a local page.
- [20 AI UI Bugs Lab](https://kiku.sakimyto.com/lab/) lets you compare broken and fixed interactions and generate setup files for your stack.

## Try the CSS example without an app

Save [css-focus.mjs](examples/css-focus.mjs) in an empty directory and run the following commands there. The example starts a temporary loopback server and visits the same page three times.

```sh
npm install --ignore-scripts @sakimyto/kiku@0.1.18 playwright-core@1.65.2
npx playwright-core install chromium
node css-focus.mjs
```

1. Tab reveals a 72px toolbar that covers `#checkout`. The browser reports `FOCUS_OBSCURED`.
2. A thicker outline leaves the same finding ID in `remaining`.
3. Reserving the toolbar height plus a 12px gap on `main` moves the ID into `fixed` and leaves `newlyIntroduced` empty.

[Evidence and limits](docs/css-focus.md) · [Getting started](docs/getting-started.md) · [Release checks](docs/launch-checks.md)

## Check source files and crawl routes

Install `@sakimyto/kiku` as a dev dependency or run it directly with `npx` from your app's root directory so it automatically discovers your app's `kiku.contract.*`, `theme.css`, and `tsconfig.json`.

```sh
npx kiku check src --format pretty
```

Or build from a GitHub checkout with Bun:

```sh
git clone https://github.com/sakimyto/kiku.git
cd kiku
bun install --frozen-lockfile
bun run build
KIKU_CLI="$PWD/dist/cli.js"
cd /path/to/your-app
node "$KIKU_CLI" check src --format pretty
```

Without a `kiku.contract.ts` or `kiku.contract.json`, `check` reports bugs such as conflicting utilities and inert CSS. It does not require style states or ban raw z-index values unless you load a contract or opt in with `--strict-policy`.

For live checks, install Chromium and point kiku at an already running app—or pass `--cmd` to start and tear down your dev server automatically and `--crawl` to discover same-origin routes without extra page loads.

```sh
npx playwright-core install chromium
npx kiku verify http://localhost:5173 --cmd "npm run dev" --block-mutations always --crawl --max-routes 12 --budget 3000 --screenshots-dir .kiku/shots --report-html .kiku/verify.html
```

The oracle probes recognized UI states and measures outcomes such as keyboard focus, clipping, contrast and touch target size. The budget is in milliseconds per route. Use JSON (default) for automation, `--format pretty` for a terminal, or `--format sarif` for code scanning.

### Recheck a dark checkout drawer with your existing CSS

In a checkout built from this source, point `verify` at the file that defines your themes. This example uses the `KIKU_CLI` path above. The new design input flags for `verify` are unreleased.

```sh
node "$KIKU_CLI" verify http://127.0.0.1:5173/cart --theme src/app.css --viewports 1280x800,375x812 --manifest .kiku/manifest.json --block-mutations always --format compact
```

Look for `steps` with a click and `theme:dark`. A candidate like `fix.token = "var(--foreground)"` gives you a value to try on the failing label. Edit the label's color and run the same command. Check its ID in `delta.fixed` and inspect any new findings. If the drawer did not open again, keep the issue open. [How kiku chooses a token and tests the edit](docs/migration-from-tailwind.md#recheck-contrast-across-themes)

## Supported environments and CI

The packed CLI runs on Node.js 20 or newer. CI tests the packed tarball across 8 matrix legs (Ubuntu Linux Node 20/22/24, macOS Node 20/24, and Windows Node 20/22/24), runs Bun 1.4.5 native regression suites on Ubuntu, macOS (including macOS WebKit parity), and Windows, and verifies Chromium, Firefox, and WebKit on Ubuntu.

The [daily maintenance runbook](.loop/kiku-daily.md) covers the development loop and `bun run scripts/audit/daily-security.ts`. The [npm release runbook](docs/npm-release.md) covers stable, beta and OIDC smoke releases.

Use `bun --no-env-file run scripts/audit/daily-loop.ts inspect` to read the local schedule handoff without running a tick. The CI status reflects the last receipt. Scheduled checks bind the scanner, suite counts and benchmark results to the claimed commit. [Exercise the daily safeguards](tests/daily-loop.test.ts) with `bun test tests/daily-loop.test.ts`.

## Checking a real app

Native class extraction resolves imports through `paths`, `baseUrl` and `extends` in `tsconfig.json`. The native compiler emits `bg-clip-*` utilities. Vite, MCP and `compile --watch` reload contracts when a transitive CJS, ESM or TypeScript dependency changes.

The oracle discovers widgets across viewport sizes, including mobile-only drawers. When a button has no `aria-haspopup` hint, kiku checks the visible panel identified by `aria-controls` after activation. A modal dialog gets initial focus, Shift+Tab and Tab containment checks, including drawers reached through native `summary` controls. [Run the browser regressions](tests/controlled-modal.test.ts) with `bun test tests/controlled-modal.test.ts`.

Escape uses a bounded initial observation even when browser paint frames stall. Only measured finite exit motion receives the up-to-350 ms settling allowance. With `--allow-redirects` it waits for navigation to settle before probing the destination. Dense reports shorten `fixHint` at word boundaries to fit the estimated 2,000-token budget. SARIF uses RFC 8089 file URIs.

`bun run bench` detected 13/13 seeded runtime bug classes with 0% false positives on the clean fixture (`skippedComplexBackgroundCount: 0`). In `bun run bench:repair`, one repair iteration reduced runtime errors from 12 to 0 with no new findings. `bun run bench:corpus` verifies **0.0% false positives on the clean corpus fixtures** across 6 realistic multi-state framework archetypes (**React 19 + Radix + Vite `.map`**, **Next.js App Router + glassmorphism**, **Vue 3 SFC 3-step `Tabs -> Modal -> Popover`**, **Astro + gradient + 200% zoom reflow**, **Svelte 5 + form validation + `:hover`**, and **Lit/Shoelace open Shadow DOM**) while catching 100% of seeded dynamic bugs.

### Compare complete runs

If a dialog opener unmounts, kiku keeps testing a linked panel or the one dialog observed opening on that click. If the opener disappears during startup or the panel is ambiguous, the report is partial (`widget-unavailable`). [Dialog rechecks](tests/controlled-modal.test.ts) verify that an untested Escape action cannot clear a previous finding.

A partial run does not emit a `delta` or overwrite the prior complete baseline. A crawl exposes an aggregate `delta` only when every route has a comparable baseline. For dialog focus, menu navigation and Escape failures, kiku requires the same action on the same browser, viewport, trigger and panel. Missing evidence produces `modal-recheck-incomplete` or `overlay-recheck-incomplete` and preserves the previous baseline. Across the same set of requested viewports, a finding keeps its ID until it clears at every width. Its `viewport` field lists the widths still affected. Each browser, viewport set and URL fragment has its own baseline. The first complete run in a new scope or after upgrading a snapshot without a scope establishes that baseline. Returning to a previous scope resumes comparison with its last complete run. If report limits hide a previously reported finding that is still present, `delta-truncated` also withholds the comparison.

Run `bun run bench:menu-repair` to replay the Chromium experiment comparing full and compact MCP reply text across a menu Escape repair. Use `--live` to enter one source edit per arm. [Method and results](docs/concept-and-design.md#menu-repair-experiment)

For repeated MCP checks, pass `format: "compact"` to `kiku_verify` or `kiku_probe_widget`. Save the returned findings and `receipt`, then pass that receipt as `ifMatch` with the same request. The browser runs again. A text reply of `same` (structured result `{"same":true}`) carries forward the previous decision, including any open findings. A changed result returns a fresh snapshot. An incomplete check returns its reasons. Within a snapshot, `delta.remaining: "all"` or `delta.newlyIntroduced: "all"` refers to every listed finding ID. To fetch repair advice for a finding, call `kiku_inspect_violation` with its ID and `detail: "fixHint"`. The default full report includes execution and focus-return times. [Measurement](docs/concept-and-design.md#compact-mcp-recheck)

For repeated checks in one MCP session, add `remember: true` to a compact request. Pass only `{"recheck":"<returned handle>"}` to the same tool on the next call. It reruns the saved URL, routes and options. The handle preserves the evidence for each visit, even after another check of the same URL. Explicit routes keep repeated visits in order. Crawls match saved visits by URL and check newly discovered pages without a prior baseline. If the browser cannot repeat a previously failing action, the result is incomplete. After a change, use the handle in the new snapshot. An incomplete response leaves the previous handle usable. The server keeps the 64 most recently used handles in memory. After eviction or a server restart, send the original request again. [Six-route measurement](docs/concept-and-design.md#remembered-mcp-recheck)

**Fix one page or widget in several steps.** Call `kiku_verify` with `{"url":"http://127.0.0.1:5173/cart","blockMutations":"always","format":"changes"}`. For a single trigger, call `kiku_probe_widget` with `{"url":"http://127.0.0.1:5173/cart","triggerSelector":"#account","format":"changes"}`. Save `findings` by ID and the returned `recheck`. After each edit, send only `{"recheck":"<handle>"}` to the same tool. Each call loads the page again.

- Keep the saved result on `same`, including open findings. On `incomplete`, keep it and retry. A new `findings` array replaces the entire snapshot.
- For a patch, match `base` to the saved handle. Delete IDs in `removed` and replace or add each `upsert` by ID. Save the new handle and metadata. `errors` and `warnings` count **all** remaining findings. An edit can change the failing viewport or source line without changing the ID.

Run `bun run bench:finding-changes` to [replay eight fixes and compare every reconstructed result with the full report](docs/concept-and-design.md#finding-changes).

For a series of fixes, call `kiku_verify` with `{"url":"http://localhost:3000","routes":["/","/settings"],"format":"changes"}`. You can also use `crawl: true`. Save the initial complete snapshot and a working copy. Send only `{"recheck":"<handle>"}` to rerun every route. Apply the reply to the copy associated with that handle.

- For `same` or `incomplete`, keep the last complete snapshot and handle. Retry incomplete checks.
- A complete `routes` list resets both copies. For `changedRoutes`, check that `base` matches the handle and replace each listed route by `scope`, including routes whose findings have cleared.
- For `restored: [0]`, restore the first route from the initial clean snapshot. Indices start at zero. All findings on the listed routes have cleared. `errors` and `warnings` count the remaining findings across all routes. Zero warnings are omitted.

Save each new `recheck` handle. Run `bun run bench:corpus-recheck` to [replay the six-page repair benchmark](docs/concept-and-design.md#changed-routes).

Replay a published React Spectrum menu change in its existing Storybook and PR documentation previews with `bun run bench:menu-previews` (network required). [Scope and results](docs/concept-and-design.md#menu-preview-experiment)

In vertical ARIA menus, `kiku verify` counts visible, enabled `menuitem`, `menuitemcheckbox`, and `menuitemradio` items. With at least two choices, it tries ArrowDown, then ArrowUp if nothing moves. [Browser tests](tests/cross-engine.test.ts)

Use `kiku probe-menu <preview-url> --target "#show"` on a preview where checked items should survive Escape. It checks one previously unchecked item, moves with ArrowDown, dismisses and reopens the menu. A separate browser session repeats the interaction with Tab. The JSON verdict is `retained` (exit 0), `lost` with the missing item names (1), or `inconclusive` (2), for example when Tab also resets the selection. It samples the checked items at reopen and 500 ms later. The command uses Chromium and a shared 15-second observation budget (`--budget <ms>`).

Use `kiku probe-size` on a preview to check a size requirement after one click. The default checks that the observed box keeps its width and height. With `--min-height`, the box can start hidden.

```sh
kiku probe-size "$PREVIEW" --target '#copy' --observe '#copy-card'
kiku probe-size "$PREVIEW" --target '#convert-tab' --observe '#editor' --min-height 240 --viewport 320x900
```

Use unique CSS selectors for the control and box. Chromium must observe the box appear, a boolean ARIA state toggle on the control, or a changed live message inside the box containing the control. The JSON verdict is `met` (exit 0), `violated` (1), or `inconclusive` (2). An unconfirmed click or a change during the 500 ms confirmation window prevents a verdict. Defaults are 1280×800 and `--budget 5000` ms. Run `bun run bench:size-history` from a full clone to [replay two real fixes locally](docs/concept-and-design.md#size-history).

A widget probe selects the requested trigger before page-wide sampling. After an overlay closes, `summary.maxFocusReturnMs` records the longest observed Escape-to-trigger focus return in milliseconds (the requested widget for a scoped probe). Focus is observed for up to 500 ms from the key event, within the route budget. If focus is still missing and an Escape timer or a timer it scheduled is pending, the observation is incomplete. Incomplete observations report `focus-return-timeout` and preserve the last complete baseline without emitting `delta`.

`--report-html` and `--format sarif` map every finding to **WCAG 2.2 (Level A & AA)**, **EU EAA / EN 301 549**, and **JIS X 8341-3:2016** clauses, with 1-click **Copy AI Fix Prompt**, formula-safe **Compliance CSV** download, and an embeddable **Verified by Kiku** badge snippet.

## Official GitHub Action

**Review two local builds.** [Compare keyboard checks on a PR](docs/action-review.md) with `verify --before-url`, or save checks before editing and replay them later. The report distinguishes repairs, persistent failures, new failures and missing controls. The tagged example below runs a static check.

Add this step after checkout. It writes `kiku-results.sarif` and a GitHub Step Summary. For a combined static and live check, start the app first and set `mode: audit` and `url` to its running address.

```yaml
- uses: sakimyto/kiku@v0.1.18
  with:
    mode: check
```

To crawl a running test app with mutation blocking enabled:

```yaml
- uses: sakimyto/kiku@v0.1.18
  with:
    mode: verify
    url: http://127.0.0.1:3000
    crawl: "true"
    max-routes: "12"
    block-mutations: always
```

With `crawl: "true"`, both `verify` and `audit` accept a positive integer for `max-routes`. Only `verify` accepts `block-mutations` (`probe-only` or `always`).

## Demos and feedback

Both demos use the latest stable release from npm. Run `npx -y @sakimyto/kiku@latest --version` to check the version.

### Find a focus bug in the public demo

Run these two commands in an empty directory with Node.js 20+. The first installs Chromium. The second opens the public kiku demo and checks a deliberately broken dialog.

```sh
npx -y playwright-core@1.65.2 install chromium
npx -y --package=@sakimyto/kiku@latest --package=playwright-core@1.65.2 kiku verify https://kiku.sakimyto.com/demo-broken --block-mutations always --budget 6000 --format pretty
```

Look for `FOCUS_TRAP_ESCAPE` on Tab. The dialog lets focus escape to the page behind it, so the command exits with code 1.

Run `bun run bench:upstream` from a checkout to [replay 56 Headless UI changes](docs/upstream-replay.md). Chromium reproduced 52 differences. kiku verified 19 repairs across 18 of the 34 indexed control and action pairs. [Compare local builds with `--emulate-iphone`](docs/action-review.md#check-a-dialog-with-touch) to check listbox taps and dialog scrolling. These checks use Chromium touch emulation. Results on an iPhone or Safari may differ.

Run the repair demo locally. The command installs Chromium if needed. Renaming the button leaves the focus escape in place. Keeping Tab and Shift+Tab inside the dialog clears it. Expect `1 → 1 → 0` findings and exit code 0.

```sh
npx -y --package=@sakimyto/kiku@latest --package=playwright-core@1.65.2 --call "playwright-core install chromium && kiku demo"
```

### Replay a missed bug locally

Press ↑ before the options appear. Does the last option become active? With this build of `@sakimyto/kiku`, `playwright-core` and Chromium installed locally, try a fixed OFP example.

```sh
node --input-type=module -e 'import { createOfpCapsule } from "@sakimyto/kiku"; console.log(JSON.stringify(createOfpCapsule("deferred-listbox-options")))' > capsule.json
npx kiku feedback pack capsule.json --replay
```

`missed` means the replay caught a failure that kiku missed. Each result names the upstream issue behind the capsule under `known`, with the result kiku expects on your platform and engine. After a replay, `registry` is `agrees` when kiku already knows this result, so there is nothing new to report. It is `disagrees` when the result is worth reporting. Where the capsule's own control does not work, `known.verdict` is `no_control`. A replay there exits 2, and its message says whether there is anything new to report. Run `npx kiku feedback gaps` to list the known failure shapes this version misses. The capsule accepts no URLs, logs or free text. Nothing is uploaded.

An `ofp/1` capsule can also use `kind: "package"` to name a public npm package, a pinned version, and an optional pinned repaired version. kiku validates the capsule locally and reports its `known.verdict` as `untracked`. Local replay supports only the built-in presets. It never installs the package, and `--replay` on a package capsule exits 2 after validation.

[Share a test result](https://kiku.sakimyto.com/#beta) · [Public report form](https://github.com/sakimyto/kiku/issues/new?template=beta.yml)

Your AI can prepare a draft. Sharing is optional. GitHub publishes your username and the four choices you approve. Leave out identifying details and skip the report if the account must stay private.

From a source checkout, run `bun run bench:components` to see the interactions and display checks for each reference component. [Try a past regression and triage opt-in reports](docs/component-evidence.md).

[Report a bug or error](https://github.com/sakimyto/kiku/issues/new?template=bug.yml) · [Suggest an improvement](https://github.com/sakimyto/kiku/issues/new?template=idea.yml) · [Report a vulnerability privately](https://github.com/sakimyto/kiku/security/advisories/new)

Please use issues for feedback. Maintainers implement fixes and features. We do not accept external pull requests.

## Examples

- [Zero-Tailwind showcase](examples/showcase-app)
- [Vite + React](examples/vite-react)
- [Next.js](examples/nextjs-app)
- [Tailwind migration and computed-style comparison](examples/tailwind-migration-parity)

## CLI

### Core commands (UI State Oracle & Design Contract)

| Command | What it does |
| --- | --- |
| `init` | Install verification hooks with `--harness [claude\|cursor\|codex\|all]` (with `--url <loopback-url>` or `--no-url`), or scaffold a contract with `--contract`, `--ci`, `--mcp` (writes `.mcp.json`), and `--ai` rules. |
| `verify` | Probe live UI states across one URL, `--routes`, or automatic same-origin `--crawl` (`--max-routes N`), with optional `--cmd "npm run dev"` server lifecycle management, `--screenshots-dir <dir>` visual failure PNG capture, `--report-html <path>` embedded visual evidence, `--browser chromium\|firefox\|webkit`, and `--allow-redirects`. Fails on HTTP 4xx/5xx main documents. |
| `check` | Check source against built-in bug rules and your optional Design Contract (`@theme`, CSS custom properties, `DESIGN.md`, `kiku.contract.ts`), writing the handoff manifest. Use `--include-tests` to scan tests too. |
| `audit` | Combine static findings with a live verification report (`--cmd`, `--crawl`, `--routes`, `--screenshots-dir`, `--report-html`, `--browser`, `--format`, `--allow-redirects`, `--include-tests`). |
| `mcp` | Serve 6 core oracle and contract MCP tools (`kiku_verify`, `kiku_probe_widget`, `kiku_inspect_violation`, `kiku_check`, `kiku_audit`, `kiku_propose_fix`) plus 2 frozen compatibility tools (`kiku_find_component`, `kiku_generate_palette`) with full CLI parity (`crawl`, `maxRoutes`, `routes`, `budgetMs`, `browser`, `allowRedirects`, isolated widget `delta`), contract resources, and the offline 100-component catalog (`kiku://components`) over JSON-RPC stdio. |
| `hook` | Evaluate Claude Code, Cursor, or Codex CLI `post-edit` / `stop` lifecycle hooks from stdin JSON with read-only static checks, optional loopback `--url` browser checks, and loop guards. |
| `demo` | Verify a local dialog before and after a repair in Chromium. |
| `context` | Print contract context for people and coding agents. |
| `doctor` | Check the environment and contract. |
| `feedback` | Validate and replay local OFP capsules (`pack`), list known gaps (`gaps`), or draft a local beta report (`draft`). Nothing is sent. |
| `probe-size` | Check size stability or minimum height after a click on a preview URL. |
| `probe-menu` | Compare checked menu items on reopen after Escape and Tab. |
| `version` | Print the installed version. |

### Frozen / compatibility commands (maintained, not expanded)

| Command | What it does |
| --- | --- |
| `add` | Scaffold any of the 100 zero-dependency verified components into your project (`--format html\|react\|vue`, `--out`, `--list`, `--dry-run`, `--force`). |
| `compile` | Emit contract CSS. Use `--out` to save it, `--scope` to isolate it, `--backend kiku-native --audit [--strict]` to audit CLI-extracted candidate coverage and unresolved dynamic paths without writing files, or `--compare-css <baseline.css> --compare-url <url>` (with optional `--browser`, `--allow-redirects`, and `--compare-report-html`) to diff computed styles including `::before`/`::after`. |
| `typegen` | Generate TypeScript contract declarations. |

Ten unlisted peripheral commands (`palette`, `fmt`, `import`, `bundle`, `diff`, `analyze`, `schema`, `export`, `playground`, `lsp`) remain frozen for backward compatibility and are not expanded. `lift` remains registered and disabled in v0.1.0 (exits `2`).

Exit codes are `0` for success, `1` for findings or a failed route in a multi-route run, `2` for invalid usage or a command-level failure, and `3` for incomplete verification without a confirmed error or failed route. A report can contain both errors and `partial: true` and exit `1`. Multi-route JSON exposes `partial` at the top level and under `summary`. Partial JSON reports include `partialReasons` such as `budget-exhausted` or `disabled-trigger-timeout`.

`check` and `audit` skip `*.test.*`, `*.spec.*` and `__tests__/` by default. For `check`, `audit`, `compile`, `context`, `typegen`, `doctor`, MCP and Vite, theme discovery uses an explicit theme path when available (`--theme <path>` in the CLI or `themeCssPath` in Vite), then `./theme.css`, then a unique CSS entry under the target (or `./src` for the default target) that imports `tailwindcss`. If several entries match, use `--theme` to select one.

Native `compile --backend kiku-native --audit --strict` exits `1` for unresolved class paths. The audit groups them by reason. A `// kiku-dynamic-ok` comment on the diagnostic line or immediately above it acknowledges that location. See [native extraction and CLI diagnostics](docs/getting-started.md#native-extraction-and-cli-diagnostics).

## Four public imports

| Import | Status | Use |
| --- | --- | --- |
| `@sakimyto/kiku` (`.`) | Core | Design Contract loading, static checks, and audit reports. |
| `@sakimyto/kiku/oracle` (`./oracle`) | Core | The live UI state oracle engine and verification options. |
| `@sakimyto/kiku/ui` (`./ui`) | Frozen / compatibility | `kiku()` and contract-bound class helpers. |
| `@sakimyto/kiku/vite` (`./vite`) | Frozen / compatibility | Vite integration. |

Tailwind v4 coexistence is the default. CSS compilation (`compile`) and component copying (`add`) are optional frozen compatibility tools, not a requirement for using the oracle.

### Incremental static checks in an editor

Keep one session per project and pass the complete, ordered source list on every update. The session retains the last source texts and per-file findings in memory. It rereads files missing from the supplied map from disk.

```ts
import { createStaticCheckSession, parseContractBoundary } from "@sakimyto/kiku";

const check = createStaticCheckSession();
const contract = await parseContractBoundary({ designMdPath: "DESIGN.md" });
const sources = new Map([["src/App.tsx", "export const App = () => <button>OK</button>"]]);
const inspect = () => check({ contract, files: [...sources.keys()], inMemoryFiles: sources });

inspect();
sources.set("src/App.tsx", "export const App = () => <button>Save</button>");
console.log(inspect().diagnostics);
```

Treat the compiled contract as immutable. Reparse it when the contract, theme, tokens or design inputs change. Replacing it or changing the working directory or policy invalidates the cache. Each check rebuilds the manifest and checks any saved baseline. CI can keep using the full `kiku check` command.

After `bun run build`, run `node scripts/benchmark-static-session.mjs fixtures/broken-app` to compare CLI startup plus a full scan with repeated single-file edits. It checks each in-memory edit against a fresh scan. Timings exclude editor synchronization and initial cache setup.

## What kiku does not do

- It does not replace Tailwind, shadcn, React, your component library, or business-logic tests. CSS compilation (`compile`) and component scaffolding (`add`) are optional frozen compatibility tools.
- It does not guarantee complete route, state or accessibility coverage. It probes supported states and reports incomplete runs.
- It does not automatically repair your source. `check --fix` and the `lift` codemod are disabled in v0.1.0. Review JSON diagnostics and apply fixes explicitly.

[MIT license](LICENSE) · [Changelog](CHANGELOG.md)

## Reference system and site

[Kiku Reference](design-system/) is the MIT, zero-Tailwind design system used on the official site: **100 verified components** (**65 Zero-JS native HTML/CSS** + **35 opt-in zero-dependency JS extensions**) and **1,414 audited light/dark contrast checks**. Open the [portable starter](design-system/starter/) without npm, query all 100 verified HTML snippets offline through `kiku mcp` (`kiku://components`), or fetch them at [`https://kiku.sakimyto.com/data/components.json`](https://kiku.sakimyto.com/data/components.json). Run `bun run site:build` to generate and check all English and Japanese routes in Chromium. The [build report](https://kiku.sakimyto.com/report/) describes what the probes cover.

The same build exercises Studio's tabs and controls at 320, 768, and 1280px in both themes. Studio shows the actual preview width, and the isolated live audit runs at that same size. Mobile width caps the preview viewport at 375px without widening a smaller screen. The site also declares which header controls should look alike: language and theme switching share a secondary surface, and the language link keeps visible keyboard focus and opens the same page in the other language.

Studio's journey checks cover the cases a static screenshot misses. A same-tab language switch carries form values and the active tool once, in browser session storage, without putting draft text in the URL. A failed handoff leaves the draft on the current page. At 320 × 667px the editor starts within the first screen and remains reachable when moving focus backward after scrolling. The URL tool copies a CLI command without visiting the target. Optional HTML import is separate and inspectable in Check Code, with an undo step for the previous draft.

After a repair, the preview can switch to the earlier code without changing the editor. Studio compares browser findings only after both audits finish at the same preview dimensions and theme. Returning to Check Code restarts an interrupted measurement. If the browser check fails, use **Retry browser check** to recheck the same draft. Markdown reports label pending and unavailable measurements. Scores and SVG badges require a completed browser check. The build tests these journeys in a real browser through [site/studio-journey.ts](site/studio-journey.ts).

## Verified badge & OSS sponsorship

Repositories passing `kiku verify` with 0 static and runtime UI state bugs can display the zero-dependency CDN badge:

```md
[![Verified by Kiku](https://kiku.sakimyto.com/badge/verified.svg)](https://kiku.sakimyto.com)
```

Corporate sponsors keep `kiku` 100% MIT open-source and fund real-browser dynamic oracle & WCAG 2.2 / EU EAA / JIS compliance engineering via [GitHub Sponsors](https://github.com/sponsors/sakimyto):

| Tier | Contribution | Deliverables |
| --- | --- | --- |
| **Gold** | $1,000 / mo | Logo on `kiku.sakimyto.com` & `README`, 24h false-positive priority SLA, quarterly design-contract & EAA/WCAG review |
| **Silver** | $300 / mo | Logo in `README` & release notes, priority issue triage for framework/component adapters |
| **Supporter** | $25 / mo | GitHub Sponsors badge & release recognition |

## Privacy on the documentation site

The public documentation site uses Google Analytics on canonical pages without query strings or fragments. It records only canonical page views and allowlisted interaction counts (`copy_install` and `try_lab`) with fixed categories, never URLs, clipboard text, selectors, or editor input. The tag is absent from the CLI, MCP server, and downloadable starter. Local previews, Global Privacy Control, and Do Not Track skip it.
