import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as playwright from "playwright-core";
import { BROWSER_PROBE_SCRIPT } from "../src/browser-probe.ts";
import { KikuOracleEngine } from "../src/oracle.ts";

const pageStyle = `body{margin:0;background:white;color:black}
  button{position:absolute;left:40px;top:12px;width:120px;height:40px;background:white;color:black}
  button:focus-visible{outline:3px solid #0059be;outline-offset:2px}
  #bar{position:fixed;inset:0 0 auto;height:72px;background:#163928;z-index:4}`;

const cases = [
  ["opaque", "", true],
  ["rounded far corners", "border-radius:24px", true],
  ["translated solid cover", "transform:translateY(-3px)", true],
  ["opaque focus-only bar", "position:absolute}body:focus-within #bar{position:fixed", true],
  ["transparent", "background:transparent", false],
  ["translucent background", "background:rgb(0 0 0 / 90%)", false],
  ["translucent group", "opacity:.94", false],
  ["unpainted padding", "background-clip:content-box;padding-left:200px", false],
  ["transparent border", "background-clip:padding-box;border-left:180px solid transparent", false],
  ["text only", "background-clip:text", false],
  ["opacity filter", "filter:opacity(.1)", false],
  ["mask", "mask-image:linear-gradient(transparent,transparent)", false],
  ["ancestor mask", "}#wrapper{mask-image:linear-gradient(transparent,transparent)", false],
  ["ancestor filter", "}#wrapper{filter:opacity(.2)", false],
  ["blending", "mix-blend-mode:screen", false],
  ["one pixel exposed", "height:51px", false],
  ["behind the button", "z-index:-1", false],
  ["unpainted canvas", "background:none", false],
] as const;

for (const browser of ["chromium", "firefox", "webkit"] as const) {
  const available = existsSync(playwright[browser].executablePath());
  test.skipIf(!available && process.env.CI_ALL_ENGINES !== "1")(`${browser} requires opaque paint over the full keyboard target`, async () => {
    const engine = await playwright[browser].launch();
    try {
      const page = await engine.newPage({ viewport: { width: 800, height: 600 } });
      await page.setContent(`<!doctype html><style>${pageStyle}</style><style id="variant"></style>
        <button id="buy">Checkout</button><div id="wrapper"></div>`);
      await page.evaluate(BROWSER_PROBE_SCRIPT);
      for (const [name, css, covered] of cases) {
        await page.evaluate(({ css, canvas }) => {
          document.querySelector<HTMLElement>("#buy")!.blur();
          const bar = document.createElement(canvas ? "canvas" : "div");
          bar.id = "bar";
          document.querySelector("#wrapper")!.replaceChildren(bar);
          document.querySelector("#variant")!.textContent = "#bar{" + css + "}";
          window.__kikuProbe.listFocusablePreFocus();
          document.querySelector<HTMLElement>("#buy")!.focus();
        }, { css, canvas: name === "unpainted canvas" });
        const snap = await page.evaluate(() => window.__kikuProbe.captureActiveFocusVisual());
        expect(snap?.selector, name).toBe("#buy");
        expect(snap?.obscured?.obscuredBy ?? null, name).toBe(covered ? "#bar" : null);
      }
    } finally {
      await engine.close();
    }
  }, 30000);
}

test("Tab discovers a newly fixed bar, reports the physical edge and verifies the CSS repair", async () => {
  let css = "#bar{position:absolute}body:focus-within #bar{position:fixed}";
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
    return new Response(`<!doctype html><html lang="en"><title>Checkout</title>
      <style>${pageStyle}${css}</style><button id="buy">Checkout</button><div id="bar"></div></html>`,
    { headers: { "Content-Type": "text/html" } });
  } });
  const engine = new KikuOracleEngine();
  try {
    const run = () => engine.verify({ url: server.url.href, viewports: ["800x600"], timeoutBudgetMs: 5000 });
    const before = await run();
    const finding = before.violations.find(v => v.code === "FOCUS_OBSCURED");
    expect(finding?.statePath).toEqual(["initial", "Tab(1)"]);
    expect(finding?.measured).toMatchObject({ obscuredBy: "#bar", obscurerEdge: "top", obscurerInset: 72 });
    expect(finding?.fixHint.suggestedActions.join(" ")).toContain("scroll-padding-top: 72px");
    css += "#buy{top:88px}";
    const after = await run();
    expect(after.partial).toBe(false);
    expect(after.delta?.fixed).toContain(finding!.id);
  } finally {
    await engine.close();
    server.stop(true);
  }
}, 20000);

test("focus preparation does not compute styles for unrelated nodes", async () => {
  const browser = await playwright.chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent("<button>Pay</button>" + "<i></i>".repeat(10000));
    await page.evaluate(BROWSER_PROBE_SCRIPT);
    const counts = await page.evaluate(() => {
      const original = window.getComputedStyle;
      let irrelevant = 0, total = 0;
      window.getComputedStyle = function (el, pseudo) {
        total++;
        if (el.tagName === "I") irrelevant++;
        return original.call(window, el, pseudo);
      };
      try {
        const focusable = window.__kikuProbe.listFocusablePreFocus();
        document.querySelector("button")!.focus();
        window.__kikuProbe.captureActiveFocusVisual();
        return { total, irrelevant, focusable };
      } finally { window.getComputedStyle = original; }
    });
    if (process.env.KIKU_MEASURE_FOCUS) console.log(JSON.stringify(counts));
    expect(counts.focusable).toBe(1);
    expect(counts.total).toBeLessThan(100);
    expect(counts.irrelevant).toBe(0);
  } finally { await browser.close(); }
}, 10000);

test("a missing keyboard stop or uncertain paint cannot erase a confirmed obstruction", async () => {
  let change = "";
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
    return new Response(`<!doctype html><html lang="en"><title>Checkout</title><style>${pageStyle}${change}</style>
      <button id="buy">Pay</button><div id="bar"></div><main>Order</main></html>`,
      { headers: { "Content-Type": "text/html" } });
  } });
  const scratch = mkdtempSync(join(tmpdir(), "kiku-focus-replay-"));
  const manifestPath = join(scratch, "manifest.json");
  const saved = () => readFileSync(join(scratch, "last-oracle.json"), "utf8");
  const engine = new KikuOracleEngine();
  try {
    const options = { url: server.url.href, viewports: ["800x600"], timeoutBudgetMs: 5000, manifestPath };
    const run = () => engine.verify(options);
    const before = await run();
    const id = before.violations.find(v => v.code === "FOCUS_OBSCURED")!.id;
    const original = saved();
    for (change of ["#buy{display:none}", "#bar{mask-image:linear-gradient(black,black)}", "#buy{opacity:0}"]) {
      const unknown = await run();
      expect(unknown.partialReasons, change).toContain("focus-recheck-incomplete");
      expect(unknown.delta, change).toBeUndefined();
      expect(saved()).toBe(original);
    }
    const fresh = new KikuOracleEngine();
    try {
      expect((await fresh.verify(options)).partialReasons).toContain("focus-recheck-incomplete");
      expect(saved()).toBe(original);
    } finally { await fresh.close(); }
    change = "";
    expect((await run()).delta?.remaining).toContain(id);
    change = "#buy{top:90px}";
    expect((await run()).delta).toEqual({ fixed: [id], remaining: [], newlyIntroduced: [] });
  } finally {
    await engine.close();
    server.stop(true);
    rmSync(scratch, { recursive: true, force: true });
  }
}, 30000);

test("insets follow the painted edge and the nearest scrolling container", async () => {
  const browser = await playwright.chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    await page.setContent(`<!doctype html><style>
      body{margin:0} #list{margin:40px;position:relative;overflow:auto;scrollbar-width:none;width:400px;height:300px;border:2px solid}
      section{width:100%;height:1000px} button{position:absolute;width:32px;height:32px}
      #bar{position:fixed;background:#202020;z-index:1}
      </style><div id="list"><section><button id="target">A</button></section></div><div id="bar"></div>`);
    await page.evaluate(BROWSER_PROBE_SCRIPT);
    for (const [direction, bar, button] of [
      ["top", "left:42px;top:30px;width:400px;height:72px", "left:100px;top:52px"],
      ["bottom", "left:42px;top:282px;width:400px;height:60px", "left:100px;top:300px"],
      ["left", "left:42px;top:42px;width:60px;height:300px", "left:52px;top:100px"],
      ["right", "left:382px;top:42px;width:60px;height:300px", "left:400px;top:100px"],
      ["center", "left:140px;top:140px;width:120px;height:120px", "left:160px;top:160px"],
    ] as const) {
      const cover = await page.evaluate(({ bar, button }) => {
        const target = document.querySelector("button")!;
        target.style.cssText = button;
        // Convert the fixture's screen coordinates to the list's padding box.
        target.style.left = (parseInt(target.style.left) - 42) + "px";
        target.style.top = (parseInt(target.style.top) - 42) + "px";
        document.querySelector<HTMLElement>("#bar")!.style.cssText = bar;
        window.__kikuProbe.listFocusablePreFocus();
        target.focus();
        return window.__kikuProbe.captureActiveFocusVisual()?.obscured;
      }, { bar, button });
      expect(cover?.obscuredBy, direction).toBe("#bar");
      if (direction === "center") expect(cover?.obscurerEdge).toBeUndefined();
      else expect(cover, direction).toMatchObject({ scrollContainer: "#list", obscurerEdge: direction, obscurerInset: 60 });
    }
  } finally { await browser.close(); }
}, 10000);

test("Tab scrolling inside a nested list is observed and restored without page scroll", async () => {
  const browser = await playwright.chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<!doctype html><div id="list" style="height:150px;overflow:auto" tabindex="-1">
      <div style="height:750px"></div><button>Buy</button></div>`);
    await page.evaluate(BROWSER_PROBE_SCRIPT);
    await page.evaluate(() => {
      document.querySelector("#list")!.scrollTop = 50;
      window.__kikuProbe.listFocusablePreFocus();
    });
    await page.keyboard.press("Tab");
    const state = await page.evaluate(() => {
      const list = document.querySelector("#list")!;
      const scrolled = window.__kikuProbe.captureActiveFocusVisual()?.scrolled;
      const moved = list.scrollTop > 50;
      window.__kikuProbe.restoreFocusScroll();
      return { scrolled, moved, restored: list.scrollTop, page: window.scrollY };
    });
    expect(state).toEqual({ scrolled: true, moved: true, restored: 50, page: 0 });
  } finally { await browser.close(); }
}, 10000);

test("the public example verifies the same ID before and after a CSS-only change", async () => {
  const child = Bun.spawn(["node", "examples/css-focus.mjs"], {
    cwd: join(import.meta.dir, ".."), stdout: "pipe", stderr: "inherit",
  });
  const result = await new Response(child.stdout).text();
  expect(await child.exited).toBe(0);
  const proof = JSON.parse(result);
  expect(proof).toMatchObject({
    code: "FOCUS_OBSCURED", target: "#checkout", coveredBy: "#toolbar", height: 72,
    steps: ["initial", "Tab(1)"], newlyIntroduced: [],
  });
  expect(proof.remaining).toHaveLength(1);
  expect(proof.fixed).toEqual(proof.remaining);
}, 30000);
