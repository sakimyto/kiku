import { describe } from "bun:test";
import { browsers, overlayChecks } from "./overlay-page.ts";

for (const browser of browsers) {
  const { check } = overlayChecks(browser);

  describe(`${browser}: focus that never left a text field needs no return`, () => {
    const field = { before: '<input id="field" aria-label="City">', on: "document" as const, enter: "field.focus()", setup: "const field = document.getElementById('field'); trigger.onmousedown = e => e.preventDefault();" };
    check("the field keeps the focus while its list opens and closes",
      { ...field, escape: "panel.hidden = true;" }, []);
    check("opening the list moves the focus to a field that nobody can type in",
      { ...field, before: '<input id="field" type="search" readonly aria-label="City">', escape: "panel.hidden = true;" }, ["FOCUS_NOT_RESTORED"]);
    check("Escape moves the focus out of the field",
      { ...field, escape: "panel.hidden = true; after.focus();" }, ["FOCUS_NOT_RESTORED"]);
    check("an arrow key takes the focus from the field into the menu, and the page puts it back before the panel sees Escape",
      { before: '<input id="field" aria-label="Search">', content: '<button role="menuitem">One</button><button role="menuitem">Two</button>', enter: "field.focus()", on: "document", escape: "panel.hidden = true;",
        setup: "field.onkeydown = e => { if (e.key === 'ArrowDown') panel.firstChild.focus(); }; window.addEventListener('keydown', e => { if (e.key === 'Escape') field.focus(); }, true);" }, ["FOCUS_NOT_RESTORED"]);
    check("an arrow key takes the focus from the menu to an unrelated field, and Escape leaves it there",
      { on: "document", before: '<input id="field" type="search" aria-label="City">', content: '<button role="menuitem">One</button><button role="menuitem">Two</button>',
        setup: "panel.addEventListener('keydown', e => { if (e.key === 'ArrowDown') document.getElementById('field').focus(); });", escape: "panel.hidden = true;" }, ["FOCUS_NOT_RESTORED"]);
    check("the focus stays on an unrelated button",
      { on: "document", enter: "after.focus()", escape: "panel.hidden = true;" }, ["FOCUS_NOT_RESTORED"]);
    check("Tab takes the focus from a dialog to a field, and Escape leaves it there",
      { modal: true, on: "document", escape: "panel.hidden = true",
        setup: "after.outerHTML = '<input aria-label=Name>'; panel.addEventListener('keydown', e => { if (e.shiftKey) e.preventDefault(); });" }, ["FOCUS_NOT_RESTORED", "FOCUS_TRAP_ESCAPE"]);
    check("the list held the focus and Escape gives it to the field",
      { ...field, enter: "panel.firstElementChild.focus()", escape: "panel.hidden = true; field.focus();" }, ["FOCUS_NOT_RESTORED"]);
  });
}
