import { compact, compactStatic } from "./compact-oracle-report.ts";
import { getSarifComplianceTags } from "./compliance.ts";
import type { KikuOracleReport, MultiRouteVerifyReport, StaticCheckResult } from "./types.ts";
import { KIKU_VERSION } from "./version.ts";

export type OutputFormat = "json" | "pretty" | "sarif" | "compact";

export function formatStaticCompact(report: StaticCheckResult): string {
  return JSON.stringify(compactStatic(report));
}

function oracleView(report: KikuOracleReport, scope?: string) {
  return { ...compact(scope, report), passed: report.summary.passed && !report.partial,
    errors: report.summary.errorCount, warnings: report.summary.warningCount,
    ...(report.actionReview && { actionReview: report.actionReview }) };
}

function multiRouteView(report: MultiRouteVerifyReport) {
  return { ...report.summary, passed: report.summary.passed && !report.partial,
    ...(report.partial && { incomplete: report.partialReasons ?? ["unspecified"] }),
    routes: report.routes.map(r => ({ ...oracleView(r.report, r.route), ...(r.error && { error: r.error.message }) })),
    ...(report.delta && { delta: report.delta }) };
}

export function formatOracleCompact(report: KikuOracleReport): string {
  return JSON.stringify(oracleView(report));
}

export function formatMultiRouteCompact(report: MultiRouteVerifyReport): string {
  return JSON.stringify(multiRouteView(report));
}

export function formatAuditCompact(check: StaticCheckResult, report: KikuOracleReport | MultiRouteVerifyReport): string {
  const runtime = "routes" in report ? multiRouteView(report) : oracleView(report);
  return JSON.stringify({ passed: check.passed && runtime.passed, static: compactStatic(check), runtime });
}

function encodeSegments(segments: readonly string[]): string {
  return segments.map(encodeURIComponent).join("/");
}

function artifactUri(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  // Build RFC 8089 file:// URIs explicitly so Node 20 (which lacks pathToFileURL's
  // `{ windows }` option) produces identical URIs for Windows drive/UNC paths on every OS.
  if (/^[a-z]:[\\/]/i.test(path)) {
    const drive = path.slice(0, 2);
    const rest = path.slice(3).replaceAll("\\", "/").split("/");
    return `file:///${drive}/${encodeSegments(rest)}`;
  }
  if (/^[\\/]{2}[^\\/]/.test(path)) {
    const parts = path.replace(/^[\\/]{2}/, "").replaceAll("\\", "/").split("/");
    const host = parts[0] ?? "";
    const rest = parts.slice(1);
    return `file://${host.toLowerCase()}/${encodeSegments(rest)}`;
  }
  if (path.startsWith("/")) {
    return `file:///${encodeSegments(path.slice(1).split("/"))}`;
  }
  return encodeSegments(path.replaceAll("\\", "/").split("/"));
}

export function formatStaticPretty(result: StaticCheckResult): string {
  const lines: string[] = [];
  for (const d of result.diagnostics) {
    const loc = `${d.file}:${d.line}:${d.col}`;
    const themeSuffix = d.theme ? ` [${d.theme}]` : "";
    lines.push(`${loc} [${d.severity}] ${d.code}${themeSuffix}: ${d.message}`);
    if (d.allowedReplacements && d.allowedReplacements.length > 0) {
      const tokens = d.allowedReplacements.map((r) => r.token).join(", ");
      lines.push(`  replace with: ${tokens}`);
    }
  }
  const errs = result.diagnostics.filter((d) => d.severity === "error").length;
  const warns = result.diagnostics.filter((d) => d.severity === "warn").length;
  lines.push(
    `kiku check: ${result.passed ? "PASSED" : "FAILED"} (${errs} errors, ${warns} warnings, ${result.filesScanned} files, ${result.durationMs}ms)`
  );
  return lines.join("\n");
}

export function formatStaticSarif(result: StaticCheckResult, version = KIKU_VERSION): string {
  const rulesMap = new Map<
    string,
    { id: string; shortDescription: { text: string }; properties?: { tags: string[] } }
  >();
  for (const d of result.diagnostics) {
    if (!rulesMap.has(d.code)) {
      const tags = getSarifComplianceTags(d.code);
      rulesMap.set(d.code, {
        id: d.code,
        shortDescription: { text: `kiku static invariant: ${d.code}` },
        ...(tags.length > 0 ? { properties: { tags } } : {}),
      });
    }
  }

  const sarif = {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "kiku",
            version,
            informationUri: "https://github.com/sakimyto/kiku",
            rules: Array.from(rulesMap.values()),
          },
        },
        results: result.diagnostics.map((d) => ({
          ruleId: d.code,
          level: d.severity === "error" ? "error" : "warning",
          message: { text: d.message },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: artifactUri(d.file) },
                region: {
                  startLine: Math.max(1, d.line),
                  startColumn: Math.max(1, d.col),
                },
              },
            },
          ],
        })),
      },
    ],
  };

  return JSON.stringify(sarif, null, 2);
}

function verificationStatus(passed: boolean, partial: boolean, short = false): string {
  if (partial && passed) return "INCOMPLETE";
  const failure = short ? "FAIL" : "FAILED";
  if (!passed) return partial ? failure + " (partial)" : failure;
  return short ? "PASS" : "PASSED";
}

function navigationLine(report: KikuOracleReport): string[] {
  const fields = [
    report.httpStatus !== undefined && `HTTP ${report.httpStatus}`,
    report.finalUrl,
    report.partialReasons?.join(", "),
    report.summary.skippedTouchModalCount && `touch scroll skipped (${report.summary.skippedTouchModalCount})`,
  ].filter(Boolean);
  return [...(fields.length ? [fields.join(" · ")] : []), ...(report.summary.pageErrors ?? []).map(message => `Page error: ${message}`)];
}

export function formatOraclePretty(report: KikuOracleReport): string {
  const lines = navigationLine(report);
  if (report.actionReview) {
    lines.push("Keyboard checks " + report.actionReview.status);
    for (const row of report.actionReview.checks) {
      lines.push(`  ${row.outcome} · ${row.action} · ${row.viewport} · ${row.target ?? row.id.slice(0, 12)}`);
    }
  }
  for (const v of report.violations) {
    const src = v.target.sourceHint ?? v.target.selector;
    lines.push(
      `[${v.severity}] ${v.code} (${v.viewport} | ${v.statePath.join(" > ")}) at ${src}: ${v.fixHint.cause}`
    );
    if (v.fixHint.suggestedActions.length > 0) {
      lines.push(`  fix: ${v.fixHint.suggestedActions.join("; ")}`);
    }
  }
  if (report.rootCauses && report.rootCauses.length > 0) {
    lines.push("Root causes (fix once to clear repeated findings):");
    for (const group of report.rootCauses) {
      const sample = group.affectedSelectors.length > 0 ? ` (e.g. ${group.affectedSelectors.join(", ")})` : "";
      lines.push(`  [${group.severity}] ${group.code} x${group.count} — ${group.sharedTarget}${sample}`);
      lines.push(`    fix: ${group.suggestedAction}`);
    }
  }
  lines.push(
    `kiku verify: ${verificationStatus(report.summary.passed, report.partial)} (${report.summary.errorCount} errors, ${report.summary.warningCount} warnings, ${report.summary.widgetsDiscovered} widgets, ${report.durationMs}ms)`
  );
  return lines.join("\n");
}

function parseSourceHint(
  sourceHint: string | null,
  fallbackUrl: string
): { uri: string; startLine: number } {
  if (!sourceHint) return { uri: fallbackUrl, startLine: 1 };
  const idx = sourceHint.lastIndexOf(":");
  if (idx > 0) {
    const maybeLine = Number(sourceHint.slice(idx + 1));
    if (Number.isFinite(maybeLine) && maybeLine >= 1) {
      return { uri: sourceHint.slice(0, idx), startLine: maybeLine };
    }
  }
  return { uri: sourceHint, startLine: 1 };
}

export function formatOracleSarif(report: KikuOracleReport, version = KIKU_VERSION): string {
  const rulesMap = new Map<
    string,
    { id: string; shortDescription: { text: string }; properties?: { tags: string[] } }
  >();
  for (const v of report.violations) {
    if (!rulesMap.has(v.code)) {
      const tags = getSarifComplianceTags(v.code);
      rulesMap.set(v.code, {
        id: v.code,
        shortDescription: { text: `${v.invariantId} (${v.code})` },
        ...(tags.length > 0 ? { properties: { tags } } : {}),
      });
    }
  }

  const sarif = {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        ...((report.actionReview || report.partial || report.httpStatus !== undefined || report.finalUrl ||
          report.summary.skippedTouchModalCount || report.deviceProfile) && {
          properties: {
            actionReview: report.actionReview, pageErrors: report.summary.pageErrors, partial: report.partial,
            partialReasons: report.partialReasons, httpStatus: report.httpStatus, finalUrl: report.finalUrl,
            ...(report.summary.skippedTouchModalCount ? { skippedTouchModalCount: report.summary.skippedTouchModalCount } : {}),
            ...(report.deviceProfile ? { deviceProfile: report.deviceProfile } : {}),
          },
        }),
        tool: {
          driver: {
            name: "kiku-oracle",
            version,
            informationUri: "https://github.com/sakimyto/kiku",
            rules: Array.from(rulesMap.values()),
          },
        },
        results: report.violations.map((v) => {
          const loc = parseSourceHint(v.target.sourceHint, report.url);
          return {
            ruleId: v.code,
            level: v.severity === "error" ? "error" : "warning",
            message: {
              text: `${v.fixHint.cause} [${v.viewport} | ${v.statePath.join(" > ")}]`,
            },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: artifactUri(loc.uri) },
                  region: {
                    startLine: loc.startLine,
                    startColumn: 1,
                  },
                },
              },
            ],
          };
        }),
      },
    ],
  };

  return JSON.stringify(sarif, null, 2);
}

export function formatMultiRoutePretty(report: MultiRouteVerifyReport): string {
  const lines: string[] = [];
  for (const entry of report.routes) {
    lines.push(
      `[${verificationStatus(entry.report.summary.passed, entry.report.partial, true)}] ${entry.route} (${entry.url}) — ${entry.report.summary.errorCount} errors, ${entry.report.summary.warningCount} warnings, ${entry.report.summary.widgetsDiscovered} widgets`
    );
    for (const line of navigationLine(entry.report)) lines.push(`  ${line}`);
    if (entry.error) lines.push(`  Navigation failed: ${entry.error.message}`);
    for (const v of entry.report.violations) {
      const src = v.target.sourceHint ?? v.target.selector;
      lines.push(
        `  [${v.severity}] ${v.code} (${v.viewport} | ${v.statePath.join(" > ")}) at ${src}: ${v.fixHint.cause}`
      );
    }
  }
  lines.push(
    `kiku verify --routes: ${verificationStatus(report.summary.passed, report.partial)} (${report.summary.routesChecked} routes, ${report.summary.routesFailed} failed, ${report.summary.totalErrors} errors, ${report.summary.totalWarnings} warnings, ${report.durationMs}ms)`
  );
  return lines.join("\n");
}

export function formatMultiRouteSarif(
  report: MultiRouteVerifyReport,
  version = KIKU_VERSION
): string {
  const rulesMap = new Map<
    string,
    { id: string; shortDescription: { text: string }; properties?: { tags: string[] } }
  >();
  const results: Array<Record<string, unknown>> = [];

  for (const entry of report.routes) {
    for (const v of entry.report.violations) {
      if (!rulesMap.has(v.code)) {
        const tags = getSarifComplianceTags(v.code);
        rulesMap.set(v.code, {
          id: v.code,
          shortDescription: { text: `${v.invariantId} (${v.code})` },
          ...(tags.length > 0 ? { properties: { tags } } : {}),
        });
      }
      const loc = parseSourceHint(v.target.sourceHint, entry.url);
      results.push({
        ruleId: v.code,
        level: v.severity === "error" ? "error" : "warning",
        message: {
          text: `[${entry.route}] ${v.fixHint.cause} [${v.viewport} | ${v.statePath.join(" > ")}]`,
        },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri: artifactUri(loc.uri) },
              region: {
                startLine: loc.startLine,
                startColumn: 1,
              },
            },
          },
        ],
        properties: {
          route: entry.route,
          url: entry.url,
          viewport: v.viewport,
        },
      });
    }
  }

  const partialRoutes = report.routes.filter(r => r.report.partial).map(r => r.route);
  const documents = report.routes.filter(({ report }) => report.httpStatus !== undefined || report.finalUrl)
    .map(({ route, report }) => ({ route, pageErrors: report.summary.pageErrors, httpStatus: report.httpStatus, finalUrl: report.finalUrl, partialReasons: report.partialReasons }));
  const routeErrors = report.routes.flatMap(({ route, error }) => error ? [{ route, ...error }] : []);
  const sarif = {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        ...((report.partial || documents.length) ? { properties: { ...(report.partial && { partial: true, partialRoutes }), ...(documents.length && { documents }), ...(routeErrors.length && { routeErrors }) } } : {}),
        tool: {
          driver: {
            name: "kiku-oracle",
            version,
            informationUri: "https://github.com/sakimyto/kiku",
            rules: Array.from(rulesMap.values()),
          },
        },
        results,
      },
    ],
  };

  return JSON.stringify(sarif, null, 2);
}
