# Target architecture: record evidence first, judge it later

Status: proposal for KIKU-R-79, measured on 2026-12-22 against `43ac193`, six commits after the v0.1.16 release. Below, "v0.1.16" means that commit. The last independent review ended with "needs fixes", and no review has covered the corrections made after it. It changes nothing in `src/`. On 2026-12-22 the owner approved stage 1 alone (KIKU-U-20, tracked as KIKU-R-80), and [it did not pass](#stage-1-did-not-pass). Every other stage is on hold.

## The decision

Split the oracle into a recorder and a judge.

- The **recorder** opens a disposable copy of the page for each probe, on the browser's own clock. It saves what the browser did and painted, and how uncertain each time is.
- The **judge** is a pure function that turns the saved trace into `violated`, `held` or `unknown`. It gives one of the first two only when [every piece of evidence for it](#what-each-answer-needs) is in the trace.

**The prototype is not ready to replace the current engine, and it does not yet keep its own promise.** It gave no wrong answer on our own pages, but it left 181 to 191 of 309 page and engine combinations open, and 36 or 37 of the 162 labelled pages. A fourth independent review then found [eleven more pages](#what-the-fourth-review-broke) on which it answers wrongly or without its evidence. They are recorded here and not repaired.

**Recommendation: approve stage 1 alone, and hold every stage that builds on the prototype.** [Stage 1](#migration) corrects confirmed errors in v0.1.16 and needs nothing from the prototype. The split into recorder and judge pays off only once the answers can be trusted, and four reviews in a row say that they cannot be yet. Stage 2 now has a condition that must be met before it starts.

Four independent reviews each broke the version they were given:

- The first two broke a second copy of the page whose clock the recorder advanced itself. **The owned clock is gone.** [Options compared](#options-compared) gives the evidence.
- The third found that the judge answered whenever none of its listed doubts applied. Every page nobody had thought of therefore got a confident answer. **The judge now works the other way round** and names the evidence that an answer needs. That costs answers. It is why more pages are open than in the previous version.
- The fourth supported the split and repeated the replay figures. It also showed that naming the evidence is not enough, because a recorded fact can mean something other than what the table says.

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
| Judging the same four rules on the 162 labelled exit-motion pages after a rule change | 144 s to record them again | 6.7 ms for those same traces, including reading them from disk | 100x faster than recording again, for every migrated rule |
| Deadline rules one recording can answer | 1 (350 ms) | 100, with 39% to 44% of the answers undecided | At least 100 |
| Paint geometry computed by hand to reach a finding | 165 functions | None for exit feedback or clipping. Clipping still lists the CSS properties that can clip, to choose which ancestors to test | None for each migrated check |

For scale, the current engine visits the same 162 pages in 23 s, and that includes all of its other checks.

The first row comes from separating the judge from the recorder. It has three limits:

- It holds only when a rule changes. At most the timing fixes, 28 to 48 of 297, were of that kind. The larger group, paint fixes, would not be replayed faster. Most of them would stop being needed.
- When the recorder, the browser or the page changes, the traces must be recorded again.
- CI stays at 49 minutes until the migrated tests leave the `verify` job. Replay alone does not shorten it.

These do not improve 100x, and this design does not claim they do:

- **Checking a page for the first time.** Page load and layout set the floor. The prototype took five to ten times as long as the current engine on these pages, depending on the run, while checking only four rules.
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

**Time.** Each event carries the interval in which it really happened. That is the longest gap between two looks, plus two of the longest frames seen on that page when an animation is involved. When a deadline falls inside the interval, the answer is `unknown`. The state that counts is the one 500 ms after the key, or at the deadline when that is later, so a panel that comes back has not closed. The deadline for closing plays no part in any other rule.

**Pictures.** The recorder reads the frames that the browser itself streams. The page's own time is drawn into a corner of every frame by a style sheet, without a new element, so each picture says which frame it shows. The page also lists the frames it produced, so a missing picture is known to be missing. For each picture the recorder measures how much of the panel is there, how much is gone, and which pixels changed. It compares with the page as it looked before the trigger got the focus and again before the click, because a focus ring that comes and goes is not part of the panel.

**Two copies.** Escape is pressed in a copy with the time stamp and in one with nothing added. Both must tell the same story, because a stamp can change a page or hide a corner of it. A third copy gets an idle key. It shows what the page does by itself or on any key.

**Clipping.** To learn whether an ancestor clips a panel, the recorder paints the panel in two colors, lifts the ancestors' clips, and compares how strongly each pixel follows the color.

### What each answer needs

An answer without all of its evidence is a defect, whatever the page. Anything else is `unknown`, with the reason. The prototype still has such defects, listed under [the fourth review](#what-the-fourth-review-broke).

| Answer | Evidence |
| --- | --- |
| Every rule | Which panel the click opened. It was not visible before the click, and it is the one that the trigger names or the only one that appeared |
| `FOCUS_NOT_MOVED_IN`, either way | Where focus was at least 500 ms after the dialog opened |
| `FOCUS_TRAP_ESCAPE` violated | Focus was on something else in the page 500 ms after a Tab press, while the document said "open" and a picture showed the panel |
| `FOCUS_TRAP_ESCAPE` held | In both directions, focus came back to an element it had been on and was inside at every settled look, the last one 500 ms after the last key. A picture showed the panel |
| `ESCAPE_NOT_CLOSED` violated, never closed | 500 ms after Escape the document said "open" in both copies, and the last picture showed the panel |
| `ESCAPE_NOT_CLOSED` violated, too late | In both copies even the earliest possible time was after the deadline, and a picture after the deadline showed the panel |
| `ESCAPE_NOT_CLOSED` violated, silent | The panel closed after more than 34 ms. A picture of every frame until then arrived, and none differed from the page before the key. The copy without a stamp showed nothing else either |
| `ESCAPE_NOT_CLOSED` held | In both copies even the latest possible time was before the deadline. A picture before the deadline showed the panel gone, and no later one showed it. The panel also closed within 34 ms, or its own pixels changed first. That change must fall in frames that began and ended with the panel open, and last longer than the idle copy went without a picture. The idle copy looked the same before the key and never changed after it |
| `FOCUS_NOT_RESTORED`, either way | The panel was gone in both documents and in the last picture, and both copies agreed about the focus 500 ms after Escape. The rule is not asked when focus was elsewhere in the page both before and after, as in the text field of a combobox |

Focus on an element that surrounds the panel or the trigger is neither inside nor outside, so it settles nothing. Focus in the browser's own controls is not an escape either.

"Held" for the focus trap covers one round. It assumes that where Tab goes next depends on where focus is, not on how often Tab was pressed.

### Laws

Each law needs a check that fails when the law is broken.

| Law | Check today |
| --- | --- |
| 1. The same trace and rules always give the same verdict | `known` judges every trace twice |
| 2. The recorder reads no rule constant, and the trace states how long it watched | `known` asks for a deadline beyond that time and expects `unknown` |
| 3. No answer is given without its evidence | `known` takes each item of the table above out of every trace that has an answer. That answer must disappear. The first row is checked by pages, because without it there is no trace to judge. **Still broken** on the pages of the fourth review. This check removes a fact and cannot notice one that is there and misleading |
| 4. A verdict holds for every time inside the interval, and a deadline changes only its own rule | `known` moves each close to four times inside its interval, and replays every trace against 100 deadlines. It rejects only a change between `held` and `violated`. On 17 of 309 traces a narrower interval turned an answer into `unknown`, because the moved time no longer fitted the pictures |
| 5. The order of probes changes no verdict | None yet. The current engine breaks this law, as shown below |
| 6. A finding about visibility names the pixels that differ | The trace stores the changed area. Nothing checks it yet |
| 7. Turning a correct finding into `unknown` is a regression, the same as losing it | Each page lists, rule by rule and engine by engine, the reasons that may leave a rule open. Any other `unknown` fails the run. So does an open deadline in Chromium that is further from the close than 100 ms plus the uncertainty. **Too weak**: nothing asks for a deadline answer in Firefox or WebKit, and a rule that is not asked at all can pass |

## Options compared

103 pages whose right answer is written in the page, in three engines, make 309 combinations. Each rule is checked by itself, and a page counts as right only when no rule is open. The ranges cover four runs of C and three of A, one of each by the fourth reviewer.

| Option | Right | Wrong | Unknown | 162 labelled exit-motion pages |
| --- | --- | --- | --- | --- |
| A. Keep correcting the current engine | 174–176 | 112–114 | 21–22 | It supplied the labels |
| **C. Record on the browser's own clock, judge later (preferred, on hold)** | 118–128 | 0 | 181–191 | Agrees on 116–117, differs on 9, leaves 36–37 open |

C and D were compared in the previous version, on the 77 pages it had. Its judge was the same for both, and the code is in [`5fbab71`](https://github.com/sakimyto/kiku/commit/5fbab71). The third review repeated the run.

| Option at `5fbab71` | Right | Wrong | Unknown | 162 labelled exit-motion pages |
| --- | --- | --- | --- | --- |
| C. The browser's own clock | 117–123 | 0 | 108–114 | Agrees on 134–138, differs on 10, leaves 14–18 open |
| D. Record on an owned clock, judge later | 186 | 0 | 45 | Agrees on 149, differs on 10, leaves 3 open |

Read these tables with care:

- Most of these pages were written to break the prototype, not to sample real applications, so row A does not measure how good the current engine is. Fifteen to 17 of its wrong answers come from fades of 345 ms, which a browser may really finish after the 350 ms limit.
- A and C do not use quite the same rules. On `value-late` the page answers Escape by changing a text, and the [current rule](concept-and-design.md) accepts only motion as feedback. The prototype accepts any visible change of the panel. The owner should settle that rule before stage 3.
- No wrong answer on our own pages is not proof. The prototype had the same score before each of the four reviews, and each review then found more.

**Why not D.** The owned clock settles more pages, but it is an imitation of the browser, and an imitation is wrong in ways nobody has listed. A clock model invites the same loop as the paint model. The first review broke it with a cancelled frame callback and blocked time, the second with a microtask between two frame callbacks.

**Why not C with D as a backup.** This was the recommendation until the second review. D could answer only what C left open, and only when both saw the panel close at the same time. It had no wrong answer in 168. The reviewer then wrote three pages on which the clocks agree about the close and disagree about focus or paint, and the combination was wrong on all three in every engine. Agreement on one fact says nothing about the others.

Three other options were rejected:

- **Split the large files and keep the behavior.** [`7b994a0`](https://github.com/sakimyto/kiku/commit/7b994a0) cut lines by 50.5%, but syntax tokens by only 6.9% and time by 1.1–1.2x. It was reverted after 80 kinds of unannounced output change. It moves the code, not the constraint.
- **Read Chromium's paint log or virtual time through its debugging protocol.** Not prototyped. kiku must give answers in three engines.
- **Ask a vision model whether the state looks right.** Not prototyped. Answers vary between runs and cost tokens.

An independent design by another model also arrived at option C. On 1,200 cases of its own it made no error and left 230 (19.2%) undecided.

## Prototype results

Measured on macOS with 18 cores, Playwright Core 1.65.2, Chromium 159, Firefox 159 and WebKit 27.2, with other work running.

**One recording, 100 deadlines.** Thirty pages per engine close after a fade of a known length. Their traces were judged against every odd deadline from 251 to 449 ms, 9,000 verdicts in total. None was wrong. The undecided ones lie near the close or lack a picture.

| Engine | Right | Wrong | Undecided |
| --- | --- | --- | --- |
| Chromium | 1,983–2,099 | 0 | 901–1,017 |
| Firefox | 1,746–1,770 | 0 | 1,230–1,254 |
| WebKit | 1,288–1,607 | 0 | 1,393–1,712 |

**Pictures.** While the panel was open, Chromium delivered a picture of 1,269 out of 1,269 frames, Firefox of 524 out of 1,366 and WebKit of 434 out of 1,272. The fourth reviewer got 1,265 of 1,279, 515 of 1,341 and 454 of 1,306. On the labelled pages Chromium delivered 2,281 of 2,289. Firefox and WebKit [stream at most 25 pictures a second](https://playwright.dev/docs/api/class-browser), so most frames are missing there. Asking for more changes nothing. In Firefox, a picture now and then carries a time stamp one frame ahead of the page behind it, 1 of 960 taken after a close. The judge leaves such a page open.

**Published Headless UI releases.** Three pairs of releases, one on each side of a fix, must give different answers. The prototype does so in three engines, 6 of 6 builds each. Three more pairs (#1424, #3766, #3768) need an action the prototype does not perform. They only show that it stays silent on six more builds.

**Labelled exit-motion pages, Chromium.** The prototype agrees with the current engine on 116 of 162 pages, differs on 9 and leaves 37 open. Recording all pages twice gave the same verdicts on 150 and opposite verdicts on none.

Of the 37 open pages, 11 show their dialog before anyone clicks, so no click opened it. On nine, something outside the panel changes after Escape, and that does not prove that the panel responded. Nine close too near a limit, four lack a picture, three have something else moving, and one is 3840 by 2160 pixels. A busy machine leaves more open. At a load near 50, the version before the last repair of the recorder left 54.

The nine pages that differ:

- Seven exist to test the current engine's internals. Part of their exit runs only when that engine calls one of its own functions, or one that nobody else calls. On six of them the panel therefore never closes under the prototype. On the seventh, `aef292708c44`, the panel is hidden at once and only the return of focus waits for the call, so the prototype reports `FOCUS_NOT_RESTORED`.
- One moves the panel for about 9 ms, between two frames. No picture shows it, and the prototype calls the exit silent.
- One changes up to 20 pixels of a faint shadow. The current engine does not count that as feedback, and the prototype does.

The labels lean one way. 156 of the 162 pages have a focus-trap finding and 84 have a late close, but only 2 lose focus on close and none fails to move focus in.

**Labelled clipping pages.** The pixel measure agrees with the current engine on 99 of 107 pages in Chromium, 86 of 92 in Firefox and 99 of 107 in WebKit. The other 22 are:

- Two in Chromium are menus that the current engine calls clipped and Chromium paints in full, described below.
- Three are a disclosure that can be scrolled into view, once per engine. The pixels are clipped, but the current rule accepts it. The judge needs a "reachable by scrolling" fact.
- Three are a panel rotated by 1°, once per engine. The current engine measures 2 px and the pixels show 3 px, either side of the limit.
- Six are `unknown`, two pages in each engine, because part of the panel is outside the viewport and a picture cannot show it.
- Eight are `unknown` because the lost edge is too faint to size, two in Chromium, two in Firefox and four in WebKit. The previous version called these unclipped. The third review showed that the same reasoning hides a real loss, so now they stay open.

The Firefox labels come from a run in which two of the 49 tests lost the browser, so 15 pages are missing.

**Broken judges.** The run also replays 33 judges with one deliberate mistake each against the 309 traces. Every one was caught, but [three more that the fourth reviewer wrote](#what-the-fourth-review-broke) were not. The run exits with an error when a judge is missed, an answer is wrong, an answer is given without its evidence, or a rule is left open for a reason the page does not list.

### What the first three reviews broke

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
| *Third review, ten wrong answers* | | |
| The menu slides away on a page that turns red | Reported as still open | The last picture must show the panel, or show it gone |
| The menu is replaced by a red copy without a role | Open menu passed | Same |
| The page closes from a `ResizeObserver`, after the recorder's look | Picture of the closed page counted as feedback | A frame counts only when the panel was still open at the next one |
| A `body:last-child` rule gives the feedback | Reported as silent | The time stamp is no longer an element |
| Seven editable `div` elements before the leak | Leak passed | The walk ends where it began, not after a count of buttons |
| Focus escapes 90 ms after Tab | Leak passed | The last look comes 640 ms after the last key |
| Any key flashes the page for 75 ms | Silent exit passed | The idle copy must not change at all |
| Feedback only in the corner that the time stamp covers | Reported as silent | A copy without the stamp must agree |
| Focus returns after 515 ms | Passed when the closing deadline was 600 ms | The two times are separate |
| 60 px lost at 1% opacity, 3 px at 5% | Measured as 0 | The weakest visible pixel counts, and what cannot be sized is `unknown` |

Our own checks found more, and each has a page too:

- Random backgrounds and motion from a worker counted as feedback, and a panel that came back after 50 ms counted as closed.
- In Firefox on a busy machine, one 320 ms fade closed later than two 60 Hz frames could explain, so 3 of 9,000 deadline verdicts were wrong. The allowance now uses the longest frame seen on the page.
- Panels that slid away, or were clipped away, were reported as still open. A copy without a role was reported as closed. The current engine gives the same wrong answers.
- The recorder treated "no mutation, no animation" as proof of silence. A script can change an input's value, a scroll position or a style sheet without either. It now looks at the frames instead.
- The Tab walk stopped after six steps, so a dialog that leaks after its eighth button passed. "Held" now needs a walk all the way round in both directions.
- A dialog that moves focus in after 200 ms was reported as not doing so, and a counter that changes every 400 ms counted as feedback.

After turning the judge round, we attacked it the way the reviewers had and found eleven more:

- A menu slides off the screen and is hidden 450 ms later. The document alone called that a late close.
- A copy of the menu stays for 450 ms after the menu itself is hidden. The document alone called that an instant close.
- A dialog slides off the screen on Tab, and focus outside it counted as an escape.
- A clock elsewhere on the page ticks while the menu closes in silence, and the tick counted as feedback.
- A date field keeps the focus for several Tab presses, which looked like a walk that had come back round.
- A cookie banner that was there all along was taken for the panel, and so was the wrong one of two panels that open together.
- A native dialog without anything to focus sends Tab to the browser's own controls, and that counted as an escape.
- Focus stays in the text field of a combobox throughout, and that counted as lost.
- Focus goes to an element around the dialog, or around the trigger, and that counted as outside. That is two pages.

The last six pages share one cause. The table of evidence did not ask which panel it was about, or where focus had been.

One fault was in the recorder and gave no wrong answer. The time limit for a page stopped the waiting, not the work. Abandoned copies ran on beside the next page until every page in Firefox timed out. The recorder now closes them first.

The second and third reviews also found judges that the test runner should have rejected: one that never decides anything, one that decides only at 350 ms, and one that leaves every lost focus open. That is why each page now lists which rules may stay open, and why.

### What the fourth review broke

None of this is repaired. `run.ts misread` records the eleven pages again. In the last run all three engines gave every answer listed here.

| Page | What the prototype says | What is true | Why |
| --- | --- | --- | --- |
| `opens-on-focus` | `FOCUS_NOT_MOVED_IN` violated | The click opened nothing, so the rule has no evidence | The panel is looked up once, before the trigger gets the focus |
| `role-on-click` | `FOCUS_NOT_MOVED_IN` violated | Same. The panel was visible all along and only gets its role from the click | Same |
| `leaves-after-565` | Focus trap violated | Focus was still inside after 500 ms, so the rule has no evidence | The look comes later than the rule says |
| `combobox-detour` | `FOCUS_NOT_RESTORED` violated | Focus was in the text field before and after | The page's own listener moved the focus before the recorder read where it had been |
| `closes-in-capture` | Nothing | Focus is lost | Same |
| `back-after-565` | Focus trap held | Focus is outside for 565 ms after each Tab | Only the last look of the walk comes 500 ms after a key. In one of three runs Firefox gave the right answer |
| `late-steps` | Focus trap held | The second Tab leaves the dialog | Same. Tab moves the focus 90 ms late, so the walk seems to have come round |
| `swap-transparent` | Escape held | A copy with the same button stays open | 97% of the pixels were background, and the copy has none |
| `clock-over-panel` | Escape held | The panel gave no feedback | Something else changed on top of the panel. WebKit left it open in three of four runs |
| `sees-the-stamp` | Escape held | The panel gave no feedback | The page reacts to the recorder's own style sheet, and only silence is compared with the copy that has none |
| A clipped `::after` | 0 px lost | 60 px lost | The measure recolors the panel, and the pseudo-element keeps its own color |

The first three are errors without evidence and the fourth is a false error, and kiku must never give either. The others are misses.

The review also found the following. We confirmed both on saved traces.

- Two flashes of one frame each, 180 ms apart, count as one long change, because the judge measures from the first to the last.
- The run accepts three more broken judges. One leaves a late focus return open, one asks no focus question when the panel closed after 300 to 380 ms, and one leaves every deadline open in Firefox and WebKit. The first two each lose three correct findings.

**These have one cause.** The evidence table says which fact an answer needs. It does not say how the recorder may be wrong about that fact. Focus before the key, focus after Tab, the panel that opened, and a change of the panel are each read at one moment or one place, and the page can behave differently at another. Taking a fact away, as law 3 does, never shows that. Turning the judge round moved the trust from the judge to the recorder. It did not remove it.

The number of such pages per review is not falling either: six, eight, ten and eleven. So we stopped repairing. A fifth round would probably find more of the same, and the pages that find them have to come from somewhere other than a reviewer's imagination.

## What this found in v0.1.16

1. **A clipping error with the wrong explanation.** A header with `overflow: clip`, `overflow-clip-margin: 30px`, `transform: translate(0, 0)` and a height of 204 px contains a menu that spans rows 48 to 228. kiku reports `ANCESTOR_CLIPPING` with 24 px lost. Chromium paints the whole menu. This was confirmed in the bundled Chromium 159.0.8154.6, in full Chromium with a GPU, and in Google Chrome 159.0.8154.113. The engine asks `elementFromPoint`, and Chromium does not hit-test the strip it paints there. Nothing is lost from view, but the strip does not receive clicks. [Two tests](../tests/ancestor-clipping.test.ts) currently require this finding in every engine but Firefox. WebKit really does clip the menu, so the finding is correct there.
2. **A finding caused by an earlier probe.** On the `leak` page, focus escapes a modal dialog on Shift+Tab. kiku reports that correctly. It then presses Escape on the same page, with focus already outside, and also reports `ESCAPE_NOT_CLOSED` with the path "click, Escape". Following that path on a fresh page closes the dialog. This breaks law 5.
3. **A false error in Firefox.** On the `cancel-timer` page, the first of two timers due at the same moment closes the menu and cancels the second. kiku reports `ESCAPE_NOT_CLOSED` in Firefox, in 3 of 3 runs. In an untouched Firefox the menu closes after about 20 ms. The cause has not been investigated.
4. **More false errors, in all three engines.** kiku reports `ESCAPE_NOT_CLOSED` for a panel that slides off the screen, is clipped away by its wrapper, or gets `clip-path: inset(100%)`. Its controls may still take focus, which is a real problem, but not the one that is reported. kiku also reports `FOCUS_NOT_MOVED_IN` for a dialog that moves focus in after 200 ms, because it looks once, right after opening. It reports `FOCUS_NOT_RESTORED` for a combobox whose focus stays in its text field throughout. For a dialog that gives the focus to an element around itself, it reports `FOCUS_NOT_MOVED_IN` and `FOCUS_TRAP_ESCAPE`, although Tab goes nowhere.
5. **Silent misses, in all three engines.** kiku does not report a menu that is replaced by a copy that stays open, in the page or in a shadow root, with or without a role. It misses a menu that comes back 180 ms after closing, and focus that leaves the trigger 50 ms after returning to it. It also misses a dialog that lets focus out after its eighth button, because the forward walk stops after six Tab presses.

Whether finding 1 should disappear is a product decision. The recommendation is to report nothing when the strip holds no control, as in this menu, and to report a control that is visible but cannot be clicked when it does.

## Migration

Each stage merges alone. No stage starts before the previous one passes, except stage 1, which needs none of the others. Code is deleted only in a stage of its own, so every other stage can be undone with a switch.

**Stage 2 does not start until the prototype survives pages that nobody chose.** A generator in the repository combines how a panel opens, closes, moves focus and paints, with random times, sizes and neighbors. It writes the right answer into each page, so no oracle is needed. The causes of all four reviews are among its parts. The condition is 0 wrong answers, and no answer without evidence, on 1,000 new pages in each engine, with a seed drawn after the last change to the prototype. Zero in 1,000 still allows a rate of about 0.3%, so it is a lower bar than 0% and only the ticket to stage 2. The generator does not exist yet, and its cost is unknown.

Four more things are fixed before stage 2 starts, and CI reads all of them from the repository:

- **The corpus.** The known-answer pages, the 162 and 107 labelled pages, and the 20 open-source apps behind KIKU-R-77 and KIKU-R-78. The list of those apps is not in the repository today. Stage 2 begins by committing it, with one commit hash per app.
- **The unit.** One rule on one trigger, in one viewport and engine.
- **The reference file.** The right answer for every unit, `violated` or `held`, and who decided it. On the known-answer pages the page decides. Elsewhere it starts as the answer of v0.1.16, and a person confirms every `violated` in the 20 apps before stage 2 is judged. A **false error** or **false warning** is a unit where kiku says `violated` and this file says `held`. A unit that the file does not hold fails the run.
- **The difference file.** Every unit where the old and new answers differ, with a reason and the person who approved it. CI fails on a difference that is not listed, and on a listed one that no longer occurs.

| Stage | Change | Passes when | Undo |
| --- | --- | --- | --- |
| 0 | Run `known` in CI, and add checks for laws 5 and 6. The misses of finding 5 are pages there already | The run exits with 0 in three engines, five times in a row | Delete the job |
| 1 | Correct findings 1 to 4 above, one commit each | Chromium no longer claims lost pixels and WebKit still does. The `leak`, `cancel-timer`, `slides-out`, `clipped-away` and `clip-path` pages give no `ESCAPE_NOT_CLOSED`, `late-entry` gives no `FOCUS_NOT_MOVED_IN`, `wrapper-entry` gives neither that nor `FOCUS_TRAP_ESCAPE`, and `combobox` gives no `FOCUS_NOT_RESTORED`. These pages become ordinary tests of the current engine. No other finding changes | Revert that commit |
| 2 | Record Escape and focus traces beside the current engine, in CI only | The difference file is complete. Against the reference file, the traces give no false error at all, and every unit that v0.1.16 answers rightly is still answered rightly, unit by unit | Turn recording off |
| 3 | Let the judge decide Escape and focus findings behind a switch. The old timing code stays | Findings equal those of stage 2, and the median of five runs, alternating with the old code on the same machine and corpus, is at most 1.5x its time | Turn the switch off |
| 4 | Delete the old timing code, one release after stage 3 | No finding changes on the corpus | Revert the deletion commit, then turn the switch off |
| 5 | Measure clipping by pixels behind a switch, only when layout says a panel crosses an ancestor's clip | The difference file is complete for the 107 labelled pages in three engines. Against the reference file there is no false error, and no confirmed clipping is lost. The time limit of stage 3 holds | Turn the switch off |
| 6 | Delete the matching paint model, one release after stage 5 | No finding changes on the corpus | Revert the deletion commit, then turn the switch off |
| 7 | Explore unmarked buttons in disposable pages behind a switch, and raise the limit there from 4 to 20 | Five shuffled orders give the same findings. In the same 20 apps, more than 29 widgets are found, and the reference file, extended by a person for the new widgets, counts 0 false errors and at most 9 false warnings | Turn the switch off, which restores both the shared page and the limit |
| 8 | Compare fixes check by check behind a switch, so one unfinished check no longer hides the whole delta | The saved traces of the six Headless UI pairs are compared once for each check, with that check turned `unknown`. Its delta must be `unknown`, never `fixed`, and no other delta may change | Turn the switch off, which restores the whole-page rule |

**Today's prototype would fail stage 2 as well.** Beyond the wrong answers above, these gaps are known:

- **Silence in Firefox and WebKit.** Chromium streams practically every frame, so there the recorder can show that an exit gave no feedback. The other two miss most frames, so the same exit stays `unknown`. Either stage 2 finds a complete stream for them, or the owner accepts that only Chromium reports a silent exit.
- **Closes near the deadline.** An animation can end up to two frames late, so a close seen between 350 and about 400 ms stays open.
- **Panels that are gone while something else still covers their place.** A backdrop that fades out for 250 ms after its dialog has closed leaves the close `unknown`, because no picture shows the page behind it in time. Every dialog with an animated backdrop has this problem.
- **Feedback outside the panel.** Nine labelled pages stay open because only something else on the page changed. The owner should decide whether that counts as an answer to Escape. If it does, the judge needs a way to tell it from a coincidence.
- **A busy machine.** The longer the page goes without a look, the wider the interval and the more answers stay open.
- **It is slow.** Nothing measured here shows that 1.5x is reachable. Stage 2 adds recording time to CI, so it needs its own parallel job.

If stage 2 cannot meet its bar, stop. Stage 1 is useful without the rest.

### Stage 1 did not pass

Stage 1 was tried twice on 2026-12-22 and 23. Seven independent reviews each found pages on which the change drops a real finding that v0.1.16 reports. Of the six rules, only the Firefox rule is on `main`, because the owner accepted its costs.

- **First attempt.** The engine looked at a doubtful dialog again in a new browser context and withdrew the finding when the dialog passed there. Five reviews broke it.
- **Second attempt.** Every condition for a withdrawal that those reviews had named was closed. The sixth review still broke five of the six rules. [Seven tests](https://github.com/sakimyto/kiku/blob/wip/stage1-try2/tests/second-attempt-counterexamples.test.ts) keep its pages. They pass with the engine of v0.1.16 and fail with the change, in every engine they run in.
- **The Firefox rule.** Firefox gets the same three frames after Escape as WebKit. The sixth review accepted this rule. The seventh looked at it alone and did not. It stops the wrong `ESCAPE_NOT_CLOSED` for an overlay that closes about 20 ms after the key. The limit is a number of frames, not a time: at 40 ms the seventh review still got the finding in 4 of 6 runs, and at 50 ms it lost the finding in 1 of 6. It corrects none of the pages that stage 1 names. The owner accepted two costs (KIKU-U-22), and it merged as [#159](https://github.com/sakimyto/kiku/pull/159):
  - A menu that closes after 20 ms and opens again 100 ms later is no longer reported in Firefox. Without the change, Chromium and WebKit do not report it either, and Firefox does not when the menu closes at once.
  - A menu that needs 80 ms to close on a busy page is no longer reported in Firefox. Without the change, Chromium reports it and WebKit does not.

Exceptions added to the current rules did not converge under the bar that no real finding may be lost. Another attempt needs a different design, not another exception.

This differs from the reverted rewrite in three ways. Success is measured in replay time and listed differences, not lines. The old engine stays the authority until each check has been compared. Old code is deleted per check, after its replacement has shipped.

There is no database impact. Traces live in memory, or in files when CI saves them. A saved trace must hold only times, focus locations, pixel counts and the changed area, never page text, cookies or typed values.

## Stage 2 verification: 1,000-page generator and hybrid judge

Measured on 2026-12-26 on macOS (18 cores, Playwright Core 1.66.0, Chromium, Firefox, and WebKit) in the isolated research namespace (`scripts/evidence-experiment/`). Nothing in `src/` changed.

The stage 2 prototype replaces continuous 25 fps to 60 fps screencast streaming and DOM-mutating clip instrumentation with three changes:

- **Seeded page generator ([`generator.ts`](../scripts/evidence-experiment/generator.ts)).** A deterministic `mulberry32` generator builds 1,000 distinct HTML pages with 1 to 3 widgets per page across five widget kinds (`dialog-modal`, `aria-modal`, `menu`, `popover`, `combobox-listbox`). It composes open, entry, trap (including delayed multi-step and single-step trap leaks across 60 to 460 ms), escape, focus-restore, ancestor-clip, and page-noise axes. The noise axes cover pre-scrolled layouts, dirty preceding modals, ticking clocks, and occluding clocks over panels. They also include microtask `requestAnimationFrame` cancellation, `adoptedStyleSheets` inspection, `window` and `document` global inspection, and hostile clip watchers. Those clip watchers combine `<script>` and `<noscript>` siblings, `:nth-child` and sibling-combinator clip rules, and pure-CSS `[style]`, `[style*="transition"]`, and `html:has(style + style)` selectors with hostile JavaScript loops. The loops poll with `MutationObserver`, timers, `MessageChannel`, `window.postMessage`, `scheduler.postTask`, `scheduler.yield`, and conditional `Promise.resolve().then`. Each widget computes its exact `GroundTruth` directly from the spec parameters without calling an oracle.
- **State-isolated hybrid recorder and pure judge ([`hybrid.ts`](../scripts/evidence-experiment/hybrid.ts)).** Each widget runs in a fresh `BrowserContext` (Law 5 isolation). A single init-script closure passes its probe object to Node over a per-page CSPRNG `JSHandle` before page scripts run. It adds zero properties or symbols on `window` or `document`, registers zero `exposeBinding` globals, and leaves every native Web API untouched. Capture-phase listeners record `preFocus` before page handlers run (`combobox-detour` and `closes-in-capture`), and a pre-click visible-element set catches `opens-on-focus` and `role-on-click`. Per-step focus timelines wait out the full 640 ms settle window on quiet, refused, or cycle-closing Tab steps. That catches `leaves-after-565`, `back-after-565`, `late-steps`, and 180 to 460 ms delayed Tab leaks. The escape timeline watches 740 ms so delayed focus restores past 500 ms stay clear of the settle boundary under host load. Clipped static PNG shots verify disappearance and residual patches (`swap-transparent`, `swap-red`).
- **JS-disabled static-snapshot clipping (`measureClippingHybrid`).** One read-only walk on the live page serializes every element node at its exact child index and tag name. It also captures open shadow roots as `<template shadowrootmode="open">`, active `cssRules`, `adoptedStyleSheets`, form state, untainted canvas bitmaps, and scroll offsets. The serializer never omits `<script>`, `<noscript>`, `<meta>`, or `<link>` elements and never converts `<link>` into `<style>`, so `:nth-child`, `:nth-of-type`, `+`, `~`, and `:has` selectors match identically. Each `<script>` keeps non-`on*` attributes (including `src`) without script code. Each `<noscript>` emits an empty body and clears any inline `style` value to `style=""`. Each `<meta>` strips `http-equiv` and `content` only for `refresh`, `content-security-policy`, and `set-cookie`. Each readable stylesheet `<link>` rewrites `href` to a `data:text/css` URL and strips `integrity` and `crossorigin`, while disabled, unreadable, or non-stylesheet `<link>` elements strip `href` and `imagesrcset`. Unconsumed light-DOM `<template>` elements strip `shadowrootmode` and `shadowroot`. The live page receives zero DOM or style mutations. The recorder renders that static HTML in a fresh `BrowserContext` with `javaScriptEnabled: false`. When any `data:text/css` `<link>` was emitted, the recorder waits for `load` and verifies stylesheet readiness. That engine-level switch blocks all page JavaScript (`scheduler.postTask`, `scheduler.yield`, `Promise.then`, `MessageChannel`, `BroadcastChannel`, `MutationObserver`, timers, and workers) without maintaining a JS blacklist. At the start of `setup`, before restoring scroll offsets or measuring layout, the controller restores `adoptedStyleSheets` and hides every `<noscript>` across `document` and open shadow roots with `wrapWithLayers`. Before shooting pixels, `measureClippingHybrid` enforces Law 3 geometry verification on both the panel and every candidate clipper (`x`, `y`, `w`, `h` within 2 px plus exact clipper selector and clipping-style signatures). Any drift returns `unknown` (`snapshot-clipper-mismatch` or `snapshot-layout-mismatch`). Recolor rules for descendants, `::before`, and `::after`, plus clip-lift rules, apply through private `adoptedStyleSheets` using `:root` and `:host` `:nth-child` selectors with `@layer` `!important` mirroring. Inline `el.style` fallback runs only during clip lifting when an ancestor already carries an inline `!important` clip property.

### Post-freeze 1,000-page unseen-seed run

After freezing `hybrid.ts` and `generator.ts`, `run.ts hybrid` derived an unseen seed from their combined SHA-256 (`896357e77e66057ee642462467dd5fc35304005134bce73ac8f6c95e523a335d`). That seed (`2304989159`) generated 1,000 pages containing 1,706 widgets, 538 multi-widget pages, and 56 delayed trap leaks over 145 ms. It also included 290 `seesWindowGlobals` pages and 293 `hostileClipObserver` pages. The run exited with code `0` across all 3,000 page and engine runs at 1-minute host load averages from 6.05 to 26.43.

| Engine | Right | Wrong | Expected unknown | Unsupported (Law 3) | Law errors (Laws 1 to 7) | Retries | Wall time |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Chromium (10 workers) | 764 | 0 | 236 | 0 | 0 | 0 | 180.3 s |
| Firefox (5 processes) | 755 | 0 | 245 | 0 | 0 | 10 | 558.2 s |
| WebKit (8 workers) | 769 | 0 | 231 | 0 | 0 | 0 | 198.3 s |

Expected unknowns occur only when the generated spec creates an ambiguous open (`opens-on-focus`, `role-on-click`, `multi-panel-ambiguous`), a wrapper focus target, or a `leaves-after-window` trap. They also cover near-350 ms fades, near-500 ms focus-restore boundaries, and visual hides (`translateX(-9999px)` or `clip-path: inset(100%)`). Sequential post-pool retries run only on transient host-load `unknown` or `deadline` results and never on wrong verdicts.

Replaying the 3,000 saved traces through `judgeHybrid` took 5.05 ms total (1.7 microseconds per trace). Replaying all 349 generated fade pages per engine against 100 odd deadlines from 251 ms to 449 ms produced 104,700 deadline verdicts with 0 Law 4 errors and 0 Law 7 errors. That replay eliminated the 25 fps screencast `unknown` spike on Firefox and WebKit. Two Firefox deadline verdicts fell within 25 ms of nominal CSS fade duration due to browser 60 Hz frame alignment.

| Engine | Right | Wrong (within 25 ms jitter) | Undecided | Undecided share |
| --- | --- | --- | --- | --- |
| Chromium | 31,382 | 0 | 3,518 | 10.1% |
| Firefox | 29,376 | 2 | 5,522 | 15.8% |
| WebKit | 31,196 | 0 | 3,704 | 10.6% |

### Law 5, Review 4, adversarial counterexamples, and 36 broken judges

| Check | Chromium | Firefox | WebKit |
| --- | --- | --- | --- |
| Law 5 probe-order shuffles (8 multi-widget pages, 5 shuffles each, 108 probes) | 0 diffs | 0 diffs | 0 diffs |
| Review 4 counterexamples (10 `MISREAD` pages plus clipped `::after`) | 11/11 resolved | 11/11 resolved | 11/11 resolved |
| Stage 2 adversarial counterexamples (`ce1` to `ce9`, covering 220 ms 2-step Tab leak, window-global probe, hostile DOM and timer clip watcher, pure-CSS `[style]` and `:has(style + style)` clip probe, `MessageChannel` plus `postMessage` clip poller, `@layer !important` plus open `ShadowRoot` plus `BroadcastChannel` and `queueMicrotask`, `scheduler.postTask` clip poller, `scheduler.yield` plus conditional `Promise.resolve().then` clip poller, and `<script>` plus `<noscript>` plus light-DOM `<template>` plus CSP `<meta>` plus `<link rel="stylesheet">` DOM-index preservation, plus standalone `measureClippingHybrid`, cross-origin Law 3 `snapshot-layout-mismatch`, and 10/10 `CLIPS`) | 9/9 caught plus standalone, mismatch guard, and 10/10 `CLIPS` | 9/9 caught plus standalone, mismatch guard, and 10/10 `CLIPS` | 9/9 caught plus standalone, mismatch guard, and 10/10 `CLIPS` |
| Broken-judge mutations (33 structural and evidence plus 3 Review 4 judges) | 36/36 killed across combined 3-engine trace set | included | included |

### Speed and unknown-rate benchmark (7-point checklist)

`hybrid.ts` is 2.35x to 3.06x faster than `trace.ts` across all three engines on the same 18-page representative `KNOWN` slice. It scores 0 wrong answers and 0% `unknown`, compared with 11% to 22% `unknown` for `trace.ts` and 8 wrong answers for `KikuOracleEngine`.

Measured with `run.ts hybrid-bench 5` (5 alternating rounds per engine, rotating execution order `hybrid`, `trace`, `current` each round, 18 cores, 1-minute load average 5.19 to 6.53).

| Engine (workers) | `hybrid` median (range) | `hybrid` score | `trace` median (range) | `trace` score | `KikuOracleEngine` median (range) | `KikuOracleEngine` score | Speedup over `trace` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Chromium (5) | 4.81 s (4.77 to 4.98 s) | 18R / 0W / 0U | 11.30 s (11.25 to 11.83 s) | 16R / 0W / 2U | 2.28 s (2.27 to 2.48 s) | 10R / 8W / 0U | 2.35x |
| Firefox (2) | 15.20 s (14.38 to 15.68 s) | 18R / 0W / 0U | 36.67 s (35.94 to 39.44 s) | 14R / 0W / 4U | 4.40 s (4.23 to 4.75 s) | 10R / 8W / 0U | 2.41x |
| WebKit (5) | 5.30 s (5.25 to 5.31 s) | 18R / 0W / 0U | 16.24 s (16.18 to 16.36 s) | 14R / 0W / 4U | 2.78 s (2.76 to 2.85 s) | 10R / 8W / 0U | 3.06x |

Checklist accounting:

1. **Limiter.** Mandatory real-time watch waits dominate single-widget latency. A phase profile measured 740 ms (`ESCAPE_WATCH_MS`) for a menu and 1,380 ms for a modal (640 ms entry settle plus 740 ms parallel escape and trap walks). Those waits account for 71% to 76% of menu wall time (978 to 1,040 ms) and 75% to 87% of modal wall time (1,579 to 1,853 ms). Because `measureClippingHybrid` runs its `javaScriptEnabled: false` static-snapshot context in parallel with the escape watch, clipping adds little wall time. A clipped menu adds 3 ms on Chromium (981 versus 978 ms), 83 ms on Firefox (1,108 versus 1,025 ms), and 18 ms on WebKit (1,058 versus 1,040 ms). Clipped PNG capture plus `decodePng` takes 10.7 ms on Chromium, 17.9 ms on Firefox, and 3.4 ms on WebKit. On Firefox, one shared browser process serializes screenshots across contexts, which slows 2-worker single-process Firefox relative to `KikuOracleEngine`. Spawning 5 dedicated Firefox processes in `run.ts hybrid` removed that lock contention.
2. **Production tuning.** All three sides ran against the same local HTTP server, Playwright Core 1.66.0 binaries, `800x600` viewport, and 18 pages. `KikuOracleEngine` used its default 3-instance pool, while `hybrid` and `trace` shared identical worker counts.
3. **Theoretical bound.** Eliminating all IPC, context creation, and PNG decoding outside the real-time 740 ms and 1,380 ms watch windows can cut single-widget latency by at most 1.14x to 1.41x. Speedup above that bound comes only from cross-page concurrency.
4. **Errors and correctness.** `hybrid` logged 0 recorder errors, 0 wrong verdicts, and 0 `unknown` answers on the 18-page slice across all 3 engines (54 of 54 right). `trace` logged 0 wrong verdicts and 10 `unknown` answers. `KikuOracleEngine` logged 24 wrong verdicts (8 per engine) with 0 partial failures.
5. **Repeatability.** Five alternating rounds separated `hybrid` and `trace` with non-overlapping ranges on every engine (1-minute load average 5.19 to 6.53). Chromium ran 4.77 to 4.98 s versus 11.25 to 11.83 s. Firefox ran 14.38 to 15.68 s versus 35.94 to 39.44 s. WebKit ran 5.25 to 5.31 s versus 16.18 to 16.36 s.
6. **End-to-end relevance.** On Chromium and WebKit, `hybrid` sits at 1.91x to 2.11x of `KikuOracleEngine` wall time (down from 4.96x to 5.84x for `trace.ts`), while eliminating all 8 wrong findings on that slice. Stage 3 still requires reaching at most 1.5x of `KikuOracleEngine` on the full real-app corpus.
7. **Work verification.** Every `hybrid` run opened a fresh `BrowserContext` and sent real click, `Tab`, `Shift+Tab`, and `Escape` inputs. It decoded static PNG crops in `decodePng` and produced verified rule verdicts and Law 6 pixel boxes.

### Remaining blockers before default promotion

This pass clears the generator gate for Stage 2, but it does not promote `hybrid.ts` into `src/` yet:

- **Real-app corpus and reference files.** The 20 open-source apps behind KIKU-R-77 and KIKU-R-78 are not yet committed or evaluated against `hybrid.ts`. Their pinned commit hashes, the human-confirmed reference file, and the difference file are still pending.
- **Stage 3 latency bar.** `hybrid` runs at 1.91x to 2.11x of `KikuOracleEngine` on Chromium and WebKit and 3.45x on single-process Firefox. Real multi-megabyte apps reload slower per fresh `BrowserContext`, so Stage 3 must measure them directly.
- **Platform and follow-up review coverage.** All runs are on macOS arm64. Linux CI, Windows, and a follow-up independent review of the post-fix commit have not run yet.

## Not verified

- **Real applications.** The prototype ran on test pages and small Headless UI builds, not on the 20 apps. Every probe reloads the page, so slow pages cost more. Stage 2 measures this.
- **A heavily loaded machine.** The intervals assume that a timer is late by no more than the longest gap, and an animation by no more than two of the longest frames. That is an assumption about browsers, not a guarantee. The Firefox error above came from the same assumption with a smaller number.
- **A second panel elsewhere.** The pictures are asked only about the place where the panel was. A copy that has no role, or sits in a closed shadow root or a child frame, and appears somewhere else is not noticed.
- **Pages nobody thought of.** Four reviews found 35 pages with a wrong or unsupported answer in a prototype that passed its own pages each time, and we found eleven more between the third and the fourth. Expect more.
- **The corrections after the fourth review.** This document, the `misread` pages and the changed stages 2, 5 and 7 have had no independent review.
- **Very large viewports.** Above 2560 by 1600 pixels the prototype refuses. One copy at 3840 by 2160 streams about 600 MB of pictures, which took the browser down.
- **Slow motion elsewhere.** The idle copy is watched for 640 ms. Something inside the panel that changes by itself once a second can still change during the close and count as feedback.
- **Server state.** A disposable page does not undo a request the server accepted. The current guards on writes and logout must stay.
- **Windows and Linux.** All results are from macOS.
- **Exit motion in Firefox and WebKit.** Only the known-answer pages and Headless UI ran there, not the 162 labelled pages.

## Run it again

```sh
bun install --frozen-lockfile
bunx playwright-core install chromium firefox webkit
npm ci --prefix fixtures/headlessui --ignore-scripts --no-audit --no-fund
bun scripts/evidence-experiment/run.ts baseline    # seconds
bun scripts/evidence-experiment/run.ts known       # about 8 minutes, three engines
bun scripts/evidence-experiment/run.ts published   # about 30 seconds, three engines
bun scripts/evidence-experiment/run.ts labelled    # about 8 minutes, Chromium
bun scripts/evidence-experiment/run.ts misread       # about 1 minute, three engines
bun scripts/evidence-experiment/run.ts hybrid        # about 14 minutes, 1,000 unseen-seed pages across three engines, Law 5, Review 4, and 36 mutants
bun scripts/evidence-experiment/run.ts hybrid-bench  # about 9 minutes, 5 alternating rounds across three engines
CI_ALL_ENGINES=1 bun run scripts/audit/verify-zero-skips.ts tests/evidence-generator-hybrid.test.ts
```

`known`, `published`, and `hybrid` exit with an error when the prototype gives a wrong or unexpected answer. `misread` exits with an error when a listed page is no longer misread. Wrong answers from the current engine are printed only. `labelled` runs in Chromium only. The Firefox and WebKit clipping figures came from the same measure in a throwaway script. The prototype is in [`scripts/evidence-experiment`](../scripts/evidence-experiment/run.ts). The npm package does not include it.
