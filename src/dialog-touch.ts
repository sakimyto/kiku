// SPDX-License-Identifier: MIT
import type { Page } from "playwright-core";

// Opt-in Chromium device emulation. A motionless gesture alone is inconclusive.
// Require a cancelled trusted touchmove and a positive wheel control on exactly
// the same surface. Leave sliders, forms, snap views and custom panning alone.
export async function probeDialogTouch(page: Page, selector: string, remaining: () => number) {
  const session = await page.evaluateHandle(selector => {
    const probe = window.__kikuProbe;
    const modal = probe.queryComposed(selector);
    if (!(modal instanceof HTMLElement) || !modal.matches('dialog:modal,[aria-modal="true"]') ||
        !modal.contains(document.activeElement) || visualViewport?.scale !== 1 ||
        navigator.maxTouchPoints < 1 || String(navigator.platform) !== "iPhone") return;
    const candidates = [modal, ...modal.querySelectorAll<HTMLElement>("*")];
    const scrollable = (style: string) => style === "auto" || style === "scroll";
    const overflows = (el: Element) => {
      if (el.matches("input,select,textarea")) return false;
      const style = getComputedStyle(el);
      return style.visibility === "visible" &&
        ((el.scrollHeight > el.clientHeight + 1 && scrollable(style.overflowY)) ||
         (el.scrollWidth > el.clientWidth + 1 && scrollable(style.overflowX)));
    };
    // No overflow is out of scope. A null plan marks an ambiguous gesture.
    const skipped = { plan: null };
    const direction = (el: HTMLElement) => {
      if (el.matches("input,select,textarea")) return;
      const style = getComputedStyle(el);
      if (style.visibility !== "visible") return;
      const dx = el.scrollWidth - el.clientWidth;
      const dy = el.scrollHeight - el.clientHeight;
      if (el.clientHeight < 100 || el.clientWidth < 100) return;
      if (dy >= 120 && dx <= 1 && el.clientHeight >= 160 && scrollable(style.overflowY)) return "y";
      if (dx >= 120 && dy <= 1 && el.clientWidth >= 160 && scrollable(style.overflowX) &&
          style.direction === "ltr") return "x";
    };
    const ambiguous = (el: HTMLElement) => {
      if (!overflows(el)) return false;
      const style = getComputedStyle(el);
      return !["auto", "manipulation"].includes(style.touchAction) || style.scrollSnapType !== "none" ||
        style.scrollBehavior !== "auto" ||
        (el.clientWidth >= 100 && el.clientHeight >= 100 && !direction(el) &&
          ((el.scrollHeight - el.clientHeight >= 100 && scrollable(style.overflowY)) ||
           (el.scrollWidth - el.clientWidth >= 100 && scrollable(style.overflowX))));
    };
    if (candidates.length > 500) return candidates.some(el => direction(el) || ambiguous(el)) ? skipped : undefined;
    const boxes = candidates.filter(direction);
    if (boxes.length === 0) return candidates.some(ambiguous) ? skipped : undefined;
    if (boxes.length > 1) return skipped;
    const area = boxes[0]!;
    const id = area.id;
    const axis = direction(area);
    if (!axis) return skipped;
    const horizontal = axis === "x";
    const offset = () => horizontal ? area.scrollLeft : area.scrollTop;
    const rect = area.getBoundingClientRect();
    const x = Math.floor(rect.left + area.clientLeft + area.clientWidth / 2 + (horizontal ? 55 : 0));
    const y = Math.floor(rect.top + area.clientTop + area.clientHeight / 2 + (horizontal ? 0 : 55));
    if (x < (horizontal ? 128 : 12) || x > innerWidth - 12 ||
        y < (horizontal ? 12 : 128) || y > innerHeight - 12) return skipped;
    const hit = () => document.elementFromPoint(x, y);
    const surface = hit();
    const unsafe = 'a,button,label,input,select,textarea,video,audio,canvas,iframe,[contenteditable],[draggable="true"],' +
      '[role="button"],[role="slider"],[role="link"],[aria-roledescription],[data-kiku-ignore],[data-destructive],[aria-busy="true" i],[inert]';
    if (!surface || !area.contains(surface) || surface.closest(unsafe) || offset() !== 0) return skipped;
    for (let el: Element | null = surface; el; el = el.parentElement) {
      if (el !== area && area.contains(el) && overflows(el)) return skipped;
      const style = getComputedStyle(el);
      if (!["auto", "manipulation", "pan-" + axis].includes(style.touchAction) ||
          style.scrollSnapType !== "none" || style.scrollBehavior !== "auto") return skipped;
    }
    const path: number[] = [];
    for (let el = area; el !== modal; el = el.parentElement!) {
      path.unshift(Array.prototype.indexOf.call(el.parentElement!.children, el));
    }
    const box = axis + ":" + (area.id ? "#" + CSS.escape(area.id) : "path:" + path.join("."));
    if (area.id && document.getElementById(area.id) !== area) return skipped;
    const originX = window.scrollX;
    const originY = window.scrollY;
    const height = area.scrollHeight;
    const width = area.scrollWidth;
    const valid = () => {
      const current = area.getBoundingClientRect();
      return probe.queryComposed(selector) === modal && modal.matches('dialog:modal,[aria-modal="true"]') &&
        modal.contains(document.activeElement) && modal.contains(area) && area.id === id &&
        (!id || document.getElementById(id) === area) && area.contains(surface) && !surface.closest(unsafe) &&
        direction(area) === axis && window.scrollX === originX && window.scrollY === originY &&
        area.scrollHeight === height && area.scrollWidth === width &&
        Math.abs(current.top - rect.top) < 1 && Math.abs(current.left - rect.left) < 1 &&
        current.height === rect.height && current.width === rect.width &&
        !area.getAnimations({ subtree: true }).length;
    };
    if (!valid()) return skipped;
    let move: TouchEvent | undefined;
    let wheel: WheelEvent | undefined;
    const touch = (e: TouchEvent) => {
      if (e.isTrusted && e.target === surface) move ??= e;
    };
    const roll = (e: WheelEvent) => {
      if (e.isTrusted && e.target === surface && (horizontal ? e.deltaX : e.deltaY) > 0) wheel = e;
    };
    window.addEventListener("touchmove", touch, true);
    window.addEventListener("wheel", roll, true);
    return {
      plan: { x, y, box, axis },
      result() {
        if (!valid() || !move) return;
        if (move.defaultPrevented) {
          if (!wheel && offset() === 0 && hit() === surface) return "control" as const;
          if (wheel && !wheel.defaultPrevented && offset() > 12) return "blocked" as const;
        } else if (offset() > 12) return "moved" as const;
      },
      stop() {
        window.removeEventListener("touchmove", touch, true);
        window.removeEventListener("wheel", roll, true);
        if (valid() && offset()) area.scrollTo({ [horizontal ? "left" : "top"]: 0, behavior: "instant" });
      },
    };
  }, selector);
  try {
    const plan = await session.evaluate(s => s?.plan);
    if (plan === undefined) return;
    const skipped = { status: "skipped" as const };
    if (plan === null) return skipped;
    if (remaining() < 1200) return { status: "budget-exhausted" as const };
    const { x, y, box, axis } = plan;
    const horizontal = axis === "x";
    const client = await page.context().newCDPSession(page);
    let touching = false;
    try {
      const point = (step: number) => [{ id: 1, x: horizontal ? x - 18 * step : x, y: horizontal ? y : y - 18 * step }];
      await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: point(0) });
      touching = true;
      for (let i = 1; i <= 6; i++) {
        await page.waitForTimeout(35);
        await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: point(i) });
      }
      await page.waitForTimeout(100);
      await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      touching = false;
    } finally {
      if (touching) await client.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] }).catch(() => {});
      await client.detach().catch(() => {});
    }
    await page.waitForTimeout(200);
    const readResult = () => session.evaluate(s => s?.plan ? s.result() : undefined);
    const result = await readResult();
    if (result === "moved") return { status: "tested" as const, box, axis, blocked: false };
    if (result !== "control") return skipped;
    if (remaining() < 500) return { status: "budget-exhausted" as const };
    await page.mouse.move(x, y);
    if (await readResult() !== "control") return skipped;
    await page.mouse.wheel(horizontal ? 96 : 0, horizontal ? 0 : 96);
    await page.waitForTimeout(220);
    if (await readResult() === "blocked") return { status: "tested" as const, box, axis, blocked: true };
    return skipped;
  } finally {
    await session.evaluate(s => { if (s?.plan) s.stop(); }).catch(() => {});
    await session.dispose();
  }
}
