import { afterAll, expect, test } from "bun:test";
import { KikuOracleEngine } from "../src/oracle.ts";

const engine = new KikuOracleEngine();
let html = "";
const server = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  fetch: () => new Response(html, { headers: { "content-type": "text/html" } }),
});
afterAll(async () => { await engine.close(); server.stop(true); });

function check(page: string, path: string) {
  html = '<!doctype html><style>button,input,a{display:inline-block;min-width:72px;min-height:48px}</style>' + page;
  return engine.verify({
    url: new URL(path, server.url).href, targetSelector: "#toggle",
    viewports: ["900x700"], timeoutBudgetMs: 6000,
  });
}

function listbox(onClose: string, controls = "items", tabIndex = -1) {
  return `<main>
    <input id="field" aria-label="Filter" role="combobox" aria-controls="${controls}" aria-expanded="false">
    <button type="button" id="toggle" tabindex="${tabIndex}" aria-haspopup="listbox" aria-expanded="false" aria-controls="items">Choose</button>
    <div hidden role="listbox" id="items"><div role="option" id="one">Apple</div><div role="option" id="two">Pear</div></div>
    <input id="other" aria-label="Other"><div id="different" hidden></div>
  </main><script>
    toggle.onclick = () => {
      items.hidden = false;
      for (const el of [toggle, field]) el.setAttribute("aria-expanded","true");
      field.setAttribute("aria-activedescendant","one");
      field.focus();
    };
    field.onkeydown = e => {
      if (e.key === "ArrowDown") field.setAttribute("aria-activedescendant","two");
      if (e.key !== "Escape") return;
      items.hidden = true;
      for (const el of [toggle, field]) el.setAttribute("aria-expanded","false");
      field.removeAttribute("aria-controls");
      ${onClose}
    };
  </script>`;
}

test("Escape may return to the editable owner of a shared listbox, never an unrelated field", async () => {
  const first = await check(listbox("other.focus()"), "/shared");
  expect(first.partial).toBe(false);
  const id = first.violations.find(v => v.code === "FOCUS_NOT_RESTORED")!.id;
  for (const control of [listbox("", "different"), listbox("", "items", 0), listbox("other.focus()")]) {
    const report = await check(control, "/shared");
    expect(report.partial).toBe(false);
    expect(report.delta?.remaining).toContain(id);
  }
  const fixed = await check(listbox(""), "/shared");
  expect(fixed.partial).toBe(false);
  expect(fixed.violations).toEqual([]);
  expect(fixed.delta).toEqual({ fixed: [id], remaining: [], newlyIntroduced: [] });
}, 25_000);

function popover(handoff: string) {
  return `<main><button type="button" id="toggle" aria-expanded="false">Browse</button>
    <button type="button" id="guard" aria-hidden="true" hidden style="position:absolute;clip:rect(0,0,0,0)"></button>
    <button type="button" id="next">Next</button></main>
    <aside><div hidden id="panel"><a id="profile" href="#profile">Profile</a></div></aside>
    <script>
      function hide() {
        guard.hidden = panel.hidden = true;
        toggle.setAttribute("aria-expanded", "false");
        toggle.removeAttribute("aria-controls");
      }
      toggle.onclick = () => {
        toggle.setAttribute("aria-controls","panel");
        toggle.setAttribute("aria-expanded","true");
        guard.hidden = panel.hidden = false;
        toggle.focus();
      };
      guard.onfocus = () => { ${handoff} };
      document.onkeydown = e => {
        if (e.key === "Escape") { hide(); toggle.focus(); }
      };
    </script>`;
}

test("only a Tab into the portalled panel can retire lost focus at its guard", async () => {
  const lost = popover("hide();guard.remove()");
  const first = await check(lost, "/portal");
  expect(first.partial).toBe(false);
  expect(first.violations.map(v => [v.code, v.measured.key])).toEqual([["KEYBOARD_NAV_BROKEN", "Tab"]]);
  const hit = first.violations[0]!;
  expect(hit.fixHint.suggestedActions[0]).toContain("popover");
  const repeated = await check(lost.replace("Browse", "Settings"), "/portal");
  expect(repeated.delta).toEqual({ fixed: [], remaining: [hit.id], newlyIntroduced: [] });
  for (const unknown of [
    lost.replace('aria-hidden="true"', ""),
    popover("hide();next.focus()"),
    popover("hide();setTimeout(() => next.focus(), 900)"),
    popover("profile.focus()").replace('id="panel"', 'id="panel" aria-busy="true"'),
  ]) {
    const result = await check(unknown, "/portal");
    expect(result.violations.filter(v => v.measured.key === "Tab")).toEqual([]);
    expect(result.partialReasons).toContain("overlay-recheck-incomplete");
    expect(result.delta).toBeUndefined();
  }
  const fixed = await check(popover("profile.focus()"), "/portal");
  expect(fixed.partial).toBe(false);
  expect(fixed.violations).toEqual([]);
  expect(fixed.delta).toEqual({ fixed: [hit.id], remaining: [], newlyIntroduced: [] });
}, 25_000);
