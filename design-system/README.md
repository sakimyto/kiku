# Kiku Reference

Kiku Reference is an MIT-licensed design system for plain HTML. The public site and the portable starter share the same 11 semantic roles and the same light and dark tokens.

## Choose an interaction layer

- **Layer 0 uses no JavaScript.** Start with [the native examples](starter/patterns.html#zero-js) and `kiku.css`. Prefer native controls, radio groups, disclosures, popovers, and dialog commands when their semantics fit.
- **Layer 1 adds one dependency-free script.** Use [the extension examples](starter/patterns.html#js-extension) and load `patterns.js` with `defer`. Use true ARIA tabs when you need a tablist, and keep normal radio semantics for the CSS-only panels. Use a native `select` when you do not need a custom listbox.

The custom select and combobox keep the active option visible by scrolling their option list, not the page. This also works without native popovers.

## Use the catalog

On the site, browse Components by purpose or combine keyword search with the implementation filter. Open a component for its live preview, code formats, and related examples. The address fragment (`#component-modal`, for example) links directly to that component. Bug Lab cases use `#bug=...` fragments and link back to the relevant reference components. The site keeps these relationships in [`site/catalog-links.ts`](../site/catalog-links.ts), without duplicating the portable snippets.

Import `catalog` or `componentIndex` from `patterns.ts`. Each entry supplies a stable `id`, `name`, `layer`, `category`, `ariaPattern`, English and Japanese descriptions, and a runnable HTML `snippet`. Use `catalog("zero-js")` or `catalog("js-extension")` to filter by layer. `gallery()` renders the full starter. `showcase(ja)` remains the concise 11-role specimen for existing site consumers.

The snippets have fixed example IDs and form control names. When repeating a specimen on a page, use a unique prefix for each instance. Change the IDs, ID references, and radio or accordion group names together. Pass trusted HTML to builders that accept markup, such as `dialog`, `disclosure`, and `tabs`.

## Change the source

Edit `tokens.ts` for theme values and `kiku.contract.ts` for the 11 role recipes. Use `reference.css` for token-driven layout and state selectors. Record new permitted color and surface pairings in `contrast-pairs.ts`.

Both the starter and site builds stop before writing artifacts when an audited token is non-opaque or a pair falls below its required ratio. A displayed ratio never rounds up into a pass.

Run the following from the repository root:

```sh
bun run design-system/build.ts
bun run typecheck
bun test tests/design-system-interactions.test.ts tests/site-build.test.ts
```

The build refreshes the tracked [starter](starter/). The Chromium tests exercise the distributed HTML with scripts disabled and enabled. Kiku Oracle checks the same artifact in both themes at mobile and desktop widths.
