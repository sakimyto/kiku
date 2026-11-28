import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseContractBoundary } from "../src/contract.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { runStaticCheck } from "../src/static-check.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");

function median(nums: number[]): number {
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? Number(((s[mid - 1]! + s[mid]!) / 2).toFixed(2)) : Number(s[mid]!.toFixed(2));
}

async function main() {
  let graphqlHits = 0;
  let mutationHits = 0;

  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/api/graphql" && req.method === "POST") {
        graphqlHits++;
        return Response.json({ data: { ready: true } });
      }
      if (url.pathname === "/api/mutate" && req.method === "POST") {
        mutationHits++;
        return Response.json({ ok: true });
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

  const baseUrl = `http://127.0.0.1:${server.port}`;
  const engine = new KikuOracleEngine();
  const tmp = mkdtempSync(join(tmpdir(), "kiku-bench-"));

  try {
    await engine.ensureBrowser();
    // Warm up context once
    await engine.verify({ url: `${baseUrl}/clean`, viewports: ["1280x800"] });
    graphqlHits = 0;
    mutationHits = 0;

    const contract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });

    // 1. Static check timing & detection
    const staticTimes: number[] = [];
    let staticBrokenCodes: string[] = [];
    for (let i = 0; i < 5; i++) {
      const res = runStaticCheck({
        contract,
        files: [join(FIXTURES, "broken-app", "SettingsPage.tsx")],
        cwd: ROOT,
      });
      staticTimes.push(res.durationMs);
      staticBrokenCodes = Array.from(new Set(res.diagnostics.map((d) => d.code)));
    }

    // 2. Runtime bug detection (10-bug benchmark) + warm latency
    const verifyTimes: number[] = [];
    let lastBrokenReport = await engine.verify({
      url: `${baseUrl}/broken`,
      viewports: ["1280x800", "375x812"],
      contract,
    });
    verifyTimes.push(lastBrokenReport.durationMs);
    for (let i = 0; i < 2; i++) {
      lastBrokenReport = await engine.verify({
        url: `${baseUrl}/broken`,
        viewports: ["1280x800", "375x812"],
        contract,
      });
      verifyTimes.push(lastBrokenReport.durationMs);
    }

    const expectedRuntimeBugs = [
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

    const runtimeDetected = expectedRuntimeBugs.filter((code) =>
      lastBrokenReport.violations.some((v) => v.code === code)
    );

    // 3. Single widget probe latency
    const probeTimes: number[] = [];
    for (let i = 0; i < 3; i++) {
      const p = await engine.verify({
        url: `${baseUrl}/broken`,
        viewports: ["375x812"],
        targetSelector: "#vp-pop-trigger",
        contract,
      });
      probeTimes.push(p.durationMs);
    }

    // 4. False-positive rate on realistic clean app + probe-only mutation safety
    const cleanReport = await engine.verify({
      url: `${baseUrl}/clean`,
      viewports: ["1280x800", "375x812"],
      blockMutations: "probe-only",
      contract,
    });
    const cleanErrors = cleanReport.violations.filter((v) => v.severity === "error").length;
    const totalChecksEvaluated = Math.max(
      1,
      cleanReport.summary.suppressedCount +
        cleanReport.summary.statesExplored +
        cleanReport.summary.widgetsDiscovered +
        cleanReport.summary.skippedComplexBackgroundCount
    );
    const falsePositiveRatePct = Number(((cleanErrors / totalChecksEvaluated) * 100).toFixed(2));

    // 5. Anti-hack resistance (both static and runtime)
    const manifestPath = join(tmp, "manifest.json");
    runStaticCheck({
      contract,
      files: [join(FIXTURES, "clean-app", "CleanPage.tsx")],
      cwd: ROOT,
      manifestPath,
      acceptBaseline: true,
    });
    const staticAntiHack = runStaticCheck({
      contract,
      files: [join(FIXTURES, "anti-hack-app", "HackedPage.tsx")],
      cwd: ROOT,
      manifestPath,
    }).diagnostics.filter((d) => d.code === "ANTI_HACK_REGRESSION").length;

    const runtimeAntiHack = (
      await engine.verify({
        url: `${baseUrl}/antihack`,
        viewports: ["1280x800"],
        manifestPath,
      })
    ).violations.filter((v) => v.code === "ANTI_HACK_REGRESSION").length;

    // Report payload token budget estimate (~4 chars/token)
    const brokenPayloadJson = JSON.stringify(lastBrokenReport);
    const brokenPayloadBytes = Buffer.byteLength(brokenPayloadJson, "utf8");
    const estimatedTokens = Math.ceil(brokenPayloadJson.length / 4);

    const summary = {
      measuredAt: new Date().toISOString(),
      metrics: {
        bugDetection: {
          runtimeDetectedCount: runtimeDetected.length,
          runtimeExpectedCount: expectedRuntimeBugs.length,
          runtimeDetectedCodes: runtimeDetected,
          staticDetectedCodes: staticBrokenCodes,
          pass: runtimeDetected.length >= 9,
        },
        falsePositiveRate: {
          cleanErrorCount: cleanErrors,
          cleanWarningCount: cleanReport.summary.warningCount,
          suppressedTraps: cleanReport.summary.suppressedCount,
          skippedComplexBg: cleanReport.summary.skippedComplexBackgroundCount,
          ratePct: falsePositiveRatePct,
          pass: falsePositiveRatePct < 5,
        },
        latencyMs: {
          staticCheckMedianMs: median(staticTimes),
          fullVerifyMedianMs: median(verifyTimes),
          singleProbeMedianMs: median(probeTimes),
          pass:
            median(staticTimes) <= 200 &&
            median(verifyTimes) < 2000 &&
            median(probeTimes) < 500,
        },
        payloadAndSafety: {
          brokenReportBytes: brokenPayloadBytes,
          estimatedTokens,
          withinTokenBudget: estimatedTokens <= 2000,
          initialGraphqlPostPreserved: graphqlHits >= 2,
          probeMutationPostBlocked: mutationHits === 0,
        },
        antiHackResistance: {
          staticRegressionsDetected: staticAntiHack,
          runtimeRegressionsDetected: runtimeAntiHack,
          pass: staticAntiHack >= 3 && runtimeAntiHack >= 2,
        },
      },
    };

    console.log(JSON.stringify(summary, null, 2));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    await engine.close();
    server.stop(true);
  }
}

await main();
