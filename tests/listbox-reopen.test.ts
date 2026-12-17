import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import * as playwright from "playwright-core";
import { KikuOracleEngine } from "../src/oracle.ts";

type FixtureKind = "faulty" | "repaired" | "preselected" | "sync" | "empty" | "css-only" | "down-only";

function listboxFixture(kind: FixtureKind) {
  return `<!doctype html><html lang="en"><head><title>Listbox ${kind}</title><style>
    body{background:#fff;color:#111}button{min-width:96px;min-height:48px;border:1px solid #111;background:#fff;color:#111}
    button:focus-visible,[role=listbox]:focus-visible{outline:3px solid #005fcc;outline-offset:2px}
    [role=listbox]{position:absolute;background:#fff;border:1px solid #111;padding:4px;margin:0;list-style:none;min-width:96px}
    [role=option]{min-height:28px;padding:4px 8px}
    [role=option].css-active{background:#dbeafe}
  </style></head><body><main>
    <button id="start" type="button" aria-haspopup="listbox" aria-controls="panel" aria-expanded="false">Select</button>
    <ul id="panel" role="listbox" tabindex="-1" hidden></ul>
    <script>
      const kind = ${JSON.stringify(kind)};
      const trigger = document.querySelector("#start"), panel = document.querySelector("#panel");
      function mount() {
        if (kind === "empty" || panel.children.length) return;
        for (const [index, label] of ["First", "Second", "Third"].entries()) {
          const option = document.createElement("li");
          option.id = "option-" + (index + 1);
          option.setAttribute("role", "option");
          option.textContent = label;
          if (kind === "preselected" && index === 1) option.setAttribute("aria-selected", "true");
          panel.append(option);
        }
      }
      function activate(position) {
        if (kind === "empty" || kind === "css-only") return;
        const option = position === "last" ? panel.lastElementChild : panel.firstElementChild;
        if (!option) return;
        for (const item of panel.querySelectorAll("[data-active]")) item.removeAttribute("data-active");
        panel.setAttribute("aria-activedescendant", option.id);
        option.setAttribute("data-active", "");
      }
      function shouldActivateOnOpen(key) {
        if (kind === "empty" || kind === "css-only" || kind === "preselected") return false;
        if (!key) return true;
        if (kind === "faulty") return false;
        if (kind === "down-only" && key === "ArrowDown") return false;
        return true;
      }
      function open(key) {
        if (!panel.hidden) return;
        panel.hidden = false;
        trigger.setAttribute("aria-expanded", "true");
        panel.focus();
        const finish = () => {
          if (panel.hidden) return;
          mount();
          if (shouldActivateOnOpen(key)) activate(key === "ArrowUp" ? "last" : "first");
        };
        if (kind === "sync") finish();
        else requestAnimationFrame(finish);
      }
      function close() {
        panel.hidden = true;
        panel.replaceChildren();
        panel.removeAttribute("aria-activedescendant");
        trigger.setAttribute("aria-expanded", "false");
        trigger.focus();
      }
      trigger.addEventListener("click", () => open());
      trigger.addEventListener("keydown", event => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        open(event.key);
      });
      document.addEventListener("keydown", event => {
        if (panel.hidden) return;
        if ((event.key === "ArrowUp" || event.key === "ArrowDown") && panel.contains(event.target)) {
          event.preventDefault();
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

const cases: Array<[FixtureKind, string | null]> = [
  ["faulty", "ArrowUp"],
  ["repaired", null],
  ["preselected", null],
  ["sync", null],
  ["empty", null],
  ["css-only", null],
  ["down-only", "ArrowDown"],
];

for (const browser of ["chromium", "firefox", "webkit"] as const) {
  if (browser !== "chromium" && !existsSync(playwright[browser].executablePath()) && process.env.CI_ALL_ENGINES !== "1") continue;
  test(`${browser}: keyboard-opened listboxes require an active option only with a witness`, async () => {
    const engine = new KikuOracleEngine({ browser });
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const kind = new URL(req.url).pathname.slice(1) as FixtureKind;
        return new Response(listboxFixture(kind), { headers: { "content-type": "text/html" } });
      },
    });
    try {
      for (const [kind, expectedKey] of cases) {
        const report = await engine.verify({
          url: `${server.url.origin}/${kind}`,
          targetSelector: "#start",
          viewports: ["900x700"],
          timeoutBudgetMs: 6500,
        });
        const detail = JSON.stringify({ browser, kind, partial: report.partialReasons, violations: report.violations });
        expect(report.partial, detail).toBe(false);
        const found = report.violations.filter(v => v.code === "KEYBOARD_NAV_BROKEN" && v.target.role === "listbox");
        if (expectedKey) {
          expect(report.violations, detail).toHaveLength(1);
          expect(found, detail).toHaveLength(1);
          expect(found[0]?.measured.key, detail).toBe(expectedKey);
          expect(found[0]?.measured.witnessKey, detail).toBe("ArrowDown");
          expect(found[0]?.fixHint.suggestedActions[0], detail).toContain("opens a collapsed listbox");
        } else {
          expect(report.violations, detail).toEqual([]);
        }
      }
    } finally {
      await engine.close();
      server.stop(true);
    }
  }, 60_000);
}
