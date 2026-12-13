# Can a keyboard user see Checkout?

A shopping cart shows a toolbar only after a control receives focus. The initial screenshot looks fine. Pressing Tab puts the checkout button behind the toolbar. A new outline changes the button's style but leaves it covered.

## Run the three visits

Save [css-focus.mjs](../examples/css-focus.mjs) in an empty directory. Read the file before running it. Use Node.js 20 or later.

```sh
npm install --ignore-scripts @sakimyto/kiku@0.1.9 playwright-core@1.65.2
npx playwright-core install chromium
node css-focus.mjs
```

To repeat in other engines, run `npx playwright-core install firefox webkit`, then `node css-focus.mjs firefox` and `node css-focus.mjs webkit`. With a source checkout, build first and run `node examples/css-focus.mjs` from the repository root to exercise that checkout.

The script uses the public Oracle API and serves one page on an ephemeral loopback port. It reads no app files, needs no account and saves no report. Each visit uses the same URL, browser and 800 × 600 viewport. A visit that fails to finish or yields unexpected evidence makes the process exit with an error.

| Visit | CSS change | Expected observation |
| --- | --- | --- |
| Initial | A 72px fixed toolbar enters on `:focus-within` | Tab reaches `#checkout`. The finding names `#toolbar` and reports `FOCUS_OBSCURED`. |
| Cosmetic | Increase the focus outline to 5px | The same ID remains in `remaining`. The toolbar still covers the control. |
| Repaired | Reserve space above the content | The ID moves to `fixed`. No new findings appear. |

IDs are scoped to a route. Compare them within a run. A new loopback port may change them between runs.

```css
/* The toolbar and the content use one height token. */
body { --bar: 72px; }
header { height: var(--bar); }
main { padding-block-start: calc(var(--bar) + 12px); }
```

Use real layout space for content that starts behind a fixed bar. If scrolling hides a control, inspect the scroll container. A sticky header can call for `scroll-padding-top` on a nested list instead of the document. A fixed footer may need space at the end of the scroll range. Recheck both Tab and Shift+Tab.

## Interpret the evidence

The example above works with the published 0.1.9 API. The checks below describe this checkout. Use the same build for both measurements.

- **Full cover.** The probe checks the focused element's center and four corners against the actual hit stack. It requires a solid background covering the visible rectangle, accounts for rounded corners and background clipping, and checks again after two frames.
- **Uncertain paint.** A transparent canvas, a masked layer or a filtered ancestor cannot establish opaque coverage on its own. A skipped measurement supplies no evidence of visibility. Hit testing cannot identify all layers with `pointer-events: none`.
- **Repair.** A previously blocked control must be reached again in the same direction. Removing the control or losing the observation yields `focus-recheck-incomplete` and no delta. Keep the same engine or use the same `--manifest` path for repeated CLI runs.
- **Bounds.** Page-level focus exploration uses the primary viewport, up to 15 forward steps and up to eight reverse steps after scrolling or when replaying a reverse failure. Check the rest of a long form manually. A passing run cannot certify accessibility.
- **Location.** `measured.obscuredBy` names the covering element. A single identifiable edge can also yield `scrollContainer`, `obscurerEdge` and `obscurerInset` in CSS pixels. For a centered overlay, inspect stacking and layout before changing scroll padding.

## Reproduce the checks

From a checkout with dependencies and all three browsers installed, run the following checks.

```sh
bun run build
CI_ALL_ENGINES=1 bun test tests/css-focus.test.ts
KIKU_MEASURE_FOCUS=1 bun test tests/css-focus.test.ts --test-name-pattern 'focus preparation'
```

The last check counts calls to `getComputedStyle` during focus setup and one focused snapshot. It inserts one button and 10,000 unrelated elements. Chromium made 10,014 calls before the change (commit `62bdb38`) and 14 after it. The regression test requires fewer than 100 calls and zero reads on unrelated elements. This counts API calls only. Browser launch, navigation and the rest of the audit are outside the measurement.

For a [bug report](https://github.com/sakimyto/kiku/issues/new?template=bug.yml), include the browser, viewport, key sequence, expected result and the smallest synthetic HTML/CSS that reproduces it. Omit cookies, storage state, private URLs, user data and screenshots of real accounts. Use the [private security channel](../SECURITY.md) for vulnerabilities.
