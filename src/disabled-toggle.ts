// SPDX-License-Identifier: MIT
import type { Page } from "playwright-core";
import { type ActivationResult, settleActivation } from "./activation-state.ts";

export async function probeDisabledToggle(page: Page, selector: string, remaining: () => number): Promise<ActivationResult | undefined> {
  const session = await page.evaluateHandle(selector => {
    const probe = window.__kikuProbe;
    const el = probe.queryComposed(selector);
    if (!(el instanceof HTMLElement) || !el.matches('[role="switch"],[role="checkbox"],[role="radio"]')) return;
    const role = el.getAttribute("role")!;
    const safe = () => el.isConnected && el.matches('[aria-disabled="true" i]') &&
      !el.closest('form,a,summary,:disabled,[inert],[data-destructive],[data-kiku-ignore],[aria-busy="true" i],[aria-hidden="true" i]') &&
      !el.matches('[form],[formaction],[commandfor],[popovertarget],[contenteditable]') &&
      (!(el instanceof HTMLInputElement) || el.matches('[type="checkbox"],[type="radio"]')) &&
      el.getAttribute("role") === role && probe.queryComposed(selector) === el;
    const read = () => el.getAttribute("aria-checked");
    const checked = read();
    if (!safe() || (checked !== "true" && checked !== "false" && checked !== "mixed")) return;
    const native = el instanceof HTMLInputElement ? el.checked : undefined;
    const url = location.href;
    const target = probe.getReadableSelector(selector);
    let delivered = false;
    const click = (e: MouseEvent) => {
      if (!e.isTrusted || !e.composedPath().includes(el)) return;
      delivered = true;
      window.__kikuKeyProbeControl?.("start");
    };
    el.addEventListener("click", click, true);
    return {
      point() {
        if (!safe() || el.getAnimations().length || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return;
        const rect = el.getBoundingClientRect();
        const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
        const hit = document.elementFromPoint(x, y);
        if (hit && el.contains(hit) && !hit.closest('a,[data-destructive]') &&
            (hit === el || !hit.closest("input,button,select,textarea"))) return { x, y };
      },
      read() {
        if (!delivered || location.href !== url || !safe() || !read() || probe.getReadableSelector(selector) !== target) return;
        const broken = read() !== checked || (el instanceof HTMLInputElement && el.checked !== native);
        return { broken, target, context: role };
      },
      stop() {
        el.removeEventListener("click", click, true);
        if (delivered) window.__kikuKeyProbeControl?.("stop");
      },
    };
  }, selector);
  try {
    const point = await session.evaluate(s => s?.point());
    if (!point) return;
    await page.mouse.click(point.x, point.y);
    if (!await settleActivation(page, remaining, 100)) return;
    return await session.evaluate(s => s?.read());
  } finally {
    await session.evaluate(s => s?.stop()).catch(() => {});
    await session.dispose();
  }
}
