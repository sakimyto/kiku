// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { candidates } from "./upstream-candidates.ts";
import { dependencies } from "../fixtures/headlessui/package.json";

export const cases = [
  [1673, "ui166", "ui170", "Menu Tab"],
  [2172, "ui177", "ui178", "Single-button dialog Tab"],
  [3704, "ui222", "ui223", "SVG opener focus return"],
  [3798, "ui228", "ui229", "Closed combobox caret"],
  [1424, "ui161", "ui162", "Child cancels Escape"],
  [2145, "ui177", "ui178", "Reversed tab order"],
  [3721, "ui222", "ui223", "Listbox reopen selection"],
  [3389, "ui227", "ui228", "Summary receives dialog focus"],
  [3766, "ui226", "ui227", "Single menu item activation"],
  [3768, "ui226", "ui227", "Programmatic menu opening"],
  [3239, "ui203", "ui204", "Tab into a portalled popover"],
  [3769, "ui226", "ui227", "Menu scroll under a stationary pointer"],
  [3236, "ui203", "ui204", "Filter into a virtual combobox"],
  [3791, "ui227", "ui228", "Immediate combobox open marker"],
  [3796, "ui228", "ui229", "Touch scroll in a second dialog"],
] as const;

type Engine = "chromium" | "firefox" | "webkit";

export function casesFor(browser: Engine) {
  return cases.filter(([id]) => id !== 3796 || browser === "chromium");
}

assert.equal(new Set(cases.map(([id]) => id)).size, cases.length);
for (const [id, old, next] of cases) {
  const source = candidates.find(candidate => candidate.pr === id);
  assert.ok(source, "Missing source for " + id);
  assert.equal(dependencies[next], "npm:@headlessui/react@" + source.version);
  assert.notEqual(dependencies[old], dependencies[next]);
}

export type ReplayEvidence = {
  id: number;
  status: "verified-repair" | "manual-only" | "not-reproduced";
  observed: string[];
  fixedActions: string[];
};

// Count repairs by published change and inventory by control/action. One fix
// can exercise multiple keys. A manual observation never verifies a repair.
export function summarizeReplays(rows: readonly ReplayEvidence[], browser: Engine = "chromium") {
  const expected = casesFor(browser);
  const ids = new Set(rows.map(row => row.id));
  assert.ok(rows.length === expected.length && ids.size === expected.length && expected.every(([id]) => ids.has(id)),
    "Every published case needs exactly one result");
  for (const row of rows) {
    const verified = row.status === "verified-repair";
    assert.ok((verified || row.status === "manual-only" || row.status === "not-reproduced") &&
      verified === !!row.observed.length && verified === !!row.fixedActions.length &&
      new Set(row.fixedActions).size === row.fixedActions.length, "Inconsistent repair evidence for " + row.id);
  }

  const pairs = new Map<string, { control: string; action: string; ids: number[] }>();
  for (const { pr, control, actions } of candidates) {
    for (const action of actions) {
      const key = JSON.stringify([control, action]);
      const group = pairs.get(key) ?? { control, action, ids: [] };
      group.ids.push(pr);
      pairs.set(key, group);
    }
  }
  // Stable ties and IDs retain the candidate index's release order.
  const uncovered = [...pairs.values()].filter(group => !group.ids.some(id => ids.has(id)))
    .sort((a, b) => b.ids.length - a.ids.length);
  const matching = (status: ReplayEvidence["status"]) => rows.filter(r => r.status === status)
    .map(r => r.id).sort((a, b) => a - b);
  const notReproduced = matching("not-reproduced");
  return {
    indexed: candidates.length,
    total: rows.length,
    reproduced: rows.length - notReproduced.length,
    verified: matching("verified-repair").length,
    verifiedActions: rows.reduce((count, row) => count + row.fixedActions.length, 0),
    manualOnly: matching("manual-only"),
    notReproduced,
    pairs: pairs.size,
    replayedPairs: pairs.size - uncovered.length,
    uncovered,
  };
}
