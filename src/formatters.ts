import type { KikuOracleReport, MultiRouteVerifyReport, StaticCheckResult } from "./types.ts";

export type OutputFormat = "json" | "pretty" | "sarif";

function buildSarif(
  name: string,
  version: string,
  rules: ReadonlyArray<{ id: string; shortDescription: { text: string } }>,
  results: ReadonlyArray<Record<string, unknown>>
): string {
  return JSON.stringify({
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [{
      tool: { driver: { name, version, informationUri: "https://github.com/sakimyto/kiku", rules } },
      results,
    }],
  }, null, 2);
}

const sarifLoc = (uri: string, startLine: number, startColumn = 1) => [{
  physicalLocation: {
    artifactLocation: { uri },
    region: { startLine: Math.max(1, startLine), startColumn: Math.max(1, startColumn) },
  },
}];

function parseSourceHint(sourceHint: string | null, fallbackUrl: string): { uri: string; startLine: number } {
  if (!sourceHint) return { uri: fallbackUrl, startLine: 1 };
  const idx = sourceHint.lastIndexOf(":");
  if (idx > 0) {
    const line = Number(sourceHint.slice(idx + 1));
    if (Number.isFinite(line) && line >= 1) return { uri: sourceHint.slice(0, idx), startLine: line };
  }
  return { uri: sourceHint, startLine: 1 };
}

export function formatStaticPretty(result: StaticCheckResult): string {
  const lines: string[] = [];
  for (const d of result.diagnostics) {
    lines.push(`${d.file}:${d.line}:${d.col} [${d.severity}] ${d.code}${d.theme ? ` [${d.theme}]` : ""}: ${d.message}`);
    if (d.allowedReplacements?.length) lines.push(`  replace with: ${d.allowedReplacements.map((r) => r.token).join(", ")}`);
  }
  const errs = result.diagnostics.filter((d) => d.severity === "error").length;
  const warns = result.diagnostics.filter((d) => d.severity === "warn").length;
  lines.push(`kiku check: ${result.passed ? "PASSED" : "FAILED"} (${errs} errors, ${warns} warnings, ${result.filesScanned} files, ${result.durationMs}ms)`);
  return lines.join("\n");
}

export function formatStaticSarif(result: StaticCheckResult, version = "0.2.0"): string {
  const rules = new Map<string, { id: string; shortDescription: { text: string } }>();
  for (const d of result.diagnostics) {
    if (!rules.has(d.code)) rules.set(d.code, { id: d.code, shortDescription: { text: `kiku static invariant: ${d.code}` } });
  }
  return buildSarif("kiku", version, Array.from(rules.values()), result.diagnostics.map((d) => ({
    ruleId: d.code,
    level: d.severity === "error" ? "error" : "warning",
    message: { text: d.message },
    locations: sarifLoc(d.file, d.line, d.col),
  })));
}

export function formatOraclePretty(report: KikuOracleReport): string {
  const lines: string[] = [];
  for (const v of report.violations) {
    lines.push(`[${v.severity}] ${v.code} (${v.viewport} | ${v.statePath.join(" > ")}) at ${v.target.sourceHint ?? v.target.selector}: ${v.fixHint.cause}`);
    if (v.fixHint.suggestedActions.length > 0) lines.push(`  fix: ${v.fixHint.suggestedActions.join("; ")}`);
  }
  lines.push(`kiku verify: ${report.summary.passed ? "PASSED" : "FAILED"} (${report.summary.errorCount} errors, ${report.summary.warningCount} warnings, ${report.summary.widgetsDiscovered} widgets, ${report.durationMs}ms)`);
  return lines.join("\n");
}

export function formatOracleSarif(report: KikuOracleReport, version = "0.2.0"): string {
  const rules = new Map<string, { id: string; shortDescription: { text: string } }>();
  for (const v of report.violations) {
    if (!rules.has(v.code)) rules.set(v.code, { id: v.code, shortDescription: { text: `${v.invariantId} (${v.code})` } });
  }
  return buildSarif("kiku-oracle", version, Array.from(rules.values()), report.violations.map((v) => {
    const loc = parseSourceHint(v.target.sourceHint, report.url);
    return {
      ruleId: v.code,
      level: v.severity === "error" ? "error" : "warning",
      message: { text: `${v.fixHint.cause} [${v.viewport} | ${v.statePath.join(" > ")}]` },
      locations: sarifLoc(loc.uri, loc.startLine),
    };
  }));
}

export function formatMultiRoutePretty(report: MultiRouteVerifyReport): string {
  const lines: string[] = [];
  for (const entry of report.routes) {
    const s = entry.report.summary;
    lines.push(`[${s.passed ? "PASS" : "FAIL"}] ${entry.route} (${entry.url}) — ${s.errorCount} errors, ${s.warningCount} warnings, ${s.widgetsDiscovered} widgets`);
    for (const v of entry.report.violations) {
      lines.push(`  [${v.severity}] ${v.code} (${v.viewport} | ${v.statePath.join(" > ")}) at ${v.target.sourceHint ?? v.target.selector}: ${v.fixHint.cause}`);
    }
  }
  const s = report.summary;
  lines.push(`kiku verify --routes: ${s.passed ? "PASSED" : "FAILED"} (${s.routesChecked} routes, ${s.routesFailed} failed, ${s.totalErrors} errors, ${s.totalWarnings} warnings, ${report.durationMs}ms)`);
  return lines.join("\n");
}

export function formatMultiRouteSarif(report: MultiRouteVerifyReport, version = "1.1.0"): string {
  const rules = new Map<string, { id: string; shortDescription: { text: string } }>();
  const results: Array<Record<string, unknown>> = [];
  for (const entry of report.routes) {
    for (const v of entry.report.violations) {
      if (!rules.has(v.code)) rules.set(v.code, { id: v.code, shortDescription: { text: `${v.invariantId} (${v.code})` } });
      const loc = parseSourceHint(v.target.sourceHint, entry.url);
      results.push({
        ruleId: v.code,
        level: v.severity === "error" ? "error" : "warning",
        message: { text: `[${entry.route}] ${v.fixHint.cause} [${v.viewport} | ${v.statePath.join(" > ")}]` },
        locations: sarifLoc(loc.uri, loc.startLine),
        properties: { route: entry.route, url: entry.url, viewport: v.viewport },
      });
    }
  }
  return buildSarif("kiku-oracle", version, Array.from(rules.values()), results);
}
