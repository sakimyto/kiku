import { createHash, randomUUID } from "node:crypto";
import { accessSync, closeSync, constants, existsSync, lstatSync, openSync, statSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import type { Browser, BrowserContext, Frame, JSHandle, Page, Route, Worker as PageWorker } from "playwright-core";
import { BROWSER_PROBE_SCRIPT, differentRoute, DocumentChange, interruptedDocument, RouteNavigationError, RouteVisit } from "./browser-probe.ts";
import { contrastRepair, type VariableRatios } from "./contrast-repair.ts";
import { validateAntiSlopOptions } from "./contract.ts";
import { type ActionDetail, incompleteRecheck, reportChecks, violationDelta } from "./oracle-delta.ts";
import type { ActivationResult } from "./activation-state.ts";
import { probeComboboxEditing } from "./combobox-editing.ts";
import { probeComboboxExpanded } from "./combobox-expanded.ts";
import { probeDisabledToggle } from "./disabled-toggle.ts";
import { probeDialogTouch } from "./dialog-touch.ts";
import { probeListboxKeyboardOpen } from "./listbox-reopen.ts";
import { probeListboxTab } from "./listbox-tab.ts";
import { probeListboxTouch } from "./listbox-touch.ts";
import { probeMenuSibling } from "./menu-sibling.ts";
import { probeMenuScroll } from "./menu-scroll.ts";
import { probeMenuTypeahead } from "./menu-typeahead.ts";
import { probeMenuTab } from "./menu-tab.ts";
import { probePopoverTab } from "./popover-tab.ts";
import { probeInactiveTabPanel } from "./tab-panel.ts";
import { parseViewport } from "./probe-page.ts";
import {
  decodePngRgba,
  evaluateComplexContrastCandidate,
  type ComplexContrastCandidate,
} from "./pixel-contrast.ts";
import { buildRootCauseGroups, selectPrioritizedViolations } from "./root-causes.ts";
import {
  createSourceRootContext,
  normalizeSourceHint,
  resolveStackSourceHint,
  type CachedSourceMapEntry,
} from "./source-attribution.ts";
import {
  VIOLATION_TO_INVARIANT,
  type AestheticsContract,
  type BrowserEngine,
  type CompiledContract,
  type KikuManifest,
  type KikuOracleReport,
  type MultiRouteVerifyEntry,
  type MultiRouteVerifyReport,
  type OracleViolation,
  type RootCauseGroup,
  type ViolationCode,
} from "./types.ts";

let nextDocumentId = 0;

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
  variableRatios?: VariableRatios;
}

interface StartupTimers {
  nextStartupTimerMs: number | null;
  nextRecurringTimerMs: number | null;
}

const MIN_STARTUP_TIMER_HORIZON_MS = 5000;

function hasPendingTimer(load: StartupTimers): boolean {
  return load.nextStartupTimerMs !== null || load.nextRecurringTimerMs !== null;
}

interface StartupWork extends StartupTimers {
  pendingStartupGet: boolean;
  pendingTimerGet: boolean;
}

interface PageLoadState extends StartupWork {
  completed: number;
  gets: [string, number][];
  busy: boolean;
}

interface DiscoveredWidgetDto {
  id: string;
  kind: string;
  adapter: string;
  isModal: boolean;
  triggerSelector: string;
  elementId: string | null;
  controls: string | null;
  sig: string;
  seenAtStartup?: boolean;
  groupEdge: "first" | "last";
  groupSize: number;
  sourceHint: string | null;
  textPreview: string | null;
}

const isDeclaredWidget = (widget: DiscoveredWidgetDto) => widget.adapter !== "native-unannotated";

async function discoverLateWidgets({ original, target, maxMs, inputMsPerWidget, inputReserveMs = 0, separateVisit }: {
  original: DiscoveredWidgetDto[]; target?: string; maxMs: number; inputMsPerWidget: number; inputReserveMs?: number; separateVisit: boolean;
}) {
  const probe = window.__kikuProbe;
  const known = separateVisit ? window.__kikuInitialTriggers : undefined;
  const deadline = performance.now() + maxMs;
  const collectWidgets = () => probe.discoverWidgets(undefined, target).filter(w => {
    const node = probe.queryComposed(w.triggerSelector);
    if (!node || known?.has(node)) return false;
    const family = original.filter(v => v.kind === w.kind && v.adapter === w.adapter && v.sig === w.sig);
    return !family.length || w.groupSize > family[0]!.groupSize ||
      (w.elementId && !family.some(v => v.elementId === w.elementId));
  });
  // Sample clean startup, before any click can create or reveal a panel.
  let load = probe.readLoadState();
  let widgets = collectWidgets();
  let cutOffActivePoll = false;
  while (true) {
    const remaining = deadline - performance.now();
    const timer = Math.min(load.nextStartupTimerMs ?? Infinity, load.nextRecurringTimerMs ?? Infinity);
    // Once a trigger appears on the primary visit, reserve time to move from
    // passive discovery to browser input before the next recurring tick.
    const reserve = window.__kikuInputReserveMs ?? (widgets.length ? inputReserveMs : 0);
    const observingMs = remaining - reserve - widgets.length * inputMsPerWidget;
    // An unmarked button does not establish that the app has mounted its widgets.
    const hasDeclared = widgets.some(w => w.adapter !== "native-unannotated");
    const awaitingGet = load.gets.length > 0 && (!hasDeclared || load.pendingTimerGet);
    if (observingMs <= 0 || (!awaitingGet && timer >= observingMs)) {
      cutOffActivePoll = hasDeclared && (
        (load.nextRecurringTimerMs ?? Infinity) < remaining || load.pendingTimerGet
      );
      break;
    }
    await new Promise(resolve => requestAnimationFrame(resolve));
    const next = probe.readLoadState();
    if (next.completed !== load.completed) widgets = collectWidgets();
    load = next;
  }
  widgets = collectWidgets();
  const { nextStartupTimerMs, pendingStartupGet } = probe.readLoadState(true);
  return { widgets, incomplete: cutOffActivePoll || nextStartupTimerMs !== null ||
    (!original.length && !widgets.length && pendingStartupGet) };
}

function matchLateWidget(hint: DiscoveredWidgetDto, actual: DiscoveredWidgetDto[]) {
  const kind = actual.filter(w => w.kind === hint.kind && w.adapter === hint.adapter);
  if (hint.elementId) return kind.find(w => w.elementId === hint.elementId);
  if (hint.controls) return kind.find(w => w.controls === hint.controls);
  const family = kind.filter(w => w.sig === hint.sig);
  const added = family.filter(w => !w.seenAtStartup);
  if (added.length === 1) return added[0];
  return (added.length ? added : family).find(w => w.groupEdge === hint.groupEdge && w.groupSize >= hint.groupSize);
}

type TabState = ReturnType<Window["__kikuProbe"]["getTabSelectionState"]>;

async function tabBeforeClick({ selector, previousGroup, maxMs }: {
  selector: string; previousGroup: number; maxMs: number;
}) {
  const probe = window.__kikuProbe;
  const state = probe.getTabSelectionState(selector);
  if (!previousGroup || state.group !== previousGroup || state.tabCount < 2 || maxMs <= 0) return state;
  // A tab handler can move focus without cancelling the arrow's native scroll.
  // Starting the next click mid-scroll can align the tab behind a sticky header.
  const root = document.scrollingElement;
  if (!root) return state;
  const scrollable = state.key === "ArrowDown" ? root.scrollHeight > root.clientHeight : root.scrollWidth > root.clientWidth;
  if (!scrollable) return state;
  const tab = probe.queryComposed(selector);
  if (!tab) return state;
  await new Promise<void>(resolve => {
    let rect = tab.getBoundingClientRect();
    let stable = 0;
    const finish = () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      resolve();
    };
    const sample = () => {
      if (!tab.isConnected) return finish();
      const next = tab.getBoundingClientRect();
      stable = rect.x === next.x && rect.y === next.y ? stable + 1 : 0;
      if (stable >= 2) return finish();
      rect = next;
      frame = requestAnimationFrame(sample);
    };
    const timer = window.setTimeout(finish, maxMs);
    let frame = requestAnimationFrame(sample);
  });
  return probe.getTabSelectionState(selector);
}

async function pressTabArrow(page: Page, selector: string, before: TabState, keepKeyProbe = false) {
  if (before.tabCount < 2 || !before.onTrigger) return;
  // Roving focus can be handed off in a timer after the key event. Don't
  // mistake an unfinished handoff for either a failure or a confirmed repair.
  const delivery = await page.evaluateHandle(({ selector, key }) => {
    const tab = window.__kikuProbe.queryComposed(selector);
    let received = false;
    const capture = (event: KeyboardEvent) => {
      if (tab && event.isTrusted && event.key === key && event.composedPath().includes(tab)) received = true;
    };
    window.addEventListener("keydown", capture, true);
    window.__kikuKeyProbeControl?.("start");
    return {
      received: () => received,
      stop(keepKeyProbe: boolean) {
        window.removeEventListener("keydown", capture, true);
        if (!keepKeyProbe) window.__kikuKeyProbeControl?.("stop");
      },
    };
  }, { selector, key: before.key });
  try {
    await page.keyboard.press(before.key);
    return await delivery.evaluate(async (probe, { selector, before }) => {
      // A driver acknowledgement alone does not prove the key reached this tab.
      const deadline = performance.now() + 150;
      while (!probe.received()) {
        if (performance.now() >= deadline) return;
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      window.__kikuKeyProbeControl?.("seal");
      let responded = false;
      do {
        await new Promise(resolve => requestAnimationFrame(resolve));
        const state = window.__kikuProbe.getTabSelectionState(selector);
        const comparable = state.tabCount >= 2 && before.group === state.group &&
          before.members === state.members && before.key === state.key;
        const moved = (state.selectedSig !== "" && before.selectedSig !== state.selectedSig) ||
          (before.focused >= 0 && state.focused >= 0 && before.focused !== state.focused);
        if (window.__kikuKeyProbeControl?.("read").pending === 0) return comparable ? moved : undefined;
        // A timer can undo the move. At the deadline a panel may still be leaving.
        responded = comparable && moved;
      } while (performance.now() < deadline);
      return responded || undefined;
    }, { selector, before });
  } finally {
    await delivery.evaluate((probe, keep) => probe.stop(keep), keepKeyProbe).catch(() => {});
    await delivery.dispose().catch(() => {});
  }
}

async function respondsWithoutOtherInput(page: Page, url: string, original: DiscoveredWidgetDto, target?: string) {
  try {
    if (page.url() !== url) return false;
    const widgets = await page.evaluate(selector => window.__kikuProbe?.discoverWidgets(undefined, selector) ?? [], target);
    const match = findRestoredWidget(original, widgets);
    if (!match?.complete || !match.target) return false;
    const selector = match.target.triggerSelector;
    const before = await page.evaluate(sel => {
      const tab = window.__kikuProbe.queryComposed(sel);
      if (!(tab instanceof HTMLElement)) return null;
      tab.focus({ preventScroll: true });
      return window.__kikuProbe.isDeepActive(sel) ? window.__kikuProbe.getTabSelectionState(sel) : null;
    }, selector);
    if (!before || before.tabCount < 2) return false;
    return (await pressTabArrow(page, selector, before)) === true;
  } catch (error) {
    if (error instanceof Error && /navigation|Execution context was destroyed|frame was detached/i.test(error.message)) return false;
    throw error;
  }
}

function findRestoredWidget(original: DiscoveredWidgetDto, widgets: DiscoveredWidgetDto[]) {
  const candidates = widgets.filter(w => w.kind === original.kind && w.adapter === original.adapter);
  const byId = original.elementId && candidates.find(w => w.elementId === original.elementId);
  if (byId) return { target: byId, complete: true };
  if (original.controls) {
    const byPanel = candidates.filter(w => w.controls === original.controls);
    if (byPanel.length === 1) return { target: byPanel[0]!, complete: true };
  }
  // An anonymous sibling can occupy this position while the original is still rendering.
  const group = candidates.filter(w => w.sig === original.sig);
  if (!group.length) return undefined;
  const target = group.find(w => w.groupEdge === original.groupEdge);
  return { target, complete: target?.groupSize === original.groupSize };
}

export interface VerifyOptions {
  /** Run Chromium with Playwright's iPhone viewport and touch input. */
  readonly emulateIPhone?: boolean;
  readonly url: string;
  readonly browser?: BrowserEngine;
  readonly viewports?: readonly string[];
  readonly mode?: "route" | "component";
  readonly manifestPath?: string;
  readonly contract?: CompiledContract;
  readonly aesthetics?: Partial<AestheticsContract>;
  readonly allowRedirects?: boolean;
  /** Restrict all main-document, subresource, and redirect hops strictly to http(s) loopback hosts without credentials. */
  readonly loopbackOnly?: boolean;
  readonly storageStatePath?: string;
  readonly blockMutations?: "probe-only" | "always";
  readonly targetSelector?: string;
  readonly acceptBaseline?: boolean;
  readonly timeoutBudgetMs?: number;
  /** Track per-action evidence for an explicit review. Only complete reports can be compared. */
  readonly trackActions?: boolean;
  readonly captureScreenshots?: boolean;
  readonly screenshotsDir?: string;
}

const DEFAULT_AESTHETICS: AestheticsContract = {
  enabled: true,
  maxSurfaceNestingDepth: 2,
  maxPrimaryCtaPerViewport: 2,
  minHeadingBodyRatio: 1.25,
  maxProseLineWidthCh: 75,
};

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (process.platform !== "win32") accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// executablePath() identifies Playwright's pinned revision even in a shell-only install.
export function resolveBrowserExecutable(engine: BrowserEngine, pinned: string): string | undefined {
  const parts = pinned.split(sep);
  const revisionPattern = new RegExp(`^${engine}(?:_.*_special)?-\\d+$`);
  let revisionIndex = parts.length - 1;
  while (revisionIndex >= 0 && !revisionPattern.test(parts[revisionIndex]!)) revisionIndex--;
  const configured = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (revisionIndex < 0) return !configured && isExecutableFile(pinned) ? pinned : undefined;
  const revisionDir = parts[revisionIndex]!;
  let cacheDir = dirname(parts.slice(0, revisionIndex + 1).join(sep));
  if (configured === "0") {
    const packageFile = createRequire(import.meta.url).resolve("playwright-core/package.json");
    cacheDir = join(dirname(packageFile), ".local-browsers");
  } else if (configured) {
    cacheDir = resolve(process.env.INIT_CWD || process.cwd(), configured);
  }
  const pinnedExecutable = join(cacheDir, ...parts.slice(revisionIndex));
  const mac = process.platform === "darwin";
  const windows = process.platform === "win32";
  const arches = process.arch === "arm64" ? ["arm64", "x64"] : ["x64", "arm64"];
  const chromeExe = "Google Chrome for Testing";
  const paths: Array<[string, string[]]> =
    engine === "firefox" ? [["firefox", [mac
      ? join("firefox", "Nightly.app", "Contents", "MacOS", "firefox")
      : join("firefox", windows ? "firefox.exe" : "firefox")]]]
    : engine === "webkit" ? [["webkit", [windows ? "Playwright.exe" : "pw_run.sh"]]]
    : [
        ["chromium_headless_shell", mac
          ? arches.map(arch => join(`chrome-headless-shell-mac-${arch}`, "chrome-headless-shell"))
          : windows ? [join("chrome-headless-shell-win64", "chrome-headless-shell.exe")]
          : arches.map(arch => join(arch === "x64" ? "chrome-headless-shell-linux64" : "chrome-headless-shell-linux-arm64", "chrome-headless-shell"))],
        ["chromium", mac
          ? arches.map(arch => join(`chrome-mac-${arch}`, `${chromeExe}.app`, "Contents", "MacOS", chromeExe))
          : windows ? [join("chrome-win64", "chrome.exe"), join("chrome-win", "chrome.exe")]
          : [...arches.map(arch => join(arch === "x64" ? "chrome-linux64" : "chrome-linux-arm64", "chrome")), join("chrome-linux", "chrome")]],
      ];
  if (engine === "chromium") {
    const [prefix, candidates] = paths[0]!;
    const shellDir = revisionDir.replace(/^chromium/, prefix);
    const shell = candidates.map(file => join(cacheDir, shellDir, file)).find(isExecutableFile);
    if (shell) return shell;
  }
  if (isExecutableFile(pinnedExecutable)) return pinnedExecutable;
  let entries: string[] = [];
  try {
    entries = readdirSync(cacheDir);
  } catch {
    // Empty, missing or inaccessible cache.
  }
  entries.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  for (const [prefix, candidates] of paths) {
    for (const entry of entries) {
      if (!entry.startsWith(`${prefix}-`)) continue;
      for (const filename of candidates) {
        const candidate = join(cacheDir, entry, filename);
        if (isExecutableFile(candidate)) return candidate;
      }
    }
  }
  if (!configured && engine === "chromium" && process.platform === "linux") {
    return ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"].find(isExecutableFile);
  }
  return undefined;
}

function truncateWords(text: string, limit: number): string {
  const trimmed = text.trimEnd();
  if (trimmed.length <= limit) return trimmed;
  const end = limit - 3;
  const prefix = trimmed.slice(0, end);
  const words = /\s/.test(trimmed[end]!) ? prefix : prefix.replace(/\S+$/, "");
  return words.trimEnd() + "...";
}

function browserInstallError(engine: BrowserEngine, cause?: unknown): Error {
  return new Error(`kiku could not find the Playwright ${engine} executable. Install it with: npx playwright-core install ${engine}`, { cause });
}

export function chromiumSandboxOptions(uid: number | undefined, ci: string | undefined) {
  // Playwright adds --no-sandbox itself when chromiumSandbox is false.
  return { chromiumSandbox: !(uid === 0 || ci === "true" || ci === "1") };
}

export function requireHttpUrl(value: string, base?: string): URL {
  if (!URL.canParse(value, base)) throw new Error("Target URL must be HTTP or HTTPS");
  const url = new URL(value, base);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Target URL must be HTTP or HTTPS");
  return url;
}

export function validateStorageState(path?: string): void {
  if (path === undefined) return;
  try {
    accessSync(path, constants.R_OK);
    if (!statSync(path).isFile()) throw new Error("Not a file");
  } catch (cause) {
    throw new Error(`Cannot read storageStatePath: ${path}`, { cause });
  }
}

export function routeChanged(requested: string, final: string): boolean {
  return differentRoute(requested, final);
}

function buildFixHints(
  code: ViolationCode,
  cause: string,
  contract?: CompiledContract,
  measured?: Record<string, number | string>
): { cause: string; suggestedActions: string[] } {
  const layerHint = contract
    ? `Use contract layer token: ${contract.layers.order.map((l) => `layer-${l}`).join(", ")}`
    : "Use contract layer tokens instead of raw z-index";

  switch (code) {
    case "HTTP_STATUS_ERROR":
      return { cause, suggestedActions: ["Verify the route and restore a successful document response"] };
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
    case "MODAL_SCROLL_BLOCKED":
      return {
        cause,
        suggestedActions: [
          "Keep the active dialog's scroll container in the scroll lock allowlist. Cancel touchmove only on the background.",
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
    case "NESTED_ESCAPE_CLOSED_PARENT": {
      const childKind = typeof measured?.childKind === "string" ? measured.childKind : "nested overlay";
      return {
        cause,
        suggestedActions: [
          `Call event.stopPropagation() / event.preventDefault() in the innermost ${childKind} Escape handler so Escape closes only the top-most layer and keeps the parent dialog open`,
        ],
      };
    }
    case "FOCUS_NOT_RESTORED":
      return {
        cause,
        suggestedActions: ["Restore focus to the opening trigger element after closing overlay"],
      };
    case "FOCUS_RING_INVISIBLE": {
      if (typeof measured?.ringContrastRatio === "number") {
        const adj = typeof measured.adjacentBg === "string" ? ` against ${measured.adjacentBg}` : "";
        return {
          cause,
          suggestedActions: [
            `Increase focus ring color contrast to at least 3:1${adj} using a high-contrast border/accent token (WCAG 2.2 SC 1.4.11 / 2.4.13)`,
          ],
        };
      }
      return {
        cause,
        suggestedActions: [
          "Add visible focus-visible:outline-2 or focus-visible:ring-2 using contract border/accent token",
        ],
      };
    }
    case "FOCUS_OBSCURED": {
      const obscurer = typeof measured?.obscuredBy === "string" ? measured.obscuredBy : "the fixed/sticky overlay";
      const edge = measured?.obscurerEdge;
      const inset = measured?.obscurerInset;
      const container = measured?.scrollContainer;
      const action = edge && typeof inset === "number" && container
        ? `Try scroll-padding-${edge}: ${inset}px on ${container} for scrolling targets. Reserve space for ${obscurer} at the ${edge} edge and recheck Tab and Shift+Tab.`
        : `Move the focus target clear of ${obscurer} or change the overlapping layout. Recheck Tab and Shift+Tab.`;
      return { cause, suggestedActions: [action] };
    }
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
    case "COMPUTED_CONTRAST_FAIL":
      return { cause, suggestedActions: ["Increase text contrast and recheck every affected theme and width"] };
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
    case "UNBALANCED_GRID_ROW":
      return {
        cause,
        suggestedActions: [
          "Wrap sibling columns in symmetric card containers with align-items: stretch, align paired footers on a shared baseline, and balance column content to avoid large dead vertical voids",
        ],
      };
    case "AI_SLOP_PATTERN": {
      const pattern = measured?.pattern;
      if (pattern === "oversized-card-radius") {
        return { cause, suggestedActions: [`Reduce the card radius to ${measured?.maxAllowedPx}px or less`] };
      }
      if (pattern === "excessive-badge-clutter") {
        return { cause, suggestedActions: ["Replace surplus decorative badges with plain text"] };
      }
      if (pattern === "split-color-heading") {
        return { cause, suggestedActions: ["Use one text color for the heading"] };
      }
      if (pattern === "centered-hero-cliche") {
        return { cause, suggestedActions: ["Align the hero heading to the start edge"] };
      }
      return { cause, suggestedActions: ["Match the layout to the aesthetics contract"] };
    }
    case "BROKEN_MEDIA":
      return {
        cause,
        suggestedActions: [
          "Verify the image URL resolves with non-zero naturalWidth, or apply object-fit: cover/contain to preserve the natural aspect ratio",
        ],
      };
    case "TOUCH_TARGET_CROWDING":
      return {
        cause,
        suggestedActions: [
          "Increase spacing between adjacent interactive controls to at least 4px or enlarge controls to >= 44px (WCAG 2.2 SC 2.5.8)",
        ],
      };
    case "HEADING_HIERARCHY_BROKEN":
      return {
        cause,
        suggestedActions: [
          "Use sequential heading levels without skipping (h1 -> h2 -> h3), keep a single visible h1 per document, and set the lang attribute on <html>",
        ],
      };
    case "MISSING_ACCESSIBLE_NAME":
      return {
        cause,
        suggestedActions: [
          "Provide a non-empty accessible name via visible text, aria-label, aria-labelledby, associated <label>, or descriptive img alt (use alt=\"\" for decorative images)",
        ],
      };
    case "BROKEN_ARIA_REFERENCE":
      return {
        cause,
        suggestedActions: [
          "Point aria-labelledby, aria-describedby, aria-controls, aria-activedescendant, and <label for> to a single existing unique id in the document",
        ],
      };
    case "POSITIVE_TABINDEX":
      return {
        cause,
        suggestedActions: [
          "Remove positive tabindex (> 0) and rely on natural DOM order with tabindex=\"0\" or roving tabindex=\"-1\" (WCAG 2.4.3)",
        ],
      };
    case "NESTED_INTERACTIVE":
      return {
        cause,
        suggestedActions: [
          "Avoid nesting interactive controls (<button>, <a href>, <input>, <summary>, ARIA controls) inside another interactive control; make them siblings instead",
        ],
      };
    case "INVALID_ARIA_STATE":
      if (measured?.inactivePanelExposed) return { cause, suggestedActions: [
        "Hide the previous tabpanel with hidden, display: none or aria-hidden before revealing its replacement.",
      ] };
      if (measured?.listboxVisible) return { cause, suggestedActions: [
        "Set aria-expanded on the combobox to true while its listbox is visible, even when the input becomes disabled.",
      ] };
      if (measured?.touchClosed) return { cause, suggestedActions: [
        "Keep the listbox open after a tap. Avoid activating an option under the finger with the same gesture.",
      ] };
      if (measured?.disabledChanged) return { cause, suggestedActions: [
        "Use native disabled or prevent the default click and ignore state changes while aria-disabled is true.",
      ] };
      if (measured?.siblingMenusOpen) {
        return {
          cause,
          suggestedActions: ["Close the previous menu and set its trigger’s aria-expanded to false when opening a sibling menu."],
        };
      }
      return {
        cause,
        suggestedActions: [
          "Use valid WAI-ARIA 1.2 state/property token values (for example \"true\"/\"false\" instead of \"yes\"/\"1\"/\"active\")",
        ],
      };
    case "KEYBOARD_NAV_BROKEN":
      if (measured?.key === "typeahead") {
        return {
          cause,
          suggestedActions: ["Match menu typeahead against the accessible name. Exclude aria-hidden decorations from the search text."],
        };
      }
      if (measured?.pointerOverride) {
        return {
          cause,
          suggestedActions: ["Keep keyboard selection while scrolling the menu. Change the highlight only after the pointer moves."],
        };
      }
      if (measured?.key === "Home" || measured?.key === "End") {
        return {
          cause,
          suggestedActions: [
            `Let ${measured.key} move the caret while the combobox is closed. Handle option navigation only when its list is open.`,
          ],
        };
      }
      if (measured?.key === "Tab") {
        if (measured.role === "listbox" && measured.inert) {
          return {
            cause,
            suggestedActions: ["Keep the open listbox and its wrapper out of the inert background. Focus the options and let Tab move to the next control."],
          };
        }
        return {
          cause,
          suggestedActions: [measured.role === "popover"
            ? "Move focus into the open popover before removing its focus guard"
            : "Allow Tab to close the menu and move focus to the next control"],
        };
      }
      if (measured?.key === "Enter/Space") {
        return {
          cause,
          suggestedActions: [
            "Replace non-native trigger with a native <button type=\"button\"> or handle Enter and Space in onKeyDown (calling preventDefault() on Space)",
          ],
        };
      }
      if (measured?.key === "Space" && measured?.role === "switch") {
        return {
          cause,
          suggestedActions: [
            "Use a native <button type=\"button\" role=\"switch\"> or <input type=\"checkbox\" role=\"switch\">, or handle Space in onKeyDown (calling preventDefault()) to toggle aria-checked",
          ],
        };
      }
      if (measured?.tabCount) {
        return { cause, suggestedActions: [
          `Move focus to the next enabled tab on ${measured.key}. In automatic mode, update aria-selected too.`,
        ] };
      }
      if (measured?.role === "listbox" && measured?.witnessKey) {
        return {
          cause,
          suggestedActions: [
            "When ArrowUp or ArrowDown opens a collapsed listbox, activate the selected option or the first/last option immediately instead of waiting for a second arrow key",
          ],
        };
      }
      if (measured?.role === "combobox") {
        return {
          cause,
          suggestedActions: [
            "Wire ArrowDown/ArrowUp on the combobox input/trigger to open the listbox and move aria-activedescendant / aria-selected across role=\"option\" items",
          ],
        };
      }
      return {
        cause,
        suggestedActions: [
          "Wire ArrowDown/ArrowUp (menu/combobox) or ArrowLeft/ArrowRight (tabs) keyboard navigation",
        ],
      };
  }
}

function canonicalRouteKey(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url;
  }
}

function normalizeDeltaCacheKey(url: string, targetSelector?: string): string {
  let normUrl = url;
  try {
    const parsed = new URL(url);
    normUrl = `${parsed.origin}${parsed.pathname}${parsed.search}`;
  } catch {
    // keep raw url fallback
  }
  return targetSelector !== undefined ? `${normUrl}##target=${targetSelector}` : normUrl;
}

function aggregateMultiRouteDelta(
  entries: readonly MultiRouteVerifyEntry[]
): MultiRouteVerifyReport["delta"] {
  if (entries.length === 0 || entries.some((entry) => entry.report.delta === undefined)) return undefined;
  return {
    fixed: [...new Set(entries.flatMap((entry) => entry.report.delta?.fixed ?? []))],
    remaining: [...new Set(entries.flatMap((entry) => entry.report.delta?.remaining ?? []))],
    newlyIntroduced: [...new Set(entries.flatMap((entry) => entry.report.delta?.newlyIntroduced ?? []))],
  };
}

const panelActionLabels = {
  "tab-panel": "Arrow hides inactive tabpanel",
  "combobox-expanded": "Click syncs combobox expanded state",
  "listbox-touch": "Touch opens listbox",
  "disabled-toggle": "Click preserves disabled state",
  entry: "Enter dialog",
  backward: "Shift+Tab containment",
  forward: "Tab containment",
  "tab-entry": "Tab enters popover",
  "tab-exit": "Tab exits menu",
  arrows: "Arrow navigation",
  escape: "Escape closes panel",
  return: "Escape returns focus",
  parent: "Escape preserves parent",
  "listbox-reopen": "Listbox keyboard reopen",
  "menu-sibling": "Click switches sibling menu",
  "menu-scroll": "Arrow scrolls menu",
  "menu-typeahead": "Menu typeahead",
  "listbox-tab": "Tab exits listbox",
  "touch-scroll": "Touch scrolls dialog",
} as const;

function violationSubKey(code: string, measured: Readonly<Record<string, unknown>>): string {
  if (code === "KEYBOARD_NAV_BROKEN") {
    if (measured.key === "typeahead") return `${code}:menu-typeahead`;
    if (measured.role === "listbox" && measured.witnessKey) return `${code}:listbox-reopen`;
    if (measured.role === "listbox" && measured.inert) return `${code}:listbox-tab`;
    if (measured.pointerOverride) return `${code}:menu-scroll`;
    if (measured.role === "popover" && measured.key === "Tab") return `${code}:popover-tab`;
    if (measured.key === "Tab" || measured.key === "Home" || measured.key === "End") {
      return code + ":" + measured.key;
    }
  }
  return code === "AI_SLOP_PATTERN" && typeof measured["pattern"] === "string"
    ? `${code}:${measured["pattern"]}`
    : code;
}

// Bind each on-disk scope to its exact evidence. An older writer may replace
// the ID list or discard the interaction checks while preserving other keys.
function snapshotScope(key: string, scope: string, ids: readonly string[], checks: readonly string[]) {
  return createHash("sha256").update(JSON.stringify([key, scope, ids, checks])).digest("hex").slice(0, 32);
}

type DeltaSnapshot = {
  routes?: Record<string, string[]>;
  modalChecks?: Record<string, string[]>;
  deltaScopes?: Record<string, string>;
};

// Trust the mount above the checkout, but never a redirected cache file
// or cache directory. Check intermediate directories inside the workspace.
function snapshotPath(manifest: string): string {
  const dir = resolve(dirname(manifest));
  const path = join(dir, "last-oracle.json");
  const components = [path, dir];
  const roots = new Set([process.cwd()]);
  try { roots.add(realpathSync(process.cwd())); } catch {}
  // Match the checkout boundary even when the absolute manifest uses an
  // alias of cwd. Keep the original paths for lstat so links remain visible.
  const parents: string[] = [];
  for (let parent = dirname(dir); dirname(parent) !== parent; parent = dirname(parent)) {
    let workspace = roots.has(parent);
    if (!workspace && ![...roots].some(root => parent.startsWith(root + sep))) {
      try { workspace = roots.has(realpathSync(parent)); } catch {}
    }
    if (workspace) {
      components.push(...parents);
      break;
    }
    parents.push(parent);
  }
  for (const component of components.reverse()) {
    const stat = lstatSync(component, { throwIfNoEntry: false });
    if (stat && (component === path ? !stat.isFile() : !stat.isDirectory())) {
      throw new Error("Unsafe oracle snapshot path");
    }
  }
  return path;
}

function readSnapshot(path: string): DeltaSnapshot {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return JSON.parse(readFileSync(fd, "utf8"));
  } finally {
    closeSync(fd);
  }
}

function writeSnapshot(path: string, payload: object) {
  const tmp = join(dirname(path), `last-oracle.${process.pid}.${randomUUID()}.tmp`);
  const fd = openSync(tmp, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, JSON.stringify(payload, null, 2));
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  } catch (error) {
    try { unlinkSync(tmp); } catch {}
    throw error;
  }
}

// Keep the original URL/target entry readable across upgrades. Additional
// scopes use keys that cannot collide with URL or targeted route keys.
function snapshotKey(snapshot: DeltaSnapshot, key: string, scope: string): string {
  const ids = snapshot.routes?.[key];
  const checks = snapshot.modalChecks?.[key] ?? [];
  const proof = snapshot.deltaScopes?.[key];
  if (typeof proof !== "string" || !Array.isArray(ids) || !Array.isArray(checks) ||
      proof === snapshotScope(key, scope, ids, checks)) return key;
  return JSON.stringify([key, scope]);
}

type RouteBaselines = {
  current: readonly string[];
  byScope: ReadonlyMap<string, { ids: readonly string[]; checks: readonly string[] }>;
};

function stableViolationId(code: string, selector: string, viewport: string, routeKey = ""): string {
  const payload = routeKey ? `${routeKey}|${code}|${selector}|${viewport}` : `${code}|${selector}|${viewport}`;
  return createHash("sha256")
    .update(payload)
    .digest("hex")
    .slice(0, 10);
}

interface OraclePage {
  url(): string;
  goto(url: string): Promise<unknown>;
  evaluate<R>(evaluate: () => R): Promise<Awaited<R>>;
  close(): Promise<void>;
}

interface OracleContext {
  newPage(): Promise<OraclePage>;
  close(): Promise<void>;
}

/** Basic browser API available without installing the optional peer's declarations. */
export interface OracleBrowser {
  newPage(): Promise<OraclePage>;
  newContext(): Promise<OracleContext>;
  isConnected(): boolean;
  browserType(): { name(): string };
  close(): Promise<void>;
}

declare global {
  interface KikuBrowserTypes {}
}
type BrowserHandle<T> = T extends { browser: infer B extends OracleBrowser } ? B : OracleBrowser;

export interface CachedViolationContext {
  readonly emulateIPhone?: boolean;
  readonly url: string;
  readonly viewports: readonly string[];
  readonly browser?: BrowserEngine;
  readonly contract?: CompiledContract;
  readonly allowRedirects?: boolean;
  readonly timeoutBudgetMs?: number;
  readonly storageStatePath?: string;
  readonly mode?: "route" | "component";
  readonly targetSelector?: string;
  readonly blockMutations?: "probe-only" | "always";
  readonly aesthetics?: Partial<AestheticsContract>;
  readonly manifestPath?: string;
  readonly acceptBaseline?: boolean;
}

interface BorderlineOwnTransform {
  mat: [number, number, number, number];
  e: number;
  f: number;
  ox: number;
  oy: number;
}

type BorderlineShadowClip =
  | {
      kind: "poly";
      points: Array<[number, number]>;
    }
  | {
      kind: "box";
      width: number;
      height: number;
      bT: number;
      bR: number;
      bB: number;
      bL: number;
      pT: number;
      pR: number;
      pB: number;
      pL: number;
      overflowX: string;
      overflowY: string;
      overflowClipMargin: string;
      composited: boolean;
      radii: [string, string, string, string];
      mat: [number, number, number, number];
      tx: number;
      ty: number;
      own: BorderlineOwnTransform;
    };

interface BorderlineTextProbe {
  text: string;
  lang: string;
  fontStyle: string;
  fontWeight: string;
  fontStretch: string;
  fontSize: string;
  lineHeight: string;
  fontFamily: string;
  fontVariantCaps: string;
  fontVariantLigatures: string;
  fontVariantNumeric: string;
  fontVariantEastAsian: string;
  fontVariantPosition: string;
  fontFeatureSettings: string;
  fontVariationSettings: string;
  fontOpticalSizing: string;
  fontSynthesis: string;
  fontKerning: string;
  color: string;
  webkitTextFillColor: string;
  textTransform: string;
  textAlign: string;
  textAlignLast: string;
  textJustify: string;
  textOverflow: string;
  direction: string;
  unicodeBidi: string;
  textIndent: string;
  letterSpacing: string;
  wordSpacing: string;
  tabSize: string;
  whiteSpace: string;
  overflowWrap: string;
  wordBreak: string;
  hyphens: string;
  lineBreak: string;
  writingMode: string;
  textOrientation: string;
  textShadow: string;
  textDecorationLine: string;
  textDecorationColor: string;
  textDecorationStyle: string;
  textDecorationThickness: string;
  textDecorationSkipInk: string;
  textUnderlineOffset: string;
  textUnderlinePosition: string;
  textEmphasisStyle: string;
  textEmphasisColor: string;
  textEmphasisPosition: string;
  webkitTextStrokeWidth: string;
  webkitTextStrokeColor: string;
  paddingTop: string;
  paddingRight: string;
  paddingBottom: string;
  paddingLeft: string;
  overflowX: string;
  overflowY: string;
  overflowClipMargin: string;
  filter: string;
  clipPath: string;
}

interface BorderlineShadowSpec {
  id: number;
  dpr: number;
  width: number;
  height: number;
  elLeft: number;
  elTop: number;
  boxShadow: string;
  borderTopLeftRadius: string;
  borderTopRightRadius: string;
  borderBottomRightRadius: string;
  borderBottomLeftRadius: string;
  borderTopWidth: string;
  borderRightWidth: string;
  borderBottomWidth: string;
  borderLeftWidth: string;
  opacity: number;
  composited: boolean;
  matrix: [number, number, number, number];
  own: BorderlineOwnTransform;
  clips: BorderlineShadowClip[];
  textProbe?: BorderlineTextProbe;
}

// Playwright routes frame sockets, but worker globals have their own native
// WebSocket. This function runs in a worker, including before its first import.
function blockWorkerSockets() {
  if (Object.hasOwn(WebSocket, "__kikuBlocked")) return;
  const log = () => console.debug("kiku:blocked-worker-websocket");
  WebSocket.prototype.send = log;
  Object.defineProperty(WebSocket, "__kikuBlocked", { value: true });
  globalThis.WebSocket = new Proxy(WebSocket, {
    construct() {
      log();
      const socket = Object.assign(new EventTarget(), {
        readyState: WebSocket.CLOSED, send: log, close() {},
        onclose: null as ((event: CloseEvent) => void) | null,
      });
      queueMicrotask(() => {
        const event = new CloseEvent("close", { code: 1008 });
        socket.dispatchEvent(event);
        socket.onclose?.(event);
      });
      return socket;
    },
  });
}

function isStrictLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (parsed.username !== "" || parsed.password !== "") return false;
    return parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]";
  } catch {
    return false;
  }
}

function isStrictLoopbackWsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") return false;
    if (parsed.username !== "" || parsed.password !== "") return false;
    return parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]";
  } catch {
    return false;
  }
}

function escapeHtmlAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Playwright never routes the subsequent request after continuing a redirect.
// Follow same-origin hops individually, guarding the final script before it
// starts. Leave other redirects (including native error handling) to the browser.
async function fetchWorkerEntry(route: Route, loopbackOnly = false) {
  let url = new URL(route.request().url());
  for (let hops = 0; hops <= 20; hops++) {
    if (loopbackOnly && !isStrictLoopbackUrl(url.href)) return null;
    const response = await route.fetch({ url: url.href, maxRedirects: 0 });
    if (response.status() < 300 || response.status() >= 400) return response;
    const location = response.headers()["location"];
    await response.dispose();
    if (!location || !URL.canParse(location, url)) return null;
    const next = new URL(location, url);
    if (next.origin !== url.origin || !/^https?:$/.test(next.protocol) || next.username || next.password) return null;
    if (loopbackOnly && !isStrictLoopbackUrl(next.href)) return null;
    url = next;
  }
  return null;
}

// A worker request can overtake the binding call its constructor made just before.
// A round trip to that frame delivers the call first. A frame still waiting for its
// document answers only once that arrives, so ask no other frame. The cap keeps a
// frame that never answers from holding the worker.
async function drainBindings(route: Route) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      route.request().frame().evaluate(() => 0),
      new Promise(resolve => { timer = setTimeout(resolve, 1000); }),
    ]);
  } catch {
    // The frame is gone, so no further binding call can come from it.
  } finally {
    clearTimeout(timer);
  }
}

type ClassicPrologue = "strict" | "sloppy" | "trivia" | "unknown";

// Also serialized into the page's init script. Keep this scanner self-contained.
// A chunk boundary is not EOF: the next bytes may continue a string or comment.
function classicWorkerPrologue(text: string, complete: boolean): ClassicPrologue {
  const trivia = /\s+|\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?\*\//y;
  let offset = 0;
  const skipTrivia = () => {
    trivia.lastIndex = offset;
    while (trivia.test(text)) offset = trivia.lastIndex;
    return !complete && (offset === text.length || text.startsWith("/*", offset) ||
      (offset === text.length - 1 && text[offset] === "/"));
  };
  if (skipTrivia()) return "unknown";
  if (offset === text.length) return "trivia";
  while (offset < text.length) {
    const start = offset;
    const quote = text[offset++];
    if (quote !== "'" && quote !== '"') return "sloppy";
    while (offset < text.length && text[offset] !== quote) {
      if (text[offset++] === "\\") offset++;
    }
    if (offset >= text.length) return complete ? "sloppy" : "unknown";
    const end = ++offset;
    if (skipTrivia()) return "unknown";
    if (text[offset] === ";") offset++;
    else if (offset < text.length) {
      if (!/[\r\n\u2028\u2029]/.test(text.slice(end, offset))) return "sloppy";
      // A newline only terminates the directive if the expression cannot
      // continue. Postfix ++ and -- cannot cross that newline.
      const next = text[offset]!;
      if (next === "+" || next === "-" || next === "!") {
        if (!complete && offset + 1 === text.length) return "unknown";
        if (next === "!" ? text[offset + 1] === "=" : text[offset + 1] !== next) return "sloppy";
      } else if (".([?,*/%&|^<>=`".includes(next)) return "sloppy";
      else if (next === "i") {
        const rest = text.slice(offset);
        if (!complete && "instanceof".startsWith(rest)) return "unknown";
        if (/^(?:in|instanceof)(?![$\w])/.test(rest)) return "sloppy";
      }
    }
    // Escaped spellings are directives but cannot enable strict mode.
    if (text.slice(start + 1, end - 1) === "use strict") return "strict";
    if (skipTrivia()) return "unknown";
  }
  return complete ? "sloppy" : "unknown";
}

function classicWorkerPrefix(body: Buffer, guard: string): string {
  const strict = classicWorkerPrologue(body.toString("utf8"), true) === "strict";
  return `${strict ? '"use strict";' : ""}${guard};\n`;
}

type VerificationReplay = { scope: string; ids: readonly string[]; failed: readonly string[] };
type RouteReplay = readonly (VerificationReplay & { url: string })[];
const freshReplay: VerificationReplay = { scope: "", ids: [], failed: [] };

export class KikuOracleEngine {
  private browser: Browser | null = null;
  private browserLaunch: { engine: BrowserEngine; promise: Promise<Browser> } | null = null;
  private closeGeneration = 0;
  private shadowProbeContexts = new Map<number, { context: BrowserContext; page: Page; blank: Buffer; blankDark: Buffer | null; queue: Promise<void> }>();
  private shadowProbeLaunches = new Map<number, Promise<{ context: BrowserContext; page: Page; blank: Buffer; blankDark: Buffer | null; queue: Promise<void> }>>();
  private shadowProbeCache = new Map<string, boolean>();
  private lastViolationsById = new Map<string, OracleViolation>();
  private lastViolationContextById = new Map<string, CachedViolationContext>();
  private lastViolationIdsByUrl = new Map<string, RouteBaselines>();
  // MCP can roll back a speculative verification in any of the route's scopes.
  private savedBaselines = new WeakMap<readonly string[], RouteBaselines>();
  private lastViolationScreenshotsById = new Map<string, string>();
  private lastDiscoveredLinksByUrl = new Map<string, string[]>();

  private readonly defaultEngine: BrowserEngine;

  constructor(options?: { browser?: BrowserEngine }) {
    this.defaultEngine = options?.browser ?? "chromium";
  }

  async ensureBrowser<T extends OracleBrowser = BrowserHandle<KikuBrowserTypes>>(engine?: BrowserEngine): Promise<T>;
  async ensureBrowser(engine: BrowserEngine = this.defaultEngine): Promise<OracleBrowser> {
    if (!this.browserLaunch && this.browser?.isConnected() && this.browser.browserType().name() === engine) {
      return this.browser;
    }
    if (this.browserLaunch?.engine === engine) {
      const pending = await this.browserLaunch.promise;
      if (!this.browserLaunch && pending.isConnected() && this.browser === pending) return pending;
    }

    const previousLaunch = this.browserLaunch;
    const launchGen = this.closeGeneration;
    const launchPromise = (async (): Promise<Browser> => {
      if (previousLaunch) {
        try {
          await previousLaunch.promise;
        } catch {
          // ignore failed previous engine launch
        }
      }
      if (this.closeGeneration !== launchGen) {
        throw new Error("Oracle engine was closed while launching browser");
      }
      if (this.browser?.isConnected() && this.browser.browserType().name() === engine) {
        return this.browser;
      }
      if (this.browser) {
        const prev = this.browser;
        this.browser = null;
        await this.closeShadowProbes();
        await prev.close();
      }

      let playwright: typeof import("playwright-core");
      try {
        playwright = await import("playwright-core");
      } catch (err) {
        throw new Error(
          `kiku runtime oracle requires optional peer dependency "playwright-core". Install it with: npm i -D playwright-core (${err instanceof Error ? err.message : String(err)})`
        );
      }
      const browserType = playwright[engine];
      const executablePath = resolveBrowserExecutable(engine, browserType.executablePath());
      if (!executablePath) throw browserInstallError(engine);
      try {
        const launched = await browserType.launch({
          headless: true,
          executablePath,
          ...(engine === "chromium" ? { ...chromiumSandboxOptions(process.getuid?.(), process.env.CI), args: ["--disable-gpu", "--disable-dev-shm-usage"] } : {}),
        });
        if (this.closeGeneration !== launchGen) {
          await launched.close();
          throw new Error("Oracle engine was closed while launching browser");
        }
        this.browser = launched;
        return launched;
      } catch (err) {
        if (err instanceof Error && err.message.includes("Executable doesn't exist")) {
          throw browserInstallError(engine, err);
        }
        throw err;
      }
    })();

    this.browserLaunch = { engine, promise: launchPromise };
    try {
      return await launchPromise;
    } finally {
      if (this.browserLaunch?.promise === launchPromise) {
        this.browserLaunch = null;
      }
    }
  }

  private async closeShadowProbes(): Promise<void> {
    const entries = Array.from(this.shadowProbeContexts.values());
    const launches = Array.from(this.shadowProbeLaunches.values());
    this.shadowProbeContexts.clear();
    this.shadowProbeLaunches.clear();
    this.shadowProbeCache.clear();
    for (const entry of entries) {
      await entry.context.close().catch(() => {});
    }
    for (const pending of launches) {
      await pending.then((entry) => entry.context.close().catch(() => {})).catch(() => {});
    }
  }

  private async getShadowProbe(
    browser: Browser,
    dpr: number,
  ): Promise<{ context: BrowserContext; page: Page; blank: Buffer; blankDark: Buffer | null; queue: Promise<void> }> {
    const key = Math.round(dpr * 100) / 100 || 1;
    const existing = this.shadowProbeContexts.get(key);
    if (existing && !existing.page.isClosed() && !existing.context.isClosed?.() &&
        existing.context.browser() === browser && browser.isConnected()) return existing;
    if (existing) {
      this.shadowProbeContexts.delete(key);
      void existing.context.close().catch(() => {});
    }
    const inFlight = this.shadowProbeLaunches.get(key);
    if (inFlight) return inFlight;
    const gen = this.closeGeneration;
    const launch = (async () => {
      const context = await browser.newContext({
        viewport: { width: 160, height: 160 },
        deviceScaleFactor: key,
      });
      try {
        const page = await context.newPage();
        const omitBackground = browser.browserType().name() !== "firefox";
        await page.setContent(
          `<!doctype html><style>html,body{margin:0;padding:0;background:${omitBackground ? "transparent" : "#fff"};overflow:hidden}</style>` +
          '<div id="root" style="position:fixed;left:0;top:0;width:160px;height:160px;overflow:hidden"></div>',
        );
        const blank = await page.screenshot(omitBackground ? { omitBackground: true } : undefined);
        let blankDark: Buffer | null = null;
        if (!omitBackground) {
          await page.evaluate(() => {
            document.documentElement.style.background = "#000";
            document.body.style.background = "#000";
          });
          blankDark = await page.screenshot();
          await page.evaluate(() => {
            document.documentElement.style.background = "#fff";
            document.body.style.background = "#fff";
          });
        }
        if (this.closeGeneration !== gen) {
          throw new Error("Oracle engine closed while creating shadow probe");
        }
        const entry = { context, page, blank, blankDark, queue: Promise.resolve() };
        // Crashed renderers may still report isClosed() === false.
        page.once("crash", () => {
          if (this.shadowProbeContexts.get(key) === entry) this.shadowProbeContexts.delete(key);
          void context.close().catch(() => {});
        });
        this.shadowProbeContexts.set(key, entry);
        return entry;
      } catch (err) {
        await context.close().catch(() => {});
        throw err;
      }
    })();
    this.shadowProbeLaunches.set(key, launch);
    try {
      return await launch;
    } finally {
      if (this.shadowProbeLaunches.get(key) === launch) this.shadowProbeLaunches.delete(key);
    }
  }

  private shadowProbeCacheKey(browser: Browser, spec: BorderlineShadowSpec): string {
    return JSON.stringify([
      browser.browserType().name(),
      spec.dpr,
      spec.width,
      spec.height,
      spec.elLeft,
      spec.elTop,
      spec.boxShadow,
      spec.borderTopLeftRadius,
      spec.borderTopRightRadius,
      spec.borderBottomRightRadius,
      spec.borderBottomLeftRadius,
      spec.borderTopWidth,
      spec.borderRightWidth,
      spec.borderBottomWidth,
      spec.borderLeftWidth,
      spec.opacity,
      spec.composited,
      spec.matrix,
      spec.own,
      spec.clips,
      spec.textProbe ?? null,
    ]);
  }

  private async measureIsolatedShadowPainted(
    browser: Browser,
    spec: BorderlineShadowSpec,
    maxDeadline?: number,
  ): Promise<boolean | null> {
    const cacheKey = this.shadowProbeCacheKey(browser, spec);
    const cached = this.shadowProbeCache.get(cacheKey);
    if (typeof cached === "boolean") return cached;
    const timeLeft = () => (maxDeadline !== undefined ? Math.floor(maxDeadline - performance.now()) : 2000);
    if (timeLeft() <= 15) return null;
    const gen = this.closeGeneration;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const work = (async () => {
        const probe = await this.getShadowProbe(browser, spec.dpr);
        // Serialize DOM mutation through screenshot on the shared per-DPR probe page so parallel viewports cannot overwrite each other.
        const prev = probe.queue;
        let release!: () => void;
        probe.queue = new Promise<void>((resolve) => { release = resolve; });
        await prev;
        try {
          const cachedAfterLock = this.shadowProbeCache.get(cacheKey);
          if (typeof cachedAfterLock === "boolean") return cachedAfterLock;
          if (this.closeGeneration !== gen || probe.page.isClosed()) return null;
          if (timeLeft() <= 10) return null;
          await probe.page.evaluate(({ s, opaqueBg }) => {
          if (opaqueBg) {
            document.documentElement.style.background = "#fff";
            document.body.style.background = "#fff";
          }
          const formatLinear = (ma: number, mb: number, mc: number, md: number): string => {
            const sx = Math.hypot(ma, mb);
            const det = ma * md - mb * mc;
            if (sx <= 1e-6 || Math.abs(det) <= 1e-6) return `matrix(${ma}, ${mb}, ${mc}, ${md}, 0, 0)`;
            const angle = Math.atan2(mb, ma);
            const sy = det / sx;
            const skew = Math.atan((ma * mc + mb * md) / det);
            const parts: string[] = [];
            if (Math.abs(angle) > 1e-6) parts.push(`rotate(${(angle * 180) / Math.PI}deg)`);
            if (Math.abs(skew) > 1e-6) parts.push(`skewX(${(skew * 180) / Math.PI}deg)`);
            const rx = Math.abs(sx - 1) <= 1e-5 ? 1 : sx;
            const ry = Math.abs(sy - 1) <= 1e-5 ? 1 : (Math.abs(sy + 1) <= 1e-5 ? -1 : sy);
            if (rx !== 1 || ry !== 1) parts.push(`scale(${rx}, ${ry})`);
            return parts.length > 0 ? parts.join(" ") : "none";
          };
          const toLocalFrame = (
            curMat: [number, number, number, number],
            curTx: number,
            curTy: number,
            targetMat: [number, number, number, number],
            targetTx: number,
            targetTy: number,
          ): { mat: [number, number, number, number]; tx: number; ty: number } => {
            const [ca, cb, cc, cd] = curMat;
            const det = ca * cd - cb * cc;
            if (Math.abs(det) <= 1e-6) return { mat: targetMat, tx: targetTx - curTx, ty: targetTy - curTy };
            const ia = cd / det;
            const ib = -cb / det;
            const ic = -cc / det;
            const id = ca / det;
            const [ta, tb, tc, td] = targetMat;
            let ra = ia * ta + ic * tb;
            let rb = ib * ta + id * tb;
            let rc = ia * tc + ic * td;
            let rd = ib * tc + id * td;
            if (Math.abs(ra - 1) < 1e-4 && Math.abs(rb) < 1e-4 && Math.abs(rc) < 1e-4 && Math.abs(rd - 1) < 1e-4) {
              ra = 1; rb = 0; rc = 0; rd = 1;
            }
            const dx = targetTx - curTx;
            const dy = targetTy - curTy;
            let relTx = ia * dx + ic * dy;
            let relTy = ib * dx + id * dy;
            if (Math.abs(relTx) < 1e-4) relTx = 0;
            if (Math.abs(relTy) < 1e-4) relTy = 0;
            return { mat: [ra, rb, rc, rd], tx: relTx, ty: relTy };
          };
          const placeBox = (
            node: HTMLElement,
            relTx: number,
            relTy: number,
            relMat: [number, number, number, number],
            pBL: number,
            pBT: number,
            own: BorderlineOwnTransform,
          ) => {
            const matMatch =
              Math.abs(relMat[0] - own.mat[0]) < 1e-3 &&
              Math.abs(relMat[1] - own.mat[1]) < 1e-3 &&
              Math.abs(relMat[2] - own.mat[2]) < 1e-3 &&
              Math.abs(relMat[3] - own.mat[3]) < 1e-3;
            if (matMatch) {
              const [la, lb, lc, ld] = own.mat;
              const shiftX = own.ox - (la * own.ox + lc * own.oy) + own.e;
              const shiftY = own.oy - (lb * own.ox + ld * own.oy) + own.f;
              const lx = Math.round((relTx - shiftX) * 64) / 64;
              const ly = Math.round((relTy - shiftY) * 64) / 64;
              node.style.left = `${lx - pBL}px`;
              node.style.top = `${ly - pBT}px`;
              node.style.transformOrigin = `${own.ox}px ${own.oy}px`;
              const lin = formatLinear(own.mat[0], own.mat[1], own.mat[2], own.mat[3]);
              const parts: string[] = [];
              if (Math.abs(own.e) > 1e-4 || Math.abs(own.f) > 1e-4) parts.push(`translate(${own.e}px, ${own.f}px)`);
              if (lin !== "none") parts.push(lin);
              node.style.transform = parts.length > 0 ? parts.join(" ") : "none";
            } else {
              node.style.transformOrigin = "0 0";
              const lin = formatLinear(relMat[0], relMat[1], relMat[2], relMat[3]);
              if (lin === "none") {
                node.style.left = `${Math.round((relTx - pBL) * 64) / 64}px`;
                node.style.top = `${Math.round((relTy - pBT) * 64) / 64}px`;
                node.style.transform = "none";
              } else {
                node.style.left = "0px";
                node.style.top = "0px";
                node.style.transform = `translate(${relTx - pBL}px, ${relTy - pBT}px) ${lin}`;
              }
            }
          };
          const root = document.getElementById("root");
          if (!root) return;
          root.textContent = "";
          let host: HTMLElement = root;
          let curMat: [number, number, number, number] = [1, 0, 0, 1];
          let curTx = 0;
          let curTy = 0;
          let parentBL = 0;
          let parentBT = 0;
          for (const cl of s.clips) {
            if (cl.kind === "poly") {
              const wrap = document.createElement("div");
              wrap.style.position = "absolute";
              wrap.style.left = "0";
              wrap.style.top = "0";
              wrap.style.width = "160px";
              wrap.style.height = "160px";
              wrap.style.clipPath = `polygon(${cl.points.map(([x, y]) => `${x}px ${y}px`).join(",")})`;
              host.appendChild(wrap);
              host = wrap;
            } else {
              const rel = toLocalFrame(curMat, curTx, curTy, cl.mat, cl.tx, cl.ty);
              const outer = document.createElement("div");
              outer.style.position = "absolute";
              outer.style.boxSizing = "border-box";
              outer.style.width = `${cl.width}px`;
              outer.style.height = `${cl.height}px`;
              outer.style.borderStyle = "solid";
              outer.style.borderColor = "transparent";
              outer.style.borderTopWidth = `${cl.bT}px`;
              outer.style.borderRightWidth = `${cl.bR}px`;
              outer.style.borderBottomWidth = `${cl.bB}px`;
              outer.style.borderLeftWidth = `${cl.bL}px`;
              outer.style.paddingTop = `${cl.pT}px`;
              outer.style.paddingRight = `${cl.pR}px`;
              outer.style.paddingBottom = `${cl.pB}px`;
              outer.style.paddingLeft = `${cl.pL}px`;
              outer.style.borderTopLeftRadius = cl.radii[0];
              outer.style.borderTopRightRadius = cl.radii[1];
              outer.style.borderBottomRightRadius = cl.radii[2];
              outer.style.borderBottomLeftRadius = cl.radii[3];
              outer.style.overflowX = cl.overflowX;
              outer.style.overflowY = cl.overflowY;
              if (cl.overflowClipMargin) {
                (outer.style as CSSStyleDeclaration & { overflowClipMargin?: string }).overflowClipMargin = cl.overflowClipMargin;
              }
              if (cl.composited && cl.width <= 1024 && cl.height <= 1024) outer.style.willChange = "opacity";
              placeBox(outer, rel.tx, rel.ty, rel.mat, parentBL, parentBT, cl.own);
              host.appendChild(outer);
              host = outer;
              curMat = cl.mat;
              curTx = cl.tx;
              curTy = cl.ty;
              parentBL = cl.bL;
              parentBT = cl.bT;
            }
          }
          const elRel = toLocalFrame(curMat, curTx, curTy, s.matrix, s.elLeft, s.elTop);
          const el = document.createElement("div");
          el.style.position = "absolute";
          el.style.boxSizing = "border-box";
          el.style.borderStyle = "solid";
          el.style.borderColor = "transparent";
          el.style.width = `${s.width}px`;
          el.style.height = `${s.height}px`;
          el.style.borderTopWidth = s.borderTopWidth;
          el.style.borderRightWidth = s.borderRightWidth;
          el.style.borderBottomWidth = s.borderBottomWidth;
          el.style.borderLeftWidth = s.borderLeftWidth;
          el.style.borderTopLeftRadius = s.borderTopLeftRadius;
          el.style.borderTopRightRadius = s.borderTopRightRadius;
          el.style.borderBottomRightRadius = s.borderBottomRightRadius;
          el.style.borderBottomLeftRadius = s.borderBottomLeftRadius;
          if (s.textProbe) {
            const tp = s.textProbe;
            el.style.margin = "0";
            el.style.background = "transparent";
            el.style.boxShadow = "none";
            el.style.paddingTop = tp.paddingTop;
            el.style.paddingRight = tp.paddingRight;
            el.style.paddingBottom = tp.paddingBottom;
            el.style.paddingLeft = tp.paddingLeft;
            el.style.overflowX = tp.overflowX;
            el.style.overflowY = tp.overflowY;
            if (tp.overflowClipMargin) {
              (el.style as CSSStyleDeclaration & { overflowClipMargin?: string }).overflowClipMargin = tp.overflowClipMargin;
            }
            if (tp.filter && tp.filter !== "none") el.style.filter = tp.filter;
            if (tp.clipPath && tp.clipPath !== "none") el.style.clipPath = tp.clipPath;
            el.lang = tp.lang;
            el.style.fontStyle = tp.fontStyle;
            el.style.fontWeight = tp.fontWeight;
            el.style.fontStretch = tp.fontStretch;
            el.style.fontSize = tp.fontSize;
            el.style.lineHeight = tp.lineHeight;
            el.style.fontFamily = tp.fontFamily;
            el.style.fontVariantCaps = tp.fontVariantCaps;
            el.style.fontVariantLigatures = tp.fontVariantLigatures;
            el.style.fontVariantNumeric = tp.fontVariantNumeric;
            el.style.fontVariantEastAsian = tp.fontVariantEastAsian;
            el.style.fontVariantPosition = tp.fontVariantPosition;
            el.style.fontFeatureSettings = tp.fontFeatureSettings;
            if (tp.fontVariationSettings) el.style.fontVariationSettings = tp.fontVariationSettings;
            if (tp.fontOpticalSizing) el.style.fontOpticalSizing = tp.fontOpticalSizing;
            if (tp.fontSynthesis) el.style.fontSynthesis = tp.fontSynthesis;
            el.style.fontKerning = tp.fontKerning;
            el.style.color = tp.color;
            if (tp.webkitTextFillColor) {
              (el.style as CSSStyleDeclaration & { webkitTextFillColor?: string }).webkitTextFillColor = tp.webkitTextFillColor;
            }
            el.style.textTransform = tp.textTransform;
            el.style.textAlign = tp.textAlign;
            if (tp.textAlignLast) el.style.textAlignLast = tp.textAlignLast;
            if (tp.textJustify) {
              (el.style as CSSStyleDeclaration & { textJustify?: string }).textJustify = tp.textJustify;
            }
            el.style.textOverflow = tp.textOverflow;
            el.style.direction = tp.direction;
            el.style.unicodeBidi = tp.unicodeBidi;
            el.style.textIndent = tp.textIndent;
            el.style.letterSpacing = tp.letterSpacing;
            el.style.wordSpacing = tp.wordSpacing;
            el.style.tabSize = tp.tabSize;
            el.style.whiteSpace = tp.whiteSpace;
            el.style.overflowWrap = tp.overflowWrap;
            el.style.wordBreak = tp.wordBreak;
            el.style.hyphens = tp.hyphens;
            el.style.lineBreak = tp.lineBreak;
            el.style.writingMode = tp.writingMode;
            el.style.textOrientation = tp.textOrientation;
            el.style.textShadow = tp.textShadow;
            el.style.textDecorationLine = tp.textDecorationLine;
            if (tp.textDecorationColor) el.style.textDecorationColor = tp.textDecorationColor;
            if (tp.textDecorationStyle) el.style.textDecorationStyle = tp.textDecorationStyle;
            if (tp.textDecorationThickness) el.style.textDecorationThickness = tp.textDecorationThickness;
            if (tp.textDecorationSkipInk) el.style.textDecorationSkipInk = tp.textDecorationSkipInk;
            if (tp.textUnderlineOffset) el.style.textUnderlineOffset = tp.textUnderlineOffset;
            if (tp.textUnderlinePosition) el.style.textUnderlinePosition = tp.textUnderlinePosition;
            if (tp.textEmphasisStyle && tp.textEmphasisStyle !== "none") el.style.textEmphasisStyle = tp.textEmphasisStyle;
            if (tp.textEmphasisColor) el.style.textEmphasisColor = tp.textEmphasisColor;
            if (tp.textEmphasisPosition) el.style.textEmphasisPosition = tp.textEmphasisPosition;
            el.style.webkitTextStrokeWidth = tp.webkitTextStrokeWidth;
            el.style.webkitTextStrokeColor = tp.webkitTextStrokeColor;
            el.textContent = tp.text;
          } else {
            el.style.boxShadow = s.boxShadow;
          }
          el.style.opacity = String(s.opacity);
          if (s.composited) el.style.willChange = "opacity";
          placeBox(el, elRel.tx, elRel.ty, elRel.mat, parentBL, parentBT, s.own);
          host.appendChild(el);
          void root.offsetWidth;
        }, { s: spec, opaqueBg: probe.blankDark !== null });
          const shotTimeout = Math.max(10, timeLeft());
          const shot = await probe.page.screenshot(
            probe.blankDark === null ? { omitBackground: true, timeout: shotTimeout } : { timeout: shotTimeout },
          );
          if (Buffer.compare(probe.blank, shot) !== 0) return true;
          if (probe.blankDark === null) return false;
          if (timeLeft() <= 10) return null;
          await probe.page.evaluate(() => {
            document.documentElement.style.background = "#000";
            document.body.style.background = "#000";
          });
          const darkShot = await probe.page.screenshot({ timeout: Math.max(10, timeLeft()) });
          return Buffer.compare(probe.blankDark, darkShot) !== 0;
        } finally {
          release();
        }
      })().catch(() => null);
      const timeoutPromise = new Promise<boolean | null>((resolve) => {
        timer = setTimeout(() => resolve(null), Math.max(15, timeLeft()));
      });
      const result = await Promise.race([work, timeoutPromise]);
      if (result !== null && this.closeGeneration === gen) {
        if (this.shadowProbeCache.size >= 128) {
          const firstKey = this.shadowProbeCache.keys().next().value;
          if (firstKey !== undefined) this.shadowProbeCache.delete(firstKey);
        }
        this.shadowProbeCache.set(cacheKey, result);
      }
      return result;
    } catch {
      return null;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  async close(): Promise<void> {
    this.closeGeneration++;
    while (this.browserLaunch) {
      const pending = this.browserLaunch.promise;
      try {
        await pending;
      } catch {
        // ignore failed launch during close
      }
    }
    await this.closeShadowProbes();
    if (this.browser) {
      const target = this.browser;
      this.browser = null;
      await target.close();
    }
  }

  getCachedViolation(id: string): OracleViolation | undefined {
    return this.lastViolationsById.get(id);
  }

  getCachedViolationContext(id: string): CachedViolationContext | undefined {
    return this.lastViolationContextById.get(id);
  }

  getCachedViolationIds(url: string, targetSelector?: string): readonly string[] | undefined {
    const route = this.lastViolationIdsByUrl.get(normalizeDeltaCacheKey(url, targetSelector));
    if (!route) return undefined;
    const ids = [...route.current];
    this.savedBaselines.set(ids, route);
    return ids;
  }

  restoreCachedViolationIds(
    url: string,
    ids: readonly string[] | undefined,
    targetSelector?: string
  ): void {
    const key = normalizeDeltaCacheKey(url, targetSelector);
    if (ids === undefined) {
      this.lastViolationIdsByUrl.delete(key);
      if (targetSelector === undefined && key !== url) this.lastViolationIdsByUrl.delete(url);
    } else {
      this.lastViolationIdsByUrl.set(key, this.savedBaselines.get(ids) ?? { current: [...ids], byScope: new Map() });
    }
  }

  getViolationScreenshots(ids?: Iterable<string>): Record<string, string> {
    const out: Record<string, string> = {};
    if (ids) {
      for (const id of ids) {
        const dataUrl = this.lastViolationScreenshotsById.get(id);
        if (dataUrl) out[id] = dataUrl;
      }
      return out;
    }
    for (const [id, dataUrl] of this.lastViolationScreenshotsById) {
      out[id] = dataUrl;
    }
    return out;
  }

  async verify(options: VerifyOptions, replay?: VerificationReplay): Promise<KikuOracleReport> {
    const start = performance.now();
    const budgetMs = options.timeoutBudgetMs ?? (options.emulateIPhone ? 6000 : 2000);
    const mode = options.mode ?? "route";
    const blockMutations = options.blockMutations ?? "probe-only";
    const aesthetics: AestheticsContract = {
      ...DEFAULT_AESTHETICS,
      ...(options.contract?.aesthetics ?? {}),
      ...(options.aesthetics ?? {}),
    };
    validateAntiSlopOptions(aesthetics);
    requireHttpUrl(options.url);
    if (options.viewports?.length === 0) throw new Error("Verification requires at least one viewport");
    const phone = options.emulateIPhone ? (await import("playwright-core")).devices["iPhone 13"] : undefined;
    if (options.emulateIPhone && !phone) throw new Error("The iPhone 13 device profile is unavailable");
    const defaults = phone ? [`${phone.viewport.width}x${phone.viewport.height}`] : ["1280x800", "375x812"];
    const viewports = (options.viewports ?? defaults).map(parseViewport);
    validateStorageState(options.storageStatePath);

    let manifest: KikuManifest | null = null;
    if (options.manifestPath && existsSync(options.manifestPath)) {
      try {
        manifest = JSON.parse(readFileSync(options.manifestPath, "utf8")) as KikuManifest;
      } catch {
        manifest = null;
      }
    }

    const browser = await this.ensureBrowser(options.browser);
    const activeBrowser = browser.browserType().name();
    if (phone && activeBrowser !== "chromium") throw new Error("iPhone touch emulation requires Chromium");
    // A finding belongs to the requested set of screens. The subset still
    // failing is evidence, and can shrink or grow without changing identity.
    const screenLabels = new Set(viewports.map(vp => vp.label));
    const screens = [...screenLabels].sort().join(",");
    const deltaScope = createHash("sha256").update(JSON.stringify([
      activeBrowser, screens, new URL(options.url).hash, mode, blockMutations,
      ...(phone ? ["chromium-iphone", phone.userAgent] : []),
      !!options.allowRedirects, !!options.loopbackOnly, options.storageStatePath, options.contract?.contractHash, aesthetics,
      ...(options.trackActions ? ["action-review", browser.version()] : []),
    ])).digest("hex").slice(0, 32);

    // Only matching, complete evidence can require actions or establish a delta.
    const routeKey = canonicalRouteKey(options.url);
    const deltaKey = normalizeDeltaCacheKey(options.url, options.targetSelector);
    let baseline = this.lastViolationIdsByUrl.get(deltaKey)?.byScope.get(deltaScope);
    // A saved recheck can branch from an older visit. Only its actions require
    // paint confirmation, even when the saved set of failed actions is empty.
    if (replay) {
      baseline = replay.scope === deltaScope ? { ids: replay.ids, checks: replay.failed } : undefined;
    } else if (!baseline && options.manifestPath) {
      try {
        const snap = readSnapshot(snapshotPath(options.manifestPath));
        const slot = snapshotKey(snap, deltaKey, deltaScope);
        const ids = snap.routes?.[slot];
        const checks = snap.modalChecks?.[slot] ?? [];
        if (Array.isArray(ids) && ids.every(id => typeof id === "string") &&
            Array.isArray(checks) && checks.every(check => typeof check === "string") &&
            snap.deltaScopes?.[slot] === snapshotScope(deltaKey, deltaScope, ids, checks)) {
          baseline = { ids, checks };
        }
      } catch {
        // Ignore corrupt or unscoped snapshots.
      }
    }
    const requiredChecks = baseline?.checks;
    const contrastRechecks = new Set(requiredChecks?.filter(key => key.startsWith("contrast:")));
    const sequentialViewports = (activeBrowser === "webkit" || activeBrowser === "firefox") && process.platform === "darwin" && viewports.length > 1;
    // Bringing parallel Chromium pages to the front can steal focus during a sibling's Escape check.
    const restoreForeground = process.platform === "darwin" && (activeBrowser === "webkit" || (activeBrowser === "chromium" && viewports.length <= 1));
    // macOS WebKit requires Alt+Tab to move keyboard focus across buttons and links.
    const tabKey = activeBrowser === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
    const shiftTabKey = activeBrowser === "webkit" && process.platform === "darwin" ? "Shift+Alt+Tab" : "Shift+Tab";
    const loopbackOnly = Boolean(options.loopbackOnly);
    if (loopbackOnly && !isStrictLoopbackUrl(options.url)) {
      throw new Error(`Unsafe non-loopback target blocked in loopbackOnly mode: ${options.url}`);
    }
    const blockedMutationsLog: string[] = [];
    const redirectStubMarker = loopbackOnly ? `kiku-loopback-redirect-${randomUUID()}` : undefined;
    const frameRedirectHops = new WeakMap<object, number>();
    const ownedPages = new WeakSet<Page>();
    let creatingOwnedPage = 0;

    const handleLoopbackFetch = async (
      route: Route,
      req: ReturnType<Route["request"]>,
      method: string,
      reqUrl: string,
      shouldBlockRedirect?: (url: string) => boolean,
    ) => {
      if (!isStrictLoopbackUrl(reqUrl)) {
        blockedMutationsLog.push(`${method} ${reqUrl}`);
        await route.abort("blockedbyclient");
        return;
      }

      if (req.isNavigationRequest() && (method === "GET" || method === "HEAD")) {
        const response = await route.fetch({ url: reqUrl, maxRedirects: 0 });
        const status = response.status();
        const location = response.headers()["location"];
        if ((status === 301 || status === 302 || status === 303 || status === 307 || status === 308) && location) {
          const setCookie = response.headers()["set-cookie"];
          await response.dispose();
          if (!URL.canParse(location, reqUrl)) {
            await route.abort("blockedbyclient");
            return;
          }
          const parsedReq = new URL(reqUrl);
          const next = new URL(location, reqUrl);
          if (!next.hash && parsedReq.hash) next.hash = parsedReq.hash;
          if (!isStrictLoopbackUrl(next.href)) {
            blockedMutationsLog.push(`${method} ${next.href}`);
            await route.abort("blockedbyclient");
            return;
          }
          let hops = 1;
          try {
            const frame = req.frame();
            hops = (frameRedirectHops.get(frame) ?? 0) + 1;
            frameRedirectHops.set(frame, hops);
          } catch {
            // ignore detached frame
          }
          if (hops > 10) {
            blockedMutationsLog.push(`${method} ${next.href}`);
            await route.abort("blockedbyclient");
            return;
          }
          const headers: Record<string, string> = {
            "cache-control": "no-store",
            [redirectStubMarker!]: "1",
          };
          if (setCookie) headers["set-cookie"] = setCookie;
          await route.fulfill({
            status: 200,
            contentType: "text/html; charset=utf-8",
            headers,
            body: `<!doctype html><html><head><meta name="${redirectStubMarker!}" content="${escapeHtmlAttr(next.href)}"><script>location.replace(${JSON.stringify(next.href)})</script></head><body></body></html>`,
          });
          return;
        }
        try {
          try {
            frameRedirectHops.delete(req.frame());
          } catch {
            // ignore detached frame
          }
          await route.fulfill({ response });
        } finally {
          await response.dispose().catch(() => {});
        }
        return;
      }

      let currentUrl = reqUrl;
      let currentMethod = method;
      for (let hop = 0; hop <= 10; hop++) {
        if (!isStrictLoopbackUrl(currentUrl)) {
          blockedMutationsLog.push(`${currentMethod} ${currentUrl}`);
          await route.abort("blockedbyclient");
          return;
        }
        const response = await route.fetch({ url: currentUrl, method: currentMethod, maxRedirects: 0 });
        const status = response.status();
        const location = response.headers()["location"];
        if ((status === 301 || status === 302 || status === 303 || status === 307 || status === 308) && location) {
          await response.dispose();
          if (!URL.canParse(location, currentUrl)) {
            await route.abort("blockedbyclient");
            return;
          }
          const next = new URL(location, currentUrl);
          if (!isStrictLoopbackUrl(next.href) || hop === 10) {
            blockedMutationsLog.push(`${currentMethod} ${next.href}`);
            await route.abort("blockedbyclient");
            return;
          }
          if (shouldBlockRedirect?.(next.href)) {
            blockedMutationsLog.push(`${currentMethod} ${next.href}`);
            await route.fulfill({ status: 204, body: "" });
            return;
          }
          if (status === 303 || ((status === 301 || status === 302) && currentMethod === "POST")) {
            currentMethod = "GET";
          }
          currentUrl = next.href;
          continue;
        }
        try {
          await route.fulfill({ response });
        } finally {
          await response.dispose().catch(() => {});
        }
        return;
      }
      await route.abort("blockedbyclient");
    };

    const installLoopbackContextGuards = async (viewContext: Awaited<ReturnType<typeof browser.newContext>>) => {
      if (!loopbackOnly) return;
      await viewContext.addInitScript(() => {
        const isLoopbackTarget = (raw: unknown): boolean => {
          try {
            const str =
              typeof raw === "string"
                ? raw
                : raw && typeof raw === "object" && "url" in raw && typeof (raw as { url?: unknown }).url === "string"
                  ? (raw as { url: string }).url
                  : String(raw);
            const u = new URL(str, location.href);
            if (u.protocol === "data:" || u.protocol === "blob:" || u.protocol === "about:") return true;
            if (u.protocol !== "http:" && u.protocol !== "https:" && u.protocol !== "ws:" && u.protocol !== "wss:") {
              return false;
            }
            if (u.username !== "" || u.password !== "") return false;
            return u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
          } catch {
            return false;
          }
        };
        const noopOpen = () => null;
        try {
          Object.defineProperty(window, "open", { configurable: false, writable: false, value: noopOpen });
        } catch {}
        try {
          if (typeof Window !== "undefined" && Window.prototype) {
            Object.defineProperty(Window.prototype, "open", { configurable: false, writable: false, value: noopOpen });
          }
        } catch {}
        if (typeof window.fetch === "function") {
          const origFetch = window.fetch;
          window.fetch = new Proxy(origFetch, {
            apply(target, thisArg, args) {
              if (!isLoopbackTarget(args[0])) {
                return Promise.reject(new TypeError("Blocked non-loopback request"));
              }
              return Reflect.apply(target, thisArg, args);
            },
          });
        }
        if (typeof XMLHttpRequest !== "undefined" && XMLHttpRequest.prototype?.open) {
          const origXhrOpen = XMLHttpRequest.prototype.open;
          XMLHttpRequest.prototype.open = new Proxy(origXhrOpen, {
            apply(target, thisArg, args) {
              if (!isLoopbackTarget(args[1])) {
                throw new TypeError("Blocked non-loopback request");
              }
              return Reflect.apply(target, thisArg, args);
            },
          });
        }
        if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
          const origBeacon = navigator.sendBeacon.bind(navigator);
          navigator.sendBeacon = function (url: string | URL, data?: BodyInit | null) {
            if (!isLoopbackTarget(url)) return false;
            return origBeacon(url, data);
          };
        }
        if (typeof window.WebSocket === "function") {
          window.WebSocket = new Proxy(window.WebSocket, {
            construct(target, args, newTarget) {
              if (!isLoopbackTarget(args[0])) {
                throw new TypeError("Blocked non-loopback request");
              }
              return Reflect.construct(target, args, newTarget);
            },
          });
        }
        if (typeof window.EventSource === "function") {
          window.EventSource = new Proxy(window.EventSource, {
            construct(target, args, newTarget) {
              if (!isLoopbackTarget(args[0])) {
                throw new TypeError("Blocked non-loopback request");
              }
              return Reflect.construct(target, args, newTarget);
            },
          });
        }
      });
      viewContext.on("page", extraPage => {
        if (creatingOwnedPage === 0) {
          void extraPage.close().catch(() => {});
        }
      });
      await viewContext.routeWebSocket("**/*", async socket => {
        if (blockMutations === "always" || !isStrictLoopbackWsUrl(socket.url())) {
          blockedMutationsLog.push(`WS ${socket.url()}`);
          await socket.close();
          return;
        }
        socket.connectToServer();
      });
      await viewContext.route("**/*", async route => {
        const req = route.request();
        const reqUrl = req.url();
        const method = req.method().toUpperCase();
        let ownedPage = false;
        let knownFrame = false;
        try {
          const reqPage = req.frame().page();
          knownFrame = true;
          ownedPage = ownedPages.has(reqPage);
        } catch {
          knownFrame = false;
        }
        if (req.isNavigationRequest() ? !ownedPage : (knownFrame && !ownedPage)) {
          blockedMutationsLog.push(`${method} ${reqUrl}`);
          await route.abort("blockedbyclient");
          return;
        }
        if (req.isNavigationRequest() && !/^https?:/i.test(reqUrl)) {
          blockedMutationsLog.push(`${method} ${reqUrl}`);
          await route.abort("blockedbyclient");
          return;
        }
        if (/^https?:/i.test(reqUrl) && !isStrictLoopbackUrl(reqUrl)) {
          blockedMutationsLog.push(`${method} ${reqUrl}`);
          await route.abort("blockedbyclient");
          return;
        }
        if (blockMutations === "always" && method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
          blockedMutationsLog.push(`${method} ${reqUrl}`);
          await route.fulfill({ status: 204, body: "" });
          return;
        }
        try {
          if (/^https?:/i.test(reqUrl)) {
            await handleLoopbackFetch(route, req, method, reqUrl);
            return;
          }
          await route.continue();
        } catch {
          await route.abort("failed").catch(() => {});
        }
      });
    };

    let probeStart = performance.now();
    let httpStatus: number | undefined;
    let finalUrl: string | undefined;
    const contextOptions = {
      storageState: options.storageStatePath, bypassCSP: true, serviceWorkers: "block",
      ...(phone ? {
        hasTouch: true, isMobile: true, userAgent: phone.userAgent,
        deviceScaleFactor: phone.deviceScaleFactor,
      } : {}),
    } as const;
    const context = await browser.newContext(contextOptions);
    await context.addInitScript(() => {
      const inSpeculativePhase = () => {
        try { return Boolean(window.__kikuSpeculativePhase || window.top?.__kikuSpeculativePhase); }
        catch { return Boolean(window.__kikuSpeculativePhase); }
      };
      const originalClose = window.close;
      const originalOpen = window.open;
      function close(this: Window) {
        if (!inSpeculativePhase()) originalClose.call(this);
      }
      function open(this: Window, ...args: Parameters<Window["open"]>) {
        return inSpeculativePhase() ? null : originalOpen.apply(this, args);
      }
      window.close = close;
      window.open = open;
      for (const [key, value] of [["close", close], ["open", open]] as const) {
        if (Object.getOwnPropertyDescriptor(Window.prototype, key)?.configurable) {
          Object.defineProperty(Window.prototype, key, { value });
        }
      }

      const noteCookie = (name: string, value: string | null) => {
        let owner: Window = window;
        try { if (window.top && window.top.location.origin === window.location.origin) owner = window.top; }
        catch {}
        (owner.__kikuScriptCookieLog ??= []).push([name, value]);
        void owner.__kikuNoteScriptCookie?.(name, value);
      };
      for (const proto of new Set([Document.prototype, HTMLDocument.prototype])) {
        const descriptor = Object.getOwnPropertyDescriptor(proto, "cookie");
        if (!descriptor?.configurable || !descriptor.set || !descriptor.get) continue;
        const { get, set } = descriptor;
        Object.defineProperty(proto, "cookie", {
          ...descriptor,
          set(this: Document, raw: string) {
            set.call(this, raw);
            if (!inSpeculativePhase()) return;
            const pair = String(raw).split(";", 1)[0]!;
            const separator = pair.indexOf("=");
            const name = separator < 0 ? "" : pair.slice(0, separator).trim();
            const cookies: string = get.call(this);
            const items = cookies ? cookies.split(/;\s*/) : [];
            const current = name === ""
              ? items.find(item => item.length > 0 && !item.includes("="))
              : items.find(item => item.startsWith(name + "="))?.slice(name.length + 1);
            noteCookie(name, current ?? null);
          },
        });
      }
      if (typeof CookieStore !== "undefined") {
        const { set, delete: remove } = CookieStore.prototype;
        CookieStore.prototype.set = async function(...args: [string, string] | [CookieInit]) {
          await Reflect.apply(set, this, args);
          if (!inSpeculativePhase()) return;
          const name = args.length === 2 ? args[0] : args[0].name;
          const current = await this.get(name).catch(() => null);
          noteCookie(name, current?.value ?? null);
        };
        CookieStore.prototype.delete = async function(input: string | CookieStoreDeleteOptions) {
          await Reflect.apply(remove, this, [input]);
          if (inSpeculativePhase()) noteCookie(typeof input === "string" ? input : input.name, null);
        };
      }
      const dirty = () => { window.__kikuCrossTabDirty = true; };
      window.addEventListener("storage", dirty);
      if (typeof BroadcastChannel !== "undefined") {
        window.BroadcastChannel = class extends BroadcastChannel {
          constructor(name: string) {
            super(name);
            this.addEventListener("message", dirty);
          }
        };
      }
    });

    await installLoopbackContextGuards(context);

    const rawViolations: OracleViolation[] = [];
    const observedChecks = new Map<string, boolean>();
    const actions = new Map<string, ActionDetail>();
    let totalWidgets = 0;
    let totalStatesExplored = 0;
    let maxFocusReturnMs = -1;
    let totalSuppressed = 0;
    let totalSkippedComplexBg = 0;
    let totalSkippedTouchModals = 0;
    const partialReasons = new Set<string>();
    let observedIgnoreCount = 0;
    let observedAllowOverflowCount = 0;
    const pageErrors = new Set<string>();
    const wantEvidence = Boolean(options.captureScreenshots || options.screenshotsDir);
    const capturedEvidenceByDedupKey = new Map<string, Buffer>();
    const capturingDedupKeys = new Set<string>();
    let discoveredLinks: string[] = [];

    const sourceRootCtx = createSourceRootContext(process.cwd());
    const pendingStackHints = new WeakMap<OracleViolation, string>();
    const variableRatios = new WeakMap<OracleViolation["measured"], VariableRatios>();
    const inkVariables = new Map<string, { name: string; fn?: string }>();
    for (const themes of Object.values(options.contract?.visual.inks ?? {})) {
      for (const { textToken, textVariable, textFunction, themeVariable } of Object.values(themes)) {
        const name = textVariable ?? themeVariable;
        if (name && textToken) inkVariables.set(textToken, { name, fn: textFunction });
      }
    }
    const recordFinding = (
      destination: OracleViolation[],
      f: RawFinding,
      viewport: string,
      statePath: readonly string[]
    ) => {
      const id = stableViolationId(violationSubKey(f.code, f.measured), f.target.selector, screens, routeKey);
      const rawHint = f.code !== "ANTI_HACK_REGRESSION" ? f.target.sourceHint : null;
      const normalizedTarget =
        rawHint
          ? { ...f.target, sourceHint: normalizeSourceHint(rawHint, sourceRootCtx) }
          : f.target;
      const v: OracleViolation = {
        id,
        severity: f.severity,
        invariantId: VIOLATION_TO_INVARIANT[f.code],
        code: f.code,
        viewport,
        statePath,
        target: normalizedTarget,
        measured: f.measured,
        occurrences: 1,
        fixHint: buildFixHints(f.code, f.cause, options.contract, f.measured),
      };
      if (rawHint && rawHint.trim().startsWith("stack:")) {
        pendingStackHints.set(v, rawHint);
      }
      if (f.variableRatios) variableRatios.set(f.measured, f.variableRatios);
      destination.push(v);
    };

    const addFinding = recordFinding.bind(null, rawViolations);
    const newSample = () => ({
      finalUrl: undefined as string | undefined,
      httpStatus: undefined as number | undefined,
      maxFocusReturnMs: -1, findings: [] as OracleViolation[], partialReasons: new Set<string>(),
      checks: new Map<string, boolean>(),
      actions: new Map<string, ActionDetail>(),
      totalWidgets: 0, totalStatesExplored: 0, totalSuppressed: 0, totalSkippedComplexBg: 0, totalSkippedTouchModals: 0,
      observedIgnoreCount: 0, observedAllowOverflowCount: 0,
    });

    const createPage = async (viewContext: typeof context, vp: { width: number; height: number }, observer: boolean) => {
      creatingOwnedPage++;
      let page: Page;
      try {
        page = await viewContext.newPage();
        ownedPages.add(page);
        if (phone) {
          // Chromium's descriptor sets the UA. Some libraries also consult
          // navigator.platform to select the iOS touch handler.
          const client = await viewContext.newCDPSession(page);
          await client.send("Emulation.setUserAgentOverride", { userAgent: phone.userAgent, platform: "iPhone" });
        }
      } finally {
        creatingOwnedPage--;
      }
      let blockSpeculativeNavigations = false;
      page.on("popup", popup => {
        if (loopbackOnly || blockSpeculativeNavigations) void popup.close().catch(() => {});
      });
      let probeBlockingActive = observer || blockMutations === "always";
      let workerCount = 0;
      const workerGuards = new WeakMap<PageWorker, Promise<void>>();
      const guardExistingWorker = (worker: PageWorker) => {
        let pending = workerGuards.get(worker);
        if (!pending) {
          pending = worker.evaluate(blockWorkerSockets).catch(error => {
            if (page.workers().includes(worker)) throw error;
          });
          workerGuards.set(worker, pending);
        }
        return pending;
      };
      page.on("worker", worker => {
        workerCount++;
        if (probeBlockingActive) void guardExistingWorker(worker).catch(() => {});
      });
      let lastSyntheticBlockTs = -Infinity;
      const scriptCookies = new Map<string, string | null>();
      const flushScriptCookies = async () => {
        const entries = await page.evaluate(() => window.__kikuScriptCookieLog?.splice(0)).catch(() => undefined);
        for (const [name, value] of entries ?? []) scriptCookies.set(name, value);
      };
      const restoreScriptCookies = async (savedCookies: Awaited<ReturnType<typeof context.cookies>> | null) => {
        await flushScriptCookies();
        if (!savedCookies || !scriptCookies.size) return;
        const currentCookies = await context.cookies().catch(() => null);
        if (!currentCookies) return;
        // Undo only writes still visible at cleanup. A server rotation supersedes the script.
        for (const [name, value] of scriptCookies) {
          const now = currentCookies.filter(c => c.name === name);
          if (now.some(c => c.httpOnly)) continue;
          // WebKit can expose the UTF-8 bytes of a script cookie as Latin-1.
          const matching = now.filter(c => value !== null && (c.value === value ||
            (activeBrowser === "webkit" && Buffer.from(value, "utf8").toString("latin1") === c.value)));
          if (value === null ? now.length > 0 : !matching.length) continue;
          for (const { domain, path } of matching) {
            await context.clearCookies({ name, domain, path }).catch(() => {});
          }
          const prior = savedCookies.filter(c => !c.httpOnly && c.name === name);
          if (prior.length) await context.addCookies(prior).catch(() => {});
        }
      };
      let kikuReloadTargetUrl: string | null = null;
      const isKikuReloadRequest = (req: ReturnType<Route["request"]>) => {
        let cur: typeof req | null = req;
        while (cur?.redirectedFrom()) cur = cur.redirectedFrom();
        return kikuReloadTargetUrl !== null && cur?.url().split("#", 1)[0] === kikuReloadTargetUrl.split("#", 1)[0];
      };
      let reloadingOldDocument = false;
      let lastReloadStartTs = -Infinity;
      const reloadDocument = async (url: string, timeout: number) => {
        const targetHref = requireHttpUrl(url).href;
        if (blockSpeculativeNavigations) await flushScriptCookies();
        const committed = (frame: Frame) => {
          if (frame === page.mainFrame()) reloadingOldDocument = false;
        };
        reloadingOldDocument = true;
        lastReloadStartTs = performance.now();
        page.on("framenavigated", committed);
        try {
          kikuReloadTargetUrl = targetHref;
          const load = { waitUntil: "domcontentloaded" as const, timeout };
          if (page.url() !== url) await page.goto(targetHref, load);
          else await page.reload(load);
        } finally {
          kikuReloadTargetUrl = null;
          page.off("framenavigated", committed);
          reloadingOldDocument = false;
        }
      };
      page.on("pageerror", error => {
        if (observer || reloadingOldDocument) return;
        // Firefox and WebKit can deliver the old document's fetch rejection after commit.
        if (performance.now() - lastReloadStartTs < 1000 &&
            /AbortError|NetworkError when attempting to fetch|Load failed|Failed to fetch|Fetch is aborted|The operation was aborted|cancelled/i.test(`${error.name}: ${error.message}`)) return;
        const fromBlocked204 = performance.now() - lastSyntheticBlockTs < 1000
          && /unexpected end of json input|json\.parse|json parse error|end of data|unexpected token|did not match the expected pattern/i.test(error.message);
        if (!fromBlocked204) pageErrors.add(error.message);
      });
      await page.setViewportSize({ width: vp.width, height: vp.height });
      if (restoreForeground && !observer) {
        await page.bringToFront().catch(() => {});
      }

      page.on("console", message => {
        if (message.type() === "debug" && message.text() === "kiku:blocked-worker-websocket") {
          blockedMutationsLog.push("WS worker");
        }
      });
      await page.routeWebSocket("**/*", async socket => {
        const blocked = () => blockedMutationsLog.push(`WS ${socket.url()}`);
        if (probeBlockingActive || (loopbackOnly && !isStrictLoopbackWsUrl(socket.url()))) {
          blocked();
          await socket.close();
          return;
        }
        const server = socket.connectToServer();
        socket.onMessage(message => {
          if (probeBlockingActive) blocked();
          else server.send(message);
        });
      });

      // Chromium omits Sec-Fetch-Dest from routed requests. Register only
      // worker entry points before native loading. SharedWorker clients may
      // reuse an existing script without issuing a second network request.
      const entries = new Map<string, boolean[]>();
      const guard = `(${blockWorkerSockets.toString()})()`;
      const guardPath = `/${randomUUID()}.js`;
      await page.exposeFunction("__kikuNoteScriptCookie", (name: string, value: string | null) => {
        if (blockSpeculativeNavigations && typeof name === "string" && (value === null || typeof value === "string")) {
          scriptCookies.set(name, value);
        }
      });
      await page.exposeFunction("__kikuWorkerEntry", (url: string, module: boolean) => {
        if (typeof url !== "string" || typeof module !== "boolean") return;
        const queue = entries.get(url) ?? [];
        queue.push(module);
        entries.set(url, queue);
      });
      const preSpeculationGets = new Set<string>();
      const assetPath = /\.(?:css|m?js|cjs|jsx|tsx?|map|woff2?|ttf|otf|eot|png|jpe?g|gif|webp|avif|svg|ico|mp4|webm|mp3)$/i;
      const isAssetValue = (raw: string) => {
        const clean = raw.split(/[?#]/, 1)[0]!;
        if (assetPath.test(clean)) return true;
        try { return assetPath.test(decodeURIComponent(clean).split(/[?#]/, 1)[0]!); }
        catch { return false; }
      };
      const sessionAction = /(?:^|[\/_.-])(?:log[-_]?(?:out|off)|sign[-_]?out|unsubscribe|delete[-_]?account|revoke[-_]?session|end[-_]?session)(?:$|[\/?_.-])/i;
      const matchSession = (s: string) => sessionAction.test(s.replace(/([a-z0-9])([A-Z])/g, "$1-$2"));
      const isSessionAction = (url: string) => {
        if (!/^https?:/i.test(url)) return false;
        const { pathname, searchParams } = new URL(url);
        if (isAssetValue(pathname)) return false;
        if (matchSession(pathname)) return true;
        for (const [key, value] of searchParams) {
          if (matchSession(key) || (matchSession(value) && !isAssetValue(value))) return true;
        }
        return false;
      };
      await page.route("**/*", async (route) => {
        const req = route.request();
        const reqUrl = req.url();
        const method = req.method().toUpperCase();
        if (req.isNavigationRequest() && req.frame() === page.mainFrame() && !/^https?:/i.test(reqUrl)) {
          blockedMutationsLog.push(`${method} ${reqUrl}`);
          await route.abort("blockedbyclient");
          return;
        }
        const requestHeaders = req.headers();
        const dest = requestHeaders["sec-fetch-dest"];
        // In Chromium only the worker entry has no User-Agent at interception.
        // A script tag using the same URL must never consume a pending entry.
        const workerEntry = dest === "worker" || dest === "sharedworker" ||
          (!dest && !requestHeaders["user-agent"] && req.resourceType() === "script");
        const isPrefetch = /prefetch|preload/i.test(`${requestHeaders["purpose"] ?? ""} ${requestHeaders["sec-purpose"] ?? ""}`) ||
          requestHeaders["next-router-prefetch"] === "1";
        if (!blockSpeculativeNavigations && method === "GET" && /^https?:/i.test(reqUrl) && !isPrefetch) {
          preSpeculationGets.add(reqUrl.split("#", 1)[0]!);
        }
        const nonSessionResource = workerEntry || ["script", "stylesheet", "font", "media", "manifest"].includes(req.resourceType());
        const seenBeforeSpeculation = method === "GET" && preSpeculationGets.has(reqUrl.split("#", 1)[0]!);
        // A local 204 keeps the document alive even for external links on Firefox.
        if (blockSpeculativeNavigations && !isKikuReloadRequest(req) &&
            ((req.isNavigationRequest() && req.frame() === page.mainFrame()) ||
             (!nonSessionResource && !seenBeforeSpeculation && isSessionAction(reqUrl)))) {
          lastSyntheticBlockTs = performance.now();
          blockedMutationsLog.push(`${method} ${reqUrl}`);
          await route.fulfill({ status: 204, body: "" });
          return;
        }
        if (loopbackOnly && /^https?:/i.test(reqUrl) && !isStrictLoopbackUrl(reqUrl)) {
          blockedMutationsLog.push(`${method} ${reqUrl}`);
          await route.abort("blockedbyclient");
          return;
        }
        if (probeBlockingActive && method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
          lastSyntheticBlockTs = performance.now();
          blockedMutationsLog.push(`${method} ${reqUrl}`);
          await route.fulfill({ status: 204, body: "" });
          return;
        }
        try {
          if (method === "GET" && reqUrl.endsWith(guardPath) && new URL(reqUrl).pathname === guardPath) {
            await route.fulfill({
              status: 200, contentType: "text/javascript; charset=utf-8",
              headers: { "cache-control": "no-store" }, body: `${guard};\n`,
            });
            return;
          }
          const guardedWorker = probeBlockingActive && method === "GET" && workerEntry;
          if (guardedWorker && !entries.get(reqUrl)?.length) await drainBindings(route);
          const queue = guardedWorker ? entries.get(reqUrl) : undefined;
          if (queue?.length) {
            const module = queue.shift();
            if (!queue.length) entries.delete(reqUrl);
            const response = await fetchWorkerEntry(route, loopbackOnly);
            if (!response) {
              if (loopbackOnly) {
                await route.abort("blockedbyclient");
              } else {
                await route.continue();
              }
              return;
            }
            try {
              const headers = response.headers();
              if (!response.ok() || !/^(?:text|application)\/(?:x-)?(?:java|ecma)script(?:\s*;|$)/i.test(headers["content-type"] ?? "")) {
                await route.fulfill({ response });
                return;
              }
              // A first same-origin static import installs the guard before
              // any module dependencies without requiring data: in script-src.
              const body = await response.body();
              const prefix = module
                ? `import ${JSON.stringify(new URL(guardPath, reqUrl).href)};\n`
                : classicWorkerPrefix(body, guard);
              delete headers["content-encoding"];
              delete headers["content-length"];
              await route.fulfill({ response, headers, body: Buffer.concat([Buffer.from(prefix), body]) });
            } finally {
              await response.dispose().catch(() => {});
            }
            return;
          }
          if (loopbackOnly && /^https?:/i.test(reqUrl)) {
            const guardRedirect = !nonSessionResource && !seenBeforeSpeculation && !isKikuReloadRequest(req);
            await handleLoopbackFetch(route, req, method, reqUrl, guardRedirect ? url => {
              if (!blockSpeculativeNavigations || preSpeculationGets.has(url.split("#", 1)[0]!) || !isSessionAction(url)) return false;
              lastSyntheticBlockTs = performance.now();
              return true;
            } : undefined);
            return;
          }
          await route.continue();
        } catch {
          if (loopbackOnly) {
            await route.abort("failed").catch(() => {});
          } else {
            // A closing page or a failed fetch must not reject the route callback.
            await route.continue().catch(() => {});
          }
        }
      });

      // A worker event is delivered after script execution can start. Install
      // the guard before the entry point, even for a synchronous blob worker.
      const initArgs = {
        blockWs: probeBlockingActive, guard, guardPath,
        watchOpeners: options.targetSelector === undefined,
        startupHorizonMs: Math.max(MIN_STARTUP_TIMER_HORIZON_MS, budgetMs),
      };
      const initPage = ({ blockWs, guard, guardPath, startupHorizonMs, watchOpeners }: typeof initArgs, scan: typeof classicWorkerPrologue) => {
        type Timer = { delay: number; due: number; recurring: boolean };
        const timers = new Map<number, Timer>();
        const lastTimerDelay = new WeakMap<object, number>();
        let discovering = true;
        let runningStartupTimer = false;
        let timerForGet: { id: number; recurring: boolean } | undefined;
        let keyTimerOrigin: number | undefined;
        let keyFrameOrigin: number | undefined;
        // Let promise continuations inherit the callback's origin, then clear
        // it before the browser runs an unrelated callback.
        const clearAfterMicrotasks = (clear: () => void, hops = 32) => {
          queueMicrotask(() => {
            if (hops > 1) clearAfterMicrotasks(clear, hops - 1);
            else clear();
          });
        };
        let pendingStartupGets = 0;
        let pendingTimerGets = 0;
        let keyProbeActive = false;
        const tracksKeyWork = () => keyProbeActive || keyTimerOrigin !== undefined || keyFrameOrigin !== undefined;
        let keyProbeScheduled = 0;
        const keyProbeTimers = new Set<number>();
        const keyProbeInFlight = new Set<symbol>();
        const keyProbeFrames = new Set<number>();
        const keyProbePendingFrames = new Set<number>();
        window.__kikuKeyProbeControl = (action) => {
          if (action === "start" || action === "stop") {
            keyProbeActive = action === "start";
            if (keyProbeActive) keyProbeScheduled = 0;
            keyTimerOrigin = undefined;
            keyFrameOrigin = undefined;
            keyProbeTimers.clear();
            keyProbeInFlight.clear();
            keyProbeFrames.clear();
            keyProbePendingFrames.clear();
          } else if (action === "seal") {
            keyProbeActive = false;
          }
          return {
            scheduled: keyProbeScheduled,
            pending: keyProbeTimers.size + keyProbeInFlight.size + keyProbePendingFrames.size,
          };
        };
        // A transition can arm its timer several frames after input. Follow
        // that chain longer than we let a continuous frame loop delay a probe.
        const MAX_ORIGIN_RAF_HOPS = 8;
        const MAX_PENDING_RAF_HOPS = 3;
        window.requestAnimationFrame = new Proxy(window.requestAnimationFrame, {
          apply(target, receiver, args) {
            const [callback] = args;
            const hop = (keyFrameOrigin ?? 0) + 1;
            if (!tracksKeyWork() || hop > MAX_ORIGIN_RAF_HOPS || typeof callback !== "function")
              return Reflect.apply(target, receiver, args);
            const id: number = Reflect.apply(target, receiver, [function(this: unknown, time: number) {
              keyProbePendingFrames.delete(id);
              if (!keyProbeFrames.delete(id)) return Reflect.apply(callback, this, [time]);
              keyFrameOrigin = hop;
              try {
                return Reflect.apply(callback, this, [time]);
              } finally {
                clearAfterMicrotasks(() => { keyFrameOrigin = undefined; });
              }
            }]);
            keyProbeScheduled++;
            keyProbeFrames.add(id);
            if (hop <= MAX_PENDING_RAF_HOPS) keyProbePendingFrames.add(id);
            return id;
          },
        });
        window.cancelAnimationFrame = new Proxy(window.cancelAnimationFrame, {
          apply(target, receiver, args) {
            keyProbeFrames.delete(args[0]);
            keyProbePendingFrames.delete(args[0]);
            return Reflect.apply(target, receiver, args);
          },
        });
        // Preserve timer handles and callback arguments through startup, chained timers and rescheduled polls.
        window.setTimeout = new Proxy(window.setTimeout, {
          apply(target, receiver, args) {
            const [callback, delay, ...rest] = args;
            const numericDelay = delay === undefined ? 0 : Number(delay);
            const recurring = typeof callback === "function" && typeof delay === "number" && lastTimerDelay.get(callback) === delay;
            const trackStartup =
              typeof callback === "function" &&
              typeof delay === "number" &&
              Number.isFinite(delay) &&
              delay > 0 &&
              (discovering || runningStartupTimer || recurring);
            const trackKeyProbe =
              tracksKeyWork() &&
              typeof callback === "function" &&
              Number.isFinite(numericDelay) &&
              numericDelay >= 0 &&
              numericDelay <= 5000 &&
              !recurring;
            if (!trackStartup && !trackKeyProbe) {
              return Reflect.apply(target, receiver, args);
            }
            const timer = trackStartup ? { delay: delay as number, due: performance.now() + (delay as number), recurring } : null;
            const id: number = Reflect.apply(target, receiver, [function(this: unknown, ...values: unknown[]) {
              // A stopped or superseded probe has already dropped this handle.
              const fromKey = trackKeyProbe && keyProbeTimers.has(id);
              if (fromKey) keyTimerOrigin = id;
              if (trackStartup) {
                timers.delete(id);
                lastTimerDelay.set(callback, delay as number);
                window.__kikuCompletedTasks++;
                timerForGet = { id, recurring };
                runningStartupTimer = true;
              }
              try {
                return Reflect.apply(callback, this, values);
              } finally {
                if (trackKeyProbe) keyProbeTimers.delete(id);
                if (trackStartup) runningStartupTimer = false;
                if (trackStartup || fromKey) clearAfterMicrotasks(() => {
                  if (timerForGet?.id === id) timerForGet = undefined;
                  if (keyTimerOrigin === id) keyTimerOrigin = undefined;
                });
              }
            }, delay, ...rest]);
            if (trackStartup && timer) timers.set(id, timer);
            if (trackKeyProbe) {
              keyProbeScheduled++;
              keyProbeTimers.add(id);
            }
            return id;
          },
        });
        const cancel = (method: typeof window.clearTimeout) => new Proxy(method, {
          apply(target, receiver, args) {
            timers.delete(args[0]);
            keyProbeTimers.delete(args[0]);
            return Reflect.apply(target, receiver, args);
          },
        });
        window.clearTimeout = cancel(window.clearTimeout);
        window.clearInterval = cancel(window.clearInterval);
        window.__kikuStartupWork = (seal, busy) => {
          if (seal) discovering = false;
          const now = performance.now();
          let nextStartupTimerMs = Infinity;
          let nextRecurringTimerMs = Infinity;
          for (const timer of timers.values()) {
            if (!busy && timer.delay > startupHorizonMs) continue;
            const delay = Math.max(0, timer.due - now);
            if (!busy && timer.recurring) nextRecurringTimerMs = Math.min(nextRecurringTimerMs, delay);
            else nextStartupTimerMs = Math.min(nextStartupTimerMs, delay);
          }
          return {
            nextStartupTimerMs: Number.isFinite(nextStartupTimerMs) ? nextStartupTimerMs : null,
            nextRecurringTimerMs: Number.isFinite(nextRecurringTimerMs) ? nextRecurringTimerMs : null,
            pendingStartupGet: pendingStartupGets > 0 || (busy && pendingGets.size > 0),
            pendingTimerGet: pendingTimerGets > 0,
          };
        };
        window.__kikuBlockWs ||= blockWs;
        // Blob contents cannot be read synchronously at new Worker(). Track
        // known prefixes during construction, even before probe-only activates.
        const NativeBlob = window.Blob;
        const nativeSlice = NativeBlob.prototype.slice;
        const nativeSize = Object.getOwnPropertyDescriptor(NativeBlob.prototype, "size")!.get!;
        const isBlob = (value: unknown): value is Blob => {
          if (value instanceof NativeBlob) return true;
          if (value == null || typeof value !== "object") return false;
          // Accept blobs from other frames without invoking page getters.
          try { nativeSize.call(value); return true; } catch { return false; }
        };
        const scanLimit = 64 * 1024;
        const fragmentLimit = 4096;
        const blobPrologue = new WeakMap<Blob, Exclude<ClassicPrologue, "unknown">>();
        // Replay exact bytes for nested trivia (including unterminated line
        // comments) and small script fragments that may be sliced or joined.
        const knownBytes = new WeakMap<Blob, Uint8Array>();
        const rememberBytes = (blob: Blob, bytes: Uint8Array) => {
          const complete = bytes.length === blob.size;
          const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes, { stream: !complete });
          const result = scan(text, complete);
          if (result !== "unknown") blobPrologue.set(blob, result);
          if (complete && (result === "trivia" || blob.size <= fragmentLimit)) knownBytes.set(blob, bytes);
        };
        const inspectParts = (blob: Blob, parts: BlobPart[]): ClassicPrologue => {
          const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
          const encoder = new TextEncoder();
          const small = blob.size <= fragmentLimit ? new Uint8Array(blob.size) : undefined;
          let remaining = scanLimit;
          let text = "";
          let scanAt = 0;
          for (const [index, raw] of parts.entries()) {
            const part = raw instanceof NativeBlob ? knownBytes.get(raw) ?? raw : raw;
            let bytes: Uint8Array;
            let truncated = false;
            if (typeof part === "string") {
              if (!part.length) continue;
              // A standalone leading whitespace string cannot change the
              // first token. Leave the byte budget for the following parts.
              if (!index && blob.size > scanLimit && part.length <= scanLimit && /^\s+$/.test(part)) continue;
              const buffer = new Uint8Array(Math.min(remaining, part.length * 3));
              const { read, written } = encoder.encodeInto(part, buffer);
              bytes = buffer.subarray(0, written);
              truncated = read < part.length;
            } else if (part instanceof ArrayBuffer || ArrayBuffer.isView(part)) {
              if (!part.byteLength) continue;
              const length = Math.min(remaining, part.byteLength);
              bytes = part instanceof ArrayBuffer
                ? new Uint8Array(part, 0, length)
                : new Uint8Array(part.buffer, part.byteOffset, length);
              truncated = length < part.byteLength;
            } else {
              const known = blobPrologue.get(part);
              if (!part.size) continue;
              return parts.length === 1 && known ? known : scan(text, false);
            }
            small?.set(bytes, scanLimit - remaining);
            text += decoder.decode(bytes, { stream: true });
            remaining -= bytes.byteLength;
            if (truncated || (!remaining && index + 1 < parts.length)) return scan(text, false);
            // Bound total rescanning for a prefix split into tiny chunks.
            if (!small && text.length >= scanAt) {
              const result = scan(text, false);
              if (result !== "unknown") return result;
              scanAt = text.length * 2;
            }
          }
          text += decoder.decode();
          const result = scan(text, true);
          if (small && scanLimit - remaining === blob.size) knownBytes.set(blob, small);
          else if (result === "trivia" && blob.size) {
            const bytes = encoder.encode(text);
            if (bytes.length === blob.size) knownBytes.set(blob, bytes);
          }
          return result;
        };
        const trackParts = <T extends typeof Blob | typeof File>(ctor: T, file: boolean) =>
          new Proxy(ctor, {
            construct(target, args, newTarget) {
              if (file && args.length < 2) return Reflect.construct(target, args, newTarget);
              const raw = args[0];
              const iter = raw != null && typeof raw === "object" ? raw[Symbol.iterator] : undefined;
              // Convert each part as the iterator yields it, before fetching
              // the next one. Never replay page getters during inspection.
              const parts = typeof iter === "function"
                ? Array.from({ [Symbol.iterator]: () => iter.call(raw) }, (item): BlobPart => {
                  if (typeof item === "string" || item instanceof ArrayBuffer || ArrayBuffer.isView(item) || isBlob(item))
                    return item as BlobPart;
                  // Web IDL string conversion rejects symbols, unlike String().
                  if (typeof item === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
                  return String(item);
                })
                : undefined;
              const blob = Reflect.construct(target, parts ? [parts, ...args.slice(1)] : args, newTarget);
              try {
                const result = parts ? inspectParts(blob, parts) : blob.size === 0 ? "trivia" : "unknown";
                if (result !== "unknown") blobPrologue.set(blob, result);
              } catch {
                // Tracking is optional. Preserve the native construction result.
              }
              return blob;
            },
          });
        window.Blob = trackParts(NativeBlob, false);
        if (typeof File !== "undefined") window.File = trackParts(File, true);
        NativeBlob.prototype.slice = new Proxy(nativeSlice, {
          apply(target, receiver: Blob, args) {
            const slice = Reflect.apply(target, receiver, args);
            const known = blobPrologue.get(receiver);
            // Native slice has already coerced end. The output size tells us
            // whether it covered the source without invoking valueOf twice.
            const bytes = knownBytes.get(receiver);
            if (known && (args[0] == null || args[0] === 0) && slice.size === receiver.size) {
              blobPrologue.set(slice, known);
              if (bytes) knownBytes.set(slice, bytes);
            } else if (bytes && Number.isSafeInteger(args[0]) && args[0] >= 0) {
              rememberBytes(slice, bytes.subarray(args[0], args[0] + slice.size));
            }
            return slice;
          },
        });

        // Retain the Blob only for the lifetime of the page's object URL.
        // Copy its bytes synchronously: bundlers revoke it immediately after new Worker().
        type TrackedBlob = { source?: Blob; classic?: string; module?: string };
        const blobs = new Map<string, TrackedBlob>();
        const create = URL.createObjectURL.bind(URL);
        const revoke = URL.revokeObjectURL.bind(URL);
        const forget = (url: string) => {
          const blob = blobs.get(url);
          if (blob?.classic) revoke(blob.classic);
          if (blob?.module) revoke(blob.module);
          blobs.delete(url);
        };
        const track = (url: string, source?: Blob) => {
          if (blobs.size >= 256) forget(blobs.keys().next().value!);
          const blob: TrackedBlob = { source };
          blobs.set(url, blob);
          return blob;
        };
        URL.createObjectURL = object => {
          const url = create(object);
          if (isBlob(object)) track(url, object);
          return url;
        };
        URL.revokeObjectURL = url => {
          forget(url);
          revoke(url);
        };
        const trackSharedWorker = (worker: SharedWorker) => {
          const pending = window.__kikuPendingShared ??= new Set<symbol>();
          const token = Symbol("kiku-shared");
          pending.add(token);
          let settled = false;
          const settle = () => {
            if (settled) return;
            settled = true;
            pending.delete(token);
          };
          worker.addEventListener("error", settle, { once: true });
          try {
            worker.port.addEventListener("message", settle, { once: true });
            worker.port.addEventListener("messageerror", settle, { once: true });
            const close = worker.port.close.bind(worker.port);
            worker.port.close = () => {
              settle();
              close();
            };
          } catch {
            settle();
          }
          return worker;
        };
        const guardWorker = <T extends typeof Worker | typeof SharedWorker>(constructor: T, shared: boolean) =>
          new Proxy(constructor, {
            construct(target, args, newTarget) {
              if (!window.__kikuBlockWs) {
                const worker = Reflect.construct(target, args, newTarget);
                if (!shared) window.__kikuStartupWorkers = (window.__kikuStartupWorkers ?? 0) + 1;
                return shared ? trackSharedWorker(worker as SharedWorker) : worker;
              }
              const url = new URL(args[0], document.baseURI);
              const module = args[1]?.type === "module";
              if (url.protocol === "http:" || url.protocol === "https:") {
                url.hash = "";
                void window.__kikuWorkerEntry(url.href, module);
                const worker = Reflect.construct(target, args, newTarget);
                return shared ? trackSharedWorker(worker as SharedWorker) : worker;
              }
              const blob = blobs.get(url.href) ?? track(url.href);
              const kind = module ? "module" : "classic";
              // SharedWorker uses the script URL as part of the instance key.
              if (!shared || !blob[kind]) {
                const entry = JSON.stringify(url.href);
                // Inline even opaque slices: WebKit may permit blob workers
                // but deny blob imports. Keep the guard active without
                // guessing strictness when the prologue is unavailable.
                const body = blob.source ?? (module ? `import ${entry};` : `importScripts(${entry});`);
                const strictPrefix = !module && blob.source && blobPrologue.get(blob.source) === "strict"
                  ? '"use strict";\n' : "";
                const prefix = module
                  ? `import ${JSON.stringify(self.origin + guardPath)};\n`
                  : `${guard};\n`;
                // Dedicated workers can discard their own URL once loaded.
                // Revoking in the caller's task can race WebKit's first read.
                const cleanup = shared ? "" : "URL.revokeObjectURL(location.href);\n";
                const bootstrap = create(new NativeBlob([strictPrefix, prefix, cleanup, body], { type: blob.source?.type || "text/javascript" }));
                if (!shared) return Reflect.construct(target, [bootstrap, args[1]], newTarget);
                blob[kind] = bootstrap;
              }
              return trackSharedWorker(Reflect.construct(target, [blob[kind], args[1]], newTarget) as SharedWorker);
            },
          });
        if (typeof Worker !== "undefined") window.Worker = guardWorker(Worker, false);
        if (typeof SharedWorker !== "undefined") window.SharedWorker = guardWorker(SharedWorker, true);
        const pendingGets = new Map<string, number>();
        window.__kikuPendingGets = pendingGets;
        window.__kikuCompletedTasks = 0;
        window.__kikuLastMutationTs = 0;

        type GetOrigin = "independent" | "startup-timer" | "recurring-timer";
        const beginGet = (url: string, origin: GetOrigin) => {
          pendingGets.set(url, (pendingGets.get(url) ?? 0) + 1);
          if (origin !== "recurring-timer") pendingStartupGets++;
          if (origin !== "independent") pendingTimerGets++;
          const keyToken = tracksKeyWork() ? Symbol("key-get") : null;
          if (keyToken) {
            keyProbeScheduled++;
            keyProbeInFlight.add(keyToken);
          }
          return () => {
            window.__kikuCompletedTasks++;
            if (origin !== "recurring-timer") pendingStartupGets--;
            if (origin !== "independent") pendingTimerGets--;
            if (keyToken) keyProbeInFlight.delete(keyToken);
            const count = pendingGets.get(url)! - 1;
            if (count) pendingGets.set(url, count);
            else pendingGets.delete(url);
          };
        };
        const origFetch = window.fetch;
        if (origFetch) {
          const responses = new WeakMap<Response, { url: string; origin: GetOrigin }>();
          Response.prototype.clone = new Proxy(Response.prototype.clone, {
            apply(target, receiver: Response, args) {
              const copy: Response = Reflect.apply(target, receiver, args);
              const request = responses.get(receiver);
              if (request) responses.set(copy, request);
              return copy;
            },
          });
          // Fetch resolves at headers. Keep the GET active if the app then reads its body.
          for (const key of ["arrayBuffer", "blob", "bytes", "formData", "json", "text"] as const) {
            const read = Response.prototype[key];
            if (!read) continue;
            Object.defineProperty(Response.prototype, key, { value: new Proxy(read, {
              apply(target, receiver: Response, args) {
                const request = responses.get(receiver);
                let result = Reflect.apply(target, receiver, args) as Promise<unknown>;
                if (key === "blob") result = result.then(async value => {
                  if (value instanceof NativeBlob) {
                    if (!value.size) blobPrologue.set(value, "trivia");
                    else if (!value.type || /javascript|ecmascript|^text\//i.test(value.type)) {
                      try {
                        const prefix = await nativeSlice.call(value, 0, scanLimit).arrayBuffer();
                        rememberBytes(value, new Uint8Array(prefix));
                      } catch {
                        // A failed inspection must not reject the body read.
                      }
                    }
                  }
                  return value;
                });
                return request ? result.finally(beginGet(request.url, request.origin)) : result;
              },
            }) });
          }
          window.fetch = Object.assign(
            async (input: RequestInfo | URL, init?: RequestInit) => {
              const method = (
                init?.method ??
                (input instanceof Request ? input.method : "GET")
              ).toUpperCase();
              if (method !== "GET") {
                if (!tracksKeyWork()) return origFetch(input, init);
                const keyToken = Symbol("key-fetch");
                keyProbeScheduled++;
                keyProbeInFlight.add(keyToken);
                try {
                  return await origFetch(input, init);
                } finally {
                  keyProbeInFlight.delete(keyToken);
                }
              }
              const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
              const origin = !timerForGet ? "independent" : timerForGet.recurring ? "recurring-timer" : "startup-timer";
              const finish = beginGet(url, origin);
              try {
                const response = await origFetch(input, init);
                responses.set(response, { url, origin });
                return response;
              } finally {
                finish();
              }
            },
            origFetch
          );
        }
        if (typeof XMLHttpRequest !== "undefined" && XMLHttpRequest.prototype?.send) {
          const origXhrSend = XMLHttpRequest.prototype.send;
          XMLHttpRequest.prototype.send = new Proxy(origXhrSend, {
            apply(target, receiver: XMLHttpRequest, args) {
              if (tracksKeyWork()) {
                const keyToken = Symbol("key-xhr");
                keyProbeScheduled++;
                keyProbeInFlight.add(keyToken);
                receiver.addEventListener("loadend", () => { keyProbeInFlight.delete(keyToken); }, { once: true });
              }
              return Reflect.apply(target, receiver, args);
            },
          });
        }

        document.addEventListener("DOMContentLoaded", () => {
          window.__kikuLastMutationTs = 0;
          if (document.body) {
            // Fonts and startup requests may outlive an actionable dialog opener.
            // Check identity again at discovery, without activating stale nodes.
            if (watchOpeners && window === window.top) {
              const openers = () => Array.from(document.querySelectorAll(
                '[aria-haspopup="dialog"], [commandfor][command="show-modal" i]'
              )).filter(el => {
                if (el.closest(':disabled, [inert], [aria-disabled="true"], [data-kiku-ignore], [data-destructive]') ||
                    el.matches('[type="submit" i]') || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
                const rect = el.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
              });
              // Hydration can replace a node. An id reused for a different panel
              // cannot stand in for the original action.
              const key = (el: Element) => {
                const target = el.getAttribute("commandfor") || el.getAttribute("aria-controls") || el.getAttribute("aria-owns");
                return el.id || target ? JSON.stringify([el.id, target]) : el;
              };
              const initial = openers().map(key);
              if (initial.length) window.__kikuLostDialog = () => {
                const current = new Set(openers().map(key));
                return initial.some(k => !current.has(k));
              };
            }
            const obs = new MutationObserver(() => {
              window.__kikuLastMutationTs = performance.now();
            });
            obs.observe(document.body, { childList: true, subtree: true, attributes: true });
          }
        });
      };
      // Pass the scanner as source in the init script itself. No runtime code
      // generation inside the document, even under a restrictive script-src.
      await page.addInitScript({
        content: `(${initPage.toString()})(${JSON.stringify(initArgs)}, ${classicWorkerPrologue.toString()});`,
      });
      const blockWrites = async () => {
        if (probeBlockingActive) return;
        probeBlockingActive = true;
        const activate = () => {
          window.__kikuBlockWs = true;
          return window.__kikuStartupWorkers ?? 0;
        };
        await page.addInitScript(activate);
        const counts = await Promise.all(page.frames().map(frame => frame.evaluate(activate).catch(error => {
          if (!frame.isDetached()) throw error;
          return 0;
        })));
        // A dedicated worker constructed before activation may still be
        // attaching. Failed starts may never emit, so bound the total wait.
        const expected = counts.reduce((sum, n) => sum + n, 0);
        const deadline = performance.now() + 250;
        while (workerCount < expected) {
          const timeout = Math.ceil(deadline - performance.now());
          if (timeout <= 0 || !await page.waitForEvent("worker", { timeout }).catch(() => null)) break;
        }
        await Promise.all(page.workers().map(guardExistingWorker));
      };
      // Sibling viewports can still be probing when this page's timers fire.
      const beginSpeculation = () => { blockSpeculativeNavigations = true; };
      const waitForPendingFrameWork = async (budgetMs: number) => {
        const settleBudget = Math.max(0, Math.min(1000, budgetMs));
        if (settleBudget <= 0 || page.isClosed()) return;
        const pending = async () => {
          const states = await Promise.all(page.frames().map(frame => frame.evaluate(() =>
            (window.__kikuPendingGets?.size ?? 0) + (window.__kikuPendingShared?.size ?? 0)
          ).catch(() => 0)));
          return states.some(count => count > 0);
        };
        if (!await pending()) return;
        const deadline = performance.now() + settleBudget;
        while (performance.now() < deadline && await pending()) {
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        if (await pending()) {
          await Promise.all(page.frames().map(frame => frame.evaluate(() => {
            window.__kikuPendingShared?.clear();
          }).catch(() => {})));
        }
      };
      return { page, blockWrites, observer, reloadDocument, beginSpeculation, restoreScriptCookies, waitForPendingFrameWork };
    };

    type Viewport = { width: number; height: number; label: string };
    type CreatedPage = Awaited<ReturnType<typeof createPage>>;
    const inspectViewport = async (vp: Viewport, viewportIdx: number, created: CreatedPage, visit: RouteVisit, sample: ReturnType<typeof newSample>, documentLoadMs: number, prepareObserver: (url: string) => Promise<Page>) => {
      const { partialReasons } = sample;
      const isPrimary = viewportIdx === 0;
      const isDesktopPrimary = viewportIdx === desktopPrimaryIdx;
      // Only keys that survive the probe's retry and publication rules count.
      const describe = (key: string, action: string, target: string, context?: string) => {
        if (options.trackActions) sample.actions.set(key, { action, target, viewport: vp.label, context });
      };
      // A provisional tab failure can be withdrawn when hydration completes.
      // Require the key on future visits only if we actually publish the finding.
      const tabFailures = new WeakMap<RawFinding, string>();
      const addFinding = (finding: RawFinding, viewport: string, path: readonly string[]) => {
        const key = tabFailures.get(finding);
        if (key) sample.checks.set(key, true);
        if (finding.code === "COMPUTED_CONTRAST_FAIL" && baseTheme !== defaultTheme &&
            !path.some(step => step.startsWith("theme:"))) path = [...path, `theme:${baseTheme}`];
        recordFinding(sample.findings, finding, viewport, path);
      };
      const remaining = () => probeStart + budgetMs - performance.now();
      let speculativeReserveMs = 0;
      const speculativeRemaining = () => remaining() - speculativeReserveMs;
      // Passive startup observation shares the visit budget with real browser input.
      const inputReserveMs = Math.min(150, budgetMs / 10);
      const inputMsPerWidget = Math.min(50, inputReserveMs);
      const { page, blockWrites } = created;
      const { response } = visit;
      const status = response?.status();
      const landed = page.url();
      const mime = response?.headers()["content-type"]?.split(";")[0]?.trim().toLowerCase();
      const nonHtml = mime && mime !== "text/html" && mime !== "application/xhtml+xml";
      if (nonHtml) partialReasons.add("non-html-document");
      if (status !== undefined && status >= 400) {
        addFinding({
          code: "HTTP_STATUS_ERROR", severity: "error",
          target: { selector: "html", role: "document", textPreview: null, sourceHint: null, classes: [] },
          measured: { httpStatus: status, finalUrl: landed },
          cause: `Main document returned HTTP ${status} at ${landed}`,
        }, vp.label, ["navigation"]);
        return;
      }
      if (nonHtml) return;
      await visit.waitForRefresh();
      if (options.targetSelector !== undefined) {
        const selector = options.targetSelector;
        const valid = await page.evaluate(sel => {
          try {
            for (const part of sel.split(" >>> ")) document.querySelector(part);
            return true;
          }
          catch { return false; }
        }, selector);
        if (!valid) throw new Error(`Invalid target selector: ${selector}`);
      }
      if (!options.targetSelector) {
        await page.evaluate(async () => {
          if (document.fonts) await document.fonts.ready;
          await new Promise((r) => requestAnimationFrame(() => r(null)));
        });
      }
      await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });

      // Conditional DOM settled wait (0ms if already quiet, up to 600ms for active SPA loads)
      let initialTabDeadline = 0;
      if (!options.targetSelector) {
        const settling = performance.now();
        const { pendingTabs, pendingTabTimer } = await page.evaluate(() => {
          const pendingTabs = Boolean(document.querySelector('[role="tablist"]') && window.__kikuPendingGets?.size);
          return { pendingTabs, pendingTabTimer: pendingTabs && window.__kikuProbe.readLoadState().nextStartupTimerMs !== null };
        });
        // A pending tab request can be a long-poll. Preserve the visit's existing
        // budget for the initial input, a return to unfinished widgets, and a
        // fresh replay. Estimate the two return loads from the initial one,
        // with an extra input slice for the pre-publication paint check.
        const tabSetupWait = (capMs: number) =>
          Math.max(0, Math.min(capMs, remaining() - 2 * documentLoadMs - 4 * inputReserveMs));
        if (pendingTabTimer || (isPrimary && pendingTabs)) {
          const firstWait = tabSetupWait(300 - (settling - probeStart));
          const settled = firstWait > 0 && (await page.evaluate(ms => window.__kikuProbe.waitUntilSettled(ms), firstWait)).settled;
          if (!settled) {
            void prepareObserver(page.url()).catch(() => {});
            const left = tabSetupWait(600 - (performance.now() - settling));
            if (!pendingTabTimer && left > 0) {
              // Popup probes precede tabs and can navigate. Overlap that work
              // with a pending GET instead of spending the return visit's budget.
              const deadline = performance.now() + left;
              const defer = await page.evaluate(() => {
                const load = window.__kikuProbe.readLoadState();
                return !load.busy && load.gets.length > 0 && !!document.querySelector(
                  '[aria-haspopup]:not([aria-haspopup="false"]):not(:disabled):not([aria-disabled="true"])'
                );
              });
              if (defer) initialTabDeadline = deadline;
              else await page.evaluate(ms => window.__kikuProbe.waitUntilSettled(ms), left);
            }
          }
        } else {
          const wait = pendingTabs ? tabSetupWait(600) : 600;
          if (wait > 0) await page.evaluate(ms => window.__kikuProbe.waitUntilSettled(ms), wait);
        }
      }
      await visit.settle();

      const isMobile = vp.width <= 480;

      const captureEvidence = async (f: RawFinding) => {
        if (!wantEvidence || capturingDedupKeys.size >= 6 || remaining() <= 120) return;
        const dedupKey = `${violationSubKey(f.code, f.measured)}|${f.target.selector}`;
        if (capturingDedupKeys.has(dedupKey)) return;
        capturingDedupKeys.add(dedupKey);
        let pngBuf: Buffer | null = null;
        try {
          await page.evaluate((sel) => window.__kikuProbe?.mountEvidenceHighlight(sel), f.target.selector);
          pngBuf = await page
            .screenshot({
              type: "png",
              animations: "disabled",
              timeout: Math.min(450, Math.max(80, Math.floor(remaining()))),
            })
            .catch(() => null);
        } catch {
          pngBuf = null;
        } finally {
          await page.evaluate(() => window.__kikuProbe?.clearEvidenceHighlight()).catch(() => {});
        }
        if (pngBuf) {
          capturedEvidenceByDedupKey.set(dedupKey, pngBuf);
        } else {
          capturingDedupKeys.delete(dedupKey);
        }
      };

      const visual = options.contract?.visual;
      const defaultTheme = visual?.defaultTheme ?? "light";
      const canScanAltTheme = visual && visual.themes.some(t => t === "light") && visual.themes.some(t => t === "dark");
      const classes = visual?.themeClasses ?? { light: "light", dark: "dark" };
      const baseTheme = canScanAltTheme ? await page.evaluate(({ strategy, fallback, classes }) => {
        const root = document.documentElement;
        if (strategy === "media") return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
        if (strategy === "data-theme") {
          const active = root.getAttribute("data-theme");
          return active === "dark" || active === "light" ? active : fallback;
        }
        if (root.classList.contains(classes.dark) !== root.classList.contains(classes.light)) {
          return root.classList.contains(classes.dark) ? "dark" : "light";
        }
        return fallback;
      }, { strategy: visual.themeSwitchStrategy, fallback: defaultTheme, classes }) : defaultTheme;
      const altTheme = baseTheme === "dark" ? "light" : "dark";

      const initialColors = new Map<string, { key: string; signature: string }>();
      // A missing target, suppressed scan or unreadable background cannot prove a dynamic repair.
      const checkContrast = (checks: Map<string, boolean>, path: readonly string[], selector: string, failed: boolean, measured?: RawFinding["measured"]) => {
        if (screenLabels.size === 1 && !canScanAltTheme && path[0] === "initial") return;
        if (!failed && !contrastRechecks.size) return;
        const theme = path.find(step => step.startsWith("theme:")) ?? "theme:" + baseTheme;
        const steps = path.filter(step => !step.startsWith("theme:"));
        const key = "contrast:" + createHash("sha256").update(JSON.stringify([vp.label, theme, steps, selector])).digest("hex");
        if (screenLabels.size === 1 && measured && steps.length === 1 && steps[0] === "initial") {
          // A single-screen static label can be deleted. On a responsive
          // page matching colors in both themes tell us nothing about other widths.
          const signature = JSON.stringify([measured.color, measured.effectiveBg, measured.required]);
          const other = initialColors.get(selector);
          if (other && other.key !== key && other.signature === signature) {
            if (contrastRechecks.has(other.key)) checks.set(other.key, false);
            else checks.delete(other.key);
            if (contrastRechecks.has(key)) checks.set(key, false);
            return;
          }
          initialColors.set(selector, { key, signature });
        }
        if (failed || contrastRechecks.has(key)) checks.set(key, failed || checks.get(key) === true);
      };

      const evaluateComplexCandidates = async (
        candidates: readonly ComplexContrastCandidate[],
        statePath: readonly string[],
        emit: (finding: RawFinding, viewport: string, path: readonly string[]) => void,
        check?: (selector: string, failed: boolean) => void
      ) => {
        if (candidates.length === 0) return;
        const leftMs = remaining();
        if (leftMs <= 80) {
          sample.totalSkippedComplexBg += candidates.length;
          return;
        }
        let pngBuf: Buffer | null = null;
        try {
          await page.evaluate(
            (ids) => window.__kikuProbe.setComplexTextMask(ids),
            candidates.map((c) => c.id)
          );
          pngBuf = await page
            .screenshot({
              type: "png",
              animations: "disabled",
              timeout: Math.min(450, Math.max(80, Math.floor(remaining()))),
            })
            .catch(() => null);
        } catch {
          pngBuf = null;
        } finally {
          await page.evaluate(() => window.__kikuProbe.clearComplexTextMask()).catch(() => {});
        }

        const png = pngBuf ? decodePngRgba(pngBuf) : null;
        if (!png) {
          sample.totalSkippedComplexBg += candidates.length;
          return;
        }
        for (const cand of candidates) {
          const result = evaluateComplexContrastCandidate(png, vp.width, vp.height, cand);
          if (result.status !== "skip") check?.(cand.target.selector, result.status === "fail");
          if (result.status === "skip") {
            sample.totalSkippedComplexBg++;
          } else if (result.status === "fail") {
            emit(
              {
                code: "COMPUTED_CONTRAST_FAIL",
                severity: "error",
                target: cand.target,
                measured: {
                  ratio: result.ratio,
                  required: cand.required,
                  color: cand.colorCss,
                  effectiveBg: result.effectiveBg,
                  fontSizePx: cand.fontSizePx,
                  backgroundKind: "complex-pixel",
                },
                cause: `Rendered text contrast ratio ${result.ratio}:1 over complex background is below WCAG AA ${cand.required}:1`,
              },
              vp.label,
              statePath
            );
          }
        }
      };

      const recordContrastScan = async (
        scan: { findings: RawFinding[]; passedContrast?: string[]; complexCandidates: ComplexContrastCandidate[]; skippedComplexBackgroundCount: number; panelPath?: string[] | null },
        path: readonly string[], checks: Map<string, boolean>,
        emit: (finding: RawFinding, viewport: string, path: readonly string[]) => void
      ) => {
        const evidencePath = [...path, ...(scan.panelPath ?? [])];
        const check = (selector: string, failed: boolean, measured?: RawFinding["measured"]) => {
          if (scan.panelPath === null) partialReasons.add("contrast-recheck-incomplete");
          else checkContrast(checks, evidencePath, selector, failed, measured);
        };
        sample.totalSkippedComplexBg += scan.skippedComplexBackgroundCount;
        for (const selector of scan.passedContrast ?? []) check(selector, false);
        for (const f of scan.findings) {
          if (f.code === "COMPUTED_CONTRAST_FAIL") check(f.target.selector, true, f.measured);
          emit(f, vp.label, path);
          await captureEvidence(f);
        }
        await evaluateComplexCandidates(scan.complexCandidates, path, emit, check);
      };
      const contrastOpts = {
        normalTextMin: visual?.contrast.normalTextMin ?? 4.5,
        largeTextMin: visual?.contrast.largeTextMin ?? 3,
        recheckContrast: contrastRechecks.size > 0,
        inkVariables: [...inkVariables],
      };

      const waitForContrast = async () => {
        const settled = await page.evaluate(
          limit => window.__kikuProbe.waitForContrast(limit),
          Math.max(0, Math.min(600, remaining()))
        );
        if (!settled) partialReasons.add("theme-transition-incomplete");
        return settled;
      };

      // Phase 0: Initial baseline geometry, contrast, tap targets, aesthetics (skip during single-widget probe)
      const baselineReflowKeys = new Set<string>();
      let baselineHadHorizontalScroll = false;
      if (!options.targetSelector) {
        if (mode === "route" && aesthetics.enabled &&
            (aesthetics.disallowSplitColorHeading || aesthetics.disallowCenteredHero ||
              aesthetics.maxBadgesPerViewport !== undefined || aesthetics.maxCardBorderRadiusPx !== undefined)) {
          const waitMs = Math.max(0, Math.min(500, remaining() - 500));
          if (waitMs) await page.evaluate(async (limit) => {
            const animations = document.getAnimations().filter(animation => {
              if (animation.playState !== "running" || !(animation.effect instanceof KeyframeEffect)) return false;
              if (!Number.isFinite(animation.effect.getComputedTiming().endTime)) return false;
              const target = animation.effect.target;
              if (!target || getComputedStyle(target).opacity !== "0") return false;
              return animation.effect.getKeyframes().some(frame => "opacity" in frame && Number(frame.opacity) > 0);
            });
            const deadline = performance.now() + limit;
            while (animations.some(animation => animation.playState === "running") && performance.now() < deadline) {
              await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
            }
          }, waitMs);
        }
        await waitForContrast();
        const baseline = await page.evaluate(
          opts => window.__kikuProbe.scanGeometry(opts),
          { isMobile, ...contrastOpts, mode, aesthetics, collectComplexCandidates: true }
        );

        sample.totalStatesExplored++;
        sample.totalSuppressed += baseline.suppressedCount;
        if (isPrimary) {
          sample.observedIgnoreCount = baseline.antiHackCounts.ignore;
          sample.observedAllowOverflowCount = baseline.antiHackCounts.allowOverflow;
          if (mode === "route") {
            discoveredLinks = await page
              .evaluate(() => window.__kikuProbe.collectSameOriginLinks())
              .catch(() => [] as string[]);
          }
        }

        for (const f of baseline.findings as RawFinding[]) {
          if (f.code === "HORIZONTAL_SCROLL") baselineHadHorizontalScroll = true;
          if (f.code === "HORIZONTAL_SCROLL" || f.code === "TEXT_OVERFLOW_CLIP") {
            baselineReflowKeys.add(`${f.code}|${f.target.selector}`);
          }
        }
        await recordContrastScan(baseline, ["initial"], sample.checks, addFinding);
      }

      const runInAlternateTheme = async <T>(fn: (theme: "light" | "dark") => Promise<T>): Promise<T | null> => {
        if (!canScanAltTheme || !options.contract) return null;
        const strategy = options.contract.visual.themeSwitchStrategy;
        const targetTheme = strategy === "class" ? classes[altTheme] : altTheme;
        const curBaseTheme = strategy === "class" ? classes[baseTheme] : baseTheme;
        let hadAltClass = false;
        let hadBaseClass = false;
        let prevDataTheme: string | null = null;
        if (strategy === "media") {
          await page.emulateMedia({ colorScheme: altTheme });
        } else {
          const prev = await page.evaluate(
            ({ strat, targetTheme, curBaseTheme }) => {
              const root = document.documentElement;
              if (strat === "data-theme") {
                const old = root.getAttribute("data-theme");
                root.setAttribute("data-theme", targetTheme);
                return { hadAlt: false, hadBase: false, old };
              }
              const hadAlt = root.classList.contains(targetTheme);
              const hadBase = root.classList.contains(curBaseTheme);
              if (hadBase) root.classList.remove(curBaseTheme);
              root.classList.add(targetTheme);
              return { hadAlt, hadBase, old: null };
            },
            { strat: strategy, targetTheme, curBaseTheme }
          );
          hadAltClass = prev.hadAlt;
          hadBaseClass = prev.hadBase;
          prevDataTheme = prev.old;
        }
        try {
          if (!(await waitForContrast())) return null;
          return await fn(altTheme);
        } finally {
          if (strategy === "media") {
            await page.emulateMedia({ colorScheme: baseTheme }).catch(() => partialReasons.add("theme-transition-incomplete"));
          } else {
            await page.evaluate(
              ({ strat, targetTheme, curBaseTheme, hadAltClass, hadBaseClass, prevDataTheme }) => {
                const root = document.documentElement;
                if (strat === "data-theme") {
                  if (prevDataTheme === null) root.removeAttribute("data-theme");
                  else root.setAttribute("data-theme", prevDataTheme);
                } else {
                  if (!hadAltClass) root.classList.remove(targetTheme);
                  if (hadBaseClass) root.classList.add(curBaseTheme);
                }
              },
              { strat: strategy, targetTheme, curBaseTheme, hadAltClass, hadBaseClass, prevDataTheme }
            ).catch(() => partialReasons.add("theme-transition-incomplete"));
          }
          await waitForContrast();
        }
      };

      // Phase 0a: Alternate-theme initial contrast rescan (dark on light-default apps, light on dark-default apps)
      if (!options.targetSelector && canScanAltTheme) {
        await runInAlternateTheme(async (theme) => {
          const altScan = await page.evaluate(
            opts => window.__kikuProbe.scanGeometry(opts),
            { isMobile, ...contrastOpts, contrastOnly: true, collectComplexCandidates: true }
          );
          await recordContrastScan(altScan, ["initial", `theme:${theme}`], sample.checks, addFinding);
        });
      }

      // Phase 0b: Focus-visible keyboard ring & WCAG 2.2 SC 2.4.11 Focus Not Obscured check (primary viewport only)
      if (isPrimary && !options.targetSelector) {
        type FocusVisualSnapshot = NonNullable<ReturnType<Window["__kikuProbe"]["captureActiveFocusVisual"]>>;
        const preFocusCount = await page.evaluate(() => window.__kikuProbe.listFocusablePreFocus());
        const focusCount = Math.min(preFocusCount, 15);
        const checkedSelectors = new Set<string>();
        const reportedObscured = new Set<string>();
        let scrolled = false;

        const confirmAndReportObscured = async (snap: FocusVisualSnapshot, stepLabel: string) => {
          // A missing stop or an ambiguous hit stack cannot prove a repair.
          // Keep the direction in the key: forward focus cannot attest a reverse check.
          const direction = stepLabel.startsWith("Shift") ? "backward" : "forward";
          const key = "focus:" + direction + ":" + createHash("sha256")
            .update(JSON.stringify([vp.label, snap.selector, ...(options.trackActions ? [stepLabel, snap.meta.role] : [])]))
            .digest("hex").slice(0, 32);
          if (!snap.obscured && !snap.exposed) return;
          describe(key, direction === "forward" ? "Tab visibility" : "Shift+Tab visibility", snap.selector);
          if (snap.obscured && reportedObscured.has(snap.selector)) return;
          // A separate build or process has no in-memory baseline. Confirm
          // both sides after paint before recording an exposed focus stop.
          if (!snap.obscured && !options.trackActions && !baseline?.checks.includes(key)) {
            if (!sample.checks.has(key)) sample.checks.set(key, false);
            return;
          }
          await page.evaluate(
            () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
          );
          const recheck = (await page.evaluate(() =>
            window.__kikuProbe.captureActiveFocusVisual()
          )) as FocusVisualSnapshot | null;
          if (!recheck || recheck.selector !== snap.selector) return;
          if (!snap.obscured) {
            if (recheck.exposed && !sample.checks.has(key)) sample.checks.set(key, false);
            return;
          }
          if (recheck.obscured?.obscuredBy !== snap.obscured.obscuredBy) return;
          sample.checks.set(key, true);
          reportedObscured.add(recheck.selector);
          addFinding(
            {
              code: "FOCUS_OBSCURED",
              severity: "error",
              target: recheck.meta,
              measured: { ...recheck.obscured },
              cause: `Focused element is completely obscured by ${recheck.obscured.obscurerPosition} layer ${recheck.obscured.obscuredBy} (WCAG 2.2 SC 2.4.11)`,
            },
            vp.label,
            ["initial", stepLabel]
          );
        };

        if (focusCount > 0) {
          await page.evaluate(() => window.__kikuProbe.setHoverProbeInstant(true));
        }
        try {
        for (let i = 0; i < focusCount; i++) {
          if (performance.now() - probeStart > budgetMs) {
            partialReasons.add("budget-exhausted");
            break;
          }
          await page.keyboard.press(tabKey);
          const after = (await page.evaluate(() =>
            window.__kikuProbe.captureActiveFocusVisual()
          )) as FocusVisualSnapshot | null;
          if (!after) continue;
          scrolled ||= after.scrolled;
          if (!checkedSelectors.has(after.selector)) {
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
            } else if (after.lowContrastRing) {
              const lc = after.lowContrastRing;
              addFinding(
                {
                  code: "FOCUS_RING_INVISIBLE",
                  severity: "error",
                  target: after.meta,
                  measured: {
                    visualStyleDiff: 1,
                    ringContrastRatio: lc.ringContrastRatio,
                    required: lc.required,
                    ringColor: lc.ringColor,
                    adjacentBg: lc.adjacentBg,
                    indicatorKind: lc.indicatorKind,
                  },
                  cause: `Keyboard focus ring contrast ratio ${lc.ringContrastRatio}:1 against ${lc.adjacentBg} is below WCAG 2.2 3:1 non-text threshold`,
                },
                vp.label,
                ["initial", `Tab(${i + 1})`]
              );
            }
          }
          await confirmAndReportObscured(after, `Tab(${i + 1})`);
        }
        } finally {
          if (focusCount > 0) {
            await page
              .evaluate(() => window.__kikuProbe.setHoverProbeInstant(false))
              .catch(() => {});
          }
        }

        // A nested scrollport can move without changing window.scrollY.
        if ((scrolled || options.trackActions || baseline?.checks.some(key => key.startsWith("focus:backward:"))) && checkedSelectors.size > 1) {
          const backSteps = Math.min(checkedSelectors.size - 1, 8);
          for (let j = 0; j < backSteps; j++) {
            if (performance.now() - probeStart > budgetMs) {
              partialReasons.add("budget-exhausted");
              break;
            }
            await page.keyboard.press(shiftTabKey);
            const after = (await page.evaluate(() =>
              window.__kikuProbe.captureActiveFocusVisual()
            )) as FocusVisualSnapshot | null;
            if (!after) continue;
            await confirmAndReportObscured(after, `Shift+Tab(${j + 1})`);
          }
        }

        await page.evaluate(() => window.__kikuProbe.restoreFocusScroll());
      }

      // Phase 0c: 200% text-zoom reflow check (WCAG 1.4.4 / 1.4.10) on primary desktop viewport (>= 640px)
      if (isDesktopPrimary && !options.targetSelector && mode !== "component" && remaining() > 400) {
        const zoomFindings = (await page.evaluate((mobile) => {
          const html = document.documentElement;
          const prevVal = html.style.getPropertyValue("font-size");
          const prevPrio = html.style.getPropertyPriority("font-size");
          try {
            const basePx = parseFloat(getComputedStyle(html).fontSize) || 16;
            html.style.setProperty("font-size", `${basePx * 2}px`, "important");
            void html.offsetHeight;
            return window.__kikuProbe.scanGeometry({ isMobile: mobile, reflowOnly: true }).findings;
          } finally {
            if (prevVal) html.style.setProperty("font-size", prevVal, prevPrio);
            else html.style.removeProperty("font-size");
            void html.offsetHeight;
          }
        }, isMobile)) as RawFinding[];

        for (const f of zoomFindings) {
          if (f.code === "HORIZONTAL_SCROLL" && baselineHadHorizontalScroll) continue;
          if (baselineReflowKeys.has(`${f.code}|${f.target.selector}`)) continue;
          addFinding(
            {
              ...f,
              measured: { ...f.measured, zoomPercent: 200 },
              cause:
                f.code === "HORIZONTAL_SCROLL"
                  ? "200% text zoom causes horizontal page scroll (WCAG 1.4.4 / 1.4.10)"
                  : "200% text zoom clips text inside fixed-size container without scroll or ellipsis (WCAG 1.4.4)",
            },
            vp.label,
            ["initial", "zoom:200%"]
          );
        }
      }

      // Phase 1: Widget discovery (with structural representative sampling)
      const discover = (recovery: boolean) => page.evaluate(
        ({ recovery, selector, proposedDocumentId }) => {
          // Stamp an immutable per-document ID instead of reading performance.timeOrigin:
          // WebKit recomputes timeOrigin via MonotonicTime::approximate<WallTime>() on every read,
          // which can flip by ±1ms mid-document and falsely trigger navigation detection.
          const documentId = (window.__kikuDocumentId ??= proposedDocumentId);
          let widgets = window.__kikuProbe.discoverWidgets(undefined, selector);
          const nodes = widgets.map(w => window.__kikuProbe.queryComposed(w.triggerSelector));
          const lostDialog = !recovery && window.__kikuLostDialog?.();
          delete window.__kikuLostDialog;
          const first = window.__kikuInitialTriggers ??= new WeakSet(nodes.filter((el): el is Element => el !== null));
          widgets = widgets.map((w, i) => ({ ...w, seenAtStartup: !!nodes[i] && first.has(nodes[i]!) }));
          const seal = recovery || widgets.some(w => w.adapter !== "native-unannotated");
          return { url: location.href, documentId, widgets, lostDialog, loading: window.__kikuProbe.readLoadState(seal) };
        },
        { recovery, selector: options.targetSelector, proposedDocumentId: ++nextDocumentId }
      );
      const initial = await discover(false);
      if (initial.lostDialog) partialReasons.add("widget-unavailable");
      const widgetUrl = initial.url;
      const { origin, pathname } = new URL(widgetUrl);
      const widgetPath = (url: string) => {
        const current = new URL(url);
        return current.origin === origin && current.pathname === pathname;
      };
      let widgetDocumentId = initial.documentId;
      let widgets = initial.widgets;
      const nextTimer = Math.min(initial.loading.nextStartupTimerMs ?? Infinity, initial.loading.nextRecurringTimerMs ?? Infinity);
      const startupTimerDue = nextTimer < remaining();
      const unfinished = hasPendingTimer(initial.loading) || initial.loading.gets.length > 0;
      // Keep an untouched startup document while normal input probes run. If there
      // are no ready widgets, the current page already serves that purpose.
      const declaredInitial = initial.widgets.filter(isDeclaredWidget);
      if (unfinished && !declaredInitial.length) {
        try {
          const startup = await page.evaluate(discoverLateWidgets, {
            original: [], target: options.targetSelector, maxMs: remaining(), inputMsPerWidget, inputReserveMs, separateVisit: false,
          });
          widgets = startup.widgets;
          if (startup.incomplete) partialReasons.add("startup-incomplete");
        } catch (error) {
          if (!(error instanceof Error) || !/navigation|Execution context was destroyed/i.test(error.message)) throw error;
          await visit.settle(true);
          return;
        }
      }
      if (options.targetSelector !== undefined && !widgets.length) {
        await visit.settle();
        const exists = await page.evaluate(sel => Boolean(window.__kikuProbe.queryComposed(sel)), options.targetSelector);
        if (!exists) throw new Error(`Target selector matched no element: ${options.targetSelector}`);
        partialReasons.add("widget-unavailable");
      }
      if (!widgets.length && !unfinished && !initial.loading.busy && await page.evaluate(() => {
        const body = document.body;
        return !body || (!body.innerText.trim() && !Array.from(body.querySelectorAll("*")).some(el => {
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
        }));
      })) partialReasons.add("empty-document");
      sample.totalWidgets += widgets.length;

      // Phase 2: Enable probe-only mutation blocking + reducedMotion: "reduce"
      await blockWrites();
      await page.emulateMedia({ reducedMotion: "reduce" });

      const settleForegroundFrames = async (frames: number) => {
        if (!restoreForeground) return;
        await page.bringToFront().catch(() => {});
        const capMs = frames >= 2
          ? Math.min(1500, Math.max(0, Math.floor(remaining() - 500)))
          : Math.min(250, Math.max(0, Math.floor(remaining() - 100)));
        if (capMs > 15) await page.evaluate(async ({ count, capMs }) => {
          const start = performance.now();
          // A foregrounded page can still receive throttled frames at first.
          await new Promise<void>(resolve => {
            let frame: number;
            let previous: number | undefined;
            let wallPrevious: number | undefined;
            let seen = 0;
            const finish = () => {
              clearTimeout(timer);
              cancelAnimationFrame(frame);
              resolve();
            };
            const tick = (t: number) => {
              const now = performance.now();
              seen++;
              if (now - start >= capMs ||
                  (seen >= count && (count === 1 || (previous !== undefined && t - previous <= 50 &&
                    wallPrevious !== undefined && now - wallPrevious <= 50)))) {
                finish();
                return;
              }
              previous = t;
              wallPrevious = now;
              frame = requestAnimationFrame(tick);
            };
            const timer = setTimeout(finish, capMs);
            frame = requestAnimationFrame(tick);
          });
        }, { count: frames, capMs }).catch(() => {});

        // A cold compositor may consume the entire frame wait. Reserve time for Escape separately.
        const warmupMs = frames >= 2 ? Math.min(250, Math.max(0, Math.floor(remaining() - 400))) : 0;
        if (warmupMs <= 15) return;
        await page.evaluate(async warmupMs => {
          const anim = document.documentElement.animate([], 1);
          let timer: number | undefined;
          try {
            await Promise.race([
              anim.finished,
              new Promise<void>(resolve => { timer = window.setTimeout(resolve, warmupMs); }),
            ]);
          } finally {
            clearTimeout(timer);
            anim.cancel();
          }
        }, warmupMs).catch(() => {});
      };

      const verifyBorderlineShadows = async (
        candidates: BorderlineShadowSpec[],
        maxDeadline?: number,
      ) => {
        let createdProbe = false;
        const results: Array<{ id: number; p: boolean }> = [];
        for (const cand of candidates) {
          if (remaining() <= 120) break;
          if (maxDeadline !== undefined && performance.now() >= maxDeadline - 15) break;
          const key = Math.round(cand.dpr * 100) / 100 || 1;
          const existing = this.shadowProbeContexts.get(key);
          const coldProbe = !existing || existing.page.isClosed();
          const painted = await this.measureIsolatedShadowPainted(browser, cand, maxDeadline);
          // A cached measurement may leave a missing or closed probe untouched.
          if (coldProbe && this.shadowProbeContexts.get(key)?.page.isClosed() === false) createdProbe = true;
          if (painted === null && maxDeadline !== undefined) continue;
          results.push({ id: cand.id, p: painted === true });
        }
        if (createdProbe) await settleForegroundFrames(1);
        if (results.length > 0) {
          await page.evaluate((items) => {
            for (const { id, p } of items) window.__kikuProbe?.resolveBorderlineShadow(id, p);
          }, results).catch(() => {});
        }
      };

      let escapeTimelineWarmed = false;
      const prepareEscape = async (dpr: number | null | undefined) => {
        let coldProbe = false;
        if (dpr && remaining() > 350) {
          const key = Math.round(dpr * 100) / 100 || 1;
          const existing = this.shadowProbeContexts.get(key);
          coldProbe = !existing || existing.page.isClosed();
          await this.getShadowProbe(browser, dpr).catch(() => {});
        }
        if (restoreForeground && !created.observer && (coldProbe || !escapeTimelineWarmed)) {
          await settleForegroundFrames(2);
          escapeTimelineWarmed = true;
        }
      };

      if (!options.targetSelector && mode !== "component" && remaining() > 250) {
        const borderline = await page.evaluate(async () => {
          await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
          return window.__kikuProbe?.probeBorderlineShadows("page") ?? [];
        });
        if (borderline.length > 0) await verifyBorderlineShadows(borderline);
        const motion = await page.evaluate(() => window.__kikuProbe?.inspectReducedMotionPage() ?? []);
        for (const finding of motion) addFinding(finding, vp.label, ["initial", "reduced-motion"]);
      }

      // Phase 2a: :hover contrast regression check (runs after probe-only mutation blocking is active)
      if (isDesktopPrimary && !options.targetSelector && mode !== "component" && remaining() > 500) {
        const hoverSavedScroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
        const hoverCandidates = await page.evaluate(
          (co) => window.__kikuProbe.listHoverContrastCandidates(co),
          contrastOpts
        );
        if (hoverCandidates.length > 0) {
          await page.evaluate(() => window.__kikuProbe.setHoverProbeInstant(true));
          try {
            for (const cand of hoverCandidates) {
              if (remaining() <= 250) break;
              try {
                await page.locator(cand.selector).first().hover({
                  timeout: Math.min(200, Math.max(50, Math.floor(remaining()))),
                });
              } catch {
                continue;
              }
              await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
              const hoverFinding = (await page.evaluate(
                ({ id, restState, co }) => window.__kikuProbe.evalHoverContrast(id, restState, co),
                { id: cand.id, restState: cand.restState, co: contrastOpts }
              )) as RawFinding | null;
              if (hoverFinding) {
                addFinding(hoverFinding, vp.label, ["initial", `hover(${cand.readableSelector})`]);
                await captureEvidence(hoverFinding);
              }
            }
          } finally {
            await page.mouse.move(0, 0).catch(() => {});
            await page
              .evaluate(({ x, y }) => {
                window.__kikuProbe.clearHoverProbeAttrs();
                if (window.scrollX !== x || window.scrollY !== y) {
                  window.scrollTo({ left: x, top: y, behavior: "instant" });
                }
              }, hoverSavedScroll)
              .catch(() => {});
          }
        }
      }

      const onWidgetDocument = async (): Promise<boolean> => {
        if (!widgetPath(page.url())) return false;
        try {
          return await page.evaluate(
            ({ origin, pathname, stamp }) => location.origin === origin && location.pathname === pathname &&
              window.__kikuDocumentId === stamp && Boolean(window.__kikuProbe),
            { origin, pathname, stamp: widgetDocumentId }
          );
        } catch (error) {
          if (error instanceof Error && /navigation|Execution context was destroyed|frame was detached/i.test(error.message)) return false;
          throw error;
        }
      };

      const escapeFrameGraceMs = 120;
      const escapeFrameGrace = () => Math.min(escapeFrameGraceMs, Math.max(0, Math.floor(remaining() - 50)));
      const readEscapeObservation = () => page.evaluate(
        ms => window.__kikuProbe?.escapeObservation(ms),
        escapeFrameGrace(),
      );

      const settleEscape = async (checkedDocument = false) => {
        if (!checkedDocument && !(await onWidgetDocument())) return { sameDocument: false, settled: null };
        if (remaining() <= 80) return { sameDocument: true, settled: null };
        const maxMs = Math.min(350, Math.max(1, Math.floor(remaining() - 50)));
        try {
          const borderline = await page.evaluate(
            ms => window.__kikuProbe?.probeBorderlineShadows("escape", ms) ?? [],
            maxMs,
          );
          if (borderline.length > 0) {
            const needsScreenshot = borderline.some(
              cand => typeof this.shadowProbeCache.get(this.shadowProbeCacheKey(browser, cand)) !== "boolean",
            );
            if (needsScreenshot && remaining() > 80) {
              // Let pending exit motion finish under the 350ms cap before taking an isolated
              // screenshot in the same browser process (avoids shared-compositor stalls on slow VMs).
              await page.evaluate(
                ms => window.__kikuProbe?.waitEscapePendingMotion?.(ms),
                Math.max(0, Math.floor(remaining() - 50)),
              );
            }
            // These specs are frozen. The page tracks the closure deadline while the isolated probe paints.
            const verifyBudgetMs = Math.min(1000, Math.max(0, Math.floor(remaining() - 200)));
            if (verifyBudgetMs > 15) {
              await verifyBorderlineShadows(borderline, performance.now() + verifyBudgetMs);
            }
          }
          if (remaining() <= 50) return { sameDocument: await onWidgetDocument(), settled: null };
          const settleBudgetMs = Math.max(0, Math.floor(remaining() - 50));
          const settled = await page.evaluate(ms => window.__kikuProbe.settleEscapeMotion(ms), settleBudgetMs);
          return { sameDocument: await onWidgetDocument(), settled };
        } catch (error) {
          if (!(await onWidgetDocument())) return { sameDocument: false, settled: null };
          throw error;
        }
      };
      const newExitFinding = (finding: RawFinding | null, openFindings: readonly RawFinding[]) =>
        finding && ![...openFindings, ...sample.findings].some(f =>
          f.code === finding.code && f.target.selector === finding.target.selector) ? finding : null;

      let restored: typeof initial | undefined;
      let readyDeadline = 0;
      let restoreCostMs = 0;
      const visitedNestedWidgetIds = new Set<string>(widgets.map((x) => x.id));
      const restoreWidgetDocument = async (fresh: boolean): Promise<boolean> => {
        const started = performance.now();
        const timeout = Math.max(1, Math.ceil(speculativeRemaining()));
        try {
          if (fresh || page.url() !== widgetUrl) await created.reloadDocument(widgetUrl, timeout);
          else await page.waitForLoadState("domcontentloaded", { timeout });
          if (!widgetPath(page.url())) return false;
          await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
          restored = await discover(true);
          if (!widgetPath(restored.url)) return false;
          widgetDocumentId = restored.documentId;
          visitedNestedWidgetIds.clear();
          for (const rw of restored.widgets) visitedNestedWidgetIds.add(rw.id);
          restoreCostMs = Math.max(restoreCostMs, performance.now() - started);
          readyDeadline = options.targetSelector ? 0 : Math.min(performance.now() + 600, probeStart + budgetMs);
          return true;
        } catch (error) {
          // The app may redirect again, fail to load, or use up the remaining budget.
          if (!(error instanceof Error) || !/Timeout|net::|navigation|Execution context was destroyed/i.test(error.message)) throw error;
          return false;
        }
      };

      type Pass = "initial" | "render" | "replay";
      const resolveWidget = async (widget: DiscoveredWidgetDto, pass: Pass) => {
        if (!restored && initialTabDeadline && widget.kind === "tabs") {
          // No navigation occurred. Honor the original settling deadline and
          // resolve live controls again in case hydration replaced the tabs.
          const left = initialTabDeadline - performance.now();
          if (left > 0) await page.evaluate(ms => window.__kikuProbe.waitUntilSettled(ms), left);
          restored = await discover(false);
        }
        if (!restored) return { target: widget, complete: true };
        if (pass === "render") restored = await discover(true);
        while (widgetPath(restored.url) && restored.documentId === widgetDocumentId) {
          const match = findRestoredWidget(widget, restored.widgets);
          const remainingMs = readyDeadline - performance.now();
          if (pass === "initial" || match?.complete || remainingMs <= 0) return match;
          await page.waitForTimeout(Math.min(40, remainingMs));
          restored = await discover(true);
        }
        return undefined;
      };

      type PanelAction = "nested" | "tab-entry" | "escape" | "cleanup";
      type TabCheck = { id: string; generation: number; node: JSHandle<Element | null>; document: number; load: PageLoadState };
      type WidgetFinding = [...Parameters<typeof addFinding>, TabCheck?];
      const lateTabs = new Map<TabCheck, Parameters<typeof addFinding>>();
      let generation = 0;
      let previousTabGroup = 0;
      const needCleanConfirmation: Array<[string, Parameters<typeof addFinding>]> = [];
      type Observation = {
        id: string;
        record: (...args: WidgetFinding) => void;
        panelChecks: Map<string, boolean>;
        beforeAction: (action: PanelAction) => Promise<boolean>;
      };
      type ParentOverlayContext = {
        triggerSelector: string;
        panelSelector: string;
        role: string;
        adapter: string;
        kind: string;
      };
      const probeWidget = async (
        w: DiscoveredWidgetDto,
        prefixPath: readonly string[],
        depth: number,
        observation: Observation,
        parentOverlay?: ParentOverlayContext,
        activeTriggers: ReadonlySet<string> = new Set(),
        parentPanels: readonly Pick<DiscoveredWidgetDto, "triggerSelector" | "adapter" | "kind">[] = []
      ): Promise<{ parentClosed?: boolean; openedDialog?: boolean } | void> => {
        const { record, beforeAction } = observation;
        const speculative = !isDeclaredWidget(w);
        if (remaining() <= 0) {
          if (!speculative) partialReasons.add("budget-exhausted");
          return;
        }
        const currentAncestors = new Set(activeTriggers);
        currentAncestors.add(w.triggerSelector);

        // Generated widget IDs reflect discovery order and can refer to a
        // different control after an edit. Record the path before the click.
        const reviewTarget = await page.evaluate(sel => window.__kikuProbe.getReadableSelector(sel), w.triggerSelector);
        const stepLabel = `click(${reviewTarget})`;
        const statePath = [...prefixPath, stepLabel];

        const activation = (
          action: "tab-panel" | "combobox-expanded" | "listbox-touch" | "disabled-toggle",
          result: ActivationResult,
          role: string, key: string, evidence: string, cause: string, path = statePath,
        ) => {
          const { broken, target, context } = result;
          const check = "overlay:" + createHash("sha256").update(JSON.stringify([
            activeBrowser, vp.label, action, w.triggerSelector, target, context, key,
          ])).digest("hex").slice(0, 32);
          // A clean subcheck needs a separate receipt only for action review or a prior failure.
          if (!broken && !options.trackActions && !requiredChecks?.includes(check)) return;
          describe(check, panelActionLabels[action], target, context);
          observation.panelChecks.set(check, broken || observation.panelChecks.get(check) === true);
          if (broken) record({
            code: "INVALID_ARIA_STATE", severity: "error",
            target: { selector: target, role, textPreview: null, sourceHint: w.sourceHint, classes: [] },
            measured: { key, [evidence]: 1 }, cause,
          }, vp.label, path);
        };
        if (w.kind === "disabled-toggle") {
          if (isPrimary && depth === 1) {
            const result = await probeDisabledToggle(page, w.triggerSelector, remaining);
            if (result.cleanupIncomplete) partialReasons.add("overlay-cleanup-incomplete");
            if (result.status === "incomplete") partialReasons.add(result.budgetExhausted ? "budget-exhausted" : "disabled-toggle-incomplete");
            if (result.status === "tested" && await onWidgetDocument()) {
              sample.totalStatesExplored++;
              activation("disabled-toggle", result, result.context, "click", "disabledChanged",
                "Clicking a control marked aria-disabled changed its checked state");
            }
          }
          return;
        }

        // Capture pre-click tab state when widget is a tab
        const preTabState =
          w.kind === "tabs"
            ? await page.evaluate(tabBeforeClick, {
                selector: w.triggerSelector, previousGroup: previousTabGroup,
                maxMs: isPrimary ? Math.min(250, remaining() - inputReserveMs) : 0,
              })
            : null;
        const checkTabArrow = isPrimary && preTabState !== null && preTabState.tabCount >= 2;
        if (!preTabState || preTabState.group !== previousTabGroup) {
          generation++;
          if (lateTabs.size) startCleanObservation();
        }
        previousTabGroup = preTabState?.group ?? 0;

        const trigger = page.locator(w.triggerSelector).first();
        const overlay = w.kind === "dialog" || w.kind === "popover" || w.kind === "menu" || w.kind === "combobox";
        const triggerState = (remember = false) => page.evaluate(({ sel, remember, dialog }) => {
          const el = window.__kikuProbe.queryComposed(sel);
          if (remember && el) window.__kikuProbe.rememberDialogs(el, dialog ? sel : undefined);
          const disabled = !!el?.closest(':disabled, [inert], [aria-disabled="true"]');
          const closedListbox = !disabled && el?.matches('button[aria-haspopup="listbox"]') &&
            !window.__kikuProbe.isStillOpen(sel, "aria-generic", "menu");
          return { disabled, closedListbox, load: disabled ? window.__kikuProbe.readLoadState() : undefined };
        }, { sel: w.triggerSelector, remember, dialog: w.kind === "dialog" && !speculative });
        const hydrating = (load: PageLoadState | undefined) =>
          !!load && (load.busy || load.pendingStartupGet || hasPendingTimer(load));
        const inferredDialog = speculative || w.adapter === "declarative-modal";
        const before = overlay ? await triggerState(w.kind === "dialog") : undefined;
        const wasInitiallyOpen =
          w.kind === "combobox"
            ? await page.evaluate(
                ({ sel, adapter, kind }) => window.__kikuProbe.isStillOpen(sel, adapter, kind),
                { sel: w.triggerSelector, adapter: w.adapter, kind: w.kind }
              )
            : false;
        const preSwitchState =
          w.kind === "switch"
            ? await page.evaluate((sel) => window.__kikuProbe.getSwitchCheckedState(sel), w.triggerSelector)
            : null;
        let openedViaKeyboard = false;
        let nonNativeKeyboardFailed: { tag: string; role: string } | null = null;

        const clickTimeoutMs = Math.max(500, Math.min(1000, Math.floor(budgetMs * 0.1)));
        const scrollTriggerIntoViewIfNeeded = async () => {
          if (remaining() <= 0 || !(await onWidgetDocument())) return;
          const completelyOffscreen = await page
            .evaluate((sel) => {
              const el = window.__kikuProbe.queryComposed(sel);
              if (!(el instanceof HTMLElement)) return false;
              const r = el.getBoundingClientRect();
              if (r.width === 0 && r.height === 0) return false;
              let visTop = 0;
              let visLeft = 0;
              let visBottom = window.innerHeight;
              let visRight = window.innerWidth;
              let cur: Element | null =
                el.parentElement ??
                (el.getRootNode() instanceof ShadowRoot ? (el.getRootNode() as ShadowRoot).host : null);
              while (cur && cur !== document.documentElement && cur !== document.body) {
                const cs = getComputedStyle(cur);
                if (/(auto|scroll|hidden|clip)/.test(`${cs.overflowX} ${cs.overflowY}`)) {
                  const cr = cur.getBoundingClientRect();
                  visTop = Math.max(visTop, cr.top);
                  visLeft = Math.max(visLeft, cr.left);
                  visBottom = Math.min(visBottom, cr.bottom);
                  visRight = Math.min(visRight, cr.right);
                }
                cur =
                  cur.parentElement ??
                  (cur.getRootNode() instanceof ShadowRoot ? (cur.getRootNode() as ShadowRoot).host : null);
              }
              return r.bottom <= visTop || r.top >= visBottom || r.right <= visLeft || r.left >= visRight;
            }, w.triggerSelector)
            .catch(() => false);
          if (!completelyOffscreen || !(await onWidgetDocument())) return;
          const scrolled = await trigger
            .scrollIntoViewIfNeeded({ timeout: Math.max(1, Math.min(clickTimeoutMs, remaining())) })
            .then(() => true, () => false);
          if (scrolled || !(await onWidgetDocument())) return;
          await page
            .evaluate((sel) => {
              const el = window.__kikuProbe.queryComposed(sel);
              if (!(el instanceof HTMLElement)) return;
              el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
            }, w.triggerSelector)
            .catch(() => {});
        };

        // Verify keyboard activation (Enter / Space) on non-native focusable overlay triggers
        // (e.g. <div role="button" tabindex="0">). Flagged ONLY if click() later opens the panel (0% FP).
        if (overlay && w.kind !== "combobox" && isPrimary && !before?.disabled && remaining() > 0) {
          const nonNativeCandidate = await page.evaluate((sel) => {
            const el = window.__kikuProbe.queryComposed(sel);
            if (!(el instanceof HTMLElement) || el.closest(':disabled, [inert], [aria-disabled="true"]')) return null;
            const tag = el.tagName;
            if (
              tag === "BUTTON" ||
              tag === "A" ||
              tag === "SUMMARY" ||
              tag === "INPUT" ||
              tag === "SELECT" ||
              tag === "TEXTAREA"
            ) {
              return null;
            }
            if (el.tabIndex < 0) return null;
            const role = el.getAttribute("role");
            const hasPopup =
              el.hasAttribute("aria-haspopup") ||
              el.hasAttribute("aria-controls") ||
              el.hasAttribute("popovertarget");
            if (role !== "button" && !hasPopup) return null;
            return { tag: tag.toLowerCase(), role: role || tag.toLowerCase() };
          }, w.triggerSelector);

          if (nonNativeCandidate) {
            await scrollTriggerIntoViewIfNeeded();
            if (!(await onWidgetDocument())) return;
          }
          const nonNative = nonNativeCandidate
            ? await page.evaluate(({ sel, tag, role }) => {
                const el = window.__kikuProbe.queryComposed(sel);
                if (!(el instanceof HTMLElement) || el.closest(':disabled, [inert], [aria-disabled="true"]')) return null;
                el.focus({ preventScroll: true });
                if (!window.__kikuProbe.isDeepActive(sel)) return null;
                return { tag, role, scrollX: window.scrollX, scrollY: window.scrollY };
              }, { sel: w.triggerSelector, ...nonNativeCandidate })
            : null;

          if (nonNative) {
            const checkOpen = () =>
              page.evaluate(
                ({ sel, adapter, kind }) => window.__kikuProbe.isStillOpen(sel, adapter, kind),
                { sel: w.triggerSelector, adapter: w.adapter, kind: w.kind }
              );
            const waitTwoFrames = () =>
              page.evaluate(
                () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
              );
            const waitForKeyboardActivation = async (): Promise<{ open: boolean; pending: boolean; navigated: boolean }> => {
              await waitTwoFrames();
              if (!(await onWidgetDocument())) return { open: false, pending: false, navigated: true };
              if (await checkOpen()) return { open: true, pending: false, navigated: false };
              let state = await page.evaluate(() => window.__kikuKeyProbeControl?.("read") ?? { scheduled: 0, pending: 0 });
              if (state.pending > 0) {
                const settleDeadline = performance.now() + Math.min(500, Math.max(0, remaining()));
                while (state.pending > 0 && performance.now() < settleDeadline) {
                  await page.waitForTimeout(Math.min(20, Math.max(1, settleDeadline - performance.now())));
                  if (!(await onWidgetDocument())) return { open: false, pending: false, navigated: true };
                  if (await checkOpen()) return { open: true, pending: false, navigated: false };
                  state = await page.evaluate(() => window.__kikuKeyProbeControl?.("read") ?? { scheduled: 0, pending: 0 });
                }
                if (state.pending === 0) {
                  await waitTwoFrames();
                  if (!(await onWidgetDocument())) return { open: false, pending: false, navigated: true };
                  if (await checkOpen()) return { open: true, pending: false, navigated: false };
                  state = await page.evaluate(() => window.__kikuKeyProbeControl?.("read") ?? { scheduled: 0, pending: 0 });
                }
              }
              return { open: false, pending: state.pending > 0, navigated: false };
            };

            let enterRes = { open: false, pending: false, navigated: false };
            let spaceRes = { open: false, pending: false, navigated: false };
            try {
              await page.evaluate(() => window.__kikuKeyProbeControl?.("start"));
              await page.keyboard.press("Enter");
              enterRes = await waitForKeyboardActivation();
              if (enterRes.navigated) return;
              if (!enterRes.open && !enterRes.pending) {
                const refocused = await page.evaluate((sel) => {
                  const el = window.__kikuProbe.queryComposed(sel);
                  if (!(el instanceof HTMLElement)) return false;
                  if (!window.__kikuProbe.isDeepActive(sel)) el.focus({ preventScroll: true });
                  return window.__kikuProbe.isDeepActive(sel);
                }, w.triggerSelector);
                if (refocused) {
                  await page.evaluate(() => window.__kikuKeyProbeControl?.("start"));
                  await page.keyboard.press("Space");
                  spaceRes = await waitForKeyboardActivation();
                  if (spaceRes.navigated) return;
                  if (!spaceRes.open && !spaceRes.pending) {
                    // Restore scroll if unhandled Space scrolled the page
                    await page.evaluate(
                      ({ x, y }) => {
                        if (window.scrollX !== x || window.scrollY !== y) {
                          window.scrollTo({ left: x, top: y, behavior: "instant" });
                        }
                      },
                      { x: nonNative.scrollX, y: nonNative.scrollY }
                    );
                  }
                }
              }
            } finally {
              await page.evaluate(() => window.__kikuKeyProbeControl?.("stop")).catch(() => {});
            }

            if (enterRes.open || spaceRes.open) {
              openedViaKeyboard = true;
            } else if (!enterRes.pending && !spaceRes.pending) {
              nonNativeKeyboardFailed = { tag: nonNative.tag, role: nonNative.role };
            }
          }
        }

        const click = async () => {
          if (openedViaKeyboard) return;
          if (nonNativeKeyboardFailed) {
            const openedLate = await page.evaluate(
              ({ sel, adapter, kind }) => window.__kikuProbe.isStillOpen(sel, adapter, kind),
              { sel: w.triggerSelector, adapter: w.adapter, kind: w.kind }
            );
            if (openedLate) {
              openedViaKeyboard = true;
              nonNativeKeyboardFailed = null;
              return;
            }
          }
          if (activeBrowser === "webkit" && overlay) {
            if (depth === 1) {
              // Ensure no stray top-layer modal dialog from an earlier late-opening widget makes subsequent triggers inert.
              const hasStrayModal = await page
                .evaluate(() => Boolean(document.querySelector("dialog:modal")))
                .catch(() => false);
              if (hasStrayModal) {
                await page.keyboard.press("Escape").catch(() => {});
                await page
                  .evaluate(() => {
                    for (const dlg of document.querySelectorAll("dialog:modal")) {
                      if (dlg instanceof HTMLDialogElement && dlg.open) dlg.close();
                    }
                  })
                  .catch(() => {});
              }
            }
            // macOS WebKit blurs native buttons/links on mousedown, hiding Escape focus restoration; activate via keyboard instead.
            const target = { sel: w.triggerSelector, adapter: w.adapter, kind: w.kind };
            const canKeyboardActivate = await page.evaluate((sel) => {
              const el = window.__kikuProbe.queryComposed(sel);
              if (!(el instanceof HTMLElement) || el.closest(':disabled, [inert], [aria-disabled="true"]')) return false;
              return (
                el.tagName === "BUTTON" ||
                el.matches("a[href]") ||
                el.tagName === "SUMMARY" ||
                (el.tagName === "INPUT" && /^(?:button|submit|reset|image)$/i.test((el as HTMLInputElement).type))
              );
            }, w.triggerSelector);
            if (canKeyboardActivate) {
              await scrollTriggerIntoViewIfNeeded();
              if (!(await onWidgetDocument())) return;
            }
            const focusedTrigger = canKeyboardActivate
              ? await page.evaluate(({ sel, adapter, kind }) => {
                  const el = window.__kikuProbe.queryComposed(sel);
                  if (!(el instanceof HTMLElement) || el.closest(':disabled, [inert], [aria-disabled="true"]')) return false;
                  el.focus({ preventScroll: true });
                  if (!window.__kikuProbe.isDeepActive(sel)) return false;
                  const win = window as unknown as {
                    __kikuEnterClickSeen?: boolean;
                    __kikuEnterClickTarget?: HTMLElement;
                    __kikuEnterClickHandler?: () => void;
                  };
                  win.__kikuEnterClickSeen = false;
                  win.__kikuEnterClickTarget = el;
                  const onClick = () => { win.__kikuEnterClickSeen = true; };
                  win.__kikuEnterClickHandler = onClick;
                  el.addEventListener("click", onClick, { capture: true, once: true });
                  return { wasOpen: window.__kikuProbe.isStillOpen(sel, adapter, kind) };
                }, target)
              : false;
            if (focusedTrigger) {
              let enterClickSeen = false;
              try {
                await page.keyboard.press("Enter");
                if (await onWidgetDocument()) {
                  // Some native menu buttons handle Enter on keydown and cancel
                  // the synthesized click. Never refocus or activate an opened menu twice.
                  const activation = { ...target, wasOpen: focusedTrigger.wasOpen };
                  const waitActivation = async (maxMs: number) => {
                    const end = performance.now() + maxMs;
                    do {
                      const delivered = await page.evaluate(({ sel, adapter, kind, wasOpen }) =>
                        Boolean((window as unknown as { __kikuEnterClickSeen?: boolean }).__kikuEnterClickSeen) ||
                          (!wasOpen && window.__kikuProbe.isStillOpen(sel, adapter, kind)), activation
                      ).catch(() => true);
                      if (delivered) return true;
                      if (performance.now() >= end) return false;
                      await page.waitForTimeout(Math.min(10, Math.max(1, end - performance.now())));
                    } while (await onWidgetDocument());
                    return true;
                  };
                  if (remaining() > 20 && !(await waitActivation(Math.min(120, remaining()))) &&
                      process.platform === "darwin" && (await onWidgetDocument())) {
                    await page.bringToFront().catch(() => {});
                    const retry = await page.evaluate(({ sel, adapter, kind, wasOpen }) => {
                      const win = window as unknown as { __kikuEnterClickSeen?: boolean; __kikuEnterClickTarget?: HTMLElement };
                      const el = window.__kikuProbe.queryComposed(sel);
                      if (!(el instanceof HTMLElement) || el !== win.__kikuEnterClickTarget || win.__kikuEnterClickSeen ||
                          (!wasOpen && window.__kikuProbe.isStillOpen(sel, adapter, kind))) return false;
                      el.focus({ preventScroll: true });
                      return window.__kikuProbe.isDeepActive(sel);
                    }, activation).catch(() => false);
                    if (retry) {
                      await page.keyboard.press("Enter");
                      await waitActivation(Math.min(80, Math.max(1, remaining())));
                    }
                  }
                }
              } finally {
                enterClickSeen = await page
                  .evaluate(() => {
                    const win = window as unknown as {
                      __kikuEnterClickSeen?: boolean;
                      __kikuEnterClickTarget?: HTMLElement;
                      __kikuEnterClickHandler?: () => void;
                    };
                    const seen = Boolean(win.__kikuEnterClickSeen);
                    if (win.__kikuEnterClickTarget && win.__kikuEnterClickHandler) {
                      win.__kikuEnterClickTarget.removeEventListener("click", win.__kikuEnterClickHandler, { capture: true });
                    }
                    delete win.__kikuEnterClickTarget;
                    delete win.__kikuEnterClickHandler;
                    return seen;
                  })
                  .catch(() => false);
              }
              if (enterClickSeen || focusedTrigger.wasOpen || !(await onWidgetDocument())) return;
              const opened = await page.evaluate(async ({ sel, adapter, kind, maxWaitMs }) => {
                const deadline = performance.now() + maxWaitMs;
                while (performance.now() < deadline) {
                  if (window.__kikuProbe.isStillOpen(sel, adapter, kind)) return true;
                  await new Promise(resolve => setTimeout(resolve, 10));
                }
                return window.__kikuProbe.isStillOpen(sel, adapter, kind);
              }, { ...target, maxWaitMs: Math.min(120, Math.max(0, remaining())) }).catch(() => false);
              if (opened || !(await onWidgetDocument())) return;
              const canUseSpace = await page.evaluate((sel) => {
                const el = window.__kikuProbe.queryComposed(sel);
                if (
                  !(el instanceof HTMLButtonElement) ||
                  el.getAttribute("aria-haspopup") !== "listbox" ||
                  (el.form && el.type !== "button") ||
                  el.closest(':disabled, [inert], [aria-disabled="true"]')
                ) return false;
                el.focus({ preventScroll: true });
                return window.__kikuProbe.isDeepActive(sel);
              }, w.triggerSelector).catch(() => false);
              if (!canUseSpace || !(await onWidgetDocument()) || remaining() <= 20) return;
              await page.keyboard.press("Space");
              await page.evaluate(async ({ sel, adapter, kind, maxWaitMs }) => {
                const deadline = performance.now() + maxWaitMs;
                while (performance.now() < deadline) {
                  if (window.__kikuProbe.isStillOpen(sel, adapter, kind)) return true;
                  await new Promise(resolve => setTimeout(resolve, 10));
                }
                return window.__kikuProbe.isStillOpen(sel, adapter, kind);
              }, { ...target, maxWaitMs: Math.min(160, Math.max(0, remaining())) }).catch(() => false);
              return;
            }
          }
          const retryWebKitClick = activeBrowser === "webkit" && process.platform === "darwin";
          const guardTimeout = (activeBrowser === "firefox" && (overlay || checkTabArrow)) ||
            (activeBrowser === "webkit" && (w.kind === "combobox" || checkTabArrow));
          if (retryWebKitClick || guardTimeout) {
            const armed = await page
              .evaluate(sel => {
                const target = window.__kikuProbe.queryComposed(sel);
                if (!(target instanceof HTMLElement)) return false;
                const delivery = {
                  target, pointer: false, click: false,
                  listener: (event: Event) => {
                    if (event.type === "click") delivery.click = true;
                    else delivery.pointer = true;
                  },
                };
                window.__kikuClickDelivery = delivery;
                for (const type of ["pointerdown", "mousedown", "click"]) {
                  window.addEventListener(type, delivery.listener, { capture: true });
                }
                return true;
              }, w.triggerSelector)
              .catch(() => false);
            const readDelivery = () => page.evaluate(({ sel, adapter, kind, overlay }) => {
              const delivery = window.__kikuClickDelivery;
              if (!delivery) return null;
              const target = window.__kikuProbe.queryComposed(sel);
              const sameTarget = target === delivery.target;
              const open = sameTarget && overlay && window.__kikuProbe.isStillOpen(sel, adapter, kind);
              return {
                pointer: delivery.pointer, click: delivery.click, open,
                canRetry: sameTarget && !open && !target?.closest(':disabled, [inert], [aria-disabled="true"]'),
              };
            }, { sel: w.triggerSelector, adapter: w.adapter, kind: w.kind, overlay }).catch(() => null);
            const needsClick = (delivery: Awaited<ReturnType<typeof readDelivery>>) =>
              Boolean(delivery?.canRetry && !delivery.click && (!delivery.pointer || overlay));
            const clickWithBudget = () => trigger.click({ timeout: Math.max(1, Math.min(clickTimeoutMs, remaining())) });
            try {
              try { await clickWithBudget(); }
              catch (error) {
                if (!guardTimeout || !armed || !(error instanceof Error) || error.name !== "TimeoutError" || !(await onWidgetDocument())) throw error;
                const delivery = await readDelivery();
                if (delivery?.click && delivery.open) return;
                // Do not repeat an action that may already have reached a pointer handler.
                if (!delivery?.canRetry || delivery.pointer || delivery.click || remaining() <= 0) throw error;
                await clickWithBudget();
                return;
              }
              if (!retryWebKitClick || !armed || !(await onWidgetDocument()) || !needsClick(await readDelivery())) return;
              // WebKit can deliver the press without the click, even when Playwright resolves click().
              await page.bringToFront().catch(() => {});
              await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null)))).catch(() => {});
              if (!(await onWidgetDocument()) || !needsClick(await readDelivery())) return;
              await trigger.click({ timeout: Math.max(1, Math.min(clickTimeoutMs, remaining())) });
              if (!(await onWidgetDocument())) return;
              const delivery = await readDelivery();
              if (!delivery?.canRetry || delivery.click || speculative) return;
              if (!delivery.pointer) {
                await page.evaluate(() => window.__kikuClickDelivery?.target.click()).catch(() => {});
              } else if (overlay) {
                partialReasons.add("trigger-click-failed");
              }
            } finally {
              if (armed) {
                await page
                  .evaluate(() => {
                    const delivery = window.__kikuClickDelivery;
                    if (delivery) {
                      for (const type of ["pointerdown", "mousedown", "click"]) {
                        window.removeEventListener(type, delivery.listener, { capture: true });
                      }
                      delete window.__kikuClickDelivery;
                    }
                  })
                  .catch(() => {});
              }
            }
            return;
          }
          await trigger.click({ timeout: Math.max(1, Math.min(clickTimeoutMs, remaining())) });
        };
        try {
          if (isPrimary && before?.closedListbox) {
            const result = await probeComboboxExpanded(page, w.triggerSelector, click, remaining);
            if (result.status === "incomplete") partialReasons.add(result.budgetExhausted ? "budget-exhausted" : "combobox-expanded-incomplete");
            if (result.status === "tested") activation("combobox-expanded", result, "combobox", "click", "listboxVisible",
              "The button opened a list of options while its combobox did not report aria-expanded=true");
          } else await click();
        } catch (error) {
          if (speculative) return;
          if (!overlay) {
            if (checkTabArrow && await onWidgetDocument()) partialReasons.add("trigger-click-failed");
            return;
          }
          if (!(await onWidgetDocument())) return;
          const after = await triggerState();
          const disabled = before?.disabled || after.disabled;
          const pendingHydration = hydrating(before?.load) || hydrating(after.load);
          if (disabled && error instanceof Error && error.name === "TimeoutError" && remaining() > 0) {
            // Retry once on this document without consuming a fresh visit budget.
            try {
              await click();
            } catch {
              if (!(await onWidgetDocument())) return;
              const latest = await triggerState();
              if (!latest.disabled || pendingHydration || hydrating(latest.load)) {
                partialReasons.add("disabled-trigger-timeout");
              }
              // A still-disabled control without a startup signal may be intentionally unavailable.
              return;
            }
          } else {
            if (!after.disabled || pendingHydration) {
              partialReasons.add(disabled ? "disabled-trigger-timeout" : "trigger-click-failed");
            }
            return;
          }
        }
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
        sample.totalStatesExplored++;
        if (!(await onWidgetDocument())) return;

        // Switch Space keyboard toggle probe (0% FP: verified only when mouse click() actually toggled aria-checked/.checked)
        if (w.kind === "switch" && preSwitchState && !preSwitchState.disabled && isPrimary && remaining() > 150) {
          const afterClickSwitch = await page.evaluate(
            (sel) => window.__kikuProbe.getSwitchCheckedState(sel),
            w.triggerSelector
          );
          if (
            afterClickSwitch &&
            !afterClickSwitch.disabled &&
            afterClickSwitch.checked !== preSwitchState.checked
          ) {
            if (activeBrowser === "webkit") {
              await page.bringToFront().catch(() => {});
            }
            const focusedSwitch = await page.evaluate((sel) => {
              const el = window.__kikuProbe.queryComposed(sel);
              if (!(el instanceof HTMLElement)) return null;
              el.focus({ preventScroll: true });
              if (!window.__kikuProbe.isDeepActive(sel)) return null;
              return { scrollX: window.scrollX, scrollY: window.scrollY };
            }, w.triggerSelector);
            if (focusedSwitch) {
              let switchPending = false;
              const hasSwitchToggled = () =>
                page.evaluate(
                  ({ sel, prev }) => {
                    const s = window.__kikuProbe.getSwitchCheckedState(sel);
                    return Boolean(s && s.checked !== prev);
                  },
                  { sel: w.triggerSelector, prev: afterClickSwitch.checked }
                );
              const waitTwoSwitchFrames = () =>
                page.evaluate(
                  () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
                );
              try {
                await page.evaluate(() => window.__kikuKeyProbeControl?.("start"));
                await page.keyboard.press("Space");
                await waitTwoSwitchFrames();
                if (!(await onWidgetDocument())) return;
                let toggled = await hasSwitchToggled();
                if (!toggled) {
                  let kState = await page.evaluate(
                    () => window.__kikuKeyProbeControl?.("read") ?? { scheduled: 0, pending: 0 }
                  );
                  if (kState.pending > 0) {
                    const settleDeadline = performance.now() + Math.min(750, Math.max(0, remaining()));
                    while (kState.pending > 0 && performance.now() < settleDeadline) {
                      await page.waitForTimeout(Math.min(20, Math.max(1, settleDeadline - performance.now())));
                      if (!(await onWidgetDocument())) return;
                      toggled = await hasSwitchToggled();
                      if (toggled) break;
                      kState = await page.evaluate(
                        () => window.__kikuKeyProbeControl?.("read") ?? { scheduled: 0, pending: 0 }
                      );
                    }
                    if (!toggled && kState.pending === 0) {
                      await waitTwoSwitchFrames();
                      if (!(await onWidgetDocument())) return;
                      toggled = await hasSwitchToggled();
                      if (!toggled) {
                        kState = await page.evaluate(
                          () => window.__kikuKeyProbeControl?.("read") ?? { scheduled: 0, pending: 0 }
                        );
                      }
                    }
                  }
                  switchPending = !toggled && kState.pending > 0;
                }
              } finally {
                await page.evaluate(() => window.__kikuKeyProbeControl?.("stop")).catch(() => {});
              }
              if (!(await onWidgetDocument())) return;
              await page.evaluate(
                ({ x, y }) => {
                  if (window.scrollX !== x || window.scrollY !== y) {
                    window.scrollTo({ left: x, top: y, behavior: "instant" });
                  }
                },
                { x: focusedSwitch.scrollX, y: focusedSwitch.scrollY }
              );
              if (switchPending) {
                if (remaining() <= 0) partialReasons.add("budget-exhausted");
                return;
              }
              const afterSpaceSwitch = await page.evaluate(
                (sel) => window.__kikuProbe.getSwitchCheckedState(sel),
                w.triggerSelector
              );
              if (afterSpaceSwitch && afterSpaceSwitch.checked === afterClickSwitch.checked) {
                const readableSwitchSel = await page.evaluate(
                  (sel) => window.__kikuProbe.getReadableSelector(sel),
                  w.triggerSelector
                );
                const switchFinding: RawFinding = {
                  code: "KEYBOARD_NAV_BROKEN",
                  severity: "error",
                  target: {
                    selector: readableSwitchSel,
                    role: "switch",
                    textPreview: w.textPreview,
                    sourceHint: w.sourceHint,
                    classes: [],
                  },
                  measured: {
                    key: "Space",
                    role: "switch",
                    ariaCheckedAfterClick: afterClickSwitch.checked,
                    ariaCheckedAfterSpace: afterSpaceSwitch.checked,
                  },
                  cause: "Switch control toggles on mouse click but ignores Space key activation",
                };
                record(switchFinding, vp.label, [...statePath, "Space"]);
                await captureEvidence(switchFinding);
              }
            }
          }
          return;
        }

        if (w.kind === "combobox" && isPrimary && depth === 1 && !wasInitiallyOpen && remaining() > 400) {
          const edits = await probeComboboxEditing(page, w.triggerSelector, w.adapter, remaining);
          if (!(await onWidgetDocument())) return;
          for (const { key, blocked } of edits) {
            const check = "overlay:" + createHash("sha256").update(JSON.stringify([
              activeBrowser, vp.label, w.triggerSelector, "combobox-editing", key,
            ])).digest("hex").slice(0, 32);
            describe(check, key + " caret", reviewTarget, w.controls ?? undefined);
            observation.panelChecks.set(check, blocked || observation.panelChecks.get(check) === true);
            if (!blocked) continue;
            const finding: RawFinding = {
              code: "KEYBOARD_NAV_BROKEN",
              severity: "error",
              target: {
                selector: w.triggerSelector,
                role: "combobox",
                textPreview: null,
                sourceHint: w.sourceHint,
                classes: [],
              },
              measured: { key, role: "combobox", defaultPrevented: 1, expanded: 0 },
              cause: `The closed combobox cancelled ${key} and left the text caret in place`,
            };
            record(finding, vp.label, [...statePath, key]);
          }
        }

        // Inspect the clicked tab's panel before ArrowRight can select a different one.
        const panelOptions = {
          sel: w.triggerSelector, adapter: w.adapter, kind: w.kind, isMobile,
          contrastOpts: { ...contrastOpts, parentPanels },
        };
        // Wait first, then read the live panel in the same browser task. An
        // idle animation list cannot validate a sample taken before the wait.
        const inspect = async (retry = false) => {
          const result = await page.evaluate(async ({ sel, adapter, kind, isMobile, contrastOpts, retry, budget }) => {
            const probe = window.__kikuProbe;
            const start = performance.now();
            const deadline = start + Math.min(500, budget);
            const el = probe.queryComposed(sel);
            while (true) {
              const limit = Math.max(0, Math.min(600, start + budget - performance.now()));
              const settled = await probe.waitForContrast(limit, { sel, adapter, kind });
              const panel = probe.inspectOpenPanel(sel, adapter, kind, isMobile, contrastOpts);
              // A toggle can be linked only after activation. Do not click twice.
              if (!retry || panel.open || !settled || !el?.isConnected || !el.hasAttribute("aria-expanded") ||
                  performance.now() >= deadline) return { panel, settled };
              await new Promise(resolve => setTimeout(resolve, Math.min(16, deadline - performance.now())));
            }
          }, { ...panelOptions, retry, budget: remaining() });
          if (!result.settled) partialReasons.add("theme-transition-incomplete");
          return result.panel;
        };
        let inspection = await inspect(w.kind === "popover" && w.adapter === "aria-generic");
        if (!(await onWidgetDocument())) return;
        if (inspection.triggerMissing && w.kind === "dialog" && !speculative) partialReasons.add("widget-unavailable");
        if (!inspection.open && remaining() <= 0) partialReasons.add("budget-exhausted");

        // Some comboboxes only open their popup listbox on ArrowDown rather than click alone.
        if (!inspection.open && w.kind === "combobox" && isPrimary && remaining() > 150) {
          const focusedCombo = await page.evaluate((sel) => {
            if (window.__kikuProbe.isFocusOnTrigger(sel)) return true;
            const el = window.__kikuProbe.queryComposed(sel);
            if (!(el instanceof HTMLElement)) return false;
            el.focus({ preventScroll: true });
            return window.__kikuProbe.isFocusOnTrigger(sel);
          }, w.triggerSelector);
          if (focusedCombo) {
            await page.keyboard.press("ArrowDown");
            await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
            if (await onWidgetDocument()) {
              inspection = await inspect();
            }
          }
        }

        // On WebKit, Enter-synthesized button activation / invoker commands can commit one frame after rAF #1.
        // Recheck after two frames so late-opening modal dialogs are inspected and closed via Escape instead of staying open.
        if (!inspection.open && overlay && activeBrowser === "webkit" && remaining() > 80) {
          await page.evaluate(
            () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
          );
          if (await onWidgetDocument()) {
            inspection = await inspect();
          }
        }

        let blockedListbox: RawFinding | undefined;
        if (inspection.inertListbox && remaining() > 850 && (depth > 1 || await beforeAction("tab-entry"))) {
          // Reinspect after opening transitions. Hit testing through an inert
          // wrapper alone can look like an unrelated stacking problem.
          await page.waitForTimeout(250);
          if (!(await onWidgetDocument())) return;
          inspection = await inspect();
          if (!(await onWidgetDocument())) return;
          if (inspection.inertListbox && inspection.panelSelector) {
            const finding: RawFinding = {
              code: "KEYBOARD_NAV_BROKEN", severity: "error",
              target: {
                selector: inspection.panelSelector, role: "listbox",
                textPreview: w.textPreview, sourceHint: w.sourceHint, classes: [],
              },
              measured: { key: "Tab", role: "listbox", inert: 1 },
              cause: "The open listbox was inert and stayed open when Tab bypassed its options",
            };
            const tab = await probeListboxTab(page, w.triggerSelector, inspection.panelSelector, tabKey, false,
              () => captureEvidence(finding));
            if (!(await onWidgetDocument())) return;
            if (tab === "blocked") blockedListbox = finding;
          }
        }
        const panels = [...parentPanels, { triggerSelector: w.triggerSelector, adapter: w.adapter, kind: w.kind }];
        if (inspection.open) {
          await recordContrastScan(inspection, statePath, observation.panelChecks, record);

          if (nonNativeKeyboardFailed) {
            const readableTriggerSel = await page.evaluate(
              (sel) => window.__kikuProbe.getReadableSelector(sel),
              w.triggerSelector
            );
            const nonNativeFinding: RawFinding = {
              code: "KEYBOARD_NAV_BROKEN",
              severity: "error",
              target: {
                selector: readableTriggerSel,
                role: nonNativeKeyboardFailed.role,
                textPreview: w.textPreview,
                sourceHint: w.sourceHint,
                classes: [],
              },
              measured: {
                key: "Enter/Space",
                tag: nonNativeKeyboardFailed.tag,
                role: nonNativeKeyboardFailed.role,
              },
              cause: `Non-native <${nonNativeKeyboardFailed.tag} role="${nonNativeKeyboardFailed.role}"> trigger opens on mouse click but ignores Enter and Space keys`,
            };
            record(
              nonNativeFinding,
              vp.label,
              [...statePath, "Enter/Space"]
            );
            await captureEvidence(nonNativeFinding);
          }

          // Alternate-theme (e.g. dark mode) contrast scan inside opened panel (catches white-on-white dark modals/popovers)
          if (canScanAltTheme && performance.now() - probeStart < budgetMs) {
            await runInAlternateTheme(async (theme) => {
              const altPanelScan = await page.evaluate(
                ({ sel, adapter, kind, isMobile, contrastOpts }) =>
                  window.__kikuProbe.scanPanelContrast(sel, adapter, kind, isMobile, contrastOpts),
                panelOptions
              );
              await recordContrastScan(altPanelScan, [...statePath, `theme:${theme}`], observation.panelChecks, record);
            });
          }

          // Multi-step state-graph exploration: discover & probe widgets newly revealed inside opened
          // tabpanels, accordions, or disclosures (up to depth 3) BEFORE ArrowRight switches away from this tab.
          if (
            (w.kind === "tabs" || w.kind === "accordion" || w.kind === "disclosure" || inspection.inFlowDisclosure) &&
            depth < 3 &&
            inspection.panelSelector &&
            remaining() > 350
          ) {
            const revealed = (await page.evaluate((ps) => {
              return window.__kikuProbe.discoverWidgets(ps).filter((nw) => {
                const node = window.__kikuProbe.queryComposed(nw.triggerSelector);
                return Boolean(node && !window.__kikuInitialTriggers?.has(node));
              });
            }, inspection.panelSelector)) as DiscoveredWidgetDto[];
            const unseenRevealed = revealed.filter(
              (nw) => !visitedNestedWidgetIds.has(nw.id) && !currentAncestors.has(nw.triggerSelector)
            );
            if (unseenRevealed.length > 0 && (await beforeAction("nested"))) {
              for (const child of unseenRevealed.slice(0, 3)) {
                if (remaining() <= 250) break;
                await probeWidget(child, statePath, depth + 1, observation, undefined, currentAncestors, panels);
                if (!(await onWidgetDocument())) return;
                visitedNestedWidgetIds.add(child.id);
              }
              if (w.kind === "tabs") {
                // Probing revealed widgets inside the tabpanel moves focus into the panel;
                // restore focus to the tab trigger before testing keyboard navigation.
                await page.evaluate((sel) => {
                  const el = window.__kikuProbe.queryComposed(sel);
                  if (el instanceof HTMLElement) el.focus({ preventScroll: true });
                }, w.triggerSelector);
              }
            }
          }
        }

        // Tabs keyboard navigation probe
        if (checkTabArrow) {
          const selector = w.triggerSelector;
          const baseline = restored && performance.now() < readyDeadline ? initial.loading : undefined;
          const before = await page.evaluate(({ selector, baseline }) => {
            // A mouse click on WebKit need not focus a button.
            const tab = window.__kikuProbe.queryComposed(selector);
            if (tab instanceof HTMLElement) tab.focus({ preventScroll: true });
            return {
              tabs: window.__kikuProbe.getTabSelectionState(selector),
              load: window.__kikuProbe.readLoadState(),
              document: window.__kikuDocumentId ?? 0,
              loading: baseline && window.__kikuProbe.hasNewLoad(baseline),
            };
          }, { selector, baseline });
          let tabs = before.tabs;
          const press = () => probeInactiveTabPanel(page, selector, () => pressTabArrow(page, selector, tabs, true), remaining);
          let { responded, panel } = await press();
          if (responded === false && before.loading && baseline) {
            // Retry this key on the same tab. Traffic already present at initial discovery
            // must not delay a real keyboard finding until after the widget budget expires.
            const maxMs = Math.max(0, readyDeadline - performance.now());
            const ready = await page.evaluate(async ({ selector, baseline, maxMs }) => {
              await window.__kikuProbe.waitForNewLoad(baseline, maxMs);
              return window.__kikuProbe.getTabSelectionState(selector);
            }, { selector, baseline, maxMs });
            if (ready.tabCount < 2) { partialReasons.add("widget-unavailable"); return; }
            tabs = ready;
            ({ responded, panel } = await press());
          }
          const action = "overlay:" + createHash("sha256").update(JSON.stringify([
            activeBrowser, vp.label, "tab-navigation", selector, w.elementId, w.controls, tabs.key, tabs.members,
          ])).digest("hex").slice(0, 32);
          if (responded === undefined) {
            // An unfinished keypress cannot seed a clean baseline on the first
            // visit. Preserve the existing reason for a previously failed key.
            partialReasons.add(requiredChecks?.includes(action) ? "overlay-recheck-incomplete" : "tab-navigation-incomplete");
          } else {
            describe(action, tabs.key + " tab navigation", reviewTarget);
            observation.panelChecks.set(action, false);
          }
          if (panel?.status === "incomplete") partialReasons.add(panel.budgetExhausted ? "budget-exhausted" : "tab-panel-incomplete");
          if (panel?.status === "tested") {
            if (!(await onWidgetDocument())) return;
            activation("tab-panel", panel, "tab", tabs.key, "inactivePanelExposed",
              "The previously selected tab still exposes its inactive tabpanel to assistive technology", [...statePath, tabs.key]);
          }
          if (responded === false) {
            const check = before.load.gets.length || before.load.busy || hasPendingTimer(before.load) ? {
              id: observation.id, generation,
              node: await page.evaluateHandle(sel => window.__kikuProbe.queryComposed(sel), selector),
              document: before.document,
              load: before.load,
            } : undefined;
            const finding: RawFinding = {
              code: "KEYBOARD_NAV_BROKEN",
              severity: "error",
              target: {
                selector: w.triggerSelector,
                role: "tab",
                textPreview: w.textPreview,
                sourceHint: w.sourceHint,
                classes: [],
              },
              measured: { key: tabs.key, tabCount: tabs.tabCount },
              cause: tabs.key + " on tablist did not move focus between tabs or change the selected tab",
            };
            tabFailures.set(finding, action);
            record(finding, vp.label, [...statePath, tabs.key], check);
          }
        }

        if (inspection.open) {
          // Keep resolving by the original trigger kind after unmount. The dialog
          // fallback could otherwise mistake another open dialog for this one.
          const panelRole = inspection.inFlowDisclosure ? "disclosure" : inspection.controlledModal ? "dialog" : w.kind;
          // Keep the existing dialog keys compatible with saved snapshots.
          const panelCheckKey = (action: keyof typeof panelActionLabels, role = panelRole, item?: string) =>
            (role === "dialog" ? "" : "overlay:") + createHash("sha256").update(JSON.stringify([
              activeBrowser, vp.label, inspection.panelTrigger, inspection.panelSelector, action,
              ...(role === "dialog" ? [] : [role]),
              ...(action === "parent" ? [parentOverlay?.panelSelector] : []),
              ...(item ? [item] : []),
            ])).digest("hex").slice(0, 32);
          const notePanelCheck = (
            action: keyof typeof panelActionLabels,
            failed: boolean,
            role = panelRole,
            item?: string,
          ) => {
            const key = panelCheckKey(action, role, item);
            if (options.trackActions && role === panelRole) {
              describe(key, panelActionLabels[action], inspection.panelTrigger ?? w.triggerSelector,
                JSON.stringify([inspection.panelSelector, parentOverlay?.panelSelector, role, ...(item ? [item] : [])]));
            }
            observation.panelChecks.set(key, failed || observation.panelChecks.get(key) === true);
          };
          if (blockedListbox) {
            notePanelCheck("listbox-tab", true);
            record(blockedListbox, vp.label, [...statePath, "Tab"]);
            return;
          }
          // An inert listbox cannot receive Arrow or Escape. Without a
          // conclusive Tab observation it cannot retire an earlier failure.
          if (inspection.inertListbox) {
            partialReasons.add(requiredChecks?.includes(panelCheckKey("listbox-tab"))
              ? "overlay-recheck-incomplete"
              : remaining() <= 850 ? "budget-exhausted" : "widget-unavailable");
            return;
          }
          // A verified in-flow panel retires its previous popover obligations.
          if (inspection.inFlowDisclosure && w.kind === "popover") {
            notePanelCheck("escape", false, "popover");
            notePanelCheck("return", false, "popover");
            if (parentOverlay) notePanelCheck("parent", false, "popover");
          }
          if (isPrimary && depth === 1 && panelRole === "popover" && inspection.guardedPopover &&
              inspection.panelSelector && inspection.focusableCount && remaining() > 450 && await beforeAction("tab-entry")) {
            const tab = await probePopoverTab(page, w.triggerSelector, inspection.panelSelector, tabKey);
            if (!(await onWidgetDocument())) return;
            if (tab?.outcome) notePanelCheck("tab-entry", tab.outcome === "lost");
            if (tab?.outcome === "lost") {
              const finding: RawFinding = {
                code: "KEYBOARD_NAV_BROKEN", severity: "error",
                target: {
                  selector: inspection.panelSelector, role: panelRole,
                  textPreview: w.textPreview, sourceHint: w.sourceHint, classes: [],
                },
                measured: { key: "Tab", role: "popover", focusLost: 1 },
                cause: "Tab reached the popover focus guard, then the panel closed and focus fell back to the page",
              };
              record(finding, vp.label, [...statePath, "Tab"]);
              await captureEvidence(finding);
            }
            if (tab?.closed) return;
          }
          // Menu / combobox ArrowDown keyboard probe
          if ((w.kind === "menu" || w.kind === "combobox") && isPrimary) {
            if (w.kind === "combobox") {
              await page
                .evaluate(
                  ({ sel, ps }) => {
                    if (window.__kikuProbe.isFocusOnTrigger(sel)) return;
                    if (ps && window.__kikuProbe.isFocusInside(ps)) return;
                    const el = window.__kikuProbe.queryComposed(sel);
                    if (el instanceof HTMLElement) el.focus({ preventScroll: true });
                  },
                  { sel: w.triggerSelector, ps: inspection.panelSelector }
                )
                .catch(() => {});
            }
            const beforeHighlight = (await page.evaluate(
              ({ sel, adapter, kind }) =>
                window.__kikuProbe.getMenuHighlightState(sel, adapter, kind),
              { sel: w.triggerSelector, adapter: w.adapter, kind: w.kind }
            )) as { panelFound: boolean; itemCount: number; sig: string };
            if (beforeHighlight.panelFound && beforeHighlight.itemCount >= 2) {
              await page.keyboard.press("ArrowDown");
              await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
              let afterHighlight = (await page.evaluate(
                ({ sel, adapter, kind }) =>
                  window.__kikuProbe.getMenuHighlightState(sel, adapter, kind),
                { sel: w.triggerSelector, adapter: w.adapter, kind: w.kind }
              )) as { panelFound: boolean; itemCount: number; sig: string };
              // A valid non-wrapping combobox/menu opened on its last item will not advance on ArrowDown;
              // verify ArrowUp before reporting keyboard navigation as broken (0% FP).
              if (beforeHighlight.sig === afterHighlight.sig && activeBrowser === "webkit" && remaining() > 50) {
                await page.evaluate(
                  () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
                );
                if (!(await onWidgetDocument())) return;
                afterHighlight = (await page.evaluate(
                  ({ sel, adapter, kind }) =>
                    window.__kikuProbe.getMenuHighlightState(sel, adapter, kind),
                  { sel: w.triggerSelector, adapter: w.adapter, kind: w.kind }
                )) as { panelFound: boolean; itemCount: number; sig: string };
              }
              const triedUp = beforeHighlight.sig === afterHighlight.sig;
              if (triedUp) {
                await page.keyboard.press("ArrowUp");
                await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
                afterHighlight = (await page.evaluate(
                  ({ sel, adapter, kind }) =>
                    window.__kikuProbe.getMenuHighlightState(sel, adapter, kind),
                  { sel: w.triggerSelector, adapter: w.adapter, kind: w.kind }
                )) as { panelFound: boolean; itemCount: number; sig: string };
              }
              if (beforeHighlight.sig === afterHighlight.sig && activeBrowser === "webkit" && remaining() > 50) {
                await page.evaluate(
                  () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
                );
                if (!(await onWidgetDocument())) return;
                afterHighlight = (await page.evaluate(
                  ({ sel, adapter, kind }) =>
                    window.__kikuProbe.getMenuHighlightState(sel, adapter, kind),
                  { sel: w.triggerSelector, adapter: w.adapter, kind: w.kind }
                )) as { panelFound: boolean; itemCount: number; sig: string };
              }
              notePanelCheck("arrows", beforeHighlight.sig === afterHighlight.sig);
              if (beforeHighlight.sig === afterHighlight.sig) {
                const arrowFinding: RawFinding = {
                  code: "KEYBOARD_NAV_BROKEN",
                  severity: "error",
                  target: {
                    selector: inspection.panelSelector ?? w.triggerSelector,
                    role: w.kind === "combobox" ? "combobox" : "menu",
                    textPreview: w.textPreview,
                    sourceHint: w.sourceHint,
                    classes: [],
                  },
                  measured: {
                    key: "ArrowDown",
                    itemCount: beforeHighlight.itemCount,
                    ...(w.kind === "combobox" ? { role: "combobox" } : {}),
                  },
                  cause:
                    w.kind === "combobox"
                      ? "ArrowDown and ArrowUp on open combobox did not move option selection or aria-activedescendant"
                      : "ArrowDown on open menu did not move highlight or focus",
                };
                record(
                  arrowFinding,
                  vp.label,
                  [...statePath, "ArrowDown"]
                );
                await captureEvidence(arrowFinding);
              } else if (depth === 1 && inspection.virtualMenu && inspection.panelSelector && remaining() > 550) {
                const scroll = await probeMenuScroll(page, inspection.panelSelector, remaining);
                if (!(await onWidgetDocument())) return;
                if (scroll) notePanelCheck("menu-scroll", scroll.outcome === "stolen");
                if (scroll?.outcome === "stolen") {
                  const finding: RawFinding = {
                    code: "KEYBOARD_NAV_BROKEN", severity: "error",
                    target: {
                      selector: inspection.panelSelector, role: "menu",
                      textPreview: w.textPreview, sourceHint: w.sourceHint, classes: [],
                    },
                    measured: { key: "ArrowDown", role: "menu", pointerOverride: 1, steps: scroll.step },
                    cause: "Scrolling the menu moved the keyboard highlight back to the item under the stationary pointer",
                  };
                  record(finding, vp.label, [...statePath, "ArrowDown", ...(triedUp ? ["ArrowUp"] : []),
                    "hover", ...Array(scroll.step).fill("ArrowDown")]);
                  await captureEvidence(finding);
                }
                if (!scroll && remaining() > 1850) {
                  const search = await probeMenuTypeahead(page, w.triggerSelector, inspection.panelSelector, remaining);
                  if (!(await onWidgetDocument())) return;
                  if (search) notePanelCheck("menu-typeahead", search.broken, panelRole, search.item);
                  if (search?.broken) {
                    const finding: RawFinding = {
                      code: "KEYBOARD_NAV_BROKEN", severity: "error",
                      target: {
                        selector: inspection.panelSelector, role: "menu",
                        textPreview: w.textPreview, sourceHint: w.sourceHint, classes: [],
                      },
                      measured: { key: "typeahead", role: "menu", hiddenPrefix: 1 },
                      cause: "Menu search matched an aria-hidden prefix but missed the first letter of the visible name",
                    };
                    record(finding, vp.label, [...statePath, "ArrowDown", ...(triedUp ? ["ArrowUp"] : []), "typeahead"]);
                    await captureEvidence(finding);
                  }
                }
              }
            }
          }

          if (panelRole === "dialog" && inspection.panelSelector) {
            if (!inspection.focusInsidePanel && activeBrowser === "webkit" && remaining() > 50) {
              await page.evaluate(
                () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
              );
              if (!(await onWidgetDocument())) return;
              inspection.focusInsidePanel = await page.evaluate(
                (ps) => window.__kikuProbe.isFocusInside(ps),
                inspection.panelSelector
              );
            }
            notePanelCheck("entry", !inspection.focusInsidePanel);
            if (!inspection.focusInsidePanel) {
              record(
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

            const expectsTrap = inferredDialog ? inspection.actualModal : w.isModal || inspection.controlledModal;
            if (phone && inspection.actualModal && inspection.focusInsidePanel) {
              const touch = remaining() <= 0
                ? { status: "budget-exhausted" as const }
                : await probeDialogTouch(page, inspection.panelSelector, remaining);
              if (!(await onWidgetDocument())) return;
              if (touch?.status === "budget-exhausted") partialReasons.add("budget-exhausted");
              if (touch?.status === "skipped") sample.totalSkippedTouchModals++;
              if (touch?.status === "tested") notePanelCheck("touch-scroll", touch.blocked, panelRole, touch.box);
              if (touch?.status === "tested" && touch.blocked) {
                const finding: RawFinding = {
                  code: "MODAL_SCROLL_BLOCKED", severity: "error",
                  target: {
                    selector: inspection.panelSelector, role: "dialog",
                    textPreview: w.textPreview, sourceHint: w.sourceHint, classes: [],
                  },
                  measured: { axis: touch.axis, cancelledTouch: 1, wheelScrolled: 1, deviceProfile: "chromium-iphone" },
                  cause: "The dialog cancelled a touch drag and stayed still while a wheel scrolled the same container",
                };
                record(finding, vp.label, [...statePath, "touchmove", "wheel"]);
                await captureEvidence(finding);
              }
            }
            if (expectsTrap && !inspection.nonModalPopover) {
              const tabs = Math.min(inspection.focusableCount + 2, 6);
              const panelSelector = inspection.panelSelector;
              let escaped = false;
              let escapeDirection: "forward" | "backward" = "forward";
              let stepsTaken = 0;
              const pressTrapKey = async (key: string) => {
                stepsTaken++;
                await page.keyboard.press(key);
                let state = await page.evaluate(
                  (ps) => window.__kikuProbe.focusTrapState(ps),
                  panelSelector
                );
                if (state === "chrome") {
                  stepsTaken++;
                  await page.keyboard.press(key);
                  state = await page.evaluate(
                    (ps) => window.__kikuProbe.focusTrapState(ps),
                    panelSelector
                  );
                }
                return state;
              };
              if (inspection.focusInsidePanel && inspection.focusableCount >= 1) {
                // Probe backward Shift+Tab first while focus starts near the first control so even large
                // dialogs (> 6 focusables) verify backward wrap immediately without being masked by the forward cap.
                const backTabs = Math.min(inspection.focusableCount + 1, 3);
                for (let t = 0; t < backTabs; t++) {
                  if (await pressTrapKey(shiftTabKey) !== "inside") {
                    escaped = true;
                    escapeDirection = "backward";
                    break;
                  }
                }
                notePanelCheck("backward", escaped);
              }
              if (!escaped) {
                for (let t = 0; t < tabs; t++) {
                  const trapState = await pressTrapKey(tabKey);
                  if (inspection.focusableCount === 0 && trapState === "chrome") break;
                  if (trapState !== "inside") {
                    escaped = true;
                    escapeDirection = "forward";
                    break;
                  }
                }
                notePanelCheck("forward", escaped);
              }
              if (escaped) {
                record(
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
                    measured: { tabPresses: stepsTaken, direction: escapeDirection },
                    cause:
                      escapeDirection === "backward"
                        ? "Shift+Tab navigation escaped modal dialog focus trap"
                        : "Tab navigation escaped modal dialog focus trap",
                  },
                  vp.label,
                  [...statePath, escapeDirection === "backward" ? "Shift+Tab" : "Tab"]
                );
              }
            } else if (!inspection.nonModalPopover) {
              notePanelCheck("backward", false);
              notePanelCheck("forward", false);
            }

            // Nested depth 2..3: popover/menu/dialog inside open dialog
            let parentClosedByChild = false;
            if ((depth < 2 || (depth < 3 && remaining() > 250)) && inspection.panelSelector) {
              const nested = (await page.evaluate(
                (ps) => window.__kikuProbe.discoverWidgets(ps),
                inspection.panelSelector
              )) as DiscoveredWidgetDto[];
              const overlayNested = nested.filter(
                (nw) =>
                  (nw.kind === "popover" || nw.kind === "menu" || nw.kind === "dialog") &&
                  !currentAncestors.has(nw.triggerSelector) &&
                  !visitedNestedWidgetIds.has(nw.id)
              );
              if (overlayNested.length && !(await beforeAction("nested"))) return;
              for (const child of overlayNested.slice(0, 3)) {
                const childRes = await probeWidget(child, statePath, depth + 1, observation, {
                  triggerSelector: w.triggerSelector,
                  panelSelector: inspection.panelSelector,
                  role: panelRole,
                  adapter: w.adapter,
                  kind: w.kind,
                }, currentAncestors, panels);
                if (!(await onWidgetDocument())) return;
                visitedNestedWidgetIds.add(child.id);
                if (childRes?.parentClosed) {
                  parentClosedByChild = true;
                  break;
                }
              }
            }
            if (parentClosedByChild) return;
          }

          if (panelRole === "dialog" && inferredDialog && inspection.nonModalNativeDialog) {
            notePanelCheck("escape", false);
            notePanelCheck("return", false);
            if (parentOverlay) notePanelCheck("parent", false);
            const close = await page.evaluate(({ panel, trigger }) =>
              window.__kikuProbe.getFallbackCloseSelector(panel, trigger),
              { panel: inspection.panelSelector, trigger: w.triggerSelector });
            if (close && close !== w.triggerSelector) {
              await page.locator(close).first().click({ timeout: 300 }).catch(() => {});
            }
            if (inspection.panelSelector && await onWidgetDocument()) {
              await page.evaluate(sel => {
                const dialog = window.__kikuProbe.queryComposed(sel);
                if (dialog instanceof HTMLDialogElement && dialog.open) dialog.close();
              }, inspection.panelSelector);
            }
          } else if (
            panelRole === "dialog" ||
            panelRole === "popover" ||
            panelRole === "menu" ||
            (panelRole === "combobox" && !wasInitiallyOpen)
          ) {
            if (depth === 1 && !(await beforeAction("escape"))) return;
            const escapeTarget = { sel: w.triggerSelector, adapter: w.adapter, kind: w.kind };
            const escapeMeta = await page.evaluate(({ sel, adapter, kind, panel, extraFrames, graceMs }) =>
              window.__kikuProbe.rememberEscapePanel(sel, adapter, kind, panel, 1, extraFrames, graceMs),
              { ...escapeTarget, panel: inspection.panelSelector, extraFrames: activeBrowser === "chromium" ? 0 : 2, graceMs: escapeFrameGrace() });
            await prepareEscape(escapeMeta?.prewarmDpr);
            await page.keyboard.press("Escape");
            const firstEscapeState = await readEscapeObservation();
            if (!(await onWidgetDocument())) return;

            const readEscapeState = () => page.evaluate(({ sel, adapter, kind }) => ({
              stillOpen: window.__kikuProbe.isStillOpen(sel, adapter, kind),
              focusRestored: window.__kikuProbe.isFocusOnTrigger(sel),
            }), escapeTarget);
            const cleanupEscape = async () => {
              if (depth === 1 && !(await beforeAction("cleanup"))) return;
              // The early evidence stays valid, but the app may have since closed.
              // Re-reading live state avoids clicking the trigger to reopen that overlay.
              const closeBtnSel = await page.evaluate(({ ps, sel, adapter, kind }) => {
                const probe = window.__kikuProbe;
                return probe.isStillOpen(sel, adapter, kind) ? probe.getFallbackCloseSelector(ps, sel) : null;
              }, { ps: inspection.panelSelector, ...escapeTarget });
              if (closeBtnSel) await page.locator(closeBtnSel).first().click({ timeout: 300 }).catch(() => {});
              if ((await onWidgetDocument()) && (await readEscapeState()).stillOpen) await page.mouse.click(2, 2).catch(() => {});
            };
            if (!firstEscapeState || "reason" in firstEscapeState) {
              partialReasons.add(firstEscapeState?.reason ?? "escape-observation-timeout");
              await cleanupEscape();
              return;
            }
            let { stillOpen } = firstEscapeState;
            if ((stillOpen || !firstEscapeState.focusRestored) && remaining() > 80) {
              const { sameDocument, settled } = await settleEscape(true);
              if (!sameDocument) return;
              if (settled) {
                const finding = newExitFinding(settled.finding, inspection.findings);
                if (finding) record(finding, vp.label, [...statePath, "Escape"]);
                if (settled.capReason && stillOpen) {
                  partialReasons.add(settled.capReason);
                  await cleanupEscape();
                  return;
                }
                stillOpen = typeof settled.stillOpen === "boolean" ? settled.stillOpen : (await readEscapeState()).stillOpen;
              }
            }

            notePanelCheck("escape", stillOpen);
            if (stillOpen) {
              const escFinding: RawFinding = {
                code: "ESCAPE_NOT_CLOSED",
                severity: "error",
                target: {
                  selector: inspection.panelSelector ?? w.triggerSelector,
                  role: panelRole,
                  textPreview: w.textPreview,
                  sourceHint: w.sourceHint,
                  classes: [],
                },
                measured: { stillOpenAfterEscape: 1 },
                cause: "Pressing Escape did not close opened overlay",
              };
              record(
                escFinding,
                vp.label,
                [...statePath, "Escape"]
              );
              await captureEvidence(escFinding);

              await cleanupEscape();
            } else {
              if (parentOverlay) {
                const parentStillOpen = await page.evaluate(
                  ({ sel, adapter, kind }) => window.__kikuProbe.isStillOpen(sel, adapter, kind),
                  {
                    sel: parentOverlay.triggerSelector,
                    adapter: parentOverlay.adapter,
                    kind: parentOverlay.kind,
                  }
                );
                notePanelCheck("parent", !parentStillOpen);
                if (!parentStillOpen) {
                  const childReadableSel = await page.evaluate(
                    (sel) => window.__kikuProbe.getReadableSelector(sel),
                    w.triggerSelector
                  );
                  record(
                    {
                      code: "NESTED_ESCAPE_CLOSED_PARENT",
                      severity: "error",
                      target: {
                        selector: parentOverlay.panelSelector,
                        role: parentOverlay.role,
                        textPreview: w.textPreview,
                        sourceHint: w.sourceHint,
                        classes: [],
                      },
                      measured: {
                        parentSelector: parentOverlay.panelSelector,
                        childTriggerSelector: childReadableSel,
                        childKind: panelRole,
                      },
                      cause: `Pressing Escape inside nested ${panelRole} prematurely closed parent ${parentOverlay.role} (${parentOverlay.panelSelector})`,
                    },
                    vp.label,
                    [...statePath, "Escape"]
                  );
                  return { parentClosed: true };
                }
              }
              const observationWindowMs = 500;
              const focus = await page.evaluate(({ windowMs, availableMs }) =>
                window.__kikuProbe.observeEscapeFocus(windowMs, availableMs), {
                windowMs: observationWindowMs, availableMs: Math.max(0, Math.floor(remaining() - 10)),
              });
              if (!(await onWidgetDocument())) return;
              const missedReturn = focus.status === "not-restored" && (w.adapter !== "declarative-modal" ||
                await page.evaluate(sel => {
                  const el = window.__kikuProbe.queryComposed(sel);
                  if (!(el instanceof HTMLElement)) return false;
                  const previous = document.activeElement;
                  el.focus({ preventScroll: true });
                  const focusable = window.__kikuProbe.isFocusOnTrigger(sel);
                  if (focusable && previous instanceof HTMLElement && previous !== el) previous.focus({ preventScroll: true });
                  return focusable;
                }, w.triggerSelector));
              if (focus.status === "timeout") partialReasons.add("focus-return-timeout");
              else notePanelCheck("return", missedReturn);
              if (focus.status === "restored" && (!options.targetSelector || depth === 1)) {
                sample.maxFocusReturnMs = Math.max(sample.maxFocusReturnMs, focus.elapsedMs);
              }
              if (
                isPrimary && depth === 1 && inspection.virtualMenu && inspection.panelSelector &&
                focus.status === "restored" && remaining() > 450 && await beforeAction("cleanup")
              ) {
                const tab = await probeMenuTab(page, w.triggerSelector, inspection.panelSelector, tabKey);
                if (!(await onWidgetDocument())) return;
                if (tab) notePanelCheck("tab-exit", tab === "blocked");
                if (tab === "blocked") {
                  const finding: RawFinding = {
                    code: "KEYBOARD_NAV_BROKEN",
                    severity: "error",
                    target: {
                      selector: inspection.panelSelector,
                      role: "menu",
                      textPreview: w.textPreview,
                      sourceHint: w.sourceHint,
                      classes: [],
                    },
                    measured: { key: "Tab", defaultPrevented: 1, observationWindowMs: 200 },
                    cause: "The open menu cancelled Tab and kept keyboard focus on the same item",
                  };
                  record(finding, vp.label, [...statePath, "Escape", "ArrowDown", "Tab"]);
                  await captureEvidence(finding);
                }
                if (tab !== "exited" && await page.evaluate(ps => window.__kikuProbe.isFocusInside(ps), inspection.panelSelector)) {
                  await page.keyboard.press("Escape");
                }
              }
              if (phone && isPrimary && depth === 1 && before?.closedListbox &&
                  inspection.panelRole === "listbox" && inspection.panelSelector && focus.status === "restored" &&
                  await beforeAction("cleanup")) {
                const result = await probeListboxTouch(page, w.triggerSelector, inspection.panelSelector, remaining);
                if (!(await onWidgetDocument())) return;
                if (result.status === "budget-exhausted") partialReasons.add("budget-exhausted");
                if (result.status === "cleanup-incomplete") {
                  partialReasons.add("listbox-touch-cleanup-incomplete");
                  return;
                }
                if (result.status === "tested") activation("listbox-touch", result, "listbox", "touch", "touchClosed",
                  "A trusted tap left the listbox closed although clicking the same button opened it",
                  [...statePath, "Escape", "touch"]);
              }
              if (
                isPrimary && depth === 1 && (w.kind === "menu" || w.kind === "combobox") &&
                inspection.panelRole === "listbox" && inspection.panelSelector &&
                focus.status === "restored" && remaining() > 550 && await beforeAction("cleanup")
              ) {
                const reopen = await probeListboxKeyboardOpen(page, w.triggerSelector, inspection.panelSelector, remaining);
                if (!(await onWidgetDocument())) return;
                if (reopen.status !== "inconclusive") notePanelCheck("listbox-reopen", reopen.status === "broken");
                if (reopen.status === "clean" && inspection.buttonListbox && inspection.focusInsidePanel &&
                    remaining() > 800) {
                  const tab = await probeListboxTab(page, w.triggerSelector, inspection.panelSelector, tabKey, true);
                  if (!(await onWidgetDocument())) return;
                  if (tab === "exited") notePanelCheck("listbox-tab", false);
                }
                if (reopen.status === "broken") {
                  const finding: RawFinding = {
                    code: "KEYBOARD_NAV_BROKEN",
                    severity: "error",
                    target: {
                      selector: reopen.panelSelector,
                      role: "listbox",
                      textPreview: w.textPreview,
                      sourceHint: w.sourceHint,
                      classes: [],
                    },
                    measured: {
                      key: reopen.key,
                      witnessKey: reopen.witnessKey,
                      optionCount: reopen.optionCount,
                      settleMs: reopen.settleMs,
                      role: "listbox",
                    },
                    cause: `${reopen.key} opened the listbox without an active option; ${reopen.witnessKey} activated an option only after the listbox was already open`,
                  };
                  record(finding, vp.label, [...statePath, "Escape", reopen.key, reopen.witnessKey]);
                  await captureEvidence(finding);
                }
              } else if (
                (w.kind === "menu" || w.kind === "combobox") &&
                inspection.buttonListbox && inspection.focusInsidePanel && inspection.panelSelector &&
                focus.status === "restored" &&
                (options.trackActions || requiredChecks?.includes(panelCheckKey("listbox-tab"))) &&
                remaining() > 800 && (depth > 1 || await beforeAction("cleanup"))
              ) {
                const tab = await probeListboxTab(page, w.triggerSelector, inspection.panelSelector, tabKey, true);
                if (!(await onWidgetDocument())) return;
                if (tab === "exited") notePanelCheck("listbox-tab", false);
              }
              if (isPrimary && depth === 1 && w.kind === "menu" && inspection.panelRole === "menu" &&
                  inspection.panelSelector && focus.status === "restored" && remaining() > 1250) {
                const siblings = widgets.filter(other => other.kind === "menu" && other.id !== w.id);
                if (siblings.length && await beforeAction("cleanup")) {
                  const pair = await probeMenuSibling(page, w.triggerSelector, inspection.panelSelector,
                    siblings.map(other => other.triggerSelector));
                  if (!(await onWidgetDocument())) return;
                  if (pair) notePanelCheck("menu-sibling", pair.broken, panelRole, pair.item);
                  if (pair?.broken) {
                    record({
                      code: "INVALID_ARIA_STATE",
                      severity: "error",
                      target: { selector: w.triggerSelector, role: "button", textPreview: w.textPreview,
                        sourceHint: w.sourceHint, classes: [] },
                      measured: { siblingMenusOpen: 2, key: "click" },
                      cause: "Clicking another menu button left both sibling menus visible and both triggers expanded",
                    }, vp.label, [...statePath, "Escape", stepLabel, "click(" + pair.target + ")"]);
                  }
                }
              }
              if (missedReturn) {
                record(
                  {
                    code: "FOCUS_NOT_RESTORED",
                    severity: "error",
                    target: {
                      selector: w.triggerSelector,
                      role: panelRole,
                      textPreview: w.textPreview,
                      sourceHint: w.sourceHint,
                      classes: [],
                    },
                    measured: { focusRestored: 0, observationWindowMs },
                    cause: `Focus was still away from the opening trigger ${observationWindowMs} ms after Escape`,
                  },
                  vp.label,
                  [...statePath, "Escape"]
                );
              }
            }
          }
          if (speculative) return { openedDialog: true };
        }
      };

      // A prior click can navigate while the next widget is being examined. Finish the
      // unvisited widgets first, then retry an interrupted widget once on a fresh page.
      let earlierClick = false;
      const retry = new Map<DiscoveredWidgetDto, PanelAction | undefined>();
      let retryProbeMs = 0;
      const replayReserve = () => retryProbeMs + retry.size * restoreCostMs;
      const startupDeadline = () => probeStart + budgetMs - replayReserve();

      async function confirmTabs(stopForNewWidgets = false) {
        try {
          // Keep every observed failure unless a real keypress succeeds on its original node.
          // A long-poll cannot spend any of the time reserved for the regular widget pass.
          while (lateTabs.size && performance.now() < startupDeadline() && await onWidgetDocument()) {
            const now = await page.evaluate(() => ({ document: window.__kikuDocumentId ?? 0, load: window.__kikuProbe.readLoadState() }));
            for (const [check, args] of lateTabs) {
              if (check.document !== now.document) {
                addFinding(...args);
                lateTabs.delete(check);
                continue;
              }
              if (check.load.completed === now.load.completed && !(check.load.busy && !now.load.busy)) continue;
              const selector = args[0].target.selector;
              const selected = await page.evaluate(({ node, selector }) => {
                if (!(node instanceof HTMLElement) || node !== window.__kikuProbe.queryComposed(selector)) return null;
                node.focus({ preventScroll: true });
                if (!window.__kikuProbe.isDeepActive(selector)) return null;
                return window.__kikuProbe.getTabSelectionState(selector);
              }, { node: check.node, selector });
              if (selected !== null) {
                if (await pressTabArrow(page, selector, selected)) {
                  if (generation !== check.generation) {
                    needCleanConfirmation.push([check.id, args]);
                    if (needCleanConfirmation.length === 1 && observerPage) await reserveInputTime(observerPage);
                  }
                  lateTabs.delete(check);
                  continue;
                }
              }
              check.load = now.load;
              if (selected === null || (!now.load.busy && !now.load.gets.length && !hasPendingTimer(now.load))) {
                addFinding(...args);
                lateTabs.delete(check);
              }
            }
            if (stopForNewWidgets && observedLate?.length) break;
            if (lateTabs.size) await page.waitForTimeout(Math.min(40, Math.max(0, startupDeadline() - performance.now())));
          }
        } catch (error) {
          if (await onWidgetDocument()) throw error;
        }
      }
      const deferredGroups = new Set<DiscoveredWidgetDto>();
      let resetAfterCandidate = false;
      let snapshotDocumentId: number | undefined;
      const estimateReload = () => Math.max(restoreCostMs, documentLoadMs, 100);
      const snapshotCandidateTargets = async () => {
        const current = restored;
        const selectors = speculativeWidgets.map(w => current
          ? findRestoredWidget(w, current.widgets)?.target?.triggerSelector ?? ""
          : w.triggerSelector);
        await page.evaluate(selectors => {
          window.__kikuTargetsImpaired = window.__kikuProbe.snapshotProbeTargets(selectors);
        }, selectors);
        snapshotDocumentId = widgetDocumentId;
      };
      const readStorage = () => page.evaluate(expected => {
        if (location.origin !== expected) return null;
        try {
          return { origin: location.origin, local: Object.entries(localStorage), session: Object.entries(sessionStorage) };
        } catch {
          return null;
        }
      }, origin).catch(() => null);
      let savedStorage: Awaited<ReturnType<typeof readStorage>> = null;
      const closedTarget = (error: unknown) => page.isClosed() ||
        (error instanceof Error && /Target page, context or browser has been closed|page has been closed/i.test(error.message));
      const markSpeculativeDocument = () =>
        page.evaluate(() => { window.__kikuSpeculativePhase = true; }).catch(() => {});
      const runPass = async (pass: Pass, work: Iterable<DiscoveredWidgetDto>) => {
        const replay = pass === "replay";
        for (const widget of work) {
          const speculative = !isDeclaredWidget(widget);
          if (speculative && (page.isClosed() || speculativeRemaining() <= 150)) break;
          if (remaining() <= 0) {
            partialReasons.add("budget-exhausted");
            break;
          }
          if (replay || resetAfterCandidate || !(await onWidgetDocument())) {
            if (speculative && speculativeRemaining() <= estimateReload() + 150) break;
            if (!(await restoreWidgetDocument(replay || resetAfterCandidate))) {
              if (!speculative) await visit.settle(true);
              break;
            }
            if (speculative) {
              await markSpeculativeDocument();
              savedStorage ??= await readStorage();
            }
            earlierClick = false;
            resetAfterCandidate = false;
          }
          const probeStarted = performance.now();
          const queueReplay = (action?: PanelAction) => {
            if (!retry.has(widget)) retryProbeMs += Math.max(inputReserveMs, performance.now() - probeStarted);
            retry.set(widget, action);
          };
          const pending: WidgetFinding[] = [];
          const panelChecks = new Map<string, boolean>();
          const publish = () => {
            for (const [key, failed] of panelChecks) {
              sample.checks.set(key, failed || sample.checks.get(key) === true);
            }
            panelChecks.clear();
            for (const [finding, viewport, path, check] of pending) {
              if (check) lateTabs.set(check, [finding, viewport, path]);
              else addFinding(finding, viewport, path);
            }
            pending.length = 0;
          };
          let action: PanelAction | undefined;
          let candidateTrigger: string | undefined;
          let openedDialog = false;
          try {
            const match = await resolveWidget(widget, pass);
            if (speculative && (!match?.complete || !match.target)) continue;
            if (pass === "initial" && match && !match.complete) {
              // Waiting on each returning page would spend the budget of unrelated, ready widgets.
              deferredGroups.add(widget);
              continue;
            }
            if (!match?.target) {
              if (pass === "initial") queueReplay();
              else partialReasons.add("widget-unavailable");
              continue;
            }
            if (!match.complete) partialReasons.add("widget-unavailable");
            if (speculative && widget !== speculativeWidgets.at(-1)) {
              if (snapshotDocumentId !== widgetDocumentId) await snapshotCandidateTargets();
              if (speculativeRemaining() <= 150) break;
              candidateTrigger = match.target.triggerSelector;
            }
            const result = await probeWidget(match.target, [], 1, {
              id: widget.id, panelChecks,
              record: (...args) => { pending.push(args); },
              beforeAction: async (next) => {
                action = next;
                if (replay && retry.get(widget) === next && pending.length) {
                  // Observe the panel across paints without the input that preceded
                  // navigation. A timer can still dismiss it on the fresh document.
                  await page.evaluate(() => new Promise<void>((done) =>
                    requestAnimationFrame(() => requestAnimationFrame(() => done()))
                  ));
                  if (!(await onWidgetDocument())) return false;
                  publish();
                }
                // Each retry starts from a fresh page, so it needs no fallback close.
                return !(replay && next === "cleanup");
              },
            });
            openedDialog = !!result?.openedDialog;
          } catch (error) {
            if (speculative && closedTarget(error)) break;
            if (await onWidgetDocument()) throw error;
          }
          if (speculative && page.isClosed()) break;
          if (await onWidgetDocument()) {
            if (candidateTrigger) {
              resetAfterCandidate = await page.evaluate(({ sel, openedDialog, index }) => {
                return openedDialog ? window.__kikuProbe.isStillOpen(sel, "native-unannotated", "dialog")
                  : window.__kikuTargetsImpaired!(index);
              }, { sel: candidateTrigger, openedDialog, index: speculativeWidgets.indexOf(widget) });
            }
            publish();
            earlierClick = true;
          } else if (!speculative && !replay && (earlierClick || (action && pending.length))) {
            queueReplay(action);
          } else if (!speculative && pending.length > 0) {
            await visit.settle(true);
          }
        }
      };
      // Reloading after a speculative click would invalidate pending tab checks.
      const speculativeWidgets: DiscoveredWidgetDto[] = [];
      const inspectDeclaredWidgets = async (batch: DiscoveredWidgetDto[]) => {
        speculativeWidgets.push(...batch.filter(w => !isDeclaredWidget(w)));
        await runPass("initial", batch.filter(isDeclaredWidget));
        await runPass("render", deferredGroups);
        deferredGroups.clear();
      };
      let observerPage: Page | undefined;
      let observedLate: DiscoveredWidgetDto[] | undefined;
      let observation: Promise<PromiseSettledResult<void>[]> | undefined;

      async function reserveInputTime(observer: Page) {
        try {
          await observer.evaluate(ms => { window.__kikuInputReserveMs = ms; }, replayReserve() + (needCleanConfirmation.length || lateTabs.size ? inputReserveMs : 0));
        } catch (error) {
          if (!(error instanceof Error) || !/navigation|Execution context was destroyed|frame was detached/i.test(error.message)) throw error;
        }
      }

      function startCleanObservation() {
        if (observation || !declaredInitial.length) return;
        if (remaining() <= 0) {
          partialReasons.add("budget-exhausted");
          return;
        }
        observation = Promise.allSettled([observeStartup()]);
      }
      async function observeStartup() {
        try {
          const observer = await prepareObserver(widgetUrl);
          if (observer.url() !== widgetUrl) {
            await visit.settle(true);
            return;
          }
          observerPage = observer;
          if (needCleanConfirmation.length || retry.size || lateTabs.size) await reserveInputTime(observer);
          const startup = await observer.evaluate(discoverLateWidgets, {
            original: declaredInitial, target: options.targetSelector, maxMs: remaining(), inputMsPerWidget, separateVisit: true,
          });
          observedLate = startup.widgets;
          if (differentRoute(widgetUrl, observer.url())) await visit.settle(true);
          if (startup.incomplete) partialReasons.add("startup-incomplete");
        } catch (error) {
          if (error instanceof DocumentChange) throw error;
          if (!(error instanceof Error) || !/Timeout|net::|navigation|Execution context was destroyed|frame was detached/i.test(error.message)) throw error;
          if (observerPage && differentRoute(widgetUrl, observerPage.url())) await visit.settle(true);
          partialReasons.add("startup-incomplete");
        }
      }

      async function finishInterruptedTabs(pending: Array<[TabCheck, Parameters<typeof addFinding>]>) {
        const observer = observerPage;
        const gets = pending.flatMap(([check]) => check.load.gets);
        const finished = observer && gets.length && await observer.evaluate(async ({ gets, maxMs }) => {
          const deadline = performance.now() + maxMs;
          const answers = () => gets.filter(([url, count]) => {
            if ((window.__kikuPendingGets?.get(url) ?? 0) >= count) return false;
            const resource = new URL(url, document.baseURI).href;
            return performance.getEntriesByName(resource, "resource").some(
              entry => (entry as PerformanceResourceTiming).initiatorType === "fetch");
          }).map(([url]) => url);
          let completed = answers();
          while (!completed.length && performance.now() < deadline && window.__kikuPendingGets?.size) {
            await new Promise(resolve => requestAnimationFrame(resolve));
            completed = answers();
          }
          return completed;
        }, { gets, maxMs: remaining() - inputReserveMs }).catch((error: Error): string[] => {
          if (/navigation|Execution context was destroyed|frame was detached/i.test(error.message)) return [];
          throw error;
        });
        for (const [check, args] of pending) {
          const original = widgets.find(w => w.id === check.id);
          // A successful key on another visit cannot certify this visit. When it
          // had more time to initialize, the conflicting result is inconclusive.
          if (observer && original && finished && check.load.gets.some(([url]) => finished.includes(url)) &&
              (remaining() <= 0 || await respondsWithoutOtherInput(observer, widgetUrl, original, options.targetSelector))) {
            partialReasons.add("startup-incomplete");
            continue;
          }
          addFinding(...args);
        }
      }

      if (unfinished) startCleanObservation();
      try {
        await inspectDeclaredWidgets(widgets);
        if (observation && startupTimerDue && !retry.size && !(await onWidgetDocument())) {
          // Start the real return while the read-only visit watches its startup timer.
          await restoreWidgetDocument(false);
        }
        // Replaying a navigation replaces this document. Finish its startup work
        // first, reserving the observed load and interaction time for queued retries.
        if ((retry.size || lateTabs.size) && observerPage) await reserveInputTime(observerPage);
        await confirmTabs(true);
        if (observation) {
          const [result] = await observation;
          if (result?.status === "rejected") throw result.reason;
          const candidates = observedLate ?? [];
          const unvisited = new Set(candidates);
          if (candidates.length && performance.now() < startupDeadline() && (await onWidgetDocument() || await restoreWidgetDocument(false))) {
            try {
              while (unvisited.size && performance.now() < startupDeadline() && await onWidgetDocument()) {
                const current = await discover(true);
                restored = current;
                if (!widgetPath(current.url) || current.documentId !== widgetDocumentId) break;
                const ready = new Set<DiscoveredWidgetDto>();
                for (const hint of unvisited) {
                  const match = matchLateWidget(hint, current.widgets);
                  if (match) { ready.add(match); unvisited.delete(hint); }
                }
                if (ready.size) {
                  sample.totalWidgets += ready.size;
                  await inspectDeclaredWidgets([...ready]);
                } else {
                  if (!current.loading.gets.length && !hasPendingTimer(current.loading)) {
                    unvisited.clear(); // The actual document settled without these triggers.
                    break;
                  }
                  await page.waitForTimeout(Math.min(40, Math.max(0, remaining())));
                }
              }
            } catch (error) {
              if (await onWidgetDocument()) throw error;
            }
          }
          if ([...unvisited].some(isDeclaredWidget)) partialReasons.add(remaining() <= 0 ? "budget-exhausted" : "startup-incomplete");
        }
        await confirmTabs();
        if (retry.size) {
          // Replay unconditionally replaces the inspected document. Check unresolved
          // startup against the untouched visit while replay uses the primary page.
          const pending = Array.from(lateTabs);
          lateTabs.clear();
          const results = await Promise.allSettled([runPass("replay", retry.keys()), finishInterruptedTabs(pending)]);
          for (const result of results) if (result.status === "rejected") throw result.reason;
          retry.clear();
          retryProbeMs = 0;
          await confirmTabs();
        }
        for (const args of lateTabs.values()) addFinding(...args);
        // Another control may have installed keyboard handlers. Corroborate a
        // correction on the untouched document before discarding the earlier failure.
        for (const [id, args] of needCleanConfirmation) {
          const original = widgets.find(w => w.id === id);
          if (!original || !observerPage || remaining() <= 0 ||
              !await respondsWithoutOtherInput(observerPage, widgetUrl, original, options.targetSelector)) addFinding(...args);
        }
        if (!widgets.some(isDeclaredWidget)) await visit.settle();

        if (page.url() !== widgetUrl && (await onWidgetDocument())) {
          await page
            .evaluate((initialUrl) => {
              const initial = new URL(initialUrl);
              if (
                location.origin !== initial.origin ||
                location.pathname !== initial.pathname ||
                location.search !== initial.search ||
                location.href === initialUrl
              ) {
                return;
              }
              const roots: Array<Document | ShadowRoot> = [document];
              for (let i = 0; i < roots.length; i++) {
                for (const el of roots[i]!.querySelectorAll("*")) {
                  if (el.shadowRoot) roots.push(el.shadowRoot);
                }
              }
              const bareHash = location.hash === "" && location.href.endsWith("#");
              const probedFragment = roots.some((root) =>
                Array.from(root.querySelectorAll("a[data-kiku-wid][href]")).some((a) => {
                  const h = (a.getAttribute("href") || "").trim();
                  return h.startsWith("#") && (h === location.hash || (h === "#" && bareHash));
                })
              );
              if (probedFragment) {
                history.replaceState(null, "", initialUrl);
                window.scrollTo({ left: 0, top: 0, behavior: "instant" });
              }
            }, widgetUrl)
            .catch(() => {});
        }

        if (speculativeWidgets.length && await onWidgetDocument()) await snapshotCandidateTargets();

        // Phase 2c: Safe client-side form empty-submit validation oracle (runs under active write + submit-navigation blocking)
        if (
          isPrimary &&
          !options.targetSelector &&
          mode !== "component" &&
          remaining() > 350 &&
          (await onWidgetDocument())
        ) {
          const formSavedScroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
          const testableForms = await page.evaluate(
            ({ mobile, co }) => window.__kikuProbe.discoverTestableForms(mobile, co),
            { mobile: isMobile, co: contrastOpts }
          );
          if (testableForms.length > 0) {
            await page.evaluate(() => window.__kikuProbe.armFormSubmitNavigationBlock(true));
            try {
              const formClickTimeoutMs = Math.max(500, Math.min(1000, Math.floor(budgetMs * 0.1)));
              for (const form of testableForms) {
                if (remaining() <= 250 || !(await onWidgetDocument())) break;
                const clickSubmit = () => page.locator(form.submitSelector).first().click({
                  timeout: Math.max(1, Math.min(formClickTimeoutMs, remaining())),
                });
                try {
                  await clickSubmit();
                } catch (error) {
                  if (!(await onWidgetDocument())) break;
                  const timedOut = error instanceof Error && error.name === "TimeoutError";
                  if (!timedOut || remaining() <= 0) {
                    partialReasons.add("form-submit-failed");
                    continue;
                  }
                  try {
                    await clickSubmit();
                  } catch {
                    if (!(await onWidgetDocument())) break;
                    partialReasons.add("form-submit-failed");
                    continue;
                  }
                }
                if (!(await onWidgetDocument())) break;
                await page.evaluate(
                  () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
                );
                sample.totalStatesExplored++;
                const formScan = await page.evaluate(
                  ({ id, keys, mobile, co }) => window.__kikuProbe.inspectSubmittedForm(id, keys, mobile, co),
                  { id: form.id, keys: form.baselineKeys, mobile: isMobile, co: contrastOpts }
                );
                const submitPath = ["initial", `submit(${form.readableSelector})`];
                for (const f of formScan.findings as RawFinding[]) {
                  addFinding(f, vp.label, submitPath);
                  await captureEvidence(f);
                }
                sample.totalSkippedComplexBg += formScan.skippedComplexBackgroundCount;
                await evaluateComplexCandidates(formScan.complexCandidates, submitPath, addFinding);
              }
            } finally {
              await page
                .evaluate(({ x, y }) => {
                  window.__kikuProbe.clearFormProbeState();
                  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
                  if (window.scrollX !== x || window.scrollY !== y) {
                    window.scrollTo({ left: x, top: y, behavior: "instant" });
                  }
                }, formSavedScroll)
                .catch(() => {});
            }
          }
        }

        // Phase 2d: Dynamic tooltip reveal, clipping/contrast, and Escape dismissibility oracle (WCAG 2.2 SC 1.4.13)
        if (
          isDesktopPrimary &&
          !options.targetSelector &&
          mode !== "component" &&
          remaining() > 350 &&
          (await onWidgetDocument())
        ) {
          const tipSavedScroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
          const testableTooltips = await page.evaluate(() => window.__kikuProbe.discoverTestableTooltips());
          if (testableTooltips.length > 0) {
            await page.evaluate(() => window.__kikuProbe.setHoverProbeInstant(true));
            try {
              for (const tt of testableTooltips) {
                if (remaining() <= 220 || !(await onWidgetDocument())) break;
                // Scroll non-fixed triggers (or triggers inside a scrollable container, including a
                // self-scrollable position:fixed drawer) into view ONLY when the trigger itself is
                // outside the viewport or clipped by a scrollable ancestor. Keeping zero extra margin
                // preserves genuine viewport-edge clipping at y=0 / near viewport bottom, while fixing
                // tall-page off-screen focus/hover races and JS focus-time getBoundingClientRect().
                const scrolledBeforeFocus = await page
                  .evaluate((sel) => {
                    const el = window.__kikuProbe.queryComposed(sel);
                    if (!(el instanceof HTMLElement)) return false;
                    let fixed = false;
                    const scrollableAncestors: HTMLElement[] = [];
                    for (let cur: Element | null = el; cur; ) {
                      const cs = getComputedStyle(cur);
                      if (
                        cur !== el &&
                        cur instanceof HTMLElement &&
                        ((/(auto|scroll)/.test(cs.overflowY) && cur.scrollHeight > cur.clientHeight + 1) ||
                          (/(auto|scroll)/.test(cs.overflowX) && cur.scrollWidth > cur.clientWidth + 1))
                      ) {
                        scrollableAncestors.push(cur);
                      }
                      if (cs.position === "fixed") {
                        fixed = true;
                        break;
                      }
                      const slot: HTMLSlotElement | null = (cur as HTMLElement).assignedSlot;
                      if (slot) {
                        cur = slot;
                      } else {
                        const parent: Element | null = cur.parentElement;
                        if (parent) {
                          cur = parent;
                        } else {
                          const root = cur.getRootNode();
                          cur = root instanceof ShadowRoot ? root.host : null;
                        }
                      }
                    }
                    if (fixed && scrollableAncestors.length === 0) return false;
                    // Save initial scroll offsets of all scrollable ancestors before hover() as well as
                    // any pre-scroll, because Playwright's hover() can scroll partially visible triggers
                    // inside a scrollable container and finally must restore them too.
                    if (scrollableAncestors.length > 0) {
                      const saved = ((window as unknown as Record<string, unknown>).__kikuTipSavedAncestors ??=
                        []) as Array<{ el: HTMLElement; left: number; top: number }>;
                      for (const anc of scrollableAncestors) {
                        if (!saved.some((entry) => entry.el === anc)) {
                          saved.push({ el: anc, left: anc.scrollLeft, top: anc.scrollTop });
                        }
                      }
                    }
                    const rect = el.getBoundingClientRect();
                    // Compose cumulative 2D transform in CSS Transforms Level 2 order per element
                    // (rotate * scale * transform) and project exact local-box quads into viewport
                    // coordinates so Sutherland-Hodgman polygon clipping handles arbitrary rotations,
                    // skews, reflections, scales, and nested transforms without AABB over-approximation.
                    const isTransformableFallback = (node: Element, ncs: CSSStyleDeclaration): boolean => {
                      const d = ncs.display;
                      if (
                        d === "none" ||
                        d === "contents" ||
                        d === "table-column" ||
                        d === "table-column-group" ||
                        d === "ruby" ||
                        d === "ruby-base" ||
                        d === "ruby-text" ||
                        d === "ruby-base-container" ||
                        d === "ruby-text-container"
                      ) {
                        return false;
                      }
                      const tokens = d.split(/\s+/);
                      if (
                        tokens.includes("inline") &&
                        tokens.every((t) => t === "inline" || t === "flow" || t === "list-item")
                      ) {
                        if (node instanceof SVGElement) return true;
                        if (node.clientWidth > 0 || node.clientHeight > 0 || node.clientLeft > 0 || node.clientTop > 0) {
                          return true;
                        }
                        if (node instanceof HTMLImageElement) return node.complete && node.naturalWidth > 0;
                        if (node instanceof HTMLObjectElement) {
                          try {
                            if (node.contentDocument !== null) return true;
                          } catch {
                            return true;
                          }
                          if (node.childNodes.length > 0) {
                            const range = document.createRange();
                            range.selectNodeContents(node);
                            const rr = range.getBoundingClientRect();
                            return rr.width === 0 && rr.height === 0;
                          }
                          const r = node.getBoundingClientRect();
                          return (
                            Math.abs(r.width - node.offsetWidth) > 1 || Math.abs(r.height - node.offsetHeight) > 1
                          );
                        }
                        return (
                          node instanceof HTMLCanvasElement ||
                          node instanceof HTMLVideoElement ||
                          node instanceof HTMLIFrameElement ||
                          (node instanceof HTMLAudioElement && node.controls)
                        );
                      }
                      return true;
                    };
                    // Ask the browser engine directly via a synchronous, zero-DOM-mutation WAAPI
                    // probe (canceled before paint, with ancestor scroll offsets preserved/restored)
                    // whether CSS transforms actually apply to `node`. This avoids engine/element
                    // heuristics (e.g. inline list-item, fallback vs loaded 0x0 image <object>,
                    // broken <img>, ruby, contents, table-column) without clamping RTL scrollbars.
                    const isTransformableElement = (
                      node: Element,
                      ncs: CSSStyleDeclaration,
                      measuredTarget: Element
                    ): boolean => {
                      if (typeof node.animate === "function") {
                        const savedScrolls: Array<{ el: Element; left: number; top: number }> = [];
                        for (let c: Element | null = node; c; ) {
                          if (c.scrollLeft !== 0 || c.scrollTop !== 0) {
                            savedScrolls.push({ el: c, left: c.scrollLeft, top: c.scrollTop });
                          }
                          const slot: HTMLSlotElement | null = (c as HTMLElement).assignedSlot;
                          if (slot) {
                            c = slot;
                          } else if (c.parentElement) {
                            c = c.parentElement;
                          } else {
                            const root = c.getRootNode();
                            c = root instanceof ShadowRoot ? root.host : null;
                          }
                        }
                        const winX = window.scrollX;
                        const winY = window.scrollY;
                        const restoreProbeScrolls = (): void => {
                          for (const entry of savedScrolls) {
                            // Flush layout after anim.cancel() so scroll range is restored, and use
                            // behavior: "instant" so scroll-behavior: smooth does not defer restoration.
                            void entry.el.scrollWidth;
                            if (entry.el.scrollLeft !== entry.left || entry.el.scrollTop !== entry.top) {
                              if (typeof entry.el.scrollTo === "function") {
                                entry.el.scrollTo({ left: entry.left, top: entry.top, behavior: "instant" });
                              } else {
                                entry.el.scrollLeft = entry.left;
                                entry.el.scrollTop = entry.top;
                              }
                            }
                          }
                          if (window.scrollX !== winX || window.scrollY !== winY) {
                            window.scrollTo({ left: winX, top: winY, behavior: "instant" });
                          }
                        };
                        const hasNegScrollLeft = savedScrolls.some((s) => s.left < 0);
                        const hasNegScrollTop = savedScrolls.some((s) => s.top < 0);
                        const dx = hasNegScrollLeft || ncs.direction === "rtl" ? "-1000px" : "1000px";
                        const dy = hasNegScrollTop ? "-1000px" : "1000px";
                        const r1 = measuredTarget.getBoundingClientRect();
                        const probeProp = (
                          prop: "translate" | "transform" | "scale",
                          vals: string[],
                          composite: CompositeOperation
                        ): boolean | null => {
                          const before = getComputedStyle(node)[prop];
                          let accepted = false;
                          for (const val of vals) {
                            let anim: Animation | null = null;
                            try {
                              anim = node.animate([{ [prop]: val }], {
                                duration: 1,
                                fill: "forwards",
                                composite,
                              });
                              anim.finish();
                              const r2 = measuredTarget.getBoundingClientRect();
                              const changed =
                                Math.hypot(r2.left - r1.left, r2.top - r1.top) > 0.5 ||
                                Math.abs(r2.width - r1.width) > 0.5 ||
                                Math.abs(r2.height - r1.height) > 0.5;
                              if (changed) return true;
                              if (getComputedStyle(node)[prop] !== before) accepted = true;
                            } catch {
                              return null;
                            } finally {
                              try {
                                anim?.cancel();
                              } catch {
                                // Ignore cancel errors.
                              }
                              restoreProbeScrolls();
                            }
                          }
                          return accepted ? false : null;
                        };
                        const byTranslate = probeProp("translate", [`${dx} 0px`, `0px ${dy}`], "add");
                        if (byTranslate !== null) return byTranslate;
                        const byTransform = probeProp("transform", [`translateX(${dx})`, `translateY(${dy})`], "add");
                        if (byTransform !== null) return byTransform;
                        const byScale = probeProp("scale", ["2 2", "1.5 1.5"], "replace");
                        if (byScale !== null) return byScale;
                      }
                      return isTransformableFallback(node, ncs);
                    };
                    const projectLocalQuad = (
                      target: HTMLElement,
                      lx0: number,
                      lx1: number,
                      ly0: number,
                      ly1: number,
                      fallbackRect: DOMRect
                    ): Array<[number, number]> => {
                      let mat = new DOMMatrix();
                      for (let node: Element | null = target; node; ) {
                        const ncs = getComputedStyle(node);
                        const hasRotate = Boolean(ncs.rotate && ncs.rotate !== "none");
                        const hasScale = Boolean(ncs.scale && ncs.scale !== "none");
                        const hasTransform = Boolean(ncs.transform && ncs.transform !== "none");
                        if ((hasRotate || hasScale || hasTransform) && isTransformableElement(node, ncs, target)) {
                          let nodeMat = new DOMMatrix();
                          if (hasRotate) {
                            const parts = ncs.rotate.trim().split(/\s+/);
                            try {
                              if (parts.length === 1) {
                                nodeMat = nodeMat.multiply(new DOMMatrix(`rotate(${parts[0]})`));
                              } else if (parts.length === 4) {
                                const ax = Number(parts[0]);
                                const ay = Number(parts[1]);
                                const az = Number(parts[2]);
                                if (ax === 0 && ay === 0 && Number.isFinite(az) && az !== 0) {
                                  nodeMat = nodeMat.multiply(
                                    new DOMMatrix(`rotate(${az < 0 ? `calc(-1 * ${parts[3]})` : parts[3]})`)
                                  );
                                } else {
                                  nodeMat = nodeMat.multiply(
                                    new DOMMatrix(`rotate3d(${parts[0]}, ${parts[1]}, ${parts[2]}, ${parts[3]})`)
                                  );
                                }
                              }
                            } catch {
                              // Ignore unparseable rotate.
                            }
                          }
                          if (hasScale) {
                            const parts = ncs.scale.trim().split(/\s+/).map(Number);
                            const sx = Number.isFinite(parts[0]) ? parts[0]! : 1;
                            const sy = Number.isFinite(parts[1]) ? parts[1]! : sx;
                            const sz = Number.isFinite(parts[2]) ? parts[2]! : 1;
                            nodeMat = nodeMat.multiply(
                              parts.length >= 3 && sz !== 1
                                ? new DOMMatrix().scale(sx, sy, sz)
                                : new DOMMatrix().scale(sx, sy)
                            );
                          }
                          if (hasTransform) {
                            try {
                              nodeMat = nodeMat.multiply(new DOMMatrix(ncs.transform));
                            } catch {
                              // Ignore unparseable transform.
                            }
                          }
                          mat = nodeMat.multiply(mat);
                        }
                        const slot: HTMLSlotElement | null = (node as HTMLElement).assignedSlot;
                        if (slot) {
                          node = slot;
                        } else if (node.parentElement) {
                          node = node.parentElement;
                        } else {
                          const root = node.getRootNode();
                          node = root instanceof ShadowRoot ? root.host : null;
                        }
                      }
                      const w = target.offsetWidth;
                      const h = target.offsetHeight;
                      if (!mat.is2D || !(w > 0) || !(h > 0)) {
                        return [
                          [fallbackRect.left, fallbackRect.top],
                          [fallbackRect.right, fallbackRect.top],
                          [fallbackRect.right, fallbackRect.bottom],
                          [fallbackRect.left, fallbackRect.bottom],
                        ];
                      }
                      const expectedW = Math.abs(mat.a) * w + Math.abs(mat.c) * h;
                      const expectedH = Math.abs(mat.b) * w + Math.abs(mat.d) * h;
                      const zoomX = expectedW > 1e-4 ? fallbackRect.width / expectedW : 1;
                      const zoomY = expectedH > 1e-4 ? fallbackRect.height / expectedH : 1;
                      const a = mat.a * zoomX;
                      const b = mat.b * zoomY;
                      const c = mat.c * zoomX;
                      const d = mat.d * zoomY;
                      const cxVp = (fallbackRect.left + fallbackRect.right) / 2;
                      const cyVp = (fallbackRect.top + fallbackRect.bottom) / 2;
                      const halfW = w / 2;
                      const halfH = h / 2;
                      const pt = (lx: number, ly: number): [number, number] => {
                        const dx = lx - halfW;
                        const dy = ly - halfH;
                        return [cxVp + a * dx + c * dy, cyVp + b * dx + d * dy];
                      };
                      const quad: Array<[number, number]> = [
                        pt(lx0, ly0),
                        pt(lx1, ly0),
                        pt(lx1, ly1),
                        pt(lx0, ly1),
                      ];
                      // Keep positive signed area in screen coords (x-right, y-down) for clipping.
                      const det = a * d - b * c;
                      return det < 0 ? quad.reverse() : quad;
                    };
                    const clipHalfPlane = (
                      poly: Array<[number, number]>,
                      evalDist: (p: [number, number]) => number
                    ): Array<[number, number]> => {
                      if (poly.length === 0) return [];
                      const out: Array<[number, number]> = [];
                      for (let i = 0; i < poly.length; i++) {
                        const cur = poly[i]!;
                        const nxt = poly[(i + 1) % poly.length]!;
                        const dc = evalDist(cur);
                        const dn = evalDist(nxt);
                        if (dc >= 0) out.push(cur);
                        if ((dc >= 0 && dn < 0) || (dc < 0 && dn >= 0)) {
                          const t = dc / (dc - dn);
                          out.push([cur[0] + t * (nxt[0] - cur[0]), cur[1] + t * (nxt[1] - cur[1])]);
                        }
                      }
                      return out;
                    };
                    let visiblePoly: Array<[number, number]> =
                      el.getClientRects().length === 1
                        ? projectLocalQuad(el, 0, el.offsetWidth, 0, el.offsetHeight, rect)
                        : [
                            [rect.left, rect.top],
                            [rect.right, rect.top],
                            [rect.right, rect.bottom],
                            [rect.left, rect.bottom],
                          ];
                    // Clip against viewport [0..innerWidth] x [0..innerHeight].
                    visiblePoly = clipHalfPlane(visiblePoly, ([x]) => x);
                    visiblePoly = clipHalfPlane(visiblePoly, ([x]) => window.innerWidth - x);
                    visiblePoly = clipHalfPlane(visiblePoly, ([, y]) => y);
                    visiblePoly = clipHalfPlane(visiblePoly, ([, y]) => window.innerHeight - y);
                    // Clip against each scrollable ancestor's exact client-box quad.
                    for (const anc of scrollableAncestors) {
                      if (visiblePoly.length < 3) break;
                      if (anc.clientWidth <= 0 || anc.clientHeight <= 0) {
                        visiblePoly = [];
                        break;
                      }
                      const ar = anc.getBoundingClientRect();
                      const ancQuad = projectLocalQuad(
                        anc,
                        anc.clientLeft,
                        anc.clientLeft + anc.clientWidth,
                        anc.clientTop,
                        anc.clientTop + anc.clientHeight,
                        ar
                      );
                      for (let i = 0; i < ancQuad.length; i++) {
                        const [ax, ay] = ancQuad[i]!;
                        const [bx, by] = ancQuad[(i + 1) % ancQuad.length]!;
                        const ex = bx - ax;
                        const ey = by - ay;
                        visiblePoly = clipHalfPlane(visiblePoly, ([px, py]) => ex * (py - ay) - ey * (px - ax));
                      }
                    }
                    let minVx = Infinity;
                    let maxVx = -Infinity;
                    let minVy = Infinity;
                    let maxVy = -Infinity;
                    let twiceArea = 0;
                    for (let i = 0; i < visiblePoly.length; i++) {
                      const [x1, y1] = visiblePoly[i]!;
                      const [x2, y2] = visiblePoly[(i + 1) % visiblePoly.length]!;
                      if (x1 < minVx) minVx = x1;
                      if (x1 > maxVx) maxVx = x1;
                      if (y1 < minVy) minVy = y1;
                      if (y1 > maxVy) maxVy = y1;
                      twiceArea += x1 * y2 - x2 * y1;
                    }
                    const hasVisibleArea =
                      visiblePoly.length >= 3 &&
                      maxVx - minVx >= 1 &&
                      maxVy - minVy >= 1 &&
                      Math.abs(twiceArea) * 0.5 >= 1;
                    if (!hasVisibleArea) {
                      el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
                      return true;
                    }
                    return false;
                  }, tt.triggerSelector)
                  .catch(() => false);
                if (scrolledBeforeFocus) {
                  const rafCapMs = Math.min(100, Math.max(16, Math.floor(remaining())));
                  await page
                    .evaluate(
                      (capMs) =>
                        new Promise<void>((resolve) => {
                          let settled = false;
                          const done = () => {
                            if (settled) return;
                            settled = true;
                            resolve();
                          };
                          const timer = setTimeout(done, capMs);
                          requestAnimationFrame(() => {
                            clearTimeout(timer);
                            done();
                          });
                        }),
                      rafCapMs
                    )
                    .catch(() => {});
                  if (remaining() <= 100 || !(await onWidgetDocument())) break;
                }
                await page
                  .evaluate((sel) => {
                    const el = window.__kikuProbe.queryComposed(sel);
                    if (el instanceof HTMLElement) el.focus({ preventScroll: true });
                  }, tt.triggerSelector)
                  .catch(() => {});
                try {
                  await page.locator(tt.triggerSelector).first().hover({
                    timeout: Math.min(200, Math.max(50, Math.floor(remaining()))),
                  });
                } catch {
                  // Focus alone may still reveal the tooltip even if hover fails
                }
                if (!(await onWidgetDocument())) break;
                await page.evaluate(
                  () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
                );
                const tipInspection = await page.evaluate(
                  ({ sel, mobile, co }) =>
                    window.__kikuProbe.inspectOpenPanel(sel, "tooltip", "tooltip", mobile, co),
                  { sel: tt.triggerSelector, mobile: isMobile, co: contrastOpts }
                );
                if (!tipInspection.open) continue;
                sample.totalStatesExplored++;
                const tipStatePath = ["initial", `hover(${tt.readableTrigger})`];
                for (const f of tipInspection.findings as RawFinding[]) {
                  addFinding(f, vp.label, tipStatePath);
                  await captureEvidence(f);
                }
                sample.totalSkippedComplexBg += tipInspection.skippedComplexBackgroundCount;
                await evaluateComplexCandidates(tipInspection.complexCandidates, tipStatePath, addFinding);

                const jsMutated = await page.evaluate(
                  ({ sel, restSig }) => window.__kikuProbe.isTooltipDomMutated(sel, restSig),
                  { sel: tt.triggerSelector, restSig: tt.restDomSig }
                );
                if (jsMutated && remaining() > 100) {
                  let tooltipDocChanged = false;
                  try {
                    const tipEscapeMeta = await page.evaluate(({ sel, panel, graceMs }) => {
                      // Hover normalization must not suppress author-defined Escape exits.
                      window.__kikuProbe.setHoverProbeInstant(false);
                      const meta = window.__kikuProbe.rememberEscapePanel(sel, "tooltip", "tooltip", panel, 2, 0, graceMs);
                      // Establish the pre-Escape style so CSS transitions can start.
                      document.documentElement.getBoundingClientRect();
                      return meta;
                    }, { sel: tt.triggerSelector, panel: tipInspection.panelSelector, graceMs: escapeFrameGrace() });
                    await prepareEscape(tipEscapeMeta?.prewarmDpr);
                    await page.keyboard.press("Escape");
                    const firstTipEscapeState = await readEscapeObservation();
                    if (!(await onWidgetDocument())) {
                      tooltipDocChanged = true;
                    } else if (!firstTipEscapeState || "reason" in firstTipEscapeState) {
                      partialReasons.add(firstTipEscapeState?.reason ?? "escape-observation-timeout");
                    } else {
                      const readTipOpen = () => page.evaluate(
                        (sel) => window.__kikuProbe.isStillOpen(sel, "tooltip", "tooltip"),
                        tt.triggerSelector
                      );
                      let { stillOpen } = firstTipEscapeState;
                      let tipObservationTimedOut = false;
                      if (stillOpen && remaining() > 80) {
                        const { sameDocument, settled } = await settleEscape(true);
                        if (!sameDocument) {
                          tooltipDocChanged = true;
                        } else if (settled) {
                          const finding = newExitFinding(settled.finding, tipInspection.findings);
                          if (finding) addFinding(finding, vp.label, [...tipStatePath, "Escape"]);
                          if (settled.capReason) {
                            partialReasons.add(settled.capReason);
                            tipObservationTimedOut = true;
                          } else {
                            stillOpen = typeof settled.stillOpen === "boolean" ? settled.stillOpen : await readTipOpen();
                          }
                        }
                      }
                      if (!tooltipDocChanged && !tipObservationTimedOut && stillOpen) {
                        const escTipFinding: RawFinding = {
                          code: "ESCAPE_NOT_CLOSED",
                          severity: "error",
                          target: {
                            selector: tipInspection.panelSelector ?? tt.tooltipSelector ?? tt.readableTrigger,
                            role: "tooltip",
                            textPreview: null,
                            sourceHint: tt.sourceHint,
                            classes: [],
                          },
                          measured: { stillOpenAfterEscape: 1, role: "tooltip" },
                          cause:
                            "Pressing Escape did not dismiss hover/focus tooltip while pointer remained on trigger (WCAG 2.2 SC 1.4.13)",
                        };
                        addFinding(escTipFinding, vp.label, [...tipStatePath, "Escape"]);
                        await captureEvidence(escTipFinding);
                      }
                    }
                  } finally {
                    if (!tooltipDocChanged && (await onWidgetDocument())) {
                      await page.evaluate(() => window.__kikuProbe.setHoverProbeInstant(true)).catch(() => {});
                    }
                  }
                  if (tooltipDocChanged) break;
                }
                await page.mouse.move(0, 0).catch(() => {});
                await page
                  .evaluate(() => {
                    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
                  })
                  .catch(() => {});
              }
            } finally {
              await page.mouse.move(0, 0).catch(() => {});
              await page
                .evaluate(({ x, y }) => {
                  window.__kikuProbe.clearTooltipProbeState();
                  window.__kikuProbe.setHoverProbeInstant(false);
                  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
                  const savedAncestors = (window as unknown as Record<string, unknown>)
                    .__kikuTipSavedAncestors as Array<{ el: HTMLElement; left: number; top: number }> | undefined;
                  if (Array.isArray(savedAncestors)) {
                    for (const entry of savedAncestors) {
                      if (entry.el.isConnected && (entry.el.scrollLeft !== entry.left || entry.el.scrollTop !== entry.top)) {
                        entry.el.scrollTo({ left: entry.left, top: entry.top, behavior: "instant" });
                      }
                    }
                    delete (window as unknown as Record<string, unknown>).__kikuTipSavedAncestors;
                  }
                  if (window.scrollX !== x || window.scrollY !== y) {
                    window.scrollTo({ left: x, top: y, behavior: "instant" });
                  }
                }, tipSavedScroll)
                .catch(() => {});
            }
          }
        }

        sample.finalUrl = page.url();
        sample.httpStatus = visit.response?.status();
        if (!speculativeWidgets.length) return;

        // Phase 2e runs after every parallel viewport has finished its declared checks.
        return async () => {
          if (sequentialViewports) {
            speculativeReserveMs = (viewports.length - 1 - viewportIdx) * (Math.max(documentLoadMs, 100) + 250);
          }
          if (page.isClosed() || speculativeRemaining() <= 150) return;
          if (await onWidgetDocument()) {
            resetAfterCandidate = await page.evaluate(checkTargets =>
              Boolean(window.__kikuCrossTabDirty || (checkTargets && window.__kikuTargetsImpaired?.(-1))),
              snapshotDocumentId === widgetDocumentId).catch(() => false);
          }
          const savedCookies = await context.cookies().catch(() => null);
          savedStorage = await readStorage();
          created.beginSpeculation();
          try {
            await markSpeculativeDocument();
            await runPass("initial", speculativeWidgets);
          } catch (error) {
            if (!closedTarget(error) && !(error instanceof DocumentChange) && !interruptedDocument(error)) throw error;
          } finally {
            if (!page.isClosed()) {
              await page.waitForLoadState("domcontentloaded", { timeout: Math.max(1, Math.min(200, speculativeRemaining())) }).catch(() => {});
            }
            if (savedStorage && !page.isClosed()) {
              const leftOrigin = (() => {
                try { return new URL(page.url()).origin !== savedStorage.origin; }
                catch { return true; }
              })();
              if (leftOrigin && speculativeRemaining() > estimateReload() + 150) {
                await created.reloadDocument(widgetUrl, Math.max(1, Math.ceil(speculativeRemaining()))).catch(() => {});
              }
              if (!page.isClosed()) await page.evaluate(({ origin, local, session }) => {
                if (location.origin !== origin) return;
                const restore = (storage: Storage, entries: [string, string][]) => {
                  const original = new Map(entries);
                  for (const key of Object.keys(storage)) if (!original.has(key)) storage.removeItem(key);
                  for (const [key, value] of original) if (storage.getItem(key) !== value) storage.setItem(key, value);
                };
                restore(localStorage, local);
                restore(sessionStorage, session);
              }, savedStorage).catch(() => {});
            }
            await created.restoreScriptCookies(savedCookies);
          }
          if (!page.isClosed() && (await onWidgetDocument())) await created.waitForPendingFrameWork(speculativeRemaining());
        };
      } finally {
        await observation;
      }
    };

    const desktopPrimaryIdx = viewports.findIndex((v) => v.width >= 640);
    const runViewport = async (vp: Viewport, idx: number, created: CreatedPage) => {
      let probeCandidates: Awaited<ReturnType<typeof inspectViewport>>;
      let clean: typeof context | undefined;
      let prepared: Promise<Page> | undefined;
      const prepare = async (url: string) => {
        clean = await browser.newContext(contextOptions);
        await installLoopbackContextGuards(clean);
        const observer = (await createPage(clean, vp, true)).page;
        const timeout = Math.max(1, Math.ceil(probeStart + budgetMs - performance.now()));
        await observer.goto(requireHttpUrl(url).href, { waitUntil: "domcontentloaded", timeout });
        await observer.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
        await observer.evaluate(selector => {
          const nodes = window.__kikuProbe.discoverWidgets(undefined, selector).map(w => window.__kikuProbe.queryComposed(w.triggerSelector));
          window.__kikuInitialTriggers = new WeakSet(nodes.filter((node): node is Element => node !== null));
        }, options.targetSelector);
        return observer;
      };
      const visit = new RouteVisit(
        created.page,
        options.url,
        !!options.allowRedirects,
        () => probeStart + budgetMs - performance.now(),
        redirectStubMarker
      );
      let opened = false;
      let documentLoadMs = 0;
      let sample = newSample();
      try {
        while (true) {
          try {
            if (!opened) {
              opened = true;
              const opening = performance.now();
              await visit.open();
              documentLoadMs = performance.now() - opening;
              if (activeBrowser === "webkit" && process.platform === "darwin") {
                await created.page.bringToFront().catch(() => {});
              }
            }
            await visit.settle();
            probeCandidates = await inspectViewport(vp, idx, created, visit, sample, documentLoadMs, url => prepared ??= prepare(url));
            break;
          } catch (cause) {
            const change = await visit.classify(cause);
            if (change.reason !== "restart") {
              partialReasons.add(change.reason);
              break;
            }
            await prepared?.catch(() => {});
            await clean?.close();
            sample = newSample();
            prepared = undefined;
            clean = undefined;
          }
        }
      } finally {
        if (idx === 0) {
          observedIgnoreCount = sample.observedIgnoreCount;
          observedAllowOverflowCount = sample.observedAllowOverflowCount;
          finalUrl = sample.finalUrl ?? created.page.url();
          httpStatus = sample.httpStatus ?? visit.response?.status();
        }
        await prepared?.catch(() => {});
        await clean?.close();
      }
      return async () => {
        try {
          await probeCandidates?.();
        } finally {
          rawViolations.push(...sample.findings);
          for (const [key, failed] of sample.checks) {
            observedChecks.set(key, failed);
            const detail = sample.actions.get(key);
            if (detail) actions.set(key, detail);
          }
          for (const reason of sample.partialReasons) partialReasons.add(reason);
          totalStatesExplored += sample.totalStatesExplored;
          maxFocusReturnMs = Math.max(maxFocusReturnMs, sample.maxFocusReturnMs);
          totalSuppressed += sample.totalSuppressed;
          totalSkippedComplexBg += sample.totalSkippedComplexBg;
          totalSkippedTouchModals += sample.totalSkippedTouchModals;
          totalWidgets = Math.max(totalWidgets, sample.totalWidgets);
        }
      };
    };

    try {
      if (sequentialViewports) {
        // macOS WebKit and Firefox share one NSApplication/AppKit event loop across pages in a context;
        // running viewports sequentially keeps keyboard focus and pointer hit-tests deterministic.
        probeStart = performance.now();
        for (let idx = 0; idx < viewports.length; idx++) {
          const vp = viewports[idx]!;
          const created = await createPage(context, vp, false);
          try {
            const finish = await runViewport(vp, idx, created);
            if (!created.page.isClosed()) {
              const laterReserve = (viewports.length - 1 - idx) * 350;
              await created.waitForPendingFrameWork(probeStart + budgetMs - performance.now() - laterReserve - 150);
            }
            await finish();
          } finally {
            await created.page.close().catch(() => {});
          }
        }
      } else {
        // WebKit can miss the context's first Runtime.addBinding on a page
        // being created concurrently with routeWebSocket. Finish installing
        // that binding once before opening sibling pages. Visits stay parallel.
        const first = activeBrowser === "webkit" && viewports.length > 1
          ? [await createPage(context, viewports[0]!, false)] : [];
        const createdPages = first.concat(await Promise.all(viewports.slice(first.length).map(vp => createPage(context, vp, false))));
        probeStart = performance.now();
        const results = await Promise.allSettled(viewports.map((vp, idx) => runViewport(vp, idx, createdPages[idx]!)));
        for (const result of results) {
          if (result.status === "rejected") throw result.reason;
        }
        // Wait only after every parallel inspect has finished Escape checks.
        // Extra frame evaluates during a sibling's Escape probe can drop the key on macOS Chromium.
        for (const created of createdPages) {
          if (!created.page.isClosed()) {
            await created.waitForPendingFrameWork(probeStart + budgetMs - performance.now() - 150);
          }
        }
        for (const result of results) {
          if (result.status === "rejected") throw result.reason;
          await result.value();
        }
      }

      // Resolve generated JS stack coordinates (e.g. React 19 _debugStack) through same-origin source maps.
      // When no map is available or budget is exhausted, violations retain safe file-only attribution.
      const stackIndices: number[] = [];
      for (let i = 0; i < rawViolations.length; i++) {
        if (pendingStackHints.has(rawViolations[i]!)) stackIndices.push(i);
      }
      if (stackIndices.length > 0 && probeStart + budgetMs - performance.now() > 0) {
        const allowedOrigins = new Set<string>();
        for (const candidateUrl of [options.url, finalUrl]) {
          if (!candidateUrl) continue;
          try {
            const parsed = new URL(candidateUrl);
            if (parsed.protocol === "http:" || parsed.protocol === "https:") allowedOrigins.add(parsed.origin);
          } catch {}
        }
        const MAX_SOURCEMAP_BYTES = 5 * 1024 * 1024;
        const mapCache = new Map<string, CachedSourceMapEntry | null>();
        const resolvedCache = new Map<string, string | null>();
        const fetchModule = async (url: string): Promise<{ text: string; sourceMapHeader: string | null } | null> => {
          if (loopbackOnly && !isStrictLoopbackUrl(url)) return null;
          const leftMs = probeStart + budgetMs - performance.now();
          if (leftMs <= 0) return null;
          const resp = await context.request.get(url, {
            timeout: Math.min(400, Math.max(50, Math.floor(leftMs))),
            maxRedirects: 0,
          }).catch(() => null);
          if (!resp) return null;
          try {
            if (resp.status() < 200 || resp.status() >= 300) return null;
            const landed = requireHttpUrl(resp.url());
            if (!allowedOrigins.has(landed.origin)) return null;
            const headers = resp.headers();
            if (Number(headers["content-length"]) > MAX_SOURCEMAP_BYTES) return null;
            const body = await resp.body().catch(() => null);
            if (!body || body.byteLength > MAX_SOURCEMAP_BYTES) return null;
            return {
              text: body.toString("utf8"),
              sourceMapHeader: headers["sourcemap"] || headers["x-sourcemap"] || null,
            };
          } finally {
            await resp.dispose();
          }
        };

        for (const idx of stackIndices) {
          const v = rawViolations[idx]!;
          const rawStack = pendingStackHints.get(v);
          if (!rawStack) continue;
          let resolved: string | null;
          if (resolvedCache.has(rawStack)) {
            resolved = resolvedCache.get(rawStack) ?? null;
          } else {
            resolved = await resolveStackSourceHint(rawStack, {
              rootCtx: sourceRootCtx,
              allowedOrigins,
              fetchModule,
              mapCache,
            });
            resolvedCache.set(rawStack, resolved);
          }
          if (resolved !== v.target.sourceHint) {
            rawViolations[idx] = {
              ...v,
              target: { ...v.target, sourceHint: resolved },
            };
          }
        }
      }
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
    const contrastGroups = new Map<string, OracleViolation[]>();
    const vpOrder = new Map(viewports.map((vp, idx) => [vp.label, idx]));
    const orderedRawViolations = [...rawViolations].sort((a, b) => {
      const oa = vpOrder.get(a.viewport) ?? Number.MAX_SAFE_INTEGER;
      const ob = vpOrder.get(b.viewport) ?? Number.MAX_SAFE_INTEGER;
      return oa - ob;
    });
    for (const v of orderedRawViolations) {
      const subKey = violationSubKey(v.code, v.measured);
      const dedupKey = `${subKey}|${v.target.selector}`;
      if (v.code === "COMPUTED_CONTRAST_FAIL" && options.contract) {
        const group = contrastGroups.get(dedupKey) ?? [];
        group.push(v);
        contrastGroups.set(dedupKey, group);
      }
      const existing = deduped.get(dedupKey);
      if (existing) {
        const vpSet = new Set(existing.viewport.split(","));
        vpSet.add(v.viewport);
        const mergedViewport = Array.from(vpSet)
          .sort((a, b) => (vpOrder.get(a) ?? Number.MAX_SAFE_INTEGER) - (vpOrder.get(b) ?? Number.MAX_SAFE_INTEGER))
          .join(",");
        deduped.set(dedupKey, {
          ...existing,
          viewport: mergedViewport,
          occurrences: existing.occurrences + 1,
        });
      } else {
        deduped.set(dedupKey, v);
      }
    }

    if (options.contract) {
      for (const [key, failures] of contrastGroups) {
        const fixHint = contrastRepair(failures, options.contract.visual, variableRatios);
        if (fixHint) deduped.set(key, { ...deduped.get(key)!, fixHint });
      }
    }

    for (const [dedupKey, v] of deduped.entries()) {
      const pngBuf = capturedEvidenceByDedupKey.get(dedupKey);
      if (!pngBuf) continue;
      this.lastViolationScreenshotsById.set(v.id, `data:image/png;base64,${pngBuf.toString("base64")}`);
      if (options.screenshotsDir) {
        try {
          const outDir = resolve(options.screenshotsDir);
          mkdirSync(outDir, { recursive: true });
          const outFile = join(outDir, `${v.id}-${v.code.toLowerCase()}.png`);
          writeFileSync(outFile, pngBuf);
          deduped.set(dedupKey, { ...v, screenshotPath: outFile });
        } catch {
          // non-fatal screenshot disk write failure
        }
      }
    }

    // Prioritize distinct violation codes and distinct root causes first (errors before warns),
    // enforcing <= 2,000 token budget so high-frequency duplicates never starve distinct causes.
    const defaultTheme = options.contract?.visual.defaultTheme ?? "light";
    const allDeduped = Array.from(deduped.values()).sort((a, b) =>
      a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1
    );
    const { ordered: orderedCandidates, uniqueRootCount } = selectPrioritizedViolations(
      allDeduped,
      20,
      defaultTheme
    );
    const MAX_REPORT_CHARS = 7880;
    const selectViolations = (causeLimit: number, actionLimit: number) => orderedCandidates.map(v => ({
      ...v,
      target: {
        ...v.target,
        textPreview: v.target.textPreview?.slice(0, 16) || null,
        classes: v.target.classes.slice(0, 3),
      },
      fixHint: {
        ...v.fixHint,
        cause: truncateWords(v.fixHint.cause, causeLimit),
        suggestedActions: v.fixHint.suggestedActions.slice(0, 1).map(action => truncateWords(action, actionLimit)),
      },
    }));

    // An absent violation ID is meaningful only after the failing action ran
    // again in this scope. A preceding focus leak can skip it.
    const incomplete = incompleteRecheck(requiredChecks, observedChecks);
    // A timeout or navigation error already explains why a probe did not
    // complete. Reserve the generic reason for an otherwise complete run.
    if (incomplete && !partialReasons.size) partialReasons.add(incomplete);
    const failedChecks = [...observedChecks].filter(([, failed]) => failed).map(([key]) => key).sort();
    if (pageErrors.size) partialReasons.add("page-error");
    let partial = partialReasons.size > 0;
    const formatPageErrors = (limit: number, maxItems: number) =>
      [...pageErrors].slice(0, maxItems).map(err => truncateWords(err, limit));
    const makeReport = (
      sortedViolations: OracleViolation[],
      pageErrorList: string[],
      rootCauseList: RootCauseGroup[]
    ): KikuOracleReport => {
      const currentIds = sortedViolations.map(v => v.id);
      // Older snapshots have no scope. Start a fresh comparison on the next complete run.
      const delta = !partial && baseline ? violationDelta(baseline.ids, currentIds) : undefined;
      // Report compaction may omit an unresolved ID. It is not a repair.
      if (delta?.fixed.some(id => allDeduped.some(v => v.id === id))) {
        partialReasons.add("delta-truncated");
        partial = true;
      }

      const errorCount = sortedViolations.filter((v) => v.severity === "error").length;
      const warningCount = sortedViolations.filter((v) => v.severity === "warn").length;

      return {
        schemaVersion: "1.0",
        url: options.url,
        ...(phone ? { deviceProfile: "chromium-iphone" as const } : {}),
        httpStatus,
        finalUrl,
        mode,
        durationMs: Number((performance.now() - start).toFixed(2)),
        partial,
        ...(partial ? { partialReasons: [...partialReasons].sort() } : {}),
        summary: {
          passed: errorCount === 0,
          ...(pageErrorList.length ? { pageErrors: pageErrorList } : {}),
          errorCount,
          warningCount,
          widgetsDiscovered: totalWidgets,
          manifestWidgetsExpected,
          statesExplored: totalStatesExplored,
          ...(maxFocusReturnMs >= 0 && { maxFocusReturnMs }),
          suppressedCount: totalSuppressed,
          skippedComplexBackgroundCount: totalSkippedComplexBg,
          ...(totalSkippedTouchModals > 0 && { skippedTouchModalCount: totalSkippedTouchModals }),
        },
        violations: sortedViolations,
        ...(rootCauseList.length ? { rootCauses: rootCauseList } : {}),
        ...(!partial && delta ? { delta } : {}),
      };
    };

    // Size the first visit with the IDs an unchanged recheck will need.
    // Otherwise the recheck can evict a finding solely to describe its own delta.
    const reportSize = (report: KikuOracleReport) => {
      const delta = report.delta ?? (report.partial || !report.violations.length ? undefined : {
        fixed: [], remaining: report.violations.map(v => v.id), newlyIntroduced: [],
      });
      return JSON.stringify({ ...report, delta, durationMs: 999999.99 }).length;
    };

    let boundedPageErrors = formatPageErrors(400, 10);
    let boundedRootCauses = buildRootCauseGroups(allDeduped, {
      maxGroups: 8,
      maxSelectors: 5,
      actionLimit: 180,
      defaultTheme,
      truncate: truncateWords,
    });
    let report = makeReport(selectViolations(160, 180), boundedPageErrors, boundedRootCauses);
    if (reportSize(report) > MAX_REPORT_CHARS) {
      boundedPageErrors = formatPageErrors(160, 5);
      boundedRootCauses = buildRootCauseGroups(allDeduped, {
        maxGroups: 4,
        maxSelectors: 3,
        actionLimit: 56,
        defaultTheme,
        truncate: truncateWords,
      });
      let compact = selectViolations(42, 56);
      report = makeReport(compact, boundedPageErrors, boundedRootCauses);
      // Drop overflow duplicates first while retaining rootCauses and all unique root-cause representatives.
      while (compact.length > Math.max(1, uniqueRootCount) && reportSize(report) > MAX_REPORT_CHARS) {
        compact.pop();
        report = makeReport(compact, boundedPageErrors, boundedRootCauses);
      }
      // Drop rootCauses summary before sacrificing any unique root-cause violation.
      while (boundedRootCauses.length > 0 && reportSize(report) > MAX_REPORT_CHARS) {
        boundedRootCauses.pop();
        report = makeReport(compact, boundedPageErrors, boundedRootCauses);
      }
      // Leave room for delta IDs and structured repairs before dropping a distinct cause.
      if (reportSize(report) > MAX_REPORT_CHARS) {
        compact = selectViolations(32, 44).slice(0, compact.length);
        report = makeReport(compact, boundedPageErrors, boundedRootCauses);
      }
      while (compact.length > 1 && reportSize(report) > MAX_REPORT_CHARS) {
        compact.pop();
        report = makeReport(compact, boundedPageErrors, boundedRootCauses);
      }
      if (reportSize(report) > MAX_REPORT_CHARS && boundedPageErrors.length) {
        boundedPageErrors = formatPageErrors(80, 3);
        report = makeReport(compact, boundedPageErrors, boundedRootCauses);
        while (boundedPageErrors.length > 1 && reportSize(report) > MAX_REPORT_CHARS) {
          boundedPageErrors.pop();
          report = makeReport(compact, boundedPageErrors, boundedRootCauses);
        }
        if (reportSize(report) > MAX_REPORT_CHARS && boundedPageErrors.length === 1) {
          const over = reportSize(report) - MAX_REPORT_CHARS;
          const nextLen = boundedPageErrors[0]!.length - over - 4;
          boundedPageErrors = nextLen >= 8 ? [truncateWords(boundedPageErrors[0]!, nextLen)] : [];
          report = makeReport(compact, boundedPageErrors, boundedRootCauses);
        }
      }
      if (reportSize(report) > MAX_REPORT_CHARS && compact.length > 0) {
        compact.pop();
        report = makeReport(compact, boundedPageErrors, boundedRootCauses);
      }
    }
    const currentIds = report.violations.map(v => v.id);
    const cachedCtx: CachedViolationContext = {
      url: options.url,
      emulateIPhone: options.emulateIPhone,
      viewports: viewports.map((vp) => vp.label),
      browser: options.browser,
      contract: options.contract,
      allowRedirects: options.allowRedirects,
      timeoutBudgetMs: phone ? budgetMs : options.timeoutBudgetMs,
      storageStatePath: options.storageStatePath,
      mode: options.mode,
      targetSelector: options.targetSelector,
      blockMutations: options.blockMutations,
      aesthetics: options.aesthetics,
      manifestPath: options.manifestPath,
      acceptBaseline: options.acceptBaseline,
    };
    for (const v of report.violations) {
      this.lastViolationsById.set(v.id, v);
      this.lastViolationContextById.set(v.id, cachedCtx);
    }
    if (!partial) {
      reportChecks.set(report, {
        scope: deltaScope, failed: failedChecks, observed: observedChecks, actions,
        omitted: new Set(allDeduped.filter(v => !currentIds.includes(v.id)).map(v => v.id)),
      });
      const byScope = new Map(this.lastViolationIdsByUrl.get(deltaKey)?.byScope);
      byScope.set(deltaScope, { ids: currentIds, checks: failedChecks });
      this.lastViolationIdsByUrl.set(deltaKey, { current: currentIds, byScope });
    }
    this.lastDiscoveredLinksByUrl.set(options.url, discoveredLinks);
    if (finalUrl) {
      this.lastDiscoveredLinksByUrl.set(finalUrl, discoveredLinks);
    }

    if (!partial && options.manifestPath) {
      try {
        const snapPath = snapshotPath(options.manifestPath);
        mkdirSync(dirname(snapPath), { recursive: true });
        const routesMap: Record<string, string[]> = Object.create(null);
        const modalChecks: Record<string, string[]> = Object.create(null);
        const deltaScopes: Record<string, string> = Object.create(null);
        let prevUrl: string | undefined;
        let prevViolationIds: string[] | undefined;
        let prevWidgetsDiscovered: number | undefined;
        let prevBlockedMutations: number | undefined;
        let prevErrorCount: number | undefined;
        if (existsSync(snapPath)) {
          try {
            const prevSnap = readSnapshot(snapPath) as DeltaSnapshot & {
              url?: string;
              violationIds?: string[];
              widgetsDiscovered?: number;
              blockedMutationsCount?: number;
              errorCount?: number;
            };
            if (prevSnap.deltaScopes && typeof prevSnap.deltaScopes === "object") Object.assign(deltaScopes, prevSnap.deltaScopes);
            if (prevSnap.modalChecks && typeof prevSnap.modalChecks === "object") Object.assign(modalChecks, prevSnap.modalChecks);
            prevUrl = prevSnap.url;
            prevViolationIds = Array.isArray(prevSnap.violationIds) ? prevSnap.violationIds : undefined;
            if (typeof prevSnap.widgetsDiscovered === "number") prevWidgetsDiscovered = prevSnap.widgetsDiscovered;
            if (typeof prevSnap.blockedMutationsCount === "number") prevBlockedMutations = prevSnap.blockedMutationsCount;
            if (typeof prevSnap.errorCount === "number") prevErrorCount = prevSnap.errorCount;
            if (prevSnap.routes && typeof prevSnap.routes === "object") {
              for (const k of Object.keys(prevSnap.routes)) {
                const ids = prevSnap.routes[k];
                if (Array.isArray(ids)) routesMap[k] = ids;
              }
            }
            if (prevSnap.url && Array.isArray(prevSnap.violationIds) && !Object.hasOwn(routesMap, prevSnap.url)) {
              routesMap[prevSnap.url] = prevSnap.violationIds;
            }
          } catch {
            // ignore corrupted prior snapshot
          }
        }
        const slot = snapshotKey({ routes: routesMap, modalChecks, deltaScopes }, deltaKey, deltaScope);
        routesMap[slot] = currentIds;
        const isFullRouteVerify = options.targetSelector === undefined;
        if (isFullRouteVerify && options.url !== deltaKey) {
          routesMap[options.url] = currentIds;
        }
        const hasPrevFullRoute = typeof prevUrl === "string" && Array.isArray(prevViolationIds);
        const snapshotPayload: Record<string, unknown> = isFullRouteVerify
          ? {
              url: options.url,
              widgetsDiscovered: totalWidgets,
              blockedMutationsCount: blockedMutationsLog.length,
              errorCount: report.summary.errorCount,
              violationIds: currentIds,
              routes: routesMap,
            }
          : hasPrevFullRoute
            ? {
                url: prevUrl,
                ...(prevWidgetsDiscovered !== undefined ? { widgetsDiscovered: prevWidgetsDiscovered } : {}),
                ...(prevBlockedMutations !== undefined ? { blockedMutationsCount: prevBlockedMutations } : {}),
                ...(prevErrorCount !== undefined ? { errorCount: prevErrorCount } : {}),
                violationIds: prevViolationIds,
                routes: routesMap,
              }
            : {
                routes: routesMap,
              };
        deltaScopes[slot] = snapshotScope(deltaKey, deltaScope, currentIds, failedChecks);
        snapshotPayload.deltaScopes = deltaScopes;
        if (failedChecks.length) modalChecks[slot] = failedChecks;
        else delete modalChecks[slot];
        if (Object.keys(modalChecks).length) snapshotPayload.modalChecks = modalChecks;
        writeSnapshot(snapPath, snapshotPayload);
      } catch {
        // non-fatal
      }
    }

    return report;
  }

  async verifyRoutes(
    baseUrl: string,
    routes: readonly string[],
    options?: Omit<VerifyOptions, "url">,
    replay?: RouteReplay
  ): Promise<MultiRouteVerifyReport> {
    const start = performance.now();
    const origin = requireHttpUrl(baseUrl).origin;
    const list = routes.length > 0 ? routes : ["/"];
    const normalizedBase = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
    const entries: MultiRouteVerifyEntry[] = [];
    let routesFailed = 0;
    let totalErrors = 0;
    let totalWarnings = 0;
    let totalWidgetsDiscovered = 0;

    const targets = list.map(rawRoute => {
      const route = rawRoute.trim() || "/";
      const url = requireHttpUrl(route, route.startsWith("/") ? baseUrl : normalizedBase).href;
      if (new URL(url).origin !== origin) throw new Error(`Route must stay on ${origin}: ${route}`);
      return { route, url };
    });
    for (const [index, { route, url }] of targets.entries()) {
      const routeStart = performance.now();
      let report: KikuOracleReport;
      try {
        const saved = replay?.[index];
        report = await this.verify({ ...options, url }, saved?.url === url ? saved : replay && freshReplay);
        entries.push({ route, url, report });
      } catch (error) {
        // A failed visit is local to this route. Invalid configuration and internal errors still surface.
        if (!(error instanceof RouteNavigationError)) throw error;
        report = {
          schemaVersion: "1.0",
          url,
          mode: options?.mode ?? "route",
          durationMs: Number((performance.now() - routeStart).toFixed(2)),
          partial: true,
          partialReasons: ["navigation-aborted"],
          summary: {
            passed: false,
            errorCount: 0,
            warningCount: 0,
            widgetsDiscovered: 0,
            manifestWidgetsExpected: null,
            statesExplored: 0,
            suppressedCount: 0,
            skippedComplexBackgroundCount: 0,
          },
          violations: [],
        };
        entries.push({ route, url, report, error: { message: error.message } });
      }
      if (!report.summary.passed) routesFailed++;
      totalErrors += report.summary.errorCount;
      totalWarnings += report.summary.warningCount;
      totalWidgetsDiscovered += report.summary.widgetsDiscovered;
    }

    const partial = entries.some(entry => entry.report.partial);
    const partialReasons = [...new Set(entries.flatMap(entry => entry.report.partialReasons ?? []))].sort();
    const delta = aggregateMultiRouteDelta(entries);
    return {
      schemaVersion: "1.0",
      baseUrl,
      durationMs: Number((performance.now() - start).toFixed(2)),
      partial,
      ...(partialReasons.length ? { partialReasons } : {}),
      summary: {
        partial,
        passed: routesFailed === 0 && totalErrors === 0,
        routesChecked: entries.length,
        routesFailed,
        totalErrors,
        totalWarnings,
        totalWidgetsDiscovered,
      },
      routes: entries,
      ...(delta ? { delta } : {}),
    };
  }

  async crawlAndVerify(
    entryUrl: string,
    options?: Omit<VerifyOptions, "url"> & {
      readonly maxRoutes?: number;
      readonly seedRoutes?: readonly string[];
    },
    replay?: RouteReplay
  ): Promise<MultiRouteVerifyReport> {
    const start = performance.now();
    const parsedEntry = requireHttpUrl(entryUrl);
    const origin = parsedEntry.origin;
    const normalizedBase = entryUrl.endsWith("/") ? entryUrl : `${entryUrl}/`;
    const maxRoutes = Math.max(1, Math.min(100, options?.maxRoutes ?? 12));
    const { maxRoutes: _mr, seedRoutes, ...verifyOpts } = options ?? {};

    const normalizeRouteKey = (u: URL): string =>
      (u.pathname.replace(/\/index\.html$/i, "/") || "/") + u.search;

    const visited = new Set<string>();
    const queue: Array<{ route: string; url: string }> = [];
    const enqueue = (targetUrl: URL, label?: string) => {
      if (targetUrl.origin !== origin) return;
      const norm = normalizeRouteKey(targetUrl);
      if (visited.has(norm) || visited.size >= maxRoutes) return;
      visited.add(norm);
      queue.push({ route: label ?? norm, url: targetUrl.href });
    };

    enqueue(parsedEntry, normalizeRouteKey(parsedEntry));
    if (seedRoutes) {
      for (const rawSeed of seedRoutes) {
        const trimmed = rawSeed.trim();
        if (!trimmed) continue;
        const resolved = requireHttpUrl(trimmed, trimmed.startsWith("/") ? origin : normalizedBase);
        if (resolved.origin !== origin) {
          throw new Error(`Route must stay on ${origin}: ${rawSeed}`);
        }
        enqueue(resolved, normalizeRouteKey(resolved));
      }
    }

    const entries: MultiRouteVerifyEntry[] = [];
    const byUrl = replay && new Map(replay.map(visit => [visit.url, visit]));
    let routesFailed = 0;
    let totalErrors = 0;
    let totalWarnings = 0;
    let totalWidgetsDiscovered = 0;

    while (queue.length > 0 && entries.length < maxRoutes) {
      const { route, url } = queue.shift()!;
      const routeStart = performance.now();
      let report: KikuOracleReport;
      try {
        report = await this.verify({ ...verifyOpts, url }, byUrl && (byUrl.get(url) ?? freshReplay));
        entries.push({ route, url, report });
      } catch (error) {
        if (!(error instanceof RouteNavigationError)) throw error;
        report = {
          schemaVersion: "1.0",
          url,
          mode: verifyOpts.mode ?? "route",
          durationMs: Number((performance.now() - routeStart).toFixed(2)),
          partial: true,
          partialReasons: ["navigation-aborted"],
          summary: {
            passed: false,
            errorCount: 0,
            warningCount: 0,
            widgetsDiscovered: 0,
            manifestWidgetsExpected: null,
            statesExplored: 0,
            suppressedCount: 0,
            skippedComplexBackgroundCount: 0,
          },
          violations: [],
        };
        entries.push({ route, url, report, error: { message: error.message } });
      }

      if (report.finalUrl) {
        try {
          const landed = new URL(report.finalUrl);
          if (landed.origin === origin) visited.add(normalizeRouteKey(landed));
        } catch {}
      }

      const discovered =
        this.lastDiscoveredLinksByUrl.get(url) ??
        (report.finalUrl ? this.lastDiscoveredLinksByUrl.get(report.finalUrl) : undefined) ??
        [];
      for (const link of discovered) {
        try {
          const nextUrl = new URL(link, origin);
          enqueue(nextUrl);
        } catch {}
      }

      if (!report.summary.passed) routesFailed++;
      totalErrors += report.summary.errorCount;
      totalWarnings += report.summary.warningCount;
      totalWidgetsDiscovered += report.summary.widgetsDiscovered;
    }

    const partial = entries.some((entry) => entry.report.partial);
    const partialReasons = [...new Set(entries.flatMap((entry) => entry.report.partialReasons ?? []))].sort();
    const delta = aggregateMultiRouteDelta(entries);
    return {
      schemaVersion: "1.0",
      baseUrl: entryUrl,
      durationMs: Number((performance.now() - start).toFixed(2)),
      partial,
      ...(partialReasons.length ? { partialReasons } : {}),
      summary: {
        partial,
        passed: routesFailed === 0 && totalErrors === 0,
        routesChecked: entries.length,
        routesFailed,
        totalErrors,
        totalWarnings,
        totalWidgetsDiscovered,
      },
      routes: entries,
      ...(delta ? { delta } : {}),
    };
  }
}

declare global {
  interface Window {
    __kikuBlockWs?: boolean;
    __kikuStartupWorkers?: number;
    __kikuWorkerEntry: (url: string, module: boolean) => Promise<void>;
    __kikuDocumentId?: number;
    __kikuPendingGets?: Map<string, number>;
    __kikuPendingShared?: Set<symbol>;
    __kikuCompletedTasks: number;
    __kikuInputReserveMs?: number;
    __kikuInitialTriggers?: WeakSet<Element>;
    __kikuLostDialog?: () => boolean;
    __kikuStartupWork: (seal: boolean, busy: boolean) => StartupWork;
    __kikuKeyProbeControl?: (action: "start" | "read" | "seal" | "stop") => { scheduled: number; pending: number };
    __kikuCrossTabDirty?: boolean;
    __kikuSpeculativePhase?: boolean;
    __kikuNoteScriptCookie?: (name: string, value: string | null) => Promise<void>;
    __kikuScriptCookieLog?: [string, string | null][];
    __kikuTargetsImpaired?: (index: number) => boolean;
    __kikuClickDelivery?: { target: HTMLElement; pointer: boolean; click: boolean; listener: (event: Event) => void };
    __kikuLastMutationTs?: number;
    __kikuProbe: {
      readLoadState: (seal?: boolean) => PageLoadState;
      hasNewLoad: (baseline: PageLoadState) => boolean;
      waitForNewLoad: (baseline: PageLoadState, maxMs: number) => Promise<void>;
      waitForContrast: (limit: number, scope?: { sel: string; adapter: string; kind: string }) => Promise<boolean>;
      waitUntilSettled: (maxMs?: number) => Promise<{ settled: boolean; waitedMs: number }>;
      scanGeometry: (opts: {
        rootSelector?: string;
        isMobile?: boolean;
        normalTextMin?: number;
        largeTextMin?: number;
        recheckContrast?: boolean;
        contrastOnly?: boolean;
        reflowOnly?: boolean;
        collectComplexCandidates?: boolean;
        mode?: "route" | "component";
        aesthetics?: AestheticsContract;
      }) => {
        findings: RawFinding[];
        suppressedCount: number;
        skippedComplexBackgroundCount: number;
        passedContrast?: string[];
        complexCandidates: ComplexContrastCandidate[];
        antiHackCounts: { ignore: number; allowOverflow: number };
      };
      setComplexTextMask: (ids: string[]) => Promise<null>;
      clearComplexTextMask: () => void;
      rememberDialogs: (trigger: Element, selector?: string) => void;
      discoverWidgets: (rootSelector?: string, targetSelector?: string) => DiscoveredWidgetDto[];
      queryComposed: (selector: string) => Element | null;
      isDeepActive: (selector: string) => boolean;
      inspectReducedMotionPage: () => RawFinding[];
      probeBorderlineShadows: (
        scopeKind: "page" | "escape",
        budgetMs?: number
      ) => Promise<BorderlineShadowSpec[]>;
      resolveBorderlineShadow: (id: number, painted: boolean) => void;
      inspectOpenPanel: (
        triggerSelector: string,
        adapter: string,
        kind: string,
        isMobile: boolean,
        contrastOpts?: { normalTextMin?: number; largeTextMin?: number; recheckContrast?: boolean }
      ) => {
        open: boolean;
        findings: RawFinding[];
        complexCandidates: ComplexContrastCandidate[];
        skippedComplexBackgroundCount: number;
        passedContrast?: string[];
        panelPath?: string[] | null;
        panelSelector: string | null;
        panelRole?: string | null;
        triggerMissing?: boolean;
        controlledModal?: boolean;
        actualModal?: boolean;
        nonModalPopover?: boolean;
        nonModalNativeDialog?: boolean;
        inFlowDisclosure?: boolean;
        guardedPopover?: boolean;
        buttonListbox?: boolean;
        inertListbox?: boolean;
        virtualMenu?: boolean;
        panelTrigger?: string;
        focusInsidePanel: boolean;
        focusableCount: number;
      };
      scanPanelContrast: (
        triggerSelector: string,
        adapter: string,
        kind: string,
        isMobile: boolean,
        contrastOpts?: { normalTextMin?: number; largeTextMin?: number; recheckContrast?: boolean }
      ) => {
        findings: RawFinding[];
        complexCandidates: ComplexContrastCandidate[];
        skippedComplexBackgroundCount: number;
        passedContrast?: string[];
        panelPath?: string[] | null;
      };
      getMenuHighlightState: (
        triggerSelector: string,
        adapter: string,
        kind: string
      ) => { panelFound: boolean; itemCount: number; sig: string };
      getTabSelectionState: (triggerSelector: string) => {
        group: number;
        tabCount: number;
        key: "ArrowRight" | "ArrowDown";
        focused: number;
        onTrigger: boolean;
        members: string;
        selectedSig: string;
      };
      getFallbackCloseSelector: (
        panelSelector: string | null,
        triggerSelector: string
      ) => string | null;
      getReadableSelector: (selector: string | Element) => string;
      focusTrapState: (panelSelector: string) => "inside" | "chrome" | "outside";
      isFocusInside: (panelSelector: string) => boolean;
      isFocusOnTrigger: (triggerSelector: string) => boolean;
      isStillOpen: (triggerSelector: string, adapter: string, kind: string) => boolean;
      rememberEscapePanel: (triggerSelector: string, adapter: string, kind: string, panelSelector: string | null, firstFrames: number, extraFrames: number, budgetMs: number) => { prewarmDpr: number | null };
      escapeObservation: (deliveryWaitMs: number) => Promise<
        { stillOpen: boolean; focusRestored: boolean } | { reason: "escape-observation-timeout" | "escape-key-not-delivered" }
      > | { reason: "escape-observation-timeout" | "escape-key-not-delivered" };
      observeEscapeFocus: (windowMs: number, availableMs: number) => Promise<
        { status: "restored"; elapsedMs: number } | { status: "not-restored" | "timeout" }
      >;
      waitEscapePendingMotion: (availableMs: number) => Promise<void>;
      settleEscapeMotion: (budgetMs: number) => Promise<{
        finding: RawFinding | null;
        stillOpen?: boolean;
        capReason?: "escape-observation-timeout";
      } | null>;
      captureActiveFocusVisual: () => {
        selector: string;
        meta: RawFinding["target"];
        unchanged: boolean;
        lowContrastRing: {
          ringContrastRatio: number;
          required: number;
          ringColor: string;
          adjacentBg: string;
          indicatorKind: string;
        } | null;
        obscured: {
          obscuredBy: string;
          obscurerPosition: string;
          obscurerHeight: number;
          obscurerEdge?: string;
          obscurerInset?: number;
          scrollContainer?: string;
          targetTop: number;
          targetBottom: number;
        } | null;
        scrolled: boolean;
        exposed: boolean;
      } | null;
      listFocusablePreFocus: () => number;
      restoreFocusScroll: () => void;
      listHoverContrastCandidates: (contrastOpts?: {
        normalTextMin?: number;
        largeTextMin?: number;
      }) => Array<{
        id: string;
        selector: string;
        readableSelector: string;
        restState: Array<{ color: string; bg: string }>;
      }>;
      setHoverProbeInstant: (active: boolean) => void;
      evalHoverContrast: (
        hoverId: string,
        restState: Array<{ color: string; bg: string }>,
        contrastOpts?: { normalTextMin?: number; largeTextMin?: number }
      ) => RawFinding | null;
      clearHoverProbeAttrs: () => void;
      watchBlockingOverlays: () => () => boolean;
      snapshotProbeTargets: (selectors: string[]) => (index: number) => boolean;
      discoverTestableForms: (
        isMobile: boolean,
        contrastOpts?: { normalTextMin?: number; largeTextMin?: number }
      ) => Array<{
        id: string;
        formSelector: string;
        submitSelector: string;
        readableSelector: string;
        baselineKeys: string[];
      }>;
      armFormSubmitNavigationBlock: (active: boolean) => void;
      inspectSubmittedForm: (
        formId: string,
        baselineKeys: string[],
        isMobile: boolean,
        contrastOpts?: { normalTextMin?: number; largeTextMin?: number }
      ) => {
        findings: RawFinding[];
        complexCandidates: ComplexContrastCandidate[];
        skippedComplexBackgroundCount: number;
      };
      clearFormProbeState: () => void;
      getSwitchCheckedState: (selector: string) => { disabled: boolean; checked: string } | null;
      discoverTestableTooltips: () => Array<{
        id: string;
        triggerSelector: string;
        readableTrigger: string;
        tooltipSelector: string | null;
        sourceHint: string | null;
        restDomSig: string;
      }>;
      isTooltipDomMutated: (triggerSelector: string, restDomSig: string) => boolean;
      clearTooltipProbeState: () => void;
      collectSameOriginLinks: () => string[];
      mountEvidenceHighlight: (selector: string) => boolean;
      clearEvidenceHighlight: () => void;
    };
  }
}

export type { BrowserEngine, MultiRouteVerifyEntry, MultiRouteVerifyReport } from "./types.ts";
export { compareCssParity, generateParityReportHtml, type CssParityDiff, type CssParityOptions, type CssParityReport } from "./parity.ts";
