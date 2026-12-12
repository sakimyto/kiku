import { compact } from "../src/compact-oracle-report.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { performance } from "node:perf_hooks";
import { runMoatBenchmark, SEEDED_MOAT_DEFECTS } from "./moat-benchmark.ts";
import { encode } from "gpt-tokenizer/encoding/o200k_base";
import { handleMcpRequest } from "../src/mcp.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import type { KikuOracleReport, OracleViolation } from "../src/types.ts";

type Arm = "compact" | "current";
type Edit = readonly [string, string];
const fixture = "fixtures/menu-repair/index.html";
const original = readFileSync(new URL("../" + fixture, import.meta.url), "utf8");
const breakAccount: Edit = ['id="account" data-return="account"', 'id="account" data-return="files"'];
const breakFiles: Edit = ['id="files" data-return="files"', 'id="files" data-return="account"'];
const viewport = "1280x800";

function edit(source: string, [from, to]: Edit) {
  assert(from && from !== to && source.split(from).length === 2, "Edit must match one source location");
  return source.replace(from, () => to);
}

function sourceLine(source: string, selector: string) {
  const line = source.split("\n").findIndex(s => s.includes(`id="${selector.slice(1)}"`));
  assert(line >= 0);
  return `${fixture}:${line + 1}`;
}

// Only the two instrumented source lines receive hints, just as dev builds can attach them.
function instrument(source: string) {
  return source.split("\n").map((line, i) => line.includes('aria-haspopup="menu" aria-controls=')
    ? line.replace("<button ", `<button data-kiku-src="${fixture}:${i + 1}" `)
    : line).join("\n");
}

type ShortReport = ReturnType<typeof compact>;
type Stage = { name: string; scope: string; expected: "clear" | "finding" | "incomplete"; target?: string; budget?: number };
type Measurement = { name: string; tokens: number; argumentTokens: number; rpcTokens: number; ms: number };
const cases = {
  clean: { name: "clean", scope: "route", expected: "clear" },
  broken: { name: "broken", scope: "route", expected: "finding", target: "#account" },
  repeated: { name: "unchanged route", scope: "route", expected: "finding", target: "#account" },
  unchanged: { name: "broken widget", scope: "#account", expected: "finding", target: "#account" },
  repaired: { name: "edited widget", scope: "#account", expected: "clear" },
  confirmed: { name: "edited route", scope: "route", expected: "clear" },
  local: { name: "sibling regression / widget", scope: "#account", expected: "clear" },
  sibling: { name: "sibling regression / route", scope: "route", expected: "finding", target: "#files" },
  timeout: { name: "timeout", scope: "route", expected: "incomplete", budget: 1 },
  resume: { name: "resume", scope: "route", expected: "finding", target: "#files" },
} as const satisfies Record<string, Stage>;

type Fixture = { source: string; url: string };

async function run(arm: Arm, app: Fixture) {
  app.source = original;
  const url = app.url;
  const engine = new KikuOracleEngine();
  const measurements: Measurement[] = [];
  const decisions: string[] = [];
  let requestId = 0;
  const snapshots = new Map<string, { receipt: string; view: ShortReport }>();

  async function call(tool: string, args: Record<string, unknown>) {
    const request = {
      jsonrpc: "2.0" as const, id: ++requestId, method: "tools/call", params: { name: tool, arguments: args },
    };
    const response = await handleMcpRequest(engine, request);
    const receivedAt = performance.now();
    assert(!response.error, JSON.stringify(response.error));
    const result = response.result as { content: { text: string }[]; isError?: boolean };
    return { text: result.content[0]!.text, error: result.isError === true, receivedAt,
      argumentTokens: encode(JSON.stringify(args)).length,
      rpcTokens: encode(JSON.stringify(request)).length + encode(JSON.stringify(response)).length };
  }

  function receive(name: string, result: Awaited<ReturnType<typeof call>>, start: number) {
    const ms = Math.round(result.receivedAt - start);
    measurements.push({ name, tokens: encode(result.text).length, argumentTokens: result.argumentTokens, rpcTokens: result.rpcTokens, ms });
    if (live) console.log(name, result.text);
  }

  async function observe(stage: Stage) {
    const start = performance.now();
    const budgetMs = stage.budget ?? 5000;
    const prior = snapshots.get(stage.scope);
    const format = arm === "compact" ? { format: "compact", ...(prior && { ifMatch: prior.receipt }) } : {};
    const result = stage.scope === "route"
      ? await call("kiku_verify", { url, viewports: [viewport], budgetMs, ...format })
      : await call("kiku_probe_widget", { url, triggerSelector: stage.scope, viewport, budgetMs, ...format });
    assert(!result.error, result.text);
    receive(stage.name, result, start);
    const full: KikuOracleReport | undefined = arm === "current" ? JSON.parse(result.text) : undefined;
    let view: ShortReport;
    if (full) {
      view = compact(stage.scope, full);
      assert.equal(full.partial ? "incomplete" : full.summary.errorCount + full.summary.warningCount ? "finding" : "clear", stage.expected);
    } else if (result.text === "same") {
      assert(prior);
      const remaining = prior.view.findings?.map(v => v.id) ?? [];
      view = { ...prior.view, delta: remaining.length ? { remaining } : {} };
    } else {
      const reply = JSON.parse(result.text);
      view = { ...reply, scope: stage.scope };
      for (const key of ["newlyIntroduced", "remaining"] as const) {
        if (reply.delta?.[key] === "all") {
          assert(view.findings?.length);
          view = { ...view, delta: { ...view.delta, [key]: view.findings.map(v => v.id) } };
        }
      }
      if (!view.incomplete) {
        assert.equal(typeof reply.receipt, "string");
        snapshots.set(stage.scope, { receipt: reply.receipt, view });
      }
    }
    assert.equal(view.scope, stage.scope);
    assert.deepEqual(view.pageErrors ?? [], []);
    assert.equal(view.suppressed ?? 0, 0);
    const findings = view.findings ?? [];
    const decision = view.incomplete ? "incomplete" : findings.length ? "finding" : "clear";
    assert.equal(decision, stage.expected, stage.name);
    if (stage === cases.repeated && arm === "compact") assert.equal(result.text, "same");
    if (decision === "incomplete") {
      assert(view.incomplete!.includes("budget-exhausted"), JSON.stringify(view.incomplete));
      assert.equal(view.delta, undefined);
      assert.equal(full?.delta, undefined);
    } else {
      assert(view.states > 0, "No states explored");
      assert.equal(findings.length, stage.target ? 1 : 0, stage.name);
    }
    if (full?.delta) {
      assert(view.delta);
      for (const key of ["fixed", "remaining", "newlyIntroduced"] as const) {
        assert.deepEqual(view.delta[key] ?? [], full.delta[key]);
      }
    } else if (full) {
      assert.equal(view.delta, undefined);
    }
    if (full && stage === cases.sibling) {
      assert(full.violations[0]?.fixHint.suggestedActions.length, "Expected inline sibling repair detail");
    }
    if (stage.target) {
      const [v] = findings;
      assert(v && v.id && v.severity === "error");
      assert.deepEqual(v.steps, ["click", "Escape"]);
      assert.equal(v.code, "FOCUS_NOT_RESTORED");
      assert.equal(v.target, stage.target === "#account" ? "Account" : "Files");
      assert.equal(v.measured.focusRestored, 0);
      assert.equal(v.source, sourceLine(app.source, stage.target));
    }
    decisions.push(stage.name);
    return view;
  }

  try {
    await engine.ensureBrowser();
    await observe(cases.clean);
    app.source = edit(original, breakAccount);
    const broken = await observe(cases.broken);
    const id = broken.findings![0]!.id;
    assert.deepEqual(broken.delta, { newlyIntroduced: [id] });
    assert.deepEqual((await observe(cases.repeated)).delta, { remaining: [id] });
    const widget = await observe(cases.unchanged);
    assert.equal(widget.delta, undefined, "First widget probe must have its own baseline");
    const actualEdit = await requestEdit(arm, app.source);
    app.source = edit(app.source, actualEdit);
    const fixed = await observe(cases.repaired);
    assert.deepEqual(fixed.delta?.fixed, [widget.findings![0]!.id]);
    assert.deepEqual((await observe(cases.confirmed)).delta?.fixed, [id]);

    app.source = edit(app.source, breakFiles);
    await observe(cases.local);
    const sibling = await observe(cases.sibling);
    const siblingId = sibling.findings![0]!.id;
    assert.deepEqual(sibling.delta?.newlyIntroduced, [siblingId]);

    // A reviewer requests the full fix hint for the sibling. It is inline in the current reply.
    if (arm === "compact") {
      const start = performance.now();
      const detail = await call("kiku_inspect_violation", { violationId: siblingId, detail: "fixHint" });
      receive("inspect sibling", detail, start);
      assert(!detail.error);
      const v = JSON.parse(detail.text) as Pick<OracleViolation, "id" | "fixHint">;
      assert(v.id === siblingId && v.fixHint.cause && v.fixHint.suggestedActions.length > 0);
    }
    await observe(cases.timeout);
    assert.deepEqual((await observe(cases.resume)).delta, { remaining: [siblingId] });

    const start = performance.now();
    const absent = await call("kiku_probe_widget", { url, viewport, triggerSelector: "#absent", budgetMs: 5000 });
    receive("missing widget", absent, start);
    assert(absent.error && absent.text.includes("matched no element"));
    decisions.push("missing widget");
    const latency = decisions.map(name => {
      const calls = measurements.filter(m => m.name === name || (name === cases.sibling.name && m.name === "inspect sibling"));
      return calls.reduce((sum, m) => sum + m.ms, 0);
    }).sort((a, b) => a - b);
    return {
      arm, decisions: decisions.length, tokens: measurements.reduce((sum, m) => sum + m.tokens, 0),
      latencyMs: { median: latency[Math.floor(latency.length / 2)], p95: latency[Math.ceil(latency.length * 0.95) - 1] },
      edit: actualEdit, measurements,
    };
  } finally {
    await engine.close();
  }
}

const live = process.argv.includes("--live");
const reader = live ? createInterface({ input: process.stdin, output: process.stdout }) : undefined;
async function requestEdit(arm: Arm, source: string): Promise<Edit> {
  // Replay the single source edit submitted in each live arm.
  if (!reader) return ['id="account" data-return="files"', 'id="account" data-return="account"'];
  console.log("Editable source (excluded from verification tokens in both arms):\n" + source);
  const pair = JSON.parse(await reader.question(`${arm}: submit one JSON [unique old text,new text] edit: `));
  assert(Array.isArray(pair) && pair.length === 2 && typeof pair[0] === "string" && typeof pair[1] === "string");
  return [pair[0], pair[1]];
}
const app = { source: original, url: "" };
const server = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  fetch: () => new Response(instrument(app.source), { headers: { "content-type": "text/html" } }),
});
app.url = server.url.origin;
try {
  const short = await run("compact", app);
  const current = await run("current", app);
  const ratio = (short.tokens / short.decisions) / (current.tokens / current.decisions);
  const moat = await runMoatBenchmark((broken, clean) => {
    const reports = broken.routes.map(({ route, report }) => compact(route, report));
    for (const defect of SEEDED_MOAT_DEFECTS) {
      const route = reports.find(r => r.scope === defect.route);
      assert(route && !route.incomplete && route.findings?.some(v =>
        v.code === defect.code && (!defect.selectorSubstring || v.target.includes(defect.selectorSubstring))
      ), defect.id);
    }
    for (const entry of clean.routes) {
      const report = compact(entry.route, entry.report);
      assert(!report.incomplete && !report.findings?.length && !report.pageErrors?.length);
    }
  });
  assert(moat.pass, "Full MOAT benchmark failed");
  const compare = (a: Measurement[], b: Measurement[]) => {
    const totals = (runs: Measurement[]) => ({
      reply: runs.reduce((sum, m) => sum + m.tokens, 0),
      argumentsAndReply: runs.reduce((sum, m) => sum + m.tokens + m.argumentTokens, 0),
      jsonRpc: runs.reduce((sum, m) => sum + m.rpcTokens, 0),
    });
    return { current: totals(a), compact: totals(b) };
  };
  const repeated = (m: Measurement) => m.name === cases.repeated.name;
  const unchanged = compare(current.measurements.filter(repeated), short.measurements.filter(repeated));
  const workflow = compare(current.measurements, short.measurements);
  const repeatRatio = unchanged.current.reply / unchanged.compact.reply;
  console.log(JSON.stringify({ mode: live ? "operator" : "replay", tokenizer: "o200k_base",
    knownDefects: moat.kikuStateOracle.bugsDetected, falsePositives: moat.kikuStateOracle.falsePositives,
    unchanged, workflow, short, current, ratio }, null, 2));
  assert(repeatRatio >= 100, `Unchanged response improved only ${repeatRatio}x`);
  assert(ratio <= 1 / 3, "Token gate exceeded");
} finally {
  reader?.close();
  server.stop(true);
}
