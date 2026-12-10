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
  .card h3 a.pseudo-shadow-ok:focus-visible { outline: none; }
  .card h3 a.pseudo-shadow-ok:focus-visible::after { box-shadow: 0 0 0 2px #1d4ed8; }
  .card h3 a.pseudo-transparent:focus-visible { outline: none; }
  .card h3 a.pseudo-transparent:focus-visible::after { outline: 2px solid transparent; }
  .card h3 a.pseudo-zero-width:focus-visible { outline: none; }
  .card h3 a.pseudo-zero-width:focus-visible::after { outline: 0 solid #1d4ed8; }
  .card h3 a.pseudo-low-contrast:focus-visible { outline: none; }
  .card h3 a.pseudo-low-contrast:focus-visible::after { outline: 2px solid #e5e7eb; }
  .card h3 a.pseudo-zero-border:focus-visible { outline: none; }
  .card h3 a.pseudo-zero-border:focus-visible::after { border-color: #1d4ed8; }
  .card h3 a.pseudo-shadow-transparent:focus-visible { outline: none; }
  .card h3 a.pseudo-shadow-transparent:focus-visible::after { box-shadow: 0 0 0 2px transparent; }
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
      case "/focus-pseudo-shadow-ok":
        return page(
          `<article class="card"><h3><a class="pseudo-shadow-ok" href="/focus-pseudo-shadow-ok">Stretched card shadow</a></h3></article>`,
        );
      case "/focus-pseudo-transparent":
        return page(
          `<article class="card"><h3><a class="pseudo-transparent" href="/focus-pseudo-transparent">Transparent pseudo ring</a></h3></article>`,
        );
      case "/focus-pseudo-zero-width":
        return page(
          `<article class="card"><h3><a class="pseudo-zero-width" href="/focus-pseudo-zero-width">Zero width pseudo ring</a></h3></article>`,
        );
      case "/focus-pseudo-low-contrast":
        return page(
          `<article class="card"><h3><a class="pseudo-low-contrast" href="/focus-pseudo-low-contrast">Low contrast pseudo ring</a></h3></article>`,
        );
      case "/focus-pseudo-zero-border":
        return page(
          `<article class="card"><h3><a class="pseudo-zero-border" href="/focus-pseudo-zero-border">Zero width border pseudo</a></h3></article>`,
        );
      case "/focus-pseudo-shadow-transparent":
        return page(
          `<article class="card"><h3><a class="pseudo-shadow-transparent" href="/focus-pseudo-shadow-transparent">Transparent shadow pseudo</a></h3></article>`,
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

test("focus ring on stretched-link ::after pseudo-element satisfies FOCUS_RING_INVISIBLE while transparent, 0px, low-contrast, 0px-border, and missing variants fail", async () => {
  for (const cleanRoute of ["/focus-pseudo", "/focus-pseudo-shadow-ok"]) {
    const clean = await verify(cleanRoute);
    expect(clean.violations.filter((v) => v.code === "FOCUS_RING_INVISIBLE"), cleanRoute).toEqual([]);
  }

  for (const brokenRoute of [
    "/focus-missing",
    "/focus-pseudo-transparent",
    "/focus-pseudo-zero-width",
    "/focus-pseudo-low-contrast",
    "/focus-pseudo-zero-border",
    "/focus-pseudo-shadow-transparent",
  ]) {
    const broken = await verify(brokenRoute);
    expect(broken.violations.some((v) => v.code === "FOCUS_RING_INVISIBLE"), brokenRoute).toBe(true);
  }
}, 40_000);

test("overflow:hidden / -webkit-line-clamp on an ancestor clips inline child text rects for ELEMENT_OVERLAP while unclipped overlap still fails", async () => {
  const clean = await verify("/clamp-inline");
  expect(clean.violations.filter((v) => v.code === "ELEMENT_OVERLAP")).toEqual([]);

  const broken = await verify("/overlap-unclipped");
  expect(broken.violations.some((v) => v.code === "ELEMENT_OVERLAP")).toBe(true);
}, 20_000);
