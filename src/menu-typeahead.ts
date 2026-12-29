// SPDX-License-Identifier: MIT
import type { Page } from "playwright-core";

// Typeahead is optional. Require positive evidence of a working search first,
// then a second match on the hidden prefix before blaming a missed name.
export async function probeMenuTypeahead(page: Page, opener: string, panel: string, remaining: () => number) {
  const session = await page.evaluateHandle(({ opener, panel }) => {
    const probe = window.__kikuProbe;
    const trigger = probe.queryComposed(opener);
    const menu = probe.queryComposed(panel);
    if (!(trigger instanceof HTMLButtonElement) || !(menu instanceof HTMLElement) ||
        !menu.matches('[role="menu"][tabindex="0"]') || !menu.id ||
        menu.children.length < 3 || menu.children.length > 30 ||
        !menu.querySelector(':scope > [role="menuitem"] > span[aria-hidden="true"]')) return;
    const rows = Array.from(menu.children);
    const unavailable = ':disabled, [inert], [aria-busy="true" i], [aria-disabled="true" i], [aria-keyshortcuts]';
    const read = (row: Element) => {
      if (!(row instanceof HTMLElement) || !row.matches('[role="menuitem"]') ||
          !row.id || document.getElementById(row.id) !== row || !row.getClientRects().length ||
          row.closest(unavailable + ', [aria-hidden="true" i]') || row.isContentEditable ||
          row.matches("[aria-label], [aria-labelledby], [accesskey], [data-text-value]") ||
          getComputedStyle(row).visibility !== "visible") return;
      const mark = row.firstElementChild;
      if (mark && (row.children.length !== 1 || !mark.matches('span[aria-hidden="true"]') ||
          mark.children.length || Array.from(row.childNodes).some(n =>
            n.nodeType === Node.TEXT_NODE && n.textContent?.trim() &&
            (n.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING)))) return;
      const prefix = mark?.textContent?.trim().toLowerCase() ?? "";
      const name = Array.from(row.childNodes).filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join("").trim();
      if (!/^[a-z]/i.test(name) || (mark && !/^[a-z]$/.test(prefix))) return;
      return { prefix, name, key: name[0]!.toLowerCase(), id: row.id };
    };
    const names = rows.map(read);
    if (names.some(n => !n)) return;
    const signatures = names.map(n => JSON.stringify(n));
    const active = () => rows.findIndex(row => row.id === menu.getAttribute("aria-activedescendant"));
    const target = names.findIndex(n => n?.prefix);
    const witness = names.findIndex((n, i) => !n?.prefix && i !== active());
    if (target < 0 || witness < 0 || names.filter(n => n?.prefix).length !== 1) return;
    const keys = [names[witness]!.key, names[target]!.key, names[target]!.prefix];
    if (!keys.every(k => names.reduce((n, item) => n + Number(item!.key === k) + Number(item!.prefix === k), 0) === 1)) return;
    const valid = () => document.activeElement === menu && !menu.isContentEditable &&
      trigger === probe.queryComposed(opener) && menu === probe.queryComposed(panel) &&
      trigger.getAttribute("aria-controls") === menu.id && trigger.getAttribute("aria-expanded") === "true" &&
      !menu.closest(unavailable) && !trigger.closest(unavailable) &&
      rows.length === menu.children.length && rows.every((row, i) =>
        row === menu.children[i] && JSON.stringify(read(row)) === signatures[i]);
    const initial = active();
    if (initial < 0 || !valid()) return;
    let received = false;
    let step = 0;
    const capture = (e: KeyboardEvent) => {
      if (e.isTrusted && e.key === keys[step] && e.target === menu && valid()) received = true;
    };
    return {
      // Compare both target keys. The unrelated positive control can vary
      // with the initial highlight. Only a digest reaches a recording.
      item: JSON.stringify([names[target]!.id, names[target]!.key, names[target]!.prefix]),
      begin(i: number) {
        if (!valid() || active() !== (i === 0 ? initial : witness)) return;
        received = false;
        step = i;
        window.__kikuKeyProbeControl?.("start");
        window.addEventListener("keydown", capture, true);
        return keys[i];
      },
      read() {
        if (!received || !valid() || window.__kikuKeyProbeControl?.("read").pending !== 0) return;
        return active() === target ? "target" : active() === witness ? "witness" : undefined;
      },
      stop() {
        window.removeEventListener("keydown", capture, true);
        window.__kikuKeyProbeControl?.("stop");
      },
    };
  }, { opener, panel });
  try {
    const item = await session.evaluate(s => s?.item);
    if (!item) return;
    for (let i = 0; i < 3; i++) {
      if (remaining() < 800) return;
      const key = await session.evaluate((s, i) => s?.begin(i), i);
      if (!key) return;
      await page.keyboard.press(key);
      await page.evaluate(() => window.__kikuKeyProbeControl?.("seal"));
      // Let the single-character search buffer expire before the next input.
      await page.waitForTimeout(450);
      const result = await session.evaluate(s => {
        const outcome = s?.read();
        s?.stop();
        return outcome;
      });
      if (!result || (i === 0 && result !== "witness")) return;
      if (result === "target") return { item, broken: i === 2 };
    }
  } finally {
    await session.evaluate(s => s?.stop()).catch(() => {});
    await session.dispose();
  }
}
