// SPDX-License-Identifier: MIT
import { expect, test } from "bun:test";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { encode } from "gpt-tokenizer/encoding/o200k_base";
import { assertRuntime, assertStatic, call, measure, withProject } from "../scripts/bench-audit-tokens.ts";
import { handleMcpRequest } from "../src/mcp.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { reportChecks } from "../src/oracle-delta.ts";
import type { KikuOracleReport } from "../src/types.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { runStaticCheck } from "../src/static-check.ts";
import * as reports from "../src/compact-oracle-report.ts";

const cli = join(import.meta.dir, "../src/cli.ts");

test("tools/list saves at least 30% over 24fd67d", async () => {
  const res = await handleMcpRequest(new KikuOracleEngine(), { jsonrpc: "2.0", method: "tools/list", id: 1 });
  const tokens = encode(JSON.stringify(res.result)).length;
  console.log("tools/list o200k_base", tokens);
  expect(tokens).toBeLessThanOrEqual(Math.floor(1491 * 0.7));
});

for (const name of ["kiku_check", "kiku_audit"] as const) {
  test(name + " repair loop reconstructs full decisions with smaller snapshots and patches", async () => {
    const cost = await measure(name);
    expect(cost.compact.total * 2).toBeLessThan(cost.full.total);
    expect(cost.changes.total).toBeLessThan(cost.compact.total);
    expect(cost.changes.counts[1]).toBe(1);
  }, 60000);
}

test("duplicate static sites are independent, and file counts and contract changes invalidate evidence", async () => {
  const contract = await parseContractBoundary({ contractInput: { extends: "minimal" } });
  const initial = runStaticCheck({ contract, files: [] });
  const entry = { code: "TREE_CONTRAST_FAIL" as const, severity: "warn" as const, file: "a.tsx", line: 1, col: 2,
    message: "contrast", context: { ignored: 1 }, theme: "light", measured: { ratio: 2 }, allowedReplacements: [{ token: "ink" }] };
  const report = { ...initial, diagnostics: [entry, entry] };
  const first = reports.staticChanges(report, contract);
  if (first === "same") throw Error("expected snapshot");
  const snapshot = reports.compactStatic(report);
  assertStatic(report, snapshot.diagnostics!);
  expect(reports.staticChanges({ ...report, durationMs: 99 }, contract, first.baseline)).toBe("same");
  expect(reports.staticChanges({ ...report, filesScanned: 1 }, contract, first.baseline)).not.toBe("same");
  expect(reports.staticChanges(report, { ...contract, contractHash: "changed" }, first.baseline)).not.toBe("same");
  const next = reports.staticChanges({ ...report, diagnostics: [{ ...entry, severity: "error" }] }, contract, first.baseline);
  expect(next).toMatchObject({ body: { removed: [snapshot.diagnostics![1]!.id],
    upsert: [{ id: snapshot.diagnostics![0]!.id, severity: "error" }] } });
});

test("conditional receipts are tool scoped and recheck is exclusive", async () => withProject(async url => {
  const engine = new KikuOracleEngine();
  try {
    for (const name of ["kiku_check", "kiku_audit"]) {
      const input = { target: "page.html", format: "compact", ...(name === "kiku_audit" && { url, viewports: ["1280x800"] }) };
      const { receipt } = JSON.parse(await call(engine, name, input));
      expect(receipt).toMatch(/^[\w-]{22}$/);
      expect(await call(engine, name, { ...input, ifMatch: receipt })).toBe("same");
      const { recheck } = JSON.parse(await call(engine, name, { ...input, remember: true, ifMatch: receipt }));
      expect(await call(engine, name, { recheck })).toBe("same");
      await expect(call(engine, name, { recheck, target: "." })).rejects.toThrow("only argument");
      await expect(call(engine, "kiku_verify", { recheck })).rejects.toThrow("Unknown recheck");
    }
  } finally { await engine.close(); }
}), 30000);

const unchanged = { fixed: [], remaining: [], newlyIntroduced: [] };

function auditFixture(url: string) {
  return new class extends KikuOracleEngine {
    partial = false;
    delta: KikuOracleReport["delta"] = unchanged;
    routeDelta: KikuOracleReport["delta"] = unchanged;
    override async verify() {
      return { schemaVersion: "1.0" as const, url, mode: "route" as const, durationMs: 1, partial: this.partial,
        partialReasons: this.partial ? ["budget-exhausted"] : undefined, violations: [],
        delta: this.partial ? undefined : this.delta,
        summary: { passed: true, errorCount: 0, warningCount: 0, widgetsDiscovered: 0, manifestWidgetsExpected: null,
          statesExplored: 0, suppressedCount: 0, skippedComplexBackgroundCount: 0 } };
    }
    override async verifyRoutes() {
      const report = await this.verify();
      const other = new URL("/other", url).href;
      const routes = [
        { route: "/", url, report: { ...report, delta: this.partial ? undefined : unchanged } },
        { route: "/other", url: other, report: { ...report, url: other, delta: this.partial ? undefined : this.routeDelta } },
      ];
      if (!this.partial) for (const visit of routes) {
        reportChecks.set(visit.report, { scope: visit.url, failed: [], observed: new Map(), actions: new Map(), omitted: new Set() });
      }
      return { schemaVersion: "1.0" as const, baseUrl: url, durationMs: 1, partial: this.partial, delta: report.delta, routes,
        summary: { passed: true, partial: this.partial, routesChecked: 2, routesFailed: 0, totalErrors: 0,
          totalWarnings: 0, totalWidgetsDiscovered: 0 } };
    }
    override async crawlAndVerify() { return this.verifyRoutes(); }
  }();
}

const auditModes = [{}, { routes: ["/", "/other"] }, { crawl: true }];

for (const mode of auditModes) {
  test("compact audit requires unchanged deltas for " + JSON.stringify(mode), async () => withProject(async url => {
    const engine = auditFixture(url);
    const input = { url, target: "page.html", format: "compact", ...mode };
    const first = JSON.parse(await call(engine, "kiku_audit", input));
    expect(first.receipt).toMatch(/^[\w-]{22}$/);
    const repeat = () => call(engine, "kiku_audit", { ...input, ifMatch: first.receipt });
    expect(await repeat()).toBe("same");
    const fields = ["delta"] as ("delta" | "routeDelta")[];
    if ("routes" in mode || "crawl" in mode) fields.push("routeDelta");
    for (const field of fields) {
      for (const delta of [{ fixed: ["v-2"], remaining: ["v-1"], newlyIntroduced: [] }, undefined]) {
        engine[field] = delta;
        const text = await repeat();
        expect(text).not.toBe("same");
        const reply = JSON.parse(text);
        expect(reply.receipt).toBe(first.receipt);
        expect(reply.static).toEqual(first.static);
        expect(reply.summary).toEqual(first.summary);
        expect(reply.passed).toBe(first.passed);
        const live = field === "delta" ? reply.runtime : reply.runtime.routes[1];
        expect(live.delta?.fixed).toEqual(delta?.fixed);
        if (!delta) expect(live.delta).toBeUndefined();
      }
      engine[field] = unchanged;
      expect(await repeat()).toBe("same");
    }
  }));
}

test("partial audits never acknowledge or advance a single, routes or crawl baseline", async () => withProject(async (url, edit) => {
  const engine = auditFixture(url);
  const audit = async (args: Record<string, unknown>) => JSON.parse(await call(engine, "kiku_audit", args));
  for (const mode of auditModes) {
    for (const format of ["changes", "compact"]) {
      edit(8, 0);
      const { recheck } = await audit({ url, target: "page.html", strictPolicy: true, ...mode, format, remember: format === "compact" });
      expect(recheck).toBeDefined();
      engine.partial = true;
      for (const n of [8, 0]) {
        edit(n, 0);
        const incomplete = await audit({ recheck });
        expect(incomplete.incomplete).toBeDefined();
        expect(incomplete.passed).toBe(false);
        expect(incomplete.receipt).toBeUndefined();
        expect(incomplete.recheck).toBeUndefined();
      }
      engine.partial = false;
      const repaired = await audit({ recheck });
      expect(repaired.passed).toBe(true);
      if (format === "changes") {
        expect(repaired.base).toBe(recheck);
        expect(repaired.static.removed).toHaveLength(8);
        expect(repaired.runtime).toBeUndefined();
      }
      expect(await call(engine, "kiku_audit", { recheck: repaired.recheck })).toBe("same");
    }
  }
}));

test("audit changes replace only the changed route and replay older handles independently", async () => withProject(async (url, edit) => {
  const engine = new KikuOracleEngine();
  const audit = async (args: Record<string, unknown>) => JSON.parse(await call(engine, "kiku_audit", args));
  try {
    const args = { url, target: "page.html", routes: ["/", "/stable"], viewports: ["1280x800"], budgetMs: 6000, format: "changes" };
    const first = await audit(args);
    expect(first.runtime.routes).toHaveLength(2);
    edit(8, 7);
    const changed = await audit({ recheck: first.recheck });
    expect(changed.static).toBeUndefined();
    expect(changed.summary.runtimeErrors).toBe(7);
    expect(changed.runtime.changedRoutes.map((r: { scope: string }) => r.scope)).toEqual(["/"]);
    expect(changed.runtime.changedRoutes[0].findings).toHaveLength(7);
    edit(8, 8);
    expect(await call(engine, "kiku_audit", { recheck: first.recheck })).toBe("same");
    expect((await audit({ recheck: changed.recheck })).runtime.changedRoutes[0].findings).toHaveLength(8);
  } finally { await engine.close(); }
}), 30000);

test("CLI compact preserves clean, invalid and incomplete exits on routes", async () => withProject(async (url, edit) => {
  edit(0, 0);
  writeFileSync("page.html", "<main>Ready</main>");
  for (const cmd of ["verify", "audit"]) {
    const args = cmd === "audit" ? [cmd, "page.html", "--url", url] : [cmd, url];
    for (const [format, route, expected] of [["compact", "/stable", 0], ["invalid", "/stable", 2], ["compact", "/slow", 3]] as const) {
      const proc = Bun.spawn([process.execPath, cli, ...args, "--format=" + format, "--routes=" + route,
        "--viewports=1280x800", "--budget=" + (expected === 3 ? 50 : 6000)], { stdout: "pipe", stderr: "pipe" });
      const [code, out, err] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      expect(code, err || out.slice(0, 600)).toBe(expected);
      if (expected === 2) {
        expect(err).toContain("--format");
        continue;
      }
      const view = JSON.parse(out);
      expect(view.passed).toBe(expected === 0);
      const runtime = view.runtime ?? view;
      expect(runtime.routes[0].scope).toBe(route);
      if (expected === 3) expect(runtime.incomplete.length).toBeGreaterThan(0);
    }
  }
}), 30000);

for (const cmd of ["check", "verify", "audit"]) {
  test("CLI " + cmd + " compact halves multi-finding JSON without changing exit status", async () => withProject(async url => {
    async function run(format: string) {
      const proc = Bun.spawn([process.execPath, cli, cmd, ...(cmd === "verify" ? [url] : ["page.html", "--strict-policy"]),
        ...(cmd === "audit" ? ["--url", url] : []), ...(cmd === "check" ? [] : ["--viewports=1280x800", "--budget=6000"]),
        "--format", format], { stdout: "pipe", stderr: "pipe" });
      const [code, out, err] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      expect(code).toBe(1);
      expect(err).toBe("");
      return out.trim();
    }
    const original = await run("json"), compact = await run("compact");
    console.log(cmd, "o200k_base", encode(original).length, encode(compact).length);
    expect(compact).not.toContain("\n");
    expect(encode(compact).length * 2).toBeLessThanOrEqual(encode(original).length);
    const full = JSON.parse(original), view = JSON.parse(compact);
    if (cmd !== "verify") assertStatic(full.static ?? full, (view.static ?? view).diagnostics);
    if (cmd !== "check") assertRuntime(full.runtime ?? full, (view.runtime ?? view).findings);
  }), 30000);
}

test("stdio bounds bytes before newline, drains once, ignores notifications and flushes EOF", async () => {
  const ping = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });
  const limit = 16 * 1024 * 1024;
  const proc = Bun.spawn([process.execPath, cli, "mcp"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  const reader = proc.stdout.getReader();
  const error = new Response(proc.stderr).text();
  const timeout = setTimeout(() => proc.kill(), 15000);
  try {
    proc.stdin.write("é".repeat(limit / 2 + 1));
    await proc.stdin.flush();
    let output = "";
    while (!output.includes("\n")) {
      const chunk = await reader.read();
      if (chunk.done) throw Error("missing error before newline");
      output += Buffer.from(chunk.value).toString();
    }
    const oversized = JSON.parse(output);
    expect(oversized.error.code).toBe(-32600);
    expect(oversized.error.message).toMatch(/maximum.*(frame|request)/i);
    const rest = (async () => {
      let result = "";
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) return result;
        result += Buffer.from(chunk.value).toString();
      }
    })();
    const next = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" });
    proc.stdin.write(ping + "\n" + ping.padEnd(limit) + "\n" + next + "\n" + " ".repeat(limit + 1) + "\n");
    proc.stdin.write('{"jsonrpc":"2.0","method":"ping"}\n' + ping);
    await proc.stdin.end();
    expect(await proc.exited).toBe(0);
    expect(await error).toBe("");
    const frames = (await rest).trim().split("\n").map(s => JSON.parse(s));
    expect(frames.map(f => f.error?.code ?? f.id)).toEqual([1, 2, -32600, 1]);
  } finally {
    clearTimeout(timeout);
    if (proc.exitCode === null) proc.kill();
  }
}, 20000);
