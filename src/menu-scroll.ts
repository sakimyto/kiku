// SPDX-License-Identifier: MIT
import type { Page } from "playwright-core";

// Bound the extra input to one short viewport of a flat, vertical menu. Never
// activate a menu item. A disabled row or a virtualized list needs its own model.
export async function probeMenuScroll(page: Page, selector: string, remaining: () => number) {
  const session = await page.evaluateHandle(selector => {
    const menu = window.__kikuProbe.queryComposed(selector);
    if (!(menu instanceof HTMLElement) || document.activeElement !== menu ||
        !menu.matches('[role="menu"]:not([aria-orientation="horizontal" i])') ||
        !["auto", "scroll"].includes(getComputedStyle(menu).overflowY) || menu.scrollHeight <= menu.clientHeight) return;
    const rows = Array.from(menu.children);
    const key = "aria-activedescendant";
    const active = () => document.getElementById(menu.getAttribute(key) ?? "");
    const highlighted = active();
    if (!highlighted) return;
    const first = rows.indexOf(highlighted);
    const valid = () => document.activeElement === menu && menu === window.__kikuProbe.queryComposed(selector) &&
      !menu.closest('[aria-busy="true"]') &&
      menu.children.length === rows.length && rows.every((row, i) => row === menu.children[i] && row.id &&
        document.getElementById(row.id) === row && row.matches('[role="menuitem"]') && row.getClientRects().length &&
        !row.closest(':disabled, [aria-disabled="true" i], [inert], [aria-hidden="true" i], [aria-busy="true"]'));
    if (first < 0 || !valid()) return;
    const top = menu.scrollTop;
    const rect = menu.getBoundingClientRect();
    const bottom = rect.top + menu.clientTop + menu.clientHeight;
    const target = rows.findIndex((row, i) => i > first && row.getBoundingClientRect().bottom > bottom + 1);
    const steps = target - first;
    if (steps < 1 || steps > 4) return;
    const item = highlighted.getBoundingClientRect();
    const x = Math.floor(item.left + item.width / 2), y = Math.floor(item.top + item.height / 2);
    const underPointer = () => document.elementFromPoint(x, y)?.closest('[role="menuitem"]');
    if (underPointer() !== rows[first]) return;
    let positioned = false;
    let moved = false;
    let arrow: KeyboardEvent | undefined;
    const onMove = (event: PointerEvent) => {
      if (!event.isTrusted) return;
      if (Math.abs(event.clientX - x) > 1 || Math.abs(event.clientY - y) > 1) moved = true;
      else if (underPointer() === rows[first]) positioned = true;
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.isTrusted && event.key === "ArrowDown" && event.target === menu) arrow = event;
    };
    const replaced = new Set<string | null>();
    const changes = new MutationObserver(records => records.forEach(r => replaced.add(r.oldValue)));
    return {
      plan: { x, y, steps },
      start() {
        window.addEventListener("pointermove", onMove, true);
        window.addEventListener("keydown", onKey, true);
        changes.observe(menu, { attributes: true, attributeFilter: [key], attributeOldValue: true });
      },
      begin(step: number) {
        if (!valid() || !positioned || moved || menu.scrollTop !== top || active() !== rows[first + step - 1]) return false;
        arrow = undefined;
        replaced.clear();
        window.__kikuKeyProbeControl?.("start");
        return true;
      },
      read(step: number) {
        const pending = window.__kikuKeyProbeControl?.("read").pending;
        window.__kikuKeyProbeControl?.("stop");
        if (pending !== 0 || !arrow?.defaultPrevented || moved || !valid()) return;
        const next = rows[first + step]!;
        if (step < steps) return active() === next ? "advance" as const : undefined;
        if (menu.scrollTop <= top || menu.getBoundingClientRect().top !== rect.top ||
            next.getBoundingClientRect().bottom > bottom + 1) return;
        const hovered = underPointer();
        if (!hovered || !rows.includes(hovered) || hovered === next) return;
        if (active() === next) return "advanced" as const;
        // Require a real transition to the intended item, then a reversal to
        // the row under the stationary pointer. A missed key proves neither.
        if (replaced.has(next.id) && active() === hovered) return "stolen" as const;
      },
      stop() {
        changes.disconnect();
        window.removeEventListener("pointermove", onMove, true);
        window.removeEventListener("keydown", onKey, true);
        window.__kikuKeyProbeControl?.("stop");
      },
    };
  }, selector);
  let moved = false;
  try {
    const plan = await session.evaluate(s => s?.plan);
    if (!plan || remaining() < 450 + plan.steps * 100) return;
    await session.evaluate(s => s?.start());
    await page.mouse.move(plan.x, plan.y);
    moved = true;
    for (let step = 1; step <= plan.steps; step++) {
      if (remaining() < 450 || !await session.evaluate((s, i) => s?.begin(i), step)) return;
      await page.keyboard.press("ArrowDown");
      await page.evaluate(() => window.__kikuKeyProbeControl?.("seal"));
      await page.waitForTimeout(step === plan.steps ? 200 : 100);
      const outcome = await session.evaluate((s, i) => s?.read(i), step);
      if (outcome !== "advance") return outcome && { outcome, step };
    }
  } finally {
    await session.evaluate(s => s?.stop()).catch(() => {});
    await session.dispose();
    if (moved) await page.mouse.move(0, 0).catch(() => {});
  }
}
