type Brand<T, B extends string> = T & { readonly __brand: B };

export type SurfaceTokenId = Brand<string, "SurfaceTokenId">;
export type InkTokenId = Brand<string, "InkTokenId">;
export type BorderTokenId = Brand<string, "BorderTokenId">;
export type SpaceTokenId = Brand<string, "SpaceTokenId">;
export type RadiusTokenId = Brand<string, "RadiusTokenId">;
export type TypeScaleId = Brand<string, "TypeScaleId">;
export type ThemeId = Brand<string, "ThemeId">;
export type LayerName = Brand<string, "LayerName">;
export type MotionTokenId = Brand<string, "MotionTokenId">;

export type ThemeSwitchStrategy = "media" | "class" | "data-theme";
export type BrowserEngine = "chromium" | "firefox" | "webkit";

export interface RgbaColor {
  readonly r: number; // 0..255
  readonly g: number; // 0..255
  readonly b: number; // 0..255
  readonly a: number; // 0..1
}

export interface NormalizedColor {
  readonly raw: string;
  readonly rgba: RgbaColor;
  readonly oklch: readonly [l: number, c: number, h: number, alpha: number];
  readonly relativeLuminance: number;
}

export interface ContractInk extends NormalizedColor {
  /** The text utility or CSS variable declared by the project, when known. */
  readonly textToken?: string;
  /** Custom property read at the element by a direct or inline color. */
  readonly textVariable?: string;
  /** Function wrapping a channel variable in an inline utility. */
  readonly textFunction?: string;
  /** Tailwind emits this property when the utility is in use. */
  readonly themeVariable?: string;
}

export interface VisualContract {
  readonly themes: readonly ThemeId[];
  readonly defaultTheme?: "light" | "dark";
  readonly themeSwitchStrategy: ThemeSwitchStrategy;
  readonly themeClasses?: Readonly<Record<"light" | "dark", string>>;
  readonly surfaces: Readonly<Record<string, Readonly<Record<string, NormalizedColor>>>>;
  readonly inks: Readonly<Record<string, Readonly<Record<string, ContractInk>>>>;
  readonly borders: Readonly<Record<string, Readonly<Record<string, NormalizedColor>>>>;
  readonly space: Readonly<Record<string, number>>;
  readonly radius: Readonly<Record<string, number>>;
  readonly typeScale: Readonly<
    Record<
      string,
      {
        readonly fontSizePx: number;
        readonly lineHeight: number;
        readonly isLargeText: boolean;
      }
    >
  >;
  /** Radius keys explicitly configured by the user (DESIGN.md, preset, DTCG, Figma, or theme CSS). */
  readonly explicitRadiusKeys?: readonly string[];
  /** Typography scale keys explicitly configured by the user. */
  readonly explicitTypeKeys?: readonly string[];
  /** Font-size utility names without a statically known pixel size. */
  readonly unresolvedTextSizes?: readonly string[];
  readonly contrast: {
    readonly normalTextMin: number;
    readonly largeTextMin: number;
    readonly uiComponentMin: number;
  };
}

export interface LayerContract {
  readonly order: readonly LayerName[];
}

export type SafeAnimProp =
  | "opacity"
  | "transform"
  | "color"
  | "background-color"
  | "border-color";

export interface MotionSpec {
  readonly durationMs: number;
  readonly easing: readonly [number, number, number, number];
  readonly properties: readonly SafeAnimProp[];
}

export interface MotionContract {
  readonly tokens: Readonly<Record<string, MotionSpec>>;
  readonly reducedMotion: "instant" | "opacity-only";
}

export interface AestheticsContract {
  readonly enabled: boolean;
  readonly maxSurfaceNestingDepth: number;
  readonly maxPrimaryCtaPerViewport: number;
  readonly minHeadingBodyRatio: number;
  readonly maxProseLineWidthCh: number;
  readonly disallowSplitColorHeading?: boolean;
  readonly disallowCenteredHero?: boolean;
  readonly maxBadgesPerViewport?: number;
  readonly maxCardBorderRadiusPx?: number;
}

export type InvariantId =
  | "document-loads-successfully"
  | "panel-within-viewport"
  | "panel-not-clipped-by-ancestor-overflow"
  | "panel-above-backdrop-layer"
  | "modal-content-scrolls-by-touch"
  | "focus-moves-inside-panel-on-open"
  | "escape-closes-and-restores-focus"
  | "escape-closes-innermost-only"
  | "focus-ring-visible"
  | "focus-not-obscured"
  | "reduced-motion-respected"
  | "tap-target-min-size"
  | "computed-contrast-aa"
  | "no-unintended-overlap"
  | "no-horizontal-scroll"
  | "no-text-clip"
  | "no-anti-hack-regression"
  | "aesthetics-no-deep-card-nesting"
  | "aesthetics-primary-cta-budget"
  | "aesthetics-type-hierarchy"
  | "aesthetics-prose-measure"
  | "aesthetics-grid-balance"
  | "aesthetics-no-ai-slop"
  | "media-integrity"
  | "a11y-touch-spacing"
  | "a11y-heading-structure"
  | "a11y-accessible-name"
  | "a11y-valid-references"
  | "a11y-natural-focus-order"
  | "a11y-no-nested-interactive"
  | "a11y-valid-aria-state"
  | "keyboard-navigation-works";

export type ViolationCode =
  | "HTTP_STATUS_ERROR"
  | "VIEWPORT_CLIPPING"
  | "ANCESTOR_CLIPPING"
  | "OVERLAY_OCCLUDED"
  | "MODAL_SCROLL_BLOCKED"
  | "FOCUS_NOT_MOVED_IN"
  | "FOCUS_TRAP_ESCAPE"
  | "ESCAPE_NOT_CLOSED"
  | "NESTED_ESCAPE_CLOSED_PARENT"
  | "FOCUS_NOT_RESTORED"
  | "FOCUS_RING_INVISIBLE"
  | "FOCUS_OBSCURED"
  | "REDUCED_MOTION_IGNORED"
  | "TAP_TARGET_TOO_SMALL"
  | "COMPUTED_CONTRAST_FAIL"
  | "ELEMENT_OVERLAP"
  | "HORIZONTAL_SCROLL"
  | "TEXT_OVERFLOW_CLIP"
  | "ANTI_HACK_REGRESSION"
  | "DEEP_CARD_NESTING"
  | "EXCESSIVE_PRIMARY_CTA"
  | "FLAT_TYPE_HIERARCHY"
  | "EXCESSIVE_PROSE_MEASURE"
  | "UNBALANCED_GRID_ROW"
  | "AI_SLOP_PATTERN"
  | "BROKEN_MEDIA"
  | "TOUCH_TARGET_CROWDING"
  | "HEADING_HIERARCHY_BROKEN"
  | "MISSING_ACCESSIBLE_NAME"
  | "BROKEN_ARIA_REFERENCE"
  | "POSITIVE_TABINDEX"
  | "NESTED_INTERACTIVE"
  | "INVALID_ARIA_STATE"
  | "KEYBOARD_NAV_BROKEN";

export const INVARIANT_TO_VIOLATIONS = {
  "document-loads-successfully": ["HTTP_STATUS_ERROR"],
  "panel-within-viewport": ["VIEWPORT_CLIPPING"],
  "panel-not-clipped-by-ancestor-overflow": ["ANCESTOR_CLIPPING"],
  "panel-above-backdrop-layer": ["OVERLAY_OCCLUDED"],
  "modal-content-scrolls-by-touch": ["MODAL_SCROLL_BLOCKED"],
  "focus-moves-inside-panel-on-open": ["FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE"],
  "escape-closes-and-restores-focus": ["ESCAPE_NOT_CLOSED", "FOCUS_NOT_RESTORED"],
  "escape-closes-innermost-only": ["NESTED_ESCAPE_CLOSED_PARENT"],
  "focus-ring-visible": ["FOCUS_RING_INVISIBLE"],
  "focus-not-obscured": ["FOCUS_OBSCURED"],
  "reduced-motion-respected": ["REDUCED_MOTION_IGNORED"],
  "tap-target-min-size": ["TAP_TARGET_TOO_SMALL"],
  "computed-contrast-aa": ["COMPUTED_CONTRAST_FAIL"],
  "no-unintended-overlap": ["ELEMENT_OVERLAP"],
  "no-horizontal-scroll": ["HORIZONTAL_SCROLL"],
  "no-text-clip": ["TEXT_OVERFLOW_CLIP"],
  "no-anti-hack-regression": ["ANTI_HACK_REGRESSION"],
  "aesthetics-no-deep-card-nesting": ["DEEP_CARD_NESTING"],
  "aesthetics-primary-cta-budget": ["EXCESSIVE_PRIMARY_CTA"],
  "aesthetics-type-hierarchy": ["FLAT_TYPE_HIERARCHY"],
  "aesthetics-prose-measure": ["EXCESSIVE_PROSE_MEASURE"],
  "aesthetics-grid-balance": ["UNBALANCED_GRID_ROW"],
  "aesthetics-no-ai-slop": ["AI_SLOP_PATTERN"],
  "media-integrity": ["BROKEN_MEDIA"],
  "a11y-touch-spacing": ["TOUCH_TARGET_CROWDING"],
  "a11y-heading-structure": ["HEADING_HIERARCHY_BROKEN"],
  "a11y-accessible-name": ["MISSING_ACCESSIBLE_NAME"],
  "a11y-valid-references": ["BROKEN_ARIA_REFERENCE"],
  "a11y-natural-focus-order": ["POSITIVE_TABINDEX"],
  "a11y-no-nested-interactive": ["NESTED_INTERACTIVE"],
  "a11y-valid-aria-state": ["INVALID_ARIA_STATE"],
  "keyboard-navigation-works": ["KEYBOARD_NAV_BROKEN"],
} as const satisfies Record<InvariantId, readonly ViolationCode[]>;

export const VIOLATION_TO_INVARIANT: Readonly<Record<ViolationCode, InvariantId>> = {
  HTTP_STATUS_ERROR: "document-loads-successfully",
  VIEWPORT_CLIPPING: "panel-within-viewport",
  ANCESTOR_CLIPPING: "panel-not-clipped-by-ancestor-overflow",
  OVERLAY_OCCLUDED: "panel-above-backdrop-layer",
  MODAL_SCROLL_BLOCKED: "modal-content-scrolls-by-touch",
  FOCUS_NOT_MOVED_IN: "focus-moves-inside-panel-on-open",
  FOCUS_TRAP_ESCAPE: "focus-moves-inside-panel-on-open",
  ESCAPE_NOT_CLOSED: "escape-closes-and-restores-focus",
  NESTED_ESCAPE_CLOSED_PARENT: "escape-closes-innermost-only",
  FOCUS_NOT_RESTORED: "escape-closes-and-restores-focus",
  FOCUS_RING_INVISIBLE: "focus-ring-visible",
  FOCUS_OBSCURED: "focus-not-obscured",
  REDUCED_MOTION_IGNORED: "reduced-motion-respected",
  TAP_TARGET_TOO_SMALL: "tap-target-min-size",
  COMPUTED_CONTRAST_FAIL: "computed-contrast-aa",
  ELEMENT_OVERLAP: "no-unintended-overlap",
  HORIZONTAL_SCROLL: "no-horizontal-scroll",
  TEXT_OVERFLOW_CLIP: "no-text-clip",
  ANTI_HACK_REGRESSION: "no-anti-hack-regression",
  DEEP_CARD_NESTING: "aesthetics-no-deep-card-nesting",
  EXCESSIVE_PRIMARY_CTA: "aesthetics-primary-cta-budget",
  FLAT_TYPE_HIERARCHY: "aesthetics-type-hierarchy",
  EXCESSIVE_PROSE_MEASURE: "aesthetics-prose-measure",
  UNBALANCED_GRID_ROW: "aesthetics-grid-balance",
  AI_SLOP_PATTERN: "aesthetics-no-ai-slop",
  BROKEN_MEDIA: "media-integrity",
  TOUCH_TARGET_CROWDING: "a11y-touch-spacing",
  HEADING_HIERARCHY_BROKEN: "a11y-heading-structure",
  MISSING_ACCESSIBLE_NAME: "a11y-accessible-name",
  BROKEN_ARIA_REFERENCE: "a11y-valid-references",
  POSITIVE_TABINDEX: "a11y-natural-focus-order",
  NESTED_INTERACTIVE: "a11y-no-nested-interactive",
  INVALID_ARIA_STATE: "a11y-valid-aria-state",
  KEYBOARD_NAV_BROKEN: "keyboard-navigation-works",
};

export type InteractionRole = "button" | "input" | "dialog" | "popover" | "tabs" | "menu";

export type CanonicalState =
  | "default"
  | "hover"
  | "active"
  | "focus-visible"
  | "disabled"
  | "invalid"
  | "loading"
  | "closed"
  | "opening"
  | "open"
  | "closing"
  | "expanded"
  | "selected"
  | "highlighted";

export type DomAdapterKind = "native" | "base-ui" | "radix" | "ark-zag";

export interface SlotContract {
  readonly required: boolean;
  readonly requiredStyleStates: readonly CanonicalState[];
  readonly requiredLayer?: string;
  readonly forbiddenAncestorOverflowHidden?: boolean;
}

export interface InteractionSpec {
  readonly role: InteractionRole;
  readonly states: readonly CanonicalState[];
  readonly transitions: Readonly<Partial<Record<CanonicalState, readonly CanonicalState[]>>>;
  readonly slots: Readonly<Record<string, SlotContract>>;
  readonly invariants: readonly InvariantId[];
}

export interface CompoundVariantRule {
  readonly when: Readonly<Record<string, string>>;
  readonly classes: readonly string[];
}

export interface RoleRecipe {
  readonly base: readonly string[];
  readonly variants?: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
  readonly defaultVariants?: Readonly<Record<string, string>>;
  readonly compoundVariants?: readonly CompoundVariantRule[];
  readonly ownedProperties: readonly string[];
}

export interface NativeTheme {
  readonly tokens: ReadonlyMap<string, { readonly value: string; readonly inline?: boolean }>;
  readonly variants?: ReadonlyMap<string, string>;
  readonly safelist?: readonly string[];
}

export interface CompiledContract {
  readonly theme?: NativeTheme;
  readonly version: 1;
  readonly contractHash: string;
  readonly visual: VisualContract;
  readonly layers: LayerContract;
  readonly motion: MotionContract;
  readonly aesthetics: AestheticsContract;
  readonly interactions: Readonly<Record<InteractionRole, InteractionSpec>>;
  readonly domAdapters: Readonly<
    Record<DomAdapterKind, Readonly<Partial<Record<CanonicalState, string>>>>
  >;
  readonly roles: Readonly<Record<string, RoleRecipe>>;
}

export type StaticDiagnosticCode =
  | "TREE_CONTRAST_FAIL"
  | "COLOR_ROLE_MISUSE"
  | "INVALID_CSS_INERT_PROP"
  | "INVALID_PARENT_DEPENDENCY"
  | "STATIC_CLIP_RISK"
  | "CONFLICTING_UTILITY"
  | "MISSING_INTERACTION_STATE"
  | "RAW_ZINDEX_FORBIDDEN"
  | "ROLE_PROPERTY_OVERRIDE_FORBIDDEN"
  | "ANTI_HACK_REGRESSION"
  | "DEEP_CARD_NESTING";

export interface ReplacementHint {
  readonly token: string;
  readonly ratio?: number;
  readonly oklchDelta?: number;
  readonly reason?: string;
}

export interface StaticDiagnostic {
  readonly code: StaticDiagnosticCode;
  readonly severity: "error" | "warn";
  readonly file: string;
  readonly line: number;
  readonly col: number;
  readonly theme?: string;
  readonly message: string;
  readonly context?: Record<string, unknown>;
  readonly measured?: Record<string, number | string>;
  readonly allowedReplacements?: readonly ReplacementHint[];
}

export interface InteractiveTargetEntry {
  readonly id: string;
  readonly src: string;
  readonly role: InteractionRole;
  readonly slot: string;
  readonly adapter: DomAdapterKind;
  readonly invariants: readonly InvariantId[];
}

export interface UnknownContrastEntry {
  readonly src: string;
  readonly inkToken: string;
  readonly textScale: string;
  readonly reason: "cross-component-boundary" | "dynamic-surface" | "complex-background";
}

export interface AntiHackBaseline {
  readonly widgetCount: number;
  readonly unsafeClassCount: number;
  readonly kikuIgnoreCount: number;
  readonly allowOverflowCount: number;
}

export interface KikuManifest {
  readonly version: 1;
  readonly contractHash: string;
  readonly adapters: readonly DomAdapterKind[];
  readonly interactiveTargets: readonly InteractiveTargetEntry[];
  readonly staticUnknownContrastNodes: readonly UnknownContrastEntry[];
  readonly antiHackBaseline: AntiHackBaseline;
}

export interface StaticCheckResult {
  readonly passed: boolean;
  readonly durationMs: number;
  readonly filesScanned: number;
  readonly diagnostics: readonly StaticDiagnostic[];
  readonly manifest: KikuManifest;
}

export interface OracleViolation {
  readonly id: string;
  readonly severity: "error" | "warn";
  readonly invariantId: InvariantId;
  readonly code: ViolationCode;
  readonly viewport: string;
  readonly statePath: readonly string[];
  readonly target: {
    readonly selector: string;
    readonly role: string | null;
    readonly textPreview: string | null;
    readonly sourceHint: string | null;
    readonly classes: readonly string[];
  };
  readonly measured: Record<string, number | string>;
  readonly occurrences: number;
  readonly fixHint: {
    readonly cause: string;
    /** Lowest predicted ratio across failing states. A split repair also needs darkToken. */
    readonly contrast?: {
      readonly token: string;
      readonly ratio: number;
      readonly theme?: string;
      readonly darkToken?: string;
    };
    readonly suggestedActions: readonly string[];
  };
  readonly screenshotPath?: string;
}

export interface RootCauseGroup {
  readonly key: string;
  readonly code: ViolationCode;
  readonly severity: "error" | "warn";
  readonly count: number;
  readonly sharedTarget: string;
  readonly affectedSelectors: readonly string[];
  readonly suggestedAction: string;
}

export interface ActionReview {
  readonly status: "saved" | "compared" | "incomplete";
  readonly reason?: string;
  readonly checks: readonly {
    readonly id: string;
    readonly action: string;
    readonly viewport: string;
    readonly target?: string;
    readonly outcome: "fixed" | "remaining" | "newlyIntroduced" | "passed" | "missing" | "firstFailure" | "firstPass";
  }[];
}

export interface KikuOracleReport {
  /** Chromium emulation only. No claim about a physical device. */
  readonly deviceProfile?: "chromium-iphone";
  /** Explicit interaction checks compared between builds or saved for a future review. */
  readonly actionReview?: ActionReview;
  /** Main-document navigation for the first requested viewport. */
  readonly httpStatus?: number;
  readonly finalUrl?: string;
  readonly schemaVersion: "1.0";
  readonly url: string;
  readonly mode: "route" | "component";
  readonly durationMs: number;
  readonly partial: boolean;
  readonly partialReasons?: readonly string[];
  readonly summary: {
    readonly passed: boolean;
    readonly errorCount: number;
    readonly warningCount: number;
    readonly pageErrors?: readonly string[];
    readonly widgetsDiscovered: number;
    readonly manifestWidgetsExpected: number | null;
    readonly statesExplored: number;
    /** Longest observed Escape-to-trigger focus return across this run, in milliseconds. */
    readonly maxFocusReturnMs?: number;
    readonly suppressedCount: number;
    readonly skippedComplexBackgroundCount: number;
    readonly skippedTouchModalCount?: number;
  };
  readonly violations: readonly OracleViolation[];
  readonly rootCauses?: readonly RootCauseGroup[];
  /** Comparison with the last complete run. Omitted for partial runs or missing baselines. */
  readonly delta?: {
    readonly fixed: readonly string[];
    readonly remaining: readonly string[];
    readonly newlyIntroduced: readonly string[];
  };
}

export interface MultiRouteVerifyEntry {
  readonly route: string;
  readonly url: string;
  readonly report: KikuOracleReport;
  /** Present if the initial navigation failed before verification could run. */
  readonly error?: { readonly message: string };
}

export interface MultiRouteVerifyReport {
  readonly schemaVersion: "1.0";
  readonly baseUrl: string;
  readonly durationMs: number;
  readonly partial: boolean;
  readonly partialReasons?: readonly string[];
  readonly summary: {
    readonly passed: boolean;
    readonly partial: boolean;
    readonly routesChecked: number;
    readonly routesFailed: number;
    readonly totalErrors: number;
    readonly totalWarnings: number;
    readonly totalWidgetsDiscovered: number;
  };
  readonly routes: readonly MultiRouteVerifyEntry[];
  /** Omitted unless every route has a delta. Comparable routes still expose their own deltas. */
  readonly delta?: {
    readonly fixed: readonly string[];
    readonly remaining: readonly string[];
    readonly newlyIntroduced: readonly string[];
  };
}

export type CompileBackend = "tailwind-v4" | "kiku-native";

export interface KikuStyleIR {
  readonly role: string;
  readonly variants: Readonly<Record<string, string>>;
  readonly layoutClasses: readonly string[];
}

export interface TransformResult {
  readonly code: string;
  readonly staticFolds: number;
  readonly dynamicLookups: number;
  readonly instrumentedElements: number;
  readonly usedUtilities: readonly string[];
  readonly usedElements: readonly string[];
}

export interface EmitCssResult {
  readonly css: string;
  readonly backend: CompileBackend;
  readonly bytes: number;
  readonly gzipBytes: number;
  readonly treeShaken: boolean;
  readonly layerOrder: readonly string[];
  readonly emittedRoleRules: number;
  readonly emittedLayoutRules: number;
}

export interface ContractInput {
  readonly $schema?: string;
  readonly extends?: string | ContractInput | readonly (string | ContractInput)[];
  readonly defaultTheme?: "light" | "dark";
  readonly themeSwitchStrategy?: ThemeSwitchStrategy;
  readonly layers?: readonly string[];
  readonly motion?: {
    readonly tokens?: Readonly<Record<string, MotionSpec>>;
    readonly reducedMotion?: "instant" | "opacity-only";
  };
  readonly aesthetics?: Partial<AestheticsContract>;
  readonly contrast?: Partial<VisualContract["contrast"]>;
  readonly surfaces?: Readonly<Record<string, string | Readonly<Record<string, string>>>>;
  readonly inks?: Readonly<Record<string, string | Readonly<Record<string, string>>>>;
  readonly borders?: Readonly<Record<string, string | Readonly<Record<string, string>>>>;
  readonly interactions?: Partial<Record<InteractionRole, Partial<InteractionSpec>>>;
  readonly roles?: Readonly<Record<string, RoleRecipe>>;
}

export function defineContract<const T extends ContractInput>(input: T): T {
  return input;
}
