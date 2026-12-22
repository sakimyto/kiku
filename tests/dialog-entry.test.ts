import { describe } from "bun:test";
import { browsers, overlayChecks } from "./overlay-page.ts";

for (const browser of browsers) {
  const { check } = overlayChecks(browser);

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
      { modal: true, viewports: ["800x600", "680x600"], on: "document", escape: "shut()", enter: "if (!returning) panel.firstChild.focus()",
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
  });
}
