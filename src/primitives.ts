import { kiku } from "./ui.ts";

const btnCls = (variant: "primary" | "ghost", size = "md") => kiku("button", { variant, size });
const primRoot = (primitive: string, role = primitive) => ({ "data-kiku-primitive": primitive, "data-role": role });

export function buttonAttrs(opts?: { variant?: string; size?: string; disabled?: boolean; primary?: boolean }, layout = ""): Record<string, string | boolean | undefined> {
  return {
    type: "button",
    className: kiku("button", { variant: opts?.variant ?? "primary", size: opts?.size ?? "md" }, layout),
    ...(opts?.disabled ? { disabled: true, "aria-disabled": "true" } : {}),
  };
}

export function fieldAttrs(opts: { id: string; invalid?: boolean; disabled?: boolean }, layout = ""): Record<string, string | boolean | undefined> {
  return {
    id: opts.id,
    className: kiku("input", {}, layout),
    ...(opts.invalid ? { "aria-invalid": "true" } : {}),
    ...(opts.disabled ? { disabled: true, "aria-disabled": "true" } : {}),
  };
}

export function dialogAttrs(opts: { id: string; closeLabel?: string }) {
  return {
    root: primRoot("dialog"),
    trigger: { type: "button", "data-slot": "trigger", "aria-haspopup": "dialog", "aria-controls": `${opts.id}-panel`, "aria-expanded": "false", className: btnCls("primary") },
    backdrop: { "data-slot": "backdrop", className: "k-dialog-backdrop layer-backdrop fixed inset-0" },
    panel: { id: `${opts.id}-panel`, "data-slot": "panel", role: "dialog", "aria-modal": "true", "aria-labelledby": `${opts.id}-title`, tabindex: "-1", className: "k-dialog-panel layer-modal motion-overlay bg-surface-canvas text-ink-primary rounded-lg p-6" },
    title: { id: `${opts.id}-title`, "data-slot": "title" },
    close: { type: "button", "data-slot": "close", "aria-label": opts.closeLabel ?? "Close dialog", className: btnCls("ghost") },
  };
}

export function popoverAttrs(opts: { id: string }) {
  return {
    root: primRoot("popover"),
    trigger: { type: "button", "data-slot": "trigger", "aria-haspopup": "true", "aria-controls": `${opts.id}-panel`, "aria-expanded": "false", className: btnCls("ghost") },
    positioner: { "data-slot": "positioner", className: "k-popover-positioner layer-popover" },
    panel: { id: `${opts.id}-panel`, "data-slot": "panel", className: "k-popover-panel motion-snap bg-surface-canvas text-ink-primary rounded-md p-3 border border-border-default shadow-md" },
  };
}

export function tabsAttrs(opts: { id: string }) {
  return {
    root: primRoot("tabs"),
    list: { role: "tablist", "data-slot": "list", className: "flex gap-2" },
    tab: (index: number, selected = index === 0) => ({
      id: `${opts.id}-tab-${index}`, role: "tab", "data-slot": "tab", "aria-selected": selected ? "true" : "false",
      "aria-controls": `${opts.id}-panel-${index}`, tabindex: selected ? "0" : "-1", className: "k-tab px-3 py-2 rounded-md",
    }),
    panel: (index: number, selected = index === 0) => ({
      id: `${opts.id}-panel-${index}`, role: "tabpanel", "data-slot": "panel", "aria-labelledby": `${opts.id}-tab-${index}`,
      ...(selected ? {} : { hidden: true }),
    }),
  };
}

export function menuAttrs(opts: { id: string }) {
  return {
    root: primRoot("menu"),
    trigger: { type: "button", "data-slot": "trigger", "aria-haspopup": "menu", "aria-controls": `${opts.id}-panel`, "aria-expanded": "false", className: btnCls("ghost") },
    panel: { id: `${opts.id}-panel`, role: "menu", "data-slot": "panel", className: "k-menu-panel layer-popover motion-snap bg-surface-canvas text-ink-primary rounded-md p-2 border border-border-default shadow-md" },
    item: (index: number) => ({ id: `${opts.id}-item-${index}`, role: "menuitem", "data-slot": "item", tabindex: "-1", className: "k-menu-item px-3 py-2 rounded-sm" }),
  };
}

export function accordionAttrs(opts: { id: string }) {
  return {
    root: { ...primRoot("accordion"), className: "divide-y border border-border-default rounded-md bg-surface-card" },
    item: (index: number) => ({ id: `${opts.id}-item-${index}`, "data-slot": "item" }),
    trigger: (index: number, open = false) => ({
      id: `${opts.id}-trigger-${index}`, type: "button", "data-slot": "trigger", "aria-expanded": open ? "true" : "false",
      "aria-controls": `${opts.id}-panel-${index}`, className: "k-accordion-trigger w-full flex items-center justify-between px-4 py-3 text-ink-primary bg-surface-card",
    }),
    panel: (index: number, open = false) => ({
      id: `${opts.id}-panel-${index}`, "data-slot": "panel", "aria-labelledby": `${opts.id}-trigger-${index}`,
      className: "k-accordion-panel px-4 py-3 text-ink-secondary", ...(open ? { "data-open": "" } : { hidden: true }),
    }),
  };
}

export function toastAttrs(opts: { id: string; closeLabel?: string; open?: boolean }) {
  return {
    root: primRoot("toast"),
    viewport: { id: `${opts.id}-viewport`, "data-slot": "viewport", className: "k-toast-viewport layer-toast" },
    item: {
      id: `${opts.id}-item`, "data-slot": "item", role: "status", "aria-live": "polite", ...(opts.open ? { "data-open": "" } : {}),
      className: "k-toast-item motion-overlay bg-surface-card text-ink-primary rounded-md p-4 border border-border-default shadow-lg flex items-center justify-between gap-4",
    },
    title: { id: `${opts.id}-title`, "data-slot": "title", className: "font-semibold text-sm text-ink-primary" },
    description: { id: `${opts.id}-desc`, "data-slot": "description", className: "text-sm text-ink-secondary" },
    close: { type: "button", "data-slot": "close", "aria-label": opts.closeLabel ?? "Dismiss notification", className: btnCls("ghost") },
  };
}

export function switchAttrs(opts: { id: string; checked?: boolean; disabled?: boolean; label?: string }) {
  const checked = Boolean(opts.checked);
  return {
    root: primRoot("switch"),
    control: {
      id: opts.id, type: "button", "data-slot": "control", role: "switch", "aria-checked": checked ? "true" : "false",
      ...(opts.label ? { "aria-label": opts.label } : {}), ...(checked ? { "data-checked": "" } : {}),
      ...(opts.disabled ? { disabled: true, "aria-disabled": "true" } : {}), className: "k-switch",
    },
    thumb: { "data-slot": "thumb", "aria-hidden": "true", className: "k-switch-thumb" },
  };
}

export function tooltipAttrs(opts: { id: string }) {
  return {
    root: primRoot("tooltip"),
    anchor: { type: "button", "data-slot": "anchor", "aria-describedby": `${opts.id}-panel`, className: btnCls("ghost") },
    panel: { id: `${opts.id}-panel`, "data-slot": "panel", role: "tooltip", className: "k-tooltip-panel layer-popover motion-overlay" },
  };
}

export function drawerAttrs(opts: { id: string; side?: "right" | "left"; closeLabel?: string }) {
  return {
    root: primRoot("drawer", "dialog"),
    trigger: { id: `${opts.id}-trigger`, type: "button", "data-slot": "trigger", "aria-haspopup": "dialog", "aria-expanded": "false", "aria-controls": `${opts.id}-panel`, className: btnCls("primary") },
    backdrop: { id: `${opts.id}-backdrop`, "data-slot": "backdrop", className: "k-drawer-backdrop layer-backdrop" },
    panel: { id: `${opts.id}-panel`, "data-slot": "panel", role: "dialog", "aria-modal": "true", "aria-labelledby": `${opts.id}-title`, "data-side": opts.side ?? "right", tabIndex: -1, className: "k-drawer-panel layer-modal motion-overlay" },
    title: { id: `${opts.id}-title`, "data-slot": "title", className: "text-lg font-semibold text-ink-primary" },
    close: { type: "button", "data-slot": "close", "aria-label": opts.closeLabel ?? "Close drawer", className: btnCls("ghost") },
  };
}

export function selectAttrs(opts: { id: string; label?: string }) {
  return {
    root: primRoot("select"),
    trigger: { id: `${opts.id}-trigger`, type: "button", "data-slot": "trigger", "aria-haspopup": "listbox", "aria-expanded": "false", "aria-controls": `${opts.id}-panel`, ...(opts.label ? { "aria-label": opts.label } : {}), className: btnCls("ghost") },
    panel: { id: `${opts.id}-panel`, "data-slot": "panel", role: "listbox", ...(opts.label ? { "aria-label": opts.label } : {}), className: "k-select-panel layer-popover motion-snap" },
    option: (value: string, selected = false) => ({
      type: "button", "data-slot": "item", "data-value": value, role: "option",
      "aria-selected": selected ? "true" : "false", ...(selected ? { "data-selected": "" } : {}), className: "k-select-option",
    }),
  };
}

export function comboboxAttrs(opts: { id: string; label?: string; placeholder?: string }) {
  return {
    root: primRoot("combobox"),
    input: {
      id: `${opts.id}-input`, type: "text", "data-slot": "input", role: "combobox", "aria-autocomplete": "list",
      "aria-haspopup": "listbox", "aria-expanded": "false", "aria-controls": `${opts.id}-panel`,
      ...(opts.label ? { "aria-label": opts.label } : {}), ...(opts.placeholder ? { placeholder: opts.placeholder } : {}), className: "k-combobox-input",
    },
    panel: { id: `${opts.id}-panel`, "data-slot": "panel", role: "listbox", ...(opts.label ? { "aria-label": opts.label } : {}), className: "k-combobox-panel layer-popover motion-snap" },
    option: (value: string, selected = false) => ({
      id: `${opts.id}-opt-${value.replace(/[^a-zA-Z0-9_-]/g, "-")}`, type: "button", "data-slot": "option", "data-value": value,
      role: "option", "aria-selected": selected ? "true" : "false", ...(selected ? { "data-selected": "" } : {}), className: "k-combobox-option",
    }),
    empty: { "data-slot": "empty", hidden: true, className: "k-combobox-empty" },
  };
}

export function alertDialogAttrs(opts: { id: string; cancelLabel?: string; confirmLabel?: string }) {
  return {
    root: primRoot("alert-dialog", "dialog"),
    trigger: { id: `${opts.id}-trigger`, type: "button", "data-slot": "trigger", "aria-haspopup": "dialog", "aria-expanded": "false", "aria-controls": `${opts.id}-panel`, className: btnCls("primary") },
    backdrop: { id: `${opts.id}-backdrop`, "data-slot": "backdrop", className: "k-alert-dialog-backdrop layer-backdrop" },
    panel: { id: `${opts.id}-panel`, "data-slot": "panel", role: "alertdialog", "aria-modal": "true", "aria-labelledby": `${opts.id}-title`, "aria-describedby": `${opts.id}-desc`, tabIndex: -1, className: "k-alert-dialog-panel layer-modal motion-overlay" },
    title: { id: `${opts.id}-title`, "data-slot": "title", className: "text-lg font-semibold text-ink-primary" },
    description: { id: `${opts.id}-desc`, "data-slot": "description", className: "text-sm text-ink-secondary max-w-prose" },
    cancel: { type: "button", "data-slot": "cancel", "aria-label": opts.cancelLabel ?? "Cancel", className: btnCls("ghost") },
    confirm: { type: "button", "data-slot": "confirm", "aria-label": opts.confirmLabel ?? "Confirm", className: btnCls("primary") },
  };
}

/** Convert primitive attribute maps to standard DOM/Astro/Svelte/Vue HTML attributes (`class`, `for`, `tabindex`). */
export function toHtmlAttrs(props: Readonly<Record<string, unknown>>): Record<string, string | boolean | undefined> {
  const out: Record<string, string | boolean | undefined> = {};
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    out[k === "className" ? "class" : k === "htmlFor" ? "for" : k === "tabIndex" ? "tabindex" : k] = v === true ? true : String(v);
  }
  return out;
}

/** Convert primitive attribute maps to React JSX props (`className`, `htmlFor`, numeric `tabIndex`). */
export function toReactProps(props: Readonly<Record<string, unknown>>): Record<string, string | number | boolean | undefined> {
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
  const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const flag = (el, k, on) => { if (el) on ? el.setAttribute(k, "") : el.removeAttribute(k); };
  const clamp = (pos, pn) => {
    if (!pos || !pn) return;
    pos.style.transform = "";
    const r = pn.getBoundingClientRect();
    let dx = r.right > innerWidth - 8 ? innerWidth - 8 - r.right : 0;
    if (r.left + dx < 8) dx = 8 - r.left;
    let dy = r.bottom > innerHeight - 8 ? innerHeight - 8 - r.bottom : 0;
    if (r.top + dy < 8) dy = 8 - r.top;
    if (dx || dy) pos.style.transform = "translate(" + Math.round(dx) + "px, " + Math.round(dy) + "px)";
  };
  const place = (anc, pn, gap) => {
    const ar = anc.getBoundingClientRect(); pn.setAttribute("data-open", "");
    const pr = pn.getBoundingClientRect();
    pn.style.left = Math.round(Math.max(8, Math.min(ar.left, innerWidth - pr.width - 8))) + "px";
    pn.style.top = Math.round(ar.bottom + gap + pr.height <= innerHeight - 8 ? ar.bottom + gap : Math.max(8, ar.top - pr.height - gap)) + "px";
  };
  const trapTab = (e, pn) => {
    const items = Array.from(pn.querySelectorAll(FOCUSABLE));
    if (!items.length) { e.preventDefault(); pn.focus(); return; }
    if (e.shiftKey && document.activeElement === items[0]) { e.preventDefault(); items[items.length - 1].focus(); }
    else if (!e.shiftKey && document.activeElement === items[items.length - 1]) { e.preventDefault(); items[0].focus(); }
  };
  const roving = (key, i, len, horiz) => !len ? null : key === (horiz ? "ArrowRight" : "ArrowDown") ? (i + 1) % len : key === (horiz ? "ArrowLeft" : "ArrowUp") ? (i - 1 + len) % len : key === "Home" ? 0 : key === "End" ? len - 1 : null;

  function mountKikuPrimitives(root = document) {
    const each = (name, fn) => { for (const h of root.querySelectorAll('[data-kiku-primitive="' + name + '"]')) if (!h.dataset.kikuMounted) fn(h); };

    for (const kind of ["dialog", "drawer", "alert-dialog"]) {
      each(kind, (host) => {
        const tr = host.querySelector('[data-slot="trigger"]'), pn = host.querySelector('[data-slot="panel"]');
        if (!tr || !pn) return;
        host.dataset.kikuMounted = "1";
        const bd = host.querySelector('[data-slot="backdrop"]'), isAlert = kind === "alert-dialog";
        const cancel = isAlert ? (host.querySelector('[data-slot="cancel"]') || host.querySelector('[data-slot="close"]')) : host.querySelector('[data-slot="close"]');
        const confirm = isAlert ? host.querySelector('[data-slot="confirm"]') : null;
        const open = () => { flag(bd, "data-open", true); flag(pn, "data-open", true); tr.setAttribute("aria-expanded", "true"); ((isAlert && cancel) || pn.querySelector(FOCUSABLE) || pn).focus(); };
        const close = () => { flag(bd, "data-open", false); flag(pn, "data-open", false); tr.setAttribute("aria-expanded", "false"); tr.focus(); };
        tr.addEventListener("click", open);
        if (cancel) cancel.addEventListener("click", close);
        if (confirm) confirm.addEventListener("click", close);
        if (bd) bd.addEventListener("click", () => (isAlert ? (cancel || pn).focus() : close()));
        if (isAlert) document.addEventListener("keydown", (e) => { if (e.key === "Escape" && pn.hasAttribute("data-open")) { e.stopPropagation(); close(); } });
        pn.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } else if (e.key === "Tab") trapTab(e, pn); });
      });
    }

    each("popover", (host) => {
      const tr = host.querySelector('[data-slot="trigger"]'), pn = host.querySelector('[data-slot="panel"]');
      if (!tr || !pn) return;
      host.dataset.kikuMounted = "1";
      const pos = host.querySelector('[data-slot="positioner"]') || pn;
      const setOpen = (next) => { flag(pos, "data-open", next); flag(pn, "data-open", next); tr.setAttribute("aria-expanded", next ? "true" : "false"); flag(tr, "data-popup-open", next); if (next) clamp(pos, pn); };
      tr.addEventListener("click", () => setOpen(!pn.hasAttribute("data-open")));
      document.addEventListener("keydown", (e) => { if (e.key === "Escape" && pn.hasAttribute("data-open")) { setOpen(false); tr.focus(); } });
      document.addEventListener("click", (e) => { if (pn.hasAttribute("data-open") && !host.contains(e.target)) setOpen(false); });
    });

    each("tabs", (host) => {
      const list = host.querySelector('[role="tablist"]');
      if (!list) return;
      host.dataset.kikuMounted = "1";
      const tabs = Array.from(list.querySelectorAll('[role="tab"]'));
      const sel = (idx, rf) => {
        tabs.forEach((t, i) => {
          const act = i === idx;
          t.setAttribute("aria-selected", act ? "true" : "false"); t.setAttribute("tabindex", act ? "0" : "-1"); flag(t, "data-selected", act);
          const p = t.getAttribute("aria-controls") ? document.getElementById(t.getAttribute("aria-controls")) : null;
          if (p) flag(p, "hidden", !act);
        });
        if (rf && tabs[idx]) tabs[idx].focus();
      };
      tabs.forEach((t, i) => {
        t.addEventListener("click", () => sel(i, false));
        t.addEventListener("keydown", (e) => { const n = roving(e.key, i, tabs.length, true); if (n !== null) { e.preventDefault(); sel(n, true); } });
      });
    });

    each("menu", (host) => {
      const tr = host.querySelector('[data-slot="trigger"]'), pn = host.querySelector('[data-slot="panel"]');
      if (!tr || !pn) return;
      host.dataset.kikuMounted = "1";
      const items = Array.from(pn.querySelectorAll('[role="menuitem"]:not([disabled])'));
      let idx = 0;
      const hi = (i) => { idx = i; items.forEach((it, j) => { flag(it, "data-highlighted", j === i); if (j === i) it.focus(); }); };
      const open = () => { flag(pn, "data-open", true); tr.setAttribute("aria-expanded", "true"); clamp(pn, pn); if (items.length) hi(0); };
      const close = (rf) => { flag(pn, "data-open", false); tr.setAttribute("aria-expanded", "false"); items.forEach((it) => it.removeAttribute("data-highlighted")); if (rf) tr.focus(); };
      tr.addEventListener("click", () => (pn.hasAttribute("data-open") ? close(true) : open()));
      pn.addEventListener("keydown", (e) => {
        if (e.key === "Escape") { e.preventDefault(); close(true); return; }
        const n = roving(e.key, idx, items.length, false);
        if (n !== null) { e.preventDefault(); hi(n); }
      });
      document.addEventListener("click", (e) => { if (pn.hasAttribute("data-open") && !host.contains(e.target)) close(false); });
    });

    each("accordion", (host) => {
      host.dataset.kikuMounted = "1";
      const trigs = Array.from(host.querySelectorAll('[data-slot="trigger"]'));
      trigs.forEach((tr, i) => {
        tr.addEventListener("click", () => {
          const next = tr.getAttribute("aria-expanded") !== "true";
          tr.setAttribute("aria-expanded", next ? "true" : "false");
          const p = tr.getAttribute("aria-controls") ? document.getElementById(tr.getAttribute("aria-controls")) : null;
          if (p) { flag(p, "data-open", next); flag(p, "hidden", !next); }
        });
        tr.addEventListener("keydown", (e) => { const n = roving(e.key, i, trigs.length, false); if (n !== null) { e.preventDefault(); trigs[n]?.focus(); } });
      });
    });

    each("toast", (host) => {
      host.dataset.kikuMounted = "1";
      const it = host.querySelector('[data-slot="item"]'), cl = host.querySelector('[data-slot="close"]');
      const hide = () => { flag(it, "data-open", false); flag(it, "hidden", true); };
      if (it && cl) cl.addEventListener("click", hide);
      host.addEventListener("keydown", (e) => { if (e.key === "Escape" && it?.hasAttribute("data-open")) hide(); });
    });

    each("switch", (host) => {
      host.dataset.kikuMounted = "1";
      const c = host.querySelector('[data-slot="control"]') || host.querySelector('[role="switch"]');
      if (!c) return;
      const tog = () => {
        if (c.hasAttribute("disabled") || c.getAttribute("aria-disabled") === "true") return;
        const next = c.getAttribute("aria-checked") !== "true";
        c.setAttribute("aria-checked", next ? "true" : "false"); flag(c, "data-checked", next);
      };
      c.addEventListener("click", tog);
      if (c.tagName !== "BUTTON") c.addEventListener("keydown", (e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); tog(); } });
    });

    each("tooltip", (host) => {
      host.dataset.kikuMounted = "1";
      const anc = host.querySelector('[data-slot="anchor"]'), pn = host.querySelector('[data-slot="panel"]');
      if (!anc || !pn) return;
      const show = () => place(anc, pn, 8), hide = () => flag(pn, "data-open", false);
      anc.addEventListener("mouseenter", show); anc.addEventListener("focus", show);
      anc.addEventListener("mouseleave", hide); anc.addEventListener("blur", hide);
      anc.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });
    });

    each("select", (host) => {
      const tr = host.querySelector('[data-slot="trigger"]'), pn = host.querySelector('[data-slot="panel"]');
      if (!tr || !pn) return;
      host.dataset.kikuMounted = "1";
      const opts = Array.from(pn.querySelectorAll('[role="option"], [data-slot="item"]'));
      let hiIdx = Math.max(0, opts.findIndex((o) => o.getAttribute("aria-selected") === "true" || o.hasAttribute("data-selected")));
      const hi = (i) => { hiIdx = i; opts.forEach((o, j) => flag(o, "data-highlighted", j === i)); opts[i]?.focus(); };
      const close = (rf) => { flag(pn, "data-open", false); tr.setAttribute("aria-expanded", "false"); flag(tr, "data-popup-open", false); if (rf) tr.focus(); };
      const pick = (i) => {
        const ch = opts[i]; if (!ch) return;
        const val = ch.getAttribute("data-value") ?? (ch.textContent || "").trim();
        opts.forEach((o, j) => { o.setAttribute("aria-selected", j === i ? "true" : "false"); flag(o, "data-selected", j === i); });
        const vs = tr.querySelector('[data-slot="value"]');
        if (vs) vs.textContent = (ch.textContent || "").trim(); else if (!tr.children.length) tr.textContent = (ch.textContent || "").trim();
        host.setAttribute("data-value", val); close(true);
        if (typeof CustomEvent === "function") host.dispatchEvent(new CustomEvent("kiku:change", { bubbles: true, detail: { role: "select", value: val } }));
      };
      tr.addEventListener("click", () => { if (pn.hasAttribute("data-open")) close(false); else { place(tr, pn, 4); tr.setAttribute("aria-expanded", "true"); flag(tr, "data-popup-open", true); if (opts.length) hi(hiIdx >= 0 ? hiIdx : 0); } });
      opts.forEach((o, i) => o.addEventListener("click", () => pick(i)));
      pn.addEventListener("keydown", (e) => {
        if (e.key === "Escape") { e.stopPropagation(); close(true); return; }
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(hiIdx); return; }
        const n = roving(e.key, hiIdx, opts.length, false);
        if (n !== null) { e.preventDefault(); hi(n); }
      });
      document.addEventListener("click", (e) => { if (pn.hasAttribute("data-open") && !host.contains(e.target)) close(false); });
    });

    each("combobox", (host) => {
      const inp = host.querySelector('[data-slot="input"]') || host.querySelector("input"), pn = host.querySelector('[data-slot="panel"]');
      if (!inp || !pn) return;
      host.dataset.kikuMounted = "1";
      const all = Array.from(pn.querySelectorAll('[role="option"], [data-slot="option"], [data-slot="item"]')), em = pn.querySelector('[data-slot="empty"]');
      let hiIdx = -1;
      const vis = () => all.filter((o) => !o.hasAttribute("hidden"));
      const hi = (i) => {
        const v = vis(); all.forEach((o) => o.removeAttribute("data-highlighted"));
        if (!v.length || i < 0 || i >= v.length) { hiIdx = -1; inp.removeAttribute("aria-activedescendant"); return; }
        hiIdx = i; v[i].setAttribute("data-highlighted", ""); if (v[i].id) inp.setAttribute("aria-activedescendant", v[i].id);
      };
      const filter = (q) => {
        const n = (q || "").trim().toLowerCase(); let shown = 0;
        for (const o of all) { const ok = !n || ((o.textContent || "") + " " + (o.getAttribute("data-value") || "")).toLowerCase().includes(n); flag(o, "hidden", !ok); if (ok) shown++; }
        if (em) flag(em, "hidden", shown > 0);
        hi(shown > 0 ? 0 : -1);
      };
      const open = () => { place(inp, pn, 4); inp.setAttribute("aria-expanded", "true"); if (vis().length && hiIdx < 0) hi(0); };
      const close = () => { flag(pn, "data-open", false); inp.setAttribute("aria-expanded", "false"); inp.removeAttribute("aria-activedescendant"); };
      const choose = (o) => {
        if (!o) return;
        const val = o.getAttribute("data-value") || (o.textContent || "").trim();
        all.forEach((x) => { x.setAttribute("aria-selected", x === o ? "true" : "false"); flag(x, "data-selected", x === o); });
        inp.value = (o.textContent || "").trim(); host.setAttribute("data-value", val); close(); inp.focus();
      };
      inp.addEventListener("click", open);
      inp.addEventListener("input", () => { filter(inp.value); open(); });
      inp.addEventListener("keydown", (e) => {
        const v = vis();
        if (e.key === "ArrowDown") { e.preventDefault(); !pn.hasAttribute("data-open") ? open() : v.length && hi((hiIdx + 1) % v.length); }
        else if (e.key === "ArrowUp" && v.length) { e.preventDefault(); hi((hiIdx - 1 + v.length) % v.length); }
        else if (e.key === "Enter" && pn.hasAttribute("data-open") && hiIdx >= 0 && v[hiIdx]) { e.preventDefault(); choose(v[hiIdx]); }
        else if (e.key === "Escape" && pn.hasAttribute("data-open")) { e.preventDefault(); e.stopPropagation(); close(); }
      });
      all.forEach((o) => o.addEventListener("click", () => choose(o)));
      document.addEventListener("click", (e) => { if (pn.hasAttribute("data-open") && !host.contains(e.target)) close(); });
    });
  }

  window.__kikuMountPrimitives = mountKikuPrimitives;
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => mountKikuPrimitives(document));
  else mountKikuPrimitives(document);
})();
`;
