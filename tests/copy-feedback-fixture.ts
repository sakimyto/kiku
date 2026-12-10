import { expect } from "bun:test";
import type { Locator } from "playwright-core";

/** Settle two real click handlers in reverse order without waiting on wall-clock timing. */
export async function expectLatestCopyResult(button: Locator, statusSelector: string, success: string, failure: string) {
  for (const latestSucceeded of [false, true]) {
    const snapshots = await button.evaluate(async (el, { statusSelector, latestSucceeded }) => {
      if (!(el instanceof HTMLButtonElement)) throw new Error("Expected a copy button");
      const status = document.querySelector(statusSelector);
      if (!status) throw new Error("Missing copy status");
      const writes: ((ok: boolean) => void)[] = [];
      const clipboard = navigator.clipboard;
      const original = Object.getOwnPropertyDescriptor(clipboard, "writeText");
      const snapshot = () => ({ message: status.textContent, state: el.getAttribute("data-copy-state") });
      Object.defineProperty(clipboard, "writeText", {
        configurable: true,
        value: () => new Promise<void>((resolve, reject) => writes.push(ok => {
          if (ok) resolve();
          else reject(new Error("Clipboard denied"));
        })),
      });
      try {
        el.click();
        el.click();
        if (writes.length !== 2) throw new Error("Both clipboard writes must be pending");
        writes[1]!(latestSucceeded);
        await Promise.resolve();
        const latest = snapshot();
        writes[0]!(!latestSucceeded);
        await Promise.resolve();
        return [latest, snapshot()];
      } finally {
        if (original) Object.defineProperty(clipboard, "writeText", original);
        else Reflect.deleteProperty(clipboard, "writeText");
      }
    }, { statusSelector, latestSucceeded });
    const expected = { message: latestSucceeded ? success : failure, state: latestSucceeded ? "copied" : null };
    expect(snapshots, latestSucceeded ? "late failure must be ignored" : "late success must be ignored")
      .toEqual([expected, expected]);
  }
}
