import { expect, test } from "bun:test";
import { KikuOracleEngine } from "../src/oracle.ts";

function menu(mode: string, prefix = "X") {
  return `<!doctype html><style>button{height:48px;min-width:70px}</style>
    <button id="open" aria-haspopup="menu" aria-controls="list" aria-expanded="false">Options</button>
    <div hidden id="list" role="menu" tabindex="0" aria-activedescendant="one">
      <button id="one" role="menuitem" tabindex="-1">Alpha</button>
      <button id="two" role="menuitem" tabindex="-1"><span aria-hidden="true">${prefix}</span>Bravo-private</button>
      <button id="three" role="menuitem" tabindex="-1">Charlie</button>
    </div><button id="after">Next</button>
    <script>
    const mode = ${JSON.stringify(mode)};
    const start = document.querySelector("#open"), panel = document.querySelector("#list");
    const set = id => panel.setAttribute("aria-activedescendant", id);
    start.onclick = () => {
      start.setAttribute("aria-expanded", "true");
      panel.hidden = false; set("one"); panel.focus();
    };
    panel.onkeydown = e => {
      const key = e.key;
      if(key === "Escape") {
        panel.hidden = true; start.setAttribute("aria-expanded", "false"); start.focus(); return;
      }
      if(key === "ArrowDown"){ e.preventDefault(); set("two"); return; }
      if(mode === "none") return;
      if(key === "a") set("one");
      if(key === "c") set("three");
      if(key === "b" && mode === "fixed") set("two");
      if(key === "b" && mode === "late") setTimeout(()=>set("two"), 900);
      if(key === "b" && mode === "busy") panel.setAttribute("aria-busy","true");
      if(key === "b" && mode === "changed") panel.firstElementChild.remove();
      if(key === "x" && mode !== "partial") set("two");
    };
    </script>`;
}

test("menu typeahead needs an independent match, a missed name and a matching hidden prefix", async () => {
  const engine = new KikuOracleEngine();
  let html = menu("broken");
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0,
    fetch: () => new Response(html, { headers: { "Content-Type": "text/html" } }) });
  const check = (path = "/") => engine.verify({
    url: server.url.origin + path, viewports: ["900x700"], targetSelector: "#open", timeoutBudgetMs: 7000,
  });
  try {
    const first = await check();
    expect(first.partial).toBe(false);
    expect(first.violations.map(v => [v.code, v.measured.key])).toEqual([["KEYBOARD_NAV_BROKEN", "typeahead"]]);
    expect(first.violations[0]!.fixHint.suggestedActions.join(" ")).toContain("aria-hidden");
    expect(JSON.stringify(first)).not.toContain("Bravo-private");
    const finding = first.violations[0]!.id;
    for (const mode of ["none", "partial", "busy", "late", "changed"]) {
      html = menu(mode);
      const skipped = await check();
      expect(skipped.violations.some(v => v.measured.key === "typeahead"), mode).toBe(false);
      expect(skipped.partialReasons, mode).toContain("overlay-recheck-incomplete");
      expect(skipped.delta, mode).toBeUndefined();
    }
    html = menu("fixed", "C");
    expect((await check()).partialReasons).toContain("overlay-recheck-incomplete");
    html = menu("fixed", "Y");
    expect((await check()).partialReasons).toContain("overlay-recheck-incomplete");
    html = menu("broken");
    expect((await check()).delta?.remaining).toEqual([finding]);
    // A different initial highlight changes the independent positive
    // control, but the target and both of its search keys still match.
    html = menu("fixed").replace('set("one"); panel.focus()', 'set("three"); panel.focus()')
      .replace('set("two"); return;', 'set("one"); return;');
    const fixed = await check();
    expect(fixed.partial).toBe(false);
    expect(fixed.violations).toEqual([]);
    expect(fixed.delta).toEqual({ fixed: [finding], remaining: [], newlyIntroduced: [] });
    for (const attr of ['aria-keyshortcuts="X"', 'aria-busy="true"', 'contenteditable="true"']) {
      html = menu("broken").replace('role="menu"', 'role="menu" ' + attr);
      expect((await check("/excluded")).violations.some(v => v.measured.key === "typeahead")).toBe(false);
    }
  } finally {
    await engine.close();
    server.stop(true);
  }
}, 65_000);
