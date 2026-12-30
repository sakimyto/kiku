// SPDX-License-Identifier: MIT
import type { Page } from "playwright-core";
import { type ActivationOutcome, settleActivation } from "./activation-state.ts";

export async function probeDisabledToggle(
  page: Page, selector: string, remaining: () => number,
): Promise<ActivationOutcome & { cleanupIncomplete?: boolean }> {
  if (remaining() <= 100) return { status: "incomplete", budgetExhausted: true };
  const session = await page.evaluateHandle(selector => {
    const probe = window.__kikuProbe;
    const el = probe.queryComposed(selector);
    if (!(el instanceof HTMLElement)) return;
    const root = el.getRootNode();
    if (!(root instanceof Document || root instanceof ShadowRoot)) return;
    const roleOf = () => el.getAttribute("role") ?? (el instanceof HTMLInputElement ? el.type : null);
    const role = roleOf();
    if (role !== "switch" && role !== "checkbox" && role !== "radio") return;
    const safe = () => el.isConnected && el.matches('[aria-disabled="true" i]') &&
      !el.closest('form,a,summary,:disabled,[inert],[data-destructive],[data-kiku-ignore],[aria-busy="true" i],[aria-hidden="true" i]') &&
      !el.matches('[form],[formaction],[commandfor],[popovertarget],[contenteditable]') &&
      (!(el instanceof HTMLInputElement) || el.matches('[type="checkbox"],[type="radio"]')) &&
      roleOf() === role && probe.queryComposed(selector) === el;
    const read = () => el.getAttribute("aria-checked") ?? (el instanceof HTMLInputElement ? String(el.checked) : null);
    const checked = read();
    if (!safe() || (checked !== "true" && checked !== "false" && checked !== "mixed")) return;
    const native = el instanceof HTMLInputElement ? el.checked : undefined;
    const url = location.href;
    const target = probe.getReadableSelector(selector);
    const blocked = probe.watchBlockingOverlays();
    const restore: (() => void)[] = [];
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
        let rect = el.getBoundingClientRect();
        if (rect.bottom > innerHeight || rect.top < 0) {
          const left = scrollX, top = scrollY;
          restore.push(() => window.scrollTo({ left, top, behavior: "instant" }));
          for (let node: Element | null = el; node; ) {
            const parent: HTMLElement | null = node.parentElement;
            if (parent && (parent.scrollHeight > parent.clientHeight || parent.scrollWidth > parent.clientWidth)) {
              const left = parent.scrollLeft, top = parent.scrollTop;
              restore.push(() => parent.scrollTo({ left, top, behavior: "instant" }));
            }
            const tree = node.getRootNode();
            node = parent ?? (tree instanceof ShadowRoot ? tree.host : null);
          }
          el.scrollIntoView({ block: "center", behavior: "instant" });
          rect = el.getBoundingClientRect();
        }
        const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
        const hit = root.elementFromPoint(x, y);
        if (!hit || !el.contains(hit) || hit.closest("[data-destructive]")) return;
        const control = hit.closest("input,button,select,textarea,a,summary,[contenteditable]");
        if (!control || control === el) return { x, y };
      },
      read() {
        if (!delivered || location.href !== url || !safe() || !read() || probe.getReadableSelector(selector) !== target) return;
        const broken = read() !== checked || (el instanceof HTMLInputElement && el.checked !== native);
        return { broken, target, context: role };
      },
      blocked,
      stop() {
        el.removeEventListener("click", click, true);
        if (delivered) window.__kikuKeyProbeControl?.("stop");
        for (const reset of restore) reset();
      },
    };
  }, selector);
  try {
    const point = await session.evaluate(s => s?.point());
    if (!point) return { status: "skipped" };
    await page.mouse.click(point.x, point.y);
    const result = await settleActivation(session, remaining, true);
    const cleanupIncomplete = await session.evaluate(s => s?.blocked());
    return { ...result, cleanupIncomplete };
  } finally {
    await session.evaluate(s => s?.stop()).catch(() => {});
    await session.dispose();
  }
}
