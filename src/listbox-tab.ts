// SPDX-License-Identifier: MIT
import type { Page } from "playwright-core";

// A button opens an options panel, but making its wrapper inert can leave
// focus outside the list. Editable comboboxes deliberately keep input focus.
export async function probeListboxTab(
  page: Page, opener: string, panel: string, key: string, reopen: boolean, onBlocked?: () => Promise<void>,
) {
  if (reopen) {
    const ready = await page.evaluate(sel => {
      const trigger = window.__kikuProbe.queryComposed(sel);
      return trigger === document.activeElement &&
        trigger?.matches('button[aria-haspopup="listbox"][aria-expanded="false"]') &&
        !trigger.closest(':disabled, [aria-disabled="true" i], [inert], [aria-busy="true" i]');
    }, opener);
    if (!ready) return;
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(130);
  }
  const session = await page.evaluateHandle(({ opener, panel, reopen }) => {
    const probe = window.__kikuProbe;
    const button = probe.queryComposed(opener);
    const list = probe.queryComposed(panel);
    if (!(button instanceof HTMLButtonElement) || !(list instanceof HTMLElement) ||
        !button.matches('[aria-haspopup="listbox"]') || !list.id ||
        !list.matches('[role="listbox"][tabindex="0"]') || document.getElementById(list.id) !== list) return;
    const inert = list.closest("[inert]");
    const listId = list.id;
    const focused = document.activeElement;
    if (reopen ? inert || focused !== list : !inert || (focused !== button && focused !== document.body)) return;
    const unchanged = () => button === probe.queryComposed(opener) &&
      !button.closest(':disabled, [aria-disabled="true" i], [inert], [aria-busy="true" i]');
    const open = () => unchanged() && list.id === listId && document.getElementById(listId) === list &&
      button.getAttribute("aria-controls") === listId &&
      button.getAttribute("aria-expanded") === "true" && probe.queryComposed(panel) === list &&
      list.closest("[inert]") === inert && !list.closest('[aria-disabled="true" i], [aria-busy="true" i]') &&
      list.getClientRects().length && getComputedStyle(list).visibility === "visible" &&
      Array.from(list.querySelectorAll('[role="option"]')).some(el =>
        el.getClientRects().length && !el.matches(':disabled, [aria-disabled="true" i]')) &&
      !list.getAnimations({ subtree: true }).length && !inert?.getAnimations().length;
    if (!open()) return;
    let seen = false;
    const capture = (event: KeyboardEvent) => {
      if (event.isTrusted && event.key === "Tab" && !event.shiftKey && event.target === focused && open()) seen = true;
    };
    window.__kikuKeyProbeControl?.("start");
    window.addEventListener("keydown", capture, true);
    return {
      read() {
        if (!seen || !unchanged() || window.__kikuKeyProbeControl?.("read").pending !== 0) return;
        const active = document.activeElement;
        if (inert) {
          if (open() && !list.contains(active) && !list.closest("dialog:modal")) return "blocked" as const;
        } else if (active && active !== document.body && active !== button && !list.contains(active) &&
            button.getAttribute("aria-expanded") === "false" && !list.getClientRects().length &&
            !probe.queryComposed(panel)?.getClientRects().length) return "exited" as const;
      },
      toggle() {
        if (seen && inert && open() && button.matches('button[type="button"]')) return button;
      },
      stop() {
        window.removeEventListener("keydown", capture, true);
        window.__kikuKeyProbeControl?.("stop");
        return !!(seen && !inert && open() && list === document.activeElement);
      },
    };
  }, { opener, panel, reopen });
  try {
    if (await session.evaluate(s => !!s)) {
      await page.keyboard.press(key);
      await page.evaluate(() => window.__kikuKeyProbeControl?.("seal"));
      await page.waitForTimeout(220);
      const outcome = await session.evaluate(s => s?.read());
      if (outcome === "blocked") {
        await onBlocked?.();
        // Never re-resolve a selector to a new button after Tab or a rerender.
        const button = await session.evaluateHandle(s => s?.toggle());
        try {
          await button.asElement()?.click({ timeout: 300 }).catch(() => {});
        } finally {
          await button.dispose();
        }
      }
      return outcome;
    }
  } finally {
    const escape = await session.evaluate(s => s?.stop()).catch(() => false);
    await session.dispose();
    if (escape) await page.keyboard.press("Escape").catch(() => {});
  }
}
