import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseContractBoundary } from "../src/contract.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { runStaticCheck } from "../src/static-check.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");

let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";
let engine: KikuOracleEngine;
let graphqlPostCount = 0;
let mutatePostCount = 0;

beforeAll(async () => {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/api/graphql" && req.method === "POST") {
        graphqlPostCount++;
        return Response.json({ data: { ready: true } });
      }
      if (url.pathname === "/api/mutate" && req.method === "POST") {
        mutatePostCount++;
        return Response.json({ mutated: true });
      }
      if (url.pathname === "/broken") {
        return new Response(readFileSync(join(FIXTURES, "broken-app", "index.html"), "utf8"), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      if (url.pathname === "/clean") {
        return new Response(readFileSync(join(FIXTURES, "clean-app", "index.html"), "utf8"), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      if (url.pathname === "/antihack") {
        return new Response(readFileSync(join(FIXTURES, "anti-hack-app", "index.html"), "utf8"), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      return new Response("Not found", { status: 404 });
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

describe("kiku verify (runtime state-crawl oracle)", () => {
  test("detects >= 9 of 10 intentional UI and interaction bugs on broken-app", async () => {
    const report = await engine.verify({
      url: `${baseUrl}/broken`,
      viewports: ["1280x800", "375x812"],
    });

    const codes = new Set(report.violations.map((v) => v.code));
    const targetTen = [
      "COMPUTED_CONTRAST_FAIL",
      "FOCUS_RING_INVISIBLE",
      "TAP_TARGET_TOO_SMALL",
      "TEXT_OVERFLOW_CLIP",
      "ELEMENT_OVERLAP",
      "HORIZONTAL_SCROLL",
      "VIEWPORT_CLIPPING",
      "ANCESTOR_CLIPPING",
      "OVERLAY_OCCLUDED",
      "FOCUS_NOT_MOVED_IN",
      "FOCUS_TRAP_ESCAPE",
      "FOCUS_NOT_RESTORED",
      "REDUCED_MOTION_IGNORED",
    ] as const;

    const detected = targetTen.filter((c) => codes.has(c));
    expect(report.summary.passed).toBe(false);
    expect(detected.length).toBe(targetTen.length);
    expect(report.durationMs).toBeLessThan(2000);
    expect(Math.ceil(JSON.stringify(report).length / 4)).toBeLessThanOrEqual(2000);
  });

  test("achieves 0 false positives on clean realistic app while preserving initial GraphQL POST and blocking probe mutations", async () => {
    graphqlPostCount = 0;
    mutatePostCount = 0;

    const report = await engine.verify({
      url: `${baseUrl}/clean`,
      viewports: ["1280x800", "375x812"],
      blockMutations: "probe-only",
    });

    expect(report.violations.filter((v) => v.severity === "error")).toEqual([]);
    expect(report.summary.passed).toBe(true);
    expect(report.summary.widgetsDiscovered).toBeGreaterThanOrEqual(3);
    expect(report.summary.skippedComplexBackgroundCount).toBeGreaterThan(0);
    expect(report.durationMs).toBeLessThan(2000);

    // Probe-only safety: initial GraphQL POST ran, mutation POST during click was blocked
    expect(graphqlPostCount).toBeGreaterThanOrEqual(2);
    expect(mutatePostCount).toBe(0);
  });

  test("single widget probe runs under 500ms", async () => {
    const report = await engine.verify({
      url: `${baseUrl}/broken`,
      viewports: ["375x812"],
      targetSelector: "#vp-pop-trigger",
    });

    expect(report.violations.some((v) => v.code === "VIEWPORT_CLIPPING")).toBe(true);
    expect(report.durationMs).toBeLessThan(500);
  });

  test("detects ANTI_HACK_REGRESSION when live DOM adds ignore attrs or drops manifest widgets", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-oracle-ah-"));
    try {
      const manifestPath = join(tmp, "manifest.json");
      const contract = await parseContractBoundary({
        designMdPath: join(FIXTURES, "DESIGN.md"),
        themeCssPath: join(FIXTURES, "theme.css"),
        contractPath: join(FIXTURES, "kiku.contract.ts"),
      });

      runStaticCheck({
        contract,
        files: [join(FIXTURES, "clean-app", "CleanPage.tsx")],
        cwd: ROOT,
        manifestPath,
        acceptBaseline: true,
      });

      const report = await engine.verify({
        url: `${baseUrl}/antihack`,
        viewports: ["1280x800"],
        manifestPath,
      });

      const antiHack = report.violations.filter((v) => v.code === "ANTI_HACK_REGRESSION");
      expect(antiHack.length).toBeGreaterThanOrEqual(2);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
