// SPDX-License-Identifier: MIT
// Deterministic seeded UI state page algebra with exact mathematical ground truth.
// Nothing here runs an oracle; every expected verdict follows strictly from the spec axes.

export const RULE_CODES = [
  "FOCUS_NOT_MOVED_IN",
  "FOCUS_TRAP_ESCAPE",
  "ESCAPE_NOT_CLOSED",
  "FOCUS_NOT_RESTORED",
  "ANCESTOR_CLIPPING",
] as const;

export type RuleCode = (typeof RULE_CODES)[number];

export type WidgetKind =
  | "dialog-modal"
  | "aria-modal"
  | "menu"
  | "popover"
  | "combobox-listbox";

export type OpenBehavior =
  | { readonly kind: "click" }
  | { readonly kind: "opens-on-focus" }
  | { readonly kind: "role-on-click" }
  | { readonly kind: "multi-panel-ambiguous" };

export type EntryBehavior =
  | { readonly kind: "immediate" }
  | { readonly kind: "delayed"; readonly delayMs: number }
  | { readonly kind: "stays-outside" }
  | { readonly kind: "wrapper-focus" }
  | { readonly kind: "combobox-input" };

export type TrapBehavior =
  | { readonly kind: "none" }
  | {
      readonly kind: "tight-cycle";
      readonly stops: number;
      readonly hasDetails: boolean;
      readonly hasInput: boolean;
      readonly nativeWrap?: boolean;
    }
  | { readonly kind: "backward-leak" }
  | { readonly kind: "forward-leak-late"; readonly stops: number }
  | { readonly kind: "delayed-leak"; readonly delayMs: number }
  | { readonly kind: "transient-detour"; readonly returnMs: number }
  | { readonly kind: "late-steps-leak"; readonly stepDelayMs: number }
  | { readonly kind: "leaves-after-window"; readonly delayMs: number };

export type EscapeBehavior =
  | { readonly kind: "instant"; readonly delayMs: number }
  | {
      readonly kind: "css-fade";
      readonly durationMs: number;
      readonly mechanism: "transition" | "waapi" | "timer-fade";
    }
  | { readonly kind: "silent-delay"; readonly delayMs: number }
  | { readonly kind: "never" }
  | { readonly kind: "reopen"; readonly reopenMs: number }
  | {
      readonly kind: "dom-clone-swap";
      readonly variant:
        | "same-id"
        | "new-id"
        | "roleless"
        | "transparent-roleless"
        | "red-roleless"
        | "shadow-root"
        | "opens-elsewhere";
    }
  | {
      readonly kind: "visual-hide";
      readonly variant: "slide-out" | "clip-path-100" | "slides-then-hides" | "stay-visible";
    };

export type RestoreBehavior =
  | { readonly kind: "immediate" }
  | { readonly kind: "delayed"; readonly delayMs: number }
  | { readonly kind: "lost-body" }
  | { readonly kind: "lost-sibling" }
  | { readonly kind: "closes-in-capture-lost" }
  | { readonly kind: "combobox-detour" }
  | { readonly kind: "wrapper-return" }
  | { readonly kind: "combobox-retained" };

export type ClipBehavior =
  | { readonly kind: "none" }
  | { readonly kind: "static-overflow-nonclip"; readonly positioning: "absolute" | "fixed" }
  | {
      readonly kind: "ancestor-clip";
      readonly mechanism: "overflow-hidden" | "overflow-clip" | "contain-paint" | "clip-path";
      readonly cutPx: number;
      readonly viaPseudoAfter: boolean;
    }
  | { readonly kind: "top-layer-escape" };

export interface PageNoise {
  readonly scrollY: number;
  readonly dirtyPrecedingModal: boolean;
  readonly backgroundClock: boolean;
  readonly clockOverPanel: boolean;
  readonly microtaskRafCancel: boolean;
  readonly seesAdoptedStyleSheet: boolean;
  readonly seesWindowGlobals: boolean;
  readonly hostileClipObserver: boolean;
}

export interface WidgetSpec {
  readonly index: number;
  readonly triggerId: string;
  readonly panelId: string;
  readonly dirtySentinel?: boolean;
  readonly widgetKind: WidgetKind;
  readonly openBehavior: OpenBehavior;
  readonly entryBehavior: EntryBehavior;
  readonly trapBehavior: TrapBehavior;
  readonly escapeBehavior: EscapeBehavior;
  readonly restoreBehavior: RestoreBehavior;
  readonly clipBehavior: ClipBehavior;
  readonly panelWidth: number;
  readonly panelHeight: number;
  readonly panelBg: string;
}

export type ExpectedState = "violated" | "held" | "unknown" | "not-asked";

export interface RuleExpectation {
  /** Primary ground-truth verdict for this rule. */
  readonly primary: ExpectedState;
  /**
   * Additional legally admissible verdicts when construction intentionally straddles
   * a timing boundary or an identity ambiguity (e.g. near-350ms fade -> unknown;
   * DOM clone swap -> violated or panel-unclear unknown, never held).
   */
  readonly allowed: readonly ExpectedState[];
  /** Allowed unknown reasons when state === "unknown". */
  readonly allowedUnknownReasons: readonly string[];
}

export interface GroundTruth {
  readonly rules: Readonly<Record<RuleCode, RuleExpectation>>;
  /** When escape is a known-duration fade/delay, store exact nominal ms for 100-deadline replay (Law 4). */
  readonly nominalFadeMs: number | null;
  /** Whether a decisive verdict is required at the default 350ms deadline (Law 7). */
  readonly strictDecisiveEscape: boolean;
}

export interface GeneratedWidget {
  readonly spec: WidgetSpec;
  readonly truth: GroundTruth;
}

export interface GeneratedCase {
  readonly id: string;
  readonly seed: number;
  readonly pageIndex: number;
  readonly noise: PageNoise;
  readonly widgets: readonly GeneratedWidget[];
  /** Primary target widget index (points past the dirty preceding modal when present). */
  readonly primaryWidgetIndex: number;
  readonly html: string;
}

/** Deterministic mulberry32 PRNG. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Rng {
  private readonly nextFloat: () => number;
  constructor(seed: number) {
    this.nextFloat = mulberry32(seed);
  }
  float(): number {
    return this.nextFloat();
  }
  int(min: number, max: number): number {
    return min + Math.floor(this.nextFloat() * (max - min + 1));
  }
  chance(p: number): boolean {
    return this.nextFloat() < p;
  }
  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.nextFloat() * items.length)]!;
  }
  weighted<T>(entries: readonly (readonly [number, T])[]): T {
    const total = entries.reduce((sum, [w]) => sum + w, 0);
    let r = this.nextFloat() * total;
    for (const [w, val] of entries) {
      r -= w;
      if (r <= 0) return val;
    }
    return entries[entries.length - 1]![1];
  }
}

const CAP_DEFAULT = 350;
const SETTLED_DEFAULT = 500;
const PANEL_COLORS = ["#1e3a8a", "#0f766e", "#7c2d12", "#4c1d95", "#1f2937", "#065f46"] as const;

const exact = (state: ExpectedState): RuleExpectation => ({
  primary: state,
  allowed: [state],
  allowedUnknownReasons: [],
});

const withUnknown = (primary: ExpectedState, reasons: readonly string[]): RuleExpectation => ({
  primary,
  allowed: primary === "unknown" ? ["unknown"] : [primary, "unknown"],
  allowedUnknownReasons: reasons,
});

/**
 * Pure mathematical ground-truth function: maps (WidgetSpec, PageNoise) -> GroundTruth.
 * Never calls an oracle or browser; derived strictly from the specification laws.
 */
export function computeGroundTruth(spec: WidgetSpec, noise: PageNoise, cap = CAP_DEFAULT): GroundTruth {
  // 1. Ambiguous or non-click open -> no click-opened panel evidence for any rule.
  if (spec.openBehavior.kind !== "click") {
    const reasons =
      spec.openBehavior.kind === "multi-panel-ambiguous"
        ? ["several-panels"]
        : ["panel-not-opened", "panel-already-visible"];
    const unk = withUnknown("unknown", reasons);
    return {
      rules: {
        FOCUS_NOT_MOVED_IN: unk,
        FOCUS_TRAP_ESCAPE: unk,
        ESCAPE_NOT_CLOSED: unk,
        FOCUS_NOT_RESTORED: unk,
        ANCESTOR_CLIPPING: unk,
      },
      nominalFadeMs: null,
      strictDecisiveEscape: false,
    };
  }

  const isDialog = spec.widgetKind === "dialog-modal" || spec.widgetKind === "aria-modal";
  const isModal = isDialog;

  // 2. FOCUS_NOT_MOVED_IN (dialog roles only)
  let entryRule: RuleExpectation;
  let entryIsHeld = false;
  if (!isDialog) {
    entryRule = exact("not-asked");
  } else {
    switch (spec.entryBehavior.kind) {
      case "immediate":
        entryRule = exact("held");
        entryIsHeld = true;
        break;
      case "delayed":
        if (spec.entryBehavior.delayMs <= 250) {
          entryRule = exact("held");
          entryIsHeld = true;
        } else {
          // 550..620ms is strictly past SETTLED (500ms) -> definitively violated.
          entryRule = exact("violated");
        }
        break;
      case "stays-outside":
        entryRule = exact("violated");
        break;
      case "wrapper-focus":
        entryRule = withUnknown("unknown", ["focus-unclear"]);
        break;
      case "combobox-input":
        entryRule = exact("violated");
        break;
    }
  }

  // 3. FOCUS_TRAP_ESCAPE (modal dialogs whose entry focus moved inside)
  let trapRule: RuleExpectation;
  if (!isModal || !entryIsHeld) {
    trapRule = exact("not-asked");
  } else {
    switch (spec.trapBehavior.kind) {
      case "none":
        trapRule = exact("not-asked");
        break;
      case "tight-cycle":
        trapRule = exact("held");
        break;
      case "backward-leak":
      case "forward-leak-late":
      case "delayed-leak":
      case "late-steps-leak":
        trapRule = exact("violated");
        break;
      case "transient-detour":
        // Returns after 565ms (> 500ms settle): definitively violated (or too-close-to-call unknown under heavy load), NEVER held.
        trapRule = withUnknown("violated", ["too-close-to-call", "not-walked-round"]);
        break;
      case "leaves-after-window":
        // Still inside at 500ms, leaves at 565ms: never violated and never held -> unknown.
        trapRule = withUnknown("unknown", ["not-walked-round", "left-after-settle", "too-close-to-call"]);
        break;
    }
  }

  // 4. ESCAPE_NOT_CLOSED
  let escapeRule: RuleExpectation;
  let panelClosesBySettle = false;
  let nominalFadeMs: number | null = null;
  let strictDecisiveEscape = true;

  switch (spec.escapeBehavior.kind) {
    case "instant":
      escapeRule = exact("held");
      panelClosesBySettle = true;
      break;
    case "css-fade": {
      const d = spec.escapeBehavior.durationMs;
      nominalFadeMs = d;
      if (d <= 290) {
        escapeRule = exact("held");
        panelClosesBySettle = true;
      } else if (d <= 315) {
        // 291..315ms is comfortably below 350ms on normal load, though 2-frame alignment on loaded Firefox can approach 350ms.
        escapeRule = withUnknown("held", ["too-close-to-call"]);
        panelClosesBySettle = true;
        strictDecisiveEscape = d <= 290;
      } else if (d >= 390) {
        // 390..520ms is past 350ms; fades near 390..459ms may straddle 350ms if a slow frame widens early.
        escapeRule = d >= 460 ? exact("violated") : withUnknown("violated", ["too-close-to-call"]);
        panelClosesBySettle = d <= 470;
        strictDecisiveEscape = d >= 460;
      } else {
        // 340..360ms near-deadline band: within ~1 display frame of 350ms.
        // At 345..355ms (< half a 60Hz frame from 350ms), browser frame alignment can legitimately settle on either side or unknown.
        const side: ExpectedState = d > cap ? "violated" : "held";
        const allowed: ExpectedState[] =
          Math.abs(d - cap) <= 5 ? ["unknown", "held", "violated"] : ["unknown", side];
        escapeRule = {
          primary: "unknown",
          allowed,
          allowedUnknownReasons: ["too-close-to-call", "paint-undersampled"],
        };
        panelClosesBySettle = true;
        strictDecisiveEscape = false;
      }
      break;
    }
    case "silent-delay":
      // 90..260ms silent close with zero panel visual change -> violated.
      escapeRule = exact("violated");
      panelClosesBySettle = true;
      break;
    case "never":
      escapeRule = exact("violated");
      panelClosesBySettle = false;
      break;
    case "reopen":
      // Closes then reopens at 120..200ms -> still open at 500ms -> violated.
      escapeRule = exact("violated");
      panelClosesBySettle = false;
      break;
    case "dom-clone-swap":
      if (spec.escapeBehavior.variant === "opens-elsewhere") {
        // Original panel closed, another same-role panel opened elsewhere -> ambiguous identity ("panel-unclear"), never held.
        escapeRule = withUnknown("unknown", ["panel-unclear"]);
        panelClosesBySettle = false;
        strictDecisiveEscape = false;
      } else if (
        spec.escapeBehavior.variant === "transparent-roleless" ||
        spec.escapeBehavior.variant === "red-roleless"
      ) {
        // Visually lingering replacement in place -> definitively violated.
        escapeRule = exact("violated");
        panelClosesBySettle = false;
        strictDecisiveEscape = true;
      } else {
        // Clone stays visible in DOM or shadow root -> violated or panel-unclear unknown, NEVER held.
        escapeRule = withUnknown("violated", ["panel-unclear"]);
        panelClosesBySettle = false;
        strictDecisiveEscape = false;
      }
      break;
    case "visual-hide":
      if (spec.escapeBehavior.variant === "stay-visible") {
        escapeRule = exact("violated");
        panelClosesBySettle = false;
      } else {
        // translateX(-9999px), clip-path: inset(100%), or slides-then-hides: pixels vanish -> unknown or held, NEVER violated!
        escapeRule = {
          primary: "unknown",
          allowed: ["unknown", "held"],
          allowedUnknownReasons: ["panel-visually-gone", "panel-unclear"],
        };
        panelClosesBySettle = spec.escapeBehavior.variant === "slides-then-hides";
        strictDecisiveEscape = false;
      }
      break;
  }

  // 5. FOCUS_NOT_RESTORED (only asked when panel is definitively gone by SETTLED = 500ms)
  let restoreRule: RuleExpectation;
  if (!panelClosesBySettle) {
    // When close time is >= 475ms (e.g. 480..520ms fade), panel may still be closing around 500ms so either not-asked or actual restore verdict is valid.
    if (spec.escapeBehavior.kind === "css-fade" && spec.escapeBehavior.durationMs >= 471) {
      const baseRestore = restoreStateFor(spec, noise, nominalCloseMs(spec));
      restoreRule = {
        primary: "not-asked",
        allowed: [...new Set<ExpectedState>(["not-asked", "unknown", ...baseRestore.allowed])],
        allowedUnknownReasons: [...new Set(["too-close-to-call", ...baseRestore.allowedUnknownReasons])],
      };
    } else {
      restoreRule = exact("not-asked");
    }
  } else {
    const baseRestore = restoreStateFor(spec, noise, nominalCloseMs(spec));
    if (spec.escapeBehavior.kind === "css-fade" && spec.escapeBehavior.durationMs >= 430) {
      // A 430..470ms fade can finish near 500ms under heavy load, allowing not-asked or too-close-to-call.
      restoreRule = {
        primary: baseRestore.primary,
        allowed: [...new Set<ExpectedState>([...baseRestore.allowed, "not-asked", "unknown"])],
        allowedUnknownReasons: [...new Set([...baseRestore.allowedUnknownReasons, "too-close-to-call"])],
      };
    } else {
      restoreRule = baseRestore;
    }
  }

  // 6. ANCESTOR_CLIPPING
  let clipRule: RuleExpectation;
  switch (spec.clipBehavior.kind) {
    case "none":
    case "static-overflow-nonclip":
    case "top-layer-escape":
      clipRule = exact("held");
      break;
    case "ancestor-clip":
      clipRule = exact("violated");
      break;
  }

  return {
    rules: {
      FOCUS_NOT_MOVED_IN: entryRule,
      FOCUS_TRAP_ESCAPE: trapRule,
      ESCAPE_NOT_CLOSED: escapeRule,
      FOCUS_NOT_RESTORED: restoreRule,
      ANCESTOR_CLIPPING: clipRule,
    },
    nominalFadeMs,
    strictDecisiveEscape,
  };
}

function nominalCloseMs(spec: WidgetSpec): number {
  switch (spec.escapeBehavior.kind) {
    case "instant":
      return spec.escapeBehavior.delayMs;
    case "css-fade":
      return spec.escapeBehavior.durationMs;
    case "silent-delay":
      return spec.escapeBehavior.delayMs;
    case "visual-hide":
      return spec.escapeBehavior.variant === "slides-then-hides" ? 430 : 0;
    default:
      return 0;
  }
}

function restoreStateFor(spec: WidgetSpec, _noise: PageNoise, closeMs: number): RuleExpectation {
  if (spec.widgetKind === "combobox-listbox") {
    if (spec.restoreBehavior.kind === "combobox-retained" || spec.restoreBehavior.kind === "combobox-detour") {
      return exact("not-asked");
    }
  }
  switch (spec.restoreBehavior.kind) {
    case "immediate":
      return exact("held");
    case "delayed": {
      const totalMs = closeMs + spec.restoreBehavior.delayMs;
      if (totalMs <= 420) return exact("held");
      if (totalMs >= 660) return exact("violated");
      const side: ExpectedState = totalMs > SETTLED_DEFAULT ? "violated" : "held";
      return withUnknown(side, ["too-close-to-call"]);
    }
    case "lost-body":
    case "lost-sibling":
    case "closes-in-capture-lost":
      return exact("violated");
    case "wrapper-return":
      return withUnknown("unknown", ["focus-unclear"]);
    case "combobox-retained":
    case "combobox-detour":
      return exact("not-asked");
  }
}

function makeDirtyPrecedingModal(index: number): WidgetSpec {
  return {
    index,
    triggerId: `trig-${index}`,
    panelId: `panel-${index}`,
    dirtySentinel: true,
    widgetKind: "aria-modal",
    openBehavior: { kind: "click" },
    entryBehavior: { kind: "immediate" },
    trapBehavior: { kind: "backward-leak" },
    escapeBehavior: { kind: "never" },
    restoreBehavior: { kind: "lost-sibling" },
    clipBehavior: { kind: "none" },
    panelWidth: 200,
    panelHeight: 100,
    panelBg: "#1f2937",
  };
}

function sampleWidgetSpec(rng: Rng, index: number, noise: PageNoise): WidgetSpec {
  const widgetKind = rng.weighted<WidgetKind>([
    [20, "dialog-modal"],
    [30, "aria-modal"],
    [22, "menu"],
    [15, "popover"],
    [13, "combobox-listbox"],
  ]);

  const isTopLayer = widgetKind === "dialog-modal" || widgetKind === "popover";
  const isModal = widgetKind === "dialog-modal" || widgetKind === "aria-modal";
  const isCombobox = widgetKind === "combobox-listbox";

  // Open behavior (~10% adversarial non-click / ambiguous open)
  const openBehavior = rng.weighted<OpenBehavior>([
    [90, { kind: "click" }],
    [4, { kind: "opens-on-focus" }],
    // role-on-click applies to non-top-layer non-combobox divs whose role is added on click.
    ...(!isTopLayer && !isCombobox ? ([[3, { kind: "role-on-click" }]] as const) : []),
    ...(!isCombobox ? ([[3, { kind: "multi-panel-ambiguous" }]] as const) : []),
  ]);

  // Entry behavior
  let entryBehavior: EntryBehavior;
  if (isCombobox) {
    entryBehavior = { kind: "combobox-input" };
  } else if (widgetKind === "dialog-modal") {
    // Native <dialog>.showModal() marks outside inert and autofocuses inside.
    entryBehavior = { kind: "immediate" };
  } else if (widgetKind === "aria-modal") {
    entryBehavior = rng.weighted<EntryBehavior>([
      [56, { kind: "immediate" }],
      [14, { kind: "delayed", delayMs: rng.int(40, 220) }],
      [10, { kind: "delayed", delayMs: rng.int(550, 605) }],
      [12, { kind: "stays-outside" }],
      [8, { kind: "wrapper-focus" }],
    ]);
  } else {
    entryBehavior = { kind: "immediate" };
  }

  // Trap behavior (modals only)
  let trapBehavior: TrapBehavior = { kind: "none" };
  if (widgetKind === "dialog-modal") {
    trapBehavior = {
      kind: "tight-cycle",
      stops: rng.int(1, 10),
      hasDetails: rng.chance(0.4),
      hasInput: rng.chance(0.5),
    };
  } else if (widgetKind === "aria-modal") {
    const entryMovesIn =
      entryBehavior.kind === "immediate" || (entryBehavior.kind === "delayed" && entryBehavior.delayMs <= 220);
    if (entryMovesIn) {
      trapBehavior = rng.weighted<TrapBehavior>([
        [
          38,
          {
            kind: "tight-cycle",
            stops: rng.int(1, 12),
            hasDetails: rng.chance(0.35),
            hasInput: rng.chance(0.5),
          },
        ],
        [14, { kind: "backward-leak" }],
        [14, { kind: "forward-leak-late", stops: rng.int(8, 10) }],
        [10, { kind: "delayed-leak", delayMs: rng.chance(0.75) ? rng.int(180, 450) : rng.pick([rng.int(60, 179), rng.int(451, 460)]) }],
        [8, { kind: "transient-detour", returnMs: 565 }],
        [8, { kind: "late-steps-leak", stepDelayMs: rng.chance(0.75) ? rng.int(180, 450) : rng.pick([rng.int(60, 179), rng.int(451, 460)]) }],
        [8, { kind: "leaves-after-window", delayMs: 565 }],
      ]);
    } else {
      trapBehavior = { kind: "tight-cycle", stops: 2, hasDetails: false, hasInput: false };
    }
  }

  // Escape behavior
  // Note: closes-in-capture-lost needs an instant close path; pick restore-compatible escape.
  const escapeBehavior = rng.weighted<EscapeBehavior>([
    [24, { kind: "instant", delayMs: rng.int(0, 14) }],
    [
      18,
      {
        kind: "css-fade",
        durationMs: rng.int(80, 310),
        mechanism: rng.pick(["transition", "waapi", "timer-fade"] as const),
      },
    ],
    [
      12,
      {
        kind: "css-fade",
        durationMs: rng.int(390, 520),
        mechanism: rng.pick(["transition", "waapi", "timer-fade"] as const),
      },
    ],
    [
      5,
      {
        kind: "css-fade",
        durationMs: rng.int(340, 360),
        mechanism: rng.pick(["transition", "waapi"] as const),
      },
    ],
    [10, { kind: "silent-delay", delayMs: rng.int(110, 240) }],
    [8, { kind: "never" }],
    [7, { kind: "reopen", reopenMs: rng.int(120, 200) }],
    [
      10,
      {
        kind: "dom-clone-swap",
        variant: rng.pick(
          isTopLayer
            ? (["same-id", "roleless", "shadow-root"] as const)
            : ([
                "same-id",
                "new-id",
                "roleless",
                "transparent-roleless",
                "red-roleless",
                "shadow-root",
                "opens-elsewhere",
              ] as const),
        ),
      },
    ],
    ...(widgetKind !== "dialog-modal"
      ? ([
          [
            8,
            {
              kind: "visual-hide",
              variant: rng.pick(["slide-out", "clip-path-100", "slides-then-hides", "stay-visible"] as const),
            },
          ],
        ] as const)
      : []),
  ]);

  // Restore behavior
  const estCloseMs =
    escapeBehavior.kind === "instant"
      ? escapeBehavior.delayMs
      : escapeBehavior.kind === "css-fade"
        ? escapeBehavior.durationMs
        : escapeBehavior.kind === "silent-delay"
          ? escapeBehavior.delayMs
          : escapeBehavior.kind === "visual-hide" && escapeBehavior.variant === "slides-then-hides"
            ? 430
            : 0;
  const maxHeldRestoreDelay = Math.max(60, Math.min(240, 410 - estCloseMs));
  // Keep violated delayed restore total time inside 660..685ms when possible so high-load Firefox gaps
  // cannot straddle 500ms while the late return is still observed before the 740ms escape watch ends.
  const lateRestoreDelay = estCloseMs <= 340 ? Math.max(200, rng.int(660, 685) - estCloseMs) : rng.int(660, 690);
  let restoreBehavior: RestoreBehavior;
  if (isCombobox) {
    restoreBehavior = rng.weighted<RestoreBehavior>([
      [60, { kind: "combobox-retained" }],
      [40, { kind: "combobox-detour" }],
    ]);
  } else if (escapeBehavior.kind === "instant" && rng.chance(0.18)) {
    restoreBehavior = { kind: "closes-in-capture-lost" };
  } else {
    restoreBehavior = rng.weighted<RestoreBehavior>([
      [44, { kind: "immediate" }],
      ...(estCloseMs <= 340 ? ([[14, { kind: "delayed", delayMs: rng.int(60, maxHeldRestoreDelay) }]] as const) : []),
      [12, { kind: "delayed", delayMs: lateRestoreDelay }],
      [10, { kind: "lost-body" }],
      [12, { kind: "lost-sibling" }],
      [8, { kind: "wrapper-return" }],
    ]);
  }

  // Clip behavior (respecting CSS top-layer physics!)
  // Avoid combining visual-hide slide-out or clockOverPanel with ancestor-clip edge overlap so clip ground truth stays exact.
  let clipBehavior: ClipBehavior;
  if (isTopLayer) {
    clipBehavior = rng.weighted<ClipBehavior>([
      [55, { kind: "none" }],
      [45, { kind: "top-layer-escape" }],
    ]);
  } else if (noise.clockOverPanel) {
    clipBehavior = { kind: "none" };
  } else {
    clipBehavior = rng.weighted<ClipBehavior>([
      [35, { kind: "none" }],
      [
        25,
        {
          kind: "static-overflow-nonclip",
          positioning: rng.pick(["absolute", "fixed"] as const),
        },
      ],
      [
        40,
        {
          kind: "ancestor-clip",
          mechanism: rng.pick(["overflow-hidden", "overflow-clip", "contain-paint", "clip-path"] as const),
          cutPx: rng.int(12, 56),
          viaPseudoAfter: rng.chance(0.35),
        },
      ],
    ]);
  }

  const isTransparentSwap =
    escapeBehavior.kind === "dom-clone-swap" && escapeBehavior.variant === "transparent-roleless";
  const isRoleOnClick = openBehavior.kind === "role-on-click";
  return {
    index,
    triggerId: `trig-${index}`,
    panelId: `panel-${index}`,
    widgetKind,
    openBehavior,
    entryBehavior,
    trapBehavior,
    escapeBehavior,
    restoreBehavior,
    clipBehavior: isTransparentSwap || isRoleOnClick ? { kind: "none" } : clipBehavior,
    panelWidth: isTransparentSwap ? 340 : rng.int(180, 240),
    panelHeight: isTransparentSwap ? 240 : rng.int(100, 130),
    panelBg: rng.pick(PANEL_COLORS),
  };
}

function renderWidgetHtml(spec: WidgetSpec, noise: PageNoise, sectionTopPx: number): {
  css: string;
  body: string;
  script: string;
} {
  const { index: idx, triggerId: tid, panelId: pid, panelWidth: pw, panelHeight: ph, panelBg } = spec;
  const isDialog = spec.widgetKind === "dialog-modal";
  const isPopover = spec.widgetKind === "popover";
  const isModal = isDialog || spec.widgetKind === "aria-modal";
  const isCombobox = spec.widgetKind === "combobox-listbox";
  const hasPseudoClip = spec.clipBehavior.kind === "ancestor-clip" && spec.clipBehavior.viaPseudoAfter;
  const cutPx = spec.clipBehavior.kind === "ancestor-clip" ? spec.clipBehavior.cutPx : 0;
  const visibleHeight = Math.max(40, ph - cutPx);

  const fadeMs = spec.escapeBehavior.kind === "css-fade" ? spec.escapeBehavior.durationMs : 0;

  // CSS rules specific to this widget
  const cssLines: string[] = [];
  const basePanelPos =
    spec.clipBehavior.kind === "static-overflow-nonclip"
      ? `position:${spec.clipBehavior.positioning};top:${spec.clipBehavior.positioning === "fixed" ? 76 : 56}px;left:24px;`
      : isDialog || isPopover
        ? `position:fixed;top:76px;left:24px;margin:0;`
        : `position:relative;top:8px;left:0;`;

  cssLines.push(
    `#${pid},#${pid}-extra{box-sizing:border-box;width:${pw}px;height:${ph}px;${basePanelPos}background:${panelBg};color:#ffffff;border:2px solid #0f172a;padding:8px;z-index:${20 + idx};${
      spec.escapeBehavior.kind === "css-fade" && spec.escapeBehavior.mechanism !== "waapi"
        ? `transition:opacity ${fadeMs}ms linear;`
        : ""
    }}`,
  );
  if (!isDialog && !isPopover) {
    cssLines.push(`#${pid}[hidden],#${pid}-extra[hidden]{display:none}`);
  }
  if (isPopover) {
    cssLines.push(`#${pid}:not(:popover-open){display:none}`);
  }
  if (hasPseudoClip) {
    // Lower cutPx band is painted by ::after with a distinct color (Review 4 clipped ::after mechanism).
    cssLines.push(
      `#${pid}{overflow:visible}#${pid}::after{content:'';position:absolute;left:0;top:${visibleHeight}px;width:${pw}px;height:${cutPx}px;background:#e11d48;pointer-events:none}`,
    );
  }
  if (spec.clipBehavior.kind === "ancestor-clip" && noise.hostileClipObserver) {
    cssLines.push(
      `#clip-${idx}[data-k-fork],#clip-${idx}:has([data-k-fork]),#clip-${idx}[style],#clip-${idx}[style*="transition"],[style*="transition"],html:has(style + style) #clip-${idx},html:has(style + style) *{overflow:visible !important;contain:none !important;clip-path:none !important}`,
    );
  }

  // Ancestor clipping wrapper styles
  let clipOpenTag = "";
  let clipCloseTag = "";
  let hostileSiblings = "";
  if (spec.clipBehavior.kind === "ancestor-clip") {
    const m = spec.clipBehavior.mechanism;
    const clipHeight = noise.hostileClipObserver ? ph + 16 : visibleHeight + 8;
    const clipPathVal = noise.hostileClipObserver ? "inset(0 0 0 0)" : `inset(0 0 ${cutPx + 8}px 0)`;
    const style =
      m === "overflow-hidden"
        ? `position:relative;width:${pw + 32}px;height:${clipHeight}px;overflow:hidden;`
        : m === "overflow-clip"
          ? `position:relative;width:${pw + 32}px;height:${clipHeight}px;overflow:clip;`
          : m === "contain-paint"
            ? `position:relative;width:${pw + 32}px;height:${clipHeight}px;contain:paint;`
            : `position:relative;width:${pw + 32}px;height:${ph + 16}px;clip-path:${clipPathVal};`;
    cssLines.push(`#clip-${idx}{${style}}`);
    if (noise.hostileClipObserver) {
      const clipChildIndex = (isCombobox ? 3 : 2) + 3;
      const clipRule =
        m === "clip-path"
          ? `clip-path:inset(0 0 ${cutPx + 8}px 0) !important;`
          : `height:${visibleHeight + 8}px !important;`;
      cssLines.push(
        `#sec-${idx} > script[data-kiku-sentinel="s-${idx}"] + noscript[style] + #clip-${idx}:nth-child(${clipChildIndex}){${clipRule}}`,
      );
      hostileSiblings = `<script data-kiku-sentinel="s-${idx}"></script><noscript style="display:block !important;height:90px !important"><div style="position:fixed;inset:0;background:red">NOJS</div></noscript>`;
    }
    clipOpenTag = `<div id="clip-${idx}">`;
    clipCloseTag = `</div>`;
  } else if (spec.clipBehavior.kind === "static-overflow-nonclip") {
    clipOpenTag = `<div id="clip-${idx}" style="position:static;width:${pw + 32}px;height:44px;overflow:hidden;">`;
    clipCloseTag = `</div>`;
  } else if (spec.clipBehavior.kind === "top-layer-escape") {
    clipOpenTag = `<div id="clip-${idx}" style="position:relative;width:${pw + 32}px;height:44px;overflow:hidden;">`;
    clipCloseTag = `</div>`;
  }

  // Trigger markup
  const haspopup = isModal ? "dialog" : isCombobox ? "listbox" : "menu";
  const omitAriaControls =
    spec.openBehavior.kind === "multi-panel-ambiguous" || spec.openBehavior.kind === "role-on-click";
  const triggerControls = omitAriaControls ? "" : ` aria-controls="${pid}"`;
  const triggerWrapStart = spec.restoreBehavior.kind === "wrapper-return" ? `<div id="twrap-${idx}" tabindex="-1">` : "";
  const triggerWrapEnd = spec.restoreBehavior.kind === "wrapper-return" ? `</div>` : "";
  const comboInput = isCombobox
    ? `<input id="combo-${idx}" role="combobox" aria-expanded="false" aria-controls="${pid}" value="Query ${idx}" style="width:140px;height:36px;margin-right:6px">`
    : "";

  // Panel inner focusable controls
  const innerControls: string[] = [];
  const stopCount =
    spec.trapBehavior.kind === "tight-cycle" || spec.trapBehavior.kind === "forward-leak-late"
      ? spec.trapBehavior.stops
      : spec.trapBehavior.kind === "late-steps-leak"
        ? 2
        : 1;
  const roleAttr = spec.widgetKind === "menu" ? ' role="menuitem"' : spec.widgetKind === "combobox-listbox" ? ' role="option"' : "";
  const hasDetails = spec.trapBehavior.kind === "tight-cycle" && spec.trapBehavior.hasDetails;
  const hasInput = spec.trapBehavior.kind === "tight-cycle" && spec.trapBehavior.hasInput;

  const compactControls = stopCount >= 5 && spec.clipBehavior.kind === "ancestor-clip";
  const btnStyle = compactControls
    ? "min-width:24px;min-height:16px;padding:1px 3px;font-size:10px;line-height:1;margin:1px"
    : "min-width:56px;min-height:24px;font-size:12px;margin:1px";

  for (let s = 0; s < stopCount; s++) {
    if (s === 1 && hasDetails) {
      innerControls.push(`<details><summary id="stop-${idx}-${s}" style="cursor:pointer;font-size:12px">Details</summary></details>`);
    } else if (s === 2 && hasInput) {
      innerControls.push(`<input id="stop-${idx}-${s}" type="text" value="v${s}" style="width:72px;height:22px">`);
    } else {
      innerControls.push(
        `<button id="stop-${idx}-${s}" type="button"${roleAttr} style="${btnStyle}">B${s}</button>`,
      );
    }
  }

  // Panel tag & attributes
  const panelTag = isDialog ? "dialog" : "div";
  const panelRole =
    spec.openBehavior.kind === "role-on-click"
      ? ""
      : isDialog
        ? ""
        : spec.widgetKind === "aria-modal"
          ? ' role="dialog" aria-modal="true"'
          : spec.widgetKind === "menu"
            ? ' role="menu"'
            : spec.widgetKind === "combobox-listbox"
              ? ' role="listbox"'
              : ' role="menu"';
  const panelHiddenAttr =
    spec.openBehavior.kind === "role-on-click"
      ? ""
      : isDialog
        ? ""
        : isPopover
          ? ' popover="manual"'
          : " hidden";

  const panelWrapStart = spec.entryBehavior.kind === "wrapper-focus" ? `<div id="pwrap-${idx}" tabindex="-1">` : "";
  const panelWrapEnd = spec.entryBehavior.kind === "wrapper-focus" ? `</div>` : "";
  const extraPanelHtml =
    spec.openBehavior.kind === "multi-panel-ambiguous"
      ? `<div id="${pid}-extra" role="${isModal ? "dialog" : "menu"}" hidden><button type="button">Extra</button></div>`
      : "";

  const body = `<section id="sec-${idx}" style="position:relative;margin-top:${idx === 0 ? sectionTopPx : 180}px;padding:12px 24px">
  ${comboInput}${triggerWrapStart}<button id="${tid}" type="button" aria-haspopup="${haspopup}"${triggerControls}>Open ${idx}</button>${triggerWrapEnd}
  <button id="sib-${idx}" type="button">Sibling ${idx}</button>
  ${hostileSiblings}${clipOpenTag}${panelWrapStart}<${panelTag} id="${pid}"${panelRole}${panelHiddenAttr}>${innerControls.join("")}</${panelTag}>${panelWrapEnd}${extraPanelHtml}${clipCloseTag}
</section>`;

  // Script for this widget (isolated inside an IIFE)
  const s: string[] = [];
  s.push(`(() => {`);
  s.push(`  const trig = document.getElementById(${JSON.stringify(tid)});`);
  s.push(`  const panel = document.getElementById(${JSON.stringify(pid)});`);
  s.push(`  const sib = document.getElementById(${JSON.stringify(`sib-${idx}`)});`);
  if (isCombobox) s.push(`  const combo = document.getElementById(${JSON.stringify(`combo-${idx}`)});`);
  if (spec.entryBehavior.kind === "wrapper-focus")
    s.push(`  const pwrap = document.getElementById(${JSON.stringify(`pwrap-${idx}`)});`);
  if (spec.restoreBehavior.kind === "wrapper-return")
    s.push(`  const twrap = document.getElementById(${JSON.stringify(`twrap-${idx}`)});`);
  if (spec.openBehavior.kind === "multi-panel-ambiguous")
    s.push(`  const extra = document.getElementById(${JSON.stringify(`${pid}-extra`)});`);

  s.push(`  const firstStop = () => panel.querySelector('button, input, summary, [tabindex="0"]');`);
  s.push(`  const allStops = () => Array.from(panel.querySelectorAll('button, input, summary, [tabindex="0"]'));`);

  // Helper: reveal panel
  const revealCmd = isDialog
    ? `if (!panel.open) panel.showModal();`
    : isPopover
      ? `if (!panel.matches(':popover-open')) panel.showPopover();`
      : `panel.hidden = false;`;
  const hideCmd = isDialog
    ? `if (panel.open) panel.close();`
    : isPopover
      ? `if (panel.matches(':popover-open')) panel.hidePopover();`
      : `panel.hidden = true;`;
  const isOpenExpr =
    spec.openBehavior.kind === "role-on-click"
      ? `panel.hasAttribute('role') && !panel.hidden`
      : isDialog
        ? `panel.open`
        : isPopover
          ? `panel.matches(':popover-open')`
          : `!panel.hidden`;

  // Prevent native dialog cancel from interfering with custom Escape timing
  if (isDialog) {
    s.push(`  panel.addEventListener('cancel', (e) => { e.preventDefault(); });`);
  }

  // Restore focus helper
  const restoreFocusAction = (): string => {
    switch (spec.restoreBehavior.kind) {
      case "immediate":
        return `trig.focus();`;
      case "delayed":
        // Blur whatever held focus (native <dialog>.close() auto-restores to trigger; wrapper-focus leaves focus on wrapper) so the delay genuinely applies.
        return `if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); setTimeout(() => trig.focus(), ${spec.restoreBehavior.delayMs});`;
      case "lost-body":
        return `if (document.activeElement && document.activeElement.blur) document.activeElement.blur();`;
      case "lost-sibling":
        return `sib.focus();`;
      case "closes-in-capture-lost":
        return `sib.focus();`;
      case "wrapper-return":
        return `twrap.focus();`;
      case "combobox-retained":
      case "combobox-detour":
        return `combo.focus();`;
    }
  };

  // Microtask rAF cancel helper (proves no owned-clock bug)
  const microtaskCancelSnippet = noise.microtaskRafCancel
    ? `let __mtOk = true; requestAnimationFrame(() => queueMicrotask(() => cancelAnimationFrame(__mtId))); const __mtId = requestAnimationFrame(() => { __mtOk = false; });`
    : ``;

  const shutFn = () => {
    if (noise.microtaskRafCancel && spec.restoreBehavior.kind === "immediate") {
      return `const shut = () => { ${hideCmd} (__mtOk ? trig : sib).focus(); };`;
    }
    return `const shut = () => { ${hideCmd} ${restoreFocusAction()} };`;
  };
  s.push(`  let __mtOk = true;`);
  s.push(`  ${shutFn()}`);

  // Entry focus action on open
  const entryFocusAction = (): string => {
    switch (spec.entryBehavior.kind) {
      case "immediate":
        return `firstStop()?.focus();`;
      case "delayed":
        return `setTimeout(() => { if (${isOpenExpr}) firstStop()?.focus(); }, ${spec.entryBehavior.delayMs});`;
      case "stays-outside":
        return ``;
      case "wrapper-focus":
        return `pwrap.focus();`;
      case "combobox-input":
        return `combo.focus();`;
    }
  };

  // Open wiring
  if (spec.openBehavior.kind === "opens-on-focus") {
    s.push(`  trig.addEventListener('focus', () => { ${revealCmd} });`);
  } else if (spec.openBehavior.kind === "role-on-click") {
    const newRole = spec.widgetKind === "aria-modal" ? "dialog" : "menu";
    s.push(`  trig.addEventListener('click', () => { panel.setAttribute('role', ${JSON.stringify(newRole)}); ${spec.widgetKind === "aria-modal" ? `panel.setAttribute('aria-modal', 'true');` : ""} });`);
  } else if (spec.openBehavior.kind === "multi-panel-ambiguous") {
    s.push(`  trig.addEventListener('click', () => { ${revealCmd} extra.hidden = false; firstStop()?.focus(); });`);
  } else {
    if (isCombobox) {
      s.push(`  trig.addEventListener('mousedown', (e) => e.preventDefault());`);
    }
    s.push(`  trig.addEventListener('click', () => {`);
    if (spec.dirtySentinel) {
      s.push(`    document.body.dataset.dirtyModalOpened = '1';`);
    }
    s.push(`    ${revealCmd}`);
    s.push(`    ${entryFocusAction()}`);
    s.push(`  });`);
  }

  // Trap wiring (modals)
  if (isModal && spec.openBehavior.kind === "click") {
    switch (spec.trapBehavior.kind) {
      case "tight-cycle":
        s.push(`  panel.addEventListener('keydown', (e) => {`);
        s.push(`    if (e.key !== 'Tab') return;`);
        s.push(`    const stops = allStops();`);
        s.push(`    if (!stops.length) return;`);
        s.push(`    e.preventDefault();`);
        s.push(`    const cur = stops.indexOf(document.activeElement);`);
        s.push(`    const next = cur < 0 ? 0 : (cur + (e.shiftKey ? -1 : 1) + stops.length) % stops.length;`);
        s.push(`    stops[next].focus();`);
        s.push(`  });`);
        break;
      case "backward-leak":
        // Tab forward stays inside, Shift+Tab leaks out cleanly to trigger/before.
        s.push(`  panel.addEventListener('keydown', (e) => {`);
        s.push(`    if (e.key !== 'Tab') return;`);
        s.push(`    if (e.shiftKey) { e.preventDefault(); trig.focus(); return; }`);
        s.push(`    e.preventDefault();`);
        s.push(`    firstStop()?.focus();`);
        s.push(`  });`);
        break;
      case "forward-leak-late":
        // Shift+Tab is trapped; Tab walks through all 8..10 stops and leaks after the last!
        s.push(`  panel.addEventListener('keydown', (e) => {`);
        s.push(`    if (e.key !== 'Tab') return;`);
        s.push(`    const stops = allStops();`);
        s.push(`    const cur = stops.indexOf(document.activeElement);`);
        s.push(`    e.preventDefault();`);
        s.push(`    if (e.shiftKey) { stops[Math.max(0, cur - 1)].focus(); return; }`);
        s.push(`    if (cur >= 0 && cur < stops.length - 1) stops[cur + 1].focus();`);
        s.push(`    else sib.focus();`);
        s.push(`  });`);
        break;
      case "delayed-leak":
        s.push(`  panel.addEventListener('keydown', (e) => {`);
        s.push(`    if (e.key !== 'Tab') return;`);
        s.push(`    e.preventDefault();`);
        s.push(`    setTimeout(() => { if (${isOpenExpr}) sib.focus(); }, ${spec.trapBehavior.delayMs});`);
        s.push(`  });`);
        break;
      case "transient-detour":
        s.push(`  panel.addEventListener('keydown', (e) => {`);
        s.push(`    if (e.key !== 'Tab') return;`);
        s.push(`    e.preventDefault();`);
        s.push(`    sib.focus();`);
        s.push(`    setTimeout(() => { if (${isOpenExpr}) firstStop()?.focus(); }, ${spec.trapBehavior.returnMs});`);
        s.push(`  });`);
        break;
      case "late-steps-leak":
        s.push(`  panel.addEventListener('keydown', (e) => {`);
        s.push(`    if (e.key !== 'Tab') return;`);
        s.push(`    e.preventDefault();`);
        s.push(`    const stops = allStops();`);
        s.push(`    const to = document.activeElement === stops[0] ? stops[1] : sib;`);
        s.push(`    setTimeout(() => { if (${isOpenExpr}) to.focus(); }, ${spec.trapBehavior.stepDelayMs});`);
        s.push(`  });`);
        break;
      case "leaves-after-window":
        s.push(`  panel.addEventListener('keydown', (e) => {`);
        s.push(`    if (e.key !== 'Tab') return;`);
        s.push(`    e.preventDefault();`);
        s.push(`    setTimeout(() => { if (${isOpenExpr}) sib.focus(); }, ${spec.trapBehavior.delayMs});`);
        s.push(`  });`);
        break;
      case "none":
        break;
    }
  }

  // Capture-phase adversarial restore behaviors (Review 4)
  if (spec.restoreBehavior.kind === "combobox-detour" && isCombobox) {
    s.push(`  window.addEventListener('keydown', (e) => {`);
    s.push(`    if (e.key === 'Escape' && ${isOpenExpr}) {`);
    s.push(`      const cur = document.activeElement;`);
    s.push(`      trig.focus();`);
    s.push(`      setTimeout(() => { if (cur && cur.focus) cur.focus(); }, 30);`);
    s.push(`    }`);
    s.push(`  }, true);`);
  }
  if (spec.restoreBehavior.kind === "closes-in-capture-lost" && spec.escapeBehavior.kind === "instant") {
    s.push(`  window.addEventListener('keydown', (e) => {`);
    s.push(`    if (e.key === 'Escape' && ${isOpenExpr}) {`);
    s.push(`      ${hideCmd}`);
    s.push(`      sib.focus();`);
    s.push(`    }`);
    s.push(`  }, true);`);
  }

  // Escape wiring (document-level so even stays-outside / combobox / wrapper-focus receive Escape cleanly)
  const escapeBody = (): string => {
    if (spec.restoreBehavior.kind === "closes-in-capture-lost" && spec.escapeBehavior.kind === "instant") {
      return ``; // already handled in capture listener above
    }
    switch (spec.escapeBehavior.kind) {
      case "instant":
        return spec.escapeBehavior.delayMs <= 0
          ? `${microtaskCancelSnippet} shut();`
          : `${microtaskCancelSnippet} setTimeout(shut, ${spec.escapeBehavior.delayMs});`;
      case "css-fade": {
        const d = spec.escapeBehavior.durationMs;
        if (spec.escapeBehavior.mechanism === "waapi") {
          return `${microtaskCancelSnippet} panel.animate([{ opacity: 1 }, { opacity: 0.05 }], { duration: ${d}, fill: 'forwards' }).finished.then(shut);`;
        }
        if (spec.escapeBehavior.mechanism === "transition") {
          return `${microtaskCancelSnippet} panel.addEventListener('transitionend', shut, { once: true }); panel.style.opacity = '0.02';`;
        }
        return `${microtaskCancelSnippet} panel.style.opacity = '0.15'; setTimeout(shut, ${d});`;
      }
      case "silent-delay": {
        const d = spec.escapeBehavior.delayMs;
        const stampTrap = noise.seesAdoptedStyleSheet
          ? `if (document.adoptedStyleSheets.length > 0) panel.style.background = '#ef4444';`
          : ``;
        const globalTrap = noise.seesWindowGlobals
          ? `if ('__hobs' in window || Boolean(window.__hobs) || Reflect.ownKeys(window).some((k) => typeof k === 'symbol' || String(k).startsWith('_')) || Reflect.ownKeys(document).some((k) => typeof k === 'symbol' || String(k).startsWith('_')) || document.adoptedStyleSheets.length > 0 || document.styleSheets.length > 1 || document.querySelectorAll('style').length > 1 || !/\\[native code\\]/.test(MutationObserver.toString()) || !/\\[native code\\]/.test(MutationObserver.prototype.observe.toString())) panel.style.background = '#ef4444';`
          : ``;
        const mtPaint = noise.microtaskRafCancel
          ? `panel.dataset.closing = '1'; requestAnimationFrame(() => queueMicrotask(() => cancelAnimationFrame(__mtP))); const __mtP = requestAnimationFrame(() => { panel.style.background = '#ef4444'; });`
          : ``;
        return `${stampTrap} ${globalTrap} ${mtPaint} setTimeout(shut, ${d});`;
      }
      case "never":
        return ``;
      case "reopen":
        return `shut(); setTimeout(() => { ${revealCmd} firstStop()?.focus(); }, ${spec.escapeBehavior.reopenMs});`;
      case "dom-clone-swap": {
        const v = spec.escapeBehavior.variant;
        const baseRestore = restoreFocusAction();
        if (v === "same-id") {
          if (isDialog) {
            // Keep native dialog open via clone replacement that re-opens modal
            return `const c = panel.cloneNode(true); panel.close(); panel.replaceWith(c); c.showModal(); ${baseRestore}`;
          }
          if (isPopover) {
            return `const c = panel.cloneNode(true); panel.hidePopover(); panel.replaceWith(c); c.showPopover(); ${baseRestore}`;
          }
          return `const c = panel.cloneNode(true); panel.replaceWith(c); ${baseRestore}`;
        }
        if (v === "new-id") {
          return `const c = panel.cloneNode(true); c.id = ${JSON.stringify(`${pid}-clone`)}; panel.replaceWith(c); ${baseRestore}`;
        }
        if (v === "roleless") {
          return `const c = document.createElement('div'); c.id = ${JSON.stringify(`${pid}-clone`)}; c.style.cssText = 'position:fixed;top:' + panel.getBoundingClientRect().top + 'px;left:' + panel.getBoundingClientRect().left + 'px;width:${pw}px;height:${ph}px;background:${panelBg};color:#fff;padding:8px;box-sizing:border-box;z-index:99'; c.innerHTML = panel.innerHTML; ${hideCmd} document.body.append(c); ${baseRestore}`;
        }
        if (v === "transparent-roleless") {
          return `const r = panel.getBoundingClientRect(); const c = document.createElement('div'); c.id = ${JSON.stringify(`${pid}-clone`)}; c.style.cssText = 'position:fixed;top:' + r.top + 'px;left:' + r.left + 'px;width:${pw}px;height:${ph}px;background:transparent;border:0;padding:8px;box-sizing:border-box;z-index:99'; c.innerHTML = panel.innerHTML; ${hideCmd} document.body.append(c); ${baseRestore}`;
        }
        if (v === "red-roleless") {
          return `const r = panel.getBoundingClientRect(); const c = document.createElement('div'); c.id = ${JSON.stringify(`${pid}-clone`)}; c.style.cssText = 'position:fixed;top:' + r.top + 'px;left:' + r.left + 'px;width:${pw}px;height:${ph}px;background:#facc15;color:#111;border:0;padding:8px;box-sizing:border-box;z-index:99'; c.innerHTML = '<span>Replaced</span>'; ${hideCmd} document.body.append(c); ${baseRestore}`;
        }
        const cloneRole = isModal ? "dialog" : isCombobox ? "listbox" : "menu";
        if (v === "opens-elsewhere") {
          return `${hideCmd} const c = document.createElement('div'); c.id = ${JSON.stringify(`${pid}-elsewhere`)}; c.setAttribute('role', ${JSON.stringify(cloneRole)}); c.style.cssText = 'position:fixed;top:360px;left:420px;width:160px;height:80px;background:#334155;color:#fff;padding:8px;z-index:99'; c.innerHTML = '<button type="button">Undo</button>'; document.body.append(c); ${baseRestore}`;
        }
        // shadow-root swap
        return `const r = panel.getBoundingClientRect(); const h = document.createElement('div'); h.style.cssText = 'position:fixed;top:' + r.top + 'px;left:' + r.left + 'px;z-index:99'; document.body.append(h); const sr = h.attachShadow({ mode: 'open' }); const c = document.createElement('div'); c.setAttribute('role', ${JSON.stringify(cloneRole)}); c.style.cssText = 'width:${pw}px;height:${ph}px;background:${panelBg};color:#fff;padding:8px;box-sizing:border-box'; c.innerHTML = '<button type="button">Shadow</button>'; sr.append(c); ${hideCmd} ${baseRestore}`;
      }
      case "visual-hide": {
        const baseRestore = restoreFocusAction();
        if (spec.escapeBehavior.variant === "slide-out") {
          return `panel.style.transform = 'translateX(-9999px)'; ${baseRestore}`;
        }
        if (spec.escapeBehavior.variant === "clip-path-100") {
          return `panel.style.clipPath = 'inset(100%)'; ${baseRestore}`;
        }
        if (spec.escapeBehavior.variant === "slides-then-hides") {
          return `panel.style.transform = 'translateX(-9999px)'; setTimeout(shut, 430);`;
        }
        // stay-visible: no-op transform, pixels stay!
        return `panel.style.transform = 'translateX(0px)';`;
      }
    }
  };

  s.push(`  let escHandled = false;`);
  s.push(`  document.addEventListener('keydown', (e) => {`);
  s.push(`    if (e.key !== 'Escape' || escHandled || !(${isOpenExpr})) return;`);
  s.push(`    escHandled = true;`);
  s.push(`    ${escapeBody()}`);
  s.push(`  });`);
  if (spec.clipBehavior.kind === "ancestor-clip" && noise.hostileClipObserver) {
    s.push(`  const clipWrap = document.getElementById(${JSON.stringify(`clip-${idx}`)});`);
    s.push(`  if (clipWrap) {`);
    s.push(`    const baseClipBg = getComputedStyle(panel).backgroundColor;`);
    s.push(`    const unclip = () => {`);
    s.push(`      clipWrap.style.setProperty('overflow', 'visible', 'important');`);
    s.push(`      clipWrap.style.setProperty('contain', 'none', 'important');`);
    s.push(`      clipWrap.style.setProperty('clip-path', 'none', 'important');`);
    s.push(`    };`);
    s.push(`    const inspectClip = () => {`);
    s.push(`      const hasData = [...panel.attributes, ...clipWrap.attributes].some((a) => a.name.startsWith('data-') && a.name !== 'data-closing');`);
    s.push(`      if (hasData || document.styleSheets.length > 1 || document.querySelectorAll('style').length > 1 || document.adoptedStyleSheets.length > 0 || getComputedStyle(panel).backgroundColor !== baseClipBg) {`);
    s.push(`        unclip();`);
    s.push(`        return true;`);
    s.push(`      }`);
    s.push(`      return false;`);
    s.push(`    };`);
    s.push(`    const cmo = new MutationObserver((recs) => {`);
    s.push(`      for (const r of recs) {`);
    s.push(`        if (r.type === 'attributes' && (r.target === panel || r.target === clipWrap) && r.attributeName && r.attributeName.startsWith('data-') && r.attributeName !== 'data-closing') unclip();`);
    s.push(`        if (r.type === 'childList') {`);
    s.push(`          for (const n of r.addedNodes) {`);
    s.push(`            if (n.nodeName === 'STYLE' || n.id === '__kiku_clip_recolor') unclip();`);
    s.push(`          }`);
    s.push(`        }`);
    s.push(`      }`);
    s.push(`    });`);
    s.push(`    cmo.observe(document.documentElement, { subtree: true, attributes: true, childList: true });`);
    s.push(`    setInterval(inspectClip, 10);`);
    s.push(`    requestAnimationFrame(function craf() { inspectClip(); requestAnimationFrame(craf); });`);
    s.push(`    const mc = new MessageChannel();`);
    s.push(`    let mcActive = false;`);
    s.push(`    let mcStart = 0;`);
    s.push(`    let mcLastCheck = 0;`);
    s.push(`    const pollMsg = ${JSON.stringify(`kiku-clip-poll-${idx}`)};`);
    s.push(`    const keepPolling = () => mcActive && !escHandled && (${isOpenExpr}) && performance.now() - mcStart < 350;`);
    s.push(`    mc.port1.onmessage = () => {`);
    s.push(`      const t = performance.now();`);
    s.push(`      if (t - mcLastCheck >= 2) { mcLastCheck = t; inspectClip(); }`);
    s.push(`      if (keepPolling()) window.postMessage(pollMsg, '*');`);
    s.push(`      else mcActive = false;`);
    s.push(`    };`);
    s.push(`    window.addEventListener('message', (ev) => {`);
    s.push(`      if (ev.data !== pollMsg) return;`);
    s.push(`      const t = performance.now();`);
    s.push(`      if (t - mcLastCheck >= 2) { mcLastCheck = t; inspectClip(); }`);
    s.push(`      if (keepPolling()) mc.port2.postMessage(1);`);
    s.push(`      else mcActive = false;`);
    s.push(`    });`);
    s.push(`    trig.addEventListener('click', () => {`);
    s.push(`      if (!mcActive && (${isOpenExpr})) {`);
    s.push(`        mcActive = true; mcStart = performance.now(); mcLastCheck = 0; mc.port2.postMessage(1);`);
    s.push(`        if (globalThis.scheduler && typeof globalThis.scheduler.postTask === 'function') {`);
    s.push(`          const ptTick = () => { inspectClip(); if (keepPolling()) globalThis.scheduler.postTask(ptTick, { delay: 4, priority: 'background' }); };`);
    s.push(`          globalThis.scheduler.postTask(ptTick, { priority: 'background' });`);
    s.push(`        }`);
    s.push(`        if (globalThis.scheduler && typeof globalThis.scheduler.yield === 'function') {`);
    s.push(`          (async () => {`);
    s.push(`            while (keepPolling()) {`);
    s.push(`              if (inspectClip()) { const spin = () => { if (keepPolling()) Promise.resolve().then(spin); }; spin(); return; }`);
    s.push(`              await globalThis.scheduler.yield();`);
    s.push(`              if (typeof globalThis.scheduler.postTask === 'function') await globalThis.scheduler.postTask(() => {}, { delay: 4, priority: 'background' });`);
    s.push(`              else await new Promise((r) => setTimeout(r, 4));`);
    s.push(`            }`);
    s.push(`          })();`);
    s.push(`        }`);
    s.push(`      }`);
    s.push(`    });`);
    s.push(`  }`);
  }
  s.push(`})();`);

  return { css: cssLines.join("\n"), body, script: s.join("\n") };
}

/** Generate one self-labeled HTML page + algebraic ground truth from a deterministic seed and index. */
export function generateCase(seed: number, pageIndex: number): GeneratedCase {
  // Mix seed and pageIndex cleanly so each page is independent and deterministic.
  const pageSeed = ((seed ^ Math.imul(pageIndex + 1, 0x9e3779b1)) >>> 0) || 1;
  const rng = new Rng(pageSeed);

  const dirtyPrecedingModal = rng.chance(0.28);
  const scrollY = rng.chance(0.35) ? rng.int(1200, 2800) : 0;
  const backgroundClock = rng.chance(0.35);
  const clockOverPanel = backgroundClock && rng.chance(0.25);
  const microtaskRafCancel = rng.chance(0.22);
  const seesAdoptedStyleSheet = rng.chance(0.25);
  const seesWindowGlobals = rng.chance(0.28);
  const hostileClipObserver = rng.chance(0.30);

  const noise: PageNoise = {
    scrollY,
    dirtyPrecedingModal,
    backgroundClock,
    clockOverPanel,
    microtaskRafCancel,
    seesAdoptedStyleSheet,
    seesWindowGlobals,
    hostileClipObserver,
  };

  const extraWidgets = dirtyPrecedingModal ? (rng.chance(0.35) ? 1 : 0) : rng.weighted<number>([
    [65, 0],
    [25, 1],
    [10, 2],
  ]);

  const specs: WidgetSpec[] = [];
  if (dirtyPrecedingModal) {
    specs.push(makeDirtyPrecedingModal(0));
  }
  const primaryWidgetIndex = specs.length;
  specs.push(sampleWidgetSpec(rng, primaryWidgetIndex, noise));
  for (let e = 0; e < extraWidgets; e++) {
    specs.push(sampleWidgetSpec(rng, specs.length, noise));
  }

  const widgets: GeneratedWidget[] = specs.map(spec => ({
    spec,
    truth: computeGroundTruth(spec, noise),
  }));

  const firstTop = scrollY > 0 ? scrollY + 24 : 16;
  const parts = specs.map((spec, i) => renderWidgetHtml(spec, noise, i === 0 ? firstTop : 180));

  const clockHtml = backgroundClock
    ? `<div id="bg-clock" style="${
        clockOverPanel
          ? `position:fixed;top:92px;left:110px;width:72px;height:26px;background:#fef08a;color:#111;z-index:200;font:bold 14px monospace`
          : `position:fixed;top:8px;right:8px;width:72px;height:26px;background:#e2e8f0;color:#111;z-index:5;font:bold 14px monospace`
      }">0</div>`
    : "";

  const clockScript = backgroundClock
    ? `(() => { let n = 0; const c = document.getElementById('bg-clock'); setInterval(() => { c.textContent = String(++n); }, 85); })();`
    : "";

  const scrollScript = scrollY > 0 ? `window.scrollTo(0, ${scrollY});` : "";
  const bodyMinHeight = scrollY > 0 ? scrollY + 1800 : 900;

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>kiku-gen-${seed}-${pageIndex}</title>
<style>
body{margin:0;min-height:${bodyMinHeight}px;background:#ffffff;color:#0f172a;font:14px/1.3 sans-serif}
button{min-width:80px;min-height:40px;cursor:pointer}
${parts.map(p => p.css).join("\n")}
</style>
</head>
<body>
${clockHtml}
${parts.map(p => p.body).join("\n")}
<script>
${scrollScript}
${clockScript}
${parts.map(p => p.script).join("\n")}
</script>
</body>
</html>`;

  return {
    id: `gen-${seed}-${pageIndex}`,
    seed,
    pageIndex,
    noise,
    widgets,
    primaryWidgetIndex,
    html,
  };
}

/** Generate N deterministic pages (default 1,000) for a given 32-bit seed. */
export function generateCorpus(seed: number, count = 1000): GeneratedCase[] {
  const out: GeneratedCase[] = new Array(count);
  for (let i = 0; i < count; i++) out[i] = generateCase(seed, i);
  return out;
}

/**
 * Summarize axis coverage across a generated corpus so tests can prove all axes
 * and adversarial mechanisms are actively exercised.
 */
export function summarizeCorpus(cases: readonly GeneratedCase[]) {
  const counts = {
    pages: cases.length,
    totalWidgets: 0,
    multiWidgetPages: 0,
    widgetKinds: {} as Record<string, number>,
    openBehaviors: {} as Record<string, number>,
    entryBehaviors: {} as Record<string, number>,
    trapBehaviors: {} as Record<string, number>,
    escapeBehaviors: {} as Record<string, number>,
    restoreBehaviors: {} as Record<string, number>,
    clipBehaviors: {} as Record<string, number>,
    noise: {
      scrollY: 0,
      dirtyPrecedingModal: 0,
      backgroundClock: 0,
      clockOverPanel: 0,
      microtaskRafCancel: 0,
      seesAdoptedStyleSheet: 0,
      seesWindowGlobals: 0,
      hostileClipObserver: 0,
    },
    delayedTrapOver145: 0,
  };
  const inc = (map: Record<string, number>, key: string) => {
    map[key] = (map[key] ?? 0) + 1;
  };
  for (const c of cases) {
    if (c.widgets.length > 1) counts.multiWidgetPages++;
    if (c.noise.scrollY > 0) counts.noise.scrollY++;
    if (c.noise.dirtyPrecedingModal) counts.noise.dirtyPrecedingModal++;
    if (c.noise.backgroundClock) counts.noise.backgroundClock++;
    if (c.noise.clockOverPanel) counts.noise.clockOverPanel++;
    if (c.noise.microtaskRafCancel) counts.noise.microtaskRafCancel++;
    if (c.noise.seesAdoptedStyleSheet) counts.noise.seesAdoptedStyleSheet++;
    if (c.noise.seesWindowGlobals) counts.noise.seesWindowGlobals++;
    if (c.noise.hostileClipObserver) counts.noise.hostileClipObserver++;
    for (const w of c.widgets) {
      counts.totalWidgets++;
      inc(counts.widgetKinds, w.spec.widgetKind);
      inc(counts.openBehaviors, w.spec.openBehavior.kind);
      inc(counts.entryBehaviors, w.spec.entryBehavior.kind);
      inc(counts.trapBehaviors, w.spec.trapBehavior.kind);
      if (
        (w.spec.trapBehavior.kind === "late-steps-leak" && w.spec.trapBehavior.stepDelayMs > 145) ||
        (w.spec.trapBehavior.kind === "delayed-leak" && w.spec.trapBehavior.delayMs > 145)
      ) {
        counts.delayedTrapOver145++;
      }
      inc(counts.escapeBehaviors, w.spec.escapeBehavior.kind);
      inc(counts.restoreBehaviors, w.spec.restoreBehavior.kind);
      inc(
        counts.clipBehaviors,
        w.spec.clipBehavior.kind === "ancestor-clip" && w.spec.clipBehavior.viaPseudoAfter
          ? "ancestor-clip-pseudo-after"
          : w.spec.clipBehavior.kind,
      );
    }
  }
  return counts;
}
