// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { candidates } from "./upstream-candidates.ts";
import { dependencies } from "../fixtures/headlessui/package.json";

export const activationCases = [
  [2708, "ui1717", "ui1718", "Hide the inactive tab panel from assistive technology"],
  [2610, "ui1715", "ui1716", "Disable a combobox on opening"],
  [2890, "ui200a1", "ui200", "Click an ARIA-disabled checkbox switch"],
] as const;

export const oracleCases = [
  ...activationCases,
  [3726, "ui222", "ui223", "Click switches sibling menu"],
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
  [2471, "ui1714", "ui1715", "Menu typeahead with hidden decorations"],
  [3466, "ui215", "ui216", "Reach a listbox inside a sibling wrapper"],
  [1511, "ui163", "ui164", "Escape from a closed combobox inside a dialog"],
] as const;

export const touchCases = [
  [3755, "ui224", "ui225", "Tap a listbox over its trigger"],
  [3796, "ui228", "ui229", "Touch scroll in a second dialog"],
  [2889, "ui200a1", "ui200", "Pan inside a horizontal scroller"],
] as const;

// These actions run only on local fixtures. They never authorize an oracle
// action on an application or count as verified repairs.
export const referenceCases = [
  [3251, "ui204", "ui210", "Click a disabled checkbox and check focus"],
  [2293, "ui1711", "ui1712", "Click a popover inside its parent"],
  [2626, "ui1716", "ui1717", "Reset a multiple listbox selection"],
  [2674, "ui1716", "ui1717", "Move to an offscreen tab with ArrowRight"],
  [3218, "ui203", "ui204", "Dismiss a dialog on a scrolled page"],
  [2093, "ui175", "ui176", "Shift+Tab across positive tab indices"],
  [2213, "ui177", "ui178", "Wrap a controlled tab index below zero"],
  [2712, "ui1717", "ui1718", "Move focus away from an open combobox"],
  [2891, "ui1717", "ui200", "Drag on a static dialog surface"],
  [3166, "ui1719", "ui200", "Drag over a dialog input"],
  [2635, "ui1716", "ui1717", "Smooth scrolling during a modal lock"],
  [2215, "ui178", "ui179", "Wheel after dismissing the first dialog"],
  [2100, "ui175", "ui176", "Drag on the backdrop"],
  [2919, "ui1718", "ui1719", "Cancel a backdrop click"],
  [2690, "ui1717", "ui1718", "Count dismissals on a single tap"],
  [2485, "ui1714", "ui1715", "Click in a sibling frame"],
  [3266, "ui204", "ui210", "Swipe outside a popover"],
  [3795, "ui228", "ui229", "Swipe from the combobox trigger"],
  [3792, "ui227", "ui228", "Change immediate mode before focus"],
  [2272, "ui1710", "ui1711", "Refocus after choosing an option"],
  [3785, "ui227", "ui228", "Clear a selection after Tab"],
  [3734, "ui223", "ui224", "Filter after scrolling to the last virtual row"],
  [2265, "ui1712", "ui1713", "Click a switch label"],
  [3709, "ui222", "ui223", "Follow a link in a field label"],
  [3465, "ui215", "ui216", "Open a nested disclosure and dismiss it"],
  [3037, "ui1718", "ui1719", "Insert before a controlled tab"],
  [2613, "ui1715", "ui1716", "Enter in a form without a submit button"],
  [2347, "ui1713", "ui1714", "Switch from keyboard to pointer focus"],
  [2426, "ui1714", "ui1715", "Confirm a composition before searching"],
  [2069, "ui174", "ui175", "Hold the pointer over a scrolling menu"],
  [1887, "ui172", "ui173", "Tab to the controlled selection"],
  [1835, "ui170", "ui171", "Press Space on a radio in a disabled fieldset"],
] as const;
export const cases = [...oracleCases, ...touchCases, ...referenceCases] as const;
const eligible = new Set<number>([...oracleCases, ...touchCases].map(([id]) => id));
assert.equal(new Set(cases.map(([id]) => id)).size, cases.length);
for (const [id, old, next] of cases) {
  const source = candidates.find(candidate => candidate.pr === id);
  assert.ok(source, "Missing source for " + id);
  assert.equal(dependencies[next], "npm:@headlessui/react@" + source.version);
  const version = (spec: string) => spec.split("@").at(-1)!;
  assert.equal(Bun.semver.order(version(dependencies[old]), version(dependencies[next])), -1, "Build order for " + id);
}

export type ReplayEvidence = {
  id: number;
  status: "verified-repair" | "manual-only" | "not-reproduced";
  observed: string[];
  fixedActions: string[];
};

const repairs: Readonly<Partial<Record<number, readonly [string, string]>>> = {
  2708: ["INVALID_ARIA_STATE/ArrowRight", "Arrow hides inactive tabpanel"],
  2610: ["INVALID_ARIA_STATE/click", "Click syncs combobox expanded state"],
  3755: ["INVALID_ARIA_STATE/touch", "Touch opens listbox"],
  2890: ["INVALID_ARIA_STATE/click", "Click preserves disabled state"],
  3726: ["INVALID_ARIA_STATE/click", "Click switches sibling menu"],
  1511: ["ESCAPE_NOT_CLOSED", "Escape closes panel"],
  3796: ["MODAL_SCROLL_BLOCKED", "Touch scrolls dialog"],
  2889: ["MODAL_SCROLL_BLOCKED", "Touch scrolls dialog"],
  2471: ["KEYBOARD_NAV_BROKEN/typeahead", "Menu typeahead"],
  3466: ["KEYBOARD_NAV_BROKEN/Tab", "Tab exits listbox"],
  1673: ["KEYBOARD_NAV_BROKEN/Tab", "Tab exits menu"],
  2172: ["FOCUS_TRAP_ESCAPE", "Shift+Tab containment"],
  3389: ["FOCUS_TRAP_ESCAPE", "Shift+Tab containment"],
  3704: ["FOCUS_NOT_RESTORED", "Escape returns focus"],
  1424: ["NESTED_ESCAPE_CLOSED_PARENT", "Escape preserves parent"],
  3721: ["KEYBOARD_NAV_BROKEN/ArrowUp", "Listbox keyboard reopen"],
  3239: ["KEYBOARD_NAV_BROKEN/Tab", "Tab enters popover"],
  3769: ["KEYBOARD_NAV_BROKEN/ArrowDown", "Arrow scrolls menu"],
};

export function expectedRepairActions(id: number, observed: readonly string[]) {
  if (id === 3798) {
    return observed.map(code => {
      assert.ok(code === "KEYBOARD_NAV_BROKEN/Home" || code === "KEYBOARD_NAV_BROKEN/End");
      return code.split("/")[1] + " caret";
    }).sort();
  }
  const repair = repairs[id];
  assert.deepEqual(observed, repair ? [repair[0]] : [], "Unexpected findings for " + id);
  return repair ? [repair[1]] : [];
}

// Count repairs by published change and inventory by control/action. One fix
// can exercise multiple keys. A manual observation never verifies a repair.
export function summarizeReplays(rows: readonly ReplayEvidence[], browser: "chromium" | "firefox" | "webkit" = "chromium") {
  const required = browser === "chromium" ? cases : oracleCases;
  const ids = new Set(rows.map(row => row.id));
  assert.ok(rows.length === required.length && ids.size === required.length && required.every(([id]) => ids.has(id)),
    "Every published case needs exactly one result");
  for (const row of rows) {
    const verified = row.status === "verified-repair";
    assert.ok((verified || row.status === "manual-only" || row.status === "not-reproduced") &&
      (!verified || eligible.has(row.id)) && verified === !!row.observed.length && verified === !!row.fixedActions.length &&
      new Set(row.fixedActions).size === row.fixedActions.length, "Inconsistent repair evidence for " + row.id);
    if (verified) assert.deepEqual(row.fixedActions, expectedRepairActions(row.id, row.observed));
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
  const ranked = [...pairs.values()].sort((a, b) => b.ids.length - a.ids.length);
  const uncovered = ranked.filter(group => !group.ids.some(id => ids.has(id)));
  const results = new Map(rows.map(row => [row.id, row]));
  const matched = (group: (typeof ranked)[number], requireRepair: boolean) => group.ids.some(id => {
    const row = results.get(id);
    if (!row || row.status === "not-reproduced") return false;
    if (row.status === "manual-only") return !requireRepair;
    // A platform can implement only one of the two native caret keys.
    return id !== 3798 || row.fixedActions.includes(group.action + " caret");
  });
  const unverified = ranked.filter(group => !matched(group, true));
  const matching = (status: ReplayEvidence["status"]) => rows.filter(r => r.status === status)
    .map(r => r.id).sort((a, b) => a - b);
  const notReproduced = candidates.map(c => c.pr).filter(id => results.get(id)?.status === "not-reproduced");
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
    reproducedPairs: ranked.filter(group => matched(group, false)).length,
    verifiedPairs: pairs.size - unverified.length,
    referenceOnly: rows.filter(row => !eligible.has(row.id)).map(row => row.id).sort((a, b) => a - b),
    uncovered,
    unverified,
  };
}
