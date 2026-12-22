// SPDX-License-Identifier: MIT
import type { PanelTrace } from "./trace.ts";
export type Verdict = {
  readonly code: string;
  readonly state: "violated" | "held" | "unknown";
  readonly at?: number;
  readonly reason?: string;
};
const GRACE = 34;

/** Pure. Same trace in, same verdicts out. */
export function judge(tr: PanelTrace, CAP = 350): Verdict[] {
  const codes = ["FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE", "ESCAPE_NOT_CLOSED", "FOCUS_NOT_RESTORED"];
  if (tr.unknown) return codes.map(code => ({ code, state: "unknown", reason: tr.unknown! }));
  const dialog = tr.role === "dialog" || tr.role === "alertdialog",
    out: Verdict[] = [];
  const say = (code: string, bad: boolean, at?: number) =>
    out.push({ code, state: bad ? "violated" : "held", ...(at === undefined ? {} : { at }) });
  if (dialog) say("FOCUS_NOT_MOVED_IN", tr.entry !== "inside");
  // No key was pressed, so nothing was observed: that is unknown, never held.
  const steps = [...tr.backward, ...tr.forward];
  if (tr.modal && tr.entry === "inside")
    out.push(
      steps.length
        ? { code: "FOCUS_TRAP_ESCAPE", state: steps.some(f => f !== "inside") ? "violated" : "held" }
        : { code: "FOCUS_TRAP_ESCAPE", state: "unknown", reason: "no-key-pressed" },
    );
  const closed = tr.escape.find(f => !f.open);
  const inTime =
    !!closed && (closed.t <= GRACE || (closed.t <= CAP && tr.paintChangedAt !== null && tr.paintChangedAt <= closed.t));
  say("ESCAPE_NOT_CLOSED", !inTime, closed?.t);
  if (inTime) {
    const back = tr.escape.find(f => f.focus === "trigger");
    say("FOCUS_NOT_RESTORED", !back, back?.t);
  }
  return out;
}
