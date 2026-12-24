// SPDX-License-Identifier: MIT
import { expect, test } from "bun:test";
import type { Browser } from "playwright-core";
import { createOfpCapsule, renderOfpCapsuleHtml } from "../src/ofp.ts";
import { replay } from "../src/ofp-runner.ts";
import { KikuOracleEngine } from "../src/oracle.ts";

test("OFP replay allows a slow first response but keeps the 3s interaction timeout", async () => {
  const value = createOfpCapsule("nested-escape");
  if (process.env.CI_ALL_ENGINES === "1") value.env.engine = "firefox";
  const engine = new KikuOracleEngine({ browser: value.env.engine });
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const slow = new URL(request.url).pathname === "/slow";
      if (slow) await Bun.sleep(3400);
      return new Response(slow ? renderOfpCapsuleHtml(value, "repaired") : "<main></main>", {
        headers: { "content-type": "text/html" },
      });
    },
  });
  try {
    const browser = await engine.ensureBrowser<Browser>();
    expect(await replay(browser, new URL("/slow", server.url).href, value)).toBe(true);
    await expect(replay(browser, new URL("/missing", server.url).href, value))
      .rejects.toThrow(/locator\.focus: Timeout 3000ms exceeded/);
  } finally {
    await engine.close();
    await server.stop(true);
  }
}, 25_000);
