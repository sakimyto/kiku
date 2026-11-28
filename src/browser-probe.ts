// Single self-contained browser evaluation script (<15KB) injected once per page.
// Uses native DOM APIs (Range.getClientRects, elementsFromPoint, getComputedStyle).

export const BROWSER_PROBE_SCRIPT = /* js */ `
(() => {
  if (window.__kikuProbe) return;

  function parseRgba(str) {
    if (!str || str === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
    const m = str.match(/rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:[,/\\s]+([\\d.]+))?\\s*\\)/);
    if (!m) return null;
    return {
      r: Number(m[1]),
      g: Number(m[2]),
      b: Number(m[3]),
      a: m[4] !== undefined ? Number(m[4]) : 1,
    };
  }

  function composite(fg, bg) {
    const a = fg.a + bg.a * (1 - fg.a);
    if (a <= 0) return { r: 255, g: 255, b: 255, a: 1 };
    return {
      r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a,
      g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a,
      b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a,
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

  function contrast(fg, bg) {
    const eff = fg.a < 1 ? composite(fg, bg) : fg;
    const l1 = luminance(eff);
    const l2 = luminance(bg);
    const hi = Math.max(l1, l2);
    const lo = Math.min(l1, l2);
    return Number(((hi + 0.05) / (lo + 0.05)).toFixed(2));
  }

  function isVisible(el) {
    if (!el || !(el instanceof Element)) return false;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    // sr-only exclusion
    if (rect.width <= 2 && rect.height <= 2 && (style.overflow === "hidden" || style.clip !== "auto")) return false;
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
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && depth < 4) {
      let seg = cur.tagName.toLowerCase();
      if (cur.id) {
        parts.unshift("#" + CSS.escape(cur.id));
        break;
      }
      const parent = cur.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter((s) => s.tagName === cur.tagName);
        if (siblings.length > 1) {
          seg += ":nth-of-type(" + (siblings.indexOf(cur) + 1) + ")";
        }
      }
      parts.unshift(seg);
      cur = parent;
      depth++;
    }
    return parts.join(" > ");
  }

  function targetMeta(el) {
    return {
      selector: buildSelector(el),
      role: el.getAttribute("role") || el.getAttribute("data-role") || el.tagName.toLowerCase(),
      textPreview: (el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 40) || null,
      sourceHint: el.getAttribute("data-kiku-src") || null,
      classes: Array.from(el.classList || []),
    };
  }

  function effectiveBackground(el) {
    const layers = [];
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const st = getComputedStyle(cur);
      if (
        (st.backgroundImage && st.backgroundImage !== "none") ||
        (st.backdropFilter && st.backdropFilter !== "none")
      ) {
        return { complex: true, color: null };
      }
      const bg = parseRgba(st.backgroundColor);
      if (bg && bg.a > 0) {
        layers.push(bg);
        if (bg.a >= 0.999) break;
      }
      cur = cur.parentElement;
    }
    let acc = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = layers.length - 1; i >= 0; i--) {
      acc = composite(layers[i], acc);
    }
    return { complex: false, color: acc };
  }

  function getDirectTextRects(el) {
    const rects = [];
    for (const node of el.childNodes) {
      if (node.nodeType === 3 && node.textContent && node.textContent.trim().length > 0) {
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const r of range.getClientRects()) {
          if (r.width > 1 && r.height > 1) {
            rects.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height });
          }
        }
      }
    }
    return rects;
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

  function scanGeometry(opts) {
    const root = opts?.rootSelector ? document.querySelector(opts.rootSelector) : document.body;
    if (!root) {
      return { findings: [], suppressedCount: 0, skippedComplexBackgroundCount: 0, antiHackCounts: { ignore: 0, allowOverflow: 0 } };
    }
    const isMobile = Boolean(opts?.isMobile);
    const normalMin = opts?.normalTextMin ?? 4.5;
    const largeMin = opts?.largeTextMin ?? 3.0;
    const skipDocScroll = Boolean(opts?.rootSelector);

    const findings = [];
    let suppressedCount = 0;
    let skippedComplexBackgroundCount = 0;

    // 1. Horizontal scroll
    if (!skipDocScroll && document.documentElement.scrollWidth > window.innerWidth + 1) {
      let culprit = document.body;
      let maxRight = window.innerWidth;
      for (const el of document.querySelectorAll("body *")) {
        if (!isVisible(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.right > maxRight + 1) {
          maxRight = r.right;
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

    const allEls = opts?.rootSelector ? [root, ...root.querySelectorAll("*")] : Array.from(root.querySelectorAll("*"));
    const textBoxes = [];
    const interactiveSelectors = 'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"], [role="menuitem"], [role="switch"]';

    for (const el of allEls) {
      if (el.closest?.("[data-kiku-ignore]")) {
        suppressedCount++;
        continue;
      }
      if (!isVisible(el)) continue;

      const st = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      const textRects = getDirectTextRects(el);
      const hasDirectText = textRects.length > 0;

      // 2. Text overflow clipping
      if (hasDirectText) {
        const overflowX = el.scrollWidth > el.clientWidth + 2;
        const overflowY = el.scrollHeight > el.clientHeight + 2;
        if (overflowX || overflowY) {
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
          const allowAttr = el.hasAttribute("data-allow-overflow") || Boolean(el.closest("[data-allow-overflow]"));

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

      // 3. Computed contrast
      if (hasDirectText) {
        const isDisabled = el.matches(":disabled") || el.getAttribute("aria-disabled") === "true" || Boolean(el.closest('[aria-disabled="true"], :disabled'));
        if (isDisabled) {
          suppressedCount++;
        } else {
          const fg = parseRgba(st.color);
          const bgRes = effectiveBackground(el);
          if (bgRes.complex) {
            skippedComplexBackgroundCount++;
          } else if (fg && bgRes.color) {
            const fontSize = parseFloat(st.fontSize) || 16;
            const fontWeight = parseInt(st.fontWeight, 10) || 400;
            const isLarge = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
            const req = isLarge ? largeMin : normalMin;
            const ratio = contrast(fg, bgRes.color);
            if (ratio < req) {
              findings.push({
                code: "COMPUTED_CONTRAST_FAIL",
                severity: "error",
                target: targetMeta(el),
                measured: {
                  ratio,
                  required: req,
                  color: st.color,
                  effectiveBg: "rgb(" + Math.round(bgRes.color.r) + ", " + Math.round(bgRes.color.g) + ", " + Math.round(bgRes.color.b) + ")",
                  fontSizePx: Math.round(fontSize),
                },
                cause: "Rendered text contrast ratio " + ratio + ":1 is below WCAG AA " + req + ":1",
              });
            }
          }
        }
      }

      // 4. Tap target size (mobile)
      if (isMobile && el.matches(interactiveSelectors)) {
        const isInlineProseLink =
          el.tagName === "A" &&
          st.display === "inline" &&
          Boolean(el.closest("p, li, blockquote"));
        if (isInlineProseLink) {
          suppressedCount++;
        } else if (rect.width < 24 || rect.height < 24) {
          findings.push({
            code: "TAP_TARGET_TOO_SMALL",
            severity: "error",
            target: targetMeta(el),
            measured: { width: Math.round(rect.width), height: Math.round(rect.height), minRequired: 24 },
            cause: "Interactive tap target on mobile is smaller than 24x24px minimum",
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

      // Collect text Range rects for precise overlap check
      if (hasDirectText && st.pointerEvents !== "none") {
        const bucket = layerBucket(el);
        for (const tr of textRects) {
          textBoxes.push({ el, rect: tr, bucket, isInput: el.tagName === "INPUT" || el.tagName === "TEXTAREA" });
        }
      }
    }

    // 5. Element overlap using Range API text rects
    for (let i = 0; i < textBoxes.length; i++) {
      for (let j = i + 1; j < textBoxes.length; j++) {
        const a = textBoxes[i];
        const b = textBoxes[j];
        if (a.el === b.el) continue;
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        if (a.bucket !== b.bucket) continue;
        const area = rectIntersectionArea(a.rect, b.rect);
        if (area <= 4) continue;
        const minArea = Math.min(a.rect.width * a.rect.height, b.rect.width * b.rect.height);
        if (minArea <= 0 || area / minArea <= 0.05) continue;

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

    return {
      findings,
      suppressedCount,
      skippedComplexBackgroundCount,
      antiHackCounts: {
        ignore: document.querySelectorAll("[data-kiku-ignore]").length,
        allowOverflow: document.querySelectorAll("[data-allow-overflow]").length,
      },
    };
  }

  function resolvePanelAndPositioner(trigger, adapter, kind) {
    // 1. HTML Invoker Commands (commandfor)
    const cmdFor = trigger.getAttribute("commandfor");
    if (cmdFor) {
      const panel = document.getElementById(cmdFor);
      if (panel) return { panel, positioner: panel };
    }
    // 2. Popover API
    const popTarget = trigger.getAttribute("popovertarget");
    if (popTarget) {
      const panel = document.getElementById(popTarget);
      if (panel) return { panel, positioner: panel };
    }
    // 3. aria-controls
    const controls = trigger.getAttribute("aria-controls");
    if (controls) {
      const panel = document.getElementById(controls);
      if (panel) {
        const positioner =
          panel.closest('[data-slot="positioner"], [data-part="positioner"], [data-side], [data-radix-popper-content-wrapper]') ||
          panel;
        return { panel, positioner };
      }
    }
    // 4. Contract sibling / scope
    const scope = trigger.closest("[data-role]");
    if (scope) {
      const panel = scope.querySelector('[data-slot="panel"]');
      const positioner = scope.querySelector('[data-slot="positioner"]') || panel;
      if (panel) return { panel, positioner };
    }
    // 5. Open dialog fallback
    if (kind === "dialog") {
      const openDialog = document.querySelector('dialog[open], [role="dialog"][data-open], [role="dialog"][data-state="open"]');
      if (openDialog) {
        const positioner = openDialog.closest('[data-slot="positioner"]') || openDialog;
        return { panel: openDialog, positioner };
      }
    }
    // 6. details > summary
    if (trigger.tagName === "SUMMARY" && trigger.parentElement?.tagName === "DETAILS") {
      return { panel: trigger.parentElement, positioner: trigger.parentElement };
    }
    return { panel: null, positioner: null };
  }

  function isWidgetOpen(trigger, adapter, kind) {
    if (trigger.getAttribute("aria-expanded") === "true") return true;
    if (trigger.hasAttribute("data-popup-open")) return true;
    if (trigger.getAttribute("data-state") === "open") return true;
    const { panel } = resolvePanelAndPositioner(trigger, adapter, kind);
    if (!panel) return false;
    if (panel.tagName === "DIALOG" && panel.hasAttribute("open")) return true;
    if (panel.tagName === "DETAILS" && panel.hasAttribute("open")) return true;
    try {
      if (panel.matches(":popover-open")) return true;
    } catch {}
    if (panel.hasAttribute("data-open")) return true;
    if (panel.getAttribute("data-state") === "open") return true;
    return isVisible(panel);
  }

  function discoverWidgets(rootSelector) {
    const scope = rootSelector ? document.querySelector(rootSelector) : document;
    if (!scope) return [];

    const seen = new Set();
    const widgets = [];
    const priorityMap = { dialog: 1, popover: 2, menu: 2, combobox: 3, tabs: 4, accordion: 5, switch: 6, disclosure: 7 };

    function tryAdd(el, adapter, kind, isModal) {
      if (!el || seen.has(el)) return;
      if (!isVisible(el)) return;
      if (el.matches('a[href], [data-kiku-ignore], [data-destructive]')) {
        const allowModalTrigger =
          el.getAttribute("aria-haspopup") === "dialog" || el.getAttribute("command") === "show-modal";
        if (!allowModalTrigger || el.hasAttribute("data-kiku-ignore")) return;
      }
      if (el.getAttribute("type") === "submit") return;
      seen.add(el);
      const id = "w-" + (widgets.length + 1);
      el.setAttribute("data-kiku-wid", id);
      widgets.push({
        id,
        kind,
        adapter,
        isModal,
        triggerSelector: '[data-kiku-wid="' + id + '"]',
        sourceHint: el.getAttribute("data-kiku-src") || null,
        textPreview: (el.textContent || "").trim().slice(0, 40) || null,
        priority: priorityMap[kind] || 9,
      });
    }

    // 1. contract
    for (const el of scope.querySelectorAll('[data-role] [data-slot="trigger"]')) {
      const role = el.closest("[data-role]")?.getAttribute("data-role") || "popover";
      const kind = role === "dialog" ? "dialog" : role === "menu" ? "menu" : "popover";
      tryAdd(el, "contract", kind, kind === "dialog");
    }

    // 2. ark-zag
    for (const el of scope.querySelectorAll('[data-scope][data-part="trigger"]')) {
      const sc = el.getAttribute("data-scope") || "popover";
      const kind = sc.includes("dialog") ? "dialog" : sc.includes("menu") ? "menu" : "popover";
      tryAdd(el, "ark-zag", kind, kind === "dialog");
    }

    // 3. base-ui
    for (const el of scope.querySelectorAll('[data-base-ui-trigger], [data-popup-open], [aria-haspopup][data-base-ui]')) {
      const hp = el.getAttribute("aria-haspopup");
      const kind = hp === "dialog" ? "dialog" : hp === "menu" ? "menu" : "popover";
      tryAdd(el, "base-ui", kind, kind === "dialog");
    }

    // 4. radix
    for (const el of scope.querySelectorAll('[aria-haspopup][data-state]')) {
      const hp = el.getAttribute("aria-haspopup");
      const kind = hp === "dialog" ? "dialog" : hp === "menu" ? "menu" : "popover";
      tryAdd(el, "radix", kind, kind === "dialog");
    }

    // 5. native (HTML Invoker Commands commandfor/command + popovertarget + details)
    for (const el of scope.querySelectorAll('[commandfor][command]')) {
      const cmd = (el.getAttribute("command") || "").toLowerCase();
      if (cmd === "show-modal") tryAdd(el, "native", "dialog", true);
      else if (cmd.includes("popover")) tryAdd(el, "native", "popover", false);
    }
    for (const el of scope.querySelectorAll("[popovertarget]")) {
      tryAdd(el, "native", "popover", false);
    }
    for (const el of scope.querySelectorAll("details > summary")) {
      tryAdd(el, "native", "disclosure", false);
    }

    // 6. aria-generic
    for (const el of scope.querySelectorAll('[aria-haspopup], [aria-expanded][aria-controls], [role="tab"]')) {
      const roleAttr = el.getAttribute("role");
      const hp = el.getAttribute("aria-haspopup");
      if (roleAttr === "tab") {
        tryAdd(el, "aria-generic", "tabs", false);
      } else {
        const kind = hp === "dialog" ? "dialog" : hp === "menu" ? "menu" : "popover";
        tryAdd(el, "aria-generic", kind, kind === "dialog");
      }
    }

    return widgets
      .sort((a, b) => a.priority - b.priority)
      .slice(0, 30);
  }

  function inspectOpenPanel(triggerSelector, adapter, kind, isMobile) {
    const trigger = document.querySelector(triggerSelector);
    if (!trigger) return { open: false, findings: [], panelSelector: null, focusInsidePanel: false, focusableCount: 0 };

    const open = isWidgetOpen(trigger, adapter, kind);
    const { panel, positioner } = resolvePanelAndPositioner(trigger, adapter, kind);
    if (!open || !panel || !isVisible(panel)) {
      return { open: false, findings: [], panelSelector: null, focusInsidePanel: false, focusableCount: 0 };
    }

    const findings = [];
    const panelRect = panel.getBoundingClientRect();
    const panelStyle = getComputedStyle(panel);
    const posEl = positioner || panel;

    // 1. Reduced motion check inside Phase 2 (no separate Phase 3 needed)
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

    // 2. Viewport clipping
    const clippedRight = Math.round(panelRect.right - window.innerWidth);
    const clippedLeft = Math.round(-panelRect.left);
    const clippedBottom = Math.round(panelRect.bottom - window.innerHeight);
    const clippedTop = Math.round(-panelRect.top);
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

    // 3. Ancestor overflow clipping (containing block aware)
    let isTopLayer = false;
    try {
      isTopLayer = panel.matches(":popover-open") || panel.matches("dialog:modal");
    } catch {}
    if (!isTopLayer) {
      const posStyle = getComputedStyle(posEl);
      const isFixed = posStyle.position === "fixed";
      let cur = posEl.parentElement;
      let fixedBroken = false;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        const cst = getComputedStyle(cur);
        if (
          cst.transform !== "none" ||
          cst.filter !== "none" ||
          cst.perspective !== "none" ||
          (cst.contain && cst.contain.includes("paint"))
        ) {
          fixedBroken = true;
        }
        if (!isFixed || fixedBroken) {
          const clips =
            cst.overflow === "hidden" ||
            cst.overflow === "clip" ||
            cst.overflowX === "hidden" ||
            cst.overflowX === "clip" ||
            cst.overflowY === "hidden" ||
            cst.overflowY === "clip";
          if (clips) {
            const cRect = cur.getBoundingClientRect();
            const over = Math.max(
              panelRect.right - cRect.right,
              cRect.left - panelRect.left,
              panelRect.bottom - cRect.bottom,
              cRect.top - panelRect.top
            );
            if (over > 2) {
              findings.push({
                code: "ANCESTOR_CLIPPING",
                severity: "error",
                target: targetMeta(panel),
                measured: {
                  clippedByPx: Math.round(over),
                  ancestorSelector: buildSelector(cur),
                },
                cause: "Opened panel is clipped by ancestor overflow:hidden (" + buildSelector(cur) + ") by " + Math.round(over) + "px",
              });
              break;
            }
          }
        }
        cur = cur.parentElement;
      }
    }

    // 4. Overlay occlusion (5-point elementsFromPoint)
    const inset = Math.min(8, panelRect.width / 4, panelRect.height / 4);
    const samplePoints =
      panelRect.width < 20 || panelRect.height < 20
        ? [[panelRect.left + panelRect.width / 2, panelRect.top + panelRect.height / 2]]
        : [
            [panelRect.left + panelRect.width / 2, panelRect.top + panelRect.height / 2],
            [panelRect.left + inset, panelRect.top + inset],
            [panelRect.right - inset, panelRect.top + inset],
            [panelRect.left + inset, panelRect.bottom - inset],
            [panelRect.right - inset, panelRect.bottom - inset],
          ];

    for (const [px, py] of samplePoints) {
      if (px < 0 || py < 0 || px > window.innerWidth || py > window.innerHeight) continue;
      const stack = document.elementsFromPoint(px, py);
      const topEl = stack[0];
      if (!topEl) continue;
      const insidePanel = panel === topEl || panel.contains(topEl) || posEl.contains(topEl);
      const isToast = Boolean(topEl.closest('[data-layer="toast"], [role="status"], [aria-live]'));
      if (!insidePanel && !isToast) {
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

    // 5. Panel internal geometry & contrast
    const panelIdAttr = "kiku-panel-" + Math.random().toString(36).slice(2, 8);
    panel.setAttribute("data-kiku-panel-scan", panelIdAttr);
    const innerScan = scanGeometry({ rootSelector: '[data-kiku-panel-scan="' + panelIdAttr + '"]', isMobile });
    panel.removeAttribute("data-kiku-panel-scan");
    findings.push(...innerScan.findings);

    const active = document.activeElement;
    const focusInsidePanel = Boolean(active && (panel === active || panel.contains(active)));
    const focusables = panel.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');

    return {
      open: true,
      findings,
      panelSelector: buildSelector(panel),
      focusInsidePanel,
      focusableCount: focusables.length,
    };
  }

  function isFocusInside(panelSelector) {
    const panel = document.querySelector(panelSelector);
    const active = document.activeElement;
    return Boolean(panel && active && (panel === active || panel.contains(active)));
  }

  function isFocusOnTrigger(triggerSelector) {
    const trigger = document.querySelector(triggerSelector);
    const active = document.activeElement;
    return Boolean(trigger && active && (trigger === active || trigger.contains(active)));
  }

  function isStillOpen(triggerSelector, adapter, kind) {
    const trigger = document.querySelector(triggerSelector);
    if (!trigger) return false;
    return isWidgetOpen(trigger, adapter, kind);
  }

  function captureActiveFocusVisual() {
    const el = document.activeElement;
    if (!el || el === document.body || el === document.documentElement) return null;
    const st = getComputedStyle(el);
    return {
      selector: buildSelector(el),
      meta: targetMeta(el),
      sig: [st.outlineStyle, st.outlineWidth, st.outlineColor, st.boxShadow, st.borderColor, st.backgroundColor, st.textDecorationColor].join("|"),
    };
  }

  function listFocusablePreFocus() {
    const nodes = Array.from(
      document.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]')
    )
      .filter((el) => isVisible(el) && !el.closest("[data-kiku-ignore]"))
      .slice(0, 25);

    const map = {};
    for (const el of nodes) {
      const sel = buildSelector(el);
      const st = getComputedStyle(el);
      map[sel] = [st.outlineStyle, st.outlineWidth, st.outlineColor, st.boxShadow, st.borderColor, st.backgroundColor, st.textDecorationColor].join("|");
    }
    return map;
  }

  window.__kikuProbe = {
    scanGeometry,
    discoverWidgets,
    inspectOpenPanel,
    isFocusInside,
    isFocusOnTrigger,
    isStillOpen,
    captureActiveFocusVisual,
    listFocusablePreFocus,
  };
})();
`;
