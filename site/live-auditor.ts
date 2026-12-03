import { alphaComposite, contrastRatio } from "../src/color.ts";
import type { RgbaColor } from "../src/types.ts";

const hostId = "kiku-live-auditor-host";
const interactive =
  "button,a[href],input:not([type=hidden]),select,textarea,[role=button],[role=tab]";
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
};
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
function hasName(el: Element) {
  const input = el.localName === "input";
  const type = el.getAttribute("type")?.toLowerCase();
  if (el.getAttribute("aria-label")?.trim() || el.getAttribute("title")?.trim())
    return true;
  if (
    el
      .getAttribute("aria-labelledby")
      ?.split(/\s+/)
      .some((id) => rootFor(el).getElementById(id)?.textContent?.trim())
  )
    return true;
  if (
    Array.from((el as HTMLInputElement).labels ?? []).some((label) =>
      label.textContent?.trim(),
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
  if (
    !input &&
    ((el as HTMLElement).innerText?.trim() ||
      el.querySelector("img[alt]:not([alt=''])"))
  )
    return true;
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
    if (!rect.width || !rect.height) continue;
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
      if (el.matches("button,input,[role=button],[role=tab]") && !hasName(el))
        flag(
          "MISSING_ACCESSIBLE_NAME",
          "Empty accessible name",
          "Descriptive name",
        );
    }
    if (s.position !== "static" && Number(s.zIndex) >= 999)
      flag("RAW_ZINDEX_ARMS_RACE", s.zIndex, "< 999");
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
  *{box-sizing:border-box}.card{pointer-events:auto;position:absolute;top:var(--kiku-live-hud-top,12px);bottom:var(--kiku-live-hud-bottom,auto);right:12px;width:min(370px,calc(100vw - 24px));max-height:var(--kiku-live-hud-height,calc(100vh - 24px));overflow:auto;background:#fff;color:#172220;border:1px solid #ccd4d1;border-radius:14px;box-shadow:0 8px 36px #14201e33;padding:16px;font:14px/1.4 system-ui,sans-serif}
  header,footer{display:flex;align-items:center;gap:6px;flex-wrap:wrap}header strong{font-size:18px;margin-right:auto}button{min-width:var(--ds-support-target,44px);min-height:var(--ds-support-target,44px);font:inherit;color:inherit;background:#f5f7f6;border:1px solid #ccd4d1;border-radius:6px;padding:5px 8px;cursor:pointer}button:hover,button:focus-visible{background:#e3efea}.status{padding:2px 8px;border-radius:20px;font-weight:700;background:#e2f5e9;color:#14522e}.fail{background:#fbe9e6;color:#842719}ol{list-style:none;padding:0;max-height:var(--kiku-live-findings-height,34vh);overflow:auto}li button{width:100%;text-align:left;margin-bottom:3px;overflow-wrap:anywhere}small{display:block}.rings{pointer-events:none;position:absolute;inset:0;overflow:hidden}.ring{position:absolute;box-sizing:border-box;border:2px solid #b33426;color:white;font:bold 12px system-ui}.ring span{background:#8d281d;padding:0 3px}.active{border:4px solid #0059be}.active span{background:#0059be}
  </style><div class="rings"></div><section class="card" aria-label="kiku live auditor"><header><strong>kiku Live Auditor</strong><span class="status"></span><button data-do="close" aria-label="Close (Esc)">×</button></header><p aria-live="polite"></p><ol></ol><footer><button data-do="prompt">Copy AI Fix Prompt</button><button data-do="json">Copy JSON</button><button data-do="scan">Re-scan</button><button data-do="rings" aria-pressed="true">Rings on</button></footer></section>`;
  doc.documentElement.append(host);
  const rings = shadow.querySelector(".rings")!,
    list = shadow.querySelector("ol")!,
    status = shadow.querySelector(".status")!,
    note = shadow.querySelector("p")!;
  const listeners = new AbortController();
  let show = true,
    selected = -1,
    frame = 0;
  function draw() {
    frame = 0;
    rings.replaceChildren();
    if (!show) return;
    audit.targets.forEach((el, i) => {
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
      ring.style.cssText = `top:${r.top}px;left:${r.left}px;width:${r.width}px;height:${r.height}px;z-index:${i === selected ? 1 : 0}`;
      label.textContent = String(i + 1);
      ring.append(label);
      rings.append(ring);
    });
  }
  function schedule() {
    if (!frame) frame = win!.requestAnimationFrame(draw);
  }
  function render() {
    selected = -1;
    const { violations, elementsChecked } = audit.report;
    status.textContent = violations.length ? "Fail" : "Pass";
    status.classList.toggle("fail", !!violations.length);
    note.textContent = `${violations.length} findings · ${elementsChecked} elements checked`;
    list.replaceChildren();
    violations.forEach((v, i) => {
      const item = doc.createElement("li"),
        btn = doc.createElement("button"),
        sub = doc.createElement("small");
      btn.dataset.index = String(i);
      btn.textContent = i + 1 + ". " + v.code;
      sub.textContent = v.selector + " · " + v.measured;
      btn.append(sub);
      item.append(btn);
      list.append(item);
    });
    schedule();
  }
  function close() {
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
      if (btn.dataset.index !== undefined) {
        selected = Number(btn.dataset.index);
        audit.targets[selected]?.scrollIntoView({
          behavior: "smooth",
          block: "center",
        });
        schedule();
        return;
      }
      switch (btn.dataset.do) {
        case "close":
          close();
          break;
        case "scan":
          host.style.setProperty("display", "none", "important");
          try {
            audit = measure(doc);
          } finally {
            host.style.removeProperty("display");
          }
          render();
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
      if (e.key === "Escape") close();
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
  window.__kikuToggleLiveAuditor ??= () => {
    const close = mounted.get(document);
    if (close) close();
    else mountKikuLiveAuditor(document);
  };
  window.__kikuToggleLiveAuditor();
}
