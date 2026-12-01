import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildAndVerifySite } from "../site/build.ts";

describe("kiku.sakimyto.com official static site", () => {
  test(
    "builds zero-Tailwind site, captures real broken-demo errors, and passes kiku verify on all 4 routes with 0 errors and 0 warnings",
    async () => {
      const result = await buildAndVerifySite();

      expect(result.kikuCssBytes).toBeGreaterThan(500);
      expect(result.demoReport.summary.errorCount).toBeGreaterThanOrEqual(4);
      const demoCodes = new Set(result.demoReport.violations.map((v) => v.code));
      expect(demoCodes.has("VIEWPORT_CLIPPING")).toBe(true);
      expect(demoCodes.has("COMPUTED_CONTRAST_FAIL")).toBe(true);
      expect(demoCodes.has("FOCUS_TRAP_ESCAPE")).toBe(true);

      expect(result.siteReport.partial).toBe(false);
      expect(result.siteReport.summary.passed).toBe(true);
      expect(result.siteReport.summary.totalErrors).toBe(0);
      expect(result.siteReport.summary.totalWarnings).toBe(0);
      expect(result.siteReport.routes[0]?.report.summary.widgetsDiscovered).toBeGreaterThanOrEqual(3);

      expect(result.reportPageVerification.partial).toBe(false);
      expect(result.reportPageVerification.summary.passed).toBe(true);
      expect(result.reportPageVerification.summary.errorCount).toBe(0);
      expect(result.reportPageVerification.summary.warningCount).toBe(0);

      // Verify zero Tailwind runtime/stylesheet references and subdomain contract compliance
      const indexHtml = readFileSync(join(result.distDir, "index.html"), "utf8");
      const kikuCss = readFileSync(join(result.distDir, "kiku.css"), "utf8");
      expect(indexHtml).toContain('<link rel="canonical" href="https://kiku.sakimyto.com/" />');
      expect(indexHtml).toContain("https://sakimyto.com/#person");
      expect(indexHtml).toContain("https://sakimyto.com/lab/kiku");
      expect(indexHtml).not.toContain("tailwindcss");
      expect(kikuCss).not.toContain("@import \"tailwindcss\"");
      expect(kikuCss).toContain("--kiku-surface-canvas:");

      const reportJson = JSON.parse(readFileSync(join(result.distDir, "report", "verify.json"), "utf8"));
      expect(reportJson.baseUrl).toBe("https://kiku.sakimyto.com");
      expect(reportJson.partial).toBe(false);
      expect(reportJson.summary.totalErrors).toBe(0);
      expect(reportJson.summary.totalWarnings).toBe(0);
      const auditHtml = readFileSync(join(result.distDir, "report", "audit.html"), "utf8");
      expect(auditHtml).not.toContain("127.0.0.1");
    },
    30_000,
  );
});
