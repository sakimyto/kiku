// SPDX-License-Identifier: MIT
// Run this file in a project with @sakimyto/kiku, playwright-core and Chromium.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { KikuOracleEngine } from "@sakimyto/kiku/oracle";

const browser = process.argv[2] ?? "chromium";
assert.ok(["chromium", "firefox", "webkit"].includes(browser), "Use chromium, firefox or webkit");

// Only CSS changes between runs. The fixed toolbar appears on keyboard focus.
let patch = "";
const server = createServer((request, response) => {
  if (request.method !== "GET" || request.url !== "/") {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  });
  response.end(`<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Review order</title>
<style>
  body { --bar: 72px; margin: 0; color: #15261c; background: white; }
  header { position: fixed; inset: 0 0 auto; z-index: 1; height: var(--bar);
           transform: translateY(-100%); color: white; background: #163928; }
  body:focus-within header { transform: none; }
  main { padding: 12px 24px; }
  button { width: 160px; height: 44px; color: #15261c; background: white; }
  button:focus-visible { outline: 3px solid #0059be; outline-offset: 2px; }
  ${patch}
</style>
<header id="toolbar">Review order</header>
<main><button type="button" id="checkout">Checkout</button></main>
</html>`);
});
const engine = new KikuOracleEngine({ browser });
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}/`;
  async function measure(css) {
    patch = css;
    const report = await engine.verify({ url, viewports: ["800x600"], timeoutBudgetMs: 5000 });
    assert.equal(report.partial, false, `Incomplete observation: ${report.partialReasons}`);
    return report;
  }

  const before = await measure("");
  const failure = before.violations.find(v => v.code === "FOCUS_OBSCURED" && v.target.selector === "#checkout");
  assert.ok(failure, "Expected the keyboard target to be hidden");
  assert.equal(failure.measured.obscuredBy, "#toolbar");
  assert.deepEqual(failure.statePath, ["initial", "Tab(1)"]);

  const cosmetic = "button:focus-visible { outline-width: 5px; }";
  const unchanged = await measure(cosmetic);
  assert.ok(unchanged.delta?.remaining.includes(failure.id), "A wider ring must not count as a repair");

  const repair = "main { padding-block-start: calc(var(--bar) + 12px); }";
  const after = await measure(repair);
  assert.ok(after.delta?.fixed.includes(failure.id), "Expected a verified repair");
  assert.deepEqual(after.delta.newlyIntroduced, []);
  assert.deepEqual(after.violations, []);
  console.log(JSON.stringify({
    browser, code: failure.code, target: failure.target.selector, steps: failure.statePath,
    coveredBy: failure.measured.obscuredBy, height: failure.measured.obscurerHeight,
    cosmetic, remaining: unchanged.delta.remaining, repair, fixed: after.delta.fixed,
    newlyIntroduced: after.delta.newlyIntroduced,
  }, null, 2));
} finally {
  server.close();
  server.closeAllConnections();
  await engine.close();
}
