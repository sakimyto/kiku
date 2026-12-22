// SPDX-License-Identifier: MIT
import type { Browser, Page } from "playwright-core";
import { readFileSync } from "node:fs";
import { decodePng } from "./png.ts";

// Evidence is what the browser did. It holds no judgement.
export interface Frame {
  readonly t: number;
  readonly open: boolean;
  readonly focus: "trigger" | "inside" | "chrome" | "outside";
}
export interface PanelTrace {
  readonly v: 1;
  readonly page: string;
  readonly viewport: string;
  readonly role: string;
  readonly modal: boolean;
  readonly focusables: number;
  readonly opened: boolean;
  readonly entry: Frame["focus"];
  readonly backward: readonly Frame["focus"][];
  readonly forward: readonly Frame["focus"][];
  readonly escape: readonly Frame[];
  readonly paintChangedAt: number | null;
  readonly unknown: string | null;
}
const CLOCK = readFileSync(new URL("./clock.js", import.meta.url), "utf8");
const TRIGGER = "[aria-haspopup]:not([aria-haspopup=false]), [popovertarget], [commandfor]";

const PROBE = `window.__obs = (() => {
  const deep = () => { let a = document.activeElement; while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; return a }
  const up = (n) => n.assignedSlot ?? n.parentNode ?? n.host ?? null
  const within = (n, p) => { for (let x = n; x; x = up(x)) if (x === p) return true; return false }
  const o = { trigger: null, panel: null,
    find() { o.trigger = document.querySelector(${JSON.stringify(TRIGGER)}); return !!o.trigger },
    bind() {
      const id = o.trigger.getAttribute('aria-controls') ?? o.trigger.getAttribute('popovertarget') ?? o.trigger.getAttribute('commandfor')
      o.panel = (id && document.getElementById(id)) || [...document.querySelectorAll('dialog[open],[role=dialog],[role=menu],[role=listbox],[popover]')].find(o.visible) || null
      if (!o.panel || !o.visible(o.panel)) return null
      const p = o.panel, f = [...p.querySelectorAll('a[href],button,input,select,textarea,[tabindex]')].filter((e) => !e.disabled && e.tabIndex >= 0 && o.visible(e))
      const r = p.getBoundingClientRect()
      return { role: p.getAttribute('role') ?? (p.tagName === 'DIALOG' ? 'dialog' : 'popover'), modal: p.getAttribute('aria-modal') === 'true' || p.matches('dialog:modal'), focusables: f.length, box: [r.x, r.y, r.width, r.height] }
    },
    visible(e) { const r = e.getBoundingClientRect(); return e.isConnected && e.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }) && r.width > 0 && r.height > 0 },
    look() { const a = deep(); return { t: window.__clock.now, open: !!o.panel && o.visible(o.panel), focus: a && o.trigger && within(a, o.trigger) ? 'trigger' : a && o.panel && within(a, o.panel) ? 'inside' : !a || a === document.body || a === document.documentElement ? 'chrome' : 'outside' } },
  }
  return o
})()`;

async function fork<T>(
  browser: Browser,
  url: string,
  vp: [number, number],
  run: (page: Page) => Promise<T>,
): Promise<T> {
  const ctx = await browser.newContext({ viewport: { width: vp[0], height: vp[1] }, reducedMotion: "reduce" });
  try {
    const page = await ctx.newPage();
    page.setDefaultTimeout(10000);
    await page.addInitScript(CLOCK);
    await page.goto(url);
    await page.evaluate(PROBE);
    await page.evaluate("__clock.step(200)");
    return await run(page);
  } finally {
    await ctx.close();
  }
}

// Real time only bounds the work. A run that hits the bound is unknown, never a verdict.
export async function tracePanel(
  browser: Browser,
  url: string,
  id: string,
  vp: [number, number],
  limitMs = 20000,
): Promise<PanelTrace> {
  let timer: any;
  const late = new Promise<PanelTrace>(r => {
    timer = setTimeout(
      () =>
        r({
          v: 1,
          page: id,
          viewport: vp.join("x"),
          role: "",
          modal: false,
          focusables: 0,
          opened: false,
          entry: "outside",
          backward: [],
          forward: [],
          escape: [],
          paintChangedAt: null,
          unknown: "deadline",
        }),
      limitMs,
    );
  });
  try {
    return await Promise.race([record(browser, url, id, vp), late]);
  } finally {
    clearTimeout(timer);
  }
}

async function record(browser: Browser, url: string, id: string, vp: [number, number]): Promise<PanelTrace> {
  const base = {
    v: 1 as const,
    page: id,
    viewport: vp.join("x"),
    role: "",
    modal: false,
    focusables: 0,
    opened: false,
    entry: "outside" as const,
    backward: [],
    forward: [],
    escape: [],
    paintChangedAt: null,
  };
  // Safari on macOS reaches buttons with Option+Tab.
  const tab = browser.browserType().name() === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
  const open = async (page: Page): Promise<any> => {
    if (!(await page.evaluate("__obs.find()"))) return null;
    const at = (await page.evaluate(
      "(() => { const t = __obs.trigger; t.scrollIntoView({ block: 'nearest', behavior: 'instant' }); t.focus(); const r = t.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()",
    )) as [number, number];
    // A mouse press on Safari for macOS takes focus off a native button, so open it with Enter there.
    if (tab === "Alt+Tab" && (await page.evaluate("__obs.trigger.matches('button,a[href],summary')")))
      await page.keyboard.press("Enter");
    else await page.mouse.click(at[0], at[1]);
    await page.evaluate("__clock.step(50)");
    return page.evaluate("__obs.bind()");
  };
  const keys = (key: string, n: number) =>
    fork(browser, url, vp, async page => {
      if (!(await open(page))) return [];
      const out: Frame["focus"][] = [];
      for (let i = 0; i < n; i++) {
        await page.keyboard.press(key);
        await page.evaluate("__clock.step(17)");
        let f = ((await page.evaluate("__obs.look()")) as Frame).focus;
        if (f === "chrome") {
          await page.keyboard.press(key);
          await page.evaluate("__clock.step(17)");
          f = ((await page.evaluate("__obs.look()")) as Frame).focus;
        }
        out.push(f);
        if (f !== "inside") break;
      }
      return out;
    });
  try {
    const press = <T>(key: string, then: (page: Page, info: any, entry: Frame["focus"], t0: number) => Promise<T>) =>
      fork(browser, url, vp, async page => {
        const info = await open(page);
        if (!info) return null;
        const entry = ((await page.evaluate("__obs.look()")) as Frame).focus;
        const t0 = (await page.evaluate("__clock.now")) as number;
        await page.keyboard.press(key);
        return then(page, info, entry, t0);
      });
    const escapeRun = () =>
      press("Escape", async (page, info, entry, t0) => {
        const frames: Frame[] = [];
        // Every timer, frame and animation end is one event. Record the panel when an event changed it, at that event's own time.
        for (const ms of [40, 312, 170]) {
          const seen = (await page.evaluate(`(async () => {
          const log = []; let last = ''
          const note = () => { const f = __obs.look(), k = f.open + f.focus; if (k !== last) { last = k; log.push(f) } }
          note(); __clock.onevent = note; await __clock.step(${ms}); note(); __clock.onevent = null; return log
        })()`)) as Frame[];
          for (const f of seen)
            if (frames.at(-1)?.open !== f.open || frames.at(-1)?.focus !== f.focus)
              frames.push({ ...f, t: Math.round((f.t - t0) * 10) / 10 });
          if (frames.some(f => !f.open && f.focus === "trigger")) break;
        }
        return { info, entry, frames, paintChangedAt: null as number | null };
      });
    // Feedback is whatever Escape painted that an idle key did not, at the same instant of the same page. Background motion is in both.
    const paintAfterEscape = async (instants: number[]): Promise<number | null> => {
      const gate = [Promise.withResolvers<Page>(), Promise.withResolvers<Page>()],
        done = Promise.withResolvers<void>();
      let start = 0;
      const runs = ["Escape", "F9"].map((key, i) =>
        press(key, async (page, _info, _entry, t0) => {
          start = t0;
          gate[i]!.resolve(page);
          await done.promise;
          return true;
        })
          .then(ran => {
            if (!ran) throw new Error("panel-not-opened");
          })
          .catch(e => {
            gate[i]!.reject(e);
            throw e;
          }),
      );
      try {
        const pages = await Promise.all(gate.map(g => g.promise));
        for (const t of instants) {
          // Just after a frame, because that is what a 60 Hz screen shows. A state that lives only between two frames is never seen.
          const at = Math.floor(((start + t) * 60) / 1000) * (1000 / 60) + 0.01;
          await Promise.all(pages.map(p => p.evaluate(`__clock.stepTo(${at})`)));
          if (!((await pages[0]!.evaluate("__obs.look()")) as Frame).open) return null;
          const shots = await Promise.all(pages.map(p => p.screenshot({ animations: "allow", caret: "hide" })));
          if (shots[0]!.equals(shots[1]!)) continue;
          const [x, y] = shots.map(b => decodePng(b).data) as [Uint8Array, Uint8Array];
          let n = 0;
          for (let k = 0; k < x.length; k++) if (Math.abs(x[k]! - y[k]!) > 2 && ++n > 8) return Math.round(t * 10) / 10;
        }
        return null;
      } finally {
        done.resolve();
        await Promise.allSettled(runs);
      }
    };
    const first = await escapeRun();
    const closedAt = first?.frames.find(f => !f.open)?.t;
    // Record paint for every close that took longer than a frame. The recorder knows no deadline, so a new rule can be replayed on old traces.
    if (first && closedAt !== undefined && closedAt > 17) {
      // The close time is known and the run repeats, so look at three instants first and at every frame only if they show nothing.
      const every = Array.from({ length: 31 }, (_, i) => ((i + 1) * 1000) / 60).filter(t => t < closedAt);
      first.paintChangedAt =
        (await paintAfterEscape([0.5, 0.25, 0.9].sort().map(k => k * closedAt))) ?? (await paintAfterEscape(every));
    }
    if (!first) return { ...base, unknown: "panel-not-opened" };
    const trap = first.info.modal && first.entry === "inside";
    const [backward, forward] = trap ? await Promise.all([keys(`Shift+${tab}`, 3), keys(tab, 6)]) : [[], []];
    return {
      ...base,
      role: first.info.role,
      modal: first.info.modal,
      focusables: first.info.focusables,
      opened: true,
      entry: first.entry,
      backward,
      forward,
      escape: first.frames,
      paintChangedAt: first.paintChangedAt,
      unknown: null,
    };
  } catch (e: any) {
    return { ...base, unknown: String(e.message).split("\n")[0]!.slice(0, 90) };
  }
}
