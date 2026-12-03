import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as playwright from "playwright-core";
import { compareCssParity, KikuOracleEngine, type BrowserEngine } from "../src/oracle.ts";

const engines: BrowserEngine[] = ["chromium", "firefox", "webkit"];
const markup = '<!doctype html><html lang="en"><title>Cross-engine fixture</title><main id="card">Card</main></html>';
const parityFixture = {
  html: markup,
  baselineCss: "#card { color: red }",
  candidateCss: "#card { color: blue }",
  properties: ["color"],
  viewports: ["375x812"],
};

for (const browser of engines) {
  test(`Oracle verification and CSS parity use ${browser} when installed`, async () => {
    const engine = new KikuOracleEngine({ browser });
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(markup, { headers: { "Content-Type": "text/html" } }),
    });
    try {
      const launched = await engine.ensureBrowser().catch((error: unknown) => {
        if (browser === "chromium" || existsSync(playwright[browser].executablePath())) throw error;
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toContain(`bunx playwright-core install ${browser}`);
        return undefined;
      });
      if (!launched) {
        await expect(compareCssParity({ ...parityFixture, browser })).rejects.toThrow(`bunx playwright-core install ${browser}`);
        return;
      }
      expect(launched.browserType().name()).toBe(browser);
      expect(await engine.ensureBrowser(browser)).toBe(launched);
      const report = await engine.verify({ url: server.url.href, browser, viewports: parityFixture.viewports });
      expect(report).toMatchObject({ url: server.url.href, mode: "route", partial: false });
      expect(await compareCssParity({ ...parityFixture, browser })).toMatchObject({
        browser, elementsChecked: 3, propertiesChecked: 3, mismatchedProperties: 1,
        diffs: [{ viewport: "375x812", selector: "#card", property: "color", baseline: "rgb(255, 0, 0)", candidate: "rgb(0, 0, 255)" }],
      });

      if (browser !== "chromium") {
        const chromium = await engine.ensureBrowser("chromium");
        expect(chromium.browserType().name()).toBe("chromium");
        expect(launched.isConnected()).toBe(false);
        await engine.verifyRoutes(server.url.href, ["/"], { browser, viewports: ["375x812"] });
        expect(chromium.isConnected()).toBe(false);
        expect((await engine.ensureBrowser()).browserType().name()).toBe(browser);
      }
    } finally {
      await engine.close();
      await server.stop(true);
    }
  }, 30_000);
}

test("empty PLAYWRIGHT_BROWSERS_PATH gives an engine-specific install command", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kiku-no-browsers-"));
  const originalPath = process.env["PLAYWRIGHT_BROWSERS_PATH"];
  process.env["PLAYWRIGHT_BROWSERS_PATH"] = dir;
  const engine = new KikuOracleEngine();
  try {
    for (const browser of engines) {
      await expect(engine.ensureBrowser(browser)).rejects.toThrow(`bunx playwright-core install ${browser}`);
    }
  } finally {
    if (originalPath === undefined) delete process.env["PLAYWRIGHT_BROWSERS_PATH"];
    else process.env["PLAYWRIGHT_BROWSERS_PATH"] = originalPath;
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("verify and compile --compare-css reject unknown browser names", () => {
  const cli = join(import.meta.dir, "../src/cli.ts");
  for (const args of [
    ["verify", "http://localhost/", "--browser", "banana"],
    ["compile", "--backend=kiku-native", "--compare-css=baseline.css", "--compare-html=fixture.html", "--browser=banana"],
  ]) {
    const result = Bun.spawnSync([process.execPath, cli, ...args]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString()).toContain("--browser requires one engine: chromium, firefox, or webkit");
    expect(result.stdout.toString()).toBe("");
  }
});
