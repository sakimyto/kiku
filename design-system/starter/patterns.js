// SPDX-License-Identifier: MIT
// Native details needs no script. Automatic-activation tabs, modal focus trap, menus, switches, and live lint preview.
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

for (const opener of document.querySelectorAll('button[aria-haspopup="dialog"][aria-controls]')) {
  const dialog = document.getElementById(opener.getAttribute("aria-controls"));
  if (!(dialog instanceof HTMLDialogElement)) continue;
  opener.addEventListener("click", () => {
    if (!dialog.open) dialog.showModal();
  });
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
      opener.focus();
    }
  });
}

for (const menuRoot of document.querySelectorAll("[data-reference-menu]")) {
  const trigger = menuRoot.querySelector('button[aria-haspopup="menu"][aria-controls]');
  const menu = trigger && document.getElementById(trigger.getAttribute("aria-controls"));
  if (!trigger || !menu) continue;
  const items = [...menu.querySelectorAll('[role="menuitem"]')];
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
