# Replay 50 Headless UI changes

The Chromium benchmark exercises all 34 combinations of control and action in the [100-change index](#source-index). A replay means the browser tried the action. A reproduction requires the two builds to behave differently. A verified repair also requires kiku to find the failure and confirm the same action after the fix.

Run from a checkout with Bun, npm and Node.js 20+. The [Headless UI fixture](../fixtures/headlessui/app.jsx) uses React 18.3.1 and pinned releases of Headless UI React. The [tab controls](../fixtures/headlessui/tabs.jsx) use Radix UI Tabs 1.2.4. The fixture has its own lockfile. Its dependencies stay outside the kiku npm package.

```sh
bun install --frozen-lockfile
npm ci --prefix fixtures/headlessui --ignore-scripts --no-audit --no-fund
bunx playwright-core install chromium
bun run bench:upstream
bun run bench:tabs
```

For the 18 shared examples, run `bunx playwright-core install firefox webkit` and then `bun run bench:upstream firefox` or `bun run bench:upstream webkit`. CI runs all three comparisons on Linux. Chromium also runs two touch checks and 30 [direct observations](../scripts/upstream-reference.ts) that depend on fixture-specific events or state.

## What counts as a repair

The [runner](../scripts/bench-upstream.ts) builds both releases of each example in memory and serves them over loopback. A separate Playwright session records focus, visibility, selection, scroll movement, events or caret position. For the 20 examples with an oracle comparison, kiku checks each revision at the same URL and viewport using one engine. The runner requires complete reports, the expected old findings, a clean repaired control and an exact match between old IDs and the repair delta. Unexpected errors or missing checks fail the run.

The runner also serves those builds on separate loopback ports for [PR action review](action-review.md). A second oracle engine checks the action names in `fixedActions` independently of the original session's delta. Home and End are separate actions in a single repair. Direct observations alone earn no repair credit.

The table lists the 20 comparisons that run the oracle in Chromium. The [complete case list](../scripts/upstream-coverage.ts) also identifies each direct observation and both package versions. These examples cover one library and do not establish a general detection or false-positive rate.

| Upstream change | React package versions | Behavior under test | Chromium result |
| --- | --- | --- | --- |
| [3726](https://github.com/tailwindlabs/headlessui/pull/3726) | 2.2.2 → 2.2.3 | Clicking a second menu closes the first and clears its expanded state | Verified repair |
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
| [2471](https://github.com/tailwindlabs/headlessui/pull/2471) | 1.7.14 → 1.7.15 | Typing the visible initial finds a menu item with a decorative prefix | Verified repair |
| [3466](https://github.com/tailwindlabs/headlessui/pull/3466) | 2.1.5 → 2.1.6 | Options in a sibling wrapper receive focus and Tab exits the list | Verified repair |
| [1511](https://github.com/tailwindlabs/headlessui/pull/1511) | 1.6.3 → 1.6.4 | Escape reaches a dialog after its combobox closes | Verified repair |
| [3796](https://github.com/tailwindlabs/headlessui/pull/3796) | 2.2.8 → 2.2.9 | A vertical drag scrolls the second of two dialogs | Verified repair |
| [2889](https://github.com/tailwindlabs/headlessui/pull/2889) | 2.0.0-alpha.1 → 2.0.0 | A horizontal drag scrolls content inside a dialog | Verified repair |

## Reading the results

These runs used Playwright Core 1.66.0. Each row counts the published changes exercised in that engine, including cases where both versions behaved alike. Only the 18 shared fixtures can be compared across engines.

| Browser and environment | Changes tried | Differences reproduced | Repairs verified | Actions verified |
| --- | ---: | ---: | ---: | ---: |
| Chromium on macOS | 50 | 48 | 15 | 16 |
| Firefox on macOS | 18 | 16 | 12 | 12 |
| WebKit on Linux | 18 | 18 | 13 | 14 |

Chromium exercised all 34 indexed combinations, reproduced a difference in 33 and verified a repair in 14. Of the 50 changes, 33 had a direct difference only, and two had no difference for the indexed action. Firefox exercised 16 combinations, reproduced a difference in 14 and verified a repair in 11. Four changes had a direct difference only. Plain Home and End and the retained menu item's callback count were unchanged.

For #3726, both menu buttons share a parent and use non-modal menus. The [sibling check](../src/menu-sibling.ts) requires two visible menus and two expanded buttons after the second click. A repair requires the first menu to close and the second to receive focus. The action review must confirm the same pair.

Five more Chromium comparisons use direct observations only. #2093 checks Shift+Tab with positive tab indices, which still trigger a separate finding in both builds. #2213 checks a controlled tab index below zero. #2708 checks the inactive panel's `aria-hidden` value. #2610 disables a combobox as it opens. For #2712, Tab closes the list in both builds. Moving focus directly to another button closes it only in the newer build. The test checks that blur behavior separately and records the indexed Tab action in `notReproduced`.

The two touch comparisons use [Chromium phone emulation](action-review.md#check-a-dialog-with-touch). A physical iPhone and Safari may differ. Seven examples exercise modal scrolling, including an input, the backdrop, a static panel, smooth scrolling and dismissing one of two dialogs. The two automatic checks require a cancelled drag and a successful wheel scroll on the same surface and axis. The other five use only direct observations.

For [#1835](https://github.com/tailwindlabs/headlessui/pull/1835), clicking a radio in a disabled fieldset stopped selecting it in 1.7.1. Space still selects it on both builds. The test checks both paths and keeps the indexed Space action in `notReproduced`.

The separate typing replay for #3236 requires the old build to raise a TypeError and lose the input. The repaired build must keep the input and filtered option visible. The oracle does not type this value into applications. For #3791, the input and button control the same listbox. Escape correctly leaves focus in the input in both versions. Only the direct replay checks the library's stale styling marker.

## Package boundaries

- [#2889](https://github.com/tailwindlabs/headlessui/pull/2889) uses the affected 2.0.0-alpha.1 prerelease. A comparison with 1.7.19 misses the regression. [#2891](https://github.com/tailwindlabs/headlessui/pull/2891) uses 1.7.17 because the 1.7.18 backport already changes the behavior. Differences across releases can include other changes.
- [#3734](https://github.com/tailwindlabs/headlessui/pull/3734) scrolls to the last virtual option, then filters to an empty list. The fixture pins `@tanstack/react-virtual` to 3.13.6 and 3.13.9 under the respective Headless UI packages. Resolving both to a common later version hides the old deferred exception.
- The changelog lists [#2426](https://github.com/tailwindlabs/headlessui/pull/2426) under 1.7.14. In the published packages, 1.7.14 still notifies during composition. The index uses 1.7.15, where the notification waits for the commit.

## Normal tab controls

`bun run bench:tabs` checks eight healthy Radix UI examples in Chromium. `bun run bench:tabs --full` runs 1,000 distinct combinations of activation mode, orientation, text direction, tab count (6–10), starting position (0–4) and disabled count (0–4). The reference browser checks the next enabled tab and the selection independently. The oracle must observe the key and return a complete, clean report. These are variations of a single component. They are counted separately from upstream fixes.

In manual mode, focus moves while selection stays put. In vertical lists the probe uses ArrowDown. A failed trigger click leaves the check incomplete with `trigger-click-failed`. If the arrow never reaches the tab, the target disappears or the handoff is still pending when observation ends, look for `tab-navigation-incomplete` on a first visit. Incomplete runs without confirmed errors return [exit code 3](getting-started.md#2-check-the-ui-a-browser-renders). They cannot establish a baseline. A missing action or a different key also cannot clear a previous failure.

An arrow key can also scroll the page. Before clicking the next tab in the same list, kiku allows time within the existing budget for the tab to stop moving. The [sticky header regression](../tests/pilot-hardening.test.ts) checks that both panels still report horizontal clipping after the page updates its query string.

## Source index

The [candidate index](../fixtures/headlessui/candidates.tsv) maps 100 distinct pull requests in the [Headless UI React changelog](https://github.com/tailwindlabs/headlessui/blob/eea57cf46fd6767ed1059012f7073b88eb159fba/packages/@headlessui-react/CHANGELOG.md) to suggested actions. Chromium exercises 50 changes. The other 50 are candidates. To promote a candidate, pin both packages, observe the action independently, then assert the old outcome, the repaired control and the exact delta. Keep a direct-only result if kiku cannot prove the repair.

The [coverage summary](../scripts/upstream-coverage.ts) counts distinct control and action pairs separately from changes. `replayedPairs` includes every attempted combination. `reproducedPairs` requires a measured difference and `verifiedPairs` requires an automatic repair for the action. Several changes may exercise the same pair. Home and End contribute two pairs when both work on that platform.

`referenceOnly` identifies cases that run solely in the comparison fixture. `manualOnly` lists differences observed without an automatic repair. `notReproduced` lists actions with no difference. The `uncovered` and `unverified` groups rank remaining work by candidate count, preserving release order for ties.

## Why editing keys need a native control

The probe checks a populated, editable, left-to-right text or search input with a closed list-autocomplete combobox. It tests each key on a plain input in a separate blank browser context first. Only a supported key that the application cancels while leaving the caret in place can produce `KEYBOARD_NAV_BROKEN`. The check keeps text and caret positions in the page and types no characters. It restores the selection when the field remains comparable.

A field that disappears, becomes empty, opens its list or still has pending key work cannot establish that an old finding was fixed. Home and End have separate identities. Repairing one leaves the other visible. See the [local evaluation procedure](component-evidence.md) to compare a real regression in your own environment.
