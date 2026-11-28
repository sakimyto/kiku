# Getting Started with kiku (規矩)

`kiku` compiles a single design contract (`DESIGN.md`, W3C `tokens.json`, Tailwind v4 `@theme`, and `kiku.contract.ts`) into orthogonal 7-layer CSS and verifies real rendered state transitions in Chromium without handwritten E2E scripts.

## Installation

```bash
npm install kiku
# Optional peer dependency for live runtime browser verification (`kiku verify` / `kiku audit`):
npm install -D playwright-core
```

Note: Static linting, AST folding, Vite/PostCSS/Next.js plugins, `kiku typegen`, `kiku doctor`, and `kiku/primitives` run on Node.js (`>=20`) and Bun with zero browser runtime dependencies.

## 1. Scaffold a WCAG-AA Verified Contract

Pick one of the built-in accessible presets (`minimal`, `editorial`, `industrial`) and optionally generate an MCP snippet (`--mcp`) and GitHub SARIF workflow (`--ci`):

```bash
npx kiku init --preset minimal --ci --mcp
npx kiku doctor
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

- **Vite (`kiku/vite`)**: Add `kikuVitePlugin({ backend: "kiku-native" })` and `import "virtual:kiku.css"`.
- **PostCSS (`kiku/postcss`)**: Add `kikuPostcssPlugin({ content: ["src"], minify: true })` and write `@kiku;` inside your stylesheet.
- **Next.js (`kiku/next`)**: Wrap config with `withKiku(nextConfig, { backend: "kiku-native", minify: true })` and import `.kiku/kiku.css`.
- **Standalone / Multi-Framework (`.html`, `.astro`, `.svelte`, `.vue`)**: Run `npx kiku compile src --backend kiku-native --watch --minify --out .kiku/kiku.css`.

## 4. Check, Autofix, Playground & Runtime Oracle

```bash
# Static multi-framework checks with pretty or SARIF 2.1.0 output
npx kiku check src --format pretty
npx kiku check src --fix

# Build an offline interactive playground documenting your contrast matrix & layers
npx kiku playground --out .kiku/playground.html

# Export compiled contract to W3C DTCG tokens.json or standalone CSS
npx kiku export --format dtcg --out tokens.json

# Verify live DOM states across desktop & mobile
npx kiku verify http://localhost:3000 --viewports 1280x800,375x812
```
