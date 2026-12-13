// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { KikuOracleEngine } from "../src/oracle.ts";
import { reportChecks } from "../src/oracle-delta.ts";
import { dependencies } from "../fixtures/headlessui/package.json";

const full = process.argv[2] === "--full";
if (process.argv.length !== (full ? 3 : 2)) throw new Error("Usage: bun run bench:tabs [--full]");
const build = await Bun.build({
  entrypoints: [join(import.meta.dir, "../fixtures/headlessui/tabs.jsx")],
  target: "browser",
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
});
if (!build.success) throw new Error("Run npm ci --prefix fixtures/headlessui --ignore-scripts first");
const js = await build.outputs[0]!.text();
const html = `<!doctype html><html lang="en"><title>Tab controls</title>
<style>body{background:white;color:black}button{width:76px;height:48px;color:black;background:white}
[aria-orientation=vertical] button{display:block}:focus-visible{outline:3px solid navy}</style>
<main id="root"></main><script src="/app.js"></script></html>`;
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const script = new URL(req.url).pathname === "/app.js";
    return new Response(script ? js : html, {
      headers: {
        "Content-Type": script ? "text/javascript" : "text/html",
        "Content-Security-Policy": "default-src 'self'; style-src 'unsafe-inline'; connect-src 'none'",
      },
    });
  },
});

function* matrix() {
  for (const mode of ["manual", "automatic"])
    for (const orientation of ["horizontal", "vertical"])
      for (const dir of ["ltr", "rtl"])
        for (const count of full ? [6, 7, 8, 9, 10] : [6])
          for (const start of full ? [0, 1, 2, 3, 4] : [1])
            for (const skip of full ? [0, 1, 2, 3, 4] : [2])
              yield { mode, orientation, dir, count, start, skip };
}

const engine = new KikuOracleEngine({ browser: "chromium" });
const cases = new Set<string>();
try {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
    page.setDefaultTimeout(3000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.name));
    for (const { mode, orientation, dir, count, start, skip } of matrix()) {
      const path = [mode, orientation, dir, count, start, skip].join("/");
      const url = new URL(path, server.url).href;
      const targetSelector = `[data-index="${start}"]`;
      await page.goto(url);
      const trigger = page.locator(targetSelector);
      // Compute expected movement from the enabled DOM order, independently
      // of the implementation, including RTL and wrapping past disabled tabs.
      const enabled = await page
        .getByRole("tab")
        .evaluateAll((nodes) =>
          nodes.filter((node) => !node.matches(":disabled")).map((node) => node.getAttribute("data-index"))
        );
      assert.equal(enabled.length, count - skip, path);
      const vertical = orientation === "vertical";
      const step = !vertical && dir === "rtl" ? -1 : 1;
      const current = enabled.indexOf(String(start));
      assert.ok(current >= 0, path);
      const expected = enabled[(current + step + enabled.length) % enabled.length]!;
      await trigger.press(vertical ? "ArrowDown" : "ArrowRight");
      await page.waitForFunction(
        (index) => document.activeElement?.getAttribute("data-index") === index,
        expected
      );
      assert.equal(
        await page.getByRole("tab", { selected: true }).getAttribute("data-index"),
        mode === "manual" ? String(start) : expected,
        path
      );
      assert.deepEqual(errors, [], path);
      const result = await engine.verify({
        url,
        targetSelector,
        viewports: ["900x700"],
        timeoutBudgetMs: 6000,
      });
      assert.equal(result.partial, false, path);
      assert.equal(result.summary.pageErrors?.length ?? 0, 0, path);
      assert.equal(result.summary.widgetsDiscovered, 1, path);
      assert.deepEqual([...reportChecks.get(result)!.observed.values()], [false], path);
      assert.deepEqual(result.violations, [], path);
      cases.add(path);
    }
  } finally {
    await browser.close();
  }
  assert.equal(cases.size, full ? 1000 : 8);
  console.log(
    JSON.stringify({
      library: "@radix-ui/react-tabs",
      version: dependencies["@radix-ui/react-tabs"],
      browser: "chromium",
      normalControls: cases.size,
      findings: 0,
    })
  );
} finally {
  server.stop(true);
  await engine.close();
}
