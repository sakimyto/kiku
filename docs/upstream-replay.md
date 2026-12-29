# Replay 15 published UI fixes

Run from a checkout with Bun, npm and Node.js 20+. The [Headless UI fixture](../fixtures/headlessui/app.jsx) uses React 18.3.1 and pinned releases of Headless UI React. The [tab controls](../fixtures/headlessui/tabs.jsx) use Radix UI Tabs 1.2.4. The fixture has its own lockfile. Its dependencies stay outside the kiku npm package.

```sh
bun install --frozen-lockfile
npm ci --prefix fixtures/headlessui --ignore-scripts --no-audit --no-fund
bunx playwright-core install chromium
bun run bench:upstream
bun run bench:tabs
```

For additional engines, run `bunx playwright-core install firefox webkit` and pass `firefox` or `webkit` after `bench:upstream`. CI runs the Chromium comparison and exercises the [combobox](../tests/combobox-editing.test.ts) and [tab regression controls](../tests/tab-activation.test.ts) across three engines.

## What counts as a repair

The [runner](../scripts/bench-upstream.ts) builds both releases of each example in memory and serves them over loopback. A separate Playwright session records focus, visibility, selection or caret position. kiku then checks each revision at the same URL and viewport using one engine. The runner requires complete reports, the expected old findings, a clean repaired control and an exact match between old IDs and the repair delta. Errors or missing checks fail the run.

The runner also serves the two builds on separate loopback ports for [PR action review](action-review.md). A second oracle engine checks the action names in `fixedActions` independently of the original session's delta. In Chromium the nine repairs cover ten actions because Home and End are checked separately. The six direct-only examples must have no verified repairs.

The following results were observed on macOS in Chromium with Playwright Core 1.66.0. The upstream links identify the fixes. These are independent examples built from the published packages. Selecting 15 cases from one library cannot establish a general detection or false-positive rate.

| Upstream change | React package versions | Behavior under test | Chromium result |
| --- | --- | --- | --- |
| [1673](https://github.com/tailwindlabs/headlessui/pull/1673) | 1.6.6 → 1.7.0 | Tab exits a menu and reaches the next button | Verified repair |
| [2172](https://github.com/tailwindlabs/headlessui/pull/2172) | 1.7.7 → 1.7.8 | Tab stays inside a dialog with one button | Verified repair |
| [3704](https://github.com/tailwindlabs/headlessui/pull/3704) | 2.2.2 → 2.2.3 | Escape returns focus to an SVG opener | Verified repair |
| [3798](https://github.com/tailwindlabs/headlessui/pull/3798) | 2.2.8 → 2.2.9 | Home and End move the caret in a closed combobox | Verified repair |
| [1424](https://github.com/tailwindlabs/headlessui/pull/1424) | 1.6.1 → 1.6.2 | A child consumes Escape and its parent stays open | Verified repair |
| [3389](https://github.com/tailwindlabs/headlessui/pull/3389) | 2.2.7 → 2.2.8 | Shift+Tab wraps to a disclosure summary inside a modal | Verified repair |
| [2145](https://github.com/tailwindlabs/headlessui/pull/2145) | 1.7.7 → 1.7.8 | After reversing tabs, the controlled index matches the active label | Direct replay only |
| [3721](https://github.com/tailwindlabs/headlessui/pull/3721) | 2.2.2 → 2.2.3 | First and last options are selected for navigation after late registration | Verified repair |
| [3766](https://github.com/tailwindlabs/headlessui/pull/3766) | 2.2.6 → 2.2.7 | Clicking a retained menu item invokes its handler once | Direct replay only |
| [3768](https://github.com/tailwindlabs/headlessui/pull/3768) | 2.2.6 → 2.2.7 | A programmatic button click opens a menu | Direct replay only |
| [3239](https://github.com/tailwindlabs/headlessui/pull/3239) | 2.0.3 → 2.0.4 | Tab crosses a focus guard into a portalled popover | Verified repair |
| [3769](https://github.com/tailwindlabs/headlessui/pull/3769) | 2.2.6 → 2.2.7 | ArrowDown keeps the next item highlighted as a menu scrolls under a stationary pointer | Verified repair |
| [3236](https://github.com/tailwindlabs/headlessui/pull/3236) | 2.0.3 → 2.0.4 | Typing a filter switches to virtual options without crashing | Direct replay only |
| [3791](https://github.com/tailwindlabs/headlessui/pull/3791) | 2.2.7 → 2.2.8 | Escape clears the open marker on an immediate combobox | Direct replay only |
| [3796](https://github.com/tailwindlabs/headlessui/pull/3796) | 2.2.8 → 2.2.9 | A swipe scrolls the second of two open dialogs | Direct replay only, Chromium |

Chromium reproduced all 15 differences and verified nine repairs automatically. Firefox reproduced 12 of its 14 cases and verified eight. Firefox showed no difference for plain Home and End or the retained menu item's callback count. The denominator includes both non-reproductions. The 14 shared cases have no verified WebKit result.

For #3796, Chromium sends the same touch gesture twice. Both releases scroll with the Linux platform value. With the iPhone platform value, only the newer release scrolls. This exercises the library's iOS branch in Chromium. It does not test a physical iPhone. The oracle checks focus and Escape against the newly opened dialog. It does not verify the swipe.

The separate typing replay for #3236 requires the old build to raise a TypeError and lose the input. The repaired build must keep the input and filtered option visible. The oracle does not type this value into applications. For #3791, the input and button control the same listbox. Escape correctly leaves focus in the input in both versions. Only the direct replay checks the library's stale styling marker.

The earlier seven examples used a different setup. For example, the nested menu now consumes Escape and the trigger tracks the ID the dialog actually rendered. Reversing the tabs exposes a controlled index mismatch, and deferring option registration exposes the listbox race. Run both kiku versions against the same fixtures for comparisons.

## Normal tab controls

`bun run bench:tabs` checks eight healthy Radix UI examples in Chromium. `bun run bench:tabs --full` runs 1,000 distinct combinations of activation mode, orientation, text direction, tab count (6–10), starting position (0–4) and disabled count (0–4). The reference browser checks the next enabled tab and the selection independently. The oracle must observe the key and return a complete, clean report. These are variations of a single component. They are counted separately from upstream fixes.

In manual mode, focus moves while selection stays put. In vertical lists the probe uses ArrowDown. A failed trigger click leaves the check incomplete with `trigger-click-failed`. If the arrow never reaches the tab, the target disappears or the handoff is still pending when observation ends, look for `tab-navigation-incomplete` on a first visit. Incomplete runs without confirmed errors return [exit code 3](getting-started.md#2-check-the-ui-a-browser-renders). They cannot establish a baseline. A missing action or a different key also cannot clear a previous failure.

An arrow key can also scroll the page. Before clicking the next tab in the same list, kiku allows time within the existing budget for the tab to stop moving. The [sticky header regression](../tests/pilot-hardening.test.ts) checks that both panels still report horizontal clipping after the page updates its query string.

## Source index

The [candidate index](../fixtures/headlessui/candidates.tsv) maps 100 distinct pull requests in the [Headless UI React changelog](https://github.com/tailwindlabs/headlessui/blob/eea57cf46fd6767ed1059012f7073b88eb159fba/packages/@headlessui-react/CHANGELOG.md) to suggested browser actions. Chromium runs the 15 rows above. Each runnable pair is checked against its indexed release. To promote another candidate, pin both packages, define an independent observation, then assert the old outcome, the repaired control and the exact delta. Keep a direct-only result if kiku cannot prove the repair.

The [coverage summary](../scripts/upstream-coverage.ts) counts distinct control and action pairs separately from fixes. The index contains 34 pairs. Chromium exercises 14. The other engines run the 13 shared pairs. For example, Home and End contribute two pairs but one published fix. A pair with a direct-only replay is exercised even though no repair was verified. `manualOnly` and `notReproduced` list those distinct gaps by change ID. `uncovered` groups the remaining pairs by candidate count, preserving release order for ties. These counts describe this index, with no claim about all possible UI states.

## Why editing keys need a native control

The probe checks a populated, editable, left-to-right text or search input with a closed list-autocomplete combobox. It tests each key on a plain input in a separate blank browser context first. Only a supported key that the application cancels while leaving the caret in place can produce `KEYBOARD_NAV_BROKEN`. The check keeps text and caret positions in the page and types no characters. It restores the selection when the field remains comparable.

A field that disappears, becomes empty, opens its list or still has pending key work cannot establish that an old finding was fixed. Home and End have separate identities. Repairing one leaves the other visible. See the [local evaluation procedure](component-evidence.md) to compare a real regression in your own environment.
