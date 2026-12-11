import { join } from "node:path";
import { parseContractBoundary } from "../src/contract.ts";
import { handleMcpRequest } from "../src/mcp.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import type { MultiRouteVerifyReport, ViolationCode } from "../src/types.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");

// Standard ~765 vision tokens per tiled viewport PNG (kept separate from UTF-8 ariaSnapshot text tokens).
const ESTIMATED_VISION_TOKENS_PER_SCREENSHOT = 765;

export interface SeededMoatDefect {
  readonly id: string;
  readonly route: string;
  readonly code: ViolationCode;
  readonly category: "initial-dom" | "visual-physics" | "dynamic-state" | "theme-state" | "scroll-state" | "form-state";
  readonly selectorSubstring?: string;
  readonly requiresInteractionOrVisualPhysics: boolean;
}

export const SEEDED_MOAT_DEFECTS: readonly SeededMoatDefect[] = [
  {
    id: "initial-srgb-contrast",
    route: "/",
    code: "COMPUTED_CONTRAST_FAIL",
    category: "initial-dom",
    selectorSubstring: "static-faint-copy",
    requiresInteractionOrVisualPhysics: false,
  },
  {
    id: "gradient-pixel-contrast",
    route: "/",
    code: "COMPUTED_CONTRAST_FAIL",
    category: "visual-physics",
    selectorSubstring: "hero-grad-sub",
    requiresInteractionOrVisualPhysics: true,
  },
  {
    id: "modal-escape-broken",
    route: "/",
    code: "ESCAPE_NOT_CLOSED",
    category: "dynamic-state",
    selectorSubstring: "billing-modal",
    requiresInteractionOrVisualPhysics: true,
  },
  {
    id: "modal-focus-trap-broken",
    route: "/",
    code: "FOCUS_TRAP_ESCAPE",
    category: "dynamic-state",
    selectorSubstring: "billing-modal",
    requiresInteractionOrVisualPhysics: true,
  },
  {
    id: "modal-dark-theme-contrast",
    route: "/",
    code: "COMPUTED_CONTRAST_FAIL",
    category: "theme-state",
    selectorSubstring: "billing-dark-note",
    requiresInteractionOrVisualPhysics: true,
  },
  {
    id: "popover-ancestor-clipping",
    route: "/",
    code: "ANCESTOR_CLIPPING",
    category: "dynamic-state",
    selectorSubstring: "filter-pop",
    requiresInteractionOrVisualPhysics: true,
  },
  {
    id: "nested-escape-cascade",
    route: "/settings",
    code: "NESTED_ESCAPE_CLOSED_PARENT",
    category: "dynamic-state",
    requiresInteractionOrVisualPhysics: true,
  },
  {
    id: "mouse-only-switch",
    route: "/settings",
    code: "KEYBOARD_NAV_BROKEN",
    category: "dynamic-state",
    selectorSubstring: "renew-switch",
    requiresInteractionOrVisualPhysics: true,
  },
  {
    id: "sticky-header-focus-obscured",
    route: "/settings",
    code: "FOCUS_OBSCURED",
    category: "scroll-state",
    requiresInteractionOrVisualPhysics: true,
  },
  {
    id: "empty-submit-form-contrast",
    route: "/settings",
    code: "COMPUTED_CONTRAST_FAIL",
    category: "form-state",
    selectorSubstring: "email-err",
    requiresInteractionOrVisualPhysics: true,
  },
] as const;

const SHARED_CSS = `
  :root {
    --bg: #ffffff;
    --card: #f8fafc;
    --ink: #0f172a;
    --muted: #334155;
    --border: #475569;
    --ring: #1d4ed8;
  }
  [data-theme="dark"], .dark {
    --bg: #09090b;
    --card: #18181b;
    --ink: #f8fafc;
    --muted: #cbd5e1;
    --border: #94a3b8;
    --ring: #93c5fd;
  }
  *, *::before, *::after { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 0 16px 64px;
    font-family: system-ui, -apple-system, sans-serif;
    font-size: 16px;
    line-height: 1.5;
    background: var(--bg);
    color: var(--ink);
  }
  nav { display: flex; gap: 12px; padding: 12px 0; align-items: center; }
  nav a {
    display: inline-flex;
    align-items: center;
    min-width: 44px;
    min-height: 44px;
    padding: 10px 14px;
    color: var(--ink);
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 6px;
    text-decoration: none;
  }
  main { max-width: 880px; margin: 0 auto; display: flex; flex-direction: column; gap: 18px; }
  h1 { margin: 0; font-size: 28px; line-height: 1.25; }
  h2 { margin: 0; font-size: 20px; line-height: 1.3; }
  p { margin: 0; max-width: 60ch; color: var(--muted); }
  button, input, [role="switch"] {
    min-width: 44px;
    min-height: 44px;
    padding: 10px 16px;
    font-size: 15px;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--card);
    color: var(--ink);
    cursor: pointer;
  }
  button:focus-visible, input:focus-visible, a:focus-visible, [role="switch"]:focus-visible {
    outline: 3px solid var(--ring);
    outline-offset: 2px;
  }
  .row { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
  .ledger-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: 8px; background: var(--card); }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); font-size: 14px; color: var(--ink); }
  [hidden] { display: none !important; }
`;

function buildOverviewHtml(broken: boolean, settingsHref: string): string {
  const staticHint = broken
    ? `<p id="static-faint-copy" style="color:#9ca3af;background:#ffffff;">Invoice syncing runs every 15 minutes.</p>`
    : `<p id="static-faint-copy">Invoice syncing runs every 15 minutes.</p>`;

  const heroCss = broken
    ? `background: linear-gradient(90deg, #ffffff 0%, #f1f5f9 100%); color: #0f172a;`
    : `background: linear-gradient(90deg, #0f172a 0%, #1e3a8a 100%); color: #ffffff;`;
  const heroSubCss = broken ? `color: #94a3b8;` : `color: #e2e8f0;`;

  const billingPanelStyle =
    `position:fixed;top:72px;left:16px;right:16px;max-width:420px;margin:0 auto;padding:20px;background:var(--card);color:var(--ink);border:1px solid var(--border);border-radius:10px;z-index:50;display:flex;flex-direction:column;gap:12px;`;

  const billingNoteHtml = broken
    ? `<p id="billing-dark-note" style="color:#334155;background:transparent;">Prorated charges apply immediately after seat updates.</p>`
    : `<p id="billing-dark-note">Prorated charges apply immediately after seat updates.</p>`;

  const filterWrapCss = broken
    ? `position:relative;overflow:hidden;height:48px;background:var(--card);border:1px solid var(--border);padding:2px 8px;border-radius:8px;`
    : `position:relative;overflow:visible;min-height:48px;background:var(--card);border:1px solid var(--border);padding:2px 8px;border-radius:8px;`;

  const filterPopCss = broken
    ? `position:absolute;top:40px;left:8px;width:220px;padding:12px;background:var(--card);color:var(--ink);border:1px solid var(--border);border-radius:8px;z-index:40;`
    : `position:fixed;top:160px;left:24px;width:220px;padding:12px;background:var(--card);color:var(--ink);border:1px solid var(--border);border-radius:8px;z-index:40;`;

  const ledgerRows = Array.from({ length: 18 }, (_, i) => {
    const id = 1001 + i;
    const region = i % 3 === 0 ? "us-east" : i % 3 === 1 ? "eu-west" : "ap-northeast";
    const seats = 8 + (i % 5) * 4;
    const amount = `$${seats * 20}`;
    return `<tr><td>INV-${id}</td><td>${region}</td><td>${seats}</td><td>Paid</td><td>${amount}</td></tr>`;
  }).join("\n        ");

  const modalBehaviorScript = broken
    ? `
      // Broken: moves focus in cleanly, but forgets Tab trap AND ignores Escape!
      openBilling.addEventListener("click", () => {
        billingModal.hidden = false;
        openBilling.setAttribute("aria-expanded", "true");
        billingCancel.focus();
      });
      billingCancel.addEventListener("click", () => {
        billingModal.hidden = true;
        openBilling.setAttribute("aria-expanded", "false");
        openBilling.focus();
      });`
    : `
      const closeBilling = () => {
        billingModal.hidden = true;
        openBilling.setAttribute("aria-expanded", "false");
        openBilling.focus();
      };
      openBilling.addEventListener("click", () => {
        billingModal.hidden = false;
        openBilling.setAttribute("aria-expanded", "true");
        billingCancel.focus();
      });
      billingCancel.addEventListener("click", closeBilling);
      billingSave.addEventListener("click", closeBilling);
      billingModal.addEventListener("keydown", (e) => {
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeBilling(); return; }
        if (e.key === "Tab") {
          if (e.shiftKey && document.activeElement === billingCancel) { e.preventDefault(); billingSave.focus(); }
          else if (!e.shiftKey && document.activeElement === billingSave) { e.preventDefault(); billingCancel.focus(); }
        }
      });`;

  return `<!doctype html><html lang="en" data-theme="light"><head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Workspace Overview</title>
  <style>${SHARED_CSS}
    .hero-banner { padding: 24px 20px; border-radius: 10px; ${heroCss} }
    #hero-grad-sub { margin-top: 8px; ${heroSubCss} }
    .filter-wrap { ${filterWrapCss} }
    #filter-pop { ${filterPopCss} }
  </style>
</head><body>
  <main>
    <nav aria-label="Workspace"><a href="${settingsHref}">Settings</a></nav>
    <section class="hero-banner">
      <h1>Billing Overview</h1>
      <p id="hero-grad-sub">Compare plan usage across production regions.</p>
    </section>
    ${staticHint}
    <div class="row">
      <button id="billing-modal-btn" type="button" aria-haspopup="dialog" aria-controls="billing-modal" aria-expanded="false">Manage Plan</button>
    </div>
    <div class="filter-wrap">
      <button id="filter-btn" type="button" aria-haspopup="true" aria-controls="filter-pop" aria-expanded="false">Filter Status</button>
      <div id="filter-pop" role="region" aria-label="Status Filter" hidden>
        <button id="filter-apply" type="button">Apply Filter</button>
      </div>
    </div>
    <section aria-label="Recent Invoices">
      <h2>Recent Invoices</h2>
      <div class="ledger-wrap">
        <table>
          <thead><tr><th>Invoice</th><th>Region</th><th>Seats</th><th>Status</th><th>Amount</th></tr></thead>
          <tbody>
            ${ledgerRows}
          </tbody>
        </table>
      </div>
    </section>
  </main>
  <div id="billing-modal" role="dialog" aria-modal="true" aria-labelledby="billing-title" style="${billingPanelStyle}" hidden>
    <h2 id="billing-title" style="color:var(--ink);">Update Plan Seats</h2>
    ${billingNoteHtml}
    <div class="row">
      <button id="billing-cancel" type="button">Cancel</button>
      <button id="billing-save" type="button">Save Changes</button>
    </div>
  </div>
  <script>
    const openBilling = document.getElementById("billing-modal-btn");
    const billingModal = document.getElementById("billing-modal");
    const billingCancel = document.getElementById("billing-cancel");
    const billingSave = document.getElementById("billing-save");
    ${modalBehaviorScript}
    const filterBtn = document.getElementById("filter-btn");
    const filterPop = document.getElementById("filter-pop");
    const closeFilter = () => {
      filterPop.hidden = true;
      filterBtn.setAttribute("aria-expanded", "false");
      filterBtn.focus();
    };
    filterBtn.addEventListener("click", () => {
      if (filterPop.hidden) {
        filterPop.hidden = false;
        filterBtn.setAttribute("aria-expanded", "true");
        document.getElementById("filter-apply").focus();
      } else {
        closeFilter();
      }
    });
    document.getElementById("filter-apply").addEventListener("click", closeFilter);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !filterPop.hidden) {
        e.preventDefault();
        closeFilter();
      }
    });
  </script>
</body></html>`;
}

function buildSettingsHtml(broken: boolean, overviewHref: string): string {
  const scrollPaddingCss = broken
    ? `html { scroll-padding-top: 0 !important; scroll-padding-bottom: 0 !important; }`
    : `html { scroll-padding-top: 96px; scroll-padding-bottom: 32px; }`;
  const switchScript = broken
    ? `
      // Broken: mouse-only switch ignores Space key!
      const sw = document.getElementById("renew-switch");
      sw.addEventListener("click", () => {
        const next = sw.getAttribute("aria-checked") !== "true";
        sw.setAttribute("aria-checked", next ? "true" : "false");
        sw.textContent = next ? "Auto renew on" : "Auto renew off";
      });`
    : `
      const sw = document.getElementById("renew-switch");
      const toggleSw = () => {
        const next = sw.getAttribute("aria-checked") !== "true";
        sw.setAttribute("aria-checked", next ? "true" : "false");
        sw.textContent = next ? "Auto renew on" : "Auto renew off";
      };
      sw.addEventListener("click", toggleSw);
      sw.addEventListener("keydown", (e) => {
        if (e.key === " " || e.key === "Enter") { e.preventDefault(); toggleSw(); }
      });`;

  const nestedEscapeScript = broken
    ? `
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && (!helpPop.hidden || !acctDlg.hidden)) {
          helpPop.hidden = true;
          helpBtn.setAttribute("aria-expanded", "false");
          acctDlg.hidden = true;
          acctBtn.setAttribute("aria-expanded", "false");
          acctBtn.focus();
        }
      });`
    : `
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          if (!helpPop.hidden) {
            e.preventDefault();
            e.stopPropagation();
            helpPop.hidden = true;
            helpBtn.setAttribute("aria-expanded", "false");
            helpBtn.focus();
            return;
          }
          if (!acctDlg.hidden) {
            e.preventDefault();
            acctDlg.hidden = true;
            acctBtn.setAttribute("aria-expanded", "false");
            acctBtn.focus();
          }
        }
      });`;

  const errorStyle = broken
    ? `style="color:#cbd5e1;background:#ffffff;padding:8px 10px;border-radius:6px;"`
    : `class="err-clean"`;

  const tokenRows = Array.from(
    { length: 12 },
    (_, i) =>
      `<div class="item-row"><button id="key-btn-${i + 1}" type="button">Rotate Key ${i + 1}</button></div>`
  ).join("\n      ");

  return `<!doctype html><html lang="en" data-theme="light"><head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Workspace Settings</title>
  <style>${SHARED_CSS}
    ${scrollPaddingCss}
    .sticky-hdr {
      position: sticky; top: 0; z-index: 30; height: 80px;
      padding: 0 16px; display: flex; align-items: center; justify-content: space-between;
      background: #0f172a; color: #f8fafc;
    }
    .sticky-hdr a { background: #1e293b; color: #f8fafc; border-color: #94a3b8; }
    .sticky-hdr a:focus-visible { outline-color: #93c5fd; }
    .err-clean { padding: 8px 10px; border-radius: 6px; background: #fef2f2; color: #991b1b; }
    .dark .err-clean, [data-theme="dark"] .err-clean { background: #450a0a; color: #fecaca; }
    .dlg-panel {
      position: fixed; top: 96px; left: 16px; right: 16px; max-width: 420px; margin: 0 auto;
      padding: 20px; background: var(--card); color: var(--ink); border: 1px solid var(--border);
      border-radius: 10px; z-index: 40; display: flex; flex-direction: column; gap: 12px;
    }
    .nested-pop {
      position: fixed; top: 196px; left: 24px; right: 24px; max-width: 320px; margin: 0 auto;
      padding: 14px; background: var(--card); color: var(--ink); border: 1px solid var(--border);
      border-radius: 8px; z-index: 60;
    }
    .item-row { height: 110px; display: flex; align-items: flex-start; padding-top: 8px; }
    form { max-width: 460px; padding: 16px; border: 1px solid var(--border); border-radius: 10px; display: flex; flex-direction: column; gap: 10px; }
  </style>
</head><body>
  <header class="sticky-hdr">
    <strong>Workspace Settings</strong>
    <nav aria-label="Breadcrumb"><a href="${overviewHref}">Overview</a></nav>
  </header>
  <main>
    <h1>Security &amp; Renewal</h1>
    <div class="row">
      <div id="renew-switch" role="switch" tabindex="0" aria-checked="false" aria-label="Auto renew">Auto renew off</div>
      <button id="acct-modal-btn" type="button" aria-haspopup="dialog" aria-controls="account-dialog" aria-expanded="false">Transfer Ownership</button>
    </div>
    ${tokenRows}
    <form id="email-form" action="/api/mutate" method="post" novalidate>
      <label for="billing-email">Billing email</label>
      <input id="billing-email" name="email" type="email" required aria-invalid="false" aria-errormessage="email-err" />
      <p id="email-err" role="alert" ${errorStyle} hidden>Enter a valid work email address.</p>
      <button id="email-submit" type="submit">Update Billing Email</button>
    </form>
  </main>
  <div id="account-dialog" role="dialog" aria-modal="true" aria-labelledby="acct-h" class="dlg-panel" hidden>
    <h2 id="acct-h">Confirm Ownership Transfer</h2>
    <div class="row">
      <button id="inner-help-btn" type="button" aria-haspopup="dialog" aria-controls="inner-help-pop" aria-expanded="false">Transfer Rules</button>
      <button id="acct-close" type="button">Cancel</button>
    </div>
  </div>
  <div id="inner-help-pop" role="dialog" aria-label="Transfer Rules" class="nested-pop" hidden>
    <p>Ownership transfers take effect immediately.</p>
    <div class="row" style="margin-top:8px;"><button id="inner-help-close" type="button">Got it</button></div>
  </div>
  <script>
    ${switchScript}
    const acctBtn = document.getElementById("acct-modal-btn");
    const acctDlg = document.getElementById("account-dialog");
    const acctClose = document.getElementById("acct-close");
    const helpBtn = document.getElementById("inner-help-btn");
    const helpPop = document.getElementById("inner-help-pop");
    const helpClose = document.getElementById("inner-help-close");
    acctBtn.addEventListener("click", () => {
      acctDlg.hidden = false;
      acctBtn.setAttribute("aria-expanded", "true");
      helpBtn.focus();
    });
    acctClose.addEventListener("click", () => {
      helpPop.hidden = true;
      helpBtn.setAttribute("aria-expanded", "false");
      acctDlg.hidden = true;
      acctBtn.setAttribute("aria-expanded", "false");
      acctBtn.focus();
    });
    helpBtn.addEventListener("click", () => {
      helpPop.hidden = false;
      helpBtn.setAttribute("aria-expanded", "true");
      helpClose.focus();
    });
    helpClose.addEventListener("click", () => {
      helpPop.hidden = true;
      helpBtn.setAttribute("aria-expanded", "false");
      helpBtn.focus();
    });
    acctDlg.addEventListener("keydown", (e) => {
      if (e.key === "Tab") {
        if (e.shiftKey && document.activeElement === helpBtn) { e.preventDefault(); acctClose.focus(); }
        else if (!e.shiftKey && document.activeElement === acctClose) { e.preventDefault(); helpBtn.focus(); }
      }
    });
    helpPop.addEventListener("keydown", (e) => {
      if (e.key === "Tab") { e.preventDefault(); helpClose.focus(); }
    });
    ${nestedEscapeScript}
    const form = document.getElementById("email-form");
    const inp = document.getElementById("billing-email");
    const err = document.getElementById("email-err");
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!inp.value.trim()) {
        inp.setAttribute("aria-invalid", "true");
        err.hidden = false;
      }
    });
  </script>
</body></html>`;
}

function defectMatchesReport(defect: SeededMoatDefect, report: MultiRouteVerifyReport): boolean {
  const entry = report.routes.find((r) => r.route === defect.route);
  if (!entry) return false;
  return entry.report.violations.some(
    (v) =>
      v.code === defect.code &&
      (defect.selectorSubstring === undefined || v.target.selector.includes(defect.selectorSubstring))
  );
}

/** Pipeline A: initial-DOM rendered check (single-color sRGB + tap size + overflow on initial `/` only, zero interactions, zero pixel rasterization). */
async function measureInitialDomLinter(engine: KikuOracleEngine, baseUrl: string) {
  const start = performance.now();
  const browser = await engine.ensureBrowser();
  const scanUrl = async (path: string) => {
    const detected: string[] = [];
    let toolCalls = 0;
    for (const [width, height] of [
      [1280, 800],
      [375, 812],
    ] as const) {
      const ctx = await browser.newContext({ viewport: { width, height } });
      const page = await ctx.newPage();
      try {
        await page.goto(`${baseUrl}${path}`, { waitUntil: "load" });
        toolCalls++;
        const findings = await page.evaluate(() => {
          const out: string[] = [];
          const relLum = (r: number, g: number, b: number) => {
            const lin = [r, g, b].map((c) => {
              const s = c / 255;
              return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
            });
            return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
          };
          const parseRgb = (str: string) => {
            const m = /rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\s*\)/.exec(str);
            return m ? { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) } : null;
          };
          for (const el of Array.from(document.querySelectorAll("p, h1, h2, button, a, label"))) {
            const cs = getComputedStyle(el);
            if (cs.display === "none" || cs.visibility === "hidden") continue;
            const rect = el.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) continue;
            // Initial-DOM linters cannot rasterize gradients or stacked translucent backgrounds.
            let bg: { r: number; g: number; b: number } | null = null;
            let cur: Element | null = el;
            let hasGradient = false;
            while (cur) {
              const curStyle = getComputedStyle(cur);
              if (curStyle.backgroundImage !== "none") {
                hasGradient = true;
                break;
              }
              const parsedBg = parseRgb(curStyle.backgroundColor);
              if (parsedBg && parsedBg.a === 1) {
                bg = parsedBg;
                break;
              }
              cur = cur.parentElement;
            }
            if (hasGradient || !bg) continue;
            const fg = parseRgb(cs.color);
            if (!fg || fg.a < 1) continue;
            const l1 = relLum(fg.r, fg.g, fg.b);
            const l2 = relLum(bg.r, bg.g, bg.b);
            const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
            const isLarge = parseFloat(cs.fontSize) >= 24 || (parseFloat(cs.fontSize) >= 18.66 && Number(cs.fontWeight) >= 700);
            if (ratio < (isLarge ? 3 : 4.5) && el.id) out.push(el.id);
          }
          return out;
        });
        detected.push(...findings);
      } finally {
        await ctx.close();
      }
    }
    return { ids: [...new Set(detected)], toolCalls };
  };

  const broken = await scanUrl("/");
  const clean = await scanUrl("/clean");
  const durationMs = Number((performance.now() - start).toFixed(2));
  const caughtDefects = SEEDED_MOAT_DEFECTS.filter(
    (d) => d.route === "/" && d.selectorSubstring && broken.ids.includes(d.selectorSubstring)
  );
  return {
    approach: "Initial-DOM Static Linter",
    toolCalls: broken.toolCalls,
    bugsDetected: caughtDefects.length,
    totalSeededBugs: SEEDED_MOAT_DEFECTS.length,
    recallPct: Number(((caughtDefects.length / SEEDED_MOAT_DEFECTS.length) * 100).toFixed(1)),
    missedDynamicAndVisualBugs: SEEDED_MOAT_DEFECTS.length - caughtDefects.length,
    falsePositives: clean.ids.length,
    caughtIds: caughtDefects.map((d) => d.id),
    durationMs,
  };
}

/** Pipeline B: Generic browser MCP loop (ariaSnapshot + PNG screenshots + manual interactive commands). */
async function measureRawBrowserSnapshotLoop(engine: KikuOracleEngine, baseUrl: string) {
  const start = performance.now();
  const browser = await engine.ensureBrowser();
  let toolCalls = 0;
  let totalAriaChars = 0;
  let totalAriaBytes = 0;
  let screenshotCount = 0;
  let screenshotBytes = 0;

  const ctxDesktop = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const ctxMobile = await browser.newContext({ viewport: { width: 375, height: 812 } });
  try {
    const page = await ctxDesktop.newPage();
    const capture = async () => {
      const snap = await page.locator("body").ariaSnapshot();
      toolCalls++;
      totalAriaChars += snap.length;
      totalAriaBytes += Buffer.byteLength(snap, "utf8");
      const png = await page.screenshot({ type: "png" });
      toolCalls++;
      screenshotCount++;
      screenshotBytes += png.byteLength;
    };
    const snapOnly = async () => {
      const snap = await page.locator("body").ariaSnapshot();
      toolCalls++;
      totalAriaChars += snap.length;
      totalAriaBytes += Buffer.byteLength(snap, "utf8");
    };

    // Route 1: /
    await page.goto(`${baseUrl}/`, { waitUntil: "load" });
    toolCalls++;
    await capture();

    await page.click("#billing-modal-btn");
    toolCalls++;
    await capture();
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    toolCalls++;
    const darkPng = await page.screenshot({ type: "png" });
    toolCalls++;
    screenshotCount++;
    screenshotBytes += darkPng.byteLength;
    await page.keyboard.press("Tab");
    toolCalls++;
    await page.keyboard.press("Escape");
    toolCalls++;
    await page.evaluate(() => {
      document.documentElement.setAttribute("data-theme", "light");
      const dlg = document.getElementById("billing-modal");
      if (dlg) dlg.hidden = true;
    });
    toolCalls++;

    await page.click("#filter-btn");
    toolCalls++;
    await capture();
    await page.keyboard.press("Escape");
    toolCalls++;

    // Route 2: /settings
    await page.goto(`${baseUrl}/settings`, { waitUntil: "load" });
    toolCalls++;
    await capture();

    await page.click("#acct-modal-btn");
    toolCalls++;
    await snapOnly();
    await page.click("#inner-help-btn");
    toolCalls++;
    await capture();
    await page.keyboard.press("Escape");
    toolCalls++;

    await page.focus("#renew-switch");
    toolCalls++;
    await page.keyboard.press("Space");
    toolCalls++;
    await snapOnly();

    await page.click("#email-submit");
    toolCalls++;
    await capture();

    await page.focus("#key-btn-12");
    toolCalls++;
    await page.keyboard.press("Shift+Tab");
    toolCalls++;
    await page.keyboard.press("Shift+Tab");
    toolCalls++;
    const scrollPng = await page.screenshot({ type: "png" });
    toolCalls++;
    screenshotCount++;
    screenshotBytes += scrollPng.byteLength;

    // Mobile checks
    const mobilePage = await ctxMobile.newPage();
    for (const path of ["/", "/settings"]) {
      await mobilePage.goto(`${baseUrl}${path}`, { waitUntil: "load" });
      toolCalls++;
      const mSnap = await mobilePage.locator("body").ariaSnapshot();
      toolCalls++;
      totalAriaChars += mSnap.length;
      totalAriaBytes += Buffer.byteLength(mSnap, "utf8");
      const mPng = await mobilePage.screenshot({ type: "png" });
      toolCalls++;
      screenshotCount++;
      screenshotBytes += mPng.byteLength;
    }
  } finally {
    await ctxDesktop.close();
    await ctxMobile.close();
  }

  const ariaTextTokens = Math.ceil(totalAriaChars / 4);
  const estimatedVisionTokens = screenshotCount * ESTIMATED_VISION_TOKENS_PER_SCREENSHOT;
  return {
    approach: "Generic Browser MCP Loop (ARIA Snapshot + Screenshots)",
    toolCalls,
    ariaSnapshotBytes: totalAriaBytes,
    ariaTextTokens,
    screenshotCount,
    screenshotBytes,
    estimatedVisionTokens,
    totalContextTokens: ariaTextTokens + estimatedVisionTokens,
    builtInDeterministicOracle: false,
    durationMs: Number((performance.now() - start).toFixed(2)),
  };
}

export async function runMoatBenchmark(
  inspectReports?: (broken: MultiRouteVerifyReport, clean: MultiRouteVerifyReport) => void,
) {
  let serveCleanOnBroken = false;
  let leakedWriteMutations = 0;

  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/api/mutate" && req.method !== "GET") {
        leakedWriteMutations++;
        return Response.json({ mutated: true });
      }
      if (url.pathname === "/") {
        return new Response(buildOverviewHtml(!serveCleanOnBroken, "/settings"), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      if (url.pathname === "/settings") {
        return new Response(buildSettingsHtml(!serveCleanOnBroken, "/"), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      if (url.pathname === "/clean") {
        return new Response(buildOverviewHtml(false, "/clean/settings"), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      if (url.pathname === "/clean/settings") {
        return new Response(buildSettingsHtml(false, "/clean"), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      return new Response("Not found", { status: 404 });
    },
  });

  const baseUrl = `http://127.0.0.1:${server.port}`;
  const engine = new KikuOracleEngine();
  const cleanEngine = new KikuOracleEngine();
  const baseEngine = new KikuOracleEngine();

  try {
    const contract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });
    await Promise.all([engine.ensureBrowser(), cleanEngine.ensureBrowser(), baseEngine.ensureBrowser()]);

    const initialDomLinter = await measureInitialDomLinter(baseEngine, baseUrl);
    const rawBrowserSnapshotLoop = await measureRawBrowserSnapshotLoop(baseEngine, baseUrl);

    // Pipeline C: Kiku MCP single-call zero-test state oracle with automatic BFS crawl
    const kikuStart = performance.now();
    const verifyRes = await handleMcpRequest(
      engine,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "kiku_verify",
          arguments: { url: `${baseUrl}/`, crawl: true, maxRoutes: 12, budgetMs: 5000 },
        },
      },
      contract
    );
    const kikuDurationMs = Number((performance.now() - kikuStart).toFixed(2));
    const toolEnvelope = verifyRes.result as {
      isError?: boolean;
      content: { text: string }[];
      structuredContent: MultiRouteVerifyReport;
    };
    const reportJson = toolEnvelope.content[0]!.text;
    const report = toolEnvelope.structuredContent;
    const matchedDefects = SEEDED_MOAT_DEFECTS.filter((d) => defectMatchesReport(d, report));
    const missedDefects = SEEDED_MOAT_DEFECTS.filter((d) => !defectMatchesReport(d, report)).map((d) => d.id);

    // Paired Clean Twin zero-false-positive check
    const cleanRes = (
      await handleMcpRequest(
        cleanEngine,
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "kiku_verify",
            arguments: { url: `${baseUrl}/clean`, crawl: true, maxRoutes: 12, budgetMs: 5000 },
          },
        },
        contract
      )
    ).result as { structuredContent: MultiRouteVerifyReport };
    const cleanReport = cleanRes.structuredContent;
    inspectReports?.(report, cleanReport);

    // 1-turn convergence check after patching
    serveCleanOnBroken = true;
    const secondRes = (
      await handleMcpRequest(
        engine,
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "kiku_verify",
            arguments: { url: `${baseUrl}/`, crawl: true, maxRoutes: 12, budgetMs: 5000 },
          },
        },
        contract
      )
    ).result as { structuredContent: MultiRouteVerifyReport };
    const secondReport = secondRes.structuredContent;

    const kikuReportTokens = Math.ceil(reportJson.length / 4);
    const kikuStateOracle = {
      approach: "kiku_verify MCP (Zero-Test UI State Oracle + --crawl)",
      toolCalls: 1,
      routesChecked: report.summary.routesChecked,
      partial: report.partial,
      bugsDetected: matchedDefects.length,
      totalSeededBugs: SEEDED_MOAT_DEFECTS.length,
      recallPct: Number(((matchedDefects.length / SEEDED_MOAT_DEFECTS.length) * 100).toFixed(1)),
      missedDefects,
      totalErrorsReported: report.summary.totalErrors,
      falsePositives: cleanReport.summary.totalErrors + cleanReport.summary.totalWarnings,
      cleanRoutesChecked: cleanReport.summary.routesChecked,
      cleanPartial: cleanReport.partial,
      reportBytes: Buffer.byteLength(reportJson, "utf8"),
      reportTokens: kikuReportTokens,
      perRouteReportTokensAvg: Math.ceil(kikuReportTokens / Math.max(1, report.summary.routesChecked)),
      durationMs: kikuDurationMs,
      convergenceSecondCall: {
        totalErrors: secondReport.summary.totalErrors,
        totalWarnings: secondReport.summary.totalWarnings,
        partial: secondReport.partial,
        deltaFixedCount: secondReport.delta?.fixed.length ?? 0,
        deltaNewlyIntroducedCount: secondReport.delta?.newlyIntroduced.length ?? 0,
      },
      leakedWriteMutations,
    };

    const comparison = {
      tokenReductionVsAriaTextX: Number(
        (rawBrowserSnapshotLoop.ariaTextTokens / Math.max(1, kikuStateOracle.reportTokens)).toFixed(1)
      ),
      tokenReductionVsAriaAndScreenshotsX: Number(
        (rawBrowserSnapshotLoop.totalContextTokens / Math.max(1, kikuStateOracle.reportTokens)).toFixed(1)
      ),
      toolCallReductionX: Number(
        (rawBrowserSnapshotLoop.toolCalls / kikuStateOracle.toolCalls).toFixed(1)
      ),
    };

    const pass =
      !toolEnvelope.isError &&
      initialDomLinter.bugsDetected === 1 &&
      initialDomLinter.falsePositives === 0 &&
      kikuStateOracle.toolCalls === 1 &&
      kikuStateOracle.routesChecked === 2 &&
      !kikuStateOracle.partial &&
      kikuStateOracle.bugsDetected === SEEDED_MOAT_DEFECTS.length &&
      kikuStateOracle.falsePositives === 0 &&
      cleanReport.summary.routesChecked === 2 &&
      !cleanReport.partial &&
      kikuStateOracle.convergenceSecondCall.totalErrors === 0 &&
      kikuStateOracle.convergenceSecondCall.totalWarnings === 0 &&
      !kikuStateOracle.convergenceSecondCall.partial &&
      kikuStateOracle.convergenceSecondCall.deltaFixedCount >= SEEDED_MOAT_DEFECTS.length &&
      kikuStateOracle.convergenceSecondCall.deltaNewlyIntroducedCount === 0 &&
      kikuStateOracle.reportTokens < rawBrowserSnapshotLoop.ariaTextTokens &&
      kikuStateOracle.toolCalls < rawBrowserSnapshotLoop.toolCalls &&
      leakedWriteMutations === 0;

    return {
      measuredAt: new Date().toISOString(),
      corpus: {
        routesCrawled: 2,
        totalSeededBugs: SEEDED_MOAT_DEFECTS.length,
        dynamicOrVisualPhysicsBugs: SEEDED_MOAT_DEFECTS.filter((d) => d.requiresInteractionOrVisualPhysics).length,
      },
      initialDomLinter,
      rawBrowserSnapshotLoop,
      kikuStateOracle,
      comparison,
      pass,
    };
  } finally {
    await Promise.all([engine.close(), cleanEngine.close(), baseEngine.close()]);
    server.stop(true);
  }
}

if (import.meta.main) {
  const result = await runMoatBenchmark();
  console.log(JSON.stringify(result, null, 2));
  if (!result.pass) {
    process.exit(1);
  }
}
