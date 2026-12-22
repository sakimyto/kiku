# Target architecture: record evidence first, judge it later

Status: proposal for KIKU-R-79, measured on 2026-12-22 against `43ac193` (v0.1.16). It changes nothing in `src/`. Implementation starts only after the owner decides KIKU-U-20.

## The decision

Split the oracle into a recorder and a judge.

- The **recorder** opens a disposable copy of the page for each probe and saves what the browser did and painted. It first watches the untouched page on the browser's own clock. Only when that leaves a question open does it run a second copy, whose clock it advances itself.
- The **judge** is a pure function that turns the saved trace into `violated`, `held` or `unknown`.
- The second copy may answer an open question. It may never overrule the untouched page.

The first draft relied on the owned clock alone. An independent review broke that prototype with six small pages, and all six reproduced. The design above is the result. [What the review broke](#what-the-review-broke) lists each case.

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
3. Paint cannot be observed cheaply, so it must be modelled. Two pictures of the same instant answer the question directly.

## What 100x means here

| Measure | Today | Prototype | Target |
| --- | --- | --- | --- |
| Judging the same four rules on the 162 labelled exit-motion pages after a rule change | 89 s to record them again | 0.6 ms, including reading the traces from disk | 100x faster than recording again, for every migrated rule |
| Deadline rules one recording can answer | 1 (350 ms) | 100 | At least 100 |
| Paint geometry computed by hand to reach a finding | 165 functions | None for exit feedback or clipping. Clipping still lists the CSS properties that can clip, to choose which ancestors to test | None for each migrated check |

For scale, the current engine visits the same 162 pages in 13 s, and that includes all of its other checks.

The first row comes from separating the judge from the recorder. It does not depend on which clock is used. It has three limits:

- It holds only when a rule changes. At most the timing fixes, 28 to 48 of 297, were of that kind. The larger group, paint fixes, would not be replayed faster. Most of them would stop being needed.
- When the recorder, the browser or the page changes, the traces must be recorded again.
- CI stays at 49 minutes until the migrated tests leave the `verify` job. Replay alone does not shorten it.

These do not improve 100x, and this design does not claim they do:

- **Checking a page for the first time.** Page load and layout set the floor. The prototype is 4 to 7 times slower than the current engine on these pages (75 s against 19 s in one run, 89 s against 13 s in another), while checking only four rules.
- **Stability.** The current engine is already steady. Three Chromium runs over the 162 pages, at machine loads from 19 to 45, gave the same findings on every page.
- **Adoption.** No architecture change brings users. [Section 1.6 of the concept document](concept-and-design.md) defines that measure, and its baseline is still unmeasured.

## The design

```text
request ─▶ plan ─▶ untouched copy ─▶ trace ─▶ judge ─▶ findings, delta, source lines
                                       ▲        │
                                       │        ▼ only if a rule is still unknown
                                       └── copy with an owned clock
```

| Part | Owns | Must not |
| --- | --- | --- |
| Plan | Which control, which keys, which viewport | Decide pass or fail |
| Copy | One browser context per probe | Share a page with another probe, or restore it |
| Owned clock | Timers, frames, `Date`, `performance.now`, CSS and script animations | Overrule the untouched page |
| Trace | When the panel changed and how far off that time may be, where focus went, which pixels changed | Contain a threshold or a finding |
| Judge | Every threshold and rule | Touch a browser |

**Time.** Each event carries the interval in which it really happened. On the browser's own clock, that is the longest gap between two looks, plus two frames when an animation is involved. When the 350 ms deadline falls inside the interval, the answer is open. The owned clock then answers it, but only when both copies saw the panel close at the same time, within 41 ms. Otherwise the result is `unknown`.

**Paint.** To learn whether Escape gave visible feedback, the recorder takes three copies to the same instant: one with Escape, one with an idle key, and one with no key. A pixel counts only when Escape differs from both others. The copies must look the same before the key, and the picture must stand still while the clock does. If not, paint is `unknown`. To learn whether an ancestor clips a panel, the recorder paints the panel in two colors, lifts the ancestors' clips, and compares how strongly each pixel follows the color.

**Identity.** If the opened panel disappears and another panel of the same role takes its place, the recorder does not guess whether it is the same one. The result is `unknown`.

### Laws

Each law needs a check that fails when the law is broken.

| Law | Check today |
| --- | --- |
| 1. The same trace and rules always give the same verdict | `known` judges frozen traces twice |
| 2. The recorder reads no rule constant, and the trace states how long it watched | `known` asks for a deadline beyond that time and expects `unknown` |
| 3. What was not observed is `unknown`, never `held` | `known` removes evidence from every trace. A verdict may become `unknown`, never its opposite |
| 4. Real time that the owned clock missed never becomes a verdict | `known` blocks the page in four ways, and `faults` switches the detector off |
| 5. The order of probes changes no verdict | None yet. The current engine breaks this law, as shown below |
| 6. A finding about visibility names the pixels that differ | The trace stores the changed area. Nothing checks it yet |
| 7. Turning a correct finding into `unknown` is a regression, the same as losing it | `known` counts `unknown` separately, and the owned clock must give the expected reason |

## Options compared

The 56 known-answer pages have the right answer written in the page. Each ran in three engines, so there are 168 answers. The last three rows use the same rules and the same traces.

| Option | Right | Wrong | Unknown | 162 labelled exit-motion pages |
| --- | --- | --- | --- | --- |
| A. Keep correcting the current engine | 119 | 28 | 21 | It supplied the labels |
| C. Record on the browser's own clock, judge later | 108 | 0 | 60 | Agrees on 84, differs on 9, leaves 69 open |
| D. Record on an owned clock, judge later | 141 | 0 | 27 | Agrees on 152, differs on 10 |
| **C, with D only for what C leaves open (recommended)** | 147 | 0 | 21 | Agrees on 152, differs on 10 |

Read row A with care. Most of these pages were written to break the prototype, not to sample real applications, so the row does not measure how good the current engine is. Twelve of its 28 wrong answers are fades of 345 ms, which a browser may really finish after the 350 ms limit.

Read row D with care too. It shows the prototype after its repair. Before that, D was wrong on 8 to 10 of the first 22 counterexample pages in each engine.

The combination is recommended because the owned clock is an imitation, and an imitation can be wrong in ways nobody has listed. `run.ts faults` breaks it on purpose and records all 56 pages again in Chromium each time:

| Deliberate fault | Wrong with D alone | Wrong with the combination |
| --- | --- | --- |
| Cancelled frames still run | 1 | 0 |
| Blocked time not noticed | 4 | 0 |
| Timers 20% late | 3 | 0 |
| Animations 20% fast | 11 | 0 |
| CSS animations left to real time | 6 | 0 |

The combination also caught a fault nobody had planted. On two labelled pages the clocks disagreed by 50 ms, because the owned clock stopped running animations while the page was busy. The answer was `unknown` until that was repaired.

It did not start at zero either. Its first version let seven wrong answers through, because it compared the two clocks too loosely. The 41 ms limit is two frames plus 8 ms of timer slack. The largest difference on healthy pages was 33 ms. It was chosen on these pages, so stage 2 must confirm it on others.

Three other options were rejected:

- **Split the large files and keep the behavior.** [`7b994a0`](https://github.com/sakimyto/kiku/commit/7b994a0) cut lines by 50.5%, but syntax tokens by only 6.9% and time by 1.1–1.2x. It was reverted after 80 kinds of unannounced output change. It moves the code, not the constraint.
- **Read Chromium's paint log or virtual time through its debugging protocol.** Not prototyped. kiku must give answers in three engines.
- **Ask a vision model whether the state looks right.** Not prototyped. Answers vary between runs and cost tokens.

An independent design by another model also arrived at option C. On 1,200 cases of its own it made no error and left 230 (19.2%) undecided.

## Prototype results

Measured on macOS with 18 cores, Playwright Core 1.65.2, Chromium 159, Firefox 159 and WebKit 27.2, with other work running.

**One recording, 100 deadlines.** Thirty pages per engine close after a fade of a known length. Their traces were judged against every odd deadline from 251 to 449 ms, 9,000 verdicts in total. The browser's own clock made no error and left 2,058 undecided. The combination left none undecided and was wrong on 4. In each of those, Firefox reported a close at 345.1 ms where the page asked for 345, against a deadline of exactly 345 ms.

**Published Headless UI releases.** Three pairs of releases, one on each side of a fix, must give different answers. C, D and the combination all do so in three engines, 6 of 6 builds each. Three more pairs (#1424, #3766, #3768) need an action the prototype does not perform. They only show that it stays silent on six more builds.

**Labelled exit-motion pages, Chromium.** The combination agrees with the current engine on 152 of 162 pages and leaves none open. The ten that differ are:

- Seven pages exist to test the current engine's internals. They replace functions that only that engine calls, so their exit never starts under the prototype.
- One page moves for less than one 60 Hz frame. Whether a screen shows it depends on when the key lands. The judge needs a rule for this.
- Two pages change very few pixels: a 5 px underline, and a faint edge of about 45 px. The current engine says nothing visible changed. The judge needs a minimum visible size.

The labels lean one way. 156 of the 162 pages have a focus-trap finding and 84 have a late close, but only 2 lose focus on close and none fails to move focus in.

Recording all 162 twice on the owned clock gave the same trace on 158 pages and the same verdicts on all of them.

**Labelled clipping pages.** The pixel measure agrees with the current engine on 101 of 107 pages in Chromium, 88 of 92 in Firefox and 103 of 107 in WebKit. The other 14 are:

- Two in Chromium are menus that the current engine calls clipped and Chromium paints in full, described below.
- Three are a disclosure that can be scrolled into view, once per engine. The pixels are clipped, but the current rule accepts it. The judge needs a "reachable by scrolling" fact.
- Three are a panel rotated by 1°, once per engine. The current engine measures 2 px and the pixels show 3 px, either side of the limit.
- Six are `unknown`, two pages in each engine, because part of the panel is outside the viewport and a picture cannot show it.

The Firefox labels come from a run in which two of the 49 tests lost the browser, so 15 pages are missing.

**Broken judges.** Twelve deliberately broken judges were replayed over the known-answer traces, and all twelve were caught. The run exits with an error when a judge is missed or an answer is wrong. The first version did not.

### What the review broke

Each case is now in [`pages.ts`](../scripts/evidence-experiment/pages.ts). Where the cause allowed it, a relative that the reviewer did not use was added.

| Page | Wrong answer before | Repair |
| --- | --- | --- |
| A frame callback cancels a later one of the same frame | Healthy close reported as late | Cancellation is honored inside a frame |
| The page blocks for 600 ms on `keyup`, or in a message handler | Late close passed, in Firefox and WebKit | A real-time heartbeat notices blocked time, whatever event started it |
| The menu is replaced by a copy that stays open | Open menu passed | The panel is looked up again, and an unclear identity is `unknown` |
| Only the idle control key repaints the page | Silent exit passed | The third copy, with no key |
| A clipped panel at 40% opacity | 60 lost pixels measured as 0 | Strength is compared with the panel's own, and a part too faint to size is `unknown` |
| Focus returns after 515 ms | Passed | The judge applies the 500 ms limit |

Writing the relatives and the law checks found three more: random backgrounds counted as feedback, a panel that comes back counted as closed, and motion from a worker counted as feedback.

One review pass found six wrong answers in a prototype that had just scored 37 of 37 on its own pages. A clock model invites the same loop as the paint model. That is why the untouched page has the last word.

## What this found in v0.1.16

1. **A clipping error with the wrong explanation.** A header with `overflow: clip`, `overflow-clip-margin: 30px`, `transform: translate(0, 0)` and a height of 204 px contains a menu that spans rows 48 to 228. kiku reports `ANCESTOR_CLIPPING` with 24 px lost. Chromium paints the whole menu. This was confirmed in the bundled Chromium 159.0.8154.6, in full Chromium with a GPU, and in Google Chrome 159.0.8154.113. The engine asks `elementFromPoint`, and Chromium does not hit-test the strip it paints there. Nothing is lost from view, but the strip does not receive clicks. [Two tests](../tests/ancestor-clipping.test.ts) currently require this finding in every engine but Firefox. WebKit really does clip the menu, so the finding is correct there.
2. **A finding caused by an earlier probe.** On the `leak` page, focus escapes a modal dialog on Shift+Tab. kiku reports that correctly. It then presses Escape on the same page, with focus already outside, and also reports `ESCAPE_NOT_CLOSED` with the path "click, Escape". Following that path on a fresh page closes the dialog. This breaks law 5.
3. **A false error in Firefox.** On the `cancel-timer` page, the first of two timers due at the same moment closes the menu and cancels the second. kiku reports `ESCAPE_NOT_CLOSED` in Firefox, in 3 of 3 runs. In an untouched Firefox the menu closes after about 20 ms. The cause has not been investigated.
4. **Two silent misses.** kiku does not report `ESCAPE_NOT_CLOSED` when the menu is replaced by a copy that stays open, or when it comes back 50 ms after closing. This holds in all three engines.

Whether finding 1 should disappear is a product decision. The recommendation is to report nothing when the strip holds no control, as in this menu, and to report a control that is visible but cannot be clicked when it does.

## Migration

Each stage merges alone. No stage starts before the previous one passes. Code is deleted only in a stage of its own, so every other stage can be undone with a switch.

The comparison corpus is fixed before stage 2: the known-answer pages, the 162 and 107 labelled pages, and the 20-app corpus at its pinned versions. The unit of comparison is one rule on one trigger, in one viewport and engine.

| Stage | Change | Passes when | Undo |
| --- | --- | --- | --- |
| 0 | Run `known` and `faults` in CI, and add checks for laws 5 and 6 | No wrong answer in three engines, every broken judge caught, and no wrong answer from a broken clock | Delete the job |
| 1 | Correct findings 1 to 3 above, one commit each | Chromium no longer claims lost pixels and WebKit still does. The `leak` and `cancel-timer` pages give no false `ESCAPE_NOT_CLOSED`. No other finding changes | Revert that commit |
| 2 | Record Escape and focus traces beside the current engine, in CI only, with both clocks | Every differing unit is explained, no new false error, and no more `unknown` units than the current engine has | Turn recording off |
| 3 | Let the judge decide Escape and focus findings behind a switch. The old timing code stays | Output matches stage 2, and a page check takes at most 1.5x today's time | Turn the switch off |
| 4 | Delete the old timing code, one release after stage 3 | No finding changes on the corpus | Revert the deletion commit, then turn the switch off |
| 5 | Measure clipping by pixels behind a switch, only when layout says a panel crosses an ancestor's clip | Every labelled clipping page agrees or has a pixel explanation | Turn the switch off |
| 6 | Delete the matching paint model, one release after stage 5 | No finding changes on the corpus | Revert the deletion commit, then turn the switch off |
| 7 | Explore unmarked buttons in disposable pages behind a switch, and raise the limit of four there | Shuffled order gives the same findings, more than 29 widgets are found in the same 20 apps, 0 false errors and at most 9 false warnings | Turn the switch off, which restores both the shared page and the limit |
| 8 | Compare fixes check by check, so one unfinished check no longer hides the whole delta | No `unknown` is ever reported as fixed | Return to the whole-page rule |

Stage 2 is the decision point. It measures how often the owned clock is needed in real applications. If the browser's own clock settles almost everything there, drop the owned clock and continue with option C. If stage 2 cannot meet its bar, stop. Stages 0 and 1 are useful without the rest.

Speed is the main risk. The prototype is 4 to 7 times slower than the current engine, and nothing measured here shows that stage 3's limit of 1.5x is reachable. Stage 2 also adds recording time to CI, so it needs its own parallel job.

This differs from the reverted rewrite in three ways. Success is measured in replay time and explained differences, not lines. The old engine stays the authority until each check has been compared. Old code is deleted per check, after its replacement has shipped.

There is no database impact. Traces live in memory, or in files when CI saves them. A saved trace must hold only times, focus locations, pixel counts and the changed area, never page text, cookies or typed values.

## Not verified

- **Real applications.** The prototype ran on test pages and small Headless UI builds, not on the 20-app corpus. Every probe reloads the page, so slow pages cost more. Stage 2 measures this.
- **A heavily loaded machine.** The browser's own clock assumes that a page's timers are late by no more than the longest gap it saw. Many short chained timers could exceed that. No wrong answer appeared at machine loads up to about 30.
- **Work outside the page clock.** Blocked time, requests after Escape, and constant motion that ignores the clock are noticed. Web sockets, child frames, and a worker that changes the page only once are not.
- **Faults nobody thought of.** The five clock faults are examples. They do not prove that the combination catches every fault.
- **Pages that notice the clock.** A page can read real time from `event.timeStamp`, and sees its animations as paused rather than running.
- **Server state.** A disposable page does not undo a request the server accepted. The current guards on writes and logout must stay.
- **Windows and Linux.** All results are from macOS.
- **Exit motion in Firefox and WebKit.** Only the known-answer pages and Headless UI ran there, not the 162 labelled pages.

## Run it again

```sh
bun install --frozen-lockfile
bunx playwright-core install chromium firefox webkit
npm ci --prefix fixtures/headlessui --ignore-scripts --no-audit --no-fund
bun scripts/evidence-experiment/run.ts baseline    # seconds
bun scripts/evidence-experiment/run.ts known       # about 2.5 minutes, three engines
bun scripts/evidence-experiment/run.ts faults      # about 1 minute, Chromium
bun scripts/evidence-experiment/run.ts published   # about 30 seconds, three engines
bun scripts/evidence-experiment/run.ts labelled    # about 6 minutes, Chromium
```

`known`, `faults` and `published` exit with an error when an answer is wrong. `labelled` runs in Chromium only. The Firefox and WebKit clipping figures came from the same measure in a throwaway script. The prototype is in [`scripts/evidence-experiment`](../scripts/evidence-experiment/run.ts). The npm package does not include it.
