// SPDX-License-Identifier: MIT
import type { Frame, PanelTrace } from "./trace.ts";

export type Verdict = {
  readonly code: string;
  readonly state: "violated" | "held" | "unknown";
  readonly reason?: string;
};
const GRACE = 34;
/** The page has this long after Escape to reach its final state. */
const SETTLED = 500;
const MIN_PIXELS = 3;

/** The true time of an event lies between these two. */
const span = (f: Frame) => [f.t - f.early, f.t + f.later] as const;

/** Pure. Same trace in, same verdicts out. */
export function judge(tr: PanelTrace, CAP = 350): Verdict[] {
  const codes = ["FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE", "ESCAPE_NOT_CLOSED", "FOCUS_NOT_RESTORED"];
  if (tr.unknown) return codes.map(code => ({ code, state: "unknown", reason: tr.unknown! }));
  const out: Verdict[] = [];
  const say = (code: string, bad: boolean) => out.push({ code, state: bad ? "violated" : "held" });
  const unsure = (code: string, reason: string) => out.push({ code, state: "unknown", reason });

  if (tr.role === "dialog" || tr.role === "alertdialog") {
    if (tr.entry !== "inside" && tr.entryWatchedMs < SETTLED) unsure("FOCUS_NOT_MOVED_IN", "stopped-watching");
    else say("FOCUS_NOT_MOVED_IN", tr.entry !== "inside");
  }

  if (tr.modal && tr.entry === "inside") {
    // "Held" needs a walk all the way round in both directions.
    if ([...tr.backward, ...tr.forward].some(f => f !== "inside")) say("FOCUS_TRAP_ESCAPE", true);
    else if (Math.min(tr.backward.length, tr.forward.length) <= tr.focusables)
      unsure("FOCUS_TRAP_ESCAPE", "not-walked-round");
    else say("FOCUS_TRAP_ESCAPE", false);
  }

  // Both rules ask for the state in which the page settled, so a panel that comes back has not closed.
  const end = Math.max(SETTLED, CAP),
    seen = tr.escape.filter(f => span(f)[1] <= end),
    maybe = tr.escape.filter(f => span(f)[0] <= end && span(f)[1] > end),
    last = seen.at(-1);
  let closed: Frame | null = null;
  for (const f of seen) closed = f.open === false ? (closed ?? f) : null;
  const doubt = (frames: Frame[]) => (frames.some(f => f.later) ? "page-blocked" : "too-close-to-call");
  const close = (() => {
    if (tr.watchedMs < end) return "stopped-watching";
    if ([...seen, ...maybe].some(f => f.open === null)) return "panel-unclear";
    if (tr.clock === "owned" && tr.requests && closed?.t !== 0) return "waited-on-network";
    if (!last || maybe.some(f => f.open !== last.open)) return doubt(maybe);
    // The document and the screen must agree on whether the panel is gone.
    if (!tr.end) return "no-final-picture";
    if (tr.end[last.open ? "asBefore" : "asOpened"] > 0.5) return "panel-unclear";
    if (!closed) return false;
    const [from, to] = span(closed);
    if (from > CAP) return false;
    if (to > CAP) return doubt([closed]);
    if (to <= GRACE) return true;
    const { status, why, samples } = tr.paint;
    if (samples.some(p => p.t <= closed.t && p.changed.slice(1).reduce((a, b) => a + b) >= MIN_PIXELS)) return true;
    if (status !== "all") return why ?? "paint-undersampled";
    return from > GRACE ? false : "too-close-to-call";
  })();
  if (typeof close === "string") unsure("ESCAPE_NOT_CLOSED", close);
  else say("ESCAPE_NOT_CLOSED", !close);

  if (close === true && last) {
    const back = (f: Frame) => f.focus === "trigger";
    if (maybe.some(f => back(f) !== back(last))) unsure("FOCUS_NOT_RESTORED", doubt(maybe));
    else if (last.focus === "unclear") unsure("FOCUS_NOT_RESTORED", "trigger-replaced");
    else say("FOCUS_NOT_RESTORED", !back(last));
  }
  return out;
}
