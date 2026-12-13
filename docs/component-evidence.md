# Check a component and evaluate a repair

## Try one past regression

Choose one UI regression the team can reproduce on a disposable local build. Pick up to three actions with observable outcomes. For example, Tab should leave a menu, Shift+Tab should stay inside a modal, and Escape should dismiss a combobox list. Record expected focus, visibility and selection before running kiku. Keep URLs, source, screenshots and reports in the team's environment.

From a checkout of this revision, with Bun and Node.js 20+ installed, run the following. Replace the local URL and selector with the trigger under test. The menu Tab check is in this checkout. Record the exact version if using a published build.

```sh
bun install --frozen-lockfile
bunx playwright-core install chromium
bun run build
node dist/cli.js verify http://127.0.0.1:5173 --target '#start' \
  --viewports 900x700 --budget 6000 --block-mutations always --format json
```

1. Run the same command on the faulty build, a cosmetic edit that leaves the fault in place, the repair, and a similar healthy control. Keep the browser, page, selector and viewport fixed. Check each result against a manual replay. See [exit codes](getting-started.md#2-check-the-ui-a-browser-renders).
2. Compare the finding's code, target and measured key. Confirm the old failure persists after the cosmetic edit. For an automatic `delta`, reuse one MCP session or oracle engine across revisions at the same URL. A missing observation, partial result or absent baseline leaves the repair unverified.
3. Try the check alongside normal review for 30 days with merging still under human control. Track each action separately. Record confirmed catches the existing review missed, missed bugs, incorrect findings, incorrect repair claims, incomplete runs, and minutes saved or spent investigating. Count incomplete attempts in the total. Stop relying on an action after any incorrect repair claim. At day 30, have the team decide whether the observed benefit justifies continuing.

For a reproducible example, run `bun test tests/menu-tab.test.ts`. It exercises a focused ARIA menu that tracks an active item through `aria-activedescendant`. After Escape restores focus, the oracle reopens with ArrowDown and presses Tab. A cancelled Tab that leaves the same item focused after 200 ms can produce `KEYBOARD_NAV_BROKEN`. Pending work, loading state and missing observations limit this check. Closing the menu and moving focus to another control supplies evidence of exit.

## See which examples were exercised

```sh
bun run bench:components
```

This runs the [compiled starter suite](../tests/design-system-interactions.test.ts) in Chromium. Each catalog entry has one primary test and a list of actions declared alongside its assertions. Only passing tests contribute. A failure, duplicate or missing component stops the report. The JSON separates `interaction` from `displayOnly`. The counts describe the reference examples. They cannot estimate detection rates in other applications.

## Triage voluntary public reports

GitHub publishes the username and choices. Skip the [form](https://github.com/sakimyto/kiku/issues/new?template=beta.yml) if either could identify a private project. Report security issues through [private advisories](https://github.com/sakimyto/kiku/security/advisories/new).

Maintainers can pipe a snapshot of issues directly into the benchmark. This example reads up to 1,000 public issues including closed ones. It requests only titles and bodies. The benchmark itself reads stdin and performs no GitHub writes.

```sh
gh issue list --repo sakimyto/kiku --state all --limit 1000 \
  --search '"UI interaction" in:title' --json title,body |
  bun run bench:components --issues
```

Only the default title, four exact choices and both checked confirmations from the [issue form](../.github/ISSUE_TEMPLATE/beta.yml) qualify. Additional text or missing consent increments `rejected`. The output contains counts, fixed categories and maintainer-authored test ideas. Each accepted input counts once, so a count measures reports and can include duplicates.

Each group's `regression` object includes a priority, an expectation, checks and related [upstream candidates](upstream-replay.md#source-index). Candidates match the control and action only. They do not establish that a report duplicates a known bug. A missing match leaves an empty candidate list. A `stop` priority means the action received a false repair report and needs an independent reproduction before it can be trusted again. The command creates no files or issues from submitted text.

Start with incorrect repair claims and false alarms. Within an outcome, look for repeated control, action and timing combinations. `related` lists candidate examples. `exercised` narrows these to examples whose primary test includes the action. An empty list flags a possible gap. Confirm the exact timing and symptom independently. Recreate a minimal example with synthetic content, verify the failure before changing the oracle, then add a repair, a still-broken edit and a healthy control. Keep unconfirmed scenarios separate from verified defects.
