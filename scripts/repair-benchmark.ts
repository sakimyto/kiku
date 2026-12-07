import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyStaticFixes } from "../src/autofix.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { runStaticCheck } from "../src/static-check.ts";
import type { CompiledContract, KikuOracleReport } from "../src/types.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");

interface RepairState {
  contrastFixed: boolean;
  badgeContrastFixed: boolean;
  tapFixed: boolean;
  focusRingFixed: boolean;
  clipFixed: boolean;
  zIndexFixed: boolean;
  focusTrapFixed: boolean;
  nestedEscapeFixed: boolean;
}

function renderInteractiveBuggyHtml(state: RepairState): string {
  const noteColor = state.contrastFixed ? "#09090b" : "#a1a1aa"; // #a1a1aa on #f4f4f5 fails 4.5:1 (22 repeated instances)
  const badgeColor = state.badgeContrastFixed ? "#09090b" : "#ca8a04"; // #ca8a04 on #fef9c3 fails 4.5:1 (2nd distinct root cause)
  const tinyStyle = state.tapFixed
    ? "min-width: 44px; min-height: 44px; padding: 10px 14px; font-size: 14px; background: #fff; color: #09090b; border: 1px solid #52525b;"
    : "width: 16px; height: 16px; padding: 0; font-size: 10px; background: #fff; color: #09090b; border: 1px solid #52525b;";
  const ringCss = state.focusRingFixed
    ? ".action-btn:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 2px; }"
    : ".action-btn:focus, .action-btn:focus-visible { outline: none; box-shadow: none; }";
  const headerZ = state.zIndexFixed ? 20 : 500;
  const dialogZ = state.zIndexFixed ? 50 : 10;
  const cardOverflow = state.clipFixed ? "visible" : "hidden";
  const popoverPos = state.clipFixed ? "fixed; top: 140px; left: 16px" : "absolute; top: 40px; left: 8px";
  const nestedStopProp = state.nestedEscapeFixed ? "e.stopPropagation();" : "";

  const dialogScript = state.focusTrapFixed
    ? `
      dlgBtn.addEventListener("click", () => {
        dlg.setAttribute("data-open", "");
        dlgBtn.setAttribute("aria-expanded", "true");
        document.getElementById("dlg-inner").focus();
      });
      dlg.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          dlg.removeAttribute("data-open");
          dlgBtn.setAttribute("aria-expanded", "false");
          dlgBtn.focus();
        } else if (e.key === "Tab") {
          const items = [
            document.getElementById("dlg-inner"),
            document.getElementById("dlg-nested-btn"),
            document.getElementById("dlg-close"),
          ];
          if (e.shiftKey && document.activeElement === items[0]) { e.preventDefault(); items[items.length - 1].focus(); }
          else if (!e.shiftKey && document.activeElement === items[items.length - 1]) { e.preventDefault(); items[0].focus(); }
        }
      });
      document.getElementById("dlg-close").addEventListener("click", () => {
        dlg.removeAttribute("data-open");
        dlgBtn.setAttribute("aria-expanded", "false");
        dlgBtn.focus();
      });`
    : `
      dlgBtn.addEventListener("click", () => {
        dlg.setAttribute("data-open", "");
        dlgBtn.setAttribute("aria-expanded", "true");
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && dlg.hasAttribute("data-open")) {
          dlg.removeAttribute("data-open");
          dlgBtn.setAttribute("aria-expanded", "false");
          document.body.focus();
        }
      });`;

  const nestedPopScript = `
      const nestedBtn = document.getElementById("dlg-nested-btn");
      const nestedPanel = document.getElementById("dlg-nested-panel");
      nestedBtn.addEventListener("click", () => {
        const open = nestedPanel.hasAttribute("data-open");
        if (open) { nestedPanel.removeAttribute("data-open"); nestedBtn.setAttribute("aria-expanded", "false"); }
        else { nestedPanel.setAttribute("data-open", ""); nestedBtn.setAttribute("aria-expanded", "true"); nestedPanel.focus(); }
      });
      nestedPanel.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && nestedPanel.hasAttribute("data-open")) {
          ${nestedStopProp}
          nestedPanel.removeAttribute("data-open");
          nestedBtn.setAttribute("aria-expanded", "false");
          nestedBtn.focus();
        }
      });`;

  const repeatedNotes = Array.from(
    { length: 22 },
    (_, i) => `    <p id="note-${i + 1}" class="note">Notification rule ${i + 1} synced from workspace.</p>`
  ).join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Closed-Loop Repair Benchmark</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, sans-serif; background: #f4f4f5; color: #09090b; }
    header { position: sticky; top: 0; z-index: ${headerZ}; background: #18181b; color: #fafafa; padding: 12px 16px; }
    main { padding: 16px; display: flex; flex-direction: column; gap: 16px; }
    h1 { font-size: 24px; margin: 0; }
    .note { color: ${noteColor}; font-size: 14px; margin: 0; max-width: 39em; }
    .warn-badge { display: inline-block; padding: 4px 10px; border-radius: 6px; background: #fef9c3; color: ${badgeColor}; font-size: 14px; }
    .action-btn { min-height: 44px; min-width: 44px; padding: 10px 14px; background: #1d4ed8; color: #fff; border: none; border-radius: 8px; }
    ${ringCss}
    .tiny-trigger { ${tinyStyle} }
    .clip-wrap { overflow: ${cardOverflow}; position: relative; height: 60px; padding: 8px; background: #fff; border: 1px solid #d4d4d8; }
    .pop-trigger { min-height: 44px; min-width: 44px; padding: 8px 12px; }
    .pop-trigger:focus-visible, .tiny-trigger:focus-visible, #dlg-trigger:focus-visible { outline: 2px solid #1d4ed8; }
    .pop-panel { display: none; position: ${popoverPos}; width: 200px; height: 100px; background: #fff; border: 1px solid #18181b; padding: 10px; z-index: 40; }
    .pop-panel[data-open] { display: block; }
    .dlg-panel { display: none; position: fixed; top: 10px; left: 20px; width: 280px; background: #fff; border: 1px solid #18181b; padding: 16px; z-index: ${dialogZ}; }
    .dlg-panel[data-open] { display: block; }
    .dlg-nested-panel { display: none; position: fixed; top: 180px; left: 36px; width: 220px; background: #fff; border: 1px solid #18181b; padding: 10px; z-index: 80; }
    .dlg-nested-panel[data-open] { display: block; }
    .dlg-btn { min-height: 44px; min-width: 44px; padding: 8px 12px; }
    .dlg-btn:focus-visible { outline: 2px solid #1d4ed8; }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { transition-duration: 0ms !important; animation-duration: 0ms !important; }
    }
  </style>
</head>
<body>
  <header>Repair Benchmark Header</header>
  <main>
    <h1>Account Settings</h1>
${repeatedNotes}
    <div><span id="warn-badge" class="warn-badge">Expiring soon</span></div>
    <div style="display:flex; gap:12px; align-items:center;">
      <button id="save-btn" class="action-btn">Save</button>
      <button id="tiny-btn" class="tiny-trigger" aria-label="Help">?</button>
    </div>
    <div class="clip-wrap" data-role="popover">
      <button id="pop-trigger" class="pop-trigger" data-slot="trigger" aria-haspopup="true" aria-controls="pop-panel" aria-expanded="false">Filter</button>
      <div id="pop-panel" class="pop-panel" data-slot="panel">Filter options inside popover</div>
    </div>
    <div data-role="dialog">
      <button id="dlg-trigger" class="dlg-btn" data-slot="trigger" aria-haspopup="dialog" aria-controls="dlg-panel" aria-expanded="false">Open Dialog</button>
      <div id="dlg-panel" class="dlg-panel" data-slot="panel" role="dialog" aria-modal="true" tabindex="-1">
        <h2>Confirm Action</h2>
        <button id="dlg-inner" class="dlg-btn">Confirm</button>
        <button id="dlg-nested-btn" class="dlg-btn" aria-haspopup="true" aria-controls="dlg-nested-panel" aria-expanded="false">Details</button>
        <div id="dlg-nested-panel" class="dlg-nested-panel" tabindex="-1">Nested popover info</div>
        <button id="dlg-close" class="dlg-btn" data-slot="close" aria-label="Close">Close</button>
      </div>
    </div>
  </main>
  <script>
    const popBtn = document.getElementById("pop-trigger");
    const popPanel = document.getElementById("pop-panel");
    popBtn.addEventListener("click", () => {
      const open = popPanel.hasAttribute("data-open");
      if (open) { popPanel.removeAttribute("data-open"); popBtn.setAttribute("aria-expanded", "false"); }
      else { popPanel.setAttribute("data-open", ""); popBtn.setAttribute("aria-expanded", "true"); }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && popPanel.hasAttribute("data-open")) {
        popPanel.removeAttribute("data-open");
        popBtn.setAttribute("aria-expanded", "false");
        popBtn.focus();
      }
    });
    const dlgBtn = document.getElementById("dlg-trigger");
    const dlg = document.getElementById("dlg-panel");
    ${dialogScript}
    ${nestedPopScript}
  </script>
</body>
</html>`;
}

/** Deterministic closed-loop agent simulator reading ONLY KikuOracleReport violations & rootCauses. */
function patchFromOracleReport(report: KikuOracleReport, state: RepairState): void {
  for (const v of report.violations) {
    switch (v.code) {
      case "COMPUTED_CONTRAST_FAIL":
        if (v.fixHint.suggestedActions.some((a) => a.includes("text-ink-"))) {
          if (v.target.selector === "#warn-badge" || v.measured.effectiveBg === "rgb(254, 249, 195)") {
            state.badgeContrastFixed = true;
          } else {
            state.contrastFixed = true;
          }
        }
        break;
      case "TAP_TARGET_TOO_SMALL":
        state.tapFixed = true;
        break;
      case "FOCUS_RING_INVISIBLE":
        state.focusRingFixed = true;
        break;
      case "ANCESTOR_CLIPPING":
        state.clipFixed = true;
        break;
      case "OVERLAY_OCCLUDED":
        state.zIndexFixed = true;
        break;
      case "FOCUS_NOT_MOVED_IN":
      case "FOCUS_TRAP_ESCAPE":
      case "FOCUS_NOT_RESTORED":
      case "ESCAPE_NOT_CLOSED":
        state.focusTrapFixed = true;
        break;
      case "NESTED_ESCAPE_CLOSED_PARENT":
        state.nestedEscapeFixed = true;
        break;
    }
  }
}

export async function runClosedLoopRepairBenchmark() {
  const tmp = mkdtempSync(join(tmpdir(), "kiku-repair-bench-"));
  let currentState: RepairState = {
    contrastFixed: false,
    badgeContrastFixed: false,
    tapFixed: false,
    focusRingFixed: false,
    clipFixed: false,
    zIndexFixed: false,
    focusTrapFixed: false,
    nestedEscapeFixed: false,
  };

  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/repair") {
        return new Response(renderInteractiveBuggyHtml(currentState), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      return new Response("Not found", { status: 404 });
    },
  });

  const engine = new KikuOracleEngine();

  try {
    const contract: CompiledContract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });

    // 1. Static closed-loop benchmark (kiku check -> kiku check --fix -> kiku check)
    const tsxCopy = join(tmp, "SettingsPage.tsx");
    copyFileSync(join(FIXTURES, "broken-app", "SettingsPage.tsx"), tsxCopy);
    const manifestPath = join(tmp, "manifest.json");

    const staticBefore = runStaticCheck({ contract, files: [tsxCopy], cwd: tmp, manifestPath });
    const staticBeforeErrors = staticBefore.diagnostics.filter((d) => d.severity === "error").length;

    const fixRes = applyStaticFixes({
      files: [tsxCopy],
      diagnostics: staticBefore.diagnostics,
      contract,
      cwd: tmp,
      write: true,
    });

    const staticAfter = runStaticCheck({ contract, files: [tsxCopy], cwd: tmp, manifestPath });
    const staticAfterErrors = staticAfter.diagnostics.filter((d) => d.severity === "error").length;
    const antiHackRegressions = staticAfter.diagnostics.filter(
      (d) => d.code === "ANTI_HACK_REGRESSION"
    ).length;

    // 2. Runtime closed-loop benchmark (verify -> patch from violations -> verify until 0 errors)
    await engine.ensureBrowser();
    const baseUrl = `http://127.0.0.1:${server.port}/repair`;
    const turns: {
      turn: number;
      errorCount: number;
      violationCodes: string[];
      rootCauseCount: number;
      fixedCount: number;
      newlyIntroducedCount: number;
      reportTokens: number;
    }[] = [];

    let totalOracleTokens = 0;
    let newlyIntroducedTotal = 0;
    let maxFixedSeen = 0;

    for (let turn = 0; turn < 5; turn++) {
      const report = await engine.verify({
        url: baseUrl,
        viewports: ["1280x800", "375x812"],
        contract,
      });
      const json = JSON.stringify(report);
      const reportTokens = Math.ceil(json.length / 4);
      totalOracleTokens += reportTokens;
      const newlyCount = report.delta?.newlyIntroduced.length ?? 0;
      newlyIntroducedTotal += newlyCount;
      maxFixedSeen = Math.max(maxFixedSeen, report.delta?.fixed.length ?? 0);

      turns.push({
        turn,
        errorCount: report.summary.errorCount,
        violationCodes: report.violations.map((v) => v.code),
        rootCauseCount: report.rootCauses?.length ?? 0,
        fixedCount: report.delta?.fixed.length ?? 0,
        newlyIntroducedCount: newlyCount,
        reportTokens,
      });

      if (report.summary.errorCount === 0) break;
      patchFromOracleReport(report, currentState);
    }

    const initialHtmlChars = readFileSync(join(FIXTURES, "broken-app", "index.html"), "utf8").length;
    const turnCount = turns.length;
    const convergedToZero = (turns[turns.length - 1]?.errorCount ?? 1) === 0;

    return {
      measuredAt: new Date().toISOString(),
      staticClosedLoop: {
        beforeErrors: staticBeforeErrors,
        afterErrors: staticAfterErrors,
        fixesApplied: fixRes.fixesApplied,
        antiHackRegressions,
        pass: staticAfterErrors < staticBeforeErrors && fixRes.fixesApplied >= 3 && antiHackRegressions === 0,
      },
      runtimeClosedLoop: {
        initialErrors: turns[0]?.errorCount ?? 0,
        initialRootCauses: turns[0]?.rootCauseCount ?? 0,
        finalErrors: turns[turns.length - 1]?.errorCount ?? -1,
        repairIterations: Math.max(0, turnCount - 1),
        totalVerifyCalls: turnCount,
        maxDeltaFixed: maxFixedSeen,
        newlyIntroducedTotal,
        totalOracleTokensAcrossAllTurns: totalOracleTokens,
        sampleFixtureHtmlTokens: Math.ceil(initialHtmlChars / 4),
        turns,
        pass:
          convergedToZero &&
          newlyIntroducedTotal === 0 &&
          turnCount === 2 &&
          (turns[0]?.rootCauseCount ?? 0) >= 1 &&
          (turns[0]?.reportTokens ?? 9999) <= 2000,
      },
    };
  } finally {
    await engine.close();
    server.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const result = await runClosedLoopRepairBenchmark();
  console.log(JSON.stringify(result, null, 2));
  if (!result.staticClosedLoop.pass || !result.runtimeClosedLoop.pass) {
    process.exit(1);
  }
}
