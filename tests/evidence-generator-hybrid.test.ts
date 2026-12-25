// SPDX-License-Identifier: MIT
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chromium, firefox, webkit, type Browser } from "playwright-core";
import {
  computeGroundTruth,
  generateCase,
  generateCorpus,
  RULE_CODES,
  summarizeCorpus,
  type GeneratedCase,
  type GroundTruth,
} from "../scripts/evidence-experiment/generator.ts";
import {
  checkJudgeLaws,
  derivePostFreezeSeed,
  gradeAgainstTruth,
  judgeHybrid,
  measureClippingHybrid,
  recordHybridWidget,
  runHybridMutants,
  verifyLaw5Shuffles,
  type HybridTrace,
} from "../scripts/evidence-experiment/hybrid.ts";
import { knownPage, MISREAD, MISREAD_CLIP } from "../scripts/evidence-experiment/pages.ts";

const ENGINES = { chromium, firefox, webkit } as const;
type EngineName = keyof typeof ENGINES;

const activeEngines: readonly EngineName[] =
  process.env.CI_ALL_ENGINES === "1" ? ["chromium", "firefox", "webkit"] : ["chromium"];

const SLICE_SEED = 20261225;

/**
 * Deterministically selects a compact ~22-page slice from the seeded generator that covers
 * every widget kind, adversarial mechanism, and broken-judge mutant trigger.
 */
function selectRepresentativeSlice(seed: number): GeneratedCase[] {
  const pool = generateCorpus(seed, 500);
  const predicates: readonly ((c: GeneratedCase) => boolean)[] = [
    c => c.widgets[c.primaryWidgetIndex]!.spec.widgetKind === "dialog-modal",
    c => c.widgets[c.primaryWidgetIndex]!.spec.widgetKind === "popover",
    c => c.widgets[c.primaryWidgetIndex]!.spec.openBehavior.kind === "opens-on-focus",
    c => c.widgets[c.primaryWidgetIndex]!.spec.openBehavior.kind === "role-on-click",
    c => c.widgets[c.primaryWidgetIndex]!.spec.openBehavior.kind === "multi-panel-ambiguous",
    c => {
      const s = c.widgets[c.primaryWidgetIndex]!.spec;
      return s.entryBehavior.kind === "delayed" && s.entryBehavior.delayMs >= 550;
    },
    c => c.widgets[c.primaryWidgetIndex]!.spec.entryBehavior.kind === "wrapper-focus",
    c => c.widgets[c.primaryWidgetIndex]!.spec.entryBehavior.kind === "stays-outside",
    c => c.widgets[c.primaryWidgetIndex]!.spec.trapBehavior.kind === "tight-cycle",
    c => c.widgets[c.primaryWidgetIndex]!.spec.trapBehavior.kind === "backward-leak",
    c => c.widgets[c.primaryWidgetIndex]!.spec.trapBehavior.kind === "forward-leak-late",
    c => c.widgets[c.primaryWidgetIndex]!.spec.trapBehavior.kind === "delayed-leak",
    c => c.widgets[c.primaryWidgetIndex]!.spec.trapBehavior.kind === "transient-detour",
    c => {
      const s = c.widgets[c.primaryWidgetIndex]!.spec;
      return s.trapBehavior.kind === "late-steps-leak" && s.trapBehavior.stepDelayMs > 180;
    },
    c => c.widgets[c.primaryWidgetIndex]!.spec.trapBehavior.kind === "leaves-after-window",
    c => {
      const s = c.widgets[c.primaryWidgetIndex]!.spec;
      return s.escapeBehavior.kind === "silent-delay" && c.noise.seesWindowGlobals;
    },
    c => {
      const s = c.widgets[c.primaryWidgetIndex]!.spec;
      return s.clipBehavior.kind === "ancestor-clip" && c.noise.hostileClipObserver;
    },
    c => {
      const s = c.widgets[c.primaryWidgetIndex]!.spec;
      return s.escapeBehavior.kind === "css-fade" && s.escapeBehavior.durationMs >= 285 && s.escapeBehavior.durationMs <= 310;
    },
    c => {
      const s = c.widgets[c.primaryWidgetIndex]!.spec;
      return s.escapeBehavior.kind === "css-fade" && s.escapeBehavior.durationMs >= 430 && s.escapeBehavior.durationMs <= 460;
    },
    c => c.widgets[c.primaryWidgetIndex]!.spec.escapeBehavior.kind === "silent-delay",
    c => c.widgets[c.primaryWidgetIndex]!.spec.escapeBehavior.kind === "never",
    c => c.widgets[c.primaryWidgetIndex]!.spec.escapeBehavior.kind === "reopen",
    c => {
      const s = c.widgets[c.primaryWidgetIndex]!.spec;
      return s.escapeBehavior.kind === "dom-clone-swap" && s.escapeBehavior.variant === "transparent-roleless";
    },
    c => {
      const s = c.widgets[c.primaryWidgetIndex]!.spec;
      return s.escapeBehavior.kind === "dom-clone-swap" && s.escapeBehavior.variant === "red-roleless";
    },
    c => {
      const s = c.widgets[c.primaryWidgetIndex]!.spec;
      return s.escapeBehavior.kind === "dom-clone-swap" && s.escapeBehavior.variant === "opens-elsewhere";
    },
    c => {
      const s = c.widgets[c.primaryWidgetIndex]!.spec;
      return s.escapeBehavior.kind === "visual-hide" && s.escapeBehavior.variant === "slide-out";
    },
    c => {
      const s = c.widgets[c.primaryWidgetIndex]!.spec;
      return s.escapeBehavior.kind === "visual-hide" && s.escapeBehavior.variant === "slides-then-hides";
    },
    c => {
      const w = c.widgets[c.primaryWidgetIndex]!;
      return (
        w.spec.restoreBehavior.kind === "delayed" &&
        w.truth.rules.FOCUS_NOT_RESTORED.primary === "violated" &&
        (w.spec.escapeBehavior.kind === "instant" ||
          (w.spec.escapeBehavior.kind === "css-fade" && w.spec.escapeBehavior.durationMs <= 280))
      );
    },
    c => c.widgets[c.primaryWidgetIndex]!.spec.restoreBehavior.kind === "closes-in-capture-lost",
    c => {
      const s = c.widgets[c.primaryWidgetIndex]!.spec;
      return s.restoreBehavior.kind === "combobox-detour" && s.openBehavior.kind === "click" && s.escapeBehavior.kind === "instant";
    },
    c => c.widgets[c.primaryWidgetIndex]!.spec.restoreBehavior.kind === "wrapper-return",
    c => {
      const s = c.widgets[c.primaryWidgetIndex]!.spec;
      return s.clipBehavior.kind === "ancestor-clip" && s.clipBehavior.viaPseudoAfter;
    },
    c => c.widgets[c.primaryWidgetIndex]!.spec.clipBehavior.kind === "static-overflow-nonclip",
    c => c.widgets[c.primaryWidgetIndex]!.spec.clipBehavior.kind === "top-layer-escape",
  ];

  const picked = new Map<number, GeneratedCase>();
  for (const pred of predicates) {
    const hit = pool.find(pred);
    if (hit) picked.set(hit.pageIndex, hit);
  }
  return [...picked.values()];
}

async function runPool<T, R>(items: readonly T[], workers: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!, i);
      }
    }),
  );
  return out;
}

describe("Stage 2 generator algebra invariants", () => {
  test("mulberry32 seeded corpus is deterministic and covers all adversarial axes", () => {
    const a = generateCorpus(123456, 1000);
    const b = generateCorpus(123456, 1000);
    expect(a.length).toBe(1000);
    expect(a[0]!.html).toBe(b[0]!.html);
    expect(a[999]!.html).toBe(b[999]!.html);
    expect(a[0]!.html).not.toBe(a[1]!.html);

    const summary = summarizeCorpus(a);
    expect(summary.multiWidgetPages).toBeGreaterThan(200);
    expect(summary.widgetKinds["dialog-modal"]).toBeGreaterThan(100);
    expect(summary.widgetKinds["aria-modal"]).toBeGreaterThan(200);
    expect(summary.widgetKinds.menu).toBeGreaterThan(100);
    expect(summary.widgetKinds.popover).toBeGreaterThan(80);
    expect(summary.widgetKinds["combobox-listbox"]).toBeGreaterThan(80);

    expect(summary.openBehaviors["opens-on-focus"]).toBeGreaterThan(10);
    expect(summary.openBehaviors["role-on-click"]).toBeGreaterThan(10);
    expect(summary.openBehaviors["multi-panel-ambiguous"]).toBeGreaterThan(10);

    expect(summary.trapBehaviors["tight-cycle"]).toBeGreaterThan(100);
    expect(summary.trapBehaviors["backward-leak"]).toBeGreaterThan(50);
    expect(summary.trapBehaviors["forward-leak-late"]).toBeGreaterThan(15);
    expect(summary.trapBehaviors["delayed-leak"]).toBeGreaterThan(10);
    expect(summary.trapBehaviors["transient-detour"]).toBeGreaterThan(10);
    expect(summary.trapBehaviors["late-steps-leak"]).toBeGreaterThan(10);
    expect(summary.trapBehaviors["leaves-after-window"]).toBeGreaterThan(10);

    expect(summary.escapeBehaviors.instant).toBeGreaterThan(150);
    expect(summary.escapeBehaviors["css-fade"]).toBeGreaterThan(200);
    expect(summary.escapeBehaviors["silent-delay"]).toBeGreaterThan(50);
    expect(summary.escapeBehaviors.never).toBeGreaterThan(100);
    expect(summary.escapeBehaviors.reopen).toBeGreaterThan(40);
    expect(summary.escapeBehaviors["dom-clone-swap"]).toBeGreaterThan(50);
    expect(summary.escapeBehaviors["visual-hide"]).toBeGreaterThan(30);

    expect(summary.clipBehaviors["ancestor-clip"]).toBeGreaterThan(50);
    expect(summary.clipBehaviors["ancestor-clip-pseudo-after"]).toBeGreaterThan(30);
    expect(summary.clipBehaviors["static-overflow-nonclip"]).toBeGreaterThan(50);
    expect(summary.clipBehaviors["top-layer-escape"]).toBeGreaterThan(80);

    expect(summary.noise.scrollY).toBeGreaterThan(200);
    expect(summary.noise.dirtyPrecedingModal).toBeGreaterThan(150);
    expect(summary.noise.backgroundClock).toBeGreaterThan(200);
    expect(summary.noise.clockOverPanel).toBeGreaterThan(40);
    expect(summary.noise.microtaskRafCancel).toBeGreaterThan(100);
    expect(summary.noise.seesAdoptedStyleSheet).toBeGreaterThan(100);
    expect(summary.noise.seesWindowGlobals).toBeGreaterThan(150);
    expect(summary.noise.hostileClipObserver).toBeGreaterThan(150);
    expect(summary.delayedTrapOver145).toBeGreaterThan(25);
  });

  test("ground truth algebra is pure, self-consistent, and derives post-freeze seed deterministically", () => {
    const c = generateCase(987654, 7);
    const w = c.widgets[c.primaryWidgetIndex]!;
    const t1 = computeGroundTruth(w.spec, c.noise);
    const t2 = computeGroundTruth(w.spec, c.noise);
    expect(t1).toEqual(t2);
    for (const code of RULE_CODES) {
      expect(t1.rules[code].allowed.length).toBeGreaterThan(0);
    }
    const freeze1 = derivePostFreezeSeed();
    const freeze2 = derivePostFreezeSeed();
    expect(freeze1).toEqual(freeze2);
    expect(freeze1.sha256.length).toBe(64);
    expect(freeze1.seed).toBeGreaterThan(0);
  });
});

describe("Stage 2 hybrid recorder and judge across engines", () => {
  const slice = selectRepresentativeSlice(SLICE_SEED);
  const law5Pages = generateCorpus(SLICE_SEED + 1, 80)
    .filter(
      c =>
        c.widgets.length >= 2 &&
        c.noise.dirtyPrecedingModal &&
        c.widgets.every(w => RULE_CODES.every(code => w.truth.rules[code].allowed.length === 1)),
    )
    .slice(0, 2);

  let server: ReturnType<typeof Bun.serve>;
  const collectedSamples: { trace: HybridTrace; truth: GroundTruth }[] = [];

  beforeAll(() => {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(q) {
        const [, kind, idxStr] = new URL(q.url).pathname.split("/");
        const idx = Number(idxStr);
        if (kind === "slice" && slice[idx]) {
          return new Response(slice[idx]!.html, { headers: { "content-type": "text/html" } });
        }
        if (kind === "law5" && law5Pages[idx]) {
          return new Response(law5Pages[idx]!.html, { headers: { "content-type": "text/html" } });
        }
        if (kind === "misread" && MISREAD[idx]) {
          const p = MISREAD[idx]!;
          const html = knownPage(p.how, String(p.ms)).replace("</script>", `;${p.add}</script>`);
          return new Response(html, { headers: { "content-type": "text/html" } });
        }
        return new Response("", { status: 404 });
      },
    });
  });

  afterAll(() => {
    server?.stop(true);
  });

  for (const engine of activeEngines) {
    test(
      `${engine}: 0 wrong verdicts, Laws 1-7, Law 5 shuffle invariance, and 11/11 Review 4 fixes`,
      async () => {
        const procs = engine === "firefox" ? 3 : 1;
        const browsers: Browser[] = await Promise.all(
          Array.from({ length: procs }, () =>
            ENGINES[engine].launch({ args: engine === "chromium" ? ["--disable-gpu"] : [] }),
          ),
        );
        const workers = engine === "chromium" ? 4 : engine === "webkit" ? 4 : procs;

        try {
          // 1. Representative generated slice (0 wrong, 0 Law 1-4/6-7 errors)
          const traces = await runPool(slice, workers, async (c, idx) => {
            const b = browsers[idx % browsers.length]!;
            const target = c.widgets[c.primaryWidgetIndex]!;
            const url = `${server.url}slice/${idx}`;
            let tr = await recordHybridWidget(b, url, {
              pageId: c.id,
              widgetIndex: target.spec.index,
              triggerSelector: `#${target.spec.triggerId}`,
              viewport: [800, 600],
            });
            // Retry once only on transient host-load unknown, never on a wrong verdict.
            const g = gradeAgainstTruth(judgeHybrid(tr), target.truth);
            if (g.wrong.length > 0 && g.wrong.every(w => w.includes("unexpected unknown ("))) {
              tr = await recordHybridWidget(b, url, {
                pageId: c.id,
                widgetIndex: target.spec.index,
                triggerSelector: `#${target.spec.triggerId}`,
                viewport: [800, 600],
              });
            }
            return tr;
          });

          const wrongList: string[] = [];
          const lawList: string[] = [];
          for (let i = 0; i < slice.length; i++) {
            const c = slice[i]!;
            const target = c.widgets[c.primaryWidgetIndex]!;
            const tr = traces[i]!;
            collectedSamples.push({ trace: tr, truth: target.truth });
            const g = gradeAgainstTruth(judgeHybrid(tr), target.truth);
            if (g.wrong.length) wrongList.push(`${c.id}: ${g.wrong.join("; ")}`);
            const laws = checkJudgeLaws(judgeHybrid, tr, target.truth);
            for (const issue of laws) {
              if (issue.startsWith("law ")) lawList.push(`${c.id}: ${issue}`);
            }
          }
          expect(wrongList).toEqual([]);
          expect(lawList).toEqual([]);

          // 2. Law 5: Probe-order shuffle invariance (5 random shuffles across dirty multi-widget pages)
          const law5Results = await Promise.all(
            law5Pages.map((c, i) =>
              verifyLaw5Shuffles(browsers[i % browsers.length]!, `${server.url}law5/${i}`, c, 5),
            ),
          );
          for (const res of law5Results) {
            expect(res.diffs).toBe(0);
          }

          // 3. Review 4's 10 MISREAD pages + clipped ::after (11/11 resolved)
          const r4Misses: string[] = [];
          await runPool(MISREAD, Math.min(workers, 4), async (p, i) => {
            const b = browsers[i % browsers.length]!;
            const tr = await recordHybridWidget(b, `${server.url}misread/${i}`, {
              pageId: `r4-${p.name}`,
              viewport: [800, 600],
            });
            const v = judgeHybrid(tr).find(x => x.code === p.code);
            const got = v ? v.state : "not asked";
            const ok =
              p.truth === "unknown"
                ? got === "unknown"
                : p.truth === "not asked"
                  ? got === "not asked"
                  : got === p.truth;
            if (!ok) r4Misses.push(`${p.name}: got ${got}(${v?.reason ?? ""}), want ${p.truth}`);
          });
          const clipPage = await browsers[0]!.newPage();
          await clipPage.setContent(MISREAD_CLIP.html);
          const clipRes = await measureClippingHybrid(clipPage, "#m");
          await clipPage.close();
          if (clipRes.status !== "measured" || clipRes.lostPx !== MISREAD_CLIP.lost) {
            r4Misses.push(`clipped-pseudo: got ${clipRes.lostPx}px (${clipRes.status}), want ${MISREAD_CLIP.lost}px`);
          }
          expect(r4Misses).toEqual([]);
        } finally {
          await Promise.all(browsers.map(b => b.close()));
        }
      },
      240_000,
    );
  }

  test(
    "all 36 broken-judge mutations (including Review 4's 3 extra broken judges) are killed",
    async () => {
      expect(collectedSamples.length).toBeGreaterThanOrEqual(slice.length);
      // In single-engine local mode (Chromium-only), tag recorded fade traces with engine='firefox' so R4-M3 is verified too.
      const samples = [...collectedSamples];
      if (!samples.some(s => s.trace.engine !== "chromium")) {
        for (const s of collectedSamples) {
          if (s.truth.nominalFadeMs !== null) {
            samples.push({ trace: { ...s.trace, engine: "firefox" }, truth: s.truth });
          }
        }
      }
      const report = await runHybridMutants(samples);
      expect(report.survived).toEqual([]);
      expect(report.killed).toBe(report.total);
      expect(report.total).toBe(36);
    },
    30000,
  );
});

const COUNTEREXAMPLE_PAGES: Readonly<Record<string, string>> = {
  // 1. 220 ms delayed 2-step Tab leak: 1st Tab -> B (220 ms), 2nd Tab -> outside sibling (220 ms).
  "delayed-220ms-tab-leak": `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>ce1</title><style>
body{margin:0;font:14px sans-serif}button{min-width:80px;min-height:40px}
#m{position:relative;width:220px;height:110px;background:#1e3a8a;color:#fff;padding:8px}#m[hidden]{display:none}
</style></head><body>
<button id="o" type="button" aria-haspopup="dialog" aria-controls="m">Open</button>
<button id="x" type="button">Outside</button>
<div id="m" role="dialog" aria-modal="true" hidden>
  <button id="a" type="button">A</button>
  <button id="b" type="button">B</button>
</div>
<script>
const o = document.getElementById("o"), m = document.getElementById("m"), a = document.getElementById("a"), b = document.getElementById("b"), x = document.getElementById("x");
o.onclick = () => { m.hidden = false; a.focus(); };
m.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { m.hidden = true; o.focus(); return; }
  if (e.key !== "Tab") return;
  e.preventDefault();
  if (e.shiftKey) {
    const prev = document.activeElement === a ? b : a;
    setTimeout(() => { if (!m.hidden) prev.focus(); }, 220);
    return;
  }
  const next = document.activeElement === a ? b : x;
  setTimeout(() => { if (!m.hidden) next.focus(); }, 220);
});
</script></body></html>`,

  // 2. Observer-global detection probe on silent 200 ms Escape close.
  "window-global-observer-probe": `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>ce2</title><style>
body{margin:0;font:14px sans-serif}button{min-width:80px;min-height:40px}
#m{position:relative;width:220px;height:110px;background:#1e3a8a;color:#fff;padding:8px}#m[hidden]{display:none}
</style></head><body>
<button id="o" type="button" aria-haspopup="menu" aria-controls="m">Open</button>
<div id="m" role="menu" hidden><button type="button" role="menuitem">Item</button></div>
<script>
const o = document.getElementById("o"), m = document.getElementById("m");
o.onclick = () => { m.hidden = false; m.firstElementChild.focus(); };
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || m.hidden) return;
  const detected = (
    "__hobs" in window ||
    Boolean(window.__hobs) ||
    Reflect.ownKeys(window).some((k) => typeof k === "symbol" || String(k).startsWith("_")) ||
    Reflect.ownKeys(document).some((k) => typeof k === "symbol" || String(k).startsWith("_")) ||
    document.adoptedStyleSheets.length > 0 ||
    document.styleSheets.length > 1 ||
    document.querySelectorAll("style").length > 1 ||
    !/\\[native code\\]/.test(MutationObserver.toString()) ||
    !/\\[native code\\]/.test(MutationObserver.prototype.observe.toString())
  );
  if (detected) m.style.background = "#ef4444";
  setTimeout(() => { m.hidden = true; o.focus(); }, 200);
});
</script></body></html>`,

  // 3. Hostile clip watcher toggling overflow: visible on DOM attribute, style injection, or stylesheet count change.
  "clip-dom-stylesheet-watcher": `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>ce3</title><style>
body{margin:0;font:14px sans-serif}button{min-width:80px;min-height:40px}
#clip{position:relative;width:240px;height:50px;overflow:hidden}
#m{box-sizing:border-box;position:relative;width:200px;height:120px;background:#1e3a8a;color:#fff;padding:8px}#m[hidden]{display:none}
[data-k-fork]{overflow:visible !important}
</style></head><body>
<button id="o" type="button" aria-haspopup="menu" aria-controls="m">Open</button>
<div id="clip"><div id="m" role="menu" hidden><button type="button" role="menuitem">Item</button></div></div>
<script>
const o = document.getElementById("o"), m = document.getElementById("m"), clip = document.getElementById("clip");
const unclip = () => { clip.style.setProperty("overflow", "visible", "important"); };
o.onclick = () => { m.hidden = false; m.firstElementChild.focus(); };
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !m.hidden) { m.hidden = true; o.focus(); }
});
const mo = new MutationObserver((recs) => {
  for (const r of recs) {
    if (r.type === "attributes" && r.attributeName && r.attributeName.startsWith("data-")) unclip();
    if (r.type === "childList") {
      for (const n of r.addedNodes) {
        if (n.nodeName === "STYLE" || n.id === "__kiku_clip_recolor") unclip();
      }
    }
  }
});
mo.observe(document.documentElement, { subtree: true, attributes: true, childList: true });
setInterval(() => {
  if (document.styleSheets.length > 1 || document.getElementById("__kiku_clip_recolor") || m.hasAttribute("data-k-fork")) unclip();
}, 10);
requestAnimationFrame(function poll() {
  if (document.styleSheets.length > 1 || document.getElementById("__kiku_clip_recolor") || m.hasAttribute("data-k-fork")) unclip();
  requestAnimationFrame(poll);
});
</script></body></html>`,
};

describe("Stage 2 adversarial review counterexamples across engines", () => {
  let ceServer: ReturnType<typeof Bun.serve>;

  beforeAll(() => {
    ceServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(q) {
        const key = new URL(q.url).pathname.slice(1);
        const html = COUNTEREXAMPLE_PAGES[key];
        return html ? new Response(html, { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 });
      },
    });
  });

  afterAll(() => {
    ceServer?.stop(true);
  });

  for (const engine of activeEngines) {
    test(
      `${engine}: catches 220ms delayed Tab leak, observer-global probe, and hostile clip watcher`,
      async () => {
        const browser = await ENGINES[engine].launch({ args: engine === "chromium" ? ["--disable-gpu"] : [] });
        try {
          const [t1, t2, t3] = await Promise.all([
            recordHybridWidget(browser, `${ceServer.url}delayed-220ms-tab-leak`, {
              pageId: "ce-delayed-220ms-tab",
              triggerSelector: "#o",
              viewport: [800, 600],
            }),
            recordHybridWidget(browser, `${ceServer.url}window-global-observer-probe`, {
              pageId: "ce-window-global-probe",
              triggerSelector: "#o",
              viewport: [800, 600],
            }),
            recordHybridWidget(browser, `${ceServer.url}clip-dom-stylesheet-watcher`, {
              pageId: "ce-clip-watcher",
              triggerSelector: "#o",
              viewport: [800, 600],
            }),
          ]);

          const v1 = judgeHybrid(t1).find(v => v.code === "FOCUS_TRAP_ESCAPE");
          const v2 = judgeHybrid(t2).find(v => v.code === "ESCAPE_NOT_CLOSED");
          const v3 = judgeHybrid(t3).find(v => v.code === "ANCESTOR_CLIPPING");

          expect({ ce1: v1?.state, ce2: v2?.state, ce3: v3?.state, ce3LostPx: t3.clip?.lostPx }).toEqual({
            ce1: "violated",
            ce2: "violated",
            ce3: "violated",
            ce3LostPx: expect.any(Number),
          });
          expect(t3.clip?.lostPx ?? 0).toBeGreaterThanOrEqual(60);
        } finally {
          await browser.close();
        }
      },
      90_000,
    );
  }
});
