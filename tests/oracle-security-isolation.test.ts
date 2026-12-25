import { expect, test } from "bun:test";
import { linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Browser, BrowserContext, Frame, Page } from "playwright-core";
import { KikuOracleEngine } from "../src/oracle.ts";

const opts = { viewports: ["1000x720"], timeoutBudgetMs: 10_000 };
const html = (body: string) => new Response(`<!doctype html><html lang="en"><title>Oracle</title>
  <style>body{background:white;color:black}button{min-width:48px;min-height:48px}</style>
  <main><h1>Oracle</h1>${body}</main></html>`, { headers: { "content-type": "text/html" } });
const missingName = '<button id="icon"></button>';

test("source attribution never follows a bundle redirect with storage cookies", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kiku-redirect-"));
  const engine = new KikuOracleEngine();
  const leaks: (string | null)[] = [];
  const target = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
    leaks.push(req.headers.get("cookie"));
    return new Response("");
  } });
  const requests: (string | null)[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
    if (new URL(req.url).pathname === "/src/bundle.js") {
      requests.push(req.headers.get("cookie"));
      return Response.redirect(new URL("/secret.js", target.url), 302);
    }
    return html(missingName + `<script>
      document.querySelector("#icon").__reactFiber$icon = {
        _debugStack: {stack: "Error\\n    at Icon (" + location.origin + "/src/bundle.js:1:2)"}
      };
    </script>`);
  } });
  try {
    const storageStatePath = join(dir, "state.json");
    writeFileSync(storageStatePath, JSON.stringify({ origins: [], cookies: [{
      name: "session", value: "canary", domain: "127.0.0.1", path: "/", expires: -1,
      secure: false, httpOnly: true, sameSite: "Lax",
    }] }));
    const report = await engine.verify({ ...opts, url: server.url.href, storageStatePath });
    expect(report.partial).toBe(false);
    expect(requests).toEqual(["session=canary"]);
    expect(leaks).toEqual([]);
  } finally {
    await engine.close();
    await server.stop(true);
    await target.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

async function checkClassicWorkers(
  browser: "chromium" | "firefox" | "webkit",
  blockMutations: "always" | "probe-only",
  restrictImports: boolean,
  script: string,
  expected: string[],
) {
  const engine = new KikuOracleEngine({ browser });
  const messages: string[] = [];
  const connections: string[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
    const { pathname, host } = new URL(req.url);
    if (req.headers.get("upgrade") === "websocket") {
      connections.push(pathname);
      return new Response(null, { status: 403 });
    }
    if (pathname.startsWith("/result/")) {
      messages.push(pathname.slice(8));
      return new Response("");
    }
    const js = (body: string) => new Response(body, { headers: { "content-type": "text/javascript" } });
    const mode = `
      const receiver = (function() { return this; })();
      const label = receiver === undefined ? "strict" : receiver === self ? "sloppy" : "unexpected";
      new WebSocket("ws://${host}/worker");
    `;
    if (pathname === "/strict-raw.js") return js(`"use strict";${mode}postMessage(label + "-raw");`);
    if (pathname === "/boot.js") return js(`
      const mode = ${JSON.stringify(mode)};
      const options = {type: "text/javascript"};
      const code = name => mode + 'postMessage(label + "-' + name + '");';
      const record = e => fetch("/result/" + e.data);
      const start = url => {
        new Worker(url).onmessage = record;
        URL.revokeObjectURL(url);
      };
      const launch = blob => start(URL.createObjectURL(blob));
      const clients = [];
      function connectTwice(url) {
        let replies = 0;
        for (let i = 0; i < 2; ++i) {
          const client = new SharedWorker(url);
          clients.push(client);
          client.port.onmessage = event => {
            record(event);
            if (++replies === 2) URL.revokeObjectURL(url);
          };
        }
      }
      (async () => { ${script} })();
    `);
    const response = html(`
      <button id="trigger" aria-haspopup="dialog" aria-controls="panel" aria-expanded="false">Show</button>
      <div id="panel" role="dialog" aria-label="Details" aria-modal="true" hidden><button>OK</button></div>
      <script src="/boot.js"></script>`);
    response.headers.set("content-security-policy",
      `script-src 'self'${restrictImports ? "" : " blob:"}; worker-src 'self' blob:`);
    return response;
  } });
  try {
    const report = await engine.verify({ ...opts, url: server.url.href, blockMutations });
    expect({ messages: messages.sort(), connections, errors: report.summary.pageErrors ?? [], partial: report.partial })
      .toEqual({ messages: expected.sort(), connections: [], errors: [], partial: false });
  } finally {
    await engine.close();
    await server.stop(true);
  }
}

// Reproduce a worker request overtaking its constructor's binding call: hold each
// registration until a round trip that starts after the request, on the frame that
// made it, has completed. Nothing else delivers it, so waiting alone cannot pass.
async function delayWorkerRegistrations(engine: KikuOracleEngine) {
  const browser = await engine.ensureBrowser<Browser>();
  browser.on("context", context => context.on("page", page => {
    const pending = new Map<string, (() => void)[]>();
    const requested = new Map<string, Frame>();
    const expose = page.exposeFunction.bind(page);
    page.exposeFunction = (name, register) => {
      if (name !== "__kikuWorkerEntry") return expose(name, register);
      return expose(name, (url: string, module: boolean) => {
        pending.set(url, [...pending.get(url) ?? [], () => register(url, module)]);
      });
    };
    const route = page.route.bind(page);
    page.route = (pattern, handler, options) => route(pattern, (intercept, request) => {
      if (!request.isNavigationRequest()) requested.set(request.url(), request.frame());
      return handler(intercept, request);
    }, options);
    const holdUntilRoundTrip = (frame: Frame) => {
      const evaluate = frame.evaluate.bind(frame) as (...args: unknown[]) => Promise<unknown>;
      frame.evaluate = (async (...args: unknown[]) => {
        const urls = [...requested].filter(([, owner]) => owner === frame).map(([url]) => url);
        try {
          return await evaluate(...args);
        } finally {
          for (const url of urls) {
            for (const deliver of pending.get(url) ?? []) deliver();
            if (pending.delete(url)) requested.delete(url);
          }
        }
      }) as Frame["evaluate"];
    };
    holdUntilRoundTrip(page.mainFrame());
    page.on("frameattached", holdUntilRoundTrip);
  }));
}

for (const browser of process.env.CI_ALL_ENGINES === "1" ? ["chromium", "firefox", "webkit"] as const : ["chromium"] as const) {
  test(`${browser} guards redirected, shared blob and strict CSP worker scripts`, async () => {
    const engine = new KikuOracleEngine({ browser });
    const messages: string[] = [];
    const connections: string[] = [];
    const unexpected: string[] = [];
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
      const path = new URL(req.url).pathname;
      if (req.headers.get("upgrade") === "websocket") {
        connections.push(path);
        return new Response(null, { status: 403 });
      }
      if (path.startsWith("/message/")) {
        messages.push(path.slice(9));
        return new Response("");
      }
      const js = (body: string, policy?: string) => new Response(body, { headers: {
        "content-type": "text/javascript", ...(policy ? { "content-security-policy": policy } : {}),
      } });
      const socket = (label: string) => `new WebSocket("ws://${new URL(req.url).host}/${label}");`;
      if (path === "/redirect") return new Response(null, { status: 302, headers: { location: "./worker.js" } });
      if (path === "/worker.js") return js(socket("redirect") + 'postMessage("redirect-ran");');
      if (path === "/module.js") return js('import "./dep.js"; postMessage("http-module");', "script-src 'self'");
      if (path === "/dep.js") return js(socket("http-module"));
      if (path === "/start.js") return js(`
        const record = event => fetch("/message/" + event.data);
        const blob = code => URL.createObjectURL(new Blob([code], {type:"text/javascript"}));
        const clients = [];
        const shared = blob('${socket("shared")} let count = 0; onconnect = e => e.ports[0].postMessage("shared-" + ++count);');
        for (let i = 0; i < 2; ++i) {
          const client = new SharedWorker(shared);
          clients.push(client);
          client.port.onmessage = record;
        }
        new Worker("/module.js", { type: "module" }).onmessage = record;
        const inline = blob('${socket("blob-module")} postMessage("blob-module");');
        new Worker(inline, { type: "module" }).onmessage = record;
        URL.revokeObjectURL(inline);
        new Worker("/redirect").onmessage = record;
      `);
      if (path === "/") {
        const response = html('<script src="/start.js"></script>');
        response.headers.set("content-security-policy", "script-src 'self' blob:; worker-src 'self' blob:");
        return response;
      }
      if (path !== "/favicon.ico") unexpected.push(path);
      return new Response(null, { status: 404 });
    } });
    try {
      const report = await engine.verify({ ...opts, url: server.url.href, blockMutations: "always" });
      expect({ messages: messages.sort(), connections, unexpected, partial: report.partial, errors: report.summary.pageErrors ?? [] })
        .toEqual({
          messages: ["blob-module", "http-module", "redirect-ran", "shared-1", "shared-2"],
          connections: [], unexpected: [], partial: false, errors: [],
        });
    } finally {
      await engine.close();
      await server.stop(true);
    }
  }, 30_000);

  test(`${browser} distinguishes continued expressions from directives across line breaks`, async () => {
    await checkClassicWorkers(browser, "always", false, String.raw`
      for (const [name, next] of Object.entries({
        plus: '+ "!";', minus: '- 2;', dot: '.length;', index: '[0];', conditional: '? 1 : 2;',
        comma: ', 1;', divide: '/ 2;', in: 'in {};', instanceof: 'instanceof Object;', unequal: '!= 1;',
        increment: '++self.x;', decrement: '--self.x;', negate: '!0;'
      })) {
        launch(new Blob(['"use strict"\n' + next[0], next.slice(1), code(name), ' '.repeat(4096)], options));
      }
    `, [
      "sloppy-plus", "sloppy-minus", "sloppy-dot", "sloppy-index", "sloppy-conditional",
      "sloppy-comma", "sloppy-divide", "sloppy-in", "sloppy-instanceof", "sloppy-unequal",
      "strict-increment", "strict-decrement", "strict-negate",
    ]);
  }, 30_000);

  test(`${browser} runs fetched, converted and sliced classic workers without CSP blob imports`, async () => {
    await checkClassicWorkers(browser, "always", true, String.raw`
      launch(await fetch("/strict-raw.js").then(r => r.blob()));
      const parts = [];
      let iteratorReads = 0, iterations = 0, reads = 0, conversions = 0;
      Object.defineProperty(parts, Symbol.iterator, { get() {
        iteratorReads++;
        return function() { iterations++; return Array.prototype.values.call(this); };
      } });
      Object.defineProperty(parts, 0, { get() {
        reads++;
        return { toString() { conversions++; return '"use strict";' + code("converted"); } };
      } });
      launch(new Blob(parts, options));
      launch(new Blob([{ [Symbol.toPrimitive]() { return '"use strict";' + code("primitive"); } }], options));
      const banner = '/*' + 'x'.repeat(65536) + '*/';
      launch(new Blob([banner, mode, 'postMessage("slice-ran");'], options).slice(banner.length, undefined, options.type));
      const frame = document.body.appendChild(document.createElement("iframe"));
      launch(new frame.contentWindow.Blob([mode, 'postMessage("realm-ran");'], options));
      if ([iteratorReads, iterations, reads, conversions].some(n => n !== 1))
        throw Error("Blob part evaluation counts " + [iteratorReads, iterations, reads, conversions]);
    `, ["strict-raw", "strict-converted", "strict-primitive", "slice-ran", "realm-ran"]);
  }, 30_000);

  test(`${browser} guards workers attaching during probe-only activation`, async () => {
    await checkClassicWorkers(browser, "probe-only", false, `
      // Construct the worker in the last unblocked task, after an early
      // page.workers() snapshot but before the frame switches to blocking.
      let blocked = window.__kikuBlockWs;
      let worker;
      Object.defineProperty(window, "__kikuBlockWs", {
        get() { return blocked; },
        set(value) {
          if (value && !blocked) {
            const url = URL.createObjectURL(new Blob(["onmessage = () => {", code("late"), "}"], options));
            worker = new Worker(url);
            worker.onmessage = event => {
              URL.revokeObjectURL(url);
              record(event);
            };
          }
          blocked = value;
        }
      });
      trigger.onclick = () => {
        trigger.onclick = null;
        trigger.setAttribute("aria-expanded", "true");
        panel.hidden = false;
        panel.firstElementChild.focus();
        worker.postMessage("connect");
      };
    `, ["sloppy-late"]);
  }, 30_000);

  test(`${browser} preserves opaque classic workers after immediate URL revocation`, async () => {
    await checkClassicWorkers(browser, "always", false, `
      const raw = await fetch("/strict-raw.js").then(r => r.blob());
      launch(raw);
      launch(new Blob(["xx", '"use strict";', code("partial")], options).slice(2, undefined, options.type));
      launch(new Blob([new Blob(['"use strict";']), code("mixed")], options));
      // A nonempty Blob can swallow a directive or supply its only line break.
      launch(new Blob([new Blob(["// comment"]), '"use strict";\\n', code("comment")], options));
      launch(new Blob(['"use strict"', new Blob(["\\n"]), code("newline").trimStart()], options));
      launch(new Blob([" ".repeat(65536), '"use strict";', code("long")], options));
      launch(new Blob([{ toString() { return code("custom"); } }], options));
      const shared = URL.createObjectURL(new Blob([
        { toString() { return '"use strict";'; } }, mode,
        'let clients = 0; onconnect = e => e.ports[0].postMessage(label + "-shared-" + ++clients);'
      ], options));
      connectTwice(shared);
    `, [
      "strict-raw", "strict-partial", "strict-mixed", "strict-long", "sloppy-custom", "strict-shared-1", "strict-shared-2",
      "sloppy-comment", "strict-newline",
    ]);
  }, 30_000);

  test(`${browser} loads workers past a slow frame and guards a frame that is navigating away`, async () => {
    const engine = new KikuOracleEngine({ browser });
    // WebKit cancels a worker that its document creates after starting a navigation.
    const expected = browser === "webkit" ? ["nested"] : ["leaving", "nested"];
    const results: string[] = [];
    const sockets: string[] = [];
    const workersDone = Promise.withResolvers<void>();
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
      const path = new URL(req.url).pathname;
      const js = (code: string) => new Response(code, { headers: { "content-type": "text/javascript" } });
      if (req.headers.get("upgrade") === "websocket") {
        sockets.push(path);
        return new Response(null, { status: 403 });
      }
      // The slow frame and the end of the page both wait for the workers.
      if (path === "/slow" || path === "/gate.js") {
        const late = Bun.sleep(6000).then(() => { results.push("workers-waited"); });
        await Promise.race([workersDone.promise, late]);
        return path === "/slow" ? html("<p>Slow</p>") : js("");
      }
      if (path.startsWith("/result/")) {
        results.push(path.slice(8));
        if (expected.every(name => results.includes(name))) workersDone.resolve();
        return new Response("");
      }
      if (path === "/outer.js") return js('new Worker("/nested.js");');
      if (path === "/nested.js") return js('fetch("/result/nested");');
      if (path === "/leaving.js") return js('new WebSocket("ws://" + location.host + "/leaving"); fetch("/result/leaving");');
      if (path === "/leave") return html(`<script>
        onload = () => setTimeout(() => {
          location.href = "/slow";
          window.worker = new Worker("/leaving.js");
        });
      </script>`);
      return html(`
        <iframe title="Slow" src="/slow"></iframe>
        <iframe title="Leaving" src="/leave"></iframe>
        <script>window.worker = new Worker("/outer.js");</script>
        <script src="/gate.js"></script>`);
    } });
    try {
      await delayWorkerRegistrations(engine);
      await engine.verify({ ...opts, url: server.url.href, blockMutations: "always" });
      expect({ results: results.sort(), sockets }).toEqual({ results: expected, sockets: [] });
    } finally {
      workersDone.resolve();
      await engine.close();
      await server.stop(true);
    }
  }, 25_000);

  for (const blockMutations of ["always", "probe-only"] as const) {
    test(`${browser} ${blockMutations} preserves strict and sloppy classic Blob workers under CSP`, async () => {
      await checkClassicWorkers(browser, blockMutations, true, String.raw`
        // Construct and register before the click activates probe-only blocking.
        const strict = new Blob(['\uFEFF // banner\n/* license */ "use strict";', code("direct")], options);
        const original = URL.createObjectURL(strict);
        const shared = URL.createObjectURL(new Blob([
          "'use strict' /* comment */ ;", mode,
          'let clients = 0; onconnect = e => e.ports[0].postMessage(label + "-shared-" + ++clients);'
        ], options));
        function* parts() {
          yield new Blob(["/* ignored */"]);
          yield '"other"; ';
          yield new Uint8Array([0x27, 0x75, 0x73, 0x65, 0x20]).buffer;
          yield new TextEncoder().encode("strict' /*\u2028*/");
          yield code("file");
        }
        const file = new File(parts(), "worker.js", options);
        const whole = file.slice(0, file.size, options.type);
        let conversions = 0;
        new Blob([{ [Symbol.toPrimitive]() { conversions++; return "content"; } }]);
        file.slice(0, { valueOf() { conversions++; return file.size; } });
        if (conversions !== 2) throw Error("repeated argument conversion");
        let consumed = false;
        try { new File((function*() { consumed = true; yield "x"; })()); }
        catch (error) { if (!(error instanceof TypeError)) throw error; }
        if (consumed) throw Error("invalid File consumed its iterator");
        trigger.onclick = () => {
          trigger.onclick = null;
          trigger.setAttribute("aria-expanded", "true");
          panel.hidden = false;
          panel.firstElementChild.focus();
          start(original);
          launch(new Blob([whole], options));
          launch(new Blob(['"other\\\ncontinued";"use strict" // trailing\r\n', code("continued")], options));
          launch(new Blob([code("plain")], options));
          launch(new Blob(['"use strict" /* no ASI */ + "!";', code("expression")], options));
          launch(new Blob(['function nested() { "use strict"; }', code("nested")], options));
          launch(new Blob(['"\\x75se strict";', code("escaped")], options));
          connectTwice(shared);
        };
      `, [
        "strict-direct", "strict-file", "strict-continued", "strict-shared-1", "strict-shared-2",
        "sloppy-plain", "sloppy-expression", "sloppy-nested", "sloppy-escaped",
      ]);
    }, 30_000);

    test(`${browser} ${blockMutations} keeps worker locations, dependencies and revoked blob entries`, async () => {
      const engine = new KikuOracleEngine({ browser });
      const sockets: string[] = [];
      const results = new Set<string>();
      const server = Bun.serve({ hostname: "127.0.0.1", port: 0,
        websocket: { message() {} },
        fetch(req, server) {
          const path = new URL(req.url).pathname;
          if (req.headers.get("upgrade") === "websocket") {
            sockets.push(path);
            if (server.upgrade(req)) return;
          }
          if (path.startsWith("/result/")) {
            results.add(path.slice(8));
            return new Response("");
          }
          const js = (code: string) => new Response(code, { headers: { "content-type": "text/javascript" } });
          const connect = `new WebSocket("ws://" + location.host + "${path}");`;
          if (path === "/js/dep.js" || path === "/js/mdep.js") return js(connect + "self.loaded = true;");
          if (path === "/js/w.js") return js(`
            "use strict";
            importScripts("dep.js");
            ${connect}
            if (self.loaded && (function() { return this; })() === undefined) postMessage(location.pathname);
          `);
          if (path === "/js/m.js") return js(`
            import "./mdep.js";
            ${connect}
            if (self.loaded) fetch("data.txt").then(r => r.text()).then(data => postMessage(location.pathname + "/" + data));
          `);
          if (path === "/js/data.txt") return new Response("data");
          return html(`
            <button id="trigger" aria-haspopup="dialog" aria-controls="panel" aria-expanded="false">Show</button>
            <div id="panel" role="dialog" aria-label="Details" aria-modal="true" hidden><button>OK</button></div>
            <script>
              const record = e => fetch("/result" + e.data);
              trigger.onclick = () => {
                panel.hidden = false;
                trigger.setAttribute("aria-expanded", "true");
                panel.firstElementChild.focus();
                new Worker("/js/w.js").onmessage = record;
                new Worker("/js/m.js", { type: "module" }).onmessage = record;
                const u = URL.createObjectURL(new Blob([
                  'new WebSocket("ws://' + location.host + '/inline"); postMessage("/inline");'
                ], {type:"text/javascript"}));
                new Worker(u).onmessage = record;
                URL.revokeObjectURL(u);
              };
            </script>`);
        },
      });
      try {
        await delayWorkerRegistrations(engine);
        const report = await engine.verify({ ...opts, url: server.url.href, blockMutations });
        expect({ results: [...results].sort(), sockets, partial: report.partial, errors: report.summary.pageErrors ?? [] })
          .toEqual({ results: ["inline", "js/m.js/data", "js/w.js"], sockets: [], partial: false, errors: [] });
      } finally {
        await engine.close();
        await server.stop(true);
      }
    }, 30_000);

    test(`${browser} ${blockMutations} preserves shared HTTP worker identity and leaves page scripts intact`, async () => {
      const engine = new KikuOracleEngine({ browser });
      const observed = new Set<string>();
      const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === "/shared.js") return new Response(`
          if (typeof document === "undefined") {
            new WebSocket("ws://" + location.host + "/shared-socket");
            let clients = 0;
            self.onconnect = e => e.ports[0].postMessage(location.pathname + "/" + ++clients);
          } else if (!Object.hasOwn(WebSocket, "__kikuBlocked")) fetch("/page-script");
        `, { headers: { "content-type": "text/javascript" } });
        if (path !== "/") {
          observed.add(path);
          return new Response("");
        }
        return html(`
          <button id="trigger" aria-haspopup="dialog" aria-controls="panel" aria-expanded="false">Show</button>
          <div id="panel" role="dialog" aria-label="Details" aria-modal="true" hidden><button>OK</button></div>
          <script>
            const clients = [];
            trigger.onclick = () => {
              panel.hidden = false;
              trigger.setAttribute("aria-expanded", "true");
              panel.firstElementChild.focus();
              if (clients.length) return;
              for (let i = 0; i < 2; ++i) {
                const client = new SharedWorker("/shared.js", "same-worker");
                clients.push(client);
                client.port.onmessage = e => {
                  fetch(e.data);
                  if (e.data.endsWith("/2")) {
                    const script = document.createElement("script");
                    script.src = "/shared.js";
                    document.head.append(script);
                  }
                };
              }
            };
          </script>`);
      } });
      try {
        await delayWorkerRegistrations(engine);
        const report = await engine.verify({ ...opts, url: server.url.href, blockMutations });
        expect(report.partial, JSON.stringify(report.summary.pageErrors)).toBe(false);
        expect([...observed].filter(path => path === "/page-script" || path.startsWith("/shared.js/")).sort())
          .toEqual(["/page-script", "/shared.js/1", "/shared.js/2"]);
        // Playwright does not route SharedWorker entries in Firefox, so they stay unguarded there.
        if (browser !== "firefox") expect(observed).not.toContain("/shared-socket");
      } finally {
        await engine.close();
        await server.stop(true);
      }
    }, 25_000);

    test(`${browser} ${blockMutations} shares HTTP workers across frames under a self-only worker policy`, async () => {
      const engine = new KikuOracleEngine({ browser });
      const results: string[] = [];
      const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
        const path = new URL(req.url).pathname;
        const js = (code: string) => new Response(code, { headers: { "content-type": "text/javascript" } });
        if (path.startsWith("/result/")) {
          results.push(path.slice(8));
          return new Response("");
        }
        if (path === "/w/shared.js") return js(`
          let clients = 0;
          onconnect = e => {
            const client = ++clients;
            fetch(new Request("data")).then(r => r.text()).then(data => e.ports[0].postMessage(data + "-" + client));
          };
        `);
        // Delay the module reply past Firefox's post-click teardown window.
        // The oracle must wait for SharedWorker settlement instead of closing early.
        if (path === "/w/module.js") return js('onconnect = e => setTimeout(() => e.ports[0].postMessage("ran"), 400);');
        if (path === "/w/data") return new Response("data");
        if (path === "/client.js") return js(`
          const clients = [];
          const connect = (url, done, options) => {
            const client = new SharedWorker(url, options);
            clients.push(client);
            client.onerror = () => done("error");
            client.port.onmessage = e => done(e.data);
          };
          const record = result => fetch("/result/" + result);
          window.connectShared = done => connect("/w/shared.js", result => { record(result); done?.(); });
        `);
        if (path === "/start.js") return js(`
          connectShared();
          trigger.onclick = () => {
            trigger.onclick = null;
            panel.hidden = false;
            trigger.setAttribute("aria-expanded", "true");
            panel.firstElementChild.focus();
            connectShared(() => document.querySelector("iframe").contentWindow.connectShared());
            // Some engines cannot start a guarded module SharedWorker. The page must
            // still see an ordinary outcome instead of an error the oracle caused.
            connect("/w/module.js", () => record("module-settled"), { type: "module" });
          };
        `);
        const response = path === "/frame" ? html('<script src="/client.js"></script>') : html(`
          <button id="trigger" aria-haspopup="dialog" aria-controls="panel" aria-expanded="false">Show</button>
          <div id="panel" role="dialog" aria-label="Details" aria-modal="true" hidden><button>OK</button></div>
          <iframe title="Client" src="/frame"></iframe>
          <script src="/client.js"></script><script src="/start.js"></script>`);
        response.headers.set("content-security-policy", "script-src 'self'; worker-src 'self'");
        return response;
      } });
      try {
        const report = await engine.verify({ ...opts, url: server.url.href, blockMutations });
        expect({ results: results.sort(), partial: report.partial, errors: report.summary.pageErrors ?? [] })
          .toEqual({ results: ["data-1", "data-2", "data-3", "module-settled"], partial: false, errors: [] });
      } finally {
        await engine.close();
        await server.stop(true);
      }
    }, 25_000);

    test(`${browser} ${blockMutations} renders a blob iframe inside the HTTP document`, async () => {
      const engine = new KikuOracleEngine({ browser });
      let rendered = false;
      const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
        if (new URL(req.url).pathname === "/rendered") {
          rendered = true;
          return new Response("");
        }
        return html(`<iframe id="child" title="Embedded"></iframe><script>
          child.onload = () => {
            const item = child.contentDocument.querySelector("p");
            if (item?.textContent === "Loaded" && item.getBoundingClientRect().height > 0) fetch("/rendered");
          };
          child.src = URL.createObjectURL(new Blob(["<p>Loaded</p>"], { type: "text/html" }));
        </script>`);
      } });
      try {
        const report = await engine.verify({ ...opts, url: server.url.href, blockMutations });
        expect({ partial: report.partial, rendered }).toEqual({ partial: false, rendered: true });
      } finally {
        await engine.close();
        await server.stop(true);
      }
    }, 20_000);

    test(`${browser} ${blockMutations} isolates sockets per viewport including frames and workers`, async () => {
      const engine = new KikuOracleEngine({ browser });
      const sockets: string[] = [];
      const sends: string[] = [];
      const clicks = new Set<string>();
      const attempted = new Set<string>();
      const server = Bun.serve({ hostname: "127.0.0.1", port: 0,
        websocket: { message(_, data) { sends.push(String(data)); } },
        fetch(req, server) {
          const path = new URL(req.url).pathname;
          if (req.headers.get("upgrade") === "websocket") {
            sockets.push(path);
            if (server.upgrade(req)) return;
          }
          if (path.startsWith("/attempted/")) {
            attempted.add(path);
            return new Response("");
          }
          if (path.startsWith("/clicked/")) {
            clicks.add(path);
            return new Response("");
          }
          return html(`<iframe title="child" srcdoc="<p>child</p>"></iframe>
            <button id="trigger" aria-haspopup="dialog" aria-controls="panel" aria-expanded="false">Show</button>
            <div id="panel" role="dialog" aria-label="Details" aria-modal="true" hidden><button>OK</button></div>
            <script>
              const base = "ws://" + location.host + "/" + innerWidth;
              const startup = new WebSocket(base + "/startup");
              startup.onopen = () => startup.send("startup");
              const worker = new Worker(URL.createObjectURL(new Blob([
                'onmessage = e => { const ws = new WebSocket(e.data); ws.onopen = () => ws.send("worker"); postMessage("existing"); }'
              ], { type: "text/javascript" })));
              const attempted = e => fetch("/attempted/" + innerWidth + "/" + e.data);
              worker.onmessage = attempted;
              trigger.onclick = () => {
                panel.hidden = false;
                trigger.setAttribute("aria-expanded", "true");
                panel.firstElementChild.focus();
                if (startup.readyState === WebSocket.OPEN) startup.send("existing");
                for (const [realm, name] of [[window, "window"], [frames[0], "frame"]]) {
                  const ws = new realm.WebSocket(base + "/" + name);
                  ws.onopen = () => ws.send(name);
                }
                worker.postMessage(base + "/worker");
                new Worker(URL.createObjectURL(new Blob([
                  'const ws = new WebSocket(' + JSON.stringify(base + "/new-worker") + '); ws.onopen = () => ws.send("new"); postMessage("new");'
                ], { type: "text/javascript" }))).onmessage = attempted;
                fetch("/clicked/" + innerWidth);
              };
            </script>`);
        },
      });
      try {
        const report = await engine.verify({ ...opts, url: server.url.href, viewports: ["1000x720", "390x844"], blockMutations });
        expect(report.partial, JSON.stringify([report.partialReasons, report.summary.pageErrors])).toBe(false);
        expect([...clicks].sort()).toEqual(["/clicked/1000", "/clicked/390"]);
        expect([...attempted].sort()).toEqual([
          "/attempted/1000/existing", "/attempted/1000/new", "/attempted/390/existing", "/attempted/390/new",
        ]);
        expect(sockets.sort()).toEqual(blockMutations === "always" ? [] : ["/1000/startup", "/390/startup"]);
        expect(sends).toEqual(blockMutations === "always" ? [] : ["startup", "startup"]);
      } finally {
        await engine.close();
        await server.stop(true);
      }
    }, 30_000);
  }
}

test("a non-HTTP document cannot become the audited route even with redirects enabled", async () => {
  const engine = new KikuOracleEngine();
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => html(
    '<script>location.replace("about:blank")</script>',
  ) });
  try {
    const report = await engine.verify({ ...opts, url: server.url.href, allowRedirects: true });
    expect(report.partialReasons).toContain("navigation-aborted");
  } finally {
    await engine.close();
    await server.stop(true);
  }
}, 15_000);

test("snapshot refuses intermediate workspace symlinks through either spelling of cwd", async () => {
  const root = mkdtempSync(join(process.cwd(), "kiku-snapshot-"));
  const outside = mkdtempSync(join(tmpdir(), "kiku-outside-"));
  const engine = new KikuOracleEngine();
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => html(missingName) });
  try {
    const alias = join(outside, "checkout");
    symlinkSync(process.cwd(), alias, "dir");
    symlinkSync(outside, join(root, "sub"), "dir");
    for (const base of [process.cwd(), alias]) {
      const manifestPath = join(base, basename(root), "sub", ".kiku", "manifest.json");
      const report = await engine.verify({ ...opts, url: server.url.href, manifestPath });
      expect(report.partial).toBe(false);
      expect(readdirSync(outside), base).toEqual(["checkout"]);
    }
  } finally {
    await engine.close();
    await server.stop(true);
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
}, 30_000);

test("snapshot tolerates a symlinked mount above the checkout", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kiku-mount-"));
  const engine = new KikuOracleEngine();
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => html(missingName) });
  try {
    mkdirSync(join(dir, "storage", "checkout"), { recursive: true });
    symlinkSync(join(dir, "storage"), join(dir, "mount"), "dir");
    const manifestPath = join(dir, "mount", "checkout", ".kiku", "manifest.json");
    const report = await engine.verify({ ...opts, url: server.url.href, manifestPath });
    expect(report.partial).toBe(false);
    const saved = join(dir, "storage", "checkout", ".kiku", "last-oracle.json");
    expect(JSON.parse(readFileSync(saved, "utf8")).violationIds).toEqual(report.violations.map(v => v.id));
  } finally {
    await engine.close();
    await server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

for (const link of ["file", "directory"]) {
  test(`snapshot ignores a valid baseline through a ${link} symlink and leaves it intact`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "kiku-snapshot-"));
    const cache = join(dir, ".kiku");
    const snapshot = join(cache, "last-oracle.json");
    const outside = join(dir, "outside");
    const canary = join(outside, "last-oracle.json");
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => html(missingName) });
    const verify = async () => {
      const engine = new KikuOracleEngine();
      try {
        return await engine.verify({ ...opts, url: server.url.href, manifestPath: join(cache, "manifest.json") });
      } finally {
        await engine.close();
      }
    };
    try {
      expect((await verify()).partial).toBe(false);
      if (link === "file") {
        // A reader holding the old inode must see the original bytes after replacement.
        const previous = join(dir, "previous.json");
        linkSync(snapshot, previous);
        const initial = readFileSync(previous, "utf8") + "\n";
        writeFileSync(previous, initial);
        expect((await verify()).delta).toBeDefined();
        expect(readFileSync(previous, "utf8")).toBe(initial);
        expect(lstatSync(snapshot).ino).not.toBe(lstatSync(previous).ino);
        mkdirSync(outside);
        renameSync(snapshot, canary);
        symlinkSync(canary, snapshot);
      } else {
        renameSync(cache, outside);
        symlinkSync(outside, cache, "dir");
      }
      const original = readFileSync(canary, "utf8") + "\n";
      writeFileSync(canary, original);
      const report = await verify();
      expect(report.partial).toBe(false);
      expect({ delta: report.delta, intact: readFileSync(canary, "utf8") === original }).toEqual({ delta: undefined, intact: true });
      expect(lstatSync(link === "file" ? snapshot : cache).isSymbolicLink()).toBe(true);
      expect(readdirSync(cache)).toEqual(["last-oracle.json"]);
    } finally {
      await server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
}

test("shadow probe evicts crashed pages and recovers after browser disconnect", async () => {
  const engine = new KikuOracleEngine();
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => html(missingName) });
  const probes = engine as unknown as {
    getShadowProbe(browser: Browser, dpr: number): Promise<{ context: BrowserContext; page: Page }>;
  };
  try {
    const browser = await engine.ensureBrowser() as Browser;
    const first = await probes.getShadowProbe(browser, 1);
    const crashed = first.page.waitForEvent("crash", { timeout: 5000 });
    const cdp = await first.context.newCDPSession(first.page);
    void cdp.send("Page.crash").catch(() => {});
    await crashed;
    const second = await probes.getShadowProbe(browser, 1);
    expect(second.page === first.page).toBe(false);
    expect(await second.page.evaluate(() => !!document.querySelector("#root"))).toBe(true);
    await second.context.close();
    const third = await probes.getShadowProbe(browser, 1);
    expect(third.page.isClosed()).toBe(false);
    const before = await engine.verify({ ...opts, url: server.url.href });
    await browser.close();
    const after = await engine.verify({ ...opts, url: server.url.href });
    expect(after.partial).toBe(false);
    expect(before.violations.length).toBeGreaterThan(0);
    expect(after.violations).toEqual(before.violations);
    expect((await engine.ensureBrowser()).isConnected()).toBe(true);
  } finally {
    await engine.close();
    await server.stop(true);
  }
}, 30_000);

test("INV-ORACLE-ROUTE-INDEPENDENT matches fresh engines for broken, clean and differently broken routes", async () => {
  const engine = new KikuOracleEngine();
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
    const path = new URL(req.url).pathname;
    return html(path === "/a" ? missingName : path === "/c" ? '<p style="color:#eee">Unclear text</p>' : "<p>Clean</p>");
  } });
  try {
    const batch = await engine.verifyRoutes(server.url.href, ["/a", "/b", "/c"], opts);
    expect(batch.partial).toBe(false);
    expect(batch.routes.map(entry => entry.report.violations.length > 0)).toEqual([true, false, true]);
    for (const entry of batch.routes) {
      const fresh = new KikuOracleEngine();
      try {
        const report = await fresh.verify({ ...opts, url: entry.url });
        expect(report.partial).toBe(false);
        expect(entry.report.violations).toEqual(report.violations);
        expect(entry.report.delta).toBeUndefined();
      } finally {
        await fresh.close();
      }
    }
  } finally {
    await engine.close();
    await server.stop(true);
  }
}, 30_000);
