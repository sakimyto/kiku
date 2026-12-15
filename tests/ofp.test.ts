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
