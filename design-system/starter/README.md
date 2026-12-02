# Kiku Reference starter

A portable, MIT-licensed design system. The precompiled CSS needs no Tailwind, package install, or network requests.

## Use the starter

1. Open `patterns.html` to try the components. Start with the native examples.
2. Copy the markup and include `kiku.css`. Keep labels, accessibility references, and unique IDs. Give each radio group and exclusive accordion a unique name.
3. Add `<script src="./patterns.js" defer></script>` only for the optional behaviors. `patterns.js` is the standalone behavior entry point. No second script or bundler is needed for those behaviors.
4. Set `data-theme="dark"` on `html` for dark mode. To follow the operating system preference, include `theme.js` instead of setting the attribute.
5. Verify the download with `sha256sum -c sha256sums.txt`. On macOS, use `shasum -a 256 -c sha256sums.txt`.

## Pick the native or scripted pattern

Native CSS tabs use radios and expose radio semantics. Use the scripted ARIA tabs when the interface should expose a tablist. Native dialog buttons use the browser's Invoker Commands API. For browsers without that API, load `patterns.js` for the dialog fallback. The tooltip uses native interest invokers where available and CSS hover and focus where they are not. Popovers and the carousel use browser dismissal and scrolling behavior.

The optional script initializes widgets already in the document when it loads. For a command palette, listen for the bubbling `kiku:command` event and use `event.detail.value` to look up your action. The example reports the selection without acting on real data. Escape closes the open suggestions first. Press Escape again to close the palette. For autocomplete, the bubbling `kiku:choose` event also provides `detail.value` and `detail.label`. Clipboard writes need a secure context and may depend on browser permission.

`tokens.ts` is the editable token model. `tokens.json` contains both themes and their contrast audit. `kiku.contract.ts` imports the public `@sakimyto/kiku` entry point. In the repository, run `bun run design-system/build.ts` to regenerate the full starter. A contract-only compile omits the additional CSS rules.

Get the starter from [Kiku Reference](https://kiku.sakimyto.com/design-system/) or use `npx degit sakimyto/kiku/design-system/starter#<ref>` with a GitHub ref that contains it.

[MIT license](LICENSE).
