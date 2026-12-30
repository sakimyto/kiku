// SPDX-License-Identifier: MIT
import type { Page } from "playwright-core";
import { type ActivationOutcome, settleActivation } from "./activation-state.ts";

// A newly disabled input can no longer receive keyboard input. Observe the
// button click and the options it reveals before any navigation probes.
export async function probeComboboxExpanded(
  page: Page, selector: string, click: () => Promise<void>, remaining: () => number,
): Promise<ActivationOutcome> {
  const session = await page.evaluateHandle(selector => {
    const probe = window.__kikuProbe;
    const button = probe.queryComposed(selector);
    const root = button?.getRootNode();
    if (!(button instanceof HTMLButtonElement) || !(root instanceof Document || root instanceof ShadowRoot) ||
        !root.querySelector('[role="combobox"]')) return;
    const visible = (el: Element) => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
        !el.closest('[hidden],[inert],[aria-hidden="true" i],[aria-busy="true" i],[data-kiku-ignore]');
    };
    const ids = (el: Element) => ["aria-controls", "aria-owns"]
      .flatMap(attr => el.getAttribute(attr)?.split(/\s+/).filter(Boolean) ?? []);
    const groups = '[role="group"],fieldset,[data-combobox],[data-reference-combobox],[data-scope="combobox"]';
    const group = button.closest(groups);
    const local = (el: Element) => group && el.closest(groups) === group;
    const alreadyOpen = new Set([...root.querySelectorAll('[role="listbox"]')].filter(visible));
    let delivered = false;
    const receive = (e: MouseEvent) => {
      if (!e.isTrusted || !e.composedPath().includes(button)) return;
      delivered = true;
      window.__kikuKeyProbeControl?.("start");
    };
    button.addEventListener("click", receive, true);
    return {
      read() {
        if (!delivered || !button.isConnected || button !== probe.queryComposed(selector)) return;
        const refs = ids(button);
        const lists = [...root.querySelectorAll('[role="listbox"]')]
          .filter(el => (refs.length ? refs.includes(el.id) : local(el)) && visible(el));
        const list = lists[0];
        if (!list) return "opening" as const;
        if (lists.length !== 1 || alreadyOpen.has(list)) return;
        const owners = [...root.querySelectorAll('[role="combobox"]')].filter(el =>
          refs.length ? ids(el).includes(list.id) : local(el));
        const owner = owners[0];
        if (owners.length !== 1 || !owner || owner === button || !visible(owner)) return;
        const owned = ids(owner);
        if (owned.length && !owned.includes(list.id)) return;
        if (![...list.querySelectorAll('[role="option"]')].some(el =>
          el.closest('[role="listbox"]') === list && visible(el))) return "opening" as const;
        const broken = !owner.matches('[aria-expanded="true" i]');
        if (broken && list.getAnimations({ subtree: true }).some(a => a.playState === "running")) return "settling" as const;
        return { broken, target: probe.getReadableSelector(owner), context: list.id || probe.getReadableSelector(list) };
      },
      stop() {
        button.removeEventListener("click", receive, true);
        if (delivered) window.__kikuKeyProbeControl?.("stop");
      },
    };
  }, selector);
  try {
    await click();
    return await settleActivation(session, remaining);
  } finally {
    await session.evaluate(s => s?.stop()).catch(() => {});
    await session.dispose();
  }
}
