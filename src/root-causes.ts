import type { OracleViolation, RootCauseGroup } from "./types.ts";

export interface ClassifiedRootCause {
  readonly key: string;
  readonly sharedTarget: string;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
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
      const action = v.fixHint.suggestedActions[0] ?? v.fixHint.cause;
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
