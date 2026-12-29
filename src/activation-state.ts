// SPDX-License-Identifier: MIT
import type { JSHandle } from "playwright-core";

export interface ActivationResult {
  broken: boolean;
  target: string;
  context: string;
}

export type ActivationOutcome =
  | ({ status: "tested" } & ActivationResult)
  | { status: "skipped" }
  | { status: "incomplete"; budgetExhausted: boolean };

interface ActivationSession {
  read(): ActivationResult | "opening" | "settling" | undefined;
}

// A positive signal can finish the check early. A failure must persist across
// frames, including updates scheduled without a timer or a Web Animation.
export function settleActivation(
  session: JSHandle<ActivationSession | undefined>, remaining: () => number, toggle = false,
): Promise<ActivationOutcome> {
  return session.evaluate(async (probe, { available, toggle }): Promise<ActivationOutcome> => {
    if (!probe) return { status: "skipped" };
    window.__kikuKeyProbeControl?.("seal");
    const start = performance.now();
    const limit = Math.min(750, available);
    let quietSince = 0;
    let visibleSince = 0;
    do {
      const elapsed = performance.now() - start;
      if (elapsed >= limit) break;
      const result = probe.read();
      const pending = window.__kikuKeyProbeControl?.("read").pending;
      if (result === "opening") {
        if (elapsed >= 400 && !pending) return { status: "skipped" };
        visibleSince = elapsed;
      } else if (result && result !== "settling" && !result.broken && (!toggle || (elapsed >= 100 && !pending))) {
        return { status: "tested", ...result };
      } else if (pending || result === "settling") {
        quietSince = elapsed;
      } else if (!result) {
        return { status: "skipped" };
      } else if (elapsed - visibleSince >= 400 && elapsed - quietSince >= 100) {
        return { status: "tested", ...result };
      }
      await new Promise<void>(resolve => {
        const timeout = setTimeout(() => {
          cancelAnimationFrame(frame);
          resolve();
        }, Math.min(75, limit - elapsed));
        const sample = () => {
          if (performance.now() - start - elapsed < 48) frame = requestAnimationFrame(sample);
          else {
            clearTimeout(timeout);
            resolve();
          }
        };
        let frame = requestAnimationFrame(sample);
      });
    } while (true);
    return { status: "incomplete", budgetExhausted: available <= 750 };
  }, { available: remaining(), toggle });
}
