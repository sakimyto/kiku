import type { AnalyzeReport } from "./analyze.ts";
import { emitContractCss } from "./compiler.ts";
import { getThemeInitScript } from "./theme.ts";
import type { CompiledContract, KikuOracleReport, MultiRouteVerifyReport, OracleViolation, StaticCheckResult } from "./types.ts";

export interface AuditReportHtmlInput {
  readonly title?: string;
  readonly contract?: CompiledContract;
  readonly staticReport?: StaticCheckResult;
  readonly runtimeReport?: KikuOracleReport;
  readonly multiRouteReport?: MultiRouteVerifyReport;
  readonly analyzeReport?: AnalyzeReport;
}

export interface AuditReportHtmlResult {
  readonly html: string;
  readonly bytes: number;
  readonly passed: boolean;
}

const esc = (v: string): string =>
  v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const badge = (label: string, tone: "pass" | "fail" | "warn" | "neutral"): string =>
  `<span class="badge badge-${tone}">${esc(label)}</span>`;

function renderViolationsList(violations: readonly OracleViolation[], routePrefix?: string): string {
  if (violations.length === 0) return `<p class="muted">No runtime violations detected.</p>`;
  return violations.map((v) => {
    const tone = v.severity === "error" ? "fail" : "warn";
    const measured = Object.entries(v.measured).map(([k, val]) => `${k}=${String(val)}`).join(", ");
    const actions = v.fixHint.suggestedActions.map((a) => `<li>${esc(a)}</li>`).join("");
    return `<article class="finding-item"><div class="finding-head"><div class="finding-badges">${routePrefix ? `${badge(routePrefix, "neutral")} ` : ""}${badge(v.severity.toUpperCase(), tone)} ${badge(v.code, "neutral")} ${badge(v.viewport, "neutral")}</div><span class="finding-meta">${esc(v.occurrences + " occurrence(s)")}</span></div><p class="finding-cause">${esc(v.fixHint.cause)}</p><div class="finding-details"><div><strong>Selector:</strong> <code>${esc(v.target.selector)}</code></div>${v.target.sourceHint ? `<div><strong>Source:</strong> <code>${esc(v.target.sourceHint)}</code></div>` : ""}${v.statePath.length ? `<div><strong>State path:</strong> <code>${esc(v.statePath.join(" -> "))}</code></div>` : ""}${measured ? `<div><strong>Measured:</strong> <code>${esc(measured)}</code></div>` : ""}${v.target.textPreview ? `<div><strong>Text:</strong> <code>${esc(v.target.textPreview)}</code></div>` : ""}</div>${actions ? `<ul class="finding-actions">${actions}</ul>` : ""}</article>`;
  }).join("\n");
}

const REPORT_CSS = `
:root{--report-canvas:var(--kiku-surface-canvas,#fff);--report-card:var(--kiku-surface-card,#f4f4f5);--report-ink:var(--kiku-ink-primary,#09090b);--report-ink-muted:var(--kiku-ink-secondary,#3f3f46);--report-border:var(--kiku-border-default,#d4d4d8);--report-accent:var(--kiku-surface-accent,#1d4ed8);--report-pass-fg:#065f46;--report-fail-fg:#991b1b;--report-warn-fg:#92400e;--report-neutral-fg:#18181b}
[data-theme="dark"],.dark{--report-canvas:var(--kiku-surface-canvas,#09090b);--report-card:var(--kiku-surface-card,#18181b);--report-ink:var(--kiku-ink-primary,#fafafa);--report-ink-muted:var(--kiku-ink-secondary,#d4d4d8);--report-border:var(--kiku-border-default,#3f3f46);--report-accent:var(--kiku-surface-accent,#60a5fa);--report-pass-fg:#6ee7b7;--report-fail-fg:#fca5a5;--report-warn-fg:#fde68a;--report-neutral-fg:#fafafa}
*,*::before,*::after{box-sizing:border-box}
body{margin:0;font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-size:16px;line-height:1.5;background-color:var(--report-canvas);color:var(--report-ink)}
main{max-width:1040px;margin:0 auto;padding:24px 16px 48px;display:flex;flex-direction:column;gap:20px}
.report-header{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:16px;padding-bottom:16px;border-bottom:1px solid var(--report-border)}
h1{margin:0 0 8px;font-size:28px;line-height:1.25;color:var(--report-ink)}
h2{margin:0;font-size:20px;line-height:1.3;color:var(--report-ink)}
h3{margin:0 0 8px;font-size:16px;line-height:1.4;color:var(--report-ink)}
p{margin:0;max-width:min(60ch,600px)}
.muted{color:var(--report-ink-muted)}
.header-meta{display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:14px;color:var(--report-ink-muted);overflow-wrap:anywhere}
.theme-toggle{min-width:44px;min-height:44px;padding:10px 14px;border:1px solid var(--report-border);border-radius:8px;background-color:var(--report-card);color:var(--report-ink);font-size:14px;font-weight:600;cursor:pointer}
.theme-toggle:focus-visible{outline:2px solid var(--report-accent);outline-offset:2px}
.kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
.kpi-card,.report-section{background-color:var(--report-card);border:1px solid var(--report-border);border-radius:10px;padding:16px}
.kpi-label{font-size:13px;color:var(--report-ink-muted)}
.kpi-value{font-size:24px;font-weight:700;line-height:1.25;margin-top:4px;font-variant-numeric:tabular-nums;color:var(--report-ink)}
.section-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px}
.badge{display:inline-block;padding:2px 6px;border-radius:9999px;border:1px solid currentColor;background-color:transparent;font-size:12px;font-weight:600;line-height:1.4;overflow-wrap:anywhere}
.badge-pass{color:var(--report-pass-fg)}.badge-fail{color:var(--report-fail-fg)}.badge-warn{color:var(--report-warn-fg)}.badge-neutral{color:var(--report-neutral-fg)}
.finding-item{padding:12px 0;border-top:1px solid var(--report-border);display:flex;flex-direction:column;gap:6px}
.finding-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}
.finding-badges{display:flex;flex-wrap:wrap;gap:6px}
.finding-meta{font-size:13px;color:var(--report-ink-muted);overflow-wrap:anywhere}
.finding-cause{color:var(--report-ink);font-weight:500;max-width:min(60ch,600px);overflow-wrap:anywhere}
.finding-details{font-size:14px;color:var(--report-ink-muted);display:flex;flex-direction:column;gap:2px;overflow-wrap:anywhere;word-break:break-word}
.finding-actions,.delta-list{margin:4px 0 0 18px;padding:0;font-size:14px;color:var(--report-ink-muted);max-width:65ch;overflow-wrap:anywhere}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;overflow-wrap:anywhere;word-break:break-word}
.delta-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px}
.table-wrap{width:100%;overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:14px}
th,td{padding:8px 10px;text-align:left;border-bottom:1px solid var(--report-border);overflow-wrap:anywhere;word-break:break-word}
.violations-stack{margin-top:12px}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{transition-duration:0ms!important;animation-duration:0ms!important}}`;

/** Generate an offline, self-contained, XSS-escaped HTML audit report compatible with `KikuOracleEngine`. */
export function generateAuditReportHtml(input: AuditReportHtmlInput): AuditReportHtmlResult {
  const { contract, staticReport, runtimeReport, multiRouteReport, analyzeReport } = input;
  const themeStrategy = contract?.visual.themeSwitchStrategy === "class" ? "class" : "data-theme";
  const initScript = getThemeInitScript({ strategy: themeStrategy, defaultTheme: "light" });

  const staticErrors = staticReport ? staticReport.diagnostics.filter((d) => d.severity === "error").length : 0;
  const staticWarnings = staticReport ? staticReport.diagnostics.length - staticErrors : 0;
  const runtimeErrors = multiRouteReport ? multiRouteReport.summary.totalErrors : (runtimeReport?.summary.errorCount ?? 0);
  const runtimeWarnings = multiRouteReport ? multiRouteReport.summary.totalWarnings : (runtimeReport?.summary.warningCount ?? 0);
  const widgets = multiRouteReport ? multiRouteReport.summary.totalWidgetsDiscovered : (runtimeReport?.summary.widgetsDiscovered ?? 0);
  const states = multiRouteReport ? multiRouteReport.routes.reduce((s, r) => s + r.report.summary.statesExplored, 0) : (runtimeReport?.summary.statesExplored ?? 0);
  const totalDurationMs = (staticReport?.durationMs ?? 0) + (multiRouteReport?.durationMs ?? runtimeReport?.durationMs ?? 0);
  const passed = (staticReport ? staticReport.passed : true) && (multiRouteReport ? multiRouteReport.summary.passed : true) && (runtimeReport ? runtimeReport.summary.passed : true) && (analyzeReport?.budgets ? analyzeReport.budgets.passed : true);

  const title = input.title ?? "kiku Audit & Verification Report";
  const targetLabel = multiRouteReport?.baseUrl ?? runtimeReport?.url ?? (staticReport ? `${staticReport.filesScanned} source file(s)` : "Project report");
  const contractHash = contract?.contractHash ?? staticReport?.manifest.contractHash ?? analyzeReport?.contractHash ?? "default";
  const emittedCss = contract ? emitContractCss(contract, { backend: "kiku-native", usedUtilities: [], minify: false }).css : "";

  const staticHtml = staticReport
    ? `<section class="report-section"><div class="section-head"><h2>Static Contract Check</h2>${badge(`${staticErrors} errors / ${staticWarnings} warnings`, staticReport.passed ? "pass" : "fail")}</div>${
        staticReport.diagnostics.length === 0
          ? `<p class="muted">All ${staticReport.filesScanned} scanned file(s) passed static contract checks.</p>`
          : staticReport.diagnostics.map((d) => {
              const hints = (d.allowedReplacements ?? []).map((r) => `${r.token}${r.ratio !== undefined ? ` (${r.ratio.toFixed(2)}:1)` : ""}`).join(", ");
              return `<article class="finding-item"><div class="finding-head"><div class="finding-badges">${badge(d.severity.toUpperCase(), d.severity === "error" ? "fail" : "warn")} ${badge(d.code, "neutral")}${d.theme ? ` ${badge(d.theme, "neutral")}` : ""}</div><code class="finding-meta">${esc(`${d.file}:${d.line}:${d.col}`)}</code></div><p class="finding-cause">${esc(d.message)}</p>${hints ? `<div class="finding-details"><strong>Suggested replacements:</strong> <code>${esc(hints)}</code></div>` : ""}</article>`;
            }).join("\n")
      }</section>`
    : "";

  const renderDeltaCol = (heading: string, ids: readonly string[]) =>
    `<div><h3>${heading} (${ids.length})</h3>${ids.length === 0 ? `<p class="muted">None</p>` : `<ul class="delta-list">${ids.map((id) => `<li><code>${esc(id)}</code></li>`).join("")}</ul>`}</div>`;

  const deltaHtml = runtimeReport?.delta
    ? `<section class="report-section"><div class="section-head"><h2>Regression Delta</h2>${badge(runtimeReport.delta.newlyIntroduced.length === 0 ? "NO NEW REGRESSIONS" : `${runtimeReport.delta.newlyIntroduced.length} NEWLY INTRODUCED`, runtimeReport.delta.newlyIntroduced.length === 0 ? "pass" : "fail")}</div><div class="delta-grid">${renderDeltaCol("Fixed", runtimeReport.delta.fixed)}${renderDeltaCol("Remaining", runtimeReport.delta.remaining)}${renderDeltaCol("Newly Introduced", runtimeReport.delta.newlyIntroduced)}</div></section>`
    : "";

  const analyzeHtml = analyzeReport
    ? `<section class="report-section"><div class="section-head"><h2>Bundle &amp; Adoption Telemetry</h2>${badge(`Readiness ${analyzeReport.adoption.migrationReadinessScore}/100`, "neutral")}</div><div class="table-wrap"><table><thead><tr><th>Metric</th><th>Value</th></tr></thead><tbody><tr><td>Role Adoption</td><td>${analyzeReport.adoption.kikuRoleElements}/${analyzeReport.adoption.totalElements} (${analyzeReport.adoption.roleAdoptionPct}%)</td></tr><tr><td>Token Coverage</td><td>${analyzeReport.tokens.tokenCoveragePct}%</td></tr><tr><td>CSS Size (Unminified / Minified)</td><td>${analyzeReport.css.totalBytes} B / ${analyzeReport.css.minifiedBytes} B</td></tr><tr><td>Gzip Size (Minified / Tree-Shaken)</td><td>${analyzeReport.css.minifiedGzipBytes} B / ${analyzeReport.css.treeShakenGzipBytes} B</td></tr></tbody></table></div></section>`
    : "";

  const runtimeHtml = multiRouteReport
    ? `<section class="report-section"><div class="section-head"><h2>Multi-Route Oracle Verification (${multiRouteReport.summary.routesChecked} routes)</h2>${badge(multiRouteReport.summary.passed ? "PASSED" : `${multiRouteReport.summary.routesFailed} FAILED`, multiRouteReport.summary.passed ? "pass" : "fail")}</div><div class="table-wrap"><table><thead><tr><th>Route</th><th>Status</th><th>Errors</th><th>Warnings</th><th>Widgets</th><th>States</th></tr></thead><tbody>${
        multiRouteReport.routes.map((e) => `<tr><td><code>${esc(e.route)}</code></td><td>${badge(e.report.summary.passed ? "PASS" : "FAIL", e.report.summary.passed ? "pass" : "fail")}</td><td>${e.report.summary.errorCount}</td><td>${e.report.summary.warningCount}</td><td>${e.report.summary.widgetsDiscovered}</td><td>${e.report.summary.statesExplored}</td></tr>`).join("\n")
      }</tbody></table></div><div class="violations-stack">${
        multiRouteReport.routes.map((e) => (e.report.violations.length ? renderViolationsList(e.report.violations, e.route) : "")).filter(Boolean).join("\n") || `<p class="muted">Zero runtime violations across all verified routes.</p>`
      }</div></section>`
    : runtimeReport
      ? `<section class="report-section"><div class="section-head"><h2>Runtime State-Crawl Oracle</h2>${badge(`${runtimeErrors} errors / ${runtimeWarnings} warnings`, runtimeReport.summary.passed ? "pass" : "fail")}</div>${renderViolationsList(runtimeReport.violations)}</section>`
      : "";

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(title)}</title>
  <script>${initScript}</script>
  <style>${emittedCss}\n${REPORT_CSS}</style>
</head>
<body>
  <main>
    <header class="report-header">
      <div><h1>${esc(title)}</h1><div class="header-meta">${badge(passed ? "PASSED" : "FAILED", passed ? "pass" : "fail")}<span>Target: <code>${esc(targetLabel)}</code></span><span>Contract: <code>${esc(contractHash)}</code></span></div></div>
      <button type="button" id="kiku-report-theme-toggle" class="theme-toggle">Toggle Theme</button>
    </header>
    <section class="kpi-grid" aria-label="Audit Summary">
      <div class="kpi-card"><div class="kpi-label">Static Errors / Warnings</div><div class="kpi-value">${staticErrors} / ${staticWarnings}</div></div>
      <div class="kpi-card"><div class="kpi-label">Runtime Errors / Warnings</div><div class="kpi-value">${runtimeErrors} / ${runtimeWarnings}</div></div>
      <div class="kpi-card"><div class="kpi-label">Widgets / States</div><div class="kpi-value">${widgets} / ${states}</div></div>
      <div class="kpi-card"><div class="kpi-label">Total Duration</div><div class="kpi-value">${Math.round(totalDurationMs)}ms</div></div>
    </section>
    ${deltaHtml}${analyzeHtml}${staticHtml}${runtimeHtml}
  </main>
  <script>(function(){var b=document.getElementById("kiku-report-theme-toggle");if(!b)return;var r=document.documentElement;b.addEventListener("click",function(){var n=(r.getAttribute("data-theme")==="dark"||r.classList.contains("dark"))?"light":"dark";r.classList.remove("dark");if(${JSON.stringify(themeStrategy)}==="class"){if(n==="dark")r.classList.add("dark");r.removeAttribute("data-theme");}else{r.setAttribute("data-theme",n);}r.style.colorScheme=n;try{localStorage.setItem("kiku-theme",n);}catch(_){}});})();</script>
</body>
</html>
`;
  return { html, bytes: Buffer.byteLength(html, "utf8"), passed };
}
