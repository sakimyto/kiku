// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium, firefox, webkit, type Page } from "playwright-core";
import { prepareActionReview, reviewActions } from "../src/action-review.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { activationCases, expectedRepairActions, oracleCases, referenceCases, summarizeReplays, touchCases, type ReplayEvidence } from "./upstream-coverage.ts";
import { example, referenceReplay } from "./upstream-reference.ts";
import { dependencies } from "../fixtures/headlessui/package.json";

type Case = (typeof oracleCases)[number][0];
const shared = (id: number): id is Case => oracleCases.some(([pr]) => pr === id);
type Engine = "chromium" | "firefox" | "webkit";
const tab = (name: Engine) => (name === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab");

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
    case 3726: {
      await start.click();
      await page.locator("#start-menu").waitFor();
      assert.equal(await start.getAttribute("aria-expanded"), "true");
      const next = page.locator("#next");
      await next.click();
      await page.locator("#next-menu").waitFor();
      await page.waitForTimeout(250);
      return [await start.getAttribute("aria-expanded"), await page.locator("#start-menu").isVisible(),
        await next.getAttribute("aria-expanded"), await page.locator("#next-menu").isVisible()];
    }
    case 1511: {
      await start.focus();
      await start.click();
      await page.getByRole("combobox").focus();
      await press("ArrowDown");
      const list = page.getByRole("listbox");
      await list.waitFor();
      await press("Escape");
      await list.waitFor({ state: "hidden" });
      assert.ok(await page.getByRole("combobox").isVisible());
      await press("Escape");
      return [await page.getByRole("dialog").isVisible()];
    }
    case 2471: {
      await start.click();
      const menu = page.getByRole("menu");
      await menu.waitFor();
      await press("c");
      const active = () => menu.evaluate(el => {
        const item = document.getElementById(el.getAttribute("aria-activedescendant") ?? "");
        return item?.lastChild?.textContent;
      });
      const plain = await active();
      await page.waitForTimeout(420);
      await press("b");
      const visible = await active();
      await page.waitForTimeout(420);
      await press("x");
      return [plain, visible, await active()];
    }
    case 3466: {
      await start.focus();
      await start.click();
      const panel = page.locator("#panel");
      await panel.waitFor();
      await page.waitForTimeout(140);
      const unavailable = await panel.evaluate(el => !!el.closest("[inert]"));
      await press(tab(browser));
      return [unavailable, await panel.isVisible(), (await focused()) === "after"];
    }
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
      // WebKit can deliver pointerenter after the scroll frame has painted.
      if (browser === "webkit") await page.waitForTimeout(280);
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
const bundles = new Map<string, string>();
async function bundle(pkg: keyof typeof dependencies, file = "app") {
  const key = file + "/" + pkg;
  const cached = bundles.get(key);
  if (cached) return cached;
  const source = await Bun.file(join(here, file + ".jsx")).text();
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
  bundles.set(key, js);
  return js;
}

async function compare(name: Engine) {
  const browser = await { chromium, firefox, webkit }[name].launch({ headless: true });
  const engine = new KikuOracleEngine({ browser: name });
  const serve = (scriptText: () => string) => Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      const script = path === "/app.js";
      const reference = !oracleCases.some(([id]) => path === "/" + id);
      return new Response(
        script
          ? scriptText()
          : `<!doctype html><html lang="en"><title>Controls</title>
      <style>body{background:white;color:black}button,input,li{min-width:60px;min-height:48px;background:white;color:black}
      :focus-visible{outline:3px solid navy}[role=dialog]{position:fixed;inset:100px;background:white}
      .filtered{height:144px;overflow:auto}</style>
      ${reference ? `<meta name="viewport" content="width=device-width,initial-scale=1">
        <style>body{margin:0}button,input,li{min-width:68px;box-sizing:border-box}a[href]{display:inline-block;min-height:48px}</style>` : ""}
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
  const serveExample = async (file: string, pkg: keyof typeof dependencies) => { js = await bundle(pkg, file); };
  const rows: (ReplayEvidence & { label: string; versions: string[]; before: unknown; after: unknown })[] = [];
  try {
    if (name === "chromium") {
      for (const comparison of referenceCases) {
        const url = new URL("/" + comparison[0], server.url).href;
        const row = await referenceReplay(browser, url, comparison, serveExample);
        if ([2712, 1835, 2674, 3218].includes(row.id)) assert.equal(row.status, "not-reproduced", row.label);
        rows.push(row);
      }
    }
    const comparisons = name === "chromium" ? [...touchCases, ...oracleCases] as const : oracleCases;
    for (const [id, old, next, label] of comparisons) {
      const url = new URL("/" + id, server.url).href;
      const touch = !shared(id);
      const fixture = [...touchCases, ...activationCases].find(([pr]) => pr === id);
      const reference = fixture ? await referenceReplay(browser, url, fixture, serveExample) : undefined;
      const options = { url, viewports: [touch ? "390x760" : "900x700"], timeoutBudgetMs: 6500, emulateIPhone: touch,
        // Compare the same transition from A to B, independently of the reverse arrow.
        targetSelector: id === 2708 ? "#start" : undefined };
      const run = async (pkg: typeof old | typeof next) => {
        js = await bundle(pkg, fixture ? example(fixture[0]) : "app");
        let behavior: unknown;
        if (reference) {
          behavior = pkg === old ? reference.before : reference.after;
        } else {
          assert.ok(shared(id), "Missing touch reference for " + id);
          const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
          page.setDefaultTimeout(3500);
          const errors: string[] = [];
          page.on("pageerror", (e) => errors.push(e.name));
          try {
            await page.goto(url);
            behavior = await replay(page, id, name);
            // The old virtual-mode fixture crashes only in the separate typing replay.
            assert.deepEqual(errors, id === 3236 && pkg === old ? ["TypeError"] : [], label);
          } finally {
            await page.close();
          }
        }
        const result = await engine.verify(options);
        assert.equal(result.partial, false, label + " " + pkg + " " + JSON.stringify(result.partialReasons));
        assert.equal(result.summary.pageErrors?.length ?? 0, 0, label);
        return { behavior, result };
      };
      const before = await run(old);
      previousJs = js;
      const after = await run(next);
      const changed = JSON.stringify(before.behavior) !== JSON.stringify(after.behavior);
      const failures = before.result.violations;
      const observed = failures.map((v) => v.code + (v.measured.key ? "/" + v.measured.key : "")).sort();
      const expected: string[] = [];
      if (id === 2708) {
        assert.deepEqual(before.behavior, { selected: "B", hidden: null }, label);
        assert.deepEqual(after.behavior, { selected: "B", hidden: "true" }, label);
        expected.push("INVALID_ARIA_STATE/ArrowRight");
      } else if (id === 2610 || id === 2890) {
        assert.equal(failures[0]?.measured[id === 2610 ? "listboxVisible" : "disabledChanged"], 1, label);
        expected.push("INVALID_ARIA_STATE/click");
      } else if (id === 3755) {
        assert.deepEqual(before.behavior, { stayedOpen: false }, label);
        assert.deepEqual(after.behavior, { stayedOpen: true }, label);
        expected.push("INVALID_ARIA_STATE/touch");
      } else if (touch) {
        assert.deepEqual(before.behavior, { cancelled: true, moved: false }, label);
        assert.deepEqual(after.behavior, { cancelled: false, moved: true }, label);
        expected.push("MODAL_SCROLL_BLOCKED");
        assert.equal(failures[0]?.measured.axis, id === 2889 ? "x" : "y", label);
      } else if (id === 3726) {
        assert.deepEqual(before.behavior, ["true", true, "true", true], label);
        assert.deepEqual(after.behavior, ["false", false, "true", true], label);
        assert.equal(failures[0]?.measured.siblingMenusOpen, 2, label);
        expected.push("INVALID_ARIA_STATE/click");
      } else if (id === 1511) {
        assert.deepEqual(before.behavior, [true], label);
        assert.deepEqual(after.behavior, [false], label);
        expected.push("ESCAPE_NOT_CLOSED");
      } else if (id === 2471) {
        assert.deepEqual(before.behavior, ["Charlie", "Charlie", "Bravo"], label);
        assert.deepEqual(after.behavior, ["Charlie", "Bravo", "Bravo"], label);
        expected.push("KEYBOARD_NAV_BROKEN/typeahead");
      } else if (id === 3466) {
        assert.deepEqual(before.behavior, [true, true, false], label);
        assert.deepEqual(after.behavior, [false, false, true], label);
        expected.push("KEYBOARD_NAV_BROKEN/Tab");
      } else if (id === 1673) {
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
      } else if (id === 3798) {
        assert.deepEqual(before.behavior, [2, 2], label);
        assert.ok(Array.isArray(after.behavior));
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
      const review = await reviewActions(reviewEngine, options,
        prepareActionReview(url, new URL("/" + id, base.url).href));
      const checked = review.actionReview;
      assert.equal(review.partial, false, label + " comparison " +
        JSON.stringify([review.partialReasons, checked?.reason, checked?.checks.filter(c => c.outcome === "missing")]));
      assert.equal(checked?.status, "compared", label);
      assert.deepEqual(review.violations, [], label + " independent build");
      const fixed = checked.checks.filter(row => row.outcome === "fixed").map(row => row.action).sort();
      assert.deepEqual(fixed, expectedRepairActions(id, observed), label + " interaction checks");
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
