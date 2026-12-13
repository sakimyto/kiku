// SPDX-License-Identifier: MIT
import type { Page } from "playwright-core";

// Reopen by keyboard only after Escape has restored focus to the opener.
// A missing observation cannot retire a prior Tab failure.
export async function probeMenuTab(page: Page, opener: string, panel: string, tabKey: string) {
  const ready = await page.evaluate((sel) => {
    const el = window.__kikuProbe.queryComposed(sel);
    return el === document.activeElement && el?.getAttribute("aria-expanded") === "false";
  }, opener);
  if (!ready) return;
  await page.keyboard.press("ArrowDown");

  // The first highlighted item can arrive several paints after the panel.
  const observation = await page
    .waitForFunction(
      ({ opener, panel }) => {
        const probe = window.__kikuProbe;
        const button = probe.queryComposed(opener);
        const menu = probe.queryComposed(panel);
        if (
          !button ||
          !menu ||
          menu !== document.activeElement ||
          !menu.matches('[role="menu"][tabindex="0"]') ||
          !menu.id ||
          button.getAttribute("aria-controls") !== menu.id ||
          button.getAttribute("aria-expanded") !== "true"
        )
          return;
        const current = () => {
          if (menu.closest('[aria-busy="true"]')) return;
          const item = document.getElementById(menu.getAttribute("aria-activedescendant") || "");
          if (item?.matches('[role="menuitem"]') && menu.contains(item) && item.getClientRects().length) return item;
        };
        const active = current();
        if (!active) return;
        let tab: KeyboardEvent | undefined;
        const capture = (event: KeyboardEvent) => {
          if (event.isTrusted && event.key === "Tab" && event.target === menu && current() === active) {
            tab = event;
          }
        };
        return {
          start() {
            // Earlier window capture listeners can schedule a focus handoff.
            window.__kikuKeyProbeControl?.("start");
            window.addEventListener("keydown", capture, true);
          },
          read() {
            if (!tab || !button.isConnected || button !== probe.queryComposed(opener)) return;
            if (window.__kikuKeyProbeControl?.("read").pending !== 0) return;
            const focused = document.activeElement;
            const open = button.getAttribute("aria-expanded");
            if (
              open === "false" &&
              !menu.getClientRects().length &&
              !probe.queryComposed(panel)?.getClientRects().length &&
              focused &&
              focused !== document.body &&
              focused !== button &&
              !menu.contains(focused)
            )
              return "exited";
            if (
              tab.defaultPrevented &&
              open === "true" &&
              focused === menu &&
              menu.getClientRects().length &&
              menu === probe.queryComposed(panel) &&
              current() === active &&
              !menu.getAnimations({ subtree: true }).length
            )
              return "blocked";
          },
          stop() {
            window.removeEventListener("keydown", capture, true);
            window.__kikuKeyProbeControl?.("stop");
          },
        };
      },
      { opener, panel },
      { timeout: 175 }
    )
    .catch((error) => {
      if (error.name !== "TimeoutError") throw error;
    });
  if (!observation) return;
  try {
    await observation.evaluate((o) => o?.start());
    await page.keyboard.press(tabKey);
    await page.evaluate(() => window.__kikuKeyProbeControl?.("seal"));
    // A cancelled key can still hand off focus asynchronously.
    await page.waitForTimeout(200);
    return await observation.evaluate((o) => o?.read());
  } finally {
    await observation.evaluate((o) => o?.stop()).catch(() => {});
    await observation.dispose();
  }
}
