// SPDX-License-Identifier: MIT
import type { Frame, PanelTrace } from "./trace.ts";

export type Verdict = {
  readonly code: string;
  readonly state: "violated" | "held" | "unknown";
  readonly reason?: string;
};
const GRACE = 34;
const FOCUS_CAP = 500;
const MIN_PIXELS = 3;
/** A panel can come back, so it counts as closed only after it stayed closed this long. */
const HOLD = 100;

/** The true time of an event lies between these two. */
const span = (f: Frame) => [f.t - f.early, f.t + f.later] as const;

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
    if (!steps.length) unsure("FOCUS_TRAP_ESCAPE", "no-key-pressed");
    else {
      const left = steps.some(f => f !== "inside");
      say("FOCUS_TRAP_ESCAPE", left);
    }
  }

  // Closed means closed for good, so a panel that comes back has not closed.
  let closed: Frame | null = null;
  for (const f of tr.escape) closed = f.open === false ? (closed ?? f) : null;
  const close = (() => {
    if (tr.escape.some(f => f.open === null)) return "panel-replaced";
    if (tr.clock === "owned" && tr.requests && closed?.t !== 0) return "waited-on-network";
    if (!closed) return tr.watchedMs < CAP ? "stopped-watching" : false;
    const [from, to] = span(closed);
    if (from > CAP) return false;
    if (tr.watchedMs - closed.t < HOLD) return "stopped-watching";
    if (to > CAP) return closed.later ? "page-blocked" : "too-close-to-call";
    if (to <= GRACE) return true;
    const { status, why, samples } = tr.paint;
    if (samples.some(p => p.t <= closed.t && p.changed.slice(1).reduce((a, b) => a + b) >= MIN_PIXELS)) return true;
    if (status !== "all") return why ?? "paint-undersampled";
    return from > GRACE ? false : "too-close-to-call";
  })();
  if (typeof close === "string") unsure("ESCAPE_NOT_CLOSED", close);
  else say("ESCAPE_NOT_CLOSED", !close);

  if (close === true) {
    const back = tr.escape.find(f => f.focus === "trigger");
    if (back && span(back)[1] <= FOCUS_CAP) say("FOCUS_NOT_RESTORED", false);
    else if (back && span(back)[0] <= FOCUS_CAP) unsure("FOCUS_NOT_RESTORED", "too-close-to-call");
    else if (tr.escape.at(-1)!.focus === "unclear") unsure("FOCUS_NOT_RESTORED", "trigger-replaced");
    else if (tr.watchedMs < FOCUS_CAP) unsure("FOCUS_NOT_RESTORED", "stopped-watching");
    else say("FOCUS_NOT_RESTORED", true);
  }
  return out;
}

/** How much later a real close may come than the page asked: up to a frame to start, a frame to end, and timer slack. */
const DRIFT = 2 * (1000 / 60) + 8;

/**
 * The untouched page decides. The owned clock only answers what real time left open,
 * and only when both saw the panel close at the same time.
 */
export function combine(real: PanelTrace, owned: PanelTrace | null, CAP = 350): Verdict[] {
  const first = judge(real, CAP);
  if (!owned || !first.some(v => v.state === "unknown")) return first;
  const at = real.escape.find(f => f.open === false),
    then = owned.escape.find(f => f.open === false);
  const late = at && then ? at.t - then.t : at || then ? Infinity : 0;
  const agree = !real.unknown && late <= DRIFT && late >= -1000 / 60;
  const second = judge(owned, CAP);
  const backed = (code: string): Verdict | undefined => {
    const v = second.find(x => x.code === code);
    return agree || !v || v.state === "unknown" ? v : { code, state: "unknown", reason: "clocks-disagree" };
  };
  const out = first.map(v => (v.state === "unknown" ? (backed(v.code) ?? v) : v));
  // A rule that applies only once the panel has closed may first appear in the second trace.
  return agree ? [...out, ...second.filter(w => !out.some(v => v.code === w.code))] : out;
}
