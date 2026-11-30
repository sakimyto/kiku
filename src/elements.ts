export const KIKU_ELEMENT_TAGS = [
  "kiku-dialog", "kiku-popover", "kiku-tabs", "kiku-menu", "kiku-accordion", "kiku-toast",
  "kiku-switch", "kiku-tooltip", "kiku-drawer", "kiku-select", "kiku-combobox", "kiku-alert-dialog",
] as const;

export type KikuElementTag = (typeof KIKU_ELEMENT_TAGS)[number];

export interface DefineKikuElementsResult {
  readonly registered: readonly KikuElementTag[];
  readonly skipped: readonly KikuElementTag[];
}

/**
 * Single-source registration engine executed directly by `defineKikuElements()`
 * and serialized once into `KIKU_ELEMENTS_RUNTIME_SCRIPT` for bundler-free browser usage.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function kikuElementsBootstrap(HostBase: any, reg: any, tags: readonly string[]): { registered: string[]; skipped: string[] } {
  const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  let uid = 0;

  const eid = (el: any, pref: string): string => (el.id || (el.id = pref + "-" + ++uid));
  const addCls = (el: any, list: readonly string[]): void => { for (const c of list) if (!el.classList.contains(c)) el.classList.add(c); };
  const flag = (el: any, attr: string, on: boolean): void => { if (el) on ? el.setAttribute(attr, "") : el.removeAttribute(attr); };
  const btnCls = (el: any, v: string): void => {
    if (el.tagName === "BUTTON" && !el.hasAttribute("type")) el.setAttribute("type", "button");
    if (!Array.from(el.classList).some((c: any) => c === "k-button" || String(c).startsWith("k-button--"))) {
      addCls(el, ["k-button", "k-button--variant-" + v, "k-button--size-md"]);
    }
  };
  const clampPos = (posEl: any, pn: any): void => {
    if (!posEl || !pn || typeof window === "undefined") return;
    posEl.style.transform = "";
    const r = pn.getBoundingClientRect();
    let dx = r.right > window.innerWidth - 8 ? window.innerWidth - 8 - r.right : 0;
    if (r.left + dx < 8) dx = 8 - r.left;
    let dy = r.bottom > window.innerHeight - 8 ? window.innerHeight - 8 - r.bottom : 0;
    if (r.top + dy < 8) dy = 8 - r.top;
    if (dx !== 0 || dy !== 0) posEl.style.transform = "translate(" + Math.round(dx) + "px," + Math.round(dy) + "px)";
  };
  const placeFloat = (anc: any, pn: any, gap: number): void => {
    const ar = anc.getBoundingClientRect();
    pn.setAttribute("data-open", "");
    const pr = pn.getBoundingClientRect();
    const left = Math.max(8, Math.min(ar.left, window.innerWidth - pr.width - 8));
    const top = ar.bottom + gap + pr.height <= window.innerHeight - 8 ? ar.bottom + gap : Math.max(8, ar.top - pr.height - gap);
    pn.style.left = Math.round(left) + "px";
    pn.style.top = Math.round(top) + "px";
  };
  const emit = (host: any, detail: any): void => {
    if (typeof CustomEvent === "function") host.dispatchEvent(new CustomEvent("kiku:change", { bubbles: true, detail }));
  };
  const trapTab = (e: any, pn: any): void => {
    const items = Array.from(pn.querySelectorAll(FOCUSABLE)) as any[];
    if (!items.length) { e.preventDefault(); pn.focus(); return; }
    if (e.shiftKey && document.activeElement === items[0]) { e.preventDefault(); items[items.length - 1].focus(); }
    else if (!e.shiftKey && document.activeElement === items[items.length - 1]) { e.preventDefault(); items[0].focus(); }
  };
  const rovingKey = (key: string, idx: number, len: number, horiz: boolean, rtl = false): number | null => {
    if (!len) return null;
    const nxt = horiz ? (rtl ? "ArrowLeft" : "ArrowRight") : "ArrowDown";
    const prv = horiz ? (rtl ? "ArrowRight" : "ArrowLeft") : "ArrowUp";
    if (key === nxt) return (idx + 1) % len;
    if (key === prv) return (idx - 1 + len) % len;
    if (key === "Home") return 0;
    if (key === "End") return len - 1;
    return null;
  };

  class Base extends HostBase {
    _offs: (() => void)[] = [];
    mount(kind: string, role = kind): boolean {
      if (this.dataset.kikuElMounted === "1") return false;
      this.dataset.kikuElMounted = "1";
      this.setAttribute("data-kiku-primitive", kind);
      this.setAttribute("data-role", role);
      return true;
    }
    on(t: any, ev: string, fn: any): void { t.addEventListener(ev, fn); this._offs.push(() => t.removeEventListener(ev, fn)); }
    disconnectedCallback(): void { for (const f of this._offs) f(); this._offs = []; delete this.dataset.kikuElMounted; }
  }

  const makeModal = (kind: "dialog" | "drawer" | "alert-dialog") => {
    const isAlert = kind === "alert-dialog", pref = kind === "dialog" ? "kiku-dlg" : "kiku-" + kind;
    const closeLbl = kind === "drawer" ? "Close drawer" : "Close dialog";
    return class extends Base {
      _tr: any = null; _bd: any = null; _pn: any = null; _cn: any = null;
      connectedCallback(): void {
        if (!this.mount(kind, "dialog")) return;
        const tr = this.querySelector('[data-slot="trigger"]'), pn = this.querySelector('[data-slot="panel"]');
        if (!tr || !pn) return;
        const bd = this.querySelector('[data-slot="backdrop"]'), tl = this.querySelector('[data-slot="title"]');
        const ds = isAlert ? this.querySelector('[data-slot="description"]') : null;
        const cn = isAlert ? (this.querySelector('[data-slot="cancel"]') || this.querySelector('[data-slot="close"]')) : this.querySelector('[data-slot="close"]');
        const cf = isAlert ? this.querySelector('[data-slot="confirm"]') : null;
        this._tr = tr; this._bd = bd; this._pn = pn; this._cn = cn;

        tr.setAttribute("aria-haspopup", "dialog");
        tr.setAttribute("aria-controls", eid(pn, pref + "-panel"));
        if (!tr.hasAttribute("aria-expanded")) tr.setAttribute("aria-expanded", "false");
        btnCls(tr, "primary");
        if (bd) addCls(bd, ["k-" + kind + "-backdrop", "layer-backdrop"]);
        addCls(pn, ["k-" + kind + "-panel", "layer-modal", "motion-overlay"]);
        if (kind === "drawer" && this.getAttribute("side") === "left") pn.setAttribute("data-side", "left");
        pn.setAttribute("role", isAlert ? "alertdialog" : "dialog");
        pn.setAttribute("aria-modal", "true");
        if (!pn.hasAttribute("tabindex")) pn.setAttribute("tabindex", "-1");
        if (tl && !pn.hasAttribute("aria-labelledby")) pn.setAttribute("aria-labelledby", eid(tl, pref + "-title"));
        if (ds && !pn.hasAttribute("aria-describedby")) pn.setAttribute("aria-describedby", eid(ds, pref + "-desc"));

        if (cn) { if (!isAlert && !cn.hasAttribute("aria-label")) cn.setAttribute("aria-label", closeLbl); btnCls(cn, "ghost"); this.on(cn, "click", () => this.close(false)); }
        if (cf) { btnCls(cf, "primary"); this.on(cf, "click", () => this.close(true)); }
        if (bd) this.on(bd, "click", () => (isAlert ? (cn || pn).focus() : this.close(false)));
        this.on(tr, "click", () => this.open());
        if (isAlert) this.on(document, "keydown", (e: any) => { if (e.key === "Escape" && pn.hasAttribute("data-open")) { e.stopPropagation(); this.close(false); } });
        this.on(pn, "keydown", (e: any) => {
          if (e.key === "Escape") { e.stopPropagation(); this.close(false); }
          else if (e.key === "Tab") trapTab(e, pn);
        });
        if (isAlert && this.hasAttribute("open")) this.open();
      }
      open(): void {
        if (!this._pn || !this._tr) return;
        flag(this._bd, "data-open", true); flag(this._pn, "data-open", true);
        this._tr.setAttribute("aria-expanded", "true");
        ((isAlert && this._cn) || this._pn.querySelector(FOCUSABLE) || this._pn).focus();
        emit(this, { role: kind, open: true });
      }
      close(confirmed = false): void {
        if (!this._pn || !this._tr) return;
        flag(this._bd, "data-open", false); flag(this._pn, "data-open", false);
        this._tr.setAttribute("aria-expanded", "false");
        this._tr.focus();
        if (isAlert && confirmed && typeof CustomEvent === "function") this.dispatchEvent(new CustomEvent("kiku:confirm", { bubbles: true, detail: { confirmed: true } }));
        emit(this, isAlert ? { role: kind, open: false, confirmed } : { role: kind, open: false });
      }
      toggle(): void { this._pn?.hasAttribute("data-open") ? this.close(false) : this.open(); }
    };
  };

  class KikuPopover extends Base {
    _tr: any = null; _ps: any = null; _pn: any = null;
    connectedCallback(): void {
      if (!this.mount("popover")) return;
      const tr = this.querySelector('[data-slot="trigger"]'), pn = this.querySelector('[data-slot="panel"]');
      if (!tr || !pn) return;
      const ps = this.querySelector('[data-slot="positioner"]') || pn;
      this._tr = tr; this._ps = ps; this._pn = pn;
      tr.setAttribute("aria-haspopup", "true"); tr.setAttribute("aria-controls", eid(pn, "kiku-pop-panel"));
      if (!tr.hasAttribute("aria-expanded")) tr.setAttribute("aria-expanded", "false");
      btnCls(tr, "ghost"); addCls(ps, ["k-popover-positioner", "layer-popover"]); addCls(pn, ["k-popover-panel", "motion-snap"]);
      this.on(tr, "click", () => this.toggle());
      this.on(document, "keydown", (e: any) => { if (e.key === "Escape" && pn.hasAttribute("data-open")) this.close(true); });
      this.on(document, "click", (e: any) => { if (pn.hasAttribute("data-open") && !this.contains(e.target)) this.close(false); });
    }
    open(): void {
      if (!this._pn || !this._tr) return;
      flag(this._ps, "data-open", true); flag(this._pn, "data-open", true);
      this._tr.setAttribute("aria-expanded", "true"); flag(this._tr, "data-popup-open", true);
      clampPos(this._ps, this._pn); emit(this, { role: "popover", open: true });
    }
    close(rf = false): void {
      if (!this._pn || !this._tr) return;
      flag(this._ps, "data-open", false); flag(this._pn, "data-open", false);
      this._tr.setAttribute("aria-expanded", "false"); flag(this._tr, "data-popup-open", false);
      if (rf) this._tr.focus();
      emit(this, { role: "popover", open: false });
    }
    toggle(): void { this._pn?.hasAttribute("data-open") ? this.close(false) : this.open(); }
  }

  class KikuTabs extends Base {
    _tabs: any[] = [];
    connectedCallback(): void {
      if (!this.mount("tabs")) return;
      const list = this.querySelector('[data-slot="list"], [role="tablist"]');
      if (!list) return;
      list.setAttribute("role", "tablist"); addCls(list, ["k-tablist"]);
      this._tabs = Array.from(list.querySelectorAll('[data-slot="tab"], [role="tab"]'));
      const panels = Array.from(this.querySelectorAll('[data-slot="panel"], [role="tabpanel"]')) as any[];
      this._tabs.forEach((tab: any, idx: number) => {
        const p = panels[idx], tid = eid(tab, "kiku-tab-" + idx);
        tab.setAttribute("role", "tab"); addCls(tab, ["k-tab"]);
        if (p) {
          const pid = eid(p, "kiku-tabpanel-" + idx);
          p.setAttribute("role", "tabpanel"); addCls(p, ["k-tab-panel"]);
          if (!tab.hasAttribute("aria-controls")) tab.setAttribute("aria-controls", pid);
          if (!p.hasAttribute("aria-labelledby")) p.setAttribute("aria-labelledby", tid);
        }
        this.on(tab, "click", () => this.selectTab(idx, false));
        this.on(tab, "keydown", (e: any) => {
          const rtl = typeof getComputedStyle === "function" && getComputedStyle(this as unknown as Element).direction === "rtl";
          const next = rovingKey(e.key, idx, this._tabs.length, true, rtl);
          if (next !== null) { e.preventDefault(); this.selectTab(next, true); }
        });
      });
      const sel = this._tabs.findIndex((t: any) => t.getAttribute("aria-selected") === "true" || t.hasAttribute("data-selected"));
      const def = Number(this.getAttribute("default-index") || "0");
      if (this._tabs.length) this.selectTab(sel >= 0 ? sel : Math.min(Math.max(0, def || 0), this._tabs.length - 1), false);
    }
    selectTab(idx: number, rf = false): void {
      this._tabs.forEach((t: any, i: number) => {
        const act = i === idx;
        t.setAttribute("aria-selected", act ? "true" : "false"); t.setAttribute("tabindex", act ? "0" : "-1"); flag(t, "data-selected", act);
        const pid = t.getAttribute("aria-controls"), p = pid ? document.getElementById(pid) : null;
        if (p) flag(p, "hidden", !act);
      });
      if (rf && this._tabs[idx]) this._tabs[idx].focus();
      emit(this, { role: "tabs", activeIndex: idx });
    }
  }

  class KikuMenu extends Base {
    _tr: any = null; _pn: any = null; _items: any[] = []; _idx = 0;
    connectedCallback(): void {
      if (!this.mount("menu")) return;
      const tr = this.querySelector('[data-slot="trigger"]'), pn = this.querySelector('[data-slot="panel"]');
      if (!tr || !pn) return;
      this._tr = tr; this._pn = pn;
      tr.setAttribute("aria-haspopup", "menu"); tr.setAttribute("aria-controls", eid(pn, "kiku-menu-panel"));
      if (!tr.hasAttribute("aria-expanded")) tr.setAttribute("aria-expanded", "false");
      btnCls(tr, "ghost"); pn.setAttribute("role", "menu"); addCls(pn, ["k-menu-panel", "layer-popover", "motion-snap"]);
      const all = Array.from(pn.querySelectorAll('[data-slot="item"], [role="menuitem"]')) as any[];
      all.forEach((it: any, i: number) => {
        eid(it, "kiku-menu-item-" + i); it.setAttribute("role", "menuitem");
        if (!it.hasAttribute("tabindex")) it.setAttribute("tabindex", "-1");
        addCls(it, ["k-menu-item"]);
      });
      this._items = all.filter((it: any) => !it.hasAttribute("disabled"));
      this.on(tr, "click", () => this.toggle());
      this.on(pn, "keydown", (e: any) => {
        if (e.key === "Escape") { e.preventDefault(); this.close(true); return; }
        const next = rovingKey(e.key, this._idx, this._items.length, false);
        if (next !== null) { e.preventDefault(); this._hi(next); }
      });
      this.on(document, "click", (e: any) => { if (pn.hasAttribute("data-open") && !this.contains(e.target)) this.close(false); });
    }
    _hi(idx: number): void {
      this._idx = idx;
      this._items.forEach((it: any, i: number) => { flag(it, "data-highlighted", i === idx); if (i === idx) it.focus(); });
    }
    open(): void {
      if (!this._pn || !this._tr) return;
      flag(this._pn, "data-open", true); this._tr.setAttribute("aria-expanded", "true");
      clampPos(this._pn, this._pn); if (this._items.length) this._hi(0);
      emit(this, { role: "menu", open: true });
    }
    close(rf = false): void {
      if (!this._pn || !this._tr) return;
      flag(this._pn, "data-open", false); this._tr.setAttribute("aria-expanded", "false");
      this._items.forEach((it: any) => it.removeAttribute("data-highlighted"));
      if (rf) this._tr.focus();
      emit(this, { role: "menu", open: false });
    }
    toggle(): void { this._pn?.hasAttribute("data-open") ? this.close(true) : this.open(); }
  }

  class KikuAccordion extends Base {
    _trigs: any[] = [];
    connectedCallback(): void {
      if (!this.mount("accordion")) return;
      this._trigs = Array.from(this.querySelectorAll('[data-slot="trigger"]'));
      const panels = Array.from(this.querySelectorAll('[data-slot="panel"]')) as any[];
      const openAttr = this.getAttribute("open-index"), openIdx = openAttr !== null ? Number(openAttr) : -1;
      this._trigs.forEach((tr: any, idx: number) => {
        if (tr.tagName === "BUTTON" && !tr.hasAttribute("type")) tr.setAttribute("type", "button");
        const tid = eid(tr, "kiku-acc-trig-" + idx); addCls(tr, ["k-accordion-trigger"]);
        const p = panels[idx], isOpen = tr.getAttribute("aria-expanded") === "true" || Boolean(p?.hasAttribute("data-open")) || idx === openIdx;
        tr.setAttribute("aria-expanded", isOpen ? "true" : "false");
        if (p) {
          const pid = eid(p, "kiku-acc-panel-" + idx); addCls(p, ["k-accordion-panel"]);
          if (!tr.hasAttribute("aria-controls")) tr.setAttribute("aria-controls", pid);
          if (!p.hasAttribute("aria-labelledby")) p.setAttribute("aria-labelledby", tid);
          flag(p, "data-open", isOpen); flag(p, "hidden", !isOpen);
        }
        this.on(tr, "click", () => this.toggleItem(idx));
        this.on(tr, "keydown", (e: any) => {
          const next = rovingKey(e.key, idx, this._trigs.length, false);
          if (next !== null) { e.preventDefault(); this._trigs[next]?.focus(); }
        });
      });
    }
    toggleItem(idx: number): void {
      const tr = this._trigs[idx];
      if (!tr) return;
      const next = tr.getAttribute("aria-expanded") !== "true";
      tr.setAttribute("aria-expanded", next ? "true" : "false");
      const pid = tr.getAttribute("aria-controls"), p = pid ? document.getElementById(pid) : null;
      if (p) { flag(p, "data-open", next); flag(p, "hidden", !next); }
      emit(this, { role: "accordion", index: idx, open: next });
    }
  }

  class KikuToast extends Base {
    _it: any = null;
    connectedCallback(): void {
      if (!this.mount("toast")) return;
      const vp = this.querySelector('[data-slot="viewport"]'), it = this.querySelector('[data-slot="item"]'), cl = this.querySelector('[data-slot="close"]');
      if (vp) addCls(vp, ["k-toast-viewport", "layer-toast"]);
      if (!it) return;
      this._it = it; eid(it, "kiku-toast-item"); it.setAttribute("role", "status"); it.setAttribute("aria-live", "polite");
      addCls(it, ["k-toast-item", "motion-overlay"]);
      if (this.hasAttribute("open") || it.hasAttribute("data-open")) this.open(); else it.setAttribute("hidden", "");
      if (cl) { if (!cl.hasAttribute("aria-label")) cl.setAttribute("aria-label", "Dismiss notification"); btnCls(cl, "ghost"); this.on(cl, "click", () => this.close()); }
      this.on(this, "keydown", (e: any) => { if (e.key === "Escape" && it.hasAttribute("data-open")) this.close(); });
    }
    open(): void { if (!this._it) return; flag(this._it, "data-open", true); flag(this._it, "hidden", false); emit(this, { role: "toast", open: true }); }
    close(): void { if (!this._it) return; flag(this._it, "data-open", false); flag(this._it, "hidden", true); emit(this, { role: "toast", open: false }); }
  }

  class KikuSwitch extends Base {
    _ctrl: any = null;
    connectedCallback(): void {
      if (!this.mount("switch")) return;
      let ctrl = this.querySelector('[data-slot="control"], [role="switch"]');
      if (!ctrl) {
        ctrl = document.createElement("button"); ctrl.setAttribute("type", "button"); ctrl.setAttribute("data-slot", "control");
        const lbl = this.getAttribute("aria-label") || (this.textContent || "").trim();
        if (lbl) ctrl.setAttribute("aria-label", lbl);
        this.textContent = ""; this.appendChild(ctrl);
      } else {
        if (ctrl.tagName === "BUTTON" && !ctrl.hasAttribute("type")) ctrl.setAttribute("type", "button");
        if (!ctrl.hasAttribute("data-slot")) ctrl.setAttribute("data-slot", "control");
        if (!ctrl.hasAttribute("aria-label") && this.hasAttribute("aria-label")) ctrl.setAttribute("aria-label", this.getAttribute("aria-label"));
      }
      if (!ctrl.querySelector('[data-slot="thumb"]')) {
        const th = document.createElement("span"); th.setAttribute("data-slot", "thumb"); th.setAttribute("aria-hidden", "true");
        addCls(th, ["k-switch-thumb"]); ctrl.appendChild(th);
      }
      this._ctrl = ctrl; eid(ctrl, "kiku-switch"); ctrl.setAttribute("role", "switch"); addCls(ctrl, ["k-switch"]);
      if (this.hasAttribute("disabled")) { ctrl.setAttribute("disabled", ""); ctrl.setAttribute("aria-disabled", "true"); }
      this.setChecked(this.hasAttribute("checked") || ctrl.getAttribute("aria-checked") === "true" || ctrl.hasAttribute("data-checked"), false);
      this.on(ctrl, "click", () => this.toggle());
      if (ctrl.tagName !== "BUTTON") {
        if (!ctrl.hasAttribute("tabindex")) ctrl.setAttribute("tabindex", "0");
        this.on(ctrl, "keydown", (e: any) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); this.toggle(); } });
      }
    }
    setChecked(next: boolean, notify = true): void {
      if (!this._ctrl) return;
      this._ctrl.setAttribute("aria-checked", next ? "true" : "false");
      flag(this._ctrl, "data-checked", next); flag(this, "checked", next);
      if (notify) emit(this, { role: "switch", checked: next });
    }
    toggle(): void {
      if (!this._ctrl || this._ctrl.hasAttribute("disabled") || this._ctrl.getAttribute("aria-disabled") === "true") return;
      this.setChecked(this._ctrl.getAttribute("aria-checked") !== "true", true);
    }
  }

  class KikuTooltip extends Base {
    _anc: any = null; _pn: any = null;
    connectedCallback(): void {
      if (!this.mount("tooltip")) return;
      const anc = this.querySelector('[data-slot="anchor"]'), pn = this.querySelector('[data-slot="panel"]');
      if (!anc || !pn) return;
      this._anc = anc; this._pn = pn;
      pn.setAttribute("role", "tooltip"); addCls(pn, ["k-tooltip-panel", "layer-popover", "motion-overlay"]);
      if (!anc.hasAttribute("aria-describedby")) anc.setAttribute("aria-describedby", eid(pn, "kiku-tooltip-panel"));
      if (anc.tagName === "BUTTON") btnCls(anc, "ghost");
      for (const ev of ["mouseenter", "focus"]) this.on(anc, ev, () => this.open());
      for (const ev of ["mouseleave", "blur"]) this.on(anc, ev, () => this.close());
      this.on(anc, "keydown", (e: any) => { if (e.key === "Escape") this.close(); });
    }
    open(): void { if (!this._anc || !this._pn) return; placeFloat(this._anc, this._pn, 8); emit(this, { role: "tooltip", open: true }); }
    close(): void { if (!this._pn) return; flag(this._pn, "data-open", false); emit(this, { role: "tooltip", open: false }); }
  }

  class KikuSelect extends Base {
    _tr: any = null; _pn: any = null; _opts: any[] = []; _idx = 0;
    get value(): string { return this.getAttribute("data-value") || this.getAttribute("value") || ""; }
    set value(next: string) { this.selectValue(next, false); }
    connectedCallback(): void {
      if (!this.mount("select")) return;
      const tr = this.querySelector('[data-slot="trigger"]'), pn = this.querySelector('[data-slot="panel"]');
      if (!tr || !pn) return;
      this._tr = tr; this._pn = pn;
      tr.setAttribute("aria-haspopup", "listbox"); tr.setAttribute("aria-controls", eid(pn, "kiku-select-panel"));
      if (!tr.hasAttribute("aria-expanded")) tr.setAttribute("aria-expanded", "false");
      btnCls(tr, "ghost"); pn.setAttribute("role", "listbox"); addCls(pn, ["k-select-panel", "layer-popover", "motion-snap"]);
      this._opts = Array.from(pn.querySelectorAll('[role="option"], [data-slot="item"]'));
      this._opts.forEach((o: any, i: number) => {
        if (o.tagName === "BUTTON" && !o.hasAttribute("type")) o.setAttribute("type", "button");
        o.setAttribute("role", "option"); if (!o.hasAttribute("data-slot")) o.setAttribute("data-slot", "item");
        addCls(o, ["k-select-option"]); if (!o.hasAttribute("data-value")) o.setAttribute("data-value", (o.textContent || "").trim());
        this.on(o, "click", () => this.selectIndex(i, true));
      });
      const iv = this.getAttribute("value");
      if (iv) this.selectValue(iv, false);
      else { const pre = this._opts.findIndex((o: any) => o.getAttribute("aria-selected") === "true" || o.hasAttribute("data-selected")); if (pre >= 0) this.selectIndex(pre, false); }
      this.on(tr, "click", () => this.toggle());
      this.on(pn, "keydown", (e: any) => {
        if (e.key === "Escape") { e.stopPropagation(); this.close(true); return; }
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); this.selectIndex(this._idx, true); return; }
        const next = rovingKey(e.key, this._idx, this._opts.length, false);
        if (next !== null) { e.preventDefault(); this.hi(next); }
      });
      this.on(document, "click", (e: any) => { if (pn.hasAttribute("data-open") && !this.contains(e.target)) this.close(false); });
    }
    hi(i: number): void { this._idx = i; this._opts.forEach((o: any, j: number) => flag(o, "data-highlighted", j === i)); this._opts[i]?.focus(); }
    selectValue(val: string, notify = true): void { const i = this._opts.findIndex((o: any) => o.getAttribute("data-value") === val); if (i >= 0) this.selectIndex(i, notify); }
    selectIndex(idx: number, notify = true): void {
      const ch = this._opts[idx];
      if (!ch || !this._tr) return;
      const val = ch.getAttribute("data-value") || (ch.textContent || "").trim(), lbl = (ch.textContent || "").trim();
      this._idx = idx;
      this._opts.forEach((o: any, i: number) => { o.setAttribute("aria-selected", i === idx ? "true" : "false"); flag(o, "data-selected", i === idx); });
      const vs = this._tr.querySelector('[data-slot="value"]');
      if (vs) vs.textContent = lbl; else if (!this._tr.children.length) this._tr.textContent = lbl;
      this.setAttribute("data-value", val); this.setAttribute("value", val);
      if (notify) { this.close(true); emit(this, { role: "select", value: val }); this.dispatchEvent(new Event("change", { bubbles: true })); }
    }
    open(): void {
      if (!this._pn || !this._tr) return;
      placeFloat(this._tr, this._pn, 4); this._tr.setAttribute("aria-expanded", "true"); flag(this._tr, "data-popup-open", true);
      if (this._opts.length) { const sel = this._opts.findIndex((o: any) => o.getAttribute("aria-selected") === "true"); this.hi(sel >= 0 ? sel : 0); }
      emit(this, { role: "select", open: true });
    }
    close(rf = false): void {
      if (!this._pn || !this._tr) return;
      flag(this._pn, "data-open", false); this._tr.setAttribute("aria-expanded", "false"); flag(this._tr, "data-popup-open", false);
      if (rf) this._tr.focus(); emit(this, { role: "select", open: false });
    }
    toggle(): void { this._pn?.hasAttribute("data-open") ? this.close(false) : this.open(); }
  }

  class KikuCombobox extends Base {
    _inp: any = null; _pn: any = null; _em: any = null; _opts: any[] = []; _idx = -1;
    get value(): string { return this.getAttribute("data-value") || this.getAttribute("value") || ""; }
    set value(next: string) { const opt = this._opts.find((o: any) => (o.getAttribute("data-value") || (o.textContent || "").trim()) === next); if (opt) this.choose(opt, false); }
    connectedCallback(): void {
      if (!this.mount("combobox")) return;
      const inp = this.querySelector('[data-slot="input"]') || this.querySelector("input"), pn = this.querySelector('[data-slot="panel"]');
      if (!inp || !pn) return;
      this._inp = inp; this._pn = pn; this._em = pn.querySelector('[data-slot="empty"]');
      this._opts = Array.from(pn.querySelectorAll('[data-slot="option"], [data-slot="item"], [role="option"]'));
      const pid = eid(pn, "kiku-combobox-panel");
      inp.setAttribute("role", "combobox"); inp.setAttribute("aria-autocomplete", "list"); inp.setAttribute("aria-haspopup", "listbox");
      inp.setAttribute("aria-expanded", "false"); inp.setAttribute("aria-controls", pid); addCls(inp, ["k-combobox-input"]);
      pn.setAttribute("role", "listbox"); addCls(pn, ["k-combobox-panel", "layer-popover", "motion-snap"]);
      if (this._em) { addCls(this._em, ["k-combobox-empty"]); this._em.setAttribute("hidden", ""); }
      const initV = this.getAttribute("value");
      this._opts.forEach((o: any, i: number) => {
        eid(o, pid + "-opt-" + i);
        if (o.tagName === "BUTTON" && !o.hasAttribute("type")) o.setAttribute("type", "button");
        o.setAttribute("role", "option"); o.setAttribute("data-slot", "option"); addCls(o, ["k-combobox-option"]);
        const ov = o.getAttribute("data-value") || (o.textContent || "").trim();
        const act = initV !== null ? ov === initV : o.getAttribute("aria-selected") === "true";
        o.setAttribute("aria-selected", act ? "true" : "false");
        if (act) { o.setAttribute("data-selected", ""); inp.value = (o.textContent || "").trim(); }
        this.on(o, "click", () => this.choose(o, true));
      });
      this.on(inp, "click", () => this.open());
      this.on(inp, "input", () => { this.filter(inp.value); this.open(); });
      this.on(inp, "keydown", (e: any) => {
        const vis = this.vis();
        if (e.key === "ArrowDown") { e.preventDefault(); !pn.hasAttribute("data-open") ? this.open() : vis.length && this.hi((this._idx + 1) % vis.length); }
        else if (e.key === "ArrowUp" && vis.length) { e.preventDefault(); this.hi((this._idx - 1 + vis.length) % vis.length); }
        else if (e.key === "Enter" && pn.hasAttribute("data-open") && this._idx >= 0 && vis[this._idx]) { e.preventDefault(); this.choose(vis[this._idx], true); }
        else if (e.key === "Escape" && pn.hasAttribute("data-open")) { e.preventDefault(); e.stopPropagation(); this.close(true); }
      });
      this.on(document, "click", (e: any) => { if (pn.hasAttribute("data-open") && !this.contains(e.target)) this.close(false); });
      if (this.hasAttribute("open")) this.open();
    }
    vis(): any[] { return this._opts.filter((o: any) => !o.hasAttribute("hidden")); }
    hi(i: number): void {
      const vis = this.vis();
      this._opts.forEach((o: any) => o.removeAttribute("data-highlighted"));
      if (!vis.length || i < 0 || i >= vis.length) { this._idx = -1; this._inp?.removeAttribute("aria-activedescendant"); return; }
      this._idx = i; vis[i].setAttribute("data-highlighted", "");
      if (vis[i].id) this._inp?.setAttribute("aria-activedescendant", vis[i].id);
    }
    filter(q: string): void {
      const n = (q || "").trim().toLowerCase(); let shown = 0;
      this._opts.forEach((o: any) => {
        const ok = !n || ((o.textContent || "") + " " + (o.getAttribute("data-value") || "")).toLowerCase().includes(n);
        flag(o, "hidden", !ok); if (ok) shown++;
      });
      if (this._em) flag(this._em, "hidden", shown > 0);
      this.hi(shown > 0 ? 0 : -1);
    }
    choose(opt: any, notify: boolean): void {
      if (!this._inp) return;
      const val = opt.getAttribute("data-value") || (opt.textContent || "").trim(), lbl = (opt.textContent || "").trim();
      this._opts.forEach((o: any) => { o.setAttribute("aria-selected", o === opt ? "true" : "false"); flag(o, "data-selected", o === opt); });
      this._inp.value = lbl; this.setAttribute("value", val); this.setAttribute("data-value", val); this.filter("");
      if (notify) { this.close(true); emit(this, { role: "combobox", value: val }); this.dispatchEvent(new Event("change", { bubbles: true })); }
    }
    open(): void {
      if (!this._pn || !this._inp) return;
      placeFloat(this._inp, this._pn, 4); this._inp.setAttribute("aria-expanded", "true");
      if (this.vis().length && this._idx < 0) this.hi(0);
      emit(this, { role: "combobox", open: true });
    }
    close(rf = false): void {
      if (!this._pn || !this._inp) return;
      flag(this._pn, "data-open", false); this._inp.setAttribute("aria-expanded", "false"); this._inp.removeAttribute("aria-activedescendant");
      this._idx = -1; if (rf) this._inp.focus(); emit(this, { role: "combobox", open: false });
    }
  }

  const tagMap: Record<string, any> = {
    "kiku-dialog": makeModal("dialog"), "kiku-popover": KikuPopover, "kiku-tabs": KikuTabs, "kiku-menu": KikuMenu,
    "kiku-accordion": KikuAccordion, "kiku-toast": KikuToast, "kiku-switch": KikuSwitch, "kiku-tooltip": KikuTooltip,
    "kiku-drawer": makeModal("drawer"), "kiku-select": KikuSelect, "kiku-combobox": KikuCombobox, "kiku-alert-dialog": makeModal("alert-dialog"),
  };
  const registered: string[] = [], skipped: string[] = [];
  for (const tag of tags) { if (reg.get(tag)) skipped.push(tag); else { reg.define(tag, tagMap[tag]); registered.push(tag); } }
  return { registered, skipped };
}

/** Register all 12 Light-DOM `<kiku-*>` custom elements in the browser. Safe no-op in Node.js / SSR. */
export function defineKikuElements(registry?: CustomElementRegistry): DefineKikuElementsResult {
  const HostBase = (globalThis as { HTMLElement?: typeof HTMLElement }).HTMLElement;
  const reg = registry ?? (globalThis as { customElements?: CustomElementRegistry }).customElements;
  if (typeof HostBase !== "function" || !reg) return { registered: [], skipped: [...KIKU_ELEMENT_TAGS] };
  const res = kikuElementsBootstrap(HostBase, reg, KIKU_ELEMENT_TAGS);
  return { registered: res.registered as KikuElementTag[], skipped: res.skipped as KikuElementTag[] };
}

/** Self-contained browser runtime script generated directly from `kikuElementsBootstrap` (zero drift). */
export const KIKU_ELEMENTS_RUNTIME_SCRIPT: string = `(() => {
  if (window.__kikuDefineElements) { window.__kikuDefineElements(); return; }
  const TAGS = ${JSON.stringify(KIKU_ELEMENT_TAGS)};
  const bootstrap = ${kikuElementsBootstrap.toString()};
  function defineAll() {
    if (typeof HTMLElement !== "function" || typeof customElements === "undefined") return;
    bootstrap(HTMLElement, customElements, TAGS);
  }
  window.__kikuDefineElements = defineAll;
  defineAll();
})();`;
