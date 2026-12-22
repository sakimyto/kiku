import { describe, expect, test } from "bun:test";
import { browsers, overlay, overlayChecks } from "./overlay-page.ts";

for (const browser of browsers) {
  const { engine, check } = overlayChecks(browser);

  describe(`${browser}: focus may enter a dialog late or on an element around it`, () => {
    check("focus moves in after 200 ms",
      { modal: true, escape: "shut()", enter: "setTimeout(() => panel.firstElementChild.focus(), 200)",
        setup: "panel.addEventListener('keydown', e => { if (e.key === 'Tab') e.preventDefault(); });" }, []);
    check("focus moves in when a 300 ms transition ends",
      { modal: true, escape: "shut()", css: "#panel { transition: opacity 300ms } #panel.in { opacity: .99 } #panel:not(.in) { opacity: .9 }",
        enter: "panel.offsetWidth; panel.classList.add('in'); panel.ontransitionend = () => panel.firstElementChild.focus();",
        setup: "panel.addEventListener('keydown', e => { if (e.key === 'Tab') e.preventDefault(); });" }, ["REDUCED_MOTION_IGNORED"]);
    check("focus moves in only after 900 ms",
      { modal: true, on: "document", escape: "shut()", enter: "setTimeout(() => panel.firstElementChild.focus(), 900)" }, ["FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE"]);
    const keepTab = "panel.addEventListener('keydown', e => { if (e.key === 'Tab') e.preventDefault(); });";
    check("focus moves in after 150 ms and out again after 290 ms",
      { modal: true, on: "document", escape: "shut()", setup: keepTab,
        enter: "setTimeout(() => panel.firstElementChild.focus(), 150); setTimeout(() => after.focus(), 290);" }, ["FOCUS_NOT_MOVED_IN"]);
    check("focus moves in after 200 ms while a long timer runs",
      { modal: true, escape: "shut()", setup: keepTab, enter: "setTimeout(() => panel.firstElementChild.focus(), 200); setTimeout(() => {}, 4000);" }, []);
    for (const [what, condition] of [["the first time", "!sessionStorage.opened"], ["every time", "true"]] as const) {
      check(`the page navigates away after 300 ms ${what} without moving focus in`,
        { modal: true, on: "document", escape: "shut()", setup: keepTab,
          enter: `if (${condition}) { sessionStorage.opened = "yes"; setTimeout(() => location.assign("/next"), 300); }` }, ["FOCUS_NOT_MOVED_IN"]);
    }
    check("a dialog without focus closes by itself after 300 ms and ignores Escape",
      { modal: true, escape: "", setup: keepTab, enter: "setTimeout(shut, 300)" }, ["ESCAPE_NOT_CLOSED", "FOCUS_NOT_MOVED_IN"]);
    check("focus never moves in",
      { modal: true, on: "document", escape: "shut()", enter: "" }, ["FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE"]);
    check("focus never moves in and does not return after Tab",
      { modal: true, on: "document", escape: "panel.hidden = true", enter: "" }, ["FOCUS_NOT_MOVED_IN", "FOCUS_NOT_RESTORED", "FOCUS_TRAP_ESCAPE"]);

    const around = "const around = panel.parentNode; around.addEventListener('keydown', e => { if (e.key === 'Tab') e.preventDefault(); });";
    check("focus is on an element that holds only the dialog",
      { modal: true, wrap: ['<div tabindex="-1">', "</div>"], on: "document", escape: "shut()", enter: "panel.parentNode.focus()", setup: around }, []);
    check("only every second visit moves the focus, and it uses up what the first one left",
      { modal: true, viewports: ["800x600", "680x600"], on: "document", escape: "shut()",
        // Chromium visits both viewports at once. Let the narrow one come second.
        before: `<script>if (innerWidth < 700) document.write('<script src="/late.js"><\\/script>')</script>`, enter: "if (!returning) panel.firstChild.focus()",
        setup: "const returning = localStorage.getItem('next'); if (returning) localStorage.removeItem('next'); else localStorage.setItem('next', '1');" }, ["FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE"]);
    check("the focus comes in and is taken out again by a timer that a later frame started",
      { modal: true, on: "document", escape: "shut()", setup: "panel.addEventListener('keydown', e => { if (e.key === 'Tab') e.preventDefault(); });",
        enter: "setTimeout(() => panel.firstChild.focus(), 150); requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => after.focus(), 290)));" }, ["FOCUS_NOT_MOVED_IN"]);
    check("the element around the dialog is a link",
      { modal: true, wrap: ['<a href="/other" tabindex="-1" aria-label="Other">', "</a>"], content: "Confirm your order", on: "document", escape: "shut()", enter: "panel.parentNode.focus()",
        setup: "panel.parentNode.addEventListener('keydown', e => { if (e.key === 'Tab') e.preventDefault(); });" }, ["FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE"]);
    check("a backdrop that takes clicks stands beside the dialog",
      { modal: true, wrap: ['<div tabindex="-1"><div hidden style="position:fixed;inset:0;background:#0003"></div>', "</div>"], on: "document",
        escape: "panel.previousElementSibling.hidden = true; shut();", enter: "panel.previousElementSibling.hidden = false; panel.parentNode.focus();", setup: around }, ["FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE"]);
    check("Tab leaves the element that holds only the dialog",
      { modal: true, wrap: ['<div tabindex="-1">', "</div>"], on: "document", escape: "shut()", enter: "panel.parentNode.focus()" }, ["FOCUS_TRAP_ESCAPE"]);
    check("a part beside the dialog is not rendered",
      { modal: true, wrap: ['<div tabindex="-1"><p hidden>Saved</p>', "</div>"], on: "document", escape: "shut()", enter: "panel.parentNode.focus()", setup: around }, []);
    for (const [what, beside] of [
      ["an embedded page", '<iframe title="Form" srcdoc="<input aria-label=Name>"></iframe>'],
      ["text", "<p>Order summary</p>"],
      ["text without a box of its own", '<span style="display:contents">Order summary</span>'],
      ["generated text", '<div class="said"></div>'],
      ["text that sticks out of a box without height", '<span style="display:block;height:0;position:relative;top:250px">Order summary</span>'],
      ["a box that a script made clickable", '<div class="box"></div>'],
      ["generated content without text", '<div class="bar"></div>'],
      ["a clickable box", '<div role="button" onclick="after.focus()" style="width:80px;height:44px"></div>'],
    ] as const) {
      check(`the element holds ${what} besides the dialog`,
        { modal: true, wrap: [`<main tabindex="-1">${beside}`, "</main>"], on: "document", escape: "shut()", enter: "panel.parentNode.focus()", setup: around, css: "iframe, main > p, main > [role=button] { margin-top: 200px } .said::before { content: 'Order summary' } .box { position: absolute; top: 300px; width: 80px; height: 50px; background: red } .bar::before { content: ''; position: absolute; top: 300px; width: 80px; height: 50px; background: red }" },
        ["FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE"]);
    }
    check("focus is on an element that holds other controls too",
      { modal: true, wrap: ['<main tabindex="-1"><button>Outside</button>', "</main>"], on: "document", escape: "shut()", enter: "panel.parentNode.focus()", setup: around },
      ["FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE"]);
    for (const [what, finding, enter] of [
      ["keeps the focus out of the dialog", "FOCUS_NOT_MOVED_IN #panel", "panel.dataset.open = ''; if (!compact) panel.firstChild.focus();"],
      ["keeps the focus out of a dialog that takes it late", "FOCUS_NOT_MOVED_IN #panel", "panel.dataset.open = ''; if (!compact) setTimeout(() => panel.firstChild.focus(), 200);"],
      ["makes the dialog ignore Escape", "ESCAPE_NOT_CLOSED #panel", "panel.dataset.open = ''; panel.firstChild.focus(); if (compact) panel.dataset.stuck = '';"],
      ["makes the trigger open another dialog", "FOCUS_NOT_MOVED_IN #other", "if (compact) { panel.hidden = true; other.hidden = false; other.dataset.open = ''; } else panel.dataset.open = '', setTimeout(() => panel.firstChild.focus(), 200);"],
    ] as const) {
      test(`a dialog that was opened before ${what}`, async () => {
        const html = overlay({
          modal: true, on: "document", escape: "if (!menu.hidden) { menu.hidden = true; view.focus(); } else if (!('stuck' in panel.dataset)) { shut(); other.hidden = true; delete panel.dataset.open; }", enter,
          before: `<button id="view" aria-haspopup="dialog" aria-controls="menu">View</button><div id="menu" role="dialog" aria-modal="true" aria-label="View" hidden style="position:absolute;top:60px;background:#fff"><button>Compact</button></div>`,
          wrap: ["", '<div id="other" role="dialog" aria-modal="true" aria-label="Compact settings" hidden style="position:absolute;top:60px;background:#fff"><button>One</button></div>'],
          setup: "let compact = false; view.onclick = () => { menu.hidden = false; compact = true; menu.firstChild.focus(); }; trigger.removeAttribute('aria-controls');",
        });
        const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(html, { headers: { "content-type": "text/html" } }) });
        try {
          const report = await engine.verify({ url: server.url.href, viewports: ["800x600"], timeoutBudgetMs: 8000 });
          expect(report.violations.map(v => `${v.code} ${v.target.selector}`)).toContain(finding);
        } finally {
          server.stop(true);
        }
      }, 20_000);
    }
    for (const [what, finding, first] of [
      ["a dialog that takes the focus at once", "FOCUS_NOT_MOVED_IN #panel", ""],
      ["another dialog", "FOCUS_NOT_MOVED_IN #before", "trigger.setAttribute('aria-controls', 'before'); trigger.onclick = () => { before.hidden = false; };"],
    ] as const) {
      test(`the server answers the next visit with ${what}`, async () => {
        const page = (enter: string, setup: string) => overlay({ modal: true, on: "document", escape: "shut(); before.hidden = true;", enter, setup,
          before: '<div id="before" role="dialog" aria-modal="true" aria-label="Before" hidden style="position:absolute;top:60px;background:#fff"><button>One</button></div>' });
        let visits = 0;
        const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(visits++ ? page(first ? "setTimeout(() => panel.firstChild.focus(), 200)" : "panel.firstChild.focus()", "") : page("", first),
          { headers: { "content-type": "text/html" } }) });
        try {
          const report = await engine.verify({ url: server.url.href, targetSelector: "#trigger", viewports: ["800x600"], timeoutBudgetMs: 8000 });
          expect(report.violations.map(v => `${v.code} ${v.target.selector}`)).toContain(finding);
        } finally {
          server.stop(true);
        }
      }, 20_000);
    }
  });
}
