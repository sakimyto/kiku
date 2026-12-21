import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import * as playwright from "playwright-core";
import { BROWSER_PROBE_SCRIPT } from "../src/browser-probe.ts";
import { probeListboxKeyboardOpen } from "../src/listbox-reopen.ts";
import { KikuOracleEngine } from "../src/oracle.ts";

type FixtureKind =
  | "faulty"
  | "repaired"
  | "preselected"
  | "sync"
  | "empty"
  | "css-only"
  | "down-only"
  | "activedescendant-on-trigger"
  | "delayed-180ms"
  | "multiselect"
  | "arrowdown-opener-faulty"
  | "button-combobox"
  | "dynamic-portal"
  | "broken-button-no-arrow"
  | "broken-input-combobox-no-arrow";

function listboxFixture(kind: FixtureKind) {
  if (kind === "broken-input-combobox-no-arrow") {
    return `<!doctype html><html lang="en"><head><title>${kind}</title><style>
      body{background:#fff;color:#111}input{min-width:160px;min-height:44px;border:1px solid #111;background:#fff;color:#111}
      [role=listbox]{position:absolute;background:#fff;border:1px solid #111;padding:4px;margin:0;list-style:none;min-width:160px}
      [role=option]{min-height:28px;padding:4px 8px}
    </style></head><body><main>
      <input id="start" role="combobox" aria-label="Search" aria-expanded="false" aria-controls="panel" value="">
      <ul id="panel" role="listbox" hidden>
        <li id="opt-1" role="option" aria-selected="false">One</li>
        <li id="opt-2" role="option" aria-selected="false">Two</li>
      </ul>
      <script>
        const cb = document.querySelector("#start"), panel = document.querySelector("#panel");
        cb.addEventListener("click", () => {
          panel.hidden = false;
          cb.setAttribute("aria-expanded", "true");
        });
        document.addEventListener("keydown", e => {
          if (e.key === "Escape" && !panel.hidden) {
            panel.hidden = true;
            cb.setAttribute("aria-expanded", "false");
            cb.focus();
          }
        });
      </script>
    </main></body></html>`;
  }
  const isButtonCombobox = kind === "button-combobox";
  const isDynamicPortal = kind === "dynamic-portal";
  const isMultiselect = kind === "multiselect";
  return `<!doctype html><html lang="en"><head><title>Listbox ${kind}</title><style>
    body{background:#fff;color:#111}button{min-width:96px;min-height:48px;border:1px solid #111;background:#fff;color:#111}
    button:focus-visible,[role=listbox]:focus-visible{outline:3px solid #005fcc;outline-offset:2px}
    [role=listbox]{position:absolute;background:#fff;border:1px solid #111;padding:4px;margin:0;list-style:none;min-width:96px}
    [role=option]{min-height:28px;padding:4px 8px}
    [role=option].css-active{background:#dbeafe}
  </style></head><body><main>
    <button id="start" type="button"${isButtonCombobox ? ' role="combobox"' : ""} aria-haspopup="listbox"${isDynamicPortal ? "" : ' aria-controls="panel"'} aria-expanded="false">Select</button>
    ${isDynamicPortal ? "" : `<ul id="panel" role="listbox" tabindex="-1"${isMultiselect ? ' aria-multiselectable="true"' : ""} hidden></ul>`}
    <script>
      const kind = ${JSON.stringify(kind)};
      const trigger = document.querySelector("#start");
      let panel = document.querySelector("#panel");
      let portalSeq = 0;
      function mount(targetPanel) {
        if (kind === "empty" || targetPanel.children.length) return;
        for (const [index, label] of ["First", "Second", "Third"].entries()) {
          const option = document.createElement("li");
          option.id = (targetPanel.id || "opt") + "-option-" + (index + 1);
          option.setAttribute("role", "option");
          option.textContent = label;
          if (kind === "preselected" && index === 1) option.setAttribute("aria-selected", "true");
          targetPanel.append(option);
        }
      }
      function activate(position) {
        if (!panel || kind === "empty" || kind === "css-only" || kind === "broken-button-no-arrow") return;
        const option = position === "last" ? panel.lastElementChild : panel.firstElementChild;
        if (!option) return;
        for (const item of panel.querySelectorAll("[data-active]")) item.removeAttribute("data-active");
        if (kind === "activedescendant-on-trigger") {
          trigger.setAttribute("aria-activedescendant", option.id);
        } else {
          panel.setAttribute("aria-activedescendant", option.id);
          option.setAttribute("data-active", "");
        }
      }
      function shouldActivateOnOpen(key) {
        if (kind === "empty" || kind === "css-only" || kind === "preselected" || kind === "multiselect" || kind === "broken-button-no-arrow") return false;
        if (!key) return true;
        if (kind === "faulty" || kind === "arrowdown-opener-faulty" || kind === "button-combobox" || kind === "dynamic-portal") return false;
        if (kind === "down-only" && key === "ArrowDown") return false;
        return true;
      }
      function open(key) {
        if (panel && !panel.hidden) return;
        if (kind === "dynamic-portal") {
          panel = document.createElement("ul");
          panel.id = "portal-" + (++portalSeq);
          panel.setAttribute("role", "listbox");
          panel.tabIndex = -1;
          document.querySelector("main").append(panel);
          trigger.setAttribute("aria-controls", panel.id);
        } else {
          panel.hidden = false;
        }
        trigger.setAttribute("aria-expanded", "true");
        panel.focus();
        const finish = () => {
          if (!panel || panel.hidden) return;
          mount(panel);
          if (kind === "delayed-180ms" && key) {
            setTimeout(() => {
              if (panel && !panel.hidden) activate(key === "ArrowUp" ? "last" : "first");
            }, 180);
            return;
          }
          if (shouldActivateOnOpen(key)) activate(key === "ArrowUp" ? "last" : "first");
        };
        if (kind === "sync") finish();
        else requestAnimationFrame(finish);
      }
      function close() {
        if (!panel) return;
        if (kind === "dynamic-portal") {
          panel.remove();
          panel = null;
          trigger.removeAttribute("aria-controls");
        } else {
          panel.hidden = true;
          panel.replaceChildren();
          panel.removeAttribute("aria-activedescendant");
        }
        trigger.removeAttribute("aria-activedescendant");
        trigger.setAttribute("aria-expanded", "false");
        trigger.focus();
      }
      trigger.addEventListener("click", () => open());
      trigger.addEventListener("keydown", event => {
        if (kind === "arrowdown-opener-faulty") {
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          open(event.key);
          return;
        }
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        open(event.key);
      });
      document.addEventListener("keydown", event => {
        if (!panel || panel.hidden) return;
        if ((event.key === "ArrowUp" || event.key === "ArrowDown") && panel.contains(event.target)) {
          event.preventDefault();
          if (kind === "broken-button-no-arrow") return;
          if (kind === "css-only") panel.firstElementChild?.classList.add("css-active");
          else activate(event.key === "ArrowUp" ? "last" : "first");
        }
        if (event.key === "Escape") {
          event.preventDefault();
          close();
        }
      });
    </script>
  </main></body></html>`;
}

type Expected = {
  reopenKey: string | null;
  anyKeyboardNav?: boolean;
  selector?: string;
};

const cases: Array<[FixtureKind, Expected]> = [
  ["faulty", { reopenKey: "ArrowUp" }],
  ["repaired", { reopenKey: null }],
  ["preselected", { reopenKey: null }],
  ["sync", { reopenKey: null }],
  ["empty", { reopenKey: null }],
  ["css-only", { reopenKey: null, anyKeyboardNav: true }],
  ["down-only", { reopenKey: "ArrowDown" }],
  ["activedescendant-on-trigger", { reopenKey: null }],
  ["delayed-180ms", { reopenKey: null }],
  ["multiselect", { reopenKey: null }],
  ["arrowdown-opener-faulty", { reopenKey: "ArrowDown" }],
  ["button-combobox", { reopenKey: "ArrowUp" }],
  ["dynamic-portal", { reopenKey: "ArrowUp", selector: "#portal-2" }],
  ["broken-button-no-arrow", { reopenKey: null, anyKeyboardNav: true }],
  ["broken-input-combobox-no-arrow", { reopenKey: null, anyKeyboardNav: true }],
];

for (const browser of ["chromium", "firefox", "webkit"] as const) {
  if (browser !== "chromium" && !existsSync(playwright[browser].executablePath()) && process.env.CI_ALL_ENGINES !== "1") continue;
  test(`${browser}: a short observation budget cannot prove a missing active option`, async () => {
    const instance = await playwright[browser].launch();
    try {
      const page = await instance.newPage();
      await page.setContent(listboxFixture("delayed-180ms"));
      await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
      await page.focus("#start");
      for (const initialBudget of [350, 550]) {
        let budget = initialBudget;
        const result = await probeListboxKeyboardOpen(page, "#start", "#panel", () => {
          const remaining = budget;
          budget = 350;
          return remaining;
        });
        expect(result.status).toBe("inconclusive");
        expect(await page.getAttribute("#start", "aria-expanded")).toBe("false");
        expect(await page.evaluate(() => document.activeElement?.id)).toBe("start");
      }
    } finally {
      await instance.close();
    }
  }, 30_000);

  test(`${browser}: keyboard-opened listboxes require an active option only with a witness`, async () => {
    const engine = new KikuOracleEngine({ browser });
    let partialStep = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname.slice(1);
        if (path === "partial-delta") {
          const kind = partialStep++ === 0 ? "faulty" : "down-only";
          return new Response(listboxFixture(kind), { headers: { "content-type": "text/html" } });
        }
        return new Response(listboxFixture(path as FixtureKind), { headers: { "content-type": "text/html" } });
      },
    });
    try {
      for (const [kind, expected] of cases) {
        const report = await engine.verify({
          url: `${server.url.origin}/${kind}`,
          targetSelector: "#start",
          viewports: ["900x700"],
          timeoutBudgetMs: 6500,
        });
        const detail = JSON.stringify({ browser, kind, partial: report.partialReasons, violations: report.violations });
        expect(report.partial, detail).toBe(false);
        const found = report.violations.filter(
          v => v.code === "KEYBOARD_NAV_BROKEN" && v.target.role === "listbox" && Boolean(v.measured.witnessKey)
        );
        if (expected.reopenKey) {
          expect(report.violations, detail).toHaveLength(1);
          expect(found, detail).toHaveLength(1);
          expect(found[0]?.measured.key, detail).toBe(expected.reopenKey);
          expect(found[0]?.measured.witnessKey, detail).toBe("ArrowDown");
          expect(found[0]?.fixHint.suggestedActions[0], detail).toContain("opens a collapsed listbox");
          if (expected.selector) expect(found[0]?.target.selector, detail).toBe(expected.selector);
        } else if (expected.anyKeyboardNav) {
          expect(found, detail).toEqual([]);
          expect(report.violations.some(v => v.code === "KEYBOARD_NAV_BROKEN"), detail).toBe(true);
        } else {
          expect(report.violations, detail).toEqual([]);
        }
      }

      const first = await engine.verify({
        url: `${server.url.origin}/partial-delta`,
        targetSelector: "#start",
        viewports: ["900x700"],
        timeoutBudgetMs: 6500,
      });
      const second = await engine.verify({
        url: `${server.url.origin}/partial-delta`,
        targetSelector: "#start",
        viewports: ["900x700"],
        timeoutBudgetMs: 6500,
      });
      const deltaDetail = JSON.stringify({ browser, first: first.violations, second: second.violations, delta: second.delta });
      expect(first.violations, deltaDetail).toHaveLength(1);
      expect(second.violations, deltaDetail).toHaveLength(1);
      expect(second.violations[0]?.id, deltaDetail).toBe(first.violations[0]?.id);
      expect(second.delta, deltaDetail).toEqual({
        fixed: [],
        remaining: [first.violations[0]!.id],
        newlyIntroduced: [],
      });
    } finally {
      await engine.close();
      server.stop(true);
    }
  }, 60_000);
}

for (const browser of ["chromium", "firefox", "webkit"] as const) {
  if (browser !== "chromium" && !existsSync(playwright[browser].executablePath()) && process.env.CI_ALL_ENGINES !== "1") continue;
  test(`${browser}: WebKit Space fallback never submits form buttons or scrolls link triggers`, async () => {
    const engine = new KikuOracleEngine({ browser });
    let submitHits = 0;
    let anchorScrollY = 0;
    const formHtml = `<!doctype html><html lang="en"><head><title>Form listbox button</title><style>
      body{background:#fff;color:#111}button{min-width:96px;min-height:48px;border:1px solid #111;background:#fff;color:#111}
    </style></head><body><main>
      <form id="f" action="/submitted">
        <button id="start" aria-haspopup="listbox" aria-controls="panel" aria-expanded="false">Submit Select</button>
      </form>
      <ul id="panel" role="listbox" tabindex="-1" hidden><li role="option">One</li></ul>
      <script>
        const btn = document.querySelector("#start");
        btn.addEventListener("keydown", e => { if (e.key === "Enter") e.preventDefault(); });
        btn.addEventListener("click", e => e.preventDefault());
      </script>
    </main></body></html>`;
    const linkHtml = `<!doctype html><html lang="en"><head><title>Link listbox trigger</title><style>
      body{background:#fff;color:#111}a{display:inline-block;min-width:96px;min-height:48px;border:1px solid #111;background:#fff;color:#111}
      .spacer{height:3000px}
    </style></head><body><main>
      <a id="start" tabindex="0" aria-haspopup="listbox" aria-controls="panel" aria-expanded="false">Link Select</a>
      <ul id="panel" role="listbox" tabindex="-1" hidden><li role="option">One</li></ul>
      <div class="spacer"></div>
      <script>
        const link = document.querySelector("#start");
        link.addEventListener("keydown", e => { if (e.key === "Enter") e.preventDefault(); });
        window.addEventListener("scroll", () => fetch("/scrolled?y=" + Math.round(window.scrollY)).catch(() => {}));
      </script>
    </main></body></html>`;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/submitted") {
          submitHits++;
          return new Response("<!doctype html><html><title>Submitted</title><body>Done</body></html>", {
            headers: { "content-type": "text/html" },
          });
        }
        if (url.pathname === "/scrolled") {
          anchorScrollY = Math.max(anchorScrollY, Number(url.searchParams.get("y") || "0"));
          return new Response("ok");
        }
        return new Response(url.pathname === "/link" ? linkHtml : formHtml, {
          headers: { "content-type": "text/html" },
        });
      },
    });
    try {
      await engine.verify({ url: `${server.url.origin}/form`, targetSelector: "#start", viewports: ["900x700"], timeoutBudgetMs: 6500 });
      await engine.verify({ url: `${server.url.origin}/link`, targetSelector: "#start", viewports: ["900x700"], timeoutBudgetMs: 6500 });
      expect(submitHits).toBe(0);
      expect(anchorScrollY).toBe(0);
    } finally {
      await engine.close();
      server.stop(true);
    }
  }, 60_000);
}
