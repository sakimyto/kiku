import { afterAll, expect, test } from "bun:test";
import { KikuOracleEngine } from "../src/oracle.ts";
import type { ViolationCode } from "../src/types.ts";

export const browsers = process.env.CI_ALL_ENGINES === "1"
  ? (["chromium", "firefox", "webkit"] as const)
  : (["chromium"] as const);

/** A page with one trigger and the panel that it opens. */
export interface Overlay {
  /** Runs in the panel's Escape handler. `shut()` hides the panel and focuses the trigger. */
  escape: string;
  /** Runs after the page is set up. */
  setup?: string;
  /** Runs when the trigger opens the panel. */
  enter?: string;
  modal?: boolean;
  css?: string;
  /** Element whose Escape key is handled. */
  on?: "panel" | "trigger" | "document";
  wrap?: [string, string];
  /** Markup before the trigger. The server answers `/late.js` with an empty script after 150 ms. */
  before?: string;
  content?: string;
  hash?: string;
  /** The checked URL. `/moved` answers with a redirect, `/start` with one that sets a cookie, `/script` with one made by a script. */
  path?: "/moved" | "/start" | "/script";
  viewports?: string[];
}

export const overlay = ({ escape, setup = "", enter = "panel.firstElementChild.focus()", modal = false, css = "", on = "panel", wrap = ["", ""], before = "", content = `<button${modal ? "" : ' role="menuitem"'}>One</button>` }: Overlay) =>
  `<!doctype html><html lang="en"><title>Overlay</title>
<style>
  body { margin: 0; font: 16px sans-serif; color: #111; background: #fff }
  button, input { min-width: 80px; min-height: 44px; color: #111; background: #fff; border: 1px solid #111 }
  #panel { position: absolute; top: 60px; left: 8px; width: 200px; background: #fff; border: 1px solid #111; padding: 8px }
  #panel[hidden] { display: none }
  ${css}
</style>
${before}<button id="trigger" aria-haspopup="${modal ? "dialog" : "menu"}" aria-controls="panel">Open</button>
${wrap[0]}<div id="panel" ${modal ? 'role="dialog" aria-modal="true" aria-label="Settings"' : 'role="menu"'} hidden>${content}</div>${wrap[1]}
<button id="after">After</button>
<script>
  const trigger = document.getElementById("trigger"), panel = document.getElementById("panel"), after = document.getElementById("after");
  const shut = () => { panel.hidden = true; trigger.focus(); };
  trigger.onclick = () => { panel.hidden = false; ${enter} };
  ${on === "document" ? "document" : on}.addEventListener("keydown", e => { if (e.key === "Escape") { ${escape} } });
  ${setup}
</script></html>`;

/** Call it at the top level of a test file. `check` compares the findings of a page with the expected ones. */
export function overlayChecks(browser: (typeof browsers)[number]) {
  const engine = new KikuOracleEngine({ browser });
  afterAll(() => engine.close());

  const codes = async (html: string, partialReasons: string[] = [], hash = "", path = "/", viewports = ["800x600"]) => {
    const pages: Record<string, string> = {
      "/": html,
      "/script": `<!doctype html><html lang="en"><title>Start</title><script>document.cookie = "active=1"; location.replace("/")</script></html>`,
    };
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/late.js") return Bun.sleep(150).then(() => new Response("", { headers: { "content-type": "text/javascript" } }));
      if (pathname === "/moved") return new Response(null, { status: 302, headers: { location: "/" } });
      if (pathname === "/start") return new Response(null, { status: 302, headers: { location: "/", "set-cookie": "active=1" } });
      return new Response(pages[pathname] ?? '<!doctype html><html lang="en"><title>Next</title><p>Next</p></html>', { headers: { "content-type": "text/html" } });
    } });
    try {
      const report = await engine.verify({
        url: `${server.url.origin}${path}${hash}`, targetSelector: "#trigger", viewports, timeoutBudgetMs: 8000,
        allowRedirects: path !== "/",
      });
      expect(report.partialReasons ?? []).toEqual(partialReasons);
      return report.violations.map(v => v.code).sort();
    } finally {
      server.stop(true);
    }
  };
  const check = (name: string, page: Overlay, expected: ViolationCode[], partialReasons: string[] = []) =>
    test(name, async () => { expect(await codes(overlay(page), partialReasons, page.hash, page.path, page.viewports)).toEqual(expected); }, 20_000);
  return { engine, codes, check };
}
