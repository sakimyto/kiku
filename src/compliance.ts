import type {
  OracleViolation,
  StaticDiagnostic,
  StaticDiagnosticCode,
  ViolationCode,
} from "./types.ts";

export interface ComplianceClauseMapping {
  readonly category: "accessibility" | "visual-geometry" | "design-contract";
  readonly wcagSc: string | null;
  readonly wcagLevel: "A" | "AA" | null;
  readonly wcagTitle: string | null;
  readonly en301549: string | null;
  readonly jisX8341: string | null;
}

type AnyDiagnosticCode = ViolationCode | StaticDiagnosticCode;

export const COMPLIANCE_CLAUSE_MAP: Readonly<
  Record<AnyDiagnosticCode, ComplianceClauseMapping>
> = {
  // Runtime Oracle ViolationCodes
  HTTP_STATUS_ERROR: {
    category: "design-contract",
    wcagSc: null,
    wcagLevel: null,
    wcagTitle: null,
    en301549: null,
    jisX8341: null,
  },
  VIEWPORT_CLIPPING: {
    category: "visual-geometry",
    wcagSc: "1.4.10",
    wcagLevel: "AA",
    wcagTitle: "Reflow",
    en301549: "9.1.4.10",
    jisX8341: "WCAG 2.1 SC 1.4.10",
  },
  ANCESTOR_CLIPPING: {
    category: "visual-geometry",
    wcagSc: "1.4.10",
    wcagLevel: "AA",
    wcagTitle: "Reflow",
    en301549: "9.1.4.10",
    jisX8341: "WCAG 2.1 SC 1.4.10",
  },
  OVERLAY_OCCLUDED: {
    category: "visual-geometry",
    wcagSc: "2.4.11",
    wcagLevel: "AA",
    wcagTitle: "Focus Not Obscured (Minimum)",
    en301549: "9.2.4.11",
    jisX8341: "WCAG 2.2 SC 2.4.11",
  },
  MODAL_SCROLL_BLOCKED: {
    category: "visual-geometry",
    wcagSc: null,
    wcagLevel: null,
    wcagTitle: null,
    en301549: null,
    jisX8341: null,
  },
  FOCUS_NOT_MOVED_IN: {
    category: "accessibility",
    wcagSc: "2.4.3",
    wcagLevel: "A",
    wcagTitle: "Focus Order",
    en301549: "9.2.4.3",
    jisX8341: "7.2.4.3",
  },
  FOCUS_TRAP_ESCAPE: {
    category: "accessibility",
    wcagSc: "2.4.3",
    wcagLevel: "A",
    wcagTitle: "Focus Order",
    en301549: "9.2.4.3",
    jisX8341: "7.2.4.3",
  },
  ESCAPE_NOT_CLOSED: {
    category: "accessibility",
    wcagSc: "2.1.2",
    wcagLevel: "A",
    wcagTitle: "No Keyboard Trap",
    en301549: "9.2.1.2",
    jisX8341: "7.2.1.2",
  },
  NESTED_ESCAPE_CLOSED_PARENT: {
    category: "accessibility",
    wcagSc: "2.1.1",
    wcagLevel: "A",
    wcagTitle: "Keyboard",
    en301549: "9.2.1.1",
    jisX8341: "7.2.1.1",
  },
  FOCUS_NOT_RESTORED: {
    category: "accessibility",
    wcagSc: "2.4.3",
    wcagLevel: "A",
    wcagTitle: "Focus Order",
    en301549: "9.2.4.3",
    jisX8341: "7.2.4.3",
  },
  FOCUS_RING_INVISIBLE: {
    category: "accessibility",
    wcagSc: "2.4.7",
    wcagLevel: "AA",
    wcagTitle: "Focus Visible (3:1 Non-text)",
    en301549: "9.2.4.7",
    jisX8341: "7.2.4.7",
  },
  FOCUS_OBSCURED: {
    category: "accessibility",
    wcagSc: "2.4.11",
    wcagLevel: "AA",
    wcagTitle: "Focus Not Obscured (Minimum)",
    en301549: "9.2.4.11",
    jisX8341: "WCAG 2.2 SC 2.4.11",
  },
  REDUCED_MOTION_IGNORED: {
    category: "accessibility",
    wcagSc: "2.2.2",
    wcagLevel: "A",
    wcagTitle: "Pause, Stop, Hide",
    en301549: "9.2.2.2",
    jisX8341: "7.2.2.2",
  },
  TAP_TARGET_TOO_SMALL: {
    category: "accessibility",
    wcagSc: "2.5.8",
    wcagLevel: "AA",
    wcagTitle: "Target Size (Minimum)",
    en301549: "9.2.5.8",
    jisX8341: "WCAG 2.2 SC 2.5.8",
  },
  COMPUTED_CONTRAST_FAIL: {
    category: "accessibility",
    wcagSc: "1.4.3",
    wcagLevel: "AA",
    wcagTitle: "Contrast (Minimum)",
    en301549: "9.1.4.3",
    jisX8341: "7.1.4.3",
  },
  ELEMENT_OVERLAP: {
    category: "visual-geometry",
    wcagSc: "1.4.10",
    wcagLevel: "AA",
    wcagTitle: "Reflow",
    en301549: "9.1.4.10",
    jisX8341: "WCAG 2.1 SC 1.4.10",
  },
  HORIZONTAL_SCROLL: {
    category: "visual-geometry",
    wcagSc: "1.4.10",
    wcagLevel: "AA",
    wcagTitle: "Reflow",
    en301549: "9.1.4.10",
    jisX8341: "WCAG 2.1 SC 1.4.10",
  },
  TEXT_OVERFLOW_CLIP: {
    category: "visual-geometry",
    wcagSc: "1.4.4",
    wcagLevel: "AA",
    wcagTitle: "Resize Text",
    en301549: "9.1.4.4",
    jisX8341: "7.1.4.4",
  },
  ANTI_HACK_REGRESSION: {
    category: "design-contract",
    wcagSc: null,
    wcagLevel: null,
    wcagTitle: null,
    en301549: null,
    jisX8341: null,
  },
  DEEP_CARD_NESTING: {
    category: "design-contract",
    wcagSc: null,
    wcagLevel: null,
    wcagTitle: null,
    en301549: null,
    jisX8341: null,
  },
  EXCESSIVE_PRIMARY_CTA: {
    category: "design-contract",
    wcagSc: null,
    wcagLevel: null,
    wcagTitle: null,
    en301549: null,
    jisX8341: null,
  },
  FLAT_TYPE_HIERARCHY: {
    category: "design-contract",
    wcagSc: null,
    wcagLevel: null,
    wcagTitle: null,
    en301549: null,
    jisX8341: null,
  },
  EXCESSIVE_PROSE_MEASURE: {
    category: "design-contract",
    wcagSc: null,
    wcagLevel: null,
    wcagTitle: null,
    en301549: null,
    jisX8341: null,
  },
  UNBALANCED_GRID_ROW: {
    category: "visual-geometry",
    wcagSc: null,
    wcagLevel: null,
    wcagTitle: null,
    en301549: null,
    jisX8341: null,
  },
  AI_SLOP_PATTERN: {
    category: "design-contract",
    wcagSc: null,
    wcagLevel: null,
    wcagTitle: null,
    en301549: null,
    jisX8341: null,
  },
  BROKEN_MEDIA: {
    category: "accessibility",
    wcagSc: "1.1.1",
    wcagLevel: "A",
    wcagTitle: "Non-text Content",
    en301549: "9.1.1.1",
    jisX8341: "7.1.1.1",
  },
  TOUCH_TARGET_CROWDING: {
    category: "accessibility",
    wcagSc: "2.5.8",
    wcagLevel: "AA",
    wcagTitle: "Target Size (Minimum)",
    en301549: "9.2.5.8",
    jisX8341: "WCAG 2.2 SC 2.5.8",
  },
  HEADING_HIERARCHY_BROKEN: {
    category: "accessibility",
    wcagSc: "1.3.1",
    wcagLevel: "A",
    wcagTitle: "Info and Relationships",
    en301549: "9.1.3.1",
    jisX8341: "7.1.3.1",
  },
  MISSING_ACCESSIBLE_NAME: {
    category: "accessibility",
    wcagSc: "4.1.2",
    wcagLevel: "A",
    wcagTitle: "Name, Role, Value",
    en301549: "9.4.1.2",
    jisX8341: "7.4.1.2",
  },
  BROKEN_ARIA_REFERENCE: {
    category: "accessibility",
    wcagSc: "1.3.1",
    wcagLevel: "A",
    wcagTitle: "Info and Relationships",
    en301549: "9.1.3.1",
    jisX8341: "7.1.3.1",
  },
  POSITIVE_TABINDEX: {
    category: "accessibility",
    wcagSc: "2.4.3",
    wcagLevel: "A",
    wcagTitle: "Focus Order",
    en301549: "9.2.4.3",
    jisX8341: "7.2.4.3",
  },
  NESTED_INTERACTIVE: {
    category: "accessibility",
    wcagSc: "4.1.2",
    wcagLevel: "A",
    wcagTitle: "Name, Role, Value",
    en301549: "9.4.1.2",
    jisX8341: "7.4.1.2",
  },
  INVALID_ARIA_STATE: {
    category: "accessibility",
    wcagSc: "4.1.2",
    wcagLevel: "A",
    wcagTitle: "Name, Role, Value",
    en301549: "9.4.1.2",
    jisX8341: "7.4.1.2",
  },
  KEYBOARD_NAV_BROKEN: {
    category: "accessibility",
    wcagSc: "2.1.1",
    wcagLevel: "A",
    wcagTitle: "Keyboard",
    en301549: "9.2.1.1",
    jisX8341: "7.2.1.1",
  },

  // Static Contract Diagnostic Codes (remaining 9 unique codes)
  TREE_CONTRAST_FAIL: {
    category: "accessibility",
    wcagSc: "1.4.3",
    wcagLevel: "AA",
    wcagTitle: "Contrast (Minimum)",
    en301549: "9.1.4.3",
    jisX8341: "7.1.4.3",
  },
  COLOR_ROLE_MISUSE: {
    category: "accessibility",
    wcagSc: "1.4.3",
    wcagLevel: "AA",
    wcagTitle: "Contrast (Minimum)",
    en301549: "9.1.4.3",
    jisX8341: "7.1.4.3",
  },
  INVALID_CSS_INERT_PROP: {
    category: "design-contract",
    wcagSc: null,
    wcagLevel: null,
    wcagTitle: null,
    en301549: null,
    jisX8341: null,
  },
  INVALID_PARENT_DEPENDENCY: {
    category: "design-contract",
    wcagSc: null,
    wcagLevel: null,
    wcagTitle: null,
    en301549: null,
    jisX8341: null,
  },
  STATIC_CLIP_RISK: {
    category: "visual-geometry",
    wcagSc: "1.4.10",
    wcagLevel: "AA",
    wcagTitle: "Reflow",
    en301549: "9.1.4.10",
    jisX8341: "WCAG 2.1 SC 1.4.10",
  },
  CONFLICTING_UTILITY: {
    category: "design-contract",
    wcagSc: null,
    wcagLevel: null,
    wcagTitle: null,
    en301549: null,
    jisX8341: null,
  },
  MISSING_INTERACTION_STATE: {
    category: "accessibility",
    wcagSc: "2.4.7",
    wcagLevel: "AA",
    wcagTitle: "Focus Visible",
    en301549: "9.2.4.7",
    jisX8341: "7.2.4.7",
  },
  RAW_ZINDEX_FORBIDDEN: {
    category: "design-contract",
    wcagSc: null,
    wcagLevel: null,
    wcagTitle: null,
    en301549: null,
    jisX8341: null,
  },
  ROLE_PROPERTY_OVERRIDE_FORBIDDEN: {
    category: "design-contract",
    wcagSc: null,
    wcagLevel: null,
    wcagTitle: null,
    en301549: null,
    jisX8341: null,
  },
};

export function getComplianceMapping(code: string): ComplianceClauseMapping | null {
  if (!Object.hasOwn(COMPLIANCE_CLAUSE_MAP, code)) return null;
  return COMPLIANCE_CLAUSE_MAP[code as AnyDiagnosticCode];
}

export function getSarifComplianceTags(code: string): string[] {
  const m = getComplianceMapping(code);
  if (!m) return [];
  const tags: string[] = [m.category];
  if (m.wcagSc && m.wcagLevel) {
    tags.push(`WCAG2.2:${m.wcagSc}`);
    tags.push(`WCAG2.2-${m.wcagLevel}`);
  }
  if (m.en301549) {
    tags.push(`EN301549:${m.en301549}`);
  }
  if (m.jisX8341 && m.jisX8341.startsWith("7.")) {
    tags.push(`JISX8341-3:${m.jisX8341}`);
  }
  return tags;
}

export function formatComplianceBadgesList(code: string): string[] {
  const m = getComplianceMapping(code);
  if (!m || !m.wcagSc) return [];
  const list = [`WCAG ${m.wcagSc}${m.wcagLevel ? ` (${m.wcagLevel})` : ""}`];
  if (m.en301549) list.push(`EN 301 549 ${m.en301549}`);
  if (m.jisX8341 && m.jisX8341.startsWith("7.")) list.push(`JIS ${m.jisX8341}`);
  return list;
}

export interface StandardComplianceRow {
  readonly standard: string;
  readonly scope: string;
  readonly status: "PASS" | "FAIL" | "WARN" | "INCOMPLETE";
  readonly errorCount: number;
  readonly warningCount: number;
  readonly violatedClauses: readonly string[];
}

export function summarizeStandardsCompliance(
  staticDiagnostics: readonly StaticDiagnostic[],
  runtimeViolations: ReadonlyArray<{ readonly violation: OracleViolation; readonly route?: string }>,
  partial: boolean
): readonly StandardComplianceRow[] {
  const items: Array<{ code: string; severity: "error" | "warn" }> = [];
  for (const d of staticDiagnostics) {
    items.push({ code: d.code, severity: d.severity });
  }
  for (const { violation } of runtimeViolations) {
    items.push({ code: violation.code, severity: violation.severity === "error" ? "error" : "warn" });
  }

  const computeRow = (
    standard: string,
    scope: string,
    pickClause: (m: ComplianceClauseMapping) => string | null
  ): StandardComplianceRow => {
    let errorCount = 0;
    let warningCount = 0;
    const clauses = new Set<string>();
    for (const item of items) {
      const m = getComplianceMapping(item.code);
      if (!m) continue;
      const clause = pickClause(m);
      if (!clause) continue;
      clauses.add(clause);
      if (item.severity === "error") errorCount++;
      else warningCount++;
    }
    const status: StandardComplianceRow["status"] =
      errorCount > 0 ? "FAIL" : partial ? "INCOMPLETE" : warningCount > 0 ? "WARN" : "PASS";
    return {
      standard,
      scope,
      status,
      errorCount,
      warningCount,
      violatedClauses: Array.from(clauses).sort(),
    };
  };

  return [
    computeRow("WCAG 2.2 (Level A & AA)", "W3C Web Content Accessibility Guidelines 2.2", (m) =>
      m.wcagSc ? `${m.wcagSc} ${m.wcagTitle ?? ""}`.trim() : null
    ),
    computeRow("EU EAA / EN 301 549", "European Accessibility Act Web Clauses (Clause 9)", (m) =>
      m.en301549 ? `${m.en301549}${m.wcagTitle ? ` (${m.wcagTitle})` : ""}` : null
    ),
    computeRow("JIS X 8341-3:2016", "Japanese Industrial Standard Clause 7 (Level A & AA)", (m) =>
      m.jisX8341 && m.jisX8341.startsWith("7.")
        ? `${m.jisX8341}${m.wcagTitle ? ` (${m.wcagTitle})` : ""}`
        : null
    ),
  ];
}

function escapeCsvCell(raw: string): string {
  // Neutralize spreadsheet formula injection (=, +, -, @, leading tab/CR) before RFC 4180 quoting
  const safe = /^[=+\-@\t\r]/.test(raw) || /^[ \t]+[=+\-@]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

export function buildComplianceCsv(
  staticDiagnostics: readonly StaticDiagnostic[],
  runtimeViolations: ReadonlyArray<{ readonly violation: OracleViolation; readonly route?: string }>
): string {
  const header = [
    "layer",
    "route_or_file",
    "severity",
    "code",
    "wcag_2_2",
    "en_301_549",
    "jis_x_8341_3",
    "location_or_selector",
    "state_path",
    "message",
  ];
  const rows: string[][] = [header];

  for (const d of staticDiagnostics) {
    const m = getComplianceMapping(d.code);
    rows.push([
      "static",
      d.file,
      d.severity,
      d.code,
      m?.wcagSc ? `${m.wcagSc} (${m.wcagLevel ?? ""})`.trim() : "",
      m?.en301549 ?? "",
      m?.jisX8341?.startsWith("7.") ? m.jisX8341 : "",
      `${d.file}:${d.line}:${d.col}`,
      "",
      d.message,
    ]);
  }

  for (const { violation: v, route } of runtimeViolations) {
    const m = getComplianceMapping(v.code);
    rows.push([
      "runtime",
      route ?? v.viewport,
      v.severity,
      v.code,
      m?.wcagSc ? `${m.wcagSc} (${m.wcagLevel ?? ""})`.trim() : "",
      m?.en301549 ?? "",
      m?.jisX8341?.startsWith("7.") ? m.jisX8341 : "",
      v.target.sourceHint ? `${v.target.sourceHint} (${v.target.selector})` : v.target.selector,
      v.statePath.join(" -> "),
      v.fixHint.cause,
    ]);
  }

  return rows.map((r) => r.map(escapeCsvCell).join(",")).join("\n") + "\n";
}

export function buildReportAiFixPrompt(
  targetLabel: string,
  staticDiagnostics: readonly StaticDiagnostic[],
  runtimeViolations: ReadonlyArray<{ readonly violation: OracleViolation; readonly route?: string }>
): string {
  if (staticDiagnostics.length === 0 && runtimeViolations.length === 0) {
    return `kiku verification passed for ${targetLabel} with 0 static and 0 runtime violations.`;
  }
  const lines: string[] = [
    `Fix the following verified UI & accessibility defects detected by kiku on ${targetLabel}:`,
    "",
  ];
  for (const d of staticDiagnostics.slice(0, 25)) {
    const hints =
      d.allowedReplacements && d.allowedReplacements.length > 0
        ? ` (replace with: ${d.allowedReplacements.map((r) => r.token).join(", ")})`
        : "";
    lines.push(`- [STATIC ${d.severity.toUpperCase()}] ${d.code} at ${d.file}:${d.line}:${d.col} — ${d.message}${hints}`);
  }
  for (const { violation: v, route } of runtimeViolations.slice(0, 25)) {
    const where = v.target.sourceHint ?? v.target.selector;
    const prefix = route ? `[${route}] ` : "";
    const clauses = formatComplianceBadgesList(v.code);
    const std = clauses.length > 0 ? ` (${clauses.join(" / ")})` : "";
    const fix = v.fixHint.suggestedActions.length > 0 ? ` Fix: ${v.fixHint.suggestedActions.join("; ")}` : "";
    lines.push(
      `- [RUNTIME ${v.severity.toUpperCase()}] ${prefix}${v.code}${std} at ${where} [${v.viewport} | ${v.statePath.join(" -> ")}] — ${v.fixHint.cause}.${fix}`
    );
  }
  lines.push("", "Re-run `kiku verify` after applying fixes to confirm 0 remaining and 0 newlyIntroduced violations.");
  return lines.join("\n");
}
