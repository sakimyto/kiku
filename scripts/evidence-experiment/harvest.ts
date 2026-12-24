// SPDX-License-Identifier: MIT
import { appendFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { KikuOracleEngine } from "../../src/oracle.ts";
// Preload for `bun test`: saves each page the oracle tests verify, with the findings the current engine gave it.
const out = process.env.HARVEST_OUT!;
const orig = KikuOracleEngine.prototype.verify;
KikuOracleEngine.prototype.verify = async function (this: any, options: any, replay?: any) {
  let html = null,
    status = 0,
    type = "";
  try {
    const r = await fetch(options.url, {
      redirect: "manual",
      signal: AbortSignal.timeout(1500),
      headers: { "x-harvest": "1" },
    });
    status = r.status;
    type = r.headers.get("content-type") ?? "";
    if (type.includes("html") || type === "") html = await r.text();
  } catch {}
  const t = performance.now();
  const report: any = await orig.call(this, options, replay);
  const { contract, ...rest } = options;
  const engine = options.browser ?? this.defaultEngine;
  const file = new Error().stack?.match(/tests\/[\w.-]+\.ts:\d+/)?.[0] ?? "";
  appendFileSync(
    out,
    JSON.stringify({
      file,
      engine,
      status,
      type,
      html,
      id: html && createHash("sha256").update(html).digest("hex").slice(0, 12),
      options: rest,
      hasContract: !!contract,
      ms: Math.round(performance.now() - t),
      partial: !!report.partial,
      partialReason: report.partialReason,
      states: report.summary.statesExplored,
      widgets: report.summary.widgetsDiscovered,
      violations: report.violations.map((v: any) => ({
        code: v.code,
        severity: v.severity,
        sel: v.target?.selector,
        vp: v.viewport,
        measured: v.measured,
      })),
    }) + "\n",
  );
  return report;
} as any;
