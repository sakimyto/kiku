import { kiku } from "./ui.ts";

export function buttonAttrs(
  opts?: { variant?: string; size?: string; disabled?: boolean; primary?: boolean },
  layout = ""
): Record<string, string | boolean | undefined> {
  const variant = opts?.variant ?? "primary";
  const size = opts?.size ?? "md";
  return {
    type: "button",
    className: kiku("button", { variant, size }, layout),
    ...(opts?.disabled ? { disabled: true, "aria-disabled": "true" } : {}),
  };
}

export function fieldAttrs(
  opts: { id: string; invalid?: boolean; disabled?: boolean },
  layout = ""
): Record<string, string | boolean | undefined> {
  return {
    id: opts.id,
    className: kiku("input", {}, layout),
    ...(opts.invalid ? { "aria-invalid": "true" } : {}),
    ...(opts.disabled ? { disabled: true, "aria-disabled": "true" } : {}),
  };
}

export function dialogAttrs(opts: { id: string; closeLabel?: string }) {
  return {
    root: {
      "data-kiku-primitive": "dialog",
      "data-role": "dialog",
    },
    trigger: {
      type: "button",
      "data-slot": "trigger",
      "aria-haspopup": "dialog",
      "aria-controls": `${opts.id}-panel`,
      "aria-expanded": "false",
      className: kiku("button", { variant: "primary", size: "md" }),
    },
    backdrop: {
      "data-slot": "backdrop",
      className: "k-dialog-backdrop layer-backdrop fixed inset-0",
    },
    panel: {
      id: `${opts.id}-panel`,
      "data-slot": "panel",
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": `${opts.id}-title`,
      tabindex: "-1",
      className: "k-dialog-panel layer-modal motion-overlay bg-surface-canvas text-ink-primary rounded-lg p-6",
    },
    title: {
      id: `${opts.id}-title`,
      "data-slot": "title",
    },
    close: {
      type: "button",
      "data-slot": "close",
      "aria-label": opts.closeLabel ?? "Close dialog",
      className: kiku("button", { variant: "ghost", size: "md" }),
    },
  };
}

export function popoverAttrs(opts: { id: string }) {
  return {
    root: {
      "data-kiku-primitive": "popover",
      "data-role": "popover",
    },
    trigger: {
      type: "button",
      "data-slot": "trigger",
      "aria-haspopup": "true",
      "aria-controls": `${opts.id}-panel`,
      "aria-expanded": "false",
      className: kiku("button", { variant: "ghost", size: "md" }),
    },
    positioner: {
      "data-slot": "positioner",
      className: "k-popover-positioner layer-popover",
    },
    panel: {
      id: `${opts.id}-panel`,
      "data-slot": "panel",
      className: "k-popover-panel motion-snap bg-surface-canvas text-ink-primary rounded-md p-3 border border-border-default shadow-md",
    },
  };
}

export function tabsAttrs(opts: { id: string }) {
  return {
    root: {
      "data-kiku-primitive": "tabs",
      "data-role": "tabs",
    },
    list: {
      role: "tablist",
      "data-slot": "list",
      className: "flex gap-2",
    },
    tab: (index: number, selected = index === 0) => ({
      id: `${opts.id}-tab-${index}`,
      role: "tab",
      "data-slot": "tab",
      "aria-selected": selected ? "true" : "false",
      "aria-controls": `${opts.id}-panel-${index}`,
      tabindex: selected ? "0" : "-1",
      className: "k-tab px-3 py-2 rounded-md",
    }),
    panel: (index: number, selected = index === 0) => ({
      id: `${opts.id}-panel-${index}`,
      role: "tabpanel",
      "data-slot": "panel",
      "aria-labelledby": `${opts.id}-tab-${index}`,
      ...(selected ? {} : { hidden: true }),
    }),
  };
}

export function menuAttrs(opts: { id: string }) {
  return {
    root: {
      "data-kiku-primitive": "menu",
      "data-role": "menu",
    },
    trigger: {
      type: "button",
      "data-slot": "trigger",
      "aria-haspopup": "menu",
      "aria-controls": `${opts.id}-panel`,
      "aria-expanded": "false",
      className: kiku("button", { variant: "ghost", size: "md" }),
    },
    panel: {
      id: `${opts.id}-panel`,
      role: "menu",
      "data-slot": "panel",
      className: "k-menu-panel layer-popover motion-snap bg-surface-canvas text-ink-primary rounded-md p-2 border border-border-default shadow-md",
    },
    item: (index: number) => ({
      id: `${opts.id}-item-${index}`,
      role: "menuitem",
      "data-slot": "item",
      tabindex: "-1",
      className: "k-menu-item px-3 py-2 rounded-sm",
    }),
  };
}

export function accordionAttrs(opts: { id: string }) {
  return {
    root: {
      "data-kiku-primitive": "accordion",
      "data-role": "accordion",
      className: "divide-y border border-border-default rounded-md bg-surface-card",
    },
    item: (index: number) => ({
      id: `${opts.id}-item-${index}`,
      "data-slot": "item",
    }),
    trigger: (index: number, open = false) => ({
      id: `${opts.id}-trigger-${index}`,
      type: "button",
      "data-slot": "trigger",
      "aria-expanded": open ? "true" : "false",
      "aria-controls": `${opts.id}-panel-${index}`,
      className:
        "k-accordion-trigger w-full flex items-center justify-between px-4 py-3 text-ink-primary bg-surface-card",
    }),
    panel: (index: number, open = false) => ({
      id: `${opts.id}-panel-${index}`,
      "data-slot": "panel",
      role: "region",
      "aria-labelledby": `${opts.id}-trigger-${index}`,
      className: "k-accordion-panel px-4 py-3 text-ink-secondary",
      ...(open ? { "data-open": "" } : { hidden: true }),
    }),
  };
}

export function toastAttrs(opts: { id: string; closeLabel?: string; open?: boolean }) {
  return {
    root: {
      "data-kiku-primitive": "toast",
      "data-role": "toast",
    },
    viewport: {
      id: `${opts.id}-viewport`,
      "data-slot": "viewport",
      className: "k-toast-viewport layer-toast",
    },
    item: {
      id: `${opts.id}-item`,
      "data-slot": "item",
      role: "status",
      "aria-live": "polite",
      ...(opts.open ? { "data-open": "" } : {}),
      className:
        "k-toast-item motion-overlay bg-surface-card text-ink-primary rounded-md p-4 border border-border-default shadow-lg flex items-center justify-between gap-4",
    },
    title: {
      id: `${opts.id}-title`,
      "data-slot": "title",
      className: "font-semibold text-sm text-ink-primary",
    },
    description: {
      id: `${opts.id}-desc`,
      "data-slot": "description",
      className: "text-sm text-ink-secondary",
    },
    close: {
      type: "button",
      "data-slot": "close",
      "aria-label": opts.closeLabel ?? "Dismiss notification",
      className: kiku("button", { variant: "ghost", size: "md" }),
    },
  };
}

export function switchAttrs(opts: {
  id: string;
  checked?: boolean;
  disabled?: boolean;
  label?: string;
}) {
  const checked = Boolean(opts.checked);
  return {
    root: {
      "data-kiku-primitive": "switch",
      "data-role": "switch",
    },
    control: {
      id: opts.id,
      type: "button",
      "data-slot": "control",
      role: "switch",
      "aria-checked": checked ? "true" : "false",
      ...(opts.label ? { "aria-label": opts.label } : {}),
      ...(checked ? { "data-checked": "" } : {}),
      ...(opts.disabled ? { disabled: true, "aria-disabled": "true" } : {}),
      className: "k-switch",
    },
    thumb: {
      "data-slot": "thumb",
      "aria-hidden": "true",
      className: "k-switch-thumb",
    },
  };
}

export function tooltipAttrs(opts: { id: string }) {
  return {
    root: {
      "data-kiku-primitive": "tooltip",
      "data-role": "tooltip",
    },
    anchor: {
      type: "button",
      "data-slot": "anchor",
      "aria-describedby": `${opts.id}-panel`,
      className: kiku("button", { variant: "ghost", size: "md" }),
    },
    panel: {
      id: `${opts.id}-panel`,
      "data-slot": "panel",
      role: "tooltip",
      className: "k-tooltip-panel layer-popover motion-overlay",
    },
  };
}

export function drawerAttrs(opts: { id: string; side?: "right" | "left"; closeLabel?: string }) {
  return {
    root: {
      "data-kiku-primitive": "drawer",
      "data-role": "dialog",
    },
    trigger: {
      id: `${opts.id}-trigger`,
      type: "button",
      "data-slot": "trigger",
      "aria-haspopup": "dialog",
      "aria-expanded": "false",
      "aria-controls": `${opts.id}-panel`,
      className: kiku("button", { variant: "primary", size: "md" }),
    },
    backdrop: {
      id: `${opts.id}-backdrop`,
      "data-slot": "backdrop",
      className: "k-drawer-backdrop layer-backdrop",
    },
    panel: {
      id: `${opts.id}-panel`,
      "data-slot": "panel",
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": `${opts.id}-title`,
      "data-side": opts.side ?? "right",
      tabIndex: -1,
      className: "k-drawer-panel layer-modal motion-overlay",
    },
    title: {
      id: `${opts.id}-title`,
      "data-slot": "title",
      className: "text-lg font-semibold text-ink-primary",
    },
    close: {
      type: "button",
      "data-slot": "close",
      "aria-label": opts.closeLabel ?? "Close drawer",
      className: kiku("button", { variant: "ghost", size: "md" }),
    },
  };
}

export function selectAttrs(opts: { id: string; label?: string }) {
  return {
    root: {
      "data-kiku-primitive": "select",
      "data-role": "select",
    },
    trigger: {
      id: `${opts.id}-trigger`,
      type: "button",
      "data-slot": "trigger",
      "aria-haspopup": "listbox",
      "aria-expanded": "false",
      "aria-controls": `${opts.id}-panel`,
      ...(opts.label ? { "aria-label": opts.label } : {}),
      className: kiku("button", { variant: "ghost", size: "md" }),
    },
    panel: {
      id: `${opts.id}-panel`,
      "data-slot": "panel",
      role: "listbox",
      ...(opts.label ? { "aria-label": opts.label } : {}),
      className: "k-select-panel layer-popover motion-snap",
    },
    option: (value: string, selected = false) => ({
      type: "button",
      "data-slot": "item",
      "data-value": value,
      role: "option",
      "aria-selected": selected ? "true" : "false",
      ...(selected ? { "data-selected": "" } : {}),
      className: "k-select-option",
    }),
  };
}

export function comboboxAttrs(opts: { id: string; label?: string; placeholder?: string }) {
  return {
    root: {
      "data-kiku-primitive": "combobox",
      "data-role": "combobox",
    },
    input: {
      id: `${opts.id}-input`,
      type: "text",
      "data-slot": "input",
      role: "combobox",
      "aria-autocomplete": "list",
      "aria-haspopup": "listbox",
      "aria-expanded": "false",
      "aria-controls": `${opts.id}-panel`,
      ...(opts.label ? { "aria-label": opts.label } : {}),
      ...(opts.placeholder ? { placeholder: opts.placeholder } : {}),
      className: "k-combobox-input",
    },
    panel: {
      id: `${opts.id}-panel`,
      "data-slot": "panel",
      role: "listbox",
      ...(opts.label ? { "aria-label": opts.label } : {}),
      className: "k-combobox-panel layer-popover motion-snap",
    },
    option: (value: string, selected = false) => ({
      id: `${opts.id}-opt-${Array.from(value, (ch) =>
        /^[a-zA-Z0-9]$/.test(ch) ? ch : `_${ch.codePointAt(0)!.toString(16)}_`
      ).join("")}`,
      type: "button",
      "data-slot": "option",
      "data-value": value,
      role: "option",
      "aria-selected": selected ? "true" : "false",
      ...(selected ? { "data-selected": "" } : {}),
      className: "k-combobox-option",
    }),
    empty: {
      "data-slot": "empty",
      hidden: true,
      className: "k-combobox-empty",
    },
  };
}

export function alertDialogAttrs(opts: {
  id: string;
  cancelLabel?: string;
  confirmLabel?: string;
}) {
  return {
    root: {
      "data-kiku-primitive": "alert-dialog",
      "data-role": "dialog",
    },
    trigger: {
      id: `${opts.id}-trigger`,
      type: "button",
      "data-slot": "trigger",
      "aria-haspopup": "dialog",
      "aria-expanded": "false",
      "aria-controls": `${opts.id}-panel`,
      className: kiku("button", { variant: "primary", size: "md" }),
    },
    backdrop: {
      id: `${opts.id}-backdrop`,
      "data-slot": "backdrop",
      className: "k-alert-dialog-backdrop layer-backdrop",
    },
    panel: {
      id: `${opts.id}-panel`,
      "data-slot": "panel",
      role: "alertdialog",
      "aria-modal": "true",
      "aria-labelledby": `${opts.id}-title`,
      "aria-describedby": `${opts.id}-desc`,
      tabIndex: -1,
      className: "k-alert-dialog-panel layer-modal motion-overlay",
    },
    title: {
      id: `${opts.id}-title`,
      "data-slot": "title",
      className: "text-lg font-semibold text-ink-primary",
    },
    description: {
      id: `${opts.id}-desc`,
      "data-slot": "description",
      className: "text-sm text-ink-secondary max-w-prose",
    },
    cancel: {
      type: "button",
      "data-slot": "cancel",
      "aria-label": opts.cancelLabel ?? "Cancel",
      className: kiku("button", { variant: "ghost", size: "md" }),
    },
    confirm: {
      type: "button",
      "data-slot": "confirm",
      "aria-label": opts.confirmLabel ?? "Confirm",
      className: kiku("button", { variant: "primary", size: "md" }),
    },
  };
}

/** Convert primitive attribute maps to standard DOM/Astro/Svelte/Vue HTML attributes (`class`, `for`, `tabindex`). */
export function toHtmlAttrs(
  props: Readonly<Record<string, unknown>>
): Record<string, string | boolean | undefined> {
  const out: Record<string, string | boolean | undefined> = {};
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined) continue;
    const key =
      k === "className" ? "class" : k === "htmlFor" ? "for" : k === "tabIndex" ? "tabindex" : k;
    if (typeof v === "boolean") {
      if (key.startsWith("aria-")) {
        out[key] = v ? "true" : "false";
      } else if (v === true) {
        out[key] = true;
      }
      continue;
    }
    out[key] = String(v);
  }
  return out;
}

/** Convert primitive attribute maps to React JSX props (`className`, `htmlFor`, numeric `tabIndex`). */
export function toReactProps(
  props: Readonly<Record<string, unknown>>
): Record<string, string | number | boolean | undefined> {
  const out: Record<string, string | number | boolean | undefined> = {};
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined) continue;
    if (k === "class") out["className"] = String(v);
    else if (k === "for") out["htmlFor"] = String(v);
    else if (k === "tabindex") out["tabIndex"] = Number(v);
    else out[k] = v as string | number | boolean;
  }
  return out;
}

/** Zero-dependency DOM controller (<4KB) that enforces focus trap, viewport clamping, keyboard nav, and Escape restore. */
export const KIKU_PRIMITIVES_RUNTIME_SCRIPT = /* js */ `
(() => {
  function mountKikuPrimitives(root = document) {
    const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const isVisibleFocusable = (el) => {
      if (!el || el.closest("[inert], [hidden]") || el.matches(":disabled")) return false;
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden" || st.visibility === "collapse") return false;
      return el.getClientRects().length > 0;
    };
    const getVisibleFocusables = (container) =>
      Array.from(container.querySelectorAll(FOCUSABLE)).filter(isVisibleFocusable);

    function clampPositioner(posEl, panelEl) {
      if (!posEl || !panelEl) return;
      posEl.style.transform = "";
      const rect = panelEl.getBoundingClientRect();
      let dx = 0;
      let dy = 0;
      if (rect.right > window.innerWidth - 8) dx = (window.innerWidth - 8) - rect.right;
      if (rect.left + dx < 8) dx = 8 - rect.left;
      if (rect.bottom > window.innerHeight - 8) dy = (window.innerHeight - 8) - rect.bottom;
      if (rect.top + dy < 8) dy = 8 - rect.top;
      if (dx !== 0 || dy !== 0) {
        posEl.style.transform = "translate(" + Math.round(dx) + "px, " + Math.round(dy) + "px)";
      }
    }

    // 1. Dialog primitives
    for (const host of root.querySelectorAll('[data-kiku-primitive="dialog"]')) {
      const trigger = host.querySelector('[data-slot="trigger"]');
      const backdrop = host.querySelector('[data-slot="backdrop"]');
      const panel = host.querySelector('[data-slot="panel"]');
      const closeBtn = host.querySelector('[data-slot="close"]');
      if (!trigger || !panel || host.dataset.kikuMounted) continue;
      host.dataset.kikuMounted = "1";

      function open() {
        if (backdrop) backdrop.setAttribute("data-open", "");
        panel.setAttribute("data-open", "");
        trigger.setAttribute("aria-expanded", "true");
        const first = getVisibleFocusables(panel)[0] || panel;
        first.focus();
      }
      function close() {
        if (backdrop) backdrop.removeAttribute("data-open");
        panel.removeAttribute("data-open");
        trigger.setAttribute("aria-expanded", "false");
        trigger.focus();
      }

      trigger.addEventListener("click", open);
      if (closeBtn) closeBtn.addEventListener("click", close);
      if (backdrop) backdrop.addEventListener("click", close);
      panel.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          close();
          return;
        }
        if (e.key === "Tab") {
          const items = getVisibleFocusables(panel);
          if (items.length === 0) {
            e.preventDefault();
            panel.focus();
            return;
          }
          const first = items[0];
          const last = items[items.length - 1];
          const active = document.activeElement;
          if (e.shiftKey && (active === first || active === panel || !panel.contains(active))) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && (active === last || !panel.contains(active))) {
            e.preventDefault();
            first.focus();
          }
        }
      });
    }

    // 2. Popover primitives
    for (const host of root.querySelectorAll('[data-kiku-primitive="popover"]')) {
      const trigger = host.querySelector('[data-slot="trigger"]');
      const positioner = host.querySelector('[data-slot="positioner"]') || host.querySelector('[data-slot="panel"]');
      const panel = host.querySelector('[data-slot="panel"]');
      if (!trigger || !panel || host.dataset.kikuMounted) continue;
      host.dataset.kikuMounted = "1";

      function setOpen(next) {
        if (next) {
          if (positioner) positioner.setAttribute("data-open", "");
          panel.setAttribute("data-open", "");
          trigger.setAttribute("aria-expanded", "true");
          trigger.setAttribute("data-popup-open", "");
          clampPositioner(positioner, panel);
        } else {
          if (positioner) positioner.removeAttribute("data-open");
          panel.removeAttribute("data-open");
          trigger.setAttribute("aria-expanded", "false");
          trigger.removeAttribute("data-popup-open");
        }
      }

      trigger.addEventListener("click", () => {
        setOpen(!panel.hasAttribute("data-open"));
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && panel.hasAttribute("data-open")) {
          setOpen(false);
          trigger.focus();
        }
      });
      document.addEventListener("click", (e) => {
        if (panel.hasAttribute("data-open") && !host.contains(e.target)) {
          setOpen(false);
        }
      });
    }

    // 3. Tabs primitives
    for (const host of root.querySelectorAll('[data-kiku-primitive="tabs"]')) {
      const list = host.querySelector('[role="tablist"]');
      if (!list || host.dataset.kikuMounted) continue;
      host.dataset.kikuMounted = "1";
      const tabs = Array.from(list.querySelectorAll('[role="tab"]'));

      function selectTab(idx, focusTab) {
        tabs.forEach((tab, i) => {
          const active = i === idx;
          tab.setAttribute("aria-selected", active ? "true" : "false");
          tab.setAttribute("tabindex", active ? "0" : "-1");
          if (active) tab.setAttribute("data-selected", "");
          else tab.removeAttribute("data-selected");
          const panelId = tab.getAttribute("aria-controls");
          const panel = panelId ? document.getElementById(panelId) : null;
          if (panel) {
            if (active) panel.removeAttribute("hidden");
            else panel.setAttribute("hidden", "");
          }
        });
        if (focusTab && tabs[idx]) tabs[idx].focus();
      }

      tabs.forEach((tab, idx) => {
        tab.addEventListener("click", () => selectTab(idx, false));
        tab.addEventListener("keydown", (e) => {
          if (e.key === "ArrowRight") {
            e.preventDefault();
            selectTab((idx + 1) % tabs.length, true);
          } else if (e.key === "ArrowLeft") {
            e.preventDefault();
            selectTab((idx - 1 + tabs.length) % tabs.length, true);
          } else if (e.key === "Home") {
            e.preventDefault();
            selectTab(0, true);
          } else if (e.key === "End") {
            e.preventDefault();
            selectTab(tabs.length - 1, true);
          }
        });
      });
    }

    // 4. Menu primitives
    for (const host of root.querySelectorAll('[data-kiku-primitive="menu"]')) {
      const trigger = host.querySelector('[data-slot="trigger"]');
      const panel = host.querySelector('[data-slot="panel"]');
      if (!trigger || !panel || host.dataset.kikuMounted) continue;
      host.dataset.kikuMounted = "1";
      const items = Array.from(panel.querySelectorAll('[role="menuitem"]:not([disabled])'));
      let activeIdx = 0;

      function highlight(idx) {
        items.forEach((it, i) => {
          if (i === idx) {
            it.setAttribute("data-highlighted", "");
            it.focus();
          } else {
            it.removeAttribute("data-highlighted");
          }
        });
        activeIdx = idx;
      }
      function openMenu() {
        panel.setAttribute("data-open", "");
        trigger.setAttribute("aria-expanded", "true");
        clampPositioner(panel, panel);
        if (items.length > 0) highlight(0);
      }
      function closeMenu(restoreFocus) {
        panel.removeAttribute("data-open");
        trigger.setAttribute("aria-expanded", "false");
        items.forEach((it) => it.removeAttribute("data-highlighted"));
        if (restoreFocus) trigger.focus();
      }

      trigger.addEventListener("click", () => {
        if (panel.hasAttribute("data-open")) closeMenu(true);
        else openMenu();
      });
      panel.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          closeMenu(true);
        } else if (e.key === "ArrowDown" && items.length > 0) {
          e.preventDefault();
          highlight((activeIdx + 1) % items.length);
        } else if (e.key === "ArrowUp" && items.length > 0) {
          e.preventDefault();
          highlight((activeIdx - 1 + items.length) % items.length);
        }
      });
      document.addEventListener("click", (e) => {
        if (panel.hasAttribute("data-open") && !host.contains(e.target)) {
          closeMenu(false);
        }
      });
    }

    // 5. Accordion primitives
    for (const host of root.querySelectorAll('[data-kiku-primitive="accordion"]')) {
      if (host.dataset.kikuMounted) continue;
      host.dataset.kikuMounted = "1";
      const triggers = Array.from(host.querySelectorAll('[data-slot="trigger"]'));
      triggers.forEach((tr, idx) => {
        tr.addEventListener("click", () => {
          const isOpen = tr.getAttribute("aria-expanded") === "true";
          const nextOpen = !isOpen;
          tr.setAttribute("aria-expanded", nextOpen ? "true" : "false");
          const panelId = tr.getAttribute("aria-controls");
          const panel = panelId ? document.getElementById(panelId) : null;
          if (panel) {
            if (nextOpen) {
              panel.setAttribute("data-open", "");
              panel.removeAttribute("hidden");
            } else {
              panel.removeAttribute("data-open");
              panel.setAttribute("hidden", "");
            }
          }
        });
        tr.addEventListener("keydown", (e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            triggers[(idx + 1) % triggers.length]?.focus();
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            triggers[(idx - 1 + triggers.length) % triggers.length]?.focus();
          } else if (e.key === "Home") {
            e.preventDefault();
            triggers[0]?.focus();
          } else if (e.key === "End") {
            e.preventDefault();
            triggers[triggers.length - 1]?.focus();
          }
        });
      });
    }

    // 6. Toast primitives
    for (const host of root.querySelectorAll('[data-kiku-primitive="toast"]')) {
      if (host.dataset.kikuMounted) continue;
      host.dataset.kikuMounted = "1";
      const item = host.querySelector('[data-slot="item"]');
      const closeBtn = host.querySelector('[data-slot="close"]');
      if (item && closeBtn) {
        closeBtn.addEventListener("click", () => {
          item.removeAttribute("data-open");
          item.setAttribute("hidden", "");
        });
      }
      host.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && item && item.hasAttribute("data-open")) {
          item.removeAttribute("data-open");
          item.setAttribute("hidden", "");
        }
      });
    }

    // 7. Switch primitives
    for (const host of root.querySelectorAll('[data-kiku-primitive="switch"]')) {
      if (host.dataset.kikuMounted) continue;
      host.dataset.kikuMounted = "1";
      const control = host.querySelector('[data-slot="control"]') || host.querySelector('[role="switch"]');
      if (!control) continue;
      function toggleSwitch() {
        if (control.hasAttribute("disabled") || control.getAttribute("aria-disabled") === "true") return;
        const next = control.getAttribute("aria-checked") !== "true";
        control.setAttribute("aria-checked", next ? "true" : "false");
        if (next) control.setAttribute("data-checked", "");
        else control.removeAttribute("data-checked");
      }
      control.addEventListener("click", toggleSwitch);
      if (control.tagName !== "BUTTON") {
        control.addEventListener("keydown", (e) => {
          if (e.key === " " || e.key === "Enter") {
            e.preventDefault();
            toggleSwitch();
          }
        });
      }
    }

    // 8. Tooltip primitives
    for (const host of root.querySelectorAll('[data-kiku-primitive="tooltip"]')) {
      if (host.dataset.kikuMounted) continue;
      host.dataset.kikuMounted = "1";
      const anchor = host.querySelector('[data-slot="anchor"]');
      const panel = host.querySelector('[data-slot="panel"]');
      if (!anchor || !panel) continue;
      function showTip() {
        const aRect = anchor.getBoundingClientRect();
        panel.setAttribute("data-open", "");
        const pRect = panel.getBoundingClientRect();
        const left = Math.max(8, Math.min(aRect.left, window.innerWidth - pRect.width - 8));
        const top = aRect.bottom + 8 + pRect.height <= window.innerHeight - 8
          ? aRect.bottom + 8
          : Math.max(8, aRect.top - pRect.height - 8);
        panel.style.left = Math.round(left) + "px";
        panel.style.top = Math.round(top) + "px";
      }
      function hideTip() {
        panel.removeAttribute("data-open");
      }
      anchor.addEventListener("mouseenter", showTip);
      anchor.addEventListener("focus", showTip);
      anchor.addEventListener("mouseleave", hideTip);
      anchor.addEventListener("blur", hideTip);
      anchor.addEventListener("keydown", (e) => {
        if (e.key === "Escape") hideTip();
      });
    }

    // 9. Drawer primitives
    for (const host of root.querySelectorAll('[data-kiku-primitive="drawer"]')) {
      const trigger = host.querySelector('[data-slot="trigger"]');
      const backdrop = host.querySelector('[data-slot="backdrop"]');
      const panel = host.querySelector('[data-slot="panel"]');
      const closeBtn = host.querySelector('[data-slot="close"]');
      if (!trigger || !panel || host.dataset.kikuMounted) continue;
      host.dataset.kikuMounted = "1";

      function openDrawer() {
        if (backdrop) backdrop.setAttribute("data-open", "");
        panel.setAttribute("data-open", "");
        trigger.setAttribute("aria-expanded", "true");
        const first = panel.querySelector(FOCUSABLE) || panel;
        first.focus();
      }
      function closeDrawer() {
        if (backdrop) backdrop.removeAttribute("data-open");
        panel.removeAttribute("data-open");
        trigger.setAttribute("aria-expanded", "false");
        trigger.focus();
      }

      trigger.addEventListener("click", openDrawer);
      if (closeBtn) closeBtn.addEventListener("click", closeDrawer);
      if (backdrop) backdrop.addEventListener("click", closeDrawer);
      panel.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          closeDrawer();
          return;
        }
        if (e.key === "Tab") {
          const items = Array.from(panel.querySelectorAll(FOCUSABLE));
          if (items.length === 0) {
            e.preventDefault();
            panel.focus();
            return;
          }
          const first = items[0];
          const last = items[items.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      });
    }

    // 10. Select primitives
    for (const host of root.querySelectorAll('[data-kiku-primitive="select"]')) {
      const trigger = host.querySelector('[data-slot="trigger"]');
      const panel = host.querySelector('[data-slot="panel"]');
      if (!trigger || !panel || host.dataset.kikuMounted) continue;
      host.dataset.kikuMounted = "1";
      const options = Array.from(panel.querySelectorAll('[role="option"], [data-slot="item"]'));
      let hiIdx = Math.max(0, options.findIndex((o) => o.getAttribute("aria-selected") === "true" || o.hasAttribute("data-selected")));

      function highlightOpt(idx) {
        options.forEach((opt, i) => {
          if (i === idx) opt.setAttribute("data-highlighted", "");
          else opt.removeAttribute("data-highlighted");
        });
        hiIdx = idx;
        if (options[idx]) options[idx].focus();
      }

      function selectOpt(idx) {
        const chosen = options[idx];
        if (!chosen) return;
        const val = chosen.getAttribute("data-value") ?? (chosen.textContent || "").trim();
        options.forEach((opt, i) => {
          const act = i === idx;
          opt.setAttribute("aria-selected", act ? "true" : "false");
          if (act) opt.setAttribute("data-selected", "");
          else opt.removeAttribute("data-selected");
        });
        const valSlot = trigger.querySelector('[data-slot="value"]');
        if (valSlot) valSlot.textContent = (chosen.textContent || "").trim();
        else if (trigger.children.length === 0) trigger.textContent = (chosen.textContent || "").trim();
        host.setAttribute("data-value", val);
        closeSelect(true);
        if (typeof CustomEvent === "function") {
          host.dispatchEvent(new CustomEvent("kiku:change", { bubbles: true, detail: { role: "select", value: val } }));
        }
      }

      function openSelect() {
        const tRect = trigger.getBoundingClientRect();
        panel.setAttribute("data-open", "");
        const pRect = panel.getBoundingClientRect();
        const left = Math.max(8, Math.min(tRect.left, window.innerWidth - pRect.width - 8));
        const top = tRect.bottom + 4 + pRect.height <= window.innerHeight - 8
          ? tRect.bottom + 4
          : Math.max(8, tRect.top - pRect.height - 4);
        panel.style.left = Math.round(left) + "px";
        panel.style.top = Math.round(top) + "px";
        trigger.setAttribute("aria-expanded", "true");
        trigger.setAttribute("data-popup-open", "");
        if (options.length > 0) highlightOpt(hiIdx >= 0 ? hiIdx : 0);
      }

      function closeSelect(restoreFocus) {
        panel.removeAttribute("data-open");
        trigger.setAttribute("aria-expanded", "false");
        trigger.removeAttribute("data-popup-open");
        if (restoreFocus) trigger.focus();
      }

      trigger.addEventListener("click", () => {
        if (panel.hasAttribute("data-open")) closeSelect(false);
        else openSelect();
      });
      options.forEach((opt, idx) => {
        opt.addEventListener("click", () => selectOpt(idx));
      });
      panel.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          closeSelect(true);
        } else if (e.key === "ArrowDown" && options.length > 0) {
          e.preventDefault();
          highlightOpt((hiIdx + 1) % options.length);
        } else if (e.key === "ArrowUp" && options.length > 0) {
          e.preventDefault();
          highlightOpt((hiIdx - 1 + options.length) % options.length);
        } else if (e.key === "Home" && options.length > 0) {
          e.preventDefault();
          highlightOpt(0);
        } else if (e.key === "End" && options.length > 0) {
          e.preventDefault();
          highlightOpt(options.length - 1);
        } else if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          selectOpt(hiIdx);
        }
      });
      document.addEventListener("click", (e) => {
        if (panel.hasAttribute("data-open") && !host.contains(e.target)) {
          closeSelect(false);
        }
      });
    }

    // 11. Combobox primitives
    for (const host of root.querySelectorAll('[data-kiku-primitive="combobox"]')) {
      const input = host.querySelector('[data-slot="input"]') || host.querySelector("input");
      const panel = host.querySelector('[data-slot="panel"]');
      if (!input || !panel || host.dataset.kikuMounted) continue;
      host.dataset.kikuMounted = "1";
      const allOpts = Array.from(panel.querySelectorAll('[role="option"], [data-slot="option"], [data-slot="item"]'));
      const emptyEl = panel.querySelector('[data-slot="empty"]');
      let hiIdx = -1;

      function visibleOpts() {
        return allOpts.filter((o) => !o.hasAttribute("hidden"));
      }
      function highlight(idx) {
        const vis = visibleOpts();
        allOpts.forEach((o) => o.removeAttribute("data-highlighted"));
        if (vis.length === 0 || idx < 0 || idx >= vis.length) {
          hiIdx = -1;
          input.removeAttribute("aria-activedescendant");
          return;
        }
        hiIdx = idx;
        vis[idx].setAttribute("data-highlighted", "");
        if (vis[idx].id) input.setAttribute("aria-activedescendant", vis[idx].id);
      }
      function filterOptions(q) {
        const needle = (q || "").trim().toLowerCase();
        let shown = 0;
        for (const opt of allOpts) {
          const text = ((opt.textContent || "") + " " + (opt.getAttribute("data-value") || "")).toLowerCase();
          const match = !needle || text.includes(needle);
          if (match) {
            opt.removeAttribute("hidden");
            shown++;
          } else {
            opt.setAttribute("hidden", "");
          }
        }
        if (emptyEl) {
          if (shown === 0) emptyEl.removeAttribute("hidden");
          else emptyEl.setAttribute("hidden", "");
        }
        highlight(shown > 0 ? 0 : -1);
      }
      function openBox() {
        const ir = input.getBoundingClientRect();
        panel.setAttribute("data-open", "");
        const pr = panel.getBoundingClientRect();
        const left = Math.max(8, Math.min(ir.left, window.innerWidth - pr.width - 8));
        const top = ir.bottom + 4 + pr.height <= window.innerHeight - 8 ? ir.bottom + 4 : Math.max(8, ir.top - pr.height - 4);
        panel.style.left = Math.round(left) + "px";
        panel.style.top = Math.round(top) + "px";
        input.setAttribute("aria-expanded", "true");
        const vis = visibleOpts();
        if (vis.length > 0 && hiIdx < 0) highlight(0);
      }
      function closeBox() {
        panel.removeAttribute("data-open");
        input.setAttribute("aria-expanded", "false");
        input.removeAttribute("aria-activedescendant");
      }
      function choose(opt) {
        if (!opt) return;
        const val = opt.getAttribute("data-value") || (opt.textContent || "").trim();
        const label = (opt.textContent || "").trim();
        allOpts.forEach((o) => {
          const act = o === opt;
          o.setAttribute("aria-selected", act ? "true" : "false");
          if (act) o.setAttribute("data-selected", "");
          else o.removeAttribute("data-selected");
        });
        input.value = label;
        host.setAttribute("data-value", val);
        closeBox();
        input.focus();
      }

      input.addEventListener("click", () => openBox());
      input.addEventListener("input", () => {
        filterOptions(input.value);
        openBox();
      });
      input.addEventListener("keydown", (e) => {
        const vis = visibleOpts();
        if (e.key === "ArrowDown") {
          e.preventDefault();
          if (!panel.hasAttribute("data-open")) openBox();
          else if (vis.length > 0) highlight((hiIdx + 1) % vis.length);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          if (vis.length > 0) highlight((hiIdx - 1 + vis.length) % vis.length);
        } else if (e.key === "Enter" && panel.hasAttribute("data-open") && hiIdx >= 0 && vis[hiIdx]) {
          e.preventDefault();
          choose(vis[hiIdx]);
        } else if (e.key === "Escape" && panel.hasAttribute("data-open")) {
          e.preventDefault();
          e.stopPropagation();
          closeBox();
        }
      });
      allOpts.forEach((opt) => {
        opt.addEventListener("click", () => choose(opt));
      });
      document.addEventListener("click", (e) => {
        if (panel.hasAttribute("data-open") && !host.contains(e.target)) closeBox();
      });
    }

    // 12. Alert Dialog primitives (no backdrop dismiss; focuses safe cancel first)
    for (const host of root.querySelectorAll('[data-kiku-primitive="alert-dialog"]')) {
      const trigger = host.querySelector('[data-slot="trigger"]');
      const backdrop = host.querySelector('[data-slot="backdrop"]');
      const panel = host.querySelector('[data-slot="panel"]');
      const cancelBtn = host.querySelector('[data-slot="cancel"]') || host.querySelector('[data-slot="close"]');
      const confirmBtn = host.querySelector('[data-slot="confirm"]');
      if (!trigger || !panel || host.dataset.kikuMounted) continue;
      host.dataset.kikuMounted = "1";

      function openAlert() {
        if (backdrop) backdrop.setAttribute("data-open", "");
        panel.setAttribute("data-open", "");
        trigger.setAttribute("aria-expanded", "true");
        const target = cancelBtn || panel.querySelector(FOCUSABLE) || panel;
        target.focus();
      }
      function closeAlert() {
        if (backdrop) backdrop.removeAttribute("data-open");
        panel.removeAttribute("data-open");
        trigger.setAttribute("aria-expanded", "false");
        trigger.focus();
      }

      trigger.addEventListener("click", openAlert);
      if (backdrop) backdrop.addEventListener("click", () => (cancelBtn || panel).focus());
      if (cancelBtn) cancelBtn.addEventListener("click", closeAlert);
      if (confirmBtn) confirmBtn.addEventListener("click", closeAlert);
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && panel.hasAttribute("data-open")) {
          e.stopPropagation();
          closeAlert();
        }
      });
      panel.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          closeAlert();
          return;
        }
        if (e.key === "Tab") {
          const items = Array.from(panel.querySelectorAll(FOCUSABLE));
          if (items.length === 0) {
            e.preventDefault();
            panel.focus();
            return;
          }
          const first = items[0];
          const last = items[items.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      });
    }
  }

  window.__kikuMountPrimitives = mountKikuPrimitives;
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => mountKikuPrimitives(document));
  } else {
    mountKikuPrimitives(document);
  }
})();
`;
