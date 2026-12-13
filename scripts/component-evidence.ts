// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { candidates } from "./upstream-candidates.ts";
import { catalog } from "../design-system/patterns.ts";

export type Action =
  | "click"
  | "right-click"
  | "input"
  | "hover"
  | "scroll"
  | "drag"
  | "display"
  | "Tab"
  | "Shift+Tab"
  | "Escape"
  | "arrows"
  | "Home"
  | "End"
  | "Enter"
  | "Space"
  | "Backspace"
  | "Shift+F10"
  | "?";
export type ComponentCase = { id: string; actions: Action[]; test: string };

const root = join(import.meta.dir, "..");
const families: Record<string, string[]> = {
  "Modal or drawer": [
    "modal",
    "alert-dialog",
    "drawer",
    "bottom-sheet",
    "dialog-enhancement",
    "confirm-dialog",
    "hotkey-help-dialog",
    "command-palette",
  ],
  Menu: ["action-menu", "context-menu"],
  Combobox: ["combobox", "command-palette", "multi-select-chips"],
  Tabs: ["aria-tabs", "css-tabs"],
  "Listbox or select": ["native-select", "custom-select", "multi-select-chips", "master-detail-list"],
  "Tooltip or popover": ["tooltip", "popover", "hover-card", "split-button"],
  "Disclosure or accordion": ["disclosure", "accordion", "accordion-keys", "collapsible-sidebar"],
  Tree: ["tree-view", "tree-keyboard"],
  "Form field": [
    "fields",
    "search-bar",
    "date-time-input",
    "floating-label-input",
    "otp-pin-input",
    "tag-input",
    "inline-edit",
    "date-range-presets",
    "password-toggle",
    "character-counter",
    "number-stepper",
    "live-lint",
  ],
  "Checkbox, radio or switch": [
    "checks",
    "chips",
    "switch",
    "document-switch",
    "segmented",
    "color-swatch-picker",
    "star-rating",
  ],
  "Button or link": [
    "buttons",
    "nav-link",
    "breadcrumb",
    "pagination",
    "sidebar-nav",
    "footer-links",
    "copy",
    "copy-code-block",
    "theme-toggle",
  ],
  Table: ["data-table", "sort-table", "data-table-filter", "feature-comparison"],
  "Other or unknown": [],
};
const interactions: Record<string, Action | undefined> = {
  "Open or click": "click",
  Tab: "Tab",
  "Shift+Tab": "Shift+Tab",
  Escape: "Escape",
  "Arrow keys": "arrows",
  Home: "Home",
  End: "End",
  Enter: "Enter",
  Space: "Space",
  "Type or edit": "input",
  Hover: "hover",
  Scroll: "scroll",
  "Other or unknown": undefined,
};

for (const row of candidates) {
  if (!Object.hasOwn(families, row.control) || row.actions.some(key => !Object.values(interactions).some(action => action === key))) {
    throw new Error("Unmapped category in candidate " + row.pr);
  }
}

function regressionPlan(outcome: string, control: string, action: Action | undefined) {
  const priority = outcome === "Marked fixed while still broken" ? "stop"
    : outcome === "Confirmed repair" ? "control" : "investigate";
  const expectation = {
    "Marked fixed while still broken": "withhold fixed status if the same action cannot be observed",
    "Missed issue": "detect the independent failing action",
    "False alarm": "keep the healthy interaction clear",
    "Incomplete check": "distinguish an incomplete run from a successful repair",
    "Confirmed repair": "retain the repaired behavior as a positive control",
  }[outcome];
  if (!expectation) throw new Error("Unmapped report outcome");
  return {
    priority,
    expectation,
    checks: ["independent browser observation", "same failure after cosmetic edit", "clean repaired control", "similar healthy control"],
    candidates: candidates.filter(row => row.control === control && action && row.actions.includes(action))
      .map(({pr,version,probe}) => ({pr,version,probe,source:"https://github.com/tailwindlabs/headlessui/pull/" + pr})),
  };
}

type Dropdown = { id: string; attributes: { label: string; options: string[] } };
type Consent = { attributes: { label: string; options: { label: string; required: boolean }[] } };
const form = Bun.YAML.parse(readFileSync(join(root, ".github/ISSUE_TEMPLATE/beta.yml"), "utf8")) as {
  title: string;
  body: [unknown, Dropdown, Dropdown, Dropdown, Dropdown, Consent];
};
const [, outcome, widget, action, timing, consent] = form.body;
const english = (option: string) => option.split(" / ")[0]!;

// Parse only the rendered form. Never forward input text or GitHub metadata.
function choices(issue: unknown) {
  if (
    !issue ||
    typeof issue !== "object" ||
    "pull_request" in issue ||
    !("title" in issue) ||
    issue.title !== form.title ||
    !("body" in issue) ||
    typeof issue.body !== "string"
  )
    return;
  const lines = issue.body
    .replaceAll("\r\n", "\n")
    .split("\n")
    .filter((line) => line.trim() !== "");
  function choice(field: Dropdown) {
    if (lines.shift() !== "### " + field.attributes.label) return;
    const value = lines.shift();
    const match = field.attributes.options.find((option) => option === value);
    return match && english(match);
  }
  const selection = {
    outcome: choice(outcome),
    widget: choice(widget),
    action: choice(action),
    timing: choice(timing),
  };
  if (
    !selection.outcome ||
    !selection.widget ||
    !selection.action ||
    !selection.timing ||
    lines.shift() !== "### " + consent.attributes.label
  )
    return;
  for (const { label, required } of consent.attributes.options) {
    if (!required || lines.shift()?.replace(/^- \[X\] /, "- [x] ") !== "- [x] " + label) return;
  }
  if (lines.length || consent.attributes.options.length !== 2) return;
  return { outcome: selection.outcome, widget: selection.widget, action: selection.action, timing: selection.timing };
}

export function aggregate(issues: unknown[], cases: ComponentCase[]) {
  const buckets = new Map<string, NonNullable<ReturnType<typeof choices>> & { count: number }>();
  let accepted = 0;
  for (const issue of issues) {
    const values = choices(issue);
    if (!values) continue;
    accepted++;
    const key = JSON.stringify(values);
    const group = buckets.get(key);
    if (group) group.count++;
    else buckets.set(key, { ...values, count: 1 });
  }
  const groups = [...buckets]
    .sort(([a, x], [b, y]) => y.count - x.count || (a < b ? -1 : 1))
    .map(([, group]) => {
      const matches = cases.filter((c) => families[group.widget]?.includes(c.id));
      const key = interactions[group.action];
      return {
        ...group,
        regression: regressionPlan(group.outcome, group.widget, key),
        related: matches.map((c) => c.id),
        exercised: matches.filter((c) => key && c.actions.includes(key)).map((c) => c.id),
      };
    });
  return { accepted, rejected: issues.length - accepted, groups };
}

export function componentReport(cases: ComponentCase[], issues?: unknown[]) {
  const results = new Map(cases.map((c) => [c.id, c]));
  const entries = catalog();
  if (results.size !== cases.length || cases.length !== entries.length)
    throw new Error("Incomplete or duplicate component cases");
  for (const id of Object.values(families).flat()) {
    if (!results.has(id)) throw new Error("Unknown report target " + id);
  }
  for (const [field, routing] of [
    [widget, families],
    [action, interactions],
  ] as const) {
    if (field.attributes.options.some((option) => !Object.hasOwn(routing, english(option)))) {
      throw new Error("Missing report mapping for " + field.id);
    }
  }
  const components = entries.map(({ id, layer, category }) => {
    const result = results.get(id);
    if (!result?.actions.length || !result.test) throw new Error("Missing browser case for " + id);
    return { ...result, layer, category };
  });
  const displayOnly = components.filter((c) => c.actions.includes("display")).length;
  const totals = { components: components.length, interaction: components.length - displayOnly, displayOnly };
  return { browser: "chromium", totals, components, reports: issues && aggregate(issues, components) };
}

if (import.meta.main) {
  let issues: unknown[] | undefined;
  const args = process.argv.slice(2);
  if (args.length) {
    if (args.length !== 1 || args[0] !== "--issues") {
      console.error("Usage: bun run bench:components [--issues]");
      process.exit(1);
    }
    try {
      issues = JSON.parse(await Bun.stdin.text());
      if (!Array.isArray(issues)) throw new Error();
    } catch {
      console.error("Expected a JSON array of issues on stdin.");
      process.exit(1);
    }
  }
  const run = Bun.spawnSync([process.execPath, "--no-env-file", "test", "tests/design-system-interactions.test.ts"], {
    cwd: root,
    env: { ...process.env, KIKU_COMPONENT_REPORT: "1" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const prefix = "KIKU_COMPONENTS=";
  const lines = run.stdout
    .toString()
    .split("\n")
    .filter((line) => line.startsWith(prefix));
  if (run.exitCode !== 0 || lines.length !== 1) {
    process.stderr.write(run.stderr);
    throw new Error("Component suite did not complete");
  }
  console.log(JSON.stringify(componentReport(JSON.parse(lines[0]!.slice(prefix.length)), issues), null, 2));
}
