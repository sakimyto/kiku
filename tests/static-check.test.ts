import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseContractBoundary } from "../src/contract.ts";
import { runStaticCheck } from "../src/static-check.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");

describe("kiku check (static contextual & state compiler)", () => {
  test("catches parent-child contrast, role misuse, inert CSS, missing states, raw z-index, clip risk, and contract lock", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-static-"));
    try {
      const contract = await parseContractBoundary({
        designMdPath: join(FIXTURES, "DESIGN.md"),
        themeCssPath: join(FIXTURES, "theme.css"),
        contractPath: join(FIXTURES, "kiku.contract.ts"),
      });

      const res = runStaticCheck({
        contract,
        files: [join(FIXTURES, "broken-app", "SettingsPage.tsx")],
        cwd: ROOT,
        manifestPath: join(tmp, "manifest.json"),
      });

      const codes = new Set(res.diagnostics.map((d) => d.code));
      expect(res.passed).toBe(false);
      expect(codes.has("TREE_CONTRAST_FAIL")).toBe(true);
      expect(codes.has("COLOR_ROLE_MISUSE")).toBe(true);
      expect(codes.has("INVALID_CSS_INERT_PROP")).toBe(true);
      expect(codes.has("INVALID_PARENT_DEPENDENCY")).toBe(true);
      expect(codes.has("CONFLICTING_UTILITY")).toBe(true);
      expect(codes.has("MISSING_INTERACTION_STATE")).toBe(true);
      expect(codes.has("RAW_ZINDEX_FORBIDDEN")).toBe(true);
      expect(codes.has("STATIC_CLIP_RISK")).toBe(true);
      expect(codes.has("ROLE_PROPERTY_OVERRIDE_FORBIDDEN")).toBe(true);

      // Contrast failure includes ranked OKLCH replacement suggestions
      const contrastDiag = res.diagnostics.find((d) => d.code === "TREE_CONTRAST_FAIL");
      expect(contrastDiag?.allowedReplacements?.length).toBeGreaterThan(0);

      // Cross-component contrast is delegated to manifest without false positive
      expect(res.manifest.staticUnknownContrastNodes.length).toBeGreaterThan(0);
      expect(
        res.manifest.interactiveTargets.some((t) => t.role === "dialog" && t.slot === "trigger")
      ).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("passes clean TSX fixture with zero errors", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-clean-"));
    try {
      const contract = await parseContractBoundary({
        designMdPath: join(FIXTURES, "DESIGN.md"),
        themeCssPath: join(FIXTURES, "theme.css"),
        contractPath: join(FIXTURES, "kiku.contract.ts"),
      });

      const res = runStaticCheck({
        contract,
        files: [join(FIXTURES, "clean-app", "CleanPage.tsx")],
        cwd: ROOT,
        manifestPath: join(tmp, "manifest.json"),
      });

      expect(res.diagnostics).toEqual([]);
      expect(res.passed).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("catches ANTI_HACK_REGRESSION when data-kiku-ignore / unsafe-* increase or widgets drop", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-antihack-"));
    try {
      const manifestPath = join(tmp, "manifest.json");
      const contract = await parseContractBoundary({
        designMdPath: join(FIXTURES, "DESIGN.md"),
        themeCssPath: join(FIXTURES, "theme.css"),
        contractPath: join(FIXTURES, "kiku.contract.ts"),
      });

      // Establish baseline from clean app
      runStaticCheck({
        contract,
        files: [join(FIXTURES, "clean-app", "CleanPage.tsx")],
        cwd: ROOT,
        manifestPath,
        acceptBaseline: true,
      });

      // Now run against hacked page
      const hackedRes = runStaticCheck({
        contract,
        files: [join(FIXTURES, "anti-hack-app", "HackedPage.tsx")],
        cwd: ROOT,
        manifestPath,
      });

      const antiHackDiags = hackedRes.diagnostics.filter((d) => d.code === "ANTI_HACK_REGRESSION");
      expect(antiHackDiags.length).toBeGreaterThanOrEqual(3);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
