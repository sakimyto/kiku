// SPDX-License-Identifier: MIT
import type { PanelTrace } from "./trace.ts";
export type Verdict = {
  readonly code: string;
  readonly state: "violated" | "held" | "unknown";
  readonly reason?: string;
};
const GRACE = 34;
const MIN_PIXELS = 3;

/** Pure. Same trace in, same verdicts out. */
export function judge(tr: PanelTrace, CAP = 350): Verdict[] {
  const codes = ["FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE", "ESCAPE_NOT_CLOSED", "FOCUS_NOT_RESTORED"];
  if (tr.unknown) return codes.map(code => ({ code, state: "unknown", reason: tr.unknown! }));
  const out: Verdict[] = [];
  const say = (code: string, bad: boolean) => out.push({ code, state: bad ? "violated" : "held" });
  const unsure = (code: string, reason: string) => out.push({ code, state: "unknown", reason });

  if (tr.role === "dialog" || tr.role === "alertdialog") say("FOCUS_NOT_MOVED_IN", tr.entry !== "inside");

  if (tr.modal && tr.entry === "inside") {
    const steps = [...tr.backward, ...tr.forward];
    // No key was pressed, so nothing was observed: that is unknown, never held.
    if (steps.length)
      say(
        "FOCUS_TRAP_ESCAPE",
        steps.some(f => f !== "inside"),
      );
    else unsure("FOCUS_TRAP_ESCAPE", "no-key-pressed");
  }

  const closed = tr.escape.find(f => !f.open);
  const visible = tr.paint.some(
    p => p.t <= (closed?.t ?? 0) && p.changed[1] + p.changed[2] + p.changed[3] + p.changed[4] >= MIN_PIXELS,
  );
  const late = !closed || closed.t > CAP || (closed.t > GRACE && !visible);
  // Real time passed that the owned clock did not count, so the times in this trace are lower bounds.
  if (tr.requests && closed?.t !== 0) unsure("ESCAPE_NOT_CLOSED", "waited-on-network");
  else if (!late && closed.t + tr.blockedMs > CAP) unsure("ESCAPE_NOT_CLOSED", "page-blocked");
  else if (!closed && CAP > tr.watchedMs) unsure("ESCAPE_NOT_CLOSED", "stopped-watching");
  else if (closed && late && closed.t <= CAP && tr.paintSampled === "some")
    unsure("ESCAPE_NOT_CLOSED", "paint-undersampled");
  else {
    say("ESCAPE_NOT_CLOSED", late);
    if (!late) say("FOCUS_NOT_RESTORED", !tr.escape.some(f => f.focus === "trigger"));
  }
  return out;
}
