// SPDX-License-Identifier: MIT
import type { Page } from "playwright-core";

// A portal may use a short-lived focus guard to bridge the DOM order. The
// guard can disappear during blur, before its own focusin reaches the page.
export async function probePopoverTab(page: Page, opener: string, panel: string, tabKey: string) {
  const observation = await page.evaluateHandle(({ opener, panel }) => {
    const probe = window.__kikuProbe;
    const button = probe.queryComposed(opener);
    const popup = probe.queryComposed(panel);
    const guard = button?.nextElementSibling;
    const busy = () => [button, popup].some(el => el?.closest('[aria-busy="true"]'));
    if (!(button instanceof HTMLButtonElement) || !popup?.id || !guard || busy() || document.activeElement !== button ||
        button.getAttribute("aria-controls") !== popup.id || button.getAttribute("aria-expanded") !== "true" ||
        !guard.matches('[aria-hidden="true"]') || !guard.getClientRects().length) return;

    let tab = false;
    let reachedGuard = false;
    const onKey = (event: KeyboardEvent) => {
      if (event.isTrusted && event.key === "Tab" && !event.shiftKey && event.target === button) tab = true;
    };
    const onBlur = (event: FocusEvent) => {
      if (tab && event.isTrusted && event.relatedTarget === guard) reachedGuard = true;
    };
    window.__kikuKeyProbeControl?.("start");
    window.addEventListener("keydown", onKey, true);
    button.addEventListener("focusout", onBlur, true);
    return {
      read() {
        const expanded = button.getAttribute("aria-expanded");
        const current = probe.queryComposed(panel);
        const closed = expanded === "false" && !popup.getClientRects().length && !current?.getClientRects().length;
        if (!tab || !button.isConnected || button !== probe.queryComposed(opener) || busy() ||
            window.__kikuKeyProbeControl?.("read").pending !== 0) return { closed };
        if (expanded === "true" && popup === current && button.getAttribute("aria-controls") === popup.id &&
            popup.getClientRects().length && probe.isFocusInside(panel)) return { closed, outcome: "entered" as const };
        if (closed && reachedGuard && !guard.getClientRects().length &&
            document.hasFocus() && document.activeElement === document.body) return { closed, outcome: "lost" as const };
        return { closed };
      },
      stop() {
        window.removeEventListener("keydown", onKey, true);
        button.removeEventListener("focusout", onBlur, true);
        window.__kikuKeyProbeControl?.("stop");
      },
    };
  }, { opener, panel });
  try {
    if (!await observation.evaluate(o => !!o)) return;
    await page.keyboard.press(tabKey);
    await page.evaluate(() => window.__kikuKeyProbeControl?.("seal"));
    // Allow the same delayed handoff as the menu Tab probe.
    await page.waitForTimeout(200);
    return await observation.evaluate(o => o?.read());
  } finally {
    await observation.evaluate(o => o?.stop()).catch(() => {});
    await observation.dispose();
  }
}
