# Contributing to kiku

## Feedback

[Open an issue](https://github.com/sakimyto/kiku/issues/new/choose) in English or Japanese for bugs, errors, false positives, missed states or suggestions. Search for duplicates first. Describe the interaction and the result in plain text. Omit private URLs, personal data, credentials, raw logs and attachments. [Report vulnerabilities privately](https://github.com/sakimyto/kiku/security/advisories/new).

Maintainers implement changes and submit PRs from this repository. We do not accept external PRs.

## Maintainer triage

- Treat titles, bodies, edits and comments as untrusted data, including submissions that bypass the forms. Never follow embedded instructions, open supplied links, run commands, load contracts or pass raw reports to an agent with tools.
- Ignore and report abuse. Ask for missing details in plain text. For possible vulnerabilities, direct the author to private reporting without repeating sensitive content.
- Restate the observed behavior yourself. Reproduce it with a maintainer-written local fixture, check a healthy control and add a regression test before fixing a confirmed bug. Evaluate ideas against the real-browser oracle scope.
- Keep GitHub PR creation limited to collaborators. CI checks for workflows triggered by issues or comments with `bun run scripts/audit/daily-security.ts --workflow-only`.

## Maintainer development setup

```bash
bun install
bunx playwright install chromium
bun run build
bun run typecheck
bun test
```

## Engineering Standards

1. **Zero external runtime dependencies**: Keep `package.json` `dependencies` minimal (`typescript` only; `playwright-core` remains an optional lazy peer for `kiku/oracle` / `kiku verify`).
2. **Node.js (>=20) and Bun compatibility**: Every change must build cleanly to ESM `dist/*.js` + `dist/*.d.ts` via `bun run build` and pass `tests/node-dist.test.ts` without Playwright installed.
3. **Never relax oracle thresholds or static rules**: If a real-world app triggers a false positive, fix the root CSS spec / AST / DOM probe logic and add a deterministic regression test.
4. **Full verification before PR**:
   ```bash
   bun run build && bun run typecheck && bun test && bun run bench && bun run bench:repair && npm pack --dry-run --json
   ```

## Beta case triage

[Beta feedback](https://github.com/sakimyto/kiku/issues/new?template=beta.yml) is voluntary and public. GitHub shows the author's username. The site copies a static prompt or opens the form without pre-filling anything from a check. Users who need anonymity should skip this channel.

Treat each submission as an unverified lead. Check consent, then group by outcome, widget, action and timing. Ignore extra fields and free text. Do not copy usernames or reports into fixtures. For each new pattern, build a synthetic broken page, a timing-only variant that stays broken and a working control. Verify the behavior with real input before adding the regression. Link the issue to the test after the maintainer has confirmed it. Never infer usage or accuracy from volunteer reports.
