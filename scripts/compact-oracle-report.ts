import type { KikuOracleReport } from "../src/types.ts";

export function compact(scope: string, r: KikuOracleReport) {
  return {
    scope,
    states: r.summary.statesExplored,
    ...(r.partial && { incomplete: r.partialReasons ?? ["unspecified"] }),
    ...(r.summary.pageErrors?.length && { pageErrors: r.summary.pageErrors }),
    ...(r.summary.suppressedCount && { suppressed: r.summary.suppressedCount }),
    ...(r.violations.length && { findings: r.violations.map(v => ({
      id: v.id, code: v.code, severity: v.severity,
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
