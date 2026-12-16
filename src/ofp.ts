// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

type Id = `${"b" | "p" | "i"}${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}` | "before" | "after" | "inside" | "child" | "item";
type Key = "Tab" | "Shift+Tab" | "Escape" | "ArrowUp" | "ArrowDown" | "Home" | "End" | "Enter" | "Space";
export interface OfpNode {
  id: Id;
  tag: "button" | "div" | "svg" | "input" | "details" | "summary" | "ul" | "li";
  role?: "dialog" | "menu" | "menuitem" | "combobox" | "listbox" | "option" | "tabs" | "tab" | "tabpanel";
  mount?: "sync" | "deferred-next-frame" | "delayed-150ms";
}
export type OfpStep =
  | { op: "focus" | "click" | "dom-click"; target: Id }
  | { op: "press"; key: Key }
  | { op: "setCaret"; target: Id; position: number }
  | { op: "wait"; until: "next-frame" | "150ms" };

export type OfpExpectation = {
  checks: Array<{ after: number; target: Id } & (
    | { kind: "focus" }
    | { kind: "visible"; value: boolean }
    | { kind: "caret"; position: number }
    | { kind: "active"; item: Id }
  )>;
};

interface Recipe {
  nodes: OfpNode[];
  steps: OfpStep[];
  expected: OfpExpectation;
}
export type OfpBehaviorPreset = keyof typeof presets;
export interface OfpCapsuleV1 {
  protocol: "ofp/1";
  tool: "kiku";
  outcome: "missed" | "false_alarm" | "confirmed";
  preset: OfpBehaviorPreset;
  env: {
    engine: "chromium" | "firefox" | "webkit";
    viewport: "1280x800" | "900x700" | "375x812";
  };
  capsule: Recipe;
}

export type OfpValidationIssue = "too_large" | "invalid_json" | "not_allowlisted";

export const consentNotice = "Local only. No free text, URLs, logs, or credentials. Sharing requires explicit consent for the exact public post and regression test reuse. GitHub makes your username public.";

interface Observation {
  violations: number;
  codes: string[];
}
export interface OfpPackResult extends ReturnType<typeof describeOfpCapsule> {
  replayed: true;
  outcome: OfpCapsuleV1["outcome"];
  independentCheck: { faultyMatchedExpectation: boolean; repairedMatchedExpectation: boolean };
  observedByTool: Observation;
  repairedByTool: Observation;
  registry: OfpRegistryAgreement;
}

export type OfpRegistryAgreement = "agrees" | "disagrees";

const button: OfpNode = { tag: "button", id: "b1" };
const panel: OfpNode = { tag: "div", role: "dialog", id: "p1" };
const inside: OfpNode = { tag: "button", id: "inside" };
const menu: OfpNode[] = [button, { tag: "div", role: "menu", id: "p1" },
  { tag: "button", role: "menuitem", id: "item" }, { tag: "button", id: "after" }];
const focus: OfpStep = { op: "focus", target: "b1" };
const open: OfpStep[] = [focus, { op: "click", target: "b1" }];
const press = (key: Key): OfpStep => ({ op: "press", key });
const caret: OfpStep = { op: "setCaret", target: "b1", position: 2 };
const frame: OfpStep = { op: "wait", until: "next-frame" };

const presets = {
  "menu-tab": {
    nodes: menu, steps: [...open, press("Tab")],
    expected: { checks: [
      { after: 2, kind: "visible", target: "p1", value: true },
      { after: 3, kind: "visible", target: "p1", value: false },
      { after: 3, kind: "focus", target: "after" },
    ] },
  },
  "programmatic-dom-click": {
    nodes: menu, steps: [{ op: "dom-click", target: "b1" }, { op: "wait", until: "150ms" }],
    expected: { checks: [{ after: 2, kind: "visible", target: "p1", value: true }] },
  },
  "dialog-single-tab": {
    nodes: [button, panel, inside], steps: [...open, press("Tab")],
    expected: { checks: [{ after: 3, kind: "focus", target: "inside" }] },
  },
  "dialog-svg-opener": {
    nodes: [{ tag: "svg", id: "b1" }, panel, inside], steps: [...open, press("Escape")],
    expected: { checks: [
      { after: 2, kind: "focus", target: "inside" },
      { after: 3, kind: "visible", target: "p1", value: false },
      { after: 3, kind: "focus", target: "b1" },
    ] },
  },
  "dialog-summary-shift-tab": {
    nodes: [button, panel, { tag: "details", id: "p2" }, { tag: "summary", id: "inside" }],
    steps: [...open, press("Shift+Tab")],
    expected: { checks: [{ after: 3, kind: "focus", target: "inside" }] },
  },
  "nested-escape": {
    nodes: [button, panel, inside, { tag: "div", id: "child" }, { tag: "button", id: "item" }],
    steps: [...open, { op: "click", target: "inside" }, press("Escape")],
    expected: { checks: [
      { after: 3, kind: "focus", target: "item" },
      { after: 4, kind: "visible", target: "child", value: false },
      { after: 4, kind: "visible", target: "p1", value: true },
    ] },
  },
  "closed-combobox-caret": {
    nodes: [{ tag: "input", id: "b1", role: "combobox" }],
    steps: [focus, caret, press("Home"), caret, press("End")],
    expected: { checks: [
      { after: 3, kind: "caret", target: "b1", position: 0 },
      { after: 5, kind: "caret", target: "b1", position: 4 },
    ] },
  },
  "deferred-listbox-options": {
    nodes: [button, { tag: "ul", role: "listbox", id: "p1" },
      { tag: "li", role: "option", id: "i1", mount: "deferred-next-frame" },
      { tag: "li", role: "option", id: "i2", mount: "deferred-next-frame" }],
    steps: [focus, press("ArrowUp"), frame, press("Escape"), press("ArrowDown"), frame],
    expected: { checks: [
      { after: 3, kind: "active", target: "p1", item: "i2" },
      { after: 6, kind: "active", target: "p1", item: "i1" },
    ] },
  },
} satisfies Record<string, Recipe>;

export interface OfpKnownShape {
  source: `tailwindlabs/headlessui#${number}`;
  verdict: "confirmed" | "missed";
  codes: readonly string[];
  noControl?: ReadonlyArray<{ platform: NodeJS.Platform; engine: OfpCapsuleV1["env"]["engine"] }>;
}

export const knownOfpShapes = {
  "menu-tab": { source: "tailwindlabs/headlessui#1673", verdict: "confirmed", codes: ["KEYBOARD_NAV_BROKEN"] },
  "programmatic-dom-click": { source: "tailwindlabs/headlessui#3768", verdict: "missed", codes: [] },
  "dialog-single-tab": { source: "tailwindlabs/headlessui#2172", verdict: "confirmed", codes: ["FOCUS_TRAP_ESCAPE"] },
  "dialog-svg-opener": { source: "tailwindlabs/headlessui#3704", verdict: "confirmed", codes: ["FOCUS_NOT_RESTORED"] },
  "dialog-summary-shift-tab": { source: "tailwindlabs/headlessui#3389", verdict: "confirmed", codes: ["FOCUS_TRAP_ESCAPE"] },
  "nested-escape": { source: "tailwindlabs/headlessui#1424", verdict: "confirmed", codes: ["NESTED_ESCAPE_CLOSED_PARENT"] },
  "closed-combobox-caret": {
    source: "tailwindlabs/headlessui#3798", verdict: "confirmed", codes: ["KEYBOARD_NAV_BROKEN", "KEYBOARD_NAV_BROKEN"],
    noControl: [{ platform: "darwin", engine: "firefox" }, { platform: "darwin", engine: "webkit" }],
  },
  "deferred-listbox-options": { source: "tailwindlabs/headlessui#3721", verdict: "missed", codes: [] },
} satisfies Record<OfpBehaviorPreset, OfpKnownShape>;

export function createOfpCapsule(preset: OfpBehaviorPreset): OfpCapsuleV1 {
  if (typeof preset !== "string" || !Object.hasOwn(presets, preset)) invalid("not_allowlisted");
  return {
    protocol: "ofp/1", tool: "kiku", outcome: "missed", preset,
    env: { engine: "chromium", viewport: "900x700" },
    capsule: structuredClone(presets[preset]),
  };
}

function invalid(issue: OfpValidationIssue): never {
  throw new Error(
    issue === "too_large"
      ? "Invalid OFP capsule: too_large (4096 bytes maximum)"
      : "Invalid OFP capsule: " + issue,
  );
}

export function parseOfpCapsule(raw: unknown): OfpCapsuleV1 {
  let value: unknown = raw;
  if (typeof raw === "string") {
    if (Buffer.byteLength(raw) > 4096) invalid("too_large");
    try { value = JSON.parse(raw); } catch { invalid("invalid_json"); }
    // All allowed tokens are ASCII without spaces. Reject duplicate and escaped keys too.
    if (JSON.stringify(value) !== raw.replace(/\s/g, "")) invalid("invalid_json");
  }
  if (!value || typeof value !== "object") invalid("not_allowlisted");
  const { preset, outcome, env } = value as Partial<OfpCapsuleV1>;
  if (typeof preset !== "string" || !Object.hasOwn(presets, preset) ||
      (outcome !== "missed" && outcome !== "false_alarm" && outcome !== "confirmed") ||
      !env || (env.engine !== "chromium" && env.engine !== "firefox" && env.engine !== "webkit") ||
      (env.viewport !== "1280x800" && env.viewport !== "900x700" && env.viewport !== "375x812")) {
    invalid("not_allowlisted");
  }
  // Match the entire recipe, including every key and every intermediate assertion.
  const parsed = createOfpCapsule(preset);
  parsed.outcome = outcome;
  parsed.env = { engine: env.engine, viewport: env.viewport };
  if (!isDeepStrictEqual(value, parsed)) invalid("not_allowlisted");
  return parsed;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_, item) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
    : item);
}

export function serializeOfpCapsule(value: OfpCapsuleV1): string {
  return canonicalJson(value);
}

/** What the registry expects from one replay. A shape has no result where its own control does not work. */
export interface OfpKnownCell {
  source: OfpKnownShape["source"];
  verdict: OfpKnownShape["verdict"] | "no_control";
  codes: string[];
}

export function expectOfpCell(
  value: Pick<OfpCapsuleV1, "preset" | "env">, platform: NodeJS.Platform = process.platform,
): OfpKnownCell {
  const { source, verdict, codes, noControl }: OfpKnownShape = knownOfpShapes[value.preset];
  return noControl?.some(cell => cell.platform === platform && cell.engine === value.env.engine)
    ? { source, verdict: "no_control", codes: [] }
    : { source, verdict, codes: [...codes] };
}

export function describeOfpCapsule(value: OfpCapsuleV1, platform: NodeJS.Platform = process.platform) {
  return {
    protocol: value.protocol, preset: value.preset, env: value.env, declaredOutcome: value.outcome,
    reproHash: computeOfpReproHash(value), known: expectOfpCell(value, platform), consentNotice,
  } as const;
}

/** The repaired page failed the independent check, so the replay has no verdict. */
export class OfpControlError extends Error {
  readonly known: OfpKnownCell;
  readonly registry: OfpRegistryAgreement;
  readonly observedByTool: Observation;
  readonly repairedByTool: Observation;
  constructor(
    value: Pick<OfpCapsuleV1, "preset" | "env">, platform: NodeJS.Platform,
    observedByTool: Observation, repairedByTool: Observation,
  ) {
    const known = expectOfpCell(value, platform);
    const registry = compareOfpReplayToRegistry(known, {
      outcome: "no_control", codes: [...observedByTool.codes, ...repairedByTool.codes],
    });
    const where = `no working control on ${platform} with ${value.env.engine}`;
    // Count the codes, which the comparison above reads, so the message cannot contradict the verdict.
    const faulty = `${observedByTool.codes.length} finding${observedByTool.codes.length === 1 ? "" : "s"}`;
    super(
      `OFP repaired control did not match independent expectation for ${value.preset} on ${value.env.engine}. ` + (
        registry === "agrees" ? `The registry already lists ${where}, so there is nothing new to report.`
          : known.verdict !== "no_control" ? "The registry expects a working control here, so this is worth reporting."
            : `The registry lists ${where}, but kiku reported ${faulty} on the faulty page and ${repairedByTool.codes.length} on the repaired page, so this is worth reporting.`),
    );
    this.name = "OfpControlError";
    this.known = known;
    this.registry = registry;
    this.observedByTool = observedByTool;
    this.repairedByTool = repairedByTool;
  }
}

/** The one definition of agreement. A failed control is measured as `no_control` with the codes kiku reported on both pages. */
export function compareOfpReplayToRegistry(
  known: { verdict: OfpKnownCell["verdict"]; codes: readonly string[] },
  measured: { outcome: OfpCapsuleV1["outcome"] | "no_control"; codes: readonly string[] },
): OfpRegistryAgreement {
  return measured.outcome === known.verdict && isDeepStrictEqual(measured.codes, known.codes)
    ? "agrees" : "disagrees";
}

export function listOfpGaps() {
  const shapes = Object.entries(knownOfpShapes) as Array<[OfpBehaviorPreset, OfpKnownShape]>;
  const gaps = shapes.filter(([, shape]) => shape.verdict === "missed").map(([preset, { source }]) => ({ preset, source }));
  return { protocol: "ofp/1", shapes: shapes.length, caught: shapes.length - gaps.length, gaps } as const;
}

export function formatOfpPack(result: OfpPackResult | (ReturnType<typeof describeOfpCapsule> & { replayed: false })): string {
  const summary = result.replayed
    ? `${result.outcome} · findings ${result.observedByTool.violations} → ${result.repairedByTool.violations}`
    : "validated locally";
  const known = result.known.verdict === "no_control"
    ? `no working control on this platform with ${result.env.engine}` : result.known.verdict;
  const registry = !result.replayed ? ""
    : result.registry === "agrees" ? " · registry agrees, nothing new to report" : " · registry disagrees, worth reporting";
  return [
    `${result.preset} · ${result.env.engine} · ${summary}`,
    result.reproHash, result.consentNotice,
    `known ${result.known.source} · ${known}${registry}`,
  ].join("\n");
}

export function computeOfpReproHash(value: OfpCapsuleV1): string {
  const { protocol, tool, preset, env, capsule } = value;
  return "sha256:" + createHash("sha256").update(canonicalJson({ protocol, tool, preset, env, capsule })).digest("hex");
}

export function classifyOfpReplayOutcome(input: {
  preset: OfpBehaviorPreset;
  engine: OfpCapsuleV1["env"]["engine"];
  faultyMatchedExpectation: boolean;
  repairedMatchedExpectation: boolean;
  observedByTool: Observation;
  repairedByTool: Observation;
}): OfpCapsuleV1["outcome"] {
  if (!input.repairedMatchedExpectation) {
    throw new Error(`OFP repaired control did not match independent expectation for ${input.preset} on ${input.engine}`);
  }
  if (input.repairedByTool.violations > 0) return "false_alarm";
  if (input.faultyMatchedExpectation) {
    if (input.observedByTool.violations > 0) return "false_alarm";
    throw new Error(`OFP faulty fixture did not reproduce a fault for ${input.preset} on ${input.engine}`);
  }
  return input.observedByTool.violations > 0 ? "confirmed" : "missed";
}

type Variant = "faulty" | "repaired" | "healthy";

function dialog(kind: "single" | "svg" | "summary" | "nested", faulty: boolean) {
  const trigger = kind === "svg"
    ? '<svg id="b1" tabindex="0" width="72" height="60" aria-haspopup="dialog" aria-controls="p1" aria-expanded="false"><rect width="72" height="60"/></svg>'
    : '<button id="b1" aria-haspopup="dialog" aria-controls="p1" aria-expanded="false">Open</button>';
  const content = {
    single: '<button id="inside">Stay</button>',
    svg: '<button id="inside">Stay</button>',
    summary: '<details id="p2"><summary id="inside">Details</summary>More</details>',
    nested: `<button id="inside" aria-haspopup="true" aria-controls="child" aria-expanded="false">More</button>
      <div id="child" hidden><button id="item">Item</button></div>`,
  };
  return `${trigger}
    <div id="p1" role="dialog" aria-modal="true" aria-label="Settings" hidden>${content[kind]}</div>
    <script>
    const trigger = document.querySelector("#b1"), panel = document.querySelector("#p1");
    const inside = document.querySelector("#inside"), child = document.querySelector("#child");
    trigger.onclick = () => {
      panel.hidden = false;
      trigger.setAttribute("aria-expanded", "true");
      inside.focus();
    };
    if (child) inside.onclick = () => {
      child.hidden = false;
      inside.setAttribute("aria-expanded", "true");
      document.querySelector("#item").focus();
    };
    document.onkeydown = e => {
      if (panel.hidden) return;
      if (e.key === "Tab" && !(${faulty && kind === "single"} || (${faulty && kind === "summary"} && e.shiftKey))) {
        e.preventDefault();
      }
      if (e.key !== "Escape") return;
      if (child && !child.hidden) {
        child.hidden = true;
        inside.setAttribute("aria-expanded", "false");
        inside.focus();
        if (!${faulty}) return;
      }
      panel.hidden = true;
      trigger.setAttribute("aria-expanded", "false");
      ${faulty && kind === "svg" ? "" : "trigger.focus();"}
    };
    </script>`;
}

function menuHtml(fault: "tab" | "click" | null) {
  return `<button id="b1" aria-haspopup="menu" aria-expanded="false" aria-controls="p1">Options</button>
    <div id="p1" role="menu" tabindex="0" hidden>
      <button role="menuitem" id="item" tabindex="-1">Item</button>
    </div><button id="after">Next</button>
    <script>
    const trigger = document.querySelector("#b1"), panel = document.querySelector("#p1");
    function openMenu() {
      panel.hidden = false;
      trigger.setAttribute("aria-expanded", "true");
      panel.setAttribute("aria-activedescendant", "item");
      panel.focus();
    }
    trigger.onclick = e => {
      if (${fault === "click"} && !e.isTrusted) return;
      openMenu();
    };
    trigger.onkeydown = e => { if (e.key === "ArrowDown") openMenu(); };
    panel.onkeydown = e => {
      if (e.key !== "Escape" && e.key !== "Tab") return;
      e.preventDefault();
      if (${fault === "tab"} && e.key === "Tab") return;
      panel.hidden = true;
      trigger.setAttribute("aria-expanded", "false");
      (e.key === "Tab" ? document.querySelector("#after") : trigger).focus();
    };
    </script>`;
}

function listbox(faulty: boolean) {
  return `<button id="b1" aria-haspopup="listbox" aria-controls="p1" aria-expanded="false">Select</button>
    <ul id="p1" role="listbox" tabindex="-1" hidden></ul>
    <script>
    const trigger = document.querySelector("#b1"), panel = document.querySelector("#p1");
    function highlight(last) {
      const option = last ? panel.lastElementChild : panel.firstElementChild;
      if (option) panel.setAttribute("aria-activedescendant", option.id);
    }
    function show(last) {
      panel.hidden = false;
      trigger.setAttribute("aria-expanded", "true");
      panel.focus();
      if (${faulty}) highlight(last);
      requestAnimationFrame(() => {
        if (panel.hidden) return;
        panel.innerHTML = '<li id="i1" role="option">First</li><li id="i2" role="option">Last</li>';
        if (!${faulty}) highlight(last);
      });
    }
    trigger.onclick = () => show(false);
    trigger.onkeydown = e => {
      if (e.key === "ArrowUp" || e.key === "ArrowDown") show(e.key === "ArrowUp");
    };
    panel.onkeydown = e => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") highlight(e.key === "ArrowDown");
      if (e.key !== "Escape") return;
      panel.hidden = true;
      panel.replaceChildren();
      panel.removeAttribute("aria-activedescendant");
      trigger.setAttribute("aria-expanded", "false");
      trigger.focus();
    };
    </script>`;
}

const templates: Record<OfpBehaviorPreset, (faulty: boolean) => string> = {
  "menu-tab": faulty => menuHtml(faulty ? "tab" : null),
  "programmatic-dom-click": faulty => menuHtml(faulty ? "click" : null),
  "dialog-single-tab": faulty => dialog("single", faulty),
  "dialog-svg-opener": faulty => dialog("svg", faulty),
  "nested-escape": faulty => dialog("nested", faulty),
  "dialog-summary-shift-tab": faulty => dialog("summary", faulty),
  "deferred-listbox-options": listbox,
  "closed-combobox-caret": faulty => `<input id="b1" aria-label="Search" role="combobox"
    aria-autocomplete="list" aria-expanded="false" value="abcd">
    <script>document.querySelector("#b1").onkeydown = e => {
      if (${faulty} && (e.key === "Home" || e.key === "End")) e.preventDefault();
    };</script>`,
};

export function renderOfpCapsuleHtml(value: OfpCapsuleV1, variant: Variant): string {
  return `<!doctype html><html lang="en"><title>OFP</title>
    <style>body{color:#111;background:white}button,input,summary{min-width:96px;min-height:48px}
    :focus-visible{outline:3px solid navy}[role=dialog]{position:fixed;inset:80px;background:white}</style>
    <main>${templates[value.preset](variant === "faulty")}</main></html>`;
}
