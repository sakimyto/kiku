import { describe, expect, test } from "bun:test";
import { KikuOracleEngine } from "../src/oracle.ts";
import { corpusContract, runCorpusBenchmark, serveCorpus } from "../scripts/corpus-benchmark.ts";
import {
  buildComplianceCsv,
  COMPLIANCE_CLAUSE_MAP,
  getComplianceMapping,
  getSarifComplianceTags,
  summarizeStandardsCompliance,
} from "../src/compliance.ts";
import { formatOracleSarif, formatStaticSarif } from "../src/formatters.ts";
import { generateAuditReportHtml } from "../src/report-html.ts";
import { INVARIANT_TO_VIOLATIONS, type KikuOracleReport, type StaticCheckResult } from "../src/types.ts";

describe("6-framework production corpus 0.0%-FP benchmark & compliance mapping", () => {
  test("every runtime ViolationCode has an explicit compliance clause entry, AAA criteria are never claimed as A/AA, and prototype keys never leak", () => {
    const allRuntimeCodes = Object.values(INVARIANT_TO_VIOLATIONS).flat();
    for (const code of allRuntimeCodes) {
      expect(getComplianceMapping(code)).not.toBeNull();
      expect(code in COMPLIANCE_CLAUSE_MAP).toBe(true);
    }
    // EXCESSIVE_PROSE_MEASURE is a design-contract measure warning (WCAG 1.4.8 is AAA), so it must never claim A/AA failure
    expect(getComplianceMapping("EXCESSIVE_PROSE_MEASURE")?.wcagSc).toBeNull();
    expect(getSarifComplianceTags("EXCESSIVE_PROSE_MEASURE")).toEqual(["design-contract"]);
    const proseOnlyRows = summarizeStandardsCompliance(
      [],
      [
        {
          violation: {
            id: "v-prose",
            severity: "warn",
            invariantId: "aesthetics-prose-measure",
            code: "EXCESSIVE_PROSE_MEASURE",
            viewport: "1280x800",
            statePath: ["initial"],
            target: { selector: "p", role: null, textPreview: "Long line", sourceHint: null, classes: [] },
            measured: { widthCh: 95 },
            occurrences: 1,
            fixHint: { cause: "Line measure exceeds contract", suggestedActions: ["Add max-w-prose"] },
          },
        },
      ],
      false
    );
    expect(proseOnlyRows.map((r) => r.status)).toEqual(["PASS", "PASS", "PASS"]);
    for (const protoKey of ["__proto__", "constructor", "toString", "valueOf"]) {
      expect(getComplianceMapping(protoKey)).toBeNull();
      expect(getSarifComplianceTags(protoKey)).toEqual([]);
    }
  });

  test("Executive HTML Report 2.0, CSV export, and SARIF 2.1.0 map WCAG 2.2 / EN 301 549 / JIS X 8341-3 clauses and neutralize CSV formula injection", () => {
    const staticReport: StaticCheckResult = {
      passed: false,
      durationMs: 2,
      filesScanned: 1,
      diagnostics: [
        {
          code: "TREE_CONTRAST_FAIL",
          severity: "error",
          file: "=cmd|' /C calc'!A0.tsx",
          line: 10,
          col: 4,
          message: "+Low contrast pair",
        },
      ],
      manifest: {
        version: 1,
        contractHash: "test",
        adapters: ["native"],
        interactiveTargets: [],
        staticUnknownContrastNodes: [],
        antiHackBaseline: {
          widgetCount: 0,
          unsafeClassCount: 0,
          kikuIgnoreCount: 0,
          allowOverflowCount: 0,
        },
      },
    };

    const runtimeReport: KikuOracleReport = {
      schemaVersion: "1.0",
      url: "https://app.example.com/billing",
      mode: "route",
      durationMs: 120,
      partial: false,
      summary: {
        passed: false,
        errorCount: 2,
        warningCount: 0,
        widgetsDiscovered: 2,
        manifestWidgetsExpected: null,
        statesExplored: 5,
        suppressedCount: 0,
        skippedComplexBackgroundCount: 0,
      },
      violations: [
        {
          id: "v-focus",
          severity: "error",
          invariantId: "focus-not-obscured",
          code: "FOCUS_OBSCURED",
          viewport: "1280x800",
          statePath: ["initial", "Tab(2)"],
          target: {
            selector: "@danger-btn",
            role: "button",
            textPreview: "-Pay Now",
            sourceHint: null,
            classes: [],
          },
          measured: { obscuredRatio: 0.8 },
          occurrences: 1,
          fixHint: {
            cause: "=Sticky header covers focused button",
            suggestedActions: ["Add scroll-padding-top: 80px"],
          },
        },
        {
          id: "v-contrast",
          severity: "error",
          invariantId: "computed-contrast-aa",
          code: "COMPUTED_CONTRAST_FAIL",
          viewport: "375x812",
          statePath: ["initial"],
          target: {
            selector: "#faint",
            role: null,
            textPreview: "Muted",
            sourceHint: "src/Billing.tsx:55",
            classes: [],
          },
          measured: { ratio: 2.3 },
          occurrences: 1,
          fixHint: {
            cause: "Contrast 2.3:1 below 4.5:1",
            suggestedActions: ["Use text-ink-primary"],
          },
        },
      ],
    };

    const rows = summarizeStandardsCompliance(
      staticReport.diagnostics,
      runtimeReport.violations.map((violation) => ({ violation })),
      false
    );
    expect(rows.map((r) => r.status)).toEqual(["FAIL", "FAIL", "FAIL"]);
    expect(rows[0]!.violatedClauses.some((c) => c.startsWith("2.4.11"))).toBe(true);
    expect(rows[1]!.violatedClauses.some((c) => c.startsWith("9.2.4.11"))).toBe(true);
    expect(rows[2]!.violatedClauses.some((c) => c.startsWith("7.1.4.3"))).toBe(true);

    const csv = buildComplianceCsv(
      staticReport.diagnostics,
      runtimeReport.violations.map((violation) => ({ violation }))
    );
    // Formula-triggering characters (=, +, -, @) at cell start are neutralized with leading apostrophe
    expect(csv).toContain("'=cmd|");
    expect(csv).toContain("'+Low contrast pair");
    expect(csv).toContain("'@danger-btn");
    expect(csv).toContain("'=Sticky header");

    const rendered = generateAuditReportHtml({ staticReport, runtimeReport });
    expect(rendered.passed).toBe(false);
    expect(rendered.html).toContain("Standards &amp; Compliance Matrix");
    expect(rendered.html).toContain("WCAG 2.4.11 (AA)");
    expect(rendered.html).toContain("EN 301 549 9.2.4.11");
    expect(rendered.html).toContain("JIS 7.1.4.3");
    expect(rendered.html).toContain('id="kiku-copy-ai-prompt"');
    expect(rendered.html).toContain('id="kiku-download-csv"');

    // Passing report exposes 1-click Verified by Kiku badge Markdown
    const cleanRendered = generateAuditReportHtml({
      runtimeReport: {
        ...runtimeReport,
        summary: { ...runtimeReport.summary, passed: true, errorCount: 0 },
        violations: [],
      },
    });
    expect(cleanRendered.passed).toBe(true);
    expect(cleanRendered.html).toContain('id="kiku-copy-verified-badge"');
    expect(cleanRendered.html).toContain("https://kiku.sakimyto.com/badge/verified.svg");

    const oracleSarif = JSON.parse(formatOracleSarif(runtimeReport));
    const focusRule = oracleSarif.runs[0].tool.driver.rules.find(
      (r: { id: string }) => r.id === "FOCUS_OBSCURED"
    );
    expect(focusRule.properties.tags).toEqual([
      "accessibility",
      "WCAG2.2:2.4.11",
      "WCAG2.2-AA",
      "EN301549:9.2.4.11",
    ]);

    const staticSarif = JSON.parse(formatStaticSarif(staticReport));
    expect(staticSarif.runs[0].tool.driver.rules[0].properties.tags).toContain("JISX8341-3:7.1.4.3");
  });

  test("achieves 0.0% false positives across all 6 clean framework archetypes and 100% detection across all 6 broken archetypes", async () => {
    const summary = await runCorpusBenchmark();
    for (const r of summary.results) {
      expect(r.cleanPartial).toBe(false);
      expect(r.cleanErrors).toBe(0);
      expect(r.cleanWarnings).toBe(0);
      expect(r.cleanSkippedComplexBg).toBe(0);
      expect(r.missingBugs).toEqual([]);
      expect(r.sourceAttributed).toBe(true);
    }
    expect(summary.archetypesTested).toBe(6);
    expect(summary.falsePositiveRatePct).toBe(0);
    expect(summary.detectionRatePct).toBe(100);
    expect(summary.leakedWriteMutations).toBe(0);
    expect(summary.allSourceAttributed).toBe(true);
  }, 45_000);
});

test("the Next.js repair revisits the previously obscured Tab stop on both screens", async () => {
  const id = "nextjs-app-router-glass";
  const corpus = serveCorpus();
  const engine = new KikuOracleEngine();
  try {
    const options = { url: corpus.origin + "/corpus/" + id + "/live", contract: await corpusContract(),
      viewports: ["1280x800", "375x812"], timeoutBudgetMs: 5000 };
    corpus.broken.add(id);
    const before = await engine.verify(options);
    expect(before.partial).toBe(false);
    const obscured = before.violations.find(v => v.code === "FOCUS_OBSCURED");
    expect(obscured?.target.selector).toBe("#nx-btn-8");
    corpus.broken.delete(id);
    const after = await engine.verify(options);
    expect(after.partial).toBe(false);
    expect(after.violations).toEqual([]);
    expect(after.delta?.fixed).toContain(obscured!.id);
  } finally { await engine.close(); await corpus.server.stop(true); }
}, 30_000);

test("each live repair keeps the failing document's targets and clears every original finding", async () => {
  const corpus = serveCorpus();
  const engine = new KikuOracleEngine();
  try {
    const contract = await corpusContract();
    for (const { id, expectedBugs } of corpus.archetypes) {
      const url = corpus.origin + "/corpus/" + id + "/live";
      const ids = async () => [...(await (await fetch(url)).text()).matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
      const verify = () => engine.verify({ url, contract, viewports: ["1280x800", "375x812"], timeoutBudgetMs: 6000 });
      corpus.broken.add(id);
      const targets = await ids();
      const before = await verify();
      expect(before.partial, id).toBe(false);
      for (const bug of expectedBugs) expect(before.violations.map(v => v.code), id).toContain(bug);
      corpus.broken.delete(id);
      expect(await ids(), id).toEqual(targets);
      const after = await verify();
      expect(after.partialReasons, id).toBeUndefined();
      expect(after.violations, id).toEqual([]);
      expect(after.delta, id).toEqual({ fixed: before.violations.map(v => v.id), remaining: [], newlyIntroduced: [] });
    }
  } finally {
    await engine.close();
    corpus.server.stop(true);
  }
}, 60000);
