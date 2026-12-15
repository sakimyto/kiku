// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encode } from "gpt-tokenizer/encoding/o200k_base";
import { handleMcpRequest } from "../src/mcp.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import type { KikuOracleReport, StaticCheckResult } from "../src/types.ts";

const source = (count:number) => Array.from({length:8}, (_,i) =>
  `<button class="focus-visible:outline disabled:opacity-50 ${i<count?"":"hover:underline"}" id="item${i}">Item ${i}</button>`).join("\n");
const page = (count:number) => `<!doctype html><html lang="en"><title>Items</title>
  <style>body{margin:0;background:white;color:black}main{display:flex;gap:8px;padding:12px}
  button{width:112px;height:44px;background:white;color:black}button:focus-visible{outline:3px solid navy}
  body:has(.broken:focus) header{position:fixed;inset:0 0 auto;height:72px;background:navy;z-index:4}</style>
  <main>${Array.from({length:8},(_,i)=>`<button class="${i<count?"broken":""}" id="buy${i}">Order ${i}</button>`).join("")}</main><header id="toolbar"></header></html>`;

export async function withProject<T>(run: (url: string, edit: (files: number, live: number) => void) => Promise<T>) {
  const cwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "kiku-cost-"));
  let live = 8;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/slow") await Bun.sleep(350);
    return new Response(page(path === "/" ? live : 0), { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } });
  } });
  try {
    process.chdir(dir);
    const edit = (files: number, count: number) => {
      writeFileSync("page.html", source(files));
      live = count;
    };
    edit(8, 8);
    return await run(server.url.href, edit);
  } finally {
    process.chdir(cwd);
    await server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function call(engine: KikuOracleEngine, name: string, args: Record<string, unknown>) {
  const res = await handleMcpRequest(engine, { jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name, arguments: args } });
  const result = res.result as { isError?: boolean; content: { text: string }[] };
  const text = result.content[0]!.text;
  assert.ok(!result.isError, text);
  return text;
}

type Entry = { id: string };
type View = { diagnostics?: Entry[]; findings?: Entry[]; removed?: string[]; upsert?: Entry[] };

// An independent client. Only a snapshot clears the map. A patch replaces entries by ID.
function apply(state: Map<string, Entry>, view: View, snapshot: boolean) {
  if (snapshot) state.clear();
  for (const id of view.removed ?? []) assert.ok(state.delete(id));
  for (const item of view.diagnostics ?? view.findings ?? view.upsert ?? []) {
    assert.ok(item.id);
    state.set(item.id, item);
  }
}

export function assertStatic(report: StaticCheckResult, diagnostics: Entry[]) {
  const expected = report.diagnostics.map(d => ({
    code: d.code, severity: d.severity, loc: `${d.file}:${d.line}:${d.col}`,
    ...(d.theme && { theme: d.theme }), msg: d.message,
    ...(d.measured && { measured: d.measured }),
    ...(d.allowedReplacements?.length && { fix: d.allowedReplacements }),
  }));
  assert.equal(new Set(diagnostics.map(d => d.id)).size, expected.length);
  const actual = diagnostics.map(({ id, ...data }) => data);
  // Patches are keyed by ID, so insertion order may differ.
  const byKey = (a: object, b: object) => JSON.stringify(a).localeCompare(JSON.stringify(b));
  assert.deepEqual(actual.sort(byKey), expected.sort(byKey));
}

export function assertRuntime(report: KikuOracleReport, findings: Entry[]) {
  assert.equal(findings.length, report.violations.length);
  assert.deepEqual(new Map(findings.map(f => [f.id, f])), new Map(report.violations.map(v => [v.id, {
    id: v.id, code: v.code, severity: v.severity, viewport: v.viewport, target: v.target.selector,
    steps: v.statePath.map(s => s === `click(${v.target.selector})` ? "click" : s),
    measured: v.measured, ...(v.target.sourceHint !== undefined && { source: v.target.sourceHint }),
    ...(v.occurrences > 1 && { occurrences: v.occurrences }),
  }])));
}

const sequence = [[8, 8], [8, 8], [7, 8], [7, 7], [0, 0], [0, 0], [1, 1]] as const;

export async function measure(name: "kiku_check" | "kiku_audit") {
  return withProject(async (url, edit) => {
    const audit = name === "kiku_audit";
    const input = { target: "page.html", strictPolicy: true, ...(audit && { url, viewports: ["1280x800"], budgetMs: 6000 }) };
    const reference: { static: StaticCheckResult; runtime: KikuOracleReport; summary: unknown; passed: boolean }[] = [];
    async function loop(format: "full" | "compact" | "changes") {
      const engine = new KikuOracleEngine();
      const diagnostics = new Map<string, Entry>(), findings = new Map<string, Entry>();
      const counts: number[] = [];
      let recheck: string | undefined;
      try {
        for (const [i, [files, live]] of sequence.entries()) {
          edit(files, live);
          const args = recheck ? { recheck } : format === "full" ? input : { ...input, format, ...(format === "compact" && { remember: true }) };
          const text = await call(engine, name, args);
          counts.push(encode(text).length);
          if (format === "full") {
            const result = JSON.parse(text);
            const ref = audit ? result : { static: result, passed: result.passed };
            assert.equal(ref.static.diagnostics.length, files);
            if (audit) {
              assert.equal(ref.runtime.partial, false);
              assert.equal(ref.runtime.violations.length, live);
              assert.ok(ref.runtime.violations.every((v: KikuOracleReport["violations"][number]) => v.code === "FOCUS_OBSCURED"));
            }
            reference.push(ref);
            continue;
          }
          const ref = reference[i]!;
          const last = sequence[i - 1];
          const staticChanged = last?.[0] !== files, runtimeChanged = audit && last?.[1] !== live;
          assert.equal(text === "same", !staticChanged && !runtimeChanged);
          if (text !== "same") {
            const body = JSON.parse(text);
            assert.ok(body.recheck && !body.incomplete);
            assert.equal(body.passed, ref.passed);
            if (audit) assert.deepEqual(body.summary, ref.summary);
            const snapshot = format === "compact" || !recheck;
            if (format === "compact") assert.match(body.receipt, /^[\w-]{22}$/);
            if (!snapshot) {
              assert.equal(body.base, recheck);
              if (audit) {
                assert.equal(!!body.static, staticChanged);
                assert.equal(!!body.runtime, runtimeChanged);
              }
            }
            const check = audit ? body.static : body;
            if (check) {
              assert.equal(check.passed, ref.static.passed);
              assert.equal(check.errors, files);
              assert.equal(check.warnings, 0);
              if (snapshot) assert.equal(check.files, ref.static.filesScanned);
              apply(diagnostics, check, snapshot);
            }
            if (body.runtime) {
              assert.equal(body.runtime.states, ref.runtime.summary.statesExplored);
              apply(findings, body.runtime, snapshot);
            }
            recheck = body.recheck;
          }
          assertStatic(ref.static, [...diagnostics.values()]);
          if (audit) assertRuntime(ref.runtime, [...findings.values()]);
        }
        return { counts, total: counts.reduce((a, b) => a + b, 0) };
      } finally { await engine.close(); }
    }
    const full = await loop("full"), compact = await loop("compact"), changes = await loop("changes");
    assert.ok(changes.total < compact.total && compact.total < full.total);
    return { full, compact, changes };
  });
}

if (import.meta.main) {
  for (const name of ["kiku_check", "kiku_audit"] as const) {
    console.log(JSON.stringify({ name, sequence, encoding: "o200k_base", ...await measure(name) }));
  }
}
