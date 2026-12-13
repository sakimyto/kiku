# Replay seven published UI fixes

Run from a checkout with Bun, npm and Node.js 20+. The [fixture](../fixtures/headlessui/app.jsx) uses React 18.3.1 and pinned releases of Headless UI React. The fixture has its own lockfile. Its dependencies stay outside the kiku npm package.

```sh
bun install --frozen-lockfile
npm ci --prefix fixtures/headlessui --ignore-scripts --no-audit --no-fund
bunx playwright-core install chromium
bun run bench:upstream
```

For additional engines, run `bunx playwright-core install firefox webkit` and pass `firefox` or `webkit` after `bench:upstream`. CI runs the Chromium comparison and exercises the [combobox regression controls](../tests/combobox-editing.test.ts) across three engines.

## What counts as a repair

The [runner](../scripts/bench-upstream.ts) builds both releases of each example in memory and serves them over loopback. A separate Playwright session records focus, visibility, selection or caret position. kiku then checks each revision at the same URL and viewport using one engine. The runner requires complete reports, the expected old findings, a clean repaired control and an exact match between old IDs and the repair delta. Errors or missing checks fail the run.

The following results were observed on macOS in Chromium with Playwright Core 1.65.2. The upstream links identify the fixes. These are independent examples built from the published packages. Selecting seven cases from one library cannot establish a general detection or false-positive rate.

| Upstream change | React package versions | Behavior under test | Chromium result |
| --- | --- | --- | --- |
| [1673](https://github.com/tailwindlabs/headlessui/pull/1673) | 1.6.6 → 1.7.0 | Tab exits a menu and reaches the next button | Verified repair |
| [2172](https://github.com/tailwindlabs/headlessui/pull/2172) | 1.7.7 → 1.7.8 | Tab stays inside a dialog with one button | Verified repair |
| [3704](https://github.com/tailwindlabs/headlessui/pull/3704) | 2.2.2 → 2.2.3 | Escape returns focus to an SVG opener | Verified repair |
| [3798](https://github.com/tailwindlabs/headlessui/pull/3798) | 2.2.8 → 2.2.9 | Home and End move the caret in a closed combobox | Verified repair |
| [1424](https://github.com/tailwindlabs/headlessui/pull/1424) | 1.6.1 → 1.6.2 | A child consumes Escape and its parent stays open | Direct replay only |
| [2145](https://github.com/tailwindlabs/headlessui/pull/2145) | 1.7.7 → 1.7.8 | Arrow navigation after reinserting a tab | No difference reproduced |
| [3721](https://github.com/tailwindlabs/headlessui/pull/3721) | 2.2.2 → 2.2.3 | Active option after closing and reopening a listbox | No difference reproduced |

Four of the seven cases passed the full repair check on Chromium. The same run on macOS Firefox and WebKit verified three. Neither showed a caret difference on plain Home and End. A direct replay can expose an application-specific difference without establishing a generic rule, such as which component should handle Escape. Cases without an observed version difference stay in the denominator.

## Why editing keys need a native control

The probe checks a populated, editable, left-to-right text or search input with a closed list-autocomplete combobox. It tests each key on a plain input in a separate blank browser context first. Only a supported key that the application cancels while leaving the caret in place can produce `KEYBOARD_NAV_BROKEN`. The check keeps text and caret positions in the page and types no characters. It restores the selection when the field remains comparable.

A field that disappears, becomes empty, opens its list or still has pending key work cannot establish that an old finding was fixed. Home and End have separate identities. Repairing one leaves the other visible. See the [local evaluation procedure](component-evidence.md) to compare a real regression in your own environment.
