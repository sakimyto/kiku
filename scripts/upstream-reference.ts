// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import type { activationCases, referenceCases, touchCases } from "./upstream-coverage.ts";
import { dependencies } from "../fixtures/headlessui/package.json";

type Comparison = (typeof activationCases)[number] | (typeof referenceCases)[number] | (typeof touchCases)[number];
type Id = Comparison[0];
type Session = { page: Page; id: Id; old: boolean };
type Observation = Record<string, boolean | string | number | null>;

export function example(id: Id) {
  if (id === 3251) return "checkbox";
  if ([3796, 2891, 2889, 3166, 2635, 2215, 2100, 2919, 2690].includes(id)) return "dialogs";
  if ([2626, 2610, 2712, 3795, 3792, 2272, 3785, 3734, 3755, 2426].includes(id)) return "fields";
  return id === 3709 ? "label" : "controls";
}

// A real Chromium input sequence on a local fixture, not a JavaScript event
// dispatched on an element. Measure cancellation separately from displacement.
async function swipe(page: Page, selector: string, axis: "x" | "y" = "y") {
  const cdp = await page.context().newCDPSession(page);
  const target = await page.locator(selector).evaluateHandle(el => {
    let move: TouchEvent | undefined;
    window.addEventListener("touchmove", e => {
      if (e.isTrusted && e.target === el && e.cancelable) move ??= e;
    }, { capture: true, passive: false });
    const rect = el.getBoundingClientRect();
    const bounds = el.parentElement?.id === "list" ? el.parentElement.getBoundingClientRect() : rect;
    const cx = (Math.max(0, rect.left) + Math.min(innerWidth, bounds.right, rect.right)) / 2;
    const cy = (Math.max(0, rect.top) + Math.min(innerHeight, bounds.bottom, rect.bottom)) / 2;
    return { cx, cy, cancelled: () => move?.defaultPrevented };
  });
  try {
    const { cx, cy } = await target.evaluate(({ cx, cy }) => ({ cx, cy }));
    const x = selector === "#first" ? 6 : cx;
    const y = cy;
    assert.equal(await page.evaluate(({ x, y, selector }) =>
      document.elementFromPoint(x, y)?.matches(selector), { x, y, selector }), true, "swipe hit");
    const point = (i: number) => [{ id: 1, x: x - (axis === "x" ? 19 * i : 0), y: y - (axis === "y" ? 18 * i : 0) }];
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: point(0) });
    for (let i = 1; i <= 7; i++) {
      await page.waitForTimeout(35);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: point(i) });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(240);
    const cancelled = await target.evaluate(t => t.cancelled());
    assert.equal(typeof cancelled, "boolean", "Missing trusted touchmove");
    return cancelled!;
  } finally {
    await target.dispose();
    await cdp.detach();
  }
}

async function dialog({ page, id, old }: Session): Promise<Observation> {
  const start = page.locator("#start");
  const card = page.locator("#card");
  const root = () => page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    return { locked: style.overflowY === "hidden", smooth: style.scrollBehavior === "smooth" };
  });
  if (id === 2635 || id === 2100) await page.evaluate(() => window.scrollTo({ top: 775, behavior: "instant" }));
  const initial = await root();
  assert.equal(initial.locked, false);
  assert.equal(initial.smooth, id === 2635);
  if (id === 2690) await start.tap();
  else await start.click();
  await card.waitFor();
  await page.waitForTimeout(160);
  const active = await root();
  assert.equal(active.locked, true);
  if (id === 2635) {
    await page.keyboard.press("Escape");
    await card.waitFor({ state: "hidden" });
    await page.waitForTimeout(180);
    assert.deepEqual(await root(), initial);
    assert.equal(active.smooth, old);
    return { smoothWhileLocked: active.smooth, restored: true };
  }
  if (id === 2919 || id === 2690) {
    const click = await page.evaluateHandle(() => {
      let seen: MouseEvent | undefined;
      window.addEventListener("click", e => { if (e.isTrusted) seen = e; }, true);
      return () => seen?.defaultPrevented;
    });
    if (id === 2690) await page.touchscreen.tap(6, 240);
    else await page.mouse.click(6, 240);
    await card.waitFor({ state: "hidden" });
    const calls = Number(await page.locator("#count").textContent());
    assert.equal(calls, old && id === 2690 ? 2 : 1);
    if (id === 2690) return { calls };
    const cancelled = await click.evaluate(read => read());
    assert.equal(cancelled, !old);
    return { cancelled, calls };
  }
  if (id === 3796 || id === 2215) {
    await page.locator("#more").click();
    await page.locator("#front").waitFor();
    await page.waitForTimeout(180);
    assert.ok(await card.isVisible());
  }
  if (id === 2215) {
    await page.locator("#close").click();
    await card.waitFor({ state: "hidden" });
    await page.waitForTimeout(200);
    await page.mouse.move(6, 260);
    await page.mouse.wheel(0, 550);
    await page.waitForTimeout(270);
    assert.ok(await page.locator("#front").isVisible());
    const leaked = await page.evaluate(() => scrollY > 0);
    assert.equal(leaked, old);
    assert.equal((await root()).locked, !old);
    return { backgroundMoved: leaked };
  }
  if (id === 3796 || id === 2889) {
    const list = page.locator("#list");
    const horizontal = id === 2889;
    const offset = () => list.evaluate((el, x) => x ? el.scrollLeft : el.scrollTop, horizontal);
    assert.equal(await offset(), 0);
    const cancelled = await swipe(page, "#target", horizontal ? "x" : "y");
    const moved = await offset() > 0;
    assert.equal(cancelled, old);
    assert.equal(moved, !cancelled);
    return { cancelled, moved };
  }
  const cancelled = await swipe(page, id === 3166 ? "#entry" : id === 2891 ? "#blank" : "#first");
  assert.equal(cancelled, id === 3166 ? old : !old);
  assert.ok(await card.isVisible());
  return { cancelled };
}

async function fields({ page, id, old }: Session): Promise<Observation> {
  const input = page.locator(".search");
  const list = page.getByRole("listbox");
  const reset = page.locator("#reset");
  if (id === 2626) {
    const start = page.locator("#start");
    await start.click();
    await page.getByRole("option", { name: "Bravo" }).click();
    await page.keyboard.press("Escape");
    assert.equal(await start.innerText(), "A,B");
    await reset.click();
    const selection = await start.innerText();
    assert.equal(selection, old ? "A,B,A" : "A");
    assert.equal(await page.locator('input[type="hidden"]').count(), old ? 3 : 1);
    return { selection };
  }
  if (id === 2610 || id === 2712) {
    const show = async () => {
      await page.locator("#start").click();
      await list.waitFor();
      assert.ok(await list.getByRole("option").isVisible());
    };
    await show();
    if (id === 2610) {
      assert.ok(await input.isDisabled());
      const expanded = await input.getAttribute("aria-expanded");
      assert.equal(expanded, old ? null : "true");
      await page.keyboard.press("Escape");
      await list.waitFor({ state: "hidden" });
      await page.locator("#start:focus").waitFor();
      return { expanded, listVisible: true };
    }
    await page.locator(".search:focus").waitFor();
    await page.keyboard.press("Tab");
    await list.waitFor({ state: "hidden" });
    await show();
    await page.locator(".search:focus").waitFor();
    await page.locator("#next").focus();
    await page.waitForTimeout(120);
    const visibleAfterBlur = await list.isVisible();
    assert.equal(visibleAfterBlur, old);
    assert.equal(await input.getAttribute("aria-expanded"), String(old));
    // Only Tab is indexed. Direct focus transfer checks the published blur fix separately.
    return { visibleAfterTab: false };
  }
  if (id === 3755) {
    await page.locator("#start").tap();
    await page.waitForTimeout(200);
    const stayedOpen = await list.isVisible();
    assert.equal(stayedOpen, !old);
    return { stayedOpen };
  }
  if (id === 3795) {
    await swipe(page, ".picker");
    const opened = await list.isVisible();
    const scrolled = await page.evaluate(() => window.scrollY > 0);
    assert.deepEqual([opened, scrolled], [old, !old]);
    return { opened, scrolled };
  }
  if (id === 3792) {
    await reset.click();
    await input.click();
    await page.waitForTimeout(160);
    const opened = await list.isVisible();
    assert.equal(opened, !old);
    return { opened };
  }
  if (id === 2426) {
    const client = await page.context().newCDPSession(page);
    await input.click();
    await client.send("Input.imeSetComposition", { text: "あ", selectionStart: 1, selectionEnd: 1 });
    const count = async () => Number(await page.locator("#inputs").textContent());
    await page.keyboard.press("Enter");
    await page.waitForTimeout(120);
    const beforeCommit = await count();
    assert.equal(beforeCommit, Number(old));
    assert.equal(await list.isVisible(), old);
    await client.send("Input.insertText", { text: "あ" });
    await page.waitForTimeout(150);
    await client.detach();
    assert.ok(await list.isVisible());
    const afterCommit = await count();
    assert.equal(afterCommit, beforeCommit + 1);
    return { beforeCommit, afterCommit };
  }
  await input.focus();
  if (id === 3785) {
    assert.equal(await input.inputValue(), "Alpha");
    await page.keyboard.press("Tab");
    assert.ok(await reset.evaluate(el => el === document.activeElement));
    await reset.click();
    await page.waitForTimeout(140);
    const displayed = await input.inputValue();
    assert.equal(await page.locator("#value").textContent(), "Empty");
    assert.equal(displayed, old ? "Alpha" : "Empty");
    return { displayed };
  }
  await page.keyboard.press("ArrowDown");
  await list.waitFor();
  if (id === 2272) {
    await page.getByRole("option").nth(1).click();
    await page.waitForTimeout(140);
    const focused = await input.evaluate(el => el === document.activeElement);
    assert.equal(focused, !old);
    assert.equal(await input.inputValue(), "Bravo");
    return { focused };
  }
  assert.equal(id, 3734);
  const last = page.getByRole("option", { name: "Row 100", exact: true });
  assert.equal(await last.count(), 0);
  await page.keyboard.press("End");
  await last.waitFor();
  await page.waitForTimeout(220);
  const reachedEnd = await last.evaluate(row => {
    const panel = row.closest('[role="listbox"]')!;
    const box = row.getBoundingClientRect(), parent = panel.getBoundingClientRect();
    return panel.scrollTop > 0 && box.top < parent.bottom && box.bottom > parent.top;
  });
  assert.ok(reachedEnd);
  // The virtualizer can have an outstanding scroll when filtering drops
  // the last row. Observe the deferred exception as well as the DOM.
  await page.keyboard.type("z");
  await page.waitForTimeout(180);
  assert.equal(await page.getByRole("option").count(), 0);
  assert.ok(await input.isVisible());
  return { reachedEnd };
}

async function controls({ page, id, old }: Session): Promise<Observation> {
  const start = page.locator("#start");
  const count = async () => Number(await page.locator("#calls").textContent());
  switch (id) {
    case 2890:
    case 3251: {
      assert.equal(await start.getAttribute("aria-disabled"), "true");
      if (id === 2890) assert.equal(await start.isChecked(), false);
      await start.click({ force: true });
      if (id === 3251) {
        const focused = await start.evaluate(el => el === document.activeElement);
        assert.equal(focused, old);
        return { focused };
      }
      const checked = await start.evaluate((el: HTMLInputElement) => el.checked);
      assert.equal(checked, old);
      assert.equal(await start.getAttribute("aria-checked"), "false");
      return { checked };
    }
    case 2293: {
      await start.click();
      await page.getByRole("button", { name: "Child" }).click();
      assert.equal(await start.getAttribute("aria-expanded"), "true");
      const nested = await page.locator("#panel").isVisible();
      assert.equal(nested, !old);
      return { nested };
    }
    case 2674: {
      const second = page.getByRole("tab", { name: "Second" });
      await start.press("ArrowRight");
      assert.equal(await second.getAttribute("aria-selected"), "true");
      const scrolled = await page.evaluate(() => scrollY > 0);
      assert.ok(scrolled);
      // The click handler changed, but the indexed arrow still scrolls on both builds.
      await page.reload();
      await second.evaluate((el: HTMLElement) => {
        window.scrollTo(0, 0);
        if (scrollY !== 0) throw Error("Could not reset the tab scroll position");
        el.click();
      });
      assert.equal(await second.getAttribute("aria-selected"), "true");
      assert.equal(await page.evaluate(() => scrollY > 0), old);
      return { scrolled };
    }
    case 3218: {
      await page.evaluate(() => window.scrollTo(0, 980));
      const offset = () => page.evaluate(() => window.scrollY);
      assert.equal(await offset(), 980);
      await start.click();
      const modal = page.getByRole("dialog");
      await modal.waitFor();
      await page.keyboard.press("Escape");
      await modal.waitFor({ state: "hidden" });
      await page.locator("#start:focus").waitFor();
      const scrollY = await offset();
      assert.equal(scrollY, 980);
      return { scrollY };
    }
    case 2093: {
      await start.click();
      await page.locator("#first:focus").waitFor();
      await page.keyboard.press("Shift+Tab");
      await page.waitForTimeout(120);
      const focused = await page.evaluate(() => document.activeElement?.id);
      assert.equal(focused, old ? "outside" : "last");
      return { focused };
    }
    case 2213:
    case 2708: {
      assert.equal(await start.getAttribute("aria-selected"), "true");
      const panel = await start.getAttribute("aria-controls");
      assert.ok(panel);
      await start.press(id === 2213 ? "ArrowLeft" : "ArrowRight");
      await page.waitForTimeout(120);
      const selected = await page.getByRole("tab", { selected: true }).innerText();
      assert.equal(selected, id === 2213 && old ? "A" : "B");
      if (id === 2213) return { selected };
      const inactive = page.locator('[role="tabpanel"][tabindex="-1"]');
      assert.equal(await inactive.getAttribute("id"), panel);
      const hidden = await inactive.getAttribute("aria-hidden");
      assert.equal(hidden, old ? null : "true");
      return { selected, hidden };
    }
    case 3037:
    case 1887: {
      await start.click();
      if (id === 1887) {
        await page.waitForTimeout(120);
        await page.keyboard.press("Tab");
        await page.waitForTimeout(100);
        assert.equal(await page.evaluate(() => document.activeElement?.textContent), "B");
      }
      const selected = await page.getByRole("tab", { selected: true }).innerText();
      const calls = await count();
      assert.equal(selected, id === 3037 && !old ? "Q" : "B");
      // Early releases also render empty place-holders for inactive panels.
      assert.equal(await page.getByRole("tabpanel").filter({ hasText: /\S/ }).innerText(), selected);
      assert.equal(calls, Number(id === 1887 && old));
      return { selected, calls };
    }
    case 1835: {
      await page.keyboard.press("Tab");
      const radio = page.getByRole("radio").first();
      assert.ok(await radio.evaluate(el => el === document.activeElement));
      assert.equal(await radio.evaluate(el => el.matches('[data-headlessui-state~="active"]')), old);
      await page.keyboard.press("Space");
      const changed = await radio.getAttribute("aria-checked") === "true";
      assert.ok(changed && await count() === 1);
      // Check the published click fix independently. Space is still accepted
      // on both builds and is the only action indexed for this change.
      await page.reload();
      await radio.click();
      assert.equal(await radio.getAttribute("aria-checked"), String(old));
      assert.equal(await count(), Number(old));
      return { changed };
    }
    case 2265: {
      const label = page.locator("#name");
      await label.click();
      assert.equal(await start.getAttribute("aria-checked"), "true");
      const linked = await label.evaluate((el: HTMLLabelElement) => el.control === document.getElementById("start"));
      assert.equal(linked, !old);
      return { linked };
    }
    case 2613: {
      await start.press("Enter");
      const submissions = await count();
      assert.equal(submissions, Number(!old));
      return { submissions };
    }
    case 3465: {
      await start.click();
      const dismiss = page.locator(".dismiss");
      // The old version throws during a subsequent render, after the first paint.
      if (old) await start.waitFor({ state: "detached" });
      else await dismiss.waitFor();
      const mounted = await dismiss.isVisible();
      assert.equal(mounted, !old);
      if (mounted) await dismiss.click();
      assert.equal(await dismiss.count(), 0);
      assert.equal(await start.isVisible(), !old);
      return { mounted };
    }
    case 3709: {
      await start.click();
      const followed = new URL(page.url()).hash === "#terms";
      assert.equal(followed, !old);
      assert.equal(await page.locator("#check").getAttribute("aria-checked"), "false");
      return { followed };
    }
    case 2485:
    case 3266: {
      if (id === 3266) await start.tap();
      else await start.click();
      await page.locator('a[href="#inside"]').waitFor();
      await page.waitForTimeout(120);
      if (id === 2485) {
        await page.frameLocator("iframe").getByRole("button").click();
        assert.equal(await page.evaluate(() => document.activeElement?.tagName), "IFRAME");
      } else {
        await swipe(page, "#pad");
        assert.ok(await page.evaluate(() => window.scrollY > 0));
      }
      await page.waitForTimeout(150);
      const open = await start.getAttribute("aria-expanded") === "true";
      assert.equal(open, id === 2485 ? old : !old);
      return { open };
    }
    case 2347:
    case 2069: {
      const button = page.getByRole("button", { name: "More" });
      const menu = page.getByRole("menu");
      await button.click();
      await menu.waitFor();
      if (id === 2347) {
        const marker = () => page.evaluate(() => document.documentElement.hasAttribute("data-headlessui-focus-visible"));
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden" });
        const keyboard = await marker();
        await button.click();
        await page.getByRole("menuitem").first().click();
        await menu.waitFor({ state: "hidden" });
        const pointer = await marker();
        assert.deepEqual([keyboard, pointer], [!old, false]);
        return { keyboard, pointer };
      }
      const active = () => menu.evaluate(el => document.getElementById(el.getAttribute("aria-activedescendant") ?? "")?.textContent);
      await page.mouse.move(100, 80);
      await page.mouse.move(106, 80);
      await page.keyboard.press("Home");
      await page.waitForTimeout(150);
      assert.equal(await active(), "Alpha");
      await page.mouse.wheel(0, 58);
      await page.waitForTimeout(200);
      await page.mouse.move(106, 80);
      await page.waitForTimeout(120);
      assert.equal(await page.evaluate(() => document.elementFromPoint(106, 80)?.textContent), "Bravo");
      const highlighted = await active();
      assert.equal(highlighted, old ? "Bravo" : "Alpha");
      return { highlighted };
    }
    default: throw Error("Missing replay for " + id);
  }
}

export async function referenceReplay(browser: Browser, url: string, comparison: Comparison,
  serve: (file: string, pkg: keyof typeof dependencies) => Promise<void>) {
  const [id, previous, next, label] = comparison;
  const file = example(id);
  const touch = (file === "dialogs" && id !== 2919) || [3795, 3755, 3266].includes(id);
  async function run(old: boolean) {
    const pkg = old ? previous : next;
    await serve(file, pkg);
    const page = await browser.newPage(touch
      ? { hasTouch: true, isMobile: true, viewport: { width: 390, height: 760 } }
      : { viewport: { width: 900, height: 700 } });
    page.setDefaultTimeout(3500);
    const errors: Error[] = [];
    page.on("pageerror", e => errors.push(e));
    try {
      if (touch) {
        const client = await page.context().newCDPSession(page);
        await client.send("Emulation.setUserAgentOverride", {
          userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
          platform: "iPhone",
        });
      }
      await page.goto(url);
      await page.locator("#start").waitFor({ state: "attached" });
      const trial = file === "dialogs" ? dialog : file === "fields" ? fields : controls;
      const observation = await trial({ page, id, old });
      if (id === 3734) {
        assert.deepEqual(errors.map(e => e.message), old ? ["Unexpected undefined"] : []);
        return { ...observation, scrollError: errors.length > 0 };
      }
      assert.deepEqual(errors.map(e => e.name), id === 3465 && old ? ["TypeError"] : []);
      if (errors.length) assert.match(errors[0]!.message, /reading 'length'/);
      return observation;
    } catch (error) {
      throw new Error(`#${id} ${label} (${pkg})`, { cause: error });
    } finally {
      await page.close();
    }
  }
  const before = await run(true);
  const after = await run(false);
  const changed = JSON.stringify(before) !== JSON.stringify(after);
  const status = changed ? "manual-only" as const : "not-reproduced" as const;
  return {
    id, label, versions: [dependencies[previous], dependencies[next]],
    before, after, status, observed: [], fixedActions: [],
  };
}
