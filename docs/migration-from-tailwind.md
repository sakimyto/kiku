# Migrating from Tailwind CSS + cva + tailwind-merge

`kiku` adopts incrementally across three non-breaking stages without halting product shipping.

## Stage 1: Import Tailwind Config + Static Safety & Zero-Test State Oracle

If you are migrating from Tailwind CSS v3 (`tailwind.config.js` / `tailwind.config.ts`), import your colors, spacing, border radius, and `darkMode` statically via AST (zero code execution) into a WCAG-audited kiku contract:

```bash
npx kiku import tailwind.config.ts --out-dir . --write
```

Or keep your existing Tailwind CSS v4 `@theme` and components unchanged. Add `kiku check` in CI (`--format sarif` / `--report-html`) and `kiku verify` against preview URLs to catch parent-child contrast errors, clipped popovers, trapped modal focus, and raw `z-[999]` leaks.

## Stage 2: Extract `cva()` Recipes with `kiku lift`

Run the AST codemod across TSX components to extract `cva()` definitions into `kiku.contract.ts` role recipes and promote verbose button/input utility strings into static-folded `kiku()` calls:

```bash
npx kiku lift src --write
```

Because `kiku.role.*` and `kiku.layout` occupy disjoint CSS `@layer` buckets enforced at compile time (`ROLE_PROPERTY_OVERRIDE_FORBIDDEN`), you can remove runtime `tailwind-merge` and `cva` overhead.

## Stage 3: Zero-Tailwind `kiku-native` + `kiku/primitives` / `kiku/elements`

Switch `backend` from `"tailwind-v4"` to `"kiku-native"` (with optional `treeShake: true` and `scope: ".kiku-app"`) in Vite (`kiku/vite`), esbuild/Bun (`kiku/esbuild`), PostCSS (`kiku/postcss`), or Next.js (`kiku/next`) — or emit a zero-bundler CDN bundle with `npx kiku bundle` — to ship standalone contract CSS (`@property`, fluid `clamp()`, `:root`, multi-theme overrides, `@container`, `@starting-style`, grid, spacing, 14 primitives, and 12 Light-DOM Web Components).
