# Target architecture: record evidence first, judge it later

Status: proposal for KIKU-R-79, measured on 2026-12-22 against `43ac193` (v0.1.16). It changes nothing in `src/`. Implementation starts only after the owner decides KIKU-U-20.

## The decision

Split the oracle into a recorder and a judge.

- The **recorder** opens a disposable copy of the page for each probe, on the browser's own clock. It saves what the browser did and painted, and how uncertain each time is.
- The **judge** is a pure function that turns the saved trace into `violated`, `held` or `unknown`.

**The prototype is not ready to replace the current engine.** In Chromium it leaves 14 of 162 labelled exit-motion pages (9%) open, where the current engine gives an answer. In Firefox and WebKit it cannot yet prove that an exit showed nothing. It also takes seven to nine times as long as the current engine. Stage 2 below must close those gaps, and the plan stops there if it cannot.

An earlier draft answered open questions with a second copy of the page, whose clock the recorder advanced itself. Two independent reviews broke that idea in different ways, so **the owned clock no longer takes part in any verdict**. [Options compared](#options-compared) gives the evidence.

## What limits kiku today

| Measurement | Result | Source |
| --- | --- | --- |
| Hand-written paint model inside the page probe | About 7,100 of 14,556 lines, 165 functions | `run.ts baseline`, matched by function name |
| Oracle fixes that correct that model | 176 to 201 of 297 fix titles (59–68%) | `run.ts baseline`, matched by title keyword |
| Fixes about timing, and about leaked state | 28 to 48, and 30 to 55 | same |
| Time for CI to accept or reject a rule change | 49 minutes (`verify` job) | [run 50824291079](https://github.com/sakimyto/kiku/actions/runs/50824291079) |

Both matches are approximate. The ranges show how far the split moves when a title that fits two causes is counted under the other one.

The cause is a loop. The probe predicts in JavaScript what the browser will paint. A new CSS shape breaks the prediction and produces a false finding. The fix adds another case to the model, the model gets harder to change, and the next review takes longer. [PR #137](https://github.com/sakimyto/kiku/pull/137) needed 39 review rounds, mostly on clipping.

Three assumptions keep the loop running, and none of them is required:

1. The page's state is precious, so every probe must put it back. A disposable page needs no restoring.
2. A probe must decide while it watches. Saved evidence can be judged later, and judged again.
3. Paint cannot be observed cheaply, so it must be modelled. The browser can stream the frames it painted, and two pictures of the same page answer the question directly.

## What 100x means here

| Measure | Today | Prototype | Target |
| --- | --- | --- | --- |
| Judging the same four rules on the 162 labelled exit-motion pages after a rule change | 99 s to record them again | 0.7 ms for those same traces, including reading them from disk | 100x faster than recording again, for every migrated rule |
| Deadline rules one recording can answer | 1 (350 ms) | 100, with 23% of the answers undecided | At least 100 |
| Paint geometry computed by hand to reach a finding | 165 functions | None for exit feedback or clipping. Clipping still lists the CSS properties that can clip, to choose which ancestors to test | None for each migrated check |

For scale, the current engine visits the same 162 pages in 14 s, and that includes all of its other checks.

The first row comes from separating the judge from the recorder. It has three limits:

- It holds only when a rule changes. At most the timing fixes, 28 to 48 of 297, were of that kind. The larger group, paint fixes, would not be replayed faster. Most of them would stop being needed.
- When the recorder, the browser or the page changes, the traces must be recorded again.
- CI stays at 49 minutes until the migrated tests leave the `verify` job. Replay alone does not shorten it.

These do not improve 100x, and this design does not claim they do:

- **Checking a page for the first time.** Page load and layout set the floor. The prototype took 7 to 9 times as long as the current engine on these pages, while checking only four rules.
- **Stability.** The current engine is already steady. Three Chromium runs over the 162 pages, at machine loads from 19 to 45, gave the same findings on every page.
- **Adoption.** No architecture change brings users. [Section 1.6 of the concept document](concept-and-design.md) defines that measure, and its baseline is still unmeasured.

## The design

```text
request ─▶ plan ─▶ disposable copy ─▶ trace ─▶ judge ─▶ findings, delta, source lines
```

| Part | Owns | Must not |
| --- | --- | --- |
| Plan | Which control, which keys, which viewport | Decide pass or fail |
| Copy | One browser context per probe | Share a page with another probe, or restore it |
| Trace | When the panel changed and how far off that time may be, where focus went, which pixels changed | Contain a threshold or a finding |
| Judge | Every threshold and rule | Touch a browser |

**Time.** Each event carries the interval in which it really happened. That is the longest gap between two looks, plus two of the longest frames seen on that page when an animation is involved. When a deadline falls inside the interval, the answer is `unknown`. A close and a return of focus count only if they still hold 500 ms after Escape, so a panel that comes back has not closed.

**Paint.** The recorder reads the frames that the browser itself streams while the panel closes. It draws the page's own time into a corner of every frame, so each picture says which frame it shows. The page also lists the frames it produced. When every listed frame arrived and none changed, "nothing was shown" is an observation, not a guess. When one is missing, silence stays `unknown`.

A pixel counts as feedback only when it differs from the same page before the key, and from another copy that received an idle key. If the page moves by itself, paint is `unknown`. To learn whether an ancestor clips a panel, the recorder paints the panel in two colors, lifts the ancestors' clips, and compares how strongly each pixel follows the color.

**Gone or not.** The document can say that a panel is open when it has slid off the screen, and that it is closed when a copy still shows. So the recorder also compares the panel's pixels before opening, while open, and at the end. The judge answers only when the document and the screen agree. It also answers `unknown` when another panel of the same role has appeared.

### Laws

Each law needs a check that fails when the law is broken.

| Law | Check today |
| --- | --- |
| 1. The same trace and rules always give the same verdict | `known` judges frozen traces twice |
| 2. The recorder reads no rule constant, and the trace states how long it watched | `known` asks for a deadline beyond that time and expects `unknown` |
| 3. What was not observed is `unknown`, never `held` | `known` removes evidence from every trace. A verdict may become `unknown`. No other change is allowed, and an open rule may not close |
| 4. A verdict holds for every time inside the interval | `known` replays 100 deadlines over fades of known length, and blocks the page in four ways |
| 5. The order of probes changes no verdict | None yet. The current engine breaks this law, as shown below |
| 6. A finding about visibility names the pixels that differ | The trace stores the changed area. Nothing checks it yet |
| 7. Turning a correct finding into `unknown` is a regression, the same as losing it | Each page lists the reasons that may leave a rule open. Any other `unknown` fails the run, rule by rule |

## Options compared

The 77 known-answer pages have the right answer written in the page. Each ran in three engines, so there are 231 answers. The rows below use the same rules.

| Option | Right | Wrong | Unknown | 162 labelled exit-motion pages |
| --- | --- | --- | --- | --- |
| A. Keep correcting the current engine | 143 | 64 | 24 | It supplied the labels |
| **C. Record on the browser's own clock, judge later (recommended)** | 123 | 0 | 108 | Agrees on 138, differs on 10, leaves 14 open |
| D. Record on an owned clock, judge later | 186 | 0 | 45 | Agrees on 149, differs on 10, leaves 3 open |

Read this table with care:

- Most of these pages were written to break the prototype, not to sample real applications, so row A does not measure how good the current engine is. Sixteen of its wrong answers come from fades of 345 ms, which a browser may really finish after the 350 ms limit. Three more are a difference in the rule: on `value-late` the page answers Escape by changing a text, and the [current rule](concept-and-design.md) accepts only motion as feedback. The prototype accepts any visible change. The owner should settle that rule before stage 3.
- Rows C and D show the prototype after its repairs. Zero wrong answers on our own pages is not proof. The prototype had the same score before each review, and each review then found more. Expect that again.

**Why not D.** The owned clock settles more pages, but it is an imitation of the browser, and an imitation is wrong in ways nobody has listed. A clock model invites the same loop as the paint model. The first review broke it with a cancelled frame callback and blocked time, the second with a microtask between two frame callbacks.

**Why not C with D as a backup.** This was the recommendation until the second review. D could answer only what C left open, and only when both saw the panel close at the same time. It had no wrong answer in 168. The reviewer then wrote three pages on which the clocks agree about the close and disagree about focus or paint, and the combination was wrong on all three in every engine. Agreement on one fact says nothing about the others.

D stays useful as a comparison. Stage 2 may record it beside C, but it returns to the verdict path only under a new proposal, after two reviews in a row fail to make it wrong.

Three other options were rejected:

- **Split the large files and keep the behavior.** [`7b994a0`](https://github.com/sakimyto/kiku/commit/7b994a0) cut lines by 50.5%, but syntax tokens by only 6.9% and time by 1.1–1.2x. It was reverted after 80 kinds of unannounced output change. It moves the code, not the constraint.
- **Read Chromium's paint log or virtual time through its debugging protocol.** Not prototyped. kiku must give answers in three engines.
- **Ask a vision model whether the state looks right.** Not prototyped. Answers vary between runs and cost tokens.

An independent design by another model also arrived at option C. On 1,200 cases of its own it made no error and left 230 (19.2%) undecided.

## Prototype results

Measured on macOS with 18 cores, Playwright Core 1.65.2, Chromium 159, Firefox 159 and WebKit 27.2, with other work running.

**One recording, 100 deadlines.** Thirty pages per engine close after a fade of a known length. Their traces were judged against every odd deadline from 251 to 449 ms, 9,000 verdicts in total. The browser's own clock (C) made no error and left 2,087 undecided. The owned clock (D) left none undecided and was wrong on 4. In each of those, Firefox reported a close at 345.1 ms where the page asked for 345, against a deadline of exactly 345 ms.

**Published Headless UI releases.** Three pairs of releases, one on each side of a fix, must give different answers. C and D both do so in three engines, 6 of 6 builds each. Three more pairs (#1424, #3766, #3768) need an action the prototype does not perform. They only show that it stays silent on six more builds.

**Labelled exit-motion pages, Chromium.** Option C agrees with the current engine on 138 of 162 pages, differs on 10 and leaves 14 open. Of those 14, eight close too near to 350 ms, three have something else moving, two show their panel before anyone opens it, and one ran past the 20 s limit. Recording all 162 twice gave the same verdicts on 161 pages and opposite verdicts on none. When the recorder still took single pictures instead of reading the frame stream, 81 pages were open.

The ten that differ are the same ten for options C and D:

- Seven pages exist to test the current engine's internals. They replace functions that only that engine calls, so their exit never starts under the prototype.
- One page moves for less than one 60 Hz frame. Whether a screen shows it depends on when the key lands. The judge needs a rule for this.
- Two pages change very few pixels: a 5 px underline, and a faint edge of about 45 px. The current engine says nothing visible changed. The judge needs a minimum visible size.

The labels lean one way. 156 of the 162 pages have a focus-trap finding and 84 have a late close, but only 2 lose focus on close and none fails to move focus in.

**Labelled clipping pages.** The pixel measure agrees with the current engine on 101 of 107 pages in Chromium, 88 of 92 in Firefox and 103 of 107 in WebKit. The other 14 are:

- Two in Chromium are menus that the current engine calls clipped and Chromium paints in full, described below.
- Three are a disclosure that can be scrolled into view, once per engine. The pixels are clipped, but the current rule accepts it. The judge needs a "reachable by scrolling" fact.
- Three are a panel rotated by 1°, once per engine. The current engine measures 2 px and the pixels show 3 px, either side of the limit.
- Six are `unknown`, two pages in each engine, because part of the panel is outside the viewport and a picture cannot show it.

The Firefox labels come from a run in which two of the 49 tests lost the browser, so 15 pages are missing.

**Broken judges.** Eighteen deliberately broken judges were replayed over the known-answer traces, and all eighteen were caught. The run exits with an error when a judge is missed, an answer is wrong, or a rule is left open for a reason the page does not list.

### What the reviews broke

Each case is now in [`pages.ts`](../scripts/evidence-experiment/pages.ts). Where the cause allowed it, a relative that the reviewer did not use was added.

| Page | Wrong answer before | Repair |
| --- | --- | --- |
| *First review, six wrong answers* | | |
| A frame callback cancels a later one of the same frame | Healthy close reported as late | Only the owned clock was affected |
| The page blocks for 600 ms on `keyup`, or in a message handler | Late close passed | Only the owned clock was affected |
| The menu is replaced by a copy that stays open | Open menu passed | The panel is looked up again, and an unclear identity is `unknown` |
| Only the idle control key repaints the page | Silent exit passed | A pixel must also differ from the page before the key |
| A clipped panel at 40% opacity | 60 lost pixels measured as 0 | Strength is compared with the panel's own, and a part too faint to size is `unknown` |
| Focus returns after 515 ms | Passed | The judge applies the 500 ms limit |
| *Second review, eight wrong answers* | | |
| Three pages cancel a frame callback in a microtask | Focus and paint wrong in both directions | The owned clock left the verdict path |
| The idle key paints the page and Escape clears it | Silent exit passed | The idle key now goes to a copy of its own |
| The menu is created again inside a shadow root | Open menu passed | Open shadow roots are searched |
| The menu comes back after 180 ms | Open menu passed | The recorder always watches for 640 ms |
| Focus never entered the menu, and leaves the trigger on close | Lost focus passed | Only the focus after the close counts |
| 60 px lost at 5% opacity | Measured as 0 | A part too faint to size is `unknown` |

Our own checks found more, and each has a page too:

- Random backgrounds and motion from a worker counted as feedback, and a panel that came back after 50 ms counted as closed.
- In Firefox on a busy machine, one 320 ms fade closed later than two 60 Hz frames could explain, so 3 of 9,000 deadline verdicts were wrong. The allowance now uses the longest frame seen on the page.
- Panels that slid away, or were clipped away, were reported as still open. A copy without a role was reported as closed. The current engine gives the same wrong answers.
- The recorder treated "no mutation, no animation" as proof of silence. A script can change an input's value, a scroll position or a style sheet without either. It now looks at the frames instead.
- The Tab walk stopped after six steps, so a dialog that leaks after its eighth button passed. "Held" now needs a walk all the way round in both directions.
- A dialog that moves focus in after 200 ms was reported as not doing so, and a counter that changes every 400 ms counted as feedback.

The second review also found that the test runner could pass a judge that never decides anything. That is why each page now lists which rules may stay open, and why.

## What this found in v0.1.16

1. **A clipping error with the wrong explanation.** A header with `overflow: clip`, `overflow-clip-margin: 30px`, `transform: translate(0, 0)` and a height of 204 px contains a menu that spans rows 48 to 228. kiku reports `ANCESTOR_CLIPPING` with 24 px lost. Chromium paints the whole menu. This was confirmed in the bundled Chromium 159.0.8154.6, in full Chromium with a GPU, and in Google Chrome 159.0.8154.113. The engine asks `elementFromPoint`, and Chromium does not hit-test the strip it paints there. Nothing is lost from view, but the strip does not receive clicks. [Two tests](../tests/ancestor-clipping.test.ts) currently require this finding in every engine but Firefox. WebKit really does clip the menu, so the finding is correct there.
2. **A finding caused by an earlier probe.** On the `leak` page, focus escapes a modal dialog on Shift+Tab. kiku reports that correctly. It then presses Escape on the same page, with focus already outside, and also reports `ESCAPE_NOT_CLOSED` with the path "click, Escape". Following that path on a fresh page closes the dialog. This breaks law 5.
3. **A false error in Firefox.** On the `cancel-timer` page, the first of two timers due at the same moment closes the menu and cancels the second. kiku reports `ESCAPE_NOT_CLOSED` in Firefox, in 3 of 3 runs. In an untouched Firefox the menu closes after about 20 ms. The cause has not been investigated.
4. **More false errors, in all three engines.** kiku reports `ESCAPE_NOT_CLOSED` for a panel that slides off the screen, is clipped away by its wrapper, or gets `clip-path: inset(100%)`. Its controls may still take focus, which is a real problem, but not the one that is reported. kiku also reports `FOCUS_NOT_MOVED_IN` for a dialog that moves focus in after 200 ms, because it looks once, right after opening.
5. **Silent misses, in all three engines.** kiku does not report a menu that is replaced by a copy that stays open, in the page or in a shadow root, with or without a role. It misses a menu that comes back 180 ms after closing, and focus that leaves the trigger 50 ms after returning to it. It also misses a dialog that lets focus out after its eighth button, because the forward walk stops after six Tab presses.

Whether finding 1 should disappear is a product decision. The recommendation is to report nothing when the strip holds no control, as in this menu, and to report a control that is visible but cannot be clicked when it does.

## Migration

Each stage merges alone. No stage starts before the previous one passes. Code is deleted only in a stage of its own, so every other stage can be undone with a switch.

Three things are fixed before stage 2 starts, and CI reads all of them from the repository:

- **The corpus.** The known-answer pages, the 162 and 107 labelled pages, and the 20 open-source apps behind KIKU-R-77 and KIKU-R-78. The list of those apps is not in the repository today. Stage 2 begins by committing it, with one commit hash per app.
- **The unit.** One rule on one trigger, in one viewport and engine.
- **The difference file.** Every unit where the old and new answers differ, with a reason and the person who approved it. CI fails on a difference that is not listed, and on a listed one that no longer occurs.

| Stage | Change | Passes when | Undo |
| --- | --- | --- | --- |
| 0 | Run `known` in CI, and add checks for laws 5 and 6. The misses of finding 5 are pages there already | The run exits with 0 in three engines, five times in a row | Delete the job |
| 1 | Correct findings 1 to 4 above, one commit each | Chromium no longer claims lost pixels and WebKit still does. The `leak`, `cancel-timer`, `slides-out`, `clipped-away` and `clip-path` pages give no `ESCAPE_NOT_CLOSED`, and `late-entry` gives no `FOCUS_NOT_MOVED_IN`. No other finding changes | Revert that commit |
| 2 | Record Escape and focus traces beside the current engine, in CI only | The difference file is complete, lists no new false error, and the traces leave no more units `unknown` than the current engine does | Turn recording off |
| 3 | Let the judge decide Escape and focus findings behind a switch. The old timing code stays | Findings equal those of stage 2, and the median of five runs, alternating with the old code on the same machine and corpus, is at most 1.5x its time | Turn the switch off |
| 4 | Delete the old timing code, one release after stage 3 | No finding changes on the corpus | Revert the deletion commit, then turn the switch off |
| 5 | Measure clipping by pixels behind a switch, only when layout says a panel crosses an ancestor's clip | The difference file is complete for the 107 labelled pages in three engines, and the time limit of stage 3 holds | Turn the switch off |
| 6 | Delete the matching paint model, one release after stage 5 | No finding changes on the corpus | Revert the deletion commit, then turn the switch off |
| 7 | Explore unmarked buttons in disposable pages behind a switch, and raise the limit of four there | Shuffled order gives the same findings, more than 29 widgets are found in the same 20 apps, 0 false errors and at most 9 false warnings | Turn the switch off, which restores both the shared page and the limit |
| 8 | Compare fixes check by check, so one unfinished check no longer hides the whole delta | No `unknown` is ever reported as fixed | Return to the whole-page rule |

**Stage 2 is the decision point, and today's prototype would fail it.** Three gaps are known:

- **Silence in Firefox and WebKit.** Chromium streamed every frame in these runs, so there the recorder can prove that an exit showed nothing. The other two stream about 25 pictures a second, so the same exit stays `unknown`. Either stage 2 finds a complete stream for them, or the owner accepts that only Chromium reports a silent exit.
- **Closes near the deadline.** An animation can end up to two frames late, so a close seen between 350 and about 400 ms stays open.
- **It is slow.** Nothing measured here shows that 1.5x is reachable. Stage 2 adds recording time to CI, so it needs its own parallel job.

If stage 2 cannot meet its bar, stop. Stages 0 and 1 are useful without the rest.

This differs from the reverted rewrite in three ways. Success is measured in replay time and listed differences, not lines. The old engine stays the authority until each check has been compared. Old code is deleted per check, after its replacement has shipped.

There is no database impact. Traces live in memory, or in files when CI saves them. A saved trace must hold only times, focus locations, pixel counts and the changed area, never page text, cookies or typed values.

## Not verified

- **Real applications.** The prototype ran on test pages and small Headless UI builds, not on the 20 apps. Every probe reloads the page, so slow pages cost more. Stage 2 measures this.
- **A heavily loaded machine.** The intervals assume that a timer is late by no more than the longest gap, and an animation by no more than two of the longest frames. That is an assumption about browsers, not a guarantee. The Firefox error above came from the same assumption with a smaller number.
- **Panels the recorder cannot identify.** It does not search closed shadow roots or child frames. If a copy there also looks different or sits elsewhere, the recorder misses it.
- **What the stamp hides.** The time drawn into the corner covers 160 by 16 px of the page. A change there is not seen. It also adds one element to the copies that are filmed.
- **Pages nobody thought of.** Two reviews found 14 wrong answers in a prototype that passed its own pages each time.
- **Slow motion elsewhere.** The idle copy is watched for 640 ms. A clock that ticks once a second can still change during the close and count as feedback.
- **Server state.** A disposable page does not undo a request the server accepted. The current guards on writes and logout must stay.
- **Windows and Linux.** All results are from macOS.
- **Exit motion in Firefox and WebKit.** Only the known-answer pages and Headless UI ran there, not the 162 labelled pages.

## Run it again

```sh
bun install --frozen-lockfile
bunx playwright-core install chromium firefox webkit
npm ci --prefix fixtures/headlessui --ignore-scripts --no-audit --no-fund
bun scripts/evidence-experiment/run.ts baseline    # seconds
bun scripts/evidence-experiment/run.ts known       # about 6 minutes, three engines
bun scripts/evidence-experiment/run.ts published   # about 30 seconds, three engines
bun scripts/evidence-experiment/run.ts labelled    # about 7 minutes, Chromium
```

`known` and `published` exit with an error when option C gives a wrong or unexpected answer. Wrong answers from the owned clock and the current engine are printed only. `labelled` runs in Chromium only. The Firefox and WebKit clipping figures came from the same measure in a throwaway script. The prototype is in [`scripts/evidence-experiment`](../scripts/evidence-experiment/run.ts). The npm package does not include it.
