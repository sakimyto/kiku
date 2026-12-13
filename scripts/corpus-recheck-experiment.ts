import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { encode } from "gpt-tokenizer/encoding/o200k_base";
import { handleMcpRequest } from "../src/mcp.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import type { MultiRouteVerifyReport, ViolationCode } from "../src/types.ts";
import { corpusContract, serveCorpus } from "./corpus-benchmark.ts";

let slowRoute: string | undefined;
const corpus = serveCorpus(id => id === slowRoute ? delay(5500) : undefined);
const contract = await corpusContract();
const routes = corpus.archetypes.map(a => `/corpus/${a.id}/live`);
const options = { url: corpus.origin, routes, viewports: ["1280x800", "375x812"], budgetMs: 5000 };
const tokens = (value: unknown) => encode(JSON.stringify(value)).length;
type Costs = { inputAndReply: number; rpc: number };
type Arm = "full" | "explicit" | "recheck" | "changes";
type Entry = {
  scope: string;
  incomplete?: readonly string[];
  findings?: { id: string; code: ViolationCode; viewport: string; measured: Record<string, string | number> }[];
  delta?: { fixed?: readonly string[]; newlyIntroduced?: readonly string[] | "all" };
};
type Compact = {
  recheck?: string; receipt?: string; incomplete?: string[]; routes?: Entry[]; changedRoutes?: Entry[]; base?: string;
  restored?: number[]; errors?: number; warnings?: number;
};
const reference = new Map<string, unknown>();

function fromFull(report: MultiRouteVerifyReport): Entry[] {
  return report.routes.map(({ route, report }) => ({
    scope: route, findings: [...report.violations], delta: report.delta, incomplete: report.partialReasons,
  }));
}

async function run(arm: Arm) {
  const engine = new KikuOracleEngine();
  const costs: Record<string, Costs> = {};
  let id = 0;
  let receipt: string | undefined;
  let handle: string | undefined;
  let snapshot: Entry[] = [];
  let initial: Entry[] = [];
  const first = corpus.archetypes[0]!;
  corpus.broken.clear();
  function argumentsForVisit() {
    if (handle) return { recheck: handle };
    if (arm === "full") return options;
    if (arm === "changes") return { ...options, format: "changes" };
    return { ...options, format: "compact", ...(arm === "recheck" && { remember: true }), ...(receipt && { ifMatch: receipt }) };
  }

  async function verify(stage: string, expected: "snapshot" | "same" | "timeout" | string[]) {
    const args = argumentsForVisit();
    const req = { id: ++id, jsonrpc: "2.0" as const, method: "tools/call", params: { name: "kiku_verify", arguments: args } };
    const visits = new Map(corpus.visits);
    const res = await handleMcpRequest(engine, req, contract);
    const output = res.result as { isError?: boolean; content: { text: string }[] };
    const text = output.content[0]!.text;
    assert(!output.isError, text);
    costs[stage] = { inputAndReply: tokens(args) + encode(text).length, rpc: tokens(req) + tokens(res) };
    for (const a of corpus.archetypes) assert((corpus.visits.get(a.id) ?? 0) > (visits.get(a.id) ?? 0), `Skipped ${a.id}`);
    if (text === "same") {
      assert.equal(expected, "same", stage);
      assert(snapshot.length && (handle || receipt));
    } else {
      if (expected === "same" && arm !== "full") throw new Error(`${arm} ${stage}: expected same`);
      const parsed = JSON.parse(text);
      const reply: Compact = arm === "full" ? { routes: fromFull(parsed), incomplete: parsed.partialReasons } : parsed;
      if (expected === "timeout") {
        assert(reply.incomplete?.includes("budget-exhausted"), JSON.stringify(reply.incomplete));
        assert(!reply.base && !reply.recheck && !reply.receipt && !reply.changedRoutes && !parsed.delta);
        assert.deepEqual(reply.routes!.filter(e => e.incomplete?.length).map(e => e.scope), [routes[0]]);
        return;
      }
      assert(!parsed.partial && !reply.incomplete, JSON.stringify({ arm, stage, incomplete: reply.incomplete,
        routes: reply.routes?.filter(r => r.incomplete?.length).map(r => [r.scope, r.incomplete]) }));
      if (arm === "changes" && (stage === "repaired" || stage.startsWith("fix "))) {
        assert(reply.restored?.length, `Missing clean restore at ${stage}`);
        assert.deepEqual(reply.restored.map(i => routes[i]), expected);
        snapshot = snapshot.map((old, i) => {
          if (!reply.restored!.includes(i)) return old;
          const fixed = old.findings!.map(f => f.id);
          return { ...initial[i]!, delta: { fixed } };
        });
        const count = snapshot.reduce((sum, e) => sum + (e.findings?.length ?? 0), 0);
        assert.equal(reply.errors! + (reply.warnings ?? 0), count);
      } else if (arm === "changes" && Array.isArray(expected)) {
        assert.equal(reply.base, handle);
        assert.equal(reply.routes, undefined);
        const replacements = reply.changedRoutes!;
        assert.deepEqual(replacements.map(e => e.scope), expected, stage);
        snapshot = snapshot.map(old => replacements.find(e => e.scope === old.scope) ?? old);
      } else {
        assert(reply.routes && reply.routes.length === routes.length);
        snapshot = reply.routes;
        if (stage === "clean baseline") initial = snapshot;
      }
      if (arm === "explicit" || arm === "recheck") {
        assert(reply.receipt, stage);
        receipt = reply.receipt;
      }
      if (arm === "changes" || arm === "recheck") {
        assert(reply.recheck, stage);
        handle = reply.recheck;
      }
    }
    for (const [i, a] of corpus.archetypes.entries()) {
      const { scope, findings = [], delta } = snapshot[i]!;
      assert.equal(scope, routes[i]);
      if (corpus.broken.has(a.id)) {
        for (const bug of a.expectedBugs) assert(findings.some(f => f.code === bug), `${stage}: ${a.id} ${bug}`);
      } else assert.equal(findings.length, 0, `${stage}: clean ${a.id}`);
      if (stage === "one regression" && a.id === first.id) assert(delta?.newlyIntroduced?.length);
      if ((stage === "repaired" && a.id === first.id) || stage === "fix " + a.id) assert(delta?.fixed?.length);
    }
    // Check every finding after reconstructing the response, including routes omitted from the wire.
    const evidence = snapshot.map(entry => (entry.findings ?? []).map(({ id, code, viewport, measured }) =>
      ({ id, code, viewport, measured })));
    if (arm === "full") reference.set(stage, evidence);
    else assert.deepEqual(evidence, reference.get(stage), `${arm} ${stage} differs from full`);
  }
  try {
    await verify("clean baseline", "snapshot");
    await verify("clean repeat", "same");
    corpus.broken.add(first.id);
    await verify("one regression", [routes[0]!]);
    slowRoute = first.id;
    await verify("timeout", "timeout");
    slowRoute = undefined;
    await verify("resumed", "same");
    corpus.broken.clear();
    await verify("repaired", [routes[0]!]);
    for (const a of corpus.archetypes) corpus.broken.add(a.id);
    await verify("all seeded", routes);
    await verify("seeded repeat", "same");
    for (const [i, a] of corpus.archetypes.entries()) {
      corpus.broken.delete(a.id);
      await verify("fix " + a.id, [routes[i]!]);
    }
    assert.equal(corpus.leakedWrites, 0);
    return costs;
  } finally { await engine.close(); }
}

function totals(costs: Record<string, Costs>, fixes: boolean) {
  const selected = Object.entries(costs).filter(([stage]) => stage.startsWith("fix ") === fixes);
  return selected.reduce((sum, [, cost]) => ({
    inputAndReply: sum.inputAndReply + cost.inputAndReply, rpc: sum.rpc + cost.rpc,
  }), { inputAndReply: 0, rpc: 0 });
}

try {
  const results = new Map<Arm, Record<string, Costs>>();
  for (const arm of ["full", "explicit", "recheck", "changes"] as const) {
    const costs = await run(arm);
    results.set(arm, costs);
    console.log(JSON.stringify({ arm, originalEight: totals(costs, false), sixFixes: totals(costs, true), costs }));
  }
  const full = results.get("full")!;
  const recheck = results.get("recheck")!;
  const changes = results.get("changes")!;
  for (const stage of ["clean repeat", "seeded repeat"]) {
    for (const costs of [recheck, changes]) {
      const ratio = full[stage]!.inputAndReply / costs[stage]!.inputAndReply;
      assert(ratio >= 100, `Six-route ${stage} achieved ${ratio.toFixed(1)}x`);
    }
  }
  assert(totals(changes, false).inputAndReply < totals(recheck, false).inputAndReply);
  assert(totals(changes, true).inputAndReply < totals(recheck, true).inputAndReply);
  assert(totals(changes, true).inputAndReply * 100 <= totals(full, true).inputAndReply,
    "Six successive repairs exceeded one percent of the full input and reply tokens");
} finally { corpus.server.stop(true); }
