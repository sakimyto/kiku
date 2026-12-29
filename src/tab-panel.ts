// SPDX-License-Identifier: MIT
import type { Page } from "playwright-core";
import { settleActivation } from "./activation-state.ts";

export async function probeInactiveTabPanel(
  page: Page, selector: string, press: () => Promise<boolean | undefined>, remaining: () => number,
) {
  const session = await page.evaluateHandle(selector => {
    const probe = window.__kikuProbe;
    const tab = probe.queryComposed(selector);
    const group = tab?.closest('[role="tablist"]');
    const root = tab?.getRootNode();
    const panelId = tab?.getAttribute("aria-controls");
    if (!tab?.matches('[role="tab"][aria-selected="true"]') || !group || !panelId || /\s/.test(panelId) ||
        !(root instanceof Document || root instanceof ShadowRoot)) return;
    const original = root.getElementById(panelId);
    if (!original?.matches('[role="tabpanel"]')) return;
    const target = probe.getReadableSelector(selector);
    const labelled = (el: Element) => tab.id && el.getAttribute("aria-labelledby")?.split(/\s+/).includes(tab.id);
    const linked = labelled(original);
    let previous = "";
    return {
      read() {
        if (!tab.isConnected || !tab.matches('[aria-selected="false"]') || tab.closest('[role="tablist"]') !== group ||
            group.matches('[aria-multiselectable="true" i]') || group.closest('[aria-busy="true" i]')) return;
        const selected = [...group.querySelectorAll('[role="tab"][aria-selected="true"]')]
          .filter(el => el.closest('[role="tablist"]') === group);
        if (selected.length !== 1 || selected[0]!.getAttribute("aria-controls")?.split(/\s+/).includes(panelId)) return;
        const clean = { broken: false, target, context: panelId };
        let panel = original;
        if (!original.isConnected) {
          // Headless UI replaces the panel with a labelled placeholder. An
          // unrelated element that reuses the ID cannot stand in for the tab.
          const replacement = root.getElementById(panelId);
          if (!linked || !replacement?.matches('[role="tabpanel"]') || !labelled(replacement) ||
              tab.getAttribute("aria-controls") !== panelId) return clean;
          panel = replacement;
        }
        if (panel.closest('[aria-busy="true" i],[data-kiku-ignore]')) return;
        // Clipping or zero opacity alone does not remove an accessible role.
        let moving = false;
        for (let el: Element | null = panel; el; ) {
          const style = getComputedStyle(el);
          if (el.matches('[hidden],[inert],[aria-hidden="true" i]') || style.display === "none" ||
              style.visibility !== "visible" || style.contentVisibility === "hidden") return clean;
          moving ||= el.getAnimations({ subtree: el === panel }).some(a => a.playState === "running");
          const tree = el.getRootNode();
          el = el.assignedSlot ?? el.parentElement ?? (tree instanceof ShadowRoot ? tree.host : null);
        }
        if (moving) return "settling" as const;
        const snapshot = JSON.stringify([panel, ...panel.querySelectorAll("*")].map(el => {
          const style = getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          return [el.getAttribute("style"), style.opacity, style.transform, rect.x, rect.y, rect.width, rect.height];
        }));
        const changed = previous && previous !== snapshot;
        previous = snapshot;
        if (changed) return "settling" as const;
        return { broken: true, target, context: panelId };
      },
    };
  }, selector);
  try {
    const responded = await press();
    const panel = responded ? await settleActivation(session, remaining) : undefined;
    return { responded, panel };
  } finally {
    await session.dispose();
  }
}
