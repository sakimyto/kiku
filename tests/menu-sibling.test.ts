// SPDX-License-Identifier: MIT
import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { BROWSER_PROBE_SCRIPT } from "../src/browser-probe.ts";
import { probeMenuSibling } from "../src/menu-sibling.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { prepareActionReview, reviewActions } from "../src/action-review.ts";

function menus(mode: string) {
  const trigger = (id: string) => `<button type="button" id="${id}" aria-haspopup="menu"
    aria-expanded="false" aria-controls="${id}-panel">Tools ${id}</button>`;
  const panel = (id: string) => `<div hidden id="${id}-panel" role="menu" tabindex="-1">
    <button role="menuitem">Alpha</button><button role="menuitem">Bravo</button></div>`;
  return `<!doctype html><style>button{height:48px;min-width:90px}</style>
    ${trigger("first")}${mode === "single" ? "" : trigger("second")}${panel("first")}${panel("second")}
    <script>
    const mode = ${JSON.stringify(mode)};
    const savedRaf = window.requestAnimationFrame.bind(window);
    const first = document.querySelector("#first"), second = document.querySelector("#second");
    const panel = button => document.getElementById(button.getAttribute("aria-controls"));
    if(mode.startsWith("menuitem")) {
      for(const item of panel(first).children) {
        item.setAttribute("role", mode);
        item.setAttribute("aria-checked", "false");
      }
      panel(first).style.cssText = "position:absolute;top:8px;left:100px;z-index:1;background:white";
    }
    if(mode === "ticker" || mode === "moving") {
      requestAnimationFrame(function tick() { requestAnimationFrame(tick); });
    }
    if(mode === "nested") panel(first).append(second);
    if(mode === "busy") second.setAttribute("aria-busy","true");
    if(mode === "inert") second.inert = true;
    if(mode === "disabled") second.disabled = true;
    if(mode === "changed") second.id = "replacement";
    function closeMenu(button) {
      button.setAttribute("aria-expanded","false");
      panel(button).hidden = true;
    }
    for(const button of document.querySelectorAll("[aria-haspopup]")) {
      const list = panel(button);
      button.onclick = () => {
        if(button === second && !panel(first).hidden) {
          if(mode === "fixed" || mode === "changed") closeMenu(first);
          if(mode === "saved-raf" || mode === "interval") {
            let frames = 24;
            function fade() {
              panel(first).style.opacity = String(--frames / 24);
              if(!frames) {
                clearInterval(timer);
                closeMenu(first);
              } else if(mode === "saved-raf") savedRaf(fade);
            }
            const timer = mode === "interval" ? setInterval(fade, 16) : undefined;
            if(mode === "saved-raf") savedRaf(fade);
          }
          if(mode === "handoff") {
            let frames = 3;
            requestAnimationFrame(function tick() {
              if(--frames) requestAnimationFrame(tick);
              else setTimeout(() => closeMenu(first), 300);
            });
          }
          if(mode === "click-ticker") requestAnimationFrame(function tick() { requestAnimationFrame(tick); });
          if(mode === "nudge") panel(first).style.transform = "translateX(1px)";
          if(mode.startsWith("raf-")) {
            let frames = Number(mode.slice(4));
            requestAnimationFrame(function tick() {
              if(--frames) requestAnimationFrame(tick);
              else closeMenu(first);
            });
          }
          if(mode === "moving") requestAnimationFrame(() => panel(first).style.opacity = "0.5");
          if(mode === "late") setTimeout(()=>closeMenu(first), 850);
          if(mode === "navigate") location.hash = "another";
          if(mode === "reload") return location.reload();
        }
        button.setAttribute("aria-expanded","true");
        list.hidden = false; list.focus();
      };
      list.onkeydown = e => {
        if(e.key === "ArrowDown") list.firstElementChild.focus();
        if(e.key === "Escape"){ closeMenu(button); button.focus(); }
      };
    }
    </script>`;
}

test("clicking a sibling menu needs both open panels and a repair on the same pair", async () => {
  let mode = "broken";
  const serve = (read: () => string) => Bun.serve({ hostname: "127.0.0.1", port: 0,
    fetch: () => new Response(menus(read()), { headers: { "Content-Type": "text/html" } }) });
  const server = serve(() => mode);
  const base = serve(() => "broken");
  const engine = new KikuOracleEngine();
  const options = { url: server.url.href, viewports: ["900x700"], timeoutBudgetMs: 8000 };
  try {
    const before = await engine.verify(options);
    expect(before.partial).toBe(false);
    expect(before.violations.map(v => [v.code, v.measured.key, v.measured.siblingMenusOpen]))
      .toEqual([["INVALID_ARIA_STATE", "click", 2]]);
    expect(before.violations[0]!.fixHint.suggestedActions.join(" ")).toContain("aria-expanded");
    for (mode of ["single", "changed", "busy", "late"]) {
      const missing = await engine.verify(options);
      expect(missing.partialReasons, mode).toContain("overlay-recheck-incomplete");
      expect(missing.delta, mode).toBeUndefined();
    }
    mode = "fixed";
    const after = await engine.verify(options);
    expect(after.partial).toBe(false);
    expect(after.violations).toEqual([]);
    expect(after.delta).toEqual({ fixed: [before.violations[0]!.id], remaining: [], newlyIntroduced: [] });
    const review = await reviewActions(engine, options, prepareActionReview(server.url.href, base.url.href));
    expect(review.actionReview?.checks.filter(row => row.outcome === "fixed").map(row => row.action))
      .toEqual(["Click switches sibling menu"]);
    for (mode of ["single", "nested", "disabled", "inert", "busy", "navigate", "reload", "late"]) {
      const result = await engine.verify({ ...options, url: server.url.href + mode });
      expect(result.violations.filter(v => v.measured.siblingMenusOpen), mode).toEqual([]);
    }
  } finally {
    await engine.close();
    server.stop(true);
    base.stop(true);
  }
}, 65_000);

const stillOpen = ["ticker", "click-ticker", "nudge"];
for (const mode of [
  "raf-18", "raf-24", "raf-40", "moving", "menuitemradio", "menuitemcheckbox",
  "saved-raf", "interval", "handoff", ...stillOpen,
]) {
  test(`sibling menu checks settle and release the next trigger (${mode})`, async () => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0,
      fetch: () => new Response(menus(mode), { headers: { "Content-Type": "text/html" } }) });
    const engine = new KikuOracleEngine();
    try {
      const report = await engine.verify({ url: server.url.href, viewports: ["900x700"], timeoutBudgetMs: 8000 });
      expect(report.partialReasons ?? []).not.toContain("trigger-click-failed");
      expect(report.partial).toBe(false);
      expect(report.violations.map(v => [v.code, v.measured.siblingMenusOpen]))
        .toEqual(stillOpen.includes(mode) ? [["INVALID_ARIA_STATE", 2]] : []);
    } finally {
      await engine.close();
      server.stop(true);
    }
  }, 12_000);
}

test("Escape closes an overlapping first menu even when item discovery is inconclusive", async () => {
  const browser = await chromium.launch();
  try {
    for (const mode of ["menuitemradio", "menuitemcheckbox", "menuitem-unknown"]) {
      const page = await browser.newPage();
      await page.setContent(menus(mode));
      await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
      await page.locator("#first").click();
      expect(await page.locator("#first-panel").isVisible(), mode).toBe(true);
      await page.keyboard.press("Escape");
      await probeMenuSibling(page, "#first", "#first-panel", ["#second"]);
      expect(await page.locator("#first-panel").isHidden(), mode).toBe(true);
      expect(await page.locator("#first").getAttribute("aria-expanded"), mode).toBe("false");
    }
  } finally {
    await browser.close();
  }
}, 10_000);

test("a cancelled or rejected animation frame leaves the next sibling check usable", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(menus("menuitemradio"));
    await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
    const restored = await page.evaluateHandle(() => {
      window.__kikuKeyProbeControl = () => ({ scheduled: 0, pending: 0 });
      const menu = document.getElementById("first-panel")!;
      menu.style.position = "static";
      const request = window.requestAnimationFrame;
      const cancel = window.cancelAnimationFrame;
      let reject = "";
      const schedule = window.requestAnimationFrame = (callback: FrameRequestCallback) => {
        if (reject === "request") throw new Error("request");
        return request(callback);
      };
      const unschedule = window.cancelAnimationFrame = (id: number) => {
        if (reject === "cancel") throw new Error("cancel");
        cancel(id);
      };
      document.getElementById("second")!.addEventListener("click", () => {
        reject = menu.dataset.reject!;
        menu.style.opacity = menu.style.opacity === "0.9" ? "1" : "0.9";
        try {
          cancelAnimationFrame(requestAnimationFrame(() => {}));
          menu.dataset.outcome = "cancelled";
        } catch (error) {
          menu.dataset.outcome = (error as Error).message;
        } finally {
          reject = "";
        }
      });
      return () => window.requestAnimationFrame === schedule && window.cancelAnimationFrame === unschedule;
    });
    for (const outcome of ["request", "cancel", "cancelled"]) {
      await page.locator("#first-panel").evaluate((el, value) => {
        el.setAttribute("data-reject", value);
        for (const item of el.children) item.setAttribute("role", value === "cancel" ? "menuitemcheckbox" : "menuitemradio");
      }, outcome);
      const result = await probeMenuSibling(page, "#first", "#first-panel", ["#second"]);
      expect(await restored.evaluate(check => check())).toBe(true);
      expect(await page.locator("#first-panel").getAttribute("data-outcome")).toBe(outcome);
      expect(result?.broken).toBe(true);
      expect(await page.getByRole("menu").count()).toBe(0);
    }
  } finally {
    await browser.close();
  }
}, 10_000);
