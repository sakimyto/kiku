import { afterAll, expect, test } from "bun:test";
import { KikuOracleEngine, routeChanged } from "../src/oracle.ts";

const engine = new KikuOracleEngine();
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
    case "/error": return html('<main>Page</main><script>throw new Error("fixture failed")</script>');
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
  expect(await verify("/error")).toMatchObject({ partialReasons: ["page-error"], summary: { pageErrors: ["fixture failed"] } });
});
test("all route origins are checked before verification", async () => {
  for (const route of ["//other.host/x", "https://evil.example/"]) {
    await expect(engine.verifyRoutes(server.url.href, ["/timeout", route])).rejects.toThrow(`Route must stay on ${server.url.origin}: ${route}`);
  }
});
test("timeout diagnostics omit Playwright internals", async () => {
  expect(await verify("/timeout").catch(e => e.message)).toBe(`Could not open ${url("/timeout")}: no response within 10s`);
}, 15000);
