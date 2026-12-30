// SPDX-License-Identifier: MIT
import type { Page } from "playwright-core";
import { type ActivationResult, settleActivation } from "./activation-state.ts";

type ListboxTouchResult =
  | ({ status: "tested" } & ActivationResult)
  | { status: "skipped" }
  | { status: "budget-exhausted" }
  | { status: "cleanup-incomplete" };

// The ordinary click has already opened this list and Escape has closed it.
// Tap the same button and require a trusted delivery before comparing outcomes.
export async function probeListboxTouch(
  page: Page, selector: string, panel: string, remaining: () => number,
): Promise<ListboxTouchResult> {
  // Reserve time to dismiss the list even when the tap is inconclusive.
  if (remaining() <= 1400) return { status: "budget-exhausted" };
  const session = await page.evaluateHandle(({ selector, panel }) => {
    const probe = window.__kikuProbe;
    const button = probe.queryComposed(selector);
    if (!(button instanceof HTMLButtonElement) || !button.matches('[aria-haspopup="listbox"]') ||
        !navigator.maxTouchPoints) return;
    const url = location.href;
    const target = probe.getReadableSelector(selector);
    const valid = () => button.isConnected && location.href === url && probe.queryComposed(selector) === button &&
      probe.getReadableSelector(selector) === target && button.type !== "reset" && (!button.form || button.type === "button") &&
      !button.matches('[commandfor],[popovertarget],[formaction]') && !button.closest(
        ':disabled,[inert],[aria-disabled="true" i],[aria-busy="true" i],[data-destructive],[data-kiku-ignore]');
    const visible = (el: Element) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
      el.getClientRects().length > 0;
    const root = button.getRootNode();
    if (!(root instanceof Document || root instanceof ShadowRoot)) return;
    const controlled = () => button.getAttribute("aria-controls")?.split(/\s+/) ?? [];
    const ids = new Set(controlled());
    const moving = (el: Element) => el.getAnimations({ subtree: true }).some(a => a.playState === "running");
    const listState = () => {
      for (const id of controlled()) ids.add(id);
      const lists = [probe.queryComposed(panel), ...Array.from(ids, id => root.getElementById(id))]
        .filter((el): el is Element => !!el?.matches('[role="listbox"]'));
      if (lists.some(visible)) return "open";
      return lists.some(el => el.getClientRects().length && moving(el)) ? "settling" : "closed";
    };
    const open = () => button.matches('[aria-expanded="true" i]') || listState() !== "closed";
    if (!valid() || open() || !visible(button) || root.activeElement !== button) return;
    const blocked = probe.watchBlockingOverlays();
    const restored = () => !open() && !blocked();
    let delivered = false;
    const receive = (event: TouchEvent) => {
      if (event.isTrusted && event.composedPath().includes(button)) delivered = true;
    };
    button.addEventListener("touchstart", receive, true);
    window.__kikuKeyProbeControl?.("start");
    return {
      read() {
        if (!delivered) return;
        const state = listState();
        if (state === "open") return { broken: false, target, context: panel };
        if (!valid()) return;
        if (state === "settling" || button.matches('[aria-expanded="true" i]') || moving(button)) return "settling" as const;
        return { broken: true, target, context: panel };
      },
      restored,
      canDismiss() {
        if (!open() || !valid() || !visible(button)) return false;
        const rect = button.getBoundingClientRect();
        const hit = root.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return !!hit && button.contains(hit) && !hit.closest("[data-destructive]") &&
          hit.closest("button,a,input,select,textarea,summary,[contenteditable]") === button;
      },
      stop() {
        button.removeEventListener("touchstart", receive, true);
        window.__kikuKeyProbeControl?.("stop");
      },
    };
  }, { selector, panel });
  const trigger = page.locator(selector).first();
  const waitForClose = () => session.evaluate(async (s, limit) => {
    const end = performance.now() + limit;
    while (s && !s.restored()) {
      if (performance.now() >= end) return false;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    return true;
  }, Math.min(250, remaining()));
  let result: ListboxTouchResult = { status: "skipped" };
  try {
    if (!await session.evaluate(s => !!s)) return result;
    try {
      await trigger.tap({ timeout: 400 });
      const observed = await settleActivation(session, remaining);
      if (observed.status === "tested") result = observed;
      else if (observed.status === "incomplete" && observed.budgetExhausted) result = { status: "budget-exhausted" };
    } catch (error) {
      if (!(error instanceof Error && error.name === "TimeoutError")) throw error;
    } finally {
      await session.evaluate(s => s?.stop()).catch(() => {});
      if (!await session.evaluate(s => s?.restored())) {
        await page.keyboard.press("Escape");
        if (!await waitForClose()) {
          if (remaining() > 0 && await session.evaluate(s => s?.canDismiss())) {
            await trigger.click({ timeout: Math.max(1, Math.min(200, remaining())) }).catch(error => {
              if (error.name !== "TimeoutError") throw error;
            });
          }
          if (!await waitForClose()) result = { status: "cleanup-incomplete" };
        }
      }
    }
    if (result.status !== "cleanup-incomplete" && remaining() <= 0) return { status: "budget-exhausted" };
    return result;
  } finally {
    await session.dispose();
  }
}
