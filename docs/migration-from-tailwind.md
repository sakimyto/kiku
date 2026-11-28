# Migrating from Tailwind CSS + cva + tailwind-merge

`kiku` adopts incrementally across three non-breaking stages without halting product shipping.

## Stage 1: Static Safety & Zero-Test State Oracle Only

Keep your existing Tailwind CSS v4 `@theme` and components unchanged. Add `kiku check` in CI (`--format sarif`) and `kiku verify` against preview URLs to catch parent-child contrast errors, clipped popovers, trapped modal focus, and raw `z-[999]` leaks.

## Stage 2: Extract `cva()` Recipes with `kiku lift`

Run the AST codemod across TSX components to extract `cva()` definitions into `kiku.contract.ts` role recipes and promote verbose button/input utility strings into static-folded `kiku()` calls:

```bash
npx kiku lift src --write
```

Because `kiku.role.*` and `kiku.layout` occupy disjoint CSS `@layer` buckets enforced at compile time (`ROLE_PROPERTY_OVERRIDE_FORBIDDEN`), you can remove runtime `tailwind-merge` and `cva` overhead.

## Stage 3: Zero-Tailwind `kiku-native` + `kiku/primitives`

Switch `backend` from `"tailwind-v4"` to `"kiku-native"` in Vite (`kiku/vite`), PostCSS (`kiku/postcss`), or Next.js (`kiku/next`) to emit standalone CSS directly from your contract (`:root`, multi-theme overrides, `@container`, `@starting-style`, grid, spacing, and 8 contract-baked primitives).
