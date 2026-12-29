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

const modalFocusTrapCss = "body{margin:24px;font-family:system-ui,sans-serif;background:#fff;color:#111}button{min-width:64px;min-height:48px;padding:8px 12px;background:#fff;color:#111;border:1px solid #111}button:focus,button:focus-visible{outline:3px solid #005fcc;outline-offset:2px}dialog,#panel{background:#fff;color:#111;border:1px solid #111;padding:20px}dialog::backdrop{background:rgba(0,0,0,.2)}#panel{position:fixed;inset:80px auto auto 80px}[hidden]{display:none!important}";

function nativeDialogFixture(buttons: 1 | 2, bodyAttr = "") {
  const second = buttons === 2 ? '<button id="inside2" type="button">Close</button>' : "";
  const closeButton = buttons === 2 ? "inside2" : "inside1";
  const bodyTag = bodyAttr ? `<body ${bodyAttr}>` : "<body>";
  return `<!doctype html><html lang="en"><head><title>Native modal</title><style>${modalFocusTrapCss}</style></head>${bodyTag}<main>
    <button id="before" type="button">Before</button>
    <button id="btnOpen" type="button" aria-haspopup="dialog" aria-controls="dlg" aria-expanded="false">Open</button>
    <button id="after" type="button">After</button>
    <dialog id="dlg" aria-labelledby="dlg-title"><h2 id="dlg-title">Settings</h2><button id="inside1" type="button">${buttons === 1 ? "Close" : "One"}</button>${second}</dialog>
    <script>
      const opener = document.getElementById('btnOpen'), dlg = document.getElementById('dlg'), first = document.getElementById('inside1');
      opener.addEventListener('click', () => { dlg.showModal(); opener.setAttribute('aria-expanded', 'true'); first.focus(); });
      document.getElementById('${closeButton}').addEventListener('click', () => dlg.close());
      dlg.addEventListener('close', () => { opener.setAttribute('aria-expanded', 'false'); opener.focus(); });
    </script></main></body></html>`;
}

function inertModalFixture() {
  return `<!doctype html><html lang="en"><head><title>Inert modal</title><style>${modalFocusTrapCss}</style></head><body><main>
    <button id="before" type="button">Before</button>
    <button id="btnOpen" type="button" aria-haspopup="dialog" aria-controls="panel" aria-expanded="false">Open</button>
    <button id="after" type="button">After</button>
    <div id="panel" role="dialog" aria-modal="true" aria-labelledby="panel-title" hidden><h2 id="panel-title">Settings</h2><button id="inside1" type="button">One</button><button id="inside2" type="button">Close</button></div>
    <script>
      const before = document.getElementById('before'), opener = document.getElementById('btnOpen'), after = document.getElementById('after');
      const panel = document.getElementById('panel'), first = document.getElementById('inside1');
      const outside = [before, opener, after];
      opener.addEventListener('click', () => {
        panel.hidden = false; opener.setAttribute('aria-expanded', 'true');
        for (const el of outside) el.setAttribute('inert', '');
        first.focus();
      });
      document.getElementById('inside2').addEventListener('click', closePanel);
      document.addEventListener('keydown', event => { if (event.key === 'Escape' && !panel.hidden) closePanel(); });
      function closePanel() {
        panel.hidden = true; opener.setAttribute('aria-expanded', 'false');
        for (const el of outside) el.removeAttribute('inert');
        opener.focus();
      }
    </script></main></body></html>`;
}

function brokenModalFixture(fault: "backward" | "forward") {
  return `<!doctype html><html lang="en"><head><title>Broken modal</title><style>${modalFocusTrapCss}</style></head><body><main>
    <button id="before" type="button">Before</button>
    <button id="btnOpen" type="button" aria-haspopup="dialog" aria-controls="panel" aria-expanded="false">Open</button>
    <button id="after" type="button">After</button>
    <div id="panel" role="dialog" aria-modal="true" aria-labelledby="panel-title" hidden><h2 id="panel-title">Settings</h2><button id="inside1" type="button">One</button><button id="inside2" type="button">Close</button></div>
    <script>
      const opener = document.getElementById('btnOpen'), panel = document.getElementById('panel');
      const first = document.getElementById('inside1'), last = document.getElementById('inside2');
      opener.addEventListener('click', () => { panel.hidden = false; opener.setAttribute('aria-expanded', 'true'); first.focus(); });
      last.addEventListener('click', closePanel);
      document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !panel.hidden) closePanel();
        if (event.key !== 'Tab' || panel.hidden) return;
        const backward = event.shiftKey;
        if (${fault === "backward"} && backward) return;
        if (${fault === "forward"} && !backward) return;
        const boundary = backward ? first : last;
        if (document.activeElement === boundary) { event.preventDefault(); (backward ? last : first).focus(); }
      });
      function closePanel() { panel.hidden = true; opener.setAttribute('aria-expanded', 'false'); opener.focus(); }
    </script></main></body></html>`;
}

function editableBodyBounceModalFixture() {
  return `<!doctype html><html lang="en"><head><title>Editable body escape</title><style>${modalFocusTrapCss}</style></head><body contenteditable="true"><main>
    <button id="btnOpen" type="button" aria-haspopup="dialog" aria-controls="panel" aria-expanded="false">Open</button>
    <div id="panel" role="dialog" aria-modal="true" aria-labelledby="panel-title" hidden><h2 id="panel-title">Settings</h2><button id="inside1" type="button">Close</button></div>
    <script>
      const opener = document.getElementById('btnOpen'), panel = document.getElementById('panel'), first = document.getElementById('inside1');
      opener.addEventListener('click', () => { panel.hidden = false; opener.setAttribute('aria-expanded', 'true'); first.focus(); });
      first.addEventListener('click', closePanel);
      document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !panel.hidden) { closePanel(); return; }
        if (event.key !== 'Tab' || panel.hidden) return;
        event.preventDefault();
        (document.activeElement === first ? document.body : first).focus();
      });
      function closePanel() { panel.hidden = true; opener.setAttribute('aria-expanded', 'false'); opener.focus(); }
    </script></main></body></html>`;
}

for (const browser of engines) {
  const runsViewportsSequentially = (browser === "webkit" || browser === "firefox") && process.platform === "darwin";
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
        // macOS WebKit and Firefox serialize viewport probes to keep AppKit focus and pointer hit-tests deterministic.
        timeoutBudgetMs: runsViewportsSequentially ? 50_000 : 15_000,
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
  }, runsViewportsSequentially ? 90_000 : 45_000);

  test.skipIf(browser !== "chromium" && process.env.CI_ALL_ENGINES !== "1" && !existsSync(playwright[browser].executablePath()))(
    `${browser} checks arrow navigation in checkbox and radio menus`, async () => {
      let broken = true;
      const engine = new KikuOracleEngine({ browser });
      const menu = (id: string, role: string, orientation = "vertical") => `
        <button class="${id}" aria-haspopup="menu" aria-controls="${id}" aria-expanded="false">${id}</button>
        <div id="${id}" role="menu" aria-orientation="${orientation}" hidden>
          <button role="${role}" tabindex="-1" aria-checked="${id !== "radios"}">First</button>
          <button role="${role}" tabindex="-1" aria-checked="${id === "radios"}" ${id === "single" ? "disabled" : ""}>Last</button>
          ${id === "single" ? `
            <button role="menuitemcheckbox" tabindex="-1" aria-checked="false" aria-disabled="true">Unavailable</button>
            <div inert><button role="menuitemcheckbox" tabindex="-1" aria-checked="false">Inactive</button></div>
            <div aria-hidden="true"><button role="menuitemcheckbox" tabindex="-1" aria-checked="false">Hidden</button></div>
            <div role="menu"><button role="menuitem" tabindex="-1">Nested</button></div>` : ""}
        </div>`;
      const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(`
        <!doctype html><style>
          button { min-width: 90px; min-height: 48px }
          [aria-orientation="vertical"] button { display: block }
        </style>
        ${menu("checks", "menuitemcheckbox")}
        ${menu("radios", "menuitemradio")}
        ${menu("single", "menuitemcheckbox")}
        ${menu("horizontal", "menuitemradio", "horizontal")}
        <script>
          for (const panel of document.querySelectorAll('[role="menu"][id]')) {
            const trigger = panel.previousElementSibling;
            const [first, last] = panel.children;
            trigger.onclick = () => {
              for (const other of document.querySelectorAll('[role="menu"][id]')) {
                if (other === panel) continue;
                other.hidden = true;
                other.previousElementSibling.setAttribute('aria-expanded', 'false');
              }
              panel.hidden = false;
              trigger.setAttribute('aria-expanded', 'true');
              (panel.id === 'radios' ? last : first).focus();
            };
            panel.onkeydown = e => {
              if (e.key === 'Escape') {
                panel.hidden = true;
                trigger.setAttribute('aria-expanded', 'false');
                trigger.focus();
              } else if (panel.id === 'horizontal') {
                if (e.key === 'ArrowRight') last.focus();
                if (e.key === 'ArrowLeft') first.focus();
              } else if (!${broken}) {
                if (e.key === 'ArrowDown') last.focus();
                if (e.key === 'ArrowUp') first.focus();
              }
            };
          }
        </script>`, { headers: { "Content-Type": "text/html" } }) });
      try {
        const verify = () => engine.verify({ url: server.url.href, viewports: ["1280x800"], timeoutBudgetMs: 10_000 });
        const before = await verify();
        expect(before.partial).toBe(false);
        // The initial page and each of the four independently sampled triggers.
        expect(before.summary.statesExplored).toBe(5);
        expect(before.violations.map(v => [v.code, v.target.selector]).sort()).toEqual([
          ["KEYBOARD_NAV_BROKEN", "#checks"], ["KEYBOARD_NAV_BROKEN", "#radios"],
        ]);
        broken = false;
        const after = await verify();
        expect(after.partial).toBe(false);
        expect(after.summary.statesExplored).toBe(5);
        expect(after.violations).toEqual([]);
        expect(after.delta?.fixed.slice().sort()).toEqual(before.violations.map(v => v.id).sort());
      } finally {
        await engine.close();
        await server.stop(true);
      }
    }, 30_000);
}

for (const browser of engines) {
  test(`${browser}: native and inert modal dialogs do not escape through browser chrome`, async () => {
    if (!existsSync(playwright[browser].executablePath())) {
      if (process.env.CI_ALL_ENGINES === "1") throw new Error(`${browser} executable missing under CI_ALL_ENGINES=1`);
      return;
    }
    const engine = new KikuOracleEngine({ browser });
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        const html = path === "/native-1" ? nativeDialogFixture(1)
          : path === "/native-2" ? nativeDialogFixture(2)
            : path === "/native-tabindex-neg1" ? nativeDialogFixture(2, 'tabindex="-1"')
              : path === "/native-tabindex-0" ? nativeDialogFixture(2, 'tabindex="0"')
                : path === "/native-contenteditable" ? nativeDialogFixture(2, 'contenteditable="true"')
                  : inertModalFixture();
        return new Response(html, { headers: { "content-type": "text/html" } });
      },
    });
    try {
      for (const path of ["/native-1", "/native-2", "/native-tabindex-neg1", "/native-tabindex-0", "/native-contenteditable", "/inert"]) {
        const report = await engine.verify({ url: server.url.origin + path, browser, viewports: ["1280x800"], timeoutBudgetMs: 12_000 });
        const detail = JSON.stringify({ browser, path, partial: report.partialReasons, violations: report.violations });
        expect(report.partial, detail).toBe(false);
        expect(report.violations.filter(v => v.code === "FOCUS_TRAP_ESCAPE"), detail).toEqual([]);
        expect(report.violations, detail).toEqual([]);
      }
    } finally {
      await engine.close();
      server.stop(true);
    }
  }, 45_000);

  test(`${browser}: a non-trapped modal still reports backward and forward escapes`, async () => {
    if (!existsSync(playwright[browser].executablePath())) {
      if (process.env.CI_ALL_ENGINES === "1") throw new Error(`${browser} executable missing under CI_ALL_ENGINES=1`);
      return;
    }
    const engine = new KikuOracleEngine({ browser });
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        const html = path === "/editable-body" ? editableBodyBounceModalFixture()
          : brokenModalFixture(path === "/backward" ? "backward" : "forward");
        return new Response(html, { headers: { "content-type": "text/html" } });
      },
    });
    try {
      for (const [path, direction] of [["/backward", "backward"], ["/forward", "forward"], ["/editable-body", "backward"]] as const) {
        const report = await engine.verify({ url: `${server.url.origin}${path}`, browser, viewports: ["1280x800"], timeoutBudgetMs: 12_000 });
        const escapes = report.violations.filter(v => v.code === "FOCUS_TRAP_ESCAPE");
        const detail = JSON.stringify({ browser, path, direction, partial: report.partialReasons, violations: report.violations });
        expect(report.partial, detail).toBe(false);
        expect(escapes, detail).toHaveLength(1);
        expect(escapes[0]?.measured.direction, detail).toBe(direction);
      }
    } finally {
      await engine.close();
      server.stop(true);
    }
  }, 45_000);
}

test("Escape observation waits for trusted delivery and cleanup never reopens a closed overlay", async () => {
  const engine = new KikuOracleEngine({ browser: "chromium" });
  let lateTriggerClicks = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/trigger-click") { lateTriggerClicks++; return new Response(null, { status: 204 }); }
    const late = path === "/late-close";
    return new Response(`<!doctype html><html lang="en"><title>Escape delivery</title>
      <button id="trigger" type="button" aria-haspopup="dialog" aria-controls="panel" aria-expanded="false" style="min-height:48px">Open overlay</button>
      <div id="panel" role="dialog" aria-label="Overlay" aria-modal="true" hidden style="position:fixed;inset:120px auto auto 40px;background:#fff;padding:20px">
        <button id="inside" type="button" style="min-height:48px">Continue</button>
      </div><script>
        const trigger = document.querySelector('#trigger');
        const panel = document.querySelector('#panel');
        const close = () => { panel.hidden = true; trigger.setAttribute('aria-expanded', 'false'); trigger.focus(); };
        trigger.onclick = () => {
          ${late ? "void fetch('/trigger-click');" : ""}
          panel.hidden = false; trigger.setAttribute('aria-expanded', 'true'); panel.firstElementChild.focus();
        };
        addEventListener('keydown', event => {
          if (event.key !== 'Escape' || panel.hidden) return;
          ${late ? "setTimeout(close, 215);" : "close();"}
        });
      </script></html>`, { headers: { "content-type": "text/html" } });
  } });
  try {
    const browser = await engine.ensureBrowser<playwright.Browser>();
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async options => {
      const context = await newContext(options);
      context.on("page", page => {
        const press = page.keyboard.press.bind(page.keyboard);
        page.keyboard.press = async (key, options) => {
          if (key !== "Escape") return press(key, options);
          const path = new URL(page.url()).pathname;
          if (path === "/early-ack") {
            setTimeout(() => { void press(key, options).catch(() => {}); }, 45);
            return;
          }
          if (path === "/not-delivered") return;
          await press(key, options);
          await Bun.sleep(290);
        };
      });
      return context;
    };
    const verify = (path: string) => engine.verify({ url: new URL(path, server.url).href, viewports: ["1280x800"], timeoutBudgetMs: 10_000 });
    const late = await verify("/late-close");
    const early = await verify("/early-ack");
    const lost = await verify("/not-delivered");
    expect({
      late: { partial: late.partial, found: late.violations.some(v => v.code === "ESCAPE_NOT_CLOSED"), clicks: lateTriggerClicks },
      early: { partial: early.partial, found: early.violations.some(v => v.code === "ESCAPE_NOT_CLOSED") },
      lost: { reason: lost.partialReasons, found: lost.violations.some(v => v.code === "ESCAPE_NOT_CLOSED") },
    }).toEqual({
      late: { partial: false, found: true, clicks: 1 },
      early: { partial: false, found: false },
      lost: { reason: ["escape-key-not-delivered"], found: false },
    });
  } finally {
    await engine.close();
    server.stop(true);
  }
}, 15_000);

test("Firefox recovers a timed-out overlay click only when delivery permits it", async () => {
  if (!existsSync(playwright.firefox.executablePath())) {
    if (process.env.CI_ALL_ENGINES === "1") throw new Error("Firefox executable missing under CI_ALL_ENGINES=1");
    return;
  }
  const engine = new KikuOracleEngine({ browser: "firefox" });
  const markup = inputTriggerBrokenModalMarkup.replace('</body>', `<script>
    window.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      document.getElementById('dlg').classList.remove('open');
      document.getElementById('picker').focus();
    });
  </script></body>`);
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(markup, { headers: { "content-type": "text/html" } }) });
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
              const path = new URL(page.url()).pathname;
              const n = (attempts.get(path) ?? 0) + 1;
              attempts.set(path, n);
              if (n > 1) return click(options);
              if (path === "/click-delivered") await click(options);
              if (path === "/pointer-delivered") await target.dispatchEvent("mousedown", { button: 0 });
              throw Object.assign(new Error("Controlled driver timeout"), { name: "TimeoutError" });
            };
            return target;
          };
          return locator;
        };
      });
      return context;
    };
    for (const [path, count, expectedReason] of [
      ["/no-delivery", 2, null],
      ["/click-delivered", 1, null],
      ["/pointer-delivered", 1, "trigger-click-failed"],
    ] as const) {
      const report = await engine.verify({ url: new URL(path, server.url).href, viewports: ["1280x800"], timeoutBudgetMs: 10_000 });
      expect({ attempts: attempts.get(path), reason: report.partialReasons?.[0] ?? null }, path)
        .toEqual({ attempts: count, reason: expectedReason });
      if (!expectedReason) expect(report.summary.statesExplored, path).toBeGreaterThan(1);
    }
  } finally {
    await engine.close();
    server.stop(true);
  }
}, 15_000);

test("macOS WebKit recovers an overlay click when only mousedown was delivered", async () => {
  if (process.platform !== "darwin") return;
  if (!existsSync(playwright.webkit.executablePath())) {
    if (process.env.CI_ALL_ENGINES === "1") throw new Error("WebKit executable missing on macOS under CI_ALL_ENGINES=1");
    return;
  }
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
  if (process.env.CI_ALL_ENGINES === "1" || existsSync(playwright.webkit.executablePath())) targetBrowsers.push("webkit");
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

test("Phase 2d scrolls tooltip trigger into view before focus/hover on tall scrolled pages while still catching genuine viewport clipping", async () => {
  const tallTooltipHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Tall Tooltip</title><style>
    * { box-sizing: border-box; }
    body { margin: 0; padding: 48px 24px 64px; font-family: system-ui, sans-serif; background: #fff; color: #111; }
    button { min-width: 120px; min-height: 48px; padding: 10px 14px; background: #111; color: #fff; border: 1px solid #111; border-radius: 6px; font-size: 15px; }
    button:focus, button:focus-visible { outline: 3px solid #005fcc; outline-offset: 2px; }
    .tip-wrap { position: relative; display: inline-block; margin-right: 24px; }
    .css-tip { display: none; position: absolute; top: calc(100% + 6px); left: 0; width: 220px; padding: 8px 10px; background: #111; color: #fff; border-radius: 6px; pointer-events: none; z-index: 20; }
    .tip-wrap:hover .css-tip, .tip-wrap:focus-within .css-tip { display: block; }
    .js-tip { position: fixed; width: 220px; padding: 8px 10px; background: #111; color: #fff; border-radius: 6px; pointer-events: none; z-index: 30; }
    .spacer { height: 14500px; }
    details { padding: 12px; background: #f4f4f5; color: #111; border: 1px solid #111; border-radius: 6px; }
    summary { min-height: 48px; display: flex; align-items: center; cursor: pointer; font-weight: 600; }
    summary:focus, summary:focus-visible { outline: 3px solid #005fcc; outline-offset: 2px; }
    [hidden] { display: none !important; }
  </style></head><body><main>
    <div class="tip-wrap">
      <button id="top-js-tip-btn" type="button" aria-describedby="top-js-tip">JS Hint</button>
      <span id="top-js-tip" class="js-tip" role="tooltip" hidden>Safe JS tooltip below trigger</span>
    </div>
    <div class="tip-wrap" data-tooltip>
      <button id="top-css-tip-btn" type="button" aria-describedby="top-css-tip">CSS Hint</button>
      <span id="top-css-tip" class="css-tip" role="tooltip">Safe CSS tooltip below trigger</span>
    </div>
    <div class="spacer"></div>
    <details id="bottom-details"><summary>Toggle bottom</summary><p>Bottom content</p></details>
  </main><script>
    const jb = document.getElementById("top-js-tip-btn");
    const jt = document.getElementById("top-js-tip");
    const showJsTip = () => {
      if (!jt.hidden) return;
      const r = jb.getBoundingClientRect();
      jt.style.left = Math.round(r.left) + "px";
      jt.style.top = Math.round(r.bottom + 6) + "px";
      jt.hidden = false;
    };
    const hideJsTip = () => { jt.hidden = true; };
    jb.addEventListener("focus", showJsTip);
    jb.addEventListener("mouseenter", showJsTip);
    jb.addEventListener("blur", hideJsTip);
    jb.addEventListener("mouseleave", hideJsTip);
    window.addEventListener("keydown", (e) => { if (e.key === "Escape") hideJsTip(); });
  </script></body></html>`;

  const realTopClipHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Genuine Top Clip</title><style>
    * { box-sizing: border-box; }
    body { margin: 0; padding: 4px 24px 64px; font-family: system-ui, sans-serif; background: #fff; color: #111; }
    button { min-width: 120px; min-height: 48px; padding: 10px 14px; background: #111; color: #fff; border: 1px solid #111; font-size: 15px; }
    button:focus, button:focus-visible { outline: 3px solid #005fcc; outline-offset: 2px; }
    .tip-wrap { position: relative; display: inline-block; }
    .clipped-tip { display: none; position: absolute; bottom: calc(100% + 16px); left: 0; width: 220px; padding: 10px; background: #111; color: #fff; pointer-events: none; z-index: 20; }
    .tip-wrap:hover .clipped-tip, .tip-wrap:focus-within .clipped-tip { display: block; }
  </style></head><body><main>
    <div class="tip-wrap" data-tooltip>
      <button id="clipped-tip-btn" type="button" aria-describedby="clipped-tip">Clipped Hint</button>
      <span id="clipped-tip" class="clipped-tip" role="tooltip">Always clips above scrollY=0</span>
    </div>
  </main></body></html>`;

  const realFixedBottomClipHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fixed Bottom Clip</title><style>
    * { box-sizing: border-box; }
    body { margin: 0; padding: 24px; height: 2400px; font-family: system-ui, sans-serif; background: #fff; color: #111; }
    button { min-width: 120px; min-height: 48px; padding: 10px 14px; background: #111; color: #fff; border: 1px solid #111; font-size: 15px; }
    button:focus, button:focus-visible { outline: 3px solid #005fcc; outline-offset: 2px; }
    .dock { position: fixed; bottom: 0; left: 24px; }
    .tip-wrap { position: relative; display: inline-block; }
    .fixed-tip { display: none; position: absolute; top: calc(100% + 8px); left: 0; width: 220px; padding: 10px; background: #111; color: #fff; pointer-events: none; z-index: 20; }
    .tip-wrap:hover .fixed-tip, .tip-wrap:focus-within .fixed-tip { display: block; }
  </style></head><body><main><div class="dock"><div class="tip-wrap" data-tooltip>
    <button id="fixed-tip-btn" type="button" aria-describedby="fixed-tip">Fixed Dock Hint</button>
    <span id="fixed-tip" class="fixed-tip" role="tooltip">Always clips below fixed bottom dock</span>
  </div></div></main></body></html>`;

  const tallCssOnlyTooltipHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Tall CSS Tooltip</title><style>
    * { box-sizing: border-box; }
    body { margin: 0; padding: 48px 24px 64px; font-family: system-ui, sans-serif; background: #fff; color: #111; }
    button { min-width: 120px; min-height: 48px; padding: 10px 14px; background: #111; color: #fff; border: 1px solid #111; border-radius: 6px; font-size: 15px; }
    button:focus, button:focus-visible { outline: 3px solid #005fcc; outline-offset: 2px; }
    .tip-wrap { position: relative; display: inline-block; }
    .css-tip { display: none; position: absolute; top: calc(100% + 6px); left: 0; width: 220px; padding: 8px 10px; background: #111; color: #fff; border-radius: 6px; pointer-events: none; z-index: 20; }
    .tip-wrap:hover .css-tip, .tip-wrap:focus-within .css-tip { display: block; }
    .spacer { height: 14500px; }
    details { padding: 12px; background: #f4f4f5; color: #111; border: 1px solid #111; border-radius: 6px; }
    summary { min-height: 48px; display: flex; align-items: center; cursor: pointer; font-weight: 600; }
    summary:focus, summary:focus-visible { outline: 3px solid #005fcc; outline-offset: 2px; }
  </style></head><body><main>
    <div class="tip-wrap" data-tooltip>
      <button id="top-css-tip-btn" type="button" aria-describedby="top-css-tip">CSS Hint</button>
      <span id="top-css-tip" class="css-tip" role="tooltip">Safe CSS tooltip below trigger</span>
    </div>
    <div class="spacer"></div>
    <details id="bottom-details"><summary>Toggle bottom</summary><p>Bottom content</p></details>
  </main></body></html>`;

  const makeBottomEdgeClipHtml = (spacerPx: number) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Bottom Edge Clip</title><style>
    * { box-sizing: border-box; }
    body { margin: 0; padding: 0 24px; height: 900px; font-family: system-ui, sans-serif; background: #fff; color: #111; }
    .spacer { height: ${spacerPx}px; }
    button { min-width: 120px; min-height: 48px; padding: 10px 14px; background: #111; color: #fff; border: 1px solid #111; font-size: 15px; }
    button:focus, button:focus-visible { outline: 3px solid #005fcc; outline-offset: 2px; }
    .tip-wrap { position: relative; display: inline-block; }
    .edge-tip { display: none; position: absolute; top: calc(100% + 6px); left: 0; width: 220px; height: 34px; padding: 6px 10px; background: #111; color: #fff; pointer-events: none; z-index: 20; }
    .tip-wrap:hover .edge-tip, .tip-wrap:focus-within .edge-tip { display: block; }
  </style></head><body><main><div class="spacer"></div><div class="tip-wrap" data-tooltip>
    <button id="bottom-edge-btn" type="button" aria-describedby="bottom-edge-tip">Edge Hint</button>
    <span id="bottom-edge-tip" class="edge-tip" role="tooltip">Overflows bottom edge</span>
  </div></main></body></html>`;

  const fixedScrollableDrawerHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fixed Scrollable Drawer</title><style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, sans-serif; background: #fff; color: #111; }
    .drawer { position: fixed; top: 120px; left: 24px; width: 320px; height: 180px; overflow: auto; padding: 12px; border: 1px solid #111; background: #fff; }
    button { min-width: 120px; min-height: 48px; padding: 10px 14px; background: #111; color: #fff; border: 1px solid #111; font-size: 15px; }
    button:focus, button:focus-visible { outline: 3px solid #005fcc; outline-offset: 2px; }
    .tip-wrap { position: relative; display: inline-block; }
    .drawer-tip { display: none; position: fixed; width: 220px; padding: 8px 10px; background: #111; color: #fff; pointer-events: none; z-index: 30; }
    .drawer-spacer { height: 1400px; }
    details { padding: 8px; background: #f4f4f5; color: #111; border: 1px solid #111; }
    summary { min-height: 48px; display: flex; align-items: center; cursor: pointer; }
    summary:focus, summary:focus-visible { outline: 3px solid #005fcc; outline-offset: 2px; }
    [hidden] { display: none !important; }
  </style></head><body><main><div id="drawer" class="drawer">
    <div class="tip-wrap">
      <button id="drawer-tip-btn" type="button" aria-describedby="drawer-tip">Drawer Hint</button>
      <span id="drawer-tip" class="drawer-tip" role="tooltip" hidden>Safe fixed-drawer tooltip</span>
    </div>
    <div class="drawer-spacer"></div>
    <details id="drawer-details"><summary>Bottom drawer toggle</summary><p>Drawer content</p></details>
  </div></main><script>
    const db = document.getElementById("drawer-tip-btn");
    const dt = document.getElementById("drawer-tip");
    const show = () => {
      if (!dt.hidden) return;
      const r = db.getBoundingClientRect();
      dt.style.left = Math.round(r.left) + "px";
      dt.style.top = Math.round(r.bottom + 6) + "px";
      dt.style.display = "block";
      dt.hidden = false;
    };
    const hide = () => { dt.hidden = true; dt.style.display = "none"; };
    db.addEventListener("focus", show);
    db.addEventListener("mouseenter", show);
    db.addEventListener("blur", hide);
    db.addEventListener("mouseleave", hide);
    window.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });
  </script></body></html>`;

  // 16 decoy buttons consume Phase 0b's 15-Tab focus scan so the fixed drawers below stay at
  // their exact initial scrollTop (50 / 90) until Phase 2d runs.
  const decoyTabsHtml = Array.from(
    { length: 16 },
    (_, i) => `<button type="button" class="decoy">Item ${i + 1}</button>`
  ).join("");

  // Thick-bordered fixed drawer (border: 30px -> client box y=150..270): trigger scrolled to y=100..148
  // intersects only the top border (120..150), NOT the visible client box; must pre-scroll before focus.
  const borderedFixedDrawerHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Bordered Fixed Drawer</title><style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, sans-serif; background: #fff; color: #111; }
    .decoys { display: flex; flex-wrap: wrap; gap: 4px; padding: 8px; max-width: 1200px; }
    .decoy { min-width: 56px; min-height: 44px; padding: 6px 8px; background: #111; color: #fff; border: 1px solid #111; font-size: 13px; }
    .drawer { position: fixed; top: 120px; left: 24px; width: 320px; height: 180px; overflow: auto; border: 30px solid #111; background: #fff; z-index: 5; }
    .drawer button { display: block; min-width: 120px; height: 48px; padding: 10px 14px; background: #111; color: #fff; border: 1px solid #111; font-size: 15px; }
    button:focus, button:focus-visible { outline: 3px solid #005fcc; outline-offset: 2px; }
    .drawer-tip { display: none; position: fixed; width: 220px; padding: 8px 10px; background: #111; color: #fff; pointer-events: none; z-index: 30; }
    .drawer-spacer { height: 600px; }
    [hidden] { display: none !important; }
  </style></head><body><main><div class="decoys">${decoyTabsHtml}</div><div id="bordered-drawer" class="drawer">
    <button id="bordered-tip-btn" type="button" aria-describedby="bordered-tip">Bordered Hint</button>
    <span id="bordered-tip" class="drawer-tip" role="tooltip" hidden>Positioned relative to scrolled-in trigger</span>
    <div class="drawer-spacer"></div>
  </div></main><script>
    const drawer = document.getElementById("bordered-drawer");
    drawer.scrollTop = 50;
    const db = document.getElementById("bordered-tip-btn");
    const dt = document.getElementById("bordered-tip");
    const show = () => {
      if (!dt.hidden) return;
      const r = db.getBoundingClientRect();
      dt.style.left = Math.round(r.left) + "px";
      dt.style.top = Math.round(r.top - 110) + "px";
      dt.style.display = "block";
      dt.hidden = false;
    };
    const hide = () => { dt.hidden = true; dt.style.display = "none"; };
    db.addEventListener("focus", show);
    db.addEventListener("mouseenter", show);
    db.addEventListener("blur", hide);
    db.addEventListener("mouseleave", hide);
    window.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });
  </script></body></html>`;

  // Partially-visible trigger inside a fixed scrollable drawer (20px visible at scrollTop=90):
  // pre-scroll does not run, hover() scrolls the drawer from 90 -> ~118, and finally must restore scrollTop=90.
  const partialDrawerRestoreHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Partial Drawer Restore</title><style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, sans-serif; background: #fff; color: #111; }
    .decoys { display: flex; flex-wrap: wrap; gap: 4px; padding: 8px; max-width: 1200px; }
    .decoy { min-width: 56px; min-height: 44px; padding: 6px 8px; background: #111; color: #fff; border: 1px solid #111; font-size: 13px; }
    .drawer { position: fixed; top: 120px; left: 24px; width: 320px; height: 180px; overflow: auto; border: 1px solid #111; background: #fff; z-index: 5; }
    .top-spacer { height: 248px; }
    .bottom-spacer { height: 400px; }
    .drawer button { display: block; min-width: 120px; height: 48px; padding: 10px 14px; background: #111; color: #fff; border: 1px solid #111; font-size: 15px; }
    button:focus, button:focus-visible { outline: 3px solid #005fcc; outline-offset: 2px; }
    .drawer-tip { display: none; position: fixed; width: 220px; padding: 8px 10px; background: #111; color: #fff; pointer-events: none; z-index: 30; }
    [hidden] { display: none !important; }
  </style></head><body><main><div class="decoys">${decoyTabsHtml}</div><div id="partial-drawer" class="drawer">
    <div class="top-spacer"></div>
    <button id="partial-tip-btn" type="button" aria-describedby="partial-tip">Partial Hint</button>
    <span id="partial-tip" class="drawer-tip" role="tooltip" hidden>Partial drawer tooltip</span>
    <div class="bottom-spacer"></div>
  </div></main><script>
    const drawer = document.getElementById("partial-drawer");
    drawer.scrollTop = 90;
    window.__maxDrawerScrollTop = drawer.scrollTop;
    drawer.addEventListener("scroll", () => {
      if (drawer.scrollTop > window.__maxDrawerScrollTop) window.__maxDrawerScrollTop = drawer.scrollTop;
    });
    const db = document.getElementById("partial-tip-btn");
    const dt = document.getElementById("partial-tip");
    const show = () => {
      if (!dt.hidden) return;
      const r = db.getBoundingClientRect();
      dt.style.left = Math.round(r.left) + "px";
      dt.style.top = Math.round(r.top - 48) + "px";
      dt.style.display = "block";
      dt.hidden = false;
    };
    const hide = () => { dt.hidden = true; dt.style.display = "none"; };
    db.addEventListener("focus", show);
    db.addEventListener("mouseenter", show);
    db.addEventListener("blur", hide);
    db.addEventListener("mouseleave", hide);
    window.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });
  </script></body></html>`;

  // Scaled fixed drawer (transform: scaleY(2) -> border box y=500..780, client box y=502..778):
  // trigger sits at y=748..844 (partially visible inside the scaled client box) so Phase 2d must
  // NOT pre-scroll and must still catch genuine downward VIEWPORT_CLIPPING (positioned from button rect).
  const scaledFixedDrawerHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Scaled Fixed Drawer</title><style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, sans-serif; background: #fff; color: #111; }
    .decoys { display: flex; flex-wrap: wrap; gap: 4px; padding: 8px; max-width: 1200px; }
    .decoy { min-width: 56px; min-height: 44px; padding: 6px 8px; background: #111; color: #fff; border: 1px solid #111; font-size: 13px; }
    .drawer { position: fixed; top: 500px; left: 24px; width: 320px; height: 140px; overflow: auto; border: 1px solid #111; background: #fff; transform: scaleY(2); transform-origin: top left; z-index: 5; }
    .top-spacer { height: 213px; }
    .bottom-spacer { height: 400px; }
    .drawer button { display: block; min-width: 120px; height: 48px; padding: 10px 14px; background: #111; color: #fff; border: 1px solid #111; font-size: 15px; }
    button:focus, button:focus-visible { outline: 3px solid #005fcc; outline-offset: 2px; }
    .edge-tip { display: none; position: fixed; width: 220px; height: 36px; padding: 8px 10px; background: #111; color: #fff; pointer-events: none; z-index: 30; }
    [hidden] { display: none !important; }
  </style></head><body><main><div class="decoys">${decoyTabsHtml}</div><div id="scaled-drawer" class="drawer">
    <div class="top-spacer"></div>
    <button id="scaled-tip-btn" type="button" aria-describedby="scaled-tip">Scaled Hint</button>
    <div class="bottom-spacer"></div>
  </div><span id="scaled-tip" class="edge-tip" role="tooltip" hidden>Overflows bottom edge</span></main><script>
    const drawer = document.getElementById("scaled-drawer");
    drawer.scrollTop = 90;
    const db = document.getElementById("scaled-tip-btn");
    const dt = document.getElementById("scaled-tip");
    const show = () => {
      if (!dt.hidden) return;
      const r = db.getBoundingClientRect();
      dt.style.left = Math.round(r.left) + "px";
      dt.style.top = Math.round(r.top + 44) + "px";
      dt.style.display = "block";
      dt.hidden = false;
    };
    const hide = () => { dt.hidden = true; dt.style.display = "none"; };
    db.addEventListener("focus", show);
    db.addEventListener("mouseenter", show);
    db.addEventListener("blur", hide);
    db.addEventListener("mouseleave", hide);
    window.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });
  </script></body></html>`;

  // Rotated bordered fixed drawer (rotate(1deg) + border-bottom: 60px -> client box ends ~706px,
  // trigger hidden behind bottom border at y~721px): must still pre-scroll cleanly with 0 false positives.
  const rotatedBorderedDrawerHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Rotated Bordered Drawer</title><style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, sans-serif; background: #fff; color: #111; }
    .decoys { display: flex; flex-wrap: wrap; gap: 4px; padding: 8px; max-width: 1200px; }
    .decoy { min-width: 56px; min-height: 44px; padding: 6px 8px; background: #111; color: #fff; border: 1px solid #111; font-size: 13px; }
    .drawer { position: fixed; top: 580px; left: 24px; width: 320px; height: 180px; overflow: auto; border: 1px solid #111; border-bottom-width: 60px; background: #fff; transform: rotate(1deg); z-index: 5; }
    .top-spacer { height: 230px; }
    .bottom-spacer { height: 400px; }
    .drawer button { display: block; min-width: 120px; height: 48px; padding: 10px 14px; background: #111; color: #fff; border: 1px solid #111; font-size: 15px; }
    button:focus, button:focus-visible { outline: 3px solid #005fcc; outline-offset: 2px; }
    .edge-tip { display: none; position: fixed; width: 220px; height: 36px; padding: 8px 10px; background: #111; color: #fff; pointer-events: none; z-index: 30; }
    [hidden] { display: none !important; }
  </style></head><body><main><div class="decoys">${decoyTabsHtml}</div><div id="rot-drawer" class="drawer">
    <div class="top-spacer"></div>
    <button id="rot-tip-btn" type="button" aria-describedby="rot-tip">Rotated Hint</button>
    <div class="bottom-spacer"></div>
  </div><span id="rot-tip" class="edge-tip" role="tooltip" hidden>Safe tooltip after pre-scroll</span></main><script>
    const drawer = document.getElementById("rot-drawer");
    drawer.scrollTop = 90;
    const db = document.getElementById("rot-tip-btn");
    const dt = document.getElementById("rot-tip");
    const show = () => {
      if (!dt.hidden) return;
      const r = db.getBoundingClientRect();
      dt.style.left = Math.round(r.left) + "px";
      dt.style.top = Math.round(r.bottom + 14) + "px";
      dt.style.display = "block";
      dt.hidden = false;
    };
    const hide = () => { dt.hidden = true; dt.style.display = "none"; };
    db.addEventListener("focus", show);
    db.addEventListener("mouseenter", show);
    db.addEventListener("blur", hide);
    db.addEventListener("mouseleave", hide);
    window.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });
  </script></body></html>`;

  // Individual rotate + scale + transform composed in CSS Transforms Level 2 order:
  // rotate: 90deg; scale: -1 1; transform: rotate(90deg) flips X ONLY (Y stays unflipped),
  // so a 60px bottom border stays at the bottom (client box y=621..700) and a trigger hidden
  // behind that bottom border must pre-scroll with 0 false positives.
  const composedTransformDrawerHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Composed Transform Drawer</title><style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, sans-serif; background: #fff; color: #111; }
    .decoys { display: flex; flex-wrap: wrap; gap: 4px; padding: 8px; max-width: 1200px; }
    .decoy { min-width: 56px; min-height: 44px; padding: 6px 8px; background: #111; color: #fff; border: 1px solid #111; font-size: 13px; }
    .drawer { position: fixed; top: 620px; left: 24px; width: 320px; height: 140px; overflow: auto; border: 1px solid #111; border-bottom-width: 60px; background: #fff; rotate: 90deg; scale: -1 1; transform: rotate(90deg); z-index: 5; }
    .top-spacer { height: 200px; }
    .bottom-spacer { height: 400px; }
    .drawer button { display: block; min-width: 120px; height: 48px; padding: 10px 14px; background: #111; color: #fff; border: 1px solid #111; font-size: 15px; }
    button:focus, button:focus-visible { outline: 3px solid #005fcc; outline-offset: 2px; }
    .edge-tip { display: none; position: fixed; width: 220px; height: 36px; padding: 8px 10px; background: #111; color: #fff; pointer-events: none; z-index: 30; }
    [hidden] { display: none !important; }
  </style></head><body><main><div class="decoys">${decoyTabsHtml}</div><div id="comp-drawer" class="drawer">
    <div class="top-spacer"></div>
    <button id="comp-tip-btn" type="button" aria-describedby="comp-tip">Composed Hint</button>
    <div class="bottom-spacer"></div>
  </div><span id="comp-tip" class="edge-tip" role="tooltip" hidden>Safe tooltip after pre-scroll</span></main><script>
    const drawer = document.getElementById("comp-drawer");
    drawer.scrollTop = 90;
    const db = document.getElementById("comp-tip-btn");
    const dt = document.getElementById("comp-tip");
    const show = () => {
      if (!dt.hidden) return;
      const r = db.getBoundingClientRect();
      dt.style.left = Math.round(r.left) + "px";
      dt.style.top = Math.round(r.bottom + 14) + "px";
      dt.style.display = "block";
      dt.hidden = false;
    };
    const hide = () => { dt.hidden = true; dt.style.display = "none"; };
    db.addEventListener("focus", show);
    db.addEventListener("mouseenter", show);
    db.addEventListener("blur", hide);
    db.addEventListener("mouseleave", hide);
    window.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });
  </script></body></html>`;

  // Strongly rotated (rotate(45deg)) and skewed (skewY(35deg)) fixed drawers with a 60px bottom
  // border: the trigger's viewport AABB overlaps the drawer's client-box AABB even though the true
  // transformed trigger quad lies strictly behind the bottom border (local Y=140..188 vs client 1..120).
  const makeStrongTransformDrawerHtml = (transformCss: string, title: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, sans-serif; background: #fff; color: #111; }
    .decoys { display: flex; flex-wrap: wrap; gap: 4px; padding: 8px; max-width: 1200px; }
    .decoy { min-width: 56px; min-height: 44px; padding: 6px 8px; background: #111; color: #fff; border: 1px solid #111; font-size: 13px; }
    .drawer { position: fixed; top: 558px; left: 220px; width: 320px; height: 180px; overflow: auto; border: 1px solid #111; border-bottom-width: 60px; background: #fff; transform: ${transformCss}; transform-origin: top left; z-index: 5; }
    .top-spacer { height: 230px; }
    .bottom-spacer { height: 400px; }
    .drawer button { display: block; min-width: 120px; height: 48px; padding: 10px 14px; background: #111; color: #fff; border: 1px solid #111; font-size: 15px; }
    button:focus, button:focus-visible { outline: 3px solid #005fcc; outline-offset: 2px; }
    .edge-tip { display: none; position: fixed; width: 220px; height: 36px; padding: 8px 10px; background: #111; color: #fff; pointer-events: none; z-index: 30; }
    [hidden] { display: none !important; }
  </style></head><body><main><div class="decoys">${decoyTabsHtml}</div><div id="strong-drawer" class="drawer">
    <div class="top-spacer"></div>
    <button id="strong-tip-btn" type="button" aria-describedby="strong-tip">Strong Hint</button>
    <div class="bottom-spacer"></div>
  </div><span id="strong-tip" class="edge-tip" role="tooltip" hidden>Safe tooltip after pre-scroll</span></main><script>
    const drawer = document.getElementById("strong-drawer");
    drawer.scrollTop = 90;
    const db = document.getElementById("strong-tip-btn");
    const dt = document.getElementById("strong-tip");
    const show = () => {
      if (!dt.hidden) return;
      const r = db.getBoundingClientRect();
      dt.style.left = Math.max(8, Math.round(r.left)) + "px";
      dt.style.top = Math.round(r.bottom + 14) + "px";
      dt.style.display = "block";
      dt.hidden = false;
    };
    const hide = () => { dt.hidden = true; dt.style.display = "none"; };
    db.addEventListener("focus", show);
    db.addEventListener("mouseenter", show);
    db.addEventListener("blur", hide);
    db.addEventListener("mouseleave", hide);
    window.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });
  </script></body></html>`;

  // Non-replaced inline boxes (display:inline <a>, display:inline list-item <a>, and text-fallback
  // display:inline <object>) with transform: rotate(45deg) peeking ~6x2 CSS px into the bottom-right
  // of a fixed scrollable drawer: CSS ignores transform on non-replaced inline boxes, so Phase 2d
  // must treat them as partially visible and catch downward VIEWPORT_CLIPPING.
  const makeInlineRotatedDrawerHtml = (title: string, displayCss: string, triggerHtml: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, sans-serif; background: #fff; color: #111; }
    .decoys { display: flex; flex-wrap: wrap; gap: 4px; padding: 8px; max-width: 1200px; }
    .decoy { min-width: 56px; min-height: 44px; padding: 6px 8px; background: #111; color: #fff; border: 1px solid #111; font-size: 13px; }
    .drawer { position: fixed; top: 580px; left: 24px; width: 320px; height: 180px; overflow: auto; border: 1px solid #111; background: #fff; z-index: 5; }
    .inner { position: relative; width: 700px; height: 700px; }
    .tip-link { display: ${displayCss}; font-size: 16px; line-height: 20px; color: #111; background: #fff; transform: rotate(45deg); white-space: nowrap; }
    .tip-link:focus, .tip-link:focus-visible { outline: 3px solid #005fcc; outline-offset: 2px; }
    .edge-tip { display: none; position: fixed; width: 220px; height: 36px; padding: 8px 10px; background: #111; color: #fff; pointer-events: none; z-index: 30; }
    [hidden] { display: none !important; }
  </style></head><body><main><div class="decoys">${decoyTabsHtml}</div><div id="inline-drawer" class="drawer">
    <div class="inner"><div style="padding-top: 266px; padding-left: 360px;">${triggerHtml}</div></div>
  </div><span id="inline-tip" class="edge-tip" role="tooltip" hidden>Overflows bottom edge</span></main><script>
    const drawer = document.getElementById("inline-drawer");
    const link = document.getElementById("inline-tip-link");
    // Position trigger peeking ~6x2 CSS px into bottom-right of client box regardless of scrollbar width.
    const dr = drawer.getBoundingClientRect();
    const lr = link.getBoundingClientRect();
    drawer.scrollLeft = Math.max(0, Math.round((lr.left - dr.left - drawer.clientLeft) - drawer.clientWidth + 6));
    drawer.scrollTop = Math.max(0, Math.round((lr.top - dr.top - drawer.clientTop) - drawer.clientHeight + 2));
    const tip = document.getElementById("inline-tip");
    const show = () => {
      if (!tip.hidden) return;
      const r = link.getBoundingClientRect();
      tip.style.left = Math.max(8, Math.round(r.left)) + "px";
      tip.style.top = Math.round(r.top + 64) + "px";
      tip.style.display = "block";
      tip.hidden = false;
    };
    const hide = () => { tip.hidden = true; tip.style.display = "none"; };
    link.addEventListener("focus", show);
    link.addEventListener("mouseenter", show);
    link.addEventListener("blur", hide);
    link.addEventListener("mouseleave", hide);
    window.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });
  </script></body></html>`;

  // Loaded PNG <object> with display:inline, 0x0 content box, border-right/bottom 72px, and
  // transform: rotate(45deg) positioned so its AABB overlaps the drawer's bottom-right corner by
  // ~16x16 px while its actual rotated diamond sits completely outside the drawer's client box:
  // CSS transforms DO apply to this loaded image <object>, so Phase 2d must pre-scroll it into view
  // and report zero violations.
  const png1x1DataUri =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const makePngObjectBorderRotatedDrawerHtml = (extraCss: string, title: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, sans-serif; background: #fff; color: #111; }
    .decoys { display: flex; flex-wrap: wrap; gap: 4px; padding: 8px; max-width: 1200px; }
    .decoy { min-width: 56px; min-height: 44px; padding: 6px 8px; background: #111; color: #fff; border: 1px solid #111; font-size: 13px; }
    .drawer { position: fixed; top: 520px; left: 24px; width: 280px; height: 220px; overflow: auto; border: 1px solid #111; background: #fff; z-index: 5; }
    .inner { position: relative; width: 900px; height: 900px; }
    object.png-obj { display: inline; width: 0; height: 0; border-right: 72px solid #111; border-bottom: 72px solid #111; ${extraCss} }
    object.png-obj:focus, object.png-obj:focus-visible { outline: 3px solid #005fcc; outline-offset: 2px; }
    .tip { display: none; position: fixed; width: 200px; height: 36px; padding: 8px 10px; background: #111; color: #fff; pointer-events: none; z-index: 30; }
    [hidden] { display: none !important; }
  </style></head><body><main><div class="decoys">${decoyTabsHtml}</div><div id="png-drawer" class="drawer">
    <div class="inner"><div style="padding-top: 340px; padding-left: 360px;"><object id="png-obj" class="png-obj" data="${png1x1DataUri}" type="image/png" tabindex="0" aria-describedby="png-obj-tip">Fallback</object></div></div>
  </div><span id="png-obj-tip" class="tip" role="tooltip" hidden>Image object tooltip</span></main><script>
    const drawer = document.getElementById("png-drawer");
    const obj = document.getElementById("png-obj");
    // Align drawer bottom-right client corner to (objRect.left + 16, objRect.top + 16):
    // AABB overlaps by 16x16 px, while the 45deg diamond (half-diag ~50.9px) misses by >13px.
    window.addEventListener("load", () => {
      const dr = drawer.getBoundingClientRect();
      const or = obj.getBoundingClientRect();
      drawer.scrollLeft = Math.max(0, Math.round((or.left - dr.left - drawer.clientLeft) - drawer.clientWidth + 16));
      drawer.scrollTop = Math.max(0, Math.round((or.top - dr.top - drawer.clientTop) - drawer.clientHeight + 16));
    });
    const tip = document.getElementById("png-obj-tip");
    const show = () => {
      if (!tip.hidden) return;
      const r = obj.getBoundingClientRect();
      tip.style.left = Math.max(8, Math.round(r.left)) + "px";
      tip.style.top = Math.round(r.bottom + 8) + "px";
      tip.style.display = "block";
      tip.hidden = false;
    };
    const hide = () => { tip.hidden = true; tip.style.display = "none"; };
    obj.addEventListener("focus", show);
    obj.addEventListener("mouseenter", show);
    obj.addEventListener("blur", hide);
    obj.addEventListener("mouseleave", hide);
    window.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });
  </script></body></html>`;

  // RTL horizontal scrollable drawer with a visible button translated left (translate: -400px;
  // transform: rotate(1deg)) scrolled to negative scrollLeft (-192), including a variant where
  // the button overrides direction:ltr and the drawer enables scroll-behavior:smooth after scrolling:
  // the transformability probe must NOT clamp or defer-restore scrollLeft (which would shift the
  // button off-left and cause a false leftward VIEWPORT_CLIPPING).
  const makeRtlTranslatedDrawerHtml = (opts: { ltrChild?: boolean; smoothAfterScroll?: boolean; delayEscapeCallbacks?: boolean; title: string }) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${opts.title}</title><style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, sans-serif; background: #fff; color: #111; }
    .decoys { display: flex; flex-wrap: wrap; gap: 4px; padding: 8px; max-width: 1200px; }
    .decoy { min-width: 56px; min-height: 44px; padding: 6px 8px; background: #111; color: #fff; border: 1px solid #111; font-size: 13px; }
    .drawer { position: fixed; top: 220px; left: 120px; width: 260px; height: 160px; overflow: auto; border: 1px solid #111; background: #fff; z-index: 5; }
    .inner { width: 200px; height: 100px; padding-top: 24px; }
    button.rtl-btn { width: 120px; height: 44px; padding: 6px 10px; background: #111; color: #fff; border: 1px solid #111; font-size: 14px; translate: -400px; transform: rotate(1deg); ${opts.ltrChild ? "direction: ltr;" : ""} }
    button.rtl-btn:focus, button.rtl-btn:focus-visible { outline: 3px solid #005fcc; outline-offset: 2px; }
    .tip { display: none; position: fixed; width: 180px; height: 36px; padding: 8px 10px; background: #111; color: #fff; pointer-events: none; z-index: 30; }
    [hidden] { display: none !important; }
  </style></head><body><main><div class="decoys">${decoyTabsHtml}</div><div id="rtl-drawer" class="drawer" dir="rtl">
    <div class="inner"><button id="rtl-tip-btn" class="rtl-btn" type="button" aria-describedby="rtl-tip">RTL Trigger</button></div>
  </div><span id="rtl-tip" class="tip" role="tooltip" hidden>RTL drawer tooltip</span></main><script>
    const drawer = document.getElementById("rtl-drawer");
    const btn = document.getElementById("rtl-tip-btn");
    drawer.scrollLeft = -192;
    ${opts.smoothAfterScroll ? 'drawer.style.scrollBehavior = "smooth";' : ""}
    const tip = document.getElementById("rtl-tip");
    const show = () => {
      if (!tip.hidden) return;
      const r = btn.getBoundingClientRect();
      tip.style.left = Math.round(r.left) + "px";
      tip.style.top = Math.round(r.bottom + 8) + "px";
      tip.style.display = "block";
      tip.hidden = false;
    };
    const hide = () => { tip.hidden = true; tip.style.display = "none"; };
    btn.addEventListener("focus", show);
    btn.addEventListener("mouseenter", show);
    btn.addEventListener("blur", hide);
    btn.addEventListener("mouseleave", hide);
    window.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });
    ${opts.delayEscapeCallbacks ? `
      const timer = window.setTimeout;
      const raf = window.requestAnimationFrame;
      let slowUntil = 0;
      window.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !tip.hidden) slowUntil = performance.now() + 250;
      }, true);
      window.setTimeout = (fn, ms, ...args) => timer.call(window, fn,
        performance.now() < slowUntil && ms >= 80 && ms <= 120 ? ms + 180 : ms, ...args);
      window.requestAnimationFrame = fn => performance.now() < slowUntil
        ? timer.call(window, () => raf.call(window, fn), 230) : raf.call(window, fn);
    ` : ""}
  </script></body></html>`;

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const pathname = new URL(req.url).pathname;
      if (pathname === "/tall-css") return new Response(tallCssOnlyTooltipHtml, { headers: { "Content-Type": "text/html" } });
      if (pathname === "/real-top-clip") return new Response(realTopClipHtml, { headers: { "Content-Type": "text/html" } });
      if (pathname === "/real-fixed-clip") return new Response(realFixedBottomClipHtml, { headers: { "Content-Type": "text/html" } });
      if (pathname === "/real-bottom-edge-clip") return new Response(makeBottomEdgeClipHtml(740), { headers: { "Content-Type": "text/html" } });
      if (pathname === "/real-partial-bottom-edge-clip") return new Response(makeBottomEdgeClipHtml(762), { headers: { "Content-Type": "text/html" } });
      if (pathname === "/fixed-scrollable-drawer") return new Response(fixedScrollableDrawerHtml, { headers: { "Content-Type": "text/html" } });
      if (pathname === "/bordered-fixed-drawer") return new Response(borderedFixedDrawerHtml, { headers: { "Content-Type": "text/html" } });
      if (pathname === "/partial-drawer-restore") return new Response(partialDrawerRestoreHtml, { headers: { "Content-Type": "text/html" } });
      if (pathname === "/scaled-fixed-drawer") return new Response(scaledFixedDrawerHtml, { headers: { "Content-Type": "text/html" } });
      if (pathname === "/rotated-bordered-drawer") return new Response(rotatedBorderedDrawerHtml, { headers: { "Content-Type": "text/html" } });
      if (pathname === "/composed-transform-drawer") return new Response(composedTransformDrawerHtml, { headers: { "Content-Type": "text/html" } });
      if (pathname === "/rotated45-drawer") return new Response(makeStrongTransformDrawerHtml("rotate(45deg)", "Rotate 45 Drawer"), { headers: { "Content-Type": "text/html" } });
      if (pathname === "/skewed-drawer") return new Response(makeStrongTransformDrawerHtml("skewY(35deg)", "SkewY 35 Drawer"), { headers: { "Content-Type": "text/html" } });
      if (pathname === "/inline-rotated-link-drawer") {
        return new Response(
          makeInlineRotatedDrawerHtml(
            "Inline Rotated Link Drawer",
            "inline",
            `<a id="inline-tip-link" class="tip-link" href="#hint" aria-describedby="inline-tip">Inline Hint Link</a>`
          ),
          { headers: { "Content-Type": "text/html" } }
        );
      }
      if (pathname === "/inline-list-item-rotated-drawer") {
        return new Response(
          makeInlineRotatedDrawerHtml(
            "Inline List-Item Rotated Link Drawer",
            "inline list-item",
            `<a id="inline-tip-link" class="tip-link" href="#hint" aria-describedby="inline-tip">Inline List Item</a>`
          ),
          { headers: { "Content-Type": "text/html" } }
        );
      }
      if (pathname === "/fallback-object-rotated-drawer") {
        return new Response(
          makeInlineRotatedDrawerHtml(
            "Fallback Object Rotated Drawer",
            "inline",
            `<object id="inline-tip-link" class="tip-link" tabindex="0" aria-describedby="inline-tip">Fallback Object</object>`
          ),
          { headers: { "Content-Type": "text/html" } }
        );
      }
      if (pathname === "/png-object-border-rotated-drawer") {
        return new Response(
          makePngObjectBorderRotatedDrawerHtml("transform: rotate(45deg);", "PNG Object Border Rotated Drawer"),
          { headers: { "Content-Type": "text/html" } }
        );
      }
      if (pathname === "/png-object-important-rotated-drawer") {
        return new Response(
          makePngObjectBorderRotatedDrawerHtml(
            "translate: none !important; transform: rotate(45deg) !important;",
            "PNG Object Important Rotated Drawer"
          ),
          { headers: { "Content-Type": "text/html" } }
        );
      }
      if (pathname === "/png-object-all-important-rotated-drawer") {
        return new Response(
          makePngObjectBorderRotatedDrawerHtml(
            "translate: none !important; scale: none !important; rotate: none !important; transform: rotate(45deg) !important;",
            "PNG Object All-Important Rotated Drawer"
          ),
          { headers: { "Content-Type": "text/html" } }
        );
      }
      if (pathname === "/rtl-translated-drawer") {
        return new Response(makeRtlTranslatedDrawerHtml({ title: "RTL Translated Drawer" }), {
          headers: { "Content-Type": "text/html" },
        });
      }
      if (pathname === "/rtl-delayed-escape-drawer") {
        return new Response(makeRtlTranslatedDrawerHtml({ delayEscapeCallbacks: true, title: "RTL Delayed Escape Drawer" }), {
          headers: { "Content-Type": "text/html" },
        });
      }
      if (pathname === "/rtl-smooth-ltr-child-drawer") {
        return new Response(
          makeRtlTranslatedDrawerHtml({
            ltrChild: true,
            smoothAfterScroll: true,
            title: "RTL Smooth LTR Child Drawer",
          }),
          { headers: { "Content-Type": "text/html" } }
        );
      }
      return new Response(tallTooltipHtml, { headers: { "Content-Type": "text/html" } });
    },
  });
  const targetBrowsers: BrowserEngine[] = ["chromium"];
  if (process.env.CI_ALL_ENGINES === "1" || existsSync(playwright.webkit.executablePath())) targetBrowsers.push("webkit");
  try {
    for (const browserName of targetBrowsers) {
      const engine = new KikuOracleEngine({ browser: browserName });
      try {
        // 1. Real unmocked tall page: Phase 2b scrolls to bottom (~14,500px), then Phase 2d tests both CSS & JS focus-positioned tooltips at top.
        const unmocked = await engine.verify({
          url: `${server.url.href}tall`,
          browser: browserName,
          viewports: ["1280x800"],
          timeoutBudgetMs: 12_000,
        });
        expect(unmocked.partial, JSON.stringify({ browserName, reasons: unmocked.partialReasons })).toBe(false);
        expect(unmocked.violations, JSON.stringify({ browserName, violations: unmocked.violations })).toEqual([]);

        // 2. Simulated hover() 200ms timeout on the CSS tooltip trigger (reproduces the exact macOS WebKit patterns.html #token-tooltip race).
        const browser = await engine.ensureBrowser<playwright.Browser>();
        const origNewContext = browser.newContext.bind(browser);
        let simulatedHoverTimeouts = 0;
        browser.newContext = async (options) => {
          const context = await origNewContext(options);
          context.on("page", (page) => {
            const locate = page.locator.bind(page);
            page.locator = (selector, opts) => {
              const locator = locate(selector, opts);
              const first = locator.first.bind(locator);
              locator.first = () => {
                const target = first();
                const origHover = target.hover.bind(target);
                target.hover = async (hoverOpts) => {
                  const id = await target.getAttribute("id").catch(() => null);
                  if (id === "top-css-tip-btn") {
                    simulatedHoverTimeouts++;
                    throw new Error("locator.hover: Timeout 200ms exceeded");
                  }
                  return origHover(hoverOpts);
                };
                return target;
              };
              return locator;
            };
          });
          return context;
        };
        try {
          const hoverTimedOut = await engine.verify({
            url: `${server.url.href}tall-css`,
            browser: browserName,
            viewports: ["1280x800"],
            timeoutBudgetMs: 12_000,
          });
          expect(simulatedHoverTimeouts).toBeGreaterThanOrEqual(1);
          expect(hoverTimedOut.partial, JSON.stringify({ browserName, reasons: hoverTimedOut.partialReasons })).toBe(false);
          expect(hoverTimedOut.violations, JSON.stringify({ browserName, violations: hoverTimedOut.violations })).toEqual([]);
        } finally {
          browser.newContext = origNewContext;
        }

        // 3. True-positive controls: genuine viewport clipping at scrollY=0 and inside a fixed bottom dock MUST still fail.
        const topClip = await engine.verify({
          url: `${server.url.href}real-top-clip`,
          browser: browserName,
          viewports: ["1280x800"],
          timeoutBudgetMs: 10_000,
        });
        expect(topClip.violations.map((v) => v.code)).toContain("VIEWPORT_CLIPPING");

        const fixedClip = await engine.verify({
          url: `${server.url.href}real-fixed-clip`,
          browser: browserName,
          viewports: ["1280x800"],
          timeoutBudgetMs: 10_000,
        });
        expect(fixedClip.violations.map((v) => v.code)).toContain("VIEWPORT_CLIPPING");

        // 4. Both fully-visible (y=740..788) and partially-visible (y=762..810, 10px past bottom edge)
        // bottom-edge triggers at scrollY=0 must NOT be pre-scrolled away, so genuine downward clipping is still caught.
        const bottomEdgeClip = await engine.verify({
          url: `${server.url.href}real-bottom-edge-clip`,
          browser: browserName,
          viewports: ["1280x800"],
          timeoutBudgetMs: 10_000,
        });
        expect(bottomEdgeClip.violations.map((v) => v.code)).toContain("VIEWPORT_CLIPPING");

        const partialBottomEdgeClip = await engine.verify({
          url: `${server.url.href}real-partial-bottom-edge-clip`,
          browser: browserName,
          viewports: ["1280x800"],
          timeoutBudgetMs: 10_000,
        });
        expect(partialBottomEdgeClip.violations.map((v) => v.code)).toContain("VIEWPORT_CLIPPING");

        // 5. Self-scrollable position:fixed drawer: Phase 2b scrolls the drawer to ~1316px,
        // then Phase 2d scrolls the fixed drawer back to its top tooltip trigger cleanly with 0 false positives.
        const fixedDrawer = await engine.verify({
          url: `${server.url.href}fixed-scrollable-drawer`,
          browser: browserName,
          viewports: ["1280x800"],
          timeoutBudgetMs: 12_000,
        });
        expect(fixedDrawer.partial, JSON.stringify({ browserName, reasons: fixedDrawer.partialReasons })).toBe(false);
        expect(fixedDrawer.violations, JSON.stringify({ browserName, violations: fixedDrawer.violations })).toEqual([]);

        // 6. Thick-bordered fixed drawer (border: 30px): trigger overlapping only the border must still pre-scroll.
        const borderedDrawer = await engine.verify({
          url: `${server.url.href}bordered-fixed-drawer`,
          browser: browserName,
          viewports: ["1280x800"],
          timeoutBudgetMs: 12_000,
        });
        expect(borderedDrawer.partial, JSON.stringify({ browserName, reasons: borderedDrawer.partialReasons })).toBe(false);
        expect(borderedDrawer.violations, JSON.stringify({ browserName, violations: borderedDrawer.violations })).toEqual([]);

        // 7. Partially-visible trigger inside a fixed drawer: hover() scrolls the drawer from 90 -> ~118,
        // and Phase 2d finally must restore scrollTop back to 90 and delete __kikuTipSavedAncestors.
        const browserForRestore = await engine.ensureBrowser<playwright.Browser>();
        const origNewContextRestore = browserForRestore.newContext.bind(browserForRestore);
        const restoreObs: {
          finalScrollTop: number | null;
          maxScrollTop: number | null;
          savedAncestorsLeftover: boolean | null;
        } = {
          finalScrollTop: null,
          maxScrollTop: null,
          savedAncestorsLeftover: null,
        };
        const recordDrawerState = async (page: playwright.Page) => {
          if (restoreObs.finalScrollTop !== null) return;
          const state = await page
            .evaluate(() => ({
              top: document.getElementById("partial-drawer")?.scrollTop ?? null,
              maxTop: (window as unknown as { __maxDrawerScrollTop?: number }).__maxDrawerScrollTop ?? null,
              hasSaved: "__kikuTipSavedAncestors" in (window as unknown as Record<string, unknown>),
            }))
            .catch(() => null);
          if (state && state.top !== null) {
            restoreObs.finalScrollTop = state.top;
            restoreObs.maxScrollTop = state.maxTop;
            restoreObs.savedAncestorsLeftover = state.hasSaved;
          }
        };
        browserForRestore.newContext = async (options) => {
          const context = await origNewContextRestore(options);
          context.on("page", (page) => {
            const origPageClose = page.close.bind(page);
            page.close = async (...closeArgs) => {
              await recordDrawerState(page);
              return origPageClose(...closeArgs);
            };
          });
          const origCtxClose = context.close.bind(context);
          context.close = async (...closeArgs) => {
            for (const page of context.pages()) await recordDrawerState(page);
            return origCtxClose(...closeArgs);
          };
          return context;
        };
        try {
          const partialDrawer = await engine.verify({
            url: `${server.url.href}partial-drawer-restore`,
            browser: browserName,
            viewports: ["1280x800"],
            timeoutBudgetMs: 12_000,
          });
          expect(partialDrawer.partial, JSON.stringify({ browserName, reasons: partialDrawer.partialReasons })).toBe(false);
          expect(partialDrawer.violations, JSON.stringify({ browserName, violations: partialDrawer.violations })).toEqual([]);
          expect(restoreObs.maxScrollTop ?? 0, JSON.stringify({ browserName, restoreObs })).toBeGreaterThan(90);
          expect(restoreObs.finalScrollTop, JSON.stringify({ browserName, restoreObs })).toBe(90);
          expect(restoreObs.savedAncestorsLeftover, JSON.stringify({ browserName, restoreObs })).toBe(false);
        } finally {
          browserForRestore.newContext = origNewContextRestore;
        }

        // 8. Scaled fixed drawer (transform: scaleY(2)): viewport-space client box (y=502..778) keeps
        // partially visible trigger (y=748..844) untouched so downward VIEWPORT_CLIPPING is still caught.
        const scaledDrawerClip = await engine.verify({
          url: `${server.url.href}scaled-fixed-drawer`,
          browser: browserName,
          viewports: ["1280x800"],
          timeoutBudgetMs: 12_000,
        });
        expect(scaledDrawerClip.violations.map((v) => v.code)).toContain("VIEWPORT_CLIPPING");

        // 9. Rotated bordered fixed drawer (rotate(1deg) + border-bottom: 60px): client box projection
        // detects the trigger hidden behind the bottom border and pre-scrolls cleanly with 0 false positives.
        const rotatedDrawer = await engine.verify({
          url: `${server.url.href}rotated-bordered-drawer`,
          browser: browserName,
          viewports: ["1280x800"],
          timeoutBudgetMs: 12_000,
        });
        expect(rotatedDrawer.partial, JSON.stringify({ browserName, reasons: rotatedDrawer.partialReasons })).toBe(false);
        expect(rotatedDrawer.violations, JSON.stringify({ browserName, violations: rotatedDrawer.violations })).toEqual([]);

        // 10. Individual rotate + scale + transform composed in CSS Transforms Level 2 order:
        // rotate: 90deg; scale: -1 1; transform: rotate(90deg) flips X only (Y unflipped), so bottom
        // border stays at bottom and the hidden trigger pre-scrolls cleanly with 0 false positives.
        const composedDrawer = await engine.verify({
          url: `${server.url.href}composed-transform-drawer`,
          browser: browserName,
          viewports: ["1280x800"],
          timeoutBudgetMs: 12_000,
        });
        expect(composedDrawer.partial, JSON.stringify({ browserName, reasons: composedDrawer.partialReasons })).toBe(false);
        expect(composedDrawer.violations, JSON.stringify({ browserName, violations: composedDrawer.violations })).toEqual([]);

        // 11 & 12. Strongly rotated (rotate(45deg)) and skewed (skewY(35deg)) bordered drawers:
        // exact convex polygon clipping distinguishes the hidden trigger quad from its viewport AABB.
        for (const path of ["rotated45-drawer", "skewed-drawer"]) {
          const strongDrawer = await engine.verify({
            url: `${server.url.href}${path}`,
            browser: browserName,
            viewports: ["1280x800"],
            timeoutBudgetMs: 12_000,
          });
          expect(strongDrawer.partial, JSON.stringify({ browserName, path, reasons: strongDrawer.partialReasons })).toBe(false);
          expect(strongDrawer.violations, JSON.stringify({ browserName, path, violations: strongDrawer.violations })).toEqual([]);
        }

        // 13. Non-replaced inline triggers (display:inline <a>, display:inline list-item <a>, and
        // text-fallback display:inline <object>) with transform: rotate(45deg) peeking ~6x2 CSS px
        // into bottom-right of a fixed scrollable drawer must NOT be pre-scrolled and MUST catch VIEWPORT_CLIPPING.
        for (const path of [
          "inline-rotated-link-drawer",
          "inline-list-item-rotated-drawer",
          "fallback-object-rotated-drawer",
        ]) {
          const inlineClip = await engine.verify({
            url: `${server.url.href}${path}`,
            browser: browserName,
            viewports: ["1280x800"],
            timeoutBudgetMs: 12_000,
          });
          expect(inlineClip.violations.map((v) => v.code), JSON.stringify({ browserName, path, violations: inlineClip.violations })).toContain("VIEWPORT_CLIPPING");
        }

        // 14. Loaded PNG <object> with 0x0 content box + border-right/bottom 72px + rotate(45deg)
        // (including translate/transform !important and all-4 !important variants) whose AABB overlaps
        // the drawer corner while its rotated diamond is completely hidden must be recognized as
        // transformable, pre-scrolled into view, and report zero violations.
        for (const path of [
          "png-object-border-rotated-drawer",
          "png-object-important-rotated-drawer",
          "png-object-all-important-rotated-drawer",
        ]) {
          const pngObjDrawer = await engine.verify({
            url: `${server.url.href}${path}`,
            browser: browserName,
            viewports: ["1280x800"],
            timeoutBudgetMs: 12_000,
          });
          expect(pngObjDrawer.partial, JSON.stringify({ browserName, path, reasons: pngObjDrawer.partialReasons })).toBe(false);
          expect(pngObjDrawer.violations, JSON.stringify({ browserName, path, violations: pngObjDrawer.violations })).toEqual([]);
        }

        // 15. RTL horizontal scrollable drawer with translate:-400px + rotate(1deg) at negative
        // scrollLeft (-192), including direction:ltr child + scroll-behavior:smooth on the drawer,
        // must keep its scroll position intact during the WAAPI probe and report zero violations.
        for (const path of ["rtl-translated-drawer", "rtl-smooth-ltr-child-drawer", "rtl-delayed-escape-drawer"]) {
          const rtlDrawer = await engine.verify({
            url: `${server.url.href}${path}`,
            browser: browserName,
            viewports: ["1280x800"],
            timeoutBudgetMs: 12_000,
          });
          expect(rtlDrawer.partial, JSON.stringify({ browserName, path, reasons: rtlDrawer.partialReasons })).toBe(false);
          expect(rtlDrawer.violations, JSON.stringify({ browserName, path, violations: rtlDrawer.violations })).toEqual([]);
        }
      } finally {
        await engine.close();
      }
    }
  } finally {
    await server.stop(true);
  }
}, 90_000);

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

test("macOS WebKit leaves focus in a menu opened by Enter without a click", async () => {
  if (process.platform !== "darwin") return;
  if (!existsSync(playwright.webkit.executablePath())) {
    if (process.env.CI_ALL_ENGINES === "1") throw new Error("WebKit executable missing on macOS under CI_ALL_ENGINES=1");
    return;
  }
  const engine = new KikuOracleEngine({ browser: "webkit" });
  // A second Enter with the menu already open steals focus from the only
  // node handling Escape. Test both a responsive and an unresponsive menu.
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0, fetch: req => new Response(`<!doctype html>
      <style>button { min-width: 60px; min-height: 48px }</style>
      <main><button id="show" aria-haspopup="menu" aria-controls="actions" aria-expanded="false">Actions</button>
      <div id="actions" role="menu" tabindex="-1" hidden><button role="menuitem">Help</button></div></main>
      <script>
        const trigger = document.querySelector("#show"), menu = document.querySelector("#actions");
        trigger.onkeydown = e => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          if (!menu.hidden) throw new Error("duplicate activation");
          menu.hidden = false;
          trigger.setAttribute("aria-expanded", "true");
          menu.focus();
        };
        menu.onkeydown = e => {
          if (e.key !== "Escape" || ${new URL(req.url).pathname === "/broken"}) return;
          menu.hidden = true;
          trigger.setAttribute("aria-expanded", "false");
          trigger.focus();
        };
      </script>`, { headers: { "content-type": "text/html" } }),
  });
  try {
    for (const path of ["/working", "/broken"]) {
      const report = await engine.verify({ url: server.url.origin + path, viewports: ["800x600"], timeoutBudgetMs: 6000 });
      expect(report.partial).toBe(false);
      expect(report.violations.map(v => v.code)).toEqual(path === "/working" ? [] : ["ESCAPE_NOT_CLOSED"]);
    }
  } finally {
    await engine.close();
    server.stop(true);
  }
}, 20_000);

for (const browser of engines) {
  test(`${browser}: keyboard overlay activation scrolls offscreen triggers into view without hiding real viewport clipping`, async () => {
    if (!existsSync(playwright[browser].executablePath())) {
      if (process.env.CI_ALL_ENGINES === "1") throw new Error(`${browser} executable missing under CI_ALL_ENGINES=1`);
      return;
    }
    const baseStyle = `
      * { box-sizing: border-box; }
      body { margin: 0; font-family: system-ui, sans-serif; background: #fff; color: #111; }
      button, [role="button"] { display: inline-flex; align-items: center; justify-content: center; min-width: 120px; min-height: 48px; padding: 10px 14px; background: #111; color: #fff; border: 1px solid #111; cursor: pointer; }
      button:focus, button:focus-visible, [role="button"]:focus, [role="button"]:focus-visible { outline: 3px solid #005fcc; outline-offset: 2px; }
      [role="menu"] { display: grid; gap: 6px; width: 220px; padding: 8px; border: 1px solid #111; background: #fff; color: #111; }
      [role="menu"][hidden] { display: none; }
      [role="menuitem"] { min-height: 44px; background: #fff; color: #111; }
      [popover] { padding: 12px; border: 1px solid #111; background: #fff; color: #111; }
    `;
    const menuScript = `
      for (const root of document.querySelectorAll("[data-menu-root]")) {
        const trigger = root.querySelector("[aria-haspopup='menu']");
        const menu = document.getElementById(trigger.getAttribute("aria-controls"));
        const items = [...menu.querySelectorAll("[role='menuitem']")];
        const highlight = (idx) => {
          items.forEach((it, i) => { it.tabIndex = i === idx ? 0 : -1; });
          items[idx].focus({ preventScroll: true });
        };
        const toggle = () => {
          const open = menu.hidden;
          menu.hidden = !open;
          trigger.setAttribute("aria-expanded", String(open));
          if (open) highlight(0);
        };
        trigger.addEventListener("click", toggle);
        if (trigger.tagName !== "BUTTON") {
          trigger.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); }
          });
        }
        items.forEach((it, i) => it.addEventListener("keydown", (e) => {
          if (e.key === "Escape") {
            menu.hidden = true;
            trigger.setAttribute("aria-expanded", "false");
            trigger.focus({ preventScroll: true });
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            highlight((i + 1) % items.length);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            highlight((i + items.length - 1) % items.length);
          }
        }));
      }
    `;
    const makeScrolledMenuPage = (opts: { smooth?: boolean; nonNative?: boolean }) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Scrolled Menu</title><style>
      ${opts.smooth ? "html { scroll-behavior: smooth; }" : ""}
      ${baseStyle}
      .wrap { padding: 24px; }
      .top-band { margin-top: 180px; }
      .spacer { height: 3200px; }
      .lower-spacer { height: 420px; }
    </style></head><body><main class="wrap">
      <div class="top-band" data-menu-root>
        ${opts.nonNative
          ? `<div id="draft-trigger" role="button" tabindex="0" aria-haspopup="menu" aria-controls="draft-menu" aria-expanded="false">Draft actions</div>`
          : `<button id="draft-trigger" type="button" aria-haspopup="menu" aria-controls="draft-menu" aria-expanded="false">Draft actions</button>`}
        <div id="draft-menu" role="menu" aria-label="Draft actions" hidden>
          <button type="button" role="menuitem" tabindex="-1">Duplicate</button>
          <button type="button" role="menuitem" tabindex="-1">Archive</button>
        </div>
      </div>
      <div class="spacer"></div>
      <button id="bottom-pop-trigger" type="button" popovertarget="bottom-pop" aria-controls="bottom-pop" aria-expanded="false">Choose topics</button>
      <div id="bottom-pop" popover="auto"><input type="search" autofocus aria-label="Filter topics"><button type="button">Apply</button></div>
      <div class="lower-spacer"></div>
      <div data-menu-root>
        <button id="lower-trigger" type="button" aria-haspopup="menu" aria-controls="lower-menu" aria-expanded="false">Release actions</button>
        <div id="lower-menu" role="menu" aria-label="Release actions" hidden>
          <button type="button" role="menuitem" tabindex="-1">Rename</button>
          <button type="button" role="menuitem" tabindex="-1">Move</button>
        </div>
      </div>
      <div class="lower-spacer"></div>
    </main><script>${menuScript}</script></body></html>`;

    const makeClippedMenuPage = (kind: "top" | "left" | "bottom-edge" | "partial-bottom-non-native") => {
      const containerCss = kind === "partial-bottom-non-native"
        ? "position: relative; margin: 780px 24px 1200px;"
        : kind === "bottom-edge"
          ? "position: relative; margin: 740px 24px 1200px;"
          : kind === "left"
            ? "position: relative; margin: 40px 4px;"
            : "position: relative; margin: 12px 24px;";
      const menuCss = kind === "bottom-edge" || kind === "partial-bottom-non-native"
        ? "position: absolute; top: 56px; left: 0;"
        : kind === "left"
          ? "position: absolute; top: 56px; left: -24px;"
          : "position: absolute; top: -40px; left: 0;";
      const triggerHtml = kind === "partial-bottom-non-native"
        ? `<div id="clipped-trigger" role="button" tabindex="0" aria-haspopup="menu" aria-controls="clipped-menu" aria-expanded="false">Actions</div>`
        : `<button id="clipped-trigger" type="button" aria-haspopup="menu" aria-controls="clipped-menu" aria-expanded="false">Actions</button>`;
      const bottomPopover = kind === "top"
        ? `<div style="height: 3200px;"></div>
           <button id="bottom-pop-trigger" type="button" popovertarget="bottom-pop" aria-controls="bottom-pop" aria-expanded="false">Choose topics</button>
           <div id="bottom-pop" popover="auto"><input type="search" autofocus aria-label="Filter topics"><button type="button">Apply</button></div>`
        : "";
      return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Clipped Menu ${kind}</title><style>
        ${baseStyle}
        .anchor { ${containerCss} }
        #clipped-menu { ${menuCss} }
      </style></head><body><main>
        <div class="anchor" data-menu-root>
          ${triggerHtml}
          <div id="clipped-menu" role="menu" aria-label="Actions" hidden>
            <button type="button" role="menuitem" tabindex="-1">Edit</button>
            <button type="button" role="menuitem" tabindex="-1">Delete</button>
          </div>
        </div>
        ${bottomPopover}
      </main><script>${menuScript}</script></body></html>`;
    };

    const engine = new KikuOracleEngine({ browser });
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        const html = path === "/scrolled-native-plain" ? makeScrolledMenuPage({})
          : path === "/scrolled-native-smooth" ? makeScrolledMenuPage({ smooth: true })
            : path === "/scrolled-non-native-smooth" ? makeScrolledMenuPage({ smooth: true, nonNative: true })
              : path === "/true-top-clip" ? makeClippedMenuPage("top")
                : path === "/true-left-clip" ? makeClippedMenuPage("left")
                  : path === "/true-partial-bottom-non-native-clip" ? makeClippedMenuPage("partial-bottom-non-native")
                    : makeClippedMenuPage("bottom-edge");
        return new Response(html, { headers: { "Content-Type": "text/html" } });
      },
    });
    try {
      for (const path of ["/scrolled-native-plain", "/scrolled-native-smooth", "/scrolled-non-native-smooth"]) {
        const report = await engine.verify({ url: server.url.origin + path, browser, viewports: ["1280x800"], timeoutBudgetMs: 12_000 });
        const detail = JSON.stringify({ browser, path, partial: report.partialReasons, violations: report.violations });
        expect(report.partial, detail).toBe(false);
        expect(report.violations, detail).toEqual([]);
      }
      for (const [path, edgeKey] of [
        ["/true-top-clip", "overflowTopPx"],
        ["/true-left-clip", "overflowLeftPx"],
        ["/true-bottom-edge-clip", "overflowBottomPx"],
        ["/true-partial-bottom-non-native-clip", "overflowBottomPx"],
      ] as const) {
        const report = await engine.verify({ url: server.url.origin + path, browser, viewports: ["1280x800"], timeoutBudgetMs: 12_000 });
        const detail = JSON.stringify({ browser, path, partial: report.partialReasons, violations: report.violations });
        expect(report.partial, detail).toBe(false);
        const clip = report.violations.find(v => v.code === "VIEWPORT_CLIPPING");
        expect(clip, detail).toBeDefined();
        expect(Number(clip?.measured[edgeKey] ?? 0), detail).toBeGreaterThan(0);
      }
    } finally {
      await engine.close();
      server.stop(true);
    }
  }, 60_000);
}

test("a dismissed preview ignores pending interest until a new interaction", async () => {
  const browser = await playwright.chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
    const html = readFileSync(join(starterDir, "patterns.html"), "utf8");
    await page.setContent(html.match(/<section [^>]*id="example-hover-card">[\s\S]*?<\/section>/)![0]);
    await page.addScriptTag({ path: join(starterDir, "patterns.js") });
    const trigger = page.locator("button");
    const open = page.locator("#editor-preview:popover-open");
    await trigger.click();
    expect(await open.count()).toBe(1);
    await page.keyboard.press("Escape");
    expect(await open.count()).toBe(0);
    const allowed = () => page.evaluate(() => document.getElementById("editor-preview")!
      .dispatchEvent(new Event("interest", { cancelable: true })));
    expect(await allowed()).toBe(false);
    await page.mouse.move(1, 1);
    await trigger.hover();
    expect(await allowed()).toBe(true);
    await trigger.click();
    expect(await open.count()).toBe(1);
  } finally {
    await browser.close();
  }
}, 15000);
