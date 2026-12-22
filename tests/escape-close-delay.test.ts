import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import * as playwright from "playwright-core";
import { KikuOracleEngine } from "../src/oracle.ts";

const menu = (closeAfterMs: number) => `<!doctype html><html lang="en"><title>Menu</title>
<style>button { min-width: 80px; min-height: 48px; color: #111; background: #fff; border: 1px solid #111 }</style>
<main><button id="open" aria-haspopup="menu" aria-controls="menu">Open</button>
<div id="menu" role="menu" hidden><button role="menuitem">One</button></div></main>
<script>
  const trigger = document.getElementById("open"), menu = document.getElementById("menu");
  trigger.onclick = () => { menu.hidden = false; menu.firstElementChild.focus(); };
  menu.onkeydown = event => {
    if (event.key === "Escape") setTimeout(() => { menu.hidden = true; trigger.focus(); }, ${closeAfterMs});
  };
</script></html>`;

for (const browser of ["firefox", "webkit"] as const) {
  if (!existsSync(playwright[browser].executablePath()) && process.env.CI_ALL_ENGINES !== "1") continue;
  test(`${browser}: a menu that closes 20 ms after Escape is not late, one that needs 200 ms is`, async () => {
    const engine = new KikuOracleEngine({ browser });
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch: request => new Response(menu(Number(new URL(request.url).pathname.slice(1))), {
        headers: { "content-type": "text/html" },
      }),
    });
    try {
      for (const [delay, expected] of [[20, []], [200, ["ESCAPE_NOT_CLOSED"]]] as const) {
        const report = await engine.verify({
          url: `${server.url.origin}/${delay}`, targetSelector: "#open", viewports: ["800x600"], timeoutBudgetMs: 6000,
        });
        expect(report.partialReasons ?? []).toEqual([]);
        expect(report.violations.map(v => v.code)).toEqual([...expected]);
      }
    } finally {
      await engine.close();
      server.stop(true);
    }
  }, 20_000);
}
