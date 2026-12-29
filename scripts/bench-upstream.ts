// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium, firefox, webkit, type Page } from "playwright-core";
import { prepareActionReview, reviewActions } from "../src/action-review.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { cases, casesFor, summarizeReplays, type ReplayEvidence } from "./upstream-coverage.ts";
import { dependencies } from "../fixtures/headlessui/package.json";

type Case = (typeof cases)[number][0];
type Engine = "chromium" | "firefox" | "webkit";
const tab = (name: Engine) => (name === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab");

// Chromium touch input drives the real scroller. The platform selects the
// library's iOS scroll lock. The same swipe must work on the non-iOS path.
async function scrollSibling(page: Page) {
  const session = await page.context().newCDPSession(page);
  const userAgent = await page.evaluate(() => navigator.userAgent);
  const swipe = async (platform: string) => {
    await session.send("Emulation.setUserAgentOverride", { userAgent, platform });
    await page.reload();
    await page.locator("#start").tap();
    await page.locator("#second").tap();
    const panel = page.locator("#scroll");
    await panel.waitFor();
    const x = 150, y = 560;
    await panel.evaluate((el, point) => {
      if (document.querySelectorAll('[role="dialog"]').length !== 2 || el.scrollTop !== 0 ||
          el.scrollHeight <= el.clientHeight || !el.contains(document.elementFromPoint(point.x, point.y))) {
        throw new Error("Expected two open dialogs with a scrollable front panel under the finger");
      }
      el.addEventListener("touchmove", e => {
        if (e.isTrusted) el.dataset.moved = "true";
      }, { passive: true });
    }, { x, y });
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let i = 1; i <= 12; i++) {
      await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - 25 * i }] });
      await page.waitForTimeout(33);
    }
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(200);
    return panel.evaluate(el => {
      if (!el.dataset.moved || window.scrollY !== 0) throw new Error("Swipe missed the panel or scrolled the page");
      return el.scrollTop > 0;
    });
  };
  return [await swipe("Linux armv8l"), await swipe("iPhone")];
}

// Exercise the package independently before asking the oracle. The reference
// observes DOM behavior directly and shares no detectors with kiku.
async function replay(page: Page, id: Case, browser: Engine) {
  const press = async (key: string) => {
    await page.keyboard.press(key);
    await page.waitForTimeout(100);
  };
  const focused = () => page.evaluate(() => document.activeElement?.id);
  const start = page.locator("#start");
  switch (id) {
    case 3796:
      return scrollSibling(page);
    case 3239: {
      await start.focus();
      await start.click();
      await page.locator("#profile").waitFor();
      await press(tab(browser));
      return [await focused(), await page.locator("#panel").isVisible()];
    }
    case 3769: {
      await start.click();
      const menu = page.getByRole("menu");
      const rows = menu.getByRole("menuitem");
      await rows.first().hover();
      await press("Home");
      // Leave the pointer over the first row while navigation scrolls the fourth into view.
      for (let i = 0; i < 3; i++) await press("ArrowDown");
      return menu.evaluate(el => [
        document.getElementById(el.getAttribute("aria-activedescendant") ?? "")?.textContent,
        el.scrollTop > 0,
      ]);
    }
    case 3236: {
      await start.press("ArrowDown");
      await page.getByRole("listbox").waitFor();
      await start.pressSequentially("2");
      await page.waitForFunction(() => !document.querySelector("#start") ||
        document.querySelector('[role="option"]')?.textContent === "B2");
      if (await start.isVisible()) await press("ArrowDown");
      return [await start.isVisible(), await page.getByRole("option", { name: "B2" }).isVisible()];
    }
    case 3791: {
      await start.focus();
      await page.getByRole("listbox").waitFor();
      await press("ArrowDown");
      await press("Escape");
      return [await start.getAttribute("aria-expanded"), await page.getByRole("listbox").isVisible(),
        await start.getAttribute("data-open") !== null];
    }
    case 3798: {
      await start.focus();
      const positions: number[] = [];
      for (const key of ["Home", "End"]) {
        await start.evaluate((el: HTMLInputElement) => el.setSelectionRange(2, 2));
        await press(key);
        positions.push(await start.evaluate((el: HTMLInputElement) => el.selectionStart!));
      }
      return positions;
    }
    case 3766: {
      await start.click();
      await page.getByRole("menu").waitFor();
      await page.waitForTimeout(300);
      await page.getByRole("menuitem", { name: "A" }).click();
      return [Number(await page.locator("#calls").textContent())];
    }
    case 3768: {
      await start.evaluate((button: HTMLButtonElement) => button.click());
      await page.waitForTimeout(150);
      return [await page.getByRole("menu").isVisible()];
    }
    case 2145: {
      await page.locator("#swap").click();
      await page.getByRole("tab", { name: "B" }).focus();
      const activeTab = async () => [
        await page.getByRole("tab", { selected: true }).textContent(),
        Number(await page.locator("#index").textContent()),
      ];
      const order = [await activeTab()];
      for (let i = 0; i < 2; i++) {
        await press("ArrowRight");
        order.push(await activeTab());
      }
      return order;
    }
    case 3721: {
      const selection = () => page.getByRole("listbox").getAttribute("aria-activedescendant");
      await start.press("ArrowUp");
      await page.getByRole("listbox").waitFor();
      await page.waitForTimeout(100);
      const first = await selection();
      await press("Escape");
      await press("ArrowDown");
      return [first, await selection()];
    }
    case 1673: {
      const opener = page.locator("button[aria-haspopup]");
      await opener.focus();
      await opener.click();
      await page.getByRole("menu").waitFor();
      await page.waitForTimeout(150);
      await press(tab(browser));
      return [await page.getByRole("menu").isVisible(), (await focused()) === "after"];
    }
    default: {
      await start.focus();
      await start.click();
      await page.getByRole("dialog").waitFor();
      await page.waitForTimeout(150);
      if (id === 3389) {
        await press("Shift+" + tab(browser));
        return [await page.evaluate(() => document.activeElement?.tagName === "SUMMARY")];
      }
      if (id === 1424) {
        await page.locator("#inside").click();
        await page.locator("#item").waitFor();
        assert.equal(await focused(), "item");
      }
      await press(id === 2172 ? tab(browser) : "Escape");
      if (id === 1424) {
        assert.equal(await page.locator("#item").isVisible(), false);
        return [await page.getByRole("dialog").isVisible()];
      }
      return [(await focused()) === (id === 2172 ? "inside" : "start")];
    }
  }
}

const here = join(import.meta.dir, "../fixtures/headlessui");
const source = await Bun.file(join(here, "app.jsx")).text();
const bundles = new Map<string, string>();
async function bundle(pkg: keyof typeof dependencies) {
  const cached = bundles.get(pkg);
  if (cached) return cached;
  const entry = join(here, "comparison.jsx");
  const built = await Bun.build({
    entrypoints: [entry],
    files: { [entry]: source.replace("@headlessui/react", pkg) },
    target: "browser",
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  if (!built.success) throw new Error("Run npm ci --prefix fixtures/headlessui --ignore-scripts first");
  const js = await built.outputs[0]!.text();
  bundles.set(pkg, js);
  return js;
}

async function compare(name: Engine) {
  const browser = await { chromium, firefox, webkit }[name].launch({ headless: true });
  const engine = new KikuOracleEngine({ browser: name });
  const serve = (scriptText: () => string) => Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const script = new URL(req.url).pathname === "/app.js";
      return new Response(
        script
          ? scriptText()
          : `<!doctype html><html lang="en"><title>Controls</title>
      <style>body{background:white;color:black}button,input,li{min-width:60px;min-height:48px;background:white;color:black}
      :focus-visible{outline:3px solid navy}[role=dialog]{position:fixed;inset:100px;background:white}
      .filtered{height:144px;overflow:auto}</style>
      <div id="root"></div><script src="/app.js"></script></html>`,
        {
          headers: {
            "Content-Type": script ? "text/javascript" : "text/html",
            "Cache-Control": "no-store",
            "Content-Security-Policy":
              "default-src 'self'; style-src 'unsafe-inline'; form-action 'none'; connect-src 'none'",
          },
        }
      );
    },
  });
  const reviewEngine = new KikuOracleEngine({ browser: name });
  let js = "", previousJs = "";
  const server = serve(() => js);
  const base = serve(() => previousJs);
  const rows: (ReplayEvidence & { label: string; versions: string[]; before: unknown; after: unknown })[] = [];
  try {
    for (const [id, old, next, label] of casesFor(name)) {
      const viewport = id === 3796 ? { width: 375, height: 812 } : { width: 900, height: 700 };
      const viewports = [`${viewport.width}x${viewport.height}`];
      const url = new URL("/" + id, server.url).href;
      const run = async (pkg: typeof old | typeof next) => {
        js = await bundle(pkg);
        const page = await browser.newPage({ viewport, hasTouch: id === 3796 });
        page.setDefaultTimeout(3500);
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.name));
        try {
          await page.goto(url);
          const behavior = await replay(page, id, name);
          // The old virtual-mode fixture crashes only in the separate typing replay.
          assert.deepEqual(errors, id === 3236 && pkg === old ? ["TypeError"] : [], label);
          const result = await engine.verify({ url, viewports, timeoutBudgetMs: 6500 });
          assert.equal(result.partial, false, label);
          assert.equal(result.summary.pageErrors?.length ?? 0, 0, label);
          return { behavior, result };
        } finally {
          await page.close();
        }
      };
      const before = await run(old);
      previousJs = js;
      const after = await run(next);
      const changed = JSON.stringify(before.behavior) !== JSON.stringify(after.behavior);
      const failures = before.result.violations;
      const observed = failures.map((v) => v.code + (v.measured.key ? "/" + v.measured.key : "")).sort();
      const expected: string[] = [];
      if (id === 1673) {
        assert.deepEqual(before.behavior, [true, false], label);
        assert.deepEqual(after.behavior, [false, true], label);
        expected.push("KEYBOARD_NAV_BROKEN/Tab");
      } else if (id === 2172 || id === 3704 || id === 1424 || id === 3389 || id === 3768) {
        assert.deepEqual(before.behavior, [false], label);
        assert.deepEqual(after.behavior, [true], label);
        if (id === 2172 || id === 3389) expected.push("FOCUS_TRAP_ESCAPE");
        if (id === 1424) expected.push("NESTED_ESCAPE_CLOSED_PARENT");
        if (id === 3704) expected.push("FOCUS_NOT_RESTORED");
      } else if (id === 3766) {
        // Firefox sends one click in both versions on this fixture.
        assert.deepEqual(before.behavior, [name === "firefox" ? 1 : 2], label);
        assert.deepEqual(after.behavior, [1], label);
      } else if (id === 2145) {
        assert.deepEqual(before.behavior, [["B", 1], ["A", 0], ["C", 2]], label);
        assert.deepEqual(after.behavior, [["B", 1], ["A", 2], ["C", 0]], label);
      } else if (id === 3721) {
        assert.deepEqual(before.behavior, [null, null], label);
        assert.deepEqual(after.behavior, ["C", "A"], label);
        expected.push("KEYBOARD_NAV_BROKEN/ArrowUp");
      } else if (id === 3239) {
        assert.deepEqual(before.behavior, ["", false], label);
        assert.deepEqual(after.behavior, ["profile", true], label);
        expected.push("KEYBOARD_NAV_BROKEN/Tab");
      } else if (id === 3769) {
        assert.deepEqual(before.behavior, ["B", true], label);
        assert.deepEqual(after.behavior, ["D", true], label);
        expected.push("KEYBOARD_NAV_BROKEN/ArrowDown");
      } else if (id === 3236) {
        assert.deepEqual(before.behavior, [false, false], label);
        assert.deepEqual(after.behavior, [true, true], label);
      } else if (id === 3791) {
        assert.deepEqual(before.behavior, ["false", false, true], label);
        assert.deepEqual(after.behavior, ["false", false, false], label);
      } else if (id === 3796) {
        assert.deepEqual(before.behavior, [true, false], label);
        assert.deepEqual(after.behavior, [true, true], label);
      } else if (id === 3798) {
        assert.deepEqual(before.behavior, [2, 2], label);
        if (name === "chromium") assert.deepEqual(after.behavior, [0, 4], label);
        if (after.behavior[0] === 0) expected.push("KEYBOARD_NAV_BROKEN/Home");
        if (after.behavior[1] === 4) expected.push("KEYBOARD_NAV_BROKEN/End");
      }
      assert.ok(!expected.length || changed, label + " requires an independent behavior difference");
      assert.deepEqual(observed, expected.sort(), label + " finding");
      assert.deepEqual(after.result.violations, [], label + " repaired control");
      assert.deepEqual(
        after.result.delta,
        { fixed: failures.map((v) => v.id), remaining: [], newlyIntroduced: [] },
        label + " delta"
      );
      // Compare the two actual builds in a separate session, without the main
      // oracle's in-memory history or the reference page's state.
      const review = await reviewActions(reviewEngine, { url, viewports, timeoutBudgetMs: 6500 },
        prepareActionReview(url, new URL("/" + id, base.url).href));
      const checked = review.actionReview;
      assert.equal(review.partial, false, label + " comparison");
      assert.equal(checked?.status, "compared", label);
      assert.deepEqual(review.violations, [], label + " independent build");
      const fixed = checked.checks.filter(row => row.outcome === "fixed").map(row => row.action).sort();
      const expectedActions: Partial<Record<Case, string[]>> = {
        1673: ["Tab exits menu"], 2172: ["Shift+Tab containment"], 3389: ["Shift+Tab containment"],
        3704: ["Escape returns focus"], 1424: ["Escape preserves parent"], 3721: ["Listbox keyboard reopen"],
        3239: ["Tab enters popover"], 3769: ["Arrow scrolls menu"],
        3798: expected.map(code => code.split("/")[1] + " caret").sort(),
      };
      assert.deepEqual(fixed, expectedActions[id] ?? [], label + " keyboard checks");
      assert.ok(checked.checks.every(row => ["passed", "firstPass", "fixed"].includes(row.outcome)), label);
      rows.push({
        id,
        label,
        versions: [dependencies[old], dependencies[next]],
        before: before.behavior,
        after: after.behavior,
        status: !changed ? "not-reproduced" : observed.length ? "verified-repair" : "manual-only",
        observed,
        fixedActions: fixed,
      });
    }
  } finally {
    await reviewEngine.close();
    await engine.close();
    await browser.close();
    server.stop(true);
    base.stop(true);
  }
  return {
    browser: name,
    ...summarizeReplays(rows, name),
    rows,
  };
}
const arg = process.argv[2] ?? "chromium";
if (arg !== "chromium" && arg !== "firefox" && arg !== "webkit")
  throw new Error("Expected chromium, firefox or webkit");
console.log(JSON.stringify(await compare(arg), null, 2));
