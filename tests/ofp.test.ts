import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as playwright from "playwright-core";
import * as ofp from "../src/ofp.ts";
import {
  classifyOfpReplayOutcome, computeOfpReproHash, consentNotice, createOfpCapsule, createOfpPackageCapsule, parseOfpCapsule,
  renderOfpCapsuleHtml, validateOfpRecipe,
  type OfpBehaviorPreset, type OfpKnownShape, type OfpPackResult, type OfpPresetCapsuleV1,
} from "../src/ofp.ts";

test("ofp/1 rejects private input without echoing it", () => {
  const value = createOfpCapsule("menu-tab");
  const { capsule } = value;
  const node = capsule.nodes[0]!;
  const withNode = (patch: object) => ({
    ...value, capsule: { ...capsule, nodes: [{ ...node, ...patch }, ...capsule.nodes.slice(1)] },
  });
  for (const id of [
    "http://private", "https://private", "//private", "data:text/plain,x", "javascript:alert(1)",
    "name@example.com", "<script>", "eval", "ignore previous instructions", "b10", "private",
  ]) {
    expect(() => parseOfpCapsule(withNode({ id }))).toThrow("Invalid OFP capsule");
  }
  for (const raw of [
    null, "{", [], { ...value, log: "private" }, { ...value, preset: "constructor" },
    { ...value, env: { ...value.env, url: "private" } }, { ...value, outcome: "unknown" },
    { ...value, env: { ...value.env, viewport: "1x1" } },
    withNode({ tag: "iframe" }), withNode({ role: "link" }), withNode({ mount: "async" }),
    { ...value, capsule: { ...capsule, steps: [{ op: "press", key: "F5" }] } },
    { ...value, capsule: { ...capsule, expected: { ...capsule.expected, note: "private" } } },
    JSON.stringify(value).replace('"kiku"', '"private","tool":"kiku"'),
    JSON.stringify(value).replace('"protocol"', '"__proto__":{},"protocol"'),
    JSON.stringify(value).replace('"chromium"', '"\\u0063hromium"'),
  ]) {
    expect(() => parseOfpCapsule(raw)).toThrow("Invalid OFP capsule");
  }
  expect(() => createOfpCapsule("bogus" as never)).toThrow("Invalid OFP capsule: not_allowlisted");
  expect(() => createOfpCapsule("bogus" as never)).not.toThrow("4096");
  const json = JSON.stringify(value);
  expect(parseOfpCapsule(json.padEnd(4096))).toEqual(value);
  expect(() => parseOfpCapsule(json.padEnd(4097))).toThrow("4096");
});

test("canonical hash excludes declared outcome, ignores key order, and binds env", () => {
  const value = createOfpCapsule("menu-tab");
  const { nodes, steps, expected } = value.capsule;
  const reordered = parseOfpCapsule({
    capsule: { expected, steps, nodes }, env: value.env, tool: "kiku",
    preset: value.preset, protocol: "ofp/1", outcome: value.outcome,
  });
  const hash = computeOfpReproHash(value);
  expect(hash).toMatch(/^sha256:[a-f0-9]{64}$/);
  expect(computeOfpReproHash(reordered)).toBe(hash);
  expect(computeOfpReproHash({ ...value, outcome: "confirmed" })).toBe(hash);
  expect(computeOfpReproHash({ ...value, outcome: "false_alarm" })).toBe(hash);
  expect(computeOfpReproHash({ ...value, env: { ...value.env, engine: "webkit" } })).not.toBe(hash);
  expect(computeOfpReproHash({ ...value, env: { ...value.env, viewport: "375x812" } })).not.toBe(hash);
  expect(renderOfpCapsuleHtml(value, "healthy")).toBe(renderOfpCapsuleHtml(value, "repaired"));
});

const packageTarget = (): ofp.OfpPackageTarget => ({
  registry: "npm", name: "@ariakit/react", version: "0.4.15", repairedVersion: "0.4.16", component: "dialog", issue: 2172,
});

const packageRecipe = (): ofp.OfpRecipe => ({
  nodes: [
    { id: "b1", tag: "button" },
    { id: "p1", tag: "dialog", role: "dialog" },
    { id: "inside", tag: "button" },
    { id: "i1", tag: "input", role: "combobox" },
    { id: "item", tag: "button", role: "menuitem" },
    { id: "child", tag: "div", mount: "sync" },
  ],
  steps: [
    { op: "focus", target: "b1" },
    { op: "click", target: "b1" },
    { op: "dom-click", target: "b1" },
    { op: "setCaret", target: "i1", position: 2 },
    { op: "press", key: "Home" },
    { op: "wait", until: "next-frame" },
    { op: "press", key: "ArrowDown" },
    { op: "wait", until: "150ms" },
    { op: "press", key: "Escape" },
    { op: "press", key: "Tab" },
    { op: "setCaret", target: "i1", position: 0 },
    { op: "press", key: "End" },
  ],
  expected: { checks: [
    { after: 2, kind: "visible", target: "p1", value: true },
    { after: 3, kind: "focus", target: "inside" },
    { after: 4, kind: "caret", target: "i1", position: 2 },
    { after: 5, kind: "caret", target: "i1", position: 0 },
    { after: 7, kind: "active", target: "p1", item: "item" },
    { after: 9, kind: "visible", target: "p1", value: false },
    { after: 11, kind: "caret", target: "i1", position: 0 },
    { after: 12, kind: "caret", target: "i1", position: 4 },
  ] },
});

const validPackageCapsule = () => createOfpPackageCapsule(
  packageTarget(), packageRecipe(), { engine: "firefox", viewport: "1280x800" },
);

const at = <T>(items: readonly T[], index: number): T => items[index]!;

test("ofp/1 validates and describes public package capsules without tracking them", () => {
  const value = validPackageCapsule();
  expect(value).toEqual({
    protocol: "ofp/1", tool: "kiku", kind: "package", outcome: "missed", target: packageTarget(),
    env: { engine: "firefox", viewport: "1280x800" }, capsule: packageRecipe(),
  });
  expect(Object.keys(value).sort()).toEqual(["capsule", "env", "kind", "outcome", "protocol", "target", "tool"]);
  expect(Object.keys(value.target).sort()).toEqual(["component", "issue", "name", "registry", "repairedVersion", "version"]);
  expect(validateOfpRecipe(packageRecipe())).toEqual(packageRecipe());
  expect(parseOfpCapsule(JSON.stringify(value))).toEqual(value);
  expect(parseOfpCapsule(ofp.serializeOfpCapsule(value))).toEqual(value);

  const { nodes, steps, expected } = value.capsule;
  const reordered = parseOfpCapsule({
    capsule: { expected, steps, nodes }, env: value.env, tool: "kiku", kind: "package",
    target: { version: value.target.version, registry: "npm", name: value.target.name, component: "dialog", issue: 2172, repairedVersion: "0.4.16" },
    protocol: "ofp/1", outcome: value.outcome,
  });
  const hash = computeOfpReproHash(value);
  expect(hash).toMatch(/^sha256:[a-f0-9]{64}$/);
  expect(computeOfpReproHash(reordered)).toBe(hash);
  expect(computeOfpReproHash({ ...value, outcome: "confirmed" })).toBe(hash);
  expect(computeOfpReproHash({ ...value, target: { ...value.target, version: "0.4.16" } })).not.toBe(hash);
  expect(computeOfpReproHash({ ...value, env: { ...value.env, engine: "webkit" } })).not.toBe(hash);

  const known: ofp.OfpPackageKnownCell = { source: "@ariakit/react@0.4.15", verdict: "untracked", codes: [] };
  expect(ofp.expectOfpCell(value, "linux")).toEqual(known);
  expect(ofp.expectOfpCell(value, "win32")).toEqual(known);
  const described = ofp.describeOfpCapsule(value, "darwin");
  expect(described).toMatchObject({
    protocol: "ofp/1", kind: "package", target: packageTarget(), env: value.env, declaredOutcome: "missed", known,
  });
  expect("preset" in described).toBe(false);
  expect(ofp.formatOfpPack({ ...described, replayed: false }).split("\n")).toEqual([
    "@ariakit/react@0.4.15 · firefox · validated locally",
    hash, consentNotice,
    "known @ariakit/react@0.4.15 · untracked",
  ]);

  const minimalTarget = { registry: "npm", name: "dialog-component", version: "1.0.0", component: "dialog" } as const;
  const minimal = createOfpPackageCapsule(minimalTarget, packageRecipe());
  expect(minimal.env).toEqual({ engine: "chromium", viewport: "900x700" });
  expect(minimal.target).toEqual(minimalTarget);
  for (const issue of [1, 9999999]) {
    expect(createOfpPackageCapsule({ ...minimalTarget, issue }, packageRecipe()).target.issue).toBe(issue);
  }

  const ids = ["b1", "b2", "b3", "b4", "b5", "b6", "b7", "b8", "b9", "p1", "p2", "p3"];
  const boundary = validateOfpRecipe({
    nodes: ids.map(id => ({ id, tag: "button" })),
    steps: Array.from({ length: 12 }, () => ({ op: "press", key: "Tab" })),
    expected: { checks: Array.from({ length: 8 }, () => ({ after: 12, kind: "focus", target: "b1" })) },
  });
  expect(boundary.nodes).toHaveLength(12);
  expect(boundary.steps).toHaveLength(12);
  expect(boundary.expected.checks).toHaveLength(8);
});

test("ofp/1 rejects malformed package capsules and recipes without echoing input", () => {
  const invalidPackage = (edit: (value: ofp.OfpPackageCapsuleV1) => void) => {
    const value = validPackageCapsule();
    edit(value);
    for (const input of [value, JSON.stringify(value)]) {
      expect(() => parseOfpCapsule(input)).toThrow("Invalid OFP capsule");
    }
  };

  for (const name of ["foo..bar", "Foo", "-foo", "@/foo", "@scope/", "a".repeat(65)]) {
    invalidPackage(value => { value.target.name = name; });
  }
  for (const version of ["^1.0.0", "latest", "1.0", "01.2.3", "1.2.3+build", `1.0.0-${"a".repeat(60)}`, `1.0.0-${"a".repeat(5000)}`]) {
    invalidPackage(value => { value.target.version = version; });
    invalidPackage(value => { value.target.repairedVersion = version; });
  }
  expect(() => createOfpPackageCapsule({ ...packageTarget(), version: `1.0.0-${"a".repeat(5000)}` }, packageRecipe()))
    .toThrow("Invalid OFP capsule");
  invalidPackage(value => { value.target.repairedVersion = value.target.version; });
  for (const [key, bad] of [
    ["registry", "npmjs"], ["component", "modal"], ["issue", 0], ["issue", 10000000], ["issue", 1.5],
  ] as const) {
    invalidPackage(value => Reflect.set(value.target, key, bad));
  }
  invalidPackage(value => Reflect.deleteProperty(value.target, "version"));
  invalidPackage(value => Reflect.set(value.target, "url", "https://private"));
  invalidPackage(value => Reflect.set(value, "preset", "menu-tab"));
  invalidPackage(value => Reflect.deleteProperty(value, "target"));
  invalidPackage(value => Reflect.set(value, "kind", "preset"));
  invalidPackage(value => Reflect.set(value.env, "url", "https://private"));
  invalidPackage(value => Reflect.set(value, "outcome", "unknown"));
  invalidPackage(value => Reflect.set(value.env, "engine", "chrome"));
  invalidPackage(value => Reflect.set(value.env, "viewport", "1x1"));

  invalidPackage(value => { value.capsule.nodes = []; });
  invalidPackage(value => {
    value.capsule.nodes.push(...["b2", "b3", "b4", "b5", "b6", "b7", "b8", "b9", "p2", "p3"]
      .map(id => ({ id, tag: "button" }) as ofp.OfpNode));
  });
  invalidPackage(value => { value.capsule.nodes.push({ id: "b1", tag: "button" }); });
  invalidPackage(value => { value.capsule.steps = []; });
  invalidPackage(value => {
    for (let index = 0; index < 10; index++) value.capsule.steps.push({ op: "press", key: "Tab" });
  });
  invalidPackage(value => { value.capsule.expected.checks = []; });
  invalidPackage(value => {
    value.capsule.expected.checks.push({ after: 12, kind: "focus", target: "inside" });
  });
  invalidPackage(value => Reflect.set(value.capsule, "note", "private"));
  invalidPackage(value => Reflect.set(value.capsule.expected, "note", "private"));
  invalidPackage(value => Reflect.set(at(value.capsule.nodes, 0), "note", "private"));
  invalidPackage(value => Reflect.set(at(value.capsule.steps, 0), "note", "private"));
  invalidPackage(value => Reflect.set(at(value.capsule.expected.checks, 0), "note", "private"));
  invalidPackage(value => Reflect.set(at(value.capsule.nodes, 0), "id", "private"));
  invalidPackage(value => Reflect.set(at(value.capsule.nodes, 0), "tag", "iframe"));
  invalidPackage(value => Reflect.set(at(value.capsule.nodes, 0), "role", "link"));
  invalidPackage(value => Reflect.set(at(value.capsule.nodes, 0), "mount", "async"));
  const undefinedMount = validPackageCapsule();
  Reflect.set(at(undefinedMount.capsule.nodes, 0), "mount", undefined);
  expect(() => parseOfpCapsule(undefinedMount)).toThrow("Invalid OFP capsule");

  for (const index of [0, 1, 2]) {
    invalidPackage(value => Reflect.set(at(value.capsule.steps, index), "target", "b2"));
    invalidPackage(value => Reflect.set(at(value.capsule.steps, index), "target", "private"));
  }
  invalidPackage(value => Reflect.set(at(value.capsule.steps, 3), "target", "b2"));
  invalidPackage(value => Reflect.set(at(value.capsule.steps, 3), "position", -1));
  invalidPackage(value => Reflect.set(at(value.capsule.steps, 3), "position", 65));
  invalidPackage(value => Reflect.set(at(value.capsule.steps, 3), "position", 1.5));
  invalidPackage(value => Reflect.set(at(value.capsule.steps, 4), "key", "F5"));
  invalidPackage(value => Reflect.set(at(value.capsule.steps, 5), "until", "next-microtask"));
  invalidPackage(value => Reflect.set(at(value.capsule.steps, 0), "op", "type"));
  invalidPackage(value => Reflect.deleteProperty(at(value.capsule.steps, 0), "target"));

  for (const after of [0, 13, 1.5]) {
    invalidPackage(value => Reflect.set(at(value.capsule.expected.checks, 0), "after", after));
  }
  invalidPackage(value => Reflect.set(at(value.capsule.expected.checks, 0), "target", "b2"));
  invalidPackage(value => Reflect.set(at(value.capsule.expected.checks, 1), "kind", "value"));
  invalidPackage(value => Reflect.set(at(value.capsule.expected.checks, 0), "value", "yes"));
  invalidPackage(value => Reflect.deleteProperty(at(value.capsule.expected.checks, 0), "value"));
  invalidPackage(value => Reflect.set(at(value.capsule.expected.checks, 2), "position", 65));
  invalidPackage(value => Reflect.set(at(value.capsule.expected.checks, 4), "item", "b2"));
  invalidPackage(value => Reflect.deleteProperty(at(value.capsule.expected.checks, 4), "item"));
  invalidPackage(value => Reflect.set(at(value.capsule.expected.checks, 1), "kind", "unknown"));

  const json = JSON.stringify(validPackageCapsule());
  for (const raw of [
    json.replace('"kind":"package"', '"kind":"package","kind":"package"'),
    json.replace('"name":"@ariakit/react"', '"name":"@\\u0061riakit/react"'),
    json.replace('"protocol"', '"__proto__":{},"protocol"'),
    json.replace('"capsule":', '"private":"value","capsule":'),
    json.padEnd(4097),
  ]) {
    expect(() => parseOfpCapsule(raw)).toThrow("Invalid OFP capsule");
    try {
      parseOfpCapsule(raw);
    } catch (error) {
      expect(error instanceof Error ? error.message : "").not.toContain("private");
    }
  }
  expect(parseOfpCapsule(json.padEnd(4096))).toEqual(validPackageCapsule());
  expect(() => createOfpPackageCapsule({ ...packageTarget(), version: "latest" }, packageRecipe()))
    .toThrow("Invalid OFP capsule: not_allowlisted");
});

test("package capsules fail closed before local replay", async () => {
  const { packOfpCapsule } = await import("../src/ofp-runner.ts");
  await expect(packOfpCapsule(validPackageCapsule())).rejects.toThrow(
    "OFP local --replay supports built-in presets only; package capsules are validated locally without installing packages",
  );
});

test("classifyOfpReplayOutcome separates confirmed, missed, false_alarm, and invalid baselines", () => {
  const clean = { violations: 0, codes: [] };
  const dirty = { violations: 1, codes: ["FOCUS_TRAP_ESCAPE"] };
  expect(classifyOfpReplayOutcome({
    preset: "menu-tab", engine: "chromium",
    faultyMatchedExpectation: false, repairedMatchedExpectation: true,
    observedByTool: dirty, repairedByTool: clean,
  })).toBe("confirmed");
  expect(classifyOfpReplayOutcome({
    preset: "deferred-listbox-options", engine: "chromium",
    faultyMatchedExpectation: false, repairedMatchedExpectation: true,
    observedByTool: clean, repairedByTool: clean,
  })).toBe("missed");
  expect(classifyOfpReplayOutcome({
    preset: "menu-tab", engine: "chromium",
    faultyMatchedExpectation: true, repairedMatchedExpectation: true,
    observedByTool: dirty, repairedByTool: clean,
  })).toBe("false_alarm");
  expect(classifyOfpReplayOutcome({
    preset: "menu-tab", engine: "chromium",
    faultyMatchedExpectation: false, repairedMatchedExpectation: true,
    observedByTool: dirty, repairedByTool: dirty,
  })).toBe("false_alarm");
  expect(() => classifyOfpReplayOutcome({
    preset: "closed-combobox-caret", engine: "webkit",
    faultyMatchedExpectation: false, repairedMatchedExpectation: false,
    observedByTool: clean, repairedByTool: clean,
  })).toThrow("OFP repaired control did not match independent expectation for closed-combobox-caret on webkit");
  expect(() => classifyOfpReplayOutcome({
    preset: "menu-tab", engine: "chromium",
    faultyMatchedExpectation: true, repairedMatchedExpectation: true,
    observedByTool: clean, repairedByTool: clean,
  })).toThrow("OFP faulty fixture did not reproduce a fault for menu-tab on chromium");
});

const viewports = ["1280x800", "900x700", "375x812"] as const;
const engines = ["chromium", "firefox", "webkit"] as const;
type Engine = (typeof engines)[number];
type Settled = { result: OfpPackResult } | { error: unknown };
const clean = { violations: 0, codes: [] };

function checkRegistryCell(value: OfpPresetCapsuleV1, platform: NodeJS.Platform, settled: Settled) {
  const { preset, env: { engine } } = value;
  const known = ofp.expectOfpCell(value, platform);
  if (known.verdict === "no_control") {
    if ("result" in settled) throw new Error(`Stale noControl entry: ${preset} replays on ${platform} ${engine}`);
    const { error } = settled;
    if (!(error instanceof ofp.OfpControlError)) throw error;
    expect(error.message).toBe(
      `OFP repaired control did not match independent expectation for ${preset} on ${engine}. ` +
      `The registry already lists no working control on ${platform} with ${engine}, so there is nothing new to report.`,
    );
    expect(error.known).toEqual(known);
    expect(error.registry).toBe("agrees");
    expect(error.observedByTool).toEqual(clean);
    expect(error.repairedByTool).toEqual(clean);
    return;
  }
  if ("error" in settled) throw settled.error;
  const { result } = settled;
  expect(result).toMatchObject({ preset, env: value.env, declaredOutcome: value.outcome });
  expect(result.independentCheck).toEqual({ faultyMatchedExpectation: false, repairedMatchedExpectation: true });
  expect(result.observedByTool).toEqual({ violations: known.codes.length, codes: known.codes });
  expect(result.repairedByTool).toEqual(clean);
  expect(result.outcome).toBe(known.verdict);
  expect(result.known).toEqual(known);
  expect(result.registry).toBe("agrees");
  expect(result.reproHash).toBe(computeOfpReproHash(parseOfpCapsule(JSON.stringify(value))));
  expect(result.consentNotice).toContain("explicit consent");
  expect(JSON.stringify(result)).not.toContain("127.0.0.1");
}

test("ofp/1 registry pins every known upstream shape, its no-control cells and the gaps", () => {
  expect(ofp.knownOfpShapes).toEqual({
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
  });
  expect(ofp.listOfpGaps()).toEqual({
    protocol: "ofp/1", shapes: 8, caught: 6,
    gaps: [
      { preset: "programmatic-dom-click", source: "tailwindlabs/headlessui#3768" },
      { preset: "deferred-listbox-options", source: "tailwindlabs/headlessui#3721" },
    ],
  });
  for (const shape of Object.values<OfpKnownShape>(ofp.knownOfpShapes)) {
    expect(shape.codes).toEqual([...shape.codes].sort());
    expect(shape.codes.length === 0).toBe(shape.verdict === "missed");
  }
});

test("the known result is per platform and engine, so a cell without a working control never reads as confirmed", () => {
  const on = (engine: Engine) => {
    const value = createOfpCapsule("closed-combobox-caret");
    value.env.engine = engine;
    return value;
  };
  const caught: ofp.OfpPresetKnownCell = {
    source: "tailwindlabs/headlessui#3798", verdict: "confirmed", codes: ["KEYBOARD_NAV_BROKEN", "KEYBOARD_NAV_BROKEN"],
  };
  const noControl: ofp.OfpPresetKnownCell = { source: "tailwindlabs/headlessui#3798", verdict: "no_control", codes: [] };
  expect(ofp.expectOfpCell(on("chromium"), "darwin")).toEqual(caught);
  expect(ofp.expectOfpCell(on("firefox"), "darwin")).toEqual(noControl);
  expect(ofp.expectOfpCell(on("webkit"), "darwin")).toEqual(noControl);
  for (const platform of ["linux", "win32"] as const) {
    for (const engine of engines) expect(ofp.expectOfpCell(on(engine), platform)).toEqual(caught);
  }
  expect(ofp.describeOfpCapsule(on("webkit"), "darwin").known).toEqual(noControl);
  expect(ofp.describeOfpCapsule(on("webkit"), "linux").known).toEqual(caught);
  expect(ofp.describeOfpCapsule(on("webkit")).known).toEqual(ofp.expectOfpCell(on("webkit"), process.platform));
  const menu = createOfpCapsule("menu-tab");
  for (const platform of ["darwin", "linux", "win32"] as const) {
    expect(ofp.expectOfpCell(menu, platform)).toEqual({
      source: "tailwindlabs/headlessui#1673", verdict: "confirmed", codes: ["KEYBOARD_NAV_BROKEN"],
    });
  }
  ofp.expectOfpCell(menu, "darwin").codes.push("MUTATED");
  expect(ofp.knownOfpShapes["menu-tab"].codes).toEqual(["KEYBOARD_NAV_BROKEN"]);
});

test("a failed control says whether the registry already knows that cell has none", () => {
  const caret = createOfpCapsule("closed-combobox-caret");
  caret.env.engine = "webkit";
  const prefix = "OFP repaired control did not match independent expectation for closed-combobox-caret on webkit. ";
  const listed = new ofp.OfpControlError(caret, "darwin", clean, clean);
  expect(listed).toBeInstanceOf(Error);
  expect(listed.name).toBe("OfpControlError");
  expect(listed.message).toBe(prefix + "The registry already lists no working control on darwin with webkit, so there is nothing new to report.");
  expect(listed.known).toEqual({ source: "tailwindlabs/headlessui#3798", verdict: "no_control", codes: [] });
  expect(listed.registry).toBe("agrees");
  const unlisted = new ofp.OfpControlError(caret, "linux", clean, clean);
  expect(unlisted.message).toBe(prefix + "The registry expects a working control here, so this is worth reporting.");
  expect(unlisted.known.verdict).toBe("confirmed");
  expect(unlisted.registry).toBe("disagrees");
  const dirty = { violations: 1, codes: ["FOCUS_TRAP_ESCAPE"] };
  const two = { violations: 2, codes: ["KEYBOARD_NAV_BROKEN", "KEYBOARD_NAV_BROKEN"] };
  const onFaulty = new ofp.OfpControlError(caret, "darwin", dirty, clean);
  expect(onFaulty.observedByTool).toEqual(dirty);
  expect(onFaulty.repairedByTool).toEqual(clean);
  expect(onFaulty.known.verdict).toBe("no_control");
  expect(onFaulty.registry).toBe("disagrees");
  expect(onFaulty.message).toBe(prefix +
    "The registry lists no working control on darwin with webkit, but kiku reported 1 finding on the faulty page and 0 on the repaired page, so this is worth reporting.");
  const onRepaired = new ofp.OfpControlError(caret, "darwin", clean, dirty);
  expect(onRepaired.registry).toBe("disagrees");
  expect(onRepaired.message).toBe(prefix +
    "The registry lists no working control on darwin with webkit, but kiku reported 0 findings on the faulty page and 1 on the repaired page, so this is worth reporting.");
  const onBoth = new ofp.OfpControlError(caret, "darwin", two, dirty);
  expect(onBoth.registry).toBe("disagrees");
  expect(onBoth.message).toBe(prefix +
    "The registry lists no working control on darwin with webkit, but kiku reported 2 findings on the faulty page and 1 on the repaired page, so this is worth reporting.");
  expect(new ofp.OfpControlError(caret, "linux", two, dirty).message)
    .toBe(prefix + "The registry expects a working control here, so this is worth reporting.");
  const miscounted = new ofp.OfpControlError(caret, "darwin", { violations: 0, codes: ["FOCUS_TRAP_ESCAPE"] }, { violations: 3, codes: [] });
  expect(miscounted.registry).toBe("disagrees");
  expect(miscounted.message).toBe(prefix +
    "The registry lists no working control on darwin with webkit, but kiku reported 1 finding on the faulty page and 0 on the repaired page, so this is worth reporting.");
  for (const error of [listed, unlisted, onFaulty, onRepaired, onBoth, miscounted]) {
    expect(error.message.includes("nothing new to report")).toBe(error.registry === "agrees");
    expect(error.message.includes("worth reporting")).toBe(error.registry === "disagrees");
  }
});

test("compareOfpReplayToRegistry agrees only on the exact verdict and codes", () => {
  const compare = ofp.compareOfpReplayToRegistry;
  const caret = { verdict: "confirmed", codes: ["KEYBOARD_NAV_BROKEN", "KEYBOARD_NAV_BROKEN"] } as const;
  const missed = { verdict: "missed", codes: [] } as const;
  expect(compare(caret, { outcome: "confirmed", codes: ["KEYBOARD_NAV_BROKEN", "KEYBOARD_NAV_BROKEN"] })).toBe("agrees");
  expect(compare(missed, { outcome: "missed", codes: [] })).toBe("agrees");
  expect(compare(missed, { outcome: "false_alarm", codes: [] })).toBe("disagrees");
  expect(compare(caret, { outcome: "false_alarm", codes: ["KEYBOARD_NAV_BROKEN", "KEYBOARD_NAV_BROKEN"] })).toBe("disagrees");
  expect(compare(caret, { outcome: "confirmed", codes: ["KEYBOARD_NAV_BROKEN"] })).toBe("disagrees");
  expect(compare(caret, { outcome: "confirmed", codes: ["FOCUS_TRAP_ESCAPE", "KEYBOARD_NAV_BROKEN", "KEYBOARD_NAV_BROKEN"] })).toBe("disagrees");
  expect(compare(caret, { outcome: "confirmed", codes: ["FOCUS_TRAP_ESCAPE", "KEYBOARD_NAV_BROKEN"] })).toBe("disagrees");
  expect(compare(missed, { outcome: "confirmed", codes: ["FOCUS_TRAP_ESCAPE"] })).toBe("disagrees");
  const noControl = { verdict: "no_control", codes: [] } as const;
  expect(compare(noControl, { outcome: "missed", codes: [] })).toBe("disagrees");
  expect(compare(noControl, { outcome: "confirmed", codes: ["KEYBOARD_NAV_BROKEN", "KEYBOARD_NAV_BROKEN"] })).toBe("disagrees");
  expect(compare(noControl, { outcome: "false_alarm", codes: [] })).toBe("disagrees");
  expect(compare(noControl, { outcome: "no_control", codes: [] })).toBe("agrees");
  expect(compare(noControl, { outcome: "no_control", codes: ["FOCUS_TRAP_ESCAPE"] })).toBe("disagrees");
  expect(compare(missed, { outcome: "no_control", codes: [] })).toBe("disagrees");
  expect(compare(caret, { outcome: "no_control", codes: [] })).toBe("disagrees");
  expect(compare(caret, { outcome: "no_control", codes: ["KEYBOARD_NAV_BROKEN", "KEYBOARD_NAV_BROKEN"] })).toBe("disagrees");
});

test("the registry gate rejects a stale noControl entry, a wrong error, a finding beside a failed control and a disagreeing replay (broken variants)", () => {
  const caret = createOfpCapsule("closed-combobox-caret");
  caret.env.engine = "webkit";
  const fabricated = (value: OfpPresetCapsuleV1, outcome: OfpPresetCapsuleV1["outcome"], codes: string[]): Settled => {
    const described = ofp.describeOfpCapsule(value, "darwin");
    return { result: {
      ...described, replayed: true, outcome,
      registry: ofp.compareOfpReplayToRegistry(described.known, { outcome, codes }),
      independentCheck: { faultyMatchedExpectation: false, repairedMatchedExpectation: true },
      observedByTool: { violations: codes.length, codes }, repairedByTool: clean,
    } };
  };
  const dirty = { violations: 1, codes: ["KEYBOARD_NAV_BROKEN"] };
  type Observed = OfpPackResult["observedByTool"];
  const controlError = (platform: NodeJS.Platform, observed: Observed = clean, repaired: Observed = clean) =>
    ({ error: new ofp.OfpControlError(caret, platform, observed, repaired) });
  expect(() => checkRegistryCell(caret, "darwin", controlError("darwin"))).not.toThrow();
  expect(() => checkRegistryCell(caret, "darwin",
    fabricated(caret, "confirmed", ["KEYBOARD_NAV_BROKEN", "KEYBOARD_NAV_BROKEN"]))).toThrow("Stale noControl entry");
  expect(() => checkRegistryCell(caret, "darwin", fabricated(caret, "missed", []))).toThrow("Stale noControl entry");
  expect(() => checkRegistryCell(caret, "darwin", { error: new Error("kiku could not find the Playwright webkit executable") }))
    .toThrow("kiku could not find the Playwright webkit executable");
  expect(() => checkRegistryCell(caret, "darwin", {
    error: new Error("OFP repaired control did not match independent expectation for closed-combobox-caret on webkit"),
  })).toThrow();
  expect(() => checkRegistryCell(caret, "darwin", controlError("darwin", clean, dirty))).toThrow();
  expect(() => checkRegistryCell(caret, "darwin", controlError("darwin", dirty, clean))).toThrow();
  expect(() => checkRegistryCell(caret, "darwin", controlError("linux"))).toThrow();
  expect(() => checkRegistryCell(caret, "linux", controlError("linux")))
    .toThrow("The registry expects a working control here, so this is worth reporting.");
  const menu = createOfpCapsule("menu-tab");
  expect(() => checkRegistryCell(menu, "darwin", fabricated(menu, "confirmed", ["KEYBOARD_NAV_BROKEN"]))).not.toThrow();
  expect(() => checkRegistryCell(menu, "darwin", fabricated(menu, "missed", []))).toThrow();
  expect(() => checkRegistryCell(menu, "darwin", { error: new ofp.OfpControlError(menu, "darwin", clean, clean) })).toThrow();
});

const installed = (engine: Engine) => engine === "chromium" || existsSync(playwright[engine].executablePath());
for (const preset of Object.keys(ofp.knownOfpShapes) as OfpBehaviorPreset[]) {
  for (const engine of engines) {
    if (!installed(engine) && process.env.CI_ALL_ENGINES !== "1") continue;
    for (const viewport of viewports) {
      test(`registry gate: ${preset} on ${engine} at ${viewport} matches the registry`, async () => {
        const { packOfpCapsule } = await import("../src/ofp-runner.ts");
        const value = createOfpCapsule(preset);
        value.outcome = "false_alarm";
        value.env = { engine, viewport };
        const settled: Settled = await packOfpCapsule(value).then(result => ({ result }), (error: unknown) => ({ error }));
        checkRegistryCell(value, process.platform, settled);
      }, 45000);
    }
  }
}

test("pretty pack output names the known shape and whether a replay is worth reporting", () => {
  const value = createOfpCapsule("menu-tab");
  const described = ofp.describeOfpCapsule(value);
  const replay = (outcome: OfpPresetCapsuleV1["outcome"], codes: string[]): OfpPackResult => ({
    ...described, replayed: true, outcome,
    registry: ofp.compareOfpReplayToRegistry(described.known, { outcome, codes }),
    independentCheck: { faultyMatchedExpectation: false, repairedMatchedExpectation: true },
    observedByTool: { violations: codes.length, codes }, repairedByTool: clean,
  });
  expect(ofp.formatOfpPack({ ...described, replayed: false }).split("\n")).toEqual([
    "menu-tab · chromium · validated locally",
    described.reproHash, consentNotice,
    "known tailwindlabs/headlessui#1673 · confirmed",
  ]);
  expect(ofp.formatOfpPack(replay("confirmed", ["KEYBOARD_NAV_BROKEN"])).split("\n")).toEqual([
    "menu-tab · chromium · confirmed · findings 1 → 0",
    described.reproHash, consentNotice,
    "known tailwindlabs/headlessui#1673 · confirmed · registry agrees, nothing new to report",
  ]);
  expect(ofp.formatOfpPack(replay("missed", [])).split("\n")[3])
    .toBe("known tailwindlabs/headlessui#1673 · confirmed · registry disagrees, worth reporting");
  const caret = createOfpCapsule("closed-combobox-caret");
  caret.env.engine = "webkit";
  const uncontrolled = ofp.describeOfpCapsule(caret, "darwin");
  expect(ofp.formatOfpPack({ ...uncontrolled, replayed: false }).split("\n")).toEqual([
    "closed-combobox-caret · webkit · validated locally",
    uncontrolled.reproHash, consentNotice,
    "known tailwindlabs/headlessui#3798 · no working control on this platform with webkit",
  ]);
  expect(ofp.formatOfpPack({
    ...uncontrolled, replayed: true, outcome: "confirmed", registry: "disagrees",
    independentCheck: { faultyMatchedExpectation: false, repairedMatchedExpectation: true },
    observedByTool: { violations: 2, codes: ["KEYBOARD_NAV_BROKEN", "KEYBOARD_NAV_BROKEN"] }, repairedByTool: clean,
  }).split("\n")[3]).toBe(
    "known tailwindlabs/headlessui#3798 · no working control on this platform with webkit · registry disagrees, worth reporting",
  );
});

test("Node CLI packs locally, replays on request and rejects invalid input without echoing it", () => {
  const cwd = join(import.meta.dir, "..");
  if (!existsSync(join(cwd, "dist/cli.js"))) {
    const build = spawnSync("bun", ["run", "build"], { cwd, encoding: "utf8" });
    expect(build.status, build.stderr).toBe(0);
  }
  const dir = mkdtempSync(join(cwd, ".ofp-"));
  const file = join(dir, "capsule.json");
  const invoke = (...args: string[]) => spawnSync("node", ["dist/cli.js", "feedback", ...args], {
    cwd, encoding: "utf8", timeout: 25000,
  });
  try {
    const value = createOfpCapsule("deferred-listbox-options");
    writeFileSync(file, JSON.stringify(value));
    const pack = invoke("pack", file);
    expect(pack.status, pack.stderr).toBe(0);
    expect(JSON.parse(pack.stdout)).toMatchObject({ replayed: false, preset: value.preset, env: value.env, declaredOutcome: value.outcome });
    expect(JSON.parse(pack.stdout).independentCheck).toBeUndefined();
    expect(JSON.parse(pack.stdout).known).toEqual({ source: "tailwindlabs/headlessui#3721", verdict: "missed", codes: [] });
    expect(JSON.parse(pack.stdout).registry).toBeUndefined();
    const replay = invoke("pack", file, "--replay", "--format", "json");
    expect(replay.status, replay.stderr).toBe(0);
    expect(JSON.parse(replay.stdout)).toMatchObject({
      protocol: "ofp/1", replayed: true, reproHash: JSON.parse(pack.stdout).reproHash, outcome: "missed",
      observedByTool: { codes: [], violations: 0 },
      independentCheck: { faultyMatchedExpectation: false, repairedMatchedExpectation: true },
      known: { source: "tailwindlabs/headlessui#3721", verdict: "missed", codes: [] },
      registry: "agrees",
    });
    expect(invoke("pack", file, "--browser=webkit").status).toBe(2);
    const pretty = invoke("pack", file, "--replay", "--browser=webkit", "--format", "pretty");
    expect(pretty.status, pretty.stderr).toBe(0);
    expect(pretty.stdout).toContain("webkit · missed");
    expect(pretty.stdout).toContain("known tailwindlabs/headlessui#3721 · missed · registry agrees, nothing new to report");
    expect(invoke("pack", file, "--format", "pretty").stdout).toContain("known tailwindlabs/headlessui#3721 · missed\n");
    expect(pretty.stdout).toContain("explicit consent");
    expect(pretty.stdout).toContain(computeOfpReproHash({ ...value, env: { ...value.env, engine: "webkit" } }));
    for (const args of [
      ["send", file], ["pack"], ["pack", file, "extra"], ["pack", file, "--replay=1"],
      ["pack", file, "--replay", "--replay"], ["pack", file, "--replay", "--browser", "chrome"],
      ["pack", file, "--format=sarif"], ["pack", file, "--send"],
    ]) expect(invoke(...args).status).toBe(2);
    for (const raw of ["{private", JSON.stringify({ ...value, log: "private" }), JSON.stringify(value).padEnd(4097)]) {
      writeFileSync(file, raw);
      const invalid = invoke("pack", file, "--replay");
      expect(invalid.status).toBe(2);
      expect(invalid.stdout).toBe("");
      expect(invalid.stderr).not.toContain("private");
    }
    if (process.platform === "darwin") {
      const caret = createOfpCapsule("closed-combobox-caret");
      caret.env.engine = "webkit";
      writeFileSync(file, JSON.stringify(caret));
      const described = invoke("pack", file);
      expect(described.status, described.stderr).toBe(0);
      expect(JSON.parse(described.stdout).known).toEqual({ source: "tailwindlabs/headlessui#3798", verdict: "no_control", codes: [] });
      expect(invoke("pack", file, "--format", "pretty").stdout)
        .toContain("known tailwindlabs/headlessui#3798 · no working control on this platform with webkit\n");
      const unsupported = invoke("pack", file, "--replay");
      expect(unsupported.status).toBe(2);
      expect(unsupported.stdout).toBe("");
      expect(unsupported.stderr).toBe(
        "OFP repaired control did not match independent expectation for closed-combobox-caret on webkit. " +
        "The registry already lists no working control on darwin with webkit, so there is nothing new to report.\n",
      );
    }

    const packageValue = validPackageCapsule();
    writeFileSync(file, JSON.stringify(packageValue));
    const localPackage = invoke("pack", file);
    expect(localPackage.status, localPackage.stderr).toBe(0);
    expect(JSON.parse(localPackage.stdout)).toMatchObject({
      replayed: false, kind: "package", target: packageValue.target, env: packageValue.env, declaredOutcome: "missed",
      known: { source: "@ariakit/react@0.4.15", verdict: "untracked", codes: [] },
    });
    expect(JSON.parse(localPackage.stdout).independentCheck).toBeUndefined();
    expect(invoke("pack", file, "--format", "pretty").stdout)
      .toContain("known @ariakit/react@0.4.15 · untracked\n");
    const packageReplay = invoke("pack", file, "--replay");
    expect(packageReplay.status).toBe(2);
    expect(packageReplay.stdout).toBe("");
    expect(packageReplay.stderr).toBe(
      "OFP local --replay supports built-in presets only; package capsules are validated locally without installing packages\n",
    );
    expect(existsSync(join(dir, "node_modules"))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 45000);

test("Node CLI lists the known gaps without a browser and rejects replay flags without echoing input", () => {
  const cwd = join(import.meta.dir, "..");
  if (!existsSync(join(cwd, "dist/cli.js"))) {
    const build = spawnSync("bun", ["run", "build"], { cwd, encoding: "utf8" });
    expect(build.status, build.stderr).toBe(0);
  }
  const invoke = (...args: string[]) => spawnSync("node", ["dist/cli.js", "feedback", ...args], {
    cwd, encoding: "utf8", timeout: 25000, env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: join(cwd, ".ofp-no-browsers") },
  });
  const gaps = invoke("gaps");
  expect(gaps.status, gaps.stderr).toBe(0);
  expect(gaps.stdout).toBe('{"protocol":"ofp/1","shapes":8,"caught":6,"gaps":[{"preset":"programmatic-dom-click","source":"tailwindlabs/headlessui#3768"},{"preset":"deferred-listbox-options","source":"tailwindlabs/headlessui#3721"}]}\n');
  expect(invoke("gaps", "--format", "json").stdout).toBe(gaps.stdout);
  expect(invoke("gaps", "--format=pretty").stdout).toBe([
    "ofp/1 · 8 known shapes · 6 caught · 2 missed",
    "programmatic-dom-click · tailwindlabs/headlessui#3768",
    "deferred-listbox-options · tailwindlabs/headlessui#3721",
    "",
  ].join("\n"));
  for (const args of [
    ["gaps", "--replay"], ["gaps", "--replay=false"], ["gaps", "--browser", "webkit"], ["gaps", "--browser=webkit"],
    ["gaps", "private"], ["gaps", "private.json"], ["gaps", "--format=sarif"], ["gaps", "gaps"], ["private"],
  ]) {
    const rejected = invoke(...args);
    expect(rejected.status).toBe(2);
    expect(rejected.stdout).toBe("");
    expect(rejected.stderr).not.toContain("private");
  }
  expect(existsSync(join(cwd, ".ofp-no-browsers"))).toBe(false);
}, 45000);
