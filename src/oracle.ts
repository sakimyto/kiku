import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { BROWSER_PROBE_SCRIPT } from "./browser-probe.ts";
import {
  VIOLATION_TO_INVARIANT,
  type CompiledContract,
  type KikuManifest,
  type KikuOracleReport,
  type OracleViolation,
  type ViolationCode,
} from "./types.ts";

interface RawFinding {
  code: ViolationCode;
  severity: "error" | "warn";
  target: {
    selector: string;
    role: string | null;
    textPreview: string | null;
    sourceHint: string | null;
    classes: string[];
  };
  measured: Record<string, number | string>;
  cause: string;
}

interface DiscoveredWidgetDto {
  id: string;
  kind: string;
  adapter: string;
  isModal: boolean;
  triggerSelector: string;
  sourceHint: string | null;
  textPreview: string | null;
}

export interface VerifyOptions {
  readonly url: string;
  readonly viewports?: readonly string[];
  readonly mode?: "route" | "component";
  readonly manifestPath?: string;
  readonly contract?: CompiledContract;
  readonly storageStatePath?: string;
  readonly blockMutations?: "probe-only" | "always";
  readonly targetSelector?: string;
  readonly acceptBaseline?: boolean;
  readonly timeoutBudgetMs?: number;
}

function findCachedChromiumExecutable(): string | undefined {
  const cacheDir = join(homedir(), "Library", "Caches", "ms-playwright");
  if (!existsSync(cacheDir)) return undefined;

  const entries = readdirSync(cacheDir).sort().reverse();
  for (const entry of entries) {
    if (entry.startsWith("chromium_headless_shell-")) {
      const candidate = join(
        cacheDir,
        entry,
        "chrome-headless-shell-mac-arm64",
        "chrome-headless-shell"
      );
      if (existsSync(candidate)) return candidate;
    }
  }
  for (const entry of entries) {
    if (entry.startsWith("chromium-")) {
      const candidate = join(
        cacheDir,
        entry,
        "chrome-mac-arm64",
        "Google Chrome for Testing.app",
        "Contents",
        "MacOS",
        "Google Chrome for Testing"
      );
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

function parseViewport(spec: string): { width: number; height: number; label: string } {
  if (spec.includes("x")) {
    const [w, h] = spec.split("x").map(Number);
    return { width: w || 1280, height: h || 800, label: `${w || 1280}x${h || 800}` };
  }
  const w = Number(spec);
  if (w <= 480) return { width: w || 375, height: 812, label: `${w || 375}x812` };
  return { width: w || 1280, height: 800, label: `${w || 1280}x800` };
}

function buildFixHints(
  code: ViolationCode,
  cause: string,
  contract?: CompiledContract
): { cause: string; suggestedActions: string[] } {
  const layerHint = contract
    ? `Use contract layer token: ${contract.layers.order.map((l) => `layer-${l}`).join(", ")}`
    : "Use contract layer tokens instead of raw z-index";

  switch (code) {
    case "VIEWPORT_CLIPPING":
      return {
        cause,
        suggestedActions: [
          "Enable collision/flip positioning or constrain panel width with max-w-[calc(100vw-2rem)]",
        ],
      };
    case "ANCESTOR_CLIPPING":
      return {
        cause,
        suggestedActions: [
          "Render overlay via Portal / Top Layer (popover API) or remove overflow-hidden on clipping ancestor",
        ],
      };
    case "OVERLAY_OCCLUDED":
      return {
        cause,
        suggestedActions: [layerHint, "Ensure modal/popover Positioner sits above sticky headers"],
      };
    case "FOCUS_NOT_MOVED_IN":
      return {
        cause,
        suggestedActions: ["Move initial focus into dialog panel or first focusable control on open"],
      };
    case "FOCUS_TRAP_ESCAPE":
      return {
        cause,
        suggestedActions: [
          "Use native showModal() or Base UI/Radix modal Dialog to trap Tab focus inside panel",
        ],
      };
    case "ESCAPE_NOT_CLOSED":
      return {
        cause,
        suggestedActions: ["Bind Escape keydown handler to close overlay and restore trigger focus"],
      };
    case "FOCUS_NOT_RESTORED":
      return {
        cause,
        suggestedActions: ["Restore focus to the opening trigger element after closing overlay"],
      };
    case "FOCUS_RING_INVISIBLE":
      return {
        cause,
        suggestedActions: [
          "Add visible focus-visible:outline-2 or focus-visible:ring-2 using contract border/accent token",
        ],
      };
    case "REDUCED_MOTION_IGNORED":
      return {
        cause,
        suggestedActions: [
          "Add @media (prefers-reduced-motion: reduce) rule setting transition-duration and animation-duration to 0ms",
        ],
      };
    case "TAP_TARGET_TOO_SMALL":
      return {
        cause,
        suggestedActions: ["Increase interactive hit area to at least 44x44px (minimum 24x24px) on mobile"],
      };
    case "COMPUTED_CONTRAST_FAIL": {
      const inkTokens = contract
        ? Object.keys(contract.visual.inks)
            .slice(0, 3)
            .map((k) => `text-ink-${k}`)
            .join(", ")
        : "text-ink-primary";
      return {
        cause,
        suggestedActions: [`Switch text color to a higher-contrast contract ink token (${inkTokens})`],
      };
    }
    case "ELEMENT_OVERLAP":
      return {
        cause,
        suggestedActions: ["Fix layout spacing/flex-wrap/positioning so sibling text boxes do not intersect"],
      };
    case "HORIZONTAL_SCROLL":
      return {
        cause,
        suggestedActions: ["Replace fixed pixel widths with fluid w-full/max-w-full or wrap tables in overflow-x-auto"],
      };
    case "TEXT_OVERFLOW_CLIP":
      return {
        cause,
        suggestedActions: ["Allow text wrapping, widen container, or explicitly apply truncate / overflow-auto"],
      };
    case "ANTI_HACK_REGRESSION":
      return {
        cause,
        suggestedActions: [
          "Fix the underlying UI violation instead of deleting widgets or adding data-kiku-ignore / data-allow-overflow",
        ],
      };
  }
}

function stableViolationId(code: string, selector: string, viewport: string): string {
  return createHash("sha256")
    .update(`${code}|${selector}|${viewport}`)
    .digest("hex")
    .slice(0, 10);
}

export class KikuOracleEngine {
  private browser: Browser | null = null;
  private lastViolationsById = new Map<string, OracleViolation>();

  async ensureBrowser(): Promise<Browser> {
    if (this.browser && this.browser.isConnected()) return this.browser;
    const executablePath = findCachedChromiumExecutable();
    this.browser = await chromium.launch({
      headless: true,
      executablePath,
      args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
    });
    return this.browser;
  }

  async close(): Promise<void> {
    if (this.browser) {
      await this.browser.close();
      this.browser = null;
    }
  }

  getCachedViolation(id: string): OracleViolation | undefined {
    return this.lastViolationsById.get(id);
  }

  async verify(options: VerifyOptions): Promise<KikuOracleReport> {
    const start = performance.now();
    const budgetMs = options.timeoutBudgetMs ?? 2000;
    const mode = options.mode ?? "route";
    const blockMutations = options.blockMutations ?? "probe-only";
    const viewports = (options.viewports && options.viewports.length > 0
      ? options.viewports
      : ["1280x800", "375x812"]
    ).map(parseViewport);

    let manifest: KikuManifest | null = null;
    if (options.manifestPath && existsSync(options.manifestPath)) {
      try {
        manifest = JSON.parse(readFileSync(options.manifestPath, "utf8")) as KikuManifest;
      } catch {
        manifest = null;
      }
    }

    const browser = await this.ensureBrowser();
    const context = await browser.newContext({
      storageState:
        options.storageStatePath && existsSync(options.storageStatePath)
          ? options.storageStatePath
          : undefined,
    });

    const rawViolations: OracleViolation[] = [];
    let totalWidgets = 0;
    let totalStatesExplored = 0;
    let totalSuppressed = 0;
    let totalSkippedComplexBg = 0;
    let partial = false;
    let observedIgnoreCount = 0;
    let observedAllowOverflowCount = 0;
    const blockedMutationsLog: string[] = [];

    const addFinding = (
      f: RawFinding,
      viewport: string,
      statePath: readonly string[]
    ) => {
      const id = stableViolationId(f.code, f.target.selector, viewport);
      const v: OracleViolation = {
        id,
        severity: f.severity,
        invariantId: VIOLATION_TO_INVARIANT[f.code],
        code: f.code,
        viewport,
        statePath,
        target: f.target,
        measured: f.measured,
        occurrences: 1,
        fixHint: buildFixHints(f.code, f.cause, options.contract),
      };
      rawViolations.push(v);
    };

    const runViewport = async (vp: { width: number; height: number; label: string }, isPrimary: boolean) => {
      const page: Page = await context.newPage();
      await page.setViewportSize({ width: vp.width, height: vp.height });

      let probeBlockingActive = blockMutations === "always";

      await page.route("**/*", async (route) => {
        const req = route.request();
        const method = req.method().toUpperCase();
        if (probeBlockingActive && method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
          blockedMutationsLog.push(`${method} ${req.url()}`);
          await route.fulfill({ status: 204, body: "" });
          return;
        }
        await route.continue();
      });

      // Block outgoing WebSocket sends during active probe phase
      await page.addInitScript(() => {
        const OrigWS = window.WebSocket;
        window.__kikuBlockWs = false;
        window.WebSocket = class extends OrigWS {
          override send(data: string | ArrayBufferLike | Blob | ArrayBufferView) {
            if (window.__kikuBlockWs) return;
            return super.send(data);
          }
        } as typeof WebSocket;
      });

      await page.goto(options.url, { waitUntil: "domcontentloaded", timeout: 10000 });
      await page.evaluate(async () => {
        if (document.fonts) await document.fonts.ready;
        await new Promise((r) => requestAnimationFrame(() => r(null)));
      });
      await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });

      const isMobile = vp.width <= 480;

      // Phase 0: Initial baseline geometry, contrast, tap targets
      const baseline = await page.evaluate(
        ({ isMobile, normalTextMin, largeTextMin }) => {
          return window.__kikuProbe.scanGeometry({ isMobile, normalTextMin, largeTextMin });
        },
        {
          isMobile,
          normalTextMin: options.contract?.visual.contrast.normalTextMin ?? 4.5,
          largeTextMin: options.contract?.visual.contrast.largeTextMin ?? 3.0,
        }
      );

      totalStatesExplored++;
      totalSuppressed += baseline.suppressedCount;
      totalSkippedComplexBg += baseline.skippedComplexBackgroundCount;
      if (isPrimary) {
        observedIgnoreCount = baseline.antiHackCounts.ignore;
        observedAllowOverflowCount = baseline.antiHackCounts.allowOverflow;
      }

      for (const f of baseline.findings as RawFinding[]) {
        addFinding(f, vp.label, ["initial"]);
      }

      // Phase 0b: Focus-visible keyboard ring check (primary viewport only to preserve latency budget)
      if (isPrimary && !options.targetSelector) {
        const preFocusMap = (await page.evaluate(() =>
          window.__kikuProbe.listFocusablePreFocus()
        )) as Record<string, string>;
        const focusCount = Math.min(Object.keys(preFocusMap).length, 15);
        const checkedSelectors = new Set<string>();
        for (let i = 0; i < focusCount; i++) {
          if (performance.now() - start > budgetMs) {
            partial = true;
            break;
          }
          await page.keyboard.press("Tab");
          const after = (await page.evaluate(() =>
            window.__kikuProbe.captureActiveFocusVisual()
          )) as { selector: string; meta: RawFinding["target"]; sig: string } | null;
          if (!after || checkedSelectors.has(after.selector)) continue;
          checkedSelectors.add(after.selector);
          const beforeSig = preFocusMap[after.selector];
          if (beforeSig && beforeSig === after.sig) {
            addFinding(
              {
                code: "FOCUS_RING_INVISIBLE",
                severity: "error",
                target: after.meta,
                measured: { visualStyleDiff: 0 },
                cause: "Keyboard Tab focus produces no visible style change on element",
              },
              vp.label,
              ["initial", `Tab(${i + 1})`]
            );
          }
        }
        // Reset focus away before widget clicks
        await page.evaluate(() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        });
      }

      // Phase 1: Widget discovery
      let widgets = (await page.evaluate(() =>
        window.__kikuProbe.discoverWidgets()
      )) as DiscoveredWidgetDto[];

      if (options.targetSelector) {
        const matched = await page.evaluate((sel) => {
          const el = document.querySelector(sel);
          return el?.getAttribute("data-kiku-wid") ?? null;
        }, options.targetSelector);
        widgets = matched ? widgets.filter((w) => w.id === matched) : [];
      }

      if (isPrimary) totalWidgets = widgets.length;

      // Phase 2: Enable probe-only mutation blocking + reducedMotion: "reduce"
      probeBlockingActive = true;
      await page.evaluate(() => {
        window.__kikuBlockWs = true;
      });
      await page.emulateMedia({ reducedMotion: "reduce" });

      const probeWidgetList = async (
        list: DiscoveredWidgetDto[],
        prefixPath: readonly string[],
        depth: number
      ) => {
        for (const w of list) {
          if (performance.now() - start > budgetMs) {
            partial = true;
            break;
          }

          const stepLabel = `click(${w.triggerSelector})`;
          const statePath = [...prefixPath, stepLabel];
          const urlBefore = page.url();

          try {
            await page.locator(w.triggerSelector).first().click({ timeout: 500 });
          } catch {
            continue;
          }
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
          totalStatesExplored++;

          const inspection = (await page.evaluate(
            ({ sel, adapter, kind, isMobile }) =>
              window.__kikuProbe.inspectOpenPanel(sel, adapter, kind, isMobile),
            { sel: w.triggerSelector, adapter: w.adapter, kind: w.kind, isMobile }
          )) as {
            open: boolean;
            findings: RawFinding[];
            panelSelector: string | null;
            focusInsidePanel: boolean;
            focusableCount: number;
          };

          if (inspection.open) {
            for (const f of inspection.findings) {
              addFinding(f, vp.label, statePath);
            }

            if (w.kind === "dialog" && inspection.panelSelector) {
              if (!inspection.focusInsidePanel) {
                addFinding(
                  {
                    code: "FOCUS_NOT_MOVED_IN",
                    severity: "error",
                    target: {
                      selector: inspection.panelSelector,
                      role: "dialog",
                      textPreview: w.textPreview,
                      sourceHint: w.sourceHint,
                      classes: [],
                    },
                    measured: { focusInsidePanel: 0 },
                    cause: "Focus did not move inside opened dialog panel",
                  },
                  vp.label,
                  statePath
                );
              }

              if (w.isModal) {
                const tabs = Math.min(inspection.focusableCount + 2, 6);
                let escaped = false;
                for (let t = 0; t < tabs; t++) {
                  await page.keyboard.press("Tab");
                  const inside = await page.evaluate(
                    (ps) => window.__kikuProbe.isFocusInside(ps),
                    inspection.panelSelector
                  );
                  if (!inside) {
                    escaped = true;
                    break;
                  }
                }
                if (escaped) {
                  addFinding(
                    {
                      code: "FOCUS_TRAP_ESCAPE",
                      severity: "error",
                      target: {
                        selector: inspection.panelSelector,
                        role: "dialog",
                        textPreview: w.textPreview,
                        sourceHint: w.sourceHint,
                        classes: [],
                      },
                      measured: { tabPresses: tabs },
                      cause: "Tab navigation escaped modal dialog focus trap",
                    },
                    vp.label,
                    [...statePath, "Tab"]
                  );
                }
              }

              // Nested depth 2: popover/menu inside open dialog
              if (depth < 2 && inspection.panelSelector) {
                const nested = (await page.evaluate(
                  (ps) => window.__kikuProbe.discoverWidgets(ps),
                  inspection.panelSelector
                )) as DiscoveredWidgetDto[];
                const overlayNested = nested.filter(
                  (nw) => nw.kind === "popover" || nw.kind === "menu"
                );
                if (overlayNested.length > 0) {
                  await probeWidgetList(overlayNested.slice(0, 3), statePath, depth + 1);
                }
              }
            }

            // Close via Escape for overlay widgets
            if (w.kind === "dialog" || w.kind === "popover" || w.kind === "menu") {
              await page.keyboard.press("Escape");
              await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));

              const stillOpen = await page.evaluate(
                ({ sel, adapter, kind }) =>
                  window.__kikuProbe.isStillOpen(sel, adapter, kind),
                { sel: w.triggerSelector, adapter: w.adapter, kind: w.kind }
              );

              if (stillOpen) {
                addFinding(
                  {
                    code: "ESCAPE_NOT_CLOSED",
                    severity: "error",
                    target: {
                      selector: inspection.panelSelector ?? w.triggerSelector,
                      role: w.kind,
                      textPreview: w.textPreview,
                      sourceHint: w.sourceHint,
                      classes: [],
                    },
                    measured: { stillOpenAfterEscape: 1 },
                    cause: "Pressing Escape did not close opened overlay",
                  },
                  vp.label,
                  [...statePath, "Escape"]
                );
                // Force cleanup by clicking trigger or backdrop if possible
                try {
                  await page.mouse.click(2, 2);
                } catch {}
              } else {
                const restored = await page.evaluate(
                  (sel) => window.__kikuProbe.isFocusOnTrigger(sel),
                  w.triggerSelector
                );
                if (!restored) {
                  addFinding(
                    {
                      code: "FOCUS_NOT_RESTORED",
                      severity: "error",
                      target: {
                        selector: w.triggerSelector,
                        role: w.kind,
                        textPreview: w.textPreview,
                        sourceHint: w.sourceHint,
                        classes: [],
                      },
                      measured: { focusRestored: 0 },
                      cause: "Closing overlay with Escape did not restore focus to trigger",
                    },
                    vp.label,
                    [...statePath, "Escape"]
                  );
                }
              }
            }
          }

          if (page.url() !== urlBefore) {
            await page.goto(urlBefore, { waitUntil: "domcontentloaded", timeout: 5000 });
            await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
          }
        }
      };

      await probeWidgetList(widgets, [], 1);
      await page.close();
    };

    try {
      await Promise.all(viewports.map((vp, idx) => runViewport(vp, idx === 0)));
    } finally {
      await context.close();
    }

    // Anti-hack regression check against manifest baseline (route mode without single-target filter)
    const manifestWidgetsExpected = manifest ? manifest.antiHackBaseline.widgetCount : null;
    if (manifest && !options.targetSelector && !options.acceptBaseline) {
      const b = manifest.antiHackBaseline;
      if (observedIgnoreCount > b.kikuIgnoreCount) {
        addFinding(
          {
            code: "ANTI_HACK_REGRESSION",
            severity: "error",
            target: {
              selector: "[data-kiku-ignore]",
              role: "document",
              textPreview: null,
              sourceHint: options.manifestPath ?? null,
              classes: [],
            },
            measured: { previous: b.kikuIgnoreCount, current: observedIgnoreCount },
            cause: `DOM [data-kiku-ignore] count increased from ${b.kikuIgnoreCount} to ${observedIgnoreCount}`,
          },
          viewports[0]!.label,
          ["baseline-check"]
        );
      }
      if (observedAllowOverflowCount > b.allowOverflowCount) {
        addFinding(
          {
            code: "ANTI_HACK_REGRESSION",
            severity: "error",
            target: {
              selector: "[data-allow-overflow]",
              role: "document",
              textPreview: null,
              sourceHint: options.manifestPath ?? null,
              classes: [],
            },
            measured: { previous: b.allowOverflowCount, current: observedAllowOverflowCount },
            cause: `DOM [data-allow-overflow] count increased from ${b.allowOverflowCount} to ${observedAllowOverflowCount}`,
          },
          viewports[0]!.label,
          ["baseline-check"]
        );
      }
      if (b.widgetCount > 0 && totalWidgets === 0) {
        addFinding(
          {
            code: "ANTI_HACK_REGRESSION",
            severity: "error",
            target: {
              selector: "document",
              role: "document",
              textPreview: null,
              sourceHint: options.manifestPath ?? null,
              classes: [],
            },
            measured: { expectedWidgets: b.widgetCount, discoveredWidgets: totalWidgets },
            cause: `Expected interactive widgets from manifest (${b.widgetCount}) disappeared from live DOM`,
          },
          viewports[0]!.label,
          ["baseline-check"]
        );
      }
    }

    // Deduplicate identical violations across viewports (same code + selector)
    const deduped = new Map<string, OracleViolation>();
    for (const v of rawViolations) {
      const dedupKey = `${v.code}|${v.target.selector}`;
      const existing = deduped.get(dedupKey);
      if (existing) {
        const vpSet = new Set(existing.viewport.split(","));
        vpSet.add(v.viewport);
        deduped.set(dedupKey, {
          ...existing,
          viewport: Array.from(vpSet).join(","),
          occurrences: existing.occurrences + 1,
        });
      } else {
        deduped.set(dedupKey, v);
      }
    }

    // Prioritize distinct violation codes first (errors before warns), then enforce <= 2,000 token budget (~7,600 bytes)
    const allDeduped = Array.from(deduped.values()).sort((a, b) =>
      a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1
    );
    const firstPerCode: OracleViolation[] = [];
    const overflowPool: OracleViolation[] = [];
    const seenCodes = new Set<string>();
    for (const v of allDeduped) {
      if (!seenCodes.has(v.code)) {
        seenCodes.add(v.code);
        firstPerCode.push(v);
      } else {
        overflowPool.push(v);
      }
    }
    const orderedCandidates = [...firstPerCode, ...overflowPool].slice(0, 20);
    const MAX_REPORT_CHARS = 7800;
    const sortedViolations: OracleViolation[] = [];
    let approxChars = 360;
    for (const v of orderedCandidates) {
      const compactViolation: OracleViolation = {
        ...v,
        target: {
          ...v.target,
          textPreview: v.target.textPreview ? v.target.textPreview.slice(0, 20) : null,
          classes: v.target.classes.slice(0, 3),
        },
        fixHint: {
          cause: v.fixHint.cause.slice(0, 48),
          suggestedActions: v.fixHint.suggestedActions.slice(0, 1).map((a) => a.slice(0, 56)),
        },
      };
      const size = JSON.stringify(compactViolation).length + 1;
      if (sortedViolations.length > 0 && approxChars + size > MAX_REPORT_CHARS) {
        break;
      }
      approxChars += size;
      sortedViolations.push(compactViolation);
    }

    for (const v of sortedViolations) {
      this.lastViolationsById.set(v.id, v);
    }

    const errorCount = sortedViolations.filter((v) => v.severity === "error").length;
    const warningCount = sortedViolations.filter((v) => v.severity === "warn").length;

    const report: KikuOracleReport = {
      schemaVersion: "1.0",
      url: options.url,
      mode,
      durationMs: Number((performance.now() - start).toFixed(2)),
      partial,
      summary: {
        passed: errorCount === 0,
        errorCount,
        warningCount,
        widgetsDiscovered: totalWidgets,
        manifestWidgetsExpected,
        statesExplored: totalStatesExplored,
        suppressedCount: totalSuppressed,
        skippedComplexBackgroundCount: totalSkippedComplexBg,
      },
      violations: sortedViolations,
    };

    // Persist last oracle snapshot beside manifest if manifestPath given
    if (options.manifestPath) {
      try {
        const snapPath = join(dirname(options.manifestPath), "last-oracle.json");
        mkdirSync(dirname(snapPath), { recursive: true });
        writeFileSync(
          snapPath,
          JSON.stringify(
            {
              url: options.url,
              widgetsDiscovered: totalWidgets,
              blockedMutationsCount: blockedMutationsLog.length,
              errorCount,
            },
            null,
            2
          )
        );
      } catch {
        // non-fatal
      }
    }

    return report;
  }
}

declare global {
  interface Window {
    __kikuBlockWs?: boolean;
    __kikuProbe: {
      scanGeometry: (opts: {
        rootSelector?: string;
        isMobile?: boolean;
        normalTextMin?: number;
        largeTextMin?: number;
      }) => {
        findings: RawFinding[];
        suppressedCount: number;
        skippedComplexBackgroundCount: number;
        antiHackCounts: { ignore: number; allowOverflow: number };
      };
      discoverWidgets: (rootSelector?: string) => DiscoveredWidgetDto[];
      inspectOpenPanel: (
        triggerSelector: string,
        adapter: string,
        kind: string,
        isMobile: boolean
      ) => {
        open: boolean;
        findings: RawFinding[];
        panelSelector: string | null;
        focusInsidePanel: boolean;
        focusableCount: number;
      };
      isFocusInside: (panelSelector: string) => boolean;
      isFocusOnTrigger: (triggerSelector: string) => boolean;
      isStillOpen: (triggerSelector: string, adapter: string, kind: string) => boolean;
      captureActiveFocusVisual: () => {
        selector: string;
        meta: RawFinding["target"];
        sig: string;
      } | null;
      listFocusablePreFocus: () => Record<string, string>;
    };
  }
}
