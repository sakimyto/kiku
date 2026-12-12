import { createHash } from "node:crypto";
import { incompleteRecheck, reportChecks, violationDelta } from "./oracle-delta.ts";
import type { CompiledContract, KikuOracleReport, MultiRouteVerifyReport } from "./types.ts";

export function compact(scope: string | undefined, r: KikuOracleReport) {
  return {
    scope,
    states: r.summary.statesExplored,
    ...(r.httpStatus !== undefined && r.httpStatus !== 200 && { httpStatus: r.httpStatus }),
    ...(r.finalUrl && r.finalUrl !== r.url && { finalUrl: r.finalUrl }),
    ...(r.summary.manifestWidgetsExpected !== null && { expectedWidgets: r.summary.manifestWidgetsExpected }),
    ...(r.summary.widgetsDiscovered !== r.summary.statesExplored && { widgets: r.summary.widgetsDiscovered }),
    ...(r.summary.skippedComplexBackgroundCount && { skippedComplexBackgrounds: r.summary.skippedComplexBackgroundCount }),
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
  return { ...rest, coverage, focusObserved: maxFocusReturnMs !== undefined };
}

function comparable(r: KikuOracleReport) {
  return !r.partial && !r.partialReasons?.length && !r.summary.pageErrors?.length && (r.httpStatus ?? 200) < 400;
}

function unchangedDelta(delta: KikuOracleReport["delta"]) {
  return delta !== undefined && delta.fixed.length === 0 && delta.newlyIntroduced.length === 0;
}

export type RouteBaseline = {
  scope: string;
  routes: { digest: string; ids: string[]; failed?: readonly string[] }[];
  initialClean?: readonly string[];
};

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("base64url").slice(0, 22);
}

// Route evidence is immutable per handle. Other visits can update the engine's URL-based delta.
export function routeChanges(report: MultiRouteVerifyReport, contract: CompiledContract, previous?: RouteBaseline) {
  const { routes, summary } = report;
  const complete = !report.partial && !report.partialReasons?.length && !summary.partial && routes.length > 0 &&
    routes.every(entry => !entry.error && comparable(entry.report));
  const baseline: RouteBaseline | undefined = complete ? {
    scope: digest([contract, contract.theme && [...contract.theme.tokens], contract.theme?.variants && [...contract.theme.variants],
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

export function compactVerification(
  report: KikuOracleReport | MultiRouteVerifyReport, args: Record<string, unknown>, contract: CompiledContract,
) {
  const { format, ifMatch, remember, ...inputs } = args;
  const request = Object.keys(inputs).sort().map(key => [key, inputs[key]]);
  const multi = "routes" in report;
  const complete = multi
    ? !report.partial && report.routes.length > 0 && report.routes.every(r => !r.error && comparable(r.report))
    : comparable(report);
  let receipt: string | undefined;
  if (complete) {
    const snapshot = multi
      ? [report.baseUrl, report.summary, report.routes.map(r => [r.route, r.url, evidence(r.report)])]
      : evidence(report);
    receipt = digest(["compact-v1", request, contract, snapshot]);
    if (receipt === ifMatch && unchangedDelta(report.delta) &&
        (!multi || report.routes.every(r => unchangedDelta(r.report.delta)))) return "same";
  }
  const body = multi ? {
    ...report.summary,
    ...(report.partial && { incomplete: report.partialReasons ?? ["unspecified"] }),
    routes: report.routes.map(r => ({ ...snapshotReply(r.route, r.report), ...(r.error && { error: r.error.message }) })),
    ...(report.delta && { delta: report.delta }),
  } : snapshotReply(undefined, report);
  return { ...body, ...(receipt && { receipt }) };
}
