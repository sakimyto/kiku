import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatCompactContract, parseContractBoundary } from "../src/contract.ts";
import { formatOracleSarif } from "../src/formatters.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { parseSourceHint, proposeRuntimeFixFromText } from "../src/propose-fix.ts";
import { runStaticCheck } from "../src/static-check.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");

let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";
let engine: KikuOracleEngine;
let graphqlPostCount = 0;
let mutatePostCount = 0;
let dynamicPageHtml = "";

function buildFiftyRowTableHtml(): string {
  const rows = Array.from({ length: 50 }, (_, idx) => {
    const i = idx + 1;
    const isLast = i === 50;
    const panelStyle = isLast
      ? "display:none; position:fixed; bottom:-40px; right:16px; width:180px; background:#fff; border:1px solid #000; padding:10px; z-index:40;"
      : "display:none; position:fixed; top:100px; left:16px; width:180px; background:#fff; border:1px solid #000; padding:10px; z-index:40;";
    return `<tr>
      <td>Row ${i}</td>
      <td>
        <button class="row-menu-btn" data-kiku-src="Table.tsx:18" aria-haspopup="menu" aria-controls="row-menu-${i}" aria-expanded="false">...</button>
        <div id="row-menu-${i}" role="menu" style="${panelStyle}">
          <button role="menuitem">Edit ${i}</button>
        </div>
      </td>
    </tr>`;
  }).join("\n");

  return `<!doctype html>
<html>
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
  body { margin: 0; font-family: system-ui, sans-serif; }
  button { min-width: 44px; min-height: 44px; }
  button:focus-visible { outline: 2px solid #1d4ed8; }
  [role="menu"][data-open] { display: block !important; }
</style>
</head>
<body>
  <main><table><tbody>${rows}</tbody></table></main>
  <script>
    document.querySelectorAll(".row-menu-btn").forEach((btn) => {
      const id = btn.getAttribute("aria-controls");
      const menu = document.getElementById(id);
      btn.addEventListener("click", () => {
        menu.setAttribute("data-open", "");
        btn.setAttribute("aria-expanded", "true");
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && menu.hasAttribute("data-open")) {
          menu.removeAttribute("data-open");
          btn.setAttribute("aria-expanded", "false");
          btn.focus();
        }
      });
    });
  </script>
</body>
</html>`;
}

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
      if (url.pathname === "/api/delayed-panel") {
        return new Promise((resolve) =>
          setTimeout(() => resolve(Response.json({ ready: true })), 60)
        );
      }
      if (url.pathname === "/src/components/IconButton.tsx") {
        // Simulate transformed React 19 dev JS where JSX originally on TSX line 2 compiles onto JS line 7 col 12.
        const sourceMap = {
          version: 3,
          sources: ["IconButton.tsx"],
          mappings: ";;;;;;WACI",
        };
        const dataUri = `data:application/json;base64,${Buffer.from(JSON.stringify(sourceMap)).toString("base64")}`;
        const compiledJs = [
          'import { jsxDEV } from "react/jsx-dev-runtime";',
          "export function IconButton() {",
          "  // transformed wrapper lines",
          "  const props = { id: 'react19-icon-btn', type: 'button' };",
          "  const child = jsxDEV('svg', { width: 16, height: 16 });",
          "  return (",
          "           jsxDEV('button', { ...props, children: child })",
          "  );",
          "}",
          `//# sourceMappingURL=${dataUri}`,
        ].join("\n");
        return new Response(compiledJs, {
          headers: { "content-type": "application/javascript; charset=utf-8" },
        });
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
      if (url.pathname === "/dynamic") {
        return new Response(dynamicPageHtml, {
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
  test("detects all intentional UI and interaction bugs on broken-app and returns contract ink reverse-lookup suggestions", async () => {
    const contract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });

    const report = await engine.verify({
      url: `${baseUrl}/broken`,
      viewports: ["1280x800", "375x812"],
      contract,
    });

    const codes = new Set(report.violations.map((v) => v.code));
    const targetBugs = [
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

    const detected = targetBugs.filter((c) => codes.has(c));
    expect(report.summary.passed).toBe(false);
    expect(detected.length).toBe(targetBugs.length);
    expect(report.durationMs).toBeLessThan(2000);
    expect(Math.ceil(JSON.stringify(report).length / 4)).toBeLessThanOrEqual(2000);

    // Reverse lookup suggestion from effectiveBg should recommend concrete contract ink token
    const contrastV = report.violations.find((v) => v.code === "COMPUTED_CONTRAST_FAIL");
    expect(contrastV?.fixHint.suggestedActions[0]).toContain("text-ink-");
  });

  test("achieves 0 false positives on clean realistic app while preserving initial GraphQL POST and blocking probe mutations", async () => {
    graphqlPostCount = 0;
    mutatePostCount = 0;

    const report = await engine.verify({
      url: `${baseUrl}/clean`,
      viewports: ["1280x800", "375x812"],
      blockMutations: "probe-only",
    });

    expect(report.violations).toEqual([]);
    expect(report.summary.passed).toBe(true);
    expect(report.summary.widgetsDiscovered).toBeGreaterThanOrEqual(3);
    // Clean dark gradient (.hero-gradient) is now verified via rendered-pixel sampling rather than skipped
    expect(report.summary.skippedComplexBackgroundCount).toBe(0);
    expect(report.durationMs).toBeLessThan(2000);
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

  test("samples only first and last repeated triggers in a 50-row table and catches row-50 viewport clipping under 2s", async () => {
    const report = await engine.verify({
      url: `${baseUrl}/table50`,
      viewports: ["1280x800", "375x812"],
    });

    expect(report.summary.widgetsDiscovered).toBe(2);
    expect(report.violations.some((v) => v.code === "VIEWPORT_CLIPPING")).toBe(true);
    expect(report.durationMs).toBeLessThan(2000);
  });

  test("detects dark-mode-only contrast failure via Phase 0a rescan without full re-crawl", async () => {
    const contract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });

    dynamicPageHtml = `<!doctype html>
<html>
<head><meta charset="utf-8" />
<style>
  body { background: #ffffff; color: #09090b; }
  .dark body { background: #18181b; }
  .dark-broken { color: #09090b; }
  .dark .dark-broken { color: #27272a; }
</style>
</head>
<body><p class="dark-broken">Dark theme only contrast bug</p></body>
</html>`;

    const report = await engine.verify({
      url: `${baseUrl}/dynamic`,
      viewports: ["1280x800"],
      contract,
    });

    const darkFail = report.violations.find(
      (v) => v.code === "COMPUTED_CONTRAST_FAIL" && v.statePath.includes("theme:dark")
    );
    expect(darkFail).toBeDefined();
    expect(darkFail?.fixHint.suggestedActions[0]).toContain("text-ink-");
  });

  test("tracks delta (fixed, remaining, newlyIntroduced) across consecutive verify runs", async () => {
    const deltaUrl = `${baseUrl}/dynamic?case=delta`;
    dynamicPageHtml = `<!doctype html>
<html><head><meta charset="utf-8" /></head>
<body style="background:#fff">
  <p id="p1" style="color:#a1a1aa">Low contrast 1</p>
  <p id="p2" style="color:#a1a1aa">Low contrast 2</p>
</body></html>`;

    const run1 = await engine.verify({ url: deltaUrl, viewports: ["1280x800"] });
    expect(run1.delta).toBeUndefined();
    expect(run1.violations.length).toBe(2);

    // Fix #p1, keep #p2, introduce #p3
    dynamicPageHtml = `<!doctype html>
<html><head><meta charset="utf-8" /></head>
<body style="background:#fff">
  <p id="p1" style="color:#09090b">Fixed contrast 1</p>
  <p id="p2" style="color:#a1a1aa">Low contrast 2</p>
  <p id="p3" style="color:#d4d4d8">New low contrast 3</p>
</body></html>`;

    const run2 = await engine.verify({ url: deltaUrl, viewports: ["1280x800"] });
    expect(run2.delta?.fixed.length).toBe(1);
    expect(run2.delta?.remaining.length).toBe(1);
    expect(run2.delta?.newlyIntroduced.length).toBe(1);
  });

  test("detects AI slop 4 aesthetics violations and keyboard nav failures on tabs and menu", async () => {
    dynamicPageHtml = `<!doctype html>
<html><head><meta charset="utf-8" /><style>
  body { margin: 0; background: #fff; color: #09090b; }
  .card { border: 1px solid #d4d4d8; padding: 12px; background: #fff; }
  button, [role="tab"] { min-width: 44px; min-height: 44px; }
  button:focus-visible, [role="tab"]:focus-visible { outline: 2px solid #1d4ed8; }
</style></head>
<body>
  <h1 style="font-size:16px">Flat heading</h1>
  <p style="font-size:15px; width:1100px;">This is a very long desktop prose paragraph intentionally exceeding 75ch measure and more than eighty characters to verify aesthetics rule.</p>
  <div class="card"><div class="card"><div class="card">Too deep nested card</div></div></div>
  <button class="k-button--variant-primary">CTA 1</button>
  <button class="k-button--variant-primary">CTA 2</button>
  <button class="k-button--variant-primary">CTA 3</button>
  <div role="tablist">
    <button id="t1" role="tab" aria-selected="true" aria-controls="tp1">Tab 1</button>
    <button id="t2" role="tab" aria-selected="false" aria-controls="tp2">Tab 2</button>
  </div>
  <div id="tp1" role="tabpanel">Panel 1</div>
  <div id="tp2" role="tabpanel" hidden>Panel 2</div>
  <div>
    <button id="m-trig" aria-haspopup="menu" aria-controls="m-panel" aria-expanded="false">Menu</button>
    <div id="m-panel" role="menu" style="display:none; position:fixed; top:120px; left:20px; background:#fff; border:1px solid #000; padding:8px;">
      <button role="menuitem">Item A</button>
      <button role="menuitem">Item B</button>
    </div>
  </div>
  <script>
    const mt = document.getElementById("m-trig");
    const mp = document.getElementById("m-panel");
    mt.addEventListener("click", () => {
      mp.style.display = "block";
      mp.setAttribute("data-open", "");
      mt.setAttribute("aria-expanded", "true");
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && mp.hasAttribute("data-open")) {
        mp.style.display = "none";
        mp.removeAttribute("data-open");
        mt.setAttribute("aria-expanded", "false");
        mt.focus();
      }
    });
  </script>
</body></html>`;

    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=slop`,
      viewports: ["1280x800"],
    });

    const codes = new Set(report.violations.map((v) => v.code));
    expect(codes.has("DEEP_CARD_NESTING")).toBe(true);
    expect(codes.has("EXCESSIVE_PRIMARY_CTA")).toBe(true);
    expect(codes.has("FLAT_TYPE_HIERARCHY")).toBe(true);
    expect(codes.has("EXCESSIVE_PROSE_MEASURE")).toBe(true);
    expect(codes.has("KEYBOARD_NAV_BROKEN")).toBe(true);
  });

  test("detects UNBALANCED_GRID_ROW across 4 failure modes without false positives on balanced, bento-span, or sidebar grids", async () => {
    dynamicPageHtml = `<!doctype html><html lang="en"><head><style>
      body { font-family: sans-serif; color: #111; background: #fff; padding: 24px; }
      h1 { font-size: 36px; }
      p, h3 { margin: 0; }
      .grid2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px; margin-bottom: 32px; }
      .card { border: 1px solid #cbd5e1; border-radius: 12px; padding: 16px; background: #f8fafc; }
      .uneven { align-items: start; }
      .flexcol { display: flex; flex-direction: column; gap: 12px; }
      .foot { margin-top: auto; }
      .btn { display: inline-block; padding: 8px 16px; border: 1px solid #111; border-radius: 6px; }
      .tall-foot { padding: 18px 16px; border: 1px solid #111; border-radius: 6px; }
    </style></head><body>
      <h1>Grid balance audit</h1>
      <div id="g-uneven" class="grid2 uneven">
        <article class="card"><h3>Short card</h3><p>Short card content.</p></article>
        <article class="card"><h3>Tall card</h3><p>Line 1</p><p>Line 2</p><p>Line 3</p><p>Line 4</p><p>Line 5</p></article>
      </div>
      <div id="g-asym" class="grid2">
        <div class="flexcol"><p>Floating unboxed text next to a framed card.</p><span class="btn">Action</span></div>
        <div class="flexcol"><pre class="card" style="min-height: 140px; margin: 0;">git clone repo</pre><span class="btn">Copy</span></div>
      </div>
      <div id="g-footer" class="grid2">
        <article class="card flexcol"><h3>Left</h3><p>Left body text.</p><details class="tall-foot foot"><summary>Details</summary><p>More</p></details></article>
        <article class="card flexcol"><h3>Right</h3><p>Right body text.</p><button type="button" class="btn foot">Copy</button></article>
      </div>
      <div id="g-void" class="grid2">
        <article class="card flexcol"><h3>Sparse</h3><p>Short.</p><span class="btn foot">Action</span></article>
        <article class="card flexcol"><h3>Dense</h3><p>Row 1</p><p>Row 2</p><p>Row 3</p><p>Row 4</p><p>Row 5</p><p>Row 6</p><span class="btn foot">Action</span></article>
      </div>
      <div id="g-center-uneven" class="grid2" style="align-items: center;">
        <article class="card"><h3>Center short</h3><p>Short.</p></article>
        <article class="card"><h3>Center tall</h3><p>L1</p><p>L2</p><p>L3</p><p>L4</p></article>
      </div>
      <div id="g-unpinned-footer" class="grid2">
        <article class="card flexcol"><h3>Pinned</h3><p>L1</p><p>L2</p><p>L3</p><p>L4</p><button type="button" class="btn foot">Go</button></article>
        <article class="card flexcol"><h3>Unpinned</h3><p>Short.</p><button type="button" class="btn">Go</button></article>
      </div>
    </body></html>`;

    const brokenReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=grid-broken`,
      viewports: ["1280x800"],
    });
    const gridViolations = brokenReport.violations.filter((v) => v.code === "UNBALANCED_GRID_ROW");
    const reasonsBySelector = new Map(
      gridViolations.map((v) => [v.target.selector, v.measured?.reason]),
    );
    expect(reasonsBySelector.get("#g-uneven")).toBe("uneven-card-heights");
    expect(reasonsBySelector.get("#g-asym")).toBe("asymmetric-card-framing");
    expect(reasonsBySelector.get("#g-footer")).toBe("misaligned-row-footer");
    expect(reasonsBySelector.get("#g-void")).toBe("dead-vertical-void");
    expect(reasonsBySelector.get("#g-center-uneven")).toBe("uneven-card-heights");
    expect(reasonsBySelector.get("#g-unpinned-footer")).toBe("misaligned-row-footer");

    dynamicPageHtml = `<!doctype html><html lang="en"><head><style>
      body { font-family: sans-serif; color: #111; background: #fff; padding: 24px; }
      h1 { font-size: 36px; }
      p, h3, figure { margin: 0; }
      .grid2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px; align-items: stretch; margin-bottom: 32px; position: relative; }
      .card { border: 1px solid #cbd5e1; border-radius: 12px; padding: 16px; background: #f8fafc; display: flex; flex-direction: column; gap: 12px; }
      .foot { margin-top: auto; }
      .btn { display: inline-block; padding: 8px 16px; border: 1px solid #111; border-radius: 6px; }
      .bento { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; margin-bottom: 32px; position: relative; }
      .span2 { grid-row: span 2; }
      .span3 { grid-row: span 3; }
      .sidebar-layout { display: grid; grid-template-columns: 200px 1fr; gap: 20px; margin-bottom: 32px; }
      .head-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
      .badge { padding: 2px 8px; border: 1px solid #94a3b8; border-radius: 999px; font-size: 12px; }
    </style></head><body>
      <h1>Clean grids</h1>
      <div id="g-ok" class="grid2">
        <div aria-hidden="true" style="position: absolute; inset: 0; pointer-events: none;"></div>
        <article class="card"><p>Balanced left card copy.</p><span class="btn foot">Left CTA</span></article>
        <article class="card"><p>Balanced right card copy.</p><span class="btn foot">Right CTA</span></article>
      </div>
      <div id="g-horiz-header" class="grid2">
        <article class="card">
          <div class="head-row"><div style="min-height: 92px;"><h3>Long wrapped card title</h3><p>Subtitle line</p></div><span class="badge">NEW</span></div>
          <p>Card body directly below header.</p>
        </article>
        <article class="card">
          <div class="head-row"><h3>Short title</h3><span class="badge">OK</span></div>
          <p>Row 1</p><p>Row 2</p><p>Row 3</p>
        </article>
      </div>
      <div id="g-single-child-sibling" class="grid2">
        <article class="card"><figure style="min-height: 180px;">Single media block</figure></article>
        <article class="card"><p>Caption 1</p><p style="margin-top: 72px;">Caption 2</p></article>
      </div>
      <div id="g-copy-form-split" class="grid2">
        <div><h3>Subscribe</h3><p>Editorial prose next to a framed form card should not trigger asymmetric framing.</p></div>
        <form class="card"><label>Email <input type="email" value="a@example.com" /></label><button type="submit" class="btn">Join</button></form>
      </div>
      <div id="g-prose-links" class="grid2">
        <article class="card"><h3>Left</h3><p style="width: 140px;">Read the <a href="#a">full technical reference documentation</a> for details.</p></article>
        <article class="card"><h3>Right</h3><p>Read the <a href="#b">guide</a>.</p></article>
      </div>
      <div id="g-inline-lead" class="grid2">
        <article class="card">
          <p style="width: 180px;"><strong>Lead note:</strong> this multi-line paragraph continues for several wrapped lines after an inline bold tag on line one so contentBottomPx must measure the full paragraph box.</p>
          <span class="badge">Meta A</span>
        </article>
        <article class="card">
          <p style="width: 180px;">Plain multi-line paragraph of matching length with no inline element on the first line so both cards share the exact same dense vertical rhythm.</p>
          <span class="badge">Meta B</span>
        </article>
      </div>
      <div id="g-block-prose" class="grid2">
        <article class="card" style="display: block;">
          <h3 style="margin-bottom: 24px;">Block A</h3>
          <p style="width: 140px;">Two wrapped lines of normal block prose at the bottom.</p>
        </article>
        <article class="card" style="display: block;">
          <h3 style="margin-bottom: 24px;">Block B</h3>
          <p style="margin-bottom: 24px;">Middle body line.</p>
          <p>Single bottom line.</p>
        </article>
      </div>
      <div id="g-wrapped-form-card" class="grid2">
        <div><h3>Contact sales</h3><p>Unframed editorial copy beside a framed card that wraps a form.</p></div>
        <div class="card"><h3>Send a message</h3><form style="min-height: 120px;"><label>Email <input type="email" value="b@example.com" /></label></form></div>
      </div>
      <section class="bento">
        <article class="card span2"><p>Feature tile spanning 2 rows.</p></article>
        <article class="card"><p>Top right.</p></article>
        <article class="card" style="padding: 8px; height: 40px;"><p>Compact lower tile</p></article>
      </section>
      <section id="g-span-2-vs-3" class="bento">
        <article class="card span2" style="min-height: 140px;"><p>Span 2</p></article>
        <article class="card span3" style="min-height: 220px;"><p>Span 3</p></article>
        <article class="card" style="min-height: 70px;"><p>Bottom left</p></article>
      </section>
      <div class="sidebar-layout">
        <div><p>Sidebar list</p><p>Item 1</p><p>Item 2</p></div>
        <article class="card"><p>Main detail pane content.</p></article>
      </div>
      <div data-kiku-ignore>
        <div class="grid2" style="align-items: start;">
          <article class="card"><h3>Ignored short</h3><p>Short.</p></article>
          <article class="card"><h3>Ignored tall</h3><p>L1</p><p>L2</p><p>L3</p><p>L4</p></article>
        </div>
      </div>
    </body></html>`;

    const cleanReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=grid-clean`,
      viewports: ["1280x800"],
    });
    expect(cleanReport.violations.filter((v) => v.code === "UNBALANCED_GRID_ROW")).toEqual([]);
  });

  test("detects BROKEN_MEDIA, TOUCH_TARGET_CROWDING, and HEADING_HIERARCHY_BROKEN with zero false positives on clean controls", async () => {
    const svgImg = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#2563eb"/></svg>')}`;
    dynamicPageHtml = `<!doctype html><html><head><title>Wave 3 Audit</title><style>
      body { font-family: system-ui, sans-serif; margin: 24px; color: #111; background: #fff; }
      .tight-bar { display: flex; gap: 1px; align-items: center; }
      .tight-btn { width: 28px; height: 28px; border: 1px solid #333; background: #fff; color: #111; }
    </style></head><body>
      <main>
        <h1>Primary Title</h1>
        <h1>Duplicate Title</h1>
        <h3>Skipped Level Heading</h3>
        <img id="broken-img" src="http://127.0.0.1:1/missing.png" alt="missing" width="80" height="80" />
        <img id="broken-svg-404" src="${baseUrl}/missing-asset.svg" alt="missing svg" width="80" height="80" />
        <img id="broken-svg-data" src="data:image/svg+xml,not-an-svg" alt="malformed svg" width="80" height="80" />
        <img id="squashed-img" src="${svgImg}" alt="squashed" style="width: 100px; height: 200px;" />
        <details><summary>Reveal broken image</summary><img id="details-broken" src="http://127.0.0.1:1/closed-details.png" alt="inside details" width="80" height="80" /></details>
        <div class="tight-bar">
          <button id="t1" class="tight-btn">A</button>
          <button id="t2" class="tight-btn">B</button>
          <button id="t3" class="tight-btn">C</button>
        </div>
        <div class="tight-bar" style="margin-top: 16px;">
          <button id="small-first" class="tight-btn">S</button>
          <button id="big-second" style="width: 140px; height: 28px; border: 1px solid #333; background: #fff; color: #111;">Wide Button</button>
        </div>
      </main>
    </body></html>`;

    const brokenReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=wave3-broken`,
      viewports: ["1280x800"],
    });
    const mediaFindings = brokenReport.violations.filter((v) => v.code === "BROKEN_MEDIA");
    expect(mediaFindings.some((v) => v.measured["reason"] === "broken-image" && v.target.selector.includes("broken-img"))).toBe(true);
    expect(mediaFindings.some((v) => v.measured["reason"] === "broken-image" && v.target.selector.includes("broken-svg-404"))).toBe(true);
    expect(mediaFindings.some((v) => v.measured["reason"] === "broken-image" && v.target.selector.includes("broken-svg-data"))).toBe(true);
    expect(mediaFindings.some((v) => v.measured["reason"] === "aspect-ratio-distortion")).toBe(true);
    // Image inside closed <details> must not be flagged on initial scan, and IS caught once the oracle opens <details>.
    const detailsMedia = mediaFindings.filter((v) => v.target.selector.includes("details-broken"));
    expect(detailsMedia.some((v) => v.statePath.includes("initial"))).toBe(false);
    expect(detailsMedia.some((v) => v.statePath.some((s) => s.startsWith("click(")))).toBe(true);

    const crowdFindings = brokenReport.violations.filter((v) => v.code === "TOUCH_TARGET_CROWDING");
    expect(crowdFindings.length).toBeGreaterThanOrEqual(3);
    expect(crowdFindings.some((v) => v.target.selector.includes("t3"))).toBe(true);
    expect(crowdFindings.some((v) => v.target.selector.includes("small-first"))).toBe(true);
    expect(crowdFindings.some((v) => v.target.selector.includes("big-second"))).toBe(false);
    expect(crowdFindings[0]!.measured["axis"]).toBe("horizontal");

    const headingFindings = brokenReport.violations.filter((v) => v.code === "HEADING_HIERARCHY_BROKEN");
    expect(headingFindings.some((v) => v.measured["reason"] === "multiple-h1")).toBe(true);
    expect(headingFindings.some((v) => v.measured["reason"] === "skipped-level")).toBe(true);
    expect(headingFindings.some((v) => v.measured["reason"] === "missing-html-lang")).toBe(true);

    const fluidSvg = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#2563eb"/></svg>')}`;
    dynamicPageHtml = `<!doctype html><html lang="en"><head><style>
      body { font-family: system-ui, sans-serif; margin: 24px; color: #111; background: #fff; }
      .spaced-bar { display: flex; gap: 8px; align-items: center; margin-bottom: 12px; }
      .btn { min-width: 32px; height: 32px; padding: 0 12px; border: 1px solid #333; background: #fff; color: #111; }
      .big-bar { display: flex; gap: 0; margin-bottom: 12px; }
      .big-btn { width: 48px; height: 48px; border: 1px solid #333; background: #fff; color: #111; }
      .search { display: flex; gap: 0; }
    </style></head><body>
      <main>
        <h1>Clean Page</h1>
        <div role="heading">ARIA default level-2 heading</div>
        <h3 role="heading" aria-level="2">Explicit aria-level 2</h3>
        <h3>Subsection</h3>
        <h5 role="presentation">Decorative non-heading</h5>
        <img src="${svgImg}" alt="clean cover" style="width: 100px; height: 100px; object-fit: cover;" />
        <img src="${svgImg}" alt="natural" style="width: 200px; height: 100px;" />
        <img src="${svgImg}" alt="padded natural" style="width: 200px; height: 100px; padding: 0 40px; box-sizing: content-box;" />
        <img src="${svgImg}" alt="rotated natural" style="width: 200px; height: 100px; transform: rotate(90deg);" />
        <img src="${fluidSvg}" alt="fluid svg" style="width: 80px; height: 40px;" />
        <div style="display: none;"><img src="http://127.0.0.1:1/hidden-ancestor.png" alt="hidden" width="80" height="80" /></div>
        <img src="http://127.0.0.1:1/ignored.png" alt="" aria-hidden="true" />
        <div class="spaced-bar">
          <button class="btn">One</button>
          <button class="btn">Two</button>
        </div>
        <div class="big-bar">
          <button class="big-btn">L</button>
          <button class="big-btn">R</button>
        </div>
        <div class="search">
          <input aria-label="Search" style="height: 32px;" />
          <button class="btn">Go</button>
        </div>
        <p>Read <a href="#a">alpha</a> and <a href="#b">beta</a> inline.</p>
      </main>
    </body></html>`;

    const cleanReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=wave3-clean`,
      viewports: ["1280x800"],
    });
    expect(cleanReport.violations.filter((v) => v.code === "BROKEN_MEDIA")).toEqual([]);
    expect(cleanReport.violations.filter((v) => v.code === "TOUCH_TARGET_CROWDING")).toEqual([]);
    expect(cleanReport.violations.filter((v) => v.code === "HEADING_HIERARCHY_BROKEN")).toEqual([]);
  });

  test("detects MISSING_ACCESSIBLE_NAME and BROKEN_ARIA_REFERENCE with zero false positives on accessible controls", async () => {
    const svgImg = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#2563eb"/></svg>')}`;
    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Wave 4 Name Audit</title><style>
      body { font-family: system-ui, sans-serif; margin: 24px; color: #111; background: #fff; }
      button, a, input, select { min-height: 36px; margin: 8px; }
    </style></head><body>
      <main>
        <h1>A11y Name Audit</h1>
        <button id="icon-only-btn" type="button"><svg width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6"/></svg></button>
        <div id="unnamed-switch" role="switch" tabindex="0" aria-checked="false" style="width: 44px; height: 28px; border: 1px solid #333;"></div>
        <div id="unnamed-slider" role="slider" tabindex="0" aria-valuenow="50" style="width: 120px; height: 24px; border: 1px solid #333;"></div>
        <span id="empty-ref-label"></span>
        <button id="empty-lby-btn" type="button" aria-labelledby="empty-ref-label">Save</button>
        <input id="empty-lby-input" type="text" aria-labelledby="empty-ref-label" aria-label="Fallback ignored" />
        <a id="empty-link" href="#settings"><svg width="16" height="16" aria-hidden="true"><rect width="12" height="12"/></svg></a>
        <input id="placeholder-only-input" type="email" placeholder="you@example.com" />
        <label><select id="unlabeled-select"><option>US</option><option>JP</option></select></label>
        <label for="hidden-lbl-input" style="display: none;">Hidden Label</label>
        <input id="hidden-lbl-input" type="text" />
        <img id="no-alt-img" src="${svgImg}" width="40" height="40" />
      </main>
    </body></html>`;

    const nameReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=wave4-name-broken`,
      viewports: ["1280x800"],
    });
    const nameFindings = nameReport.violations.filter((v) => v.code === "MISSING_ACCESSIBLE_NAME");
    expect(nameFindings.some((v) => v.measured["reason"] === "unlabeled-control" && v.target.selector.includes("icon-only-btn"))).toBe(true);
    expect(nameFindings.some((v) => v.measured["reason"] === "unlabeled-control" && v.target.selector.includes("unnamed-switch"))).toBe(true);
    expect(nameFindings.some((v) => v.measured["reason"] === "unlabeled-input" && v.target.selector.includes("unnamed-slider"))).toBe(true);
    expect(nameFindings.some((v) => v.measured["reason"] === "unlabeled-control" && v.target.selector.includes("empty-lby-btn"))).toBe(true);
    expect(nameFindings.some((v) => v.measured["reason"] === "unlabeled-input" && v.target.selector.includes("empty-lby-input"))).toBe(true);
    expect(nameFindings.some((v) => v.measured["reason"] === "unlabeled-control" && v.target.selector.includes("empty-link"))).toBe(true);
    expect(nameFindings.some((v) => v.measured["reason"] === "unlabeled-input" && v.target.selector.includes("placeholder-only-input"))).toBe(true);
    expect(nameFindings.some((v) => v.measured["reason"] === "unlabeled-input" && v.target.selector.includes("unlabeled-select"))).toBe(true);
    expect(nameFindings.some((v) => v.measured["reason"] === "unlabeled-input" && v.target.selector.includes("hidden-lbl-input"))).toBe(true);
    expect(nameFindings.some((v) => v.measured["reason"] === "missing-img-alt" && v.target.selector.includes("no-alt-img"))).toBe(true);

    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Wave 4 Ref Audit</title><style>
      body { font-family: system-ui, sans-serif; margin: 24px; color: #111; background: #fff; }
      button, input { min-height: 36px; margin: 8px; }
    </style></head><body>
      <main>
        <h1>A11y Ref Audit</h1>
        <section id="dangling-labelledby" aria-labelledby="missing-heading-id"><p>Body text.</p></section>
        <input id="dangling-describedby" type="text" aria-label="Coupon" aria-describedby="missing-help-id" />
        <label id="orphan-label" for="missing-input-id">Orphan label</label>
        <label id="padded-for-label" for=" padded-id ">Padded label</label>
        <input id="padded-id" type="text" aria-label="Padded ok" />
        <button id="expanded-dangling-ctrl" type="button" aria-expanded="true" aria-controls="missing-panel-id">Menu</button>
        <button id="selected-tab-dangling" type="button" role="tab" aria-selected="true" aria-controls="missing-tab-panel">Tab 1</button>
        <span id="dup-hint">Hint A</span>
        <span id="dup-hint">Hint B</span>
        <input id="dup-ref-input" type="text" aria-label="Username" aria-describedby="dup-hint" />
      </main>
    </body></html>`;

    const refReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=wave4-ref-broken`,
      viewports: ["1280x800"],
    });
    const refFindings = refReport.violations.filter((v) => v.code === "BROKEN_ARIA_REFERENCE");
    expect(refFindings.some((v) => v.measured["reason"] === "dangling-reference" && v.measured["attribute"] === "aria-labelledby" && v.measured["referencedId"] === "missing-heading-id")).toBe(true);
    expect(refFindings.some((v) => v.measured["reason"] === "dangling-reference" && v.measured["attribute"] === "aria-describedby" && v.measured["referencedId"] === "missing-help-id")).toBe(true);
    expect(refFindings.some((v) => v.measured["reason"] === "dangling-reference" && v.measured["attribute"] === "for" && v.measured["referencedId"] === "missing-input-id")).toBe(true);
    expect(refFindings.some((v) => v.measured["reason"] === "dangling-reference" && v.measured["attribute"] === "for" && v.measured["referencedId"] === " padded-id ")).toBe(true);
    expect(refFindings.some((v) => v.measured["reason"] === "dangling-reference" && v.measured["attribute"] === "aria-controls" && v.measured["referencedId"] === "missing-panel-id")).toBe(true);
    expect(refFindings.some((v) => v.measured["reason"] === "dangling-reference" && v.measured["attribute"] === "aria-controls" && v.measured["referencedId"] === "missing-tab-panel")).toBe(true);
    expect(refFindings.some((v) => v.measured["reason"] === "duplicate-id" && v.measured["referencedId"] === "dup-hint" && v.measured["matchCount"] === 2)).toBe(true);

    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Wave 4 Clean A11y</title><style>
      body { font-family: system-ui, sans-serif; margin: 24px; color: #111; background: #fff; }
      .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
      button, a, input, select { min-height: 36px; margin: 8px; }
    </style></head><body>
      <main>
        <h1 id="page-title">Clean A11y</h1>
        <section aria-labelledby="page-title">
          <button type="button" aria-label="Close"><svg width="16" height="16" aria-hidden="true"><path d="M2 2 L14 14"/></svg></button>
          <button type="button"><svg width="16" height="16" aria-hidden="true"></svg><span class="sr-only">Settings</span></button>
          <button type="button"><svg width="16" height="16"><title>Search</title><circle cx="8" cy="8" r="6"/></svg></button>
          <img id="direct-brand-img" src="${svgImg}" alt="Acme Brand" width="40" height="40" />
          <a href="#brand" aria-labelledby="direct-brand-img"><svg width="16" height="16" aria-hidden="true"></svg></a>
          <a href="#home"><img src="${svgImg}" alt="Home logo" width="40" height="40" /></a>
          <label for="ok-email">Email</label>
          <input id="ok-email" type="email" aria-describedby="email-hint" />
          <p id="email-hint">We never share your email.</p>
          <label><input type="checkbox" /> Remember me</label>
          <input type="submit" />
          <input type="reset" />
          <input type="button" value="Apply" role="button" />
          <form id="clobber-form"><input type="hidden" name="id" value="123" /><p>Form content</p></form>
          <div aria-labelledby="clobber-form"><p>References clobbered form id cleanly.</p></div>
          <div style="display: contents; overflow: hidden;"><p>Text inside display:contents with overflow:hidden remains measurable.</p></div>
          <img src="${svgImg}" alt="" width="40" height="40" />
          <img src="${svgImg}" role="presentation" width="40" height="40" />
          <button type="button" aria-expanded="false" aria-controls="lazy-unmounted-panel">Lazy Portal Trigger</button>
          <button type="button" aria-expanded="true" aria-controls="mounted-panel">Open Panel</button>
          <div id="mounted-panel"><p>Panel content</p></div>
          <article style="height: 80px; overflow: auto; border: 1px solid #333; padding: 8px; margin-bottom: 12px;">
            <p>Scrollable line one inside container.</p>
            <p>Scrollable line two inside container.</p>
            <p>Scrollable line three clipped below the scroll viewport.</p>
            <p>Scrollable line four clipped below the scroll viewport.</p>
          </article>
          <p>Following paragraph right below scroll container must never false-positive as ELEMENT_OVERLAP.</p>
          <div style="display: none;"><button type="button"></button><input type="text" /></div>
          <div data-kiku-ignore><button type="button"></button><label for="ignored-id">Ignored</label></div>
        </section>
      </main>
    </body></html>`;

    const cleanReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=wave4-a11y-clean`,
      viewports: ["1280x800"],
    });
    expect(cleanReport.violations.filter((v) => v.code === "MISSING_ACCESSIBLE_NAME")).toEqual([]);
    expect(cleanReport.violations.filter((v) => v.code === "BROKEN_ARIA_REFERENCE")).toEqual([]);
    expect(cleanReport.violations.filter((v) => v.code === "ELEMENT_OVERLAP")).toEqual([]);

    // Open Shadow DOM: per-root ID scoping + Shadow DOM accessible name & ARIA reference parity
    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Shadow A11y Audit</title></head><body>
      <main>
        <h1>Shadow A11y</h1>
        <span id="light-only">Outer Light Label</span>
        <div id="card-a"></div>
        <div id="card-b"></div>
        <div id="slotted-ok">Save Slotted</div>
        <div id="slotted-fallback"></div>
        <div id="slotted-hidden"><span style="display:none">Hidden Slotted</span></div>
        <button id="collapse-svg-btn" type="button" style="width:48px;height:48px"><svg width="16" height="16"><title aria-hidden="true">Hidden</title><text style="visibility:collapse">HiddenText</text></svg></button>
      </main>
      <script>
        const a = document.getElementById("card-a").attachShadow({ mode: "open" });
        a.innerHTML = \`
          <span id="shared-title">Save Card A</span>
          <button id="ok-a" type="button" aria-labelledby="shared-title" style="width:48px;height:48px"></button>
          <button id="bad-cross" type="button" aria-labelledby="light-only" style="width:48px;height:48px"></button>
        \`;
        const b = document.getElementById("card-b").attachShadow({ mode: "open" });
        b.innerHTML = \`
          <span id="shared-title">Save Card B</span>
          <button id="ok-b" type="button" aria-labelledby="shared-title" style="width:48px;height:48px"></button>
          <span id="dup-in-b">One</span><span id="dup-in-b">Two</span>
          <button id="bad-dup" type="button" aria-describedby="dup-in-b" style="width:48px;height:48px">Act</button>
        \`;
        document.getElementById("slotted-ok").attachShadow({ mode: "open" }).innerHTML =
          '<button type="button" style="width:48px;height:48px"><slot></slot></button>';
        document.getElementById("slotted-fallback").attachShadow({ mode: "open" }).innerHTML =
          '<button type="button" style="width:48px;height:48px"><slot>Default Action</slot></button>';
        document.getElementById("slotted-hidden").attachShadow({ mode: "open" }).innerHTML =
          '<button type="button" style="width:48px;height:48px"><slot></slot></button>';
      </script>
    </body></html>`;

    const shadowReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=shadow-dom-a11y`,
      viewports: ["1280x800"],
    });
    const shadowMissing = shadowReport.violations.filter((v) => v.code === "MISSING_ACCESSIBLE_NAME");
    const shadowRefs = shadowReport.violations.filter((v) => v.code === "BROKEN_ARIA_REFERENCE");
    // Cross-shadow reference fails both accessible name and ARIA ref; hidden SVG title/collapsed text and hidden slotted text fail accessible name
    expect(shadowMissing.some((v) => v.target.selector.includes("#card-a >>>"))).toBe(true);
    expect(shadowMissing.some((v) => v.target.selector.includes("#collapse-svg-btn"))).toBe(true);
    expect(shadowMissing.some((v) => v.target.selector.includes("#slotted-hidden >>>"))).toBe(true);
    expect(shadowRefs.some((v) => v.target.selector.includes("#card-a >>>") && v.measured["reason"] === "dangling-reference")).toBe(true);
    expect(shadowRefs.some((v) => v.target.selector.includes("#card-b >>>") && v.measured["reason"] === "duplicate-id")).toBe(true);
    // Same-shadow aria-labelledby, slotted light-DOM text, slot fallback text, and matching IDs in separate shadow roots produce zero false positives
    expect(shadowMissing.filter((v) => v.target.selector.includes("#card-a >>>"))).toHaveLength(1);
    expect(shadowMissing.some((v) => v.target.selector.includes("#card-b >>>"))).toBe(false);
    expect(shadowMissing.some((v) => v.target.selector.includes("#slotted-ok >>>"))).toBe(false);
    expect(shadowMissing.some((v) => v.target.selector.includes("#slotted-fallback >>>"))).toBe(false);
    expect(shadowRefs.filter((v) => v.target.selector.includes("#card-b >>>"))).toHaveLength(1);
  });

  test("detects POSITIVE_TABINDEX, NESTED_INTERACTIVE, and INVALID_ARIA_STATE with zero false positives", async () => {
    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Wave 5 Audit</title><style>
      body { font-family: system-ui, sans-serif; margin: 24px; color: #111; background: #fff; }
      button, a, input { min-height: 36px; margin: 8px; }
    </style></head><body>
      <main>
        <h1>Wave 5 Audit</h1>
        <button id="pos-tab" type="button" tabindex="3">Jump Focus</button>
        <span id="hidden-pos-tab" aria-hidden="true" tabindex="2">Hidden Jump</span>
        <a id="outer-link" href="#pricing"><button id="inner-btn" type="button">Nested Buy</button></a>
        <div id="outer-role-btn" role="button" tabindex="0"><input id="inner-check" type="checkbox" aria-label="Agree" /></div>
        <button id="bad-expanded" type="button" aria-expanded="yes">Menu</button>
        <span id="bad-hidden" aria-hidden="1">Icon</span>
        <div id="bad-live" aria-live="normal">Status</div>
        <button id="bad-pressed" type="button" aria-pressed="on">Mute</button>
        <div id="shadow-host" role="button" tabindex="0"></div>
      </main>
      <script>
        const sr = document.getElementById("shadow-host").attachShadow({ mode: "open" });
        sr.innerHTML = '<button id="shadow-btn" type="button" tabindex="4" aria-expanded="active">Shadow Inner</button>';
      </script>
    </body></html>`;

    const brokenReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=wave5-broken`,
      viewports: ["1280x800"],
    });
    const tabFindings = brokenReport.violations.filter((v) => v.code === "POSITIVE_TABINDEX");
    expect(tabFindings.some((v) => v.target.selector.includes("pos-tab") && v.measured["tabindex"] === 3)).toBe(true);
    expect(tabFindings.some((v) => v.target.selector.includes("hidden-pos-tab") && v.measured["tabindex"] === 2)).toBe(true);
    expect(tabFindings.some((v) => v.target.selector.includes("#shadow-host >>>") && v.measured["tabindex"] === 4)).toBe(true);

    const nestFindings = brokenReport.violations.filter((v) => v.code === "NESTED_INTERACTIVE");
    expect(nestFindings.some((v) => v.target.selector.includes("inner-btn") && v.measured["outerTag"] === "a")).toBe(true);
    expect(nestFindings.some((v) => v.target.selector.includes("inner-check") && v.measured["outerTag"] === "div")).toBe(true);
    expect(nestFindings.some((v) => v.target.selector.includes("#shadow-host >>>") && v.measured["outerSelector"] === "#shadow-host")).toBe(true);

    const ariaFindings = brokenReport.violations.filter((v) => v.code === "INVALID_ARIA_STATE");
    expect(ariaFindings.some((v) => v.target.selector.includes("bad-expanded") && v.measured["attribute"] === "aria-expanded" && v.measured["value"] === "yes")).toBe(true);
    expect(ariaFindings.some((v) => v.target.selector.includes("bad-hidden") && v.measured["attribute"] === "aria-hidden" && v.measured["value"] === "1")).toBe(true);
    expect(ariaFindings.some((v) => v.target.selector.includes("bad-live") && v.measured["attribute"] === "aria-live" && v.measured["value"] === "normal")).toBe(true);
    expect(ariaFindings.some((v) => v.target.selector.includes("bad-pressed") && v.measured["attribute"] === "aria-pressed" && v.measured["value"] === "on")).toBe(true);
    expect(ariaFindings.some((v) => v.target.selector.includes("#shadow-host >>>") && v.measured["attribute"] === "aria-expanded" && v.measured["value"] === "active")).toBe(true);

    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Wave 5 Clean</title><style>
      body { font-family: system-ui, sans-serif; margin: 24px; color: #111; background: #fff; }
      button, a, input { min-height: 36px; margin: 8px; }
    </style></head><body>
      <main>
        <h1>Wave 5 Clean</h1>
        <button type="button" tabindex="0" aria-expanded="false" aria-pressed="mixed" aria-haspopup="menu">Toggle</button>
        <div tabindex="-1" aria-live="polite" aria-atomic="true">Polite live status</div>
        <span aria-hidden="undefined">Valid undefined aria-hidden</span>
        <a href="#docs" aria-current="page">Docs</a>
        <label><input type="checkbox" aria-checked="true" /> Enabled</label>
        <details open><summary>Section <a href="/docs">Documentation</a></summary><div><button type="button">Inside details body is valid</button></div></details>
        <div data-kiku-ignore><button tabindex="5" aria-expanded="yes">Ignored</button></div>
      </main>
    </body></html>`;

    const cleanReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=wave5-clean`,
      viewports: ["1280x800"],
    });
    expect(cleanReport.violations.filter((v) => v.code === "POSITIVE_TABINDEX")).toEqual([]);
    expect(cleanReport.violations.filter((v) => v.code === "NESTED_INTERACTIVE")).toEqual([]);
    expect(cleanReport.violations.filter((v) => v.code === "INVALID_ARIA_STATE")).toEqual([]);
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

  test("detects WCAG 2.2 FOCUS_OBSCURED under sticky headers and fixed footers with zero false positives when scroll-padding is set", async () => {
    const makeFocusPage = (withScrollPadding: boolean) => `<!doctype html><html lang="en"><head><title>Focus Obscured</title><style>
      * { box-sizing: border-box; }
      ${withScrollPadding ? "html { scroll-padding-top: 96px; scroll-padding-bottom: 96px; }" : ""}
      body { margin: 0; font-family: system-ui, sans-serif; color: #111; background: #fff; }
      header { position: sticky; top: 0; height: 76px; background: #185044; color: #fff; padding: 16px; z-index: 40; }
      header a { color: #fff; display: inline-block; padding: 8px 12px; }
      header a:focus-visible, button:focus-visible { outline: 3px solid #0059be; outline-offset: 2px; }
      main { padding: 16px 16px ${withScrollPadding ? "120px" : "16px"}; }
      .item { height: 110px; display: flex; align-items: flex-start; padding-top: 8px; }
      button { height: 40px; padding: 8px 16px; }
      footer { position: fixed; left: 0; right: 0; bottom: 0; height: 76px; background: #111827; color: #fff; padding: 16px; z-index: 40; }
    </style></head><body>
      <header id="sticky-nav"><a id="nav-home" href="#top">Home</a></header>
      <main>
        ${Array.from({ length: 12 }, (_, i) => `<div class="item"><button id="item-${i + 1}" type="button">Action ${i + 1}</button></div>`).join("")}
      </main>
      <footer id="fixed-cta">Cookie consent bar</footer>
    </body></html>`;

    // 1. Broken: sticky top header + fixed bottom CTA bar without scroll-padding obscures focused buttons during Tab & Shift+Tab
    dynamicPageHtml = makeFocusPage(false);
    const brokenReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=focus-obscured-broken`,
      viewports: ["1280x800"],
    });
    const obscured = brokenReport.violations.filter((v) => v.code === "FOCUS_OBSCURED");
    expect(obscured.some((v) => v.measured["obscuredBy"] === "#fixed-cta")).toBe(true);
    expect(obscured.some((v) => v.measured["obscuredBy"] === "#sticky-nav")).toBe(true);
    // Links inside the sticky header itself must never false-positive
    expect(obscured.some((v) => v.target.selector === "#nav-home")).toBe(false);

    // 2. Clean: same layout with scroll-padding-top/bottom + safe bottom padding produces 0 FOCUS_OBSCURED
    dynamicPageHtml = makeFocusPage(true);
    const cleanReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=focus-obscured-clean`,
      viewports: ["1280x800"],
    });
    expect(cleanReport.violations.filter((v) => v.code === "FOCUS_OBSCURED")).toEqual([]);

    // 3. 0% FP guards: transparent fixed wrapper AND partial coverage (37px of a 40px button covered, 3px still visible)
    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Focus Obscured 0% FP Guards</title><style>
      * { box-sizing: border-box; }
      body { margin: 0; font-family: system-ui, sans-serif; color: #111; background: #fff; }
      button:focus-visible { outline: 3px solid #0059be; }
      #transparent-layer { position: fixed; inset: 0; background: transparent; z-index: 20; }
      #partial-header { position: fixed; top: 0; left: 0; right: 0; height: 37px; background: #185044; color: #fff; z-index: 30; }
      #partially-visible { position: absolute; top: 0; left: 24px; height: 40px; padding: 8px 16px; }
      #under-transparent { position: absolute; top: 120px; left: 24px; height: 40px; padding: 8px 16px; }
    </style></head><body>
      <div id="transparent-layer"></div>
      <header id="partial-header">Header</header>
      <main>
        <button id="partially-visible" type="button">Bottom 3px visible</button>
        <button id="under-transparent" type="button">Under transparent layer</button>
      </main>
    </body></html>`;

    const fpGuardReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=focus-obscured-fp-guards`,
      viewports: ["1280x800"],
    });
    expect(fpGuardReport.violations.filter((v) => v.code === "FOCUS_OBSCURED")).toEqual([]);
  });

  test("detects NESTED_ESCAPE_CLOSED_PARENT when Escape closes both nested popover and parent dialog without false positives on isolated layers", async () => {
    // 1. Broken: Escape listener on window closes both parent dialog and nested popover at once
    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Nested Escape Broken</title><style>
      body { font-family: system-ui, sans-serif; margin: 24px; color: #111; background: #fff; }
      button { padding: 10px 16px; }
      button:focus-visible { outline: 3px solid #0059be; }
      #dlg { position: fixed; top: 80px; left: 80px; width: 360px; padding: 20px; background: #fff; border: 2px solid #111; z-index: 50; }
      #pop { position: fixed; top: 150px; left: 100px; width: 220px; padding: 12px; background: #f8fafc; border: 1px solid #334155; z-index: 60; }
      [hidden] { display: none !important; }
    </style></head><body>
      <main>
        <h1>Nested Escape Broken</h1>
        <button id="open-dlg" type="button" aria-haspopup="dialog" aria-controls="dlg" aria-expanded="false">Open Dialog</button>
        <div id="dlg" role="dialog" aria-modal="true" aria-label="Settings" hidden>
          <button id="open-pop" type="button" aria-haspopup="true" aria-controls="pop" aria-expanded="false">More Options</button>
          <div id="pop" role="region" aria-label="Options" hidden>
            <button id="pop-action" type="button">Archive</button>
          </div>
          <button id="close-dlg" type="button">Close</button>
        </div>
      </main>
      <script>
        const openDlg = document.getElementById("open-dlg");
        const dlg = document.getElementById("dlg");
        const openPop = document.getElementById("open-pop");
        const pop = document.getElementById("pop");
        const popAction = document.getElementById("pop-action");
        const closeDlg = document.getElementById("close-dlg");
        openDlg.addEventListener("click", () => {
          dlg.hidden = false;
          openDlg.setAttribute("aria-expanded", "true");
          openPop.focus();
        });
        openPop.addEventListener("click", () => {
          pop.hidden = false;
          openPop.setAttribute("aria-expanded", "true");
          popAction.focus();
        });
        closeDlg.addEventListener("click", () => {
          dlg.hidden = true;
          openDlg.setAttribute("aria-expanded", "false");
          openDlg.focus();
        });
        // Bug: parent dialog and nested popover both listen on document without checking top-most layer
        document.addEventListener("keydown", (e) => {
          if (e.key === "Escape") {
            if (!pop.hidden) { pop.hidden = true; openPop.setAttribute("aria-expanded", "false"); }
            if (!dlg.hidden) { dlg.hidden = true; openDlg.setAttribute("aria-expanded", "false"); openDlg.focus(); }
          }
        });
      </script>
    </body></html>`;

    const brokenReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=nested-escape-broken`,
      viewports: ["1280x800"],
    });
    const cascade = brokenReport.violations.filter((v) => v.code === "NESTED_ESCAPE_CLOSED_PARENT");
    expect(cascade).toHaveLength(1);
    expect(cascade[0]!.target.selector).toBe("#dlg");
    expect(cascade[0]!.measured["childTriggerSelector"]).toBe("#open-pop");
    // Must not emit noisy cascade FOCUS_NOT_RESTORED for the hidden child trigger
    expect(brokenReport.violations.filter((v) => v.code === "FOCUS_NOT_RESTORED")).toEqual([]);

    // 2. Clean: Escape closes only the innermost popover first, restoring focus to #open-pop; second Escape closes #dlg
    dynamicPageHtml = dynamicPageHtml.replace(
      `if (!pop.hidden) { pop.hidden = true; openPop.setAttribute("aria-expanded", "false"); }
            if (!dlg.hidden) { dlg.hidden = true; openDlg.setAttribute("aria-expanded", "false"); openDlg.focus(); }`,
      `if (!pop.hidden) { pop.hidden = true; openPop.setAttribute("aria-expanded", "false"); openPop.focus(); return; }
            if (!dlg.hidden) { dlg.hidden = true; openDlg.setAttribute("aria-expanded", "false"); openDlg.focus(); }`
    );

    const cleanReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=nested-escape-clean`,
      viewports: ["1280x800"],
    });
    expect(cleanReport.violations.filter((v) => v.code === "NESTED_ESCAPE_CLOSED_PARENT")).toEqual([]);
    expect(cleanReport.violations.filter((v) => v.code === "ESCAPE_NOT_CLOSED")).toEqual([]);
    expect(cleanReport.violations.filter((v) => v.code === "FOCUS_NOT_RESTORED")).toEqual([]);
    expect(cleanReport.rootCauses).toBeUndefined();
  });

  test("groups repeated contrast and FOCUS_OBSCURED root causes without starving distinct causes within token budget", async () => {
    const notes = Array.from(
      { length: 25 },
      (_, i) => `<p id="muted-${i + 1}" class="muted">Repeated low-contrast row ${i + 1}</p>`
    ).join("\n");
    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Root Cause Grouping</title><style>
      * { box-sizing: border-box; }
      body { margin: 0; font-family: system-ui, sans-serif; background: #ffffff; color: #111111; }
      #sticky-hdr { position: sticky; top: 0; height: 120px; background: #0f172a; color: #ffffff; padding: 16px; z-index: 50; }
      main { padding: 0 16px 16px; }
      .muted { color: #b4b4b4; font-size: 14px; margin: 4px 0; line-height: 20px; }
      #badge-distinct { display: inline-block; padding: 4px 10px; background: #fef9c3; color: #ca8a04; font-size: 14px; }
      .btn { display: block; margin: 8px 0; height: 40px; min-width: 140px; padding: 8px 14px; background: #1d4ed8; color: #ffffff; border: none; }
      .btn:focus-visible { outline: 3px solid #f59e0b; outline-offset: 2px; }
    </style></head><body>
      <header id="sticky-hdr">Sticky Nav</header>
      <main>
        <button id="top-btn-1" class="btn" type="button">Action 1</button>
        <button id="top-btn-2" class="btn" type="button">Action 2</button>
        ${notes}
        <span id="badge-distinct">Distinct contrast bug</span>
        <button id="bottom-btn" class="btn" type="button">Bottom Action</button>
      </main>
    </body></html>`;

    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=root-cause-grouping`,
      viewports: ["1280x800"],
    });

    // Strict token budget invariant holds even with 25+ repeated findings + rootCauses summary.
    expect(JSON.stringify(report).length).toBeLessThanOrEqual(7880);

    // Anti-starvation: BOTH distinct contrast root causes appear in violations[] on Turn 1.
    const contrastViolations = report.violations.filter((v) => v.code === "COMPUTED_CONTRAST_FAIL");
    expect(contrastViolations.some((v) => v.target.selector === "#muted-1")).toBe(true);
    expect(contrastViolations.some((v) => v.target.selector === "#badge-distinct")).toBe(true);

    // Root-cause summary captures the full 25-item contrast group and multi-target sticky header group.
    expect(report.rootCauses).toBeDefined();
    const contrastGroup = report.rootCauses?.find((g) => g.code === "COMPUTED_CONTRAST_FAIL");
    expect(contrastGroup?.count).toBe(25);
    expect(contrastGroup?.affectedSelectors.length).toBeGreaterThanOrEqual(3);
    const obscuredGroup = report.rootCauses?.find((g) => g.code === "FOCUS_OBSCURED");
    expect(obscuredGroup?.sharedTarget).toBe("#sticky-hdr");
    expect(obscuredGroup?.count).toBeGreaterThanOrEqual(2);
  });

  test("detects dark-mode-only contrast bugs inside opened modals without false positives when dark surface is styled", async () => {
    const darkModalContract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });

    // 1. Broken: modal passes light mode (#09090b on #ffffff), but in dark mode text turns #f4f4f5 on unchanged #ffffff background
    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Dark Modal Contrast</title><style>
      body { margin: 24px; font-family: system-ui, sans-serif; background: #ffffff; color: #09090b; }
      html.dark body { background: #09090b; color: #f4f4f5; }
      button { min-height: 44px; min-width: 44px; padding: 10px 16px; background: #1d4ed8; color: #ffffff; border: none; }
      button:focus-visible { outline: 3px solid #b45309; outline-offset: 2px; }
      #dark-dlg { position: fixed; top: 80px; left: 80px; width: 320px; padding: 20px; background: #ffffff; color: #09090b; border: 1px solid #3f3f46; z-index: 50; }
      html.dark #dark-dlg { color: #f4f4f5; }
      [hidden] { display: none !important; }
    </style></head><body>
      <main>
        <h1>Dark Modal Contrast</h1>
        <button id="open-dark-dlg" type="button" aria-haspopup="dialog" aria-controls="dark-dlg" aria-expanded="false">Open Modal</button>
        <div id="dark-dlg" role="dialog" aria-modal="true" aria-label="Dark Settings" hidden>
          <p id="dark-dlg-copy">Invisible white text on white dialog in dark mode</p>
          <button id="close-dark-dlg" type="button">Close</button>
        </div>
      </main>
      <script>
        const openBtn = document.getElementById("open-dark-dlg");
        const dlg = document.getElementById("dark-dlg");
        const closeBtn = document.getElementById("close-dark-dlg");
        openBtn.addEventListener("click", () => { dlg.hidden = false; openBtn.setAttribute("aria-expanded", "true"); closeBtn.focus(); });
        const close = () => { dlg.hidden = true; openBtn.setAttribute("aria-expanded", "false"); openBtn.focus(); };
        closeBtn.addEventListener("click", close);
        dlg.addEventListener("keydown", (e) => {
          if (e.key === "Escape") { e.stopPropagation(); close(); }
          if (e.key === "Tab") { e.preventDefault(); closeBtn.focus(); }
        });
      </script>
    </body></html>`;

    const brokenReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=dark-modal-broken`,
      viewports: ["1280x800"],
      contract: darkModalContract,
    });
    const darkContrast = brokenReport.violations.filter(
      (v) => v.code === "COMPUTED_CONTRAST_FAIL" && v.target.selector === "#dark-dlg-copy"
    );
    expect(darkContrast).toHaveLength(1);
    expect(darkContrast[0]!.statePath).toContain("theme:dark");

    // 2. Clean: styling dark modal background eliminates the dark-mode failure
    dynamicPageHtml = dynamicPageHtml.replace(
      "html.dark #dark-dlg { color: #f4f4f5; }",
      "html.dark #dark-dlg { background: #18181b; color: #f4f4f5; }"
    );
    const cleanReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=dark-modal-clean`,
      viewports: ["1280x800"],
      contract: darkModalContract,
    });
    expect(cleanReport.violations.filter((v) => v.code === "COMPUTED_CONTRAST_FAIL")).toEqual([]);
    expect(cleanReport.summary.errorCount).toBe(0);
  });

  test("detects backward Shift+Tab escape on asymmetric modal focus traps and mouse-only non-native triggers with zero false positives", async () => {
    // 1. Broken: (a) <div role="button" tabindex="0"> opens on click only (ignores Enter & Space),
    //            (b) modal wraps forward Tab only and leaks backward on Shift+Tab.
    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Asymmetric Trap & Fake Button</title><style>
      body { margin: 24px; font-family: system-ui, sans-serif; background: #ffffff; color: #111111; }
      #fake-open { display: inline-block; padding: 12px 18px; background: #1d4ed8; color: #ffffff; cursor: pointer; }
      #fake-open:focus-visible, button:focus-visible { outline: 3px solid #b45309; outline-offset: 2px; }
      button { min-height: 44px; min-width: 44px; padding: 10px 14px; }
      #asym-dlg { position: fixed; top: 80px; left: 80px; width: 320px; padding: 20px; background: #ffffff; border: 2px solid #111111; z-index: 50; }
      [hidden] { display: none !important; }
    </style></head><body>
      <main>
        <h1>Asymmetric Trap</h1>
        <button id="bg-btn" type="button">Background Action</button>
        <div id="fake-open" role="button" tabindex="0" aria-haspopup="dialog" aria-controls="asym-dlg" aria-expanded="false">Open Dialog</div>
        <div id="dead-div" role="button" tabindex="0" aria-haspopup="true">Dead Non-Opening Div</div>
        <div id="asym-dlg" role="dialog" aria-modal="true" aria-label="Confirm" hidden>
          <button id="first-in-dlg" type="button">First</button>
          <button id="last-in-dlg" type="button">Close</button>
        </div>
      </main>
      <script>
        const opener = document.getElementById("fake-open");
        const dlg = document.getElementById("asym-dlg");
        const firstBtn = document.getElementById("first-in-dlg");
        const lastBtn = document.getElementById("last-in-dlg");
        const open = () => { dlg.hidden = false; opener.setAttribute("aria-expanded", "true"); firstBtn.focus(); };
        const close = () => { dlg.hidden = true; opener.setAttribute("aria-expanded", "false"); opener.focus(); };
        opener.addEventListener("click", open);
        lastBtn.addEventListener("click", close);
        dlg.addEventListener("keydown", (e) => {
          if (e.key === "Escape") { e.stopPropagation(); close(); return; }
          // Bug: wraps forward Tab only; forgets backward Shift+Tab from firstBtn
          if (e.key === "Tab" && !e.shiftKey && document.activeElement === lastBtn) {
            e.preventDefault();
            firstBtn.focus();
          }
        });
      </script>
    </body></html>`;

    const brokenReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=asym-trap-fake-btn-broken`,
      viewports: ["1280x800"],
    });
    const kbBroken = brokenReport.violations.filter((v) => v.code === "KEYBOARD_NAV_BROKEN");
    expect(kbBroken).toHaveLength(1);
    expect(kbBroken[0]!.target.selector).toBe("#fake-open");
    expect(kbBroken[0]!.measured["key"]).toBe("Enter/Space");
    // #dead-div never opens on click either, so it must NOT false-positive.
    expect(kbBroken.some((v) => v.target.selector === "#dead-div")).toBe(false);

    const trapEscapes = brokenReport.violations.filter((v) => v.code === "FOCUS_TRAP_ESCAPE");
    expect(trapEscapes).toHaveLength(1);
    expect(trapEscapes[0]!.measured["direction"]).toBe("backward");

    // 2. Clean: add Enter/Space activation on #fake-open and backward Shift+Tab wrapping on #asym-dlg
    dynamicPageHtml = dynamicPageHtml
      .replace(
        `opener.addEventListener("click", open);`,
        `opener.addEventListener("click", open);
        opener.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });`
      )
      .replace(
        `if (e.key === "Tab" && !e.shiftKey && document.activeElement === lastBtn) {
            e.preventDefault();
            firstBtn.focus();
          }`,
        `if (e.key === "Tab") {
            if (!e.shiftKey && document.activeElement === lastBtn) { e.preventDefault(); firstBtn.focus(); }
            else if (e.shiftKey && document.activeElement === firstBtn) { e.preventDefault(); lastBtn.focus(); }
          }`
      );

    const cleanReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=asym-trap-fake-btn-clean`,
      viewports: ["1280x800"],
    });
    expect(cleanReport.violations.filter((v) => v.code === "KEYBOARD_NAV_BROKEN")).toEqual([]);
    expect(cleanReport.violations.filter((v) => v.code === "FOCUS_TRAP_ESCAPE")).toEqual([]);
    expect(cleanReport.summary.errorCount).toBe(0);

    // 3. Async keyboard handlers (setTimeout, fetch + json, and slow >500ms timer) must NOT false-positive
    for (const [label, handler] of [
      ["timer-60ms", `opener.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); setTimeout(open, 60); } });`],
      ["fetch-60ms", `opener.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); fetch("/api/delayed-panel").then((r) => r.json()).then(open); } });`],
      ["slow-timer-900ms", `opener.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); setTimeout(open, 900); } });`],
    ] as const) {
      dynamicPageHtml = cleanReport ? dynamicPageHtml.replace(
        /opener\.addEventListener\("keydown"[^\n]+/,
        handler
      ) : dynamicPageHtml;
      const asyncReport = await engine.verify({
        url: `${baseUrl}/dynamic?case=asym-trap-async-${label}`,
        viewports: ["1280x800"],
        timeoutBudgetMs: 4000,
      });
      expect(asyncReport.violations.filter((v) => v.code === "KEYBOARD_NAV_BROKEN"), label).toEqual([]);
      expect(asyncReport.summary.errorCount, label).toBe(0);
    }
  });

  test("resolves inherited host background across open ShadowRoots for contrast without false positives", async () => {
    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Shadow Contrast</title><style>
      body { margin: 24px; font-family: system-ui, sans-serif; background: #ffffff; color: #111111; }
      #dark-host { display: block; padding: 20px; background: #0f172a; }
      #invisible-host { display: block; padding: 20px; background: #0f172a; opacity: 0; }
      #invisible-wrapper { opacity: 0; }
    </style></head><body>
      <main>
        <h1>Shadow Host Background</h1>
        <div id="dark-host"></div>
        <div id="invisible-host"></div>
        <div id="invisible-wrapper"><div id="nested-hidden-host"></div></div>
      </main>
      <script>
        const sr = document.getElementById("dark-host").attachShadow({ mode: "open" });
        sr.innerHTML = '<p id="ok-light" style="color:#f8fafc;margin:0 0 8px;">Crisp light text on inherited dark host</p>' +
          '<p id="bad-dark" style="color:#1e293b;margin:0;">Unreadable dark text on inherited dark host</p>' +
          '<div style="opacity:0"><p id="hidden-inner-bad" style="color:#0f172a;margin:0;">Invisible inner low contrast</p></div>';
        const hiddenSr = document.getElementById("invisible-host").attachShadow({ mode: "open" });
        hiddenSr.innerHTML = '<p id="hidden-host-bad" style="color:#0f172a;margin:0;">Invisible host low contrast</p>' +
          '<div style="position:relative;height:20px;"><span style="position:absolute;inset:0;color:#0f172a;">Overlap A</span><span style="position:absolute;inset:0;color:#0f172a;">Overlap B</span></div>';
        const nestedHiddenSr = document.getElementById("nested-hidden-host").attachShadow({ mode: "open" });
        nestedHiddenSr.innerHTML = '<p id="nested-hidden-bad" style="color:#eeeeee;margin:0;">Invisible ancestor low contrast</p>';
      </script>
    </body></html>`;

    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=shadow-contrast`,
      viewports: ["1280x800"],
    });
    const contrastFails = report.violations.filter((v) => v.code === "COMPUTED_CONTRAST_FAIL");
    expect(contrastFails).toHaveLength(1);
    expect(contrastFails[0]!.target.selector).toBe("#dark-host >>> #bad-dark");
    expect(contrastFails[0]!.measured["effectiveBg"]).toBe("rgb(15, 23, 42)");
    expect(report.violations.filter((v) => v.code === "ELEMENT_OVERLAP")).toEqual([]);
  });

  test("extracts zero-config sourceHint from React 18/19, Vue 3, Astro, Svelte, and generic dev metadata and feeds SARIF + propose-fix", async () => {
    const cwd = process.cwd().replace(/\\/g, "/");
    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Zero-Config Source Attribution</title><style>
      body { margin: 24px; font-family: system-ui, sans-serif; background: #ffffff; color: #111111; }
      .low { color: #d4d4d8; margin: 4px 0; }
      button { min-width: 48px; min-height: 48px; background: #111111; color: #ffffff; border: 1px solid #111111; }
      button:focus-visible { outline: 3px solid #1d4ed8; outline-offset: 2px; }
    </style></head><body>
      <main>
        <h1>Source Attribution</h1>
        <p id="explicit-wins" class="low" data-kiku-src="src/Explicit.tsx:7" data-astro-source-file="${cwd}/src/Ignored.astro" data-astro-source-loc="99:1">Explicit wins</p>
        <p id="astro-el" class="low" data-astro-source-file="${cwd}/src/layouts/Hero.astro" data-astro-source-loc="27:5">Astro text</p>
        <p id="svelte-el" class="low">Svelte text</p>
        <p id="react18-el" class="low">React 18 text</p>
        <p id="react19-owner-el" class="low">React 19 owner fallback</p>
        <p id="vue3-el" class="low">Vue 3 text</p>
        <p id="generic-loc-el" class="low" data-source-loc="./src/Generic.tsx:64:3">Generic loc text</p>
        <p id="hostile-el" class="low">Hostile getter text</p>
        <button id="react19-icon-btn" type="button"><svg width="16" height="16" aria-hidden="true"></svg></button>
      </main>
      <script>
        const cwd = ${JSON.stringify(cwd)};
        document.getElementById("svelte-el").__svelte_meta = {
          loc: { file: cwd + "/src/routes/[slug]/+page.svelte", line: 14, column: 2 }
        };
        document.getElementById("react18-el").__reactFiber$abc = {
          _debugSource: { fileName: cwd + "/src/components/Card.tsx", lineNumber: 42 }
        };
        // Host fiber from node_modules library falls back to user _debugOwner React 19 _debugStack
        document.getElementById("react19-owner-el").__reactFiber$def = {
          _debugStack: {
            stack: "Error: react-stack-top-frame\\n    at jsxDEV (http://localhost:5173/node_modules/.vite/deps/react_jsx-dev-runtime.js:12:4)\\n    at Primitive (http://localhost:5173/node_modules/@radix-ui/react-primitive/dist/index.mjs:80:11)"
          },
          _debugOwner: {
            _debugStack: {
              stack: "Error: react-stack-top-frame\\n    at DeleteModal (webpack-internal:///(app-pages-browser)/./src/app/(admin)/DeleteModal.tsx:30:9)"
            }
          }
        };
        document.getElementById("vue3-el").__vueParentComponent = {
          type: {},
          parent: { type: { __file: cwd + "/src/components/Drawer.vue" } }
        };
        // Hostile getter must never throw or abort scanning (INV-PROBE-NO-THROW)
        Object.defineProperty(document.getElementById("hostile-el"), "__reactFiber$evil", {
          enumerable: true,
          get() { throw new Error("hostile fiber getter"); }
        });
        // React 19 _debugStack on an icon button missing accessible name:
        // stack reports generated JS line 7 col 12, which maps via inline source map back to original TSX line 2.
        document.getElementById("react19-icon-btn").__reactFiber$btn = {
          _debugStack: {
            stack: "Error: react-stack-top-frame\\n    at jsxDEV (" + location.origin + "/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=123:250:30)\\n    at IconButton (" + location.origin + "/src/components/IconButton.tsx?t=1733552100:7:12)"
          }
        };
      </script>
    </body></html>`;

    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=zero-config-source-attribution`,
      viewports: ["1280x800"],
    });
    expect(report.partial).toBe(false);

    const bySelector = new Map(report.violations.map((v) => [v.target.selector, v]));
    expect(bySelector.get("#explicit-wins")?.target.sourceHint).toBe("src/Explicit.tsx:7");
    expect(bySelector.get("#astro-el")?.target.sourceHint).toBe("src/layouts/Hero.astro:27");
    expect(bySelector.get("#svelte-el")?.target.sourceHint).toBe("src/routes/[slug]/+page.svelte:14");
    expect(bySelector.get("#react18-el")?.target.sourceHint).toBe("src/components/Card.tsx:42");
    // Unmapped webpack-internal React 19 _debugStack degrades cleanly to file-only (never fabricates generated line 30)
    expect(bySelector.get("#react19-owner-el")?.target.sourceHint).toBe("src/app/(admin)/DeleteModal.tsx");
    expect(bySelector.get("#vue3-el")?.target.sourceHint).toBe("src/components/Drawer.vue");
    expect(bySelector.get("#generic-loc-el")?.target.sourceHint).toBe("src/Generic.tsx:64");
    expect(bySelector.get("#hostile-el")?.code).toBe("COMPUTED_CONTRAST_FAIL");
    expect(bySelector.get("#hostile-el")?.target.sourceHint).toBeNull();

    // Verify full zero-config chain: React 19 _debugStack (gen line 7) -> source map -> TSX line 2 -> SARIF -> propose-fix patch
    const iconViolation = bySelector.get("#react19-icon-btn");
    expect(iconViolation?.code).toBe("MISSING_ACCESSIBLE_NAME");
    expect(iconViolation?.target.sourceHint).toBe("src/components/IconButton.tsx:2");

    const sarif = JSON.parse(formatOracleSarif(report)) as {
      runs: Array<{ results: Array<{ ruleId: string; locations: Array<{ physicalLocation: { artifactLocation: { uri: string }; region: { startLine: number } } }> }> }>;
    };
    const sarifIcon = sarif.runs[0]!.results.find((r) => r.ruleId === "MISSING_ACCESSIBLE_NAME");
    expect(sarifIcon?.locations[0]!.physicalLocation.artifactLocation.uri).toBe("src/components/IconButton.tsx");
    expect(sarifIcon?.locations[0]!.physicalLocation.region.startLine).toBe(2);

    const parsed = parseSourceHint(iconViolation!.target.sourceHint);
    expect(parsed).toEqual({ file: "src/components/IconButton.tsx", line: 2 });
    const sampleComponent = [
      "export function IconButton() {",
      '  return <button id="react19-icon-btn" type="button"><svg /></button>;',
      "}",
    ].join("\n");
    const { proposal } = proposeRuntimeFixFromText({
      violation: iconViolation!,
      filePath: parsed!.file,
      line: parsed!.line,
      sourceText: sampleComponent,
    });
    expect(proposal.patchAvailable).toBe(true);
    expect(proposal.file).toBe("src/components/IconButton.tsx");
    expect(proposal.line).toBe(2);
    expect(proposal.unifiedDiff).toContain("aria-label=");
  });

  test("withdraws a disproved dialog finding after its source position was resolved, and keeps the others", async () => {
    dynamicPageHtml = `<!doctype html><html lang="en"><title>Dialog source</title><style>button { min-width: 48px; min-height: 48px }</style>
      <button id="open" aria-haspopup="dialog" aria-controls="box">Open</button>
      <div id="box" role="dialog" aria-modal="true" aria-label="Box" hidden><button>One</button></div><button>After</button>
      <script>
        const open = document.getElementById("open"), box = document.getElementById("box");
        open.onclick = () => { box.hidden = false; box.firstChild.focus(); };
        box.onkeydown = e => { if (e.key === "Escape") { box.hidden = true; open.focus(); } };
        open.__reactFiber$x = { _debugStack: { stack: "Error: react-stack-top-frame\\n    at IconButton (" + location.origin + "/src/components/IconButton.tsx?t=1733552100:7:12)" } };
      </script></html>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=dialog-source`, targetSelector: "#open", viewports: ["1280x800"], timeoutBudgetMs: 8000,
    });
    expect(report.partial).toBe(false);
    expect(report.violations.map(v => [v.code, v.target.sourceHint])).toEqual([["FOCUS_TRAP_ESCAPE", "src/components/IconButton.tsx:2"]]);
  });

  test("verifies rendered pixel contrast over gradients and backdrop-filter glassmorphism with zero false positives", async () => {
    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Complex Background Pixel Contrast</title><style>
      body { margin: 24px; font-family: system-ui, sans-serif; background: #f8fafc; color: #0f172a; }
      .card { padding: 16px 20px; margin-bottom: 12px; border-radius: 10px; font-size: 16px; }
      #bad-pastel { background: linear-gradient(135deg, #e0f2fe, #f0f9ff); color: #ffffff; }
      #bad-split { background: linear-gradient(90deg, #0f172a 0%, #ffffff 100%); color: #ffffff; width: 420px; }
      #glass-wrap { padding: 16px; background: #e2e8f0; border-radius: 10px; margin-bottom: 12px; }
      #bad-glass { background: rgba(255, 255, 255, 0.72); backdrop-filter: blur(12px); color: #cbd5e1; padding: 12px 16px; }
      #good-dark-grad { background: linear-gradient(135deg, #0f172a, #1e3a8a); color: #ffffff; }
      #good-dark-glass-wrap { padding: 16px; background: #0f172a; border-radius: 10px; margin-bottom: 12px; }
      #good-dark-glass { background: rgba(15, 23, 42, 0.8); backdrop-filter: blur(12px); color: #f8fafc; padding: 12px 16px; }
      #shadow-protected { background: linear-gradient(135deg, #e0f2fe, #f0f9ff); color: #ffffff; text-shadow: 0 2px 6px rgba(0, 0, 0, 0.9); }
      #noisy-photo { background: repeating-conic-gradient(#000000 0 25%, #ffffff 0 50%) 0 / 12px 12px; color: #ffffff; }
      #preserved-space { background: linear-gradient(90deg, #000000, #ffffff 40%, #ffffff 60%, #000000); color: #ffffff; white-space: pre; width: fit-content; padding: 12px 4px; font-family: monospace; }
      #grad-text { background: linear-gradient(90deg, #1d4ed8, #7c3aed); -webkit-background-clip: text; background-clip: text; color: transparent; font-weight: 700; }
    </style></head><body>
      <main>
        <h1>Complex Pixel Contrast</h1>
        <p id="bad-pastel" class="card">White copy on light pastel hero gradient</p>
        <p id="bad-split" class="card">White copy fading across a smooth dark-to-white gradient banner</p>
        <div id="glass-wrap"><p id="bad-glass">Faint gray copy inside light frosted glassmorphism</p></div>
        <p id="good-dark-grad" class="card">Crisp white copy on dark hero gradient</p>
        <div id="good-dark-glass-wrap"><p id="good-dark-glass">Crisp light copy inside dark frosted glass</p></div>
        <p id="shadow-protected" class="card">Protected by strong text-shadow halo</p>
        <p id="noisy-photo" class="card">Mixed high-frequency checkerboard backdrop</p>
        <p id="preserved-space" class="card">I                  I</p>
        <p id="grad-text" class="card">Intentional gradient text fill</p>
      </main>
    </body></html>`;

    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=complex-pixel-contrast`,
      viewports: ["1280x800"],
      timeoutBudgetMs: 4000,
    });
    expect(report.partial).toBe(false);

    const contrastFails = report.violations.filter((v) => v.code === "COMPUTED_CONTRAST_FAIL");
    const failedSelectors = contrastFails.map((v) => v.target.selector).sort();
    expect(failedSelectors).toEqual(["#bad-glass", "#bad-pastel", "#bad-split"]);
    for (const v of contrastFails) {
      expect(v.measured["backgroundKind"]).toBe("complex-pixel");
      expect(Number(v.measured["ratio"])).toBeLessThan(4.5);
    }
    // Protected text-shadow, noisy checkerboard, and gradient text fill must never false-positive,
    // and genuinely unresolvable ones are recorded in skippedComplexBackgroundCount.
    expect(report.summary.skippedComplexBackgroundCount).toBeGreaterThanOrEqual(2);
  });

  test("enforces WCAG 2.2 3:1 non-text focus-ring contrast on outline and box-shadow rings with zero false positives", async () => {
    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Focus Ring 3:1 Contrast</title><style>
      body { margin: 24px; font-family: system-ui, sans-serif; background: #ffffff; color: #111111; }
      button { min-height: 44px; padding: 8px 16px; margin: 12px; background: #ffffff; color: #111111; border: 1px solid #111111; }
      #low-outline:focus-visible { outline: 2px solid #e4e4e7; outline-offset: 2px; }
      #transparent-outline:focus-visible { outline: 2px solid transparent; outline-offset: 2px; }
      #low-ring:focus-visible { outline: none; box-shadow: 0 0 0 3px #e4e4e7; }
      #good-outline:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 2px; }
      #good-tw-ring:focus-visible { outline: 2px solid transparent; outline-offset: 2px; box-shadow: 0 0 0 2px #ffffff, 0 0 0 4px #1d4ed8; }
      #good-bg-cue:focus-visible { outline: 2px solid #e4e4e7; outline-offset: 2px; background: #1e293b; color: #ffffff; }
      #good-transition-outline { outline: 2px solid #e4e4e7; outline-offset: 2px; transition: outline-color 300ms ease; }
      #good-transition-outline:focus-visible { outline-color: #1d4ed8; }
      .grad-box { display: inline-block; padding: 12px; background: linear-gradient(90deg, #e0f2fe, #f0f9ff); }
      #good-grad-btn:focus-visible { outline: 2px solid #e4e4e7; outline-offset: 2px; }
    </style></head><body>
      <main>
        <h1>Focus Ring Contrast</h1>
        <button id="low-outline" type="button">Low Outline</button>
        <button id="transparent-outline" type="button">Transparent Outline</button>
        <button id="low-ring" type="button">Low Box-Shadow Ring</button>
        <button id="good-outline" type="button">Good Outline</button>
        <button id="good-tw-ring" type="button">Good Tailwind Ring</button>
        <button id="good-bg-cue" type="button">Good Bg Cue</button>
        <button id="good-transition-outline" type="button">Transitioned Outline</button>
        <div class="grad-box"><button id="good-grad-btn" type="button">Complex Parent</button></div>
        <button id="good-ua-auto" type="button">Default UA Ring</button>
      </main>
    </body></html>`;

    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=focus-ring-3-1`,
      viewports: ["1280x800"],
      timeoutBudgetMs: 4000,
    });
    expect(report.partial).toBe(false);

    const ringFails = report.violations.filter((v) => v.code === "FOCUS_RING_INVISIBLE");
    expect(ringFails.map((v) => v.target.selector).sort()).toEqual([
      "#low-outline",
      "#low-ring",
      "#transparent-outline",
    ]);
    for (const v of ringFails) {
      expect(v.measured["visualStyleDiff"]).toBe(1);
      expect(Number(v.measured["ringContrastRatio"])).toBeLessThan(3);
      expect(v.measured["required"]).toBe(3);
    }
    expect(ringFails.find((v) => v.target.selector === "#low-ring")?.measured["indicatorKind"]).toBe("box-shadow");
    expect(ringFails.find((v) => v.target.selector === "#low-outline")?.measured["indicatorKind"]).toBe("outline");
    expect(ringFails.find((v) => v.target.selector === "#transparent-outline")?.measured["ringContrastRatio"]).toBe(1);
  });

  test("detects 200% text-zoom reflow clipping and horizontal scroll (WCAG 1.4.4 / 1.4.10) with zero false positives", async () => {
    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>200% Text Zoom Reflow</title><style>
      body { margin: 24px; font-family: system-ui, sans-serif; background: #ffffff; color: #111111; }
      #fixed-clip { height: 26px; width: 360px; overflow: hidden; font-size: 1rem; line-height: 1.25; margin-bottom: 12px; }
      #fluid-card { min-height: 26px; max-width: 480px; font-size: 1rem; line-height: 1.4; margin-bottom: 12px; }
      #ellipsis-card { height: 26px; width: 360px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 1rem; margin-bottom: 12px; }
      #scroll-card { height: 26px; width: 360px; overflow: auto; font-size: 1rem; margin-bottom: 12px; }
      #zoom-strip { display: flex; flex-wrap: nowrap; gap: 1rem; }
      #zoom-strip span { flex: 0 0 12rem; white-space: nowrap; font-size: 1rem; }
    </style></head><body>
      <main>
        <h1>Reflow Check</h1>
        <div id="fixed-clip">Fits at 100%</div>
        <div id="fluid-card">Fluid card that wraps cleanly when root text size doubles to 200%.</div>
        <div id="ellipsis-card">Intentional single-line truncation</div>
        <div id="scroll-card">Scrollable container handles 200% zoom safely</div>
        <div id="zoom-strip">
          <span>Overview</span><span>Pipeline</span><span>Contract</span><span>Audit</span><span>Deploy</span>
        </div>
      </main>
    </body></html>`;

    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=zoom-200-reflow`,
      viewports: ["1280x800"],
      timeoutBudgetMs: 4000,
    });
    expect(report.partial).toBe(false);

    const zoomViolations = report.violations.filter((v) => v.statePath.includes("zoom:200%"));
    const clip = zoomViolations.find((v) => v.code === "TEXT_OVERFLOW_CLIP" && v.target.selector === "#fixed-clip");
    const hScroll = zoomViolations.find((v) => v.code === "HORIZONTAL_SCROLL");
    expect(clip).toBeDefined();
    expect(clip?.measured["zoomPercent"]).toBe(200);
    expect(hScroll).toBeDefined();
    expect(hScroll?.measured["zoomPercent"]).toBe(200);
    // Fluid, ellipsis, and scrollable containers must never false-positive
    expect(zoomViolations.some((v) => ["#fluid-card", "#ellipsis-card", "#scroll-card"].includes(v.target.selector))).toBe(false);
  });

  test("detects :hover contrast regressions without mid-transition or complex-bg false positives", async () => {
    const prevMutateCount = mutatePostCount;
    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Hover Contrast</title><style>
      body { margin: 24px; font-family: system-ui, sans-serif; background: #ffffff; color: #111111; }
      button { min-height: 44px; padding: 10px 18px; margin: 12px; border: 1px solid #111111; background: #ffffff; color: #111111; font-size: 16px; }
      button:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 2px; }
      #bad-hover-btn:hover { background: #e2e8f0; color: #f8fafc; }
      #bad-hover-span-btn:hover { background: #ffffff; color: #f1f5f9; }
      #good-transition-btn { transition: color 300ms ease, background-color 300ms ease; }
      #good-transition-btn:hover { background: #111111; color: #ffffff; }
      #grad-hover-btn:hover { background: linear-gradient(90deg, #0f172a, #1d4ed8); color: #ffffff; }
      .safe-zone .ctx-btn:hover { background: #0f172a; color: #ffffff; }
      .unsafe-zone .ctx-btn:hover { background: #ffffff; color: #f1f5f9; }
      .var-safe { --hover-ink: #ffffff; --hover-bg: #0f172a; }
      .var-unsafe { --hover-ink: #f8fafc; --hover-bg: #e2e8f0; }
      .var-btn:hover { background: var(--hover-bg); color: var(--hover-ink); }
    </style></head><body>
      <main>
        <h1>Hover Contrast</h1>
        <button id="bad-hover-btn" type="button">Fades On Hover</button>
        <button id="bad-hover-span-btn" type="button"><span>Nested Span Fades</span></button>
        <div class="safe-zone"><button id="ctx-safe" class="ctx-btn" type="button">Safe Context First</button></div>
        <div class="unsafe-zone"><button id="ctx-unsafe" class="ctx-btn" type="button">Unsafe Context Second</button></div>
        <div class="var-safe"><button id="var-safe-btn" class="var-btn" type="button">Safe Var First</button></div>
        <div class="var-unsafe"><button id="var-unsafe-btn" class="var-btn" type="button">Unsafe Var Second</button></div>
        <button id="good-transition-btn" type="button">Slow Transition Swaps Cleanly</button>
        <button id="grad-hover-btn" type="button">Gradient Hover</button>
      </main>
      <script>
        // Hover-triggered write mutations must be blocked under default blockMutations: "probe-only"
        document.getElementById("bad-hover-btn").addEventListener("mouseenter", () => {
          fetch("/api/mutate", { method: "POST", body: JSON.stringify({ from: "hover" }) }).catch(() => {});
        });
      </script>
    </body></html>`;

    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=hover-contrast`,
      viewports: ["1280x800"],
      timeoutBudgetMs: 4000,
    });
    expect(report.partial).toBe(false);
    expect(mutatePostCount).toBe(prevMutateCount);

    const hoverFails = report.violations.filter(
      (v) => v.code === "COMPUTED_CONTRAST_FAIL" && v.measured["interactionState"] === "hover"
    );
    expect(hoverFails.map((v) => v.target.selector).sort()).toEqual([
      "#bad-hover-btn",
      "#bad-hover-span-btn > span",
      "#ctx-unsafe",
      "#var-unsafe-btn",
    ]);
    for (const v of hoverFails) {
      expect(v.statePath.some((s) => s.startsWith("hover("))).toBe(true);
      expect(Number(v.measured["ratio"])).toBeLessThan(4.5);
    }
    expect(hoverFails.some((v) => v.target.selector.includes("good-transition-btn"))).toBe(false);
    expect(hoverFails.some((v) => v.target.selector.includes("grad-hover-btn"))).toBe(false);
  });

  test("discovers and probes interactive widgets inside open ShadowRoots without host occlusion or hidden-host false positives", async () => {
    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Shadow DOM Widgets</title><style>
      body { margin: 24px; font-family: system-ui, sans-serif; background: #ffffff; color: #111111; }
      #hidden-host { opacity: 0; }
    </style></head><body>
      <main>
        <h1>Web Components</h1>
        <div id="broken-host"></div>
        <div id="clean-host"></div>
        <div id="hidden-host"></div>
      </main>
      <script>
        // 1. Broken Shadow DOM dialog: opens on click, forgets to move focus in, ignores Escape, has low-contrast copy
        const brokenRoot = document.getElementById("broken-host").attachShadow({ mode: "open" });
        brokenRoot.innerHTML = \`
          <style>
            button { min-height: 44px; padding: 10px 16px; background: #1d4ed8; color: #ffffff; border: none; }
            button:focus-visible { outline: 2px solid #0f172a; outline-offset: 2px; }
            #shadow-dlg { position: fixed; top: 80px; left: 80px; width: 320px; padding: 20px; background: #ffffff; border: 2px solid #111111; z-index: 40; }
            #shadow-bad-copy { color: #d4d4d8; background: #ffffff; }
            [hidden] { display: none !important; }
          </style>
          <button id="shadow-open" type="button" aria-haspopup="dialog" aria-controls="shadow-dlg" aria-expanded="false">Open Shadow Modal</button>
          <div id="shadow-dlg" role="dialog" aria-modal="true" aria-label="Shadow Settings" hidden>
            <p id="shadow-bad-copy">Faint shadow modal copy</p>
            <button id="shadow-close" type="button" aria-label="Close">Close</button>
          </div>
        \`;
        const sOpen = brokenRoot.getElementById("shadow-open");
        const sDlg = brokenRoot.getElementById("shadow-dlg");
        const sClose = brokenRoot.getElementById("shadow-close");
        sOpen.addEventListener("click", () => { sDlg.hidden = false; sOpen.setAttribute("aria-expanded", "true"); });
        sClose.addEventListener("click", () => { sDlg.hidden = true; sOpen.setAttribute("aria-expanded", "false"); sOpen.focus(); });

        // 2. Clean Shadow DOM menu: ArrowDown moves focus, Escape closes and restores focus
        const cleanRoot = document.getElementById("clean-host").attachShadow({ mode: "open" });
        cleanRoot.innerHTML = \`
          <style>
            button { min-height: 44px; padding: 10px 16px; background: #0f172a; color: #ffffff; border: none; margin-top: 16px; }
            button:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 2px; }
            #clean-menu { position: fixed; top: 160px; left: 80px; padding: 8px; background: #ffffff; border: 1px solid #111111; z-index: 50; }
            [role="menuitem"] { display: block; width: 140px; min-height: 36px; background: #ffffff; color: #111111; border: none; text-align: left; }
            [hidden] { display: none !important; }
          </style>
          <button id="clean-menu-btn" type="button" aria-haspopup="menu" aria-controls="clean-menu" aria-expanded="false">Shadow Actions</button>
          <div id="clean-menu" role="menu" aria-label="Shadow Actions" hidden>
            <button id="m1" type="button" role="menuitem" tabindex="-1">Edit</button>
            <button id="m2" type="button" role="menuitem" tabindex="-1">Archive</button>
          </div>
        \`;
        const cBtn = cleanRoot.getElementById("clean-menu-btn");
        const cMenu = cleanRoot.getElementById("clean-menu");
        const m1 = cleanRoot.getElementById("m1");
        const m2 = cleanRoot.getElementById("m2");
        const closeClean = () => { cMenu.hidden = true; cBtn.setAttribute("aria-expanded", "false"); cBtn.focus(); };
        cBtn.addEventListener("click", () => { cMenu.hidden = false; cBtn.setAttribute("aria-expanded", "true"); m1.focus(); });
        cMenu.addEventListener("keydown", (e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); m2.focus(); }
          if (e.key === "Escape") { e.preventDefault(); closeClean(); }
        });

        // 3. Opacity-0 hidden Shadow host: must be completely skipped (0% FP)
        const hiddenRoot = document.getElementById("hidden-host").attachShadow({ mode: "open" });
        hiddenRoot.innerHTML = \`<button id="hidden-open" type="button" aria-haspopup="dialog" aria-controls="hidden-dlg" aria-expanded="false">Hidden</button><div id="hidden-dlg" role="dialog" hidden><p>Hidden</p></div>\`;
      </script>
    </body></html>`;

    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=shadow-dom-widgets`,
      viewports: ["1280x800"],
      timeoutBudgetMs: 5000,
    });
    expect(report.partial).toBe(false);
    expect(report.summary.widgetsDiscovered).toBe(2);

    const codes = new Set(report.violations.map((v) => v.code));
    expect(codes.has("FOCUS_NOT_MOVED_IN")).toBe(true);
    expect(codes.has("ESCAPE_NOT_CLOSED")).toBe(true);
    expect(codes.has("COMPUTED_CONTRAST_FAIL")).toBe(true);
    // Composed Shadow DOM selectors must NOT false-positive OVERLAY_OCCLUDED against their own host
    expect(codes.has("OVERLAY_OCCLUDED")).toBe(false);
    // Clean Shadow DOM menu & opacity-0 hidden host must produce 0 violations
    expect(report.violations.some((v) => v.target.selector.includes("#clean-host"))).toBe(false);
    expect(report.violations.some((v) => v.target.selector.includes("#hidden-host"))).toBe(false);
    const shadowCopyFail = report.violations.find((v) => v.code === "COMPUTED_CONTRAST_FAIL");
    expect(shadowCopyFail?.target.selector).toBe("#broken-host >>> #shadow-bad-copy");
  });

  test("explores 3-step dynamic state-graph paths (Tab -> Modal -> Nested Popover & Disclosure -> Menu) with zero false positives", async () => {
    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>3-Step State Graph</title><style>
      body { margin: 24px; font-family: system-ui, sans-serif; background: #ffffff; color: #111111; }
      button, summary { min-height: 44px; padding: 10px 16px; background: #1e293b; color: #ffffff; border: none; cursor: pointer; }
      button:focus-visible, summary:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 2px; }
      [role="tabpanel"] { padding: 16px; border: 1px solid #cbd5e1; margin-top: 8px; }
      dialog { padding: 20px; background: #ffffff; color: #111111; border: 2px solid #111111; }
      #tax-popover { position: fixed; top: 120px; left: 120px; padding: 14px; background: #ffffff; border: 1px solid #111111; z-index: 60; }
      #tax-bad-copy { color: #cbd5e1; background: #ffffff; }
      #disc-menu { position: fixed; top: 240px; left: 80px; padding: 8px; background: #ffffff; border: 1px solid #111111; z-index: 50; }
      [role="menuitem"] { display: block; width: 140px; min-height: 36px; background: #ffffff; color: #111111; }
      [hidden] { display: none !important; }
    </style></head><body>
      <main>
        <h1>Multi-Step State Graph</h1>
        <div role="tablist" aria-label="Workspace settings">
          <button id="tab-general" type="button" role="tab" aria-selected="true">General</button>
          <button id="tab-billing" type="button" role="tab" aria-selected="false" tabindex="-1">Billing</button>
        </div>
        <div id="panel-general" role="tabpanel" aria-labelledby="tab-general">
          <p>Clean general settings.</p>
        </div>
        <div id="panel-billing" role="tabpanel" aria-labelledby="tab-billing" hidden>
          <p>Billing controls hidden at initial render.</p>
          <button id="open-billing-modal" type="button" aria-haspopup="dialog" aria-controls="billing-modal">Configure Invoice</button>
          <dialog id="billing-modal" aria-label="Invoice Settings">
            <button id="open-tax-popover" type="button" aria-haspopup="dialog" aria-controls="tax-popover" aria-expanded="false">Tax Breakdown</button>
            <button id="close-billing-modal" type="button">Done</button>
            <div id="tax-popover" role="dialog" aria-label="Tax Details" hidden>
              <p id="tax-bad-copy">Faint depth-3 popover copy</p>
              <button id="close-tax-popover" type="button">Close Tax</button>
            </div>
          </dialog>
        </div>

        <details id="adv-disclosure" style="margin-top: 20px;">
          <summary>Advanced Actions</summary>
          <div style="padding: 12px;">
            <button id="open-disc-menu" type="button" aria-haspopup="menu" aria-controls="disc-menu" aria-expanded="false">More Tools</button>
            <div id="disc-menu" role="menu" aria-label="More Tools" hidden>
              <button id="dm-1" type="button" role="menuitem" tabindex="-1">Export</button>
              <button id="dm-2" type="button" role="menuitem" tabindex="-1">Reset</button>
            </div>
          </div>
        </details>
      </main>
      <script>
        // Clean accessible tabs with ArrowRight/ArrowLeft support (reverse aria-labelledby panel wiring)
        const tabs = [document.getElementById("tab-general"), document.getElementById("tab-billing")];
        const panels = [document.getElementById("panel-general"), document.getElementById("panel-billing")];
        const selectTab = (idx) => {
          tabs.forEach((t, i) => {
            t.setAttribute("aria-selected", String(i === idx));
            t.tabIndex = i === idx ? 0 : -1;
            panels[i].hidden = i !== idx;
          });
          tabs[idx].focus();
        };
        tabs.forEach((t, i) => {
          t.addEventListener("click", () => selectTab(i));
          t.addEventListener("keydown", (e) => {
            if (e.key === "ArrowRight") { e.preventDefault(); selectTab((i + 1) % tabs.length); }
            if (e.key === "ArrowLeft") { e.preventDefault(); selectTab((i + tabs.length - 1) % tabs.length); }
          });
        });

        // Depth-2 modal + Depth-3 nested popover (bug: Escape on popover bubbles and closes parent dialog too)
        const openModalBtn = document.getElementById("open-billing-modal");
        const modal = document.getElementById("billing-modal");
        const closeModalBtn = document.getElementById("close-billing-modal");
        const openTaxBtn = document.getElementById("open-tax-popover");
        const taxPop = document.getElementById("tax-popover");
        const closeTaxBtn = document.getElementById("close-tax-popover");

        openModalBtn.addEventListener("click", () => { modal.showModal(); openTaxBtn.focus(); });
        closeModalBtn.addEventListener("click", () => { modal.close(); openModalBtn.focus(); });
        modal.addEventListener("keydown", (e) => {
          if (e.key === "Tab") {
            const focusables = [openTaxBtn, closeModalBtn, ...(taxPop.hidden ? [] : [closeTaxBtn])];
            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
            else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
          }
          if (e.key === "Escape") {
            // Bug: closes both nested taxPop AND parent modal!
            taxPop.hidden = true;
            openTaxBtn.setAttribute("aria-expanded", "false");
            modal.close();
            openModalBtn.focus();
          }
        });
        openTaxBtn.addEventListener("click", () => { taxPop.hidden = false; openTaxBtn.setAttribute("aria-expanded", "true"); closeTaxBtn.focus(); });
        closeTaxBtn.addEventListener("click", () => { taxPop.hidden = true; openTaxBtn.setAttribute("aria-expanded", "false"); openTaxBtn.focus(); });

        // Disclosure -> Menu (bug: ignores ArrowDown)
        const discBtn = document.getElementById("open-disc-menu");
        const discMenu = document.getElementById("disc-menu");
        const dm1 = document.getElementById("dm-1");
        discBtn.addEventListener("click", () => { discMenu.hidden = false; discBtn.setAttribute("aria-expanded", "true"); dm1.focus(); });
        discMenu.addEventListener("keydown", (e) => {
          if (e.key === "Escape") { e.stopPropagation(); discMenu.hidden = true; discBtn.setAttribute("aria-expanded", "false"); discBtn.focus(); }
        });
      </script>
    </body></html>`;

    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=multi-step-state-graph`,
      viewports: ["1280x800"],
      timeoutBudgetMs: 6000,
    });
    expect(report.partial).toBe(false);

    // 1. Caught depth-3 contrast bug inside Tab 2 -> Modal -> Popover with 3-step statePath!
    const depth3Contrast = report.violations.find(
      (v) => v.code === "COMPUTED_CONTRAST_FAIL" && v.target.selector === "#tax-bad-copy"
    );
    expect(depth3Contrast).toBeDefined();
    expect(depth3Contrast!.statePath.filter((s) => s.startsWith("click(")).length).toBe(3);

    // 2. Caught depth-3 Escape cascade closing parent modal
    const cascade = report.violations.find((v) => v.code === "NESTED_ESCAPE_CLOSED_PARENT");
    expect(cascade).toBeDefined();

    // 3. Caught depth-2 broken menu inside closed <details> disclosure
    const menuNav = report.violations.find(
      (v) => v.code === "KEYBOARD_NAV_BROKEN" && v.measured["key"] === "ArrowDown"
    );
    expect(menuNav).toBeDefined();

    // 4. Clean tablist ArrowRight must NOT false-positive after multi-step exploration
    expect(
      report.violations.some((v) => v.code === "KEYBOARD_NAV_BROKEN" && v.measured["key"] === "ArrowRight")
    ).toBe(false);
  });

  test("validates client-side form empty-submit states safely without navigating or mutating backend state", async () => {
    const prevMutate = mutatePostCount;
    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Form Validation Oracle</title><style>
      body { margin: 24px; font-family: system-ui, sans-serif; background: #ffffff; color: #111111; }
      form { padding: 16px; border: 1px solid #cbd5e1; margin-bottom: 16px; max-width: 460px; }
      label { display: block; margin-bottom: 8px; }
      input { display: block; min-height: 44px; width: 100%; box-sizing: border-box; padding: 8px; margin-top: 4px; border: 1px solid #475569; }
      button { min-height: 44px; padding: 10px 18px; background: #0f172a; color: #ffffff; border: none; }
      input:focus-visible, button:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 2px; }
      #bad-form-err { color: #fca5a5; background: #ffffff; margin-top: 8px; }
      #clean-form-err { color: #991b1b; background: #fef2f2; padding: 8px; margin-top: 8px; }
      [hidden] { display: none !important; }
    </style></head><body>
      <main>
        <h1>Form Empty-Submit Oracle</h1>
        <form id="broken-form" action="/api/mutate" method="post" novalidate>
          <label for="bf-email">Work email</label>
          <input id="bf-email" name="email" type="email" required aria-errormessage="nonexistent-err-node">
          <p id="bad-form-err" hidden>Please enter a valid work email address.</p>
          <button id="bf-submit" type="submit">Create Account</button>
        </form>

        <form id="clean-form" action="/api/mutate" method="post" novalidate>
          <label for="cf-name">Project name</label>
          <input id="cf-name" name="project" type="text" required aria-invalid="false" aria-errormessage="clean-form-err">
          <p id="clean-form-err" role="alert" hidden>Project name is required.</p>
          <button id="cf-submit" type="submit">Save Project</button>
        </form>

        <form id="prefilled-form" action="/api/mutate" method="post" novalidate>
          <label for="pf-org">Organization</label>
          <input id="pf-org" name="org" type="text" required value="Sakimyto">
          <fieldset style="border:0;padding:0;margin:8px 0;">
            <legend>Billing tier</legend>
            <label for="pf-tier-pro"><input id="pf-tier-pro" type="radio" name="tier" value="pro" required checked style="width:auto;min-height:24px;display:inline-block;margin-right:8px;">Pro</label>
            <label for="pf-tier-team"><input id="pf-tier-team" type="radio" name="tier" value="team" required style="width:auto;min-height:24px;display:inline-block;margin-right:8px;">Team</label>
          </fieldset>
          <p id="prefilled-should-never-open" style="color:#fca5a5;background:#ffffff;" hidden>Unexpected submit on valid prefilled form</p>
          <button id="pf-submit" type="submit">Update Org</button>
        </form>
      </main>
      <script>
        // Broken form: forgets e.preventDefault(), sets invalid aria-invalid="yes", dangling aria-errormessage, and faint #fca5a5 error text
        const bf = document.getElementById("broken-form");
        const bfEmail = document.getElementById("bf-email");
        const bfErr = document.getElementById("bad-form-err");
        bf.addEventListener("submit", () => {
          bfEmail.setAttribute("aria-invalid", "yes");
          bfErr.hidden = false;
          // Also attempts imperative form.submit() — must be blocked!
          bf.submit();
        });

        // Clean form: accessible high-contrast error banner + valid aria-invalid="true" + valid aria-errormessage
        const cf = document.getElementById("clean-form");
        const cfName = document.getElementById("cf-name");
        const cfErr = document.getElementById("clean-form-err");
        cf.addEventListener("submit", (e) => {
          e.preventDefault();
          if (!cfName.value.trim()) {
            cfName.setAttribute("aria-invalid", "true");
            cfErr.hidden = false;
          }
        });

        // Prefilled form (including a satisfied required radio group with an unchecked sibling): must NOT even be submitted
        document.getElementById("prefilled-form").addEventListener("submit", (e) => {
          e.preventDefault();
          document.getElementById("prefilled-should-never-open").hidden = false;
          fetch("/api/mutate", { method: "POST" }).catch(() => {});
        });
      </script>
    </body></html>`;

    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=form-validation-oracle`,
      viewports: ["1280x800"],
      timeoutBudgetMs: 5000,
    });
    expect(report.partial).toBe(false);
    expect(mutatePostCount).toBe(prevMutate);

    const submitViolations = report.violations.filter((v) =>
      v.statePath.includes("submit(#broken-form)")
    );
    expect(submitViolations.map((v) => v.code).sort()).toEqual([
      "BROKEN_ARIA_REFERENCE",
      "COMPUTED_CONTRAST_FAIL",
      "INVALID_ARIA_STATE",
    ]);
    // Clean form and prefilled form must produce 0 violations
    expect(report.violations.some((v) => v.statePath.includes("submit(#clean-form)"))).toBe(false);
    expect(report.violations.some((v) => v.statePath.includes("submit(#prefilled-form)"))).toBe(false);
  });

  test("rejects malformed anti-slop limits before browser inspection and exposes valid settings in compact context", async () => {
    for (const [field, value] of [
      ["maxBadgesPerViewport", -1],
      ["maxBadgesPerViewport", 2.5],
      ["maxCardBorderRadiusPx", "6"],
      ["maxCardBorderRadiusPx", Infinity],
      ["disallowCenteredHero", "false"],
      ["disallowSplitColorHeading", null],
    ] as const) {
      const aesthetics = { [field]: value };
      const message = `aesthetics.${field}`;
      await expect(parseContractBoundary({ contractInput: { aesthetics } })).rejects.toThrow(message);
      await expect(engine.verify({ url: baseUrl, aesthetics })).rejects.toThrow(message);
    }

    const contract = await parseContractBoundary({ contractInput: {
      aesthetics: {
        disallowSplitColorHeading: true, disallowCenteredHero: false,
        maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6.5,
      },
      roles: Object.fromEntries(Array.from({ length: 80 }, (_, i) => [
        `extended-contract-role-${i}`, { base: ["block"], ownedProperties: ["display"] },
      ])),
    } });
    const context = formatCompactContract(contract);
    expect(context).toContain("disallowSplitColorHeading=true, disallowCenteredHero=false, maxBadgesPerViewport=0, maxCardBorderRadiusPx=6.5");
    expect(context.length).toBeLessThanOrEqual(1200);
  });

  test("AI_SLOP_PATTERN checks a heading after its brief entrance animation", async () => {
    dynamicPageHtml = `<!doctype html><style>
      @keyframes enter { from { opacity:0 } to { opacity:1 } }
      .entrance { animation: enter 40ms 350ms both }
      h1 { color: #111 } .accent { color:#b91c1c }
    </style><main>
      <div class="entrance"><h1 id="entrance">A rendered <span class="accent">accent</span></h1></div>
      <h1 id="hidden" style="opacity:0">A hidden <span class="accent">accent</span></h1>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=heading-entrance`,
      viewports: ["1280x800"],
      aesthetics: { disallowSplitColorHeading: true },
    });
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector)).toEqual(["#entrance"]);
  });

  test("AI_SLOP_PATTERN compares only painted heading text and the position of actual hero text", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin: 24px; background: white; color: black }
      h1 { font: 32px/44px sans-serif; margin: 0 }
      .clip { height: 44px; overflow: hidden }
      .accent { color: #b91c1c }
      .overlay { position: absolute; background: white; inset: 0 }
    </style><main>
      <h1 id="clipped" class="clip">Visible line<span class="accent" style="display:block">Clipped line</span></h1>
      <h1 id="partly-clipped" class="clip" style="height:69px">Visible line<span class="accent" style="display:block">Visible part of the second line</span></h1>
      <h1 id="covered">Plain <span style="position:relative"><span class="accent">Covered</span><span class="overlay"></span></span></h1>
      <h1 id="offscreen">Plain <span class="accent" style="position:absolute;left:200vw">Offscreen</span></h1>
      <h1 id="same-ink" style="color:#111827">One <span style="color:#1f2937">dark ink</span></h1>
      <h1 id="blended" style="color:#808080">Same <span style="color:rgba(0,0,0,.5)">painted ink</span></h1>
      <h1 id="annotations">Words <a href="#annotations" class="accent">#</a> <sup class="accent">1</sup> <small class="accent">aside</small></h1>
      <h1 id="gradient-flat" style="background:linear-gradient(#123,#123);background-clip:text;color:transparent">Flat ink</h1>
      <h1 id="composed">Painted <span style="display:contents" class="accent">accent</span></h1>
      <h1 id="revealed">Painted <span style="visibility:hidden"><span class="accent" style="visibility:visible">accent</span></span></h1>
      <h1 id="decorative">Painted <span class="accent" aria-hidden="true">accent</span></h1>
      <h1 id="chip">Heading <span style="color:white;background:black">BETA</span></h1>
      <div style="background:linear-gradient(to right,#b91c1c,#1d4ed8);background-clip:text;color:transparent">
        <h1 id="gradient-parent">Painted gradient</h1>
      </div>
      <header id="start"><h1 style="display:table;text-align:center">Heading actually starts at the left</h1></header>
      <header id="center"><h1 style="text-align:center">Centered hero text</h1></header>
      <dialog open style="width:480px;text-align:center"><h1 id="dialog-title">Dialog title</h1></dialog>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=painted-aesthetics`,
      viewports: ["1280x800"],
      aesthetics: { disallowSplitColorHeading: true, disallowCenteredHero: true },
    });
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v =>
      [v.measured.pattern, v.target.selector],
    ).sort()).toEqual([
      ["centered-hero-cliche", "#center"],
      ["split-color-heading", "#composed"],
      ["split-color-heading", "#decorative"],
      ["split-color-heading", "#gradient-parent"],
      ["split-color-heading", "#partly-clipped"],
      ["split-color-heading", "#revealed"],
    ]);
  });

  test("AI_SLOP_PATTERN ignores heading text under an opaque descendant surface", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white }
      h1 { position:relative; font:32px/44px sans-serif; color:black }
      .layer { position:absolute; inset:0; color:#b91c1c; padding-left:350px }
      .ink { display:block }
    </style><main>
      <h1 id="covered">Hidden base<span class="layer" style="background:white"><span class="ink">Visible title</span></span></h1>
      <h1 id="directly-covered">Hidden base<span class="layer" style="background:white;padding:0">Visible title</span></h1>
      <h1 id="partially-covered">Some of this heading remains visible<span class="layer" style="background:white;width:100px;padding:0">Accent</span></h1>
      <h1 id="transparent">Visible base<span class="layer"><span class="ink">Visible accent</span></span></h1>
      <h1 id="translucent">Visible base<span class="layer" style="background:white;opacity:.6"><span class="ink">Visible accent</span></span></h1>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=descendant-heading-overlay`,
      viewports: ["1280x800"],
      aesthetics: { disallowSplitColorHeading: true },
    });
    const warnings = report.violations.filter(v => v.code === "AI_SLOP_PATTERN");
    expect(warnings.map(v => v.target.selector).sort()).toEqual(["#partially-covered", "#translucent", "#transparent"]);
  });

  test("AI_SLOP_PATTERN shares visible ink evidence between heading checks", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white }
      h1 { font:32px/44px sans-serif; color:black; margin:4px 0 }
      header h1 { text-align:center }
      .red { color:#b91c1c }
    </style><main>
      <header id="transparent"><h1 style="color:transparent">Invisible centered title</h1></header>
      <header id="transparent-fill"><h1 style="-webkit-text-fill-color:transparent">Invisible fill</h1></header>
      <header id="same-backdrop"><h1 style="color:white">Paper-colored centered title</h1></header>
      <header id="solid-clip"><h1 style="color:transparent;background-color:black;background-clip:text">Visible centered title</h1></header>
      <header id="gradient-clip"><h1 style="color:transparent;background:linear-gradient(90deg,#ef4444 50%,#2563eb 50%);background-clip:text">Visible gradient</h1></header>
      <header id="masked"><h1 style="mask-image:linear-gradient(transparent,transparent)">Invisible under a mask</h1></header>
      <h1 id="filtered" style="filter:brightness(0)">One <span class="red">ink</span></h1>
      <div style="filter:brightness(0)"><h1 id="filtered-wrapper">One <span class="red">ink</span></h1></div>
      <div style="background:black"><h1 id="blended" style="mix-blend-mode:multiply;color:white">Multiplied <span class="red">ink</span></h1></div>
      <h1 id="plain">Two <span class="red">inks</span></h1>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=heading-ink-evidence`,
      viewports: ["1280x800"],
      aesthetics: { disallowSplitColorHeading: true, disallowCenteredHero: true },
    });
    const findings = report.violations.filter(v => v.code === "AI_SLOP_PATTERN");
    expect(findings.map(v => [v.measured.pattern, v.target.selector]).sort()).toEqual([
      ["centered-hero-cliche", "#gradient-clip"],
      ["centered-hero-cliche", "#solid-clip"],
      ["split-color-heading", "#gradient-clip > h1"],
      ["split-color-heading", "#plain"],
    ]);
  });

  test("AI_SLOP_PATTERN resolves heading ink against the visible text box backdrop", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      header,.slot { position:relative; box-sizing:border-box; width:850px; height:124px; background:#b91c1c }
      .clip { padding-top:60px; background-clip:content-box }
      h1 { font:32px/44px sans-serif; margin:0 }
      .offset { position:absolute; top:8px; left:0; right:0 }
      .center { text-align:center; color:white }
      .in-content { top:64px }
      .white { color:white }
      .red { color:#b91c1c }
      .behind { position:absolute; inset:0; background:white; pointer-events:none }
      .over { z-index:1 }
    </style><main>
      <header id="hero-in-padding" class="clip"><h1 class="offset center">Invisible centered title</h1></header>
      <header id="hero-in-content" class="clip"><h1 class="offset in-content center">Visible centered title</h1></header>
      <header id="hero-over-sibling"><span class="behind"></span><h1 class="offset center over">Invisible over white</h1></header>
      <div class="slot clip"><h1 id="split-invisible" class="offset">One <span class="white">invisible accent</span></h1></div>
      <div class="slot clip"><h1 id="split-visible" class="offset">Two <span class="red">visible inks</span></h1></div>
      <div class="slot clip"><h1 id="same-ink-two-backdrops" class="offset" style="color:rgba(0,0,0,.5)">Same ink<span style="display:block;margin-top:12px">Same ink</span></h1></div>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=heading-backdrop-geometry`,
      viewports: ["1280x800"],
      aesthetics: { disallowSplitColorHeading: true, disallowCenteredHero: true },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector]).sort()).toEqual([
      ["centered-hero-cliche", "#hero-in-content"],
      ["split-color-heading", "#split-visible"],
    ]);
  });

  test("AI_SLOP_PATTERN resolves heading ink against glyph-painted backdrops", async () => {
    const glyph = (kind = "") => `<span class="glyph ${kind}">█</span>`;
    const style = `<!doctype html><style>
      body { margin:24px; background:#c00 }
      header { position:relative; isolation:isolate; width:800px; height:80px }
      h1 { position:relative; z-index:1; margin:0; text-align:center; color:white; font:40px/80px monospace }
      .glyph { position:absolute; left:250px; top:-170px; z-index:0; color:white; font:500px/1 monospace; pointer-events:none }
      .matching { color:#c00 }
      .transparent { -webkit-text-fill-color:transparent }
      .distant { left:620px }
      .filtered { color:#c00; filter:brightness(0) invert(1) }
      .opaque { background:#c00 }
      .overhang { width:4px; height:4px }
    </style>`;
    const scenarios = [
      ["same-ink", `${glyph()}<h1>MMMM</h1>`, false],
      ["same-ink-with-span", `${glyph()}<h1><span>MMMM</span></h1>`, false],
      ["same-ink-outside-hit-box", `${glyph("overhang")}<h1>MMMM</h1>`, false],
      ["filtered", `${glyph("filtered")}<h1>MMMM</h1>`, false],
      ["matching-backdrop", `${glyph("matching")}<h1>MMMM</h1>`, true],
      ["transparent-glyph", `${glyph("transparent")}<h1>MMMM</h1>`, true],
      ["distant-glyph", `${glyph("distant")}<h1>MMMM</h1>`, true],
      ["opaque-under-ink", `${glyph()}<h1 class="opaque">MMMM</h1>`, true],
    ] as const;
    const results = [];
    for (const [name, body] of scenarios) {
      dynamicPageHtml = `${style}<main><header>${body}</header></main>`;
      const report = await engine.verify({
        url: `${baseUrl}/dynamic?case=glyph-backdrop-${name}`, viewports: ["1280x800"],
        aesthetics: { disallowCenteredHero: true },
      });
      expect(report.partial, name).toBe(false);
      results.push([name, report.violations.some(v => v.code === "AI_SLOP_PATTERN" && v.measured.pattern === "centered-hero-cliche")]);
    }
    expect(results).toEqual(scenarios.map(([name, , visible]) => [name, visible]));
  });

  test("AI_SLOP_PATTERN leaves headings with unresolved text strokes unclassified", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      h1 { font:36px/56px sans-serif }
      .accent { color:#b91c1c }
      .stroked { paint-order:fill stroke; -webkit-text-stroke:18px black }
    </style><main>
      <h1 id="stroked" class="stroked">Same painted <span class="accent">ink</span></h1>
      <section class="stroked"><h1 id="inherited">Same painted <span class="accent">ink</span></h1></section>
      <section class="stroked"><h1 id="no-stroke" style="-webkit-text-stroke-width:0">Two visible <span class="accent">inks</span></h1></section>
      <h1 id="plain">Two visible <span class="accent">inks</span></h1>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=stroked-heading-inks`,
      viewports: ["1280x800"],
      aesthetics: { disallowSplitColorHeading: true },
    });
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort())
      .toEqual(["#no-stroke", "#plain"]);
  });

  test("AI_SLOP_PATTERN excludes heading inks behind thick line-through paint", async () => {
    const pair = `<span class="red">MMMM</span><span class="blue">MMMM</span>`;
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white }
      h1 { font:40px/1.5 monospace; margin:16px 0; width:max-content }
      .red { color:#c00 } .blue { color:#009 }
      .strike { text-decoration:line-through 100px white }
      .percent { text-decoration-thickness:250% }
      .thin { text-decoration-thickness:1px }
      .clear { text-decoration-color:transparent }
      .underline { text-decoration-line:underline }
      .atomic { display:inline-block }
    </style><main>
      <h1 id="owner" class="strike">${pair}</h1>
      <section class="strike"><h1 id="ancestor">${pair}</h1></section>
      <h1 id="child"><span class="strike percent">${pair}</span></h1>
      <h1 id="thin" class="strike thin">${pair}</h1>
      <h1 id="transparent" class="strike clear">${pair}</h1>
      <h1 id="underline" class="strike underline">${pair}</h1>
      <h1 id="separate-box" class="strike"><span class="atomic">${pair}</span></h1>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=heading-line-through`, viewports: ["1280x800"],
      aesthetics: { disallowSplitColorHeading: true },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort())
      .toEqual(["#separate-box", "#thin", "#transparent", "#underline"]);
  });

  test("AI_SLOP_PATTERN checks ordinary text effects over heading ink", async () => {
    const pair = `<span class="red">MMMM</span><span class="blue">MMMM</span>`;
    const stroke = (kind: string) => `<i class="stroke ${kind}">I</i>`;
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white }
      .grid { display:grid; grid-template-columns:repeat(3, 320px); gap:16px }
      .slot { position:relative; contain:paint }
      h1 { margin:0; position:relative; font:36px/64px monospace }
      .red { color:red } .blue { color:blue }
      .stroke { position:absolute; left:50%; top:40%; font:normal 40px/1 monospace; color:transparent;
        -webkit-text-stroke:500px white; z-index:1; pointer-events:none }
      .shadow { left:-10px; top:-170px; font-size:500px; -webkit-text-stroke-width:0; text-shadow:0 0 white }
      .transparent { -webkit-text-stroke-color:transparent }
      .clipped { width:4px; height:4px; overflow:hidden }
      .thin { font-size:8px; -webkit-text-stroke-width:1px }
      .gradient { width:max-content; color:transparent; background:linear-gradient(90deg,red 50%,blue 50%); background-clip:text }
      header h1 { text-align:center }
    </style><main><div class="grid">
      <section class="slot"><h1 id="stroke-covered">${pair}${stroke("")}</h1></section>
      <section class="slot"><h1 id="sibling-covered">${pair}</h1>${stroke("")}</section>
      <section class="slot"><h1 id="shadow-covered">${pair}<i class="stroke shadow">█</i></h1></section>
      <section class="slot"><h1 id="clipped-stroke">${pair}${stroke("clipped")}</h1></section>
      <section class="slot"><h1 id="transparent-stroke">${pair}${stroke("transparent")}</h1></section>
      <section class="slot"><h1 id="thin-stroke">${pair}${stroke("thin")}</h1></section>
      <section class="slot"><h1 id="gradient-covered" class="gradient">MMMMMMMM${stroke("")}</h1></section>
      <section class="slot"><h1 id="gradient-clear" class="gradient">MMMMMMMM</h1></section>
    </div><header id="centered-covered" class="slot"><h1>${pair}${stroke("")}</h1></header></main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=ordinary-text-effect-heading`, viewports: ["1280x800"],
      aesthetics: { disallowSplitColorHeading: true, disallowCenteredHero: true },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort()).toEqual([
      "#clipped-stroke", "#gradient-clear", "#thin-stroke", "#transparent-stroke",
    ]);
  });

  test("AI_SLOP_PATTERN distinguishes ordinary foreground glyphs from heading ink", async () => {
    const pair = `<span class="red">MMMM</span><span class="blue">MMMM</span>`;
    const glyph = (kind: string) => `<i class="glyph ${kind}">█</i>`;
    const style = `<!doctype html><style>
      body { margin:24px; background:white }
      .grid { display:grid; grid-template-columns:repeat(3, 320px); gap:16px }
      .slot { position:relative; contain:paint }
      h1 { margin:0; position:relative; font:36px/64px monospace }
      .red { color:red } .blue { color:blue }
      .glyph { position:absolute; left:-10px; top:-170px; font:normal 500px/1 monospace; color:white;
        z-index:1; pointer-events:none }
      .behind { z-index:-1 }
      .transparent { -webkit-text-fill-color:transparent }
      .clipped { width:4px; height:4px; overflow:hidden }
      .small { left:98%; top:20%; font-size:12px }
      .overhang { width:4px; height:4px; overflow:visible }
      .gradient { width:max-content; color:transparent; background:linear-gradient(90deg,red 50%,blue 50%); background-clip:text }
      header h1 { text-align:center }
      header .glyph { left:calc(50% - 135px) }
    </style>`;
    const covered = `<div class="grid">
      <section class="slot"><h1 id="glyph-covered">${pair}</h1>${glyph("")}</section>
      <section class="slot"><h1 id="child-glyph-covered">${pair}${glyph("")}</h1></section>
      <section class="slot"><h1 id="gradient-covered" class="gradient">MMMMMMMM</h1>${glyph("")}</section>
      <section class="slot"><h1 id="glyph-overhang">${pair}</h1>${glyph("overhang")}</section>
    </div><header id="centered-covered" class="slot"><h1>${pair}</h1>${glyph("")}</header>`;
    const visible = `<div class="grid">
      <section class="slot"><h1 id="behind-glyph">${pair}</h1>${glyph("behind")}</section>
      <section class="slot"><h1 id="transparent-glyph">${pair}</h1>${glyph("transparent")}</section>
      <section class="slot"><h1 id="clipped-glyph">${pair}</h1>${glyph("clipped")}</section>
      <section class="slot"><h1 id="small-glyph">${pair}</h1>${glyph("small")}</section>
      <section class="slot"><h1 id="adjacent-ink">${pair}</h1></section>
    </div>`;
    for (const [id, content, expected] of [
      ["covered", covered, []],
      ["visible", visible, ["#adjacent-ink", "#behind-glyph", "#clipped-glyph", "#small-glyph", "#transparent-glyph"]],
    ] as const) {
      dynamicPageHtml = style + "<main>" + content + "</main>";
      const report = await engine.verify({
        url: `${baseUrl}/dynamic?case=ordinary-glyph-heading-${id}`, viewports: ["1280x800"],
        aesthetics: { disallowSplitColorHeading: true, disallowCenteredHero: true },
      });
      expect(report.partial).toBe(false);
      expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort()).toEqual([...expected]);
    }
  });

  test("AI_SLOP_PATTERN verifies the paint order of decorations over heading inks", async () => {
    const pair = `<span class="red">MMMM</span><span class="blue">MMMM</span>`;
    const painter = (kind = "") => `<span class="underline ${kind}">MMMMMMMMMMMM</span>`;
    const style = `<!doctype html><style>
      body { margin:24px; background:white }
      section { position:relative; isolation:isolate; width:280px }
      h1 { position:relative; margin:0; font:40px/80px monospace }
      .red { color:#c00 } .blue { color:#009 }
      .underline,.own { text-decoration:underline 200px white; text-underline-offset:-100px; text-decoration-skip-ink:none }
      .underline { position:absolute; left:0; top:0; font:40px/80px monospace; color:transparent;
        white-space:nowrap; pointer-events:none; z-index:1 }
      .behind { z-index:-1 }
      .overhang { width:4px; height:4px }
      .clipped { width:4px; height:4px; overflow:hidden }
      .transparent { text-decoration-color:transparent }
      .overline { text-decoration-line:overline; top:80px }
      .gradient { width:max-content; color:transparent; background:linear-gradient(90deg,red 50%,blue 50%); background-clip:text }
    </style>`;
    const scenarios = [
      ["foreground", `<h1>${pair}</h1>${painter()}`, false],
      ["overhang", `<h1>${pair}</h1>${painter("overhang")}`, false],
      ["earlier-overhang", `${painter("overhang")}<h1>${pair}</h1>`, false],
      ["overline", `<h1>${pair}</h1>${painter("overline")}`, false],
      ["gradient", `<h1 class="gradient">MMMMMMMM</h1>${painter()}`, false],
      ["background", `<h1>${pair}</h1>${painter("behind")}`, true],
      ["background-overhang", `<h1>${pair}</h1>${painter("behind overhang")}`, true],
      ["own", `<h1 class="own">${pair}</h1>`, true],
      ["transparent", `<h1>${pair}</h1>${painter("transparent")}`, true],
      ["clipped", `<h1>${pair}</h1>${painter("clipped")}`, true],
    ] as const;
    const results = [];
    for (const [name, body] of scenarios) {
      dynamicPageHtml = `${style}<main><section>${body}</section></main>`;
      const report = await engine.verify({
        url: `${baseUrl}/dynamic?case=decorated-heading-${name}`, viewports: ["1280x800"],
        aesthetics: { disallowSplitColorHeading: true },
      });
      expect(report.partial, name).toBe(false);
      results.push([name, report.violations.some(v => v.code === "AI_SLOP_PATTERN")]);
    }
    expect(results).toEqual(scenarios.map(([name, , visible]) => [name, visible]));
  });

  test("AI_SLOP_PATTERN excludes text-clipped heading colors behind their own decorations", async () => {
    const pair = `<span class="red">MMMM</span><span class="blue">MMMM</span>`;
    const style = `<!doctype html><style>
      body { margin:24px; background:white }
      h1 { font:40px/80px monospace; margin:0; width:max-content }
      .gradient,.solid-clip span { color:transparent; background-clip:text }
      .gradient { background-image:linear-gradient(90deg,red 50%,blue 50%) }
      .underline { text-decoration:underline 200px white; text-underline-offset:-100px; text-decoration-skip-ink:none }
      .thin { text-decoration-thickness:1px; text-underline-offset:-20px }
      .distant { text-underline-offset:150px }
      .clear { text-decoration-color:transparent }
      .overline { text-decoration-line:overline }
      .red { color:#c00 } .blue { color:#009 }
      .solid-clip .red { background-color:#c00 } .solid-clip .blue { background-color:#009 }
    </style>`;
    const scenarios = [
      ["own", `<h1 class="gradient underline">MMMMMMMM</h1>`, false],
      ["ancestor", `<section class="underline"><h1 class="gradient">MMMMMMMM</h1></section>`, false],
      ["solid-clip", `<h1 class="solid-clip underline">${pair}</h1>`, false],
      ["ordinary-fill", `<h1 class="underline">${pair}</h1>`, true],
      ["thin", `<h1 class="gradient underline thin">MMMMMMMM</h1>`, true],
      ["distant", `<h1 class="gradient underline distant">MMMMMMMM</h1>`, true],
      ["transparent", `<h1 class="gradient underline clear">MMMMMMMM</h1>`, true],
      ["overline", `<h1 class="gradient underline overline">MMMMMMMM</h1>`, true],
    ] as const;
    const results = [];
    for (const [name, body] of scenarios) {
      dynamicPageHtml = `${style}<main>${body}</main>`;
      const report = await engine.verify({
        url: `${baseUrl}/dynamic?case=own-decorated-heading-${name}`, viewports: ["1280x800"],
        aesthetics: { disallowSplitColorHeading: true },
      });
      expect(report.partial, name).toBe(false);
      results.push([name, report.violations.some(v => v.code === "AI_SLOP_PATTERN")]);
    }
    expect(results).toEqual(scenarios.map(([name, , visible]) => [name, visible]));
  });

  test("AI_SLOP_PATTERN compares gradient colors where heading text is visible", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white }
      h1 { font:32px/44px sans-serif; background-clip:text; color:transparent }
    </style><main>
      <h1 id="outside" style="background-image:linear-gradient(90deg,red 90%,blue 90%)">Short title</h1>
      <h1 id="space-only" style="white-space:pre;background-image:linear-gradient(90deg,red 20%,blue 20%)">Short${" ".repeat(140)}</h1>
      <h1 id="inside" style="background-image:linear-gradient(90deg,red 10%,blue 10%)">This title visibly crosses the gradient color stop</h1>
      <h1 id="clipped" style="height:44px;overflow:hidden;background-image:linear-gradient(red 100%,blue 100%)">Visible line<span style="display:block">Clipped line</span></h1>
      <h1 id="legacy" style="display:inline-block;background-image:-webkit-gradient(linear,left top,right top,from(#ff8a00),to(#da1b60))">Ship faster with less</h1>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=heading-gradient-positions`,
      viewports: ["1280x800"],
      aesthetics: { disallowSplitColorHeading: true },
    });
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort()).toEqual([
      "#inside", "#legacy",
    ]);
  });

  test("AI_SLOP_PATTERN does not count gradient colors confined to gaps between glyphs", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white }
      h1 { margin:0; width:max-content; font:50px/60px monospace; color:transparent; background-clip:text }
      .tracking { letter-spacing:100px }
    </style><main>
      <h1 id="tracked-gap" class="tracking" style="background-image:linear-gradient(90deg,blue 13%,red 13%,red 17%,blue 17%)">IIII</h1>
      <h1 id="plain-gap" style="background-image:linear-gradient(90deg,blue 49%,red 49%,red 51%,blue 51%)">IIII</h1>
      <h1 id="tracked-split" class="tracking" style="background-image:linear-gradient(90deg,blue 45%,red 45%)">IIII</h1>
      <h1 id="smooth-split" style="background-image:linear-gradient(90deg,blue,red)">MMMM</h1>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=gradient-glyph-gaps`,
      viewports: ["1280x800"],
      aesthetics: { disallowSplitColorHeading: true },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort()).toEqual([
      "#smooth-split", "#tracked-split",
    ]);
  });

  test("AI_SLOP_PATTERN requires consistent coverage at the heading glyphs, not just in spacing", async () => {
    const pair = (kind: string, glyph = "I") =>
      `<span class="ink red ${kind}">${glyph}<i></i><i class="far"></i></span><span class="ink blue ${kind}">${glyph}<i></i><i class="far"></i></span>`;
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white }
      h1 { width:max-content; margin:0; font:50px/60px monospace }
      .ink { display:inline-block; position:relative; letter-spacing:100px }
      .red { color:red } .blue { color:blue }
      i { position:absolute; inset:0 auto 0 0; background:white }
      .full i { width:50px }
      .tight i { left:2px; width:24px; pointer-events:none }
      .gap i { left:48px; width:32px }
      .faint i { width:50px; opacity:.3 }
      .far { display:none }
      .both i { width:40px }
      .both .far { display:block; right:0; left:auto }
      .gradient { color:transparent; background-clip:text; background-image:linear-gradient(90deg,red 50%,blue 50%) }
      header h1 { width:auto; text-align:center }
    </style><main>
      <h1 id="spacing-covered">${pair("full")}</h1>
      <h1 id="tight-covered">${pair("tight")}</h1>
      <h1 id="gap-covered">${pair("gap")}</h1>
      <h1 id="through-faint-cover">${pair("faint")}</h1>
      <h1 id="tracked-visible">${pair("")}</h1>
      <h1 id="rtl-covered" dir="rtl">${pair("both", "א")}</h1>
      <h1 id="rtl-gap-covered" dir="rtl">${pair("gap", "א")}</h1>
      <h1 id="gradient-covered" class="gradient"><span class="ink full">I<i></i></span><span class="ink full">I<i></i></span></h1>
      <header id="hidden-hero"><h1>${pair("full")}</h1></header>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=heading-letter-spacing-cover`,
      viewports: ["1280x800"],
      aesthetics: { disallowSplitColorHeading: true, disallowCenteredHero: true },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v =>
      [v.measured.pattern, v.target.selector],
    ).sort()).toEqual([
      ["split-color-heading", "#gap-covered"],
      ["split-color-heading", "#rtl-gap-covered"],
      ["split-color-heading", "#through-faint-cover"],
      ["split-color-heading", "#tracked-visible"],
    ]);
  });

  test("AI_SLOP_PATTERN excludes heading ink behind filter-only layers", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white }
      main { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:16px }
      h1 { position:relative; width:max-content; margin:0; font:48px/56px monospace; color:red }
      .gradient { color:transparent; background-clip:text; background-image:linear-gradient(90deg,red 50%,blue 50%) }
      .solid span { color:blue }
      .layer { position:absolute; inset:0; -webkit-backdrop-filter:brightness(0) invert(1); backdrop-filter:brightness(0) invert(1) }
    </style><main>
      <h1 id="gradient-covered" class="gradient">MMMMMMMM<i class="layer"></i></h1>
      <h1 id="click-through-cover" class="gradient">MMMMMMMM<i class="layer" style="pointer-events:none"></i></h1>
      <h1 id="solid-covered" class="solid">MMMM<span>MMMM</span><i class="layer"></i></h1>
      <h1 id="filter-away" class="gradient">MMMMMMMM<i class="layer" style="right:auto;width:12px"></i></h1>
      <h1 id="filter-transparent" class="gradient">MMMMMMMM<i class="layer" style="opacity:0"></i></h1>
      <h1 id="filter-disabled" class="gradient">MMMMMMMM<i class="layer" style="-webkit-backdrop-filter:none;backdrop-filter:none"></i></h1>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=filter-only-heading-cover`,
      viewports: ["1280x800"],
      aesthetics: { disallowSplitColorHeading: true },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort()).toEqual([
      "#filter-away", "#filter-disabled", "#filter-transparent",
    ]);
  });

  test("AI_SLOP_PATTERN compares text-clipped heading paint after inset shadows", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white }
      main { display:grid; grid-template-columns:repeat(3, minmax(0, 1fr)); gap:16px }
      h1 { margin:0; width:max-content; font:48px/56px monospace }
      .gradient { background:linear-gradient(90deg,red 50%,blue 50%); background-clip:text; color:transparent }
      .covered { box-shadow:inset 0 0 0 1000px white }
      .solid { color:red }
      .solid span { color:blue }
      .clipped span { display:inline-block; background-clip:text; color:transparent; background-color:red }
      .clipped span + span { background-color:blue }
      .masked span { box-shadow:inset 0 0 0 1000px white }
    </style><main>
      <h1 id="gradient-covered" class="gradient covered">MMMMMMMM</h1>
      <h1 id="nested-covered" class="gradient covered"><span>MMMMMMMM</span></h1>
      <h1 id="solid-visible" class="solid covered">MMMM<span>MMMM</span></h1>
      <h1 id="partial-shadow" class="gradient" style="line-height:70px;box-shadow:inset 42px 0 white">MMMMMMMM</h1>
      <h1 id="faint-shadow" class="gradient" style="box-shadow:inset 0 0 0 1000px rgb(255 255 255 / .2)">MMMMMMMM</h1>
      <h1 id="near-opaque-shadow" class="gradient" style="box-shadow:inset 0 0 0 1000px rgb(255 255 255 / .99)">MMMMMMMM</h1>
      <h1 id="transparent-shadow" class="gradient" style="box-shadow:inset 0 0 0 1000px transparent">MMMMMMMM</h1>
      <h1 id="no-shadow" class="gradient">MMMMMMMM</h1>
      <h1 id="clipped-covered" class="clipped masked"><span>MMMM</span><span>MMMM</span></h1>
      <h1 id="clipped-visible" class="clipped"><span>MMMM</span><span>MMMM</span></h1>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=heading-inset-shadow`,
      viewports: ["1280x800"],
      aesthetics: { disallowSplitColorHeading: true },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort()).toEqual([
      "#clipped-visible", "#faint-shadow", "#no-shadow", "#partial-shadow", "#solid-visible", "#transparent-shadow",
    ]);
  });

  test("AI_SLOP_PATTERN does not sample heading gradients through reflected scales", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white }
      main,section { width:800px }
      h1 { margin:0; width:800px; font:100px/110px monospace; text-align:right;
        color:transparent; background-clip:text; background-image:linear-gradient(90deg,red 15%,blue 15%) }
      .reflect { scale:-1 1 }
      .split { background-image:linear-gradient(90deg,red 80%,blue 80%) }
    </style><main>
      <h1 id="reflected-heading" class="reflect">MMMM</h1>
      <section class="reflect"><h1 id="reflected-ancestor">MMMM</h1></section>
      <h1 id="plain-single-color">MMMM</h1>
      <h1 id="positive-scale" class="split" style="scale:.85 1">MMMM</h1>
      <h1 id="plain-split" class="split">MMMM</h1>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=reflected-gradient-heading`,
      viewports: ["1280x800"],
      aesthetics: { disallowSplitColorHeading: true },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort()).toEqual([
      "#plain-split", "#positive-scale",
    ]);
  });

  test("AI_SLOP_PATTERN checks inward outlines on heading text", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,240px); gap:16px }
      h1 { margin:0; width:240px; height:64px; font:bold 32px/64px sans-serif; white-space:nowrap }
      .gradient { background:linear-gradient(90deg,red,blue); background-clip:text; color:transparent }
      .covered { outline:40px solid white; outline-offset:-40px }
      .faint { outline-color:rgba(255,255,255,.2) }
      .thin { outline:2px solid white; outline-offset:-2px }
      .outward { outline-offset:0 }
      .red { color:red } .blue { color:blue }
    </style><main>
      <h1 id="covered-gradient" class="gradient covered">Two color title</h1>
      <h1 id="covered-spans" class="covered"><span class="red">Left type</span> <span class="blue">Right</span></h1>
      <h1 id="faint-outline" class="gradient covered faint">Two color title</h1>
      <h1 id="thin-outline" class="gradient thin">Two color title</h1>
      <h1 id="outward-outline" class="gradient thin outward">Two color title</h1>
      <h1 id="plain-heading" class="gradient">Two color title</h1>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=heading-inward-outline`,
      viewports: ["1280x800"],
      aesthetics: { disallowSplitColorHeading: true },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort()).toEqual([
      "#faint-outline", "#outward-outline", "#plain-heading", "#thin-outline",
    ]);
  });

  test("AI_SLOP_PATTERN does not compare heading inks behind translucent paint", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white }
      h1 { margin:0 0 12px; font:bold 42px/1.25 sans-serif }
      .ink { position:relative; display:inline-block; color:red }
      .blue { color:blue }
      .veil::after,.overlay { content:""; position:absolute; inset:0; background:rgba(255,255,255,.99); pointer-events:none }
      .partial::after { bottom:80% }
      .clear::after { background:transparent }
      .gradient { position:relative; display:table; color:transparent; background:linear-gradient(90deg,red,blue); background-clip:text }
    </style><main>
      <h1 id="pseudo-covered-inks"><span class="ink veil">Left words</span> <span class="ink blue veil">Right words</span></h1>
      <h1 id="descendant-covered-inks"><span class="ink">Left words<i class="overlay"></i></span> <span class="ink blue">Right words<i class="overlay"></i></span></h1>
      <h1 id="gradient-covered-inks" class="gradient veil">Gradient from left to right</h1>
      <h1 id="partial-inks"><span class="ink veil partial">Left words</span> <span class="ink blue veil partial">Right words</span></h1>
      <h1 id="clear-inks"><span class="ink veil clear">Left words</span> <span class="ink blue veil clear">Right words</span></h1>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=translucent-heading-inks`, viewports: ["1280x800"],
      aesthetics: { disallowSplitColorHeading: true },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort())
      .toEqual(["#clear-inks", "#partial-inks"]);
  });

  test("AI_SLOP_PATTERN does not use unblended stops as visible heading inks", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      section { padding:16px; background:#111827 }
      h1 { margin:0 0 12px; font:40px/1.25 sans-serif }
      .gradient { display:table; background-image:linear-gradient(90deg,red,blue); background-clip:text; color:transparent }
    </style><main>
      <section><h1 class="gradient" id="screen-on-white" style="background-color:white;background-blend-mode:screen">Color from left to right</h1></section>
      <h1 class="gradient" id="multiply-on-black" style="background-color:black;background-blend-mode:multiply">Color from left to right</h1>
      <h1 class="gradient" id="normal" style="background-color:white;background-blend-mode:normal">Color from left to right</h1>
      <h1 class="gradient" id="unused-blend" style="background-color:white;background-blend-mode:normal,screen">Color from left to right</h1>
      <h1 id="inert-blend" style="background-blend-mode:screen">Black text and <span style="color:#b91c1c">red ink</span></h1>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=heading-background-blend`,
      viewports: ["1280x800"],
      aesthetics: { disallowSplitColorHeading: true },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort())
      .toEqual(["#inert-blend", "#normal", "#unused-blend"]);
  });

  test("AI_SLOP_PATTERN requires a painted outer shadow for an otherwise unpainted card", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      article { width:260px; min-height:64px; padding:12px; border-radius:24px; margin:12px }
    </style><main>
      <article id="transparent-shadow" style="box-shadow:0 0 6px 4px transparent">No surface</article>
      <article id="zero-shadow" style="box-shadow:0 0 0 black">No area</article>
      <article id="white-shadow" style="box-shadow:0 4px 8px white">Paper on paper</article>
      <article id="outer-shadow" style="box-shadow:0 1px 8px #64748b,inset 0 0 2px #111">Visible outer shadow</article>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=card-shadow-paint`,
      viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6 },
    });
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector)).toEqual(["#outer-shadow"]);
  });

  test("AI_SLOP_PATTERN measures the spread-adjusted corner of a visible shadow", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,240px); gap:60px 40px }
      .card { box-sizing:border-box; width:240px; height:80px; padding:12px; border-radius:24px }
      .expanded { border-radius:4px; box-shadow:0 0 0 4px black }
    </style><main>
      <article class="card" id="square-shadow" style="box-shadow:0 40px 0 -24px black">Square shadow</article>
      <article class="card" id="at-limit" style="box-shadow:0 40px 0 -18px black">Six pixel shadow</article>
      <article class="card" id="reduced" style="box-shadow:0 40px 0 -16px black">Eight pixel shadow</article>
      <article class="card expanded" id="expanded">Eight pixel shadow</article>
      <article class="card" id="blurred" style="box-shadow:0 1px 8px #64748b">Blur does not change the radius</article>
      <article class="card" id="painted-card" style="background:#b91c1c;color:white;box-shadow:0 40px 0 -24px black">Only the fill has a curved corner</article>
      <article class="card" id="cubic-adjustment" style="border-radius:3px;box-shadow:0 0 0 6px black">Small corner with a large spread</article>
      <article class="card" id="no-shadow-shape" style="box-shadow:0 65px 8px -44px black">The shadow collapses</article>
      <article class="card" id="zero-spread-offset" style="box-shadow:0 20px 0 black">Offset alone does not change the radius</article>
      <article class="card" id="asymmetric-offset" style="border-radius:24px 0 0;box-shadow:0 90px 0 black">The top corner of the shifted shadow is curved</article>
    </main><div style="height:940px"></div><article class="card expanded" id="expanded-below">Eight pixel shadow below the fold</article><div style="height:150px"></div>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=card-shadow-spread`,
      viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.target.selector, v.measured.radiusPx]).sort()).toEqual([
      ["#asymmetric-offset", 24], ["#blurred", 24], ["#cubic-adjustment", 8], ["#expanded", 8], ["#expanded-below", 8],
      ["#painted-card", 24], ["#reduced", 8], ["#zero-spread-offset", 24],
    ]);
  });

  test("AI_SLOP_PATTERN checks the visible background under inset shadows", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,240px); gap:24px }
      .card { box-sizing:border-box; width:240px; height:80px; padding:12px; border-radius:24px; background:#f66 }
      .badge { display:inline-block; width:100px; height:40px; border-radius:20px; background:#f66 }
    </style><section>
      <span id="badge-hidden" class="badge" style="box-shadow:inset 0 0 0 100px white">Covered</span>
      <span id="badge-border" class="badge" style="box-shadow:inset 0 0 0 100px white;border:2px solid #111">Border remains</span>
      <span id="badge-partial" class="badge" style="box-shadow:inset 0 0 0 4px white">Visible center</span>
      <span id="badge-blur" class="badge" style="box-shadow:inset 0 0 2px white">Visible center through shallow blur</span>
    </section><main>
      <article class="card" id="full-cover" style="box-shadow:inset 0 0 0 100px white">Covered background</article>
      <article class="card" id="covered-edge" style="box-shadow:inset 0 0 0 4px white">The outer arc is hidden even though the center remains</article>
      <article class="card" id="partial-cover" style="box-shadow:inset 0 0 0 100px rgb(255 255 255/.5)">The outer arc remains visible</article>
      <article class="card" id="full-color" style="box-shadow:inset 0 0 0 100px #1648a5">The replacement color still paints the arc</article>
      <article class="card" id="visible-border" style="box-shadow:inset 0 0 0 100px white;border:3px solid #111">The border still paints the arc</article>
      <article class="card" id="no-inset-paint" style="box-shadow:inset 0 0 0 -12px white">The shadow does not reach the arc</article>
      <article class="card" id="visible-outset" style="box-shadow:inset 0 0 0 100px white,0 0 0 4px black">An independent outer shadow remains</article>
      <article class="card" id="blurred-cover" style="box-shadow:inset 0 0 4px 100px white">Blurred fill covers the background</article>
      <article class="card" id="shifted-cover" style="border-radius:24px 0 0;box-shadow:inset 24px 0 0 white">Only the rounded corner is covered</article>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=inset-shadow-background`,
      viewports: ["1280x800"],
      aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector, v.measured.count ?? v.measured.radiusPx]).sort()).toEqual([
      ["excessive-badge-clutter", "#badge-border", 3],
      ["oversized-card-radius", "#full-color", 24], ["oversized-card-radius", "#no-inset-paint", 24],
      ["oversized-card-radius", "#partial-cover", 24], ["oversized-card-radius", "#visible-border", 24],
      ["oversized-card-radius", "#visible-outset", 28],
    ]);
  });

  test("AI_SLOP_PATTERN checks inset paint from other elements before accepting a surface", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,264px); gap:24px }
      .card,.badge { position:relative; box-sizing:border-box; padding:12px; background:#f66 }
      .card { width:240px; height:80px; border-radius:24px }
      .badge { display:inline-block; width:148px; height:40px; border-radius:16px }
      .cover,.generated::after { content:""; position:absolute; inset:0; box-shadow:inset 0 0 0 100px white }
      .thin .cover { box-shadow:inset 0 0 0 2px white }
      .slot { position:relative; isolation:isolate; padding:12px; background:#f66 }
      .slot .card { z-index:1; background:white }
    </style><div>
      <span class="badge" id="hidden-inset-badge">Hidden<span class="cover"></span></span>
      <span class="badge thin" id="exposed-inset-badge">Visible<span class="cover"></span></span>
    </div><main>
      <article class="card" id="inset-child">Covered<span class="cover"></span></article>
      <article class="card" id="pointerless-inset-child">Covered<span class="cover" style="pointer-events:none"></span></article>
      <article class="card generated" id="inset-pseudo">Covered by generated paint</article>
      <article class="card thin" id="thin-inset-child">Visible corner<span class="cover"></span></article>
      <article class="card" id="clear-inset-child">Visible corner<span class="cover" style="box-shadow:inset 0 0 0 100px transparent"></span></article>
      <article class="card" id="negative-inset-child">Visible corner<span class="cover" style="box-shadow:inset 0 0 0 -12px white"></span></article>
      <div class="slot"><span class="cover"></span><article class="card" id="paper-on-inset-sibling">White on sibling inset</article></div>
      <div class="slot thin"><span class="cover"></span><article class="card" id="paper-beside-inset-sibling">White on clear red center</article></div>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=foreign-inset-shadows`, viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6, maxBadgesPerViewport: 0 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector, v.measured.count ?? v.measured.radiusPx]).sort()).toEqual([
      ["excessive-badge-clutter", "#exposed-inset-badge", 1],
      ["oversized-card-radius", "#clear-inset-child", 24], ["oversized-card-radius", "#negative-inset-child", 24],
      ["oversized-card-radius", "#paper-beside-inset-sibling", 24], ["oversized-card-radius", "#thin-inset-child", 24],
    ]);
  });

  test("AI_SLOP_PATTERN checks the composite paint of overlapping shadow layers", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,264px); gap:24px }
      .slot { padding:12px }
      .gray { background:#808080 }
      .card { box-sizing:border-box; width:240px; height:80px; padding:12px; border-radius:24px }
    </style><main>
      <div class="slot"><article class="card" id="under-paper" style="box-shadow:0 0 0 8px white,0 0 0 4px black">Hidden shadow</article></div>
      <div class="slot"><article class="card" id="visible-front" style="box-shadow:0 0 0 4px black,0 0 0 8px white">Visible foreground</article></div>
      <div class="slot"><article class="card" id="exposed-edge" style="box-shadow:0 0 0 2px white,0 0 0 4px black">Visible outer edge</article></div>
      <div class="slot"><article class="card" id="under-translucent" style="box-shadow:0 0 0 8px rgb(255 255 255/.5),0 0 0 4px black">Visible through the foreground</article></div>
      <div class="slot"><article class="card" id="under-stacked" style="box-shadow:0 0 0 8px rgb(255 255 255/.9),0 0 0 6px rgb(255 255 255/.9),0 0 0 4px black">Contrast lost through two layers</article></div>
      <div class="slot gray"><article class="card" id="matching-composite" style="box-shadow:0 0 0 4px rgb(255 255 255/.5),0 0 0 4px black">The combined paint matches the background</article></div>
      <div class="slot"><article class="card" id="wide-front" style="box-shadow:0 0 0 8px #444,0 0 0 4px black">Only the larger foreground counts</article></div>
      <div class="slot"><article class="card" id="blurred-cover" style="box-shadow:0 0 4px 12px white,0 0 0 4px black">Shadow lost under overlapping blur</article></div>
      <div class="slot"><article class="card" id="blurred-away" style="box-shadow:0 190px 4px white,0 0 0 4px black">Disjoint blur leaves the dark shadow visible</article></div>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=overlapping-shadow-layers`,
      viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.target.selector, v.measured.radiusPx]).sort()).toEqual([
      ["#blurred-away", 28], ["#exposed-edge", 28], ["#under-translucent", 28], ["#visible-front", 28], ["#wide-front", 32],
    ]);
  });

  test("AI_SLOP_PATTERN uses only uncovered shadow paint at the measured corner", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,240px); gap:24px }
      .card { position:relative; box-sizing:border-box; width:240px; height:80px; padding:12px; border-radius:24px; box-shadow:0 0 0 4px black }
      .cover,.pseudo::after { content:""; position:absolute; inset:-8px; background:white }
      .inside::after { inset:0 }
      .click-through::after { pointer-events:none }
      .one-corner::after { inset:-8px auto auto -8px; width:90px; height:50px }
      .large-left { border-radius:24px 1px 1px 1px }
      .large-right { border-radius:1px 24px 1px 1px }
      .translucent::after { opacity:.5 }
      .nearly-opaque::after { opacity:.99 }
    </style><main>
      <article id="covered-shadow" class="card pseudo">Covered card and shadow</article>
      <article id="click-through-shadow" class="card pseudo click-through">Covered by pointerless paint</article>
      <article id="descendant-cover" class="card">Covered by a descendant<span class="cover"></span></article>
      <article id="outside-only" class="card pseudo inside">Only the shadow stays visible</article>
      <article id="covered-large-corner" class="card pseudo one-corner large-left">Only small corners remain</article>
      <article id="exposed-large-corner" class="card pseudo one-corner large-right">Large corner remains visible</article>
      <article id="under-translucent-cover" class="card pseudo translucent">Shadow seen through cover</article>
      <article id="under-nearly-opaque-cover" class="card pseudo nearly-opaque">Shadow lost under the cover</article>
      <article id="under-faded-descendant-cover" class="card">Shadow lost under a descendant<span class="cover" style="opacity:.99"></span></article>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=shadow-corner-visibility`,
      viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.target.selector, v.measured.radiusPx]).sort()).toEqual([
      ["#exposed-large-corner", 28], ["#outside-only", 28], ["#under-translucent-cover", 28],
    ]);
  });

  test("AI_SLOP_PATTERN checks overlapping sibling paint at exterior shadow samples", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,240px); gap:24px }
      .slot { position:relative; isolation:isolate }
      .card { position:relative; z-index:1; box-sizing:border-box; width:240px; height:80px; padding:12px; border-radius:24px; box-shadow:0 0 0 4px black }
      .cover { position:absolute; z-index:2; inset:-8px; background:white }
      .behind { z-index:0 }
      .click-through { pointer-events:none }
      .north,.south { height:8px }
      .north { bottom:auto }
      .south { top:auto }
      .west,.east { width:8px }
      .west { right:auto }
      .east { left:auto }
    </style><main>
      <div class="slot"><article class="card" id="sibling-covers-all">Hidden shadow</article><span class="cover"></span></div>
      <div class="slot"><article class="card" id="sibling-covers-exterior">Only shadow hidden</article><span class="cover north"></span><span class="cover south"></span><span class="cover west"></span><span class="cover east"></span></div>
      <div class="slot"><article class="card" id="click-through-front">Hidden shadow</article><span class="cover click-through"></span></div>
      <div class="slot"><article class="card" id="sibling-behind">Visible shadow</article><span class="cover behind"></span></div>
      <div class="slot"><article class="card" id="click-through-behind">Visible shadow</article><span class="cover behind click-through"></span></div>
      <div class="slot"><article class="card" id="sibling-covers-one-edge">Rest of shadow visible</article><span class="cover north"></span></div>
      <div class="slot"><article class="card" id="almost-opaque-sibling">Shadow lost</article><span class="cover" style="opacity:.99"></span></div>
      <div class="slot"><article class="card" id="translucent-sibling">Shadow visible through cover</article><span class="cover" style="opacity:.5"></span></div>
      <div class="slot" style="opacity:.5"><article class="card" id="shared-opacity">Hidden shadow</article><span class="cover"></span></div>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=exterior-shadow-sibling-cover`,
      viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.target.selector, v.measured.radiusPx]).sort()).toEqual([
      ["#click-through-behind", 28], ["#sibling-behind", 28], ["#sibling-covers-one-edge", 28], ["#translucent-sibling", 28],
    ]);
  });

  test("AI_SLOP_PATTERN requires outer shadow paint to survive ancestor clipping", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      .card { width:240px; height:80px; padding:12px; border-radius:24px; box-shadow:0 0 12px #334155 }
      .clip { width:264px; height:104px; overflow:hidden; border-radius:24px; margin:24px 0 }
    </style><main>
      <div class="clip"><article id="fully-clipped" class="card">Covered shadow</article></div>
      <div class="clip" style="border:8px solid transparent"><article id="border-clipped" class="card">Clipped at the padding edge</article></div>
      <div class="clip" style="overflow:visible;contain:paint"><article id="contained" class="card">Paint containment</article></div>
      <div class="clip" style="width:300px"><article id="exposed-side" class="card">Shadow visible to the right</article></div>
      <article id="exposed" class="card">Unclipped shadow</article>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=outer-shadow-clipping`,
      viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6 },
    });
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort())
      .toEqual(["#exposed", "#exposed-side"]);
  });

  test("AI_SLOP_PATTERN skips card and badge surfaces under unresolved paint effects", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white }
      .card { width:240px; height:80px; padding:12px; background:#b91c1c; color:white; border-radius:24px }
      .badge { display:inline-block; padding:4px 12px; background:#ccc; color:black; border-radius:999px }
    </style><main>
      <article class="card" id="hidden-card" style="filter:opacity(0)">Invisible card</article>
      <span class="badge" id="hidden-badge" style="filter:opacity(0)">Invisible badge</span>
      <div style="filter:opacity(0)">
        <article class="card" id="filtered-ancestor-card">Card inside the filter</article>
        <span class="badge" id="filtered-ancestor-badge">Badge inside the filter</span>
      </div>
      <div style="mask-image:linear-gradient(transparent,transparent)">
        <article class="card" id="masked-card">Card inside the mask</article>
        <span class="badge" id="masked-badge">Badge inside the mask</span>
      </div>
      <article class="card" id="visible-card">Visible card</article>
      <span class="badge" id="visible-badge">Visible badge</span>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=filtered-card-and-badge`,
      viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6, maxBadgesPerViewport: 0 },
    });
    const findings = report.violations.filter(v => v.code === "AI_SLOP_PATTERN");
    expect(findings.map(v => v.target.selector).sort()).toEqual(["#visible-badge", "#visible-card"]);
    expect(findings.find(v => v.target.selector === "#visible-badge")?.measured.count).toBe(1);
  });

  test("AI_SLOP_PATTERN requires a visible oversized corner on a card", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white }
      .card { position:relative; width:240px; height:65px; padding:12px; margin:8px; background:#b91c1c; color:white; border-radius:24px }
      .cover { position:absolute; inset:0; background:white; color:black }
    </style><main>
      <article class="card" id="covered-card">Covered<span class="cover">Square cover</span></article>
      <article class="card" id="visible-corner">Inset<span class="cover" style="inset:14px">Visible corners</span></article>
      <article class="card" id="visible-through-alpha">Alpha<span class="cover" style="opacity:.5">Translucent cover</span></article>
      <article class="card" id="clips-child" style="overflow:hidden">Clipping<span class="cover">Clipped child</span></article>
      <article class="card" id="clips-click-through" style="overflow:hidden">Clipping<span class="cover" style="pointer-events:none">Clipped click-through child</span></article>
      <article class="card" id="clips-image" style="overflow:hidden">Clipping<svg aria-hidden="true" style="position:absolute;inset:0;width:100%;height:100%"><rect width="100%" height="100%" fill="white"/></svg></article>
      <article class="card" id="clips-click-through-image" style="overflow:hidden">Clipping<svg aria-hidden="true" style="position:absolute;inset:0;width:100%;height:100%;pointer-events:none"><rect width="100%" height="100%" fill="white"/></svg></article>
      <article class="card" id="clips-inset" style="overflow:clip">Visible arc<span class="cover" style="inset:14px">Inset child</span></article>
      <article class="card" id="clips-border" style="overflow:hidden;border:4px solid #334155">Visible border<span class="cover">Clipped child</span></article>
      <article class="card" id="visible-shadow" style="box-shadow:0 0 12px #334155">Shadow<span class="cover">Square cover</span></article>
      <article class="card" id="single-corner-covered" style="border-radius:24px 4px 4px 4px">
        One rounded corner<span class="cover" style="width:38px;height:38px;right:auto;bottom:auto">Cover</span>
      </article>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=card-corner-paint`,
      viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6 },
    });
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort()).toEqual([
      "#clips-border", "#clips-inset", "#visible-corner", "#visible-shadow", "#visible-through-alpha",
    ]);
  });

  test("AI_SLOP_PATTERN checks in-flow pseudo-element paint before reporting card corners", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,240px); gap:24px }
      .card { display:block; box-sizing:border-box; width:240px; height:80px; padding:16px; background:#f66; border-radius:24px }
      .relative::after { content:""; display:block; position:relative; left:-16px; top:-16px; width:240px; height:80px; background:white }
      .static::before { content:""; display:block; margin:-16px 0 0 -16px; width:240px; height:80px; background:white }
      .uncovered::after { left:20px; top:20px; width:60px; height:16px }
      .clear::after { background:transparent }
      .slot { position:relative; isolation:isolate; height:80px; box-sizing:border-box; background:#f66 }
      .slot::before { content:""; position:relative; display:block; width:240px; height:80px; background:white }
      .slot .card { position:absolute; z-index:1; inset:0; background:white }
    </style><main>
      <article class="card relative" id="relative-cover"></article>
      <article class="card static" id="static-cover"></article>
      <article class="card relative uncovered" id="exposed-relative"></article>
      <article class="card relative clear" id="transparent-relative"></article>
      <div class="slot"><article class="card" id="relative-backdrop">White on white generated paint</article></div>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=in-flow-pseudo-paint`, viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort())
      .toEqual(["#exposed-relative", "#transparent-relative"]);
  });

  test("AI_SLOP_PATTERN rejects paint hidden by descendant borders", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      .card,.badge,.ink,.title { position:relative }
      .card,.badge { box-sizing:border-box; background:#f66; padding:12px }
      .card { width:240px; height:80px; border-radius:24px; margin:12px }
      .badge { display:inline-block; width:148px; height:40px; border-radius:16px }
      .frame { position:absolute; inset:0; box-sizing:border-box; border:40px solid white }
      .badge .frame { border-width:20px }
      .thin .frame { border-width:2px }
      .pointerless .frame { pointer-events:none }
      .pseudo-border::after { content:""; position:absolute; inset:0; box-sizing:border-box; border:40px solid white; pointer-events:none }
      .title .frame { border-width:24px }
      .ink { display:inline-block; color:blue }
    </style><main>
      <span class="badge" id="hidden-badge">Hidden<span class="frame"></span></span>
      <span class="badge thin" id="exposed-badge">Visible<span class="frame"></span></span>
      <article class="card" id="covered-card-border">Hidden<span class="frame"></span></article>
      <article class="card pointerless" id="pointerless-card-border">Hidden<span class="frame"></span></article>
      <article class="card pseudo-border" id="pseudo-card-border">Hidden by generated border</article>
      <article class="card thin" id="exposed-card-border">Visible<span class="frame"></span></article>
      <article class="card" id="clear-card-border">Visible<span class="frame" style="border-color:transparent"></span></article>
      <h1 class="title pointerless" id="covered-heading-border">Visible <span class="ink">Covered ink<span class="frame"></span></span></h1>
      <h1 id="exposed-heading-border">Visible <span class="ink">Visible ink</span></h1>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=descendant-border-paint`, viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6, maxBadgesPerViewport: 0, disallowSplitColorHeading: true },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector, v.measured.count ?? v.measured.radiusPx ?? null]).sort()).toEqual([
      ["excessive-badge-clutter", "#exposed-badge", 1],
      ["oversized-card-radius", "#clear-card-border", 24], ["oversized-card-radius", "#exposed-card-border", 24],
      ["split-color-heading", "#exposed-heading-border", null],
    ]);
  });

  test("AI_SLOP_PATTERN does not sample unreflected corner positions on transformed cards", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,240px); gap:24px }
      .card { position:relative; box-sizing:border-box; width:240px; height:80px; padding:12px; background:#f66; border-radius:24px 0 0 0 }
      .cover { position:absolute; left:0; top:0; width:32px; height:32px; background:white }
    </style><main>
      <article class="card" id="matrix-flip" style="transform:scaleX(-1)">The rounded corner is hidden<span class="cover"></span></article>
      <div style="transform:scaleY(-1)"><article class="card" id="ancestor-flip">The rounded corner is hidden<span class="cover"></span></article></div>
      <article class="card" id="scale-flip" style="scale:-1 1">The rounded corner is hidden<span class="cover"></span></article>
      <article class="card" id="plain">The rounded corner is visible</article>
      <article class="card" id="scaled" style="transform:scaleX(1.1)">The rounded corner is visible</article>
      <article class="card" id="plain-covered">The rounded corner is hidden<span class="cover"></span></article>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=reflected-card-corners`, viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.target.selector, v.measured.radiusPx]).sort()).toEqual([["#plain", 24], ["#scaled", 24]]);
  });

  test("AI_SLOP_PATTERN applies element and ancestor opacity to surface paint", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      .grid { display:grid; grid-template-columns:repeat(3,240px); gap:20px }
      .card { box-sizing:border-box; width:240px; height:80px; padding:12px; border-radius:24px }
      .fill { background:red }
      .border { border:3px solid red }
      .shadow { box-shadow:0 0 6px 4px red }
      .faint { opacity:.0001 }
      .nested { opacity:.1 }
      .visible { opacity:.15 }
      .badge { display:inline-block; padding:8px 16px; border-radius:999px }
    </style><main>
      <div class="grid">
        <article id="own-opacity-fill" class="card fill faint">Faint fill</article>
        <div class="faint"><article id="ancestor-opacity-border" class="card border">Faint border</article></div>
        <div class="faint"><article id="ancestor-opacity-shadow" class="card shadow">Faint shadow</article></div>
        <div class="nested"><div class="nested"><article id="nested-opacity-fill" class="card fill">Faint nested fill</article></div></div>
        <article id="subthreshold-fill" class="card" style="background:#f7f7f7;opacity:.5">Below visible paint threshold</article>
        <article id="visible-fill" class="card fill visible">Visible fill</article>
        <div class="visible"><article id="visible-border" class="card border">Visible border</article></div>
        <div class="visible"><article id="visible-shadow" class="card shadow">Visible shadow</article></div>
      </div>
      <span id="own-opacity-badge" class="badge fill faint">Faint badge</span>
      <span class="faint"><span id="ancestor-opacity-badge" class="badge border">Faint badge border</span></span>
      <span id="visible-badge" class="badge fill visible">Visible badge</span>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=surface-paint-opacity`,
      viewports: ["1280x800"],
      aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector, v.measured.count ?? v.measured.radiusPx ?? null]).sort()).toEqual([
      ["excessive-badge-clutter", "#visible-badge", 1],
      ["oversized-card-radius", "#visible-border", 24],
      ["oversized-card-radius", "#visible-fill", 24],
      ["oversized-card-radius", "#visible-shadow", 28],
    ]);
  });

  test("AI_SLOP_PATTERN compares surface paint with the backdrop at its drawn location", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      .parent { position:relative; width:850px; height:112px; padding:100px 16px 16px; background:#b91c1c; background-clip:content-box }
      .narrow { position:relative; width:130px; height:100px; background:#b91c1c; margin-top:24px }
      .card { position:absolute; box-sizing:border-box; width:240px; height:80px; padding:12px; border-radius:24px; background:white }
      .badge { position:absolute; padding:8px 16px; border-radius:999px; background:white }
      .active { background:red }
    </style><main>
      <section class="parent">
        <article id="paper-in-padding" class="card" style="top:8px;left:16px">White on white padding</article>
        <article id="red-in-padding" class="card active" style="top:8px;left:278px">Red on white padding</article>
        <span id="paper-badge-in-padding" class="badge" style="top:10px;left:550px">White on white padding</span>
        <article id="mixed-backdrop" class="card" style="top:64px;left:550px">Spans two background colors</article>
        <article id="paper-in-content" class="card" style="top:108px;left:16px">White on red content</article>
        <span id="paper-badge-in-content" class="badge" style="top:112px;left:278px">White on red content</span>
      </section>
      <section class="narrow">
        <article id="paper-outside-parent" class="card" style="top:8px;left:170px">White outside red box</article>
        <article id="red-outside-parent" class="card active" style="top:8px;left:436px">Red outside red box</article>
      </section>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=surface-backdrop-geometry`,
      viewports: ["1280x800"],
      aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector, v.measured.count ?? v.measured.radiusPx ?? null]).sort()).toEqual([
      ["excessive-badge-clutter", "#paper-badge-in-content", 1],
      ["oversized-card-radius", "#paper-in-content", 24],
      ["oversized-card-radius", "#red-in-padding", 24],
      ["oversized-card-radius", "#red-outside-parent", 24],
    ]);
  });

  test("AI_SLOP_PATTERN resolves ancestor inset shadows in the backdrop", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,280px); gap:24px }
      .slot { position:relative; box-sizing:border-box; padding:16px; background:#f66 }
      .covered { box-shadow:inset 0 0 0 1000px white }
      .card { box-sizing:border-box; width:240px; height:80px; padding:12px; border-radius:24px; background:white }
      .badge { display:inline-block; padding:8px 16px; border-radius:20px; background:white }
      .blue { background:#93c5fd }
    </style><main>
      <div class="slot covered"><article class="card" id="paper-on-inset">Same as the inset paint</article></div>
      <div class="slot covered"><article class="card blue" id="blue-on-inset">Different from the inset paint</article></div>
      <div class="slot" style="box-shadow:inset 0 0 0 3px white"><article class="card" id="away-from-inset">Inset does not reach the card</article></div>
      <div class="slot" style="box-shadow:inset 0 0 4px 2px white"><article class="card" id="away-from-blur">Blur stays at the edge</article></div>
      <div class="slot" style="box-shadow:inset 0 0 0 20px white"><article class="card" id="mixed-backdrop">The bounds cross two colors</article></div>
      <div class="slot" style="box-shadow:inset 0 0 0 1000px rgb(255 255 255/.5)"><article class="card" id="paper-on-composite" style="background:#ffb3b3">Same as the composite color</article></div>
      <div class="slot covered"><div style="padding:4px;background:#f66"><article class="card" id="opaque-intermediate">A closer opaque background covers the shadow</article></div></div>
      <div class="slot covered"><span class="badge" id="paper-badge-on-inset">Same as inset</span></div>
      <div class="slot covered"><span class="badge blue" id="blue-badge-on-inset">Different from inset</span></div>
      <div class="slot covered" style="height:112px"><article class="card" id="outside-inset" style="position:absolute; left:300px;background:#f66">Beyond the paint box</article></div>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=ancestor-inset-backdrop`,
      viewports: ["1280x800"],
      aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector, v.measured.count ?? v.measured.radiusPx]).sort()).toEqual([
      ["excessive-badge-clutter", "#blue-badge-on-inset", 1],
      ["oversized-card-radius", "#away-from-blur", 24], ["oversized-card-radius", "#away-from-inset", 24],
      ["oversized-card-radius", "#blue-on-inset", 24], ["oversized-card-radius", "#opaque-intermediate", 24],
      ["oversized-card-radius", "#outside-inset", 24],
    ]);
  });

  test("AI_SLOP_PATTERN rejects surfaces when translucent descendants cancel the visible color", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:rgb(100,100,100); color:white }
      .badge,.card { position:relative; box-sizing:border-box; background:rgb(200,0,0); padding:12px }
      .badge { display:inline-block; width:156px; height:48px; border-radius:16px }
      .card { width:240px; height:80px; border-radius:24px; margin:12px }
      .cover { position:absolute; inset:0; background:rgba(0,200,200,.5) }
    </style><div>
      <span class="badge" id="cancelled-badge">Cancels<span class="cover"></span></span>
      <span class="badge" id="click-through-cancelled">Cancels<span class="cover" style="pointer-events:none"></span></span>
      <span class="badge" id="visible-badge">Still visible<span class="cover" style="background:rgba(0,200,200,.25)"></span></span>
      <span class="badge" id="partial-badge">Part remains<span class="cover" style="right:50%"></span></span>
    </div><main>
      <article class="card" id="cancelled-card">Cancels<span class="cover"></span></article>
      <article class="card" id="visible-card">Still visible<span class="cover" style="opacity:.5"></span></article>
      <article class="card" id="partial-card">Part remains<span class="cover" style="left:50%"></span></article>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=translucent-surface-cancellation`, viewports: ["1280x800"],
      aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector, v.measured.count ?? v.measured.radiusPx]).sort()).toEqual([
      ["excessive-badge-clutter", "#visible-badge", 2],
      ["oversized-card-radius", "#partial-card", 24], ["oversized-card-radius", "#visible-card", 24],
    ]);
  });

  test("AI_SLOP_PATTERN rejects surfaces when translucent pseudo-elements cancel the visible color", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:rgb(100,100,100); color:white }
      .badge,.card,.holder { position:relative; box-sizing:border-box }
      .badge,.card { background:rgb(200,0,0); padding:12px }
      .badge { display:inline-block; width:156px; height:48px; border-radius:16px }
      .card { width:240px; height:80px; border-radius:24px; margin:12px }
      .holder { position:absolute; inset:0; opacity:.5 }
      .after::after,.before::before { content:""; position:absolute; inset:0; background:rgba(0,200,200,.5) }
      .before::before,.click-through::after { pointer-events:none }
      .holder::before { background:rgb(0,200,200) }
      .weak::after { opacity:.5 }
      .partial::after { right:50% }
      .not-generated::after { content:none }
    </style><main>
      <span class="badge after" id="cancelled-after">Cancels</span>
      <span class="badge before" id="cancelled-before">Cancels</span>
      <span class="badge" id="cancelled-nested">Cancels<span class="holder before"></span></span>
      <span class="badge after weak" id="visible-badge">Still visible</span>
      <span class="badge after partial" id="partial-badge">Part remains</span>
      <span class="badge after not-generated" id="no-generated-cover">Still visible</span>
      <article class="card after click-through" id="cancelled-card">Cancels</article>
      <article class="card after weak" id="visible-card">Still visible</article>
      <article class="card after partial" id="partial-card">Part remains</article>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=translucent-pseudo-surface-cancellation`,
      viewports: ["1280x800"],
      aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector, v.measured.count ?? v.measured.radiusPx]).sort()).toEqual([
      ["excessive-badge-clutter", "#visible-badge", 3],
      ["oversized-card-radius", "#partial-card", 24], ["oversized-card-radius", "#visible-card", 24],
    ]);
  });

  test("AI_SLOP_PATTERN requires a border to remain visible under translucent cover paint", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:rgb(100,100,100); color:white }
      main { display:grid; grid-template-columns:repeat(3,240px); gap:16px }
      .badge,.card { position:relative; box-sizing:border-box; padding:12px; border:24px solid rgb(200,0,0); border-radius:24px }
      .badge { display:inline-block; width:156px; min-height:64px; border-width:8px }
      .card { width:240px; height:160px }
      .cover,.pseudo-cover::after { position:absolute; inset:-24px; border-radius:24px; background:rgba(0,200,200,.5) }
      .pseudo-cover::after { content:""; pointer-events:none }
      .badge .cover { inset:-8px }
      .weak .cover { opacity:.5 }
      .half .cover { right:50% }
    </style><div>
      <span id="cancelled-badge" class="badge">No border color<span class="cover"></span></span>
      <span id="weak-badge" class="badge weak">Visible border<span class="cover"></span></span>
      <span id="clear-badge" class="badge">Uncovered border</span>
    </div><main>
      <article id="cancelled-card" class="card">No curved color<span class="cover"></span></article>
      <article id="click-through-card" class="card">No curved color<span class="cover" style="pointer-events:none"></span></article>
      <article id="weak-card" class="card weak">Visible border<span class="cover"></span></article>
      <article id="half-card" class="card half">Visible corners<span class="cover"></span></article>
      <article id="clear-card" class="card" style="border-width:3px">Thin uncovered border</article>
      <article id="clipped-cover" class="card" style="overflow:hidden">Cover clipped at the border<span class="cover"></span></article>
      <article id="cancelled-pseudo" class="card pseudo-cover">No curved color</article>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=translucent-border-cancellation`,
      viewports: ["1280x800"],
      aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector, v.measured.count ?? v.measured.radiusPx]).sort()).toEqual([
      ["excessive-badge-clutter", "#weak-badge", 2],
      ["oversized-card-radius", "#clear-card", 24], ["oversized-card-radius", "#clipped-cover", 24],
      ["oversized-card-radius", "#half-card", 24],
      ["oversized-card-radius", "#weak-card", 24],
    ]);
  });

  test("AI_SLOP_PATTERN accounts for sibling shadow paint beyond the caster box", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,280px); gap:24px }
      .slot { position:relative; isolation:isolate; overflow:hidden; padding:20px; background:#f66 }
      .caster { position:absolute; z-index:0; left:2px; top:2px; width:8px; height:8px; box-shadow:0 0 0 500px white }
      .card { position:relative; z-index:1; box-sizing:border-box; width:240px; height:80px; padding:12px; border-radius:24px; background:white }
      .clip { position:absolute; inset:0 auto auto 0; width:12px; height:12px; overflow:hidden }
    </style><main>
      <div class="slot"><span class="caster"></span><article class="card" id="shadow-backdrop">White on shadow</article></div>
      <div class="slot"><span class="caster" style="left:-30px"></span><article class="card" id="offscreen-caster">Caster outside the slot still paints inside</article></div>
      <div class="slot"><span class="caster" style="box-shadow:0 0 0 500px transparent"></span><article class="card" id="transparent-caster">White on red</article></div>
      <div class="slot"><span class="caster" style="box-shadow:0 -80px 0 10px white"></span><article class="card" id="distant-shadow">White on red</article></div>
      <div class="slot"><div class="clip"><span class="caster"></span></div><article class="card" id="clipped-shadow">White on red</article></div>
      <div class="slot"><span class="caster" style="inset:0;width:auto;height:auto"></span><article class="card" id="inside-caster">No outer shadow inside the caster</article></div>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=sibling-outset-backdrop`, viewports: ["1280x800"], aesthetics: { maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort())
      .toEqual(["#clipped-shadow", "#distant-shadow", "#inside-caster", "#transparent-caster"]);
  });

  test("AI_SLOP_PATTERN checks inward outlines on the surface being measured", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(4,240px); gap:12px }
      .card,.badge { box-sizing:border-box; padding:12px; background:#f77; border-radius:24px }
      .card { width:240px; height:160px }
      .badge { display:inline-block; width:156px; height:72px; border-radius:10px }
      .inward { outline:40px solid white; outline-offset:-40px }
      .border-only { background:transparent; border:24px solid #f77 }
      .faint { outline-color:rgba(255,255,255,.25) }
      .transparent { outline-color:transparent }
      .thin { outline-width:2px; outline-offset:-2px }
      .outward { outline-offset:0 }
    </style>
    <div><span class="badge inward thin" id="visible-badge">Visible center</span></div>
    <main>
      <article class="card inward" id="covered-background">Square interior</article>
      <article class="card inward border-only" id="covered-border">Border covered</article>
      <article class="card inward faint" id="faint-outline">Still visible</article>
      <article class="card inward transparent" id="transparent-outline">Still visible</article>
      <article class="card inward thin outward" id="outward-outline">Outline does not cover the fill</article>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=owner-inward-outline`,
      viewports: ["1280x800"],
      aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector, v.measured.count ?? v.measured.radiusPx]).sort()).toEqual([
      ["excessive-badge-clutter", "#visible-badge", 1],
      ["oversized-card-radius", "#faint-outline", 24],
      ["oversized-card-radius", "#outward-outline", 24],
      ["oversized-card-radius", "#transparent-outline", 24],
    ]);
  });

  test("AI_SLOP_PATTERN checks outline paint beyond the hit-test box", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,264px); gap:24px }
      .slot { position:relative; isolation:isolate; overflow:hidden; box-sizing:border-box; width:264px; height:104px; padding:12px }
      .card { position:relative; box-sizing:border-box; width:240px; height:80px; padding:12px; border-radius:24px; background:#f66 }
      .pin,.generated::after { content:""; position:absolute; left:50%; top:50%; width:1px; height:1px; outline:200px solid white }
      .inner .pin { inset:0; width:auto; height:auto; outline:40px solid white; outline-offset:-40px }
      .backdrop { background:#f66 }
      .backdrop .card { background:white; z-index:1 }
    </style><main>
      <div class="slot"><article class="card" id="outlined-cover">Hidden<span class="pin"></span></article></div>
      <div class="slot"><article class="card" id="pointerless-outline">Hidden<span class="pin" style="pointer-events:none"></span></article></div>
      <div class="slot"><article class="card generated" id="pseudo-outline">Hidden</article></div>
      <div class="slot"><article class="card" id="thin-outline">Visible corner<span class="pin" style="outline-width:2px"></span></article></div>
      <div class="slot"><article class="card" id="transparent-outline">Visible corner<span class="pin" style="outline-color:transparent"></span></article></div>
      <div class="slot"><article class="card inner" id="inward-outline">Hidden by negative offset<span class="pin"></span></article></div>
      <div class="slot backdrop"><span class="pin"></span><article class="card" id="outline-backdrop">White on white outline</article></div>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=foreign-outline-paint`, viewports: ["1280x800"], aesthetics: { maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort())
      .toEqual(["#thin-outline", "#transparent-outline"]);
  });

  test("AI_SLOP_PATTERN checks ancestor outset shadows where descendants extend outside", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:#f66; color:black }
      main { display:grid; grid-template-columns:repeat(3,288px); gap:20px }
      .slot { position:relative; isolation:isolate; overflow:hidden; height:120px; padding:12px }
      .caster { position:relative; width:8px; height:8px; box-shadow:0 0 0 500px white }
      .card,.badge { position:absolute; top:12px; left:16px; box-sizing:border-box; padding:12px; background:white }
      .card { width:240px; height:80px; border-radius:24px }
      .badge { width:160px; height:44px; border-radius:20px }
      .inside .caster { width:264px; height:104px }
      .partial .caster { width:120px; height:104px }
      .clear .caster { box-shadow:0 0 0 500px transparent }
      .away .caster { box-shadow:0 -100px 0 10px white }
    </style><main>
      <div class="slot"><div class="caster"><article class="card" id="paper-on-ancestor-shadow">White on white shadow</article></div></div>
      <div class="slot inside"><div class="caster"><article class="card" id="paper-inside-knockout">White on red inside the caster</article></div></div>
      <div class="slot partial"><div class="caster"><article class="card" id="paper-partly-in-knockout">The left corners remain visible</article></div></div>
      <div class="slot clear"><div class="caster"><article class="card" id="paper-on-transparent-shadow">White on red</article></div></div>
      <div class="slot away"><div class="caster"><article class="card" id="paper-away-from-shadow">White on red outside the shadow</article></div></div>
      <div class="slot"><div class="caster"><span class="badge" id="badge-on-ancestor-shadow">White on white</span></div></div>
      <div class="slot inside"><div class="caster"><span class="badge" id="badge-inside-knockout">White on red</span></div></div>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=ancestor-outset-backdrop`, viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6, maxBadgesPerViewport: 0 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector, v.measured.count ?? v.measured.radiusPx]).sort()).toEqual([
      ["excessive-badge-clutter", "#badge-inside-knockout", 1],
      ["oversized-card-radius", "#paper-away-from-shadow", 24], ["oversized-card-radius", "#paper-inside-knockout", 24],
      ["oversized-card-radius", "#paper-on-transparent-shadow", 24], ["oversized-card-radius", "#paper-partly-in-knockout", 24],
    ]);
  });

  test("AI_SLOP_PATTERN checks sibling paint before using an ancestor backdrop", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,260px); gap:16px }
      .slot { position:relative; isolation:isolate; padding:8px; background:#b91c1c }
      .layer { position:absolute; inset:0; z-index:0; background:white }
      .card,.badge { position:relative; z-index:1; background:white }
      .card { box-sizing:border-box; width:240px; height:80px; padding:12px; border-radius:24px }
      .badge { display:inline-block; padding:8px 16px; border-radius:999px }
    </style><main>
      <div class="slot"><span class="layer"></span><article id="white-on-sibling" class="card">White on white</article></div>
      <div class="slot"><span class="layer" style="pointer-events:none"></span><article id="white-on-click-through" class="card">White on white</article></div>
      <div class="slot"><span class="layer" style="background:linear-gradient(white,white)"></span><article id="image-backed-sibling" class="card">Backdrop not known</article></div>
      <div class="slot"><span class="layer" style="background:transparent"></span><article id="over-clear-layer" class="card">White on red</article></div>
      <div class="slot"><span class="layer" style="background:#b91c1c"></span><article id="over-matching-layer" class="card">White on red</article></div>
      <div class="slot"><article id="plain-backed" class="card">White on red</article></div>
      <div class="slot"><span class="layer" style="border-radius:48px"></span><article id="irregular-sibling" class="card">Backdrop is not uniform</article></div>
      <div class="slot"><span class="layer"></span><span id="white-badge-on-sibling" class="badge">White on white</span></div>
      <div class="slot"><span id="white-badge-on-parent" class="badge">White on red</span></div>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=sibling-surface-backdrop`,
      viewports: ["1280x800"],
      aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector, v.measured.count ?? v.measured.radiusPx ?? null]).sort()).toEqual([
      ["excessive-badge-clutter", "#white-badge-on-parent", 1],
      ["oversized-card-radius", "#over-clear-layer", 24],
      ["oversized-card-radius", "#over-matching-layer", 24],
      ["oversized-card-radius", "#plain-backed", 24],
    ]);
  });

  test("AI_SLOP_PATTERN accounts for translucent foreground siblings when measuring a surface", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:rgb(100,100,100); color:white }
      main { display:grid; grid-template-columns:repeat(3,240px); gap:16px }
      .slot { position:relative }
      .badge,.card { position:relative; z-index:1; display:block; box-sizing:border-box; padding:12px; background:rgb(200,0,0) }
      .badge { height:48px }
      .card { height:80px; border-radius:24px }
      .layer { position:absolute; inset:0; z-index:2; pointer-events:none; background:rgba(0,200,200,.5) }
      .rounded { border-radius:24px }
    </style><main>
      <div class="slot"><span id="cancelled-badge" class="badge">Invisible fill</span><i class="layer"></i></div>
      <div class="slot"><span id="visible-badge" class="badge">Faint cover</span><i class="layer" style="opacity:.5"></i></div>
      <div class="slot"><span id="partial-badge" class="badge">Part of the badge remains</span><i class="layer" style="right:55%"></i></div>
      <div class="slot"><span id="layer-behind" class="badge">Layer behind the badge</span><i class="layer" style="z-index:0;background:rgb(100 100 100/.97)"></i></div>
      <div class="slot" style="opacity:.8"><span id="shared-opacity" class="badge">Both under the same opacity</span><i class="layer"></i></div>
      <div class="slot"><span id="surface-opacity" class="badge" style="opacity:.5">Opacity on the badge alone</span><i class="layer" style="background:rgb(0 200 200/.33333)"></i></div>
      <div class="slot"><article id="cancelled-card" class="card">Invisible rounded fill</article><i class="layer rounded"></i></div>
      <div class="slot"><article id="visible-card" class="card">Visible rounded fill</article><i class="layer rounded" style="opacity:.5"></i></div>
      <div class="slot"><span id="image-cover" class="badge">No solid cover color</span><i class="layer" style="background:linear-gradient(rgb(0,200,200),rgb(0,200,200));opacity:.5"></i></div>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=translucent-foreground-sibling`,
      viewports: ["1280x800"],
      aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector, v.measured.count ?? v.measured.radiusPx]).sort()).toEqual([
      ["excessive-badge-clutter", "#visible-badge", 3],
      ["oversized-card-radius", "#visible-card", 24],
    ]);
  });

  test("AI_SLOP_PATTERN screens filter-only layers before comparing surface paint", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,260px); gap:16px }
      .slot { position:relative; padding:8px; background:white }
      .layer,.slot.generated::before { position:absolute; inset:0; z-index:0; -webkit-backdrop-filter:invert(1); backdrop-filter:invert(1) }
      .slot.generated::before { content:"" }
      .card,.badge { position:relative; z-index:1; background:black; color:white; border-radius:24px; box-sizing:border-box }
      .card { width:240px; height:80px; padding:12px }
      .badge { display:inline-block; padding:8px 16px }
    </style><main>
      <div class="slot"><span class="layer"></span><article id="filtered-card" class="card">Black on filtered black</article></div>
      <div class="slot"><span class="layer" style="pointer-events:none"></span><article id="filtered-click-through" class="card">Black on filtered black</article></div>
      <div class="slot"><span class="layer"></span><span id="filtered-badge" class="badge">Black on filtered black</span></div>
      <div class="slot"><span class="layer" style="width:4px"></span><article id="filter-away" class="card">Black on white</article></div>
      <div class="slot"><span class="layer" style="opacity:0"></span><article id="filter-transparent" class="card">Black on white</article></div>
      <div class="slot"><span id="plain-badge" class="badge">Black on white</span></div>
      <div class="slot generated"><article id="generated-filter" class="card">Black on filtered black</article></div>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=filter-only-backdrop`,
      viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6, maxBadgesPerViewport: 0 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector, v.measured.count ?? v.measured.radiusPx]).sort()).toEqual([
      ["excessive-badge-clutter", "#plain-badge", 1],
      ["oversized-card-radius", "#filter-away", 24], ["oversized-card-radius", "#filter-transparent", 24],
    ]);
  });

  test("AI_SLOP_PATTERN does not use a surface hidden by filter-only children", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,240px); gap:16px }
      .card,.badge { position:relative; box-sizing:border-box; padding:12px; background:#f77 }
      .card { width:240px; height:80px; border-radius:24px }
      .badge { display:inline-block; width:156px; height:48px }
      .layer,.with-pseudo::after { position:absolute; inset:0; -webkit-backdrop-filter:brightness(0) invert(1); backdrop-filter:brightness(0) invert(1) }
      .with-pseudo::after { content:""; pointer-events:none }
    </style><main>
      <article id="filtered-card" class="card">Covered<em class="layer"></em></article>
      <article id="click-through-filter" class="card">Covered<em class="layer" style="pointer-events:none"></em></article>
      <article id="generated-filter" class="card with-pseudo">Covered</article>
      <article id="small-filter" class="card">Corners remain<em class="layer" style="inset:24px"></em></article>
      <article id="transparent-filter" class="card">Corners remain<em class="layer" style="opacity:0"></em></article>
      <article id="filter-disabled" class="card">Corners remain<em class="layer" style="-webkit-backdrop-filter:none;backdrop-filter:none"></em></article>
      <div><span id="filtered-badge" class="badge">Covered<em class="layer" style="pointer-events:none"></em></span></div>
      <div><span id="visible-badge" class="badge">Fill remains<em class="layer" style="right:80%"></em></span></div>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=filter-only-surface-cover`,
      viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6, maxBadgesPerViewport: 0 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector, v.measured.count ?? v.measured.radiusPx]).sort()).toEqual([
      ["excessive-badge-clutter", "#visible-badge", 1],
      ["oversized-card-radius", "#filter-disabled", 24], ["oversized-card-radius", "#small-filter", 24],
      ["oversized-card-radius", "#transparent-filter", 24],
    ]);
  });

  test("AI_SLOP_PATTERN accounts for paint from pseudo-elements on unrelated boxes", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,256px); gap:12px }
      .slot { position:relative; box-sizing:border-box; padding:8px; background:#f77 }
      .host { position:absolute; inset:0; z-index:0 }
      .host::before { content:""; position:absolute; inset:0; background:white }
      .card,.badge { position:relative; z-index:1; box-sizing:border-box; padding:12px; background:white }
      .card { width:240px; height:80px; border-radius:24px }
      .badge { display:inline-block }
      .matching::before { background:#f77 }
      .away::before { width:4px }
      .hidden::before { opacity:0 }
      .outside-host { inset:0 auto auto 0; width:1px; height:1px }
      .outside-host::before { inset:8px auto auto 8px; width:240px; height:80px }
      .front { z-index:2; pointer-events:none }
    </style><main>
      <div class="slot"><i class="host"></i><article id="white-on-generated" class="card">White on white</article></div>
      <div class="slot"><i class="host" style="pointer-events:none"></i><article id="click-through-generated" class="card">White on white</article></div>
      <div class="slot"><i class="host outside-host"></i><article id="beyond-host" class="card">White beyond the generating box</article></div>
      <div class="slot"><i class="host matching"></i><article id="matching-behind" class="card">White on pink</article></div>
      <div class="slot"><i class="host away"></i><article id="generated-away" class="card">White on pink</article></div>
      <div class="slot"><i class="host hidden"></i><article id="generated-hidden" class="card">White on pink</article></div>
      <div class="slot"><i class="host matching front"></i><article id="matching-in-front" class="card">Pink cover</article></div>
      <div class="slot"><i class="host"></i><span id="badge-on-generated" class="badge">White on white</span></div>
      <div class="slot"><span id="plain-badge" class="badge">White on pink</span></div>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=unrelated-generated-backdrop`,
      viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6, maxBadgesPerViewport: 0 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector, v.measured.count ?? v.measured.radiusPx]).sort()).toEqual([
      ["excessive-badge-clutter", "#plain-badge", 1],
      ["oversized-card-radius", "#generated-away", 24], ["oversized-card-radius", "#generated-hidden", 24],
      ["oversized-card-radius", "#matching-behind", 24],
    ]);
  });

  test("AI_SLOP_PATTERN accounts for positioned ancestor pseudo-element backdrops", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      .row { display:grid; grid-template-columns:repeat(3,280px); gap:16px }
      .slot { position:relative; isolation:isolate; padding:8px; background:#b91c1c }
      .before::before,.after::after { content:""; position:absolute; inset:0; z-index:0; background:white }
      .after::after { pointer-events:none; background:linear-gradient(white,white) }
      .side::before { width:30px; right:auto }
      .same::before { background:#b91c1c }
      .transparent::before { opacity:0 }
      .card,.badge,h1 { position:relative; z-index:1 }
      .card { box-sizing:border-box; width:240px; height:80px; padding:12px; border-radius:24px; background:white }
      .shifted { margin-left:32px }
      .badge { display:inline-block; padding:8px 16px; border-radius:999px; background:white }
      h1 { font:32px/44px sans-serif; color:white; text-align:center }
    </style><main>
      <div class="row">
        <div class="slot before"><article id="paper-on-before" class="card">White on white</article></div>
        <div class="slot after"><article id="paper-on-after" class="card">Image under card</article></div>
        <div class="slot before side"><article id="paper-beside-before" class="card shifted">White on red</article></div>
        <div class="slot before same"><article id="paper-on-same-color" class="card">White on red</article></div>
        <div class="slot before transparent"><article id="paper-on-transparent" class="card">White on red</article></div>
        <div class="slot before"><span id="badge-on-before" class="badge">White on white</span></div>
        <div class="slot"><span id="badge-on-red" class="badge">White on red</span></div>
      </div>
      <header id="heading-on-before" class="slot before"><h1>Invisible centered title</h1></header>
      <header id="heading-on-red" class="slot"><h1>Visible centered title</h1></header>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=ancestor-pseudo-backdrops`,
      viewports: ["1280x800"],
      aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6, disallowCenteredHero: true },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector]).sort()).toEqual([
      ["centered-hero-cliche", "#heading-on-red"],
      ["excessive-badge-clutter", "#badge-on-red"],
      ["oversized-card-radius", "#paper-beside-before"],
      ["oversized-card-radius", "#paper-on-same-color"],
      ["oversized-card-radius", "#paper-on-transparent"],
    ]);
  });

  test("AI_SLOP_PATTERN distinguishes a matching ancestor pseudo cover from its backdrop", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,280px); gap:16px }
      .slot { position:relative; isolation:isolate; min-height:90px; padding:8px; background:white }
      .slot::after { content:""; position:absolute; inset:0; background:white; pointer-events:none; z-index:1 }
      .card { box-sizing:border-box; width:240px; height:80px; padding:12px; background:red; border-radius:24px }
      .badge { display:inline-block; padding:8px 16px; background:red }
      .above { position:relative; z-index:2 }
      .away::after { width:4px; right:auto }
      .transparent::after { opacity:0 }
      .nested { position:relative; z-index:0 }
    </style><main>
      <div class="slot"><article id="card-covered" class="card">Covered</article></div>
      <div class="slot"><div class="nested"><article id="card-nested" class="card above">Covered inside lower group</article></div></div>
      <div class="slot"><article id="card-in-front" class="card above">Visible above pseudo-element</article></div>
      <div class="slot away"><article id="card-away" class="card">Pseudo-element is outside the card</article></div>
      <div class="slot transparent"><article id="card-transparent-cover" class="card">Transparent overlay</article></div>
      <div class="slot"><span id="badge-covered" class="badge">Covered badge</span></div>
      <div class="slot"><span id="badge-in-front" class="badge above">Visible badge</span></div>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=ancestor-pseudo-cover`, viewports: ["1280x800"],
      aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector]).sort()).toEqual([
      ["excessive-badge-clutter", "#badge-in-front"],
      ["oversized-card-radius", "#card-away"],
      ["oversized-card-radius", "#card-in-front"],
      ["oversized-card-radius", "#card-transparent-cover"],
    ]);
  });

  test("AI_SLOP_PATTERN includes ancestor pseudo-element borders as backdrop paint", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,300px); gap:20px }
      .slot { position:relative; isolation:isolate; box-sizing:border-box; width:300px; height:160px; padding:40px 30px; background:#f66 }
      .slot::before { content:""; position:absolute; inset:0; box-sizing:border-box; border:80px solid white }
      .thin::before { border-width:8px }
      .clear::before { border-color:transparent }
      .same::before { border-color:#f66 }
      .rounded::before { border:8px solid white; border-radius:46px }
      .card { position:relative; z-index:1; box-sizing:border-box; width:240px; height:80px; padding:12px; border-radius:24px; background:white }
      .rounded { padding:12px }
    </style><main>
      <div class="slot"><article class="card" id="paper-on-pseudo-border">White on white border</article></div>
      <div class="slot thin"><article class="card" id="inside-pseudo-border">White inside the clear padding area</article></div>
      <div class="slot clear"><article class="card" id="transparent-pseudo-border">White on red</article></div>
      <div class="slot same"><article class="card" id="same-pseudo-border">White on a red border</article></div>
      <div class="slot rounded"><article class="card" id="on-curved-pseudo-border">The border can overlap the corner</article></div>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=ancestor-pseudo-border-backdrop`, viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort())
      .toEqual(["#inside-pseudo-border", "#same-pseudo-border", "#transparent-pseudo-border"]);
  });

  test("AI_SLOP_PATTERN checks ancestor pseudo-element shadow backdrops", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,288px); gap:20px }
      .slot { position:relative; isolation:isolate; overflow:hidden; box-sizing:border-box; width:288px; padding:24px; background:#f66 }
      .slot::before { content:""; position:absolute; inset:0; box-shadow:inset 0 0 0 1000px white }
      .thin::before { box-shadow:inset 0 0 0 3px white }
      .transparent::before { box-shadow:inset 0 0 0 1000px transparent }
      .same::before { box-shadow:inset 0 0 0 1000px #f66 }
      .outset::before { right:auto; bottom:auto; width:8px; height:8px; box-shadow:0 0 0 500px white }
      .knockout::before { box-shadow:0 0 0 500px white }
      .card { position:relative; z-index:1; box-sizing:border-box; width:240px; height:80px; padding:12px; border-radius:24px; background:white }
    </style><main>
      <div class="slot"><article class="card" id="paper-on-pseudo-inset">White on white inset paint</article></div>
      <div class="slot thin"><article class="card" id="paper-away-from-pseudo-inset">White on the red center</article></div>
      <div class="slot transparent"><article class="card" id="paper-on-transparent-inset">White on red</article></div>
      <div class="slot same"><article class="card" id="paper-on-red-inset">White on red</article></div>
      <div class="slot outset"><article class="card" id="paper-on-pseudo-outset">White on the spread shadow</article></div>
      <div class="slot knockout"><article class="card" id="paper-inside-pseudo-knockout">White on red inside the caster box</article></div>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=ancestor-pseudo-shadow-backdrop`, viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort())
      .toEqual(["#paper-away-from-pseudo-inset", "#paper-inside-pseudo-knockout", "#paper-on-red-inset", "#paper-on-transparent-inset"]);
  });

  test("AI_SLOP_PATTERN distinguishes the body box from its propagated canvas background", async () => {
    const base = (rootStyle: string) => `<!doctype html><style>
      html { ${rootStyle} }
      body { position:relative; width:100px; margin:24px; height:150px; background:red; color:black }
      .card { position:absolute; top:12px; box-sizing:border-box; width:240px; height:80px; padding:12px; border-radius:24px }
    </style><main>
      <article class="card" id="white-card" style="left:130px;background:white">White card</article>
      <article class="card" id="red-card" style="left:390px;background:red">Red card</article>
    </main>`;
    for (const [rootStyle, visibleCard] of [["", "#white-card"], ["background:white", "#red-card"]] as const) {
      dynamicPageHtml = base(rootStyle);
      const report = await engine.verify({
        url: `${baseUrl}/dynamic?case=surface-canvas-${visibleCard.slice(1)}`,
        viewports: ["1280x800"],
        aesthetics: { maxCardBorderRadiusPx: 6 },
      });
      expect(report.partial).toBe(false);
      expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector))
        .toEqual([visibleCard]);
    }
  });

  test("AI_SLOP_PATTERN measures the box that actually paints the card background", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      .cards { display:grid; grid-template-columns:repeat(3,300px); gap:24px }
      article { width:215px; height:70px; padding:12px; background:#b91c1c; border-radius:24px }
      .text-only { background-clip:text }
      .badge { display:inline-block; padding:4px 12px; background:#ccc; border-radius:999px }
    </style><main><div class="cards">
      <article id="text-only" class="text-only">Text clipping does not paint corners</article>
      <article id="extra-clip" style="background-clip:text,border-box">Extra clip with only one layer</article>
      <article id="with-border" class="text-only" style="border:2px solid #334155">Rounded border</article>
      <article id="with-shadow" class="text-only" style="box-shadow:0 0 10px #334155">Rounded shadow</article>
      <article id="square-content" style="background-clip:content-box;padding:24px">Square inner background</article>
      <article id="square-padding" style="background-clip:padding-box;border:24px solid transparent">Square padding background</article>
      <article id="rounded-content" style="background-clip:content-box">Rounded inner background</article>
    </div>
      <span class="badge" id="text-badge" style="background-clip:text">Text only</span>
      <span class="badge" id="surface-badge">Painted badge</span>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=card-background-clip`,
      viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6, maxBadgesPerViewport: 0 },
    });
    const findings = report.violations.filter(v => v.code === "AI_SLOP_PATTERN");
    expect(findings.map(v => v.target.selector).sort()).toEqual([
      "#rounded-content", "#surface-badge", "#with-border", "#with-shadow",
    ]);
    expect(findings.find(v => v.target.selector === "#rounded-content")?.measured.radiusPx).toBe(12);
    expect(findings.find(v => v.target.selector === "#surface-badge")?.measured.count).toBe(1);
  });

  test("AI_SLOP_PATTERN measures background corners inside opaque borders", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,320px); gap:12px }
      article { width:240px; height:80px; padding:12px; background:red; border-radius:24px }
    </style><main>
      <article id="square-inner" style="border:24px solid white">Square red interior</article>
      <article id="round-inner" style="border:12px solid white">Rounded red interior</article>
      <article id="visible-edge" style="border:24px solid #334155">Rounded outer border</article>
      <article id="translucent-edge" style="border:24px solid rgba(255,255,255,.45)">Red corner shows through</article>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=opaque-card-border`,
      viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6 },
    });
    const findings = report.violations.filter(v => v.code === "AI_SLOP_PATTERN");
    expect(findings.map(v => [v.target.selector, v.measured.radiusPx]).sort()).toEqual([
      ["#round-inner", 12], ["#translucent-edge", 24], ["#visible-edge", 24],
    ]);
  });

  test("AI_SLOP_PATTERN measures the border and background after they are composited", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:rgb(100,100,100); color:white }
      main { display:grid; grid-template-columns:repeat(3,240px); gap:16px }
      .card { box-sizing:border-box; width:240px; height:160px; padding:12px; background:rgb(200,0,0);
        border:24px solid rgba(0,200,200,.5); border-radius:24px }
    </style><main>
      <article class="card" id="cancelled-border">Square red interior</article>
      <article class="card" id="rounded-inner" style="border-width:12px">Rounded red interior</article>
      <article class="card" id="clipped-fill" style="background-clip:padding-box">Visible border against the page</article>
      <article class="card" id="visible-blend" style="border-color:rgba(0,200,200,.25)">Visible border against the fill</article>
      <article class="card" id="unknown-border-paint" style="background-image:linear-gradient(rgb(200,0,0),rgb(200,0,0))">Image under the border</article>
      <article class="card" id="image-clipped-away" style="background-image:linear-gradient(red,red);background-clip:padding-box">Image does not reach the border</article>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=border-color-over-owner-background`,
      viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    const findings = report.violations.filter(v => v.code === "AI_SLOP_PATTERN");
    expect(findings.map(v => [v.target.selector, v.measured.radiusPx]).sort()).toEqual([
      ["#clipped-fill", 24], ["#image-clipped-away", 24], ["#rounded-inner", 12], ["#visible-blend", 24],
    ]);
  });

  test("AI_SLOP_PATTERN does not measure background under unresolved double borders", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,320px); gap:12px }
      article { box-sizing:border-box; width:320px; height:200px; padding:12px; background:#f77; border-radius:24px }
    </style><main>
      <article id="white-double" style="border:60px double white">Background behind outer stripe</article>
      <article id="visible-double" style="border:60px double #334155">Visible outer stroke</article>
      <article id="transparent-double" style="border:60px double transparent">Uncovered background</article>
      <article id="padding-double" style="border:12px double white;background-clip:padding-box">Clipped background</article>
      <article id="unaffected-corner" style="border-top:60px double white;border-radius:0 0 0 24px">Only the top border is double</article>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=double-card-border`,
      viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6 },
    });
    const findings = report.violations.filter(v => v.code === "AI_SLOP_PATTERN");
    expect(findings.map(v => [v.target.selector, v.measured.radiusPx]).sort()).toEqual([
      ["#padding-double", 12], ["#transparent-double", 24], ["#unaffected-corner", 24], ["#visible-double", 24],
    ]);
  });

  test("AI_SLOP_PATTERN checks card corners that are not pill-shaped independently", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,240px); gap:12px }
      article { box-sizing:border-box; width:240px; height:80px; padding:12px; background:#f77 }
    </style><main>
      <article id="mixed" style="border-radius:40px 24px 24px 24px">One pill corner</article>
      <article id="largest-eligible" style="border-radius:40px 31px 20px 16px">Different visible corners</article>
      <article id="just-below-cutoff" style="border-radius:35px">Eligible corners</article>
      <article id="at-cutoff" style="border-radius:36px">Pill cutoff</article>
      <article id="all-pill" style="border-radius:40px">All pill corners</article>
      <article id="at-contract-limit" style="border-radius:40px 6px 6px 6px">Small remaining corners</article>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=mixed-pill-card-radius`,
      viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6 },
    });
    const findings = report.violations.filter(v => v.code === "AI_SLOP_PATTERN");
    expect(findings.map(v => [v.target.selector, v.measured.radiusPx]).sort()).toEqual([
      ["#just-below-cutoff", 35], ["#largest-eligible", 31], ["#mixed", 24],
    ]);
  });

  test("AI_SLOP_PATTERN measures used corner radii after CSS overlap reduction", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,240px); gap:12px }
      article { box-sizing:border-box; width:240px; height:80px; padding:12px; background:#b91c1c; color:white }
      .half { border-radius:24px 0 0 1px / 24px 0 0 136px }
    </style><main>
      <article id="fits-height" style="border-radius:24px 0 0 1px / 24px 0 0 1000px">Reduced to 1.875px</article>
      <article id="fits-width" style="border-radius:10% 500% 0 0 / 30% 1px 0 0">Reduced by the top edge</article>
      <article id="fits-remote-edge" style="border-radius:24px 1px 1px 0 / 24px 500px 500px 0">Reduced by the right edge</article>
      <article id="fits-padding" class="half" style="border:8px solid white;background-clip:padding-box">Reduced to 4px inside</article>
      <article id="still-rounded" class="half">Reduced to 12px</article>
      <article id="unreduced" style="border-radius:24px">Unchanged at 24px</article>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=overlapping-card-radii`,
      viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => [v.target.selector, v.measured.radiusPx]).sort())
      .toEqual([["#still-rounded", 12], ["#unreduced", 24]]);
  });

  test("AI_SLOP_PATTERN verifies that image layers cannot hide a fallback surface color", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      article { width:240px; height:80px; padding:12px; margin:8px; border-radius:24px; background-color:red }
      .covered { background-image:linear-gradient(white,white) }
      .badge { display:inline-block; padding:4px 12px; background-color:red; border-radius:999px }
    </style><main>
      <article id="covered" class="covered">Flat white background</article>
      <article id="outlined" class="covered" style="border:2px solid #334155">Visible rounded border</article>
      <article id="shadowed" class="covered" style="box-shadow:0 0 10px #334155">Visible rounded shadow</article>
      <article id="text-image">
        <span style="background-image:linear-gradient(white,white);background-clip:text">Image paints only text</span>
      </article>
      <span id="hidden-badge" class="badge covered">White on white</span>
      <span id="visible-badge" class="badge">Solid surface</span>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=card-image-layers`,
      viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6, maxBadgesPerViewport: 0 },
    });
    const findings = report.violations.filter(v => v.code === "AI_SLOP_PATTERN");
    expect(findings.map(v => v.target.selector).sort()).toEqual([
      "#outlined", "#shadowed", "#text-image", "#visible-badge",
    ]);
    expect(findings.find(v => v.target.selector === "#visible-badge")?.measured.count).toBe(1);
  });

  test("AI_SLOP_PATTERN does not use an ancestor's fallback color through a box image", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      section { padding:12px; background-color:#b91c1c }
      .image { background-image:linear-gradient(white,white) }
      .cards { display:flex; gap:16px }
      .card { box-sizing:border-box; width:240px; height:80px; padding:12px; border-radius:24px }
      .badge { display:inline-block; padding:8px 16px; border-radius:999px }
      .fill { background:white }
      .edge { border:2px solid white }
      .shadow { box-shadow:0 0 12px white }
      .white-ink { color:white }
      .text-image { background-image:linear-gradient(white,white); background-clip:text }
      .mixed-clips { background-image:linear-gradient(white,white),none; background-clip:text,border-box }
    </style><main>
      <section class="image">
        <div class="cards">
          <article id="image-backed-fill" class="card fill">White fill</article>
          <article id="image-backed-border" class="card edge">White border</article>
          <article id="image-backed-shadow" class="card shadow">White shadow</article>
        </div>
        <span id="image-backed-badge" class="badge fill">White badge</span>
        <span id="image-backed-badge-border" class="badge edge">White badge border</span>
        <h1 id="image-backed-heading">Visible <span class="white-ink">Invisible</span></h1>
        <h1 id="image-backed-labels"><span style="color:white;background:black">Label</span> <span style="color:#b91c1c;background:white">Label</span></h1>
      </section>
      <section class="mixed-clips">
        <article id="mixed-clip-backed-card" class="card fill">Backdrop varies by browser</article>
      </section>
      <section>
        <div class="text-image">
          <article id="text-image-backed-card" class="card fill">White on red</article>
          <span id="text-image-backed-badge" class="badge fill">White on red</span>
        </div>
      </section>
      <h1 id="plain-heading">Two <span style="color:#b91c1c">inks</span></h1>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=ancestor-box-image`,
      viewports: ["1280x800"],
      aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6, disallowSplitColorHeading: true },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector, v.measured.count ?? v.measured.radiusPx ?? null]).sort()).toEqual([
      ["excessive-badge-clutter", "#text-image-backed-badge", 1],
      ["oversized-card-radius", "#text-image-backed-card", 24],
      ["split-color-heading", "#plain-heading", null],
    ]);
  });

  test("AI_SLOP_PATTERN counts only uncovered decorative badge paint", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      .badge { display:inline-block; position:relative; padding:8px 16px; margin:4px; background:red; border-radius:999px }
      .cover { position:absolute; inset:0; background:white }
    </style><main>
      <span id="covered" class="badge">Hidden<span class="cover">White cover</span></span>
      <span id="image-cover" class="badge">Hidden<span class="cover" style="background:linear-gradient(white,white)">Image cover</span></span>
      <span id="visible-border" class="badge" style="border:2px solid #334155">Border<span class="cover">White cover</span></span>
      <span id="visible-fill" class="badge">Fill<span class="cover" style="opacity:.5">Alpha cover</span></span>
      <span id="visible-rim" class="badge">Rim<span class="cover" style="inset:7px">Inset cover</span></span>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=badge-covered-paint`,
      viewports: ["1280x800"],
      aesthetics: { maxBadgesPerViewport: 0 },
    });
    const warnings = report.violations.filter(v => v.code === "AI_SLOP_PATTERN");
    expect(warnings.map(v => [v.target.selector, v.measured.count])).toEqual([["#visible-border", 3]]);
  });

  test("AI_SLOP_PATTERN tests descendant covers against the painted background clip", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      .badge { display:inline-block; width:144px; height:48px; line-height:48px; text-align:center; background:red }
      .card { box-sizing:border-box; width:240px; height:80px; padding:12px; border-radius:24px; background:red }
      .badge,.card,h1 { position:relative }
      .cover { position:absolute; inset:0; background:white; background-clip:padding-box }
      .content { background-clip:content-box }
      .border { border:16px solid transparent }
      .padding { padding:12px }
      .rounded { border:4px solid transparent; border-radius:24px }
      h1 { font:32px/44px sans-serif }
      .accent { color:#b91c1c; display:inline-block; position:relative }
    </style><main>
      <span id="padding-cover-badge" class="badge">Hidden<span class="cover"></span></span>
      <span id="content-cover-badge" class="badge">Hidden<span class="cover content"></span></span>
      <span id="image-cover-badge" class="badge">Hidden<span class="cover" style="background-color:transparent;background-image:linear-gradient(white,white)"></span></span>
      <span id="exposed-border-band" class="badge">Visible<span class="cover border"></span></span>
      <span id="exposed-padding-band" class="badge">Visible<span class="cover content padding"></span></span>
      <span id="exposed-image-band" class="badge">Visible<span class="cover border" style="background-color:transparent;background-image:linear-gradient(white,white)"></span></span>
      <article id="padding-cover-card" class="card">Hidden<span class="cover"></span></article>
      <article id="exposed-card-corners" class="card">Visible<span class="cover border"></span></article>
      <article id="exposed-rounded-clip" class="card">Visible<span class="cover rounded"></span></article>
      <h1 id="padding-cover-heading">Visible <span class="accent">ink<span class="cover"></span></span></h1>
      <h1 id="visible-heading">Visible <span class="accent">ink</span></h1>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=descendant-background-clip`,
      viewports: ["1280x800"],
      aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6, disallowSplitColorHeading: true },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector, v.measured.count ?? v.measured.radiusPx ?? null]).sort()).toEqual([
      ["excessive-badge-clutter", "#exposed-border-band", 3],
      ["oversized-card-radius", "#exposed-card-corners", 24],
      ["oversized-card-radius", "#exposed-rounded-clip", 24],
      ["split-color-heading", "#visible-heading", null],
    ]);
  });

  test("AI_SLOP_PATTERN accounts for outset shadows on generated covers", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,256px); gap:12px }
      .slot { isolation:isolate; overflow:hidden; padding:8px }
      .card,.badge { position:relative; box-sizing:border-box; padding:12px; background:#f77 }
      .card { width:240px; height:80px; border-radius:24px }
      .badge { display:inline-block; width:156px; height:48px }
      .generated::after { content:""; position:absolute; left:120px; top:40px; width:1px; height:1px; box-shadow:0 0 0 200px white }
      .weak::after { opacity:.25 }
      .small::after { box-shadow:0 0 0 8px white }
      .clear::after { box-shadow:0 0 0 200px transparent }
      .click-through::after { pointer-events:none }
    </style><main>
      <div class="slot"><article id="covered-card" class="card generated">Shadow hides the corners</article></div>
      <div class="slot"><article id="covered-click-through" class="card generated click-through">Shadow still hides the corners</article></div>
      <div class="slot"><article id="weak-shadow" class="card generated weak">Corners remain visible</article></div>
      <div class="slot"><article id="small-shadow" class="card generated small">Shadow stays away from the corners</article></div>
      <div class="slot"><article id="transparent-shadow" class="card generated clear">Transparent shadow</article></div>
      <div class="slot"><span id="covered-badge" class="badge generated">Shadow hides the badge</span></div>
      <div class="slot"><span id="visible-badge" class="badge generated small">Part of the fill remains</span></div>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=pseudo-outset-shadow-cover`,
      viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6, maxBadgesPerViewport: 0 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector, v.measured.count ?? v.measured.radiusPx]).sort()).toEqual([
      ["excessive-badge-clutter", "#visible-badge", 1],
      ["oversized-card-radius", "#small-shadow", 24], ["oversized-card-radius", "#transparent-shadow", 24],
      ["oversized-card-radius", "#weak-shadow", 24],
    ]);
  });

  test("AI_SLOP_PATTERN treats generated image content as possible cover paint", async () => {
    const image = (width: number, height: number) => `url("data:image/svg+xml,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="white"/></svg>`,
    )}")`;
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      main { display:grid; grid-template-columns:repeat(3,240px); gap:16px }
      .card,.badge { position:relative; box-sizing:border-box; padding:12px; background:#f77 }
      .card { width:240px; height:80px; border-radius:24px }
      .badge { display:inline-block; width:156px; height:48px }
      .generated::after { position:absolute; inset:0; content:${image(240,80)} }
      .badge.generated::after { content:${image(156,48)} }
      .small::after { inset:28px auto auto 100px; width:40px; height:24px; overflow:hidden; content:${image(40,24)} }
      .generated.quoted::after { content:"literal url(example.svg)" }
      .image-list::after { content:"" ${image(240,80)} }
      .hidden-image::after { opacity:0 }
      .click-through::after { pointer-events:none }
      .backdrop { position:relative; background:#f77 }
      .paper { background:white; z-index:1 }
    </style><main>
      <article id="image-covered" class="card generated">White image</article>
      <article id="click-through-image" class="card generated click-through">White image</article>
      <article id="small-image" class="card generated small">Corners visible</article>
      <article id="text-content" class="card generated quoted">Text is not an image</article>
      <article id="transparent-image" class="card generated hidden-image">No cover paint</article>
      <div><span id="image-badge" class="badge generated">White image</span></div>
      <div><span id="text-badge" class="badge generated quoted">Fill remains</span></div>
      <article id="image-in-content-list" class="card generated image-list">White image after text</article>
      <div class="backdrop generated"><article id="image-backed-card" class="card paper">White on white</article></div>
      <div class="backdrop"><article id="plain-backed-card" class="card paper">White on red</article></div>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=generated-image-cover`,
      viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6, maxBadgesPerViewport: 0 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector, v.measured.count ?? v.measured.radiusPx]).sort()).toEqual([
      ["excessive-badge-clutter", "#text-badge", 1],
      ["oversized-card-radius", "#plain-backed-card", 24], ["oversized-card-radius", "#small-image", 24],
      ["oversized-card-radius", "#text-content", 24],
      ["oversized-card-radius", "#transparent-image", 24],
    ]);
  });

  test("AI_SLOP_PATTERN does not infer paint under generated text effects", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white }
      main { display:grid; grid-template-columns:repeat(3,240px); gap:16px }
      .card,.badge { position:relative; box-sizing:border-box; padding:12px; background:red }
      .card { width:240px; height:80px; border-radius:24px }
      .badge { width:156px; height:48px; display:inline-block }
      .stroked::after { content:"I"; position:absolute; left:50%; top:40%; font:40px/1 monospace;
        -webkit-text-stroke:500px white }
      .empty::after { content:"" }
      .transparent::after { -webkit-text-stroke-color:transparent }
      .clipped::after { width:4px; height:4px; overflow:hidden }
      .plain::after { -webkit-text-stroke-width:0 }
      .click-through::after { pointer-events:none }
      .shell { position:relative; contain:paint }
      .shell::after { z-index:1 }
      .shadow::after { content:"█"; left:-10px; top:-170px; font:500px/1 monospace;
        color:transparent; -webkit-text-stroke-width:0; text-shadow:0 0 white }
    </style><main>
      <div class="shell"><article id="text-covered" class="card stroked">Covered</article></div>
      <div class="shell"><article id="click-through-stroke" class="card stroked click-through">Covered by paint</article></div>
      <div class="shell"><article id="empty-generated-text" class="card stroked empty">No generated glyph</article></div>
      <div class="shell"><article id="transparent-stroke" class="card stroked transparent">No visible stroke</article></div>
      <div class="shell"><article id="clipped-stroke" class="card stroked clipped">Corners outside the clip</article></div>
      <div class="shell"><article id="plain-generated-text" class="card stroked plain">No effect</article></div>
      <div class="shell stroked click-through"><article id="ancestor-text" class="card">Under ancestor text</article></div>
      <div class="shell"><span id="badge-text-covered" class="badge stroked">Covered badge</span></div>
      <div class="shell"><article id="shadow-covered" class="card stroked shadow">Covered by text shadow</article></div>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=generated-text-effect-cover`, viewports: ["1280x800"],
      aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort()).toEqual([
      "#clipped-stroke", "#empty-generated-text", "#plain-generated-text", "#transparent-stroke",
    ]);
  });

  test("AI_SLOP_PATTERN screens ordinary text effects outside the glyph box", async () => {
    const stroke = (kind: string) => `<span class="stroke ${kind}">I</span>`;
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white }
      main { display:grid; grid-template-columns:repeat(3,240px); gap:16px }
      section { position:relative; contain:paint }
      .card,.badge { position:relative; box-sizing:border-box; padding:12px; background:red }
      .card { width:240px; height:80px; border-radius:24px }
      .badge { width:156px; height:48px; display:inline-block }
      .stroke { position:absolute; left:50%; top:40%; font:40px/1 monospace; -webkit-text-stroke:500px white }
      .click-through { z-index:1; pointer-events:none }
      .transparent { -webkit-text-stroke-color:transparent }
      .clipped { width:4px; height:4px; overflow:hidden }
      .thin { -webkit-text-stroke-width:1px; font-size:8px }
      .hidden { opacity:0 }
      .shadow { left:-10px; top:-170px; font:500px/1 monospace;
        color:transparent; -webkit-text-stroke-width:0; text-shadow:0 0 white }
      .shadow-shell { padding:20px; height:120px; box-sizing:border-box }
      .shadow-card { width:200px; background:transparent; box-shadow:0 0 0 14px red }
    </style><main>
      <section><article id="stroke-covered" class="card">Covered${stroke("")}</article></section>
      <section><article id="click-through-covered" class="card">Covered${stroke("click-through")}</article></section>
      <section><article id="sibling-covered" class="card">Covered by sibling</article>${stroke("click-through")}</section>
      <section><article id="transparent-stroke" class="card">Transparent stroke${stroke("transparent")}</article></section>
      <section><article id="clipped-stroke" class="card">Corners outside the clip${stroke("clipped")}</article></section>
      <section><article id="thin-stroke" class="card">Corners exposed${stroke("thin")}</article></section>
      <section><article id="hidden-stroke" class="card">Transparent group${stroke("hidden")}</article></section>
      <section><article id="text-shadow-covered" class="card">Covered by shadow<span class="stroke shadow">█</span></article></section>
      <section><span id="badge-stroke-covered" class="badge">Covered badge${stroke("")}</span></section>
      <section class="shadow-shell"><article id="outer-shadow-covered" class="card shadow-card">Covered shadow${stroke("")}</article></section>
      <section class="shadow-shell"><article id="outer-shadow-visible" class="card shadow-card">Visible shadow${stroke("thin")}</article></section>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=ordinary-text-effect-cover`, viewports: ["1280x800"],
      aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort()).toEqual([
      "#clipped-stroke", "#hidden-stroke", "#outer-shadow-visible", "#thin-stroke", "#transparent-stroke",
    ]);
  });

  test("AI_SLOP_PATTERN screens ordinary glyph fills before accepting surface paint", async () => {
    const glyph = (kind: string) => `<span class="glyph ${kind}">█</span>`;
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white }
      main { display:grid; grid-template-columns:repeat(3,240px); gap:16px }
      section { position:relative; contain:paint }
      .card,.badge { position:relative; box-sizing:border-box; padding:12px; background:red }
      .card { width:240px; height:80px; border-radius:24px }
      .badge { width:156px; height:48px; display:inline-block }
      .glyph { position:absolute; left:-10px; top:-170px; font:500px/1 monospace; color:white; z-index:1; pointer-events:none }
      .transparent { -webkit-text-fill-color:transparent }
      .clipped { left:50%; top:40%; width:4px; height:4px; overflow:hidden }
      .small { left:50%; top:40%; font-size:12px }
      .hidden { opacity:0 }
      .shadow-shell { padding:20px; height:120px; box-sizing:border-box }
      .shadow-card { width:200px; background:transparent; box-shadow:0 0 0 14px red }
    </style><main>
      <section><article id="glyph-covered" class="card">Covered${glyph("")}</article></section>
      <section><article id="sibling-glyph-covered" class="card">Covered by sibling</article>${glyph("")}</section>
      <section><article id="transparent-glyph" class="card">Transparent fill${glyph("transparent")}</article></section>
      <section><article id="clipped-glyph" class="card">Corners outside clip${glyph("clipped")}</article></section>
      <section><article id="small-glyph" class="card">Corners exposed${glyph("small")}</article></section>
      <section><article id="hidden-glyph" class="card">Transparent group${glyph("hidden")}</article></section>
      <section><span id="badge-glyph-covered" class="badge">Covered badge${glyph("")}</span></section>
      <section class="shadow-shell"><article id="outer-shadow-glyph-covered" class="card shadow-card">Covered shadow${glyph("")}</article></section>
      <section class="shadow-shell"><article id="outer-shadow-glyph-visible" class="card shadow-card">Visible shadow${glyph("small")}</article></section>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=ordinary-glyph-surface-cover`, viewports: ["1280x800"],
      aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort()).toEqual([
      "#clipped-glyph", "#hidden-glyph", "#outer-shadow-glyph-visible", "#small-glyph", "#transparent-glyph",
    ]);
  });

  test("AI_SLOP_PATTERN screens text-clipped background paint as glyph cover", async () => {
    const paint = (kind = "", body = "█") => `<span class="paint ${kind}">${body}</span>`;
    const style = `<!doctype html><style>
      body { margin:24px; background:white }
      section { position:relative; width:240px }
      .card,.badge { position:relative; box-sizing:border-box; padding:12px; background:red }
      .card { width:240px; height:80px; border-radius:24px }
      .badge { display:inline-block; width:156px; height:48px }
      .paint,.generated::after { position:absolute; left:-10px; top:-170px; font:500px/1 monospace;
        color:transparent; background:white; background-clip:text; pointer-events:none; z-index:1 }
      .generated::after { content:"█" }
      .image { background-image:linear-gradient(white,white); background-color:transparent }
      .transparent,.generated-transparent::after { background-color:transparent }
      .clipped { left:50%; top:40%; width:4px; height:4px; overflow:hidden }
      .small { left:50%; top:40%; font-size:12px }
      .distant { left:700px }
    </style>`;
    const scenarios = [
      ["solid", `<article class="card">Covered${paint()}</article>`, false],
      ["image", `<article class="card">Covered${paint("image")}</article>`, false],
      ["ancestor-clip", `<article class="card">Covered${paint("", "<span>█</span>")}</article>`, false],
      ["generated", `<article class="card generated">Covered</article>`, false],
      ["badge", `<span class="badge">Covered</span>${paint()}`, false],
      ["transparent", `<article class="card">Visible${paint("transparent")}</article>`, true],
      ["clipped", `<article class="card">Visible${paint("clipped")}</article>`, true],
      ["small", `<article class="card">Visible${paint("small")}</article>`, true],
      ["distant", `<article class="card">Visible${paint("distant")}</article>`, true],
      ["generated-transparent", `<article class="card generated generated-transparent">Visible</article>`, true],
    ] as const;
    const results = [];
    for (const [name, body] of scenarios) {
      dynamicPageHtml = `${style}<main><section>${body}</section></main>`;
      const report = await engine.verify({
        url: `${baseUrl}/dynamic?case=text-clip-surface-${name}`, viewports: ["1280x800"],
        aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6 },
      });
      expect(report.partial, name).toBe(false);
      results.push([name, report.violations.some(v => v.code === "AI_SLOP_PATTERN")]);
    }
    expect(results).toEqual(scenarios.map(([name, , visible]) => [name, visible]));
  });

  test("AI_SLOP_PATTERN screens line-through paint before accepting surface curvature", async () => {
    const cover = (kind = "") => `<span class="strike ${kind}">MMMMMMMMMMMM</span>`;
    const style = `<!doctype html><style>
      body { margin:24px; background:white }
      section { position:relative; width:244px; padding:20px }
      .card,.badge { position:relative; box-sizing:border-box; padding:12px; background:red }
      .card { width:240px; height:80px; border-radius:24px }
      .badge { width:156px; height:48px; display:inline-block }
      .strike { position:absolute; left:0; top:0; font:40px/80px monospace; color:transparent;
        text-decoration:line-through 200px white; white-space:nowrap; z-index:1; pointer-events:none }
      .thin { text-decoration-thickness:1px }
      .transparent { text-decoration-color:transparent }
      .clipped { width:4px; height:4px; overflow:hidden }
      .short { left:50% }
      .sibling { left:20px; top:20px }
    </style>`;
    const scenarios = [
      ["own-cover", `<article class="card">Covered${cover()}</article>`, false],
      ["sibling-cover", `<article class="card">Covered</article>${cover("sibling")}`, false],
      ["propagated-cover", `<article class="card">Covered<span class="strike"><span>MMMMMMMMMMMM</span></span></article>`, false],
      ["thin-line", `<article class="card">Visible corners${cover("thin")}</article>`, true],
      ["transparent-line", `<article class="card">Visible corners${cover("transparent")}</article>`, true],
      ["clipped-line", `<article class="card">Visible corners${cover("clipped")}</article>`, true],
      ["short-line", `<article class="card">Partially visible<span class="strike short">MM</span></article>`, true],
      ["covered-badge", `<span class="badge">Covered${cover()}</span>`, false],
      ["visible-badge", `<span class="badge">Visible${cover("transparent")}</span>`, true],
    ] as const;
    const results = [];
    for (const [name, body] of scenarios) {
      dynamicPageHtml = `${style}<main><section>${body}</section></main>`;
      const report = await engine.verify({
        url: `${baseUrl}/dynamic?case=strike-surface-${name}`, viewports: ["1280x800"],
        aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6 },
      });
      expect(report.partial, name).toBe(false);
      results.push([name, report.violations.some(v => v.code === "AI_SLOP_PATTERN")]);
    }
    expect(results).toEqual(scenarios.map(([name, , visible]) => [name, visible]));
  });

  test("AI_SLOP_PATTERN screens overlapping underlines and overlines as surface paint", async () => {
    const text = "MMMMMMMMMMMM";
    const cover = (kind: string, content = text) => `<span class="mark ${kind}">${content}</span>`;
    const style = `<!doctype html><style>
      body { margin:24px; background:white }
      section { position:relative; width:244px; padding:20px }
      .card,.badge { position:relative; box-sizing:border-box; padding:12px; background:red }
      .card { width:240px; height:80px; border-radius:24px }
      .badge { width:156px; height:48px; display:inline-block }
      .mark,.generated::after { position:absolute; left:0; top:0; font:40px/80px monospace; color:transparent;
        text-decoration:underline 200px white; text-underline-offset:-100px; text-decoration-skip-ink:none;
        white-space:nowrap; z-index:1; pointer-events:none }
      .generated::after { content:"${text}" }
      .sibling { left:20px; top:20px }
      .overline { text-decoration-line:overline; top:80px }
      .overline-partial { top:0 }
      .distant,.generated-distant::after { text-underline-offset:150px }
      .transparent,.generated-transparent::after { text-decoration-color:transparent }
      .thin { text-decoration-thickness:1px; text-underline-offset:-20px }
      .clipped,.generated-clipped::after { left:50%; top:40%; width:4px; height:4px; overflow:hidden }
      .short { left:50% }
    </style>`;
    const scenarios = [
      ["underline", `<article class="card">Covered${cover("")}</article>`, false],
      ["overline", `<article class="card">Covered${cover("overline")}</article>`, false],
      ["overline-partial", `<article class="card">Lower corners visible${cover("overline overline-partial")}</article>`, true],
      ["propagated", `<article class="card">Covered<span class="mark"><span>${text}</span></span></article>`, false],
      ["sibling-badge", `<span class="badge">Covered</span>${cover("sibling")}`, false],
      ["distant", `<article class="card">Visible${cover("distant")}</article>`, true],
      ["thin", `<article class="card">Visible${cover("thin")}</article>`, true],
      ["transparent", `<article class="card">Visible${cover("transparent")}</article>`, true],
      ["clipped", `<article class="card">Visible${cover("clipped")}</article>`, true],
      ["short", `<article class="card">Visible${cover("short", "MM")}</article>`, true],
      ["generated", `<article class="card generated">Covered</article>`, false],
      ["generated-distant", `<article class="card generated generated-distant">Visible</article>`, true],
      ["generated-transparent", `<article class="card generated generated-transparent">Visible</article>`, true],
      ["generated-clipped", `<article class="card generated generated-clipped">Visible</article>`, true],
    ] as const;
    const results = [];
    for (const [name, body] of scenarios) {
      dynamicPageHtml = `${style}<main><section>${body}</section></main>`;
      const report = await engine.verify({
        url: `${baseUrl}/dynamic?case=decoration-surface-${name}`, viewports: ["1280x800"],
        aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6 },
      });
      expect(report.partial, name).toBe(false);
      results.push([name, report.violations.some(v => v.code === "AI_SLOP_PATTERN")]);
    }
    expect(results).toEqual(scenarios.map(([name, , visible]) => [name, visible]));
  });

  test("AI_SLOP_PATTERN screens generated glyph fills before accepting surface paint", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white }
      main { display:grid; grid-template-columns:repeat(3,240px); gap:16px }
      section { position:relative; contain:paint }
      .card,.badge { position:relative; box-sizing:border-box; padding:12px; background:red }
      .card { width:240px; height:80px; border-radius:24px }
      .badge { width:156px; height:48px; display:inline-block }
      .glyph::after { content:"█"; position:absolute; left:-100px; top:-400px; font:1000px/1 monospace;
        color:white; pointer-events:none; z-index:1 }
      .clear::after { -webkit-text-fill-color:transparent }
      .small::after { left:50%; top:40%; font-size:12px }
      .clipped::after { left:50%; top:40%; width:4px; height:4px; overflow:hidden }
      .sibling { position:absolute; inset:0; pointer-events:none }
    </style><main>
      <section><article id="own-glyph" class="card glyph">Under generated ink</article></section>
      <section class="glyph"><article id="ancestor-glyph" class="card">Under ancestor ink</article></section>
      <section><article id="sibling-glyph" class="card">Under sibling ink</article><div class="sibling glyph"></div></section>
      <section><article id="clear-glyph" class="card glyph clear">Transparent generated ink</article></section>
      <section><article id="small-glyph" class="card glyph small">Corners remain visible</article></section>
      <section><article id="clipped-glyph" class="card glyph clipped">Ink cannot reach the corners</article></section>
      <section><span id="covered-badge" class="badge glyph">Under generated ink</span></section>
      <section><span id="visible-badge" class="badge glyph small">Fill remains visible</span></section>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=generated-glyph-surface-cover`, viewports: ["1280x800"],
      aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort()).toEqual([
      "#clear-glyph", "#clipped-glyph", "#small-glyph", "#visible-badge",
    ]);
  });

  test("AI_SLOP_PATTERN screens displaced normal-flow generated glyphs", async () => {
    const style = `<!doctype html><style>
      body { margin:24px; background:white }
      .card { width:240px; height:80px; box-sizing:border-box; padding:12px; background:red;
        border-radius:24px; position:relative }
      .card::after { content:"█"; display:block; position:relative; font:1000px/1 monospace; color:white; pointer-events:none }
      .transform::after { transform:translate(-100px,-420px) }
      .translate::after { translate:-100px -420px }
      .relative::after { left:-100px; top:-420px }
      .margin::after { margin-left:-100px; margin-top:-420px }
      .clipped { display:flow-root }
      .clipped::after { left:100px; top:-400px; width:4px; height:4px; overflow:hidden }
      .label::after { content:"New"; font:12px/1 sans-serif; color:black; left:0; top:0 }
      .clear::after { color:transparent }
      .hidden::after { opacity:0 }
    </style>`;
    const scenarios = [
      ["transform", false], ["translate", false], ["relative", false], ["margin", false],
      ["clipped", true], ["label", true], ["transform clear", true], ["transform hidden", true],
    ] as const;
    const results = [];
    for (const [kind] of scenarios) {
      dynamicPageHtml = `${style}<main><article class="card ${kind}">Card text</article></main>`;
      const report = await engine.verify({
        url: `${baseUrl}/dynamic?case=displaced-flow-glyph-${encodeURIComponent(kind)}`, viewports: ["1280x800"],
        aesthetics: { maxCardBorderRadiusPx: 6 },
      });
      expect(report.partial, kind).toBe(false);
      results.push([kind, report.violations.some(v => v.code === "AI_SLOP_PATTERN")]);
    }
    expect(results).toEqual(scenarios.map(([kind, visible]) => [kind, visible]));
  });

  test("AI_SLOP_PATTERN screens generated glyph fills before accepting heading inks", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white }
      main { display:grid; grid-template-columns:repeat(2,280px); gap:16px }
      section,h1 { position:relative }
      section { contain:paint }
      h1 { margin:0; font:700 36px/1.6 sans-serif; color:#c00 }
      h1 span { color:#009 }
      .glyph::after { content:"█"; position:absolute; left:-100px; top:-400px; font:1000px/1 monospace;
        color:white; pointer-events:none; z-index:1 }
      .clear::after { color:transparent }
      .label::after { content:"new"; left:230px; top:8px; font:12px/1 sans-serif; color:black }
    </style><main>
      <section><h1 id="own-heading" class="glyph">Red <span>blue</span></h1></section>
      <section class="glyph"><h1 id="ancestor-heading">Red <span>blue</span></h1></section>
      <section><h1 id="clear-heading" class="glyph clear">Red <span>blue</span></h1></section>
      <section><h1 id="label-heading" class="glyph label">Red <span>blue</span></h1></section>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=generated-glyph-heading-cover`, viewports: ["1280x800"],
      aesthetics: { disallowSplitColorHeading: true },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN").map(v => v.target.selector).sort()).toEqual([
      "#clear-heading", "#label-heading",
    ]);
  });

  test("AI_SLOP_PATTERN tests positioned pseudo-element covers without hiding exposed paint", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      .badge { display:inline-block; box-sizing:border-box; width:142px; height:48px; line-height:44px; text-align:center; background:red }
      .card { box-sizing:border-box; width:240px; height:80px; padding:12px; border-radius:24px; background:red }
      .badge,.card,.accent { position:relative }
      .after::after,.before::before { content:""; position:absolute; inset:0; background:white }
      .before::before { pointer-events:none }
      .partial::after { inset:12px }
      .translucent::after { opacity:.5 }
      .not-generated::after { content:none }
      .text-clip::after { background-clip:text }
      .visible-border { border:2px solid #334155 }
      .nested { position:absolute; inset:0 }
      .accent { display:inline-block; color:#b91c1c }
    </style><main>
      <span id="after-covered" class="badge after">Covered</span>
      <span id="before-covered" class="badge before">Covered</span>
      <span id="nested-covered" class="badge">Covered<span class="nested after"></span></span>
      <span id="partially-exposed" class="badge after partial">Visible rim</span>
      <span id="translucent-cover" class="badge after translucent">Visible fill</span>
      <span id="not-generated" class="badge after not-generated">Visible fill</span>
      <span id="text-clipped-cover" class="badge after text-clip">Visible fill</span>
      <span id="visible-border" class="badge after visible-border">Visible border</span>
      <article id="pseudo-covered-card" class="card after">Hidden corners</article>
      <article id="pseudo-clipped-card" class="card after" style="overflow:hidden">Also hidden</article>
      <article id="pseudo-exposed-card" class="card after partial">Visible corners</article>
      <article id="pseudo-visible-shadow" class="card after" style="box-shadow:0 0 12px #334155">Visible shadow</article>
      <h1 id="pseudo-covered-heading">Visible <span class="accent after">hidden</span></h1>
      <h1 id="pseudo-visible-heading">Two <span class="accent">inks</span></h1>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=pseudo-cover-paint`,
      viewports: ["1280x800"],
      aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6, disallowSplitColorHeading: true },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector, v.measured.count ?? v.measured.radiusPx ?? null]).sort()).toEqual([
      ["excessive-badge-clutter", "#partially-exposed", 5],
      ["oversized-card-radius", "#pseudo-exposed-card", 24],
      ["oversized-card-radius", "#pseudo-visible-shadow", 24],
      ["split-color-heading", "#pseudo-visible-heading", null],
    ]);
  });

  test("AI_SLOP_PATTERN checks paint order for click-through covers", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin:24px; background:white; color:black }
      .row { display:flex; flex-wrap:wrap; gap:8px }
      .slot { position:relative; isolation:isolate; width:max-content }
      .badge { display:inline-block; position:relative; pointer-events:auto; width:144px; height:48px; line-height:48px; background:red; text-align:center }
      .card { box-sizing:border-box; width:240px; height:80px; padding:12px; border-radius:24px; background:red }
      .cover { position:absolute; z-index:1; inset:0; pointer-events:none; background:white }
      .clear { position:absolute; inset:0; z-index:2 }
      .behind { z-index:-1 }
      .partial { inset:12px }
      .alpha { opacity:.5 }
      .ancestor { pointer-events:none; background:white }
      h1 { font:32px/44px sans-serif }
      .accent { color:#b91c1c }
    </style><main>
      <div class="row">
        <div class="slot"><span id="front-cover" class="badge">Hidden<span class="clear"></span></span><i class="cover"></i></div>
        <div class="slot"><span id="behind-cover" class="badge">Visible</span><i class="cover behind"></i></div>
        <div class="slot"><span id="partial-cover" class="badge">Visible</span><i class="cover partial"></i></div>
        <div class="slot"><span id="alpha-cover" class="badge">Visible</span><i class="cover alpha"></i></div>
        <div class="slot"><span id="important-cover" class="badge">Hidden</span><i class="cover" style="pointer-events:none!important"></i></div>
        <div class="slot ancestor"><span id="ancestor-background" class="badge">Visible</span></div>
      </div>
      <div class="slot"><article id="covered-click-through-card" class="card">Hidden</article><i class="cover"></i></div>
      <div class="slot"><article id="partially-covered-card" class="card">Visible</article><i class="cover partial"></i></div>
      <div class="slot"><h1 id="covered-click-through-heading">Hidden <span class="accent">inks</span></h1><i class="cover"></i></div>
      <h1 id="visible-heading">Two <span class="accent">inks</span></h1>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=click-through-covers`,
      viewports: ["1280x800"],
      aesthetics: { maxBadgesPerViewport: 0, maxCardBorderRadiusPx: 6, disallowSplitColorHeading: true },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.measured.pattern, v.target.selector, v.measured.count ?? v.measured.radiusPx ?? null]).sort()).toEqual([
      ["excessive-badge-clutter", "#behind-cover", 4],
      ["oversized-card-radius", "#partially-covered-card", 24],
      ["split-color-heading", "#visible-heading", null],
    ]);
  });

  test("AI_SLOP_PATTERN uses the nearest live region for badges across shadow roots and slots", async () => {
    const badge = `<span class="badge">Updated status</span>`;
    const css = `.badge { display:inline-block; padding:8px 14px; background:#881111; color:white }`;
    const scenarios = [
      ["light-region", `<div aria-live="polite">${badge}</div>`, "", false],
      ["shadow-in-polite", `<div aria-live="polite"><div id="host"></div></div>`, badge, false],
      ["shadow-in-assertive", `<div id="host" aria-live="assertive"></div>`, badge, false],
      ["slotted-region", `<div id="host">${badge}</div>`, `<div aria-live="assertive"><slot></slot></div>`, false],
      ["inside-shadow-off", `<div aria-live="polite"><div id="host"></div></div>`, `<div aria-live="off">${badge}</div>`, true],
      ["outside-shadow-off", `<div aria-live="assertive"><div id="host" aria-live="off"></div></div>`, badge, true],
      ["shadow-without-region", `<div id="host"></div>`, badge, true],
    ] as const;
    const results = [];
    for (const [name, body, shadow] of scenarios) {
      dynamicPageHtml = `<!doctype html><style>body{margin:24px;background:white}${css}</style><main>${body}</main>` +
        (shadow ? `<script>document.getElementById("host").attachShadow({mode:"open"}).innerHTML = ${JSON.stringify(`<style>${css}</style>${shadow}`)};</script>` : "");
      const report = await engine.verify({
        url: `${baseUrl}/dynamic?case=live-badge-${name}`, viewports: ["1280x800"],
        aesthetics: { maxBadgesPerViewport: 0 },
      });
      expect(report.partial, name).toBe(false);
      results.push([name, report.violations.some(v => v.code === "AI_SLOP_PATTERN" && v.measured.pattern === "excessive-badge-clutter")]);
    }
    expect(results).toEqual(scenarios.map(([name, , , counted]) => [name, counted]));
  });

  test("AI_SLOP_PATTERN counts painted badges once and reports visible card radii across the page", async () => {
    dynamicPageHtml = `<!doctype html><style>
      body { margin: 24px; background: white; color: black }
      .pill { display:inline-block; padding:4px 12px; border-radius:999px; background:#ccc }
      .card { width:240px; height:85px; padding:12px; border:1px solid #888; border-radius:24px }
    </style><main>
      <span id="pill" class="badge pill">Decorative <span class="badge pill">nested label</span></span>
      <span class="badge">Plain text</span>
      <span class="badge pill" style="clip-path:inset(50%)">Clipped badge</span>
      <div role="table"><div role="row"><div role="cell"><span class="badge pill">Ready</span></div></div></div>
      <span id="off" class="badge pill" aria-live="off">Decorative</span>
      <div id="modal" role="dialog" class="card">An overlay</div>
      <article id="fraction" class="card" style="border-radius:6.4px">Fractional radius</article>
      <article id="near" class="card" style="border-radius:6.8px">Above the limit</article>
      <article id="scaled" class="card" style="border-radius:12px;transform:scale(.4);transform-origin:top left">Small painted radius</article>
      <article id="media" class="card" style="position:relative;height:0;padding:25% 0 0">
        <svg style="position:absolute;inset:0;width:100%;height:100%" aria-label="Picture"></svg>
      </article>
      <div style="height:850px"></div>
      <a id="below" class="card" href="/other" style="display:block">Card below the fold</a>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=painted-badges-and-cards`,
      viewports: ["1280x800"],
      aesthetics: { maxBadgesPerViewport: 1, maxCardBorderRadiusPx: 6 },
    });
    const findings = report.violations.filter(v => v.code === "AI_SLOP_PATTERN");
    expect(findings.map(v => [v.measured.pattern, v.target.selector]).sort()).toEqual([
      ["excessive-badge-clutter", "#off"],
      ["oversized-card-radius", "#below"],
      ["oversized-card-radius", "#near"],
    ]);
    expect(findings.find(v => v.target.selector === "#off")?.measured.count).toBe(2);
    expect(findings.find(v => v.target.selector === "#near")?.measured.radiusPx).toBe(7);
    expect(findings.find(v => v.target.selector === "#near")?.fixHint.suggestedActions).toEqual([
      "Reduce the card radius to 6px or less",
    ]);
  });

  test("AI_SLOP_PATTERN requires visible corner paint on cards below the fold", async () => {
    dynamicPageHtml = `<!doctype html><style>
      html { scroll-behavior:smooth }
      body { margin:24px; background:white; color:black }
      .row { display:flex; gap:16px }
      .slot,.card { position:relative; width:240px }
      .card { box-sizing:border-box; height:80px; padding:12px; border-radius:24px; background:red }
      .cover { position:absolute; inset:0; background:white }
      .pass-through { z-index:1; pointer-events:none }
      .inset { inset:15px }
      .space { height:920px }
    </style><main>
      <article id="visible-initial" class="card">Initial viewport</article>
      <div class="space"></div>
      <div class="row">
        <article id="covered-below" class="card">Hidden<span class="cover"></span></article>
        <div class="slot"><article id="pass-through-below" class="card">Hidden</article><span class="cover pass-through"></span></div>
        <article id="exposed-below" class="card">Visible corners<span class="cover inset"></span></article>
      </div>
      <div class="space"></div>
      <article id="exposed-last" class="card">Visible on a later screen</article>
      <article id="offscreen-fixed" class="card" style="position:fixed;top:1000px;left:24px">Never enters the viewport</article>
    </main>`;
    const report = await engine.verify({
      url: `${baseUrl}/dynamic?case=below-fold-corner-paint`,
      viewports: ["1280x800"],
      aesthetics: { maxCardBorderRadiusPx: 6 },
    });
    expect(report.partial).toBe(false);
    expect(report.violations.filter(v => v.code === "AI_SLOP_PATTERN")
      .map(v => [v.target.selector, v.measured.radiusPx]).sort()).toEqual([
      ["#exposed-below", 24], ["#exposed-last", 24], ["#visible-initial", 24],
    ]);
  });

  test("detects AI_SLOP_PATTERN cliches when enabled in aesthetics contract with zero false positives on architectural layouts", async () => {
    const slopAesthetics = {
      enabled: true,
      maxSurfaceNestingDepth: 2,
      maxPrimaryCtaPerViewport: 2,
      minHeadingBodyRatio: 1.35,
      maxProseLineWidthCh: 75,
      disallowSplitColorHeading: true,
      disallowCenteredHero: true,
      maxBadgesPerViewport: 3,
      maxCardBorderRadiusPx: 6,
    } as const;

    // 1. Slop fixture: centered hero, two-tone split-color H1, puffy 20px card radius, and 4 decorative badges
    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>AI Slop SaaS</title><style>
      body { margin: 24px; font-family: system-ui, sans-serif; background: #f8fafc; color: #0f172a; }
      header.hero { display: grid; justify-items: center; text-align: center; gap: 12px; padding: 32px 16px; }
      h1 { font-size: 40px; margin: 0; color: #0f172a; }
      h1 .accent { color: #6d28d9; }
      .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; margin-top: 24px; }
      .puffy-card { padding: 20px; background: #ffffff; border: 1px solid #cbd5e1; border-radius: 20px; min-height: 110px; }
      .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; background: #e2e8f0; color: #0f172a; font-size: 12px; }
    </style></head><body>
      <main>
        <header class="hero">
          <span class="badge">AI-Powered v2.0</span>
          <h1>Ship faster with <span class="accent">autonomous magic</span></h1>
          <p>Generic centered template copy with rainbow highlight span and puffy rounded cards.</p>
        </header>
        <section class="grid">
          <article class="puffy-card"><span class="badge">Fast</span><h2>Feature One</h2><p>Card copy one.</p></article>
          <article class="puffy-card"><span class="badge">Secure</span><span class="badge">SOC2</span><h2>Feature Two</h2><p>Card copy two.</p></article>
        </section>
      </main>
    </body></html>`;

    // Default contract (anti-slop flags unset) stays backward-compatible (0 AI_SLOP_PATTERN)
    const defaultReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=ai-slop-default`,
      viewports: ["1280x800"],
    });
    expect(defaultReport.violations.filter((v) => v.code === "AI_SLOP_PATTERN")).toEqual([]);

    // Contract with anti-slop aesthetics catches all 4 patterns and reports both independent puffy cards
    const slopReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=ai-slop-enforced`,
      viewports: ["1280x800"],
      aesthetics: slopAesthetics,
    });
    const slopViolations = slopReport.violations.filter((v) => v.code === "AI_SLOP_PATTERN");
    const slopPatterns = [...new Set(slopViolations.map((v) => v.measured["pattern"]))].sort();
    expect(slopPatterns).toEqual([
      "centered-hero-cliche",
      "excessive-badge-clutter",
      "oversized-card-radius",
      "split-color-heading",
    ]);
    const radiusViolations = slopViolations.filter((v) => v.measured["pattern"] === "oversized-card-radius");
    expect(radiusViolations).toHaveLength(2);
    expect(new Set(radiusViolations.map((v) => v.target.selector)).size).toBe(2);

    // 2. Clean architectural editorial layout (flush-left masthead, single-color H1, 2px sharp compartments,
    //    plus semantic badges inside <table> and <output aria-live="polite">): 0 false positives
    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Editorial Precision</title><style>
      body { margin: 24px; font-family: system-ui, sans-serif; background: #f4f1e9; color: #18201d; }
      header.masthead { display: grid; justify-items: start; text-align: start; gap: 12px; padding-bottom: 24px; border-bottom: 1px solid #716e66; }
      h1 { font-size: 40px; margin: 0; color: #18201d; }
      p { max-width: 62ch; font-size: 16px; line-height: 1.6; }
      .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; margin-top: 24px; }
      .compartment { padding: 20px; border: 1px solid #716e66; border-radius: 2px; min-height: 110px; }
      .k-badge { display: inline-block; padding: 2px 8px; border-radius: 2px; border: 1px solid #716e66; font-family: monospace; font-size: 12px; }
      table { margin-top: 24px; border-collapse: collapse; }
      td, th { border: 1px solid #716e66; padding: 8px 12px; }
    </style></head><body>
      <main>
        <header class="masthead">
          <span class="k-badge">MIT</span>
          <h1>Deterministic UI State Verification</h1>
          <p>Flush-left editorial hierarchy on warm paper with hairline compartments and tabular data.</p>
        </header>
        <section class="grid">
          <article class="compartment"><h2>Static Contract</h2><p>Zero runtime CSS conflicts or token drift.</p></article>
          <article class="compartment"><h2>Browser Oracle</h2><p>Probes modals, menus, contrast, and keyboard traps.</p></article>
        </section>
        <div aria-live="polite">
          <span class="k-badge">LIVE 1</span><span class="k-badge">LIVE 2</span><span class="k-badge">LIVE 3</span><span class="k-badge">LIVE 4</span>
        </div>
        <table>
          <thead><tr><th scope="col">Item</th><th scope="col">Status</th></tr></thead>
          <tbody>
            <tr><td>Row 1</td><td><span class="k-badge">PASS</span></td></tr>
            <tr><td>Row 2</td><td><span class="k-badge">PASS</span></td></tr>
            <tr><td>Row 3</td><td><span class="k-badge">PASS</span></td></tr>
            <tr><td>Row 4</td><td><span class="k-badge">PASS</span></td></tr>
          </tbody>
        </table>
      </main>
    </body></html>`;

    const cleanReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=editorial-clean`,
      viewports: ["1280x800"],
      aesthetics: slopAesthetics,
    });
    expect(cleanReport.violations.filter((v) => v.code === "AI_SLOP_PATTERN")).toEqual([]);
    expect(cleanReport.summary.errorCount).toBe(0);
    expect(cleanReport.summary.warningCount).toBe(0);

    // 3. Same-target deduplication preserves distinct AI_SLOP_PATTERN patterns (div hero with both 24px radius + centered H1)
    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Same Target Multi-Slop</title><style>
      body { margin: 24px; font-family: system-ui, sans-serif; background: #f8fafc; color: #0f172a; }
      #hero-box { padding: 32px; background: #ffffff; border: 1px solid #cbd5e1; border-radius: 24px; text-align: center; min-height: 120px; }
      h1 { font-size: 36px; margin: 0; }
    </style></head><body>
      <main><div id="hero-box"><h1>Centered inside puffy div</h1><p>Both patterns target #hero-box.</p></div></main>
    </body></html>`;

    const multiSameTarget = await engine.verify({
      url: `${baseUrl}/dynamic?case=ai-slop-same-target`,
      viewports: ["1280x800"],
      aesthetics: slopAesthetics,
    });
    const sameTargetSlop = multiSameTarget.violations.filter((v) => v.code === "AI_SLOP_PATTERN");
    expect(sameTargetSlop.map((v) => v.measured["pattern"]).sort()).toEqual([
      "centered-hero-cliche",
      "oversized-card-radius",
    ]);
    expect(new Set(sameTargetSlop.map((v) => v.id)).size).toBe(2);

    // 4. Heading alignment overrides (text-align: start on H1 inside centered header, inert justify-items on block header,
    //    or justify-self: start override inside centered grid header) must NOT false-positive
    for (const [caseId, headerCss, h1Css] of [
      ["text-override", "text-align: center;", "text-align: start;"],
      ["inert-block-justify", "display: block; justify-items: center; align-items: center;", ""],
      ["grid-self-override", "display: grid; justify-items: center;", "justify-self: start; text-align: start;"],
    ] as const) {
      dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Override ${caseId}</title><style>
        body { margin: 24px; font-family: system-ui, sans-serif; background: #f4f1e9; color: #18201d; }
        header { ${headerCss} padding-bottom: 16px; }
        h1 { font-size: 36px; margin: 0; ${h1Css} }
      </style></head><body>
        <main><header><h1>Flush-left override</h1><p style="text-align:start;">Body copy.</p></header></main>
      </body></html>`;
      const overrideReport = await engine.verify({
        url: `${baseUrl}/dynamic?case=ai-slop-${caseId}`,
        viewports: ["1280x800"],
        aesthetics: slopAesthetics,
      });
      expect(overrideReport.violations.filter((v) => v.code === "AI_SLOP_PATTERN"), caseId).toEqual([]);
    }

    // 5. Single-color wrapper spans inside H1 (unused parent H1 color + sr-only label) AND horizontally clipped
    //    badges inside an overflow-x: auto strip must NOT false-positive (0% FP)
    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Rendered Runs & Clipped Strip</title><style>
      body { margin: 24px; font-family: system-ui, sans-serif; background: #f4f1e9; color: #18201d; }
      header { display: grid; justify-items: start; text-align: start; gap: 12px; }
      h1 { font-size: 36px; margin: 0; color: #000000; }
      h1 .brand { color: #0f3d2e; }
      .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); color: #b91c1c; }
      .badge-strip { display: flex; gap: 24px; width: 220px; overflow-x: auto; white-space: nowrap; }
      .badge { flex: 0 0 96px; display: inline-block; padding: 4px 8px; border: 1px solid #716e66; border-radius: 2px; font-size: 12px; }
    </style></head><body>
      <main>
        <header>
          <h1><span class="brand">Entire heading in one rendered ink</span><span class="sr-only"> — hidden context</span><span style="opacity:0"><em style="color:#dc2626">Hidden alternative</em></span></h1>
        </header>
        <div class="badge-strip">
          <span class="badge">Visible 1</span>
          <span class="badge">Visible 2</span>
          <span class="badge">Clipped 3</span>
          <span class="badge">Clipped 4</span>
          <span class="badge">Clipped 5</span>
        </div>
        <div style="opacity:0">
          <article style="padding:20px;border:1px solid #18201d;border-radius:24px;min-height:90px;">Hidden puffy card</article>
          <span class="badge">Hidden B1</span><span class="badge">Hidden B2</span>
        </div>
      </main>
    </body></html>`;

    const renderedAndClippedReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=ai-slop-rendered-and-clipped`,
      viewports: ["1280x800"],
      aesthetics: slopAesthetics,
    });
    expect(renderedAndClippedReport.violations.filter((v) => v.code === "AI_SLOP_PATTERN")).toEqual([]);

    // 6. Visible transparent-fill gradient H1 is caught, while opaque text fill covering background-clip: text produces 0 FP
    dynamicPageHtml = `<!doctype html><html lang="en"><head><title>Opaque Fill Over Clip-Text</title><style>
      body { margin: 24px; font-family: system-ui, sans-serif; background: #f4f1e9; color: #18201d; }
      header { display: grid; justify-items: start; text-align: start; }
      h1 { font-size: 36px; margin: 0; background-image: linear-gradient(90deg, #ef4444, #2563eb); -webkit-background-clip: text; background-clip: text; color: #18201d; -webkit-text-fill-color: #18201d; }
    </style></head><body><main><header><h1>Opaque fill hides gradient</h1></header></main></body></html>`;
    const opaqueGradReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=ai-slop-opaque-grad`,
      viewports: ["1280x800"],
      aesthetics: slopAesthetics,
    });
    expect(opaqueGradReport.violations.filter((v) => v.code === "AI_SLOP_PATTERN")).toEqual([]);

    dynamicPageHtml = dynamicPageHtml.replace("color: #18201d; -webkit-text-fill-color: #18201d;", "color: transparent; -webkit-text-fill-color: transparent;");
    const transparentGradReport = await engine.verify({
      url: `${baseUrl}/dynamic?case=ai-slop-transparent-grad`,
      viewports: ["1280x800"],
      aesthetics: slopAesthetics,
    });
    expect(
      transparentGradReport.violations.filter((v) => v.code === "AI_SLOP_PATTERN").map((v) => v.measured["pattern"]),
    ).toEqual(["split-color-heading"]);
  });
});
