import type { OracleViolation, RootCauseGroup } from "./types.ts";

export interface ClassifiedRootCause {
  readonly key: string;
  readonly sharedTarget: string;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function keyboardRepair(v: OracleViolation): string {
  const m = v.measured;
  const role = m.role ?? v.target.role;
  if (m.pointerOverride) return "Ignore pointerenter from scrolling under a stationary pointer. Keep the keyboard highlight until the pointer moves.";
  if (m.hiddenPrefix || m.key === "typeahead") return "Match menu typeahead against the accessible name. Exclude aria-hidden prefixes from the search text.";
  if (m.focusLost) return "Move focus inside the popover before removing its Tab guard so focus cannot fall back to the page.";
  if (m.key === "Tab") {
    if (m.inert) return "Keep the open listbox and its ancestors out of the inert background. Let Tab reach its options and exit.";
    return "Let Tab close the menu and move focus to the next control. Remove preventDefault() from the Tab handler.";
  }
  if (m.key === "Home" || m.key === "End") {
    if (role === "tab" || m.tabCount) return `On ${m.key}, focus the ${m.key === "Home" ? "first" : "last"} tab that is enabled.`;
    return `When the combobox is closed, let ${m.key} run without preventDefault() so the caret moves. Navigate options only while open.`;
  }
  if (m.key === "Enter/Space") return 'Prefer a native <button type="button">. Otherwise handle Enter and Space once and prevent Space from scrolling.';
  return v.fixHint.suggestedActions[0] ?? v.fixHint.cause;
}

export function interactionRepair(v: OracleViolation): string | undefined {
  switch (v.code) {
    case "MODAL_SCROLL_BLOCKED":
      return "In the touchmove handler, call preventDefault() only on the background. Allow native scrolling inside the dialog.";
    case "FOCUS_TRAP_ESCAPE":
      if (v.measured.direction === "backward") return "Wrap Shift+Tab from the first focusable control to the last inside the modal.";
      if (v.measured.direction === "forward") return "Wrap Tab from the last focusable control to the first inside the modal.";
      return "Keep Tab and Shift+Tab inside the modal. Wrap from the last focusable control to the first and back.";
    case "FOCUS_NOT_MOVED_IN":
      return "After the dialog opens, move focus to a meaningful control inside it or a heading with tabindex=-1.";
    case "ESCAPE_NOT_CLOSED":
      return "Handle Escape on the topmost overlay, close it and stop the event from also closing its parent.";
    case "FOCUS_NOT_RESTORED":
      return "Save the opener before opening. After close, call focus() on it once it is visible and no longer inert.";
    case "KEYBOARD_NAV_BROKEN":
      return keyboardRepair(v);
  }
}

export function resolveContrastTheme(statePath: readonly string[], defaultTheme: string): string {
  const explicit = statePath.find((step) => step.startsWith("theme:"));
  if (explicit) {
    const name = explicit.slice("theme:".length).trim();
    if (name.length > 0) return name;
  }
  return defaultTheme;
}

/**
 * Derive a deterministic shared root-cause key strictly from structured `measured` fields
 * and target metadata (never brittle prose parsing). Returns `null` when a violation does
 * not have a well-defined shared root cause.
 */
export function classifyRootCause(v: OracleViolation, defaultTheme = "light"): ClassifiedRootCause | null {
  const m = v.measured;
  const classList = v.target.classes.map((c) => c.trim()).filter((c) => c.length > 0);
  const classSig = classList.length > 0 ? classList.slice(0, 3).map((c) => `.${c}`).join("") : null;

  switch (v.code) {
    case "COMPUTED_CONTRAST_FAIL": {
      const color = asNonEmptyString(m.color);
      const bg = asNonEmptyString(m.effectiveBg);
      if (!color || !bg) return null;
      const theme = resolveContrastTheme(v.statePath, defaultTheme);
      const req = typeof m.required === "number" ? m.required : null;
      return {
        key: `contrast|${color}|${bg}|${theme}${req !== null ? `|${req}` : ""}`,
        sharedTarget: `${color} on ${bg} (${theme}${req !== null ? `, >=${req}:1` : ""})`,
      };
    }
    case "MODAL_SCROLL_BLOCKED": {
      if (m.axis !== "x" && m.axis !== "y") return null;
      return {
        key: `modal-scroll|${m.axis}|${v.target.selector}`,
        sharedTarget: `${v.target.selector} (${m.axis} axis)`,
      };
    }
    case "FOCUS_NOT_MOVED_IN":
    case "FOCUS_TRAP_ESCAPE":
    case "ESCAPE_NOT_CLOSED":
    case "FOCUS_NOT_RESTORED": {
      const direction = v.code === "FOCUS_TRAP_ESCAPE" ? asNonEmptyString(m.direction) : null;
      return {
        key: `${v.code}|${direction ?? ""}|${v.target.selector}`,
        sharedTarget: direction ? `${v.target.selector} (${direction})` : v.target.selector,
      };
    }
    case "KEYBOARD_NAV_BROKEN": {
      const key = asNonEmptyString(m.key);
      if (!key) return null;
      const role = asNonEmptyString(m.role) ?? v.target.role;
      const flags = ["pointerOverride", "focusLost", "hiddenPrefix", "inert", "defaultPrevented", "witnessKey", "tabCount"]
        .filter(name => m[name]);
      return {
        key: `keyboard|${key}|${role ?? ""}|${flags.join(",")}|${v.target.selector}`,
        sharedTarget: `${v.target.selector} (${[key, role].filter(Boolean).join(", ")})`,
      };
    }
    case "FOCUS_OBSCURED": {
      const obscurer = asNonEmptyString(m.obscuredBy);
      if (!obscurer) return null;
      return {
        key: `focus-obscured|${obscurer}`,
        sharedTarget: obscurer,
      };
    }
    case "ANCESTOR_CLIPPING": {
      const ancestor = asNonEmptyString(m.ancestorSelector);
      if (!ancestor) return null;
      return {
        key: `ancestor-clip|${ancestor}`,
        sharedTarget: ancestor,
      };
    }
    case "OVERLAY_OCCLUDED": {
      const occluder = asNonEmptyString(m.occludedBy);
      if (!occluder) return null;
      return {
        key: `overlay-occluded|${occluder}`,
        sharedTarget: occluder,
      };
    }
    case "BROKEN_ARIA_REFERENCE": {
      const reason = asNonEmptyString(m.reason);
      const attr = asNonEmptyString(m.attribute);
      const refId = asNonEmptyString(m.referencedId);
      if (!reason || !attr || !refId) return null;
      return {
        key: `aria-ref|${reason}|${attr}|${refId}`,
        sharedTarget: `${attr}="${refId}" (${reason})`,
      };
    }
    case "NESTED_INTERACTIVE": {
      const outer = asNonEmptyString(m.outerSelector);
      if (!outer) return null;
      return {
        key: `nested-interactive|${outer}`,
        sharedTarget: outer,
      };
    }
    case "ELEMENT_OVERLAP": {
      const collides = asNonEmptyString(m.collidesWith);
      if (!collides) return null;
      return {
        key: `overlap|${collides}`,
        sharedTarget: collides,
      };
    }
    case "INVALID_ARIA_STATE": {
      const attr = asNonEmptyString(m.attribute);
      const val = typeof m.value === "string" ? m.value : null;
      if (!attr || val === null) return null;
      return {
        key: `invalid-aria|${attr}|${val}`,
        sharedTarget: `${attr}="${val}"`,
      };
    }
    case "NESTED_ESCAPE_CLOSED_PARENT": {
      const parent = asNonEmptyString(m.parentSelector);
      if (!parent) return null;
      return {
        key: `nested-escape|${parent}`,
        sharedTarget: parent,
      };
    }
    case "AI_SLOP_PATTERN": {
      const pattern = asNonEmptyString(m.pattern);
      if (!pattern) return null;
      if (classSig) {
        return {
          key: `ai-slop|${pattern}|${classSig}`,
          sharedTarget: `${classSig} (${pattern})`,
        };
      }
      return {
        key: `ai-slop|${pattern}`,
        sharedTarget: pattern,
      };
    }
    case "BROKEN_MEDIA": {
      const reason = asNonEmptyString(m.reason);
      if (!reason) return null;
      if (reason === "broken-image") {
        const src = asNonEmptyString(m.src);
        if (!src) return null;
        return {
          key: `broken-media|broken-image|${src}`,
          sharedTarget: src,
        };
      }
      if (reason === "aspect-ratio-distortion" && classSig) {
        return {
          key: `broken-media|distortion|${classSig}`,
          sharedTarget: classSig,
        };
      }
      return null;
    }
    case "FOCUS_RING_INVISIBLE": {
      const suppressClass = classList.find((c) => /^(?:(?:focus|focus-visible):)?outline-(?:none|0)$/.test(c));
      if (suppressClass) {
        return {
          key: `focus-ring|.${suppressClass}`,
          sharedTarget: `.${suppressClass}`,
        };
      }
      if (classSig) {
        return {
          key: `focus-ring|${classSig}`,
          sharedTarget: classSig,
        };
      }
      const role = asNonEmptyString(v.target.role);
      if (role) {
        return {
          key: `focus-ring|role:${role}`,
          sharedTarget: role,
        };
      }
      return null;
    }
    case "TAP_TARGET_TOO_SMALL": {
      const w = typeof m.width === "number" ? m.width : null;
      const h = typeof m.height === "number" ? m.height : null;
      if (w === null || h === null) return null;
      if (classSig) {
        return {
          key: `tap-target|${v.severity}|${w}x${h}|${classSig}`,
          sharedTarget: `${classSig} (${w}x${h}px)`,
        };
      }
      const role = asNonEmptyString(v.target.role);
      if (role) {
        return {
          key: `tap-target|${v.severity}|${w}x${h}|role:${role}`,
          sharedTarget: `${role} (${w}x${h}px)`,
        };
      }
      return null;
    }
    default:
      return null;
  }
}

/**
 * 3-tier deterministic candidate ordering that guarantees every distinct violation code
 * appears first, then every additional distinct root cause (errors before warns) before
 * any duplicate overflow instances:
 *   Tier 1: first violation per distinct `code` (errors before warns)
 *   Tier 2: first violation per distinct `(severity, code, rootCauseKey)` (errors before warns)
 *   Tier 3: remaining duplicate overflow instances (errors before warns)
 */
export function selectPrioritizedViolations(
  violations: readonly OracleViolation[],
  cap = 20,
  defaultTheme = "light"
): { readonly ordered: OracleViolation[]; readonly uniqueRootCount: number } {
  const firstPerCodeErrors: OracleViolation[] = [];
  const firstPerCodeWarns: OracleViolation[] = [];
  const firstPerRootErrors: OracleViolation[] = [];
  const firstPerRootWarns: OracleViolation[] = [];
  const overflowErrors: OracleViolation[] = [];
  const overflowWarns: OracleViolation[] = [];

  const seenCodes = new Set<string>();
  const seenRootKeys = new Set<string>();

  for (const v of violations) {
    const classified = classifyRootCause(v, defaultTheme);
    const rootBucket = classified ? `${v.severity}|${v.code}|${classified.key}` : null;
    const isError = v.severity === "error";

    if (!seenCodes.has(v.code)) {
      seenCodes.add(v.code);
      if (rootBucket) seenRootKeys.add(rootBucket);
      (isError ? firstPerCodeErrors : firstPerCodeWarns).push(v);
    } else if (rootBucket && !seenRootKeys.has(rootBucket)) {
      seenRootKeys.add(rootBucket);
      (isError ? firstPerRootErrors : firstPerRootWarns).push(v);
    } else {
      (isError ? overflowErrors : overflowWarns).push(v);
    }
  }

  const uniqueTier = [
    ...firstPerCodeErrors,
    ...firstPerCodeWarns,
    ...firstPerRootErrors,
    ...firstPerRootWarns,
  ];
  const ordered = [...uniqueTier, ...overflowErrors, ...overflowWarns].slice(0, cap);
  const uniqueRootCount = Math.min(uniqueTier.length, ordered.length);
  return { ordered, uniqueRootCount };
}

export function prioritizeViolationsByRootCause(
  violations: readonly OracleViolation[],
  cap = 20,
  defaultTheme = "light"
): OracleViolation[] {
  return selectPrioritizedViolations(violations, cap, defaultTheme).ordered;
}

export interface BuildRootCauseGroupsOptions {
  readonly maxGroups?: number;
  readonly maxSelectors?: number;
  readonly actionLimit?: number;
  readonly defaultTheme?: string;
  readonly truncate?: (text: string, maxChars: number) => string;
}

/**
 * Cluster all deduplicated violations (prior to truncation/capping) into compact root-cause
 * groups so AI agents can fix one shared ancestor/token/style once and clear N violations in
 * a single turn. Emits only groups with `count >= 2` (zero noise on clean or single-hit pages).
 */
export function buildRootCauseGroups(
  allDeduped: readonly OracleViolation[],
  options?: BuildRootCauseGroupsOptions
): RootCauseGroup[] {
  const maxGroups = options?.maxGroups ?? 8;
  const maxSelectors = options?.maxSelectors ?? 5;
  const actionLimit = options?.actionLimit ?? 180;
  const defaultTheme = options?.defaultTheme ?? "light";
  const truncate = options?.truncate ?? ((text: string, maxChars: number) => text.slice(0, maxChars));

  type Accumulator = {
    key: string;
    code: OracleViolation["code"];
    severity: "error" | "warn";
    count: number;
    sharedTarget: string;
    selectors: string[];
    selectorSet: Set<string>;
    suggestedAction: string;
  };

  const buckets = new Map<string, Accumulator>();

  for (const v of allDeduped) {
    const classified = classifyRootCause(v, defaultTheme);
    if (!classified) continue;
    const bucketKey = `${v.severity}|${v.code}|${classified.key}`;
    let acc = buckets.get(bucketKey);
    if (!acc) {
      const action = interactionRepair(v) ?? v.fixHint.suggestedActions[0] ?? v.fixHint.cause;
      acc = {
        key: classified.key,
        code: v.code,
        severity: v.severity,
        count: 0,
        sharedTarget: classified.sharedTarget,
        selectors: [],
        selectorSet: new Set<string>(),
        suggestedAction: truncate(action, actionLimit),
      };
      buckets.set(bucketKey, acc);
    }
    acc.count += 1;
    const boundedSelector = v.target.selector.slice(0, 80);
    if (acc.selectors.length < maxSelectors && !acc.selectorSet.has(boundedSelector)) {
      acc.selectorSet.add(boundedSelector);
      acc.selectors.push(boundedSelector);
    }
  }

  return Array.from(buckets.values())
    .filter((acc) => acc.count >= 2)
    .sort((a, b) => {
      if (a.severity !== b.severity) return a.severity === "error" ? -1 : 1;
      if (b.count !== a.count) return b.count - a.count;
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    })
    .slice(0, maxGroups)
    .map((acc) => ({
      key: acc.key,
      code: acc.code,
      severity: acc.severity,
      count: acc.count,
      sharedTarget: truncate(acc.sharedTarget, 120),
      affectedSelectors: acc.selectors,
      suggestedAction: acc.suggestedAction,
    }));
}
