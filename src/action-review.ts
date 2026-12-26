// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { reportChecks } from "./oracle-delta.ts";
import type { KikuOracleEngine, VerifyOptions } from "./oracle.ts";
import type { ActionReview, KikuOracleReport } from "./types.ts";
import { KIKU_VERSION } from "./version.ts";

type Check = { id: string; action: string; viewport: string; failed: boolean };
type Snapshot = { scope: string; checks: Check[] };
type Row = ActionReview["checks"][number];

const hash = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const limit = 1024 * 1024;
const schema = "kiku-actions/1";
const digest = /^[a-f0-9]{64}$/;

// Receipts contain no page text, selectors, URLs or executable steps. A checksum detects
// accidental edits. The caller must supply a trusted baseline, just like the build itself.
function load(path: string): Snapshot {
  const invalid = new Error("Invalid kiku action recording");
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > limit) throw invalid;
  let data;
  try { data = JSON.parse(readFileSync(path, "utf8")); } catch { throw invalid; }
  if (data?.schema !== schema || typeof data.scope !== "string" || !digest.test(data.scope) ||
      !Array.isArray(data.checks) || !data.checks.length || data.checksum !== hash([schema, data.scope, data.checks])) throw invalid;
  const ids = new Set<string>();
  for (const row of data.checks) {
    if (!row || typeof row.id !== "string" || !digest.test(row.id) || ids.has(row.id) ||
        typeof row.action !== "string" || !/^[a-zA-Z+ ]{1,64}$/.test(row.action) ||
        typeof row.viewport !== "string" || !/^\d{1,5}x\d{1,5}$/.test(row.viewport) ||
        typeof row.failed !== "boolean") throw invalid;
    ids.add(row.id);
  }
  return data;
}

function local(raw: string) {
  const url = new URL(raw);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    throw new Error("Action review requires a local loopback HTTP(S) URL without credentials");
  }
  return url;
}

export function prepareActionReview(url: string, beforeUrl?: string, save?: string, compare?: string) {
  if ([beforeUrl, save, compare].filter(Boolean).length !== 1) {
    throw new Error("Choose only one of --before-url, --save-actions or --compare-actions");
  }
  const route = local(url);
  if (beforeUrl) {
    const before = local(beforeUrl);
    const distinct = before.port !== route.port;
    before.port = route.port;
    if (!distinct || before.href !== route.href) throw new Error("--before-url requires the same local route on a different port");
  }
  return { route: route.href, beforeUrl, save, baseline: compare ? load(compare) : undefined };
}

function measure(report: KikuOracleReport, options: VerifyOptions, route: string) {
  const evidence = reportChecks.get(report);
  if (!evidence || report.partial || evidence.omitted.size || report.summary.pageErrors?.length ||
      report.httpStatus !== 200 || report.finalUrl !== new URL(report.url).href) return;
  const checks: Check[] = [];
  const targets = new Map<string, string>();
  for (const [key, failed] of evidence.observed) {
    if (key.startsWith("contrast:")) continue;
    const detail = evidence.actions.get(key);
    if (!detail) return;
    const { action, target, viewport, context } = detail;
    const id = hash([key, action, target, viewport, context]);
    checks.push({ id, action, viewport, failed });
    targets.set(id, target);
  }
  checks.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const scope = hash([KIKU_VERSION, route, options.targetSelector, evidence.scope, options.viewports]);
  return { scope, checks, targets };
}

function compareActions(before: Snapshot, current: NonNullable<ReturnType<typeof measure>>): ActionReview {
  if (before.scope !== current.scope) return { status: "incomplete", reason: "scope-changed", checks: [] };
  const missing: Row[] = before.checks.filter(c => !current.targets.has(c.id))
    .map(({ id, action, viewport }) => ({ id, action, viewport, outcome: "missing" }));
  if (missing.length) return { status: "incomplete", reason: "action-missing", checks: missing };
  const previous = new Map(before.checks.map(c => [c.id, c.failed]));
  const rows = current.checks.map(({ id, action, viewport, failed }): Row => {
    const wasFailing = previous.get(id);
    const outcome = wasFailing === undefined ? (failed ? "firstFailure" : "firstPass")
      : wasFailing ? (failed ? "remaining" : "fixed") : (failed ? "newlyIntroduced" : "passed");
    return { id, action, viewport, target: current.targets.get(id), outcome };
  });
  return { status: "compared", checks: rows };
}

export async function reviewActions(engine: KikuOracleEngine, options: VerifyOptions,
  request: ReturnType<typeof prepareActionReview>): Promise<KikuOracleReport> {
  const probe = (url: string) => engine.verify({ ...options, url, trackActions: true, blockMutations: "always" });
  const before = request.beforeUrl
    ? measure(await probe(request.beforeUrl), options, request.route)
    : request.baseline;
  const report = await probe(options.url);
  const current = measure(report, options, request.route);
  const review = (): ActionReview => {
    if (!current) return { status: "incomplete", reason: "current-incomplete", checks: [] };
    if (!request.save) {
      if (!before?.checks.length) return { status: "incomplete", reason: "baseline-incomplete", checks: [] };
      return compareActions(before, current);
    }
    const { scope, checks } = current;
    if (!checks.length) return { status: "incomplete", reason: "no-actions", checks: [] };
    const file = JSON.stringify({ schema, scope, checks, checksum: hash([schema, scope, checks]) }) + "\n";
    if (Buffer.byteLength(file) > limit) throw new Error("Action recording exceeds 1 MiB");
    writeFileSync(request.save, file, { flag: "wx", mode: 0o600 });
    return { status: "saved", checks: checks.map(({ id, action, viewport, failed }) => ({
      id, action, viewport, target: current.targets.get(id), outcome: failed ? "firstFailure" : "firstPass",
    })) };
  };
  const actionReview = review();
  if (actionReview.status !== "incomplete") return { ...report, actionReview };
  return { ...report, actionReview, partial: true, delta: undefined,
    partialReasons: [...(report.partialReasons ?? []), actionReview.reason!] };
}
