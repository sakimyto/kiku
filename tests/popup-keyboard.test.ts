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

function scrollingMenu(onScroll: string) {
  return `<main><button type="button" id="toggle" aria-haspopup="menu" aria-expanded="false" aria-controls="list">Tools</button>
    <div hidden role="menu" id="list" tabindex="0" style="height:144px;overflow:auto;width:128px">
      ${Array.from({ length: 8 }, (_, i) =>
        `<button type="button" id="r${i}" role="menuitem" tabindex="-1" style="display:block;width:100%">Tool ${i}</button>`
      ).join("")}
    </div>
    <button type="button">After</button>
    </main><script>
      let x, y;
      list.onpointermove = e => { x = e.clientX; y = e.clientY; };
      const attr = "aria-activedescendant";
      toggle.onclick = () => {
        toggle.setAttribute("aria-expanded","true");
        list.hidden = false;
        list.focus();
      };
      list.onkeydown = e => {
        if (e.key === "Escape") {
          toggle.setAttribute("aria-expanded","false");
          list.hidden = true;
          toggle.focus();
          return;
        }
        if (e.key !== "ArrowDown") return;
        e.preventDefault();
        const previous = document.getElementById(list.getAttribute(attr));
        const item = previous ? previous.nextElementSibling : list.firstElementChild;
        if (!item) return;
        list.setAttribute(attr, item.id);
        const top = list.scrollTop;
        item.scrollIntoView({block:"nearest"});
        if (list.scrollTop > top && x !== undefined) {
          const hover = document.elementFromPoint(x,y);
          ${onScroll}
        }
      };
    </script>`;
}

test("a stationary pointer cannot steal ArrowDown after the menu scrolls", async () => {
  const broken = scrollingMenu('list.setAttribute(attr,hover.id)');
  const first = await check(broken, "/scroll");
  expect(first.partial).toBe(false);
  expect(first.violations.map(v => [v.code, v.measured.key])).toEqual([["KEYBOARD_NAV_BROKEN", "ArrowDown"]]);
  const hit = first.violations[0]!;
  expect(hit.fixHint.suggestedActions[0]).toContain("pointer");
  for (const unproven of [
    broken.replace("144px", "450px"),
    broken.replace('id="r2"', 'id="r2" disabled'),
    scrollingMenu('list.setAttribute(attr,hover.id);setTimeout(()=>list.setAttribute(attr,item.id),900)'),
    scrollingMenu('list.setAttribute(attr,hover.id);list.setAttribute("aria-busy","true")'),
  ]) {
    const result = await check(unproven, "/scroll");
    expect(result.violations.filter(v => v.measured.key === "ArrowDown")).toEqual([]);
    expect(result.partialReasons).toContain("overlay-recheck-incomplete");
    expect(result.delta).toBeUndefined();
  }
  const repeated = await check(broken.replace("Tools", "Actions"), "/scroll");
  expect(repeated.delta?.remaining).toEqual([hit.id]);
  const fixed = await check(scrollingMenu(""), "/scroll");
  expect(fixed.partial).toBe(false);
  expect(fixed.violations).toEqual([]);
  expect(fixed.delta).toEqual({ fixed: [hit.id], remaining: [], newlyIntroduced: [] });
}, 30_000);

function portalledDialog(mode: "plain" | "blocked" | "modal" | "escape" | "return") {
  return `<main id="app"><button type="button" id="toggle" aria-haspopup="dialog" aria-controls="panel"
    data-state="closed" aria-expanded="false">Options</button><button id="next">Next</button></main>
    <div data-radix-popper-content-wrapper><div id="panel" role="dialog" tabindex="-1" hidden
      ${mode === "modal" ? 'aria-modal="true"' : ""}><a id="profile" href="#profile">Profile</a></div></div>
    <script>
      const mode = '${mode}';
      toggle.onclick = () => {
        toggle.setAttribute("aria-expanded","true");
        toggle.dataset.state = "open";
        panel.hidden = false;
        if (mode === "blocked") app.setAttribute("aria-hidden", "true");
        panel.focus();
      };
      document.onkeydown = e => {
        if (e.key === "Escape" && mode !== "escape") {
          panel.hidden = true;
          toggle.setAttribute("aria-expanded","false");
          toggle.dataset.state = "closed";
          app.removeAttribute("aria-hidden");
          (mode === "return" ? next : toggle).focus();
        }
      };
    </script>`;
}

test("a non-modal Radix popup allows Tab to leave and still needs Escape and focus return", async () => {
  for (const [mode, codes] of [
    ["plain", []], ["escape", ["ESCAPE_NOT_CLOSED"]], ["return", ["FOCUS_NOT_RESTORED"]],
    ["modal", ["FOCUS_TRAP_ESCAPE"]], ["blocked", ["FOCUS_TRAP_ESCAPE"]],
  ] as const) {
    const report = await check(portalledDialog(mode), "/radix-" + mode);
    expect(report.partial).toBe(false);
    expect(report.summary.statesExplored).toBeGreaterThan(0);
    expect(report.violations.map(v => v.code)).toEqual([...codes]);
  }
}, 20_000);

test("changing a modal into a non-modal popup does not prove that its focus trap was repaired", async () => {
  const first = await check(portalledDialog("modal"), "/modality");
  expect(first.violations.map(v => v.code)).toEqual(["FOCUS_TRAP_ESCAPE"]);
  const result = await check(portalledDialog("plain"), "/modality");
  expect(result.violations).toEqual([]);
  expect(result.partialReasons).toContain("modal-recheck-incomplete");
  expect(result.delta).toBeUndefined();
}, 12_000);

test("the menu scroll path includes the fallback key that established the initial highlight", async () => {
  const menu = scrollingMenu("list.setAttribute(attr,hover.id)").replace(
    'if (e.key !== "ArrowDown") return;',
    'e.preventDefault(); if (e.key !== (list.hasAttribute(attr) ? "ArrowDown" : "ArrowUp")) return;',
  );
  const report = await check(menu, "/from-up");
  expect(report.violations.map(v => v.statePath.slice(1))).toEqual([
    ["ArrowDown", "ArrowUp", "hover", "ArrowDown", "ArrowDown", "ArrowDown"],
  ]);
}, 10_000);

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
