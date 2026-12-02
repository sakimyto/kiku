// SPDX-License-Identifier: MIT
// Optional behaviors. The native gallery does not depend on this script.
for (const widget of document.querySelectorAll("[data-reference-tabs]")) {
  const tabs = [...widget.querySelectorAll('[role="tab"]')];
  const select = (index) => {
    tabs.forEach((tab, i) => {
      tab.tabIndex = i === index ? 0 : -1;
      tab.setAttribute("aria-selected", String(i === index));
      document.getElementById(tab.getAttribute("aria-controls")).hidden = i !== index;
    });
    tabs[index].focus();
  };
  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => select(i));
    tab.addEventListener("keydown", (event) => {
      const index = {
        ArrowLeft: (i + tabs.length - 1) % tabs.length,
        ArrowRight: (i + 1) % tabs.length,
        Home: 0,
        End: tabs.length - 1,
      }[event.key];
      if (index === undefined) return;
      event.preventDefault();
      select(index);
    });
  });
}

const byId = (id) => id && document.getElementById(id);
const invokerCommands = "commandForElement" in HTMLButtonElement.prototype;
const dialogOpeners = new Map();
for (const opener of document.querySelectorAll('button[command="show-modal"][commandfor], button[aria-haspopup="dialog"][aria-controls]')) {
  const target = byId(opener.getAttribute("commandfor") || opener.getAttribute("aria-controls"));
  if (!(target instanceof HTMLDialogElement)) continue;
  if (!dialogOpeners.has(target)) dialogOpeners.set(target, opener);
  opener.addEventListener("click", (event) => {
    if (event.defaultPrevented || target.open) return;
    dialogOpeners.set(target, opener);
    if (invokerCommands && opener.hasAttribute("commandfor")) return;
    event.preventDefault();
    target.showModal();
  });
}
if (!invokerCommands) {
  for (const closer of document.querySelectorAll('button[command="close"][commandfor]')) {
    closer.addEventListener("click", (event) => {
      const target = byId(closer.getAttribute("commandfor"));
      if (!(target instanceof HTMLDialogElement) || !target.open) return;
      event.preventDefault();
      target.close(closer.value);
    });
  }
}
for (const dialog of dialogOpeners.keys()) {
  dialog.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    const focusable = [...dialog.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')]
      .filter((el) => el.tabIndex >= 0 && !el.matches(":disabled") && el.getClientRects().length);
    const edge = event.shiftKey ? focusable[0] : focusable.at(-1);
    if (document.activeElement !== edge && document.activeElement !== dialog) return;
    event.preventDefault();
    (event.shiftKey ? focusable.at(-1) : focusable[0])?.focus();
  });
  dialog.addEventListener("close", () => {
    if (!document.activeElement || document.activeElement === document.body || dialog.contains(document.activeElement)) {
      dialogOpeners.get(dialog)?.focus();
    }
  });
}

for (const menuRoot of document.querySelectorAll("[data-reference-menu]")) {
  const trigger = menuRoot.querySelector('button[aria-haspopup="menu"][aria-controls]');
  const menu = trigger && document.getElementById(trigger.getAttribute("aria-controls"));
  if (!trigger || !menu) continue;
  const items = [...menu.querySelectorAll('[role="menuitem"]:not(:disabled)')];
  if (!items.length) continue;
  const outputId = menuRoot.dataset.menuOutput;
  const cmdId = menuRoot.dataset.menuCmd;
  const highlight = (index) => {
    items.forEach((item, i) => {
      item.tabIndex = i === index ? 0 : -1;
      if (i === index) item.setAttribute("data-highlighted", "true");
      else item.removeAttribute("data-highlighted");
    });
    items[index]?.focus();
  };
  const close = (restoreFocus) => {
    menu.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    items.forEach((item) => {
      item.tabIndex = -1;
      item.removeAttribute("data-highlighted");
    });
    if (restoreFocus) trigger.focus();
  };
  const open = (index = 0) => {
    menu.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    highlight(index);
  };
  trigger.addEventListener("click", () => {
    if (menu.hidden) open(0);
    else close(false);
  });
  trigger.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") { event.preventDefault(); open(0); }
    else if (event.key === "ArrowUp") { event.preventDefault(); open(items.length - 1); }
    else if (event.key === "Escape" && !menu.hidden) { event.preventDefault(); close(true); }
  });
  items.forEach((item, i) => {
    item.addEventListener("click", () => {
      const out = outputId && document.getElementById(outputId);
      if (out && item.dataset.result) out.textContent = item.dataset.result;
      const cmd = cmdId && document.getElementById(cmdId);
      if (cmd && item.dataset.cmd) cmd.textContent = item.dataset.cmd;
      close(true);
    });
    item.addEventListener("keydown", (event) => {
      if (event.key === "Escape") { event.preventDefault(); close(true); return; }
      const next = {
        ArrowDown: (i + 1) % items.length,
        ArrowUp: (i + items.length - 1) % items.length,
        Home: 0,
        End: items.length - 1,
      }[event.key];
      if (next !== undefined) { event.preventDefault(); highlight(next); }
    });
  });
  menuRoot.addEventListener("focusout", (event) => {
    if (!menu.hidden && !menuRoot.contains(event.relatedTarget)) close(false);
  });
  document.addEventListener("click", (event) => {
    if (!menu.hidden && !menuRoot.contains(event.target)) close(false);
  });
}

for (const sw of document.querySelectorAll('button[role="switch"]')) {
  const apply = (on) => {
    sw.setAttribute("aria-checked", String(on));
    const attr = sw.dataset.htmlAttr;
    const val = sw.dataset.htmlValue || "on";
    if (attr) {
      if (on) document.documentElement.setAttribute(attr, val);
      else document.documentElement.removeAttribute(attr);
    }
    const statusId = sw.dataset.statusTarget;
    const statusEl = statusId && document.getElementById(statusId);
    if (statusEl) statusEl.textContent = on ? (sw.dataset.onText || "ON") : (sw.dataset.offText || "OFF");
  };
  apply(sw.getAttribute("aria-checked") === "true");
  sw.addEventListener("click", () => apply(sw.getAttribute("aria-checked") !== "true"));
}

for (const input of document.querySelectorAll("[data-live-lint]")) {
  const out = document.getElementById(input.dataset.liveLint);
  if (!out) continue;
  const ja = document.documentElement.lang === "ja";
  const evaluate = () => {
    const raw = input.value.trim();
    const tokens = raw.split(/\s+/).filter(Boolean);
    const has = (re) => tokens.some((t) => re.test(t));
    const issues = [];
    const displays = tokens.filter((t) => /^(?:block|inline-block|inline|flex|inline-flex|grid|inline-grid|hidden)$/.test(t));
    if (displays.length > 1) {
      issues.push(ja
        ? `ERROR 衝突: display 指定が重複 (${displays.join(" / ")})`
        : `ERROR conflict: competing display utilities (${displays.join(" / ")})`);
    }
    if (has(/^block$/) && !has(/^(?:flex|inline-flex|grid|inline-grid)$/) && has(/^gap-/)) {
      issues.push(ja
        ? "ERROR 無効 CSS: block 要素に gap-* は効きません"
        : "ERROR inert-css: gap-* has no effect on a block container");
    }
    if (has(/^z-\[\d+\]$/)) {
      issues.push(ja
        ? "WARN 契約外: 任意の z-[...] は layers トークンと衝突します"
        : "WARN policy: arbitrary z-[...] bypasses contract layers");
    }
    if (has(/^(?:bg|text|border)-\[#/)) {
      issues.push(ja
        ? "WARN 契約外: 生カラー指定は明暗コントラスト検査から漏れます"
        : "WARN policy: raw hex utility bypasses light/dark contrast checks");
    }
    if (!tokens.length) {
      out.textContent = ja ? "クラス名を入力すると即座に判定します（例: block flex gap-4）" : "Type classes to inspect (e.g. block flex gap-4)";
      out.dataset.state = "idle";
    } else if (issues.length) {
      out.textContent = issues.join(" · ");
      out.dataset.state = "fail";
    } else {
      out.textContent = ja
        ? `PASS: ${tokens.length} クラスに衝突・無効指定はありません`
        : `PASS: ${tokens.length} utilities checked with no conflicts`;
      out.dataset.state = "pass";
    }
  };
  evaluate();
  input.addEventListener("input", evaluate);
}

for (const toggle of document.querySelectorAll("[data-theme-toggle]")) {
  const sync = () => {
    const dark = document.documentElement.dataset.theme === "dark";
    toggle.setAttribute("aria-pressed", String(dark));
    const label = dark ? toggle.dataset.lightLabel : toggle.dataset.darkLabel;
    if (label) toggle.textContent = label;
  };
  sync();
  toggle.addEventListener("click", () => {
    document.documentElement.dataset.theme =
      document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    sync();
  });
}

function moveIndex(key, length, current) {
  if (!length) return -1;
  if (key === "Home") return 0;
  if (key === "End") return length - 1;
  if (key === "ArrowDown") return (current + 1) % length;
  if (key === "ArrowUp") return current <= 0 ? length - 1 : current - 1;
  return current;
}

function optionPopup(owner, list, focusTarget = owner) {
  const options = [...list.querySelectorAll('[role="option"]')];
  const nativePopover = list.hasAttribute("popover") && typeof list.showPopover === "function";
  let active = null;
  const highlight = (option) => {
    active?.removeAttribute("data-highlighted");
    active = option;
    if (option) {
      option.dataset.highlighted = "true";
      focusTarget.setAttribute("aria-activedescendant", option.id);
      option.scrollIntoView({ block: "nearest", inline: "nearest" });
    } else {
      focusTarget.removeAttribute("aria-activedescendant");
    }
  };
  return {
    options,
    get active() { return active; },
    show(open) {
      if (!open && nativePopover && list.matches(":popover-open")) list.hidePopover();
      list.hidden = !open;
      if (open && nativePopover && !list.matches(":popover-open")) {
        list.showPopover({ source: owner });
      }
      owner.setAttribute("aria-expanded", String(open));
      if (!open) highlight(null);
    },
    highlight,
    move(key) {
      const visible = options.filter((option) => !option.hidden && option.getAttribute("aria-disabled") !== "true");
      highlight(visible[moveIndex(key, visible.length, visible.indexOf(active))] ?? null);
    },
    select(option) {
      for (const item of options) item.setAttribute("aria-selected", String(item === option));
      this.show(false);
    },
    onClick(pick) {
      list.addEventListener("click", (event) => {
        const option = event.target.closest('[role="option"]');
        if (options.includes(option) && option.getAttribute("aria-disabled") !== "true") pick(option);
      });
    },
  };
}

for (const root of document.querySelectorAll("[data-reference-combobox]")) {
  const input = root.querySelector('input[role="combobox"]');
  const list = byId(input?.getAttribute("aria-controls"));
  if (!input || !list) continue;
  const popup = optionPopup(input, list);
  const status = root.querySelector("[data-choice-status]");
  const command = root.closest("[data-reference-command]");
  const normalize = (str) => str.trim().toLocaleLowerCase();
  const filter = (activateFirst = false) => {
    const query = normalize(input.value);
    popup.highlight(null);
    for (const option of popup.options) option.hidden = !normalize(option.textContent).includes(query);
    const any = popup.options.some((option) => !option.hidden);
    popup.show(any);
    if (any && activateFirst) popup.move("Home");
    if (status) status.textContent = any ? "" : "No matching options.";
  };
  const choose = (option) => {
    const label = option.textContent.trim();
    input.value = label;
    popup.select(option);
    if (status) status.textContent = `Selected: ${label}`;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    root.dispatchEvent(new CustomEvent("kiku:choose", {
      bubbles: true, detail: { value: option.dataset.value, label },
    }));
  };
  const clearSelection = () => {
    for (const option of popup.options) option.setAttribute("aria-selected", "false");
  };
  input.addEventListener("input", () => {
    clearSelection();
    filter(Boolean(command));
  });
  if (command) {
    root.closest("dialog")?.addEventListener("beforetoggle", ({ newState }) => {
      popup.show(false);
      if (newState !== "open") return;
      input.value = "";
      clearSelection();
      if (status) status.textContent = "";
    });
  }
  input.addEventListener("click", () => { if (list.hidden) filter(); });
  input.addEventListener("blur", () => popup.show(false));
  list.addEventListener("mousedown", (event) => {
    if (event.target.closest('[role="option"]')) event.preventDefault();
  });
  popup.onClick(choose);
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (list.hidden) filter();
      if (!list.hidden) popup.move(event.key);
    } else if (event.key === "Enter" && popup.active) {
      event.preventDefault();
      choose(popup.active);
    } else if (event.key === "Escape" && !list.hidden) {
      popup.show(false);
      event.preventDefault();
    }
  });
}

for (const root of document.querySelectorAll("[data-reference-select]")) {
  const trigger = root.querySelector('button[aria-haspopup="listbox"]');
  const list = byId(trigger?.getAttribute("aria-controls"));
  const field = root.querySelector("[data-choice-value]");
  if (!trigger || !list) continue;
  const popup = optionPopup(trigger, list, list);
  const close = (restore) => {
    popup.show(false);
    if (restore) trigger.focus();
  };
  const open = (key = "Home") => {
    popup.show(true);
    list.focus();
    const selected = popup.options.find((option) => option.getAttribute("aria-selected") === "true");
    if (selected) popup.highlight(selected);
    else popup.move(key);
  };
  const choose = (option) => {
    if (field) {
      field.value = option.dataset.value ?? option.textContent.trim();
      field.dispatchEvent(new Event("change", { bubbles: true }));
    }
    trigger.textContent = option.textContent.trim();
    popup.select(option);
    trigger.focus();
  };
  trigger.addEventListener("click", () => { if (list.hidden) open(); else close(true); });
  trigger.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    open(event.key === "ArrowUp" ? "End" : "Home");
  });
  list.addEventListener("keydown", (event) => {
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      popup.move(event.key);
    } else if ((event.key === "Enter" || event.key === " ") && popup.active) {
      event.preventDefault();
      choose(popup.active);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    }
  });
  root.addEventListener("focusout", (event) => {
    if (!list.hidden && !root.contains(event.relatedTarget)) close(false);
  });
  document.addEventListener("click", (event) => {
    if (!list.hidden && !root.contains(event.target)) close(false);
  });
  popup.onClick(choose);
}

for (const root of document.querySelectorAll("[data-reference-command]")) {
  const dialog = root.querySelector("dialog");
  const result = root.querySelector("[data-command-result]");
  if (!dialog) continue;
  root.addEventListener("kiku:choose", (event) => {
    if (!dialog.contains(event.target)) return;
    const { value, label } = event.detail;
    dialog.close(value);
    if (result) result.textContent = `${document.documentElement.lang === "ja" ? "実行" : "Ran"}: ${label}`;
    root.dispatchEvent(new CustomEvent("kiku:command", { bubbles: true, detail: { value, label } }));
  });
}

for (const group of document.querySelectorAll("[data-reference-accordion]")) {
  const summaries = [...group.querySelectorAll(":scope > details > summary")];
  group.addEventListener("keydown", (event) => {
    const active = summaries.indexOf(event.target);
    if (active < 0 || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    summaries[moveIndex(event.key, summaries.length, active)]?.focus();
  });
}

for (const trigger of document.querySelectorAll("[data-toast-trigger]")) {
  const region = byId(trigger.dataset.toastTrigger);
  if (!region?.matches("[data-toast-region]")) continue;
  trigger.addEventListener("click", () => {
    const toast = document.createElement("div");
    toast.className = "k-toast";
    const text = document.createElement("span");
    text.textContent = trigger.dataset.toastMessage ?? "";
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.className = "k-button k-button--variant-ghost k-button--size-sm";
    const ja = document.documentElement.lang === "ja";
    dismiss.textContent = ja ? "閉じる" : "Dismiss";
    dismiss.setAttribute("aria-label", `${ja ? "通知を閉じる" : "Dismiss notification"}: ${text.textContent}`);
    dismiss.addEventListener("click", () => {
      const next = toast.nextElementSibling ?? toast.previousElementSibling;
      if (document.activeElement === dismiss) (next?.querySelector("button") ?? trigger).focus();
      toast.remove();
    });
    toast.append(text, dismiss);
    region.append(toast);
  });
}

for (const table of document.querySelectorAll("table[data-sortable-table]")) {
  const headers = [...table.querySelectorAll("thead th")];
  const collator = new Intl.Collator(document.documentElement.lang || undefined, { numeric: true, sensitivity: "base" });
  headers.forEach((header) => {
    const trigger = header.querySelector("button");
    if (!trigger) return;
    trigger.addEventListener("click", () => {
      const ascending = header.getAttribute("aria-sort") !== "ascending";
      for (const cell of headers) cell.removeAttribute("aria-sort");
      header.setAttribute("aria-sort", ascending ? "ascending" : "descending");
      for (const body of table.tBodies) {
        const key = (row) => row.cells[header.cellIndex]?.textContent.trim() ?? "";
        const rows = [...body.rows].sort((a, b) => {
          const left = key(a), right = key(b);
          const result = trigger.dataset.sortType === "number" && Number.isFinite(Number(left)) && Number.isFinite(Number(right))
            ? Number(left) - Number(right) : collator.compare(left, right);
          return ascending ? result : -result;
        });
        body.append(...rows);
      }
    });
  });
}

for (const button of document.querySelectorAll("button[data-copy-text]")) {
  const status = byId(button.dataset.copyStatus);
  button.addEventListener("click", async () => {
    let message;
    try {
      await navigator.clipboard.writeText(button.dataset.copyText);
      message = "Copied to clipboard.";
    } catch {
      message = "Could not copy to clipboard.";
    }
    if (status) status.textContent = message;
  });
}

for (const input of document.querySelectorAll('input[type="range"][data-range-output]')) {
  const output = byId(input.dataset.rangeOutput);
  if (!(output instanceof HTMLOutputElement)) continue;
  const sync = () => { output.value = input.value; };
  input.addEventListener("input", sync);
  input.form?.addEventListener("reset", () => queueMicrotask(sync));
  sync();
}
