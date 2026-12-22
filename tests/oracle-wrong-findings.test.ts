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
  content?: string;
}

const overlay = ({ escape, setup = "", enter = "panel.firstElementChild.focus()", modal = false, css = "", on = "panel", wrap = ["", ""], before = "", content = `<button${modal ? "" : ' role="menuitem"'}>One</button>` }: Overlay) =>
  `<!doctype html><html lang="en"><title>Overlay</title>
<style>
  body { margin: 0; font: 16px sans-serif; color: #111; background: #fff }
  button, input { min-width: 80px; min-height: 44px; color: #111; background: #fff; border: 1px solid #111 }
  #panel { position: absolute; top: 60px; left: 8px; width: 200px; background: #fff; border: 1px solid #111; padding: 8px }
  #panel[hidden] { display: none }
  ${css}
</style>
${before}<button id="trigger" aria-haspopup="${modal ? "dialog" : "menu"}" aria-controls="panel">Open</button>
${wrap[0]}<div id="panel" ${modal ? 'role="dialog" aria-modal="true" aria-label="Settings"' : 'role="menu"'} hidden>${content}</div>${wrap[1]}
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

  const codes = async (html: string, partialReasons: string[]) => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () =>
      new Response(html, { headers: { "content-type": "text/html" } }) });
    try {
      const report = await engine.verify({
        url: server.url.origin, targetSelector: "#trigger", viewports: ["800x600"], timeoutBudgetMs: 8000,
      });
      expect(report.partialReasons ?? []).toEqual(partialReasons);
      return report.violations.map(v => v.code).sort();
    } finally {
      server.stop(true);
    }
  };
  const check = (name: string, page: Overlay, expected: ViolationCode[], partialReasons: string[] = []) =>
    test(name, async () => { expect(await codes(overlay(page), partialReasons)).toEqual(expected); }, 20_000);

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
    check("fields that Escape clears first, emptied when focus leaves them, start full on the fresh page",
      { modal: true, escape: "if (draft.value || keep.checked || size.value === 'L' || note.value) empty(); else shut();",
        content: '<input aria-label="Draft" value="text"><input type="checkbox" aria-label="Keep" checked><select aria-label="Size"><option>S</option><option selected>L</option></select><textarea aria-label="Note">text</textarea>',
        setup: `const [draft, keep, size, note] = panel.children; const empty = () => { draft.value = note.value = ''; keep.checked = false; size.value = 'S'; }; panel.addEventListener('focusout', e => { if (!panel.contains(e.relatedTarget)) empty(); });`,
        enter: "draft.focus();" }, ["ESCAPE_NOT_CLOSED", "FOCUS_TRAP_ESCAPE"]);
    check("a dialog that lets Tab out and fades away in 200 ms",
      { modal: true, css: "#panel { transition: opacity 200ms linear }", escape: "panel.style.opacity = 0; panel.ontransitionend = shut;" }, ["FOCUS_TRAP_ESCAPE", "REDUCED_MOTION_IGNORED"]);
    check("a dialog that lets Tab out and closes 600 ms after Escape has both errors",
      { modal: true, on: "document", escape: "setTimeout(shut, 600)" }, ["ESCAPE_NOT_CLOSED", "FOCUS_TRAP_ESCAPE"]);
    check("a dialog that opens once lets Tab out and closes on Escape",
      { modal: true, escape: "shut()", enter: "if (localStorage.seen) { panel.hidden = true; return; } localStorage.seen = 1; panel.firstElementChild.focus();" }, ["FOCUS_TRAP_ESCAPE"], ["widget-unavailable"]);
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
    check("an error above the panel pushes it below the screen",
      { css: "#panel { position: relative; left: 0; top: 0 }", escape: "trigger.insertAdjacentHTML('beforebegin', '<p style=height:900px>Not saved</p>'); scrollTo(0, 0);" }, ["ESCAPE_NOT_CLOSED"]);
    const leave = "panel.style.left = '-400px'; trigger.focus();";
    check("generated content stays on the screen when the panel leaves",
      { css: "#panel::after { content: ''; position: fixed; inset: 0; background: #0003; pointer-events: none }", escape: leave }, ["ESCAPE_NOT_CLOSED"]);
    check("a tab of generated content sticks out of the panel that left",
      { css: "#panel::before { content: 'Menu'; position: absolute; left: 400px; top: 80px; width: 60px; height: 44px; background: #fff }", escape: leave }, ["ESCAPE_NOT_CLOSED"]);
    check("generated content leaves with the panel",
      { css: "#panel::before { content: '›'; position: absolute; right: 4px; top: 50%; transform: translateY(-50%) } #panel::after { content: ''; position: absolute; inset: 0 }", escape: leave }, []);
    check("long text reaches back onto the screen",
      { setup: "panel.insertAdjacentHTML('beforeend', '<p style=\"white-space:nowrap;margin:0\">' + 'Still here '.repeat(12) + '</p>');", escape: leave }, ["ESCAPE_NOT_CLOSED"]);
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
}
