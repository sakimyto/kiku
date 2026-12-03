import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromiumSandboxOptions, compareCssParity, KikuOracleEngine, routeChanged } from "../src/oracle.ts";
import { formatOraclePretty, formatOracleSarif } from "../src/formatters.ts";

const engine = new KikuOracleEngine();
let server: ReturnType<typeof Bun.serve>;
beforeAll(() => {
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/private") return Response.redirect(new URL("/login", req.url));
    if (path === "/api") return new Response('{"ok":false}', { headers: { "Content-Type": "application/json" } });
    if (path === "/spa-guard") {
      return new Response(
        '<!doctype html><html lang=en><title>App</title><main>App</main><script>fetch("/api").then(() => history.replaceState(null, "", "/login"));</script></html>',
        { headers: { "Content-Type": "text/html" } },
      );
    }
    if (path === "/js-replace") {
      return new Response(
        '<!doctype html><html lang=en><title>App</title><main>App</main><script>fetch("/api").then(() => location.replace("/login"));</script></html>',
        { headers: { "Content-Type": "text/html" } },
      );
    }
    const status = path === "/404" ? 404 : path === "/500" ? 500 : 200;
    return new Response("<!doctype html><html lang=en><title>Fixture</title><main>Page</main></html>", {
      status, headers: { "Content-Type": "text/html" },
    });
  } });
});
afterAll(async () => {
  await engine.close();
  await server.stop(true);
});

const viewports = ["800x600"];
const css = { viewports, baselineCss: "", candidateCss: "", properties: ["color"] };
async function expectRejectMessage(promise: Promise<unknown>, expected: string | RegExp) {
  const err = await promise.then(() => null, (cause: unknown) => cause);
  expect(err).toBeInstanceOf(Error);
  const message = (err as Error).message;
  if (typeof expected === "string") expect(message).toContain(expected);
  else expect(message).toMatch(expected);
}
for (const status of [404, 500]) {
  test(`main document HTTP ${status} blocks verification and parity`, async () => {
    const url = new URL(String(status), server.url).href;
    const report = await engine.verify({ url, viewports });
    expect(report).toMatchObject({ httpStatus: status, finalUrl: url, summary: { passed: false, errorCount: 1 } });
    expect(report.violations[0]).toMatchObject({ severity: "error", code: "HTTP_STATUS_ERROR" });
    expect(formatOraclePretty(report)).toContain(`HTTP ${status}`);
    expect(JSON.parse(formatOracleSarif(report)).runs[0].properties).toMatchObject({ httpStatus: status, finalUrl: url });
    await expectRejectMessage(compareCssParity({ url, ...css }), `HTTP ${status}`);
  }, 15000);
}

test("unexpected route redirects are incomplete and CSS comparison requires opt-in", async () => {
  const url = new URL("private", server.url).href;
  const finalUrl = new URL("login", server.url).href;
  const batch = await engine.verifyRoutes(server.url.href, ["/private", "/login"], { viewports });
  expect(batch.routes[0]?.report).toMatchObject({ httpStatus: 200, finalUrl, partial: true, partialReasons: ["redirected"] });
  expect(batch.routes[1]?.report.partial).toBe(false);
  expect(await engine.verify({ url, allowRedirects: true, viewports })).toMatchObject({ partial: false, finalUrl });
  await expectRejectMessage(compareCssParity({ url, ...css }), /redirected/);
  expect((await compareCssParity({ url, allowRedirects: true, ...css })).parityPct).toBe(100);
}, 15000);

test("client-side SPA redirects (history.replaceState and location.replace) mark redirected and update finalUrl", async () => {
  const finalUrl = new URL("login", server.url).href;
  for (const path of ["spa-guard", "js-replace"]) {
    const url = new URL(path, server.url).href;
    const report = await engine.verify({ url, viewports });
    expect(report).toMatchObject({ partial: true, finalUrl });
    expect(report.partialReasons).toContain("redirected");
    await expectRejectMessage(compareCssParity({ url, ...css }), /redirected/);
  }
}, 30000);

test("redirect policy compares origin and pathname", () => {
  expect(routeChanged("https://example.com", "https://example.com/")).toBe(false);
  expect(routeChanged("https://example.com/app?tab=1", "https://example.com/app?tab=2#top")).toBe(false);
  expect(routeChanged("https://example.com/app", "https://other.example/app")).toBe(true);
  expect(routeChanged("https://example.com/app", "https://example.com:8080/app")).toBe(true);
});

test("invalid targets, viewports and storage state fail before launching any browser", async () => {
  const launch = spyOn(KikuOracleEngine.prototype, "ensureBrowser").mockRejectedValue(new Error("unexpected launch"));
  try {
    for (const url of ["file:///etc/hosts", "javascript:void(0)", "data:text/html,hello"]) {
      await expect(engine.verify({ url })).rejects.toThrow(/HTTP or HTTPS/);
      await expect(engine.verifyRoutes(server.url.href, ["/ok", url])).rejects.toThrow(/HTTP or HTTPS/);
      await expect(compareCssParity({ url, ...css })).rejects.toThrow(/HTTP or HTTPS/);
    }
    for (const value of ["banana", "0x0", "-10x600", "800x", "abcx600"]) {
      await expect(engine.verify({ url: server.url.href, viewports: [value] })).rejects.toThrow(/viewport/i);
      await expect(compareCssParity({ ...css, html: "", viewports: [value] })).rejects.toThrow(/viewport/i);
    }
    const dir = mkdtempSync(join(tmpdir(), "kiku-storage-test-"));
    try {
      for (const path of [dir, join(dir, "missing.json")]) {
        await expect(engine.verify({ url: server.url.href, storageStatePath: path })).rejects.toThrow(/storageStatePath/);
        await expect(compareCssParity({ url: server.url.href, ...css, storageStatePath: path })).rejects.toThrow(/storageStatePath/);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(launch).not.toHaveBeenCalled();
  } finally {
    launch.mockRestore();
  }
});

test("Chromium disables the sandbox only for root or explicit CI", () => {
  for (const ci of [undefined, "false", "0"]) {
    expect(chromiumSandboxOptions(501, ci).chromiumSandbox).toBe(true);
    expect(chromiumSandboxOptions(undefined, ci).chromiumSandbox).toBe(true);
    expect(chromiumSandboxOptions(0, ci).chromiumSandbox).toBe(false);
  }
  for (const ci of ["true", "1"]) expect(chromiumSandboxOptions(501, ci).chromiumSandbox).toBe(false);
});

test("empty PLAYWRIGHT_BROWSERS_PATH gives an engine-specific install command", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kiku-no-browsers-"));
  const originalPath = process.env["PLAYWRIGHT_BROWSERS_PATH"];
  process.env["PLAYWRIGHT_BROWSERS_PATH"] = dir;
  const engine = new KikuOracleEngine();
  try {
    for (const browser of ["chromium", "firefox", "webkit"] as const) {
      await expect(engine.ensureBrowser(browser)).rejects.toThrow(`npx playwright-core install ${browser}`);
    }
  } finally {
    if (originalPath === undefined) delete process.env["PLAYWRIGHT_BROWSERS_PATH"];
    else process.env["PLAYWRIGHT_BROWSERS_PATH"] = originalPath;
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
