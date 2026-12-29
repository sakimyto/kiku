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
