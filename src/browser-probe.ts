// Single self-contained browser evaluation script injected once per page.
// Uses native DOM APIs (Range.getClientRects, elementsFromPoint, getComputedStyle) + O(N log N) sweep-line overlap.

export const BROWSER_PROBE_SCRIPT = /* js */ `
(() => {
  if (window.__kikuProbe) return;

  let _ctx = null;
  const parseAlpha = (s) => (s === undefined ? 1 : Math.min(1, Math.max(0, s.endsWith("%") ? Number(s.slice(0, -1)) / 100 : Number(s))));
  const linToSrgb255 = (c) => {
    const cl = Math.min(1, Math.max(0, c));
    const v = cl <= 0.0031308 ? 12.92 * cl : 1.055 * Math.pow(cl, 1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, v)) * 255);
  };
  function resolveCanvas(str) {
    try {
      if (!_ctx) { const c = document.createElement("canvas"); c.width = c.height = 1; _ctx = c.getContext("2d", { willReadFrequently: true }); }
      if (!_ctx) return null;
      _ctx.clearRect(0, 0, 1, 1); _ctx.fillStyle = "rgba(0,0,0,0)"; _ctx.fillStyle = str; _ctx.fillRect(0, 0, 1, 1);
      const d = _ctx.getImageData(0, 0, 1, 1).data;
      return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 };
    } catch { return null; }
  }
  function parseRgba(str) {
    if (!str || str === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
    let m = str.match(/^rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:[,/\\s]+([\\d.]+%?))?\\s*\\)$/);
    if (m) return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: parseAlpha(m[4]) };
    m = str.match(/^color\\(\\s*srgb\\s+(-?[\\d.]+)\\s+(-?[\\d.]+)\\s+(-?[\\d.]+)(?:\\s*\\/\\s*([\\d.]+%?))?\\s*\\)$/);
    if (m) return { r: Math.round(Math.min(1, Math.max(0, Number(m[1]))) * 255), g: Math.round(Math.min(1, Math.max(0, Number(m[2]))) * 255), b: Math.round(Math.min(1, Math.max(0, Number(m[3]))) * 255), a: parseAlpha(m[4]) };
    m = str.match(/^oklch\\(\\s*([\\d.]+%?)\\s+([\\d.]+)\\s+([\\d.]+|none)(?:deg)?(?:\\s*\\/\\s*([\\d.]+%?))?\\s*\\)$/);
    if (m) {
      const L = m[1].endsWith("%") ? Number(m[1].slice(0, -1)) / 100 : Number(m[1]), C = Number(m[2]), H = m[3] === "none" ? 0 : Number(m[3]);
      const hr = (H * Math.PI) / 180, oa = C * Math.cos(hr), ob = C * Math.sin(hr);
      const l_ = L + 0.3963377774 * oa + 0.2158037573 * ob, m_ = L - 0.1055613458 * oa - 0.0638541728 * ob, s_ = L - 0.0894841775 * oa - 1.291485548 * ob;
      const ll = l_ * l_ * l_, mm = m_ * m_ * m_, ss = s_ * s_ * s_;
      return {
        r: linToSrgb255(4.0767416621 * ll - 3.3077115913 * mm + 0.2309699292 * ss),
        g: linToSrgb255(-1.2684380046 * ll + 2.6097574011 * mm - 0.3413193965 * ss),
        b: linToSrgb255(-0.0041960863 * ll - 0.7034186147 * mm + 1.707614701 * ss),
        a: parseAlpha(m[4]),
      };
    }
    return resolveCanvas(str);
  }
  const composite = (fg, bg) => {
    const a = fg.a + bg.a * (1 - fg.a);
    if (a <= 0) return { r: 255, g: 255, b: 255, a: 1 };
    const k = bg.a * (1 - fg.a);
    return { r: (fg.r * fg.a + bg.r * k) / a, g: (fg.g * fg.a + bg.g * k) / a, b: (fg.b * fg.a + bg.b * k) / a, a };
  };
  const chLum = (v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
  const lum = (c) => 0.2126 * chLum(c.r) + 0.7152 * chLum(c.g) + 0.0722 * chLum(c.b);
  const contrast = (fg, bg) => {
    const l1 = lum(fg.a < 1 ? composite(fg, bg) : fg), l2 = lum(bg);
    return Math.floor(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05) + 1e-12) * 100) / 100;
  };
  const rgbDiff = (a, b) => Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b);

  function isVisible(el, styleCache) {
    if (!el || !(el instanceof Element)) return false;
    let closed = el.parentElement ? el.parentElement.closest("details:not([open])") : null;
    while (closed) {
      const sum = el.closest("summary");
      if (!sum || sum.parentElement !== closed) return false;
      closed = closed.parentElement ? closed.parentElement.closest("details:not([open])") : null;
    }
    const st = styleCache?.get(el) || getComputedStyle(el);
    if (styleCache && !styleCache.has(el)) styleCache.set(el, st);
    if (st.display === "none" || st.visibility === "hidden" || st.contentVisibility === "hidden" || Number(st.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    if (r.width <= 2 && r.height <= 2 && (st.overflow === "hidden" || st.clip !== "auto")) return false;
    return true;
  }

  function buildSelector(el) {
    if (!el || !(el instanceof Element)) return "";
    if (el.id) return "#" + CSS.escape(el.id);
    const src = el.getAttribute("data-kiku-src");
    if (src) return '[data-kiku-src="' + src + '"]';
    const slot = el.getAttribute("data-slot");
    if (slot) return el.tagName.toLowerCase() + '[data-slot="' + slot + '"]';
    const parts = [];
    for (let cur = el, d = 0; cur && cur.nodeType === 1 && d < 4; cur = cur.parentElement, d++) {
      if (cur.id) { parts.unshift("#" + CSS.escape(cur.id)); break; }
      let seg = cur.tagName.toLowerCase();
      if (cur.parentElement) {
        const sibs = Array.from(cur.parentElement.children).filter((s) => s.tagName === cur.tagName);
        if (sibs.length > 1) seg += ":nth-of-type(" + (sibs.indexOf(cur) + 1) + ")";
      }
      parts.unshift(seg);
    }
    return parts.join(" > ");
  }

  const targetMeta = (el) => ({
    selector: buildSelector(el),
    role: el.getAttribute("role") || el.getAttribute("data-role") || el.tagName.toLowerCase(),
    textPreview: (el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 40) || null,
    sourceHint: el.getAttribute("data-kiku-src") || null,
    classes: Array.from(el.classList || []),
  });

  function effectiveBackground(el, styleCache, bgCache) {
    if (bgCache?.has(el)) return bgCache.get(el);
    const layers = [];
    for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
      const st = styleCache?.get(cur) || getComputedStyle(cur);
      if (styleCache && !styleCache.has(cur)) styleCache.set(cur, st);
      if ((st.backgroundImage && st.backgroundImage !== "none") || (st.backdropFilter && st.backdropFilter !== "none")) {
        const res = { complex: true, color: null };
        bgCache?.set(el, res);
        return res;
      }
      const bg = parseRgba(st.backgroundColor);
      if (bg && bg.a > 0) { layers.push(bg); if (bg.a >= 0.999) break; }
    }
    let acc = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = layers.length - 1; i >= 0; i--) acc = composite(layers[i], acc);
    const res = { complex: false, color: acc };
    bgCache?.set(el, res);
    return res;
  }

  function getDirectTextRects(el, st) {
    const rects = [];
    const clipsSelf = st.overflow !== "visible" || st.overflowX !== "visible" || st.overflowY !== "visible" || (st.webkitLineClamp && st.webkitLineClamp !== "none");
    const clipBox = clipsSelf ? el.getBoundingClientRect() : null;
    for (const node of el.childNodes) {
      if (node.nodeType === 3 && node.textContent && node.textContent.trim().length > 0) {
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const r of range.getClientRects()) {
          const left = clipBox ? Math.max(r.left, clipBox.left) : r.left;
          const top = clipBox ? Math.max(r.top, clipBox.top) : r.top;
          const right = clipBox ? Math.min(r.right, clipBox.right) : r.right;
          const bottom = clipBox ? Math.min(r.bottom, clipBox.bottom) : r.bottom;
          if (right - left > 1 && bottom - top > 1) rects.push({ left, top, right, bottom, width: right - left, height: bottom - top });
        }
      }
    }
    return rects;
  }

  const NON_CARD_TAGS = new Set(["HTML","BODY","MAIN","HEADER","NAV","FOOTER","BUTTON","INPUT","SELECT","TEXTAREA","SPAN","LABEL","CODE"]);
  function isDistinctCardBox(el, styleCache, bgCache) {
    if (!el || !(el instanceof Element) || NON_CARD_TAGS.has(el.tagName) || !isVisible(el, styleCache)) return false;
    const st = styleCache.get(el) || getComputedStyle(el);
    if (el.tagName === "A" && parseFloat(st.paddingTop) < 8) return false;
    if (parseFloat(st.paddingTop) < 8 && parseFloat(st.paddingLeft) < 8) return false;
    if (parseFloat(st.borderTopWidth) >= 1 && st.borderTopStyle !== "none") return true;
    const bg = parseRgba(st.backgroundColor);
    if (bg && bg.a > 0.9 && el.parentElement) {
      const pBg = effectiveBackground(el.parentElement, styleCache, bgCache);
      if (!pBg.complex && pBg.color && rgbDiff(bg, pBg.color) > 15) return true;
    }
    return false;
  }

  function layerBucket(el, styleCache) {
    for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
      const st = styleCache.get(cur) || getComputedStyle(cur);
      if (cur.matches?.('dialog[open], [popover]:popover-open, [role="dialog"], [data-slot="panel"], [data-slot="positioner"]') ||
        st.position === "fixed" || st.position === "sticky" || (st.zIndex !== "auto" && Number(st.zIndex) > 0)) {
        return buildSelector(cur);
      }
    }
    return "base";
  }

  async function waitUntilSettled(maxMs) {
    const limit = maxMs || 600, startTs = performance.now();
    const quiet = () => (window.__kikuPendingGets || 0) <= 0 && !document.querySelector('[aria-busy="true"]') && ((window.__kikuLastMutationTs || 0) === 0 || performance.now() - window.__kikuLastMutationTs >= 80);
    if (quiet()) return { settled: true, waitedMs: 0 };
    while (performance.now() - startTs < limit) {
      await new Promise((r) => setTimeout(r, 20));
      if (quiet()) return { settled: true, waitedMs: Math.round(performance.now() - startTs) };
    }
    return { settled: false, waitedMs: Math.round(performance.now() - startTs) };
  }

  function scanGeometry(opts) {
    const root = opts?.rootSelector ? document.querySelector(opts.rootSelector) : document.body;
    if (!root) return { findings: [], suppressedCount: 0, skippedComplexBackgroundCount: 0, antiHackCounts: { ignore: 0, allowOverflow: 0 } };
    const isMobile = Boolean(opts?.isMobile), normalMin = opts?.normalTextMin ?? 4.5, largeMin = opts?.largeTextMin ?? 3.0;
    const skipDocScroll = Boolean(opts?.rootSelector), contrastOnly = Boolean(opts?.contrastOnly), aesthetics = opts?.aesthetics;
    const styleCache = new WeakMap(), bgCache = new WeakMap();
    const findings = [];
    let suppressedCount = 0, skippedComplexBackgroundCount = 0;

    if (!contrastOnly && !skipDocScroll && document.documentElement.scrollWidth > window.innerWidth + 1) {
      let culprit = document.body, maxRight = window.innerWidth;
      for (const el of document.querySelectorAll("body *")) {
        if (!isVisible(el, styleCache)) continue;
        const r = el.getBoundingClientRect();
        if (r.right > maxRight + 1) { maxRight = r.right; culprit = el; }
      }
      findings.push({
        code: "HORIZONTAL_SCROLL", severity: "error", target: targetMeta(culprit),
        measured: { scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, overflowPx: Math.round(document.documentElement.scrollWidth - window.innerWidth) },
        cause: "Content exceeds viewport width causing horizontal page scroll",
      });
    }

    const allEls = opts?.rootSelector ? [root, ...root.querySelectorAll("*")] : Array.from(root.querySelectorAll("*"));
    const textBoxes = [], headingSizes = [], bodySizes = [], primaryCtas = [];
    const interactiveSel = 'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"], [role="menuitem"], [role="switch"]';
    let maxHeadingEl = null, maxHeadingPx = 0;

    for (const el of allEls) {
      if (el.closest?.("[data-kiku-ignore]")) { suppressedCount++; continue; }
      if (!isVisible(el, styleCache)) continue;
      const st = styleCache.get(el) || getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      const textRects = getDirectTextRects(el, st);
      const hasDirectText = textRects.length > 0;
      const isDecorative = Boolean(el.closest('[aria-hidden="true"]'));

      if (!contrastOnly && hasDirectText && !isDecorative) {
        const clipsX = st.overflowX === "hidden" || st.overflowX === "clip";
        const clipsY = st.overflowY === "hidden" || st.overflowY === "clip";
        const yTol = Math.max(2, Math.round((parseFloat(st.fontSize) || 16) * 0.2));
        if ((clipsX && el.scrollWidth > el.clientWidth + 2) || (clipsY && el.scrollHeight > el.clientHeight + yTol)) {
          const ok = st.overflowX === "auto" || st.overflowX === "scroll" || st.overflowY === "auto" || st.overflowY === "scroll" ||
            (st.textOverflow === "ellipsis" && (st.whiteSpace === "nowrap" || st.whiteSpace === "pre")) ||
            (st.webkitLineClamp && st.webkitLineClamp !== "none" && st.webkitLineClamp !== "0") ||
            el.hasAttribute("data-allow-overflow") || Boolean(el.closest("[data-allow-overflow]"));
          if (ok) suppressedCount++;
          else findings.push({
            code: "TEXT_OVERFLOW_CLIP", severity: "error", target: targetMeta(el),
            measured: { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight },
            cause: "Text overflows container bounds without scroll or intentional ellipsis",
          });
        }
      }

      if (hasDirectText) {
        if (el.matches(":disabled") || el.getAttribute("aria-disabled") === "true" || Boolean(el.closest('[aria-disabled="true"], :disabled'))) {
          suppressedCount++;
        } else {
          const fg = parseRgba(st.color), bgRes = effectiveBackground(el, styleCache, bgCache);
          if (bgRes.complex) skippedComplexBackgroundCount++;
          else if (fg && bgRes.color) {
            const fs = parseFloat(st.fontSize) || 16, fw = parseInt(st.fontWeight, 10) || 400;
            const req = (fs >= 24 || (fs >= 18.66 && fw >= 700)) ? largeMin : normalMin;
            const ratio = contrast(fg, bgRes.color);
            if (ratio < req) {
              findings.push({
                code: "COMPUTED_CONTRAST_FAIL", severity: "error", target: targetMeta(el),
                measured: { ratio, required: req, color: st.color, effectiveBg: "rgb(" + Math.round(bgRes.color.r) + ", " + Math.round(bgRes.color.g) + ", " + Math.round(bgRes.color.b) + ")", fontSizePx: Math.round(fs) },
                cause: "Rendered text contrast ratio " + ratio + ":1 is below WCAG AA " + req + ":1",
              });
            }
          }
        }
      }

      if (contrastOnly) continue;

      if (isMobile && el.matches(interactiveSel)) {
        if (el.tagName === "A" && st.display === "inline" && Boolean(el.closest("p, li, blockquote"))) suppressedCount++;
        else if (rect.width < 24 || rect.height < 24) findings.push({
          code: "TAP_TARGET_TOO_SMALL", severity: "error", target: targetMeta(el),
          measured: { width: Math.round(rect.width), height: Math.round(rect.height), minRequired: 24 },
          cause: "Interactive tap target on mobile is smaller than 24x24px minimum",
        });
        else if (rect.width < 44 || rect.height < 44) findings.push({
          code: "TAP_TARGET_TOO_SMALL", severity: "warn", target: targetMeta(el),
          measured: { width: Math.round(rect.width), height: Math.round(rect.height), recommended: 44 },
          cause: "Interactive tap target on mobile is below recommended 44x44px",
        });
      }

      if (!skipDocScroll && opts?.mode !== "component" && aesthetics?.enabled) {
        if (isDistinctCardBox(el, styleCache, bgCache)) {
          let depth = 1;
          for (let anc = el.parentElement; anc && anc !== document.body; anc = anc.parentElement) if (isDistinctCardBox(anc, styleCache, bgCache)) depth++;
          if (depth > aesthetics.maxSurfaceNestingDepth) findings.push({
            code: "DEEP_CARD_NESTING", severity: "warn", target: targetMeta(el),
            measured: { depth, maxAllowed: aesthetics.maxSurfaceNestingDepth },
            cause: "Card surface nesting depth " + depth + " exceeds max " + aesthetics.maxSurfaceNestingDepth,
          });
        }
        if (el.matches('.k-button--variant-primary, [data-kiku-variant="primary"], .primary-btn') && rect.top < window.innerHeight && rect.bottom > 0) primaryCtas.push(el);
        const fs = parseFloat(st.fontSize) || 16;
        if ((el.tagName === "H1" || el.tagName === "H2") && (el.textContent || "").trim().length > 0) {
          headingSizes.push(fs);
          if (fs > maxHeadingPx) { maxHeadingPx = fs; maxHeadingEl = el; }
        }
        if (el.tagName === "P") {
          const tlen = (el.textContent || "").trim().length;
          if (tlen >= 10) bodySizes.push(fs);
          if (window.innerWidth >= 1024 && tlen >= 80) {
            const maxPx = fs * 0.55 * aesthetics.maxProseLineWidthCh;
            if (rect.width > maxPx) findings.push({
              code: "EXCESSIVE_PROSE_MEASURE", severity: "warn", target: targetMeta(el),
              measured: { widthPx: Math.round(rect.width), maxAllowedPx: Math.round(maxPx), maxCh: aesthetics.maxProseLineWidthCh },
              cause: "Prose paragraph width " + Math.round(rect.width) + "px exceeds ~" + aesthetics.maxProseLineWidthCh + "ch measure",
            });
          }
        }
      }

      if (hasDirectText && !isDecorative && st.pointerEvents !== "none") {
        const bucket = layerBucket(el, styleCache);
        for (const tr of textRects) textBoxes.push({ el, rect: tr, bucket });
      }
    }

    if (!contrastOnly && !skipDocScroll && opts?.mode !== "component" && aesthetics?.enabled) {
      if (primaryCtas.length > aesthetics.maxPrimaryCtaPerViewport) findings.push({
        code: "EXCESSIVE_PRIMARY_CTA", severity: "warn", target: targetMeta(primaryCtas[aesthetics.maxPrimaryCtaPerViewport]),
        measured: { count: primaryCtas.length, maxAllowed: aesthetics.maxPrimaryCtaPerViewport },
        cause: primaryCtas.length + " primary CTAs in viewport exceed max " + aesthetics.maxPrimaryCtaPerViewport,
      });
      if (headingSizes.length > 0 && bodySizes.length > 0 && maxHeadingEl) {
        const med = [...bodySizes].sort((a, b) => a - b)[Math.floor(bodySizes.length / 2)];
        const ratio = Number((maxHeadingPx / med).toFixed(2));
        if (ratio < aesthetics.minHeadingBodyRatio) findings.push({
          code: "FLAT_TYPE_HIERARCHY", severity: "warn", target: targetMeta(maxHeadingEl),
          measured: { headingPx: Math.round(maxHeadingPx), bodyMedianPx: Math.round(med), ratio, minRequired: aesthetics.minHeadingBodyRatio },
          cause: "Heading-to-body ratio " + ratio + " is below minimum " + aesthetics.minHeadingBodyRatio,
        });
      }
    }

    // O(N log N) Y-sorted sweep-line overlap check
    if (!contrastOnly && textBoxes.length > 1) {
      textBoxes.sort((a, b) => a.rect.top - b.rect.top);
      for (let i = 0; i < textBoxes.length; i++) {
        const a = textBoxes[i], ar = a.rect;
        for (let j = i + 1; j < textBoxes.length; j++) {
          const b = textBoxes[j], br = b.rect;
          if (br.top >= ar.bottom) break;
          if (a.el === b.el || a.bucket !== b.bucket || a.el.contains(b.el) || b.el.contains(a.el)) continue;
          const ix = Math.min(ar.right, br.right) - Math.max(ar.left, br.left);
          if (ix <= 0) continue;
          const area = ix * (Math.min(ar.bottom, br.bottom) - Math.max(ar.top, br.top));
          if (area <= 4) continue;
          const minArea = Math.min(ar.width * ar.height, br.width * br.height);
          if (minArea <= 0 || area / minArea <= 0.05) continue;
          findings.push({
            code: "ELEMENT_OVERLAP", severity: "error", target: targetMeta(b.el),
            measured: { overlapAreaPx2: Math.round(area), overlapRatio: Number((area / minArea).toFixed(2)), collidesWith: buildSelector(a.el) },
            cause: "Text bounding box collides with sibling element " + buildSelector(a.el),
          });
        }
      }
    }

    return {
      findings, suppressedCount, skippedComplexBackgroundCount,
      antiHackCounts: { ignore: document.querySelectorAll("[data-kiku-ignore]").length, allowOverflow: document.querySelectorAll("[data-allow-overflow]").length },
    };
  }

  function resolvePanelAndPositioner(trigger, _adapter, kind) {
    for (const attr of ["commandfor", "popovertarget"]) {
      const id = trigger.getAttribute(attr);
      const panel = id ? document.getElementById(id) : null;
      if (panel) return { panel, positioner: panel };
    }
    const controls = trigger.getAttribute("aria-controls");
    if (controls) {
      const panel = document.getElementById(controls);
      if (panel) return { panel, positioner: panel.closest('[data-slot="positioner"], [data-part="positioner"], [data-side], [data-radix-popper-content-wrapper]') || panel };
    }
    const scope = trigger.closest("[data-role]");
    if (scope) {
      const panel = scope.querySelector('[data-slot="panel"]');
      if (panel) return { panel, positioner: scope.querySelector('[data-slot="positioner"]') || panel };
    }
    if (kind === "dialog") {
      const openDialog = document.querySelector('dialog[open], [role="dialog"][data-open], [role="dialog"][data-state="open"]');
      if (openDialog) return { panel: openDialog, positioner: openDialog.closest('[data-slot="positioner"]') || openDialog };
    }
    if (trigger.tagName === "SUMMARY" && trigger.parentElement?.tagName === "DETAILS") return { panel: trigger.parentElement, positioner: trigger.parentElement };
    return { panel: null, positioner: null };
  }

  function isWidgetOpen(trigger, adapter, kind) {
    if (trigger.getAttribute("aria-expanded") === "true" || trigger.hasAttribute("data-popup-open") || trigger.getAttribute("data-state") === "open") return true;
    const { panel } = resolvePanelAndPositioner(trigger, adapter, kind);
    if (!panel) return false;
    if ((panel.tagName === "DIALOG" || panel.tagName === "DETAILS") && panel.hasAttribute("open")) return true;
    try { if (panel.matches(":popover-open")) return true; } catch {}
    return panel.hasAttribute("data-open") || panel.getAttribute("data-state") === "open" || isVisible(panel);
  }

  function discoverWidgets(rootSelector) {
    const scope = rootSelector ? document.querySelector(rootSelector) : document;
    if (!scope) return [];
    const seen = new Set(), rawWidgets = [];
    const prio = { dialog: 1, popover: 2, menu: 2, combobox: 3, tabs: 4, accordion: 5, switch: 6, disclosure: 7 };
    const hpKind = (hp) => (hp === "dialog" ? "dialog" : hp === "menu" || hp === "listbox" ? "menu" : "popover");
    const add = (el, adapter, kind, isModal) => {
      if (!el || seen.has(el) || !isVisible(el) || el.getAttribute("type") === "submit") return;
      if (el.matches('a[href], [data-kiku-ignore], [data-destructive]')) {
        const allow = el.getAttribute("aria-haspopup") === "dialog" || el.getAttribute("command") === "show-modal";
        if (!allow || el.hasAttribute("data-kiku-ignore")) return;
      }
      seen.add(el);
      const id = "w-" + (rawWidgets.length + 1);
      el.setAttribute("data-kiku-wid", id);
      const srcHint = el.getAttribute("data-kiku-src") || null;
      const clsStr = typeof el.className === "string" ? el.className : "";
      rawWidgets.push({
        id, kind, adapter, isModal, triggerSelector: '[data-kiku-wid="' + id + '"]', sourceHint: srcHint,
        textPreview: (el.textContent || "").trim().slice(0, 40) || null, priority: prio[kind] || 9,
        sig: srcHint || (kind + "|" + el.tagName + "|" + clsStr + "|" + (el.parentElement?.tagName || "") + "|" + (el.getAttribute("aria-haspopup") || "")),
      });
    };

    for (const el of scope.querySelectorAll('[data-role] [data-slot="trigger"]')) {
      const r = el.closest("[data-role]")?.getAttribute("data-role") || "popover";
      const k = r === "dialog" ? "dialog" : r === "menu" || r === "select" ? "menu" : r === "accordion" ? "accordion" : "popover";
      add(el, "contract", k, k === "dialog");
    }
    for (const el of scope.querySelectorAll('[data-scope][data-part="trigger"]')) {
      const sc = el.getAttribute("data-scope") || "popover";
      const k = sc.includes("dialog") ? "dialog" : sc.includes("menu") ? "menu" : "popover";
      add(el, "ark-zag", k, k === "dialog");
    }
    for (const el of scope.querySelectorAll('[data-base-ui-trigger], [data-popup-open], [aria-haspopup][data-base-ui]')) {
      const k = hpKind(el.getAttribute("aria-haspopup")); add(el, "base-ui", k, k === "dialog");
    }
    for (const el of scope.querySelectorAll('[aria-haspopup][data-state]')) {
      const k = hpKind(el.getAttribute("aria-haspopup")); add(el, "radix", k, k === "dialog");
    }
    for (const el of scope.querySelectorAll('[commandfor][command]')) {
      const cmd = (el.getAttribute("command") || "").toLowerCase();
      if (cmd === "show-modal") add(el, "native", "dialog", true);
      else if (cmd.includes("popover")) add(el, "native", "popover", false);
    }
    for (const el of scope.querySelectorAll("[popovertarget]")) add(el, "native", "popover", false);
    for (const el of scope.querySelectorAll("details > summary")) add(el, "native", "disclosure", false);
    for (const el of scope.querySelectorAll('[aria-haspopup], [aria-expanded][aria-controls], [role="tab"]')) {
      if (el.getAttribute("role") === "tab") add(el, "aria-generic", "tabs", false);
      else {
        const k = el.closest('[data-role="accordion"], [data-kiku-primitive="accordion"]') ? "accordion" : hpKind(el.getAttribute("aria-haspopup"));
        add(el, "aria-generic", k, k === "dialog");
      }
    }

    const groups = new Map();
    for (const w of rawWidgets) { const g = groups.get(w.sig) || []; g.push(w); groups.set(w.sig, g); }
    const sampled = [];
    for (const g of groups.values()) sampled.push(...(g.length >= 3 ? [g[0], g[g.length - 1]] : g));
    return sampled.sort((a, b) => a.priority - b.priority).slice(0, 30);
  }

  function inspectOpenPanel(triggerSelector, adapter, kind, isMobile) {
    const trigger = document.querySelector(triggerSelector);
    if (!trigger) return { open: false, findings: [], panelSelector: null, focusInsidePanel: false, focusableCount: 0 };
    const { panel, positioner } = resolvePanelAndPositioner(trigger, adapter, kind);
    if (!isWidgetOpen(trigger, adapter, kind) || !panel || !isVisible(panel)) {
      return { open: false, findings: [], panelSelector: null, focusInsidePanel: false, focusableCount: 0 };
    }
    const findings = [], panelRect = panel.getBoundingClientRect(), panelStyle = getComputedStyle(panel), posEl = positioner || panel;
    const parseMaxMs = (s) => !s ? 0 : Math.max(0, ...s.split(",").map((x) => { const t = x.trim(); return t.endsWith("ms") ? parseFloat(t) || 0 : t.endsWith("s") ? (parseFloat(t) || 0) * 1000 : 0; }));
    const transMs = parseMaxMs(panelStyle.transitionDuration), animMs = parseMaxMs(panelStyle.animationDuration);
    const maxDur = Math.max(transMs, animMs);
    if (((panelStyle.transitionProperty !== "none" && transMs > 0) || (panelStyle.animationName !== "none" && animMs > 0)) && maxDur > 16) {
      findings.push({ code: "REDUCED_MOTION_IGNORED", severity: "warn", target: targetMeta(panel), measured: { durationMs: Math.round(maxDur), maxAllowedMs: 16 }, cause: "Panel animation or transition exceeds 16ms under prefers-reduced-motion: reduce" });
    }

    let isTopLayer = false;
    try { isTopLayer = panel.matches(":popover-open") || panel.matches("dialog:modal"); } catch {}
    const isInFlow = (panel.tagName === "DETAILS" || kind === "accordion" || Boolean(panel.closest("kiku-accordion"))) && panelStyle.position !== "fixed" && panelStyle.position !== "absolute" && !isTopLayer;
    const cR = Math.round(panelRect.right - window.innerWidth), cL = Math.round(-panelRect.left);
    const cB = isInFlow ? 0 : Math.round(panelRect.bottom - window.innerHeight), cT = isInFlow ? 0 : Math.round(-panelRect.top);
    const maxClip = Math.max(cR, cL, cB, cT);
    if (maxClip > 1) findings.push({
      code: "VIEWPORT_CLIPPING", severity: "error", target: targetMeta(panel),
      measured: { overflowRightPx: Math.max(0, cR), overflowLeftPx: Math.max(0, cL), overflowBottomPx: Math.max(0, cB), overflowTopPx: Math.max(0, cT) },
      cause: "Opened panel overflows viewport boundary by " + maxClip + "px",
    });

    if (!isTopLayer) {
      const isFixed = getComputedStyle(posEl).position === "fixed";
      let fixedBroken = false;
      for (let cur = posEl.parentElement; cur && cur !== document.body && cur !== document.documentElement; cur = cur.parentElement) {
        const cst = getComputedStyle(cur);
        if (cst.transform !== "none" || cst.filter !== "none" || cst.perspective !== "none" || (cst.contain && cst.contain.includes("paint"))) fixedBroken = true;
        if (!isFixed || fixedBroken) {
          const clips = [cst.overflow, cst.overflowX, cst.overflowY].some((v) => v === "hidden" || v === "clip");
          if (clips) {
            const cr = cur.getBoundingClientRect();
            const over = Math.max(panelRect.right - cr.right, cr.left - panelRect.left, panelRect.bottom - cr.bottom, cr.top - panelRect.top);
            if (over > 2) {
              findings.push({
                code: "ANCESTOR_CLIPPING", severity: "error", target: targetMeta(panel),
                measured: { clippedByPx: Math.round(over), ancestorSelector: buildSelector(cur) },
                cause: "Opened panel is clipped by ancestor overflow:hidden (" + buildSelector(cur) + ") by " + Math.round(over) + "px",
              });
              break;
            }
          }
        }
      }
    }

    const inset = Math.min(8, panelRect.width / 4, panelRect.height / 4);
    const pts = isInFlow ? [] : panelRect.width < 20 || panelRect.height < 20
      ? [[panelRect.left + panelRect.width / 2, panelRect.top + panelRect.height / 2]]
      : [[panelRect.left + panelRect.width / 2, panelRect.top + panelRect.height / 2], [panelRect.left + inset, panelRect.top + inset], [panelRect.right - inset, panelRect.top + inset], [panelRect.left + inset, panelRect.bottom - inset], [panelRect.right - inset, panelRect.bottom - inset]];
    for (const [px, py] of pts) {
      if (px < 0 || py < 0 || px > window.innerWidth || py > window.innerHeight) continue;
      const topEl = document.elementsFromPoint(px, py)[0];
      if (!topEl) continue;
      if (!(panel === topEl || panel.contains(topEl) || posEl.contains(topEl)) && !topEl.closest('[data-layer="toast"], [role="status"], [aria-live]')) {
        findings.push({
          code: "OVERLAY_OCCLUDED", severity: "error", target: targetMeta(panel),
          measured: { occludedBy: buildSelector(topEl), pointX: Math.round(px), pointY: Math.round(py) },
          cause: "Opened panel is occluded by " + buildSelector(topEl) + " (z-index / stacking layer inversion)",
        });
        break;
      }
    }

    const pid = "kiku-panel-" + Math.random().toString(36).slice(2, 8);
    panel.setAttribute("data-kiku-panel-scan", pid);
    findings.push(...scanGeometry({ rootSelector: '[data-kiku-panel-scan="' + pid + '"]', isMobile }).findings);
    panel.removeAttribute("data-kiku-panel-scan");

    const active = document.activeElement;
    return {
      open: true, findings, panelSelector: buildSelector(panel),
      focusInsidePanel: Boolean(active && (panel === active || panel.contains(active))),
      focusableCount: panel.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])').length,
    };
  }

  function getMenuHighlightState(sel, adapter, kind) {
    const tr = document.querySelector(sel);
    const panel = tr ? resolvePanelAndPositioner(tr, adapter, kind).panel : null;
    if (!panel) return { panelFound: false, itemCount: 0, sig: "" };
    const items = Array.from(panel.querySelectorAll('[role="menuitem"], [role="option"], [data-slot="item"]'));
    const hi = panel.querySelector('[data-highlighted], [data-active], [aria-selected="true"]');
    const act = document.activeElement;
    const desc = panel.getAttribute("aria-activedescendant") || (act ? act.getAttribute("aria-activedescendant") : "") || "";
    return { panelFound: true, itemCount: items.length, sig: (act ? buildSelector(act) + "#" + items.indexOf(act) : "") + "|" + (hi ? buildSelector(hi) + "#" + items.indexOf(hi) : "") + "|" + desc };
  }

  function getTabSelectionState(sel) {
    const tr = document.querySelector(sel);
    if (!tr) return { tabCount: 0, selectedSig: "" };
    const list = tr.closest('[role="tablist"]') || tr.parentElement;
    const tabs = list ? Array.from(list.querySelectorAll('[role="tab"]')) : [tr];
    return { tabCount: tabs.length, selectedSig: tabs.filter((t) => t.getAttribute("aria-selected") === "true" || t.hasAttribute("data-selected") || t.getAttribute("data-state") === "active").map(buildSelector).join(",") };
  }

  function focusVisualSig(el) {
    const st = getComputedStyle(el);
    const parts = [st.outlineStyle, st.outlineWidth, st.outlineColor, st.boxShadow, st.borderColor, st.backgroundColor, st.textDecorationColor, st.stroke, st.strokeWidth];
    const kids = el.querySelectorAll("rect, circle, ellipse, path, polygon, line, polyline, g, [data-focus-ring]");
    for (let i = 0; i < Math.min(kids.length, 6); i++) {
      const c = getComputedStyle(kids[i]);
      parts.push("c" + i + ":" + [c.outlineStyle, c.outlineWidth, c.outlineColor, c.boxShadow, c.borderColor, c.stroke, c.strokeWidth, c.fill].join(","));
    }
    const p = el.parentElement;
    if (p && p !== document.body && p !== document.documentElement) {
      const ps = getComputedStyle(p);
      parts.push("p:" + [ps.outlineStyle, ps.outlineWidth, ps.outlineColor, ps.boxShadow, ps.borderColor].join(","));
    }
    return parts.join("|");
  }

  window.__kikuProbe = {
    waitUntilSettled, scanGeometry, discoverWidgets, inspectOpenPanel, getMenuHighlightState, getTabSelectionState,
    getFallbackCloseSelector(ps, ts) {
      const panel = ps ? document.querySelector(ps) : null;
      const btn = panel?.querySelector('[data-slot="close"], [aria-label*="Close"], [aria-label*="close"], [aria-label*="閉"]');
      return btn && isVisible(btn) ? buildSelector(btn) : ts || null;
    },
    isFocusInside(ps) { const p = document.querySelector(ps), a = document.activeElement; return Boolean(p && a && (p === a || p.contains(a))); },
    isFocusOnTrigger(ts) { const t = document.querySelector(ts), a = document.activeElement; return Boolean(t && a && (t === a || t.contains(a))); },
    isStillOpen(ts, ad, k) { const t = document.querySelector(ts); return Boolean(t && isWidgetOpen(t, ad, k)); },
    captureActiveFocusVisual() {
      const el = document.activeElement;
      return !el || el === document.body || el === document.documentElement ? null : { selector: buildSelector(el), meta: targetMeta(el), sig: focusVisualSig(el) };
    },
    listFocusablePreFocus() {
      const nodes = Array.from(document.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]'))
        .filter((el) => isVisible(el) && !el.closest("[data-kiku-ignore]")).slice(0, 25);
      const map = {};
      for (const el of nodes) map[buildSelector(el)] = focusVisualSig(el);
      return map;
    },
  };
})();
`;
