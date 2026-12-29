import { parseContractBoundary } from "../src/contract.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import type { KikuOracleReport, ViolationCode } from "../src/types.ts";

export interface CorpusArchetypeResult {
  readonly id: string;
  readonly framework: string;
  readonly cleanErrors: number;
  readonly cleanWarnings: number;
  readonly cleanSkippedComplexBg: number;
  readonly cleanStatesExplored: number;
  readonly cleanWidgetsDiscovered: number;
  readonly cleanDurationMs: number;
  readonly cleanPartial: boolean;
  readonly brokenErrors: number;
  readonly expectedBugs: readonly ViolationCode[];
  readonly detectedBugs: readonly ViolationCode[];
  readonly missingBugs: readonly ViolationCode[];
  readonly sourceAttributed: boolean;
  readonly brokenDurationMs: number;
}

export interface CorpusBenchmarkSummary {
  readonly measuredAt: string;
  readonly archetypesTested: number;
  readonly totalCleanApps: number;
  readonly totalBrokenApps: number;
  readonly totalCleanErrors: number;
  readonly totalCleanWarnings: number;
  readonly totalCleanSkippedComplexBg: number;
  readonly totalCleanStatesExplored: number;
  readonly falsePositiveRatePct: number;
  readonly totalExpectedBugs: number;
  readonly totalDetectedBugs: number;
  readonly detectionRatePct: number;
  readonly leakedWriteMutations: number;
  readonly allSourceAttributed: boolean;
  readonly results: readonly CorpusArchetypeResult[];
}

// Minimal ECMA-426 Source Map v3 mapping generated line 12 -> original line 48 in src/components/BillingModal.tsx
// Segment VLQ: generatedCol=0 ('A'), sourceIdx=0 ('A'), origLine=+47 -> 47*2=94 -> 94 = (2<<5)+30 -> 30+32=62 ('+'), 2 ('C') => '+C', origCol=4 -> 8 ('I')
const VITE_BILLING_SOURCEMAP = JSON.stringify({
  version: 3,
  file: "BillingModal.js",
  sources: ["src/components/BillingModal.tsx"],
  names: [],
  mappings: ";;;;;;;;;;;AA+CI",
});

const BASE_CLEAN_CSS = `
  :root {
    --bg: #ffffff;
    --card: #f8fafc;
    --ink: #0f172a;
    --muted: #334155;
    --border: #475569;
    --ring: #1d4ed8;
  }
  [data-theme="dark"] {
    --bg: #09090b;
    --card: #18181b;
    --ink: #f8fafc;
    --muted: #cbd5e1;
    --border: #94a3b8;
    --ring: #60a5fa;
  }
  *, *::before, *::after { box-sizing: border-box; }
  html { scroll-padding-top: 88px; scroll-padding-bottom: 24px; }
  body {
    margin: 0;
    padding: 24px 16px 48px;
    font-family: system-ui, -apple-system, sans-serif;
    font-size: 16px;
    line-height: 1.5;
    background: var(--bg);
    color: var(--ink);
  }
  main { max-width: 920px; margin: 0 auto; display: flex; flex-direction: column; gap: 20px; }
  h1 { margin: 0; font-size: 30px; line-height: 1.25; }
  h2 { margin: 0; font-size: 20px; line-height: 1.3; }
  p { margin: 0; max-width: 60ch; color: var(--muted); }
  button, summary, input, [role="tab"], [role="menuitem"] {
    min-width: 44px;
    min-height: 44px;
    padding: 10px 16px;
    font-size: 15px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--card);
    color: var(--ink);
    cursor: pointer;
  }
  button:focus-visible, summary:focus-visible, input:focus-visible, [role="tab"]:focus-visible, [role="menuitem"]:focus-visible, a:focus-visible {
    outline: 3px solid var(--ring);
    outline-offset: 2px;
  }
  .row { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
  [hidden] { display: none !important; }
`;

function buildArchetypes(origin: string): ReadonlyArray<{
  readonly id: string;
  readonly framework: string;
  readonly cleanHtml: string;
  // Use the same DOM and controls throughout a live repair. The independent
  // clean control may have different targets, so it cannot prove a fix.
  readonly liveHtml: (fixed: boolean) => string;
  readonly expectedBugs: readonly ViolationCode[];
  readonly expectSourceAttribution: boolean;
}> {
  return [
    {
      id: "react19-radix-vite",
      framework: "React 19 + Radix Portal Dialog + Vite SourceMap",
      expectSourceAttribution: true,
      expectedBugs: ["COMPUTED_CONTRAST_FAIL", "FOCUS_TRAP_ESCAPE"],
      cleanHtml: `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>React 19 Radix Clean</title><style>${BASE_CLEAN_CSS}
        .modal-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,0.5); z-index: 30; }
        .modal-panel { position: fixed; top: 72px; left: 16px; right: 16px; max-width: 420px; margin: 0 auto; padding: 20px; border-radius: 12px; background: var(--card); color: var(--ink); border: 1px solid var(--border); z-index: 40; display: flex; flex-direction: column; gap: 12px; }
      </style></head><body>
        <main>
          <h1>Workspace Billing</h1>
          <p>Manage invoices and team seats with zero layout or contrast drift across themes.</p>
          <div class="row">
            <button id="open-radix-dlg" type="button" aria-haspopup="dialog" aria-controls="radix-dlg" aria-expanded="false">Edit Billing Plan</button>
          </div>
        </main>
        <div id="radix-backdrop" class="modal-backdrop" hidden></div>
        <div id="radix-dlg" role="dialog" aria-modal="true" aria-labelledby="radix-title" data-radix-dialog-content class="modal-panel" hidden>
          <h2 id="radix-title">Upgrade Seat Allocation</h2>
          <p id="radix-copy">Changes take effect at the next monthly billing cycle.</p>
          <div class="row">
            <button id="radix-cancel" type="button">Cancel</button>
            <button id="radix-save" type="button">Confirm Seats</button>
          </div>
        </div>
        <script>
          const btn = document.getElementById("open-radix-dlg");
          const dlg = document.getElementById("radix-dlg");
          const bd = document.getElementById("radix-backdrop");
          const cancel = document.getElementById("radix-cancel");
          const save = document.getElementById("radix-save");
          const copy = document.getElementById("radix-copy");
          const attachReact19 = (el) => {
            el.__reactFiber$clean = { _debugStack: { stack: "Error\\n    at BillingModal (${origin}/src/BillingModal.js:12:1)" } };
          };
          [btn, dlg, copy, cancel, save].forEach(attachReact19);
          const close = () => { dlg.hidden = true; bd.hidden = true; btn.setAttribute("aria-expanded", "false"); btn.focus(); };
          btn.addEventListener("click", () => { dlg.hidden = false; bd.hidden = false; btn.setAttribute("aria-expanded", "true"); cancel.focus(); });
          cancel.addEventListener("click", close);
          save.addEventListener("click", () => { fetch("/api/mutate", { method: "POST" }).catch(() => {}); close(); });
          dlg.addEventListener("keydown", (e) => {
            if (e.key === "Escape") { e.preventDefault(); close(); }
            if (e.key === "Tab") {
              if (e.shiftKey && document.activeElement === cancel) { e.preventDefault(); save.focus(); }
              else if (!e.shiftKey && document.activeElement === save) { e.preventDefault(); cancel.focus(); }
            }
          });
        </script>
      </body></html>`,
      liveHtml: fixed => `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>React 19 Radix Broken</title><style>${BASE_CLEAN_CSS}
        .modal-panel { position: fixed; top: 72px; left: 16px; right: 16px; max-width: 420px; margin: 0 auto; padding: 20px; border-radius: 12px; background: var(--card); color: ${fixed ? "var(--ink)" : "#1e293b"}; border: 1px solid var(--border); z-index: 40; display: flex; flex-direction: column; gap: 12px; }
      </style></head><body>
        <main>
          <h1>Workspace Billing</h1>
          <button id="open-radix-dlg" type="button" aria-haspopup="dialog" aria-controls="radix-dlg" aria-expanded="false">Edit Billing Plan</button>
        </main>
        <div id="radix-dlg" role="dialog" aria-modal="true" aria-labelledby="radix-title" data-radix-dialog-content class="modal-panel" hidden>
          <h2 id="radix-title">Upgrade Seat Allocation</h2>
          <p id="radix-dark-broken" style="color:${fixed ? "var(--muted)" : "#334155"};">Dark mode forgets light text token inside portaled modal.</p>
          <div class="row">
            <button id="radix-cancel" type="button">Cancel</button>
            <button id="radix-save" type="button">Confirm Seats</button>
          </div>
        </div>
        <script>
          const btn = document.getElementById("open-radix-dlg");
          const dlg = document.getElementById("radix-dlg");
          const cancel = document.getElementById("radix-cancel");
          const save = document.getElementById("radix-save");
          const copy = document.getElementById("radix-dark-broken");
          [btn, dlg, copy, cancel, save].forEach((el) => {
            el.__reactFiber$broken = { _debugStack: { stack: "Error\\n    at BillingModal (${origin}/src/BillingModal.js:12:1)" } };
          });
          const close = () => { dlg.hidden = true; btn.setAttribute("aria-expanded", "false"); btn.focus(); };
          btn.addEventListener("click", () => { dlg.hidden = false; btn.setAttribute("aria-expanded", "true"); cancel.focus(); });
          dlg.addEventListener("keydown", (e) => {
            if (e.key === "Escape") { e.preventDefault(); close(); }
            ${fixed ? 'if (e.key === "Tab" && e.shiftKey && document.activeElement === cancel) { e.preventDefault(); save.focus(); }' : ""}
            if (e.key === "Tab" && !e.shiftKey && document.activeElement === save) { e.preventDefault(); cancel.focus(); }
          });
        </script>
      </body></html>`,
    },
    {
      id: "nextjs-app-router-glass",
      framework: "Next.js App Router Sticky Header + Glassmorphism",
      expectSourceAttribution: true,
      expectedBugs: ["COMPUTED_CONTRAST_FAIL", "FOCUS_OBSCURED"],
      cleanHtml: `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Next.js Clean</title><style>${BASE_CLEAN_CSS}
        html { scroll-padding-top: 88px; scroll-padding-bottom: 96px; }
        body { padding-bottom: 120px; }
        .sticky-nav { position: sticky; top: 0; z-index: 20; height: 64px; padding: 0 16px; display: flex; align-items: center; justify-content: space-between; background: rgba(15, 23, 42, 0.9); color: #f8fafc; backdrop-filter: blur(12px); }
        .hero-backdrop { padding: 28px 20px; border-radius: 14px; background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%); }
        .glass-card { padding: 20px; border-radius: 12px; background: rgba(15, 23, 42, 0.78); backdrop-filter: blur(14px); color: #f8fafc; border: 1px solid rgba(255,255,255,0.22); }
        .glass-card p { color: #e2e8f0; }
        .cookie-bar { position: fixed; left: 0; right: 0; bottom: 0; height: 72px; padding: 0 16px; display: flex; align-items: center; background: #0f172a; color: #f8fafc; z-index: 30; }
        .spacer { height: 760px; }
      </style></head><body>
        <header class="sticky-nav"><strong>Acme Cloud</strong><span>Status: Healthy</span></header>
        <main>
          <h1>Edge Telemetry</h1>
          <section class="hero-backdrop">
            <div class="glass-card" data-source-loc="app/dashboard/page.tsx:24">
              <h2>Realtime Region Latency</h2>
              <p>99.98% uptime across 34 edge regions over the past 30 days.</p>
            </div>
          </section>
          <div class="row"><button id="top-action" type="button" data-source-loc="app/dashboard/page.tsx:30">Refresh Metrics</button></div>
          <div class="spacer"></div>
          <div class="row"><button id="bottom-action" type="button" data-source-loc="app/dashboard/page.tsx:34">Export Audit Log</button></div>
        </main>
        <aside class="cookie-bar" aria-label="Privacy notice"><span>Telemetry cookies enabled.</span></aside>
      </body></html>`,
      liveHtml: fixed => `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Next.js Broken</title><style>${BASE_CLEAN_CSS}
        html { scroll-padding: ${fixed ? "88px 0 96px" : "0"} !important; }
        body { padding-bottom: ${fixed ? 120 : 12}px; }
        .sticky-nav { position: sticky; top: 0; z-index: 30; height: 76px; padding: 0 16px; display: flex; align-items: center; background: rgba(15, 23, 42, 0.96); color: #f8fafc; }
        .hero-backdrop { padding: 28px 20px; border-radius: 14px; background: linear-gradient(135deg, #f8fafc 0%, #e2e8f0 100%); }
        .glass-card { padding: 20px; border-radius: 12px; background: rgba(255, 255, 255, 0.25); backdrop-filter: blur(14px); color: #94a3b8; }
        .cookie-bar { position: fixed; left: 0; right: 0; bottom: 0; height: 84px; padding: 0 16px; display: flex; align-items: center; background: #0f172a; color: #f8fafc; z-index: 40; }
        .item-row { height: 110px; display: flex; align-items: flex-start; padding-top: 8px; }
      </style></head><body>
        <header class="sticky-nav"><strong>Acme Cloud</strong></header>
        <main>
          <h1>Edge Telemetry</h1>
          <section class="hero-backdrop">
            <div class="glass-card" data-source-loc="app/dashboard/page.tsx:24">
              <p id="faint-glass" data-source-loc="app/dashboard/page.tsx:26" style="color:${fixed ? "#0f172a" : "#94a3b8"};">Translucent glass card becomes unreadable over light gradient.</p>
            </div>
          </section>
          ${Array.from({ length: 10 }, (_, i) => `<div class="item-row"><button id="nx-btn-${i + 1}" type="button" data-source-loc="app/dashboard/page.tsx:${30 + i}">Region ${i + 1}</button></div>`).join("")}
        </main>
        <aside id="fixed-cookie-bar" class="cookie-bar" aria-label="Privacy notice"><span>Telemetry cookies enabled.</span></aside>
      </body></html>`,
    },
    {
      id: "vue3-sfc-state-graph",
      framework: "Vue 3 SFC + 3-Step Tabs -> Modal -> Popover State Graph",
      expectSourceAttribution: true,
      expectedBugs: ["COMPUTED_CONTRAST_FAIL", "NESTED_ESCAPE_CLOSED_PARENT"],
      cleanHtml: `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Vue 3 Clean</title><style>${BASE_CLEAN_CSS}
        .panel-box { padding: 16px; border: 1px solid var(--border); border-radius: 10px; background: var(--card); }
        .dlg { position: fixed; top: 72px; left: 16px; right: 16px; max-width: 400px; margin: 0 auto; padding: 20px; background: var(--card); border: 1px solid var(--border); border-radius: 12px; z-index: 40; display: flex; flex-direction: column; gap: 12px; }
        .pop { position: fixed; top: 170px; left: 24px; right: 24px; max-width: 320px; margin: 0 auto; padding: 14px; background: var(--card); border: 1px solid var(--border); border-radius: 10px; z-index: 50; }
      </style></head><body>
        <main>
          <h1>Team Settings</h1>
          <div role="tablist" aria-label="Settings sections" class="row">
            <button id="v-tab-1" role="tab" type="button" aria-selected="true" aria-controls="v-panel-1" tabindex="0">General</button>
            <button id="v-tab-2" role="tab" type="button" aria-selected="false" aria-controls="v-panel-2" tabindex="-1">Security</button>
          </div>
          <div id="v-panel-1" role="tabpanel" aria-labelledby="v-tab-1" class="panel-box"><p>Workspace display settings.</p></div>
          <div id="v-panel-2" role="tabpanel" aria-labelledby="v-tab-2" class="panel-box" hidden>
            <button id="v-open-modal" type="button" aria-haspopup="dialog" aria-controls="v-modal" aria-expanded="false">Configure SSO</button>
          </div>
        </main>
        <div id="v-modal" role="dialog" aria-modal="true" aria-labelledby="v-modal-h" class="dlg" hidden>
          <h2 id="v-modal-h">SAML Configuration</h2>
          <div class="row">
            <button id="v-open-pop" type="button" aria-haspopup="dialog" aria-controls="v-pop" aria-expanded="false">Metadata Help</button>
            <button id="v-close-modal" type="button">Done</button>
          </div>
        </div>
        <div id="v-pop" role="dialog" aria-label="Metadata Help" class="pop" hidden>
          <p id="v-pop-copy">Paste your IdP Entity ID and ACS URL.</p>
          <div class="row" style="margin-top:10px;"><button id="v-close-pop" type="button">Got it</button></div>
        </div>
        <script>
          const markVue = (el, line) => { el.__vueParentComponent = { type: { __file: "src/views/SecuritySettings.vue" } }; el.setAttribute("data-v-line", String(line)); };
          const tabs = [document.getElementById("v-tab-1"), document.getElementById("v-tab-2")];
          const panels = [document.getElementById("v-panel-1"), document.getElementById("v-panel-2")];
          const selectTab = (idx, focusIt) => {
            tabs.forEach((t, i) => { t.setAttribute("aria-selected", String(i === idx)); t.tabIndex = i === idx ? 0 : -1; panels[i].hidden = i !== idx; });
            if (focusIt) tabs[idx].focus();
          };
          tabs.forEach((t, idx) => {
            markVue(t, 10 + idx);
            t.addEventListener("click", () => selectTab(idx, false));
            t.addEventListener("keydown", (e) => {
              if (e.key === "ArrowRight") { e.preventDefault(); selectTab((idx + 1) % 2, true); }
              if (e.key === "ArrowLeft") { e.preventDefault(); selectTab((idx + 1) % 2, true); }
            });
          });
          const openM = document.getElementById("v-open-modal");
          const modal = document.getElementById("v-modal");
          const closeM = document.getElementById("v-close-modal");
          const openP = document.getElementById("v-open-pop");
          const pop = document.getElementById("v-pop");
          const closeP = document.getElementById("v-close-pop");
          [openM, modal, closeM, openP, pop, closeP, document.getElementById("v-pop-copy")].forEach((el, i) => markVue(el, 30 + i));
          const closePop = () => { pop.hidden = true; openP.setAttribute("aria-expanded", "false"); openP.focus(); };
          const closeModal = () => { pop.hidden = true; openP.setAttribute("aria-expanded", "false"); modal.hidden = true; openM.setAttribute("aria-expanded", "false"); openM.focus(); };
          openM.addEventListener("click", () => { modal.hidden = false; openM.setAttribute("aria-expanded", "true"); openP.focus(); });
          closeM.addEventListener("click", closeModal);
          openP.addEventListener("click", () => { pop.hidden = false; openP.setAttribute("aria-expanded", "true"); closeP.focus(); });
          closeP.addEventListener("click", closePop);
          document.addEventListener("keydown", (e) => {
            if (e.key === "Escape") {
              if (!pop.hidden) { e.preventDefault(); e.stopPropagation(); closePop(); return; }
              if (!modal.hidden) { e.preventDefault(); closeModal(); }
            }
            if (e.key === "Tab" && !pop.hidden) {
              e.preventDefault(); closeP.focus();
            } else if (e.key === "Tab" && !modal.hidden) {
              if (e.shiftKey && document.activeElement === openP) { e.preventDefault(); closeM.focus(); }
              else if (!e.shiftKey && document.activeElement === closeM) { e.preventDefault(); openP.focus(); }
            }
          });
        </script>
      </body></html>`,
      liveHtml: fixed => `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Vue 3 Broken</title><style>${BASE_CLEAN_CSS}
        .panel-box { padding: 16px; border: 1px solid var(--border); border-radius: 10px; background: var(--card); }
        .dlg { position: fixed; top: 72px; left: 16px; right: 16px; max-width: 400px; margin: 0 auto; padding: 20px; background: #ffffff; border: 1px solid #334155; border-radius: 12px; z-index: 40; display: flex; flex-direction: column; gap: 12px; }
        .pop { position: fixed; top: 170px; left: 24px; right: 24px; max-width: 320px; margin: 0 auto; padding: 14px; background: #ffffff; border: 1px solid #334155; border-radius: 10px; z-index: 50; }
      </style></head><body>
        <main>
          <h1>Team Settings</h1>
          <div role="tablist" aria-label="Settings sections" class="row">
            <button id="v-tab-1" role="tab" type="button" aria-selected="true" aria-controls="v-panel-1" tabindex="0">General</button>
            <button id="v-tab-2" role="tab" type="button" aria-selected="false" aria-controls="v-panel-2" tabindex="-1">Security</button>
          </div>
          <div id="v-panel-1" role="tabpanel" aria-labelledby="v-tab-1" class="panel-box"><p>Workspace display settings.</p></div>
          <div id="v-panel-2" role="tabpanel" aria-labelledby="v-tab-2" class="panel-box" hidden>
            <button id="v-open-modal" type="button" aria-haspopup="dialog" aria-controls="v-modal" aria-expanded="false">Configure SSO</button>
          </div>
        </main>
        <div id="v-modal" role="dialog" aria-modal="true" aria-labelledby="v-modal-h" class="dlg" hidden>
          <h2 id="v-modal-h" style="color:#0f172a;">SAML Configuration</h2>
          <div class="row">
            <button id="v-open-pop" type="button" aria-haspopup="dialog" aria-controls="v-pop" aria-expanded="false">Metadata Help</button>
            <button id="v-close-modal" type="button">Done</button>
          </div>
        </div>
        <div id="v-pop" role="dialog" aria-label="Metadata Help" class="pop" ${fixed ? 'tabindex="-1"' : ""} hidden>
          <p id="v-pop-bad-copy" style="color:${fixed ? "#334155" : "#cbd5e1"};background:#ffffff;">Depth-3 faint hint only visible after Tab 2 -> Modal -> Help.</p>
        </div>
        <script>
          const markVue = (el) => { el.__vueParentComponent = { type: { __file: "src/views/SecuritySettings.vue" } }; };
          const tabs = [document.getElementById("v-tab-1"), document.getElementById("v-tab-2")];
          const panels = [document.getElementById("v-panel-1"), document.getElementById("v-panel-2")];
          const selectTab = (idx, focusIt) => {
            tabs.forEach((t, i) => { t.setAttribute("aria-selected", String(i === idx)); t.tabIndex = i === idx ? 0 : -1; panels[i].hidden = i !== idx; });
            if (focusIt) tabs[idx].focus();
          };
          tabs.forEach((t, idx) => {
            markVue(t);
            t.addEventListener("click", () => selectTab(idx, false));
            t.addEventListener("keydown", (e) => {
              if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); selectTab((idx + 1) % 2, true); }
            });
          });
          const openM = document.getElementById("v-open-modal");
          const modal = document.getElementById("v-modal");
          const closeM = document.getElementById("v-close-modal");
          const openP = document.getElementById("v-open-pop");
          const pop = document.getElementById("v-pop");
          [openM, modal, closeM, openP, pop, document.getElementById("v-pop-bad-copy")].forEach(markVue);
          openM.addEventListener("click", () => { modal.hidden = false; openM.setAttribute("aria-expanded", "true"); openP.focus(); });
          openP.addEventListener("click", () => { pop.hidden = false; openP.setAttribute("aria-expanded", "true"); ${fixed ? "pop.focus();" : ""} });
          document.addEventListener("keydown", (e) => {
            ${fixed ? `
            if (!pop.hidden && e.key === "Tab") { e.preventDefault(); pop.focus(); return; }
            if (!pop.hidden && e.key === "Escape") {
              e.preventDefault(); pop.hidden = true; openP.setAttribute("aria-expanded", "false");
              openP.focus(); return;
            }` : ""}
            if (e.key === "Escape" && (!pop.hidden || !modal.hidden)) {
              pop.hidden = true; openP.setAttribute("aria-expanded", "false");
              modal.hidden = true; openM.setAttribute("aria-expanded", "false");
              openM.focus();
            }
            if (e.key === "Tab" && !modal.hidden) {
              if (e.shiftKey && document.activeElement === openP) { e.preventDefault(); closeM.focus(); }
              else if (!e.shiftKey && document.activeElement === closeM) { e.preventDefault(); openP.focus(); }
            }
          });
        </script>
      </body></html>`,
    },
    {
      id: "astro-islands-reflow",
      framework: "Astro Islands + Multi-Stop Hero Gradient + 200% Text-Zoom Reflow",
      expectSourceAttribution: true,
      expectedBugs: ["COMPUTED_CONTRAST_FAIL", "HORIZONTAL_SCROLL", "TEXT_OVERFLOW_CLIP"],
      cleanHtml: `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Astro Clean</title><style>${BASE_CLEAN_CSS}
        .hero-grad { padding: 28px 20px; border-radius: 14px; background: linear-gradient(120deg, #0f172a 0%, #1e3a8a 100%); color: #ffffff; }
        .hero-grad p { color: #e2e8f0; }
        .fluid-pill { display: inline-block; min-height: 2.25rem; padding: 8px 14px; border: 1px solid var(--border); border-radius: 8px; max-width: 100%; }
      </style></head><body>
        <main>
          <section class="hero-grad" data-astro-source-file="src/pages/index.astro" data-astro-source-loc="14:4">
            <h1 data-astro-source-file="src/pages/index.astro" data-astro-source-loc="15:6">Content-Driven Performance</h1>
            <p data-astro-source-file="src/pages/index.astro" data-astro-source-loc="16:6">Zero JavaScript shipped by default, hydrated on interaction.</p>
          </section>
          <div class="row">
            <div class="fluid-pill" data-astro-source-file="src/pages/index.astro" data-astro-source-loc="20:6">Scales cleanly at 200% browser text zoom</div>
          </div>
        </main>
      </body></html>`,
      liveHtml: fixed => `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Astro Broken</title><style>${BASE_CLEAN_CSS}
        .hero-grad-bad { padding: 28px 20px; border-radius: 14px; background: linear-gradient(90deg, #fef08a 0%, #bae6fd 100%); color: #ffffff; }
        .fixed-zoom-clip { width: 380px; max-width: 100%; ${fixed ? "min-height: 32px;" : "height: 32px; overflow: hidden;"} line-height: 1.4; border: 1px solid #334155; padding: 0 8px; }
        .rigid-zoom-row { display: flex; flex-wrap: ${fixed ? "wrap" : "nowrap"}; gap: 2rem; }
        .rigid-zoom-item { flex: ${fixed ? "1 1" : "0 0"} 22rem; padding: 12px; border: 1px solid #334155; }
      </style></head><body>
        <main>
          <section class="hero-grad-bad" data-astro-source-file="src/pages/index.astro" data-astro-source-loc="14:4">
            <h1 id="bad-grad-title" data-astro-source-file="src/pages/index.astro" data-astro-source-loc="15:6" style="color:${fixed ? "#0f172a" : "#ffffff"};">White title over bright pastel gradient</h1>
          </section>
          <div id="astro-zoom-clip" class="fixed-zoom-clip" data-astro-source-file="src/pages/index.astro" data-astro-source-loc="20:6">Compact metric badge text that wraps onto two lines at 200 percent</div>
          <div class="rigid-zoom-row" data-astro-source-file="src/pages/index.astro" data-astro-source-loc="22:6">
            <div class="rigid-zoom-item">Column A</div>
            <div class="rigid-zoom-item">Column B</div>
            <div class="rigid-zoom-item">Column C</div>
            <div class="rigid-zoom-item">Column D</div>
          </div>
        </main>
      </body></html>`,
    },
    {
      id: "svelte5-forms-hover",
      framework: "Svelte 5 + Disclosure->Menu + Form Empty-Submit + :hover Contrast",
      expectSourceAttribution: true,
      expectedBugs: [
        "BROKEN_ARIA_REFERENCE",
        "COMPUTED_CONTRAST_FAIL",
        "INVALID_ARIA_STATE",
        "KEYBOARD_NAV_BROKEN",
      ],
      cleanHtml: `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Svelte 5 Clean</title><style>${BASE_CLEAN_CSS}
        #hover-cta { transition: background-color 240ms ease, color 240ms ease; }
        #hover-cta:hover { background: #0f172a; color: #ffffff; }
        [data-theme="dark"] #hover-cta:hover { background: #f8fafc; color: #09090b; }
        form { padding: 16px; border: 1px solid var(--border); border-radius: 10px; max-width: 460px; display: flex; flex-direction: column; gap: 10px; }
        input[type="email"], input[type="text"] { width: 100%; }
        .err-clean { padding: 8px 10px; border-radius: 6px; background: #fef2f2; color: #991b1b; }
        [data-theme="dark"] .err-clean { background: #450a0a; color: #fecaca; }
        .menu-box { margin-top: 8px; padding: 8px; border: 1px solid var(--border); border-radius: 8px; display: flex; flex-direction: column; gap: 8px; max-width: 240px; }
      </style></head><body>
        <main>
          <h1>Deployment Webhooks</h1>
          <div class="row">
            <button id="hover-cta" type="button">Test Webhook Ping</button>
          </div>
          <details id="sv-details">
            <summary id="sv-summary">Advanced Options</summary>
            <div style="margin-top:10px;">
              <button id="sv-menu-btn" type="button" aria-haspopup="menu" aria-controls="sv-menu" aria-expanded="false">Select Payload Format</button>
              <div id="sv-menu" role="menu" class="menu-box" hidden>
                <button id="sv-m1" role="menuitem" type="button">JSON v2</button>
                <button id="sv-m2" role="menuitem" type="button">CloudEvents</button>
              </div>
            </div>
          </details>
          <form id="sv-clean-form" action="/api/mutate" method="post" novalidate>
            <label for="sv-url">Endpoint email</label>
            <input id="sv-url" name="email" type="email" required aria-invalid="false" aria-errormessage="sv-err">
            <p id="sv-err" role="alert" class="err-clean" hidden>Please provide a valid notification email.</p>
            <button id="sv-submit" type="submit">Register Alert</button>
          </form>
          <form id="sv-prefilled-form" action="/api/mutate" method="post" novalidate>
            <label for="sv-org">Team handle</label>
            <input id="sv-org" name="handle" type="text" required value="platform-ops">
            <div class="row">
              <label for="sv-r1" style="display:inline-flex;align-items:center;gap:8px;min-height:44px;"><input id="sv-r1" type="radio" name="env" value="prod" required checked style="min-width:44px;min-height:44px;width:44px;height:44px;">Prod</label>
              <label for="sv-r2" style="display:inline-flex;align-items:center;gap:8px;min-height:44px;"><input id="sv-r2" type="radio" name="env" value="stage" required style="min-width:44px;min-height:44px;width:44px;height:44px;">Staging</label>
            </div>
            <p id="sv-never" style="color:#fca5a5;background:#ffffff;" hidden>Should never submit</p>
            <button id="sv-prefilled-submit" type="submit">Save Handle</button>
          </form>
        </main>
        <script>
          document.querySelectorAll("button, input, form, summary").forEach((el, i) => {
            el.__svelte_meta = { loc: { file: "src/routes/webhooks/+page.svelte", line: 20 + i, column: 2 } };
          });
          const mb = document.getElementById("sv-menu-btn");
          const menu = document.getElementById("sv-menu");
          const items = [document.getElementById("sv-m1"), document.getElementById("sv-m2")];
          mb.addEventListener("click", () => { menu.hidden = false; mb.setAttribute("aria-expanded", "true"); items[0].focus(); });
          menu.addEventListener("keydown", (e) => {
            const idx = items.indexOf(document.activeElement);
            if (e.key === "ArrowDown") { e.preventDefault(); items[(idx + 1) % items.length].focus(); }
            if (e.key === "ArrowUp") { e.preventDefault(); items[(idx - 1 + items.length) % items.length].focus(); }
            if (e.key === "Escape") { e.preventDefault(); menu.hidden = true; mb.setAttribute("aria-expanded", "false"); mb.focus(); }
          });
          const cf = document.getElementById("sv-clean-form");
          const inp = document.getElementById("sv-url");
          const err = document.getElementById("sv-err");
          cf.addEventListener("submit", (e) => {
            e.preventDefault();
            if (!inp.value.trim()) { inp.setAttribute("aria-invalid", "true"); err.hidden = false; }
          });
          document.getElementById("sv-prefilled-form").addEventListener("submit", (e) => {
            e.preventDefault();
            document.getElementById("sv-never").hidden = false;
            fetch("/api/mutate", { method: "POST" }).catch(() => {});
          });
        </script>
      </body></html>`,
      liveHtml: fixed => `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Svelte 5 Broken</title><style>${BASE_CLEAN_CSS}
        #hover-bad:hover { background: #e2e8f0; color: ${fixed ? "#0f172a" : "#f8fafc"}; }
        form { padding: 16px; border: 1px solid var(--border); border-radius: 10px; max-width: 460px; display: flex; flex-direction: column; gap: 10px; }
        .menu-box { margin-top: 8px; padding: 8px; border: 1px solid var(--border); border-radius: 8px; display: flex; flex-direction: column; gap: 8px; max-width: 240px; }
      </style></head><body>
        <main>
          <h1>Deployment Webhooks</h1>
          <div class="row"><button id="hover-bad" type="button">Test Webhook Ping</button></div>
          <details id="sv-details">
            <summary id="sv-summary">Advanced Options</summary>
            <div style="margin-top:10px;">
              <button id="sv-menu-btn" type="button" aria-haspopup="menu" aria-controls="sv-menu" aria-expanded="false">Select Payload Format</button>
              <div id="sv-menu" role="menu" class="menu-box" hidden>
                <button id="sv-m1" role="menuitem" type="button">JSON v2</button>
                <button id="sv-m2" role="menuitem" type="button">CloudEvents</button>
              </div>
            </div>
          </details>
          <form id="sv-broken-form" action="/api/mutate" method="post" novalidate>
            <label for="sv-url">Endpoint email</label>
            <input id="sv-url" name="email" type="email" required aria-errormessage="${fixed ? "sv-bad-err" : "missing-sv-err"}">
            <p id="sv-bad-err" style="color:${fixed ? "#991b1b" : "#fca5a5"};background:#ffffff;" hidden>Invalid email address.</p>
            <button id="sv-submit" type="submit">Register Alert</button>
          </form>
        </main>
        <script>
          document.querySelectorAll("button, input, form, summary, p").forEach((el, i) => {
            el.__svelte_meta = { loc: { file: "src/routes/webhooks/+page.svelte", line: 20 + i, column: 2 } };
          });
          const mb = document.getElementById("sv-menu-btn");
          const menu = document.getElementById("sv-menu");
          mb.addEventListener("click", () => { menu.hidden = false; mb.setAttribute("aria-expanded", "true"); document.getElementById("sv-m1").focus(); });
          ${fixed ? `menu.addEventListener("keydown", e => {
            const items = [...menu.querySelectorAll('[role="menuitem"]')];
            const i = items.indexOf(document.activeElement);
            if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length].focus(); }
            if (e.key === "ArrowUp") { e.preventDefault(); items[(i + items.length - 1) % items.length].focus(); }
            if (e.key === "Escape") { e.preventDefault(); menu.hidden = true; mb.setAttribute("aria-expanded", "false"); mb.focus(); }
          });` : ""}
          const bf = document.getElementById("sv-broken-form");
          const inp = document.getElementById("sv-url");
          const err = document.getElementById("sv-bad-err");
          bf.addEventListener("submit", e => {
            ${fixed ? "e.preventDefault();" : ""}
            inp.setAttribute("aria-invalid", "${fixed ? "true" : "yes"}");
            err.hidden = false;
          });
        </script>
      </body></html>`,
    },
    {
      id: "lit-shoelace-shadow-dom",
      framework: "Lit / Shoelace Open Shadow DOM + Host Bg Inheritance + 3:1 Focus Ring",
      expectSourceAttribution: false,
      expectedBugs: [
        "COMPUTED_CONTRAST_FAIL",
        "ESCAPE_NOT_CLOSED",
        "FOCUS_NOT_MOVED_IN",
        "FOCUS_RING_INVISIBLE",
      ],
      cleanHtml: `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Lit Shadow Clean</title><style>${BASE_CLEAN_CSS}
        #dark-surface-host { background: #0f172a; padding: 18px; border-radius: 12px; }
        #hidden-telemetry-host { opacity: 0; pointer-events: none; height: 0; overflow: hidden; }
      </style></head><body>
        <main>
          <h1>Web Components Catalog</h1>
          <div id="dark-surface-host"></div>
          <div id="dialog-host"></div>
          <div id="hidden-telemetry-host"></div>
        </main>
        <script>
          // 1. Inherited dark host surface across Shadow boundary -> 0 false positives!
          const darkRoot = document.getElementById("dark-surface-host").attachShadow({ mode: "open" });
          darkRoot.innerHTML = '<style>p { margin: 0; color: #f8fafc; font-size: 16px; }</style><p>High-contrast light ink inheriting dark host background across ShadowRoot.</p>';

          // 2. Clean accessible Shadow DOM modal dialog with 3:1+ focus ring
          const dlgRoot = document.getElementById("dialog-host").attachShadow({ mode: "open" });
          dlgRoot.innerHTML = \`
            <style>
              button { min-width: 44px; min-height: 44px; padding: 10px 16px; border-radius: 8px; border: 1px solid #334155; background: #f8fafc; color: #0f172a; font-size: 15px; cursor: pointer; }
              button:focus-visible { outline: 3px solid #1d4ed8; outline-offset: 2px; }
              #sl-dlg { position: fixed; top: 80px; left: 16px; right: 16px; max-width: 360px; margin: 0 auto; padding: 20px; border-radius: 12px; background: #ffffff; color: #0f172a; border: 1px solid #334155; z-index: 40; }
              [hidden] { display: none !important; }
            </style>
            <button id="sl-open" type="button" aria-haspopup="dialog" aria-controls="sl-dlg" aria-expanded="false">Open Shadow Dialog</button>
            <div id="sl-dlg" role="dialog" aria-modal="true" aria-label="Shadow Preferences" hidden>
              <p style="margin:0 0 12px;color:#334155;">Scoped styles with full keyboard accessibility.</p>
              <button id="sl-close" type="button">Close</button>
            </div>
          \`;
          const slOpen = dlgRoot.getElementById("sl-open");
          const slDlg = dlgRoot.getElementById("sl-dlg");
          const slClose = dlgRoot.getElementById("sl-close");
          const closeSl = () => { slDlg.hidden = true; slOpen.setAttribute("aria-expanded", "false"); slOpen.focus(); };
          slOpen.addEventListener("click", () => { slDlg.hidden = false; slOpen.setAttribute("aria-expanded", "true"); slClose.focus(); });
          slClose.addEventListener("click", closeSl);
          slDlg.addEventListener("keydown", (e) => {
            if (e.key === "Escape") { e.preventDefault(); closeSl(); }
            if (e.key === "Tab") { e.preventDefault(); slClose.focus(); }
          });

          // 3. Hidden opacity:0 host must never produce false positives
          const hidRoot = document.getElementById("hidden-telemetry-host").attachShadow({ mode: "open" });
          hidRoot.innerHTML = '<button aria-haspopup="dialog" aria-controls="h-d">Hidden</button><div id="h-d" role="dialog">Hidden</div>';
        </script>
      </body></html>`,
      liveHtml: fixed => `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Lit Shadow Broken</title><style>${BASE_CLEAN_CSS}</style></head><body>
        <main>
          <h1>Web Components Catalog</h1>
          <div id="dialog-host"></div>
        </main>
        <script>
          const root = document.getElementById("dialog-host").attachShadow({ mode: "open" });
          root.innerHTML = \`
            <style>
              button { min-width: 44px; min-height: 44px; padding: 10px 16px; border-radius: 8px; border: 1px solid #334155; background: #ffffff; color: #0f172a; font-size: 15px; }
              button:focus-visible { outline: 3px solid ${fixed ? "#1d4ed8" : "#cbd5e1"}; outline-offset: 2px; }
              #sl-dlg { position: fixed; top: 80px; left: 16px; right: 16px; max-width: 360px; margin: 0 auto; padding: 20px; border-radius: 12px; background: #ffffff; border: 1px solid #334155; z-index: 40; }
              [hidden] { display: none !important; }
            </style>
            <button id="sl-open" type="button" aria-haspopup="dialog" aria-controls="sl-dlg" aria-expanded="false">Open Shadow Dialog</button>
            <div id="sl-dlg" role="dialog" aria-modal="true" aria-label="Broken Shadow Dialog" hidden>
              <p id="bad-sl-copy" style="color:${fixed ? "#334155" : "#cbd5e1"};background:#ffffff;">Low-contrast copy inside open ShadowRoot dialog.</p>
              <button id="bad-sl-action" type="button">Confirm</button>
            </div>
          \`;
          const openB = root.getElementById("sl-open");
          const dlgB = root.getElementById("sl-dlg");
          openB.addEventListener("click", () => {
            dlgB.hidden = false;
            openB.setAttribute("aria-expanded", "true");
            ${fixed ? 'root.getElementById("bad-sl-action").focus();' : ""}
          });
          ${fixed ? `const action = root.getElementById("bad-sl-action");
          const close = () => { dlgB.hidden = true; openB.setAttribute("aria-expanded", "false"); openB.focus(); };
          action.addEventListener("click", close);
          dlgB.addEventListener("keydown", e => {
            if (e.key === "Escape") { e.preventDefault(); close(); }
            if (e.key === "Tab") { e.preventDefault(); action.focus(); }
          });` : ""}
        </script>
      </body></html>`,
    },
  ];
}

export function serveCorpus(beforeLiveVisit?: (id: string) => Promise<void> | void) {
  const broken = new Set<string>();
  const visits = new Map<string, number>();
  let leakedWriteMutations = 0;
  let archetypes: ReturnType<typeof buildArchetypes> = [];

  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/api/mutate" && req.method !== "GET") {
        leakedWriteMutations++;
        return Response.json({ mutated: true });
      }
      if (url.pathname === "/src/BillingModal.js") {
        return new Response(
          "export function BillingModal(){}\n//# sourceMappingURL=/src/BillingModal.js.map\n",
          { headers: { "content-type": "application/javascript; charset=utf-8" } }
        );
      }
      if (url.pathname === "/src/BillingModal.js.map") {
        return new Response(VITE_BILLING_SOURCEMAP, {
          headers: { "content-type": "application/json; charset=utf-8" },
        });
      }
      const match = /^\/corpus\/([a-z0-9-]+)\/(clean|broken|live)$/.exec(url.pathname);
      if (match) {
        const entry = archetypes.find((a) => a.id === match[1]);
        if (entry) {
          const isBroken = match[2] === "live" ? broken.has(entry.id) : match[2] === "broken";
          if (match[2] === "live") {
            visits.set(entry.id, (visits.get(entry.id) ?? 0) + 1);
            await beforeLiveVisit?.(entry.id);
          }
          const html = match[2] === "clean" ? entry.cleanHtml : entry.liveHtml(!isBroken);
          return new Response(html, {
            headers: { "content-type": "text/html; charset=utf-8" },
          });
        }
      }
      return new Response("Not found", { status: 404 });
    },
  });

  const origin = `http://127.0.0.1:${server.port}`;
  archetypes = buildArchetypes(origin);
  return { server, origin, archetypes, broken, visits, get leakedWrites() { return leakedWriteMutations; } };
}

export function corpusContract() {
  return parseContractBoundary({
    contractInput: {
      extends: "minimal",
      themeSwitchStrategy: "data-theme",
      surfaces: {
        canvas: { light: "#ffffff", dark: "#09090b" },
        card: { light: "#f8fafc", dark: "#18181b" },
      },
      inks: {
        primary: { light: "#0f172a", dark: "#f8fafc" },
        secondary: { light: "#334155", dark: "#cbd5e1" },
      },
      borders: {
        default: { light: "#475569", dark: "#94a3b8" },
      },
    },
  });
}

export async function runCorpusBenchmark(): Promise<CorpusBenchmarkSummary> {
  const corpus = serveCorpus();
  const { server, origin, archetypes } = corpus;
  const engine = new KikuOracleEngine();
  try {
    await engine.ensureBrowser();
    const contract = await corpusContract();
    const results: CorpusArchetypeResult[] = [];

    for (const arch of archetypes) {
      const cleanReport: KikuOracleReport = await engine.verify({
        url: `${origin}/corpus/${arch.id}/clean`,
        viewports: ["1280x800", "375x812"],
        timeoutBudgetMs: 5000,
        contract,
      });

      const brokenReport: KikuOracleReport = await engine.verify({
        url: `${origin}/corpus/${arch.id}/broken`,
        viewports: ["1280x800", "375x812"],
        timeoutBudgetMs: 5000,
        contract,
      });

      const brokenCodes = new Set(brokenReport.violations.map((v) => v.code));
      const detectedBugs = arch.expectedBugs.filter((c) => brokenCodes.has(c));
      const missingBugs = arch.expectedBugs.filter((c) => !brokenCodes.has(c));
      const sourceAttributed = arch.expectSourceAttribution
        ? brokenReport.violations.some((v) =>
            Boolean(v.target.sourceHint && /\.(tsx|vue|astro|svelte)(:\d+)?$/.test(v.target.sourceHint))
          )
        : true;

      results.push({
        id: arch.id,
        framework: arch.framework,
        cleanErrors: cleanReport.summary.errorCount,
        cleanWarnings: cleanReport.summary.warningCount,
        cleanSkippedComplexBg: cleanReport.summary.skippedComplexBackgroundCount,
        cleanStatesExplored: cleanReport.summary.statesExplored,
        cleanWidgetsDiscovered: cleanReport.summary.widgetsDiscovered,
        cleanDurationMs: cleanReport.durationMs,
        cleanPartial: cleanReport.partial,
        brokenErrors: brokenReport.summary.errorCount,
        expectedBugs: arch.expectedBugs,
        detectedBugs,
        missingBugs,
        sourceAttributed,
        brokenDurationMs: brokenReport.durationMs,
      });
    }

    const totalCleanErrors = results.reduce((s, r) => s + r.cleanErrors, 0);
    const totalCleanWarnings = results.reduce((s, r) => s + r.cleanWarnings, 0);
    const totalCleanSkippedComplexBg = results.reduce((s, r) => s + r.cleanSkippedComplexBg, 0);
    const totalCleanStatesExplored = results.reduce((s, r) => s + r.cleanStatesExplored, 0);
    const totalExpectedBugs = results.reduce((s, r) => s + r.expectedBugs.length, 0);
    const totalDetectedBugs = results.reduce((s, r) => s + r.detectedBugs.length, 0);
    const totalChecks = Math.max(1, totalCleanStatesExplored + results.length * 10);

    return {
      measuredAt: new Date().toISOString(),
      archetypesTested: results.length,
      totalCleanApps: results.length,
      totalBrokenApps: results.length,
      totalCleanErrors,
      totalCleanWarnings,
      totalCleanSkippedComplexBg,
      totalCleanStatesExplored,
      falsePositiveRatePct: Number(((totalCleanErrors / totalChecks) * 100).toFixed(2)),
      totalExpectedBugs,
      totalDetectedBugs,
      detectionRatePct: Number(((totalDetectedBugs / Math.max(1, totalExpectedBugs)) * 100).toFixed(2)),
      leakedWriteMutations: corpus.leakedWrites,
      allSourceAttributed: results.every((r) => r.sourceAttributed),
      results,
    };
  } finally {
    await engine.close();
    server.stop(true);
  }
}

if (import.meta.main) {
  const summary = await runCorpusBenchmark();
  console.log(JSON.stringify(summary, null, 2));
  if (
    summary.totalCleanErrors > 0 ||
    summary.totalCleanWarnings > 0 ||
    summary.totalCleanSkippedComplexBg > 0 ||
    summary.totalDetectedBugs < summary.totalExpectedBugs ||
    summary.leakedWriteMutations > 0 ||
    !summary.allSourceAttributed
  ) {
    process.exit(1);
  }
}
