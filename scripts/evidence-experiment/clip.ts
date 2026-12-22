// SPDX-License-Identifier: MIT
import type { Page } from "playwright-core";
import { decodePng } from "./png.ts";

// Measures what the browser painted. No CSS clipping rule is modelled here.
export interface ClipEvidence {
  readonly status: "measured" | "unknown";
  readonly reason?: string;
  readonly lostPx: number;
  readonly by: { selector: string; lostPx: number } | null;
  readonly shots: number;
}

const MARK = "data-k-fork";

async function mask(page: Page, box: { x: number; y: number; width: number; height: number }) {
  const shot = async (color: string) => {
    await page.evaluate(
      ([m, c]) => {
        const p = document.querySelector<HTMLElement>(`[${m}=panel]`) ?? deep(m!);
        function deep(mark: string): HTMLElement {
          let r: any = null;
          const walk = (n: any) => {
            for (const e of n.querySelectorAll("*")) {
              if (e.getAttribute(mark) === "panel") r = e;
              if (e.shadowRoot) walk(e.shadowRoot);
            }
          };
          walk(document);
          return r;
        }
        p.style.setProperty("background", c!, "important");
        p.style.setProperty("border-color", c!, "important");
      },
      [MARK, color] as const,
    );
    return decodePng(await page.screenshot({ clip: box, animations: "allow", caret: "hide", scale: "css" }));
  };
  const a = await shot("rgb(255, 0, 255)"),
    b = await shot("rgb(0, 255, 0)");
  // How strongly each pixel follows the panel's color: 255 for an opaque panel, 102 at 40% opacity, 0 where it is not painted.
  const share = new Uint8Array(a.width * a.height);
  for (let i = 0; i < share.length; i++) share[i] = Math.abs(a.data[i * a.bpp + 1]! - b.data[i * b.bpp + 1]!);
  return { width: a.width, height: a.height, share };
}
type Mask = Awaited<ReturnType<typeof mask>>;
/** Below this strength a pixel cannot be told from blending noise. */
const FAINT = 16;
/** Blending and encoding move a channel by less than this. */
const NOISE = 4;

/**
 * Side of the largest square that fits in the lost region: a strip k px thick scores k.
 * Lost means that the clip took away at least half of what this pixel shows without it. Pixels weaker than `floor` are ignored.
 */
function thickness(full: Mask, seen: Mask, floor: number) {
  const { width: w, height: h } = full,
    dp = new Uint16Array(w * h);
  let best = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (full.share[i]! < floor || seen.share[i]! * 2 >= full.share[i]!) continue;
      dp[i] = x && y ? 1 + Math.min(dp[i - 1]!, dp[i - w]!, dp[i - w - 1]!) : 1;
      if (dp[i]! > best) best = dp[i]!;
    }
  return best;
}

export async function measureClipping(page: Page, panelSel: string): Promise<ClipEvidence> {
  let shots = 0;
  const setup = await page.evaluate(
    ([sel, m]) => {
      const panel = document.querySelector<HTMLElement>(sel!);
      if (!panel) return null;
      for (const a of document.getAnimations()) {
        try {
          a.effect?.getComputedTiming().endTime === Infinity ? a.pause() : a.finish();
        } catch {
          a.pause();
        }
      }
      panel.setAttribute(m!, "panel");
      for (const [k, v] of [
        ["transition", "none"],
        ["box-shadow", "none"],
        ["outline", "none"],
      ])
        panel.style.setProperty(k!, v!, "important");
      for (const c of panel.children) (c as HTMLElement).style?.setProperty("visibility", "hidden", "important");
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
      return { clippers, box: { x: r.x, y: r.y, w: r.width, h: r.height }, vw: innerWidth, vh: innerHeight };
    },
    [panelSel, MARK] as const,
  );
  if (!setup) return { status: "unknown", reason: "panel-missing", lostPx: 0, by: null, shots };
  if (setup.clippers.length === 0) return { status: "measured", lostPx: 0, by: null, shots };
  const x = Math.max(0, Math.floor(setup.box.x) - 2),
    y = Math.max(0, Math.floor(setup.box.y) - 2);
  const box = {
    x,
    y,
    width: Math.min(setup.vw, Math.ceil(setup.box.x + setup.box.w) + 2) - x,
    height: Math.min(setup.vh, Math.ceil(setup.box.y + setup.box.h) + 2) - y,
  };
  if (box.width <= 0 || box.height <= 0)
    return { status: "unknown", reason: "outside-viewport", lostPx: 0, by: null, shots };

  // Lift the clip of the listed ancestors. The page is a disposable fork, so nothing is restored.
  const lift = (ids: number[]) =>
    page.evaluate(
      ([list, m, total]) => {
        const find = (v: string) => {
          let r: any = null;
          const walk = (n: any) => {
            for (const e of n.querySelectorAll("*")) {
              if (e.getAttribute(m) === v) r = e;
              if (e.shadowRoot) walk(e.shadowRoot);
            }
          };
          walk(document);
          return r as HTMLElement;
        };
        const panel = find("panel"),
          rect = () => {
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
        const same = () => rect().every((v, i) => Math.abs(v - w.__home[i]) < 0.02);
        for (const i of list as number[]) {
          const el = find("c" + i),
            cs = getComputedStyle(el),
            scrolled = [el.scrollLeft, el.scrollTop];
          const set = (k: string, v: string) => el.style.setProperty(k, v, "important");
          const contain = cs.contain;
          set("clip-path", "none");
          set("clip", "auto");
          set("mask", "none");
          set("content-visibility", "visible");
          if (/paint|strict|content/.test(contain))
            set("contain", /strict/.test(contain) ? "size layout style" : "layout style");
          if (
            (cs.overflowX === "visible" && cs.overflowY === "visible") ||
            el === document.body ||
            el === document.documentElement
          ) {
            if (!same()) return false;
            continue;
          }
          const tries: Array<() => void> = [
            () => {
              set("overflow", "visible");
            },
            () => {
              set("overflow", "visible");
              if (cs.display === "block") set("display", "flow-root");
            },
            () => {
              set("overflow", "visible");
              set("contain", "layout");
            },
            () => {
              set("overflow", "clip");
              set("overflow-clip-margin", "9999px");
            },
          ];
          let ok = false;
          const before = el.getAttribute("style")!;
          for (const t of tries) {
            el.setAttribute("style", before);
            t();
            if (same()) {
              ok = true;
              break;
            }
          }
          if (!ok && (scrolled[0] || scrolled[1])) {
            el.setAttribute("style", before);
            tries[0]!();
            const [hx, hy] = w.__home,
              k = panel.offsetWidth ? rect()[2]! / panel.offsetWidth : 1,
              [cx, cy] = rect();
            panel.style.setProperty("translate", `${(hx - cx!) / k}px ${(hy - cy!) / k}px`, "important");
            ok = same();
          }
          if (!ok) return false;
        }
        return true;
      },
      [ids, MARK, setup.clippers.length] as const,
    );

  const actual = await mask(page, box);
  shots += 2;
  const all = setup.clippers.map((_, i) => i);
  if (!(await lift(all))) return { status: "unknown", reason: "layout-moved", lostPx: 0, by: null, shots };
  const full = await mask(page, box);
  shots += 2;
  const gone = (seen: Mask, floor: number) => thickness(full, seen, floor);
  const strongest = full.share.reduce((a, b) => Math.max(a, b), 0),
    unknown = (reason: string, lostPx = 0) => ({ status: "unknown" as const, reason, lostPx, by: null, shots });
  if (strongest < FAINT) return unknown("panel-too-faint");
  // Half as strong as the panel itself leaves out its blended edge pixels.
  const solid = strongest / 2,
    lostPx = gone(actual, solid);
  if (lostPx <= 2) {
    // A blended edge is one pixel wide on each side. A thicker loss of weak pixels is a loss this measure cannot size.
    if (gone(actual, NOISE) > 4) return unknown("faint-part-lost", lostPx);
    // A picture of the viewport shows no loss beyond it, so "nothing lost" needs the whole panel in view.
    const { x, y, w, h } = setup.box;
    if (x <= -1 || y <= -1 || x + w >= setup.vw + 1 || y + h >= setup.vh + 1)
      return unknown("partly-outside-viewport", lostPx);
    return { status: "measured", lostPx, by: null, shots };
  }
  let by = { selector: setup.clippers[0]!, lostPx };
  if (all.length > 1) {
    let best = -1;
    for (const i of all) {
      if (!(await lift(all.filter(j => j !== i)))) continue;
      const one = await mask(page, box);
      shots += 2;
      const t = gone(one, solid);
      if (t > best) {
        best = t;
        by = { selector: setup.clippers[i]!, lostPx: t };
      }
    }
  }
  return { status: "measured", lostPx, by, shots };
}
