import { escapeStyleText } from "./html-style.ts";
import type { AnalyzeReport } from "./analyze.ts";
import { emitContractCss } from "./compiler.ts";
import {
  buildComplianceCsv,
  buildReportAiFixPrompt,
  formatComplianceBadgesList,
  summarizeStandardsCompliance,
} from "./compliance.ts";
import { getThemeInitScript } from "./theme.ts";
import type {
  CompiledContract,
  KikuOracleReport,
  MultiRouteVerifyReport,
  OracleViolation,
  StaticCheckResult,
} from "./types.ts";

export interface AuditReportHtmlInput {
  readonly title?: string;
  readonly contract?: CompiledContract;
  readonly staticReport?: StaticCheckResult;
  readonly runtimeReport?: KikuOracleReport;
  readonly multiRouteReport?: MultiRouteVerifyReport;
  readonly analyzeReport?: AnalyzeReport;
  readonly screenshotsByViolationId?: Readonly<Record<string, string>>;
}

export interface AuditReportHtmlResult {
  readonly html: string;
  readonly bytes: number;
  readonly passed: boolean;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderBadge(label: string, tone: "pass" | "fail" | "warn" | "neutral"): string {
  return `<span class="badge badge-${tone}">${escapeHtml(label)}</span>`;
}

function renderVerificationBadge(passed: boolean, partial: boolean, short = false): string {
  if (!passed) return renderBadge((short ? "FAIL" : "FAILED") + (partial ? " (partial)" : ""), "fail");
  if (partial) return renderBadge("INCOMPLETE", "warn");
  return renderBadge(short ? "PASS" : "PASSED", "pass");
}

const SAFE_PNG_DATA_URL_RE = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;

function renderViolationsList(
  violations: readonly OracleViolation[],
  routePrefix?: string,
  screenshotsByViolationId?: Readonly<Record<string, string>>
): string {
  if (violations.length === 0) {
    return `<p class="muted">No runtime violations detected.</p>`;
  }
  return violations
    .map((v) => {
      const tone = v.severity === "error" ? "fail" : "warn";
      const routeBadge = routePrefix ? `${renderBadge(routePrefix, "neutral")} ` : "";
      const measured = Object.entries(v.measured)
        .map(([k, val]) => `${k}=${String(val)}`)
        .join(", ");
      const actions = v.fixHint.suggestedActions
        .map((a) => `<li>${escapeHtml(a)}</li>`)
        .join("");
      const clauseBadges = formatComplianceBadgesList(v.code)
        .map((label) => renderBadge(label, "neutral"))
        .join(" ");
      const rawPng = screenshotsByViolationId?.[v.id];
      const safePng = typeof rawPng === "string" && SAFE_PNG_DATA_URL_RE.test(rawPng) ? rawPng : null;
      const safeFileName = `kiku-evidence-${v.id.replace(/[^a-zA-Z0-9_-]/g, "") || "finding"}.png`;
      const evidenceHtml = safePng
        ? `<div class="finding-evidence">
          <canvas class="finding-canvas" role="img" aria-label="${escapeHtml(`Visual state evidence for ${v.code} on ${v.target.selector}`)}" width="640" height="400" data-png="${safePng}"></canvas>
          <div class="report-actions">
            <button type="button" class="theme-toggle" data-download-evidence="${escapeHtml(safeFileName)}">Download Evidence PNG</button>
          </div>
        </div>`
        : "";

      return `<article class="finding-item">
        <div class="finding-head">
          <div class="finding-badges">${routeBadge}${renderBadge(v.severity.toUpperCase(), tone)} ${renderBadge(v.code, "neutral")} ${renderBadge(v.viewport, "neutral")}${clauseBadges ? " " + clauseBadges : ""}</div>
          <span class="finding-meta">${escapeHtml(v.occurrences + " occurrence(s)")}</span>
        </div>
        <p class="finding-cause">${escapeHtml(v.fixHint.cause)}</p>
        <div class="finding-details">
          <div><strong>Selector:</strong> <code>${escapeHtml(v.target.selector)}</code></div>
          ${v.target.sourceHint ? `<div><strong>Source:</strong> <code>${escapeHtml(v.target.sourceHint)}</code></div>` : ""}
          ${v.statePath.length > 0 ? `<div><strong>State path:</strong> <code>${escapeHtml(v.statePath.join(" -> "))}</code></div>` : ""}
          ${measured ? `<div><strong>Measured:</strong> <code>${escapeHtml(measured)}</code></div>` : ""}
          ${v.target.textPreview ? `<div><strong>Text:</strong> <code>${escapeHtml(v.target.textPreview)}</code></div>` : ""}
          ${v.screenshotPath ? `<div><strong>Evidence file:</strong> <code>${escapeHtml(v.screenshotPath)}</code></div>` : ""}
        </div>
        ${actions ? `<ul class="finding-actions">${actions}</ul>` : ""}
        ${evidenceHtml}
      </article>`;
    })
    .join("\n");
}

/** Generate an offline, self-contained, XSS-escaped HTML audit report compatible with `KikuOracleEngine`. */
export function generateAuditReportHtml(input: AuditReportHtmlInput): AuditReportHtmlResult {
  const { contract, staticReport, runtimeReport, multiRouteReport, analyzeReport } = input;
  const themeStrategy = contract?.visual.themeSwitchStrategy === "class" ? "class" : "data-theme";
  const initScript = getThemeInitScript({ strategy: themeStrategy, defaultTheme: "light" });

  const staticErrors = staticReport
    ? staticReport.diagnostics.filter((d) => d.severity === "error").length
    : 0;
  const staticWarnings = staticReport
    ? staticReport.diagnostics.filter((d) => d.severity === "warn").length
    : 0;
  const runtimeErrors = multiRouteReport
    ? multiRouteReport.summary.totalErrors
    : (runtimeReport?.summary.errorCount ?? 0);
  const runtimeWarnings = multiRouteReport
    ? multiRouteReport.summary.totalWarnings
    : (runtimeReport?.summary.warningCount ?? 0);
  const widgetsDiscovered = multiRouteReport
    ? multiRouteReport.summary.totalWidgetsDiscovered
    : (runtimeReport?.summary.widgetsDiscovered ?? 0);
  const statesExplored = multiRouteReport
    ? multiRouteReport.routes.reduce((sum, r) => sum + r.report.summary.statesExplored, 0)
    : (runtimeReport?.summary.statesExplored ?? 0);
  const totalDurationMs =
    (staticReport?.durationMs ?? 0) +
    (multiRouteReport?.durationMs ?? runtimeReport?.durationMs ?? 0);

  const overallPassed =
    (staticReport ? staticReport.passed : true) &&
    (multiRouteReport ? multiRouteReport.summary.passed : true) &&
    (runtimeReport ? runtimeReport.summary.passed : true) &&
    (analyzeReport?.budgets ? analyzeReport.budgets.passed : true);
  const routesPartial = multiRouteReport?.partial ?? false;
  const runtimePartial = routesPartial || runtimeReport?.partial === true;

  const title = input.title ?? "kiku Audit & Verification Report";
  const targetLabel =
    multiRouteReport?.baseUrl ??
    runtimeReport?.url ??
    (staticReport ? `${staticReport.filesScanned} source file(s)` : "Project report");
  const contractHash =
    contract?.contractHash ??
    staticReport?.manifest.contractHash ??
    analyzeReport?.contractHash ??
    "default";

  const emittedCss = contract
    ? emitContractCss(contract, { backend: "kiku-native", usedUtilities: [], minify: false }).css
    : "";

  const staticHtml = staticReport
    ? `<section class="report-section">
        <div class="section-head">
          <h2>Static Contract Check</h2>
          ${renderBadge(`${staticErrors} errors / ${staticWarnings} warnings`, staticReport.passed ? "pass" : "fail")}
        </div>
        ${
          staticReport.diagnostics.length === 0
            ? `<p class="muted">All ${staticReport.filesScanned} scanned file(s) passed static contract checks.</p>`
            : staticReport.diagnostics
                .map((d) => {
                  const tone = d.severity === "error" ? "fail" : "warn";
                  const hints = (d.allowedReplacements ?? [])
                    .map(
                      (r) =>
                        `${r.token}${r.ratio !== undefined ? ` (${r.ratio.toFixed(2)}:1)` : ""}`
                    )
                    .join(", ");
                  const staticClauses = formatComplianceBadgesList(d.code)
                    .map((label) => renderBadge(label, "neutral"))
                    .join(" ");
                  return `<article class="finding-item">
                    <div class="finding-head">
                      <div class="finding-badges">${renderBadge(d.severity.toUpperCase(), tone)} ${renderBadge(d.code, "neutral")}${d.theme ? ` ${renderBadge(d.theme, "neutral")}` : ""}${staticClauses ? ` ${staticClauses}` : ""}</div>
                      <code class="finding-meta">${escapeHtml(`${d.file}:${d.line}:${d.col}`)}</code>
                    </div>
                    <p class="finding-cause">${escapeHtml(d.message)}</p>
                    ${hints ? `<div class="finding-details"><strong>Suggested replacements:</strong> <code>${escapeHtml(hints)}</code></div>` : ""}
                  </article>`;
                })
                .join("\n")
        }
      </section>`
    : "";

  const deltaHtml = runtimeReport?.delta
    ? `<section class="report-section">
        <div class="section-head">
          <h2>Regression Delta</h2>
          ${renderBadge(
            runtimeReport.delta.newlyIntroduced.length === 0 ? "NO NEW REGRESSIONS" : `${runtimeReport.delta.newlyIntroduced.length} NEWLY INTRODUCED`,
            runtimeReport.delta.newlyIntroduced.length === 0 ? "pass" : "fail"
          )}
        </div>
        <div class="delta-grid">
          <div>
            <h3>Fixed (${runtimeReport.delta.fixed.length})</h3>
            ${
              runtimeReport.delta.fixed.length === 0
                ? `<p class="muted">None</p>`
                : `<ul class="delta-list">${runtimeReport.delta.fixed.map((id) => `<li><code>${escapeHtml(id)}</code></li>`).join("")}</ul>`
            }
          </div>
          <div>
            <h3>Remaining (${runtimeReport.delta.remaining.length})</h3>
            ${
              runtimeReport.delta.remaining.length === 0
                ? `<p class="muted">None</p>`
                : `<ul class="delta-list">${runtimeReport.delta.remaining.map((id) => `<li><code>${escapeHtml(id)}</code></li>`).join("")}</ul>`
            }
          </div>
          <div>
            <h3>Newly Introduced (${runtimeReport.delta.newlyIntroduced.length})</h3>
            ${
              runtimeReport.delta.newlyIntroduced.length === 0
                ? `<p class="muted">None</p>`
                : `<ul class="delta-list">${runtimeReport.delta.newlyIntroduced.map((id) => `<li><code>${escapeHtml(id)}</code></li>`).join("")}</ul>`
            }
          </div>
        </div>
      </section>`
    : "";

  const analyzeHtml = analyzeReport
    ? `<section class="report-section">
        <div class="section-head">
          <h2>Bundle &amp; Adoption Telemetry</h2>
          ${renderBadge(`Readiness ${analyzeReport.adoption.migrationReadinessScore}/100`, "neutral")}
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Metric</th>
                <th>Value</th>
              </tr>
            </thead>
            <tbody>
              <tr><td>Role Adoption</td><td>${analyzeReport.adoption.kikuRoleElements}/${analyzeReport.adoption.totalElements} (${analyzeReport.adoption.roleAdoptionPct}%)</td></tr>
              <tr><td>Token Coverage</td><td>${analyzeReport.tokens.tokenCoveragePct}%</td></tr>
              <tr><td>CSS Size (Unminified / Minified)</td><td>${analyzeReport.css.totalBytes} B / ${analyzeReport.css.minifiedBytes} B</td></tr>
              <tr><td>Gzip Size (Minified / Tree-Shaken)</td><td>${analyzeReport.css.minifiedGzipBytes} B / ${analyzeReport.css.treeShakenGzipBytes} B</td></tr>
            </tbody>
          </table>
        </div>
      </section>`
    : "";

  let runtimeHtml = "";
  if (multiRouteReport) {
    const routeRows = multiRouteReport.routes
      .map(
        (entry) =>
          `<tr>
            <td><code>${escapeHtml(entry.route)}</code></td>
            <td>${renderVerificationBadge(entry.report.summary.passed, entry.report.partial, true)}${entry.error ? ` <span>${escapeHtml(entry.error.message)}</span>` : ""}</td>
            <td>${entry.report.summary.errorCount}</td>
            <td>${entry.report.summary.warningCount}</td>
            <td>${entry.report.summary.widgetsDiscovered}</td>
            <td>${entry.report.summary.statesExplored}</td>
          </tr>`
      )
      .join("\n");

    const allViolationsHtml = multiRouteReport.routes
      .map((entry) =>
        entry.report.violations.length > 0
          ? renderViolationsList(entry.report.violations, entry.route, input.screenshotsByViolationId)
          : ""
      )
      .filter(Boolean)
      .join("\n");

    runtimeHtml = `<section class="report-section">
      <div class="section-head">
        <h2>Multi-Route Oracle Verification (${multiRouteReport.summary.routesChecked} routes)</h2>
        ${routesPartial
          ? renderVerificationBadge(multiRouteReport.summary.passed, true)
          : renderBadge(multiRouteReport.summary.passed ? "PASSED" : `${multiRouteReport.summary.routesFailed} FAILED`, multiRouteReport.summary.passed ? "pass" : "fail")}
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Route</th><th>Status</th><th>Errors</th><th>Warnings</th><th>Widgets</th><th>States</th></tr>
          </thead>
          <tbody>${routeRows}</tbody>
        </table>
      </div>
      <div class="violations-stack">${allViolationsHtml || `<p class="muted">Zero runtime violations across all verified routes.</p>`}</div>
    </section>`;
  } else if (runtimeReport) {
    runtimeHtml = `<section class="report-section">
      <div class="section-head">
        <h2>Runtime State-Crawl Oracle</h2>
        ${runtimeReport.partial ? renderVerificationBadge(runtimeReport.summary.passed, true) + " " : ""}${renderBadge(`${runtimeErrors} errors / ${runtimeWarnings} warnings`, runtimeReport.summary.passed ? "pass" : "fail")}
      </div>
      ${renderViolationsList(runtimeReport.violations, undefined, input.screenshotsByViolationId)}
    </section>`;
  }

  const staticDiags = staticReport?.diagnostics ?? [];
  const runtimeViolationEntries = multiRouteReport
    ? multiRouteReport.routes.flatMap((entry) =>
        entry.report.violations.map((violation) => ({ violation, route: entry.route }))
      )
    : (runtimeReport?.violations ?? []).map((violation) => ({ violation }));

  const complianceRows = summarizeStandardsCompliance(
    staticDiags,
    runtimeViolationEntries,
    runtimePartial
  );
  const csvText = buildComplianceCsv(staticDiags, runtimeViolationEntries);
  const aiFixPrompt = buildReportAiFixPrompt(targetLabel, staticDiags, runtimeViolationEntries);
  const verifiedBadgeMd =
    "[![Verified by Kiku](https://kiku.sakimyto.com/badge/verified.svg)](https://kiku.sakimyto.com)";

  const complianceTableRows = complianceRows
    .map((row) => {
      const tone =
        row.status === "PASS"
          ? "pass"
          : row.status === "FAIL"
            ? "fail"
            : "warn";
      const clausesCell =
        row.violatedClauses.length > 0
          ? escapeHtml(row.violatedClauses.join(", "))
          : "0 violated clauses in probed scope";
      return `<tr>
        <td><strong>${escapeHtml(row.standard)}</strong></td>
        <td>${renderBadge(row.status, tone)}</td>
        <td>${row.errorCount} / ${row.warningCount}</td>
        <td>${clausesCell}</td>
      </tr>`;
    })
    .join("\n");

  const complianceHtml = `<section class="report-section">
      <div class="section-head">
        <h2>Standards &amp; Compliance Matrix</h2>
        ${renderVerificationBadge(overallPassed, runtimePartial)}
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Standard</th><th>Status</th><th>Errors / Warnings</th><th>Mapped Clauses</th></tr>
          </thead>
          <tbody>${complianceTableRows}</tbody>
        </table>
      </div>
      <div class="report-actions">
        <button type="button" id="kiku-copy-ai-prompt" class="theme-toggle" data-copy="${escapeHtml(aiFixPrompt)}">Copy AI Fix Prompt</button>
        <button type="button" id="kiku-download-csv" class="theme-toggle" data-csv="${escapeHtml(csvText)}">Download Compliance CSV</button>
        ${overallPassed && !runtimePartial ? `<button type="button" id="kiku-copy-verified-badge" class="theme-toggle" data-copy="${escapeHtml(verifiedBadgeMd)}">Copy Verified Badge Markdown</button>` : ""}
      </div>
    </section>`;

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; object-src 'none'; media-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none';">
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <script>${initScript}</script>
  <style>
${escapeStyleText(emittedCss)}
    :root {
      --report-canvas: var(--kiku-surface-canvas, #ffffff);
      --report-card: var(--kiku-surface-card, #f4f4f5);
      --report-ink: var(--kiku-ink-primary, #09090b);
      --report-ink-muted: var(--kiku-ink-secondary, #3f3f46);
      --report-border: var(--kiku-border-default, #d4d4d8);
      --report-accent: var(--kiku-surface-accent, #1d4ed8);
      --report-pass-bg: transparent;
      --report-pass-fg: #065f46;
      --report-fail-bg: transparent;
      --report-fail-fg: #991b1b;
      --report-warn-bg: transparent;
      --report-warn-fg: #92400e;
      --report-neutral-bg: transparent;
      --report-neutral-fg: #18181b;
    }
    [data-theme="dark"], .dark {
      --report-canvas: var(--kiku-surface-canvas, #09090b);
      --report-card: var(--kiku-surface-card, #18181b);
      --report-ink: var(--kiku-ink-primary, #fafafa);
      --report-ink-muted: var(--kiku-ink-secondary, #d4d4d8);
      --report-border: var(--kiku-border-default, #3f3f46);
      --report-accent: var(--kiku-surface-accent, #60a5fa);
      --report-pass-bg: transparent;
      --report-pass-fg: #6ee7b7;
      --report-fail-bg: transparent;
      --report-fail-fg: #fca5a5;
      --report-warn-bg: transparent;
      --report-warn-fg: #fde68a;
      --report-neutral-bg: transparent;
      --report-neutral-fg: #fafafa;
    }
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 16px;
      line-height: 1.5;
      background-color: var(--report-canvas);
      color: var(--report-ink);
    }
    main {
      max-width: 1040px;
      margin: 0 auto;
      padding: 24px 16px 48px;
      display: flex;
      flex-direction: column;
      gap: 20px;
    }
    .report-header {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: 16px;
      padding-bottom: 16px;
      border-bottom: 1px solid var(--report-border);
    }
    h1 {
      margin: 0 0 8px 0;
      font-size: 28px;
      line-height: 1.25;
      color: var(--report-ink);
    }
    h2 {
      margin: 0;
      font-size: 20px;
      line-height: 1.3;
      color: var(--report-ink);
    }
    h3 {
      margin: 0 0 8px 0;
      font-size: 16px;
      line-height: 1.4;
      color: var(--report-ink);
    }
    p {
      margin: 0;
      max-width: min(60ch, 600px);
    }
    .muted {
      color: var(--report-ink-muted);
    }
    .header-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      font-size: 14px;
      color: var(--report-ink-muted);
      overflow-wrap: anywhere;
    }
    .theme-toggle {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 44px;
      min-height: 44px;
      padding: 10px 14px;
      border: 1px solid var(--report-border);
      border-radius: 8px;
      background-color: var(--report-card);
      color: var(--report-ink);
      font-size: 14px;
      font-weight: 600;
      text-decoration: none;
      cursor: pointer;
    }
    .theme-toggle:focus-visible {
      outline: 2px solid var(--report-accent);
      outline-offset: 2px;
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 12px;
    }
    .kpi-card, .report-section {
      background-color: var(--report-card);
      border: 1px solid var(--report-border);
      border-radius: 10px;
      padding: 16px;
    }
    .kpi-label {
      font-size: 13px;
      color: var(--report-ink-muted);
    }
    .kpi-value {
      font-size: 24px;
      font-weight: 700;
      line-height: 1.25;
      margin-top: 4px;
      font-variant-numeric: tabular-nums;
      color: var(--report-ink);
    }
    .section-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 12px;
    }
    .badge {
      display: inline-block;
      padding: 2px 6px;
      border-radius: 9999px;
      border: 1px solid currentColor;
      background-color: transparent;
      font-size: 12px;
      font-weight: 600;
      line-height: 1.4;
      overflow-wrap: anywhere;
    }
    .badge-pass { background-color: var(--report-pass-bg); color: var(--report-pass-fg); }
    .badge-fail { background-color: var(--report-fail-bg); color: var(--report-fail-fg); }
    .badge-warn { background-color: var(--report-warn-bg); color: var(--report-warn-fg); }
    .badge-neutral { background-color: var(--report-neutral-bg); color: var(--report-neutral-fg); }
    .finding-item {
      padding: 12px 0;
      border-top: 1px solid var(--report-border);
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .finding-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .finding-badges {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .finding-meta {
      font-size: 13px;
      color: var(--report-ink-muted);
      overflow-wrap: anywhere;
    }
    .finding-cause {
      color: var(--report-ink);
      font-weight: 500;
      max-width: min(60ch, 600px);
      overflow-wrap: anywhere;
    }
    .finding-details {
      font-size: 14px;
      color: var(--report-ink-muted);
      display: flex;
      flex-direction: column;
      gap: 2px;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    .finding-actions, .delta-list {
      margin: 4px 0 0 18px;
      padding: 0;
      font-size: 14px;
      color: var(--report-ink-muted);
      max-width: 65ch;
      overflow-wrap: anywhere;
    }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 13px;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    .delta-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 12px;
    }
    .table-wrap {
      width: 100%;
      overflow-x: auto;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 14px;
    }
    th, td {
      padding: 8px 10px;
      text-align: left;
      border-bottom: 1px solid var(--report-border);
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    .violations-stack {
      margin-top: 12px;
    }
    .report-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      margin-top: 12px;
    }
    .finding-evidence {
      margin-top: 10px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .finding-canvas {
      display: block;
      width: 100%;
      max-width: 560px;
      height: auto;
      border: 1px solid var(--report-border);
      border-radius: 8px;
      background-color: var(--report-canvas);
    }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        transition-duration: 0ms !important;
        animation-duration: 0ms !important;
      }
    }
  </style>
</head>
<body>
  <main>
    <header class="report-header">
      <div>
        <h1>${escapeHtml(title)}</h1>
        <div class="header-meta">
          ${renderVerificationBadge(overallPassed, runtimePartial)}
          <span>Target: <code>${escapeHtml(targetLabel)}</code></span>
          <span>Contract: <code>${escapeHtml(contractHash)}</code></span>
        </div>
      </div>
      <button type="button" id="kiku-report-theme-toggle" class="theme-toggle">Toggle Theme</button>
    </header>

    <section class="kpi-grid" aria-label="Audit Summary">
      <div class="kpi-card">
        <div class="kpi-label">Static Errors / Warnings</div>
        <div class="kpi-value">${staticErrors} / ${staticWarnings}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Runtime Errors / Warnings</div>
        <div class="kpi-value">${runtimeErrors} / ${runtimeWarnings}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Widgets / States</div>
        <div class="kpi-value">${widgetsDiscovered} / ${statesExplored}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Total Duration</div>
        <div class="kpi-value">${Math.round(totalDurationMs)}ms</div>
      </div>
    </section>

    ${complianceHtml}
    ${deltaHtml}
    ${analyzeHtml}
    ${staticHtml}
    ${runtimeHtml}
  </main>
  <script>
    (function () {
      var btn = document.getElementById("kiku-report-theme-toggle");
      if (btn) {
        var root = document.documentElement;
        btn.addEventListener("click", function () {
          var isDark = root.getAttribute("data-theme") === "dark" || root.classList.contains("dark");
          var next = isDark ? "light" : "dark";
          root.classList.remove("dark");
          if (${JSON.stringify(themeStrategy)} === "class") {
            if (next === "dark") root.classList.add("dark");
            root.removeAttribute("data-theme");
          } else {
            root.setAttribute("data-theme", next);
          }
          root.style.colorScheme = next;
          try { localStorage.setItem("kiku-theme", next); } catch (_) {}
        });
      }
      var copyButtons = document.querySelectorAll("[data-copy]");
      for (var i = 0; i < copyButtons.length; i++) {
        (function (b) {
          var orig = b.textContent || "";
          b.addEventListener("click", function () {
            var text = b.getAttribute("data-copy") || "";
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(text).then(function () {
                b.textContent = "Copied!";
                setTimeout(function () { b.textContent = orig; }, 1600);
              }).catch(function () {});
            }
          });
        })(copyButtons[i]);
      }
      var csvBtn = document.getElementById("kiku-download-csv");
      if (csvBtn) {
        csvBtn.addEventListener("click", function () {
          var csv = csvBtn.getAttribute("data-csv") || "";
          var blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
          var url = URL.createObjectURL(blob);
          var a = document.createElement("a");
          a.href = url;
          a.download = "kiku-compliance-report.csv";
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
        });
      }
      var canvases = document.querySelectorAll("canvas[data-png]");
      for (var k = 0; k < canvases.length; k++) {
        (function (cv) {
          var src = cv.getAttribute("data-png") || "";
          if (src.indexOf("data:image/png;base64,") !== 0) return;
          var pic = new Image();
          pic.onload = function () {
            if (pic.naturalWidth > 0 && pic.naturalHeight > 0) {
              cv.width = pic.naturalWidth;
              cv.height = pic.naturalHeight;
              var ctx = cv.getContext("2d");
              if (ctx) ctx.drawImage(pic, 0, 0);
            }
          };
          pic.src = src;
        })(canvases[k]);
      }
      var dlButtons = document.querySelectorAll("[data-download-evidence]");
      for (var m = 0; m < dlButtons.length; m++) {
        (function (dlBtn) {
          dlBtn.addEventListener("click", function () {
            var wrap = dlBtn.closest(".finding-evidence");
            var cv = wrap ? wrap.querySelector("canvas[data-png]") : null;
            var href = cv ? (cv.getAttribute("data-png") || "") : "";
            if (href.indexOf("data:image/png;base64,") !== 0) return;
            var link = document.createElement("a");
            link.href = href;
            link.download = dlBtn.getAttribute("data-download-evidence") || "kiku-evidence.png";
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
          });
        })(dlButtons[m]);
      }
    })();
  </script>
</body>
</html>
`;

  return {
    html,
    bytes: Buffer.byteLength(html, "utf8"),
    passed: overallPassed && !runtimePartial,
  };
}
