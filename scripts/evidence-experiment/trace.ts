// SPDX-License-Identifier: MIT
import type { Browser, BrowserContext, Page } from "playwright-core";

// Evidence is what the browser did. It holds no judgement.
type Focus = "trigger" | "inside" | "chrome" | "outside" | "unclear";
/** What the document said when the panel or the focus changed. */
export interface Look {
  readonly t: number;
  /** How much earlier than `t` it may really have happened. */
  readonly early: number;
  /** `null` when the opened panel is gone but another of its kind took its place. */
  readonly open: boolean | null;
  readonly focus: Focus;
}
export interface Copy {
  readonly escape: readonly Look[];
  /** How long after Escape the recorder kept looking. */
  readonly watchedMs: number;
}
/** Shares of the panel's pixels in one picture: as before it opened, and as the open or half-faded panel. The rest is neither. */
export interface Seen {
  readonly gone: number;
  readonly there: number;
}
/** One picture that the browser streamed. */
export interface Picture extends Seen {
  /** Pixels that differ from the page before the key and from a copy that got an idle key: by 1-2, 3-8, 9-32, 33-128, 129-255. */
  readonly changed: readonly [number, number, number, number, number];
  /** How many of those, from 3 on, lie where the panel was. */
  readonly inPanel: number;
  /** Left, top, right and bottom of the changed area. */
  readonly box: readonly [number, number, number, number];
}
/** One frame that the page produced, with the pictures of it that arrived. */
export interface Painted {
  /** Shown between these two times. */
  readonly t: number;
  readonly next: number;
  /** What the document said just before the paint, and whether it still said "open" when the next frame began. */
  readonly open: boolean | null;
  readonly stayed: boolean;
  readonly pictures: readonly Picture[];
}
export interface Film extends Copy {
  readonly frames: readonly Painted[];
  /** Whether the last pictures before the key were all the same. */
  readonly still: boolean;
  /** The copy that got the idle key: whether it looked the same before the key, whether it never changed, and the longest time it went without a picture. */
  readonly idle: { readonly alike: boolean; readonly still: boolean; readonly blindMs: number } | null;
}
export interface Stop {
  readonly focus: Focus;
  readonly open: boolean | null;
  /** Which element, counted in the order the walk met them. */
  readonly at: number;
  /** "refused" is a page that cancelled the key. "unseen" is a key after which nothing could be observed. */
  readonly moved: "moved" | "refused" | "unseen";
  /** How long after the key this look came. */
  readonly restMs: number;
}
export interface Walk {
  readonly stops: readonly Stop[];
  /** The panel in a picture taken after the last look. */
  readonly end: Seen;
}
export interface PanelTrace {
  readonly v: 4;
  readonly page: string;
  readonly viewport: string;
  readonly role: string;
  readonly modal: boolean;
  /** Where focus was when the recorder stopped watching the opened panel. */
  readonly entry: Focus;
  readonly entryWatchedMs: number;
  readonly backward: Walk | null;
  readonly forward: Walk | null;
  /** Nothing is added to this copy. `others` counts its pictures after the key that show neither the open panel nor its absence. `null` when none showed its absence. */
  readonly plain: (Copy & { readonly others: number | null }) | null;
  /** This copy shows its own time in a corner, so each picture says which frame it is. */
  readonly film: Film | null;
  readonly unknown: string | null;
}
const WATCH_MS = 640;
const FRAME = 1000 / 60;
const TRIGGER = "[aria-haspopup]:not([aria-haspopup=false]), [popovertarget], [commandfor]";
const PANEL = "dialog[open],[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[popover]";

// Runs before the page, which may replace these functions later.
const NATIVE =
  "window.__native = { now: performance.now.bind(performance), later: window.setTimeout.bind(window), raf: window.requestAnimationFrame.bind(window) }";

const PROBE = `window.__obs = (() => {
  const { now, later, raf } = __native
  const deep = () => { let a = document.activeElement; while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; return a }
  const up = (n) => n.assignedSlot ?? n.parentNode ?? n.host ?? null
  const within = (n, p) => { for (let x = n; x; x = up(x)) if (x === p) return true; return false }
  const role = (e) => e.getAttribute('role') ?? (e.tagName === 'DIALOG' ? 'dialog' : 'popover')
  // Open shadow roots are searched too. A closed one cannot be.
  const all = (root) => [...root.querySelectorAll('*')].flatMap((e) => (e.shadowRoot ? [e, ...all(e.shadowRoot)] : [e]))
  const shown = () => all(document).filter((e) => e.matches(${JSON.stringify(PANEL)}) && o.visible(e))
  const target = () => o.trigger.getAttribute('aria-controls') ?? o.trigger.getAttribute('popovertarget') ?? o.trigger.getAttribute('commandfor')
  const met = new Map()
  let landed = false, tab = null, was = -1
  const o = { trigger: null, panel: null, before: [], role: '',
    find() {
      o.trigger = document.querySelector(${JSON.stringify(TRIGGER)})
      if (!o.trigger) return false
      const id = target(), named = id && document.getElementById(id)
      o.before = [...shown(), ...(named && o.visible(named) ? [named] : [])]
      return true
    },
    // The panel is what the trigger names, or else the only one that appeared. One that was there before the click was not opened by it.
    bind() {
      const id = target(), fresh = shown().filter((e) => !o.before.includes(e)), outer = fresh.filter((e) => !fresh.some((x) => x !== e && within(e, x)))
      const named = id && document.getElementById(id)
      if (!named && outer.length > 1) return 'several-panels'
      o.panel = named || outer[0] || null
      if (!o.panel || !o.visible(o.panel) || o.before.includes(o.panel)) return 'panel-not-opened'
      const p = o.panel, b = p.getBoundingClientRect()
      o.role = role(p)
      o.before = shown()
      return { box: [b.left, b.top, b.right, b.bottom], role: o.role, modal: p.getAttribute('aria-modal') === 'true' || p.matches('dialog:modal') }
    },
    visible(e) { const r = e.getBoundingClientRect(); return e.isConnected && e.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }) && r.width > 0 && r.height > 0 },
    // A framework may replace the element. The same id is the same panel. Another new panel of the same kind may be, so that is unclear.
    open() {
      if (!o.panel) return false
      if (!o.panel.isConnected) o.panel = (o.panel.id && document.getElementById(o.panel.id)) || o.panel
      if (o.visible(o.panel)) return true
      return shown().some((e) => !o.before.includes(e) && role(e) === o.role) ? null : false
    },
    focus() {
      if (o.trigger && !o.trigger.isConnected) o.trigger = (o.trigger.id && document.getElementById(o.trigger.id)) || o.trigger
      const a = deep()
      // An element around the trigger or the panel is neither.
      const around = a && a !== document.body && a !== document.documentElement && [o.trigger, o.panel].some((e) => e && a !== e && within(e, a))
      return a && o.trigger && within(a, o.trigger) ? 'trigger' : a && o.panel && within(a, o.panel) ? 'inside' : around || (o.trigger && !o.trigger.isConnected) ? 'unclear' : !a || a === document.body || a === document.documentElement ? 'chrome' : 'outside'
    },
    ready() { landed = false; tab = null; was = met.get(deep()) ?? -1 },
    // A date field or a frame keeps the focus for several Tab presses without telling the page. That is "unseen" and not a step.
    stop() {
      const a = deep()
      if (!met.has(a)) met.set(a, met.size)
      const at = met.get(a)
      return { focus: o.focus(), open: o.open(), at, moved: landed || at !== was ? 'moved' : tab?.defaultPrevented ? 'refused' : 'unseen' }
    },
    // Watches the next key on the browser's own clock. Between two looks the page could have changed at any time, so the longest gap is the uncertainty.
    watch(key) {
      const log = []
      let start = null, seen = 0, gap = 0, last = '', frameAt = now(), slow = ${FRAME}, moving = false, stop
      o.done = new Promise((r) => (stop = r))
      const note = () => {
        if (start === null || !stop) return
        const at = now()
        gap = Math.max(gap, at - seen)
        slow = Math.max(slow, at - frameAt)
        seen = at
        const f = { open: o.open(), focus: o.focus() }, k = f.open + f.focus
        // An animation starts and ends on a frame, so its close may be late by two of the longest frames seen here.
        if (document.getAnimations().length) moving = true
        if (k !== last) { last = k; log.push({ t: at - start, early: at === start ? 0 : gap + (moving ? 2 * slow : 0), ...f }) }
        if (at - start > ${WATCH_MS}) { stop({ log, watchedMs: at - start, key: start }); stop = null }
      }
      addEventListener('keydown', (e) => { if (e.key === key && start === null) { start = seen = Math.min(now(), e.timeStamp); note() } }, true)
      new MutationObserver(note).observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
      const beat = () => { note(); later(beat, 4) }, frame = () => { note(); frameAt = now(); raf(frame) }
      beat(); frame()
    },
  }
  addEventListener('focusin', () => (landed = true), true)
  addEventListener('keydown', (e) => { if (e.key === 'Tab') tab = e }, true)
  return o
})()`;

// Writes the page's own time into a corner of every frame, as 16 bits after one white and one black cell. A dialog's backdrop
// can darken the corner, so the two cells say what white and black look like. A style sheet of our own does this without a new element.
const STAMP = `(() => {
  const root = document.documentElement, { now, raf } = __native, ticks = []
  if (!/^(none|normal)$/.test(getComputedStyle(root, '::after').content)) return false
  const sheet = new CSSStyleSheet()
  // A blinking text cursor is not feedback.
  sheet.replaceSync("html::after{content:''!important;display:block!important;position:fixed!important;left:0!important;bottom:0!important;width:144px!important;height:8px!important;margin:0!important;z-index:2147483647!important;pointer-events:none!important}*{caret-color:transparent!important}")
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
  const style = sheet.cssRules[0].style, state = () => (__obs.panel ? __obs.open() : false)
  // The browser calls this after the frame's scripts and layout and before it paints, so this is the state in the picture.
  const painted = new ResizeObserver(() => { const k = ticks.at(-1); if (k && k.t === null) { k.t = now(); k.open = state() } })
  const frame = () => {
    const at = now(), stamp = Math.round(at) % 65536, last = ticks.at(-1)
    if (last) { last.next = at; last.stayed = state() === true }
    const cells = Array.from({ length: 18 }, (_, i) => (((stamp << 2) | 1) >> i & 1 ? '#fff ' : '#000 ') + i * 8 + 'px ' + (i + 1) * 8 + 'px')
    style.setProperty('background', 'linear-gradient(90deg,' + cells + ')', 'important')
    ticks.push({ stamp, t: null, next: null, open: null, stayed: false })
    painted.disconnect(); painted.observe(root)
    raf(frame)
  }
  window.__stamp = ticks
  frame()
  return true
})()`;
interface Tick {
  readonly stamp: number;
  /** `null` when the browser never got to paint this frame. */
  readonly t: number | null;
  readonly next: number | null;
  readonly open: boolean | null;
  readonly stayed: boolean;
}
interface Reel extends Copy {
  readonly pictures: string[];
  /** When the trigger got the focus, when it was clicked and when the key came: in the page's time, or without a stamp in pictures. */
  readonly focused: number;
  readonly clicked: number;
  readonly pressed: number;
  readonly ticks: Tick[] | null;
}

/** Runs in a blank page. It reads the pictures of one copy after the other and keeps only the few it compares with. */
async function develop([reels, walks, panel]: [
  { film: Reel; idle: Reel | null; plain: Reel },
  (string[] | null)[],
  number[],
]) {
  // `whole` is the same memory with one number for each pixel, which finds equal pixels quickly.
  type Shot = { x: Uint8ClampedArray; whole: Uint32Array; w: number; h: number; stamp: number };
  const c = document.createElement("canvas"),
    g = c.getContext("2d", { willReadFrequently: true })!;
  const read = async (data: string, stamped: boolean): Promise<Shot | null> => {
    const bytes = Uint8Array.from(atob(data), b => b.charCodeAt(0)),
      image = await createImageBitmap(new Blob([bytes])),
      { width: w, height: h } = image;
    if (c.width !== w || c.height !== h) [c.width, c.height] = [w, h];
    g.drawImage(image, 0, 0);
    image.close();
    const x = g.getImageData(0, 0, w, h).data;
    let stamp = 0;
    if (stamped) {
      const cell = (i: number) => x[((h - 4) * w + i * 8 + 4) * 4]!,
        middle = (cell(0) + cell(1)) / 2;
      // Something lies over the corner, so nobody knows which frame this is.
      if (cell(0) - cell(1) < 32) return null;
      for (let i = 0; i < 16; i++) if (cell(i + 2) > middle) stamp |= 1 << i;
      // The stamp itself, with the blocks that JPEG blends it into.
      for (let y = h - 16; y < h; y++) x.fill(0, y * w * 4, (y * w + 160) * 4);
    }
    return { x, whole: new Uint32Array(x.buffer), w, h, stamp };
  };
  /** Pixels where a picture differs from every control. */
  const diff = (a: Shot, controls: Shot[]) => {
    const { x, whole, w } = a,
      changed = [0, 0, 0, 0, 0],
      box = [a.w, a.h, 0, 0] as [number, number, number, number];
    let inPanel = 0;
    pixels: for (let i = 0; i < whole.length; i++) {
      let least = 255;
      const k = i * 4;
      for (const y of controls) {
        if (whole[i] === y.whole[i]) continue pixels;
        let most = 0;
        for (let n = k; n < k + 3; n++) most = Math.max(most, Math.abs(x[n]! - y.x[n]!));
        least = Math.min(least, most);
      }
      if (!least) continue;
      changed[least <= 2 ? 0 : least <= 8 ? 1 : least <= 32 ? 2 : least <= 128 ? 3 : 4]!++;
      const cx = i % w,
        cy = (i / w) | 0;
      if (least > 2 && cx >= panel[0]! && cy >= panel[1]! && cx < panel[2]! && cy < panel[3]!) inPanel++;
      box[0] = Math.min(box[0], cx);
      box[1] = Math.min(box[1], cy);
      box[2] = Math.max(box[2], cx + 1);
      box[3] = Math.max(box[3], cy + 1);
    }
    return { changed, inPanel, box };
  };
  const same = (a: Shot, b: Shot) => !diff(a, [b]).changed.slice(1).some(Boolean);
  // Two levels of one channel is encoder and blending noise. A pixel of a half-faded panel lies between its two colors.
  // The focus ring of the trigger comes and goes with the panel but is not part of it, so there are two pictures without the panel.
  const panelIn = (a: Shot, bare: Shot, before: Shot, opened: Shot) => {
    const { w, h } = a,
      step = [0, 0, 0],
      moved = [0, 0, 0];
    let all = 0,
      gone = 0,
      there = 0;
    for (let y = Math.max(0, Math.ceil(panel[1]!)); y < Math.min(h, panel[3]!); y++)
      for (let x = Math.max(0, Math.ceil(panel[0]!)); x < Math.min(w, panel[2]!); x++) {
        const i = y * w + x;
        if (before.whole[i] === opened.whole[i] || bare.whole[i] === opened.whole[i]) continue;
        let most = 0,
          ring = 0,
          unlike = 0,
          far = 0,
          along = 0,
          length = 0;
        for (let n = 0; n < 3; n++) {
          const from = before.x[i * 4 + n]!;
          step[n] = opened.x[i * 4 + n]! - from;
          moved[n] = a.x[i * 4 + n]! - from;
          ring = Math.max(ring, Math.abs(opened.x[i * 4 + n]! - bare.x[i * 4 + n]!));
          unlike = Math.max(unlike, Math.abs(a.x[i * 4 + n]! - bare.x[i * 4 + n]!));
          most = Math.max(most, Math.abs(step[n]!));
          far = Math.max(far, Math.abs(moved[n]!));
          along += moved[n]! * step[n]!;
          length += step[n]! * step[n]!;
        }
        if (most <= 8 || ring <= 8) continue;
        all++;
        const part = along / length;
        if (far <= 2 || unlike <= 2) gone++;
        else if (part > 0 && part < 1.1) {
          let off = 0;
          for (let n = 0; n < 3; n++) off = Math.max(off, Math.abs(moved[n]! - part * step[n]!));
          if (off <= 6) there++;
        }
      }
    const share = (n: number) => (all ? Math.round((n / all) * 1000) / 1000 : 0);
    return { gone: share(gone), there: share(there) };
  };

  /** The last pictures before the focus, the click and the key, and every one after the key. */
  const split = async (reel: Reel, each: (a: Shot, bare: Shot, before: Shot, opened: Shot) => void) => {
    let bare: Shot | null = null,
      before: Shot | null = null,
      last: Shot[] = [];
    for (const [i, data] of reel.pictures.entries()) {
      const a = await read(data, !!reel.ticks);
      if (!a) continue;
      // Count from one, so that "three had arrived" includes the third.
      const at = reel.ticks ? a.stamp : i + 1;
      if (at <= reel.focused) bare = a;
      else if (at <= reel.clicked) before = a;
      else if (at <= reel.pressed) last = [...last.slice(-2), a];
      // A page at rest may stream nothing when only the focus moves.
      else if (bare && last.length) each(a, bare, before ?? bare, last.at(-1)!);
    }
    return {
      ready: !!bare && last.length > 0,
      opened: last.at(-1) ?? null,
      still: last.length > 2 && last.every(a => same(a, last[0]!)),
    };
  };

  const arrived = new Set<number>();
  let quiet = true;
  const idle =
    reels.idle &&
    (await split(reels.idle, (a, _bare, _before, opened) => {
      arrived.add(a.stamp);
      quiet &&= same(a, opened);
    }));
  let blind = 0;
  if (reels.idle) {
    let from = reels.idle.pressed;
    for (const k of reels.idle.ticks!) {
      if (k.next === null || k.next <= reels.idle.pressed) continue;
      if (arrived.has(k.stamp)) from = k.next;
      else blind = Math.max(blind, k.next - from);
    }
  }
  const shots = new Map<number, object[]>();
  let alike: boolean | null = null;
  // Most pictures repeat the one before.
  let previous: Uint32Array | null = null,
    picture = {};
  const film = await split(reels.film, (a, bare, before, opened) => {
    alike ??= !!idle?.opened && same(opened, idle.opened);
    if (!previous?.every((v, i) => v === a.whole[i]))
      picture = { ...panelIn(a, bare, before, opened), ...diff(a, alike ? [opened, idle!.opened!] : [opened]) };
    previous = a.whole;
    shots.set(a.stamp, [...(shots.get(a.stamp) ?? []), picture]);
  });
  let others = 0,
    left = false;
  await split(reels.plain, (a, bare, before, opened) => {
    if (panelIn(a, bare, before, opened).gone >= 0.9) left = true;
    else if (!same(a, opened)) others++;
  });
  const ends = [];
  for (const w of walks) {
    if (!w) {
      ends.push(null);
      continue;
    }
    const [bare, before, opened, last] = await Promise.all(w.map(data => read(data, false)));
    ends.push(panelIn(last!, bare!, before!, opened!));
  }
  return {
    shots: [...shots],
    ready: film.ready,
    still: film.still,
    others: left ? others : null,
    ends,
    idle: idle && {
      alike: !!alike,
      still: quiet && idle.still && arrived.size > 2,
      blindMs: Math.round(blind),
    },
  };
}

const round = (n: number) => Math.round(n * 10) / 10;
/** The copies of one page that are open now. Work that runs out of time must not go on beside the next page. */
interface Copies {
  readonly open: Set<BrowserContext>;
  over: boolean;
}
async function fork<T>(
  browser: Browser,
  copies: Copies,
  url: string,
  vp: [number, number],
  run: (page: Page) => Promise<T>,
): Promise<T> {
  if (copies.over) throw new Error("deadline");
  const ctx = await browser.newContext({ viewport: { width: vp[0], height: vp[1] }, reducedMotion: "reduce" });
  copies.open.add(ctx);
  try {
    if (copies.over) throw new Error("deadline");
    const page = await ctx.newPage();
    page.setDefaultTimeout(10000);
    await page.addInitScript(NATIVE);
    await page.goto(url);
    await page.evaluate(PROBE);
    await page.waitForTimeout(200);
    return await run(page);
  } finally {
    await ctx.close();
    copies.open.delete(ctx);
  }
}

const EMPTY = {
  v: 4 as const,
  role: "",
  modal: false,
  entry: "outside" as const,
  entryWatchedMs: 0,
  backward: null,
  forward: null,
  plain: null,
  film: null,
};

// Real time only bounds the work. A run that hits the bound is unknown, never a verdict.
export async function tracePanel(
  browser: Browser,
  url: string,
  id: string,
  vp: [number, number],
  limitMs = 20000,
): Promise<PanelTrace> {
  const base = { ...EMPTY, page: id, viewport: vp.join("x") };
  // At 3840 by 2160 one copy streams about 600 MB of pictures, which can take the whole browser down.
  if (vp[0] * vp[1] > 2560 * 1600) return { ...base, unknown: "viewport-too-large" };
  const copies: Copies = { open: new Set(), over: false },
    tooLate = { ...base, unknown: "deadline" };
  const work = record(browser, copies, url, vp).then(
    part => (copies.over ? tooLate : { ...base, ...part }),
    e => (copies.over ? tooLate : { ...base, unknown: String(e.message).split("\n")[0]!.slice(0, 90) }),
  );
  let timer: any;
  const late = new Promise<PanelTrace>(r => {
    timer = setTimeout(() => {
      copies.over = true;
      for (const c of copies.open) c.close().catch(() => {});
      // A browser that cannot even close a page must not hold up the run.
      timer = setTimeout(() => r(tooLate), 5000);
    }, limitMs);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

async function record(
  browser: Browser,
  copies: Copies,
  url: string,
  vp: [number, number],
): Promise<Partial<PanelTrace> & { unknown: string | null }> {
  // Safari on macOS reaches buttons with Option+Tab.
  const tab = browser.browserType().name() === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
  const focus = (page: Page) => page.evaluate("__obs.focus()") as Promise<Focus>;
  /** Opens the panel in a new copy. A dialog may move focus in a little later, or lose it again. */
  const opened = <T>(
    settle: "all" | "inside",
    then: (page: Page, info: any) => Promise<T>,
    ready: (page: Page, focused: boolean) => Promise<unknown>,
  ) =>
    fork(browser, copies, url, vp, async page => {
      if (!(await page.evaluate("__obs.find()"))) return null;
      await page.evaluate("__obs.trigger.scrollIntoView({ block: 'nearest', behavior: 'instant' })");
      await ready(page, false);
      const at = (await page.evaluate(
        "(() => { const t = __obs.trigger; t.focus({ preventScroll: true }); const r = t.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()",
      )) as [number, number];
      await ready(page, true);
      // A mouse press on Safari for macOS takes focus off a native button, so open it with Enter there.
      if (tab === "Alt+Tab" && (await page.evaluate("__obs.trigger.matches('button,a[href],summary')")))
        await page.keyboard.press("Enter");
      else await page.mouse.click(at[0], at[1]);
      const start = performance.now();
      await page.waitForTimeout(50);
      const info = (await page.evaluate("__obs.bind()")) as any;
      if (typeof info === "string") throw new Error(info);
      let entry = await focus(page);
      while (
        /dialog/.test(info.role) &&
        performance.now() - start < WATCH_MS &&
        (settle === "all" || entry !== "inside")
      ) {
        await page.waitForTimeout(50);
        entry = await focus(page);
      }
      if ((await page.evaluate("__obs.open()")) !== true) return null;
      return then(page, { ...info, entry, entryWatchedMs: Math.floor(performance.now() - start) });
    });

  /** Presses Tab until focus comes back to an element it was on before, and then watches where it stays. */
  const walk = async (key: string) => {
    // An option that changes nothing in the page. Hiding the text cursor would add a style element.
    const shoot = async (page: Page) =>
      (await page.screenshot({ animations: "allow", caret: "initial" })).toString("base64");
    const shots: string[] = [];
    const go = async (page: Page) => {
      shots.push(await shoot(page));
      const look = (restMs: number) =>
        page.evaluate(`({ ...__obs.stop(), restMs: ${Math.floor(restMs)} })`) as Promise<Stop>;
      const stops = [await look(0)];
      for (let round = false; !round && stops.length < 40 && stops.at(-1)!.focus === "inside"; ) {
        let now: Stop, at: number;
        // Leaving the page for the browser's own controls is one step on the way round.
        for (let tries = 0; ; tries++) {
          await page.evaluate("__obs.ready()");
          at = performance.now();
          await page.keyboard.press(key);
          await page.waitForTimeout(17);
          now = await look(17);
          if (now.focus !== "chrome" || tries > 1) break;
        }
        while (now.focus !== "inside" && now.restMs < WATCH_MS) {
          await page.waitForTimeout(50);
          now = { ...(await look(performance.now() - at)), moved: now.moved };
        }
        round = now.moved !== "unseen" && stops.some(s => s.at === now.at);
        stops.push(now);
      }
      if (stops.at(-1)!.focus === "inside") {
        const at = performance.now();
        await page.waitForTimeout(WATCH_MS);
        stops.push({ ...(await look(performance.now() - at)), moved: "unseen" });
      }
      return { stops, shots: [...shots, await shoot(page)] };
    };
    return opened("inside", go, async page => shots.push(await shoot(page)));
  };

  /** Presses a key in a new copy while the browser streams its pictures. */
  const reel = (key: string, stamped: boolean) => {
    const pictures: string[] = [];
    const now = (page: Page) => (stamped ? (page.evaluate("__native.now()") as Promise<number>) : pictures.length);
    let focused = 0,
      clicked = 0;
    // A busy computer streams few pictures, so wait for pictures and not for a time. Without a stamp a page at rest streams none.
    const more = async (page: Page) => {
      const from = pictures.length;
      if (!stamped) await page.waitForTimeout(100);
      else for (let i = 0; i < 60 && pictures.length < from + 5; i++) await page.waitForTimeout(25);
    };
    return opened(
      stamped ? "inside" : "all",
      async (page, info) => {
        await more(page);
        const arrived = pictures.length;
        await page.evaluate(`__obs.watch('${key}')`);
        await page.keyboard.press(key);
        const { log, watchedMs, key: at } = (await page.evaluate("__obs.done")) as any;
        // On a busy computer the only picture of a silent close can come late.
        const silent = () => !stamped && pictures.length === arrived && log.some((f: Look) => !f.open);
        for (let i = 0; i < 60 && silent(); i++) await page.waitForTimeout(25);
        await more(page);
        const ticks = stamped ? ((await page.evaluate("__stamp")) as Tick[]) : null;
        await page.screencast.stop();
        const escape = (log as Look[]).map(f => ({ ...f, t: round(f.t), early: round(f.early) }));
        const times = { focused, clicked, pressed: stamped ? at : arrived };
        return { info, reel: { escape, watchedMs: Math.floor(watchedMs), pictures, ticks, ...times } as Reel };
      },
      async (page, hasFocus) => {
        if (!hasFocus) {
          if (stamped && !(await page.evaluate(STAMP))) throw new Error("corner-taken");
          const onFrame = (f: { data: Buffer }) => void pictures.push(f.data.toString("base64"));
          await page.screencast.start({ onFrame, size: { width: vp[0], height: vp[1] }, quality: 100, fps: 60 });
        }
        await more(page);
        if (hasFocus) clicked = await now(page);
        else focused = await now(page);
      },
    );
  };
  const doubt = (r: Reel) => Math.max(0, ...r.escape.map(f => f.early));
  /** A busy computer also makes the page late. Look again and keep the run with less doubt. */
  const sure = async (stamped: boolean) => {
    const first = await reel("Escape", stamped);
    if (!first || doubt(first.reel) < 50 + 2 * FRAME) return first;
    const again = await reel("Escape", stamped);
    return again && doubt(again.reel) < doubt(first.reel) ? again : first;
  };

  const [plain, film] = await Promise.all([sure(false), sure(true)]);
  if (!plain || !film) return { unknown: "panel-not-opened" };
  const { box, ...info } = plain.info,
    trap = info.modal && info.entry === "inside",
    // Only a close that took longer than a frame can have shown something.
    slow = film.reel.escape.some(f => !f.open && f.t > 17);
  const [idle, backward, forward] = await Promise.all([
    slow ? reel("F9", true) : null,
    trap ? walk(`Shift+${tab}`) : null,
    trap ? walk(tab) : null,
  ]);
  const page = await browser.newPage();
  try {
    const seen = await page.evaluate(develop, [
      { film: film.reel, idle: idle && idle.reel, plain: plain.reel },
      [backward, forward].map(w => w && w.shots),
      box,
    ] as [any, any, number[]]);
    const { pressed: key } = film.reel,
      shots = new Map(seen.shots as [number, Picture[]][]);
    const frames = seen.ready
      ? film.reel
          .ticks!.filter(k => (k.t ?? k.next ?? 0) > key && k.next !== null)
          .map(k => ({
            t: round((k.t ?? k.next!) - key),
            next: round(k.next! - key),
            open: k.t === null ? null : k.open,
            stayed: k.stayed,
            pictures: shots.get(k.stamp) ?? [],
          }))
      : [];
    const only = ({ escape, watchedMs }: Reel): Copy => ({ escape, watchedMs });
    return {
      ...info,
      backward: backward && { stops: backward.stops, end: seen.ends[0]! },
      forward: forward && { stops: forward.stops, end: seen.ends[1]! },
      plain: { ...only(plain.reel), others: seen.others },
      film: { ...only(film.reel), frames, still: seen.still, idle: seen.idle },
      unknown: null,
    };
  } finally {
    await page.close();
  }
}
