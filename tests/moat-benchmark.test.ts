import { expect, test } from "bun:test";
import { runMoatBenchmark, SEEDED_MOAT_DEFECTS } from "../scripts/moat-benchmark.ts";

test("MOAT paradigm benchmark: kiku_verify crawl beats initial-DOM linters (10/10 vs 1/10) and raw browser loops (1 call vs 40, 0 FP)", async () => {
  const result = await runMoatBenchmark();
  expect(result.pass).toBe(true);
  expect(result.initialDomLinter.bugsDetected).toBe(1);
  expect(result.initialDomLinter.missedDynamicAndVisualBugs).toBe(9);
  expect(result.kikuStateOracle.toolCalls).toBe(1);
  expect(result.kikuStateOracle.routesChecked).toBe(2);
  expect(result.kikuStateOracle.bugsDetected).toBe(SEEDED_MOAT_DEFECTS.length);
  expect(result.kikuStateOracle.missedDefects).toEqual([]);
  expect(result.kikuStateOracle.falsePositives).toBe(0);
  expect(result.kikuStateOracle.convergenceSecondCall).toMatchObject({
    totalErrors: 0,
    totalWarnings: 0,
    partial: false,
    deltaNewlyIntroducedCount: 0,
  });
  expect(result.kikuStateOracle.convergenceSecondCall.deltaFixedCount).toBeGreaterThanOrEqual(
    SEEDED_MOAT_DEFECTS.length
  );
  expect(result.kikuStateOracle.reportTokens).toBeLessThan(result.rawBrowserSnapshotLoop.ariaTextTokens);
  expect(result.kikuStateOracle.toolCalls).toBeLessThan(result.rawBrowserSnapshotLoop.toolCalls);
  expect(result.kikuStateOracle.leakedWriteMutations).toBe(0);
}, 60_000);
