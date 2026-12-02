# Kiku Reference

Kiku Reference is an MIT-licensed, zero-Tailwind design system for ordinary HTML. The official site uses the same contract and reference CSS as the starter. The palette is semantic rather than a raw color palette, with explicit values for light and dark.

- Edit `tokens.ts` for theme values and `kiku.contract.ts` for the 11 role recipes.
- `contrast-pairs.ts` describes permitted color pairings by role, use, and theme. Evaluate any new foreground/surface combination before using it. Each measured pair must meet its declared threshold.
- `reference.css` handles semantic selectors the role compiler does not express, including native backdrop, focus indicators, table cells, and layout for the portable showcase.
- `patterns.ts`, `patterns.js` and `theme.js` are the shared source of the live patterns. Native details works without JavaScript. Tabs use the ARIA automatic-activation pattern, and the native dialog handles Escape plus explicit Tab containment and focus return.

Run `bun run design-system/build.ts` to refresh the tracked MIT [starter](starter/). Run `bun run site:build` to detect starter drift, audit the palettes, build the public downloads, and verify the rendered pages. Both commands use the local kiku source. No release or deployment is implied by a local build.
