import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { KikuOracleEngine } from "../src/oracle.ts";

const menu = readFileSync(new URL("../fixtures/menu-repair/index.html", import.meta.url), "utf8");
const engine = new KikuOracleEngine();
afterAll(() => engine.close());

async function verify(html: string, targetSelector: string, timeoutBudgetMs = 3000) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(html, {
    headers: { "content-type": "text/html" },
  }) });
  try {
    return await engine.verify({ url: server.url.origin, targetSelector, viewports: ["1280x800"], timeoutBudgetMs });
  } finally {
    server.stop(true);
  }
}

const focus = "document.getElementById(trigger.dataset.return).focus();";
const delayed = (ms: number) => menu.replace(focus, `setTimeout(() => { ${focus} }, ${ms});`);

test("a middle trigger is verified even when full-route sampling would drop it", async () => {
  const single = menu.slice(menu.indexOf('  <button id="account"'), menu.indexOf('  <button id="files"'));
  const rows = Array.from({ length: 35 }, (_, i) => single.replaceAll("account", `row-${i}`)).join("\n");
  const html = menu.replace(single, rows).replace('data-return="row-17"', 'data-return="files"');
  const r = await verify(html, "#row-17");
  expect(r.partialReasons).toBeUndefined();
  expect(r.summary.widgetsDiscovered).toBe(1);
  expect(r.violations.filter(v => v.code === "FOCUS_NOT_RESTORED")).toHaveLength(1);
});

test("a delayed focus return is timed from Escape without extending the close deadline", async () => {
  const r = await verify(delayed(365), "#account");
  expect(r.partial).toBe(false);
  expect(r.violations.filter(v => v.code === "FOCUS_NOT_RESTORED")).toEqual([]);
  expect(r.summary.maxFocusReturnMs).toBeGreaterThanOrEqual(355);
});

test("exhausting the route budget while waiting for focus is inconclusive", async () => {
  const r = await verify(delayed(900), "#account", 330);
  expect(r.partialReasons).toContain("focus-return-timeout");
  expect(r.delta).toBeUndefined();
  expect(r.violations.filter(v => v.code === "FOCUS_NOT_RESTORED")).toEqual([]);
});

test("a wrong destination after a complete focus observation remains a measured error", async () => {
  const r = await verify(menu.replace('data-return="account"', 'data-return="files"'), "#account");
  expect(r.partial).toBe(false);
  expect(r.violations.find(v => v.code === "FOCUS_NOT_RESTORED")?.measured).toMatchObject({
    focusRestored: 0, observationWindowMs: 500,
  });
});

test("focus returning inside one shadow root is timed on its own trigger", async () => {
  const document = `<main id="host"></main><script>
    const root = document.querySelector("#host").attachShadow({mode: "open"});
    root.innerHTML = '<button id="open" aria-haspopup="menu" aria-controls="menu" aria-expanded="false">Open</button>' +
      '<div id="menu" role="menu" hidden><button role="menuitem">Item</button></div><button id="wait">Other</button>';
    const button = root.querySelector("#open"), panel = root.querySelector("#menu");
    button.onclick = () => {
      button.setAttribute("aria-expanded", "true"); panel.hidden = false; panel.firstChild.focus();
    };
    panel.onkeydown = event => {
      if (event.key === "Escape") {
        button.setAttribute("aria-expanded", "false");
        root.querySelector("#wait").focus(); panel.hidden = true;
        setTimeout(() => button.focus(), 140);
      }
    };
  </script>`;
  const r = await verify(document, "#host >>> #open");
  expect(r.partial).toBe(false);
  expect(r.violations.filter(v => v.code === "FOCUS_NOT_RESTORED")).toEqual([]);
  expect(r.summary.maxFocusReturnMs).toBeGreaterThanOrEqual(130);
});

async function checkPendingEscape(pending: string) {
  let html = menu.replace('data-return="account"', 'data-return="files"');
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    if (new URL(req.url).pathname === "/slow") {
      await Bun.sleep(850);
      return new Response("ok");
    }
    return new Response(html, { headers: { "content-type": "text/html" } });
  } });
  const check = () => engine.verify({
    url: server.url.origin, targetSelector: "#account", viewports: ["1280x800"], timeoutBudgetMs: 3000,
  });
  try {
    const broken = await check();
    const id = broken.violations.find(v => v.code === "FOCUS_NOT_RESTORED")?.id;
    if (!id) throw new Error("Expected a focus violation in the baseline");
    html = pending;
    const partial = await check();
    expect(partial.partialReasons).toContain("focus-return-timeout");
    expect(partial.violations.filter(v => v.code === "FOCUS_NOT_RESTORED")).toEqual([]);
    expect(partial.delta).toBeUndefined();
    html = menu;
    expect((await check()).delta).toEqual({ fixed: [id], remaining: [], newlyIntroduced: [] });
  } finally {
    server.stop(true);
  }
}

test("a pending Escape callback cannot erase a complete widget delta baseline", () =>
  checkPendingEscape(delayed(800)));

test("a timer scheduled by a pending Escape timer survives the close observation", () =>
  checkPendingEscape(menu.replace(focus, `setTimeout(() => setTimeout(() => { ${focus} }, 750), 50);`)));

test("a chained Escape timer keeps its origin across a microtask", () =>
  checkPendingEscape(menu.replace(focus, `setTimeout(async () => {
    await Promise.resolve();
    setTimeout(() => setTimeout(() => { ${focus} }, 750), 20);
  }, 160);`)));

test("a request started by a pending Escape timer keeps focus restoration inconclusive", () =>
  checkPendingEscape(menu.replace(focus, `setTimeout(() => fetch("/slow").then(() => { ${focus} }), 160);`)));

test("cancelled descendants and unrelated timers cannot hide a real focus failure", async () => {
  const r = await verify(menu.replace(focus, `
    const sibling = setInterval(() => {
      clearInterval(sibling);
      setTimeout(() => {}, 900);
    }, 180);
    setTimeout(() => {
      const cancelled = setTimeout(() => { ${focus} }, 750);
      clearTimeout(cancelled);
      document.getElementById("files").focus();
    }, 250);
  `), "#account");
  expect(r.partial).toBe(false);
  expect(r.violations.filter(v => v.code === "FOCUS_NOT_RESTORED")).toHaveLength(1);
});

test("removing a menu item cannot prove that arrow navigation was repaired", async () => {
  let html = menu.replace('event.key === "ArrowDown" || event.key === "ArrowUp"', 'false');
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () =>
    new Response(html, { headers: { "content-type": "text/html" } }) });
  const check = () => engine.verify({ url: server.url.origin, targetSelector: "#account", viewports: ["800x600"] });
  try {
    const broken = await check();
    const id = broken.violations.find(v => v.code === "KEYBOARD_NAV_BROKEN")!.id;
    html = menu.replace('<button role="menuitem">Settings</button>', "");
    const skipped = await check();
    expect(skipped.delta).toBeUndefined();
    expect(skipped.partialReasons).toContain("overlay-recheck-incomplete");
    html = menu;
    expect((await check()).delta).toEqual({ fixed: [id], remaining: [], newlyIntroduced: [] });
  } finally {
    server.stop(true);
  }
}, 15_000);

test("a staged exit can finish within the Escape deadline without a CSS animation", async () => {
  // A framework may return focus now, stage exit styles, then remove the list
  // a few paints later even when no transition is defined for those styles.
  const leaving = (finish: string) => menu.replace("menu.hidden = true;", `
    menu.setAttribute("data-leave", "");
    menu.setAttribute("data-transition", "");
    requestAnimationFrame(() => requestAnimationFrame(() => {
      menu.setAttribute("data-closed", "");
      requestAnimationFrame(() => { ${finish} });
    }));`);
  for (const [finish, expected] of [
    ["menu.hidden = true;", []],
    ["", ["ESCAPE_NOT_CLOSED"]],
    ["setTimeout(() => { menu.hidden = true; }, 220);", ["ESCAPE_NOT_CLOSED"]],
  ] as const) {
    // Escape during the opening phase can leave data-enter in place until unmount.
    const html = leaving(finish);
    const report = await verify(html, "#account", 5000);
    const interrupted = await verify(html.replace("data-leave", "data-enter"), "#account", 5000);
    expect(interrupted.partial).toBe(false);
    expect(interrupted.violations.map(v => v.code)).toEqual([...expected]);
    expect(report.partial).toBe(false);
    expect(report.violations.map(v => v.code)).toEqual([...expected]);
  }
}, 20_000);

test("switching screens starts an independent menu baseline and keeps each failed action", async () => {
  const broken = menu.replace('event.key === "ArrowDown" || event.key === "ArrowUp"', 'false');
  let html = broken;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () =>
    new Response(html, { headers: { "content-type": "text/html" } }) });
  const opts = { url: server.url.origin + "/#/account", targetSelector: "#account", viewports: ["800x600"] };
  const check = (options = opts) => engine.verify({ ...options, timeoutBudgetMs: 5000 });
  try {
    const id = (await check()).violations.find(v => v.code === "KEYBOARD_NAV_BROKEN")!.id;
    for (const changed of [
      { ...opts, viewports: ["375x812"] },
      { ...opts, url: server.url.origin + "/#/help" },
    ]) {
      html = menu.replace('<button role="menuitem">Settings</button>', "");
      const first = await check(changed);
      expect(first.partial).toBe(false);
      expect(first.delta).toBeUndefined();
      expect((await check(changed)).delta).toEqual({ fixed: [], remaining: [], newlyIntroduced: [] });
      const skipped = await check();
      expect(skipped.partialReasons).toContain("overlay-recheck-incomplete");
      expect(skipped.delta).toBeUndefined();
      html = broken;
      expect((await check()).delta).toEqual({ fixed: [], remaining: [id], newlyIntroduced: [] });
    }
    const saved = engine.getCachedViolationIds(opts.url, opts.targetSelector);
    html = menu;
    expect((await check()).delta).toEqual({ fixed: [id], remaining: [], newlyIntroduced: [] });
    engine.restoreCachedViolationIds(opts.url, saved, opts.targetSelector);
    expect((await check({ ...opts, viewports: ["375x812"] })).delta).toEqual({
      fixed: [], remaining: [], newlyIntroduced: [],
    });
    expect((await check()).delta).toEqual({ fixed: [id], remaining: [], newlyIntroduced: [] });
  } finally {
    server.stop(true);
  }
}, 35_000);
