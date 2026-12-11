import { afterAll, expect, test } from "bun:test";
import type { Browser, BrowserContextOptions } from "playwright-core";
import { KikuOracleEngine, routeChanged } from "../src/oracle.ts";

const engine = new KikuOracleEngine();
let startupWrites = 0;
const html = (body: string) => new Response(body, { headers: { "Content-Type": "text/html" } });
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 20, fetch(req) {
  const { pathname, searchParams } = new URL(req.url);
  const delay = Number(searchParams.get("delay"));
  switch (pathname) {
    case "/replace": return html(`<main>Start</main><script>setTimeout(() => location.replace("/end"), ${delay})</script>`);
    case "/meta": return html(`<meta http-equiv="Refresh" content="${delay}; URL=/end"><main>Start</main>`);
    case "/loop1": case "/loop2": return html(`<script>setTimeout(() => location.replace("/loop${pathname.endsWith("1") ? 2 : 1}"), 30)</script>`);
    case "/docs": return Response.redirect(new URL("/docs/", req.url));
    case "/json": return Response.json({});
    case "/empty": return html("<body><div hidden>Hidden</div></body>");
    case "/blank-spa": return html('<body><div id="root"></div></body>');
    case "/error": return html('<main>Page</main><script>throw new Error("fixture failed")</script>');
    case "/self-refresh": return html('<meta http-equiv="refresh" content="300;url=/self-refresh"><main>Dashboard</main>');
    case "/hop1": return Response.redirect(new URL("/hop2", req.url));
    case "/hop2": return Response.redirect(new URL("/hop3", req.url));
    case "/hop3": return Response.redirect(new URL("/end", req.url));
    case "/js-hop1": return html('<script>location.replace("/js-hop2")</script>');
    case "/js-hop2": return html('<script>location.replace("/js-hop3")</script>');
    case "/js-hop3": return html('<script>location.replace("/end")</script>');
    case "/cookie-bounce": {
      if (req.headers.get("cookie")?.includes("ok=1")) return html("<main>Authenticated</main>");
      return Response.redirect(new URL("/setcookie", req.url));
    }
    case "/setcookie": return new Response(null, {
      status: 302,
      headers: { "Set-Cookie": "ok=1; Path=/", Location: new URL("/cookie-bounce", req.url).href },
    });
    case "/late-target-timer": return html('<div id="root"></div><script>setTimeout(() => { document.getElementById("root").innerHTML = \'<button id="pop" type="button" aria-haspopup="dialog" aria-controls="dlg" style="min-width:48px;min-height:48px" onclick="dlg.showModal();closeBtn.focus()">Open</button><dialog id="dlg"><button id="closeBtn" type="button" style="min-width:48px;min-height:48px" onclick="dlg.close()">Close</button></dialog>\'; }, 300);</script>');
    case "/late-target-fetch": return html('<div id="root"></div><script>fetch("/slow-api").then(() => { document.getElementById("root").innerHTML = \'<button id="pop" type="button" aria-haspopup="dialog" aria-controls="dlg" style="min-width:48px;min-height:48px" onclick="dlg.showModal();closeBtn.focus()">Open</button><dialog id="dlg"><button id="closeBtn" type="button" style="min-width:48px;min-height:48px" onclick="dlg.close()">Close</button></dialog>\'; });</script>');
    case "/slow-api": return new Promise<Response>(r => setTimeout(() => r(Response.json({ ok: true })), 200));
    case "/observe-startup": return html('<main>Dashboard<div role="tablist"></div></main><script>fetch("/observer-data");fetch("/observer-write",{method:"POST"})</script>');
    case "/observer-data": return new Promise<Response>(r => setTimeout(() => r(Response.json({})), 450));
    case "/observer-write": {
      if (req.method === "POST") startupWrites++;
      return new Response(null, { status: 204 });
    }
    case "/redirect-target": return html('<main>Loading</main><script>setTimeout(() => location.replace("/target-landed"), 400)</script>');
    case "/target-landed": return html('<button id="b" type="button" aria-haspopup="dialog" aria-controls="dlg" style="min-width:48px;min-height:48px" onclick="dlg.showModal();closeBtn.focus()">Open</button><dialog id="dlg"><button id="closeBtn" type="button" style="min-width:48px;min-height:48px" onclick="dlg.close()">Close</button></dialog>');
    case "/post-popover": return html('<button id="pop" type="button" aria-haspopup="dialog" aria-controls="dlg" style="min-width:48px;min-height:48px" onclick="dlg.showModal();closeBtn.focus();fetch(\'/save\',{method:\'POST\'}).then(r=>r.json()).then(d=>{window.__saved=d.x})">Open</button><dialog id="dlg"><button id="closeBtn" type="button" style="min-width:48px;min-height:48px" onclick="dlg.close()">Close</button></dialog>');
    case "/post-load-json": return html('<main>Loaded</main><script>fetch("/save",{method:"POST"}).then(r=>r.json()).then(d=>{window.__saved=d.x});</script>');
    case "/post-load-text-parse": return html('<main>Loaded</main><script>fetch("/save",{method:"POST"}).then(r=>r.text()).then(t=>JSON.parse(t));</script>');
    case "/post-then-throw": return html('<main>Loaded</main><script>fetch("/save",{method:"POST"}).then(()=>{ throw new Error("real post-boot crash"); });</script>');
    case "/save": return Response.json({ x: 1 });
    case "/timeout": return new Promise<Response>(() => {});
    default: return html("<main>Page</main>");
  }
} });
afterAll(async () => { await engine.close(); server.stop(true); });
const url = (path: string) => new URL(path, server.url).href;
const verify = (path: string, options = {}) => engine.verify({ url: url(path), viewports: ["800x600"], ...options });

for (const path of ["/meta?delay=0", "/meta?delay=1", ...[0, 400, 800].map(ms => `/replace?delay=${ms}`)]) {
  test(`settles ${path} on the landed document`, async () => {
    expect(await verify(path)).toMatchObject({ finalUrl: url("/end"), partialReasons: ["redirected"] });
    expect(await verify(path, { allowRedirects: true })).toMatchObject({ finalUrl: url("/end"), partial: false, summary: { statesExplored: 1 } });
  }, 15000);
}
test("refresh beyond budget and client redirect cycle", async () => {
  expect((await verify("/meta?delay=3", { timeoutBudgetMs: 120 })).partialReasons).toContain("redirect-pending");
  expect((await verify("/loop1", { allowRedirects: true })).partialReasons).toContain("redirect-loop");
});
test("target diagnostics", async () => {
  expect(await verify("/end", { targetSelector: "!!!" }).catch(e => e.message)).toBe("Invalid target selector: !!!");
  expect(await verify("/end", { targetSelector: "#missing" }).catch(e => e.message)).toBe("Target selector matched no element: #missing");
  expect((await verify("/end", { targetSelector: "main" })).partialReasons).toEqual(["widget-unavailable"]);
});
test("canonical path and actual landing", async () => {
  expect(await verify("/docs")).toMatchObject({ finalUrl: url("/docs/"), partial: false });
  expect(routeChanged(url("/docs"), url("/docs/index.html"))).toBe(false);
});
test("document diagnostics", async () => {
  expect((await verify("/json")).partialReasons).toEqual(["non-html-document"]);
  expect((await verify("/empty")).partialReasons).toEqual(["empty-document"]);
  expect((await verify("/blank-spa")).partialReasons).toEqual(["empty-document"]);
  expect(await verify("/error")).toMatchObject({ partialReasons: ["page-error"], summary: { pageErrors: ["fixture failed"] } });
});
test("ordinary redirects, cookie bounces, self-refresh, client-rendered --target, and blocked POSTs stay clean", async () => {
  expect(await verify("/hop1", { allowRedirects: true })).toMatchObject({ finalUrl: url("/end"), partial: false });
  expect(await verify("/js-hop1", { allowRedirects: true })).toMatchObject({ finalUrl: url("/end"), partial: false });
  expect(await verify("/cookie-bounce")).toMatchObject({ finalUrl: url("/cookie-bounce"), partial: false });
  expect(await verify("/cookie-bounce", { allowRedirects: true })).toMatchObject({ finalUrl: url("/cookie-bounce"), partial: false });
  expect(await verify("/self-refresh")).toMatchObject({ finalUrl: url("/self-refresh"), partial: false });
  for (const path of ["/late-target-timer", "/late-target-fetch"]) {
    expect(await verify(path, { targetSelector: "#pop" })).toMatchObject({
      partial: false, summary: { widgetsDiscovered: 1, statesExplored: 1 },
    });
  }
  expect(await verify("/redirect-target", { allowRedirects: true, targetSelector: "#b" })).toMatchObject({
    finalUrl: url("/target-landed"), partial: false, summary: { widgetsDiscovered: 1, statesExplored: 1 },
  });
  expect(await verify("/post-popover")).toMatchObject({ partial: false });
}, 30000);
test("the live and observer browser contexts block service workers in both mutation modes", async () => {
  for (const blockMutations of ["probe-only", "always"] as const) {
    startupWrites = 0;
    const browser = await engine.ensureBrowser() as Browser;
    const newContext = browser.newContext;
    const policies: BrowserContextOptions["serviceWorkers"][] = [];
    browser.newContext = async (options) => {
      // Audit contexts use bypassCSP; unrelated paint-measurement contexts do not.
      if (options?.bypassCSP) policies.push(options.serviceWorkers);
      return newContext.call(browser, options);
    };
    try {
      expect(await verify("/observe-startup", { blockMutations })).toMatchObject({ partial: false });
      expect(startupWrites).toBe(blockMutations === "always" ? 0 : 1);
      expect(policies.length).toBeGreaterThanOrEqual(2);
      expect(policies).toEqual(policies.map(() => "block"));
    } finally {
      browser.newContext = newContext;
    }
  }
}, 15000);
test("blocked POST 204 JSON errors are suppressed while real throws remain page-error across engines", async () => {
  const browsers = process.env["CI_ALL_ENGINES"] === "1" ? (["chromium", "firefox", "webkit"] as const) : (["chromium"] as const);
  for (const browser of browsers) {
    const eng = new KikuOracleEngine({ browser });
    try {
      const run = (path: string, extra: Record<string, unknown> = {}) =>
        eng.verify({ url: url(path), browser, viewports: ["800x600"], timeoutBudgetMs: 10_000, ...extra });
      expect(await run("/post-load-json", { blockMutations: "always" })).toMatchObject({ partial: false });
      expect(await run("/post-load-text-parse", { blockMutations: "always" })).toMatchObject({ partial: false });
      expect(await run("/post-popover")).toMatchObject({ partial: false });
      expect(await run("/post-then-throw", { blockMutations: "always" })).toMatchObject({
        partial: true,
        partialReasons: ["page-error"],
        summary: { pageErrors: [expect.stringContaining("real post-boot crash")] },
      });
    } finally {
      await eng.close();
    }
  }
}, 45000);
test("all route origins are checked before verification", async () => {
  for (const route of ["//other.host/x", "https://evil.example/"]) {
    await expect(engine.verifyRoutes(server.url.href, ["/timeout", route])).rejects.toThrow(`Route must stay on ${server.url.origin}: ${route}`);
  }
});
test("timeout diagnostics omit Playwright internals", async () => {
  expect(await verify("/timeout").catch(e => e.message)).toBe(`Could not open ${url("/timeout")}: no response within 10s`);
}, 15000);
