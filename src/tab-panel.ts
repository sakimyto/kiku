// SPDX-License-Identifier: MIT
import type { Page } from "playwright-core";
import { type ActivationResult } from "./activation-state.ts";

// Clipping a panel to zero pixels can leave its role in the accessibility tree.
export function probeInactiveTabPanel(page: Page, selector: string, panelId: string): Promise<ActivationResult | undefined> {
  return page.evaluate(({ selector, panelId }) => {
    const tab = window.__kikuProbe.queryComposed(selector);
    const group = tab?.closest('[role="tablist"]');
    const root = tab?.getRootNode();
    if (!tab?.matches('[role="tab"][aria-selected="false"]') || !group ||
        group.matches('[aria-multiselectable="true" i]') || group.closest('[aria-busy="true" i]') ||
        !(root instanceof Document || root instanceof ShadowRoot) ||
        /\s/.test(panelId) || tab.getAttribute("aria-controls") !== panelId) return;
    const selected = [...group.querySelectorAll('[role="tab"][aria-selected="true"]')]
      .filter(el => el.closest('[role="tablist"]') === group);
    if (selected.length !== 1 || selected[0]!.getAttribute("aria-controls")?.split(/\s+/).includes(panelId)) return;
    const panel = root.getElementById(panelId);
    if (panel && (!panel.matches('[role="tabpanel"]') || panel.closest('[aria-busy="true" i],[data-kiku-ignore]'))) return;
    let exposed = !!panel;
    for (let el: Element | null = panel; el; ) {
      const style = getComputedStyle(el);
      if (el.matches('[hidden],[inert],[aria-hidden="true" i]') || style.display === "none" ||
          style.visibility !== "visible" || style.contentVisibility === "hidden") {
        exposed = false;
        break;
      }
      if (el.getAnimations().some(a => a.playState === "running")) return;
      const tree = el.getRootNode();
      el = el.assignedSlot ?? el.parentElement ?? (tree instanceof ShadowRoot ? tree.host : null);
    }
    return { broken: exposed, target: window.__kikuProbe.getReadableSelector(selector), context: panelId };
  }, { selector, panelId });
}
