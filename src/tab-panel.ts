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
    const originalParent = original.parentElement;
    const beforePanels = new Set(root.querySelectorAll('[role="tabpanel"]'));
    const target = probe.getReadableSelector(selector);
    const idsOf = (el: Element, attr: string) => el.getAttribute(attr)?.split(/\s+/).filter(Boolean) ?? [];
    const labelled = (el: Element) => !!tab.id && idsOf(el, "aria-labelledby").includes(tab.id);
    let previous = "";
    return {
      read() {
        if (!tab.isConnected || !tab.matches('[aria-selected="false"]') || tab.closest('[role="tablist"]') !== group ||
            group.matches('[aria-multiselectable="true" i]') || group.closest('[aria-busy="true" i]')) return;
        const otherTabs = [...group.querySelectorAll('[role="tab"]')]
          .filter(el => el !== tab && el.closest('[role="tablist"]') === group);
        const selected = otherTabs.filter(el => el.matches('[aria-selected="true"]'));
        if (selected.length !== 1 || idsOf(selected[0]!, "aria-controls").includes(panelId)) return;
        const clean = { broken: false, target, context: panelId };
        let panel: Element = original;
        if (!original.isConnected) {
          // A remount can change both the panel ID and the tab's controls.
          // Keep the original check ID, but require a unique match to test.
          const nextControls = idsOf(tab, "aria-controls");
          const ownsPanel = (t: Element, el: Element) =>
            (!!el.id && idsOf(t, "aria-controls").includes(el.id)) ||
            (!!t.id && idsOf(el, "aria-labelledby").includes(t.id));
          const ownedByOtherTab = (el: Element) => otherTabs.some(t => ownsPanel(t, el));
          const panels = [...root.querySelectorAll('[role="tabpanel"]')];
          const candidates = panels.filter(el =>
            el.id === panelId || (!!el.id && nextControls.includes(el.id)) || labelled(el));
          if (!candidates.length) {
            const allOtherTabs = [...root.querySelectorAll('[role="tab"]')].filter(el => el !== tab);
            const ownedByAnyOtherTab = (el: Element) => allOtherTabs.some(t => ownsPanel(t, el));
            if (panels.some(el => !beforePanels.has(el) && !ownedByAnyOtherTab(el))) return;
            if (originalParent?.isConnected && [...originalParent.querySelectorAll('[role="tabpanel"]')].some(el =>
              (!nextControls.includes(panelId) || (!el.id && !el.hasAttribute("aria-labelledby"))) && !ownedByOtherTab(el))) return;
            return clean;
          }
          if (candidates.length !== 1) return;
          const candidate = candidates[0]!;
          if (ownedByOtherTab(candidate) || (candidate.hasAttribute("aria-labelledby") && !labelled(candidate))) return;
          panel = candidate;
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
    await page.evaluate(() => window.__kikuKeyProbeControl?.("stop")).catch(() => {});
    await session.dispose();
  }
}
