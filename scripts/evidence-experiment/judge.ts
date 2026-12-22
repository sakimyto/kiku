// SPDX-License-Identifier: MIT
import type { Copy, Film, PanelTrace, Picture, Seen, Stop, Walk } from "./trace.ts";

export type Verdict = {
  readonly code: string;
  readonly state: "violated" | "held" | "unknown";
  readonly reason?: string;
};
/** A close this quick needs no feedback. */
const GRACE = 34;
/** The page has this long after a key to reach its final state. */
const SETTLED = 500;
const MIN_PIXELS = 3;
/** This share of the panel's pixels must be explained before a picture says anything about the panel. */
const AGREE = 0.9;
const FRAME = 1000 / 60;

const lastIndex = <T>(all: readonly T[], is: (x: T) => boolean) => all.reduce((n, x, i) => (is(x) ? i : n), -1);

type Answer = { readonly bad: boolean } | { readonly why: string };
const held: Answer = { bad: false },
  violated: Answer = { bad: true };
const why = (reason: string): Answer => ({ why: reason });

/**
 * Pure. Same trace in, same verdicts out.
 *
 * Every rule returns "unknown" unless all the evidence for "held" or all the evidence for "violated" is there.
 * An answer is never what is left over when no doubt applies.
 */
export function judge(tr: PanelTrace, CAP = 350): Verdict[] {
  const dialog = /dialog/.test(tr.role);
  const answers: [string, Answer | null][] = tr.unknown
    ? ["FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE", "ESCAPE_NOT_CLOSED", "FOCUS_NOT_RESTORED"].map(c => [
        c,
        why(tr.unknown!),
      ])
    : [
        ["FOCUS_NOT_MOVED_IN", dialog ? entry(tr) : null],
        ["FOCUS_TRAP_ESCAPE", tr.modal && tr.entry === "inside" ? trap(tr) : null],
        ["ESCAPE_NOT_CLOSED", escape(tr, CAP)],
        ["FOCUS_NOT_RESTORED", restored(tr)],
      ];
  return answers.flatMap(([code, a]) =>
    !a ? [] : "why" in a ? { code, state: "unknown", reason: a.why } : { code, state: a.bad ? "violated" : "held" },
  );
}

/** Where focus was when the page had settled. */
function entry(tr: PanelTrace): Answer {
  if (tr.entryWatchedMs < SETTLED) return why("stopped-watching");
  if (tr.entry === "unclear") return why("focus-unclear");
  return tr.entry === "inside" ? held : violated;
}

/**
 * Violated: focus settled on something else in the page while the document and a picture showed the panel. Held: both walks came back to where
 * they had been, and focus stayed inside.
 */
function trap(tr: PanelTrace): Answer {
  const walks = [tr.backward, tr.forward].flatMap(w => w ?? []);
  const left = (s: Stop) => s.open === true && s.restMs >= SETTLED && (s.focus === "outside" || s.focus === "trigger");
  if (walks.some(w => present(w.end) && w.stops.some(left))) return violated;
  const round = ({ stops: w, end }: Walk) =>
    present(end) &&
    w.some((s, i) => s.moved !== "unseen" && w.slice(0, i).some(x => x.at === s.at)) &&
    w.every(s => s.open === true && s.focus === "inside") &&
    w.at(-1)!.restMs >= SETTLED;
  return walks.length === 2 && walks.every(round) ? held : why("not-walked-round");
}

type Span = { readonly from: number; readonly to: number };
/** When the panel closed for good, as the document tells it. An infinite `to` is a panel that may be open at `end`, an infinite `from` one that surely is. */
function closing(copy: Copy, end: number): Span | { why: string } {
  if (copy.watchedMs < end) return { why: "stopped-watching" };
  const seen = copy.escape.filter(f => f.t <= end),
    maybe = copy.escape.filter(f => f.t > end && f.t - f.early <= end),
    last = seen.at(-1),
    turn = maybe.find(f => f.open !== last?.open);
  if ([...seen, ...maybe].some(f => f.open === null)) return { why: "panel-unclear" };
  if (!last || (turn && !last.open)) return { why: "too-close-to-call" };
  if (last.open) return { from: turn ? turn.t - turn.early : Infinity, to: Infinity };
  const closed = seen[lastIndex(seen, f => !!f.open) + 1]!;
  return { from: closed.t - closed.early, to: closed.t };
}

type Shot = Picture & { readonly t: number; readonly next: number };
const shots = (film: Film): Shot[] =>
  film.frames.flatMap(f => f.pictures.map(p => ({ ...p, t: f.t, next: f.next }))).sort((a, b) => a.t - b.t);
const absent = (p: Seen) => p.gone >= AGREE;
/** Most of the panel, or what is left of it in a fade. Pixels that are neither the panel nor the page behind it say nothing. */
const present = (p: Seen) => p.there > 0.5 || (p.there >= 1 - AGREE && p.there + p.gone >= AGREE);
const changed = (p: Picture) => p.changed.slice(1).reduce((a, b) => a + b);

type Facts = Span & { readonly film: Film; readonly filmTo: number; readonly pictures: Shot[]; readonly last: Shot };
/** What the document said in both copies, and the pictures up to one that was taken after `end`. */
function facts(tr: PanelTrace, end: number): Facts | { why: string } {
  const { plain, film } = tr;
  if (!plain || !film) return { why: "no-pictures" };
  const a = closing(plain, end),
    b = closing(film, end);
  if ("why" in a) return a;
  if ("why" in b) return b;
  // One copy surely still had the panel when the other surely had none.
  if (Math.max(a.from, b.from) === Infinity && Math.min(a.to, b.to) < Infinity) return { why: "copies-disagree" };
  const pictures = shots(film),
    last = pictures.at(-1);
  if (!last || last.t < end) return { why: "paint-undersampled" };
  return { from: Math.min(a.from, b.from), to: Math.max(a.to, b.to), film, filmTo: b.to, pictures, last };
}

/**
 * Violated: the panel is still there when the page has settled, or a picture shows it after the deadline, or a complete film
 * shows that nothing visible happened until it closed. Held: the document and the pictures show it gone before the deadline,
 * and it closed at once or gave feedback.
 */
function escape(tr: PanelTrace, CAP: number): Answer {
  const g = facts(tr, Math.max(SETTLED, CAP));
  if ("why" in g) return g;
  const { from, to, film, filmTo, pictures, last } = g;
  if (from === Infinity) return present(last) ? violated : why("panel-unclear");
  if (from > CAP) {
    const late = pictures.filter(p => p.t > CAP && p.t < from);
    return late.some(present) ? violated : why(late.length ? "panel-unclear" : "paint-undersampled");
  }
  if (to > CAP) return why("too-close-to-call");
  // From here on the panel closed in time, as the document tells it.
  const shown = lastIndex(pictures, p => !absent(p)),
    first = pictures[shown + 1];
  if (!first || (shown >= 0 && pictures[shown]!.t > filmTo)) return why("panel-unclear");
  // While the page is busy, the browser can move an animation on by itself, so a picture may be as late as the next frame.
  if ((first.next - first.t > 2 * FRAME ? first.next : first.t) > CAP) return why("paint-undersampled");
  if (to <= GRACE) return held;

  // Feedback is a change of the panel that no idle key makes, in a frame that began and ended with the panel open. It must last
  // longer than the idle copy went without a picture, because a shorter change could have been missed there.
  const open = film.frames.slice(0, lastIndex(film.frames, f => f.open !== false) + 1),
    lit = open.filter(f => f.open && f.stayed && f.pictures.some(p => p.inPanel >= MIN_PIXELS));
  if (film.still && film.idle?.alike && film.idle.still && lit.length)
    if (lit.at(-1)!.next - lit[0]!.t > film.idle.blindMs) return held;
  // Silence needs every frame, and a second copy without our time stamp in which nothing else was seen either.
  const same = (p: Picture) => changed(p) === 0;
  if (open.length && open.every(f => f.open && f.pictures.length && f.pictures.every(same))) {
    if (from <= GRACE) return why("too-close-to-call");
    if (tr.plain!.others === null) return why("paint-undersampled");
    return tr.plain!.others === 0 ? violated : why("copies-disagree");
  }
  if (!film.still || film.idle?.still === false) return why("background-moves");
  if (film.idle?.alike === false) return why("copies-differ");
  if (!open.length || !open.every(f => f.open && f.pictures.length)) return why("paint-undersampled");
  return why(open.some(f => f.pictures.some(p => p.inPanel)) ? "too-close-to-call" : "changed-elsewhere");
}

/** Asked only when the panel was gone by the time the page had settled. The deadline for closing plays no part. */
function restored(tr: PanelTrace): Answer | null {
  const g = facts(tr, SETTLED);
  if ("why" in g || g.to === Infinity || !absent(g.last)) return null;
  const at = [tr.plain!, tr.film!].map(({ escape }) => ({
    first: escape[0]!.focus,
    last: escape.filter(f => f.t <= SETTLED).at(-1)!.focus,
    maybe: escape.filter(f => f.t > SETTLED && f.t - f.early <= SETTLED).map(f => f.focus),
  }));
  if (at.some(a => a.maybe.some(f => f !== a.last))) return why("too-close-to-call");
  if (at.some(a => a.last === "unclear")) return why("focus-unclear");
  if (at[0]!.last !== at[1]!.last) return why("copies-disagree");
  // Focus that was elsewhere all along, as in the text field of a combobox, has nothing to return from.
  if (at.every(a => a.first === "outside" && a.last === "outside")) return null;
  return at[0]!.last === "trigger" ? held : violated;
}
