import { afterAll, expect, test } from "bun:test";
import * as playwright from "playwright-core";
import { BROWSER_PROBE_SCRIPT } from "../src/browser-probe.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import type { ViolationCode } from "../src/types.ts";

const browsers =
  process.env.CI_ALL_ENGINES === "1"
    ? (["chromium", "firefox", "webkit"] as const)
    : (["chromium"] as const);

function menuPage({
  headerId = "hdr",
  headerStyle,
  outerStyle,
  innerStyle,
  panelStyle,
  usePopover = false,
  wrapInPopover = false,
  popoverStyle = "position:absolute; inset:48px auto auto 8px; margin:0; padding:0; border:0",
  popoverAttrs = "",
}: {
  headerId?: string;
  headerStyle: string;
  outerStyle?: string;
  innerStyle?: string;
  panelStyle: string;
  usePopover?: boolean;
  wrapInPopover?: boolean;
  popoverStyle?: string;
  popoverAttrs?: string;
}) {
  const triggerAttrs = usePopover
    ? 'popovertarget="menu" aria-haspopup="menu" aria-controls="menu"'
    : 'aria-haspopup="menu" aria-controls="menu" aria-expanded="false"';
  const menuAttrs = usePopover
    ? 'id="menu" role="menu" popover="auto"'
    : 'id="menu" role="menu" hidden';
  const menuBody = `<div ${menuAttrs}>
    <button role="menuitem" id="i1">One</button>
    <button role="menuitem" id="i2">Two</button>
  </div>`;
  const wrappedMenu = innerStyle
    ? `<div id="inner" style="${innerStyle}">${menuBody}</div>`
    : menuBody;
  const content = wrapInPopover
    ? `<div id="pop" popover="manual" ${popoverAttrs} style="${popoverStyle}">${wrappedMenu}</div>`
    : wrappedMenu;
  const headerHtml = `<header id="${headerId}" style="${headerStyle}">
    <button id="open" type="button" ${triggerAttrs}>Menu</button>
    ${content}
  </header>`;
  const bodyHtml = outerStyle
    ? `<div id="outer" style="${outerStyle}">${headerHtml}</div>`
    : headerHtml;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Ancestor Clipping</title>
<style>
  body { margin: 0; color: #111111; background: #ffffff; font-family: sans-serif; }
  button {
    min-width: 80px;
    min-height: 44px;
    color: #111111;
    background: #ffffff;
    border: 1px solid #111111;
    padding: 8px 12px;
  }
  button:focus-visible { outline: 3px solid #111111; outline-offset: 2px; }
  #menu {
    ${panelStyle}
    background: #ffffff;
    color: #111111;
    border: 1px solid #111111;
    padding: 8px;
    box-sizing: border-box;
    z-index: 20;
  }
  #menu:not([hidden]):not([popover]) { display: flex; flex-direction: column; gap: 8px; }
  #menu[popover]:popover-open { display: flex; flex-direction: column; gap: 8px; margin: 0; }
  #menu[hidden] { display: none; }
</style></head><body>
${bodyHtml}
<script>
  const btn = document.getElementById("open");
  const menu = document.getElementById("menu");
  const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
  const isPopover = menu.hasAttribute("popover");
  if (isPopover) {
    menu.addEventListener("toggle", (e) => {
      if (e.newState === "open") items[0].focus();
      else btn.focus();
    });
  } else {
    btn.addEventListener("click", () => {
      const open = menu.hidden;
      if (open && menu.parentElement.hasAttribute("popover")) menu.parentElement.showPopover();
      menu.hidden = !open;
      btn.setAttribute("aria-expanded", String(open));
      if (open) items[0].focus();
    });
  }
  menu.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!isPopover) {
        menu.hidden = true;
        if (menu.parentElement.hasAttribute("popover")) menu.parentElement.hidePopover();
        btn.setAttribute("aria-expanded", "false");
        btn.focus();
      }
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const idx = items.indexOf(document.activeElement);
      items[(idx + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus();
    }
  });
</script></body></html>`;
}

async function withServer(
  handler: (req: Request) => Response,
  fn: (url: string) => Promise<void>,
) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler });
  try {
    await fn(server.url.origin);
  } finally {
    server.stop(true);
  }
}

for (const browser of browsers) {
  const engine = new KikuOracleEngine({ browser });
  afterAll(() => engine.close());

  const nearBottom = "margin-top: 534px; height: 64px;";
  const menuSize = "width: 200px; height: 180px;";
  const absoluteMenu = "position: absolute; top: 48px; left: 8px; " + menuSize;

  function checkPanel(label: string, html: string, expected: ViolationCode[], expectedAncestor = "#hdr") {
    test(browser + ": " + label, async () => {
      await withServer(
        () => new Response(html, { headers: { "Content-Type": "text/html" } }),
        async (url) => {
          const report = await engine.verify({
            url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 5000,
          });
          expect(report.partial).toBeFalsy();
          expect(report.summary.widgetsDiscovered).toBe(1);
          expect(report.violations.map((v) => v.code)).toEqual(expected);
          for (const v of report.violations) {
            if (v.code === "ANCESTOR_CLIPPING") expect(v.measured.ancestorSelector).toBe(expectedAncestor);
          }
        },
      );
    }, 15_000);
  }

  checkPanel("overflow-x hidden clips a floating menu vertically", menuPage({
    headerStyle: "position: relative; height: 64px; overflow-x: hidden;",
    panelStyle: absoluteMenu,
  }), ["ANCESTOR_CLIPPING"]);
  checkPanel("overflow-y hidden clips a floating menu horizontally", menuPage({
    headerStyle: "position: relative; width: 140px; overflow-y: hidden; height: 240px;",
    panelStyle: absoluteMenu,
  }), ["ANCESTOR_CLIPPING"]);

  const details = (style: string) => `<!doctype html><style>
    body { margin: 0; } summary { height: 44px; } details[open] { height: 216px; }
    </style><header id="hdr" style="${style}"><details><summary id="open">More</summary>
    Extra content</details></header>`;
  checkPanel("overflow-x hidden lets an in-flow disclosure scroll vertically",
    details("height: 64px; overflow-x: hidden;"), []);
  checkPanel("clip margin exposes the last visible pixel of a disclosure",
    details(nearBottom + " overflow: clip; overflow-clip-margin: 200px;"),
    browser === "webkit" ? ["ANCESTOR_CLIPPING"] : []);
  checkPanel("a partial clip beyond the clip margin is attributed to the header", menuPage({
    headerStyle: "position: relative; height: 64px; overflow: clip; overflow-clip-margin: 30px;",
    panelStyle: absoluteMenu,
  }), ["ANCESTOR_CLIPPING"]);

  for (const [edge, position] of [
    ["top", "top: -80px; left: 8px;"],
    ["left", "top: 8px; left: -80px;"],
    ["right", "top: 8px; left: 120px;"],
  ]) {
    checkPanel("partial clip at the " + edge + " edge", menuPage({
      headerStyle: "position: relative; margin: 120px; width: 240px; height: 200px; overflow: clip; overflow-clip-margin: 30px;",
      panelStyle: "position: absolute; " + position + menuSize,
    }), ["ANCESTOR_CLIPPING"]);
  }

  // At offset 0 the menu extends to y=762. Only WebKit paints it at y=599.
  for (const offset of [0, -534]) {
    const expected: ViolationCode[] = [];
    if (offset === 0) expected.push("VIEWPORT_CLIPPING");
    if (browser !== "webkit") expected.push("ANCESTOR_CLIPPING");
    checkPanel("nested fixed menu under backdrop-filter at offset " + offset, menuPage({
      headerStyle: nearBottom + " position: relative; overflow: hidden;",
      innerStyle: `position: absolute; top: ${offset}px; left: 100px; backdrop-filter: blur(8px);`,
      panelStyle: "position: fixed; top: 48px; left: 8px; " + menuSize,
    }), expected);
  }

  // The menu's own bottom inset hides the old sample 4px from its edge.
  const insetMenu = menuSize + " clip-path: inset(0 0 6px);";
  checkPanel("a manual popover shields its static menu from outer overflow", menuPage({
    headerStyle: nearBottom + " position: relative; overflow: hidden;",
    wrapInPopover: true,
    panelStyle: insetMenu,
  }), []);
  checkPanel("a clipping manual popover still flags its own absolute child menu", menuPage({
    headerStyle: "position: relative; height: 64px;",
    wrapInPopover: true,
    popoverStyle: "position:fixed; inset:48px auto auto 8px; width:260px; height:100px; overflow:hidden; margin:0; padding:0; border:0",
    panelStyle: absoluteMenu,
  }), ["ANCESTOR_CLIPPING"], "#pop");
  checkPanel("a clipping manual popover does not flag an unclipped fixed child menu", menuPage({
    headerStyle: "position: relative; height: 64px;",
    wrapInPopover: true,
    popoverStyle: "position:fixed; inset:48px auto auto 8px; width:260px; height:100px; overflow:hidden; margin:0; padding:0; border:0",
    panelStyle: "position: fixed; top: 96px; left: 16px; " + menuSize,
  }), []);
  checkPanel("panel own clip-path inside contain:paint popover is not attributed to ancestor clipping", menuPage({
    headerStyle: "position: relative; height: 64px;",
    wrapInPopover: true,
    popoverStyle: "position:fixed; inset:48px auto auto 8px; width:260px; height:224px; overflow:visible; contain:paint; margin:0; padding:0; border:0",
    panelStyle: absoluteMenu + " clip-path:inset(0 0 6px);",
  }), []);
  checkPanel("panel own content-box clip-path inside contain:paint popover is not attributed to ancestor clipping", menuPage({
    headerStyle: "position: relative; height: 64px;",
    wrapInPopover: true,
    popoverStyle: "position:fixed; inset:48px auto auto 8px; width:260px; height:224px; overflow:visible; contain:paint; margin:0; padding:0; border:0",
    panelStyle: absoluteMenu + " clip-path:inset(0) content-box;",
  }), []);
  checkPanel("panel own circle clip-path inside contain:paint popover is not attributed to ancestor clipping", menuPage({
    headerStyle: "position: relative; height: 64px;",
    wrapInPopover: true,
    popoverStyle: "position:fixed; inset:48px auto auto 8px; width:260px; height:224px; overflow:visible; contain:paint; margin:0; padding:0; border:0",
    panelStyle: absoluteMenu + " clip-path:circle(80px);",
  }), []);
  checkPanel("panel own clip-path matching ancestor boundary exactly is not misattributed", menuPage({
    headerStyle: "position: relative; height: 64px;",
    wrapInPopover: true,
    popoverStyle: "position:fixed; inset:48px auto auto 8px; width:260px; height:222px; overflow:visible; contain:paint; margin:0; padding:0; border:0",
    panelStyle: absoluteMenu + " clip-path:inset(0 0 6px);",
  }), []);
  checkPanel("1px clip-margin loss on a clip-path menu stays below the 2px threshold", menuPage({
    headerStyle: "position: relative; height: 160px; overflow: clip; overflow-clip-margin: 50px;",
    panelStyle: absoluteMenu + " clip-path: inset(152px 0 17px);",
  }), browser === "webkit" ? ["ANCESTOR_CLIPPING"] : [], "#hdr");
  checkPanel("exact 2px clip-margin loss on a clip-path menu stays within the 2px tolerance", menuPage({
    headerStyle: "position: relative; height: 160px; overflow: clip; overflow-clip-margin: 50px;",
    panelStyle: absoluteMenu + " clip-path: inset(152px 0 16px);",
  }), browser === "webkit" ? ["ANCESTOR_CLIPPING"] : [], "#hdr");
  test(`${browser}: scaled ancestor still detects clipping of a clip-path menu with true painted loss`, async () => {
    const html = menuPage({
      headerStyle: "position: relative; width: 260px; height: 198px; overflow: hidden; transform: scale(0.5); transform-origin: top left;",
      panelStyle: absoluteMenu + " clip-path: inset(0 0 16px);",
    });
    await withServer(
      () => new Response(html, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
        expect(report.violations[0]?.measured.ancestorSelector).toBe("#hdr");
        expect(Number(report.violations[0]?.measured.clippedByPx)).toBeGreaterThanOrEqual(6);
        expect(Number(report.violations[0]?.measured.clippedByPx)).toBeLessThanOrEqual(9);
      },
    );
  }, 15_000);
  checkPanel("scaled-up contain:paint popover does not misattribute panel own clip-path", menuPage({
    headerStyle: "position: relative; height: 64px;",
    wrapInPopover: true,
    popoverStyle: "position:fixed; inset:20px auto auto 8px; width:260px; height:224px; overflow:visible; contain:paint; transform: scale(2); transform-origin: top left; margin:0; padding:0; border:0",
    panelStyle: absoluteMenu + " clip-path: inset(0 0 6px);",
  }), []);
  checkPanel("scaled ancestor border-bottom still detects clipping at the true scaled padding edge", menuPage({
    headerStyle: "position: relative; width: 260px; height: 200px; overflow: hidden; border-bottom: 8px solid #111111; transform: scale(2); transform-origin: top left;",
    panelStyle: absoluteMenu,
  }), ["ANCESTOR_CLIPPING"], "#hdr");
  test(`${browser}: off-center circle clip-path still detects ancestor clipping with true painted loss`, async () => {
    const html = menuPage({
      headerStyle: "position: relative; width: 260px; height: 190px; overflow: hidden;",
      panelStyle: absoluteMenu + " clip-path: circle(60px at 35px 104px);",
    });
    await withServer(
      () => new Response(html, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
        expect(report.violations[0]?.measured.ancestorSelector).toBe("#hdr");
        expect(Number(report.violations[0]?.measured.clippedByPx)).toBeGreaterThanOrEqual(18);
        expect(Number(report.violations[0]?.measured.clippedByPx)).toBeLessThanOrEqual(26);
      },
    );
  }, 15_000);
  checkPanel("transformed overflow:clip ancestor follows live browser clip-margin painting", menuPage({
    headerStyle: "position: relative; height: 204px; transform: translate(0, 0); overflow: clip; overflow-clip-margin: 30px;",
    panelStyle: absoluteMenu,
  }), browser === "webkit" ? ["ANCESTOR_CLIPPING"] : [], "#hdr");
  test(`${browser}: transformed overflow:clip with panel clip-path reports true painted loss only`, async () => {
    const html = menuPage({
      headerStyle: "position: relative; height: 204px; transform: translate(0, 0); overflow: clip; overflow-clip-margin: 30px;",
      panelStyle: absoluteMenu + " clip-path: inset(0 0 12px);",
    });
    await withServer(
      () => new Response(html, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        if (browser !== "webkit") {
          expect(report.violations.map((v) => v.code)).toEqual([]);
        } else {
          expect(report.violations.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
          expect(report.violations[0]?.measured.ancestorSelector).toBe("#hdr");
          expect(Number(report.violations[0]?.measured.clippedByPx)).toBeGreaterThanOrEqual(10);
          expect(Number(report.violations[0]?.measured.clippedByPx)).toBeLessThanOrEqual(14);
        }
      },
    );
  }, 15_000);
  checkPanel("a clipping manual popover with data-side positioner attribute still flags its child menu", menuPage({
    headerStyle: "position: relative; height: 64px;",
    wrapInPopover: true,
    popoverAttrs: 'data-side="bottom"',
    popoverStyle: "position:fixed; inset:48px auto auto 8px; width:260px; height:100px; overflow:hidden; margin:0; padding:0; border:0",
    panelStyle: absoluteMenu,
  }), ["ANCESTOR_CLIPPING"], "#pop");
  checkPanel("double-clipping nested ancestors still report the innermost clipping ancestor", menuPage({
    outerStyle: "position: relative; height: 64px; overflow: hidden;",
    headerStyle: "position: relative; height: 64px; overflow: hidden;",
    panelStyle: absoluteMenu,
  }), ["ANCESTOR_CLIPPING"], "#hdr");
  checkPanel("double-clipping nested ancestors still catch a clip-path menu", menuPage({
    outerStyle: "position: relative; height: 190px; overflow: hidden;",
    headerStyle: "position: relative; height: 190px; overflow: hidden;",
    panelStyle: absoluteMenu + " clip-path: inset(0);",
  }), ["ANCESTOR_CLIPPING"], "#hdr");
  checkPanel("outer scaled ancestor does not double-scale inner clipping boundary", menuPage({
    outerStyle: "transform: scale(2); transform-origin: top left;",
    headerStyle: "position: relative; height: 200px; overflow: hidden;",
    panelStyle: absoluteMenu,
  }), ["ANCESTOR_CLIPPING"], "#hdr");
  checkPanel("outer scaled ancestor does not double-scale inner clipping boundary with clip-path menu", menuPage({
    outerStyle: "transform: scale(2); transform-origin: top left;",
    headerStyle: "position: relative; height: 200px; overflow: hidden;",
    panelStyle: absoluteMenu + " clip-path: inset(0);",
  }), ["ANCESTOR_CLIPPING"], "#hdr");
  test(`${browser}: top-inset clip-path excludes self-clipped region from measured ancestor loss`, async () => {
    const html = menuPage({
      headerStyle: "position: relative; height: 190px; overflow: hidden;",
      panelStyle: absoluteMenu + " clip-path: inset(140px 0 0);",
    });
    await withServer(
      () => new Response(html, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
        expect(report.violations[0]?.measured.ancestorSelector).toBe("#hdr");
        expect(Math.abs(Number(report.violations[0]?.measured.clippedByPx) - 38)).toBeLessThanOrEqual(2);
      },
    );
  }, 15_000);
  test(`${browser}: narrow slit clip-path still detects ancestor clipping`, async () => {
    for (const [headerHeight, panelStyle, expectedPx] of [
      [190, absoluteMenu + " clip-path: inset(0 108px 0 75px);", 38],
      [190, "position: absolute; top: 48px; left: 8px; width: 480px; height: 180px; clip-path: inset(0 375px 0 88px);", 38],
      [100, "position: absolute; top: 48px; left: 8px; width: 200px; height: 480px; clip-path: inset(100px 0 363px);", 17],
    ] as const) {
      const html = menuPage({
        headerStyle: `position: relative; height: ${headerHeight}px; overflow: hidden;`,
        panelStyle,
      });
      await withServer(
        () => new Response(html, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
        async (url) => {
          const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
          expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
          expect(report.violations.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
          expect(report.violations[0]?.measured.ancestorSelector).toBe("#hdr");
          expect(Math.abs(Number(report.violations[0]?.measured.clippedByPx) - expectedPx)).toBeLessThanOrEqual(2);
        },
      );
    }
  }, 25_000);
  test(`${browser}: tighter outer clipper is not misattributed to looser inner ancestor with clip-path menu`, async () => {
    const clipMarginInnerHtml = menuPage({
      outerStyle: "position: relative; height: 170px; overflow: hidden;",
      headerStyle: "position: relative; height: 160px; overflow: clip; overflow-clip-margin: 50px;",
      panelStyle: absoluteMenu + " clip-path: inset(0 0 30px);",
    });
    await withServer(
      () => new Response(clipMarginInnerHtml, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
        expect(report.violations[0]?.measured.ancestorSelector).toBe(browser === "webkit" ? "#hdr" : "#outer");
        // WebKit ignores clip-margin so #hdr (160px) clips directly inside #outer (170px) for 10px marginal loss;
        // Chromium/Firefox clip only at #outer (170px) vs the inset(0 0 30px) menu bottom (198px) for 28px loss.
        const expectedPx = browser === "webkit" ? 10 : 28;
        expect(Math.abs(Number(report.violations[0]?.measured.clippedByPx) - expectedPx)).toBeLessThanOrEqual(2);
      },
    );
    const looserInnerHtml = menuPage({
      outerStyle: "position: relative; height: 190px; overflow: hidden;",
      headerStyle: "position: relative; height: 210px; overflow: hidden;",
      panelStyle: absoluteMenu + " clip-path: inset(140px 0 0);",
    });
    await withServer(
      () => new Response(looserInnerHtml, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
        expect(report.violations[0]?.measured.ancestorSelector).toBe("#outer");
        // Lifting #outer (190px) alone restores 20px up to #hdr's own 210px clip boundary.
        expect(Math.abs(Number(report.violations[0]?.measured.clippedByPx) - 20)).toBeLessThanOrEqual(2);
      },
    );
    const clipMarginInsetZeroHtml = menuPage({
      outerStyle: "position: relative; height: 170px; overflow: hidden;",
      headerStyle: "position: relative; height: 160px; overflow: clip; overflow-clip-margin: 50px;",
      panelStyle: absoluteMenu + " clip-path: inset(0);",
    });
    await withServer(
      () => new Response(clipMarginInsetZeroHtml, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
        expect(report.violations[0]?.measured.ancestorSelector).toBe(browser === "webkit" ? "#hdr" : "#outer");
        const expectedPx = browser === "webkit" ? 10 : 40;
        expect(Math.abs(Number(report.violations[0]?.measured.clippedByPx) - expectedPx)).toBeLessThanOrEqual(2);
      },
    );
    const fullyBelowOuterHtml = menuPage({
      outerStyle: "position: relative; height: 170px; overflow: hidden;",
      headerStyle: "position: relative; height: 160px; overflow: clip; overflow-clip-margin: 50px;",
      panelStyle: absoluteMenu + " clip-path: inset(130px 0 0);",
    });
    await withServer(
      () => new Response(fullyBelowOuterHtml, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
        expect(report.violations[0]?.measured.ancestorSelector).toBe(browser === "webkit" ? "#hdr" : "#outer");
        const expectedPx = browser === "webkit" ? 50 : 32;
        expect(Math.abs(Number(report.violations[0]?.measured.clippedByPx) - expectedPx)).toBeLessThanOrEqual(3);
      },
    );
  }, 30_000);
  checkPanel("compound contain: layout paint clips a floating menu", menuPage({
    headerStyle: "position: relative; height: 64px; contain: layout paint;",
    panelStyle: absoluteMenu,
  }), ["ANCESTOR_CLIPPING"], "#hdr");
  checkPanel("content-visibility: auto clips a floating menu", menuPage({
    headerStyle: "position: relative; height: 64px; content-visibility: auto;",
    panelStyle: absoluteMenu,
  }), ["ANCESTOR_CLIPPING"], "#hdr");
  test(`${browser}: non-clipping inner clip-margin delegates attribution to clipping outer ancestor`, async () => {
    const html = menuPage({
      outerStyle: "position: relative; height: 80px; overflow: hidden;",
      headerStyle: "position: relative; height: 100px; overflow: clip; overflow-clip-margin: 160px;",
      panelStyle: absoluteMenu,
    });
    await withServer(
      () => new Response(html, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
        const v = report.violations[0]!;
        expect(v.measured.ancestorSelector).toBe(browser === "webkit" ? "#hdr" : "#outer");
        // Chromium scrolls #outer (overflow:hidden) by 21px to bring the focused first item into view.
        const expectedPx = browser === "webkit" ? 128 : browser === "chromium" ? 127 : 148;
        expect(Math.abs(Number(v.measured.clippedByPx) - expectedPx)).toBeLessThanOrEqual(2);
      },
    );
    const panelBelowInnerHtml = menuPage({
      outerStyle: "position: relative; height: 170px; overflow: clip;",
      headerStyle: "position: relative; height: 160px; overflow: clip; overflow-clip-margin: 50px;",
      panelStyle: "position: absolute; top: 178px; left: 8px; " + menuSize,
    });
    await withServer(
      () => new Response(panelBelowInnerHtml, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
        expect(report.violations[0]?.measured.ancestorSelector).toBe(browser === "webkit" ? "#hdr" : "#outer");
      },
    );
    const singleBelowInnerHtml = menuPage({
      headerStyle: "position: relative; height: 160px; overflow: clip; overflow-clip-margin: 50px;",
      panelStyle: "position: absolute; top: 178px; left: 8px; " + menuSize,
    });
    await withServer(
      () => new Response(singleBelowInnerHtml, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
        expect(report.violations[0]?.measured.ancestorSelector).toBe("#hdr");
        const expectedPx = browser === "webkit" ? 180 : 148;
        expect(Math.abs(Number(report.violations[0]?.measured.clippedByPx) - expectedPx)).toBeLessThanOrEqual(2);
      },
    );
    const transformedOuterHtml = menuPage({
      outerStyle: "position: relative; height: 170px; overflow: clip;",
      headerStyle: "position: relative; height: 160px; overflow: clip; overflow-clip-margin: 220px; transform: translate(0, 0);",
      panelStyle: "position: absolute; top: 178px; left: 8px; " + menuSize,
    });
    await withServer(
      () => new Response(transformedOuterHtml, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
        expect(report.violations[0]?.measured.ancestorSelector).toBe(browser === "webkit" ? "#hdr" : "#outer");
      },
    );
  }, 30_000);
  test(`${browser}: scrolled overflow:hidden ancestor keeps detecting clipping and preserves exact style attribute`, async () => {
    const styleVal = "position:relative;height:100px;overflow:hidden";
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Scrolled Clipping</title>
<style>
  body { margin: 0; color: #111111; background: #ffffff; font-family: sans-serif; }
  button { min-width: 80px; min-height: 44px; color: #111111; background: #ffffff; border: 1px solid #111111; padding: 8px 12px; }
  button:focus-visible { outline: 3px solid #111111; outline-offset: 2px; }
  #menu { position: absolute; top: 748px; left: 8px; width: 200px; height: 180px; background: #ffffff; color: #111111; border: 1px solid #111111; padding: 8px; box-sizing: border-box; z-index: 20; }
  #menu:not([hidden]) { display: flex; flex-direction: column; gap: 8px; }
  #menu[hidden] { display: none; }
</style></head><body>
<header id="hdr" style="${styleVal}">
  <div style="height: 700px;"></div>
  <button id="open" type="button" aria-haspopup="menu" aria-controls="menu" aria-expanded="false">Menu</button>
  <div style="height: 400px;"></div>
  <div id="menu" role="menu" hidden>
    <button role="menuitem" id="i1">One</button>
    <button role="menuitem" id="i2">Two</button>
  </div>
</header>
<script>
  const hdr = document.getElementById("hdr");
  hdr.scrollTop = 700;
  const btn = document.getElementById("open");
  const menu = document.getElementById("menu");
  const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
  btn.addEventListener("click", () => {
    const open = menu.hidden;
    menu.hidden = !open;
    btn.setAttribute("aria-expanded", String(open));
    if (open) items[0].focus();
  });
  menu.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { menu.hidden = true; btn.setAttribute("aria-expanded", "false"); btn.focus(); return; }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const idx = items.indexOf(document.activeElement);
      items[(idx + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus();
    }
  });
</script></body></html>`;
    await withServer(
      () => new Response(html, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
        expect(report.violations[0]?.measured.ancestorSelector).toBe("#hdr");
        expect(Math.abs(Number(report.violations[0]?.measured.clippedByPx) - 128)).toBeLessThanOrEqual(2);
      },
    );
    const instance = await playwright[browser].launch();
    try {
      const page = await instance.newPage({ viewport: { width: 800, height: 600 } });
      await page.setContent(html);
      await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
      await page.click("#open");
      const rawStyleAfter = await page.evaluate(() => {
        window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
        return document.getElementById("hdr")!.getAttribute("style");
      });
      expect(rawStyleAfter).toBe(styleVal);
    } finally {
      await instance.close();
    }
    const clipHtml = html.replace("box-sizing: border-box; z-index: 20;", "box-sizing: border-box; z-index: 20; clip-path: inset(0);");
    await withServer(
      () => new Response(clipHtml, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
        expect(report.violations[0]?.measured.ancestorSelector).toBe("#hdr");
        expect(Math.abs(Number(report.violations[0]?.measured.clippedByPx) - 128)).toBeLessThanOrEqual(2);
      },
    );
    const scaledScrollHtml = clipHtml
      .replace("<body>", '<body><div id="scale-wrap" style="transform: scale(2); transform-origin: top left;">')
      .replace("</header>", "</header></div>");
    await withServer(
      () => new Response(scaledScrollHtml, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
        expect(report.violations[0]?.measured.ancestorSelector).toBe("#hdr");
        expect(Math.abs(Number(report.violations[0]?.measured.clippedByPx) - 256)).toBeLessThanOrEqual(4);
      },
    );
    const transitionStyleVal = styleVal + ";transition:transform .3s";
    const transitionScrollHtml = clipHtml.replace(styleVal, transitionStyleVal);
    await withServer(
      () => new Response(transitionScrollHtml, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
        expect(report.violations[0]?.measured.ancestorSelector).toBe("#hdr");
        expect(Math.abs(Number(report.violations[0]?.measured.clippedByPx) - 128)).toBeLessThanOrEqual(2);
      },
    );
    const transInstance = await playwright[browser].launch();
    try {
      const page = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
      await page.setContent(transitionScrollHtml);
      await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
      await page.click("#open");
      const afterProbe = await page.evaluate(() => {
        const hdr = document.getElementById("hdr")!;
        const menu = document.getElementById("menu")!;
        const beforeTop = Math.round(menu.getBoundingClientRect().top);
        const scrollBefore = hdr.scrollTop;
        const r1 = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
        const midTop = Math.round(menu.getBoundingClientRect().top);
        const anims = hdr.getAnimations().length;
        const styleAfter = hdr.getAttribute("style");
        const scrollAfter = hdr.scrollTop;
        const r2 = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
        return {
          beforeTop,
          midTop,
          anims,
          styleAfter,
          scrollBefore,
          scrollAfter,
          c1: r1.findings.map((f: { code: string }) => f.code),
          c2: r2.findings.map((f: { code: string }) => f.code),
        };
      });
      expect(afterProbe.midTop).toBe(afterProbe.beforeTop);
      expect(afterProbe.anims).toBe(0);
      expect(afterProbe.styleAfter).toBe(transitionStyleVal);
      expect(afterProbe.scrollAfter).toBe(afterProbe.scrollBefore);
      expect(afterProbe.c1).toEqual(["ANCESTOR_CLIPPING"]);
      expect(afterProbe.c2).toEqual(["ANCESTOR_CLIPPING"]);

      const opacityStyleVal = styleVal + ";transition:opacity 10s;opacity:1";
      const opacityScrollHtml = clipHtml.replace(styleVal, opacityStyleVal);
      const opPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
      await opPage.setContent(opacityScrollHtml);
      await opPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
      await opPage.click("#open");
      const opacityRes = await opPage.evaluate(() => {
        const hdr = document.getElementById("hdr")!;
        void getComputedStyle(hdr).opacity;
        hdr.style.opacity = "0.6";
        void getComputedStyle(hdr).opacity;
        const animsBefore = hdr.getAnimations().length;
        const r = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
        const animsAfter = hdr.getAnimations().length;
        const opAfter = parseFloat(getComputedStyle(hdr).opacity);
        return { animsBefore, animsAfter, opAfter, codes: r.findings.map((f: { code: string }) => f.code) };
      });
      expect(opacityRes.animsBefore).toBe(1);
      expect(opacityRes.animsAfter).toBe(1);
      expect(opacityRes.opAfter).toBeGreaterThan(0.8);
      expect(opacityRes.codes).toEqual(["ANCESTOR_CLIPPING"]);

      const activeTransStyleVal = styleVal + ";transition:transform 10s linear;transform:translateX(0px)";
      const activeTransScrollHtml = clipHtml.replace(styleVal, activeTransStyleVal);
      const transPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
      await transPage.setContent(activeTransScrollHtml);
      await transPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
      await transPage.click("#open");
      const activeTransRes = await transPage.evaluate(async () => {
        const hdr = document.getElementById("hdr")!;
        const menu = document.getElementById("menu")!;
        const events: string[] = [];
        for (const ev of ["transitionrun", "transitionstart", "transitioncancel", "transitionend"]) {
          hdr.addEventListener(ev, () => events.push(ev));
        }
        void getComputedStyle(hdr).transform;
        hdr.style.transform = "translateX(100px)";
        void getComputedStyle(hdr).transform;
        await new Promise((resolve) => setTimeout(resolve, 100));
        events.length = 0;
        const xBefore = menu.getBoundingClientRect().left;
        const animBefore = hdr.getAnimations().find((a) => (a as CSSTransition).transitionProperty === "transform");
        const timeBefore = Number(animBefore?.currentTime ?? 0);
        const r = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
        const xAfter = menu.getBoundingClientRect().left;
        const animAfter = hdr.getAnimations().find((a) => (a as CSSTransition).transitionProperty === "transform");
        const timeAfter = Number(animAfter?.currentTime ?? 0);
        await new Promise((resolve) => setTimeout(resolve, 100));
        const animLater = hdr.getAnimations().find((a) => (a as CSSTransition).transitionProperty === "transform");
        return {
          xBefore,
          xAfter,
          hasBefore: Boolean(animBefore),
          sameAfter: animBefore === animAfter,
          sameLater: animBefore === animLater,
          stateBefore: animBefore?.playState ?? null,
          stateAfter: animAfter?.playState ?? null,
          stateLater: animLater?.playState ?? null,
          timeBefore,
          timeAfter,
          events,
          codes: r.findings.map((f: { code: string }) => f.code),
        };
      });
      expect(activeTransRes.hasBefore).toBe(true);
      expect(activeTransRes.sameAfter).toBe(true);
      expect(activeTransRes.sameLater).toBe(true);
      expect(activeTransRes.stateBefore).toBe("running");
      expect(activeTransRes.stateAfter).toBe("running");
      expect(activeTransRes.stateLater).toBe("running");
      expect(activeTransRes.timeBefore).toBeGreaterThan(20);
      expect(activeTransRes.timeAfter).toBeGreaterThanOrEqual(activeTransRes.timeBefore);
      expect(activeTransRes.events).toEqual([]);
      expect(Math.abs(activeTransRes.xAfter - activeTransRes.xBefore)).toBeLessThan(15);
      expect(activeTransRes.codes).toEqual(["ANCESTOR_CLIPPING"]);

      const importantTransHtml = clipHtml.replace(
        "</style>",
        "#hdr { transform: translateZ(0) !important; transition: transform .3s; }\n</style>",
      );
      const impPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
      await impPage.setContent(importantTransHtml);
      await impPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
      await impPage.click("#open");
      const impRes = await impPage.evaluate(async () => {
        const hdr = document.getElementById("hdr")!;
        const menu = document.getElementById("menu")!;
        const events: string[] = [];
        for (const ev of ["transitionrun", "transitionstart", "transitioncancel", "transitionend"]) {
          hdr.addEventListener(ev, () => events.push(ev));
        }
        const topBefore = Math.round(menu.getBoundingClientRect().top);
        const r1 = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
        const topAfter1 = Math.round(menu.getBoundingClientRect().top);
        const r2 = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
        const topAfter2 = Math.round(menu.getBoundingClientRect().top);
        await new Promise((resolve) => setTimeout(resolve, 60));
        const clip1 = r1.findings.find((f: { code: string }) => f.code === "ANCESTOR_CLIPPING");
        const clip2 = r2.findings.find((f: { code: string }) => f.code === "ANCESTOR_CLIPPING");
        return {
          topBefore,
          topAfter1,
          topAfter2,
          events,
          codes1: r1.findings.map((f: { code: string }) => f.code),
          codes2: r2.findings.map((f: { code: string }) => f.code),
          ancestor1: clip1?.measured?.ancestorSelector ?? null,
          px1: Number(clip1?.measured?.clippedByPx ?? 0),
          ancestor2: clip2?.measured?.ancestorSelector ?? null,
          px2: Number(clip2?.measured?.clippedByPx ?? 0),
        };
      });
      expect(impRes.topAfter1).toBe(impRes.topBefore);
      expect(impRes.topAfter2).toBe(impRes.topBefore);
      expect(impRes.events).toEqual([]);
      expect(impRes.codes1).toEqual(["ANCESTOR_CLIPPING"]);
      expect(impRes.codes2).toEqual(["ANCESTOR_CLIPPING"]);
      expect(impRes.ancestor1).toBe("#hdr");
      expect(impRes.ancestor2).toBe("#hdr");
      expect(Math.abs(impRes.px1 - 128)).toBeLessThanOrEqual(2);
      expect(Math.abs(impRes.px2 - 128)).toBeLessThanOrEqual(2);

      const activeImpHtml = clipHtml.replace(
        "</style>",
        "#hdr { transform: translateX(0px) !important; transition: transform 5s linear; }\n</style>",
      );
      const activeImpPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
      await activeImpPage.setContent(activeImpHtml);
      await activeImpPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
      await activeImpPage.click("#open");
      const activeImpRes = await activeImpPage.evaluate(async () => {
        const hdr = document.getElementById("hdr")!;
        const events: string[] = [];
        for (const ev of ["transitionrun", "transitionstart", "transitioncancel", "transitionend"]) {
          hdr.addEventListener(ev, () => events.push(ev));
        }
        void getComputedStyle(hdr).transform;
        hdr.style.setProperty("transform", "translateX(70px)", "important");
        void getComputedStyle(hdr).transform;
        await new Promise((resolve) => setTimeout(resolve, 120));
        events.length = 0;
        const a0 = hdr.getAnimations().find((a) => (a as CSSTransition).transitionProperty === "transform");
        const t0 = Number(a0?.currentTime ?? 0);
        const r1 = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
        const r2 = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
        const a1 = hdr.getAnimations().find((a) => (a as CSSTransition).transitionProperty === "transform");
        const t1 = Number(a1?.currentTime ?? 0);
        const clip1 = r1.findings.find((f: { code: string }) => f.code === "ANCESTOR_CLIPPING");
        const clip2 = r2.findings.find((f: { code: string }) => f.code === "ANCESTOR_CLIPPING");
        return {
          hasBefore: Boolean(a0),
          same: a0 === a1,
          state: a1?.playState ?? null,
          t0,
          t1,
          events,
          codes1: r1.findings.map((f: { code: string }) => f.code),
          codes2: r2.findings.map((f: { code: string }) => f.code),
          px1: Number(clip1?.measured?.clippedByPx ?? 0),
          px2: Number(clip2?.measured?.clippedByPx ?? 0),
        };
      });
      expect(activeImpRes.hasBefore).toBe(true);
      expect(activeImpRes.same).toBe(true);
      expect(activeImpRes.state).toBe("running");
      expect(activeImpRes.t0).toBeGreaterThan(20);
      expect(activeImpRes.t1).toBeGreaterThanOrEqual(activeImpRes.t0);
      expect(activeImpRes.events).toEqual([]);
      expect(activeImpRes.codes1).toEqual(["ANCESTOR_CLIPPING"]);
      expect(activeImpRes.codes2).toEqual(["ANCESTOR_CLIPPING"]);
      expect(Math.abs(activeImpRes.px1 - 128)).toBeLessThanOrEqual(2);
      expect(Math.abs(activeImpRes.px2 - 128)).toBeLessThanOrEqual(2);

      for (const [label, extraCss, expectedPx] of [
        [
          "outer-scale-active-important-transform",
          "#outer { transform: scale(.85); } #hdr { transform: translateX(0px) !important; transition: transform 5s linear; }",
          109,
        ],
        [
          "important-translate-plus-active-important-transform",
          "#hdr { transform: translateX(0px) !important; translate: 0px !important; transition: transform 5s linear; }",
          128,
        ],
      ] as const) {
        const scaledImpHtml = clipHtml
          .replace("</style>", extraCss + "\n</style>")
          .replace("<body>", '<body><div id="outer">')
          .replace("</header>", "</header></div>");
        const sPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
        await sPage.setContent(scaledImpHtml);
        await sPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
        await sPage.click("#open");
        const sRes = await sPage.evaluate(async () => {
          const hdr = document.getElementById("hdr")!;
          const events: string[] = [];
          for (const ev of ["transitionrun", "transitionstart", "transitioncancel", "transitionend"]) {
            hdr.addEventListener(ev, () => events.push(ev));
          }
          void getComputedStyle(hdr).transform;
          hdr.style.setProperty("transform", "translateX(70px)", "important");
          void getComputedStyle(hdr).transform;
          await new Promise((resolve) => setTimeout(resolve, 140));
          events.length = 0;
          const a0 = hdr.getAnimations().find((a) => (a as CSSTransition).transitionProperty === "transform");
          const t0 = Number(a0?.currentTime ?? 0);
          const r = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 40))));
          const a1 = hdr.getAnimations().find((a) => (a as CSSTransition).transitionProperty === "transform");
          const t1 = Number(a1?.currentTime ?? 0);
          const clip = r.findings.find((f: { code: string }) => f.code === "ANCESTOR_CLIPPING");
          return {
            hasBefore: Boolean(a0),
            same: a0 === a1,
            state: a1?.playState ?? null,
            t0,
            t1,
            events,
            codes: r.findings.map((f: { code: string }) => f.code),
            px: Number(clip?.measured?.clippedByPx ?? 0),
          };
        });
        expect(sRes.hasBefore, label).toBe(true);
        expect(sRes.same, label).toBe(true);
        expect(sRes.state, label).toBe("running");
        expect(sRes.t0, label).toBeGreaterThan(20);
        expect(sRes.t1, label).toBeGreaterThanOrEqual(sRes.t0);
        expect(sRes.events, label).toEqual([]);
        expect(sRes.codes, label).toEqual(["ANCESTOR_CLIPPING"]);
        expect(Math.abs(sRes.px - expectedPx), label).toBeLessThanOrEqual(2);
      }

      const pausedTranslateHtml = clipHtml.replace(
        "</style>",
        "#hdr { transform: translateX(0) !important; translate: 0px !important; transition: translate 5s linear; }\n</style>",
      );
      const ptPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
      await ptPage.setContent(pausedTranslateHtml);
      await ptPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
      await ptPage.click("#open");
      const ptRes = await ptPage.evaluate(async () => {
        const hdr = document.getElementById("hdr")!;
        const events: string[] = [];
        for (const ev of ["transitionrun", "transitionstart", "transitioncancel", "transitionend"]) {
          hdr.addEventListener(ev, () => events.push(ev));
        }
        void getComputedStyle(hdr).translate;
        hdr.style.setProperty("translate", "70px", "important");
        void getComputedStyle(hdr).translate;
        await new Promise((resolve) => setTimeout(resolve, 100));
        const a0 = hdr.getAnimations().find((a) => (a as CSSTransition).transitionProperty === "translate");
        a0?.pause();
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        events.length = 0;
        const scrollTopBefore = hdr.scrollTop;
        const r = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 40))));
        const a1 = hdr.getAnimations().find((a) => (a as CSSTransition).transitionProperty === "translate");
        const clip = r.findings.find((f: { code: string }) => f.code === "ANCESTOR_CLIPPING");
        return {
          hasBefore: Boolean(a0),
          same: a0 === a1,
          state: a1?.playState ?? null,
          events,
          scrollTopBefore,
          scrollTopAfter: hdr.scrollTop,
          codes: r.findings.map((f: { code: string }) => f.code),
          px: Number(clip?.measured?.clippedByPx ?? 0),
        };
      });
      expect(ptRes.hasBefore).toBe(true);
      expect(ptRes.same).toBe(true);
      expect(ptRes.state).toBe("paused");
      expect(ptRes.events).toEqual([]);
      expect(ptRes.scrollTopAfter).toBe(ptRes.scrollTopBefore);
      expect(ptRes.codes).toEqual(["ANCESTOR_CLIPPING"]);
      expect(Math.abs(ptRes.px - 128)).toBeLessThanOrEqual(2);

      const peDiscreteHtml = `<!doctype html><html><head><style>
        body { margin: 0; }
        #hdr { position: relative; height: 120px; overflow: hidden; }
        #menu { position: absolute; top: 48px; left: 8px; width: 200px; height: 180px; clip-path: inset(0); pointer-events: none; transition: pointer-events 15ms allow-discrete; background: #fff; }
        #menu span, #menu svg { transition: pointer-events 50ms allow-discrete; }
        #menu button { pointer-events: auto; }
      </style></head><body>
        <header id="hdr">
          <button id="open" aria-expanded="true" aria-controls="menu">Menu</button>
          <div id="menu" role="menu" style="color:#111"><span id="child">abc</span><svg id="icon" width="12" height="12"></svg><button role="menuitem">One</button></div>
        </header>
      </body></html>`;
      const pePage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
      await pePage.setContent(peDiscreteHtml);
      await pePage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
      const peRes = await pePage.evaluate(async () => {
        const menu = document.getElementById("menu")!;
        const child = document.getElementById("child")!;
        const icon = document.getElementById("icon")!;
        const menuEvents: string[] = [];
        const childEvents: string[] = [];
        const svgEvents: string[] = [];
        for (const ev of ["transitionrun", "transitionstart", "transitioncancel", "transitionend"]) {
          menu.addEventListener(ev, (e) => { if (e.target === menu) menuEvents.push(ev); });
          child.addEventListener(ev, (e) => { if (e.target === child) childEvents.push(ev); });
          icon.addEventListener(ev, (e) => { if (e.target === icon) svgEvents.push(ev); });
        }
        const r = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
        await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 40)));
        const clip = r.findings.find((f: { code: string }) => f.code === "ANCESTOR_CLIPPING");
        return {
          styleAfter: menu.getAttribute("style"),
          childHadStyleAfter: child.hasAttribute("style"),
          menuEvents,
          childEvents,
          svgEvents,
          codes: r.findings.map((f: { code: string }) => f.code),
          px: Number(clip?.measured?.clippedByPx ?? 0),
        };
      });
      expect(peRes.styleAfter).toBe("color:#111");
      expect(peRes.childHadStyleAfter).toBe(false);
      expect(peRes.menuEvents).toEqual([]);
      expect(peRes.childEvents).toEqual([]);
      expect(peRes.svgEvents).toEqual([]);
      expect(peRes.codes).toEqual(["ANCESTOR_CLIPPING"]);
      expect(Math.abs(peRes.px - 108)).toBeLessThanOrEqual(2);

      for (const [label, shouldPause] of [
        ["active-overflow-transition-running", false],
        ["active-overflow-transition-paused", true],
      ] as const) {
        const ovTransHtml = `<!doctype html><html><head><style>
          body { margin: 0; }
          #hdr { position: relative; width: 500px; height: 120px; overflow: hidden; transition: overflow 5s linear allow-discrete; }
          #menu { position: absolute; left: 80px; top: 48px; width: 200px; height: 180px; clip-path: inset(0); background: #fff; }
        </style></head><body>
          <header id="hdr">
            <button id="open" aria-expanded="true" aria-controls="menu" aria-haspopup="menu">Menu</button>
            <div id="menu" role="menu"><button role="menuitem">One</button></div>
          </header>
        </body></html>`;
        const ovPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
        await ovPage.setContent(ovTransHtml);
        await ovPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
        const ovRes = await ovPage.evaluate(async (pause) => {
          const hdr = document.getElementById("hdr")!;
          const menu = document.getElementById("menu")!;
          const events: string[] = [];
          for (const ev of ["transitionrun", "transitionstart", "transitioncancel", "transitionend"]) {
            hdr.addEventListener(ev, () => events.push(ev));
          }
          void getComputedStyle(hdr).overflowY;
          hdr.style.overflow = "visible";
          void getComputedStyle(hdr).overflowY;
          await new Promise((resolve) => setTimeout(resolve, 80));
          const a0 = hdr.getAnimations().find((a) => (a as CSSTransition).transitionProperty === "overflow-y");
          if (pause) a0?.pause();
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          events.length = 0;
          const ovBefore = getComputedStyle(hdr).overflowY;
          const hitBefore = document.elementsFromPoint(160, 180).includes(menu);
          const r = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
          const ovAfter = getComputedStyle(hdr).overflowY;
          const hitAfter = document.elementsFromPoint(160, 180).includes(menu);
          await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 40)));
          const a1 = hdr.getAnimations().find((a) => (a as CSSTransition).transitionProperty === "overflow-y");
          const clip = r.findings.find((f: { code: string }) => f.code === "ANCESTOR_CLIPPING");
          return {
            hasBefore: Boolean(a0),
            same: a0 === a1,
            state: a1?.playState ?? null,
            ovBefore,
            ovAfter,
            hitBefore,
            hitAfter,
            events,
            codes: r.findings.map((f: { code: string }) => f.code).filter((c: string) => c === "ANCESTOR_CLIPPING" || c === "OVERLAY_OCCLUDED"),
            ancestor: clip?.measured?.ancestorSelector ?? null,
            px: Number(clip?.measured?.clippedByPx ?? 0),
          };
        }, shouldPause);
        expect(ovRes.hasBefore, label).toBe(true);
        expect(ovRes.same, label).toBe(true);
        expect(ovRes.state, label).toBe(shouldPause ? "paused" : "running");
        expect(ovRes.ovBefore, label).toBe("hidden");
        expect(ovRes.ovAfter, label).toBe("hidden");
        expect(ovRes.hitBefore, label).toBe(false);
        expect(ovRes.hitAfter, label).toBe(false);
        expect(ovRes.events, label).toEqual([]);
        expect(ovRes.codes, label).toEqual(["ANCESTOR_CLIPPING"]);
        expect(ovRes.ancestor, label).toBe("#hdr");
        expect(Math.abs(ovRes.px - 108), label).toBeLessThanOrEqual(2);
      }

      for (const [label, extraHdrCss, transDecl, seekMs, shouldPause] of [
        ["important-overflow-visible-to-hidden-running", "", "overflow 5s linear allow-discrete", 3750, false],
        ["important-overflow-visible-to-hidden-paused", "", "overflow 5s linear allow-discrete", 3750, true],
        ["important-overflow-with-contain-paint-running", "contain: paint;", "overflow 5s linear allow-discrete", 3750, false],
        ["important-overflow-with-contain-paint-paused", "contain: paint;", "overflow 5s linear allow-discrete", 3750, true],
        ["important-overflow-negative-delay-running", "", "overflow 5s linear -3s allow-discrete", 750, false],
        ["important-overflow-negative-delay-paused", "", "overflow 5s linear -3s allow-discrete", 750, true],
      ] as const) {
        const revOvHtml = `<!doctype html><html><head><style>
          body { margin: 0; }
          #hdr { position: relative; width: 500px; height: 120px; overflow: visible; ${extraHdrCss} transition: ${transDecl}; }
          #hdr.next { overflow: hidden !important; }
          #menu { position: absolute; left: 80px; top: 48px; width: 200px; height: 180px; clip-path: inset(0); background: #fff; }
        </style></head><body>
          <header id="hdr">
            <button id="open" aria-expanded="true" aria-controls="menu" aria-haspopup="menu">Menu</button>
            <div id="menu" role="menu"><button role="menuitem">One</button></div>
          </header>
        </body></html>`;
        const rPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
        await rPage.setContent(revOvHtml);
        await rPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
        const revRes = await rPage.evaluate(async ([seek, pause]) => {
          const hdr = document.getElementById("hdr")!;
          const menu = document.getElementById("menu")!;
          const events: string[] = [];
          for (const ev of ["transitionrun", "transitionstart", "transitioncancel", "transitionend"]) {
            hdr.addEventListener(ev, () => events.push(ev));
          }
          void getComputedStyle(hdr).overflowY;
          hdr.classList.add("next");
          void getComputedStyle(hdr).overflowY;
          const anims = hdr.getAnimations().filter((a) => (a as CSSTransition).transitionProperty === "overflow-x" || (a as CSSTransition).transitionProperty === "overflow-y");
          for (const a of anims) {
            a.currentTime = seek;
            if (pause) a.pause();
          }
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          events.length = 0;
          const a0 = hdr.getAnimations().find((a) => (a as CSSTransition).transitionProperty === "overflow-y");
          const ovBefore = getComputedStyle(hdr).overflowY;
          const hitBefore = document.elementsFromPoint(160, 180).includes(menu);
          const r = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
          const ovAfter = getComputedStyle(hdr).overflowY;
          const hitAfter = document.elementsFromPoint(160, 180).includes(menu);
          await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 40)));
          const a1 = hdr.getAnimations().find((a) => (a as CSSTransition).transitionProperty === "overflow-y");
          const clip = r.findings.find((f: { code: string }) => f.code === "ANCESTOR_CLIPPING");
          return {
            hasBefore: Boolean(a0),
            same: a0 === a1,
            state: a1?.playState ?? null,
            ovBefore,
            ovAfter,
            hitBefore,
            hitAfter,
            events,
            codes: r.findings.map((f: { code: string }) => f.code).filter((c: string) => c === "ANCESTOR_CLIPPING" || c === "OVERLAY_OCCLUDED"),
            ancestor: clip?.measured?.ancestorSelector ?? null,
            px: Number(clip?.measured?.clippedByPx ?? 0),
          };
        }, [seekMs, shouldPause] as const);
        expect(revRes.hasBefore, label).toBe(true);
        expect(revRes.same, label).toBe(true);
        expect(revRes.state, label).toBe(shouldPause ? "paused" : "running");
        expect(revRes.ovBefore, label).toBe("hidden");
        expect(revRes.ovAfter, label).toBe("hidden");
        expect(revRes.hitBefore, label).toBe(false);
        expect(revRes.hitAfter, label).toBe(false);
        expect(revRes.events, label).toEqual([]);
        expect(revRes.codes, label).toEqual(["ANCESTOR_CLIPPING"]);
        expect(revRes.ancestor, label).toBe("#hdr");
        expect(Math.abs(revRes.px - 108), label).toBeLessThanOrEqual(2);
      }

      for (const [label, transDecl, seekMs, shouldPause] of [
        ["important-pe-auto-to-none-running", "pointer-events 5s linear allow-discrete", 3750, false],
        ["important-pe-auto-to-none-paused", "pointer-events 5s linear allow-discrete", 3750, true],
        ["important-pe-negative-delay-paused", "pointer-events 5s linear -3s allow-discrete", 750, true],
      ] as const) {
        const revPeHtml = `<!doctype html><html><head><style>
          body { margin: 0; }
          #hdr { position: relative; width: 500px; height: 120px; overflow: hidden; }
          #menu { position: absolute; left: 80px; top: 48px; width: 200px; height: 180px; clip-path: inset(0); pointer-events: auto; transition: ${transDecl}; background: #fff; }
          #menu.next { pointer-events: none !important; }
          #menu button { pointer-events: auto; }
        </style></head><body>
          <header id="hdr">
            <button id="open" aria-expanded="true" aria-controls="menu" aria-haspopup="menu">Menu</button>
            <div id="menu" role="menu"><button role="menuitem">One</button></div>
          </header>
        </body></html>`;
        const rpPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
        await rpPage.setContent(revPeHtml);
        await rpPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
        const rpRes = await rpPage.evaluate(async ([seek, pause]) => {
          const menu = document.getElementById("menu")!;
          const events: string[] = [];
          for (const ev of ["transitionrun", "transitionstart", "transitioncancel", "transitionend"]) {
            menu.addEventListener(ev, (e) => { if (e.target === menu) events.push(ev); });
          }
          void getComputedStyle(menu).pointerEvents;
          menu.classList.add("next");
          void getComputedStyle(menu).pointerEvents;
          const a0 = menu.getAnimations().find((a) => (a as CSSTransition).transitionProperty === "pointer-events");
          if (a0) {
            a0.currentTime = seek;
            if (pause) a0.pause();
          }
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          events.length = 0;
          const r = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
          await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 40)));
          const a1 = menu.getAnimations().find((a) => (a as CSSTransition).transitionProperty === "pointer-events");
          const clip = r.findings.find((f: { code: string }) => f.code === "ANCESTOR_CLIPPING");
          return {
            hasBefore: Boolean(a0),
            same: a0 === a1,
            state: a1?.playState ?? null,
            peAfter: getComputedStyle(menu).pointerEvents,
            events,
            codes: r.findings.map((f: { code: string }) => f.code).filter((c: string) => c === "ANCESTOR_CLIPPING" || c === "OVERLAY_OCCLUDED"),
            px: Number(clip?.measured?.clippedByPx ?? 0),
          };
        }, [seekMs, shouldPause] as const);
        expect(rpRes.hasBefore, label).toBe(true);
        expect(rpRes.same, label).toBe(true);
        expect(rpRes.state, label).toBe(shouldPause ? "paused" : "running");
        expect(rpRes.peAfter, label).toBe("none");
        expect(rpRes.events, label).toEqual([]);
        expect(rpRes.codes, label).toEqual(["ANCESTOR_CLIPPING"]);
        expect(Math.abs(rpRes.px - 108), label).toBeLessThanOrEqual(2);
      }

      const svgOnlyDiscreteHtml = `<!doctype html><html><head><style>
        body { margin: 0; }
        #hdr { position: relative; width: 500px; height: 120px; overflow: hidden; }
        #menu { position: absolute; left: 80px; top: 48px; width: 200px; height: 180px; pointer-events: none; background: #fff; }
        #menu button { pointer-events: auto; }
        #menu svg { transition: pointer-events .3s linear allow-discrete; }
      </style></head><body>
        <header id="hdr">
          <button id="open" aria-expanded="true" aria-controls="menu" aria-haspopup="menu">Menu</button>
          <div id="menu" role="menu"><svg id="icon" width="12" height="12"></svg><button role="menuitem">One</button></div>
        </header>
      </body></html>`;
      const svgPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
      await svgPage.setContent(svgOnlyDiscreteHtml);
      await svgPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
      const svgRes = await svgPage.evaluate(async () => {
        const icon = document.getElementById("icon")!;
        const svgEvents: string[] = [];
        for (const ev of ["transitionrun", "transitionstart", "transitioncancel", "transitionend"]) {
          icon.addEventListener(ev, () => svgEvents.push(ev));
        }
        const r = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
        await new Promise((resolve) => setTimeout(resolve, 360));
        const clip = r.findings.find((f: { code: string }) => f.code === "ANCESTOR_CLIPPING");
        return {
          svgEvents,
          codes: r.findings.map((f: { code: string }) => f.code).filter((c: string) => c === "ANCESTOR_CLIPPING" || c === "OVERLAY_OCCLUDED"),
          px: Number(clip?.measured?.clippedByPx ?? 0),
        };
      });
      expect(svgRes.svgEvents).toEqual([]);
      expect(svgRes.codes).toEqual(["ANCESTOR_CLIPPING"]);
      expect(Math.abs(svgRes.px - 108)).toBeLessThanOrEqual(2);

      const peRunningHtml = peDiscreteHtml.replace("transition: pointer-events 15ms allow-discrete;", "transition: pointer-events 1s linear allow-discrete;");
      const peRunPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
      await peRunPage.setContent(peRunningHtml);
      await peRunPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
      const peRunRes = await peRunPage.evaluate(async () => {
        const menu = document.getElementById("menu")!;
        const events: string[] = [];
        for (const ev of ["transitionrun", "transitionstart", "transitioncancel", "transitionend"]) {
          menu.addEventListener(ev, (e) => { if (e.target === menu) events.push(ev); });
        }
        void getComputedStyle(menu).pointerEvents;
        menu.style.pointerEvents = "auto";
        void getComputedStyle(menu).pointerEvents;
        await new Promise((resolve) => setTimeout(resolve, 80));
        events.length = 0;
        const a0 = menu.getAnimations().find((a) => (a as CSSTransition).transitionProperty === "pointer-events");
        const r = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
        await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 40)));
        const a1 = menu.getAnimations().find((a) => (a as CSSTransition).transitionProperty === "pointer-events");
        const clip = r.findings.find((f: { code: string }) => f.code === "ANCESTOR_CLIPPING");
        return {
          hasBefore: Boolean(a0),
          same: a0 === a1,
          state: a1?.playState ?? null,
          events,
          codes: r.findings.map((f: { code: string }) => f.code),
          px: Number(clip?.measured?.clippedByPx ?? 0),
        };
      });
      expect(peRunRes.hasBefore).toBe(true);
      expect(peRunRes.same).toBe(true);
      expect(peRunRes.state).toBe("running");
      expect(peRunRes.events).toEqual([]);
      expect(peRunRes.codes.filter((c: string) => c === "ANCESTOR_CLIPPING" || c === "OVERLAY_OCCLUDED")).toEqual(["ANCESTOR_CLIPPING"]);
      expect(Math.abs(peRunRes.px - 108)).toBeLessThanOrEqual(2);

      for (const [label, transCss] of [
        ["allow-discrete-overflow", "transition: overflow .3s allow-discrete;"],
        ["allow-discrete-all", "transition: all .3s allow-discrete;"],
        ["no-inline-style-attr", ""],
      ] as const) {
        const cleanStyleHtml = `<!doctype html><html><head><style>
          body { margin: 0; }
          #hdr { position: relative; height: 120px; overflow: hidden; ${transCss} }
          #menu { position: absolute; top: 48px; left: 8px; width: 200px; height: 180px; clip-path: inset(0); background: #fff; }
        </style></head><body>
          <header id="hdr">
            <button id="open" aria-expanded="true" aria-controls="menu">Menu</button>
            <div id="menu" role="menu"><button role="menuitem">One</button></div>
          </header>
        </body></html>`;
        const dPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
        await dPage.setContent(cleanStyleHtml);
        await dPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
        const dRes = await dPage.evaluate(async () => {
          const hdr = document.getElementById("hdr")!;
          const events: string[] = [];
          for (const ev of ["transitionrun", "transitionstart", "transitioncancel", "transitionend"]) {
            hdr.addEventListener(ev, () => events.push(ev));
          }
          const hadBefore = hdr.hasAttribute("style");
          const attrBefore = hdr.getAttribute("style");
          const r = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
          await new Promise((resolve) => setTimeout(resolve, 40));
          const clip = r.findings.find((f: { code: string }) => f.code === "ANCESTOR_CLIPPING");
          return {
            hadBefore,
            attrBefore,
            hadAfter: hdr.hasAttribute("style"),
            attrAfter: hdr.getAttribute("style"),
            events,
            codes: r.findings.map((f: { code: string }) => f.code),
            px: Number(clip?.measured?.clippedByPx ?? 0),
          };
        });
        expect(dRes.hadBefore, label).toBe(false);
        expect(dRes.attrBefore, label).toBeNull();
        expect(dRes.hadAfter, label).toBe(false);
        expect(dRes.attrAfter, label).toBeNull();
        expect(dRes.events, label).toEqual([]);
        expect(dRes.codes, label).toEqual(["ANCESTOR_CLIPPING"]);
        expect(Math.abs(dRes.px - 108), label).toBeLessThanOrEqual(2);
      }

      // v23 HIGH 1: step-start pointer-events transition on an unoccluded menu must not FP OVERLAY_OCCLUDED
      for (const [label, shouldPause] of [
        ["pe-step-start-paused", true],
        ["pe-step-start-running", false],
      ] as const) {
        const peStepHtml = `<!doctype html><html><head><style>
          body { margin: 0; background: #fff; color: #111; }
          #hdr { position: relative; width: 500px; height: 280px; overflow: visible; }
          #menu { position: absolute; left: 80px; top: 48px; width: 200px; height: 180px; pointer-events: auto; transition: pointer-events 5s step-start allow-discrete; background: #fff; }
          #menu.next { pointer-events: none !important; }
          #menu button { pointer-events: auto; }
        </style></head><body>
          <header id="hdr">
            <button id="open" aria-expanded="true" aria-controls="menu" aria-haspopup="menu">Menu</button>
            <div id="menu" role="menu"><button role="menuitem">One</button></div>
          </header>
        </body></html>`;
        const psPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
        await psPage.setContent(peStepHtml);
        await psPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
        const psRes = await psPage.evaluate(async (pause) => {
          const menu = document.getElementById("menu")!;
          const events: string[] = [];
          const muts: string[] = [];
          const mo = new MutationObserver((list) => { for (const m of list) muts.push(m.attributeName || m.type); });
          mo.observe(menu, { attributes: true, attributeFilter: ["style"] });
          for (const ev of ["transitionrun", "transitionstart", "transitioncancel", "transitionend"]) {
            menu.addEventListener(ev, (e) => { if (e.target === menu) events.push(ev); });
          }
          void getComputedStyle(menu).pointerEvents;
          menu.classList.add("next");
          void getComputedStyle(menu).pointerEvents;
          const a0 = menu.getAnimations().find((a) => (a as CSSTransition).transitionProperty === "pointer-events");
          const origEasing = a0?.effect && "getTiming" in a0.effect ? a0.effect.getTiming().easing : null;
          if (a0) {
            a0.currentTime = 3750;
            if (pause) a0.pause();
          }
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          events.length = 0;
          muts.length = 0;
          const r = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
          await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 40)));
          for (const m of mo.takeRecords()) muts.push(m.attributeName || m.type);
          mo.disconnect();
          const a1 = menu.getAnimations().find((a) => (a as CSSTransition).transitionProperty === "pointer-events");
          const afterEasing = a1?.effect && "getTiming" in a1.effect ? a1.effect.getTiming().easing : null;
          return {
            hasBefore: Boolean(a0),
            same: a0 === a1,
            state: a1?.playState ?? null,
            origEasing,
            afterEasing,
            peAfter: getComputedStyle(menu).pointerEvents,
            events,
            muts,
            codes: r.findings.map((f: { code: string }) => f.code).filter((c: string) => c === "ANCESTOR_CLIPPING" || c === "OVERLAY_OCCLUDED"),
          };
        }, shouldPause);
        expect(psRes.hasBefore, label).toBe(true);
        expect(psRes.same, label).toBe(true);
        expect(psRes.state, label).toBe(shouldPause ? "paused" : "running");
        expect(psRes.afterEasing, label).toBe(psRes.origEasing);
        expect(psRes.peAfter, label).toBe("none");
        expect(psRes.events, label).toEqual([]);
        expect(psRes.muts, label).toEqual([]);
        expect(psRes.codes, label).toEqual([]);
      }

      // v23 HIGH 2, 3, 4: single-axis overflow transition, step-start overflow transition,
      // contain:paint with #hdr[style] opacity transition & MutationObserver, and contain:paint + content-visibility:auto (normal & !important)
      for (const [label, hdrBaseCss, hdrNextCss, shouldPause] of [
        ["single-axis-oy-running", "overflow-x: clip; overflow-y: visible; transition: overflow-y 5s linear allow-discrete;", "overflow-y: hidden !important;", false],
        ["single-axis-oy-paused", "overflow-x: clip; overflow-y: visible; transition: overflow-y 5s linear allow-discrete;", "overflow-y: hidden !important;", true],
        ["overflow-step-start-running", "overflow: visible; transition: overflow 5s step-start allow-discrete;", "overflow: hidden !important;", false],
        ["overflow-step-start-paused", "overflow: visible; transition: overflow 5s step-start allow-discrete;", "overflow: hidden !important;", true],
        ["contain-paint-attr-observer-paused", "contain: paint; overflow: visible; transition: overflow 5s linear allow-discrete, opacity 1s;", "overflow: hidden !important;", true],
        ["contain-paint-cv-auto-normal-paused", "contain: paint; content-visibility: auto; overflow: visible; transition: overflow 5s linear allow-discrete, opacity 1s;", "overflow: hidden !important;", true],
        ["contain-paint-cv-auto-important-paused", "contain: paint !important; content-visibility: auto !important; overflow: visible; transition: overflow 5s linear allow-discrete, opacity 1s;", "overflow: hidden !important;", true],
        ["single-axis-ox-imp-oy-linear-paused", "overflow-x: clip !important; overflow-y: visible; transition: overflow-y 5s linear allow-discrete;", "overflow-y: hidden !important;", true],
        ["single-axis-ox-imp-oy-step-start-paused", "overflow-x: clip !important; overflow-y: visible; transition: overflow-y 5s step-start allow-discrete;", "overflow-y: hidden !important;", true],
        ["single-axis-ox-imp-oy-step-start-running", "overflow-x: clip !important; overflow-y: visible; transition: overflow-y 5s step-start allow-discrete;", "overflow-y: hidden !important;", false],
      ] as const) {
        const edgeHtml = `<!doctype html><html><head><style>
          body { margin: 0; background: #fff; color: #111; }
          #hdr { position: relative; width: 500px; height: 120px; ${hdrBaseCss} }
          #hdr.next { ${hdrNextCss} }
          #hdr[style] { opacity: 0.5; }
          #menu { position: absolute; left: 80px; top: 48px; width: 200px; height: 180px; clip-path: inset(0); background: #fff; }
        </style></head><body>
          <header id="hdr">
            <button id="open" aria-expanded="true" aria-controls="menu" aria-haspopup="menu">Menu</button>
            <div id="menu" role="menu"><button role="menuitem">One</button></div>
          </header>
        </body></html>`;
        const ePage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
        await ePage.setContent(edgeHtml);
        await ePage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
        const eRes = await ePage.evaluate(async (pause) => {
          const hdr = document.getElementById("hdr")!;
          const events: string[] = [];
          const muts: string[] = [];
          const mo = new MutationObserver((list) => { for (const m of list) muts.push(m.attributeName || m.type); });
          mo.observe(hdr, { attributes: true });
          for (const ev of ["transitionrun", "transitionstart", "transitioncancel", "transitionend"]) {
            hdr.addEventListener(ev, (e) => {
              if (e.target === hdr) events.push(ev + ":" + (e as TransitionEvent).propertyName);
            });
          }
          void getComputedStyle(hdr).overflowY;
          hdr.classList.add("next");
          void getComputedStyle(hdr).overflowY;
          const anims0 = hdr.getAnimations().filter((a) => {
            const p = (a as CSSTransition).transitionProperty;
            return p === "overflow" || p === "overflow-x" || p === "overflow-y";
          });
          const origEasings = anims0.map((a) => (a.effect && "getTiming" in a.effect ? a.effect.getTiming().easing : null));
          for (const a of anims0) {
            a.currentTime = 3750;
            if (pause) a.pause();
          }
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          events.length = 0;
          muts.length = 0;
          const r = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
          await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 40)));
          for (const m of mo.takeRecords()) muts.push(m.attributeName || m.type);
          mo.disconnect();
          const anims1 = hdr.getAnimations().filter((a) => {
            const p = (a as CSSTransition).transitionProperty;
            return p === "overflow" || p === "overflow-x" || p === "overflow-y";
          });
          const afterEasings = anims1.map((a) => (a.effect && "getTiming" in a.effect ? a.effect.getTiming().easing : null));
          const clip = r.findings.find((f: { code: string }) => f.code === "ANCESTOR_CLIPPING");
          return {
            count0: anims0.length,
            sameAll: anims0.length === anims1.length && anims0.every((a, i) => a === anims1[i]),
            states: anims1.map((a) => a.playState),
            origEasings,
            afterEasings,
            hadStyleAfter: hdr.hasAttribute("style"),
            events,
            muts,
            codes: r.findings.map((f: { code: string }) => f.code).filter((c: string) => c === "ANCESTOR_CLIPPING" || c === "OVERLAY_OCCLUDED"),
            px: Number(clip?.measured?.clippedByPx ?? 0),
          };
        }, shouldPause);
        expect(eRes.count0, label).toBeGreaterThanOrEqual(1);
        expect(eRes.sameAll, label).toBe(true);
        expect(eRes.states.every((s) => s === (shouldPause ? "paused" : "running")), label).toBe(true);
        expect(eRes.afterEasings, label).toEqual(eRes.origEasings);
        expect(eRes.hadStyleAfter, label).toBe(false);
        expect(eRes.events, label).toEqual([]);
        expect(eRes.muts, label).toEqual([]);
        expect(eRes.codes, label).toEqual(["ANCESTOR_CLIPPING"]);
        expect(Math.abs(eRes.px - 108), label).toBeLessThanOrEqual(2);
      }

      // v24/v25 HIGH 1: @layer (named, forward-declared dotted sublayer, inactive @media print prefix,
      // anonymous, and inside Shadow DOM) with !important contain:paint must not fall back to inline style
      // or trigger #hdr[style] clip-path/height/opacity side effects
      for (const [label, layerBlock, inShadow] of [
        ["named-layer-light-dom", "@layer lib { #hdr { contain: paint !important; } }", false],
        ["anon-layer-light-dom", "@layer { #hdr { contain: paint !important; } }", false],
        ["named-layer-shadow-dom", "@layer lib { #hdr { contain: paint !important; } }", true],
        ["forward-dotted-sublayer", "@layer lib, app; @layer lib.inner { #hdr { contain: paint !important; } }", false],
        ["inactive-media-print-layer", "@media print { @layer ghost { #hdr { color: red; } } } @layer lib { #hdr { contain: paint !important; } }", false],
        ["anon-layer-forward-order", "@layer { @layer a, b; @layer b { #hdr { color: red; } } @layer a { #hdr { contain: paint !important; } } }", false],
      ] as const) {
        const layerStyle = `
          ${layerBlock}
          #hdr { position: relative; width: 500px; height: 120px; transition: opacity 1s; }
          #hdr[style] { opacity: 0.5; }
          #hdr[style] #menu { clip-path: none; height: 290px; }
          #menu { position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0 0 110px); background: #fff; color: #111; }
        `;
        const layerHtml = inShadow
          ? `<!doctype html><html><head><style>body { margin: 0; }</style></head><body><div id="host"></div></body></html>`
          : `<!doctype html><html><head><style>body { margin: 0; } ${layerStyle}</style></head><body>
              <header id="hdr">
                <button id="open" aria-expanded="true" aria-controls="menu" aria-haspopup="menu">Menu</button>
                <div id="menu" role="menu"><button role="menuitem">One</button></div>
              </header>
            </body></html>`;
        const lPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
        await lPage.setContent(layerHtml);
        await lPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
        const lRes = await lPage.evaluate(async ([css, shadow]) => {
          let root: Document | ShadowRoot = document;
          if (shadow) {
            const host = document.getElementById("host")!;
            root = host.attachShadow({ mode: "open" });
            root.innerHTML = `<style>${css}</style><header id="hdr"><button id="open" aria-expanded="true" aria-controls="menu" aria-haspopup="menu">Menu</button><div id="menu" role="menu"><button role="menuitem">One</button></div></header>`;
          }
          const hdr = root.getElementById("hdr")!;
          const events: string[] = [];
          const muts: string[] = [];
          const mo = new MutationObserver((list) => { for (const m of list) muts.push(m.attributeName || m.type); });
          mo.observe(hdr, { attributes: true });
          for (const ev of ["transitionrun", "transitionstart", "transitioncancel", "transitionend"]) {
            hdr.addEventListener(ev, (e) => {
              if (e.target === hdr) events.push(ev + ":" + (e as TransitionEvent).propertyName);
            });
          }
          const triggerSel = shadow ? "#host >>> #open" : "#open";
          const r = window.__kikuProbe.inspectOpenPanel(triggerSel, "aria", "menu", false);
          await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 40)));
          for (const m of mo.takeRecords()) muts.push(m.attributeName || m.type);
          mo.disconnect();
          return {
            muts,
            events,
            hadStyleAfter: hdr.hasAttribute("style"),
            sheetsAfter: root.adoptedStyleSheets.length,
            codes: r.findings.map((f: { code: string }) => f.code).filter((c: string) => c === "ANCESTOR_CLIPPING" || c === "OVERLAY_OCCLUDED"),
          };
        }, [layerStyle, inShadow] as const);
        expect(lRes.muts, label).toEqual([]);
        expect(lRes.events, label).toEqual([]);
        expect(lRes.hadStyleAfter, label).toBe(false);
        expect(lRes.sheetsAfter, label).toBe(0);
        expect(lRes.codes, label).toEqual([]);
      }

      // v24 HIGH 3: adoptedStyleSheets must never leak if getComputedStyle throws right after sheet attachment
      const leakPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
      await leakPage.setContent(`<!doctype html><html><head><style>
        body { margin: 0; }
        #menu { position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; pointer-events: none; background: #fff; }
      </style></head><body>
        <button id="open" aria-expanded="true" aria-controls="menu" aria-haspopup="menu">Menu</button>
        <div id="menu" role="menu"><button role="menuitem">One</button></div>
      </body></html>`);
      await leakPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
      const leakRes = await leakPage.evaluate(() => {
        const baseSheet = new CSSStyleSheet();
        baseSheet.replaceSync("body { color: #111; }");
        document.adoptedStyleSheets = [baseSheet];
        const menu = document.getElementById("menu")!;
        const origGcs = window.getComputedStyle;
        let injected = false;
        window.getComputedStyle = ((el: Element, pseudo?: string | null) => {
          if (!injected && el === menu && document.adoptedStyleSheets.length > 1) {
            injected = true;
            throw new Error("boom-after-sheet");
          }
          return origGcs.call(window, el, pseudo);
        }) as typeof window.getComputedStyle;
        let err = "";
        try {
          window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
        } catch (e) {
          err = String(e);
        } finally {
          window.getComputedStyle = origGcs;
        }
        return {
          injected,
          err,
          sheetCountAfter: document.adoptedStyleSheets.length,
          peAfter: getComputedStyle(menu).pointerEvents,
        };
      });
      expect(leakRes.injected).toBe(true);
      expect(leakRes.err).toBe("Error: boom-after-sheet");
      expect(leakRes.sheetCountAfter).toBe(1);
      expect(leakRes.peAfter).toBe("none");

      // v25 HIGH 2 + v26 HIGH 1 + v27 HIGH 2 + v28 HIGH 2: inline static overflow-x: clip !important + transitioning (paused) AND finished
      // overflow-y (including self-clipped calc() and circle() horizontal overhang) must unclip without mutating inline style
      for (const [label, finishTransition, menuPosCss, expectedPx] of [
        ["inline-single-axis-paused", false, "left: 8px; clip-path: inset(0 0 110px);", 0],
        ["inline-single-axis-finished", true, "left: 8px; clip-path: inset(0 0 110px);", 0],
        ["inline-single-axis-finished-self-clipped-x", true, "left: 320px; clip-path: inset(0 25px 110px 0);", 0],
        ["inline-single-axis-finished-calc-x", true, "left: 320px; clip-path: inset(0 calc(10% + 5px) 110px 0);", 0],
        ["inline-single-axis-finished-circle-x", true, "left: 320px; clip-path: circle(30px at 80px 35px);", 0],
        ["inline-single-axis-finished-self-clipped-x-real-y-clip", true, "left: 320px; clip-path: inset(0 25px 0 0);", 108],
      ] as const) {
        const inlineSingleAxisPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
        await inlineSingleAxisPage.setContent(`<!doctype html><html><head><style>
          body { margin: 0; background: #fff; color: #111; }
          #hdr { position: relative; width: 500px; height: 120px; overflow-y: visible; transition: overflow-y 5s linear allow-discrete, opacity 1s; }
          #hdr.next { overflow-y: hidden !important; }
          #hdr[style*="visible"] { opacity: 0.5; }
          #hdr[style*="visible"] #menu { clip-path: none; }
          #menu { position: absolute; top: 48px; width: 200px; height: 180px; ${menuPosCss} background: #fff; }
        </style></head><body>
          <header id="hdr" style="overflow-x: clip !important">
            <button id="open" aria-expanded="true" aria-controls="menu" aria-haspopup="menu">Menu</button>
            <div id="menu" role="menu"><button role="menuitem">One</button></div>
          </header>
        </body></html>`);
        await inlineSingleAxisPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
        const inlineSingleAxisRes = await inlineSingleAxisPage.evaluate(async (shouldFinish) => {
          const hdr = document.getElementById("hdr")!;
          const events: string[] = [];
          const muts: string[] = [];
          const mo = new MutationObserver((list) => { for (const m of list) muts.push(m.attributeName || m.type); });
          mo.observe(hdr, { attributes: true });
          for (const ev of ["transitionrun", "transitionstart", "transitioncancel", "transitionend"]) {
            hdr.addEventListener(ev, (e) => {
              if (e.target === hdr) events.push(ev + ":" + (e as TransitionEvent).propertyName);
            });
          }
          void getComputedStyle(hdr).overflowY;
          hdr.classList.add("next");
          void getComputedStyle(hdr).overflowY;
          const anims = hdr.getAnimations().filter((a) => (a as CSSTransition).transitionProperty === "overflow-y");
          for (const a of anims) {
            if (shouldFinish) {
              a.finish();
            } else {
              a.currentTime = 3750;
              a.pause();
            }
          }
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          events.length = 0;
          muts.length = 0;
          const r = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
          await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 40)));
          for (const m of mo.takeRecords()) muts.push(m.attributeName || m.type);
          mo.disconnect();
          const clip = r.findings.find((f: { code: string }) => f.code === "ANCESTOR_CLIPPING");
          return {
            muts,
            events,
            styleAfter: hdr.getAttribute("style"),
            codes: r.findings.map((f: { code: string }) => f.code).filter((c: string) => c === "ANCESTOR_CLIPPING" || c === "OVERLAY_OCCLUDED"),
            px: Number(clip?.measured?.clippedByPx ?? 0),
          };
        }, finishTransition);
        expect(inlineSingleAxisRes.muts, label).toEqual([]);
        expect(inlineSingleAxisRes.events, label).toEqual([]);
        expect(inlineSingleAxisRes.styleAfter, label).toBe("overflow-x: clip !important");
        if (expectedPx === 0) {
          expect(inlineSingleAxisRes.codes, label).toEqual([]);
        } else {
          expect(inlineSingleAxisRes.codes, label).toEqual(["ANCESTOR_CLIPPING"]);
          expect(Math.abs(inlineSingleAxisRes.px - expectedPx), label).toBeLessThanOrEqual(2);
        }
      }

      // v27 HIGH 1 + v28 HIGH 1: inline !important on an outer ancestor over an intermediate clipping wrapper
      // (clip-path: inset(0), content-box padding-bottom, or auto/hidden height change) must produce 0 FP AND 0 style mutations
      for (const [label, hdrInline, wrapCss, trapCss] of [
        [
          "intermediate-wrap-contain-important",
          "contain:paint !important",
          "position: relative; height: 118px; clip-path: inset(0);",
          '#hdr[style*="layout"] #wrap { clip-path: none; }',
        ],
        [
          "intermediate-wrap-overflow-important",
          "overflow:hidden !important",
          "position: relative; height: 118px; clip-path: inset(0);",
          '#hdr[style*="visible"] #wrap { clip-path: none; }',
        ],
        [
          "intermediate-wrap-content-box-padding",
          "overflow:hidden !important",
          "position: relative; height: 228px; box-sizing: border-box; padding-bottom: 110px; clip-path: inset(0) content-box;",
          '#hdr[style*="visible"] #wrap { padding-bottom: 0; }',
        ],
        [
          "intermediate-wrap-auto-hidden-height",
          "overflow:auto hidden !important",
          "position: relative; height: 118px; clip-path: inset(0);",
          '#hdr[style*="visible"] #wrap { height: 228px; }',
        ],
      ] as const) {
        const midWrapPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
        await midWrapPage.setContent(`<!doctype html><html><head><style>
          body { margin: 0; background: #fff; color: #111; }
          #hdr { position: relative; width: 500px; height: 120px; }
          #wrap { ${wrapCss} }
          #menu { position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0); background: #fff; }
          ${trapCss}
        </style></head><body>
          <header id="hdr" style="${hdrInline}">
            <div id="wrap">
              <button id="open" aria-expanded="true" aria-controls="menu" aria-haspopup="menu">Menu</button>
              <div id="menu" role="menu"><button role="menuitem">One</button></div>
            </div>
          </header>
        </body></html>`);
        await midWrapPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
        const midWrapRes = await midWrapPage.evaluate(() => {
          const hdr = document.getElementById("hdr")!;
          const muts: string[] = [];
          const mo = new MutationObserver((list) => { for (const m of list) muts.push(m.attributeName || m.type); });
          mo.observe(hdr, { attributes: true });
          const r = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
          for (const m of mo.takeRecords()) muts.push(m.attributeName || m.type);
          mo.disconnect();
          return {
            muts,
            styleAfter: hdr.getAttribute("style"),
            codes: r.findings.map((f: { code: string }) => f.code).filter((c: string) => c === "ANCESTOR_CLIPPING" || c === "OVERLAY_OCCLUDED"),
          };
        });
        expect(midWrapRes.muts, label).toEqual([]);
        expect(midWrapRes.styleAfter, label).toBe(hdrInline);
        expect(midWrapRes.codes, label).toEqual([]);
      }

      // v28 HIGH 3: an exception inside chainGeomChanged() after inline overflow mutation must still restore the original inline style
      const inlineThrowPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
      await inlineThrowPage.setContent(`<!doctype html><html><head><style>
        body { margin: 0; }
        #hdr { position: relative; width: 500px; height: 120px; }
        #menu { position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0); background: #fff; }
      </style></head><body>
        <header id="hdr" style="overflow:hidden !important">
          <button id="open" aria-expanded="true" aria-controls="menu" aria-haspopup="menu">Menu</button>
          <div id="menu" role="menu"><button role="menuitem">One</button></div>
        </header>
      </body></html>`);
      await inlineThrowPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
      const inlineThrowRes = await inlineThrowPage.evaluate(() => {
        const hdr = document.getElementById("hdr")!;
        const menu = document.getElementById("menu")!;
        // Force inline fallback path by disabling WAAPI on menu
        const origMenuAnimate = menu.animate;
        (menu as unknown as { animate?: typeof menu.animate }).animate = undefined;
        const origGcs = window.getComputedStyle;
        let injected = false;
        window.getComputedStyle = ((el: Element, pseudo?: string | null) => {
          if (!injected && el === menu && hdr.style.getPropertyValue("overflow-y") === "visible") {
            injected = true;
            throw new Error("boom-in-chain-geom");
          }
          return origGcs.call(window, el, pseudo);
        }) as typeof window.getComputedStyle;
        let err = "";
        try {
          window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
        } catch (e) {
          err = String(e);
        } finally {
          window.getComputedStyle = origGcs;
          menu.animate = origMenuAnimate;
        }
        return {
          injected,
          err,
          styleAfter: hdr.getAttribute("style"),
          overflowYAfter: getComputedStyle(hdr).overflowY,
        };
      });
      expect(inlineThrowRes.injected).toBe(true);
      expect(inlineThrowRes.err).toBe("Error: boom-in-chain-geom");
      expect(inlineThrowRes.styleAfter).toBe("overflow:hidden !important");
      expect(inlineThrowRes.overflowYAfter).toBe("hidden");

      // v28 MEDIUM: negatively scaled (scaleX(-1)) panel with clip-path inset must still detect real horizontal clipping
      for (const [label, hdrAttr] of [
        ["scaleX-neg1-stylesheet-overflow", ""],
        ["scaleX-neg1-inline-important-overflow", ' style="overflow:hidden !important"'],
      ] as const) {
        const flipPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
        await flipPage.setContent(`<!doctype html><html><head><style>
          body { margin: 0; background: #fff; color: #111; }
          #hdr { position: relative; width: 500px; height: 120px; overflow: hidden; }
          #menu { position: absolute; left: 320px; top: 48px; width: 200px; height: 180px; transform: scaleX(-1); clip-path: inset(0 25px 110px 0); background: #fff; }
        </style></head><body>
          <header id="hdr"${hdrAttr}>
            <button id="open" aria-expanded="true" aria-controls="menu" aria-haspopup="menu">Menu</button>
            <div id="menu" role="menu"><button role="menuitem">One</button></div>
          </header>
        </body></html>`);
        await flipPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
        const flipRes = await flipPage.evaluate(() => {
          const hdr = document.getElementById("hdr")!;
          const muts: string[] = [];
          const mo = new MutationObserver((list) => { for (const m of list) muts.push(m.attributeName || m.type); });
          mo.observe(hdr, { attributes: true });
          const r = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
          for (const m of mo.takeRecords()) muts.push(m.attributeName || m.type);
          mo.disconnect();
          const clip = r.findings.find((f: { code: string }) => f.code === "ANCESTOR_CLIPPING");
          return {
            muts,
            codes: r.findings.map((f: { code: string }) => f.code).filter((c: string) => c === "ANCESTOR_CLIPPING" || c === "OVERLAY_OCCLUDED"),
            px: Number(clip?.measured?.clippedByPx ?? 0),
          };
        });
        expect(flipRes.muts, label).toEqual([]);
        expect(flipRes.codes, label).toEqual(["ANCESTOR_CLIPPING"]);
        expect(Math.abs(flipRes.px - 20), label).toBeLessThanOrEqual(2);
      }

      // v29 HIGH 1 + v30 HIGH 1/2: outer clip-path, tighter outer overflow, or bordered outer padding-box
      // must attribute accurately to the true outer clipper with ZERO DOM mutations and ZERO transition events on #hdr
      for (const [label, outerCss, hdrCss, hdrAttr, menuCss, expectedAncestor, expectedPx] of [
        [
          "outer-clip-path-100px-inner-contain-120px",
          "position: relative; height: 100px; clip-path: inset(0);",
          "position: relative; width: 500px; height: 120px;",
          ' style="contain:paint !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          null,
          0,
        ],
        [
          "outer-overflow-100px-inner-overflow-120px",
          "position: relative; height: 100px; overflow: hidden;",
          "position: relative; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          "#outer",
          20,
        ],
        [
          "outer-border-bottom-20px-inner-12px",
          "position: relative; height: 100px; overflow: hidden; border-bottom: 20px solid #111;",
          "position: relative; top: 92px; width: 500px; height: 12px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 2px; width: 200px; height: 24px; clip-path: inset(0);",
          "#outer",
          4,
        ],
        [
          "outer-contain-paint-clip-margin-150px",
          "position: relative; height: 100px; contain: paint; overflow-clip-margin: 150px;",
          "position: relative; width: 500px; height: 120px; overflow: hidden;",
          "",
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          browser === "webkit" ? "#outer" : "#hdr",
          browser === "webkit" ? 20 : 108,
        ],
        [
          "outer-contain-paint-clip-margin-150px-inline-important",
          "position: relative; height: 100px; contain: paint; overflow-clip-margin: 150px;",
          "position: relative; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          browser === "webkit" ? "#outer" : "#hdr",
          browser === "webkit" ? 20 : 108,
        ],
        [
          "outer-contain-paint-140px-clip-margin-150px-inline-important",
          "position: relative; height: 140px; contain: paint; overflow-clip-margin: 150px;",
          "position: relative; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          "#hdr",
          browser === "webkit" ? 20 : 108,
        ],
        [
          "outer-contain-paint-120px-clip-margin-150px-inline-important",
          "position: relative; height: 120px; contain: paint; overflow-clip-margin: 150px;",
          "position: relative; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          "#hdr",
          108,
        ],
        [
          "outer-contain-paint-220px-clip-margin-150px-inline-important",
          "position: relative; height: 220px; contain: paint; overflow-clip-margin: 150px;",
          "position: relative; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          "#hdr",
          browser === "webkit" ? 100 : 108,
        ],
        [
          "outer-contain-paint-100px-will-change-transform",
          "position: relative; height: 100px; contain: paint; overflow-clip-margin: 150px; will-change: transform;",
          "position: relative; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          browser === "webkit" ? "#outer" : "#hdr",
          browser === "webkit" ? 20 : 108,
        ],
        [
          "outer-contain-paint-140px-will-change-transform",
          "position: relative; height: 140px; contain: paint; overflow-clip-margin: 150px; will-change: transform;",
          "position: relative; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          "#hdr",
          browser === "webkit" ? 20 : 108,
        ],
        [
          "outer-contain-paint-140px-translateZ0",
          "position: relative; height: 140px; contain: paint; overflow-clip-margin: 150px; transform: translateZ(0);",
          "position: relative; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          "#hdr",
          browser === "webkit" ? 20 : 108,
        ],
        // v35 HIGH 1: outer clip-path reference boxes (content-box on all 4 sides, padding-box + border)
        [
          "outer-clip-path-content-box-bottom",
          "position: relative; height: 120px; padding-bottom: 40px; clip-path: inset(0) content-box;",
          "position: relative; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          null,
          0,
        ],
        [
          "outer-clip-path-content-box-top",
          "position: relative; top: 100px; height: 120px; padding-top: 40px; clip-path: inset(0) content-box;",
          "position: relative; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: -60px; width: 200px; height: 160px; clip-path: inset(0);",
          null,
          0,
        ],
        [
          "outer-clip-path-content-box-left",
          "position: relative; left: 100px; width: 200px; height: 160px; padding-left: 40px; clip-path: inset(0) content-box;",
          "position: relative; width: 200px; height: 160px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: -60px; top: 10px; width: 180px; height: 120px; clip-path: inset(0);",
          null,
          0,
        ],
        [
          "outer-clip-path-content-box-right",
          "position: relative; width: 200px; height: 160px; padding-right: 40px; clip-path: inset(0) content-box;",
          "position: relative; width: 200px; height: 160px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 80px; top: 10px; width: 220px; height: 120px; clip-path: inset(0);",
          null,
          0,
        ],
        [
          "outer-clip-path-padding-box-border-bottom",
          "position: relative; height: 120px; border-bottom: 40px solid transparent; clip-path: inset(0) padding-box;",
          "position: relative; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          null,
          0,
        ],
        // v35 HIGH 2: outer clip-path clips fixed and absolute descendants regardless of containing block
        [
          "outer-clip-path-120px-fixed-hdr",
          "position: relative; height: 120px; clip-path: inset(0);",
          "position: fixed; top: 0; left: 0; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          null,
          0,
        ],
        [
          "outer-clip-path-100px-fixed-hdr",
          "position: relative; height: 100px; clip-path: inset(0);",
          "position: fixed; top: 0; left: 0; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          null,
          0,
        ],
        [
          "outer-clip-path-100px-static-outer-absolute-hdr",
          "position: static; height: 100px; clip-path: inset(0);",
          "position: absolute; top: 0; left: 0; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          null,
          0,
        ],
        // v35 HIGH 3: offscreen outer contain:paint + overflow-clip-margin (700px > 600px viewport)
        // must not trigger probeMain offscreen abort or inline style mutation
        [
          "outer-contain-paint-700px-offscreen-clip-margin",
          "position: relative; height: 700px; contain: paint; overflow-clip-margin: 150px;",
          "position: relative; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          "#hdr",
          108,
        ],
        // v36 HIGH 1: display:contents ancestor generates no box and must not clip fixed/relative descendants
        [
          "outer-display-contents-clip-path-fixed-hdr",
          "display: contents; clip-path: inset(0);",
          "position: fixed; top: 0; left: 0; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          "#hdr",
          108,
        ],
        // v36 HIGH 2: rounded inset() and opaque mask-image must verify live with zero DOM mutations
        [
          "outer-300px-clip-path-inset-round-8px",
          "position: relative; height: 300px; clip-path: inset(0 round 8px);",
          "position: relative; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          "#hdr",
          108,
        ],
        [
          "outer-150px-clip-path-inset-round-8px-partial",
          "position: relative; height: 150px; clip-path: inset(0 round 8px);",
          "position: relative; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          "#hdr",
          30,
        ],
        [
          "outer-120px-clip-path-inset-round-8px-flush",
          "position: relative; height: 120px; clip-path: inset(0 round 8px);",
          "position: relative; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          null,
          0,
        ],
        [
          "outer-300px-opaque-mask-image-fixed-hdr",
          "position: relative; height: 300px; mask-image: linear-gradient(black, black); -webkit-mask-image: linear-gradient(black, black);",
          "position: fixed; top: 0; left: 0; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          "#hdr",
          108,
        ],
        // v37 HIGH 1: disjoint panel clip-path (gap 120..180, second lobe 180..228) under 150px outer round clip must stay 0% FP
        [
          "outer-150px-round-disjoint-panel-polygon",
          "position: relative; height: 150px; clip-path: inset(0 round 8px);",
          "position: relative; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: polygon(0 0, 100% 0, 100% 72px, 0 72px, 0 132px, 100% 132px, 100% 100%, 0 100%);",
          null,
          0,
        ],
        // v37 HIGH 2: concave outer polygon() notch (120..180) re-opening at 180..210 must detect true 90px clipping
        [
          "outer-300px-concave-polygon-reopening",
          "position: relative; height: 300px; clip-path: polygon(0 0, 100% 0, 100% 210px, 0 210px, 0 180px, 90% 180px, 90% 120px, 0 120px);",
          "position: relative; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          "#hdr",
          90,
        ],
        // v38 HIGH: narrow 7px re-opening (144..151px) in concave outer polygon() must not be skipped
        [
          "outer-300px-concave-polygon-narrow-7px-reopening",
          "position: relative; height: 300px; clip-path: polygon(0 0, 100% 0, 100% 151px, 0 151px, 0 144px, 90% 144px, 90% 120px, 0 120px);",
          "position: relative; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0);",
          "#hdr",
          31,
        ],
        // v37 bonus: menu starting at top:120px (zero initial live hit inside 120px header) under rounded outer clip must keep 0 DOM mutations
        [
          "outer-300px-round-zero-initial-hit-top-120px",
          "position: relative; height: 300px; clip-path: inset(0 round 8px);",
          "position: relative; width: 500px; height: 120px;",
          ' style="overflow:hidden !important"',
          "position: absolute; left: 8px; top: 120px; width: 200px; height: 180px; clip-path: inset(0);",
          "#hdr",
          180,
        ],
      ] as const) {
        const outerTightPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
        await outerTightPage.setContent(`<!doctype html><html><head><style>
          body { margin: 0; background: #fff; color: #111; }
          #outer { ${outerCss} }
          #hdr { ${hdrCss} transition: opacity 1s; }
          #hdr[style*="visible"], #hdr[style*="layout"] { opacity: 0.5; }
          #hdr[style*="visible"] #menu, #hdr[style*="layout"] #menu { visibility: hidden; }
          #menu { ${menuCss} background: #fff; }
        </style></head><body>
          <div id="outer">
            <header id="hdr"${hdrAttr}>
              <button id="open" aria-expanded="true" aria-controls="menu" aria-haspopup="menu">Menu</button>
              <div id="menu" role="menu"><button role="menuitem">One</button></div>
            </header>
          </div>
        </body></html>`);
        await outerTightPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
        const outerTightRes = await outerTightPage.evaluate(async () => {
          const hdr = document.getElementById("hdr")!;
          const events: string[] = [];
          const muts: string[] = [];
          const mo = new MutationObserver((list) => { for (const m of list) muts.push(m.attributeName || m.type); });
          mo.observe(hdr, { attributes: true });
          for (const ev of ["transitionrun", "transitionstart", "transitioncancel", "transitionend"]) {
            hdr.addEventListener(ev, (e) => {
              if (e.target === hdr) events.push(ev + ":" + (e as TransitionEvent).propertyName);
            });
          }
          const r = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
          await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 40)));
          for (const m of mo.takeRecords()) muts.push(m.attributeName || m.type);
          mo.disconnect();
          const clip = r.findings.find((f: { code: string }) => f.code === "ANCESTOR_CLIPPING");
          return {
            muts,
            events,
            codes: r.findings.map((f: { code: string }) => f.code).filter((c: string) => c === "ANCESTOR_CLIPPING" || c === "OVERLAY_OCCLUDED"),
            ancestor: clip?.measured?.ancestorSelector ?? null,
            px: Number(clip?.measured?.clippedByPx ?? 0),
          };
        });
        expect(outerTightRes.muts, label).toEqual([]);
        expect(outerTightRes.events, label).toEqual([]);
        if (expectedAncestor === null) {
          expect(outerTightRes.codes, label).toEqual([]);
        } else {
          expect(outerTightRes.codes, label).toEqual(["ANCESTOR_CLIPPING"]);
          expect(outerTightRes.ancestor, label).toBe(expectedAncestor);
          expect(Math.abs(outerTightRes.px - expectedPx), label).toBeLessThanOrEqual(2);
        }
      }

      // v29 HIGH 2 + v30 HIGH 2: non-clipping outer overflow:hidden (300px, including flush left:0) and #wrap with
      // translate:none !important / transform:none !important must keep zero DOM mutations and zero transition events
      for (const [label, outerCss, wrapExtraCss, menuLeftPx, menuClipCss] of [
        ["non-clipping-outer-300px", "position: relative; height: 300px; overflow: hidden;", "", 8, "clip-path: inset(0);"],
        ["non-clipping-outer-300px-left-0", "position: relative; height: 300px; overflow: hidden;", "", 0, "clip-path: inset(0);"],
        ["non-clipping-outer-228px-flush-bottom", "position: relative; height: 228px; overflow: hidden;", "", 0, "clip-path: inset(0);"],
        ["non-clipping-outer-229px-near-bottom", "position: relative; height: 229px; overflow: hidden;", "", 0, "clip-path: inset(0);"],
        ["non-clipping-outer-228px-orthogonal-width-180px", "position: relative; width: 180px; height: 228px; overflow: hidden;", "", 0, "clip-path: inset(0 40px 0 0);"],
        ["non-clipping-outer-228px-orthogonal-calc", "position: relative; width: 180px; height: 228px; overflow: hidden;", "", 0, "clip-path: inset(0 calc(15% + 10px) 0 0);"],
        ["non-clipping-outer-200px-self-clipped-bottom-40px", "position: relative; width: 180px; height: 200px; overflow: hidden;", "", 0, "clip-path: inset(0 40px 40px 0);"],
        ["non-clipping-outer-200px-self-clipped-bottom-calc", "position: relative; width: 180px; height: 200px; overflow: hidden;", "", 0, "clip-path: inset(0 40px calc(20% + 4px) 0);"],
        ["non-clipping-outer-200px-clip-path-inset-bottom-40px", "position: relative; width: 180px; height: 200px; overflow: hidden; clip-path: inset(0);", "", 0, "clip-path: inset(0 40px 40px 0);"],
        ["non-clipping-outer-200px-clip-path-inset-bottom-calc", "position: relative; width: 180px; height: 200px; overflow: hidden; clip-path: inset(0);", "", 0, "clip-path: inset(0 40px calc(20% + 4px) 0);"],
        ["wrap-translate-none-important", "position: relative; height: 300px;", "translate: none !important;", 8, "clip-path: inset(0);"],
        ["wrap-translate-and-transform-none-important", "position: relative; height: 300px;", "translate: none !important; transform: none !important;", 8, "clip-path: inset(0);"],
      ] as const) {
        const multiWrapPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
        await multiWrapPage.setContent(`<!doctype html><html><head><style>
          body { margin: 0; background: #fff; color: #111; }
          #outer { ${outerCss} }
          #hdr { position: relative; width: 500px; height: 120px; transition: opacity 1s; }
          #hdr[style*="visible"] { opacity: 0.5; }
          #wrap { position: relative; height: 118px; clip-path: inset(0); ${wrapExtraCss} }
          #menu { position: absolute; left: ${menuLeftPx}px; top: 48px; width: 200px; height: 180px; ${menuClipCss} background: #fff; }
        </style></head><body>
          <div id="outer">
            <header id="hdr" style="overflow:hidden !important">
              <div id="wrap">
                <button id="open" aria-expanded="true" aria-controls="menu" aria-haspopup="menu">Menu</button>
                <div id="menu" role="menu"><button role="menuitem">One</button></div>
              </div>
            </header>
          </div>
        </body></html>`);
        await multiWrapPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
        const multiWrapRes = await multiWrapPage.evaluate(async () => {
          const hdr = document.getElementById("hdr")!;
          const events: string[] = [];
          const muts: string[] = [];
          const mo = new MutationObserver((list) => { for (const m of list) muts.push(m.attributeName || m.type); });
          mo.observe(hdr, { attributes: true });
          for (const ev of ["transitionrun", "transitionstart", "transitioncancel", "transitionend"]) {
            hdr.addEventListener(ev, (e) => {
              if (e.target === hdr) events.push(ev + ":" + (e as TransitionEvent).propertyName);
            });
          }
          const r = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
          await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 40)));
          for (const m of mo.takeRecords()) muts.push(m.attributeName || m.type);
          mo.disconnect();
          return {
            muts,
            events,
            codes: r.findings.map((f: { code: string }) => f.code).filter((c: string) => c === "ANCESTOR_CLIPPING" || c === "OVERLAY_OCCLUDED"),
          };
        });
        expect(multiWrapRes.muts, label).toEqual([]);
        expect(multiWrapRes.events, label).toEqual([]);
        expect(multiWrapRes.codes, label).toEqual([]);
      }

      // v29 MEDIUM 1 + v30 HIGH 2: tiny 12px/8px inline !important ancestor must scan full overhang (up to 512 chunks)
      // without truncating, mutating DOM, or firing opacity transitions
      for (const [label, hdrHeightPx, menuTopPx, menuHeightPx, clipCss, expectedMinPx, expectedMaxPx] of [
        ["tiny-12px-inset-full-172px", 12, 4, 180, "clip-path: inset(0);", 170, 174],
        ["tiny-12px-disjoint-polygon-tail", 12, 4, 180, "clip-path: polygon(0 0, 100% 0, 100% 8px, 0 8px, 0 150px, 100% 150px, 100% 180px, 0 180px);", 28, 174],
        ["tiny-8px-tall-400px-menu", 8, 2, 400, "clip-path: inset(0);", 392, 396],
      ] as const) {
        const tinyHdrPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
        await tinyHdrPage.setContent(`<!doctype html><html><head><style>
          body { margin: 0; background: #fff; color: #111; }
          #hdr { position: relative; width: 500px; height: ${hdrHeightPx}px; transition: opacity 1s; }
          #hdr[style*="visible"] { opacity: 0.5; }
          #menu { position: absolute; left: 8px; top: ${menuTopPx}px; width: 200px; height: ${menuHeightPx}px; ${clipCss} background: #fff; }
        </style></head><body>
          <header id="hdr" style="overflow:hidden !important">
            <button id="open" aria-expanded="true" aria-controls="menu" aria-haspopup="menu">Menu</button>
            <div id="menu" role="menu"><button role="menuitem">One</button></div>
          </header>
        </body></html>`);
        await tinyHdrPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
        const tinyHdrRes = await tinyHdrPage.evaluate(async () => {
          const hdr = document.getElementById("hdr")!;
          const events: string[] = [];
          const muts: string[] = [];
          const mo = new MutationObserver((list) => { for (const m of list) muts.push(m.attributeName || m.type); });
          mo.observe(hdr, { attributes: true });
          for (const ev of ["transitionrun", "transitionstart", "transitioncancel", "transitionend"]) {
            hdr.addEventListener(ev, (e) => {
              if (e.target === hdr) events.push(ev + ":" + (e as TransitionEvent).propertyName);
            });
          }
          const r = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
          await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 40)));
          for (const m of mo.takeRecords()) muts.push(m.attributeName || m.type);
          mo.disconnect();
          const clip = r.findings.find((f: { code: string }) => f.code === "ANCESTOR_CLIPPING");
          return {
            muts,
            events,
            codes: r.findings.map((f: { code: string }) => f.code).filter((c: string) => c === "ANCESTOR_CLIPPING" || c === "OVERLAY_OCCLUDED"),
            px: Number(clip?.measured?.clippedByPx ?? 0),
          };
        });
        expect(tinyHdrRes.muts, label).toEqual([]);
        expect(tinyHdrRes.events, label).toEqual([]);
        expect(tinyHdrRes.codes, label).toEqual(["ANCESTOR_CLIPPING"]);
        expect(tinyHdrRes.px, label).toBeGreaterThanOrEqual(expectedMinPx);
        expect(tinyHdrRes.px, label).toBeLessThanOrEqual(expectedMaxPx);
      }

      // v25 HIGH 3 + v26 MEDIUM: an exception during restoreScrubbedTransitions's style flush in finally must not skip
      // sheetOverride.restore() across all 3 engines (disable WAAPI on hdr so WebKit also enters the scrub+finally path)
      const finallyLeakPage = await transInstance.newPage({ viewport: { width: 800, height: 600 } });
      await finallyLeakPage.setContent(`<!doctype html><html><head><style>
        body { margin: 0; }
        @layer {
          #hdr { contain: paint !important; }
        }
        #hdr { position: relative; width: 500px; height: 120px; overflow: visible; transition: overflow 5s linear allow-discrete; }
        #hdr.next { overflow: hidden !important; }
        #menu { position: absolute; left: 8px; top: 48px; width: 200px; height: 180px; clip-path: inset(0); background: #fff; }
      </style></head><body>
        <header id="hdr">
          <button id="open" aria-expanded="true" aria-controls="menu" aria-haspopup="menu">Menu</button>
          <div id="menu" role="menu"><button role="menuitem">One</button></div>
        </header>
      </body></html>`);
      await finallyLeakPage.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
      const finallyLeakRes = await finallyLeakPage.evaluate(async () => {
        const hdr = document.getElementById("hdr")!;
        void getComputedStyle(hdr).overflowY;
        hdr.classList.add("next");
        void getComputedStyle(hdr).overflowY;
        const anims = hdr.getAnimations().filter((a) => {
          const p = (a as CSSTransition).transitionProperty;
          return p === "overflow" || p === "overflow-x" || p === "overflow-y";
        });
        for (const a of anims) {
          a.currentTime = 3750;
          a.pause();
        }
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        // Force the scrub path on every engine (including WebKit where WAAPI would otherwise override overflow)
        const origAnimate = hdr.animate;
        (hdr as unknown as { animate?: typeof hdr.animate }).animate = undefined;
        const layerRule = Array.from(document.styleSheets[0]!.cssRules).find(
          (r): r is CSSLayerBlockRule => typeof CSSLayerBlockRule !== "undefined" && r instanceof CSSLayerBlockRule,
        )!;
        const origGcs = window.getComputedStyle;
        let sawScrubbed = false;
        let injected = false;
        let sawBothActive = false;
        window.getComputedStyle = ((el: Element, pseudo?: string | null) => {
          if (el === hdr) {
            if (anims.some((a) => Number(a.currentTime) < 3700)) sawScrubbed = true;
            if (document.adoptedStyleSheets.length > 0 && layerRule.cssRules.length > 1) {
              sawBothActive = true;
              // Throw once during finally cleanup right after restoreScrubbedTransitions restores 3750ms
              if (!injected && sawScrubbed && anims.every((a) => Number(a.currentTime) >= 3700)) {
                injected = true;
                throw new Error("boom-during-finally");
              }
            }
          }
          return origGcs.call(window, el, pseudo);
        }) as typeof window.getComputedStyle;
        try {
          window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
        } catch {
          // ignore if propagated
        } finally {
          window.getComputedStyle = origGcs;
          hdr.animate = origAnimate;
        }
        return {
          sawScrubbed,
          sawBothActive,
          injected,
          sheetsAfter: document.adoptedStyleSheets.length,
          anonRulesAfter: layerRule.cssRules.length,
          containAfter: getComputedStyle(hdr).contain,
        };
      });
      expect(finallyLeakRes.sawScrubbed).toBe(true);
      expect(finallyLeakRes.sawBothActive).toBe(true);
      expect(finallyLeakRes.injected).toBe(true);
      expect(finallyLeakRes.sheetsAfter).toBe(0);
      expect(finallyLeakRes.anonRulesAfter).toBe(1);
      expect(finallyLeakRes.containAfter).toBe("paint");
    } finally {
      await transInstance.close();
    }
  }, 90_000);
  test(`${browser}: enforces exact 2px vs 3px clip-path threshold on all four edges without drift`, async () => {
    const twoPxClipMarginHtml = menuPage({
      headerStyle: "position: relative; height: 100px; overflow: clip; overflow-clip-margin: 160px;",
      panelStyle: "position: absolute; top: 48px; left: 8px; width: 200px; height: 230px; clip-path: inset(0 0 16px);",
    });
    await withServer(
      () => new Response(twoPxClipMarginHtml, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        if (browser === "webkit") {
          expect(report.violations.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
          expect(report.violations[0]?.measured.ancestorSelector).toBe("#hdr");
          expect(Math.abs(Number(report.violations[0]?.measured.clippedByPx) - 162)).toBeLessThanOrEqual(2);
        } else {
          expect(report.violations).toEqual([]);
        }
      },
    );

    const edgeCases = [
      {
        label: "bottom-2px",
        expected: 0,
        html: menuPage({
          headerStyle: "position: relative; height: 226px; overflow: hidden;",
          panelStyle: absoluteMenu + " clip-path: inset(0);",
        }),
      },
      {
        label: "bottom-3px",
        expected: 3,
        html: menuPage({
          headerStyle: "position: relative; height: 225px; overflow: hidden;",
          panelStyle: absoluteMenu + " clip-path: inset(0);",
        }),
      },
      {
        label: "top-2px",
        expected: 0,
        html: menuPage({
          headerStyle: "position: relative; margin-top: 100px; height: 250px; overflow: hidden;",
          panelStyle: "position: absolute; top: -2px; left: 8px; width: 200px; height: 180px; clip-path: inset(0);",
        }),
      },
      {
        label: "top-3px",
        expected: 3,
        html: menuPage({
          headerStyle: "position: relative; margin-top: 100px; height: 250px; overflow: hidden;",
          panelStyle: "position: absolute; top: -3px; left: 8px; width: 200px; height: 180px; clip-path: inset(0);",
        }),
      },
      {
        label: "left-2px",
        expected: 0,
        html: menuPage({
          headerStyle: "position: relative; margin-left: 100px; width: 250px; height: 250px; overflow: hidden;",
          panelStyle: "position: absolute; top: 48px; left: -2px; width: 200px; height: 180px; clip-path: inset(0);",
        }),
      },
      {
        label: "left-3px",
        expected: 3,
        html: menuPage({
          headerStyle: "position: relative; margin-left: 100px; width: 250px; height: 250px; overflow: hidden;",
          panelStyle: "position: absolute; top: 48px; left: -3px; width: 200px; height: 180px; clip-path: inset(0);",
        }),
      },
      {
        label: "right-2px",
        expected: 0,
        html: menuPage({
          headerStyle: "position: relative; width: 206px; height: 250px; overflow: hidden;",
          panelStyle: absoluteMenu + " clip-path: inset(0);",
        }),
      },
      {
        label: "bottom-inset-2px",
        expected: 0,
        html: menuPage({
          headerStyle: "position: relative; height: 120px; overflow: hidden;",
          panelStyle: absoluteMenu + " clip-path: inset(0 0 106px);",
        }),
      },
      {
        label: "bottom-inset-3px",
        expected: 3,
        html: menuPage({
          headerStyle: "position: relative; height: 120px; overflow: hidden;",
          panelStyle: absoluteMenu + " clip-path: inset(0 0 105px);",
        }),
      },
      {
        label: "subpixel-0.51-bottom-2px",
        expected: 0,
        html: menuPage({
          headerStyle: "position: relative; margin-top: 150px; height: 120px; overflow: hidden; transform: translateY(.51px);",
          panelStyle: absoluteMenu + " clip-path: inset(0 0 106px);",
        }),
      },
      {
        label: "subpixel-0.50-bottom-2px",
        expected: 0,
        html: menuPage({
          headerStyle: "position: relative; margin-top: 150px; height: 120px; overflow: hidden; transform: translateY(.5px);",
          panelStyle: absoluteMenu + " clip-path: inset(0 0 106px);",
        }),
      },
      {
        label: "subpixel-0.50-top-2px",
        expected: 0,
        html: menuPage({
          headerStyle: "position: relative; margin-top: 150px; height: 120px; overflow: hidden; transform: translateY(.5px);",
          panelStyle: "position: absolute; top: -107px; left: 8px; width: 200px; height: 180px; clip-path: inset(105px 0 0);",
        }),
      },
      {
        label: "subpixel-0.50-top-3px",
        expected: 3,
        html: menuPage({
          headerStyle: "position: relative; margin-top: 150px; height: 120px; overflow: hidden; transform: translateY(.5px);",
          panelStyle: "position: absolute; top: -108px; left: 8px; width: 200px; height: 180px; clip-path: inset(105px 0 0);",
        }),
      },
      {
        label: "right-3px",
        expected: 3,
        html: menuPage({
          headerStyle: "position: relative; width: 205px; height: 250px; overflow: hidden;",
          panelStyle: absoluteMenu + " clip-path: inset(0);",
        }),
      },
    ];

    for (const { label, expected, html } of edgeCases) {
      await withServer(
        () => new Response(html, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
        async (url) => {
          const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
          expect(report.partial, label + ": " + JSON.stringify(report.partialReasons)).toBe(false);
          if (expected === 0) {
            expect(report.violations, label).toEqual([]);
          } else {
            expect(report.violations.map((v) => v.code), label).toEqual(["ANCESTOR_CLIPPING"]);
            expect(report.violations[0]?.measured.ancestorSelector, label).toBe("#hdr");
            expect(Number(report.violations[0]?.measured.clippedByPx), label).toBe(expected);
          }
        },
      );
    }
  }, 60_000);
  test(`${browser}: attributes partially visible menu under transformed clip-margin ancestor to true enforcing clipper`, async () => {
    const html = menuPage({
      outerStyle: "position: relative; height: 170px; overflow: clip;",
      headerStyle: "position: relative; height: 160px; overflow: clip; overflow-clip-margin: 220px; transform: translate(0, 0);",
      panelStyle: absoluteMenu,
    });
    await withServer(
      () => new Response(html, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
        const expectedAncestor = browser === "webkit" ? "#hdr" : "#outer";
        const expectedPx = browser === "webkit" ? 68 : 58;
        expect(report.violations[0]?.measured.ancestorSelector).toBe(expectedAncestor);
        expect(Math.abs(Number(report.violations[0]?.measured.clippedByPx) - expectedPx)).toBeLessThanOrEqual(2);
      },
    );

    const onePxDiffHtml = menuPage({
      outerStyle: "position: relative; height: 139px; overflow: clip;",
      headerStyle: "position: relative; height: 120px; overflow: clip; overflow-clip-margin: 20px; transform: translate(0, 0);",
      panelStyle: absoluteMenu,
    });
    await withServer(
      () => new Response(onePxDiffHtml, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
        const expectedAncestor = browser === "webkit" ? "#hdr" : "#outer";
        const expectedPx = browser === "webkit" ? 108 : 89;
        expect(report.violations[0]?.measured.ancestorSelector).toBe(expectedAncestor);
        expect(Math.abs(Number(report.violations[0]?.measured.clippedByPx) - expectedPx)).toBeLessThanOrEqual(2);
      },
    );

    const untransformedOnePxDiffHtml = menuPage({
      outerStyle: "position: relative; height: 139px; overflow: clip;",
      headerStyle: "position: relative; height: 120px; overflow: clip; overflow-clip-margin: 20px;",
      panelStyle: absoluteMenu,
    });
    await withServer(
      () => new Response(untransformedOnePxDiffHtml, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
        const expectedAncestor = browser === "webkit" ? "#hdr" : "#outer";
        const expectedPx = browser === "webkit" ? 108 : 89;
        expect(report.violations[0]?.measured.ancestorSelector).toBe(expectedAncestor);
        expect(Math.abs(Number(report.violations[0]?.measured.clippedByPx) - expectedPx)).toBeLessThanOrEqual(2);
      },
    );

    for (const [outerHeight, expectedPx] of [[139, 89], [138, 90]] as const) {
      const doubleClipDiffHtml = menuPage({
        outerStyle: `position: relative; height: ${outerHeight}px; overflow: hidden;`,
        headerStyle: "position: relative; height: 140px; overflow: hidden;",
        panelStyle: absoluteMenu + " clip-path: inset(0);",
      });
      await withServer(
        () => new Response(doubleClipDiffHtml, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
        async (url) => {
          const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
          expect(report.partial, `outer-${outerHeight}: ` + JSON.stringify(report.partialReasons)).toBe(false);
          expect(report.violations.map((v) => v.code), `outer-${outerHeight}`).toEqual(["ANCESTOR_CLIPPING"]);
          expect(report.violations[0]?.measured.ancestorSelector, `outer-${outerHeight}`).toBe("#outer");
          expect(Math.abs(Number(report.violations[0]?.measured.clippedByPx) - expectedPx), `outer-${outerHeight}`).toBeLessThanOrEqual(2);
        },
      );
    }
  }, 45_000);
  test(`${browser}: detects clipping on 4px-wide clip-path slits and composite protrusions without sibling occlusion FP`, async () => {
    for (const [label, clipCss] of [
      ["inset-4px-slit", "clip-path: inset(0 172px 0 24px);"],
      ["path-4px-slit", 'clip-path: path("M 24 0 L 28 0 L 28 180 L 24 180 Z");'],
      ["composite-path-4px-protrusion", 'clip-path: path("M0 0 H200 V74 H28 V180 H24 V74 H0 Z");'],
      ["composite-polygon-4px-protrusion", "clip-path: polygon(0 0, 200px 0, 200px 74px, 28px 74px, 28px 180px, 24px 180px, 24px 74px, 0 74px);"],
    ] as const) {
      const html = menuPage({
        headerStyle: "position: relative; height: 120px; overflow: hidden;",
        panelStyle: absoluteMenu + " " + clipCss,
      });
      await withServer(
        () => new Response(html, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
        async (url) => {
          const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
          expect(report.partial, label + ": " + JSON.stringify(report.partialReasons)).toBe(false);
          expect(report.violations.map((v) => v.code), label).toEqual(["ANCESTOR_CLIPPING"]);
          expect(report.violations[0]?.measured.ancestorSelector, label).toBe("#hdr");
          expect(Math.abs(Number(report.violations[0]?.measured.clippedByPx) - 108), label).toBeLessThanOrEqual(2);
        },
      );
    }

    const bgSiblingHtml = menuPage({
      headerStyle: "position: relative; height: 280px;",
      panelStyle: absoluteMenu + " clip-path: circle(80px at 100px 90px);",
    }).replace(
      '<div id="menu"',
      '<div id="bg-sib" style="position:absolute; top:48px; left:8px; width:200px; height:180px; z-index:-1; background:#eeeeee;"></div><div id="menu"',
    );
    await withServer(
      () => new Response(bgSiblingHtml, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, "bg-sibling: " + JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations, "bg-sibling").toEqual([]);
      },
    );

    const rotatedClippedHtml = menuPage({
      headerStyle: "position: relative; height: 234px; overflow: hidden;",
      panelStyle: "position: absolute; top: 48px; left: 50px; width: 200px; height: 180px; transform: rotate(10deg);",
    });
    await withServer(
      () => new Response(rotatedClippedHtml, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, "rotated-clipped: " + JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations.map((v) => v.code), "rotated-clipped").toEqual(["ANCESTOR_CLIPPING"]);
        expect(report.violations[0]?.measured.ancestorSelector, "rotated-clipped").toBe("#hdr");
        expect(Number(report.violations[0]?.measured.clippedByPx), "rotated-clipped").toBeGreaterThanOrEqual(7);
      },
    );

    const rotatedCleanHtml = menuPage({
      headerStyle: "position: relative; height: 280px; overflow: hidden;",
      panelStyle: "position: absolute; top: 48px; left: 50px; width: 200px; height: 180px; transform: rotate(10deg);",
    });
    await withServer(
      () => new Response(rotatedCleanHtml, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, "rotated-clean: " + JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations, "rotated-clean").toEqual([]);
      },
    );

    const rotatedCases = [
      { label: "hdr-1deg-0px", outer: "margin: 150px 100px; width: 500px;", hdr: "position: relative; height: 228px; overflow: hidden; transform: rotate(1deg);", expected: 0 },
      { label: "hdr-1deg-1px", outer: "margin: 150px 100px; width: 500px;", hdr: "position: relative; height: 227px; overflow: hidden; transform: rotate(1deg);", expected: 0 },
      { label: "hdr-1deg-2px", outer: "margin: 150px 100px; width: 500px;", hdr: "position: relative; height: 226px; overflow: hidden; transform: rotate(1deg);", expected: 0 },
      { label: "hdr-1deg-3px", outer: "margin: 150px 100px; width: 500px;", hdr: "position: relative; height: 225px; overflow: hidden; transform: rotate(1deg);", expected: 3 },
      { label: "hdr-1deg-48px", outer: "margin: 150px 100px; width: 500px;", hdr: "position: relative; height: 180px; overflow: hidden; transform: rotate(1deg);", expected: 48 },
      { label: "hdr-15deg-2px", outer: "margin: 150px 100px; width: 500px;", hdr: "position: relative; height: 226px; overflow: hidden; transform: rotate(15deg);", expected: 0 },
      { label: "hdr-15deg-3px", outer: "margin: 150px 100px; width: 500px;", hdr: "position: relative; height: 225px; overflow: hidden; transform: rotate(15deg);", expected: 3 },
      { label: "hdr-15deg-48px", outer: "margin: 150px 100px; width: 500px;", hdr: "position: relative; height: 180px; overflow: hidden; transform: rotate(15deg);", expected: 48 },
      { label: "outer-15deg-2px", outer: "margin: 150px 100px; width: 500px; transform: rotate(15deg);", hdr: "position: relative; height: 226px; overflow: hidden;", expected: 0 },
      { label: "outer-15deg-48px", outer: "margin: 150px 100px; width: 500px; transform: rotate(15deg);", hdr: "position: relative; height: 180px; overflow: hidden;", expected: 48 },
    ];
    for (const { label, outer, hdr, expected } of rotatedCases) {
      const html = menuPage({
        outerStyle: outer,
        headerStyle: hdr,
        panelStyle: "position: absolute; top: 48px; left: 80px; width: 200px; height: 180px;",
      });
      await withServer(
        () => new Response(html, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
        async (url) => {
          const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
          expect(report.partial, label + ": " + JSON.stringify(report.partialReasons)).toBe(false);
          if (expected === 0) {
            expect(report.violations, label).toEqual([]);
          } else {
            expect(report.violations.map((v) => v.code), label).toEqual(["ANCESTOR_CLIPPING"]);
            expect(report.violations[0]?.measured.ancestorSelector, label).toBe("#hdr");
            expect(Math.abs(Number(report.violations[0]?.measured.clippedByPx) - expected), label).toBeLessThanOrEqual(2);
          }
        },
      );
    }

    const orthogonalClipHtml = menuPage({
      outerStyle: "width: 130px; height: 300px; overflow: hidden;",
      headerStyle: "position: relative; width: 500px; height: 120px; overflow: hidden;",
      panelStyle: "position: absolute; left: 80px; top: 48px; width: 200px; height: 180px;",
    });
    await withServer(
      () => new Response(orthogonalClipHtml, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, "orthogonal-clip: " + JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations.map((v) => v.code), "orthogonal-clip").toEqual(["ANCESTOR_CLIPPING"]);
        expect(report.violations[0]?.measured.ancestorSelector, "orthogonal-clip").toBe("#hdr");
        expect(Math.abs(Number(report.violations[0]?.measured.clippedByPx) - 108), "orthogonal-clip").toBeLessThanOrEqual(2);
      },
    );

    for (const [label, targetCss, hdrHeight, expected] of [
      ["body-15deg-clean", "body { margin: 0; transform: rotate(15deg);", 280, 0],
      ["body-15deg-48px", "body { margin: 0; transform: rotate(15deg);", 180, 48],
      ["html-15deg-clean", "html { transform: rotate(15deg); } body { margin: 0;", 280, 0],
      ["html-15deg-48px", "html { transform: rotate(15deg); } body { margin: 0;", 180, 48],
    ] as const) {
      const rootRotHtml = menuPage({
        outerStyle: "margin: 150px 100px; width: 500px;",
        headerStyle: `position: relative; height: ${hdrHeight}px; overflow: hidden;`,
        panelStyle: "position: absolute; top: 48px; left: 80px; width: 200px; height: 180px;",
      }).replace("body { margin: 0;", targetCss);
      await withServer(
        () => new Response(rootRotHtml, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
        async (url) => {
          const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
          expect(report.partial, label + ": " + JSON.stringify(report.partialReasons)).toBe(false);
          if (expected === 0) {
            expect(report.violations, label).toEqual([]);
          } else {
            expect(report.violations.map((v) => v.code), label).toEqual(["ANCESTOR_CLIPPING"]);
            expect(report.violations[0]?.measured.ancestorSelector, label).toBe("#hdr");
            expect(Math.abs(Number(report.violations[0]?.measured.clippedByPx) - expected), label).toBeLessThanOrEqual(2);
          }
        },
      );
    }
  }, 90_000);
  test(`${browser}: overflow-clip-margin reduces measured clippedByPx to true painted loss`, async () => {
    const html = menuPage({
      headerStyle: "position: relative; height: 64px;",
      wrapInPopover: true,
      popoverStyle: "position:fixed; inset:48px auto auto 8px; width:260px; height:100px; overflow:clip; overflow-clip-margin:30px; margin:0; padding:0; border:0",
      panelStyle: absoluteMenu,
    });
    await withServer(
      () => new Response(html, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        expect(report.violations.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
        const v = report.violations[0]!;
        expect(v.measured.ancestorSelector).toBe("#pop");
        const expectedPx = browser === "webkit" ? 128 : 98;
        expect(Math.abs(Number(v.measured.clippedByPx) - expectedPx)).toBeLessThanOrEqual(2);
      },
    );
  }, 15_000);
  test(`${browser}: a clipping modal dialog still flags its own absolute child menu`, async () => {
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Modal Clipping</title>
<style>
  body { margin: 0; color: #111111; background: #ffffff; font-family: sans-serif; }
  button { min-width: 80px; min-height: 44px; color: #111111; background: #ffffff; border: 1px solid #111111; padding: 8px 12px; }
  button:focus-visible { outline: 3px solid #111111; outline-offset: 2px; }
  #dlg { width: 260px; height: 100px; overflow: hidden; padding: 8px; border: 1px solid #111111; background: #ffffff; }
  #menu { position: absolute; top: 48px; left: 8px; width: 200px; height: 180px; background: #ffffff; color: #111111; border: 1px solid #111111; padding: 8px; box-sizing: border-box; z-index: 20; }
  #menu:not([hidden]) { display: flex; flex-direction: column; gap: 8px; }
  #menu[hidden] { display: none; }
</style></head><body>
<button id="launch" type="button" aria-haspopup="dialog" aria-controls="dlg" aria-expanded="false">Open Dialog</button>
<dialog id="dlg">
  <button id="open" type="button" aria-haspopup="menu" aria-controls="menu" aria-expanded="false">Menu</button>
  <div id="menu" role="menu" hidden>
    <button role="menuitem" id="i1">One</button>
    <button role="menuitem" id="i2">Two</button>
  </div>
</dialog>
<script>
  const launch = document.getElementById("launch");
  const dlg = document.getElementById("dlg");
  const btn = document.getElementById("open");
  const menu = document.getElementById("menu");
  const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
  launch.addEventListener("click", () => {
    if (!dlg.open) {
      dlg.showModal();
      launch.setAttribute("aria-expanded", "true");
      btn.focus();
    }
  });
  dlg.addEventListener("close", () => {
    menu.hidden = true;
    btn.setAttribute("aria-expanded", "false");
    launch.setAttribute("aria-expanded", "false");
    launch.focus();
  });
  dlg.addEventListener("cancel", (e) => {
    if (!menu.hidden) {
      e.preventDefault();
      menu.hidden = true;
      btn.setAttribute("aria-expanded", "false");
      btn.focus();
    }
  });
  btn.addEventListener("click", () => {
    const open = menu.hidden;
    menu.hidden = !open;
    btn.setAttribute("aria-expanded", String(open));
    if (open) items[0].focus();
  });
  menu.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); menu.hidden = true; btn.setAttribute("aria-expanded", "false"); btn.focus(); return; }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const idx = items.indexOf(document.activeElement);
      items[(idx + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus();
    }
  });
</script></body></html>`;
    await withServer(
      () => new Response(html, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      async (url) => {
        const report = await engine.verify({ url, viewports: ["800x600"], timeoutBudgetMs: 12_000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        const clipping = report.violations.filter((v) => v.code === "ANCESTOR_CLIPPING" || v.code === "OVERLAY_OCCLUDED");
        expect(clipping.map((v) => v.code)).toEqual(["ANCESTOR_CLIPPING"]);
        expect(clipping[0]?.measured.ancestorSelector).toBe("#dlg");
      },
    );
  }, 20_000);
  for (const position of ["fixed", "absolute"]) {
    checkPanel("a static menu escapes overflow via its " + position + " wrapper", menuPage({
      headerStyle: nearBottom + " overflow: hidden;",
      innerStyle: `position: ${position}; top: 48px; left: 8px;`,
      panelStyle: insetMenu,
    }), []);
  }

  test(`${browser}: restores the positioner if enabling panel hit testing throws`, async () => {
    const instance = await playwright[browser].launch();
    try {
      const page = await instance.newPage();
      await page.setContent(`<button id="open" aria-expanded="true" aria-controls="menu">Menu</button>
        <div data-slot="positioner" style="pointer-events:none!important">
          <div id="menu" role="menu" style="pointer-events:none">One</div>
        </div>`);
      await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
      const result = await page.evaluate(() => {
        const menu = document.getElementById("menu")!;
        const wrapper = menu.parentElement!;
        menu.style.setProperty = () => { throw new Error("blocked"); };
        try {
          window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
        } catch (error) {
          return [String(error), wrapper.style.pointerEvents, wrapper.style.getPropertyPriority("pointer-events")];
        }
      });
      expect(result).toEqual(["Error: blocked", "none", "important"]);
    } finally {
      await instance.close();
    }
  }, 15_000);

  test(`${browser}: catches fixed containing-block and paint-containment clipping and verifies 1-turn delta repair`, async () => {
    const fixedClipCases = [
      ["backdrop-filter", "position: relative; height: 64px; backdrop-filter: blur(8px); overflow: hidden;"],
      ["contain-paint", "position: relative; height: 64px; contain: paint;"],
      ["contain-layout", "position: relative; height: 64px; contain: layout; overflow: hidden;"],
      ["translate", "position: relative; height: 64px; translate: 0 0; overflow: hidden;"],
      ["will-change-transform", "position: relative; height: 64px; will-change: transform; overflow: hidden;"],
    ] as const;

    for (const [label, headerStyle] of fixedClipCases) {
      let broken = true;
      await withServer(
        () =>
          new Response(
            menuPage({
              headerStyle: broken ? headerStyle : "position: relative; height: 64px;",
              panelStyle: "position: fixed; top: 48px; left: 8px; width: 200px; height: 180px;",
            }),
            { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } },
          ),
        async (url) => {
          const before = await engine.verify({
            url,
            targetSelector: "#open",
            viewports: ["800x600"],
            timeoutBudgetMs: 5000,
          });
          expect(before.partial).toBeFalsy();
          const clipFindings = before.violations.filter((v) => v.code === "ANCESTOR_CLIPPING");
          expect(clipFindings.length, label).toBe(1);
          expect(clipFindings[0]!.measured.ancestorSelector, label).toBe("#hdr");
          expect(Number(clipFindings[0]!.measured.clippedByPx), label).toBeGreaterThan(100);

          broken = false;
          const after = await engine.verify({
            url,
            targetSelector: "#open",
            viewports: ["800x600"],
            timeoutBudgetMs: 5000,
          });
          expect(after.partial).toBeFalsy();
          expect(after.violations, label).toEqual([]);
          expect(after.delta?.fixed, label).toContain(clipFindings[0]!.id);
          expect(after.delta?.remaining, label).toEqual([]);
          expect(after.delta?.newlyIntroduced, label).toEqual([]);
        },
      );
    }
  }, 45_000);

  test(`${browser}: distinguishes axis-specific overflow-x: clip from actual horizontal clipping`, async () => {
    let brokenX = false;
    await withServer(
      () =>
        new Response(
          menuPage({
            headerStyle: brokenX
              ? "position: relative; width: 140px; height: 64px; overflow-x: clip; overflow-y: visible;"
              : "position: relative; width: 320px; height: 64px; overflow-x: clip; overflow-y: visible;",
            panelStyle: brokenX
              ? "position: absolute; top: 8px; left: 8px; width: 200px; height: 120px;"
              : "position: absolute; top: 48px; left: 8px; width: 200px; height: 180px;",
          }),
          { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } },
        ),
      async (url) => {
        const clean = await engine.verify({
          url,
          targetSelector: "#open",
          viewports: ["800x600"],
          timeoutBudgetMs: 5000,
        });
        expect(clean.partial).toBeFalsy();
        expect(clean.violations).toEqual([]);

        brokenX = true;
        const clipped = await engine.verify({
          url,
          targetSelector: "#open",
          viewports: ["800x600"],
          timeoutBudgetMs: 5000,
        });
        expect(clipped.partial).toBeFalsy();
        const clipFindings = clipped.violations.filter((v) => v.code === "ANCESTOR_CLIPPING");
        expect(clipFindings.length).toBe(1);
        expect(clipFindings[0]!.measured.ancestorSelector).toBe("#hdr");
        expect(Number(clipFindings[0]!.measured.clippedByPx)).toBeGreaterThan(50);
      },
    );
  }, 30_000);

  test(`${browser}: ignores static overflow:hidden for absolute panels and catches positioned ancestors`, async () => {
    let midRelative = false;
    await withServer(
      () =>
        new Response(
          menuPage({
            headerId: "mid",
            outerStyle: "position: relative; height: 320px;",
            headerStyle: midRelative
              ? "position: relative; height: 64px; overflow: hidden;"
              : "height: 64px; overflow: hidden;",
            panelStyle: "position: absolute; top: 48px; left: 8px; width: 200px; height: 180px;",
          }),
          { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } },
        ),
      async (url) => {
        const clean = await engine.verify({
          url,
          targetSelector: "#open",
          viewports: ["800x600"],
          timeoutBudgetMs: 5000,
        });
        expect(clean.partial).toBeFalsy();
        expect(clean.violations).toEqual([]);

        midRelative = true;
        const broken = await engine.verify({
          url,
          targetSelector: "#open",
          viewports: ["800x600"],
          timeoutBudgetMs: 5000,
        });
        expect(broken.partial).toBeFalsy();
        const clipFindings = broken.violations.filter((v) => v.code === "ANCESTOR_CLIPPING");
        expect(clipFindings.length).toBe(1);
        expect(clipFindings[0]!.measured.ancestorSelector).toBe("#mid");
      },
    );
  }, 30_000);

  test(`${browser}: preserves clean fixed/popover controls and aligns nested fixed-CB clipping with browser painting`, async () => {
    const cleanControls = [
      {
        label: "plain-overflow-fixed",
        html: menuPage({
          headerStyle: "position: relative; height: 64px; overflow: hidden;",
          panelStyle: "position: fixed; top: 48px; left: 8px; width: 200px; height: 180px;",
        }),
      },
      {
        label: "backdrop-without-overflow-fixed",
        html: menuPage({
          headerStyle: "position: relative; height: 64px; backdrop-filter: blur(8px);",
          panelStyle: "position: fixed; top: 48px; left: 8px; width: 200px; height: 180px;",
        }),
      },
      {
        label: "top-layer-popover-in-clipped-backdrop",
        html: menuPage({
          headerStyle: "position: relative; height: 64px; backdrop-filter: blur(8px); overflow: hidden;",
          panelStyle: "position: fixed; top: 48px; left: 8px; width: 200px; height: 180px;",
          usePopover: true,
        }),
      },
    ];

    for (const { label, html } of cleanControls) {
      await withServer(
        () => new Response(html, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
        async (url) => {
          const rep = await engine.verify({
            url,
            targetSelector: "#open",
            viewports: ["800x600"],
            timeoutBudgetMs: 5000,
          });
          expect(rep.partial, label).toBeFalsy();
          expect(rep.violations, label).toEqual([]);
        },
      );
    }

    // Outer overflow:hidden wrapping inner backdrop-filter:blur(8px) wrapping position:fixed:
    // Chromium & Firefox clip it at #hdr; WebKit paints it unclipped.
    await withServer(
      () =>
        new Response(
          menuPage({
            headerStyle: "position: relative; height: 64px; overflow: hidden;",
            innerStyle: "backdrop-filter: blur(8px); height: 64px;",
            panelStyle: "position: fixed; top: 48px; left: 8px; width: 200px; height: 180px;",
          }),
          { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } },
        ),
      async (url) => {
        const rep = await engine.verify({
          url,
          targetSelector: "#open",
          viewports: ["800x600"],
          timeoutBudgetMs: 5000,
        });
        expect(rep.partial).toBeFalsy();
        const clipFindings = rep.violations.filter((v) => v.code === "ANCESTOR_CLIPPING");
        if (browser === "webkit") {
          expect(rep.violations).toEqual([]);
        } else {
          expect(clipFindings.length).toBe(1);
          expect(clipFindings[0]!.measured.ancestorSelector).toBe("#hdr");
        }
      },
    );
  }, 45_000);

  // Chromium paints the overflow-clip-margin area of a transformed clipper but ignores clicks there. WebKit clips it away.
  for (const [transform, scale] of [
    ["transform: translate(0, 0)", 1], ["will-change: transform", 1], ["perspective: 500px", 1],
    ["animation: nudge 100s steps(1) infinite", 1], ["scale: 1.5; transform-origin: 0 0", 1.5], ["rotate: -4deg; transform-origin: 0 0; margin-top: 20px", 1],
  ] as const) for (const clip of ["overflow: clip", "contain: paint"]) {
    test(`${browser}: tells painted from clickable in the clip margin of "${clip}; ${transform}"`, async () => {
      const verify = async (height: number, margin: number) => {
        const html = menuPage({
          headerStyle: `position: relative; width: 300px; height: ${height}px; ${clip}; overflow-clip-margin: ${margin}px; ${transform};`,
          panelStyle: absoluteMenu,
        }).replace("<style>", "<style>@keyframes nudge { to { transform: translate(0, 1px) } }");
        let found: { selector: unknown; clippedByPx?: number; unclickableControls?: unknown; cause: string }[] = [];
        await withServer(
          () => new Response(html, { headers: { "Content-Type": "text/html" } }),
          async (url) => {
            const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
            expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
            expect(report.violations.map((v) => v.code).filter((code) => code !== "ANCESTOR_CLIPPING")).toEqual([]);
            found = report.violations.map((v) => ({
              selector: v.measured.ancestorSelector, cause: v.fixHint.cause, unclickableControls: v.measured.unclickableControls,
              ...(v.measured.clippedByPx === undefined ? {} : { clippedByPx: Number(v.measured.clippedByPx) }),
            }));
          },
        );
        return found;
      };
      const expectLoss = (found: Awaited<ReturnType<typeof verify>>, px: number) => {
        expect(found.map((v) => v.selector)).toEqual(["#hdr"]);
        expect(Math.abs((found[0]!.clippedByPx ?? NaN) - px * scale)).toBeLessThanOrEqual(3);
      };

      const buttonInMargin = await verify(120, 110);
      const emptyMargin = await verify(160, 70);
      const cutBelowMargin = await verify(160, 40);
      if (browser === "webkit") {
        expectLoss(buttonInMargin, 108);
        expectLoss(emptyMargin, 68);
        expectLoss(cutBelowMargin, 68);
        return;
      }
      if (browser === "chromium") {
        expect(buttonInMargin).toEqual([{
          selector: "#hdr", unclickableControls: 1, cause: expect.stringContaining("#i2 in the opened panel is visible but cannot be clicked"),
        }]);
      } else expect(buttonInMargin).toEqual([]);
      expect(emptyMargin).toEqual([]);
      expectLoss(cutBelowMargin, 28);
    }, 30_000);
  }
  test(`${browser}: real clicks agree with the clip-margin finding, and the page's styles come back`, async () => {
    const instance = await playwright[browser].launch();
    try {
      const page = await instance.newPage({ viewport: { width: 800, height: 600 } });
      await page.setContent(menuPage({
        headerStyle: "position: relative; height: 120px; overflow: clip; overflow-clip-margin: 110px; transform: translate(0, 0); transition: all 5s allow-discrete;",
        panelStyle: absoluteMenu,
      }));
      await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
      await page.click("#open");
      const result = await page.evaluate(() => {
        const hdr = document.getElementById("hdr")!;
        const state = () => {
          const { overflow, contain, clipPath, transitionProperty } = getComputedStyle(hdr);
          return JSON.stringify([overflow, contain, clipPath, transitionProperty, hdr.getAttribute("style"),
            document.adoptedStyleSheets.length, hdr.getAnimations().length]);
        };
        const before = state();
        const { findings } = window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false);
        (window as unknown as { clicked: string[] }).clicked = [];
        document.addEventListener("click", (e) => (window as unknown as { clicked: string[] }).clicked.push((e.target as Element).id));
        return {
          restored: state() === before,
          unclickable: findings.filter((f: { measured: Record<string, unknown> }) => f.measured.unclickableControls === 1).length,
          centers: ["i1", "i2"].map((id) => {
            const r = document.getElementById(id)!.getBoundingClientRect();
            return [r.left + r.width / 2, r.top + r.height / 2] as const;
          }),
        };
      });
      for (const [x, y] of result.centers) await page.mouse.click(x, y);
      const clicked = await page.evaluate(() => (window as unknown as { clicked: string[] }).clicked);
      expect(result.restored).toBe(true);
      expect(clicked.includes("i1")).toBe(true);
      expect(clicked.includes("i2")).toBe(browser === "firefox");
      expect(result.unclickable).toBe(browser === "chromium" ? 1 : 0);
    } finally {
      await instance.close();
    }
  }, 30_000);
  test(`${browser}: an ARIA item without a tab stop in the clip margin is named as unclickable`, async () => {
    const html = menuPage({
      headerStyle: "position: relative; height: 120px; overflow: clip; overflow-clip-margin: 110px; transform: translate(0, 0);",
      panelStyle: absoluteMenu,
    }).replace('<button role="menuitem" id="i2">Two</button>', '<div role="menuitem" id="i2" style="height: 44px">Two</div>');
    await withServer(
      () => new Response(html, { headers: { "Content-Type": "text/html" } }),
      async (url) => {
        const report = await engine.verify({ url, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 8000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        const clipping = report.violations.filter((v) => v.code === "ANCESTOR_CLIPPING").map((v) => v.measured.unclickableControls ?? "clipped");
        expect(clipping).toEqual(browser === "chromium" ? [1] : browser === "webkit" ? ["clipped"] : []);
      },
    );
  }, 15_000);
}

test("chromium: the clip-path that replaces a clip margin covers the pixels that Chromium paints", async () => {
  const instance = await playwright.chromium.launch();
  try {
    const page = await instance.newPage({ viewport: { width: 500, height: 400 } });
    for (const style of [
      "border-radius: 0; overflow: clip; overflow-clip-margin: 20px; transform: translate(0, 0)",
      "border-radius: 12px; border: 18px solid transparent; overflow: clip; overflow-clip-margin: 45px; will-change: transform",
      "border-radius: 0 80px 20px 5px / 10px 30px 90px 0; border: 4px solid transparent; contain: paint; overflow-clip-margin: border-box 45px; rotate: 7deg",
      "border-radius: 10% 40%; border: 4px solid transparent; padding: 30px; contain: content; overflow-clip-margin: content-box 20px; scale: 1.2",
      "border-radius: 9999px; padding: 10px; overflow: clip; overflow-clip-margin: 5px; transform: translate(0, 0)",
    ]) {
      await page.setContent(`<!doctype html><style>
        body { margin: 0; background: #fff }
        #open { position: fixed; right: 0; bottom: 0 }
        #clip { position: absolute; box-sizing: border-box; left: 120px; top: 100px; width: 220px; height: 150px; ${style} }
        #menu { position: absolute; left: -100px; top: -90px; width: 420px; height: 330px; background: #000 }
      </style><button id="open" aria-expanded="true" aria-controls="menu" aria-haspopup="menu">Menu</button><div id="clip"><div id="menu" role="menu"></div></div>`);
      await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
      const native = (await page.screenshot()).toString("base64");
      const declarations = await page.evaluate(() => {
        const sheets: string[] = [];
        const replaceSync = CSSStyleSheet.prototype.replaceSync;
        CSSStyleSheet.prototype.replaceSync = function (text) { sheets.push(text); replaceSync.call(this, text); };
        try { window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false); }
        finally { CSSStyleSheet.prototype.replaceSync = replaceSync; }
        const sheet = sheets.find((text) => text.includes("clip-path")) ?? "";
        const block = sheet.slice(sheet.lastIndexOf("{") + 1, sheet.lastIndexOf("}"));
        document.getElementById("clip")!.style.cssText += block;
        return block;
      });
      expect(declarations, style).toContain("clip-path");
      const replaced = (await page.screenshot()).toString("base64");
      const { differing, black } = await page.evaluate(async (images) => {
        const [a, b] = await Promise.all(images.map(async (data) => {
          const image = new Image();
          image.src = "data:image/png;base64," + data;
          await image.decode();
          const context = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }).getContext("2d")!;
          context.drawImage(image, 0, 0);
          return context.getImageData(0, 0, image.width, image.height).data;
        }));
        let differing = 0, black = 0;
        for (let i = 0; i < a!.length; i += 4) {
          if (Math.abs(a![i]! - b![i]!) > 128) differing++;
          if (a![i]! < 128) black++;
        }
        return { differing, black };
      }, [native, replaced]);
      expect(black, style).toBeGreaterThan(5000);
      expect(differing, style).toBe(0);
    }
  } finally {
    await instance.close();
  }
}, 30_000);

test("chromium: an error while the replacement clip is on leaves the page as it was", async () => {
  const instance = await playwright.chromium.launch();
  try {
    const page = await instance.newPage({ viewport: { width: 800, height: 600 } });
    await page.setContent(menuPage({
      headerStyle: "position: relative; height: 120px; overflow: clip; overflow-clip-margin: 110px; transform: translate(0, 0);",
      panelStyle: "position: absolute; top: 48px; left: 8px; width: 200px; height: 180px;",
    }));
    await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
    await page.click("#open");
    const result = await page.evaluate(() => {
      const header = document.getElementById("hdr")!;
      const original = Element.prototype.getBoundingClientRect;
      let thrown = 0;
      Element.prototype.getBoundingClientRect = function () {
        if (getComputedStyle(header).clipPath !== "none") {
          thrown++;
          throw new Error("layout read failed");
        }
        return original.call(this);
      };
      try { window.__kikuProbe.inspectOpenPanel("#open", "aria", "menu", false); } catch {}
      finally { Element.prototype.getBoundingClientRect = original; }
      const { overflow, clipPath } = getComputedStyle(header);
      return { thrown: thrown > 0, overflow, clipPath, sheets: document.adoptedStyleSheets.length };
    });
    expect(result).toEqual({ thrown: true, overflow: "clip", clipPath: "none", sheets: 0 });
  } finally {
    await instance.close();
  }
}, 30_000);
