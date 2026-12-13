// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { encode } from "gpt-tokenizer/encoding/o200k_base";
import { handleMcpRequest } from "../src/mcp.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import type { KikuOracleReport } from "../src/types.ts";

// A focus-triggered toolbar covers only the controls still marked as broken.
// Unchanged findings should not need another trip through the model's context.
let broken = 0, visits = 0;
const buttons = 8;
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
  if (new URL(req.url).pathname !== "/cart") return new Response(null, { status: 404 });
  visits++;
  return new Response(`<!doctype html><html lang="en"><title>Cart</title>
    <style>body{margin:0;color:black;background:white}main{display:flex;gap:8px;padding:12px}
    button{width:112px;height:44px;background:white;color:black}button:focus-visible{outline:3px solid navy}
    body:has(.broken:focus) header{position:fixed;inset:0 0 auto;height:72px;background:navy;z-index:4}</style>
    <main>${Array.from({ length: buttons }, (_, i) =>
      `<button class="${i < broken ? "broken" : ""}" id="buy${i}">Order ${i}</button>`).join("")}</main><header id="toolbar"></header></html>`,
    { headers: { "content-type": "text/html", "cache-control": "no-store" } });
} });

type Finding = { id: string; code: string; target: string; measured: Record<string, string | number> };
type Reply = {
  recheck?: string; base?: string; incomplete?: string[]; errors?: number; findings?: Finding[]; upsert?: Finding[]; removed?: string[];
};
const options = { url: new URL("/cart", server.url).href, viewports: ["1280x800"], budgetMs: 6000, blockMutations: "always" };
const tokens = (v: unknown) => encode(JSON.stringify(v)).length;
const sequence = [buttons, buttons, ...Array.from({ length: buttons }, (_, i) => buttons - i - 1), 0, 1];
const reference: Finding[][] = [];
async function measure(format: "full" | "compact" | "changes") {
  const engine = new KikuOracleEngine();
  const state = new Map<string, Finding>();
  const costs: { argsAndText: number; rpc: number; ms: number }[] = [];
  let recheck: string | undefined;
  try {
    for (const [i, count] of sequence.entries()) {
      broken = count;
      const args: Record<string, unknown> = recheck ? { recheck }
        : format === "full" ? options : { ...options, format, ...(format === "compact" && { remember: true }) };
      const req = { id: i, jsonrpc: "2.0" as const, method: "tools/call", params: { name: "kiku_verify", arguments: args } };
      const before = visits;
      const start = performance.now();
      const res = await handleMcpRequest(engine, req);
      const ms = Math.round(performance.now() - start);
      assert.ok(visits > before, "Every call must load the app");
      const output = res.result as { content: { text: string }[]; isError?: boolean };
      const text = output.content[0]!.text;
      assert.ok(!output.isError, text);
      if (format === "full") {
        const report: KikuOracleReport = JSON.parse(text);
        assert.ok(!report.partial);
        assert.equal(report.summary.errorCount, count);
        reference.push(report.violations.map(v => {
          assert.equal(v.code, "FOCUS_OBSCURED");
          assert.equal(v.measured.obscuredBy, "#toolbar");
          return { id: v.id, code: v.code, target: v.target.selector, measured: v.measured };
        }));
        assert.deepEqual(reference[i]!.map(f => f.target).sort(), Array.from({ length: count }, (_, j) => "#buy" + j));
      } else {
        if (text === "same") {
          assert.equal(count, sequence[i - 1]);
        } else {
          const reply: Reply = JSON.parse(text);
          assert.ok(reply.recheck && !reply.incomplete, text);
          if (format === "changes" && recheck) {
            assert.equal(reply.base, recheck);
            assert.equal(reply.errors, count);
            assert.equal(reply.findings, undefined);
            for (const id of reply.removed ?? []) assert.ok(state.delete(id));
          } else state.clear();
          for (const { id, code, target, measured } of reply.findings ?? reply.upsert ?? []) {
            state.set(id, { id, code, target, measured });
          }
          recheck = reply.recheck;
        }
        assert.deepEqual(state, new Map(reference[i]!.map(v => [v.id, v])));
      }
      costs.push({ argsAndText: tokens(args) + encode(text).length, rpc: tokens(req) + tokens(res), ms });
    }
  } finally { await engine.close(); }
  const sum = (from: number, to: number) => costs.slice(from, to).reduce((a, x) =>
    ({ argsAndText: a.argsAndText + x.argsAndText, rpc: a.rpc + x.rpc, ms: a.ms + x.ms }), { argsAndText: 0, rpc: 0, ms: 0 });
  return { initial: sum(0, 1), unchangedBroken: sum(1, 2), repairs: sum(2, buttons + 2), total: sum(0, costs.length) };
}
try {
  const full = await measure("full");
  const compact = await measure("compact");
  const changes = await measure("changes");
  console.log(JSON.stringify({ sequence, full, compact, changes }, null, 2));
  assert.ok(changes.unchangedBroken.argsAndText * 100 <= full.unchangedBroken.argsAndText);
  assert.ok(changes.repairs.argsAndText * 5 <= compact.repairs.argsAndText);
  assert.ok(changes.total.argsAndText < compact.total.argsAndText);
  assert.ok(changes.repairs.rpc < compact.repairs.rpc);
} finally { server.stop(true); }
