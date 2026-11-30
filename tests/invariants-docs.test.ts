// The summary table in docs/invariants-and-proofs.md is generated from the three area documents. This keeps it from
// going stale, which is how the previous version of that document came to state counts and verdicts nothing backed.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { AREAS, INDEX_FILE, countArea, currentSummary, summaryTable, withSummary } from "../scripts/audit/invariants-summary.ts";

describe("invariants index", () => {
  test("the summary table equals the verdict counts of the area documents", () => {
    const index = readFileSync(INDEX_FILE, "utf8");
    expect(withSummary(index, currentSummary())).toBe(index);
  });

  test("every area document is linked from the index", () => {
    const index = readFileSync(INDEX_FILE, "utf8");
    for (const area of AREAS) expect(index).toContain(`(invariants/${area}.md)`);
  });

  test("the counter sorts a row by its strongest verdict and rejects an unknown one (mutants)", () => {
    const table = (verdicts: string[]) => ["| Id | Invariant | Verdict | Evidence |", "|---|---|---|---|", ...verdicts.map((v, i) => `| X${i} | holds | ${v} | - |`)].join("\n");
    expect(countArea("x", table(["deductive + tested", "exhaustive (script), tested (test)", "tested", "counterexample", "tested"]))).toEqual({ area: "x", rows: 5, proved: 2, tested: 2, counterexample: 1 });
    expect(() => countArea("x", table(["PROVED"]))).toThrow(/without a known verdict/);
    expect(() => countArea("x", "no table here")).toThrow(/no table/);
    expect(summaryTable([{ area: "x", rows: 2, proved: 1, tested: 0, counterexample: 1 }])).toContain("| all | 2 | 1 | 0 | 1 |");
  });
});
