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

/** Zero-dependency DOM controller (<4KB) that enforces focus trap, viewport clamping, keyboard nav, and Escape restore. */
export const KIKU_PRIMITIVES_RUNTIME_SCRIPT = /* js */ `
(() => {
  function mountKikuPrimitives(root = document) {
    const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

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
        const first = panel.querySelector(FOCUSABLE) || panel;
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
  }

  window.__kikuMountPrimitives = mountKikuPrimitives;
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => mountKikuPrimitives(document));
  } else {
    mountKikuPrimitives(document);
  }
})();
`;
