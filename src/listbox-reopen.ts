// SPDX-License-Identifier: MIT
import type { Page } from "playwright-core";

type Direction = "ArrowUp" | "ArrowDown";

export type ListboxKeyboardOpenProbe =
  | {
      status: "broken";
      key: Direction;
      witnessKey: Direction;
      panelSelector: string;
      optionCount: number;
      settleMs: number;
    }
  | { status: "clean" | "inconclusive" };

type ListboxState = {
  open: boolean;
  optionCount: number;
  active: boolean;
  focusOnTrigger: boolean;
  expanded: boolean;
  multiselectable: boolean;
  panelSelector: string | null;
};

const frames = (page: Page, count = 2) =>
  page.evaluate((n) => new Promise<void>((resolve) => {
    const step = (left: number) => left <= 0 ? resolve() : requestAnimationFrame(() => step(left - 1));
    step(n);
  }), count);

const stateInPage = ({ opener, panel }: { opener: string; panel: string }): ListboxState => {
  const probe = window.__kikuProbe;
  const trigger = probe.queryComposed(opener);
  const visible = (node: Element | null): node is HTMLElement => {
    if (!(node instanceof HTMLElement)) return false;
    const style = getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden" || style.contentVisibility === "hidden" || Number(style.opacity) === 0) return false;
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const controls = (trigger?.getAttribute("aria-controls") || "").split(/\s+/).filter(Boolean);
  const candidates: Element[] = [];
  const add = (node: Element | null) => {
    if (node && !candidates.includes(node)) candidates.push(node);
  };
  add(probe.queryComposed(panel));
  for (const id of controls) {
    try { add(probe.queryComposed("#" + CSS.escape(id))); } catch {}
  }
  const deepActive = () => {
    let current: Element | null = document.activeElement;
    while (current?.shadowRoot?.activeElement) current = current.shadowRoot.activeElement;
    return current;
  };
  const preferred = probe.queryComposed(panel);
  const listbox = candidates.find((node) =>
    node.getAttribute("role") === "listbox" && visible(node) &&
    (node === preferred || (node.id && controls.includes(node.id)))
  );
  if (!listbox || !trigger) {
    return {
      open: false,
      optionCount: 0,
      active: false,
      focusOnTrigger: Boolean(trigger && deepActive() === trigger),
      expanded: trigger?.getAttribute("aria-expanded") === "true",
      multiselectable: false,
      panelSelector: null,
    };
  }
  const options = Array.from(listbox.querySelectorAll('[role="option"]')).filter((node) =>
    visible(node) && !node.closest(':disabled, [inert], [aria-disabled="true"], [hidden]')
  );
  const activeElement = deepActive();
  const activeOptions = new Set<Element>();
  const descendantTarget = (owner: Element | null) => {
    const id = owner?.getAttribute("aria-activedescendant");
    if (!id) return;
    try {
      const target = listbox.querySelector("#" + CSS.escape(id));
      if (target?.getAttribute("role") === "option") activeOptions.add(target);
    } catch {}
  };
  descendantTarget(trigger);
  descendantTarget(listbox);
  descendantTarget(activeElement);
  if (activeElement?.getAttribute("role") === "option" && listbox.contains(activeElement)) activeOptions.add(activeElement);
  for (const option of options) {
    if (
      option.getAttribute("aria-selected") === "true" ||
      (option.hasAttribute("aria-current") && option.getAttribute("aria-current") !== "false") ||
      ["data-active", "data-focus", "data-highlighted", "data-selected"].some((name) =>
        option.hasAttribute(name) && option.getAttribute(name) !== "false"
      )
    ) activeOptions.add(option);
  }
  const resolvedSelector = listbox.id && probe.queryComposed("#" + CSS.escape(listbox.id)) === listbox
    ? probe.getReadableSelector("#" + CSS.escape(listbox.id))
    : panel;
  return {
    open: true,
    optionCount: options.length,
    active: options.some((option) => activeOptions.has(option)),
    focusOnTrigger: activeElement === trigger,
    expanded: trigger.getAttribute("aria-expanded") === "true",
    multiselectable: listbox.getAttribute("aria-multiselectable") === "true",
    panelSelector: resolvedSelector || panel,
  };
};

async function readState(page: Page, opener: string, panel: string) {
  return await page.evaluate(stateInPage, { opener, panel }) as ListboxState;
}

const observationMs = 260;
const followUpMs = 250;

async function settleOpenState(page: Page, opener: string, panel: string, remaining: () => number) {
  await frames(page, 2);
  const started = performance.now();
  const maxWaitMs = Math.min(observationMs, remaining() - followUpMs);
  let state = await readState(page, opener, panel);
  while (performance.now() - started < maxWaitMs) {
    if (state.open && state.optionCount > 0 && state.active) break;
    await frames(page, 1);
    state = await readState(page, opener, panel);
    if (performance.now() - started >= maxWaitMs) break;
  }
  return { state, fullWindow: maxWaitMs === observationMs, settleMs: Math.round(performance.now() - started) };
}

async function closeListbox(page: Page, opener: string, panel: string) {
  await page.keyboard.press("Escape").catch(() => {});
  await frames(page, 2).catch(() => {});
  const deadline = performance.now() + 440;
  let state = await readState(page, opener, panel).catch(() => undefined);
  while (state && performance.now() < deadline) {
    if (!state.open && state.focusOnTrigger && !state.expanded) return true;
    await frames(page, 1).catch(() => {});
    state = await readState(page, opener, panel).catch(() => undefined);
  }
  return Boolean(state && !state.open && state.focusOnTrigger && !state.expanded);
}

async function probeDirection(page: Page, opener: string, panel: string, key: Direction, remaining: () => number) {
  await page.keyboard.press(key);
  const opened = await settleOpenState(page, opener, panel, remaining);
  if (!opened.fullWindow) {
    return { outcome: "inconclusive" as const, restored: opened.state.open && await closeListbox(page, opener, panel) };
  }
  if (!opened.state.open) {
    return {
      outcome: "not-opened" as const,
      restored: opened.state.focusOnTrigger && !opened.state.expanded,
    };
  }
  if (opened.state.optionCount < 1) {
    return { outcome: "inconclusive" as const, restored: await closeListbox(page, opener, panel) };
  }
  if (opened.state.active) {
    return { outcome: "clean" as const, restored: await closeListbox(page, opener, panel) };
  }
  if (opened.state.multiselectable) {
    return { outcome: "inconclusive" as const, restored: await closeListbox(page, opener, panel) };
  }
  for (const witnessKey of ["ArrowDown", "ArrowUp"] as const) {
    await page.keyboard.press(witnessKey);
    await frames(page, 2);
    const witness = await readState(page, opener, panel);
    if (witness.open && witness.optionCount > 0 && witness.active) {
      const restored = await closeListbox(page, opener, panel);
      return {
        outcome: "broken" as const,
        restored,
        key,
        witnessKey,
        panelSelector: witness.panelSelector || opened.state.panelSelector || panel,
        optionCount: opened.state.optionCount,
        settleMs: opened.settleMs,
      };
    }
    if (!witness.open) break;
  }
  return { outcome: "inconclusive" as const, restored: await closeListbox(page, opener, panel) };
}

export async function probeListboxKeyboardOpen(
  page: Page,
  opener: string,
  panel: string,
  remaining: () => number,
): Promise<ListboxKeyboardOpenProbe> {
  const ready = await page.evaluate(({ opener }) => {
    const trigger = window.__kikuProbe.queryComposed(opener);
    return trigger !== null &&
      trigger.tagName !== "INPUT" &&
      trigger.tagName !== "TEXTAREA" &&
      !(trigger instanceof HTMLElement && trigger.isContentEditable) &&
      window.__kikuProbe.isDeepActive(opener) &&
      trigger.getAttribute("aria-expanded") !== "true" &&
      !trigger.closest(':disabled, [inert], [aria-disabled="true"]');
  }, { opener });
  if (!ready) return { status: "inconclusive" };
  let sawClean = false;
  for (const key of ["ArrowUp", "ArrowDown"] as const) {
    if (remaining() < observationMs + followUpMs) return { status: "inconclusive" };
    const result = await probeDirection(page, opener, panel, key, remaining);
    if (result.outcome === "broken") return { ...result, status: "broken" };
    if (result.outcome === "not-opened") {
      if (!result.restored) return { status: "inconclusive" };
      continue;
    }
    if (result.outcome === "clean") {
      sawClean = true;
      if (!result.restored) return { status: "inconclusive" };
      continue;
    }
    return { status: "inconclusive" };
  }
  return sawClean ? { status: "clean" } : { status: "inconclusive" };
}
