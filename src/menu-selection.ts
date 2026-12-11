import type { Browser, BrowserContext, Locator } from "playwright-core";
import { setTimeout as delay } from "node:timers/promises";
import { requireHttpUrl } from "./oracle.ts";

class Inconclusive extends Error {}

function requireEvidence(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Inconclusive(reason);
}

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

const recheckMs = 500;

async function readDismissal(context: BrowserContext, url: string, selector: string, key: "Tab" | "Escape", deadline: number) {
  let blocked = false;
  await context.route("**/*", async route => {
    if (["GET", "HEAD", "OPTIONS"].includes(route.request().method())) return route.continue();
    blocked = true;
    await route.abort();
  });
  await context.routeWebSocket("**/*", socket => { blocked = true; socket.close(); });
  const page = await context.newPage();
  context.setDefaultTimeout(Math.max(1, deadline - performance.now()));
  const response = await page.goto(url, { waitUntil: "domcontentloaded" });
  requireEvidence(response?.ok() && page.url() === url, "target-page-unavailable");
  let navigated = false;
  page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigated = true; });
  page.on("popup", () => { navigated = true; });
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
  requireEvidence(!navigated, "document-changed");
  requireEvidence(!blocked, "blocked-request");
  requireEvidence(same(before.names, after.names), "items-changed");
  return { names: before.names, initial: initial.checked, added, before: before.checked, after: after.checked };
}

async function observe(browser: Browser, url: string, selector: string, key: "Tab" | "Escape", deadline: number) {
  requireEvidence(deadline - performance.now() >= recheckMs, "budget-exhausted");
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce", serviceWorkers: "block" });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const remaining = deadline - performance.now();
    requireEvidence(remaining >= recheckMs, "budget-exhausted");
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Inconclusive("budget-exhausted")), remaining);
    });
    return await Promise.race([readDismissal(context, url, selector, key, deadline), timeout]);
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") throw new Inconclusive("budget-exhausted");
    if (error instanceof Error && /strict mode violation|element is not attached|execution context was destroyed/i.test(error.message)) {
      throw new Inconclusive("target-changed");
    }
    throw error;
  } finally {
    clearTimeout(timer);
    await context.close();
  }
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
