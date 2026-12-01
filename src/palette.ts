import { contrastRatio, oklchToRgba, parseCssColor } from "./color.ts";
import type { ContractInput, RgbaColor, ThemeSwitchStrategy } from "./types.ts";

export interface PaletteGeneratorOptions {
  readonly brand: string;
  readonly name?: string;
  readonly neutralTint?: number;
  readonly includeHighContrast?: boolean;
  readonly minNormalContrast?: number;
  readonly strategy?: ThemeSwitchStrategy;
}

export interface PaletteContrastCheck {
  readonly theme: string;
  readonly surface: string;
  readonly ink: string;
  readonly ratio: number;
  readonly minRequired: number;
  readonly passed: boolean;
}

export interface GeneratedPalette {
  readonly brandInput: string;
  readonly name: string;
  readonly themes: readonly string[];
  readonly surfaces: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly inks: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly borders: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly contractInput: ContractInput;
  readonly designMd: string;
  readonly themeCss: string;
  readonly contractTs: string;
  readonly contrastChecks: readonly PaletteContrastCheck[];
}

function toHexByte(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
}

export function rgbaToHex(rgba: RgbaColor): string {
  return `#${toHexByte(rgba.r)}${toHexByte(rgba.g)}${toHexByte(rgba.b)}`;
}

/**
 * Binary-search OKLCH lightness L along fixed hue/chroma (with automatic chroma decay on gamut limit)
 * to guarantee `contrastRatio >= targetRatio` against `bg`.
 */
export function solveOklchForContrast(
  hue: number,
  chroma: number,
  bg: RgbaColor,
  targetRatio: number,
  direction: "darker" | "lighter",
  startL = direction === "darker" ? 0.55 : 0.65
): { readonly hex: string; readonly rgba: RgbaColor; readonly ratio: number } {
  const safeChroma = Math.max(0, chroma);
  const chromaSteps =
    safeChroma > 0.001 ? [safeChroma, safeChroma * 0.7, safeChroma * 0.4, 0] : [0];

  for (const c of chromaSteps) {
    const clampedStart = Math.max(0.01, Math.min(0.99, startL));
    let lo = direction === "darker" ? 0 : clampedStart;
    let hi = direction === "darker" ? clampedStart : 1;
    const extremeL = direction === "darker" ? 0 : 1;
    const extremeRgba = oklchToRgba(extremeL, c, hue, 1);
    const extremeRatio = contrastRatio(extremeRgba, bg);
    if (extremeRatio < targetRatio) continue;

    let bestRgba = extremeRgba;
    let bestRatio = extremeRatio;

    for (let i = 0; i < 28; i++) {
      const mid = (lo + hi) / 2;
      const rgba = oklchToRgba(mid, c, hue, 1);
      const ratio = contrastRatio(rgba, bg);
      if (ratio >= targetRatio) {
        bestRgba = rgba;
        bestRatio = ratio;
        if (direction === "darker") lo = mid;
        else hi = mid;
      } else {
        if (direction === "darker") hi = mid;
        else lo = mid;
      }
    }

    return { hex: rgbaToHex(bestRgba), rgba: bestRgba, ratio: bestRatio };
  }

  const fallback = direction === "darker" ? { r: 0, g: 0, b: 0, a: 1 } : { r: 255, g: 255, b: 255, a: 1 };
  return {
    hex: rgbaToHex(fallback),
    rgba: fallback,
    ratio: contrastRatio(fallback, bg),
  };
}

function buildPaletteRoles(): NonNullable<ContractInput["roles"]> {
  return {
    button: {
      base: [
        "inline-flex",
        "items-center",
        "justify-center",
        "rounded-md",
        "hover:opacity-90",
        "focus-visible:outline-2",
        "disabled:opacity-50",
      ],
      defaultVariants: {
        variant: "primary",
        size: "md",
      },
      variants: {
        variant: {
          primary: ["bg-surface-accent", "text-ink-on-accent"],
          ghost: ["bg-surface-canvas", "text-ink-primary", "border", "border-border-default"],
          danger: ["bg-surface-danger", "text-ink-on-danger"],
        },
        size: {
          sm: ["px-3", "py-1", "text-xs"],
          md: ["px-4", "py-2", "text-sm"],
          lg: ["px-6", "py-3", "text-base"],
        },
      },
      ownedProperties: ["background", "color", "border-radius", "layer", "motion"],
    },
    card: {
      base: ["bg-surface-card", "text-ink-primary", "border", "border-border-default", "rounded-lg", "p-6"],
      ownedProperties: ["background", "color", "border-radius"],
    },
    badge: {
      base: ["inline-flex", "items-center", "rounded-full", "px-3", "py-1", "text-xs", "font-medium"],
      variants: {
        tone: {
          accent: ["bg-surface-accent", "text-ink-on-accent"],
          neutral: ["bg-surface-card", "text-ink-secondary"],
          success: ["bg-surface-card", "text-ink-success"],
          danger: ["bg-surface-danger", "text-ink-on-danger"],
        },
      },
      ownedProperties: ["background", "color", "border-radius"],
    },
    input: {
      base: [
        "bg-surface-canvas",
        "text-ink-primary",
        "border",
        "border-border-default",
        "rounded-md",
        "px-3",
        "py-2",
        "focus-visible:outline-2",
        "disabled:opacity-50",
        "aria-[invalid=true]:outline-2",
      ],
      ownedProperties: ["background", "color", "border-radius"],
    },
  };
}

/** Generate a WCAG-AA (and optional AAA high-contrast) multi-theme OKLCH palette from any CSS color seed. */
export function generateAccessiblePalette(options: PaletteGeneratorOptions): GeneratedPalette {
  const brandParsed = parseCssColor(options.brand);
  const [brandL, brandC, brandH] = brandParsed.oklch;
  const name = options.name?.trim() || "Brand Contract";
  const strategy: ThemeSwitchStrategy = options.strategy ?? "class";
  const baseMin = Math.max(4.5, options.minNormalContrast ?? 4.5);
  const targetAA = baseMin + 0.15;
  const targetSecondary = Math.max(6.5, targetAA + 0.1);
  const tintC = Math.max(0, Math.min(0.03, options.neutralTint ?? Math.min(0.012, brandC * 0.1)));
  const isAchromatic = brandC < 0.02;

  const whiteRgb: RgbaColor = { r: 255, g: 255, b: 255, a: 1 };
  const nearBlackRgb: RgbaColor = { r: 9, g: 9, b: 11, a: 1 };

  // Light theme
  const lightCanvas = "#ffffff";
  const lightCard = rgbaToHex(oklchToRgba(0.96, tintC, brandH));
  const lightSubtleRgb = oklchToRgba(0.92, tintC * 1.2, brandH);
  const lightSubtle = rgbaToHex(lightSubtleRgb);

  const brightYellowOrLime = brandL >= 0.72 && brandC > 0.04;
  const lightOnAccent = brightYellowOrLime ? "#09090b" : "#ffffff";
  const lightAccent = isAchromatic
    ? "#18181b"
    : brightYellowOrLime
      ? solveOklchForContrast(brandH, brandC, nearBlackRgb, targetAA, "lighter", Math.max(brandL, 0.75)).hex
      : solveOklchForContrast(brandH, brandC, whiteRgb, targetAA, "darker", Math.min(brandL, 0.62)).hex;

  const lightDangerBg = solveOklchForContrast(25, 0.2, whiteRgb, targetAA, "darker", 0.56).hex;
  const lightSuccessBg = solveOklchForContrast(152, 0.16, whiteRgb, targetAA, "darker", 0.54).hex;

  // Solve light inks against lightSubtle (darkest light neutral) -> guarantees AA on canvas, card, and subtle
  const lightInkPrimary = solveOklchForContrast(brandH, tintC, lightSubtleRgb, 10.5, "darker", 0.25).hex;
  const lightInkSecondary = solveOklchForContrast(brandH, tintC, lightSubtleRgb, targetSecondary, "darker", 0.4).hex;
  const lightInkMuted = solveOklchForContrast(brandH, tintC, lightSubtleRgb, targetAA, "darker", 0.5).hex;
  const lightInkDanger = solveOklchForContrast(25, 0.18, lightSubtleRgb, targetAA + 0.2, "darker", 0.5).hex;
  const lightInkSuccess = solveOklchForContrast(152, 0.15, lightSubtleRgb, targetAA + 0.2, "darker", 0.48).hex;
  const lightBorderDefault = rgbaToHex(oklchToRgba(0.86, tintC * 1.2, brandH));
  const lightBorderStrong = rgbaToHex(oklchToRgba(0.7, tintC * 1.4, brandH));

  // Dark theme
  const darkCanvas = rgbaToHex(oklchToRgba(0.145, tintC, brandH));
  const darkCard = rgbaToHex(oklchToRgba(0.205, tintC * 1.1, brandH));
  const darkSubtleRgb = oklchToRgba(0.265, tintC * 1.2, brandH);
  const darkSubtle = rgbaToHex(darkSubtleRgb);

  const darkOnAccent = brightYellowOrLime || isAchromatic ? "#09090b" : "#ffffff";
  const darkAccent = isAchromatic
    ? "#e4e4e7"
    : brightYellowOrLime
      ? solveOklchForContrast(brandH, brandC, nearBlackRgb, targetAA, "lighter", Math.max(brandL, 0.78)).hex
      : solveOklchForContrast(brandH, Math.max(brandC, 0.08), whiteRgb, targetAA, "darker", Math.min(Math.max(brandL, 0.42), 0.62)).hex;

  const darkDangerBg = solveOklchForContrast(25, 0.19, whiteRgb, targetAA, "darker", 0.54).hex;
  const darkSuccessBg = solveOklchForContrast(152, 0.15, whiteRgb, targetAA, "darker", 0.52).hex;

  // Solve dark inks against darkSubtle (lightest dark neutral) -> guarantees AA on canvas, card, and subtle
  const darkInkPrimary = solveOklchForContrast(brandH, tintC, darkSubtleRgb, 10.5, "lighter", 0.94).hex;
  const darkInkSecondary = solveOklchForContrast(brandH, tintC, darkSubtleRgb, targetSecondary, "lighter", 0.84).hex;
  const darkInkMuted = solveOklchForContrast(brandH, tintC, darkSubtleRgb, targetAA, "lighter", 0.74).hex;
  const darkInkDanger = solveOklchForContrast(25, 0.16, darkSubtleRgb, targetAA + 0.2, "lighter", 0.75).hex;
  const darkInkSuccess = solveOklchForContrast(152, 0.14, darkSubtleRgb, targetAA + 0.2, "lighter", 0.76).hex;
  const darkBorderDefault = rgbaToHex(oklchToRgba(0.34, tintC * 1.2, brandH));
  const darkBorderStrong = rgbaToHex(oklchToRgba(0.48, tintC * 1.4, brandH));

  const themes: string[] = ["light", "dark"];
  const surfaces: Record<string, Record<string, string>> = {
    canvas: { light: lightCanvas, dark: darkCanvas },
    card: { light: lightCard, dark: darkCard },
    subtle: { light: lightSubtle, dark: darkSubtle },
    accent: { light: lightAccent, dark: darkAccent },
    danger: { light: lightDangerBg, dark: darkDangerBg },
    success: { light: lightSuccessBg, dark: darkSuccessBg },
  };
  const inks: Record<string, Record<string, string>> = {
    primary: { light: lightInkPrimary, dark: darkInkPrimary },
    secondary: { light: lightInkSecondary, dark: darkInkSecondary },
    muted: { light: lightInkMuted, dark: darkInkMuted },
    danger: { light: lightInkDanger, dark: darkInkDanger },
    success: { light: lightInkSuccess, dark: darkInkSuccess },
    "on-accent": { light: lightOnAccent, dark: darkOnAccent },
    "on-danger": { light: "#ffffff", dark: "#ffffff" },
  };
  const borders: Record<string, Record<string, string>> = {
    default: { light: lightBorderDefault, dark: darkBorderDefault },
    strong: { light: lightBorderStrong, dark: darkBorderStrong },
  };

  if (options.includeHighContrast) {
    themes.push("high-contrast");
    const hcSubtleRgb = oklchToRgba(0.92, 0, 0);
    const hcTarget = Math.max(7.2, targetAA);
    surfaces["canvas"]!["high-contrast"] = "#ffffff";
    surfaces["card"]!["high-contrast"] = "#f4f4f5";
    surfaces["subtle"]!["high-contrast"] = rgbaToHex(hcSubtleRgb);
    surfaces["accent"]!["high-contrast"] = isAchromatic
      ? "#000000"
      : solveOklchForContrast(brandH, Math.min(brandC, 0.2), whiteRgb, hcTarget, "darker", 0.45).hex;
    surfaces["danger"]!["high-contrast"] = solveOklchForContrast(25, 0.2, whiteRgb, hcTarget, "darker", 0.45).hex;
    surfaces["success"]!["high-contrast"] = solveOklchForContrast(152, 0.16, whiteRgb, hcTarget, "darker", 0.45).hex;

    inks["primary"]!["high-contrast"] = "#000000";
    inks["secondary"]!["high-contrast"] = solveOklchForContrast(brandH, 0, hcSubtleRgb, Math.max(8.5, hcTarget), "darker", 0.28).hex;
    inks["muted"]!["high-contrast"] = solveOklchForContrast(brandH, 0, hcSubtleRgb, hcTarget, "darker", 0.36).hex;
    inks["danger"]!["high-contrast"] = solveOklchForContrast(25, 0.18, hcSubtleRgb, hcTarget, "darker", 0.42).hex;
    inks["success"]!["high-contrast"] = solveOklchForContrast(152, 0.15, hcSubtleRgb, hcTarget, "darker", 0.4).hex;
    inks["on-accent"]!["high-contrast"] = "#ffffff";
    inks["on-danger"]!["high-contrast"] = "#ffffff";

    borders["default"]!["high-contrast"] = "#000000";
    borders["strong"]!["high-contrast"] = "#000000";
  }

  const contrastChecks: PaletteContrastCheck[] = [];
  const semanticPairs: ReadonlyArray<readonly [string, string]> = [
    ["canvas", "primary"],
    ["canvas", "secondary"],
    ["canvas", "muted"],
    ["card", "primary"],
    ["card", "secondary"],
    ["card", "muted"],
    ["card", "danger"],
    ["card", "success"],
    ["subtle", "primary"],
    ["subtle", "secondary"],
    ["subtle", "muted"],
    ["accent", "on-accent"],
    ["danger", "on-danger"],
  ];

  for (const theme of themes) {
    const req = theme === "high-contrast" ? 7.0 : baseMin;
    for (const [surfKey, inkKey] of semanticPairs) {
      const sRaw = surfaces[surfKey]?.[theme];
      const iRaw = inks[inkKey]?.[theme];
      if (!sRaw || !iRaw) continue;
      const ratio = contrastRatio(parseCssColor(iRaw).rgba, parseCssColor(sRaw).rgba);
      contrastChecks.push({
        theme,
        surface: surfKey,
        ink: inkKey,
        ratio,
        minRequired: req,
        passed: ratio >= req,
      });
    }
  }

  const roles = buildPaletteRoles();
  const contractInput: ContractInput = {
    themeSwitchStrategy: strategy,
    layers: ["base", "sticky", "popover", "backdrop", "modal", "toast"],
    motion: { reducedMotion: "instant" },
    contrast: { normalTextMin: baseMin, largeTextMin: 3.0 },
    surfaces,
    inks,
    borders,
    roles,
  };

  const designMd = [
    "---",
    `name: ${name}`,
    "colors:",
    ...Object.entries(surfaces).map(([k, m]) => `  surface-${k}: "${m["light"]}"`),
    ...Object.entries(inks).map(([k, m]) => `  ink-${k}: "${m["light"]}"`),
    ...Object.entries(borders).map(([k, m]) => `  border-${k}: "${m["light"]}"`),
    "typography:",
    "  body-sm:",
    "    fontSize: 14px",
    "    lineHeight: 1.45",
    "  body-md:",
    "    fontSize: 16px",
    "    lineHeight: 1.5",
    "  heading-lg:",
    "    fontSize: 24px",
    "    lineHeight: 1.3",
    "rounded:",
    "  sm: 4px",
    "  md: 8px",
    "  lg: 12px",
    "spacing:",
    "  sm: 8px",
    "  md: 16px",
    "  lg: 24px",
    "---",
    "",
    `## ${name}`,
    `Generated from OKLCH seed \`${options.brand}\` with guaranteed WCAG AA/AAA semantic contrast.`,
    "",
  ].join("\n");

  const themeChunks: string[] = [
    '@import "tailwindcss";',
    `@theme {\n  --color-*: initial;\n${[
      ...Object.entries(surfaces).map(([k, m]) => `  --color-surface-${k}: ${m["light"]};`),
      ...Object.entries(inks).map(([k, m]) => `  --color-ink-${k}: ${m["light"]};`),
      ...Object.entries(borders).map(([k, m]) => `  --color-border-${k}: ${m["light"]};`),
    ].join("\n")}\n}`,
  ];

  const darkSel = strategy === "data-theme" ? '[data-theme="dark"]' : ".dark";
  themeChunks.push(
    `${darkSel} {\n${[
      ...Object.entries(surfaces).map(([k, m]) => `  --color-surface-${k}: ${m["dark"]};`),
      ...Object.entries(inks).map(([k, m]) => `  --color-ink-${k}: ${m["dark"]};`),
      ...Object.entries(borders).map(([k, m]) => `  --color-border-${k}: ${m["dark"]};`),
    ].join("\n")}\n}`
  );

  if (options.includeHighContrast) {
    themeChunks.push(
      `[data-theme="high-contrast"] {\n${[
        ...Object.entries(surfaces).map(
          ([k, m]) => `  --color-surface-${k}: ${m["high-contrast"]};`
        ),
        ...Object.entries(inks).map(([k, m]) => `  --color-ink-${k}: ${m["high-contrast"]};`),
        ...Object.entries(borders).map(
          ([k, m]) => `  --color-border-${k}: ${m["high-contrast"]};`
        ),
      ].join("\n")}\n}`
    );
  }

  const themeCss = themeChunks.join("\n\n") + "\n";

  const contractTs = [
    'import { defineContract } from "@sakimyto/kiku";',
    "",
    `export default defineContract(${JSON.stringify(
      {
        themeSwitchStrategy: strategy,
        layers: ["base", "sticky", "popover", "backdrop", "modal", "toast"],
        motion: { reducedMotion: "instant" },
        contrast: { normalTextMin: baseMin, largeTextMin: 3.0 },
        roles,
      },
      null,
      2
    )});`,
    "",
  ].join("\n");

  return {
    brandInput: options.brand,
    name,
    themes,
    surfaces,
    inks,
    borders,
    contractInput,
    designMd,
    themeCss,
    contractTs,
    contrastChecks,
  };
}
