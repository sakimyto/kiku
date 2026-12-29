// SPDX-License-Identifier: MIT
import type { JSHandle, Page } from "playwright-core";

// After the ordinary Escape check, replay one ordered pair of discovered
// buttons. Keep both DOM identities across clicks, including portalled panels.
export async function probeMenuSibling(page: Page, opener: string, panel: string, siblings: string[]) {
  const session = await page.evaluateHandle(({ opener, panel, siblings }) => {
    const probe = window.__kikuProbe;
    const url = location.href;
    const excluded = 'dialog,[role="dialog"],[role="menu"],[role="menuitem"],[inert],:disabled,' +
      '[aria-disabled="true" i],[aria-busy="true" i],[aria-hidden="true" i],[data-kiku-ignore],[data-destructive]';
    const visible = (el: Element) => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    };
    const safe = (el: Element | null): el is HTMLButtonElement => el instanceof HTMLButtonElement &&
      el.matches('button[aria-haspopup="menu"]') && !el.closest(excluded) && !el.matches("[formaction],[commandfor],[popovertarget]") &&
      el.type !== "reset" && (!el.form || el.type === "button") && visible(el);
    const first = probe.queryComposed(opener);
    if (!safe(first) || first.getAttribute("aria-expanded") !== "false") return;
    const selector = siblings.find(sel => {
      const el = probe.queryComposed(sel);
      return safe(el) && first.parentElement === el.parentElement &&
        !!(first.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    if (!selector) return;
    const second = probe.queryComposed(selector);
    if (!safe(second) || second.getAttribute("aria-expanded") !== "false") return;
    const target = probe.getReadableSelector(selector);
    const linked = (button: HTMLButtonElement) => document.getElementById(button.getAttribute("aria-controls") ?? "");
    const open = (button: HTMLButtonElement, menu: HTMLElement | null): menu is HTMLElement =>
      !!menu && menu.matches('[role="menu"]') && visible(menu) && !menu.parentElement?.closest('[role="menu"]') &&
      !menu.closest('[aria-busy="true" i],[inert],[aria-hidden="true" i]') &&
      !!menu.querySelector('[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"]') &&
      button.getAttribute("aria-expanded") === "true";
    const valid = () => location.href === url && safe(first) && safe(second) &&
      first.parentElement === second.parentElement && probe.queryComposed(opener) === first &&
      probe.queryComposed(selector) === second && probe.getReadableSelector(selector) === target;
    let original: HTMLElement | null;
    const appearance = (menu: HTMLElement) => {
      const { top, left, width, height } = menu.getBoundingClientRect();
      return [top, left, width, height, getComputedStyle(menu).opacity];
    };
    let initial: ReturnType<typeof appearance>;
    let moved = false;
    const pending = new Set<number>();
    let restoreFrames: (() => void) | undefined;
    const trackFrames = () => {
      const request = window.requestAnimationFrame;
      const cancel = window.cancelAnimationFrame;
      const schedule = (callback: FrameRequestCallback) => {
        const id = request.call(window, time => {
          pending.delete(id);
          callback.call(window, time);
        });
        pending.add(id);
        return id;
      };
      const unschedule = (id: number) => {
        cancel.call(window, id);
        pending.delete(id);
      };
      restoreFrames = () => {
        if (window.requestAnimationFrame === schedule) window.requestAnimationFrame = request;
        if (window.cancelAnimationFrame === unschedule) window.cancelAnimationFrame = cancel;
        pending.clear();
        restoreFrames = undefined;
      };
      return Reflect.set(window, "requestAnimationFrame", schedule) &&
        Reflect.set(window, "cancelAnimationFrame", unschedule);
    };
    const read = () => {
      const next = linked(second);
      if (!valid() || !original || !open(second, next) || !next.contains(document.activeElement) ||
          !next.id || next === original || original.contains(next) || next.contains(original) ||
          window.__kikuKeyProbeControl?.("read").pending !== 0 ||
          [next, original].some(el => el.getAnimations({ subtree: true }).length)) return;
      const item = JSON.stringify([target, next.id]);
      if (first.getAttribute("aria-expanded") === "false" && !visible(original) &&
          !probe.queryComposed(panel)?.getClientRects().length) return { broken: false, item, target };
      if (linked(first) === original && open(first, original)) return { broken: true, item, target };
    };
    return {
      first,
      next() {
        original = linked(first);
        if (valid() && open(first, original) && original === probe.queryComposed(panel) &&
            original.contains(document.activeElement) && !original.contains(second) &&
            second.getAttribute("aria-expanded") === "false") {
          initial = appearance(original);
          if (!trackFrames()) return;
          window.__kikuKeyProbeControl?.("start");
          return second;
        }
      },
      poll(elapsed: number) {
        const result = read();
        if (result?.broken === false || (elapsed >= 250 && !pending.size)) return { result };
        if (original && !moved) moved = appearance(original).some((value, i) => value !== initial[i]);
        if (elapsed >= 800) return { result: moved ? undefined : result };
      },
      cleanup(secondMenu: boolean) {
        restoreFrames?.();
        window.__kikuKeyProbeControl?.("stop");
        if (location.href !== url) return false;
        const button = secondMenu ? second : first;
        const controlled = linked(button);
        const menu = secondMenu || (controlled && visible(controlled)) ? controlled : probe.queryComposed(panel);
        if (button.getAttribute("aria-expanded") !== "true" && !(menu && visible(menu))) return false;
        if (!menu?.contains(document.activeElement)) {
          if (menu instanceof HTMLElement) menu.focus();
          if (!menu?.contains(document.activeElement)) {
            menu?.querySelector<HTMLElement>('button,[tabindex],a[href]')?.focus();
          }
          if (!menu?.contains(document.activeElement)) button.focus();
        }
        return menu?.contains(document.activeElement) || document.activeElement === button;
      },
    };
  }, { opener, panel, siblings });
  const click = async (handle: JSHandle<HTMLButtonElement | undefined>) => {
    try {
      const button = handle.asElement();
      if (!button) return false;
      await button.click({ timeout: 350 });
      return true;
    } finally {
      await handle.dispose();
    }
  };
  try {
    if (!await click(await session.evaluateHandle(s => s?.first))) return;
    await page.waitForTimeout(100);
    if (!await click(await session.evaluateHandle(s => s?.next()))) return;
    await page.evaluate(() => window.__kikuKeyProbeControl?.("seal"));
    const start = performance.now();
    await page.waitForTimeout(120);
    for (;;) {
      const elapsed = performance.now() - start;
      const sample = await session.evaluate((s, ms) => s?.poll(ms), elapsed);
      if (sample || elapsed >= 800) return sample?.result;
      await page.waitForTimeout(Math.min(60, (elapsed < 250 ? 250 : 800) - elapsed));
    }
  } catch (error) {
    if (!(error instanceof Error && /Timeout|not attached|not visible/.test(error.message))) throw error;
  } finally {
    for (const second of [true, false]) {
      if (!await session.evaluate((s, next) => s?.cleanup(next), second).catch(() => false)) continue;
      await page.keyboard.press("Escape");
      await page.waitForTimeout(60);
    }
    await session.dispose();
  }
}
