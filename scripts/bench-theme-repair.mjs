// SPDX-License-Identifier: MIT
// Run after bun run build. Exercise the shipped JS and the MCP reply text.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { encode } from "gpt-tokenizer/encoding/o200k_base";
import { parseContractBoundary } from "../dist/contract.js";
import { handleMcpRequest } from "../dist/mcp.js";
import { KikuOracleEngine } from "../dist/oracle.js";

const switches = {
  class: rules => `.dark { ${rules} }`,
  "data-theme": rules => `[data-theme="dark"] { ${rules} }`,
  media: rules => `@media (prefers-color-scheme: dark) { :root { ${rules} } }`,
};
const widths = ["1280x800", "375x812"];
let page = "", visits = 0;
const server = createServer((req, res) => {
  if (req.url !== "/order") return res.writeHead(404).end();
  visits++;
  res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" }).end(page);
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${server.address().port}/order`;

async function history(engine, browser, strategy, viewports) {
  const css = `:root { --foreground:#111; --background:white; --hint:#222 }
    ${switches[strategy]("--foreground:white; --background:#111; --hint:#222")}`;
  const design = await parseContractBoundary({ themeCssContent: css });
  assert.equal(design.visual.themeSwitchStrategy, strategy);
  const render = (color, extra = "") => `<!doctype html>
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <style>${css}
    body { color:var(--foreground); background:var(--background) }
    button { min-height:48px; min-width:90px; color:black; background:white }
    button:focus-visible { outline:3px solid #1671d8 }
    @media (max-width:600px) { #total { color:${color} } }
    ${extra}</style>
    <p id="shipping">Standard shipping</p>
    <button id="open" aria-controls="panel" aria-expanded="false"
      onclick="panel.hidden = !panel.hidden; this.setAttribute('aria-expanded', !panel.hidden)">Order</button>
    <section id="panel" hidden><p id="total">Cart total</p></section>`;
  const input = { url, browser, viewports, format: "changes", blockMutations: "always", budgetMs: 10000 };
  async function call(args) {
    const before = visits;
    const { result, error } = await handleMcpRequest(engine, {
      method: "tools/call", jsonrpc: "2.0", id: 1, params: { name: "kiku_verify", arguments: args },
    }, design);
    assert.ifError(error);
    const text = result.content[0].text;
    assert.ok(!result.isError, text);
    assert.ok(visits >= before + viewports.length, "each width must load the document");
    const reply = result.structuredContent;
    if (reply.same) {
      assert.equal(text, "same");
      assert.equal(encode(text).length, 1);
    } else assert.equal(text, JSON.stringify(reply));
    return reply;
  }
  page = render("var(--foreground)");
  const clean = await call(input);
  assert.deepEqual(clean.findings, []);
  assert.ok(clean.recheck);
  page = render("var(--hint)");
  const broken = await call({ recheck: clean.recheck });
  assert.equal(broken.base, clean.recheck);
  assert.equal(broken.upsert.length, 1);
  const [issue] = broken.upsert;
  assert.equal(issue.target, "#total");
  assert.equal(issue.code, "COMPUTED_CONTRAST_FAIL");
  assert.equal(issue.viewport, widths[1]);
  assert.ok(issue.steps.some(s => s.startsWith("click(")));
  assert.ok(issue.steps.includes("theme:dark"));
  assert.equal(issue.fix.token, "var(--foreground)");
  assert.ok(issue.fix.ratio >= 4.5);
  assert.ok((await call({ recheck: broken.recheck })).same);
  page = render(issue.fix.token, "#panel { display:none }");
  const missed = await call({ recheck: broken.recheck });
  assert.ok(missed.incomplete.includes("contrast-recheck-incomplete"));
  assert.equal(missed.removed, undefined);
  assert.equal(missed.recheck, undefined);
  page = render(issue.fix.token);
  const repaired = await call({ recheck: broken.recheck });
  assert.deepEqual(repaired.removed, [issue.id]);
  assert.equal(repaired.errors + repaired.warnings, 0);
  assert.ok((await call({ recheck: repaired.recheck })).same);
  page = render(issue.fix.token, "#shipping { color:var(--hint) }");
  const adjacent = await call({ recheck: broken.recheck });
  assert.deepEqual(adjacent.removed, [issue.id]);
  assert.equal(adjacent.upsert.length, 1);
  assert.equal(adjacent.upsert[0].target, "#shipping");
  assert.equal(adjacent.errors, 1);
}

try {
  for (const browser of ["chromium", "firefox", "webkit"]) {
    const engine = new KikuOracleEngine({ browser });
    try {
      for (const strategy of Object.keys(switches)) {
        for (const order of [widths, widths.slice().reverse()]) {
          const before = visits;
          await history(engine, browser, strategy, order);
          console.log(JSON.stringify({ browser, strategy, order, visits: visits - before, passed: true }));
        }
      }
    } finally {
      await engine.close();
    }
  }
} finally {
  server.close();
}
