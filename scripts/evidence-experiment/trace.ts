// SPDX-License-Identifier: MIT
import type { Browser, Page } from "playwright-core";
import { readFileSync } from "node:fs";
import { decodePng } from "./png.ts";

// Evidence is what the browser did. It holds no judgement.
export type Clock = "real" | "owned";
export interface Frame {
  readonly t: number;
  /** How much earlier or later than `t` it may really have happened. */
  readonly early: number;
  readonly later: number;
  /** `null` when the opened panel is gone but another of its kind took its place. */
  readonly open: boolean | null;
  readonly focus: "trigger" | "inside" | "chrome" | "outside" | "unclear";
}
/** Pixels that Escape changed and no control did, counted by how much their strongest channel moved. */
export interface PaintSample {
  readonly t: number;
  /** 1-2, 3-8, 9-32, 33-128, 129-255 */
  readonly changed: readonly [number, number, number, number, number];
  /** Left, top, right and bottom of the changed area. */
  readonly box: readonly [number, number, number, number];
}
export interface Paint {
  /** "all" means every frame before the close, "some" means a few instants. */
  readonly status: "none" | "some" | "all" | "unusable";
  readonly why?: string;
  readonly samples: readonly PaintSample[];
}
/** What the panel's own pixels looked like when the recorder stopped, as shares of the pixels that opening it had changed. */
export interface End {
  readonly asOpened: number;
  readonly asBefore: number;
}
export interface PanelTrace {
  readonly v: 3;
  readonly clock: Clock;
  readonly page: string;
  readonly viewport: string;
  readonly role: string;
  readonly modal: boolean;
  readonly focusables: number;
  readonly opened: boolean;
  /** Where focus was once it moved in, or when the recorder stopped waiting for that. */
  readonly entry: Frame["focus"];
  readonly entryWatchedMs: number;
  readonly backward: readonly Frame["focus"][];
  readonly forward: readonly Frame["focus"][];
  readonly escape: readonly Frame[];
  /** How long after Escape the recorder kept looking. */
  readonly watchedMs: number;
  readonly end: End | null;
  readonly paint: Paint;
  readonly requests: number;
  readonly unknown: string | null;
}
const CLOCK = readFileSync(new URL("./clock.js", import.meta.url), "utf8");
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
  const o = { trigger: null, panel: null, before: [], role: '',
    find() { o.trigger = document.querySelector(${JSON.stringify(TRIGGER)}); o.before = shown(); return !!o.trigger },
    bind() {
      const id = target()
      o.panel = (id && document.getElementById(id)) || shown()[0] || null
      if (!o.panel || !o.visible(o.panel)) return null
      const p = o.panel, f = [...p.querySelectorAll('a[href],button,input,select,textarea,[tabindex]')].filter((e) => !e.disabled && e.tabIndex >= 0 && o.visible(e))
      o.role = role(p)
      o.before = shown()
      const b = p.getBoundingClientRect()
      return { box: [b.left, b.top, b.right, b.bottom], role: o.role, modal: p.getAttribute('aria-modal') === 'true' || p.matches('dialog:modal'), focusables: f.length }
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
      return a && o.trigger && within(a, o.trigger) ? 'trigger' : a && o.panel && within(a, o.panel) ? 'inside' : o.trigger && !o.trigger.isConnected ? 'unclear' : !a || a === document.body || a === document.documentElement ? 'chrome' : 'outside'
    },
    look() { const c = window.__clock; return { t: c ? c.now : now(), early: 0, later: c ? c.blocked : 0, open: o.open(), focus: o.focus() } },
    // Watches the next Escape on the browser's own clock. Between two looks the page could have changed at any time, so the longest gap is the uncertainty.
    watch() {
      const log = []
      let start = null, seen = 0, gap = 0, last = '', frameAt = now(), slow = ${FRAME}, moving = false, stop
      const done = new Promise((r) => (stop = r))
      const note = () => {
        if (start === null || !stop) return
        const at = now()
        gap = Math.max(gap, at - seen)
        slow = Math.max(slow, at - frameAt)
        seen = at
        const f = o.look(), k = f.open + f.focus
        // An animation starts and ends on a frame, so its close may be late by two of the longest frames seen here.
        if (document.getAnimations().length) moving = true
        if (k !== last) { last = k; log.push({ ...f, t: at - start, early: at === start ? 0 : gap + (moving ? 2 * slow : 0) }) }
        if (at - start > ${WATCH_MS}) { stop({ log, watchedMs: at - start }); stop = null }
      }
      addEventListener('keydown', (e) => { if (e.key === 'Escape' && start === null) { start = seen = Math.min(now(), e.timeStamp); note() } }, true)
      new MutationObserver(note).observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
      const beat = () => { note(); later(beat, 4) }, frame = () => { note(); frameAt = now(); raf(frame) }
      beat(); frame()
      o.done = done
    },
  }
  return o
})()`;

const round = (n: number) => Math.round(n * 10) / 10;
interface Shot {
  readonly png: Buffer;
  data?: Uint8Array;
}
const pixels = (s: Shot) => (s.data ??= decodePng(s.png).data);
/** Pixels where `x` differs from every control. Runs here and inside a page, so it uses nothing from outside. */
function diff(x: ArrayLike<number>, controls: ArrayLike<number>[], width: number, height: number) {
  const bpp = x.length / (width * height),
    changed: [number, number, number, number, number] = [0, 0, 0, 0, 0],
    box: [number, number, number, number] = [width, height, 0, 0];
  for (let i = 0, k = 0; k < x.length; i++, k += bpp) {
    let d = 255;
    for (const y of controls)
      d = Math.min(
        d,
        Math.max(Math.abs(x[k]! - y[k]!), Math.abs(x[k + 1]! - y[k + 1]!), Math.abs(x[k + 2]! - y[k + 2]!)),
      );
    if (!d) continue;
    changed[d <= 2 ? 0 : d <= 8 ? 1 : d <= 32 ? 2 : d <= 128 ? 3 : 4]++;
    const cx = i % width,
      cy = (i / width) | 0;
    box[0] = Math.min(box[0], cx);
    box[1] = Math.min(box[1], cy);
    box[2] = Math.max(box[2], cx + 1);
    box[3] = Math.max(box[3], cy + 1);
  }
  return { changed, box };
}
function compare(t: number, a: Shot, controls: Shot[], width: number, height: number): PaintSample | null {
  if (controls.some(c => c.png.equals(a.png))) return null;
  const { changed, box } = diff(pixels(a), controls.map(pixels), width, height);
  return changed.some(Boolean) ? { t: round(t), changed, box } : null;
}
/** Two pictures that should be the same page in the same state. Two levels of one channel is encoder and blending noise. */
const same = (a: Shot, b: Shot, w: number, h: number) => !compare(0, a, [b], w, h)?.changed.slice(1).some(Boolean);
/** The panel can leave the screen while the document still says it is open, or stay on it under another name. Its pixels tell. */
function ending(before: Shot, opened: Shot, last: Shot, panel: number[], width: number, height: number): End {
  const [a, b, c] = [before, opened, last].map(pixels) as [Uint8Array, Uint8Array, Uint8Array],
    bpp = a.length / (width * height),
    equal = (x: Uint8Array, y: Uint8Array, k: number) => [0, 1, 2].every(n => Math.abs(x[k + n]! - y[k + n]!) <= 2);
  let all = 0,
    asOpened = 0,
    asBefore = 0;
  for (let y = Math.max(0, Math.ceil(panel[1]!)); y < Math.min(height, panel[3]!); y++)
    for (let x = Math.max(0, Math.ceil(panel[0]!)); x < Math.min(width, panel[2]!); x++) {
      const k = (y * width + x) * bpp;
      if (equal(a, b, k)) continue;
      all++;
      if (equal(c, b, k)) asOpened++;
      if (equal(c, a, k)) asBefore++;
    }
  const share = (n: number) => (all ? Math.round((n / all) * 1000) / 1000 : 0);
  return { asOpened: share(asOpened), asBefore: share(asBefore) };
}
const shoot = async (page: Page): Promise<Shot> => ({
  png: await page.screenshot({ animations: "allow", caret: "hide" }),
});

async function fork<T>(
  browser: Browser,
  url: string,
  vp: [number, number],
  clock: string | null,
  run: (page: Page) => Promise<T>,
): Promise<T> {
  const ctx = await browser.newContext({ viewport: { width: vp[0], height: vp[1] }, reducedMotion: "reduce" });
  try {
    const page = await ctx.newPage();
    page.setDefaultTimeout(10000);
    if (clock) await page.addInitScript(clock);
    await page.addInitScript(NATIVE);
    await page.goto(url);
    await page.evaluate(PROBE);
    await wait(page, clock, 200);
    return await run(page);
  } finally {
    await ctx.close();
  }
}
const wait = (page: Page, clock: string | null, ms: number) =>
  clock ? page.evaluate(`__clock.step(${ms})`) : page.waitForTimeout(ms);

const EMPTY = {
  v: 3 as const,
  role: "",
  modal: false,
  focusables: 0,
  opened: false,
  entry: "outside" as const,
  entryWatchedMs: 0,
  backward: [],
  forward: [],
  escape: [],
  watchedMs: 0,
  end: null,
  paint: { status: "none" as const, samples: [] },
  requests: 0,
};

// Real time only bounds the work. A run that hits the bound is unknown, never a verdict.
export async function tracePanel(
  browser: Browser,
  url: string,
  id: string,
  vp: [number, number],
  clock: Clock,
  limitMs = 20000,
): Promise<PanelTrace> {
  const base = { ...EMPTY, clock, page: id, viewport: vp.join("x") };
  let timer: any;
  const late = new Promise<PanelTrace>(r => {
    timer = setTimeout(() => r({ ...base, unknown: "deadline" }), limitMs);
  });
  const work = record(browser, url, vp, clock === "owned" ? CLOCK : null).then(
    part => ({ ...base, ...part }),
    e => ({ ...base, unknown: String(e.message).split("\n")[0]!.slice(0, 90) }),
  );
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

type Part = Partial<PanelTrace> & { unknown: string | null };

// Draws the page's own time into a corner on every frame, so a streamed picture says which frame it shows.
// One white and one black cell come first, because a dialog's backdrop can darken the corner.
const STAMP = `(() => {
  const c = document.createElement('canvas'), g = c.getContext('2d'), size = document.createElement('div'), ticks = [], { now, raf } = __native
  c.width = 144; c.height = 8
  c.style.cssText = 'position:fixed;left:0;bottom:0;width:144px;height:8px;margin:0;z-index:2147483647;pointer-events:none'
  size.style.cssText = 'position:fixed;left:0;top:-9px;height:1px'
  document.documentElement.append(c, size)
  // A blinking text cursor is not feedback.
  const still = new CSSStyleSheet()
  still.replaceSync('* { caret-color: transparent !important }')
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, still]
  const frame = () => {
    const t = Math.round(now()) % 65536
    for (let i = 0; i < 18; i++) { g.fillStyle = ((t << 2) | 1) >> i & 1 ? '#fff' : '#000'; g.fillRect(i * 8, 0, 8, 8) }
    ticks.push({ t, open: null })
    size.style.width = ticks.length % 2 + 1 + 'px'
    raf(frame)
  }
  // The browser calls this after the frame's scripts and layout and before it paints, so this is the state in the picture.
  new ResizeObserver(() => { if (ticks.length) ticks.at(-1).open = __obs.panel ? __obs.open() !== false : true }).observe(size)
  window.__stamp = { ticks, key: null }
  // Safari opens the panel with a key too, so the last key counts.
  addEventListener('keydown', () => { __stamp.key = now() }, true)
  frame()
})()`;
interface Tick {
  readonly t: number;
  /** Whether the frame showed the panel open. `null` when the browser never got to paint it. */
  readonly open: boolean | null;
}
interface Film {
  readonly ticks: Tick[];
  readonly key: number;
  readonly frames: string[];
}

async function record(browser: Browser, url: string, vp: [number, number], clock: string | null): Promise<Part> {
  const look = (page: Page) => page.evaluate("__obs.look()") as Promise<Frame>;
  // Safari on macOS reaches buttons with Option+Tab.
  const tab = browser.browserType().name() === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
  const open = async (page: Page, first?: (page: Page) => Promise<unknown>): Promise<any> => {
    if (!(await page.evaluate("__obs.find()"))) return null;
    const at = (await page.evaluate(
      "(() => { const t = __obs.trigger; t.scrollIntoView({ block: 'nearest', behavior: 'instant' }); t.focus(); const r = t.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()",
    )) as [number, number];
    await first?.(page);
    // A mouse press on Safari for macOS takes focus off a native button, so open it with Enter there.
    if (tab === "Alt+Tab" && (await page.evaluate("__obs.trigger.matches('button,a[href],summary')")))
      await page.keyboard.press("Enter");
    else await page.mouse.click(at[0], at[1]);
    await wait(page, clock, 50);
    const info = (await page.evaluate("__obs.bind()")) as any;
    if (!info) return null;
    // A dialog may move focus in a little later.
    let entry = (await look(page)).focus,
      entryWatchedMs = 50;
    for (; /dialog/.test(info.role) && entry !== "inside" && entryWatchedMs < WATCH_MS; entryWatchedMs += 50) {
      await wait(page, clock, 50);
      entry = (await look(page)).focus;
    }
    return { ...info, entry, entryWatchedMs };
  };
  const opened = <T>(then: (page: Page, info: any) => Promise<T>, first?: (page: Page) => Promise<unknown>) =>
    fork(browser, url, vp, clock, async page => {
      const info = await open(page, first);
      return info ? then(page, info) : null;
    });
  const keys = async (key: string, n: number) =>
    (await opened(async page => {
      const out: Frame["focus"][] = [];
      for (let i = 0; i < n; i++) {
        let f: Frame["focus"] = "chrome";
        // Leaving the page for the browser's own controls is one step on the way round.
        for (let tries = 0; tries < 2 && f === "chrome"; tries++) {
          await page.keyboard.press(key);
          await wait(page, clock, 17);
          f = (await look(page)).focus;
        }
        out.push(f);
        if (f !== "inside") break;
      }
      return out;
    })) ?? [];

  const escapeRun = () => {
    let before: Shot;
    return opened(
      async (page, { box, ...info }) => {
        const open = await shoot(page),
          end = async () => ending(before, open, await shoot(page), box, ...vp);
        let requests = 0;
        page.on("request", () => requests++);
        if (!clock) {
          await page.evaluate("__obs.watch()");
          await page.keyboard.press("Escape");
          const { log, watchedMs } = (await page.evaluate("__obs.done")) as any;
          const frames = (log as Frame[]).map(f => ({ ...f, t: round(f.t), early: round(f.early) }));
          return { info, frames, watchedMs: Math.floor(watchedMs), end: await end(), requests };
        }
        const { t: t0, later } = await look(page);
        await page.keyboard.press("Escape");
        // Every timer, frame and animation end is one event. Record the panel when an event changed it, at that event's own time.
        const log = (await page.evaluate(`(async () => {
        const log = []; let last = ''
        const note = () => { const f = __obs.look(), k = f.open + f.focus; if (k !== last) { last = k; log.push(f) } }
        note(); __clock.onevent = note; await __clock.step(${WATCH_MS}); note(); return log
      })()`)) as Frame[];
        const frames = log.map(f => ({ ...f, t: round(f.t - t0), later: Math.round(f.later - later) }));
        return { info, frames, watchedMs: WATCH_MS, end: await end(), requests };
      },
      async page => (before = await shoot(page)),
    );
  };

  // The same instant of three copies: Escape, an idle key, and no key. Background motion is in all of them, and a page that reacts to any key is in the first two.
  const ownedPaint = async (closedAt: number): Promise<Paint> => {
    const finished = Promise.withResolvers<void>();
    const copies = ["Escape", "F9", null].map(key => {
      const ready = Promise.withResolvers<{ page: Page; before: Shot; t0: number; frozen: boolean }>();
      const run = opened(async page => {
        const before = await shoot(page),
          { t: t0 } = await look(page);
        // The clock stands still here, so the picture must too. A video or a worker would keep moving.
        const frozen = !!key || (await page.waitForTimeout(60), same(before, await shoot(page), ...vp));
        if (key) await page.keyboard.press(key);
        ready.resolve({ page, before, t0, frozen });
        await finished.promise;
        return true;
      });
      run.then(ran => ran || ready.reject(new Error("panel-not-opened")), ready.reject);
      return { ready: ready.promise, run };
    });
    try {
      const [pressed, idle, none] = (await Promise.all(copies.map(c => c.ready))) as [any, any, any];
      if (!none.frozen) return unusable("moves-in-real-time");
      if (![idle, none].every(c => same(pressed.before, c.before, ...vp))) return unusable("copies-differ");
      const samples: PaintSample[] = [];
      for (let n = 1; n * FRAME < closedAt; n++) {
        // Just after a frame, because that is what a 60 Hz screen shows. A state that lives only between two frames is never seen.
        const at = (Math.floor(pressed.t0 / FRAME) + n) * FRAME + 0.01;
        await Promise.all([pressed, idle, none].map(c => c.page.evaluate(`__clock.stepTo(${at})`)));
        if (!(await look(pressed.page)).open) break;
        const [a, b] = await Promise.all([shoot(pressed.page), shoot(idle.page)]);
        if (a.png.equals(b.png)) continue;
        const sample = compare(at - pressed.t0, a, [b, await shoot(none.page)], ...vp);
        if (sample) samples.push(sample);
        // This many changed pixels settle the question under any plausible rule, so stop early.
        if (sample && sample.changed.slice(2).reduce((x, y) => x + y) >= 200) return { status: "some", samples };
      }
      return { status: "all", samples };
    } finally {
      finished.resolve();
      await Promise.allSettled(copies.map(c => c.run));
    }
  };

  const unusable = (why: string): Paint => ({ status: "unusable", why, samples: [] });
  // Real time cannot be stopped for a picture, so take the frames that the browser itself streams.
  const film = async (key: string): Promise<Film | null> => {
    const frames: string[] = [];
    // A busy computer streams few pictures, so wait for pictures and not for a time.
    const more = async (page: Page) => {
      const from = frames.length;
      for (let i = 0; i < 60 && frames.length < from + 5; i++) await page.waitForTimeout(25);
    };
    return opened(
      async page => {
        await more(page);
        await page.keyboard.press(key);
        // The idle copy is watched as long as any close may take, so that slow changes elsewhere show up.
        if (key === "F9") await page.waitForTimeout(WATCH_MS);
        else await page.waitForFunction("__obs.open() === false", undefined, { timeout: WATCH_MS }).catch(() => {});
        await more(page);
        const { ticks, key: at } = (await page.evaluate("__stamp")) as any;
        await page.screencast.stop();
        return { ticks, key: at, frames };
      },
      async page => {
        await page.evaluate(STAMP);
        await page.screencast.start({
          onFrame: f => void frames.push(f.data.toString("base64")),
          size: { width: vp[0], height: vp[1] },
          quality: 100,
        });
      },
    );
  };
  const realPaint = async (): Promise<Paint> => {
    const [pressed, idle] = await Promise.all([film("Escape"), film("F9")]);
    if (!pressed || !idle) return unusable("panel-not-opened");
    const page = await browser.newPage();
    try {
      await page.evaluate(`window.__film = { diff: ${diff}, shots: {}, async add(name, data) {
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0)), image = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }))
        const c = document.createElement('canvas'), { width: w, height: h } = image
        c.width = w; c.height = h
        const g = c.getContext('2d', { willReadFrequently: true })
        g.drawImage(image, 0, 0)
        const x = g.getImageData(0, 0, w, h).data
        const cell = (i) => x[((h - 4) * w + i * 8 + 4) * 4], middle = (cell(0) + cell(1)) / 2
        let t = 0
        for (let i = 0; i < 16; i++) if (cell(i + 2) > middle) t |= 1 << i
        // The stamp itself, with the blocks that JPEG blends it into.
        for (let y = h - 16; y < h; y++) x.fill(0, y * w * 4, (y * w + 160) * 4)
        __film.shots[name] = { x, w, h }
        return t
      }, compare(name, controls) { const s = __film.shots, a = s[name]; return __film.diff(a.x, controls.map((c) => s[c].x), a.w, a.h) } }`);
      // The last frames before the key and, for the idle key, the last frames of all.
      const load = async (name: string, f: Film) => {
        const times: number[] = [];
        for (const [i, data] of f.frames.entries())
          times.push(await page.evaluate(([n, d]) => (window as any).__film.add(n, d), [`${name}${i}`, data] as const));
        return times;
      };
      const [times, idleTimes] = [await load("p", pressed), await load("i", idle)];
      const same = async (a: string, b: string) => !(await differs(a, [b])).changed.slice(1).some(Boolean);
      const differs = (name: string, controls: string[]) =>
        page.evaluate(([n, c]) => (window as any).__film.compare(n, c), [name, controls] as const) as Promise<
          ReturnType<typeof diff>
        >;
      const between = (name: string, all: number[], from: number, to: number) =>
        all.flatMap((t, i) => (t > from && t <= to ? [`${name}${i}`] : []));
      const before = between("p", times, 0, pressed.key).slice(-3),
        was = between("i", idleTimes, 0, idle.key).slice(-3),
        // The page has 100 ms to react to the idle key and must then stand still.
        settled = between("i", idleTimes, idle.key + 100, Infinity);
      if ([before, was, settled].some(some => some.length < 3)) return unusable("no-frames");
      for (const some of [before, was, settled])
        for (const name of some.slice(1)) if (!(await same(name, some[0]!))) return unusable("background-moves");
      if (!(await same(before[0]!, was[0]!))) return unusable("copies-differ");
      const samples: PaintSample[] = [];
      let missed = false;
      for (const tick of pressed.ticks.filter(k => k.t > pressed.key)) {
        if (tick.open === false) break;
        // The browser can move an animation on while the page is busy, so one stamp may be on several pictures.
        const shown = times.flatMap((t, i) => (t === tick.t ? [`p${i}`] : []));
        if (tick.open === null || !shown.length) missed = true;
        else
          for (const name of shown) {
            const { changed, box } = await differs(name, [before[0]!, settled[0]!]);
            if (changed.some(Boolean)) samples.push({ t: round(tick.t - pressed.key), changed, box });
          }
      }
      return { status: missed ? "some" : "all", samples };
    } finally {
      await page.close();
    }
  };

  const doubt = (r: { frames: Frame[] }) => Math.max(0, ...r.frames.map(f => f.early + f.later));
  let first = await escapeRun();
  if (!first) return { unknown: "panel-not-opened" };
  // A busy computer also makes the page late. Look again and keep the run with less doubt.
  if (doubt(first) >= 50 + 2 * FRAME) {
    const again = await escapeRun();
    if (again && doubt(again) < doubt(first)) first = again;
  }
  const { info, frames, watchedMs, end, requests } = first;
  const closed = frames.find(f => !f.open);
  // Record paint for every close that took longer than a frame. The recorder knows no deadline, so a new rule can be replayed on old traces.
  const paint: Paint =
    closed && closed.t > 17 ? await (clock ? ownedPaint(closed.t) : realPaint()) : { status: "none", samples: [] };
  const trap = info.modal && info.entry === "inside",
    // One step more than there are stops goes all the way round.
    steps = Math.min(info.focusables + 1, 40);
  const [backward, forward] = trap ? await Promise.all([keys(`Shift+${tab}`, steps), keys(tab, steps)]) : [[], []];
  return {
    ...info,
    opened: true,
    backward,
    forward,
    escape: frames,
    watchedMs,
    end,
    paint,
    requests,
    unknown: null,
  };
}
