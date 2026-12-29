// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { COMPLIANCE_CLAUSE_MAP } from "./compliance.ts";

type Id = `${"b" | "p" | "i"}${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}` | "before" | "after" | "inside" | "child" | "item";
type Key = "Tab" | "Shift+Tab" | "Escape" | "ArrowUp" | "ArrowDown" | "Home" | "End" | "Enter" | "Space";
type WaitUntil = "next-frame" | "150ms";
export interface OfpNode {
  id: Id;
  tag: "button" | "div" | "svg" | "input" | "details" | "summary" | "ul" | "li" | "dialog";
  role?: "dialog" | "menu" | "menuitem" | "combobox" | "listbox" | "option" | "tabs" | "tab" | "tabpanel";
  mount?: "sync" | "deferred-next-frame" | "delayed-150ms";
}
export type OfpStep =
  | { op: "focus" | "click" | "dom-click"; target: Id }
  | { op: "press"; key: Key }
  | { op: "setCaret"; target: Id; position: number }
  | { op: "wait"; until: WaitUntil };

export type OfpExpectation = {
  checks: Array<{ after: number; target: Id } & (
    | { kind: "focus" }
    | { kind: "visible"; value: boolean }
    | { kind: "caret"; position: number }
    | { kind: "active"; item: Id }
  )>;
};

export interface OfpRecipe {
  nodes: OfpNode[];
  steps: OfpStep[];
  expected: OfpExpectation;
}
export type OfpBehaviorPreset = keyof typeof presets;
export type OfpOutcome = "missed" | "false_alarm" | "confirmed";
export interface OfpEnvironment {
  engine: "chromium" | "firefox" | "webkit";
  viewport: "1280x800" | "900x700" | "375x812";
}
export interface OfpPresetCapsuleV1 {
  protocol: "ofp/1";
  tool: "kiku";
  outcome: OfpOutcome;
  preset: OfpBehaviorPreset;
  env: OfpEnvironment;
  capsule: OfpRecipe;
}
export interface OfpPackageTarget {
  registry: "npm";
  name: string;
  version: string;
  repairedVersion?: string;
  component: "dialog" | "menu" | "popover" | "combobox" | "listbox" | "tabs" | "tooltip" | "disclosure";
  issue?: number;
}
export interface OfpPackageCapsuleV1 {
  protocol: "ofp/1";
  tool: "kiku";
  kind: "package";
  outcome: OfpOutcome;
  target: OfpPackageTarget;
  env: OfpEnvironment;
  capsule: OfpRecipe;
}
export type OfpCapsuleV1 = OfpPresetCapsuleV1 | OfpPackageCapsuleV1;

export type OfpValidationIssue = "too_large" | "invalid_json" | "not_allowlisted";

export const consentNotice = "Local only. No free text, URLs, logs, or credentials. Sharing requires explicit consent for the exact public post and regression test reuse. GitHub makes your username public.";

const betaFields = {
  outcome: {
    heading: "What happened? / 判定",
    options: {
      missed: "Missed issue / 見逃し",
      "false-alarm": "False alarm / 誤検出",
      "false-fixed": "Marked fixed while still broken / 未修正なのに解消と判定",
      incomplete: "Incomplete check / 検査未完了",
      confirmed: "Confirmed repair / 修正を正しく確認",
    },
  },
  widget: {
    heading: "Control / 部品",
    options: {
      modal: "Modal or drawer / モーダル・ドロワー",
      menu: "Menu / メニュー",
      combobox: "Combobox / 入力候補",
      tabs: "Tabs / タブ",
      listbox: "Listbox or select / リストボックス・選択欄",
      tooltip: "Tooltip or popover / ツールチップ・ポップオーバー",
      disclosure: "Disclosure or accordion / 開閉・アコーディオン",
      tree: "Tree / ツリー",
      field: "Form field / フォーム入力欄",
      switch: "Checkbox, radio or switch / チェックボックス・ラジオ・スイッチ",
      button: "Button or link / ボタン・リンク",
      table: "Table / テーブル",
      other: "Other or unknown / その他・不明",
    },
  },
  action: {
    heading: "Interaction / 操作",
    options: {
      click: "Open or click / 開く・クリック",
      tab: "Tab",
      "shift-tab": "Shift+Tab",
      escape: "Escape",
      arrows: "Arrow keys / 矢印キー",
      home: "Home",
      end: "End",
      enter: "Enter",
      space: "Space",
      type: "Type or edit / 文字入力・編集",
      hover: "Hover / ホバー",
      scroll: "Scroll / スクロール",
      other: "Other or unknown / その他・不明",
    },
  },
  timing: {
    heading: "When did the panel appear? / 表示のタイミング",
    options: {
      initial: "Already present / 最初から存在",
      activation: "On activation / 操作と同時",
      delayed: "After a delay / 操作から少し後",
      unknown: "Unknown or not applicable / 不明・該当なし",
    },
  },
} as const;

const betaConsent = {
  heading: "Before posting / 公開前の確認",
  labels: [
    "I agree to publish these choices and my GitHub username. Maintainers may use the scenario in regression tests. / 投稿者名と選択内容の公開、検査改善のための事例利用に同意します。",
    "I included no identifying details, URLs, source, logs, images or secrets. / 個人や案件を特定できる情報、URL、コード、ログ、画像、秘密情報を含めていません。",
  ],
} as const;

type BetaField = keyof typeof betaFields;
type BetaChoice<K extends BetaField> = keyof (typeof betaFields)[K]["options"];
type BetaCode = keyof typeof COMPLIANCE_CLAUSE_MAP;
type BetaDefaults = readonly [BetaChoice<"widget">, BetaChoice<"action">, BetaChoice<"timing">];
const betaDefaults: Partial<Record<BetaCode, BetaDefaults>> = {
  FOCUS_TRAP_ESCAPE: ["modal", "tab", "activation"],
  MODAL_SCROLL_BLOCKED: ["modal", "scroll", "activation"],
  FOCUS_NOT_MOVED_IN: ["modal", "click", "activation"],
  ESCAPE_NOT_CLOSED: ["modal", "escape", "activation"],
  NESTED_ESCAPE_CLOSED_PARENT: ["modal", "escape", "activation"],
  FOCUS_NOT_RESTORED: ["modal", "escape", "activation"],
  KEYBOARD_NAV_BROKEN: ["menu", "arrows", "activation"],
  ANCESTOR_CLIPPING: ["menu", "click", "activation"],
  VIEWPORT_CLIPPING: ["menu", "click", "activation"],
  OVERLAY_OCCLUDED: ["modal", "click", "activation"],
  FOCUS_OBSCURED: ["button", "tab", "initial"],
  FOCUS_RING_INVISIBLE: ["button", "tab", "initial"],
};

function isBetaCode(code: string): code is BetaCode {
  return Object.hasOwn(COMPLIANCE_CLAUSE_MAP, code);
}

const betaKeys = Object.keys(betaFields) as BetaField[];
const betaFlag = (key: BetaField) => key === "widget" ? "--control" : `--${key}`;
export const betaDraftHelp = betaKeys.map(key =>
  `      ${betaFlag(key)} ${Object.keys(betaFields[key].options).join("|")}`);

function selectBetaChoice(key: BetaField, id: string | undefined) {
  const options: Readonly<Record<string, string>> = betaFields[key].options;
  if (id === undefined) throw new Error(`kiku feedback draft requires ${betaFlag(key)}`);
  if (!Object.hasOwn(options, id)) throw new Error(`Invalid ${betaFlag(key)}. Expected ${Object.keys(options).join(", ")}`);
  return { id, label: options[id]! };
}

export function createBetaDraft(input: {
  outcome?: string; code?: string; control?: string; action?: string; timing?: string; confirmConsent?: boolean;
}) {
  const { code } = input;
  if (code !== undefined && !isBetaCode(code)) throw new Error("Invalid --code. Expected a known kiku violation code");
  const [control, action, timing] = code ? betaDefaults[code] ?? ["other", "other", "unknown"] : [];
  const selections = {
    outcome: selectBetaChoice("outcome", input.outcome),
    widget: selectBetaChoice("widget", input.control ?? control),
    action: selectBetaChoice("action", input.action ?? action),
    timing: selectBetaChoice("timing", input.timing ?? timing),
  };
  const consented = Boolean(input.confirmConsent);
  const boxes = betaConsent.labels.map(label => `- [${consented ? "X" : " "}] ${label}`);
  return {
    protocol: "ofp/1", kind: "beta-draft", title: "[beta] UI interaction",
    formUrl: "https://github.com/sakimyto/kiku/issues/new?template=beta.yml",
    ...(code ? { code } : {}),
    selections,
    consented,
    markdownBody: [
      ...betaKeys.map(key => `### ${betaFields[key].heading}\n\n${selections[key].label}`),
      `### ${betaConsent.heading}\n\n${boxes.join("\n")}`,
    ].join("\n\n"),
    consentNotice: `Nothing was sent. ${consentNotice}`,
  } as const;
}

export function formatBetaDraft(draft: ReturnType<typeof createBetaDraft>): string {
  return [
    draft.title,
    ...betaKeys.map(key => `${betaFields[key].heading}: ${draft.selections[key].label}`),
    draft.formUrl, draft.consentNotice,
  ].join("\n");
}

interface Observation {
  violations: number;
  codes: string[];
}
interface OfpCapsuleDescriptionBase {
  protocol: "ofp/1";
  env: OfpEnvironment;
  declaredOutcome: OfpOutcome;
  reproHash: string;
  known: OfpKnownCell;
  consentNotice: typeof consentNotice;
}
export interface OfpPresetDescription extends OfpCapsuleDescriptionBase {
  preset: OfpBehaviorPreset;
  known: OfpPresetKnownCell;
}
export interface OfpPackageDescription extends OfpCapsuleDescriptionBase {
  kind: "package";
  target: OfpPackageTarget;
  known: OfpPackageKnownCell;
}
export type OfpCapsuleDescription = OfpPresetDescription | OfpPackageDescription;
export interface OfpPackResult extends OfpPresetDescription {
  replayed: true;
  outcome: OfpOutcome;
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
} satisfies Record<string, OfpRecipe>;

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
  "deferred-listbox-options": { source: "tailwindlabs/headlessui#3721", verdict: "confirmed", codes: ["KEYBOARD_NAV_BROKEN"] },
} satisfies Record<OfpBehaviorPreset, OfpKnownShape>;

export function createOfpCapsule(preset: OfpBehaviorPreset): OfpPresetCapsuleV1 {
  if (typeof preset !== "string" || !Object.hasOwn(presets, preset)) invalid("not_allowlisted");
  return {
    protocol: "ofp/1", tool: "kiku", outcome: "missed", preset,
    env: { engine: "chromium", viewport: "900x700" },
    capsule: structuredClone(presets[preset]),
  };
}

export function createOfpPackageCapsule(
  target: OfpPackageTarget,
  capsule: OfpRecipe,
  env: OfpEnvironment = { engine: "chromium", viewport: "900x700" },
): OfpPackageCapsuleV1 {
  const parsed = parseOfpCapsule({
    protocol: "ofp/1", tool: "kiku", kind: "package", outcome: "missed", target, env, capsule,
  });
  if (!("kind" in parsed)) invalid("not_allowlisted");
  return parsed;
}

function invalid(issue: OfpValidationIssue): never {
  throw new Error(
    issue === "too_large"
      ? "Invalid OFP capsule: too_large (4096 bytes maximum)"
      : "Invalid OFP capsule: " + issue,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isJsonArray(value: unknown): value is unknown[] {
  if (!Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length === value.length && keys.every((key, index) => key === String(index));
}

function keysAre(value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean {
  const keys = Object.keys(value);
  return required.every(key => keys.includes(key)) &&
    keys.every(key => required.includes(key) || optional.includes(key));
}

function boundedInteger(value: unknown, minimum: number, maximum: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < minimum || value > maximum) invalid("not_allowlisted");
  return value;
}

const nodeIds = new Set<string>(["before", "after", "inside", "child", "item"]);
for (const prefix of ["b", "p", "i"]) {
  for (let index = 1; index <= 9; index++) nodeIds.add(`${prefix}${index}`);
}
const nodeTags = new Set<OfpNode["tag"]>(["button", "div", "svg", "input", "details", "summary", "ul", "li", "dialog"]);
const nodeRoles = new Set<NonNullable<OfpNode["role"]>>([
  "dialog", "menu", "menuitem", "combobox", "listbox", "option", "tabs", "tab", "tabpanel",
]);
const nodeMounts = new Set<NonNullable<OfpNode["mount"]>>(["sync", "deferred-next-frame", "delayed-150ms"]);
const pressKeys = new Set<Key>(["Tab", "Shift+Tab", "Escape", "ArrowUp", "ArrowDown", "Home", "End", "Enter", "Space"]);
const waitUntilValues = new Set<WaitUntil>(["next-frame", "150ms"]);

function parseNodeId(value: unknown): Id {
  if (typeof value !== "string" || !nodeIds.has(value)) invalid("not_allowlisted");
  return value as Id;
}

export function validateOfpRecipe(value: unknown): OfpRecipe {
  if (!isRecord(value) || !keysAre(value, ["nodes", "steps", "expected"])) invalid("not_allowlisted");
  if (!isJsonArray(value.nodes) || value.nodes.length < 1 || value.nodes.length > 12) invalid("not_allowlisted");
  const ids = new Set<Id>();
  const nodes = value.nodes.map(entry => {
    if (!isRecord(entry) || !keysAre(entry, ["id", "tag"], ["role", "mount"])) invalid("not_allowlisted");
    const id = parseNodeId(entry.id);
    if (ids.has(id)) invalid("not_allowlisted");
    ids.add(id);
    if (typeof entry.tag !== "string" || !nodeTags.has(entry.tag as OfpNode["tag"])) invalid("not_allowlisted");
    const node: OfpNode = { id, tag: entry.tag as OfpNode["tag"] };
    if ("role" in entry) {
      if (typeof entry.role !== "string" || !nodeRoles.has(entry.role as NonNullable<OfpNode["role"]>)) invalid("not_allowlisted");
      node.role = entry.role as NonNullable<OfpNode["role"]>;
    }
    if ("mount" in entry) {
      if (typeof entry.mount !== "string" || !nodeMounts.has(entry.mount as NonNullable<OfpNode["mount"]>)) invalid("not_allowlisted");
      node.mount = entry.mount as NonNullable<OfpNode["mount"]>;
    }
    return node;
  });

  if (!isJsonArray(value.steps) || value.steps.length < 1 || value.steps.length > 12) invalid("not_allowlisted");
  const existingNode = (target: unknown) => {
    const id = parseNodeId(target);
    if (!ids.has(id)) invalid("not_allowlisted");
    return id;
  };
  const steps = value.steps.map((entry): OfpStep => {
    if (!isRecord(entry) || typeof entry.op !== "string") invalid("not_allowlisted");
    switch (entry.op) {
      case "focus":
      case "click":
      case "dom-click":
        if (!keysAre(entry, ["op", "target"])) invalid("not_allowlisted");
        return { op: entry.op, target: existingNode(entry.target) };
      case "press":
        if (!keysAre(entry, ["op", "key"]) || typeof entry.key !== "string" || !pressKeys.has(entry.key as Key)) invalid("not_allowlisted");
        return { op: "press", key: entry.key as Key };
      case "setCaret":
        if (!keysAre(entry, ["op", "target", "position"])) invalid("not_allowlisted");
        return { op: "setCaret", target: existingNode(entry.target), position: boundedInteger(entry.position, 0, 64) };
      case "wait":
        if (!keysAre(entry, ["op", "until"]) || typeof entry.until !== "string" || !waitUntilValues.has(entry.until as WaitUntil)) invalid("not_allowlisted");
        return { op: "wait", until: entry.until as WaitUntil };
      default:
        invalid("not_allowlisted");
    }
  });

  if (!isRecord(value.expected) || !keysAre(value.expected, ["checks"])) invalid("not_allowlisted");
  const rawChecks = value.expected.checks;
  if (!isJsonArray(rawChecks) || rawChecks.length < 1 || rawChecks.length > 8) invalid("not_allowlisted");
  const checks = rawChecks.map((entry): OfpExpectation["checks"][number] => {
    if (!isRecord(entry) || typeof entry.kind !== "string") invalid("not_allowlisted");
    const shared = {
      after: boundedInteger(entry.after, 1, steps.length),
      target: existingNode(entry.target),
    };
    switch (entry.kind) {
      case "focus":
        if (!keysAre(entry, ["after", "target", "kind"])) invalid("not_allowlisted");
        return { ...shared, kind: "focus" };
      case "visible":
        if (!keysAre(entry, ["after", "target", "kind", "value"]) || typeof entry.value !== "boolean") invalid("not_allowlisted");
        return { ...shared, kind: "visible", value: entry.value };
      case "caret":
        if (!keysAre(entry, ["after", "target", "kind", "position"])) invalid("not_allowlisted");
        return { ...shared, kind: "caret", position: boundedInteger(entry.position, 0, 64) };
      case "active":
        if (!keysAre(entry, ["after", "target", "kind", "item"])) invalid("not_allowlisted");
        return { ...shared, kind: "active", item: existingNode(entry.item) };
      default:
        invalid("not_allowlisted");
    }
  });
  return { nodes, steps, expected: { checks } };
}

const npmNamePattern = /^(?:@[a-z0-9][a-z0-9._-]{0,63}\/)?[a-z0-9][a-z0-9._-]{0,63}$/;
const pinnedVersionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const packageComponents = new Set<OfpPackageTarget["component"]>([
  "dialog", "menu", "popover", "combobox", "listbox", "tabs", "tooltip", "disclosure",
]);

function validateOfpPackageTarget(value: unknown): OfpPackageTarget {
  if (!isRecord(value) || !keysAre(value, ["registry", "name", "version", "component"], ["repairedVersion", "issue"])) {
    invalid("not_allowlisted");
  }
  if (value.registry !== "npm" || typeof value.name !== "string" || !npmNamePattern.test(value.name) || value.name.includes("..") ||
      typeof value.version !== "string" || value.version.length > 64 || !pinnedVersionPattern.test(value.version) ||
      typeof value.component !== "string" || !packageComponents.has(value.component as OfpPackageTarget["component"])) {
    invalid("not_allowlisted");
  }
  const target: OfpPackageTarget = {
    registry: "npm", name: value.name, version: value.version, component: value.component as OfpPackageTarget["component"],
  };
  if ("repairedVersion" in value) {
    if (typeof value.repairedVersion !== "string" || value.repairedVersion.length > 64 ||
        !pinnedVersionPattern.test(value.repairedVersion) || value.repairedVersion === value.version) {
      invalid("not_allowlisted");
    }
    target.repairedVersion = value.repairedVersion;
  }
  if ("issue" in value) target.issue = boundedInteger(value.issue, 1, 9999999);
  return target;
}

function parseOfpOutcome(value: unknown): OfpOutcome {
  if (value === "missed" || value === "false_alarm" || value === "confirmed") return value;
  invalid("not_allowlisted");
}

function parseOfpEnvironment(value: unknown): OfpEnvironment {
  if (!isRecord(value) || !keysAre(value, ["engine", "viewport"])) invalid("not_allowlisted");
  const { engine, viewport } = value;
  if ((engine === "chromium" || engine === "firefox" || engine === "webkit") &&
      (viewport === "1280x800" || viewport === "900x700" || viewport === "375x812")) {
    return { engine, viewport };
  }
  invalid("not_allowlisted");
}

export function parseOfpCapsule(raw: unknown): OfpCapsuleV1 {
  let value: unknown = raw;
  if (typeof raw === "string") {
    if (Buffer.byteLength(raw) > 4096) invalid("too_large");
    try { value = JSON.parse(raw); } catch { invalid("invalid_json"); }
    // All allowed tokens are ASCII without spaces. Reject duplicate and escaped keys too.
    if (JSON.stringify(value) !== raw.replace(/\s/g, "")) invalid("invalid_json");
  }
  if (!isRecord(value) || value.protocol !== "ofp/1" || value.tool !== "kiku") invalid("not_allowlisted");
  const outcome = parseOfpOutcome(value.outcome);
  const env = parseOfpEnvironment(value.env);
  if (value.kind === "package") {
    if (!keysAre(value, ["protocol", "tool", "kind", "outcome", "target", "env", "capsule"])) invalid("not_allowlisted");
    const parsed: OfpPackageCapsuleV1 = {
      protocol: "ofp/1", tool: "kiku", kind: "package", outcome,
      target: validateOfpPackageTarget(value.target), env, capsule: validateOfpRecipe(value.capsule),
    };
    if (Buffer.byteLength(canonicalJson(parsed)) > 4096) invalid("too_large");
    return parsed;
  }
  const { preset } = value;
  if (typeof preset !== "string" || !Object.hasOwn(presets, preset)) invalid("not_allowlisted");
  // Match the entire recipe, including every key and every intermediate assertion.
  const parsed = createOfpCapsule(preset as OfpBehaviorPreset);
  parsed.outcome = outcome;
  parsed.env = env;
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

/** What the registry expects from one replay. A shape has no result where its own control does not work. Package capsules are untracked. */
export interface OfpKnownCell {
  source: string;
  verdict: OfpKnownShape["verdict"] | "no_control" | "untracked";
  codes: string[];
}
export interface OfpPresetKnownCell extends OfpKnownCell {
  verdict: OfpKnownShape["verdict"] | "no_control";
}
export interface OfpPackageKnownCell extends OfpKnownCell {
  verdict: "untracked";
}

type OfpCellInput =
  | Pick<OfpPresetCapsuleV1, "preset" | "env">
  | Pick<OfpPackageCapsuleV1, "kind" | "target" | "env">;

export function expectOfpCell(value: Pick<OfpPresetCapsuleV1, "preset" | "env">, platform?: NodeJS.Platform): OfpPresetKnownCell;
export function expectOfpCell(value: Pick<OfpPackageCapsuleV1, "kind" | "target" | "env">, platform?: NodeJS.Platform): OfpPackageKnownCell;
export function expectOfpCell(value: OfpCellInput, platform?: NodeJS.Platform): OfpKnownCell;
export function expectOfpCell(
  value: OfpCellInput, platform: NodeJS.Platform = process.platform,
): OfpKnownCell {
  if ("kind" in value) return { source: `${value.target.name}@${value.target.version}`, verdict: "untracked", codes: [] };
  const { source, verdict, codes, noControl }: OfpKnownShape = knownOfpShapes[value.preset];
  return noControl?.some(cell => cell.platform === platform && cell.engine === value.env.engine)
    ? { source, verdict: "no_control", codes: [] }
    : { source, verdict, codes: [...codes] };
}

export function describeOfpCapsule(value: OfpPresetCapsuleV1, platform?: NodeJS.Platform): OfpPresetDescription;
export function describeOfpCapsule(value: OfpPackageCapsuleV1, platform?: NodeJS.Platform): OfpPackageDescription;
export function describeOfpCapsule(value: OfpCapsuleV1, platform?: NodeJS.Platform): OfpCapsuleDescription;
export function describeOfpCapsule(value: OfpCapsuleV1, platform: NodeJS.Platform = process.platform): OfpCapsuleDescription {
  const reproHash = computeOfpReproHash(value);
  if ("kind" in value) {
    return {
      protocol: value.protocol, kind: "package", target: value.target, env: value.env, declaredOutcome: value.outcome,
      reproHash, known: expectOfpCell(value, platform), consentNotice,
    };
  }
  return {
    protocol: value.protocol, preset: value.preset, env: value.env, declaredOutcome: value.outcome,
    reproHash, known: expectOfpCell(value, platform), consentNotice,
  };
}

/** The repaired page failed the independent check, so the replay has no verdict. */
export class OfpControlError extends Error {
  readonly known: OfpKnownCell;
  readonly registry: OfpRegistryAgreement;
  readonly observedByTool: Observation;
  readonly repairedByTool: Observation;
  constructor(
    value: Pick<OfpPresetCapsuleV1, "preset" | "env">, platform: NodeJS.Platform,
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

export function formatOfpPack(result: OfpPackResult | (OfpCapsuleDescription & { replayed: false })): string {
  const summary = result.replayed
    ? `${result.outcome} · findings ${result.observedByTool.violations} → ${result.repairedByTool.violations}`
    : "validated locally";
  const known = result.known.verdict === "no_control"
    ? `no working control on this platform with ${result.env.engine}` : result.known.verdict;
  const registry = !result.replayed ? ""
    : result.registry === "agrees" ? " · registry agrees, nothing new to report" : " · registry disagrees, worth reporting";
  return [
    `${"preset" in result ? result.preset : `${result.target.name}@${result.target.version}`} · ${result.env.engine} · ${summary}`,
    result.reproHash, result.consentNotice,
    `known ${result.known.source} · ${known}${registry}`,
  ].join("\n");
}

export function computeOfpReproHash(value: OfpCapsuleV1): string {
  const { protocol, tool, env, capsule } = value;
  const repro = "kind" in value
    ? { protocol, tool, kind: value.kind, target: value.target, env, capsule }
    : { protocol, tool, preset: value.preset, env, capsule };
  return "sha256:" + createHash("sha256").update(canonicalJson(repro)).digest("hex");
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

export function renderOfpCapsuleHtml(value: OfpPresetCapsuleV1, variant: Variant): string {
  return `<!doctype html><html lang="en"><title>OFP</title>
    <style>body{color:#111;background:white}button,input,summary{min-width:96px;min-height:48px}
    :focus-visible{outline:3px solid navy}[role=dialog]{position:fixed;inset:80px;background:white}</style>
    <main>${templates[value.preset](variant === "faulty")}</main></html>`;
}
