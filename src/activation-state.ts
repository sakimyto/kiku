// SPDX-License-Identifier: MIT
import type { Page } from "playwright-core";

export interface ActivationResult {
  broken: boolean;
  target: string;
  context: string;
}

// A click can enqueue a state update or suppress the mouse event after a tap.
// Pending work at the deadline proves neither a failure nor a repair.
export function settleActivation(page: Page, remaining: () => number, minimumMs = 0) {
  return page.evaluate(async ({ limit, minimumMs }) => {
    window.__kikuKeyProbeControl?.("seal");
    const start = performance.now();
    do {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const elapsed = performance.now() - start;
      if (elapsed >= limit) return false;
      if (elapsed >= minimumMs && window.__kikuKeyProbeControl?.("read").pending === 0) return true;
    } while (true);
  }, { limit: Math.min(850, remaining()), minimumMs });
}
