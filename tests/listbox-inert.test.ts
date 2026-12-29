import { expect, test } from "bun:test";
import { KikuOracleEngine } from "../src/oracle.ts";
import { chromium } from "playwright-core";
import { BROWSER_PROBE_SCRIPT } from "../src/browser-probe.ts";
import { probeListboxTab } from "../src/listbox-tab.ts";

function picker(mode: string) {
  return `<!doctype html><style>button,li{min-width:70px;min-height:48px}</style>
    <button type="button" id="open" aria-haspopup="listbox" aria-controls="list" aria-expanded="false">Options</button>
    <section id="group"><ul id="list" role="listbox" hidden tabindex="0" aria-activedescendant="first">
      <li id="first" role="option">One</li><li id="second" role="option">Two</li>
    </ul></section><button id="next">Next</button>
    <div id="cover" hidden style="position:fixed;inset:0;background:white;z-index:5"></div>
    <script>
      const mode = ${JSON.stringify(mode)};
      const start = document.querySelector("#open"), panel = document.querySelector("#list");
      const next = document.querySelector("#next"), group = document.querySelector("#group");
      const show = () => {
        panel.hidden = false; start.setAttribute("aria-expanded", "true");
        group.inert = ["broken", "busy", "transition"].includes(mode) || (mode === "mobile" && innerWidth < 600);
        if (mode === "busy") panel.setAttribute("aria-busy", "true");
        if (mode === "covered") document.getElementById("cover").hidden = false;
        if (mode === "transition") setTimeout(() => { group.inert = false; panel.focus() }, 130);
        panel.focus();
      };
      function close() {
        document.getElementById("cover").hidden = true;
        panel.hidden = true; start.setAttribute("aria-expanded", "false"); start.focus();
      }
      start.onclick = () => panel.hidden ? show() : close();
      start.onkeydown = e => {
        if (mode !== "no-reopen" && e.key.startsWith("Arrow")) { e.preventDefault(); show() }
      };
      panel.onkeydown = e => {
        if (e.key === "Escape") { e.preventDefault(); close() }
        if (e.key === "ArrowDown") { e.preventDefault(); panel.setAttribute("aria-activedescendant","second"); }
        if (e.key === "Tab") { e.preventDefault(); if (mode !== "stuck") { close(); next.focus() } }
      };
    </script>`;
}

test("a listbox probe cannot toggle a busy or replacement opener during cleanup", async () => {
  const browser = await chromium.launch();
  try {
    for (const mode of ["busy", "broken"]) {
      const page = await browser.newPage();
      await page.setContent(picker(mode));
      await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
      await page.click("#open");
      await page.evaluate(replace => {
        const opener = document.getElementById("open")!;
        const watch = (button: Element) => button.addEventListener("click",
          () => document.body.setAttribute("data-clicked", "true"));
        watch(opener);
        if (replace) window.addEventListener("keydown", () => {
          const copy = opener.cloneNode(true) as Element;
          watch(copy);
          opener.replaceWith(copy);
        }, { once: true });
      }, mode === "broken");
      expect(await probeListboxTab(page, "#open", "#list", "Tab", false)).toBeUndefined();
      expect(await page.locator("body").getAttribute("data-clicked"), mode).toBeNull();
      await page.close();
    }
  } finally {
    await browser.close();
  }
}, 15_000);

test("a listbox blocked by inert needs a real Tab from the focused options to retire the failure", async () => {
  const engine = new KikuOracleEngine();
  let html = picker("broken");
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0,
    fetch: () => new Response(html, { headers: { "Content-Type": "text/html" } }) });
  const check = (path = "/", viewports = ["900x700"]) => engine.verify({
    url: server.url.origin + path, targetSelector: "#open", viewports, timeoutBudgetMs: 7000,
  });
  try {
    const first = await check();
    expect(first.partial).toBe(false);
    expect(first.violations.map(v => [v.code, v.measured.key, v.measured.role]))
      .toEqual([["KEYBOARD_NAV_BROKEN", "Tab", "listbox"]]);
    const violation = first.violations[0]!;
    expect(violation.fixHint.suggestedActions.join(" ")).toContain("inert");
    expect(violation.statePath.at(-1)).toBe("Tab");
    for (const mode of ["busy", "stuck", "no-reopen"]) {
      html = picker(mode);
      const missed = await check();
      expect(missed.violations.some(v => v.measured.inert), mode).toBe(false);
      expect(missed.violations.some(v => v.code === "OVERLAY_OCCLUDED"), mode).toBe(false);
      expect(missed.partialReasons, mode).toContain("overlay-recheck-incomplete");
      expect(missed.delta).toBeUndefined();
    }
    html = picker("broken");
    expect((await check()).delta?.remaining).toEqual([violation.id]);
    html = picker("fixed");
    const repaired = await check();
    expect(repaired.partial).toBe(false);
    expect(repaired.violations).toEqual([]);
    expect(repaired.delta).toEqual({ fixed: [violation.id], remaining: [], newlyIntroduced: [] });
    html = picker("transition");
    expect((await check("/transition")).violations).toEqual([]);
    html = picker("busy");
    const busy = await check("/pending");
    expect(busy.partialReasons).toContain("widget-unavailable");
    expect(busy.violations).toEqual([]);
    html = picker("covered");
    const covered = await check("/layer");
    expect(covered.violations.some(v => v.code === "OVERLAY_OCCLUDED" && v.target.selector === "#list")).toBe(true);
    html = picker("busy");
    const uncertain = await check("/layer");
    expect(uncertain.partial).toBe(true);
    expect(uncertain.delta).toBeUndefined();
    html = picker("broken");
    const both = await check("/both", ["900x700", "390x760"]);
    expect(both.partial).toBe(false);
    expect(both.violations[0]?.viewport).toBe("900x700,390x760");
    expect(both.violations.map(v => v.code)).toEqual(["KEYBOARD_NAV_BROKEN"]);
  } finally {
    server.stop(true);
    await engine.close();
  }
}, 45_000);

for (const initial of ["mobile", "broken"]) {
  test(`a ${initial} inert listbox needs a successful Tab at every affected width`, async () => {
    let html = picker(initial);
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0,
      fetch: () => new Response(html, { headers: { "Content-Type": "text/html" } }) });
    const engine = new KikuOracleEngine();
    const check = () => engine.verify({ url: server.url.href, targetSelector: "#open" });
    try {
      const first = await check();
      expect(first.partial).toBe(false);
      expect(first.violations.map(v => v.code)).toEqual(["KEYBOARD_NAV_BROKEN"]);
      const { id, viewport } = first.violations[0]!;
      expect(viewport).toBe(initial === "mobile" ? "375x812" : "1280x800,375x812");
      html = picker(initial === "mobile" ? "fixed" : "mobile");
      const after = await check();
      expect(after.partial).toBe(false);
      if (initial === "mobile") {
        expect(after.violations).toEqual([]);
        expect(after.delta).toEqual({ fixed: [id], remaining: [], newlyIntroduced: [] });
      } else {
        expect(after.violations.map(v => v.viewport)).toEqual(["375x812"]);
        expect(after.delta).toEqual({ fixed: [], remaining: [id], newlyIntroduced: [] });
      }
    } finally {
      server.stop(true);
      await engine.close();
    }
  }, 20_000);
}

test("an inconclusive inert listbox inside a modal cannot silently pass", async () => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
    const html = picker(new URL(req.url).pathname.slice(1))
      .replace("<button", '<button id="launch" aria-haspopup="dialog" onclick="sheet.showModal()">Launch</button><dialog id="sheet"><button')
      .replace("<script>", "</dialog><script>");
    return new Response(html, { headers: { "Content-Type": "text/html" } });
  } });
  const engine = new KikuOracleEngine();
  const check = (mode: string) => engine.verify({ url: server.url.href + mode, targetSelector: "#launch", viewports: ["900x700"] });
  try {
    const broken = await check("broken");
    expect(broken.partial).toBe(true);
    expect(broken.partialReasons).toContain("widget-unavailable");
    const fixed = await check("fixed");
    expect(fixed.partial).toBe(false);
    expect(fixed.violations).toEqual([]);
  } finally {
    server.stop(true);
    await engine.close();
  }
}, 15_000);
