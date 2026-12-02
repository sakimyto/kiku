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
const rules: Rule[] = [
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
