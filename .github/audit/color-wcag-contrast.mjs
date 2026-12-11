import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

async function observe() {
  const { parseCssColor, contrastRatio } = await import("../../src/color.ts");
  const black = parseCssColor('#000').rgba;
  const white = parseCssColor('#fff').rgba;
  return [contrastRatio(black, black), contrastRatio(black, white), contrastRatio(white, black)];
}

const rule = "color.wcag-contrast";
const expected = [1, 21, 21];
const run = [process.env.GITHUB_SHA, process.env.GITHUB_RUN_ID, process.env.GITHUB_RUN_ATTEMPT].filter(Boolean).join("/") || "local";
const record = { rule, run, expected, replay: "bun --no-env-file --no-install .github/audit/color-wcag-contrast.mjs" };
try {
  const actual = await observe();
  const evidence = JSON.stringify(actual);
  const status = isDeepStrictEqual(actual, expected) ? "met" : "finding";
  const sha256 = createHash("sha256").update(evidence).digest("hex");
  console.log(JSON.stringify({ ...record, actual, status, sha256 }));
  process.exitCode = status === "met" ? 0 : 1;
} catch (error) {
  console.log(JSON.stringify({ ...record, status: "unverified", reason: error.name }));
  process.exitCode = 2;
}
