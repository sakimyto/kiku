import { afterAll, describe, expect, test } from "bun:test";
import { KikuOracleEngine } from "../src/oracle.ts";
import type { ViolationCode } from "../src/types.ts";

// Pages on which v0.1.16 reported something that does not happen, each next to a page where the same finding is right.
const browsers = process.env.CI_ALL_ENGINES === "1"
  ? (["chromium", "firefox", "webkit"] as const)
  : (["chromium"] as const);

interface Overlay {
  /** Runs in the panel's Escape handler. `shut()` hides the panel and focuses the trigger. */
  escape: string;
  /** Runs after the page is set up. */
  setup?: string;
  /** Runs when the trigger opens the panel. */
  enter?: string;
  modal?: boolean;
  css?: string;
  /** Element whose Escape key is handled. */
  on?: "panel" | "trigger" | "document";
  wrap?: [string, string];
  before?: string;
}

const overlay = ({ escape, setup = "", enter = "panel.firstElementChild.focus()", modal = false, css = "", on = "panel", wrap = ["", ""], before = "" }: Overlay) =>
  `<!doctype html><html lang="en"><title>Overlay</title>
<style>
  body { margin: 0; font: 16px sans-serif; color: #111; background: #fff }
  button, input { min-width: 80px; min-height: 44px; color: #111; background: #fff; border: 1px solid #111 }
  #panel { position: absolute; top: 60px; left: 8px; width: 200px; background: #fff; border: 1px solid #111; padding: 8px }
  #panel[hidden] { display: none }
  ${css}
</style>
${before}<button id="trigger" aria-haspopup="${modal ? "dialog" : "menu"}" aria-controls="panel">Open</button>
${wrap[0]}<div id="panel" ${modal ? 'role="dialog" aria-modal="true" aria-label="Settings"' : 'role="menu"'} hidden><button${modal ? "" : ' role="menuitem"'}>One</button></div>${wrap[1]}
<button id="after">After</button>
<script>
  const trigger = document.getElementById("trigger"), panel = document.getElementById("panel"), after = document.getElementById("after");
  const shut = () => { panel.hidden = true; trigger.focus(); };
  trigger.onclick = () => { panel.hidden = false; ${enter} };
  ${on === "document" ? "document" : on}.addEventListener("keydown", e => { if (e.key === "Escape") { ${escape} } });
  ${setup}
</script></html>`;

for (const browser of browsers) {
  const engine = new KikuOracleEngine({ browser });
  afterAll(() => engine.close());

  const codes = async (html: string) => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () =>
      new Response(html, { headers: { "content-type": "text/html" } }) });
    try {
      const report = await engine.verify({
        url: server.url.origin, targetSelector: "#trigger", viewports: ["800x600"], timeoutBudgetMs: 8000,
      });
      expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
      return report.violations.map(v => v.code).sort();
    } finally {
      server.stop(true);
    }
  };
  const check = (name: string, page: Overlay, expected: ViolationCode[]) =>
    test(name, async () => { expect(await codes(overlay(page))).toEqual(expected); }, 20_000);

  describe(`${browser}: Escape starts from where opening the dialog put focus`, () => {
    check("a dialog that lets Tab out still closes on Escape",
      { modal: true, escape: "shut()" }, ["FOCUS_TRAP_ESCAPE"]);
    check("a dialog without tab stops keeps the focus it was given",
      { modal: true, escape: "shut()", enter: "panel.focus()", setup: "panel.tabIndex = -1; panel.textContent = 'Saved';" }, ["FOCUS_TRAP_ESCAPE"]);
    check("a dialog that lets Tab out and ignores Escape has both errors",
      { modal: true, escape: "" }, ["ESCAPE_NOT_CLOSED", "FOCUS_TRAP_ESCAPE"]);
  });

  describe(`${browser}: a close within three frames is not late`, () => {
    check("the first of two timers due together cancels the second",
      { escape: "setTimeout(() => { clearTimeout(id); shut(); }, 20); const id = setTimeout(() => { panel.hidden = false; }, 20);" }, []);
    check("a close after 200 ms without feedback is reported",
      { escape: "setTimeout(shut, 200);" }, ["ESCAPE_NOT_CLOSED"]);
  });

  describe(`${browser}: a panel that cannot be seen any more is closed`, () => {
    check("moved off the screen",
      { escape: "panel.style.transform = 'translateX(-400px)'; trigger.focus();" }, []);
    check("moved off the screen by a transition",
      { css: "#panel { transition: transform 200ms }", escape: "panel.style.transform = 'translateX(-400px)'; trigger.focus();" }, ["REDUCED_MOTION_IGNORED"]);
    check("clipped away by its own clip-path",
      { escape: "panel.style.clipPath = 'inset(100%)'; trigger.focus();" }, []);
    check("clipped away by a wrapper that collapses",
      { wrap: ['<div style="position:absolute;top:50px;left:0;width:400px;height:150px;overflow:hidden">', "</div>"],
        escape: "panel.parentNode.style.height = 0; trigger.focus();" }, []);
    check("a drawer that keeps its box and states that it is collapsed",
      { css: "#panel { position: fixed; left: 0 }", setup: "trigger.setAttribute('aria-expanded', 'false'); trigger.addEventListener('click', () => { trigger.setAttribute('aria-expanded', 'true'); panel.style.transform = ''; });",
        escape: "trigger.setAttribute('aria-expanded', 'false'); panel.style.transform = 'translateX(-100%)'; trigger.focus();" }, []);

    check("half of it still shows",
      { escape: "panel.style.transform = 'translateX(-100px)'; trigger.focus();" }, ["ESCAPE_NOT_CLOSED"]);
    check("its clip-path leaves a part",
      { escape: "panel.style.clipPath = 'inset(0 0 50%)'; trigger.focus();" }, ["ESCAPE_NOT_CLOSED"]);
    for (const [what, left] of [
      ["an item without a tab stop", '<div role="menuitem" class="left">Stays</div>'],
      ["plain text", '<p class="left">Stays</p>'],
    ] as const) {
      check(`${what} stays on the screen when the panel leaves`,
        { css: ".left { position: fixed; top: 160px; left: 50px; width: 80px; height: 44px; margin: 0; background: #fff }",
          setup: `panel.insertAdjacentHTML("beforeend", ${JSON.stringify(left)});`,
          escape: "panel.style.left = '-400px'; trigger.focus();" }, what === "plain text" ? ["ESCAPE_NOT_CLOSED"] : ["ESCAPE_NOT_CLOSED", "KEYBOARD_NAV_BROKEN"]);
    }
    check("it is still on the screen after 600 ms",
      { css: "#panel { transition: transform 900ms linear }", escape: "panel.style.transform = 'translateX(-300px)'; trigger.focus();" }, ["ESCAPE_NOT_CLOSED", "REDUCED_MOTION_IGNORED"]);
    check("the page scrolled away from it",
      { css: "body { height: 3000px } #trigger { position: absolute; top: 1500px } #panel { top: 1560px }",
        escape: "trigger.focus(); scrollTo(0, 0);" }, ["ESCAPE_NOT_CLOSED"]);
    check("the page is told that it is still open",
      { escape: "panel.style.transform = 'translateX(-400px)'; trigger.focus();",
        setup: "trigger.addEventListener('click', () => trigger.setAttribute('aria-expanded', 'true'));" }, ["ESCAPE_NOT_CLOSED"]);
    check("it only stops taking clicks",
      { escape: "panel.style.pointerEvents = 'none'; panel.inert = true; trigger.focus();" }, ["ESCAPE_NOT_CLOSED"]);
  });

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
    check("focus never moves in",
      { modal: true, on: "document", escape: "shut()", enter: "" }, ["FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE"]);
    check("focus never moves in and does not return after Tab",
      { modal: true, on: "document", escape: "panel.hidden = true", enter: "" }, ["FOCUS_NOT_MOVED_IN", "FOCUS_NOT_RESTORED", "FOCUS_TRAP_ESCAPE"]);

    const around = "const around = panel.parentNode; around.addEventListener('keydown', e => { if (e.key === 'Tab') e.preventDefault(); });";
    check("focus is on an element that holds only the dialog",
      { modal: true, wrap: ['<div tabindex="-1">', "</div>"], on: "document", escape: "shut()", enter: "panel.parentNode.focus()", setup: around }, []);
    check("Tab leaves the element that holds only the dialog",
      { modal: true, wrap: ['<div tabindex="-1">', "</div>"], on: "document", escape: "shut()", enter: "panel.parentNode.focus()" }, ["FOCUS_TRAP_ESCAPE"]);
    check("a backdrop stands beside the dialog",
      { modal: true, wrap: ['<div tabindex="-1"><div hidden style="position:fixed;inset:0;background:#0003"></div>', "</div>"], on: "document",
        escape: "panel.previousElementSibling.hidden = true; shut();", enter: "panel.previousElementSibling.hidden = false; panel.parentNode.focus();", setup: around }, []);
    for (const [what, beside] of [
      ["an embedded page", '<iframe title="Form" srcdoc="<input aria-label=Name>"></iframe>'],
      ["text", "<p>Order summary</p>"],
      ["a clickable box", '<div role="button" onclick="after.focus()" style="width:80px;height:44px"></div>'],
    ] as const) {
      check(`the element holds ${what} besides the dialog`,
        { modal: true, wrap: [`<main tabindex="-1">${beside}`, "</main>"], on: "document", escape: "shut()", enter: "panel.parentNode.focus()", setup: around, css: "iframe, main > p, main > [role=button] { margin-top: 200px }" },
        ["FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE"]);
    }
    check("focus is on an element that holds other controls too",
      { modal: true, wrap: ['<main tabindex="-1"><button>Outside</button>', "</main>"], on: "document", escape: "shut()", enter: "panel.parentNode.focus()", setup: around },
      ["FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE"]);
  });

  describe(`${browser}: focus that never left a text field needs no return`, () => {
    const field = { before: '<input id="field" aria-label="City">', on: "document" as const, enter: "field.focus()", setup: "const field = document.getElementById('field'); trigger.onmousedown = e => e.preventDefault();" };
    check("the field keeps the focus while its list opens and closes",
      { ...field, escape: "panel.hidden = true;" }, []);
    check("Escape moves the focus out of the field",
      { ...field, escape: "panel.hidden = true; after.focus();" }, ["FOCUS_NOT_RESTORED"]);
    check("the focus stays on an unrelated button",
      { on: "document", enter: "after.focus()", escape: "panel.hidden = true;" }, ["FOCUS_NOT_RESTORED"]);
    check("the list held the focus and Escape gives it to the field",
      { ...field, enter: "panel.firstElementChild.focus()", escape: "panel.hidden = true; field.focus();" }, ["FOCUS_NOT_RESTORED"]);
  });
}
