import type { Browser, Page } from "playwright-core";
import { requireHttpUrl } from "./oracle.ts";
import { Inconclusive, recheckMs, requireEvidence, withProbePage } from "./probe-page.ts";

interface SizeOptions {
  target: string;
  observe: string;
  viewport: { width: number; height: number };
  minHeight?: number;
  budgetMs?: number;
}

async function measure(page: Page, { target, observe, minHeight }: SizeOptions) {
  const trigger = page.locator("css=" + target);
  await trigger.first().waitFor({ state: "visible" });
  requireEvidence(await trigger.count() === 1, "ambiguous-trigger");
  const button = await trigger.elementHandle();
  requireEvidence(await button.evaluate(el =>
    el.matches('button, [role="button"], [role="tab"], summary') && !el.closest("a[href]") &&
    !(el instanceof HTMLButtonElement && el.form && el.type !== "button")), "unsupported-trigger");
  await button.click({ trial: true });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));

  // Keep live text and node identities inside this document. A replacement with
  // the same selector must never validate the original click.
  const probe = await button.evaluateHandle((el, selector) => {
    const attributes = ["aria-selected", "aria-pressed", "aria-expanded", "aria-checked"];
    const nodes = () => document.querySelectorAll(selector);
    let observed = nodes()[0];
    const read = () => {
      const matches = nodes();
      const node = matches[0];
      if (!el.isConnected || matches.length > 1 || (observed && observed !== node)) return null;
      observed ??= node;
      const rect = node?.getBoundingClientRect();
      const size = node && rect?.width && rect.height && node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
        ? { width: rect.width, height: rect.height } : null;
      const regions = node?.querySelectorAll('[role="status"], [aria-live="polite"], [aria-live="assertive"]');
      const message = node?.contains(el) && regions?.length === 1 ? regions[0]!.textContent?.trim() : undefined;
      return { size, message, flags: attributes.map(name => el.getAttribute(name)) };
    };
    const initial = read();
    let delivered = false;
    window.addEventListener("click", event => {
      delivered = event.isTrusted && event.composedPath().includes(el) && JSON.stringify(initial) === JSON.stringify(read());
    }, { capture: true, once: true });
    const evidence = () => {
      const current = read();
      if (!current || !delivered || !initial) return "invalid";
      if (!current.size) return null;
      if (!initial.size) return "revealed";
      const toggled = current.flags.findIndex((flag, i) =>
        (initial.flags[i] === "false" && flag === "true") || (initial.flags[i] === "true" && flag === "false"));
      if (toggled >= 0) return attributes[toggled];
      if (current.message && current.message !== initial.message) return "announcement";
      return null;
    };
    return {
      valid: !!initial, before: initial?.size, evidence,
      async confirm(ms: number) {
        const signal = evidence();
        const sample = read();
        if (!signal || signal === "invalid" || !sample?.size) return null;
        const expected = JSON.stringify(sample);
        const end = performance.now() + ms;
        // A resize can come and go between the two endpoint measurements.
        do {
          await new Promise(requestAnimationFrame);
          if (JSON.stringify(read()) !== expected) return null;
        } while (performance.now() < end);
        return { signal, after: sample.size };
      },
    };
  }, observe);
  const { valid, before } = await probe.evaluate(p => ({ valid: p.valid, before: p.before }));
  requireEvidence(valid && (before || minHeight !== undefined), "baseline-unavailable");
  await button.click();
  const event = await page.waitForFunction(p => p.evidence(), probe);
  requireEvidence(await event.jsonValue() !== "invalid", "interaction-unconfirmed");
  const confirmed = await probe.evaluate((p, ms) => p.confirm(ms), recheckMs);
  requireEvidence(confirmed, "state-changing");
  const { after, signal } = confirmed;
  const met = minHeight === undefined
    ? before?.width === after.width && before.height === after.height
    : after.height >= minHeight;
  const verdict: "met" | "violated" = met ? "met" : "violated";
  return { verdict, signal, before, after, minHeight } as const;
}

export async function probeSize(browser: Browser, input: string, options: SizeOptions) {
  const url = requireHttpUrl(input).href;
  const { width, height } = options.viewport;
  const deadline = performance.now() + (options.budgetMs ?? 5000);
  try {
    return await withProbePage(browser, url, deadline, page => measure(page, options),
      { viewport: { width, height }, allowHash: true });
  } catch (error) {
    if (error instanceof Inconclusive) return { verdict: "inconclusive" as const, reason: error.message };
    throw error;
  }
}
