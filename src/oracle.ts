import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { BROWSER_PROBE_SCRIPT } from "./browser-probe.ts";
import { contrastRatio, oklchDistance, parseCssColor } from "./color.ts";
import {
  VIOLATION_TO_INVARIANT,
  type AestheticsContract,
  type CompiledContract,
  type KikuManifest,
  type KikuOracleReport,
  type MultiRouteVerifyEntry,
  type MultiRouteVerifyReport,
  type OracleViolation,
  type ThemeId,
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
  readonly aesthetics?: Partial<AestheticsContract>;
  readonly storageStatePath?: string;
  readonly blockMutations?: "probe-only" | "always";
  readonly targetSelector?: string;
  readonly acceptBaseline?: boolean;
  readonly timeoutBudgetMs?: number;
}

const DEFAULT_AESTHETICS: AestheticsContract = {
  enabled: true,
  maxSurfaceNestingDepth: 2,
  maxPrimaryCtaPerViewport: 2,
  minHeadingBodyRatio: 1.25,
  maxProseLineWidthCh: 75,
};

function findCachedChromiumExecutable(): string | undefined {
  const customDir = process.env["PLAYWRIGHT_BROWSERS_PATH"];
  const defaultCacheDir =
    process.platform === "darwin"
      ? join(homedir(), "Library", "Caches", "ms-playwright")
      : process.platform === "win32"
        ? join(process.env["LOCALAPPDATA"] ?? join(homedir(), "AppData", "Local"), "ms-playwright")
        : join(homedir(), ".cache", "ms-playwright");
  const cacheDir = customDir || defaultCacheDir;

  if (existsSync(cacheDir)) {
    const entries = readdirSync(cacheDir).sort().reverse();
    const headlessRelPaths =
      process.platform === "darwin"
        ? [
            ["chrome-headless-shell-mac-arm64", "chrome-headless-shell"],
            ["chrome-headless-shell-mac-x64", "chrome-headless-shell"],
          ]
        : process.platform === "win32"
          ? [["chrome-headless-shell-win64", "chrome-headless-shell.exe"]]
          : [
              ["chrome-headless-shell-linux64", "chrome-headless-shell"],
              ["chrome-headless-shell-linux-arm64", "chrome-headless-shell"],
            ];

    for (const entry of entries) {
      if (!entry.startsWith("chromium_headless_shell-")) continue;
      for (const parts of headlessRelPaths) {
        const candidate = join(cacheDir, entry, ...parts);
        if (existsSync(candidate)) return candidate;
      }
    }

    const fullRelPaths =
      process.platform === "darwin"
        ? [
            [
              "chrome-mac-arm64",
              "Google Chrome for Testing.app",
              "Contents",
              "MacOS",
              "Google Chrome for Testing",
            ],
            [
              "chrome-mac-x64",
              "Google Chrome for Testing.app",
              "Contents",
              "MacOS",
              "Google Chrome for Testing",
            ],
          ]
        : process.platform === "win32"
          ? [["chrome-win", "chrome.exe"]]
          : [["chrome-linux", "chrome"]];

    for (const entry of entries) {
      if (!entry.startsWith("chromium-")) continue;
      for (const parts of fullRelPaths) {
        const candidate = join(cacheDir, entry, ...parts);
        if (existsSync(candidate)) return candidate;
      }
    }
  }

  if (process.platform === "linux") {
    for (const sysBin of ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"]) {
      if (existsSync(sysBin)) return sysBin;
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

function findRuntimeContrastSuggestions(
  measured: Record<string, number | string> | undefined,
  contract: CompiledContract | undefined,
  theme: string
): string[] {
  if (!contract || !measured) return [];
  const bgRaw = measured["effectiveBg"];
  const fgRaw = measured["color"];
  const req = Number(measured["required"] ?? contract.visual.contrast.normalTextMin);
  if (typeof bgRaw !== "string") return [];

  try {
    const bgColor = parseCssColor(bgRaw);
    const fgColor = typeof fgRaw === "string" ? parseCssColor(fgRaw) : null;
    const candidates: { label: string; delta: number }[] = [];

    for (const [inkKey, themeMap] of Object.entries(contract.visual.inks)) {
      const c = themeMap[theme] ?? themeMap["light"];
      if (!c) continue;
      const ratio = contrastRatio(c.rgba, bgColor.rgba);
      if (ratio >= req) {
        const delta = fgColor ? oklchDistance(fgColor.oklch, c.oklch) : 0;
        candidates.push({
          label: `text-ink-${inkKey} (${ratio}:1)`,
          delta,
        });
      }
    }

    return candidates
      .sort((a, b) => a.delta - b.delta)
      .slice(0, 3)
      .map((c) => c.label);
  } catch {
    return [];
  }
}

function buildFixHints(
  code: ViolationCode,
  cause: string,
  contract?: CompiledContract,
  measured?: Record<string, number | string>,
  statePath?: readonly string[]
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
        suggestedActions: [
          "Increase interactive hit area to at least 44x44px (minimum 24x24px) on mobile",
        ],
      };
    case "COMPUTED_CONTRAST_FAIL": {
      const theme = statePath?.includes("theme:dark") ? "dark" : "light";
      const ranked = findRuntimeContrastSuggestions(measured, contract, theme);
      if (ranked.length > 0) {
        return {
          cause,
          suggestedActions: [`Switch text color to: ${ranked.join(", ")}`],
        };
      }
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
        suggestedActions: [
          "Fix layout spacing/flex-wrap/positioning so sibling text boxes do not intersect",
        ],
      };
    case "HORIZONTAL_SCROLL":
      return {
        cause,
        suggestedActions: [
          "Replace fixed pixel widths with fluid w-full/max-w-full or wrap tables in overflow-x-auto",
        ],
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
    case "DEEP_CARD_NESTING":
      return {
        cause,
        suggestedActions: [
          "Flatten nested cards so distinct surface nesting stays within maxSurfaceNestingDepth",
        ],
      };
    case "EXCESSIVE_PRIMARY_CTA":
      return {
        cause,
        suggestedActions: [
          "Downgrade secondary actions to ghost/secondary button variant so primary CTA stands out",
        ],
      };
    case "FLAT_TYPE_HIERARCHY":
      return {
        cause,
        suggestedActions: [
          "Increase heading font-size to satisfy minHeadingBodyRatio over body text",
        ],
      };
    case "EXCESSIVE_PROSE_MEASURE":
      return {
        cause,
        suggestedActions: ["Constrain prose width with max-w-prose (<= 75ch)"],
      };
    case "KEYBOARD_NAV_BROKEN":
      return {
        cause,
        suggestedActions: [
          "Wire ArrowDown/ArrowUp (menu) or ArrowLeft/ArrowRight (tabs) keyboard navigation",
        ],
      };
  }
}

// Text types Chromium downloads instead of showing (its list of unsupported text types; text/csv, text/calendar,
// text/vcard, text/rtf, text/tab-separated-values and text/x-vcard were checked against the bundled Chromium).
const DOWNLOADED_TEXT_TYPES = new Set([
  "text/calendar", "text/x-calendar", "text/x-vcalendar", "text/vcalendar", "text/vcard", "text/x-vcard",
  "text/directory", "text/ldif", "text/qif", "text/x-qif", "text/x-csv", "text/x-vcf", "text/rtf",
  "text/comma-separated-values", "text/csv", "text/tab-separated-values", "text/tsv", "text/ofx",
  "text/vnd.sun.j2me.app-descriptor",
]);

// Image types Chromium shows as an image document; others, such as image/tiff and image/heic, download (checked
// against the bundled Chromium).
const SHOWN_IMAGE_TYPES = new Set([
  "image/jpeg", "image/pjpeg", "image/jpg", "image/webp", "image/png", "image/apng", "image/gif", "image/bmp",
  "image/vnd.microsoft.icon", "image/x-icon", "image/x-xbitmap", "image/x-png", "image/avif", "image/jxl", "image/svg+xml",
]);

/** Whether Chromium would replace the document with this navigation response, rather than keep it (204, 205,
 *  304) or download the body (an attachment, or a type it does not render). A missing type is sniffed and shown. */
function navigationResponseReplacesDocument(status: number, headers: Record<string, string>): boolean {
  if (status === 204 || status === 205 || status === 304) return false;
  if (/^\s*attachment/i.test(headers["content-disposition"] ?? "")) return false;
  const type = (headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  if (type === "") return true;
  if (DOWNLOADED_TEXT_TYPES.has(type)) return false;
  return (
    /^(text|audio|video)\//.test(type) ||
    SHOWN_IMAGE_TYPES.has(type) ||
    /^application\/(xhtml\+xml|xml|json|javascript|x-javascript|ecmascript|[\w.-]+\+(xml|json))$/.test(type)
  );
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
  private lastViolationIdsByUrl = new Map<string, string[]>();

  async ensureBrowser(): Promise<Browser> {
    if (this.browser && this.browser.isConnected()) return this.browser;
    let chromium: typeof import("playwright-core").chromium;
    try {
      ({ chromium } = await import("playwright-core"));
    } catch (err) {
      throw new Error(
        `kiku runtime oracle requires optional peer dependency "playwright-core". Install it with: npm i -D playwright-core (${err instanceof Error ? err.message : String(err)})`
      );
    }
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
    const aesthetics: AestheticsContract = {
      ...DEFAULT_AESTHETICS,
      ...(options.contract?.aesthetics ?? {}),
      ...(options.aesthetics ?? {}),
    };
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

    // Load previous run violation IDs for delta diff (in-memory first, then .kiku/last-oracle.json)
    let previousIds: string[] | undefined = this.lastViolationIdsByUrl.get(options.url);
    if (!previousIds && options.manifestPath) {
      const snapPath = join(dirname(options.manifestPath), "last-oracle.json");
      if (existsSync(snapPath)) {
        try {
          const snap = JSON.parse(readFileSync(snapPath, "utf8")) as {
            url?: string;
            violationIds?: string[];
          };
          if (snap.url === options.url && Array.isArray(snap.violationIds)) {
            previousIds = snap.violationIds;
          }
        } catch {
          // ignore
        }
      }
    }

    const browser = await this.ensureBrowser();
    const probeStart = performance.now();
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
        fixHint: buildFixHints(f.code, f.cause, options.contract, f.measured, statePath),
      };
      rawViolations.push(v);
    };

    const runViewport = async (
      vp: { width: number; height: number; label: string },
      isPrimary: boolean
    ) => {
      const page: Page = await context.newPage();
      await page.setViewportSize({ width: vp.width, height: vp.height });

      let probeBlockingActive = blockMutations === "always";
      // While widgets are probed, a main-frame navigation the page starts is answered with 204, so Chromium
      // keeps the document and its execution context. Only the oracle's own goto passes.
      let navigationBlockingActive = false;
      let ownNavigationUrl: string | null = null;
      const withoutHash = (url: string) => url.replace(/#.*$/s, "");
      // One entry per page-started main-frame navigation request answered while widgets are probed: whether it would
      // have replaced the document. The real response decides, so a 204, a download or a blocked POST does not count.
      let navDecisions: { url: string; unloads: Promise<boolean> }[] = [];
      // Set when such a navigation was stopped: the document is one no user would see any more. documentGeneration
      // counts the documents the oracle loaded, so an answer about an earlier one does not mark the current one.
      let staleDocument = false;
      let documentGeneration = 0;
      const decide = (url: string) => {
        let settle!: (unloads: boolean) => void;
        navDecisions.push({ url: withoutHash(url), unloads: new Promise((r) => (settle = r)) });
        return settle;
      };
      /** Whether the page's navigation to `url` would have replaced the document. No request within 10 s: the page
       *  dropped it (a later navigation replaced it before it was sent), so the document stays. Only a dropped
       *  navigation waits that long; the generous limit keeps a slow machine from turning a skip into an inspection. */
      const navigationUnloads = async (url: string): Promise<boolean> => {
        const deadline = performance.now() + 10_000;
        for (;;) {
          const i = navDecisions.findIndex((d) => d.url === url);
          if (i >= 0) return navDecisions.splice(i, 1)[0]!.unloads;
          if (performance.now() > deadline) return false;
          await new Promise((r) => setTimeout(r, 20));
        }
      };

      await page.route("**/*", async (route) => {
        const req = route.request();
        const method = req.method().toUpperCase();
        const pageNavigation =
          navigationBlockingActive &&
          req.isNavigationRequest() &&
          req.frame() === page.mainFrame() &&
          withoutHash(req.url()) !== ownNavigationUrl;
        if (probeBlockingActive && method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
          blockedMutationsLog.push(`${method} ${req.url()}`);
          // A form POST answered with 204 leaves the document in place, as it did before navigations were blocked.
          if (pageNavigation) decide(req.url())(false);
          await route.fulfill({ status: 204, body: "" });
          return;
        }
        if (pageNavigation) {
          // The document that started it is being replaced by the oracle's own navigation.
          if (ownNavigationUrl !== null) {
            await route.fulfill({ status: 204, body: "" });
            return;
          }
          const generation = documentGeneration;
          const settle = decide(req.url());
          const response = await route.fetch({ timeout: 5000 }).catch(() => null);
          // A failed request shows an error page, which replaces the document too.
          const unloads = !response || navigationResponseReplacesDocument(response.status(), response.headers());
          if (unloads && generation === documentGeneration) staleDocument = true;
          settle(unloads);
          if (unloads || !response) await route.fulfill({ status: 204, body: "" });
          else await route.fulfill({ response });
          return;
        }
        await route.continue();
      });

      const gotoOwn = async (url: string) => {
        ownNavigationUrl = withoutHash(url);
        try {
          await page.goto(url, { waitUntil: "domcontentloaded", timeout: 5000 });
        } finally {
          ownNavigationUrl = null;
        }
      };
      const reloadOwn = async () => {
        ownNavigationUrl = withoutHash(page.url());
        try {
          await page.reload({ waitUntil: "domcontentloaded", timeout: 5000 });
        } finally {
          ownNavigationUrl = null;
        }
      };

      // Track pending GET fetches, DOM mutations, and block outgoing WS sends during probe
      await page.addInitScript(() => {
        const OrigWS = window.WebSocket;
        window.__kikuBlockWs = false;
        window.__kikuPendingGets = 0;
        window.__kikuLastMutationTs = 0;

        window.WebSocket = class extends OrigWS {
          override send(data: string | ArrayBufferLike | Blob | ArrayBufferView) {
            if (window.__kikuBlockWs) return;
            return super.send(data);
          }
        } as typeof WebSocket;

        const origFetch = window.fetch;
        if (origFetch) {
          window.fetch = Object.assign(
            async (input: RequestInfo | URL, init?: RequestInit) => {
              const method = (
                init?.method ??
                (input instanceof Request ? input.method : "GET")
              ).toUpperCase();
              if (method === "GET") {
                window.__kikuPendingGets = (window.__kikuPendingGets ?? 0) + 1;
                try {
                  return await origFetch(input, init);
                } finally {
                  window.__kikuPendingGets = Math.max(0, (window.__kikuPendingGets ?? 1) - 1);
                }
              }
              return origFetch(input, init);
            },
            origFetch
          );
        }

        if (window === window.top) {
          // Which trigger started a cross-document navigation: the target of the trusted click being
          // dispatched (script navigations), else the link or form the event names. Timers never run
          // inside a dispatch, so a deferred navigation is never charged to the click that is current.
          window.__kikuBlockNav = false;
          type NavEvent = Event & {
            destination: { url: string; sameDocument: boolean };
            sourceElement?: Element | null;
            downloadRequest?: string | null;
          };
          let trustedClick: Event | null = null;
          const started: { e: NavEvent; from: Element | null; cancelledHere: boolean }[] = [];
          // A navigation the page turns into a same-document one (Navigation API intercept) never leaves.
          const intercepted = new WeakSet<Event>();
          const NavigateEventProto = (window as unknown as { NavigateEvent?: { prototype: Record<string, unknown> } })
            .NavigateEvent?.prototype;
          for (const name of ["intercept", "transitionWhile"]) {
            const orig = NavigateEventProto?.[name];
            if (typeof orig !== "function") continue;
            NavigateEventProto![name] = function (this: Event, ...args: unknown[]) {
              intercepted.add(this);
              return orig.apply(this, args);
            };
          }
          window.addEventListener("click", (e) => {
            if (e.isTrusted) trustedClick = e;
          }, true);
          const nav = (window as unknown as { navigation?: EventTarget }).navigation;
          nav?.addEventListener("navigate", (event) => {
            const e = event as NavEvent;
            if (e.destination.sameDocument) return;
            const from = trustedClick && trustedClick.eventPhase !== Event.NONE ? trustedClick.target : e.sourceElement;
            // about:blank, blob: and the like make no request, so page.route never sees them.
            const cancelledHere = Boolean(window.__kikuBlockNav && e.cancelable && !/^https?:/i.test(e.destination.url));
            if (cancelledHere) e.preventDefault();
            started.push({ e, from: from instanceof Element ? from : null, cancelledHere });
          });
          // The cross-document navigations started since the last call that can replace the document, read once the
          // other listeners have run: one the page cancelled or intercepted, or a download, leaves it in place.
          window.__kikuTakeNavigations = (selector: string | null) => {
            const trigger = selector ? document.querySelector(selector) : null;
            const out: { url: string; http: boolean; fromTrigger: boolean }[] = [];
            for (const { e, from, cancelledHere } of started.splice(0)) {
              if ((e.defaultPrevented && !cancelledHere) || intercepted.has(e) || e.downloadRequest != null) continue;
              const url = e.destination.url;
              const http = /^https?:/i.test(url);
              // Without a request only about: and blob: replace the document; mailto:, tel: and the like keep it.
              if (!http && !/^(about|blob):/i.test(url)) continue;
              const fromTrigger = Boolean(trigger && from && (trigger === from || trigger.contains(from)));
              out.push({ url: url.replace(/#.*$/s, ""), http, fromTrigger });
            }
            return out;
          };
        }

        document.addEventListener("DOMContentLoaded", () => {
          window.__kikuLastMutationTs = 0;
          if (document.body) {
            const obs = new MutationObserver(() => {
              window.__kikuLastMutationTs = performance.now();
            });
            obs.observe(document.body, { childList: true, subtree: true, attributes: true });
          }
        });
      });

      await page.goto(options.url, { waitUntil: "domcontentloaded", timeout: 10000 });
      if (!options.targetSelector) {
        await page.evaluate(async () => {
          if (document.fonts) await document.fonts.ready;
          await new Promise((r) => requestAnimationFrame(() => r(null)));
        });
      }
      await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });

      // Conditional DOM settled wait (0ms if already quiet, up to 600ms for active SPA loads)
      if (!options.targetSelector) {
        await page.evaluate(() => window.__kikuProbe.waitUntilSettled(600));
      }

      const isMobile = vp.width <= 480;

      // Phase 0: Initial baseline geometry, contrast, tap targets, aesthetics (skip during single-widget probe)
      if (!options.targetSelector) {
        const baseline = await page.evaluate(
          ({ isMobile, normalTextMin, largeTextMin, mode, aesthetics }) => {
            return window.__kikuProbe.scanGeometry({
              isMobile,
              normalTextMin,
              largeTextMin,
              mode,
              aesthetics,
            });
          },
          {
            isMobile,
            normalTextMin: options.contract?.visual.contrast.normalTextMin ?? 4.5,
            largeTextMin: options.contract?.visual.contrast.largeTextMin ?? 3.0,
            mode,
            aesthetics,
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
      }

      // Phase 0a: Alternate-theme initial contrast rescan (dark on light-default apps, light on dark-default apps)
      if (isPrimary && !options.targetSelector && options.contract) {
        const baseTheme: "light" | "dark" = options.contract.visual.defaultTheme ?? "light";
        const altTheme: "light" | "dark" = baseTheme === "dark" ? "light" : "dark";
        if (options.contract.visual.themes.includes(altTheme as ThemeId)) {
          const strategy = options.contract.visual.themeSwitchStrategy;
          let hadClassBefore = false;
          let prevDataTheme: string | null = null;
          if (strategy === "media") {
            await page.emulateMedia({ colorScheme: altTheme });
          } else {
            const prev = await page.evaluate(
              ({ strat, targetTheme }) => {
                const root = document.documentElement;
                if (strat === "data-theme") {
                  const old = root.getAttribute("data-theme");
                  root.setAttribute("data-theme", targetTheme);
                  return { hadClass: false, old };
                }
                const had = root.classList.contains(targetTheme);
                root.classList.add(targetTheme);
                return { hadClass: had, old: null };
              },
              { strat: strategy, targetTheme: altTheme }
            );
            hadClassBefore = prev.hadClass;
            prevDataTheme = prev.old;
          }

          const altScan = await page.evaluate(
            ({ isMobile, normalTextMin, largeTextMin }) => {
              return window.__kikuProbe.scanGeometry({
                isMobile,
                normalTextMin,
                largeTextMin,
                contrastOnly: true,
              });
            },
            {
              isMobile,
              normalTextMin: options.contract.visual.contrast.normalTextMin,
              largeTextMin: options.contract.visual.contrast.largeTextMin,
            }
          );

          for (const f of altScan.findings as RawFinding[]) {
            addFinding(f, vp.label, ["initial", `theme:${altTheme}`]);
          }

          if (strategy === "media") {
            await page.emulateMedia({ colorScheme: baseTheme });
          } else {
            await page.evaluate(
              ({ strat, targetTheme, hadClassBefore, prevDataTheme }) => {
                const root = document.documentElement;
                if (strat === "data-theme") {
                  if (prevDataTheme === null) root.removeAttribute("data-theme");
                  else root.setAttribute("data-theme", prevDataTheme);
                } else if (!hadClassBefore) {
                  root.classList.remove(targetTheme);
                }
              },
              { strat: strategy, targetTheme: altTheme, hadClassBefore, prevDataTheme }
            );
          }
        }
      }

      // Phase 0b: Focus-visible keyboard ring check (primary viewport only)
      if (isPrimary && !options.targetSelector) {
        const preFocusCount = await page.evaluate(() => window.__kikuProbe.listFocusablePreFocus());
        const focusCount = Math.min(preFocusCount, 15);
        const checkedSelectors = new Set<string>();
        for (let i = 0; i < focusCount; i++) {
          if (performance.now() - probeStart > budgetMs) {
            partial = true;
            break;
          }
          await page.keyboard.press("Tab");
          const after = (await page.evaluate(() =>
            window.__kikuProbe.captureActiveFocusVisual()
          )) as { selector: string; meta: RawFinding["target"]; unchanged: boolean } | null;
          if (!after || checkedSelectors.has(after.selector)) continue;
          checkedSelectors.add(after.selector);
          if (after.unchanged) {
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
        await page.evaluate(() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        });
      }

      // Phase 1: Widget discovery (with structural representative sampling)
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
      navigationBlockingActive = true;
      await page.evaluate(() => {
        window.__kikuBlockWs = true;
        window.__kikuBlockNav = true;
      });
      await page.emulateMedia({ reducedMotion: "reduce" });

      // `fresh`: end on a newly loaded document. A goto to `url` is a same-document navigation when `url` has a
      // fragment and the page is still on it (its own navigation was answered with 204), so it loads nothing.
      const loadDocument = async (url: string, fresh: boolean) => {
        try {
          await page.evaluate(() => { window.__kikuOldDocument = true; }).catch(() => {});
          await gotoOwn(url);
          let replaced = !(await page.evaluate(() => window.__kikuOldDocument === true));
          if (!replaced && fresh) {
            await reloadOwn();
            replaced = true;
          }
          if (replaced) {
            documentGeneration++;
            staleDocument = false;
            navDecisions = [];
          }
          await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
          await page.evaluate(() => {
            window.__kikuBlockWs = true;
            window.__kikuBlockNav = true;
            window.__kikuProbe?.discoverWidgets();
          });
        } catch {
          // ignore recovery failure on broken route
        }
      };

      /** Reads the navigations the page started since the last call and waits for the route's answer to each. One that
       *  would have replaced the document marks it stale. Returns whether one of those came from `triggerSelector`. */
      const noteNavigations = async (triggerSelector: string | null): Promise<boolean> => {
        const navs = await page
          .evaluate((sel) => window.__kikuTakeNavigations?.(sel) ?? [], triggerSelector)
          .catch(() => []);
        let fromTrigger = false;
        for (const n of navs) {
          if (n.http && !(await navigationUnloads(n.url))) continue;
          staleDocument = true;
          if (n.fromTrigger) fromTrigger = true;
        }
        return fromTrigger;
      };

      // Findings of the widget being probed at depth 1, kept until it is known that no page-started navigation landed
      // during its probe. Nested widgets add to their dialog's list.
      let probeFindings: Parameters<typeof addFinding>[] | null = null;
      // States explored by that probe, taken back from the shared total when its findings are dropped.
      let attemptStates = 0;
      const addProbeFinding = (...args: Parameters<typeof addFinding>) => {
        if (probeFindings) probeFindings.push(args);
        else addFinding(...args);
      };

      const probeWidget = async (w: DiscoveredWidgetDto, prefixPath: readonly string[], depth: number) => {
        const stepLabel = `click(${w.triggerSelector})`;
        const statePath = [...prefixPath, stepLabel];
        const urlBefore = page.url();

        // Capture pre-click tab state when widget is a tab
        const preTabState =
          w.kind === "tabs"
            ? ((await page.evaluate(
                (sel) => window.__kikuProbe.getTabSelectionState(sel),
                w.triggerSelector
              )) as { tabCount: number; selectedSig: string })
            : null;

        const reloadUrlBefore = (fresh = false) => loadDocument(urlBefore, fresh);

        const ensureProbeAndUrl = async (): Promise<boolean> => {
          if (page.url() !== urlBefore) {
            await reloadUrlBefore();
            return false;
          }
          const hasProbe = await page
            .evaluate(() => Boolean(window.__kikuProbe))
            .catch(() => false);
          if (!hasProbe) {
            try {
              await page.waitForLoadState("domcontentloaded", { timeout: 3000 }).catch(() => {});
              await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
              await page.evaluate(() => {
                window.__kikuBlockWs = true;
                window.__kikuBlockNav = true;
                window.__kikuProbe?.discoverWidgets();
              });
            } catch {
              return false;
            }
            return false;
          }
          return true;
        };

        try {
          await page.locator(w.triggerSelector).first().click({ timeout: 500 });
        } catch {
          return;
        }
        try {
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
        } catch {
          // Execution context was destroyed by a full-page navigation triggered by click
          await ensureProbeAndUrl();
          return;
        }
        totalStatesExplored++;
        attemptStates++;

        // If click triggered a full document navigation or cleared the probe, restore urlBefore and skip overlay inspection
        if (!(await ensureProbeAndUrl())) {
          return;
        }
        // The click started a navigation that would have replaced the document and was answered with 204. Skip the
        // trigger and reload, as if the page had left: whatever the handler changed must not reach later widgets.
        if (await noteNavigations(w.triggerSelector)) {
          await reloadUrlBefore(true);
          return;
        }

        // Tabs keyboard navigation probe
        if (w.kind === "tabs" && preTabState && preTabState.tabCount >= 2 && isPrimary) {
          const beforeArrow = (await page.evaluate(
            (sel) => window.__kikuProbe.getTabSelectionState(sel),
            w.triggerSelector
          )) as { tabCount: number; selectedSig: string };
          await page.keyboard.press("ArrowRight");
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
          const afterArrow = (await page.evaluate(
            (sel) => window.__kikuProbe.getTabSelectionState(sel),
            w.triggerSelector
          )) as { tabCount: number; selectedSig: string };
          if (beforeArrow.selectedSig === afterArrow.selectedSig) {
            addProbeFinding(
              {
                code: "KEYBOARD_NAV_BROKEN",
                severity: "error",
                target: {
                  selector: w.triggerSelector,
                  role: "tab",
                  textPreview: w.textPreview,
                  sourceHint: w.sourceHint,
                  classes: [],
                },
                measured: { key: "ArrowRight", tabCount: preTabState.tabCount },
                cause: "ArrowRight on tablist did not change aria-selected tab",
              },
              vp.label,
              [...statePath, "ArrowRight"]
            );
          }
        }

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
            addProbeFinding(f, vp.label, statePath);
          }

          // Menu / combobox ArrowDown keyboard probe
          if (w.kind === "menu" && isPrimary) {
            const beforeHighlight = (await page.evaluate(
              ({ sel, adapter, kind }) =>
                window.__kikuProbe.getMenuHighlightState(sel, adapter, kind),
              { sel: w.triggerSelector, adapter: w.adapter, kind: w.kind }
            )) as { panelFound: boolean; itemCount: number; sig: string };
            if (beforeHighlight.panelFound && beforeHighlight.itemCount >= 2) {
              await page.keyboard.press("ArrowDown");
              await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
              const afterHighlight = (await page.evaluate(
                ({ sel, adapter, kind }) =>
                  window.__kikuProbe.getMenuHighlightState(sel, adapter, kind),
                { sel: w.triggerSelector, adapter: w.adapter, kind: w.kind }
              )) as { panelFound: boolean; itemCount: number; sig: string };
              if (beforeHighlight.sig === afterHighlight.sig) {
                addProbeFinding(
                  {
                    code: "KEYBOARD_NAV_BROKEN",
                    severity: "error",
                    target: {
                      selector: inspection.panelSelector ?? w.triggerSelector,
                      role: "menu",
                      textPreview: w.textPreview,
                      sourceHint: w.sourceHint,
                      classes: [],
                    },
                    measured: { key: "ArrowDown", itemCount: beforeHighlight.itemCount },
                    cause: "ArrowDown on open menu did not move highlight or focus",
                  },
                  vp.label,
                  [...statePath, "ArrowDown"]
                );
              }
            }
          }

          if (w.kind === "dialog" && inspection.panelSelector) {
            if (!inspection.focusInsidePanel) {
              addProbeFinding(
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
                addProbeFinding(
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

          // Close via Escape with staged fallback cleanup
          if (w.kind === "dialog" || w.kind === "popover" || w.kind === "menu") {
            await page.keyboard.press("Escape");
            await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));

            let stillOpen = await page.evaluate(
              ({ sel, adapter, kind }) =>
                window.__kikuProbe.isStillOpen(sel, adapter, kind),
              { sel: w.triggerSelector, adapter: w.adapter, kind: w.kind }
            );

            if (stillOpen) {
              addProbeFinding(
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

              // Staged cleanup: close button -> outside click -> trigger click -> reload
              const closeBtnSel = await page.evaluate(
                ({ ps, ts }) => window.__kikuProbe.getFallbackCloseSelector(ps, ts),
                { ps: inspection.panelSelector, ts: w.triggerSelector }
              );
              if (closeBtnSel) {
                try {
                  await page.locator(closeBtnSel).first().click({ timeout: 300 });
                } catch {}
              }
              stillOpen = await page.evaluate(
                ({ sel, adapter, kind }) =>
                  window.__kikuProbe.isStillOpen(sel, adapter, kind),
                { sel: w.triggerSelector, adapter: w.adapter, kind: w.kind }
              );
              if (stillOpen) {
                try {
                  await page.mouse.click(2, 2);
                } catch {}
              }
            } else {
              const restored = await page.evaluate(
                (sel) => window.__kikuProbe.isFocusOnTrigger(sel),
                w.triggerSelector
              );
              if (!restored) {
                addProbeFinding(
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

        await ensureProbeAndUrl();
      };

      const probeWidgetList = async (
        list: DiscoveredWidgetDto[],
        prefixPath: readonly string[],
        depth: number
      ) => {
        for (const w of list) {
          if (performance.now() - probeStart > budgetMs) {
            partial = true;
            break;
          }
          if (depth > 1) {
            // A navigation landed while the dialog around these widgets was probed: the dialog is probed again.
            if (staleDocument) break;
            await probeWidget(w, prefixPath, depth);
            continue;
          }
          // A page-started navigation that lands while a widget is probed (a timer, a handler after an await) would
          // have replaced the document. Its findings were read on a document no user sees, so they are dropped and the
          // widget is probed once more on a newly loaded document. When one lands again, the second probe's findings
          // are kept. Either way the next widget starts on a newly loaded document.
          for (let attempt = 1; ; attempt++) {
            if (staleDocument) await loadDocument(page.url(), true);
            probeFindings = [];
            attemptStates = 0;
            await probeWidget(w, prefixPath, depth);
            await noteNavigations(null);
            await Promise.all(navDecisions.map((d) => d.unloads));
            const found = probeFindings;
            probeFindings = null;
            if (staleDocument && attempt === 1) {
              totalStatesExplored -= attemptStates;
              continue;
            }
            for (const args of found) addFinding(...args);
            break;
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

    // Anti-hack regression check against manifest baseline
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

    // Deduplicate identical violations across viewports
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

    // Prioritize distinct violation codes first (errors before warns), enforce <= 2,000 token budget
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
    const MAX_REPORT_CHARS = 7880;
    const sortedViolations: OracleViolation[] = [];
    let approxChars = this.lastViolationIdsByUrl.has(options.url) ? 400 : 250;
    for (const v of orderedCandidates) {
      const compactViolation: OracleViolation = {
        ...v,
        target: {
          ...v.target,
          textPreview: v.target.textPreview ? v.target.textPreview.slice(0, 16) : null,
          classes: v.target.classes.slice(0, 3),
        },
        fixHint: {
          cause: v.fixHint.cause.slice(0, 42),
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

    const currentIds = sortedViolations.map((v) => v.id);
    this.lastViolationIdsByUrl.set(options.url, currentIds);

    let delta: KikuOracleReport["delta"];
    if (previousIds) {
      const prevSet = new Set(previousIds);
      const currSet = new Set(currentIds);
      delta = {
        fixed: previousIds.filter((id) => !currSet.has(id)),
        remaining: currentIds.filter((id) => prevSet.has(id)),
        newlyIntroduced: currentIds.filter((id) => !prevSet.has(id)),
      };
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
      ...(delta ? { delta } : {}),
    };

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
              violationIds: currentIds,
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

  async verifyRoutes(
    baseUrl: string,
    routes: readonly string[],
    options?: Omit<VerifyOptions, "url">
  ): Promise<MultiRouteVerifyReport> {
    const start = performance.now();
    await this.ensureBrowser();
    const list = routes.length > 0 ? routes : ["/"];
    const normalizedBase = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
    const entries: MultiRouteVerifyEntry[] = [];
    let routesFailed = 0;
    let totalErrors = 0;
    let totalWarnings = 0;
    let totalWidgetsDiscovered = 0;

    for (const rawRoute of list) {
      const route = rawRoute.trim() || "/";
      let url: string;
      if (/^https?:\/\//i.test(route)) {
        url = route;
      } else if (route.startsWith("/")) {
        url = new URL(route, baseUrl).toString();
      } else {
        url = new URL(route, normalizedBase).toString();
      }
      const report = await this.verify({
        ...options,
        url,
      });
      entries.push({ route, url, report });
      if (!report.summary.passed) routesFailed++;
      totalErrors += report.summary.errorCount;
      totalWarnings += report.summary.warningCount;
      totalWidgetsDiscovered += report.summary.widgetsDiscovered;
    }

    return {
      schemaVersion: "1.0",
      baseUrl,
      durationMs: Number((performance.now() - start).toFixed(2)),
      summary: {
        passed: routesFailed === 0 && totalErrors === 0,
        routesChecked: entries.length,
        routesFailed,
        totalErrors,
        totalWarnings,
        totalWidgetsDiscovered,
      },
      routes: entries,
    };
  }
}

declare global {
  interface Window {
    __kikuBlockWs?: boolean;
    __kikuBlockNav?: boolean;
    __kikuOldDocument?: boolean;
    __kikuTakeNavigations?: (triggerSelector: string | null) => { url: string; http: boolean; fromTrigger: boolean }[];
    __kikuPendingGets?: number;
    __kikuLastMutationTs?: number;
    __kikuProbe: {
      waitUntilSettled: (maxMs?: number) => Promise<{ settled: boolean; waitedMs: number }>;
      scanGeometry: (opts: {
        rootSelector?: string;
        isMobile?: boolean;
        normalTextMin?: number;
        largeTextMin?: number;
        contrastOnly?: boolean;
        mode?: "route" | "component";
        aesthetics?: AestheticsContract;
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
      getMenuHighlightState: (
        triggerSelector: string,
        adapter: string,
        kind: string
      ) => { panelFound: boolean; itemCount: number; sig: string };
      getTabSelectionState: (triggerSelector: string) => {
        tabCount: number;
        selectedSig: string;
      };
      getFallbackCloseSelector: (
        panelSelector: string | null,
        triggerSelector: string
      ) => string | null;
      isFocusInside: (panelSelector: string) => boolean;
      isFocusOnTrigger: (triggerSelector: string) => boolean;
      isStillOpen: (triggerSelector: string, adapter: string, kind: string) => boolean;
      captureActiveFocusVisual: () => {
        selector: string;
        meta: RawFinding["target"];
        unchanged: boolean;
      } | null;
      listFocusablePreFocus: () => number;
    };
  }
}
