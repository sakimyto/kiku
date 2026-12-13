import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import * as playwright from "playwright-core";
import { KikuOracleEngine } from "../src/oracle.ts";

// A menu with virtual focus can swallow Tab even when arrows and Escape work.
// The panel ID survives re-open, as in Headless UI #1673.
function menu(onTab: string, reopen = true) {
  return `<!doctype html><style>button { min-width:64px; min-height:48px }</style>
  <main><button id="start" aria-haspopup="true" aria-controls="items" aria-expanded="false">Options</button>
  <div hidden id="items" role="menu" tabindex="0">
    <button id="a" role="menuitem" tabindex="-1">One</button>
    <button id="b" role="menuitem" tabindex="-1">Two</button>
  </div><button id="next">Next</button></main>
  <script>
    const start=document.querySelector("#start"), items=document.querySelector("#items"), next=document.querySelector("#next");
    function open() { items.hidden=false; start.setAttribute("aria-expanded","true"); items.setAttribute('aria-activedescendant','a'); items.focus(); }
    function dismiss(el) { items.hidden=true; start.setAttribute("aria-expanded","false"); el.focus(); }
    start.onclick=open;
    start.onkeydown=e=>{if(${reopen} && e.key==="ArrowDown"){e.preventDefault();open()}};
    items.onkeydown=e=>{
      if(e.key==="ArrowDown"){e.preventDefault(); items.setAttribute('aria-activedescendant','b')}
      if(e.key==="Escape"){e.preventDefault();dismiss(start)}
      if(e.key==="Tab"){${onTab}}
    };
  </script>`;
}

const stuck = "e.preventDefault()";
const fixed = "e.preventDefault();dismiss(next)";

for (const browser of ["chromium", "firefox", "webkit"] as const) {
  if (
    browser !== "chromium" &&
    !existsSync(playwright[browser].executablePath()) &&
    process.env.CI_ALL_ENGINES !== "1"
  )
    continue;
  test(`${browser}: a cancelled menu Tab needs an observed exit to prove a repair`, async () => {
    const engine = new KikuOracleEngine({ browser });
    let body = menu(stuck);
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(body, { headers: { "content-type": "text/html" } }),
    });
    const check = (path = "/") =>
      engine.verify({
        url: server.url.origin + path,
        targetSelector: "#start",
        viewports: ["900x700"],
        timeoutBudgetMs: 6000,
      });
    try {
      const first = await check();
      expect(first.partial).toBe(false);
      expect(first.violations.map((v) => [v.code, v.measured.key])).toEqual([["KEYBOARD_NAV_BROKEN", "Tab"]]);
      const id = first.violations[0]!.id;
      expect(first.violations[0]!.fixHint.suggestedActions[0]).toContain("Tab");
      body = menu(stuck, false);
      const skipped = await check();
      expect(skipped.partialReasons).toContain("overlay-recheck-incomplete");
      expect(skipped.delta).toBeUndefined();
      body = menu("e.preventDefault();dismiss(next);setTimeout(open,800)");
      const provisional = await check();
      expect(provisional.partialReasons).toContain("overlay-recheck-incomplete");
      expect(provisional.delta).toBeUndefined();
      body = menu(stuck).replace("Options", "Updated options");
      expect((await check()).delta?.remaining).toEqual([id]);
      body = menu(fixed);
      expect((await check()).delta).toEqual({ fixed: [id], remaining: [], newlyIntroduced: [] });
      // A cancelled key can hand off focus asynchronously. Also exclude an
      // ordinary, non-cancelled Tab and an unrelated listbox.
      for (const [i, control] of [
        menu("e.preventDefault();setTimeout(()=>dismiss(next),100)"),
        menu("e.preventDefault();setTimeout(()=>dismiss(next),800)"),
        menu("").replace(
          "start.onclick=open;",
          `window.addEventListener("keydown", e => {
            if (e.key === "Tab" && e.target === items) { e.preventDefault(); setTimeout(() => dismiss(next), 800); }
          }, true); start.onclick=open;`
        ),
        menu(stuck).replace("'aria-activedescendant','a'", "'aria-activedescendant','missing'"),
        menu(stuck).replace('role="menu"', 'role="menu" aria-busy="true"'),
        menu(""),
        menu(stuck).replace('role="menu"', 'role="listbox"'),
        menu("e.preventDefault();items.setAttribute('aria-activedescendant','b')"),
      ].entries()) {
        body = control;
        const result = await check("/control" + i);
        expect(result.partial).toBe(false);
        expect(result.violations.filter((v) => v.measured.key === "Tab")).toEqual([]);
      }
    } finally {
      await engine.close();
      server.stop(true);
    }
  }, 40_000);
}
