import { alphaComposite, contrastRatio } from "../src/color.ts";
import type { RgbaColor } from "../src/types.ts";

const hostId = "kiku-live-auditor-host";
const interactive =
  "button,a[href],input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=switch],[role=checkbox],[role=radio]";
const outerInteractive =
  "button,a[href],input:not([type=hidden]),select,textarea,[role=button],[role=link],[role=tab],[role=menuitem],[role=switch],[role=checkbox],[role=radio]";
const fixes = {
  COMPUTED_CONTRAST_FAIL:
    "Adjust the foreground or surface color until the measured ratio passes.",
  TAP_TARGET_TOO_SMALL: "Increase padding or minimum width and height to 44px.",
  VIEWPORT_CLIPPING: "Keep the opened surface or control inside the viewport at this width.",
  HORIZONTAL_OVERFLOW:
    "Constrain the element to its container and allow its content to wrap.",
  TEXT_CLIPPED: "Allow wrapping or increase the available space for text.",
  OCCLUDED_CONTROL:
    "Reposition the overlapping element or disable pointer events on decorative layers.",
  MISSING_ACCESSIBLE_NAME:
    "Supply a descriptive visible label or accessible name.",
  RAW_ZINDEX_ARMS_RACE: "Use a semantic stacking layer for this element.",
  BROKEN_MEDIA:
    "Verify the image loads cleanly and use object-fit: cover/contain to preserve its natural aspect ratio.",
  BROKEN_ARIA_REFERENCE:
    "Point aria-labelledby, aria-describedby, aria-controls, and label[for] to a single existing id in the same DOM root.",
  NESTED_INTERACTIVE:
    "Avoid nesting interactive controls inside another interactive control; make them siblings.",
  INVALID_ARIA_STATE:
    "Use valid WAI-ARIA 1.2 state token values (for example \"true\" or \"false\" instead of \"yes\" or \"1\").",
  POSITIVE_TABINDEX:
    "Replace positive tabindex values with 0 or DOM order so keyboard navigation stays predictable.",
  DUPLICATE_ID:
    "Ensure every id attribute is unique within the same DOM root so labels and ARIA references resolve reliably.",
};
const ariaBool = new Set(["true", "false"]);
const ariaBoolUndef = new Set(["true", "false", "undefined"]);
const ariaTristate = new Set(["true", "false", "mixed", "undefined"]);
const ariaDomains: ReadonlyArray<readonly [string, ReadonlySet<string>]> = [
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
type Code = keyof typeof fixes;
export interface LiveViolation {
  code: Code;
  selector: string;
  measured: string;
  threshold: string;
  fix: string;
}
export interface LiveAuditReport {
  elementsChecked: number;
  counts: Partial<Record<Code, number>>;
  violations: LiveViolation[];
}

function rootFor(el: Element) {
  return el.getRootNode() as ShadowRoot | Document;
}
function selectorFor(el: Element): string {
  const root = rootFor(el);
  const parts = [];
  for (let n: Element | null = el; n; n = n.parentElement) {
    if (n.id && root.getElementById(n.id) === n) {
      parts.unshift("#" + CSS.escape(n.id));
      break;
    }
    let i = 1;
    for (let s = n.previousElementSibling; s; s = s.previousElementSibling) i++;
    parts.unshift(CSS.escape(n.localName) + ":nth-child(" + i + ")");
  }
  const local = parts.join(" > ");
  return "host" in root ? selectorFor(root.host) + " >>> " + local : local;
}
function refHasName(ref: Element): boolean {
  if (ref.getAttribute("aria-label")?.trim()) return true;
  if (ref.localName === "img" && ref.getAttribute("alt")?.trim()) return true;
  if (ref.localName === "svg") {
    const title = ref.querySelector(":scope > title");
    if (title?.textContent?.trim()) return true;
  }
  if (ref.textContent?.trim()) return true;
  for (const child of ref.querySelectorAll("img[alt], [aria-label], svg > title")) {
    if (child.localName === "img" && child.getAttribute("alt")?.trim()) return true;
    if (child.getAttribute("aria-label")?.trim()) return true;
    if (child.localName === "title" && child.textContent?.trim()) return true;
  }
  return false;
}
function isHiddenWithin(node: Element, rootEl: Element, view: Window | null): boolean {
  for (let cur: Element | null = node; cur && cur !== rootEl; cur = cur.parentElement) {
    if (cur.getAttribute("aria-hidden") === "true" || cur.hasAttribute("hidden")) return true;
    // SVG <title> has UA display:none by default; check CSS visibility on its ancestors and on all non-title nodes.
    if (view && cur.localName !== "title") {
      const st = view.getComputedStyle(cur);
      if (
        st.display === "none" ||
        st.visibility === "hidden" ||
        st.visibility === "collapse" ||
        st.contentVisibility === "hidden"
      ) {
        return true;
      }
    }
  }
  return false;
}
function hasName(el: Element) {
  const root = rootFor(el);
  const view = el.ownerDocument?.defaultView ?? null;
  const rawLby = el.getAttribute("aria-labelledby")?.trim();
  if (rawLby) {
    let resolvedAny = false;
    for (const id of rawLby.split(/\s+/)) {
      const ref = root.getElementById(id);
      if (!ref) continue;
      resolvedAny = true;
      if (refHasName(ref)) return true;
    }
    // Match Chromium/Blink AccName behavior: a resolved empty aria-labelledby overrides fallbacks.
    if (resolvedAny) return false;
  }
  const input = el.localName === "input";
  const formControl = input || el.localName === "select" || el.localName === "textarea";
  const type = el.getAttribute("type")?.toLowerCase();
  if (el.getAttribute("aria-label")?.trim() || el.getAttribute("title")?.trim())
    return true;
  if (
    Array.from((el as HTMLInputElement).labels ?? []).some(
      (label) => !label.closest('[aria-hidden="true"], [hidden]') && label.textContent?.trim(),
    )
  )
    return true;
  if (
    input &&
    (type === "submit" ||
      type === "reset" ||
      (type === "button" && (el as HTMLInputElement).value.trim()))
  )
    return true;
  if (type === "image" && el.getAttribute("alt")?.trim()) return true;
  if (!formControl) {
    if ((el as HTMLElement).innerText?.trim()) return true;
    for (const child of el.querySelectorAll("img[alt], [aria-label], svg > title")) {
      if (isHiddenWithin(child, el, view)) continue;
      if (child.localName === "img" && child.getAttribute("alt")?.trim()) return true;
      if (child.getAttribute("aria-label")?.trim()) return true;
      if (child.localName === "title" && child.textContent?.trim()) return true;
    }
  }
  return false;
}
function measure(doc: Document) {
  const view = doc.defaultView;
  const report: LiveAuditReport = {
    elementsChecked: 0,
    counts: {},
    violations: [],
  };
  const targets: Element[] = [];
  if (!view || !doc.body) return { report, targets };
  const white = { r: 255, g: 255, b: 255, a: 1 };
  // Canvas converts computed CSS colors (including wide gamut) to sRGB.
  const canvas = doc.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const cache = new Map<string, RgbaColor>();
  function color(raw: string) {
    if (!context) return undefined;
    if (!cache.has(raw)) {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = raw;
      context.fillRect(0, 0, 1, 1);
      const pixels = context.getImageData(0, 0, 1, 1).data;
      cache.set(raw, {
        r: pixels[0]!,
        g: pixels[1]!,
        b: pixels[2]!,
        a: pixels[3]! / 255,
      });
    }
    return cache.get(raw);
  }
  const backgrounds = new WeakMap<Element, RgbaColor | undefined>();
  function background(el: Element | null): RgbaColor | undefined {
    if (!el) return white;
    if (backgrounds.has(el)) return backgrounds.get(el);
    const s = view!.getComputedStyle(el),
      bg = color(s.backgroundColor);
    let result;
    if (bg && s.backgroundImage === "none") {
      if (bg.a === 1) result = bg;
      else {
        const root = rootFor(el);
        const underneath = background(el.parentElement ?? ("host" in root ? root.host : null));
        if (underneath) result = alphaComposite(bg, underneath);
      }
    }
    backgrounds.set(el, result);
    return result;
  }

  const rootIdCounts = new WeakMap<Document | ShadowRoot, Map<string, number>>();
  const seenDuplicateIds = new WeakMap<Document | ShadowRoot, Set<string>>();
  function idCountsFor(root: Document | ShadowRoot) {
    let counts = rootIdCounts.get(root);
    if (!counts) {
      counts = new Map<string, number>();
      for (const node of root.querySelectorAll("[id]")) {
        const id = node.getAttribute("id");
        if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      rootIdCounts.set(root, counts);
    }
    return counts;
  }
  const width = doc.documentElement.clientWidth,
    height = doc.documentElement.clientHeight;
  function* visibleChildren(parent: ParentNode): Generator<Element> {
    for (const el of parent.children) {
      if (el.id === hostId || /^(?:script|style|template|noscript)$/.test(el.localName))
        continue;
      const style = view!.getComputedStyle(el);
      if (style.display === "none" || style.opacity === "0" || style.contentVisibility === "hidden")
        continue;
      if (style.visibility === "visible") yield el;
      if (el.shadowRoot) yield* visibleChildren(el.shadowRoot);
      yield* visibleChildren(el);
    }
  }
  for (const el of visibleChildren(doc.body)) {
    const rect = el.getBoundingClientRect();
    const isImg = el.localName === "img";
    if (!isImg && (!rect.width || !rect.height)) continue;
    report.elementsChecked++;
    let selector: string | undefined;
    function flag(code: Code, measured: string, threshold: string) {
      selector ??= selectorFor(el);
      report.violations.push({
        code,
        selector,
        measured,
        threshold,
        fix: fixes[code],
      });
      report.counts[code] = (report.counts[code] ?? 0) + 1;
      targets.push(el);
    }
    const s = view.getComputedStyle(el);
    const hasText = Array.from(el.childNodes).some(
      (n) => n.nodeType === 3 && n.textContent?.trim(),
    );
    if (hasText) {
      const fg = color(s.color),
        bg = background(el);
      if (fg && bg) {
        const ratio = contrastRatio(fg, bg),
          size = parseFloat(s.fontSize);
        const min =
          size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700)
            ? 3
            : 4.5;
        if (ratio < min)
          flag("COMPUTED_CONTRAST_FAIL", ratio + ":1", min + ":1");
      }
    }
    const control = el.matches(interactive);
    const prose =
      el.localName === "a" && s.display === "inline" && el.closest("p,li");
    if (control && !prose && (rect.width < 44 || rect.height < 44))
      flag(
        "TAP_TARGET_TOO_SMALL",
        `${rect.width.toFixed(1)} × ${rect.height.toFixed(1)}px`,
        "44 × 44px",
      );
    if (rect.right > width + 2 || rect.left < -2)
      flag(
        control || el.matches('dialog[open], [role="dialog"], [role="alertdialog"], :popover-open')
          ? "VIEWPORT_CLIPPING"
          : "HORIZONTAL_OVERFLOW",
        `${Math.round(rect.left)}…${Math.round(rect.right)}px`,
        `0…${width}px ±2`,
      );
    if (
      ((/^(hidden|clip)$/.test(s.overflowX) &&
        el.scrollWidth > el.clientWidth + 2) ||
        (/^(hidden|clip)$/.test(s.overflowY) &&
          el.scrollHeight > el.clientHeight + 2)) &&
      el.textContent?.trim()
    ) {
      flag(
        "TEXT_CLIPPED",
        `${el.scrollWidth} × ${el.scrollHeight}px`,
        `${el.clientWidth} × ${el.clientHeight}px ±2`,
      );
    }
    if (control) {
      const cx = rect.left + rect.width / 2,
        cy = rect.top + rect.height / 2;
      if (cx >= 0 && cx < width && cy >= 0 && cy < height) {
        const root = rootFor(el);
        let hit = root.elementFromPoint(cx, cy);
        if (hit?.id === hostId)
          hit =
            root
              .elementsFromPoint(cx, cy)
              .find((candidate) => candidate.id !== hostId) ?? null;
        if (hit && hit.id !== hostId && !el.contains(hit) && !hit.contains(el))
          flag(
            "OCCLUDED_CONTROL",
            selectorFor(hit),
            "Center receives pointer events",
          );
      }
      if (el.matches("button,a[href],input,select,textarea,[role=button],[role=tab],[role=switch],[role=checkbox],[role=radio]") && !hasName(el))
        flag(
          "MISSING_ACCESSIBLE_NAME",
          "Empty accessible name",
          "Descriptive name",
        );
      let outerControl: Element | null = null;
      let anc: Node | null = (el as HTMLElement).assignedSlot ?? el.parentElement ?? (el.parentNode instanceof ShadowRoot ? el.parentNode.host : null);
      while (anc && anc instanceof Element) {
        if (anc.matches(outerInteractive)) {
          outerControl = anc;
          break;
        }
        anc = (anc as HTMLElement).assignedSlot ?? anc.parentElement ?? (anc.parentNode instanceof ShadowRoot ? anc.parentNode.host : null);
      }
      if (outerControl) {
        flag(
          "NESTED_INTERACTIVE",
          `<${el.localName}> inside <${outerControl.localName}>`,
          "No nested interactive controls",
        );
      }
    }
    if (el.localName === "img") {
      const img = el as HTMLImageElement;
      const src = (img.currentSrc || img.getAttribute("src") || "").trim();
      if (src && img.complete && img.naturalWidth === 0) {
        let broken = true;
        if (context) {
          try {
            context.createPattern(img, "no-repeat");
            broken = false;
          } catch {
            broken = true;
          }
        }
        if (broken) flag("BROKEN_MEDIA", "naturalWidth = 0", "Decoded image");
      } else if (src && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0 && s.objectFit === "fill") {
        const cw = img.clientWidth - (parseFloat(s.paddingLeft) || 0) - (parseFloat(s.paddingRight) || 0);
        const ch = img.clientHeight - (parseFloat(s.paddingTop) || 0) - (parseFloat(s.paddingBottom) || 0);
        if (cw >= 24 && ch >= 24) {
          const nat = img.naturalWidth / img.naturalHeight;
          const ren = cw / ch;
          const ratio = Math.max(nat / ren, ren / nat);
          if (ratio > 1.35) {
            flag("BROKEN_MEDIA", `${ratio.toFixed(2)}x distortion`, "≤ 1.35x or object-fit");
          }
        }
      }
    }
    const counts = idCountsFor(rootFor(el));
    const checkRefs = (attr: string, raw: string | null, splitList: boolean) => {
      if (!raw) return;
      const ids = splitList ? raw.trim().split(/\s+/).filter(Boolean) : [raw];
      for (const id of ids) {
        const n = counts.get(id) ?? 0;
        if (n === 0) {
          flag("BROKEN_ARIA_REFERENCE", `${attr}="${id}" → missing`, "1 unique id");
          return;
        }
        if (n > 1) {
          flag("BROKEN_ARIA_REFERENCE", `${attr}="${id}" → ${n} duplicates`, "1 unique id");
          return;
        }
      }
    };
    if (el.hasAttribute("aria-labelledby")) checkRefs("aria-labelledby", el.getAttribute("aria-labelledby"), true);
    if (el.hasAttribute("aria-describedby")) checkRefs("aria-describedby", el.getAttribute("aria-describedby"), true);
    if (el.hasAttribute("aria-activedescendant")) checkRefs("aria-activedescendant", el.getAttribute("aria-activedescendant"), false);
    if (
      el.hasAttribute("aria-controls") &&
      (el.getAttribute("aria-expanded") === "true" ||
        (el.getAttribute("role") === "tab" && el.getAttribute("aria-selected") === "true"))
    ) {
      checkRefs("aria-controls", el.getAttribute("aria-controls"), true);
    }
    if (el.localName === "label" && el.hasAttribute("for")) checkRefs("for", el.getAttribute("for"), false);
    for (const [attr, allowed] of ariaDomains) {
      const val = el.getAttribute(attr)?.trim();
      if (val && !allowed.has(val)) {
        flag("INVALID_ARIA_STATE", `${attr}="${val.slice(0, 32)}"`, "Valid WAI-ARIA 1.2 value");
        break;
      }
    }
    if (s.position !== "static" && Number(s.zIndex) >= 999)
      flag("RAW_ZINDEX_ARMS_RACE", s.zIndex, "< 999");
    if (el.hasAttribute("tabindex") && (el as HTMLElement).tabIndex > 0) {
      const rawTab = el.getAttribute("tabindex")?.trim() ?? String((el as HTMLElement).tabIndex);
      flag("POSITIVE_TABINDEX", `tabindex="${rawTab}"`, "tabindex <= 0");
    }
    const elId = el.getAttribute("id");
    if (elId && (counts.get(elId) ?? 0) > 1) {
      const root = rootFor(el);
      let seen = seenDuplicateIds.get(root);
      if (!seen) {
        seen = new Set<string>();
        seenDuplicateIds.set(root, seen);
      }
      if (seen.has(elId)) {
        flag("DUPLICATE_ID", `id="${elId}" (${counts.get(elId)} occurrences)`, "Unique id per root");
      } else {
        seen.add(elId);
      }
    }
  }
  return { report, targets };
}
export function runLiveDomAudit(doc: Document = document): LiveAuditReport {
  return measure(doc).report;
}

const mounted = new WeakMap<Document, () => void>();
export function mountKikuLiveAuditor(doc: Document = document): () => void {
  const previous = mounted.get(doc);
  if (previous) return previous;
  const win = doc.defaultView;
  if (!win || !doc.documentElement || doc.getElementById(hostId))
    return () => {};
  const host = doc.createElement("div");
  host.id = hostId;
  host.style.cssText =
    "all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important";
  let audit = measure(doc);
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `<style>
  *{box-sizing:border-box}.card{pointer-events:auto;position:absolute;top:var(--kiku-live-hud-top,12px);bottom:var(--kiku-live-hud-bottom,auto);right:12px;width:min(370px,calc(100vw - 24px));max-height:var(--kiku-live-hud-height,calc(100vh - 24px));overflow:auto;background:#fff;color:#171d1b;border:1px solid #bfc9c4;border-radius:20px;box-shadow:0 8px 36px #0f151329;padding:16px;font:14px/1.4 system-ui,sans-serif}
  header,footer,.filters{display:flex;align-items:center;gap:6px;flex-wrap:wrap}header strong{font-size:18px;margin-right:auto}button{min-width:var(--ds-support-target,44px);min-height:var(--ds-support-target,44px);font:inherit;color:inherit;background:#f0f5f2;border:1px solid #bfc9c4;border-radius:999px;padding:5px 12px;cursor:pointer}button:hover,button:focus-visible{background:#cbe9de;color:#052019}button[aria-pressed="true"]{background:#006a56;color:#fff;border-color:#006a56}button[aria-pressed="true"]:hover,button[aria-pressed="true"]:focus-visible{background:#005141;color:#fff}.filters{margin:8px 0}.filters button{min-height:32px;min-width:auto;padding:2px 10px;font-size:12px}.status{padding:2px 10px;border-radius:999px;font-weight:700;background:#c4f0d5;color:#002111}.fail{background:#ffdad6;color:#410002}ol{list-style:none;padding:0;max-height:var(--kiku-live-findings-height,34vh);overflow:auto}li button{width:100%;text-align:left;border-radius:12px;margin-bottom:3px;overflow-wrap:anywhere}li button[aria-current="true"]{border-color:#154987;box-shadow:inset 3px 0 0 #154987}small{display:block}.hint{margin-top:3px;color:#3f4945}.rings{pointer-events:none;position:absolute;inset:0;overflow:hidden}.ring{position:absolute;box-sizing:border-box;border:2px solid #ba1a1a;color:white;font:bold 12px system-ui}.ring span{background:#93000a;padding:0 3px}.active{border:4px solid #154987}.active span{background:#154987}.xray-landmark{border:2px dashed #006a56}.xray-landmark span{background:#006a56}.xray-tab{border:1px solid #154987}.xray-tab span{background:#154987}.xray-tab-pos{border:2px dashed #745b00}.xray-tab-pos span{background:#745b00}
  @media (prefers-color-scheme:dark){.card{background:#171d1b;color:#dee4e0;border-color:#3f4945}button{background:#1b211f;border-color:#3f4945}button:hover,button:focus-visible{background:#314c44;color:#cbe9de}button[aria-pressed="true"]{background:#7cd8be;color:#00382c;border-color:#7cd8be}button[aria-pressed="true"]:hover,button[aria-pressed="true"]:focus-visible{background:#a6f2db;color:#002019}.status{background:#0d442b;color:#c4f0d5}.fail{background:#63080d;color:#ffdad6}.hint{color:#bfc9c4}}
  </style><div class="rings"></div><section class="card" aria-label="kiku live auditor"><header><strong>kiku Live Auditor</strong><span class="status"></span><button data-do="close" aria-label="Close (Esc)">×</button></header><p aria-live="polite"></p><div class="filters" role="group" aria-label="Filter by violation code"></div><ol></ol><footer><button data-do="prompt">Copy AI Fix Prompt</button><button data-do="md">Copy Markdown</button><button data-do="json">Copy JSON</button><button data-do="scan">Re-scan</button><button data-do="watch" aria-pressed="false">Watch</button><button data-do="xray" aria-pressed="false">X-Ray</button><button data-do="rings" aria-pressed="true">Rings on</button></footer></section>`;
  doc.documentElement.append(host);
  const rings = shadow.querySelector(".rings")!,
    filtersEl = shadow.querySelector(".filters")!,
    list = shadow.querySelector("ol")!,
    status = shadow.querySelector(".status")!,
    note = shadow.querySelector("p")!;
  const listeners = new AbortController();
  let show = true,
    xray = false,
    watching = false,
    scanning = false,
    watchTimer = 0,
    watchMaxTimer = 0,
    watchObserver: MutationObserver | null = null,
    selected = -1,
    activeFilter = "all",
    frame = 0;
  function rescan() {
    if (scanning) return;
    scanning = true;
    const prevDisplay = host.style.getPropertyValue("display");
    const prevPriority = host.style.getPropertyPriority("display");
    host.style.setProperty("display", "none", "important");
    try {
      audit = measure(doc);
    } finally {
      if (prevDisplay) host.style.setProperty("display", prevDisplay, prevPriority);
      else host.style.removeProperty("display");
      watchObserver?.takeRecords();
      scanning = false;
    }
    render();
    watchObserver?.takeRecords();
  }
  function stopWatch() {
    watching = false;
    if (watchTimer) {
      win!.clearTimeout(watchTimer);
      watchTimer = 0;
    }
    if (watchMaxTimer) {
      win!.clearTimeout(watchMaxTimer);
      watchMaxTimer = 0;
    }
    watchObserver?.disconnect();
    watchObserver = null;
  }
  function startWatch() {
    if (watching || typeof MutationObserver === "undefined" || !doc.body) return;
    watching = true;
    const flushWatch = () => {
      if (watchTimer) { win!.clearTimeout(watchTimer); watchTimer = 0; }
      if (watchMaxTimer) { win!.clearTimeout(watchMaxTimer); watchMaxTimer = 0; }
      if (watching) rescan();
    };
    watchObserver = new MutationObserver((records) => {
      if (scanning) return;
      const relevant = records.some((r) => !host.contains(r.target));
      if (!relevant) return;
      if (watchTimer) win!.clearTimeout(watchTimer);
      watchTimer = win!.setTimeout(flushWatch, 250);
      // Max-wait cap prevents continuous animations from starving rescan indefinitely.
      if (!watchMaxTimer) watchMaxTimer = win!.setTimeout(flushWatch, 1000);
    });
    watchObserver.observe(doc.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "class", "style", "hidden", "open", "tabindex", "id", "role", "for", "href", "alt", "title", "disabled", "type", "src",
        "aria-label", "aria-labelledby", "aria-describedby", "aria-activedescendant", "aria-controls",
        ...ariaDomains.map(([attr]) => attr),
      ],
    });
  }
  function visibleEntries() {
    return audit.report.violations
      .map((v, i) => ({ v, i, el: audit.targets[i] }))
      .filter(({ v }) => activeFilter === "all" || v.code === activeFilter);
  }
  function draw() {
    frame = 0;
    rings.replaceChildren();
    if (xray && doc.body) {
      const addBox = (el: Element, cls: string, text: string, z = 0): boolean => {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height || r.bottom < 0 || r.top > win!.innerHeight || r.right < 0 || r.left > win!.innerWidth) {
          return false;
        }
        const box = doc.createElement("div");
        const pill = doc.createElement("span");
        box.className = "ring " + cls;
        box.style.cssText = `top:${r.top}px;left:${r.left}px;width:${r.width}px;height:${r.height}px;z-index:${z}`;
        pill.textContent = text;
        box.append(pill);
        rings.append(box);
        return true;
      };
      const landmarks = doc.body.querySelectorAll(
        'header,nav,main,aside,footer,[role="banner"],[role="navigation"],[role="main"],[role="complementary"],[role="contentinfo"]',
      );
      for (const lm of landmarks) {
        if (host.contains(lm)) continue;
        const role = lm.getAttribute("role")?.trim().toLowerCase() ?? "";
        if (role === "none" || role === "presentation") continue;
        if (!role && (lm.localName === "header" || lm.localName === "footer") && lm.parentElement?.closest("article,aside,main,nav,section")) {
          continue;
        }
        if (win!.getComputedStyle(lm).visibility !== "visible") continue;
        addBox(lm, "xray-landmark", role ? `[${role}]` : `<${lm.localName}>`, 0);
      }
      const rawFocusables: { el: HTMLElement; ti: number; domOrder: number }[] = [];
      let order = 0;
      for (const node of doc.body.querySelectorAll(
        'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]',
      )) {
        if (host.contains(node) || !(node instanceof win!.HTMLElement)) continue;
        if (node.matches(":disabled") || node.closest("[inert],[hidden]")) continue;
        const ti = node.tabIndex;
        if (ti < 0) continue;
        if (node.getClientRects().length === 0) continue;
        const style = win!.getComputedStyle(node);
        if (style.display === "none" || style.visibility !== "visible") continue;
        rawFocusables.push({ el: node, ti, domOrder: order++ });
      }
      const radioGroups = new Map<Node, Map<string, { el: HTMLInputElement; ti: number; domOrder: number }[]>>();
      for (const item of rawFocusables) {
        if (item.el instanceof win!.HTMLInputElement && item.el.type === "radio" && item.el.name && item.ti === 0) {
          const scope: Node = item.el.form ?? item.el.getRootNode();
          let byName = radioGroups.get(scope);
          if (!byName) {
            byName = new Map();
            radioGroups.set(scope, byName);
          }
          const group = byName.get(item.el.name);
          const entry = { el: item.el, ti: item.ti, domOrder: item.domOrder };
          if (group) group.push(entry);
          else byName.set(item.el.name, [entry]);
        }
      }
      const keptRadios = new Set<HTMLElement>();
      for (const byName of radioGroups.values()) {
        for (const group of byName.values()) {
          const chosen = group.find((entry) => entry.el.checked) ?? group[0];
          if (chosen) keptRadios.add(chosen.el);
        }
      }
      const focusables = rawFocusables.filter(
        (item) =>
          !(item.el instanceof win!.HTMLInputElement && item.el.type === "radio" && item.el.name && item.ti === 0) ||
          keptRadios.has(item.el),
      );
      focusables.sort((a, b) => {
        if (a.ti > 0 && b.ti > 0) return a.ti - b.ti || a.domOrder - b.domOrder;
        if (a.ti > 0) return -1;
        if (b.ti > 0) return 1;
        return a.domOrder - b.domOrder;
      });
      let renderedTabs = 0;
      for (let idx = 0; idx < focusables.length && renderedTabs < 80; idx++) {
        const item = focusables[idx]!;
        if (
          addBox(
            item.el,
            item.ti > 0 ? "xray-tab-pos" : "xray-tab",
            item.ti > 0 ? `T${idx + 1} (tabindex=${item.ti})` : `T${idx + 1}`,
            1,
          )
        ) {
          renderedTabs++;
        }
      }
    }
    if (!show) return;
    visibleEntries().forEach(({ el, i }) => {
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (
        !r.width ||
        !r.height ||
        r.bottom < 0 ||
        r.top > win!.innerHeight ||
        r.right < 0 ||
        r.left > win!.innerWidth
      )
        return;
      const ring = doc.createElement("div"),
        label = doc.createElement("span");
      ring.className = "ring" + (i === selected ? " active" : "");
      ring.style.cssText = `top:${r.top}px;left:${r.left}px;width:${r.width}px;height:${r.height}px;z-index:${i === selected ? 3 : 2}`;
      label.textContent = String(i + 1);
      ring.append(label);
      rings.append(ring);
    });
  }
  function schedule() {
    if (!frame) frame = win!.requestAnimationFrame(draw);
  }
  function renderList() {
    list.replaceChildren();
    visibleEntries().forEach(({ v, i }) => {
      const item = doc.createElement("li"),
        btn = doc.createElement("button"),
        sub = doc.createElement("small");
      btn.dataset.index = String(i);
      if (i === selected) btn.setAttribute("aria-current", "true");
      btn.textContent = i + 1 + ". " + v.code;
      sub.textContent = v.selector + " · " + v.measured;
      btn.append(sub);
      if (i === selected) {
        const hint = doc.createElement("small");
        hint.className = "hint";
        hint.textContent = `Fix: ${v.fix}`;
        btn.append(hint);
      }
      item.append(btn);
      list.append(item);
    });
    schedule();
  }
  function render() {
    selected = -1;
    const { violations, elementsChecked, counts } = audit.report;
    if (activeFilter !== "all" && !violations.some((v) => v.code === activeFilter)) activeFilter = "all";
    const score = Math.max(0, 100 - violations.length * 12);
    const grade = score === 100 ? "A+" : score >= 90 ? "A" : score >= 80 ? "B" : score >= 65 ? "C" : score >= 45 ? "D" : "F";
    status.textContent = `${violations.length ? "Fail" : "Pass"} · ${score}/100 (${grade})`;
    status.classList.toggle("fail", !!violations.length);
    note.textContent = `${violations.length} findings · ${elementsChecked} elements checked`;
    filtersEl.replaceChildren();
    const codes = Object.keys(counts) as Code[];
    if (codes.length > 1) {
      const addChip = (code: string, label: string) => {
        const b = doc.createElement("button");
        b.type = "button";
        b.dataset.filter = code;
        b.setAttribute("aria-pressed", String(activeFilter === code));
        b.textContent = label;
        filtersEl.append(b);
      };
      addChip("all", `All (${violations.length})`);
      for (const code of codes) addChip(code, `${code} (${counts[code]})`);
    }
    renderList();
  }
  function close() {
    stopWatch();
    listeners.abort();
    win!.cancelAnimationFrame(frame);
    host.remove();
    mounted.delete(doc);
  }
  shadow.addEventListener(
    "click",
    async (e) => {
      const btn = (e.target as Element).closest("button");
      if (!btn) return;
      if (btn.dataset.filter !== undefined) {
        activeFilter = btn.dataset.filter;
        for (const chip of filtersEl.querySelectorAll("button")) {
          chip.setAttribute("aria-pressed", String((chip as HTMLButtonElement).dataset.filter === activeFilter));
        }
        selected = -1;
        renderList();
        return;
      }
      if (btn.dataset.index !== undefined) {
        selected = Number(btn.dataset.index);
        audit.targets[selected]?.scrollIntoView({
          behavior: "smooth",
          block: "center",
        });
        renderList();
        draw();
        return;
      }
      switch (btn.dataset.do) {
        case "close":
          close();
          break;
        case "scan":
          rescan();
          break;
        case "watch":
          if (watching) stopWatch();
          else startWatch();
          btn.setAttribute("aria-pressed", String(watching));
          btn.textContent = watching ? "Watching" : "Watch";
          break;
        case "xray":
          xray = !xray;
          btn.setAttribute("aria-pressed", String(xray));
          btn.textContent = xray ? "X-Ray on" : "X-Ray";
          draw();
          break;
        case "rings":
          show = !show;
          btn.setAttribute("aria-pressed", String(show));
          btn.textContent = show ? "Rings on" : "Rings off";
          schedule();
          break;
        default: {
          const content =
            btn.dataset.do === "json"
              ? JSON.stringify(audit.report, null, 2)
              : btn.dataset.do === "md"
                ? (() => {
                    const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
                    return [
                      `# kiku Live Audit (${esc(doc.location?.href ?? "page")})`,
                      "",
                      `- **Status**: ${esc(status.textContent ?? "")}`,
                      `- **Checked**: ${audit.report.elementsChecked} elements · **Findings**: ${audit.report.violations.length}`,
                      "",
                      "| # | Code | Selector | Measured | Expected |",
                      "| --- | --- | --- | --- | --- |",
                      ...audit.report.violations.map(
                        (v, idx) =>
                          `| ${idx + 1} | \`${esc(v.code)}\` | \`${esc(v.selector)}\` | ${esc(v.measured)} | ${esc(v.threshold)} |`,
                      ),
                    ].join("\n");
                  })()
                : [
                    "Fix these measured accessibility findings and verify at the same viewport.",
                    ...audit.report.violations.map(
                      (v) =>
                        `${v.selector} · ${v.code}: ${v.measured} (expected ${v.threshold}). ${v.fix}`,
                    ),
                  ].join("\n");
          try {
            await win.navigator.clipboard.writeText(content);
            note.textContent = "Copied";
          } catch {
            const field = doc.createElement("textarea");
            field.value = content;
            shadow.querySelector(".card")!.append(field);
            field.select();
            if (doc.execCommand?.("copy")) {
              field.remove();
              note.textContent = "Copied";
            } else note.textContent = "Select and copy the text below.";
          }
        }
      }
    },
    { signal: listeners.signal },
  );
  win.addEventListener(
    "keydown",
    (e) => {
      if (e.isComposing || e.defaultPrevented) return;
      const composed = e.composedPath?.()[0];
      const deepTarget =
        (composed instanceof win.HTMLElement ? composed : null) ??
        (doc.activeElement as HTMLElement | null);
      const isEditable = Boolean(
        deepTarget &&
          (/^(?:INPUT|TEXTAREA|SELECT)$/.test(deepTarget.tagName) || deepTarget.isContentEditable),
      );
      if (e.key === "Escape") {
        if (isEditable && !host.contains(deepTarget)) return;
        close();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || isEditable) return;
      if (e.key === "j" || e.key === "k") {
        const entries = visibleEntries();
        if (!entries.length) return;
        e.preventDefault();
        const pos = entries.findIndex((entry) => entry.i === selected);
        const nextPos =
          e.key === "j"
            ? (pos + 1) % entries.length
            : (pos <= 0 ? entries.length - 1 : pos - 1);
        const chosen = entries[nextPos]!;
        selected = chosen.i;
        chosen.el?.scrollIntoView({ behavior: "smooth", block: "center" });
        renderList();
        draw();
        schedule();
      }
    },
    { signal: listeners.signal },
  );
  win.addEventListener("scroll", schedule, {
    capture: true,
    passive: true,
    signal: listeners.signal,
  });
  win.addEventListener("resize", schedule, {
    passive: true,
    signal: listeners.signal,
  });
  mounted.set(doc, close);
  render();
  return close;
}
declare global {
  interface Window {
    __kikuToggleLiveAuditor?: () => void;
  }
}
declare const KIKU_AUDITOR_STANDALONE: boolean;
if (typeof KIKU_AUDITOR_STANDALONE !== "undefined" && KIKU_AUDITOR_STANDALONE && typeof window !== "undefined") {
  const currentScriptGetter = Object.getOwnPropertyDescriptor(Document.prototype, "currentScript")?.get;
  const currentScript = currentScriptGetter ? currentScriptGetter.call(document) : document.currentScript;
  const scriptEl = currentScript instanceof HTMLScriptElement ? currentScript : null;
  const studioAuditId = scriptEl ? scriptEl.getAttribute("data-kiku-studio-audit") : null;
  if (studioAuditId && /^[a-z0-9-]{1,32}$/i.test(studioAuditId) && window.parent && window.parent !== window) {
    let targetOrigin = "*";
    try {
      if (scriptEl?.src) {
        const parsedOrigin = new URL(scriptEl.src).origin;
        if (parsedOrigin && parsedOrigin !== "null") targetOrigin = parsedOrigin;
      }
    } catch {
      targetOrigin = "*";
    }
    // Reporting failed <script> loads from inside the audited document lets the
    // host mark a live audit unavailable even under a strict page CSP.
    EventTarget.prototype.addEventListener.call(window, "error", (event: Event) => {
      const target = event.target;
      if (target instanceof HTMLScriptElement)
        window.parent.postMessage({ type: "kiku-studio-audit", auditId: studioAuditId, error: true }, targetOrigin);
    }, true);
    const runAudit = () => {
      try {
        const { report } = measure(document);
        window.parent.postMessage({ type: "kiku-studio-audit", auditId: studioAuditId, report }, targetOrigin);
      } catch {
        window.parent.postMessage(
          { type: "kiku-studio-audit", auditId: studioAuditId, error: true, report: { violations: [] } },
          targetOrigin,
        );
      }
    };
    const readyStateGetter = Object.getOwnPropertyDescriptor(Document.prototype, "readyState")?.get;
    const readyState = readyStateGetter ? readyStateGetter.call(document) : document.readyState;
    if (readyState === "loading") {
      EventTarget.prototype.addEventListener.call(document, "DOMContentLoaded", runAudit, { once: true });
    } else {
      runAudit();
    }
  } else {
    window.__kikuToggleLiveAuditor ??= () => {
      const close = mounted.get(document);
      if (close) close();
      else mountKikuLiveAuditor(document);
    };
    window.__kikuToggleLiveAuditor();
  }
}
