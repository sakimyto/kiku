// SPDX-License-Identifier: MIT
import { createServer } from "node:http";
import { once } from "node:events";
import { KikuOracleEngine } from "./oracle.ts";

// A one-button modal. The cosmetic revision changes only its caption.
function fixture(stage: "broken" | "cosmetic" | "repaired") {
  return `<!doctype html><html lang="en"><title>Focus check</title>
  <style>body{color:#111;background:white}button{min-width:96px;min-height:48px}
  :focus-visible{outline:3px solid navy}#panel{position:fixed;inset:80px;background:white}</style>
  <main><button id="open" aria-haspopup="dialog" aria-controls="panel" aria-expanded="false">Settings</button>
  <div id="panel" role="dialog" aria-modal="true" aria-label="Settings" hidden>
    <button id="close">${stage === "broken" ? "Done" : "Close"}</button>
  </div></main>
  <script>
  const openerButton = document.querySelector("#open"), panel = document.querySelector("#panel"),
    closeButton = document.querySelector("#close");
  openerButton.onclick = () => {
    panel.hidden = false;
    openerButton.setAttribute("aria-expanded", "true");
    closeButton.focus();
  };
  closeButton.onclick = () => {
    panel.hidden = true;
    openerButton.setAttribute("aria-expanded", "false");
    openerButton.focus();
  };
  document.onkeydown = e => {
    if (panel.hidden) return;
    if (e.key === "Escape") closeButton.click();
    ${stage === "repaired" ? 'if (e.key === "Tab") { e.preventDefault(); closeButton.focus(); }' : ""}
  };
  </script></html>`;
}

export async function runRepairDemo() {
  const engine = new KikuOracleEngine({ browser: "chromium" });
  let html = fixture("broken");
  const server = createServer((request, response) => {
    if (request.method !== "GET" || request.url !== "/") return response.writeHead(404).end();
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'",
    });
    response.end(html);
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Could not start the local demo");
    const check = async () => {
      const report = await engine.verify({
        url: `http://127.0.0.1:${address.port}/`,
        viewports: ["900x700"],
        blockMutations: "always",
        timeoutBudgetMs: 6000,
      });
      if (report.partial || report.summary.pageErrors?.length || report.httpStatus !== 200) {
        throw new Error("Incomplete browser observation. Repair unverified.");
      }
      return report;
    };
    const before = await check();
    const failure = before.violations[0];
    if (before.violations.length !== 1 || failure?.code !== "FOCUS_TRAP_ESCAPE")
      throw new Error("Could not isolate the expected focus escape. Repair unverified.");
    const { id, code } = failure;
    html = fixture("cosmetic");
    const edited = await check();
    const cosmetic = edited.delta;
    if (
      edited.violations.length !== 1 ||
      cosmetic?.remaining.length !== 1 ||
      cosmetic.remaining[0] !== id ||
      cosmetic.fixed.length ||
      cosmetic.newlyIntroduced.length
    )
      throw new Error("The cosmetic edit did not preserve the original finding. Repair unverified.");
    html = fixture("repaired");
    const after = await check();
    const repaired = after.delta;
    if (
      after.violations.length ||
      repaired?.fixed.length !== 1 ||
      repaired.fixed[0] !== id ||
      repaired.remaining.length ||
      repaired.newlyIntroduced.length
    )
      throw new Error("Could not confirm the repair in Chromium.");
    return {
      code,
      id,
      counts: [before, edited, after].map((report) => report.violations.length),
      cosmetic,
      repaired,
    };
  } finally {
    server.close();
    await engine.close();
  }
}
