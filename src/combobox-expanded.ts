// SPDX-License-Identifier: MIT
import type { Page } from "playwright-core";
import { type ActivationResult, settleActivation } from "./activation-state.ts";

// A newly disabled input can no longer receive keyboard input. Observe the
// button click and the options it reveals before any navigation probes.
export async function probeComboboxExpanded(
  page: Page, selector: string, click: () => Promise<void>, remaining: () => number,
): Promise<ActivationResult | undefined> {
  const session = await page.evaluateHandle(selector => {
    const probe = window.__kikuProbe;
    const button = probe.queryComposed(selector);
    const root = button?.getRootNode();
    if (!(button instanceof HTMLButtonElement) || !(root instanceof Document || root instanceof ShadowRoot) ||
        !root.querySelector('[role="combobox"]')) return;
    let delivered = false;
    const receive = (e: MouseEvent) => {
      if (!e.isTrusted || !e.composedPath().includes(button)) return;
      delivered = true;
      window.__kikuKeyProbeControl?.("start");
    };
    button.addEventListener("click", receive, true);
    return {
      delivered: () => delivered,
      read() {
        const id = button.getAttribute("aria-controls");
        if (!id || !button.isConnected || button !== probe.queryComposed(selector)) return;
        const list = root.getElementById(id);
        const linked = '[role="combobox"][aria-controls="' + CSS.escape(id) + '"]';
        const owners = root.querySelectorAll(linked);
        const owner = owners[0];
        if (!list?.matches('[role="listbox"]') || owners.length !== 1 || !owner || owner === button ||
            probe.queryComposed(linked) !== owner) return;
        const visible = (el: Element) => {
          const box = el.getBoundingClientRect();
          return box.width > 0 && box.height > 0 && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
            !el.closest('[hidden],[inert],[aria-hidden="true" i],[aria-busy="true" i],[data-kiku-ignore]');
        };
        if (!visible(owner) || !visible(list) || list.getAnimations().length ||
            ![...list.querySelectorAll('[role="option"]')].some(el => el.closest('[role="listbox"]') === list && visible(el))) return;
        return { broken: !owner.matches('[aria-expanded="true" i]'), target: probe.getReadableSelector(linked), context: id };
      },
      stop() {
        button.removeEventListener("click", receive, true);
        if (delivered) window.__kikuKeyProbeControl?.("stop");
      },
    };
  }, selector);
  try {
    await click();
    if (!await session.evaluate(s => s?.delivered()) || !await settleActivation(page, remaining)) return;
    return await session.evaluate(s => s?.read());
  } finally {
    await session.evaluate(s => s?.stop()).catch(() => {});
    await session.dispose();
  }
}
