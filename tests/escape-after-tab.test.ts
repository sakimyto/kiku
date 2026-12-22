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
    check("a page that only counts its visitors lets Tab out and closes on Escape",
      { modal: true, escape: "shut()", setup: "document.cookie = 'id=' + Math.random(); localStorage.id ??= Math.random(); sessionStorage.at = Date.now();" }, ["FOCUS_TRAP_ESCAPE"]);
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
      check(`a dialog behind a redirect by ${path} lets Tab out and closes on Escape`,
        { modal: true, path, escape: "shut()" }, ["FOCUS_TRAP_ESCAPE"]);
    }
    check("a page that has a new address on each visit gives no second answer",
      { modal: true, escape: "shut()", setup: "history.replaceState(null, '', '/?visit=' + performance.timeOrigin);" }, ["ESCAPE_NOT_CLOSED", "FOCUS_TRAP_ESCAPE"]);
    check("the control that had the focus is replaced when the focus leaves",
      { modal: true, escape: "shut()", setup: "panel.firstChild.onblur = () => panel.firstChild.replaceWith(panel.firstChild.cloneNode(true));" }, ["FOCUS_TRAP_ESCAPE"]);
  });

  test(`${browser}: only a doubtful finding gets more visits, by a new and a returning visitor, who press each key anew`, async () => {
    const report = `const first = !document.cookie && !localStorage.length && !sessionStorage.length;
      document.cookie = "seen=1"; localStorage.seen = sessionStorage.seen = 1;
      trigger.addEventListener("click", () => console.debug("op:click:" + first), true);
      addEventListener("keydown", e => console.debug("op:" + e.key + ":" + first), true);`;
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
    const [leaky, newcomer, returning, ...more] = await operations(dialog, ["FOCUS_TRAP_ESCAPE"]);
    expect(leaky!.filter(o => o.startsWith("Escape"))).toEqual(["Escape:true"]);
    expect(leaky).toContain("Tab:true");
    // WebKit opens the dialog with Enter.
    expect(newcomer!.filter(o => o !== "Enter:true")).toEqual(["click:true", "Escape:true"]);
    expect(returning!.filter(o => o !== "Enter:false")).toEqual(["click:false", "Escape:false"]);
    expect(more).toEqual([]);
    expect(await operations({ ...dialog, setup: report + "panel.addEventListener('keydown', e => { if (e.key === 'Tab') e.preventDefault(); });" }, []))
      .toHaveLength(1);
  }, 30_000);
}
