import { expect, test } from "bun:test";
import { cases, oracleCases, summarizeReplays, type ReplayEvidence } from "../scripts/upstream-coverage.ts";
import { candidates } from "../scripts/upstream-candidates.ts";

// Exercise accounting independently of the browser runner. Synthetic results
// stay in this test and cannot satisfy a real benchmark.
const rows: ReplayEvidence[] = cases.map(([id]) => ({
  id, status: "manual-only", fixedActions: [], observed: [],
}));

test("a published comparison keeps one row per fix, including misses and browser-specific gaps", () => {
  expect(rows.map(r => r.id)).toEqual(expect.arrayContaining([
    1673, 2172, 3704, 3798, 1424, 2145, 3721, 3389, 3766, 3768, 3239, 3769, 3236, 3791,
  ]));
  const input = rows.map((row): ReplayEvidence => {
    if (row.id === 3798) return { id: row.id, status: "verified-repair",
      fixedActions: ["End caret", "Home caret"], observed: ["KEYBOARD_NAV_BROKEN/End", "KEYBOARD_NAV_BROKEN/Home"] };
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

test("a platform with only one native caret key cannot verify the other key or claim touch coverage", () => {
  const common = oracleCases.map(([id]): ReplayEvidence => id === 3798
    ? { id, status: "verified-repair", fixedActions: ["End caret"], observed: ["KEYBOARD_NAV_BROKEN/End"] }
    : { id, status: "manual-only", fixedActions: [], observed: [] });
  const report = summarizeReplays(common, "webkit");
  expect(report.verifiedPairs).toBe(1);
  expect(report.reproducedPairs).toBe(report.replayedPairs - 1);
  expect(report.unverified.some(r => r.control === "Combobox" && r.action === "Home")).toBe(true);
  expect(report.unverified.some(r => r.control === "Combobox" && r.action === "End")).toBe(false);
  expect(report.uncovered.find(r => r.control === "Modal or drawer" && r.action === "scroll")?.ids)
    .toEqual([3796, 2891, 2889, 3166, 2635, 2215, 2100]);
  expect(() => summarizeReplays(common)).toThrow();
  expect(() => summarizeReplays(rows, "firefox")).toThrow();
});

test("a different action, a fabricated finding or a reference observation cannot certify a repair", () => {
  for (const [id, code, action] of [
    [3798, "KEYBOARD_NAV_BROKEN/End", "Home caret"],
    [2471, "KEYBOARD_NAV_BROKEN/Tab", "Menu typeahead"],
    [3796, "MODAL_SCROLL_BLOCKED", "Escape returns focus"],
    [3766, "KEYBOARD_NAV_BROKEN/Tab", "Tab exits menu"],
    [3734, "MODAL_SCROLL_BLOCKED", "Touch scrolls dialog"],
  ] as const) {
    const wrong = rows.map((r): ReplayEvidence => r.id === id
      ? { ...r, status: "verified-repair", observed: [code], fixedActions: [action] } : r);
    expect(() => summarizeReplays(wrong), String(id)).toThrow();
  }
});

test("all indexed actions get a real Chromium replay, including the seven modal scroll changes", () => {
  const report = summarizeReplays(rows);
  expect(report.pairs).toBe(34);
  expect(report.replayedPairs).toBe(34);
  expect(report.uncovered).toEqual([]);
  expect(report.reproducedPairs).toBe(34);
  expect(report.verifiedPairs).toBe(0);
  expect(report.unverified).toHaveLength(34);
  const scroll = report.unverified.find(r => r.control === "Modal or drawer" && r.action === "scroll")!;
  expect(scroll.ids).toEqual([3796, 2891, 2889, 3166, 2635, 2215, 2100]);
  expect(rows.map(r => r.id)).toEqual(expect.arrayContaining(scroll.ids));
  const unchanged = rows.map((r): ReplayEvidence => scroll.ids.includes(r.id)
    ? { ...r, status: "not-reproduced" } : r);
  expect(summarizeReplays(unchanged)).toMatchObject({
    replayedPairs: 34, reproducedPairs: 33, verifiedPairs: 0,
  });
  const invented = rows.map((r): ReplayEvidence => r.id === 2891
    ? { ...r, status: "verified-repair", observed: ["scroll"], fixedActions: ["scroll"] } : r);
  expect(() => summarizeReplays(invented)).toThrow();
});

test("only the paired sibling click can verify the menu repair", () => {
  expect(oracleCases.some(([id]) => id === 3726)).toBe(true);
  const paired = rows.map((row): ReplayEvidence => row.id === 3726
    ? { ...row, status: "verified-repair", observed: ["INVALID_ARIA_STATE/click"],
        fixedActions: ["Click switches sibling menu"] } : row);
  const result = summarizeReplays(paired);
  expect(result).toMatchObject({ verified: 1, verifiedActions: 1, verifiedPairs: 1 });
  expect(result.referenceOnly).toEqual(expect.arrayContaining([2093, 2213, 2674, 3218, 2712]));
  expect(result.unverified.some(group => group.control === "Menu" && group.action === "click")).toBe(false);
  expect(() => summarizeReplays(paired.map(row => row.id === 3726
    ? { ...row, fixedActions: ["Tab exits menu"] } : row))).toThrow();
});

test("unindexed blur and click differences cannot count as Tab and Space reproductions", () => {
  const input = rows.map((row): ReplayEvidence => row.id === 2712 || row.id === 1835
    ? { ...row, status: "not-reproduced" } : row);
  const result = summarizeReplays(input);
  expect(result).toMatchObject({
    total: 56, reproduced: 54, notReproduced: [2712, 1835],
    pairs: 34, replayedPairs: 34, reproducedPairs: 33,
  });
  expect(summarizeReplays([...input].reverse())).toEqual(result);
});

test("four published actions need distinct repair evidence and a phone for the listbox", () => {
  const actions = new Map<number, readonly [string, string]>([
    [2708, ["ArrowRight", "Arrow hides inactive tabpanel"]],
    [2610, ["click", "Click syncs combobox expanded state"]],
    [3755, ["touch", "Touch opens listbox"]],
    [2890, ["click", "Click preserves disabled state"]],
  ] as const);
  const verified = rows.map((row): ReplayEvidence => {
    const action = actions.get(row.id);
    return action ? { ...row, status: "verified-repair", observed: ["INVALID_ARIA_STATE/" + action[0]],
      fixedActions: [action[1]] } : row;
  });
  const report = summarizeReplays(verified);
  expect(report).toMatchObject({ total: 56, verified: 4, verifiedPairs: 4, verifiedActions: 4 });
  for (const [id, [, action]] of actions) {
    expect(action).toMatch(/^[a-zA-Z+ ]{1,64}$/);
    expect(report.referenceOnly).not.toContain(id);
    expect(oracleCases.some(([pr]) => pr === id)).toBe(id !== 3755);
    expect(() => summarizeReplays(verified.map(row => row.id === id
      ? { ...row, fixedActions: ["Click switches sibling menu"] } : row))).toThrow();
  }
  expect(report.referenceOnly).toEqual(expect.arrayContaining([2293, 2626, 2674, 3218, 3251]));
});
