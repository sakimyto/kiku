// SPDX-License-Identifier: MIT
import type { Page } from "playwright-core";
import { type ActivationResult, settleActivation } from "./activation-state.ts";

// The ordinary click has already opened this list and Escape has closed it.
// Tap the same button and require a trusted delivery before comparing outcomes.
export async function probeListboxTouch(
  page: Page, selector: string, panel: string, remaining: () => number,
): Promise<ActivationResult | undefined> {
  const session = await page.evaluateHandle(({ selector, panel }) => {
    const probe = window.__kikuProbe;
    const button = probe.queryComposed(selector);
    if (!(button instanceof HTMLButtonElement) || !button.matches('[aria-haspopup="listbox"]') ||
        button.type === "reset" || (button.form && button.type !== "button") ||
        button.matches('[commandfor],[popovertarget],[formaction]') || !navigator.maxTouchPoints) return;
    const url = location.href;
    const target = probe.getReadableSelector(selector);
    const valid = () => button.isConnected && location.href === url && probe.queryComposed(selector) === button &&
      probe.getReadableSelector(selector) === target && !button.closest(
        ':disabled,[inert],[aria-disabled="true" i],[aria-busy="true" i],[data-destructive],[data-kiku-ignore]');
    const visible = (el: Element) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
      el.getClientRects().length > 0;
    const root = button.getRootNode();
    if (!(root instanceof Document || root instanceof ShadowRoot)) return;
    const closed = () => !button.matches('[aria-expanded="true" i]') &&
      ![...root.querySelectorAll('[role="listbox"]')].some(visible);
    if (!valid() || !closed() || !visible(button) || root.activeElement !== button) return;
    let delivered = false;
    const receive = (event: TouchEvent) => {
      if (event.isTrusted && event.composedPath().includes(button)) delivered = true;
    };
    button.addEventListener("touchstart", receive, true);
    window.__kikuKeyProbeControl?.("start");
    return {
      read() {
        if (!delivered || !valid() || window.__kikuKeyProbeControl?.("read").pending ||
            button.getAnimations().length) return;
        if (closed()) return { broken: true, target, context: panel };
        const list = probe.queryComposed(panel);
        if (list?.matches('[role="listbox"]') && visible(list) && button.getAttribute("aria-controls") === list.id &&
            button.matches('[aria-expanded="true" i]')) return { broken: false, target, context: panel };
      },
      stop() {
        button.removeEventListener("touchstart", receive, true);
        window.__kikuKeyProbeControl?.("stop");
      },
    };
  }, { selector, panel });
  try {
    if (!await session.evaluate(s => !!s)) return;
    await page.locator(selector).first().tap({ timeout: 400 });
    const settled = await settleActivation(page, remaining, 240);
    const result = await session.evaluate(s => s?.read());
    if (result && !result.broken) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(60);
    }
    if (!settled) return;
    return result;
  } catch (error) {
    if (!(error instanceof Error && error.name === "TimeoutError")) throw error;
  } finally {
    await session.evaluate(s => s?.stop()).catch(() => {});
    await session.dispose();
  }
}
