import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../src/cli.ts";
import { transformSource } from "../src/compiler.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { runStaticCheck } from "../src/static-check.ts";

function baseCss(): string {
  return `
    *, *::before, *::after { box-sizing: border-box; }
    body { margin: 0; padding: 24px; font-family: system-ui, sans-serif; font-size: 16px; line-height: 1.5; background: #ffffff; color: #09090b; }
    h1 { margin: 0 0 16px; font-size: 28px; line-height: 1.25; }
    p { margin: 0 0 12px; max-width: 60ch; }
    button, input, a, [role="switch"] {
      min-height: 44px;
      min-width: 44px;
      padding: 10px 14px;
      font-size: 15px;
      border-radius: 8px;
      border: 1px solid #3f3f46;
      background: #f4f4f5;
      color: #09090b;
    }
    button:focus-visible, input:focus-visible, a:focus-visible, [role="switch"]:focus-visible {
      outline: 2px solid #1d4ed8;
      outline-offset: 2px;
    }
    .row { display: flex; flex-wrap: wrap; gap: 16px; align-items: flex-start; }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { transition-duration: 0ms !important; animation-duration: 0ms !important; }
    }
  `;
}

async function getFreePort(): Promise<number> {
  return await new Promise<number>((resolvePort, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close();
        reject(new Error("Could not allocate port"));
        return;
      }
      const p = addr.port;
      srv.close(() => resolvePort(p));
    });
    srv.on("error", reject);
  });
}

describe("extreme oracle sharpening: combobox, switch, tooltip, --cmd/--crawl, and visual evidence", () => {
  let engine: KikuOracleEngine;

  beforeAll(() => {
    engine = new KikuOracleEngine();
  });

  afterAll(async () => {
    await engine.close();
  });

  test("combobox: catches broken ArrowDown, ancestor clipping, and Escape failure while passing compliant combobox with 0% FP", async () => {
    const brokenHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Broken Combobox</title><style>
      ${baseCss()}
      .clip-card { position: relative; width: 240px; height: 68px; overflow: hidden; border: 1px solid #d4d4d8; padding: 8px; }
      .listbox { position: absolute; top: 58px; left: 8px; width: 220px; background: #ffffff; border: 1px solid #27272a; padding: 6px; z-index: 20; }
      .opt { padding: 8px; color: #09090b; }
    </style></head><body>
      <main>
        <h1>Project Picker</h1>
        <div class="clip-card">
          <input id="bad-cb" aria-label="Search project" role="combobox" aria-expanded="false" aria-controls="bad-lb" autocomplete="off" />
          <div id="bad-lb" class="listbox" role="listbox" aria-label="Projects" hidden>
            <div id="opt-1" class="opt" role="option" aria-selected="false">Alpha</div>
            <div id="opt-2" class="opt" role="option" aria-selected="false">Beta</div>
          </div>
        </div>
      </main>
      <script>
        const cb = document.getElementById("bad-cb");
        const lb = document.getElementById("bad-lb");
        cb.addEventListener("click", () => {
          lb.hidden = false;
          cb.setAttribute("aria-expanded", "true");
        });
      </script>
    </body></html>`;

    const cleanHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Clean Combobox</title><style>
      ${baseCss()}
      .cb-wrap { position: relative; width: 260px; }
      .listbox { position: absolute; top: 52px; left: 0; width: 260px; background: #ffffff; border: 1px solid #27272a; border-radius: 8px; padding: 6px; z-index: 20; }
      .opt { padding: 8px 10px; border-radius: 6px; color: #09090b; }
      .opt[aria-selected="true"] { background: #1d4ed8; color: #ffffff; }
    </style></head><body>
      <main>
        <h1>Project Picker</h1>
        <div class="cb-wrap">
          <input id="good-cb" aria-label="Search project" role="combobox" aria-expanded="false" aria-controls="good-lb" autocomplete="off" />
          <div id="good-lb" class="listbox" role="listbox" aria-label="Projects" hidden>
            <div id="gopt-0" class="opt" role="option" aria-selected="false">Alpha</div>
            <div id="gopt-1" class="opt" role="option" aria-selected="false">Beta</div>
            <div id="gopt-2" class="opt" role="option" aria-selected="false">Gamma</div>
          </div>
        </div>
      </main>
      <script>
        const cb = document.getElementById("good-cb");
        const lb = document.getElementById("good-lb");
        const opts = Array.from(lb.querySelectorAll('[role="option"]'));
        let idx = -1;
        function syncOpen(open) {
          lb.hidden = !open;
          cb.setAttribute("aria-expanded", open ? "true" : "false");
          if (!open) {
            idx = -1;
            cb.removeAttribute("aria-activedescendant");
            opts.forEach((o) => o.setAttribute("aria-selected", "false"));
          }
        }
        function highlight(next) {
          idx = (next + opts.length) % opts.length;
          opts.forEach((o, i) => o.setAttribute("aria-selected", i === idx ? "true" : "false"));
          cb.setAttribute("aria-activedescendant", opts[idx].id);
        }
        cb.addEventListener("click", () => syncOpen(true));
        cb.addEventListener("keydown", (e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            if (lb.hidden) syncOpen(true);
            highlight(idx + 1);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            if (lb.hidden) syncOpen(true);
            highlight(idx <= 0 ? opts.length - 1 : idx - 1);
          } else if (e.key === "Escape" && !lb.hidden) {
            e.preventDefault();
            syncOpen(false);
          }
        });
      </script>
    </body></html>`;

    const srv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        return new Response(path === "/clean" ? cleanHtml : brokenHtml, {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      },
    });
    try {
      const broken = await engine.verify({ url: `http://127.0.0.1:${srv.port}/broken`, viewports: ["1280x800"] });
      const codes = broken.violations.map((v) => v.code);
      expect(codes).toContain("ANCESTOR_CLIPPING");
      expect(codes).toContain("KEYBOARD_NAV_BROKEN");
      expect(codes).toContain("ESCAPE_NOT_CLOSED");

      const clean = await engine.verify({ url: `http://127.0.0.1:${srv.port}/clean`, viewports: ["1280x800", "375x812"] });
      expect(clean.summary.errorCount).toBe(0);
      expect(clean.summary.warningCount).toBe(0);
    } finally {
      await srv.stop(true);
    }
  }, 30_000);

  test("switch: catches mouse-only <div role='switch'> ignoring Space while passing native & accessible custom switches with 0% FP", async () => {
    const brokenSwitchHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Broken Switch</title><style>${baseCss()}</style></head><body>
      <main>
        <h1>Notifications</h1>
        <div class="row">
          <div id="mouse-only-switch" role="switch" tabindex="0" aria-checked="false" aria-label="Email alerts">Off</div>
        </div>
      </main>
      <script>
        const sw = document.getElementById("mouse-only-switch");
        sw.addEventListener("click", () => {
          const next = sw.getAttribute("aria-checked") !== "true";
          sw.setAttribute("aria-checked", next ? "true" : "false");
          sw.textContent = next ? "On" : "Off";
        });
      </script>
    </body></html>`;

    const cleanSwitchHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Clean Switch</title><style>${baseCss()}</style></head><body>
      <main>
        <h1>Notifications</h1>
        <div class="row">
          <button id="btn-switch" type="button" role="switch" aria-checked="false">Push alerts</button>
          <div id="custom-switch" role="switch" tabindex="0" aria-checked="false" aria-label="SMS alerts">SMS Off</div>
        </div>
      </main>
      <script>
        const b = document.getElementById("btn-switch");
        b.addEventListener("click", () => {
          b.setAttribute("aria-checked", b.getAttribute("aria-checked") === "true" ? "false" : "true");
        });
        const c = document.getElementById("custom-switch");
        const toggleCustom = () => {
          const next = c.getAttribute("aria-checked") !== "true";
          c.setAttribute("aria-checked", next ? "true" : "false");
          c.textContent = next ? "SMS On" : "SMS Off";
        };
        c.addEventListener("click", toggleCustom);
        c.addEventListener("keydown", (e) => {
          if (e.key === " " || e.key === "Enter") {
            e.preventDefault();
            toggleCustom();
          }
        });
      </script>
    </body></html>`;

    const srv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        return new Response(path === "/clean" ? cleanSwitchHtml : brokenSwitchHtml, {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      },
    });
    try {
      const broken = await engine.verify({ url: `http://127.0.0.1:${srv.port}/broken`, viewports: ["1280x800"] });
      const switchViolation = broken.violations.find(
        (v) => v.code === "KEYBOARD_NAV_BROKEN" && v.measured.role === "switch"
      );
      expect(switchViolation).toBeDefined();
      expect(switchViolation?.measured.key).toBe("Space");

      const clean = await engine.verify({ url: `http://127.0.0.1:${srv.port}/clean`, viewports: ["1280x800", "375x812"] });
      expect(clean.summary.errorCount).toBe(0);
      expect(clean.summary.warningCount).toBe(0);
    } finally {
      await srv.stop(true);
    }
  }, 30_000);

  test("tooltip (WCAG 1.4.13): catches clipped, low-contrast, non-dismissible JS tooltip while passing pure-CSS pointer-events:none & compliant JS tooltips with 0% FP", async () => {
    const brokenTooltipHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Broken Tooltip</title><style>
      ${baseCss()}
      .clip-box { position: relative; width: 180px; height: 60px; overflow: hidden; border: 1px solid #d4d4d8; padding: 6px; }
      .bad-tip { position: absolute; top: 50px; left: 8px; width: 220px; padding: 8px; background: #ffffff; color: #94a3b8; border: 1px solid #d4d4d8; z-index: 30; }
    </style></head><body>
      <main>
        <h1>API Tokens</h1>
        <div class="clip-box">
          <button id="tip-btn" type="button" aria-describedby="bad-tip">Token scope</button>
          <div id="bad-tip" class="bad-tip" role="tooltip" hidden>Read-only metrics access</div>
        </div>
      </main>
      <script>
        const btn = document.getElementById("tip-btn");
        const tip = document.getElementById("bad-tip");
        btn.addEventListener("mouseenter", () => { tip.hidden = false; });
        btn.addEventListener("focus", () => { tip.hidden = false; });
        btn.addEventListener("mouseleave", () => { tip.hidden = true; });
        btn.addEventListener("blur", () => { tip.hidden = true; });
      </script>
    </body></html>`;

    const cleanTooltipHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Clean Tooltips</title><style>
      ${baseCss()}
      .tip-wrap { position: relative; display: inline-block; }
      .css-tip, .js-tip {
        position: absolute;
        top: calc(100% + 6px);
        left: 0;
        width: 220px;
        padding: 8px 10px;
        border-radius: 6px;
        background: #18181b;
        color: #fafafa;
        pointer-events: none;
        z-index: 40;
      }
      .css-tip { display: none; }
      .tip-wrap:hover .css-tip, .tip-wrap:focus-within .css-tip { display: block; }
    </style></head><body>
      <main>
        <h1>API Tokens</h1>
        <div class="row">
          <div class="tip-wrap" data-tooltip>
            <button type="button" aria-describedby="pure-css-tip">CSS Hint</button>
            <span id="pure-css-tip" class="css-tip" role="tooltip">Pure CSS zero-JS tooltip</span>
          </div>
          <div class="tip-wrap">
            <button id="good-js-btn" type="button" aria-describedby="good-js-tip">JS Hint</button>
            <span id="good-js-tip" class="js-tip" role="tooltip" hidden>Dismissible with Escape</span>
          </div>
        </div>
      </main>
      <script>
        const jb = document.getElementById("good-js-btn");
        const jt = document.getElementById("good-js-tip");
        jb.addEventListener("mouseenter", () => { jt.hidden = false; });
        jb.addEventListener("focus", () => { jt.hidden = false; });
        jb.addEventListener("mouseleave", () => { jt.hidden = true; });
        jb.addEventListener("blur", () => { jt.hidden = true; });
        window.addEventListener("keydown", (e) => {
          if (e.key === "Escape" && !jt.hidden) jt.hidden = true;
        });
      </script>
    </body></html>`;

    const srv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        return new Response(path === "/clean" ? cleanTooltipHtml : brokenTooltipHtml, {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      },
    });
    try {
      const broken = await engine.verify({ url: `http://127.0.0.1:${srv.port}/broken`, viewports: ["1280x800"] });
      const codes = broken.violations.map((v) => v.code);
      expect(codes).toContain("ANCESTOR_CLIPPING");
      expect(codes).toContain("COMPUTED_CONTRAST_FAIL");
      expect(codes).toContain("ESCAPE_NOT_CLOSED");

      const clean = await engine.verify({ url: `http://127.0.0.1:${srv.port}/clean`, viewports: ["1280x800", "375x812"] });
      expect(clean.summary.errorCount).toBe(0);
      expect(clean.summary.warningCount).toBe(0);
    } finally {
      await srv.stop(true);
    }
  }, 30_000);

  test("--cmd + --crawl + --screenshots-dir + --report-html: boots server, auto-crawls same-origin routes, captures open-modal PNG evidence, and tears down server cleanly", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-cmd-crawl-evidence-"));
    const port = await getFreePort();
    const serverScript = join(tmp, "server.mjs");
    const shotsDir = join(tmp, "shots");
    const reportPath = join(tmp, "report.html");

    const sharedHead = `<meta charset="utf-8"><style>${baseCss()}</style>`;
    writeFileSync(
      serverScript,
      `
import { createServer } from "node:http";
const pages = {
  "/": \`<!doctype html><html lang="en"><head><title>Home</title>${sharedHead}</head><body>
    <main>
      <h1>Workspace Home</h1>
      <nav class="row" aria-label="Primary">
        <a href="/settings">Settings</a>
        <a href="/billing">Billing</a>
        <a href="/logout">Logout</a>
        <a href="/invoice.pdf">Download PDF</a>
        <a href="https://example.com/offsite">External</a>
      </nav>
    </main>
  </body></html>\`,
  "/settings": \`<!doctype html><html lang="en"><head><title>Settings</title>${sharedHead}</head><body>
    <main>
      <h1>Workspace Settings</h1>
      <p><a href="/">Back home</a></p>
    </main>
  </body></html>\`,
  "/billing": \`<!doctype html><html lang="en"><head><title>Billing</title>${sharedHead}
    <style>
      .modal-box { position: fixed; inset: 80px auto auto 80px; width: 320px; padding: 20px; background: #ffffff; border: 1px solid #27272a; border-radius: 10px; z-index: 50; }
      .ghost-price { color: #cbd5e1; background: #ffffff; }
    </style>
  </head><body>
    <main>
      <h1>Billing Plan</h1>
      <button id="open-plan" type="button" aria-haspopup="dialog" aria-controls="plan-modal" aria-expanded="false">Upgrade plan</button>
      <div id="plan-modal" class="modal-box" role="dialog" aria-modal="true" aria-label="Upgrade plan" hidden>
        <p class="ghost-price">$49 per month billed annually</p>
        <button id="confirm-btn" type="button">Close preview</button>
      </div>
    </main>
    <script>
      const trig = document.getElementById("open-plan");
      const modal = document.getElementById("plan-modal");
      const closeBtn = document.getElementById("confirm-btn");
      trig.addEventListener("click", () => {
        modal.hidden = false;
        trig.setAttribute("aria-expanded", "true");
        closeBtn.focus();
      });
      window.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && !modal.hidden) {
          modal.hidden = true;
          trig.setAttribute("aria-expanded", "false");
          trig.focus();
        }
      });
      modal.addEventListener("keydown", (e) => {
        if (e.key === "Tab") e.preventDefault();
      });
    </script>
  </body></html>\`,
};
createServer((req, res) => {
  const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
  const html = pages[pathname];
  if (!html) {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found");
    return;
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
}).listen(${port}, "127.0.0.1");
`,
      "utf8"
    );

    const logs: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    };

    let reportSrv: ReturnType<typeof Bun.serve> | null = null;
    try {
      const code = await runCli([
        "verify",
        `http://127.0.0.1:${port}`,
        "--cmd",
        `node ${JSON.stringify(serverScript)}`,
        "--crawl",
        "--max-routes",
        "5",
        "--viewports",
        "1280x800",
        "--screenshots-dir",
        shotsDir,
        "--report-html",
        reportPath,
      ]);
      expect(code).toBe(1);

      // Managed server process must be terminated after runCli completes
      let stillUp = false;
      try {
        await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(400) });
        stillUp = true;
      } catch {
        stillUp = false;
      }
      expect(stillUp).toBe(false);

      const multiReport = JSON.parse(logs.join("\n"));
      const checkedRoutes = multiReport.routes.map((r: { route: string }) => r.route);
      expect(checkedRoutes).toEqual(["/", "/settings", "/billing"]);

      const billingEntry = multiReport.routes.find((r: { route: string }) => r.route === "/billing");
      expect(billingEntry).toBeDefined();
      expect(JSON.stringify(billingEntry.report).length).toBeLessThanOrEqual(7880);
      expect(JSON.stringify(billingEntry.report)).not.toContain("data:image/png;base64,");

      const contrastViolation = billingEntry.report.violations.find(
        (v: { code: string }) => v.code === "COMPUTED_CONTRAST_FAIL"
      );
      expect(contrastViolation).toBeDefined();
      expect(typeof contrastViolation.screenshotPath).toBe("string");
      expect(existsSync(contrastViolation.screenshotPath)).toBe(true);

      const pngBytes = readFileSync(contrastViolation.screenshotPath);
      expect(pngBytes[0]).toBe(0x89);
      expect(pngBytes[1]).toBe(0x50);
      expect(pngBytes[2]).toBe(0x4e);
      expect(pngBytes[3]).toBe(0x47);
      expect(readdirSync(shotsDir).length).toBeGreaterThanOrEqual(1);

      const html = readFileSync(reportPath, "utf8");
      expect((html.match(/<script\b/gi) ?? []).length).toBe(2);
      expect(/<(img|svg|b)\b/i.test(html)).toBe(false);
      expect(html).toContain('class="finding-canvas"');
      expect(html).toContain('data-png="data:image/png;base64,');
      expect(html).toContain("Download Evidence PNG");

      // Self-verify the generated HTML report with embedded visual evidence passes KikuOracleEngine with 0 errors & 0 warnings
      reportSrv = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } }),
      });
      const selfVerify = await engine.verify({
        url: `http://127.0.0.1:${reportSrv.port}/`,
        viewports: ["1280x800", "375x812"],
      });
      expect(selfVerify.summary.errorCount).toBe(0);
      expect(selfVerify.summary.warningCount).toBe(0);
    } finally {
      console.log = origLog;
      if (reportSrv) await reportSrv.stop(true);
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 45_000);

  test("Codex P2 regressions: non-wrapping combobox at last option (ArrowUp), async switch Space timer, and SIGINT detached server teardown", async () => {
    const p2Html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>P2 Regressions</title><style>
      ${baseCss()}
      .cb-wrap { position: relative; width: 260px; margin-bottom: 16px; }
      .listbox { position: absolute; top: 52px; left: 0; width: 260px; background: #ffffff; border: 1px solid #27272a; border-radius: 8px; padding: 6px; z-index: 20; }
      .opt { padding: 8px 10px; border-radius: 6px; color: #09090b; }
      .opt[aria-selected="true"] { background: #1d4ed8; color: #ffffff; }
    </style></head><body>
      <main>
        <h1>Edge Cases</h1>
        <div class="cb-wrap">
          <input id="last-cb" aria-label="Pick release" role="combobox" aria-expanded="false" aria-controls="last-lb" autocomplete="off" />
          <div id="last-lb" class="listbox" role="listbox" aria-label="Releases" hidden>
            <div id="lopt-0" class="opt" role="option" aria-selected="false">v0.0.8</div>
            <div id="lopt-1" class="opt" role="option" aria-selected="false">v0.0.9</div>
            <div id="lopt-2" class="opt" role="option" aria-selected="false">v0.1.0</div>
          </div>
        </div>
        <div class="row">
          <div id="async-350-switch" role="switch" tabindex="0" aria-checked="false" aria-label="Async 350ms">Off</div>
          <div id="async-1500-switch" role="switch" tabindex="0" aria-checked="false" aria-label="Async 1500ms">Off</div>
        </div>
      </main>
      <script>
        // 1. Valid non-wrapping combobox that opens with its LAST option already active
        const cb = document.getElementById("last-cb");
        const lb = document.getElementById("last-lb");
        const opts = Array.from(lb.querySelectorAll('[role="option"]'));
        let idx = opts.length - 1;
        function applyHighlight() {
          opts.forEach((o, i) => o.setAttribute("aria-selected", i === idx ? "true" : "false"));
          cb.setAttribute("aria-activedescendant", opts[idx].id);
        }
        cb.addEventListener("click", () => {
          lb.hidden = false;
          cb.setAttribute("aria-expanded", "true");
          idx = opts.length - 1;
          applyHighlight();
        });
        cb.addEventListener("keydown", (e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            idx = Math.min(opts.length - 1, idx + 1); // non-wrapping clamp at end!
            applyHighlight();
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            idx = Math.max(0, idx - 1);
            applyHighlight();
          } else if (e.key === "Escape") {
            e.preventDefault();
            lb.hidden = true;
            cb.setAttribute("aria-expanded", "false");
          }
        });

        // 2. Switches whose Space handlers toggle asynchronously via setTimeout
        function wireAsyncSwitch(id, delayMs) {
          const el = document.getElementById(id);
          const flip = () => {
            const next = el.getAttribute("aria-checked") !== "true";
            el.setAttribute("aria-checked", next ? "true" : "false");
            el.textContent = next ? "On" : "Off";
          };
          el.addEventListener("click", flip);
          el.addEventListener("keydown", (e) => {
            if (e.key === " ") {
              e.preventDefault();
              setTimeout(flip, delayMs);
            }
          });
        }
        wireAsyncSwitch("async-350-switch", 350);
        wireAsyncSwitch("async-1500-switch", 1500);
      </script>
    </body></html>`;

    const srv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(p2Html, { headers: { "Content-Type": "text/html; charset=utf-8" } }),
    });
    try {
      const report = await engine.verify({
        url: `http://127.0.0.1:${srv.port}/`,
        viewports: ["1280x800"],
        timeoutBudgetMs: 4000,
      });
      expect(report.summary.errorCount).toBe(0);
      expect(report.summary.warningCount).toBe(0);
    } finally {
      await srv.stop(true);
    }

    // 3. POSIX SIGINT kills detached server spawned by withManagedServer
    if (process.platform !== "win32") {
      const tmp = mkdtempSync(join(tmpdir(), "kiku-sigint-srv-"));
      const port = await getFreePort();
      const srvFile = join(tmp, "detached-http.mjs");
      const runnerFile = join(tmp, "runner.ts");
      const serverRunnerPath = join(import.meta.dir, "../src/server-runner.ts");
      writeFileSync(
        srvFile,
        `import { createServer } from "node:http";
createServer((_req, res) => { res.writeHead(200); res.end("ok"); }).listen(${port}, "127.0.0.1");`,
        "utf8"
      );
      writeFileSync(
        runnerFile,
        `import { withManagedServer } from ${JSON.stringify(serverRunnerPath)};
await withManagedServer(
  { url: "http://127.0.0.1:${port}/", command: "node " + ${JSON.stringify(JSON.stringify(srvFile))} },
  async () => {
    console.log("READY");
    await new Promise(() => {});
  }
);`,
        "utf8"
      );
      try {
        const proc = spawn(process.execPath, [runnerFile], { stdio: ["ignore", "pipe", "pipe"] });
        await new Promise<void>((resolveReady, rejectReady) => {
          const timer = setTimeout(() => rejectReady(new Error("Timed out waiting for READY")), 8000);
          proc.stdout?.on("data", (chunk: Buffer) => {
            if (chunk.toString("utf8").includes("READY")) {
              clearTimeout(timer);
              resolveReady();
            }
          });
          proc.once("exit", (code) => {
            clearTimeout(timer);
            rejectReady(new Error(`Runner exited early with ${code}`));
          });
        });

        const aliveBefore = await fetch(`http://127.0.0.1:${port}/`).then((r) => r.ok).catch(() => false);
        expect(aliveBefore).toBe(true);

        proc.kill("SIGINT");
        await new Promise<void>((resolveExit) => {
          const timer = setTimeout(resolveExit, 2000);
          proc.once("exit", () => {
            clearTimeout(timer);
            resolveExit();
          });
        });

        // Give OS 150ms to reap detached group sockets
        await new Promise((r) => setTimeout(r, 150));
        const aliveAfter = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(400) })
          .then(() => true)
          .catch(() => false);
        expect(aliveAfter).toBe(false);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }
  }, 30_000);

  test("Solid 2.0 JSX class + classList={{ ... }} supports 1-way contract checks with 0% FP on conditional branches and extracts utilities", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-solid2-classlist-"));
    try {
      const contract = await parseContractBoundary({ contractInput: { extends: "minimal" } });
      const cleanSolid = join(tmp, "CleanSolid.tsx");
      const brokenSolid = join(tmp, "BrokenSolid.tsx");

      writeFileSync(
        cleanSolid,
        `export function CleanSolid(props: { isRow: () => boolean; active: () => boolean }) {
  return (
    <div
      class="bg-surface-card text-ink-primary p-4"
      classList={{ flex: props.isRow(), block: !props.isRow(), "gap-4": props.active() }}
    >
      Solid 2.0
    </div>
  );
}\n`,
        "utf8"
      );
      writeFileSync(
        brokenSolid,
        `export function BrokenSolid(props: { open: () => boolean }) {
  return (
    <div class="flex p-4" classList={{ block: true, "z-50": props.open() }}>
      Drift
    </div>
  );
}\n`,
        "utf8"
      );

      const cleanCheck = runStaticCheck({ contract, files: [cleanSolid], cwd: tmp, enforcePolicy: true });
      expect(cleanCheck.diagnostics).toEqual([]);

      const brokenCheck = runStaticCheck({ contract, files: [brokenSolid], cwd: tmp, enforcePolicy: true });
      const codes = brokenCheck.diagnostics.map((d) => d.code);
      expect(codes).toContain("CONFLICTING_UTILITY");
      expect(codes).toContain("RAW_ZINDEX_FORBIDDEN");

      const tr = transformSource(readFileSync(cleanSolid, "utf8"), cleanSolid, contract, { cwd: tmp });
      expect(tr.usedUtilities).toContain("bg-surface-card");
      expect(tr.usedUtilities).toContain("flex");
      expect(tr.usedUtilities).toContain("gap-4");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
