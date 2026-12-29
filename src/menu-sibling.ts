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
      !!menu.querySelector('[role="menuitem"]') && button.getAttribute("aria-expanded") === "true";
    const valid = () => location.href === url && safe(first) && safe(second) &&
      first.parentElement === second.parentElement && probe.queryComposed(opener) === first &&
      probe.queryComposed(selector) === second && probe.getReadableSelector(selector) === target;
    let original: HTMLElement | null;
    return {
      first,
      next() {
        original = linked(first);
        if (valid() && open(first, original) && original === probe.queryComposed(panel) &&
            original.contains(document.activeElement) && !original.contains(second) &&
            second.getAttribute("aria-expanded") === "false") {
          window.__kikuKeyProbeControl?.("start");
          return second;
        }
      },
      read() {
        const next = linked(second);
        if (!valid() || !original || !open(second, next) || !next.contains(document.activeElement) ||
            !next.id || next === original || original.contains(next) || next.contains(original) ||
            window.__kikuKeyProbeControl?.("read").pending !== 0 ||
            [next, original].some(el => el.getAnimations({ subtree: true }).length)) return;
        const item = JSON.stringify([target, next.id]);
        if (first.getAttribute("aria-expanded") === "false" && !visible(original) &&
            !probe.queryComposed(panel)?.getClientRects().length) return { broken: false, item, target };
        if (linked(first) === original && open(first, original)) return { broken: true, item, target };
      },
      cleanup() {
        window.__kikuKeyProbeControl?.("stop");
        if (location.href !== url) return false;
        for (const button of [second, first]) {
          const menu = linked(button);
          if (!open(button, menu)) continue;
          if (!menu.contains(document.activeElement) && document.activeElement === second) menu.focus();
          return menu.contains(document.activeElement);
        }
        return false;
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
    await page.waitForTimeout(250);
    return await session.evaluate(s => s?.read());
  } catch (error) {
    if (!(error instanceof Error && /Timeout|not attached|not visible/.test(error.message))) throw error;
  } finally {
    for (let i = 0; i < 2 && await session.evaluate(s => s?.cleanup()).catch(() => false); i++) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(60);
    }
    await session.dispose();
  }
}
