// SPDX-License-Identifier: MIT
import { expect, test } from "bun:test";
import { parseContractBoundary } from "../src/contract.ts";
import { handleMcpRequest } from "../src/mcp.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { reportChecks } from "../src/oracle-delta.ts";
import type { CompiledContract, KikuOracleReport, OracleViolation } from "../src/types.ts";

const url = "http://localhost/cart";
const contract = await parseContractBoundary({ contractInput: { extends: "minimal" } });
type Finding = { id: string; measured: { pixels: number }; severity: string };
type Reply = {
  findings?: Finding[]; upsert?: Finding[]; removed?: string[]; incomplete?: string[];
  base?: string; recheck?: string; errors?: number; warnings?: number; same?: boolean; states?: number;
};
async function call(engine: KikuOracleEngine, args: Record<string, unknown>, name = "kiku_verify", design = contract) {
  const res = await handleMcpRequest(engine, { jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name, arguments: args } }, design);
  const result = res.result as { isError?: boolean; content: {text: string}[]; structuredContent?: Reply };
  if (result.isError || !result.structuredContent) throw Error(result.content[0]?.text);
  if (!result.structuredContent.same) expect(JSON.parse(result.content[0]!.text)).toEqual(result.structuredContent);
  return result.structuredContent;
}

// MCP records the verdict for each action without opting into CLI action details.
function checks(scope: string, observations: [string, boolean][] = [], omitted: string[] = []) {
  const observed = new Map(observations);
  const failed = [...observed].filter(([, failed]) => failed).map(([key]) => key).sort();
  return { scope, observed, failed, actions: new Map<string, never>(), omitted: new Set(omitted) };
}

function finding(id: string, pixels: number): OracleViolation {
  return { id, code: "FOCUS_NOT_RESTORED", severity: pixels < 0 ? "warn" : "error", viewport: "800x600",
    invariantId: "escape-closes-and-restores-focus", statePath: ["click(#show)", "Escape"],
    target: { selector: "#" + id, role: "button", textPreview: "Open", sourceHint: "cart.ts:4", classes: [] },
    occurrences: 1, measured: { pixels }, fixHint: { cause: "Lost focus", suggestedActions: ["Restore focus"] } };
}
class Fixture extends KikuOracleEngine {
  visits = 0;
  values: number[] = [];
  modify = (r: KikuOracleReport) => r;
  override async verify() {
    this.visits++;
    const violations = this.values.flatMap((px, i) => px ? [finding(String(i), px)] : []);
    const errors = this.values.filter(v => v > 0).length;
    return this.modify({ schemaVersion: "1.0", url, mode: "route", durationMs: this.visits, partial: false, httpStatus: 200,
      summary: { passed: !errors, errorCount: errors, warningCount: violations.length - errors, widgetsDiscovered: 3,
        statesExplored: 3, manifestWidgetsExpected: null, suppressedCount: 0, skippedComplexBackgroundCount: 0 },
      violations, delta: { fixed: ["from-a-different-visit"], remaining: [], newlyIntroduced: [] } });
  }
}

for (const name of ["kiku_verify", "kiku_probe_widget"]) {
  test(name + " changes reconstructs every branch by ID including measurement and severity changes", async () => {
    const engine = new Fixture();
    const args = { url, format: "changes", ...(name === "kiku_probe_widget" && { triggerSelector: "#show" }) };
    const states = [[0, 0, 0], [1, 0, 2], [0, -1, 2], [1, -1, 4], [-1, 1, 0]];
    for (const before of states) {
      engine.values = before;
      const initial = await call(engine, args, name);
      expect(initial.recheck).toBeDefined();
      expect(initial.base).toBeUndefined();
      for (const after of states) {
        engine.values = after;
        const patch = await call(engine, { recheck: initial.recheck }, name);
        if (after === before) {
          expect(patch).toEqual({ same: true });
          continue;
        }
        expect(patch.base).toBe(initial.recheck);
        expect(patch.recheck).not.toBe(initial.recheck);
        expect(patch.findings).toBeUndefined();
        const reconstructed = new Map(initial.findings!.map(v => [v.id, v.measured.pixels]));
        for (const id of patch.removed ?? []) expect(reconstructed.delete(id)).toBe(true);
        for (const v of patch.upsert ?? []) {
          expect(reconstructed.get(v.id)).not.toBe(v.measured.pixels);
          reconstructed.set(v.id, v.measured.pixels);
        }
        expect(after.map((_, i) => reconstructed.get(String(i)) ?? 0)).toEqual(after);
        expect(patch.errors).toBe(after.filter(x => x > 0).length);
        expect(patch.warnings).toBe(after.filter(x => x < 0).length);
      }
    }
    expect(engine.visits).toBe(30);
    await expect(call(engine, { recheck: "invalid" }, name)).rejects.toThrow("Unknown recheck");
    expect(engine.visits).toBe(30);
  });
}

test("no patch can claim an incomplete, truncated or changed-scope repair", async () => {
  const engine = new Fixture();
  engine.values = [1];
  const { recheck } = await call(engine, { url, format: "changes" });
  engine.values = [0];
  for (const patch of [
    { partial: true, partialReasons: ["budget-exhausted"] }, { httpStatus: 404 },
    { summary: { ...(await engine.verify()).summary, pageErrors: ["failed"] } },
    { violations: [finding("a", 1), finding("a", 2)] },
  ]) {
    engine.modify = r => ({ ...r, ...patch });
    const incomplete = await call(engine, { recheck });
    expect(incomplete.incomplete?.length).toBeGreaterThan(0);
    expect(incomplete.recheck).toBeUndefined();
    expect(incomplete.removed).toBeUndefined();
  }
  engine.modify = r => {
    reportChecks.set(r, checks("desktop", [], ["0"]));
    return r;
  };
  expect((await call(engine, { recheck })).incomplete).toContain("delta-truncated");
  engine.modify = r => r;
  const dark = await parseContractBoundary({ contractInput: { extends: "minimal", defaultTheme: "dark" } });
  const replaced = await call(engine, { recheck }, "kiku_verify", dark);
  expect(replaced.findings).toEqual([]);
  expect(replaced.base).toBeUndefined();
  expect((await call(engine, { recheck })).removed).toEqual(["0"]);
});

test("a change to the cause alone refreshes the matching finding", async () => {
  const engine = new Fixture();
  engine.values = [1, 2];
  const { recheck } = await call(engine, { url, format: "changes" });
  engine.modify = r => ({ ...r, violations: r.violations.map((v, i) => i ? v :
    { ...v, fixHint: { ...v.fixHint, cause: "Focus moved to another control" } }) });
  expect((await call(engine, { recheck })).upsert?.map(v => v.id)).toEqual(["0"]);
});

test("stable counts cannot hide a different keyboard observation or theme map", async () => {
  const engine = new Fixture();
  let observed = "focus:forward:one";
  engine.modify = r => {
    const next = { ...r, delta: { fixed: [], remaining: [], newlyIntroduced: [] } };
    reportChecks.set(next, checks("desktop", [[observed, false]]));
    return next;
  };
  const args = { url, format: "compact", remember: true };
  const theme = (color: string): CompiledContract => ({ ...contract,
    theme: { ...contract.theme, tokens: new Map([["--color-focus", { value: color }]]) } });
  const first = await call(engine, args, "kiku_verify", theme("blue"));
  expect(await call(engine, { recheck: first.recheck }, "kiku_verify", theme("blue"))).toEqual({ same: true });
  expect((await call(engine, { recheck: first.recheck }, "kiku_verify", theme("green"))).same).toBeUndefined();
  observed = "focus:backward:two";
  expect((await call(engine, { recheck: first.recheck }, "kiku_verify", theme("blue"))).same).toBeUndefined();
});

test("a saved focus failure still needs a painted, visible target after a different visit fixes it", async () => {
  const engine = new KikuOracleEngine();
  let state = "broken", visits = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
    visits++;
    return new Response(`<!doctype html><html lang="en"><title>Cart</title>
      <style>body{margin:0;background:white;color:black;padding:12px}
      button{width:100px;height:44px;background:white;color:black}
      button:focus-visible{outline:3px solid navy}
      .ready header{position:fixed;inset:0 0 auto;height:72px;background:navy;z-index:1}</style>
      <body class="${state === "broken" ? "ready" : ""}">
      ${state === "removed" ? "<main>Cart</main>" : '<button id="buy">Buy</button>'}<header id="toolbar"></header>
      ${state === "late" ? '<script>document.addEventListener("focusin",()=>requestAnimationFrame(()=>document.body.classList.add("ready")))</script>' : ""}
      </body></html>`, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } });
  } });
  const request = { url: server.url.href, viewports: ["800x600"], budgetMs: 6000, format: "changes" };
  try {
    const first = await call(engine, request);
    expect(first.findings).toHaveLength(1);
    const recheck = first.recheck!;
    state = "fixed";
    const repaired = await call(engine, { recheck });
    expect(repaired.removed).toEqual([first.findings![0]!.id]);
    state = "removed";
    const missing = await call(engine, { recheck });
    expect(missing.incomplete).toContain("focus-recheck-incomplete");
    expect(missing.removed).toBeUndefined();
    expect(missing.recheck).toBeUndefined();
    state = "late";
    const unstable = await call(engine, { recheck });
    expect(unstable.removed).toBeUndefined();
    expect(unstable.incomplete || unstable.same || unstable.errors).toBeTruthy();
    state = "fixed";
    expect((await call(engine, { recheck })).removed).toEqual(repaired.removed);
    expect(visits).toBeGreaterThanOrEqual(5);
  } finally { await engine.close(); await server.stop(true); }
}, 30_000);

test("a mobile HTTP failure or a missing action cannot replace a complete desktop + mobile result", async () => {
  const engine = new Fixture();
  engine.values = [1];
  const withChecks = (r: KikuOracleReport) => {
    reportChecks.set(r, checks("both", [["focus:account", true]]));
    return r;
  };
  engine.modify = withChecks;
  const { recheck } = await call(engine, { url, format: "changes" });
  engine.modify = r => withChecks({ ...r, violations: [{ ...finding("http", 1),
    code: "HTTP_STATUS_ERROR", viewport: "375x812", measured: { httpStatus: 500 } }] });
  const failure = await call(engine, { recheck });
  expect(failure.incomplete).toContain("unverified-page");
  expect(failure.removed).toBeUndefined();
  expect(failure.recheck).toBeUndefined();
  expect(failure.findings).toBeUndefined();
  engine.modify = r => ({ ...r, partial: true, partialReasons: ["budget-exhausted"] });
  const timedOut = await call(engine, { recheck });
  expect(timedOut.incomplete).toEqual(["budget-exhausted"]);
  expect(timedOut.findings).toBeUndefined();
  engine.modify = r => r;
  expect((await call(engine, { recheck })).incomplete).toEqual(["missing-evidence"]);
  engine.modify = r => {
    reportChecks.set(r, checks("both"));
    return r;
  };
  expect((await call(engine, { recheck })).incomplete).toEqual(["focus-recheck-incomplete"]);
  engine.modify = withChecks;
  expect(await call(engine, { recheck })).toEqual({ same: true });
});

test("reusing a clean handle does not require a control added and discarded on another branch", async () => {
  const engine = new KikuOracleEngine();
  let extra = false;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
    return new Response(`<!doctype html><html lang="en"><title>Cart</title>
      <style>body{background:white;color:black} button{width:100px;height:44px;color:black;background:white}
      header{position:fixed;inset:0 0 auto;height:72px;background:navy;z-index:1}</style>
      <main>${extra ? '<button id="new">New</button>' : ""}<p>Cart</p></main><header></header></html>`,
      { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } });
  } });
  try {
    const clean = await call(engine, { url: server.url.href, viewports: ["800x600"], budgetMs: 6000, format: "changes" });
    expect(clean.findings).toEqual([]);
    extra = true;
    const attempt = await call(engine, { recheck: clean.recheck });
    expect(attempt.upsert).toHaveLength(1);
    extra = false;
    expect((await call(engine, { recheck: attempt.recheck })).incomplete).toEqual(["focus-recheck-incomplete"]);
    expect(await call(engine, { recheck: clean.recheck })).toEqual({ same: true });
    expect((await call(engine, { recheck: attempt.recheck })).incomplete).toEqual(["focus-recheck-incomplete"]);
  } finally { await engine.close(); await server.stop(true); }
}, 30_000);

test("widget rechecks replay the selected Escape action in a real menu", async () => {
  const engine = new KikuOracleEngine();
  const original = await Bun.file(new URL("../fixtures/menu-repair/index.html", import.meta.url)).text();
  const broken = original.replace('data-return="account"', 'data-return="files"');
  let html = broken;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
    return new Response(html, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } });
  } });
  const tool = "kiku_probe_widget";
  try {
    const first = await call(engine, { url: server.url.href, triggerSelector: "#account", budgetMs: 6000, format: "changes" }, tool);
    expect(first.errors).toBe(1);
    await expect(call(engine, { recheck: first.recheck })).rejects.toThrow("Unknown recheck");
    expect(await call(engine, { recheck: first.recheck }, tool)).toEqual({ same: true });
    html = original;
    const fixed = await call(engine, { recheck: first.recheck }, tool);
    expect(fixed.removed).toEqual([first.findings![0]!.id]);
    expect(fixed.errors).toBe(0);
    html = broken;
    expect((await call(engine, { recheck: fixed.recheck }, tool)).upsert?.map(v => v.id)).toEqual(fixed.removed);
  } finally { await engine.close(); await server.stop(true); }
}, 30_000);

test("a retained widget ID still reports a new source or a smaller failing viewport set", async () => {
  const engine = new Fixture();
  engine.values = [1, -1];
  const args = { url, triggerSelector: "#show", format: "changes" };
  const tool = "kiku_probe_widget";
  let label = "Account", source = "Header.tsx:12", viewport = "375x812,1280x800";
  engine.modify = r => ({ ...r, violations: r.violations.map(v => v.id !== "0" ? v :
    { ...v, viewport, occurrences: viewport.split(",").length, target: { ...v.target,
      selector: '[data-kiku-wid="w-1"]', textPreview: label, sourceHint: source } }) });
  const first = await call(engine, args, tool);
  viewport = "1280x800";
  const desktop = await call(engine, { recheck: first.recheck }, tool);
  expect(desktop.upsert).toMatchObject([{ id: "0", viewport, target: label, source }]);
  label = "Filter";
  source = "Toolbar.tsx:45";
  const next = await call(engine, { recheck: desktop.recheck }, tool);
  expect(next.upsert).toMatchObject([{ id: "0", viewport, target: label, source }]);
  engine.values = [0, -1];
  const warned = await call(engine, { recheck: next.recheck }, tool);
  expect(warned).toMatchObject({ errors: 0, warnings: 1, removed: ["0"] });
  expect(warned.upsert).toBeUndefined();
});

test("observation and coverage changes survive compaction, successful focus timing jitter does not", async () => {
  const engine = new Fixture();
  let latency: number | undefined;
  let states = 2;
  engine.modify = r => ({ ...r, summary: { ...r.summary, maxFocusReturnMs: latency, statesExplored: states } });
  const clean = await call(engine, { url, format: "changes" });
  latency = 12;
  const observed = await call(engine, { recheck: clean.recheck });
  expect(observed).toMatchObject({ base: clean.recheck, focusObserved: true, errors: 0 });
  latency = 19;
  expect(await call(engine, { recheck: observed.recheck })).toEqual({ same: true });
  states++;
  expect(await call(engine, { recheck: observed.recheck })).toMatchObject({ base: observed.recheck, states });
});

test("less contrast coverage or more suppression cannot silently clear a finding", async () => {
  const engine = new Fixture();
  engine.values = [1];
  engine.modify = r => ({ ...r, violations: r.violations.map(v => ({ ...v, code: "COMPUTED_CONTRAST_FAIL" as const })) });
  const { recheck } = await call(engine, { url, format: "changes" });
  engine.values = [];
  for (const key of ["skippedComplexBackgroundCount", "suppressedCount"]) {
    engine.modify = r => ({ ...r, summary: { ...r.summary, [key]: 1 } });
    const unmeasured = await call(engine, { recheck });
    expect(unmeasured.incomplete).toContain("coverage-reduced");
    expect(unmeasured.removed).toBeUndefined();
    expect(unmeasured.recheck).toBeUndefined();
  }
  engine.modify = r => r;
  expect((await call(engine, { recheck })).removed).toEqual(["0"]);
});
