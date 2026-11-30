import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { BROWSER_PROBE_SCRIPT } from "./browser-probe.ts";
import { contrastRatio, oklchDistance, parseCssColor } from "./color.ts";
import {
  VIOLATION_TO_INVARIANT, type AestheticsContract, type CompiledContract, type KikuManifest,
  type KikuOracleReport, type MultiRouteVerifyEntry, type MultiRouteVerifyReport,
  type OracleViolation, type ThemeId, type ViolationCode,
} from "./types.ts";

interface RawFinding {
  code: ViolationCode; severity: "error" | "warn";
  target: { selector: string; role: string | null; textPreview: string | null; sourceHint: string | null; classes: string[] };
  measured: Record<string, number | string>; cause: string;
}

interface DiscoveredWidgetDto {
  id: string; kind: string; adapter: string; isModal: boolean;
  triggerSelector: string; sourceHint: string | null; textPreview: string | null;
}

export interface VerifyOptions {
  readonly url: string; readonly viewports?: readonly string[]; readonly mode?: "route" | "component";
  readonly manifestPath?: string; readonly contract?: CompiledContract; readonly aesthetics?: Partial<AestheticsContract>;
  readonly storageStatePath?: string; readonly blockMutations?: "probe-only" | "always";
  readonly targetSelector?: string; readonly acceptBaseline?: boolean; readonly timeoutBudgetMs?: number;
}

const DEFAULT_AESTHETICS: AestheticsContract = {
  enabled: true, maxSurfaceNestingDepth: 2, maxPrimaryCtaPerViewport: 2, minHeadingBodyRatio: 1.25, maxProseLineWidthCh: 75,
};

const STATIC_FIX_ACTIONS: Readonly<Partial<Record<ViolationCode, readonly string[]>>> = {
  VIEWPORT_CLIPPING: ["Enable collision/flip positioning or constrain panel width with max-w-[calc(100vw-2rem)]"],
  ANCESTOR_CLIPPING: ["Render overlay via Portal / Top Layer (popover API) or remove overflow-hidden on clipping ancestor"],
  FOCUS_NOT_MOVED_IN: ["Move initial focus into dialog panel or first focusable control on open"],
  FOCUS_TRAP_ESCAPE: ["Use native showModal() or Base UI/Radix modal Dialog to trap Tab focus inside panel"],
  ESCAPE_NOT_CLOSED: ["Bind Escape keydown handler to close overlay and restore trigger focus"],
  FOCUS_NOT_RESTORED: ["Restore focus to the opening trigger element after closing overlay"],
  FOCUS_RING_INVISIBLE: ["Add visible focus-visible:outline-2 or focus-visible:ring-2 using contract border/accent token"],
  REDUCED_MOTION_IGNORED: ["Add @media (prefers-reduced-motion: reduce) rule setting transition-duration and animation-duration to 0ms"],
  TAP_TARGET_TOO_SMALL: ["Increase interactive hit area to at least 44x44px (minimum 24x24px) on mobile"],
  ELEMENT_OVERLAP: ["Fix layout spacing/flex-wrap/positioning so sibling text boxes do not intersect"],
  HORIZONTAL_SCROLL: ["Replace fixed pixel widths with fluid w-full/max-w-full or wrap tables in overflow-x-auto"],
  TEXT_OVERFLOW_CLIP: ["Allow text wrapping, widen container, or explicitly apply truncate / overflow-auto"],
  ANTI_HACK_REGRESSION: ["Fix the underlying UI violation instead of deleting widgets or adding data-kiku-ignore / data-allow-overflow"],
  DEEP_CARD_NESTING: ["Flatten nested cards so distinct surface nesting stays within maxSurfaceNestingDepth"],
  EXCESSIVE_PRIMARY_CTA: ["Downgrade secondary actions to ghost/secondary button variant so primary CTA stands out"],
  FLAT_TYPE_HIERARCHY: ["Increase heading font-size to satisfy minHeadingBodyRatio over body text"],
  EXCESSIVE_PROSE_MEASURE: ["Constrain prose width with max-w-prose (<= 75ch)"],
  KEYBOARD_NAV_BROKEN: ["Wire ArrowDown/ArrowUp (menu) or ArrowLeft/ArrowRight (tabs) keyboard navigation"],
};

function findCachedChromiumExecutable(): string | undefined {
  const plat = process.platform;
  const cacheDir = process.env["PLAYWRIGHT_BROWSERS_PATH"] || (
    plat === "darwin" ? join(homedir(), "Library", "Caches", "ms-playwright")
    : plat === "win32" ? join(process.env["LOCALAPPDATA"] ?? join(homedir(), "AppData", "Local"), "ms-playwright")
    : join(homedir(), ".cache", "ms-playwright")
  );
  if (existsSync(cacheDir)) {
    const entries = readdirSync(cacheDir).sort().reverse();
    const groups: [string, string[][]][] = [
      ["chromium_headless_shell-", plat === "darwin" ? [["chrome-headless-shell-mac-arm64", "chrome-headless-shell"], ["chrome-headless-shell-mac-x64", "chrome-headless-shell"]] : plat === "win32" ? [["chrome-headless-shell-win64", "chrome-headless-shell.exe"]] : [["chrome-headless-shell-linux64", "chrome-headless-shell"], ["chrome-headless-shell-linux-arm64", "chrome-headless-shell"]]],
      ["chromium-", plat === "darwin" ? [["chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"], ["chrome-mac-x64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"]] : plat === "win32" ? [["chrome-win", "chrome.exe"]] : [["chrome-linux", "chrome"]]],
    ];
    for (const [pref, rels] of groups) {
      for (const e of entries) if (e.startsWith(pref)) for (const parts of rels) { const p = join(cacheDir, e, ...parts); if (existsSync(p)) return p; }
    }
  }
  if (plat === "linux") for (const b of ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"]) if (existsSync(b)) return b;
  return undefined;
}

function parseViewport(spec: string): { width: number; height: number; label: string } {
  if (spec.includes("x")) { const [w, h] = spec.split("x").map(Number); return { width: w || 1280, height: h || 800, label: `${w || 1280}x${h || 800}` }; }
  const w = Number(spec);
  return w <= 480 ? { width: w || 375, height: 812, label: `${w || 375}x812` } : { width: w || 1280, height: 800, label: `${w || 1280}x800` };
}

function buildFixHints(code: ViolationCode, cause: string, contract?: CompiledContract, measured?: Record<string, number | string>, statePath?: readonly string[]) {
  if (code === "OVERLAY_OCCLUDED") {
    return { cause, suggestedActions: [contract ? `Use contract layer token: ${contract.layers.order.map((l) => `layer-${l}`).join(", ")}` : "Use contract layer tokens instead of raw z-index", "Ensure modal/popover Positioner sits above sticky headers"] };
  }
  if (code === "COMPUTED_CONTRAST_FAIL") {
    if (contract && measured && typeof measured["effectiveBg"] === "string") {
      try {
        const theme = statePath?.includes("theme:dark") ? "dark" : "light";
        const req = Number(measured["required"] ?? contract.visual.contrast.normalTextMin);
        const bg = parseCssColor(measured["effectiveBg"]), fg = typeof measured["color"] === "string" ? parseCssColor(measured["color"]) : null;
        const cands: { label: string; delta: number }[] = [];
        for (const [k, tm] of Object.entries(contract.visual.inks)) {
          const c = tm[theme] ?? tm["light"];
          if (!c) continue;
          const r = contrastRatio(c.rgba, bg.rgba);
          if (r >= req) cands.push({ label: `text-ink-${k} (${r}:1)`, delta: fg ? oklchDistance(fg.oklch, c.oklch) : 0 });
        }
        const ranked = cands.sort((a, b) => a.delta - b.delta).slice(0, 3).map((c) => c.label);
        if (ranked.length > 0) return { cause, suggestedActions: [`Switch text color to: ${ranked.join(", ")}`] };
      } catch { /* fallback below */ }
    }
    const toks = contract ? Object.keys(contract.visual.inks).slice(0, 3).map((k) => `text-ink-${k}`).join(", ") : "text-ink-primary";
    return { cause, suggestedActions: [`Switch text color to a higher-contrast contract ink token (${toks})`] };
  }
  return { cause, suggestedActions: [...(STATIC_FIX_ACTIONS[code] ?? [])] };
}

const stableViolationId = (code: string, selector: string, viewport: string) =>
  createHash("sha256").update(`${code}|${selector}|${viewport}`).digest("hex").slice(0, 10);
const wTarget = (w: DiscoveredWidgetDto, selector: string, role: string): RawFinding["target"] =>
  ({ selector, role, textPreview: w.textPreview, sourceHint: w.sourceHint, classes: [] });

export class KikuOracleEngine {
  private browser: Browser | null = null;
  private lastViolationsById = new Map<string, OracleViolation>();
  private lastViolationIdsByUrl = new Map<string, string[]>();

  async ensureBrowser(): Promise<Browser> {
    if (this.browser?.isConnected()) return this.browser;
    let chromium: typeof import("playwright-core").chromium;
    try { ({ chromium } = await import("playwright-core")); }
    catch (err) { throw new Error(`kiku runtime oracle requires optional peer dependency "playwright-core". Install it with: npm i -D playwright-core (${err instanceof Error ? err.message : String(err)})`); }
    this.browser = await chromium.launch({ headless: true, executablePath: findCachedChromiumExecutable(), args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"] });
    return this.browser;
  }

  async close(): Promise<void> { if (this.browser) { await this.browser.close(); this.browser = null; } }
  getCachedViolation(id: string): OracleViolation | undefined { return this.lastViolationsById.get(id); }

  async verify(options: VerifyOptions): Promise<KikuOracleReport> {
    const start = performance.now(), budgetMs = options.timeoutBudgetMs ?? 2000;
    const mode = options.mode ?? "route", blockMutations = options.blockMutations ?? "probe-only";
    const aesthetics: AestheticsContract = { ...DEFAULT_AESTHETICS, ...(options.contract?.aesthetics ?? {}), ...(options.aesthetics ?? {}) };
    const viewports = (options.viewports?.length ? options.viewports : ["1280x800", "375x812"]).map(parseViewport);

    let manifest: KikuManifest | null = null;
    if (options.manifestPath && existsSync(options.manifestPath)) {
      try { manifest = JSON.parse(readFileSync(options.manifestPath, "utf8")) as KikuManifest; } catch { manifest = null; }
    }
    let previousIds = this.lastViolationIdsByUrl.get(options.url);
    if (!previousIds && options.manifestPath) {
      const sp = join(dirname(options.manifestPath), "last-oracle.json");
      if (existsSync(sp)) {
        try { const snap = JSON.parse(readFileSync(sp, "utf8")) as { url?: string; violationIds?: string[] }; if (snap.url === options.url && Array.isArray(snap.violationIds)) previousIds = snap.violationIds; } catch {}
      }
    }

    const browser = await this.ensureBrowser(), probeStart = performance.now();
    const context = await browser.newContext({ storageState: options.storageStatePath && existsSync(options.storageStatePath) ? options.storageStatePath : undefined });
    const rawViolations: OracleViolation[] = [], blockedMutationsLog: string[] = [];
    let totalWidgets = 0, totalStatesExplored = 0, totalSuppressed = 0, totalSkippedComplexBg = 0;
    let partial = false, observedIgnoreCount = 0, observedAllowOverflowCount = 0;

    const addFinding = (f: RawFinding, viewport: string, statePath: readonly string[]) => {
      rawViolations.push({
        id: stableViolationId(f.code, f.target.selector, viewport), severity: f.severity, invariantId: VIOLATION_TO_INVARIANT[f.code],
        code: f.code, viewport, statePath, target: f.target, measured: f.measured, occurrences: 1,
        fixHint: buildFixHints(f.code, f.cause, options.contract, f.measured, statePath),
      });
    };

    const runViewport = async (vp: { width: number; height: number; label: string }, isPrimary: boolean) => {
      const page: Page = await context.newPage();
      await page.setViewportSize({ width: vp.width, height: vp.height });
      let probeBlockingActive = blockMutations === "always";
      await page.route("**/*", async (route) => {
        const m = route.request().method().toUpperCase();
        if (probeBlockingActive && m !== "GET" && m !== "HEAD" && m !== "OPTIONS") { blockedMutationsLog.push(`${m} ${route.request().url()}`); await route.fulfill({ status: 204, body: "" }); return; }
        await route.continue();
      });
      await page.addInitScript(() => {
        const OrigWS = window.WebSocket;
        window.__kikuBlockWs = false; window.__kikuPendingGets = 0; window.__kikuLastMutationTs = 0;
        window.WebSocket = class extends OrigWS { override send(d: string | ArrayBufferLike | Blob | ArrayBufferView) { if (!window.__kikuBlockWs) return super.send(d); } } as typeof WebSocket;
        const origFetch = window.fetch;
        if (origFetch) {
          window.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
            const m = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
            if (m !== "GET") return origFetch(input, init);
            window.__kikuPendingGets = (window.__kikuPendingGets ?? 0) + 1;
            try { return await origFetch(input, init); } finally { window.__kikuPendingGets = Math.max(0, (window.__kikuPendingGets ?? 1) - 1); }
          }, origFetch);
        }
        document.addEventListener("DOMContentLoaded", () => {
          window.__kikuLastMutationTs = 0;
          if (document.body) new MutationObserver(() => { window.__kikuLastMutationTs = performance.now(); }).observe(document.body, { childList: true, subtree: true, attributes: true });
        });
      });

      await page.goto(options.url, { waitUntil: "domcontentloaded", timeout: 10000 });
      if (!options.targetSelector) await page.evaluate(async () => { if (document.fonts) await document.fonts.ready; await new Promise((r) => requestAnimationFrame(() => r(null))); });
      await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
      if (!options.targetSelector) await page.evaluate(() => window.__kikuProbe.waitUntilSettled(600));

      const isMobile = vp.width <= 480;
      const normalTextMin = options.contract?.visual.contrast.normalTextMin ?? 4.5;
      const largeTextMin = options.contract?.visual.contrast.largeTextMin ?? 3.0;

      if (!options.targetSelector) {
        const b = await page.evaluate((a) => window.__kikuProbe.scanGeometry(a), { isMobile, normalTextMin, largeTextMin, mode, aesthetics });
        totalStatesExplored++; totalSuppressed += b.suppressedCount; totalSkippedComplexBg += b.skippedComplexBackgroundCount;
        if (isPrimary) { observedIgnoreCount = b.antiHackCounts.ignore; observedAllowOverflowCount = b.antiHackCounts.allowOverflow; }
        for (const f of b.findings as RawFinding[]) addFinding(f, vp.label, ["initial"]);
      }

      if (isPrimary && !options.targetSelector && options.contract) {
        const baseTheme: "light" | "dark" = options.contract.visual.defaultTheme ?? "light";
        const altTheme: "light" | "dark" = baseTheme === "dark" ? "light" : "dark";
        if (options.contract.visual.themes.includes(altTheme as ThemeId)) {
          const strat = options.contract.visual.themeSwitchStrategy;
          let prev = { hadClass: false, old: null as string | null };
          if (strat === "media") await page.emulateMedia({ colorScheme: altTheme });
          else prev = await page.evaluate(({ s, t }) => {
            const r = document.documentElement;
            if (s === "data-theme") { const old = r.getAttribute("data-theme"); r.setAttribute("data-theme", t); return { hadClass: false, old }; }
            const had = r.classList.contains(t); r.classList.add(t); return { hadClass: had, old: null };
          }, { s: strat, t: altTheme });
          const alt = await page.evaluate((a) => window.__kikuProbe.scanGeometry(a), { isMobile, normalTextMin, largeTextMin, contrastOnly: true });
          for (const f of alt.findings as RawFinding[]) addFinding(f, vp.label, ["initial", `theme:${altTheme}`]);
          if (strat === "media") await page.emulateMedia({ colorScheme: baseTheme });
          else await page.evaluate(({ s, t, p }) => {
            const r = document.documentElement;
            if (s === "data-theme") p.old === null ? r.removeAttribute("data-theme") : r.setAttribute("data-theme", p.old);
            else if (!p.hadClass) r.classList.remove(t);
          }, { s: strat, t: altTheme, p: prev });
        }
      }

      if (isPrimary && !options.targetSelector) {
        const preMap = await page.evaluate(() => window.__kikuProbe.listFocusablePreFocus()), checked = new Set<string>();
        for (let i = 0; i < Math.min(Object.keys(preMap).length, 15); i++) {
          if (performance.now() - probeStart > budgetMs) { partial = true; break; }
          await page.keyboard.press("Tab");
          const after = await page.evaluate(() => window.__kikuProbe.captureActiveFocusVisual());
          if (!after || checked.has(after.selector)) continue;
          checked.add(after.selector);
          if (preMap[after.selector] && preMap[after.selector] === after.sig) {
            addFinding({ code: "FOCUS_RING_INVISIBLE", severity: "error", target: after.meta, measured: { visualStyleDiff: 0 }, cause: "Keyboard Tab focus produces no visible style change on element" }, vp.label, ["initial", `Tab(${i + 1})`]);
          }
        }
        await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
      }

      let widgets = await page.evaluate(() => window.__kikuProbe.discoverWidgets());
      if (options.targetSelector) {
        const matched = await page.evaluate((sel) => document.querySelector(sel)?.getAttribute("data-kiku-wid") ?? null, options.targetSelector);
        widgets = matched ? widgets.filter((w) => w.id === matched) : [];
      }
      if (isPrimary) totalWidgets = widgets.length;

      probeBlockingActive = true;
      await page.evaluate(() => { window.__kikuBlockWs = true; });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const nextFrame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));

      const probeWidgetList = async (list: DiscoveredWidgetDto[], prefixPath: readonly string[], depth: number) => {
        for (const w of list) {
          if (performance.now() - probeStart > budgetMs) { partial = true; break; }
          const statePath = [...prefixPath, `click(${w.triggerSelector})`], urlBefore = page.url();
          const preTab = w.kind === "tabs" ? await page.evaluate((s) => window.__kikuProbe.getTabSelectionState(s), w.triggerSelector) : null;
          const ensureProbe = async () => {
            if (page.url() !== urlBefore) {
              try { await page.goto(urlBefore, { waitUntil: "domcontentloaded", timeout: 5000 }); await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT }); await page.evaluate(() => { window.__kikuBlockWs = true; window.__kikuProbe?.discoverWidgets(); }); } catch {}
              return false;
            }
            if (!(await page.evaluate(() => Boolean(window.__kikuProbe)).catch(() => false))) {
              try { await page.waitForLoadState("domcontentloaded", { timeout: 3000 }).catch(() => {}); await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT }); await page.evaluate(() => { window.__kikuBlockWs = true; window.__kikuProbe?.discoverWidgets(); }); } catch {}
              return false;
            }
            return true;
          };

          try { await page.locator(w.triggerSelector).first().click({ timeout: 500 }); } catch { continue; }
          try { await nextFrame(); } catch { await ensureProbe(); continue; }
          totalStatesExplored++;
          if (!(await ensureProbe())) continue;

          if (w.kind === "tabs" && preTab && preTab.tabCount >= 2 && isPrimary) {
            const bef = await page.evaluate((s) => window.__kikuProbe.getTabSelectionState(s), w.triggerSelector);
            await page.keyboard.press("ArrowRight"); await nextFrame();
            const aft = await page.evaluate((s) => window.__kikuProbe.getTabSelectionState(s), w.triggerSelector);
            if (bef.selectedSig === aft.selectedSig) addFinding({ code: "KEYBOARD_NAV_BROKEN", severity: "error", target: wTarget(w, w.triggerSelector, "tab"), measured: { key: "ArrowRight", tabCount: preTab.tabCount }, cause: "ArrowRight on tablist did not change aria-selected tab" }, vp.label, [...statePath, "ArrowRight"]);
          }

          const insp = await page.evaluate(({ s, a, k, m }) => window.__kikuProbe.inspectOpenPanel(s, a, k, m), { s: w.triggerSelector, a: w.adapter, k: w.kind, m: isMobile });
          if (insp.open) {
            for (const f of insp.findings) addFinding(f, vp.label, statePath);
            if (w.kind === "menu" && isPrimary) {
              const bHi = await page.evaluate(({ s, a, k }) => window.__kikuProbe.getMenuHighlightState(s, a, k), { s: w.triggerSelector, a: w.adapter, k: w.kind });
              if (bHi.panelFound && bHi.itemCount >= 2) {
                await page.keyboard.press("ArrowDown"); await nextFrame();
                const aHi = await page.evaluate(({ s, a, k }) => window.__kikuProbe.getMenuHighlightState(s, a, k), { s: w.triggerSelector, a: w.adapter, k: w.kind });
                if (bHi.sig === aHi.sig) addFinding({ code: "KEYBOARD_NAV_BROKEN", severity: "error", target: wTarget(w, insp.panelSelector ?? w.triggerSelector, "menu"), measured: { key: "ArrowDown", itemCount: bHi.itemCount }, cause: "ArrowDown on open menu did not move highlight or focus" }, vp.label, [...statePath, "ArrowDown"]);
              }
            }
            if (w.kind === "dialog" && insp.panelSelector) {
              if (!insp.focusInsidePanel) addFinding({ code: "FOCUS_NOT_MOVED_IN", severity: "error", target: wTarget(w, insp.panelSelector, "dialog"), measured: { focusInsidePanel: 0 }, cause: "Focus did not move inside opened dialog panel" }, vp.label, statePath);
              if (w.isModal) {
                const tabs = Math.min(insp.focusableCount + 2, 6);
                let escaped = false;
                for (let t = 0; t < tabs; t++) { await page.keyboard.press("Tab"); if (!(await page.evaluate((ps) => window.__kikuProbe.isFocusInside(ps), insp.panelSelector))) { escaped = true; break; } }
                if (escaped) addFinding({ code: "FOCUS_TRAP_ESCAPE", severity: "error", target: wTarget(w, insp.panelSelector, "dialog"), measured: { tabPresses: tabs }, cause: "Tab navigation escaped modal dialog focus trap" }, vp.label, [...statePath, "Tab"]);
              }
              if (depth < 2) {
                const nested = (await page.evaluate((ps) => window.__kikuProbe.discoverWidgets(ps), insp.panelSelector)).filter((nw) => nw.kind === "popover" || nw.kind === "menu");
                if (nested.length > 0) await probeWidgetList(nested.slice(0, 3), statePath, depth + 1);
              }
            }
            if (w.kind === "dialog" || w.kind === "popover" || w.kind === "menu") {
              await page.keyboard.press("Escape"); await nextFrame();
              let stillOpen = await page.evaluate(({ s, a, k }) => window.__kikuProbe.isStillOpen(s, a, k), { s: w.triggerSelector, a: w.adapter, k: w.kind });
              if (stillOpen) {
                addFinding({ code: "ESCAPE_NOT_CLOSED", severity: "error", target: wTarget(w, insp.panelSelector ?? w.triggerSelector, w.kind), measured: { stillOpenAfterEscape: 1 }, cause: "Pressing Escape did not close opened overlay" }, vp.label, [...statePath, "Escape"]);
                const closeSel = await page.evaluate(({ ps, ts }) => window.__kikuProbe.getFallbackCloseSelector(ps, ts), { ps: insp.panelSelector, ts: w.triggerSelector });
                if (closeSel) try { await page.locator(closeSel).first().click({ timeout: 300 }); } catch {}
                stillOpen = await page.evaluate(({ s, a, k }) => window.__kikuProbe.isStillOpen(s, a, k), { s: w.triggerSelector, a: w.adapter, k: w.kind });
                if (stillOpen) try { await page.mouse.click(2, 2); } catch {}
              } else if (!(await page.evaluate((s) => window.__kikuProbe.isFocusOnTrigger(s), w.triggerSelector))) {
                addFinding({ code: "FOCUS_NOT_RESTORED", severity: "error", target: wTarget(w, w.triggerSelector, w.kind), measured: { focusRestored: 0 }, cause: "Closing overlay with Escape did not restore focus to trigger" }, vp.label, [...statePath, "Escape"]);
              }
            }
          }
          if (page.url() !== urlBefore) { await page.goto(urlBefore, { waitUntil: "domcontentloaded", timeout: 5000 }); await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT }); }
        }
      };

      await probeWidgetList(widgets, [], 1);
      await page.close();
    };

    try { await Promise.all(viewports.map((vp, idx) => runViewport(vp, idx === 0))); } finally { await context.close(); }

    const manifestWidgetsExpected = manifest ? manifest.antiHackBaseline.widgetCount : null;
    if (manifest && !options.targetSelector && !options.acceptBaseline) {
      const b = manifest.antiHackBaseline;
      const docT = (selector: string) => ({ selector, role: "document", textPreview: null, sourceHint: options.manifestPath ?? null, classes: [] });
      if (observedIgnoreCount > b.kikuIgnoreCount) addFinding({ code: "ANTI_HACK_REGRESSION", severity: "error", target: docT("[data-kiku-ignore]"), measured: { previous: b.kikuIgnoreCount, current: observedIgnoreCount }, cause: `DOM [data-kiku-ignore] count increased from ${b.kikuIgnoreCount} to ${observedIgnoreCount}` }, viewports[0]!.label, ["baseline-check"]);
      if (observedAllowOverflowCount > b.allowOverflowCount) addFinding({ code: "ANTI_HACK_REGRESSION", severity: "error", target: docT("[data-allow-overflow]"), measured: { previous: b.allowOverflowCount, current: observedAllowOverflowCount }, cause: `DOM [data-allow-overflow] count increased from ${b.allowOverflowCount} to ${observedAllowOverflowCount}` }, viewports[0]!.label, ["baseline-check"]);
      if (b.widgetCount > 0 && totalWidgets === 0) addFinding({ code: "ANTI_HACK_REGRESSION", severity: "error", target: docT("document"), measured: { expectedWidgets: b.widgetCount, discoveredWidgets: totalWidgets }, cause: `Expected interactive widgets from manifest (${b.widgetCount}) disappeared from live DOM` }, viewports[0]!.label, ["baseline-check"]);
    }

    const deduped = new Map<string, OracleViolation>();
    for (const v of rawViolations) {
      const key = `${v.code}|${v.target.selector}`, ex = deduped.get(key);
      if (ex) { const vps = new Set(ex.viewport.split(",")); vps.add(v.viewport); deduped.set(key, { ...ex, viewport: Array.from(vps).join(","), occurrences: ex.occurrences + 1 }); }
      else deduped.set(key, v);
    }
    const allDeduped = Array.from(deduped.values()).sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1));
    const firstPerCode: OracleViolation[] = [], overflowPool: OracleViolation[] = [], seenCodes = new Set<string>();
    for (const v of allDeduped) { if (!seenCodes.has(v.code)) { seenCodes.add(v.code); firstPerCode.push(v); } else overflowPool.push(v); }

    const sortedViolations: OracleViolation[] = [];
    let approxChars = this.lastViolationIdsByUrl.has(options.url) ? 400 : 250;
    for (const v of [...firstPerCode, ...overflowPool].slice(0, 20)) {
      const compact: OracleViolation = {
        ...v,
        target: { ...v.target, textPreview: v.target.textPreview ? v.target.textPreview.slice(0, 16) : null, classes: v.target.classes.slice(0, 3) },
        fixHint: { cause: v.fixHint.cause.slice(0, 42), suggestedActions: v.fixHint.suggestedActions.slice(0, 1).map((a) => a.slice(0, 56)) },
      };
      const sz = JSON.stringify(compact).length + 1;
      if (sortedViolations.length > 0 && approxChars + sz > 7880) break;
      approxChars += sz; sortedViolations.push(compact);
    }

    for (const v of sortedViolations) this.lastViolationsById.set(v.id, v);
    const currentIds = sortedViolations.map((v) => v.id);
    this.lastViolationIdsByUrl.set(options.url, currentIds);
    const delta = previousIds ? { fixed: previousIds.filter((id) => !currentIds.includes(id)), remaining: currentIds.filter((id) => previousIds.includes(id)), newlyIntroduced: currentIds.filter((id) => !previousIds.includes(id)) } : undefined;
    const errorCount = sortedViolations.filter((v) => v.severity === "error").length;

    if (options.manifestPath) {
      try {
        const sp = join(dirname(options.manifestPath), "last-oracle.json");
        mkdirSync(dirname(sp), { recursive: true });
        writeFileSync(sp, JSON.stringify({ url: options.url, widgetsDiscovered: totalWidgets, blockedMutationsCount: blockedMutationsLog.length, errorCount, violationIds: currentIds }, null, 2));
      } catch {}
    }

    return {
      schemaVersion: "1.0", url: options.url, mode, durationMs: Number((performance.now() - start).toFixed(2)), partial,
      summary: { passed: errorCount === 0, errorCount, warningCount: sortedViolations.length - errorCount, widgetsDiscovered: totalWidgets, manifestWidgetsExpected, statesExplored: totalStatesExplored, suppressedCount: totalSuppressed, skippedComplexBackgroundCount: totalSkippedComplexBg },
      violations: sortedViolations, ...(delta ? { delta } : {}),
    };
  }

  async verifyRoutes(baseUrl: string, routes: readonly string[], options?: Omit<VerifyOptions, "url">): Promise<MultiRouteVerifyReport> {
    const start = performance.now();
    await this.ensureBrowser();
    const list = routes.length > 0 ? routes : ["/"], normBase = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
    const resolved = list.map((raw) => {
      const route = raw.trim() || "/";
      return { route, url: /^https?:\/\//i.test(route) ? route : new URL(route, route.startsWith("/") ? baseUrl : normBase).toString() };
    });
    const entries: MultiRouteVerifyEntry[] = new Array(resolved.length);
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(3, resolved.length) }, async () => {
      while (cursor < resolved.length) { const i = cursor++; entries[i] = { ...resolved[i]!, report: await this.verify({ ...options, url: resolved[i]!.url }) }; }
    }));
    let routesFailed = 0, totalErrors = 0, totalWarnings = 0, totalWidgetsDiscovered = 0;
    for (const e of entries) {
      if (!e.report.summary.passed) routesFailed++;
      totalErrors += e.report.summary.errorCount; totalWarnings += e.report.summary.warningCount; totalWidgetsDiscovered += e.report.summary.widgetsDiscovered;
    }
    return {
      schemaVersion: "1.0", baseUrl, durationMs: Number((performance.now() - start).toFixed(2)),
      summary: { passed: routesFailed === 0 && totalErrors === 0, routesChecked: entries.length, routesFailed, totalErrors, totalWarnings, totalWidgetsDiscovered },
      routes: entries,
    };
  }
}

declare global {
  interface Window {
    __kikuBlockWs?: boolean; __kikuPendingGets?: number; __kikuLastMutationTs?: number;
    __kikuProbe: {
      waitUntilSettled: (maxMs?: number) => Promise<{ settled: boolean; waitedMs: number }>;
      scanGeometry: (opts: { rootSelector?: string; isMobile?: boolean; normalTextMin?: number; largeTextMin?: number; contrastOnly?: boolean; mode?: "route" | "component"; aesthetics?: AestheticsContract }) => { findings: RawFinding[]; suppressedCount: number; skippedComplexBackgroundCount: number; antiHackCounts: { ignore: number; allowOverflow: number } };
      discoverWidgets: (rootSelector?: string) => DiscoveredWidgetDto[];
      inspectOpenPanel: (triggerSelector: string, adapter: string, kind: string, isMobile: boolean) => { open: boolean; findings: RawFinding[]; panelSelector: string | null; focusInsidePanel: boolean; focusableCount: number };
      getMenuHighlightState: (triggerSelector: string, adapter: string, kind: string) => { panelFound: boolean; itemCount: number; sig: string };
      getTabSelectionState: (triggerSelector: string) => { tabCount: number; selectedSig: string };
      getFallbackCloseSelector: (panelSelector: string | null, triggerSelector: string) => string | null;
      isFocusInside: (panelSelector: string) => boolean;
      isFocusOnTrigger: (triggerSelector: string) => boolean;
      isStillOpen: (triggerSelector: string, adapter: string, kind: string) => boolean;
      captureActiveFocusVisual: () => { selector: string; meta: RawFinding["target"]; sig: string } | null;
      listFocusablePreFocus: () => Record<string, string>;
    };
  }
}
