// SPDX-License-Identifier: MIT
// Run after bun run build. Exercise the shipped JS and the MCP reply text.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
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

function cart(strategy) {
  const css = `:root { --foreground:#111; --background:white; --hint:#222 }
    ${switches[strategy]("--foreground:white; --background:#111; --hint:#222")}`;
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
  return { css, render };
}

async function history(engine, browser, strategy, viewports) {
  const { css, render } = cart(strategy);
  const design = await parseContractBoundary({ themeCssContent: css });
  assert.equal(design.visual.themeSwitchStrategy, strategy);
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

// Run both engines with the same explicit contract to isolate state coverage
// from CSS parsing and MCP formatting. Each control gets a fresh broken baseline.
async function compare(engine, browser, strategy, version) {
  const { render } = cart(strategy);
  const contract = await parseContractBoundary({ contractInput: {
    themeSwitchStrategy: strategy, inks: { body: { light: "#111", dark: "#fff" } },
  } });
  async function visit(color, order, extra = "") {
    page = render(color, extra);
    return engine.verify({ url, browser, contract, viewports: order, blockMutations: "always", timeoutBudgetMs: 10000 });
  }
  const mobileFirst = widths.slice().reverse();
  const clean = await visit("var(--foreground)", widths);
  async function seed() {
    const broken = await visit("var(--hint)", mobileFirst);
    assert.equal(broken.partial, false);
    assert.equal(broken.violations.length, 1);
    const [v] = broken.violations;
    assert.equal(v.target.selector, "#total");
    assert.equal(v.code, "COMPUTED_CONTRAST_FAIL");
    return v.id;
  }
  const original = await seed();
  const swapped = await visit("var(--hint)", widths);
  const beforeHide = await seed();
  const hidden = await visit("var(--hint)", mobileFirst, "#panel { display:none }");
  const beforeFix = await seed();
  const repaired = await visit("var(--foreground)", mobileFirst);
  const result = {
    clean: !clean.partial && clean.violations.length === 0,
    retained: !swapped.partial && swapped.delta?.remaining.includes(original) === true,
    falseFixAfterSwap: swapped.delta?.fixed.includes(original) === true,
    falseFixAfterHide: hidden.delta?.fixed.includes(beforeHide) === true,
    withheld: hidden.partial && !hidden.delta && hidden.partialReasons?.includes("contrast-recheck-incomplete") === true,
    fixed: !repaired.partial && !repaired.violations.length && repaired.delta?.fixed.includes(beforeFix) === true,
  };
  console.log(JSON.stringify({ browser, strategy, version, ...result }));
  if (version === "current") assert.deepEqual(result, {
    clean: true, retained: true, falseFixAfterSwap: false, falseFixAfterHide: false, withheld: true, fixed: true,
  });
}

async function runComparison(dist) {
  const baseline = await import(pathToFileURL(resolve(dist, "oracle.js")).href);
  for (const browser of ["chromium", "firefox", "webkit"]) {
    for (const [version, Engine] of [["baseline", baseline.KikuOracleEngine], ["current", KikuOracleEngine]]) {
      const engine = new Engine({ browser });
      try {
        for (const strategy of Object.keys(switches)) await compare(engine, browser, strategy, version);
      } finally {
        await engine.close();
      }
    }
  }
}

async function runHistories() {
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
}

try {
  if (process.argv[2] === "--compare-dist") await runComparison(process.argv[3]);
  else await runHistories();
} finally {
  server.close();
}
