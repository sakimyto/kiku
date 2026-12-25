// SPDX-License-Identifier: MIT
// Stage 2 State-Isolated + 2-Shot Static Pixel-Diff Hybrid Recorder & Judge.
// Eliminates continuous 25fps/60fps screencast streaming and DOM mutations during clipping measurement.
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, BrowserContext, ConsoleMessage, JSHandle, Page } from "playwright-core";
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
const ESCAPE_WATCH_MS = 740;
const FRAME = 1000 / 60;
const MID_SHOT_OFFSETS_MS = [15, 95, 195, 310, 430] as const;

const TRIGGER_DEFAULT = "[aria-haspopup]:not([aria-haspopup=false]), [popovertarget], [commandfor]";
const PANEL_SELECTOR = "dialog[open],[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[popover]";

type RootHop = readonly number[];

interface SnapshotAdoptedSheet {
  readonly shadowHostPath: readonly RootHop[];
  readonly cssTexts: readonly string[];
}

interface SnapshotScrollOffset {
  readonly path: readonly RootHop[];
  readonly scrollLeft: number;
  readonly scrollTop: number;
}

interface SnapshotCanvasData {
  readonly path: readonly RootHop[];
  readonly dataUrl: string;
}

interface SnapshotRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface ClipSnapshot {
  readonly status: "ready" | "top-layer" | "no-clippers" | "panel-missing";
  readonly topLayer: boolean;
  readonly clippers: readonly string[];
  readonly clipperBoxes: readonly SnapshotRect[];
  readonly clipperStyles: readonly string[];
  readonly box: SnapshotRect;
  readonly vw: number;
  readonly vh: number;
  readonly dpr: number;
  readonly colorScheme: "dark" | "light";
  readonly reducedMotion: "reduce" | "no-preference";
  readonly html: string;
  readonly hasDataLinkSheet: boolean;
  readonly panelPath: readonly RootHop[];
  readonly activePath: readonly RootHop[] | null;
  readonly adoptedSheets: readonly SnapshotAdoptedSheet[];
  readonly windowScroll: readonly [number, number];
  readonly elementScrolls: readonly SnapshotScrollOffset[];
  readonly canvases: readonly SnapshotCanvasData[];
  readonly topLayerDialogs: readonly (readonly RootHop[])[];
  readonly topLayerPopovers: readonly (readonly RootHop[])[];
}

interface HybridProbe {
  find(sel: string): { cx: number; cy: number; isNativeBtn: boolean } | null;
  focusTrigger(): { cx: number; cy: number } | null;
  snapshotBeforeClick(): void;
  bind(): OpenResult | string;
  open(): boolean | null;
  focus(): FocusState;
  watchEntry(ms: number): Promise<{ watchedMs: number; samples: TrapSample[] }>;
  armTab(): void;
  waitTabStep(quietMs: number, fullWatchMs: number, forceFullWatch: boolean): Promise<TrapStep>;
  watchFinalSettle(
    alreadyElapsedMs: number,
    fullWatchMs: number,
    existingSamples: readonly TrapSample[],
  ): Promise<{ watchedMs: number; samples: TrapSample[]; landed: boolean }>;
  armEscape(): { preFocus: FocusState; preOpen: boolean };
  escState: {
    done: Promise<{
      preFocus: FocusState;
      preOpen: boolean;
      watchedMs: number;
      looks: EscapeLook[];
      panelOwnChange: boolean;
      stayedOpenAfterChange: boolean;
      occluderMutated: boolean;
      occluderRects: [number, number, number, number][];
    }>;
    waitOffset(offsetMs: number): Promise<{ shoot: boolean; tFrom: number; ownChange: boolean }>;
    nowRel(): number;
  };
  snapshotClip(sel: string): ClipSnapshot;
}

interface SnapClipController {
  setup(snapshot: ClipSnapshot): ClipSetupInfo | null;
  recolor(color: string): void;
  lift(ids: readonly number[]): boolean;
  done(): void;
}

const PAGE_HANDLES = new WeakMap<Page, JSHandle<HybridProbe>>();

// Read-only live DOM + CSS + Declarative Shadow DOM serializer executed once on the live page.
// Mutates zero DOM nodes, attributes, styles, or globals on the live page.
const CLIP_SNAPSHOT_HELPER_JS = `const captureClipSnapshot = (defaultPanel, sel) => {
  const upEl = (n) =>
    n ? (n.assignedSlot || n.parentElement || (n.getRootNode && n.getRootNode().host) || null) : null;
  const deepQuery = (selector) => {
    const direct = document.querySelector(selector);
    if (direct) return direct;
    const walk = (root) => {
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) {
          const hit = el.shadowRoot.querySelector(selector) || walk(el.shadowRoot);
          if (hit) return hit;
        }
      }
      return null;
    };
    return walk(document);
  };
  const deepActive = () => {
    let a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    return a;
  };
  const isTopLayer = (el) => {
    try {
      return el.matches(':modal') || el.matches(':popover-open');
    } catch {
      try { return el.matches(':modal'); } catch { return false; }
    }
  };
  const envMeta = () => ({
    vw: innerWidth,
    vh: innerHeight,
    dpr: devicePixelRatio || 1,
    colorScheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'reduce' : 'no-preference',
  });
  const emptySnap = (status, topLayer, box) => ({
    status,
    topLayer,
    clippers: [],
    clipperBoxes: [],
    clipperStyles: [],
    box,
    ...envMeta(),
    html: '',
    hasDataLinkSheet: false,
    panelPath: [],
    activePath: null,
    adoptedSheets: [],
    windowScroll: [0, 0],
    elementScrolls: [],
    canvases: [],
    topLayerDialogs: [],
    topLayerPopovers: [],
  });

  const panel = sel ? deepQuery(sel) : defaultPanel;
  const zeroBox = { x: 0, y: 0, w: 0, h: 0 };
  if (!panel || !panel.isConnected) return emptySnap('panel-missing', false, zeroBox);
  if (isTopLayer(panel)) return emptySnap('top-layer', true, zeroBox);

  const clippers = [];
  const clipperBoxes = [];
  const clipperStyles = [];
  for (let a = upEl(panel); a; a = upEl(a)) {
    const cs = getComputedStyle(a);
    const root = a === document.documentElement || a === document.body;
    const maskImg = cs.getPropertyValue('mask-image') || cs.getPropertyValue('-webkit-mask-image');
    const clips =
      cs.clipPath !== 'none' ||
      cs.clip !== 'auto' ||
      (maskImg && maskImg !== 'none') ||
      /paint|strict|content/.test(cs.contain) ||
      cs.contentVisibility !== 'visible' ||
      (!root && (cs.overflowX !== 'visible' || cs.overflowY !== 'visible'));
    if (clips) {
      clippers.push(a.id ? '#' + a.id : a.tagName.toLowerCase());
      const cr = a.getBoundingClientRect();
      clipperBoxes.push({ x: cr.left, y: cr.top, w: cr.width, h: cr.height });
      clipperStyles.push([
        cs.overflowX,
        cs.overflowY,
        cs.clipPath,
        cs.clip,
        maskImg || 'none',
        cs.contain,
        cs.contentVisibility,
        cs.getPropertyValue('overflow-clip-margin') || '',
      ].join('|'));
    }
    if (isTopLayer(a)) break;
  }

  const r = panel.getBoundingClientRect();
  let left = r.left, top = r.top, right = r.right, bottom = r.bottom;
  for (const pseudo of ['::before', '::after']) {
    const pcs = getComputedStyle(panel, pseudo);
    if (pcs.content && pcs.content !== 'none' && pcs.content !== 'normal') {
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
  const box = { x: left, y: top, w: right - left, h: bottom - top };
  if (clippers.length === 0) return emptySnap('no-clippers', false, box);

  const HTML_NS = 'http://www.w3.org/1999/xhtml';
  const VOID_TAGS = new Set([
    'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
    'link', 'meta', 'param', 'source', 'track', 'wbr',
  ]);
  const escText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const escAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const serializeRules = (rules) => {
    const out = [];
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i];
      if (!rule) continue;
      if (rule.styleSheet && !rule.styleSheet.disabled) {
        try {
          if (rule.styleSheet.cssRules) {
            let inner = serializeRules(rule.styleSheet.cssRules);
            if (rule.layerName) inner = '@layer ' + rule.layerName + ' {\\n' + inner + '\\n}';
            if (rule.media && rule.media.mediaText) inner = '@media ' + rule.media.mediaText + ' {\\n' + inner + '\\n}';
            out.push(inner);
            continue;
          }
        } catch {}
      }
      out.push(rule.cssText);
    }
    return out.join('\\n');
  };
  const readAdopted = (root) => {
    const sheets = root && root.adoptedStyleSheets;
    if (!sheets || sheets.length === 0) return [];
    const texts = [];
    for (let i = 0; i < sheets.length; i++) {
      const s = sheets[i];
      if (!s || s.disabled) continue;
      try {
        if (s.cssRules) texts.push(serializeRules(s.cssRules));
      } catch {}
    }
    return texts;
  };

  const activeEl = deepActive();
  let panelPath = [];
  let activePath = null;
  let hasDataLinkSheet = false;
  const adoptedSheets = [];
  const elementScrolls = [];
  const canvases = [];
  const topLayerDialogs = [];
  const topLayerPopovers = [];

  const docAdopted = readAdopted(document);
  if (docAdopted.length > 0) adoptedSheets.push({ shadowHostPath: [], cssTexts: docAdopted });

  const serializeChildren = (container, rootHops, currentPath) => {
    let out = '';
    let idx = 0;
    for (const child of container.childNodes) {
      if (child.nodeType === 3) {
        out += escText(child.nodeValue || '');
      } else if (child.nodeType === 1) {
        out += serializeElement(child, rootHops, currentPath.concat(idx++));
      }
    }
    return out;
  };

  const serializeElement = (el, rootHops, currentPath) => {
    const fullPath = rootHops.concat([currentPath]);
    if (el === panel) panelPath = fullPath;
    if (el === activeEl) activePath = fullPath;
    if (el !== document.documentElement && (el.scrollLeft !== 0 || el.scrollTop !== 0)) {
      elementScrolls.push({ path: fullPath, scrollLeft: el.scrollLeft, scrollTop: el.scrollTop });
    }
    const isHtml = el.namespaceURI === HTML_NS;
    const tag = el.localName;

    if (isHtml && tag === 'dialog') {
      try { if (el.matches(':modal')) topLayerDialogs.push(fullPath); } catch {}
    }
    if (isHtml) {
      try { if (el.matches(':popover-open')) topLayerPopovers.push(fullPath); } catch {}
    }

    if (tag === 'script') {
      let attrs = '';
      for (const a of el.attributes) {
        if (a.name.toLowerCase().startsWith('on')) continue;
        attrs += ' ' + a.name + '="' + escAttr(a.value) + '"';
      }
      return '<script' + attrs + '>' + (el.childNodes.length > 0 ? ' ' : '') + '</script>';
    }

    if (isHtml && tag === 'noscript') {
      let attrs = '';
      for (const a of el.attributes) {
        const lower = a.name.toLowerCase();
        if (lower.startsWith('on')) continue;
        if (lower === 'style') {
          attrs += ' style=""';
          continue;
        }
        attrs += ' ' + a.name + '="' + escAttr(a.value) + '"';
      }
      return '<noscript' + attrs + '></noscript>';
    }

    if (isHtml && tag === 'meta') {
      const eq = (el.getAttribute('http-equiv') || '').trim().toLowerCase();
      const stripEq = eq === 'refresh' || eq === 'content-security-policy' || eq === 'set-cookie';
      let attrs = '';
      for (const a of el.attributes) {
        const lower = a.name.toLowerCase();
        if (lower.startsWith('on')) continue;
        if (stripEq && (lower === 'http-equiv' || lower === 'content')) continue;
        attrs += ' ' + a.name + '="' + escAttr(a.value) + '"';
      }
      return '<meta' + attrs + '>';
    }

    if (isHtml && tag === 'link') {
      const rel = (el.getAttribute('rel') || '').toLowerCase();
      let sheetCss = null;
      if (/\\bstylesheet\\b/.test(rel) && el.sheet && !el.sheet.disabled) {
        try {
          if (el.sheet.cssRules) sheetCss = serializeRules(el.sheet.cssRules);
        } catch {}
      }
      let attrs = '';
      for (const a of el.attributes) {
        const lower = a.name.toLowerCase();
        if (lower.startsWith('on')) continue;
        if (lower === 'href' || lower === 'imagesrcset' || lower === 'integrity' || lower === 'crossorigin') continue;
        if (sheetCss !== null && lower === 'disabled') continue;
        attrs += ' ' + a.name + '="' + escAttr(a.value) + '"';
      }
      if (sheetCss !== null) {
        hasDataLinkSheet = true;
        attrs += ' href="data:text/css;charset=utf-8,' + encodeURIComponent(sheetCss) + '"';
      }
      return '<link' + attrs + '>';
    }

    if (isHtml && tag === 'style') {
      let attrs = '';
      for (const a of el.attributes) {
        if (a.name.toLowerCase().startsWith('on')) continue;
        attrs += ' ' + a.name + '="' + escAttr(a.value) + '"';
      }
      let css = '';
      if (el.sheet) {
        if (el.sheet.disabled) return '<style' + attrs + '></style>';
        try {
          css = serializeRules(el.sheet.cssRules);
        } catch {
          css = el.textContent || '';
        }
      } else {
        css = el.textContent || '';
      }
      return '<style' + attrs + '>' + css.replace(/<\\/style/gi, '<\\\\/style') + '</style>';
    }

    if (isHtml && tag === 'canvas' && el.width > 0 && el.height > 0) {
      try {
        canvases.push({ path: fullPath, dataUrl: el.toDataURL() });
      } catch {}
    }

    let attrs = '';
    const inputType = isHtml && tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : '';
    for (const a of el.attributes) {
      const lower = a.name.toLowerCase();
      if (lower.startsWith('on')) continue;
      if (isHtml && tag === 'template' && (lower === 'shadowrootmode' || lower === 'shadowroot')) continue;
      if (isHtml && tag === 'input' && (lower === 'value' || lower === 'checked')) continue;
      if (isHtml && tag === 'option' && lower === 'selected') continue;
      attrs += ' ' + a.name + '="' + escAttr(a.value) + '"';
    }
    if (isHtml && tag === 'input') {
      if (inputType !== 'file') attrs += ' value="' + escAttr(el.value || '') + '"';
      if ((inputType === 'checkbox' || inputType === 'radio') && el.checked) attrs += ' checked=""';
    }
    if (isHtml && tag === 'option' && el.selected) {
      attrs += ' selected=""';
    }

    if (isHtml && VOID_TAGS.has(tag)) return '<' + tag + attrs + '>';

    let inner = '';
    if (el.shadowRoot) {
      const srAdopted = readAdopted(el.shadowRoot);
      if (srAdopted.length > 0) adoptedSheets.push({ shadowHostPath: fullPath, cssTexts: srAdopted });
      inner += '<template shadowrootmode="open">' + serializeChildren(el.shadowRoot, fullPath, []) + '</template>';
    }

    if (isHtml && tag === 'textarea') {
      inner += escText(el.value || '');
    } else if (isHtml && tag === 'title') {
      inner += escText(el.textContent || '');
    } else {
      inner += serializeChildren(el, rootHops, currentPath);
    }

    return '<' + tag + attrs + '>' + inner + '</' + tag + '>';
  };

  const doctype = document.compatMode === 'BackCompat' ? '' : '<!doctype html>';
  const html = doctype + serializeElement(document.documentElement, [], []);

  return {
    status: 'ready',
    topLayer: false,
    clippers,
    clipperBoxes,
    clipperStyles,
    box,
    ...envMeta(),
    html,
    hasDataLinkSheet,
    panelPath,
    activePath,
    adoptedSheets,
    windowScroll: [window.scrollX, window.scrollY],
    elementScrolls,
    canvases,
    topLayerDialogs,
    topLayerPopovers,
  };
};`;

// Zero-DOM-mutation clipping controller executed ONLY inside a C++-enforced javaScriptEnabled: false
// static snapshot BrowserContext. Uses adoptedStyleSheets + :root/:host :nth-child structural selectors
// + @layer !important mirroring so both hostile JS pollers and pure-CSS [style]/has(style + style)
// probes are unconditionally defeated.
const CLIP_ENGINE_FACTORY_JS = `(() => {
  const SPEC_BOOST = ':not(#_k0#_k1#_k2#_k3#_k4#_k5)';
  const internalSheets = new WeakSet();
  let clipPanel = null;
  let clipElements = [];
  let clipHomeRect = null;
  const clipRootSheets = new Map();
  const clipSetupSheets = [];
  const clipInlineBackups = new Map();

  const upEl = (n) =>
    n ? (n.assignedSlot || n.parentElement || (n.getRootNode && n.getRootNode().host) || null) : null;

  const isTopLayer = (el) => {
    try {
      return el.matches(':modal') || el.matches(':popover-open');
    } catch {
      try { return el.matches(':modal'); } catch { return false; }
    }
  };

  const resolvePath = (hops) => {
    if (!hops || hops.length === 0) return null;
    let el = document.documentElement;
    for (let h = 0; h < hops.length; h++) {
      const indices = hops[h];
      if (h === 0) {
        for (let i = 0; i < indices.length; i++) {
          if (!el || !el.children) return null;
          el = el.children[indices[i]];
        }
      } else {
        const sr = el && el.shadowRoot;
        if (!sr || !indices.length) return null;
        el = sr.children[indices[0]];
        for (let i = 1; i < indices.length; i++) {
          if (!el || !el.children) return null;
          el = el.children[indices[i]];
        }
      }
      if (!el) return null;
    }
    return el;
  };

  const structuralSelector = (el) => {
    if (!el || !el.isConnected) return null;
    const root = el.getRootNode();
    const parts = [];
    let cur = el;
    if (root === document) {
      if (cur === document.documentElement) return ':root' + SPEC_BOOST;
      while (cur && cur !== document.documentElement) {
        const parent = cur.parentElement;
        if (!parent) return null;
        const idx = Array.prototype.indexOf.call(parent.children, cur) + 1;
        if (idx <= 0) return null;
        parts.push('*:nth-child(' + idx + ')');
        cur = parent;
      }
      parts.reverse();
      return ':root > ' + parts.join(' > ') + SPEC_BOOST;
    }
    if (typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot) {
      while (cur && cur.parentElement) {
        const parent = cur.parentElement;
        const idx = Array.prototype.indexOf.call(parent.children, cur) + 1;
        if (idx <= 0) return null;
        parts.push('*:nth-child(' + idx + ')');
        cur = parent;
      }
      const topEls = Array.prototype.filter.call(root.childNodes, (n) => n.nodeType === 1);
      const topIdx = topEls.indexOf(cur) + 1;
      if (topIdx <= 0) return null;
      parts.push('*:nth-child(' + topIdx + ')');
      parts.reverse();
      return ':host > ' + parts.join(' > ') + SPEC_BOOST;
    }
    return null;
  };

  const findFirstLayers = (root) => {
    const sheets = [];
    if (root.styleSheets) {
      for (let i = 0; i < root.styleSheets.length; i++) sheets.push(root.styleSheets[i]);
    }
    const adopted = root.adoptedStyleSheets || [];
    for (let i = 0; i < adopted.length; i++) {
      if (!internalSheets.has(adopted[i])) sheets.push(adopted[i]);
    }
    const order = [];
    const seen = new Set();
    const record = (name) => {
      if (!name || seen.has(name)) return;
      seen.add(name);
      order.push(name);
    };
    const walk = (rules, prefix) => {
      for (let i = 0; i < rules.length; i++) {
        const r = rules[i];
        if (!r) continue;
        if (r.nameList && r.nameList.length > 0) {
          for (let j = 0; j < r.nameList.length; j++) {
            const n = r.nameList[j];
            if (n) record(prefix ? prefix + '.' + n : n);
          }
          continue;
        }
        if (typeof CSSLayerBlockRule !== 'undefined' && r instanceof CSSLayerBlockRule) {
          const full = r.name ? (prefix ? prefix + '.' + r.name : r.name) : '';
          if (full) {
            record(full);
            if (r.cssRules) walk(r.cssRules, full);
          }
          continue;
        }
        if (r.styleSheet) {
          const impPrefix = typeof r.layerName === 'string' && r.layerName
            ? (prefix ? prefix + '.' + r.layerName : r.layerName)
            : prefix;
          if (typeof r.layerName === 'string' && r.layerName) record(impPrefix);
          try {
            if (r.styleSheet.cssRules) walk(r.styleSheet.cssRules, impPrefix);
          } catch {}
        }
        if (r.cssRules) walk(r.cssRules, prefix);
      }
    };
    for (const sheet of sheets) {
      try {
        if (sheet.cssRules) walk(sheet.cssRules, '');
      } catch {}
    }
    if (order.length === 0) return [];
    const out = [order[0]];
    let cur = order[0];
    while (true) {
      const next = order.find((n) => n.startsWith(cur + '.'));
      if (!next) break;
      out.push(next);
      cur = next;
    }
    return out;
  };

  const wrapWithLayers = (root, css) => {
    if (!css) return '';
    const layers = findFirstLayers(root);
    if (layers.length === 0) return css;
    return css + '\\n' + layers.map((name) => '@layer ' + name + ' {\\n' + css + '\\n}').join('\\n');
  };

  const attachSheet = (root, sheet) => {
    internalSheets.add(sheet);
    const raw = Array.from(root.adoptedStyleSheets || []).filter((s) => s !== sheet);
    raw.push(sheet);
    root.adoptedStyleSheets = raw;
  };

  const detachSheet = (root, sheet) => {
    try {
      root.adoptedStyleSheets = Array.from(root.adoptedStyleSheets || []).filter((s) => s !== sheet);
    } catch {}
    internalSheets.delete(sheet);
  };

  const ensureRootEntry = (root) => {
    let entry = clipRootSheets.get(root);
    if (!entry) {
      const sheet = new CSSStyleSheet();
      entry = { sheet, baseCss: '', recolorCss: '', liftCss: '' };
      clipRootSheets.set(root, entry);
      attachSheet(root, sheet);
    }
    return entry;
  };

  const syncRoot = (root) => {
    const entry = clipRootSheets.get(root);
    if (!entry) return;
    const combined = [entry.baseCss, entry.recolorCss, entry.liftCss].filter(Boolean).join('\\n');
    entry.sheet.replaceSync(wrapWithLayers(root, combined));
  };

  const syncAllRoots = () => {
    for (const root of clipRootSheets.keys()) syncRoot(root);
  };

  const restoreInlineBackups = () => {
    for (const [el, saved] of clipInlineBackups) {
      try {
        if (saved === null) el.removeAttribute('style');
        else el.setAttribute('style', saved);
      } catch {}
    }
    clipInlineBackups.clear();
  };

  const done = () => {
    restoreInlineBackups();
    for (const [root, entry] of clipRootSheets) detachSheet(root, entry.sheet);
    clipRootSheets.clear();
    for (const [root, sheet] of clipSetupSheets) detachSheet(root, sheet);
    clipSetupSheets.length = 0;
    clipPanel = null;
    clipElements = [];
    clipHomeRect = null;
  };

  const setup = (snapshot) => {
    done();
    for (const entry of snapshot.adoptedSheets || []) {
      const root = entry.shadowHostPath.length === 0
        ? document
        : (resolvePath(entry.shadowHostPath)?.shadowRoot ?? null);
      if (!root) continue;
      const added = [];
      for (const text of entry.cssTexts) {
        const s = new CSSStyleSheet();
        s.replaceSync(text);
        added.push(s);
      }
      if (added.length > 0) root.adoptedStyleSheets = [...(root.adoptedStyleSheets || []), ...added];
    }

    const hideNoscripts = (root) => {
      if (root.querySelector('noscript')) {
        const s = new CSSStyleSheet();
        s.replaceSync(wrapWithLayers(root, 'noscript' + SPEC_BOOST + '{display:none !important;}'));
        attachSheet(root, s);
        clipSetupSheets.push([root, s]);
      }
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) hideNoscripts(el.shadowRoot);
      }
    };
    hideNoscripts(document);

    if (snapshot.canvases && snapshot.canvases.length > 0) {
      const perRootCanvas = new Map();
      for (const item of snapshot.canvases) {
        const canvas = resolvePath(item.path);
        if (!canvas) continue;
        const root = canvas.getRootNode();
        const sel = structuralSelector(canvas);
        if (!sel) continue;
        let lines = perRootCanvas.get(root);
        if (!lines) { lines = []; perRootCanvas.set(root, lines); }
        lines.push(sel + '{background-image:url("' + item.dataUrl + '");background-size:100% 100%;background-repeat:no-repeat;}');
      }
      for (const [root, lines] of perRootCanvas) {
        const s = new CSSStyleSheet();
        s.replaceSync(lines.join('\\n'));
        attachSheet(root, s);
        clipSetupSheets.push([root, s]);
      }
    }

    for (const p of snapshot.topLayerDialogs || []) {
      const d = resolvePath(p);
      if (d && typeof d.showModal === 'function') {
        try { d.removeAttribute('open'); d.showModal(); } catch {}
      }
    }
    for (const p of snapshot.topLayerPopovers || []) {
      const pop = resolvePath(p);
      if (pop && typeof pop.showPopover === 'function') {
        try { pop.showPopover(); } catch {}
      }
    }

    if (snapshot.activePath) {
      const activeEl = resolvePath(snapshot.activePath);
      if (activeEl && typeof activeEl.focus === 'function') {
        try { activeEl.focus({ preventScroll: true }); } catch {}
      }
    }

    if (snapshot.windowScroll && (snapshot.windowScroll[0] || snapshot.windowScroll[1])) {
      window.scrollTo({ left: snapshot.windowScroll[0], top: snapshot.windowScroll[1], behavior: 'instant' });
    }
    for (const s of snapshot.elementScrolls || []) {
      const el = resolvePath(s.path);
      if (!el) continue;
      if (typeof el.scrollTo === 'function') el.scrollTo({ left: s.scrollLeft, top: s.scrollTop, behavior: 'instant' });
      else { el.scrollLeft = s.scrollLeft; el.scrollTop = s.scrollTop; }
    }

    const panel = resolvePath(snapshot.panelPath);
    if (!panel || !panel.isConnected) return null;
    if (isTopLayer(panel)) {
      return { topLayer: true, clippers: [], clipperBoxes: [], clipperStyles: [], box: { x: 0, y: 0, w: 0, h: 0 }, vw: innerWidth, vh: innerHeight };
    }
    for (const a of document.getAnimations()) {
      try {
        a.effect?.getComputedTiming().endTime === Infinity ? a.pause() : a.finish();
      } catch {
        a.pause();
      }
    }

    const foundEls = [];
    const clippers = [];
    const clipperBoxes = [];
    const clipperStyles = [];
    for (let a = upEl(panel); a; a = upEl(a)) {
      const cs = getComputedStyle(a);
      const root = a === document.documentElement || a === document.body;
      const maskImg = cs.getPropertyValue('mask-image') || cs.getPropertyValue('-webkit-mask-image');
      const clips =
        cs.clipPath !== 'none' ||
        cs.clip !== 'auto' ||
        (maskImg && maskImg !== 'none') ||
        /paint|strict|content/.test(cs.contain) ||
        cs.contentVisibility !== 'visible' ||
        (!root && (cs.overflowX !== 'visible' || cs.overflowY !== 'visible'));
      if (clips) {
        foundEls.push(a);
        clippers.push(a.id ? '#' + a.id : a.tagName.toLowerCase());
        const cr = a.getBoundingClientRect();
        clipperBoxes.push({ x: cr.left, y: cr.top, w: cr.width, h: cr.height });
        clipperStyles.push([
          cs.overflowX,
          cs.overflowY,
          cs.clipPath,
          cs.clip,
          maskImg || 'none',
          cs.contain,
          cs.contentVisibility,
          cs.getPropertyValue('overflow-clip-margin') || '',
        ].join('|'));
      }
      if (isTopLayer(a)) break;
    }

    const r = panel.getBoundingClientRect();
    let left = r.left, top = r.top, right = r.right, bottom = r.bottom;
    for (const pseudo of ['::before', '::after']) {
      const pcs = getComputedStyle(panel, pseudo);
      if (pcs.content && pcs.content !== 'none' && pcs.content !== 'normal') {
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
    if (foundEls.length === 0) {
      return {
        topLayer: false,
        clippers,
        clipperBoxes,
        clipperStyles,
        box: { x: left, y: top, w: right - left, h: bottom - top },
        vw: innerWidth,
        vh: innerHeight,
      };
    }

    clipPanel = panel;
    clipElements = foundEls;
    clipHomeRect = [r.x, r.y, r.width, r.height];

    const perRootBase = new Map();
    for (const target of [panel, ...foundEls]) {
      const root = target.getRootNode();
      const targetSel = structuralSelector(target);
      if (!targetSel) continue;
      let lines = perRootBase.get(root);
      if (!lines) { lines = []; perRootBase.set(root, lines); }
      lines.push(targetSel + '{transition:none !important;animation:none !important;}');
    }
    for (const [root, lines] of perRootBase) {
      const entry = ensureRootEntry(root);
      entry.baseCss = lines.join('\\n');
      syncRoot(root);
    }

    return {
      topLayer: false,
      clippers,
      clipperBoxes,
      clipperStyles,
      box: { x: left, y: top, w: right - left, h: bottom - top },
      vw: innerWidth,
      vh: innerHeight,
    };
  };

  const recolor = (color) => {
    if (!clipPanel || !clipPanel.isConnected) return;
    const root = clipPanel.getRootNode();
    const sel = structuralSelector(clipPanel);
    if (!sel) return;
    const entry = ensureRootEntry(root);
    entry.recolorCss =
      sel + ',' + sel + ' *,' + sel + '::before,' + sel + '::after,' + sel + ' *::before,' + sel + ' *::after{' +
      'background:' + color + '!important;background-image:none!important;color:' + color + '!important;border-color:' + color + '!important;' +
      'fill:' + color + '!important;stroke:' + color + '!important;box-shadow:none!important;outline:none!important;caret-color:transparent!important;' +
      'transition:none!important;animation:none!important;}';
    syncRoot(root);
  };

  const lift = (ids) => {
    if (!clipPanel || !clipPanel.isConnected) return false;
    restoreInlineBackups();
    for (const entry of clipRootSheets.values()) entry.liftCss = '';
    syncAllRoots();

    const rect = () => {
      const r = clipPanel.getBoundingClientRect();
      return [r.x, r.y, r.width, r.height];
    };
    if (!clipHomeRect) clipHomeRect = rect();
    const same = () => rect().every((v, i) => Math.abs(v - clipHomeRect[i]) < 0.05);

    const declMap = new Map();
    let panelTranslate = null;
    const setDecl = (el, prop, val) => {
      let m = declMap.get(el);
      if (!m) { m = new Map(); declMap.set(el, m); }
      m.set(prop, val);
    };

    const applyLiftSheets = () => {
      const perRoot = new Map();
      const pushRule = (el, decls) => {
        const root = el.getRootNode();
        const sel = structuralSelector(el);
        if (!sel) return;
        let lines = perRoot.get(root);
        if (!lines) { lines = []; perRoot.set(root, lines); }
        const body = Array.from(decls.entries()).map(([k, v]) => k + ':' + v + ' !important').join(';');
        if (body) lines.push(sel + '{' + body + '}');
      };
      for (const [el, decls] of declMap) pushRule(el, decls);
      if (panelTranslate !== null) pushRule(clipPanel, new Map([['translate', panelTranslate]]));
      for (const [root, entry] of clipRootSheets) {
        entry.liftCss = (perRoot.get(root) || []).join('\\n');
      }
      syncAllRoots();
    };

    const backupInline = (el) => {
      if (!clipInlineBackups.has(el)) clipInlineBackups.set(el, el.getAttribute('style'));
    };
    const restoreElInline = (el, saved) => {
      if (saved === null) el.removeAttribute('style');
      else el.setAttribute('style', saved);
    };
    const hasInlineImportant = (el, k) => {
      if (!el.style) return false;
      if (el.style.getPropertyPriority(k) === 'important') return true;
      if (k === 'overflow') {
        return el.style.getPropertyPriority('overflow-x') === 'important' || el.style.getPropertyPriority('overflow-y') === 'important';
      }
      return false;
    };
    const forceInlineIfNeeded = (el, pairs) => {
      const csAfter = getComputedStyle(el);
      const maskAfter = csAfter.getPropertyValue('mask-image') || csAfter.getPropertyValue('-webkit-mask-image');
      const stubborn = [];
      for (const [k, v] of pairs) {
        const failed =
          hasInlineImportant(el, k) ||
          (k === 'clip-path' && csAfter.clipPath !== 'none') ||
          (k === 'clip' && csAfter.clip !== 'auto') ||
          ((k === 'mask' || k === 'mask-image' || k === '-webkit-mask-image') && maskAfter && maskAfter !== 'none') ||
          (k === 'content-visibility' && csAfter.contentVisibility !== 'visible') ||
          (k === 'contain' && /paint|strict|content/.test(csAfter.contain)) ||
          (k === 'overflow' && (csAfter.overflowX !== v || csAfter.overflowY !== v)) ||
          (k === 'display' && csAfter.display !== v);
        if (failed) stubborn.push([k, v]);
      }
      if (stubborn.length > 0 && el.style) {
        backupInline(el);
        for (const [k, v] of stubborn) el.style.setProperty(k, v, 'important');
      }
    };

    for (const i of ids) {
      const el = clipElements[i];
      if (!el || !el.isConnected) return false;
      const cs = getComputedStyle(el);
      const scrolled = [el.scrollLeft, el.scrollTop];
      const contain = cs.contain;
      const baseProps = [
        ['clip-path', 'none'],
        ['clip', 'auto'],
        ['mask', 'none'],
        ['mask-image', 'none'],
        ['-webkit-mask-image', 'none'],
        ['content-visibility', 'visible'],
      ];
      if (/paint|strict|content/.test(contain)) {
        baseProps.push(['contain', /strict/.test(contain) ? 'size layout style' : 'layout style']);
      }
      for (const [k, v] of baseProps) setDecl(el, k, v);
      applyLiftSheets();
      forceInlineIfNeeded(el, baseProps);

      if ((cs.overflowX === 'visible' && cs.overflowY === 'visible') || el === document.body || el === document.documentElement) {
        if (!same()) return false;
        continue;
      }

      const tries = [
        [['overflow', 'visible']],
        cs.display === 'block' ? [['overflow', 'visible'], ['display', 'flow-root']] : [['overflow', 'visible']],
        [['overflow', 'visible'], ['contain', 'layout']],
        [['overflow', 'clip'], ['overflow-clip-margin', '9999px']],
      ];
      const baseSnapshot = new Map(declMap.get(el) || []);
      const hadBackup = clipInlineBackups.has(el);
      const inlineBefore = el.getAttribute('style');
      let ok = false;

      const runTry = (pairs) => {
        declMap.set(el, new Map(baseSnapshot));
        if (clipInlineBackups.has(el)) {
          restoreElInline(el, inlineBefore);
          if (!hadBackup) clipInlineBackups.delete(el);
        }
        for (const [k, v] of pairs) setDecl(el, k, v);
        applyLiftSheets();
        forceInlineIfNeeded(el, pairs);
      };

      for (const pairs of tries) {
        runTry(pairs);
        if (same()) { ok = true; break; }
      }
      if (!ok && (scrolled[0] || scrolled[1])) {
        runTry(tries[0]);
        const [hx, hy] = clipHomeRect;
        const k = clipPanel.offsetWidth ? rect()[2] / clipPanel.offsetWidth : 1;
        const [cx, cy] = rect();
        panelTranslate = ((hx - cx) / k) + 'px ' + ((hy - cy) / k) + 'px';
        applyLiftSheets();
        forceInlineIfNeeded(clipPanel, [['translate', panelTranslate]]);
        ok = same();
      }
      if (!ok) return false;
    }
    return true;
  };

  return { setup, recolor, lift, done };
})()`;

// Runs BEFORE any page HTML or <script>: captures native browser primitives inside a private lexical
// closure without modifying any window/document/prototype property, and hands the probe object to Node
// via a one-shot CSPRNG console.debug handle.
function buildHybridInitScript(token: string): string {
  return `(() => {
  if (window !== window.top) return;

  const now = performance.now.bind(performance);
  const later = window.setTimeout.bind(window);
  const clearLater = window.clearTimeout.bind(window);
  const raf = window.requestAnimationFrame.bind(window);
  const rawQueueMicrotask = typeof window.queueMicrotask === 'function' ? window.queueMicrotask : null;
  const internalQueueMicrotask = rawQueueMicrotask ? rawQueueMicrotask.bind(window) : (fn) => Promise.resolve().then(fn);
  const OrigMO = window.MutationObserver;
  const origMOObserve = OrigMO.prototype.observe;
  const origMODisconnect = OrigMO.prototype.disconnect;
  const origEventAdd = EventTarget.prototype.addEventListener;
  const origAddEvent = (type, listener, opts) => origEventAdd.call(window, type, listener, opts);
  const origConsoleDebug = console.debug.bind(console);

  let keyHook = null;
  let focusHook = null;
  origAddEvent('keydown', (e) => { if (typeof keyHook === 'function') keyHook(e); }, true);
  origAddEvent('focusin', (e) => { if (typeof focusHook === 'function') focusHook(e); }, true);
  origAddEvent('focusout', (e) => { if (typeof focusHook === 'function') focusHook(e); }, true);

  const makeInternalMO = (cb) => {
    const mo = new OrigMO(cb);
    return {
      observe: (target, opts) => origMOObserve.call(mo, target, opts),
      disconnect: () => origMODisconnect.call(mo),
    };
  };

  const PANEL_SEL = ${JSON.stringify(PANEL_SELECTOR)};
  const deepActive = () => {
    let a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    return a;
  };
  const up = (n) => n ? (n.assignedSlot || n.parentNode || n.host || null) : null;
  const upEl = (n) => n ? (n.assignedSlot || n.parentElement || (n.getRootNode && n.getRootNode().host) || null) : null;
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
  const isClipperEl = (a) => {
    const cs = getComputedStyle(a);
    const root = a === document.documentElement || a === document.body;
    const maskImg = cs.getPropertyValue('mask-image') || cs.getPropertyValue('-webkit-mask-image');
    return (
      cs.clipPath !== 'none' ||
      cs.clip !== 'auto' ||
      (maskImg && maskImg !== 'none') ||
      /paint|strict|content/.test(cs.contain) ||
      cs.contentVisibility !== 'visible' ||
      (!root && (cs.overflowX !== 'visible' || cs.overflowY !== 'visible'))
    );
  };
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

  ${CLIP_SNAPSHOT_HELPER_JS}

  const o = {
    trigger: null,
    panel: null,
    role: '',
    panelRect: null,
    beforePanels: [],
    wasVisibleBeforeClick: new WeakSet(),
    preShotClippers: new WeakSet(),
    preEscapeVisible: new WeakSet(),
    preOccluders: [],
    mutatedOccluders: new Set(),
    escState: null,

    find(sel) {
      o.trigger = document.querySelector(sel || ${JSON.stringify(TRIGGER_DEFAULT)});
      if (!o.trigger) return null;
      const preClip = new WeakSet();
      for (const e of allNodes(document)) {
        if (isClipperEl(e)) preClip.add(e);
      }
      o.preShotClippers = preClip;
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
      origEventAdd.call(o.trigger, 'click', stampClick, { capture: true, once: true });
      keyHook = (e) => { if (e.key === 'Enter') stampClick(); };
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
        for (let a = upEl(o.panel); a; a = upEl(a)) {
          if (o.preShotClippers.has(a) || isClipperEl(a)) {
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
      keyHook = null;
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
        const mo = makeInternalMO(note);
        mo.observe(document, { subtree: true, childList: true, attributes: true });
        focusHook = note;
        const finish = () => {
          if (done) return;
          done = true;
          clearLater(timerId);
          mo.disconnect();
          focusHook = null;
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
      keyHook = (e) => {
        if (e.key === 'Tab' && start === null) {
          lastTab = e;
          const n = now();
          start = seen = (typeof e.timeStamp === 'number' && e.timeStamp <= n && n - e.timeStamp <= 20) ? e.timeStamp : n;
          o._tabStart = start;
          record();
        }
      };
      focusHook = () => {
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
        const mo = makeInternalMO(() => st.record());
        mo.observe(document, { subtree: true, childList: true, attributes: true });
        let prevCount = st.samples.length;
        const finish = () => {
          if (done) return;
          done = true;
          clearLater(timerId);
          mo.disconnect();
          keyHook = null;
          focusHook = null;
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
      let settleLanded = false;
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
        const mo = makeInternalMO(record);
        mo.observe(document, { subtree: true, childList: true, attributes: true });
        focusHook = () => {
          settleLanded = true;
          record();
        };
        const finish = () => {
          if (done) return;
          done = true;
          clearLater(timerId);
          mo.disconnect();
          focusHook = null;
          record();
          resolve({ watchedMs: Math.floor(now() - baseStart), samples, landed: settleLanded });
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
        if (at - start >= ${ESCAPE_WATCH_MS}) {
          stopped = true;
          clearLater(timerId);
          mo.disconnect();
          keyHook = null;
          focusHook = null;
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

      const mo = makeInternalMO((recs) => {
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

      keyHook = (e) => {
        if (e.key === 'Escape' && start === null) {
          const n = now();
          start = seen = (typeof e.timeStamp === 'number' && e.timeStamp <= n && n - e.timeStamp <= 20) ? e.timeStamp : n;
          frameAt = start;
          looks.push({ t: 0, early: 0, open: preOpen, focus: preFocus, replacedOverlap: false, inView: preOpen && isInViewport(o.panel) });
          lastKey = preOpen + '|' + preFocus + '|false|' + (preOpen && isInViewport(o.panel));
          internalQueueMicrotask(() => note(false));
        }
      };
      focusHook = () => note(false);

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

    snapshotClip(sel) {
      return captureClipSnapshot(o.panel, sel);
    },
  };

  origConsoleDebug(${JSON.stringify(token)}, o);
})();`;
}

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

// ---------- Upgraded 2-Shot Pixel Ancestor Clipping (Fixes Review 4 Clipped ::after & Hostile Watchers) ----------

const CLIP_FAINT = 16;
const CLIP_VISIBLE = 1;

interface ClipSetupInfo {
  readonly topLayer: boolean;
  readonly clippers: readonly string[];
  readonly clipperBoxes: readonly SnapshotRect[];
  readonly clipperStyles: readonly string[];
  readonly box: SnapshotRect;
  readonly vw: number;
  readonly vh: number;
}

async function clipMask(page: Page, box: RectBox, recolor: (color: string) => Promise<void>) {
  const shot = async (color: string) => {
    await recolor(color);
    return decodePng(await page.screenshot({ clip: box, animations: "allow", caret: "initial", scale: "css" }));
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
 * Captures a read-only DOM + CSS + Declarative Shadow DOM snapshot on the live page (zero DOM/style
 * mutations), renders it inside a C++-enforced javaScriptEnabled: false BrowserContext where no page
 * script or scheduler can execute, applies private adoptedStyleSheets with structural :nth-child
 * selectors + @layer !important mirroring, lifts candidate clipping ancestors, and returns exact lost
 * thickness + lost pixel box (Law 6).
 */
export async function measureClippingHybrid(page: Page, panelSel?: string): Promise<ClipEvidenceHybrid> {
  let shots = 0;
  const handle = PAGE_HANDLES.get(page);
  const snapshot: ClipSnapshot = handle
    ? await handle.evaluate((o, sel) => o.snapshotClip(sel), panelSel ?? "")
    : await page.evaluate(`((sel) => {
        ${CLIP_SNAPSHOT_HELPER_JS}
        return captureClipSnapshot(null, sel);
      })(${JSON.stringify(panelSel ?? "")})`);

  if (snapshot.status === "panel-missing") {
    return { status: "unknown", reason: "panel-missing", lostPx: 0, by: null, shots, topLayer: false, lostBox: null };
  }
  if (snapshot.status === "top-layer" || snapshot.status === "no-clippers") {
    return { status: "measured", lostPx: 0, by: null, shots, topLayer: snapshot.topLayer, lostBox: null };
  }

  const browser = page.context().browser();
  if (!browser) {
    return { status: "unknown", reason: "browser-unavailable", lostPx: 0, by: null, shots, topLayer: false, lostBox: null };
  }

  const vp = page.viewportSize() ?? { width: Math.max(1, snapshot.vw), height: Math.max(1, snapshot.vh) };
  const snapCtx = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    javaScriptEnabled: false,
    colorScheme: snapshot.colorScheme,
    reducedMotion: snapshot.reducedMotion,
    deviceScaleFactor: snapshot.dpr,
  });

  try {
    await snapCtx.route("**/*", route => {
      const reqUrl = route.request().url();
      if (
        reqUrl.startsWith("data:") ||
        reqUrl.startsWith("blob:") ||
        reqUrl.startsWith("about:") ||
        reqUrl.startsWith("http://127.0.0.1") ||
        reqUrl.startsWith("http://localhost")
      ) {
        return route.continue();
      }
      return route.abort();
    });

    const snapPage = await snapCtx.newPage();
    snapPage.setDefaultTimeout(10000);
    await snapPage.setContent(snapshot.html, {
      waitUntil: snapshot.hasDataLinkSheet ? "load" : "domcontentloaded",
    });
    if (snapshot.hasDataLinkSheet) {
      const sheetsReady = () =>
        snapPage.evaluate(() => {
          const ready = (root: Document | ShadowRoot): boolean => {
            for (const link of root.querySelectorAll('link[rel~="stylesheet"][href^="data:text/css"]')) {
              const el = link as HTMLLinkElement;
              if (/\balternate\b/i.test(el.rel)) continue;
              if (el.media && !matchMedia(el.media).matches) continue;
              if (!el.sheet) return false;
            }
            for (const el of root.querySelectorAll("*")) {
              if (el.shadowRoot && !ready(el.shadowRoot)) return false;
            }
            return true;
          };
          return ready(document);
        });
      for (let attempt = 0; attempt < 20 && !(await sheetsReady()); attempt++) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    }

    const ctrl = (await snapPage.evaluateHandle(CLIP_ENGINE_FACTORY_JS)) as JSHandle<SnapClipController>;
    try {
      const setup = await ctrl.evaluate((c, snap) => c.setup(snap), snapshot);
      if (!setup) {
        return { status: "unknown", reason: "panel-missing", lostPx: 0, by: null, shots, topLayer: false, lostBox: null };
      }
      if (setup.topLayer) {
        return { status: "measured", lostPx: 0, by: null, shots, topLayer: true, lostBox: null };
      }
      if (
        setup.clippers.length === 0 ||
        setup.clippers.length !== snapshot.clippers.length ||
        setup.clipperBoxes.length !== snapshot.clipperBoxes.length ||
        setup.clipperStyles.length !== snapshot.clipperStyles.length ||
        setup.clippers.some((sel, i) => sel !== snapshot.clippers[i]) ||
        setup.clipperStyles.some((sig, i) => sig !== snapshot.clipperStyles[i])
      ) {
        return {
          status: "unknown",
          reason: "snapshot-clipper-mismatch",
          lostPx: 0,
          by: null,
          shots,
          topLayer: false,
          lostBox: null,
        };
      }
      const rectDiffers = (a: SnapshotRect, b: SnapshotRect) =>
        Math.abs(a.x - b.x) > 2 ||
        Math.abs(a.y - b.y) > 2 ||
        Math.abs(a.w - b.w) > 2 ||
        Math.abs(a.h - b.h) > 2;
      if (
        rectDiffers(setup.box, snapshot.box) ||
        setup.clipperBoxes.some((b, i) => rectDiffers(b, snapshot.clipperBoxes[i]!))
      ) {
        return {
          status: "unknown",
          reason: "snapshot-layout-mismatch",
          lostPx: 0,
          by: null,
          shots,
          topLayer: false,
          lostBox: null,
        };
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

      const recolor = async (color: string) => {
        await ctrl.evaluate((c, col) => c.recolor(col), color);
      };
      const lift = async (ids: number[]): Promise<boolean> => {
        return await ctrl.evaluate((c, list) => c.lift(list), ids);
      };

      const actual = await clipMask(snapPage, box, recolor);
      shots += 2;
      const all = setup.clippers.map((_, i) => i);
      if (!(await lift(all))) {
        return { status: "unknown", reason: "layout-moved", lostPx: 0, by: null, shots, topLayer: false, lostBox: null };
      }
      const full = await clipMask(snapPage, box, recolor);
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
          const one = await clipMask(snapPage, box, recolor);
          shots += 2;
          const t = clipThickness(full, one, solid, box.x, box.y).best;
          if (t > best) {
            best = t;
            by = { selector: setup.clippers[i]!, lostPx: t };
          }
        }
      }
      return { status: "measured", lostPx: primary.best, by, shots, topLayer: false, lostBox: primary.lostBox };
    } finally {
      await ctrl.dispose().catch(() => {});
    }
  } finally {
    await snapCtx.close().catch(() => {});
  }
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

async function openFreshPage(ctx: BrowserContext, url: string): Promise<{ readonly page: Page; readonly handle: JSHandle<HybridProbe> }> {
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  const token = randomBytes(16).toString("hex");
  let resolveHandle!: (h: JSHandle<HybridProbe> | null) => void;
  const handlePromise = new Promise<JSHandle<HybridProbe> | null>(resolve => {
    resolveHandle = resolve;
  });
  const onConsole = async (msg: ConsoleMessage) => {
    const args = msg.args();
    if (args.length !== 2) return;
    const t = await args[0]!.jsonValue().catch(() => null);
    if (t === token) {
      page.off("console", onConsole);
      resolveHandle(args[1] as JSHandle<HybridProbe>);
    }
  };
  page.on("console", onConsole);
  page.once("close", () => resolveHandle(null));
  await page.addInitScript(buildHybridInitScript(token));
  await page.goto(url, { waitUntil: "domcontentloaded" });
  const handle = await handlePromise;
  page.off("console", onConsole);
  if (!handle) throw new Error("hybrid probe handle unavailable");
  PAGE_HANDLES.set(page, handle);
  return { page, handle };
}

async function activateTrigger(
  page: Page,
  handle: JSHandle<HybridProbe>,
  triggerSelector: string,
  isWebKitDarwin: boolean,
  captureBase = true,
) {
  const found = await handle.evaluate((o, s) => o.find(s), triggerSelector);
  if (!found) return { ok: false as const, reason: "trigger-missing" };
  const bare = captureBase
    ? decodePng(await page.screenshot({ scale: "css", animations: "allow", caret: "initial" }))
    : null;
  const coords = (await handle.evaluate(o => o.focusTrigger()))!;
  await page.waitForTimeout(25);
  await handle.evaluate(o => o.snapshotBeforeClick());
  const before = captureBase
    ? decodePng(await page.screenshot({ scale: "css", animations: "allow", caret: "initial" }))
    : null;
  if (isWebKitDarwin && found.isNativeBtn) {
    await page.keyboard.press("Enter");
  } else {
    await page.mouse.click(coords.cx, coords.cy);
  }
  await page.waitForTimeout(40);
  const bound = await handle.evaluate(o => o.bind());
  if (typeof bound === "string") return { ok: false as const, reason: bound };
  return { ok: true as const, info: bound, bare, before };
}

/**
 * Records one widget in complete Law-5 isolation (its own fresh BrowserContext).
 * Zero continuous screencast, zero adoptedStyleSheets stamp, zero window globals,
 * targeted 2-shot static pixel checks.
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
    const { page: pEsc, handle: escHandle } = await openFreshPage(ctx, url);
    const opened = await activateTrigger(pEsc, escHandle, triggerSelector, isWebKitDarwin);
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
      const ew = await escHandle.evaluate((o, ms) => o.watchEntry(ms), WATCH_MS);
      entryWatchedMs = ew.watchedMs;
      entrySamples = ew.samples;
      const at500 = entrySamples.filter(s => s.t <= SETTLED).at(-1);
      entryInside = at500?.focus === "inside";
    } else {
      await pEsc.waitForTimeout(25);
    }

    const runEscape = async () => {
      const openedBmp = decodePng(
        await pEsc.screenshot({ clip: clipBox, scale: "css", animations: "allow", caret: "initial" }),
      );
      const openedShot = comparePanelShot(openedBmp, bare, before, openedBmp, clipBox, -1, -1);

      await escHandle.evaluate(o => o.armEscape());
      await pEsc.keyboard.press("Escape");

      const rawMidShots: { buf: Buffer; tFrom: number; tTo: number }[] = [];
      for (const offset of MID_SHOT_OFFSETS_MS) {
        if (aborted) break;
        const w = await escHandle.evaluate((o, ms) => o.escState.waitOffset(ms), offset);
        if (!w.shoot) break;
        const buf = await pEsc.screenshot({ clip: clipBox, scale: "css", animations: "allow", caret: "initial" });
        const tTo = await escHandle.evaluate(o => o.escState.nowRel());
        rawMidShots.push({ buf, tFrom: w.tFrom, tTo });
      }

      const escData = await escHandle.evaluate(o => o.escState.done);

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
      const { page: pWalk, handle: walkHandle } = await openFreshPage(ctx, url);
      try {
        const op = await activateTrigger(pWalk, walkHandle, triggerSelector, isWebKitDarwin, false);
        if (!op.ok) return null;
        const wClip = clampBox(op.info.box, vp[0], vp[1]);
        if (!wClip) return null;
        for (let i = 0; i < 16; i++) {
          const f = await walkHandle.evaluate(o => o.focus());
          if (f === "inside") break;
          await pWalk.waitForTimeout(35);
        }
        const openedBmp = decodePng(
          await pWalk.screenshot({ clip: wClip, scale: "css", animations: "allow", caret: "initial" }),
        );
        const initial: TrapStep = await walkHandle.evaluate(o => {
          o.armTab();
          return { focus: o.focus(), open: o.open(), at: 0, moved: "moved" as const, restMs: 0, samples: [{ t: 0, early: 0, focus: o.focus(), open: o.open(), at: 0 }] };
        });
        const stops: TrapStep[] = [initial];

        let round = false;
        let lastWatchedMs = 0;
        for (let iter = 0; !round && iter < 20 && stops.at(-1)!.focus === "inside"; iter++) {
          if (aborted) break;
          const prevAt = stops.at(-1)!.at;
          let step!: TrapStep;
          for (let tries = 0; ; tries++) {
            await walkHandle.evaluate(o => o.armTab());
            await pWalk.keyboard.press(key);
            step = await walkHandle.evaluate((o, [q, f]) => o.waitTabStep(q, f, false), [145, WATCH_MS] as const);
            if (step.focus !== "chrome" || tries > 1) break;
          }

          // Never terminate early on a quiet, refused, or revisited stop at 145 ms.
          // Observe the full WATCH_MS (640 ms) settle window so delayed moves (180..460 ms)
          // and post-500 ms moves (500..640 ms) are caught before deciding cycle closure.
          const wouldTerminate =
            step.focus === "inside" &&
            step.restMs < WATCH_MS &&
            (step.moved === "refused" || step.moved === "unseen" || stops.some(s => s.at === step.at));
          if (wouldTerminate) {
            const settled = await walkHandle.evaluate(
              (o, [elapsed, target, samples]) => o.watchFinalSettle(elapsed, target, samples),
              [step.restMs, WATCH_MS, step.samples] as const,
            );
            const endSample = settled.samples.at(-1)!;
            const at500 = settled.samples.filter(s => s.t <= SETTLED).at(-1) ?? endSample;
            const movedDuringSettle =
              settled.landed ||
              endSample.at !== prevAt ||
              settled.samples.some(s => s.at !== prevAt);
            const lateMove = settled.samples.some(s => s.t > SETTLED && s.at !== at500.at);
            step = {
              moved: movedDuringSettle ? "moved" : step.moved,
              at: endSample.at,
              focus: endSample.focus,
              open: endSample.open,
              restMs: settled.watchedMs,
              samples: settled.samples,
            };
            round =
              step.moved !== "unseen" &&
              !lateMove &&
              at500.focus === "inside" &&
              endSample.focus === "inside" &&
              stops.some(s => s.at === step.at);
          } else {
            round = step.moved !== "unseen" && stops.some(s => s.at === step.at);
          }

          stops.push(step);
          lastWatchedMs = step.restMs;
          const at500 = step.samples.filter(s => s.t <= SETTLED).at(-1);
          if (step.restMs >= SETTLED && at500 && (at500.focus === "outside" || at500.focus === "trigger")) {
            break;
          }
        }

        const last = stops.at(-1)!;
        if (last.focus === "inside" && last.restMs < WATCH_MS) {
          const settled = await walkHandle.evaluate(
            (o, [elapsed, target, samples]) => o.watchFinalSettle(elapsed, target, samples),
            [last.restMs, WATCH_MS, last.samples] as const,
          );
          const endSample = settled.samples.at(-1)!;
          stops[stops.length - 1] = {
            ...last,
            at: endSample.at,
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
      const { page: pClip, handle: clipHandle } = await openFreshPage(ctx, url);
      try {
        const op = await activateTrigger(pClip, clipHandle, triggerSelector, isWebKitDarwin, false);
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
    const closedCycle = w.stops.some((s, i) => {
      if (s.moved === "unseen" || s.restMs < SETTLED) return false;
      const { at500, ambiguous, leftLater } = stepStateAtSettle(s);
      if (!at500 || ambiguous || leftLater) return false;
      if (s.samples.some(x => x.t > SETTLED && x.at !== at500.at)) return false;
      return w.stops.slice(0, i).some(prev => prev.at === s.at);
    });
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
