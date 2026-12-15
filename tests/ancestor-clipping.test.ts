import { afterAll, expect, test } from "bun:test";
import { KikuOracleEngine } from "../src/oracle.ts";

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
}: {
  headerId?: string;
  headerStyle: string;
  outerStyle?: string;
  innerStyle?: string;
  panelStyle: string;
  usePopover?: boolean;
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
  const headerHtml = `<header id="${headerId}" style="${headerStyle}">
    <button id="open" type="button" ${triggerAttrs}>Menu</button>
    ${wrappedMenu}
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
      menu.hidden = !open;
      btn.setAttribute("aria-expanded", String(open));
      if (open) items[0].focus();
    });
  }
  menu.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!isPopover) {
        menu.hidden = true;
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
}
