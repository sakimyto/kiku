# Changelog

## 0.4.0 (Phase 5)
- Added W3C Design Tokens Community Group (`tokens.json`) bidirectional import/export (`src/dtcg.ts`, `kiku export --format dtcg|css|json`).
- Added multi-brand and high-contrast multi-theme CSS variable compilation (`emitTokenVariables` supporting custom `[data-theme="..."]`, `.theme-*`, and `@media (prefers-contrast: more)`).
- Added zero-server interactive contract playground generator (`kiku playground`, `src/playground.ts`) verified by `KikuOracleEngine`.
- Updated MCP server (`kiku://contract/matrix` resource + version `0.4.0`) and added open-source onboarding guides.

## 0.3.0 (Phase 4)
- Added PostCSS (`kiku/postcss`) and Next.js/Webpack (`kiku/next`) zero-dependency integrations.
- Added curated WCAG-AA presets (`minimal`, `editorial`, `industrial`), `kiku init --ci` GitHub SARIF workflow generator, `kiku doctor`, and `kiku compile --watch`.
- Extended `kiku-native` utilities (`w-1/2`, `h-dvh`, `grid-cols-[...]`, `grid-rows-*`, `divide-y`, `starting:`, `peer-focus:`, `first:`/`last:`, `backdrop-blur-*`).
- Expanded `kiku/primitives` to 8 components with `accordionAttrs`, `toastAttrs`, `toHtmlAttrs`, and `toReactProps`.

## 0.2.0 (Phase 3)
- Added Node.js (`>=20`) + Bun dual ESM build (`dist/*.js` + `dist/*.d.ts`) and isolated zero-browser core boundary (optional lazy-loaded `playwright-core`).
- Added compile-time strict `createKiku(defineContract(...))` and `kiku typegen`.
- Added `.html`, `.htm`, `.astro`, `.svelte`, and `.vue` template checking, `minifyCss` (`--minify`), SARIF 2.1.0 / Pretty formatters, `kiku check --fix`, and closed-loop repair benchmark.

## 0.1.0 (Phase 0 - Phase 2)
- Initial orthogonal 7-layer CSS compiler (`tailwind-v4` & `kiku-native`), AST `kiku()` static folder, `kikuVitePlugin`, `kiku lift`, 6 UI primitives, zero-Tailwind showcase, and Playwright state-crawl oracle + MCP server.
