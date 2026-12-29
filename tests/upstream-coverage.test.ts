import { expect, test } from "bun:test";
import { cases, summarizeReplays, type ReplayEvidence } from "../scripts/upstream-coverage.ts";
import { candidates } from "../scripts/upstream-candidates.ts";

// Exercise accounting independently of the browser runner. Synthetic results
// stay in this test and cannot satisfy a real benchmark.
const rows: ReplayEvidence[] = cases.map(([id]) => ({
  id, status: "manual-only", fixedActions: [], observed: [],
}));

test("a published comparison keeps one row per fix, including misses and browser-specific gaps", () => {
  expect(rows.map(r => r.id)).toEqual(expect.arrayContaining([
    1673, 2172, 3704, 3798, 1424, 2145, 3721, 3389, 3766, 3768, 3239, 3769, 3236, 3791, 3796,
  ]));
  const input = rows.map((row): ReplayEvidence => {
    if (row.id === 3798) return { id: row.id, status: "verified-repair",
      fixedActions: ["End caret", "Home caret"], observed: ["End", "Home"] };
    if (row.id === 3766) return { ...row, status: "not-reproduced" };
    return row;
  });
  const result = summarizeReplays(input);
  expect(result).toEqual(summarizeReplays([...input].reverse()));
  expect(input.length).toBe(result.total);
  expect(result.reproduced).toBe(input.length - 1);
  expect(result.verified).toBe(1);
  expect(result.verifiedActions).toBe(2);
  expect(result.manualOnly.length).toBe(input.length - 2);
  expect(result.notReproduced).toEqual([3766]);
  expect(result.indexed).toBe(candidates.length);
  const key = (control: string, action: string) => JSON.stringify([control, action]);
  const grouped = candidates.flatMap(c => c.actions.map(action => ({ id: c.pr, key: key(c.control, action) })));
  const covered = new Set(grouped.filter(c => input.some(row => row.id === c.id)).map(c => c.key));
  const gaps = new Set(grouped.map(c => c.key).filter(k => !covered.has(k)));
  expect(result.pairs).toBe(covered.size + gaps.size);
  expect(result.replayedPairs).toBe(covered.size);
  expect(result.uncovered.map(r => key(r.control, r.action)).sort()).toEqual([...gaps].sort());
  for (const [i, group] of result.uncovered.entries()) {
    expect(group.ids).toEqual(grouped.filter(c => c.key === key(group.control, group.action)).map(c => c.id));
    if (i) expect(group.ids.length).toBeLessThanOrEqual(result.uncovered[i - 1]!.ids.length);
  }
});

test("a missing, duplicate or unsupported repair cannot inflate the benchmark", () => {
  const [row, ...rest] = rows;
  for (const broken of [
    rest, [rest[0]!, ...rest], [{ ...row!, id: 0 }, ...rest],
    [{ ...row!, status: "verified-repair" as const }, ...rest],
    [{ ...row!, fixedActions: ["Tab"] }, ...rest],
  ]) expect(() => summarizeReplays(broken)).toThrow();
});

test("only Chromium exercises sibling dialog touch scrolling, without repair credit", () => {
  const other = rows.filter(row => row.id !== 3796);
  expect(() => summarizeReplays(other, "chromium")).toThrow();
  const chromium = summarizeReplays(rows, "chromium");
  expect(chromium.manualOnly).toContain(3796);
  for (const browser of ["firefox", "webkit"] as const) {
    expect(() => summarizeReplays(rows, browser)).toThrow();
    const result = summarizeReplays(other, browser);
    expect(result.replayedPairs).toBe(chromium.replayedPairs - 1);
    expect(result.uncovered.some(group => group.ids.includes(3796))).toBe(true);
    expect(result.verified).toBe(chromium.verified);
  }
});
