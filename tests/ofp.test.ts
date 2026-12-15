import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  classifyOfpReplayOutcome, computeOfpReproHash, createOfpCapsule, parseOfpCapsule, renderOfpCapsuleHtml,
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
    expect(result).toMatchObject({ preset, env: value.env, declaredOutcome: "false_alarm" });
    expect(result.independentCheck).toEqual({ faultyMatchedExpectation: false, repairedMatchedExpectation: true });
    expect(result.observedByTool).toEqual({ violations: codes.length, codes: [...codes] });
    expect(result.repairedByTool).toEqual({ violations: 0, codes: [] });
    expect(result.outcome).toBe(codes.length ? "confirmed" : "missed");
    expect(result.reproHash).toBe(computeOfpReproHash(parseOfpCapsule(JSON.stringify(value))));
    expect(result.consentNotice).toContain("explicit consent");
    expect(JSON.stringify(result)).not.toContain("127.0.0.1");
  }, 30000);
}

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
    const replay = invoke("pack", file, "--replay", "--format", "json");
    expect(replay.status, replay.stderr).toBe(0);
    expect(JSON.parse(replay.stdout)).toMatchObject({
      protocol: "ofp/1", replayed: true, reproHash: JSON.parse(pack.stdout).reproHash, outcome: "missed",
      observedByTool: { codes: [], violations: 0 },
      independentCheck: { faultyMatchedExpectation: false, repairedMatchedExpectation: true },
    });
    expect(invoke("pack", file, "--browser=webkit").status).toBe(2);
    const pretty = invoke("pack", file, "--replay", "--browser=webkit", "--format", "pretty");
    expect(pretty.status, pretty.stderr).toBe(0);
    expect(pretty.stdout).toContain("webkit · missed");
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
      const unsupported = invoke("pack", file, "--replay");
      expect(unsupported.status).toBe(2);
      expect(unsupported.stderr).toContain("OFP repaired control did not match independent expectation for closed-combobox-caret on webkit");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 45000);
