import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as playwright from "playwright-core";
import * as ofp from "../src/ofp.ts";
import {
  classifyOfpReplayOutcome, computeOfpReproHash, consentNotice, createOfpCapsule, parseOfpCapsule, renderOfpCapsuleHtml,
  type OfpBehaviorPreset, type OfpCapsuleV1, type OfpKnownShape, type OfpPackResult,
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

const viewports = ["1280x800", "900x700", "375x812"] as const;
const engines = ["chromium", "firefox", "webkit"] as const;
type Engine = (typeof engines)[number];
type Settled = { result: OfpPackResult } | { error: unknown };
const clean = { violations: 0, codes: [] };

function checkRegistryCell(value: OfpCapsuleV1, platform: NodeJS.Platform, settled: Settled) {
  const { preset, env: { engine } } = value;
  const shape: OfpKnownShape = ofp.knownOfpShapes[preset];
  const noControl = shape.noControl?.some(cell => cell.platform === platform && cell.engine === engine) ?? false;
  if (noControl) {
    if ("result" in settled) throw new Error(`Stale noControl entry: ${preset} replays on ${platform} ${engine}`);
    expect(String(settled.error)).toContain(`OFP repaired control did not match independent expectation for ${preset} on ${engine}`);
    return;
  }
  if ("error" in settled) throw settled.error;
  const { result } = settled;
  expect(result).toMatchObject({ preset, env: value.env, declaredOutcome: value.outcome });
  expect(result.independentCheck).toEqual({ faultyMatchedExpectation: false, repairedMatchedExpectation: true });
  expect(result.observedByTool).toEqual({ violations: shape.codes.length, codes: [...shape.codes] });
  expect(result.repairedByTool).toEqual(clean);
  expect(result.outcome).toBe(shape.verdict);
  expect(result.known).toEqual({ source: shape.source, verdict: shape.verdict, codes: [...shape.codes] });
  expect(result.registry).toBe("agrees");
  expect(result.reproHash).toBe(computeOfpReproHash(parseOfpCapsule(JSON.stringify(value))));
  expect(result.consentNotice).toContain("explicit consent");
  expect(JSON.stringify(result)).not.toContain("127.0.0.1");
}

test("ofp/1 registry pins the known upstream shapes and the gaps", () => {
  expect(ofp.describeOfpCapsule(createOfpCapsule("menu-tab")).known).toEqual({
    source: "tailwindlabs/headlessui#1673", verdict: "confirmed", codes: ["KEYBOARD_NAV_BROKEN"],
  });
  expect(ofp.describeOfpCapsule(createOfpCapsule("closed-combobox-caret")).known).toEqual({
    source: "tailwindlabs/headlessui#3798", verdict: "confirmed", codes: ["KEYBOARD_NAV_BROKEN", "KEYBOARD_NAV_BROKEN"],
  });
  expect(ofp.describeOfpCapsule(createOfpCapsule("deferred-listbox-options")).known).toEqual({
    source: "tailwindlabs/headlessui#3721", verdict: "missed", codes: [],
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
});

test("the registry gate rejects a stale noControl entry, a wrong error and a disagreeing replay (broken variants)", () => {
  const caret = createOfpCapsule("closed-combobox-caret");
  caret.env.engine = "webkit";
  const fabricated = (value: OfpCapsuleV1, outcome: OfpCapsuleV1["outcome"], codes: string[]): Settled => {
    const known = ofp.describeOfpCapsule(value).known;
    return { result: {
      ...ofp.describeOfpCapsule(value), replayed: true, outcome,
      registry: ofp.compareOfpReplayToRegistry(known, { outcome, codes }),
      independentCheck: { faultyMatchedExpectation: false, repairedMatchedExpectation: true },
      observedByTool: { violations: codes.length, codes }, repairedByTool: clean,
    } };
  };
  const controlError = new Error("OFP repaired control did not match independent expectation for closed-combobox-caret on webkit");
  expect(() => checkRegistryCell(caret, "darwin", { error: controlError })).not.toThrow();
  expect(() => checkRegistryCell(caret, "darwin",
    fabricated(caret, "confirmed", ["KEYBOARD_NAV_BROKEN", "KEYBOARD_NAV_BROKEN"]))).toThrow("Stale noControl entry");
  expect(() => checkRegistryCell(caret, "darwin", { error: new Error("kiku could not find the Playwright webkit executable") })).toThrow();
  const menu = createOfpCapsule("menu-tab");
  expect(() => checkRegistryCell(menu, "darwin", fabricated(menu, "confirmed", ["KEYBOARD_NAV_BROKEN"]))).not.toThrow();
  expect(() => checkRegistryCell(menu, "darwin", fabricated(menu, "missed", []))).toThrow();
  expect(() => checkRegistryCell(menu, "darwin", { error: controlError })).toThrow();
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
  const replay = (outcome: OfpCapsuleV1["outcome"], codes: string[]): OfpPackResult => ({
    ...described, replayed: true, outcome,
    registry: ofp.compareOfpReplayToRegistry(described.known, { outcome, codes }),
    independentCheck: { faultyMatchedExpectation: false, repairedMatchedExpectation: true },
    observedByTool: { violations: codes.length, codes }, repairedByTool: clean,
  });
  expect(ofp.formatOfpPack({ ...described, replayed: false }).split("\n")).toEqual([
    "menu-tab · chromium · validated locally",
    "known tailwindlabs/headlessui#1673 · confirmed",
    described.reproHash, consentNotice,
  ]);
  expect(ofp.formatOfpPack(replay("confirmed", ["KEYBOARD_NAV_BROKEN"])).split("\n").slice(0, 2)).toEqual([
    "menu-tab · chromium · confirmed · findings 1 → 0",
    "known tailwindlabs/headlessui#1673 · confirmed · registry agrees, nothing new to report",
  ]);
  expect(ofp.formatOfpPack(replay("missed", [])).split("\n")[1])
    .toBe("known tailwindlabs/headlessui#1673 · confirmed · registry disagrees, worth reporting");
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
      const unsupported = invoke("pack", file, "--replay");
      expect(unsupported.status).toBe(2);
      expect(unsupported.stderr).toContain("OFP repaired control did not match independent expectation for closed-combobox-caret on webkit");
    }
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
});
