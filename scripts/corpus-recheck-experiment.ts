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
type Arm = "full" | "explicit" | "recheck";
type Compact = { recheck?: string; receipt?: string; incomplete?: string[]; routes: {
  scope: string; incomplete?: string[]; findings?: { id: string; code: ViolationCode }[];
  delta?: { fixed?: string[]; newlyIntroduced?: string[] | "all" };
}[] };
async function run(arm: Arm) {
  const engine = new KikuOracleEngine();
  const costs: Record<string, Costs> = {};
  let id = 0, receipt: string | undefined, handle: string | undefined;
  const first = corpus.archetypes[0]!;
  corpus.broken.clear();
  async function verify(stage: string, expectSame = false, timeout = false) {
    const args = arm === "recheck" && handle ? { recheck: handle }
      : { ...options, ...(arm !== "full" && { format: "compact", ...(arm === "recheck" && { remember: true }), ...(receipt && { ifMatch: receipt }) }) };
    const req = { id: ++id, jsonrpc: "2.0" as const, method: "tools/call", params: { name: "kiku_verify", arguments: args } };
    const visits = new Map(corpus.visits);
    const res = await handleMcpRequest(engine, req, contract);
    const output = res.result as { isError?: boolean; content: { text: string }[] };
    const text = output.content[0]!.text;
    assert(!output.isError, text);
    costs[stage] = { inputAndReply: tokens(args) + encode(text).length, rpc: tokens(req) + tokens(res) };
    for (const a of corpus.archetypes) assert((corpus.visits.get(a.id) ?? 0) > (visits.get(a.id) ?? 0), `Skipped ${a.id}`);
    if (text === "same") {
      assert(expectSame && !timeout && receipt, stage);
      return;
    }
    if (expectSame && arm !== "full") throw new Error(`${arm} ${stage}: expected same, received a snapshot (partial=${JSON.parse(text).partial})`);
    const parsed = JSON.parse(text);
    if (timeout) {
      assert(parsed.partial || parsed.incomplete?.length, "Timeout must be reported");
      assert.equal(parsed.recheck, undefined);
      assert.equal(parsed.receipt, undefined);
      const partialRoutes = arm === "full"
        ? (parsed as MultiRouteVerifyReport).routes.filter(e => e.report.partial).map(e => e.route)
        : (parsed as Compact).routes.filter(e => e.incomplete?.length).map(e => e.scope);
      assert.deepEqual(partialRoutes, [routes[0]], "Only the delayed route should be incomplete");
      assert.equal(parsed.delta, undefined);
      return;
    }
    assert(!parsed.partial && !parsed.incomplete, `${stage}: ${JSON.stringify(parsed.incomplete ?? parsed.partialReasons)}`);
    const full = parsed as MultiRouteVerifyReport, compact = parsed as Compact;
    if (arm !== "full") {
      assert(compact.receipt, stage);
      receipt = compact.receipt;
      if (arm === "recheck") { assert(compact.recheck); handle = compact.recheck; }
    }
    assert.equal(parsed.routes.length, routes.length);
    for (const [i, a] of corpus.archetypes.entries()) {
      const entry = full.routes[i]!, short = compact.routes[i]!;
      assert.equal(arm === "full" ? entry.route : short.scope, routes[i]);
      const findings = arm === "full" ? entry.report.violations : short.findings ?? [];
      const delta = arm === "full" ? entry.report.delta : short.delta;
      if (corpus.broken.has(a.id)) {
        for (const bug of a.expectedBugs) assert(findings.some(f => f.code === bug), `${stage}: ${a.id} ${bug}`);
      } else assert.equal(findings.length, 0, `${stage}: clean ${a.id}`);
      if (stage === "one regression" && a.id === first.id) assert(delta?.newlyIntroduced?.length);
      if (stage === "repaired" && a.id === first.id) assert(delta?.fixed?.length);
    }
  }
  try {
    await verify("clean baseline");
    await verify("clean repeat", true);
    corpus.broken.add(first.id);
    await verify("one regression");
    slowRoute = first.id;
    await verify("timeout", false, true);
    slowRoute = undefined;
    await verify("resumed", true);
    corpus.broken.clear();
    await verify("repaired");
    for (const a of corpus.archetypes) corpus.broken.add(a.id);
    await verify("all seeded");
    await verify("seeded repeat", true);
    assert.equal(corpus.leakedWrites, 0);
    return costs;
  } finally { await engine.close(); }
}

try {
  const full = await run("full");
  console.log(JSON.stringify({ full }));
  const explicit = await run("explicit");
  console.log(JSON.stringify({ explicit }));
  const recheck = await run("recheck");
  console.log(JSON.stringify({ recheck }));
  for (const stage of ["clean repeat", "seeded repeat"]) {
    const ratio = full[stage]!.inputAndReply / recheck[stage]!.inputAndReply;
    assert(ratio >= 100, `Six-route ${stage} achieved ${ratio.toFixed(1)}x`);
  }
} finally { corpus.server.stop(true); }
