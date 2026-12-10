import { afterAll, expect, test } from "bun:test";
import { KikuOracleEngine } from "../src/oracle.ts";

const engine = new KikuOracleEngine();

const STRICT_CSP = "default-src 'none'; script-src 'self'; style-src 'self'";
const htmlHeaders = (csp?: string): HeadersInit => ({
  "Content-Type": "text/html; charset=utf-8",
  ...(csp ? { "Content-Security-Policy": csp } : {}),
});

const STYLESHEET = `
  body { margin: 0; padding: 24px; background: #ffffff; color: #111827; font-family: system-ui, sans-serif; }
  a, button { display: inline-flex; align-items: center; min-width: 44px; min-height: 44px; }
  a:focus-visible, button:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 2px; }
  .bad-contrast { color: #b4b4b4; background: #ffffff; }
  .hover-ok { color: #111827; background: #f3f4f6; padding: 8px 16px; border-radius: 6px; text-decoration: none; }
  .hover-ok:hover { background: #1d4ed8; color: #ffffff; }
  .card { position: relative; border: 1px solid #d1d5db; padding: 12px; width: 240px; }
  .card h3 { margin: 0 0 8px; font-size: 16px; line-height: 1.4; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
  .card h3 a { display: inline; min-width: 0; min-height: 0; color: #111827; text-decoration: none; }
  .card h3 a::after { content: ""; position: absolute; inset: 0; }
  .card h3 a.pseudo-focus:focus-visible { outline: none; }
  .card h3 a.pseudo-focus:focus-visible::after { outline: 2px solid #1d4ed8; outline-offset: 2px; }
  .card h3 a.no-focus:focus-visible { outline: none; }
  .card p.desc { margin: 0; font-size: 14px; line-height: 1.4; color: #374151; }
  .overlap-a { position: absolute; left: 24px; top: 24px; font-size: 16px; }
  .overlap-b { position: absolute; left: 28px; top: 26px; font-size: 16px; }
`;

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 20,
  fetch(req) {
    const { pathname } = new URL(req.url);
    if (pathname === "/app.css") {
      return new Response(STYLESHEET, { headers: { "Content-Type": "text/css; charset=utf-8" } });
    }
    const page = (body: string, csp?: string) =>
      new Response(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fixture</title><link rel="stylesheet" href="/app.css"></head><body><main>${body}</main></body></html>`,
        { headers: htmlHeaders(csp) },
      );

    switch (pathname) {
      case "/csp-clean":
        return page(`<a href="/csp-clean" class="hover-ok">Safe link</a>`, STRICT_CSP);
      case "/csp-broken":
        return page(`<p class="bad-contrast">Unreadable under strict CSP</p>`, STRICT_CSP);
      case "/focus-pseudo":
        return page(
          `<article class="card"><h3><a class="pseudo-focus" href="/focus-pseudo">Stretched card title</a></h3></article>`,
        );
      case "/focus-missing":
        return page(
          `<article class="card"><h3><a class="no-focus" href="/focus-missing">Missing focus ring</a></h3></article>`,
        );
      case "/clamp-inline":
        return page(
          `<article class="card"><h3><a class="pseudo-focus" href="/clamp-inline">${"Long clamped link heading text ".repeat(12)}</a></h3><p class="desc">Sibling description directly underneath clamped title.</p></article>`,
        );
      case "/overlap-unclipped":
        return page(`<span class="overlap-a">Collision line A</span><span class="overlap-b">Collision line B</span>`);
      default:
        return page(`<p>Unknown</p>`);
    }
  },
});

afterAll(async () => {
  await engine.close();
  server.stop(true);
});

const url = (path: string) => new URL(path, server.url).href;
const verify = (path: string) => engine.verify({ url: url(path), viewports: ["375x812", "1280x800"], timeoutBudgetMs: 8000 });

test("strict CSP sites are verified cleanly without crashing and still report real contrast failures", async () => {
  const clean = await verify("/csp-clean");
  expect(clean.partial).toBe(false);
  expect(clean.violations.filter((v) => v.severity === "error")).toEqual([]);

  const broken = await verify("/csp-broken");
  expect(broken.violations.some((v) => v.code === "COMPUTED_CONTRAST_FAIL")).toBe(true);
}, 20_000);

test("focus ring on stretched-link ::after pseudo-element satisfies FOCUS_RING_INVISIBLE while missing focus still fails", async () => {
  const clean = await verify("/focus-pseudo");
  expect(clean.violations.filter((v) => v.code === "FOCUS_RING_INVISIBLE")).toEqual([]);

  const broken = await verify("/focus-missing");
  expect(broken.violations.some((v) => v.code === "FOCUS_RING_INVISIBLE")).toBe(true);
}, 20_000);

test("overflow:hidden / -webkit-line-clamp on an ancestor clips inline child text rects for ELEMENT_OVERLAP while unclipped overlap still fails", async () => {
  const clean = await verify("/clamp-inline");
  expect(clean.violations.filter((v) => v.code === "ELEMENT_OVERLAP")).toEqual([]);

  const broken = await verify("/overlap-unclipped");
  expect(broken.violations.some((v) => v.code === "ELEMENT_OVERLAP")).toBe(true);
}, 20_000);
