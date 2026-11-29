# Getting Started with kiku (規矩)

`kiku` compiles a single design contract (`DESIGN.md`, W3C `tokens.json`, Tailwind v4 `@theme`, `kiku.contract.ts`, or `kiku.contract.json` with `extends`) into orthogonal 7-layer CSS and verifies real rendered state transitions in Chromium without handwritten E2E scripts.

## Installation

```bash
npm install kiku
# Optional peer dependency for live runtime browser verification (`kiku verify` / `kiku audit`):
npm install -D playwright-core
```

Note: Static linting, AST folding, Vite/PostCSS/Next.js plugins, `kiku typegen`, `kiku doctor`, and `kiku/primitives` run on Node.js (`>=20`) and Bun with zero browser runtime dependencies.

## 1. Scaffold a WCAG-AA Verified Contract & AI Rules

Pick one of the built-in accessible presets (`minimal`, `editorial`, `industrial`) — or generate a custom WCAG AA/AAA contract directly from your brand color (`--brand "#7c3aed" --high-contrast`) — and optionally generate AI coding rules (`--ai`, writing `AGENTS.md` + `.cursor/rules/kiku.mdc`), an MCP snippet (`--mcp`), and a GitHub SARIF workflow (`--ci`):

```bash
npx kiku init --preset minimal --ci --mcp --ai
# Or generate a brand-driven accessible palette directly:
npx kiku init --brand "#2563eb" --high-contrast --ai
npx kiku palette "#2563eb" --high-contrast --format summary
npx kiku doctor
# Or print editor/agent rules or Draft 2020-12 JSON Schema:
npx kiku context --format cursor
npx kiku schema --kind contract --out .kiku/contract.schema.json
```

## 2. Generate Strict TypeScript Types

Generate `.kiku/kiku.d.ts` so `kiku()` rejects unknown roles and invalid variants at compile time:

```bash
npx kiku typegen --out .kiku/kiku.d.ts
```

Or bind directly in TypeScript via `defineContract` + `createKiku`:

```ts
import { defineContract } from "kiku";
import { createKiku } from "kiku/ui";

const contract = defineContract({
  roles: {
    button: {
      base: ["inline-flex", "items-center", "rounded-md"],
      variants: {
        variant: {
          primary: ["bg-surface-accent", "text-ink-on-accent"],
          ghost: ["bg-surface-canvas", "text-ink-primary"],
        },
      },
      ownedProperties: ["background", "color", "border-radius"],
    },
  },
});

export const ui = createKiku(contract);
// ui("button", { variant: "primary" }, "w-full") -> compiles
// ui("button", { variant: "neon" })              -> TypeScript error
```

## 3. Framework & Bundler Setup

- **Vite (`kiku/vite`)**: Add `kikuVitePlugin({ backend: "kiku-native", treeShake: true, scope: ".kiku-app" })` (optional `scope` isolates `@layer` rules via `@scope`) and `import "virtual:kiku.css"`.
- **esbuild / Bun / tsup (`kiku/esbuild`)**: Add `kikuEsbuildPlugin({ backend: "kiku-native", treeShake: true, minify: true })` to resolve `virtual:kiku.css` and fold `kiku()` calls at bundle time.
- **PostCSS (`kiku/postcss`)**: Add `kikuPostcssPlugin({ content: ["src"], treeShake: true, minify: true })` and write `@kiku;` inside your stylesheet.
- **Next.js (`kiku/next`)**: Wrap config with `withKiku(nextConfig, { backend: "kiku-native", treeShake: true, minify: true })` and import `.kiku/kiku.css`.
- **Custom Element JSX Types (`kiku typegen`)**: `.kiku/kiku.d.ts` automatically adds `JSX.IntrinsicElements` declarations for all 10 `<kiku-*>` tags alongside `kiku()` variant types (pass `--no-jsx` to omit global JSX augmentation).
- **Zero-Framework Web Components (`kiku/elements`) & CDN Bundle (`kiku bundle`)**: Call `defineKikuElements()` (SSR-safe), include `KIKU_ELEMENTS_RUNTIME_SCRIPT`, or run `npx kiku bundle --typed-properties --out-dir dist/kiku` to emit SRI-hashed static CSS/JS assets with 12 accessible Light-DOM widgets (`<kiku-dialog>`, `<kiku-alert-dialog>`, `<kiku-popover>`, `<kiku-tabs>`, `<kiku-menu>`, `<kiku-accordion>`, `<kiku-toast>`, `<kiku-switch>`, `<kiku-tooltip>`, `<kiku-drawer>`, `<kiku-select>`, `<kiku-combobox>`) in plain HTML, Astro, Vue, Svelte, HTMX, or React.
- **Zero-FOUC Theme Switching (`kiku/theme`)**: Inject `getThemeInitScript({ strategy: "class" })` in `<head>` to apply `.dark` / `data-theme` + `color-scheme` before first paint, and bind UI toggles via `createThemeController()`.
- **IDE Language Server (`kiku lsp`) & Class Formatter (`kiku fmt`)**: Configure your editor to launch `npx kiku lsp` over stdio for live static diagnostics, contract role/variant completions, WCAG contrast hover tables, quick-fix code actions, and `textDocument/formatting`, or run `npx kiku fmt src --write` / `--check` in CI.
- **Standalone / Multi-Framework (`.html`, `.astro`, `.svelte`, `.vue`)**: Run `npx kiku compile src --backend kiku-native --tree-shake --watch --minify --out .kiku/kiku.css` (add `--scope ".kiku-app"` for progressive legacy migration).

## 4. Check, Analyze, Import, Report, Contract Diff & Runtime Oracle

```bash
# Import Figma Variables JSON, W3C DTCG, CSS variables, Tailwind v4 @theme, or Tailwind v3 tailwind.config.*
npx kiku import figma-variables.json --out-dir . --write
npx kiku import tailwind.config.ts --out-dir . --write

# Build standalone CDN assets with SHA-256 SRI integrity hashes
npx kiku bundle --typed-properties --out-dir dist/kiku

# Strict release readiness check (Node version, contrast matrix, fresh typegen, 0 static/anti-hack errors)
npx kiku doctor src --strict

# Static multi-framework checks with pretty/SARIF output, autofix, or offline HTML report
npx kiku check src --format pretty --report-html .kiku/check-report.html
npx kiku check src --fix

# Measure role adoption %, unused contract tokens, gzip CSS size, and enforce CI budgets
npx kiku analyze src --tree-shake --format pretty --max-gzip-bytes 8000 --min-adoption 70

# Guard against breaking contract changes & dark/theme contrast regressions in PR CI
npx kiku diff ./contract-v1 ./contract-v2 --fail-on-breaking

# Build an offline interactive playground documenting your contrast matrix & layers
npx kiku playground --out .kiku/playground.html

# Export compiled contract to W3C DTCG, Figma Variables, Tailwind v4 @theme, TypeScript tokens, CSS variables, or scoped CSS
npx kiku export --format dtcg --out tokens.json
npx kiku export --format figma-variables --out figma-variables.json
npx kiku export --format css-vars --out .kiku/tokens.css
npx kiku export --format tailwind-v4 --out theme.css
npx kiku export --format ts --out src/tokens.ts
npx kiku export --format css --scope ".kiku-app" --out .kiku/scoped.css

# Verify live DOM states across single or multiple routes and write an offline HTML report
npx kiku verify http://localhost:3000 --routes /,/settings,/pricing --viewports 1280x800,375x812 --report-html .kiku/verify-report.html
```
