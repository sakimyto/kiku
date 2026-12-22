import { describe, expect, test } from "bun:test";
import { browsers, overlay, overlayChecks } from "./overlay-page.ts";

// Real defects that main reports and the second attempt (e37b61d) drops. Found by its independent review.
for (const browser of browsers) {
  const { engine, check } = overlayChecks(browser);
  const modal = { modal: true, on: "document" as const, escape: "shut()" };

  describe(`${browser}: counterexamples to the second attempt`, () => {
    check("A: a visit without a doubt leaves a mark, and the next visit uses it up",
      { ...modal, viewports: ["800x600", "680x600"],
        before: `<script>if (innerWidth < 700) document.write('<script src="/late.js"><\\/script>')</script>`,
        setup: "const seen = innerWidth < 700 && localStorage.getItem('next'); if (innerWidth >= 700) localStorage.setItem('next', '1'); else localStorage.removeItem('next');",
        enter: "if (innerWidth >= 700) panel.firstChild.focus(); else if (!seen) setTimeout(() => panel.firstChild.focus(), 200);" },
      ["FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE"]);

    test("A: the second look ends after the budget", async () => {
      const html = overlay({ ...modal, enter: "setTimeout(() => { const end = performance.now() + 1400; while (performance.now() < end); panel.firstChild.focus(); }, 400);",
        setup: "panel.addEventListener('keydown', e => { if (e.key === 'Tab') e.preventDefault(); });" });
      const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(html, { headers: { "content-type": "text/html" } }) });
      try {
        const report = await engine.verify({ url: server.url.origin, targetSelector: "#trigger", viewports: ["800x600"], timeoutBudgetMs: 1500 });
        expect(report.violations.map(v => v.code)).toContain("FOCUS_NOT_MOVED_IN");
      } finally { server.stop(true); }
    }, 20_000);

    check("B: the page is busy at 500 ms and moves the focus at 730 ms",
      { ...modal, setup: "panel.addEventListener('keydown', e => { if (e.key === 'Tab') e.preventDefault(); });",
        enter: "setTimeout(() => { const end = performance.now() + 330; while (performance.now() < end); panel.firstChild.focus(); }, 400);" }, ["FOCUS_NOT_MOVED_IN"]);

    check("C: a closed shadow root on the element around the dialog holds a button that has the focus",
      { ...modal, wrap: ['<div id="around" tabindex="-1">', "</div>"],
        setup: "const around = document.getElementById('around'), root = around.attachShadow({ mode: 'closed' }); root.innerHTML = '<button>Outside</button><slot></slot>'; around.addEventListener('keydown', e => { if (e.key === 'Tab') e.preventDefault(); });",
        enter: "root.firstChild.focus();" }, ["FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE"]);

    check("D: Escape takes the focus out of the field, and a timer puts it back",
      { on: "document", before: '<input id="field" aria-label="City">', enter: "field.focus()",
        setup: "const field = document.getElementById('field'); trigger.onmousedown = e => e.preventDefault();",
        escape: "panel.hidden = true; after.focus(); setTimeout(() => field.focus(), 100);" }, ["FOCUS_NOT_RESTORED"]);

    if (browser === "chromium") for (const [name, item] of [
      ["label", '<label for="pref" style="display:block;height:44px">Subscribe</label>'],
      ["element with a click handler set by a script", '<div class="act" style="height:44px">Subscribe</div>'],
    ] as const) {
      test(`F: a ${name} in the painted margin of a transformed clipper takes no clicks`, async () => {
        const page = (transform: string) => `<!doctype html><html lang="en"><title>Clip</title><style>
          body { margin: 0; font: 16px sans-serif; color: #111; background: #fff } button { min-width: 80px; min-height: 44px; color: #111; background: #fff; border: 1px solid #111 }
          header { position: relative; height: 105px; overflow: clip; overflow-clip-margin: 130px; ${transform} }
          #panel { position: absolute; top: 48px; left: 8px; width: 200px; background: #fff } #panel[hidden] { display: none }</style>
          <header id="hdr"><button id="trigger" aria-haspopup="menu" aria-controls="panel">Open</button>
          <div id="panel" role="menu" hidden><button role="menuitem">One</button>${item}</div></header><input type="checkbox" id="pref" hidden>
          <p id="out" style="margin-top:200px">0</p><script>
          const trigger = document.getElementById("trigger"), panel = document.getElementById("panel"), out = document.getElementById("out");
          trigger.onclick = () => { panel.hidden = false; panel.firstElementChild.focus(); };
          panel.onkeydown = e => { if (e.key === "Escape") { panel.hidden = true; trigger.focus(); } };
          panel.lastElementChild.addEventListener("click", () => { out.textContent = "1"; });</script></html>`;
        let html = "";
        const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(html, { headers: { "content-type": "text/html" } }) });
        const context = await (await engine.ensureBrowser()).newContext({ viewport: { width: 800, height: 600 } });
        try {
          // Without kiku: a real click reaches the item only when the clipper has no transform.
          const clicks: string[] = [];
          for (const transform of ["", "transform: translate(0, 0);"]) {
            html = page(transform);
            const tab = await context.newPage();
            await tab.goto(server.url.origin);
            await tab.click("#trigger");
            await tab.mouse.click(60, 131);
            clicks.push((await tab.textContent("#out"))!);
            await tab.close();
          }
          expect(clicks).toEqual(["1", "0"]);
          const report = await engine.verify({ url: server.url.origin, targetSelector: "#trigger", viewports: ["800x600"], timeoutBudgetMs: 8000 });
          expect(report.violations.map(v => v.code)).toContain("ANCESTOR_CLIPPING");
        } finally { await context.close(); server.stop(true); }
      }, 20_000);
    }
  });
}
