import { expect, test } from "bun:test";
import {
  computeOfpReproHash, createOfpCapsule, parseOfpCapsule, renderOfpCapsuleHtml,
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
  ]) expect(() => parseOfpCapsule(raw)).toThrow("Invalid OFP capsule");
  const json = JSON.stringify(value);
  expect(parseOfpCapsule(json.padEnd(4096))).toEqual(value);
  expect(() => parseOfpCapsule(json.padEnd(4097))).toThrow("4096");
});

test("canonical hash ignores object key order and binds the replay environment", () => {
  const value = createOfpCapsule("menu-tab");
  const { nodes, steps, expected } = value.capsule;
  const reordered = parseOfpCapsule({
    capsule: { expected, steps, nodes }, env: value.env, tool: "kiku",
    preset: value.preset, protocol: "ofp/1", outcome: value.outcome,
  });
  const hash = computeOfpReproHash(value);
  expect(hash).toMatch(/^sha256:[a-f0-9]{64}$/);
  expect(computeOfpReproHash(reordered)).toBe(hash);
  expect(computeOfpReproHash({ ...value, env: { ...value.env, engine: "webkit" } })).not.toBe(hash);
  expect(renderOfpCapsuleHtml(value, "healthy")).toBe(renderOfpCapsuleHtml(value, "repaired"));
});

const cases = [
  [1673, "menu-tab", ["KEYBOARD_NAV_BROKEN"]],
  [2172, "dialog-single-tab", ["FOCUS_TRAP_ESCAPE"]],
  [3704, "dialog-svg-opener", ["FOCUS_NOT_RESTORED"]],
  [3798, "closed-combobox-caret", ["KEYBOARD_NAV_BROKEN", "KEYBOARD_NAV_BROKEN"]],
  [1424, "nested-escape", ["NESTED_ESCAPE_CLOSED_PARENT"]],
  [3389, "dialog-summary-shift-tab", ["FOCUS_TRAP_ESCAPE"]],
  [3721, "deferred-listbox-options", []],
  [3768, "programmatic-dom-click", []],
] as const;

for (const [issue, preset, codes] of cases) {
  test(`Chromium #${issue} ${preset} reproduces the fault and verifies its repair`, async () => {
    const { packOfpCapsule } = await import("../src/ofp-runner.ts");
    const value = createOfpCapsule(preset);
    value.outcome = "false_alarm";
    const result = await packOfpCapsule(value);
    expect(result.independentCheck).toEqual({ faultyMatchedExpectation: false, repairedMatchedExpectation: true });
    expect(result.observedByTool).toEqual({ violations: codes.length, codes: [...codes] });
    expect(result.repairedByTool).toEqual({ violations: 0, codes: [] });
    expect(result.outcome).toBe(codes.length ? "confirmed" : "missed");
    expect(result.reproHash).toBe(computeOfpReproHash(parseOfpCapsule(JSON.stringify(value))));
    expect(result.consentNotice).toContain("explicit consent");
    expect(JSON.stringify(result)).not.toContain("127.0.0.1");
  }, 30000);
}
