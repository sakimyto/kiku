import type { Browser, Page, Request as BrowserRequest, Response as BrowserResponse } from "playwright-core";

// The internal runtime compiles with the full peer API. A declaration consumer
// can use the basic browser handle without installing the browser package.
declare global {
  interface KikuBrowserTypes { browser: Browser }
}

// Single self-contained browser evaluation script (<22KB) injected once per page.
// Uses native DOM APIs (Range.getClientRects, elementsFromPoint, getComputedStyle).

export const BROWSER_PROBE_SCRIPT = /* js */ `
(() => {
  if (window.__kikuProbe) return;

  let _colorCanvasCtx = null;
  function resolveColorViaCanvas(str) {
    try {
      if (!_colorCanvasCtx) {
        const c = document.createElement("canvas");
        c.width = 1;
        c.height = 1;
        _colorCanvasCtx = c.getContext("2d", { willReadFrequently: true });
      }
      if (!_colorCanvasCtx) return null;
      _colorCanvasCtx.clearRect(0, 0, 1, 1);
      _colorCanvasCtx.fillStyle = "rgba(0, 0, 0, 0)";
      _colorCanvasCtx.fillStyle = str;
      _colorCanvasCtx.fillRect(0, 0, 1, 1);
      const d = _colorCanvasCtx.getImageData(0, 0, 1, 1).data;
      return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 };
    } catch {
      return null;
    }
  }

  function linearToSrgb255(c) {
    const clamped = Math.min(1, Math.max(0, c));
    const v = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, v)) * 255);
  }

  function parseRgba(str) {
    if (!str || str === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
    const m = str.match(/^rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:[,/\\s]+([\\d.]+%?))?\\s*\\)$/);
    if (m) {
      let a = 1;
      if (m[4] !== undefined) {
        a = m[4].endsWith("%") ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
      }
      return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: Math.min(1, Math.max(0, a)) };
    }
    const srgb = str.match(/^color\\(\\s*srgb\\s+(-?[\\d.]+)\\s+(-?[\\d.]+)\\s+(-?[\\d.]+)(?:\\s*\\/\\s*([\\d.]+%?))?\\s*\\)$/);
    if (srgb) {
      let a = 1;
      if (srgb[4] !== undefined) {
        a = srgb[4].endsWith("%") ? Number(srgb[4].slice(0, -1)) / 100 : Number(srgb[4]);
      }
      return {
        r: Math.round(Math.min(1, Math.max(0, Number(srgb[1]))) * 255),
        g: Math.round(Math.min(1, Math.max(0, Number(srgb[2]))) * 255),
        b: Math.round(Math.min(1, Math.max(0, Number(srgb[3]))) * 255),
        a: Math.min(1, Math.max(0, a)),
      };
    }
    const ok = str.match(/^oklch\\(\\s*([\\d.]+%?)\\s+([\\d.]+)\\s+([\\d.]+|none)(?:deg)?(?:\\s*\\/\\s*([\\d.]+%?))?\\s*\\)$/);
    if (ok) {
      const L = ok[1].endsWith("%") ? Number(ok[1].slice(0, -1)) / 100 : Number(ok[1]);
      const C = Number(ok[2]);
      const H = ok[3] === "none" ? 0 : Number(ok[3]);
      let a = 1;
      if (ok[4] !== undefined) {
        a = ok[4].endsWith("%") ? Number(ok[4].slice(0, -1)) / 100 : Number(ok[4]);
      }
      const hRad = (H * Math.PI) / 180;
      const oa = C * Math.cos(hRad);
      const ob = C * Math.sin(hRad);
      const l_ = L + 0.3963377774 * oa + 0.2158037573 * ob;
      const m_ = L - 0.1055613458 * oa - 0.0638541728 * ob;
      const s_ = L - 0.0894841775 * oa - 1.291485548 * ob;
      const ll = l_ * l_ * l_;
      const mm = m_ * m_ * m_;
      const ss = s_ * s_ * s_;
      return {
        r: linearToSrgb255(+4.0767416621 * ll - 3.3077115913 * mm + 0.2309699292 * ss),
        g: linearToSrgb255(-1.2684380046 * ll + 2.6097574011 * mm - 0.3413193965 * ss),
        b: linearToSrgb255(-0.0041960863 * ll - 0.7034186147 * mm + 1.707614701 * ss),
        a: Math.min(1, Math.max(0, a)),
      };
    }
    return resolveColorViaCanvas(str);
  }

  function composite(fg, bg) {
    const a = fg.a + bg.a * (1 - fg.a);
    if (a <= 0) return { r: 255, g: 255, b: 255, a: 1 };
    return {
      r: Math.round((fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a),
      g: Math.round((fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a),
      b: Math.round((fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a),
      a,
    };
  }

  function luminance(c) {
    const ch = [c.r, c.g, c.b].map((v) => {
      const s = v / 255;
      return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  }

  const _exactScale = 329460n * 10n ** 40n;
  let _exactLinearTable = null;
  function getExactLinearTable() {
    if (_exactLinearTable) return _exactLinearTable;
    _exactLinearTable = Array.from({ length: 256 }, (_, c) => {
      if (c <= 10) return (BigInt(c) * 100n * _exactScale) / 329460n;
      if (c === 255) return _exactScale;
      const p = BigInt(1000 * c + 14025);
      const q = 269025n;
      const n = (p ** 12n * _exactScale ** 5n) / q ** 12n;
      let x = 1n << BigInt(Math.ceil(n.toString(2).length / 5) + 1);
      for (;;) {
        const y = (4n * x + n / x ** 4n) / 5n;
        if (y >= x) return x;
        x = y;
      }
    });
    return _exactLinearTable;
  }

  function isByteChannel(v) {
    return Number.isInteger(v) && v >= 0 && v <= 255;
  }

  function exactLumScaled(c) {
    const t = getExactLinearTable();
    return 2126n * t[c.r] + 7152n * t[c.g] + 722n * t[c.b];
  }

  function contrast(fg, bg) {
    const eff = fg.a < 1 ? composite(fg, bg) : fg;
    const l1 = luminance(eff);
    const l2 = luminance(bg);
    const hi = Math.max(l1, l2);
    const lo = Math.min(l1, l2);
    const scaled = ((hi + 0.05) / (lo + 0.05)) * 100;
    const floored = Math.floor(scaled);
    const frac = scaled - floored;
    if (
      (frac <= 1e-9 || frac >= 1 - 1e-9) &&
      isByteChannel(eff.r) &&
      isByteChannel(eff.g) &&
      isByteChannel(eff.b) &&
      isByteChannel(bg.r) &&
      isByteChannel(bg.g) &&
      isByteChannel(bg.b)
    ) {
      const y1 = exactLumScaled(eff);
      const y2 = exactLumScaled(bg);
      const yHi = y1 >= y2 ? y1 : y2;
      const yLo = y1 >= y2 ? y2 : y1;
      const k = Math.round(scaled);
      const offset = 500n * _exactScale;
      return 100n * (yHi + offset) >= BigInt(k) * (yLo + offset) ? k / 100 : (k - 1) / 100;
    }
    return floored / 100;
  }

  function isVisible(el) {
    if (!el || !(el instanceof Element)) return false;
    let closedDetails = el.parentElement ? el.parentElement.closest("details:not([open])") : null;
    while (closedDetails) {
      const directSummary = el.closest("summary");
      if (!directSummary || directSummary.parentElement !== closedDetails) return false;
      closedDetails = closedDetails.parentElement
        ? closedDetails.parentElement.closest("details:not([open])")
        : null;
    }
    const style = getComputedStyle(el);
    // Visibility is inherited (and overridable). Opacity composites the whole subtree.
    if (style.visibility === "hidden") return false;
    for (let cur = el; cur; cur = composedParentOf(cur)) {
      const cs = cur === el ? style : getComputedStyle(cur);
      if (cs.display === "none" || cs.contentVisibility === "hidden" || Number(cs.opacity) === 0) return false;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    if (rect.width <= 2 && rect.height <= 2 && (style.overflow === "hidden" || style.clip !== "auto")) return false;
    return true;
  }

  function composedParentOf(node) {
    if (!node) return null;
    if (node.assignedSlot) return node.assignedSlot;
    if (node.parentElement) return node.parentElement;
    if (typeof ShadowRoot !== "undefined" && node.parentNode instanceof ShadowRoot) return node.parentNode.host;
    return null;
  }

  function composedContains(ancestor, node) {
    let cur = node;
    while (cur) {
      if (cur === ancestor) return true;
      cur = composedParentOf(cur);
    }
    return false;
  }

  function resolveDeepActiveElement() {
    let cur = document.activeElement;
    while (cur && cur.shadowRoot && cur.shadowRoot.activeElement) {
      cur = cur.shadowRoot.activeElement;
    }
    return cur;
  }

  function hasComposedAncestor(node, sel) {
    let cur = node;
    let hops = 0;
    while (cur && cur.nodeType === 1 && hops++ < 64) {
      if (cur.matches(sel)) return true;
      cur = composedParentOf(cur);
    }
    return false;
  }

  function hasUnresolvedCompositing(style) {
    return style.mixBlendMode !== "normal" || style.filter !== "none" ||
      (style.maskImage && style.maskImage !== "none") ||
      (style.maskBorderSource && style.maskBorderSource !== "none") ||
      (style.webkitMaskBoxImageSource && style.webkitMaskBoxImageSource !== "none");
  }

  function hasBackdropFilter(style) {
    return (style.backdropFilter && style.backdropFilter !== "none") ||
      (style.webkitBackdropFilter && style.webkitBackdropFilter !== "none");
  }

  function isComposedVisible(node, requireKnownPaint = false) {
    let cur = node;
    let hops = 0;
    while (cur && cur.nodeType === 1 && hops++ < 64) {
      if (cur.hasAttribute("hidden")) return false;
      const cs = getComputedStyle(cur);
      if (
        cs.display === "none" ||
        (cur === node && cs.visibility === "hidden") ||
        cs.visibility === "collapse" ||
        cs.contentVisibility === "hidden" ||
        parseFloat(cs.opacity) === 0 ||
        (requireKnownPaint && hasUnresolvedCompositing(cs))
      ) {
        return false;
      }
      const parent = cur.parentElement;
      if (parent && parent.tagName === "DETAILS" && !parent.hasAttribute("open")) {
        const firstSummary = parent.querySelector(":scope > summary");
        if (cur !== firstSummary) return false;
      }
      cur = composedParentOf(cur);
    }
    return true;
  }

  function collectShadowRoots(startRoot, visibleHostsOnly) {
    const roots = [startRoot];
    const queue = [startRoot];
    while (queue.length > 0) {
      const r = queue.shift();
      if (r instanceof Element && r.shadowRoot) {
        if (!visibleHostsOnly || isComposedVisible(r)) {
          roots.push(r.shadowRoot);
          queue.push(r.shadowRoot);
        }
      }
      for (const node of r.querySelectorAll("*")) {
        if (node.shadowRoot) {
          if (!visibleHostsOnly || isComposedVisible(node)) {
            roots.push(node.shadowRoot);
            queue.push(node.shadowRoot);
          }
        }
      }
    }
    return roots;
  }

  function buildSelector(el) {
    if (!el || !(el instanceof Element)) return "";
    const rootNode = typeof el.getRootNode === "function" ? el.getRootNode() : document;
    if (typeof ShadowRoot !== "undefined" && rootNode instanceof ShadowRoot) {
      if (el.id) {
        const idSel = "#" + CSS.escape(el.id);
        const matches = rootNode.querySelectorAll(idSel);
        if (matches.length === 1 && matches[0] === el) {
          return buildSelector(rootNode.host) + " >>> " + idSel;
        }
      }
      const localParts = [];
      for (let cur = el; cur; cur = cur.parentElement) {
        const parent = cur.parentElement;
        const container = parent || rootNode;
        const siblings = Array.from(container.children).filter(
          (s) => s.localName === cur.localName && s.namespaceURI === cur.namespaceURI
        );
        const tag = CSS.escape(cur.localName);
        localParts.unshift(siblings.length === 1 ? tag : tag + ":nth-of-type(" + (siblings.indexOf(cur) + 1) + ")");
      }
      return buildSelector(rootNode.host) + " >>> " + localParts.join(" > ");
    }
    function unique(selector, target) {
      const matches = document.querySelectorAll(selector);
      return matches.length === 1 && matches[0] === target;
    }
    if (el.id && unique("#" + CSS.escape(el.id), el)) return "#" + CSS.escape(el.id);
    for (const attr of ["data-kiku-src", "data-slot"]) {
      const value = el.getAttribute(attr);
      if (!value) continue;
      const selector = "[" + attr + "=" + CSS.escape(value) + "]";
      if (unique(selector, el)) return selector;
    }

    // Anchor the path to the root or a unique ancestor ID. An unanchored suffix can match a twin elsewhere.
    const parts = [];
    for (let cur = el; cur; cur = cur.parentElement) {
      const parent = cur.parentElement;
      if (!parent) {
        parts.unshift(":root");
        break;
      }
      if (cur !== el && cur.id && unique("#" + CSS.escape(cur.id), cur)) {
        parts.unshift("#" + CSS.escape(cur.id));
        break;
      }
      const siblings = Array.from(parent.children).filter(s => s.localName === cur.localName && s.namespaceURI === cur.namespaceURI);
      const tag = CSS.escape(cur.localName);
      parts.unshift(siblings.length === 1 ? tag : tag + ":nth-of-type(" + (siblings.indexOf(cur) + 1) + ")");
    }
    return parts.join(" > ");
  }

  const SOURCE_INTERNAL_RE =
    /(?:^|[\\\\/])node_modules[\\\\/]|(?:^|[\\\\/])@vite[\\\\/]|(?:^|[\\\\/])@id[\\\\/]|(?:^|[\\\\/])@react-refresh|react-dom|jsx-dev-runtime|jsx-runtime|react_jsx|react\\.development|(?:^|[\\\\/])scheduler[\\\\/]|webpack[\\\\/]runtime[\\\\/]|next[\\\\/]dist[\\\\/]|<anonymous>|native code|^(?:chrome|moz|safari)-extension:|^about:|^eval/i;

  function parseDebugStackLocation(stackLike) {
    try {
      const text = typeof stackLike === "string"
        ? stackLike
        : stackLike && typeof stackLike.stack === "string"
          ? stackLike.stack
          : "";
      if (!text) return null;
      const lines = text.split("\\n");
      const limit = Math.min(lines.length, 25);
      for (let i = 0; i < limit; i++) {
        const line = lines[i].trim();
        if (!line || /^[A-Za-z]*Error(?::|$)/.test(line)) continue;
        let loc = "";
        if (line.startsWith("at ")) {
          const openIdx = line.indexOf(" (");
          if (openIdx > 0 && line.endsWith(")")) {
            loc = line.slice(openIdx + 2, -1).trim();
          } else {
            loc = line.slice(3).trim();
          }
        } else {
          const atIdx = line.indexOf("@");
          if (atIdx >= 0) loc = line.slice(atIdx + 1).trim();
        }
        if (!loc || loc.length > 512) continue;
        if (SOURCE_INTERNAL_RE.test(loc)) continue;
        const m = /^(.+?):(\\d+)(?::(\\d+))?$/.exec(loc);
        if (!m || !m[1] || !m[2]) continue;
        if (!m[1].includes("/") && !m[1].includes("\\\\") && !/\\.[a-z0-9]+$/i.test(m[1].split("?")[0])) continue;
        const ln = parseInt(m[2], 10);
        if (!Number.isInteger(ln) || ln < 1) continue;
        const col = m[3] ? parseInt(m[3], 10) : null;
        const sm = /^[a-zA-Z][a-zA-Z0-9+.-]*:\\/\\//.exec(m[1]);
        if (sm && !m[1].slice(sm[0].length).includes("/")) continue;
        const cleanUrl = m[1].split("#")[0];
        if (!cleanUrl) continue;
        return "stack:" + cleanUrl + ":" + ln + (col && Number.isInteger(col) && col >= 1 ? ":" + col : "");
      }
    } catch {}
    return null;
  }

  function extractSourceHint(el) {
    if (!el || el.nodeType !== 1) return null;
    try {
      // 1. Explicit Kiku source attribution (highest priority)
      const explicit = el.getAttribute("data-kiku-src");
      if (explicit && explicit.trim()) return explicit.trim().slice(0, 512);

      // 2. Astro dev toolbar attributes (data-astro-source-file + data-astro-source-loc="line:col")
      const astroFile = el.getAttribute("data-astro-source-file");
      if (astroFile && astroFile.trim()) {
        const file = astroFile.trim().slice(0, 480);
        const astroLoc = el.getAttribute("data-astro-source-loc") || "";
        const lm = /^(\\d+)/.exec(astroLoc.trim());
        return lm && parseInt(lm[1], 10) >= 1 ? file + ":" + parseInt(lm[1], 10) : file;
      }

      // 3. Svelte 4/5 dev metadata (__svelte_meta.loc)
      try {
        const sm = el.__svelte_meta;
        const loc = sm && sm.loc;
        if (loc && typeof loc.file === "string" && loc.file.trim()) {
          const file = loc.file.trim().slice(0, 480);
          const ln = typeof loc.line === "number" && Number.isInteger(loc.line) && loc.line >= 1 ? loc.line : null;
          return ln ? file + ":" + ln : file;
        }
      } catch {}

      // 4. React 18 (_debugSource) and React 19 (_debugStack) dev fiber metadata
      try {
        const keys = Object.keys(el);
        let fiber = null;
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          if (k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$")) {
            fiber = el[k];
            break;
          }
        }
        let cur = fiber;
        let hops = 0;
        while (cur && typeof cur === "object" && hops++ < 6) {
          try {
            const ds = cur._debugSource;
            if (ds && typeof ds.fileName === "string" && ds.fileName.trim() && !SOURCE_INTERNAL_RE.test(ds.fileName)) {
              const file = ds.fileName.trim().slice(0, 480);
              const ln = typeof ds.lineNumber === "number" && Number.isInteger(ds.lineNumber) && ds.lineNumber >= 1 ? ds.lineNumber : null;
              return ln ? file + ":" + ln : file;
            }
          } catch {}
          try {
            const stackLoc = parseDebugStackLocation(cur._debugStack);
            if (stackLoc) return stackLoc.slice(0, 512);
          } catch {}
          try {
            cur = cur._debugOwner || null;
          } catch {
            cur = null;
          }
        }
      } catch {}

      // 5. Generic standard dev-inspector attributes
      for (const attr of ["data-source-loc", "data-loc"]) {
        const v = el.getAttribute(attr);
        if (v && v.trim()) return v.trim().slice(0, 512);
      }
      const compFile = el.getAttribute("data-component-path") || el.getAttribute("data-source-file");
      if (compFile && compFile.trim()) {
        const file = compFile.trim().slice(0, 480);
        const rawLine = el.getAttribute("data-source-line") || "";
        const lm = /^(\\d+)/.exec(rawLine.trim());
        return lm && parseInt(lm[1], 10) >= 1 ? file + ":" + parseInt(lm[1], 10) : file;
      }

      // 6. Vue 3 dev metadata (__vueParentComponent.type.__file; file-only fallback, safe to walk up)
      try {
        let node = el;
        let domHops = 0;
        while (node && node.nodeType === 1 && domHops++ < 4) {
          let comp = null;
          try { comp = node.__vueParentComponent || null; } catch {}
          let compHops = 0;
          while (comp && typeof comp === "object" && compHops++ < 4) {
            try {
              const file = comp.type && typeof comp.type.__file === "string" ? comp.type.__file.trim() : "";
              if (file && !SOURCE_INTERNAL_RE.test(file)) return file.slice(0, 512);
            } catch {}
            try { comp = comp.parent || null; } catch { comp = null; }
          }
          node = node.parentElement;
        }
      } catch {}
    } catch {}
    return null;
  }

  function targetMeta(el) {
    return {
      selector: buildSelector(el),
      role: el.getAttribute("role") || el.getAttribute("data-role") || el.tagName.toLowerCase(),
      textPreview: (el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 40) || null,
      sourceHint: extractSourceHint(el),
      classes: Array.from(el.classList || []),
    };
  }

  function effectiveBackground(el, ignoreTextClipped = false, area = null) {
    const layers = [];
    let opaqueSource = null;
    const root = document.documentElement;
    const rootStyle = area && getComputedStyle(root);
    const canvasSource = rootStyle && rootStyle.backgroundImage === "none" &&
      parseRgba(rootStyle.backgroundColor)?.a === 0 && document.body ? document.body : root;
    let cur = el;
    let hops = 0;
    while (cur && cur.nodeType === 1 && hops++ < 64) {
      const st = getComputedStyle(cur);
      const paint = ignoreTextClipped ? backgroundLayerInfo(st) : null;
      const coverage = clip => !area || cur === canvasSource ? "full" : backgroundBoxCoverage(cur, st, clip, area);
      if (area && st.boxShadow.includes("inset")) {
        const insets = insetBackdropColors(cur, st, area);
        if (!insets) return { complex: true, color: null };
        layers.push(...insets);
        if (insets.at(-1)?.a >= 0.999) break;
      }
      const hasImage = paint ? paint.imageClips.some(clip => coverage(clip) !== "none") :
        st.backgroundImage && st.backgroundImage !== "none";
      if (hasImage || hasBackdropFilter(st)) {
        return { complex: true, color: null };
      }
      const bg = paint?.colorClip === "text" ? null : parseRgba(st.backgroundColor);
      if (area && cur !== canvasSource && hasPaintedBorder(st) &&
          coverage("border-box") !== "none" && coverage("padding-box") !== "full") {
        return { complex: true, color: null };
      }
      if (bg && bg.a > 0) {
        const covered = coverage(paint?.colorClip || "border-box");
        if (covered === "partial") return { complex: true, color: null };
        if (covered === "full") {
          layers.push(bg);
          if (bg.a >= 0.999) { opaqueSource = cur; break; }
        }
      }
      let next = cur.assignedSlot || cur.parentElement;
      if (!next && typeof cur.getRootNode === "function") {
        const root = cur.getRootNode();
        if (root && root.host && root.host !== cur) next = root.host;
      }
      cur = next;
    }
    let acc = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = layers.length - 1; i >= 0; i--) {
      acc = composite(layers[i], acc);
    }
    return { complex: false, color: acc, opaqueSource };
  }

  function directTextNodes(el) {
    return Array.from(el.childNodes).filter(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
  }

  function clipBounds(el, includeSelf, stopAtRoot = null) {
    const st = getComputedStyle(el);
    let clipLeft = -Infinity;
    let clipTop = -Infinity;
    let clipRight = Infinity;
    let clipBottom = Infinity;
    const applyClip = (box, clipX, clipY) => {
      if (clipX) {
        clipLeft = Math.max(clipLeft, box.left);
        clipRight = Math.min(clipRight, box.right);
      }
      if (clipY) {
        clipTop = Math.max(clipTop, box.top);
        clipBottom = Math.min(clipBottom, box.bottom);
      }
    };
    const clipsEligible = (style) => style.display !== "contents" && style.display !== "inline";
    if (includeSelf && clipsEligible(st)) {
      const selfClipX = st.overflowX !== "visible";
      const selfClipY = st.overflowY !== "visible" || (st.webkitLineClamp && st.webkitLineClamp !== "none");
      if (selfClipX || selfClipY) {
        applyClip(el.getBoundingClientRect(), selfClipX, selfClipY);
      }
    }
    const initialOutOfFlow = st.position === "absolute" || st.position === "fixed";
    let inFixed = st.position === "fixed";
    let inAbs = st.position === "absolute";
    let anc = el === stopAtRoot ? null : composedParentOf(el);
    while (anc && anc !== document.body && anc !== document.documentElement) {
      if (clipLeft >= clipRight || clipTop >= clipBottom) break;
      const ast = getComputedStyle(anc);
      const isFixedCB =
        (ast.transform && ast.transform !== "none") ||
        (ast.filter && ast.filter !== "none") ||
        (ast.perspective && ast.perspective !== "none") ||
        hasBackdropFilter(ast) ||
        (ast.contain && /\\b(?:paint|layout|strict|content)\\b/.test(ast.contain));
      const isAbsCB = ast.position !== "static" || isFixedCB;
      if ((!inFixed && (!inAbs || isAbsCB)) || (inFixed && isFixedCB)) {
        if (clipsEligible(ast)) {
          const ancLineClamp = Boolean(ast.webkitLineClamp && ast.webkitLineClamp !== "none");
          const inheritContainerClip = !clipsEligible(st) || !initialOutOfFlow;
          const ancClipX = ast.overflowX === "auto" || ast.overflowX === "scroll" || (inheritContainerClip && ast.overflowX !== "visible");
          const ancClipY = ast.overflowY === "auto" || ast.overflowY === "scroll" || ancLineClamp || (inheritContainerClip && ast.overflowY !== "visible");
          if (ancClipX || ancClipY) {
            applyClip(anc.getBoundingClientRect(), ancClipX, ancClipY);
          }
        }
        inFixed = ast.position === "fixed";
        inAbs = ast.position === "absolute";
      }
      if (anc === stopAtRoot) break;
      anc = composedParentOf(anc);
    }
    return { clipLeft, clipTop, clipRight, clipBottom };
  }

  function getDirectTextRects(el, stopAtRoot = null) {
    const textNodes = directTextNodes(el);
    if (textNodes.length === 0) return [];
    const rects = [];
    const { clipLeft, clipTop, clipRight, clipBottom } = clipBounds(el, true, stopAtRoot);
    if (clipLeft >= clipRight || clipTop >= clipBottom) return [];
    for (const node of textNodes) {
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) {
        const left = Math.max(r.left, clipLeft);
        const top = Math.max(r.top, clipTop);
        const right = Math.min(r.right, clipRight);
        const bottom = Math.min(r.bottom, clipBottom);
        const width = right - left;
        const height = bottom - top;
        if (width > 1 && height > 1) {
          rects.push({ left, top, right, bottom, width, height });
        }
      }
    }
    return rects;
  }

  function isDisabledForContrast(el) {
    if (hasComposedAncestor(el, '[aria-disabled="true"], :disabled, [role="button"][disabled]:not([href]), a[disabled]:not([href])')) return true;
    const label = el.closest("label");
    if (!label) return false;
    for (let cur = el; cur && cur !== label; cur = cur.parentElement) {
      if (cur.matches('a[href], button, input, select, textarea, summary, [role="button"], [role="link"], [role="switch"], [role="checkbox"], [role="radio"], [role="menuitem"], [role="tab"], [tabindex]:not([tabindex="-1"])')) return false;
    }
    const control = label.control;
    return Boolean(control && control !== el && hasComposedAncestor(control, ':disabled, [inert], [aria-disabled="true"]'));
  }

  function inlineTextNodes(el) {
    const nodes = directTextNodes(el);
    for (const child of el.children) {
      const style = getComputedStyle(child);
      if ((style.display === "inline" || style.display === "contents") &&
          style.position !== "absolute" && style.position !== "fixed" &&
          style.overflowX === "visible" && style.overflowY === "visible" && isComposedVisible(child)) {
        nodes.push(...inlineTextNodes(child));
      }
    }
    return nodes;
  }

  // scrollWidth and scrollHeight also include oversized descendants such as carousel tracks.
  function directTextOverflows(el, rect, checkX, checkY, yTol, stopAtRoot = null) {
    const scaleX = el.offsetWidth ? rect.width / el.offsetWidth : 1;
    const scaleY = el.offsetHeight ? rect.height / el.offsetHeight : 1;
    const left = rect.left + el.clientLeft * scaleX;
    const top = rect.top + el.clientTop * scaleY;
    const right = left + el.clientWidth * scaleX;
    const bottom = top + el.clientHeight * scaleY;
    const range = document.createRange();
    const bounds = clipBounds(el, false, stopAtRoot);
    if (rect.right <= bounds.clipLeft || rect.left >= bounds.clipRight ||
        rect.bottom <= bounds.clipTop || rect.top >= bounds.clipBottom) return false;
    const rects = inlineTextNodes(el).map(node => {
      range.selectNodeContents(node);
      return range.getBoundingClientRect();
    });
    return rects.some(r => Math.min(r.right, right) - Math.max(r.left, left) > 1 &&
      Math.min(r.bottom, bottom) - Math.max(r.top, top) > 1) &&
      rects.some(r => (checkX && (r.right > right + 2 * scaleX || r.left < left - 2 * scaleX)) ||
        (checkY && (r.bottom > bottom + yTol * scaleY || r.top < top - yTol * scaleY)));
  }

  function rectIntersectionArea(a, b) {
    const x = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
    const y = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    return x * y;
  }

  function layerBucket(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const st = getComputedStyle(cur);
      if (
        cur.matches?.('dialog[open], [popover]:popover-open, [role="dialog"], [data-slot="panel"], [data-slot="positioner"]') ||
        st.position === "fixed" ||
        st.position === "sticky" ||
        (st.zIndex !== "auto" && Number(st.zIndex) > 0)
      ) {
        return buildSelector(cur);
      }
      cur = cur.parentElement;
    }
    return "base";
  }

  function rgbDiff(a, b) {
    return Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b);
  }

  function isDistinctCardBox(el) {
    if (!el || !(el instanceof Element)) return false;
    const tag = el.tagName;
    if (
      tag === "HTML" ||
      tag === "BODY" ||
      tag === "MAIN" ||
      tag === "HEADER" ||
      tag === "NAV" ||
      tag === "FOOTER" ||
      tag === "BUTTON" ||
      tag === "INPUT" ||
      tag === "SELECT" ||
      tag === "TEXTAREA" ||
      tag === "SPAN" ||
      tag === "LABEL" ||
      tag === "CODE"
    ) {
      return false;
    }
    if (!isVisible(el)) return false;
    const st = getComputedStyle(el);
    if (tag === "A" && parseFloat(st.paddingTop) < 8) return false;
    const hasPadding = parseFloat(st.paddingTop) >= 8 || parseFloat(st.paddingLeft) >= 8;
    if (!hasPadding) return false;
    const hasBorder = parseFloat(st.borderTopWidth) >= 1 && st.borderTopStyle !== "none";
    if (hasBorder) return true;
    const bg = parseRgba(st.backgroundColor);
    if (bg && bg.a > 0.9 && el.parentElement) {
      const pBg = effectiveBackground(el.parentElement);
      if (!pBg.complex && pBg.color && rgbDiff(bg, pBg.color) > 15) return true;
    }
    return false;
  }

  function readLoadState(seal = false) {
    const busy = Boolean(document.querySelector('[aria-busy="true"]'));
    const startup = window.__kikuStartupWork?.(seal, busy) || { nextStartupTimerMs: null, nextRecurringTimerMs: null, pendingStartupGet: false, pendingTimerGet: false };
    return { ...startup, completed: window.__kikuCompletedTasks || 0, gets: Array.from(window.__kikuPendingGets || []), busy };
  }

  function hasNewLoad(baseline) {
    const existing = new Map(baseline.gets);
    const current = readLoadState();
    return (current.busy && !baseline.busy) || current.gets.some(([url, count]) => count > (existing.get(url) || 0));
  }

  async function waitForNewLoad(baseline, maxMs) {
    const deadline = performance.now() + maxMs;
    while (performance.now() < deadline && hasNewLoad(baseline)) {
      await new Promise(resolve => setTimeout(resolve, Math.min(20, deadline - performance.now())));
    }
  }

  async function waitUntilSettled(maxMs) {
    const limit = maxMs || 600;
    const startTs = performance.now();
    const isSettledNow = () => {
      const pending = window.__kikuPendingGets?.size || 0;
      const busy = Boolean(document.querySelector('[aria-busy="true"]'));
      const lastMut = window.__kikuLastMutationTs || 0;
      const quietMs = lastMut === 0 ? 1000 : performance.now() - lastMut;
      return pending <= 0 && !busy && quietMs >= 80;
    };
    if (isSettledNow()) return { settled: true, waitedMs: 0 };
    while (performance.now() - startTs < limit) {
      await new Promise((r) => setTimeout(r, 20));
      if (isSettledNow()) {
        return { settled: true, waitedMs: Math.round(performance.now() - startTs) };
      }
    }
    return { settled: false, waitedMs: Math.round(performance.now() - startTs) };
  }

  const complexMaskElements = new Map();
  let complexMaskSaved = [];

  function deepElementFromPoint(x, y) {
    let curRoot = document;
    let hit = null;
    let hops = 0;
    while (curRoot && typeof curRoot.elementFromPoint === "function" && hops++ < 16) {
      const next = curRoot.elementFromPoint(x, y);
      if (!next || next === hit) break;
      hit = next;
      curRoot = next.shadowRoot || null;
    }
    return hit;
  }

  function hasTextPaintEffects(st) {
    return Boolean(st.textShadow && st.textShadow !== "none") || parseFloat(st.webkitTextStrokeWidth || "0") > 0;
  }

  function textDecorationBands(st) {
    if (st.display === "contents" || st.textDecorationLine === "none" ||
        parseRgba(st.textDecorationColor)?.a === 0) return [];
    const fontSize = parseFloat(st.fontSize);
    const length = value => parseFloat(value) * (value.endsWith("%") ? fontSize / 100 : 1);
    const thickness = length(st.textDecorationThickness);
    const offset = st.textUnderlineOffset === "auto" ? 0 : length(st.textUnderlineOffset);
    const spread = st.textDecorationStyle === "double" || st.textDecorationStyle === "wavy" ? 3 : 1;
    if (!(thickness > 0)) return [];
    return st.textDecorationLine.split(/\\s+/)
      .filter(line => ["underline", "overline", "line-through"].includes(line))
      .map(line => ({ line, thickness, offset, fontSize, spread }));
  }

  function receivesAncestorDecoration(st) {
    return !["absolute", "fixed"].includes(st.position) && st.cssFloat === "none" &&
      !["inline-block", "inline-flex", "inline-grid", "inline-table"].includes(st.display);
  }

  function appliedTextDecorations(el, cache, st) {
    if (cache.has(el)) return cache.get(el);
    st ||= getComputedStyle(el);
    const parent = composedParentOf(el);
    const inherited = parent && receivesAncestorDecoration(st) ? appliedTextDecorations(parent, cache) : [];
    const own = textDecorationBands(st);
    const decorations = own.length && inherited.length ? [...own, ...inherited] : own.length ? own : inherited;
    cache.set(el, decorations);
    return decorations;
  }

  function substantialTextDecoration(band, fontSize) {
    return band.thickness * band.spread >= fontSize / 2;
  }

  function textDecorationBounds(band, box, horizontal, scale, runFontSize) {
    // Text decorations follow the advance. Their block-axis placement depends on native font metrics.
    const { line, thickness, offset, fontSize, spread } = band;
    const height = thickness * spread * scale;
    const em = Math.max(runFontSize, fontSize) * scale;
    if (!horizontal) {
      const reach = height + em + (line === "underline" ? Math.abs(offset * scale) : 0);
      return { ...box, left: box.left - (reach || Infinity), right: box.right + (reach || Infinity) };
    }
    let top;
    let bottom;
    if (line === "underline") {
      const origin = box.bottom + offset * scale;
      top = Number.isFinite(origin) ? origin - em / 2 : -Infinity;
      bottom = Number.isFinite(origin) ? origin + height + em / 2 : Infinity;
    } else if (line === "overline") {
      top = box.top - height - em / 4;
      bottom = box.top + em / 4;
    } else {
      const middle = (box.top + box.bottom) / 2;
      const half = height / 2 + em / 4;
      top = middle - half;
      bottom = middle + half;
    }
    return { left: box.left, right: box.right, top, bottom };
  }

  function visibleTextStrokeWidth(st) {
    const width = parseFloat(st.webkitTextStrokeWidth || "0");
    const color = parseRgba(st.webkitTextStrokeColor || st.color);
    return width > 0 && (!color || color.a > 0) ? width : 0;
  }

  function visibleTextShadows(st) {
    return parseBoxShadowLayers(st.textShadow, st.color)?.filter(layer => layer.color.a > 0) ?? null;
  }

  function hasComplexTextEffect(el, st) {
    if (hasTextPaintEffects(st)) return true;
    const bgClip = (st.backgroundClip || st.webkitBackgroundClip || "").toLowerCase();
    if (bgClip.includes("text")) return true;
    let cur = el;
    let hops = 0;
    while (cur && cur.nodeType === 1 && hops++ < 64) {
      const cst = cur === el ? st : getComputedStyle(cur);
      if (cst.mixBlendMode && cst.mixBlendMode !== "normal") return true;
      if (cst.filter && cst.filter !== "none") return true;
      if (parseFloat(cst.opacity) < 0.99) return true;
      cur = composedParentOf(cur);
    }
    return false;
  }

  function clipRectToVisibleViewport(el, r, { includeSelf = false, pageHeight = window.innerHeight, clipPaddingBox = false, minimumSize = 4 } = {}) {
    let left = Math.max(0, r.left);
    let top = Math.max(0, r.top);
    let right = Math.min(window.innerWidth, r.right);
    let bottom = Math.min(pageHeight, r.bottom);
    let cur = includeSelf ? el : composedParentOf(el);
    let hops = 0;
    while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement && hops++ < 64) {
      const cst = getComputedStyle(cur);
      const paintContained = clipPaddingBox && /\\b(?:paint|strict|content)\\b/.test(cst.contain);
      const clipsX = paintContained || cst.overflowX !== "visible";
      const clipsY = paintContained || cst.overflowY !== "visible";
      if ((includeSelf || clipPaddingBox) && (cst.display === "contents" || cst.display === "inline")) {
        cur = composedParentOf(cur);
        continue;
      }
      if (clipsX || clipsY) {
        const cr = cur.getBoundingClientRect();
        const scaleX = clipPaddingBox && cur.offsetWidth ? cr.width / cur.offsetWidth : 1;
        const scaleY = clipPaddingBox && cur.offsetHeight ? cr.height / cur.offsetHeight : 1;
        const clipLeft = clipPaddingBox ? cr.left + cur.clientLeft * scaleX : cr.left;
        const clipTop = clipPaddingBox ? cr.top + cur.clientTop * scaleY : cr.top;
        const clipRight = clipPaddingBox ? clipLeft + cur.clientWidth * scaleX : cr.right;
        const clipBottom = clipPaddingBox ? clipTop + cur.clientHeight * scaleY : cr.bottom;
        if (clipsX) {
          left = Math.max(left, clipLeft);
          right = Math.min(right, clipRight);
        }
        if (clipsY) {
          top = Math.max(top, clipTop);
          bottom = Math.min(bottom, clipBottom);
        }
      }
      cur = composedParentOf(cur);
    }
    const width = right - left;
    const height = bottom - top;
    if (width < minimumSize || height < minimumSize) return null;
    return { x: left, y: top, width, height };
  }

  function isRectUnobstructed(el, st, box) {
    const pts = [
      [box.x + box.width / 2, box.y + box.height / 2],
      [box.x + Math.min(4, box.width / 4), box.y + box.height / 2],
      [box.x + box.width - Math.min(4, box.width / 4), box.y + box.height / 2],
    ];
    for (const [px, py] of pts) {
      const hit = deepElementFromPoint(px, py);
      if (!hit) return false;
      const ok = hit === el || composedContains(el, hit) || (st.pointerEvents === "none" && composedContains(hit, el));
      if (!ok) return false;
    }
    return true;
  }


  function backgroundCoverClip(style) {
    const { colorClip, imageClips } = backgroundLayerInfo(style);
    const opaqueClip = parseRgba(style.backgroundColor)?.a >= 0.999 ? colorClip : null;
    return backgroundBoxes.find(box => box === opaqueClip || imageClips.includes(box));
  }

  function hasGeneratedBox(pseudo) {
    return Boolean(pseudo.content && !["none", "normal"].includes(pseudo.content) &&
      !["none", "contents"].includes(pseudo.display));
  }

  function hasGeneratedImage(pseudo) {
    const content = pseudo.content.replace(/"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'/g, "");
    return /(?:^|\\s)(?:-(?:moz|webkit)-)?(?:url|image|image-set|cross-fade|element|paint|(?:repeating-)?(?:linear|radial|conic)-gradient)\\(/i.test(content);
  }

  function hasGeneratedTextEffects(pseudo, source) {
    if (!source || !hasTextPaintEffects(pseudo)) return false;
    const shadows = visibleTextShadows(pseudo);
    return visibleTextStrokeWidth(pseudo) > 0 || !shadows || shadows.length > 0;
  }

  function clippedGeneratedTextBounds(pseudo, box) {
    // Ink such as strokes and text shadows can extend beyond the pseudo-element's hit box.
    const clips = value => value === "hidden" || value === "clip";
    return box && clips(pseudo.overflowX) && clips(pseudo.overflowY) ? box.rect : null;
  }

  function generatedTextSource(pseudo) {
    const content = pseudo.content.trim();
    if (!/^(?:["']|counters?\\(|(?:open|close)-quote\\b)/i.test(content)) return null;
    // CSSOM supplies a CSS string, not JSON. Do not read the speech alternative after the slash as paint.
    const literal = content.match(/^"((?:\\\\.|[^"\\\\])*)"(?:\\s*\\/.*)?$|^'((?:\\\\.|[^'\\\\])*)'(?:\\s*\\/.*)?$/);
    if (!literal) return { text: null };
    const text = (literal[1] ?? literal[2]).replace(/\\\\(?:([a-f\\d]{1,6})\\s?|(.)?)/gi, (_, hex, escaped) => {
      if (!hex) return escaped ?? "";
      const code = parseInt(hex, 16);
      return String.fromCodePoint(code && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? code : 0xfffd);
    });
    return text.trim() ? { text } : null;
  }

  function hasCssTransform(style) {
    return [style.transform, style.translate, style.rotate, style.scale].some(value => value && value !== "none");
  }

  function textMayLeaveFlow(pseudo) {
    const moves = value => value !== "auto" && parseFloat(value) !== 0;
    return hasCssTransform(pseudo) || ["absolute", "fixed", "sticky"].includes(pseudo.position) ||
      (pseudo.position === "relative" && [pseudo.top, pseudo.right, pseudo.bottom, pseudo.left].some(moves)) ||
      [pseudo.marginTop, pseudo.marginRight, pseudo.marginBottom, pseudo.marginLeft].some(value => parseFloat(value) < 0);
  }

  function clippedFlowTextColumn(el, style, pseudo) {
    // In an independent block flow, the horizontal position of a clipped block can be known
    // even if preceding content makes its vertical position unknown.
    if (style.display !== "flow-root" || style.writingMode !== "horizontal-tb" || style.direction !== "ltr" ||
        pseudo.display !== "block" || pseudo.cssFloat !== "none" ||
        !["relative", "static"].includes(pseudo.position) || !el.offsetWidth || hasCssTransform(pseudo) ||
        pseudo.overflowX !== "hidden") return null;
    for (let cur = el; cur; cur = composedParentOf(cur)) {
      if (hasCssTransform(cur === el ? style : getComputedStyle(cur))) return null;
    }
    const px = value => value.endsWith("px") ? parseFloat(value) : NaN;
    let offset = 0;
    if (pseudo.position === "relative") {
      offset = pseudo.left !== "auto" ? px(pseudo.left) : pseudo.right !== "auto" ? -px(pseudo.right) : 0;
    }
    const [, rightInset, , leftInset] = backgroundInsets(pseudo, "content-box");
    const width = px(pseudo.width) + (pseudo.boxSizing === "border-box" ? 0 : rightInset + leftInset);
    const start = el.clientLeft - el.scrollLeft + px(style.paddingLeft) + px(pseudo.marginLeft) + offset;
    if (!Number.isFinite(start) || !Number.isFinite(width)) return null;
    const rect = el.getBoundingClientRect();
    const scale = rect.width / el.offsetWidth;
    const left = rect.left + start * scale;
    return { left, right: left + width * scale, top: -Infinity, bottom: Infinity };
  }

  let generatedTextMetrics = null;
  function generatedTextPaintLayers(el, style, pseudo, box, source) {
    if (!source) return [];
    const clipped = clippedGeneratedTextBounds(pseudo, box) || (!box && clippedFlowTextColumn(el, style, pseudo)) || null;
    const uncertain = [{ color: null, bounds: clipped }];
    if (hasGeneratedTextEffects(pseudo, source)) return uncertain;
    const fontSize = parseFloat(pseudo.fontSize);
    const ink = parseRgba(pseudo.webkitTextFillColor || pseudo.color)?.a !== 0 ||
      Boolean(textClippedBackgroundPaint(pseudo)) ||
      (!["absolute", "fixed"].includes(pseudo.position) && Boolean(textClippedBackgroundFor(el, style)));
    const decorations = textDecorationBands(pseudo).filter(band => substantialTextDecoration(band, fontSize));
    if (!ink && !decorations.length) return [];
    // Keep displaced ink as uncertain, without treating ordinary stationary labels as full-box overlays.
    if (!box && !decorations.length && !textMayLeaveFlow(pseudo)) return [];
    const text = source.text;
    if (!box || !text || pseudo.writingMode !== "horizontal-tb" || pseudo.direction !== "ltr" ||
        pseudo.textTransform !== "none" || parseFloat(pseudo.textIndent) !== 0 || pseudo.textAlignLast !== "auto" ||
        (pseudo.fontVariantCaps && pseudo.fontVariantCaps !== "normal") ||
        (pseudo.fontStretch && !["normal", "100%"].includes(pseudo.fontStretch)) ||
        !["normal", "nowrap"].includes(pseudo.whiteSpace) ||
        !["left", "right", "start", "end", "center", "justify"].includes(pseudo.textAlign) ||
        ["flex", "grid", "table"].some(layout => pseudo.display.includes(layout))) return uncertain;
    generatedTextMetrics ||= document.createElement("canvas").getContext("2d");
    if (!generatedTextMetrics) return uncertain;
    const ctx = generatedTextMetrics;
    ctx.font = "10px sans-serif";
    ctx.font = [pseudo.fontStyle, pseudo.fontWeight, pseudo.fontSize, pseudo.fontFamily].join(" ");
    ctx.direction = "ltr";
    if ("letterSpacing" in ctx) ctx.letterSpacing = pseudo.letterSpacing === "normal" ? "0px" : pseudo.letterSpacing;
    else if (parseFloat(pseudo.letterSpacing)) return uncertain;
    if ("wordSpacing" in ctx) ctx.wordSpacing = pseudo.wordSpacing === "normal" ? "0px" : pseudo.wordSpacing;
    else if (parseFloat(pseudo.wordSpacing)) return uncertain;
    const m = ctx.measureText(text.trim().replace(/\\s+/g, " "));
    const { rect, scaleX, scaleY } = box;
    const content = insetRect(rect, backgroundInsets(pseudo, "content-box")
      .map((inset, index) => inset * (index % 2 ? scaleX : scaleY)));
    const height = m.fontBoundingBoxAscent + m.fontBoundingBoxDescent;
    const lineHeight = pseudo.lineHeight === "normal" ? height : parseFloat(pseudo.lineHeight);
    const advance = m.width * scaleX;
    if (![height, lineHeight, advance].every(Number.isFinite) ||
        (advance > content.right - content.left + 1 && pseudo.whiteSpace !== "nowrap" && /\\s/.test(text.trim()))) return uncertain;
    const start = pseudo.textAlign === "right" || pseudo.textAlign === "end" ? content.right - advance :
      pseudo.textAlign === "center" ? (content.left + content.right - advance) / 2 : content.left;
    const baseline = content.top + ((lineHeight - height) / 2 + m.fontBoundingBoxAscent) * scaleY;
    // Metrics bound possible ink, not individual pixels. Allow font fallback/raster rounding at the edge.
    const pad = Math.max(1, fontSize / 16);
    const glyph = {
      left: start - (m.actualBoundingBoxLeft + pad) * scaleX,
      right: start + (m.actualBoundingBoxRight + pad) * scaleX,
      top: baseline - (m.actualBoundingBoxAscent + pad) * scaleY,
      bottom: baseline + (m.actualBoundingBoxDescent + pad) * scaleY,
    };
    const run = {
      left: start, right: start + advance,
      top: baseline - m.fontBoundingBoxAscent * scaleY, bottom: baseline + m.fontBoundingBoxDescent * scaleY,
    };
    return [
      ...(ink ? [glyph] : []), ...decorations.map(band => textDecorationBounds(band, run, true, scaleY, fontSize)),
    ].flatMap(area => {
      const bounds = clipped ? {
        left: Math.max(area.left, clipped.left), right: Math.min(area.right, clipped.right),
        top: Math.max(area.top, clipped.top), bottom: Math.min(area.bottom, clipped.bottom),
      } : area;
      return bounds.right > bounds.left && bounds.bottom > bounds.top ? [{ color: null, bounds }] : [];
    });
  }

  function pseudoPaintStyle(el, name) {
    const pseudo = getComputedStyle(el, name);
    if (!hasGeneratedBox(pseudo) || pseudo.visibility !== "visible" || Number(pseudo.opacity) <= 0) return null;
    return pseudo;
  }

  function pseudoPaintBox(el, style, pseudo, name) {
    if (!(el instanceof HTMLElement) || ["inline", "contents"].includes(style.display) ||
        !el.offsetWidth || !el.offsetHeight) return null;
    if (hasCssTransform(pseudo)) return null;
    for (let cur = el; cur; cur = composedParentOf(cur)) {
      if (hasCssTransform(cur === el ? style : getComputedStyle(cur))) return null;
    }
    const px = value => value.endsWith("px") ? parseFloat(value) : NaN;
    const [width, height, marginTop, marginLeft] = [pseudo.width, pseudo.height, pseudo.marginTop, pseudo.marginLeft].map(px);
    let top;
    let left;
    if (pseudo.position === "absolute" && style.position !== "static") {
      top = px(pseudo.top);
      left = px(pseudo.left);
    } else if (["relative", "static"].includes(pseudo.position)) {
      // Only a lone block in ordinary flow has a position independent of other content.
      if (!["block", "flow-root"].includes(style.display) || pseudo.display !== "block" ||
          style.writingMode !== "horizontal-tb" || style.direction !== "ltr" || pseudo.cssFloat !== "none" || pseudo.clear !== "none" ||
          Array.from(el.childNodes).some(node => node.nodeType === Node.ELEMENT_NODE ||
            (node.nodeType === Node.TEXT_NODE && node.nodeValue.trim())) ||
          hasGeneratedBox(getComputedStyle(el, name === "::before" ? "::after" : "::before"))) return null;
      const padTop = px(style.paddingTop);
      if (marginTop && el.clientTop + padTop <= 0) return null;
      const offset = (start, end) => start === "auto" ? (end === "auto" ? 0 : -px(end)) : px(start);
      top = padTop + (pseudo.position === "relative" ? offset(pseudo.top, pseudo.bottom) : 0);
      left = px(style.paddingLeft) + (pseudo.position === "relative" ? offset(pseudo.left, pseudo.right) : 0);
    } else return null;
    if (![top, left, width, height, marginTop, marginLeft].every(Number.isFinite)) return null;
    const [pt, pr, pb, pl] = pseudo.boxSizing === "border-box" ? [0, 0, 0, 0] : backgroundInsets(pseudo, "content-box");
    const bounds = el.getBoundingClientRect();
    const scaleX = bounds.width / el.offsetWidth;
    const scaleY = bounds.height / el.offsetHeight;
    const l = bounds.left + (el.clientLeft - el.scrollLeft + left + marginLeft) * scaleX;
    const t = bounds.top + (el.clientTop - el.scrollTop + top + marginTop) * scaleY;
    const w = (width + pl + pr) * scaleX;
    const h = (height + pt + pb) * scaleY;
    return { rect: { left: l, top: t, right: l + w, bottom: t + h, width: w, height: h }, scaleX, scaleY };
  }

  function pseudoMayCoverPoint(el, style, name, x, y) {
    return pseudoCoverOpacity(el, style, name, x, y) >= 0.999;
  }

  function pseudoCoverOpacity(el, style, name, x, y) {
    return pseudoCoverSampler(el, style, name)?.(x, y)?.alpha ?? 0;
  }

  function pseudoCoverSampler(el, style, name) {
    const pseudo = pseudoPaintStyle(el, name);
    if (!pseudo) return null;
    const { colorClip, imageClips } = backgroundLayerInfo(pseudo);
    const unresolvedClips = hasBackdropFilter(pseudo) ? ["border-box"] : imageClips;
    const generatedImage = hasGeneratedImage(pseudo);
    const textSource = generatedTextSource(pseudo);
    const fill = backgroundBoxes.includes(colorClip) && parseRgba(pseudo.backgroundColor);
    const border = hasPaintedBorder(pseudo);
    const shadows = parseBoxShadowLayers(pseudo.boxShadow, pseudo.color)?.filter(layer => layer.color.a > 0);
    const insets = shadows?.filter(layer => layer.inset);
    const outsets = shadows?.filter(layer => !layer.inset);
    const hasInset = !insets || insets.length > 0;
    const outline = outlinePaintLayer(pseudo);
    if (!border && !hasInset && !outsets?.length && !outline && !generatedImage && !textSource &&
        !unresolvedClips.length && !(fill?.a > 0)) return null;
    const box = pseudoPaintBox(el, style, pseudo, name);
    const textPaint = generatedTextPaintLayers(el, style, pseudo, box, textSource);
    const outsetPaint = !outsets ? [{ color: null, bounds: null }] :
      outsets.length ? pseudoShadowBackdropLayers(pseudo, box, outsets) : [];
    const opacity = Number(pseudo.opacity);
    const knownPaint = box && !hasUnresolvedCompositing(pseudo) && pseudo.clipPath === "none" && pseudo.clip === "auto";
    return (x, y) => {
      const contains = clip => {
        if (!box) return true;
        const { rect, scaleX, scaleY } = box;
        const clipInsets = backgroundInsets(pseudo, clip).map((inset, index) => inset * (index % 2 ? scaleX : scaleY));
        return pointInBackgroundClip(rect, pseudo, clipInsets, scaleX, scaleY, x, y);
      };
      const borderMayCover = border && (!box || (contains("border-box") && !contains("padding-box")));
      const insetMayCover = hasInset && contains("padding-box") && (!box || !insets ||
        insetGeometryMayCoverPoint(insetShadowsForBox(pseudo, box.rect, box.scaleX, box.scaleY, insets), x, y));
      const bounds = outline && box && outsetLayerBounds(outline, box.rect, box.scaleX, box.scaleY);
      const outlineMayCover = outline && (!box || (bounds &&
        x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom &&
        (!outline.knockout || !contains("border-box"))));
      const imageMayCover = generatedImage && (!box ||
        (x >= box.rect.left && x < box.rect.right && y >= box.rect.top && y < box.rect.bottom));
      const textMayCover = textPaint.some(({ bounds }) =>
        !bounds || (x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom));
      if (borderMayCover || insetMayCover || outlineMayCover || imageMayCover || textMayCover || unresolvedClips.some(contains)) {
        return { color: null, alpha: opacity };
      }
      if (fill?.a > 0 && contains(colorClip)) return { color: knownPaint ? fill : null, alpha: fill.a * opacity };
      if (!outsetPaint.length) return null;
      const point = { left: x - 0.01, top: y - 0.01, right: x + 0.01, bottom: y + 0.01 };
      const coveringShadows = outsetPaint.filter(layer => intersectsPseudoBackdrop(layer, point));
      if (coveringShadows.length) {
        const color = knownPaint && coveringShadows.length === 1 ? coveringShadows[0].color : null;
        return { color, alpha: (color?.a ?? 1) * opacity };
      }
      return null;
    };
  }

  function paintMayCoverSample(hit, owner, x, y) {
    let covered = false;
    for (let current = hit; current; current = composedParentOf(current)) {
      const style = getComputedStyle(current);
      if (pseudoMayCoverPoint(current, style, "::before", x, y) || pseudoMayCoverPoint(current, style, "::after", x, y)) {
        covered = true;
      }
      if (current === owner) return covered;
      if (nonBackgroundPaintMayCoverPoint(current, style, x, y) && effectiveComposedOpacity(current) > 0) return true;
      const coverClip = backgroundCoverClip(style) || (isIntrinsicPainter(current) ? "border-box" : null);
      if (style.visibility === "visible" && coverClip && backgroundContainsPoint(current, style, coverClip, x, y)) {
        covered = true;
      }
      if (Number(style.opacity) < 0.999) covered = false;
    }
    return covered;
  }

  let clickThroughCovers = [];
  let backdropLayers = [];
  let glyphPaintLayers = [];
  let pseudoBackdropCache = new WeakMap();

  function pseudoBackdropLayers(el, hostStyle) {
    const cached = pseudoBackdropCache.get(el);
    if (cached) return cached;
    const layers = [];
    for (const name of ["::before", "::after"]) {
      const pseudo = pseudoPaintStyle(el, name);
      if (!pseudo) continue;
      const firstLayer = layers.length;
      const { colorClip, imageClips } = backgroundLayerInfo(pseudo);
      const fill = colorClip !== "text" && parseRgba(pseudo.backgroundColor);
      const sources = imageClips.map(clip => ({ clip, color: null }));
      const textSource = generatedTextSource(pseudo);
      if (hasBackdropFilter(pseudo) || hasGeneratedImage(pseudo)) sources.push({ clip: "border-box", color: null });
      if (fill?.a > 0) sources.push({ clip: colorClip, color: hasUnresolvedCompositing(pseudo) ? null : fill });
      const border = hasPaintedBorder(pseudo);
      const shadows = parseBoxShadowLayers(pseudo.boxShadow, pseudo.color)?.filter(layer => layer.color.a > 0);
      const outline = outlinePaintLayer(pseudo);
      if (outline) shadows?.push(outline);
      if (!sources.length && !border && !textSource && shadows?.length === 0) continue;
      const style = hostStyle || getComputedStyle(el);
      const box = pseudoPaintBox(el, style, pseudo, name);
      layers.push(...generatedTextPaintLayers(el, style, pseudo, box, textSource));
      for (const { clip, color } of sources) {
        const bounds = box && insetRect(box.rect,
          backgroundInsets(pseudo, backgroundBoxes.includes(clip) ? clip : "border-box")
            .map((inset, index) => inset * (index % 2 ? box.scaleX : box.scaleY)),
        );
        if (!bounds || (bounds.right > bounds.left && bounds.bottom > bounds.top)) layers.push({ color, bounds });
      }
      if (border) {
        const colors = ["Top", "Right", "Bottom", "Left"].flatMap(side => {
          const color = parseRgba(pseudo["border" + side + "Color"]);
          return parseFloat(pseudo["border" + side + "Width"]) > 0 && color?.a > 0 ? [color] : [];
        });
        const borderImage = pseudo.borderImageSource !== "none";
        const uniformColor = !borderImage && colors.length && colors.every(color => rgbDiff(color, colors[0]) === 0) ? colors[0] : null;
        let clear = null;
        if (box && !borderImage && (!pseudo.cornerShape || pseudo.cornerShape.split(" ").every(
          shape => shape === "round" || shape === "superellipse(1)",
        ))) {
          const insets = backgroundInsets(pseudo, "padding-box").map((inset, i) => inset * (i % 2 ? box.scaleX : box.scaleY));
          const radii = borderBoxRadii(pseudo, box.rect, box.scaleX, box.scaleY);
          if (radii) clear = {
            hole: { ...insetRect(box.rect, insets), radii: insetCornerRadii(radii, insets) }, blurX: 0, blurY: 0,
          };
        }
        layers.push({ color: uniformColor, bounds: borderImage ? null : box?.rect, clear });
      }
      if (!shadows) layers.push({ color: null, bounds: null });
      if (shadows?.length) layers.push(...pseudoShadowBackdropLayers(pseudo, box, shadows));
      for (let i = firstLayer; i < layers.length; i++) layers[i].name = name;
    }
    pseudoBackdropCache.set(el, layers);
    return layers;
  }

  function pseudoShadowBackdropLayers(style, box, shadows) {
    if (hasUnresolvedCompositing(style) || !box) return [{ color: null, bounds: null }];
    const layers = [];
    const { rect, scaleX, scaleY } = box;
    const insets = shadows.filter(layer => layer.inset);
    if (insets.length) {
      const geometry = insetShadowsForBox(style, rect, scaleX, scaleY, insets);
      if (geometry) {
        for (const layer of geometry.shadows) layers.push({ color: layer.color, bounds: geometry.paddingBox, clear: layer });
      } else layers.push({ color: null, bounds: rect });
    }
    const outsets = shadows.filter(layer => !layer.inset);
    if (outsets.length) {
      const radii = borderBoxRadii(style, rect, scaleX, scaleY);
      const round = !style.cornerShape || style.cornerShape.split(" ").every(shape => shape === "round" || shape === "superellipse(1)");
      if (!radii || !round) layers.push({ color: null, bounds: null });
      else {
        const clear = { hole: { ...rect, radii }, blurX: 0, blurY: 0 };
        for (const layer of outsets) {
          const shadow = shadowPaintShape(layer, rect, radii, scaleX, scaleY);
          if (shadow) layers.push({ color: layer.color, bounds: shadow.blurBounds || shadow.sampleBox,
            clear: layer.knockout === false ? null : clear });
        }
      }
    }
    return layers;
  }

  function hasPaintedBorder(st) {
    return ["Top", "Right", "Bottom", "Left"].some(side =>
      parseFloat(st["border" + side + "Width"]) > 0 &&
      (st.borderImageSource !== "none" || parseRgba(st["border" + side + "Color"])?.a > 0),
    );
  }

  function outlinePaintLayer(st) {
    if (["none", "hidden"].includes(st.outlineStyle)) return null;
    const width = parseFloat(st.outlineWidth);
    const offset = parseFloat(st.outlineOffset);
    const color = parseRgba(st.outlineColor);
    return width > 0 && Number.isFinite(offset) && color?.a > 0 ?
      { inset: false, offsetX: 0, offsetY: 0, spread: width + offset, blur: 0, color, knockout: offset >= 0 } : null;
  }

  function isIntrinsicPainter(el) {
    return el.matches("img, svg, canvas, video, iframe, object, embed");
  }

  function directTextFragments(nodes) {
    const range = document.createRange();
    return nodes.flatMap(node => {
      range.selectNodeContents(node);
      return Array.from(range.getClientRects());
    });
  }

  function directGlyphPaintLayer(el, st) {
    const nodes = directTextNodes(el);
    if (!nodes.length) return null;
    const fill = parseRgba(st.webkitTextFillColor || st.color);
    const clipped = fill && fill.a < 0.999 ? textClippedBackgroundFor(el, st) : null;
    if (fill?.a === 0 && !clipped) return null;
    const color = !clipped ? fill : fill.a === 0 && clipped.color?.a >= 0.999 ? clipped.color : null;
    const fragments = directTextFragments(nodes);
    if (!fragments.length) return null;
    const overhang = (parseFloat(st.fontSize) || 0) / 4;
    const rect = el.getBoundingClientRect();
    const horizontal = st.writingMode === "horizontal-tb";
    const x = horizontal ? overhang * (el.offsetWidth ? Math.max(1, rect.width / el.offsetWidth) : 1) : 0;
    const y = horizontal ? 0 : overhang * (el.offsetHeight ? Math.max(1, rect.height / el.offsetHeight) : 1);
    const bounds = fragments.map(box => ({
      left: box.left - x, top: box.top - y, right: box.right + x, bottom: box.bottom + y,
    }));
    const overflow = st.display === "contents" ? [] : fragments.filter(box =>
      box.left < rect.left - 1 || box.right > rect.right + 1 || box.top < rect.top - 1 || box.bottom > rect.bottom + 1,
    );
    return { el, bounds, overflow, color };
  }

  function directTextEffectAreas(el, st, rect, decorations) {
    if (!decorations.length && !hasTextPaintEffects(st)) return [];
    const nodes = directTextNodes(el);
    if (!nodes.length) return [];
    const stroke = visibleTextStrokeWidth(st);
    const shadows = visibleTextShadows(st);
    if (!shadows) return null;
    const fontSize = parseFloat(st.fontSize);
    const bands = decorations.filter(band => substantialTextDecoration(band, fontSize));
    if (!stroke && !shadows.length && !bands.length) return [];
    for (let cur = el; cur; cur = composedParentOf(cur)) {
      if (!keepsCornerOrientation(cur === el ? st : getComputedStyle(cur))) return null;
    }
    const scaleX = el.offsetWidth ? Math.max(1, rect.width / el.offsetWidth) : 1;
    const scaleY = el.offsetHeight ? Math.max(1, rect.height / el.offsetHeight) : 1;
    if (!Number.isFinite(fontSize)) return null;
    // Range boxes already include the font's block-axis metrics. Allow overhang along the advance axis.
    const horizontal = st.writingMode === "horizontal-tb";
    const inlineX = horizontal ? fontSize * scaleX : 0;
    const inlineY = horizontal ? 0 : fontSize * scaleY;
    const strokes = stroke ? [{ spread: 0, offsetX: 0, offsetY: 0, blur: 0 }] : [];
    const effects = [...strokes, ...shadows].map(layer => ({ ...layer, spread: stroke * 2 + 1 }));
    return directTextFragments(nodes).flatMap(box => {
      const inkBox = {
        left: box.left - inlineX, top: box.top - inlineY,
        right: box.right + inlineX, bottom: box.bottom + inlineY,
      };
      return [
        ...effects.map(layer => outsetLayerBounds(layer, inkBox, scaleX, scaleY)).filter(Boolean),
        ...bands.map(band => ({
          ...textDecorationBounds(band, box, horizontal, horizontal ? scaleY : scaleX, fontSize),
          underText: band.line !== "line-through",
        })),
      ];
    });
  }

  function textPaintMayReach(el, bounds, area, kind = "any") {
    return (bounds ?? [area]).some(box => (kind === "any" || Boolean(box.underText) === (kind === "under-text")) &&
      rectIntersectionArea(box, area) > 0 && clipRectToVisibleViewport(el, {
      left: Math.max(area.left, box.left), top: Math.max(area.top, box.top),
      right: Math.min(area.right, box.right), bottom: Math.min(area.bottom, box.bottom),
    }, { includeSelf: true, clipPaddingBox: true, minimumSize: 0.001 }));
  }

  function collectBackdropLayers(elements) {
    const layers = [];
    const glyphs = [];
    const decorationCache = new WeakMap();
    for (const el of elements) {
      const st = getComputedStyle(el);
      if (st.visibility !== "visible" || st.display === "none") continue;
      const glyphsOnElement = directGlyphPaintLayer(el, st);
      if (glyphsOnElement && effectiveComposedOpacity(el) > 0) glyphs.push(glyphsOnElement);
      const outsets = (parseBoxShadowLayers(st.boxShadow, st.color) || []).filter(layer => !layer.inset && layer.color.a > 0);
      const outline = outlinePaintLayer(st);
      if (outline) outsets.push(outline);
      const hasPseudoPaint = pseudoBackdropLayers(el, st).length > 0;
      const decorations = appliedTextDecorations(el, decorationCache, st);
      let rect = decorations.length || hasTextPaintEffects(st) ? el.getBoundingClientRect() : null;
      const textEffectAreas = rect ? directTextEffectAreas(el, st, rect, decorations) : [];
      const hasTextEffects = !textEffectAreas || textEffectAreas.length > 0;
      if (!hasPseudoPaint && !hasTextEffects && !outsets.length && !st.boxShadow.includes("inset") && parseRgba(st.backgroundColor)?.a <= 0 && st.backgroundImage === "none" &&
          !hasPaintedBorder(st) && !hasBackdropFilter(st) && !isIntrinsicPainter(el)) continue;
      rect ||= el.getBoundingClientRect();
      const hasVisibleBox = rect.width > 0 && rect.height > 0 && (outsets.length || (rect.right > 0 && rect.left < window.innerWidth));
      if ((hasPseudoPaint || hasVisibleBox || hasTextEffects) && effectiveComposedOpacity(el) > 0) {
        layers.push({ el, rect, outsets, hasPseudoPaint, textEffectAreas });
      }
    }
    return { layers, glyphs };
  }

  function collectClickThroughCovers(elements) {
    const covers = [];
    for (const el of elements) {
      const st = getComputedStyle(el);
      if (st.pointerEvents !== "none" || st.visibility !== "visible") continue;
      const opacity = effectiveComposedOpacity(el);
      if (opacity <= 0) continue;
      const clip = opacity >= 0.999 ? backgroundCoverClip(st) || (isIntrinsicPainter(el) ? "border-box" : null) : null;
      const otherPaint = hasPaintedBorder(st) || st.boxShadow.includes("inset");
      if (!clip && !otherPaint) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.left < window.innerWidth) {
        covers.push({ el, clip, otherPaint, rect });
      }
    }
    return covers;
  }

  function elementSeenFromRoot(el, root) {
    while (el) {
      const localRoot = el.getRootNode();
      if (localRoot === root) return el;
      el = localRoot.host;
    }
    return null;
  }

  function nativePaintOrder(el, owner, hit, x, y) {
    let animation;
    try {
      if (getComputedStyle(el).pointerEvents === "none") {
        // Let click-through painters enter the native hit stack without changing inline styles.
        animation = el.animate({ pointerEvents: ["auto", "auto"] }, { duration: 1, fill: "both" });
        animation.pause();
        animation.currentTime = 0;
        if (getComputedStyle(el).pointerEvents === "none") return "unknown";
      }
      let root = el.getRootNode();
      let cover = el;
      let target = elementSeenFromRoot(owner, root);
      while (!target && root.host) {
        cover = root.host;
        root = cover.getRootNode();
        target = elementSeenFromRoot(owner, root);
      }
      if (!target || target === cover || typeof root.elementsFromPoint !== "function") return "unknown";
      const stack = root.elementsFromPoint(x, y);
      const coverIndex = stack.indexOf(cover);
      if (coverIndex < 0) return "absent";
      const ownerIndex = stack.indexOf(target);
      const targetIndex = ownerIndex < 0 ? stack.indexOf(elementSeenFromRoot(hit, root)) : ownerIndex;
      if (targetIndex < 0) return "unknown";
      return coverIndex < targetIndex ? "front" : "behind";
    } catch {
      return "unknown";
    } finally {
      animation?.cancel();
    }
  }

  function hasOnlyNormalPaintOrder(el, other) {
    for (let cur = el; cur && !composedContains(cur, other); cur = composedParentOf(cur)) {
      const style = getComputedStyle(cur);
      if (style.position !== "static" || style.cssFloat !== "none" || style.order !== "0" ||
          style.zIndex !== "auto" || style.isolation !== "auto" || style.contain !== "none" ||
          style.willChange !== "auto" || Number(style.opacity) !== 1 || hasUnresolvedCompositing(style) ||
          style.perspective !== "none" || style.transform !== "none" ||
          [style.rotate, style.scale, style.translate].some(value => value && value !== "none")) return false;
    }
    return true;
  }

  function decorationMayPaintOverInk(el, rect, heading, owner, hit, x, y) {
    const order = nativePaintOrder(el, owner, hit, x, y);
    if (order !== "absent") return order !== "behind";
    // Decorative ink can overflow a box that is absent from elementsFromPoint at the sample.
    const target = hasOnlyNormalPaintOrder(owner, heading) ? heading : owner;
    const ink = target.getBoundingClientRect();
    const left = Math.max(0, rect.left, ink.left);
    const right = Math.min(window.innerWidth, rect.right, ink.right);
    const top = Math.max(0, rect.top, ink.top);
    const bottom = Math.min(window.innerHeight, rect.bottom, ink.bottom);
    if (left < right && top < bottom) {
      const inBox = nativePaintOrder(el, target, target, (left + right) / 2, (top + bottom) / 2);
      if (inBox === "front" || inBox === "behind") return inBox === "front";
    }
    // A preceding unpositioned branch with no separate stacking context paints under later in-flow ink.
    return el.getRootNode() !== owner.getRootNode() ||
      !(el.compareDocumentPosition(owner) & Node.DOCUMENT_POSITION_FOLLOWING) ||
      !hasOnlyNormalPaintOrder(el, owner) || !hasOnlyNormalPaintOrder(owner, el);
  }

  function hasClickThroughCover(owner, hit, x, y, descendantsOnly = false) {
    return clickThroughCovers.some(({ el, clip, otherPaint, rect }) => {
      if (x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom ||
          composedContains(el, owner) ||
          (descendantsOnly && !composedContains(owner, el))) return false;
      const style = getComputedStyle(el);
      if (!(clip && backgroundContainsPoint(el, style, clip, x, y)) &&
          !(otherPaint && nonBackgroundPaintMayCoverPoint(el, style, x, y))) return false;
      const order = nativePaintOrder(el, owner, hit, x, y);
      return order === "front" || order === "unknown";
    });
  }

  function isPaintUncovered(el, x, y) {
    const hit = deepElementFromPoint(x, y);
    return Boolean(hit && composedContains(el, hit) &&
      !paintMayCoverSample(hit, el, x, y) && !hasClickThroughCover(el, hit, x, y));
  }

  function* paintSamplePoints(box, verticalSamples = [0.3, 0.7]) {
    for (const fx of [0.2, 0.5, 0.8]) {
      for (const fy of verticalSamples) {
        yield [box.x + box.width * fx, box.y + box.height * fy];
      }
    }
  }

  function boxContainsPoint(box, x, y) {
    return x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height;
  }

  function isVisibleCardCorner(el, rect, visible, index, rx, ry, acceptsPaint, hasClearBackdrop) {
    const right = index === 1 || index === 2;
    const bottom = index >= 2;
    const samples = acceptsPaint ? [Math.PI / 5, Math.PI / 4, Math.PI * 0.3].map(angle => [
      1 - Math.cos(angle) + Math.min(0.02, 0.5 / rx),
      1 - Math.sin(angle) + Math.min(0.02, 0.5 / ry),
    ]) : [[0.30, 0.30], [0.20, 0.45], [0.45, 0.20], [0.10, 0.65], [0.65, 0.10], [0.40, 0.40]];
    for (const [fx, fy] of samples) {
      const x = right ? rect.right - rx * fx : rect.left + rx * fx;
      const y = bottom ? rect.bottom - ry * fy : rect.top + ry * fy;
      if (boxContainsPoint(visible, x, y) && (!acceptsPaint || acceptsPaint(x, y, index)) &&
          hasClearBackdrop(x, y) && isPaintUncovered(el, x, y)) return true;
    }
    return false;
  }


  const nonCardContexts = 'table, pre, code, dialog, [popover], [role~="table"], [role~="grid"], [role~="dialog"], [role~="alertdialog"], [role~="menu"], [role~="listbox"], [role~="tooltip"]';
  const badgeContexts = nonCardContexts + ', output, dl, li, [role~="listitem"], [role~="log"], [role~="status"], [role~="alert"]';
  const backgroundBoxes = ["border-box", "padding-box", "content-box"];

  function backgroundLayerInfo(style) {
    const clips = splitCssLayers(style.backgroundClip || style.webkitBackgroundClip || "border-box");
    const images = splitCssLayers(style.backgroundImage || "none");
    const mixedTextClips = clips.includes("text") && clips.some(clip => clip !== "text");
    return {
      colorClip: clips[(images.length - 1) % clips.length],
      hasTextImage: images.some((image, index) => image !== "none" && clips[index % clips.length] === "text"),
      imageClips: images.flatMap((image, index) => {
        const clip = clips[index % clips.length];
        // Browsers disagree on whether a mixed text/box clip can paint outside the glyphs.
        if (image === "none" || (clip === "text" && !mixedTextClips)) return [];
        return [backgroundBoxes.includes(clip) ? clip : "border-box"];
      }),
    };
  }

  function textClippedBackgroundPaint(style) {
    if (style.visibility !== "visible" || !(style.backgroundClip || style.webkitBackgroundClip || "").includes("text")) return null;
    const { colorClip, hasTextImage } = backgroundLayerInfo(style);
    const color = colorClip === "text" ? parseRgba(style.backgroundColor) : null;
    if (hasTextImage) return { color: null };
    return color?.a > 0 ? { color } : null;
  }

  function textClippedBackgroundFor(el, style) {
    for (let cur = el; cur; cur = composedParentOf(cur)) {
      const paint = textClippedBackgroundPaint(cur === el ? style : getComputedStyle(cur));
      if (paint) return paint;
    }
    return null;
  }

  function surfaceBackdrop(el, rect, checkOutsets = true) {
    return paintedBackdrop(el, rect, composedParentOf(el), checkOutsets);
  }

  function intersectsPseudoBackdrop(layer, rect) {
    if (!layer.bounds) return true;
    const left = Math.max(rect.left, layer.bounds.left);
    const right = Math.min(rect.right, layer.bounds.right);
    const top = Math.max(rect.top, layer.bounds.top);
    const bottom = Math.min(rect.bottom, layer.bounds.bottom);
    if (left >= right || top >= bottom) return false;
    return !layer.clear || !shadowHoleContainsArea(layer.clear, left, top, right, bottom);
  }

  function ancestorPseudoPaintsBehind(host, layer, owner, area) {
    const root = host.getRootNode();
    if (root !== owner.getRootNode() || typeof root.elementsFromPoint !== "function") return false;
    const bounds = layer.bounds || area;
    const left = Math.max(area.left, bounds.left, 0);
    const top = Math.max(area.top, bounds.top, 0);
    const right = Math.min(area.right, bounds.right, window.innerWidth);
    const bottom = Math.min(area.bottom, bounds.bottom, window.innerHeight);
    if (left >= right || top >= bottom) return false;

    const animations = [];
    const setHitTarget = (el, pseudo, value) => {
      if (getComputedStyle(el, pseudo).pointerEvents !== value) {
        const animation = el.animate({ pointerEvents: [value, value] }, { duration: 1, fill: "both", pseudoElement: pseudo });
        animations.push(animation);
        animation.pause();
        animation.currentTime = 0;
      }
      return getComputedStyle(el, pseudo).pointerEvents === value;
    };
    try {
      // The native stack names the host for a pseudo-element. Isolate that entry from the host's box and its other pseudo-element.
      const other = layer.name === "::before" ? "::after" : "::before";
      if (!setHitTarget(host, null, "none") || !setHitTarget(host, other, "none") ||
          !setHitTarget(host, layer.name, "auto") || !setHitTarget(owner, null, "auto")) return false;
      const stack = root.elementsFromPoint((left + right) / 2, (top + bottom) / 2);
      const ownerIndex = stack.indexOf(owner);
      return ownerIndex >= 0 && stack.indexOf(host) > ownerIndex;
    } catch {
      return false;
    } finally {
      for (const animation of animations) animation.cancel();
    }
  }

  function paintedBackdrop(el, rect, backgroundStart = el, checkOutsets = true, heading = null) {
    const { color, opaqueSource } = backgroundStart ? effectiveBackground(backgroundStart, true, rect) : { color: null };
    if (!color || rect.bottom <= 0 || rect.top >= window.innerHeight) return color;
    for (let ancestor = composedParentOf(el); ancestor; ancestor = composedParentOf(ancestor)) {
      if (pseudoBackdropLayers(ancestor).some(layer => intersectsPseudoBackdrop(layer, rect) &&
        (!layer.color || rgbDiff(layer.color, color) > 0 || !ancestorPseudoPaintsBehind(ancestor, layer, el, rect)))) return null;
    }
    if (heading && glyphMayChangeHeadingBackdrop(heading, el, rect, color, opaqueSource)) return null;
    return mayAlterBackdrop(el, rect, color, checkOutsets) ? null : color;
  }

  function glyphMayChangeHeadingBackdrop(heading, owner, area, backdrop, opaqueSource) {
    const samples = [...headingInkSamplePoints({
      x: area.left, y: area.top, width: area.right - area.left, height: area.bottom - area.top,
    })];
    for (const { el, bounds, color } of glyphPaintLayers) {
      if (!textPaintMayReach(el, bounds, area) || el === owner) continue;
      if (composedContains(heading, el)) {
        // Ordinary runs of this heading aren't a backdrop layer. A displaced child can be one.
        let displaced = false;
        for (let cur = el; cur !== heading && !displaced; cur = composedParentOf(cur)) {
          displaced = textMayLeaveFlow(getComputedStyle(cur));
        }
        if (composedContains(el, owner) || !displaced) continue;
      }
      if (color && rgbDiff(color, backdrop) === 0) {
        let plainColor = true;
        for (let cur = el; cur && plainColor; cur = composedParentOf(cur)) {
          plainColor = !hasUnresolvedCompositing(getComputedStyle(cur));
        }
        if (plainColor) continue;
      }
      // Use the same interior samples as the foreground test. Adjacent Range boxes can overlap in the font's leading.
      const overlap = samples.find(([x, y]) => textPaintMayReach(el, bounds, {
        left: x - 0.02, top: y - 0.02, right: x + 0.02, bottom: y + 0.02,
      }));
      if (!overlap) continue;
      const [x, y] = overlap;
      const order = nativePaintOrder(el, owner, owner, x, y);
      if (order === "front") continue;
      if (opaqueSource && !composedContains(opaqueSource, el) && effectiveComposedOpacity(opaqueSource) >= 0.999 &&
          (opaqueSource === owner ? order : nativePaintOrder(el, opaqueSource, opaqueSource, x, y)) === "behind") continue;
      // The position of individual painted glyph pixels is not exposed by the Range bounds.
      return true;
    }
    return false;
  }

  function foreignPseudoPaintMayMatter(el, hostRect, owner, area, color) {
    return pseudoBackdropLayers(el).some(layer => {
      const bounds = layer.bounds || hostRect;
      const overlap = clipRectToVisibleViewport(el, {
        left: Math.max(bounds.left, area.left), top: Math.max(bounds.top, area.top),
        right: Math.min(bounds.right, area.right), bottom: Math.min(bounds.bottom, area.bottom),
      }, { includeSelf: true, clipPaddingBox: true, minimumSize: 0.01 });
      if (!overlap || !intersectsPseudoBackdrop(layer, rectFromTextBox(overlap))) return false;
      if (!layer.color || rgbDiff(layer.color, color) > 0) return true;
      return hasUnresolvedCompositing(getComputedStyle(el)) ||
        nativePaintOrder(el, owner, owner, overlap.x + overlap.width / 2, overlap.y + overlap.height / 2) !== "behind";
    });
  }

  function mayAlterBackdrop(owner, area, color, checkOutsets) {
    const ownerBox = owner.getBoundingClientRect();
    for (const { el, rect, outsets, hasPseudoPaint } of backdropLayers) {
      const boxOverlaps = rect.left < area.right && rect.right > area.left && rect.top < area.bottom && rect.bottom > area.top;
      if (!boxOverlaps && !hasPseudoPaint && !(checkOutsets && outsets.length)) continue;
      if (el === owner) continue;
      if (checkOutsets && outsets.length && outsetMayPaintArea(el, rect, outsets, area)) return true;
      if (composedContains(el, owner) || composedContains(owner, el)) continue;
      if (hasPseudoPaint && foreignPseudoPaintMayMatter(el, rect, owner, area, color)) return true;
      if (!boxOverlaps) continue;
      const style = getComputedStyle(el);
      if (hasBackdropFilter(style) && backgroundBoxCoverage(el, style, "border-box", area) !== "none") return true;
      const { colorClip, imageClips } = backgroundLayerInfo(style);
      const fill = parseRgba(style.backgroundColor);
      const hasDifferentFill = colorClip !== "text" && fill?.a > 0 && rgbDiff(fill, color) > 0 &&
        backgroundBoxCoverage(el, style, colorClip, area) !== "none";
      const hasImage = imageClips.some(clip => backgroundBoxCoverage(el, style, clip, area) !== "none");
      const hasBorder = hasPaintedBorder(style) && backgroundBoxCoverage(el, style, "padding-box", area) !== "full";
      const insets = style.boxShadow.includes("inset") ? insetBackdropColors(el, style, area) : [];
      const hasDifferentInset = !insets || insets.some(ink => rgbDiff(ink, color) > 0);
      if (!hasDifferentFill && !hasImage && !hasBorder && !hasDifferentInset && !isIntrinsicPainter(el)) continue;
      const left = Math.max(0, ownerBox.left, area.left, rect.left);
      const top = Math.max(0, ownerBox.top, area.top, rect.top);
      const right = Math.min(window.innerWidth, ownerBox.right, area.right, rect.right);
      const bottom = Math.min(window.innerHeight, ownerBox.bottom, area.bottom, rect.bottom);
      if (left >= right || top >= bottom) return true;
      if (nativePaintOrder(el, owner, owner, (left + right) / 2, (top + bottom) / 2) !== "front") return true;
    }
    return false;
  }

  function outsetLayerBounds(layer, rect, scaleX, scaleY) {
    if (rect.width + 2 * layer.spread * scaleX <= 0 || rect.height + 2 * layer.spread * scaleY <= 0) return null;
    const reach = layer.spread + layer.blur * 1.5;
    return {
      left: rect.left + (layer.offsetX - reach) * scaleX,
      right: rect.right + (layer.offsetX + reach) * scaleX,
      top: rect.top + (layer.offsetY - reach) * scaleY,
      bottom: rect.bottom + (layer.offsetY + reach) * scaleY,
    };
  }

  function outsetMayPaintArea(el, rect, outsets, area) {
    const scaleX = el.offsetWidth ? rect.width / el.offsetWidth : 1;
    const scaleY = el.offsetHeight ? rect.height / el.offsetHeight : 1;
    for (const layer of outsets) {
      const painted = outsetLayerBounds(layer, rect, scaleX, scaleY);
      if (!painted) continue;
      const bounds = {
        left: Math.max(area.left, painted.left), right: Math.min(area.right, painted.right),
        top: Math.max(area.top, painted.top), bottom: Math.min(area.bottom, painted.bottom),
      };
      if (bounds.left >= bounds.right || bounds.top >= bounds.bottom ||
          !clipRectToVisibleViewport(el, bounds, { clipPaddingBox: true, minimumSize: 0.01 })) continue;
      if (layer.knockout === false || backgroundBoxCoverage(el, getComputedStyle(el), "border-box", bounds) !== "full") return true;
    }
    return false;
  }

  function surfacePaintContext(el, rect) {
    const backdrop = surfaceBackdrop(el, rect, false);
    const nearby = backdrop ? backdropLayers.filter(layer =>
      (layer.el !== el && layer.outsets.length && outsetMayPaintArea(layer.el, layer.rect, layer.outsets, rect)) ||
      textPaintMayReach(layer.el, layer.textEffectAreas, rect),
    ) : [];
    const glyphs = backdrop ? glyphPaintLayers.filter(layer => textPaintMayReach(layer.el, layer.bounds, rect)) : [];
    return {
      backdrop, opacity: effectiveComposedOpacity(el),
      hasClearBackdrop: (x, y) => {
        const sample = { left: x - 0.02, top: y - 0.02, right: x + 0.02, bottom: y + 0.02 };
        return !nearby.some(layer => (layer.el !== el && layer.outsets.length && outsetMayPaintArea(layer.el, layer.rect, layer.outsets, sample)) ||
          textPaintMayReach(layer.el, layer.textEffectAreas, sample)) &&
          !glyphs.some(layer => textPaintMayReach(layer.el, layer.bounds, sample));
      },
    };
  }

  function hasVisibleSurfaceColor(color, { backdrop, opacity }) {
    return color?.a > 0.05 && backdrop && rgbDiff(composite(color, backdrop), backdrop) * opacity > 15;
  }

  function surfacePaint(st, context) {
    const { backdrop, opacity } = context;
    const { colorClip, imageClips } = backgroundLayerInfo(st);
    const fill = parseRgba(st.backgroundColor);
    const background = !imageClips.length && backgroundBoxes.includes(colorClip) &&
      hasVisibleSurfaceColor(fill, context) ? colorClip : null;
    const underBorder = backdrop && !imageClips.includes("border-box") &&
      (colorClip === "border-box" ? fill && composite(fill, backdrop) :
        ["padding-box", "content-box", "text"].includes(colorClip) ? backdrop : null);
    const borders = ["Top", "Right", "Bottom", "Left"].map(side => {
      const color = parseRgba(st["border" + side + "Color"]);
      const style = st["border" + side + "Style"];
      const width = parseFloat(st["border" + side + "Width"]);
      const borderPaint = st.borderImageSource === "none" && width > 0 && color?.a > 0 && !["none", "hidden"].includes(style);
      const uniformInk = ["solid", "double", "dotted", "dashed"].includes(style);
      const base = color?.a >= 0.999 ? backdrop : underBorder;
      const finishedInk = borderPaint && uniformInk && base ? composite(color, base) : null;
      const visibleInk = finishedInk && rgbDiff(finishedInk, backdrop) * opacity > 15;
      return {
        visible: borderPaint && width >= 1 &&
          (uniformInk ? color.a > 0.05 && visibleInk : hasVisibleSurfaceColor(color, context)),
        contrastColor: style === "solid" ? finishedInk : null,
        hidesBackground: borderPaint && style === "solid" && (color.a >= 0.999 || finishedInk && !visibleInk),
        doublePaint: borderPaint && style === "double",
      };
    });
    return { background, borders };
  }

  function backgroundInsets(st, clip, borders) {
    return ["Top", "Right", "Bottom", "Left"].map((side, index) => {
      const border = parseFloat(st["border" + side + "Width"]);
      if (clip === "border-box") return borders?.[index].hidesBackground ? border : 0;
      return clip === "padding-box" ? border : border + parseFloat(st["padding" + side]);
    });
  }

  function insetRect(rect, [top, right, bottom, left]) {
    return { left: rect.left + left, right: rect.right - right, top: rect.top + top, bottom: rect.bottom - bottom };
  }

  function keepsCornerOrientation(style) {
    if (style.rotate && style.rotate !== "none") return false;
    if (style.scale && style.scale !== "none" && style.scale.split(/\\s+/).some(value => !(parseFloat(value) > 0))) return false;
    if (style.transform === "none") return true;
    const matrix = new DOMMatrixReadOnly(style.transform);
    return matrix.is2D && matrix.b === 0 && matrix.c === 0 && matrix.a > 0 && matrix.d > 0;
  }

  function backgroundBoxCoverage(el, st, clip, area) {
    const bounds = el.getBoundingClientRect();
    const knownGeometry = backgroundBoxes.includes(clip) && keepsCornerOrientation(st) &&
      (!st.cornerShape || st.cornerShape.split(" ").every(shape => shape === "round" || shape === "superellipse(1)"));
    const scaleX = el.offsetWidth ? bounds.width / el.offsetWidth : 1;
    const scaleY = el.offsetHeight ? bounds.height / el.offsetHeight : 1;
    const insets = backgroundInsets(st, knownGeometry ? clip : "border-box")
      .map((inset, index) => inset * (index % 2 ? scaleX : scaleY));
    let touches = false;
    for (const rect of el.getClientRects()) {
      const paint = insetRect(rect, insets);
      if (paint.left >= area.right || paint.right <= area.left || paint.top >= area.bottom || paint.bottom <= area.top ||
          paint.right <= paint.left || paint.bottom <= paint.top) continue;
      touches = true;
      if (!knownGeometry) continue;
      const right = area.right - Math.min(0.001, (area.right - area.left) / 4);
      const bottom = area.bottom - Math.min(0.001, (area.bottom - area.top) / 4);
      if ([area.left, right].every(x => [area.top, bottom].every(y =>
        pointInBackgroundClip(rect, st, insets, scaleX, scaleY, x, y, true),
      ))) return "full";
    }
    return touches ? "partial" : "none";
  }

  function backgroundContainsPoint(el, st, clip, x, y, respectRadii = false) {
    const insets = backgroundInsets(st, clip);
    const rects = Array.from(el.getClientRects());
    if (!respectRadii && insets.every(inset => inset === 0)) {
      return rects.some(rect => x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom);
    }
    const bounds = el.getBoundingClientRect();
    const scaleX = el.offsetWidth ? bounds.width / el.offsetWidth : 1;
    const scaleY = el.offsetHeight ? bounds.height / el.offsetHeight : 1;
    const scaledInsets = insets.map((inset, index) => inset * (index % 2 ? scaleX : scaleY));
    return rects.some(rect => pointInBackgroundClip(rect, st, scaledInsets, scaleX, scaleY, x, y));
  }

  function pointInBackgroundClip(rect, st, insets, scaleX, scaleY, x, y, requireKnownRadius = false) {
    const paint = insetRect(rect, insets);
    if (x < paint.left || x >= paint.right || y < paint.top || y >= paint.bottom) return false;
    const radii = borderBoxRadii(st, rect, scaleX, scaleY);
    if (!radii) return !requireKnownRadius;
    return pointInRoundedCorners(paint, insetCornerRadii(radii, insets), x, y);
  }

  function pointInRoundedCorners(rect, radii, x, y) {
    return radii.every(([rx, ry], index) => {
      const dx = index === 1 || index === 2 ? rect.right - x : x - rect.left;
      const dy = index >= 2 ? rect.bottom - y : y - rect.top;
      return dx >= rx || dy >= ry || ((rx - dx) / rx) ** 2 + ((ry - dy) / ry) ** 2 <= 1;
    });
  }

  function isPaintedDecorativeBadge(el, st, rect, counted) {
    if (!el.matches('.k-badge, [data-kiku-role="badge"], .badge') ||
        !(el instanceof HTMLElement) || !el.textContent.trim() ||
        /^\\d+(?:[.,]\\d+)?%?$/.test(el.textContent.trim()) ||
        hasComposedAncestor(el, badgeContexts + ', button, a[href], label, [aria-pressed], [aria-current]') ||
        counted.some(parent => composedContains(parent, el)) ||
        !isComposedVisible(el, true)) return false;
    let liveRegion = el;
    while (liveRegion && !liveRegion.hasAttribute("aria-live")) liveRegion = composedParentOf(liveRegion);
    if (liveRegion && ["polite", "assertive"].includes(liveRegion.getAttribute("aria-live"))) return false;
    const context = surfacePaintContext(el, rect);
    const { background, borders } = surfacePaint(st, context);
    if (!background && !borders.some(border => border.visible)) return false;
    const box = clipRectToVisibleViewport(el, rect);
    if (!box) return false;
    const scaleX = rect.width / el.offsetWidth;
    const scaleY = rect.height / el.offsetHeight;
    const coverTest = surfaceCoverTest(el, st, rect, context);
    if (background) {
      const insets = backgroundInsets(st, background, borders).map((inset, index) => inset * (index % 2 ? scaleX : scaleY));
      const painted = clipRectToVisibleViewport(el, insetRect(rect, insets));
      const acceptsPaint = surfaceBackgroundTest(el, st, rect, context, parseBoxShadowLayers(st.boxShadow, st.color), coverTest);
      if (painted && Array.from(paintSamplePoints(painted, [0.15, 0.5, 0.85])).some(([x, y]) =>
        (!acceptsPaint || acceptsPaint(x, y)) && context.hasClearBackdrop(x, y) && isPaintUncovered(el, x, y))) return true;
    }
    return hasVisibleBadgeBorder(el, st, rect, box, borders, scaleX, scaleY, context.hasClearBackdrop, coverTest);
  }

  function hasVisibleBadgeBorder(el, st, rect, visible, borders, scaleX, scaleY, hasClearBackdrop, coverTest) {
    const sides = ["Top", "Right", "Bottom", "Left"];
    for (let i = 0; i < sides.length; i++) {
      if (!borders[i].visible) continue;
      const horizontal = i % 2 === 0;
      const halfWidth = parseFloat(st["border" + sides[i] + "Width"]) * (horizontal ? scaleY : scaleX) / 2;
      const edgeX = i === 1 ? rect.right - halfWidth : rect.left + halfWidth;
      const edgeY = i === 0 ? rect.top + halfWidth : rect.bottom - halfWidth;
      for (const ratio of [0.3, 0.5, 0.7]) {
        const x = horizontal ? rect.left + rect.width * ratio : edgeX;
        const y = horizontal ? edgeY : rect.top + rect.height * ratio;
        if (boxContainsPoint(visible, x, y) && (!coverTest || coverTest(borders[i].contrastColor, x, y)) &&
            hasClearBackdrop(x, y) && isPaintUncovered(el, x, y)) return true;
      }
    }
    return false;
  }

  function exposedShadowAreas(el, rect, shadow) {
    const visible = clipRectToVisibleViewport(el, shadow, { clipPaddingBox: true });
    if (!visible) return [];
    const right = visible.x + visible.width;
    const bottom = visible.y + visible.height;
    const areas = [];
    const addBand = (corner, left, top, endX, endY) => {
      left = Math.max(left, visible.x);
      top = Math.max(top, visible.y);
      endX = Math.min(endX, right);
      endY = Math.min(endY, bottom);
      if (endX - left > 1 && endY - top > 1) areas.push({ corner, left, top, right: endX, bottom: endY });
    };
    const w = (shadow.right - shadow.left) / 4;
    const h = (shadow.bottom - shadow.top) / 4;
    for (let corner = 0; corner < 4; corner++) {
      const x = corner === 1 || corner === 2 ? shadow.right - w : shadow.left;
      const y = corner >= 2 ? shadow.bottom - h : shadow.top;
      const endX = x + w;
      const endY = y + h;
      // CSS clips outer shadows out of the owner's border box.
      addBand(corner, x, y, Math.min(endX, rect.left), endY);
      addBand(corner, Math.max(x, rect.right), y, endX, endY);
      addBand(corner, Math.max(x, rect.left), y, Math.min(endX, rect.right), Math.min(endY, rect.top));
      addBand(corner, Math.max(x, rect.left), Math.max(y, rect.bottom), Math.min(endX, rect.right), endY);
    }
    return areas;
  }

  function backgroundOpacityAtPoint(el, st, x, y, respectRadii) {
    if (st.visibility !== "visible") return 0;
    const { colorClip, imageClips } = backgroundLayerInfo(st);
    const contains = clip => backgroundContainsPoint(el, st, clip, x, y, respectRadii);
    if (imageClips.some(contains)) return 1;
    const fill = backgroundBoxes.includes(colorClip) && parseRgba(st.backgroundColor);
    return fill?.a > 0 && contains(colorClip) ? fill.a : 0;
  }

  function borderMayCoverPoint(el, st, x, y) {
    return st.visibility === "visible" && hasPaintedBorder(st) &&
      backgroundContainsPoint(el, st, "border-box", x, y, true) &&
      !backgroundContainsPoint(el, st, "padding-box", x, y, true);
  }

  function nonBackgroundPaintMayCoverPoint(el, st, x, y) {
    if (borderMayCoverPoint(el, st, x, y)) return true;
    if (st.visibility !== "visible") return false;
    // A transparent filter layer can still alter the pixels beneath its rounded border box.
    if (hasBackdropFilter(st) && effectiveComposedOpacity(el) > 0 &&
        backgroundContainsPoint(el, st, "border-box", x, y, true)) return true;
    if (!st.boxShadow.includes("inset")) return false;
    const rect = el.getBoundingClientRect();
    if (x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) return false;
    const insets = visibleInsetShadows(st);
    return !insets || (insets.length > 0 && insetGeometryMayCoverPoint(insetShadowGeometry(el, st, rect, insets), x, y));
  }

  function exteriorCoverTransmission(owner, ownerBox, x, y) {
    let transmission = 1;
    for (const { el, rect } of backdropLayers) {
      if (x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom ||
          composedContains(owner, el) || composedContains(el, owner)) continue;
      const clipped = clipRectToVisibleViewport(el, rect, { clipPaddingBox: true, minimumSize: 0.01 });
      if (!clipped || !boxContainsPoint(clipped, x, y)) continue;
      const style = getComputedStyle(el);
      let cover = nonBackgroundPaintMayCoverPoint(el, style, x, y) || isIntrinsicPainter(el) ? 1 : backgroundOpacityAtPoint(el, style, x, y, true);
      if (cover <= 0) continue;
      // The owner is not in the hit stack outside its box. Prove that the painter is behind
      // at a point shared by both boxes, otherwise do not assume the exterior is uncovered.
      const left = Math.max(ownerBox.left, clipped.x);
      const top = Math.max(ownerBox.top, clipped.y);
      const right = Math.min(ownerBox.right, clipped.x + clipped.width);
      const bottom = Math.min(ownerBox.bottom, clipped.y + clipped.height);
      if (left < right && top < bottom &&
          nativePaintOrder(el, owner, owner, (left + right) / 2, (top + bottom) / 2) === "behind") continue;
      // Shared ancestor opacity is applied to the whole group after the cover paints.
      for (let cur = el; cur && !composedContains(cur, owner); cur = composedParentOf(cur)) {
        cover *= Number(getComputedStyle(cur).opacity);
      }
      transmission *= 1 - cover;
      if (transmission <= 0) return 0;
    }
    return transmission;
  }

  function shadowSampleTransmission(el, rect, st, x, y) {
    const sample = { left: x - 0.02, top: y - 0.02, right: x + 0.02, bottom: y + 0.02 };
    if (backdropLayers.some(layer => textPaintMayReach(layer.el, layer.textEffectAreas, sample)) ||
        glyphPaintLayers.some(layer => textPaintMayReach(layer.el, layer.bounds, sample))) return 0;
    const hit = deepElementFromPoint(x, y);
    if (!hit || hasClickThroughCover(el, hit, x, y, true)) return 0;
    const exterior = exteriorCoverTransmission(el, rect, x, y);
    if (!exterior) return 0;
    let transmission = 1;
    for (let cur = composedContains(el, hit) ? hit : el; cur; cur = composedParentOf(cur)) {
      const style = cur === el ? st : getComputedStyle(cur);
      transmission *= (1 - pseudoCoverOpacity(cur, style, "::before", x, y)) *
        (1 - pseudoCoverOpacity(cur, style, "::after", x, y));
      if (cur === el) return transmission * exterior;
      transmission *= 1 - (nonBackgroundPaintMayCoverPoint(cur, style, x, y) ? 1 : backgroundOpacityAtPoint(cur, style, x, y));
      transmission = 1 - ((1 - transmission) * Number(style.opacity));
    }
    return 0;
  }

  function spreadShadowShape(layer, rect, outerRadii, scaleX, scaleY, spread) {
    const rectWidth = rect.right - rect.left;
    const rectHeight = rect.bottom - rect.top;
    const spreadX = spread * scaleX;
    const spreadY = spread * scaleY;
    const width = rectWidth + 2 * spreadX;
    const height = rectHeight + 2 * spreadY;
    if (width <= 0 || height <= 0) return null;
    const spreadRadius = (radius, spread, coverage) => radius >= spread ? Math.max(0, radius + spread) :
      radius + spread * (1 - (1 - radius / spread) ** 3 * (1 - coverage ** 3));
    const radii = fitCornerRadii(width, height, outerRadii.map(([rx, ry]) => {
      if (rx <= 0 || ry <= 0) return [0, 0];
      const coverage = 2 * Math.min(rx / rectWidth, ry / rectHeight);
      const x = spreadRadius(rx, spreadX, coverage);
      const y = spreadRadius(ry, spreadY, coverage);
      return x > 0 && y > 0 ? [x, y] : [0, 0];
    }));
    const left = rect.left + layer.offsetX * scaleX - spreadX;
    const top = rect.top + layer.offsetY * scaleY - spreadY;
    return { radii, width, height, left, top, right: left + width, bottom: top + height };
  }

  function roundedShapeContains(shape, radii, x, y) {
    return x >= shape.left && x < shape.right && y >= shape.top && y < shape.bottom &&
      pointInRoundedCorners(shape, radii, x, y);
  }

  function insetShadowGeometry(el, st, rect, insets) {
    if (!(el.offsetWidth > 0 && el.offsetHeight > 0)) return null;
    for (let cur = el; cur; cur = composedParentOf(cur)) {
      if (!keepsCornerOrientation(cur === el ? st : getComputedStyle(cur))) return null;
    }
    return insetShadowsForBox(st, rect, rect.width / el.offsetWidth, rect.height / el.offsetHeight, insets);
  }

  function insetShadowsForBox(st, rect, scaleX, scaleY, insets) {
    if (st.cornerShape && !st.cornerShape.split(" ").every(shape => shape === "round" || shape === "superellipse(1)")) return null;
    const radii = borderBoxRadii(st, rect, scaleX, scaleY);
    if (!radii) return null;
    const border = backgroundInsets(st, "padding-box").map((px, index) => px * (index % 2 ? scaleX : scaleY));
    const paddingBox = insetRect(rect, border);
    const paddingRadii = insetCornerRadii(radii, border);
    const shadows = insets.map(layer => ({
      hole: spreadShadowShape(layer, paddingBox, paddingRadii, scaleX, scaleY, -layer.spread),
      color: layer.color, blurX: layer.blur * scaleX * 1.5, blurY: layer.blur * scaleY * 1.5,
    }));
    return { paddingBox, paddingRadii, shadows };
  }

  function shadowHoleContainsArea({ hole, blurX, blurY }, left, top, right, bottom) {
    return hole && [left - blurX, right + blurX].every(x => [top - blurY, bottom + blurY].every(y =>
      roundedShapeContains(hole, hole.radii, x, y),
    ));
  }

  function visibleInsetShadows(st) {
    if (!st.boxShadow.includes("inset")) return [];
    return parseBoxShadowLayers(st.boxShadow, st.color)?.filter(layer => layer.inset && layer.color.a > 0) ?? null;
  }

  function insetGeometryMayCoverPoint(geometry, x, y) {
    return !geometry || (roundedShapeContains(geometry.paddingBox, geometry.paddingRadii, x, y) &&
      geometry.shadows.some(layer => !shadowHoleContainsArea(layer, x, y, x, y)));
  }

  function insetBackdropColors(el, st, area) {
    const coverage = backgroundBoxCoverage(el, st, "padding-box", area);
    if (coverage === "none") return [];
    const insets = visibleInsetShadows(st);
    if (!insets) return null;
    if (!insets.length) return [];
    const geometry = insetShadowGeometry(el, st, el.getBoundingClientRect(), insets);
    if (!geometry) return null;
    const colors = [];
    const { left, top, right, bottom } = area;
    for (const layer of geometry.shadows) {
      if (shadowHoleContainsArea(layer, left, top, right, bottom)) continue;
      const { hole, blurX, blurY, color } = layer;
      if (coverage !== "full" || Number(st.opacity) < 0.999 ||
          (hole && left < hole.right + blurX && right > hole.left - blurX &&
            top < hole.bottom + blurY && bottom > hole.top - blurY)) return null;
      colors.push(color);
      if (color.a >= 0.999) break;
    }
    return colors;
  }

  function insetSurfaceColor(el, st, rect, paint, layers) {
    if (!layers) return () => null;
    const insets = layers.filter(layer => layer.inset && layer.color.a > 0);
    if (!insets.length) return null;
    const geometry = insetShadowGeometry(el, st, rect, insets);
    if (!geometry) return () => null;
    const { paddingBox, paddingRadii, shadows } = geometry;
    const ordered = shadows.reverse();
    return (x, y) => {
      if (!roundedShapeContains(paddingBox, paddingRadii, x, y)) return paint;
      let color = paint;
      for (const layer of ordered) {
        if (shadowHoleContainsArea(layer, x, y, x, y)) continue;
        if (layer.hole && (layer.blurX || layer.blurY)) return null;
        color = composite(layer.color, color);
      }
      return color;
    };
  }

  function surfacePseudoCovers(owner, ownerStyle) {
    const covers = [];
    const stack = [{ el: owner, opacity: 1, known: true }];
    while (stack.length) {
      const { el, opacity, known } = stack.pop();
      const style = el === owner ? ownerStyle : getComputedStyle(el);
      if (style.display === "none" || style.contentVisibility === "hidden") continue;
      const alpha = el === owner ? opacity : opacity * Number(style.opacity);
      if (alpha <= 0) continue;
      const knownPaint = known && !hasUnresolvedCompositing(style);
      for (const name of ["::before", "::after"]) {
        const sample = pseudoCoverSampler(el, style, name);
        if (sample) covers.push({ sample, alpha, knownPaint });
      }
      const children = el.localName === "slot" && el.assignedNodes ?
        el.assignedNodes({ flatten: true }) : (el.shadowRoot || el).children;
      for (const child of children) {
        if (child.nodeType === Node.ELEMENT_NODE) stack.push({ el: child, opacity: alpha, known: knownPaint });
      }
    }
    return covers;
  }

  function inwardOutlineCover(el, st, rect) {
    const outline = outlinePaintLayer(st);
    if (!outline || outline.knockout) return null;
    const color = st.outlineStyle === "solid" ? outline.color : null;
    let clear = null;
    let orientable = el.getClientRects().length === 1 && el.offsetWidth > 0 && el.offsetHeight > 0;
    for (let ancestor = el; orientable && ancestor; ancestor = composedParentOf(ancestor)) {
      orientable = keepsCornerOrientation(ancestor === el ? st : getComputedStyle(ancestor));
    }
    if (orientable && (!st.cornerShape || st.cornerShape.split(" ").every(shape => shape === "round" || shape === "superellipse(1)"))) {
      rect ||= el.getBoundingClientRect();
      const scaleX = rect.width / el.offsetWidth;
      const scaleY = rect.height / el.offsetHeight;
      const radii = borderBoxRadii(st, rect, scaleX, scaleY);
      const depth = -parseFloat(st.outlineOffset);
      const hole = insetRect(rect, [depth * scaleY, depth * scaleX, depth * scaleY, depth * scaleX]);
      // Keep the original radii as a conservative bound on the outline's clear interior.
      if (radii) clear = (x, y) => roundedShapeContains(hole, radii, x, y);
    }
    return { color, alpha: outline.color.a, covers: (x, y) => !clear || !clear(x, y) };
  }

  function surfaceCoverTest(owner, st, rect, { backdrop, opacity }) {
    const ownerPath = new Set();
    for (let cur = owner; cur; cur = composedParentOf(cur)) ownerPath.add(cur);
    const covers = backdropLayers.flatMap(({ el, rect: coverRect }) => {
      if (ownerPath.has(el) || coverRect.left >= rect.right || coverRect.right <= rect.left ||
          coverRect.top >= rect.bottom || coverRect.bottom <= rect.top) return [];
      const style = getComputedStyle(el);
      const descendant = composedContains(owner, el);
      if (!descendant && style.pointerEvents !== "none") return [];
      const { colorClip, imageClips } = backgroundLayerInfo(style);
      const unresolvedClips = hasBackdropFilter(style) ? ["border-box"] : imageClips;
      const color = backgroundBoxes.includes(colorClip) ? parseRgba(style.backgroundColor) : null;
      if (!(color?.a > 0) && !unresolvedClips.length) return [];
      let coverOpacity = 1;
      let knownPaint = true;
      let common = el;
      for (; common && !ownerPath.has(common); common = composedParentOf(common)) {
        const cs = common === el ? style : getComputedStyle(common);
        coverOpacity *= Number(cs.opacity);
        knownPaint &&= !hasUnresolvedCompositing(cs);
      }
      // Shared group opacity applies after the cover and surface are composited.
      if (!descendant && (!common || opacity < effectiveComposedOpacity(common) * 0.999)) knownPaint = false;
      return coverOpacity > 0 ? [{
        el, rect: coverRect, style, colorClip, color, unresolvedClips, coverOpacity, descendant, knownPaint,
      }] : [];
    });
    const pseudoCovers = surfacePseudoCovers(owner, st);
    const inwardOutline = inwardOutlineCover(owner, st, rect);
    if (!covers.length && !pseudoCovers.length && !inwardOutline) return null;
    return (paint, x, y) => {
      const channels = ["r", "g", "b"];
      const contrast = paint && channels.map(k => paint[k] - backdrop[k]);
      const cancellation = [0, 0, 0];
      let transmission = 1;
      function includeCover(color, alpha) {
        transmission *= 1 - alpha;
        if (!contrast) return;
        // Bound how much contrast can be cancelled without assuming a paint order.
        for (const [i, k] of channels.entries()) {
          cancellation[i] += alpha * Math.max(0, Math.sign(contrast[i]) * (backdrop[k] - color[k]));
        }
      }
      for (const cover of covers) {
        const { el, rect, style, colorClip, color, unresolvedClips, coverOpacity, descendant, knownPaint } = cover;
        if (x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) continue;
        const unresolvedPaint = unresolvedClips.some(clip => backgroundContainsPoint(el, style, clip, x, y, true));
        if (!unresolvedPaint && (!(color?.a > 0) || !backgroundContainsPoint(el, style, colorClip, x, y, true))) continue;
        if (!descendant) {
          const order = nativePaintOrder(el, owner, owner, x, y);
          if (order === "unknown") return false;
          if (order !== "front") continue;
        } else if (el.getRootNode() === owner.getRootNode() && nativePaintOrder(el, owner, owner, x, y) === "absent") {
          continue;
        }
        if (!knownPaint || unresolvedPaint) return false;
        includeCover(color, color.a * coverOpacity);
      }
      for (const { sample, alpha, knownPaint } of pseudoCovers) {
        const cover = sample(x, y);
        if (!cover) continue;
        if (!knownPaint || !cover.color) return false;
        includeCover(cover.color, cover.alpha * alpha);
      }
      if (inwardOutline?.covers(x, y)) {
        if (!inwardOutline.color) return false;
        includeCover(inwardOutline.color, inwardOutline.alpha);
      }
      if (!contrast) return transmission === 1;
      return opacity * contrast.reduce((sum, diff, i) => sum + Math.max(0, Math.abs(diff) * transmission - cancellation[i]), 0) > 15;
    };
  }

  function surfaceBackgroundTest(owner, st, rect, { backdrop, opacity }, layers, coverTest) {
    const paint = composite(parseRgba(st.backgroundColor), backdrop);
    const insetColor = insetSurfaceColor(owner, st, rect, paint, layers);
    if (!insetColor && !coverTest) return null;
    return (x, y) => {
      const color = insetColor ? insetColor(x, y) : paint;
      if (!color) return false;
      return coverTest ? coverTest(color, x, y) : rgbDiff(color, backdrop) * opacity > 15;
    };
  }

  function shadowPaintShape(layer, rect, outerRadii, scaleX, scaleY) {
    const shape = spreadShadowShape(layer, rect, outerRadii, scaleX, scaleY, layer.spread);
    if (!shape) return null;
    const { radii, width, height, left, top, right, bottom } = shape;
    const blurX = layer.blur / 2 * scaleX;
    const blurY = layer.blur / 2 * scaleY;
    return {
      radii, minSide: Math.min(width, height), color: layer.color,
      sampleBox: { left: left - blurX, right: right + blurX, top: top - blurY, bottom: bottom + blurY },
      sampleRadii: radii.map(([rx, ry]) => rx > 0 && ry > 0 ? [rx + blurX, ry + blurY] : [0, 0]),
      blurBounds: layer.blur > 0 ? {
        left: left - 3 * blurX, right: right + 3 * blurX,
        top: top - 3 * blurY, bottom: bottom + 3 * blurY,
      } : null,
    };
  }

  function shadowSampleContrast(shadows, cornerLayer, backdrop, x, y) {
    let painted = backdrop;
    let withoutLayer = backdrop;
    // The first CSS shadow is painted on top. Composite starting at the back.
    for (let i = shadows.length - 1; i >= 0; i--) {
      const { blurBounds, sampleBox, sampleRadii, color } = shadows[i];
      if (i !== cornerLayer) {
        const bounds = blurBounds ?? sampleBox;
        if (x < bounds.left || x >= bounds.right || y < bounds.top || y >= bounds.bottom) continue;
        if (blurBounds) return 0;
        if (!pointInRoundedCorners(sampleBox, sampleRadii, x, y)) continue;
        withoutLayer = composite(color, withoutLayer);
      }
      painted = composite(color, painted);
    }
    return Math.min(rgbDiff(painted, backdrop), rgbDiff(painted, withoutLayer));
  }

  function isNonPillRadius(radius, minSide) {
    return radius > 0 && radius < minSide * 0.45;
  }

  function paintedShadowRadius(el, rect, { st, shadows, opacity }) {
    let radius = 0;
    for (const [index, { radii, minSide, color, sampleBox, sampleRadii }] of shadows.entries()) {
      for (const area of exposedShadowAreas(el, rect, sampleBox)) {
        const candidate = Math.min(...radii[area.corner]);
        if (candidate <= radius || !isNonPillRadius(candidate, minSide)) continue;
        const backdrop = surfaceBackdrop(el, area);
        if (!hasVisibleSurfaceColor(color, { backdrop, opacity })) continue;
        if ([0.25, 0.5, 0.75].some(fx => [0.25, 0.5, 0.75].some(fy => {
          const x = area.left + (area.right - area.left) * fx;
          const y = area.top + (area.bottom - area.top) * fy;
          if (!pointInRoundedCorners(sampleBox, sampleRadii, x, y)) return false;
          const contrast = shadowSampleContrast(shadows, index, backdrop, x, y) * opacity;
          return contrast > 15 && contrast * shadowSampleTransmission(el, rect, st, x, y) > 15;
        }))) radius = candidate;
      }
    }
    return radius;
  }

  function borderBoxRadii(st, rect, scaleX, scaleY) {
    const radii = [
      st.borderTopLeftRadius, st.borderTopRightRadius, st.borderBottomRightRadius, st.borderBottomLeftRadius,
    ].map(value => {
      const [x, y = x] = value.split(" ");
      return [
        parseFloat(x) * (x.endsWith("%") ? rect.width / 100 : scaleX),
        parseFloat(y) * (y.endsWith("%") ? rect.height / 100 : scaleY),
      ];
    });
    return radii.every(pair => pair.every(Number.isFinite)) ? fitCornerRadii(rect.width, rect.height, radii) : null;
  }

  function fitCornerRadii(width, height, radii) {
    const [tl, tr, br, bl] = radii;
    const overlapFactor = Math.min(1,
      width / Math.max(tl[0] + tr[0], bl[0] + br[0]),
      height / Math.max(tl[1] + bl[1], tr[1] + br[1]),
    );
    return radii.map(([x, y]) => [x * overlapFactor, y * overlapFactor]);
  }

  function insetCornerRadii(radii, [top, right, bottom, left]) {
    return radii.map(([x, y], index) => [
      Math.max(0, x - (index === 1 || index === 2 ? right : left)),
      Math.max(0, y - (index < 2 ? top : bottom)),
    ]);
  }

  function cardBorderTest(st, rect, radii, scaleX, scaleY, borders, coverTest) {
    if (!coverTest) return null;
    const insets = backgroundInsets(st, "padding-box").map((inset, i) => inset * (i % 2 ? scaleX : scaleY));
    const inner = insetRect(rect, insets);
    const innerRadii = insetCornerRadii(radii, insets);
    return (x, y, corner) => !roundedShapeContains(inner, innerRadii, x, y) &&
      coverTest(borders[corner].contrastColor, x, y) && coverTest(borders[(corner + 3) % 4].contrastColor, x, y);
  }

  function cardPaintCandidate(el, st, rect) {
    if (!el.matches("article,section,div,aside,a,li,details,figure,dl,form") ||
        rect.width < 120 || rect.height < 60 ||
        !isComposedVisible(el, true) || hasComposedAncestor(el, nonCardContexts) ||
        el.matches('[role~="textbox"], [role~="searchbox"], [role~="combobox"], [role~="button"], [role~="status"], [role~="alert"], [role~="log"], [contenteditable=true], [contenteditable=""]') ||
        st.borderImageSource !== "none" || (st.cornerShape && !st.cornerShape.split(" ").every(shape => shape === "round" || shape === "superellipse(1)"))) return null;

    const paddingTop = parseFloat(st.paddingTop);
    const paddingBottom = parseFloat(st.paddingBottom);
    if (el.clientHeight - paddingTop - paddingBottom <= 1) return null;
    const hasPadding = s => Math.max(parseFloat(s.paddingTop), parseFloat(s.paddingBottom),
      parseFloat(s.paddingLeft), parseFloat(s.paddingRight)) >= 8;
    if (!hasPadding(st) && !(
      /hidden|clip/.test(st.overflow) && Array.from(el.children).some(child => {
        const style = getComputedStyle(child);
        return !["absolute", "fixed"].includes(style.position) && hasPadding(style);
      })
    )) return null;
    const context = surfacePaintContext(el, rect);
    const layers = parseBoxShadowLayers(st.boxShadow, st.color);
    const shadowLayers = (layers || []).filter(layer => !layer.inset && layer.color.a > 0);
    const { background, borders } = surfacePaint(st, context);
    const outerBorder = borders.every(border => border.visible);
    const surface = outerBorder || background;
    if (!surface && !shadowLayers.length) return null;

    const pageHeight = document.documentElement.scrollHeight - window.scrollY;
    if (!clipRectToVisibleViewport(el, rect, { pageHeight })) return null;
    for (let ancestor = el; ancestor; ancestor = composedParentOf(ancestor)) {
      const style = ancestor === el ? st : getComputedStyle(ancestor);
      if (!keepsCornerOrientation(style)) return null;
      if (style.clipPath !== "none" || style.clip !== "auto") return null;
    }

    const scaleX = rect.width / el.offsetWidth;
    const scaleY = rect.height / el.offsetHeight;
    const insets = outerBorder || !background ? [0, 0, 0, 0] : backgroundInsets(st, background, borders)
      .map((inset, index) => inset * (index % 2 ? scaleX : scaleY));
    const paintBox = insetRect(rect, insets);
    const paintMinSide = Math.min(paintBox.right - paintBox.left, paintBox.bottom - paintBox.top);
    const radii = borderBoxRadii(st, rect, scaleX, scaleY);
    if (!radii) return null;
    const shadows = shadowLayers.map(layer => shadowPaintShape(layer, rect, radii, scaleX, scaleY)).filter(Boolean);
    const surfaceRadii = insetCornerRadii(radii, insets);
    if (!outerBorder && background === "border-box") {
      // Stripe thickness is unspecified. Do not count the underlying curve at an affected corner.
      for (let corner = 0; corner < surfaceRadii.length; corner++) {
        if (borders[corner].doublePaint || borders[(corner + 3) % 4].doublePaint) surfaceRadii[corner] = [0, 0];
      }
    }
    const coverTest = surface ? surfaceCoverTest(el, st, rect, context) : null;
    const acceptsPaint = outerBorder ? cardBorderTest(st, rect, radii, scaleX, scaleY, borders, coverTest) :
      background ? surfaceBackgroundTest(el, st, rect, context, layers, coverTest) : null;
    return { st, paintBox, paintMinSide, radii: surfaceRadii,
      surface, shadows, opacity: context.opacity, hasClearBackdrop: context.hasClearBackdrop, acceptsPaint };
  }

  function paintedCardRadius(el, rect, candidate) {
    const { paintBox, paintMinSide, radii, surface, acceptsPaint, hasClearBackdrop } = candidate;
    const visible = clipRectToVisibleViewport(el, rect);
    if (!visible) return 0;
    const surfaceRadius = surface ? Math.max(...radii.map(([rx, ry], index) => {
      const radius = Math.min(rx, ry);
      if (!isNonPillRadius(radius, paintMinSide)) return 0;
      if (!isVisibleCardCorner(el, paintBox, visible, index, rx, ry, acceptsPaint, hasClearBackdrop)) return 0;
      return radius;
    })) : 0;
    return Math.max(surfaceRadius, paintedShadowRadius(el, rect, candidate));
  }

  function hasOversizedCardCorner({ surface, radii, paintMinSide, shadows }, maxAllowedPx) {
    const exceeds = (corners, minSide) => corners.some(([rx, ry]) => {
      const radius = Math.min(rx, ry);
      return isNonPillRadius(radius, minSide) && radius > maxAllowedPx && Math.round(radius) > maxAllowedPx;
    });
    return (surface && exceeds(radii, paintMinSide)) ||
      shadows.some(shadow => exceeds(shadow.radii, shadow.minSide));
  }

  function addCardRadiusFinding(findings, el, radiusPx, maxAllowedPx) {
    if (radiusPx <= maxAllowedPx || Math.round(radiusPx) <= maxAllowedPx) return;
    findings.push({
      code: "AI_SLOP_PATTERN",
      severity: "warn",
      target: targetMeta(el),
      measured: { pattern: "oversized-card-radius", radiusPx: Math.round(radiusPx), maxAllowedPx },
      cause: "Painted card corner radius " + Math.round(radiusPx) + "px exceeds contract max " + maxAllowedPx + "px",
    });
  }

  function sampleDeferredCardCorners(cards, findings, maxAllowedPx) {
    if (!cards.length) return;
    const original = { left: window.scrollX, top: window.scrollY, behavior: "instant" };
    const originalCovers = clickThroughCovers;
    const originalBackdropLayers = backdropLayers;
    const originalGlyphPaintLayers = glyphPaintLayers;
    const originalPseudoBackdrops = pseudoBackdropCache;
    const deadline = performance.now() + 120;
    cards.sort((a, b) => a.top - b.top);
    try {
      for (const { el } of cards) {
        if (performance.now() >= deadline) break;
        let rect = el.getBoundingClientRect();
        if (rect.top >= window.innerHeight || rect.bottom <= 0) {
          const previousY = window.scrollY;
          window.scrollTo({ ...original, top: previousY + rect.top - window.innerHeight / 4 });
          if (window.scrollY !== previousY) {
            clickThroughCovers = originalCovers.map(cover => ({ ...cover, rect: cover.el.getBoundingClientRect() }));
            const decorationCache = new WeakMap();
            backdropLayers = originalBackdropLayers.map(layer => {
              const rect = layer.el.getBoundingClientRect();
              let textEffectAreas = layer.textEffectAreas;
              if (textEffectAreas?.length !== 0) {
                const st = getComputedStyle(layer.el);
                textEffectAreas = directTextEffectAreas(layer.el, st, rect, appliedTextDecorations(layer.el, decorationCache, st));
              }
              return { ...layer, rect, textEffectAreas };
            });
            glyphPaintLayers = originalGlyphPaintLayers.map(({ el }) => directGlyphPaintLayer(el, getComputedStyle(el))).filter(Boolean);
            pseudoBackdropCache = new WeakMap();
            rect = el.getBoundingClientRect();
          }
        }
        const candidate = cardPaintCandidate(el, getComputedStyle(el), rect);
        if (candidate) addCardRadiusFinding(findings, el, paintedCardRadius(el, rect, candidate), maxAllowedPx);
      }
    } finally {
      if (window.scrollX !== original.left || window.scrollY !== original.top) window.scrollTo(original);
      clickThroughCovers = originalCovers;
      backdropLayers = originalBackdropLayers;
      glyphPaintLayers = originalGlyphPaintLayers;
      pseudoBackdropCache = originalPseudoBackdrops;
    }
  }

  function readLinearStops(image) {
    const legacy = image.startsWith("-webkit-gradient(");
    if (!legacy && !image.startsWith("linear-gradient(")) return null;
    const values = splitCssLayers(image.slice(image.indexOf("(") + 1, -1));
    let angle = 180;
    if (legacy) {
      if (values.shift() !== "linear") return null;
      const from = values.shift();
      const to = values.shift();
      if ((from === "left top" || from === "0% 0%") && (to === "right top" || to === "100% 0%")) {
        angle = 90;
      } else {
        return null;
      }
    } else {
      const directions = { "to top": 0, "to right": 90, "to bottom": 180, "to left": 270 };
      if (Object.hasOwn(directions, values[0])) {
        angle = directions[values.shift()];
      } else if (/^-?[\\d.]+deg$/.test(values[0])) {
        angle = parseFloat(values.shift());
      }
    }
    const stops = [];
    const colorStop = /^(rgba?\\([^()]+\\)|#[0-9a-f]{3,8})(?:\\s+(-?[\\d.]+)%(?:\\s+(-?[\\d.]+)%)?)?$/i;
    for (const value of values) {
      if (legacy) {
        const endpoint = value.match(/^(from|to)\\((.+)\\)$/);
        const stop = value.match(/^color-stop\\(\\s*([\\d.]+)(%?),\\s*(.+)\\)$/);
        const color = endpoint ? parseRgba(endpoint[2]) : stop ? parseRgba(stop[3]) : null;
        if (!color || color.a < 0.999) return null;
        stops.push({ color, t: endpoint ? Number(endpoint[1] === "to") : Number(stop[1]) / (stop[2] ? 100 : 1) });
      } else {
        const match = value.match(colorStop);
        if (!match) return null;
        const color = parseRgba(match[1]);
        if (!color || color.a < 0.999) return null;
        stops.push({ color, t: match[2] === undefined ? null : Number(match[2]) / 100 });
        if (match[3] !== undefined) stops.push({ color, t: Number(match[3]) / 100 });
      }
    }
    if (stops.length < 2) return null;
    if (stops[0].t === null) stops[0].t = 0;
    if (stops[stops.length - 1].t === null) stops[stops.length - 1].t = 1;
    let previous = 0;
    for (let i = 1; i < stops.length; i++) {
      if (stops[i].t === null) continue;
      const start = stops[previous].t;
      const end = Math.max(start, stops[i].t);
      for (let j = previous + 1; j <= i; j++) stops[j].t = start + (end - start) * (j - previous) / (i - previous);
      previous = i;
    }
    return { radians: angle * Math.PI / 180, stops };
  }

  function headingInkCover(heading, owner, x, y, fromClippedBackground) {
    // Null is a clear sample. Undefined means the text is hidden or the covering paint is unresolved.
    const hit = deepElementFromPoint(x, y);
    if (!hit || !composedContains(owner, hit)) return undefined;
    let cover = null;
    const addCover = (el, style) => {
      if (isIntrinsicPainter(el) || nonBackgroundPaintMayCoverPoint(el, style, x, y)) return false;
      let alpha = backgroundOpacityAtPoint(el, style, x, y, true);
      if (alpha <= 0) return true;
      if (cover || style.backgroundImage !== "none") return false;
      for (let cur = el; cur && !composedContains(cur, owner); cur = composedParentOf(cur)) {
        const cs = cur === el ? style : getComputedStyle(cur);
        if (hasUnresolvedCompositing(cs)) return false;
        alpha *= Number(cs.opacity);
      }
      if (alpha >= 0.999) return false;
      if (alpha > 0) cover = { ...parseRgba(style.backgroundColor), a: alpha };
      return true;
    };
    let withinOwner = true;
    for (let el = hit; el; el = composedParentOf(el)) {
      if (el === owner) withinOwner = false;
      const style = getComputedStyle(el);
      if (Number(style.opacity) > 0) {
        const outline = inwardOutlineCover(el, style);
        if (outline?.covers(x, y)) {
          if (!outline.color || outline.alpha >= 0.999 || cover || effectiveComposedOpacity(el) < 0.999) return undefined;
          cover = { ...outline.color, a: outline.alpha };
        }
        if (pseudoCoverOpacity(el, style, "::before", x, y) > 0 || pseudoCoverOpacity(el, style, "::after", x, y) > 0) return undefined;
        if (withinOwner && !addCover(el, style)) return undefined;
      }
      if (el === heading) break;
    }
    const sample = { left: x - 0.02, top: y - 0.02, right: x + 0.02, bottom: y + 0.02 };
    for (const { el, bounds, overflow } of glyphPaintLayers) {
      if (!textPaintMayReach(el, bounds, sample) || composedContains(el, owner)) continue;
      const order = nativePaintOrder(el, owner, hit, x, y);
      if (order === "front" || order === "unknown" || (order === "absent" && textPaintMayReach(el, overflow, sample))) return undefined;
    }
    for (const { el, rect, textEffectAreas } of backdropLayers) {
      if (el !== owner && textPaintMayReach(el, textEffectAreas, sample, "other")) return undefined;
      if (textPaintMayReach(el, textEffectAreas, sample, "under-text")) {
        const decoratesOwner = composedContains(el, owner);
        // An owner's underline is under its glyph fill, but can paint over its text-clipped background.
        if (decoratesOwner ? fromClippedBackground : decorationMayPaintOverInk(el, rect, heading, owner, hit, x, y)) return undefined;
      }
      if (x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom || composedContains(el, hit)) continue;
      const style = getComputedStyle(el);
      if (style.pointerEvents !== "none" ||
          (!isIntrinsicPainter(el) && !nonBackgroundPaintMayCoverPoint(el, style, x, y) && backgroundOpacityAtPoint(el, style, x, y, true) <= 0)) continue;
      const order = nativePaintOrder(el, owner, hit, x, y);
      if (order === "unknown" || (order === "front" && !addCover(el, style))) return undefined;
    }
    return cover;
  }

  function gradientColorAt(stops, t) {
    const index = stops.findIndex(stop => t < stop.t);
    if (index === 0 || index === -1) return stops[index === 0 ? 0 : stops.length - 1].color;
    const before = stops[index - 1];
    const after = stops[index];
    const f = (t - before.t) / (after.t - before.t);
    return {
      r: before.color.r + (after.color.r - before.color.r) * f,
      g: before.color.g + (after.color.g - before.color.g) * f,
      b: before.color.b + (after.color.b - before.color.b) * f,
      a: 1,
    };
  }

  const inkChannels = ["r", "g", "b"];

  function textClippedInsetPaint({ el, style }, box) {
    return style.boxShadow.includes("inset") ? insetBackdropColors(el, style, rectFromTextBox(box)) : [];
  }

  function textClippedInk(fill, color, insets) {
    // Inset shadows paint above the clipped background and below the text fill.
    // The backdrop already includes the shadows, so retain the clipped paint's alpha.
    const ink = insets.reduceRight((base, shadow) => composite(shadow, base), { ...color, a: 1 });
    return composite(fill, { ...ink, a: color.a });
  }

  function gradientInksAtRun(layer, owner, fragments, fill) {
    const { el, style } = layer;
    if (splitCssLayers(style.backgroundImage).length !== 1) return [];
    const firstLayer = value => splitCssLayers(value)[0];
    if (firstLayer(style.backgroundBlendMode || "normal") !== "normal" ||
        !["0% 0%", "0px 0px"].includes(firstLayer(style.backgroundPosition)) ||
        !["auto", "auto auto"].includes(firstLayer(style.backgroundSize)) || firstLayer(style.backgroundAttachment) !== "scroll" ||
        firstLayer(style.backgroundOrigin) !== "padding-box" || !el.offsetWidth || !el.offsetHeight || el.getClientRects().length !== 1) return [];
    for (let current = owner; current; current = composedParentOf(current)) {
      const cs = current === el ? style : getComputedStyle(current);
      if (cs.transform !== "none" || !keepsCornerOrientation(cs)) return [];
    }
    const gradient = readLinearStops(style.backgroundImage);
    if (!gradient) return [];
    const { radians, stops } = gradient;
    const rect = el.getBoundingClientRect();
    const scaleX = rect.width / el.offsetWidth;
    const scaleY = rect.height / el.offsetHeight;
    const dx = Math.sin(radians);
    const dy = -Math.cos(radians);
    const length = Math.abs(dx) * el.clientWidth + Math.abs(dy) * el.clientHeight;
    if (!(length > 0 && scaleX > 0 && scaleY > 0)) return [];
    return fragments.map(({ box, cover }) => {
      const inks = [];
      const insetPaint = textClippedInsetPaint(layer, box);
      if (!insetPaint) return { box, inks };
      const left = (box.x - rect.left) / scaleX - el.clientLeft;
      const right = left + box.width / scaleX;
      const top = (box.y - rect.top) / scaleY - el.clientTop;
      const bottom = top + box.height / scaleY;
      if (right <= 0 || left >= el.clientWidth || bottom <= 0 || top >= el.clientHeight) return { box, inks };
      const project = (x, y) => 0.5 + (dx * (x - el.clientWidth / 2) + dy * (y - el.clientHeight / 2)) / length;
      const positions = [project(left, top), project(left, bottom), project(right, top), project(right, bottom)];
      const first = Math.min(...positions);
      const last = Math.max(...positions);
      const colors = [gradientColorAt(stops, first), gradientColorAt(stops, last),
        ...stops.filter(stop => stop.t >= first && stop.t <= last).map(stop => stop.color)];
      const bound = fn => textClippedInk(fill, {
        ...Object.fromEntries(inkChannels.map(k => [k, fn(...colors.map(color => color[k]))])), a: 1,
      }, insetPaint);
      // Bound the entire fragment instead of using individual colors that could lie in a glyph gap.
      inks.push({ color: bound(Math.min), high: bound(Math.max), cover });
      return { box, inks };
    });
  }

  function rectFromTextBox({ x, y, width, height }) {
    return { left: x, top: y, right: x + width, bottom: y + height };
  }

  function* headingInkSamplePoints(box) {
    for (const fx of [0.15, 0.5, 0.85]) {
      for (const fy of [0.25, 0.5, 0.75]) yield [box.x + box.width * fx, box.y + box.height * fy];
    }
  }

  function consistentGlyphCover(boxes, coverAt) {
    let cover;
    for (const box of boxes) {
      for (const [x, y] of headingInkSamplePoints(box)) {
        const at = coverAt(x, y);
        if (at === undefined) return undefined;
        if (cover === undefined) cover = at;
        else if (at !== cover && (!at || !cover || at.a !== cover.a || rgbDiff(at, cover) > 0)) return undefined;
      }
    }
    return cover;
  }

  function headingGlyphFragments(node, owner, style, range, graphemes, gradient, coverAt) {
    const tracking = Math.max(0, parseFloat(style.letterSpacing) || 0);
    const horizontal = style.writingMode === "horizontal-tb";
    const start = horizontal ? "left" : "top";
    const end = horizontal ? "right" : "bottom";
    let spacing = tracking;
    if (spacing) {
      for (let el = owner; el; el = composedParentOf(el)) {
        if (!keepsCornerOrientation(el === owner ? style : getComputedStyle(el))) return [];
      }
      const rect = owner.getBoundingClientRect();
      const size = horizontal ? owner.offsetWidth : owner.offsetHeight;
      if (size) spacing *= (rect[end] - rect[start]) / size;
    }
    const fragments = [];
    for (const { segment, index } of graphemes.segment(node.nodeValue)) {
      if (!/[\\p{L}\\p{N}]/u.test(segment)) continue;
      range.setStart(node, index);
      range.setEnd(node, index + segment.length);
      const rects = Array.from(range.getClientRects(), rectFromTextBox);
      let caretStart;
      let caretEnd;
      if (spacing && horizontal && style.direction === "ltr") {
        range.collapse(true);
        caretStart = range.getBoundingClientRect().left;
        range.setStart(node, index + segment.length);
        range.collapse(true);
        caretEnd = range.getBoundingClientRect().left;
      }
      for (const rect of rects) {
        const footprints = [rect];
        if (spacing) {
          if (rect[end] - rect[start] - spacing < 1) continue;
          footprints[0] = { ...rect, [end]: rect[end] - spacing };
          // Bidi and vertical runs are not guaranteed to put tracking on the same edge.
          if (!(Math.abs(caretStart - rect.left) <= 1.5 && Math.abs(caretEnd - rect.right) <= 1.5)) {
            footprints.push({ ...rect, [start]: rect[start] + spacing });
          }
        }
        const visible = footprints.map(footprint => {
          const box = clipRectToVisibleViewport(owner, footprint, { includeSelf: true, minimumSize: 1 });
          if (!box) return null;
          if (gradient) {
            return box.width >= footprint.right - footprint.left - 0.01 &&
              box.height >= footprint.bottom - footprint.top - 0.01 ? box : null;
          }
          if (boxContainsPoint(box, (footprint.left + footprint.right) / 2, (footprint.top + footprint.bottom) / 2)) return box;
          return null;
        });
        if (visible.includes(null)) continue;
        const cover = consistentGlyphCover(visible, coverAt);
        if (cover === undefined) continue;
        const box = visible.length === 1 ? visible[0] : clipRectToVisibleViewport(owner, rect, { includeSelf: true });
        if (box) fragments.push({ box, cover });
      }
    }
    return fragments;
  }

  function paintedHeadingRuns(heading) {
    const range = document.createRange();
    const runs = [];
    const queue = [heading];
    let graphemes;
    while (queue.length) {
      const node = queue.pop();
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.matches("script, style, template, [data-kiku-ignore]")) continue;
        const children = node.tagName === "SLOT" && node.assignedNodes().length
          ? node.assignedNodes()
          : (node.shadowRoot || node).childNodes;
        for (let i = children.length - 1; i >= 0; i--) queue.push(children[i]);
        continue;
      }
      if (node.nodeType !== Node.TEXT_NODE || !(node.nodeValue || "").trim()) continue;
      const owner = composedParentOf(node);
      if (!owner) continue;
      const style = getComputedStyle(owner);
      if (style.visibility !== "visible") continue;

      const fill = parseRgba(style.webkitTextFillColor || style.color);
      if (!fill) continue;
      let opacity = 1;
      let textBackground = null;
      let unresolvedPaint = hasTextPaintEffects(style);
      let receivesLineThrough = true;
      const fontSize = parseFloat(style.fontSize);
      let boxOwner = owner;
      let current = owner;
      let ignored = false;
      while (current) {
        const cs = current === owner ? style : getComputedStyle(current);
        if (cs.display === "none" || cs.contentVisibility === "hidden") {
          opacity = 0;
          break;
        }
        if (current.hasAttribute("data-kiku-ignore")) {
          ignored = true;
          break;
        }
        if (getComputedStyle(boxOwner).display === "contents" && cs.display !== "contents") boxOwner = current;
        opacity *= Number(cs.opacity);
        unresolvedPaint ||= Boolean(hasUnresolvedCompositing(cs));
        if (receivesLineThrough) {
          unresolvedPaint ||= textDecorationBands(cs).some(band => band.line === "line-through" && substantialTextDecoration(band, fontSize));
          receivesLineThrough = receivesAncestorDecoration(cs);
        }
        if (fill.a < 0.95 && !textBackground && cs.visibility === "visible" &&
            (cs.backgroundClip || cs.webkitBackgroundClip || "").includes("text")) {
          const color = parseRgba(cs.backgroundColor);
          if (cs.backgroundImage !== "none" || color?.a > 0.05) {
            textBackground = { el: current, style: cs, color };
          }
        }
        current = composedParentOf(current);
      }
      if (ignored || opacity <= 0.05) continue;

      if (!textBackground && fill.a * opacity <= 0.05) continue;
      const coverAt = (x, y) => headingInkCover(heading, boxOwner, x, y, textBackground !== null);
      if (typeof Intl.Segmenter !== "function") return [];
      graphemes ||= new Intl.Segmenter(undefined, { granularity: "grapheme" });
      const gradient = Boolean(textBackground && textBackground.style.backgroundImage !== "none");
      const fragments = headingGlyphFragments(node, owner, style, range, graphemes, gradient, coverAt);
      if (!fragments.length) continue;
      if (unresolvedPaint) return [];

      let samples;
      if (gradient) {
        samples = gradientInksAtRun(textBackground, boxOwner, fragments, fill);
        if (!samples.some(sample => sample.inks.length)) return [];
      } else {
        samples = fragments.flatMap(({ box, cover }) => {
          const insetPaint = textBackground ? textClippedInsetPaint(textBackground, box) : [];
          if (!insetPaint) return [];
          const color = textBackground?.color ? textClippedInk(fill, textBackground.color, insetPaint) : fill;
          return [{ box, inks: [{ color, cover }] }];
        });
      }
      for (const { box, inks: colors } of samples) {
        if (!colors.some(({ color }) => color.a * opacity > 0.05)) continue;
        const backdrop = paintedBackdrop(boxOwner, rectFromTextBox(box), owner, true, heading);
        if (!backdrop) return [];
        const uncoveredInks = [];
        for (const { color, high: upperColor = color, cover } of colors) {
          if (color.a * opacity <= 0.05) continue;
          const lowInk = composite({ ...color, a: color.a * opacity }, backdrop);
          const highInk = upperColor === color ? lowInk : composite({ ...upperColor, a: upperColor.a * opacity }, backdrop);
          if (!cover) {
            if (minimumInkContrast(lowInk, highInk, backdrop) > (upperColor === color ? 0 : 15)) {
              uncoveredInks.push({ low: lowInk, high: highInk });
            }
            continue;
          }
          const low = composite(cover, lowInk);
          const high = composite(cover, highInk);
          const coveredBackdrop = composite(cover, backdrop);
          if (minimumInkContrast(low, high, coveredBackdrop) > 15) {
            runs.push({ owner, style, backdrop: coveredBackdrop, box, inks: [{ low, high }], text: node.nodeValue });
          }
        }
        if (uncoveredInks.length) runs.push({ owner, style, backdrop, box, inks: uncoveredInks, text: node.nodeValue });
      }
    }
    return runs;
  }

  function minimumInkContrast(low, high, backdrop) {
    return inkChannels.reduce((sum, k) => sum + Math.max(0, low[k] - backdrop[k], backdrop[k] - high[k]), 0);
  }

  function definitelyDifferentInks(a, b) {
    if ((luminance(a.low) + 0.05) / (luminance(b.high) + 0.05) >= 1.5 ||
        (luminance(b.low) + 0.05) / (luminance(a.high) + 0.05) >= 1.5) return true;
    // Each difference between two channels has its own low and high bound.
    return [["r", "g"], ["r", "b"], ["g", "b"]].some(([j, k]) =>
      (a.low[j] - a.high[k]) - (b.high[j] - b.low[k]) >= 48 ||
      (b.low[j] - b.high[k]) - (a.high[j] - a.low[k]) >= 48);
  }

  function hasSplitHeadingColor(heading, runs) {
    const words = runs.filter(({ owner, text, style }) =>
      /[\\p{L}\\p{N}]/u.test(text) &&
      !["super", "sub"].includes(style.verticalAlign) &&
      !hasComposedAncestor(owner, "sup, sub, small, button, input, select, textarea, kbd, [role=button]") &&
      !(hasComposedAncestor(owner, "a[href]") && style.textDecorationLine.includes("underline")),
    );
    const maxSize = Math.max(0, ...words.map(({ style }) => parseFloat(style.fontSize)));
    const inks = [];
    for (const { owner, style, backdrop, box, inks: runInks } of words) {
      if (parseFloat(style.fontSize) < maxSize * 0.8) continue;
      const headingBackdrop = owner === heading ? backdrop : paintedBackdrop(heading, rectFromTextBox(box));
      if (!headingBackdrop || rgbDiff(backdrop, headingBackdrop) > 15) continue;
      for (const ink of runInks) {
        if (inks.some(prev => rgbDiff(prev.backdrop, backdrop) <= 15 && definitelyDifferentInks(prev.ink, ink))) return true;
        if (!inks.some(prev => rgbDiff(prev.backdrop, backdrop) === 0 &&
            rgbDiff(prev.ink.low, ink.low) === 0 && rgbDiff(prev.ink.high, ink.high) === 0)) {
          inks.push({ ink, backdrop });
        }
      }
    }
    return false;
  }

  function centeredHero(heading, runs) {
    if (!runs.length || hasComposedAncestor(heading, 'nav, aside, footer, form, table, dialog, [popover], [role~="dialog"], [role~="alertdialog"], [role~="menu"], [role~="table"], [role~="complementary"]')) return null;
    const hero = heading.closest("header") || composedParentOf(heading);
    if (!hero) return null;
    const parent = composedParentOf(heading);
    if (!getComputedStyle(heading).textAlign.includes("center") &&
        !(parent && /grid|flex/.test(getComputedStyle(parent).display))) return null;
    const bounds = hero.getBoundingClientRect();
    if (bounds.width < window.innerWidth * 0.5) return null;
    const lines = [];
    for (const { box } of runs) {
      const centerY = box.y + box.height / 2;
      const line = lines.find(line => Math.abs(line.centerY - centerY) < box.height / 3);
      if (line) {
        line.left = Math.min(line.left, box.x);
        line.right = Math.max(line.right, box.x + box.width);
      } else {
        lines.push({ centerY, left: box.x, right: box.x + box.width });
      }
    }
    return lines.every(line => {
      const left = line.left - bounds.left;
      const right = bounds.right - line.right;
      return Math.min(left, right) >= 12 && Math.abs(left - right) <= 12;
    }) ? hero : null;
  }

  function clearComplexTextMask() {
    for (let i = complexMaskSaved.length - 1; i >= 0; i--) {
      const rec = complexMaskSaved[i];
      try {
        for (const [prop, val, prio] of rec.props) {
          if (val) rec.el.style.setProperty(prop, val, prio);
          else rec.el.style.removeProperty(prop);
        }
      } catch {}
    }
    complexMaskSaved = [];
  }

  function setComplexTextMask(ids) {
    clearComplexTextMask();
    const propsToMask = ["-webkit-text-fill-color", "text-decoration-color", "caret-color"];
    for (const id of ids) {
      const el = complexMaskElements.get(id);
      if (!el || !el.style) continue;
      const saved = [];
      for (const prop of propsToMask) {
        saved.push([prop, el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)]);
        el.style.setProperty(prop, "transparent", "important");
      }
      complexMaskSaved.push({ el, props: saved });
    }
    return new Promise((r) => requestAnimationFrame(() => r(null)));
  }

  function getGlyphRunRects(el, st) {
    const rects = [];
    const fontSize = parseFloat(st.fontSize) || 16;
    const letterSpacing = parseFloat(st.letterSpacing) || 0;
    const maxChunkChars = letterSpacing > fontSize * 0.4 ? 1 : 5;
    const MAX_RUNS = 24;
    for (const node of el.childNodes) {
      if (node.nodeType !== 3) continue;
      const text = node.textContent || "";
      if (!text.trim()) continue;
      const wordRe = /\\S+/g;
      let m;
      while ((m = wordRe.exec(text)) !== null) {
        const word = m[0];
        const base = m.index;
        // Split long words / CJK runs into compact glyph chunks so each rect tightly bounds visible glyphs.
        let offset = 0;
        const cps = Array.from(word);
        for (let ci = 0; ci < cps.length && rects.length < MAX_RUNS; ci += maxChunkChars) {
          const sliceStr = cps.slice(ci, ci + maxChunkChars).join("");
          const start = base + offset;
          const end = start + sliceStr.length;
          offset += sliceStr.length;
          const range = document.createRange();
          range.setStart(node, start);
          range.setEnd(node, end);
          for (const r of range.getClientRects()) {
            if (r.width >= 3 && r.height >= 4) {
              rects.push(r);
              if (rects.length >= MAX_RUNS) break;
            }
          }
        }
        if (rects.length >= MAX_RUNS) break;
      }
      if (rects.length >= MAX_RUNS) break;
    }
    return rects;
  }

  function scanGeometry(opts) {
    clickThroughCovers = [];
    backdropLayers = [];
    glyphPaintLayers = [];
    pseudoBackdropCache = new WeakMap();
    const root = opts?.rootSelector ? queryComposedSelector(opts.rootSelector) : document.body;
    if (!root) {
      return { findings: [], suppressedCount: 0, skippedComplexBackgroundCount: 0, complexCandidates: [], antiHackCounts: { ignore: 0, allowOverflow: 0 } };
    }
    const reflowOnly = Boolean(opts?.reflowOnly);
    const collectComplex = !reflowOnly && Boolean(opts?.collectComplexCandidates);
    if (collectComplex) {
      clearComplexTextMask();
      complexMaskElements.clear();
    }
    const complexCandidates = [];
    const MAX_COMPLEX_CANDIDATES = 24;
    const isMobile = Boolean(opts?.isMobile);
    const normalMin = opts?.normalTextMin ?? 4.5;
    const largeMin = opts?.largeTextMin ?? 3.0;
    const skipDocScroll = Boolean(opts?.rootSelector);
    const clipStop = skipDocScroll ? root : null;
    const contrastOnly = !reflowOnly && Boolean(opts?.contrastOnly);
    const aesthetics = reflowOnly ? undefined : opts?.aesthetics;

    const findings = [];
    let suppressedCount = 0;
    let skippedComplexBackgroundCount = 0;

    // 1. Horizontal scroll
    const scrollTol = reflowOnly ? 2 : 1;
    if (!contrastOnly && !skipDocScroll && document.documentElement.scrollWidth > window.innerWidth + scrollTol) {
      let culprit = document.body;
      let maxRight = window.innerWidth;
      for (const el of document.querySelectorAll("body *")) {
        if (!isVisible(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.right <= maxRight + 1) continue;
        const { clipRight, clipLeft } = clipBounds(el, false);
        const right = Math.min(r.right, clipRight);
        if (right > maxRight + 1 && right > Math.max(r.left, clipLeft)) {
          maxRight = right;
          culprit = el;
        }
      }
      findings.push({
        code: "HORIZONTAL_SCROLL",
        severity: "error",
        target: targetMeta(culprit),
        measured: {
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          overflowPx: Math.round(document.documentElement.scrollWidth - window.innerWidth),
        },
        cause: "Content exceeds viewport width causing horizontal page scroll",
      });
    }

    const allEls = [];
    let hasShadow = Boolean(
      typeof ShadowRoot !== "undefined" &&
      typeof root?.getRootNode === "function" &&
      root.getRootNode() instanceof ShadowRoot
    );
    {
      const queue = [];
      if (opts?.rootSelector && root && root.nodeType === 1) {
        allEls.push(root);
        if (root.shadowRoot) {
          hasShadow = true;
          if (isComposedVisible(root)) queue.push(root.shadowRoot);
        }
      }
      queue.push(root);
      while (queue.length > 0) {
        const curRoot = queue.shift();
        for (const node of curRoot.querySelectorAll("*")) {
          allEls.push(node);
          if (node.shadowRoot) {
            hasShadow = true;
            if (isComposedVisible(node)) queue.push(node.shadowRoot);
          }
        }
      }
    }
    const hasAncestor = (el, sel) => (hasShadow ? hasComposedAncestor(el, sel) : Boolean(el.closest(sel)));
    if (!contrastOnly && !skipDocScroll && opts?.mode !== "component" && aesthetics?.enabled &&
        (aesthetics.disallowSplitColorHeading || aesthetics.disallowCenteredHero ||
          typeof aesthetics.maxCardBorderRadiusPx === "number" || typeof aesthetics.maxBadgesPerViewport === "number")) {
      clickThroughCovers = collectClickThroughCovers(allEls);
      const { layers, glyphs } = collectBackdropLayers(allEls);
      backdropLayers = layers;
      glyphPaintLayers = glyphs;
    }
    const textBoxes = [];
    const interactiveSelectors = 'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"], [role="menuitem"], [role="switch"]';
    const tapTargets = new Map();
    if (isMobile && !contrastOnly && !reflowOnly) {
      const modal = Array.from(document.querySelectorAll('dialog:modal, [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]'))
        .filter(el => isVisible(el) && !el.closest('[inert], [aria-hidden="true"]')).at(-1);
      // A component-scoped scan still has to account for neighboring targets outside its scope.
      for (const el of document.querySelectorAll(interactiveSelectors)) {
        if ((modal && !modal.contains(el)) || el.closest('[inert], :disabled, [aria-disabled="true"]') ||
            getComputedStyle(el).pointerEvents === "none" || !isVisible(el)) continue;
        tapTargets.set(el, el.getBoundingClientRect());
      }
    }
    function isInlineProseLink(el, st, rect) {
      if (el.tagName !== "A") return false;
      if (st.display === "inline-block") {
        const lineHeight = parseFloat(st.lineHeight) || (parseFloat(st.fontSize) || 16) * 1.5;
        const hasPillShadow = st.boxShadow !== "none" &&
          (parseFloat(st.borderTopLeftRadius) > 0 ||
            Boolean(parseBoxShadowLayers(st.boxShadow, st.color)?.some(l => l.spread > 0 || l.blur > 0)));
        if (parseRgba(st.backgroundColor)?.a > 0 || st.backgroundImage !== "none" || hasPillShadow ||
            parseFloat(st.borderTopWidth) || parseFloat(st.borderBottomWidth) ||
            parseFloat(st.paddingTop) + parseFloat(st.paddingBottom) > 2 || rect.height > lineHeight + 2) return false;
      } else if (st.display !== "inline") return false;
      const prose = el.closest("p, li, blockquote, dd, figcaption, small, cite");
      if (!prose) return false;
      const walker = document.createTreeWalker(prose, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.parentElement && node.parentElement.contains(el) &&
            !node.parentElement.closest("a, button") && /[\\p{L}\\p{N}]/u.test(node.data)) return true;
      }
      return false;
    }

    const buttonMetrics = ["paddingTop", "paddingBottom", "borderTopWidth", "borderBottomWidth", "fontSize"];
    let nativeButton;
    function matchesNativeButton(el, st, rect) {
      if (!el.matches('button, input[type="button" i], input[type="submit" i], input[type="reset" i]') ||
          st.appearance === "none" || rect.width < 24 || !hasTapClearance(el, rect)) return false;
      if (!nativeButton) {
        const host = document.documentElement || document.body;
        if (!host) return false;
        const ref = document.createElement("button");
        ref.type = "button";
        ref.textContent = "Mg";
        ref.style.cssText = "all:revert!important;position:fixed!important;left:-9999px!important;top:0!important;visibility:hidden!important;pointer-events:none!important";
        host.append(ref);
        try {
          const style = getComputedStyle(ref);
          nativeButton = { height: ref.getBoundingClientRect().height, backgroundColor: style.backgroundColor };
          for (const key of buttonMetrics) nativeButton[key] = parseFloat(style[key]);
        } finally {
          ref.remove();
        }
      }
      return Math.abs(rect.height - nativeButton.height) <= 1.5 && st.backgroundColor === nativeButton.backgroundColor &&
        buttonMetrics.every(key => Math.abs(parseFloat(st[key]) - nativeButton[key]) <= 0.5);
    }

    function hasTapClearance(el, rect) {
      const x = (rect.left + rect.right) / 2;
      const y = (rect.top + rect.bottom) / 2;
      for (const [neighbor, box] of tapTargets) {
        if (neighbor === el || el.contains(neighbor) || neighbor.contains(el)) continue;
        const dx = Math.max(box.left - x, 0, x - box.right);
        const dy = Math.max(box.top - y, 0, y - box.bottom);
        if (dx * dx + dy * dy < 12 * 12) return false;
        if (box.width < 24 || box.height < 24) {
          const cx = (box.left + box.right) / 2 - x;
          const cy = (box.top + box.bottom) / 2 - y;
          if (cx * cx + cy * cy < 24 * 24) return false;
        }
      }
      return true;
    }
    const headingSizes = [];
    let maxHeadingEl = null;
    let maxHeadingPx = 0;
    const bodySizes = [];
    const primaryCtas = [];
    const viewportBadges = [];
    const deferredCards = [];

    for (const el of allEls) {
      if (hasAncestor(el, "[data-kiku-ignore]")) {
        suppressedCount++;
        continue;
      }
      if (el.tagName === "H1" && !contrastOnly && !skipDocScroll && opts?.mode !== "component" && aesthetics?.enabled) {
        if (aesthetics.disallowSplitColorHeading || aesthetics.disallowCenteredHero) {
          const runs = paintedHeadingRuns(el);
          if (aesthetics.disallowSplitColorHeading && hasSplitHeadingColor(el, runs)) {
            findings.push({
              code: "AI_SLOP_PATTERN",
              severity: "warn",
              target: targetMeta(el),
              measured: { pattern: "split-color-heading" },
              cause: "H1 uses split multi-color or gradient highlight phrase prohibited by aesthetics.disallowSplitColorHeading",
            });
          }
          const hero = aesthetics.disallowCenteredHero && centeredHero(el, runs);
          if (hero) {
            findings.push({
              code: "AI_SLOP_PATTERN",
              severity: "warn",
              target: targetMeta(hero),
              measured: { pattern: "centered-hero-cliche", textAlign: getComputedStyle(el).textAlign },
              cause: "Hero section uses centered SaaS-template alignment prohibited by aesthetics.disallowCenteredHero",
            });
          }
        }
      }
      if (!isVisible(el)) continue;
      if (hasShadow && !isComposedVisible(el)) continue;

      const st = getComputedStyle(el);
      if (
        reflowOnly &&
        st.overflowX !== "hidden" &&
        st.overflowX !== "clip" &&
        st.overflowY !== "hidden" &&
        st.overflowY !== "clip"
      ) {
        continue;
      }
      const rect = el.getBoundingClientRect();
      const textRects = getDirectTextRects(el, clipStop);
      const hasDirectText = textRects.length > 0;

      const isDecorative = hasAncestor(el, '[aria-hidden="true"]');

      // 2. Text overflow clipping (only when CSS actually clips overflow on non-decorative text)
      if (!contrastOnly && !isDecorative) {
        const clipsX = st.overflowX === "hidden" || st.overflowX === "clip";
        const clipsY = st.overflowY === "hidden" || st.overflowY === "clip";
        const fontSizePx = parseFloat(st.fontSize) || 16;
        const yTol = Math.max(2, Math.round(fontSizePx * 0.2));
        // A negative indent can clip text without increasing scrollWidth.
        const overflowX = clipsX && (el.scrollWidth > el.clientWidth + 2 || parseFloat(st.textIndent) < 0);
        const overflowY = clipsY && el.scrollHeight > el.clientHeight + yTol;
        if ((overflowX || overflowY) && directTextOverflows(el, rect, clipsX, clipsY, yTol, clipStop)) {
          const isScrollable =
            st.overflowX === "auto" ||
            st.overflowX === "scroll" ||
            st.overflowY === "auto" ||
            st.overflowY === "scroll";
          const isIntentionalEllipsis =
            st.textOverflow === "ellipsis" &&
            (st.whiteSpace === "nowrap" || st.whiteSpace === "pre");
          const isLineClamp =
            st.webkitLineClamp && st.webkitLineClamp !== "none" && st.webkitLineClamp !== "0";
          const allowAttr = hasAncestor(el, "[data-allow-overflow]");

          if (isScrollable || isIntentionalEllipsis || isLineClamp || allowAttr) {
            suppressedCount++;
          } else {
            findings.push({
              code: "TEXT_OVERFLOW_CLIP",
              severity: "error",
              target: targetMeta(el),
              measured: {
                scrollWidth: el.scrollWidth,
                clientWidth: el.clientWidth,
                scrollHeight: el.scrollHeight,
                clientHeight: el.clientHeight,
              },
              cause: "Text overflows container bounds without scroll or intentional ellipsis",
            });
          }
        }
      }

      if (reflowOnly) continue;

      // 3. Computed contrast
      if (hasDirectText) {
        if (isDisabledForContrast(el)) {
          suppressedCount++;
        } else {
          const fg = parseRgba(st.color);
          const bgRes = effectiveBackground(el);
          if (bgRes.complex) {
            let queued = false;
            const fillCss = st.webkitTextFillColor && st.webkitTextFillColor !== st.color ? st.webkitTextFillColor : st.color;
            const pixelFg = parseRgba(fillCss) || fg;
            if (collectComplex && pixelFg && pixelFg.a > 0 && complexCandidates.length < MAX_COMPLEX_CANDIDATES && !hasComplexTextEffect(el, st)) {
              const glyphRects = getGlyphRunRects(el, st);
              const visibleBoxes = [];
              for (const tr of glyphRects) {
                const clipped = clipRectToVisibleViewport(el, tr);
                if (clipped && isRectUnobstructed(el, st, clipped)) {
                  visibleBoxes.push(clipped);
                }
              }
              if (visibleBoxes.length > 0) {
                const fontSize = parseFloat(st.fontSize) || 16;
                const fontWeight = parseInt(st.fontWeight, 10) || 400;
                const isLarge = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
                const req = isLarge ? largeMin : normalMin;
                const cid = "c-" + complexCandidates.length;
                complexMaskElements.set(cid, el);
                complexCandidates.push({
                  id: cid,
                  target: targetMeta(el),
                  fg: pixelFg,
                  colorCss: fillCss,
                  fontSizePx: Math.round(fontSize),
                  required: req,
                  rects: visibleBoxes.slice(0, 24),
                });
                queued = true;
              }
            }
            if (!queued) skippedComplexBackgroundCount++;
          } else if (fg && bgRes.color) {
            const fontSize = parseFloat(st.fontSize) || 16;
            const fontWeight = parseInt(st.fontWeight, 10) || 400;
            const isLarge = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
            const req = isLarge ? largeMin : normalMin;
            const ratio = contrast(fg, bgRes.color);
            if (ratio < req) {
              const bgR = Math.round(bgRes.color.r);
              const bgG = Math.round(bgRes.color.g);
              const bgB = Math.round(bgRes.color.b);
              findings.push({
                code: "COMPUTED_CONTRAST_FAIL",
                severity: "error",
                target: targetMeta(el),
                measured: {
                  ratio,
                  required: req,
                  color: st.color,
                  effectiveBg: "rgb(" + bgR + ", " + bgG + ", " + bgB + ")",
                  fontSizePx: Math.round(fontSize),
                },
                cause: "Rendered text contrast ratio " + ratio + ":1 is below WCAG AA " + req + ":1",
              });
            }
          }
        }
      }

      if (contrastOnly) continue;

      // 4. Tap target size (mobile)
      if (tapTargets.has(el)) {
        if (isInlineProseLink(el, st, rect) ||
            ((rect.width < 44 || rect.height < 44) && matchesNativeButton(el, st, rect))) {
          suppressedCount++;
        } else if ((rect.width < 24 || rect.height < 24) && !hasTapClearance(el, rect)) {
          findings.push({
            code: "TAP_TARGET_TOO_SMALL",
            severity: "error",
            target: targetMeta(el),
            measured: { width: Math.round(rect.width), height: Math.round(rect.height), minRequired: 24 },
            cause: "Interactive tap target on mobile is smaller than 24x24px and too close to another target",
          });
        } else if (rect.width < 44 || rect.height < 44) {
          findings.push({
            code: "TAP_TARGET_TOO_SMALL",
            severity: "warn",
            target: targetMeta(el),
            measured: { width: Math.round(rect.width), height: Math.round(rect.height), recommended: 44 },
            cause: "Interactive tap target on mobile is below recommended 44x44px",
          });
        }
      }

      // 5. Aesthetics (AI Slop) checks on full-route initial scan
      if (!skipDocScroll && opts?.mode !== "component" && aesthetics?.enabled) {
        if (isDistinctCardBox(el)) {
          let depth = 1;
          let anc = el.parentElement;
          while (anc && anc !== document.body) {
            if (isDistinctCardBox(anc)) depth++;
            anc = anc.parentElement;
          }
          if (depth > aesthetics.maxSurfaceNestingDepth) {
            findings.push({
              code: "DEEP_CARD_NESTING",
              severity: "warn",
              target: targetMeta(el),
              measured: { depth, maxAllowed: aesthetics.maxSurfaceNestingDepth },
              cause: "Card surface nesting depth " + depth + " exceeds max " + aesthetics.maxSurfaceNestingDepth,
            });
          }
        }

        if (!contrastOnly && typeof aesthetics.maxCardBorderRadiusPx === "number") {
          const maxAllowedPx = aesthetics.maxCardBorderRadiusPx;
          const candidate = cardPaintCandidate(el, st, rect);
          if (candidate && hasOversizedCardCorner(candidate, maxAllowedPx)) {
            if (rect.top < window.innerHeight) {
              addCardRadiusFinding(findings, el, paintedCardRadius(el, rect, candidate), maxAllowedPx);
            } else if (st.position !== "fixed") {
              deferredCards.push({ el, top: rect.top });
            }
          }
        }

        if (!contrastOnly && typeof aesthetics.maxBadgesPerViewport === "number" &&
            isPaintedDecorativeBadge(el, st, rect, viewportBadges)) {
          viewportBadges.push(el);
        }

        if (
          el.matches('.k-button--variant-primary, [data-kiku-variant="primary"], .primary-btn') &&
          rect.top < window.innerHeight &&
          rect.bottom > 0
        ) {
          primaryCtas.push(el);
        }

        const fontSize = parseFloat(st.fontSize) || 16;
        if ((el.tagName === "H1" || el.tagName === "H2") && (el.textContent || "").trim().length > 0) {
          headingSizes.push(fontSize);
          if (fontSize > maxHeadingPx) {
            maxHeadingPx = fontSize;
            maxHeadingEl = el;
          }
        }
        if (el.tagName === "P") {
          const textLen = (el.textContent || "").trim().length;
          if (textLen >= 10) bodySizes.push(fontSize);
          if (window.innerWidth >= 1024 && textLen >= 80) {
            const ch = getCanvasMetricCtx(st, fontSize)?.measureText("0").width;
            const maxPx = (ch > 0 ? ch : fontSize * 0.58) * aesthetics.maxProseLineWidthCh * 1.05;
            const width = rect.width - (parseFloat(st.paddingLeft) || 0) - (parseFloat(st.paddingRight) || 0)
              - (parseFloat(st.borderLeftWidth) || 0) - (parseFloat(st.borderRightWidth) || 0);
            if (width > maxPx) {
              findings.push({
                code: "EXCESSIVE_PROSE_MEASURE",
                severity: "warn",
                target: targetMeta(el),
                measured: {
                  widthPx: Math.round(width),
                  maxAllowedPx: Math.round(maxPx),
                  maxCh: aesthetics.maxProseLineWidthCh,
                },
                cause: "Prose paragraph width " + Math.round(width) + "px exceeds ~" + aesthetics.maxProseLineWidthCh + "ch measure",
              });
            }
          }
        }
      }

      // Collect text Range rects for precise overlap check (skip aria-hidden decorative previews)
      if (hasDirectText && !isDecorative && st.pointerEvents !== "none") {
        const bucket = layerBucket(el);
        for (const tr of textRects) {
          textBoxes.push({ el, rect: tr, bucket, isInput: el.tagName === "INPUT" || el.tagName === "TEXTAREA" });
        }
      }
    }

    if (reflowOnly) {
      return {
        findings,
        suppressedCount,
        skippedComplexBackgroundCount,
        complexCandidates,
        antiHackCounts: { ignore: 0, allowOverflow: 0 },
      };
    }

    if (!contrastOnly && !skipDocScroll && opts?.mode !== "component" && aesthetics?.enabled) {
      if (primaryCtas.length > aesthetics.maxPrimaryCtaPerViewport) {
        const extra = primaryCtas[aesthetics.maxPrimaryCtaPerViewport];
        findings.push({
          code: "EXCESSIVE_PRIMARY_CTA",
          severity: "warn",
          target: targetMeta(extra),
          measured: {
            count: primaryCtas.length,
            maxAllowed: aesthetics.maxPrimaryCtaPerViewport,
          },
          cause: primaryCtas.length + " primary CTAs in viewport exceed max " + aesthetics.maxPrimaryCtaPerViewport,
        });
      }

      if (typeof aesthetics.maxBadgesPerViewport === "number" && viewportBadges.length > aesthetics.maxBadgesPerViewport) {
        const extraBadge = viewportBadges[aesthetics.maxBadgesPerViewport];
        findings.push({
          code: "AI_SLOP_PATTERN",
          severity: "warn",
          target: targetMeta(extraBadge),
          measured: {
            pattern: "excessive-badge-clutter",
            count: viewportBadges.length,
            maxAllowed: aesthetics.maxBadgesPerViewport,
          },
          cause: viewportBadges.length + " decorative badges in viewport exceed max " + aesthetics.maxBadgesPerViewport,
        });
      }

      if (headingSizes.length > 0 && bodySizes.length > 0 && maxHeadingEl) {
        const sortedBody = [...bodySizes].sort((a, b) => a - b);
        const medianBodyPx = sortedBody[Math.floor(sortedBody.length / 2)];
        const ratio = Number((maxHeadingPx / medianBodyPx).toFixed(2));
        if (ratio < aesthetics.minHeadingBodyRatio) {
          findings.push({
            code: "FLAT_TYPE_HIERARCHY",
            severity: "warn",
            target: targetMeta(maxHeadingEl),
            measured: {
              headingPx: Math.round(maxHeadingPx),
              bodyMedianPx: Math.round(medianBodyPx),
              ratio,
              minRequired: aesthetics.minHeadingBodyRatio,
            },
            cause: "Heading-to-body ratio " + ratio + " is below minimum " + aesthetics.minHeadingBodyRatio,
          });
        }
      }

      if (window.innerWidth >= 768) {
        const isFlowVis = (node) => {
          const s = getComputedStyle(node);
          if (s.display === "none" || s.visibility === "hidden" || parseFloat(s.opacity) === 0) return false;
          if (s.position === "absolute" || s.position === "fixed") return false;
          const r = node.getBoundingClientRect();
          return r.width > 1 && r.height > 1;
        };
        const parseGapPx = (val, fallback) => {
          const n = parseFloat(val);
          return Number.isFinite(n) ? n : fallback;
        };
        const getAreaRowSpan = (gridSt, areaName) => {
          const raw = gridSt.gridTemplateAreas || "";
          if (!raw || raw === "none" || !areaName) return 1;
          const rows = [...raw.matchAll(/"([^"]+)"/g)].map((m) => m[1].trim().split(/\\s+/));
          let count = 0;
          for (const cells of rows) {
            if (cells.includes(areaName)) count++;
          }
          return Math.max(1, count);
        };
        const getRowSpan = (node, gridSt) => {
          const s = getComputedStyle(node);
          for (const v of [s.gridRowStart || "", s.gridRowEnd || ""]) {
            const m = /^span\\s+(\\d+)/i.exec(v);
            if (m && Number(m[1]) > 1) return Number(m[1]);
          }
          const a = parseInt(s.gridRowStart, 10);
          const b = parseInt(s.gridRowEnd, 10);
          if (Number.isFinite(a) && Number.isFinite(b) && ((a > 0 && b > 0) || (a < 0 && b < 0)) && Math.abs(b - a) > 1) {
            return Math.abs(b - a);
          }
          if (Number.isFinite(a) && Number.isFinite(b) && ((a > 0 && b < 0) || (a < 0 && b > 0))) {
            return -1;
          }
          const start = (s.gridRowStart || "").trim();
          if (start && start !== "auto" && !/^span\\b/i.test(start) && !Number.isFinite(a)) {
            return getAreaRowSpan(gridSt, start);
          }
          return 1;
        };
        const isMediaOrFormEl = (node) =>
          node.matches("form, figure, picture, img, video, iframe, canvas, svg");
        const isInteractiveFooterEl = (node) => {
          if (node.matches("button, a, details, footer")) return true;
          if (!node.querySelector("button, a, summary")) return false;
          if (node.matches("p, blockquote, li")) {
            for (const childNode of node.childNodes) {
              if (childNode.nodeType === 3 && (childNode.textContent || "").trim().length > 0) {
                return false;
              }
            }
          }
          return true;
        };
        const contentBottomPx = (node) => {
          const rect = node.getBoundingClientRect();
          if (isDistinctCardBox(node)) return rect.bottom;
          for (const cn of node.childNodes) {
            if (cn.nodeType === 3 && (cn.textContent || "").trim().length > 0) {
              return rect.bottom;
            }
          }
          const sub = [...node.children].filter(isFlowVis);
          if (sub.length === 0) return rect.bottom;
          return Math.min(rect.bottom, Math.max(...sub.map((d) => d.getBoundingClientRect().bottom)));
        };
        for (const gridEl of allEls) {
          if (gridEl.closest?.("[data-kiku-ignore]")) continue;
          if (gridEl.closest("header, nav, footer, form, fieldset, [role='tablist'], dialog")) continue;
          const gst = getComputedStyle(gridEl);
          if (gst.display !== "grid" && gst.display !== "inline-grid") continue;
          if (!isFlowVis(gridEl)) continue;
          const allFlowKids = [];
          const directKids = [];
          for (let ci = 0; ci < gridEl.children.length; ci++) {
            const child = gridEl.children[ci];
            if (child.closest?.("[data-kiku-ignore]")) continue;
            if (!isFlowVis(child)) continue;
            const cr = child.getBoundingClientRect();
            allFlowKids.push({ el: child, rect: cr });
            if (cr.width < 160 || cr.height < 60) continue;
            if (child.matches("h1, table, canvas") || child.querySelector("h1, table, canvas")) continue;
            directKids.push({ el: child, rect: cr });
          }
          if (directKids.length < 2) continue;
          const visualRows = [];
          for (const item of directKids) {
            let row = visualRows.find((rw) => {
              const noHorizOverlap = rw.every(
                (m) => item.rect.left >= m.rect.right - 2 || m.rect.left >= item.rect.right - 2,
              );
              if (!noHorizOverlap) return false;
              const overlapY =
                Math.min(rw[0].rect.bottom, item.rect.bottom) - Math.max(rw[0].rect.top, item.rect.top);
              const minItemH = Math.min(rw[0].rect.height, item.rect.height);
              return Math.abs(rw[0].rect.top - item.rect.top) <= 4 || overlapY >= minItemH * 0.5;
            });
            if (!row) {
              row = [];
              visualRows.push(row);
            }
            row.push(item);
          }
          for (let rowIndex = 0; rowIndex < visualRows.length; rowIndex++) {
            const row = visualRows[rowIndex];
            if (row.length < 2) continue;
            row.sort((a, b) => a.rect.left - b.rect.left);
            if (row[1].rect.left < row[0].rect.right - 2) continue;
            const widths = row.map((x) => x.rect.width);
            if (Math.min(...widths) / Math.max(...widths) < 0.75) continue;

            const heights = row.map((x) => Math.round(x.rect.height));
            const hDiff = Math.max(...heights) - Math.min(...heights);
            const minH = Math.min(...heights);
            const maxH = Math.max(...heights);
            const allCards = row.every((x) => isDistinctCardBox(x.el));
            const spans = row.map((x) => getRowSpan(x.el, gst));
            const hasExplicitSpan = spans.some((sp) => sp > 1 || sp === -1);
            const anySameSpan = spans.every((sp) => sp !== -1) && new Set(spans).size === 1;

            const hasStackedNeighbor = allFlowKids.some((other) => {
              if (row.some((r) => r.el === other.el)) return false;
              if (other.rect.width < 100 || other.rect.height < 24) return false;
              return row.some((r) =>
                r.rect.height < maxH - 6 &&
                other.rect.top >= r.rect.bottom - 2 &&
                other.rect.bottom <= r.rect.top + maxH + 6 &&
                other.rect.left < r.rect.right - 2 &&
                other.rect.right > r.rect.left + 2
              );
            });

            if (allCards && (!hasExplicitSpan || anySameSpan) && !hasStackedNeighbor && hDiff > 6) {
              findings.push({
                code: "UNBALANCED_GRID_ROW",
                severity: "warn",
                target: targetMeta(gridEl),
                measured: { reason: "uneven-card-heights", rowIndex, columns: row.length, heightDiffPx: hDiff, minHeightPx: minH, maxHeightPx: maxH },
                cause: "Side-by-side grid cards differ in height by " + hDiff + "px (" + minH + "px vs " + maxH + "px)",
              });
              continue;
            }

            if (minH >= 100) {
              const framing = row.map((x) => {
                const visSub = [...x.el.children].filter(isFlowVis);
                const mediaSub = visSub.some((sub) => {
                  const sr = sub.getBoundingClientRect();
                  return sr.height >= x.rect.height * 0.5 && isMediaOrFormEl(sub);
                });
                if (isDistinctCardBox(x.el)) {
                  return { framed: true, mediaOrForm: isMediaOrFormEl(x.el) || mediaSub };
                }
                if (visSub.length === 0) return { framed: false, mediaOrForm: isMediaOrFormEl(x.el) };
                const framedSub = visSub.find((sub) => {
                  const sr = sub.getBoundingClientRect();
                  return sr.height >= Math.max(80, x.rect.height * 0.45) && sr.width >= x.rect.width * 0.7 && isDistinctCardBox(sub);
                });
                return {
                  framed: Boolean(framedSub),
                  mediaOrForm: Boolean(framedSub && isMediaOrFormEl(framedSub)) || mediaSub,
                };
              });
              const framedCols = framing.filter((f) => f.framed);
              const unframedCols = framing.filter((f) => !f.framed);
              if (framedCols.length > 0 && unframedCols.length > 0 && !framing.some((f) => f.mediaOrForm)) {
                findings.push({
                  code: "UNBALANCED_GRID_ROW",
                  severity: "warn",
                  target: targetMeta(gridEl),
                  measured: { reason: "asymmetric-card-framing", rowIndex, columns: row.length, framedCount: framedCols.length },
                  cause: "Side-by-side grid row mixes framed box columns with unboxed sibling columns",
                });
                continue;
              }
            }

            if (minH >= 100) {
              const footers = [];
              for (const x of row) {
                const visSub = [...x.el.children].filter(isFlowVis);
                if (visSub.length < 2) continue;
                const last = visSub[visSub.length - 1];
                const lr = last.getBoundingClientRect();
                const colSt = getComputedStyle(x.el);
                const padB = parseFloat(colSt.paddingBottom) || 0;
                const rowGap = parseGapPx(colSt.rowGap, 12);
                const isFlexOrGridCol = /^(?:inline-)?(?:flex|grid)$/.test(colSt.display);
                const prevEl = visSub[visSub.length - 2];
                const prevMb = parseFloat(getComputedStyle(prevEl).marginBottom) || 0;
                const prevBottom = contentBottomPx(prevEl);
                const isInteractiveFooter = isInteractiveFooterEl(last);
                const pushedToBottom = isFlexOrGridCol && lr.top - prevBottom > Math.max(rowGap, prevMb) + 4;
                const anchoredBottom = x.rect.bottom - lr.bottom <= padB + 8;
                if ((isInteractiveFooter || (anchoredBottom && pushedToBottom)) && lr.height >= 20 && lr.height <= 72) {
                  footers.push({ top: Math.round(lr.top), bottom: Math.round(lr.bottom), height: Math.round(lr.height), anchoredBottom });
                }
              }
              if (footers.length === row.length && footers.some((f) => f.anchoredBottom)) {
                const topDiff = Math.max(...footers.map((f) => f.top)) - Math.min(...footers.map((f) => f.top));
                const bottomDiff = Math.max(...footers.map((f) => f.bottom)) - Math.min(...footers.map((f) => f.bottom));
                if (topDiff > 4 || bottomDiff > 4) {
                  findings.push({
                    code: "UNBALANCED_GRID_ROW",
                    severity: "warn",
                    target: targetMeta(gridEl),
                    measured: { reason: "misaligned-row-footer", rowIndex, columns: row.length, footerTopDiffPx: topDiff, footerBottomDiffPx: bottomDiff },
                    cause: "Bottom-anchored controls in sibling grid columns misalign (top diff " + topDiff + "px, bottom diff " + bottomDiff + "px)",
                  });
                  continue;
                }
              }
            }

            if (maxH >= 160 && hDiff <= 4) {
              const voids = row.map((x) => {
                let container = x.el;
                let visSub = [...container.children].filter(isFlowVis);
                for (let depth = 0; depth < 2 && visSub.length === 1 && !isDistinctCardBox(visSub[0]); depth++) {
                  container = visSub[0];
                  visSub = [...container.children].filter(isFlowVis);
                }
                if (visSub.length < 2) return null;
                const gap = parseGapPx(getComputedStyle(container).rowGap, 12);
                let maxVoid = 0;
                let runningBottom = contentBottomPx(visSub[0]);
                for (let vi = 1; vi < visSub.length; vi++) {
                  const cur = visSub[vi].getBoundingClientRect();
                  const dist = cur.top - runningBottom;
                  if (dist > maxVoid) maxVoid = dist;
                  const curBottom = contentBottomPx(visSub[vi]);
                  if (curBottom > runningBottom) runningBottom = curBottom;
                }
                return { gap: Math.round(gap), maxVoid: Math.round(maxVoid) };
              }).filter(Boolean);
              if (voids.length >= 2) {
                const worst = Math.max(...voids.map((v) => v.maxVoid));
                const tightest = Math.min(...voids.map((v) => v.maxVoid));
                const refGap = Math.max(8, Math.min(...voids.map((v) => v.gap)));
                if (worst >= 64 && worst >= refGap * 3 && worst >= tightest * 2.2 && tightest <= 44) {
                  findings.push({
                    code: "UNBALANCED_GRID_ROW",
                    severity: "warn",
                    target: targetMeta(gridEl),
                    measured: { reason: "dead-vertical-void", rowIndex, columns: row.length, maxVoidPx: worst, siblingGapPx: tightest, declaredGapPx: refGap },
                    cause: "Stretched grid column leaves a " + worst + "px dead vertical void next to a dense sibling (" + tightest + "px gap)",
                  });
                }
              }
            }
          }
        }
      }
    }

    // 6. Element overlap using Range API text rects
    if (!contrastOnly && !reflowOnly) {
      for (let i = 0; i < textBoxes.length; i++) {
        for (let j = i + 1; j < textBoxes.length; j++) {
          const a = textBoxes[i];
          const b = textBoxes[j];
          if (a.el === b.el) continue;
          if (composedContains(a.el, b.el) || composedContains(b.el, a.el)) continue;
          if (a.bucket !== b.bucket) continue;
          const area = rectIntersectionArea(a.rect, b.rect);
          if (area <= 4) continue;
          const minArea = Math.min(a.rect.width * a.rect.height, b.rect.width * b.rect.height);
          if (minArea <= 0 || area / minArea <= 0.05) continue;

          // Font metrics can extend a couple of pixels past adjacent line boxes.
          const height = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
          const boxA = a.el.getBoundingClientRect();
          const boxB = b.el.getBoundingClientRect();
          const boxOverlapY = Math.min(boxA.bottom, boxB.bottom) - Math.max(boxA.top, boxB.top);
          const upper = boxA.top <= boxB.top ? a.el : b.el;
          const upperStyle = getComputedStyle(upper);
          const lowerStyle = getComputedStyle(upper === a.el ? b.el : a.el);
          const maxFontPx = Math.max(parseFloat(upperStyle.fontSize) || 16, parseFloat(lowerStyle.fontSize) || 16);
          const leadingTol = Math.min(6, Math.max(3, Math.round(maxFontPx * 0.2)));
          if (height <= leadingTol && boxOverlapY <= 1 &&
              (parseFloat(upperStyle.marginBottom) || 0) >= 0 && (parseFloat(lowerStyle.marginTop) || 0) >= 0 &&
              [upperStyle, lowerStyle].every(style =>
                style.overflow === "visible" && style.position !== "absolute" && style.position !== "fixed")) continue;

          findings.push({
            code: "ELEMENT_OVERLAP",
            severity: "error",
            target: targetMeta(b.el),
            measured: {
              overlapAreaPx2: Math.round(area),
              overlapRatio: Number((area / minArea).toFixed(2)),
              collidesWith: buildSelector(a.el),
            },
            cause: "Text bounding box collides with sibling element " + buildSelector(a.el),
          });
        }
      }

      // 7. Media integrity: broken <img> and aspect-ratio distortion
      const isAncestorChainVisible = (node) => {
        let cur = node;
        while (cur && cur.nodeType === 1) {
          if (cur.hasAttribute("hidden")) return false;
          const cs = getComputedStyle(cur);
          if (
            cs.display === "none" ||
            cs.visibility === "hidden" ||
            cs.visibility === "collapse" ||
            cs.contentVisibility === "hidden" ||
            parseFloat(cs.opacity) === 0
          ) {
            return false;
          }
          const parent = cur.parentElement;
          if (parent && parent.tagName === "DETAILS" && !parent.hasAttribute("open")) {
            const firstSummary = parent.querySelector(":scope > summary");
            if (cur !== firstSummary) return false;
          }
          cur = parent;
        }
        return true;
      };
      let mediaCanvasCtx = undefined;
      const isImgInBrokenState = (img) => {
        if (mediaCanvasCtx === undefined) {
          try {
            const c = document.createElement("canvas");
            c.width = 1;
            c.height = 1;
            mediaCanvasCtx = c.getContext("2d") || null;
          } catch {
            mediaCanvasCtx = null;
          }
        }
        if (!mediaCanvasCtx) return true;
        try {
          mediaCanvasCtx.createPattern(img, "no-repeat");
          return false;
        } catch {
          return true;
        }
      };
      const imgs = root.querySelectorAll("img");
      for (const img of imgs) {
        if (img.closest('[data-kiku-ignore], [aria-hidden="true"]')) continue;
        if (!isAncestorChainVisible(img)) continue;
        const st = getComputedStyle(img);
        const srcAttr = (img.currentSrc || img.getAttribute("src") || "").trim();
        if (!srcAttr) continue;
        if (img.complete && img.naturalWidth === 0) {
          if (img.getAttribute("width") === "0" || img.getAttribute("height") === "0") continue;
          if (isImgInBrokenState(img)) {
            findings.push({
              code: "BROKEN_MEDIA",
              severity: "error",
              target: targetMeta(img),
              measured: { reason: "broken-image", naturalWidth: 0, src: srcAttr.slice(0, 120) },
              cause: "Image failed to load (naturalWidth === 0)",
            });
          }
          continue;
        }
        if (
          img.complete &&
          img.naturalWidth > 0 &&
          img.naturalHeight > 0 &&
          !img.hasAttribute("data-allow-media-distortion") &&
          st.objectFit === "fill"
        ) {
          // Use pre-transform content-box dimensions so padding, borders, and CSS rotation never false-positive.
          const contentW = img.clientWidth - (parseFloat(st.paddingLeft) || 0) - (parseFloat(st.paddingRight) || 0);
          const contentH = img.clientHeight - (parseFloat(st.paddingTop) || 0) - (parseFloat(st.paddingBottom) || 0);
          if (contentW >= 24 && contentH >= 24) {
            const natRatio = img.naturalWidth / img.naturalHeight;
            const renRatio = contentW / contentH;
            const distortion = Math.max(natRatio / renRatio, renRatio / natRatio);
            if (distortion > 1.35) {
              findings.push({
                code: "BROKEN_MEDIA",
                severity: "error",
                target: targetMeta(img),
                measured: {
                  reason: "aspect-ratio-distortion",
                  naturalRatio: Number(natRatio.toFixed(2)),
                  renderedRatio: Number(renRatio.toFixed(2)),
                  distortionRatio: Number(distortion.toFixed(2)),
                  objectFit: st.objectFit,
                },
                cause: "Rendered image aspect ratio (" + renRatio.toFixed(2) + ") distorts natural ratio (" + natRatio.toFixed(2) + ") by " + distortion.toFixed(2) + "x without object-fit",
              });
            }
          }
        }
      }

      // 8. Touch target crowding (WCAG 2.2 SC 2.5.8) on full-route scans
      if (!skipDocScroll && opts?.mode !== "component") {
        const ctrlSel = 'button:not(:disabled), a[href], input:not([type="hidden"]):not(:disabled), select:not(:disabled), [role="button"], [role="checkbox"], [role="switch"], [role="radio"]';
        const ctrlEls = Array.from(root.querySelectorAll(ctrlSel));
        const ctrlBoxes = [];
        const isTextEntryInput = (el) => {
          if (el.tagName !== "INPUT") return false;
          const t = (el.getAttribute("type") || "text").toLowerCase();
          return t !== "checkbox" && t !== "radio" && t !== "submit" && t !== "button" && t !== "reset" && t !== "image";
        };
        for (const el of ctrlEls) {
          if (el.closest('[data-kiku-ignore], [aria-hidden="true"], [aria-disabled="true"], [role="tablist"], [role="menubar"], [role="menu"], [role="toolbar"], [data-slot="segmented"]')) continue;
          if (!isVisible(el)) continue;
          const st = getComputedStyle(el);
          if (st.pointerEvents === "none") continue;
          if (el.tagName === "A" && isInlineProseLink(el, st, el.getBoundingClientRect())) continue;
          // For checkbox/radio wrapped inside a <label>, the effective touch hit target is the <label>.
          let hitEl = el;
          if (el.tagName === "INPUT") {
            const inputType = (el.getAttribute("type") || "").toLowerCase();
            if (inputType === "checkbox" || inputType === "radio") {
              const enclosingLabel = el.closest("label");
              if (enclosingLabel && isVisible(enclosingLabel)) hitEl = enclosingLabel;
            }
          }
          const r = hitEl.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          ctrlBoxes.push({ el, hitEl, rect: r, bucket: layerBucket(el) });
        }
        // Sweep-line sort by top edge: once b.rect.top - a.rect.bottom >= 4, no later box can touch or overlap a.
        ctrlBoxes.sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left);
        const crowdedFlagged = new Set();
        for (let i = 0; i < ctrlBoxes.length; i++) {
          const a = ctrlBoxes[i];
          for (let j = i + 1; j < ctrlBoxes.length; j++) {
            const b = ctrlBoxes[j];
            if (b.rect.top - a.rect.bottom >= 4) break;
            if (a.bucket !== b.bucket) continue;
            if (a.hitEl === b.hitEl) continue;
            const overlapX = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
            const overlapY = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
            if (overlapX > 1 && overlapY > 1) continue; // true overlap handled separately
            let axis = null;
            let gap = Infinity;
            let minDim = Infinity;
            if (overlapY >= 8) {
              gap = Math.max(b.rect.left - a.rect.right, a.rect.left - b.rect.right);
              minDim = Math.min(a.rect.width, b.rect.width);
              axis = "horizontal";
            } else if (overlapX >= 8) {
              gap = Math.max(b.rect.top - a.rect.bottom, a.rect.top - b.rect.bottom);
              minDim = Math.min(a.rect.height, b.rect.height);
              axis = "vertical";
            }
            if (!axis || gap < -1 || gap >= 4 || minDim >= 36) continue;
            if ((isTextEntryInput(a.el) && b.el.tagName === "BUTTON") || (isTextEntryInput(b.el) && a.el.tagName === "BUTTON")) continue;
            if (a.el.contains(b.el) || b.el.contains(a.el) || a.hitEl.contains(b.hitEl) || b.hitEl.contains(a.hitEl)) continue;
            const aDim = axis === "horizontal" ? a.rect.width : a.rect.height;
            const bDim = axis === "horizontal" ? b.rect.width : b.rect.height;
            // Attribute the violation to the smaller (undersized) control; prefer b on ties.
            const undersized = aDim < bDim ? a : b;
            const neighbor = undersized === a ? b : a;
            if (crowdedFlagged.has(undersized.el)) continue;
            crowdedFlagged.add(undersized.el);
            const clampedGap = Math.max(0, Number(gap.toFixed(1)));
            findings.push({
              code: "TOUCH_TARGET_CROWDING",
              severity: "warn",
              target: targetMeta(undersized.el),
              measured: {
                axis,
                gapPx: clampedGap,
                minTargetSizePx: Math.round(minDim),
                adjacentTo: buildSelector(neighbor.el),
              },
              cause: "Undersized interactive control (" + Math.round(minDim) + "px) sits only " + clampedGap.toFixed(1) + "px from " + buildSelector(neighbor.el) + " (< 4px minimum touch clearance)",
            });
          }
        }

        // 9. Heading hierarchy & document language structure
        const headingEls = Array.from(root.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]'));
        const h1Counts = new Map();
        const prevLevels = new Map();
        const seqByParent = new Map();
        const visibleHeadings = [];
        for (const h of headingEls) {
          if (h.closest('[data-kiku-ignore], [aria-hidden="true"]')) continue;
          const explicitRole = (h.getAttribute("role") || "").trim().toLowerCase();
          if (explicitRole && explicitRole !== "heading") continue;
          if (!isVisible(h)) continue;
          const hasAccessibleName =
            Boolean((h.textContent || "").trim()) ||
            Boolean((h.getAttribute("aria-label") || "").trim()) ||
            h.hasAttribute("aria-labelledby") ||
            Boolean(h.querySelector('img[alt]:not([alt=""])'));
          if (!hasAccessibleName) continue;
          const ariaLevelRaw = h.getAttribute("aria-level");
          const ariaLevel = ariaLevelRaw !== null ? Number(ariaLevelRaw) : NaN;
          const nativeLevel = h.tagName.length === 2 && h.tagName[0] === "H" ? Number(h.tagName[1]) : NaN;
          const level =
            Number.isInteger(ariaLevel) && ariaLevel >= 1 && ariaLevel <= 6
              ? ariaLevel
              : Number.isInteger(nativeLevel) && nativeLevel >= 1 && nativeLevel <= 6
                ? nativeLevel
                : explicitRole === "heading"
                  ? 2
                  : NaN;
          if (!Number.isInteger(level) || level < 1 || level > 6) continue;
          visibleHeadings.push({ h, level });
          if (nativeLevel >= 1 && nativeLevel <= 6 && h.parentElement) {
            const seq = seqByParent.get(h.parentElement) || [];
            seq.push(nativeLevel);
            seqByParent.set(h.parentElement, seq);
          }
        }
        function isSpecimenParent(parent) {
          if (!parent || parent === document.body || parent.matches('main, [role="main"], article')) return false;
          const seq = seqByParent.get(parent);
          return Boolean(
            seq &&
            seq.length === 6 &&
            seq.every((lvl, idx) => lvl === idx + 1) &&
            Array.from(parent.children).every(c => /^H[1-6]$/.test(c.tagName))
          );
        }
        for (const { h, level } of visibleHeadings) {
          if (isSpecimenParent(h.parentElement)) continue;
          const h1Scope = h.closest("article, section, aside, nav, dialog") || document.body;
          const levelScope = h.closest("dialog") || document.body;
          const h1Count = (h1Counts.get(h1Scope) || 0) + (level === 1 ? 1 : 0);
          if (level === 1) h1Counts.set(h1Scope, h1Count);
          const prevLevel = prevLevels.get(levelScope) || 0;
          prevLevels.set(levelScope, level);
          if (level === 1 && h1Count > 1) {
            findings.push({
              code: "HEADING_HIERARCHY_BROKEN",
              severity: "warn",
              target: targetMeta(h),
              measured: { reason: "multiple-h1", h1Count },
              cause: "Multiple visible <h1> headings (" + h1Count + ") weaken document outline clarity",
            });
          }
          if (prevLevel > 0 && level > prevLevel + 1) {
            findings.push({
              code: "HEADING_HIERARCHY_BROKEN",
              severity: "warn",
              target: targetMeta(h),
              measured: { reason: "skipped-level", fromLevel: prevLevel, toLevel: level },
              cause: "Heading level skips from h" + prevLevel + " directly to h" + level,
            });
          }
        }
        if (
          !opts?.rootSelector &&
          visibleHeadings.length > 0 &&
          Boolean((document.title || "").trim()) &&
          document.querySelector('main, [role="main"]') &&
          !document.documentElement.hasAttribute("data-kiku-ignore") &&
          !(document.documentElement.getAttribute("lang") || "").trim()
        ) {
          findings.push({
            code: "HEADING_HIERARCHY_BROKEN",
            severity: "warn",
            target: targetMeta(document.documentElement),
            measured: { reason: "missing-html-lang" },
            cause: "Document <html> element is missing a non-empty lang attribute",
          });
        }
      }

      // Composed-tree helper alias for open Shadow DOM traversal (sections 10-14)
      const composedParent = composedParentOf;
      const probeRoots = collectShadowRoots(root, false);
      const queryAllComposed = (sel) => {
        const out = [];
        for (const r of probeRoots) {
          for (const node of r.querySelectorAll(sel)) out.push(node);
        }
        return out;
      };
      const idRootFor = (el) => {
        const rn = typeof el.getRootNode === "function" ? el.getRootNode() : document;
        return rn && typeof rn.getElementById === "function" ? rn : document;
      };

      // 10. Accessible name integrity (WCAG 4.1.2 / 1.1.1), including open Shadow DOM & slotted light DOM
      const subtreeChildren = (node) => {
        if (node.nodeType === 1 && node.tagName.toLowerCase() === "slot" && typeof node.assignedNodes === "function") {
          const assigned = node.assignedNodes({ flatten: true });
          if (assigned.length > 0) return assigned;
        }
        return node.childNodes;
      };
      const hasNonEmptyTextIgnoringMeta = (node) => {
        for (const child of subtreeChildren(node)) {
          if (child.nodeType === 3) {
            if ((child.textContent || "").trim().length > 0) return true;
            continue;
          }
          if (child.nodeType !== 1) continue;
          if (child.matches("script, style, template, noscript")) continue;
          if ((child.getAttribute("aria-label") || "").trim().length > 0) return true;
          const tag = child.tagName.toLowerCase();
          if (tag === "img") {
            if ((child.getAttribute("alt") || "").trim().length > 0) return true;
            continue;
          }
          if (tag === "svg") {
            const svgTitle = child.querySelector(":scope > title");
            if (
              svgTitle &&
              svgTitle.getAttribute("aria-hidden") !== "true" &&
              !svgTitle.hasAttribute("hidden") &&
              (svgTitle.textContent || "").trim().length > 0
            ) {
              return true;
            }
            continue;
          }
          if (hasNonEmptyTextIgnoringMeta(child)) return true;
        }
        return false;
      };
      const resolveLabelledByState = (el) => {
        const raw = (el.getAttribute("aria-labelledby") || "").trim();
        if (!raw) return "none";
        const idRoot = idRootFor(el);
        let resolvedAny = false;
        for (const id of raw.split(/\\s+/)) {
          const ref = idRoot.getElementById(id);
          if (!ref) continue;
          resolvedAny = true;
          if ((ref.getAttribute("aria-label") || "").trim().length > 0) return "named";
          if (ref.tagName === "IMG" && (ref.getAttribute("alt") || "").trim().length > 0) return "named";
          if (ref.tagName.toLowerCase() === "svg") {
            const svgTitle = ref.querySelector(":scope > title");
            if (
              svgTitle &&
              svgTitle.getAttribute("aria-hidden") !== "true" &&
              !svgTitle.hasAttribute("hidden") &&
              (svgTitle.textContent || "").trim().length > 0
            ) {
              return "named";
            }
          }
          if (hasNonEmptyTextIgnoringMeta(ref)) return "named";
        }
        return resolvedAny ? "empty-resolved" : "none";
      };
      const hasLabelledByName = (el) => resolveLabelledByState(el) === "named";
      const hasSubtreeAccessibleName = (node, skipControl) => {
        for (const child of subtreeChildren(node)) {
          if (child.nodeType === 3) {
            if ((child.textContent || "").trim().length > 0) return true;
            continue;
          }
          if (child.nodeType !== 1) continue;
          if (skipControl && (child === skipControl || child.matches("input, select, textarea, button"))) continue;
          if (child.getAttribute("aria-hidden") === "true" || child.hasAttribute("hidden")) continue;
          if (child.matches("script, style, template, noscript")) continue;
          const cs = getComputedStyle(child);
          if (
            cs.display === "none" ||
            cs.visibility === "hidden" ||
            cs.visibility === "collapse" ||
            cs.contentVisibility === "hidden"
          ) {
            continue;
          }
          if ((child.getAttribute("aria-label") || "").trim().length > 0) return true;
          if (hasLabelledByName(child)) return true;
          const tag = child.tagName.toLowerCase();
          if (tag === "img") {
            if ((child.getAttribute("alt") || "").trim().length > 0) return true;
            continue;
          }
          if (tag === "svg") {
            const svgTitle = child.querySelector(":scope > title");
            if (
              svgTitle &&
              svgTitle.getAttribute("aria-hidden") !== "true" &&
              !svgTitle.hasAttribute("hidden") &&
              (svgTitle.textContent || "").trim().length > 0
            ) {
              return true;
            }
            const svgTexts = child.querySelectorAll("text");
            for (const stNode of svgTexts) {
              if (stNode.getAttribute("aria-hidden") === "true" || stNode.hasAttribute("hidden")) continue;
              const stCs = getComputedStyle(stNode);
              if (
                stCs.display === "none" ||
                stCs.visibility === "hidden" ||
                stCs.visibility === "collapse"
              ) {
                continue;
              }
              if ((stNode.textContent || "").trim().length > 0) return true;
            }
            continue;
          }
          if (hasSubtreeAccessibleName(child, skipControl)) return true;
        }
        return false;
      };

      const interactiveEls = queryAllComposed(
        'button:not(:disabled), a[href], summary, [role="button"], [role="link"], [role="switch"], [role="checkbox"], [role="radio"], [role="tab"], [role="menuitem"]',
      );
      for (const el of interactiveEls) {
        // Native form controls (e.g. <input type="button" role="button">) are checked in formControls below.
        if (el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA") continue;
        if (hasComposedAncestor(el, '[data-kiku-ignore], [aria-hidden="true"], [inert]')) continue;
        if (!isComposedVisible(el) || !isVisible(el)) continue;
        const lby = resolveLabelledByState(el);
        const named =
          lby === "named"
            ? true
            : lby === "empty-resolved"
              ? false
              : Boolean((el.getAttribute("aria-label") || "").trim()) ||
                Boolean((el.getAttribute("title") || "").trim()) ||
                hasSubtreeAccessibleName(el, null);
        if (!named) {
          findings.push({
            code: "MISSING_ACCESSIBLE_NAME",
            severity: "error",
            target: targetMeta(el),
            measured: { reason: "unlabeled-control", tagName: el.tagName.toLowerCase() },
            cause: "Interactive <" + el.tagName.toLowerCase() + "> has no accessible name (no visible text, aria-label, or aria-labelledby)",
          });
        }
      }

      const formControls = queryAllComposed(
        'input:not([type="hidden"]):not(:disabled), select:not(:disabled), textarea:not(:disabled), [role="combobox"], [role="slider"], [role="spinbutton"], [role="textbox"]',
      );
      for (const el of formControls) {
        if (el.tagName === "BUTTON" || el.tagName === "A" || el.tagName === "SUMMARY") continue;
        if (hasComposedAncestor(el, '[data-kiku-ignore], [aria-hidden="true"], [inert]')) continue;
        if (!isComposedVisible(el) || !isVisible(el)) continue;
        const lby = resolveLabelledByState(el);
        let named = false;
        if (lby === "named") {
          named = true;
        } else if (lby === "none") {
          if (el.tagName === "INPUT") {
            const t = (el.getAttribute("type") || "text").toLowerCase();
            if (t === "submit" || t === "reset") continue;
            if (t === "button" && (el.getAttribute("value") || "").trim().length > 0) continue;
            if (t === "image" && (el.getAttribute("alt") || "").trim().length > 0) continue;
          }
          let hasAssociatedLabel = false;
          if (el.labels && el.labels.length > 0) {
            for (const lbl of el.labels) {
              if (hasComposedAncestor(lbl, '[aria-hidden="true"], [hidden]')) continue;
              if (!isComposedVisible(lbl)) continue;
              const lblLby = resolveLabelledByState(lbl);
              const lblNamed =
                lblLby === "named"
                  ? true
                  : lblLby === "empty-resolved"
                    ? false
                    : Boolean((lbl.getAttribute("aria-label") || "").trim()) ||
                      hasSubtreeAccessibleName(lbl, el);
              if (lblNamed) {
                hasAssociatedLabel = true;
                break;
              }
            }
          }
          named =
            hasAssociatedLabel ||
            Boolean((el.getAttribute("aria-label") || "").trim()) ||
            Boolean((el.getAttribute("title") || "").trim());
        }
        if (!named) {
          findings.push({
            code: "MISSING_ACCESSIBLE_NAME",
            severity: "error",
            target: targetMeta(el),
            measured: { reason: "unlabeled-input", tagName: el.tagName.toLowerCase() },
            cause: "Form control <" + el.tagName.toLowerCase() + "> has no associated <label>, aria-label, or aria-labelledby",
          });
        }
      }

      for (const img of queryAllComposed("img")) {
        if (hasComposedAncestor(img, '[data-kiku-ignore], [aria-hidden="true"], [inert]')) continue;
        const explicitRole = (img.getAttribute("role") || "").trim().toLowerCase();
        if (explicitRole === "presentation" || explicitRole === "none") continue;
        if (!isComposedVisible(img)) continue;
        const lby = resolveLabelledByState(img);
        if (lby === "empty-resolved") {
          findings.push({
            code: "MISSING_ACCESSIBLE_NAME",
            severity: "error",
            target: targetMeta(img),
            measured: { reason: "missing-img-alt", tagName: "img" },
            cause: "Visible <img> aria-labelledby resolves to an empty element",
          });
          continue;
        }
        if (img.hasAttribute("alt")) continue;
        const named =
          lby === "named" ||
          Boolean((img.getAttribute("aria-label") || "").trim()) ||
          Boolean((img.getAttribute("title") || "").trim());
        if (!named) {
          findings.push({
            code: "MISSING_ACCESSIBLE_NAME",
            severity: "error",
            target: targetMeta(img),
            measured: { reason: "missing-img-alt", tagName: "img" },
            cause: "Visible <img> is missing an alt attribute (provide descriptive alt text or alt=\\"\\" for decorative images)",
          });
        }
      }

      // 11. ARIA & label ID reference integrity (per-DOM-root scoping across document & open ShadowRoots)
      const rootIdCounts = new WeakMap();
      const getRootIdCounts = (el) => {
        const idRoot = idRootFor(el);
        let counts = rootIdCounts.get(idRoot);
        if (!counts) {
          counts = new Map();
          for (const node of idRoot.querySelectorAll("[id]")) {
            const nodeId = node.getAttribute("id");
            if (nodeId) counts.set(nodeId, (counts.get(nodeId) || 0) + 1);
          }
          rootIdCounts.set(idRoot, counts);
        }
        return counts;
      };
      const checkIdRefs = (el, attr, raw, splitList) => {
        if (raw == null || raw === "") return;
        const ids = splitList ? raw.trim().split(/\\s+/).filter(Boolean) : [raw];
        if (ids.length === 0) return;
        const counts = getRootIdCounts(el);
        for (const refId of ids) {
          const count = counts.get(refId) || 0;
          if (count === 0) {
            findings.push({
              code: "BROKEN_ARIA_REFERENCE",
              severity: "error",
              target: targetMeta(el),
              measured: { reason: "dangling-reference", attribute: attr, referencedId: refId },
              cause: attr + "=\\"" + refId + "\\" references an id that does not exist in its DOM root",
            });
            return;
          }
          if (count > 1) {
            findings.push({
              code: "BROKEN_ARIA_REFERENCE",
              severity: "error",
              target: targetMeta(el),
              measured: { reason: "duplicate-id", attribute: attr, referencedId: refId, matchCount: count },
              cause: attr + "=\\"" + refId + "\\" matches " + count + " duplicate elements with the same id",
            });
            return;
          }
        }
      };
      const refEls = queryAllComposed("[aria-labelledby], [aria-describedby], [aria-errormessage], [aria-activedescendant], [aria-controls], label[for]");
      for (const el of refEls) {
        if (hasComposedAncestor(el, '[data-kiku-ignore], [aria-hidden="true"], [inert]')) continue;
        if (!isComposedVisible(el)) continue;
        if (el.hasAttribute("aria-labelledby")) {
          checkIdRefs(el, "aria-labelledby", el.getAttribute("aria-labelledby"), true);
        }
        if (el.hasAttribute("aria-describedby")) {
          checkIdRefs(el, "aria-describedby", el.getAttribute("aria-describedby"), true);
        }
        if (el.hasAttribute("aria-errormessage") && el.hasAttribute("aria-invalid")) {
          const inv = (el.getAttribute("aria-invalid") || "").trim().toLowerCase();
          if (inv && inv !== "false") {
            checkIdRefs(el, "aria-errormessage", el.getAttribute("aria-errormessage"), true);
          }
        }
        if (el.hasAttribute("aria-activedescendant")) {
          checkIdRefs(el, "aria-activedescendant", el.getAttribute("aria-activedescendant"), false);
        }
        if (
          el.hasAttribute("aria-controls") &&
          (el.getAttribute("aria-expanded") === "true" ||
            (el.getAttribute("role") === "tab" && el.getAttribute("aria-selected") === "true"))
        ) {
          checkIdRefs(el, "aria-controls", el.getAttribute("aria-controls"), true);
        }
        if (el.tagName === "LABEL" && el.hasAttribute("for")) {
          checkIdRefs(el, "for", el.getAttribute("for"), false);
        }
      }

      // 12. Natural focus order: forbid positive tabindex (> 0) (WCAG 2.4.3)
      for (const el of queryAllComposed("[tabindex]")) {
        if (hasComposedAncestor(el, "[data-kiku-ignore], [inert]")) continue;
        if (!isComposedVisible(el)) continue;
        const raw = (el.getAttribute("tabindex") || "").trim();
        const parsed = Number.parseInt(raw, 10);
        if (Number.isFinite(parsed) && parsed > 0) {
          findings.push({
            code: "POSITIVE_TABINDEX",
            severity: "error",
            target: targetMeta(el),
            measured: { tabindex: parsed },
            cause: "Positive tabindex=" + parsed + " overrides natural DOM focus order (use 0 or -1 instead)",
          });
        }
      }

      // 13. No nested interactive controls (HTML5 interactive content model / WCAG 4.1.2)
      // <summary> permits phrasing interactive descendants per HTML spec, so it is checked as inner only.
      const interactiveInnerSel =
        'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"], [role="radio"]';
      const interactiveOuterSel =
        'a[href], button, input:not([type="hidden"]), select, textarea, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"], [role="radio"]';
      const nestSkipSel = '[data-kiku-ignore], [aria-hidden="true"], [inert]';
      for (const el of queryAllComposed(interactiveInnerSel)) {
        if (hasComposedAncestor(el, nestSkipSel)) continue;
        if (!isComposedVisible(el)) continue;
        let parentInteractive = null;
        let anc = composedParent(el);
        while (anc && anc instanceof Element) {
          if (anc.matches(interactiveOuterSel)) {
            parentInteractive = anc;
            break;
          }
          anc = composedParent(anc);
        }
        if (!parentInteractive) continue;
        if (!isComposedVisible(parentInteractive)) continue;
        findings.push({
          code: "NESTED_INTERACTIVE",
          severity: "error",
          target: targetMeta(el),
          measured: {
            innerTag: el.tagName.toLowerCase(),
            outerTag: parentInteractive.tagName.toLowerCase(),
            outerSelector: buildSelector(parentInteractive),
          },
          cause: "Interactive <" + el.tagName.toLowerCase() + "> is nested inside interactive <" + parentInteractive.tagName.toLowerCase() + "> (" + buildSelector(parentInteractive) + ")",
        });
      }

      // 14. WAI-ARIA 1.2 enumerated/boolean state token validation
      const ariaBool = new Set(["true", "false"]);
      const ariaBoolUndef = new Set(["true", "false", "undefined"]);
      const ariaTristate = new Set(["true", "false", "mixed", "undefined"]);
      const ariaStateDomains = [
        ["aria-hidden", ariaBoolUndef],
        ["aria-disabled", ariaBool],
        ["aria-modal", ariaBool],
        ["aria-multiline", ariaBool],
        ["aria-multiselectable", ariaBool],
        ["aria-readonly", ariaBool],
        ["aria-required", ariaBool],
        ["aria-busy", ariaBool],
        ["aria-atomic", ariaBool],
        ["aria-expanded", ariaBoolUndef],
        ["aria-selected", ariaBoolUndef],
        ["aria-checked", ariaTristate],
        ["aria-pressed", ariaTristate],
        ["aria-current", new Set(["page", "step", "location", "date", "time", "true", "false"])],
        ["aria-live", new Set(["off", "polite", "assertive"])],
        ["aria-sort", new Set(["ascending", "descending", "none", "other"])],
        ["aria-orientation", new Set(["horizontal", "vertical", "undefined"])],
        ["aria-autocomplete", new Set(["inline", "list", "both", "none"])],
        ["aria-haspopup", new Set(["false", "true", "menu", "listbox", "tree", "grid", "dialog"])],
        ["aria-invalid", new Set(["grammar", "false", "spelling", "true"])],
      ];
      const ariaStateSel = ariaStateDomains.map(([a]) => "[" + a + "]").join(", ");
      for (const el of queryAllComposed(ariaStateSel)) {
        if (hasComposedAncestor(el, "[data-kiku-ignore], [inert]")) continue;
        if (!isComposedVisible(el)) continue;
        const hiddenAnc = hasComposedAncestor(el, '[aria-hidden="true"]');
        for (const [attr, allowed] of ariaStateDomains) {
          if (!el.hasAttribute(attr)) continue;
          if (attr !== "aria-hidden" && hiddenAnc) continue;
          const raw = el.getAttribute(attr);
          if (raw == null) continue;
          const val = raw.trim();
          if (!val) continue;
          if (!allowed.has(val)) {
            findings.push({
              code: "INVALID_ARIA_STATE",
              severity: "error",
              target: targetMeta(el),
              measured: { attribute: attr, value: val.slice(0, 60) },
              cause: attr + "=\\"" + val.slice(0, 40) + "\\" is not a valid WAI-ARIA 1.2 token value",
            });
            break;
          }
        }
      }
    }

    sampleDeferredCardCorners(deferredCards, findings, aesthetics?.maxCardBorderRadiusPx);
    return {
      findings,
      suppressedCount,
      skippedComplexBackgroundCount,
      complexCandidates,
      antiHackCounts: {
        ignore: document.querySelectorAll("[data-kiku-ignore]").length,
        allowOverflow: document.querySelectorAll("[data-allow-overflow]").length,
      },
    };
  }

  const modalTriggers = '[data-custom-open], [data-micromodal-trigger], [data-modal-target], [data-modal-toggle], [data-bs-toggle="modal"], [data-toggle="modal"], [onclick*="showModal"]';
  const dialogSelector = 'dialog[open], [role="dialog"], [role="alertdialog"]';
  const priorDialogs = new WeakMap();

  function modalTargetId(el) {
    const href = el.getAttribute("href") || "";
    const target = el.getAttribute("data-custom-open") || el.getAttribute("data-micromodal-trigger") || el.getAttribute("data-modal-target") ||
      el.getAttribute("data-bs-target") || el.getAttribute("data-target") || el.getAttribute("data-modal-toggle") ||
      (href.startsWith("#") ? href : "");
    return target.trim().replace(/^#/, "");
  }

  function triggerTarget(el, id) {
    return el.getRootNode().getElementById(id) || document.getElementById(id);
  }

  function sameDocumentAnchor(el) {
    if (!el || typeof el.href !== "string" || !el.href) return false;
    return el.href.split("#")[0] === location.href.split("#")[0];
  }

  function fragmentTarget(trigger, href) {
    if (!href.startsWith("#") || href.length < 2 || href.startsWith("#!") || href.startsWith("#/")) return null;
    if (!sameDocumentAnchor(trigger)) return null;
    let id = href.slice(1);
    try { id = decodeURIComponent(id); } catch { /* A literal percent sign is valid in an id. */ }
    return triggerTarget(trigger, id);
  }

  function visibleDialogs(trigger) {
    const root = trigger.getRootNode();
    const dialogs = Array.from(root.querySelectorAll(dialogSelector));
    if (root !== document) dialogs.push(...document.querySelectorAll(dialogSelector));
    return dialogs.filter(el => isVisible(el) && isComposedVisible(el));
  }

  function rememberDialogs(trigger) {
    priorDialogs.set(trigger, new Set(visibleDialogs(trigger)));
  }

  function resolvePanelAndPositioner(trigger, adapter, kind) {
    const triggerRoot = typeof trigger.getRootNode === "function" ? trigger.getRootNode() : document;
    const idRoot = triggerRoot && typeof triggerRoot.getElementById === "function" ? triggerRoot : document;
    const getById = (id) => triggerTarget(trigger, id);

    if (adapter === "native-unannotated" || adapter === "declarative-modal") {
      const id = adapter === "declarative-modal" && modalTargetId(trigger);
      const target = id && getById(id);
      const panel = visibleDialogs(trigger).find(el =>
        (!id || target?.contains(el)) && !priorDialogs.get(trigger)?.has(el)) ||
        (target && target.matches(".is-open") && isVisible(target) && isComposedVisible(target) ? target : null);
      return { panel, positioner: panel };
    }

    if (kind === "tooltip") {
      const desc = trigger.getAttribute("interestfor") || trigger.getAttribute("aria-describedby") || "";
      for (const tid of desc.trim().split(/\\s+/)) {
        if (!tid) continue;
        const tip = getById(tid);
        if (tip && (tip.getAttribute("role") === "tooltip" || trigger.hasAttribute("interestfor"))) {
          const positioner =
            tip.closest('[data-slot="positioner"], [data-part="positioner"], [data-side], [data-radix-popper-content-wrapper]') ||
            tip;
          return { panel: tip, positioner };
        }
      }
      const wrap = trigger.closest('.k-tooltip, [data-tooltip], [data-role="tooltip"]');
      const localTip = wrap && wrap.querySelector('[role="tooltip"]');
      if (localTip && localTip !== trigger) return { panel: localTip, positioner: localTip };
      const nextSib = trigger.nextElementSibling;
      if (nextSib && nextSib.getAttribute("role") === "tooltip") {
        return { panel: nextSib, positioner: nextSib };
      }
      if (trigger.matches('[data-scope="tooltip"][data-part="trigger"], [data-slot="tooltip-trigger"]')) {
        const portalTip =
          (idRoot !== document && typeof idRoot.querySelector === "function"
            ? idRoot.querySelector('[role="tooltip"]:not([hidden])')
            : null) ||
          document.querySelector(
            '[role="tooltip"][data-state="delayed-open"], [role="tooltip"][data-state="instant-open"], [role="tooltip"][data-open]'
          );
        if (portalTip) {
          const positioner =
            portalTip.closest('[data-slot="positioner"], [data-part="positioner"], [data-side], [data-radix-popper-content-wrapper]') ||
            portalTip;
          return { panel: portalTip, positioner };
        }
      }
      return { panel: null, positioner: null };
    }

    const cmdFor = trigger.getAttribute("commandfor");
    if (cmdFor) {
      const panel = getById(cmdFor);
      if (panel) return { panel, positioner: panel };
    }
    const popTarget = trigger.getAttribute("popovertarget");
    if (popTarget) {
      const panel = getById(popTarget);
      if (panel) return { panel, positioner: panel };
    }
    const controls = trigger.getAttribute("aria-controls") || trigger.getAttribute("aria-owns");
    if (controls) {
      for (const cid of controls.trim().split(/\\s+/)) {
        if (!cid) continue;
        const panel = getById(cid);
        if (panel) {
          const positioner =
            panel.closest('[data-slot="positioner"], [data-part="positioner"], [data-side], [data-radix-popper-content-wrapper]') ||
            panel;
          return { panel, positioner };
        }
      }
    }
    if (trigger.tagName === "A" && (kind === "tabs" || kind === "popover" || kind === "accordion")) {
      const panel = fragmentTarget(trigger, (trigger.getAttribute("href") || "").trim());
      if (panel && !composedContains(panel, trigger)) return { panel, positioner: panel };
    }
    const scope = trigger.closest("[data-role]");
    if (scope) {
      const panel = scope.querySelector('[data-slot="panel"]');
      const positioner = scope.querySelector('[data-slot="positioner"]') || panel;
      if (panel) return { panel, positioner };
    }
    if (kind === "combobox") {
      const localScope = trigger.closest("[data-reference-combobox], [data-reference-select], [data-scope]") || trigger.parentElement;
      const localListbox = localScope && localScope.querySelector('[role="listbox"]');
      if (localListbox) {
        const positioner =
          localListbox.closest('[data-slot="positioner"], [data-part="positioner"], [data-side], [data-radix-popper-content-wrapper]') ||
          localListbox;
        return { panel: localListbox, positioner };
      }
      const openListboxSel = '[role="listbox"]:not([hidden])[data-open], [role="listbox"]:not([hidden])[data-state="open"], [data-radix-popper-content-wrapper] [role="listbox"]';
      const openListbox =
        (idRoot !== document && typeof idRoot.querySelector === "function" ? idRoot.querySelector(openListboxSel) : null) ||
        document.querySelector(openListboxSel);
      if (openListbox) {
        const positioner =
          openListbox.closest('[data-slot="positioner"], [data-part="positioner"], [data-side], [data-radix-popper-content-wrapper]') ||
          openListbox;
        return { panel: openListbox, positioner };
      }
    }
    if (kind === "dialog") {
      const dialogSel = 'dialog[open], [role="dialog"][data-open], [role="dialog"][data-state="open"]';
      const openDialog =
        (idRoot !== document && typeof idRoot.querySelector === "function" ? idRoot.querySelector(dialogSel) : null) ||
        document.querySelector(dialogSel);
      if (openDialog) {
        const positioner = openDialog.closest('[data-slot="positioner"]') || openDialog;
        return { panel: openDialog, positioner };
      }
    }
    if (trigger.tagName === "SUMMARY" && trigger.parentElement?.tagName === "DETAILS") {
      return { panel: trigger.parentElement, positioner: trigger.parentElement };
    }
    if (kind === "tabs" && trigger.id && typeof idRoot.querySelector === "function") {
      const panel = idRoot.querySelector('[role="tabpanel"][aria-labelledby~="' + CSS.escape(trigger.id) + '"]');
      if (panel) return { panel, positioner: panel };
    }
    if (kind === "accordion" && trigger.getAttribute("aria-expanded") === "true") {
      const header = trigger.closest("h1, h2, h3, h4, h5, h6, [data-accordion-header]") || trigger;
      const next = header.nextElementSibling;
      if (next && (next.getAttribute("role") === "region" || next.hasAttribute("data-accordion-panel") || isVisible(next))) {
        return { panel: next, positioner: next };
      }
    }
    return { panel: null, positioner: null };
  }

  function isWidgetOpen(trigger, adapter, kind) {
    if (adapter === "native-unannotated" || adapter === "declarative-modal") {
      return !!resolvePanelAndPositioner(trigger, adapter, kind).panel;
    }
    const { panel } = resolvePanelAndPositioner(trigger, adapter, kind);
    if (kind !== "tooltip" && isMarkedOpen(trigger, panel)) return true;
    return Boolean(panel && isVisible(panel) && isComposedVisible(panel));
  }

  // The page itself says that the panel is open, whatever can be seen of it.
  function isMarkedOpen(trigger, panel) {
    if (trigger.getAttribute("aria-expanded") === "true") return true;
    if (trigger.hasAttribute("data-popup-open")) return true;
    if (trigger.getAttribute("data-state") === "open") return true;
    if (!panel) return false;
    if (panel.tagName === "DIALOG" && panel.hasAttribute("open")) return true;
    if (panel.tagName === "DETAILS" && panel.hasAttribute("open")) return true;
    try {
      if (panel.matches(":popover-open")) return true;
    } catch {}
    if (panel.hasAttribute("data-open")) return true;
    return panel.getAttribute("data-state") === "open";
  }

  function inTopLayer(el) {
    try { return el.matches(":popover-open") || el.matches("dialog:modal"); }
    catch { return false; }
  }

  // Whether any of the element's box, or of a part such as text that overflows it, can be painted inside the viewport. With byScroll, a place that the user can scroll to counts too. Boxes are compared upright, so a
  // rotated clip counts as larger than it is and the answer stays "yes" when in doubt.
  function reachesViewport(el, part = null, byScroll = false) {
    const box = part?.rect ?? el.getBoundingClientRect();
    const x = [box.left, box.right];
    const y = [box.top, box.bottom];
    const overlap = (range, start, end) => Math.min(range[1], end) - Math.max(range[0], start) >= 1;
    const cut = (range, start, end, scroller = null, cs = null, scale = 1) => {
      if (overlap(range, start, end)) {
        range[0] = Math.max(range[0], start); range[1] = Math.min(range[1], end);
        return;
      }
      let reachable = false;
      if (scroller && /^(?:auto|scroll|visible)$/.test(range === x ? cs.overflowX : cs.overflowY)) {
        const size = (range === x ? scroller.scrollWidth : scroller.scrollHeight) * scale;
        const at = (range === x ? scroller.scrollLeft : scroller.scrollTop) * scale;
        const first = range === x && cs.direction === "rtl" ? end - at - size : start - at;
        reachable = overlap(range, first, first + size);
      }
      range[0] = start; range[1] = reachable ? end : start;
    };
    if (!byScroll && (!overlap(x, 0, window.innerWidth) || !overlap(y, 0, window.innerHeight))) return false;
    let position = part?.position ?? getComputedStyle(el).position;
    let topLayer = false;
    let fixed = position === "fixed";
    for (let cur = el; cur && !topLayer; cur = composedParentOf(cur)) {
      const cs = getComputedStyle(cur);
      // clip-path cuts every descendant, overflow only those whose containing block is inside.
      if (isElementClipPathEmpty(cur, cs)) return false;
      if ((part?.inside || cur !== el) && cur !== document.body && cur !== document.documentElement && cs.display !== "contents" &&
          (createsFixedContainingBlock(cs) || cs.transformStyle === "preserve-3d" ||
            (position !== "fixed" && (position !== "absolute" || cs.position !== "static")))) {
        position = cs.position;
        fixed = position === "fixed";
        if (cs.display !== "inline") {
          const r = cur.getBoundingClientRect();
          const o = resolveOverflowClipInfo(cur, cs);
          const sx = o.ancW > 0 ? r.width / o.ancW : 1;
          const sy = o.ancH > 0 ? r.height / o.ancH : 1;
          const scroller = byScroll ? cur : null;
          if (clipsAxis(cs.overflowX, cs)) cut(x, r.left + o.padL * sx, r.left + o.padR * sx, scroller, cs, sx);
          if (clipsAxis(cs.overflowY, cs)) cut(y, r.top + o.padT * sy, r.top + o.padB * sy, scroller, cs, sy);
        }
      }
      topLayer = inTopLayer(cur);
    }
    const root = getComputedStyle(document.documentElement);
    const page = root.overflowX === "visible" && root.overflowY === "visible" && document.body ? getComputedStyle(document.body) : root;
    const scroller = byScroll && !fixed && !topLayer ? document.scrollingElement || document.documentElement : null;
    cut(x, 0, window.innerWidth, scroller, page);
    cut(y, 0, window.innerHeight, scroller, page);
    return x[1] - x[0] >= 1 && y[1] - y[0] >= 1;
  }

  // Text that overflows the box of its element.
  function textParts(el) {
    const range = document.createRange();
    return flatChildNodes(el).filter((node) => node.nodeType === 3 && node.nodeValue.trim()).map((node) => {
      range.selectNodeContents(node);
      return { inside: true, position: "static", rect: range.getBoundingClientRect() };
    });
  }

  // The children that are rendered inside the node: those of its shadow root, or the nodes assigned to a slot.
  function flatChildNodes(node) {
    const assigned = node.localName === "slot" && node.assignedNodes ? node.assignedNodes() : [];
    return assigned.length ? assigned : Array.from((node.shadowRoot || node).childNodes);
  }

  // No script can measure generated content, list markers, or what a custom element keeps in a closed shadow root.
  function hasUnmeasurableBox(el, cs = getComputedStyle(el)) {
    return (!el.shadowRoot && Boolean(customElements.get(el.localName))) ||
      (cs.display.includes("list-item") && (cs.listStyleType !== "none" || cs.listStyleImage !== "none")) ||
      ["::before", "::after"].some((name) => {
        const { content, display } = getComputedStyle(el, name);
        return display !== "none" && !/^(?:none|normal|)$/.test(content);
      });
  }

  const popupHints = new WeakSet();
  const widgetIds = new WeakMap();
  const widgetById = new Map();
  let nextWidgetId = 0;

  function identifyWidget(el) {
    let id = widgetIds.get(el);
    if (id) {
      const existing = widgetById.get(id);
      if (existing && existing !== el && existing.isConnected) id = undefined;
    }
    if (!id) {
      do {
        id = "w-" + ++nextWidgetId;
      } while (widgetById.has(id) || queryComposedSelector('[data-kiku-wid="' + id + '"]'));
      widgetIds.set(el, id);
    }
    widgetById.set(id, el);
    if (el.getAttribute("data-kiku-wid") !== id) el.setAttribute("data-kiku-wid", id);
    return id;
  }

  function discoverWidgets(rootSelector, targetSelector) {
    const scope = rootSelector ? queryComposedSelector(rootSelector) : document;
    if (!scope) return [];

    const scopeRoots = collectShadowRoots(scope, true);
    const queryScope = (sel) => {
      const out = [];
      for (const r of scopeRoots) {
        for (const node of r.querySelectorAll(sel)) out.push(node);
      }
      return out;
    };

    const seen = new Set();
    const rawWidgets = [];
    const candidateCounts = new Map();
    function candidateSignature(el, rootPrefix) {
      const parent = composedParentOf(el);
      const key = JSON.stringify([rootPrefix, parent?.id || parent?.tagName || "", el.id, el.className,
        el.getAttribute("name"), el.getAttribute("aria-label"), el.textContent.trim().slice(0, 40)]);
      const index = candidateCounts.get(key) || 0;
      candidateCounts.set(key, index + 1);
      return "candidate|" + key + "|" + index;
    }
    const priorityMap = { dialog: 1, popover: 2, menu: 2, combobox: 3, tabs: 4, accordion: 5, switch: 6, disclosure: 7 };

    function tryAdd(el, adapter, kind, isModal) {
      if (!el || seen.has(el)) return;
      if (!isVisible(el) || !isComposedVisible(el)) return;
      if (hasComposedAncestor(el, "[data-kiku-ignore]")) return;
      const declaredDialog = el.getAttribute("aria-haspopup") === "dialog" || el.getAttribute("command") === "show-modal";
      if (el.hasAttribute("data-destructive") && !declaredDialog) return;
      if (el.matches("a[href]")) {
        const href = el.getAttribute("href").trim();
        const allowExplicitModalLink = adapter === "declarative-modal" &&
          (!href || /^javascript:/i.test(href) ||
            (sameDocumentAnchor(el) && (href === "#" || href === "#" + modalTargetId(el))));
        const controls = el.getAttribute("aria-controls")?.trim().split(/\\s+/)[0];
        const localAriaLink = adapter === "aria-generic" && sameDocumentAnchor(el) &&
          (kind === "tabs" || (el.hasAttribute("aria-expanded") && el.hasAttribute("aria-controls"))) &&
          ((href === "#" && (kind === "tabs" || Boolean(controls && triggerTarget(el, controls)))) ||
            Boolean(fragmentTarget(el, href)));
        if (!declaredDialog && !allowExplicitModalLink && !localAriaLink) return;
      }
      if (el.matches('[type="submit" i]')) return;
      seen.add(el);
      // An opener can remove its popup hint when it mounts the panel.
      if (adapter === "aria-generic" && kind === "popover") {
        const hp = el.getAttribute("aria-haspopup");
        if ((hp && hp !== "false") || el.matches("[commandfor], [popovertarget], " + modalTriggers)) popupHints.add(el);
        else popupHints.delete(el);
      }
      const id = identifyWidget(el);
      const explicitSrc = el.getAttribute("data-kiku-src") || null;
      const srcHint = explicitSrc || extractSourceHint(el);
      const clsStr = typeof el.className === "string" ? el.className : "";
      const sigSrc = srcHint ? srcHint.replace(/^stack:/, "").replace(/\\?[^:#]+(?=(?::\\d+){1,2}$)/, "") : null;
      const hasLineHint = Boolean(sigSrc && /:\\d+$/.test(sigSrc));
      const rootPrefix = typeof ShadowRoot !== "undefined" && el.getRootNode?.() instanceof ShadowRoot ? buildSelector(el.getRootNode().host) + "|" : "";
      const sig = explicitSrc || (hasLineHint ? kind + "|" + sigSrc : rootPrefix + kind + "|" + el.tagName + "|" + clsStr + "|" + (el.parentElement?.tagName || "") + "|" + (el.getAttribute("aria-haspopup") || ""));
      rawWidgets.push({
        id,
        kind,
        adapter,
        isModal,
        triggerSelector: '[data-kiku-wid="' + id + '"]',
        elementId: el.id || null,
        controls: el.getAttribute("aria-controls"),
        sourceHint: srcHint,
        textPreview: (el.textContent || "").trim().slice(0, 40) || null,
        priority: adapter === "native-unannotated" ? 10 : priorityMap[kind] || 9,
        sig: adapter === "native-unannotated" ? candidateSignature(el, rootPrefix) : sig,
      });
    }

    // 1. contract
    for (const el of queryScope('[data-role] [data-slot="trigger"]')) {
      const role = el.closest("[data-role]")?.getAttribute("data-role") || "popover";
      const kind =
        role === "dialog"
          ? "dialog"
          : role === "combobox"
            ? "combobox"
            : role === "switch"
              ? "switch"
              : role === "menu" || role === "select"
                ? "menu"
                : role === "accordion"
                  ? "accordion"
                  : "popover";
      tryAdd(el, "contract", kind, kind === "dialog");
    }

    // 2. ark-zag
    for (const el of queryScope('[data-scope][data-part="trigger"]')) {
      const sc = el.getAttribute("data-scope") || "popover";
      const kind = sc.includes("dialog")
        ? "dialog"
        : sc.includes("combobox") || sc.includes("select")
          ? "combobox"
          : sc.includes("switch")
            ? "switch"
            : sc.includes("menu")
              ? "menu"
              : "popover";
      tryAdd(el, "ark-zag", kind, kind === "dialog");
    }

    // 3. base-ui
    for (const el of queryScope('[data-base-ui-trigger], [data-popup-open], [aria-haspopup][data-base-ui]')) {
      const hp = el.getAttribute("aria-haspopup");
      const roleAttr = el.getAttribute("role");
      const kind = hp === "dialog" ? "dialog" : roleAttr === "combobox" ? "combobox" : hp === "menu" || hp === "listbox" ? "menu" : "popover";
      tryAdd(el, "base-ui", kind, kind === "dialog");
    }

    // 4. radix
    for (const el of queryScope('[aria-haspopup][data-state]')) {
      const hp = el.getAttribute("aria-haspopup");
      const roleAttr = el.getAttribute("role");
      const kind = hp === "dialog" ? "dialog" : roleAttr === "combobox" ? "combobox" : hp === "menu" || hp === "listbox" ? "menu" : "popover";
      tryAdd(el, "radix", kind, kind === "dialog");
    }

    // 5. native
    for (const el of queryScope('[commandfor][command]')) {
      const cmd = (el.getAttribute("command") || "").toLowerCase();
      if (cmd === "show-modal") tryAdd(el, "native", "dialog", true);
      else if (cmd.includes("popover")) tryAdd(el, "native", "popover", false);
    }
    for (const el of queryScope("[popovertarget]")) {
      tryAdd(el, "native", "popover", false);
    }
    for (const el of queryScope("details > summary")) {
      tryAdd(el, "native", "disclosure", false);
    }

    // 6. aria-generic
    for (const el of queryScope('[aria-haspopup], [aria-expanded][aria-controls], [role="tab"], [role="combobox"], [role="switch"]')) {
      const roleAttr = el.getAttribute("role");
      const hp = el.getAttribute("aria-haspopup");
      if (roleAttr === "tab") {
        tryAdd(el, "aria-generic", "tabs", false);
      } else if (roleAttr === "switch") {
        if (!el.matches(':disabled, [aria-disabled="true"], [aria-readonly="true"]')) {
          tryAdd(el, "aria-generic", "switch", false);
        }
      } else if (roleAttr === "combobox") {
        if (!el.matches(':disabled, [aria-disabled="true"], [readonly], [aria-readonly="true"]')) {
          tryAdd(el, "aria-generic", "combobox", false);
        }
      } else {
        const accScope = el.closest('[data-role="accordion"], [data-kiku-primitive="accordion"]');
        const kind = accScope
          ? "accordion"
          : hp === "dialog"
            ? "dialog"
            : hp === "menu" || hp === "listbox"
              ? "menu"
              : "popover";
        tryAdd(el, "aria-generic", kind, kind === "dialog");
      }
    }

    for (const el of queryScope(modalTriggers)) {
      if (hasComposedAncestor(el, ':disabled, [inert], [aria-disabled="true"], [data-destructive]') ||
          el.matches('[download], [formaction]') || (el.form && el.type !== "button")) continue;
      const id = modalTargetId(el);
      if (!id && el.matches("[data-micromodal-trigger], [data-modal-target], [data-bs-target]")) continue;
      const target = id && triggerTarget(el, id);
      if (id && (!target || composedContains(target, el))) continue;
      if (el.hasAttribute("data-custom-open")) {
        const dialog = 'dialog, [role="dialog"], [role="alertdialog"]';
        if (!el.getAttribute("data-custom-open").trim() || !target ||
            !(target.matches(dialog + ", .modal") || target.querySelector(dialog))) continue;
      }
      tryAdd(el, "declarative-modal", "dialog", true);
    }

    // Some buttons acquire aria-controls only when their panel mounts. Never
    // expand this fallback to links, form actions or generic clickable nodes.
    for (const el of queryScope('button[aria-expanded="false"]:not([aria-controls]):not([aria-haspopup])')) {
      if (el.matches(':disabled, [aria-disabled="true"], [command], [formaction], [role]:not([role="button"])') ||
          hasComposedAncestor(el, '[inert], [data-destructive]') || el.type === "reset" || (el.form && el.type !== "button")) continue;
      tryAdd(el, "aria-generic", "popover", false);
    }

    // Only speculate when a closed native dialog has no known invoker.
    const unreferenced = queryScope("dialog:not([open])").some(dialog => {
      if (!dialog.id) return true;
      return !Array.from(seen).some(el => {
        const ids = [el.getAttribute("commandfor"), modalTargetId(el),
          ...(el.getAttribute("aria-controls") || "").trim().split(/\\s+/)];
        if (ids.includes(dialog.id) && triggerTarget(el, dialog.id) === dialog) return true;
        const handler = el.getAttribute("onclick") || "";
        return handler.includes("showModal") && handler.split(/[^\\w$-]+/).includes(dialog.id);
      });
    });
    if (unreferenced) {
      const sessionAction = /\\b(?:log\\s*[-_]?\\s*(?:out|off)|sign\\s*[-_]?\\s*out|unsubscribe|delete\\s*[-_]?\\s*account)\\b|ログアウト|サインアウト|退会/i;
      let candidates = 0;
      for (const el of queryScope("button")) {
        if (seen.has(el) || el.matches(modalTriggers) ||
            el.matches(':disabled, [command], [commandfor], [formaction], [type="reset" i], [role]:not([role="button"])') ||
            (el.form && el.type !== "button") ||
            hasComposedAncestor(el, 'dialog, [inert], [data-destructive], [aria-disabled="true"]')) continue;
        const labelledBy = (el.getAttribute("aria-labelledby") || "").split(/\\s+/)
          .map(id => id && triggerTarget(el, id)?.textContent).join(" ");
        if ([labelledBy, el.getAttribute("aria-label"), el.textContent, el.title, el.id, el.name]
            .some(label => label && sessionAction.test(label))) continue;
        tryAdd(el, "native-unannotated", "dialog", true);
        if (seen.has(el) && ++candidates === 4) break;
      }
    }

    if (targetSelector !== undefined) {
      const id = queryComposedSelector(targetSelector)?.getAttribute("data-kiku-wid");
      const match = rawWidgets.find(w => w.id === id);
      return match ? [{ ...match, groupEdge: "first", groupSize: 1 }] : [];
    }

    // Structural signature representative sampling: if >=3 identical triggers, keep only first & last
    const groups = new Map();
    for (const w of rawWidgets) {
      const g = groups.get(w.sig) || [];
      g.push(w);
      groups.set(w.sig, g);
    }
    const sampled = [];
    for (const g of groups.values()) {
      sampled.push({ ...g[0], groupEdge: "first", groupSize: g.length });
      if (g.length > 1) sampled.push({ ...g[g.length - 1], groupEdge: "last", groupSize: g.length });
    }

    return sampled
      .sort((a, b) => a.priority - b.priority)
      .slice(0, 30);
  }

  function queryComposedSelector(sel) {
    if (!sel) return null;
    if (sel.includes(" >>> ")) {
      const parts = sel.split(" >>> ");
      let root = document;
      let el = null;
      for (let i = 0; i < parts.length; i++) {
        if (!root) return null;
        el = root.querySelector(parts[i]);
        if (!el) return null;
        if (i < parts.length - 1) root = el.shadowRoot;
      }
      return el;
    }
    const widMatch = /^\\[data-kiku-wid="([^"]+)"\\]$/.exec(sel);
    if (widMatch) {
      const cached = widgetById.get(widMatch[1]);
      if (cached && cached.isConnected && cached.getAttribute("data-kiku-wid") === widMatch[1]) {
        return cached;
      }
    }
    const direct = document.querySelector(sel);
    if (direct) return direct;
    for (const r of collectShadowRoots(document, false)) {
      if (r === document) continue;
      try {
        const hit = r.querySelector(sel);
        if (hit) return hit;
      } catch {}
    }
    return null;
  }

  function motionAt(root) {
    const animations = new Set();
    for (const scope of collectShadowRoots(root, false)) {
      for (const animation of scope.getAnimations?.({ subtree: true }) || []) animations.add(animation);
    }
    return animations;
  }

  const KEYFRAME_META = new Set(["offset", "computedOffset", "easing", "composite"]);

  function extractEasingStops(easing) {
    if (typeof easing !== "string" || !easing) return [];
    const stops = [];
    const linStart = easing.indexOf("linear(");
    if (linStart >= 0) {
      const inner = easing.slice(linStart + 7, easing.lastIndexOf(")"));
      const parts = inner.split(",").map((s) => s.trim()).filter(Boolean);
      const explicit = [];
      for (let i = 0; i < parts.length; i++) {
        const matches = parts[i].match(/-?\\d*\\.?\\d+%/g);
        if (matches && matches.length > 0) {
          const vals = matches.map((m) => Math.min(1, Math.max(0, parseFloat(m) / 100)));
          explicit.push(vals);
          for (const v of vals) stops.push(v);
        } else {
          explicit.push(null);
        }
      }
      if (explicit.length > 1) {
        const resolved = explicit.map((vals) => (vals ? vals[vals.length - 1] : null));
        if (resolved[0] === null) resolved[0] = 0;
        if (resolved[resolved.length - 1] === null) resolved[resolved.length - 1] = 1;
        let runStart = 0;
        for (let i = 1; i < resolved.length; i++) {
          if (resolved[i] !== null) {
            const count = i - runStart;
            if (count > 1) {
              const a = resolved[runStart];
              const b = resolved[i];
              for (let j = 1; j < count; j++) {
                const v = a + (j / count) * (b - a);
                resolved[runStart + j] = v;
                stops.push(v);
              }
            }
            runStart = i;
          }
        }
        const sorted = Array.from(new Set(stops)).sort((a, b) => a - b);
        for (let i = 0; i + 1 < sorted.length; i++) {
          stops.push((sorted[i] + sorted[i + 1]) / 2);
        }
      }
    }
    const stepMatch = /steps\\(\\s*(\\d+)/.exec(easing);
    if (stepMatch) {
      const n = parseInt(stepMatch[1], 10);
      if (n >= 2 && n <= 64) {
        for (let i = 1; i < n; i++) stops.push(i / n);
      }
    }
    return stops;
  }

  function computeEffectiveTiming(timing) {
    const iterDur = typeof timing.duration === "number" ? timing.duration : 0;
    const activeDur = typeof timing.activeDuration === "number" ? timing.activeDuration : 0;
    const delay = typeof timing.delay === "number" ? timing.delay : 0;
    const endDelay = typeof timing.endDelay === "number" ? timing.endDelay : 0;
    const rawEnd = typeof timing.endTime === "number"
      ? timing.endTime
      : (Number.isFinite(activeDur) ? Math.max(0, delay + activeDur + endDelay) : Infinity);
    const startWindow = Math.max(0, delay);
    const activeEnd = Number.isFinite(activeDur) ? Math.min(delay + activeDur, rawEnd) : Infinity;
    const effectiveActiveDuration = Number.isFinite(activeEnd)
      ? Math.max(0, activeEnd - startWindow)
      : activeDur;
    return { iterDur, activeDur, delay, startWindow, activeEnd, effectiveActiveDuration };
  }

  function isElementPainted(cs) {
    return cs.display !== "none" &&
      cs.visibility !== "hidden" &&
      cs.visibility !== "collapse" &&
      parseFloat(cs.opacity) > 0;
  }

  const FIXED_CB_WILL_CHANGE = new Set([
    "transform", "translate", "scale", "rotate", "perspective",
    "filter", "backdrop-filter", "-webkit-backdrop-filter", "contain",
  ]);

  function hasPaintContain(cs) {
    // CSS Containment §3.1: containment and content-visibility do not apply to non-replaced inline or contents boxes.
    if (cs.display === "inline" || cs.display === "contents") return false;
    if (cs.contentVisibility === "auto") return true;
    return (cs.contain || "").split(" ").some((t) => t === "paint" || t === "content" || t === "strict");
  }

  function createsFixedContainingBlock(cs) {
    if (cs.display === "contents") return false;
    // CSS Filter Effects §2: filter and backdrop-filter establish a fixed containing block even on inline boxes.
    if (cs.filter !== "none" ||
        (cs.backdropFilter && cs.backdropFilter !== "none") ||
        (cs.webkitBackdropFilter && cs.webkitBackdropFilter !== "none")) return true;
    if (cs.willChange && cs.willChange !== "auto" &&
        cs.willChange.split(",").some((p) => {
          const t = p.trim();
          return t === "filter" || t === "backdrop-filter" || t === "-webkit-backdrop-filter";
        })) return true;
    if (cs.display === "inline") return false;
    if (hasPaintContain(cs)) return true;
    if ((cs.contain || "").split(" ").some((t) => t === "layout")) return true;
    if (cs.transform !== "none" || cs.perspective !== "none") return true;
    if ((cs.translate && cs.translate !== "none") ||
        (cs.scale && cs.scale !== "none") ||
        (cs.rotate && cs.rotate !== "none")) return true;
    if (cs.willChange && cs.willChange !== "auto" &&
        cs.willChange.split(",").some((p) => FIXED_CB_WILL_CHANGE.has(p.trim()))) return true;
    return false;
  }

  function splitTopLevelTokens(str) {
    const out = [];
    let cur = "";
    let depth = 0;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (ch === "(") depth++;
      else if (ch === ")" && depth > 0) depth--;
      if (depth === 0 && (ch === " " || ch === "\\t" || ch === "\\n")) {
        if (cur) { out.push(cur); cur = ""; }
      } else {
        cur += ch;
      }
    }
    if (cur) out.push(cur);
    return out;
  }

  function extractShapeArgs(cp, name) {
    const idx = cp.indexOf(name + "(");
    if (idx < 0) return null;
    const start = idx + name.length + 1;
    let depth = 1;
    for (let i = start; i < cp.length; i++) {
      if (cp[i] === "(") depth++;
      else if (cp[i] === ")") {
        depth--;
        if (depth === 0) return cp.slice(start, i);
      }
    }
    return null;
  }

  function resolveClipLen(expr, basis) {
    const s = (expr || "").trim();
    if (!s || s === "auto") return NaN;
    let pos = 0;
    const skipWs = () => {
      while (pos < s.length && (s[pos] === " " || s[pos] === "\\t" || s[pos] === "\\n")) pos++;
    };
    const parseExpr = () => {
      let left = parseTerm();
      if (!Number.isFinite(left)) return NaN;
      while (true) {
        skipWs();
        const ch = s[pos];
        if (ch !== "+" && ch !== "-") break;
        pos++;
        const right = parseTerm();
        if (!Number.isFinite(right)) return NaN;
        left = ch === "+" ? left + right : left - right;
      }
      return left;
    };
    const parseTerm = () => {
      let left = parseUnary();
      if (!Number.isFinite(left)) return NaN;
      while (true) {
        skipWs();
        const ch = s[pos];
        if (ch !== "*" && ch !== "/") break;
        pos++;
        const right = parseUnary();
        if (!Number.isFinite(right) || (ch === "/" && right === 0)) return NaN;
        left = ch === "*" ? left * right : left / right;
      }
      return left;
    };
    const parseUnary = () => {
      skipWs();
      if (s[pos] === "+") { pos++; return parseUnary(); }
      if (s[pos] === "-") { pos++; return -parseUnary(); }
      return parsePrimary();
    };
    const parsePrimary = () => {
      skipWs();
      if (s[pos] === "(") {
        pos++;
        const v = parseExpr();
        skipWs();
        if (s[pos] !== ")") return NaN;
        pos++;
        return v;
      }
      const fnMatch = /^(calc|min|max|clamp)\\(/i.exec(s.slice(pos));
      if (fnMatch) {
        const fn = fnMatch[1].toLowerCase();
        pos += fnMatch[0].length;
        const args = [];
        while (true) {
          const v = parseExpr();
          if (!Number.isFinite(v)) return NaN;
          args.push(v);
          skipWs();
          if (s[pos] === ",") { pos++; continue; }
          if (s[pos] === ")") { pos++; break; }
          return NaN;
        }
        if (fn === "calc") return args.length === 1 ? args[0] : NaN;
        if (fn === "min") return Math.min(...args);
        if (fn === "max") return Math.max(...args);
        if (fn === "clamp") return args.length === 3 ? Math.max(args[0], Math.min(args[1], args[2])) : NaN;
        return NaN;
      }
      const numMatch = /^(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:e[+-]?\\d+)?/i.exec(s.slice(pos));
      if (!numMatch) return NaN;
      const num = parseFloat(numMatch[0]);
      pos += numMatch[0].length;
      if (s[pos] === "%") { pos++; return (num / 100) * basis; }
      if (s.slice(pos, pos + 2).toLowerCase() === "px") { pos += 2; return num; }
      const nextCh = s[pos];
      if (nextCh && /[a-z]/i.test(nextCh)) return NaN;
      return num;
    };
    const out = parseExpr();
    skipWs();
    return pos === s.length ? out : NaN;
  }

  function resolveClipRefBox(cs, borderW, borderH) {
    const cp = (cs.clipPath || "").trim();
    if (cp.includes("content-box")) {
      const w = Math.max(0, borderW - (parseFloat(cs.borderLeftWidth) || 0) - (parseFloat(cs.borderRightWidth) || 0) -
        (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0));
      const h = Math.max(0, borderH - (parseFloat(cs.borderTopWidth) || 0) - (parseFloat(cs.borderBottomWidth) || 0) -
        (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0));
      return [w, h];
    }
    if (cp.includes("padding-box")) {
      const w = Math.max(0, borderW - (parseFloat(cs.borderLeftWidth) || 0) - (parseFloat(cs.borderRightWidth) || 0));
      const h = Math.max(0, borderH - (parseFloat(cs.borderTopWidth) || 0) - (parseFloat(cs.borderBottomWidth) || 0));
      return [w, h];
    }
    if (cp.includes("margin-box")) {
      const w = Math.max(0, borderW + (parseFloat(cs.marginLeft) || 0) + (parseFloat(cs.marginRight) || 0));
      const h = Math.max(0, borderH + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0));
      return [w, h];
    }
    return [borderW, borderH];
  }

  function simplifyPolygonPoints(rawPts) {
    let pts = rawPts.slice();
    let changed = true;
    let passes = 0;
    while (changed && pts.length >= 2 && passes++ < 64) {
      changed = false;
      // 1. Drop consecutive duplicates and collapse 180-degree hairpins (A -> B -> A) in one stack pass.
      const stack = [];
      for (const pt of pts) {
        const last = stack[stack.length - 1];
        if (last && Math.abs(pt[0] - last[0]) <= 1e-6 && Math.abs(pt[1] - last[1]) <= 1e-6) {
          changed = true;
          continue;
        }
        const prev2 = stack[stack.length - 2];
        if (prev2 && Math.abs(pt[0] - prev2[0]) <= 1e-6 && Math.abs(pt[1] - prev2[1]) <= 1e-6) {
          stack.pop();
          changed = true;
          continue;
        }
        stack.push(pt);
      }
      while (stack.length > 1) {
        const first = stack[0];
        const last = stack[stack.length - 1];
        if (Math.abs(first[0] - last[0]) <= 1e-6 && Math.abs(first[1] - last[1]) <= 1e-6) {
          stack.pop();
          changed = true;
        } else if (stack.length > 2) {
          const second = stack[1];
          const prevLast = stack[stack.length - 2];
          if (Math.abs(second[0] - last[0]) <= 1e-6 && Math.abs(second[1] - last[1]) <= 1e-6) {
            stack.shift();
            stack.pop();
            changed = true;
          } else if (Math.abs(first[0] - prevLast[0]) <= 1e-6 && Math.abs(first[1] - prevLast[1]) <= 1e-6) {
            stack.pop();
            stack.pop();
            changed = true;
          } else {
            break;
          }
        } else {
          break;
        }
      }
      pts = stack;
      if (pts.length < 3) break;
      // 2. Drop strictly collinear pass-through vertices (A -> B -> C with B strictly between A and C).
      const pruned = [];
      const n = pts.length;
      for (let i = 0; i < n; i++) {
        const prev = pts[(i + n - 1) % n];
        const cur = pts[i];
        const next = pts[(i + 1) % n];
        const cross = (cur[0] - prev[0]) * (next[1] - cur[1]) - (cur[1] - prev[1]) * (next[0] - cur[0]);
        const dot = (cur[0] - prev[0]) * (next[0] - cur[0]) + (cur[1] - prev[1]) * (next[1] - cur[1]);
        if (Math.abs(cross) <= 1e-6 && dot > 0) {
          changed = true;
          continue;
        }
        pruned.push(cur);
      }
      pts = pruned;
    }
    return pts;
  }

  function isPolygonEmpty(rawPts, evenodd) {
    const pts = simplifyPolygonPoints(rawPts);
    if (pts.length < 3) return true;
    const ys = new Set();
    const n = pts.length;
    const edges = [];
    for (let i = 0; i < n; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[(i + 1) % n];
      ys.add(y1);
      if (Math.abs(y2 - y1) > 1e-9 || Math.abs(x2 - x1) > 1e-9) {
        edges.push([x1, y1, x2, y2, Math.min(y1, y2), Math.max(y1, y2), i]);
      }
    }
    // Sweep-line filtered pairwise edge intersections (bounded by work count rather than low vertex count).
    edges.sort((a, b) => a[4] - b[4]);
    let pairChecks = 0;
    for (let i = 0; i < edges.length && pairChecks < 100000; i++) {
      const [x1, y1, x2, y2, , maxY1, idx1] = edges[i];
      for (let j = i + 1; j < edges.length && pairChecks < 100000; j++) {
        if (edges[j][4] > maxY1) break;
        const [x3, y3, x4, y4, , , idx2] = edges[j];
        const diff = Math.abs(idx1 - idx2);
        if (diff === 1 || diff === n - 1) continue;
        pairChecks++;
        const den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
        if (Math.abs(den) < 1e-9) continue;
        const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / den;
        const u = -((x1 - x2) * (y1 - y3) - (y1 - y2) * (x1 - x3)) / den;
        if (t > 0 && t < 1 && u > 0 && u < 1) ys.add(y1 + t * (y2 - y1));
      }
    }
    const sortedY = Array.from(ys).sort((a, b) => a - b);
    if (sortedY.length < 2) return true;
    const scanWidthAt = (y) => {
      const crossings = [];
      for (let i = 0; i < n; i++) {
        const [x1, y1] = pts[i];
        const [x2, y2] = pts[(i + 1) % n];
        if ((y1 < y && y2 >= y) || (y2 < y && y1 >= y)) {
          const x = x1 + ((y - y1) / (y2 - y1)) * (x2 - x1);
          crossings.push([x, y2 > y1 ? 1 : -1]);
        }
      }
      crossings.sort((a, b) => a[0] - b[0]);
      let covered = 0;
      let acc = 0;
      for (let k = 0; k + 1 < crossings.length; k++) {
        acc += evenodd ? 1 : crossings[k][1];
        const inside = evenodd ? (acc & 1) === 1 : acc !== 0;
        if (inside) covered += crossings[k + 1][0] - crossings[k][0];
      }
      return covered;
    };
    const fracs = [0.13, 0.31, 0.5, 0.69, 0.87];
    let totalArea = 0;
    for (let s = 0; s + 1 < sortedY.length; s++) {
      const yA = sortedY[s];
      const yB = sortedY[s + 1];
      const dy = yB - yA;
      if (dy < 1e-6) continue;
      let sumW = 0;
      for (const f of fracs) sumW += scanWidthAt(yA + f * dy);
      totalArea += (sumW / fracs.length) * dy;
      if (totalArea >= 1e-5) return false;
    }
    return totalArea < 1e-5;
  }

  function isClipPathEmpty(cs, borderW, borderH) {
    if (cs.clip && cs.clip !== "auto" && (cs.position === "absolute" || cs.position === "fixed")) {
      const m = /^rect\\(([^)]+)\\)$/.exec(cs.clip.trim());
      if (m) {
        const parts = m[1].split(",").map((p) => p.trim());
        if (parts.length === 4) {
          const [t, r, b, l] = parts.map((p, idx) => resolveClipLen(p, idx % 2 === 0 ? borderH : borderW));
          if ((Number.isFinite(t) && Number.isFinite(b) && b <= t) ||
              (Number.isFinite(l) && Number.isFinite(r) && r <= l)) return true;
        }
      }
    }
    const cp = (cs.clipPath || "").trim();
    if (!cp || cp === "none") return false;
    const [w, h] = resolveClipRefBox(cs, borderW, borderH);
    const insetArgs = extractShapeArgs(cp, "inset");
    if (insetArgs !== null) {
      const body = insetArgs.split(/\\s+round\\b/)[0].trim();
      const toks = splitTopLevelTokens(body);
      if (toks.length >= 1 && toks.length <= 4) {
        const tTok = toks[0];
        const rTok = toks[1] ?? tTok;
        const bTok = toks[2] ?? tTok;
        const lTok = toks[3] ?? rTok;
        const t = resolveClipLen(tTok, h);
        const r = resolveClipLen(rTok, w);
        const b = resolveClipLen(bTok, h);
        const l = resolveClipLen(lTok, w);
        if ((Number.isFinite(t) && Number.isFinite(b) && t + b >= h) ||
            (Number.isFinite(l) && Number.isFinite(r) && l + r >= w)) return true;
      }
      return false;
    }
    const circleArgs = extractShapeArgs(cp, "circle");
    if (circleArgs !== null) {
      const radTok = circleArgs.split(/\\s+at\\b/)[0].trim();
      const r = resolveClipLen(radTok, Math.hypot(w, h) / Math.SQRT2);
      return Number.isFinite(r) && r <= 0;
    }
    const ellipseArgs = extractShapeArgs(cp, "ellipse");
    if (ellipseArgs !== null) {
      const toks = splitTopLevelTokens(ellipseArgs.split(/\\s+at\\b/)[0].trim());
      if (toks.length >= 2) {
        const rx = resolveClipLen(toks[0], w);
        const ry = resolveClipLen(toks[1], h);
        return (Number.isFinite(rx) && rx <= 0) || (Number.isFinite(ry) && ry <= 0);
      }
      return false;
    }
    const polyArgs = extractShapeArgs(cp, "polygon");
    if (polyArgs !== null) {
      const segs = polyArgs.split(",").map((s) => s.trim()).filter(Boolean);
      const evenodd = segs[0] === "evenodd";
      const startIdx = segs[0] === "nonzero" || evenodd ? 1 : 0;
      const pts = [];
      for (let i = startIdx; i < segs.length; i++) {
        const pair = splitTopLevelTokens(segs[i]);
        if (pair.length < 2) return false;
        const x = resolveClipLen(pair[0], w);
        const y = resolveClipLen(pair[1], h);
        if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
        pts.push([x, y]);
      }
      return isPolygonEmpty(pts, evenodd);
    }
    if (/^(?:content-box|padding-box|border-box|margin-box)$/.test(cp)) {
      return w <= 0 || h <= 0;
    }
    return false;
  }

  const IS_WEBKIT_ENGINE = /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium|Edg/.test(navigator.userAgent);
  const IS_BLINK_ENGINE = /AppleWebKit/.test(navigator.userAgent) && !IS_WEBKIT_ENGINE;
  const REPLACED_INLINE_TAGS = /^(?:IMG|CANVAS|VIDEO|AUDIO|IFRAME|INPUT|TEXTAREA|SELECT|OBJECT|EMBED|PROGRESS|METER)$/;
  const REPLACED_OR_PAINTED_TAGS = /^(?:IMG|CANVAS|VIDEO|AUDIO|IFRAME|INPUT|TEXTAREA|SELECT|BUTTON|HR|OBJECT|EMBED|PROGRESS|METER|FRAME|MARQUEE)$/;
  const SVG_NON_GRAPHICS_TAGS = /^(?:svg|g|a|defs|clipPath|mask|symbol|marker|pattern|linearGradient|radialGradient|filter|style|title|desc|metadata|switch)$/i;

  function isInlineFallbackObject(el) {
    if (el.tagName !== "OBJECT" || !el.firstChild) return false;
    try {
      const r = document.createRange();
      r.selectNodeContents(el);
      const rr = r.getBoundingClientRect();
      return rr.width > 0 || rr.height > 0;
    } catch {
      return false;
    }
  }

  function isReplacedInline(el) {
    if (!REPLACED_INLINE_TAGS.test(el.tagName)) return false;
    return el.tagName !== "OBJECT" || !isInlineFallbackObject(el);
  }

  function resolveBorderBoxDims(el, cs) {
    // Non-replaced display: inline ignores CSS width/height; offsetWidth/offsetHeight give untransformed box dims even under ancestor transforms.
    if (cs.display === "inline" && el instanceof HTMLElement && !isReplacedInline(el)) {
      return [el.offsetWidth, el.offsetHeight];
    }
    // WebKit's RenderLayer snaps clip-path border-box dimensions to integer layout pixels (matching offsetWidth/offsetHeight).
    if (IS_WEBKIT_ENGINE && el instanceof HTMLElement) {
      return [el.offsetWidth, el.offsetHeight];
    }
    // Blink/Gecko evaluate clip-path against sub-pixel layout dimensions.
    const rawW = cs.width && cs.width.endsWith("px") ? parseFloat(cs.width) : NaN;
    const rawH = cs.height && cs.height.endsWith("px") ? parseFloat(cs.height) : NaN;
    if (Number.isFinite(rawW) && Number.isFinite(rawH)) {
      if (cs.boxSizing === "border-box") return [rawW, rawH];
      const w = rawW + (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0) +
        (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
      const h = rawH + (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0) +
        (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
      return [w, h];
    }
    if (el instanceof HTMLElement) return [el.offsetWidth, el.offsetHeight];
    const rect = el.getBoundingClientRect();
    return [rect.width, rect.height];
  }

  function isElementClipPathEmpty(el, cs) {
    if (cs.display === "contents") return false;
    if ((!cs.clipPath || cs.clipPath === "none") && (!cs.clip || cs.clip === "auto")) return false;
    // clip-path evaluates in untransformed local layout coordinates (CSS Masking §7.1).
    const [baseW, baseH] = resolveBorderBoxDims(el, cs);
    return isClipPathEmpty(cs, baseW, baseH);
  }

  function clipsAxis(overflowVal, cs) {
    return overflowVal === "hidden" || overflowVal === "clip" ||
      overflowVal === "scroll" || overflowVal === "auto" || hasPaintContain(cs);
  }

  function resolveOverflowClipInfo(el, cs, overrideW = null, overrideH = null) {
    const [ancW, ancH] = (overrideW !== null && overrideH !== null)
      ? [overrideW, overrideH]
      : resolveBorderBoxDims(el, cs);
    const bL = parseFloat(cs.borderLeftWidth) || 0;
    const bR = parseFloat(cs.borderRightWidth) || 0;
    const bT = parseFloat(cs.borderTopWidth) || 0;
    const bB = parseFloat(cs.borderBottomWidth) || 0;
    const pL = parseFloat(cs.paddingLeft) || 0;
    const pR = parseFloat(cs.paddingRight) || 0;
    const pT = parseFloat(cs.paddingTop) || 0;
    const pB = parseFloat(cs.paddingBottom) || 0;
    const rawOcm = typeof cs.overflowClipMargin === "string" ? cs.overflowClipMargin.trim() : "";
    let ocmBox = "padding-box";
    let ocmLen = 0;
    if (rawOcm) {
      for (const tok of rawOcm.split(/\\s+/)) {
        if (tok === "content-box" || tok === "padding-box" || tok === "border-box") ocmBox = tok;
        else {
          const n = parseFloat(tok);
          if (Number.isFinite(n) && n > 0) ocmLen = n;
        }
      }
    }
    const canOcm = (ov) => ov === "clip" || (ov === "visible" && hasPaintContain(cs));
    // CSS Overflow 3 §3.2: overflow-clip-margin only applies when both axes clip with clip/paint-containment.
    const canUseOcm = canOcm(cs.overflowX) && canOcm(cs.overflowY);
    const useOcmX = canUseOcm;
    const useOcmY = canUseOcm;
    const padL = useOcmX ? (ocmBox === "border-box" ? 0 : ocmBox === "content-box" ? bL + pL : bL) - ocmLen : bL;
    const padR = ancW - (useOcmX ? (ocmBox === "border-box" ? 0 : ocmBox === "content-box" ? bR + pR : bR) - ocmLen : bR);
    const padT = useOcmY ? (ocmBox === "border-box" ? 0 : ocmBox === "content-box" ? bT + pT : bT) - ocmLen : bT;
    const padB = ancH - (useOcmY ? (ocmBox === "border-box" ? 0 : ocmBox === "content-box" ? bB + pB : bB) - ocmLen : bB);
    return { ancW, ancH, bL, bR, bT, bB, pL, pR, pT, pB, rawOcm, useOcmX, useOcmY, padL, padR, padT, padB };
  }

  let sharedMetricCtx = null;
  function getCanvasMetricCtx(fcs, fs) {
    try {
      if (!sharedMetricCtx) sharedMetricCtx = document.createElement("canvas").getContext("2d");
      if (sharedMetricCtx && fcs) {
        sharedMetricCtx.font = fcs.font || (
          (fcs.fontStyle || "normal") + " " +
          (fcs.fontWeight || "400") + " " +
          (fcs.fontSize || (fs + "px")) + " " +
          (fcs.fontFamily || "sans-serif")
        );
        if ("fontVariantCaps" in sharedMetricCtx) {
          sharedMetricCtx.fontVariantCaps = fcs.fontVariantCaps || "normal";
        }
        return sharedMetricCtx;
      }
    } catch {}
    return null;
  }

  function getStrutMetrics(fcs) {
    const rawFs = parseFloat(fcs?.fontSize);
    const fs = Number.isFinite(rawFs) && rawFs >= 0 ? rawFs : 16;
    let asc = fs * 0.78;
    let desc = fs * 0.22;
    let ex = fs * 0.5;
    if (fs > 0) {
      const ctx = getCanvasMetricCtx(fcs, fs);
      if (ctx) {
        try {
          const m = ctx.measureText("x");
          if (Number.isFinite(m.fontBoundingBoxAscent) && Number.isFinite(m.fontBoundingBoxDescent) &&
              m.fontBoundingBoxAscent + m.fontBoundingBoxDescent > 0) {
            asc = m.fontBoundingBoxAscent;
            desc = m.fontBoundingBoxDescent;
          }
          if (Number.isFinite(m.actualBoundingBoxAscent) && m.actualBoundingBoxAscent > 0) {
            ex = m.actualBoundingBoxAscent;
          }
        } catch {}
      }
    }
    const contentH = asc + desc;
    const rawLh = parseFloat(fcs?.lineHeight);
    const lh = Number.isFinite(rawLh) ? rawLh : contentH;
    const halfLead = (lh - contentH) * 0.5;
    return {
      asc,
      desc,
      contentH,
      ratio: contentH > 0 ? (asc / contentH) : 0.78,
      ex,
      lh,
      strutAsc: asc + halfLead,
      strutDesc: desc + halfLead,
    };
  }

  function inlineBlockUsesTextBaseline(st) {
    if (!st) return false;
    if (IS_WEBKIT_ENGINE) return st.overflowX === "visible" && st.overflowY === "visible";
    return (st.overflowX === "visible" || st.overflowX === "clip") &&
      (st.overflowY === "visible" || st.overflowY === "clip");
  }

  function isZeroClipped(el, cs) {
    if (cs.display === "contents" || cs.display === "inline") return false;
    const clipX = clipsAxis(cs.overflowX, cs);
    const clipY = clipsAxis(cs.overflowY, cs);
    if (!clipX && !clipY) return false;
    const rect = el.getBoundingClientRect();
    const zeroW = rect.width <= 0 || el.clientWidth <= 0;
    const zeroH = rect.height <= 0 || el.clientHeight <= 0;
    if (!((zeroW && clipX) || (zeroH && clipY))) return false;
    const info = resolveOverflowClipInfo(el, cs);
    const mat = getElementLinearMatrix(el, cs, null);
    if (Math.abs(mat[0] * mat[3] - mat[1] * mat[2]) <= 1e-6) return true;
    const emptyX = clipX && (info.useOcmX ? info.padR <= info.padL : zeroW);
    const emptyY = clipY && (info.useOcmY ? info.padB <= info.padT : zeroH);
    return emptyX || emptyY;
  }

  function nextClipModeForContainer(curMode, el, cs) {
    if (curMode === "all" || cs.display === "contents") return curMode;
    if (isElementClipPathEmpty(el, cs)) return "all";
    // Once an element's own positioning escapes the outer clip, its entire subtree is outside that clip.
    let mode = escapesClipMode(curMode, cs.position) ? "none" : curMode;
    const fixedCB = createsFixedContainingBlock(cs);
    const absCB = fixedCB || cs.position !== "static";
    if (mode === "abs-or-fixed") {
      if (fixedCB) mode = "all";
      else if (absCB) mode = "fixed-only";
    } else if (mode === "fixed-only") {
      if (fixedCB) mode = "all";
    }
    if (mode !== "all" && isZeroClipped(el, cs)) {
      if (fixedCB) mode = "all";
      else if (absCB) mode = "fixed-only";
      else if (mode === "none") mode = "abs-or-fixed";
    }
    return mode;
  }

  function escapesClipMode(clipMode, pos) {
    if (clipMode === "none") return true;
    if (clipMode === "abs-or-fixed") return pos === "absolute" || pos === "fixed";
    if (clipMode === "fixed-only") return pos === "fixed";
    return false;
  }

  function pseudoBoxDims(pcs) {
    const rawW = parseFloat(pcs.width) || 0;
    const rawH = parseFloat(pcs.height) || 0;
    if (pcs.display === "inline") {
      const vertical = /^(?:vertical|sideways)/.test(pcs.writingMode || "");
      const padBorderW = (parseFloat(pcs.paddingLeft) || 0) + (parseFloat(pcs.paddingRight) || 0) +
        (parseFloat(pcs.borderLeftWidth) || 0) + (parseFloat(pcs.borderRightWidth) || 0);
      const padBorderH = (parseFloat(pcs.paddingTop) || 0) + (parseFloat(pcs.paddingBottom) || 0) +
        (parseFloat(pcs.borderTopWidth) || 0) + (parseFloat(pcs.borderBottomWidth) || 0);
      // CSS 2.1 §10.6.1: inline content box cross-axis height comes from font-size (not line-height).
      const fontExtent = parseFloat(pcs.fontSize) || 0;
      if (vertical) {
        const cross = fontExtent + padBorderW;
        return padBorderH > 0 && cross > 0 ? [cross, padBorderH] : [0, 0];
      }
      const cross = fontExtent + padBorderH;
      return padBorderW > 0 && cross > 0 ? [padBorderW, cross] : [0, 0];
    }
    if (pcs.boxSizing === "border-box" && rawW > 0 && rawH > 0) return [rawW, rawH];
    const w = rawW + (parseFloat(pcs.paddingLeft) || 0) + (parseFloat(pcs.paddingRight) || 0) +
      (parseFloat(pcs.borderLeftWidth) || 0) + (parseFloat(pcs.borderRightWidth) || 0);
    const h = rawH + (parseFloat(pcs.paddingTop) || 0) + (parseFloat(pcs.paddingBottom) || 0) +
      (parseFloat(pcs.borderTopWidth) || 0) + (parseFloat(pcs.borderBottomWidth) || 0);
    return [w, h];
  }

  function preservesWhitespace(cs) {
    return cs.whiteSpace === "pre" || cs.whiteSpace === "pre-wrap" || cs.whiteSpace === "break-spaces";
  }

  function parsePseudoContent(pcs) {
    const raw = (pcs.content || "").trim();
    if (!raw || raw === "none" || raw === "normal") return { text: "", hasNonString: false };
    let text = "";
    let hasNonString = false;
    let i = 0;
    const len = raw.length;
    while (i < len) {
      while (i < len && /\\s/.test(raw[i])) i++;
      if (i >= len) break;
      const ch = raw[i];
      if (ch === "/") break;
      if (ch === '"' || ch === "'") {
        const quote = ch;
        i++;
        while (i < len && raw[i] !== quote) {
          if (raw[i] === "\\\\" && i + 1 < len) {
            text += raw[i + 1];
            i += 2;
          } else {
            text += raw[i++];
          }
        }
        if (i < len && raw[i] === quote) i++;
        continue;
      }
      const start = i;
      let depth = 0;
      while (i < len) {
        if (raw[i] === "(") depth++;
        else if (raw[i] === ")" && depth > 0) depth--;
        else if (depth === 0 && (/\\s/.test(raw[i]) || raw[i] === "/")) break;
        i++;
      }
      const tok = raw.slice(start, i);
      if (tok && tok !== "no-open-quote" && tok !== "no-close-quote") {
        hasNonString = true;
      }
    }
    return { text, hasNonString };
  }

  function hasPseudoBox(pcs) {
    const [w, h] = pseudoBoxDims(pcs);
    if (w > 0 && h > 0) return !isClipPathEmpty(pcs, w, h);
    const { text, hasNonString } = parsePseudoContent(pcs);
    if (hasNonString || /\\S/.test(text) || (text.length > 0 && preservesWhitespace(pcs))) {
      return !isClipPathEmpty(pcs, w || 16, h || 16);
    }
    return false;
  }

  function hasVisibleColor(val) {
    if (!val || val === "transparent" || val === "none") return false;
    const slash = val.match(/\\/\\s*([^)\\s]+)\\s*\\)/);
    if (slash) {
      if (slash[1] === "none") return false;
      const a = parseFloat(slash[1]);
      return Number.isFinite(a) && a > 0;
    }
    const comma4 = val.match(/^(?:rgba|hsla)\\([^,]+,[^,]+,[^,]+,\\s*([^)\\s]+)\\s*\\)$/i);
    if (comma4) {
      if (comma4[1] === "none") return false;
      const a = parseFloat(comma4[1]);
      return Number.isFinite(a) && a > 0;
    }
    return true;
  }

  function splitTopLevelCommas(str) {
    const out = [];
    let cur = "";
    let depth = 0;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (ch === "(") depth++;
      else if (ch === ")" && depth > 0) depth--;
      if (depth === 0 && ch === ",") {
        if (cur.trim()) out.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  let borderlinePaintCache = new WeakMap();
  const borderlineCandidates = new Map();
  let escapeMotionCandidates = null;
  const borderlineGroups = new Map();
  let borderlineShadowCount = 0;
  let borderlineTextCount = 0;
  let borderlineNextId = 1;
  let collectBorderlineShadows = false;

  // Only real-element values within one synchronous scan. Never retain live styles or viewport rects.
  let scanCache = null;
  function createScanCache() {
    return {
      linearMatrix: new WeakMap(), clipMode: new WeakMap(), propTextDeco: new WeakMap(),
      effOpacity: new WeakMap(), ownTransform: new WeakMap(), ancShadowStyle: new WeakMap(),
    };
  }

  function resetScanCache() {
    if (scanCache) scanCache = createScanCache();
  }

  function withScanCache(scan) {
    if (scanCache) return scan();
    scanCache = createScanCache();
    try {
      return scan();
    } finally {
      scanCache = null;
    }
  }

  function hasRunningCompositedAnimation(el, pseudo, opacityOnly = false) {
    let cur = el;
    let first = true;
    while (cur && cur instanceof Element) {
      try {
        for (const anim of cur.getAnimations()) {
          if (anim.playState !== "running" || anim.playbackRate === 0) continue;
          const eff = anim.effect;
          if (first && pseudo && eff?.pseudoElement !== pseudo) continue;
          if (!first && eff?.pseudoElement) continue;
          if (anim instanceof CSSTransition) {
            const prop = anim.transitionProperty || "";
            if (prop === "opacity") return true;
            if (!opacityOnly && /^(?:transform|translate|scale|rotate|filter|backdrop-filter)$/.test(prop)) return true;
          }
          if (eff && typeof eff.getKeyframes === "function") {
            const frames = eff.getKeyframes();
            if (frames.some((f) => {
              if (!f) return false;
              if (f.opacity !== undefined && f.opacity !== null) return true;
              if (opacityOnly) return false;
              return (f.transform !== undefined && f.transform !== null) ||
                (f.translate !== undefined && f.translate !== null) ||
                (f.scale !== undefined && f.scale !== null) ||
                (f.rotate !== undefined && f.rotate !== null) ||
                (f.filter !== undefined && f.filter !== null) ||
                (f.backdropFilter !== undefined && f.backdropFilter !== null);
            })) return true;
          }
        }
      } catch {
        // Ignore getAnimations errors.
      }
      first = false;
      cur = composedParentOf(cur);
    }
    return false;
  }

  function hasRunningOpacityAnimation(el, pseudo) {
    return hasRunningCompositedAnimation(el, pseudo, true);
  }

  function isOrthogonalLinearMat(mat) {
    return (Math.abs(mat[1]) <= 1e-4 && Math.abs(mat[2]) <= 1e-4) ||
      (Math.abs(mat[0]) <= 1e-4 && Math.abs(mat[3]) <= 1e-4);
  }

  function transformLocalRectQuad(mat, x0, x1, y0, y1, tx, ty) {
    const [a, b, c, d] = mat;
    const pts = [
      [a * x0 + c * y0 + tx, b * x0 + d * y0 + ty],
      [a * x1 + c * y0 + tx, b * x1 + d * y0 + ty],
      [a * x1 + c * y1 + tx, b * x1 + d * y1 + ty],
      [a * x0 + c * y1 + tx, b * x0 + d * y1 + ty],
    ];
    if (a * d - b * c < 0) pts.reverse();
    return pts;
  }

  function clipPolyByHalfPlane(poly, ax, ay, bx, by) {
    if (!poly.length) return [];
    const ex = bx - ax;
    const ey = by - ay;
    const inside = (p) => ex * (p[1] - ay) - ey * (p[0] - ax) >= -1e-5;
    const out = [];
    let prev = poly[poly.length - 1];
    let prevIn = inside(prev);
    for (let i = 0; i < poly.length; i++) {
      const cur = poly[i];
      const curIn = inside(cur);
      if (curIn !== prevIn) {
        const dx = cur[0] - prev[0];
        const dy = cur[1] - prev[1];
        const denom = ex * dy - ey * dx;
        if (Math.abs(denom) > 1e-12) {
          const t = (ex * (ay - prev[1]) - ey * (ax - prev[0])) / denom;
          out.push([prev[0] + t * dx, prev[1] + t * dy]);
        }
      }
      if (curIn) out.push(cur);
      prev = cur;
      prevIn = curIn;
    }
    return out;
  }

  function clipPolyByConvexQuad(poly, quad) {
    let cur = poly;
    for (let i = 0; i < quad.length && cur.length; i++) {
      const a = quad[i];
      const b = quad[(i + 1) % quad.length];
      cur = clipPolyByHalfPlane(cur, a[0], a[1], b[0], b[1]);
    }
    return cur;
  }

  function polyArea(poly) {
    if (poly.length < 3) return 0;
    let sum = 0;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i];
      const q = poly[(i + 1) % poly.length];
      sum += p[0] * q[1] - q[0] * p[1];
    }
    return Math.abs(sum) * 0.5;
  }

  function polyBbox(poly) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of poly) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
    return [minX, maxX, minY, maxY];
  }

  function maxDistOutsideConvexQuad(poly, quad) {
    let maxOut = -Infinity;
    for (const p of poly) {
      let pOut = -Infinity;
      for (let i = 0; i < quad.length; i++) {
        const a = quad[i];
        const b = quad[(i + 1) % quad.length];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len <= 1e-9) continue;
        const dOut = -((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / len;
        if (dOut > pOut) pOut = dOut;
      }
      if (pOut > maxOut) maxOut = pOut;
    }
    return maxOut;
  }

  function ancestorShadowStyle(el) {
    const cached = scanCache?.ancShadowStyle.get(el);
    if (cached) return cached;
    const cs = getComputedStyle(el);
    const { display, position, overflowX, overflowY, willChange } = cs;
    const clipX = display !== "inline" && clipsAxis(overflowX, cs);
    const clipY = display !== "inline" && clipsAxis(overflowY, cs);
    const style = {
      display, position, overflowX, overflowY, willChange, clipX, clipY,
      fixedCB: createsFixedContainingBlock(cs), hasPaintContain: hasPaintContain(cs),
      rounded: (clipX || clipY) && !hasZeroBorderRadius(cs),
      overflow: clipX || clipY ? resolveOverflowClipInfo(el, cs) : null,
      radii: clipX || clipY ? [
        cs.borderTopLeftRadius || "0px", cs.borderTopRightRadius || "0px",
        cs.borderBottomRightRadius || "0px", cs.borderBottomLeftRadius || "0px",
      ] : null,
    };
    scanCache?.ancShadowStyle.set(el, style);
    return style;
  }

  function getAncestorShadowClip(el, cs, pseudo, minPseudoW = 0, minPseudoH = 0) {
    if (!el || !cs) return null;
    let left;
    let top;
    let right;
    let bottom;
    if (pseudo) {
      const [rawPw, rawPh] = pseudoBoxDims(cs);
      const pw = Math.max(rawPw, minPseudoW);
      const ph = Math.max(rawPh, minPseudoH);
      let boxEl = el;
      let boxCs = getComputedStyle(el);
      while (boxEl && boxCs && boxCs.display === "contents") {
        boxEl = composedParentOf(boxEl);
        boxCs = boxEl instanceof Element ? getComputedStyle(boxEl) : null;
      }
      if (!boxEl || !boxCs) return null;
      const hr = boxEl.getBoundingClientRect();
      const [hostW, hostH] = resolveBorderBoxDims(boxEl, boxCs);
      const hMat = getElementLinearMatrix(boxEl, boxCs, null);
      const [hbMinX, hbMaxX, hbMinY, hbMaxY] = transformLocalRectBbox(hMat, 0, hostW, 0, hostH, 0, 0);
      const hostTx = (hr.left + hr.right) * 0.5 - (hbMinX + hbMaxX) * 0.5;
      const hostTy = (hr.top + hr.bottom) * 0.5 - (hbMinY + hbMaxY) * 0.5;
      const hBL = parseFloat(boxCs.borderLeftWidth) || 0;
      const hBT = parseFloat(boxCs.borderTopWidth) || 0;
      const hBR = parseFloat(boxCs.borderRightWidth) || 0;
      const hBB = parseFloat(boxCs.borderBottomWidth) || 0;
      const hPL = parseFloat(boxCs.paddingLeft) || 0;
      const hPR = parseFloat(boxCs.paddingRight) || 0;
      const hPT = parseFloat(boxCs.paddingTop) || 0;
      const hPB = parseFloat(boxCs.paddingBottom) || 0;
      const [relX, relY] = getRelativeOffset(cs, boxCs);
      const absL = parseFloat(cs.left);
      const absR = parseFloat(cs.right);
      const absT = parseFloat(cs.top);
      const absB = parseFloat(cs.bottom);
      let pRefMat = hMat;
      let pRefTx = hostTx;
      let pRefTy = hostTy;
      let pRefBL = hBL;
      let pRefBT = hBT;
      let pRefW = hostW;
      let pRefH = hostH;
      let pRefBR = hBR;
      let pRefBB = hBB;
      let pRefDir = boxCs.direction;
      let pRefWM = boxCs.writingMode || "";
      const isAbs = cs.position === "absolute";
      const isFix = cs.position === "fixed";
      const hasOutX = (isAbs || isFix) && (Number.isFinite(absL) || Number.isFinite(absR));
      const hasOutY = (isAbs || isFix) && (Number.isFinite(absT) || Number.isFinite(absB));
      if (hasOutX || hasOutY) {
        let cb = el;
        let cbCs = getComputedStyle(el);
        while (cb && cbCs && (
          cbCs.display === "contents" ||
          (isFix
            ? !createsFixedContainingBlock(cbCs)
            : (cbCs.position === "static" && !createsFixedContainingBlock(cbCs)))
        )) {
          cb = composedParentOf(cb);
          cbCs = cb instanceof Element ? getComputedStyle(cb) : null;
        }
        if (cb && cbCs && cb !== boxEl) {
          const cbr = cb.getBoundingClientRect();
          const [cbW, cbH] = resolveBorderBoxDims(cb, cbCs);
          const cbMat = getElementLinearMatrix(cb, cbCs, null);
          const [cbMinX, cbMaxX, cbMinY, cbMaxY] = transformLocalRectBbox(cbMat, 0, cbW, 0, cbH, 0, 0);
          pRefMat = cbMat;
          pRefTx = (cbr.left + cbr.right) * 0.5 - (cbMinX + cbMaxX) * 0.5;
          pRefTy = (cbr.top + cbr.bottom) * 0.5 - (cbMinY + cbMaxY) * 0.5;
          pRefBL = parseFloat(cbCs.borderLeftWidth) || 0;
          pRefBT = parseFloat(cbCs.borderTopWidth) || 0;
          pRefBR = parseFloat(cbCs.borderRightWidth) || 0;
          pRefBB = parseFloat(cbCs.borderBottomWidth) || 0;
          pRefW = cbW;
          pRefH = cbH;
          pRefDir = cbCs.direction;
          pRefWM = cbCs.writingMode || "";
        } else if (!cb || !cbCs) {
          pRefMat = [1, 0, 0, 1];
          pRefTx = isFix ? 0 : -window.scrollX;
          pRefTy = isFix ? 0 : -window.scrollY;
          pRefBL = 0;
          pRefBT = 0;
          pRefBR = 0;
          pRefBB = 0;
          pRefW = window.innerWidth;
          pRefH = window.innerHeight;
          const rootCs = getComputedStyle(document.documentElement);
          pRefDir = rootCs.direction;
          pRefWM = rootCs.writingMode || "";
        }
      }
      const refIsVert = pRefWM.startsWith("vertical-") || pRefWM.startsWith("sideways-");
      const refRightWins = pRefWM === "vertical-rl" || pRefWM === "sideways-rl" || (!refIsVert && pRefDir === "rtl");
      const pOffX = hasOutX
        ? (refRightWins
          ? (Number.isFinite(absR) ? pRefW - pRefBL - pRefBR - pw - absR : absL)
          : (Number.isFinite(absL) ? absL : pRefW - pRefBL - pRefBR - pw - absR))
        : 0;
      const pOffY = hasOutY
        ? (Number.isFinite(absT) ? absT : pRefH - pRefBT - pRefBB - ph - absB)
        : 0;
      const pOwn = getOwnCssTransform(el, cs, pseudo);
      const pShiftX = pOwn.ox - (pOwn.mat[0] * pOwn.ox + pOwn.mat[2] * pOwn.oy) + pOwn.e;
      const pShiftY = pOwn.oy - (pOwn.mat[1] * pOwn.ox + pOwn.mat[3] * pOwn.oy) + pOwn.f;
      const hostWM = boxCs.writingMode || "";
      const hostDir = boxCs.direction || "ltr";
      const hostTA = boxCs.textAlign || "start";
      const hostIsVert = hostWM.startsWith("vertical-") || hostWM.startsWith("sideways-");
      const isInlinePseudo = cs.display === "inline" || cs.display.startsWith("inline-");
      const contentW = Math.max(0, hostW - hBL - hBR - hPL - hPR);
      const contentH = Math.max(0, hostH - hBT - hBB - hPT - hPB);
      const pML = parseFloat(cs.marginLeft) || 0;
      const pMR = parseFloat(cs.marginRight) || 0;
      const pMT = parseFloat(cs.marginTop) || 0;
      const pMB = parseFloat(cs.marginBottom) || 0;
      const effPMT = cs.display === "inline" ? 0 : pMT;
      const effPMB = cs.display === "inline" ? 0 : pMB;
      let hostStaticX = hBL + hPL;
      let hostStaticY = hBT + hPT;
      if (hostIsVert) {
        hostStaticX = (hostWM === "vertical-rl" || hostWM === "sideways-rl")
          ? hostW - hBR - hPR - pw
          : hBL + hPL;
        const bottomStart = (hostWM === "sideways-lr") !== (hostDir === "rtl");
        if (isInlinePseudo) {
          if (hostTA === "center" || hostTA === "-webkit-center") {
            hostStaticY = hBT + hPT + Math.max(0, (contentH - ph) * 0.5);
          } else if (hostTA === "right" || hostTA === "-webkit-right" ||
              (hostTA === "start" && bottomStart) || (hostTA === "end" && !bottomStart)) {
            hostStaticY = hostH - hBB - hPB - ph;
          }
        } else if (bottomStart) {
          hostStaticY = hostH - hBB - hPB - ph;
        }
      } else if (isInlinePseudo) {
        if (hostTA === "center" || hostTA === "-webkit-center") {
          hostStaticX = hBL + hPL + Math.max(0, (contentW - (pw + pML + pMR)) * 0.5) + pML;
        } else if (hostTA === "right" || hostTA === "-webkit-right" ||
            (hostTA === "start" && hostDir === "rtl") || (hostTA === "end" && hostDir === "ltr")) {
          hostStaticX = hostW - hBR - hPR - pw - pMR;
        } else {
          hostStaticX = hBL + hPL + pML;
        }
      } else if (hostDir === "rtl") {
        hostStaticX = hostW - hBR - hPR - pw;
      }
      if (isInlinePseudo && (pseudo === "::before" || pseudo === "::after")) {
        const parseVaOffset = (va, refLh) => {
          if (!va) return NaN;
          if (va.endsWith("%")) {
            const pct = parseFloat(va);
            return Number.isFinite(pct) ? (pct / 100) * refLh : NaN;
          }
          return parseFloat(va);
        };
        const hostFm = getStrutMetrics(boxCs);
        const pFm = getStrutMetrics(cs);
        const pBT = parseFloat(cs.borderTopWidth) || 0;
        const pPT = parseFloat(cs.paddingTop) || 0;
        const pBoxH = ph + effPMT + effPMB;
        let pBaselineFromTop = effPMT + ph + effPMB;
        if (cs.display === "inline") {
          pBaselineFromTop = pBT + pPT + pFm.asc;
        } else if (cs.display === "inline-block" && inlineBlockUsesTextBaseline(cs)) {
          const pc = parsePseudoContent(cs);
          const hasPseudoLineBox = pc.hasNonString || /\\S/.test(pc.text) || (pc.text.length > 0 && preservesWhitespace(cs));
          if (hasPseudoLineBox) {
            pBaselineFromTop = effPMT + pBT + pPT + pFm.strutAsc;
          }
        }
        const placeOnBaseline = (lineBaseline, lineTop, lineBottom) => {
          const va = cs.verticalAlign || "baseline";
          if (va === "top") return lineTop + effPMT;
          if (va === "bottom") return lineBottom - effPMB - ph;
          if (va === "text-top") return lineBaseline - hostFm.asc + effPMT;
          if (va === "text-bottom") return lineBaseline + hostFm.desc - effPMB - ph;
          if (va === "middle") {
            return lineBaseline - 0.5 * hostFm.ex - (cs.display === "inline" ? pFm.contentH : pBoxH) * 0.5 + effPMT;
          }
          const vaPx = parseVaOffset(va, pFm.lh);
          const pAbove = pBaselineFromTop + (Number.isFinite(vaPx) ? vaPx : 0);
          return lineBaseline - pAbove + effPMT;
        };
        const placeAloneOnLine = (lineTop) => {
          const va = cs.verticalAlign || "baseline";
          if (va === "top") return lineTop + effPMT;
          if (va === "bottom") {
            const lineH = Math.max(hostFm.lh, cs.display === "inline" ? pFm.lh : pBoxH);
            return lineTop + lineH - effPMB - ph;
          }
          let pAbove = pBaselineFromTop;
          if (va === "middle") {
            pAbove = (cs.display === "inline" ? pFm.contentH : pBoxH) * 0.5 + 0.5 * hostFm.ex;
          } else if (va === "text-top") {
            pAbove = hostFm.asc;
          } else if (va === "text-bottom") {
            pAbove = (cs.display === "inline" ? pFm.contentH : pBoxH) - hostFm.desc;
          } else {
            const vaPx = parseVaOffset(va, pFm.lh);
            if (Number.isFinite(vaPx)) pAbove = pBaselineFromTop + vaPx;
          }
          const lineAbove = Math.max(
            hostFm.strutAsc,
            cs.display === "inline" ? (pAbove - pBaselineFromTop + pFm.strutAsc) : pAbove,
          );
          return lineTop + lineAbove - pAbove + effPMT;
        };
        const computeLineBaselineFromSib = (va, sMinY, sMaxY, mT, mB, sibBaselineY, sibLh) => {
          if (va === "middle") return (sMinY - mT + sMaxY + mB) * 0.5 + 0.5 * hostFm.ex;
          if (va === "top") return (sMinY - mT) + hostFm.strutAsc;
          if (va === "bottom") return Math.max(hBT + hPT + hostFm.strutAsc, (sMaxY + mB) - hostFm.strutDesc);
          if (va === "text-top") return (sMinY - mT) + hostFm.asc;
          if (va === "text-bottom") return (sMaxY + mB) - hostFm.desc;
          const vaPx = parseVaOffset(va, sibLh);
          if (Number.isFinite(vaPx)) return sibBaselineY + vaPx;
          return sibBaselineY;
        };
        const findLastTextRect = (root) => {
          const nodes = root.childNodes;
          for (let i = nodes.length - 1; i >= 0; i--) {
            const c = nodes[i];
            if (c.nodeType === 3) {
              if (!c.nodeValue) continue;
              try {
                const rng = document.createRange();
                rng.selectNodeContents(c);
                const rs = Array.from(rng.getClientRects()).filter((r) => r.width > 0 || r.height > 0);
                if (rs.length > 0) {
                  return {
                    rect: rs[rs.length - 1],
                    fontCs: c.parentElement ? getComputedStyle(c.parentElement) : boxCs,
                  };
                }
              } catch {}
              continue;
            }
            if (c.nodeType !== 1) continue;
            const ccs = getComputedStyle(c);
            if (ccs.display === "none") continue;
            if (ccs.position === "absolute" || ccs.position === "fixed") continue;
            if (ccs.float && ccs.float !== "none") continue;
            if ((ccs.display === "inline-block" || ccs.display === "inline-flex" || ccs.display === "inline-grid") &&
                !inlineBlockUsesTextBaseline(ccs)) {
              const rs = Array.from(c.getClientRects()).filter((r) => r.width > 0 || r.height > 0);
              if (rs.length > 0) return { rect: rs[rs.length - 1], fontCs: null, mB: parseFloat(ccs.marginBottom) || 0 };
              continue;
            }
            const nested = findLastTextRect(c);
            if (nested) return nested;
            if (ccs.display === "inline-block" || ccs.display === "inline-flex" ||
                ccs.display === "inline-grid" || isReplacedInline(c)) {
              const rs = Array.from(c.getClientRects()).filter((r) => r.width > 0 || r.height > 0);
              if (rs.length > 0) return { rect: rs[rs.length - 1], fontCs: null, mB: parseFloat(ccs.marginBottom) || 0 };
            }
          }
          return null;
        };
        const findAdjacentInline = (root, fromEnd) => {
          const nodes = root.childNodes;
          const start = fromEnd ? nodes.length - 1 : 0;
          const step = fromEnd ? -1 : 1;
          for (let i = start; i >= 0 && i < nodes.length; i += step) {
            const n = nodes[i];
            if (n.nodeType === 3) {
              if (!n.nodeValue) continue;
              try {
                const rng = document.createRange();
                rng.selectNodeContents(n);
                const rects = Array.from(rng.getClientRects()).filter((r) => r.width > 0 || r.height > 0);
                if (rects.length > 0) {
                  const chosen = fromEnd ? rects[rects.length - 1] : rects[0];
                  const tCs = n.parentElement ? getComputedStyle(n.parentElement) : boxCs;
                  return {
                    kind: "inline",
                    rect: chosen,
                    isNonReplacedInline: true,
                    fontCs: tCs,
                    mL: 0, mR: 0, mT: 0, mB: 0,
                    relX: 0, relY: 0,
                    va: "baseline",
                    baselineInfo: { rect: chosen, fontCs: tCs, mB: 0 },
                  };
                }
              } catch {}
              continue;
            }
            if (n.nodeType !== 1) continue;
            const scs = getComputedStyle(n);
            if (scs.display === "none") continue;
            if (scs.position === "absolute" || scs.position === "fixed") continue;
            if (scs.float && scs.float !== "none") continue;
            if (scs.display === "contents") {
              const nested = findAdjacentInline(n, fromEnd);
              if (nested !== undefined) return nested;
              continue;
            }
            const [sRelX, sRelY] = getRelativeOffset(scs, boxCs);
            if (scs.display !== "inline" && !scs.display.startsWith("inline-")) {
              const br = n.getBoundingClientRect();
              return {
                kind: "block",
                node: n,
                fontCs: scs,
                rect: br,
                mB: parseFloat(scs.marginBottom) || 0,
                relX: sRelX,
                relY: sRelY,
              };
            }
            if (n.tagName === "BR") {
              const rects = Array.from(n.getClientRects()).filter((r) => r.width > 0 || r.height > 0);
              return {
                kind: "br",
                rect: rects.length > 0 ? rects[rects.length - 1] : n.getBoundingClientRect(),
                relX: sRelX,
                relY: sRelY,
              };
            }
            const rects = Array.from(n.getClientRects()).filter((r) => r.width > 0 || r.height > 0);
            if (rects.length > 0) {
              const chosen = fromEnd ? rects[rects.length - 1] : rects[0];
              const isNonReplaced = scs.display === "inline" && !isReplacedInline(n);
              let baselineInfo = null;
              if (isNonReplaced) {
                baselineInfo = { rect: chosen, fontCs: scs, mB: 0 };
              } else if (inlineBlockUsesTextBaseline(scs)) {
                // CSS 2.1 §10.8.1: inline-block baseline is the baseline of its last in-flow line box if present.
                baselineInfo = findLastTextRect(n);
              }
              return {
                kind: "inline",
                node: n,
                rect: chosen,
                isNonReplacedInline: isNonReplaced,
                fontCs: scs,
                mL: parseFloat(scs.marginLeft) || 0,
                mR: parseFloat(scs.marginRight) || 0,
                mT: parseFloat(scs.marginTop) || 0,
                mB: parseFloat(scs.marginBottom) || 0,
                relX: sRelX,
                relY: sRelY,
                va: scs.verticalAlign || "baseline",
                baselineInfo,
              };
            }
          }
          return undefined;
        };
        const isAfter = pseudo === "::after";
        const adj = findAdjacentInline(el, isAfter);
        const hDet = hMat[0] * hMat[3] - hMat[1] * hMat[2];
        const toLocalBounds = (rect, subRelX, subRelY) => {
          let rMinX = Infinity;
          let rMaxX = -Infinity;
          let rMinY = Infinity;
          let rMaxY = -Infinity;
          for (const [vx, vy] of [
            [rect.left, rect.top], [rect.right, rect.top], [rect.right, rect.bottom], [rect.left, rect.bottom],
          ]) {
            const dx = vx - hostTx;
            const dy = vy - hostTy;
            const lx = (hMat[3] * dx - hMat[2] * dy) / hDet;
            const ly = (-hMat[1] * dx + hMat[0] * dy) / hDet;
            if (lx < rMinX) rMinX = lx;
            if (lx > rMaxX) rMaxX = lx;
            if (ly < rMinY) rMinY = ly;
            if (ly > rMaxY) rMaxY = ly;
          }
          if (subRelX) { rMinX -= subRelX; rMaxX -= subRelX; }
          if (subRelY) { rMinY -= subRelY; rMaxY -= subRelY; }
          return [rMinX, rMaxX, rMinY, rMaxY];
        };
        const toSiblingLayoutInfo = (node, scs, rect, subRelX, subRelY) => {
          const defaultInner = (innerRect) => {
            const [, , bMinY, bMaxY] = toLocalBounds(innerRect, subRelX, subRelY);
            return [bMinY, bMaxY];
          };
          if (node && scs && (scs.display !== "inline" || isReplacedInline(node))) {
            const own = getOwnCssTransform(node, scs, null);
            const isIdent = Math.abs(own.mat[0] - 1) <= 1e-5 && Math.abs(own.mat[1]) <= 1e-5 &&
              Math.abs(own.mat[2]) <= 1e-5 && Math.abs(own.mat[3] - 1) <= 1e-5 &&
              Math.abs(own.e) <= 1e-5 && Math.abs(own.f) <= 1e-5;
            if (!isIdent) {
              const [nW, nH] = resolveBorderBoxDims(node, scs);
              if (Number.isFinite(nW) && Number.isFinite(nH) && nW >= 0 && nH >= 0) {
                const vr = node.getBoundingClientRect();
                const vcx = (vr.left + vr.right) * 0.5 - hostTx;
                const vcy = (vr.top + vr.bottom) * 0.5 - hostTy;
                const lcx = (hMat[3] * vcx - hMat[2] * vcy) / hDet;
                const lcy = (-hMat[1] * vcx + hMat[0] * vcy) / hDet;
                const dx = nW * 0.5 - own.ox;
                const dy = nH * 0.5 - own.oy;
                const tShiftX = own.ox + own.mat[0] * dx + own.mat[2] * dy + own.e - nW * 0.5;
                const tShiftY = own.oy + own.mat[1] * dx + own.mat[3] * dy + own.f - nH * 0.5;
                const layMinX = lcx - tShiftX - subRelX - nW * 0.5;
                const layMaxX = layMinX + nW;
                const layMinY = lcy - tShiftY - subRelY - nH * 0.5;
                const layMaxY = layMinY + nH;
                const oDet = own.mat[0] * own.mat[3] - own.mat[1] * own.mat[2];
                const toInnerY = (innerRect, innerCs) => {
                  if (Math.abs(oDet) <= 1e-6) return [layMinY, layMaxY];
                  const origX = layMinX + subRelX + own.ox + own.e;
                  const origY = layMinY + subRelY + own.oy + own.f;
                  const hasRot = Math.abs(own.mat[1]) > 1e-4 || Math.abs(own.mat[2]) > 1e-4;
                  if (hasRot) {
                    const ivx = (innerRect.left + innerRect.right) * 0.5 - hostTx;
                    const ivy = (innerRect.top + innerRect.bottom) * 0.5 - hostTy;
                    const ilx = (hMat[3] * ivx - hMat[2] * ivy) / hDet;
                    const ily = (-hMat[1] * ivx + hMat[0] * ivy) / hDet;
                    const rx = ilx - origX;
                    const ry = ily - origY;
                    const py = own.oy + (-own.mat[1] * rx + own.mat[0] * ry) / oDet;
                    const halfH = innerCs ? getStrutMetrics(innerCs).contentH * 0.5 : 0;
                    return [layMinY + py - halfH, layMinY + py + halfH];
                  }
                  let bMinY = Infinity;
                  let bMaxY = -Infinity;
                  for (const [vx, vy] of [
                    [innerRect.left, innerRect.top], [innerRect.right, innerRect.top],
                    [innerRect.right, innerRect.bottom], [innerRect.left, innerRect.bottom],
                  ]) {
                    const ilx = (hMat[3] * (vx - hostTx) - hMat[2] * (vy - hostTy)) / hDet;
                    const ily = (-hMat[1] * (vx - hostTx) + hMat[0] * (vy - hostTy)) / hDet;
                    const rx = ilx - origX;
                    const ry = ily - origY;
                    const py = layMinY + own.oy + (-own.mat[1] * rx + own.mat[0] * ry) / oDet;
                    if (py < bMinY) bMinY = py;
                    if (py > bMaxY) bMaxY = py;
                  }
                  return [bMinY, bMaxY];
                };
                return { bounds: [layMinX, layMaxX, layMinY, layMaxY], toInnerY };
              }
            }
          }
          return { bounds: toLocalBounds(rect, subRelX, subRelY), toInnerY: defaultInner };
        };
        const collectTrailingInlineLineBottom = (root) => {
          let maxBot = -Infinity;
          let sawInline = false;
          const visit = (parent) => {
            const nodes = parent.childNodes;
            for (let i = nodes.length - 1; i >= 0; i--) {
              const n = nodes[i];
              if (n.nodeType === 3) {
                if (!n.nodeValue) continue;
                try {
                  const rng = document.createRange();
                  rng.selectNodeContents(n);
                  const rects = Array.from(rng.getClientRects()).filter((r) => r.width > 0 || r.height > 0);
                  if (rects.length > 0) {
                    sawInline = true;
                    const r = rects[rects.length - 1];
                    const [, , rMinY, rMaxY] = toLocalBounds(r, 0, 0);
                    const tCs = n.parentElement ? getComputedStyle(n.parentElement) : boxCs;
                    const tFm = getStrutMetrics(tCs);
                    const tBase = rMinY + (rMaxY - rMinY) * tFm.ratio;
                    maxBot = Math.max(maxBot, tBase + tFm.strutDesc, tBase + hostFm.strutDesc);
                  }
                } catch {}
                continue;
              }
              if (n.nodeType !== 1) continue;
              const scs = getComputedStyle(n);
              if (scs.display === "none") continue;
              if (scs.position === "absolute" || scs.position === "fixed") continue;
              if (scs.float && scs.float !== "none") continue;
              if (scs.display === "contents") {
                if (visit(n)) return true;
                continue;
              }
              if (scs.display !== "inline" && !scs.display.startsWith("inline-")) return true;
              if (n.tagName === "BR") {
                if (sawInline) return true;
                continue;
              }
              const rects = Array.from(n.getClientRects()).filter((r) => r.width > 0 || r.height > 0);
              if (rects.length > 0) {
                sawInline = true;
                const [cRelX, cRelY] = getRelativeOffset(scs, boxCs);
                const r = rects[rects.length - 1];
                const lay = toSiblingLayoutInfo(n, scs, r, cRelX, cRelY);
                const [, , rMinY, rMaxY] = lay.bounds;
                const isNonRep = scs.display === "inline" && !isReplacedInline(n);
                if (isNonRep) {
                  const cFm = getStrutMetrics(scs);
                  const cBase = rMinY + (rMaxY - rMinY) * cFm.ratio;
                  const cLineBase = computeLineBaselineFromSib(scs.verticalAlign || "baseline", rMinY, rMaxY, 0, 0, cBase, cFm.lh);
                  maxBot = Math.max(maxBot, cBase + cFm.strutDesc, cLineBase + hostFm.strutDesc);
                  if (visit(n)) return true;
                } else {
                  const cMT = parseFloat(scs.marginTop) || 0;
                  const cMB = parseFloat(scs.marginBottom) || 0;
                  let cSibBase = rMaxY + cMB;
                  if (inlineBlockUsesTextBaseline(scs)) {
                    const bi = findLastTextRect(n);
                    if (bi && bi.rect) {
                      const [bMinY, bMaxY] = lay.toInnerY(bi.rect, bi.fontCs);
                      if (bi.fontCs) {
                        const fm = getStrutMetrics(bi.fontCs);
                        cSibBase = bMinY + (bMaxY - bMinY) * fm.ratio;
                      } else {
                        cSibBase = bMaxY + (bi.mB || 0);
                      }
                    }
                  }
                  const cSibLh = getStrutMetrics(scs).lh;
                  const cLineBase = computeLineBaselineFromSib(scs.verticalAlign || "baseline", rMinY, rMaxY, cMT, cMB, cSibBase, cSibLh);
                  maxBot = Math.max(maxBot, rMaxY + cMB, cLineBase + hostFm.strutDesc);
                }
              }
            }
            return false;
          };
          visit(root);
          return maxBot;
        };
        const collectSameLineMetrics = (root, fromEnd, dir) => {
          const moveLeft = fromEnd ? (dir !== "rtl") : (dir === "rtl");
          let edgeX = null;
          let exactLineBase = null;
          let minTop = Infinity;
          let maxBot = -Infinity;
          const recordBox = (rMinX, rMaxX, cTop, cBot, va, cLineBase, multiRect) => {
            if (edgeX !== null) {
              if (moveLeft ? (rMaxX > edgeX + 1.5) : (rMinX < edgeX - 1.5)) return true;
            }
            edgeX = moveLeft ? Math.min(edgeX ?? Infinity, rMinX) : Math.max(edgeX ?? -Infinity, rMaxX);
            if (cTop < minTop) minTop = cTop;
            if (cBot > maxBot) maxBot = cBot;
            if (va !== "top" && va !== "bottom" && Number.isFinite(cLineBase)) {
              if (exactLineBase === null) exactLineBase = cLineBase;
              if (cLineBase - hostFm.strutAsc < minTop) minTop = cLineBase - hostFm.strutAsc;
              if (cLineBase + hostFm.strutDesc > maxBot) maxBot = cLineBase + hostFm.strutDesc;
            }
            return multiRect;
          };
          const visit = (parent) => {
            const nodes = parent.childNodes;
            const start = fromEnd ? nodes.length - 1 : 0;
            const step = fromEnd ? -1 : 1;
            for (let i = start; i >= 0 && i < nodes.length; i += step) {
              const n = nodes[i];
              if (n.nodeType === 3) {
                if (!n.nodeValue) continue;
                try {
                  const rng = document.createRange();
                  rng.selectNodeContents(n);
                  const rects = Array.from(rng.getClientRects()).filter((r) => r.width > 0 || r.height > 0);
                  if (rects.length > 0) {
                    const r = fromEnd ? rects[rects.length - 1] : rects[0];
                    const [rMinX, rMaxX, rMinY, rMaxY] = toLocalBounds(r, 0, 0);
                    const tCs = n.parentElement ? getComputedStyle(n.parentElement) : boxCs;
                    const tFm = getStrutMetrics(tCs);
                    const tBase = rMinY + (rMaxY - rMinY) * tFm.ratio;
                    if (recordBox(rMinX, rMaxX, tBase - tFm.strutAsc, tBase + tFm.strutDesc, "baseline", tBase, rects.length > 1)) return true;
                  }
                } catch {}
                continue;
              }
              if (n.nodeType !== 1) continue;
              const scs = getComputedStyle(n);
              if (scs.display === "none") continue;
              if (scs.position === "absolute" || scs.position === "fixed") continue;
              if (scs.float && scs.float !== "none") continue;
              if (scs.display === "contents") {
                if (visit(n)) return true;
                continue;
              }
              if (scs.display !== "inline" && !scs.display.startsWith("inline-")) return true;
              if (n.tagName === "BR") return true;
              const rects = Array.from(n.getClientRects()).filter((r) => r.width > 0 || r.height > 0);
              if (rects.length > 0) {
                const [cRelX, cRelY] = getRelativeOffset(scs, boxCs);
                const r = fromEnd ? rects[rects.length - 1] : rects[0];
                const lay = toSiblingLayoutInfo(n, scs, r, cRelX, cRelY);
                const [rMinX, rMaxX, rMinY, rMaxY] = lay.bounds;
                const va = scs.verticalAlign || "baseline";
                const isNonRep = scs.display === "inline" && !isReplacedInline(n);
                if (isNonRep) {
                  const cFm = getStrutMetrics(scs);
                  const cBase = rMinY + (rMaxY - rMinY) * cFm.ratio;
                  const cLineBase = computeLineBaselineFromSib(va, rMinY, rMaxY, 0, 0, cBase, cFm.lh);
                  if (recordBox(rMinX, rMaxX, cBase - cFm.strutAsc, cBase + cFm.strutDesc, va, cLineBase, rects.length > 1)) return true;
                } else {
                  const cMT = parseFloat(scs.marginTop) || 0;
                  const cMB = parseFloat(scs.marginBottom) || 0;
                  const cML = parseFloat(scs.marginLeft) || 0;
                  const cMR = parseFloat(scs.marginRight) || 0;
                  let cSibBase = rMaxY + cMB;
                  if (inlineBlockUsesTextBaseline(scs)) {
                    const bi = findLastTextRect(n);
                    if (bi && bi.rect) {
                      const [bMinY, bMaxY] = lay.toInnerY(bi.rect, bi.fontCs);
                      if (bi.fontCs) {
                        const fm = getStrutMetrics(bi.fontCs);
                        cSibBase = bMinY + (bMaxY - bMinY) * fm.ratio;
                      } else {
                        cSibBase = bMaxY + (bi.mB || 0);
                      }
                    }
                  }
                  const cSibLh = getStrutMetrics(scs).lh;
                  const cLineBase = computeLineBaselineFromSib(va, rMinY, rMaxY, cMT, cMB, cSibBase, cSibLh);
                  if (recordBox(rMinX - cML, rMaxX + cMR, rMinY - cMT, rMaxY + cMB, va, cLineBase, rects.length > 1)) return true;
                }
              }
            }
            return false;
          };
          visit(root);
          return { exactLineBase, minTop, maxBot };
        };
        if (!hostIsVert && (!adj || adj.kind === "block" || adj.kind === "br")) {
          if (adj && adj.kind === "block" && isAfter && Math.abs(hDet) > 1e-6) {
            const [, , , bMaxY] = toSiblingLayoutInfo(adj.node, adj.fontCs, adj.rect, adj.relX, adj.relY).bounds;
            hostStaticY = placeAloneOnLine(bMaxY + adj.mB);
          } else if (adj && adj.kind === "br" && isAfter && Math.abs(hDet) > 1e-6) {
            const [, , brMinY, brMaxY] = toLocalBounds(adj.rect, adj.relX, adj.relY);
            const brBase = brMinY + (brMaxY - brMinY) * hostFm.ratio;
            const prevBot = Math.max(
              hBT + hPT + hostFm.lh,
              brBase + hostFm.strutDesc,
              collectTrailingInlineLineBottom(el),
            );
            hostStaticY = placeAloneOnLine(prevBot);
          } else if (boxCs.display === "inline") {
            const lineBase = hBT + hPT + hostFm.asc;
            hostStaticY = placeOnBaseline(lineBase, hBT + hPT, hBT + hPT + hostFm.contentH);
          } else {
            hostStaticY = placeAloneOnLine(hBT + hPT);
          }
        } else if (adj && adj.kind === "inline" && adj.rect && Math.abs(hDet) > 1e-6) {
          const adjLay = toSiblingLayoutInfo(adj.node, adj.fontCs, adj.rect, adj.relX, adj.relY);
          const [sMinX, sMaxX, sMinY, sMaxY] = adjLay.bounds;
          let sibBaselineY = sMaxY + adj.mB;
          if (adj.baselineInfo && adj.baselineInfo.rect) {
            const [bMinY, bMaxY] = adjLay.toInnerY(adj.baselineInfo.rect, adj.baselineInfo.fontCs);
            if (adj.baselineInfo.fontCs) {
              const fm = getStrutMetrics(adj.baselineInfo.fontCs);
              sibBaselineY = bMinY + (bMaxY - bMinY) * fm.ratio;
            } else {
              sibBaselineY = bMaxY + (adj.baselineInfo.mB || 0);
            }
          }
          const adjLh = adj.fontCs ? getStrutMetrics(adj.fontCs).lh : hostFm.lh;
          const lineBaselineY = computeLineBaselineFromSib(adj.va, sMinY, sMaxY, adj.mT, adj.mB, sibBaselineY, adjLh);
          const ws = boxCs.whiteSpace || "normal";
          const canWrap = ws !== "nowrap" && ws !== "pre";
          if (!hostIsVert) {
            const placeLeft = isAfter ? (hostDir === "rtl") : (hostDir !== "rtl");
            const candX = placeLeft ? (sMinX - adj.mL - pMR - pw) : (sMaxX + adj.mR + pML);
            const overflowsLine = canWrap && (
              placeLeft ? candX < hBL + hPL - 0.5 : candX + pw > hostW - hBR - hPR + 0.5
            );
            const wrappedBelow = !isAfter && canWrap && (
              sMinY >= hBT + hPT + Math.max(ph, hostFm.lh, 1) - 0.5 || overflowsLine
            );
            if (isAfter && overflowsLine) {
              const adjFm = adj.isNonReplacedInline ? getStrutMetrics(adj.fontCs) : null;
              const adjOwnBot = adjFm ? (sibBaselineY + adjFm.strutDesc) : (sMaxY + adj.mB);
              const line1Bottom = Math.max(
                lineBaselineY + hostFm.strutDesc,
                adjOwnBot,
                collectTrailingInlineLineBottom(el),
              );
              hostStaticY = placeAloneOnLine(line1Bottom);
            } else if (!wrappedBelow) {
              hostStaticX = candX;
              const adjFm = adj.isNonReplacedInline ? getStrutMetrics(adj.fontCs) : null;
              const adjTop = adjFm ? (sibBaselineY - adjFm.strutAsc) : (sMinY - adj.mT);
              const adjBot = adjFm ? (sibBaselineY + adjFm.strutDesc) : (sMaxY + adj.mB);
              const sameLine = collectSameLineMetrics(el, isAfter, hostDir);
              let effLineBase = sameLine.exactLineBase !== null ? sameLine.exactLineBase : lineBaselineY;
              const lineTop = Math.max(
                hBT + hPT,
                Math.min(effLineBase - hostFm.strutAsc, adjTop, sameLine.minTop),
              );
              const lineBottom = Math.max(effLineBase + hostFm.strutDesc, adjBot, sameLine.maxBot);
              if (sameLine.exactLineBase === null && adj.va === "top" && (cs.verticalAlign || "baseline") === "baseline") {
                effLineBase = Math.max(effLineBase, lineTop + pBaselineFromTop);
              }
              if ((cs.verticalAlign || "baseline") === "middle" && adj.va === "middle" && cs.display !== "inline") {
                hostStaticY = (sMinY - adj.mT + sMaxY + adj.mB - pBoxH) * 0.5 + effPMT;
              } else {
                hostStaticY = placeOnBaseline(effLineBase, lineTop, lineBottom);
              }
            } else {
              hostStaticY = placeAloneOnLine(hBT + hPT);
            }
          } else {
            const bottomStart = (hostWM === "sideways-lr") !== (hostDir === "rtl");
            const placeAbove = isAfter ? bottomStart : !bottomStart;
            const candY = placeAbove ? (sMinY - adj.mT - pMB - ph) : (sMaxY + adj.mB + pMT);
            const overflowsCol = canWrap && (
              placeAbove ? candY < hBT + hPT - 0.5 : candY + ph > hostH - hBB - hPB + 0.5
            );
            const wrappedAcross = !isAfter && canWrap && (
              Math.abs(sMinX - hostStaticX) >= Math.max(pw, 1) - 0.5 || overflowsCol
            );
            if (isAfter && overflowsCol) {
              hostStaticX = (hostWM === "vertical-rl" || hostWM === "sideways-rl")
                ? sMinX - adj.mL - pMR - pw
                : sMaxX + adj.mR + pML;
            } else if (!wrappedAcross) {
              hostStaticY = candY;
              hostStaticX = sMinX;
            }
          }
        }
      }
      const hLx = hostStaticX + relX;
      const hLy = hostStaticY + relY;
      const hVpX = hMat[0] * hLx + hMat[2] * hLy + hostTx;
      const hVpY = hMat[1] * hLx + hMat[3] * hLy + hostTy;
      let baseVpX = hVpX;
      let baseVpY = hVpY;
      if (hasOutX || hasOutY) {
        const cbDet = pRefMat[0] * pRefMat[3] - pRefMat[1] * pRefMat[2];
        let cbLx = pRefBL + pOffX;
        let cbLy = pRefBT + pOffY;
        if ((!hasOutX || !hasOutY) && Math.abs(cbDet) > 1e-6) {
          const dx = hVpX - pRefTx;
          const dy = hVpY - pRefTy;
          if (!hasOutX) cbLx = (pRefMat[3] * dx - pRefMat[2] * dy) / cbDet;
          if (!hasOutY) cbLy = (-pRefMat[1] * dx + pRefMat[0] * dy) / cbDet;
        }
        baseVpX = pRefMat[0] * cbLx + pRefMat[2] * cbLy + pRefTx;
        baseVpY = pRefMat[1] * cbLx + pRefMat[3] * cbLy + pRefTy;
      }
      const shiftMat = (hasOutX || hasOutY) ? pRefMat : hMat;
      const pOriginX = baseVpX + shiftMat[0] * pShiftX + shiftMat[2] * pShiftY;
      const pOriginY = baseVpY + shiftMat[1] * pShiftX + shiftMat[3] * pShiftY;
      const pMat = getElementLinearMatrix(el, cs, pseudo);
      [left, right, top, bottom] = transformLocalRectBbox(pMat, 0, pw, 0, ph, pOriginX, pOriginY);
    } else {
      const r = el.getBoundingClientRect();
      left = r.left;
      top = r.top;
      right = r.right;
      bottom = r.bottom;
    }
    if (!(right > left && bottom > top)) return null;
    const w = right - left;
    const h = bottom - top;
    let minLeft = -Infinity;
    let minTop = -Infinity;
    let maxRight = Infinity;
    let maxBottom = Infinity;
    let emptyClip = false;
    let hasObliqueClip = false;
    let hasRoundedClip = false;
    const clippers = [];
    let childPos = cs.position;
    let cur = pseudo ? el : composedParentOf(el);
    while (cur && cur instanceof Element) {
      const acs = ancestorShadowStyle(cur);
      if (acs.display === "contents") {
        cur = composedParentOf(cur);
        continue;
      }
      const fixedCB = acs.fixedCB;
      if (childPos === "fixed" && !fixedCB) {
        cur = composedParentOf(cur);
        continue;
      }
      if (childPos === "absolute" && !fixedCB && acs.position === "static") {
        cur = composedParentOf(cur);
        continue;
      }
      childPos = acs.position;
      if (cur === document.documentElement) {
        cur = composedParentOf(cur);
        continue;
      }
      if (cur === document.body && !acs.hasPaintContain) {
        const htmlCs = document.documentElement ? ancestorShadowStyle(document.documentElement) : null;
        if (htmlCs && htmlCs.overflowX === "visible" && htmlCs.overflowY === "visible" && !htmlCs.hasPaintContain) {
          cur = composedParentOf(cur);
          continue;
        }
      }
      const { clipX, clipY } = acs;
      if (clipX || clipY) {
        const {
          ancW, ancH, bL, bR, bT, bB, pL, pR, pT, pB,
          rawOcm, useOcmX, useOcmY, padL, padR, padT, padB,
        } = acs.overflow;
        const aMat = getElementLinearMatrix(cur, null, null);
        const det = aMat[0] * aMat[3] - aMat[1] * aMat[2];
        if ((clipX && padR <= padL) || (clipY && padB <= padT) || Math.abs(det) <= 1e-6) {
          emptyClip = true;
          break;
        }
        const ar = cur.getBoundingClientRect();
        const [abMinX, abMaxX, abMinY, abMaxY] = transformLocalRectBbox(aMat, 0, ancW, 0, ancH, 0, 0);
        const ancRelTx = (ar.left + ar.right) * 0.5 - left - (abMinX + abMaxX) * 0.5;
        const ancRelTy = (ar.top + ar.bottom) * 0.5 - top - (abMinY + abMaxY) * 0.5;
        const colX = Math.hypot(aMat[0], aMat[1]) || 1;
        const colY = Math.hypot(aMat[2], aMat[3]) || 1;
        const unclippedX = Math.max(8192, 8192 / colX);
        const unclippedY = Math.max(8192, 8192 / colY);
        const lx0 = clipX ? padL : -unclippedX;
        const lx1 = clipX ? padR : unclippedX;
        const ly0 = clipY ? padT : -unclippedY;
        const ly1 = clipY ? padB : unclippedY;
        const quad = transformLocalRectQuad(aMat, lx0, lx1, ly0, ly1, ancRelTx, ancRelTy);
        const ortho = isOrthogonalLinearMat(aMat);
        const rounded = acs.rounded;
        if (!ortho) hasObliqueClip = true;
        if (rounded) hasRoundedClip = true;
        const repOvX = !clipX ? "visible" : (useOcmX ? "clip" : "hidden");
        const repOvY = !clipY ? "visible" : (useOcmY ? "clip" : "hidden");
        const clComposited = acs.position === "fixed" ||
          /opacity|transform/i.test(acs.willChange || "") ||
          hasRunningCompositedAnimation(cur, null);
        clippers.push({
          el: cur,
          quad,
          ortho,
          rounded,
          clipX,
          clipY,
          overflowX: repOvX,
          overflowY: repOvY,
          overflowClipMargin: (useOcmX || useOcmY) ? rawOcm : "",
          composited: clComposited,
          ancW,
          ancH,
          bL,
          bR,
          bT,
          bB,
          pL,
          pR,
          pT,
          pB,
          padL,
          padR,
          padT,
          padB,
          radii: acs.radii,
          mat: aMat,
          tx: ancRelTx,
          ty: ancRelTy,
        });
        if (ortho) {
          if (Math.abs(aMat[1]) <= 1e-4 && Math.abs(aMat[2]) <= 1e-4) {
            if (clipX) {
              const x0 = aMat[0] * padL + ancRelTx;
              const x1 = aMat[0] * padR + ancRelTx;
              minLeft = Math.max(minLeft, Math.min(x0, x1));
              maxRight = Math.min(maxRight, Math.max(x0, x1));
            }
            if (clipY) {
              const y0 = aMat[3] * padT + ancRelTy;
              const y1 = aMat[3] * padB + ancRelTy;
              minTop = Math.max(minTop, Math.min(y0, y1));
              maxBottom = Math.min(maxBottom, Math.max(y0, y1));
            }
          } else {
            if (clipY) {
              const x0 = aMat[2] * padT + ancRelTx;
              const x1 = aMat[2] * padB + ancRelTx;
              minLeft = Math.max(minLeft, Math.min(x0, x1));
              maxRight = Math.min(maxRight, Math.max(x0, x1));
            }
            if (clipX) {
              const y0 = aMat[1] * padL + ancRelTy;
              const y1 = aMat[1] * padR + ancRelTy;
              minTop = Math.max(minTop, Math.min(y0, y1));
              maxBottom = Math.min(maxBottom, Math.max(y0, y1));
            }
          }
        } else if (clipX && clipY) {
          const [qMinX, qMaxX, qMinY, qMaxY] = polyBbox(quad);
          minLeft = Math.max(minLeft, qMinX);
          maxRight = Math.min(maxRight, qMaxX);
          minTop = Math.max(minTop, qMinY);
          maxBottom = Math.min(maxBottom, qMaxY);
        }
      }
      cur = composedParentOf(cur);
    }
    const emptyBounds = emptyClip || minLeft >= maxRight || minTop >= maxBottom;
    const emptyInner = emptyBounds || minLeft >= w || maxRight <= 0 || minTop >= h || maxBottom <= 0;
    return {
      w,
      h,
      vpLeft: left,
      vpTop: top,
      clippers,
      hasFiniteClip: clippers.length > 0,
      hasObliqueClip,
      hasRoundedClip,
      emptyClip: emptyBounds,
      emptyInner,
      minLeft,
      maxRight,
      minTop,
      maxBottom,
    };
  }

  function hasZeroBorderRadius(cs) {
    return (parseFloat(cs.borderTopLeftRadius) || 0) === 0 &&
      (parseFloat(cs.borderTopRightRadius) || 0) === 0 &&
      (parseFloat(cs.borderBottomRightRadius) || 0) === 0 &&
      (parseFloat(cs.borderBottomLeftRadius) || 0) === 0;
  }

  function hasNegativeBlurShadowString(val) {
    if (!val || val === "none") return false;
    for (const layer of splitTopLevelCommas(val)) {
      const toks = splitTopLevelTokens(layer);
      const nums = [];
      for (const tok of toks) {
        if (/^-?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:px)?$/i.test(tok)) nums.push(parseFloat(tok));
      }
      const [, , blur = 0, spread = 0] = nums;
      if (blur > 0 && spread < 0) return true;
    }
    return false;
  }

  function hasBorderlineShadowCandidateInScope(root) {
    if (!root?.isConnected) return false;
    const els = [root, ...Array.from(root.querySelectorAll("*")).slice(0, 64)];
    for (const el of els) {
      const cs = getComputedStyle(el);
      if (hasNegativeBlurShadowString(cs.boxShadow)) return true;
      if (cs.boxShadow && cs.boxShadow !== "none") {
        const c = getAncestorShadowClip(el, cs, null);
        if (c && c.hasFiniteClip) return true;
      }
      for (const extra of ["::before", "::after"]) {
        const pcs = getComputedStyle(el, extra);
        if (pcs.content === "none" || pcs.content === "normal" || pcs.display === "none") continue;
        if (pcs.boxShadow && pcs.boxShadow !== "none") {
          if (hasNegativeBlurShadowString(pcs.boxShadow)) return true;
          const c = getAncestorShadowClip(el, pcs, extra);
          if (c && c.hasFiniteClip) return true;
        }
        if (pcs.display === "block" || pcs.display === "inline-block" || pcs.display === "flow-root" || pcs.display === "list-item") {
          const parsed = parsePseudoContent(pcs);
          if (!parsed.hasNonString && parsed.text) {
            if (clipsAxis(pcs.overflowX, pcs) || clipsAxis(pcs.overflowY, pcs)) return true;
            const c = getAncestorShadowClip(el, pcs, extra, 1, 1);
            if (c && c.hasFiniteClip) return true;
          }
        }
      }
    }
    try {
      for (const sheet of Array.from(document.styleSheets)) {
        let rules;
        try { rules = sheet.cssRules; } catch { continue; }
        for (const rule of Array.from(rules || [])) {
          const text = rule.cssText || "";
          if (/box-shadow\\s*:[^;]*-\\d/i.test(text)) return true;
        }
      }
    } catch {
      // Ignore stylesheet read errors.
    }
    return false;
  }

  function parseCssRotateDeg(raw) {
    if (!raw || raw === "none") return NaN;
    const toks = splitTopLevelTokens(raw.trim());
    let angTok = null;
    let axisSign = 1;
    if (toks.length === 1) {
      angTok = toks[0];
    } else if (toks.length === 2 && toks[0].toLowerCase() === "z") {
      angTok = toks[1];
    } else if (toks.length === 4 && parseFloat(toks[0]) === 0 && parseFloat(toks[1]) === 0) {
      const z = parseFloat(toks[2]);
      if (Number.isFinite(z) && z !== 0) {
        axisSign = z < 0 ? -1 : 1;
        angTok = toks[3];
      }
    }
    if (!angTok) return NaN;
    const val = parseFloat(angTok);
    if (!Number.isFinite(val)) return NaN;
    const lower = angTok.toLowerCase();
    const deg = lower.endsWith("rad") ? (val * 180) / Math.PI
      : lower.endsWith("turn") ? val * 360
      : lower.endsWith("grad") ? val * 0.9
      : val;
    return deg * axisSign;
  }

  function parseCssScale(raw) {
    if (!raw || raw === "none") return null;
    const toks = splitTopLevelTokens(raw.trim()).map((t) => {
      if (t.endsWith("%")) return parseFloat(t) / 100;
      return parseFloat(t);
    }).filter(Number.isFinite);
    if (toks.length < 1) return null;
    return [toks[0], toks[1] ?? toks[0]];
  }

  function applyLinearCssTransform(m, cs) {
    const rotDeg = parseCssRotateDeg(cs.rotate);
    if (Number.isFinite(rotDeg) && rotDeg !== 0) m.rotateSelf(rotDeg);
    const sc = parseCssScale(cs.scale);
    if (sc && (sc[0] !== 1 || sc[1] !== 1)) m.scaleSelf(sc[0], sc[1]);
    if (cs.transform && cs.transform !== "none") {
      try {
        const tm = new DOMMatrix(cs.transform);
        m.multiplySelf(new DOMMatrix([tm.a, tm.b, tm.c, tm.d, 0, 0]));
      } catch {
        // Ignore unparseable transform strings.
      }
    }
  }

  function resolveTransformRefBox(node, ncs, pseudo) {
    const [bw, bh] = pseudo ? pseudoBoxDims(ncs) : resolveBorderBoxDims(node, ncs);
    const tb = (ncs.transformBox || "border-box").trim().toLowerCase();
    if (tb === "content-box" || tb === "fill-box") {
      const bL = parseFloat(ncs.borderLeftWidth) || 0;
      const bR = parseFloat(ncs.borderRightWidth) || 0;
      const bT = parseFloat(ncs.borderTopWidth) || 0;
      const bB = parseFloat(ncs.borderBottomWidth) || 0;
      const pL = parseFloat(ncs.paddingLeft) || 0;
      const pR = parseFloat(ncs.paddingRight) || 0;
      const pT = parseFloat(ncs.paddingTop) || 0;
      const pB = parseFloat(ncs.paddingBottom) || 0;
      return {
        w: Math.max(0, bw - bL - bR - pL - pR),
        h: Math.max(0, bh - bT - bB - pT - pB),
        offX: bL + pL,
        offY: bT + pT,
        bw,
        bh,
        isContent: true,
      };
    }
    return { w: bw, h: bh, offX: 0, offY: 0, bw, bh, isContent: false };
  }

  function resolveOriginToken(tok, basis) {
    const low = (tok || "").trim().toLowerCase();
    if (low === "left" || low === "top") return 0;
    if (low === "center") return basis * 0.5;
    if (low === "right" || low === "bottom") return basis;
    return resolveClipLen(tok, basis);
  }

  function getOwnCssTransform(node, ncs, pseudo = null) {
    if (!ncs || ncs.display === "contents" || (!pseudo && ncs.display === "inline" && !isReplacedInline(node))) {
      return { mat: [1, 0, 0, 1], e: 0, f: 0, ox: 0, oy: 0, hasTransform: false };
    }
    const refBox = resolveTransformRefBox(node, ncs, pseudo);
    const m = new DOMMatrix();
    let hasTransform = false;
    if (ncs.translate && ncs.translate !== "none") {
      const toks = splitTopLevelTokens(ncs.translate.trim());
      const tx = resolveClipLen(toks[0] || "0px", refBox.w);
      const ty = toks[1] ? resolveClipLen(toks[1], refBox.h) : 0;
      if ((Number.isFinite(tx) && tx !== 0) || (Number.isFinite(ty) && ty !== 0)) {
        m.translateSelf(tx || 0, ty || 0);
        hasTransform = true;
      }
    }
    const rotDeg = parseCssRotateDeg(ncs.rotate);
    if (Number.isFinite(rotDeg) && rotDeg !== 0) {
      m.rotateSelf(rotDeg);
      hasTransform = true;
    }
    const sc = parseCssScale(ncs.scale);
    if (sc && (sc[0] !== 1 || sc[1] !== 1)) {
      m.scaleSelf(sc[0], sc[1]);
      hasTransform = true;
    }
    const csm = !IS_WEBKIT_ENGINE && refBox.isContent && !pseudo && typeof node.computedStyleMap === "function"
      ? (() => { try { return node.computedStyleMap(); } catch { return null; } })()
      : null;
    if (ncs.transform && ncs.transform !== "none") {
      let appliedFromCsm = false;
      if (csm) {
        try {
          const tv = csm.get("transform");
          if (tv && typeof tv[Symbol.iterator] === "function") {
            const tm = new DOMMatrix();
            let ok = true;
            for (const comp of tv) {
              if (typeof CSSTranslate !== "undefined" && comp instanceof CSSTranslate) {
                const tx = resolveClipLen(comp.x ? comp.x.toString() : "0px", refBox.w);
                const ty = resolveClipLen(comp.y ? comp.y.toString() : "0px", refBox.h);
                if (!Number.isFinite(tx) || !Number.isFinite(ty)) { ok = false; break; }
                tm.translateSelf(tx, ty);
              } else if (comp && typeof comp.toMatrix === "function") {
                const cm = comp.toMatrix();
                tm.multiplySelf(new DOMMatrix([cm.a, cm.b, cm.c, cm.d, cm.e, cm.f]));
              } else {
                ok = false;
                break;
              }
            }
            if (ok) {
              m.multiplySelf(new DOMMatrix([tm.a, tm.b, tm.c, tm.d, tm.e, tm.f]));
              hasTransform = true;
              appliedFromCsm = true;
            }
          }
        } catch {
          // Fall back to getComputedStyle().transform below.
        }
      }
      if (!appliedFromCsm) {
        try {
          const tm = new DOMMatrix(ncs.transform);
          m.multiplySelf(new DOMMatrix([tm.a, tm.b, tm.c, tm.d, tm.e, tm.f]));
          hasTransform = true;
        } catch {
          // Ignore unparseable transform strings.
        }
      }
    }
    const origParts = (ncs.transformOrigin || "0px 0px").trim().split(/\\s+/);
    const rawOx = parseFloat(origParts[0]) || 0;
    const rawOy = parseFloat(origParts[1]) || 0;
    let ox = rawOx;
    let oy = rawOy;
    if (refBox.isContent) {
      let resolvedOrigin = false;
      if (csm) {
        try {
          const csmOrig = csm.get("transform-origin")?.toString();
          if (csmOrig) {
            const cToks = splitTopLevelTokens(csmOrig.trim());
            const rx = resolveOriginToken(cToks[0], refBox.w);
            const ry = resolveOriginToken(cToks[1] ?? cToks[0], refBox.h);
            if (Number.isFinite(rx) && Number.isFinite(ry)) {
              ox = rx + refBox.offX;
              oy = ry + refBox.offY;
              resolvedOrigin = true;
            }
          }
        } catch {
          // Fall back below.
        }
      }
      if (!resolvedOrigin) {
        if (IS_WEBKIT_ENGINE) {
          ox = rawOx + refBox.offX;
          oy = rawOy + refBox.offY;
        } else {
          ox = Math.abs(rawOx - refBox.bw * 0.5) < 1e-3 ? refBox.offX + refBox.w * 0.5
            : Math.abs(rawOx - refBox.bw) < 1e-3 ? refBox.offX + refBox.w
            : rawOx + refBox.offX;
          oy = Math.abs(rawOy - refBox.bh * 0.5) < 1e-3 ? refBox.offY + refBox.h * 0.5
            : Math.abs(rawOy - refBox.bh) < 1e-3 ? refBox.offY + refBox.h
            : rawOy + refBox.offY;
        }
      }
    }
    const snap = (v) => (Math.abs(v) < 1e-12 ? 0 : v);
    return {
      mat: [snap(m.a), snap(m.b), snap(m.c), snap(m.d)],
      e: snap(m.e),
      f: snap(m.f),
      ox,
      oy,
      hasTransform,
    };
  }

  function extendLinearMatrix(parent, el, cs, pseudo) {
    if (cs.display === "contents" || (!pseudo && cs.display === "inline" && !isReplacedInline(el)) ||
        ((!cs.transform || cs.transform === "none") && (!cs.rotate || cs.rotate === "none") &&
         (!cs.scale || cs.scale === "none"))) return parent;
    const m = new DOMMatrix([...parent, 0, 0]);
    applyLinearCssTransform(m, cs);
    return [m.a, m.b, m.c, m.d];
  }

  function getElementLinearMatrix(el, cs, pseudo) {
    if (pseudo) return extendLinearMatrix(getElementLinearMatrix(el, null, null), el, cs, pseudo);
    const chain = [];
    let matrix = [1, 0, 0, 1];
    for (let cur = el; cur instanceof Element; cur = composedParentOf(cur)) {
      const cached = scanCache?.linearMatrix.get(cur);
      if (cached) { matrix = cached; break; }
      chain.push(cur);
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      const cur = chain[i];
      matrix = extendLinearMatrix(matrix, cur, cur === el && cs ? cs : getComputedStyle(cur), null);
      scanCache?.linearMatrix.set(cur, matrix);
    }
    return matrix;
  }

  function transformLocalRectBbox(mat, x0, x1, y0, y1, tx, ty) {
    const [a, b, c, d] = mat;
    const xs = [
      a * x0 + c * y0 + tx,
      a * x1 + c * y0 + tx,
      a * x1 + c * y1 + tx,
      a * x0 + c * y1 + tx,
    ];
    const ys = [
      b * x0 + d * y0 + ty,
      b * x1 + d * y0 + ty,
      b * x1 + d * y1 + ty,
      b * x0 + d * y1 + ty,
    ];
    return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  }

  function ancestorOpacity(el) {
    let opacity = 1;
    const chain = [];
    for (let cur = el; cur instanceof Element; cur = composedParentOf(cur)) {
      const cached = scanCache?.effOpacity.get(cur);
      if (cached !== undefined) { opacity = cached; break; }
      chain.push(cur);
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      const cs = getComputedStyle(chain[i]);
      const value = parseFloat(cs.opacity);
      if (cs.display !== "contents" && Number.isFinite(value)) opacity *= value;
      scanCache?.effOpacity.set(chain[i], opacity);
    }
    return opacity;
  }

  function buildBorderlineSpec(id, el, pseudo, cs, camBox = null, textProbe = null) {
    const [borderW, borderH] = pseudo ? pseudoBoxDims(cs) : resolveBorderBoxDims(el, cs);
    if (!textProbe ? !(borderW > 0 && borderH > 0) : !(borderW > 0 || borderH > 0)) return null;
    let effOpacity = parseFloat(cs.opacity);
    if (!Number.isFinite(effOpacity)) effOpacity = 1;
    effOpacity *= ancestorOpacity(composedParentOf(el));
    const animOpacity = hasRunningOpacityAnimation(el, pseudo);
    const opacity = animOpacity ? 0.95 : Math.max(0.01, Math.min(1, effOpacity));
    const snapMat = (vals) => vals.map((v) => (Math.abs(v) < 1e-12 ? 0 : v));
    const mat = snapMat(getElementLinearMatrix(el, cs, pseudo));
    const probeW = textProbe && borderW <= 0 ? 1 : borderW;
    const probeH = textProbe && borderH <= 0 ? 1 : borderH;
    const [bMinX, bMaxX, bMinY, bMaxY] = transformLocalRectBbox(mat, 0, probeW, 0, probeH, 0, 0);
    const bboxW = bMaxX - bMinX;
    const bboxH = bMaxY - bMinY;
    let camX = bboxW * 0.5 - 80;
    let camY = bboxH * 0.5 - 80;
    if (camBox && Number.isFinite(camBox[0]) && Number.isFinite(camBox[1]) &&
        Number.isFinite(camBox[2]) && Number.isFinite(camBox[3])) {
      const [cx0, cx1, cy0, cy1] = camBox;
      if (cx1 - cx0 <= 156) {
        camX = (cx0 + cx1) * 0.5 - 80;
      } else if (cx1 - bboxW > -cx0) {
        camX = cx1 + 4 - 160;
      } else {
        camX = cx0 - 4;
      }
      if (cy1 - cy0 <= 156) {
        camY = (cy0 + cy1) * 0.5 - 80;
      } else if (cy1 - bboxH > -cy0) {
        camY = cy1 + 4 - 160;
      } else {
        camY = cy0 - 4;
      }
    }
    const clip = getAncestorShadowClip(el, cs, pseudo, textProbe && borderW <= 0 ? 1 : 0, textProbe && borderH <= 0 ? 1 : 0);
    if (clip && clip.emptyClip) return null;
    const dpr = Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
    const vpLeft = clip ? clip.vpLeft : el.getBoundingClientRect().left;
    const vpTop = clip ? clip.vpTop : el.getBoundingClientRect().top;
    // Keep live-to-probe viewport shift an exact integer multiple of device pixels so sub-pixel raster phase matches.
    camX = Math.round((vpLeft + camX) * dpr) / dpr - vpLeft;
    camY = Math.round((vpTop + camY) * dpr) / dpr - vpTop;
    const elRelTx = clip ? clip.w * 0.5 - (bMinX + bMaxX) * 0.5 : -bMinX;
    const elRelTy = clip ? clip.h * 0.5 - (bMinY + bMaxY) * 0.5 : -bMinY;
    const probeBounds = [[-16, -16], [176, -16], [176, 176], [-16, 176]];
    const clips = [];
    const boxClips = [];
    const clipByEl = new Map();
    const ownByEl = new Map();
    if (clip && clip.clippers.length) {
      for (const cl of clip.clippers) clipByEl.set(cl.el, cl);
    }
    const ancChain = [];
    let hasTransformedAnc = false;
    let curAnc = pseudo ? el : composedParentOf(el);
    while (curAnc && curAnc instanceof Element) {
      const cl = clipByEl.get(curAnc);
      let own = scanCache?.ownTransform.get(curAnc);
      if (!own) {
        own = getOwnCssTransform(curAnc, getComputedStyle(curAnc), null);
        scanCache?.ownTransform.set(curAnc, own);
      }
      if (own.hasTransform) hasTransformedAnc = true;
      if (cl || own.hasTransform) {
        ownByEl.set(curAnc, own);
        ancChain.push({ el: curAnc, cl, own });
      }
      curAnc = composedParentOf(curAnc);
    }
    const collapsePlainClips = Boolean(clip && clip.clippers.length > 32 && !hasTransformedAnc);
    if (collapsePlainClips) {
      let polyAcc = probeBounds;
      let hasPoly = false;
      for (const cl of clip.clippers) {
        const own = ownByEl.get(cl.el);
        if (cl.ortho && !cl.rounded && !(own && own.hasTransform)) {
          const shifted = cl.quad.map(([x, y]) => [x - camX, y - camY]);
          polyAcc = clipPolyByConvexQuad(polyAcc, shifted);
          hasPoly = true;
          if (polyArea(polyAcc) <= 1e-4) return null;
        }
      }
      if (hasPoly) {
        clips.push({
          kind: "poly",
          points: polyAcc.map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]),
        });
      }
    }
    // Emit clipping and transformed ancestors as real overflow/transform boxes in exact DOM order so browser clipping matches live rendering.
    for (const entry of ancChain) {
      const { el: ancEl, cl, own } = entry;
      if (cl && (!collapsePlainClips || !cl.ortho || cl.rounded || own.hasTransform)) {
        boxClips.push({
          kind: "box",
          width: cl.ancW,
          height: cl.ancH,
          bT: cl.bT,
          bR: cl.bR,
          bB: cl.bB,
          bL: cl.bL,
          pT: cl.pT,
          pR: cl.pR,
          pB: cl.pB,
          pL: cl.pL,
          overflowX: cl.overflowX,
          overflowY: cl.overflowY,
          overflowClipMargin: cl.overflowClipMargin,
          composited: cl.composited,
          radii: cl.radii,
          mat: snapMat(cl.mat),
          tx: cl.tx - camX,
          ty: cl.ty - camY,
          own: { mat: own.mat, e: own.e, f: own.f, ox: own.ox, oy: own.oy },
        });
      } else if (own.hasTransform) {
        const acs = getComputedStyle(ancEl);
        const [ancW, ancH] = resolveBorderBoxDims(ancEl, acs);
        const aMat = snapMat(getElementLinearMatrix(ancEl, acs, null));
        const ar = ancEl.getBoundingClientRect();
        const [abMinX, abMaxX, abMinY, abMaxY] = transformLocalRectBbox(aMat, 0, ancW, 0, ancH, 0, 0);
        const ancRelTx = (ar.left + ar.right) * 0.5 - vpLeft - (abMinX + abMaxX) * 0.5;
        const ancRelTy = (ar.top + ar.bottom) * 0.5 - vpTop - (abMinY + abMaxY) * 0.5;
        boxClips.push({
          kind: "box",
          width: ancW,
          height: ancH,
          bT: parseFloat(acs.borderTopWidth) || 0,
          bR: parseFloat(acs.borderRightWidth) || 0,
          bB: parseFloat(acs.borderBottomWidth) || 0,
          bL: parseFloat(acs.borderLeftWidth) || 0,
          pT: parseFloat(acs.paddingTop) || 0,
          pR: parseFloat(acs.paddingRight) || 0,
          pB: parseFloat(acs.paddingBottom) || 0,
          pL: parseFloat(acs.paddingLeft) || 0,
          overflowX: "visible",
          overflowY: "visible",
          overflowClipMargin: "",
          composited: acs.position === "fixed" || /opacity|transform/i.test(acs.willChange || "") || hasRunningCompositedAnimation(ancEl, null),
          radii: ["0px", "0px", "0px", "0px"],
          mat: aMat,
          tx: ancRelTx - camX,
          ty: ancRelTy - camY,
          own: { mat: own.mat, e: own.e, f: own.f, ox: own.ox, oy: own.oy },
        });
      }
    }
    // Nest box clippers outermost-to-innermost so relative transforms reconstruct the exact live DOM tree.
    for (let i = boxClips.length - 1; i >= 0; i--) {
      clips.push(boxClips[i]);
    }
    const elOwn = getOwnCssTransform(el, cs, pseudo);
    return {
      id,
      dpr,
      width: borderW,
      height: borderH,
      elLeft: elRelTx - camX,
      elTop: elRelTy - camY,
      boxShadow: cs.boxShadow || "none",
      borderTopLeftRadius: cs.borderTopLeftRadius || "0px",
      borderTopRightRadius: cs.borderTopRightRadius || "0px",
      borderBottomRightRadius: cs.borderBottomRightRadius || "0px",
      borderBottomLeftRadius: cs.borderBottomLeftRadius || "0px",
      borderTopWidth: cs.borderTopWidth || "0px",
      borderRightWidth: cs.borderRightWidth || "0px",
      borderBottomWidth: cs.borderBottomWidth || "0px",
      borderLeftWidth: cs.borderLeftWidth || "0px",
      opacity: Math.round(opacity * 1000) / 1000,
      composited: animOpacity || hasRunningCompositedAnimation(el, pseudo) || /opacity|transform/i.test(cs.willChange || ""),
      matrix: mat,
      own: { mat: elOwn.mat, e: elOwn.e, f: elOwn.f, ox: elOwn.ox, oy: elOwn.oy },
      clips,
      ...(textProbe ? { textProbe } : {}),
    };
  }

  function registerBorderlineCandidate(el, pseudo, key, camBox, textProbe) {
    if (!collectBorderlineShadows || !el) return;
    for (const item of borderlineCandidates.values()) {
      if (item.el === el && item.key === key) {
        escapeMotionCandidates?.add(item);
        return;
      }
    }
    if (textProbe ? borderlineTextCount >= 512 : borderlineShadowCount >= 256) return;
    if (textProbe) borderlineTextCount++;
    else borderlineShadowCount++;
    const item = { el, pseudo: pseudo || null, key, camBox, textProbe };
    borderlineCandidates.set(borderlineNextId++, item);
    escapeMotionCandidates?.add(item);
  }

  function hasVisibleShadow(val, fallbackColor, isTextShadow = false, cs = null, borderW = NaN, borderH = NaN, hostEl = null, pseudo = null) {
    if (!val || val === "none") return false;
    let padW = NaN;
    let padH = NaN;
    if (!isTextShadow && cs && Number.isFinite(borderW) && Number.isFinite(borderH)) {
      padW = Math.max(0, borderW - (parseFloat(cs.borderLeftWidth) || 0) - (parseFloat(cs.borderRightWidth) || 0));
      padH = Math.max(0, borderH - (parseFloat(cs.borderTopWidth) || 0) - (parseFloat(cs.borderBottomWidth) || 0));
    }
    const ancClip = !isTextShadow && hostEl && cs ? getAncestorShadowClip(hostEl, cs, pseudo) : null;
    if (ancClip && ancClip.emptyClip) return false;
    const zeroRadius = !isTextShadow && cs ? hasZeroBorderRadius(cs) : true;
    const hasFiniteClip = Boolean(ancClip && ancClip.hasFiniteClip);
    const mat = !isTextShadow && hostEl && cs ? getElementLinearMatrix(hostEl, cs, pseudo) : [1, 0, 0, 1];
    const isOrthogonalMat = isOrthogonalLinearMat(mat);
    const [bMinX, , bMinY] = Number.isFinite(borderW) && Number.isFinite(borderH)
      ? transformLocalRectBbox(mat, 0, borderW, 0, borderH, 0, 0)
      : [0, 0, 0, 0];
    const tx = -bMinX;
    const ty = -bMinY;
    const boxQuad = Number.isFinite(borderW) && Number.isFinite(borderH)
      ? transformLocalRectQuad(mat, 0, borderW, 0, borderH, tx, ty)
      : null;
    const clipByAncestors = (poly) => {
      if (!ancClip || !ancClip.clippers.length) return poly;
      let cur = poly;
      for (const cl of ancClip.clippers) {
        cur = clipPolyByConvexQuad(cur, cl.quad);
        if (!cur.length) return cur;
      }
      return cur;
    };
    let hasBorderline = false;
    let camMinX = Infinity;
    let camMaxX = -Infinity;
    let camMinY = Infinity;
    let camMaxY = -Infinity;
    const addCamPoly = (poly) => {
      if (!poly || !poly.length) return;
      const [x0, x1, y0, y1] = polyBbox(poly);
      if (x0 < camMinX) camMinX = x0;
      if (x1 > camMaxX) camMaxX = x1;
      if (y0 < camMinY) camMinY = y0;
      if (y1 > camMaxY) camMaxY = y1;
    };
    for (const layer of splitTopLevelCommas(val)) {
      const toks = splitTopLevelTokens(layer);
      const nums = [];
      let colorTok = null;
      let isInset = false;
      for (const tok of toks) {
        if (tok === "inset") { isInset = true; continue; }
        if (/^-?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:px)?$/i.test(tok)) {
          nums.push(parseFloat(tok));
        } else {
          colorTok = tok;
        }
      }
      if (!hasVisibleColor(colorTok ?? fallbackColor)) continue;
      if (isTextShadow) return true;
      const [ox = 0, oy = 0, blur = 0, spread = 0] = nums;
      if (isInset) {
        if (Number.isFinite(padW) && Number.isFinite(padH) && (padW <= 0 || padH <= 0)) continue;
        if (ancClip && ancClip.emptyInner) continue;
        if (blur === 0 && spread <= 0 && Math.abs(ox) <= -spread && Math.abs(oy) <= -spread) continue;
        if (blur > 0 && spread < 0 && Math.abs(ox) + 2.5 * blur <= -spread && Math.abs(oy) + 2.5 * blur <= -spread) continue;
        if (hasFiniteClip && Number.isFinite(borderW) && Number.isFinite(borderH)) {
          const bL = parseFloat(cs.borderLeftWidth) || 0;
          const bR = parseFloat(cs.borderRightWidth) || 0;
          const bT = parseFloat(cs.borderTopWidth) || 0;
          const bB = parseFloat(cs.borderBottomWidth) || 0;
          const innerQuad = transformLocalRectQuad(mat, bL, borderW - bR, bT, borderH - bB, tx, ty);
          const clippedInner = clipByAncestors(innerQuad);
          if (polyArea(clippedInner) <= 1e-4) continue;
          const fullyInsideClips = !ancClip.hasRoundedClip &&
            ancClip.clippers.every((cl) => maxDistOutsideConvexQuad(innerQuad, cl.quad) <= 1e-4);
          if (!fullyInsideClips) {
            hasBorderline = true;
            addCamPoly(clippedInner);
            continue;
          }
        }
        if (blur === 0 || spread >= 0 || Math.abs(ox) > -spread || Math.abs(oy) > -spread) return true;
        hasBorderline = true;
        if (boxQuad) addCamPoly(boxQuad);
        continue;
      }
      if (Number.isFinite(borderW) && Number.isFinite(borderH) &&
          (borderW + 2 * spread <= 0 || borderH + 2 * spread <= 0)) {
        continue;
      }
      if (Number.isFinite(borderW) && Number.isFinite(borderH) && hasFiniteClip && boxQuad) {
        const aaPad = (!isOrthogonalMat || ancClip.hasObliqueClip) ? 1.5 : 0;
        const halo = 2.5 * blur + aaPad;
        const s5Quad = transformLocalRectQuad(
          mat, ox - spread - halo, borderW + ox + spread + halo, oy - spread - halo, borderH + oy + spread + halo, tx, ty,
        );
        const c5 = clipByAncestors(s5Quad);
        if (polyArea(c5) <= 1e-4) continue;
        if (zeroRadius && isOrthogonalMat && !ancClip.hasObliqueClip && maxDistOutsideConvexQuad(c5, boxQuad) <= 1e-4) continue;
        if (!ancClip.hasRoundedClip && isOrthogonalMat && !ancClip.hasObliqueClip) {
          const s0Quad = transformLocalRectQuad(
            mat, ox - spread, borderW + ox + spread, oy - spread, borderH + oy + spread, tx, ty,
          );
          const c0 = clipByAncestors(s0Quad);
          if (polyArea(c0) <= 1e-4) {
            if (blur === 0) continue;
          } else {
            const outDist0 = maxDistOutsideConvexQuad(c0, boxQuad);
            if (outDist0 <= 1e-4) {
              if (blur === 0 && zeroRadius) continue;
            } else if (outDist0 >= 1.0) {
              const [c0x0, c0x1, c0y0, c0y1] = polyBbox(c0);
              if (c0x1 - c0x0 >= Math.max(1.0, blur) && c0y1 - c0y0 >= Math.max(1.0, blur)) return true;
            }
          }
        }
        hasBorderline = true;
        addCamPoly(c5);
        continue;
      }
      if (blur === 0) {
        if (spread <= 0 && Math.abs(ox) <= -spread && Math.abs(oy) <= -spread) continue;
        return true;
      }
      if (spread >= 0 || Math.abs(ox) > -spread || Math.abs(oy) > -spread) return true;
      // Strictly beyond 5 sigma (2.5*blur) is 0px on all rasterizers and DPRs.
      if (Math.abs(ox) + 2.5 * blur <= -spread && Math.abs(oy) + 2.5 * blur <= -spread) continue;
      // Narrow engine/DPR-dependent blur tail band: verify in an isolated 160x160 probe page in oracle.ts.
      hasBorderline = true;
      if (Number.isFinite(borderW) && Number.isFinite(borderH)) {
        const halo = 2.5 * blur;
        addCamPoly(transformLocalRectQuad(
          mat, ox - spread - halo, borderW + ox + spread + halo, oy - spread - halo, borderH + oy + spread + halo, tx, ty,
        ));
      }
    }
    if (!hasBorderline) return false;
    if (hostEl && cs) {
      const cacheKey = (pseudo || "") + "|" + (cs.boxShadow || "");
      const cached = borderlinePaintCache.get(hostEl)?.get(cacheKey);
      if (typeof cached === "boolean") return cached;
      const camBox = Number.isFinite(camMinX) ? [camMinX, camMaxX, camMinY, camMaxY] : null;
      registerBorderlineCandidate(hostEl, pseudo, cacheKey, camBox, null);
    }
    return false;
  }

  function hasVisibleOwnTextDec(cs) {
    return cs.display !== "contents" &&
      Boolean(cs.textDecorationLine) &&
      cs.textDecorationLine !== "none" &&
      cs.textDecorationThickness !== "0px" &&
      hasVisibleColor(cs.textDecorationColor);
  }

  function hasPropagatedTextDecoration(el, cs, isPseudo = false) {
    if (hasVisibleOwnTextDec(cs)) return true;
    if (!el || !(el instanceof Element)) return false;
    // CSS Text Decoration §3: decorations do not propagate into out-of-flow, floated, or atomic inline boxes.
    if (cs.display !== "contents" && (
        cs.position === "absolute" || cs.position === "fixed" ||
        (cs.float && cs.float !== "none") ||
        cs.display.startsWith("inline-"))) {
      return false;
    }
    const chain = [];
    let decorated = false;
    for (let cur = isPseudo ? el : composedParentOf(el); cur instanceof Element; cur = composedParentOf(cur)) {
      const cached = scanCache?.propTextDeco.get(cur);
      if (cached !== undefined) { decorated = cached; break; }
      chain.push(cur);
      const pcs = getComputedStyle(cur);
      if (hasVisibleOwnTextDec(pcs)) { decorated = true; break; }
      if (pcs.display !== "contents" && (
          pcs.position === "absolute" || pcs.position === "fixed" ||
          (pcs.float && pcs.float !== "none") ||
          pcs.display.startsWith("inline-"))) break;
    }
    for (const node of chain) scanCache?.propTextDeco.set(node, decorated);
    return decorated;
  }

  function hasBaseTextPaint(el, cs, isPseudo = false) {
    if ((parseFloat(cs.fontSize) || 0) === 0) return false;
    const fill = cs.webkitTextFillColor || cs.color;
    if (hasVisibleColor(fill)) return true;
    if ((parseFloat(cs.webkitTextStrokeWidth) || 0) > 0 && hasVisibleColor(cs.webkitTextStrokeColor)) return true;
    if (hasPropagatedTextDecoration(el, cs, isPseudo)) return true;
    return false;
  }

  function hasVisibleTextPaint(el, cs, isPseudo = false) {
    if ((parseFloat(cs.fontSize) || 0) === 0) return false;
    if (hasBaseTextPaint(el, cs, isPseudo)) return true;
    if (hasVisibleShadow(cs.textShadow, cs.color, true)) return true;
    return false;
  }

  function getRelativeOffset(cs, cbCs = null) {
    if (!cs || cs.position !== "relative") return [0, 0];
    const l = parseFloat(cs.left);
    const r = parseFloat(cs.right);
    const t = parseFloat(cs.top);
    const b = parseFloat(cs.bottom);
    const ref = cbCs || cs;
    const dir = ref.direction;
    const wm = ref.writingMode || "";
    const isVert = wm.startsWith("vertical-") || wm.startsWith("sideways-");
    const horizRightWins = wm === "vertical-rl" || wm === "sideways-rl" || (!isVert && dir === "rtl");
    const vertBottomWins = !IS_WEBKIT_ENGINE && isVert && dir === "rtl";
    return [
      horizRightWins
        ? (Number.isFinite(r) ? -r : (Number.isFinite(l) ? l : 0))
        : (Number.isFinite(l) ? l : (Number.isFinite(r) ? -r : 0)),
      vertBottomWins
        ? (Number.isFinite(b) ? -b : (Number.isFinite(t) ? t : 0))
        : (Number.isFinite(t) ? t : (Number.isFinite(b) ? -b : 0)),
    ];
  }

  function getTextShadowLayers(val, fallbackColor) {
    const out = [];
    if (!val || val === "none") return out;
    for (const layer of splitTopLevelCommas(val)) {
      const toks = splitTopLevelTokens(layer);
      const nums = [];
      let colorTok = null;
      for (const tok of toks) {
        if (/^-?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:px)?$/i.test(tok)) {
          nums.push(parseFloat(tok));
        } else {
          colorTok = tok;
        }
      }
      if (!hasVisibleColor(colorTok ?? fallbackColor)) continue;
      const [ox = 0, oy = 0, blur = 0] = nums;
      out.push({ ox, oy, blur: 2.5 * Math.max(0, blur) });
    }
    return out;
  }

  function getFilterOps(cs) {
    const f = cs?.filter;
    if (!f || f === "none") return { unbounded: false, ops: [] };
    if (/url\\(/i.test(f)) return { unbounded: true, ops: [] };
    const ops = [];
    for (const fn of splitTopLevelTokens(f.trim())) {
      const lower = fn.toLowerCase();
      if (lower.startsWith("blur(") && fn.endsWith(")")) {
        const r = parseFloat(fn.slice(5, -1));
        if (Number.isFinite(r) && r > 0) {
          const pad = 3 * r;
          ops.push({ kind: "blur", padX: pad, padY: pad });
        }
      } else if (lower.startsWith("drop-shadow(") && fn.endsWith(")")) {
        const inner = fn.slice(12, -1).trim();
        const toks = splitTopLevelTokens(inner);
        const nums = [];
        let colorTok = null;
        for (const tok of toks) {
          if (/^-?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:px)?$/i.test(tok)) {
            nums.push(parseFloat(tok));
          } else {
            colorTok = tok;
          }
        }
        if (hasVisibleColor(colorTok ?? cs.color)) {
          const [ox = 0, oy = 0, blur = 0] = nums;
          const b = 3 * Math.max(0, blur);
          ops.push({ kind: "drop", ox, oy, padX: b, padY: b });
        }
      }
    }
    return { unbounded: false, ops };
  }

  function filterRegionIntersects(ops, initX0, initX1, initY0, initY1, clipBbox, leafTest) {
    const n = ops.length;
    if (n === 0) return leafTest(initX0, initX1, initY0, initY1);
    const remMinX = new Float64Array(n + 1);
    const remMaxX = new Float64Array(n + 1);
    const remMinY = new Float64Array(n + 1);
    const remMaxY = new Float64Array(n + 1);
    for (let i = n - 1; i >= 0; i--) {
      const op = ops[i];
      if (op.kind === "blur") {
        remMinX[i] = remMinX[i + 1] - op.padX;
        remMaxX[i] = remMaxX[i + 1] + op.padX;
        remMinY[i] = remMinY[i + 1] - op.padY;
        remMaxY[i] = remMaxY[i + 1] + op.padY;
      } else {
        remMinX[i] = remMinX[i + 1] + Math.min(0, op.ox - op.padX);
        remMaxX[i] = remMaxX[i + 1] + Math.max(0, op.ox + op.padX);
        remMinY[i] = remMinY[i + 1] + Math.min(0, op.oy - op.padY);
        remMaxY[i] = remMaxY[i + 1] + Math.max(0, op.oy + op.padY);
      }
    }
    const visited = Array.from({ length: n + 1 }, () => new Set());
    let visits = 0;
    const visitCap = 8192;
    const stack = [[0, initX0, initX1, initY0, initY1]];
    while (stack.length > 0) {
      const [i, x0, x1, y0, y1] = stack.pop();
      if (clipBbox) {
        if (x1 + remMaxX[i] < clipBbox[0] || x0 + remMinX[i] > clipBbox[1] ||
            y1 + remMaxY[i] < clipBbox[2] || y0 + remMinY[i] > clipBbox[3]) {
          continue;
        }
      }
      const key = Math.round(x0 * 64) + "," + Math.round(x1 * 64) + "," + Math.round(y0 * 64) + "," + Math.round(y1 * 64);
      if (visited[i].has(key)) continue;
      visited[i].add(key);
      if (++visits > visitCap) return true;
      if (i === n) {
        if (leafTest(x0, x1, y0, y1)) return true;
        continue;
      }
      const op = ops[i];
      if (op.kind === "blur") {
        stack.push([i + 1, x0 - op.padX, x1 + op.padX, y0 - op.padY, y1 + op.padY]);
      } else {
        stack.push([i + 1, x0 + op.ox - op.padX, x1 + op.ox + op.padX, y0 + op.oy - op.padY, y1 + op.oy + op.padY]);
        stack.push([i + 1, x0, x1, y0, y1]);
      }
    }
    return false;
  }

  function clipPolyByRoundedClipper(poly, cl) {
    if (!poly.length || !cl.rounded || !cl.clipX || !cl.clipY) return poly;
    const [a, b, c, d] = cl.mat;
    const det = a * d - b * c;
    if (Math.abs(det) <= 1e-6) return [];
    const parseCorner = (raw) => {
      const toks = splitTopLevelTokens((raw || "0px").trim());
      const rx = resolveClipLen(toks[0] || "0px", cl.ancW);
      const ry = resolveClipLen(toks[1] || toks[0] || "0px", cl.ancH);
      return [Number.isFinite(rx) && rx > 0 ? rx : 0, Number.isFinite(ry) && ry > 0 ? ry : 0];
    };
    const [tlX, tlY] = parseCorner(cl.radii[0]);
    const [trX, trY] = parseCorner(cl.radii[1]);
    const [brX, brY] = parseCorner(cl.radii[2]);
    const [blX, blY] = parseCorner(cl.radii[3]);
    let f = 1;
    if (tlX + trX > 0) f = Math.min(f, cl.ancW / (tlX + trX));
    if (blX + brX > 0) f = Math.min(f, cl.ancW / (blX + brX));
    if (tlY + blY > 0) f = Math.min(f, cl.ancH / (tlY + blY));
    if (trY + brY > 0) f = Math.min(f, cl.ancH / (trY + brY));
    const padW = cl.padR - cl.padL;
    const padH = cl.padB - cl.padT;
    if (!(padW > 0 && padH > 0)) return [];
    const insetL = cl.padL;
    const insetR = cl.ancW - cl.padR;
    const insetT = cl.padT;
    const insetB = cl.ancH - cl.padB;
    const innerR = (r, inset) => (r > 0 ? Math.max(0, r * f - inset) : 0);
    let iTlX = innerR(tlX, insetL);
    let iTlY = innerR(tlY, insetT);
    if (!(iTlX > 0 && iTlY > 0)) { iTlX = 0; iTlY = 0; }
    let iTrX = innerR(trX, insetR);
    let iTrY = innerR(trY, insetT);
    if (!(iTrX > 0 && iTrY > 0)) { iTrX = 0; iTrY = 0; }
    let iBrX = innerR(brX, insetR);
    let iBrY = innerR(brY, insetB);
    if (!(iBrX > 0 && iBrY > 0)) { iBrX = 0; iBrY = 0; }
    let iBlX = innerR(blX, insetL);
    let iBlY = innerR(blY, insetB);
    if (!(iBlX > 0 && iBlY > 0)) { iBlX = 0; iBlY = 0; }
    let fi = 1;
    if (iTlX + iTrX > 0) fi = Math.min(fi, padW / (iTlX + iTrX));
    if (iBlX + iBrX > 0) fi = Math.min(fi, padW / (iBlX + iBrX));
    if (iTlY + iBlY > 0) fi = Math.min(fi, padH / (iTlY + iBlY));
    if (iTrY + iBrY > 0) fi = Math.min(fi, padH / (iTrY + iBrY));
    if (fi < 1) {
      iTlX *= fi; iTlY *= fi; iTrX *= fi; iTrY *= fi;
      iBrX *= fi; iBrY *= fi; iBlX *= fi; iBlY *= fi;
    }
    const corners = [
      { rx: iTlX, ry: iTlY, cx: cl.padL, cy: cl.padT, sx: -1, sy: -1 },
      { rx: iTrX, ry: iTrY, cx: cl.padR, cy: cl.padT, sx: 1, sy: -1 },
      { rx: iBrX, ry: iBrY, cx: cl.padR, cy: cl.padB, sx: 1, sy: 1 },
      { rx: iBlX, ry: iBlY, cx: cl.padL, cy: cl.padB, sx: -1, sy: 1 },
    ];
    if (!corners.some((cn) => cn.rx > 0 && cn.ry > 0)) return poly;
    let local = poly.map(([x, y]) => {
      const dx = x - cl.tx;
      const dy = y - cl.ty;
      return [(d * dx - c * dy) / det, (-b * dx + a * dy) / det];
    });
    const steps = 16;
    for (const cn of corners) {
      if (!(cn.rx > 0 && cn.ry > 0)) continue;
      const cx = cn.cx - cn.sx * cn.rx;
      const cy = cn.cy - cn.sy * cn.ry;
      for (let k = 1; k < steps && local.length; k++) {
        const theta = (k / steps) * (Math.PI * 0.5);
        const ct = Math.cos(theta);
        const st = Math.sin(theta);
        const px = cx + cn.sx * cn.rx * ct;
        const py = cy + cn.sy * cn.ry * st;
        const ox = (cn.sx * ct) / cn.rx;
        const oy = (cn.sy * st) / cn.ry;
        const len = Math.hypot(ox, oy) || 1;
        const nx = ox / len;
        const ny = oy / len;
        local = clipPolyByHalfPlane(local, px, py, px - ny, py + nx);
      }
      if (!local.length) return [];
    }
    return local.map(([lx, ly]) => [a * lx + c * ly + cl.tx, b * lx + d * ly + cl.ty]);
  }

  function getPaintClipChecker(el, cs, pseudo, borderW, borderH, minPseudoW = 0, minPseudoH = 0) {
    if (!el || !cs) return null;
    const ancClip = getAncestorShadowClip(el, cs, pseudo, minPseudoW, minPseudoH);
    if (!ancClip) return null;
    if (ancClip.emptyClip) {
      return {
        hasFiniteClip: true,
        emptyClip: true,
        boxIntersects: false,
        intersectsLocal: () => false,
        intersectsViewportRect: () => false,
      };
    }
    if (!ancClip.hasFiniteClip) return null;
    const fInfo = getFilterOps(cs);
    if (fInfo.unbounded) return null;
    const effW = pseudo ? Math.max(borderW, minPseudoW) : borderW;
    const effH = pseudo ? Math.max(borderH, minPseudoH) : borderH;
    const mat = getElementLinearMatrix(el, cs, pseudo);
    const [bMinX, bMaxX, bMinY, bMaxY] = Number.isFinite(effW) && Number.isFinite(effH)
      ? transformLocalRectBbox(mat, 0, effW, 0, effH, 0, 0)
      : [0, 0, 0, 0];
    const elRelTx = ancClip.w * 0.5 - (bMinX + bMaxX) * 0.5;
    const elRelTy = ancClip.h * 0.5 - (bMinY + bMaxY) * 0.5;
    let vpCMinX = -Infinity;
    let vpCMaxX = Infinity;
    let vpCMinY = -Infinity;
    let vpCMaxY = Infinity;
    for (const cl of ancClip.clippers) {
      const [qx0, qx1, qy0, qy1] = polyBbox(cl.quad);
      if (qx0 > vpCMinX) vpCMinX = qx0;
      if (qx1 < vpCMaxX) vpCMaxX = qx1;
      if (qy0 > vpCMinY) vpCMinY = qy0;
      if (qy1 < vpCMaxY) vpCMaxY = qy1;
    }
    const vpClipBbox = (vpCMinX <= vpCMaxX && vpCMinY <= vpCMaxY)
      ? [vpCMinX, vpCMaxX, vpCMinY, vpCMaxY]
      : null;
    let locClipBbox = null;
    if (vpClipBbox && Number.isFinite(vpCMinX) && Number.isFinite(vpCMaxX) && Number.isFinite(vpCMinY) && Number.isFinite(vpCMaxY)) {
      const [ma, mb, mc, md] = mat;
      const det = ma * md - mb * mc;
      if (Math.abs(det) > 1e-6) {
        let lxMin = Infinity;
        let lxMax = -Infinity;
        let lyMin = Infinity;
        let lyMax = -Infinity;
        for (const [vx, vy] of [
          [vpCMinX, vpCMinY], [vpCMaxX, vpCMinY], [vpCMaxX, vpCMaxY], [vpCMinX, vpCMaxY],
        ]) {
          const dx = vx - elRelTx;
          const dy = vy - elRelTy;
          const lx = (md * dx - mc * dy) / det;
          const ly = (-mb * dx + ma * dy) / det;
          if (lx < lxMin) lxMin = lx;
          if (lx > lxMax) lxMax = lx;
          if (ly < lyMin) lyMin = ly;
          if (ly > lyMax) lyMax = ly;
        }
        locClipBbox = [lxMin, lxMax, lyMin, lyMax];
      }
    }
    const vpOps = fInfo.ops.map((op) => {
      if (op.kind === "blur") {
        return {
          kind: "blur",
          padX: (Math.abs(mat[0]) + Math.abs(mat[2])) * op.padX,
          padY: (Math.abs(mat[1]) + Math.abs(mat[3])) * op.padY,
        };
      }
      return {
        kind: "drop",
        ox: mat[0] * op.ox + mat[2] * op.oy,
        oy: mat[1] * op.ox + mat[3] * op.oy,
        padX: (Math.abs(mat[0]) + Math.abs(mat[2])) * op.padX,
        padY: (Math.abs(mat[1]) + Math.abs(mat[3])) * op.padY,
      };
    });
    const clipPolyByAnc = (poly) => {
      let cur = poly;
      for (const cl of ancClip.clippers) {
        cur = clipPolyByConvexQuad(cur, cl.quad);
        if (!cur.length) return [];
        if (cl.rounded && cl.clipX && cl.clipY) {
          cur = clipPolyByRoundedClipper(cur, cl);
          if (!cur.length) return [];
        }
      }
      return cur;
    };
    const clipByAnc = (poly) => polyArea(clipPolyByAnc(poly)) > 1e-4;
    const containsLocal = (x0, x1, y0, y1) => {
      if (!(Number.isFinite(effW) && Number.isFinite(effH))) return false;
      if (!(x1 > x0 && y1 > y0)) return false;
      const quad = transformLocalRectQuad(mat, x0, x1, y0, y1, elRelTx, elRelTy);
      const origArea = polyArea(quad);
      if (!(origArea > 1e-4)) return false;
      const clippedArea = polyArea(clipPolyByAnc(quad));
      return Math.abs(clippedArea - origArea) <= Math.max(1e-2, origArea * 1e-4);
    };
    const intersectsLocal = (x0, x1, y0, y1, extraOps = null) => {
      if (!(Number.isFinite(effW) && Number.isFinite(effH))) return true;
      const activeOps = extraOps && extraOps.length > 0 ? extraOps.concat(fInfo.ops) : fInfo.ops;
      return filterRegionIntersects(activeOps, x0, x1, y0, y1, locClipBbox, (lx0, lx1, ly0, ly1) => {
        const quad = transformLocalRectQuad(mat, lx0, lx1, ly0, ly1, elRelTx, elRelTy);
        return clipByAnc(quad);
      });
    };
    const intersectsViewportRect = (r, shiftX = 0, shiftY = 0, pad = 0) => {
      if (!r || !(r.width > 0 || r.height > 0)) return false;
      const dxMin = shiftX - pad;
      const dxMax = shiftX + pad;
      const dyMin = shiftY - pad;
      const dyMax = shiftY + pad;
      const [pMinX, pMaxX, pMinY, pMaxY] = (dxMin !== 0 || dxMax !== 0 || dyMin !== 0 || dyMax !== 0)
        ? transformLocalRectBbox(mat, dxMin, dxMax, dyMin, dyMax, 0, 0)
        : [0, 0, 0, 0];
      const baseX0 = r.left - ancClip.vpLeft + pMinX;
      const baseX1 = r.right - ancClip.vpLeft + pMaxX;
      const baseY0 = r.top - ancClip.vpTop + pMinY;
      const baseY1 = r.bottom - ancClip.vpTop + pMaxY;
      return filterRegionIntersects(vpOps, baseX0, baseX1, baseY0, baseY1, vpClipBbox, (vx0, vx1, vy0, vy1) =>
        vx1 > vx0 && vy1 > vy0 && clipByAnc([[vx0, vy0], [vx1, vy0], [vx1, vy1], [vx0, vy1]]),
      );
    };
    let boxIntersects = false;
    if (!pseudo && cs.display === "inline" && !isReplacedInline(el)) {
      const rects = Array.from(el.getClientRects());
      boxIntersects = rects.length > 0
        ? rects.some((r) => intersectsViewportRect(r))
        : intersectsLocal(0, effW, 0, effH);
    } else {
      boxIntersects = intersectsLocal(0, effW, 0, effH);
      if (!boxIntersects && pseudo && !(borderW > 0 && borderH > 0) && cs.position !== "absolute" && cs.position !== "fixed") {
        // Shift host fallback by the pseudo-element's relative/transform offset so displaced pseudos are not pinned to the unshifted host.
        let boxEl = el;
        let hcs = getComputedStyle(el);
        while (boxEl && hcs && hcs.display === "contents") {
          boxEl = composedParentOf(boxEl);
          hcs = boxEl instanceof Element ? getComputedStyle(boxEl) : null;
        }
        if (boxEl && hcs) {
          const [relX, relY] = getRelativeOffset(cs, hcs);
          const pOwn = getOwnCssTransform(el, cs, pseudo);
          const pShiftX = pOwn.ox - (pOwn.mat[0] * pOwn.ox + pOwn.mat[2] * pOwn.oy) + pOwn.e;
          const pShiftY = pOwn.oy - (pOwn.mat[1] * pOwn.ox + pOwn.mat[3] * pOwn.oy) + pOwn.f;
          const hMat = getElementLinearMatrix(boxEl, hcs, null);
          const lx = relX + pShiftX;
          const ly = relY + pShiftY;
          const vpDx = hMat[0] * lx + hMat[2] * ly;
          const vpDy = hMat[1] * lx + hMat[3] * ly;
          const hr = boxEl.getBoundingClientRect();
          const shiftedHr = {
            left: hr.left + vpDx,
            right: hr.right + vpDx,
            top: hr.top + vpDy,
            bottom: hr.bottom + vpDy,
            width: hr.width,
            height: hr.height,
          };
          boxIntersects = intersectsViewportRect(shiftedHr);
        }
      }
    }
    return {
      hasFiniteClip: true,
      emptyClip: false,
      boxIntersects,
      locClipBbox,
      mat,
      containsLocal,
      intersectsLocal,
      intersectsViewportRect,
    };
  }

  function hasDirectTextInClip(el, cs, checker = null) {
    if (!hasDirectTextPaint(el, cs)) return false;
    let activeChecker = checker;
    if (!activeChecker) {
      let boxEl = el;
      let boxCs = cs;
      while (boxEl && boxCs && boxCs.display === "contents") {
        boxEl = composedParentOf(boxEl);
        boxCs = boxEl instanceof Element ? getComputedStyle(boxEl) : null;
      }
      if (boxEl && boxCs) {
        const [bw, bh] = resolveBorderBoxDims(boxEl, boxCs);
        activeChecker = getPaintClipChecker(boxEl, boxCs, null, bw, bh);
      }
    }
    if (!activeChecker || !activeChecker.hasFiniteClip) return true;
    if (activeChecker.emptyClip) return false;
    const fontSize = parseFloat(cs.fontSize) || 16;
    const strokePad = (parseFloat(cs.webkitTextStrokeWidth) || 0) * 0.5;
    const hasBaseGlyph = hasBaseTextPaint(el, cs, false);
    const tsLayers = getTextShadowLayers(cs.textShadow, cs.color);
    const basePad = strokePad + Math.max(4, fontSize * 0.25);
    const roots = el.shadowRoot ? [el, el.shadowRoot] : [el];
    let sawRect = false;
    try {
      const range = document.createRange();
      for (const root of roots) {
        for (let n = root.firstChild; n; n = n.nextSibling) {
          if (n.nodeType !== 3 || !n.nodeValue) continue;
          if (!/\\S/.test(n.nodeValue) && !(IS_WEBKIT_ENGINE && preservesWhitespace(cs))) continue;
          range.selectNodeContents(n);
          for (const r of Array.from(range.getClientRects())) {
            if (r.width > 0 || r.height > 0) {
              sawRect = true;
              if (hasBaseGlyph && activeChecker.intersectsViewportRect(r, 0, 0, basePad)) return true;
              for (const sh of tsLayers) {
                if (activeChecker.intersectsViewportRect(r, sh.ox, sh.oy, basePad + sh.blur)) return true;
              }
            }
          }
        }
      }
    } catch {
      return true;
    }
    if (sawRect) return false;
    return hasBaseGlyph && activeChecker.boxIntersects;
  }

  function hasCssBoxPaint(cs, borderW, borderH, hostEl = null, pseudo = null, precomputedChecker = undefined) {
    const checker = precomputedChecker !== undefined
      ? precomputedChecker
      : (hostEl ? getPaintClipChecker(hostEl, cs, pseudo, borderW, borderH) : null);
    const inBox = !checker || checker.boxIntersects;
    if (inBox) {
      if (hasVisibleColor(cs.backgroundColor)) return true;
      if (cs.backgroundImage && cs.backgroundImage !== "none") return true;
      for (const side of ["Top", "Right", "Bottom", "Left"]) {
        const style = cs["border" + side + "Style"];
        if (style && style !== "none" && style !== "hidden" &&
            (parseFloat(cs["border" + side + "Width"]) || 0) > 0 &&
            hasVisibleColor(cs["border" + side + "Color"])) {
          return true;
        }
      }
      if ((cs.backdropFilter && cs.backdropFilter !== "none") ||
          (cs.webkitBackdropFilter && cs.webkitBackdropFilter !== "none")) return true;
      if (cs.columnRuleStyle && cs.columnRuleStyle !== "none" &&
          (parseFloat(cs.columnRuleWidth) || 0) > 0 &&
          hasVisibleColor(cs.columnRuleColor)) {
        return true;
      }
    }
    if (cs.borderImageSource && cs.borderImageSource !== "none") {
      if (inBox) return true;
      const bwMax = Math.max(
        parseFloat(cs.borderTopWidth) || 0,
        parseFloat(cs.borderRightWidth) || 0,
        parseFloat(cs.borderBottomWidth) || 0,
        parseFloat(cs.borderLeftWidth) || 0,
      );
      let outset = 0;
      for (const tok of (cs.borderImageOutset || "0").trim().split(/\\s+/)) {
        const v = parseFloat(tok);
        if (!Number.isFinite(v) || v <= 0) continue;
        outset = Math.max(outset, tok.endsWith("px") ? v : v * bwMax);
      }
      if (outset > 0 && checker.intersectsLocal(-outset, borderW + outset, -outset, borderH + outset)) return true;
    }
    if (cs.outlineStyle && cs.outlineStyle !== "none" &&
        (parseFloat(cs.outlineWidth) || 0) > 0 &&
        hasVisibleColor(cs.outlineColor)) {
      if (inBox) return true;
      const outExt = Math.max(0, (parseFloat(cs.outlineOffset) || 0) + (parseFloat(cs.outlineWidth) || 0));
      if (outExt > 0 && checker.intersectsLocal(-outExt, borderW + outExt, -outExt, borderH + outExt)) return true;
    }
    if (cs.display.includes("list-item") &&
        ((cs.listStyleImage && cs.listStyleImage !== "none") ||
          (cs.listStyleType !== "none" && hasVisibleColor(cs.color)))) {
      if (inBox) return true;
      if (cs.listStylePosition !== "inside") {
        const mPad = Math.max(48, 3 * (parseFloat(cs.fontSize) || 16));
        if (checker.intersectsLocal(-mPad, borderW + mPad, -mPad, borderH + mPad)) return true;
      }
    }
    if (hasVisibleShadow(cs.boxShadow, cs.color, false, cs, borderW, borderH, hostEl, pseudo)) return true;
    return false;
  }

  function hasPseudoContentPaint(pcs, hostEl) {
    const { text, hasNonString } = parsePseudoContent(pcs);
    if (hasNonString) return true;
    if (!text) return false;
    if (/\\S/.test(text)) return hasVisibleTextPaint(hostEl, pcs, true);
    // WebKit paints text-decoration on preserved whitespace; Blink skips lone-whitespace decorations.
    return IS_WEBKIT_ENGINE &&
      preservesWhitespace(pcs) &&
      (parseFloat(pcs.fontSize) || 0) !== 0 &&
      hasPropagatedTextDecoration(hostEl, pcs, true);
  }

  function isPseudoPainted(cs, hostEl = null, pseudo = null) {
    if (cs.content === "none" || cs.content === "normal" || cs.display === "none") return false;
    const fontSize = parseFloat(cs.fontSize) || 16;
    const tsLayers = getTextShadowLayers(cs.textShadow, cs.color);
    const textPad = Math.max(4, fontSize * 0.5);
    const parsedContent = parsePseudoContent(cs);
    const hasBaseContentPaint = parsedContent.hasNonString || (
      Boolean(parsedContent.text) && (
        /\\S/.test(parsedContent.text)
          ? hasBaseTextPaint(hostEl, cs, true)
          : (IS_WEBKIT_ENGINE && preservesWhitespace(cs) && (parseFloat(cs.fontSize) || 0) !== 0 && hasPropagatedTextDecoration(hostEl, cs, true))
      )
    );
    const checkHostBoxFallback = () => {
      if (!hostEl) return true;
      let boxEl = hostEl;
      let boxCs = getComputedStyle(hostEl);
      while (boxEl && boxCs && boxCs.display === "contents") {
        boxEl = composedParentOf(boxEl);
        boxCs = boxEl instanceof Element ? getComputedStyle(boxEl) : null;
      }
      if (!boxEl || !boxCs) return true;
      const [bw, bh] = resolveBorderBoxDims(boxEl, boxCs);
      const hc = getPaintClipChecker(boxEl, boxCs, null, bw, bh);
      if (!hc || !hc.hasFiniteClip) return true;
      if (hc.emptyClip) return false;
      const [relX, relY] = getRelativeOffset(cs, boxCs);
      const pf = getFilterOps(cs);
      if (pf.unbounded) return true;
      if (hasBaseContentPaint && hc.intersectsLocal(
        relX - textPad,
        bw + relX + textPad,
        relY - textPad,
        bh + relY + textPad,
        pf.ops,
      )) return true;
      for (const sh of tsLayers) {
        const sp = textPad + sh.blur;
        if (hc.intersectsLocal(
          relX + sh.ox - sp,
          bw + relX + sh.ox + sp,
          relY + sh.oy - sp,
          bh + relY + sh.oy + sp,
          pf.ops,
        )) return true;
      }
      return false;
    };
    if (cs.display === "contents") {
      if (cs.visibility === "hidden" || cs.visibility === "collapse" || !hasPseudoContentPaint(cs, hostEl)) return false;
      return checkHostBoxFallback();
    }
    if (!isElementPainted(cs) || !hasPseudoBox(cs)) return false;
    const [w, h] = pseudoBoxDims(cs);
    const hasContentPaint = hasPseudoContentPaint(cs, hostEl);
    const minDim = hasContentPaint ? Math.max(1, fontSize) : 0;
    const minW = w > 0 ? 0 : minDim;
    const minH = h > 0 ? 0 : minDim;
    const checker = hostEl ? getPaintClipChecker(hostEl, cs, pseudo, w, h, minW, minH) : null;
    if (hasContentPaint) {
      const effW = w > 0 ? w : minDim;
      const effH = h > 0 ? h : minDim;
      const clipsOwnX = cs.display !== "inline" && clipsAxis(cs.overflowX, cs);
      const clipsOwnY = cs.display !== "inline" && clipsAxis(cs.overflowY, cs);
      const ownClip = (clipsOwnX || clipsOwnY) ? resolveOverflowClipInfo(null, cs, w, h) : null;
      const ownL = (clipsOwnX && ownClip) ? ownClip.padL : -Infinity;
      const ownR = (clipsOwnX && ownClip) ? ownClip.padR : Infinity;
      const ownT = (clipsOwnY && ownClip) ? ownClip.padT : -Infinity;
      const ownB = (clipsOwnY && ownClip) ? ownClip.padB : Infinity;
      const ownClipEmpty = (clipsOwnX && ownR <= ownL) || (clipsOwnY && ownB <= ownT) ||
        (IS_WEBKIT_ENGINE && (clipsOwnX || clipsOwnY) && ownClip !== null &&
          (ownClip.padR <= ownClip.padL || ownClip.padB <= ownClip.padT));
      if (!ownClipEmpty) {
        if (!checker && !(clipsOwnX || clipsOwnY)) {
          if (!checkHostBoxFallback()) return false;
          return true;
        }
        const passesClip = (x0, x1, y0, y1) => {
          if (!(x1 > x0 && y1 > y0)) return false;
          return checker ? checker.intersectsLocal(x0, x1, y0, y1) : checkHostBoxFallback();
        };
        const isHoriz = !/^(?:vertical|sideways)/.test(cs.writingMode || "");
        const isBlockTextContainer = cs.display === "block" || cs.display === "inline-block" ||
          cs.display === "flow-root" || cs.display === "list-item";
        const useMeasuredTextBox = (w > 0 || h > 0) && isBlockTextContainer && isHoriz &&
          !parsedContent.hasNonString && Boolean(parsedContent.text);
        if (useMeasuredTextBox) {
          const pFm = getStrutMetrics(cs);
          const pBL = parseFloat(cs.borderLeftWidth) || 0;
          const pBR = parseFloat(cs.borderRightWidth) || 0;
          const pBT = parseFloat(cs.borderTopWidth) || 0;
          const pPL = parseFloat(cs.paddingLeft) || 0;
          const pPR = parseFloat(cs.paddingRight) || 0;
          const pPT = parseFloat(cs.paddingTop) || 0;
          const strokePad = (parseFloat(cs.webkitTextStrokeWidth) || 0) * 0.5 + 0.25;
          let elLang = "";
          let lCur = hostEl;
          while (lCur && lCur instanceof Element) {
            const hasXml = lCur.hasAttributeNS("http://www.w3.org/XML/1998/namespace", "lang");
            const hasHtml = lCur.hasAttribute("lang");
            if (hasXml || hasHtml) {
              const lVal = hasXml
                ? (lCur.getAttributeNS("http://www.w3.org/XML/1998/namespace", "lang") || "")
                : (lCur.getAttribute("lang") || "");
              elLang = lVal.trim();
              break;
            }
            lCur = composedParentOf(lCur);
          }
          let measureStr = preservesWhitespace(cs)
            ? parsedContent.text
            : parsedContent.text.trim().replace(/\\s+/g, " ");
          const tt = (cs.textTransform || "none").trim().toLowerCase();
          let unknownTextTransform = false;
          if (tt && tt !== "none") {
            const toUpper = (s) => {
              if (elLang) { try { return s.toLocaleUpperCase(elLang); } catch {} }
              return s.toUpperCase();
            };
            const toLower = (s) => {
              if (elLang) { try { return s.toLocaleLowerCase(elLang); } catch {} }
              return s.toLowerCase();
            };
            const toTitleChar = (ch) => {
              const c = ch.charCodeAt(0);
              // Unicode single-codepoint Titlecase_Mapping entries that differ from Uppercase_Mapping.
              if (c === 0x01c4 || c === 0x01c6) return "\\u01c5";
              if (c === 0x01c7 || c === 0x01c9) return "\\u01c8";
              if (c === 0x01ca || c === 0x01cc) return "\\u01cb";
              if (c === 0x01f1 || c === 0x01f3) return "\\u01f2";
              if (c >= 0x1f80 && c <= 0x1f87) return String.fromCharCode(c + 8);
              if (c >= 0x1f90 && c <= 0x1f97) return String.fromCharCode(c + 8);
              if (c >= 0x1fa0 && c <= 0x1fa7) return String.fromCharCode(c + 8);
              if (c === 0x1fb3) return "\\u1fbc";
              if (c === 0x1fc3) return "\\u1fcc";
              if (c === 0x1ff3) return "\\u1ffc";
              return ch.toUpperCase();
            };
            const ttTokens = tt.split(/\\s+/);
            for (const tok of ttTokens) {
              if (tok === "uppercase") measureStr = toUpper(measureStr);
              else if (tok === "lowercase") measureStr = toLower(measureStr);
              else if (tok === "capitalize") {
                measureStr = measureStr.replace(/(^|[\\s\\p{P}])(\\p{L})/gu, (_, p1, p2) => p1 + toTitleChar(p2));
              } else if (tok === "full-width") {
                let fw = "";
                for (let ci = 0; ci < measureStr.length; ci++) {
                  const code = measureStr.charCodeAt(ci);
                  if (code === 0x20) fw += "\\u3000";
                  else if (code >= 0x21 && code <= 0x7e) fw += String.fromCharCode(code + 0xfee0);
                  else fw += measureStr[ci];
                }
                measureStr = fw;
              } else {
                unknownTextTransform = true;
              }
            }
          }
          const useInkMetrics = !hasPropagatedTextDecoration(hostEl, cs, true) && !unknownTextTransform;
          let adv = fontSize * Math.max(1, measureStr.length * 0.6);
          let gAsc = pFm.asc;
          let gDesc = pFm.desc;
          let inkLeft = 0;
          let inkRight = adv;
          const ctx = getCanvasMetricCtx(cs, fontSize);
          if (ctx && measureStr) {
            try {
              const m = ctx.measureText(measureStr);
              if (Number.isFinite(m.width) && m.width >= 0) adv = m.width;
              const ls = parseFloat(cs.letterSpacing) || 0;
              if (ls > 0 && measureStr.length > 1) adv += ls * (measureStr.length - 1);
              if (useInkMetrics &&
                  Number.isFinite(m.actualBoundingBoxAscent) && Number.isFinite(m.actualBoundingBoxDescent) &&
                  m.actualBoundingBoxAscent + m.actualBoundingBoxDescent > 0) {
                gAsc = m.actualBoundingBoxAscent;
                gDesc = Math.max(0, m.actualBoundingBoxDescent);
              }
              if (Number.isFinite(m.actualBoundingBoxLeft)) inkLeft = m.actualBoundingBoxLeft;
              if (Number.isFinite(m.actualBoundingBoxRight)) inkRight = Math.max(adv, m.actualBoundingBoxRight);
              else inkRight = adv;
            } catch {}
          }
          const innerW = Math.max(1, effW - pBL - pBR - pPL - pPR);
          const ws = cs.whiteSpace || "normal";
          const canWrap = ws !== "nowrap" && ws !== "pre";
          const explicitLines = (ws === "pre" || ws === "pre-wrap" || ws === "pre-line")
            ? parsedContent.text.split("\\n").length
            : 1;
          const estLines = Math.max(explicitLines, canWrap && adv > innerW + 1 ? Math.ceil(adv / innerW) : 1);
          const baseY0 = pBT + pPT + pFm.strutAsc - gAsc - strokePad;
          const baseY1 = pBT + pPT + (estLines - 1) * pFm.lh + pFm.strutAsc + gDesc + strokePad;
          const lineW = estLines > 1 ? innerW : Math.max(adv, inkRight + Math.max(0, inkLeft), 1);
          const ta = (cs.textAlign || "start").trim().toLowerCase();
          const tal = (cs.textAlignLast || "auto").trim().toLowerCase();
          const effTa = (estLines === 1 && tal && tal !== "auto") ? tal : ta;
          const dir = cs.direction || "ltr";
          const ti = parseFloat(cs.textIndent) || 0;
          let xStart = pBL + pPL + (dir === "rtl" ? 0 : ti);
          if (effTa === "center" || effTa === "-webkit-center") {
            xStart = pBL + pPL + Math.max(0, (innerW - lineW) * 0.5) + (dir === "rtl" ? -ti : ti) * 0.5;
          } else if (effTa === "right" || effTa === "-webkit-right" ||
              (effTa === "start" && dir === "rtl") || (effTa === "end" && dir === "ltr")) {
            xStart = effW - pBR - pPR - lineW - (dir === "rtl" ? ti : 0);
          }
          let baseX0 = xStart - Math.max(0, inkLeft) - strokePad;
          let baseX1 = xStart + Math.max(lineW, inkRight) + strokePad;
          if (effTa === "justify" || (estLines > 1 && tal && tal !== "auto" && tal !== ta)) {
            baseX0 = Math.min(baseX0, pBL + pPL - strokePad);
            baseX1 = Math.max(baseX1, effW - pBR - pPR + strokePad);
          }
          const hasTextDeco = hasPropagatedTextDecoration(hostEl, cs, true);
          const hasTextOverflow = Boolean(cs.textOverflow && cs.textOverflow !== "clip");
          const hasTextEmphasis = Boolean(cs.textEmphasisStyle && cs.textEmphasisStyle !== "none");
          const underlineOff = hasTextDeco ? Math.max(0, parseFloat(cs.textUnderlineOffset) || 0) : 0;
          const boxes = [];
          if (hasBaseContentPaint) boxes.push([baseX0, baseX1, baseY0, baseY1 + underlineOff]);
          for (const sh of tsLayers) {
            boxes.push([baseX0 + sh.ox - sh.blur, baseX1 + sh.ox + sh.blur, baseY0 + sh.oy - sh.blur, baseY1 + sh.oy + sh.blur]);
          }
          const passesAnyWithMargin = (delta) => {
            for (const [x0, x1, y0, y1] of boxes) {
              const sx0 = x0 - delta;
              const sx1 = x1 + delta;
              const sy0 = y0 - delta;
              const sy1 = y1 + delta;
              if (passesClip(Math.max(ownL, sx0), Math.min(ownR, sx1), Math.max(ownT, sy0), Math.min(ownB, sy1))) {
                return true;
              }
            }
            return false;
          };
          const analyticHit = passesAnyWithMargin(0);
          const padMargin = Math.max(4, fontSize * 0.25);
          const expandedHit = analyticHit ? true : passesAnyWithMargin(padMargin);
          const fullyInsideClip = analyticHit && !hasTextOverflow && !hasTextEmphasis && boxes.some(([x0, x1, y0, y1]) => {
            const px0 = x0 - padMargin;
            const px1 = x1 + padMargin;
            const py0 = y0 - padMargin;
            const py1 = y1 + padMargin;
            if (!(px0 >= ownL && px1 <= ownR && py0 >= ownT && py1 <= ownB)) return false;
            return !checker || checker.containsLocal(px0, px1, py0, py1);
          });
          if (expandedHit && !fullyInsideClip && hostEl) {
            if (w > 0 && h > 0 && hasCssBoxPaint(cs, w, h, hostEl, pseudo, checker)) return true;
            let usesCustomWebfont = false;
            try {
              if (document.fonts && document.fonts.size > 0) {
                const fam = (cs.fontFamily || "").toLowerCase();
                for (const ff of document.fonts) {
                  if (ff.status === "loaded") {
                    const name = (ff.family || "").replace(/^["']|["']$/g, "").trim().toLowerCase();
                    if (name && fam.includes(name)) { usesCustomWebfont = true; break; }
                  }
                }
              }
            } catch {}
            const hasUnsupportedFilter = Boolean(cs.filter && /drop-shadow|blur|url/i.test(cs.filter));
            const hasListMarker = cs.display === "list-item" &&
              ((cs.listStyleType && cs.listStyleType !== "none") || (cs.listStyleImage && cs.listStyleImage !== "none"));
            if (!usesCustomWebfont && !hasUnsupportedFilter && !hasListMarker) {
              const textKey = (pseudo || "") + "|text|" + parsedContent.text + "|" + elLang + "|" +
                (cs.textTransform || "") + "|" + (cs.fontStyle || "") + "|" + (cs.fontWeight || "") + "|" +
                (cs.fontSize || "") + "|" + (cs.lineHeight || "") + "|" + (cs.fontFamily || "") + "|" +
                (cs.fontVariantCaps || "") + "|" + (cs.textAlign || "") + "|" + (cs.textAlignLast || "") + "|" +
                (cs.textOverflow || "") + "|" + (cs.direction || "") + "|" + (cs.tabSize || "") + "|" +
                (cs.letterSpacing || "") + "|" + (cs.color || "") + "|" + (cs.textShadow || "") + "|" +
                (cs.textDecorationLine || "") + "|" + (cs.textUnderlineOffset || "") + "|" +
                (cs.overflowX || "") + "|" + (cs.overflowY || "") + "|" + (cs.overflowClipMargin || "");
              const cached = borderlinePaintCache.get(hostEl)?.get(textKey);
              if (typeof cached === "boolean") {
                if (cached) return true;
              } else {
                let uX0 = Infinity;
                let uX1 = -Infinity;
                let uY0 = Infinity;
                let uY1 = -Infinity;
                for (const [x0, x1, y0, y1] of boxes) {
                  const cx0 = Math.max(ownL, x0 - padMargin);
                  const cx1 = Math.min(ownR, x1 + padMargin);
                  const cy0 = Math.max(ownT, y0 - padMargin);
                  const cy1 = Math.min(ownB, y1 + padMargin);
                  if (cx1 > cx0 && cy1 > cy0) {
                    if (cx0 < uX0) uX0 = cx0;
                    if (cx1 > uX1) uX1 = cx1;
                    if (cy0 < uY0) uY0 = cy0;
                    if (cy1 > uY1) uY1 = cy1;
                  }
                }
                let camBox = null;
                let fitsProbeFrame = true;
                if (Number.isFinite(uX0) && Number.isFinite(uY0)) {
                  const lcb = checker && checker.locClipBbox ? checker.locClipBbox : null;
                  const ovX0 = lcb ? Math.max(uX0, lcb[0] - 4) : uX0;
                  const ovX1 = lcb ? Math.min(uX1, lcb[1] + 4) : uX1;
                  const ovY0 = lcb ? Math.max(uY0, lcb[2] - 4) : uY0;
                  const ovY1 = lcb ? Math.min(uY1, lcb[3] + 4) : uY1;
                  const useX0 = ovX1 > ovX0 ? ovX0 : uX0;
                  const useX1 = ovX1 > ovX0 ? ovX1 : uX1;
                  const useY0 = ovY1 > ovY0 ? ovY0 : uY0;
                  const useY1 = ovY1 > ovY0 ? ovY1 : uY1;
                  const pMat = checker && checker.mat ? checker.mat : getElementLinearMatrix(hostEl, cs, pseudo);
                  const pW = w > 0 ? w : 1;
                  const pH = h > 0 ? h : 1;
                  const [eMinX, , eMinY] = transformLocalRectBbox(pMat, 0, pW, 0, pH, 0, 0);
                  const [cMinX, cMaxX, cMinY, cMaxY] = transformLocalRectBbox(pMat, useX0, useX1, useY0, useY1, -eMinX, -eMinY);
                  camBox = [cMinX, cMaxX, cMinY, cMaxY];
                  fitsProbeFrame = (cMaxX - cMinX) <= 152 && (cMaxY - cMinY) <= 152;
                }
                if (!fitsProbeFrame) {
                  if (analyticHit) return true;
                } else if (collectBorderlineShadows) {
                  let decoLine = cs.textDecorationLine || "none";
                  let decoColor = cs.textDecorationColor || "";
                  let decoStyle = cs.textDecorationStyle || "";
                  let decoThick = cs.textDecorationThickness || "";
                  let decoSkipInk = cs.textDecorationSkipInk || "";
                  let decoOff = cs.textUnderlineOffset || "";
                  let decoPos = cs.textUnderlinePosition || "";
                  if (!hasVisibleOwnTextDec(cs) && hasTextDeco) {
                    let dc = hostEl;
                    while (dc && dc instanceof Element) {
                      const dcs = getComputedStyle(dc);
                      if (hasVisibleOwnTextDec(dcs)) {
                        decoLine = dcs.textDecorationLine;
                        decoColor = dcs.textDecorationColor || "";
                        decoStyle = dcs.textDecorationStyle || "";
                        decoThick = dcs.textDecorationThickness || "";
                        decoSkipInk = dcs.textDecorationSkipInk || "";
                        decoOff = dcs.textUnderlineOffset || "";
                        decoPos = dcs.textUnderlinePosition || "";
                        break;
                      }
                      dc = composedParentOf(dc);
                    }
                  }
                  const textProbe = {
                    text: parsedContent.text,
                    lang: elLang,
                    fontStyle: cs.fontStyle || "normal",
                    fontWeight: cs.fontWeight || "400",
                    fontStretch: cs.fontStretch || "normal",
                    fontSize: cs.fontSize || (fontSize + "px"),
                    lineHeight: cs.lineHeight || "normal",
                    fontFamily: cs.fontFamily || "sans-serif",
                    fontVariantCaps: cs.fontVariantCaps || "normal",
                    fontVariantLigatures: cs.fontVariantLigatures || "normal",
                    fontVariantNumeric: cs.fontVariantNumeric || "normal",
                    fontVariantEastAsian: cs.fontVariantEastAsian || "normal",
                    fontVariantPosition: cs.fontVariantPosition || "normal",
                    fontFeatureSettings: cs.fontFeatureSettings || "normal",
                    fontVariationSettings: cs.fontVariationSettings || "normal",
                    fontOpticalSizing: cs.fontOpticalSizing || "auto",
                    fontSynthesis: cs.fontSynthesis || "",
                    fontKerning: cs.fontKerning || "auto",
                    color: hasBaseContentPaint ? (cs.color || "currentcolor") : "transparent",
                    webkitTextFillColor: hasBaseContentPaint ? (cs.webkitTextFillColor || "") : "",
                    textTransform: cs.textTransform || "none",
                    textAlign: cs.textAlign || "start",
                    textAlignLast: cs.textAlignLast || "auto",
                    textJustify: cs.textJustify || "auto",
                    textOverflow: cs.textOverflow || "clip",
                    direction: cs.direction || "ltr",
                    unicodeBidi: cs.unicodeBidi || "normal",
                    textIndent: cs.textIndent || "0px",
                    letterSpacing: cs.letterSpacing || "normal",
                    wordSpacing: cs.wordSpacing || "normal",
                    tabSize: cs.tabSize || "8",
                    whiteSpace: cs.whiteSpace || "normal",
                    overflowWrap: cs.overflowWrap || "normal",
                    wordBreak: cs.wordBreak || "normal",
                    hyphens: cs.hyphens || "manual",
                    lineBreak: cs.lineBreak || "auto",
                    writingMode: cs.writingMode || "horizontal-tb",
                    textOrientation: cs.textOrientation || "mixed",
                    textShadow: cs.textShadow || "none",
                    textDecorationLine: decoLine,
                    textDecorationColor: decoColor,
                    textDecorationStyle: decoStyle,
                    textDecorationThickness: decoThick,
                    textDecorationSkipInk: decoSkipInk,
                    textUnderlineOffset: decoOff,
                    textUnderlinePosition: decoPos,
                    textEmphasisStyle: cs.textEmphasisStyle || "none",
                    textEmphasisColor: cs.textEmphasisColor || "",
                    textEmphasisPosition: cs.textEmphasisPosition || "",
                    webkitTextStrokeWidth: cs.webkitTextStrokeWidth || "0px",
                    webkitTextStrokeColor: cs.webkitTextStrokeColor || "currentcolor",
                    paddingTop: cs.paddingTop || "0px",
                    paddingRight: cs.paddingRight || "0px",
                    paddingBottom: cs.paddingBottom || "0px",
                    paddingLeft: cs.paddingLeft || "0px",
                    overflowX: cs.overflowX || "visible",
                    overflowY: cs.overflowY || "visible",
                    overflowClipMargin: typeof cs.overflowClipMargin === "string" ? cs.overflowClipMargin : "",
                    filter: cs.filter || "none",
                    clipPath: cs.clipPath || "none",
                  };
                  registerBorderlineCandidate(hostEl, pseudo, textKey, camBox, textProbe);
                }
              }
            } else if (analyticHit) {
              return true;
            }
          } else if (analyticHit) {
            return true;
          }
        } else {
          if (hasBaseContentPaint && !(clipsOwnX || clipsOwnY) && (!checker || checker.boxIntersects)) {
            if (checker || checkHostBoxFallback()) return true;
          }
          if (hasBaseContentPaint && passesClip(
            Math.max(ownL, -textPad), Math.min(ownR, effW + textPad),
            Math.max(ownT, -textPad), Math.min(ownB, effH + textPad),
          )) return true;
          for (const sh of tsLayers) {
            const sp = textPad + sh.blur;
            if (passesClip(
              Math.max(ownL, sh.ox - sp), Math.min(ownR, effW + sh.ox + sp),
              Math.max(ownT, sh.oy - sp), Math.min(ownB, effH + sh.oy + sp),
            )) return true;
          }
        }
      }
    }
    if (!(w > 0 && h > 0)) return false;
    return hasCssBoxPaint(cs, w, h, hostEl, pseudo, checker);
  }

  function hasDirectTextPaint(el, cs) {
    const scan = (root) => {
      let hasNonWs = false;
      let hasWs = false;
      for (let n = root.firstChild; n; n = n.nextSibling) {
        if (n.nodeType !== 3) continue;
        const v = n.nodeValue || "";
        if (/\\S/.test(v)) { hasNonWs = true; break; }
        if (v.length > 0) hasWs = true;
      }
      return [hasNonWs, hasWs];
    };
    let [hasNonWs, hasWs] = scan(el);
    if (!hasNonWs && el.shadowRoot) {
      const [sNonWs, sWs] = scan(el.shadowRoot);
      hasNonWs = hasNonWs || sNonWs;
      hasWs = hasWs || sWs;
    }
    if (hasNonWs) return hasVisibleTextPaint(el, cs);
    return hasWs &&
      IS_WEBKIT_ENGINE &&
      preservesWhitespace(cs) &&
      (parseFloat(cs.fontSize) || 0) !== 0 &&
      hasPropagatedTextDecoration(el, cs);
  }

  function hasOwnPaint(el, cs) {
    const [borderW, borderH] = resolveBorderBoxDims(el, cs);
    const checker = getPaintClipChecker(el, cs, null, borderW, borderH);
    const inBox = !checker || checker.boxIntersects;
    if (inBox) {
      if (el instanceof SVGElement) {
        if (!SVG_NON_GRAPHICS_TAGS.test(el.localName)) return true;
      } else if (REPLACED_OR_PAINTED_TAGS.test(el.tagName) && (el.tagName !== "OBJECT" || !isInlineFallbackObject(el))) {
        return true;
      }
    }
    if (hasDirectTextInClip(el, cs, checker)) return true;
    return hasCssBoxPaint(cs, borderW, borderH, el, null, checker);
  }

  function hasOwnBox(el, cs) {
    if (cs.display === "contents" || cs.display === "none") return false;
    const rect = el.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return false;
    if (isElementClipPathEmpty(el, cs)) return false;
    if (rect.width <= 2 && rect.height <= 2 &&
        (clipsAxis(cs.overflowX, cs) || clipsAxis(cs.overflowY, cs) || cs.clip !== "auto")) {
      return false;
    }
    return hasOwnPaint(el, cs);
  }

  function hasPaintedDescendants(el, depth = 0, clipMode = "none") {
    if (depth >= 16 || clipMode === "all") return false;
    for (const extra of ["::before", "::after"]) {
      const pcs = getComputedStyle(el, extra);
      if (isPseudoPainted(pcs, el, extra) && escapesClipMode(clipMode, pcs.position)) return true;
    }
    const children = el.shadowRoot
      ? [...Array.from(el.children), ...Array.from(el.shadowRoot.children)]
      : Array.from(el.children);
    for (const child of children) {
      const ccs = getComputedStyle(child);
      if (ccs.display === "none") continue;
      if (ccs.display === "contents") {
        if (ccs.visibility !== "hidden" && ccs.visibility !== "collapse" &&
            escapesClipMode(clipMode, "static") &&
            hasDirectTextInClip(child, ccs)) {
          return true;
        }
        if (hasPaintedDescendants(child, depth + 1, clipMode)) return true;
        continue;
      }
      if (parseFloat(ccs.opacity) <= 0 || isElementClipPathEmpty(child, ccs)) continue;
      if (ccs.visibility !== "hidden" && ccs.visibility !== "collapse" &&
          escapesClipMode(clipMode, ccs.position) && hasOwnBox(child, ccs)) {
        return true;
      }
      const childMode = nextClipModeForContainer(clipMode, child, ccs);
      if (childMode !== "all" && !(ccs.display !== "inline" && ccs.contentVisibility === "hidden") &&
          hasPaintedDescendants(child, depth + 1, childMode)) {
        return true;
      }
    }
    return false;
  }

  function isInsideClosedDetails(el) {
    let cur = el;
    while (cur && cur instanceof Element) {
      const parent = cur.parentElement;
      if (parent && parent.tagName === "DETAILS" && !parent.hasAttribute("open")) {
        const firstSummary = parent.querySelector(":scope > summary");
        if (cur !== firstSummary) return true;
      }
      cur = composedParentOf(cur);
    }
    return false;
  }

  function getAncestorClipMode(node) {
    const chain = [];
    let mode = "none";
    let cur = node;
    while (cur && cur instanceof Element) {
      const cached = scanCache?.clipMode.get(cur);
      if (cached) { mode = cached; break; }
      const cs = getComputedStyle(cur);
      if (cs.display === "none" || (cs.display !== "inline" && cs.contentVisibility === "hidden")) return "all";
      // display: contents generates no box, so its opacity and overflow do not affect descendants or pseudo-elements.
      if (cs.display !== "contents" && (parseFloat(cs.opacity) <= 0 || isElementClipPathEmpty(cur, cs))) return "all";
      const parent = cur.parentElement;
      if (parent && parent.tagName === "DETAILS" && !parent.hasAttribute("open")) {
        const firstSummary = parent.querySelector(":scope > summary");
        if (cur !== firstSummary) return "all";
      }
      chain.push([cur, cs]);
      cur = composedParentOf(cur);
    }
    for (let i = chain.length - 1; i >= 0 && mode !== "all"; i--) {
      mode = nextClipModeForContainer(mode, chain[i][0], chain[i][1]);
      scanCache?.clipMode.set(chain[i][0], mode);
    }
    return mode;
  }

  function isElementOrDescendantPainted(el, cs, ancMode) {
    if (ancMode === "all" || cs.display === "none" || cs.display === "contents" ||
        parseFloat(cs.opacity) <= 0 || isElementClipPathEmpty(el, cs)) {
      return false;
    }
    if (cs.visibility !== "hidden" && cs.visibility !== "collapse" &&
        escapesClipMode(ancMode, cs.position) && hasOwnBox(el, cs)) {
      return true;
    }
    if (cs.display !== "inline" && cs.contentVisibility === "hidden") return false;
    const descMode = nextClipModeForContainer(ancMode, el, cs);
    return descMode !== "all" && hasPaintedDescendants(el, 0, descMode);
  }

  function readNonCustomSnapshot(pseudo, nodes) {
    const out = [];
    for (const node of nodes) {
      if (isInsideClosedDetails(node)) continue;
      const cs = getComputedStyle(node, pseudo);
      let nodePainted = false;
      if (pseudo === "::backdrop") {
        nodePainted = isElementPainted(cs);
      } else if (pseudo === "::before" || pseudo === "::after") {
        const mode = getAncestorClipMode(node);
        nodePainted = isPseudoPainted(cs, node, pseudo) && escapesClipMode(mode, cs.position);
      } else {
        const ancMode = getAncestorClipMode(composedParentOf(node));
        nodePainted = isElementOrDescendantPainted(node, cs, ancMode);
      }
      if (nodePainted) {
        for (let i = 0; i < cs.length; i++) {
          const name = cs[i];
          if (!name || name.startsWith("--")) continue;
          out.push(cs.getPropertyValue(name));
        }
      }
      if (!pseudo) {
        const hostMode = getAncestorClipMode(node);
        if (hostMode !== "all") {
          for (const extra of ["::before", "::after"]) {
            const pcs = getComputedStyle(node, extra);
            if (!isPseudoPainted(pcs, node, extra) || !escapesClipMode(hostMode, pcs.position)) continue;
            for (let i = 0; i < pcs.length; i++) {
              const name = pcs[i];
              if (!name || name.startsWith("--")) continue;
              out.push(pcs.getPropertyValue(name));
            }
          }
        }
      }
    }
    return out;
  }

  function hasAnimatedValueChange(animation, target, ignoreSelfVisibility = false) {
    if (!target?.isConnected) return false;
    const effect = animation.effect;
    if (!effect || typeof effect.getKeyframes !== "function") return true;
    const frames = effect.getKeyframes();
    const standardProps = [];
    const customProps = [];
    const seenProps = new Set();
    const addProp = (cssProp) => {
      if (!cssProp || cssProp === "all" || cssProp === "none" || seenProps.has(cssProp)) return;
      seenProps.add(cssProp);
      if (cssProp.startsWith("--")) customProps.push(cssProp);
      else standardProps.push(cssProp);
    };
    if (frames && frames.length > 0) {
      for (const frame of frames) {
        for (const key of Object.keys(frame)) {
          if (KEYFRAME_META.has(key)) continue;
          const val = frame[key];
          if (val === undefined || val === null) continue;
          const cssProp = key === "cssFloat" ? "float"
            : key === "cssOffset" ? "offset"
            : key.startsWith("--") ? key
            : key.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
          addProp(cssProp);
        }
      }
    }
    if (animation instanceof CSSTransition && typeof animation.transitionProperty === "string") {
      addProp(animation.transitionProperty);
    }
    if (standardProps.length === 0 && customProps.length === 0) return false;
    const timing = effect.getComputedTiming();
    const { iterDur, delay, startWindow, activeEnd } = computeEffectiveTiming(timing);
    if (typeof animation.currentTime !== "number") return true;
    const period = timing.direction === "alternate" || timing.direction === "alternate-reverse"
      ? iterDur * 2
      : iterDur;
    const endWindow = Number.isFinite(activeEnd)
      ? Math.min(startWindow + period, activeEnd)
      : startWindow + period;
    const windowSpan = endWindow - startWindow;
    if (!(windowSpan > 0)) return false;
    const eps = Math.min(0.5, windowSpan * 0.01);
    const lo = startWindow + eps;
    const hi = endWindow - eps;
    if (!(hi > lo)) return true;
    const sampleTimes = new Set([
      lo,
      hi,
      lo + 0.5 * (hi - lo),
      lo + 0.25 * (hi - lo),
      lo + 0.75 * (hi - lo),
    ]);
    const iterStart = typeof timing.iterationStart === "number" && Number.isFinite(timing.iterationStart)
      ? timing.iterationStart
      : 0;
    const baseIter = iterDur > 0 ? Math.floor((startWindow - delay) / iterDur) : 0;
    const addProgressTo = (set, p) => {
      if (!(iterDur > 0) || !Number.isFinite(p)) return;
      const clamped = Math.min(1, Math.max(0, p));
      const qs = [((clamped - iterStart) % 1 + 1) % 1];
      if (timing.direction && timing.direction !== "normal") {
        qs.push(((1 - clamped - iterStart) % 1 + 1) % 1);
      }
      for (const q of qs) {
        for (let step = 0; step <= 2; step++) {
          const t = delay + (baseIter + step + q) * iterDur;
          if (t >= lo && t <= hi) set.add(t);
        }
      }
    };
    const effectGridSet = new Set([lo, hi]);
    for (const stop of extractEasingStops(timing.easing)) {
      addProgressTo(sampleTimes, stop);
      addProgressTo(effectGridSet, stop);
    }
    const keyframeTargets = new Set();
    if (frames && frames.length > 0) {
      for (let i = 0; i < frames.length; i++) {
        const frame = frames[i];
        if (typeof frame.computedOffset === "number" && Number.isFinite(frame.computedOffset)) {
          addProgressTo(sampleTimes, frame.computedOffset);
          keyframeTargets.add(frame.computedOffset);
          const nextOffset = i + 1 < frames.length && typeof frames[i + 1].computedOffset === "number"
            ? frames[i + 1].computedOffset
            : 1;
          for (const stop of extractEasingStops(frame.easing)) {
            const p = frame.computedOffset + stop * (nextOffset - frame.computedOffset);
            addProgressTo(sampleTimes, p);
            keyframeTargets.add(p);
          }
        }
      }
    }
    for (let s = 1; s < 32; s++) {
      const t = lo + (s / 32) * (hi - lo);
      sampleTimes.add(t);
      effectGridSet.add(t);
    }
    const savedStart = animation.startTime;
    const savedCurrent = animation.currentTime;
    const rate = animation.playbackRate;
    const pending = savedStart === null && animation.pending && animation.playState === "running"
      && Number.isFinite(savedCurrent) && Number.isFinite(rate) && rate !== 0;
    const timelineAtSample = pending ? animation.timeline?.currentTime : null;
    const wallAtSample = pending ? performance.now() : 0;
    if (animation.playbackRate > 0 && savedCurrent >= activeEnd) return false;
    if (animation.playbackRate < 0 && savedCurrent <= startWindow) return false;
    const pseudoCandidates = effect.pseudoElement
      ? [effect.pseudoElement]
      : effect.pseudoElement === ""
        ? ["::backdrop", null]
        : [null];
    const opacityOnly = standardProps.length === 1 && standardProps[0] === "opacity";
    const isGeneratedPseudo = effect.pseudoElement === "::before" || effect.pseudoElement === "::after";
    // Generated opacity cannot change the host or any ancestor box.
    const ancestorInvariant = opacityOnly && isGeneratedPseudo && customProps.length === 0;
    const sampleAt = time => {
      if (!ancestorInvariant) resetScanCache();
      animation.currentTime = time;
    };
    let invertedTimes = null;
    const getInvertedTimes = () => {
      if (invertedTimes !== null) return invertedTimes;
      invertedTimes = [];
      if (!timing.easing || timing.easing === "linear" || keyframeTargets.size === 0) return invertedTimes;
      const gridTimes = Array.from(effectGridSet).sort((a, b) => a - b);
      const gridProgs = gridTimes.map((t) => {
        sampleAt(t);
        const p = effect.getComputedTiming().progress;
        return typeof p === "number" && Number.isFinite(p) ? p : null;
      });
      const out = new Set();
      let targetsChecked = 0;
      for (const targetP of keyframeTargets) {
        if (++targetsChecked > 64 || out.size >= 64) break;
        for (let k = 0; k + 1 < gridTimes.length && out.size < 64; k++) {
          const p0 = gridProgs[k];
          const p1 = gridProgs[k + 1];
          if (p0 === null || p1 === null) continue;
          const asc = p0 <= targetP && targetP <= p1;
          const desc = p1 <= targetP && targetP <= p0;
          if (!asc && !desc) continue;
          let a = gridTimes[k];
          let b = gridTimes[k + 1];
          let pa = p0;
          let pb = p1;
          for (let iter = 0; iter < 12; iter++) {
            const mid = (a + b) / 2;
            sampleAt(mid);
            const pm = effect.getComputedTiming().progress;
            if (typeof pm !== "number" || !Number.isFinite(pm)) break;
            if (pa <= pb ? pm < targetP : pm > targetP) {
              a = mid;
              pa = pm;
            } else {
              b = mid;
              pb = pm;
            }
          }
          out.add((a + b) / 2);
        }
      }
      invertedTimes = Array.from(out);
      return invertedTimes;
    };
    let changed = false;
    try {
      if (standardProps.length > 0) {
        for (const pseudo of pseudoCandidates) {
          let hasBaseline = false;
          let baseline = null;
          const isBackdrop = pseudo === "::backdrop";
          if (!isBackdrop && isInsideClosedDetails(target)) continue;
          const ancMode = isBackdrop
            ? "none"
            : isGeneratedPseudo
              ? getAncestorClipMode(target)
              : getAncestorClipMode(composedParentOf(target));
          if (ancMode === "all") continue;
          let nonZeroOpacityPainted = null;
          const probe = (times) => {
            for (const t of times) {
              sampleAt(t);
              const cs = getComputedStyle(target, pseudo);
              let painted;
              if (opacityOnly && !isBackdrop && !ignoreSelfVisibility) {
                if (!(parseFloat(cs.opacity) > 0)) {
                  painted = false;
                } else {
                  if (nonZeroOpacityPainted === null) {
                    nonZeroOpacityPainted = isGeneratedPseudo
                      ? (isPseudoPainted(cs, target, pseudo) && escapesClipMode(ancMode, cs.position))
                      : isElementOrDescendantPainted(target, cs, ancMode);
                  }
                  painted = nonZeroOpacityPainted;
                  if (!painted) return;
                }
              } else {
                painted = isBackdrop
                  ? isElementPainted(cs)
                  : isGeneratedPseudo
                    ? (isPseudoPainted(cs, target, pseudo) && escapesClipMode(ancMode, cs.position))
                    : ignoreSelfVisibility
                      ? cs.display !== "none"
                      : isElementOrDescendantPainted(target, cs, ancMode);
              }
              const vals = painted
                ? standardProps.map((p) => cs.getPropertyValue(p))
                : null;
              if (!hasBaseline) {
                hasBaseline = true;
                baseline = vals;
              } else if (vals === null || baseline === null
                ? vals !== baseline
                : vals.some((v, i) => v !== baseline[i])) {
                changed = true;
                return;
              }
            }
          };
          probe(sampleTimes);
          if (!changed && nonZeroOpacityPainted !== false) probe(getInvertedTimes());
          if (changed) break;
        }
      }
      if (!changed && customProps.length > 0) {
        for (const pseudo of pseudoCandidates) {
          const shadowNodes = !pseudo && target.shadowRoot
            ? Array.from(target.shadowRoot.querySelectorAll("*")).slice(0, 16)
            : [];
          const nodes = pseudo
            ? [target]
            : [target, ...Array.from(target.querySelectorAll("*")).slice(0, 32), ...shadowNodes];
          const seenCustom = new Set();
          let baseline = null;
          const probe = (times) => {
            for (const t of times) {
              sampleAt(t);
              const cs = getComputedStyle(target, pseudo);
              const customSig = JSON.stringify(customProps.map((p) => cs.getPropertyValue(p)));
              if (seenCustom.has(customSig)) continue;
              seenCustom.add(customSig);
              const snap = readNonCustomSnapshot(pseudo, nodes);
              if (!baseline) {
                baseline = snap;
              } else if (snap.length !== baseline.length || snap.some((v, i) => v !== baseline[i])) {
                changed = true;
                return;
              }
            }
          };
          probe(sampleTimes);
          if (!changed) probe(getInvertedTimes());
          if (changed) break;
        }
      }
    } catch {
      return true;
    } finally {
      try {
        if (savedStart !== null) animation.startTime = savedStart;
        else if (pending && Number.isFinite(timelineAtSample)) {
          // A pending play can otherwise start at the *next* compositor commit.
          // Anchor its local time to the pre-scrub timeline tick. The next tick
          // already includes the elapsed wall time (even if this task froze the
          // timeline), so adding that time again would finish WebKit exits early.
          animation.startTime = timelineAtSample - savedCurrent / rate;
        } else if (pending) {
          const elapsed = Math.max(0, performance.now() - wallAtSample);
          const advanced = savedCurrent + elapsed * rate;
          animation.currentTime = rate > 0 ? Math.min(activeEnd, advanced) : Math.max(0, advanced);
        } else if (savedCurrent !== null) animation.currentTime = savedCurrent;
      } catch {
        // Ignore timeline restoration errors.
      } finally {
        if (!ancestorInvariant) resetScanCache();
      }
    }
    return changed;
  }

  function runningMotionTiming(animation) {
    if (animation.playState !== "running" || !(animation.effect?.target instanceof Element)) return null;
    if (!Number.isFinite(animation.playbackRate) || animation.playbackRate === 0) return null;
    const rate = Math.abs(animation.playbackRate);
    const timing = animation.effect.getComputedTiming();
    const { iterDur, delay, activeEnd, effectiveActiveDuration } = computeEffectiveTiming(timing);
    const wallDuration = typeof iterDur === "number" ? iterDur / rate : NaN;
    const wallActiveDuration = typeof effectiveActiveDuration === "number" ? effectiveActiveDuration / rate : NaN;
    const cur = typeof animation.currentTime === "number" && Number.isFinite(animation.currentTime)
      ? animation.currentTime
      : 0;
    const remainingDelay = animation.playbackRate > 0
      ? Math.max(0, delay - cur)
      : Number.isFinite(activeEnd)
        ? Math.max(0, cur - activeEnd)
        : 0;
    const wallDelay = remainingDelay / rate;
    const animationType = animation instanceof CSSTransition ? "css-transition"
      : animation instanceof CSSAnimation ? "css-animation" : "waapi";
    return {
      target: animation.effect.target,
      duration: wallDuration,
      activeDuration: wallActiveDuration,
      delay: wallDelay,
      infinite: timing.iterations === Infinity,
      animationType,
    };
  }

  function runningMotion(animation, ignoreSelfVisibility = false, timing = runningMotionTiming(animation)) {
    return timing && hasAnimatedValueChange(animation, timing.target, ignoreSelfVisibility) ? timing : null;
  }

  function motionFinding(el, { durationMs, animationType, infinite }, cause) {
    return {
      code: "REDUCED_MOTION_IGNORED",
      severity: "warn",
      target: targetMeta(el),
      measured: { durationMs: Math.round(durationMs), maxAllowedMs: 16, animationType, infinite: infinite ? 1 : 0 },
      cause,
    };
  }

  function inspectReducedMotionPage() {
    return withScanCache(scanReducedMotionPage);
  }

  // Each changed longhand gets its own transition, even for transition: all.
  const paintOnlyTransitions = new Set([
    "color", "background-color", "border-color", "border-top-color", "border-right-color",
    "border-bottom-color", "border-left-color", "border-block-color", "border-block-start-color",
    "border-block-end-color", "border-inline-color", "border-inline-start-color", "border-inline-end-color",
    "outline-color", "text-decoration-color", "fill", "stroke", "caret-color", "accent-color",
    "column-rule-color", "-webkit-text-fill-color",
  ]);

  function isPaintOnlyShadowTransition(animation) {
    const prop = animation.transitionProperty === "box-shadow"
      ? "boxShadow"
      : animation.transitionProperty === "text-shadow"
        ? "textShadow"
        : null;
    if (!prop) return false;
    const keyframes = animation.effect?.getKeyframes?.();
    if (!Array.isArray(keyframes) || keyframes.length === 0) return false;
    const parsedFrames = [];
    let maxLayers = 0;
    for (const kf of keyframes) {
      const raw = typeof kf?.[prop] === "string" ? kf[prop].trim() : "";
      if (!raw) continue;
      const layers = parseBoxShadowLayers(raw, "rgb(0, 0, 0)");
      if (!layers) return false;
      if (layers.length > maxLayers) maxLayers = layers.length;
      parsedFrames.push(layers);
    }
    if (parsedFrames.length < 2) return false;
    const zero = { offsetX: 0, offsetY: 0, spread: 0 };
    const first = parsedFrames[0];
    for (let f = 1; f < parsedFrames.length; f++) {
      const cur = parsedFrames[f];
      for (let i = 0; i < maxLayers; i++) {
        const a = first[i] || zero;
        const b = cur[i] || zero;
        if (Math.abs(a.offsetX - b.offsetX) > 4 || Math.abs(a.offsetY - b.offsetY) > 4 || Math.abs(a.spread - b.spread) > 8) {
          return false;
        }
      }
    }
    return true;
  }

  function scanReducedMotionPage() {
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) return [];
    try {
      const byTarget = new Map();
      for (const animation of motionAt(document)) {
        if (animation instanceof CSSTransition) {
          if (paintOnlyTransitions.has(animation.transitionProperty) || isPaintOnlyShadowTransition(animation)) continue;
          // Blurring a control can transition its outline width after the outline stops painting.
          if (animation.transitionProperty === "outline-width" && animation.effect?.target instanceof Element &&
              getComputedStyle(animation.effect.target).outlineStyle === "none") continue;
        }
        const motion = runningMotion(animation);
        if (!motion) continue;
        const { target, duration, activeDuration, animationType, infinite } = motion;
        // CSSAnimation/WAAPI getAnimations() identifies actively running motion only;
        // frozen playbackRate === 0 animations, paused/finished keyframes, and static
        // transitions are excluded to keep 0% false positives.
        const durationMs = infinite ? duration : activeDuration;
        if (!Number.isFinite(durationMs) || durationMs <= 16) continue;
        const previous = byTarget.get(target);
        if (previous) {
          if (Number(infinite) > Number(previous.infinite) ||
              (infinite === previous.infinite && durationMs > previous.durationMs)) {
            byTarget.set(target, { durationMs, animationType, infinite });
          }
        } else if (byTarget.size < 20 && !hasComposedAncestor(target, "[data-kiku-ignore]")) {
          byTarget.set(target, { durationMs, animationType, infinite });
        }
      }
      return Array.from(byTarget, ([target, motion]) =>
        motionFinding(target, motion, "Animation is still running under prefers-reduced-motion: reduce"));
    } finally {
      if (!collectBorderlineShadows) {
        borderlinePaintCache = new WeakMap();
        borderlineGroups.clear();
      }
    }
  }

  function inspectOpenPanel(triggerSelector, adapter, kind, isMobile, contrastOpts) {
    const trigger = queryComposedSelector(triggerSelector);
    if (!trigger) return { open: false, findings: [], complexCandidates: [], skippedComplexBackgroundCount: 0, panelSelector: null, focusInsidePanel: false, focusableCount: 0 };

    const open = isWidgetOpen(trigger, adapter, kind);
    const { panel, positioner } = resolvePanelAndPositioner(trigger, adapter, kind);
    if (!open || !panel || !isVisible(panel)) {
      return { open: false, findings: [], complexCandidates: [], skippedComplexBackgroundCount: 0, panelSelector: null, focusInsidePanel: false, focusableCount: 0 };
    }

    const findings = [];
    const panelRect = panel.getBoundingClientRect();
    const panelStyle = getComputedStyle(panel);
    const posEl = positioner || panel;

    // 1. Reduced motion check
    const parseMaxMs = (str) => {
      if (!str) return 0;
      return Math.max(
        0,
        ...str.split(",").map((s) => {
          const t = s.trim();
          if (t.endsWith("ms")) return parseFloat(t) || 0;
          if (t.endsWith("s")) return (parseFloat(t) || 0) * 1000;
          return 0;
        })
      );
    };
    const transMs = parseMaxMs(panelStyle.transitionDuration);
    const animMs = parseMaxMs(panelStyle.animationDuration);
    const maxDurMs = Math.max(transMs, animMs);
    const hasTransitionProp = panelStyle.transitionProperty !== "none" && transMs > 0;
    const hasAnimName = panelStyle.animationName !== "none" && animMs > 0;
    if ((hasTransitionProp || hasAnimName) && maxDurMs > 16) {
      findings.push({
        code: "REDUCED_MOTION_IGNORED",
        severity: "warn",
        target: targetMeta(panel),
        measured: { durationMs: Math.round(maxDurMs), maxAllowedMs: 16 },
        cause: "Panel animation or transition exceeds 16ms under prefers-reduced-motion: reduce",
      });
    }

    // In-flow disclosures and tab panels can extend vertically and scroll beneath a sticky header.
    const isFloating = (el) => {
      const position = getComputedStyle(el).position;
      return position === "fixed" || position === "absolute" ||
        el.matches(":popover-open, dialog:modal, [role=dialog][aria-modal=true], [role=alertdialog][aria-modal=true]");
    };
    let isInFlowDisclosure =
      (panel.tagName === "DETAILS" || kind === "accordion" || Boolean(panel.closest("kiku-accordion"))) &&
      !isFloating(panel);
    let inFlowDisclosure = adapter === "aria-generic" && kind === "popover" && !popupHints.has(trigger);
    if (inFlowDisclosure) {
      const popup = 'dialog, [popover], [aria-modal="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="tree"], [role="tooltip"]';
      for (let el = panel; el && el !== document.body && !composedContains(el, trigger); el = composedParentOf(el)) {
        if (isFloating(el) || el.matches(popup + ', [role="grid"]')) {
          inFlowDisclosure = false;
          break;
        }
      }
      if (inFlowDisclosure) {
        const floatingChild = el => {
          if (el.matches(popup + ", :popover-open")) return true;
          const position = getComputedStyle(el).position;
          if (position === "fixed") return true;
          if (position !== "absolute") return false;
          let ancestor = composedParentOf(el);
          while (ancestor && getComputedStyle(ancestor).position === "static") ancestor = composedParentOf(ancestor);
          if (!composedContains(panel, ancestor) || panelRect.height <= 4) return true;
          const rect = el.getBoundingClientRect();
          return rect.left < panelRect.left - 2 || rect.right > panelRect.right + 2 ||
            rect.top < panelRect.top - 2 || rect.bottom > panelRect.bottom + 2;
        };
        inFlowDisclosure = !collectShadowRoots(panel, true).some(root =>
          Array.from(root.querySelectorAll("*")).some(el => floatingChild(el) && isVisible(el) && isComposedVisible(el)));
      }
      isInFlowDisclosure = inFlowDisclosure;
    }
    if (kind === "tabs" && panel.matches('[role="tabpanel"]')) {
      isInFlowDisclosure = true;
      for (let el = panel; el; el = composedParentOf(el)) {
        if (isFloating(el)) { isInFlowDisclosure = false; break; }
      }
    }
    const clippedRight = Math.round(panelRect.right - window.innerWidth);
    const clippedLeft = Math.round(-panelRect.left);
    const clippedBottom = isInFlowDisclosure ? 0 : Math.round(panelRect.bottom - window.innerHeight);
    const clippedTop = isInFlowDisclosure ? 0 : Math.round(-panelRect.top);
    const maxClip = Math.max(clippedRight, clippedLeft, clippedBottom, clippedTop);
    if (maxClip > 1) {
      findings.push({
        code: "VIEWPORT_CLIPPING",
        severity: "error",
        target: targetMeta(panel),
        measured: {
          overflowRightPx: Math.max(0, clippedRight),
          overflowLeftPx: Math.max(0, clippedLeft),
          overflowBottomPx: Math.max(0, clippedBottom),
          overflowTopPx: Math.max(0, clippedTop),
        },
        cause: "Opened panel overflows viewport boundary by " + maxClip + "px",
      });
    }

    const restorePe = [];
    const paintedClips = [];
    try {
      const suppressTransitionProps = (el, cs, excluded) => {
        const props = (cs.transitionProperty || "none").split(",").map((s) => s.trim()).filter(Boolean);
        if (!props.some((p) => p === "all" || excluded.includes(p))) return false;
        const keep = props.filter((p) => p !== "all" && !excluded.includes(p));
        try {
          for (const anim of el.getAnimations()) {
            const tp = anim.transitionProperty;
            if (tp && !excluded.includes(tp) && !keep.includes(tp)) keep.push(tp);
          }
        } catch {}
        el.style.setProperty("transition-property", keep.length > 0 ? keep.join(", ") : "none", "important");
        return true;
      };
      const restoreStyleAttrClean = (el, prevStyleAttr) => {
        if (prevStyleAttr === null) {
          while (el.style.length > 0) el.style.removeProperty(el.style[0]);
          void el.getAttribute("style");
          el.removeAttribute("style");
        } else {
          el.setAttribute("style", prevStyleAttr);
        }
      };
      const buildStructuralSelector = (el) => {
        if (!el || !el.isConnected) return null;
        const root = el.getRootNode();
        const parts = [];
        let n = el;
        if (root && root.nodeType === 9) {
          const docEl = root.documentElement;
          if (!docEl) return null;
          if (el === docEl) return ":root";
          while (n && n !== docEl && n.parentElement) {
            const idx = Array.prototype.indexOf.call(n.parentElement.children, n) + 1;
            if (idx <= 0) return null;
            parts.unshift(":nth-child(" + idx + ")");
            n = n.parentElement;
          }
          if (n !== docEl) return null;
          return ":root > " + parts.join(" > ");
        }
        if (typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot) {
          while (n && n.parentElement && n.parentNode !== root) {
            const idx = Array.prototype.indexOf.call(n.parentElement.children, n) + 1;
            if (idx <= 0) return null;
            parts.unshift(":nth-child(" + idx + ")");
            n = n.parentElement;
          }
          if (!n || n.parentNode !== root) return null;
          const rootIdx = Array.prototype.indexOf.call(root.children, n) + 1;
          if (rootIdx <= 0) return null;
          parts.unshift(":nth-child(" + rootIdx + ")");
          return ":host > " + parts.join(" > ");
        }
        return null;
      };
      const buildSuppressedTransitionPropValue = (el, cs, excluded) => {
        const props = (cs.transitionProperty || "none").split(",").map((s) => s.trim()).filter(Boolean);
        if (!props.some((p) => p === "all" || excluded.includes(p))) return null;
        const keep = props.filter((p) => p !== "all" && !excluded.includes(p));
        try {
          for (const anim of el.getAnimations()) {
            const tp = anim.transitionProperty;
            if (tp && !excluded.includes(tp) && !keep.includes(tp)) keep.push(tp);
          }
        } catch {}
        return keep.length > 0 ? keep.join(", ") : "none";
      };
      const findEarliestCascadeLayer = (root) => {
        const win = (root && root.defaultView) || (root && root.ownerDocument && root.ownerDocument.defaultView) || window;
        const LayerBlock = win && win.CSSLayerBlockRule;
        const LayerStmt = win && win.CSSLayerStatementRule;
        const ImportRule = win && win.CSSImportRule;
        const MediaRule = win && win.CSSMediaRule;
        const SupportsRule = win && win.CSSSupportsRule;
        const GroupingRule = win && win.CSSGroupingRule;
        if (!LayerBlock && !LayerStmt) return null;
        const mediaMatches = (mediaList) => {
          if (!mediaList || !mediaList.mediaText) return true;
          const mt = mediaList.mediaText.trim();
          if (!mt || mt === "all") return true;
          if (typeof win.matchMedia !== "function") return true;
          try { return win.matchMedia(mt).matches; } catch { return true; }
        };
        const sheets = [];
        try {
          if (root && root.styleSheets) {
            for (const s of root.styleSheets) {
              if (!s.disabled && mediaMatches(s.media)) sheets.push(s);
            }
          }
        } catch {}
        try {
          if (root && Array.isArray(root.adoptedStyleSheets)) {
            for (const s of root.adoptedStyleSheets) {
              if (!s.disabled && mediaMatches(s.media)) sheets.push(s);
            }
          }
        } catch {}
        if (sheets.length === 0) return null;
        // Build the active cascade layer tree in encounter order (handling forward @layer statements
        // both at top-level and inside anonymous @layer blocks, dotted sublayer names like @layer lib.inner,
        // nested @layer blocks, anonymous @layer blocks, and skipping inactive @media/@supports branches).
        // The first leaf node in this tree has the highest !important cascade priority across all active author layers.
        const rootNode = { kind: "root", anonHostRule: null, relName: "", children: [], byName: new Map() };
        const ensureNamedPath = (parent, dottedName) => {
          let cur = parent;
          for (const seg of String(dottedName).split(".").map((s) => s.trim()).filter(Boolean)) {
            let child = cur.byName.get(seg);
            if (!child) {
              child = {
                kind: cur.anonHostRule ? "anon" : "named",
                anonHostRule: cur.anonHostRule,
                relName: cur.relName ? cur.relName + "." + seg : seg,
                children: [],
                byName: new Map(),
              };
              cur.byName.set(seg, child);
              cur.children.push(child);
            }
            cur = child;
          }
          return cur;
        };
        const walkRules = (rules, parent) => {
          for (const r of rules) {
            if (LayerStmt && r instanceof LayerStmt) {
              if (r.nameList) {
                for (const name of r.nameList) ensureNamedPath(parent, name);
              }
            } else if (LayerBlock && r instanceof LayerBlock) {
              if (!r.name) {
                const node = { kind: "anon", anonHostRule: r, relName: "", children: [], byName: new Map() };
                parent.children.push(node);
                try { walkRules(r.cssRules, node); } catch {}
              } else {
                const node = ensureNamedPath(parent, r.name);
                try { walkRules(r.cssRules, node); } catch {}
              }
            } else if (ImportRule && r instanceof ImportRule) {
              if (!mediaMatches(r.media)) continue;
              if (r.layerName !== null && r.layerName !== undefined) {
                if (r.layerName) {
                  const node = ensureNamedPath(parent, r.layerName);
                  try { if (r.styleSheet && r.styleSheet.cssRules) walkRules(r.styleSheet.cssRules, node); } catch {}
                } else {
                  try {
                    if (r.styleSheet && r.styleSheet.cssRules) walkRules(r.styleSheet.cssRules, parent);
                  } catch {}
                }
              } else {
                try {
                  if (r.styleSheet && r.styleSheet.cssRules) walkRules(r.styleSheet.cssRules, parent);
                } catch {}
              }
            } else if (MediaRule && r instanceof MediaRule) {
              if (!mediaMatches(r.media)) continue;
              try { walkRules(r.cssRules, parent); } catch {}
            } else if (SupportsRule && r instanceof SupportsRule) {
              let ok = true;
              try {
                if (r.conditionText && win.CSS && typeof win.CSS.supports === "function") {
                  ok = win.CSS.supports(r.conditionText);
                }
              } catch {}
              if (!ok) continue;
              try { walkRules(r.cssRules, parent); } catch {}
            } else if (GroupingRule && r instanceof GroupingRule) {
              try { walkRules(r.cssRules, parent); } catch {}
            }
          }
        };
        for (const s of sheets) {
          try { walkRules(s.cssRules, rootNode); } catch {}
        }
        if (rootNode.children.length === 0) return null;
        let cur = rootNode.children[0];
        while (cur.children.length > 0) cur = cur.children[0];
        if (cur.anonHostRule) return { kind: "anon", rule: cur.anonHostRule, subLayerName: cur.relName };
        return { kind: "named", name: cur.relName };
      };
      const createAdoptedOverride = (el) => {
        const sel = buildStructuralSelector(el);
        if (!sel) return null;
        const root = el.getRootNode();
        if (!root || !Array.isArray(root.adoptedStyleSheets)) return null;
        const SheetCtor = (el.ownerDocument && el.ownerDocument.defaultView && el.ownerDocument.defaultView.CSSStyleSheet) || (typeof CSSStyleSheet !== "undefined" ? CSSStyleSheet : null);
        if (!SheetCtor) return null;
        let sheet = null;
        try {
          sheet = new SheetCtor();
        } catch {
          return null;
        }
        const earliestLayer = findEarliestCascadeLayer(root);
        const highSpecSel = sel + ":not(#__k1__#__k2__#__k3__#__k4__#__k5__#__k6__#__k7__#__k8__)";
        const decls = new Map();
        let attached = false;
        let anonRuleRef = null;
        let suppressTransVal = null;
        const removeAnonRule = () => {
          if (!anonRuleRef || !earliestLayer || earliestLayer.kind !== "anon") return;
          try {
            const idx = Array.prototype.indexOf.call(earliestLayer.rule.cssRules, anonRuleRef);
            if (idx >= 0) earliestLayer.rule.deleteRule(idx);
          } catch {}
          anonRuleRef = null;
        };
        const formatSheetText = (block) => {
          if (!block) return "";
          if (earliestLayer && earliestLayer.kind === "named") {
            return "@layer " + earliestLayer.name + " { " + block + " } " + block;
          }
          return block;
        };
        const formatAnonText = (block) => {
          if (!block) return "";
          if (earliestLayer && earliestLayer.kind === "anon" && earliestLayer.subLayerName) {
            return "@layer " + earliestLayer.subLayerName + " { " + block + " }";
          }
          return block;
        };
        const render = () => {
          const rules = [];
          if (suppressTransVal !== null) rules.push("transition-property: " + suppressTransVal + " !important");
          for (const [k, v] of decls.entries()) rules.push(k + ": " + v + " !important");
          const block = rules.length > 0 ? highSpecSel + " { " + rules.join("; ") + "; }" : "";
          sheet.replaceSync(formatSheetText(block));
          if (rules.length > 0 && !attached) {
            root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
            attached = true;
          }
          if (earliestLayer && earliestLayer.kind === "anon") {
            removeAnonRule();
            if (block) {
              const idx = earliestLayer.rule.insertRule(formatAnonText(block), earliestLayer.rule.cssRules.length);
              anonRuleRef = earliestLayer.rule.cssRules[idx] || null;
            }
          }
        };
        return {
          set(prop, val, nextSuppressTransVal) {
            if (nextSuppressTransVal !== undefined && nextSuppressTransVal !== null) {
              suppressTransVal = nextSuppressTransVal;
            }
            decls.set(prop, val);
            try { render(); return true; } catch { return false; }
          },
          remove(prop) {
            decls.delete(prop);
            if (decls.size === 0 && (attached || anonRuleRef)) {
              suppressTransVal = null;
              removeAnonRule();
              if (attached) {
                try {
                  root.adoptedStyleSheets = root.adoptedStyleSheets.filter((s) => s !== sheet);
                  attached = false;
                } catch {}
              }
              return;
            }
            try { render(); } catch {}
          },
          hasAny() {
            return attached || Boolean(anonRuleRef);
          },
          restore() {
            if (!attached && !anonRuleRef) return;
            try {
              if (suppressTransVal !== null) {
                // Two-step restore: clear property overrides first while transition-property stays suppressed,
                // flush computed styles so values revert without starting reverse transitions, then detach sheet.
                decls.clear();
                const transBlock = highSpecSel + " { transition-property: " + suppressTransVal + " !important; }";
                if (attached) {
                  try { sheet.replaceSync(formatSheetText(transBlock)); } catch {}
                }
                if (earliestLayer && earliestLayer.kind === "anon" && anonRuleRef) {
                  removeAnonRule();
                  try {
                    const idx = earliestLayer.rule.insertRule(formatAnonText(transBlock), earliestLayer.rule.cssRules.length);
                    anonRuleRef = earliestLayer.rule.cssRules[idx] || null;
                  } catch {}
                }
                try {
                  void getComputedStyle(el).overflowX;
                  void getComputedStyle(el).contentVisibility;
                  void getComputedStyle(el).pointerEvents;
                } catch {}
              }
            } finally {
              removeAnonRule();
              if (attached) {
                try {
                  root.adoptedStyleSheets = root.adoptedStyleSheets.filter((s) => s !== sheet);
                } catch {}
                attached = false;
              }
              try { void getComputedStyle(el).overflowX; } catch {}
            }
          },
        };
      };
      const tryScrubDiscreteTransitions = (el, props, checkDone) => {
        const anims = [];
        try {
          for (const a of el.getAnimations()) {
            if (a.playState !== "idle" && a.playState !== "finished" && props.includes(a.transitionProperty)) {
              anims.push(a);
            }
          }
        } catch {}
        if (anims.length === 0) return null;
        const savedEntries = anims.map((a) => {
          let origEasing = null;
          try {
            origEasing = a.effect && typeof a.effect.getTiming === "function" ? a.effect.getTiming().easing : null;
          } catch {}
          const ct = a.effect && typeof a.effect.getComputedTiming === "function" ? a.effect.getComputedTiming() : null;
          const d = Number(ct && Number.isFinite(Number(ct.delay)) ? ct.delay : 0);
          const dur = Number(ct && Number.isFinite(Number(ct.activeDuration || ct.duration)) ? (ct.activeDuration || ct.duration) : 0);
          return { a, time: a.currentTime, origEasing, changedEasing: false, d, dur };
        });
        const restoreAll = () => {
          for (const item of savedEntries) {
            if (item.changedEasing) {
              try { item.a.effect.updateTiming({ easing: item.origEasing }); } catch {}
              item.changedEasing = false;
            }
            try { item.a.currentTime = item.time; } catch {}
          }
        };
        try {
          // Temporarily switch discrete timing functions (e.g. step-start, step-end, steps()) to linear
          // so start (0.01) and end (0.99) endpoints are always reachable within the active interval.
          for (const item of savedEntries) {
            if (item.origEasing && item.origEasing !== "linear" && item.a.effect && typeof item.a.effect.updateTiming === "function") {
              try {
                item.a.effect.updateTiming({ easing: "linear" });
                item.changedEasing = true;
              } catch {}
            }
          }
          const applyPattern = (useEndFlags) => {
            for (let idx = 0; idx < savedEntries.length; idx++) {
              const item = savedEntries[idx];
              const useEnd = useEndFlags[idx];
              if (useEnd) {
                if (item.dur > 0) item.a.currentTime = item.d + item.dur * 0.99;
              } else {
                item.a.currentTime = item.d + Math.min(1, Math.max(0, item.dur * 0.01));
              }
            }
            return checkDone();
          };
          if (applyPattern(savedEntries.map(() => false))) return savedEntries;
          if (applyPattern(savedEntries.map(() => true))) return savedEntries;
          if (savedEntries.length === 2) {
            if (applyPattern([false, true])) return savedEntries;
            if (applyPattern([true, false])) return savedEntries;
          }
        } catch {}
        restoreAll();
        return null;
      };
      const restoreScrubbedTransitions = (entries) => {
        for (const item of entries) {
          if (item.changedEasing) {
            try { item.a.effect.updateTiming({ easing: item.origEasing }); } catch {}
            item.changedEasing = false;
          }
          try { item.a.currentTime = item.time; } catch {}
        }
      };
      for (const peTarget of posEl && posEl !== panel ? [posEl, panel] : [panel]) {
        if (peTarget instanceof HTMLElement && getComputedStyle(peTarget).pointerEvents === "none") {
          const peCs = getComputedStyle(peTarget);
          const prevStyleAttr = peTarget.getAttribute("style");
          const prevVal = peTarget.style.getPropertyValue("pointer-events");
          const prevPrio = peTarget.style.getPropertyPriority("pointer-events");
          const heldDescendants = [];
          let peAnim = null;
          let peScrubbed = null;
          let peSheet = null;
          let peUsedInline = false;
          let suppressedPe = false;
          // Register cleanup BEFORE applying any override so a mid-setup exception
          // (e.g. getComputedStyle throwing right after attaching adoptedStyleSheets) never leaks page state.
          restorePe.push(() => {
            if (peAnim) {
              try { peAnim.cancel(); } catch {}
              try { void getComputedStyle(peTarget).pointerEvents; } catch {}
            }
            if (peScrubbed) {
              restoreScrubbedTransitions(peScrubbed);
              try { void getComputedStyle(peTarget).pointerEvents; } catch {}
            }
            if (peSheet) {
              peSheet.restore();
            }
            if (peUsedInline) {
              if (suppressedPe) {
                suppressTransitionProps(peTarget, peCs, ["pointer-events"]);
                if (prevVal) peTarget.style.setProperty("pointer-events", prevVal, prevPrio);
                else peTarget.style.removeProperty("pointer-events");
                try { void getComputedStyle(peTarget).pointerEvents; } catch {}
              }
              restoreStyleAttrClean(peTarget, prevStyleAttr);
              try { void getComputedStyle(peTarget).pointerEvents; } catch {}
            }
            for (let i = heldDescendants.length - 1; i >= 0; i--) {
              const h = heldDescendants[i];
              if (h.anim) {
                try { void getComputedStyle(h.el).pointerEvents; } catch {}
                try { h.anim.cancel(); } catch {}
                try { void getComputedStyle(h.el).pointerEvents; } catch {}
              } else {
                if (h.suppressed) {
                  if (h.prevVal) h.el.style.setProperty("pointer-events", h.prevVal, h.prevPrio);
                  else h.el.style.removeProperty("pointer-events");
                  try { void getComputedStyle(h.el).pointerEvents; } catch {}
                }
                restoreStyleAttrClean(h.el, h.prevStyleAttr);
              }
            }
          });
          // Hold any descendant whose computed pointer-events is currently "none" and has allow-discrete
          // so temporarily enabling pointer-events on peTarget never triggers inherited discrete transitions.
          if (typeof Element !== "undefined" && typeof peTarget.querySelectorAll === "function") {
            for (const desc of peTarget.querySelectorAll("*")) {
              if (!(desc instanceof Element)) continue;
              const dcs = getComputedStyle(desc);
              if (dcs.pointerEvents === "none" && (dcs.transitionBehavior || "").includes("allow-discrete")) {
                if (typeof desc.animate === "function") {
                  try {
                    const dAnim = desc.animate(
                      [{ pointerEvents: "none" }, { pointerEvents: "none" }],
                      { duration: 1, fill: "forwards" },
                    );
                    heldDescendants.push({ el: desc, anim: dAnim, suppressed: false, prevStyleAttr: null, prevVal: "", prevPrio: "" });
                    continue;
                  } catch {}
                }
                if (desc instanceof HTMLElement) {
                  const dPrevStyle = desc.getAttribute("style");
                  const dPrevVal = desc.style.getPropertyValue("pointer-events");
                  const dPrevPrio = desc.style.getPropertyPriority("pointer-events");
                  const dSup = suppressTransitionProps(desc, dcs, ["pointer-events"]);
                  desc.style.setProperty("pointer-events", "none", "important");
                  heldDescendants.push({ el: desc, anim: null, suppressed: dSup, prevStyleAttr: dPrevStyle, prevVal: dPrevVal, prevPrio: dPrevPrio });
                }
              }
            }
          }
          // Prefer a temporary WAAPI animation when peTarget uses allow-discrete or has an active
          // pointer-events transition so any running/paused CSSTransition stays untouched with zero
          // transitioncancel events; fall back to adoptedStyleSheets, then inline !important.
          let hasActivePeAnim = false;
          try {
            hasActivePeAnim = peTarget.getAnimations().some(
              (a) => a.playState !== "idle" && a.playState !== "finished" && a.transitionProperty === "pointer-events",
            );
          } catch {}
          const peAllowDiscrete = (peCs.transitionBehavior || "").includes("allow-discrete");
          const usePeWaapi = peAllowDiscrete || hasActivePeAnim;
          if (usePeWaapi && typeof peTarget.animate === "function") {
            try {
              peAnim = peTarget.animate(
                [{ pointerEvents: "auto" }, { pointerEvents: "auto" }],
                { duration: 1, fill: "forwards" },
              );
              if (getComputedStyle(peTarget).pointerEvents !== "auto") {
                try { peAnim.cancel(); } catch {}
                peAnim = null;
              }
            } catch {
              if (peAnim) {
                try { peAnim.cancel(); } catch {}
                peAnim = null;
              }
            }
          }
          if (!peAnim && hasActivePeAnim) {
            // If an !important rule blocked WAAPI while a pointer-events CSSTransition is running/paused
            // (e.g. auto -> none !important at 75% with linear or step-start), scrub its currentTime
            // temporarily to its "auto" endpoint without cancelling or mutating inline styles.
            peScrubbed = tryScrubDiscreteTransitions(
              peTarget,
              ["pointer-events"],
              () => getComputedStyle(peTarget).pointerEvents === "auto",
            );
          }
          if (!peAnim && !peScrubbed && !hasActivePeAnim && !prevVal) {
            const hasInlineImpTrans =
              peTarget.style.getPropertyPriority("transition-property") === "important" ||
              peTarget.style.getPropertyPriority("transition") === "important";
            if (!peAllowDiscrete || !hasInlineImpTrans) {
              const sheetOverride = createAdoptedOverride(peTarget);
              if (sheetOverride) {
                const supVal = peAllowDiscrete ? buildSuppressedTransitionPropValue(peTarget, peCs, ["pointer-events"]) : null;
                peSheet = sheetOverride;
                const applied = sheetOverride.set("pointer-events", "auto", supVal);
                if (!applied || getComputedStyle(peTarget).pointerEvents !== "auto") {
                  sheetOverride.restore();
                  peSheet = null;
                }
              }
            }
          }
          if (!peAnim && !peScrubbed && !peSheet && !hasActivePeAnim) {
            peUsedInline = true;
            suppressedPe = peAllowDiscrete
              ? suppressTransitionProps(peTarget, peCs, ["pointer-events"])
              : false;
            peTarget.style.setProperty("pointer-events", "auto", "important");
            if (suppressedPe) void getComputedStyle(peTarget).pointerEvents;
          }
        }
      }
      // 3. Ancestor overflow clipping
      const hitRootNode = panel.getRootNode();
      const hitRoot =
        typeof ShadowRoot !== "undefined" &&
        hitRootNode instanceof ShadowRoot &&
        typeof hitRootNode.elementsFromPoint === "function"
          ? hitRootNode
          : document;
      const panelAt = (x, y) => hitRoot.elementsFromPoint(x, y).some((el) => el === panel || composedContains(panel, el));
      const panelClipPath = (getComputedStyle(panel).clipPath || "none").trim();
      const panelHasClipPath = panelClipPath !== "none";
      const isNonAxisTransformStyle = (ncs) => {
        if (ncs.rotate && ncs.rotate !== "none" && ncs.rotate !== "0deg") return true;
        const tr = ncs.transform;
        if (tr && tr !== "none") {
          const m2 = tr.match(/^matrix\\(([^)]+)\\)$/);
          if (m2) {
            const vals = m2[1].split(",").map(Number);
            if (Math.abs(vals[1] || 0) > 1e-3 || Math.abs(vals[2] || 0) > 1e-3) return true;
          } else if (tr.startsWith("matrix3d(")) {
            const vals = tr.slice(9, -1).split(",").map(Number);
            for (const idx of [1, 2, 3, 4, 6, 7, 8, 9, 11]) {
              if (Math.abs(vals[idx] || 0) > 1e-3) return true;
            }
          }
        }
        return false;
      };
      const hasNonAxisTransform = (el) => {
        let node = el;
        while (node && node instanceof Element) {
          if (isNonAxisTransformStyle(getComputedStyle(node))) return true;
          node = composedParentOf(node);
        }
        return false;
      };
      const getCumulativeLinearMatrix = (el) => {
        if (typeof DOMMatrix === "undefined") return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, inverse: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }) };
        const chain = [];
        let node = el;
        while (node && node instanceof Element) {
          chain.push(node);
          node = composedParentOf(node);
        }
        chain.reverse();
        let M = new DOMMatrix();
        for (const n of chain) {
          const ncs = getComputedStyle(n);
          try {
            if (ncs.rotate && ncs.rotate !== "none" && ncs.rotate !== "0deg") {
              const rToks = ncs.rotate.trim().split(/\\s+/);
              let rm = null;
              if (rToks.length === 1) rm = new DOMMatrix("rotate(" + rToks[0] + ")");
              else if (rToks.length === 2) rm = new DOMMatrix("rotate" + rToks[0].toUpperCase() + "(" + rToks[1] + ")");
              else if (rToks.length === 4) rm = new DOMMatrix("rotate3d(" + rToks.join(",") + ")");
              if (rm) {
                rm.e = 0; rm.f = 0;
                M = M.multiply(rm);
              }
            }
            if (ncs.scale && ncs.scale !== "none") {
              const sToks = ncs.scale.trim().split(/\\s+/).map(Number);
              if (Number.isFinite(sToks[0])) {
                M = M.multiply(new DOMMatrix().scale(sToks[0], Number.isFinite(sToks[1]) ? sToks[1] : sToks[0]));
              }
            }
            if (ncs.transform && ncs.transform !== "none") {
              const tm = new DOMMatrix(ncs.transform);
              tm.e = 0; tm.f = 0;
              M = M.multiply(tm);
            }
          } catch {}
        }
        M.e = 0; M.f = 0;
        return M;
      };
      const panelNeedsScanlines = panelHasClipPath || hasNonAxisTransform(panel);
      const withAncestorsUnclipped = (targets, fn, axis = "both") => {
        const saved = [];
        const discreteClipProps = ["overflow", "overflow-x", "overflow-y", "contain", "content-visibility"];
        try {
          for (const { el, cs } of targets) {
            if (!(el instanceof HTMLElement)) continue;
            const entry = {
              el,
              cs,
              prevStyleAttr: el.getAttribute("style"),
              prevTransformVal: el.style.getPropertyValue("transform"),
              prevTransformPrio: el.style.getPropertyPriority("transform"),
              prevTranslateVal: el.style.getPropertyValue("translate"),
              prevTranslatePrio: el.style.getPropertyPriority("translate"),
              prevOverflowXVal: el.style.getPropertyValue("overflow-x"),
              prevOverflowXPrio: el.style.getPropertyPriority("overflow-x"),
              prevOverflowYVal: el.style.getPropertyValue("overflow-y"),
              prevOverflowYPrio: el.style.getPropertyPriority("overflow-y"),
              prevContainVal: el.style.getPropertyValue("contain"),
              prevContainPrio: el.style.getPropertyPriority("contain"),
              prevContentVisVal: el.style.getPropertyValue("content-visibility"),
              prevContentVisPrio: el.style.getPropertyPriority("content-visibility"),
              prevScrollLeft: el.scrollLeft,
              prevScrollTop: el.scrollTop,
              origTransform: cs.transform && cs.transform !== "none" ? cs.transform : "",
              unclipAnims: [],
              unclipScrubbed: [],
              sheetOverride: null,
              sheetExcludedProps: [],
              shiftAnim: null,
              mutatedInlineStyle: false,
              usedImportantTransform: false,
              usedImportantTranslate: false,
              suppressedDiscreteProps: [],
            };
            saved.push(entry);
            const needsOverflow = cs.overflowX !== "visible" || cs.overflowY !== "visible";
            const needsContentVis = cs.contentVisibility === "auto";
            const needsContain = (cs.contain || "").split(" ").some((t) => t === "paint" || t === "content" || t === "strict");
            const nextContainVal = needsContain
              ? (() => {
                  const cVal = cs.contain.trim();
                  return cVal === "strict"
                    ? "size layout style"
                    : cVal === "content"
                      ? "layout style"
                      : Array.from(new Set(cVal.split(/\\s+/).map((t) => (t === "paint" ? "layout" : t)).filter(Boolean))).join(" ") || "none";
                })()
              : "";
            const preUnclipRect = (needsOverflow && (entry.prevScrollLeft || entry.prevScrollTop)) ? panel.getBoundingClientRect() : null;
            const allowDiscrete = (cs.transitionBehavior || "").includes("allow-discrete");
            const hasInlineImpTrans =
              el.style.getPropertyPriority("transition-property") === "important" ||
              el.style.getPropertyPriority("transition") === "important";
            const ensureSheet = () => {
              if (!entry.sheetOverride) entry.sheetOverride = createAdoptedOverride(el);
              return entry.sheetOverride;
            };
            const applySheetProps = (propVals, excludedProps) => {
              if (allowDiscrete && hasInlineImpTrans && excludedProps.length > 0) return false;
              const sheet = ensureSheet();
              if (!sheet) return false;
              for (const p of excludedProps) {
                if (!entry.sheetExcludedProps.includes(p)) entry.sheetExcludedProps.push(p);
              }
              const supVal =
                allowDiscrete && entry.sheetExcludedProps.length > 0
                  ? buildSuppressedTransitionPropValue(el, cs, entry.sheetExcludedProps)
                  : undefined;
              let ok = true;
              for (const [k, v] of propVals) {
                if (!sheet.set(k, v, supVal)) {
                  ok = false;
                  break;
                }
              }
              return ok;
            };
            const removeSheetProps = (propNames) => {
              if (!entry.sheetOverride) return;
              for (const k of propNames) entry.sheetOverride.remove(k);
            };
            const hasVScrollbar =
              el.offsetWidth - el.clientWidth - parseFloat(cs.borderLeftWidth || "0") - parseFloat(cs.borderRightWidth || "0") > 1;
            const hasHScrollbar =
              el.offsetHeight - el.clientHeight - parseFloat(cs.borderTopWidth || "0") - parseFloat(cs.borderBottomWidth || "0") > 1;
            const captureChainGeom = () => {
              const nodes = [panel];
              let cn = composedParentOf(panel);
              while (cn && cn !== el && cn instanceof Element) {
                nodes.push(cn);
                cn = composedParentOf(cn);
              }
              return nodes.map((n) => {
                const ncs = getComputedStyle(n);
                const r = n.getBoundingClientRect();
                return {
                  n,
                  clipPath: ncs.clipPath || "none",
                  overflowX: ncs.overflowX,
                  overflowY: ncs.overflowY,
                  contain: ncs.contain || "none",
                  contentVisibility: ncs.contentVisibility || "visible",
                  maskImage: ncs.maskImage || ncs.webkitMaskImage || "none",
                  paddingTop: ncs.paddingTop,
                  paddingRight: ncs.paddingRight,
                  paddingBottom: ncs.paddingBottom,
                  paddingLeft: ncs.paddingLeft,
                  borderTopWidth: ncs.borderTopWidth,
                  borderRightWidth: ncs.borderRightWidth,
                  borderBottomWidth: ncs.borderBottomWidth,
                  borderLeftWidth: ncs.borderLeftWidth,
                  transform: ncs.transform || "none",
                  translate: ncs.translate || "none",
                  scale: ncs.scale || "none",
                  rotate: ncs.rotate || "none",
                  top: r.top,
                  left: r.left,
                  width: r.width,
                  height: r.height,
                };
              });
            };
            const chainGeomChanged = (snap) => {
              if (!snap) return false;
              const checkPos = !entry.prevScrollLeft && !entry.prevScrollTop && !hasVScrollbar && !hasHScrollbar;
              for (const s of snap) {
                const ncs = getComputedStyle(s.n);
                if (
                  (ncs.clipPath || "none") !== s.clipPath ||
                  ncs.overflowX !== s.overflowX ||
                  ncs.overflowY !== s.overflowY ||
                  (ncs.contain || "none") !== s.contain ||
                  (ncs.contentVisibility || "visible") !== s.contentVisibility ||
                  (ncs.maskImage || ncs.webkitMaskImage || "none") !== s.maskImage ||
                  ncs.paddingTop !== s.paddingTop ||
                  ncs.paddingRight !== s.paddingRight ||
                  ncs.paddingBottom !== s.paddingBottom ||
                  ncs.paddingLeft !== s.paddingLeft ||
                  ncs.borderTopWidth !== s.borderTopWidth ||
                  ncs.borderRightWidth !== s.borderRightWidth ||
                  ncs.borderBottomWidth !== s.borderBottomWidth ||
                  ncs.borderLeftWidth !== s.borderLeftWidth ||
                  (ncs.transform || "none") !== s.transform ||
                  (ncs.translate || "none") !== s.translate ||
                  (ncs.scale || "none") !== s.scale ||
                  (ncs.rotate || "none") !== s.rotate
                ) {
                  return true;
                }
                const r = s.n.getBoundingClientRect();
                if (!hasVScrollbar && Math.abs(r.width - s.width) > 0.5) return true;
                if (!hasHScrollbar && Math.abs(r.height - s.height) > 0.5) return true;
                if (checkPos && (Math.abs(r.top - s.top) > 0.5 || Math.abs(r.left - s.left) > 0.5)) return true;
              }
              return false;
            };
            const activePropSet = new Set();
            try {
              for (const a of el.getAnimations()) {
                if (a.playState !== "idle" && a.playState !== "finished" && a.transitionProperty) {
                  activePropSet.add(a.transitionProperty);
                }
              }
            } catch {}

            if (needsOverflow) {
              const hasActiveOx = activePropSet.has("overflow") || activePropSet.has("overflow-x");
              const hasActiveOy = activePropSet.has("overflow") || activePropSet.has("overflow-y");
              const hasActiveOv = hasActiveOx || hasActiveOy;
              const ovDone = () => {
                const c = getComputedStyle(el);
                return c.overflowX === "visible" && c.overflowY === "visible";
              };
              let done = false;
              if ((allowDiscrete || hasActiveOv) && typeof el.animate === "function") {
                let anim = null;
                try {
                  anim = el.animate(
                    [{ overflowX: "visible", overflowY: "visible" }, { overflowX: "visible", overflowY: "visible" }],
                    { duration: 1, fill: "forwards" },
                  );
                  if (ovDone()) {
                    entry.unclipAnims.push(anim);
                    done = true;
                  } else {
                    try { anim.cancel(); } catch {}
                  }
                } catch {
                  if (anim) { try { anim.cancel(); } catch {} }
                }
              }
              if (!done && hasActiveOv) {
                if (hasActiveOx && hasActiveOy) {
                  const scrubbed = tryScrubDiscreteTransitions(el, ["overflow", "overflow-x", "overflow-y"], ovDone);
                  if (scrubbed) {
                    entry.unclipScrubbed.push(...scrubbed);
                    done = true;
                  }
                } else {
                  // Only one overflow axis is actively transitioning (e.g. static overflow-x: clip + transitioning
                  // overflow-y: visible -> hidden !important). Hold the static axis at "visible" while scrubbing
                  // the active axis so CSS's coupled overflow-x/overflow-y computation resolves both to "visible".
                  const staticAxis = hasActiveOx ? "overflow-y" : "overflow-x";
                  const staticCamel = hasActiveOx ? "overflowY" : "overflowX";
                  const activeProps = hasActiveOx ? ["overflow", "overflow-x"] : ["overflow", "overflow-y"];
                  if (typeof el.animate === "function") {
                    let staticAnim = null;
                    try {
                      staticAnim = el.animate([{ [staticCamel]: "visible" }, { [staticCamel]: "visible" }], { duration: 1, fill: "forwards" });
                      const scrubbed = tryScrubDiscreteTransitions(el, activeProps, ovDone);
                      if (scrubbed) {
                        entry.unclipAnims.push(staticAnim);
                        entry.unclipScrubbed.push(...scrubbed);
                        done = true;
                      } else {
                        try { staticAnim.cancel(); } catch {}
                      }
                    } catch {
                      if (staticAnim) { try { staticAnim.cancel(); } catch {} }
                    }
                  }
                  if (!done) {
                    if (applySheetProps([[staticAxis, "visible"]], [staticAxis])) {
                      const scrubbed = tryScrubDiscreteTransitions(el, activeProps, ovDone);
                      if (scrubbed) {
                        entry.unclipScrubbed.push(...scrubbed);
                        done = true;
                      } else {
                        removeSheetProps([staticAxis]);
                      }
                    }
                  }
                  if (!done) {
                    // Prefer scrubbing the active axis alone (zero inline style mutation) when the static axis
                    // is overflow-*: clip !important (e.g. inline style="overflow-x: clip !important" or stylesheet
                    // clip !important paired with transitioning overflow-y: visible -> hidden !important).
                    const activeAxisDone = () => {
                      const c = getComputedStyle(el);
                      return (hasActiveOx ? c.overflowX === "visible" : true) && (hasActiveOy ? c.overflowY === "visible" : true);
                    };
                    const scrubbed = tryScrubDiscreteTransitions(el, activeProps, activeAxisDone);
                    if (scrubbed) {
                      entry.unclipScrubbed.push(...scrubbed);
                      done = true;
                    }
                  }
                  if (!done) {
                    const prevStaticVal = el.style.getPropertyValue(staticAxis);
                    const prevStaticPrio = el.style.getPropertyPriority(staticAxis);
                    if (prevStaticPrio === "important") {
                      const preGeom = captureChainGeom();
                      entry.mutatedInlineStyle = true;
                      const didSup = allowDiscrete && suppressTransitionProps(el, cs, [staticAxis]);
                      if (didSup && !entry.suppressedDiscreteProps.includes(staticAxis)) entry.suppressedDiscreteProps.push(staticAxis);
                      el.style.setProperty(staticAxis, "visible", "important");
                      if (chainGeomChanged(preGeom)) {
                        if (didSup) {
                          if (prevStaticVal) el.style.setProperty(staticAxis, prevStaticVal, prevStaticPrio);
                          else el.style.removeProperty(staticAxis);
                          void getComputedStyle(el).overflowX;
                        }
                        restoreStyleAttrClean(el, entry.prevStyleAttr);
                        entry.mutatedInlineStyle = false;
                      } else {
                        const scrubbed = tryScrubDiscreteTransitions(el, activeProps, ovDone);
                        if (scrubbed) {
                          entry.unclipScrubbed.push(...scrubbed);
                          done = true;
                        } else {
                          restoreStyleAttrClean(el, entry.prevStyleAttr);
                          entry.mutatedInlineStyle = false;
                        }
                      }
                    }
                  }
                }
              }
              if (!done && !hasActiveOv) {
                const elRect = el.getBoundingClientRect();
                const panelWithinX = panelRect.left >= elRect.left - 1 && panelRect.right <= elRect.right + 1;
                const panelWithinY = panelRect.top >= elRect.top - 1 && panelRect.bottom <= elRect.bottom + 1;
                const ovEffectiveDone = () => {
                  const c = getComputedStyle(el);
                  if (axis === "y") return c.overflowY === "visible";
                  if (axis === "x") return c.overflowX === "visible";
                  const xOk = c.overflowX === "visible" || (c.overflowX === "clip" && panelWithinX);
                  const yOk = c.overflowY === "visible" || (c.overflowY === "clip" && panelWithinY);
                  return xOk && yOk;
                };
                const sheetAxes =
                  axis === "y" && el.style.getPropertyPriority("overflow-x") === "important"
                    ? [["overflow-y", "visible"]]
                    : axis === "x" && el.style.getPropertyPriority("overflow-y") === "important"
                      ? [["overflow-x", "visible"]]
                      : [["overflow-x", "visible"], ["overflow-y", "visible"]];
                const sheetExcl =
                  sheetAxes.length === 1
                    ? ["overflow", sheetAxes[0][0]]
                    : ["overflow", "overflow-x", "overflow-y"];
                if (applySheetProps(sheetAxes, sheetExcl) && ovEffectiveDone()) {
                  done = true;
                } else {
                  removeSheetProps(sheetAxes.map((a) => a[0]));
                }
              }
              if (!done && !hasActiveOv) {
                const preGeom = captureChainGeom();
                entry.mutatedInlineStyle = true;
                const didSup = allowDiscrete && suppressTransitionProps(el, cs, ["overflow", "overflow-x", "overflow-y"]);
                if (didSup) {
                  for (const p of ["overflow", "overflow-x", "overflow-y"]) {
                    if (!entry.suppressedDiscreteProps.includes(p)) entry.suppressedDiscreteProps.push(p);
                  }
                }
                el.style.setProperty("overflow-x", "visible", "important");
                el.style.setProperty("overflow-y", "visible", "important");
                if (chainGeomChanged(preGeom)) {
                  if (didSup) {
                    if (entry.prevOverflowXVal) el.style.setProperty("overflow-x", entry.prevOverflowXVal, entry.prevOverflowXPrio);
                    else el.style.removeProperty("overflow-x");
                    if (entry.prevOverflowYVal) el.style.setProperty("overflow-y", entry.prevOverflowYVal, entry.prevOverflowYPrio);
                    else el.style.removeProperty("overflow-y");
                    void getComputedStyle(el).overflowX;
                  }
                  restoreStyleAttrClean(el, entry.prevStyleAttr);
                  entry.mutatedInlineStyle = false;
                }
              }
            }
            if (needsContentVis) {
              const hasActiveCv = activePropSet.has("content-visibility");
              const cvDone = () => getComputedStyle(el).contentVisibility === "visible";
              let done = false;
              if (hasActiveCv) {
                const scrubbed = tryScrubDiscreteTransitions(el, ["content-visibility"], cvDone);
                if (scrubbed) {
                  entry.unclipScrubbed.push(...scrubbed);
                  done = true;
                }
              } else {
                // Prefer adoptedStyleSheets over WAAPI for static content-visibility: auto because
                // WebKit WAAPI contentVisibility breaks subtree hit-testing and inline style triggers [style]/MutationObserver.
                if (applySheetProps([["content-visibility", "visible"]], ["content-visibility"]) && cvDone()) {
                  done = true;
                } else {
                  removeSheetProps(["content-visibility"]);
                }
                if (!done) {
                  const preGeom = captureChainGeom();
                  entry.mutatedInlineStyle = true;
                  const didSup = allowDiscrete && suppressTransitionProps(el, cs, ["content-visibility"]);
                  if (didSup && !entry.suppressedDiscreteProps.includes("content-visibility")) entry.suppressedDiscreteProps.push("content-visibility");
                  el.style.setProperty("content-visibility", "visible", "important");
                  if (chainGeomChanged(preGeom)) {
                    if (didSup) {
                      if (entry.prevContentVisVal) el.style.setProperty("content-visibility", entry.prevContentVisVal, entry.prevContentVisPrio);
                      else el.style.removeProperty("content-visibility");
                      void getComputedStyle(el).contentVisibility;
                    }
                    restoreStyleAttrClean(el, entry.prevStyleAttr);
                    entry.mutatedInlineStyle = false;
                  }
                }
              }
            }
            if (needsContain) {
              const hasActiveContain = activePropSet.has("contain");
              const containDone = () => !(getComputedStyle(el).contain || "").split(" ").some((t) => t === "paint" || t === "content" || t === "strict");
              let done = false;
              if (hasActiveContain) {
                const scrubbed = tryScrubDiscreteTransitions(el, ["contain"], containDone);
                if (scrubbed) {
                  entry.unclipScrubbed.push(...scrubbed);
                  done = true;
                }
              } else {
                // contain is non-animatable; use adoptedStyleSheets so el's style attribute is untouched
                // (zero MutationObserver records and zero [style] selector transition side effects).
                if (applySheetProps([["contain", nextContainVal]], ["contain"]) && containDone()) {
                  done = true;
                } else {
                  removeSheetProps(["contain"]);
                }
                if (!done) {
                  const preGeom = captureChainGeom();
                  entry.mutatedInlineStyle = true;
                  const didSup = allowDiscrete && suppressTransitionProps(el, cs, ["contain"]);
                  if (didSup && !entry.suppressedDiscreteProps.includes("contain")) entry.suppressedDiscreteProps.push("contain");
                  el.style.setProperty("contain", nextContainVal, "important");
                  if (chainGeomChanged(preGeom)) {
                    if (didSup) {
                      if (entry.prevContainVal) el.style.setProperty("contain", entry.prevContainVal, entry.prevContainPrio);
                      else el.style.removeProperty("contain");
                      void getComputedStyle(el).contain;
                    }
                    restoreStyleAttrClean(el, entry.prevStyleAttr);
                    entry.mutatedInlineStyle = false;
                  }
                }
              }
            }
            if (needsOverflow && preUnclipRect) {
                // Flush overflow layout change before starting WAAPI shift so Firefox preserves any active
                // transform CSSTransition object identity and currentTime without firing transitioncancel.
                void el.getBoundingClientRect();
                const postUnclipRect = panel.getBoundingClientRect();
                const needDx = preUnclipRect.left - postUnclipRect.left;
                const needDy = preUnclipRect.top - postUnclipRect.top;
                const isRestored = (r) =>
                  Math.abs(r.top - preUnclipRect.top) <= 1 && Math.abs(r.left - preUnclipRect.left) <= 1;
                if (!isRestored(postUnclipRect)) {
                  const parentM = getCumulativeLinearMatrix(composedParentOf(el));
                  const pDet = parentM.a * parentM.d - parentM.b * parentM.c;
                  const parentInv = Math.abs(pDet) > 1e-6 ? parentM.inverse() : { a: 1, b: 0, c: 0, d: 1 };
                  const localNeedDx = parentInv.a * needDx + parentInv.c * needDy;
                  const localNeedDy = parentInv.b * needDx + parentInv.d * needDy;
                  const shift = "translate(" + (-entry.prevScrollLeft) + "px, " + (-entry.prevScrollTop) + "px)";
                  const nextTransform = entry.origTransform ? entry.origTransform + " " + shift : shift;
                  let shiftedOk = false;
                  if (typeof el.animate === "function") {
                    // Tier 1: WAAPI individual translate (composite: add) mapped into el's parent local space.
                    // Bypasses transform: !important and outer scale/rotation without disturbing active transform transitions.
                    try {
                      entry.shiftAnim = el.animate(
                        [{ translate: localNeedDx + "px " + localNeedDy + "px" }, { translate: localNeedDx + "px " + localNeedDy + "px" }],
                        { duration: 1, fill: "forwards", composite: "add" },
                      );
                      shiftedOk = isRestored(panel.getBoundingClientRect());
                    } catch {
                      shiftedOk = false;
                    }
                    if (!shiftedOk) {
                      if (entry.shiftAnim) {
                        try { entry.shiftAnim.cancel(); } catch {}
                        entry.shiftAnim = null;
                      }
                      // Tier 2: WAAPI transform in el's local coordinate space.
                      entry.shiftAnim = el.animate(
                        [{ transform: nextTransform }, { transform: nextTransform }],
                        { duration: 1, fill: "forwards" },
                      );
                      shiftedOk = isRestored(panel.getBoundingClientRect());
                      if (!shiftedOk) {
                        try { entry.shiftAnim.cancel(); } catch {}
                        entry.shiftAnim = null;
                      }
                    }
                  }
                  if (!shiftedOk) {
                    const activeTransProps = [];
                    try {
                      for (const anim of el.getAnimations()) {
                        if (anim.playState !== "idle" && anim.playState !== "finished" && anim.transitionProperty) {
                          activeTransProps.push(anim.transitionProperty);
                        }
                      }
                    } catch {}
                    if (!activeTransProps.includes("translate")) {
                      // Tier 3a: inline translate !important (never cancels an active transform transition).
                      let baseTx = 0;
                      let baseTy = 0;
                      const tStr = (cs.translate || "none").trim();
                      if (tStr !== "none") {
                        const tToks = tStr.split(/\\s+/);
                        if (tToks[0] && tToks[0].endsWith("px")) baseTx = parseFloat(tToks[0]) || 0;
                        if (tToks[1] && tToks[1].endsWith("px")) baseTy = parseFloat(tToks[1]) || 0;
                      }
                      entry.usedImportantTranslate = true;
                      suppressTransitionProps(
                        el,
                        cs,
                        [...entry.suppressedDiscreteProps, "translate"],
                      );
                      el.style.setProperty("translate", (baseTx + localNeedDx) + "px " + (baseTy + localNeedDy) + "px", "important");
                      void getComputedStyle(el).translate;
                      shiftedOk = isRestored(panel.getBoundingClientRect());
                    }
                    if (!shiftedOk && !activeTransProps.includes("transform")) {
                      // Tier 3b: inline transform !important fallback when transform is not actively transitioning.
                      entry.usedImportantTransform = true;
                      suppressTransitionProps(
                        el,
                        cs,
                        [
                          ...entry.suppressedDiscreteProps,
                          ...(entry.usedImportantTranslate ? ["translate"] : []),
                          "transform",
                        ],
                      );
                      el.style.setProperty("transform", nextTransform, "important");
                      void getComputedStyle(el).transform;
                      shiftedOk = isRestored(panel.getBoundingClientRect());
                    }
                    if (!shiftedOk && typeof panel.animate === "function") {
                      // Tier 3c: shift panel via WAAPI translate so active !important transitions on el stay untouched.
                      const pParentM = getCumulativeLinearMatrix(composedParentOf(panel));
                      const ppDet = pParentM.a * pParentM.d - pParentM.b * pParentM.c;
                      const ppInv = Math.abs(ppDet) > 1e-6 ? pParentM.inverse() : { a: 1, b: 0, c: 0, d: 1 };
                      const curPR = panel.getBoundingClientRect();
                      const remDx = preUnclipRect.left - curPR.left;
                      const remDy = preUnclipRect.top - curPR.top;
                      const pDx = ppInv.a * remDx + ppInv.c * remDy;
                      const pDy = ppInv.b * remDx + ppInv.d * remDy;
                      entry.shiftAnim = panel.animate(
                        [{ translate: pDx + "px " + pDy + "px" }, { translate: pDx + "px " + pDy + "px" }],
                        { duration: 1, fill: "forwards", composite: "add" },
                      );
                    }
                  }
                }
            }
          }
          return fn();
        } finally {
          for (let i = saved.length - 1; i >= 0; i--) {
            const {
              el, cs, prevStyleAttr,
              prevTransformVal, prevTransformPrio,
              prevTranslateVal, prevTranslatePrio,
              prevOverflowXVal, prevOverflowXPrio,
              prevOverflowYVal, prevOverflowYPrio,
              prevContainVal, prevContainPrio,
              prevContentVisVal, prevContentVisPrio,
              prevScrollLeft, prevScrollTop,
              unclipAnims, unclipScrubbed, sheetOverride, shiftAnim, mutatedInlineStyle, usedImportantTransform, usedImportantTranslate, suppressedDiscreteProps,
            } = saved[i];
            if (shiftAnim) {
              try { shiftAnim.cancel(); } catch {}
            }
            for (let j = unclipAnims.length - 1; j >= 0; j--) {
              try { unclipAnims[j].cancel(); } catch {}
            }
            if (unclipScrubbed.length > 0) {
              try { restoreScrubbedTransitions(unclipScrubbed); } catch {}
              try { void getComputedStyle(el).overflowX; } catch {}
            }
            if (sheetOverride) {
              try { sheetOverride.restore(); } catch {}
            }
            const hasSuppressedDiscrete = suppressedDiscreteProps.length > 0;
            if (usedImportantTransform || usedImportantTranslate || hasSuppressedDiscrete) {
              try {
                const ex = [
                  ...suppressedDiscreteProps,
                  ...(usedImportantTranslate ? ["translate"] : []),
                  ...(usedImportantTransform ? ["transform"] : []),
                ];
                suppressTransitionProps(el, cs, ex);
                if (usedImportantTranslate) {
                  if (prevTranslateVal) el.style.setProperty("translate", prevTranslateVal, prevTranslatePrio);
                  else el.style.removeProperty("translate");
                  try { void getComputedStyle(el).translate; } catch {}
                }
                if (usedImportantTransform) {
                  if (prevTransformVal) el.style.setProperty("transform", prevTransformVal, prevTransformPrio);
                  else el.style.removeProperty("transform");
                  try { void getComputedStyle(el).transform; } catch {}
                }
                if (hasSuppressedDiscrete) {
                  if (prevOverflowXVal) el.style.setProperty("overflow-x", prevOverflowXVal, prevOverflowXPrio);
                  else el.style.removeProperty("overflow-x");
                  if (prevOverflowYVal) el.style.setProperty("overflow-y", prevOverflowYVal, prevOverflowYPrio);
                  else el.style.removeProperty("overflow-y");
                  if (prevContainVal) el.style.setProperty("contain", prevContainVal, prevContainPrio);
                  else el.style.removeProperty("contain");
                  if (prevContentVisVal) el.style.setProperty("content-visibility", prevContentVisVal, prevContentVisPrio);
                  else el.style.removeProperty("content-visibility");
                  try { void getComputedStyle(el).overflowX; } catch {}
                }
              } catch {}
            }
            if (mutatedInlineStyle || usedImportantTransform || usedImportantTranslate || hasSuppressedDiscrete) {
              try { restoreStyleAttrClean(el, prevStyleAttr); } catch {}
            }
            try {
              if (prevScrollLeft) el.scrollLeft = prevScrollLeft;
              if (prevScrollTop) el.scrollTop = prevScrollTop;
              if (prevScrollLeft || prevScrollTop) void el.getBoundingClientRect();
            } catch {}
          }
        }
      };
      // Chromium paints the overflow-clip-margin area of a transformed clipper but sends no clicks there, so
      // hit tests alone would call those pixels lost. Return a switch between the page's own clipping and a
      // clip-path with the painted edge, which Chromium hit-tests as it paints.
      const addPaintedClip = (el) => {
        const cs = getComputedStyle(el);
        if (cs.display === "inline" || cs.display === "contents" || (cs.contentVisibility && cs.contentVisibility !== "visible")) return;
        const info = resolveOverflowClipInfo(el, cs);
        if (!info.useOcmX || (info.padL === info.bL && info.padT === info.bT && info.padR === info.ancW - info.bR && info.padB === info.ancH - info.bB)) return;
        const isTransform = /^(?:-webkit-)?(?:transform|perspective)$|^(?:translate|rotate|scale)$/;
        const transformed = [cs.transform, cs.translate, cs.rotate, cs.scale, cs.perspective].some((v) => v && v !== "none") ||
          (cs.willChange || "").split(",").some((v) => isTransform.test(v.trim())) ||
          el.getAnimations().some((a) => a.effect?.getKeyframes?.().some((k) => Object.keys(k).some((name) => isTransform.test(name))));
        // A mask really hides the area. An own clip-path cannot be replaced.
        if (!transformed || [cs.clipPath, cs.maskImage, cs.webkitMaskImage].some((v) => v && v !== "none")) return;
        const props = ["overflow", "overflow-x", "overflow-y", "contain", "clip-path"];
        const [top, right, bottom, left] = [info.padT, info.ancW - info.padR, info.ancH - info.padB, info.padL];
        // Chromium takes the corners of the padding box and moves them with the edge. Growth is damped for small radii, as for shadows.
        const radius = (value, size, border, edge) => {
          const r = Math.max(0, (parseFloat(value) || 0) * (value.endsWith("%") ? size / 100 : 1) - border);
          const grow = border - edge;
          if (r === 0 || grow <= 0) return Math.max(0, r + Math.min(0, grow));
          return r + grow * (r < grow ? 1 + (r / grow - 1) ** 3 : 1);
        };
        const { bL, bR, bT, bB } = info;
        const corners = [[cs.borderTopLeftRadius, bL, left, bT, top], [cs.borderTopRightRadius, bR, right, bT, top],
          [cs.borderBottomRightRadius, bR, right, bB, bottom], [cs.borderBottomLeftRadius, bL, left, bB, bottom]].map(([value, bx, x, by, y]) => {
          const [h, v = h] = value.split(" ");
          return [radius(h, info.ancW, bx, x), radius(v, info.ancH, by, y)];
        });
        const px = (values) => values.map((v) => v + "px").join(" ");
        const shape = "inset(" + px([top, right, bottom, left]) + " round " + px(corners.map((c) => c[0])) + " / " + px(corners.map((c) => c[1])) + ")";
        const contain = { strict: "size layout style", content: "layout style" }[cs.contain] || (cs.contain || "none").replace("paint", "layout");
        let override = null;
        const showNative = () => { override?.restore(); override = null; };
        const showPainted = () => {
          if (override) return true;
          const boxes = () => [el, panel].map((node) => node.getBoundingClientRect()).flatMap((r) => [r.left, r.top, r.right, r.bottom]);
          const before = boxes();
          override = createAdoptedOverride(el);
          if (!override) return false;
          const quiet = (cs.transitionBehavior || "").includes("allow-discrete") ? buildSuppressedTransitionPropValue(el, cs, props) : null;
          const set = override.set("overflow", "visible", quiet) && override.set("contain", contain) && override.set("clip-path", shape);
          if (set && cs.overflowX === "visible" && cs.overflowY === "visible" && !hasPaintContain(cs) && cs.clipPath !== "none" &&
            boxes().every((v, i) => Math.abs(v - before[i]) < 0.5)) return true;
          showNative();
          return false;
        };
        // Known to the cleanup before the page changes.
        paintedClips.push({ el, showNative, showPainted });
        if (!showPainted()) paintedClips.pop();
      };
      let ancestorClipped = false;
      if (!inTopLayer(panel)) {
        const startEl = posEl !== panel && inTopLayer(posEl) ? panel : posEl;
        for (let el = composedParentOf(startEl); IS_BLINK_ENGINE && el && el !== document.body && el !== document.documentElement; el = composedParentOf(el)) {
          addPaintedClip(el);
          if (inTopLayer(el)) break;
        }
        let position = getComputedStyle(startEl).position;
        let cur = composedParentOf(startEl);
        const visitedClippers = [];
        const clampMid = (lo, hi, a, b) => {
          if (hi <= lo) return (lo + hi) / 2;
          const start = Math.max(lo, a);
          const end = Math.min(hi, b);
          const v = start < end ? (start + end) / 2 : (lo + hi) / 2;
          return Math.max(lo, Math.min(hi, v));
        };
        while (cur && cur !== document.body && cur !== document.documentElement) {
          const paintedClip = paintedClips.find((clip) => clip.el === cur);
          paintedClip?.showNative();
          const cst = getComputedStyle(cur);
          const fixedCb =
            createsFixedContainingBlock(cst) ||
            (cst.display !== "contents" && cst.display !== "inline" && cst.transformStyle === "preserve-3d");
          // A positioned wrapper can itself escape ancestors above its containing block.
          const contained = fixedCb || (position !== "fixed" &&
            (position !== "absolute" || (cst.display !== "contents" && cst.position !== "static")));
          if (contained && cst.display !== "contents") position = cst.position;
          if (contained && cst.display !== "inline" && cst.display !== "contents") {
            const paintContain = hasPaintContain(cst);
            const { overflowX, overflowY } = cst;
            // A hidden axis computes the opposite visible axis to auto. Disclosures can scroll there.
            const clipsX = paintContain || overflowX === "hidden" || overflowX === "clip" ||
              (!isInFlowDisclosure && overflowX === "auto" && overflowY === "hidden");
            const clipsY = paintContain || overflowY === "hidden" || overflowY === "clip" ||
              (!isInFlowDisclosure && overflowY === "auto" && overflowX === "hidden");
            if (clipsX || clipsY) {
              const cRect = cur.getBoundingClientRect();
              // Compute overflow-clip-margin on untransformed dimensions, then apply live scale once.
              const ocm = resolveOverflowClipInfo(cur, cst);
              const scaleX = ocm.ancW > 0 ? cRect.width / ocm.ancW : 1;
              const scaleY = ocm.ancH > 0 ? cRect.height / ocm.ancH : 1;
              const padLeft = cRect.left + ocm.bL * scaleX;
              const padRight = cRect.right - ocm.bR * scaleX;
              const padTop = cRect.top + ocm.bT * scaleY;
              const padBottom = cRect.bottom - ocm.bB * scaleY;
              const ocmLeft = cRect.left + ocm.padL * scaleX;
              const ocmRight = cRect.left + ocm.padR * scaleX;
              const ocmTop = cRect.top + ocm.padT * scaleY;
              const ocmBottom = cRect.top + ocm.padB * scaleY;
              const left = Math.max(0, panelRect.left + 1);
              const right = Math.min(window.innerWidth - 1, panelRect.right - 1);
              const top = Math.max(0, panelRect.top + 1);
              const bottom = Math.min(window.innerHeight - 1, panelRect.bottom - 1);
              if (left > right || top > bottom) break;
              const midX = clampMid(left, right, clipsX ? padLeft : -Infinity, clipsX ? padRight : Infinity);
              const midY = clampMid(top, bottom, clipsY ? padTop : -Infinity, clipsY ? padBottom : Infinity);
              const untransformed =
                Math.abs(scaleX - 1) < 0.01 &&
                Math.abs(scaleY - 1) < 0.01 &&
                (cst.transform === "none" || !cst.transform) &&
                (cst.translate === "none" || !cst.translate) &&
                (cst.rotate === "none" || !cst.rotate) &&
                (cst.scale === "none" || !cst.scale) &&
                (cst.perspective === "none" || !cst.perspective) &&
                (cst.filter === "none" || !cst.filter) &&
                (cst.backdropFilter === "none" || !cst.backdropFilter) &&
                (cst.willChange === "auto" || !cst.willChange) &&
                (cst.clipPath === "none" || !cst.clipPath) &&
                (cst.maskImage === "none" || !cst.maskImage) &&
                (cst.webkitMaskImage === "none" || !cst.webkitMaskImage) &&
                cst.opacity === "1" &&
                (cst.mixBlendMode === "normal" || !cst.mixBlendMode) &&
                (cst.isolation === "auto" || !cst.isolation);
              const getClipPadBox = (el, cs) => {
                const r = el.getBoundingClientRect();
                const info = resolveOverflowClipInfo(el, cs);
                const sx = info.ancW > 0 ? r.width / info.ancW : 1;
                const sy = info.ancH > 0 ? r.height / info.ancH : 1;
                return {
                  left: r.left + info.bL * sx,
                  right: r.right - info.bR * sx,
                  top: r.top + info.bT * sy,
                  bottom: r.bottom - info.bB * sy,
                  ocmLeft: r.left + info.padL * sx,
                  ocmRight: r.left + info.padR * sx,
                  ocmTop: r.top + info.padT * sy,
                  ocmBottom: r.top + info.padB * sy,
                  rect: r,
                };
              };
              const collectChainClippers = (axis = "both", bounds = panelRect) => {
                const mayClipOnAxis = (el, acs) => {
                  const aPaint = hasPaintContain(acs);
                  const aClipsX = aPaint || acs.overflowX !== "visible";
                  const aClipsY = aPaint || acs.overflowY !== "visible";
                  if (!aClipsX && !aClipsY) return false;
                  if (hasNonAxisTransform(el)) return true;
                  const ap = getClipPadBox(el, acs);
                  const clipsYEdge = aClipsY && (ap.bottom < bounds.bottom - 2 || ap.top > bounds.top + 2);
                  const clipsXEdge = aClipsX && (ap.right < bounds.right - 2 || ap.left > bounds.left + 2);
                  if (axis === "y") {
                    const totallyHidesX = aClipsX && (ap.right <= bounds.left + 2 || ap.left >= bounds.right - 2);
                    return clipsYEdge || totallyHidesX;
                  }
                  if (axis === "x") {
                    const totallyHidesY = aClipsY && (ap.bottom <= bounds.top + 2 || ap.top >= bounds.bottom - 2);
                    return clipsXEdge || totallyHidesY;
                  }
                  return clipsYEdge || clipsXEdge;
                };
                const list = [{ el: cur, cs: cst }];
                for (const vc of visitedClippers) {
                  if (mayClipOnAxis(vc.el, vc.cs)) list.push(vc);
                }
                if (inTopLayer(cur)) return list;
                let a = composedParentOf(cur);
                while (a && a !== document.body && a !== document.documentElement) {
                  const acs = getComputedStyle(a);
                  if (mayClipOnAxis(a, acs)) list.push({ el: a, cs: acs });
                  if (inTopLayer(a)) break;
                  a = composedParentOf(a);
                }
                return list;
              };
              const collectOuterClippers = () => {
                const list = [{ el: cur, cs: cst }];
                if (inTopLayer(cur)) return list;
                let a = composedParentOf(cur);
                while (a && a !== document.body && a !== document.documentElement) {
                  const acs = getComputedStyle(a);
                  if (hasPaintContain(acs) || acs.overflowX !== "visible" || acs.overflowY !== "visible") {
                    list.push({ el: a, cs: acs });
                  }
                  if (inTopLayer(a)) break;
                  a = composedParentOf(a);
                }
                return list;
              };
              const curRotated = hasNonAxisTransform(cur);
              let measuredClip = 0;
              if (curRotated) {
                // When cur (or an outer ancestor of cur) has a non-axis transform (rotation/skew),
                // evaluate each of cur's four clip edges along its exact local normal in cur's local frame
                // so perpendicular loss is measured without 1/sin(theta) magnification or cross-edge leakage.
                const curM = getCumulativeLinearMatrix(cur);
                const det = Math.abs(curM.a * curM.d - curM.b * curM.c);
                if (det > 1e-6 && ocm.ancW > 0 && ocm.ancH > 0) {
                  const curInv = curM.inverse();
                  const cx = (cRect.left + cRect.right) / 2;
                  const cy = (cRect.top + cRect.bottom) / 2;
                  const lenX = Math.hypot(curM.a, curM.b);
                  const lenY = Math.hypot(curM.c, curM.d);
                  const normalScaleY = lenX > 0 ? det / lenX : 1;
                  const normalScaleX = lenY > 0 ? det / lenY : 1;
                  const panelCorners = [
                    [panelRect.left, panelRect.top],
                    [panelRect.right, panelRect.top],
                    [panelRect.left, panelRect.bottom],
                    [panelRect.right, panelRect.bottom],
                  ];
                  let pMinLx = Infinity;
                  let pMaxLx = -Infinity;
                  let pMinLy = Infinity;
                  let pMaxLy = -Infinity;
                  for (const [vx, vy] of panelCorners) {
                    const lx = curInv.a * (vx - cx) + curInv.c * (vy - cy);
                    const ly = curInv.b * (vx - cx) + curInv.d * (vy - cy);
                    if (lx < pMinLx) pMinLx = lx;
                    if (lx > pMaxLx) pMaxLx = lx;
                    if (ly < pMinLy) pMinLy = ly;
                    if (ly > pMaxLy) pMaxLy = ly;
                  }
                  const padMinLx = -ocm.ancW / 2 + ocm.bL;
                  const padMaxLx = ocm.ancW / 2 - ocm.bR;
                  const padMinLy = -ocm.ancH / 2 + ocm.bT;
                  const padMaxLy = ocm.ancH / 2 - ocm.bB;
                  const panelCx0 = (panelRect.left + panelRect.right) / 2;
                  const panelCy0 = (panelRect.top + panelRect.bottom) / 2;
                  const measureRotatedEdge = (isY, positiveDir, padEdgeL, paintEdgeL, panelEndL, panelStartL, crossLoL, crossHiL, normalScale) => {
                    const rawOverPx = (positiveDir ? panelEndL - padEdgeL : padEdgeL - panelEndL) * normalScale;
                    if (rawOverPx <= 2) return 0;
                    const toView = (u, v, dx, dy) => {
                      const lx = isY ? u : v;
                      const ly = isY ? v : u;
                      return [cx + dx + curM.a * lx + curM.c * ly, cy + dy + curM.b * lx + curM.d * ly];
                    };
                    const hitLocal = (u, v, dx, dy) => {
                      const [px, py] = toView(u, v, dx, dy);
                      if (px < 0 || py < 0 || px >= window.innerWidth || py >= window.innerHeight) return false;
                      return panelAt(px, py);
                    };
                    const eps = 0.02 / Math.max(0.1, normalScale);
                    const refineLocal = (hitV, missV, u, dx, dy) => {
                      let lo = hitV;
                      let hi = missV;
                      for (let k = 0; k < 20 && Math.abs(hi - lo) > eps; k++) {
                        const mid = (lo + hi) / 2;
                        if (hitLocal(u, mid, dx, dy)) lo = mid;
                        else hi = mid;
                      }
                      return { hit: lo, edge: (lo + hi) / 2 };
                    };
                    const crossSpanL = Math.max(0, crossHiL - crossLoL);
                    const crossScale = isY ? lenX : lenY;
                    const crossSpanPx = crossSpanL * crossScale;
                    const lineCount = Math.min(120, Math.max(9, Math.ceil(crossSpanPx / 8)));
                    const coarseLines = [];
                    for (let i = 0; i < lineCount; i++) {
                      coarseLines.push(crossLoL + (crossSpanL * (i + 0.5)) / lineCount);
                    }
                    for (const f of [0.08, 0.2, 0.35, 0.5, 0.65, 0.8, 0.92]) {
                      coarseLines.push(crossLoL + crossSpanL * f);
                    }
                    const scanRotatedUnclipped = (targets, fine) => withAncestorsUnclipped(targets, () => {
                      const afterRect = panel.getBoundingClientRect();
                      const dx = (afterRect.left + afterRect.right) / 2 - panelCx0;
                      const dy = (afterRect.top + afterRect.bottom) / 2 - panelCy0;
                      let lines = coarseLines;
                      let mainSpacingPx = 8;
                      let maxSteps = 80;
                      if (fine) {
                        const fineCount = Math.min(300, Math.max(lineCount + 1, Math.ceil(crossSpanPx / 2)));
                        lines = [];
                        for (let i = 0; i < fineCount; i++) {
                          lines.push(crossLoL + (crossSpanL * (i + 0.5)) / fineCount);
                        }
                        mainSpacingPx = 3;
                        maxSteps = 120;
                      }
                      const out = [];
                      const startV = positiveDir ? Math.max(panelStartL, padEdgeL) : Math.min(panelStartL, padEdgeL);
                      const endV = panelEndL;
                      if (positiveDir ? endV <= startV : endV >= startV) return out;
                      const spanPx = Math.abs(endV - startV) * normalScale;
                      const steps = Math.min(maxSteps, Math.max(12, Math.ceil(spanPx / mainSpacingPx)));
                      for (const u of lines) {
                        let firstHit = null;
                        let prevMiss = null;
                        let bestHit = null;
                        let firstMissAfter = null;
                        for (let s = 0; s <= steps; s++) {
                          const v = startV + ((endV - startV) * s) / steps;
                          if (hitLocal(u, v, dx, dy)) {
                            if (firstHit === null) {
                              firstHit = v;
                              if (s > 0) prevMiss = startV + ((endV - startV) * (s - 1)) / steps;
                            }
                            bestHit = v;
                            firstMissAfter = null;
                          } else if (bestHit !== null && firstMissAfter === null) {
                            firstMissAfter = v;
                          }
                        }
                        if (bestHit !== null) {
                          let afterHit = bestHit;
                          let afterEnd = bestHit;
                          if (firstMissAfter !== null) {
                            const ref = refineLocal(bestHit, firstMissAfter, u, dx, dy);
                            afterHit = ref.hit;
                            afterEnd = ref.edge;
                          } else {
                            const beyond = endV + (positiveDir ? 1 : -1) / Math.max(0.1, normalScale);
                            if (!hitLocal(u, beyond, dx, dy)) {
                              const ref = refineLocal(bestHit, beyond, u, dx, dy);
                              afterHit = ref.hit;
                              afterEnd = ref.edge;
                            }
                          }
                          let afterStartHit = firstHit;
                          let afterStart = firstHit;
                          if (prevMiss !== null) {
                            const ref = refineLocal(firstHit, prevMiss, u, dx, dy);
                            afterStartHit = ref.hit;
                            afterStart = ref.edge;
                          }
                          out.push({ u, afterStart, afterStartHit, afterEnd, afterHit });
                        }
                      }
                      return out;
                    }, "both");
                    const evalRotatedLoss = (unclipped, otherTargets) => {
                      const stepL = (positiveDir ? 1 : -1) / Math.max(0.1, normalScale);
                      const measured = [];
                      for (const { u, afterStart, afterStartHit, afterEnd, afterHit } of unclipped) {
                        if (hitLocal(u, afterHit, 0, 0)) continue;
                        const nearInside = padEdgeL - stepL;
                        const hasNearInside =
                          (positiveDir ? nearInside >= panelStartL && nearInside < afterHit : nearInside <= panelStartL && nearInside > afterHit) &&
                          hitLocal(u, nearInside, 0, 0);
                        const hasAfterStart =
                          (positiveDir ? afterStartHit < afterHit : afterStartHit > afterHit) &&
                          hitLocal(u, afterStartHit, 0, 0);
                        let beforeEdge = null;
                        if (hasAfterStart || hasNearInside) {
                          const lo = hasAfterStart && hasNearInside
                            ? (positiveDir ? Math.max(afterStartHit, nearInside) : Math.min(afterStartHit, nearInside))
                            : (hasAfterStart ? afterStartHit : nearInside);
                          beforeEdge = refineLocal(lo, afterHit, u, 0, 0).edge;
                        } else if (positiveDir ? afterStartHit < afterHit : afterStartHit > afterHit) {
                          const probeSteps = Math.min(32, Math.max(8, Math.ceil((Math.abs(afterHit - afterStartHit) * normalScale) / 6)));
                          let found = null;
                          for (let s = 1; s < probeSteps; s++) {
                            const v = afterStartHit + ((afterHit - afterStartHit) * s) / probeSteps;
                            if (hitLocal(u, v, 0, 0)) { found = v; break; }
                          }
                          if (found !== null) {
                            beforeEdge = refineLocal(found, afterHit, u, 0, 0).edge;
                          }
                        }
                        if (otherTargets && beforeEdge !== null && ((positiveDir ? padEdgeL - beforeEdge : beforeEdge - padEdgeL) * normalScale > 2)) {
                          continue;
                        }
                        measured.push({ u, afterStart, afterStartHit, afterEnd, afterHit, beforeEdge, preInsideHit: hasNearInside });
                      }
                      let candidates = measured;
                      if (otherTargets && otherTargets.length > 0 && measured.length > 0) {
                        candidates = withAncestorsUnclipped(otherTargets, () => {
                          const afterRect = panel.getBoundingClientRect();
                          const dx = (afterRect.left + afterRect.right) / 2 - panelCx0;
                          const dy = (afterRect.top + afterRect.bottom) / 2 - panelCy0;
                          return measured.filter(({ u, afterStartHit, afterHit, beforeEdge, preInsideHit }) => {
                            if (hitLocal(u, afterHit, dx, dy)) return false;
                            if (!preInsideHit && hitLocal(u, padEdgeL - stepL, dx, dy)) return false;
                            const probeCutoff = beforeEdge !== null ? beforeEdge + 0.5 * stepL : afterStartHit;
                            if (
                              (positiveDir ? probeCutoff <= afterHit : probeCutoff >= afterHit) &&
                              hitLocal(u, probeCutoff, dx, dy)
                            ) {
                              return false;
                            }
                            return true;
                          });
                        });
                      }
                      let maxLossPx = 0;
                      for (const { afterStart, afterEnd, beforeEdge } of candidates) {
                        const hitStart = beforeEdge !== null ? beforeEdge : afterStart;
                        const effectiveStart = !paintedClip ? hitStart : positiveDir ? Math.max(hitStart, paintEdgeL) : Math.min(hitStart, paintEdgeL);
                        const lossPx = (positiveDir ? afterEnd - effectiveStart : effectiveStart - afterEnd) * normalScale;
                        if (lossPx > maxLossPx) maxLossPx = lossPx;
                      }
                      return Math.round(maxLossPx) > 2 ? maxLossPx : 0;
                    };
                    let loss = evalRotatedLoss(scanRotatedUnclipped([{ el: cur, cs: cst }], false), null);
                    if (loss < rawOverPx - 2 && crossSpanPx > 2) {
                      loss = Math.max(loss, evalRotatedLoss(scanRotatedUnclipped([{ el: cur, cs: cst }], true), null));
                    }
                    if (loss === 0) {
                      const allTargets = collectChainClippers("both", panelRect);
                      if (allTargets.length > 1) {
                        loss = evalRotatedLoss(scanRotatedUnclipped(allTargets, false), allTargets.slice(1));
                        if (loss < rawOverPx - 2 && crossSpanPx > 2) {
                          loss = Math.max(loss, evalRotatedLoss(scanRotatedUnclipped(allTargets, true), allTargets.slice(1)));
                        }
                      }
                    }
                    return loss;
                  };
                  if (clipsY) {
                    measuredClip = Math.max(
                      measuredClip,
                      measureRotatedEdge(true, true, padMaxLy, ocm.padB - ocm.ancH / 2, pMaxLy, pMinLy, pMinLx, pMaxLx, normalScaleY),
                      measureRotatedEdge(true, false, padMinLy, ocm.padT - ocm.ancH / 2, pMinLy, pMaxLy, pMinLx, pMaxLx, normalScaleY),
                    );
                  }
                  if (clipsX) {
                    measuredClip = Math.max(
                      measuredClip,
                      measureRotatedEdge(false, true, padMaxLx, ocm.padR - ocm.ancW / 2, pMaxLx, pMinLx, pMinLy, pMaxLy, normalScaleX),
                      measureRotatedEdge(false, false, padMinLx, ocm.padL - ocm.ancW / 2, pMinLx, pMaxLx, pMinLy, pMaxLy, normalScaleX),
                    );
                  }
                }
              } else if (panelNeedsScanlines) {
                // When the panel carries a clip-path or non-axis transform (rotation/skew) inside an axis-aligned
                // clipping ancestor, measure exact painted loss attributable to cur across scanlines.
                const rawClipY = clipsY && (panelRect.bottom - padBottom > 2 || padTop - panelRect.top > 2);
                const rawClipX = clipsX && (panelRect.right - padRight > 2 || padLeft - panelRect.left > 2);
                if (rawClipY || rawClipX) {
                  const pScaleX = panel.offsetWidth > 0 ? panelRect.width / panel.offsetWidth : 1;
                  const pScaleY = panel.offsetHeight > 0 ? panelRect.height / panel.offsetHeight : 1;
                  const parseClipLen = (tok, size, scale) => {
                    if (!tok) return NaN;
                    const t = tok.trim();
                    if (t === "0") return 0;
                    if (t.endsWith("%")) return (parseFloat(t) / 100) * size;
                    if (t.endsWith("px")) return parseFloat(t) * scale;
                    return NaN;
                  };
                  const clipHintX = [];
                  const clipHintY = [];
                  const addHint = (arr, v) => { if (Number.isFinite(v)) arr.push(v); };
                  const panelLinM = getCumulativeLinearMatrix(panel);
                  const panelPositiveAxisAligned =
                    panelLinM.a > 1e-3 &&
                    panelLinM.d > 1e-3 &&
                    Math.abs(panelLinM.b) <= 1e-3 &&
                    Math.abs(panelLinM.c) <= 1e-3;
                  const canBoundInset = !curRotated && panelPositiveAxisAligned && !/\\b(?:margin-box|view-box)\\b/i.test(panelClipPath);
                  const canBoundBorderBox = canBoundInset && !/\\b(?:content-box|padding-box)\\b/i.test(panelClipPath);
                  let clipMinX = panelRect.left;
                  let clipMaxX = panelRect.right;
                  let clipMinY = panelRect.top;
                  let clipMaxY = panelRect.bottom;
                  const mInset = panelClipPath.match(/inset\\(([^)]+)\\)/i);
                  if (mInset) {
                    const toks = mInset[1].split(/\\bround\\b/i)[0].trim().split(/\\s+/).filter(Boolean);
                    if (toks.length >= 1 && toks.length <= 4) {
                      const t = parseClipLen(toks[0], panelRect.height, pScaleY);
                      const r = parseClipLen(toks[1] ?? toks[0], panelRect.width, pScaleX);
                      const b = parseClipLen(toks[2] ?? toks[0], panelRect.height, pScaleY);
                      const l = parseClipLen(toks[3] ?? toks[1] ?? toks[0], panelRect.width, pScaleX);
                      if (Number.isFinite(l) && Number.isFinite(r)) addHint(clipHintX, panelRect.left + (l + (panelRect.width - r)) / 2);
                      if (Number.isFinite(t) && Number.isFinite(b)) addHint(clipHintY, panelRect.top + (t + (panelRect.height - b)) / 2);
                      if (canBoundInset) {
                        if (Number.isFinite(t) && t >= 0) clipMinY = Math.max(clipMinY, panelRect.top + t);
                        if (Number.isFinite(r) && r >= 0) clipMaxX = Math.min(clipMaxX, panelRect.right - r);
                        if (Number.isFinite(b) && b >= 0) clipMaxY = Math.min(clipMaxY, panelRect.bottom - b);
                        if (Number.isFinite(l) && l >= 0) clipMinX = Math.max(clipMinX, panelRect.left + l);
                      }
                    }
                  }
                  const mAt = panelClipPath.match(/(?:circle|ellipse)\\([^)]*\\bat\\s+([^\\s)]+)\\s+([^\\s)]+)/i);
                  if (mAt) {
                    addHint(clipHintX, panelRect.left + parseClipLen(mAt[1], panelRect.width, pScaleX));
                    addHint(clipHintY, panelRect.top + parseClipLen(mAt[2], panelRect.height, pScaleY));
                  }
                  const mXywh = panelClipPath.match(/xywh\\(([^)]+)\\)/i);
                  if (mXywh) {
                    const toks = mXywh[1].split(/\\bround\\b/i)[0].trim().split(/\\s+/).filter(Boolean);
                    if (toks.length >= 4) {
                      const x = parseClipLen(toks[0], panelRect.width, pScaleX);
                      const y = parseClipLen(toks[1], panelRect.height, pScaleY);
                      const cw = parseClipLen(toks[2], panelRect.width, pScaleX);
                      const ch = parseClipLen(toks[3], panelRect.height, pScaleY);
                      addHint(clipHintX, panelRect.left + x + cw / 2);
                      addHint(clipHintY, panelRect.top + y + ch / 2);
                      if (canBoundBorderBox && Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(cw) && Number.isFinite(ch) && cw >= 0 && ch >= 0) {
                        clipMinX = Math.max(clipMinX, panelRect.left + x);
                        clipMaxX = Math.min(clipMaxX, panelRect.left + x + cw);
                        clipMinY = Math.max(clipMinY, panelRect.top + y);
                        clipMaxY = Math.min(clipMaxY, panelRect.top + y + ch);
                      }
                    }
                  }
                  const mRect = panelClipPath.match(/rect\\(([^)]+)\\)/i);
                  if (mRect) {
                    const toks = mRect[1].split(/\\bround\\b/i)[0].trim().split(/\\s+/).filter(Boolean);
                    if (toks.length >= 4) {
                      const t = parseClipLen(toks[0], panelRect.height, pScaleY);
                      const r = parseClipLen(toks[1], panelRect.width, pScaleX);
                      const b = parseClipLen(toks[2], panelRect.height, pScaleY);
                      const l = parseClipLen(toks[3], panelRect.width, pScaleX);
                      addHint(clipHintX, panelRect.left + (l + r) / 2);
                      addHint(clipHintY, panelRect.top + (t + b) / 2);
                      if (canBoundBorderBox) {
                        if (Number.isFinite(t)) clipMinY = Math.max(clipMinY, panelRect.top + t);
                        if (Number.isFinite(r)) clipMaxX = Math.min(clipMaxX, panelRect.left + r);
                        if (Number.isFinite(b)) clipMaxY = Math.min(clipMaxY, panelRect.top + b);
                        if (Number.isFinite(l)) clipMinX = Math.max(clipMinX, panelRect.left + l);
                      }
                    }
                  }
                  const mPoly = panelClipPath.match(/polygon\\(([^)]+)\\)/i);
                  if (mPoly) {
                    const pts = mPoly[1].split(",").map((p) => p.trim().split(/\\s+/).filter(Boolean)).filter((p) => p.length >= 2);
                    const xs = [];
                    const ys = [];
                    for (const p of pts) {
                      const vx = parseClipLen(p[p.length - 2], panelRect.width, pScaleX);
                      const vy = parseClipLen(p[p.length - 1], panelRect.height, pScaleY);
                      if (Number.isFinite(vx) && Number.isFinite(vy)) {
                        xs.push(panelRect.left + vx);
                        ys.push(panelRect.top + vy);
                      }
                    }
                    if (xs.length > 0) {
                      addHint(clipHintX, (Math.min(...xs) + Math.max(...xs)) / 2);
                      addHint(clipHintX, xs.reduce((a, b) => a + b, 0) / xs.length);
                      addHint(clipHintY, (Math.min(...ys) + Math.max(...ys)) / 2);
                      addHint(clipHintY, ys.reduce((a, b) => a + b, 0) / ys.length);
                      for (let i = 0; i < xs.length; i++) {
                        const j = (i + 1) % xs.length;
                        addHint(clipHintX, (xs[i] + xs[j]) / 2);
                        addHint(clipHintY, (ys[i] + ys[j]) / 2);
                      }
                      if (canBoundBorderBox && xs.length === pts.length && ys.length === pts.length) {
                        clipMinX = Math.max(clipMinX, Math.min(...xs));
                        clipMaxX = Math.min(clipMaxX, Math.max(...xs));
                        clipMinY = Math.max(clipMinY, Math.min(...ys));
                        clipMaxY = Math.min(clipMaxY, Math.max(...ys));
                      }
                    }
                  }
                  const measureAxisWithClipPath = (isY, positiveDir, padEdge, ocmEdge, panelEnd, panelStart, farInView, nearLimit, crossLo, crossHi) => {
                    const effPanelEnd = !curRotated
                      ? (isY ? (positiveDir ? clipMaxY : clipMinY) : (positiveDir ? clipMaxX : clipMinX))
                      : panelEnd;
                    const rawOver = curRotated ? Math.abs(panelEnd - panelStart) : (positiveDir ? effPanelEnd - padEdge : padEdge - effPanelEnd);
                    if (rawOver <= 2) return 0;
                    const ocmOver = positiveDir ? effPanelEnd - ocmEdge : ocmEdge - effPanelEnd;
                    if (!curRotated && untransformed && ocmOver <= 2) return 0;
                    if (!curRotated && (positiveDir ? farInView <= padEdge : farInView >= padEdge)) return 0;
                    const parseNonNegInsetClipEdge = (el, cs, allowRounded = false) => {
                      if (cs.display === "contents") return null;
                      const cp = (cs.clipPath || "none").trim();
                      if (cp === "none") return null;
                      const m = cp.match(/inset\\(([^)]+)\\)/i);
                      if (!m) return null;
                      const roundSplit = m[1].split(/\\bround\\b/i);
                      if (!allowRounded && roundSplit.length > 1 && /[1-9]/.test(roundSplit[1])) return null;
                      const boxMatch = cp.match(/\\b([a-z]+-box)\\b/i);
                      const boxKind = boxMatch ? boxMatch[1].toLowerCase() : "border-box";
                      if (boxKind !== "border-box" && boxKind !== "padding-box" && boxKind !== "content-box") return null;
                      const lm = getCumulativeLinearMatrix(el);
                      if (!(lm.a > 1e-3 && lm.d > 1e-3 && Math.abs(lm.b) <= 1e-3 && Math.abs(lm.c) <= 1e-3)) return null;
                      const r = el.getBoundingClientRect();
                      const hasOffsets = el instanceof HTMLElement && el.offsetWidth > 0 && el.offsetHeight > 0;
                      if (boxKind !== "border-box" && !hasOffsets) return null;
                      const sx = hasOffsets ? r.width / el.offsetWidth : 1;
                      const sy = hasOffsets ? r.height / el.offsetHeight : 1;
                      let refL = r.left;
                      let refR = r.right;
                      let refT = r.top;
                      let refB = r.bottom;
                      if (boxKind === "padding-box" || boxKind === "content-box") {
                        const bL = parseFloat(cs.borderLeftWidth) || 0;
                        const bR = parseFloat(cs.borderRightWidth) || 0;
                        const bT = parseFloat(cs.borderTopWidth) || 0;
                        const bB = parseFloat(cs.borderBottomWidth) || 0;
                        if (
                          Math.abs((el.offsetWidth - bL - bR) - el.clientWidth) > 1 ||
                          Math.abs((el.offsetHeight - bT - bB) - el.clientHeight) > 1
                        ) {
                          return null;
                        }
                        let inL = bL;
                        let inR = bR;
                        let inT = bT;
                        let inB = bB;
                        if (boxKind === "content-box") {
                          inL += parseFloat(cs.paddingLeft) || 0;
                          inR += parseFloat(cs.paddingRight) || 0;
                          inT += parseFloat(cs.paddingTop) || 0;
                          inB += parseFloat(cs.paddingBottom) || 0;
                        }
                        refL += inL * sx;
                        refR -= inR * sx;
                        refT += inT * sy;
                        refB -= inB * sy;
                        if (refR < refL || refB < refT) return null;
                      }
                      const refW = refR - refL;
                      const refH = refB - refT;
                      const toks = roundSplit[0].trim().split(/\\s+/).filter(Boolean);
                      if (toks.length < 1 || toks.length > 4) return null;
                      const it = parseClipLen(toks[0], refH, sy);
                      const ir = parseClipLen(toks[1] ?? toks[0], refW, sx);
                      const ib = parseClipLen(toks[2] ?? toks[0], refH, sy);
                      const il = parseClipLen(toks[3] ?? toks[1] ?? toks[0], refW, sx);
                      if (isY) {
                        return positiveDir
                          ? (Number.isFinite(ib) && ib >= 0 ? refB - ib : null)
                          : (Number.isFinite(it) && it >= 0 ? refT + it : null);
                      }
                      return positiveDir
                        ? (Number.isFinite(ir) && ir >= 0 ? refR - ir : null)
                        : (Number.isFinite(il) && il >= 0 ? refL + il : null);
                    };
                    const pt = (cross, main) => (isY ? [cross, main] : [main, cross]);
                    // Float binary search (<=0.01px error) avoids discrete 1px quantization drift on subpixel
                    // transforms (e.g. translateY(.51px)) and WebKit's closed clip-path boundary overcount.
                    const refineFloatBoundary = (hitPos, missPos, crossCoord) => {
                      let lo = hitPos;
                      let hi = missPos;
                      for (let k = 0; k < 20 && Math.abs(hi - lo) > 0.02; k++) {
                        const mid = (lo + hi) / 2;
                        if (panelAt(...pt(crossCoord, mid))) lo = mid;
                        else hi = mid;
                      }
                      return { hit: lo, edge: (lo + hi) / 2 };
                    };
                    const span = Math.max(0, crossHi - crossLo);
                    const lineCount = Math.min(120, Math.max(9, Math.ceil(span / 8)));
                    const coarseSeen = new Set();
                    const sampleSet = [];
                    const pushLine = (arr, seen, v) => {
                      const iv = Math.round(v);
                      if (!seen.has(iv)) {
                        seen.add(iv);
                        arr.push(iv + 0.5);
                      }
                    };
                    for (const h of (isY ? clipHintX : clipHintY)) {
                      if (h >= crossLo - 1 && h <= crossHi + 1) pushLine(sampleSet, coarseSeen, Math.max(crossLo, Math.min(crossHi, h)));
                    }
                    for (let i = 0; i < lineCount; i++) {
                      pushLine(sampleSet, coarseSeen, crossLo + (span * (i + 0.5)) / lineCount);
                    }
                    for (const f of [0.08, 0.2, 0.35, 0.5, 0.65, 0.8, 0.92]) {
                      pushLine(sampleSet, coarseSeen, crossLo + span * f);
                    }
                    const viewMainAxis = isY ? window.innerHeight : window.innerWidth;
                    // Empirically probe whether outer ancestor oa paints panel past oPadE (zero heuristics,
                    // zero DOM mutations). Returns true if oa paints past oPadE, false if oa clips at oPadE,
                    // or null if inconclusive (e.g. no live hit pixel inside refEl to shift).
                    const probeOuterClipMarginLive = (oa, oPadE, refEl, refPadStart, refPadEnd) => {
                      const refPadEdge = positiveDir ? refPadEnd : refPadStart;
                      // Fast path: if oPadE is strictly inside refPadEdge, direct hit-test between oPadE and refPadEdge.
                      if (positiveDir ? oPadE < refPadEdge - 0.5 : oPadE > refPadEdge + 0.5) {
                        const probeLimit = positiveDir ? Math.min(refPadEdge - 1, panelEnd - 1) : Math.max(refPadEdge + 1, panelEnd + 1);
                        const probeVs = positiveDir
                          ? [oPadE + 2, (oPadE + probeLimit) / 2, probeLimit]
                          : [oPadE - 2, (oPadE + probeLimit) / 2, probeLimit];
                        for (const pv of probeVs) {
                          if (positiveDir ? pv <= oPadE || pv > probeLimit : pv >= oPadE || pv < probeLimit) continue;
                          for (const cross of sampleSet) {
                            if (panelAt(...pt(cross, pv))) return true;
                          }
                        }
                      }
                      // Shift oa's direct child containing refEl via WAAPI so a known live panel hit pixel
                      // lands at oPadE +/- 2, immune to panel/wrapper clip-path holes or browser-specific
                      // overflow-clip-margin gating (e.g. Chromium will-change:transform vs Firefox translateZ(0)).
                      const rawProbeMain = positiveDir ? oPadE + 2 : oPadE - 2;
                      const probeMain = positiveDir
                        ? Math.min(viewMainAxis - 0.25, rawProbeMain)
                        : Math.max(0.25, rawProbeMain);
                      if (positiveDir ? probeMain < oPadE + 0.5 : probeMain > oPadE - 0.5) return null;
                      if (probeMain < 0.25 || probeMain > viewMainAxis - 0.25) return null;
                      let hitCross = null;
                      let hitMain = null;
                      const innerStart = positiveDir ? Math.max(refPadStart + 1, panelStart + 1) : Math.min(refPadEnd - 1, panelStart - 1);
                      const innerEnd = positiveDir
                        ? Math.min(refPadEnd - 1, oPadE - 1, panelEnd - 1)
                        : Math.max(refPadStart + 1, oPadE + 1, panelEnd + 1);
                      if (positiveDir ? innerEnd > innerStart : innerEnd < innerStart) {
                        const centerCross = (crossLo + crossHi) / 2;
                        const crossOrder = [centerCross, ...sampleSet];
                        const innerVs = [innerEnd, (innerStart + innerEnd) / 2, innerStart];
                        for (const iv of innerVs) {
                          for (const cross of crossOrder) {
                            if (panelAt(...pt(cross, iv))) {
                              hitCross = cross;
                              hitMain = iv;
                              break;
                            }
                          }
                          if (hitCross !== null) break;
                        }
                      }
                      if (hitCross === null || hitMain === null) return null;
                      let oaChild = refEl;
                      while (oaChild && composedParentOf(oaChild) !== oa) oaChild = composedParentOf(oaChild);
                      if (!oaChild || composedParentOf(oaChild) !== oa || typeof oaChild.animate !== "function") return null;
                      const shiftMain = probeMain - hitMain;
                      const wantDx = isY ? 0 : shiftMain;
                      const wantDy = isY ? shiftMain : 0;
                      const oaM = getCumulativeLinearMatrix(oa);
                      const oaDet = oaM.a * oaM.d - oaM.b * oaM.c;
                      const oaInv = Math.abs(oaDet) > 1e-6 ? oaM.inverse() : { a: 1, b: 0, c: 0, d: 1 };
                      const lDx = oaInv.a * wantDx + oaInv.c * wantDy;
                      const lDy = oaInv.b * wantDx + oaInv.d * wantDy;
                      const oaRect0 = oa.getBoundingClientRect();
                      let probeAnim = null;
                      try {
                        const verifyProbeShift = () => {
                          const p1 = panel.getBoundingClientRect();
                          const oa1 = oa.getBoundingClientRect();
                          return (
                            Math.abs((p1.left - panelRect.left) - wantDx) <= 1.5 &&
                            Math.abs((p1.top - panelRect.top) - wantDy) <= 1.5 &&
                            Math.abs(oa1.left - oaRect0.left) <= 0.5 &&
                            Math.abs(oa1.top - oaRect0.top) <= 0.5
                          );
                        };
                        probeAnim = oaChild.animate(
                          [{ translate: lDx + "px " + lDy + "px" }, { translate: lDx + "px " + lDy + "px" }],
                          { duration: 1, fill: "forwards", composite: "add" },
                        );
                        let ok = verifyProbeShift();
                        if (!ok) {
                          try { probeAnim.cancel(); } catch {}
                          const ocCs = getComputedStyle(oaChild);
                          const origTr = ocCs.transform && ocCs.transform !== "none" ? ocCs.transform : "";
                          const nextTr = origTr ? "translate(" + lDx + "px, " + lDy + "px) " + origTr : "translate(" + lDx + "px, " + lDy + "px)";
                          probeAnim = oaChild.animate([{ transform: nextTr }, { transform: nextTr }], { duration: 1, fill: "forwards" });
                          ok = verifyProbeShift();
                        }
                        if (!ok) return null;
                        return panelAt(...pt(hitCross, probeMain));
                      } catch {
                        return null;
                      } finally {
                        if (probeAnim) {
                          try { probeAnim.cancel(); } catch {}
                        }
                      }
                    };
                    // If an outer ancestor already strictly clips >2px inside cur's own padEdge
                    // (via overflow:hidden, contain:paint, overflow:clip, or clip-path:inset()), cur cannot
                    // be the active clipper on this edge — skip without touching cur at all (0 DOM mutations).
                    if (!curRotated && !inTopLayer(cur)) {
                      const curPadBox = getClipPadBox(cur, cst);
                      const curPadStart = isY ? curPadBox.top : curPadBox.left;
                      const curPadEnd = isY ? curPadBox.bottom : curPadBox.right;
                      let curPos = cst.position;
                      let oa = composedParentOf(cur);
                      while (oa && oa instanceof Element) {
                        const oacs = getComputedStyle(oa);
                        if (oacs.display === "contents") {
                          oa = composedParentOf(oa);
                          continue;
                        }
                        const oaFixedCb =
                          createsFixedContainingBlock(oacs) ||
                          (oacs.display !== "inline" && oacs.transformStyle === "preserve-3d");
                        const oaContains =
                          oaFixedCb ||
                          (curPos !== "fixed" && (curPos !== "absolute" || oacs.position !== "static"));
                        if (oaContains) curPos = oacs.position;
                        let guaranteedOuterEdge = null;
                        if (oaContains && oa !== document.body && oa !== document.documentElement && !hasNonAxisTransform(oa)) {
                          const oaPaint = hasPaintContain(oacs);
                          const oaOv = isY ? oacs.overflowY : oacs.overflowX;
                          if (oaOv === "hidden") {
                            const oap = getClipPadBox(oa, oacs);
                            guaranteedOuterEdge = isY ? (positiveDir ? oap.bottom : oap.top) : (positiveDir ? oap.right : oap.left);
                          } else if (oaPaint || oaOv === "clip") {
                            const oap = getClipPadBox(oa, oacs);
                            const oPadE = isY ? (positiveDir ? oap.bottom : oap.top) : (positiveDir ? oap.right : oap.left);
                            const oOcmE = isY ? (positiveDir ? oap.ocmBottom : oap.ocmTop) : (positiveDir ? oap.ocmRight : oap.ocmLeft);
                            guaranteedOuterEdge = positiveDir ? Math.max(oPadE, oOcmE) : Math.min(oPadE, oOcmE);
                            if (positiveDir ? (oPadE < padEdge - 2 && oOcmE > oPadE + 0.5) : (oPadE > padEdge + 2 && oOcmE < oPadE - 0.5)) {
                              const paintsPastPad = probeOuterClipMarginLive(oa, oPadE, cur, curPadStart, curPadEnd);
                              if (paintsPastPad === false) {
                                guaranteedOuterEdge = oPadE;
                              }
                            }
                          }
                        }
                        if (!hasNonAxisTransform(oa)) {
                          const cpEdge = parseNonNegInsetClipEdge(oa, oacs, true);
                          if (cpEdge !== null) {
                            guaranteedOuterEdge = guaranteedOuterEdge === null
                              ? cpEdge
                              : (positiveDir ? Math.min(guaranteedOuterEdge, cpEdge) : Math.max(guaranteedOuterEdge, cpEdge));
                          }
                        }
                        const ownEdge = paintedClip ? ocmEdge : padEdge;
                        if (guaranteedOuterEdge !== null && (positiveDir ? guaranteedOuterEdge < ownEdge - 2 : guaranteedOuterEdge > ownEdge + 2)) {
                          return 0;
                        }
                        if (inTopLayer(oa)) break;
                        oa = composedParentOf(oa);
                      }
                    }
                    const mainHints = isY ? clipHintY : clipHintX;
                    const scanAxis = curRotated ? "both" : (isY ? "y" : "x");
                    const needsInlineMutationForEl = (el, cs, ax) => {
                      if (!(el instanceof HTMLElement)) return false;
                      const impOx = el.style.getPropertyPriority("overflow-x") === "important";
                      const impOy = el.style.getPropertyPriority("overflow-y") === "important";
                      const impContain =
                        el.style.getPropertyPriority("contain") === "important" &&
                        (cs.contain || "").split(" ").some((t) => t === "paint" || t === "content" || t === "strict");
                      const impCv = el.style.getPropertyPriority("content-visibility") === "important" && cs.contentVisibility === "auto";
                      if (impContain || impCv) return true;
                      if (ax === "y") return impOy && cs.overflowY !== "visible";
                      if (ax === "x") return impOx && cs.overflowX !== "visible";
                      return (impOx && cs.overflowX !== "visible") || (impOy && cs.overflowY !== "visible");
                    };
                    // Zero-mutation WAAPI child-shift scanner for ancestors with inline !important clipping
                    // (e.g. style="overflow-x: clip !important" or style="contain: paint !important").
                    // Translates cur's direct child containing panel into cur's visible padding box so
                    // panel/wrapper clip-path and calc()/circle()/scaleX(-1) geometry are measured live
                    // with zero DOM attribute mutations and zero [style*=...] selector side effects.
                    const tryScanByShiftingChild = (targetEl, targetCs, fine, ignoredOuters) => {
                      if (curRotated || !(targetEl instanceof HTMLElement)) return null;
                      const targetPad = getClipPadBox(targetEl, targetCs);
                      const elPadStart = isY ? targetPad.top : targetPad.left;
                      const elPadEnd = isY ? targetPad.bottom : targetPad.right;
                      const targetPadEdge = positiveDir ? elPadEnd : elPadStart;
                      const viewMain = viewMainAxis;
                      const viewCross = isY ? window.innerWidth : window.innerHeight;
                      const origScanStart = positiveDir
                        ? Math.max(0.25, Math.max(panelStart + 0.25, padEdge))
                        : Math.min(viewMain - 0.25, Math.min(panelStart - 0.25, padEdge));
                      const rawOrigScanEnd = positiveDir
                        ? Math.min(viewMain - 0.25, panelEnd - 0.25)
                        : Math.max(0.25, panelEnd + 0.25);
                      let outerClampEnd = positiveDir ? Infinity : -Infinity;
                      let hasOpaqueOuterClipper = false;
                      // Check outer ancestors above targetEl (skipping those already unclipped in ignoredOuters).
                      // Note: display:contents generates no box and never clips; clip-path / mask-image clip
                      // all painted descendants (including fixed/absolute), whereas overflow / contain:paint
                      // clip only contained descendants (oaContains). Non-rectangular clip-path (e.g. round,
                      // circle, polygon) and mask-image are verified live via zero-mutation targetEl WAAPI shift.
                      if (!inTopLayer(targetEl)) {
                        let tPos = targetCs.position;
                        let oa = composedParentOf(targetEl);
                        while (oa && oa instanceof Element) {
                          const oacs = getComputedStyle(oa);
                          if (oacs.display === "contents") {
                            oa = composedParentOf(oa);
                            continue;
                          }
                          const oaFixedCb =
                            createsFixedContainingBlock(oacs) ||
                            (oacs.display !== "inline" && oacs.transformStyle === "preserve-3d");
                          const oaContains =
                            oaFixedCb ||
                            (tPos !== "fixed" && (tPos !== "absolute" || oacs.position !== "static"));
                          if (oaContains) tPos = oacs.position;
                          if (!ignoredOuters || !ignoredOuters.has(oa)) {
                            if (
                              (oacs.maskImage && oacs.maskImage !== "none") ||
                              (oacs.webkitMaskImage && oacs.webkitMaskImage !== "none")
                            ) {
                              hasOpaqueOuterClipper = true;
                            }
                            if (oacs.clipPath && oacs.clipPath !== "none") {
                              const cpEdge = parseNonNegInsetClipEdge(oa, oacs, false);
                              if (cpEdge === null) {
                                hasOpaqueOuterClipper = true;
                              } else {
                                outerClampEnd = positiveDir ? Math.min(outerClampEnd, cpEdge) : Math.max(outerClampEnd, cpEdge);
                              }
                            }
                            if (oaContains && oa !== document.body && oa !== document.documentElement) {
                              const oaPaint = hasPaintContain(oacs);
                              const oaOv = isY ? oacs.overflowY : oacs.overflowX;
                              const oaClipsMain = oaPaint || oaOv !== "visible";
                              if (oaClipsMain) {
                                if (hasNonAxisTransform(oa)) {
                                  hasOpaqueOuterClipper = true;
                                } else {
                                  const oap = getClipPadBox(oa, oacs);
                                  let oaEdge = isY
                                    ? (positiveDir ? oap.bottom : oap.top)
                                    : (positiveDir ? oap.right : oap.left);
                                  if ((oaPaint || oaOv === "clip") && oaOv !== "hidden") {
                                    const oaOcmEdge = isY
                                      ? (positiveDir ? oap.ocmBottom : oap.ocmTop)
                                      : (positiveDir ? oap.ocmRight : oap.ocmLeft);
                                    const padClipsScanRange = positiveDir ? oaEdge < rawOrigScanEnd - 0.5 : oaEdge > rawOrigScanEnd + 0.5;
                                    if (padClipsScanRange && (positiveDir ? oaOcmEdge > oaEdge + 0.5 : oaOcmEdge < oaEdge - 0.5)) {
                                      const paintsPastPad = probeOuterClipMarginLive(oa, oaEdge, targetEl, elPadStart, elPadEnd);
                                      if (paintsPastPad === null) return null;
                                      if (paintsPastPad) oaEdge = oaOcmEdge;
                                    }
                                  }
                                  if (positiveDir ? oaEdge < targetPadEdge - 0.5 : oaEdge > targetPadEdge + 0.5) {
                                    return null;
                                  }
                                  outerClampEnd = positiveDir ? Math.min(outerClampEnd, oaEdge) : Math.max(outerClampEnd, oaEdge);
                                }
                              }
                            }
                          }
                          if (inTopLayer(oa)) break;
                          oa = composedParentOf(oa);
                        }
                      }
                      let shiftTarget = panel;
                      while (shiftTarget && composedParentOf(shiftTarget) !== targetEl) {
                        shiftTarget = composedParentOf(shiftTarget);
                      }
                      if (!shiftTarget || composedParentOf(shiftTarget) !== targetEl || typeof shiftTarget.animate !== "function") {
                        return null;
                      }
                      const winMargin = elPadEnd - elPadStart >= 8 ? 1 : 0.5;
                      const winMin = Math.max(0.5, elPadStart + winMargin);
                      const winMax = Math.min(viewMain - 0.5, elPadEnd - winMargin);
                      const winSpan = winMax - winMin;
                      if (winSpan < 3) return null;
                      const origScanEnd = positiveDir
                        ? Math.min(rawOrigScanEnd, outerClampEnd)
                        : Math.max(rawOrigScanEnd, outerClampEnd);
                      if (positiveDir ? origScanEnd <= origScanStart : origScanEnd >= origScanStart) return [];
                      let lineCoords = sampleSet;
                      let mainSpacing = 8;
                      let maxMainSteps = 80;
                      if (fine) {
                        const fineCount = Math.min(300, Math.max(lineCount + 1, Math.ceil(span / 2)));
                        const fineLines = [];
                        const fineSeen = new Set(coarseSeen);
                        for (let i = 0; i < fineCount; i++) {
                          pushLine(fineLines, fineSeen, crossLo + (span * (i + 0.5)) / fineCount);
                        }
                        lineCoords = fineLines.length > 0 ? fineLines : sampleSet;
                        mainSpacing = 3;
                        maxMainSteps = 120;
                      }
                      const crossMin = Math.max(0.25, (isY ? panelRect.left : panelRect.top) + 0.25);
                      const crossMax = Math.min(viewCross - 0.25, (isY ? panelRect.right : panelRect.bottom) - 0.25);
                      const parentM = getCumulativeLinearMatrix(composedParentOf(shiftTarget));
                      const pDet = parentM.a * parentM.d - parentM.b * parentM.c;
                      const parentInv = Math.abs(pDet) > 1e-6 ? parentM.inverse() : { a: 1, b: 0, c: 0, d: 1 };
                      const s0 = shiftTarget.getBoundingClientRect();
                      const shiftCs = getComputedStyle(shiftTarget);
                      const origShiftTransform = shiftCs.transform && shiftCs.transform !== "none" ? shiftCs.transform : "";
                      let shiftHasActiveTranslate = false;
                      try {
                        shiftHasActiveTranslate = shiftTarget.getAnimations().some(
                          (a) => a.playState !== "idle" && a.playState !== "finished" && a.transitionProperty === "translate",
                        );
                      } catch {}
                      let baseShiftTx = 0;
                      let baseShiftTy = 0;
                      const baseShiftTStr = (shiftCs.translate || "none").trim();
                      if (baseShiftTStr !== "none") {
                        const tToks = baseShiftTStr.split(/\\s+/);
                        if (tToks[0] && tToks[0].endsWith("px")) baseShiftTx = parseFloat(tToks[0]) || 0;
                        if (tToks[1] && tToks[1].endsWith("px")) baseShiftTy = parseFloat(tToks[1]) || 0;
                      }
                      const chunkLen = Math.max(2, winSpan - 1);
                      const chunkStep = Math.max(1.5, chunkLen - 1);
                      const chunks = [];
                      const totalSpan = Math.abs(origScanEnd - origScanStart);
                      const neededChunks = Math.max(1, Math.ceil(totalSpan / chunkStep));
                      // Never silently truncate: scan up to 512 chunks (~10ms worst case) and fall back only if exceeded.
                      if (neededChunks > 512) return null;
                      for (let ci = 0; ci < neededChunks; ci++) {
                        if (positiveDir) {
                          const lo = origScanStart + ci * chunkStep;
                          const hi = Math.min(origScanEnd, lo + chunkLen);
                          if (hi > lo) chunks.push([lo, hi]);
                          if (hi >= origScanEnd) break;
                        } else {
                          const hi = origScanStart - ci * chunkStep;
                          const lo = Math.max(origScanEnd, hi - chunkLen);
                          if (hi > lo) chunks.push([lo, hi]);
                          if (lo <= origScanEnd) break;
                        }
                      }
                      const mergedByCross = new Map();
                      const segmentsByCross = hasOpaqueOuterClipper ? new Map() : null;
                      for (const [cLo, cHi] of chunks) {
                        const wantMain = positiveDir ? winMax - cHi : winMin - cLo;
                        const wantDx = isY ? 0 : wantMain;
                        const wantDy = isY ? wantMain : 0;
                        const localDx = parentInv.a * wantDx + parentInv.c * wantDy;
                        const localDy = parentInv.b * wantDx + parentInv.d * wantDy;
                        let shiftAnim = null;
                        let shiftSheet = null;
                        try {
                          const verifyRigidShift = () => {
                            const p1 = panel.getBoundingClientRect();
                            const s1 = shiftTarget.getBoundingClientRect();
                            const actualDx = p1.left - panelRect.left;
                            const actualDy = p1.top - panelRect.top;
                            const sDx = s1.left - s0.left;
                            const sDy = s1.top - s0.top;
                            if (
                              Math.abs(actualDx - wantDx) <= 1.5 &&
                              Math.abs(actualDy - wantDy) <= 1.5 &&
                              Math.abs(actualDx - sDx) <= 1.5 &&
                              Math.abs(actualDy - sDy) <= 1.5
                            ) {
                              return { actualDx, actualDy };
                            }
                            return null;
                          };
                          // Tier 1: WAAPI translate (composite: add) — zero DOM mutation, bypasses transform !important.
                          shiftAnim = shiftTarget.animate(
                            [{ translate: localDx + "px " + localDy + "px" }, { translate: localDx + "px " + localDy + "px" }],
                            { duration: 1, fill: "forwards", composite: "add" },
                          );
                          let verified = verifyRigidShift();
                          if (!verified) {
                            try { shiftAnim.cancel(); } catch {}
                            shiftAnim = null;
                            // Tier 2: WAAPI transform — zero DOM mutation, bypasses translate: none !important.
                            const nextTr = origShiftTransform
                              ? "translate(" + localDx + "px, " + localDy + "px) " + origShiftTransform
                              : "translate(" + localDx + "px, " + localDy + "px)";
                            shiftAnim = shiftTarget.animate(
                              [{ transform: nextTr }, { transform: nextTr }],
                              { duration: 1, fill: "forwards" },
                            );
                            verified = verifyRigidShift();
                          }
                          if (!verified && !shiftHasActiveTranslate) {
                            if (shiftAnim) {
                              try { shiftAnim.cancel(); } catch {}
                              shiftAnim = null;
                            }
                            // Tier 3: adoptedStyleSheets translate — zero DOM mutation when both translate and transform have stylesheet !important.
                            const sheetOv = createAdoptedOverride(shiftTarget);
                            if (sheetOv) {
                              shiftSheet = sheetOv;
                              const supVal = buildSuppressedTransitionPropValue(shiftTarget, shiftCs, ["translate"]);
                              if (sheetOv.set("translate", (baseShiftTx + localDx) + "px " + (baseShiftTy + localDy) + "px", supVal)) {
                                verified = verifyRigidShift();
                              }
                            }
                          }
                          if (!verified) {
                            return null;
                          }
                          const { actualDx, actualDy } = verified;
                          const dCross = isY ? actualDx : actualDy;
                          const dMain = isY ? actualDy : actualDx;
                          const startScan = positiveDir ? Math.max(winMin, cLo + dMain) : Math.min(winMax, cHi + dMain);
                          const endScan = positiveDir ? Math.min(winMax, cHi + dMain) : Math.max(winMin, cLo + dMain);
                          if (positiveDir ? endScan <= startScan : endScan >= startScan) continue;
                          const spanMain = Math.abs(endScan - startScan);
                          const steps = Math.min(maxMainSteps, Math.max(12, Math.ceil(spanMain / mainSpacing)));
                          const probeCoords = [];
                          for (let s = 0; s <= steps; s++) {
                            probeCoords.push(startScan + ((endScan - startScan) * s) / steps);
                          }
                          for (const mh of mainHints) {
                            const mv = mh + dMain;
                            if (positiveDir ? (mv > startScan && mv < endScan) : (mv < startScan && mv > endScan)) {
                              probeCoords.push(mv);
                            }
                          }
                          if (hasOpaqueOuterClipper) {
                            const edgeSign = positiveDir ? 1 : -1;
                            for (const off of [0.5, 1, 2, 2.5, 3, 4, 5]) {
                              const mv = padEdge + edgeSign * off + dMain;
                              if (positiveDir ? (mv > startScan && mv < endScan) : (mv < startScan && mv > endScan)) {
                                probeCoords.push(mv);
                              }
                            }
                          }
                          if (probeCoords.length > steps + 1) {
                            probeCoords.sort((a, b) => (positiveDir ? a - b : b - a));
                          }
                          for (const cross of lineCoords) {
                            const c = cross + dCross;
                            if (c < crossMin || c > crossMax) continue;
                            let firstHit = null;
                            let prevMissBeforeFirst = null;
                            let bestHit = null;
                            let firstMissAfter = null;
                            let curSeg = null;
                            let segs = null;
                            for (let s = 0; s < probeCoords.length; s++) {
                              const v = probeCoords[s];
                              const hit = panelAt(...pt(c, v));
                              if (hit) {
                                if (firstHit === null) {
                                  firstHit = v;
                                  if (s > 0) prevMissBeforeFirst = probeCoords[s - 1];
                                }
                                bestHit = v;
                                firstMissAfter = null;
                                if (segmentsByCross) {
                                  const origV = v - dMain;
                                  if (!curSeg) {
                                    let sStart = v;
                                    let sStartHit = v;
                                    if (s > 0) {
                                      const ref = refineFloatBoundary(v, probeCoords[s - 1], c);
                                      sStartHit = ref.hit;
                                      sStart = ref.edge;
                                    }
                                    curSeg = {
                                      start: sStart - dMain,
                                      startHit: sStartHit - dMain,
                                      end: origV,
                                      endHit: origV,
                                      hits: [origV],
                                    };
                                  } else {
                                    curSeg.end = origV;
                                    curSeg.endHit = origV;
                                    curSeg.hits.push(origV);
                                  }
                                }
                              } else {
                                if (bestHit !== null && firstMissAfter === null) {
                                  firstMissAfter = v;
                                }
                                if (curSeg) {
                                  const ref = refineFloatBoundary(curSeg.endHit + dMain, v, c);
                                  curSeg.endHit = ref.hit - dMain;
                                  curSeg.end = ref.edge - dMain;
                                  if (!segs) {
                                    segs = segmentsByCross.get(cross);
                                    if (!segs) {
                                      segs = [];
                                      segmentsByCross.set(cross, segs);
                                    }
                                  }
                                  segs.push(curSeg);
                                  curSeg = null;
                                }
                              }
                            }
                            if (curSeg) {
                              const beyond = positiveDir ? Math.min(winMax, curSeg.endHit + dMain + 0.5) : Math.max(winMin, curSeg.endHit + dMain - 0.5);
                              if (Math.abs(beyond - (curSeg.endHit + dMain)) > 0.05 && !panelAt(...pt(c, beyond))) {
                                const ref = refineFloatBoundary(curSeg.endHit + dMain, beyond, c);
                                curSeg.endHit = ref.hit - dMain;
                                curSeg.end = ref.edge - dMain;
                              }
                              if (!segs) {
                                segs = segmentsByCross.get(cross);
                                if (!segs) {
                                  segs = [];
                                  segmentsByCross.set(cross, segs);
                                }
                              }
                              segs.push(curSeg);
                            }
                            if (bestHit !== null) {
                              let afterHit = bestHit;
                              let afterEnd = bestHit;
                              if (firstMissAfter !== null) {
                                const ref = refineFloatBoundary(bestHit, firstMissAfter, c);
                                afterHit = ref.hit;
                                afterEnd = ref.edge;
                              } else {
                                const beyond = positiveDir ? Math.min(winMax, bestHit + 0.5) : Math.max(winMin, bestHit - 0.5);
                                if (Math.abs(beyond - bestHit) > 0.05 && !panelAt(...pt(c, beyond))) {
                                  const ref = refineFloatBoundary(bestHit, beyond, c);
                                  afterHit = ref.hit;
                                  afterEnd = ref.edge;
                                }
                              }
                              let afterStartHit = firstHit;
                              let afterStart = firstHit;
                              if (prevMissBeforeFirst !== null) {
                                const ref = refineFloatBoundary(firstHit, prevMissBeforeFirst, c);
                                afterStartHit = ref.hit;
                                afterStart = ref.edge;
                              }
                              const rec = {
                                cross,
                                afterStart: afterStart - dMain,
                                afterStartHit: afterStartHit - dMain,
                                afterEnd: afterEnd - dMain,
                                afterHit: afterHit - dMain,
                              };
                              const prev = mergedByCross.get(cross);
                              if (!prev) {
                                mergedByCross.set(cross, rec);
                              } else {
                                if (positiveDir ? rec.afterStart < prev.afterStart : rec.afterStart > prev.afterStart) {
                                  prev.afterStart = rec.afterStart;
                                  prev.afterStartHit = rec.afterStartHit;
                                }
                                if (positiveDir ? rec.afterEnd > prev.afterEnd : rec.afterEnd < prev.afterEnd) {
                                  prev.afterEnd = rec.afterEnd;
                                  prev.afterHit = rec.afterHit;
                                }
                              }
                            }
                          }
                        } catch {
                          return null;
                        } finally {
                          if (shiftAnim) {
                            try { shiftAnim.cancel(); } catch {}
                          }
                          if (shiftSheet) {
                            try { shiftSheet.restore(); } catch {}
                          }
                        }
                      }
                      const mergedVals = Array.from(mergedByCross.values());
                      if (!hasOpaqueOuterClipper || mergedVals.length === 0) {
                        return mergedVals;
                      }
                      // Verify exact panel ∩ outer intersection against arbitrary outer clip-path
                      // (rounded inset, circle, concave polygon) and mask-image live with zero DOM mutations.
                      // Only recorded panel-hit segments are probed so panel clip-path gaps can never FP,
                      // and non-convex outer clips (re-opening past a notch) are scanned across every segment.
                      let hitCross = null;
                      let hitMain = null;
                      const innerStart = positiveDir ? Math.max(elPadStart + 1, panelStart + 1) : Math.min(elPadEnd - 1, panelStart - 1);
                      const innerEnd = positiveDir ? Math.min(elPadEnd - 1, panelEnd - 1) : Math.max(elPadStart + 1, panelEnd + 1);
                      if (positiveDir ? innerEnd > innerStart : innerEnd < innerStart) {
                        const centerCross = (crossLo + crossHi) / 2;
                        const crossOrder = [centerCross, ...sampleSet];
                        const innerVs = [
                          innerEnd,
                          (innerStart + innerEnd) / 2,
                          innerStart,
                          innerStart + (innerEnd - innerStart) * 0.25,
                          innerStart + (innerEnd - innerStart) * 0.75,
                        ];
                        for (const iv of innerVs) {
                          for (const cross of crossOrder) {
                            if (panelAt(...pt(cross, iv))) {
                              hitCross = cross;
                              hitMain = iv;
                              break;
                            }
                          }
                          if (hitCross !== null) break;
                        }
                      }
                      let preShiftAnim = null;
                      let preShiftSheet = null;
                      try {
                        let basePanelRect = panelRect;
                        // If panel has zero initial hits inside targetEl (e.g. menu starts at top:120px right
                        // past header bottom), temporarily WAAPI-shift shiftTarget so a known panel hit lands
                        // inside targetEl's visible padding box — still zero DOM mutations.
                        if (hitCross === null || hitMain === null) {
                          const winMid = (winMin + winMax) / 2;
                          const seedCandidates = mergedVals
                            .slice()
                            .sort((a, b) => Math.abs(b.afterHit - b.afterStartHit) - Math.abs(a.afterHit - a.afterStartHit))
                            .slice(0, 3);
                          let preOk = false;
                          for (const seedRec of seedCandidates) {
                            const seedSegs = segmentsByCross.get(seedRec.cross);
                            const seedHits = seedSegs && seedSegs.length > 0 ? seedSegs[0].hits : null;
                            const seedMain = seedHits && seedHits.length > 0
                              ? seedHits[Math.floor(seedHits.length / 2)]
                              : seedRec.afterStartHit;
                            const preWantMain = winMid - seedMain;
                            const preWantDx = isY ? 0 : preWantMain;
                            const preWantDy = isY ? preWantMain : 0;
                            const preLocalDx = parentInv.a * preWantDx + parentInv.c * preWantDy;
                            const preLocalDy = parentInv.b * preWantDx + parentInv.d * preWantDy;
                            const verifyPreShift = () => {
                              const p1 = panel.getBoundingClientRect();
                              return (
                                Math.abs((p1.left - panelRect.left) - preWantDx) <= 1.5 &&
                                Math.abs((p1.top - panelRect.top) - preWantDy) <= 1.5
                              );
                            };
                            let ok = false;
                            preShiftAnim = shiftTarget.animate(
                              [{ translate: preLocalDx + "px " + preLocalDy + "px" }, { translate: preLocalDx + "px " + preLocalDy + "px" }],
                              { duration: 1, fill: "forwards", composite: "add" },
                            );
                            ok = verifyPreShift();
                            if (!ok) {
                              try { preShiftAnim.cancel(); } catch {}
                              preShiftAnim = null;
                              const nextTr = origShiftTransform
                                ? "translate(" + preLocalDx + "px, " + preLocalDy + "px) " + origShiftTransform
                                : "translate(" + preLocalDx + "px, " + preLocalDy + "px)";
                              preShiftAnim = shiftTarget.animate([{ transform: nextTr }, { transform: nextTr }], { duration: 1, fill: "forwards" });
                              ok = verifyPreShift();
                            }
                            if (!ok && !shiftHasActiveTranslate) {
                              if (preShiftAnim) {
                                try { preShiftAnim.cancel(); } catch {}
                                preShiftAnim = null;
                              }
                              const sheetOv = createAdoptedOverride(shiftTarget);
                              if (sheetOv) {
                                preShiftSheet = sheetOv;
                                const supVal = buildSuppressedTransitionPropValue(shiftTarget, shiftCs, ["translate"]);
                                if (sheetOv.set("translate", (baseShiftTx + preLocalDx) + "px " + (baseShiftTy + preLocalDy) + "px", supVal)) {
                                  ok = verifyPreShift();
                                }
                              }
                            }
                            if (ok && panelAt(...pt(seedRec.cross, winMid))) {
                              hitCross = seedRec.cross;
                              hitMain = winMid;
                              basePanelRect = panel.getBoundingClientRect();
                              preOk = true;
                              break;
                            }
                            if (preShiftAnim) {
                              try { preShiftAnim.cancel(); } catch {}
                              preShiftAnim = null;
                            }
                            if (preShiftSheet) {
                              try { preShiftSheet.restore(); } catch {}
                              preShiftSheet = null;
                            }
                          }
                          if (!preOk) return null;
                        }
                        const tParent = composedParentOf(targetEl);
                        const tParentM = getCumulativeLinearMatrix(tParent);
                        const tpDet = tParentM.a * tParentM.d - tParentM.b * tParentM.c;
                        const tParentInv = Math.abs(tpDet) > 1e-6 ? tParentM.inverse() : { a: 1, b: 0, c: 0, d: 1 };
                        const tpRect0 = tParent instanceof Element ? tParent.getBoundingClientRect() : null;
                        const origTargetTransform = targetCs.transform && targetCs.transform !== "none" ? targetCs.transform : "";
                        let targetHasActiveTranslate = false;
                        try {
                          targetHasActiveTranslate = targetEl.getAnimations().some(
                            (a) => a.playState !== "idle" && a.playState !== "finished" && a.transitionProperty === "translate",
                          );
                        } catch {}
                        let baseTargetTx = 0;
                        let baseTargetTy = 0;
                        const baseTargetTStr = (targetCs.translate || "none").trim();
                        if (baseTargetTStr !== "none") {
                          const tToks = baseTargetTStr.split(/\\s+/);
                          if (tToks[0] && tToks[0].endsWith("px")) baseTargetTx = parseFloat(tToks[0]) || 0;
                          if (tToks[1] && tToks[1].endsWith("px")) baseTargetTy = parseFloat(tToks[1]) || 0;
                        }
                        const outerAllows = (qCross, qMain) => {
                          if (qCross < 0.25 || qCross > viewCross - 0.25 || qMain < 0.25 || qMain > viewMain - 0.25) {
                            return false;
                          }
                          const wantDx = isY ? (qCross - hitCross) : (qMain - hitMain);
                          const wantDy = isY ? (qMain - hitMain) : (qCross - hitCross);
                          const lDx = tParentInv.a * wantDx + tParentInv.c * wantDy;
                          const lDy = tParentInv.b * wantDx + tParentInv.d * wantDy;
                          let oAnim = null;
                          let oSheet = null;
                          try {
                            const verifyOuterShift = () => {
                              const p1 = panel.getBoundingClientRect();
                              if (
                                Math.abs((p1.left - basePanelRect.left) - wantDx) > 1.5 ||
                                Math.abs((p1.top - basePanelRect.top) - wantDy) > 1.5
                              ) {
                                return false;
                              }
                              if (tpRect0 && tParent instanceof Element) {
                                const tp1 = tParent.getBoundingClientRect();
                                if (Math.abs(tp1.left - tpRect0.left) > 0.5 || Math.abs(tp1.top - tpRect0.top) > 0.5) {
                                  return false;
                                }
                              }
                              return true;
                            };
                            let ok = false;
                            if (typeof targetEl.animate === "function") {
                              oAnim = targetEl.animate(
                                [{ translate: lDx + "px " + lDy + "px" }, { translate: lDx + "px " + lDy + "px" }],
                                { duration: 1, fill: "forwards", composite: "add" },
                              );
                              ok = verifyOuterShift();
                              if (!ok) {
                                try { oAnim.cancel(); } catch {}
                                oAnim = null;
                                const nextTr = origTargetTransform
                                  ? "translate(" + lDx + "px, " + lDy + "px) " + origTargetTransform
                                  : "translate(" + lDx + "px, " + lDy + "px)";
                                oAnim = targetEl.animate([{ transform: nextTr }, { transform: nextTr }], { duration: 1, fill: "forwards" });
                                ok = verifyOuterShift();
                              }
                            }
                            if (!ok && !targetHasActiveTranslate) {
                              if (oAnim) {
                                try { oAnim.cancel(); } catch {}
                                oAnim = null;
                              }
                              const sheetOv = createAdoptedOverride(targetEl);
                              if (sheetOv) {
                                oSheet = sheetOv;
                                const supVal = buildSuppressedTransitionPropValue(targetEl, targetCs, ["translate"]);
                                if (sheetOv.set("translate", (baseTargetTx + lDx) + "px " + (baseTargetTy + lDy) + "px", supVal)) {
                                  ok = verifyOuterShift();
                                }
                              }
                            }
                            if (!ok) return null;
                            return panelAt(...pt(qCross, qMain));
                          } catch {
                            return null;
                          } finally {
                            if (oAnim) {
                              try { oAnim.cancel(); } catch {}
                            }
                            if (oSheet) {
                              try { oSheet.restore(); } catch {}
                            }
                          }
                        };
                        const mergeLineSegments = (rawSegs) => {
                          if (!rawSegs || rawSegs.length === 0) return [];
                          const sorted = rawSegs.slice().sort((a, b) => (positiveDir ? a.start - b.start : b.start - a.start));
                          const merged = [{
                            start: sorted[0].start,
                            startHit: sorted[0].startHit,
                            end: sorted[0].end,
                            endHit: sorted[0].endHit,
                            hits: sorted[0].hits.slice(),
                          }];
                          for (let i = 1; i < sorted.length; i++) {
                            const cur = sorted[i];
                            const prev = merged[merged.length - 1];
                            const overlaps = positiveDir ? cur.start <= prev.end + 0.5 : cur.start >= prev.end - 0.5;
                            if (overlaps) {
                              if (positiveDir ? cur.end > prev.end : cur.end < prev.end) {
                                prev.end = cur.end;
                                prev.endHit = cur.endHit;
                              }
                              for (const h of cur.hits) prev.hits.push(h);
                            } else {
                              merged.push({
                                start: cur.start,
                                startHit: cur.startHit,
                                end: cur.end,
                                endHit: cur.endHit,
                                hits: cur.hits.slice(),
                              });
                            }
                          }
                          for (const seg of merged) {
                            const rawHits = [seg.startHit, ...seg.hits, seg.endHit].sort((a, b) => (positiveDir ? a - b : b - a));
                            const dedup = [];
                            for (const h of rawHits) {
                              if (dedup.length === 0 || Math.abs(h - dedup[dedup.length - 1]) > 0.1) dedup.push(h);
                            }
                            seg.hits = dedup;
                          }
                          return merged;
                        };
                        const refinedOuter = [];
                        for (const rec of mergedVals) {
                          const segs = mergeLineSegments(segmentsByCross.get(rec.cross));
                          if (segs.length === 0) continue;
                          let foundSegIdx = -1;
                          let bestHit = null;
                          let bestEnd = null;
                          for (let si = segs.length - 1; si >= 0; si--) {
                            const seg = segs[si];
                            const hits = seg.hits;
                            const lastIdx = hits.length - 1;
                            const endOk = outerAllows(rec.cross, hits[lastIdx]);
                            if (endOk === null) return null;
                            if (endOk) {
                              foundSegIdx = si;
                              bestHit = hits[lastIdx];
                              bestEnd = seg.end;
                              break;
                            }
                            let hitIdx = -1;
                            for (let idx = lastIdx - 1; idx >= 0; idx--) {
                              const ok = outerAllows(rec.cross, hits[idx]);
                              if (ok === null) return null;
                              if (ok) {
                                hitIdx = idx;
                                break;
                              }
                            }
                            if (hitIdx !== -1) {
                              let lo = hits[hitIdx];
                              let hi = hits[hitIdx + 1];
                              const provenOver = positiveDir ? lo > padEdge + 2 : lo < padEdge - 2;
                              if (provenOver || Math.abs(hi - lo) <= 1.5) {
                                for (let k = 0; k < 8 && Math.abs(hi - lo) > 0.25; k++) {
                                  const mid = (lo + hi) / 2;
                                  const midOk = outerAllows(rec.cross, mid);
                                  if (midOk === null) return null;
                                  if (midOk) lo = mid;
                                  else hi = mid;
                                }
                                bestHit = lo;
                                bestEnd = (lo + hi) / 2;
                              } else {
                                bestHit = lo;
                                bestEnd = lo;
                              }
                              foundSegIdx = si;
                              break;
                            }
                          }
                          if (foundSegIdx === -1 || bestHit === null || bestEnd === null) continue;
                          let firstHit = bestHit;
                          let firstStart = bestHit;
                          for (let si = 0; si <= foundSegIdx; si++) {
                            const seg = segs[si];
                            const hits = seg.hits;
                            const startOk = outerAllows(rec.cross, hits[0]);
                            if (startOk === null) return null;
                            if (startOk) {
                              firstHit = hits[0];
                              firstStart = seg.start;
                              break;
                            }
                            let hitIdx = -1;
                            for (let idx = 1; idx < hits.length; idx++) {
                              const ok = outerAllows(rec.cross, hits[idx]);
                              if (ok === null) return null;
                              if (ok) {
                                hitIdx = idx;
                                break;
                              }
                            }
                            if (hitIdx !== -1) {
                              let loHit = hits[hitIdx];
                              let loMiss = hits[hitIdx - 1];
                              for (let k = 0; k < 8 && Math.abs(loHit - loMiss) > 0.25; k++) {
                                const mid = (loHit + loMiss) / 2;
                                const midOk = outerAllows(rec.cross, mid);
                                if (midOk === null) return null;
                                if (midOk) loHit = mid;
                                else loMiss = mid;
                              }
                              firstHit = loHit;
                              firstStart = (loHit + loMiss) / 2;
                              break;
                            }
                          }
                          refinedOuter.push({
                            cross: rec.cross,
                            afterStart: firstStart,
                            afterStartHit: firstHit,
                            afterEnd: bestEnd,
                            afterHit: bestHit,
                          });
                        }
                        return refinedOuter;
                      } finally {
                        if (preShiftAnim) {
                          try { preShiftAnim.cancel(); } catch {}
                        }
                        if (preShiftSheet) {
                          try { preShiftSheet.restore(); } catch {}
                        }
                      }
                    };
                    const scanUnclipped = (targets, fine) => {
                      if (!curRotated) {
                        const inlineTargets = targets.filter((t) => needsInlineMutationForEl(t.el, t.cs, scanAxis));
                        if (inlineTargets.length === 1) {
                          const sheetTargets = targets.filter((t) => t !== inlineTargets[0]);
                          const ignoredOuters = new Set(sheetTargets.map((t) => t.el));
                          const runShift = () => tryScanByShiftingChild(inlineTargets[0].el, inlineTargets[0].cs, fine, ignoredOuters);
                          const shifted =
                            sheetTargets.length > 0
                              ? withAncestorsUnclipped(sheetTargets, runShift, scanAxis)
                              : runShift();
                          if (shifted !== null) return shifted;
                        }
                      }
                      return withAncestorsUnclipped(targets, () => {
                      const afterRect = panel.getBoundingClientRect();
                      const dx = afterRect.left - panelRect.left;
                      const dy = afterRect.top - panelRect.top;
                      const dCross = isY ? dx : dy;
                      const dMain = isY ? dy : dx;
                      const viewMain = isY ? window.innerHeight : window.innerWidth;
                      const viewCross = isY ? window.innerWidth : window.innerHeight;
                      const afterStartEdge = isY ? afterRect.top : afterRect.left;
                      const afterEndEdge = isY ? afterRect.bottom : afterRect.right;
                      const mainMin = Math.max(0.25, afterStartEdge + 0.25);
                      const mainMax = Math.min(viewMain - 0.25, afterEndEdge - 0.25);
                      const crossMin = Math.max(0.25, (isY ? afterRect.left : afterRect.top) + 0.25);
                      const crossMax = Math.min(viewCross - 0.25, (isY ? afterRect.right : afterRect.bottom) - 0.25);
                      let lineCoords = sampleSet;
                      let mainSpacing = 8;
                      let maxMainSteps = 80;
                      if (fine) {
                        const fineCount = Math.min(300, Math.max(lineCount + 1, Math.ceil(span / 2)));
                        const fineLines = [];
                        const fineSeen = new Set(coarseSeen);
                        for (let i = 0; i < fineCount; i++) {
                          pushLine(fineLines, fineSeen, crossLo + (span * (i + 0.5)) / fineCount);
                        }
                        lineCoords = fineLines.length > 0 ? fineLines : sampleSet;
                        mainSpacing = 3;
                        maxMainSteps = 120;
                      }
                      const out = [];
                      for (const cross of lineCoords) {
                        const c = cross + dCross;
                        if (c < crossMin || c > crossMax) continue;
                        const fullStart = positiveDir ? Math.max(mainMin, nearLimit + dMain) : Math.min(mainMax, nearLimit + dMain);
                        const startScan = curRotated
                          ? (positiveDir ? mainMin : mainMax)
                          : (positiveDir ? Math.max(mainMin, padEdge + dMain) : Math.min(mainMax, padEdge + dMain));
                        const endScan = positiveDir ? mainMax : mainMin;
                        if (positiveDir ? endScan <= startScan : endScan >= startScan) continue;
                        const spanMain = Math.abs(endScan - startScan);
                        const steps = Math.min(maxMainSteps, Math.max(12, Math.ceil(spanMain / mainSpacing)));
                        const probeCoords = [];
                        for (let s = 0; s <= steps; s++) {
                          probeCoords.push(startScan + ((endScan - startScan) * s) / steps);
                        }
                        for (const mh of mainHints) {
                          const mv = mh + dMain;
                          if (positiveDir ? (mv > startScan && mv < endScan) : (mv < startScan && mv > endScan)) {
                            probeCoords.push(mv);
                          }
                        }
                        if (probeCoords.length > steps + 1) {
                          probeCoords.sort((a, b) => (positiveDir ? a - b : b - a));
                        }
                        let firstHit = null;
                        let prevMissBeforeFirst = null;
                        let bestHit = null;
                        let firstMissAfter = null;
                        for (let s = 0; s < probeCoords.length; s++) {
                          const v = probeCoords[s];
                          if (panelAt(...pt(c, v))) {
                            if (firstHit === null) {
                              firstHit = v;
                              if (s > 0) prevMissBeforeFirst = probeCoords[s - 1];
                            }
                            bestHit = v;
                            firstMissAfter = null;
                          } else if (bestHit !== null && firstMissAfter === null) {
                            firstMissAfter = v;
                          }
                        }
                        if (bestHit !== null) {
                          let afterHit = bestHit;
                          let afterEnd = bestHit;
                          if (firstMissAfter !== null) {
                            const ref = refineFloatBoundary(bestHit, firstMissAfter, c);
                            afterHit = ref.hit;
                            afterEnd = ref.edge;
                          } else {
                            const beyondEnd = positiveDir ? afterEndEdge + 0.5 : afterStartEdge - 0.5;
                            if (beyondEnd >= 0 && beyondEnd < viewMain && !panelAt(...pt(c, beyondEnd))) {
                              const ref = refineFloatBoundary(bestHit, beyondEnd, c);
                              afterHit = ref.hit;
                              afterEnd = ref.edge;
                            } else {
                              afterEnd = positiveDir ? Math.min(viewMain, afterEndEdge) : Math.max(0, afterStartEdge);
                            }
                          }
                          let afterStartHit = firstHit;
                          let afterStart = firstHit;
                          if (prevMissBeforeFirst !== null) {
                            const ref = refineFloatBoundary(firstHit, prevMissBeforeFirst, c);
                            afterStartHit = ref.hit;
                            afterStart = ref.edge;
                          } else if (!curRotated && (positiveDir ? fullStart < startScan : fullStart > startScan)) {
                            afterStartHit = startScan;
                            afterStart = startScan;
                          } else {
                            const beforeStart = positiveDir ? afterStartEdge - 0.5 : afterEndEdge + 0.5;
                            if (beforeStart >= 0 && beforeStart < viewMain && !panelAt(...pt(c, beforeStart))) {
                              const ref = refineFloatBoundary(firstHit, beforeStart, c);
                              afterStartHit = ref.hit;
                              afterStart = ref.edge;
                            } else {
                              afterStart = positiveDir ? Math.max(0, afterStartEdge) : Math.min(viewMain, afterEndEdge);
                            }
                          }
                          out.push({
                            cross,
                            afterStart: afterStart - dMain,
                            afterStartHit: afterStartHit - dMain,
                            afterEnd: afterEnd - dMain,
                            afterHit: afterHit - dMain,
                          });
                        }
                      }
                      return out;
                    }, scanAxis);
                    };
                    const evalLoss = (unclipped, otherTargets) => {
                      const step = positiveDir ? 1 : -1;
                      const measured = [];
                      for (const { cross, afterStart, afterStartHit, afterEnd, afterHit } of unclipped) {
                        if (panelAt(...pt(cross, afterHit))) continue;
                        const scanStart = positiveDir ? Math.max(nearLimit, panelStart + 0.25) : Math.min(nearLimit, panelStart - 0.25);
                        const nearInside = padEdge - step;
                        const hasNearInside =
                          !curRotated &&
                          (positiveDir ? nearInside >= scanStart && nearInside < afterHit : nearInside <= scanStart && nearInside > afterHit) &&
                          panelAt(...pt(cross, nearInside));
                        const hasAfterStart =
                          (positiveDir ? afterStartHit < afterHit : afterStartHit > afterHit) &&
                          panelAt(...pt(cross, afterStartHit));
                        let beforeEdge = null;
                        if (hasAfterStart || hasNearInside) {
                          const lo = hasAfterStart && hasNearInside
                            ? (positiveDir ? Math.max(afterStartHit, nearInside) : Math.min(afterStartHit, nearInside))
                            : (hasAfterStart ? afterStartHit : nearInside);
                          beforeEdge = refineFloatBoundary(lo, afterHit, cross).edge;
                        } else if (positiveDir ? afterStartHit < afterHit : afterStartHit > afterHit) {
                          const probeSteps = Math.min(32, Math.max(8, Math.ceil(Math.abs(afterHit - afterStartHit) / 6)));
                          let found = null;
                          for (let s = 1; s < probeSteps; s++) {
                            const v = afterStartHit + ((afterHit - afterStartHit) * s) / probeSteps;
                            if (panelAt(...pt(cross, v))) { found = v; break; }
                          }
                          if (found !== null) {
                            beforeEdge = refineFloatBoundary(found, afterHit, cross).edge;
                          }
                        }
                        if (!positiveDir && !curRotated && beforeEdge !== null) {
                          // Clamp Blink/WebKit's -1px fractional HitTestLocation bleed on negative overflow edges
                          // back to cur's physical clip boundary so top/left 3px losses are never under-counted.
                          const minClip = untransformed
                            ? Math.min(padEdge, ocmEdge)
                            : (beforeEdge < padEdge && beforeEdge >= padEdge - 1.25 && ocmEdge < padEdge - 1.25
                                ? padEdge
                                : Math.min(padEdge, ocmEdge));
                          if (beforeEdge < minClip) beforeEdge = minClip;
                        }
                        if (!curRotated && otherTargets && beforeEdge !== null && (positiveDir ? beforeEdge < padEdge - 2 : beforeEdge > padEdge + 2)) {
                          continue;
                        }
                        measured.push({ cross, afterStart, afterStartHit, afterEnd, afterHit, beforeEdge, preInsideHit: hasNearInside });
                      }
                      let candidates = measured;
                      if (otherTargets && otherTargets.length > 0 && measured.length > 0) {
                        // Prove cur itself enforces the active cutoff (coincident or nested double clip) rather than
                        // another clipper: lifting all OTHER clippers in the chain (keeping ONLY cur clipped) must NOT
                        // newly reveal the pixel just past beforeEdge or inside cur's boundary, and must keep afterHit clipped.
                        candidates = withAncestorsUnclipped(otherTargets, () => {
                          const afterRect = panel.getBoundingClientRect();
                          const dx = afterRect.left - panelRect.left;
                          const dy = afterRect.top - panelRect.top;
                          const dCross = isY ? dx : dy;
                          const dMain = isY ? dy : dx;
                          return measured.filter(({ cross, afterStartHit, afterHit, beforeEdge, preInsideHit }) => {
                            if (panelAt(...pt(cross + dCross, afterHit + dMain))) return false;
                            const nearInside = padEdge - step;
                            if (!curRotated && !preInsideHit && panelAt(...pt(cross + dCross, nearInside + dMain))) return false;
                            const probeCutoff = beforeEdge !== null
                              ? (positiveDir ? beforeEdge + 0.5 : Math.floor(beforeEdge) - 1)
                              : afterStartHit;
                            if (
                              (positiveDir ? probeCutoff <= afterHit : probeCutoff >= afterHit) &&
                              panelAt(...pt(cross + dCross, probeCutoff + dMain))
                            ) {
                              return false;
                            }
                            return true;
                          });
                        }, scanAxis);
                      }
                      let maxLoss = 0;
                      for (const { afterStart, afterEnd, beforeEdge } of candidates) {
                        const hitStart = beforeEdge !== null ? beforeEdge : afterStart;
                        const effectiveStart = !paintedClip ? hitStart : positiveDir ? Math.max(hitStart, ocmEdge) : Math.min(hitStart, ocmEdge);
                        const loss = positiveDir ? afterEnd - effectiveStart : effectiveStart - afterEnd;
                        if (loss > maxLoss) maxLoss = loss;
                      }
                      return Math.round(maxLoss) > 2 ? maxLoss : 0;
                    };
                    let loss = evalLoss(scanUnclipped([{ el: cur, cs: cst }], false), null);
                    if (loss < rawOver - 2 && span > 2) {
                      // Coarse-to-fine fallback whenever coarse lines fall short of the full axis overflow
                      // (e.g. narrow 3-4px slits or protrusions extending past a wider region).
                      loss = Math.max(loss, evalLoss(scanUnclipped([{ el: cur, cs: cst }], true), null));
                    }
                    if (loss === 0) {
                      const effBounds = !curRotated
                        ? { left: clipMinX, right: clipMaxX, top: clipMinY, bottom: clipMaxY }
                        : panelRect;
                      const allTargets = collectChainClippers(scanAxis, effBounds);
                      if (allTargets.length > 1) {
                        loss = evalLoss(scanUnclipped(allTargets, false), allTargets.slice(1));
                        if (loss < rawOver - 2 && span > 2) {
                          loss = Math.max(loss, evalLoss(scanUnclipped(allTargets, true), allTargets.slice(1)));
                        }
                      }
                    }
                    return loss;
                  };
                  if (clipsY) {
                    measuredClip = Math.max(
                      measuredClip,
                      measureAxisWithClipPath(true, true, padBottom, ocmBottom, panelRect.bottom, panelRect.top, bottom, top, left, right),
                      measureAxisWithClipPath(true, false, padTop, ocmTop, panelRect.top, panelRect.bottom, top, bottom, left, right),
                    );
                  }
                  if (clipsX) {
                    measuredClip = Math.max(
                      measuredClip,
                      measureAxisWithClipPath(false, true, padRight, ocmRight, panelRect.right, panelRect.left, right, left, top, bottom),
                      measureAxisWithClipPath(false, false, padLeft, ocmLeft, panelRect.left, panelRect.right, left, right, top, bottom),
                    );
                  }
                }
              } else {
                // Fast zero-DOM-mutation path for standard panels (clip-path: none).
                const buildCrossCandidates = (midCoord, loCoord, hiCoord) => {
                  const list = [midCoord];
                  const spanC = hiCoord - loCoord;
                  if (spanC > 4) {
                    for (const v of [loCoord + 2, hiCoord - 2]) {
                      if (Math.abs(v - midCoord) > 1) list.push(v);
                    }
                    const steps = Math.min(16, Math.max(4, Math.ceil(spanC / 24)));
                    for (let i = 1; i < steps; i++) {
                      const v = loCoord + (spanC * i) / steps;
                      if (Math.abs(v - midCoord) > 1) list.push(v);
                    }
                  }
                  return list;
                };
                const measureClippedEdge = (positiveDir, padEdge, ocmEdge, panelEnd, panelStart, farInView, viewLimit, crossCandidates, makePt) => {
                  const rawOver = positiveDir ? panelEnd - padEdge : padEdge - panelEnd;
                  if (rawOver <= 2) return 0;
                  const ocmOver = positiveDir ? panelEnd - ocmEdge : ocmEdge - panelEnd;
                  if (untransformed && ocmOver <= 2) return 0;
                  const hasOverflowInView = positiveDir ? farInView > padEdge : farInView < padEdge;
                  if (!hasOverflowInView) return 0;
                  const step = positiveDir ? 1 : -1;
                  const nearOut = positiveDir
                    ? Math.min(farInView, Math.max(panelStart + 1, padEdge + 1))
                    : Math.max(farInView, Math.min(panelStart - 1, padEdge - 1));
                  const checkEdge = untransformed ? ocmEdge : padEdge;
                  const spansEdge = positiveDir ? panelStart + 1 < checkEdge : panelStart - 1 > checkEdge;
                  const inside = checkEdge - step;
                  // Pick the first cross-axis coordinate where the panel is actually visible on this edge
                  // (handles orthogonal double-clipping where another ancestor clips the midpoint on the other axis).
                  let chosenCross = crossCandidates[0];
                  if (spansEdge && inside >= 0 && inside < viewLimit) {
                    let foundCross = null;
                    for (const c of crossCandidates) {
                      const ptC = (v) => makePt(c, v);
                      if (panelAt(...ptC(nearOut)) || panelAt(...ptC(inside))) {
                        foundCross = c;
                        break;
                      }
                    }
                    if (foundCross === null) return 0;
                    chosenCross = foundCross;
                  }
                  const pt = (v) => makePt(chosenCross, v);
                  let edge = padEdge;
                  if (panelAt(...pt(nearOut))) {
                    if (panelAt(...pt(farInView))) return 0;
                    let lo = Math.round(nearOut);
                    let hi = Math.round(farInView);
                    if (!panelAt(...pt(lo))) lo = positiveDir ? Math.floor(nearOut) : Math.ceil(nearOut);
                    if (panelAt(...pt(hi))) hi = positiveDir ? Math.ceil(farInView) : Math.floor(farInView);
                    while (Math.abs(hi - lo) > 1) {
                      const mid = lo + Math.trunc((hi - lo) / 2);
                      if (mid === lo || mid === hi) break;
                      if (panelAt(...pt(mid))) lo = mid;
                      else hi = mid;
                    }
                    edge = positiveDir ? hi : lo;
                    if (untransformed && (positiveDir ? edge < ocmEdge - 2 : edge > ocmEdge + 2)) {
                      return 0;
                    }
                    const outerOnly = collectOuterClippers().slice(1);
                    if (outerOnly.length > 0) {
                      const revealedByOuter = withAncestorsUnclipped(outerOnly, () => {
                        const afterRect = panel.getBoundingClientRect();
                        const dx = afterRect.left - panelRect.left;
                        const dy = afterRect.top - panelRect.top;
                        const [px, py] = pt(hi);
                        const [fx, fy] = pt(farInView);
                        return panelAt(px + dx, py + dy) || panelAt(fx + dx, fy + dy);
                      });
                      if (revealedByOuter) return 0;
                    }
                  } else {
                    if (spansEdge) {
                      if (inside >= 0 && inside < viewLimit && !panelAt(...pt(inside))) return 0;
                    }
                    if (panelAt(...pt(farInView))) return 0;
                    // For a transformed ancestor declaring overflow-clip-margin, engines differ on whether
                    // the clip-margin stays active (e.g. Firefox honors it while Chromium drops it). If outer
                    // clippers exist, check whether lifting only outer clippers reveals nearOut/farInView.
                    if (!untransformed && Math.abs(ocmEdge - padEdge) > 2) {
                      const outerOnly = collectOuterClippers().slice(1);
                      if (outerOnly.length > 0) {
                        const revealedByOuter = withAncestorsUnclipped(outerOnly, () => {
                          const afterRect = panel.getBoundingClientRect();
                          const dx = afterRect.left - panelRect.left;
                          const dy = afterRect.top - panelRect.top;
                          const [nx, ny] = pt(nearOut);
                          const [fx, fy] = pt(farInView);
                          return panelAt(nx + dx, ny + dy) || panelAt(fx + dx, fy + dy);
                        });
                        if (revealedByOuter) return 0;
                      }
                    }
                    edge = checkEdge;
                  }
                  if (paintedClip) {
                    edge = positiveDir ? Math.max(edge, ocmEdge) : Math.min(edge, ocmEdge);
                    const lastPainted = ocmEdge - step;
                    if ((positiveDir ? panelStart < lastPainted : panelStart > lastPainted) && collectOuterClippers().length > 1) {
                      // The panel must reach this edge. Otherwise an outer clipper cuts it earlier.
                      paintedClip.showPainted();
                      const reachesEdge = panelAt(...pt(lastPainted));
                      paintedClip.showNative();
                      if (!reachesEdge) return 0;
                    }
                  }
                  const rawEffOver = positiveDir ? panelEnd - edge : edge - panelEnd;
                  const effOver = Math.min(rawEffOver, Math.abs(panelEnd - panelStart));
                  return Math.round(effOver) > 2 ? effOver : 0;
                };
                if (clipsY) {
                  const crossXs = buildCrossCandidates(midX, Math.max(left, clipsX ? padLeft : -Infinity), Math.min(right, clipsX ? padRight : Infinity));
                  measuredClip = Math.max(
                    measuredClip,
                    measureClippedEdge(true, padBottom, ocmBottom, panelRect.bottom, panelRect.top, bottom, window.innerHeight, crossXs, (c, v) => [c, v]),
                    measureClippedEdge(false, padTop, ocmTop, panelRect.top, panelRect.bottom, top, window.innerHeight, crossXs, (c, v) => [c, v]),
                  );
                }
                if (clipsX) {
                  const crossYs = buildCrossCandidates(midY, Math.max(top, clipsY ? padTop : -Infinity), Math.min(bottom, clipsY ? padBottom : Infinity));
                  measuredClip = Math.max(
                    measuredClip,
                    measureClippedEdge(true, padRight, ocmRight, panelRect.right, panelRect.left, right, window.innerWidth, crossYs, (c, v) => [v, c]),
                    measureClippedEdge(false, padLeft, ocmLeft, panelRect.left, panelRect.right, left, window.innerWidth, crossYs, (c, v) => [v, c]),
                  );
                }
              }
              if (measuredClip > 2) {
                ancestorClipped = true;
                const reason =
                  paintContain && cst.overflowX === "visible" && cst.overflowY === "visible"
                    ? "contain:paint"
                    : cst.overflowX === "clip" || cst.overflowY === "clip"
                      ? "overflow:clip"
                      : "overflow:hidden";
                findings.push({
                  code: "ANCESTOR_CLIPPING",
                  severity: "error",
                  target: targetMeta(panel),
                  measured: {
                    clippedByPx: Math.round(measuredClip),
                    ancestorSelector: buildSelector(cur),
                  },
                  cause:
                    "Opened panel is clipped by ancestor " +
                    reason +
                    " (" +
                    buildSelector(cur) +
                    ") by " +
                    Math.round(measuredClip) +
                    "px",
                });
                break;
              }
              visitedClippers.push({ el: cur, cs: cst });
            }
          }
          paintedClip?.showPainted();
          if (inTopLayer(cur)) break;
          cur = composedParentOf(cur);
        }
        for (const clip of paintedClips) clip.showPainted();
      }

      // 4. Overlay occlusion (floating overlays only; in-flow panel scrolling beneath a sticky header or fixed banner is normal document flow)
      const inset = Math.min(8, panelRect.width / 4, panelRect.height / 4);
      const samplePoints = isInFlowDisclosure
        ? []
        : panelRect.width < 20 || panelRect.height < 20
          ? [[panelRect.left + panelRect.width / 2, panelRect.top + panelRect.height / 2]]
          : [
              [panelRect.left + panelRect.width / 2, panelRect.top + panelRect.height / 2],
              [panelRect.left + inset, panelRect.top + inset],
              [panelRect.right - inset, panelRect.top + inset],
              [panelRect.left + inset, panelRect.bottom - inset],
              [panelRect.right - inset, panelRect.bottom - inset],
            ];

      const panelHitTestable = getComputedStyle(panel).pointerEvents !== "none";
      for (const [px, py] of samplePoints) {
        if (!panelHitTestable) break;
        if (px < 0 || py < 0 || px > window.innerWidth || py > window.innerHeight) continue;
        const topEl = deepElementFromPoint(px, py) || document.elementsFromPoint(px, py)[0];
        if (!topEl) continue;
        const insidePanel = panel === topEl || composedContains(panel, topEl) || composedContains(posEl, topEl);
        const isToast = hasComposedAncestor(topEl, '[data-layer="toast"], [role="status"], [aria-live]');
        if (!insidePanel && !isToast) {
          // A clipped-away pixel has no panel underneath the apparent occluder.
          if (ancestorClipped && !panelAt(px, py)) continue;
          // Corner samples outside the panel's own clip-path or rotated geometry have no painted panel underneath, not an occluder.
          if (panelNeedsScanlines && !panelAt(px, py)) continue;
          findings.push({
            code: "OVERLAY_OCCLUDED",
            severity: "error",
            target: targetMeta(panel),
            measured: {
              occludedBy: buildSelector(topEl),
              pointX: Math.round(px),
              pointY: Math.round(py),
            },
            cause: "Opened panel is occluded by " + buildSelector(topEl) + " (z-index / stacking layer inversion)",
          });
          break;
        }
      }
    } finally {
      for (const fn of restorePe) {
        try { fn(); } catch {}
      }
      try {
        const clickTargets = 'button, a[href], input:not([type="hidden"]), select, textarea, summary, iframe, audio[controls], video[controls], [contenteditable]:not([contenteditable="false"]), [tabindex], [onclick], ' +
          ["button", "checkbox", "combobox", "link", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "radio", "slider", "spinbutton", "switch", "tab", "textbox", "treeitem"]
            .map((role) => '[role="' + role + '"]').join(", ");
        const takesClick = (el) => {
          const r = el.getBoundingClientRect();
          const hit = deepElementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return Boolean(hit && composedContains(el, hit));
        };
        const controls = paintedClips.length === 0 || findings.some((f) => f.code === "ANCESTOR_CLIPPING") ? []
          : collectShadowRoots(panel, true).flatMap((root) => Array.from(root.querySelectorAll(clickTargets)))
            .filter((el) => !el.matches(":disabled") && takesClick(el));
        let reported = false;
        for (const clip of paintedClips) {
          clip.showNative();
          const unclickable = reported ? [] : controls.filter((el) => !takesClick(el));
          if (unclickable.length === 0) continue;
          reported = true;
          findings.push({
            code: "ANCESTOR_CLIPPING",
            severity: "error",
            target: targetMeta(panel),
            measured: { unclickableControls: unclickable.length, ancestorSelector: buildSelector(clip.el) },
            cause: buildSelector(unclickable[0]) + " in the opened panel is visible but cannot be clicked at its center: it lies in the overflow-clip-margin area of a transformed ancestor (" +
              buildSelector(clip.el) + "), where Chromium ignores clicks",
          });
        }
      } finally {
        for (const clip of paintedClips) clip.showNative();
      }
    }

    // 5. Panel internal geometry & contrast (preserving contract contrast thresholds when supplied)
    const panelIdAttr = "kiku-panel-" + Math.random().toString(36).slice(2, 8);
    panel.setAttribute("data-kiku-panel-scan", panelIdAttr);
    const innerScan = scanGeometry({
      rootSelector: '[data-kiku-panel-scan="' + panelIdAttr + '"]',
      isMobile,
      normalTextMin: contrastOpts?.normalTextMin,
      largeTextMin: contrastOpts?.largeTextMin,
      collectComplexCandidates: true,
    });
    panel.removeAttribute("data-kiku-panel-scan");
    findings.push(...innerScan.findings);

    const active = resolveDeepActiveElement() || document.activeElement;
    const focusInsidePanel = Boolean(active && composedContains(panel, active));
    fieldAtOpening = { panel, field: focusedTextField(panel) };
    // The trigger can precede its panel in the DOM. Only promote its own visible,
    // explicitly modal target, never a dialog found elsewhere on the page.
    const actualModal = panel.matches("dialog:modal") || panel.getAttribute("aria-modal") === "true";
    const controlledModal = kind === "popover" && !!panel.id &&
      trigger.getAttribute("aria-controls")?.trim() === panel.id &&
      panel.matches('dialog:modal, [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]') &&
      isComposedVisible(panel);
    const focusableSel = 'details > summary:first-of-type:not([tabindex="-1"]), button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const visibleFocusables = Array.from(panel.querySelectorAll(focusableSel)).filter((el) => isVisible(el));
    if (panel.shadowRoot && isComposedVisible(panel)) {
      for (const el of panel.shadowRoot.querySelectorAll(focusableSel)) {
        if (isVisible(el) && isComposedVisible(el)) visibleFocusables.push(el);
      }
    }

    return {
      open: true,
      findings,
      complexCandidates: innerScan.complexCandidates,
      skippedComplexBackgroundCount: innerScan.skippedComplexBackgroundCount,
      panelSelector: buildSelector(panel),
      panelRole: panel.getAttribute("role"),
      controlledModal,
      actualModal,
      nonModalNativeDialog: panel.tagName === "DIALOG" && !actualModal,
      inFlowDisclosure,
      virtualMenu: panel.matches('[role="menu"][tabindex="0"]') &&
        trigger.matches('button[aria-haspopup="menu"], button[aria-haspopup="true"]') &&
        trigger.getAttribute("aria-expanded") === "true" && !!panel.id &&
        trigger.getAttribute("aria-controls") === panel.id &&
        !!panel.querySelector('[role="menuitem"]') && document.activeElement === panel,
      panelTrigger: buildSelector(trigger),
      focusInsidePanel,
      focusableCount: visibleFocusables.length,
    };
  }

  function scanPanelContrast(triggerSelector, adapter, kind, isMobile, contrastOpts) {
    const trigger = queryComposedSelector(triggerSelector);
    if (!trigger) return { findings: [], complexCandidates: [], skippedComplexBackgroundCount: 0 };
    const { panel } = resolvePanelAndPositioner(trigger, adapter, kind);
    if (!panel || !isVisible(panel)) return { findings: [], complexCandidates: [], skippedComplexBackgroundCount: 0 };
    const panelIdAttr = "kiku-panel-" + Math.random().toString(36).slice(2, 8);
    panel.setAttribute("data-kiku-panel-scan", panelIdAttr);
    const innerScan = scanGeometry({
      rootSelector: '[data-kiku-panel-scan="' + panelIdAttr + '"]',
      isMobile,
      normalTextMin: contrastOpts?.normalTextMin,
      largeTextMin: contrastOpts?.largeTextMin,
      contrastOnly: true,
      collectComplexCandidates: true,
    });
    panel.removeAttribute("data-kiku-panel-scan");
    return {
      findings: innerScan.findings,
      complexCandidates: innerScan.complexCandidates,
      skippedComplexBackgroundCount: innerScan.skippedComplexBackgroundCount,
    };
  }

  function getMenuHighlightState(triggerSelector, adapter, kind) {
    const trigger = queryComposedSelector(triggerSelector);
    if (!trigger) return { panelFound: false, itemCount: 0, sig: "" };
    const { panel } = resolvePanelAndPositioner(trigger, adapter, kind);
    if (!panel) return { panelFound: false, itemCount: 0, sig: "" };
    const isMenu = kind === "menu" && panel.matches('[role="menu"]');
    // This probe sends Down and Up. A horizontal menu uses a different axis.
    if (isMenu && panel.matches('[aria-orientation="horizontal" i]')) {
      return { panelFound: true, itemCount: 0, sig: "" };
    }
    const items = '[role="menuitem"], [role="option"], [data-slot="item"]';
    const rawItems = panel.querySelectorAll(isMenu ? items + ', [role="menuitemcheckbox"], [role="menuitemradio"]' : items);
    const itemsList = Array.from(rawItems).filter((node) => {
      if (node.hidden || !isVisible(node)) return false;
      if (!isMenu) return true;
      return node.closest('[role="menu"]') === panel && isComposedVisible(node) &&
        !node.closest(':disabled, [aria-disabled="true" i], [inert], [aria-hidden="true" i]');
    });
    const hasActiveMarker = (item) =>
      item.getAttribute("aria-selected") === "true" ||
      (item.hasAttribute("aria-current") && item.getAttribute("aria-current") !== "false") ||
      ["data-active", "data-focus", "data-highlighted", "data-selected"].some((name) =>
        item.hasAttribute(name) && item.getAttribute(name) !== "false"
      );
    const highlightedItems = itemsList.filter(hasActiveMarker);
    const activeEl = resolveDeepActiveElement() || document.activeElement;
    const activeIdx = activeEl ? itemsList.indexOf(activeEl) : -1;
    const activeDesc =
      trigger.getAttribute("aria-activedescendant") ||
      panel.getAttribute("aria-activedescendant") ||
      (activeEl ? activeEl.getAttribute("aria-activedescendant") : "") ||
      "";
    const sig =
      (activeEl ? buildSelector(activeEl) + "#" + activeIdx : "") +
      "|" +
      highlightedItems.map((item) => buildSelector(item) + "#" + itemsList.indexOf(item)).join(",") +
      "|" +
      activeDesc;
    return { panelFound: true, itemCount: itemsList.length, sig };
  }

  const tabGroups = new WeakMap();
  let nextTabGroup = 1;
  function getTabSelectionState(triggerSelector) {
    const trigger = queryComposedSelector(triggerSelector);
    if (!trigger) return { group: 0, tabCount: 0, selectedSig: "", focused: -1, onTrigger: false, key: "ArrowRight", members: "" };
    const list = trigger.closest('[role="tablist"]') || trigger.parentElement;
    if (list && !tabGroups.has(list)) tabGroups.set(list, nextTabGroup++);
    const tabs = list ? Array.from(list.querySelectorAll('[role="tab"]')).filter(t =>
      (t.closest('[role="tablist"]') || t.parentElement) === list &&
      !t.closest(':disabled, [inert], [aria-disabled="true"], [hidden]') && isVisible(t)
    ) : [];
    const active = resolveDeepActiveElement();
    const selected = tabs.filter(
      (t) =>
        t.getAttribute("aria-selected") === "true" ||
        t.hasAttribute("data-selected") ||
        t.getAttribute("data-state") === "active"
    );
    return {
      group: tabGroups.get(list) || 0,
      tabCount: tabs.includes(trigger) ? tabs.length : 0,
      key: list?.getAttribute("aria-orientation") === "vertical" ? "ArrowDown" : "ArrowRight",
      focused: tabs.indexOf(active),
      onTrigger: active === trigger,
      members: JSON.stringify([getComputedStyle(trigger).direction, ...tabs.map(buildSelector)]),
      selectedSig: selected.map(buildSelector).join(","),
    };
  }

  let nextFallbackCloseId = 0;
  function getFallbackCloseSelector(panelSelector, triggerSelector) {
    const panel = panelSelector ? queryComposedSelector(panelSelector) : null;
    if (panel) {
      const btn = panel.querySelector('[data-slot="close"], [aria-label*="Close"], [aria-label*="close"], [aria-label*="閉"]');
      if (btn && isVisible(btn) && isComposedVisible(btn)) {
        if (typeof ShadowRoot !== "undefined" && btn.getRootNode?.() instanceof ShadowRoot) {
          let cid = btn.getAttribute("data-kiku-close");
          if (!cid) {
            cid = "c-" + ++nextFallbackCloseId;
            btn.setAttribute("data-kiku-close", cid);
          }
          return '[data-kiku-close="' + cid + '"]';
        }
        return buildSelector(btn);
      }
    }
    return triggerSelector || null;
  }

  // Some libraries focus the element around a dialog. That is as good as the dialog when only scripts can focus the
  // element and nothing else in it is rendered. An empty box counts as something: a script may have made it a control.
  function holdsOnlyDialog(el, panel) {
    if (el === document.body || el === document.documentElement || el.tabIndex !== -1 || el.isContentEditable) return false;
    const holdsNothingElse = (node) => !hasUnmeasurableBox(node) && flatChildNodes(node).every((child) => {
      if (child.nodeType === 3) return !child.nodeValue.trim();
      if (child.nodeType !== 1 || child === panel || getComputedStyle(child).display === "none") return true;
      return composedContains(child, panel) && holdsNothingElse(child);
    });
    return composedContains(el, panel) && holdsNothingElse(el);
  }

  function focusTrapState(panelSelector) {
    const panel = queryComposedSelector(panelSelector);
    const active = resolveDeepActiveElement() || document.activeElement;
    if (panel && active && composedContains(panel, active)) return "inside";
    if (panel && active && panel.matches('dialog, [role="dialog"], [role="alertdialog"]') && holdsOnlyDialog(active, panel)) return "inside";
    const isRoot = active === document.body || active === document.documentElement;
    const isNativeModal = Boolean(panel && typeof panel.matches === "function" && panel.matches(":modal"));
    const rootIsInert = Boolean(isRoot && (isNativeModal || (typeof active.closest === "function" && active.closest("[inert]"))));
    const rootInteractive = Boolean(isRoot && !rootIsInert && (active.tabIndex >= 0 || active.isContentEditable));
    if (panel && (!active || (isRoot && !rootInteractive))) return "chrome";
    return "outside";
  }

  function isFocusInside(panelSelector) {
    return focusTrapState(panelSelector) === "inside";
  }

  // Focus often moves in when an opening transition or a timer ends, and may move out again. Where it is counts once
  // nothing is under way for two frames, or at the end of the window. Timers and animations that end later are left
  // out. Without tracked timers the whole window is watched.
  async function waitForFocusInside(panelSelector, windowMs, availableMs, tracksTimers) {
    const start = performance.now();
    const endsInTime = (animation) => {
      const end = animation.effect?.getComputedTiming().endTime;
      const left = (end - animation.currentTime) / Math.abs(animation.playbackRate);
      return animation.playState === "running" && performance.now() + left <= start + windowMs;
    };
    for (let quietFrames = 0; ;) {
      const elapsed = performance.now() - start;
      const panel = queryComposedSelector(panelSelector);
      if (!panel?.getClientRects().length) return false;
      if (quietFrames >= 2 || elapsed >= windowMs) return isFocusInside(panelSelector);
      if (elapsed >= availableMs) return false;
      const quiet = tracksTimers && window.__kikuKeyProbeControl?.("read", start + windowMs).pending === 0 &&
        ![...new Set([document, panel.getRootNode()])].some((root) => root.getAnimations?.().some(endsInTime));
      quietFrames = quiet ? quietFrames + 1 : 0;
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, Math.min(50, Math.min(windowMs, availableMs) - elapsed));
        requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
      });
    }
  }

  function isFocusOnTrigger(triggerSelector) {
    const trigger = queryComposedSelector(triggerSelector);
    const active = resolveDeepActiveElement() || document.activeElement;
    return Boolean(trigger && active && composedContains(trigger, active));
  }

  function isStillOpen(triggerSelector, adapter, kind) {
    const trigger = queryComposedSelector(triggerSelector);
    if (!trigger) return false;
    return isWidgetOpen(trigger, adapter, kind);
  }

  // Where the panel was right before Escape, if any of it could be seen then.
  let escapeSight = null;
  const scrollersOf = (el) => {
    const out = [document.scrollingElement || document.documentElement];
    for (let cur = composedParentOf(el); cur; cur = composedParentOf(cur)) if (!out.includes(cur)) out.push(cur);
    return out.map((node) => ({ node, left: node.scrollLeft, top: node.scrollTop }));
  };
  // Whether the user may still see or reach any of the panel, at once or by scrolling. A panel is gone only when each
  // box and text in it was measured out of reach. What cannot be measured counts as in sight: generated boxes,
  // image borders, reflections, and the copies that a filter on the panel or around it may paint elsewhere.
  function isPanelInSight(panel) {
    if (reachesViewport(panel, null, true)) return true;
    const paintsElsewhere = (cs) => cs.filter !== "none" || cs.borderImageSource !== "none" || !/^(?:none|)$/.test(cs.webkitBoxReflect ?? "");
    for (let cur = composedParentOf(panel); cur; cur = composedParentOf(cur)) if (paintsElsewhere(getComputedStyle(cur))) return true;
    const rest = [panel];
    for (let el; (el = rest.pop());) {
      const cs = getComputedStyle(el);
      if (cs.display === "none") continue;
      if (paintsElsewhere(cs) || hasUnmeasurableBox(el, cs)) return true;
      if (cs.visibility === "visible") {
        const reach = (value) => (value.match(/[\\d.]+px/g) ?? []).reduce((sum, px) => sum + parseFloat(px), 0);
        const grown = ({ inside, position, rect }, by) => ({ inside, position,
          rect: { left: rect.left - by, right: rect.right + by, top: rect.top - by, bottom: rect.bottom + by } });
        const box = { inside: false, position: cs.position, rect: el.getBoundingClientRect() };
        const around = reach(cs.boxShadow) + (cs.outlineStyle === "none" ? 0 : reach(cs.outlineWidth + " " + cs.outlineOffset));
        if (el.getClientRects().length && reachesViewport(el, grown(box, around), true)) return true;
        if (textParts(el).some((part) => reachesViewport(el, grown(part, reach(cs.textShadow)), true))) return true;
      }
      rest.push(...flatChildNodes(el).filter((node) => node.nodeType === 1));
    }
    return false;
  }

  // An exit may move or clip a panel away and leave its box in the document. Unless the page still marks it as open,
  // it may count as closed once nothing of it can be seen or reached. leftSight() tells the caller that the answer
  // rests on measured boxes and still needs the pictures to agree.
  function isOpenAfterEscape(triggerSelector, adapter, kind) {
    if (escapeSight) escapeSight.left = false;
    const trigger = queryComposedSelector(triggerSelector);
    if (!trigger || !isWidgetOpen(trigger, adapter, kind)) return false;
    const { panel } = resolvePanelAndPositioner(trigger, adapter, kind);
    if (kind === "tooltip" || !panel || panel !== escapeSight?.panel || isMarkedOpen(trigger, panel) || panel.matches(".is-open")) return true;
    if (isPanelInSight(panel)) return true;
    // Focus that returns to the trigger can scroll an open panel out of view.
    const { rect, scrollers } = escapeSight;
    const now = panel.getBoundingClientRect();
    const dx = scrollers.reduce((sum, s) => sum + s.left - s.node.scrollLeft, 0);
    const dy = scrollers.reduce((sum, s) => sum + s.top - s.node.scrollTop, 0);
    if ((dx !== 0 || dy !== 0) && Math.abs(now.left - rect.left - dx) <= 2 && Math.abs(now.top - rect.top - dy) <= 2) return true;
    escapeSight.left = true;
    return false;
  }

  function leftSight() {
    return Boolean(escapeSight?.left);
  }

  // Neither the focus nor a click on any part of the viewport reaches the panel that left the sight.
  function isEscapePanelUnreachable() {
    const panel = escapeSight?.panel;
    const active = resolveDeepActiveElement();
    if (!panel || (active && composedContains(panel, active))) return false;
    for (let x = 2; x < window.innerWidth; x += 8) {
      for (let y = 2; y < window.innerHeight; y += 8) {
        const hit = deepElementFromPoint(x, y);
        if (hit && composedContains(panel, hit)) return false;
      }
    }
    return true;
  }

  // An animation hides the panel without touching the page's DOM. Returns whether the panel is as asked.
  function hideEscapePanel(hide) {
    escapeSight?.hiding?.cancel();
    if (!hide || !escapeSight) return !hide;
    escapeSight.hiding = escapeSight.panel.animate({ opacity: [0, 0] }, { duration: 1, fill: "both" });
    return getComputedStyle(escapeSight.panel).opacity === "0";
  }

  // Keep the original nodes even if a portal stops matching its open-state selector.
  let escapePanel;
  let escapeFocus;
  function clearEscapeFocus() {
    if (escapeFocus) {
      escapeFocus.trigger.removeEventListener("focusin", escapeFocus.onFocus, true);
      window.__kikuKeyProbeControl?.("stop");
    }
    escapeFocus = undefined;
  }

  function observeEscapePopover(panel, noteState, reset) {
    // Native popovers can close without any DOM mutation. A reopen can
    // coalesce with another close before the queued toggle is delivered.
    const popover = panel?.hasAttribute("popover") ? panel : null;
    let active = true;
    const onToggle = event => {
      if (event.isTrusted && event.target === popover && event.newState === "closed") noteState();
    };
    const onBeforeToggle = event => {
      if (event.isTrusted && event.target === popover && event.newState === "open") reset();
      else if (event.isTrusted && event.target === popover && event.newState === "closed") {
        // Observe script-driven hidePopover() before a delayed toggle task crosses the deadline.
        queueMicrotask(() => { if (active) noteState(); });
      }
    };
    popover?.addEventListener("toggle", onToggle, true);
    popover?.addEventListener("beforetoggle", onBeforeToggle, true);
    return () => {
      active = false;
      popover?.removeEventListener("toggle", onToggle, true);
      popover?.removeEventListener("beforetoggle", onBeforeToggle, true);
    };
  }

  // The text field outside the panel that has had the focus since the panel opened, before Kiku pressed any key in it.
  let fieldAtOpening = null;
  function keptTextField(panel) {
    const field = focusedTextField(panel);
    return field && fieldAtOpening?.panel === panel && fieldAtOpening.field === field ? field : null;
  }

  // The text field outside the panel that the user is typing in, if any.
  function focusedTextField(panel) {
    const active = resolveDeepActiveElement();
    if (!(active instanceof HTMLElement) || (panel && composedContains(panel, active))) return null;
    if (active.readOnly) return null;
    const typesText = active instanceof HTMLInputElement
      ? !/^(?:button|checkbox|color|file|image|radio|range|reset|submit)$/.test(active.type)
      : active instanceof HTMLTextAreaElement || active.isContentEditable;
    return typesText && isVisible(active) && isComposedVisible(active) ? active : null;
  }

  function noteEscapeKey(event) {
    if (event.key !== "Escape" || !event.isTrusted) return;
    window.removeEventListener("keydown", noteEscapeKey, true);
    const panelState = escapePanel;
    if (!panelState) return;
    // The event timestamp can predate renderer IPC. Arm the cap at trusted key delivery.
    const pressedAt = performance.now();
    panelState.pressedAt = pressedAt;
    if (!panelState.grace) return;
    armEscapeCapMonitor(panelState);
    const { triggerSelector, adapter, kind, firstFrames, extraFrames, budgetMs } = panelState.grace;
    const trigger = queryComposedSelector(triggerSelector);
    if (trigger && kind !== "tooltip") {
      // Listen on the trigger: focus changes within a shadow root may never reach window.
      const focus = { selector: triggerSelector, trigger, start: pressedAt,
        field: keptTextField(panelState.panel), returnMs: isFocusOnTrigger(triggerSelector) ? 0 : null, check: null };
      focus.onFocus = () => {
        focus.returnMs = performance.now() - pressedAt;
        if (focus.check) queueMicrotask(focus.check);
      };
      trigger.addEventListener("focusin", focus.onFocus, true);
      escapeFocus = focus;
    }
    const due = pressedAt + budgetMs;
    const panel = panelState.panel;
    const expanded = trigger?.getAttribute("aria-expanded") === "true";
    const nodes = new Set([trigger, panel, panelState.scope].filter(Boolean));
    // Arm in the page. Some engines acknowledge the key command long after the first paint.
    panelState.observation = new Promise((resolve) => {
      let frames = firstFrames;
      let recheckFrames = extraFrames;
      let frame;
      let done = false;
      let closedWithinGrace = false;
      // Mutation delivery is independent of delayed paint/deadline callbacks. Keep
      // only a timely close of these nodes, and discard it if the overlay reopens.
      const noteState = () => {
        if (isOpenAfterEscape(triggerSelector, adapter, kind)) closedWithinGrace = false;
        else if (performance.now() <= due) closedWithinGrace = true;
      };
      const mutations = new MutationObserver(noteState);
      const stopPopover = observeEscapePopover(panel, noteState, () => { closedWithinGrace = false; });
      const parents = new Set([...nodes].map(node => node.parentNode).filter(Boolean));
      for (const node of new Set([...nodes, ...parents])) {
        mutations.observe(node, { attributes: nodes.has(node), childList: true });
      }
      const read = () => {
        const stillOpen = isOpenAfterEscape(triggerSelector, adapter, kind);
        const late = !stillOpen && !closedWithinGrace && performance.now() > due + 16;
        // Leaving the sight counts only in time. A panel that is really gone may have closed before the delay.
        if (late && !leftSight()) return { reason: "escape-observation-timeout" };
        return { stillOpen: stillOpen || late, focusRestored: isFocusOnTrigger(triggerSelector) };
      };
      const rememberMotion = () => {
        if (panel && !panelState.earlyEscapeProbe) {
          const { found, specs } = scanEscapeBorderline(panelState, 350);
          if (found.length || panelState.verifiedEscapeMotion || specs.length) {
            panelState.earlyEscapeProbe = { specs };
          } else {
            panelState.earlyEscapeProbe = null;
            borderlineCandidates.clear();
            borderlineGroups.clear();
          }
        }
      };
      const firstPaint = requestAnimationFrame(() => {
        if (done || !panel?.isConnected) return;
        const state = read();
        if (!state.stillOpen) return;
        rememberMotion();
        if (panelState.verifiedEscapeMotion) finish(state);
      });
      const finish = (state) => {
        done = true;
        mutations.disconnect();
        stopPopover();
        clearTimeout(deadline);
        clearTimeout(start);
        if (frame !== undefined) cancelAnimationFrame(frame);
        cancelAnimationFrame(firstPaint);
        if (!("reason" in state) && state.stillOpen) rememberMotion();
        if ("reason" in state || (!state.stillOpen && (kind === "tooltip" || state.focusRestored))) {
          panelState.stopCapObserver?.();
        }
        resolve(state);
      };
      const tick = () => {
        if (done) return;
        if (--frames === 0) {
          const state = read();
          if (!state.stillOpen || performance.now() >= due) { finish(state); return; }
          // A transition wrapper can stage a leave over several paints even
          // with no CSS motion. Markers only justify observing until the same
          // deadline. Only the actual disappearance counts as closure.
          const leaving = expanded && state.focusRestored && trigger.getAttribute("aria-expanded") === "false" &&
            panel?.isConnected && panel.hasAttribute("data-transition") &&
            panel.getAnimations({ subtree: true }).length === 0;
          if (!leaving && !recheckFrames) { finish(state); return; }
          frames = leaving ? 1 : recheckFrames;
          recheckFrames = 0;
        }
        frame = requestAnimationFrame(tick);
      };
      const deadline = setTimeout(() => finish(read()), Math.max(0, due - performance.now()));
      // Let the key handler commit its DOM changes before requesting the first frame.
      const start = setTimeout(() => { if (!done) frame = requestAnimationFrame(tick); }, 0);
    });
    if (escapeFocus) {
      const focus = escapeFocus;
      // Arm after the probe's own timers, before the page processes the trusted key.
      window.__kikuKeyProbeControl?.("start");
      panelState.observation.then(() => {
        if (escapeFocus === focus) window.__kikuKeyProbeControl?.("seal");
      });
    }
    panelState.onDelivery?.();
  }

  function escapeObservation(deliveryWaitMs) {
    const pending = escapePanel;
    if (!pending?.grace) return { reason: "escape-observation-timeout" };
    if (pending.observation) return pending.observation;
    if (deliveryWaitMs <= 0) return { reason: "escape-key-not-delivered" };
    // Acknowledgement can also arrive before dispatch. Wait for the trusted event,
    // without accepting a DOM change as proof of an input we never observed.
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.onDelivery = null;
        if (escapePanel === pending) window.removeEventListener("keydown", noteEscapeKey, true);
        resolve({ reason: "escape-key-not-delivered" });
      }, deliveryWaitMs);
      pending.onDelivery = () => {
        clearTimeout(timer);
        pending.onDelivery = null;
        resolve(pending.observation);
      };
    });
  }

  async function observeEscapeFocus(windowMs, availableMs) {
    const focus = escapeFocus;
    if (!focus) return { status: "timeout" };
    const until = focus.start + windowMs;
    const deadline = Math.min(until, performance.now() + availableMs);
    return new Promise(resolve => {
      let timer;
      const finish = result => {
        clearTimeout(timer);
        focus.check = null;
        if (escapeFocus === focus) clearEscapeFocus();
        resolve(result);
      };
      const check = () => {
        const now = performance.now();
        if (queryComposedSelector(focus.selector) !== focus.trigger) return finish({ status: "timeout" });
        if (isFocusOnTrigger(focus.selector)) {
          const returnMs = focus.returnMs ?? (now - focus.start);
          if (focus.start + returnMs > deadline) return finish({ status: "timeout" });
          return finish({ status: "restored", elapsedMs: Math.round(returnMs) });
        }
        if (now >= deadline) {
          const pending = window.__kikuKeyProbeControl?.("read").pending;
          if (deadline < until || pending) return finish({ status: "timeout" });
          return finish({ status: focus.field && focusedTextField(null) === focus.field ? "kept" : "not-restored" });
        }
        clearTimeout(timer);
        timer = setTimeout(check, Math.ceil(deadline - now));
      };
      focus.check = check;
      check();
    });
  }

  function rememberEscapePanel(triggerSelector, adapter, kind, panelSelector, firstFrames, extraFrames, budgetMs) {
    const trigger = queryComposedSelector(triggerSelector);
    const resolved = trigger && resolvePanelAndPositioner(trigger, adapter, kind);
    const panel = resolved?.panel || (panelSelector && queryComposedSelector(panelSelector));
    const scope = resolved?.positioner || panel;
    const before = new Map();
    if (scope?.isConnected) {
      for (const animation of motionAt(scope)) {
        if (animation.playState !== "running" || !(animation.effect?.target instanceof Element)) continue;
        if (!Number.isFinite(animation.playbackRate) || animation.playbackRate === 0) continue;
        const timing = animation.effect.getComputedTiming();
        if (timing.iterations === Infinity) continue;
        const { effectiveActiveDuration } = computeEffectiveTiming(timing);
        const wallActiveDuration = typeof effectiveActiveDuration === "number"
          ? effectiveActiveDuration / Math.abs(animation.playbackRate)
          : NaN;
        if (Number.isFinite(wallActiveDuration)) {
          before.set(animation, [animation.startTime, animation.playbackRate, wallActiveDuration]);
        }
      }
    }
    escapeSight = panel && isPanelInSight(panel)
      ? { panel, rect: panel.getBoundingClientRect(), scrollers: scrollersOf(panel) } : null;
    clearEscapeFocus();
    escapePanel?.stopCapObserver?.();
    borderlineCandidates.clear();
    borderlineGroups.clear();
    escapePanel = {
      panel, scope, before, observation: null, onDelivery: null,
      pressedAt: null, capDue: null, capSnapshot: null, noteCapState: null, stopCapObserver: null, finalizeCapSnapshot: null,
      earlyEscapeProbe: null, verifiedEscapeAnimations: null,
      verifiedEscapeMotion: null, verifiedEscapeFinding: null, pendingBorderlineAnimations: null,
      grace: budgetMs > 0 ? { triggerSelector, adapter, kind, firstFrames, extraFrames, budgetMs } : null,
    };
    window.addEventListener("keydown", noteEscapeKey, true);
    const prewarmDpr = hasBorderlineShadowCandidateInScope(scope || panel)
      ? (Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1)
      : null;
    return { prewarmDpr };
  }

  function exitMotionFinding(panel, motion) {
    return motion.durationMs > 16 && matchMedia("(prefers-reduced-motion: reduce)").matches
      ? motionFinding(panel, motion, "Overlay exit motion exceeds 16ms under prefers-reduced-motion: reduce") : null;
  }

  // Sample while the panel is still attached. Only a later positive pixel
  // measurement can promote this conditional value change to verified motion.
  function rememberBorderlineMotion(item, panel, animation, timing, ignoreSelfVisibility, motion) {
    if (item.escapeMotion && item.escapeMotion.durationMs >= motion.durationMs) return;
    const previous = borderlinePaintCache.get(item.el);
    borderlinePaintCache.set(item.el, new Map(previous).set(item.key, true));
    try {
      if (!hasAnimatedValueChange(animation, timing.target, ignoreSelfVisibility)) return;
      item.escapeAnimation = animation;
      item.escapeMotion = motion;
      item.escapeMotionFinding = exitMotionFinding(panel, motion);
      if (escapePanel?.pendingBorderlineAnimations) escapePanel.pendingBorderlineAnimations.add(animation);
    } finally {
      if (previous) borderlinePaintCache.set(item.el, previous);
      else borderlinePaintCache.delete(item.el);
    }
  }

  function collectEscapeMotion(panel, scope, before, budgetMs, alreadyVerified = null) {
    const found = [];
    let maxMotion = null;
    const activeRoot = scope?.isConnected ? scope : panel;
    if (!activeRoot?.isConnected) return { found, maxMotion };
    for (const animation of motionAt(activeRoot)) {
      const timing = runningMotionTiming(animation);
      if (!timing || timing.infinite || !(timing.activeDuration > 0 && timing.activeDuration <= 2000 && timing.delay < budgetMs)) continue;
      // Do not mistake a still-running entrance or unrelated descendant for an exit.
      const prior = before.get(animation);
      if (prior && (prior[0] === null || prior[0] === animation.startTime) &&
          prior[1] === animation.playbackRate && prior[2] === timing.activeDuration) continue;
      const ignoreSelfVisibility = timing.target === panel || timing.target === activeRoot;
      const candidates = collectBorderlineShadows && panel.isConnected ? new Set() : null;
      const motion = { durationMs: timing.activeDuration, animationType: timing.animationType, infinite: false };
      let running;
      escapeMotionCandidates = candidates;
      try {
        running = alreadyVerified?.has(animation) || runningMotion(animation, ignoreSelfVisibility, timing);
      } finally {
        escapeMotionCandidates = null;
      }
      if (!running) {
        if (candidates) {
          for (const item of candidates) {
            rememberBorderlineMotion(item, panel, animation, timing, ignoreSelfVisibility, motion);
          }
        }
        continue;
      }
      found.push(animation);
      if (!maxMotion || motion.durationMs > maxMotion.durationMs) maxMotion = motion;
    }
    return { found, maxMotion };
  }

  // Isolated paint verification can outlast the overlay. Freeze closure in the
  // widget document, and use it only when an exit is confirmed to be painted.
  function armEscapeCapMonitor(panelState) {
    if (panelState.finalizeCapSnapshot) return;
    const { panel, scope, grace } = panelState;
    const { triggerSelector, adapter, kind } = grace;
    const capDue = (panelState.pressedAt ?? performance.now()) + 350;
    panelState.capDue = capDue;
    const open = () => isOpenAfterEscape(triggerSelector, adapter, kind);
    let closedWithinCap = !open() && performance.now() <= capDue;
    let observedOpenAfterCap = open() && performance.now() > capDue;
    const noteState = () => {
      if (open()) {
        closedWithinCap = false;
        if (performance.now() > capDue) observedOpenAfterCap = true;
      } else if (performance.now() <= capDue) {
        closedWithinCap = true;
      }
    };
    panelState.noteCapState = noteState;
    const mutations = new MutationObserver(noteState);
    const nodes = new Set([queryComposedSelector(triggerSelector), panel, scope].filter(Boolean));
    for (let node = composedParentOf(panel); node; node = composedParentOf(node)) nodes.add(node);
    for (const node of [...nodes]) {
      if (node.parentNode && (node.parentNode.nodeType === 1 || node.parentNode.nodeType === 11)) {
        nodes.add(node.parentNode);
      }
    }
    for (const node of nodes) mutations.observe(node, { attributes: node.nodeType === 1, childList: true });
    const stopPopover = observeEscapePopover(panel, noteState, () => {
      closedWithinCap = false;
      if (performance.now() > capDue) observedOpenAfterCap = true;
    });
    let capTimer;
    let capRaf;
    let capAnim;
    // Sample before the widget's next frame can dismiss an overdue overlay.
    const watchCapFrame = () => {
      capRaf = undefined;
      if (panelState.capSnapshot) return;
      if (performance.now() > capDue) {
        if (open()) panelState.finalizeCapSnapshot();
        return;
      }
      // A panel that slides away ends its exit without a mutation.
      noteState();
      capRaf = requestAnimationFrame(watchCapFrame);
    };
    if (panelState.pressedAt != null && typeof Animation === "function" &&
        typeof KeyframeEffect === "function" && document.timeline) {
      try {
        capAnim = new Animation(new KeyframeEffect(null, null, 350.5), document.timeline);
        capAnim.startTime = panelState.pressedAt;
        capAnim.finished.then(() => {
          if (!panelState.capSnapshot && performance.now() > capDue && open()) panelState.finalizeCapSnapshot();
        }, () => {});
      } catch {
        capAnim = undefined;
      }
    }
    panelState.stopCapObserver = () => {
      mutations.disconnect();
      stopPopover();
      clearTimeout(capTimer);
      if (capRaf !== undefined) cancelAnimationFrame(capRaf);
      capRaf = undefined;
      if (capAnim) {
        try { capAnim.cancel(); } catch {}
        capAnim = undefined;
      }
    };
    panelState.finalizeCapSnapshot = () => {
      if (panelState.capSnapshot) return panelState.capSnapshot;
      if (mutations.takeRecords().length) noteState();
      panelState.stopCapObserver();
      const now = performance.now();
      const liveOpen = open();
      let snapshot;
      if (liveOpen || observedOpenAfterCap) {
        snapshot = { stillOpen: true };
      } else if (now <= capDue || closedWithinCap) {
        snapshot = { stillOpen: false };
      } else if (leftSight()) {
        snapshot = { stillOpen: true };
      } else {
        // Delayed observer delivery and a late dismissal are indistinguishable here.
        snapshot = { reason: "escape-observation-timeout" };
      }
      panelState.capSnapshot = snapshot;
      return snapshot;
    };
    capRaf = requestAnimationFrame(watchCapFrame);
    capTimer = setTimeout(panelState.finalizeCapSnapshot, Math.max(0, Math.ceil(capDue - performance.now())));
  }

  function resetBorderlineScan() {
    borderlinePaintCache = new WeakMap();
    borderlineCandidates.clear();
    borderlineGroups.clear();
    borderlineShadowCount = 0;
    borderlineTextCount = 0;
  }

  function scanEscapeBorderline(panelState, budgetMs) {
    return withScanCache(() => collectEscapeBorderline(panelState, budgetMs));
  }

  function collectEscapeBorderline(panelState, budgetMs) {
    resetBorderlineScan();
    const { panel, scope, before } = panelState;
    panelState.verifiedEscapeMotion = null;
    panelState.verifiedEscapeFinding = null;
    panelState.pendingBorderlineAnimations = new Set();
    panelState.verifiedEscapeAnimations = new WeakSet();
    if (!panel || budgetMs <= 0) return { found: [], specs: [] };
    collectBorderlineShadows = true;
    let result;
    try {
      result = collectEscapeMotion(panel, scope, before, budgetMs, panelState.verifiedEscapeAnimations);
    } finally {
      collectBorderlineShadows = false;
    }
    const { found, maxMotion } = result;
    for (const animation of found) {
      // Conditional paint evidence must still go through resolveBorderlineShadow.
      panelState.verifiedEscapeAnimations.add(animation);
      panelState.pendingBorderlineAnimations.add(animation);
    }
    if (maxMotion) {
      panelState.verifiedEscapeMotion = maxMotion;
      panelState.verifiedEscapeFinding = exitMotionFinding(panel, maxMotion);
    }
    return { found, specs: groupBorderlineSpecs() };
  }

  function hasClosingMarker(panel, scope) {
    return [panel, scope].some(el => el?.isConnected &&
      el.matches('[data-state="closed"], [data-closing], [data-ending-style], [aria-hidden="true"], [inert]'));
  }

  async function probeBorderlineShadows(scopeKind, budgetMs = 350) {
    if (scopeKind === "escape" && escapePanel) {
      const panelState = escapePanel;
      if (panelState.grace) armEscapeCapMonitor(panelState);
      const early = panelState.earlyEscapeProbe;
      if (early) {
        panelState.earlyEscapeProbe = null;
        return early.specs;
      }
      const startAt = performance.now();
      const { found, specs } = scanEscapeBorderline(panelState, budgetMs);
      // Only the asynchronous fallback can wait for a newly committed closing marker.
      if (!found.length && !specs.length && budgetMs - (performance.now() - startAt) > 32 &&
          hasClosingMarker(panelState.panel, panelState.scope)) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        if (escapePanel !== panelState) return [];
        return scanEscapeBorderline(panelState, budgetMs).specs;
      }
      return specs;
    }
    resetBorderlineScan();
    if (scopeKind !== "page") return [];
    return withScanCache(() => {
      collectBorderlineShadows = true;
      try {
        scanReducedMotionPage();
      } finally {
        collectBorderlineShadows = false;
      }
      return groupBorderlineSpecs();
    });
  }

  function groupBorderlineSpecs() {
    const q256 = (v) => (Number.isFinite(v) ? Math.round(v * 256) : v);
    const specDedupKey = (spec) => JSON.stringify([
      spec.dpr,
      q256(spec.width),
      q256(spec.height),
      q256(spec.elLeft),
      q256(spec.elTop),
      spec.boxShadow,
      spec.borderTopLeftRadius,
      spec.borderTopRightRadius,
      spec.borderBottomRightRadius,
      spec.borderBottomLeftRadius,
      spec.borderTopWidth,
      spec.borderRightWidth,
      spec.borderBottomWidth,
      spec.borderLeftWidth,
      spec.opacity,
      spec.composited,
      spec.matrix,
      spec.own,
      spec.clips.map((cl) => (cl.kind === "box" ? { ...cl, tx: q256(cl.tx), ty: q256(cl.ty) } : cl)),
      spec.textProbe ?? null,
    ]);
    const shadowGroupIds = new Map();
    const textGroupIds = new Map();
    const shadowSpecs = [];
    const textSpecs = [];
    for (const [id, item] of borderlineCandidates.entries()) {
      borderlineCandidates.delete(id);
      if (!item.el?.isConnected) continue;
      const spec = buildBorderlineSpec(id, item.el, item.pseudo, getComputedStyle(item.el, item.pseudo), item.camBox, item.textProbe || null);
      if (!spec) continue;
      const isText = Boolean(item.textProbe);
      const groupsMap = isText ? textGroupIds : shadowGroupIds;
      const specsArr = isText ? textSpecs : shadowSpecs;
      const maxUnique = isText ? 128 : 32;
      const dKey = specDedupKey(spec);
      const existingGroupId = groupsMap.get(dKey);
      if (existingGroupId !== undefined) {
        borderlineGroups.get(existingGroupId).push(item);
      } else if (specsArr.length < maxUnique) {
        groupsMap.set(dKey, id);
        borderlineGroups.set(id, [item]);
        specsArr.push(spec);
      }
    }
    return shadowSpecs.concat(textSpecs);
  }

  function resolveBorderlineShadow(id, painted) {
    const items = borderlineGroups.get(id);
    if (!items) return;
    const val = Boolean(painted);
    for (const item of items) {
      let map = borderlinePaintCache.get(item.el);
      if (!map) {
        map = new Map();
        borderlinePaintCache.set(item.el, map);
      }
      map.set(item.key, val);
      // A positive isolated measurement confirms the scrub already performed
      // while the panel was attached. Do not scrub it a third time at settle.
      if (painted === true && item.escapeAnimation) {
        escapePanel?.verifiedEscapeAnimations?.add(item.escapeAnimation);
      }
      if (painted === true && escapePanel && item.escapeMotion &&
          item.escapeMotion.durationMs > (escapePanel.verifiedEscapeMotion?.durationMs ?? 0)) {
        escapePanel.verifiedEscapeMotion = item.escapeMotion;
        escapePanel.verifiedEscapeFinding = item.escapeMotionFinding ?? null;
      }
    }
    borderlineGroups.delete(id);
  }

  function escapeCapRemainingMs(panelState, now, availableMs) {
    return panelState?.capDue != null
      ? Math.max(0, Math.ceil(panelState.capDue - now) + (panelState.pressedAt != null ? 2 : 0))
      : Math.min(350, availableMs);
  }

  async function waitEscapeCapOrClosed(panelState, budgetMs, animations = []) {
    if (!panelState?.grace || budgetMs <= 0) return;
    const { triggerSelector, adapter, kind } = panelState.grace;
    if (!isOpenAfterEscape(triggerSelector, adapter, kind)) return;
    const { panel, scope } = panelState;
    const painted = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await new Promise((resolve) => {
      let settled = false;
      let deadline;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        mutations.disconnect();
        stopPopover();
        if (panelState.capDue != null && performance.now() > panelState.capDue) panelState.finalizeCapSnapshot?.();
        resolve();
      };
      const onState = () => {
        if (!isOpenAfterEscape(triggerSelector, adapter, kind)) done();
      };
      const mutations = new MutationObserver(onState);
      const nodes = new Set([queryComposedSelector(triggerSelector), panel, scope].filter(Boolean));
      for (let node = composedParentOf(panel); node; node = composedParentOf(node)) nodes.add(node);
      for (const node of [...nodes]) {
        if (node.parentNode && (node.parentNode.nodeType === 1 || node.parentNode.nodeType === 11)) {
          nodes.add(node.parentNode);
        }
      }
      for (const node of nodes) mutations.observe(node, { attributes: node.nodeType === 1, childList: true });
      const stopPopover = observeEscapePopover(panel, onState, () => {});
      if (!isOpenAfterEscape(triggerSelector, adapter, kind)) { done(); return; }
      deadline = setTimeout(done, budgetMs);
      if (animations.length) {
        Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
          panelState?.noteCapState?.();
          return painted();
        }).then(done);
      }
    });
  }

  async function waitEscapePendingMotion(availableMs) {
    const startAt = performance.now();
    const panelState = escapePanel;
    const animations = panelState?.pendingBorderlineAnimations ? [...panelState.pendingBorderlineAnimations] : [];
    if (!panelState?.grace || !animations.length) return;
    const { triggerSelector, adapter, kind } = panelState.grace;
    if (!isOpenAfterEscape(triggerSelector, adapter, kind)) return;
    const capRemaining = escapeCapRemainingMs(panelState, startAt, availableMs);
    if (panelState.capDue != null && startAt > panelState.capDue) panelState.finalizeCapSnapshot?.();
    const budgetMs = Math.min(availableMs, capRemaining);
    if (budgetMs <= 0) return;
    await waitEscapeCapOrClosed(panelState, budgetMs, animations);
  }

  async function settleEscapeMotion(availableMs) {
    const startAt = performance.now();
    const panelState = escapePanel;
    escapePanel = undefined;
    const { panel, scope, before, verifiedEscapeMotion: verifiedMotion, verifiedEscapeFinding: verifiedFinding } = panelState || {};
    const settled = finding => {
      const cap = panelState?.finalizeCapSnapshot?.();
      if (cap && "reason" in cap) return { finding, capReason: cap.reason };
      return { finding, stillOpen: cap?.stillOpen };
    };
    const capRemaining = escapeCapRemainingMs(panelState, startAt, availableMs);
    if (panelState?.capDue != null && startAt > panelState.capDue) panelState.finalizeCapSnapshot?.();
    const budgetMs = Math.min(availableMs, capRemaining);
    try {
      const unresolvedEscape = !verifiedMotion && Boolean(panelState?.grace) &&
        [...borderlineGroups.values()].some(items => items.some(item => item.escapeMotion));
      if (unresolvedEscape) {
        if (!panelState.capSnapshot && budgetMs > 0) {
          await waitEscapeCapOrClosed(panelState, budgetMs);
        }
        const cap = panelState.capDue == null || performance.now() > panelState.capDue
          ? panelState.finalizeCapSnapshot?.()
          : panelState.capSnapshot;
        const stillOpen = cap && !("reason" in cap)
          ? cap.stillOpen
          : (panelState.capDue == null && availableMs >= 350 &&
             isOpenAfterEscape(panelState.grace.triggerSelector, panelState.grace.adapter, panelState.grace.kind));
        if (!stillOpen) {
          return { finding: null, capReason: "escape-observation-timeout" };
        }
      }
      const waitForCloseHandlers = async (remainingBudget, animations = []) => {
        let waitDone = false;
        let deadline, turn, frame;
        const afterFinish = async () => {
          if (animations.length) {
            await Promise.allSettled(animations.map(animation => animation.finished));
            if (waitDone) return;
            panelState?.noteCapState?.();
          }
          // Two frames can run before a zero-delay close timer gets its turn.
          const painted = new Promise(resolve => {
            frame = requestAnimationFrame(() => {
              if (!waitDone) frame = requestAnimationFrame(resolve);
            });
          });
          await Promise.all([painted, new Promise(resolve => { turn = setTimeout(resolve, 0); })]);
        };
        try {
          await Promise.race([
            new Promise(resolve => { deadline = setTimeout(resolve, remainingBudget); }),
            afterFinish(),
          ]);
        } finally {
          waitDone = true;
          clearTimeout(deadline);
          clearTimeout(turn);
          if (frame !== undefined) cancelAnimationFrame(frame);
        }
      };
      const root = scope?.isConnected ? scope : panel;
      if (!root?.isConnected || !panel || budgetMs <= 0) return verifiedMotion ? settled(verifiedFinding) : null;
      const collect = () => withScanCache(() =>
        collectEscapeMotion(panel, scope, before, budgetMs, panelState?.verifiedEscapeAnimations));
      let { found: animations, maxMotion: longest } = collect();
      // If a framework just committed a closing marker, allow one animation frame for
      // the browser to expose the newly started transition/animation, but require
      // actually observed running motion before waiting or reporting a violation.
      if (!animations.length && budgetMs - (performance.now() - startAt) > 32 && hasClosingMarker(panel, root)) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        ({ found: animations, maxMotion: longest } = collect());
      }
      if (!animations.length || !longest) {
        if (!verifiedMotion) return unresolvedEscape ? settled(null) : null;
        const remainingBudget = Math.min(availableMs, escapeCapRemainingMs(panelState, performance.now(), availableMs));
        if (remainingBudget > 0 && panelState?.grace &&
            isOpenAfterEscape(panelState.grace.triggerSelector, panelState.grace.adapter, panelState.grace.kind)) {
          // Verified motion can leave getAnimations() or playState="running" right before
          // its .finished / animationend / transitionend close handler runs.
          await waitForCloseHandlers(remainingBudget);
        }
        return settled(verifiedFinding);
      }
      const finding = verifiedMotion && verifiedMotion.durationMs > longest.durationMs
        ? verifiedFinding : exitMotionFinding(panel, longest);
      const remainingBudget = Math.min(availableMs, escapeCapRemainingMs(panelState, performance.now(), availableMs));
      if (remainingBudget > 0) await waitForCloseHandlers(remainingBudget, animations);
      return settled(finding);
    } finally {
      panelState?.stopCapObserver?.();
      if (panelState) panelState.pendingBorderlineAnimations = null;
      borderlinePaintCache = new WeakMap();
      borderlineGroups.clear();
    }
  }

  function captureFocusVisualState(el) {
    const st = getComputedStyle(el);
    const childParts = [];
    // Child focus indicator (e.g. SVG \`a:focus-visible .rx-box { stroke: var(--focus); stroke-width: 3 }\`)
    // Every shape is read: the ring can follow any number of icon paths. The signature stays in the page.
    const childIndicators = el.querySelectorAll("rect, circle, ellipse, path, polygon, line, polyline, g, [data-focus-ring]");
    for (let i = 0; i < childIndicators.length; i++) {
      const cst = getComputedStyle(childIndicators[i]);
      childParts.push("c" + i + ":" + [cst.outlineStyle, cst.outlineWidth, cst.outlineColor, cst.boxShadow, cst.borderColor, cst.stroke, cst.strokeWidth, cst.fill].join(","));
    }
    let parentSig = "";
    // Immediate parent focus-within / :has(:focus-visible) wrapper (e.g. \`label:has(input:focus-visible)\`)
    const parent = el.parentElement;
    if (parent && parent !== document.body && parent !== document.documentElement) {
      const pst = getComputedStyle(parent);
      parentSig = "p:" + [pst.outlineStyle, pst.outlineWidth, pst.outlineColor, pst.boxShadow, pst.borderColor].join(",");
    }
    const pseudos = {};
    const pseudoParts = [];
    // Pseudo-element focus indicator (e.g. stretched card link \`a:focus-visible::after { outline: 2px solid ... }\`)
    for (const pseudo of ["::before", "::after"]) {
      const pst = getComputedStyle(el, pseudo);
      const rawOpacity = parseFloat(pst.opacity);
      const opacity = Number.isFinite(rawOpacity) ? Math.max(0, Math.min(1, rawOpacity)) : 1;
      const active = Boolean(
        pst.content &&
          pst.content !== "none" &&
          pst.content !== "normal" &&
          pst.display !== "none" &&
          pst.visibility !== "hidden" &&
          pst.visibility !== "collapse" &&
          opacity > 0
      );
      if (!active) {
        pseudos[pseudo] = {
          active: false,
          position: "static",
          opacity: 0,
          outlineStyle: "none",
          outlineWidthPx: 0,
          outlineColor: "",
          outlineOffsetPx: 0,
          boxShadow: "none",
          color: "",
          visibleBorders: [],
          borderSig: "",
          sig: "none~none~",
        };
        pseudoParts.push(pseudo + ":none~none~");
        continue;
      }
      const pOutlineWidthPx = parseFloat(pst.outlineWidth) || 0;
      const pOutlineActive = pst.outlineStyle !== "none" && pOutlineWidthPx >= 1;
      const normOutline = pOutlineActive
        ? [pst.outlineStyle, pst.outlineWidth, pst.outlineColor, pst.outlineOffset].join(",")
        : "none";
      const parsedShadow = parseBoxShadowLayers(pst.boxShadow, pst.color);
      const hasRenderableShadow = Boolean(
        pst.boxShadow &&
          pst.boxShadow !== "none" &&
          (parsedShadow === null ||
            parsedShadow.some(
              (l) => l.blur > 0.5 || l.spread > 0 || Math.abs(l.offsetX) >= 1 || Math.abs(l.offsetY) >= 1
            ))
      );
      const normBoxShadow = hasRenderableShadow ? pst.boxShadow : "none";
      const visibleBorders = [];
      for (const side of ["Top", "Right", "Bottom", "Left"]) {
        const bw = parseFloat(pst["border" + side + "Width"]) || 0;
        const bs = pst["border" + side + "Style"];
        if (bw >= 1 && bs && bs !== "none" && bs !== "hidden") {
          visibleBorders.push({
            side,
            width: bw,
            style: bs,
            color: pst["border" + side + "Color"],
          });
        }
      }
      const borderSig = visibleBorders
        .map((b) => b.side + ":" + b.width + ":" + b.style + ":" + b.color)
        .join(";");
      const hasCue = pOutlineActive || normBoxShadow !== "none" || borderSig !== "";
      const pSig = hasCue
        ? [normOutline, normBoxShadow, borderSig, opacity < 1 ? opacity.toFixed(3) : "1"].join("~")
        : "none~none~";
      pseudos[pseudo] = {
        active: true,
        position: pst.position,
        opacity,
        outlineStyle: pOutlineActive ? pst.outlineStyle : "none",
        outlineWidthPx: pOutlineWidthPx,
        outlineColor: pst.outlineColor,
        outlineOffsetPx: parseFloat(pst.outlineOffset) || 0,
        boxShadow: normBoxShadow,
        color: pst.color,
        visibleBorders,
        borderSig,
        sig: pSig,
      };
      pseudoParts.push(pseudo + ":" + pSig);
    }
    const pseudoSig = pseudoParts.join("|");
    const childSig = childParts.join("|");
    const nonRingSig = [
      st.borderColor,
      st.backgroundColor,
      st.textDecorationColor,
      st.stroke,
      st.strokeWidth,
      childSig,
      parentSig,
    ].join("|");
    const sig = [
      st.outlineStyle,
      st.outlineWidth,
      st.outlineColor,
      st.boxShadow,
      nonRingSig,
      pseudoSig,
    ].join("|");
    return {
      sig,
      nonRingSig,
      pseudoSig,
      pseudos,
      position: st.position,
      outlineStyle: st.outlineStyle,
      outlineWidthPx: parseFloat(st.outlineWidth) || 0,
      outlineColor: st.outlineColor,
      outlineOffsetPx: parseFloat(st.outlineOffset) || 0,
      boxShadow: st.boxShadow,
      color: st.color,
    };
  }

  function splitCssLayers(raw) {
    const chunks = [];
    let cur = "";
    let depth = 0;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === "(") depth++;
      else if (ch === ")" && depth > 0) depth--;
      if (ch === "," && depth === 0) {
        if (cur.trim()) chunks.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) chunks.push(cur.trim());
    return chunks;
  }

  function parseBoxShadowLayers(raw, fallbackColorCss) {
    if (!raw || raw === "none") return [];
    const chunks = splitCssLayers(raw);

    const layers = [];
    for (const chunk of chunks) {
      const tokens = [];
      let tok = "";
      let d = 0;
      for (let i = 0; i < chunk.length; i++) {
        const ch = chunk[i];
        if (ch === "(") d++;
        else if (ch === ")" && d > 0) d--;
        if (/\\s/.test(ch) && d === 0) {
          if (tok) tokens.push(tok);
          tok = "";
        } else {
          tok += ch;
        }
      }
      if (tok) tokens.push(tok);
      let inset = false;
      const lengths = [];
      let colorToken = null;
      for (const t of tokens) {
        if (t === "inset") {
          inset = true;
        } else if (/^-?(?:\\d+\\.?\\d*|\\.\\d+)(?:px|em|rem)?$/.test(t)) {
          lengths.push(parseFloat(t) || 0);
        } else {
          colorToken = colorToken ? colorToken + " " + t : t;
        }
      }
      const css = colorToken || fallbackColorCss;
      const parsed = parseRgba(css);
      if (!parsed) return null;
      layers.push({
        raw: chunk,
        inset,
        offsetX: lengths[0] || 0,
        offsetY: lengths[1] || 0,
        blur: lengths[2] || 0,
        spread: lengths[3] || 0,
        colorCss: css,
        color: parsed,
      });
    }
    return layers;
  }

  function rgbCss(c) {
    return "rgb(" + Math.round(c.r) + ", " + Math.round(c.g) + ", " + Math.round(c.b) + ")";
  }

  function evaluateFocusRingContrast(el, before, after) {
    // If any non-ring property changed (border, background, underline, child SVG, parent wrapper),
    // focus has another visible visual cue — skip conservatively for 0% FP.
    if (before.nonRingSig !== after.nonRingSig) return null;

    const outlineActive = after.outlineStyle !== "none" && after.outlineWidthPx >= 1;
    // Skip browser UA auto focus rings (dual-tone high-contrast halo rendered by the browser engine).
    if (outlineActive && after.outlineStyle === "auto") return null;

    const shadowChanged = after.boxShadow !== before.boxShadow && after.boxShadow !== "none";
    const pseudoChanged = before.pseudoSig !== after.pseudoSig;
    if (!outlineActive && !shadowChanged && !pseudoChanged) return null;

    const parentEl = composedParentOf(el);
    const parentBg = parentEl ? effectiveBackground(parentEl) : effectiveBackground(el);
    const selfBg = effectiveBackground(el);

    let bestRatio = -1;
    let bestRingColor = "";
    let bestAdjBg = "";
    let bestKind = outlineActive ? "outline" : "box-shadow";

    function updateBest(r, colorCss, adjBgColor, kind) {
      if (r > bestRatio) {
        bestRatio = r;
        bestRingColor = colorCss;
        bestAdjBg = rgbCss(adjBgColor);
        bestKind = kind;
      }
    }

    function evalOutlineIndicator(ringColor, colorCss, offsetPx, outerBg, innerBg, kind) {
      if (offsetPx > 0) {
        if (outerBg.complex || !outerBg.color) return false;
        updateBest(contrast(ringColor, outerBg.color), colorCss, outerBg.color, kind);
        return true;
      }
      if (offsetPx < 0) {
        if (innerBg.complex || !innerBg.color) return false;
        updateBest(contrast(ringColor, innerBg.color), colorCss, innerBg.color, kind);
        return true;
      }
      // Flush outline borders both edges; pass if it contrasts with either edge.
      if (outerBg.complex || innerBg.complex || !outerBg.color || !innerBg.color) return false;
      const rOuter = contrast(ringColor, outerBg.color);
      const rInner = contrast(ringColor, innerBg.color);
      const useInner = rInner > rOuter;
      updateBest(useInner ? rInner : rOuter, colorCss, useInner ? innerBg.color : outerBg.color, kind);
      return true;
    }

    if (outlineActive) {
      const ringColor = parseRgba(after.outlineColor);
      if (!ringColor) return null;
      if (!evalOutlineIndicator(ringColor, after.outlineColor, after.outlineOffsetPx, parentBg, selfBg, "outline")) {
        return null;
      }
    }

    if (shadowChanged) {
      const afterLayers = parseBoxShadowLayers(after.boxShadow, after.color);
      if (!afterLayers || afterLayers.length === 0) return null;
      const beforeLayers = parseBoxShadowLayers(before.boxShadow, before.color) || [];
      const beforeSet = new Set(beforeLayers.map((l) => l.raw));
      const newLayers = afterLayers.filter((l) => !beforeSet.has(l.raw));
      const evalLayers = newLayers.length > 0 ? newLayers : afterLayers;
      let checkedAnyCrisp = false;
      for (const layer of evalLayers) {
        // Soft blurred glows have spatially varying contrast — skip conservatively for 0% FP.
        if (layer.blur > 0.5) return null;
        if (layer.spread <= 0 && Math.abs(layer.offsetX) < 1 && Math.abs(layer.offsetY) < 1) continue;
        checkedAnyCrisp = true;
        const targetBg = layer.inset ? selfBg : parentBg;
        if (targetBg.complex || !targetBg.color) return null;
        updateBest(contrast(layer.color, targetBg.color), layer.colorCss, targetBg.color, "box-shadow");
      }
      if (!checkedAnyCrisp && !outlineActive && !pseudoChanged) return null;
    }

    if (pseudoChanged) {
      const withOpacity = (c, op) => (op < 1 ? { r: c.r, g: c.g, b: c.b, a: c.a * op } : c);
      for (const pseudo of ["::before", "::after"]) {
        const pb = before.pseudos?.[pseudo];
        const pa = after.pseudos?.[pseudo];
        if (!pa || !pa.active || (pb && pb.sig === pa.sig)) continue;
        const pseudoCb =
          pa.position === "absolute" ? (after.position !== "static" ? el : el.offsetParent || el) : el;
        const outerHost = composedParentOf(pseudoCb) || pseudoCb;
        const pOuterBg = effectiveBackground(outerHost);
        const pInnerBg = effectiveBackground(pseudoCb);

        const pOutlineActive = pa.outlineStyle !== "none" && pa.outlineWidthPx >= 1;
        if (pOutlineActive && pa.outlineStyle === "auto") return null;
        if (pOutlineActive) {
          const parsedOutline = parseRgba(pa.outlineColor);
          if (!parsedOutline) return null;
          if (
            !evalOutlineIndicator(
              withOpacity(parsedOutline, pa.opacity),
              pa.outlineColor,
              pa.outlineOffsetPx,
              pOuterBg,
              pInnerBg,
              pseudo + " outline"
            )
          ) {
            return null;
          }
        }

        const pShadowChanged = pa.boxShadow !== (pb ? pb.boxShadow : "none") && pa.boxShadow !== "none";
        if (pShadowChanged) {
          const pAfterLayers = parseBoxShadowLayers(pa.boxShadow, pa.color);
          if (!pAfterLayers || pAfterLayers.length === 0) return null;
          const pBeforeLayers = pb ? parseBoxShadowLayers(pb.boxShadow, pb.color) || [] : [];
          const pBeforeSet = new Set(pBeforeLayers.map((l) => l.raw));
          const pNewLayers = pAfterLayers.filter((l) => !pBeforeSet.has(l.raw));
          const pEvalLayers = pNewLayers.length > 0 ? pNewLayers : pAfterLayers;
          for (const layer of pEvalLayers) {
            if (layer.blur > 0.5) return null;
            if (layer.spread <= 0 && Math.abs(layer.offsetX) < 1 && Math.abs(layer.offsetY) < 1) continue;
            const targetBg = layer.inset ? pInnerBg : pOuterBg;
            if (targetBg.complex || !targetBg.color) return null;
            updateBest(
              contrast(withOpacity(layer.color, pa.opacity), targetBg.color),
              layer.colorCss,
              targetBg.color,
              pseudo + " box-shadow"
            );
          }
        }

        const pBorderChanged = pa.borderSig !== (pb ? pb.borderSig : "") && pa.visibleBorders.length > 0;
        if (pBorderChanged) {
          if (pOuterBg.complex || pInnerBg.complex || !pOuterBg.color || !pInnerBg.color) return null;
          const pbMap = new Map((pb?.visibleBorders || []).map((b) => [b.side, b]));
          const changedBorders = pa.visibleBorders.filter((b) => {
            const prev = pbMap.get(b.side);
            return !prev || prev.width !== b.width || prev.style !== b.style || prev.color !== b.color;
          });
          const evalBorders = changedBorders.length > 0 ? changedBorders : pa.visibleBorders;
          for (const b of evalBorders) {
            const parsedBorder = parseRgba(b.color);
            if (!parsedBorder) return null;
            const bColor = withOpacity(parsedBorder, pa.opacity);
            const rOuter = contrast(bColor, pOuterBg.color);
            const rInner = contrast(bColor, pInnerBg.color);
            const useInner = rInner > rOuter;
            updateBest(
              useInner ? rInner : rOuter,
              b.color,
              useInner ? pInnerBg.color : pOuterBg.color,
              pseudo + " border"
            );
          }
        }
      }
    }

    if (bestRatio >= 0 && bestRatio < 3.0) {
      return {
        ringContrastRatio: bestRatio,
        required: 3,
        ringColor: bestRingColor,
        adjacentBg: bestAdjBg,
        indicatorKind: bestKind,
      };
    }
    return null;
  }

  const preFocusStates = new Map();

  function effectiveComposedOpacity(el) {
    let op = 1;
    for (let cur = el; cur && cur.nodeType === 1; cur = composedParentOf(cur)) {
      const v = parseFloat(getComputedStyle(cur).opacity);
      if (Number.isFinite(v)) op *= v;
    }
    return op;
  }

  // Hit testing includes transparent padding, masked pixels and empty canvases.
  // Require a solid background across the target, not just a matching hit box.
  function coversFocusTarget(painter, style, area) {
    if (style.visibility !== "visible" || style.pointerEvents === "none") return false;
    if (parseRgba(style.backgroundColor)?.a !== 1) return false;
    for (let cur = painter; cur; cur = composedParentOf(cur)) {
      const st = cur === painter ? style : getComputedStyle(cur);
      if (Number(st.opacity) !== 1 || hasUnresolvedCompositing(st) ||
          st.clipPath !== "none" || st.clip !== "auto" ||
          st.perspective !== "none" || !keepsCornerOrientation(st)) return false;
    }
    return backgroundBoxCoverage(painter, style, backgroundLayerInfo(style).colorClip, area) === "full";
  }

  // Report an inset only if a single edge is identifiable. A flyout in the
  // middle of the page and a full-screen overlay have no scroll-padding fix.
  function focusInset(el, rect) {
    const root = document.documentElement;
    let container = root;
    for (let cur = composedParentOf(el); cur && cur !== root; cur = composedParentOf(cur)) {
      const st = getComputedStyle(cur);
      // Do not mix transformed screen distances with unscaled scrollport units.
      if (st.transform !== "none" || (st.scale && st.scale !== "none") ||
          (st.rotate && st.rotate !== "none") || (st.zoom && parseFloat(st.zoom) !== 1)) return {};
      if ((/(auto|scroll|hidden)/.test(st.overflowY) && cur.scrollHeight > cur.clientHeight) ||
          (/(auto|scroll|hidden)/.test(st.overflowX) && cur.scrollWidth > cur.clientWidth)) {
        container = cur;
        break;
      }
    }
    const box = container === root ? { left: 0, top: 0 } : container.getBoundingClientRect();
    const left = box.left + container.clientLeft;
    const top = box.top + container.clientTop;
    const right = left + container.clientWidth;
    const bottom = top + container.clientHeight;
    const edges = [];
    if (rect.top <= top && rect.bottom < bottom) edges.push(["top", rect.bottom - top]);
    if (rect.bottom >= bottom && rect.top > top) edges.push(["bottom", bottom - rect.top]);
    if (rect.left <= left && rect.right < right) edges.push(["left", rect.right - left]);
    if (rect.right >= right && rect.left > left) edges.push(["right", right - rect.left]);
    if (edges.length !== 1 || !(edges[0][1] > 0)) return {};
    return { obscurerEdge: edges[0][0], obscurerInset: Math.ceil(edges[0][1]),
      scrollContainer: container === root ? "html" : buildSelector(container) };
  }

  // Look up the paint stack after the key press. A :focus-within rule can
  // introduce a fixed bar even when no floating layer existed at rest.
  function detectFocusObscured(el, observation) {
    if (!el || !(el instanceof Element) || el.closest("[data-kiku-ignore]")) return null;
    if (!isVisible(el)) return null;
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (r.width < 4 || r.height < 4 || r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) return null;
    const left = Math.max(0, r.left);
    const right = Math.min(vw, r.right);
    const top = Math.max(0, r.top);
    const bottom = Math.min(vh, r.bottom);
    const w = right - left;
    const h = bottom - top;
    if (w < 2 || h < 2) return null;

    const clampX = (x) => Math.min(vw - 1, Math.max(0, x));
    const clampY = (y) => Math.min(vh - 1, Math.max(0, y));
    // Sample center plus all four perimeter corners inset by 0.5px so even 1-3px visible edges escape false positives.
    const points = [
      [clampX(left + w * 0.5), clampY(top + h * 0.5)],
      [clampX(left + 0.5), clampY(top + 0.5)],
      [clampX(right - 0.5), clampY(top + 0.5)],
      [clampX(left + 0.5), clampY(bottom - 0.5)],
      [clampX(right - 0.5), clampY(bottom - 0.5)],
    ];

    const labels = "labels" in el && el.labels ? Array.from(el.labels) : [];
    const area = { left, top, right, bottom };
    let primaryLayer = null;
    let primaryPainter = null;
    for (let i = 0; i < points.length; i++) {
      const hit = deepElementFromPoint(points[i][0], points[i][1]);
      if (!hit) return null;
      if (hit === el || composedContains(el, hit)) {
        observation.exposed = isComposedVisible(el, true) && !hasComposedAncestor(el, "[data-kiku-ignore]");
        return null;
      }
      if (composedContains(hit, el)) return null;
      if (labels.some((lbl) => composedContains(lbl, hit))) return null;

      let layer = null;
      let painter = null;
      for (let cur = hit; cur && cur.nodeType === 1; cur = composedParentOf(cur)) {
        const st = getComputedStyle(cur);
        if (!painter && coversFocusTarget(cur, st, area)) painter = cur;
        const pos = st.position;
        if (pos === "fixed" || pos === "sticky") {
          layer = cur;
          break;
        }
      }
      if (!layer || !painter || composedContains(layer, el)) return null;
      if (i === 0) {
        primaryLayer = layer;
        primaryPainter = painter;
      } else if (!composedContains(primaryPainter, hit) && !composedContains(primaryLayer, hit)) {
        return null;
      }
    }

    if (!primaryLayer || !primaryPainter) return null;
    const pRect = primaryPainter.getBoundingClientRect();
    return {
      obscuredBy: buildSelector(primaryPainter),
      obscurerPosition: getComputedStyle(primaryLayer).position,
      obscurerHeight: Math.round(pRect.height),
      ...focusInset(el, pRect),
      targetTop: Math.round(r.top),
      targetBottom: Math.round(r.bottom),
    };
  }

  function captureActiveFocusVisual() {
    const el = document.activeElement;
    if (!el || el === document.body || el === document.documentElement) return null;
    const deepEl = resolveDeepActiveElement() || el;
    const selector = buildSelector(deepEl);
    const before = preFocusStates.get(selector);
    const after = captureFocusVisualState(deepEl);
    const unchanged = before !== undefined && before.sig === after.sig;
    const lowContrastRing =
      before !== undefined && !unchanged ? evaluateFocusRingContrast(deepEl, before, after) : null;
    const observation = { exposed: false };
    const obscured = detectFocusObscured(deepEl, observation);
    return {
      selector,
      meta: targetMeta(deepEl),
      unchanged,
      lowContrastRing,
      obscured,
      exposed: observation.exposed,
      scrolled: Array.from(focusScrolls).some(([node, pos]) =>
        node.scrollTop !== pos.top || node.scrollLeft !== pos.left),
    };
  }

  const focusScrolls = new Map();

  function restoreFocusScroll() {
    const active = resolveDeepActiveElement();
    if (active && typeof active.blur === "function") active.blur();
    for (const [node, pos] of focusScrolls) {
      if (node.isConnected && (node.scrollTop !== pos.top || node.scrollLeft !== pos.left)) {
        node.scrollTo({ top: pos.top, left: pos.left, behavior: "instant" });
      }
    }
    focusScrolls.clear();
  }

  function listFocusablePreFocus() {
    focusScrolls.clear();
    const focusableQuery = 'button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]';
    const nodes = [];
    for (const r of collectShadowRoots(document, true)) {
      for (const el of r.querySelectorAll(focusableQuery)) {
        if (nodes.length >= 25) break;
        if (!isVisible(el) || !isComposedVisible(el) || hasComposedAncestor(el, "[data-kiku-ignore]")) continue;
        nodes.push(el);
      }
      if (nodes.length >= 25) break;
    }

    preFocusStates.clear();
    for (const el of nodes) {
      preFocusStates.set(buildSelector(el), captureFocusVisualState(el));
      for (let cur = composedParentOf(el); cur && !focusScrolls.has(cur); cur = composedParentOf(cur)) {
        focusScrolls.set(cur, { left: cur.scrollLeft, top: cur.scrollTop });
      }
    }
    return preFocusStates.size;
  }

  let hoverProbeStyles = [];
  const hoverTargets = new Map();

  function clearHoverProbeAttrs() {
    for (const el of hoverTargets.values()) {
      try { el.removeAttribute("data-kiku-hover-id"); } catch {}
    }
    hoverTargets.clear();
    for (const stEl of hoverProbeStyles) {
      try { stEl.remove(); } catch {}
    }
    hoverProbeStyles = [];
  }

  function setHoverProbeInstant(active) {
    for (const stEl of hoverProbeStyles) {
      try { stEl.remove(); } catch {}
    }
    hoverProbeStyles = [];
    if (!active) return;
    const cssText = "*, *::before, *::after { transition-property: none !important; transition-duration: 0s !important; transition-delay: 0s !important; animation-duration: 0s !important; animation-delay: 0s !important; }";
    const roots = collectShadowRoots(document, true);
    for (const r of roots) {
      const targetContainer = r === document ? (document.head || document.documentElement) : r;
      if (!targetContainer) continue;
      const stEl = document.createElement("style");
      stEl.setAttribute("data-kiku-hover-probe", "1");
      stEl.textContent = cssText;
      targetContainer.appendChild(stEl);
      hoverProbeStyles.push(stEl);
    }
  }

  function getHoverTextNodes(el) {
    const out = [];
    const check = (node) => {
      if (!isVisible(node) || !isComposedVisible(node)) return;
      if (hasComposedAncestor(node, '[aria-hidden="true"], [data-kiku-ignore]')) return;
      if (getDirectTextRects(node).length > 0) out.push(node);
    };
    check(el);
    for (const child of el.querySelectorAll("*")) {
      if (out.length >= 4) break;
      check(child);
    }
    return out;
  }

  function collectHoverColorRuleInfo(roots) {
    const colorPropRe = /(?:^|[{;\\s])(?:color|background(?:-color|-image)?|opacity|-webkit-text-fill-color|--[a-z0-9_-]+)\\s*:/i;
    const baseSelectors = new Set();
    const customProps = new Set();
    let hasOpaqueSheet = false;
    let hasBroadRule = false;

    const inspectRuleList = (rules, parentSelector) => {
      if (!rules) return;
      for (let i = 0; i < rules.length; i++) {
        const rule = rules[i];
        if (!rule) continue;
        if (rule.cssRules && rule.cssRules.length > 0 && !rule.selectorText) {
          inspectRuleList(rule.cssRules, parentSelector);
          continue;
        }
        const selText = rule.selectorText;
        if (selText && selText.includes(":hover")) {
          const cssText = rule.cssText || "";
          if (colorPropRe.test(cssText)) {
            for (const m of cssText.matchAll(/--[a-zA-Z0-9_-]+/g)) {
              customProps.add(m[0]);
            }
            for (const part of selText.split(",")) {
              if (!part.includes(":hover")) continue;
              const expanded = part.includes("&") && parentSelector ? part.replace(/&/g, parentSelector) : part;
              if (/:(?:not|has|is|where)\\([^)]*:hover/i.test(expanded)) {
                hasBroadRule = true;
                continue;
              }
              const cleaned = expanded
                .replace(/:hover\\b/g, "")
                .replace(/::[a-zA-Z0-9_-]+(?:\\([^)]*\\))?/g, "")
                .trim();
              if (!cleaned || cleaned === "*" || cleaned.includes("&") || /^[:\\s>+~]+$/.test(cleaned)) {
                hasBroadRule = true;
              } else {
                baseSelectors.add(cleaned);
              }
            }
          }
        }
        if (rule.cssRules && rule.cssRules.length > 0) {
          inspectRuleList(rule.cssRules, selText || parentSelector);
        }
      }
    };

    for (const r of roots) {
      const sheets = [];
      if (r.styleSheets) {
        for (let i = 0; i < r.styleSheets.length; i++) sheets.push(r.styleSheets[i]);
      }
      if (r.adoptedStyleSheets) {
        for (let i = 0; i < r.adoptedStyleSheets.length; i++) sheets.push(r.adoptedStyleSheets[i]);
      }
      for (const sheet of sheets) {
        try {
          inspectRuleList(sheet.cssRules, "");
        } catch {
          hasOpaqueSheet = true;
        }
      }
    }

    return {
      hasOpaqueSheet,
      hasBroadRule,
      baseSelectors: Array.from(baseSelectors),
      customProps: Array.from(customProps),
    };
  }

  function listHoverContrastCandidates(contrastOpts) {
    clearHoverProbeAttrs();
    const roots = collectShadowRoots(document, true);
    const hoverInfo = collectHoverColorRuleInfo(roots);
    if (!hoverInfo.hasOpaqueSheet && !hoverInfo.hasBroadRule && hoverInfo.baseSelectors.length === 0) {
      return [];
    }
    let uniqueCtxSeq = 0;
    const resolveHoverRuleContext = (el) => {
      if (hoverInfo.hasOpaqueSheet || hoverInfo.hasBroadRule) {
        return "u:" + ++uniqueCtxSeq;
      }
      const matched = [];
      for (let i = 0; i < hoverInfo.baseSelectors.length; i++) {
        const s = hoverInfo.baseSelectors[i];
        try {
          const mSelf = el.matches(s);
          const mAnc = !mSelf && Boolean(el.closest(s));
          const mDesc = Boolean(el.querySelector(s));
          if (mSelf || mAnc || mDesc) {
            matched.push(i + ":" + (mSelf ? "s" : "") + (mAnc ? "a" : "") + (mDesc ? "d" : ""));
          }
        } catch {
          return "u:" + ++uniqueCtxSeq;
        }
      }
      return matched.length > 0 ? matched.join(",") : null;
    };

    const normalMin = contrastOpts?.normalTextMin ?? 4.5;
    const largeMin = contrastOpts?.largeTextMin ?? 3.0;
    const sel = 'button:not(:disabled), a[href], [role="button"], [role="link"]';
    const seenSigs = new Set();
    const candidates = [];
    let idx = 0;

    for (const r of roots) {
      for (const el of r.querySelectorAll(sel)) {
        if (candidates.length >= 10) break;
        const ruleCtx = resolveHoverRuleContext(el);
        if (!ruleCtx) continue;
        if (!isVisible(el) || !isComposedVisible(el)) continue;
        if (hasComposedAncestor(el, '[data-kiku-ignore], [aria-hidden="true"], [inert], :disabled, [aria-disabled="true"]')) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 8 || rect.height < 8) continue;
        const st = getComputedStyle(el);
        if (st.pointerEvents === "none") continue;
        const textEls = getHoverTextNodes(el);
        if (textEls.length === 0) continue;

        let allRestPass = true;
        let hasSolidText = false;
        const restState = [];
        const restParts = [];
        for (const te of textEls) {
          const tst = getComputedStyle(te);
          if (isDisabledForContrast(te) || hasComplexTextEffect(te, tst)) continue;
          const fg = parseRgba(tst.color);
          const bgRes = effectiveBackground(te);
          if (!fg || bgRes.complex || !bgRes.color) continue;
          const fontSize = parseFloat(tst.fontSize) || 16;
          const fontWeight = parseInt(tst.fontWeight, 10) || 400;
          const isLarge = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
          const req = isLarge ? largeMin : normalMin;
          const ratio = contrast(fg, bgRes.color);
          if (ratio < req) {
            allRestPass = false;
            break;
          }
          hasSolidText = true;
          const bgCss = rgbCss(bgRes.color);
          restState.push({ color: tst.color, bg: bgCss });
          restParts.push(te.tagName + "." + Array.from(te.classList || []).sort().join(".") + ":" + tst.color + "@" + bgCss);
        }
        if (!allRestPass || !hasSolidText) continue;

        const cls = Array.from(el.classList || []).sort().join(" ");
        const customPropVals = hoverInfo.customProps.length > 0
          ? hoverInfo.customProps.map((p) => st.getPropertyValue(p).trim()).join("|")
          : "";
        const styleSig = ruleCtx + "|" + el.tagName + "|" + cls + "|" + restParts.join(",") + "|" + customPropVals + "|" + (el.getAttribute("style") || "");
        if (seenSigs.has(styleSig)) continue;
        seenSigs.add(styleSig);

        const hid = "h-" + ++idx;
        el.setAttribute("data-kiku-hover-id", hid);
        hoverTargets.set(hid, el);
        candidates.push({
          id: hid,
          selector: '[data-kiku-hover-id="' + hid + '"]',
          readableSelector: buildSelector(el),
          restState,
        });
      }
      if (candidates.length >= 10) break;
    }
    return candidates;
  }

  function evalHoverContrast(hoverId, restState, contrastOpts) {
    const el = hoverTargets.get(hoverId);
    if (!el || !el.isConnected) return null;
    try {
      if (!el.matches(":hover")) return null;
    } catch {
      return null;
    }
    if (!isVisible(el) || !isComposedVisible(el)) return null;
    const normalMin = contrastOpts?.normalTextMin ?? 4.5;
    const largeMin = contrastOpts?.largeTextMin ?? 3.0;
    const textEls = getHoverTextNodes(el);
    for (let i = 0; i < textEls.length; i++) {
      const te = textEls[i];
      const tst = getComputedStyle(te);
      if (isDisabledForContrast(te) || hasComplexTextEffect(te, tst)) continue;
      const fg = parseRgba(tst.color);
      const bgRes = effectiveBackground(te);
      if (!fg || bgRes.complex || !bgRes.color) continue;
      const bgCssStr = rgbCss(bgRes.color);
      const prev = restState && restState[i];
      if (prev && prev.color === tst.color && prev.bg === bgCssStr) continue;
      const fontSize = parseFloat(tst.fontSize) || 16;
      const fontWeight = parseInt(tst.fontWeight, 10) || 400;
      const isLarge = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
      const req = isLarge ? largeMin : normalMin;
      const ratio = contrast(fg, bgRes.color);
      if (ratio < req) {
        return {
          code: "COMPUTED_CONTRAST_FAIL",
          severity: "error",
          target: targetMeta(te),
          measured: {
            ratio,
            required: req,
            color: tst.color,
            effectiveBg: bgCssStr,
            fontSizePx: Math.round(fontSize),
            interactionState: "hover",
          },
          cause: "Rendered :hover text contrast ratio " + ratio + ":1 is below WCAG AA " + req + ":1",
        };
      }
    }
    return null;
  }

  const formProbeElements = new Map();
  let formProbeSubmitElements = [];
  let formSubmitBubbleListener = null;
  let origFormSubmit = null;

  function armFormSubmitNavigationBlock(active) {
    if (formSubmitBubbleListener) {
      window.removeEventListener("submit", formSubmitBubbleListener, false);
      for (const el of formProbeElements.values()) {
        try { el.removeEventListener("submit", formSubmitBubbleListener, false); } catch {}
      }
      formSubmitBubbleListener = null;
    }
    if (origFormSubmit) {
      HTMLFormElement.prototype.submit = origFormSubmit;
      origFormSubmit = null;
    }
    if (!active) return;
    formSubmitBubbleListener = (e) => {
      if (!e.defaultPrevented) e.preventDefault();
    };
    window.addEventListener("submit", formSubmitBubbleListener, false);
    for (const el of formProbeElements.values()) {
      try { el.addEventListener("submit", formSubmitBubbleListener, false); } catch {}
    }
    origFormSubmit = HTMLFormElement.prototype.submit;
    HTMLFormElement.prototype.submit = function () {};
  }

  function clearFormProbeState() {
    armFormSubmitNavigationBlock(false);
    for (const el of formProbeElements.values()) {
      try { el.removeAttribute("data-kiku-form-id"); } catch {}
    }
    formProbeElements.clear();
    for (const el of formProbeSubmitElements) {
      try { el.removeAttribute("data-kiku-submit-id"); } catch {}
    }
    formProbeSubmitElements = [];
  }

  function snapshotProbeTargets(selectors) {
    const activeModals = () => collectShadowRoots(document, false).flatMap(root =>
      Array.from(root.querySelectorAll("dialog:modal")));
    const available = (el, modals) => el?.isConnected && isVisible(el) && isComposedVisible(el) &&
      !hasComposedAncestor(el, ':disabled, [inert], [aria-disabled="true"]') &&
      modals.every(modal => composedContains(modal, el));
    const cover = el => {
      const r = el.getBoundingClientRect();
      const hit = deepElementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return composedContains(el, hit) ? null : hit;
    };
    const initialModals = activeModals();
    const targets = selectors.map(sel => {
      const el = queryComposedSelector(sel);
      return available(el, initialModals) ? { el, before: cover(el) } : null;
    });
    return index => {
      const modals = activeModals();
      return targets.slice(index + 1).some(target => {
        if (!target) return false;
        if (!available(target.el, modals)) return true;
        const after = cover(target.el);
        return after && after !== target.before;
      });
    };
  }

  function discoverTestableForms(isMobile, contrastOpts) {
    clearFormProbeState();
    const out = [];
    let idx = 0;
    const reqSel = 'input:not([type="hidden"]):not(:disabled), select:not(:disabled), textarea:not(:disabled), [role="textbox"], [role="combobox"]';
    const submitSel = 'button[type="submit"]:not(:disabled), button:not([type]):not(:disabled), input[type="submit"]:not(:disabled)';

    for (const r of collectShadowRoots(document, true)) {
      for (const form of r.querySelectorAll("form")) {
        if (out.length >= 3) break;
        if ((form.getAttribute("method") || "").toLowerCase() === "dialog") continue;
        if (!isVisible(form) || !isComposedVisible(form)) continue;
        if (hasComposedAncestor(form, '[data-kiku-ignore], [aria-hidden="true"], [inert]')) continue;

        let hasEmptyRequired = false;
        for (const ctrl of form.querySelectorAll(reqSel)) {
          const isReq = ctrl.hasAttribute("required") || ctrl.getAttribute("aria-required") === "true";
          if (!isReq) continue;
          if (!isVisible(ctrl) || !isComposedVisible(ctrl)) continue;
          if (hasComposedAncestor(ctrl, '[data-kiku-ignore], [aria-hidden="true"], [inert], :disabled, [aria-disabled="true"]')) continue;
          if (ctrl.tagName === "INPUT") {
            const t = (ctrl.getAttribute("type") || "text").toLowerCase();
            if (t === "checkbox") {
              if (!ctrl.checked) { hasEmptyRequired = true; break; }
              continue;
            }
            if (t === "radio") {
              const radioName = ctrl.getAttribute("name") || "";
              if (!radioName) {
                if (!ctrl.checked) { hasEmptyRequired = true; break; }
              } else {
                const groupControls = form.elements ? Array.from(form.elements) : Array.from(form.querySelectorAll("input"));
                const groupChecked = groupControls.some(
                  (el) =>
                    el &&
                    el.tagName === "INPUT" &&
                    (el.getAttribute("type") || "").toLowerCase() === "radio" &&
                    (el.getAttribute("name") || "") === radioName &&
                    el.checked
                );
                if (!groupChecked) { hasEmptyRequired = true; break; }
              }
              continue;
            }
          }
          const val = "value" in ctrl && typeof ctrl.value === "string" ? ctrl.value : (ctrl.textContent || "");
          if (val.trim().length === 0) {
            hasEmptyRequired = true;
            break;
          }
        }
        if (!hasEmptyRequired) continue;

        let submitBtn = null;
        for (const btn of form.querySelectorAll(submitSel)) {
          if (btn.hasAttribute("data-destructive") || hasComposedAncestor(btn, '[data-kiku-ignore], [aria-hidden="true"], [inert]')) continue;
          if (isVisible(btn) && isComposedVisible(btn)) {
            submitBtn = btn;
            break;
          }
        }
        if (!submitBtn) continue;

        const fid = "f-" + ++idx;
        const sid = "fs-" + idx;
        form.setAttribute("data-kiku-form-id", fid);
        submitBtn.setAttribute("data-kiku-submit-id", sid);
        formProbeElements.set(fid, form);
        formProbeSubmitElements.push(submitBtn);

        const formSelector = '[data-kiku-form-id="' + fid + '"]';
        const baseScan = scanGeometry({
          rootSelector: formSelector,
          isMobile,
          normalTextMin: contrastOpts?.normalTextMin,
          largeTextMin: contrastOpts?.largeTextMin,
        });
        const baselineKeys = baseScan.findings.map((f) => f.code + "|" + f.target.selector);
        out.push({
          id: fid,
          formSelector,
          submitSelector: '[data-kiku-submit-id="' + sid + '"]',
          readableSelector: buildSelector(form),
          baselineKeys,
        });
      }
      if (out.length >= 3) break;
    }
    return out;
  }

  const FORM_VALIDATION_CODES = new Set([
    "COMPUTED_CONTRAST_FAIL",
    "BROKEN_ARIA_REFERENCE",
    "INVALID_ARIA_STATE",
    "MISSING_ACCESSIBLE_NAME",
    "TEXT_OVERFLOW_CLIP",
    "ELEMENT_OVERLAP",
    "VIEWPORT_CLIPPING",
    "ANCESTOR_CLIPPING",
    "POSITIVE_TABINDEX",
  ]);

  function inspectSubmittedForm(formId, baselineKeys, isMobile, contrastOpts) {
    const form = formProbeElements.get(formId);
    if (!form || !form.isConnected || !isVisible(form) || !isComposedVisible(form)) {
      return { findings: [], complexCandidates: [], skippedComplexBackgroundCount: 0 };
    }
    const baseSet = new Set(baselineKeys || []);
    const afterScan = scanGeometry({
      rootSelector: '[data-kiku-form-id="' + formId + '"]',
      isMobile,
      normalTextMin: contrastOpts?.normalTextMin,
      largeTextMin: contrastOpts?.largeTextMin,
      collectComplexCandidates: true,
    });
    const findings = afterScan.findings.filter(
      (f) => FORM_VALIDATION_CODES.has(f.code) && !baseSet.has(f.code + "|" + f.target.selector)
    );
    const complexCandidates = afterScan.complexCandidates.filter(
      (c) => !baseSet.has("COMPUTED_CONTRAST_FAIL|" + c.target.selector)
    );
    return {
      findings,
      complexCandidates,
      skippedComplexBackgroundCount: afterScan.skippedComplexBackgroundCount,
    };
  }

  function getSwitchCheckedState(sel) {
    const el = queryComposedSelector(sel);
    if (!el || !el.isConnected) return null;
    const disabled = Boolean(
      el.matches(':disabled, [aria-disabled="true"], [aria-readonly="true"]') ||
      hasComposedAncestor(el, ':disabled, [aria-disabled="true"], [inert]')
    );
    const checked =
      el.tagName === "INPUT" && (el.getAttribute("type") || "").toLowerCase() === "checkbox"
        ? (el.checked ? "true" : "false")
        : (el.getAttribute("aria-checked") || "false");
    return { disabled, checked };
  }

  let tooltipTriggerEls = [];
  function clearTooltipProbeState() {
    for (const el of tooltipTriggerEls) {
      try { el.removeAttribute("data-kiku-tt-id"); } catch {}
    }
    tooltipTriggerEls = [];
  }

  function computeTooltipDomSig(tip) {
    if (!tip || !tip.isConnected) return "__unmounted__";
    const parts = [];
    let popOpen = false;
    try { popOpen = tip.matches(":popover-open"); } catch {}
    parts.push("pop:" + (popOpen ? "1" : "0"));
    let cur = tip;
    let hops = 0;
    while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement && hops++ < 5) {
      parts.push(
        cur.tagName +
          "|h=" + (cur.hasAttribute("hidden") ? "1" : "0") +
          "|c=" + (cur.getAttribute("class") || "") +
          "|s=" + (cur.getAttribute("style") || "") +
          "|ds=" + (cur.getAttribute("data-state") || "") +
          "|do=" + (cur.hasAttribute("data-open") ? "1" : "0") +
          "|ah=" + (cur.getAttribute("aria-hidden") || "")
      );
      cur = composedParentOf(cur);
    }
    return parts.join(";;");
  }

  function isTooltipDomMutated(triggerSelector, restDomSig) {
    const trigger = queryComposedSelector(triggerSelector);
    if (!trigger) return false;
    const { panel: tip } = resolvePanelAndPositioner(trigger, "tooltip", "tooltip");
    if (!tip || !isVisible(tip) || !isComposedVisible(tip)) return false;
    return computeTooltipDomSig(tip) !== restDomSig;
  }

  function discoverTestableTooltips() {
    clearTooltipProbeState();
    const roots = collectShadowRoots(document, true);
    const out = [];
    const seenTips = new Set();
    let idx = 0;
    const trigSel =
      'button:not(:disabled), a[href], input:not([type="hidden"]):not(:disabled), [role="button"], [tabindex]:not([tabindex="-1"]), [data-scope="tooltip"][data-part="trigger"], [data-slot="tooltip-trigger"]';

    for (const r of roots) {
      for (const el of r.querySelectorAll(trigSel)) {
        if (out.length >= 5) break;
        if (!isVisible(el) || !isComposedVisible(el)) continue;
        if (hasComposedAncestor(el, '[data-kiku-ignore], [aria-hidden="true"], [inert]')) continue;
        const { panel: tip } = resolvePanelAndPositioner(el, "tooltip", "tooltip");
        const isExplicitPortalTrigger = el.matches(
          '[data-scope="tooltip"][data-part="trigger"], [data-slot="tooltip-trigger"]'
        );
        if (!tip && !isExplicitPortalTrigger) continue;
        if (tip && seenTips.has(tip)) continue;
        // Skip tooltips that are permanently visible at rest
        if (tip && isVisible(tip) && isComposedVisible(tip)) continue;
        if (tip) seenTips.add(tip);
        const tid = "tt-" + ++idx;
        el.setAttribute("data-kiku-tt-id", tid);
        tooltipTriggerEls.push(el);
        const restDomSig = computeTooltipDomSig(tip);
        out.push({
          id: tid,
          triggerSelector: '[data-kiku-tt-id="' + tid + '"]',
          readableTrigger: buildSelector(el),
          tooltipSelector: tip ? buildSelector(tip) : null,
          sourceHint: el.getAttribute("data-kiku-src") || (tip ? extractSourceHint(tip) : null) || extractSourceHint(el),
          restDomSig,
        });
      }
      if (out.length >= 5) break;
    }
    return out;
  }

  function collectSameOriginLinks() {
    const out = [];
    const seen = new Set();
    const origin = location.origin;
    const skipExtRe = /\\.(?:pdf|zip|tar|gz|tgz|png|jpe?g|gif|webp|avif|svg|ico|css|m?js|map|json|xml|txt|md|csv|woff2?|ttf|mp4|webm|mp3)$/i;
    const skipPathRe = /(?:^|\\\/)(?:logout|log-out|signout|sign-out|unsubscribe|delete-account)(?:\\\/|$|\\?)/i;
    for (const r of collectShadowRoots(document, true)) {
      for (const a of r.querySelectorAll("a[href]")) {
        if (a.hasAttribute("download") || a.hasAttribute("data-destructive")) continue;
        if (hasComposedAncestor(a, '[data-kiku-ignore], [inert]')) continue;
        const raw = (a.getAttribute("href") || "").trim();
        if (!raw || raw.startsWith("#") || /^(?:mailto:|tel:|javascript:|data:|blob:)/i.test(raw)) continue;
        try {
          const u = new URL(raw, location.href);
          if (u.origin !== origin) continue;
          if (skipExtRe.test(u.pathname) || skipPathRe.test(u.pathname)) continue;
          const normPath = (u.pathname.replace(/\\\/index\\.html$/i, "/") || "/") + u.search;
          if (!seen.has(normPath)) {
            seen.add(normPath);
            out.push(normPath);
          }
        } catch {}
      }
    }
    return out;
  }

  function clearEvidenceHighlight() {
    for (const box of document.querySelectorAll("[data-kiku-evidence-box]")) {
      try { box.remove(); } catch {}
    }
  }

  function mountEvidenceHighlight(selector) {
    clearEvidenceHighlight();
    if (!selector) return false;
    const el = queryComposedSelector(selector);
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const box = document.createElement("div");
    box.setAttribute("data-kiku-evidence-box", "true");
    box.setAttribute("data-kiku-ignore", "true");
    box.setAttribute("aria-hidden", "true");
    const pad = 3;
    box.style.cssText =
      "position:fixed;pointer-events:none;z-index:2147483647;box-sizing:border-box;border-radius:6px;" +
      "border:3px solid #ef4444;box-shadow:0 0 0 2px #ffffff,0 0 0 6px rgba(239,68,68,0.38);" +
      "left:" + Math.max(0, Math.round(r.left - pad)) + "px;" +
      "top:" + Math.max(0, Math.round(r.top - pad)) + "px;" +
      "width:" + Math.min(window.innerWidth, Math.round(r.width + pad * 2)) + "px;" +
      "height:" + Math.min(window.innerHeight, Math.round(r.height + pad * 2)) + "px;";
    (document.body || document.documentElement).appendChild(box);
    return true;
  }

  function getReadableSelector(sel) {
    const el = queryComposedSelector(sel);
    return el ? buildSelector(el) : sel;
  }

  function isDeepActive(sel) {
    const el = queryComposedSelector(sel);
    return Boolean(el && resolveDeepActiveElement() === el);
  }

  window.__kikuProbe = {
    waitUntilSettled,
    readLoadState,
    hasNewLoad,
    waitForNewLoad,
    scanGeometry,
    setComplexTextMask,
    clearComplexTextMask,
    discoverWidgets,
    rememberDialogs,
    queryComposed: queryComposedSelector,
    isDeepActive,
    inspectReducedMotionPage,
    probeBorderlineShadows,
    resolveBorderlineShadow,
    inspectOpenPanel,
    scanPanelContrast,
    getMenuHighlightState,
    getTabSelectionState,
    getFallbackCloseSelector,
    getReadableSelector,
    focusTrapState,
    isFocusInside,
    waitForFocusInside,
    isFocusOnTrigger,
    isStillOpen,
    isOpenAfterEscape,
    leftSight,
    isEscapePanelUnreachable,
    hideEscapePanel,
    rememberEscapePanel,
    escapeObservation,
    observeEscapeFocus,
    waitEscapePendingMotion,
    settleEscapeMotion,
    captureActiveFocusVisual,
    listFocusablePreFocus,
    restoreFocusScroll,
    listHoverContrastCandidates,
    setHoverProbeInstant,
    evalHoverContrast,
    clearHoverProbeAttrs,
    snapshotProbeTargets,
    discoverTestableForms,
    armFormSubmitNavigationBlock,
    inspectSubmittedForm,
    clearFormProbeState,
    getSwitchCheckedState,
    discoverTestableTooltips,
    isTooltipDomMutated,
    clearTooltipProbeState,
    collectSameOriginLinks,
    mountEvidenceHighlight,
    clearEvidenceHighlight,
  };
})();
`;

export function differentRoute(requested: string, landed: string): boolean {
  const before = new URL(requested);
  const after = new URL(landed);
  const path = (url: URL) => url.pathname.replace(/\/(?:index\.html)?$/, "");
  return before.origin !== after.origin || path(before) !== path(after);
}

export class RouteNavigationError extends Error {
  constructor(url: string, cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    const reason = (cause instanceof Error && cause.name === "TimeoutError") || /Timeout \d+ms exceeded/i.test(message) ? "no response within 10s"
      : message.match(/(?:net::)?ERR_[A-Z_]+|NS_ERROR_[A-Z_]+/)?.[0] ?? "navigation failed";
    super(`Could not open ${url}: ${reason}`, { cause });
  }
}

export function interruptedDocument(error: unknown): boolean {
  return error instanceof Error && /execution context was destroyed|frame was detached|cannot find context|interrupted by another navigation|net::ERR_ABORTED|unable to adopt element handle/i.test(error.message);
}

export class DocumentChange extends Error {
  constructor(readonly reason: "redirected" | "redirect-loop" | "redirect-pending" | "navigation-aborted" | "restart") {
    super(reason);
  }
}

/** Track main documents separately from subresources and preserve the history of fast redirects. */
export class RouteVisit {
  private history: string[];
  private commits: string[] = [];
  private lastNavFailure?: string;
  private stubRedirectCount = 0;
  response?: BrowserResponse;

  constructor(
    private page: Page,
    readonly requested: string,
    private allow: boolean,
    private remaining: () => number,
    private redirectStubMarker?: string
  ) {
    this.history = [requested];
    page.on("request", request => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
        this.lastNavFailure = undefined;
      }
    });
    page.on("requestfailed", request => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
        this.lastNavFailure = request.failure()?.errorText ?? "net::ERR_ABORTED";
      }
    });
    page.on("response", response => {
      const request = response.request();
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
        this.response = response;
        if (this.redirectStubMarker && response.headers()[this.redirectStubMarker] === "1") {
          this.stubRedirectCount++;
        }
      }
    });
    page.on("framenavigated", frame => {
      if (frame === page.mainFrame()) {
        this.commits.push(frame.url());
        if (/^https?:/i.test(frame.url())) {
          this.lastNavFailure = undefined;
        }
      }
    });
  }

  private async waitForSyntheticRedirects(): Promise<boolean> {
    if (!this.redirectStubMarker) return false;
    let sawStub = false;
    for (let hop = 0; hop < 10; hop++) {
      const timeout = Math.max(1, Math.min(10000, Math.ceil(this.remaining())));
      let target: string | null = null;
      try {
        target = await this.page.evaluate(
          marker => document.querySelector(`meta[name="${marker}"]`)?.getAttribute("content") ?? null,
          this.redirectStubMarker
        );
      } catch (error) {
        if (!interruptedDocument(error)) throw error;
        sawStub = true;
        await this.page.waitForLoadState("domcontentloaded", { timeout }).catch(() => {});
        continue;
      }
      if (!target) {
        if (!/^https?:/i.test(this.page.url())) {
          throw new RouteNavigationError(this.requested, new Error(this.lastNavFailure ?? "net::ERR_BLOCKED_BY_CLIENT"));
        }
        return sawStub || this.stubRedirectCount > 0;
      }
      sawStub = true;
      if (this.lastNavFailure) {
        throw new RouteNavigationError(this.requested, new Error(this.lastNavFailure));
      }
      const beforeUrl = this.page.url();
      const failureDuringNav = this.lastNavFailure;
      await new Promise<void>((resolveNav, rejectNav) => {
        let settled = false;
        const onNav = (frame: ReturnType<Page["mainFrame"]>) => {
          if (frame === this.page.mainFrame()) {
            cleanup();
            resolveNav();
          }
        };
        const onFail = (request: BrowserRequest) => {
          if (request.isNavigationRequest() && request.frame() === this.page.mainFrame()) {
            cleanup();
            rejectNav(new RouteNavigationError(this.requested, new Error(request.failure()?.errorText ?? "net::ERR_BLOCKED_BY_CLIENT")));
          }
        };
        const timer = setTimeout(() => {
          cleanup();
          rejectNav(new RouteNavigationError(this.requested, new Error("Timeout exceeded")));
        }, timeout);
        const cleanup = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this.page.off("framenavigated", onNav);
          this.page.off("requestfailed", onFail);
        };
        this.page.on("framenavigated", onNav);
        this.page.on("requestfailed", onFail);
        if (this.lastNavFailure && this.lastNavFailure !== failureDuringNav) {
          cleanup();
          rejectNav(new RouteNavigationError(this.requested, new Error(this.lastNavFailure)));
        } else if (this.page.url() !== beforeUrl) {
          cleanup();
          resolveNav();
        }
      });
      await this.page.waitForLoadState("domcontentloaded", { timeout: Math.max(1, Math.ceil(this.remaining())) }).catch(() => {});
    }
    throw new DocumentChange("redirect-loop");
  }

  async open() {
    try {
      await this.page.goto(this.requested, { waitUntil: "domcontentloaded", timeout: 10000 });
      await this.waitForSyntheticRedirects();
      // Ignore intermediate HTTP 3xx bounce URLs (e.g. /x -> /setcookie -> /x or 3-hop 302 chains);
      // Playwright already detects real HTTP redirect loops via ERR_TOO_MANY_REDIRECTS.
      this.commits.length = 0;
    } catch (error) {
      if (error instanceof RouteNavigationError || error instanceof DocumentChange) throw error;
      if (/ERR_TOO_MANY_REDIRECTS/.test(String(error))) throw new DocumentChange("redirect-loop");
      if (!interruptedDocument(error)) throw new RouteNavigationError(this.requested, error);
      const sawStub = await this.waitForSyntheticRedirects();
      if (sawStub) {
        this.commits.length = 0;
        await this.settle(false);
        return;
      }
      await this.settle(true);
    }
  }

  hasChanged() {
    return this.commits.some(url => differentRoute(this.history.at(-1)!, url)) ||
      differentRoute(this.history.at(-1)!, this.page.url());
  }

  async classify(error: unknown): Promise<DocumentChange> {
    if (error instanceof DocumentChange) return error;
    if (!(error instanceof RouteNavigationError) && (interruptedDocument(error) || this.hasChanged())) {
      try {
        await this.settle(true);
      } catch (change) {
        if (change instanceof DocumentChange) return change;
        throw change;
      }
    }
    if (error instanceof Error && /^page\.[\w$]+:/.test(error.message)) {
      throw new Error(`Could not inspect ${this.page.url()}: browser operation failed`, { cause: error });
    }
    throw error;
  }

  async settle(interrupted = false) {
    const page = this.page;
    const expected = this.history.at(-1)!;
    if (interrupted && !this.hasChanged()) {
      await page.waitForURL(url => differentRoute(expected, url.href), {
        waitUntil: "commit", timeout: Math.max(1, Math.min(300, this.remaining())),
      }).catch(() => {});
    }
    await page.waitForLoadState("domcontentloaded", { timeout: Math.max(1, Math.ceil(this.remaining())) }).catch(() => {});
    const chain = this.commits.splice(0);
    chain.push(page.url());
    for (const landed of chain) {
      // Non-network commits (e.g. about: and data:) bypass request routing.
      if (!/^https?:/i.test(landed)) throw new DocumentChange("navigation-aborted");
      if (!differentRoute(this.history.at(-1)!, landed)) continue;
      if (!this.allow) throw new DocumentChange("redirected");
      if (this.history.length >= 6 || this.history.some(url => !differentRoute(url, landed))) {
        throw new DocumentChange("redirect-loop");
      }
      this.history.push(landed);
    }
    if (expected !== this.history.at(-1)) throw new DocumentChange("restart");
    if (interrupted) throw new DocumentChange("navigation-aborted");
  }

  async waitForRefresh() {
    const refresh = await this.page.evaluate(() => {
      for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[http-equiv="refresh" i]')) {
        const match = /^\s*(\d+(?:\.\d+)?)\s*[;,]\s*url\s*=\s*(['"]?)(.*?)\2\s*$/i.exec(meta.content);
        if (match && match[3]?.trim()) {
          try {
            return { delay: Number(match[1]) * 1000, target: new URL(match[3].trim(), location.href).href };
          } catch {
            return null;
          }
        }
      }
      return null;
    });
    if (!refresh || !differentRoute(this.page.url(), refresh.target)) return;
    const budget = this.remaining();
    const navigation = await this.page.waitForEvent("framenavigated", {
      predicate: frame => frame === this.page.mainFrame(),
      timeout: Math.max(1, Math.ceil(Math.min(budget, refresh.delay + 300))),
    }).catch(() => {});
    await this.settle();
    if (!navigation) throw new DocumentChange("redirect-pending");
  }
}
