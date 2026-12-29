# kiku feature map

| Area | Implementation | Focused test |
| --- | --- | --- |
| CLI | [The CLI](../src/cli.ts) dispatches `check` for source files, `verify` for live pages, and `audit` for both. [Project source discovery](../src/project-sources.ts) locates the contract, design notes, and theme. | [CLI options](../tests/r2-cli-strict.test.ts) |
| Static UI and layout rules | [The template parser](../src/template-parser.ts) extracts elements and classes. [`runStaticCheck`](../src/static-check.ts) checks contrast, interaction states, parent layout requirements, and clipping against the [compiled contract](../src/contract.ts). | [Static diagnostics](../tests/static-check.test.ts) |
| MCP server | [`kiku mcp`](../src/mcp.ts) handles `tools/list` and `tools/call` over standard input and output. Its tools reuse the static checker and browser engine. | [CLI and MCP](../tests/cli-mcp.test.ts) |
| Browser checks | [`KikuOracleEngine`](../src/oracle.ts) uses Playwright with Chromium by default. It checks focus, keyboard navigation, and dialog behavior after interactions. [Delta reporting](../src/oracle-delta.ts) compares findings across runs. | [Browser checks](../tests/oracle.test.ts) and [engine parity](../tests/cross-engine.test.ts) |
| Documentation site | [The site builder](../site/build.ts) renders [routes](../site/routes.ts) into `site/dist`, checks the generated HTML, and verifies pages in a browser. | [Site build](../tests/site-build.test.ts) |

## Local state

`kiku check` and `kiku audit` default to `.kiku/manifest.json`. With a manifest path, the browser engine stores completed checks in `last-oracle.json` beside the manifest for later comparisons.

## Verification

Run the [package scripts](../package.json) from the repository root. The [CI workflow](../.github/workflows/ci.yml) installs Chromium, Firefox, and WebKit for browser tests.

```sh
bun install --frozen-lockfile
bun run typecheck
bun run build
python3 scripts/check-agent-docs-hygiene.py
bun run scripts/audit/invariants-summary.ts --check
bun run test
```

To run one test file, pass its path to Bun, for example `bun test tests/static-check.test.ts`. Run `bun run site:build` to build and verify the site.
