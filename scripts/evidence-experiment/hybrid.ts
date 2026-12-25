// SPDX-License-Identifier: MIT
// Stage 2 State-Isolated + 2-Shot Static Pixel-Diff Hybrid Recorder & Judge.
// Eliminates continuous 25fps/60fps screencast streaming and adoptedStyleSheets stamps.
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { decodePng, type Bitmap } from "./png.ts";
import { RULE_CODES, type GeneratedCase, type GeneratedWidget, type GroundTruth, type RuleCode } from "./generator.ts";

export type FocusState = "trigger" | "inside" | "chrome" | "outside" | "unclear";

export interface EscapeLook {
  readonly t: number;
  readonly early: number;
  /** true = panel open & visible in DOM; false = closed; null = replaced by ambiguous same-role panel */
  readonly open: boolean | null;
  readonly focus: FocusState;
  /** true when a newly visible element outside panel overlaps panelBox after panel closed */
  readonly replacedOverlap: boolean;
  /** true when panel is visually inside viewport with non-zero rect, opacity, and non-empty clip-path */
  readonly inView: boolean;
}

export interface PixelSeen {
  readonly tFrom: number;
  readonly tTo: number;
  readonly gone: number;
  readonly there: number;
  readonly panelPx: number;
  readonly changedFromOpenedPx: number;
  /** Largest square side (px) of panel pixels still matching opened and differing from bare/beforeClick. */
  readonly residualSquarePx: number;
  /** Largest square side (px) of pixels inside panelBox differing from both bare and beforeClick. */
  readonly nonGoneSquarePx: number;
  /** Viewport CSS pixel bounding box of changed pixels [left, top, right, bottom] (Law 6). */
  readonly changedBox: readonly [number, number, number, number];
}

export interface TrapSample {
  readonly t: number;
  readonly early: number;
  readonly focus: FocusState;
  readonly open: boolean | null;
  readonly at: number;
}

export interface TrapStep {
  readonly moved: "moved" | "refused" | "unseen";
  readonly at: number;
  readonly focus: FocusState;
  readonly open: boolean | null;
  readonly restMs: number;
  readonly samples: readonly TrapSample[];
}

export interface TrapWalk {
  readonly stops: readonly TrapStep[];
  readonly endShot: PixelSeen;
  readonly finalWatchedMs: number;
}

export interface FeedbackEvidence {
  readonly panelOwnChange: boolean;
  readonly stayedOpenAfterChange: boolean;
  readonly occluderMutated: boolean;
  readonly midShots: readonly PixelSeen[];
  readonly midShotsChanged: number;
  readonly backgroundQuiet: boolean;
}

export interface ClipEvidenceHybrid {
  readonly status: "measured" | "unknown";
  readonly reason?: string;
  readonly lostPx: number;
  readonly by: { readonly selector: string; readonly lostPx: number } | null;
  readonly shots: number;
  readonly topLayer: boolean;
  /** Viewport CSS pixel bounding box of lost pixels [left, top, right, bottom] (Law 6). */
  readonly lostBox: readonly [number, number, number, number] | null;
}

export interface HybridTrace {
  readonly v: 5;
  readonly engine: string;
  readonly page: string;
  readonly widgetIndex: number;
  readonly triggerSelector: string;
  readonly viewport: string;
  readonly role: string;
  readonly modal: boolean;
  readonly topLayer: boolean;
  readonly openUnknown: string | null;
  readonly entryWatchedMs: number;
  readonly entrySamples: readonly TrapSample[];
  readonly backward: TrapWalk | null;
  readonly forward: TrapWalk | null;
  readonly escape: {
    readonly preFocus: FocusState;
    readonly preOpen: boolean;
    readonly watchedMs: number;
    readonly looks: readonly EscapeLook[];
    readonly openedShot: PixelSeen;
    readonly afterShot: PixelSeen;
    readonly feedback: FeedbackEvidence;
  } | null;
  readonly clip: ClipEvidenceHybrid | null;
  readonly unknown: string | null;
}

export interface HybridVerdict {
  readonly code: RuleCode;
  readonly state: "violated" | "held" | "unknown";
  readonly reason?: string;
  readonly box?: readonly [number, number, number, number];
}

const WATCH_MS = 640;
const FRAME = 1000 / 60;
const MID_SHOT_OFFSETS_MS = [15, 95, 195, 310, 430] as const;

const TRIGGER_DEFAULT = "[aria-haspopup]:not([aria-haspopup=false]), [popovertarget], [commandfor]";
const PANEL_SELECTOR = "dialog[open],[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[popover]";

// Runs BEFORE any page script so native timers/clocks and capture-phase keydown hooks cannot be bypassed.
const HYBRID_INIT_SCRIPT = `(() => {
  window.__native = {
    now: performance.now.bind(performance),
    later: window.setTimeout.bind(window),
    clearLater: window.clearTimeout.bind(window),
    raf: window.requestAnimationFrame.bind(window),
  };
  window.__kikuKeyHook = null;
  window.__kikuFocusHook = null;
  window.addEventListener('keydown', (e) => {
    if (typeof window.__kikuKeyHook === 'function') window.__kikuKeyHook(e);
  }, true);
  window.addEventListener('focusin', (e) => {
    if (typeof window.__kikuFocusHook === 'function') window.__kikuFocusHook(e);
  }, true);
  window.addEventListener('focusout', (e) => {
    if (typeof window.__kikuFocusHook === 'function') window.__kikuFocusHook(e);
  }, true);
})();`;

const HYBRID_PROBE_SCRIPT = `window.__hobs = (() => {
  const { now, later, clearLater, raf } = window.__native;
  const PANEL_SEL = ${JSON.stringify(PANEL_SELECTOR)};
  const deepActive = () => {
    let a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    return a;
  };
  const up = (n) => n ? (n.assignedSlot || n.parentNode || n.host || null) : null;
  const within = (n, p) => { for (let x = n; x; x = up(x)) if (x === p) return true; return false; };
  const roleOf = (e) => e.getAttribute('role') || (e.tagName === 'DIALOG' ? 'dialog' : 'popover');
  const allNodes = (root) => {
    const out = [];
    const walk = (r) => {
      for (const e of r.querySelectorAll('*')) {
        out.push(e);
        if (e.shadowRoot) walk(e.shadowRoot);
      }
    };
    walk(root);
    return out;
  };
  const isVisible = (e) => {
    if (!e || !e.isConnected) return false;
    const r = e.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    if (typeof e.checkVisibility === 'function') {
      return e.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true });
    }
    const cs = getComputedStyle(e);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity || '1') > 0;
  };
  const isInViewport = (e) => {
    if (!isVisible(e)) return false;
    const r = e.getBoundingClientRect();
    if (r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight) return false;
    const cs = getComputedStyle(e);
    if (/inset\\(\\s*100%/.test(cs.clipPath || '')) return false;
    return true;
  };
  const shownPanels = () => allNodes(document).filter((e) => e.matches(PANEL_SEL) && isVisible(e));
  const rectsOverlap = (a, b) => a.right > b.left + 1 && a.left < b.right - 1 && a.bottom > b.top + 1 && a.top < b.bottom - 1;
  const targetId = () => o.trigger && (o.trigger.getAttribute('aria-controls') || o.trigger.getAttribute('popovertarget') || o.trigger.getAttribute('commandfor'));

  const visualSnap = (p) => {
    if (!p || !p.isConnected) return '';
    const cs = getComputedStyle(p);
    const r = p.getBoundingClientRect();
    const vals = [...p.querySelectorAll('input,textarea,select')].map((el) => el.value).join('\\x1f');
    return [cs.opacity, cs.transform, cs.backgroundColor, cs.color, cs.borderColor, cs.clipPath, cs.filter, Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height), vals].join('|');
  };

  const met = new Map();
  let landed = false;
  let lastTab = null;
  let wasAt = -1;

  const o = {
    trigger: null,
    panel: null,
    role: '',
    panelRect: null,
    beforePanels: [],
    wasVisibleBeforeClick: new WeakSet(),
    preEscapeVisible: new WeakSet(),
    preOccluders: [],
    mutatedOccluders: new Set(),
    entryWatch: null,
    escState: null,

    find(sel) {
      o.trigger = document.querySelector(sel || ${JSON.stringify(TRIGGER_DEFAULT)});
      if (!o.trigger) return null;
      const r = o.trigger.getBoundingClientRect();
      if (r.top < 0 || r.top > 260 || r.bottom > innerHeight - 160) {
        o.trigger.scrollIntoView({ block: 'start', behavior: 'instant' });
      }
      const b = o.trigger.getBoundingClientRect();
      return { cx: b.left + b.width / 2, cy: b.top + b.height / 2, isNativeBtn: o.trigger.matches('button,a[href],summary') };
    },

    focusTrigger() {
      if (!o.trigger) return null;
      o.trigger.focus({ preventScroll: true });
      const b = o.trigger.getBoundingClientRect();
      return { cx: b.left + b.width / 2, cy: b.top + b.height / 2 };
    },

    snapshotBeforeClick() {
      o.beforePanels = shownPanels();
      const ws = new WeakSet();
      for (const e of allNodes(document)) {
        if (isVisible(e)) ws.add(e);
      }
      o.wasVisibleBeforeClick = ws;
      const id = targetId();
      const named = id && document.getElementById(id);
      if (named && isVisible(named) && !o.beforePanels.includes(named)) o.beforePanels.push(named);
      o._clickStart = null;
      const stampClick = () => { if (o._clickStart === null) o._clickStart = now(); };
      o.trigger.addEventListener('click', stampClick, { capture: true, once: true });
      window.__kikuKeyHook = (e) => { if (e.key === 'Enter') stampClick(); };
    },

    bind() {
      const id = targetId();
      const fresh = shownPanels().filter((e) => !o.beforePanels.includes(e));
      const outer = fresh.filter((e) => !fresh.some((x) => x !== e && within(e, x)));
      const named = id && document.getElementById(id);
      if (!named && outer.length > 1) return 'several-panels';
      o.panel = named || outer[0] || null;
      if (!o.panel || !isVisible(o.panel)) return 'panel-not-opened';
      if (o.beforePanels.includes(o.panel) || o.wasVisibleBeforeClick.has(o.panel)) return 'panel-already-visible';
      const b = o.panel.getBoundingClientRect();
      o.panelRect = { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
      o.role = roleOf(o.panel);
      o.beforePanels = shownPanels();
      const topLayer = o.panel.matches(':modal') || o.panel.matches(':popover-open');
      let hasClipper = false;
      if (!topLayer) {
        for (let a = up(o.panel); a && a.nodeType === 1; a = up(a)) {
          const cs = getComputedStyle(a);
          const root = a === document.documentElement || a === document.body;
          if (
            cs.clipPath !== 'none' ||
            cs.clip !== 'auto' ||
            (cs.maskImage && cs.maskImage !== 'none') ||
            /paint|strict|content/.test(cs.contain) ||
            cs.contentVisibility !== 'visible' ||
            (!root && (cs.overflowX !== 'visible' || cs.overflowY !== 'visible'))
          ) {
            hasClipper = true;
            break;
          }
        }
      }
      return {
        box: [b.left, b.top, b.right, b.bottom],
        role: o.role,
        modal: o.panel.getAttribute('aria-modal') === 'true' || o.panel.matches('dialog:modal'),
        topLayer,
        hasClipper,
      };
    },

    open() {
      if (!o.panel) return false;
      if (!o.panel.isConnected) {
        const byId = o.panel.id && document.getElementById(o.panel.id);
        if (byId) o.panel = byId;
      }
      if (isVisible(o.panel)) return true;
      return shownPanels().some((e) => !o.beforePanels.includes(e) && roleOf(e) === o.role) ? null : false;
    },

    focus() {
      if (o.trigger && !o.trigger.isConnected) {
        const byId = o.trigger.id && document.getElementById(o.trigger.id);
        if (byId) o.trigger = byId;
      }
      const a = deepActive();
      const around =
        a &&
        a !== document.body &&
        a !== document.documentElement &&
        [o.trigger, o.panel].some((e) => e && a !== e && within(e, a));
      if (a && o.trigger && within(a, o.trigger)) return 'trigger';
      if (a && o.panel && within(a, o.panel)) return 'inside';
      if (around || (o.trigger && !o.trigger.isConnected)) return 'unclear';
      if (!a || a === document.body || a === document.documentElement) return 'chrome';
      return 'outside';
    },

    hasReplacedOverlap() {
      if (!o.panelRect) return false;
      for (const e of allNodes(document)) {
        if (e === o.panel || (o.panel && within(e, o.panel))) continue;
        if (o.panel && within(o.panel, e)) continue;
        if (o.preEscapeVisible.has(e)) continue;
        if (!isVisible(e)) continue;
        const r = e.getBoundingClientRect();
        if (r.width >= 16 && r.height >= 16 && rectsOverlap(r, o.panelRect)) return true;
      }
      return false;
    },

    watchEntry(watchMs) {
      window.__kikuKeyHook = null;
      const start = typeof o._clickStart === 'number' ? o._clickStart : now();
      const samples = [];
      let seen = now();
      let gap = 0;
      let lastKey = '';
      const note = () => {
        const at = now();
        gap = Math.max(gap, at - seen);
        seen = at;
        const a = deepActive();
        if (!met.has(a)) met.set(a, met.size);
        const f = o.focus();
        const op = o.open();
        const k = f + '|' + op;
        if (k !== lastKey) {
          lastKey = k;
          samples.push({ t: Math.round((at - start) * 10) / 10, early: samples.length === 0 ? 0 : Math.round(gap * 10) / 10, focus: f, open: op, at: met.get(a) });
        }
      };
      return new Promise((resolve) => {
        let done = false;
        let timerId = 0;
        const mo = new MutationObserver(note);
        mo.observe(document, { subtree: true, childList: true, attributes: true });
        window.__kikuFocusHook = note;
        const finish = () => {
          if (done) return;
          done = true;
          clearLater(timerId);
          mo.disconnect();
          window.__kikuFocusHook = null;
          note();
          resolve({ watchedMs: Math.floor(now() - start), samples });
        };
        const beat = () => {
          if (done) return;
          note();
          if (now() - start >= watchMs) { finish(); return; }
          timerId = later(beat, 4);
        };
        const frame = () => {
          if (done) return;
          note();
          raf(frame);
        };
        beat();
        raf(frame);
      });
    },

    armTab() {
      landed = false;
      lastTab = null;
      const a = deepActive();
      if (!met.has(a)) met.set(a, met.size);
      wasAt = met.get(a);
      const samples = [];
      let start = null;
      let seen = 0;
      let gap = 0;
      let lastKey = '';
      const record = () => {
        if (start === null) return;
        const at = now();
        gap = Math.max(gap, at - seen);
        seen = at;
        const cur = deepActive();
        if (!met.has(cur)) met.set(cur, met.size);
        const id = met.get(cur);
        const f = o.focus();
        const op = o.open();
        const k = f + '|' + op + '|' + id;
        if (k !== lastKey) {
          lastKey = k;
          samples.push({ t: Math.round((at - start) * 10) / 10, early: samples.length === 0 ? 0 : Math.round(gap * 10) / 10, focus: f, open: op, at: id });
        }
      };
      o._tabState = { samples, getStart: () => start, record };
      window.__kikuKeyHook = (e) => {
        if (e.key === 'Tab' && start === null) {
          lastTab = e;
          const n = now();
          start = seen = (typeof e.timeStamp === 'number' && e.timeStamp <= n && n - e.timeStamp <= 20) ? e.timeStamp : n;
          o._tabStart = start;
          record();
        }
      };
      window.__kikuFocusHook = () => {
        landed = true;
        record();
      };
    },

    waitTabStep(quietMs, fullWatchMs, forceFullWatch) {
      const st = o._tabState;
      return new Promise((resolve) => {
        let done = false;
        let timerId = 0;
        let lastMoveAt = now();
        let everLeft = false;
        const mo = new MutationObserver(() => st.record());
        mo.observe(document, { subtree: true, childList: true, attributes: true });
        let prevCount = st.samples.length;
        const finish = () => {
          if (done) return;
          done = true;
          clearLater(timerId);
          mo.disconnect();
          window.__kikuKeyHook = null;
          window.__kikuFocusHook = null;
          st.record();
          const s0 = st.getStart() ?? now();
          o._tabStart = s0;
          o._tabLastSeen = now();
          const cur = deepActive();
          if (!met.has(cur)) met.set(cur, met.size);
          const at = met.get(cur);
          const moved = landed || at !== wasAt ? 'moved' : lastTab && lastTab.defaultPrevented ? 'refused' : 'unseen';
          resolve({
            moved,
            at,
            focus: o.focus(),
            open: o.open(),
            restMs: Math.floor(now() - s0),
            samples: st.samples,
          });
        };
        const tick = () => {
          if (done) return;
          st.record();
          const s0 = st.getStart();
          const curNow = now();
          if (st.samples.length !== prevCount) {
            prevCount = st.samples.length;
            lastMoveAt = curNow;
          }
          const f = o.focus();
          const op = o.open();
          if (f === 'outside' || f === 'trigger') everLeft = true;
          const elapsed = s0 === null ? 0 : curNow - s0;
          // Immediate chrome escape (e.g. native dialog cycling or blur-on-tab) returns fast so harness can do 1 chrome retry.
          if (!forceFullWatch && !everLeft && f === 'chrome' && op === true && elapsed >= 20) {
            finish();
            return;
          }
          const target = forceFullWatch || everLeft ? fullWatchMs : quietMs;
          const quietElapsed = curNow - lastMoveAt;
          if (elapsed >= target && (forceFullWatch || everLeft || quietElapsed >= 60)) {
            finish();
            return;
          }
          if (elapsed >= fullWatchMs) {
            finish();
            return;
          }
          timerId = later(tick, 4);
        };
        const frame = () => {
          if (done) return;
          st.record();
          raf(frame);
        };
        tick();
        raf(frame);
      });
    },

    watchFinalSettle(alreadyElapsedMs, fullWatchMs, existingSamples) {
      const baseStart = typeof o._tabStart === 'number' ? o._tabStart : now() - alreadyElapsedMs;
      const samples = existingSamples ? [...existingSamples] : [];
      let seen = typeof o._tabLastSeen === 'number' ? o._tabLastSeen : now();
      let gap = Math.max(0, now() - seen);
      let lastKey = samples.length ? samples[samples.length - 1].focus + '|' + samples[samples.length - 1].open + '|' + samples[samples.length - 1].at : '';
      const record = () => {
        const at = now();
        gap = Math.max(gap, at - seen);
        seen = at;
        const cur = deepActive();
        if (!met.has(cur)) met.set(cur, met.size);
        const id = met.get(cur);
        const f = o.focus();
        const op = o.open();
        const k = f + '|' + op + '|' + id;
        if (k !== lastKey) {
          lastKey = k;
          samples.push({ t: Math.round((at - baseStart) * 10) / 10, early: Math.round(gap * 10) / 10, focus: f, open: op, at: id });
        }
      };
      return new Promise((resolve) => {
        let done = false;
        let timerId = 0;
        const mo = new MutationObserver(record);
        mo.observe(document, { subtree: true, childList: true, attributes: true });
        window.__kikuFocusHook = record;
        const finish = () => {
          if (done) return;
          done = true;
          clearLater(timerId);
          mo.disconnect();
          window.__kikuFocusHook = null;
          record();
          resolve({ watchedMs: Math.floor(now() - baseStart), samples });
        };
        const tick = () => {
          if (done) return;
          record();
          if (now() - baseStart >= fullWatchMs) { finish(); return; }
          timerId = later(tick, 4);
        };
        const frame = () => {
          if (done) return;
          record();
          raf(frame);
        };
        tick();
        raf(frame);
      });
    },

    armEscape() {
      const preVisible = new WeakSet();
      const preOcc = [];
      const preOccRects = new Map();
      for (const e of allNodes(document)) {
        if (!isVisible(e)) continue;
        preVisible.add(e);
        if (e !== o.panel && o.panel && !within(e, o.panel) && !within(o.panel, e) && o.panelRect) {
          const r = e.getBoundingClientRect();
          if (rectsOverlap(r, o.panelRect)) {
            preOcc.push(e);
            preOccRects.set(e, [r.left, r.top, r.right, r.bottom]);
          }
        }
      }
      o.preEscapeVisible = preVisible;
      o.preOccluders = preOcc;
      o.mutatedOccluders = new Set();

      const preFocus = o.focus();
      const preOpen = o.open() === true;
      const baseSnap = visualSnap(o.panel);
      const looks = [];
      let start = null;
      let seen = 0;
      let gap = 0;
      let frameAt = now();
      let slowFrame = ${FRAME};
      let moving = false;
      let lastKey = '';
      let panelOwnChange = false;
      let panelChangedAtFrame = -1;
      let frameIndex = 0;
      let stayedOpenAfterChange = false;
      let resolveDone;
      const donePromise = new Promise((r) => { resolveDone = r; });

      const checkPanelAnim = () => {
        if (!o.panel || !o.panel.isConnected) return false;
        if (typeof o.panel.getAnimations === 'function') {
          const anims = o.panel.getAnimations({ subtree: true });
          if (anims.some((a) => a.playState === 'running' || a.playState === 'pending')) return true;
        }
        return false;
      };

      let stopped = false;
      let timerId = 0;
      const note = (isFrame) => {
        if (start === null || stopped) return;
        const at = now();
        gap = Math.max(gap, at - seen);
        if (isFrame) {
          slowFrame = Math.max(slowFrame, at - frameAt);
          frameAt = at;
          frameIndex++;
        }
        seen = at;
        if (document.getAnimations && document.getAnimations().length > 0) moving = true;
        const op = o.open();
        const foc = o.focus();
        const rep = op !== true ? o.hasReplacedOverlap() : false;
        const inView = op === true ? isInViewport(o.panel) : false;

        if (op === true) {
          if (checkPanelAnim() || visualSnap(o.panel) !== baseSnap) {
            if (!panelOwnChange) {
              panelOwnChange = true;
              panelChangedAtFrame = frameIndex;
            } else if (isFrame && frameIndex > panelChangedAtFrame) {
              stayedOpenAfterChange = true;
            }
          }
        }

        const k = op + '|' + foc + '|' + rep + '|' + inView;
        if (k !== lastKey) {
          const prevOpen = looks.length ? looks[looks.length - 1].open : preOpen;
          lastKey = k;
          // Frame-alignment slack (2 * slowFrame) applies only to animation-driven open/close transitions, not post-close focus timers.
          const openChanged = op !== prevOpen;
          const early = looks.length === 0 ? 0 : gap + (moving && openChanged ? 2 * slowFrame : 0);
          looks.push({
            t: Math.round((at - start) * 10) / 10,
            early: Math.round(early * 10) / 10,
            open: op,
            focus: foc,
            replacedOverlap: rep,
            inView,
          });
        }
        if (at - start >= ${WATCH_MS}) {
          stopped = true;
          clearLater(timerId);
          mo.disconnect();
          window.__kikuKeyHook = null;
          window.__kikuFocusHook = null;
          const occluderRects = [...o.mutatedOccluders].map((el) => {
            const r = el.getBoundingClientRect();
            const r0 = preOccRects.get(el) || [r.left, r.top, r.right, r.bottom];
            return [Math.min(r0[0], r.left), Math.min(r0[1], r.top), Math.max(r0[2], r.right), Math.max(r0[3], r.bottom)];
          });
          resolveDone({
            preFocus,
            preOpen,
            watchedMs: Math.floor(at - start),
            looks,
            panelOwnChange,
            stayedOpenAfterChange,
            occluderMutated: o.mutatedOccluders.size > 0,
            occluderRects,
            startMs: start,
          });
        }
      };

      const mo = new MutationObserver((recs) => {
        for (const rec of recs) {
          const t = rec.target.nodeType === 1 ? rec.target : rec.target.parentElement;
          if (!t) continue;
          for (const occ of o.preOccluders) {
            if (within(t, occ)) o.mutatedOccluders.add(occ);
          }
        }
        note(false);
      });
      mo.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });

      window.__kikuKeyHook = (e) => {
        if (e.key === 'Escape' && start === null) {
          const n = now();
          start = seen = (typeof e.timeStamp === 'number' && e.timeStamp <= n && n - e.timeStamp <= 20) ? e.timeStamp : n;
          frameAt = start;
          looks.push({ t: 0, early: 0, open: preOpen, focus: preFocus, replacedOverlap: false, inView: preOpen && isInViewport(o.panel) });
          lastKey = preOpen + '|' + preFocus + '|false|' + (preOpen && isInViewport(o.panel));
          // Check immediately after page capture + bubble listeners in microtask
          queueMicrotask(() => note(false));
        }
      };
      window.__kikuFocusHook = () => note(false);

      const beat = () => {
        if (stopped) return;
        note(false);
        timerId = later(beat, 4);
      };
      const frame = () => {
        if (stopped) return;
        note(true);
        raf(frame);
      };
      beat();
      raf(frame);

      o.escState = {
        done: donePromise,
        waitOffset: (offsetMs) => new Promise((resolve) => {
          const check = () => {
            if (stopped) { resolve({ shoot: false, tFrom: 0, ownChange: panelOwnChange }); return; }
            if (start === null) { later(check, 4); return; }
            const elapsed = now() - start;
            const op = o.open();
            const rep = op !== true && o.hasReplacedOverlap();
            if (elapsed >= offsetMs) {
              resolve({ shoot: op === true || rep, tFrom: Math.round(elapsed * 10) / 10, ownChange: panelOwnChange });
              return;
            }
            if (op !== true && !rep) {
              resolve({ shoot: false, tFrom: Math.round(elapsed * 10) / 10, ownChange: panelOwnChange });
              return;
            }
            later(check, Math.min(12, Math.max(4, offsetMs - elapsed)));
          };
          check();
        }),
        nowRel: () => (start === null ? 0 : Math.round((now() - start) * 10) / 10),
      };
      return { preFocus, preOpen };
    },
  };
  return o;
})();`;

const round1 = (n: number) => Math.round(n * 10) / 10;

interface RectBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

function clampBox(box: readonly [number, number, number, number], vw: number, vh: number): RectBox | null {
  const x = Math.max(0, Math.floor(box[0]));
  const y = Math.max(0, Math.floor(box[1]));
  const x2 = Math.min(vw, Math.ceil(box[2]));
  const y2 = Math.min(vh, Math.ceil(box[3]));
  const width = x2 - x;
  const height = y2 - y;
  if (width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

function insideAnyRect(
  gx: number,
  gy: number,
  rects: readonly (readonly [number, number, number, number])[],
): boolean {
  for (const r of rects) {
    if (gx >= r[0] - 2 && gx <= r[2] + 2 && gy >= r[1] - 2 && gy <= r[3] + 2) return true;
  }
  return false;
}

/**
 * Pure pixel comparison between full-viewport bare/beforeClick bitmaps and a clipped panel shot.
 * Computes gone share, there share, residual panel square (defeating swap-transparent),
 * non-gone square (defeating swap-red), and exact changed bounding box (Law 6).
 */
export function comparePanelShot(
  shot: Bitmap,
  bare: Bitmap,
  before: Bitmap,
  opened: Bitmap,
  clip: RectBox,
  tFrom: number,
  tTo: number,
  occluderRects: readonly (readonly [number, number, number, number])[] = [],
): PixelSeen {
  const w = Math.min(shot.width, opened.width, clip.width, bare.width - clip.x, before.width - clip.x);
  const h = Math.min(shot.height, opened.height, clip.height, bare.height - clip.y, before.height - clip.y);
  if (w <= 0 || h <= 0) {
    return {
      tFrom,
      tTo,
      gone: 0,
      there: 0,
      panelPx: 0,
      changedFromOpenedPx: 0,
      residualSquarePx: 0,
      nonGoneSquarePx: 0,
      changedBox: [0, 0, 0, 0],
    };
  }

  let panelPx = 0;
  let gone = 0;
  let there = 0;
  let changedFromOpenedPx = 0;
  let minX = w;
  let minY = h;
  let maxX = 0;
  let maxY = 0;

  const residualDp = new Uint16Array(w * h);
  const nonGoneDp = new Uint16Array(w * h);
  let residualSquarePx = 0;
  let nonGoneSquarePx = 0;

  for (let cy = 0; cy < h; cy++) {
    const gy = clip.y + cy;
    const bareRow = gy * bare.width;
    const beforeRow = gy * before.width;
    const shotRow = cy * shot.width;
    const openRow = cy * opened.width;

    for (let cx = 0; cx < w; cx++) {
      const gx = clip.x + cx;
      if (occluderRects.length && insideAnyRect(gx, gy, occluderRects)) continue;

      const bi = (bareRow + gx) * bare.bpp;
      const fi = (beforeRow + gx) * before.bpp;
      const oi = (openRow + cx) * opened.bpp;
      const si = (shotRow + cx) * shot.bpp;

      const br = bare.data[bi]!;
      const bg = bare.data[bi + 1]!;
      const bb = bare.data[bi + 2]!;
      const fr = before.data[fi]!;
      const fg = before.data[fi + 1]!;
      const fb = before.data[fi + 2]!;
      const or = opened.data[oi]!;
      const og = opened.data[oi + 1]!;
      const ob = opened.data[oi + 2]!;
      const sr = shot.data[si]!;
      const sg = shot.data[si + 1]!;
      const sb = shot.data[si + 2]!;

      const diffFromOpened = Math.max(Math.abs(sr - or), Math.abs(sg - og), Math.abs(sb - ob));
      const diffFromBare = Math.max(Math.abs(sr - br), Math.abs(sg - bg), Math.abs(sb - bb));
      const diffFromBefore = Math.max(Math.abs(sr - fr), Math.abs(sg - fg), Math.abs(sb - fb));
      const idx = cy * w + cx;

      if (diffFromBare > 8 && diffFromBefore > 8) {
        const v = cx && cy ? 1 + Math.min(nonGoneDp[idx - 1]!, nonGoneDp[idx - w]!, nonGoneDp[idx - w - 1]!) : 1;
        nonGoneDp[idx] = v;
        if (v > nonGoneSquarePx) nonGoneSquarePx = v;
      }

      if (diffFromOpened > 6) {
        changedFromOpenedPx++;
        if (cx < minX) minX = cx;
        if (cy < minY) minY = cy;
        if (cx + 1 > maxX) maxX = cx + 1;
        if (cy + 1 > maxY) maxY = cy + 1;
      }

      const openDiffBefore = Math.max(Math.abs(or - fr), Math.abs(og - fg), Math.abs(ob - fb));
      const openDiffBare = Math.max(Math.abs(or - br), Math.abs(og - bg), Math.abs(ob - bb));
      if (openDiffBefore <= 8 || openDiffBare <= 8) continue;

      panelPx++;

      if (diffFromBefore <= 2 || diffFromBare <= 2) {
        gone++;
      } else {
        const s0 = or - fr;
        const s1 = og - fg;
        const s2 = ob - fb;
        const m0 = sr - fr;
        const m1 = sg - fg;
        const m2 = sb - fb;
        const len = s0 * s0 + s1 * s1 + s2 * s2;
        const part = len > 0 ? (m0 * s0 + m1 * s1 + m2 * s2) / len : 0;
        if (part > 0 && part < 1.1) {
          const off = Math.max(Math.abs(m0 - part * s0), Math.abs(m1 - part * s1), Math.abs(m2 - part * s2));
          if (off <= 6) there++;
        }
        if (diffFromBare > 8 && diffFromBefore > 8 && diffFromOpened <= 16) {
          const rv =
            cx && cy ? 1 + Math.min(residualDp[idx - 1]!, residualDp[idx - w]!, residualDp[idx - w - 1]!) : 1;
          residualDp[idx] = rv;
          if (rv > residualSquarePx) residualSquarePx = rv;
        }
      }
    }
  }

  const share = (n: number) => (panelPx ? Math.round((n / panelPx) * 1000) / 1000 : 0);
  const changedBox: [number, number, number, number] =
    changedFromOpenedPx > 0 ? [clip.x + minX, clip.y + minY, clip.x + maxX, clip.y + maxY] : [0, 0, 0, 0];

  return {
    tFrom: round1(tFrom),
    tTo: round1(tTo),
    gone: share(gone),
    there: share(there),
    panelPx,
    changedFromOpenedPx,
    residualSquarePx,
    nonGoneSquarePx,
    changedBox,
  };
}

// ---------- Upgraded 2-Shot Pixel Ancestor Clipping (Fixes Review 4 Clipped ::after!) ----------

const CLIP_MARK = "data-k-fork";
const CLIP_FAINT = 16;
const CLIP_VISIBLE = 1;

async function clipMask(page: Page, box: RectBox) {
  const shot = async (color: string) => {
    await page.evaluate(
      ([m, c]) => {
        let style = document.getElementById("__kiku_clip_recolor") as HTMLStyleElement | null;
        if (!style) {
          style = document.createElement("style");
          style.id = "__kiku_clip_recolor";
          document.head.appendChild(style);
        }
        // Recolor panel, descendants, AND ::before / ::after pseudo-elements (fixes Review 4 clipped ::after!).
        style.textContent = `
          [${m}="panel"],
          [${m}="panel"] *,
          [${m}="panel"]::before,
          [${m}="panel"]::after,
          [${m}="panel"] *::before,
          [${m}="panel"] *::after {
            background: ${c} !important;
            background-image: none !important;
            color: ${c} !important;
            border-color: ${c} !important;
            fill: ${c} !important;
            stroke: ${c} !important;
            box-shadow: none !important;
            outline: none !important;
            transition: none !important;
            animation: none !important;
          }
        `;
      },
      [CLIP_MARK, color] as const,
    );
    return decodePng(await page.screenshot({ clip: box, animations: "allow", caret: "hide", scale: "css" }));
  };
  const a = await shot("rgb(255, 0, 255)");
  const b = await shot("rgb(0, 255, 0)");
  const share = new Uint8Array(a.width * a.height);
  for (let i = 0; i < share.length; i++) {
    share[i] = Math.abs(a.data[i * a.bpp + 1]! - b.data[i * b.bpp + 1]!);
  }
  return { width: a.width, height: a.height, share };
}

type ClipMask = Awaited<ReturnType<typeof clipMask>>;

function clipThickness(full: ClipMask, seen: ClipMask, floor: number, originX: number, originY: number) {
  const { width: w, height: h } = full;
  const dp = new Uint16Array(w * h);
  let best = 0;
  let minX = w;
  let minY = h;
  let maxX = 0;
  let maxY = 0;
  let any = false;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (full.share[i]! < floor || seen.share[i]! * 2 >= full.share[i]!) continue;
      any = true;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x + 1 > maxX) maxX = x + 1;
      if (y + 1 > maxY) maxY = y + 1;
      dp[i] = x && y ? 1 + Math.min(dp[i - 1]!, dp[i - w]!, dp[i - w - 1]!) : 1;
      if (dp[i]! > best) best = dp[i]!;
    }
  }
  const lostBox: [number, number, number, number] | null = any
    ? [originX + minX, originY + minY, originX + maxX, originY + maxY]
    : null;
  return { best, lostBox };
}

/**
 * Targeted 2-shot pixel clipping measure.
 * Recolors panel + descendants + ::before/::after pseudo-elements, lifts candidate clipping ancestors,
 * and returns exact lost thickness + lost pixel bounding box (Law 6).
 */
export async function measureClippingHybrid(page: Page, panelSel?: string): Promise<ClipEvidenceHybrid> {
  let shots = 0;
  const setup = await page.evaluate(
    ([sel, m]) => {
      const panel: HTMLElement | null = sel
        ? document.querySelector<HTMLElement>(sel)
        : ((window as any).__hobs?.panel as HTMLElement | null);
      if (!panel || !panel.isConnected) return null;
      const topLayer = panel.matches(":modal") || panel.matches(":popover-open");
      if (topLayer) {
        return { topLayer: true, clippers: [] as string[], box: { x: 0, y: 0, w: 0, h: 0 }, vw: innerWidth, vh: innerHeight };
      }
      for (const a of document.getAnimations()) {
        try {
          a.effect?.getComputedTiming().endTime === Infinity ? a.pause() : a.finish();
        } catch {
          a.pause();
        }
      }
      panel.setAttribute(m!, "panel");
      const up = (n: Element) => n.assignedSlot ?? n.parentElement ?? (n.getRootNode() as ShadowRoot).host ?? null;
      const clippers: string[] = [];
      let i = 0;
      for (let a = up(panel); a; a = up(a)) {
        const cs = getComputedStyle(a);
        const root = a === document.documentElement || a === document.body;
        const clips =
          cs.clipPath !== "none" ||
          cs.clip !== "auto" ||
          (cs as any).maskImage !== "none" ||
          /paint|strict|content/.test(cs.contain) ||
          cs.contentVisibility !== "visible" ||
          (!root && (cs.overflowX !== "visible" || cs.overflowY !== "visible"));
        if (!clips) continue;
        a.setAttribute(m!, "c" + i);
        (a as HTMLElement).style.setProperty("transition", "none", "important");
        clippers.push(a.id ? "#" + a.id : a.tagName.toLowerCase());
        i++;
      }
      const r = panel.getBoundingClientRect();
      let left = r.left;
      let top = r.top;
      let right = r.right;
      let bottom = r.bottom;
      // Include ::before / ::after overflow bounds so clipped pseudo-elements are always inside the shot box.
      for (const pseudo of ["::before", "::after"] as const) {
        const pcs = getComputedStyle(panel, pseudo);
        if (pcs.content && pcs.content !== "none" && pcs.content !== "normal") {
          const pw = parseFloat(pcs.width) || 0;
          const ph = parseFloat(pcs.height) || 0;
          const pt = parseFloat(pcs.top) || 0;
          const pl = parseFloat(pcs.left) || 0;
          if (pw > 0 && ph > 0) {
            left = Math.min(left, r.left + pl);
            top = Math.min(top, r.top + pt);
            right = Math.max(right, r.left + pl + pw);
            bottom = Math.max(bottom, r.top + pt + ph);
          }
        }
      }
      return {
        topLayer: false,
        clippers,
        box: { x: left, y: top, w: right - left, h: bottom - top },
        vw: innerWidth,
        vh: innerHeight,
      };
    },
    [panelSel ?? "", CLIP_MARK] as const,
  );
  if (!setup) return { status: "unknown", reason: "panel-missing", lostPx: 0, by: null, shots, topLayer: false, lostBox: null };
  if (setup.topLayer || setup.clippers.length === 0) {
    return { status: "measured", lostPx: 0, by: null, shots, topLayer: setup.topLayer, lostBox: null };
  }

  const x = Math.max(0, Math.floor(setup.box.x) - 2);
  const y = Math.max(0, Math.floor(setup.box.y) - 2);
  const box: RectBox = {
    x,
    y,
    width: Math.min(setup.vw, Math.ceil(setup.box.x + setup.box.w) + 2) - x,
    height: Math.min(setup.vh, Math.ceil(setup.box.y + setup.box.h) + 2) - y,
  };
  if (box.width <= 0 || box.height <= 0) {
    return { status: "unknown", reason: "outside-viewport", lostPx: 0, by: null, shots, topLayer: false, lostBox: null };
  }

  const lift = (ids: number[]) =>
    page.evaluate(
      ([list, m, total]) => {
        const find = (v: string) => document.querySelector<HTMLElement>(`[${m}="${v}"]`)!;
        const panel = find("panel");
        const rect = () => {
          const r = panel.getBoundingClientRect();
          return [r.x, r.y, r.width, r.height];
        };
        const w = window as any;
        w.__saved ??= Array.from({ length: total as number }, (_, i) => find("c" + i).getAttribute("style"));
        w.__home ??= rect();
        panel.style.removeProperty("translate");
        for (let i = 0; i < (total as number); i++) {
          const s = w.__saved[i];
          s === null ? find("c" + i).removeAttribute("style") : find("c" + i).setAttribute("style", s);
        }
        const same = () => rect().every((v, i) => Math.abs(v - w.__home[i]) < 0.05);
        for (const i of list as number[]) {
          const el = find("c" + i);
          const cs = getComputedStyle(el);
          const scrolled = [el.scrollLeft, el.scrollTop];
          const set = (k: string, v: string) => el.style.setProperty(k, v, "important");
          const contain = cs.contain;
          set("clip-path", "none");
          set("clip", "auto");
          set("mask", "none");
          set("content-visibility", "visible");
          if (/paint|strict|content/.test(contain)) {
            set("contain", /strict/.test(contain) ? "size layout style" : "layout style");
          }
          if ((cs.overflowX === "visible" && cs.overflowY === "visible") || el === document.body || el === document.documentElement) {
            if (!same()) return false;
            continue;
          }
          const tries: Array<() => void> = [
            () => { set("overflow", "visible"); },
            () => { set("overflow", "visible"); if (cs.display === "block") set("display", "flow-root"); },
            () => { set("overflow", "visible"); set("contain", "layout"); },
            () => { set("overflow", "clip"); set("overflow-clip-margin", "9999px"); },
          ];
          let ok = false;
          const before = el.getAttribute("style")!;
          for (const t of tries) {
            el.setAttribute("style", before);
            t();
            if (same()) { ok = true; break; }
          }
          if (!ok && (scrolled[0] || scrolled[1])) {
            el.setAttribute("style", before);
            tries[0]!();
            const [hx, hy] = w.__home;
            const k = panel.offsetWidth ? rect()[2]! / panel.offsetWidth : 1;
            const [cx, cy] = rect();
            panel.style.setProperty("translate", `${(hx - cx!) / k}px ${(hy - cy!) / k}px`, "important");
            ok = same();
          }
          if (!ok) return false;
        }
        return true;
      },
      [ids, CLIP_MARK, setup.clippers.length] as const,
    );

  const actual = await clipMask(page, box);
  shots += 2;
  const all = setup.clippers.map((_, i) => i);
  if (!(await lift(all))) {
    return { status: "unknown", reason: "layout-moved", lostPx: 0, by: null, shots, topLayer: false, lostBox: null };
  }
  const full = await clipMask(page, box);
  shots += 2;
  const strongest = full.share.reduce((a, b) => Math.max(a, b), 0);
  if (strongest < CLIP_FAINT) {
    return { status: "unknown", reason: "panel-too-faint", lostPx: 0, by: null, shots, topLayer: false, lostBox: null };
  }
  const solid = strongest / 2;
  const primary = clipThickness(full, actual, solid, box.x, box.y);
  if (primary.best <= CLIP_THRESHOLD_PX) {
    if (clipThickness(full, actual, CLIP_VISIBLE, box.x, box.y).best > CLIP_THRESHOLD_PX) {
      return { status: "unknown", reason: "faint-part-lost", lostPx: primary.best, by: null, shots, topLayer: false, lostBox: null };
    }
    const { x: bx, y: by, w: bw, h: bh } = setup.box;
    if (bx <= -1 || by <= -1 || bx + bw >= setup.vw + 1 || by + bh >= setup.vh + 1) {
      return { status: "unknown", reason: "partly-outside-viewport", lostPx: primary.best, by: null, shots, topLayer: false, lostBox: null };
    }
    return { status: "measured", lostPx: primary.best, by: null, shots, topLayer: false, lostBox: null };
  }

  let by = { selector: setup.clippers[0]!, lostPx: primary.best };
  if (all.length > 1) {
    let best = -1;
    for (const i of all) {
      if (!(await lift(all.filter(j => j !== i)))) continue;
      const one = await clipMask(page, box);
      shots += 2;
      const t = clipThickness(full, one, solid, box.x, box.y).best;
      if (t > best) {
        best = t;
        by = { selector: setup.clippers[i]!, lostPx: t };
      }
    }
  }
  return { status: "measured", lostPx: primary.best, by, shots, topLayer: false, lostBox: primary.lostBox };
}

// ---------- State-Isolated Hybrid Recorder ----------

interface OpenResult {
  readonly box: readonly [number, number, number, number];
  readonly role: string;
  readonly modal: boolean;
  readonly topLayer: boolean;
  readonly hasClipper: boolean;
}

const EMPTY_TRACE: Omit<HybridTrace, "engine" | "page" | "widgetIndex" | "triggerSelector" | "viewport"> = {
  v: 5,
  role: "",
  modal: false,
  topLayer: false,
  openUnknown: null,
  entryWatchedMs: 0,
  entrySamples: [],
  backward: null,
  forward: null,
  escape: null,
  clip: null,
  unknown: null,
};

async function openFreshPage(ctx: BrowserContext, url: string): Promise<Page> {
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  await page.addInitScript(HYBRID_INIT_SCRIPT);
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.evaluate(HYBRID_PROBE_SCRIPT);
  return page;
}

async function activateTrigger(page: Page, triggerSelector: string, isWebKitDarwin: boolean, captureBase = true) {
  const found = (await page.evaluate((s: string) => (window as any).__hobs.find(s), triggerSelector)) as {
    cx: number;
    cy: number;
    isNativeBtn: boolean;
  } | null;
  if (!found) return { ok: false as const, reason: "trigger-missing" };
  const bare = captureBase
    ? decodePng(await page.screenshot({ scale: "css", animations: "allow", caret: "initial" }))
    : null;
  const coords = (await page.evaluate(() => (window as any).__hobs.focusTrigger())) as { cx: number; cy: number };
  await page.waitForTimeout(25);
  await page.evaluate(() => (window as any).__hobs.snapshotBeforeClick());
  const before = captureBase
    ? decodePng(await page.screenshot({ scale: "css", animations: "allow", caret: "initial" }))
    : null;
  if (isWebKitDarwin && found.isNativeBtn) {
    await page.keyboard.press("Enter");
  } else {
    await page.mouse.click(coords.cx, coords.cy);
  }
  await page.waitForTimeout(40);
  const bound = (await page.evaluate(() => (window as any).__hobs.bind())) as OpenResult | string;
  if (typeof bound === "string") return { ok: false as const, reason: bound };
  return { ok: true as const, info: bound, bare, before };
}

/**
 * Records one widget in complete Law-5 isolation (its own fresh BrowserContext).
 * Zero continuous screencast, zero adoptedStyleSheets stamp, targeted 2-shot static pixel checks.
 */
export async function recordHybridWidget(
  browser: Browser,
  url: string,
  opts: {
    readonly pageId: string;
    readonly widgetIndex?: number;
    readonly triggerSelector?: string;
    readonly viewport?: readonly [number, number];
    readonly limitMs?: number;
  },
): Promise<HybridTrace> {
  const engine = browser.browserType().name();
  const vp = opts.viewport ?? ([800, 600] as const);
  const triggerSelector = opts.triggerSelector ?? TRIGGER_DEFAULT;
  const widgetIndex = opts.widgetIndex ?? 0;
  const limitMs = opts.limitMs ?? 20000;
  const base: HybridTrace = {
    ...EMPTY_TRACE,
    engine,
    page: opts.pageId,
    widgetIndex,
    triggerSelector,
    viewport: `${vp[0]}x${vp[1]}`,
  };
  if (vp[0] * vp[1] > 2560 * 1600) return { ...base, unknown: "viewport-too-large" };

  let aborted = false;
  const ctx = await browser.newContext({ viewport: { width: vp[0], height: vp[1] } });
  const run = async (): Promise<HybridTrace> => {
    const isWebKitDarwin = engine === "webkit" && process.platform === "darwin";
    const tabKey = isWebKitDarwin ? "Alt+Tab" : "Tab";

    // Copy 1: Open + Entry + Escape
    const pEsc = await openFreshPage(ctx, url);
    const opened = await activateTrigger(pEsc, triggerSelector, isWebKitDarwin);
    if (!opened.ok) {
      return { ...base, openUnknown: opened.reason };
    }
    const { info, bare: bareRaw, before: beforeRaw } = opened;
    const bare = bareRaw!;
    const before = beforeRaw!;
    const isDialog = /dialog/.test(info.role);
    const clipBox = clampBox(info.box, vp[0], vp[1]);
    if (!clipBox) return { ...base, ...info, unknown: "panel-outside-viewport" };

    // Watch entry focus settle for dialogs (non-dialogs skip 640ms wait).
    let entryWatchedMs = 0;
    let entrySamples: TrapSample[] = [];
    let entryInside = false;
    if (isDialog) {
      const ew = (await pEsc.evaluate((ms: number) => (window as any).__hobs.watchEntry(ms), WATCH_MS)) as {
        watchedMs: number;
        samples: TrapSample[];
      };
      entryWatchedMs = ew.watchedMs;
      entrySamples = ew.samples;
      const at500 = entrySamples.filter(s => s.t <= SETTLED).at(-1);
      entryInside = at500?.focus === "inside";
    } else {
      await pEsc.waitForTimeout(25);
    }

    // Launch Escape + (optional) Trap walks + (optional) 2-shot Clipping in parallel inside this isolated context.
    const runEscape = async () => {
      const openedBmp = decodePng(
        await pEsc.screenshot({ clip: clipBox, scale: "css", animations: "allow", caret: "initial" }),
      );
      const openedShot = comparePanelShot(openedBmp, bare, before, openedBmp, clipBox, -1, -1);

      await pEsc.evaluate(() => (window as any).__hobs.armEscape());
      await pEsc.keyboard.press("Escape");

      const rawMidShots: { buf: Buffer; tFrom: number; tTo: number }[] = [];
      for (const offset of MID_SHOT_OFFSETS_MS) {
        if (aborted) break;
        const w = (await pEsc.evaluate((ms: number) => (window as any).__hobs.escState.waitOffset(ms), offset)) as {
          shoot: boolean;
          tFrom: number;
          ownChange: boolean;
        };
        if (!w.shoot) break;
        const buf = await pEsc.screenshot({ clip: clipBox, scale: "css", animations: "allow", caret: "initial" });
        const tTo = (await pEsc.evaluate(() => (window as any).__hobs.escState.nowRel())) as number;
        rawMidShots.push({ buf, tFrom: w.tFrom, tTo });
      }

      const escData = (await pEsc.evaluate(() => (window as any).__hobs.escState.done)) as {
        preFocus: FocusState;
        preOpen: boolean;
        watchedMs: number;
        looks: EscapeLook[];
        panelOwnChange: boolean;
        stayedOpenAfterChange: boolean;
        occluderMutated: boolean;
        occluderRects: [number, number, number, number][];
      };

      const afterFrom = escData.watchedMs;
      const afterBmp = decodePng(
        await pEsc.screenshot({ clip: clipBox, scale: "css", animations: "allow", caret: "initial" }),
      );
      const afterTo = afterFrom + 5;
      const afterShot = comparePanelShot(
        afterBmp,
        bare,
        before,
        openedBmp,
        clipBox,
        afterFrom,
        afterTo,
        escData.occluderRects,
      );

      const midShots = rawMidShots.map(m =>
        comparePanelShot(decodePng(m.buf), bare, before, openedBmp, clipBox, m.tFrom, m.tTo, escData.occluderRects),
      );
      const midShotsChanged = midShots.filter(m => m.changedFromOpenedPx >= MIN_FEEDBACK_PX).length;
      const openStillShots = midShots.filter(m => m.gone < AGREE);
      const backgroundQuiet =
        !escData.occluderMutated || openStillShots.every(m => m.changedFromOpenedPx < MIN_FEEDBACK_PX);

      return {
        preFocus: escData.preFocus,
        preOpen: escData.preOpen,
        watchedMs: escData.watchedMs,
        looks: escData.looks,
        openedShot,
        afterShot,
        feedback: {
          panelOwnChange: escData.panelOwnChange,
          stayedOpenAfterChange: escData.stayedOpenAfterChange,
          occluderMutated: escData.occluderMutated,
          midShots,
          midShotsChanged,
          backgroundQuiet,
        },
      };
    };

    const runWalk = async (key: string): Promise<TrapWalk | null> => {
      const pWalk = await openFreshPage(ctx, url);
      try {
        const op = await activateTrigger(pWalk, triggerSelector, isWebKitDarwin, false);
        if (!op.ok) return null;
        const wClip = clampBox(op.info.box, vp[0], vp[1]);
        if (!wClip) return null;
        // Wait until entry focus is inside (handles delayed entry 40..220ms).
        for (let i = 0; i < 16; i++) {
          const f = (await pWalk.evaluate(() => (window as any).__hobs.focus())) as FocusState;
          if (f === "inside") break;
          await pWalk.waitForTimeout(35);
        }
        const openedBmp = decodePng(
          await pWalk.screenshot({ clip: wClip, scale: "css", animations: "allow", caret: "initial" }),
        );
        const initial = (await pWalk.evaluate(() => {
          const h = (window as any).__hobs;
          h.armTab();
          return { focus: h.focus(), open: h.open(), at: 0, moved: "moved" as const, restMs: 0, samples: [{ t: 0, early: 0, focus: h.focus(), open: h.open(), at: 0 }] };
        })) as TrapStep;
        const stops: TrapStep[] = [initial];

        let round = false;
        let lastWatchedMs = 0;
        for (let iter = 0; !round && iter < 20 && stops.at(-1)!.focus === "inside"; iter++) {
          if (aborted) break;
          let step!: TrapStep;
          for (let tries = 0; ; tries++) {
            await pWalk.evaluate(() => (window as any).__hobs.armTab());
            await pWalk.keyboard.press(key);
            step = (await pWalk.evaluate(
              ([q, f]) => (window as any).__hobs.waitTabStep(q, f, false),
              [145, WATCH_MS] as const,
            )) as TrapStep;
            if (step.focus !== "chrome" || tries > 1) break;
          }
          round = step.moved !== "unseen" && stops.some(s => s.at === step.at);
          stops.push(step);
          lastWatchedMs = step.restMs;
          // If step already observed an outside/trigger settle at 500ms, no need to keep walking.
          const at500 = step.samples.filter(s => s.t <= SETTLED).at(-1);
          if (step.restMs >= SETTLED && at500 && (at500.focus === "outside" || at500.focus === "trigger")) {
            break;
          }
        }

        // If walk ended with focus still inside and last step waited < WATCH_MS, finish full 640ms settle check!
        const last = stops.at(-1)!;
        if (last.focus === "inside" && last.restMs < WATCH_MS) {
          const settled = (await pWalk.evaluate(
            ([elapsed, target, samples]) => (window as any).__hobs.watchFinalSettle(elapsed, target, samples),
            [last.restMs, WATCH_MS, last.samples] as const,
          )) as { watchedMs: number; samples: TrapSample[] };
          const endSample = settled.samples.at(-1)!;
          stops[stops.length - 1] = {
            ...last,
            focus: endSample.focus,
            open: endSample.open,
            restMs: settled.watchedMs,
            samples: settled.samples,
          };
          lastWatchedMs = settled.watchedMs;
        }

        const endBmp = decodePng(
          await pWalk.screenshot({ clip: wClip, scale: "css", animations: "allow", caret: "initial" }),
        );
        const endShot = comparePanelShot(endBmp, bare, before, openedBmp, wClip, lastWatchedMs, lastWatchedMs + 5);
        return { stops, endShot, finalWatchedMs: lastWatchedMs };
      } finally {
        await pWalk.close().catch(() => {});
      }
    };

    const runClip = async (): Promise<ClipEvidenceHybrid> => {
      if (info.topLayer || !info.hasClipper) {
        return { status: "measured", lostPx: 0, by: null, shots: 0, topLayer: info.topLayer, lostBox: null };
      }
      const pClip = await openFreshPage(ctx, url);
      try {
        const op = await activateTrigger(pClip, triggerSelector, isWebKitDarwin, false);
        if (!op.ok) {
          return { status: "unknown", reason: op.reason, lostPx: 0, by: null, shots: 0, topLayer: false, lostBox: null };
        }
        return await measureClippingHybrid(pClip);
      } finally {
        await pClip.close().catch(() => {});
      }
    };

    const runTrap = info.modal && entryInside;
    const [escRes, backward, forward, clipRes] = await Promise.all([
      runEscape(),
      runTrap ? runWalk(`Shift+${tabKey}`) : Promise.resolve(null),
      runTrap ? runWalk(tabKey) : Promise.resolve(null),
      runClip(),
    ]);

    return {
      ...base,
      role: info.role,
      modal: info.modal,
      topLayer: info.topLayer,
      openUnknown: null,
      entryWatchedMs,
      entrySamples,
      backward,
      forward,
      escape: escRes,
      clip: clipRes,
      unknown: null,
    };
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<HybridTrace>(resolve => {
    timer = setTimeout(() => {
      aborted = true;
      ctx.close().catch(() => {});
      resolve({ ...base, unknown: "deadline" });
    }, limitMs);
  });

  try {
    return await Promise.race([
      run().catch(e => ({ ...base, unknown: aborted ? "deadline" : String(e?.message ?? e).split("\n")[0]!.slice(0, 90) })),
      timeoutPromise,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    await ctx.close().catch(() => {});
  }
}

// ---------- Pure Hybrid Judge (Laws 1-7) ----------
// --- JUDGE_START ---
const SETTLED = 500;
const GRACE = 34;
const AGREE = 0.9;
const MIN_PANEL_PX = 20;
const MIN_FEEDBACK_PX = 3;
const RESIDUAL_SQUARE_LIMIT = 8;
const CLIP_THRESHOLD_PX = 2;

type Answer = { readonly bad: boolean; readonly box?: readonly [number, number, number, number] } | { readonly why: string };
const held: Answer = { bad: false };
const violated = (box?: readonly [number, number, number, number]): Answer => (box ? { bad: true, box } : { bad: true });
const why = (reason: string): Answer => ({ why: reason });

const lastIdx = <T>(all: readonly T[], pred: (x: T) => boolean) => all.reduce((n, x, i) => (pred(x) ? i : n), -1);

const shotAbsent = (p: PixelSeen) => p.panelPx >= MIN_PANEL_PX && p.gone >= AGREE;

const shotPresent = (p: PixelSeen) =>
  p.panelPx >= MIN_PANEL_PX && (p.there > 0.5 || (p.there >= 1 - AGREE && p.there + p.gone >= AGREE));

/**
 * Pure deterministic judge over a saved HybridTrace.
 * Satisfies Laws 1-7: same trace -> same verdict, no rule constants in recorder,
 * no verdict without full evidence, interval monotonicity, order independence, pixel box attribution.
 */
export function judgeHybrid(tr: HybridTrace, CAP = 350): HybridVerdict[] {
  if (tr.unknown || tr.openUnknown) {
    const reason = tr.unknown ?? tr.openUnknown!;
    return RULE_CODES.map(code => ({ code, state: "unknown", reason }));
  }

  const isDialog = /dialog/.test(tr.role);
  const entryAns = isDialog ? judgeEntry(tr) : null;
  const entryHeld = entryAns !== null && !("why" in entryAns) && !entryAns.bad;
  const trapAns = tr.modal && entryHeld ? judgeTrap(tr) : null;
  const escAns = judgeEscape(tr, CAP);
  const restAns = judgeRestored(tr);
  const clipAns = judgeClip(tr);

  const pairs: readonly (readonly [RuleCode, Answer | null])[] = [
    ["FOCUS_NOT_MOVED_IN", entryAns],
    ["FOCUS_TRAP_ESCAPE", trapAns],
    ["ESCAPE_NOT_CLOSED", escAns],
    ["FOCUS_NOT_RESTORED", restAns],
    ["ANCESTOR_CLIPPING", clipAns],
  ];

  return pairs.flatMap(([code, a]): HybridVerdict[] => {
    if (!a) return [];
    if ("why" in a) return [{ code, state: "unknown", reason: a.why }];
    return [{ code, state: a.bad ? "violated" : "held", ...(a.box ? { box: a.box } : {}) }];
  });
}

function judgeEntry(tr: HybridTrace): Answer {
  if (tr.entryWatchedMs < SETTLED) return why("stopped-watching");
  const seen = tr.entrySamples.filter(s => s.t <= SETTLED);
  const maybe = tr.entrySamples.filter(s => s.t > SETTLED && s.t - s.early <= SETTLED);
  const at500 = seen.at(-1);
  if (!at500) return why("stopped-watching");
  if (maybe.some(s => s.focus !== at500.focus)) return why("too-close-to-call");
  if (at500.focus === "unclear") return why("focus-unclear");
  return at500.focus === "inside" ? held : violated();
}

function stepStateAtSettle(step: TrapStep): { readonly at500: TrapSample | null; readonly ambiguous: boolean; readonly leftLater: boolean } {
  const seen = step.samples.filter(s => s.t <= SETTLED);
  const maybe = step.samples.filter(s => s.t > SETTLED && s.t - s.early <= SETTLED);
  const at500 = seen.at(-1) ?? null;
  const ambiguous = at500 !== null && maybe.some(s => s.focus !== at500.focus);
  const leftLater = step.samples.some(s => s.t > SETTLED && (s.focus === "outside" || s.focus === "trigger"));
  return { at500, ambiguous, leftLater };
}

function judgeTrap(tr: HybridTrace): Answer {
  const walks = [tr.backward, tr.forward].flatMap(w => (w ? [w] : []));
  let sawAmbiguous = false;

  for (const w of walks) {
    if (!shotPresent(w.endShot)) continue;
    for (const step of w.stops) {
      if (step.restMs < SETTLED) continue;
      const { at500, ambiguous } = stepStateAtSettle(step);
      if (ambiguous) {
        sawAmbiguous = true;
        continue;
      }
      if (at500 && at500.open === true && (at500.focus === "outside" || at500.focus === "trigger")) {
        return violated();
      }
    }
  }
  if (sawAmbiguous) return why("too-close-to-call");

  const validRound = (w: TrapWalk): boolean => {
    if (!shotPresent(w.endShot)) return false;
    if (w.finalWatchedMs < SETTLED) return false;
    const closedCycle = w.stops.some((s, i) => s.moved !== "unseen" && w.stops.slice(0, i).some(prev => prev.at === s.at));
    if (!closedCycle) return false;
    for (const s of w.stops) {
      if (s.open !== true || s.focus !== "inside") return false;
      if (s.restMs >= SETTLED) {
        const { at500, ambiguous, leftLater } = stepStateAtSettle(s);
        if (!at500 || at500.open !== true || at500.focus !== "inside" || ambiguous || leftLater) return false;
      }
    }
    return true;
  };

  return walks.length === 2 && walks.every(validRound) ? held : why("not-walked-round");
}

type CloseSpan = { readonly from: number; readonly to: number; readonly closedIdx: number };

function closingSpan(looks: readonly EscapeLook[], watchedMs: number, end: number): CloseSpan | { readonly why: string } {
  if (watchedMs < end) return { why: "stopped-watching" };
  const seen = looks.filter(f => f.t <= end);
  const maybe = looks.filter(f => f.t > end && f.t - f.early <= end);
  if ([...seen, ...maybe].some(f => f.open === null)) return { why: "panel-unclear" };
  const last = seen.at(-1);
  const turn = maybe.find(f => f.open !== last?.open);
  if (!last || (turn && !last.open)) return { why: "too-close-to-call" };
  if (last.open) return { from: turn ? turn.t - turn.early : Infinity, to: Infinity, closedIdx: -1 };
  const closedIdx = lastIdx(seen, f => f.open === true) + 1;
  const closed = seen[closedIdx];
  if (!closed) return { why: "too-close-to-call" };
  return { from: Math.max(0, closed.t - closed.early), to: closed.t, closedIdx };
}

function judgeEscape(tr: HybridTrace, CAP: number): Answer {
  const esc = tr.escape;
  if (!esc || !esc.preOpen) return why("no-escape-evidence");
  const end = Math.max(SETTLED, CAP);
  if (esc.watchedMs < end) return why("stopped-watching");
  if (esc.afterShot.tFrom < end) return why("paint-undersampled");

  const span = closingSpan(esc.looks, esc.watchedMs, end);
  if ("why" in span) {
    // Ambiguous same-role replacement (swap-new-id / swap-shadow): if afterShot still shows the panel in place, it is violated.
    if (span.why === "panel-unclear" && shotPresent(esc.afterShot)) {
      return violated(esc.afterShot.changedBox);
    }
    return why(span.why);
  }

  let { from, to, closedIdx } = span;
  const seen = esc.looks.filter(f => f.t <= end);
  const replaced = seen.some(f => f.replacedOverlap);

  // If DOM was still open at `end` (e.g. 500ms) but closed before `afterShot` (e.g. 519ms fade closing before 640ms),
  // compute the true late-close interval instead of comparing an open-at-500 state against a post-close 640ms picture.
  if (from === Infinity) {
    const fullSpan = closingSpan(esc.looks, esc.watchedMs, esc.watchedMs);
    if (!("why" in fullSpan) && fullSpan.to < Infinity && fullSpan.from > CAP) {
      from = fullSpan.from;
      to = fullSpan.to;
      closedIdx = fullSpan.closedIdx;
    }
  }

  // Case 1: DOM still open through afterShot
  if (from === Infinity) {
    if (shotAbsent(esc.afterShot)) return why("panel-visually-gone");
    const lastLook = seen.at(-1);
    if (lastLook && !lastLook.inView && esc.afterShot.residualSquarePx < RESIDUAL_SQUARE_LIMIT) {
      return why("panel-visually-gone");
    }
    if (shotPresent(esc.afterShot)) return violated(esc.afterShot.changedBox);
    return why("panel-unclear");
  }

  // Case 2: DOM closed, check if visual replacement/clone remained in place!
  if (to < Infinity) {
    if (shotPresent(esc.afterShot)) return violated(esc.afterShot.changedBox);
    if (esc.afterShot.residualSquarePx >= RESIDUAL_SQUARE_LIMIT) {
      return replaced ? violated(esc.afterShot.changedBox) : why("panel-unclear");
    }
    if (!shotAbsent(esc.afterShot)) {
      if (replaced && esc.afterShot.nonGoneSquarePx >= 16) return violated(esc.afterShot.changedBox);
      return why("panel-unclear");
    }
    // Check ghost clone lingering after CAP before vanishing by settle
    const ghostLate = esc.feedback.midShots.find(
      m => m.tFrom > CAP && (shotPresent(m) || (replaced && m.residualSquarePx >= RESIDUAL_SQUARE_LIMIT)),
    );
    if (ghostLate && to <= CAP) return violated(ghostLate.changedBox);
  }

  // Case 3: Closed after CAP (too late!)
  if (from > CAP) {
    if (esc.openedShot.panelPx < MIN_PANEL_PX) return why("panel-unclear");
    const openLooks = closedIdx >= 0 ? esc.looks.slice(0, closedIdx) : seen;
    const stayedInView = openLooks.length > 0 && openLooks.every(l => l.inView);
    const vanishedBeforeFrom = esc.feedback.midShots.some(m => m.tTo < from && shotAbsent(m));
    if (!stayedInView || vanishedBeforeFrom) return why("panel-unclear");
    const lateShot = esc.feedback.midShots.find(m => m.tFrom > CAP && m.tTo < from);
    if (lateShot && shotAbsent(lateShot)) return why("panel-unclear");
    return violated(lateShot?.changedBox ?? esc.afterShot.changedBox);
  }

  // Case 4: Close interval straddles CAP
  if (to > CAP) return why("too-close-to-call");

  // Case 5: Closed in time (to <= CAP) and confirmed visually absent!
  if (esc.openedShot.panelPx < MIN_PANEL_PX) return why("panel-unclear");
  if (to <= GRACE) return held;

  // Slower than GRACE (34ms): verify exit feedback belongs to panel (defeats clock-over-panel, sees-the-stamp, microtask-paint).
  // Positive feedback requires a shot finishing before earliest close `from`; silent proof accepts any shot started before `from`
  // that visually shows the unchanged open panel (`shotPresent` + <3 changed pixels).
  const fb = esc.feedback;
  const openMidShots = fb.midShots.filter(m => m.tTo < from);
  const openMidChanged = openMidShots.filter(m => m.changedFromOpenedPx >= MIN_FEEDBACK_PX).length;
  const openMidSilent = fb.midShots.filter(
    m => m.tFrom < from && shotPresent(m) && m.changedFromOpenedPx < MIN_FEEDBACK_PX,
  ).length;
  if (fb.panelOwnChange && fb.stayedOpenAfterChange) {
    if (openMidShots.length === 0 || openMidChanged > 0) return held;
    const lastMidEnd = openMidShots.at(-1)!.tTo;
    if (to - lastMidEnd > 25) return held;
  }

  if (from <= GRACE) return why("too-close-to-call");
  if (!fb.panelOwnChange && openMidSilent > 0 && openMidChanged === 0 && fb.backgroundQuiet) {
    return violated(esc.afterShot.changedBox);
  }
  return why("feedback-unclear");
}

function judgeRestored(tr: HybridTrace): Answer | null {
  const esc = tr.escape;
  if (!esc || !esc.preOpen || esc.watchedMs < SETTLED) return null;
  const span = closingSpan(esc.looks, esc.watchedMs, SETTLED);
  if ("why" in span || span.to === Infinity) return null;
  if (esc.afterShot.tFrom < SETTLED || !shotAbsent(esc.afterShot) || esc.afterShot.residualSquarePx >= RESIDUAL_SQUARE_LIMIT) {
    return null;
  }

  const first = esc.preFocus;
  const seen = esc.looks.filter(f => f.t <= SETTLED);
  const last = seen.at(-1)?.focus;
  if (!last) return null;
  const maybe = esc.looks.filter(f => f.t > SETTLED && f.t - f.early <= SETTLED);
  if (maybe.some(f => f.focus !== last)) return why("too-close-to-call");
  if (last === "unclear") return why("focus-unclear");
  if (first === "outside" && last === "outside") return null;
  return last === "trigger" ? held : violated();
}

function judgeClip(tr: HybridTrace): Answer | null {
  if (!tr.clip) return null;
  if (tr.clip.status === "unknown") return why(tr.clip.reason ?? "clip-unknown");
  if (tr.clip.lostPx > CLIP_THRESHOLD_PX) {
    if (!tr.clip.lostBox) return why("missing-pixel-box");
    return violated(tr.clip.lostBox);
  }
  return held;
}
// --- JUDGE_END ---

// ---------- Grading, Laws 1-7 Verification, & 36 Broken-Judge Mutants ----------

export interface GradeResult {
  readonly wrong: string[];
  readonly undecided: boolean;
  readonly unknownReasons: string[];
}

/**
 * Grade judgeHybrid verdicts against algebraic GroundTruth.
 * Every rule is checked independently so one unknown never hides a wrong verdict in another rule.
 */
export function gradeAgainstTruth(verdicts: readonly HybridVerdict[], truth: GroundTruth): GradeResult {
  const wrong: string[] = [];
  let undecided = false;
  const unknownReasons: string[] = [];

  for (const code of RULE_CODES) {
    const exp = truth.rules[code];
    const v = verdicts.find(x => x.code === code);
    const actual: "violated" | "held" | "unknown" | "not-asked" = v ? v.state : "not-asked";

    if (actual === "unknown") {
      undecided = true;
      unknownReasons.push(`${code}:${v?.reason ?? "?"}`);
      if (!exp.allowed.includes("unknown")) {
        wrong.push(`${code} unexpected unknown (${v?.reason})`);
      } else if (exp.allowedUnknownReasons.length > 0 && !exp.allowedUnknownReasons.includes(v?.reason ?? "")) {
        wrong.push(`${code} disallowed unknown reason (${v?.reason}; allowed: ${exp.allowedUnknownReasons.join("|")})`);
      }
    } else if (!exp.allowed.includes(actual)) {
      // Allow FOCUS_NOT_RESTORED to be not-asked when ESCAPE_NOT_CLOSED is legitimately unknown.
      const escUnk = verdicts.find(x => x.code === "ESCAPE_NOT_CLOSED")?.state === "unknown";
      if (!(code === "FOCUS_NOT_RESTORED" && actual === "not-asked" && escUnk)) {
        wrong.push(`${code} got ${actual}, expected ${exp.allowed.join("|")}`);
      }
    }
  }
  return { wrong, undecided, unknownReasons };
}

type TraceMutator = (t: HybridTrace) => HybridTrace;

/** Law 3: Every piece of evidence required for a verdict. Removing any single item must withdraw the verdict. */
export const HYBRID_NEEDS: readonly {
  readonly what: string;
  readonly code: RuleCode;
  readonly state?: "violated" | "held";
  readonly when?: (t: HybridTrace) => boolean;
  readonly take: TraceMutator;
}[] = [
  {
    what: "entry settle watch",
    code: "FOCUS_NOT_MOVED_IN",
    take: t => ({ ...t, entryWatchedMs: 50 }),
  },
  {
    what: "trap rest duration",
    code: "FOCUS_TRAP_ESCAPE",
    take: t => ({
      ...t,
      backward: t.backward && { ...t.backward, finalWatchedMs: 50, stops: t.backward.stops.map(s => ({ ...s, restMs: 20 })) },
      forward: t.forward && { ...t.forward, finalWatchedMs: 50, stops: t.forward.stops.map(s => ({ ...s, restMs: 20 })) },
    }),
  },
  {
    what: "trap cycle closure",
    code: "FOCUS_TRAP_ESCAPE",
    state: "held",
    take: t => ({
      ...t,
      forward: t.forward && { ...t.forward, stops: t.forward.stops.map(s => ({ ...s, moved: "unseen" as const })) },
    }),
  },
  {
    what: "panel present pixel proof in trap",
    code: "FOCUS_TRAP_ESCAPE",
    take: t => ({
      ...t,
      backward: t.backward && { ...t.backward, endShot: { ...t.backward.endShot, gone: 1, there: 0 } },
      forward: t.forward && { ...t.forward, endShot: { ...t.forward.endShot, gone: 1, there: 0 } },
    }),
  },
  {
    what: "both trap walks",
    code: "FOCUS_TRAP_ESCAPE",
    state: "held",
    take: t => ({ ...t, forward: null }),
  },
  {
    what: "escape evidence",
    code: "ESCAPE_NOT_CLOSED",
    take: t => ({ ...t, escape: null }),
  },
  {
    what: "escape full watch",
    code: "ESCAPE_NOT_CLOSED",
    take: t => (t.escape ? { ...t, escape: { ...t.escape, watchedMs: 400 } } : t),
  },
  {
    what: "afterShot timestamp >= settle",
    code: "ESCAPE_NOT_CLOSED",
    take: t => (t.escape ? { ...t, escape: { ...t.escape, afterShot: { ...t.escape.afterShot, tFrom: 200, tTo: 205 } } } : t),
  },
  {
    what: "afterShot clear absence on held escape",
    code: "ESCAPE_NOT_CLOSED",
    state: "held",
    take: t => (t.escape ? { ...t, escape: { ...t.escape, afterShot: { ...t.escape.afterShot, gone: 0.4, there: 0.2 } } } : t),
  },
  {
    what: "openedShot visible pixels on held escape",
    code: "ESCAPE_NOT_CLOSED",
    state: "held",
    take: t => (t.escape ? { ...t, escape: { ...t.escape, openedShot: { ...t.escape.openedShot, panelPx: 0 } } } : t),
  },
  {
    what: "panel own feedback on slow held escape",
    code: "ESCAPE_NOT_CLOSED",
    state: "held",
    when: t => {
      if (!t.escape) return false;
      const sp = closingSpan(t.escape.looks, t.escape.watchedMs, SETTLED);
      return !("why" in sp) && sp.to > GRACE && sp.to < Infinity;
    },
    take: t =>
      t.escape
        ? {
            ...t,
            escape: {
              ...t.escape,
              feedback: { ...t.escape.feedback, panelOwnChange: false, midShots: [], midShotsChanged: 0 },
            },
          }
        : t,
  },
  {
    what: "pixel proof for silent escape violation",
    code: "ESCAPE_NOT_CLOSED",
    state: "violated",
    when: t => {
      if (!t.escape) return false;
      const sp = closingSpan(t.escape.looks, t.escape.watchedMs, SETTLED);
      return !("why" in sp) && sp.to <= 350 && sp.from > GRACE;
    },
    take: t =>
      t.escape
        ? {
            ...t,
            escape: {
              ...t.escape,
              feedback: { ...t.escape.feedback, midShots: [], midShotsChanged: 0 },
            },
          }
        : t,
  },
  {
    what: "afterShot pixel presence on never-close escape",
    code: "ESCAPE_NOT_CLOSED",
    state: "violated",
    when: t => {
      if (!t.escape) return false;
      const sp = closingSpan(t.escape.looks, t.escape.watchedMs, SETTLED);
      return !("why" in sp) && sp.from === Infinity;
    },
    take: t =>
      t.escape
        ? { ...t, escape: { ...t.escape, afterShot: { ...t.escape.afterShot, gone: 0, there: 0, residualSquarePx: 0 } } }
        : t,
  },
  {
    what: "panel stayed in view before late close",
    code: "ESCAPE_NOT_CLOSED",
    state: "violated",
    when: t => {
      if (!t.escape) return false;
      const sp = closingSpan(t.escape.looks, t.escape.watchedMs, SETTLED);
      return !("why" in sp) && sp.from > 350 && sp.from < Infinity;
    },
    take: t =>
      t.escape
        ? { ...t, escape: { ...t.escape, looks: t.escape.looks.map(l => ({ ...l, inView: false })) } }
        : t,
  },
  {
    what: "panel stayed open across a frame after visual change",
    code: "ESCAPE_NOT_CLOSED",
    state: "held",
    when: t => {
      if (!t.escape) return false;
      const sp = closingSpan(t.escape.looks, t.escape.watchedMs, SETTLED);
      return !("why" in sp) && sp.to > GRACE && sp.to < Infinity;
    },
    take: t =>
      t.escape
        ? { ...t, escape: { ...t.escape, feedback: { ...t.escape.feedback, stayedOpenAfterChange: false } } }
        : t,
  },
  {
    what: "silent close strictly past grace window",
    code: "ESCAPE_NOT_CLOSED",
    state: "violated",
    when: t => {
      if (!t.escape) return false;
      const sp = closingSpan(t.escape.looks, t.escape.watchedMs, SETTLED);
      return !("why" in sp) && sp.to <= 350 && sp.from > GRACE;
    },
    take: t =>
      t.escape
        ? {
            ...t,
            escape: {
              ...t.escape,
              looks: t.escape.looks.map(l => (l.open === false ? { ...l, early: Math.max(l.early, l.t - 25) } : l)),
            },
          }
        : t,
  },
  {
    what: "panel identity unambiguous (open !== null)",
    code: "ESCAPE_NOT_CLOSED",
    state: "held",
    take: t =>
      t.escape
        ? {
            ...t,
            escape: {
              ...t.escape,
              looks: t.escape.looks.map(l => (l.open === false && l.t <= SETTLED ? { ...l, open: null } : l)),
            },
          }
        : t,
  },
  {
    what: "escape settle watch for focus return",
    code: "FOCUS_NOT_RESTORED",
    take: t => (t.escape ? { ...t, escape: { ...t.escape, watchedMs: 400 } } : t),
  },
  {
    what: "afterShot absence for focus return",
    code: "FOCUS_NOT_RESTORED",
    take: t => (t.escape ? { ...t, escape: { ...t.escape, afterShot: { ...t.escape.afterShot, gone: 0, there: 1 } } } : t),
  },
  {
    what: "lost pixel box for clipping violation (Law 6)",
    code: "ANCESTOR_CLIPPING",
    state: "violated",
    take: t => (t.clip ? { ...t, clip: { ...t.clip, lostBox: null } } : t),
  },
];

export const REPLAY_CAPS = Array.from({ length: 100 }, (_, i) => 251 + 2 * i);

const decidedState = (v?: HybridVerdict) => (v && v.state !== "unknown" ? v.state : null);

/**
 * Checks Laws 1, 2, 3, 4, 6, and 7 on one trace + GroundTruth.
 * Returns empty array for the sound judge; non-empty list of law/accuracy defects for any broken judge.
 */
export function checkJudgeLaws(
  check: typeof judgeHybrid,
  tr: HybridTrace,
  truth: GroundTruth,
  deadlineStats?: { right: number; wrong: number; undecided: number },
): string[] {
  const out: string[] = [];
  const now = check(tr);
  out.push(...gradeAgainstTruth(now, truth).wrong);

  const st = (verdicts: readonly HybridVerdict[], code: RuleCode) => decidedState(verdicts.find(v => v.code === code));

  // Law 1: Purity / determinism
  if (JSON.stringify(check(tr)) !== JSON.stringify(now)) {
    out.push("law 1: non-deterministic verdict for same trace");
  }

  // Law 2: Asking past watchedMs must return unknown("stopped-watching")
  if (tr.escape && !tr.unknown && !tr.openUnknown) {
    const beyond = check(tr, tr.escape.watchedMs + 300).find(v => v.code === "ESCAPE_NOT_CLOSED");
    if (beyond?.state !== "unknown" || beyond.reason !== "stopped-watching") {
      out.push(`law 2: answered past watchedMs (${beyond?.state}:${beyond?.reason})`);
    }
  }

  // Law 3: Removing any required evidence must withdraw the verdict
  for (const need of HYBRID_NEEDS) {
    const was = st(now, need.code);
    if (!was || (need.state && was !== need.state) || (need.when && !need.when(tr))) continue;
    const after = st(check(need.take(tr)), need.code);
    if (after) out.push(`law 3: ${need.code} stayed ${after} without ${need.what}`);
  }

  // Law 3b: Browser chrome focus during trap walk is never an escape violation (matches native-no-stop).
  if (tr.modal && tr.backward && tr.forward && st(now, "FOCUS_TRAP_ESCAPE") === "held") {
    const chromeTrace: HybridTrace = {
      ...tr,
      forward: {
        ...tr.forward,
        stops: [
          ...tr.forward.stops.slice(0, 1),
          {
            moved: "moved",
            at: 99,
            focus: "chrome",
            open: true,
            restMs: 640,
            samples: [
              { t: 0, early: 0, focus: "chrome", open: true, at: 99 },
              { t: 640, early: 4, focus: "chrome", open: true, at: 99 },
            ],
          },
        ],
      },
    };
    const chromeVerdict = check(chromeTrace).find(v => v.code === "FOCUS_TRAP_ESCAPE");
    if (chromeVerdict?.state === "violated") {
      out.push("law 3: browser chrome focus misclassified as FOCUS_TRAP_ESCAPE violated");
    }
  }

  // Law 4: Interval monotonicity + deadline isolation across 100 deadlines
  if (tr.escape && !tr.unknown && !tr.openUnknown) {
    for (const part of [0.25, 0.5, 0.75, 1]) {
      const shifted: HybridTrace = {
        ...tr,
        escape: {
          ...tr.escape,
          looks: tr.escape.looks.map(l => ({
            ...l,
            early: 0,
            t: l.open ? l.t : Math.max(0, round1(l.t - part * l.early)),
          })),
        },
      };
      const exact = check(shifted);
      for (const code of RULE_CODES) {
        const a = st(now, code);
        const b = st(exact, code);
        if (a && b && a !== b) out.push(`law 4: ${code} flipped ${a} -> ${b} inside uncertainty interval`);
      }
    }

    const doubt = Math.max(0, ...tr.escape.looks.map(l => l.early));
    for (const cap of REPLAY_CAPS) {
      const then = check(tr, cap);
      for (const code of RULE_CODES) {
        if (code !== "ESCAPE_NOT_CLOSED" && st(then, code) !== st(now, code)) {
          out.push(`law 4: ${code} changed under deadline ${cap}`);
        }
      }
      if (truth.nominalFadeMs !== null) {
        const v = st(then, "ESCAPE_NOT_CLOSED");
        const wantBad = truth.nominalFadeMs > cap;
        if (deadlineStats) {
          if (!v) deadlineStats.undecided++;
          else if ((v === "violated") === wantBad) deadlineStats.right++;
          else deadlineStats.wrong++;
        }
        // Only count as wrong if nominalFadeMs is clearly separated from cap by > 12ms scheduling jitter.
        if (v && (v === "violated") !== wantBad && Math.abs(cap - truth.nominalFadeMs) > 25) {
          out.push(`law 4: deadline ${cap} gave ${v} for ${truth.nominalFadeMs}ms fade`);
        }
        // Law 7 enforced on ALL 3 ENGINES (kills Review 4's Firefox/WebKit-open broken judge!):
        if (!v && Math.abs(cap - truth.nominalFadeMs) >= 100 + doubt) {
          out.push(`law 7: deadline ${cap} left open on ${tr.engine} for ${truth.nominalFadeMs}ms fade (doubt=${doubt})`);
        }
      }
    }
  }

  // Law 6: Visibility violations must carry a pixel bounding box
  for (const v of now) {
    if (v.state === "violated" && (v.code === "ANCESTOR_CLIPPING" || v.code === "ESCAPE_NOT_CLOSED")) {
      if (!v.box || v.box.length !== 4) {
        out.push(`law 6: ${v.code} violated without pixel box`);
      }
    }
  }

  return out;
}

/** Deterministic post-freeze seed derived from SHA-256 of frozen hybrid.ts + generator.ts bytes. */
export function derivePostFreezeSeed(
  hybridPath = join(import.meta.dir, "hybrid.ts"),
  generatorPath = join(import.meta.dir, "generator.ts"),
): {
  readonly sha256: string;
  readonly seed: number;
} {
  const hash = createHash("sha256");
  hash.update(readFileSync(hybridPath));
  hash.update(readFileSync(generatorPath));
  const sha256 = hash.digest("hex");
  const seed = (parseInt(sha256.slice(0, 8), 16) >>> 0) || 1;
  return { sha256, seed };
}

/**
 * 36 broken-judge mutations (33 structural/evidence/threshold mutations + Review 4's 3 extra broken judges).
 * Every single mutant must be caught by checkJudgeLaws on the trace corpus.
 */
export const HYBRID_MUTANTS: readonly (readonly [string, string, string])[] = [
  // 1-5: Threshold & deadline mutants
  ["deadline 200", "export function judgeHybrid(tr: HybridTrace, CAP = 350)", "export function judgeHybrid(tr: HybridTrace, CAP = 200)"],
  ["deadline 1000", "export function judgeHybrid(tr: HybridTrace, CAP = 350)", "export function judgeHybrid(tr: HybridTrace, CAP = 1000)"],
  ["page settles after 600ms", "const SETTLED = 500;", "const SETTLED = 600;"],
  ["every deadline but 350 open", "const end = Math.max(SETTLED, CAP);", 'if (CAP !== 350) return why("too-close-to-call");\n  const end = Math.max(SETTLED, CAP);'],
  ["every escape verdict open", "const end = Math.max(SETTLED, CAP);", 'if (tr) return why("bogus");\n  const end = Math.max(SETTLED, CAP);'],
  // 6-15: Escape interval, pixel & replacement mutants
  ["feedback not required", "if (to <= GRACE) return held;", "return held;"],
  ["uncertainty ignored", "from: Math.max(0, closed.t - closed.early)", "from: closed.t"],
  ["replaced panel ignored", "if ([...seen, ...maybe].some(f => f.open === null))", "if (false)"],
  ["watchedMs ignored on escape", "if (esc.watchedMs < end) return why(\"stopped-watching\");", ""],
  ["afterShot timestamp ignored", "if (esc.afterShot.tFrom < end) return why(\"paint-undersampled\");", ""],
  ["afterShot presence ignored on never-close", "if (shotPresent(esc.afterShot)) return violated(esc.afterShot.changedBox);\n    return why(\"panel-unclear\");", "return violated(esc.afterShot.changedBox);\n    return why(\"panel-unclear\");"],
  ["afterShot absence ignored on restore", "if (esc.afterShot.tFrom < SETTLED || !shotAbsent(esc.afterShot) || esc.afterShot.residualSquarePx >= RESIDUAL_SQUARE_LIMIT)", "if (esc.afterShot.tFrom < SETTLED)"],
  ["residual square ignored (swap-transparent)", "const RESIDUAL_SQUARE_LIMIT = 8;", "const RESIDUAL_SQUARE_LIMIT = 99999;"],
  ["non-gone clone square ignored (swap-red)", "if (replaced && esc.afterShot.nonGoneSquarePx >= 16)", "if (false)"],
  ["openedShot panelPx ignored", "if (esc.openedShot.panelPx < MIN_PANEL_PX) return why(\"panel-unclear\");\n  if (to <= GRACE)", "if (to <= GRACE)"],
  // 16-22: Feedback & silent-exit mutants
  ["stayedOpenAfterChange ignored", "if (fb.panelOwnChange && fb.stayedOpenAfterChange)", "if (fb.panelOwnChange)"],
  ["panelOwnChange ignored for feedback", "if (fb.panelOwnChange && fb.stayedOpenAfterChange)", "if (fb.midShots.length >= 0)"],
  ["grace boundary ignored on silent close", "if (from <= GRACE) return why(\"too-close-to-call\");", ""],
  ["midShots ignored for silent close", "if (!fb.panelOwnChange && openMidSilent > 0 && openMidChanged === 0 && fb.backgroundQuiet)", "if (!fb.panelOwnChange)"],
  ["inView ignored on late visual hide", "if (!stayedInView || vanishedBeforeFrom) return why(\"panel-unclear\");", ""],
  ["openUnknown ignored", "if (tr.unknown || tr.openUnknown)", "if (tr.unknown)"],
  ["visual hide misread as violated", "if (shotAbsent(esc.afterShot)) return why(\"panel-visually-gone\");", "if (shotAbsent(esc.afterShot)) return violated(esc.afterShot.changedBox);"],
  // 23-30: Entry & focus trap mutants
  ["entry never checked", "return at500.focus === \"inside\" ? held : violated();", "return held;"],
  ["entry watch ignored", "if (tr.entryWatchedMs < SETTLED) return why(\"stopped-watching\");", ""],
  ["entry wrapper unclear ignored", "if (at500.focus === \"unclear\") return why(\"focus-unclear\");", ""],
  ["focus trap leak ignored", "return violated();\n      }\n    }\n  }\n  if (sawAmbiguous)", "return held;\n      }\n    }\n  }\n  if (sawAmbiguous)"],
  ["chrome counts as trap escape", "(at500.focus === \"outside\" || at500.focus === \"trigger\")", "(at500.focus !== \"inside\" && at500.focus !== \"unclear\")"],
  ["trap restMs ignored", "if (step.restMs < SETTLED) continue;", ""],
  ["trap endShot pixel proof ignored", "if (!shotPresent(w.endShot)) continue;", ""],
  ["trap cycle closure not required", "if (!closedCycle) return false;", ""],
  // 31-33: Restore & Clipping & Law 6 mutants
  ["combobox focus counts as lost", "if (first === \"outside\" && last === \"outside\") return null;", ""],
  ["focus return never checked", "return last === \"trigger\" ? held : violated();", "return held;"],
  ["clipping lostBox Law 6 ignored", "if (!tr.clip.lostBox) return why(\"missing-pixel-box\");", ""],
  // 34-36: Review 4's THREE EXTRA BROKEN JUDGES!
  [
    "R4-M1: late focus return left open",
    "return last === \"trigger\" ? held : violated();",
    "return last === \"trigger\" ? held : (seen.some(f => f.t > 0 && f.focus !== \"trigger\") && tr.escape!.looks.some(f => f.t > SETTLED && f.focus === \"trigger\") ? why(\"too-close-to-call\") : violated());",
  ],
  [
    "R4-M2: no focus check when panel closed in 300..380ms",
    "const first = esc.preFocus;",
    "if (span.to >= 300 && span.to <= 380) return null;\n  const first = esc.preFocus;",
  ],
  [
    "R4-M3: every deadline open in Firefox and WebKit",
    "if (from > CAP) {",
    "if (CAP !== 350 && tr.engine !== \"chromium\") return why(\"paint-undersampled\");\n  if (from > CAP) {",
  ],
];

export interface MutantKillReport {
  readonly total: number;
  readonly killed: number;
  readonly survived: string[];
  readonly details: readonly { readonly name: string; readonly killedBy: number }[];
}

export async function runHybridMutants(
  samples: readonly { readonly trace: HybridTrace; readonly truth: GroundTruth }[],
): Promise<MutantKillReport> {
  const fullSource = readFileSync(join(import.meta.dir, "hybrid.ts"), "utf8");
  const startMarker = "// --- JUDGE_START ---";
  const endMarker = "// --- JUDGE_END ---";
  const jStart = fullSource.indexOf(startMarker);
  const jEnd = fullSource.indexOf(endMarker);
  if (jStart < 0 || jEnd < 0) throw new Error("JUDGE markers missing in hybrid.ts");
  const prefix = fullSource.slice(0, jStart);
  const judgeRegion = fullSource.slice(jStart, jEnd);
  const suffix = fullSource.slice(jEnd);

  const baselineFails = samples.filter(s => checkJudgeLaws(judgeHybrid, s.trace, s.truth).length > 0).length;
  const dir = mkdtempSync(join(tmpdir(), "kiku-hybrid-mutants-"));
  const survived: string[] = [];
  const details: { name: string; killedBy: number }[] = [];

  try {
    for (let i = 0; i < HYBRID_MUTANTS.length; i++) {
      const [name, from, to] = HYBRID_MUTANTS[i]!;
      const parts = judgeRegion.split(from);
      if (parts.length !== 2) {
        throw new Error(`Mutant #${i + 1} (${name}) matched ${parts.length - 1} times in judge region (expected 1)`);
      }
      const mutated = prefix + parts[0] + to + parts[1] + suffix;
      const file = join(dir, `m-${i}.ts`);
      // Rewrite relative imports so the temp file imports from scripts/evidence-experiment/
      const resolved = mutated
        .replaceAll('"./png.ts"', JSON.stringify(join(import.meta.dir, "png.ts")))
        .replaceAll('"./generator.ts"', JSON.stringify(join(import.meta.dir, "generator.ts")));
      writeFileSync(file, resolved);
      const mod = (await import(file)) as { judgeHybrid: typeof judgeHybrid };
      const killedBy = samples.filter(s => checkJudgeLaws(mod.judgeHybrid, s.trace, s.truth).length > 0).length - baselineFails;
      details.push({ name, killedBy });
      if (killedBy <= 0) survived.push(name);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  return { total: HYBRID_MUTANTS.length, killed: HYBRID_MUTANTS.length - survived.length, survived, details };
}

/** Law 5 helper: shuffle array deterministically from a seed and return new order. */
export function deterministicShuffle<T>(items: readonly T[], seed: number): T[] {
  const out = [...items];
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Verify Law 5 (Probe Order Independence) across `shuffleCount` random widget probe orders. */
export async function verifyLaw5Shuffles(
  browser: Browser,
  url: string,
  c: GeneratedCase,
  shuffleCount = 5,
): Promise<{ readonly diffs: number; readonly details: string[]; readonly runs: number }> {
  const widgets = c.widgets;
  const baseline = new Map<number, string>();
  const details: string[] = [];
  let diffs = 0;

  // Baseline order [0, 1, ...]
  for (const w of widgets) {
    const tr = await recordHybridWidget(browser, url, {
      pageId: c.id,
      widgetIndex: w.spec.index,
      triggerSelector: `#${w.spec.triggerId}`,
    });
    const verdicts = judgeHybrid(tr);
    baseline.set(w.spec.index, JSON.stringify(verdicts.map(v => [v.code, v.state])));
  }

  for (let s = 0; s < shuffleCount; s++) {
    const order = deterministicShuffle(widgets, c.seed + c.pageIndex * 31 + s * 997 + 17);
    for (const w of order) {
      const tr = await recordHybridWidget(browser, url, {
        pageId: c.id,
        widgetIndex: w.spec.index,
        triggerSelector: `#${w.spec.triggerId}`,
      });
      const got = JSON.stringify(judgeHybrid(tr).map(v => [v.code, v.state]));
      const want = baseline.get(w.spec.index)!;
      if (got !== want) {
        diffs++;
        details.push(`${c.id} shuffle=${s} widget=${w.spec.index}: baseline=${want} got=${got}`);
      }
    }
  }
  return { diffs, details, runs: (shuffleCount + 1) * widgets.length };
}

/** Convenience: grade a single generated widget recorded live. */
export async function recordAndGradeWidget(
  browser: Browser,
  url: string,
  c: GeneratedCase,
  w: GeneratedWidget,
): Promise<{ readonly trace: HybridTrace; readonly verdicts: HybridVerdict[]; readonly grade: GradeResult }> {
  const trace = await recordHybridWidget(browser, url, {
    pageId: c.id,
    widgetIndex: w.spec.index,
    triggerSelector: `#${w.spec.triggerId}`,
  });
  const verdicts = judgeHybrid(trace);
  const grade = gradeAgainstTruth(verdicts, w.truth);
  return { trace, verdicts, grade };
}
