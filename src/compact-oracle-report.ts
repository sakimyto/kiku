import { createHash } from "node:crypto";
import { incompleteRecheck, reportChecks, violationDelta } from "./oracle-delta.ts";
import type { CompiledContract, KikuOracleReport, MultiRouteVerifyReport, StaticCheckResult } from "./types.ts";

export function compact(scope: string | undefined, r: KikuOracleReport) {
  return {
    scope,
    states: r.summary.statesExplored,
    ...(r.httpStatus !== undefined && r.httpStatus !== 200 && { httpStatus: r.httpStatus }),
    ...(r.finalUrl && r.finalUrl !== r.url && { finalUrl: r.finalUrl }),
    ...(r.summary.manifestWidgetsExpected !== null && { expectedWidgets: r.summary.manifestWidgetsExpected }),
    ...(r.summary.widgetsDiscovered !== r.summary.statesExplored && { widgets: r.summary.widgetsDiscovered }),
    ...(r.summary.skippedComplexBackgroundCount && { skippedComplexBackgrounds: r.summary.skippedComplexBackgroundCount }),
    ...(r.summary.skippedTouchModalCount && { skippedTouchModals: r.summary.skippedTouchModalCount }),
    ...(r.partial && { incomplete: r.partialReasons ?? ["unspecified"] }),
    ...(r.summary.pageErrors?.length && { pageErrors: r.summary.pageErrors }),
    ...(r.summary.suppressedCount && { suppressed: r.summary.suppressedCount }),
    ...(r.violations.length && { findings: r.violations.map(v => ({
      id: v.id, code: v.code, severity: v.severity, viewport: v.viewport,
      ...(v.occurrences > 1 && { occurrences: v.occurrences }),
      target: v.target.selector.startsWith("[data-kiku-wid=") && v.target.sourceHint && v.target.textPreview
        ? v.target.textPreview : v.target.selector,
      steps: v.statePath.map(step => step === `click(${v.target.selector})` ? "click" : step),
      measured: v.measured, source: v.target.sourceHint,
      ...(v.fixHint.contrast && { fix: v.fixHint.contrast }),
    })) }),
    ...(r.delta && { delta: {
      ...(r.delta.fixed.length && { fixed: r.delta.fixed }),
      ...(r.delta.remaining.length && { remaining: r.delta.remaining }),
      ...(r.delta.newlyIntroduced.length && { newlyIntroduced: r.delta.newlyIntroduced }),
    } }),
  };
}

// "all" refers to every ID in this snapshot's findings, in report order.
function snapshotReply(scope: string | undefined, r: KikuOracleReport) {
  const view = compact(scope, r);
  if (!view.delta || !r.violations.length) return view;
  const all = (ids: readonly string[] | undefined) => ids?.length === r.violations.length &&
    ids.every((id, i) => id === r.violations[i]!.id);
  return { ...view, delta: { ...view.delta,
    ...(all(view.delta.remaining) && { remaining: "all" }),
    ...(all(view.delta.newlyIntroduced) && { newlyIntroduced: "all" }),
  } };
}

// Compare all reported decision evidence, including detail available through inspect_violation.
// Duration and successful focus latency fluctuate between runs. Their numeric values belong to the full report.
function evidence(r: KikuOracleReport) {
  const { durationMs, delta, summary, ...rest } = r;
  const { maxFocusReturnMs, ...coverage } = summary;
  const checks = reportChecks.get(r);
  // Passing contrast witnesses are collected only on demand. They must not
  // change a receipt when the same page is read again without a prior failure.
  const observed = checks && [...checks.observed]
    .filter(([key, failed]) => failed || !key.startsWith("contrast:"))
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return { ...rest, coverage, focusObserved: maxFocusReturnMs !== undefined,
    checks: checks && [checks.scope, observed, [...checks.omitted].sort()] };
}

// Map entries are invisible to JSON.stringify. Include them in every form of comparison.
function contractIdentity(contract: CompiledContract) {
  return [contract, contract.theme && [...contract.theme.tokens], contract.theme?.variants && [...contract.theme.variants]];
}

function comparable(r: KikuOracleReport) {
  // httpStatus describes the primary viewport only.
  return !r.partial && !r.partialReasons?.length && !r.summary.pageErrors?.length &&
    (r.httpStatus ?? 200) < 400 && !r.violations.some(v => v.code === "HTTP_STATUS_ERROR");
}

function unchangedDelta(delta: KikuOracleReport["delta"]) {
  return delta !== undefined && delta.fixed.length === 0 && delta.newlyIntroduced.length === 0;
}

// Receipts cover current evidence, but a fresh delta can still carry repairs or regressions.
export function matchesVerificationReceipt(
  report: KikuOracleReport | MultiRouteVerifyReport, receipt: string | undefined, ifMatch: unknown,
) {
  return !!receipt && receipt === ifMatch && unchangedDelta(report.delta) &&
    (!("routes" in report) || report.routes.every(r => unchangedDelta(r.report.delta)));
}

export type RouteBaseline = {
  scope: string;
  routes: { digest: string; ids: string[]; failed?: readonly string[] }[];
  initialClean?: readonly string[];
};

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("base64url").slice(0, 22);
}

export function compactStatic(report: StaticCheckResult) {
  const occurrences = new Map<string, number>();
  let errors = 0;
  const diagnostics = report.diagnostics.map(d => {
    if (d.severity === "error") errors++;
    // Escape literal separators in paths, themes and messages before hashing the site.
    const site = [d.code, d.file, d.line, d.col, d.theme ?? "", d.message]
      .map(field => String(field).replaceAll("%", "%25").replaceAll("|", "%7C")).join("|");
    const key = createHash("sha256").update(site).digest("base64url").slice(0, 22);
    const index = occurrences.get(key) ?? 0;
    occurrences.set(key, index + 1);
    return {
      id: index ? key + "." + index : key, code: d.code, severity: d.severity,
      loc: `${d.file}:${d.line}:${d.col}`, ...(d.theme && { theme: d.theme }), msg: d.message,
      ...(d.measured && { measured: d.measured }),
      ...(d.allowedReplacements?.length && { fix: d.allowedReplacements }),
    };
  });
  return { passed: report.passed, files: report.filesScanned, errors, warnings: diagnostics.length - errors,
    ...(diagnostics.length && { diagnostics }) };
}

export type StaticBaseline = {
  scope: string;
  decision: string;
  files: number;
  diagnostics: Map<string, string>;
};

function staticDecision(report: StaticCheckResult, scope: string) {
  return digest([scope, report.passed, report.filesScanned, report.diagnostics]);
}

export function staticChanges(report: StaticCheckResult, contract: CompiledContract, previous?: StaticBaseline) {
  const scope = digest(contractIdentity(contract));
  const decision = staticDecision(report, scope);
  if (previous?.decision === decision) return "same";
  const body = compactStatic(report);
  const { passed, files, errors, warnings, diagnostics = [] } = body;
  const hashes = new Map(diagnostics.map((d, i) => [d.id, digest(report.diagnostics[i])]));
  const baseline: StaticBaseline = { scope, decision, files, diagnostics: hashes };
  if (previous?.scope !== scope) return { baseline, body };
  const removed = [...previous.diagnostics.keys()].filter(id => !hashes.has(id));
  const upsert = diagnostics.filter(d => previous.diagnostics.get(d.id) !== hashes.get(d.id));
  return { baseline, body: { passed, errors, warnings, ...(previous.files !== files && { files }),
    ...(removed.length && { removed }), ...(upsert.length && { upsert }) } };
}

export function staticReceipt(report: StaticCheckResult, contract: CompiledContract,
  args: Record<string, unknown>, runtimeReceipt?: string) {
  const { format, ifMatch, remember, ...inputs } = args;
  const request = Object.keys(inputs).sort().map(key => [key, inputs[key]]);
  return digest(["static-v1", request, staticDecision(report, digest(contractIdentity(contract))), runtimeReceipt]);
}

// Route evidence is immutable per handle. Other visits can update the engine's URL-based delta.
export function routeChanges(report: MultiRouteVerifyReport, contract: CompiledContract, previous?: RouteBaseline) {
  const { routes, summary } = report;
  const complete = !report.partial && !report.partialReasons?.length && !summary.partial && routes.length > 0 &&
    routes.every(entry => !entry.error && comparable(entry.report));
  const baseline: RouteBaseline | undefined = complete ? {
    scope: digest([contractIdentity(contract),
      report.baseUrl, routes.map(entry => [entry.route, entry.url, reportChecks.get(entry.report)?.scope])]),
    routes: routes.map(entry => ({
      digest: digest(evidence(entry.report)),
      ids: entry.report.violations.map(v => v.id),
      failed: reportChecks.get(entry.report)?.failed,
    })),
  } : undefined;

  if (baseline && previous?.scope === baseline.scope && new Set(routes.map(entry => entry.route)).size === routes.length) {
    // The engine's most recent baseline can differ from this handle's.
    for (const [i, entry] of routes.entries()) {
      const checks = reportChecks.get(entry.report);
      if (!checks) continue;
      const before = previous.routes[i]!;
      const reason = incompleteRecheck(before.failed, checks.observed) ??
        (before.ids.some(id => checks.omitted.has(id)) ? "delta-truncated" : undefined);
      if (reason) return { baseline: undefined, body: { ...summary, passed: false, partial: true, incomplete: [reason] } };
    }
    baseline.initialClean = previous.initialClean;
    const changed = baseline.routes.flatMap((next, i) => next.digest === previous.routes[i]!.digest ? [] : [i]);
    if (!changed.length) return "same";
    // Only the original, shared snapshot is a valid restore target across retries and branches.
    const clean = previous.initialClean;
    if (clean && changed.every(i => previous.routes[i]!.ids.length && baseline.routes[i]!.digest === clean[i])) {
      const body = {
        restored: changed, errors: summary.totalErrors,
        ...(summary.totalWarnings > 0 && { warnings: summary.totalWarnings }),
      };
      return { baseline, body };
    }
    const changedRoutes = changed.map(i => {
      const entry = routes[i]!;
      const delta = violationDelta(previous.routes[i]!.ids, baseline.routes[i]!.ids);
      return snapshotReply(entry.route, { ...entry.report, delta });
    });
    return { baseline, body: { ...summary, changedRoutes } };
  }

  if (baseline && summary.passed && !summary.totalWarnings && baseline.routes.every(r => !r.ids.length)) {
    baseline.initialClean = baseline.routes.map(r => r.digest);
  }
  return {
    baseline,
    body: {
      ...summary,
      ...(!complete && { passed: false, partial: true, incomplete: report.partialReasons ?? ["unverified-route"] }),
      routes: routes.map(entry => ({
        ...snapshotReply(entry.route, { ...entry.report, delta: undefined }),
        ...(entry.error && { error: entry.error.message }),
      })),
    },
  };
}

export function verificationReceipt(
  report: KikuOracleReport | MultiRouteVerifyReport, args: Record<string, unknown>, contract: CompiledContract,
) {
  const { format, ifMatch, remember, ...inputs } = args;
  const request = Object.keys(inputs).sort().map(key => [key, inputs[key]]);
  const multi = "routes" in report;
  const complete = multi
    ? !report.partial && !report.partialReasons?.length && !report.summary.partial && report.routes.length > 0 && report.routes.every(r => !r.error && comparable(r.report))
    : comparable(report);
  if (!complete) return undefined;
  const snapshot = multi
    ? [report.baseUrl, report.summary, report.routes.map(r => [r.route, r.url, evidence(r.report)])]
    : evidence(report);
  return digest(["compact-v2", request, contractIdentity(contract), snapshot]);
}

export function verificationView(report: KikuOracleReport | MultiRouteVerifyReport) {
  return "routes" in report ? {
    ...report.summary,
    ...(report.partial && { incomplete: report.partialReasons ?? ["unspecified"] }),
    routes: report.routes.map(r => ({ ...snapshotReply(r.route, r.report), ...(r.error && { error: r.error.message }) })),
    ...(report.delta && { delta: report.delta }),
  } : snapshotReply(undefined, report);
}

export function compactVerification(
  report: KikuOracleReport | MultiRouteVerifyReport, args: Record<string, unknown>, contract: CompiledContract,
) {
  const receipt = verificationReceipt(report, args, contract);
  if (matchesVerificationReceipt(report, receipt, args.ifMatch)) return "same";
  return { ...verificationView(report), ...(receipt && { receipt }) };
}

// Keep hashes rather than DOM content or reports in the session's bounded handle cache.
export type FindingBaseline = {
  scope: string;
  decision: string;
  findings: Map<string, { hash: string; contrast: boolean }>;
  skipped: number;
  suppressed: number;
  failed?: readonly string[];
};

export function findingChanges(report: KikuOracleReport, contract: CompiledContract, previous?: FindingBaseline) {
  const checks = reportChecks.get(report);
  const reasons = new Set(report.partialReasons);
  if (!comparable(report) && !reasons.size) reasons.add("unverified-page");
  if (checks?.omitted.size) reasons.add("delta-truncated");
  const findings: FindingBaseline["findings"] = new Map();
  for (const violation of report.violations) {
    if (findings.has(violation.id)) reasons.add("duplicate-finding");
    findings.set(violation.id, { hash: digest(violation), contrast: violation.code === "COMPUTED_CONTRAST_FAIL" });
  }
  const scope = digest([contractIdentity(contract), report.url, report.finalUrl, report.mode, checks?.scope]);
  if (previous?.failed && !checks && !reasons.size) reasons.add("missing-evidence");
  if (previous && previous.scope === scope && checks) {
    const missing = incompleteRecheck(previous.failed, checks.observed);
    if (missing) reasons.add(missing);
  }
  const { skippedComplexBackgroundCount: skipped, suppressedCount: suppressed, maxFocusReturnMs } = report.summary;
  const removed = previous?.scope === scope ? [...previous.findings.keys()].filter(id => !findings.has(id)) : [];
  // A new exclusion can hide the very result that disappeared. Only aggregate
  // skip counts are available, so request a retry instead of guessing the target.
  if (previous && removed.length && (suppressed > previous.suppressed ||
      (skipped > previous.skipped && removed.some(id => previous.findings.get(id)?.contrast)))) {
    reasons.add("coverage-reduced");
  }
  const counts = { errors: report.summary.errorCount, warnings: report.summary.warningCount,
    ...(maxFocusReturnMs !== undefined && { focusObserved: true }) };
  const view = (violations = report.violations) => compact(undefined, { ...report, violations, delta: undefined });
  if (reasons.size) return {
    baseline: undefined,
    body: { ...view([]), ...counts, passed: false, partial: true, incomplete: [...reasons].sort() },
  };

  const baseline: FindingBaseline = {
    scope, findings, skipped, suppressed, decision: digest(evidence(report)),
    failed: checks?.failed,
  };
  if (!previous || previous.scope !== scope) {
    const snapshot = view();
    return { baseline, body: { ...snapshot, ...counts, findings: snapshot.findings ?? [] } };
  }
  if (previous.decision === baseline.decision) return "same";

  // The latest visit to the URL may belong to a different branch of the repair.
  // Only the requested handle decides which entries to replace or remove.
  const changed = report.violations.filter(v => previous.findings.get(v.id)?.hash !== findings.get(v.id)!.hash);
  const { findings: upsert, ...metadata } = view(changed);
  return { baseline, body: { ...metadata, ...counts, ...(removed.length && { removed }), ...(upsert && { upsert }) } };
}
