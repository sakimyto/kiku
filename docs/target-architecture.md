# Target architecture: record evidence first, judge it later

Status: proposal for KIKU-R-79, measured on 2026-12-22 against `43ac193` (v0.1.16). It changes nothing in `src/`. Implementation starts only after the owner decides KIKU-U-20.

## The decision

Split the oracle into a recorder and a judge. The recorder opens a disposable copy of the page for each probe, advances the page's clock itself, and saves what the browser did and painted. The judge is a pure function that turns that saved trace into findings.

A prototype of this split already agrees with the current engine on almost every labelled page. The tables below give the exact counts and explain each difference. It also found one false positive that v0.1.16 still reports.

## What limits kiku today

| Measurement | Result | Source |
| --- | --- | --- |
| Hand-written paint model inside the page probe | 7,111 of 14,556 lines, 165 functions | `run.ts baseline` |
| Oracle fixes that correct that model | 176 to 201 of 297 fix titles (59–68%) | `run.ts baseline`, matched by keyword |
| Fixes about timing, and about leaked state | 28 to 48, and 30 to 55 | same |
| Time for CI to accept or reject a rule change | 49 minutes (`verify` job) | [run 50824291079](https://github.com/sakimyto/kiku/actions/runs/50824291079) |
| One page and viewport, browser already running | 0.29 to 0.65 s, 58 to 195 driver round trips | 12 visits to the benchmark pages, load 18 |

The keyword match is approximate. The ranges show how far the split moves when a title that fits two causes is counted under the other one.

The cause is a loop. The probe predicts in JavaScript what the browser will paint. A new CSS shape breaks the prediction and produces a false finding. The fix adds another case to the model, the model gets harder to change, and the next review takes longer. [PR #137](https://github.com/sakimyto/kiku/pull/137) needed 39 review rounds, mostly on clipping. More effort inside this loop makes the model bigger. It does not remove the need for one.

Three assumptions keep the loop running, and none of them is required:

1. The page's state is precious, so every probe must put it back. A disposable page needs no restoring.
2. Time belongs to the browser, so the oracle must guess what happened between two samples. A page whose clock we advance has no gap between samples.
3. Paint cannot be observed cheaply, so it must be modelled. Two screenshots of the same instant answer the question directly.

## What 100x means here

| Measure | Today | Prototype | Target |
| --- | --- | --- | --- |
| Re-judging the 162 labelled exit-motion pages after a rule change | 18 to 31 s (current engine, 6 workers) | 0.05 to 0.25 ms from saved traces | 100x faster than re-running, for every migrated rule |
| Deadline rules one recording can answer | 1 (350 ms) | 100, with 0 of 9,000 verdicts undecided | At least 100 |
| Paint rules written by hand that decide a finding | 165 functions | 0 for clipping and exit feedback | 0 for each migrated check |

The first row holds only when the rule changes. If the recorder changes, the pages must be recorded again, and that is slower than today.

These do not improve 100x, and this design does not claim they do:

- **Checking a page for the first time.** Page load and layout set the floor. The prototype is slower than the current engine: 140 s against 18 to 31 s for the same 162 pages, while running fewer checks. The likely cause is that it photographs every frame of a page that shows no exit feedback. This has not been profiled.
- **Stability.** The current engine is already steady. Three runs over the 162 pages, at machine loads from 19 to 45, gave the same findings on every page.
- **Adoption.** No architecture change brings users. [Section 1.6 of the concept document](concept-and-design.md) defines that measure, and its baseline is still unmeasured.

## The design

```text
request ─▶ plan ─▶ fork ─▶ drive clock and input ─▶ trace ─▶ judge ─▶ findings, delta, source lines
                    │                                 │         │
             one disposable page               immutable,   pure function,
             per probe, never restored         no opinions  violated / held / unknown
```

| Part | Owns | Must not |
| --- | --- | --- |
| Plan | Which control, which keys, which viewport | Decide pass or fail |
| Fork | One browser context per probe | Share a page with another probe |
| Clock | Timers, frames, `Date`, `performance.now`, CSS and script animations | Let real time affect a verdict |
| Trace | When the panel changed, where focus went, when paint changed | Contain a threshold or a finding |
| Judge | Every threshold and rule | Touch a browser |

Paint is compared with a control. To learn whether Escape gave visible feedback, the recorder runs two copies of the page to the same instant, presses Escape in one and an idle key in the other, and compares the pictures. A spinner appears in both and cancels out. To learn whether an ancestor clips a panel, it paints the panel in two colors, lifts the ancestors' clips, and compares the visible area.

### Laws

Each law needs a check that fails when the law is broken. The prototype broke laws 2 and 3 while it was being written, and the checks caught both.

1. The same trace and rule version always give the same verdict.
2. The recorder reads no rule constant. The first version skipped paint for closes after 350 ms. Replaying other deadlines gave 1,084 wrong answers out of 7,500.
3. What was not observed is `unknown`. It is never `held`, and never counts as fixed. The first version reported a healthy focus trap without pressing a key, because its list of focusable elements missed `<summary>`.
4. Real time only limits the work. Reaching the limit gives `unknown`.
5. Reordering probes changes no verdict.
6. A finding about visibility names the pixels that differ.
7. Turning a correct finding into `unknown` is a regression, the same as losing it.

## Options compared

| Option | Evidence | Verdict |
| --- | --- | --- |
| A. Keep correcting the current engine | 98 fix commits since 2026-11-15, and the false positive below | Works case by case, and the loop stays |
| B. Split the large files, same behavior | [`7b994a0`](https://github.com/sakimyto/kiku/commit/7b994a0) cut lines by 50.5%, but syntax tokens by only 6.9% and time by 1.1–1.2x. It was reverted after 80 kinds of unannounced output change | Moves the code, not the constraint |
| C. Save evidence and judge it later, on the browser's own clock | An independent design by another model. It judged 1,200 cases with no error, but 230 (19.2%) stayed undecided because the close fell between two samples | Right split, wrong clock. Kept as the fallback |
| D. Option C with an owned clock, disposable pages and measured paint | Prototype results below | **Recommended** |
| E. Read Chromium's paint log or virtual time through its debugging protocol | Not prototyped. The protocol is Chromium-only | Rejected. kiku must give answers in three engines |
| F. Ask a vision model whether the state looks right | Not prototyped | Rejected. Answers vary between runs and cost tokens |

## Prototype results

Measured on macOS with 18 cores, Playwright Core 1.65.2, Chromium 159, Firefox 159 and WebKit 27.2. Other work kept the machine's load between 16 and 48.

| Check | Chromium | Firefox | WebKit |
| --- | --- | --- | --- |
| Pages whose correct answer is written in the page | 35/35 | 35/35 | 35/35 |
| Published Headless UI releases before and after a fix | 12/12 | 12/12 | 12/12 |
| Exit-motion test pages, agreement with the current engine | 152/162 | not run | not run |
| Clipping test pages, agreement with the current engine | 102/107 | 89/92 | 104/107 |

Six deliberately broken judges were replayed over the first row's traces, and all six were caught. Of the 9,000 deadline verdicts, 4 were wrong. In each, Firefox reported a close at 345.1 ms where the page asked for 345, against a deadline of exactly 345 ms.

**Exit-motion differences.** None of the 162 pages was `unknown`, and recording them twice gave byte-identical traces. The ten differences are:

- Seven pages exist to test the current engine's internals. They replace functions that only that engine calls, so their exit never starts under the prototype.
- One page moves for less than one 60 Hz frame. Whether a screen shows it depends on when the key lands. The current engine accepts it and the prototype does not. The judge needs a rule for this.
- Two pages change very few pixels: a 5 px underline, and a faint edge of about 30 px. The current engine says nothing visible changed. The judge needs a minimum visible size.

The labels lean one way. 156 of the 162 pages have a focus-trap finding and 84 have a late close, but only 2 lose focus on close and none fails to move focus in. The known-answer pages add one case of each per engine.

**Clipping differences.** Across the three engines, 11 results differ:

- Two in Chromium are current-engine errors, described in the next section.
- Three are a disclosure that can be scrolled into view, once per engine. The pixels are clipped, but the current rule accepts it. The judge needs a "reachable by scrolling" fact.
- Three are a panel rotated by 1°, once per engine. The current engine measures 2 px and the pixels show 3 px, either side of the limit.
- Three are parts beyond the viewport, which a viewport screenshot cannot see. `VIEWPORT_CLIPPING` covers two of them today.

**Failures along the way.** Under heavy load Firefox closed itself during two runs. Those pages came back `unknown`, never as a wrong verdict. The unmodified test suite lost Firefox the same way. Four or more parallel page groups were too many for Firefox. Two or three were stable.

## A false positive in v0.1.16

A header with `overflow: clip`, `overflow-clip-margin: 30px`, `transform: translate(0, 0)` and a height of 204 px contains a menu that spans rows 48 to 228. kiku reports `ANCESTOR_CLIPPING` as an error, with 24 px lost.

Chromium paints the whole menu. This was confirmed in the bundled Chromium 159.0.8154.6, in full Chromium with a GPU, and in Google Chrome 159.0.8154.113. The engine asks `elementFromPoint`, and Chromium does not hit-test the strip that it paints there. The strip is therefore visible but does not receive clicks.

[Two tests](../tests/ancestor-clipping.test.ts) currently require the finding in every engine but Firefox: "transformed overflow:clip ancestor follows live browser clip-margin painting" and "transformed overflow:clip with panel clip-path reports true painted loss only". WebKit really does clip the menu, so the finding is correct there.

## Migration

Each stage merges alone and can be undone alone. No stage starts before the previous one passes.

| Stage | Change | Passes when | Undo |
| --- | --- | --- | --- |
| 0 | Run the known-answer pages and broken judges in CI | All three engines answer every page, and every broken judge is caught | Delete the job |
| 1 | Fix the false positive above and correct its two tests | Chromium reports nothing, WebKit still reports the loss, no other finding changes | Revert one commit |
| 2 | Record Escape and focus traces beside the current engine, in CI only | Every difference is explained in three engines and on the 20-app corpus, with no new false error and no more `unknown` than today | Turn recording off |
| 3 | Let the judge decide Escape and focus findings. Delete the old timing code one release later | Output matches stage 2, and a page check takes at most 1.5x today's time | Switch back to the old path |
| 4 | Measure clipping by pixels, but only when layout says a panel crosses an ancestor's clip. Delete the matching paint model | Every labelled clipping page agrees or has a pixel explanation | Switch back to the old path |
| 5 | Explore unmarked buttons in disposable pages and raise the limit of four | Shuffled order gives the same findings, more than 29 widgets are found in the same 20 apps, 0 false errors and at most 9 false warnings | Restore the limit |
| 6 | Compare fixes check by check, so one unfinished check no longer hides the whole delta | No `unknown` is ever reported as fixed | Return to the whole-page rule |

Stop after stage 1 if stage 2 cannot meet its bar. Stages 0 and 1 are useful without the rest.

This differs from the reverted rewrite in three ways. Success is measured in replay time and explained differences, not lines. The old engine stays the authority until each check has been compared page by page. Old code is deleted per check, after its replacement has shipped.

There is no database impact. Traces live in memory, or in files when CI saves them. A saved trace must hold only times, focus locations and pixel counts, never page text, cookies or typed values.

## Not verified

- **Real applications.** The prototype ran on test pages and small Headless UI builds, not on the 20-app corpus. Every probe reloads the page, so slow pages cost more. Stage 2 measures this.
- **Work outside the page clock.** Workers, network responses, video, scroll-driven animations and cross-origin frames still run in real time. Where they affect a result, the recorder must fall back to option C and may answer `unknown`.
- **Pages that differ on every load.** Ads and random content would make the two copies differ. Two idle copies must match first, or paint evidence is `unknown`. The prototype does not check this yet.
- **Server state.** A disposable page does not undo a request the server accepted. The current guards on writes and logout must stay.
- **Windows and Linux.** All results are from macOS.
- **Exit motion in Firefox and WebKit.** Only the known-answer and Headless UI pages ran there.

## Run it again

```sh
bun install --frozen-lockfile
bunx playwright-core install chromium firefox webkit
npm ci --prefix fixtures/headlessui --ignore-scripts --no-audit --no-fund
bun scripts/evidence-experiment/run.ts baseline    # seconds
bun scripts/evidence-experiment/run.ts known       # about 1 minute, three engines
bun scripts/evidence-experiment/run.ts published   # about 1 minute, three engines
bun scripts/evidence-experiment/run.ts labelled    # about 10 minutes, Chromium
```

The prototype is in [`scripts/evidence-experiment`](../scripts/evidence-experiment/run.ts). The npm package does not include it.
