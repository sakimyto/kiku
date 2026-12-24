import { afterAll, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import * as playwright from "playwright-core";
import { KikuOracleEngine } from "../src/oracle.ts";

for (const browser of ["chromium", "firefox", "webkit"] as const) {
  const engine = new KikuOracleEngine({ browser });
  afterAll(() => engine.close());
  const check = (name: string, run: () => Promise<void>) =>
    test.skipIf(browser !== "chromium" && process.env.CI_ALL_ENGINES !== "1" && !existsSync(playwright[browser].executablePath()))(
      `${browser} ${name}`, run, 30000);

  // The engine retains failed actions by URL even after a fixture stops.
  const usedOrigins = new Set<string>();
  function serveFixture({ fetch, port = 0 }: {
    fetch: (req: Request) => Response | Promise<Response>;
    port?: number;
  }) {
    const collisions = [];
    try {
      while (true) {
        const server = Bun.serve({ hostname: "127.0.0.1", port, fetch });
        const origin = server.url.origin;
        if (!usedOrigins.has(origin)) {
          usedOrigins.add(origin);
          return server;
        }
        // Keep rejected ports bound until the OS assigns a fresh one.
        collisions.push(server);
        port = 0;
      }
    } finally {
      for (const server of collisions) server.stop(true);
    }
  }

  async function verify(body: string, targetSelector?: string, beforeResponse?: (path: string) => Promise<void>, budget = 8000) {
    const result = await scan(body, { targetSelector, beforeResponse, timeoutBudgetMs: budget });
    expect(result.partialReasons).toBeUndefined();
    expect(result.partial).toBe(false);
    if (targetSelector) expect(result.summary.statesExplored).toBeGreaterThan(0);
    return result;
  }

  async function scan(body: string, {
    targetSelector, beforeResponse, timeoutBudgetMs = 8000, viewports = ["375x812"], loopbackOnly = false, port,
  }: {
    targetSelector?: string;
    beforeResponse?: (path: string) => Promise<void>;
    timeoutBudgetMs?: number;
    viewports?: string[];
    loopbackOnly?: boolean;
    port?: number;
  }) {
    const html = `<!doctype html><html lang="en"><title>Widgets</title>
      <style>body{margin:0;color:#111;background:white;font:16px Arial}
        button,a{display:inline-block;min-width:80px;min-height:48px;color:#111;background:white}
        :focus{outline:3px solid blue} [hidden]{display:none!important}</style>
      <body><main>${body}</main></body></html>`;
    const server = serveFixture({ port, async fetch(req) {
      await beforeResponse?.(new URL(req.url).pathname);
      return new Response(html, { headers: { "content-type": "text/html" } });
    } });
    try {
      return await engine.verify({ browser, url: server.url.origin, viewports, loopbackOnly,
        timeoutBudgetMs, ...(targetSelector ? { targetSelector } : {}) });
    } finally {
      server.stop(true);
    }
  }

  check("Gate B3 exempts nested sentence links but keeps small CTA findings", async () => {
    const { violations } = await verify(`<style>a{all:revert;display:inline-block;font:14px/16px Arial}
      #cta{background:orange;padding:4px;border:1px solid}</style>
      <p><span>Built by <a id="author" href="#a">@author</a> and <a href="#b">@other</a></span></p>
      <p>Start here <a href="#go" id="cta">Start</a></p>`);
    expect(violations.filter(v => v.code === "TAP_TARGET_TOO_SMALL").map(v => v.target.selector)).toEqual(["#cta"]);
  });

  check("Gate B3 exempts native controls with clearance and keeps sized and crowded controls", async () => {
    const { violations } = await verify(`<style>button{all:revert} .tiny{width:20px;height:20px;padding:0}</style>
      <p><button id="native">Open Popover</button></p><p><input type="button" value="Reset"></p>
      <p><button id="painted" style="background:rebeccapurple;color:white">Show me, too</button></p>
      <p><button id="sized" style="width:32px;height:32px">A</button></p>
      <button class="tiny" id="left">L</button><button class="tiny" id="right">R</button>`);
    expect(violations.filter(v => v.code === "TAP_TARGET_TOO_SMALL")
      .map(v => v.target.selector + ":" + v.severity).sort()).toEqual([
        "#left:error", "#painted:warn", "#right:error", "#sized:warn",
      ]);
  });

  check("Gate B3 distinguishes paint transitions from spatial transitions at rest", async () => {
    const { violations } = await verify(`<style>nav,aside,div{transition:all 1s;outline:0 solid}
      @media (prefers-reduced-motion: reduce) {
        nav{background-color:#eee;box-shadow:0 1px 3px black;outline:medium none;-webkit-text-fill-color:blue}
        aside{transform:translateX(10px)} div{outline-width:4px}
      }</style><nav id="paint">Paint</nav><aside id="move">Move</aside><div id="ring">Outline</div>`);
    expect(violations.filter(v => v.code === "REDUCED_MOTION_IGNORED")
      .map(v => v.target.selector).sort()).toEqual(["#move", "#ring"]);
  });

  check("Gate B3 measures prose in the content box with the paragraph font", async () => {
    const text = "A paragraph with enough words to measure. ".repeat(4);
    const { violations } = await scan(`<p id="fit" style="font:17.6px Arial;width:757px;padding:0 30px">${text}</p>
      <p id="wide" style="font:15px Arial;width:1100px">${text}</p>`, { viewports: ["1280x800"] });
    expect(violations.filter(v => v.code === "EXCESSIVE_PROSE_MEASURE").map(v => v.target.selector)).toEqual(["#wide"]);
  });

  check("Gate B3 separates section headings and type specimens from the main outline", async () => {
    const { violations } = await verify(`<h1>A</h1><section><h1>Section</h1></section><article><h1>Article</h1></article>
      <div><h1>One</h1><h2>Two</h2><h3>Three</h3><h4>Four</h4><h5>Five</h5><h6>Six</h6></div>
      <h1 id="duplicate">B</h1><h3 id="skip">C</h3>`);
    expect(violations.filter(v => v.code === "HEADING_HIERARCHY_BROKEN")
      .map(v => v.target.selector + ":" + v.measured.reason).sort()).toEqual(["#duplicate:multiple-h1", "#skip:skipped-level"]);
  });

  for (const keyboard of [true, false]) {
    check(`Gate B3 checks hash tabs with arrow navigation=${keyboard}`, async () => {
      const { summary, violations } = await verify(`<div role="tablist">
        <a role="tab" href="#first" aria-selected="true">One</a>
        <a role="tab" href="#sec%6Fnd" aria-selected="false">Two</a></div>
        <div id="first" role="tabpanel">One</div><div id="second" role="tabpanel" hidden>
          <button aria-haspopup="true" aria-controls="menu" onclick="menu.hidden=false">More</button>
          <div id="menu" hidden>Options</div></div>
        <script>const tabs=[...document.querySelectorAll('[role=tab]')];
          for(const tab of tabs){
            tab.onclick=e=>{e.preventDefault();for(const t of tabs){
              t.setAttribute('aria-selected',t===tab);
              document.querySelector(decodeURIComponent(t.hash)).hidden=t!==tab;
            }};
            if(${keyboard}) tab.onkeydown=e=>{if(e.key.startsWith("Arrow")) {
              const other=tabs[1-tabs.indexOf(tab)];other.focus();other.click();
            }};
          }</script>`);
      expect(summary.widgetsDiscovered).toBe(2);
      expect(violations.find(v => v.code === "ESCAPE_NOT_CLOSED")?.target.selector).toBe("#menu");
      expect(violations.some(v => v.code === "KEYBOARD_NAV_BROKEN")).toBe(!keyboard);
    });
  }

  check("Gate B3 probes only local ARIA disclosures and excludes route links", async () => {
    const { summary } = await verify(`<a href="#p" aria-controls="p" aria-expanded="false"
      onclick="event.preventDefault();p.hidden=false;this.ariaExpanded='true'">Open</a><div id="p" hidden>Options</div>
      ${["#/spa-route", "#!route", "/page", "https://example.invalid"].map(href =>
        `<a href="${href}" aria-controls="p" aria-expanded="false">Route</a>`).join("")}`);
    expect(summary.widgetsDiscovered).toBe(1);
  });

  check("Gate B3 r2 avoids document.body mutations when measuring native buttons", async () => {
    const { violations } = await verify(`<style>button{all:revert}</style>
      <p><button id="native" type="button">Native Action</button></p>
      <p id="mut-leak" hidden style="color:#eee">Body mutated during probe</p>
      <script>
        new MutationObserver(records => {
          if (records.length > 0) document.getElementById("mut-leak").hidden = false;
        }).observe(document.body, { childList: true, subtree: true });
      </script>`);
    const { violations: withDialog } = await verify(`<style>button{all:revert}</style>
      <p><button id="native" type="button">Native Action</button></p>
      <p><button id="open" aria-haspopup="dialog" aria-controls="dlg" onclick="dlg.hidden=false" style="min-width:80px;min-height:48px">Dialog</button></p>
      <div id="dlg" role="dialog" hidden><p id="mut-leak" hidden style="color:#eee">Body mutated</p></div>
      <script>
        new MutationObserver(records => {
          for (const rec of records) {
            for (const n of [...rec.addedNodes, ...rec.removedNodes]) {
              if (n.nodeName === "BUTTON") document.getElementById("mut-leak").hidden = false;
            }
          }
        }).observe(document.body, { childList: true, subtree: true });
      </script>`);
    expect(violations.filter(v => v.code === "TAP_TARGET_TOO_SMALL")).toEqual([]);
    expect(withDialog.filter(v => v.target.selector === "#mut-leak")).toEqual([]);
  });

  check("Gate B3 r2 catches skipped heading level inside section under h1 while allowing section h1 and h2", async () => {
    const { violations } = await verify(`<h1>Document Title</h1>
      <section><h3 id="sec-skip">Skipped H2</h3></section>
      <section><h2>Valid Section H2</h2><h3>Valid Section H3</h3></section>
      <article><h1>Self-contained Card</h1><h2>Card Subheading</h2></article>`);
    expect(violations.filter(v => v.code === "HEADING_HIERARCHY_BROKEN")
      .map(v => v.target.selector + ":" + v.measured.reason)).toEqual(["#sec-skip:skipped-level"]);
  });

  check("Gate B3 r2 flags spatial box-shadow translation under reduced motion while exempting elevation", async () => {
    const { violations } = await verify(`<style>
      #elevation, #sliding { width: 40px; height: 40px; transition: box-shadow 1s linear; box-shadow: 0 0 0 0 rgba(0,0,0,0.2); }
      @media (prefers-reduced-motion: reduce) {
        #elevation { box-shadow: 0 1px 4px 0 rgba(0,0,0,0.25); }
        #sliding { box-shadow: 72px 0 0 0 #dc2626; }
      }
    </style><div id="elevation">A</div><div id="sliding">B</div>`);
    expect(violations.filter(v => v.code === "REDUCED_MOTION_IGNORED").map(v => v.target.selector)).toEqual(["#sliding"]);
  });

  check("Gate B3 r2 rejects missing-id hash links with aria-controls and cleans unprevented fragment tab URL", async () => {
    const result = await verify(`<div style="height:900px">
        <div role="tablist">
          <a role="tab" href="#first" aria-selected="true">First</a>
          <a role="tab" href="#second" aria-selected="false">Second</a>
          <a role="tab" href="#spa-missing-route" aria-selected="false" aria-controls="first"
            onclick="document.getElementById('bad-route').hidden=false">Route</a>
        </div>
        <div id="first" role="tabpanel">First panel <span id="bad-route" hidden style="color:#eee">Clicked SPA route</span></div>
        <div id="second" role="tabpanel" hidden>
          <button aria-haspopup="true" aria-controls="pop" onclick="pop.hidden=false">More</button>
          <div id="pop" hidden>Popup</div>
        </div>
      </div>
      <script>
        const secondTab = document.querySelector('a[href="#second"]');
        secondTab.addEventListener("click", () => {
          document.getElementById("first").hidden = true;
          document.getElementById("second").hidden = false;
          secondTab.setAttribute("aria-selected", "true");
        });
      </script>`);
    expect(result.violations.filter(v => v.target.selector === "#bad-route")).toEqual([]);
    expect(result.violations.find(v => v.code === "ESCAPE_NOT_CLOSED")?.target.selector).toBe("#pop");
    expect(new URL(result.finalUrl!).hash).toBe("");
  });

  check("Gate B3 r4 skips fragment tabs when <base href> targets a different document", async () => {
    const requestedPaths: string[] = [];
    const server = serveFixture({
      fetch(req) {
        const path = new URL(req.url).pathname;
        requestedPaths.push(path);
        const doc = `<!doctype html><html lang="en"><head><base href="/"><title>Settings</title>
          <style>body{margin:0;color:#111;background:white;font:16px Arial}
            button,a{display:inline-block;min-width:80px;min-height:48px;color:#111;background:white}
            :focus{outline:3px solid blue} [hidden]{display:none!important}</style></head>
          <body><main><h1>Settings</h1>
            <div role="tablist">
              <a role="tab" href="#p1" aria-selected="true">One</a>
              <a role="tab" href="#p2" aria-selected="false">Two</a>
              <a role="tab" href="#" aria-selected="false">Root</a>
            </div>
            <div id="p1" role="tabpanel">Panel 1</div>
            <div id="p2" role="tabpanel" hidden>Panel 2</div>
          </main></body></html>`;
        return new Response(doc, { headers: { "content-type": "text/html" } });
      },
    });
    try {
      const result = await engine.verify({
        browser,
        url: `${server.url.origin}/settings`,
        viewports: ["375x812"],
        timeoutBudgetMs: 8000,
      });
      expect(result.partial).toBe(false);
      expect(result.summary.widgetsDiscovered).toBe(0);
      expect(result.finalUrl).toBe(`${server.url.origin}/settings`);
      expect(new Set(requestedPaths)).toEqual(new Set(["/settings"]));
    } finally {
      server.stop(true);
    }
  });

  check("Gate B3 r4 keeps heading checks on flat articles with 4+ levels while exempting 1..6 specimens", async () => {
    const skipInArticle = await verify(`<article><h1>Post</h1><h2>A</h2><h3>B</h3><h4>C</h4><h6 id="skip6">D</h6></article>`);
    expect(skipInArticle.violations.filter(v => v.code === "HEADING_HIERARCHY_BROKEN")
      .map(v => v.target.selector + ":" + v.measured.reason)).toEqual(["#skip6:skipped-level"]);

    const dupInMain = await verify(`<h1>One</h1><h2>a</h2><h3>b</h3><h4>c</h4><h1 id="dup">Two</h1>`);
    expect(dupInMain.violations.filter(v => v.code === "HEADING_HIERARCHY_BROKEN")
      .map(v => v.target.selector + ":" + v.measured.reason)).toEqual(["#dup:multiple-h1"]);
  });

  check("Gate B3 r4 advances flat heading levels across sibling sections without false h1-to-h3 warnings", async () => {
    const siblingSections = await verify(`<h1>Landing</h1>
      <section><h2>Features</h2></section>
      <section><h3 id="card">Card</h3></section>
      <h3 id="after">Sub</h3>`);
    expect(siblingSections.violations.filter(v => v.code === "HEADING_HIERARCHY_BROKEN")).toEqual([]);
  });

  check("Gate B3 r4 flags box-shadow pill links and nav badge list items while keeping sentence links clean", async () => {
    const { violations } = await verify(`<style>
      a{all:revert;display:inline-block;font:11px/12px Arial;color:#111}
      #pill{box-shadow:0 0 0 1px #666;border-radius:999px;padding:1px 6px}
      ul{margin:0;padding:0;list-style:none} li{margin:2px 0}
    </style>
    <p>Plans start at $5. <a id="pill" href="#buy">Buy now</a> today.</p>
    <ul>
      <li><a id="nav1" href="#d1">Docs</a> <span>New</span></li>
      <li><a id="nav2" href="#d2">API</a> <span>Beta</span></li>
    </ul>
    <p><span>Built by <a id="prose-link" href="#p">@author</a> in prose.</span></p>`);
    const small = violations.filter(v => v.code === "TAP_TARGET_TOO_SMALL").map(v => v.target.selector);
    expect(small).toContain("#pill");
    expect(small).toContain("#nav1");
    expect(small).not.toContain("#prose-link");
  });

  check("Gate B3 r4 strips trailing bare # from finalUrl after clicking href='#' tabs", async () => {
    const result = await verify(`<div role="tablist">
        <a role="tab" href="#first" aria-selected="true">First</a>
        <a role="tab" href="#" aria-selected="false" id="bare">Second</a>
      </div>
      <div id="first" role="tabpanel">One</div>
      <div id="second" role="tabpanel" hidden>Two</div>
      <script>
        document.getElementById("bare").addEventListener("click", () => {
          document.getElementById("first").hidden = true;
          document.getElementById("second").hidden = false;
          document.getElementById("bare").setAttribute("aria-selected", "true");
        });
      </script>`);
    expect(result.finalUrl?.endsWith("#")).toBe(false);
  });

  check("Gate B3 r5 flags duplicate h1 after 5-level or mixed wrapper div while exempting pure h1..h6 specimens", async () => {
    const fiveLevels = await verify(`<div id="wrap"><h1>A</h1><h2>B</h2><h3>C</h3><h4>D</h4><h5>E</h5></div><h1 id="dup">Second</h1>`);
    expect(fiveLevels.violations.filter(v => v.code === "HEADING_HIERARCHY_BROKEN")
      .map(v => v.target.selector + ":" + v.measured.reason)).toEqual(["#dup:multiple-h1"]);

    const mixedSix = await verify(`<div id="mixed"><h1>1</h1><h2>2</h2><h3>3</h3><h4>4</h4><h5>5</h5><h6>6</h6><p>Note</p></div><h1 id="dup2">Second</h1>`);
    expect(mixedSix.violations.filter(v => v.code === "HEADING_HIERARCHY_BROKEN")
      .map(v => v.target.selector + ":" + v.measured.reason)).toEqual(["#dup2:multiple-h1"]);
  });

  const dialogButtons = (attrs = "", count = 2) => "<dialog></dialog>" +
    Array.from({ length: count }, (_, i) => `<button ${attrs}>B${i}</button>`).join("");

  check("optional candidates allow a slow startup fetch", async () => {
    await verify(`${dialogButtons("", 1)}<p id="o"></p>
      <script>fetch('/h').then(()=>{o.textContent='hi'}).catch(()=>{})</script>`,
      undefined, async path => { if (path === "/h") await Bun.sleep(1500); }, 2000);
  });

  check("optional candidates leave time for declared widgets from startup fetch", async () => {
    const { summary, violations } = await verify(`${dialogButtons("", 1)}
      <template id="late"><button aria-haspopup="true" aria-controls="p" onclick="p.hidden=false">Toggle</button>
      <div id="p" hidden>Options</div></template>
      <script>fetch('/h').then(()=>document.querySelector('main').append(late.content.cloneNode(true)))</script>`,
      undefined, async path => { if (path === "/h") await Bun.sleep(850); }, 4000);
    expect(summary.widgetsDiscovered).toBe(2);
    expect(violations.find(v => v.code === "ESCAPE_NOT_CLOSED")?.target.selector).toBe("#p");
  });

  for (const budget of [2000, 5000, 15000]) {
    for (const declared of [false, true]) {
      check(`optional candidates tolerate polling with declared=${declared} budget=${budget}`, async () => {
        const popup = declared ? `<button aria-haspopup="true" aria-controls="p" onclick="p.hidden=false">Open</button>
          <div id="p" hidden>Options</div>` : "";
        const result = await verify(`${popup}${dialogButtons("", declared ? 1 : 2)}
          <script>const poll=()=>fetch('/h').catch(()=>{});poll();setInterval(poll,50)</script>`,
          undefined, async path => { if (path === "/h") await Bun.sleep(150); }, budget);
        expect(result.summary.widgetsDiscovered).toBeGreaterThanOrEqual(2);
        if (declared) expect(result.violations.find(v => v.code === "ESCAPE_NOT_CLOSED")?.target.selector).toBe("#p");
      });
    }
  }

  for (const [tabs, delay] of [[true, 1200], [true, 300], [false, 300]] as const) {
    check(`optional candidates with uncaught fetch tabs=${tabs} delay=${delay}`, async () => {
      const { violations } = await verify(`${tabs ? `<div role="tablist">
        <button role="tab" aria-selected="true">First</button><button role="tab">Second</button></div>` : ""}
        ${dialogButtons('onclick="this.dataset.x=1"')}
        <script>fetch('/h').then(() => {
          const tabs=[...document.querySelectorAll('[role=tab]')];
          for(const tab of tabs) tab.onkeydown=e=>{
            if(e.key.startsWith('Arrow')) tabs[1-tabs.indexOf(tab)].focus();
          }
        })</script>`, undefined, async path => { if (path === "/h") await Bun.sleep(delay); });
      expect(violations).toEqual([]);
    });
  }

  for (const [delay, attrs, clock] of [
    [400, 'onclick="this.dataset.x=1"', false],
    [1200, 'onclick="this.dataset.x=1"', false],
    [300, 'onfocus="this.dataset.focus=1"', false],
    [200, "", true],
  ] as const) {
    check(`optional candidates need one load with harmless mutations at ${delay}ms`, async () => {
      let loads = 0;
      const { violations, summary } = await verify(`${dialogButtons(attrs, 4)}
        ${clock ? '<span id="clock"></span><script>setInterval(()=>clock.textContent=Date.now(),50)</script>' : ""}`,
        undefined, async path => { if (path === "/") { loads++; await Bun.sleep(delay); } }, delay === 1200 ? 5000 : 2000);
      expect(loads).toBe(1);
      expect(summary.passed).toBe(true);
      expect(summary.statesExplored).toBe(5);
      expect(violations).toEqual([]);
    });
  }

  for (const slowFirst of [false, true]) {
    check(`optional candidates stop quietly when a reload cannot finish slowFirst=${slowFirst}`, async () => {
      let loads = 0;
      await verify(`<dialog></dialog><button onclick="next.disabled=true">Disable</button>
        <button id="next">Next</button>`, undefined, async path => {
        if (path === "/") await Bun.sleep(++loads === 1 ? (slowFirst ? 1100 : 0) : 2500);
      }, 2000);
      expect(loads).toBe(slowFirst ? 1 : 2);
    });
  }

  for (const throws of [false, true]) {
    check(`optional candidates restore during fetch with new document error=${throws}`, async () => {
      let loads = 0;
      const result = await scan(`<button onclick="fetch('/h').then(()=>{});cov.hidden=false">Cover</button>
        <div id="cov" hidden style="position:fixed;inset:0;z-index:10"></div>
        <button onclick="d.show()">Next</button><dialog id="d" style="color:#ccc">Faint</dialog>
        <script>if (sessionStorage.loaded && ${throws}) throw new TypeError('null.classList');
          sessionStorage.loaded=1</script>`, { beforeResponse: async path => {
          if (path === "/") loads++;
          if (path === "/h") await Bun.sleep(1200);
        } });
      expect(loads).toBe(2);
      expect(result.partialReasons).toEqual(throws ? ["page-error"] : undefined);
      expect(result.partial).toBe(throws);
      expect(result.violations.find(v => v.code === "COMPUTED_CONTRAST_FAIL")?.target.selector).toBe("#d");
    });
  }

  for (const hint of ['data-modal-toggle="m"', 'data-bs-toggle="modal" data-bs-target="#m"']) {
    check(`modal Escape for static panel with ${hint}`, async () => {
      const { violations } = await verify(`<button aria-expanded="false" aria-controls="m" ${hint}
        onclick="m.hidden=false;inside.focus();this.setAttribute('aria-expanded','true')">Open</button>
        <a href="#">Outside</a><div id="m" hidden><button id="inside">Inside</button></div>`);
      expect(violations.find(v => v.code === "ESCAPE_NOT_CLOSED")?.target.selector).toBe("#m");
    });
  }

  check("popup scrollport excludes clipped text below the fold", async () => {
    const { violations } = await verify(`<style>#p{height:60px;overflow:auto}.clip{width:50px;overflow:hidden;white-space:nowrap}</style>
      <button aria-haspopup="true" aria-controls="p" onclick="p.hidden=false">Open</button>
      <div id="p" hidden><div id="visible" class="clip">Clipped visible text</div>
      <div style="height:100px"></div><div id="below" class="clip">Clipped hidden text</div></div>`);
    expect(violations.filter(v => v.code === "TEXT_OVERFLOW_CLIP").map(v => v.target.selector)).toEqual(["#visible"]);
  });

  for (const [name, panel, hint, overlay] of [
    ["block", '<div id="panel">Details</div>', "", false],
    ["definition", '<dd id="panel">Details</dd>', 'aria-haspopup="false"', false],
    ["wrapper", '<section style="position:fixed"><div id="panel">Details</div></section>', "", true],
    ["dialog", '<div role="dialog" id="panel">Details</div>', "", true],
    ["floating child", '<div id="panel">Details<span style="position:absolute">Actions</span></div>', "", true],
    ["menu child", '<div id="panel">Details<div role="menu">Actions</div></div>', "", true],
    ["hidden menu", '<div id="panel">Details<div hidden role="menu">Actions</div></div>', "", false],
    ["shadow menu", '<div id="panel">Details<div id="host"></div></div><script>host.attachShadow({mode:"open"}).innerHTML="<div role=menu>Actions</div>"</script>', "", true],
    ["badge", '<div id="panel">Details<ul><li style="position:relative">Inbox<span style="position:absolute;right:0;top:0">3</span></li></ul></div>', "", false],
    ["icon", '<div id="panel">Details<div style="position:relative">Item<svg width="12" height="12" style="position:absolute;right:0;top:0"></svg></div></div>', "", false],
    ["grid", '<div id="panel">Details<div role="grid">Data</div></div>', "", false],
    ["modal child", '<div id="panel">Details<div role="dialog" aria-modal="true">Dialog</div></div>', "", true],
    ["fixed child", '<div id="panel">Details<div style="position:fixed">Popup</div></div>', "", true],
    ["absolute dropdown", '<div id="panel">Details<div style="position:absolute;top:40px;left:0">Dropdown</div></div>', "", true],
    ["overflowing dropdown", '<div id="panel">Details<div style="position:relative">Item<div style="position:absolute;top:40px">Dropdown</div></div></div>', "", true],
    ["hint", '<div id="panel">Details</div>', 'aria-haspopup="true"', true],
    ["removed hint", '<div id="panel">Details</div>', 'aria-haspopup="true"', true],
  ] as const) {
    check(`Escape requirement for ${name}`, async () => {
      const { violations } = await verify(`<div style="position:relative">
        <button id="toggle" aria-expanded="false" aria-controls="panel" ${hint}
          onclick="panel.hidden=false;this.setAttribute('aria-expanded','true');${name === "removed hint" ? "this.removeAttribute('aria-haspopup')" : ""}">Details</button>
        ${panel.replace('id="panel"', 'id="panel" hidden style="color:#eee"')}</div>`, "#toggle");
      expect(violations.some(v => v.code === "COMPUTED_CONTRAST_FAIL" && v.target.selector === "#panel")).toBe(true);
      expect(violations.some(v => v.code === "ESCAPE_NOT_CLOSED")).toBe(overlay);
    });
  }

  check("hidden groups and inactive links do not produce contrast or size failures", async () => {
    const { violations } = await verify(`<style>a{color:#eee}</style>
      <div style="opacity:0;pointer-events:none;transform:scale(.2)"><a id="offer" href="#deal">See offer</a></div>
      <div style="content-visibility:hidden"><a id="hidden" href="#deal">Offer</a></div>
      <a disabled class="button" id="disabled">Link</a><span role="button" disabled style="color:#eee">Later</span>
      <div style="visibility:hidden"><a style="visibility:visible" class="button" href="/x" id="active">Go</a></div>`);
    expect(violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL").map(v => v.target.selector)).toEqual(["#active"]);
    expect(violations.some(v => v.code === "TAP_TARGET_TOO_SMALL" && v.target.selector === "#offer")).toBe(false);
  });

  check("only visible sibling text and direct text overflow count", async () => {
    const { violations } = await verify(`<style>
      .tabs{width:150px;overflow:hidden}.row{display:flex;width:300%}
      .row div{width:150px} .clip{width:60px;white-space:nowrap;overflow:hidden}
      </style><div style="display:flex">
      <div class="tabs">First<div class="row"><div>Visible</div><div><div class="clip">Offscreen slide</div></div></div></div>
      <div class="tabs">Second<div>Neighbour</div></div></div>
      <div id="clipped" class="clip">Long direct text</div>
      <div>Overlapping</div><div id="collision" style="margin-top:-12px">Overlapping</div>`);
    const targets = (code: string) => violations.filter(v => v.code === code && v.statePath.includes("initial")).map(v => v.target.selector);
    expect(targets("TEXT_OVERFLOW_CLIP")).toEqual(["#clipped"]);
    expect(targets("ELEMENT_OVERLAP")).toEqual(["#collision"]);
  });

  check("font leading at touching heading edges differs from a negative margin", async () => {
    const { violations } = await verify(`<style>h2,h3{font:20px Arial;margin:0}</style>
      <h2>Heading</h2><h3 id="next">Subheading</h3>
      <h2 style="margin-top:30px">Heading</h2><h3 id="overlap" style="margin-top:-10px">Subheading</h3>
      <script>const range=document.createRange();range.selectNodeContents(document.querySelector("h2"));
      for(const h of document.querySelectorAll("h2,h3")) h.style.lineHeight=(range.getBoundingClientRect().height-2)+"px";</script>`);
    expect(violations.filter(v => v.code === "ELEMENT_OVERLAP").map(v => v.target.selector)).toEqual(["#overlap"]);
  });

  check("an internal code scroller cannot cause page overflow", async () => {
    const { violations } = await verify(`<pre style="overflow-x:auto;width:327px"><code id="code" style="display:block;width:1500px">Example</code></pre>
      <div id="banner" style="width:380px">Banner</div>`);
    expect(violations.find(v => v.code === "HORIZONTAL_SCROLL")?.target.selector).toBe("#banner");
  });

  check("a MicroModal link opens the inner dialog and exposes broken containment and Escape", async () => {
    const { violations, summary } = await verify(`<style>#modal-1:not(.is-open){display:none}</style>
      <a href="javascript:;" data-micromodal-trigger="modal-1" onclick="document.getElementById('modal-1').classList.add('is-open');inside.focus()">Launch</a>
      <button>Outside</button><div id="modal-1"><div id="modal" role="dialog" aria-modal="true">
      <button id="inside">Inside</button></div></div>`);
    expect(summary.widgetsDiscovered).toBeGreaterThan(0);
    expect(violations.find(v => v.code === "ESCAPE_NOT_CLOSED")?.target.selector).toBe("#modal");
    expect(violations.some(v => v.code === "FOCUS_TRAP_ESCAPE")).toBe(true);
  });

  check("a disclosure still explores its newly revealed overlay", async () => {
    const { violations } = await verify(`<div style="position:fixed">
      <button id="outer" aria-expanded="false" aria-controls="panel"
        onclick="panel.hidden=false;this.setAttribute('aria-expanded','true')">More</button>
      <div id="panel" hidden><button aria-haspopup="true" aria-controls="nested"
        onclick="nested.hidden=false">Options</button><div id="nested" hidden>Choices</div></div></div>`, "#outer");
    expect(violations.filter(v => v.code === "ESCAPE_NOT_CLOSED").map(v => v.target.selector)).toEqual(["#nested"]);
  });

  check("speculative clicks ignore existing dialogs and stop at four eligible buttons", async () => {
    const { summary, violations } = await verify(`<div role="dialog" aria-label="Existing">Already visible</div>
      <dialog id="d"><button>Inside</button></dialog>
      <form><button>Submit</button></form><button type="reset">Reset</button>
      <button data-destructive>Delete</button><button disabled>Disabled</button>
      <button>One</button><button>Two</button><button>Three</button><button>Four</button><button>Five</button>
      <script>for(const b of document.querySelectorAll('button')) {
        if(!['One','Two','Three','Four'].includes(b.textContent)) b.onclick=()=>d.showModal()
      }</script>`);
    expect(summary.widgetsDiscovered).toBe(4);
    expect(summary.statesExplored).toBe(5);
    expect(violations).toEqual([]);
  });

  check("a referenced dialog disables speculation and invalid or navigating links stay out", async () => {
    const { summary, violations } = await verify(`<button>Other</button>
      <a href="/elsewhere" data-modal-target="d">Leave</a>
      <a href="#" data-micromodal-trigger="absent">Missing</a>
      <button data-bs-toggle="modal" data-bs-target="#d" onclick="d.showModal()">Launch</button>
      <dialog id="d"><button>Close</button></dialog>`);
    expect(summary.widgetsDiscovered).toBe(1);
    expect(violations).toEqual([]);
  });

  for (const fault of ["escape", "clean", "unrelated"] as const) {
    check(`an unannotated native dialog button with ${fault} behavior`, async () => {
      const { violations, summary } = await verify(`<button id="open">Open</button>
        <dialog id="d"><button>Close</button></dialog>
        <script>document.querySelector('#open').addEventListener("click", () => {
          ${fault === "unrelated" ? "" : "d.showModal()"}
        });${fault === "escape" ? "d.oncancel=e=>e.preventDefault()" : ""}</script>`);
      expect(summary.widgetsDiscovered).toBe(1);
      expect(summary.statesExplored).toBeGreaterThan(0);
      if (fault === "escape") expect(violations.find(v => v.code === "ESCAPE_NOT_CLOSED")?.target.selector).toBe("#d");
      else expect(violations).toEqual([]);
    });
  }

  for (const hint of ["", 'data-modal-target="d"']) {
    check(`non-modal show() needs neither containment nor Escape (${hint || "anonymous"})`, async () => {
      const { summary, violations } = await verify(`<button ${hint} onclick="d.show()">Show</button>
        <a href="#">Outside</a><dialog id="d"><button onclick="d.close()">Close</button></dialog>`);
      expect(summary.widgetsDiscovered).toBe(1);
      expect(violations.filter(v => /^(FOCUS_|ESCAPE_)/.test(v.code))).toEqual([]);
    });
    check(`non-modal role dialog still needs Escape (${hint || "anonymous"})`, async () => {
      const { violations } = await verify(`<button ${hint} onclick="d.hidden=false;inside.focus()">Show</button>
        <a href="#">Outside</a><div role="dialog" hidden id="d"><button id="inside">Close</button></div><dialog></dialog>`);
      expect(violations.map(v => v.code)).toContain("ESCAPE_NOT_CLOSED");
      expect(violations.map(v => v.code)).not.toContain("FOCUS_TRAP_ESCAPE");
    });
  }

  for (const [fault, code] of [
    ["entry", "FOCUS_NOT_MOVED_IN"],
    ["trap", "FOCUS_TRAP_ESCAPE"],
    ["return", "FOCUS_NOT_RESTORED"],
  ] as const) {
    check(`showModal() retains its ${fault} check`, async () => {
      const { violations } = await verify(`<button id="launch">Show</button><a href="#" id="away">Outside</a>
        <dialog id="d"><button id="inside">Close</button></dialog>
        <script>
          document.getElementById('launch').onclick=()=>{d.showModal();if('${fault}'==='entry')inside.blur()};
          d.onkeydown=e=>{
            if(e.key==='Tab' && '${fault}'==='trap'){e.preventDefault();d.close();away.focus()}
            if(e.key==='Escape' && '${fault}'==='return'){e.preventDefault();d.close();away.focus()}
          };
        </script>`);
      expect(violations.map(v => v.code)).toContain(code);
    });
  }

  for (const fault of ["none", "entry", "escape", "return"]) {
    check(`custom MicroModal link with ${fault} fault`, async () => {
      const { summary, violations } = await verify(`<a data-custom-open="other">Unrelated</a><div id="other"></div>
        <a id="launch" tabindex="0" data-custom-open="modal-1">Demo Modal</a>
        <div class="modal" id="modal-1" aria-hidden="true" hidden><div id="inner" role="dialog" aria-modal="true">
          <button id="inside">Close</button></div></div><a id="away" href="#">Outside</a>
        <script>const m=document.querySelector('.modal');
          const launch=document.getElementById('launch'),inside=document.getElementById('inside'),away=document.getElementById('away');
          launch.onclick=()=>{m.hidden=false;m.removeAttribute('aria-hidden');${fault === "entry" ? "away.focus()" : "inside.focus()"}};
          document.onkeydown=e=>{
            if(e.key==='Tab' && '${fault}'!=='escape') { e.preventDefault();inside.focus() }
            if(e.key==='Escape' && '${fault}'!=='escape'){m.hidden=true;${fault === "return" ? "away" : "launch"}.focus()}
          }</script>`);
      expect(summary.widgetsDiscovered).toBe(1);
      const codes = violations.map(v => v.code);
      if (fault === "none") expect(codes.filter(c => /^(FOCUS_|ESCAPE_)/.test(c))).toEqual([]);
      if (fault === "entry") expect(codes).toContain("FOCUS_NOT_MOVED_IN");
      if (fault === "escape") {
        expect(codes).toContain("FOCUS_TRAP_ESCAPE");
        expect(codes).toContain("ESCAPE_NOT_CLOSED");
      }
      if (fault === "return") expect(codes).toContain("FOCUS_NOT_RESTORED");
    });
  }

  check("a modal wrapper with only is-open still needs Escape", async () => {
    const { violations } = await verify(`<a data-custom-open="m" onclick="m.hidden=false;m.classList.add('is-open')">Demo</a>
      <div hidden id="m" class="modal"><button>Close</button></div>`);
    expect(violations.find(v => v.code === "ESCAPE_NOT_CLOSED")?.target.selector).toBe("#m");
  });

  check("lazy dialog link survives a missing mount point", async () => {
    const { violations } = await verify(`<a href="#" aria-haspopup="dialog" data-toggle="modal" data-target="#m"
      onclick="document.body.insertAdjacentHTML('beforeend','<dialog id=m>Lazy</dialog>');m.showModal();m.oncancel=e=>e.preventDefault();return false">Launch</a>`);
    expect(violations.find(v => v.code === "ESCAPE_NOT_CLOSED")?.target.selector).toBe("#m");
  });

  check("explicit dialogs survive destructive markers while speculative openers stay out", async () => {
    const { summary, violations } = await verify(`<button data-destructive aria-haspopup="dialog" aria-controls="d"
      onclick="d.hidden=false">Launch</button><div id="d" role="dialog" hidden>Contents</div>
      <div data-destructive><button data-modal-toggle="d">Delete</button><button aria-expanded="false">Erase</button>
      <button>Remove</button></div><dialog></dialog>`);
    expect(summary.widgetsDiscovered).toBe(1);
    expect(violations.map(v => v.code)).toContain("ESCAPE_NOT_CLOSED");
  });

  check("a toggle inside its Flowbite modal is not an opener", async () => {
    const { summary } = await verify(`<div id="m" role="dialog"><button data-modal-toggle="m">Close</button></div>`);
    expect(summary.widgetsDiscovered).toBe(0);
  });

  check("declared popovers run before a speculative click can delete them", async () => {
    const { violations } = await verify(`<button onclick="document.getElementById('toggle')?.remove()">Other</button><dialog></dialog>
      <button id="toggle" aria-haspopup="true" aria-controls="p" onclick="p.hidden=false">Open</button>
      <div id="p" hidden>Options</div>`);
    expect(violations.find(v => v.code === "ESCAPE_NOT_CLOSED")?.target.selector).toBe("#p");
  });

  check("a speculative overlay cannot obstruct the next candidate", async () => {
    const { violations } = await verify(`<button onclick="cover.hidden=false">Other</button>
      <div id="cover" hidden style="position:fixed;inset:0;z-index:10"></div>
      <button onclick="d.show()">Next</button><dialog id="d" style="color:#ccc">Faint</dialog>`);
    expect(violations.find(v => v.code === "COMPUTED_CONTRAST_FAIL")?.target.selector).toBe("#d");
  });

  check("an obstructed speculative button leaves the scan complete", async () => {
    await verify(`<button>Covered</button><dialog></dialog><div style="position:fixed;inset:0"></div>`);
  });

  check("candidate identity survives navigation and a disappearing banner", async () => {
    const { violations } = await verify(`<button id="banner">Banner</button>
      <button onclick="sessionStorage.dismissed=1;location.href='/next'">Navigate</button>
      <button onclick="two.show()">Two</button><button onclick="three.show()">Three</button>
      <dialog id="two" style="color:#ccc">Two</dialog><dialog id="three" style="color:#ccc">Three</dialog>
      <script>if(sessionStorage.dismissed)banner.remove()</script>`);
    expect(violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL").map(v => v.target.selector).sort()).toEqual(["#three", "#two"]);
  });

  for (const acceptBaseline of [false, true]) {
    check(`disclosure completes old popover checks with acceptBaseline=${acceptBaseline}`, async () => {
      let position = "absolute";
      const server = serveFixture({ fetch: () => new Response(
        `<button aria-expanded="false" aria-controls="p" onclick="p.hidden=false;this.setAttribute('aria-expanded','true')">Show</button>
        <div hidden id="p" style="position:${position}">Details</div>`, { headers: { "content-type": "text/html" } }) });
      try {
        const opts = { browser, url: server.url.origin, viewports: ["375x812"], timeoutBudgetMs: 8000 };
        const baseline = await engine.verify(opts);
        const id = baseline.violations.find(v => v.code === "ESCAPE_NOT_CLOSED")?.id;
        expect(id).toBeDefined();
        position = "static";
        const result = await engine.verify({ ...opts, acceptBaseline });
        expect(result.partialReasons).toBeUndefined();
        expect(result.partial).toBe(false);
        expect(result.delta?.fixed).toContain(id!);
        expect((await engine.verify(opts)).delta?.fixed).toEqual([]);
      } finally {
        server.stop(true);
      }
    });
  }

  check("only enabled checkbox labels require contrast", async () => {
    const labels = `<label><input type="checkbox" disabled><span style="color:#bbb">Toggle</span></label>
      <label><input type="checkbox"><span id="active" style="color:#bbb">Toggle</span></label>
      <label for="inactive" style="color:#bbb">External</label><input id="inactive" disabled>`;
    for (const body of [labels, `<button aria-controls="p" aria-expanded="false" onclick="p.hidden=false">Show</button><div id="p" hidden>${labels}</div>`]) {
      const { violations } = await verify(body);
      expect(violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL").map(v => v.target.selector)).toEqual(["#active"]);
    }
  });

  check("inline text clips on either edge and across lines without counting slider tracks", async () => {
    const { violations } = await verify(`<style>.clip{overflow:hidden;width:90px;white-space:nowrap}</style>
      <div class="clip" id="mixed">Hi <b>very long bold clipped text</b></div>
      <div class="clip" id="nested"><span style="display:contents"><b>only bold clipped text</b></span></div>
      <a class="clip" id="wrapped" style="display:block;white-space:normal;height:20px;min-height:0"><span>multi line wrapped link text</span></a>
      <div class="clip" id="rotated" style="transform:rotate(90deg);transform-origin:top left"><b>Long rotated text</b></div>
      <div class="clip" id="left" style="text-indent:-40px">Indented</div>
      <div class="clip"><span style="display:inline-flex;width:500px">Slider track</span></div>`);
    expect(violations.filter(v => v.code === "TEXT_OVERFLOW_CLIP" && v.statePath.includes("initial"))
      .map(v => v.target.selector).sort()).toEqual(["#left", "#mixed", "#nested", "#rotated", "#wrapped"]);
  });

  check("hidden images do not require names, visible images do", async () => {
    const { violations } = await verify(`<img id="hidden" style="visibility:hidden" width="48" height="48">
      <img id="shown" width="48" height="48">`);
    expect(violations.filter(v => v.code === "MISSING_ACCESSIBLE_NAME").map(v => v.target.selector)).toEqual(["#shown"]);
  });

  check("shadow text respects clipping at the host and its ancestor", async () => {
    const { violations } = await verify(`<div id="host" style="width:50px;overflow:hidden"></div>
      <div style="width:50px;overflow:hidden"><div id="ancestor"></div></div><div id="plain"></div>
      <script>for(const el of [host,ancestor,plain]) el.attachShadow({mode:"open"}).innerHTML=
        '<div style="margin-left:80px;width:100px;color:#bbb">Faint</div>'</script>`);
    expect(violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL").map(v => v.target.selector)).toEqual(["#plain >>> div"]);
  });

  check("subpixel heading contact excludes negative margins, absolute boxes and deep collisions", async () => {
    const { violations } = await verify(`<style>section{position:relative;margin-bottom:40px;width:900px}
      h2,h3{font:20px Arial;margin:0}</style>
      ${["touch", "negative", "negative4", "absolute", "deep", "collapsed"].map(id =>
        `<section><h2>Stack</h2><h3 id="${id}">Buttons stack</h3></section>`).join("")}
      <script>
      const r=document.createRange();r.selectNodeContents(document.querySelector('h2'));
      const h=r.getBoundingClientRect().height;
      for(const section of document.querySelectorAll('section')){
        const [a,b]=section.children;
        a.style.lineHeight=b.style.lineHeight=(h-(b.id==='deep'?5:2))+'px';
        b.style.position=b.id==='absolute'?'absolute':'relative';
        if(b.id==='negative')b.style.marginTop='-3px';
        if(b.id==='negative4')b.style.marginTop='-4px';
        if(b.id==='collapsed'){a.style.height='10px';b.style.marginTop='-4px';continue}
        b.style.transform='translateY('+(a.getBoundingClientRect().bottom-b.getBoundingClientRect().top-.5)+'px)';
      }</script>`);
    expect(violations.filter(v => v.code === "ELEMENT_OVERLAP").map(v => v.target.selector).sort())
      .toEqual(["#absolute", "#collapsed", "#deep", "#negative", "#negative4"]);
  });

  check("inert candidates do not reload a slow document", async () => {
    let loads = 0;
    const result = await verify("<dialog></dialog><button>B1</button><button>B2</button><button>B3</button><button>B4</button>",
      undefined, async path => {
        if (path === "/") { loads++; await Bun.sleep(300); }
      });
    expect(result.summary.statesExplored).toBe(5);
    expect(loads).toBe(1);
  });

  const closedCandidate = `<button id="launch">Open</button><dialog id="d"><button onclick="d.close()">Close</button></dialog>
      <button>Other</button><script>launch.onclick=()=>d.showModal()</script>`;

  check("a closed candidate dialog needs no reload", async () => {
    let loads = 0;
    const { violations } = await verify(closedCandidate,
      undefined, async path => { if (path === "/") loads++; });
    expect(violations).toEqual([]);
    expect(loads).toBe(1);
  });

  check("candidate mutations wait for tab hydration", async () => {
    const { violations, summary } = await verify(`<div role="tablist">
      <button role="tab" aria-selected="true">First</button><button role="tab">Second</button></div>
      <dialog></dialog><button onclick="this.remove()">Dismiss</button><button>Other</button>
      <script>fetch('/hydrate').then(() => {
        const tabs = [...document.querySelectorAll('[role=tab]')];
        for (const tab of tabs) tab.onkeydown=e=>{
          if(e.key.startsWith("Arrow")) tabs[1-tabs.indexOf(tab)].focus();
        }
      })</script>`, undefined, async path => { if (path === "/hydrate") await Bun.sleep(1200); });
    expect(summary.widgetsDiscovered).toBeGreaterThanOrEqual(4);
    expect(violations.map(v => v.code)).not.toContain("KEYBOARD_NAV_BROKEN");
  });

  for (const kind of ["JS", "CSS"]) {
    check(`speculative clicks preserve ${kind} tooltip checks on desktop`, async () => {
      const events = kind === "JS" ? `onfocus="tt.hidden=false" onblur="tt.hidden=true"
        onmouseenter="tt.hidden=false" onmouseleave="tt.hidden=true"` : "";
      const result = await scan(`<dialog>Help</dialog>
        ${kind === "CSS" ? "<style>#tt{display:none} #b:hover+#tt,#b:focus-visible+#tt{display:block}</style>" : ""}
        <button id="b" type="button" aria-describedby="tt" ${events}>Info</button>
        <div id="tt" role="tooltip" ${kind === "JS" ? "hidden" : ""} style="color:#ccc">Help text here</div>`,
        { viewports: ["1280x800"] });
      const codes = result.violations.filter(v => v.target.selector === "#tt").map(v => v.code);
      expect(codes).toContain("COMPUTED_CONTRAST_FAIL");
      if (kind === "JS") expect(codes).toContain("ESCAPE_NOT_CLOSED");
      expect(result.partial).toBe(false);
    });
  }

  const validationForm = (color: string) => `<dialog>Help</dialog>
    <style>.dark body{background:#111;color:white}</style>
    <form novalidate onsubmit="event.preventDefault();er.hidden=false">
      <label>Name <input id="nm" required style="height:48px"></label><button>Submit</button>
      <p id="er" hidden style="color:${color}">Required field error</p>
    </form>`;
  const toggleTheme = "document.documentElement.classList.toggle('dark')";
  for (const [label, click] of [
    ["Toggle theme", toggleTheme],
    ["Check", "er.hidden=false"],
    ["Use demo account", "nm.value='demo'"],
  ]) {
    check(`speculative clicks preserve empty-submit contrast before ${label}`, async () => {
      const result = await scan(`${validationForm("#ccc")}<button onclick="${click}">${label}</button>`,
        { viewports: ["1280x800"] });
      expect(result.violations.some(v => v.code === "COMPUTED_CONTRAST_FAIL" && v.target.selector === "#er")).toBe(true);
      expect(result.partial).toBe(false);
    });
  }

  check("speculative clicks cannot darken the form or the next viewport", async () => {
    const result = await scan(`${validationForm("#333")}
      <button onclick="${toggleTheme};localStorage.setItem('theme','dark')">Toggle theme</button>
      <p style="color:#333">Account settings</p>
      <script>if(localStorage.theme==='dark')document.documentElement.classList.add('dark')</script>`,
      { viewports: ["375x812", "1280x800"] });
    expect(result.violations).toEqual([]);
    expect(result.partial).toBe(false);
  });

  const desktop = "1280x800";
  const mobile = "375x812";
  const cover = '<div id="cov" hidden style="position:fixed;inset:0;z-index:10">Signing out</div>';
  for (const route of ["/unsubscribe/", "/#/settings"]) {
    check(`modal reload on ${route} keeps the page and its assets`, async () => {
      let loads = 0;
      const assets = new Map([
        ["/unsubscribe/style.css", "button{min-height:48px;min-width:80px}"],
        ["/css/unsubscribe.css", "#notice{color:#111}"],
        ["/unsubscribe/bootstrap", "const selector='dialog'"],
        ["/js/logout.js", "function initLogout(){return document.querySelector(selector)}"],
        ["/node_modules/lucide-react/dist/esm/icons/log-out.js", "export const label='Help'"],
        ["/src/components/SignOut.tsx", "export const open=d=>d.showModal()"],
        ["/icons/log-out.svg", '<svg xmlns="http://www.w3.org/2000/svg"/>'],
      ]);
      const server = serveFixture({ fetch(req) {
        const path = new URL(req.url).pathname;
        const asset = assets.get(path);
        if (asset) return new Response(asset, { headers: {
          "content-type": path.endsWith(".css") ? "text/css" : path.endsWith(".svg") ? "image/svg+xml" : "text/javascript",
        } });
        if (path !== "/" && path !== "/unsubscribe/") return new Response(null, { status: 404 });
        loads++;
        const setup = path === "/"
          ? `<style>button{min-height:48px;min-width:80px}</style><script>if(location.hash==='#/settings')launch.onclick=()=>d.showModal()</script>`
          : `<link rel="stylesheet" href="style.css"><link rel="stylesheet" href="/css/unsubscribe.css">
             <img src="/icons/log-out.svg" alt="" width="16" height="16" onerror="throw Error('missing icon')">
             <script src="bootstrap"></script><script src="/js/logout.js"></script><script>const modal=initLogout()</script>
             <script type="module">
               import {label} from '/node_modules/lucide-react/dist/esm/icons/log-out.js';
               import {open} from '/src/components/SignOut.tsx';
               launch.textContent=label;launch.onclick=()=>open(modal)
             </script>`;
        return new Response(`<!doctype html><style>button{padding:0;font:12px Arial}dialog{background:white}
          #faint,#notice{color:#ccc}</style>
          <button onclick="cov.hidden=false">Cover</button>${cover}<button id="launch">Help</button>
          <dialog id="d">${path === "/" ? "" : '<p id="notice">Notice</p>'}<p id="faint">Faint</p></dialog>${setup}`,
          { headers: { "content-type": "text/html" } });
      } });
      try {
        const result = await engine.verify({ browser, url: new URL(route, server.url).href, viewports: [mobile], timeoutBudgetMs: 8000 });
        expect(loads).toBeGreaterThan(1);
        expect(result.partialReasons).toBeUndefined();
        expect(result.partial).toBe(false);
        expect(result.violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL" || v.code === "TAP_TARGET_TOO_SMALL")
          .map(v => [v.code, v.target.selector])).toEqual([["COMPUTED_CONTRAST_FAIL", "#faint"]]);
      } finally {
        server.stop(true);
      }
    });
  }

  // Valid 1x1 solid #111111 PNG so both <img> decoding and dark CSS background contrast succeed when loaded.
  const darkPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC",
    "base64",
  );
  for (const [assetName, lazy] of [
    ["sign-out.png", false],
    ["logout.png", true],
    ["user.png", false],
  ] as const) {
    check(`image optimizer query url for ${assetName} lazy=${lazy} is not blocked as logout`, async () => {
      const server = serveFixture({ fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === "/_next/image") {
          return new Response(darkPng, { headers: { "content-type": "image/png" } });
        }
        const imgUrl = `/_next/image?url=${encodeURIComponent("/" + assetName)}&w=48&q=75`;
        const heroUrl = `/_next/image?url=${encodeURIComponent("/" + assetName.replace(".png", "-hero.png"))}&w=400&q=75`;
        return new Response(`<!doctype html><style>button,a{display:inline-block;min-height:48px;min-width:80px}
          #hero{background:#fff url('${heroUrl}') repeat;color:#fff;padding:12px}</style>
          ${lazy ? "" : `<button type="button" onclick="cov.hidden=false">Cover</button>${cover}`}
          <button id="account" type="button">Profile</button>
          <dialog id="d"><div id="hero">White on dark image</div>
            <a href="#one">One</a><a href="#two"><img src="${imgUrl}" width="48" height="48" alt="Icon" ${lazy ? 'loading="lazy"' : ""}></a>
            <button type="button" onclick="d.close()">Close</button></dialog>
          <script>account.addEventListener("click",()=>d.showModal())</script>`,
          { headers: { "content-type": "text/html" } });
      } });
      try {
        const result = await engine.verify({ browser, url: server.url.href, viewports: [desktop, mobile], timeoutBudgetMs: 8000 });
        expect(result.partialReasons).toBeUndefined();
        expect(result.partial).toBe(false);
        expect(result.violations.filter(v => v.code === "BROKEN_MEDIA" || v.code === "COMPUTED_CONTRAST_FAIL")).toEqual([]);
      } finally {
        server.stop(true);
      }
    });
  }

  check("startup data fetch, iframe and worker under /unsubscribe/ survive dialog reload", async () => {
    let loads = 0;
    const server = serveFixture({ fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/api/unsubscribe/options") {
        return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } });
      }
      if (path === "/unsubscribe/embed") {
        return new Response("<!doctype html><p id='emb'>ready</p>", { headers: { "content-type": "text/html" } });
      }
      if (path === "/unsubscribe/worker") {
        return new Response("postMessage('ready');", { headers: { "content-type": "text/javascript" } });
      }
      loads++;
      return new Response(`<!doctype html><style>button{min-height:48px;min-width:80px}dialog{background:white}#faint{color:#ccc}</style>
        <button type="button" onclick="cov.hidden=false">Cover</button>${cover}
        <button id="launch" type="button">Details</button>
        <iframe id="fr" src="/unsubscribe/embed"></iframe>
        <dialog id="d"><p id="faint">Faint</p><button type="button" onclick="d.close()">Close</button></dialog>
        <script>
          const ready = Promise.all([
            fetch('/api/unsubscribe/options').then(r => { if (r.status !== 200) throw new Error('bad status ' + r.status); return r.json(); }),
            new Promise((resolve, reject) => {
              fr.addEventListener('load', () => {
                if (!fr.contentDocument?.getElementById('emb')) reject(new Error('blank iframe'));
                else resolve(true);
              });
            }),
            new Promise((resolve, reject) => {
              const w = new Worker('/unsubscribe/worker');
              w.onmessage = () => resolve(true);
              w.onerror = () => reject(new Error('worker blocked'));
            }),
          ]);
          ready.then(() => { launch.onclick = () => d.showModal(); });
        </script>`, { headers: { "content-type": "text/html" } });
    } });
    try {
      const result = await engine.verify({ browser, url: new URL("/unsubscribe/", server.url).href, viewports: [mobile], timeoutBudgetMs: 8000 });
      expect(loads).toBeGreaterThan(1);
      expect(result.partialReasons).toBeUndefined();
      expect(result.partial).toBe(false);
      expect(result.violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL").map(v => v.target.selector)).toEqual(["#faint"]);
    } finally {
      server.stop(true);
    }
  });

  for (const [name, crawl, delay, buttons] of [
    ["iframe logout during authenticated crawl", true, 0,
      `<button onclick="document.getElementById('f').src='/logout'">Account</button><iframe id="f" hidden></iframe>`],
    ["targeted form logout during authenticated crawl", true, 0,
      `<button onclick="document.forms[0].submit()">Account</button><iframe name="f" hidden></iframe>
       <form action="/logout" target="f"></form>`],
    ...[false, true].map(crawl => [
      `unmarked logout leaves ${crawl ? "authenticated crawl" : "default viewports"} signed in`, crawl, 0,
      `<button type="button" onclick="location.href='/logout'">Log out</button>`,
    ] as const),
    ["delayed logout during document reload", true, 400,
      `<button type="button" onclick="cov.hidden=false;setTimeout(()=>location.href='/logout',250)">Session</button>
       ${cover}<button type="button">Next</button>`],
    ["delayed logout while the next viewport runs", true, 800,
      `<button type="button" onclick="cov.hidden=false">Help</button>${cover}
       <button type="button" onclick="setTimeout(()=>location.href='/logout',600)">Timer</button>`],
  ] as const) {
    check(name, async () => {
      let logouts = 0;
      const server = serveFixture({ async fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === "/" && delay) await Bun.sleep(delay);
        if (path === "/logout") logouts++;
        const signedIn = !logouts && (!crawl || req.headers.get("cookie")?.includes("sid=test"));
        const body = path === "/a"
          ? (signedIn ? '<p id="real" style="color:#ccc">Faint</p>' : "Sign in")
          : crawl || signedIn ? `${crawl ? '<a href="/a">Page A</a>' : ""}
            ${buttons}<dialog>Help</dialog>`
          : '<style>@media(max-width:640px){#loggedout{color:#ccc}}</style><p id="loggedout">Signed out</p>';
        const headers = new Headers({ "content-type": "text/html" });
        if (!crawl && !req.headers.has("cookie")) headers.set("set-cookie", "sid=test; Path=/");
        return new Response(`<!doctype html><style>button,a{display:inline-block;min-height:48px}</style>${body}`, { headers });
      } });
      const state = `${process.cwd()}/.kiku-state-${crypto.randomUUID()}.json`;
      try {
        if (crawl) await Bun.write(state, JSON.stringify({ origins: [], cookies: [{
          name: "sid", value: "test", domain: server.url.hostname, path: "/", expires: -1,
          httpOnly: true, secure: false, sameSite: "Lax",
        }] }));
        const cli = Bun.spawn(["bun", "src/cli.ts", "verify", server.url.href, "--browser", browser,
          ...(delay ? ["--budget", "10000"] : []),
          ...(crawl ? ["--crawl", "--storage-state", state] : [])]);
        const report = JSON.parse(await new Response(cli.stdout).text());
        expect({ logouts, exit: await cli.exited }).toEqual({ logouts: 0, exit: crawl ? 1 : 0 });
        if (crawl) {
          expect(report.routes[1].route).toBe("/a");
          expect(report.routes[1].report).toMatchObject({ partial: false,
            violations: expect.arrayContaining([expect.objectContaining({
              code: "COMPUTED_CONTRAST_FAIL", target: expect.objectContaining({ selector: "#real" }),
            })]) });
        } else {
          expect(report).toMatchObject({ partial: false, violations: [] });
        }
      } finally {
        server.stop(true);
        if (crawl) rmSync(state, { force: true });
      }
    });
  }

  const frame = "const f=document.body.appendChild(document.createElement('iframe'));f.contentWindow.";
  for (const [label, action] of [
    ["Account", "fetch('/logout').then(()=>location.href='/login')"],
    ["Log out", "fetch('/logout').then(()=>location.href='/login')"],
    ["Log out", "fetch('/custom-end-session')"],
    ["Sign out", "fetch('/custom')"],
    ["Log off", "fetch('/custom')"],
    ["Account", "fetch('/account/logoff')"],
    ["Account", "fetch('/api/logoutUser')"],
    ["Account", "fetch('/api/signOutUser')"],
    ["Account", "window.open('/logout')"],
    ["Account", frame + "open('/logout')"],
    ["Account", frame + "close()"],
    ["Account", "new Image().src='/sign-out'"],
    ["Account", "fetch('/api?action=logout')"],
    ["Account", "const x=new XMLHttpRequest();x.open('GET','/logout');x.send()"],
  ]) {
    check(`session action ${label} ${action} preserves the next modal`, async () => {
      const hits: string[] = [];
      const { violations } = await verify(`<button type="button" onclick="${action}">${label}</button>
        <button id="launch">Help</button><dialog id="d"><p id="faint" style="color:#ccc">Faint</p></dialog>
        <script>launch.onclick=()=>d.showModal()</script>`, undefined, async path => {
        if (["/logout", "/sign-out", "/custom-end-session", "/custom", "/login", "/api",
          "/account/logoff", "/api/logoutUser", "/api/signOutUser"].includes(path)) hits.push(path);
      });
      expect(hits).toEqual([]);
      expect(violations.find(v => v.code === "COMPUTED_CONTRAST_FAIL")?.target.selector).toBe("#faint");
    });
  }

  for (const native of [true, false]) {
    check(`zero focusables in ${native ? "showModal()" : "a non-inert ARIA modal"}`, async () => {
      const { summary, violations } = await verify(`<button onclick="${native ? "d.showModal()" : "d.hidden=false;d.focus()"}">Open</button>
        <a href="#">Outside</a>${native ? '<dialog id="d"><p>Plain modal notice</p></dialog>' :
          '<div id="d" role="dialog" aria-modal="true" hidden tabindex="-1"><p>Plain notice</p></div><dialog></dialog>'}`);
      expect(summary.statesExplored).toBeGreaterThan(0);
      expect(violations.some(v => v.code === "FOCUS_TRAP_ESCAPE")).toBe(!native);
    });
  }

  check("loopback fetch stops before redirecting to logout", async () => {
    const hits: string[] = [];
    const server = serveFixture({ fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/") return new Response(`<!doctype html><style>button{min-height:48px}</style>
        <button onclick="fetch('/go').then(r=>fetch('/status/'+r.status))">Account</button><dialog>Help</dialog>`,
        { headers: { "content-type": "text/html" } });
      if (path !== "/favicon.ico") hits.push(path);
      if (path === "/go") return Response.redirect(new URL("/logout", req.url), 302);
      return new Response("ok");
    } });
    try {
      const result = await engine.verify({ browser, url: server.url.href, viewports: [mobile], loopbackOnly: true, timeoutBudgetMs: 8000 });
      expect(hits).toEqual(["/go", "/status/204"]);
      expect(result.partial).toBe(false);
    } finally {
      server.stop(true);
    }
  });

  check("non-ASCII script locale is cleared between default viewports", async () => {
    const hits: string[] = [];
    const server = serveFixture({ fetch(req) {
      const path = new URL(req.url).pathname;
      if (path !== "/") {
        if (path !== "/favicon.ico") hits.push(path);
        return new Response("ok");
      }
      return new Response(`<!doctype html><meta charset="utf-8"><style>button{min-height:48px}</style>
        <script>if(document.cookie.includes('loc='))fetch('/leak')</script>
        <button onclick="document.cookie='loc=日本; path=/';if(document.cookie.includes('loc='))fetch('/set')">Locale</button>
        <dialog>Help</dialog>`, { headers: { "content-type": "text/html" } });
    } });
    try {
      const result = await engine.verify({ browser, url: server.url.href, timeoutBudgetMs: 8000 });
      expect(result.partial).toBe(false);
      expect(hits).toEqual(["/set", "/set"]);
    } finally {
      server.stop(true);
    }
  });

  check("echoed locale does not hide a mobile contrast failure", async () => {
    let echoes = 0;
    const server = serveFixture({ fetch(req) {
      const locale = req.headers.get("cookie")?.match(/NEXT_LOCALE=([^;]+)/)?.[1];
      if (new URL(req.url).pathname === "/rsc") {
        if (locale === "de") echoes++;
        return new Response("ok", { headers: { "set-cookie": `NEXT_LOCALE=${locale}; Path=/` } });
      }
      return new Response(`<!doctype html><style>button{min-height:48px}@media(max-width:640px){#real{color:#ccc}}</style>
        <button onclick="document.cookie='NEXT_LOCALE=de; path=/';fetch('/rsc')">German</button><dialog>Help</dialog>
        ${locale === "de" ? "" : '<p id="real">Faint</p>'}`, { headers: { "content-type": "text/html" } });
    } });
    try {
      const result = await engine.verify({ browser, url: server.url.href, timeoutBudgetMs: 8000 });
      expect(result.partial).toBe(false);
      expect(echoes).toBe(2);
      expect(result.violations.find(v => v.code === "COMPUTED_CONTRAST_FAIL")?.target.selector).toBe("#real");
    } finally {
      server.stop(true);
    }
  });

  for (const external of [false, true]) {
    check(`unmarked navigation preserves mobile budget for ${external ? "external SSO" : "another port"}`, async () => {
      let hits = 0;
      const other = serveFixture({ fetch() {
        hits++;
        return new Response("Sign in");
      } });
      try {
        const url = external ? "https://sso.example.com/login" : other.url.href;
        const result = await scan(`<dialog>Help</dialog><button onclick="location.href='${url}'">Sign in</button>
          <style>@media(max-width:640px){#p{color:#ccc}}</style>
          <button aria-expanded="false" aria-controls="p" onclick="p.hidden=!p.hidden;this.setAttribute('aria-expanded',!p.hidden)">More</button>
          <div id="p" hidden>Panel text</div>`, {
          viewports: [desktop, mobile], timeoutBudgetMs: 2000, loopbackOnly: true,
          beforeResponse: async path => { if (path === "/") await Bun.sleep(550); },
        });
        expect(result.partial).toBe(false);
        expect(result.violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL").map(v => v.target.selector)).toEqual(["#p"]);
        expect(hits).toBe(0);
      } finally {
        other.stop(true);
      }
    });
  }

  for (const [via, httpOnly, status, loopbackOnly] of [
    ["reload", true, 200, false],
    ["reload", false, 200, false],
    ["refresh", true, 200, false],
    ["refresh", false, 200, false],
    ["refresh", false, 200, true],
    ["refresh", false, 302, false],
    ["refresh", false, 302, true],
  ] as const) {
    check(`server rotation via ${via} survives theme cleanup httpOnly=${httpOnly} status=${status} loopbackOnly=${loopbackOnly}`, async () => {
      let generation = 0;
      let rejected = 0;
      let leakedTheme = false;
      const server = serveFixture({ fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === "/leak") leakedTheme = true;
        if (path !== "/" && path !== "/refresh") return new Response(null, { status: 204 });
        const sid = req.headers.get("cookie")?.match(/(?:^|; )sid=(\d+)/)?.[1];
        const headers = new Headers({ "content-type": "text/html" });
        if (sid !== String(generation) && (sid || generation)) {
          rejected++;
          return new Response('<p id="loggedout" style="color:#ccc">Signed out</p>', { headers });
        }
        if (path === "/refresh" || (via === "reload" && sid)) generation++;
        headers.set("set-cookie", `sid=${generation}; Path=/${httpOnly ? "; HttpOnly" : ""}`);
        if (path === "/refresh") {
          if (status === 302) headers.set("location", "/done");
          return new Response("ok", { status, headers });
        }
        return new Response(`<!doctype html><style>button{min-height:48px;min-width:80px}</style>
          <button onclick="if(document.cookie.includes('theme=dark'))fetch('/leak');document.cookie='theme=dark';
            ${via === "refresh" ? "fetch('/refresh')" : "cov.hidden=false"}">Theme</button>
          <div id="cov" hidden style="position:fixed;inset:0;z-index:10"></div>
          <button onclick="d.show()">Open</button><dialog id="d">Help</dialog>`, { headers });
      } });
      try {
        const result = await engine.verify({ browser, url: server.url.href, timeoutBudgetMs: 8000, loopbackOnly });
        expect(result.partial).toBe(false);
        expect(result.violations.filter(v => v.severity === "error")).toEqual([]);
        expect({ rejected, leakedTheme }).toEqual({ rejected: 0, leakedTheme: false });
        expect(generation).toBeGreaterThanOrEqual(2);
      } finally {
        server.stop(true);
      }
    });
  }

  for (const viewports of [[desktop], [desktop, mobile]]) {
    for (const opener of ['<button onclick="d.showModal()">Open</button><dialog>Help</dialog>',
      '<button id="openBtn">Open</button><script>openBtn.onclick=()=>d.showModal()</script>']) {
      check(`window.close preserves findings and the next modal at ${viewports} inline=${opener.includes(" onclick")}`, async () => {
        const result = await scan(`<p id="first" style="color:#ccc">First</p>
          <button onclick="window.close()">Close window</button>
          ${opener}<dialog id="d"><p id="faint" style="color:#ccc">Faint</p></dialog>`,
          { viewports });
        expect(result.partial).toBe(false);
        expect(result.violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL").map(v => v.target.selector).sort())
          .toEqual(["#faint", "#first"]);
        expect(result.violations.map(v => v.code)).not.toContain("FOCUS_TRAP_ESCAPE");
      });
    }
  }

  check("candidate identity survives a covering button and a disappearing banner", async () => {
    let loads = 0;
    const { violations } = await verify(`<button id="banner">Banner</button>
      <button onclick="sessionStorage.dismissed=1;cov.hidden=false">Cover</button>
      <div id="cov" hidden style="position:fixed;inset:0;z-index:10"></div>
      <button onclick="two.show()">Two</button><button onclick="three.show()">Three</button>
      <dialog id="two" style="color:#ccc">Two</dialog><dialog id="three" style="color:#ccc">Three</dialog>
      <script>if(sessionStorage.dismissed)banner.remove()</script>`, undefined, async path => { if (path === "/") loads++; });
    expect(loads).toBeGreaterThan(1);
    expect(violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL").map(v => v.target.selector).sort()).toEqual(["#three", "#two"]);
  });

  for (const [action, status] of [
    ["location.href='/settings'", 200],
    ["location.href='/settings'", 404],
    ["history.pushState({}, '', '/settings')", 200],
  ] as const) {
    for (const form of ["", "<form></form>"]) {
      check(`crawl preserves route after ${action} status=${status} form=${!!form}`, async () => {
        const server = serveFixture({ fetch(req) {
          const home = new URL(req.url).pathname === "/";
          const body = home ? `${form}<a href="/settings">Account settings</a>
            <button onclick="${action}">Settings</button><dialog>Help</dialog>`
            : '<p id="settings" style="color:#ccc">Faint settings text</p>';
          return new Response(`<!doctype html><style>button,a{display:inline-block;min-height:48px}</style>${body}`,
            { status: home ? 200 : status, headers: { "content-type": "text/html" } });
        } });
        try {
          const cli = Bun.spawn(["bun", "src/cli.ts", "verify", server.url.href, "--browser", browser, "--crawl"]);
          const report = JSON.parse(await new Response(cli.stdout).text());
          expect(report.routes[0].report).toMatchObject({ finalUrl: server.url.href, httpStatus: 200, partial: false });
          expect(report.routes.map((r: { route: string }) => r.route)).toEqual(["/", "/settings"]);
          expect(report.routes[1].report.httpStatus).toBe(status);
          expect(report.routes[1].report.violations.map((v: { code: string }) => v.code))
            .toContain(status === 404 ? "HTTP_STATUS_ERROR" : "COMPUTED_CONTRAST_FAIL");
          expect(await cli.exited).toBe(1);
        } finally {
          server.stop(true);
        }
      });
    }
  }

  for (const sync of ["storage", "BroadcastChannel"]) {
    const theme = `<button onclick="setTheme('dark')">Dark mode</button>
      <script>
        const apply = theme => document.documentElement.className = theme;
        ${sync === "storage" ? `
          function setTheme(t){apply(t);localStorage.setItem('theme',t)}
          addEventListener('storage',e=>{if(e.key==='theme')apply(e.newValue||'light')});
        ` : `
          const channel = new BroadcastChannel('theme');
          function setTheme(t){apply(t);channel.postMessage(t)}
          channel.onmessage = e => apply(e.data);
        `}
      </script>`;
    check(`cross-tab ${sync} cannot darken a mobile-only dialog`, async () => {
      const result = await scan(`<style>.dark dialog{background:#111}</style>
        <button id="launch" type="button">Open</button>
        <dialog id="d"><p id="account" style="color:#ccc">Account</p></dialog>
        ${theme}
        <script>
          if(innerWidth>640) launch.remove();
          else {
            document.querySelector('[onclick]').remove();
            launch.onclick=()=>d.showModal();
          }
        </script>`, { viewports: [desktop, mobile] });
      expect(result.partial).toBe(false);
      expect(result.violations.find(v => v.code === "COMPUTED_CONTRAST_FAIL")?.target.selector).toBe("#account");
    });
    for (const viewports of [[desktop, mobile], [mobile, desktop]]) {
      for (const color of ["#333", "#ccc"]) {
        for (const target of ["er", "tt"]) {
          check(`cross-tab ${sync} preserves #${target} ${color} at ${viewports}`, async () => {
            const body = target === "er" ? validationForm(color) : `
              <dialog>Help</dialog><style>.dark body{background:#111;color:white}
              #tt{display:none} #b:hover+#tt,#b:focus-visible+#tt{display:block}</style>
              <button id="b" type="button" aria-describedby="tt">Info</button>
              <div id="tt" role="tooltip" style="color:${color}">Help text here</div>`;
            const result = await scan(theme + body, { viewports });
            expect(result.partial).toBe(false);
            expect(result.violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL").map(v => v.target.selector))
              .toEqual(color === "#ccc" ? [`#${target}`] : []);
          });
        }
      }
    }
  }

  for (const delay of [400, 1200]) {
    check(`unchanged storage leaves slow viewports loaded at ${delay}ms`, async () => {
      let loads = 0;
      const result = await scan(`<dialog>Help</dialog><button>Alpha</button><button onclick="this.dataset.x=1">Beta</button>
        <script>sessionStorage.setItem("theme","light")</script>`, {
        viewports: [desktop, mobile], timeoutBudgetMs: 5000,
        beforeResponse: async path => { if (path === "/") { loads++; await Bun.sleep(delay); } },
      });
      expect(result.partial).toBe(false);
      expect(loads).toBe(2);
      expect(result.summary.statesExplored).toBe(6);
    });
  }

  check("cookie theme cannot darken another viewport", async () => {
    const result = await scan(`<dialog>Help</dialog><style>.dark body{background:#111;color:white}</style>
      <button onclick="${toggleTheme};document.cookie='theme=dark'">Dark mode</button>
      <p style="color:#333">Account</p>
      <script>if(/theme=dark/.test(document.cookie))document.documentElement.classList.add('dark')</script>`,
      { viewports: [desktop, mobile] });
    expect(result.partial).toBe(false);
    expect(result.violations).toEqual([]);
  });

  const blockingForm = (submit: string) => `
    <form novalidate onsubmit="event.preventDefault();${submit}">
      <label>Name <input required style="height:48px"></label><button>Submit</button>
    </form>
    <dialog id="em">Please fill in all fields <button onclick="em.close()">OK</button></dialog>`;
  for (const color of ["#111", "#ccc"]) {
    check(`form modal leaves mobile disclosure budget for ${color}`, async () => {
      const result = await scan(`${blockingForm("em.showModal()")}
        <style>@media(max-width:640px){#p{color:${color}}}</style>
        <button type="button">Alpha</button><button type="button">Beta</button>
        <button aria-expanded="false" aria-controls="p" onclick="p.hidden=!p.hidden;this.setAttribute('aria-expanded',!p.hidden)">More</button>
        <div id="p" hidden>Panel text</div>`, { viewports: [desktop, mobile], timeoutBudgetMs: 2000 });
      expect(result.partial).toBe(false);
      expect(result.violations.filter(v => v.severity === "error").map(v => [v.code, v.target.selector]))
        .toEqual(color === "#ccc" ? [["COMPUTED_CONTRAST_FAIL", "#p"]] : []);
    });
  }

  const recoverDialog = (before: string) => `${before}
        <div id="cover" hidden style="position:fixed;inset:0;z-index:10;background:white"></div>
        <button id="launch" type="button">Open</button><script>launch.onclick=()=>d2.showModal()</script>
        <dialog id="d2"><p id="faint" style="color:#ccc">Faint modal text</p>
        <button onclick="d2.close()">Close</button></dialog>`;

  for (const [kind, broken, next] of [
    ["overlay", `<button aria-haspopup="true" aria-controls="p" onclick="p.hidden=false">Open</button>
      <div id="p" hidden>Options</div>`, closedCandidate],
    ["modal", `<button id="open" onclick="d.showModal()">Open</button>
      <dialog id="d" oncancel="event.preventDefault()"><button>Close</button></dialog>`, recoverDialog(blockingForm("em.showModal()"))],
  ] as const) {
    check(`a recycled port does not carry over a previous ${kind} failure`, async () => {
      const first = await verify(broken);
      expect(first.violations.map(v => v.code)).toContain("ESCAPE_NOT_CLOSED");
      const previous = new URL(first.finalUrl!);
      const result = await scan(next, { port: Number(previous.port) });
      expect(result.partialReasons).toBeUndefined();
      expect(result.partial).toBe(false);
      expect(result.delta).toBeUndefined();
      expect(new URL(result.finalUrl!).origin).not.toBe(previous.origin);
    });
  }

  for (const submit of ["em.showModal()", "cover.hidden=false", "launch.hidden=true", ""]) {
    check(`recover dialog opener after ${submit || "declared navigation"}`, async () => {
      const before = submit ? blockingForm(submit) :
        '<button aria-haspopup="menu" onclick="location.href=\'/other\'">Go</button>';
      const result = await verify(recoverDialog(before));
      expect(result.violations.find(v => v.code === "COMPUTED_CONTRAST_FAIL")?.target.selector).toBe("#faint");
      if (!submit) expect(new URL(result.finalUrl!).pathname).toBe("/other");
    });
  }

  check("speculative clicks leave time for validation on a slow server", async () => {
    let loads = 0;
    const result = await scan(`${validationForm("#ccc")}<button onclick="cov.hidden=false">Menu</button>
      <div id="cov" hidden style="position:fixed;inset:0;z-index:10;background:white"></div>`, {
      viewports: ["1280x800"], timeoutBudgetMs: 2000,
      beforeResponse: async path => {
        if (path === "/") {
          loads++;
          await Bun.sleep(900);
        }
      },
    });
    expect(result.violations.some(v => v.code === "COMPUTED_CONTRAST_FAIL" && v.target.selector === "#er")).toBe(true);
    expect(result.partial).toBe(false);
    expect(loads).toBe(1);
  });

  check("the last speculative overlay cannot cover form validation", async () => {
    const { violations } = await verify(`<dialog></dialog><button onclick="cov.hidden=false">Menu</button>
      <div id="cov" hidden style="position:fixed;inset:0;z-index:10;background:white"></div>
      <form novalidate onsubmit="er.hidden=false;return false">
      <input required aria-label="Name"><button type="submit">Save</button>
      <p id="er" role="alert" hidden style="color:#eee">Name required</p></form>`);
    expect(violations.find(v => v.code === "COMPUTED_CONTRAST_FAIL")?.target.selector).toBe("#er");
  });

  check("wrapped candidates survive removal of an earlier sibling on navigation", async () => {
    const { violations } = await verify(`<div><button>Banner</button></div>
      <div><button onclick="sessionStorage.dismissed=1;location.href='/next'">Go</button></div>
      <div><button onclick="two.show()">Two</button></div><div><button onclick="three.show()">Three</button></div>
      <dialog id="two" style="color:#ccc">Two</dialog><dialog id="three" style="color:#ccc">Three</dialog>
      <script>if(sessionStorage.dismissed)document.querySelector("div").remove()</script>`);
    expect(violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL").map(v => v.target.selector).sort()).toEqual(["#three", "#two"]);
  });

  check("only partially visible text is clipped", async () => {
    const { violations } = await verify(`<style>a{display:block;width:120px;height:48px;overflow:hidden;
      text-indent:-9999px;background:#036;white-space:nowrap}</style>
      <a href="/">Acme home</a><a href="/"><span>Acme home</span></a>
      <a href="/" style="text-indent:100%">Acme home</a>
      <a id="partial" style="text-indent:-12px">Acme home</a>
      <a id="bold" style="text-indent:0"><b>Too wide to fit here</b></a>
      <a id="lines" style="text-indent:0;white-space:normal"><span>One line</span><br><span>Two lines</span><br><span>Three lines</span></a>`);
    expect(violations.filter(v => v.code === "TEXT_OVERFLOW_CLIP").map(v => v.target.selector).sort())
      .toEqual(["#bold", "#lines", "#partial"]);
  });

  check("disabled controls exempt captions only", async () => {
    const { violations } = await verify(`<style>span,a{color:#eee}</style>
      <input type="hidden" disabled><span id="total">Total price 300</span>
      <input disabled aria-label="a"><span id="upgrade">Upgrade to edit this</span>
      <input disabled aria-label="a"><span id="edit" role="button" tabindex="0">Enable editing</span>
      <label><input type="checkbox" disabled> Agree to <a href="/t" id="terms">terms</a></label>
      <label><input type="checkbox" disabled><span class="checkable">Toggle</span></label>`);
    expect(violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL").map(v => v.target.selector).sort())
      .toEqual(["#edit", "#terms", "#total", "#upgrade"]);
  });

  check("show() cleanup leaves the next popup reachable", async () => {
    const { violations } = await verify(`<button data-modal-target="d" onclick="d.show()">Open</button>
      <dialog id="d" style="position:fixed;inset:0;width:100%;height:100%;margin:0;z-index:5">Contents</dialog>
      <button aria-haspopup="true" aria-controls="p" onclick="p.hidden=false">Pop</button>
      <div id="p" hidden>Options</div>`);
    expect(violations.filter(v => v.code === "ESCAPE_NOT_CLOSED").map(v => v.target.selector)).toEqual(["#p"]);
    expect(violations.map(v => v.code)).not.toContain("OVERLAY_OCCLUDED");
  });

  for (const scenario of ["role", "native", "aria"]) {
    for (const acceptBaseline of [false, true]) {
      check(`recheck ${scenario} dialog after repair with acceptBaseline=${acceptBaseline}`, async () => {
        let fixed = false;
        const server = serveFixture({ fetch: () => {
          const native = scenario === "native";
          const aria = scenario === "aria";
          const markup = `<style>a,button{display:inline-block;min-height:48px;min-width:80px}</style>
            <button id="open" ${aria ? 'aria-haspopup="dialog" aria-controls="d"' : ""}
            ${!aria || fixed ? 'data-modal-target="d"' : ""}
            onclick="${native ? fixed ? "d.show()" : "d.showModal()" : "d.hidden=false;inside.focus()"}">Open</button>
            <a href="#">Outside</a>
            ${native ? '<dialog id="d" oncancel="event.preventDefault()">' :
              `<div id="d" role="dialog" hidden ${fixed || aria ? "" : 'aria-modal="true"'}>`}
            <button id="inside">Inside</button>${native ? "</dialog>" : "</div>"}
            <script>document.onkeydown=e=>{
              if(e.key==='Escape' && ${fixed && !native}){d.hidden=true;document.querySelector('#open').focus()}
              if(e.key==='Tab' && ${fixed && aria})e.preventDefault()
            }</script>`;
          return new Response(markup, { headers: { "content-type": "text/html" } });
        }});
        try {
          const opts = { browser, url: server.url.origin, viewports: ["375x812"], timeoutBudgetMs: 8000 };
          const baseline = await engine.verify(opts);
          expect(baseline.partial).toBe(false);
          const issue = baseline.violations.find(v => v.code === (scenario === "native" ? "ESCAPE_NOT_CLOSED" : "FOCUS_TRAP_ESCAPE"));
          expect(issue).toBeDefined();
          fixed = true;
          const result = await engine.verify({ ...opts, acceptBaseline });
          expect(result.partialReasons).toBeUndefined();
          expect(result.partial).toBe(false);
          expect(result.violations).toEqual([]);
          expect(result.delta?.fixed).toContain(issue!.id);
          expect((await engine.verify(opts)).delta?.fixed).toEqual([]);
        } finally {
          server.stop(true);
        }
      });
    }
  }

  for (const [hint, code] of [
    ['aria-haspopup="dialog" data-toggle="modal" data-target="#m"', "FOCUS_TRAP_ESCAPE"],
    ['aria-expanded="false" data-modal-toggle="m"', "ESCAPE_NOT_CLOSED"],
  ] as const) {
    check(`ARIA keeps ${code} with modal attributes`, async () => {
      const { violations } = await verify(`<button aria-controls="m" ${hint}
        onclick="m.hidden=false;inside.focus();this.setAttribute('aria-expanded','true')">Open</button>
        <a href="#">Outside</a><div hidden id="m" style="position:absolute"><button id="inside">Inside</button></div>`);
      expect(violations.map(v => v.code)).toContain(code);
    });
  }

  check("destructive library triggers need an explicit dialog declaration", async () => {
    const { summary } = await verify(`<button data-scope="dialog" data-part="trigger" data-destructive>Delete</button>
      <div data-role="dialog"><button data-slot="trigger" data-destructive>Erase</button></div>`);
    expect(summary.widgetsDiscovered).toBe(0);
  });

  for (const [tag, attrs, focusable] of [
    ["a", "", false], ["span", "", false], ["a", 'href="#"', true], ["button", "", true],
  ] as const) {
    check(`focus return requires a focusable opener ${tag} ${attrs}`, async () => {
      const { violations } = await verify(`<${tag} ${attrs} data-custom-open="m"
        onclick="m.hidden=false;inside.focus();return false">Open</${tag}>
        <div id="m" role="dialog" aria-modal="true" hidden><button id="inside">Inside</button></div>
        <a href="#" id="away">Outside</a>
        <script>document.onkeydown=e=>{
          if(e.key==='Tab') e.preventDefault();
          if(e.key==='Escape'){m.hidden=true;away.focus()}
        }</script>`);
      expect(violations.some(v => v.code === "FOCUS_NOT_RESTORED")).toBe(focusable);
    });
  }

  check("anchor offsets allow heading leading but preserve real text collisions", async () => {
    const { violations } = await verify(`<style>section{position:relative;margin-bottom:30px}
      h2,h3,p{margin:0}h2{font-size:24px;margin-top:-60px;padding-top:80px}h3{font-size:19px}</style>
      <h2 id="stack">Stack</h2><h3 id="heading">Buttons stack</h3>
      ${["top","bottom","short","transform","absolute"].map(id =>
        `<section><p>First</p><p id="${id}">Second</p></section>`).join("")}
      <script>
      const r=document.createRange();
      for(const el of document.querySelectorAll('h2,h3,p')){
        r.selectNodeContents(el);
        el.style.lineHeight=(r.getBoundingClientRect().height-(el.tagName==='P'?1:4))+'px';
      }
      document.getElementById("top").style.marginTop="-3px";
      document.getElementById("bottom").previousSibling.style.marginBottom="-3px";
      short.style.lineHeight=short.previousSibling.style.lineHeight='5px';
      transform.style.transform='translateY(-6px)';
      absolute.style.cssText='position:absolute;top:3px';
      </script>`);
    expect(violations.filter(v => v.code === "ELEMENT_OVERLAP").map(v => v.target.selector).sort())
      .toEqual(["#absolute", "#bottom", "#short", "#top", "#transform"]);
  });
}
