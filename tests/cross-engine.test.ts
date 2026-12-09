import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as playwright from "playwright-core";
import { parseContractBoundary } from "../src/index.ts";
import { compareCssParity, KikuOracleEngine, type BrowserEngine } from "../src/oracle.ts";

const engines: BrowserEngine[] = ["chromium", "firefox", "webkit"];
const starterDir = join(import.meta.dir, "../design-system/starter");
const markup = '<!doctype html><html lang="en"><title>Cross-engine fixture</title><main id="card">Card</main></html>';
const noFocusRingMarkup = '<!doctype html><html lang="en"><head><title>No ring</title><style>button{min-width:48px;min-height:48px;background:#111;color:#fff;border:1px solid #111}button:focus,button:focus-visible{outline:none !important;box-shadow:none !important}</style></head><body><main><button type="button">Save</button></main></body></html>';
const inputTriggerBrokenModalMarkup = '<!doctype html><html lang="en"><head><title>Input modal</title><style>input{min-width:120px;min-height:48px;border:1px solid #111}input:focus,input:focus-visible{outline:2px solid #005fcc;outline-offset:2px}#dlg{display:none;position:fixed;inset:20px;background:#fff;color:#111;border:1px solid #111}#dlg.open{display:block}</style></head><body><main><input id="picker" type="text" readonly value="Open" aria-label="Open picker" aria-haspopup="dialog" aria-controls="dlg" onclick="document.getElementById(\'dlg\').classList.add(\'open\')"><div id="dlg" role="dialog" aria-modal="true"><p>Broken modal</p><button type="button">OK</button></div></main></body></html>';
const parityFixture = {
  html: markup,
  baselineCss: "#card { color: red }",
  candidateCss: "#card { color: blue }",
  properties: ["color"],
  viewports: ["375x812"],
};

for (const browser of engines) {
  const runsViewportsSequentially = browser === "webkit" && process.platform === "darwin";
  test(`Oracle verification and CSS parity use ${browser} when installed`, async () => {
    const engine = new KikuOracleEngine({ browser });
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const pathname = new URL(req.url).pathname;
        if (pathname === "/no-ring") return new Response(noFocusRingMarkup, { headers: { "Content-Type": "text/html" } });
        if (pathname === "/input-modal") return new Response(inputTriggerBrokenModalMarkup, { headers: { "Content-Type": "text/html" } });
        if (pathname.startsWith("/starter/")) {
          const file = join(starterDir, pathname.slice("/starter/".length));
          const ext = file.split(".").pop();
          const ct = ext === "html" ? "text/html" : ext === "css" ? "text/css" : "application/javascript";
          return new Response(readFileSync(file), { headers: { "Content-Type": ct } });
        }
        return new Response(markup, { headers: { "Content-Type": "text/html" } });
      },
    });
    try {
      const launched = await engine.ensureBrowser().catch((error: unknown) => {
        if (process.env.CI_ALL_ENGINES === "1" || browser === "chromium" || existsSync(playwright[browser].executablePath())) throw error;
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toContain(`npx playwright-core install ${browser}`);
        return undefined;
      });
      if (!launched) {
        await expect(compareCssParity({ ...parityFixture, browser })).rejects.toThrow(`npx playwright-core install ${browser}`);
        return;
      }
      expect(launched.browserType().name()).toBe(browser);
      expect(await engine.ensureBrowser(browser)).toBe(launched);
      const report = await engine.verify({ url: server.url.href, browser, viewports: parityFixture.viewports });
      expect(report).toMatchObject({ url: server.url.href, mode: "route", partial: false });

      // Keyboard focus ring defect must be caught on every engine (including macOS WebKit via Alt+Tab)
      const noRing = await engine.verify({ url: `${server.url.href}no-ring`, browser, viewports: ["1280x800"], timeoutBudgetMs: 10_000 });
      expect(noRing.partial).toBe(false);
      expect(noRing.violations.map(v => v.code)).toContain("FOCUS_RING_INVISIBLE");

      // Text-input overlay triggers must still click open on WebKit and catch broken modal defects
      const inputModal = await engine.verify({ url: `${server.url.href}input-modal`, browser, viewports: ["1280x800"], timeoutBudgetMs: 10_000 });
      expect(inputModal.partial).toBe(false);
      expect(inputModal.summary.errorCount, JSON.stringify({
        browser, durationMs: inputModal.durationMs, widgets: inputModal.summary.widgetsDiscovered,
        states: inputModal.summary.statesExplored, reasons: inputModal.partialReasons,
        violations: inputModal.violations.map(v => v.code),
      })).toBeGreaterThanOrEqual(2);
      expect(inputModal.violations.map(v => v.code)).toContain("ESCAPE_NOT_CLOSED");

      // Built 80-component Kiku Reference starter must verify cleanly with 0 errors and 0 warnings on every engine
      const contract = await parseContractBoundary({ contractPath: join(import.meta.dir, "../design-system/kiku.contract.ts") });
      const starter = await engine.verify({
        url: `${server.url.href}starter/patterns.html`,
        browser,
        contract,
        viewports: ["375x812", "1280x800"],
        // macOS WebKit serializes viewport probes to preserve keyboard focus.
        timeoutBudgetMs: runsViewportsSequentially ? 30_000 : 15_000,
      });
      expect(starter.partial, JSON.stringify({
        browser, durationMs: starter.durationMs, reasons: starter.partialReasons, summary: starter.summary,
      })).toBe(false);
      expect(starter.summary, JSON.stringify(starter.violations)).toMatchObject({
        passed: true, errorCount: 0, warningCount: 0, skippedComplexBackgroundCount: 0,
      });
      expect(starter.summary.widgetsDiscovered).toBeGreaterThanOrEqual(15);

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
  }, runsViewportsSequentially ? 60_000 : 45_000);
}

test("macOS WebKit recovers an overlay click when only mousedown was delivered", async () => {
  if (process.platform !== "darwin" || !existsSync(playwright.webkit.executablePath())) return;
  const engine = new KikuOracleEngine({ browser: "webkit" });
  const deliveredClickDetail = 17;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: req => {
      const phase = new URL(req.url).pathname;
      const html = phase === "/opens-on-press" ? inputTriggerBrokenModalMarkup.replace("onclick=", "onmousedown=") :
        inputTriggerBrokenModalMarkup.replace('onclick="', `onclick="if (event.detail !== ${deliveredClickDetail}) return; `);
      return new Response(html, { headers: { "Content-Type": "text/html" } });
    },
  });
  const attempts = new Map<string, number>();
  try {
    const browser = await engine.ensureBrowser<playwright.Browser>();
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async options => {
      const context = await newContext(options);
      context.on("page", page => {
        const locate = page.locator.bind(page);
        page.locator = (selector, options) => {
          const locator = locate(selector, options);
          const first = locator.first.bind(locator);
          locator.first = () => {
            const target = first();
            const click = target.click.bind(target);
            target.click = async options => {
              if (await target.getAttribute("id") !== "picker") return click(options);
              const phase = new URL(page.url()).pathname;
              const count = (attempts.get(phase) ?? 0) + 1;
              attempts.set(phase, count);
              if (count === 1 || phase === "/never-arrives") {
                return target.dispatchEvent("mousedown", { bubbles: true, button: 0 });
              }
              // Deliver the retry explicitly here. The smoke test above exercises the native input path.
              return target.dispatchEvent("click", { bubbles: true, composed: true, button: 0, detail: deliveredClickDetail });
            };
            return target;
          };
          return locator;
        };
      });
      return context;
    };
    const verify = (path: string) => engine.verify({ url: new URL(path, server.url).href, viewports: ["1280x800"], timeoutBudgetMs: 10_000 });
    const recovered = await verify("/recovers");
    const recoveryDetails = JSON.stringify({
      reasons: recovered.partialReasons, attempts: attempts.get("/recovers"),
      widgets: recovered.summary.widgetsDiscovered, states: recovered.summary.statesExplored,
      violations: recovered.violations.map(v => v.code),
    });
    expect(recovered.partial, recoveryDetails).toBe(false);
    expect(attempts.get("/recovers"), recoveryDetails).toBeGreaterThanOrEqual(2);
    expect(recovered.violations.map(v => v.code), recoveryDetails).toContain("ESCAPE_NOT_CLOSED");
    const unresolved = await verify("/never-arrives");
    expect(unresolved.partialReasons).toContain("trigger-click-failed");
    expect(unresolved.violations.map(v => v.code)).not.toContain("ESCAPE_NOT_CLOSED");
    expect(attempts.get("/never-arrives")).toBe(2);
    const openedOnPress = await verify("/opens-on-press");
    expect(openedOnPress.partial).toBe(false);
    expect(openedOnPress.violations.map(v => v.code)).toContain("ESCAPE_NOT_CLOSED");
  } finally {
    await engine.close();
    server.stop(true);
  }
}, 20_000);

test("same-document verification survives WebKit-style performance.timeOrigin jitter while still catching same-URL reloads", async () => {
  const jitterScript = '<script>let __n=0;Object.defineProperty(performance,"timeOrigin",{configurable:true,get(){return 1700000000000+(++__n%2);}});</script>';
  const jitterModalHtml = inputTriggerBrokenModalMarkup.replace("<head>", `<head>${jitterScript}`);
  const sameUrlReloadHtml = '<!doctype html><html lang="en"><head><title>Same-URL reload</title><style>button{min-width:120px;min-height:48px;border:1px solid #111;background:#fff;color:#111}button:focus,button:focus-visible{outline:2px solid #005fcc;outline-offset:2px}#dlg{display:none;position:fixed;inset:20px;background:#fff;color:#111;border:1px solid #111}#dlg.open{display:block}</style></head><body><main><button id="reloader" type="button" aria-haspopup="dialog" aria-controls="ghost" onclick="location.reload()">Reload</button><div id="ghost" role="dialog" aria-modal="true" hidden><button type="button">Close</button></div><button id="broken" type="button" aria-haspopup="dialog" aria-controls="dlg" onclick="document.getElementById(\'dlg\').classList.add(\'open\')">Broken</button><div id="dlg" role="dialog" aria-modal="true"><p>Broken modal</p><button type="button">OK</button></div></main></body></html>';
  let reloadHits = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const pathname = new URL(req.url).pathname;
      if (pathname === "/reload-first") {
        reloadHits++;
        return new Response(sameUrlReloadHtml, { headers: { "Content-Type": "text/html" } });
      }
      return new Response(jitterModalHtml, { headers: { "Content-Type": "text/html" } });
    },
  });
  const targetBrowsers: BrowserEngine[] = ["chromium"];
  if (existsSync(playwright.webkit.executablePath())) targetBrowsers.push("webkit");
  try {
    for (const browser of targetBrowsers) {
      const engine = new KikuOracleEngine({ browser });
      try {
        const jitter = await engine.verify({ url: `${server.url.href}jitter-modal`, browser, viewports: ["1280x800"], timeoutBudgetMs: 10_000 });
        expect(jitter.partial).toBe(false);
        expect(jitter.summary.errorCount).toBeGreaterThanOrEqual(2);
        expect(jitter.violations.map(v => v.code)).toContain("ESCAPE_NOT_CLOSED");

        const hitsBefore = reloadHits;
        const reloaded = await engine.verify({ url: `${server.url.href}reload-first`, browser, viewports: ["1280x800"], timeoutBudgetMs: 10_000 });
        expect(reloadHits).toBeGreaterThan(hitsBefore + 1);
        expect(reloaded.partial).toBe(false);
        expect(reloaded.violations.map(v => v.code)).toContain("ESCAPE_NOT_CLOSED");
      } finally {
        await engine.close();
      }
    }
  } finally {
    await server.stop(true);
  }
}, 45_000);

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
