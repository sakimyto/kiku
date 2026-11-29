# Contributing to kiku (規矩)

Thank you for contributing to `kiku`.

## Development Setup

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
