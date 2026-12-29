import { describe, expect, test } from "bun:test";
import { formatOraclePretty } from "../src/formatters.ts";
import {
  buildRootCauseGroups,
  classifyRootCause,
  prioritizeViolationsByRootCause,
  selectPrioritizedViolations,
} from "../src/root-causes.ts";
import { VIOLATION_TO_INVARIANT, type KikuOracleReport, type OracleViolation } from "../src/types.ts";

function makeViolation(
  overrides: Partial<OracleViolation> & Pick<OracleViolation, "code"> & { selector?: string; classes?: string[]; role?: string | null }
): OracleViolation {
  const { selector = "#el", classes = [], role = null, ...rest } = overrides;
  return {
    id: `v-${rest.code}-${selector}`,
    severity: "error",
    invariantId: VIOLATION_TO_INVARIANT[rest.code],
    viewport: "1280x800",
    statePath: ["initial"],
    target: {
      selector,
      role,
      textPreview: null,
      sourceHint: null,
      classes,
    },
    measured: {},
    occurrences: 1,
    fixHint: {
      cause: `${rest.code} on ${selector}`,
      suggestedActions: [`Fix ${rest.code}`],
    },
    ...rest,
  };
}

describe("root-cause clustering & anti-starvation prioritization", () => {
  test("classifyRootCause derives deterministic keys from structured measured payloads", () => {
    const contrastLight = makeViolation({
      code: "COMPUTED_CONTRAST_FAIL",
      measured: { color: "rgb(161, 161, 170)", effectiveBg: "rgb(255, 255, 255)", required: 4.5 },
    });
    const contrastDark = makeViolation({
      code: "COMPUTED_CONTRAST_FAIL",
      statePath: ["initial", "theme:dark"],
      measured: { color: "rgb(161, 161, 170)", effectiveBg: "rgb(255, 255, 255)", required: 4.5 },
    });
    const contrastLarge = makeViolation({
      code: "COMPUTED_CONTRAST_FAIL",
      measured: { color: "rgb(161, 161, 170)", effectiveBg: "rgb(255, 255, 255)", required: 3 },
    });
    expect(classifyRootCause(contrastLight)?.key).not.toBe(classifyRootCause(contrastDark)?.key);
    expect(classifyRootCause(contrastLight)?.key).not.toBe(classifyRootCause(contrastLarge)?.key);

    // Dark-default apps record baseline findings with statePath: ["initial"] and alternate light findings with ["initial", "theme:light"].
    const darkBaseline = makeViolation({
      code: "COMPUTED_CONTRAST_FAIL",
      selector: "#dark-a",
      statePath: ["initial"],
      measured: { color: "rgb(113, 113, 122)", effectiveBg: "rgb(24, 24, 27)", required: 4.5 },
    });
    const darkBaseline2 = makeViolation({
      code: "COMPUTED_CONTRAST_FAIL",
      selector: "#dark-b",
      statePath: ["initial"],
      measured: { color: "rgb(113, 113, 122)", effectiveBg: "rgb(24, 24, 27)", required: 4.5 },
    });
    const altLightSameColors = makeViolation({
      code: "COMPUTED_CONTRAST_FAIL",
      selector: "#light-a",
      statePath: ["initial", "theme:light"],
      measured: { color: "rgb(113, 113, 122)", effectiveBg: "rgb(24, 24, 27)", required: 4.5 },
    });
    expect(classifyRootCause(darkBaseline, "dark")).toEqual({
      key: "contrast|rgb(113, 113, 122)|rgb(24, 24, 27)|dark|4.5",
      sharedTarget: "rgb(113, 113, 122) on rgb(24, 24, 27) (dark, >=4.5:1)",
    });
    expect(classifyRootCause(altLightSameColors, "dark")).toEqual({
      key: "contrast|rgb(113, 113, 122)|rgb(24, 24, 27)|light|4.5",
      sharedTarget: "rgb(113, 113, 122) on rgb(24, 24, 27) (light, >=4.5:1)",
    });
    const darkGroups = buildRootCauseGroups([darkBaseline, darkBaseline2, altLightSameColors], {
      defaultTheme: "dark",
    });
    expect(darkGroups).toHaveLength(1);
    expect(darkGroups[0]).toMatchObject({
      count: 2,
      sharedTarget: "rgb(113, 113, 122) on rgb(24, 24, 27) (dark, >=4.5:1)",
      affectedSelectors: ["#dark-a", "#dark-b"],
    });

    expect(
      classifyRootCause(
        makeViolation({ code: "FOCUS_OBSCURED", measured: { obscuredBy: ".site-header" } })
      )
    ).toEqual({ key: "focus-obscured|.site-header", sharedTarget: ".site-header" });

    expect(
      classifyRootCause(
        makeViolation({ code: "ANCESTOR_CLIPPING", measured: { ancestorSelector: ".card-shell" } })
      )
    ).toEqual({ key: "ancestor-clip|.card-shell", sharedTarget: ".card-shell" });

    expect(
      classifyRootCause(
        makeViolation({ code: "OVERLAY_OCCLUDED", measured: { occludedBy: ".sticky-nav" } })
      )
    ).toEqual({ key: "overlay-occluded|.sticky-nav", sharedTarget: ".sticky-nav" });

    expect(
      classifyRootCause(
        makeViolation({
          code: "BROKEN_ARIA_REFERENCE",
          measured: { reason: "dangling-reference", attribute: "aria-describedby", referencedId: "help-1" },
        })
      )
    ).toEqual({
      key: "aria-ref|dangling-reference|aria-describedby|help-1",
      sharedTarget: 'aria-describedby="help-1" (dangling-reference)',
    });

    expect(
      classifyRootCause(
        makeViolation({
          code: "FOCUS_RING_INVISIBLE",
          classes: ["px-4", "focus:outline-none", "rounded"],
        })
      )
    ).toEqual({ key: "focus-ring|.focus:outline-none", sharedTarget: ".focus:outline-none" });

    expect(classifyRootCause(makeViolation({ code: "HORIZONTAL_SCROLL" }))).toBeNull();
  });

  test("prioritizeViolationsByRootCause prevents high-frequency duplicates from starving distinct root causes", () => {
    const repeatedMuted = Array.from({ length: 25 }, (_, i) =>
      makeViolation({
        code: "COMPUTED_CONTRAST_FAIL",
        selector: `#note-${i + 1}`,
        measured: { color: "rgb(161, 161, 170)", effectiveBg: "rgb(244, 244, 245)", required: 4.5 },
        fixHint: { cause: "muted low contrast", suggestedActions: ["Switch text color to: text-ink-primary"] },
      })
    );
    const distinctBadge = makeViolation({
      code: "COMPUTED_CONTRAST_FAIL",
      selector: "#warn-badge",
      measured: { color: "rgb(202, 138, 4)", effectiveBg: "rgb(254, 249, 195)", required: 4.5 },
      fixHint: { cause: "badge low contrast", suggestedActions: ["Switch text color to: text-ink-primary"] },
    });
    const clipA = makeViolation({
      code: "ANCESTOR_CLIPPING",
      selector: "#pop-a",
      measured: { ancestorSelector: ".sidebar" },
    });
    const clipB = makeViolation({
      code: "ANCESTOR_CLIPPING",
      selector: "#pop-b",
      measured: { ancestorSelector: ".modal-body" },
    });
    const warnOnly = makeViolation({
      code: "TAP_TARGET_TOO_SMALL",
      severity: "warn",
      selector: "#tiny-warn",
      classes: ["icon-btn"],
      measured: { width: 32, height: 32, recommended: 44 },
    });
    const warnSecondRoot = makeViolation({
      code: "TAP_TARGET_TOO_SMALL",
      severity: "warn",
      selector: "#chip-warn",
      classes: ["chip-btn"],
      measured: { width: 28, height: 28, recommended: 44 },
    });

    const input = [...repeatedMuted, distinctBadge, clipA, clipB, warnOnly, warnSecondRoot];
    const { ordered, uniqueRootCount } = selectPrioritizedViolations(input, 20);
    expect(ordered).toHaveLength(20);
    expect(uniqueRootCount).toBe(6);
    // Tier 1: every distinct code (errors before warns), then Tier 2: additional distinct root causes (errors before warns), before any duplicate overflow.
    expect(ordered.slice(0, 6).map((v) => v.target.selector)).toEqual([
      "#note-1",
      "#pop-a",
      "#tiny-warn",
      "#warn-badge",
      "#pop-b",
      "#chip-warn",
    ]);
    expect(prioritizeViolationsByRootCause(input, 20).map((v) => v.target.selector)).toEqual(
      ordered.map((v) => v.target.selector)
    );
  });

  test("buildRootCauseGroups clusters count>=2 across full set beyond 20-item cap and omits singletons", () => {
    const repeatedMuted = Array.from({ length: 25 }, (_, i) =>
      makeViolation({
        code: "COMPUTED_CONTRAST_FAIL",
        selector: `#note-${i + 1}`,
        measured: { color: "rgb(161, 161, 170)", effectiveBg: "rgb(244, 244, 245)", required: 4.5 },
        fixHint: { cause: "muted low contrast", suggestedActions: ["Switch text color to: text-ink-primary"] },
      })
    );
    const singleBadge = makeViolation({
      code: "COMPUTED_CONTRAST_FAIL",
      selector: "#warn-badge",
      measured: { color: "rgb(202, 138, 4)", effectiveBg: "rgb(254, 249, 195)", required: 4.5 },
    });
    const stickyObscured = ["#a", "#b", "#c"].map((sel) =>
      makeViolation({
        code: "FOCUS_OBSCURED",
        selector: sel,
        measured: { obscuredBy: ".site-header", obscurerHeight: 115 },
        fixHint: { cause: "hidden under header", suggestedActions: ["Add scroll-padding-top >= 115px"] },
      })
    );
    const tinyWarns = ["#t1", "#t2", "#t3", "#t4"].map((sel) =>
      makeViolation({
        code: "TAP_TARGET_TOO_SMALL",
        severity: "warn",
        selector: sel,
        classes: ["icon-btn"],
        measured: { width: 32, height: 32, recommended: 44 },
      })
    );

    const groups = buildRootCauseGroups([...tinyWarns, singleBadge, ...stickyObscured, ...repeatedMuted]);
    expect(groups).toHaveLength(3);
    // Errors sorted before warns, then descending count
    expect(groups[0]).toMatchObject({
      code: "COMPUTED_CONTRAST_FAIL",
      severity: "error",
      count: 25,
      sharedTarget: "rgb(161, 161, 170) on rgb(244, 244, 245) (light, >=4.5:1)",
      affectedSelectors: ["#note-1", "#note-2", "#note-3", "#note-4", "#note-5"],
      suggestedAction: "Switch text color to: text-ink-primary",
    });
    expect(groups[1]).toMatchObject({
      code: "FOCUS_OBSCURED",
      severity: "error",
      count: 3,
      sharedTarget: ".site-header",
      affectedSelectors: ["#a", "#b", "#c"],
    });
    expect(groups[2]).toMatchObject({
      code: "TAP_TARGET_TOO_SMALL",
      severity: "warn",
      count: 4,
      sharedTarget: ".icon-btn (32x32px)",
    });

    // Singletons produce empty groups (zero noise)
    expect(buildRootCauseGroups([singleBadge])).toEqual([]);
  });

  test("formatOraclePretty renders Root causes block only when present", () => {
    const baseReport: KikuOracleReport = {
      schemaVersion: "1.0",
      url: "http://127.0.0.1/app",
      mode: "route",
      durationMs: 42,
      partial: false,
      summary: {
        passed: false,
        errorCount: 2,
        warningCount: 0,
        widgetsDiscovered: 0,
        manifestWidgetsExpected: null,
        statesExplored: 1,
        suppressedCount: 0,
        skippedComplexBackgroundCount: 0,
      },
      violations: [
        makeViolation({ code: "FOCUS_OBSCURED", selector: "#a", measured: { obscuredBy: ".site-header" } }),
        makeViolation({ code: "FOCUS_OBSCURED", selector: "#b", measured: { obscuredBy: ".site-header" } }),
      ],
    };

    expect(formatOraclePretty(baseReport)).not.toContain("Root causes");

    const withGroups: KikuOracleReport = {
      ...baseReport,
      rootCauses: buildRootCauseGroups(baseReport.violations),
    };
    const pretty = formatOraclePretty(withGroups);
    expect(pretty).toContain("Root causes (fix once to clear repeated findings):");
    expect(pretty).toContain("[error] FOCUS_OBSCURED x2 — .site-header (e.g. #a, #b)");
  });
});

test("dialog repairs group only the same action, direction, axis and target across viewports", () => {
  const examples: OracleViolation[] = [
    ...["x", "y"].map(axis => makeViolation({ code: "MODAL_SCROLL_BLOCKED", measured: { axis } })),
    makeViolation({ code: "MODAL_SCROLL_BLOCKED", selector: "#other", measured: { axis: "x" } }),
    makeViolation({ code: "FOCUS_NOT_MOVED_IN" }),
    makeViolation({ code: "FOCUS_TRAP_ESCAPE", measured: { direction: "forward" } }),
    makeViolation({ code: "FOCUS_TRAP_ESCAPE", measured: { direction: "backward" } }),
    makeViolation({ code: "ESCAPE_NOT_CLOSED" }),
    makeViolation({ code: "FOCUS_NOT_RESTORED" }),
  ];
  const groups = buildRootCauseGroups(examples.flatMap(v => [v, { ...v, viewport: "390x760" }]));
  expect(groups).toHaveLength(examples.length);
  expect(groups.every(g => g.count === 2 && !g.suggestedAction.startsWith("Fix "))).toBe(true);
  for (const group of groups.filter(g => g.code === "MODAL_SCROLL_BLOCKED")) {
    expect(group.suggestedAction).toMatch(/touchmove.*preventDefault\(\).*background/);
    expect(group.sharedTarget).toContain(group.affectedSelectors[0]!);
  }
  expect(classifyRootCause(makeViolation({ code: "MODAL_SCROLL_BLOCKED" }))).toBeNull();
});

test("keyboard grouping separates the key, widget and observed failure mechanism", () => {
  const measurements: OracleViolation["measured"][] = [
    { key: "ArrowDown" }, { key: "ArrowDown", pointerOverride: 1 }, { key: "Tab" },
    { key: "Tab", focusLost: 1 }, { key: "Tab", inert: 1 }, { key: "typeahead" },
    { key: "typeahead", hiddenPrefix: 1 }, { key: "Home" }, { key: "End" }, { key: "Enter/Space" },
    { key: "Home", role: "tab" }, { key: "Home", role: "combobox" },
  ];
  const findings = measurements.map(measured => makeViolation({ code: "KEYBOARD_NAV_BROKEN", measured }));
  const groups = buildRootCauseGroups([...findings, ...findings], { maxGroups: 20 });
  expect(groups).toHaveLength(findings.length);
  expect(groups.every(g => g.count === 2)).toBe(true);
  expect(groups.some(g => g.suggestedAction.includes("pointerenter"))).toBe(true);
  expect(groups.some(g => g.suggestedAction.includes("aria-hidden"))).toBe(true);
  expect(classifyRootCause(makeViolation({ code: "KEYBOARD_NAV_BROKEN" }))).toBeNull();
});
