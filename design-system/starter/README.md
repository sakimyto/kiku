# Kiku Reference starter

A portable, MIT-licensed reference design system. No Tailwind, npm package, or network requests are needed to use the precompiled CSS.

1. Keep `patterns.html`, `kiku.css`, `patterns.js`, and `theme.js` together. Open `patterns.html` in a modern browser or serve the folder on localhost.
2. Copy the HTML for the roles you need. Preserve names, labels, ids, the ARIA relationships and the keyboard script for tabs and dialogs. Text inputs still need labels.
3. Verify the download with `sha256sum -c sha256sums.txt` (macOS: `shasum -a 256 -c sha256sums.txt`).

`tokens.ts` is the editable model. `tokens.json` contains light/dark design tokens and the audited contrast ratios. `kiku.contract.ts` imports the public npm entry point and is usable with a compatible local build or registry release of `@sakimyto/kiku`. The portable CSS includes the compiler output and additional token-driven layout and state selectors. Regenerate this folder in the kiku repository with `bun run design-system/build.ts` after editing the source tokens, contract, CSS or patterns. A standalone CLI compile alone does not reproduce those additional rules.

Get the starter from [Kiku Reference](https://kiku.sakimyto.com/design-system/) after deployment or with `npx degit sakimyto/kiku/design-system/starter` once the default GitHub branch contains it. For another available ref append `#<ref>`. A local branch or a versioned download path does not mean an npm package is published.

[MIT license](LICENSE).
