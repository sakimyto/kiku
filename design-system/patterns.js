// SPDX-License-Identifier: MIT
// Native details needs no script. Automatic-activation tabs have no network latency.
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
  // Escape is native. Keep Tab at either edge inside the top-layer dialog.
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
