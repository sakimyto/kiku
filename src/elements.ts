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

/**
 * Defines every tag in `tags` that `reg` does not have yet. `defineKikuElements()` calls it with `path` "module", and
 * `scripts/gen-elements-script.ts` copies its text into `KIKU_ELEMENTS_RUNTIME_SCRIPT`, which calls it with "script".
 * The body must not read any binding from module scope. `ids` is the generated-id counter, shared by every call on one
 * path.
 */
function kikuElementsBootstrap(
  HostBase: typeof HTMLElement,
  reg: CustomElementRegistry,
  tags: readonly KikuElementTag[],
  path: "module" | "script",
  ids: { n: number }
): DefineKikuElementsResult {
  // The two paths used to be separate implementations (up to d0333f1) that disagreed in the places below. Each switch keeps
  // the old behavior of the path it names. Whether the paths should agree is an open decision, so none picks a winner.
  const onModule = path === "module";
  /** Mount: the module path skips only when `data-kiku-el-mounted` is exactly "1"; the script path on any non-empty value. */
  const mountedOnlyIfOne = onModule;
  /** Dialog: the module path gives the title an id even when the panel already has `aria-labelledby`; the script path does not. */
  const dialogTitleIdAlways = onModule;
  /** Tabs: the module path takes the first `[data-slot=list]`, else the first `[role=tablist]`; the script path the first of either. */
  const tabsListSlotFirst = onModule;
  /** Tabs: the module path reads `default-index="Infinity"` as 0; the script path clamps it to the last tab. */
  const tabsInfiniteDefaultIsFirst = onModule;
  /** Menu: the module path moves the highlight with Home and End; the script path ignores both keys. */
  const menuHomeEnd = onModule;
  /** Switch: with `aria-label=""`, the module path leaves the control it builds unlabeled; the script path uses the text. */
  const switchKeepsEmptyLabel = onModule;
  /** Select: `data-value=""` is a value on the module path (option, attributes, event, `value` getter); the script path uses the label. */
  const selectKeepsEmptyValue = onModule;
  /** Combobox: `data-value=""` is a value on the module path (initial `value` match, chosen value); the script path uses the label. */
  const comboboxKeepsEmptyValue = onModule;
  /** Combobox: ArrowUp with no visible option calls `preventDefault` on the module path only. */
  const comboboxArrowUpAlwaysPrevents = onModule;
  /** `keepEmpty` reads an empty attribute as set (`??`); otherwise an empty attribute falls back (`||`). */
  const orElse = (keepEmpty: boolean, v: string | null, fallback: string): string => (keepEmpty ? v ?? fallback : v || fallback);

  const FOCUSABLE_SELECTOR =
    'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  function ensureId(el: Element, prefix: string): string {
    if (!el.id) {
      ids.n++;
      el.id = `${prefix}-${ids.n}`;
    }
    return el.id;
  }

  function addMissingClasses(el: Element, classes: readonly string[]): void {
    for (const cls of classes) {
      if (!el.classList.contains(cls)) el.classList.add(cls);
    }
  }

  function ensureButtonRoleDefaults(el: Element, variant: "primary" | "ghost"): void {
    if (el.tagName === "BUTTON" && !el.hasAttribute("type")) {
      el.setAttribute("type", "button");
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

  function trapTab(e: KeyboardEvent, panel: HTMLElement): void {
    const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
    if (items.length === 0) {
      e.preventDefault();
      panel.focus();
      return;
    }
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  /** Marks `el` mounted and sets its primitive and role; false when it was mounted already. */
  function mount(el: HTMLElement, kind: string, role = kind): boolean {
    if (mountedOnlyIfOne ? el.dataset.kikuElMounted === "1" : el.dataset.kikuElMounted) return false;
    el.dataset.kikuElMounted = "1";
    el.setAttribute("data-kiku-primitive", kind);
    el.setAttribute("data-role", role);
    return true;
  }

  abstract class KikuElementBase extends HostBase {
    protected declare cleanups: (() => void)[];

    constructor() {
      super();
      this.cleanups = [];
    }

    protected listen(
      target: EventTarget,
      event: string,
      handler: EventListenerOrEventListenerObject
    ): void {
      target.addEventListener(event, handler);
      this.cleanups.push(() => target.removeEventListener(event, handler));
    }

    disconnectedCallback(): void {
      for (const fn of this.cleanups) fn();
      this.cleanups = [];
      delete this.dataset.kikuElMounted;
    }
  }

  class KikuDialogElement extends KikuElementBase {
    private declare triggerEl: HTMLElement | null;
    private declare backdropEl: HTMLElement | null;
    private declare panelEl: HTMLElement | null;

    constructor() {
      super();
      this.triggerEl = null;
      this.backdropEl = null;
      this.panelEl = null;
    }

    connectedCallback(): void {
      if (!mount(this, "dialog")) return;

      const trigger = this.querySelector<HTMLElement>('[data-slot="trigger"]');
      const backdrop = this.querySelector<HTMLElement>('[data-slot="backdrop"]');
      const pn = this.querySelector<HTMLElement>('[data-slot="panel"]');
      const title = this.querySelector<HTMLElement>('[data-slot="title"]');
      const closeBtn = this.querySelector<HTMLElement>('[data-slot="close"]');
      if (!trigger || !pn) return;

      this.triggerEl = trigger;
      this.backdropEl = backdrop;
      this.panelEl = pn;

      const panelId = ensureId(pn, "kiku-dlg-panel");
      trigger.setAttribute("aria-haspopup", "dialog");
      trigger.setAttribute("aria-controls", panelId);
      if (!trigger.hasAttribute("aria-expanded")) trigger.setAttribute("aria-expanded", "false");
      ensureButtonRoleDefaults(trigger, "primary");

      if (backdrop) addMissingClasses(backdrop, ["k-dialog-backdrop", "layer-backdrop"]);
      addMissingClasses(pn, ["k-dialog-panel", "layer-modal", "motion-overlay"]);
      pn.setAttribute("role", "dialog");
      pn.setAttribute("aria-modal", "true");
      if (!pn.hasAttribute("tabindex")) pn.setAttribute("tabindex", "-1");
      if (title && (dialogTitleIdAlways || !pn.hasAttribute("aria-labelledby"))) {
        const titleId = ensureId(title, "kiku-dlg-title");
        if (!pn.hasAttribute("aria-labelledby")) pn.setAttribute("aria-labelledby", titleId);
      }
      if (closeBtn) {
        if (!closeBtn.hasAttribute("aria-label")) closeBtn.setAttribute("aria-label", "Close dialog");
        ensureButtonRoleDefaults(closeBtn, "ghost");
        this.listen(closeBtn, "click", () => this.close());
      }
      if (backdrop) this.listen(backdrop, "click", () => this.close());

      this.listen(trigger, "click", () => this.open());
      this.listen(pn, "keydown", (rawEvent) => {
        const e = rawEvent as KeyboardEvent;
        if (e.key === "Escape") {
          e.stopPropagation();
          this.close();
        } else if (e.key === "Tab") trapTab(e, pn);
      });
    }

    open(): void {
      if (!this.panelEl || !this.triggerEl) return;
      this.backdropEl?.setAttribute("data-open", "");
      this.panelEl.setAttribute("data-open", "");
      this.triggerEl.setAttribute("aria-expanded", "true");
      const first = this.panelEl.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ?? this.panelEl;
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
    private declare triggerEl: HTMLElement | null;
    private declare positionerEl: HTMLElement | null;
    private declare panelEl: HTMLElement | null;

    constructor() {
      super();
      this.triggerEl = null;
      this.positionerEl = null;
      this.panelEl = null;
    }

    connectedCallback(): void {
      if (!mount(this, "popover")) return;

      const trigger = this.querySelector<HTMLElement>('[data-slot="trigger"]');
      const positioner = this.querySelector<HTMLElement>('[data-slot="positioner"]');
      const panel = this.querySelector<HTMLElement>('[data-slot="panel"]');
      if (!trigger || !panel) return;

      this.triggerEl = trigger;
      this.positionerEl = positioner ?? panel;
      this.panelEl = panel;

      const panelId = ensureId(panel, "kiku-pop-panel");
      trigger.setAttribute("aria-haspopup", "true");
      trigger.setAttribute("aria-controls", panelId);
      if (!trigger.hasAttribute("aria-expanded")) trigger.setAttribute("aria-expanded", "false");
      ensureButtonRoleDefaults(trigger, "ghost");

      addMissingClasses(this.positionerEl, ["k-popover-positioner", "layer-popover"]);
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
    private declare tabs: HTMLElement[];

    constructor() {
      super();
      this.tabs = [];
    }

    connectedCallback(): void {
      if (!mount(this, "tabs")) return;

      const list = tabsListSlotFirst
        ? this.querySelector<HTMLElement>('[data-slot="list"]') ?? this.querySelector<HTMLElement>('[role="tablist"]')
        : this.querySelector<HTMLElement>('[data-slot="list"], [role="tablist"]');
      if (!list) return;
      list.setAttribute("role", "tablist");
      addMissingClasses(list, ["k-tablist"]);

      this.tabs = Array.from(list.querySelectorAll<HTMLElement>('[data-slot="tab"], [role="tab"]'));
      const panels = Array.from(
        this.querySelectorAll<HTMLElement>('[data-slot="panel"], [role="tabpanel"]')
      );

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
      const defaultIdx = Number(this.getAttribute("default-index") || "0") || 0;
      const fromAttr = tabsInfiniteDefaultIsFirst && !Number.isFinite(defaultIdx) ? 0 : Math.max(0, defaultIdx);
      const initialIdx = explicitSelected >= 0 ? explicitSelected : fromAttr;
      if (this.tabs.length > 0) this.selectTab(Math.min(initialIdx, this.tabs.length - 1), false);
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
    private declare triggerEl: HTMLElement | null;
    private declare panelEl: HTMLElement | null;
    private declare items: HTMLElement[];
    private declare activeIdx: number;

    constructor() {
      super();
      this.triggerEl = null;
      this.panelEl = null;
      this.items = [];
      this.activeIdx = 0;
    }

    connectedCallback(): void {
      if (!mount(this, "menu")) return;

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
        } else if (menuHomeEnd && e.key === "Home" && this.items.length > 0) {
          e.preventDefault();
          this.highlight(0);
        } else if (menuHomeEnd && e.key === "End" && this.items.length > 0) {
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
    private declare triggers: HTMLElement[];

    constructor() {
      super();
      this.triggers = [];
    }

    connectedCallback(): void {
      if (!mount(this, "accordion")) return;

      this.triggers = Array.from(this.querySelectorAll<HTMLElement>('[data-slot="trigger"]'));
      const panels = Array.from(this.querySelectorAll<HTMLElement>('[data-slot="panel"]'));
      const openIdxAttr = this.getAttribute("open-index");
      const openIdx = openIdxAttr !== null ? Number(openIdxAttr) : -1;

      this.triggers.forEach((tr, idx) => {
        if (tr.tagName === "BUTTON" && !tr.hasAttribute("type")) tr.setAttribute("type", "button");
        const trigId = ensureId(tr, `kiku-acc-trig-${idx}`);
        addMissingClasses(tr, ["k-accordion-trigger"]);

        const panel = panels[idx];
        const initiallyOpen =
          tr.getAttribute("aria-expanded") === "true" ||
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
    private declare itemEl: HTMLElement | null;

    constructor() {
      super();
      this.itemEl = null;
    }

    connectedCallback(): void {
      if (!mount(this, "toast")) return;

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
    private declare controlEl: HTMLElement | null;

    constructor() {
      super();
      this.controlEl = null;
    }

    connectedCallback(): void {
      if (!mount(this, "switch")) return;

      let control = this.querySelector<HTMLElement>('[data-slot="control"], [role="switch"]');
      if (!control) {
        control = document.createElement("button");
        control.setAttribute("type", "button");
        control.setAttribute("data-slot", "control");
        const label = orElse(switchKeepsEmptyLabel, this.getAttribute("aria-label"), (this.textContent ?? "").trim());
        if (label) control.setAttribute("aria-label", label);
        this.textContent = "";
        this.appendChild(control);
      } else {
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
    private declare anchorEl: HTMLElement | null;
    private declare panelEl: HTMLElement | null;

    constructor() {
      super();
      this.anchorEl = null;
      this.panelEl = null;
    }

    connectedCallback(): void {
      if (!mount(this, "tooltip")) return;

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
      emitChange(this, { role: "tooltip", open: false });
    }
  }

  class KikuDrawerElement extends KikuElementBase {
    private declare triggerEl: HTMLElement | null;
    private declare backdropEl: HTMLElement | null;
    private declare panelEl: HTMLElement | null;

    constructor() {
      super();
      this.triggerEl = null;
      this.backdropEl = null;
      this.panelEl = null;
    }

    connectedCallback(): void {
      if (!mount(this, "drawer", "dialog")) return;

      const trigger = this.querySelector<HTMLElement>('[data-slot="trigger"]');
      const backdrop = this.querySelector<HTMLElement>('[data-slot="backdrop"]');
      const pn = this.querySelector<HTMLElement>('[data-slot="panel"]');
      const title = this.querySelector<HTMLElement>('[data-slot="title"]');
      const closeBtn = this.querySelector<HTMLElement>('[data-slot="close"]');
      if (!trigger || !pn) return;

      this.triggerEl = trigger;
      this.backdropEl = backdrop;
      this.panelEl = pn;
      const panelId = ensureId(pn, "kiku-drawer-panel");
      trigger.setAttribute("aria-haspopup", "dialog");
      trigger.setAttribute("aria-controls", panelId);
      if (!trigger.hasAttribute("aria-expanded")) trigger.setAttribute("aria-expanded", "false");
      ensureButtonRoleDefaults(trigger, "primary");

      if (backdrop) addMissingClasses(backdrop, ["k-drawer-backdrop", "layer-backdrop"]);
      addMissingClasses(pn, ["k-drawer-panel", "layer-modal", "motion-overlay"]);
      if (this.getAttribute("side") === "left") pn.setAttribute("data-side", "left");
      pn.setAttribute("role", "dialog");
      pn.setAttribute("aria-modal", "true");
      if (!pn.hasAttribute("tabindex")) pn.setAttribute("tabindex", "-1");
      if (title && !pn.hasAttribute("aria-labelledby")) {
        pn.setAttribute("aria-labelledby", ensureId(title, "kiku-drawer-title"));
      }
      if (closeBtn) {
        if (!closeBtn.hasAttribute("aria-label")) closeBtn.setAttribute("aria-label", "Close drawer");
        ensureButtonRoleDefaults(closeBtn, "ghost");
        this.listen(closeBtn, "click", () => this.close());
      }
      if (backdrop) this.listen(backdrop, "click", () => this.close());
      this.listen(trigger, "click", () => this.open());
      this.listen(pn, "keydown", (rawEvent) => {
        const e = rawEvent as KeyboardEvent;
        if (e.key === "Escape") {
          e.stopPropagation();
          this.close();
        } else if (e.key === "Tab") trapTab(e, pn);
      });
    }

    open(): void {
      if (!this.panelEl || !this.triggerEl) return;
      this.backdropEl?.setAttribute("data-open", "");
      this.panelEl.setAttribute("data-open", "");
      this.triggerEl.setAttribute("aria-expanded", "true");
      const first = this.panelEl.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ?? this.panelEl;
      first.focus();
      emitChange(this, { role: "drawer", open: true });
    }

    close(): void {
      if (!this.panelEl || !this.triggerEl) return;
      this.backdropEl?.removeAttribute("data-open");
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
    private declare triggerEl: HTMLElement | null;
    private declare panelEl: HTMLElement | null;
    private declare optionEls: HTMLElement[];
    private declare highlightedIdx: number;

    constructor() {
      super();
      this.triggerEl = null;
      this.panelEl = null;
      this.optionEls = [];
      this.highlightedIdx = 0;
    }

    get value(): string {
      return orElse(selectKeepsEmptyValue, this.getAttribute("data-value"), orElse(selectKeepsEmptyValue, this.getAttribute("value"), ""));
    }

    set value(next: string) {
      this.selectValue(next, false);
    }

    connectedCallback(): void {
      if (!mount(this, "select")) return;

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
      const val = orElse(selectKeepsEmptyValue, chosen.getAttribute("data-value"), (chosen.textContent ?? "").trim());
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

  class KikuComboboxElement extends HostBase {
    private declare mounted: boolean;
    private declare inputEl: HTMLInputElement | null;
    private declare panelEl: HTMLElement | null;
    private declare optionEls: HTMLElement[];
    private declare emptyEl: HTMLElement | null;
    private declare activeIdx: number;
    private declare onDocClick: ((e: MouseEvent) => void) | undefined;

    constructor() {
      super();
      this.mounted = false;
      this.inputEl = null;
      this.panelEl = null;
      this.optionEls = [];
      this.emptyEl = null;
      this.activeIdx = -1;
      this.onDocClick = undefined;
    }

    connectedCallback(): void {
      if (this.mounted) return;
      const input = (this.querySelector('[data-slot="input"]') ?? this.querySelector("input")) as HTMLInputElement | null;
      const panel = this.querySelector('[data-slot="panel"]') as HTMLElement | null;
      if (!input || !panel) return;
      this.mounted = true;
      this.inputEl = input;
      this.panelEl = panel;
      this.emptyEl = panel.querySelector('[data-slot="empty"]') as HTMLElement | null;
      this.optionEls = Array.from(
        panel.querySelectorAll('[data-slot="option"], [data-slot="item"], [role="option"]')
      ) as HTMLElement[];

      const panelId = ensureId(panel, "kiku-combobox-panel");
      this.setAttribute("data-role", "combobox");
      input.setAttribute("role", "combobox");
      input.setAttribute("aria-autocomplete", "list");
      input.setAttribute("aria-haspopup", "listbox");
      input.setAttribute("aria-expanded", "false");
      input.setAttribute("aria-controls", panelId);
      addMissingClasses(input, ["k-combobox-input"]);

      panel.setAttribute("role", "listbox");
      addMissingClasses(panel, ["k-combobox-panel", "layer-popover", "motion-snap"]);
      if (this.emptyEl) {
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
        const optVal = orElse(comboboxKeepsEmptyValue, opt.getAttribute("data-value"), (opt.textContent ?? "").trim());
        const isSel = initialVal !== null ? optVal === initialVal : opt.getAttribute("aria-selected") === "true";
        opt.setAttribute("aria-selected", isSel ? "true" : "false");
        if (isSel) {
          opt.setAttribute("data-selected", "");
          input.value = (opt.textContent ?? "").trim();
        }
        opt.addEventListener("click", () => this.chooseOption(opt, true));
      });

      input.addEventListener("click", () => this.open());
      input.addEventListener("input", () => {
        this.filterOptions(input.value);
        this.open();
      });
      input.addEventListener("keydown", (e: KeyboardEvent) => {
        const vis = this.visibleOptions();
        if (e.key === "ArrowDown") {
          e.preventDefault();
          if (!panel.hasAttribute("data-open")) this.open();
          else if (vis.length > 0) this.highlight((this.activeIdx + 1) % vis.length);
        } else if (e.key === "ArrowUp" && (comboboxArrowUpAlwaysPrevents || vis.length > 0)) {
          e.preventDefault();
          if (vis.length > 0) this.highlight((this.activeIdx - 1 + vis.length) % vis.length);
        } else if (e.key === "Enter" && panel.hasAttribute("data-open") && this.activeIdx >= 0 && vis[this.activeIdx]) {
          e.preventDefault();
          this.chooseOption(vis[this.activeIdx]!, true);
        } else if (e.key === "Escape" && panel.hasAttribute("data-open")) {
          e.preventDefault();
          e.stopPropagation();
          this.close(true);
        }
      });

      this.onDocClick = (e: MouseEvent) => {
        if (panel.hasAttribute("data-open") && !this.contains(e.target as Node)) {
          this.close(false);
        }
      };
      document.addEventListener("click", this.onDocClick);
      if (this.hasAttribute("open")) this.open();
    }

    disconnectedCallback(): void {
      if (this.onDocClick) document.removeEventListener("click", this.onDocClick);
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
      const val = orElse(comboboxKeepsEmptyValue, opt.getAttribute("data-value"), (opt.textContent ?? "").trim());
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
      this.inputEl.setAttribute("aria-expanded", "false");
      this.inputEl.removeAttribute("aria-activedescendant");
      this.activeIdx = -1;
      if (restoreFocus) this.inputEl.focus();
      emitChange(this, { role: "combobox", open: false });
    }
  }

  class KikuAlertDialogElement extends HostBase {
    private declare mounted: boolean;
    private declare triggerEl: HTMLElement | null;
    private declare backdropEl: HTMLElement | null;
    private declare panelEl: HTMLElement | null;
    private declare cancelEl: HTMLElement | null;
    private declare onDocKeydown: ((e: KeyboardEvent) => void) | undefined;

    constructor() {
      super();
      this.mounted = false;
      this.triggerEl = null;
      this.backdropEl = null;
      this.panelEl = null;
      this.cancelEl = null;
      this.onDocKeydown = undefined;
    }

    connectedCallback(): void {
      if (this.mounted) return;
      const trigger = this.querySelector('[data-slot="trigger"]') as HTMLElement | null;
      const panel = this.querySelector('[data-slot="panel"]') as HTMLElement | null;
      if (!trigger || !panel) return;
      this.mounted = true;
      this.triggerEl = trigger;
      this.backdropEl = this.querySelector('[data-slot="backdrop"]') as HTMLElement | null;
      this.panelEl = panel;
      this.cancelEl = (this.querySelector('[data-slot="cancel"]') ??
        this.querySelector('[data-slot="close"]')) as HTMLElement | null;
      const confirmBtn = this.querySelector('[data-slot="confirm"]') as HTMLElement | null;
      const titleEl = this.querySelector('[data-slot="title"]') as HTMLElement | null;
      const descEl = this.querySelector('[data-slot="description"]') as HTMLElement | null;

      const panelId = ensureId(panel, "kiku-alert-dialog-panel");
      this.setAttribute("data-role", "dialog");
      ensureButtonRoleDefaults(trigger, "primary");
      trigger.setAttribute("aria-haspopup", "dialog");
      trigger.setAttribute("aria-expanded", "false");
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
        this.backdropEl.addEventListener("click", () => {
          (this.cancelEl ?? panel).focus();
        });
      }
      if (this.cancelEl) {
        ensureButtonRoleDefaults(this.cancelEl, "ghost");
        this.cancelEl.addEventListener("click", () => this.close(false));
      }
      if (confirmBtn) {
        ensureButtonRoleDefaults(confirmBtn, "primary");
        confirmBtn.addEventListener("click", () => this.close(true));
      }

      trigger.addEventListener("click", () => this.open());
      this.onDocKeydown = (e: KeyboardEvent) => {
        if (e.key === "Escape" && panel.hasAttribute("data-open")) {
          e.stopPropagation();
          this.close(false);
        }
      };
      document.addEventListener("keydown", this.onDocKeydown);
      panel.addEventListener("keydown", (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          this.close(false);
        } else if (e.key === "Tab") trapTab(e, panel);
      });

      if (this.hasAttribute("open")) this.open();
    }

    disconnectedCallback(): void {
      if (this.onDocKeydown) document.removeEventListener("keydown", this.onDocKeydown);
    }

    open(): void {
      if (!this.panelEl || !this.triggerEl) return;
      this.backdropEl?.setAttribute("data-open", "");
      this.panelEl.setAttribute("data-open", "");
      this.triggerEl.setAttribute("aria-expanded", "true");
      const target =
        this.cancelEl ??
        (this.panelEl.querySelector(FOCUSABLE_SELECTOR) as HTMLElement | null) ??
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

  for (const tag of tags) {
    if (reg.get(tag)) {
      skipped.push(tag);
    } else {
      reg.define(tag, tagMap[tag]);
      registered.push(tag);
    }
  }

  return { registered, skipped };
}

/** The generated-id counter of the module path, shared by every `defineKikuElements()` call. */
const moduleIds = { n: 0 };

/**
 * Register the twelve light-DOM `<kiku-*>` custom elements in the browser. Safe no-op in Node.js / SSR
 * environments where `HTMLElement` is unavailable.
 */
export function defineKikuElements(registry?: CustomElementRegistry): DefineKikuElementsResult {
  const HostBase = (globalThis as { HTMLElement?: typeof HTMLElement }).HTMLElement;
  const reg =
    registry ?? (globalThis as { customElements?: CustomElementRegistry }).customElements;
  if (typeof HostBase !== "function" || !reg) {
    return { registered: [], skipped: [...KIKU_ELEMENT_TAGS] };
  }
  return kikuElementsBootstrap(HostBase, reg, KIKU_ELEMENT_TAGS, "module", moduleIds);
}

export { KIKU_ELEMENTS_RUNTIME_SCRIPT } from "./elements-runtime-script.ts";
