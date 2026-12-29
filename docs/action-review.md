# Did the interaction get fixed?

Run kiku 0.1.11 or later against a disposable local app without real accounts or sensitive data. Start with a route where you can confirm the failure yourself.

```sh
npm install --ignore-scripts @sakimyto/kiku@0.1.18 playwright-core@1.65.2
npx playwright-core install chromium
```

## Compare two builds

Serve the base build on port 4100 and your change on port 4200. Use the same scheme, loopback host, path, query and fragment. Run this from the directory where you installed kiku.

```sh
npx kiku verify http://127.0.0.1:4200/cart \
  --before-url http://127.0.0.1:4100/cart \
  --viewports 800x600 --budget 6000 --format pretty
```

If a toolbar covered the focused purchase button and the new layout reserves enough room, the report can show `fixed · Tab visibility · 800x600 · #buy`. Increasing just the outline width leaves the same check in `remaining`. Removing the button leaves the comparison incomplete. [Reproduce the CSS problem](css-focus.md).

## Keep a local record across edits

For one running server, record the original build before editing. Keep the file outside the served directory. Pick a fresh filename each time. Kiku will never replace it. A failing initial check exits 1 and can still save evidence. Check that `actionReview.status` is `saved` before proceeding.

```sh
npx kiku verify http://127.0.0.1:4200/cart --budget 6000 --save-actions cart.json
```

After the edit, run the following command at the exact same URL, including the port. Use the same kiku and browser versions, browser engine, target, viewport list and order. Repeat this step on later changes. To monitor a repaired state for regressions, save a fresh recording after confirming the repair.

```sh
npx kiku verify http://127.0.0.1:4200/cart --budget 6000 --compare-actions cart.json
```

The file contains hashed identifiers and scope, action names, viewport sizes, outcomes and a checksum. Anyone with write access can recompute the checksum. Keep the original under your control and never trust a recording supplied by the change under review. The verifier discovers controls afresh. It runs no code from a recording. JSON and SARIF reports may contain route URLs, selectors and source hints. Review them before sharing.

## Check a dialog with touch

Use a checkout with this feature, run `bun install --frozen-lockfile` and `bun run build`, then install Chromium with `bunx playwright-core install chromium`. With two local builds serving the same route, run

```sh
node dist/cli.js verify http://127.0.0.1:4200/cart \
  --before-url http://127.0.0.1:4100/cart --emulate-iphone
```

The flag uses Chromium with Playwright's iPhone 13 viewport, mobile user agent, iPhone platform and touch input. The default budget is 6 seconds. It works with one URL per build. Use the same flag when saving and comparing actions. A desktop run at the same size has a different scope. Confirm device-specific behavior on physical hardware separately.

For an MCP server built from the same checkout, call `kiku_verify` with

```json
{"url":"http://127.0.0.1:4200/cart","emulateIPhone":true,"blockMutations":"always","format":"changes"}
```

After editing the page, send only the returned `recheck` handle. The server keeps the phone profile. If the response is incomplete, retain the previous findings until the same action can run.

**Touch scrolls dialog** checks a focused modal with a single eligible scroll area. The oracle drags along the scroll axis. It reports `MODAL_SCROLL_BLOCKED` only if the page cancelled the trusted touch movement, the area stayed still and a wheel moved the same area along that axis. The report includes `measured.axis` and `deviceProfile`. A repair needs a real touch scroll there. A smaller panel without overflow, a different axis or a missing scroll area cannot clear the finding. The probe skips ambiguous gestures such as sliders, snap scrolling and two-axis panning.

For ambiguous gestures, the report counts skipped modals in `summary.skippedTouchModalCount`, shown as `skippedTouchModals` in compact MCP output and `touch scroll skipped (N)` in pretty output. If the budget runs out before the drag or wheel check, the report sets `partial: true` and lists `budget-exhausted` in `partialReasons`.

## Use it during review

With both builds running, this step uses the built kiku checkout at `./tools/kiku`. Pin the checkout to a trusted revision, install its dependencies and build it there first. Use an isolated runner with read-only repository permissions, no production credentials and no access to sensitive services. The action needs no permission to comment on a PR.

```yaml
- uses: ./tools/kiku
  with:
    mode: verify
    url: http://127.0.0.1:4200/cart
    before-url: http://127.0.0.1:4100/cart
    viewports: 800x600
    budget: 6000
    working-directory: ./tools/kiku
```

For modal touch scrolling, add `emulate-iphone: "true"` under `with` and omit `viewports` for the phone default. Use Chromium in `verify` mode without `crawl` or `routes`. Record baselines with `--emulate-iphone`. The comparison summary counts skipped touch checks. SARIF includes `deviceProfile` and any `skippedTouchModalCount` in `runs[0].properties`.

For a trusted recording on the runner, replace `before-url` with `compare-actions` and its path relative to the working directory. The step summary lists up to 20 checks, with missing actions and failures first. Simple element IDs are visible. Complex selectors are represented by short identifiers. See `runs[0].properties.actionReview` in the SARIF file for the full comparison. An older CLI without comparison support fails the step.

For assistants, run `npx kiku init --ai all` in a project with kiku installed to generate rules for AGENTS.md, Claude, Cursor and Copilot. Existing files are skipped by default. Bare `--ai` still selects AGENTS.md and Cursor. Ask the assistant to report the target, viewport, action and outcome. The JSON field is `actionReview`.

| Outcome | Meaning |
| --- | --- |
| `fixed` | A failing check was observed passing on the new build. |
| `remaining` | The same check failed on both builds. |
| `newlyIntroduced` | A previously passing check now fails. |
| `passed` | The check passed on both builds. |
| `firstPass`, `firstFailure` | First observation, with no prior result for that check. |
| `missing` | A prior action could not be matched. All repair claims are withheld. |

Review covers the oracle's observed focus visibility, tab navigation, dialog containment and entry, closed combobox caret, menu, listbox, Escape and optional touch checks. It cannot infer application-specific callbacks. A matching selector and operation do not prove business identity. Verify that your pages represent the same state. Untested states, skipped checks and unrelated findings carry no repair claim. The current build's ordinary findings still determine errors.

Either visit ending early, a page error, a scope mismatch, a missing action or a baseline with no checks makes the comparison incomplete. Exit codes are 0 for a complete check without errors, 1 for current errors, 2 for bad input or execution failure and 3 for incomplete evidence without current errors.

Review requires a single loopback route. It blocks mutation requests from startup and disables redirects, saved credentials, manifests, crawling and captures. A site can still cause side effects through reads. Run only builds you trust in a disposable environment.

The [popup keyboard checks](../tests/popup-keyboard.test.ts) follow the actual focus target.

- **Menu typeahead** checks a focused menu with a unique visible initial and a decorative letter hidden from assistive technology. Kiku first confirms search works on another item. A failure requires the visible initial to miss and the hidden letter to match. A new search key cannot clear the previous failure.
- **Tab exits listbox** checks options opened by a button. An inert listbox that remains open while Tab bypasses it fails. To confirm a repair, the reopened list must receive focus and Tab must close it and move focus to another control.
- **Tab enters popover** checks an expanded button with a focus guard next to it and an interactive panel rendered elsewhere in the document. A repair requires an observed Tab into that panel. Removing the guard or losing the action leaves a previous failure unconfirmed.
- **Escape returns focus** accepts an editable combobox that already had focus when Escape was pressed on its open list. The auxiliary button must be outside the tab order and both controls must point to that same listbox. Moving focus to another input still fails.
- **Arrow scrolls menu** follows a highlighted menu item across a scroll with a stationary pointer. A failure requires seeing the intended next item become active and then lose its highlight to the item under the pointer. A list that never scrolls cannot confirm a repair.

A non-modal Radix popover allows Tab to leave. Kiku still checks focus on entry, Escape and focus return. Changing a modal into this kind of popup leaves a previous focus trap failure unverified.

Run `bun test tests/action-review.test.ts` after building for the CLI and Action checks. [Replay the published UI fixes](upstream-replay.md) for comparisons against independent observations.
