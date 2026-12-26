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
// A pending hover can deliver interest after Escape dismissed a click preview.
for (const trigger of document.querySelectorAll("button[interestfor][popovertarget]")) {
  const id = trigger.getAttribute("interestfor");
  const preview = byId(id);
  if (!preview || id !== trigger.getAttribute("popovertarget")) continue;
  let dismissed = false;
  preview.addEventListener("beforetoggle", (event) => { dismissed = event.newState === "closed"; });
  preview.addEventListener("interest", (event) => {
    if (dismissed) event.preventDefault();
  });
  const reset = () => { dismissed = false; };
  trigger.addEventListener("pointerenter", reset);
  trigger.addEventListener("focus", reset);
}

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
    if (dialog.open) return;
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
    items[index]?.focus({ preventScroll: true });
  };
  const close = (restoreFocus) => {
    menu.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    items.forEach((item) => {
      item.tabIndex = -1;
      item.removeAttribute("data-highlighted");
    });
    if (restoreFocus) trigger.focus({ preventScroll: true });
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
  if (menuRoot.hasAttribute("data-context-menu")) {
    trigger.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      open();
    });
    trigger.addEventListener("keydown", (event) => {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
        event.preventDefault();
        open();
      }
    });
  }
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
      // Backward Tab returns to the trigger inside menuRoot, so focusout alone cannot dismiss the menu.
      if (event.key === "Escape" || (event.key === "Tab" && event.shiftKey)) {
        event.preventDefault();
        close(true);
        return;
      }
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

const themeToggles = document.querySelectorAll("[data-theme-toggle]");
if (themeToggles.length > 0) {
  const root = document.documentElement;
  const sync = () => {
    const dark = root.dataset.theme === "dark";
    for (const toggle of themeToggles) {
      toggle.setAttribute("aria-pressed", String(dark));
      const label = dark ? toggle.dataset.lightLabel : toggle.dataset.darkLabel;
      if (label) toggle.textContent = label;
    }
  };
  sync();
  new MutationObserver(sync).observe(root, { attributeFilter: ["data-theme"] });
  for (const toggle of themeToggles) toggle.addEventListener("click", () => {
    root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark";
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
      if (list.scrollHeight > list.clientHeight) {
        const listBox = list.getBoundingClientRect();
        const optionBox = option.getBoundingClientRect();
        const scaleY = list.offsetHeight ? listBox.height / list.offsetHeight : 1;
        if (scaleY <= 0) return;
        const top = listBox.top + list.clientTop * scaleY;
        const bottom = top + list.clientHeight * scaleY;
        if (optionBox.top < top) list.scrollTop += (optionBox.top - top) / scaleY;
        else if (optionBox.bottom > bottom) list.scrollTop += (optionBox.bottom - bottom) / scaleY;
      }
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
    if (restore) trigger.focus({ preventScroll: true });
  };
  const open = (key = "Home") => {
    popup.show(true);
    list.focus({ preventScroll: true });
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
    trigger.focus({ preventScroll: true });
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

const copyFeedbackTimers = new WeakMap();
const copyFeedbackRequests = new WeakMap();
function clearCopied(button) {
  clearTimeout(copyFeedbackTimers.get(button));
  copyFeedbackTimers.delete(button);
  delete button.dataset.copyState;
}
async function copyLatest(button, text, status, success, failure) {
  clearCopied(button);
  const request = {};
  copyFeedbackRequests.set(button, request);
  let copied = false;
  try {
    await navigator.clipboard.writeText(text);
    copied = true;
  } catch { /* Only the latest attempt can announce a failure. */ }
  if (copyFeedbackRequests.get(button) !== request) return;
  copyFeedbackRequests.delete(button);
  if (copied) {
    button.dataset.copyState = "copied";
    copyFeedbackTimers.set(button, setTimeout(() => clearCopied(button), 1800));
  }
  if (status) status.textContent = copied ? success : failure;
}

for (const button of document.querySelectorAll("button[data-copy-text]")) {
  const status = byId(button.dataset.copyStatus);
  button.addEventListener("click", () => {
    void copyLatest(button, button.dataset.copyText, status, "Copied to clipboard.", "Could not copy to clipboard.");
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

for (const root of document.querySelectorAll("[data-otp-pin]")) {
  const slots = [...root.querySelectorAll("input")];
  const fillSlots = (index, value) => {
    const digits = value.replace(/[^0-9]/g, "").slice(0, slots.length - index);
    [...digits].forEach((digit, i) => { slots[index + i].value = digit; });
    if (digits.length) {
      const next = slots[Math.min(index + digits.length, slots.length - 1)];
      next.focus();
      next.select();
    }
  };
  slots.forEach((slot, index) => {
    slot.addEventListener("focus", () => slot.select());
    slot.addEventListener("input", (event) => {
      if (event.isComposing) return;
      const value = slot.value;
      slot.value = "";
      fillSlots(index, value);
    });
    slot.addEventListener("paste", (event) => {
      event.preventDefault();
      const pasted = event.clipboardData?.getData("text") ?? "";
      const start = pasted.replace(/[^0-9]/g, "").length === slots.length ? 0 : index;
      fillSlots(start, pasted);
    });
    slot.addEventListener("keydown", (event) => {
      if (event.key === "Backspace" && !slot.value && index > 0) {
        event.preventDefault();
        slots[index - 1].value = "";
        slots[index - 1].focus();
      }
    });
  });
}

function appendRemovable(list, label, remove) {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.className = "k-button k-button--variant-secondary k-button--size-sm";
  button.textContent = `${label} ×`;
  button.setAttribute("aria-label", `Remove ${label}`);
  button.addEventListener("click", remove);
  item.append(button);
  list.append(item);
  return item;
}

for (const root of document.querySelectorAll("[data-tag-input]")) {
  const field = root.querySelector("input");
  const list = root.querySelector("ul");
  const status = root.querySelector('[role="status"]');
  if (!field || !list || !status) continue;
  const tags = new Map();
  function remove(key) {
    const { label, item } = tags.get(key);
    item.remove();
    tags.delete(key);
    status.textContent = `Removed ${label}.`;
    field.focus();
  }
  field.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Backspace" && !field.value && tags.size) {
      event.preventDefault();
      remove([...tags.keys()].at(-1));
    }
    if (event.key !== "Enter" && event.key !== ",") return;
    event.preventDefault();
    const label = field.value.trim();
    if (!label) return;
    const key = label.toLowerCase();
    if (tags.has(key)) {
      status.textContent = `${label} is already added.`;
      return;
    }
    tags.set(key, { label, item: appendRemovable(list, label, () => remove(key)) });
    field.value = "";
    status.textContent = `Added ${label}.`;
  });
}

for (const root of document.querySelectorAll("[data-multi-chips]")) {
  const trigger = root.querySelector("button[popovertarget]");
  const popup = byId(trigger?.getAttribute("popovertarget"));
  const filter = popup?.querySelector("input");
  const list = root.querySelector("ul");
  const listbox = popup?.querySelector('[role="listbox"]');
  const empty = popup?.querySelector("[data-no-options]");
  const status = root.querySelector('[role="status"]');
  if (!trigger || !popup || !filter || !list || !listbox || !empty || !status) continue;
  const options = [...listbox.querySelectorAll('[role="option"]')];
  const selected = new Map();
  const visible = () => options.filter((option) => !option.hidden);
  function setEntryPoint(option) {
    options.forEach((item) => { item.tabIndex = item === option ? 0 : -1; });
  }
  function updateMatches() {
    const query = filter.value.trim().toLowerCase();
    options.forEach((item) => { item.hidden = !item.textContent.toLowerCase().includes(query); });
    const matches = visible();
    empty.hidden = matches.length > 0;
    setEntryPoint(matches.find((item) => selected.has(item)) ?? matches[0]);
  }
  function toggle(option, fromChip = false) {
    const chip = selected.get(option);
    if (chip) {
      option.setAttribute("aria-selected", "false");
      chip.remove();
      selected.delete(option);
      if (fromChip) trigger.focus();
    } else {
      option.setAttribute("aria-selected", "true");
      selected.set(option, appendRemovable(list, option.textContent.trim(), () => toggle(option, true)));
    }
    status.textContent = `${selected.size} selected`;
  }
  popup.addEventListener("beforetoggle", (event) => {
    const open = event.newState === "open";
    trigger.setAttribute("aria-expanded", String(open));
    if (open) {
      filter.value = "";
      updateMatches();
    }
  });
  filter.addEventListener("input", updateMatches);
  filter.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const matches = visible();
    const next = event.key === "ArrowDown" ? matches[0] : matches.at(-1);
    if (!next) return;
    event.preventDefault();
    next.focus();
  });
  options.forEach((option) => {
    option.addEventListener("focus", () => setEntryPoint(option));
    option.addEventListener("click", () => toggle(option));
    option.addEventListener("keydown", (event) => {
      if (event.key === " " || event.key === "Enter") {
        event.preventDefault();
        toggle(option);
      } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        const matches = visible();
        matches[moveIndex(event.key, matches.length, matches.indexOf(option))]?.focus();
      }
    });
  });
  updateMatches();
}

for (const root of document.querySelectorAll("[data-resizable-split]")) {
  const handle = root.querySelector('[role="separator"]');
  if (!handle) continue;
  const min = Number(handle.getAttribute("aria-valuemin"));
  const max = Number(handle.getAttribute("aria-valuemax"));
  const rtl = () => getComputedStyle(root).direction === "rtl";
  function resize(value) {
    const next = Math.min(max, Math.max(min, Math.round(value)));
    handle.setAttribute("aria-valuenow", String(next));
    root.style.setProperty("--split-pos", String(next / 100));
  }
  handle.addEventListener("keydown", (event) => {
    const current = Number(handle.getAttribute("aria-valuenow"));
    const direction = rtl() ? -1 : 1;
    if (event.key === "Home") resize(min);
    else if (event.key === "End") resize(max);
    else if (event.key === "ArrowLeft") resize(current - 5 * direction);
    else if (event.key === "ArrowRight") resize(current + 5 * direction);
    else return;
    event.preventDefault();
  });
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    handle.focus();
    handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener("pointermove", (event) => {
    if (!handle.hasPointerCapture(event.pointerId)) return;
    const bounds = root.getBoundingClientRect();
    const width = handle.getBoundingClientRect().width;
    const available = bounds.width - width;
    const offset = rtl() ? bounds.right - event.clientX : event.clientX - bounds.left;
    if (available > 0) resize((offset - width / 2) / available * 100);
  });
}

for (const root of document.querySelectorAll("[data-inline-edit]")) {
  const trigger = root.querySelector("button");
  const text = trigger?.querySelector("span");
  const label = root.querySelector("label");
  const field = label?.querySelector("input");
  const status = root.querySelector('[role="status"]');
  if (!trigger || !text || !label || !field || !status) continue;
  trigger.addEventListener("click", () => {
    field.value = text.textContent;
    trigger.hidden = true;
    label.hidden = false;
    field.focus();
    field.select();
  });
  field.addEventListener("keydown", (event) => {
    if (event.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
    event.preventDefault();
    if (event.key === "Enter") {
      field.value = field.value.trim();
      if (!field.reportValidity()) return;
      text.textContent = field.value;
      status.textContent = "Title updated.";
    } else status.textContent = "Edit canceled.";
    label.hidden = true;
    trigger.hidden = false;
    trigger.focus();
  });
}

for (const root of document.querySelectorAll("[data-file-dropzone]")) {
  const area = root.querySelector(".k-drop-area");
  const field = area?.querySelector('input[type="file"]');
  const list = root.querySelector("ul");
  const status = root.querySelector('[role="status"]');
  if (!area || !field || !list || !status) continue;
  const attachments = new Map();
  const renderCount = () => {
    status.textContent = `${attachments.size} ${attachments.size === 1 ? "file" : "files"}`;
    const data = new DataTransfer();
    for (const file of attachments.values()) data.items.add(file);
    field.files = data.files;
  };
  const add = (files) => {
    for (const file of files) {
      const key = JSON.stringify([file.name, file.size, file.lastModified]);
      if (attachments.has(key)) continue;
      const item = appendRemovable(list, file.name, () => {
        item.remove();
        attachments.delete(key);
        renderCount();
        field.focus();
      });
      attachments.set(key, file);
    }
    renderCount();
  };
  field.addEventListener("change", () => add(field.files));
  let depth = 0;
  area.addEventListener("dragenter", (event) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    depth++;
    area.setAttribute("data-dragging", "");
  });
  area.addEventListener("dragover", (event) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  });
  area.addEventListener("dragleave", () => {
    depth = Math.max(0, depth - 1);
    if (depth === 0) area.removeAttribute("data-dragging");
  });
  area.addEventListener("drop", (event) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    depth = 0;
    area.removeAttribute("data-dragging");
    add(event.dataTransfer.files);
  });
}

for (const form of document.querySelectorAll("[data-stepper-wizard]")) {
  const panels = [...form.querySelectorAll("[data-wizard-step]")];
  const steps = [...form.querySelectorAll(".k-stepper li")];
  const actions = form.querySelector("[data-wizard-actions]");
  const back = actions?.querySelector("[data-wizard-back]");
  const next = actions?.querySelector('button[type="submit"]');
  const status = form.querySelector('[role="status"]');
  if (!panels.length || steps.length !== panels.length || !back || !next || !status) continue;
  let current = 0;
  function show(index) {
    current = index;
    panels.forEach((panel, i) => { panel.hidden = i !== index; });
    steps.forEach((step, i) => {
      if (i === index) step.setAttribute("aria-current", "step");
      else step.removeAttribute("aria-current");
    });
    back.hidden = index === 0;
    next.textContent = index === panels.length - 1 ? "Finish" : "Next";
    panels[index].querySelector("h4").focus();
  }
  back.addEventListener("click", () => show(current - 1));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (actions.hidden) return;
    const fields = [...panels[current].querySelectorAll("input, select, textarea")];
    if (!fields.every((field) => field.reportValidity())) return;
    if (current < panels.length - 1) show(current + 1);
    else {
      panels[current].hidden = true;
      actions.hidden = true;
      status.textContent = "Setup complete.";
      status.focus();
    }
  });
}

for (const widget of document.querySelectorAll("[data-table-filter]")) {
  const search = widget.querySelector('input[type="search"]');
  const filter = widget.querySelector("select:not([data-layer-filter])");
  const layerFilter = widget.querySelector("select[data-layer-filter]");
  const rows = [...widget.querySelectorAll("tbody tr[data-status]")];
  const empty = widget.querySelector("[data-empty-row]");
  const status = widget.querySelector('[role="status"]');
  if (!search || !filter || !empty || !status) continue;
  const unitSingular = widget.dataset.unitSingular || "service";
  const unitPlural = widget.dataset.unitPlural || "services";
  const update = () => {
    const query = search.value.trim().toLowerCase();
    let count = 0;
    for (const row of rows) {
      const hay = (
        row.dataset.search
        || [...row.cells].filter((cell) => !cell.hasAttribute("data-search-exclude")).map((cell) => cell.textContent).join(" ")
      ).toLowerCase();
      row.hidden = !hay.includes(query)
        || (filter.value !== "" && row.dataset.status !== filter.value)
        || Boolean(layerFilter && layerFilter.value !== "" && row.dataset.layer !== layerFilter.value);
      if (!row.hidden) count++;
    }
    empty.hidden = count !== 0;
    const nextStatus = `${count} ${count === 1 ? unitSingular : unitPlural}`;
    if (status.textContent !== nextStatus) status.textContent = nextStatus;
  };
  search.addEventListener("input", update);
  filter.addEventListener("change", update);
  if (layerFilter) layerFilter.addEventListener("change", update);
  update();
}

for (const widget of document.querySelectorAll("[data-confirm-dialog]")) {
  const trigger = widget.querySelector('[aria-haspopup="dialog"]');
  const dialog = widget.querySelector("dialog");
  const form = dialog.querySelector("form");
  const field = form.querySelector("input");
  const confirm = form.querySelector('button[type="submit"]');
  const status = widget.querySelector('[role="status"]');
  const matches = () => field.value === form.dataset.confirmPhrase;
  trigger.addEventListener("click", () => {
    form.reset();
    confirm.disabled = true;
    status.textContent = "";
  }, { capture: true });
  field.addEventListener("input", () => { confirm.disabled = !matches(); });
  form.addEventListener("submit", (event) => {
    if (matches()) status.textContent = "Deletion confirmed in this example.";
    else event.preventDefault();
  });
}

const dateValue = (date) => [
  date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0"),
].join("-");

for (const widget of document.querySelectorAll("[data-date-range]")) {
  const start = widget.querySelector("[data-start-date]");
  const end = widget.querySelector("[data-end-date]");
  const status = widget.querySelector('[role="status"]');
  const sync = () => {
    start.max = end.value;
    end.min = start.value;
    status.textContent = !start.value || !end.value ? "Choose a start and end date."
      : !start.validity.valid || !end.validity.valid ? "Start date must be on or before end date."
      : `${start.value} to ${end.value}`;
  };
  widget.addEventListener("input", sync);
  for (const button of widget.querySelectorAll("[data-date-preset]")) {
    button.addEventListener("click", () => {
      const today = new Date();
      const year = today.getFullYear();
      const month = today.getMonth();
      const preset = button.dataset.datePreset;
      const quarterStart = month - (month % 3);
      start.value = dateValue(preset === "quarter"
        ? new Date(year, quarterStart, 1)
        : new Date(year, month, today.getDate() - Number(preset) + 1));
      end.value = dateValue(preset === "quarter" ? new Date(year, quarterStart + 3, 0) : today);
      sync();
    });
  }
  sync();
}

for (const widget of document.querySelectorAll("[data-password-toggle]")) {
  const field = widget.querySelector("input");
  const toggle = widget.querySelector("button");
  toggle.addEventListener("click", () => {
    const show = field.type === "password";
    const { selectionStart, selectionEnd, selectionDirection } = field;
    field.type = show ? "text" : "password";
    field.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
    toggle.setAttribute("aria-pressed", String(show));
  });
}

for (const widget of document.querySelectorAll("[data-character-counter]")) {
  const field = widget.querySelector("textarea");
  const status = widget.querySelector("[aria-live]");
  const count = () => {
    const remaining = Math.max(0, field.maxLength - field.value.length);
    status.textContent = `${remaining} ${remaining === 1 ? "character" : "characters"} remaining`;
    status.toggleAttribute("data-near-limit", remaining <= 20);
  };
  field.addEventListener("input", count);
  count();
}

const help = document.querySelector("[data-hotkey-help] dialog");
if (help) {
  document.addEventListener("keydown", (event) => {
    const target = event.target;
    if (event.key !== "?" || event.defaultPrevented || event.isComposing || event.repeat
      || event.altKey || event.ctrlKey || event.metaKey
      || (target instanceof HTMLElement && (target.matches("input, textarea, select") || target.isContentEditable))
      || document.querySelector("dialog:modal")) return;
    event.preventDefault();
    dialogOpeners.set(help, document.activeElement);
    help.showModal();
  });
}

for (const tree of document.querySelectorAll("[data-keyboard-tree]")) {
  const items = [...tree.querySelectorAll('[role="treeitem"]')];
  const status = tree.parentElement.querySelector('[role="status"]');
  const expand = (item, expanded) => {
    item.setAttribute("aria-expanded", String(expanded));
    item.querySelector(':scope > [role="group"]').hidden = !expanded;
  };
  const select = (item) => {
    for (const choice of items) choice.setAttribute("aria-selected", String(choice === item));
    status.textContent = `Selected: ${item.firstElementChild.textContent}`;
  };
  tree.addEventListener("focusin", (event) => {
    if (!items.includes(event.target)) return;
    for (const item of items) item.tabIndex = item === event.target ? 0 : -1;
  });
  tree.addEventListener("click", (event) => {
    const label = event.target.closest('[role="treeitem"] > span');
    if (!label) return;
    const item = label.parentElement;
    item.focus();
    if (item.hasAttribute("aria-expanded")) expand(item, item.getAttribute("aria-expanded") === "false");
    select(item);
  });
  tree.addEventListener("keydown", (event) => {
    const item = event.target;
    if (!items.includes(item)) return;
    const visible = items.filter((candidate) => !candidate.closest("[hidden]"));
    const index = visible.indexOf(item);
    const expanded = item.getAttribute("aria-expanded");
    let next;
    switch (event.key) {
      case "ArrowUp": next = visible[index - 1]; break;
      case "ArrowDown": next = visible[index + 1]; break;
      case "Home": next = visible[0]; break;
      case "End": next = visible.at(-1); break;
      case "ArrowRight":
        if (expanded === "false") expand(item, true);
        if (expanded === "true") next = item.querySelector('[role="treeitem"]');
        break;
      case "ArrowLeft":
        if (expanded === "true") expand(item, false);
        else next = item.parentElement.closest('[role="treeitem"]');
        break;
      case "Enter":
      case " ": select(item); break;
      default: return;
    }
    event.preventDefault();
    next?.focus();
  });
}

for (const widget of document.querySelectorAll("[data-master-detail]")) {
  const items = [...widget.querySelectorAll("button[data-detail]")];
  const heading = widget.querySelector("h4");
  const body = widget.querySelector("p");
  for (const [i, item] of items.entries()) {
    item.addEventListener("focus", () => {
      for (const choice of items) choice.tabIndex = choice === item ? 0 : -1;
    });
    item.addEventListener("click", () => {
      for (const choice of items) choice.removeAttribute("aria-current");
      item.setAttribute("aria-current", "true");
      heading.textContent = item.textContent;
      body.textContent = item.dataset.detail;
    });
    item.addEventListener("keydown", (event) => {
      const index = { ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: items.length - 1 }[event.key];
      if (index === undefined) return;
      event.preventDefault();
      items[index]?.focus();
    });
  }
}

for (const widget of document.querySelectorAll("[data-number-stepper]")) {
  const input = widget.querySelector('input[type="number"]');
  const dec = widget.querySelector("[data-step-dec]");
  const inc = widget.querySelector("[data-step-inc]");
  const status = widget.querySelector('[role="status"]');
  if (!input || !dec || !inc) continue;
  const parsedMin = Number(input.min);
  const parsedMax = Number(input.max);
  const min = input.min !== "" && Number.isFinite(parsedMin) ? parsedMin : 0;
  const max = input.max !== "" && Number.isFinite(parsedMax) ? parsedMax : 100;
  const rawStep = input.step && input.step !== "any" ? Number(input.step) : 1;
  const step = Number.isFinite(rawStep) && rawStep > 0 ? rawStep : 1;
  const decimals = (String(step).split(".")[1] || "").length;
  const unitSingular = widget.dataset.unitSingular || "item";
  const unitPlural = widget.dataset.unitPlural || "items";
  let syncing = false;
  const sync = (next, announce = true, emit = false) => {
    if (syncing) return;
    syncing = true;
    try {
      const raw = Number.isFinite(next) ? next : Number(input.value);
      const bounded = Math.min(max, Math.max(min, Number.isFinite(raw) ? raw : min));
      const clamped = decimals > 0 ? Number(bounded.toFixed(decimals)) : bounded;
      input.value = String(clamped);
      const hitMin = clamped <= min;
      const hitMax = clamped >= max;
      if ((hitMin && document.activeElement === dec) || (hitMax && document.activeElement === inc)) {
        input.focus();
      }
      dec.disabled = hitMin;
      inc.disabled = hitMax;
      if (announce && status) {
        status.textContent = `${clamped} ${clamped === 1 ? unitSingular : unitPlural} selected`;
      }
      if (emit) input.dispatchEvent(new Event("change", { bubbles: true }));
    } finally {
      syncing = false;
    }
  };
  dec.addEventListener("click", () => sync(Number(input.value) - step, true, true));
  inc.addEventListener("click", () => sync(Number(input.value) + step, true, true));
  input.addEventListener("change", () => sync(Number(input.value), true, false));
  sync(Number(input.value), false, false);
}

for (const widget of document.querySelectorAll("[data-collapsible-sidebar]")) {
  const toggle = widget.querySelector("button[aria-controls]");
  if (!toggle) continue;
  const panelId = (toggle.getAttribute("aria-controls") || "").trim().split(/\s+/)[0];
  const panel = panelId ? document.getElementById(panelId) : null;
  const status = widget.querySelector('[role="status"]');
  if (panel) panel.hidden = toggle.getAttribute("aria-expanded") !== "true";
  toggle.addEventListener("click", () => {
    const expanded = toggle.getAttribute("aria-expanded") !== "true";
    toggle.setAttribute("aria-expanded", String(expanded));
    if (panel) panel.hidden = !expanded;
    if (status) status.textContent = expanded ? "Sidebar expanded" : "Sidebar collapsed";
  });
}

for (const widget of document.querySelectorAll("[data-undo-toast]")) {
  const item = widget.querySelector("[data-undo-item]");
  const archive = widget.querySelector("[data-undo-archive]");
  const bar = widget.querySelector("[data-undo-bar]");
  const restore = widget.querySelector("[data-undo-restore]");
  const status = widget.querySelector('[role="status"]');
  if (!item || !archive || !bar || !restore) continue;
  archive.addEventListener("click", () => {
    item.hidden = true;
    bar.hidden = false;
    restore.focus();
    if (status) status.textContent = "Item archived.";
  });
  restore.addEventListener("click", () => {
    bar.hidden = true;
    item.hidden = false;
    archive.focus();
    if (status) status.textContent = "Archive undone.";
  });
}

for (const widget of document.querySelectorAll("[data-reading-progress]")) {
  const scroller = widget.querySelector("[data-reading-scroll]");
  const bar = widget.querySelector("progress");
  const output = widget.querySelector("output");
  if (!scroller || !bar) continue;
  if (!bar.hasAttribute("max")) bar.max = 100;
  const update = () => {
    const maxScroll = scroller.scrollHeight - scroller.clientHeight;
    const pct = maxScroll > 0 ? Math.min(100, Math.max(0, Math.round((scroller.scrollTop / maxScroll) * 100))) : 0;
    const barMax = Number.isFinite(bar.max) && bar.max > 0 ? bar.max : 100;
    bar.value = Number(((pct / 100) * barMax).toFixed(2));
    bar.textContent = `${pct}%`;
    if (output) output.textContent = `${pct}%`;
  };
  scroller.addEventListener("scroll", update, { passive: true });
  update();
}

for (const widget of document.querySelectorAll("[data-copy-code-block]")) {
  const btn = widget.querySelector("[data-copy-code-btn]");
  const src = widget.querySelector("[data-copy-code-src]");
  const status = widget.querySelector('[role="status"]');
  if (!btn || !src) continue;
  btn.addEventListener("click", () => {
    if (status) status.textContent = "";
    void copyLatest(btn, src.textContent ?? "", status, "Copied snippet", "Copy unavailable");
  });
}
