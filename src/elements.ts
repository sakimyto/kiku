export const KIKU_ELEMENT_TAGS = [
  "kiku-dialog",
  "kiku-popover",
  "kiku-tabs",
  "kiku-menu",
  "kiku-accordion",
  "kiku-toast",
  "kiku-switch",
  "kiku-tooltip",
  "kiku-drawer",
  "kiku-select",
  "kiku-combobox",
  "kiku-alert-dialog",
] as const;

export type KikuElementTag = (typeof KIKU_ELEMENT_TAGS)[number];

export interface DefineKikuElementsResult {
  readonly registered: readonly KikuElementTag[];
  readonly skipped: readonly KikuElementTag[];
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function getVisibleFocusables(panel: Element): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.closest("[inert], [hidden]") || el.matches(":disabled")) return false;
    if (typeof getComputedStyle === "function") {
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden" || st.visibility === "collapse") return false;
    }
    return el.getClientRects().length > 0;
  });
}

function clearPosStyle(el: HTMLElement | null): void {
  if (!el) return;
  el.style.removeProperty("left");
  el.style.removeProperty("top");
  if (!el.getAttribute("style")?.trim()) {
    el.removeAttribute("style");
  }
}

let nextUid = 0;

function hasExistingId(el: Element, id: string): boolean {
  const root = el.getRootNode?.() as (Document | ShadowRoot | Node) | undefined;
  if (root && "getElementById" in root && typeof root.getElementById === "function" && root.getElementById(id)) {
    return true;
  }
  return typeof document !== "undefined" && Boolean(document.getElementById(id));
}

function ensureId(el: Element, prefix: string): string {
  if (!el.id) {
    let candidate = `${prefix}-${++nextUid}`;
    while (hasExistingId(el, candidate)) {
      candidate = `${prefix}-${++nextUid}`;
    }
    el.id = candidate;
  }
  return el.id;
}

function addMissingClasses(el: Element, classes: readonly string[]): void {
  for (const cls of classes) {
    if (!el.classList.contains(cls)) el.classList.add(cls);
  }
}

function ensureButtonRoleDefaults(
  el: Element,
  variant: "primary" | "ghost",
  typeFallback = "button"
): void {
  if (el.tagName === "BUTTON" && !el.hasAttribute("type")) {
    el.setAttribute("type", typeFallback);
  }
  const hasRoleClass = Array.from(el.classList).some((c) => c === "k-button" || c.startsWith("k-button--"));
  if (!hasRoleClass) {
    addMissingClasses(el, ["k-button", `k-button--variant-${variant}`, "k-button--size-md"]);
  }
}

function clampPositioner(posEl: HTMLElement | null, panelEl: HTMLElement | null): void {
  if (!posEl || !panelEl || typeof window === "undefined") return;
  posEl.style.transform = "";
  const rect = panelEl.getBoundingClientRect();
  let dx = 0;
  let dy = 0;
  if (rect.right > window.innerWidth - 8) dx = window.innerWidth - 8 - rect.right;
  if (rect.left + dx < 8) dx = 8 - rect.left;
  if (rect.bottom > window.innerHeight - 8) dy = window.innerHeight - 8 - rect.bottom;
  if (rect.top + dy < 8) dy = 8 - rect.top;
  if (dx !== 0 || dy !== 0) {
    posEl.style.transform = `translate(${Math.round(dx)}px, ${Math.round(dy)}px)`;
  }
}

function emitChange(host: HTMLElement, detail: Record<string, unknown>): void {
  if (typeof CustomEvent === "function") {
    host.dispatchEvent(new CustomEvent("kiku:change", { bubbles: true, detail }));
  }
}

/**
 * Register `<kiku-dialog>`, `<kiku-popover>`, `<kiku-tabs>`, `<kiku-menu>`, `<kiku-accordion>`, and `<kiku-toast>`
 * custom elements in the browser. Safe no-op in Node.js / SSR environments where `HTMLElement` is unavailable.
 */
export function defineKikuElements(registry?: CustomElementRegistry): DefineKikuElementsResult {
  const HostBase = (globalThis as { HTMLElement?: typeof HTMLElement }).HTMLElement;
  const reg =
    registry ?? (globalThis as { customElements?: CustomElementRegistry }).customElements;
  if (typeof HostBase !== "function" || !reg) {
    return { registered: [], skipped: [...KIKU_ELEMENT_TAGS] };
  }

  abstract class KikuElementBase extends HostBase {
    protected cleanups: (() => void)[] = [];
    protected pendingObserver: MutationObserver | null = null;
    protected isMounted = false;

    protected listen(
      target: EventTarget,
      event: string,
      handler: EventListenerOrEventListenerObject
    ): void {
      target.addEventListener(event, handler);
      this.cleanups.push(() => target.removeEventListener(event, handler));
    }

    protected stopWaiting(): void {
      if (this.pendingObserver) {
        this.pendingObserver.disconnect();
        this.pendingObserver = null;
      }
    }

    protected waitForMount(tryMount: () => boolean): void {
      if (this.isMounted) return;
      if (tryMount()) {
        this.stopWaiting();
        return;
      }
      if (this.pendingObserver || typeof MutationObserver !== "function") return;
      const obs = new MutationObserver(() => {
        if (this.isMounted || tryMount()) {
          this.stopWaiting();
        }
      });
      this.pendingObserver = obs;
      obs.observe(this, { childList: true, subtree: true });
      if (typeof document !== "undefined" && document.readyState === "loading") {
        const onReady = () => {
          if (this.isConnected && !this.isMounted && tryMount()) {
            this.stopWaiting();
          }
        };
        document.addEventListener("DOMContentLoaded", onReady, { once: true });
        this.cleanups.push(() => document.removeEventListener("DOMContentLoaded", onReady));
      }
    }

    disconnectedCallback(): void {
      this.stopWaiting();
      for (const fn of this.cleanups) fn();
      this.cleanups = [];
      this.isMounted = false;
      delete this.dataset.kikuElMounted;
    }
  }

  class KikuDialogElement extends KikuElementBase {
    private triggerEl: HTMLElement | null = null;
    private backdropEl: HTMLElement | null = null;
    private panelEl: HTMLElement | null = null;

    connectedCallback(): void {
      this.setAttribute("data-kiku-primitive", "dialog");
      this.setAttribute("data-role", "dialog");
      this.waitForMount(() => this.mount());
    }

    private mount(): boolean {
      if (this.isMounted) return true;
      const trigger = this.querySelector<HTMLElement>('[data-slot="trigger"]');
      const backdrop = this.querySelector<HTMLElement>('[data-slot="backdrop"]');
      const panel = this.querySelector<HTMLElement>('[data-slot="panel"]');
      const title = this.querySelector<HTMLElement>('[data-slot="title"]');
      const closeBtn = this.querySelector<HTMLElement>('[data-slot="close"]');
      if (!trigger || !panel) return false;
      this.isMounted = true;
      this.dataset.kikuElMounted = "1";

      this.triggerEl = trigger;
      this.backdropEl = backdrop;
      this.panelEl = panel;

      const panelId = ensureId(panel, "kiku-dlg-panel");
      trigger.setAttribute("aria-haspopup", "dialog");
      trigger.setAttribute("aria-controls", panelId);
      if (!trigger.hasAttribute("aria-expanded")) trigger.setAttribute("aria-expanded", "false");
      ensureButtonRoleDefaults(trigger, "primary");

      if (backdrop) addMissingClasses(backdrop, ["k-dialog-backdrop", "layer-backdrop"]);
      addMissingClasses(panel, ["k-dialog-panel", "layer-modal", "motion-overlay"]);
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-modal", "true");
      if (!panel.hasAttribute("tabindex")) panel.setAttribute("tabindex", "-1");
      if (title && !panel.hasAttribute("aria-labelledby")) {
        panel.setAttribute("aria-labelledby", ensureId(title, "kiku-dlg-title"));
      }
      if (closeBtn) {
        if (!closeBtn.hasAttribute("aria-label")) closeBtn.setAttribute("aria-label", "Close dialog");
        ensureButtonRoleDefaults(closeBtn, "ghost");
        this.listen(closeBtn, "click", () => this.close());
      }
      if (backdrop) this.listen(backdrop, "click", () => this.close());

      this.listen(trigger, "click", () => this.open());
      this.listen(panel, "keydown", (rawEvent) => {
        const e = rawEvent as KeyboardEvent;
        if (e.key === "Escape") {
          e.stopPropagation();
          this.close();
          return;
        }
        if (e.key === "Tab") {
          const items = getVisibleFocusables(panel);
          if (items.length === 0) {
            e.preventDefault();
            panel.focus();
            return;
          }
          const first = items[0]!;
          const last = items[items.length - 1]!;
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
      return true;
    }

    open(): void {
      if (!this.panelEl || !this.triggerEl) return;
      this.backdropEl?.setAttribute("data-open", "");
      this.panelEl.setAttribute("data-open", "");
      this.triggerEl.setAttribute("aria-expanded", "true");
      const first = getVisibleFocusables(this.panelEl)[0] ?? this.panelEl;
      first.focus();
      emitChange(this, { role: "dialog", open: true });
    }

    close(): void {
      if (!this.panelEl || !this.triggerEl) return;
      this.backdropEl?.removeAttribute("data-open");
      this.panelEl.removeAttribute("data-open");
      this.triggerEl.setAttribute("aria-expanded", "false");
      this.triggerEl.focus();
      emitChange(this, { role: "dialog", open: false });
    }

    toggle(): void {
      if (this.panelEl?.hasAttribute("data-open")) this.close();
      else this.open();
    }
  }

  class KikuPopoverElement extends KikuElementBase {
    private triggerEl: HTMLElement | null = null;
    private positionerEl: HTMLElement | null = null;
    private panelEl: HTMLElement | null = null;

    connectedCallback(): void {
      this.setAttribute("data-kiku-primitive", "popover");
      this.setAttribute("data-role", "popover");
      this.waitForMount(() => this.mount());
    }

    private mount(): boolean {
      if (this.isMounted) return true;
      const trigger = this.querySelector<HTMLElement>('[data-slot="trigger"]');
      const positioner = this.querySelector<HTMLElement>('[data-slot="positioner"]');
      const panel = this.querySelector<HTMLElement>('[data-slot="panel"]');
      if (!trigger || !panel) return false;
      this.isMounted = true;
      this.dataset.kikuElMounted = "1";

      this.triggerEl = trigger;
      this.positionerEl = positioner ?? panel;
      this.panelEl = panel;

      const panelId = ensureId(panel, "kiku-pop-panel");
      trigger.setAttribute("aria-haspopup", "true");
      trigger.setAttribute("aria-controls", panelId);
      if (!trigger.hasAttribute("aria-expanded")) trigger.setAttribute("aria-expanded", "false");
      ensureButtonRoleDefaults(trigger, "ghost");

      if (positioner) addMissingClasses(positioner, ["k-popover-positioner", "layer-popover"]);
      else addMissingClasses(panel, ["k-popover-positioner", "layer-popover"]);
      addMissingClasses(panel, ["k-popover-panel", "motion-snap"]);

      this.listen(trigger, "click", () => this.toggle());
      this.listen(document, "keydown", (rawEvent) => {
        const e = rawEvent as KeyboardEvent;
        if (e.key === "Escape" && this.panelEl?.hasAttribute("data-open")) {
          this.close(true);
        }
      });
      this.listen(document, "click", (rawEvent) => {
        const target = rawEvent.target as Node | null;
        if (this.panelEl?.hasAttribute("data-open") && target && !this.contains(target)) {
          this.close(false);
        }
      });
      return true;
    }

    open(): void {
      if (!this.panelEl || !this.triggerEl) return;
      this.positionerEl?.setAttribute("data-open", "");
      this.panelEl.setAttribute("data-open", "");
      this.triggerEl.setAttribute("aria-expanded", "true");
      this.triggerEl.setAttribute("data-popup-open", "");
      clampPositioner(this.positionerEl, this.panelEl);
      emitChange(this, { role: "popover", open: true });
    }

    close(restoreFocus = false): void {
      if (!this.panelEl || !this.triggerEl) return;
      this.positionerEl?.removeAttribute("data-open");
      this.panelEl.removeAttribute("data-open");
      this.triggerEl.setAttribute("aria-expanded", "false");
      this.triggerEl.removeAttribute("data-popup-open");
      if (restoreFocus) this.triggerEl.focus();
      emitChange(this, { role: "popover", open: false });
    }

    toggle(): void {
      if (this.panelEl?.hasAttribute("data-open")) this.close(false);
      else this.open();
    }
  }

  class KikuTabsElement extends KikuElementBase {
    private tabs: HTMLElement[] = [];

    connectedCallback(): void {
      this.setAttribute("data-kiku-primitive", "tabs");
      this.setAttribute("data-role", "tabs");
      this.waitForMount(() => this.mount());
    }

    private mount(): boolean {
      if (this.isMounted) return true;
      const list =
        Array.from(this.querySelectorAll<HTMLElement>('[data-slot="list"]')).find((el) => el.closest("kiku-tabs") === this) ??
        Array.from(this.querySelectorAll<HTMLElement>('[role="tablist"]')).find((el) => el.closest("kiku-tabs") === this);
      if (!list) return false;
      this.isMounted = true;
      this.dataset.kikuElMounted = "1";
      list.setAttribute("role", "tablist");
      addMissingClasses(list, ["k-tablist"]);

      this.tabs = Array.from(list.querySelectorAll<HTMLElement>('[data-slot="tab"], [role="tab"]'))
        .filter((el) => el.closest("kiku-tabs") === this);
      const panels = Array.from(
        this.querySelectorAll<HTMLElement>('[data-slot="panel"], [role="tabpanel"]')
      ).filter((el) => el.closest("kiku-tabs") === this);

      this.tabs.forEach((tab, idx) => {
        const panel = panels[idx];
        const tabId = ensureId(tab, `kiku-tab-${idx}`);
        tab.setAttribute("role", "tab");
        addMissingClasses(tab, ["k-tab"]);
        if (panel) {
          const panelId = ensureId(panel, `kiku-tabpanel-${idx}`);
          panel.setAttribute("role", "tabpanel");
          addMissingClasses(panel, ["k-tab-panel"]);
          if (!tab.hasAttribute("aria-controls")) tab.setAttribute("aria-controls", panelId);
          if (!panel.hasAttribute("aria-labelledby")) panel.setAttribute("aria-labelledby", tabId);
        }

        this.listen(tab, "click", () => this.selectTab(idx, false));
        this.listen(tab, "keydown", (rawEvent) => {
          const e = rawEvent as KeyboardEvent;
          const isRtl =
            typeof getComputedStyle === "function" && getComputedStyle(this).direction === "rtl";
          const nextKey = isRtl ? "ArrowLeft" : "ArrowRight";
          const prevKey = isRtl ? "ArrowRight" : "ArrowLeft";
          if (e.key === nextKey) {
            e.preventDefault();
            this.selectTab((idx + 1) % this.tabs.length, true);
          } else if (e.key === prevKey) {
            e.preventDefault();
            this.selectTab((idx - 1 + this.tabs.length) % this.tabs.length, true);
          } else if (e.key === "Home") {
            e.preventDefault();
            this.selectTab(0, true);
          } else if (e.key === "End") {
            e.preventDefault();
            this.selectTab(this.tabs.length - 1, true);
          }
        });
      });

      const explicitSelected = this.tabs.findIndex(
        (t) => t.getAttribute("aria-selected") === "true" || t.hasAttribute("data-selected")
      );
      const attrIdx = Number(this.getAttribute("default-index") ?? "0");
      const initialIdx =
        explicitSelected >= 0 ? explicitSelected : Number.isFinite(attrIdx) ? Math.max(0, Math.trunc(attrIdx)) : 0;
      if (this.tabs.length > 0) this.selectTab(Math.min(initialIdx, this.tabs.length - 1), false);
      return true;
    }

    selectTab(idx: number, focusTab = false): void {
      this.tabs.forEach((tab, i) => {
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
      if (focusTab && this.tabs[idx]) this.tabs[idx]!.focus();
      emitChange(this, { role: "tabs", activeIndex: idx });
    }
  }

  class KikuMenuElement extends KikuElementBase {
    private triggerEl: HTMLElement | null = null;
    private panelEl: HTMLElement | null = null;
    private items: HTMLElement[] = [];
    private activeIdx = 0;

    connectedCallback(): void {
      if (this.isMounted) return;
      this.isMounted = true;
      this.dataset.kikuElMounted = "1";
      this.setAttribute("data-kiku-primitive", "menu");
      this.setAttribute("data-role", "menu");

      const trigger = this.querySelector<HTMLElement>('[data-slot="trigger"]');
      const panel = this.querySelector<HTMLElement>('[data-slot="panel"]');
      if (!trigger || !panel) return;

      this.triggerEl = trigger;
      this.panelEl = panel;
      const panelId = ensureId(panel, "kiku-menu-panel");
      trigger.setAttribute("aria-haspopup", "menu");
      trigger.setAttribute("aria-controls", panelId);
      if (!trigger.hasAttribute("aria-expanded")) trigger.setAttribute("aria-expanded", "false");
      ensureButtonRoleDefaults(trigger, "ghost");

      panel.setAttribute("role", "menu");
      addMissingClasses(panel, ["k-menu-panel", "layer-popover", "motion-snap"]);

      const allItems = Array.from(
        panel.querySelectorAll<HTMLElement>('[data-slot="item"], [role="menuitem"]')
      );
      allItems.forEach((it, idx) => {
        ensureId(it, `kiku-menu-item-${idx}`);
        it.setAttribute("role", "menuitem");
        if (!it.hasAttribute("tabindex")) it.setAttribute("tabindex", "-1");
        addMissingClasses(it, ["k-menu-item"]);
      });
      this.items = allItems.filter((it) => !it.hasAttribute("disabled"));

      this.listen(trigger, "click", () => this.toggle());
      this.listen(panel, "keydown", (rawEvent) => {
        const e = rawEvent as KeyboardEvent;
        if (e.key === "Escape") {
          e.preventDefault();
          this.close(true);
        } else if (e.key === "ArrowDown" && this.items.length > 0) {
          e.preventDefault();
          this.highlight((this.activeIdx + 1) % this.items.length);
        } else if (e.key === "ArrowUp" && this.items.length > 0) {
          e.preventDefault();
          this.highlight((this.activeIdx - 1 + this.items.length) % this.items.length);
        } else if (e.key === "Home" && this.items.length > 0) {
          e.preventDefault();
          this.highlight(0);
        } else if (e.key === "End" && this.items.length > 0) {
          e.preventDefault();
          this.highlight(this.items.length - 1);
        }
      });
      this.listen(document, "click", (rawEvent) => {
        const target = rawEvent.target as Node | null;
        if (this.panelEl?.hasAttribute("data-open") && target && !this.contains(target)) {
          this.close(false);
        }
      });
    }

    private highlight(idx: number): void {
      this.items.forEach((it, i) => {
        if (i === idx) {
          it.setAttribute("data-highlighted", "");
          it.focus();
        } else {
          it.removeAttribute("data-highlighted");
        }
      });
      this.activeIdx = idx;
    }

    open(): void {
      if (!this.panelEl || !this.triggerEl) return;
      this.panelEl.setAttribute("data-open", "");
      this.triggerEl.setAttribute("aria-expanded", "true");
      clampPositioner(this.panelEl, this.panelEl);
      if (this.items.length > 0) this.highlight(0);
      emitChange(this, { role: "menu", open: true });
    }

    close(restoreFocus = false): void {
      if (!this.panelEl || !this.triggerEl) return;
      this.panelEl.removeAttribute("data-open");
      this.triggerEl.setAttribute("aria-expanded", "false");
      this.items.forEach((it) => it.removeAttribute("data-highlighted"));
      if (restoreFocus) this.triggerEl.focus();
      emitChange(this, { role: "menu", open: false });
    }

    toggle(): void {
      if (this.panelEl?.hasAttribute("data-open")) this.close(true);
      else this.open();
    }
  }

  class KikuAccordionElement extends KikuElementBase {
    private triggers: HTMLElement[] = [];
    private hydrated = false;

    connectedCallback(): void {
      this.setAttribute("data-kiku-primitive", "accordion");
      this.setAttribute("data-role", "accordion");
      this.waitForMount(() => this.mount());
    }

    private mount(): boolean {
      if (this.isMounted) return true;
      const triggers = Array.from(this.querySelectorAll<HTMLElement>('[data-slot="trigger"]'))
        .filter((el) => el.closest("kiku-accordion") === this);
      if (triggers.length === 0) return false;
      this.isMounted = true;
      this.dataset.kikuElMounted = "1";

      this.triggers = triggers;
      const panels = Array.from(this.querySelectorAll<HTMLElement>('[data-slot="panel"]'))
        .filter((el) => el.closest("kiku-accordion") === this);
      const openIdxAttr = this.getAttribute("open-index");
      const openIdx = openIdxAttr !== null ? Number(openIdxAttr) : -1;

      this.triggers.forEach((tr, idx) => {
        if (tr.tagName === "BUTTON" && !tr.hasAttribute("type")) tr.setAttribute("type", "button");
        const trigId = ensureId(tr, `kiku-acc-trig-${idx}`);
        addMissingClasses(tr, ["k-accordion-trigger"]);

        const panel = panels[idx];
        const initiallyOpen = this.hydrated && tr.hasAttribute("aria-expanded")
          ? tr.getAttribute("aria-expanded") === "true"
          : tr.getAttribute("aria-expanded") === "true" ||
            Boolean(panel?.hasAttribute("data-open")) ||
            idx === openIdx;
        tr.setAttribute("aria-expanded", initiallyOpen ? "true" : "false");

        if (panel) {
          const panelId = ensureId(panel, `kiku-acc-panel-${idx}`);
          addMissingClasses(panel, ["k-accordion-panel"]);
          if (!tr.hasAttribute("aria-controls")) tr.setAttribute("aria-controls", panelId);
          if (!panel.hasAttribute("aria-labelledby")) panel.setAttribute("aria-labelledby", trigId);
          if (initiallyOpen) {
            panel.setAttribute("data-open", "");
            panel.removeAttribute("hidden");
          } else {
            panel.removeAttribute("data-open");
            panel.setAttribute("hidden", "");
          }
        }

        this.listen(tr, "click", () => this.toggleItem(idx));
        this.listen(tr, "keydown", (rawEvent) => {
          const e = rawEvent as KeyboardEvent;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            this.triggers[(idx + 1) % this.triggers.length]?.focus();
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            this.triggers[(idx - 1 + this.triggers.length) % this.triggers.length]?.focus();
          } else if (e.key === "Home") {
            e.preventDefault();
            this.triggers[0]?.focus();
          } else if (e.key === "End") {
            e.preventDefault();
            this.triggers[this.triggers.length - 1]?.focus();
          }
        });
      });
      this.hydrated = true;
      return true;
    }

    toggleItem(idx: number): void {
      const tr = this.triggers[idx];
      if (!tr) return;
      const nextOpen = tr.getAttribute("aria-expanded") !== "true";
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
      emitChange(this, { role: "accordion", index: idx, open: nextOpen });
    }
  }

  class KikuToastElement extends KikuElementBase {
    private itemEl: HTMLElement | null = null;

    connectedCallback(): void {
      if (this.isMounted) return;
      this.isMounted = true;
      this.dataset.kikuElMounted = "1";
      this.setAttribute("data-kiku-primitive", "toast");
      this.setAttribute("data-role", "toast");

      const viewport = this.querySelector<HTMLElement>('[data-slot="viewport"]');
      const item = this.querySelector<HTMLElement>('[data-slot="item"]');
      const closeBtn = this.querySelector<HTMLElement>('[data-slot="close"]');
      if (viewport) addMissingClasses(viewport, ["k-toast-viewport", "layer-toast"]);
      if (!item) return;

      this.itemEl = item;
      ensureId(item, "kiku-toast-item");
      item.setAttribute("role", "status");
      item.setAttribute("aria-live", "polite");
      // Always use opacity/transform motion-overlay on toast item to avoid dark-mode transition contrast flashes
      addMissingClasses(item, ["k-toast-item", "motion-overlay"]);

      if (this.hasAttribute("open") || item.hasAttribute("data-open")) {
        this.open();
      } else {
        item.setAttribute("hidden", "");
      }

      if (closeBtn) {
        if (!closeBtn.hasAttribute("aria-label")) {
          closeBtn.setAttribute("aria-label", "Dismiss notification");
        }
        ensureButtonRoleDefaults(closeBtn, "ghost");
        this.listen(closeBtn, "click", () => this.close());
      }
      this.listen(this, "keydown", (rawEvent) => {
        const e = rawEvent as KeyboardEvent;
        if (e.key === "Escape" && this.itemEl?.hasAttribute("data-open")) {
          this.close();
        }
      });
    }

    open(): void {
      if (!this.itemEl) return;
      this.itemEl.setAttribute("data-open", "");
      this.itemEl.removeAttribute("hidden");
      emitChange(this, { role: "toast", open: true });
    }

    close(): void {
      if (!this.itemEl) return;
      this.itemEl.removeAttribute("data-open");
      this.itemEl.setAttribute("hidden", "");
      emitChange(this, { role: "toast", open: false });
    }
  }

  class KikuSwitchElement extends KikuElementBase {
    private controlEl: HTMLElement | null = null;
    private autoControlEl: HTMLElement | null = null;

    connectedCallback(): void {
      if (this.isMounted) return;
      this.setAttribute("data-kiku-primitive", "switch");
      this.setAttribute("data-role", "switch");

      const findAuthorControl = (): HTMLElement | null =>
        Array.from(this.querySelectorAll<HTMLElement>('[data-slot="control"], [role="switch"]'))
          .find((el) => el !== this.autoControlEl) ?? null;

      const mountControl = (allowSynthesize: boolean): boolean => {
        let control = findAuthorControl();
        if (!control) {
          if (!allowSynthesize) return false;
          if (this.autoControlEl && this.autoControlEl.parentNode === this) {
            control = this.autoControlEl;
          } else {
            control = document.createElement("button");
            control.setAttribute("type", "button");
            control.setAttribute("data-slot", "control");
            const label = this.getAttribute("aria-label") ?? this.textContent?.trim();
            if (label) control.setAttribute("aria-label", label);
            this.textContent = "";
            this.appendChild(control);
            this.autoControlEl = control;
          }
        } else {
          if (this.autoControlEl && this.autoControlEl.parentNode === this) {
            this.autoControlEl.remove();
            this.autoControlEl = null;
          }
          if (control.tagName === "BUTTON" && !control.hasAttribute("type")) {
            control.setAttribute("type", "button");
          }
          if (!control.hasAttribute("data-slot")) control.setAttribute("data-slot", "control");
          if (!control.hasAttribute("aria-label") && this.hasAttribute("aria-label")) {
            control.setAttribute("aria-label", this.getAttribute("aria-label")!);
          }
        }

        if (!control.querySelector('[data-slot="thumb"]')) {
          const thumb = document.createElement("span");
          thumb.setAttribute("data-slot", "thumb");
          thumb.setAttribute("aria-hidden", "true");
          addMissingClasses(thumb, ["k-switch-thumb"]);
          control.appendChild(thumb);
        }

        for (const fn of this.cleanups) fn();
        this.cleanups = [];
        this.isMounted = true;
        this.dataset.kikuElMounted = "1";
        this.controlEl = control;
        ensureId(control, "kiku-switch");
        control.setAttribute("role", "switch");
        addMissingClasses(control, ["k-switch"]);
        if (this.hasAttribute("disabled")) {
          control.setAttribute("disabled", "");
          control.setAttribute("aria-disabled", "true");
        }

        const initialChecked =
          this.hasAttribute("checked") ||
          control.getAttribute("aria-checked") === "true" ||
          control.hasAttribute("data-checked");
        this.setChecked(initialChecked, false);

        this.listen(control, "click", () => this.toggle());
        if (control.tagName !== "BUTTON") {
          if (!control.hasAttribute("tabindex")) control.setAttribute("tabindex", "0");
          this.listen(control, "keydown", (rawEvent) => {
            const e = rawEvent as KeyboardEvent;
            if (e.key === " " || e.key === "Enter") {
              e.preventDefault();
              this.toggle();
            }
          });
        }
        return true;
      };

      const isLoading = typeof document !== "undefined" && document.readyState === "loading";
      if (!mountControl(!isLoading)) {
        this.waitForMount(() => mountControl(false));
        if (isLoading) {
          const onReady = () => {
            if (this.isConnected && !this.isMounted) {
              this.stopWaiting();
              mountControl(true);
            }
          };
          document.addEventListener("DOMContentLoaded", onReady, { once: true });
          this.cleanups.push(() => document.removeEventListener("DOMContentLoaded", onReady));
        }
      } else if (this.autoControlEl && typeof MutationObserver === "function") {
        const obs = new MutationObserver(() => {
          if (findAuthorControl()) {
            obs.disconnect();
            this.pendingObserver = null;
            mountControl(false);
          }
        });
        this.pendingObserver = obs;
        obs.observe(this, { childList: true });
      }
    }

    setChecked(next: boolean, notify = true): void {
      if (!this.controlEl) return;
      this.controlEl.setAttribute("aria-checked", next ? "true" : "false");
      if (next) {
        this.controlEl.setAttribute("data-checked", "");
        this.setAttribute("checked", "");
      } else {
        this.controlEl.removeAttribute("data-checked");
        this.removeAttribute("checked");
      }
      if (notify) emitChange(this, { role: "switch", checked: next });
    }

    toggle(): void {
      if (!this.controlEl) return;
      if (
        this.controlEl.hasAttribute("disabled") ||
        this.controlEl.getAttribute("aria-disabled") === "true"
      ) {
        return;
      }
      this.setChecked(this.controlEl.getAttribute("aria-checked") !== "true", true);
    }
  }

  class KikuTooltipElement extends KikuElementBase {
    private anchorEl: HTMLElement | null = null;
    private panelEl: HTMLElement | null = null;

    connectedCallback(): void {
      if (this.isMounted) return;
      this.isMounted = true;
      this.dataset.kikuElMounted = "1";
      this.setAttribute("data-kiku-primitive", "tooltip");
      this.setAttribute("data-role", "tooltip");

      const anchor = this.querySelector<HTMLElement>('[data-slot="anchor"]');
      const panel = this.querySelector<HTMLElement>('[data-slot="panel"]');
      if (!anchor || !panel) return;

      this.anchorEl = anchor;
      this.panelEl = panel;
      const panelId = ensureId(panel, "kiku-tooltip-panel");
      panel.setAttribute("role", "tooltip");
      addMissingClasses(panel, ["k-tooltip-panel", "layer-popover", "motion-overlay"]);
      if (!anchor.hasAttribute("aria-describedby")) anchor.setAttribute("aria-describedby", panelId);
      if (anchor.tagName === "BUTTON") ensureButtonRoleDefaults(anchor, "ghost");

      this.listen(anchor, "mouseenter", () => this.open());
      this.listen(anchor, "focus", () => this.open());
      this.listen(anchor, "mouseleave", () => this.close());
      this.listen(anchor, "blur", () => this.close());
      this.listen(anchor, "keydown", (rawEvent) => {
        const e = rawEvent as KeyboardEvent;
        if (e.key === "Escape") this.close();
      });
    }

    open(): void {
      if (!this.anchorEl || !this.panelEl) return;
      const aRect = this.anchorEl.getBoundingClientRect();
      this.panelEl.setAttribute("data-open", "");
      const pRect = this.panelEl.getBoundingClientRect();
      const left = Math.max(8, Math.min(aRect.left, window.innerWidth - pRect.width - 8));
      const top =
        aRect.bottom + 8 + pRect.height <= window.innerHeight - 8
          ? aRect.bottom + 8
          : Math.max(8, aRect.top - pRect.height - 8);
      this.panelEl.style.left = `${Math.round(left)}px`;
      this.panelEl.style.top = `${Math.round(top)}px`;
      emitChange(this, { role: "tooltip", open: true });
    }

    close(): void {
      if (!this.panelEl) return;
      this.panelEl.removeAttribute("data-open");
      clearPosStyle(this.panelEl);
      emitChange(this, { role: "tooltip", open: false });
    }
  }

  class KikuDrawerElement extends KikuElementBase {
    private triggerEl: HTMLElement | null = null;
    private backdropEl: HTMLElement | null = null;
    private panelEl: HTMLElement | null = null;

    connectedCallback(): void {
      if (this.isMounted) return;
      this.isMounted = true;
      this.dataset.kikuElMounted = "1";
      this.setAttribute("data-kiku-primitive", "drawer");
      this.setAttribute("data-role", "dialog");

      const trigger = this.querySelector<HTMLElement>('[data-slot="trigger"]');
      const backdrop = this.querySelector<HTMLElement>('[data-slot="backdrop"]');
      const panel = this.querySelector<HTMLElement>('[data-slot="panel"]');
      const title = this.querySelector<HTMLElement>('[data-slot="title"]');
      const closeBtn = this.querySelector<HTMLElement>('[data-slot="close"]');
      if (!trigger || !panel) return;

      this.triggerEl = trigger;
      this.backdropEl = backdrop;
      this.panelEl = panel;
      const panelId = ensureId(panel, "kiku-drawer-panel");
      trigger.setAttribute("aria-haspopup", "dialog");
      trigger.setAttribute("aria-controls", panelId);
      if (!trigger.hasAttribute("aria-expanded")) trigger.setAttribute("aria-expanded", "false");
      ensureButtonRoleDefaults(trigger, "primary");

      if (backdrop) addMissingClasses(backdrop, ["k-drawer-backdrop", "layer-backdrop"]);
      addMissingClasses(panel, ["k-drawer-panel", "layer-modal", "motion-overlay"]);
      if (this.getAttribute("side") === "left") panel.setAttribute("data-side", "left");
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-modal", "true");
      if (!panel.hasAttribute("tabindex")) panel.setAttribute("tabindex", "-1");
      if (title && !panel.hasAttribute("aria-labelledby")) {
        panel.setAttribute("aria-labelledby", ensureId(title, "kiku-drawer-title"));
      }
      if (closeBtn) {
        if (!closeBtn.hasAttribute("aria-label")) closeBtn.setAttribute("aria-label", "Close drawer");
        ensureButtonRoleDefaults(closeBtn, "ghost");
        this.listen(closeBtn, "click", () => this.close());
      }
      if (backdrop) this.listen(backdrop, "click", () => this.close());
      this.listen(trigger, "click", () => this.open());
      this.listen(panel, "keydown", (rawEvent) => {
        const e = rawEvent as KeyboardEvent;
        if (e.key === "Escape") {
          e.stopPropagation();
          this.close();
          return;
        }
        if (e.key === "Tab") {
          const items = getVisibleFocusables(panel);
          if (items.length === 0) {
            e.preventDefault();
            panel.focus();
            return;
          }
          const first = items[0]!;
          const last = items[items.length - 1]!;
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

    open(): void {
      if (!this.panelEl || !this.triggerEl) return;
      if (this.backdropEl) this.backdropEl.setAttribute("data-open", "");
      this.panelEl.setAttribute("data-open", "");
      this.triggerEl.setAttribute("aria-expanded", "true");
      const first = getVisibleFocusables(this.panelEl)[0] ?? this.panelEl;
      first.focus();
      emitChange(this, { role: "drawer", open: true });
    }

    close(): void {
      if (!this.panelEl || !this.triggerEl) return;
      if (this.backdropEl) this.backdropEl.removeAttribute("data-open");
      this.panelEl.removeAttribute("data-open");
      this.triggerEl.setAttribute("aria-expanded", "false");
      this.triggerEl.focus();
      emitChange(this, { role: "drawer", open: false });
    }

    toggle(): void {
      if (this.panelEl?.hasAttribute("data-open")) this.close();
      else this.open();
    }
  }

  class KikuSelectElement extends KikuElementBase {
    private triggerEl: HTMLElement | null = null;
    private panelEl: HTMLElement | null = null;
    private optionEls: HTMLElement[] = [];
    private highlightedIdx = 0;

    get value(): string {
      return this.getAttribute("data-value") ?? this.getAttribute("value") ?? "";
    }

    set value(next: string) {
      this.selectValue(next, false);
    }

    connectedCallback(): void {
      if (this.isMounted) return;
      this.isMounted = true;
      this.dataset.kikuElMounted = "1";
      this.setAttribute("data-kiku-primitive", "select");
      this.setAttribute("data-role", "select");

      const trigger = this.querySelector<HTMLElement>('[data-slot="trigger"]');
      const panel = this.querySelector<HTMLElement>('[data-slot="panel"]');
      if (!trigger || !panel) return;

      this.triggerEl = trigger;
      this.panelEl = panel;
      const panelId = ensureId(panel, "kiku-select-panel");
      trigger.setAttribute("aria-haspopup", "listbox");
      trigger.setAttribute("aria-controls", panelId);
      if (!trigger.hasAttribute("aria-expanded")) trigger.setAttribute("aria-expanded", "false");
      ensureButtonRoleDefaults(trigger, "ghost");

      panel.setAttribute("role", "listbox");
      addMissingClasses(panel, ["k-select-panel", "layer-popover", "motion-snap"]);
      this.optionEls = Array.from(
        panel.querySelectorAll<HTMLElement>('[role="option"], [data-slot="item"]')
      );
      this.optionEls.forEach((opt, idx) => {
        if (opt.tagName === "BUTTON" && !opt.hasAttribute("type")) opt.setAttribute("type", "button");
        opt.setAttribute("role", "option");
        if (!opt.hasAttribute("data-slot")) opt.setAttribute("data-slot", "item");
        addMissingClasses(opt, ["k-select-option"]);
        if (!opt.hasAttribute("data-value")) {
          opt.setAttribute("data-value", (opt.textContent ?? "").trim());
        }
        this.listen(opt, "click", () => this.selectIndex(idx, true));
      });

      const initialVal = this.getAttribute("value");
      if (initialVal) {
        this.selectValue(initialVal, false);
      } else {
        const pre = this.optionEls.findIndex(
          (o) => o.getAttribute("aria-selected") === "true" || o.hasAttribute("data-selected")
        );
        if (pre >= 0) this.selectIndex(pre, false);
      }

      this.listen(trigger, "click", () => this.toggle());
      this.listen(panel, "keydown", (rawEvent) => {
        const e = rawEvent as KeyboardEvent;
        if (e.key === "Escape") {
          e.stopPropagation();
          this.close(true);
        } else if (e.key === "ArrowDown" && this.optionEls.length > 0) {
          e.preventDefault();
          this.highlight((this.highlightedIdx + 1) % this.optionEls.length);
        } else if (e.key === "ArrowUp" && this.optionEls.length > 0) {
          e.preventDefault();
          this.highlight((this.highlightedIdx - 1 + this.optionEls.length) % this.optionEls.length);
        } else if (e.key === "Home" && this.optionEls.length > 0) {
          e.preventDefault();
          this.highlight(0);
        } else if (e.key === "End" && this.optionEls.length > 0) {
          e.preventDefault();
          this.highlight(this.optionEls.length - 1);
        } else if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          this.selectIndex(this.highlightedIdx, true);
        }
      });
      this.listen(document, "click", (rawEvent) => {
        if (this.panelEl?.hasAttribute("data-open") && !this.contains(rawEvent.target as Node)) {
          this.close(false);
        }
      });
    }

    private highlight(idx: number): void {
      this.highlightedIdx = idx;
      this.optionEls.forEach((opt, i) => {
        if (i === idx) opt.setAttribute("data-highlighted", "");
        else opt.removeAttribute("data-highlighted");
      });
      this.optionEls[idx]?.focus();
    }

    selectValue(val: string, notify = true): void {
      const idx = this.optionEls.findIndex((o) => o.getAttribute("data-value") === val);
      if (idx >= 0) this.selectIndex(idx, notify);
    }

    private selectIndex(idx: number, notify: boolean): void {
      const chosen = this.optionEls[idx];
      if (!chosen || !this.triggerEl) return;
      const val = chosen.getAttribute("data-value") ?? (chosen.textContent ?? "").trim();
      const label = (chosen.textContent ?? "").trim();
      this.highlightedIdx = idx;
      this.optionEls.forEach((opt, i) => {
        const act = i === idx;
        opt.setAttribute("aria-selected", act ? "true" : "false");
        if (act) opt.setAttribute("data-selected", "");
        else opt.removeAttribute("data-selected");
      });
      const valSlot = this.triggerEl.querySelector<HTMLElement>('[data-slot="value"]');
      if (valSlot) valSlot.textContent = label;
      else if (this.triggerEl.children.length === 0) this.triggerEl.textContent = label;
      this.setAttribute("data-value", val);
      this.setAttribute("value", val);
      if (notify) {
        this.close(true);
        emitChange(this, { role: "select", value: val });
        this.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }

    open(): void {
      if (!this.panelEl || !this.triggerEl) return;
      const tRect = this.triggerEl.getBoundingClientRect();
      this.panelEl.setAttribute("data-open", "");
      const pRect = this.panelEl.getBoundingClientRect();
      const left = Math.max(8, Math.min(tRect.left, window.innerWidth - pRect.width - 8));
      const top =
        tRect.bottom + 4 + pRect.height <= window.innerHeight - 8
          ? tRect.bottom + 4
          : Math.max(8, tRect.top - pRect.height - 4);
      this.panelEl.style.left = `${Math.round(left)}px`;
      this.panelEl.style.top = `${Math.round(top)}px`;
      this.triggerEl.setAttribute("aria-expanded", "true");
      this.triggerEl.setAttribute("data-popup-open", "");
      if (this.optionEls.length > 0) {
        const selectedIdx = this.optionEls.findIndex((o) => o.getAttribute("aria-selected") === "true");
        this.highlight(selectedIdx >= 0 ? selectedIdx : 0);
      }
      emitChange(this, { role: "select", open: true });
    }

    close(restoreFocus: boolean): void {
      if (!this.panelEl || !this.triggerEl) return;
      this.panelEl.removeAttribute("data-open");
      clearPosStyle(this.panelEl);
      this.optionEls.forEach((opt) => opt.removeAttribute("data-highlighted"));
      this.triggerEl.setAttribute("aria-expanded", "false");
      this.triggerEl.removeAttribute("data-popup-open");
      if (restoreFocus) this.triggerEl.focus();
      emitChange(this, { role: "select", open: false });
    }

    toggle(): void {
      if (this.panelEl?.hasAttribute("data-open")) this.close(false);
      else this.open();
    }
  }

  class KikuComboboxElement extends KikuElementBase {
    private inputEl: HTMLInputElement | null = null;
    private panelEl: HTMLElement | null = null;
    private optionEls: HTMLElement[] = [];
    private emptyEl: HTMLElement | null = null;
    private activeIdx = -1;
    private hydrated = false;

    connectedCallback(): void {
      this.setAttribute("data-kiku-primitive", "combobox");
      this.setAttribute("data-role", "combobox");
      this.waitForMount(() => this.mount());
    }

    private mount(): boolean {
      if (this.isMounted) return true;
      const input = (this.querySelector('[data-slot="input"]') ?? this.querySelector("input")) as HTMLInputElement | null;
      const panel = this.querySelector('[data-slot="panel"]') as HTMLElement | null;
      if (!input || !panel) return false;
      this.isMounted = true;
      this.dataset.kikuElMounted = "1";
      this.inputEl = input;
      this.panelEl = panel;
      this.emptyEl = panel.querySelector('[data-slot="empty"]') as HTMLElement | null;
      this.optionEls = Array.from(
        panel.querySelectorAll('[data-slot="option"], [data-slot="item"], [role="option"]')
      ) as HTMLElement[];

      const panelId = ensureId(panel, "kiku-combobox-panel");
      input.setAttribute("role", "combobox");
      input.setAttribute("aria-autocomplete", "list");
      input.setAttribute("aria-haspopup", "listbox");
      const isOpen = panel.hasAttribute("data-open");
      input.setAttribute("aria-expanded", isOpen ? "true" : "false");
      input.setAttribute("aria-controls", panelId);
      addMissingClasses(input, ["k-combobox-input"]);

      panel.setAttribute("role", "listbox");
      addMissingClasses(panel, ["k-combobox-panel", "layer-popover", "motion-snap"]);
      if (this.emptyEl && !this.hydrated) {
        addMissingClasses(this.emptyEl, ["k-combobox-empty"]);
        this.emptyEl.setAttribute("hidden", "");
      }

      const initialVal = this.getAttribute("value");
      this.optionEls.forEach((opt, idx) => {
        ensureId(opt, `${panelId}-opt-${idx}`);
        if (opt.tagName === "BUTTON" && !opt.hasAttribute("type")) {
          opt.setAttribute("type", "button");
        }
        opt.setAttribute("role", "option");
        opt.setAttribute("data-slot", "option");
        addMissingClasses(opt, ["k-combobox-option"]);
        if (!this.hydrated) {
          const optVal = opt.getAttribute("data-value") ?? (opt.textContent ?? "").trim();
          const isSel = initialVal !== null ? optVal === initialVal : opt.getAttribute("aria-selected") === "true";
          opt.setAttribute("aria-selected", isSel ? "true" : "false");
          if (isSel) {
            opt.setAttribute("data-selected", "");
            input.value = (opt.textContent ?? "").trim();
          }
        }
        this.listen(opt, "click", () => this.chooseOption(opt, true));
      });

      this.listen(input, "click", () => this.open());
      this.listen(input, "input", () => {
        this.filterOptions(input.value);
        this.open();
      });
      this.listen(input, "keydown", (raw) => {
        const e = raw as KeyboardEvent;
        const vis = this.visibleOptions();
        if (e.key === "ArrowDown") {
          e.preventDefault();
          if (!panel.hasAttribute("data-open")) this.open();
          else if (vis.length > 0) this.highlight((this.activeIdx + 1) % vis.length);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          if (!panel.hasAttribute("data-open")) this.open();
          else if (vis.length > 0) this.highlight((this.activeIdx - 1 + vis.length) % vis.length);
        } else if (e.key === "Enter" && panel.hasAttribute("data-open") && this.activeIdx >= 0 && vis[this.activeIdx]) {
          e.preventDefault();
          this.chooseOption(vis[this.activeIdx]!, true);
        } else if (e.key === "Escape" && panel.hasAttribute("data-open")) {
          e.preventDefault();
          e.stopPropagation();
          this.close(true);
        }
      });

      this.listen(document, "click", (e) => {
        if (panel.hasAttribute("data-open") && !this.contains(e.target as Node)) {
          this.close(false);
        }
      });
      if (!this.hydrated && this.hasAttribute("open")) this.open();
      this.hydrated = true;
      return true;
    }

    private visibleOptions(): HTMLElement[] {
      return this.optionEls.filter((o) => !o.hasAttribute("hidden"));
    }

    private highlight(idx: number): void {
      const vis = this.visibleOptions();
      this.optionEls.forEach((o) => o.removeAttribute("data-highlighted"));
      if (vis.length === 0 || idx < 0 || idx >= vis.length) {
        this.activeIdx = -1;
        this.inputEl?.removeAttribute("aria-activedescendant");
        return;
      }
      this.activeIdx = idx;
      const target = vis[idx]!;
      target.setAttribute("data-highlighted", "");
      if (target.id) this.inputEl?.setAttribute("aria-activedescendant", target.id);
    }

    filterOptions(query: string): void {
      const needle = query.trim().toLowerCase();
      let shown = 0;
      for (const opt of this.optionEls) {
        const hay = `${opt.textContent ?? ""} ${opt.getAttribute("data-value") ?? ""}`.toLowerCase();
        if (!needle || hay.includes(needle)) {
          opt.removeAttribute("hidden");
          shown++;
        } else {
          opt.setAttribute("hidden", "");
        }
      }
      if (this.emptyEl) {
        if (shown === 0) this.emptyEl.removeAttribute("hidden");
        else this.emptyEl.setAttribute("hidden", "");
      }
      this.highlight(shown > 0 ? 0 : -1);
    }

    private chooseOption(opt: HTMLElement, notify: boolean): void {
      if (!this.inputEl) return;
      const val = opt.getAttribute("data-value") ?? (opt.textContent ?? "").trim();
      const label = (opt.textContent ?? "").trim();
      this.optionEls.forEach((o) => {
        const act = o === opt;
        o.setAttribute("aria-selected", act ? "true" : "false");
        if (act) o.setAttribute("data-selected", "");
        else o.removeAttribute("data-selected");
      });
      this.inputEl.value = label;
      this.setAttribute("value", val);
      this.setAttribute("data-value", val);
      this.filterOptions("");
      if (notify) {
        this.close(true);
        emitChange(this, { role: "combobox", value: val });
        this.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }

    open(): void {
      if (!this.panelEl || !this.inputEl) return;
      const ir = this.inputEl.getBoundingClientRect();
      this.panelEl.setAttribute("data-open", "");
      const pr = this.panelEl.getBoundingClientRect();
      const left = Math.max(8, Math.min(ir.left, window.innerWidth - pr.width - 8));
      const top =
        ir.bottom + 4 + pr.height <= window.innerHeight - 8
          ? ir.bottom + 4
          : Math.max(8, ir.top - pr.height - 4);
      this.panelEl.style.left = `${Math.round(left)}px`;
      this.panelEl.style.top = `${Math.round(top)}px`;
      this.inputEl.setAttribute("aria-expanded", "true");
      const vis = this.visibleOptions();
      if (vis.length > 0 && this.activeIdx < 0) this.highlight(0);
      emitChange(this, { role: "combobox", open: true });
    }

    close(restoreFocus: boolean): void {
      if (!this.panelEl || !this.inputEl) return;
      this.panelEl.removeAttribute("data-open");
      clearPosStyle(this.panelEl);
      this.optionEls.forEach((o) => o.removeAttribute("data-highlighted"));
      this.inputEl.setAttribute("aria-expanded", "false");
      this.inputEl.removeAttribute("aria-activedescendant");
      this.activeIdx = -1;
      if (restoreFocus) this.inputEl.focus();
      emitChange(this, { role: "combobox", open: false });
    }
  }

  class KikuAlertDialogElement extends KikuElementBase {
    private triggerEl: HTMLElement | null = null;
    private backdropEl: HTMLElement | null = null;
    private panelEl: HTMLElement | null = null;
    private cancelEl: HTMLElement | null = null;
    private hydrated = false;

    connectedCallback(): void {
      this.setAttribute("data-kiku-primitive", "alert-dialog");
      this.setAttribute("data-role", "dialog");
      this.waitForMount(() => this.mount());
    }

    private mount(): boolean {
      if (this.isMounted) return true;
      const trigger = this.querySelector('[data-slot="trigger"]') as HTMLElement | null;
      const panel = this.querySelector('[data-slot="panel"]') as HTMLElement | null;
      if (!trigger || !panel) return false;
      this.isMounted = true;
      this.dataset.kikuElMounted = "1";
      this.triggerEl = trigger;
      this.backdropEl = this.querySelector('[data-slot="backdrop"]') as HTMLElement | null;
      this.panelEl = panel;
      this.cancelEl = (this.querySelector('[data-slot="cancel"]') ??
        this.querySelector('[data-slot="close"]')) as HTMLElement | null;
      const confirmBtn = this.querySelector('[data-slot="confirm"]') as HTMLElement | null;
      const titleEl = this.querySelector('[data-slot="title"]') as HTMLElement | null;
      const descEl = this.querySelector('[data-slot="description"]') as HTMLElement | null;

      const panelId = ensureId(panel, "kiku-alert-dialog-panel");
      ensureButtonRoleDefaults(trigger, "primary");
      trigger.setAttribute("aria-haspopup", "dialog");
      trigger.setAttribute("aria-expanded", panel.hasAttribute("data-open") ? "true" : "false");
      trigger.setAttribute("aria-controls", panelId);

      panel.setAttribute("role", "alertdialog");
      panel.setAttribute("aria-modal", "true");
      if (!panel.hasAttribute("tabindex")) panel.setAttribute("tabindex", "-1");
      if (titleEl) panel.setAttribute("aria-labelledby", ensureId(titleEl, "kiku-alert-dialog-title"));
      if (descEl) panel.setAttribute("aria-describedby", ensureId(descEl, "kiku-alert-dialog-desc"));
      addMissingClasses(panel, ["k-alert-dialog-panel", "layer-modal", "motion-overlay"]);

      if (this.backdropEl) {
        addMissingClasses(this.backdropEl, ["k-alert-dialog-backdrop", "layer-backdrop"]);
        // Intentionally NO backdrop click dismiss per WAI-ARIA AlertDialog spec; keep focus inside dialog
        this.listen(this.backdropEl, "click", () => {
          (this.cancelEl ?? panel).focus();
        });
      }
      if (this.cancelEl) {
        ensureButtonRoleDefaults(this.cancelEl, "ghost");
        this.listen(this.cancelEl, "click", () => this.close(false));
      }
      if (confirmBtn) {
        ensureButtonRoleDefaults(confirmBtn, "primary");
        this.listen(confirmBtn, "click", () => this.close(true));
      }

      this.listen(trigger, "click", () => this.open());
      this.listen(document, "keydown", (raw) => {
        const e = raw as KeyboardEvent;
        if (e.key === "Escape" && panel.hasAttribute("data-open")) {
          e.stopPropagation();
          this.close(false);
        }
      });
      this.listen(panel, "keydown", (raw) => {
        const e = raw as KeyboardEvent;
        if (e.key === "Escape") {
          e.stopPropagation();
          this.close(false);
          return;
        }
        if (e.key === "Tab") {
          const items = getVisibleFocusables(panel);
          if (items.length === 0) {
            e.preventDefault();
            panel.focus();
            return;
          }
          const first = items[0]!;
          const last = items[items.length - 1]!;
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

      if (!this.hydrated && this.hasAttribute("open")) this.open();
      this.hydrated = true;
      return true;
    }

    open(): void {
      if (!this.panelEl || !this.triggerEl) return;
      this.backdropEl?.setAttribute("data-open", "");
      this.panelEl.setAttribute("data-open", "");
      this.triggerEl.setAttribute("aria-expanded", "true");
      const target =
        this.cancelEl ??
        getVisibleFocusables(this.panelEl)[0] ??
        this.panelEl;
      target.focus();
      emitChange(this, { role: "alert-dialog", open: true });
    }

    close(confirmed = false): void {
      if (!this.panelEl || !this.triggerEl) return;
      this.backdropEl?.removeAttribute("data-open");
      this.panelEl.removeAttribute("data-open");
      this.triggerEl.setAttribute("aria-expanded", "false");
      this.triggerEl.focus();
      if (confirmed && typeof CustomEvent === "function") {
        this.dispatchEvent(new CustomEvent("kiku:confirm", { bubbles: true, detail: { confirmed: true } }));
      }
      emitChange(this, { role: "alert-dialog", open: false, confirmed });
    }
  }

  const tagMap: Readonly<Record<KikuElementTag, CustomElementConstructor>> = {
    "kiku-dialog": KikuDialogElement,
    "kiku-popover": KikuPopoverElement,
    "kiku-tabs": KikuTabsElement,
    "kiku-menu": KikuMenuElement,
    "kiku-accordion": KikuAccordionElement,
    "kiku-toast": KikuToastElement,
    "kiku-switch": KikuSwitchElement,
    "kiku-tooltip": KikuTooltipElement,
    "kiku-drawer": KikuDrawerElement,
    "kiku-select": KikuSelectElement,
    "kiku-combobox": KikuComboboxElement,
    "kiku-alert-dialog": KikuAlertDialogElement,
  };

  const registered: KikuElementTag[] = [];
  const skipped: KikuElementTag[] = [];

  for (const tag of KIKU_ELEMENT_TAGS) {
    if (reg.get(tag)) {
      skipped.push(tag);
    } else {
      reg.define(tag, tagMap[tag]);
      registered.push(tag);
    }
  }

  return { registered, skipped };
}

/**
 * Self-contained browser runtime script (<10KB) that registers all 6 Light-DOM `<kiku-*>` Web Components
 * without requiring any bundler or framework runtime.
 */
export const KIKU_ELEMENTS_RUNTIME_SCRIPT = /* js */ `
(() => {
  if (typeof window.__kikuDefineElements === 'function') {
    window.__kikuDefineElements();
    return;
  }
  const FOCUSABLE = '${FOCUSABLE_SELECTOR}';
  function visFocusables(panel) {
    return Array.from(panel.querySelectorAll(FOCUSABLE)).filter((el) => {
      if (el.closest('[inert], [hidden]') || el.matches(':disabled')) return false;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse') return false;
      return el.getClientRects().length > 0;
    });
  }
  function clearPos(el) {
    if (!el) return;
    el.style.removeProperty('left');
    el.style.removeProperty('top');
    if (!(el.getAttribute('style') || '').trim()) el.removeAttribute('style');
  }
  let uid = 0;
  function hasId(el, id) {
    const root = el.getRootNode?.();
    if (root && typeof root.getElementById === 'function' && root.getElementById(id)) return true;
    return Boolean(document.getElementById(id));
  }
  function eid(el, pref) {
    if (!el.id) {
      let candidate = pref + '-' + (++uid);
      while (hasId(el, candidate)) {
        candidate = pref + '-' + (++uid);
      }
      el.id = candidate;
    }
    return el.id;
  }
  function addCls(el, list) {
    for (const c of list) { if (!el.classList.contains(c)) el.classList.add(c); }
  }
  function btnCls(el, variant) {
    if (el.tagName === 'BUTTON' && !el.hasAttribute('type')) el.setAttribute('type', 'button');
    if (!Array.from(el.classList).some((c) => c === 'k-button' || c.startsWith('k-button--'))) {
      addCls(el, ['k-button', 'k-button--variant-' + variant, 'k-button--size-md']);
    }
  }
  function clampPos(posEl, panelEl) {
    if (!posEl || !panelEl) return;
    posEl.style.transform = '';
    const r = panelEl.getBoundingClientRect();
    let dx = 0, dy = 0;
    if (r.right > window.innerWidth - 8) dx = (window.innerWidth - 8) - r.right;
    if (r.left + dx < 8) dx = 8 - r.left;
    if (r.bottom > window.innerHeight - 8) dy = (window.innerHeight - 8) - r.bottom;
    if (r.top + dy < 8) dy = 8 - r.top;
    if (dx !== 0 || dy !== 0) posEl.style.transform = 'translate(' + Math.round(dx) + 'px,' + Math.round(dy) + 'px)';
  }
  function emit(host, detail) {
    host.dispatchEvent(new CustomEvent('kiku:change', { bubbles: true, detail }));
  }

  function defineAll() {
    if (typeof HTMLElement !== 'function' || typeof customElements === 'undefined') return;
    class Base extends HTMLElement {
      constructor() { super(); this._offs = []; this._obs = null; this._mounted = false; }
      on(t, ev, fn) { t.addEventListener(ev, fn); this._offs.push(() => t.removeEventListener(ev, fn)); }
      _stopObs() { if (this._obs) { this._obs.disconnect(); this._obs = null; } }
      _wait(fn) {
        if (this._mounted) return;
        if (fn()) { this._stopObs(); return; }
        if (this._obs || typeof MutationObserver !== 'function') return;
        const obs = new MutationObserver(() => {
          if (this._mounted || fn()) this._stopObs();
        });
        this._obs = obs;
        obs.observe(this, { childList: true, subtree: true });
        if (document.readyState === 'loading') {
          const onReady = () => { if (this.isConnected && !this._mounted && fn()) this._stopObs(); };
          document.addEventListener('DOMContentLoaded', onReady, { once: true });
          this._offs.push(() => document.removeEventListener('DOMContentLoaded', onReady));
        }
      }
      disconnectedCallback() { this._stopObs(); for (const f of this._offs) f(); this._offs = []; this._mounted = false; delete this.dataset.kikuElMounted; }
    }
    if (!customElements.get('kiku-dialog')) {
      customElements.define('kiku-dialog', class extends Base {
        constructor() { super(); this._tr = null; this._bd = null; this._pn = null; }
        connectedCallback() {
          this.setAttribute('data-kiku-primitive', 'dialog');
          this.setAttribute('data-role', 'dialog');
          this._wait(() => this._mount());
        }
        _mount() {
          if (this._mounted) return true;
          const tr = this.querySelector('[data-slot="trigger"]');
          const bd = this.querySelector('[data-slot="backdrop"]');
          const pn = this.querySelector('[data-slot="panel"]');
          const tl = this.querySelector('[data-slot="title"]');
          const cl = this.querySelector('[data-slot="close"]');
          if (!tr || !pn) return false;
          this._mounted = true; this.dataset.kikuElMounted = '1';
          this._tr = tr; this._bd = bd; this._pn = pn;
          const pid = eid(pn, 'kiku-dlg-panel');
          tr.setAttribute('aria-haspopup', 'dialog');
          tr.setAttribute('aria-controls', pid);
          if (!tr.hasAttribute('aria-expanded')) tr.setAttribute('aria-expanded', 'false');
          btnCls(tr, 'primary');
          if (bd) addCls(bd, ['k-dialog-backdrop', 'layer-backdrop']);
          addCls(pn, ['k-dialog-panel', 'layer-modal', 'motion-overlay']);
          pn.setAttribute('role', 'dialog');
          pn.setAttribute('aria-modal', 'true');
          if (!pn.hasAttribute('tabindex')) pn.setAttribute('tabindex', '-1');
          if (tl && !pn.hasAttribute('aria-labelledby')) pn.setAttribute('aria-labelledby', eid(tl, 'kiku-dlg-title'));
          if (cl) {
            if (!cl.hasAttribute('aria-label')) cl.setAttribute('aria-label', 'Close dialog');
            btnCls(cl, 'ghost');
            this.on(cl, 'click', () => this.close());
          }
          if (bd) this.on(bd, 'click', () => this.close());
          this.on(tr, 'click', () => this.open());
          this.on(pn, 'keydown', (e) => {
            if (e.key === 'Escape') { e.stopPropagation(); this.close(); return; }
            if (e.key === 'Tab') {
              const items = visFocusables(pn);
              if (!items.length) { e.preventDefault(); pn.focus(); return; }
              const active = document.activeElement;
              if (e.shiftKey && (active === items[0] || active === pn || !pn.contains(active))) { e.preventDefault(); items[items.length - 1].focus(); }
              else if (!e.shiftKey && (active === items[items.length - 1] || !pn.contains(active))) { e.preventDefault(); items[0].focus(); }
            }
          });
          return true;
        }
        open() { if (!this._pn || !this._tr) return; if (this._bd) this._bd.setAttribute('data-open', ''); this._pn.setAttribute('data-open', ''); this._tr.setAttribute('aria-expanded', 'true'); (visFocusables(this._pn)[0] || this._pn).focus(); emit(this, { role: 'dialog', open: true }); }
        close() { if (!this._pn || !this._tr) return; if (this._bd) this._bd.removeAttribute('data-open'); this._pn.removeAttribute('data-open'); this._tr.setAttribute('aria-expanded', 'false'); this._tr.focus(); emit(this, { role: 'dialog', open: false }); }
        toggle() { if (this._pn?.hasAttribute('data-open')) this.close(); else this.open(); }
      });
    }
    if (!customElements.get('kiku-popover')) {
      customElements.define('kiku-popover', class extends Base {
        constructor() { super(); this._tr = null; this._ps = null; this._pn = null; }
        connectedCallback() {
          this.setAttribute('data-kiku-primitive', 'popover');
          this.setAttribute('data-role', 'popover');
          this._wait(() => this._mount());
        }
        _mount() {
          if (this._mounted) return true;
          const tr = this.querySelector('[data-slot="trigger"]');
          const ps = this.querySelector('[data-slot="positioner"]');
          const pn = this.querySelector('[data-slot="panel"]');
          if (!tr || !pn) return false;
          this._mounted = true; this.dataset.kikuElMounted = '1';
          this._tr = tr; this._ps = ps || pn; this._pn = pn;
          tr.setAttribute('aria-haspopup', 'true');
          tr.setAttribute('aria-controls', eid(pn, 'kiku-pop-panel'));
          if (!tr.hasAttribute('aria-expanded')) tr.setAttribute('aria-expanded', 'false');
          btnCls(tr, 'ghost');
          addCls(this._ps, ['k-popover-positioner', 'layer-popover']);
          addCls(pn, ['k-popover-panel', 'motion-snap']);
          this.on(tr, 'click', () => this.toggle());
          this.on(document, 'keydown', (e) => { if (e.key === 'Escape' && pn.hasAttribute('data-open')) this.close(true); });
          this.on(document, 'click', (e) => { if (pn.hasAttribute('data-open') && !this.contains(e.target)) this.close(false); });
          return true;
        }
        open() { if (!this._pn || !this._tr) return; this._ps.setAttribute('data-open', ''); this._pn.setAttribute('data-open', ''); this._tr.setAttribute('aria-expanded', 'true'); this._tr.setAttribute('data-popup-open', ''); clampPos(this._ps, this._pn); emit(this, { role: 'popover', open: true }); }
        close(rf) { if (!this._pn || !this._tr) return; this._ps.removeAttribute('data-open'); this._pn.removeAttribute('data-open'); this._tr.setAttribute('aria-expanded', 'false'); this._tr.removeAttribute('data-popup-open'); if (rf) this._tr.focus(); emit(this, { role: 'popover', open: false }); }
        toggle() { if (this._pn?.hasAttribute('data-open')) this.close(false); else this.open(); }
      });
    }
    if (!customElements.get('kiku-tabs')) {
      customElements.define('kiku-tabs', class extends Base {
        constructor() { super(); this._tabs = []; }
        connectedCallback() {
          this.setAttribute('data-kiku-primitive', 'tabs');
          this.setAttribute('data-role', 'tabs');
          this._wait(() => this._mount());
        }
        _mount() {
          if (this._mounted) return true;
          const list = Array.from(this.querySelectorAll('[data-slot="list"]')).find((el) => el.closest('kiku-tabs') === this)
            || Array.from(this.querySelectorAll('[role="tablist"]')).find((el) => el.closest('kiku-tabs') === this);
          if (!list) return false;
          this._mounted = true; this.dataset.kikuElMounted = '1';
          list.setAttribute('role', 'tablist');
          addCls(list, ['k-tablist']);
          this._tabs = Array.from(list.querySelectorAll('[data-slot="tab"], [role="tab"]')).filter((el) => el.closest('kiku-tabs') === this);
          const panels = Array.from(this.querySelectorAll('[data-slot="panel"], [role="tabpanel"]')).filter((el) => el.closest('kiku-tabs') === this);
          this._tabs.forEach((tab, idx) => {
            const p = panels[idx];
            const tid = eid(tab, 'kiku-tab-' + idx);
            tab.setAttribute('role', 'tab');
            addCls(tab, ['k-tab']);
            if (p) {
              const pid = eid(p, 'kiku-tabpanel-' + idx);
              p.setAttribute('role', 'tabpanel');
              addCls(p, ['k-tab-panel']);
              if (!tab.hasAttribute('aria-controls')) tab.setAttribute('aria-controls', pid);
              if (!p.hasAttribute('aria-labelledby')) p.setAttribute('aria-labelledby', tid);
            }
            this.on(tab, 'click', () => this.selectTab(idx, false));
            this.on(tab, 'keydown', (e) => {
              const rtl = getComputedStyle(this).direction === 'rtl';
              if (e.key === (rtl ? 'ArrowLeft' : 'ArrowRight')) { e.preventDefault(); this.selectTab((idx + 1) % this._tabs.length, true); }
              else if (e.key === (rtl ? 'ArrowRight' : 'ArrowLeft')) { e.preventDefault(); this.selectTab((idx - 1 + this._tabs.length) % this._tabs.length, true); }
              else if (e.key === 'Home') { e.preventDefault(); this.selectTab(0, true); }
              else if (e.key === 'End') { e.preventDefault(); this.selectTab(this._tabs.length - 1, true); }
            });
          });
          const sel = this._tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true' || t.hasAttribute('data-selected'));
          const def = Number(this.getAttribute('default-index') ?? '0');
          const initIdx = sel >= 0 ? sel : (Number.isFinite(def) ? Math.max(0, Math.trunc(def)) : 0);
          if (this._tabs.length) this.selectTab(Math.min(initIdx, this._tabs.length - 1), false);
          return true;
        }
        selectTab(idx, rf) {
          this._tabs.forEach((t, i) => {
            const act = i === idx;
            t.setAttribute('aria-selected', act ? 'true' : 'false');
            t.setAttribute('tabindex', act ? '0' : '-1');
            if (act) t.setAttribute('data-selected', ''); else t.removeAttribute('data-selected');
            const p = t.getAttribute('aria-controls') ? document.getElementById(t.getAttribute('aria-controls')) : null;
            if (p) { if (act) p.removeAttribute('hidden'); else p.setAttribute('hidden', ''); }
          });
          if (rf && this._tabs[idx]) this._tabs[idx].focus();
          emit(this, { role: 'tabs', activeIndex: idx });
        }
      });
    }
    if (!customElements.get('kiku-menu')) {
      customElements.define('kiku-menu', class extends Base {
        constructor() { super(); this._tr = null; this._pn = null; this._items = []; this._idx = 0; }
        connectedCallback() {
          this.setAttribute('data-kiku-primitive', 'menu');
          this.setAttribute('data-role', 'menu');
          this._wait(() => this._mount());
        }
        _mount() {
          if (this._mounted) return true;
          const tr = this.querySelector('[data-slot="trigger"]');
          const pn = this.querySelector('[data-slot="panel"]');
          if (!tr || !pn) return false;
          this._mounted = true; this.dataset.kikuElMounted = '1';
          this._tr = tr; this._pn = pn;
          tr.setAttribute('aria-haspopup', 'menu');
          tr.setAttribute('aria-controls', eid(pn, 'kiku-menu-panel'));
          if (!tr.hasAttribute('aria-expanded')) tr.setAttribute('aria-expanded', 'false');
          btnCls(tr, 'ghost');
          pn.setAttribute('role', 'menu');
          addCls(pn, ['k-menu-panel', 'layer-popover', 'motion-snap']);
          const all = Array.from(pn.querySelectorAll('[data-slot="item"], [role="menuitem"]'));
          all.forEach((it, i) => { eid(it, 'kiku-menu-item-' + i); it.setAttribute('role', 'menuitem'); if (!it.hasAttribute('tabindex')) it.setAttribute('tabindex', '-1'); addCls(it, ['k-menu-item']); });
          this._items = all.filter((it) => !it.hasAttribute('disabled'));
          this.on(tr, 'click', () => this.toggle());
          this.on(pn, 'keydown', (e) => {
            if (e.key === 'Escape') { e.preventDefault(); this.close(true); }
            else if (e.key === 'ArrowDown' && this._items.length) { e.preventDefault(); this._hi((this._idx + 1) % this._items.length); }
            else if (e.key === 'ArrowUp' && this._items.length) { e.preventDefault(); this._hi((this._idx - 1 + this._items.length) % this._items.length); }
            else if (e.key === 'Home' && this._items.length) { e.preventDefault(); this._hi(0); }
            else if (e.key === 'End' && this._items.length) { e.preventDefault(); this._hi(this._items.length - 1); }
          });
          this.on(document, 'click', (e) => { if (pn.hasAttribute('data-open') && !this.contains(e.target)) this.close(false); });
          return true;
        }
        _hi(idx) { this._items.forEach((it, i) => { if (i === idx) { it.setAttribute('data-highlighted', ''); it.focus(); } else it.removeAttribute('data-highlighted'); }); this._idx = idx; }
        open() { if (!this._pn || !this._tr) return; this._pn.setAttribute('data-open', ''); this._tr.setAttribute('aria-expanded', 'true'); clampPos(this._pn, this._pn); if (this._items.length) this._hi(0); emit(this, { role: 'menu', open: true }); }
        close(rf) { if (!this._pn || !this._tr) return; this._pn.removeAttribute('data-open'); this._tr.setAttribute('aria-expanded', 'false'); this._items.forEach((it) => it.removeAttribute('data-highlighted')); if (rf) this._tr.focus(); emit(this, { role: 'menu', open: false }); }
        toggle() { if (this._pn?.hasAttribute('data-open')) this.close(true); else this.open(); }
      });
    }
    if (!customElements.get('kiku-accordion')) {
      customElements.define('kiku-accordion', class extends Base {
        constructor() { super(); this._trigs = []; this._hydrated = false; }
        connectedCallback() {
          this.setAttribute('data-kiku-primitive', 'accordion');
          this.setAttribute('data-role', 'accordion');
          this._wait(() => this._mount());
        }
        _mount() {
          if (this._mounted) return true;
          const trigs = Array.from(this.querySelectorAll('[data-slot="trigger"]')).filter((el) => el.closest('kiku-accordion') === this);
          if (!trigs.length) return false;
          this._mounted = true; this.dataset.kikuElMounted = '1';
          this._trigs = trigs;
          const panels = Array.from(this.querySelectorAll('[data-slot="panel"]')).filter((el) => el.closest('kiku-accordion') === this);
          const openAttr = this.getAttribute('open-index');
          const openIdx = openAttr !== null ? Number(openAttr) : -1;
          this._trigs.forEach((tr, idx) => {
            if (tr.tagName === 'BUTTON' && !tr.hasAttribute('type')) tr.setAttribute('type', 'button');
            const tid = eid(tr, 'kiku-acc-trig-' + idx);
            addCls(tr, ['k-accordion-trigger']);
            const p = panels[idx];
            const isOpen = this._hydrated && tr.hasAttribute('aria-expanded')
              ? tr.getAttribute('aria-expanded') === 'true'
              : (tr.getAttribute('aria-expanded') === 'true' || Boolean(p?.hasAttribute('data-open')) || idx === openIdx);
            tr.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
            if (p) {
              const pid = eid(p, 'kiku-acc-panel-' + idx);
              addCls(p, ['k-accordion-panel']);
              if (!tr.hasAttribute('aria-controls')) tr.setAttribute('aria-controls', pid);
              if (!p.hasAttribute('aria-labelledby')) p.setAttribute('aria-labelledby', tid);
              if (isOpen) { p.setAttribute('data-open', ''); p.removeAttribute('hidden'); } else { p.removeAttribute('data-open'); p.setAttribute('hidden', ''); }
            }
            this.on(tr, 'click', () => this.toggleItem(idx));
            this.on(tr, 'keydown', (e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); this._trigs[(idx + 1) % this._trigs.length]?.focus(); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); this._trigs[(idx - 1 + this._trigs.length) % this._trigs.length]?.focus(); }
              else if (e.key === 'Home') { e.preventDefault(); this._trigs[0]?.focus(); }
              else if (e.key === 'End') { e.preventDefault(); this._trigs[this._trigs.length - 1]?.focus(); }
            });
          });
          this._hydrated = true;
          return true;
        }
        toggleItem(idx) {
          const tr = this._trigs[idx];
          if (!tr) return;
          const next = tr.getAttribute('aria-expanded') !== 'true';
          tr.setAttribute('aria-expanded', next ? 'true' : 'false');
          const p = tr.getAttribute('aria-controls') ? document.getElementById(tr.getAttribute('aria-controls')) : null;
          if (p) { if (next) { p.setAttribute('data-open', ''); p.removeAttribute('hidden'); } else { p.removeAttribute('data-open'); p.setAttribute('hidden', ''); } }
          emit(this, { role: 'accordion', index: idx, open: next });
        }
      });
    }
    if (!customElements.get('kiku-toast')) {
      customElements.define('kiku-toast', class extends Base {
        constructor() { super(); this._it = null; }
        connectedCallback() {
          this.setAttribute('data-kiku-primitive', 'toast');
          this.setAttribute('data-role', 'toast');
          this._wait(() => this._mount());
        }
        _mount() {
          if (this._mounted) return true;
          const vp = this.querySelector('[data-slot="viewport"]');
          const it = this.querySelector('[data-slot="item"]');
          const cl = this.querySelector('[data-slot="close"]');
          if (vp) addCls(vp, ['k-toast-viewport', 'layer-toast']);
          if (!it) return false;
          this._mounted = true; this.dataset.kikuElMounted = '1';
          this._it = it;
          eid(it, 'kiku-toast-item');
          it.setAttribute('role', 'status');
          it.setAttribute('aria-live', 'polite');
          addCls(it, ['k-toast-item', 'motion-overlay']);
          if (this.hasAttribute('open') || it.hasAttribute('data-open')) this.open(); else it.setAttribute('hidden', '');
          if (cl) {
            if (!cl.hasAttribute('aria-label')) cl.setAttribute('aria-label', 'Dismiss notification');
            btnCls(cl, 'ghost');
            this.on(cl, 'click', () => this.close());
          }
          this.on(this, 'keydown', (e) => { if (e.key === 'Escape' && it.hasAttribute('data-open')) this.close(); });
          return true;
        }
        open() { if (this._it) { this._it.setAttribute('data-open', ''); this._it.removeAttribute('hidden'); emit(this, { role: 'toast', open: true }); } }
        close() { if (this._it) { this._it.removeAttribute('data-open'); this._it.setAttribute('hidden', ''); emit(this, { role: 'toast', open: false }); } }
      });
    }
    if (!customElements.get('kiku-switch')) {
      customElements.define('kiku-switch', class extends Base {
        constructor() { super(); this._ctrl = null; this._auto = null; }
        connectedCallback() {
          if (this._mounted) return;
          this.setAttribute('data-kiku-primitive', 'switch');
          this.setAttribute('data-role', 'switch');
          const findAuthor = () => Array.from(this.querySelectorAll('[data-slot="control"], [role="switch"]')).find((el) => el !== this._auto) || null;
          const mountCtrl = (allowSynth) => {
            let ctrl = findAuthor();
            if (!ctrl) {
              if (!allowSynth) return false;
              if (this._auto && this._auto.parentNode === this) {
                ctrl = this._auto;
              } else {
                ctrl = document.createElement('button');
                ctrl.setAttribute('type', 'button');
                ctrl.setAttribute('data-slot', 'control');
                const lbl = this.getAttribute('aria-label') ?? this.textContent.trim();
                if (lbl) ctrl.setAttribute('aria-label', lbl);
                this.textContent = '';
                this.appendChild(ctrl);
                this._auto = ctrl;
              }
            } else {
              if (this._auto && this._auto.parentNode === this) { this._auto.remove(); this._auto = null; }
              if (ctrl.tagName === 'BUTTON' && !ctrl.hasAttribute('type')) ctrl.setAttribute('type', 'button');
              if (!ctrl.hasAttribute('data-slot')) ctrl.setAttribute('data-slot', 'control');
              if (!ctrl.hasAttribute('aria-label') && this.hasAttribute('aria-label')) ctrl.setAttribute('aria-label', this.getAttribute('aria-label'));
            }
            if (!ctrl.querySelector('[data-slot="thumb"]')) {
              const th = document.createElement('span');
              th.setAttribute('data-slot', 'thumb');
              th.setAttribute('aria-hidden', 'true');
              addCls(th, ['k-switch-thumb']);
              ctrl.appendChild(th);
            }
            for (const f of this._offs) f();
            this._offs = [];
            this._mounted = true;
            this.dataset.kikuElMounted = '1';
            this._ctrl = ctrl;
            eid(ctrl, 'kiku-switch');
            ctrl.setAttribute('role', 'switch');
            addCls(ctrl, ['k-switch']);
            if (this.hasAttribute('disabled')) { ctrl.setAttribute('disabled', ''); ctrl.setAttribute('aria-disabled', 'true'); }
            this.setChecked(this.hasAttribute('checked') || ctrl.getAttribute('aria-checked') === 'true' || ctrl.hasAttribute('data-checked'), false);
            this.on(ctrl, 'click', () => this.toggle());
            if (ctrl.tagName !== 'BUTTON') {
              if (!ctrl.hasAttribute('tabindex')) ctrl.setAttribute('tabindex', '0');
              this.on(ctrl, 'keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); this.toggle(); } });
            }
            return true;
          };
          const loading = document.readyState === 'loading';
          if (!mountCtrl(!loading)) {
            this._wait(() => mountCtrl(false));
            if (loading) {
              const onReady = () => { if (this.isConnected && !this._mounted) { this._stopObs(); mountCtrl(true); } };
              document.addEventListener('DOMContentLoaded', onReady, { once: true });
              this._offs.push(() => document.removeEventListener('DOMContentLoaded', onReady));
            }
          } else if (this._auto && typeof MutationObserver === 'function') {
            const obs = new MutationObserver(() => {
              if (findAuthor()) { obs.disconnect(); this._obs = null; mountCtrl(false); }
            });
            this._obs = obs;
            obs.observe(this, { childList: true });
          }
        }
        setChecked(next, notify = true) {
          if (!this._ctrl) return;
          this._ctrl.setAttribute('aria-checked', next ? 'true' : 'false');
          if (next) { this._ctrl.setAttribute('data-checked', ''); this.setAttribute('checked', ''); }
          else { this._ctrl.removeAttribute('data-checked'); this.removeAttribute('checked'); }
          if (notify) emit(this, { role: 'switch', checked: next });
        }
        toggle() {
          if (!this._ctrl || this._ctrl.hasAttribute('disabled') || this._ctrl.getAttribute('aria-disabled') === 'true') return;
          this.setChecked(this._ctrl.getAttribute('aria-checked') !== 'true', true);
        }
      });
    }
    if (!customElements.get('kiku-tooltip')) {
      customElements.define('kiku-tooltip', class extends Base {
        constructor() { super(); this._anc = null; this._pn = null; }
        connectedCallback() {
          this.setAttribute('data-kiku-primitive', 'tooltip');
          this.setAttribute('data-role', 'tooltip');
          this._wait(() => this._mount());
        }
        _mount() {
          if (this._mounted) return true;
          const anc = this.querySelector('[data-slot="anchor"]');
          const pn = this.querySelector('[data-slot="panel"]');
          if (!anc || !pn) return false;
          this._mounted = true; this.dataset.kikuElMounted = '1';
          this._anc = anc; this._pn = pn;
          const pid = eid(pn, 'kiku-tooltip-panel');
          pn.setAttribute('role', 'tooltip');
          addCls(pn, ['k-tooltip-panel', 'layer-popover', 'motion-overlay']);
          if (!anc.hasAttribute('aria-describedby')) anc.setAttribute('aria-describedby', pid);
          if (anc.tagName === 'BUTTON') btnCls(anc, 'ghost');
          this.on(anc, 'mouseenter', () => this.open());
          this.on(anc, 'focus', () => this.open());
          this.on(anc, 'mouseleave', () => this.close());
          this.on(anc, 'blur', () => this.close());
          this.on(anc, 'keydown', (e) => { if (e.key === 'Escape') this.close(); });
          return true;
        }
        open() {
          if (!this._anc || !this._pn) return;
          const ar = this._anc.getBoundingClientRect();
          this._pn.setAttribute('data-open', '');
          const pr = this._pn.getBoundingClientRect();
          const left = Math.max(8, Math.min(ar.left, window.innerWidth - pr.width - 8));
          const top = ar.bottom + 8 + pr.height <= window.innerHeight - 8 ? ar.bottom + 8 : Math.max(8, ar.top - pr.height - 8);
          this._pn.style.left = Math.round(left) + 'px';
          this._pn.style.top = Math.round(top) + 'px';
          emit(this, { role: 'tooltip', open: true });
        }
        close() {
          if (!this._pn) return;
          this._pn.removeAttribute('data-open');
          clearPos(this._pn);
          emit(this, { role: 'tooltip', open: false });
        }
      });
    }
    if (!customElements.get('kiku-drawer')) {
      customElements.define('kiku-drawer', class extends Base {
        constructor() { super(); this._tr = null; this._bd = null; this._pn = null; }
        connectedCallback() {
          this.setAttribute('data-kiku-primitive', 'drawer');
          this.setAttribute('data-role', 'dialog');
          this._wait(() => this._mount());
        }
        _mount() {
          if (this._mounted) return true;
          const tr = this.querySelector('[data-slot="trigger"]');
          const bd = this.querySelector('[data-slot="backdrop"]');
          const pn = this.querySelector('[data-slot="panel"]');
          const tl = this.querySelector('[data-slot="title"]');
          const cl = this.querySelector('[data-slot="close"]');
          if (!tr || !pn) return false;
          this._mounted = true; this.dataset.kikuElMounted = '1';
          this._tr = tr; this._bd = bd; this._pn = pn;
          const pid = eid(pn, 'kiku-drawer-panel');
          tr.setAttribute('aria-haspopup', 'dialog');
          tr.setAttribute('aria-controls', pid);
          if (!tr.hasAttribute('aria-expanded')) tr.setAttribute('aria-expanded', 'false');
          btnCls(tr, 'primary');
          if (bd) addCls(bd, ['k-drawer-backdrop', 'layer-backdrop']);
          addCls(pn, ['k-drawer-panel', 'layer-modal', 'motion-overlay']);
          if (this.getAttribute('side') === 'left') pn.setAttribute('data-side', 'left');
          pn.setAttribute('role', 'dialog');
          pn.setAttribute('aria-modal', 'true');
          if (!pn.hasAttribute('tabindex')) pn.setAttribute('tabindex', '-1');
          if (tl && !pn.hasAttribute('aria-labelledby')) pn.setAttribute('aria-labelledby', eid(tl, 'kiku-drawer-title'));
          if (cl) {
            if (!cl.hasAttribute('aria-label')) cl.setAttribute('aria-label', 'Close drawer');
            btnCls(cl, 'ghost');
            this.on(cl, 'click', () => this.close());
          }
          if (bd) this.on(bd, 'click', () => this.close());
          this.on(tr, 'click', () => this.open());
          this.on(pn, 'keydown', (e) => {
            if (e.key === 'Escape') { e.stopPropagation(); this.close(); return; }
            if (e.key === 'Tab') {
              const items = visFocusables(pn);
              if (!items.length) { e.preventDefault(); pn.focus(); return; }
              const active = document.activeElement;
              if (e.shiftKey && (active === items[0] || active === pn || !pn.contains(active))) { e.preventDefault(); items[items.length - 1].focus(); }
              else if (!e.shiftKey && (active === items[items.length - 1] || !pn.contains(active))) { e.preventDefault(); items[0].focus(); }
            }
          });
          return true;
        }
        open() { if (!this._pn || !this._tr) return; if (this._bd) this._bd.setAttribute('data-open', ''); this._pn.setAttribute('data-open', ''); this._tr.setAttribute('aria-expanded', 'true'); (visFocusables(this._pn)[0] || this._pn).focus(); emit(this, { role: 'drawer', open: true }); }
        close() { if (!this._pn || !this._tr) return; if (this._bd) this._bd.removeAttribute('data-open'); this._pn.removeAttribute('data-open'); this._tr.setAttribute('aria-expanded', 'false'); this._tr.focus(); emit(this, { role: 'drawer', open: false }); }
        toggle() { if (this._pn?.hasAttribute('data-open')) this.close(); else this.open(); }
      });
    }
    if (!customElements.get('kiku-select')) {
      customElements.define('kiku-select', class extends Base {
        constructor() { super(); this._tr = null; this._pn = null; this._opts = []; this._idx = 0; }
        get value() { return this.getAttribute('data-value') ?? this.getAttribute('value') ?? ''; }
        set value(next) { this.selectValue(next, false); }
        connectedCallback() {
          this.setAttribute('data-kiku-primitive', 'select');
          this.setAttribute('data-role', 'select');
          this._wait(() => this._mount());
        }
        _mount() {
          if (this._mounted) return true;
          const tr = this.querySelector('[data-slot="trigger"]');
          const pn = this.querySelector('[data-slot="panel"]');
          if (!tr || !pn) return false;
          this._mounted = true; this.dataset.kikuElMounted = '1';
          this._tr = tr; this._pn = pn;
          const pid = eid(pn, 'kiku-select-panel');
          tr.setAttribute('aria-haspopup', 'listbox');
          tr.setAttribute('aria-controls', pid);
          if (!tr.hasAttribute('aria-expanded')) tr.setAttribute('aria-expanded', 'false');
          btnCls(tr, 'ghost');
          pn.setAttribute('role', 'listbox');
          addCls(pn, ['k-select-panel', 'layer-popover', 'motion-snap']);
          this._opts = Array.from(pn.querySelectorAll('[role="option"], [data-slot="item"]'));
          this._opts.forEach((o, i) => {
            if (o.tagName === 'BUTTON' && !o.hasAttribute('type')) o.setAttribute('type', 'button');
            o.setAttribute('role', 'option');
            if (!o.hasAttribute('data-slot')) o.setAttribute('data-slot', 'item');
            addCls(o, ['k-select-option']);
            if (!o.hasAttribute('data-value')) o.setAttribute('data-value', (o.textContent || '').trim());
            this.on(o, 'click', () => this.selectIndex(i, true));
          });
          const iv = this.getAttribute('value');
          if (iv) this.selectValue(iv, false);
          else {
            const pre = this._opts.findIndex((o) => o.getAttribute('aria-selected') === 'true' || o.hasAttribute('data-selected'));
            if (pre >= 0) this.selectIndex(pre, false);
          }
          this.on(tr, 'click', () => this.toggle());
          this.on(pn, 'keydown', (e) => {
            if (e.key === 'Escape') { e.stopPropagation(); this.close(true); }
            else if (e.key === 'ArrowDown' && this._opts.length) { e.preventDefault(); this.hi((this._idx + 1) % this._opts.length); }
            else if (e.key === 'ArrowUp' && this._opts.length) { e.preventDefault(); this.hi((this._idx - 1 + this._opts.length) % this._opts.length); }
            else if (e.key === 'Home' && this._opts.length) { e.preventDefault(); this.hi(0); }
            else if (e.key === 'End' && this._opts.length) { e.preventDefault(); this.hi(this._opts.length - 1); }
            else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.selectIndex(this._idx, true); }
          });
          this.on(document, 'click', (e) => { if (pn.hasAttribute('data-open') && !this.contains(e.target)) this.close(false); });
          return true;
        }
        hi(i) {
          this._idx = i;
          this._opts.forEach((o, j) => { if (j === i) o.setAttribute('data-highlighted', ''); else o.removeAttribute('data-highlighted'); });
          if (this._opts[i]) this._opts[i].focus();
        }
        selectValue(val, notify = true) {
          const i = this._opts.findIndex((o) => o.getAttribute('data-value') === val);
          if (i >= 0) this.selectIndex(i, notify);
        }
        selectIndex(idx, notify) {
          const ch = this._opts[idx];
          if (!ch || !this._tr) return;
          const val = ch.getAttribute('data-value') ?? (ch.textContent || '').trim();
          const lbl = (ch.textContent || '').trim();
          this._idx = idx;
          this._opts.forEach((o, i) => {
            const act = i === idx;
            o.setAttribute('aria-selected', act ? 'true' : 'false');
            if (act) o.setAttribute('data-selected', ''); else o.removeAttribute('data-selected');
          });
          const vs = this._tr.querySelector('[data-slot="value"]');
          if (vs) vs.textContent = lbl;
          else if (!this._tr.children.length) this._tr.textContent = lbl;
          this.setAttribute('data-value', val);
          this.setAttribute('value', val);
          if (notify) {
            this.close(true);
            emit(this, { role: 'select', value: val });
            this.dispatchEvent(new Event('change', { bubbles: true }));
          }
        }
        open() {
          if (!this._pn || !this._tr) return;
          const tr = this._tr.getBoundingClientRect();
          this._pn.setAttribute('data-open', '');
          const pr = this._pn.getBoundingClientRect();
          const left = Math.max(8, Math.min(tr.left, window.innerWidth - pr.width - 8));
          const top = tr.bottom + 4 + pr.height <= window.innerHeight - 8 ? tr.bottom + 4 : Math.max(8, tr.top - pr.height - 4);
          this._pn.style.left = Math.round(left) + 'px';
          this._pn.style.top = Math.round(top) + 'px';
          this._tr.setAttribute('aria-expanded', 'true');
          this._tr.setAttribute('data-popup-open', '');
          if (this._opts.length) {
            const sel = this._opts.findIndex((o) => o.getAttribute('aria-selected') === 'true');
            this.hi(sel >= 0 ? sel : 0);
          }
          emit(this, { role: 'select', open: true });
        }
        close(rf) {
          if (!this._pn || !this._tr) return;
          this._pn.removeAttribute('data-open');
          clearPos(this._pn);
          this._opts.forEach((o) => o.removeAttribute('data-highlighted'));
          this._tr.setAttribute('aria-expanded', 'false');
          this._tr.removeAttribute('data-popup-open');
          if (rf) this._tr.focus();
          emit(this, { role: 'select', open: false });
        }
        toggle() { if (this._pn?.hasAttribute('data-open')) this.close(false); else this.open(); }
      });
    }

    if (!customElements.get('kiku-combobox')) {
      customElements.define('kiku-combobox', class extends Base {
        constructor() { super(); this._inp = null; this._pn = null; this._em = null; this._opts = []; this._idx = -1; this._hydrated = false; }
        connectedCallback() {
          this.setAttribute('data-kiku-primitive', 'combobox');
          this.setAttribute('data-role', 'combobox');
          this._wait(() => this._mount());
        }
        _mount() {
          if (this._mounted) return true;
          const inp = this.querySelector('[data-slot="input"]') || this.querySelector('input');
          const pn = this.querySelector('[data-slot="panel"]');
          if (!inp || !pn) return false;
          this._mounted = true; this.dataset.kikuElMounted = '1'; this._inp = inp; this._pn = pn;
          this._em = pn.querySelector('[data-slot="empty"]');
          this._opts = Array.from(pn.querySelectorAll('[data-slot="option"], [data-slot="item"], [role="option"]'));
          const pid = eid(pn, 'kiku-combobox-panel');
          inp.setAttribute('role', 'combobox');
          inp.setAttribute('aria-autocomplete', 'list');
          inp.setAttribute('aria-haspopup', 'listbox');
          inp.setAttribute('aria-expanded', pn.hasAttribute('data-open') ? 'true' : 'false');
          inp.setAttribute('aria-controls', pid);
          addCls(inp, ['k-combobox-input']);
          pn.setAttribute('role', 'listbox');
          addCls(pn, ['k-combobox-panel', 'layer-popover', 'motion-snap']);
          if (this._em && !this._hydrated) { addCls(this._em, ['k-combobox-empty']); this._em.setAttribute('hidden', ''); }
          const initV = this.getAttribute('value');
          this._opts.forEach((o, i) => {
            eid(o, pid + '-opt-' + i);
            if (o.tagName === 'BUTTON' && !o.hasAttribute('type')) o.setAttribute('type', 'button');
            o.setAttribute('role', 'option'); o.setAttribute('data-slot', 'option');
            addCls(o, ['k-combobox-option']);
            if (!this._hydrated) {
              const ov = o.getAttribute('data-value') ?? (o.textContent || '').trim();
              const act = initV !== null ? ov === initV : o.getAttribute('aria-selected') === 'true';
              o.setAttribute('aria-selected', act ? 'true' : 'false');
              if (act) { o.setAttribute('data-selected', ''); inp.value = (o.textContent || '').trim(); }
            }
            this.on(o, 'click', () => this.choose(o, true));
          });
          this.on(inp, 'click', () => this.open());
          this.on(inp, 'input', () => { this.filter(inp.value); this.open(); });
          this.on(inp, 'keydown', (e) => {
            const vis = this.vis();
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              if (!pn.hasAttribute('data-open')) this.open();
              else if (vis.length) this.hi((this._idx + 1) % vis.length);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              if (!pn.hasAttribute('data-open')) this.open();
              else if (vis.length) this.hi((this._idx - 1 + vis.length) % vis.length);
            } else if (e.key === 'Enter' && pn.hasAttribute('data-open') && this._idx >= 0 && vis[this._idx]) {
              e.preventDefault(); this.choose(vis[this._idx], true);
            } else if (e.key === 'Escape' && pn.hasAttribute('data-open')) {
              e.preventDefault(); e.stopPropagation(); this.close(true);
            }
          });
          this.on(document, 'click', (e) => { if (pn.hasAttribute('data-open') && !this.contains(e.target)) this.close(false); });
          if (!this._hydrated && this.hasAttribute('open')) this.open();
          this._hydrated = true;
          return true;
        }
        vis() { return this._opts.filter((o) => !o.hasAttribute('hidden')); }
        hi(i) {
          const vis = this.vis();
          this._opts.forEach((o) => o.removeAttribute('data-highlighted'));
          if (!vis.length || i < 0 || i >= vis.length) { this._idx = -1; this._inp?.removeAttribute('aria-activedescendant'); return; }
          this._idx = i; vis[i].setAttribute('data-highlighted', '');
          if (vis[i].id) this._inp?.setAttribute('aria-activedescendant', vis[i].id);
        }
        filter(q) {
          const n = (q || '').trim().toLowerCase(); let shown = 0;
          this._opts.forEach((o) => {
            const hay = ((o.textContent || '') + ' ' + (o.getAttribute('data-value') || '')).toLowerCase();
            if (!n || hay.includes(n)) { o.removeAttribute('hidden'); shown++; } else o.setAttribute('hidden', '');
          });
          if (this._em) { if (shown === 0) this._em.removeAttribute('hidden'); else this._em.setAttribute('hidden', ''); }
          this.hi(shown > 0 ? 0 : -1);
        }
        choose(opt, notify) {
          if (!this._inp) return;
          const val = opt.getAttribute('data-value') ?? (opt.textContent || '').trim();
          const lbl = (opt.textContent || '').trim();
          this._opts.forEach((o) => {
            const act = o === opt;
            o.setAttribute('aria-selected', act ? 'true' : 'false');
            if (act) o.setAttribute('data-selected', ''); else o.removeAttribute('data-selected');
          });
          this._inp.value = lbl;
          this.setAttribute('value', val); this.setAttribute('data-value', val);
          this.filter('');
          if (notify) {
            this.close(true);
            emit(this, { role: 'combobox', value: val });
            this.dispatchEvent(new Event('change', { bubbles: true }));
          }
        }
        open() {
          if (!this._pn || !this._inp) return;
          const ir = this._inp.getBoundingClientRect();
          this._pn.setAttribute('data-open', '');
          const pr = this._pn.getBoundingClientRect();
          const left = Math.max(8, Math.min(ir.left, window.innerWidth - pr.width - 8));
          const top = ir.bottom + 4 + pr.height <= window.innerHeight - 8 ? ir.bottom + 4 : Math.max(8, ir.top - pr.height - 4);
          this._pn.style.left = Math.round(left) + 'px';
          this._pn.style.top = Math.round(top) + 'px';
          this._inp.setAttribute('aria-expanded', 'true');
          const vis = this.vis();
          if (vis.length && this._idx < 0) this.hi(0);
          emit(this, { role: 'combobox', open: true });
        }
        close(rf) {
          if (!this._pn || !this._inp) return;
          this._pn.removeAttribute('data-open');
          clearPos(this._pn);
          this._opts.forEach((o) => o.removeAttribute('data-highlighted'));
          this._inp.setAttribute('aria-expanded', 'false');
          this._inp.removeAttribute('aria-activedescendant');
          this._idx = -1;
          if (rf) this._inp.focus();
          emit(this, { role: 'combobox', open: false });
        }
      });
    }

    if (!customElements.get('kiku-alert-dialog')) {
      customElements.define('kiku-alert-dialog', class extends Base {
        constructor() { super(); this._tr = null; this._pn = null; this._bd = null; this._cn = null; this._hydrated = false; }
        connectedCallback() {
          this.setAttribute('data-kiku-primitive', 'alert-dialog');
          this.setAttribute('data-role', 'dialog');
          this._wait(() => this._mount());
        }
        _mount() {
          if (this._mounted) return true;
          const tr = this.querySelector('[data-slot="trigger"]');
          const pn = this.querySelector('[data-slot="panel"]');
          if (!tr || !pn) return false;
          this._mounted = true; this.dataset.kikuElMounted = '1'; this._tr = tr; this._pn = pn;
          this._bd = this.querySelector('[data-slot="backdrop"]');
          this._cn = this.querySelector('[data-slot="cancel"]') || this.querySelector('[data-slot="close"]');
          const cf = this.querySelector('[data-slot="confirm"]');
          const ti = this.querySelector('[data-slot="title"]');
          const ds = this.querySelector('[data-slot="description"]');
          const pid = eid(pn, 'kiku-alert-dialog-panel');
          btnCls(tr, 'primary');
          tr.setAttribute('aria-haspopup', 'dialog');
          tr.setAttribute('aria-expanded', pn.hasAttribute('data-open') ? 'true' : 'false');
          tr.setAttribute('aria-controls', pid);
          pn.setAttribute('role', 'alertdialog'); pn.setAttribute('aria-modal', 'true');
          if (!pn.hasAttribute('tabindex')) pn.setAttribute('tabindex', '-1');
          if (ti) pn.setAttribute('aria-labelledby', eid(ti, 'kiku-alert-dialog-title'));
          if (ds) pn.setAttribute('aria-describedby', eid(ds, 'kiku-alert-dialog-desc'));
          addCls(pn, ['k-alert-dialog-panel', 'layer-modal', 'motion-overlay']);
          if (this._bd) {
            addCls(this._bd, ['k-alert-dialog-backdrop', 'layer-backdrop']);
            this.on(this._bd, 'click', () => (this._cn || pn).focus());
          }
          if (this._cn) { btnCls(this._cn, 'ghost'); this.on(this._cn, 'click', () => this.close(false)); }
          if (cf) { btnCls(cf, 'primary'); this.on(cf, 'click', () => this.close(true)); }
          this.on(tr, 'click', () => this.open());
          this.on(document, 'keydown', (e) => { if (e.key === 'Escape' && pn.hasAttribute('data-open')) { e.stopPropagation(); this.close(false); } });
          this.on(pn, 'keydown', (e) => {
            if (e.key === 'Escape') { e.stopPropagation(); this.close(false); return; }
            if (e.key === 'Tab') {
              const items = visFocusables(pn);
              if (!items.length) { e.preventDefault(); pn.focus(); return; }
              const f = items[0], l = items[items.length - 1];
              const active = document.activeElement;
              if (e.shiftKey && (active === f || active === pn || !pn.contains(active))) { e.preventDefault(); l.focus(); }
              else if (!e.shiftKey && (active === l || !pn.contains(active))) { e.preventDefault(); f.focus(); }
            }
          });
          if (!this._hydrated && this.hasAttribute('open')) this.open();
          this._hydrated = true;
          return true;
        }
        open() {
          if (!this._pn || !this._tr) return;
          if (this._bd) this._bd.setAttribute('data-open', '');
          this._pn.setAttribute('data-open', '');
          this._tr.setAttribute('aria-expanded', 'true');
          (this._cn || visFocusables(this._pn)[0] || this._pn).focus();
          emit(this, { role: 'alert-dialog', open: true });
        }
        close(confirmed = false) {
          if (!this._pn || !this._tr) return;
          if (this._bd) this._bd.removeAttribute('data-open');
          this._pn.removeAttribute('data-open');
          this._tr.setAttribute('aria-expanded', 'false');
          this._tr.focus();
          if (confirmed) this.dispatchEvent(new CustomEvent('kiku:confirm', { bubbles: true, detail: { confirmed: true } }));
          emit(this, { role: 'alert-dialog', open: false, confirmed });
        }
      });
    }
  }

  window.__kikuDefineElements = defineAll;
  defineAll();
})();
`;
