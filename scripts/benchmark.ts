import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildShowcaseHtml } from "../examples/showcase-app/build-showcase.ts";
import { emitContractCss, transformSource } from "../src/compiler.ts";
import { formatCompactContract, parseContractBoundary } from "../src/contract.ts";
import { liftSourceFiles } from "../src/lift.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { runStaticCheck } from "../src/static-check.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");

function median(nums: number[]): number {
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0
    ? Number(((s[mid - 1]! + s[mid]!) / 2).toFixed(2))
    : Number(s[mid]!.toFixed(2));
}

function buildFiftyRowTableHtml(): string {
  const rows = Array.from({ length: 50 }, (_, idx) => {
    const i = idx + 1;
    const isLast = i === 50;
    const panelStyle = isLast
      ? "display:none; position:fixed; bottom:-40px; right:16px; width:180px; background:#fff; border:1px solid #000; padding:10px; z-index:40;"
      : "display:none; position:fixed; top:100px; left:16px; width:180px; background:#fff; border:1px solid #000; padding:10px; z-index:40;";
    return `<tr><td>Row ${i}</td><td><button class="row-menu-btn" data-kiku-src="Table.tsx:18" aria-haspopup="menu" aria-controls="rm-${i}" aria-expanded="false">...</button><div id="rm-${i}" role="menu" style="${panelStyle}"><button role="menuitem">Edit</button></div></td></tr>`;
  }).join("");
  return `<!doctype html><html><head><meta charset="utf-8" /><style>button{min-width:44px;min-height:44px;}button:focus-visible{outline:2px solid #1d4ed8;}[role="menu"][data-open]{display:block!important;}</style></head><body><main><table><tbody>${rows}</tbody></table></main><script>document.querySelectorAll(".row-menu-btn").forEach((b)=>{const m=document.getElementById(b.getAttribute("aria-controls"));b.addEventListener("click",()=>{m.setAttribute("data-open","");b.setAttribute("aria-expanded","true");});document.addEventListener("keydown",(e)=>{if(e.key==="Escape"&&m.hasAttribute("data-open")){m.removeAttribute("data-open");b.setAttribute("aria-expanded","false");b.focus();}});});</script></body></html>`;
}

async function main() {
  let graphqlHits = 0;
  let mutationHits = 0;

  let showcaseHtml = "";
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
      if (url.pathname === "/table50") {
        return new Response(buildFiftyRowTableHtml(), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      if (url.pathname === "/showcase") {
        return new Response(showcaseHtml, {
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

    // 2. Runtime bug detection (13-bug benchmark) + warm latency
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

    // 5. 50-row table representative sampling benchmark
    const tableReport = await engine.verify({
      url: `${baseUrl}/table50`,
      viewports: ["1280x800", "375x812"],
      contract,
    });

    // 6. Compiler kiku-native output & compact contract size
    const cleanTsx = readFileSync(join(FIXTURES, "clean-app", "CleanPage.tsx"), "utf8");
    const transformed = transformSource(
      cleanTsx,
      join(FIXTURES, "clean-app", "CleanPage.tsx"),
      contract,
      { devInstrumentation: false, cwd: ROOT }
    );
    const emittedNative = emitContractCss(contract, {
      backend: "kiku-native",
      usedUtilities: transformed.usedUtilities,
    });
    const compactText = formatCompactContract(contract);

    // 7. Showcase zero-Tailwind app verify + kiku lift reduction
    const builtShowcase = buildShowcaseHtml(contract);
    showcaseHtml = builtShowcase.html;
    const showcaseReport = await engine.verify({
      url: `${baseUrl}/showcase`,
      viewports: ["1280x800", "375x812"],
      contract,
    });

    const { writeFileSync } = await import("node:fs");
    const liftSamplePath = join(tmp, "LiftBench.tsx");
    writeFileSync(
      liftSamplePath,
      `export function LiftBench() {
  return <button className="inline-flex items-center justify-center rounded-md bg-surface-accent text-ink-on-accent px-4 py-2 text-sm w-full md:w-auto">Save</button>;
}`
    );
    const liftRes = liftSourceFiles({
      files: [liftSamplePath],
      contract,
      cwd: tmp,
      write: false,
    });

    // 8. Anti-hack resistance (static + runtime)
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
          pass: runtimeDetected.length === expectedRuntimeBugs.length && !lastBrokenReport.partial,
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
          table50VerifyMs: tableReport.durationMs,
          pass:
            median(staticTimes) <= 200 &&
            median(verifyTimes) < 2000 &&
            median(probeTimes) < 500 &&
            tableReport.durationMs < 2000,
        },
        table50Sampling: {
          widgetsSampled: tableReport.summary.widgetsDiscovered,
          caughtRow50Clipping: tableReport.violations.some((v) => v.code === "VIEWPORT_CLIPPING"),
          pass:
            tableReport.summary.widgetsDiscovered === 2 &&
            tableReport.violations.some((v) => v.code === "VIEWPORT_CLIPPING"),
        },
        compilerAndCompactContext: {
          kikuNativeCssBytes: emittedNative.bytes,
          emittedRoleRules: emittedNative.emittedRoleRules,
          emittedLayoutRules: emittedNative.emittedLayoutRules,
          compactContractChars: compactText.length,
          compactContractEstTokens: Math.ceil(compactText.length / 4),
          liftTokenReductionPct: liftRes.tokenReductionPct,
          pass: emittedNative.bytes > 0 && compactText.length <= 1200 && liftRes.tokenReductionPct > 50,
        },
        showcaseZeroTailwind: {
          cssBytes: builtShowcase.cssBytes,
          widgetsDiscovered: showcaseReport.summary.widgetsDiscovered,
          errorCount: showcaseReport.summary.errorCount,
          warningCount: showcaseReport.summary.warningCount,
          durationMs: showcaseReport.durationMs,
          pass:
            showcaseReport.summary.passed &&
            showcaseReport.summary.errorCount === 0 &&
            showcaseReport.summary.warningCount === 0 &&
            showcaseReport.summary.widgetsDiscovered >= 4 &&
            showcaseReport.durationMs < 2000,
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
    if (!summary.metrics.bugDetection.pass || !summary.metrics.falsePositiveRate.pass ||
        !summary.metrics.payloadAndSafety.withinTokenBudget) process.exitCode = 1;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    await engine.close();
    server.stop(true);
  }
}

await main();
