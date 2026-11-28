import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { buildShowcaseHtml } from "../examples/showcase-app/build-showcase.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { KikuOracleEngine } from "../src/oracle.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");

let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";
let engine: KikuOracleEngine;
let showcaseHtml = "";

beforeAll(async () => {
  const contract = await parseContractBoundary({
    designMdPath: join(FIXTURES, "DESIGN.md"),
    themeCssPath: join(FIXTURES, "theme.css"),
    contractPath: join(FIXTURES, "kiku.contract.ts"),
  });
  showcaseHtml = buildShowcaseHtml(contract).html;

  server = Bun.serve({
    port: 0,
    fetch() {
      return new Response(showcaseHtml, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
  });
  baseUrl = `http://127.0.0.1:${server.port}`;
  engine = new KikuOracleEngine();
  await engine.ensureBrowser();
});

afterAll(async () => {
  await engine.close();
  server.stop(true);
});

describe("kiku/primitives zero-Tailwind interactive showcase", () => {
  test("passes kiku verify across desktop, mobile, dark rescan, aesthetics, and all 4 interactive primitives with 0 errors and 0 warnings", async () => {
    const contract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });

    const report = await engine.verify({
      url: `${baseUrl}/`,
      viewports: ["1280x800", "375x812"],
      contract,
    });

    expect(report.violations).toEqual([]);
    expect(report.summary.passed).toBe(true);
    expect(report.summary.errorCount).toBe(0);
    expect(report.summary.warningCount).toBe(0);
    expect(report.summary.widgetsDiscovered).toBeGreaterThanOrEqual(4);
    expect(report.durationMs).toBeLessThan(2000);
  });
});
