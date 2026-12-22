import { describe } from "bun:test";
import { browsers, overlayChecks } from "./overlay-page.ts";

for (const browser of browsers) {
  const { check } = overlayChecks(browser);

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

    const leave = "panel.style.left = '-400px'; trigger.focus();";
    const stalled = (ms: number, then: string) => `const at = performance.now(); setTimeout(() => { while (performance.now() - at < ${ms}); ${then} });`;
    for (const ms of [200, 420]) {
      check(`a stall of ${ms} ms ends with the panel off the screen, too late to count as closed`,
        { escape: stalled(ms, leave) }, ["ESCAPE_NOT_CLOSED"]);
    }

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
    check("generated content stays on the screen when the panel leaves",
      { css: "#panel::after { content: ''; position: fixed; inset: 0; background: #0003; pointer-events: none }", escape: leave }, ["ESCAPE_NOT_CLOSED"]);
    check("a tab of generated content sticks out of the panel that left",
      { css: "#panel::before { content: 'Menu'; position: absolute; left: 400px; top: 80px; width: 60px; height: 44px; background: #fff }", escape: leave }, ["ESCAPE_NOT_CLOSED"]);
    check("generated content in the text of the panel reaches back onto the screen",
      { css: "#panel::after { content: 'MENU'; position: relative; left: 420px; background: red }", escape: leave }, ["ESCAPE_NOT_CLOSED"]);
    check("its shadow still covers the page",
      { css: "#panel { box-shadow: 0 0 0 100vmax #000a }", escape: leave }, ["ESCAPE_NOT_CLOSED"]);
    check("its filter still paints a copy on the page",
      { css: "#panel { filter: drop-shadow(420px 0 0 #000) }", escape: leave }, ["ESCAPE_NOT_CLOSED"]);
    check("generated content without color still takes the clicks",
      { css: "#panel::after { content: 'MENU'; position: relative; left: 420px; color: #0000 }", escape: leave }, ["ESCAPE_NOT_CLOSED"]);
    check("the focus goes back into the panel that left",
      { escape: "panel.style.left = '-400px'; panel.firstElementChild.focus();" }, ["ESCAPE_NOT_CLOSED"]);
    check("something else on the page changes once after the panel left",
      { before: '<p id="clock">1</p>', escape: leave + " setTimeout(() => { clock.textContent = 2 }, 400);" }, []);
    check("a thin strip of generated content without color still takes the clicks",
      { css: "#panel::before { content: ''; position: absolute; top: 0; left: 402px; width: 5px; height: 320px; cursor: ew-resize }", escape: leave }, ["ESCAPE_NOT_CLOSED"]);
    const far = "body { height: 1600px } .far { position: absolute; top: 900px; left: 450px; width: 90px; height: 44px; margin: 0 }";
    const below = (html: string) => ({ css: far, setup: `panel.insertAdjacentHTML("beforeend", ${JSON.stringify(html)});`, escape: leave });
    for (const [what, page] of [
      ["a control", below('<button class="far" tabindex="-1">Save</button>')],
      ["a control without color", below('<div class="far" style="opacity:0" onclick="this.title = 1"></div>')],
      ["text", below('<p style="position:absolute;top:900px;left:0;width:10px;white-space:nowrap;text-indent:450px;margin:0">Still here</p>')],
      ["generated content", { css: `${far} #panel::after { content: 'MENU'; position: absolute; top: 900px; left: 450px }`, escape: leave }],
      ["a shadow", { css: `${far} #panel { box-shadow: 450px 900px 0 #000 }`, escape: leave }],
      ["a filter's copy", { css: `${far} #panel { filter: drop-shadow(450px 900px 0 #000) }`, escape: leave }],
    ] as const) {
      check(`the user can still scroll to ${what} of the panel that left`, page, ["ESCAPE_NOT_CLOSED"]);
    }
    check("a slotted control stays below the fold when the panel leaves",
      { css: far, setup: `const host = document.createElement('div'); host.innerHTML = '<button class="far" tabindex="-1">Save</button>'; panel.append(host); host.attachShadow({ mode: "open" }).innerHTML = "<slot></slot>";`, escape: leave }, ["ESCAPE_NOT_CLOSED"]);
    const custom = (mode: string, inner: string) => ({ css: far, setup: `customElements.define("x-actions", class extends HTMLElement {
      constructor() { super(); this.attachShadow({ mode: "${mode}" }).innerHTML = ${JSON.stringify(inner)}; } }); panel.append(document.createElement("x-actions"));`, escape: leave });
    check("a custom element that hides its content from scripts may still show below the fold",
      custom("closed", '<button style="position:absolute;top:900px;left:450px">Save</button>'), ["ESCAPE_NOT_CLOSED"]);
    check("a custom element with open content leaves with the panel", custom("open", "<p>Hint</p>"), []);
    check("everything in a panel on a long page leaves with it",
      { css: "body { height: 1600px } #panel { box-shadow: 0 4px 12px #0004 }",
        setup: `panel.insertAdjacentHTML("beforeend", "<p style='margin:0'>Hint</p><svg width='20' height='20'><circle cx='10' cy='10' r='8'/></svg>");`, escape: leave }, []);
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
