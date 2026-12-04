// SPDX-License-Identifier: MIT
import { contrastRatio, parseCssColor } from "../src/color.ts";
import { themes, tokens } from "./tokens.ts";

type ColorGroup = "surfaces" | "inks" | "borders" | "focus";
type ColorRef = { [G in ColorGroup]: `${G}.${keyof typeof tokens[G] & string}` }[ColorGroup];
type Rule = readonly [role: string, state: string, fg: ColorRef, bg: ColorRef, minRatio: 3 | 4.5 | 7];
const neutral = ["canvas", "card", "sunken", "raised"] as const;
const tones = ["info", "success", "warning", "danger"] as const;
const ring = (role: string): Rule[] => [
  ...neutral.map((bg): Rule => [role, "focus: adjacent surface", "focus.ring", `surfaces.${bg}`, 3]),
  [role, "focus: offset", "focus.ring", "focus.offset", 3],
];
const buttonStates = (variant: string, fg: ColorRef, bg: ColorRef, minRatio: Rule[4]): Rule[] =>
  ["default", "hover", "focus-visible", "disabled"]
    .map((state) => ["button", `${variant} ${state}`, fg, bg, minRatio]);
// Each row records an allowed use. Hover and disabled preserve the same opaque colors.
const patternControls = [
  "native-select", "date-time-input", "otp-pin-input", "tag-input", "multi-select-chips",
  "inline-edit", "file-dropzone", "stepper-wizard", "sticky-action-bar", "floating-label-input",
  "data-table-filter", "confirm-dialog", "date-range-presets", "password-toggle", "character-counter",
] as const;
const morePatterns: Rule[] = [
  ...patternControls.flatMap((role): Rule[] => [
    [role, "field text", "inks.primary", "surfaces.card", 7],
    [role, "field boundary inside", "borders.control", "surfaces.card", 3],
    [role, "field boundary outside", "borders.control", "surfaces.canvas", 3],
    ...ring(role),
  ]),
  ...["date-time-input", "inline-edit", "stepper-wizard"].flatMap((role): Rule[] => [
    [role, "invalid field inside", "borders.danger", "surfaces.card", 3],
    [role, "invalid field outside", "borders.danger", "surfaces.canvas", 3],
  ]),
  ["native-select", "selected or highlighted option", "inks.on-accent", "surfaces.accent", 4.5],
  ["color-swatch-picker", "label", "inks.primary", "surfaces.canvas", 7],
  ...(["accent", "info", "warning", "danger"] as const).map((tone): Rule =>
    ["color-swatch-picker", `${tone} chip and selected ring`, `surfaces.${tone}`, "surfaces.canvas", 3]),
  ["star-rating", "unfilled star", "inks.primary", "surfaces.canvas", 3],
  ["star-rating", "filled star", "surfaces.accent", "surfaces.canvas", 3],
  ...["color-swatch-picker", "star-rating", "tree-view", "banner-strip"].flatMap((role): Rule[] => [
    [role, "group boundary", "borders.subtle", "surfaces.canvas", 3],
    ...ring(role),
  ]),
  ["meter-gauge", "fill against track", "surfaces.accent", "surfaces.sunken", 3],
  ["meter-gauge", "value", "inks.primary", "surfaces.canvas", 7],
  ...["split-button", "hover-card", "multi-select-chips", "context-menu"].flatMap((role): Rule[] => [
    [role, "popup text", "inks.primary", "surfaces.raised", 7],
    [role, "popup border", "borders.control", "surfaces.raised", 3],
    [role, "popup border against page", "borders.control", "surfaces.canvas", 3],
  ]),
  ...["split-button", "hover-card", "context-menu"].flatMap(ring),
  ["split-button", "destination link", "surfaces.accent", "surfaces.raised", 4.5],
  ["split-button", "primary action", "inks.on-accent", "surfaces.accent", 4.5],
  ["split-button", "secondary action", "inks.primary", "surfaces.sunken", 7],
  ["split-button", "secondary boundary", "borders.control", "surfaces.sunken", 3],
  ["split-button", "primary button against secondary fill", "surfaces.accent", "surfaces.sunken", 3],
  ["hover-card", "trigger", "inks.primary", "surfaces.sunken", 7],
  ["hover-card", "trigger boundary", "borders.control", "surfaces.sunken", 3],
  ["multi-select-chips", "trigger", "inks.primary", "surfaces.sunken", 7],
  ["multi-select-chips", "trigger boundary", "borders.control", "surfaces.sunken", 3],
  ...["split-button", "bottom-sheet"].flatMap((role): Rule[] => [
    [role, "dialog text", "inks.primary", "surfaces.card", 7],
    [role, "dialog boundary", "borders.default", "surfaces.card", 3],
    [role, "close action", "inks.primary", "surfaces.sunken", 7],
    [role, "close action boundary", "borders.control", "surfaces.sunken", 3],
  ]),
  ...ring("bottom-sheet"),
  ...["tree-view", "banner-strip"].flatMap((role): Rule[] => [
    [role, "disclosure text", "inks.primary", "surfaces.card", 7],
    [role, "disclosure border inside", "borders.subtle", "surfaces.card", 3],
    [role, "disclosure symbol", "surfaces.accent", "surfaces.card", 3],
  ]),
  ["banner-strip", "accent boundary inside", "surfaces.accent", "surfaces.card", 3],
  ["banner-strip", "accent boundary outside", "surfaces.accent", "surfaces.canvas", 3],
  ["timeline", "guide", "borders.subtle", "surfaces.canvas", 3],
  ["timeline", "marker", "surfaces.accent", "surfaces.canvas", 3],
  ["timeline", "timestamp", "inks.secondary", "surfaces.canvas", 4.5],
  ["timeline", "entry text", "inks.primary", "surfaces.canvas", 7],
  ["kpi-stat-card", "metric", "inks.primary", "surfaces.card", 7],
  ["kpi-stat-card", "card border inside", "borders.subtle", "surfaces.card", 3],
  ["kpi-stat-card", "card border outside", "borders.subtle", "surfaces.canvas", 3],
  ["kpi-stat-card", "trend badge", "inks.on-success", "surfaces.success", 4.5],
  ["empty-state", "neutral badge", "inks.primary", "surfaces.sunken", 7],
  ["empty-state", "guidance", "inks.primary", "surfaces.raised", 7],
  ["empty-state", "action links", "surfaces.accent", "surfaces.raised", 4.5],
  ["empty-state", "card border inside", "borders.subtle", "surfaces.raised", 3],
  ["empty-state", "card border outside", "borders.subtle", "surfaces.canvas", 3],
  ...ring("empty-state"),
  ...(["card", "raised", "sunken"] as const).flatMap((bg): Rule[] => [
    ["bento-grid", "tile text", "inks.primary", `surfaces.${bg}`, 7],
    ["bento-grid", "tile border inside", "borders.subtle", `surfaces.${bg}`, 3],
  ]),
  ["bento-grid", "tile border outside", "borders.subtle", "surfaces.canvas", 3],
  ...["tag-input", "multi-select-chips", "file-dropzone"].flatMap((role): Rule[] => [
    [role, "remove button", "inks.primary", "surfaces.sunken", 7],
    [role, "remove button border", "borders.control", "surfaces.sunken", 3],
    [role, "status text", "inks.primary", "surfaces.canvas", 7],
  ]),
  ["multi-select-chips", "filter boundary against popup", "borders.control", "surfaces.raised", 3],
  ["multi-select-chips", "filter icon and placeholder", "inks.secondary", "surfaces.card", 4.5],
  ["multi-select-chips", "selected checkmark", "inks.on-accent", "surfaces.accent", 4.5],
  ...(["raised", "sunken"] as const).flatMap((bg): Rule[] => [
    ["multi-select-chips", "checkbox boundary", "borders.control", `surfaces.${bg}`, 3],
    ["multi-select-chips", "selected checkbox boundary", "surfaces.accent", `surfaces.${bg}`, 3],
  ]),
  ...["multi-select-chips", "context-menu"].flatMap((role): Rule[] => [
    [role, "highlighted option text", "inks.primary", "surfaces.sunken", 7],
    [role, "highlighted option border", "borders.control", "surfaces.sunken", 3],
  ]),
  ["context-menu", "trigger", "inks.on-accent", "surfaces.accent", 4.5],
  ["resizable-split-pane", "pane text", "inks.primary", "surfaces.canvas", 7],
  ["resizable-split-pane", "pane boundary", "borders.control", "surfaces.canvas", 3],
  ["resizable-split-pane", "drag handle", "surfaces.accent", "surfaces.canvas", 3],
  ...ring("resizable-split-pane"),
  ["inline-edit", "edit button", "inks.primary", "surfaces.card", 7],
  ["file-dropzone", "dragging boundary inside", "surfaces.accent", "surfaces.sunken", 3],
  ["file-dropzone", "dragging boundary outside", "surfaces.accent", "surfaces.canvas", 3],
  ["file-dropzone", "dragging text", "inks.primary", "surfaces.sunken", 7],
  ["file-dropzone", "input boundary while dragging", "borders.control", "surfaces.sunken", 3],
  ["file-dropzone", "file selector button", "inks.primary", "surfaces.sunken", 7],
  ["file-dropzone", "file selector boundary", "borders.control", "surfaces.sunken", 3],
  ["stepper-wizard", "primary action", "inks.on-accent", "surfaces.accent", 4.5],
  ["stepper-wizard", "back action", "inks.primary", "surfaces.sunken", 7],
  ["stepper-wizard", "back action boundary", "borders.control", "surfaces.sunken", 3],
];
const expandedPatterns: Rule[] = [
  ...["kbd-shortcut", "hotkey-help-dialog"].flatMap((role): Rule[] => [
    [role, "keycap text", "inks.primary", "surfaces.sunken", 7],
    [role, "keycap border", "borders.subtle", "surfaces.sunken", 3],
    [role, "keycap border against container", "borders.subtle",
      role === "kbd-shortcut" ? "surfaces.canvas" : "surfaces.card", 3],
  ]),
  ["kbd-shortcut", "shortcut label and joiner", "inks.primary", "surfaces.canvas", 7],
  ["description-list", "terms and values", "inks.primary", "surfaces.canvas", 7],
  ["diff-view", "unchanged line", "inks.primary", "surfaces.canvas", 7],
  ["diff-view", "frame against page", "borders.subtle", "surfaces.canvas", 3],
  ["diff-view", "added line", "inks.on-success", "surfaces.success", 4.5],
  ["diff-view", "removed line", "inks.on-danger", "surfaces.danger", 4.5],
  ...tones.map((tone): Rule => ["status-dot", `${tone} text and symbol`, `inks.on-${tone}`, `surfaces.${tone}`, 4.5]),
  ["sticky-action-bar", "settings text", "inks.primary", "surfaces.canvas", 7],
  ["sticky-action-bar", "edge against scroll area", "borders.subtle", "surfaces.canvas", 3],
  ["sticky-action-bar", "toolbar edge against toolbar", "borders.subtle", "surfaces.card", 3],
  ["aspect-media-card", "hills against sky", "surfaces.accent", "surfaces.sunken", 3],
  ["aspect-media-card", "sun against sky", "surfaces.warning", "surfaces.sunken", 3],
  ...["aspect-media-card", "masonry-columns", "master-detail-list"].flatMap((role): Rule[] => [
    [role, "card content", "inks.primary", "surfaces.card", 7],
    [role, "card border inside", "borders.subtle", "surfaces.card", 3],
    [role, "card border outside", "borders.subtle", "surfaces.canvas", 3],
  ]),
  ["floating-label-input", "label, resting and floated", "inks.secondary", "surfaces.card", 4.5],
  ["data-table-filter", "search hint and icon", "inks.secondary", "surfaces.card", 4.5],
  ["data-table-filter", "caption, rows, and empty state", "inks.primary", "surfaces.card", 7],
  ["data-table-filter", "column headers", "inks.primary", "surfaces.sunken", 7],
  ...(["canvas", "card", "sunken"] as const).map((bg): Rule =>
    ["data-table-filter", "table and row boundaries", "borders.subtle", `surfaces.${bg}`, 3]),
  ["data-table-filter", "selected or highlighted option", "inks.on-accent", "surfaces.accent", 4.5],
  ...["confirm-dialog", "hotkey-help-dialog"].flatMap((role): Rule[] => [
    [role, "dialog text", "inks.primary", "surfaces.card", 7],
    [role, "dialog border", "borders.default", "surfaces.card", 3],
  ]),
  ["date-range-presets", "invalid field inside", "borders.danger", "surfaces.card", 3],
  ["date-range-presets", "invalid field against page", "borders.danger", "surfaces.canvas", 3],
  ["character-counter", "near the limit", "inks.on-warning", "surfaces.warning", 4.5],
  ["tree-keyboard", "item and expansion arrow", "inks.primary", "surfaces.canvas", 7],
  ["tree-keyboard", "selected item and expansion arrow", "inks.primary", "surfaces.sunken", 7],
  ...ring("tree-keyboard"),
  ...["data-table-filter", "confirm-dialog", "date-range-presets", "character-counter", "tree-keyboard"].map((role): Rule =>
    [role, "status text", "inks.primary", "surfaces.canvas", 7]),
  ...["sticky-action-bar", "confirm-dialog", "date-range-presets", "password-toggle", "hotkey-help-dialog", "master-detail-list"].flatMap((role): Rule[] => [
    [role, "secondary action text", "inks.primary", "surfaces.sunken", 7],
    [role, "secondary action border", "borders.control", "surfaces.sunken", 3],
    ...ring(role).filter(() => !patternControls.some((control) => control === role)),
  ]),
  ...["sticky-action-bar", "hotkey-help-dialog"].map((role): Rule =>
    [role, "primary action text", "inks.on-accent", "surfaces.accent", 4.5]),
  ["sticky-action-bar", "primary action edge", "surfaces.accent", "surfaces.card", 3],
  ["hotkey-help-dialog", "primary action edge", "surfaces.accent", "surfaces.canvas", 3],
  ["confirm-dialog", "destructive action text", "inks.on-danger", "surfaces.danger", 4.5],
  ["confirm-dialog", "destructive trigger edge", "surfaces.danger", "surfaces.canvas", 3],
  ["confirm-dialog", "destructive submit edge", "surfaces.danger", "surfaces.card", 3],
];
const wave4Patterns: Rule[] = [
  ["avatar-group", "monogram", "inks.on-accent", "surfaces.accent", 4.5],
  ["avatar-group", "overflow count", "inks.primary", "surfaces.sunken", 7],
  ["avatar-group", "overflow border", "borders.control", "surfaces.sunken", 3],
  ...["pricing-card", "hero-banner"].flatMap((role): Rule[] => [
    [role, "surface text", "inks.primary", "surfaces.raised", 7],
    [role, "badge", "inks.on-accent", "surfaces.accent", 4.5],
    [role, "action text", "inks.primary", "surfaces.sunken", 7],
    [role, "action border", "borders.control", "surfaces.sunken", 3],
    ...ring(role),
  ]),
  ...["testimonial-card", "metric-sparkline", "notification-item", "segmented-progress", "sidebar-nav", "file-attachment", "reading-progress"].flatMap((role): Rule[] => [
    [role, "card text", "inks.primary", "surfaces.card", 7],
    [role, "secondary text", "inks.secondary", "surfaces.card", 4.5],
    [role, "card border inside", "borders.subtle", "surfaces.card", 3],
  ]),
  ["testimonial-card", "quote accent bar", "surfaces.accent", "surfaces.card", 3],
  ["chat-bubble", "incoming text", "inks.primary", "surfaces.sunken", 7],
  ["chat-bubble", "incoming timestamp", "inks.secondary", "surfaces.sunken", 4.5],
  ["chat-bubble", "outgoing text", "inks.on-accent", "surfaces.accent", 4.5],
  ["metric-sparkline", "sparkline stroke", "surfaces.accent", "surfaces.card", 3],
  ["metric-sparkline", "trend badge", "inks.on-success", "surfaces.success", 4.5],
  ["notification-item", "unread badge", "inks.on-info", "surfaces.info", 4.5],
  ...ring("notification-item"),
  ["feature-comparison", "table text", "inks.primary", "surfaces.card", 7],
  ["feature-comparison", "header text", "inks.primary", "surfaces.sunken", 7],
  ["feature-comparison", "row border", "borders.subtle", "surfaces.card", 3],
  ...["callout-checklist", "key-value-bar", "footer-links", "copy-code-block"].flatMap((role): Rule[] => [
    [role, "sunken text", "inks.primary", "surfaces.sunken", 7],
    [role, "sunken secondary", "inks.secondary", "surfaces.sunken", 4.5],
    [role, "sunken border", "borders.subtle", "surfaces.sunken", 3],
  ]),
  ["callout-checklist", "done badge", "inks.on-success", "surfaces.success", 4.5],
  ["callout-checklist", "pending badge", "inks.on-warning", "surfaces.warning", 4.5],
  ["segmented-progress", "accent segment", "surfaces.accent", "surfaces.sunken", 3],
  ["segmented-progress", "info segment", "surfaces.info", "surfaces.sunken", 3],
  ["segmented-progress", "warning segment", "surfaces.warning", "surfaces.sunken", 3],
  ...["search-bar", "number-stepper"].flatMap((role): Rule[] => [
    [role, "field text", "inks.primary", "surfaces.card", 7],
    [role, "field boundary", "borders.control", "surfaces.card", 3],
    [role, "button text", "inks.primary", "surfaces.sunken", 7],
    [role, "button border", "borders.control", "surfaces.sunken", 3],
    ...ring(role),
  ]),
  ...["sidebar-nav", "footer-links", "file-attachment", "collapsible-sidebar"].flatMap(ring),
  ["file-attachment", "format badge", "inks.on-info", "surfaces.info", 4.5],
  ["collapsible-sidebar", "nav text", "inks.primary", "surfaces.card", 7],
  ["collapsible-sidebar", "toggle text", "inks.primary", "surfaces.sunken", 7],
  ["undo-toast", "item text", "inks.primary", "surfaces.card", 7],
  ["undo-toast", "banner text", "inks.primary", "surfaces.raised", 7],
  ["undo-toast", "action text", "inks.primary", "surfaces.sunken", 7],
  ...ring("undo-toast"),
  ["reading-progress", "bar fill", "surfaces.accent", "surfaces.sunken", 3],
  ...ring("reading-progress"),
  ["copy-code-block", "button text", "inks.primary", "surfaces.sunken", 7],
  ["copy-code-block", "button border", "borders.control", "surfaces.sunken", 3],
  ...ring("copy-code-block"),
];
const rules: Rule[] = [
  ...wave4Patterns,
  ...expandedPatterns,
  ...morePatterns,
  ...neutral.flatMap((bg): Rule[] => [
    ["prose", "primary", "inks.primary", `surfaces.${bg}`, 7],
    ["prose", "secondary", "inks.secondary", `surfaces.${bg}`, 4.5],
    ["prose", "link", "surfaces.accent", `surfaces.${bg}`, 4.5],
    ["card", "boundary", "borders.subtle", `surfaces.${bg}`, 3],
    ["nav-link", "default/hover", "inks.primary", `surfaces.${bg}`, 7],
    ["nav-link", "current indicator", "surfaces.accent", `surfaces.${bg}`, 3],
    ["input", "boundary", "borders.control", `surfaces.${bg}`, 3],
    ["input", "invalid boundary", "borders.danger", `surfaces.${bg}`, 3],
    ["button", "outline boundary", "borders.control", `surfaces.${bg}`, 3],
    ["button", "primary boundary", "surfaces.accent", `surfaces.${bg}`, 3],
    ["button", "danger boundary", "surfaces.danger", `surfaces.${bg}`, 3],
    ["tabs", "unselected boundary", "borders.control", `surfaces.${bg}`, 3],
    ["tabs", "selected boundary", "surfaces.accent", `surfaces.${bg}`, 3],
  ]),
  ...(["link", "button", "nav-link", "input", "table", "code-block", "tabs", "dialog", "disclosure"] as const)
    .flatMap((role) => [...ring(role), ...neutral.map((bg): Rule => [role, "boundary", "borders.default", `surfaces.${bg}`, 3])]),
  ...buttonStates("primary", "inks.on-accent", "surfaces.accent", 4.5),
  ...buttonStates("secondary", "inks.primary", "surfaces.sunken", 7),
  ...buttonStates("ghost", "inks.primary", "surfaces.card", 7),
  ...buttonStates("danger", "inks.on-danger", "surfaces.danger", 4.5),
  ["badge", "neutral", "inks.primary", "surfaces.sunken", 7],
  ["badge", "accent", "inks.on-accent", "surfaces.accent", 4.5],
  ...tones.flatMap((tone): Rule[] => [
    ["badge", tone, `inks.on-${tone}`, `surfaces.${tone}`, 4.5],
    ["callout", tone, `inks.on-${tone}`, `surfaces.${tone}`, 4.5],
    ["callout", `${tone} inside boundary`, `inks.on-${tone}`, `surfaces.${tone}`, 3],
    ...neutral.map((bg): Rule => ["callout", `${tone} boundary`, `borders.${tone}`, `surfaces.${bg}`, 3]),
  ]),
  ...(["input", "dialog", "disclosure", "table", "tabs"] as const).map((role): Rule => [role, "content", "inks.primary", "surfaces.card", 7]),
  ...(["card", "code-block", "table"] as const).map((role): Rule => [role, "sunken content", "inks.primary", "surfaces.sunken", 7]),
  ["card", "raised content", "inks.primary", "surfaces.raised", 7],
  ["input", "placeholder", "inks.secondary", "surfaces.card", 4.5],
  ["tabs", "selected", "inks.on-accent", "surfaces.accent", 4.5],
  ["tabs", "selected underline", "inks.on-accent", "surfaces.accent", 3],
  ...["segmented", "filter-chip", "css-tabs", "css-switch", "avatar"].map((role): Rule =>
    [role, "selected or filled", "inks.on-accent", "surfaces.accent", 4.5]),
  ...["popover", "tooltip", "option-popup", "toast"].map((role): Rule =>
    [role, "panel content", "inks.primary", "surfaces.raised", 7]),
  ...["carousel", "menuitem", "css-switch"].map((role): Rule =>
    [role, "default or highlighted content", "inks.primary", "surfaces.sunken", 7]),
  ["progress", "value against track", "surfaces.accent", "surfaces.sunken", 3],
];
export const contrastPairs = rules.flatMap(([role, state, fgToken, bgToken, minRatio]) =>
  themes.map((theme) => ({ role, state, theme, fgToken, bgToken, minRatio })));

export function validateThemes(groups: Record<string, object> = tokens): void {
  for (const [group, leaves] of Object.entries(groups))
    for (const [name, values] of Object.entries(leaves))
      for (const theme of themes)
        if (!Object.hasOwn(values, theme) || values[theme] == null)
          throw new Error(`Missing token theme: ${group}.${name}.${theme}`);
}

const color = (name: ColorRef, theme: typeof themes[number]) => {
  const [group, key] = name.split(".") as [ColorGroup, string];
  const raw = (tokens[group] as Record<string, Record<typeof themes[number], string>>)[key]?.[theme];
  const parsed = raw && parseCssColor(raw);
  if (!parsed || parsed.rgba.a !== 1) throw new Error(`Expected an opaque color: ${name}.${theme}`);
  return parsed.rgba;
};
export function auditContrast() {
  validateThemes();
  return contrastPairs.map((row) => {
    const ratio = contrastRatio(color(row.fgToken, row.theme), color(row.bgToken, row.theme));
    if (ratio < row.minRatio) throw new Error(`Contrast ${ratio}: ${JSON.stringify(row)}`);
    return { ...row, ratio };
  });
}
