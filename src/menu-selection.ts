import type { Browser, Locator, Page } from "playwright-core";
import { setTimeout as delay } from "node:timers/promises";
import { requireHttpUrl } from "./oracle.ts";
import { Inconclusive, recheckMs, requireEvidence, withProbePage } from "./probe-page.ts";

function same(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((key, i) => key === b[i]);
}

async function selection(menu: Locator) {
  const items = await menu.getByRole("menuitemcheckbox").evaluateAll(nodes => nodes.map(el => {
    const refs = el.getAttribute("aria-labelledby")?.trim().split(/\s+/);
    const labelled = refs?.map(id => el.ownerDocument.getElementById(id)?.textContent ?? "").join(" ");
    return {
      name: (labelled || el.getAttribute("aria-label") || (el as HTMLElement).innerText || "").trim().replace(/\s+/g, " "),
      checked: el.getAttribute("aria-checked"),
      disabled: !!el.closest('[aria-disabled="true"],:disabled'),
    };
  }));
  requireEvidence(items.length && items.every(it => it.name && (it.checked === "true" || it.checked === "false")),
    "checkbox-state-unavailable");
  const names = items.map(item => item.name).sort();
  requireEvidence(new Set(names).size === names.length, "ambiguous-item-names");
  return { names, checked: items.filter(it => it.checked === "true").map(it => it.name).sort(),
    candidate: items.find(it => !it.disabled && it.checked === "false")?.name };
}

async function readDismissal(page: Page, selector: string, key: "Tab" | "Escape", deadline: number) {
  const trigger = page.locator(selector);
  await trigger.first().waitFor({ state: "visible" });
  requireEvidence(await trigger.count() === 1, "ambiguous-trigger");
  requireEvidence(["true", "menu"].includes(await trigger.getAttribute("aria-haspopup") ?? ""), "not-a-menu-trigger");
  const menu = page.getByRole("menu");
  const open = async () => {
    requireEvidence(await menu.count() === 0, "menu-already-open");
    await trigger.click();
    await menu.first().waitFor({ state: "visible" });
    requireEvidence(await menu.count() === 1, "ambiguous-menu");
    const controls = await trigger.getAttribute("aria-controls");
    if (controls) {
      requireEvidence(await menu.evaluate((el, ids) => ids.split(/\s+/).some(id =>
        el.ownerDocument.getElementById(id)?.contains(el)), controls), "unrelated-menu");
    }
  };
  await open();
  const initial = await selection(menu);
  const added = initial.candidate;
  requireEvidence(added, "no-unchecked-item");
  const option = menu.getByRole("menuitemcheckbox", { name: added, exact: true });
  requireEvidence(await option.count() === 1, "ambiguous-option");
  await option.click();
  if (await menu.count() === 0) await open();
  await page.keyboard.press("ArrowDown");
  const before = await selection(menu);
  requireEvidence(same(initial.names, before.names) && same([...initial.checked, added].sort(), before.checked),
    "selection-change-unconfirmed");

  // Check where the trusted key actually arrived, including a menu rendered in a portal.
  const event = await menu.evaluateHandle((node, key) => {
    const receipt = { delivered: false };
    window.addEventListener("keydown", e => {
      receipt.delivered = e.isTrusted && e.key === key && e.composedPath().includes(node);
    }, { once: true, capture: true });
    return receipt;
  }, key);
  await page.keyboard.press(key);
  requireEvidence((await event.jsonValue()).delivered, "dismissal-key-unconfirmed");
  await menu.waitFor({ state: "hidden" });
  await open();
  const after = await selection(menu);
  // A menu may render unchecked defaults before restoring its state.
  requireEvidence(deadline - performance.now() >= recheckMs, "budget-exhausted");
  await delay(recheckMs);
  requireEvidence(await menu.count() === 1, "reopened-menu-unavailable");
  const settled = await selection(menu);
  requireEvidence(same(after.names, settled.names) && same(after.checked, settled.checked), "selection-changing-on-reopen");
  requireEvidence(same(before.names, after.names), "items-changed");
  return { names: before.names, initial: initial.checked, added, before: before.checked, after: after.checked };
}

function observe(browser: Browser, url: string, selector: string, key: "Tab" | "Escape", deadline: number) {
  return withProbePage(browser, url, deadline, page => readDismissal(page, selector, key, deadline));
}

type SelectionResult =
  | { verdict: "inconclusive"; reason: string }
  | { verdict: "retained" | "lost"; before: number; tab: number; escape: number; lost: string[] };

/** Measure checked items on reopen, with an independent Tab dismissal as the control. */
export async function probeMenuSelection(browser: Browser, input: string, target: string, budgetMs: number): Promise<SelectionResult> {
  const url = requireHttpUrl(input).href;
  const deadline = performance.now() + budgetMs;
  try {
    const tab = await observe(browser, url, target, "Tab", deadline);
    requireEvidence(same(tab.before, tab.after), "tab-reset-selection");
    const escape = await observe(browser, url, target, "Escape", deadline);
    requireEvidence(same(tab.names, escape.names) && same(tab.initial, escape.initial) &&
      tab.added === escape.added && same(tab.before, escape.before), "starting-state-differs");
    requireEvidence(escape.after.every(name => escape.before.includes(name)), "unexpected-new-selection");
    const lost = escape.before.filter(name => !escape.after.includes(name));
    return { verdict: lost.length ? "lost" : "retained", before: escape.before.length,
      tab: tab.after.length, escape: escape.after.length, lost };
  } catch (error) {
    if (error instanceof Inconclusive) return { verdict: "inconclusive", reason: error.message };
    throw error;
  }
}
