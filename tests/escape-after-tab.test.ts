import { describe, expect, test } from "bun:test";
import type { Browser, BrowserContext } from "playwright-core";
import type { ViolationCode } from "../src/types.ts";
import { browsers, type Overlay, overlay, overlayChecks } from "./overlay-page.ts";

for (const browser of browsers) {
  const { engine, codes, check } = overlayChecks(browser);

  describe(`${browser}: Escape starts from where opening the dialog put focus`, () => {
    check("a dialog that lets Tab out still closes on Escape",
      { modal: true, escape: "shut()" }, ["FOCUS_TRAP_ESCAPE"]);
    check("a dialog without tab stops keeps the focus it was given",
      { modal: true, escape: "shut()", enter: "panel.focus()", setup: "panel.tabIndex = -1; panel.textContent = 'Saved';" }, ["FOCUS_TRAP_ESCAPE"]);
    check("a dialog that lets Tab out and ignores Escape has both errors",
      { modal: true, escape: "" }, ["ESCAPE_NOT_CLOSED", "FOCUS_TRAP_ESCAPE"]);
    const draft = "panel.innerHTML = '<input aria-label=\"Draft\">'; const draft = panel.firstChild;";
    const clearFirst = "if (draft.value) draft.value = ''; else shut();";
    check("a field that Escape clears first, emptied when focus leaves it",
      { modal: true, escape: clearFirst, setup: `${draft} draft.onblur = () => { draft.value = ''; };`,
        enter: "draft.value = 'text'; draft.focus();" }, ["ESCAPE_NOT_CLOSED", "FOCUS_TRAP_ESCAPE"]);
    check("a field that Escape clears first, emptied when focus comes back",
      { modal: true, on: "document", escape: clearFirst, setup: `${draft} draft.onfocus = () => { draft.value = ''; };`,
        enter: "draft.focus(); draft.value = 'text';" }, ["ESCAPE_NOT_CLOSED", "FOCUS_TRAP_ESCAPE"]);
    check("fields that Escape clears first, emptied when focus leaves them, are full again on a new visit",
      { modal: true, escape: "if (draft.value || keep.checked || size.value === 'L' || note.value) empty(); else shut();",
        content: '<input aria-label="Draft" value="text"><input type="checkbox" aria-label="Keep" checked><select aria-label="Size"><option>S</option><option selected>L</option></select><textarea aria-label="Note">text</textarea>',
        setup: `const [draft, keep, size, note] = panel.children; const empty = () => { draft.value = note.value = ''; keep.checked = false; size.value = 'S'; }; panel.addEventListener('focusout', e => { if (!panel.contains(e.relatedTarget)) empty(); });`,
        enter: "draft.focus();" }, ["ESCAPE_NOT_CLOSED", "FOCUS_TRAP_ESCAPE"]);
    check("a dialog that lets Tab out and fades away in 200 ms",
      { modal: true, css: "#panel { transition: opacity 200ms linear }", escape: "panel.style.opacity = 0; panel.ontransitionend = shut;" }, ["FOCUS_TRAP_ESCAPE", "REDUCED_MOTION_IGNORED"]);
    check("a dialog that lets Tab out and closes 600 ms after Escape has both errors",
      { modal: true, on: "document", escape: "setTimeout(shut, 600)" }, ["ESCAPE_NOT_CLOSED", "FOCUS_TRAP_ESCAPE"]);
    check("a dialog that opens only once gives no answer for a returning visitor",
      { modal: true, escape: "shut()", enter: "if (localStorage.seen) { panel.hidden = true; return; } localStorage.seen = 1; panel.firstElementChild.focus();" }, ["ESCAPE_NOT_CLOSED", "FOCUS_TRAP_ESCAPE"]);
    for (const [where, returning, visit] of [
      ["a cookie", "document.cookie.includes('seen')", "document.cookie = 'seen=1'"],
      ["the local storage", "localStorage.seen", "localStorage.seen = 1"],
      ["the session storage", "sessionStorage.seen", "sessionStorage.seen = 1"],
    ] as const) {
      check(`a dialog ignores Escape for a returning visitor, known by ${where}`,
        { modal: true, setup: `const returning = ${returning};`, enter: `${visit}; panel.firstElementChild.focus();`, escape: "if (!returning) shut();" }, ["ESCAPE_NOT_CLOSED", "FOCUS_TRAP_ESCAPE"]);
    }
    for (const leave of ["document.cookie = 'id=1'", "localStorage.id = 1", "sessionStorage.id = 1", "indexedDB.open('id')", "caches.open('id')"]) {
      check(`a page that leaves something in the browser gives no second answer: ${leave}`,
        { modal: true, escape: "shut()", setup: leave }, ["ESCAPE_NOT_CLOSED", "FOCUS_TRAP_ESCAPE"]);
    }
    check("a page that only reads what a visit may have left lets Tab out and closes on Escape",
      { modal: true, escape: "shut()", setup: "document.cookie.includes('id'); localStorage.getItem('theme'); sessionStorage.id;" }, ["FOCUS_TRAP_ESCAPE"]);
    const tip = '<button>OK</button><p id="tip">First visit</p>';
    check("Escape first closes a tip, and opening the dialog changes the hash",
      { modal: true, on: "document", hash: "#home", content: tip, setup: "const tip = document.getElementById('tip');",
        enter: "location.hash = 'edit'; panel.firstChild.focus();", escape: "if (!tip.hidden) tip.hidden = true; else shut();" }, ["ESCAPE_NOT_CLOSED", "FOCUS_TRAP_ESCAPE"]);
    check("Escape first closes a tip that stays closed for the session",
      { modal: true, on: "document", content: tip, setup: "const tip = document.getElementById('tip');",
        enter: "tip.hidden = Boolean(sessionStorage.dismissed); panel.firstChild.focus();",
        escape: "if (!tip.hidden) { tip.hidden = true; sessionStorage.dismissed = '1'; } else shut();" }, ["ESCAPE_NOT_CLOSED", "FOCUS_TRAP_ESCAPE"]);
    check("a second Escape would leave the page",
      { modal: true, on: "document", setup: "let count = 0;", escape: "if (++count === 2) location.assign('/next');" }, ["ESCAPE_NOT_CLOSED", "FOCUS_TRAP_ESCAPE"]);
    for (const path of ["/start", "/script"] as const) {
      check(`a redirect by ${path} sets the cookie that makes the dialog ignore Escape`,
        { modal: true, path, escape: "if (!document.cookie.includes('active=1')) shut();" }, ["ESCAPE_NOT_CLOSED", "FOCUS_TRAP_ESCAPE"]);
    }
    check("a dialog behind a redirect lets Tab out and closes on Escape",
      { modal: true, path: "/moved", escape: "shut()" }, ["FOCUS_TRAP_ESCAPE"]);
    check("a page that has a new address on each visit gives no second answer",
      { modal: true, escape: "shut()", setup: "history.replaceState(null, '', '/?visit=' + performance.timeOrigin);" }, ["ESCAPE_NOT_CLOSED", "FOCUS_TRAP_ESCAPE"]);
    for (const [name, enter] of [
      ["the page removes the trigger", "setTimeout(() => trigger.remove(), 350);"],
      ["the dialog closes by itself", "setTimeout(shut, 350);"],
      ["the page removes the dialog", "setTimeout(() => panel.remove(), 350);"],
    ] as const) {
      check(`a dialog that ignores Escape does not pass because ${name} after 350 ms`,
        { modal: true, enter, escape: "" }, ["ESCAPE_NOT_CLOSED", "FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE"]);
    }
    check("a dialog that ignores Escape does not pass because Escape removes the trigger",
      { modal: true, escape: "trigger.remove();" }, ["ESCAPE_NOT_CLOSED", "FOCUS_TRAP_ESCAPE"]);
    check("a request at startup that Kiku blocks on later visits makes the dialog ignore Escape",
      { modal: true, setup: "let busy = false; fetch('/session', { method: 'POST' }).then(reply => reply.text()).then(text => { busy = text !== ''; });", escape: "if (!busy) shut();" }, ["ESCAPE_NOT_CLOSED", "FOCUS_TRAP_ESCAPE"]);
    check("a cookie that is set only after the dialog has closed counts too",
      { modal: true, escape: "shut()", setup: "trigger.addEventListener('focus', () => setTimeout(() => { document.cookie = 'id=1'; }, 1));" }, ["ESCAPE_NOT_CLOSED", "FOCUS_TRAP_ESCAPE"]);
    check("an error that the page throws while Kiku looks again is not reported",
      { modal: true, on: "document", escape: "shut()", enter: "setTimeout(() => panel.firstElementChild.focus(), 200); setTimeout(() => { throw new Error('Late'); }, 800);" }, ["FOCUS_TRAP_ESCAPE"]);
    check("the control that had the focus is replaced when the focus leaves",
      { modal: true, escape: "shut()", setup: "panel.firstChild.onblur = () => panel.firstChild.replaceWith(panel.firstChild.cloneNode(true));" }, ["FOCUS_TRAP_ESCAPE"]);
  });

  test(`${browser}: a visit that ends on another origin does not show what it left behind`, async () => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: request => new Response(new URL(request.url).pathname === "/" ? html : "<!doctype html><title>Next</title><p>Next</p>",
      { headers: { "content-type": "text/html" } }) });
    const html = overlay({ modal: true, escape: "if (!returning) shut();", setup: "const returning = localStorage.seen;",
      wrap: ["", `<button aria-haspopup="dialog" onclick="localStorage.seen = 1; location.assign('http://localhost:${server.port}/next')">Leave</button>`] });
    try {
      const report = await engine.verify({ url: server.url.href, viewports: ["800x600", "680x600"], timeoutBudgetMs: 8000 });
      expect(report.violations.map(v => `${v.code} ${v.target.selector}`)).toContain("ESCAPE_NOT_CLOSED #panel");
    } finally {
      server.stop(true);
    }
  }, 20_000);

  test(`${browser}: only a doubtful finding gets another visit, which presses each key anew`, async () => {
    const report = `trigger.addEventListener("click", () => console.debug("op:click"), true);
      addEventListener("keydown", e => console.debug("op:" + e.key), true);`;
    const operations = async (page: Overlay, expected: ViolationCode[]) => {
      const visits: string[][] = [];
      const observe = (context: BrowserContext) => {
        const operations: string[] = [];
        context.on("console", message => {
          if (message.text().startsWith("op:") && operations.push(message.text().slice(3)) === 1) visits.push(operations);
        });
      };
      const instance = await engine.ensureBrowser() as Browser;
      instance.on("context", observe);
      try {
        expect(await codes(overlay(page))).toEqual(expected);
      } finally {
        instance.off("context", observe);
      }
      return visits;
    };
    const dialog = { modal: true, escape: "shut()", setup: report };
    const [leaky, second, ...more] = await operations(dialog, ["FOCUS_TRAP_ESCAPE"]);
    expect(leaky!.filter(o => o === "Escape")).toEqual(["Escape"]);
    expect(leaky).toContain("Tab");
    // WebKit opens the dialog with Enter.
    expect(second!.filter(o => o !== "Enter")).toEqual(["click", "Escape"]);
    expect(more).toEqual([]);
    expect(await operations({ ...dialog, setup: report + "panel.addEventListener('keydown', e => { if (e.key === 'Tab') e.preventDefault(); });" }, []))
      .toHaveLength(1);
  }, 30_000);
}
