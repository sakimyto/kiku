import { expect, test } from "bun:test";
import { KikuOracleEngine } from "../src/oracle.ts";

function siblings(stuck: boolean, linked: boolean) {
  return `<!doctype html><style>button{min-height:52px;min-width:82px}
  [role=dialog]{position:fixed;inset:60px;background:white}#second{inset:140px}</style>
  <button type="button" id="open" aria-haspopup="dialog" aria-controls="first">Show</button>
  <div id="first" role="dialog" aria-modal="true" hidden>
    <button type="button" id="child" aria-haspopup="dialog" ${linked ? 'aria-controls="second"' : ""}>More</button>
  </div>
  <script>
    const first = document.querySelector("#first"), start = document.querySelector("#open"),
      child = document.querySelector("#child");
    start.onclick = () => { first.hidden=false; first.dataset.open=""; child.focus(); };
    child.onclick = () => {
      const second = document.createElement("div");
      second.id="second"; second.setAttribute("role","dialog"); second.setAttribute("aria-modal","true");
      second.dataset.open=""; second.innerHTML='<button type="button">Inside</button>';
      document.body.append(second); second.firstChild.focus();
    };
    document.onkeydown = e => {
      const second = document.querySelector("#second");
      if (first.hidden) return;
      if (e.key==="Tab") e.preventDefault();
      if (e.key!=="Escape") return;
      if (second) {
        if (!${stuck}) { second.remove(); child.focus() }
      } else {
        first.hidden=true; delete first.dataset.open; start.focus();
      }
    };
  </script>`;
}

test("Escape can unmount a sibling dialog without the original dialog impersonating it", async () => {
  const engine = new KikuOracleEngine();
  let html = "";
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0,
    fetch: () => new Response(html, { headers: { "Content-Type": "text/html" } }) });
  try {
    for (const linked of [true, false]) {
      const check = () => engine.verify({ url: server.url.origin + "/" + linked, targetSelector: "#open",
        viewports: ["900x700"], timeoutBudgetMs: 7000 });
      html = siblings(true, linked);
      const broken = await check();
      const stuck = broken.violations.find(v => v.code === "ESCAPE_NOT_CLOSED" && v.target.selector === "#second");
      expect(stuck, String(linked)).toBeDefined();
      html = siblings(false, linked);
      const repaired = await check();
      expect(repaired.violations, String(linked)).toEqual([]);
      expect(repaired.partial).toBe(false);
      expect(repaired.delta?.fixed).toContain(stuck!.id);
    }
  } finally {
    await engine.close();
    server.stop(true);
  }
}, 40_000);

test("an unlinked dialog opener checks the new sibling and leaves its parent open", async () => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
    return new Response(`<!doctype html><style>button{min-width:80px;min-height:48px}</style>
      <button id="open" aria-haspopup="dialog">Open</button>
      <dialog id="outer"><button id="next" aria-haspopup="dialog">Next</button></dialog>
      <dialog id="inner"><button>Done</button></dialog>
      <script>
        document.querySelector("#open").onclick = () => outer.showModal();
        document.querySelector("#next").onclick = () => inner.showModal();
        if (${new URL(req.url).pathname === "/broken"}) inner.oncancel = e => e.preventDefault();
      </script>`, { headers: { "Content-Type": "text/html" } });
  } });
  const engine = new KikuOracleEngine();
  const check = (mode: string) => engine.verify({ url: server.url.href + mode, targetSelector: "#open", viewports: ["900x700"] });
  try {
    const broken = await check("broken");
    expect(broken.violations.find(v => v.code === "ESCAPE_NOT_CLOSED")?.target.selector).toBe("#inner");
    const fixed = await check("fixed");
    expect(fixed.violations).toEqual([]);
    expect(fixed.partial).toBe(false);
  } finally {
    await engine.close();
    server.stop(true);
  }
}, 15_000);

function hiddenSibling(hidden: string, native: boolean, broken: boolean) {
  return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>button{min-width:90px;min-height:48px}
      #sheet{position:fixed;inset:0;margin:auto;width:260px;height:350px;background:white}
      #area{height:210px;overflow:auto}</style>
    ${hidden}
    <button id="open" aria-haspopup="dialog">Open</button>
    ${native ? '<dialog id="sheet">' : '<div id="sheet" role="dialog" aria-modal="true" hidden>'}
      <button id="inside">Inside</button><div id="area"><div style="height:1100px">Scroll</div></div>
    ${native ? "</dialog>" : "</div>"}
    <script>
      const openerButton = document.querySelector("#open");
      openerButton.onclick = () => {
        if (${native}) sheet.showModal();
        else { sheet.hidden = false; sheet.dataset.open = ""; inside.focus(); }
      };
      if (${broken}) {
        sheet.oncancel = e => e.preventDefault();
        area.addEventListener("touchmove", e => e.preventDefault(), {passive:false});
      }
      if (!${native}) sheet.onkeydown = e => {
        if (e.key === "Tab") e.preventDefault();
        if (e.key === "Escape" && !${broken}) {
          sheet.hidden = true; delete sheet.dataset.open; openerButton.focus();
        }
      };
    </script>`;
}

for (const native of [true, false]) {
  test(`hidden open siblings cannot mask a new ${native ? "native" : "custom"} dialog`, async () => {
    let html = "";
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0,
      fetch: () => new Response(html, { headers: { "Content-Type": "text/html" } }) });
    const engine = new KikuOracleEngine();
    try {
      for (const hidden of [
        '<dialog open hidden></dialog>',
        '<dialog open style="display:none"></dialog>',
        '<div role="dialog" data-open hidden></div>',
        '<div role="dialog" data-state="open" style="visibility:hidden"></div>',
        '<div hidden><dialog open></dialog></div>',
      ]) {
        const check = () => engine.verify({ url: server.url.href, targetSelector: "#open", emulateIPhone: true });
        html = hiddenSibling(hidden, native, true);
        const broken = await check();
        for (const code of ["ESCAPE_NOT_CLOSED", "MODAL_SCROLL_BLOCKED"]) {
          expect(broken.violations.find(v => v.code === code)?.target.selector, hidden + code).toBe("#sheet");
        }
        html = hiddenSibling(hidden, native, false);
        const fixed = await check();
        expect(fixed.violations, hidden).toEqual([]);
        expect(fixed.partial, hidden).toBe(false);
      }
    } finally {
      await engine.close();
      server.stop(true);
    }
  }, 60_000);
}
