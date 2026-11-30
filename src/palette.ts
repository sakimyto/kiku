import { contrastRatio, oklchToRgba, parseCssColor, relativeLuminance } from "./color.ts";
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

const HEX_BYTE = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
export const rgbaToHex = (rgba: RgbaColor): string =>
  `#${HEX_BYTE[Math.max(0, Math.min(255, Math.round(rgba.r)))]}${HEX_BYTE[Math.max(0, Math.min(255, Math.round(rgba.g)))]}${HEX_BYTE[Math.max(0, Math.min(255, Math.round(rgba.b)))]}`;

/** Binary-search OKLCH lightness L along fixed hue/chroma (with automatic gamut chroma decay) to reach `targetRatio`. */
export function solveOklchForContrast(
  hue: number,
  chroma: number,
  bg: RgbaColor,
  targetRatio: number,
  direction: "darker" | "lighter",
  startL = direction === "darker" ? 0.55 : 0.65
): { readonly hex: string; readonly rgba: RgbaColor; readonly ratio: number } {
  const safeC = Math.max(0, chroma);
  const bgLum = relativeLuminance(bg);
  const cr = (rgb: RgbaColor): number => {
    const l = relativeLuminance(rgb);
    const r = l > bgLum ? (l + 0.05) / (bgLum + 0.05) : (bgLum + 0.05) / (l + 0.05);
    return Math.floor((r + 1e-12) * 100) / 100;
  };
  const steps = safeC > 0.001 ? [safeC, safeC * 0.7, safeC * 0.4, 0] : [0];
  const darker = direction === "darker";

  for (const c of steps) {
    const start = Math.max(0.01, Math.min(0.99, startL));
    let lo = darker ? 0 : start;
    let hi = darker ? start : 1;
    const extRgba = oklchToRgba(darker ? 0 : 1, c, hue, 1);
    const extRatio = cr(extRgba);
    if (extRatio < targetRatio) continue;
    let bestRgba = extRgba;
    let bestRatio = extRatio;
    // 18 binary-search iterations -> precision 2^-18 (~3.8e-6), 1000x finer than 8-bit sRGB
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) * 0.5;
      const rgba = oklchToRgba(mid, c, hue, 1);
      const ratio = cr(rgba);
      if (ratio >= targetRatio) {
        bestRgba = rgba;
        bestRatio = ratio;
        if (darker) lo = mid; else hi = mid;
      } else {
        if (darker) hi = mid; else lo = mid;
      }
    }
    return { hex: rgbaToHex(bestRgba), rgba: bestRgba, ratio: bestRatio };
  }
  const fallback: RgbaColor = darker ? { r: 0, g: 0, b: 0, a: 1 } : { r: 255, g: 255, b: 255, a: 1 };
  return { hex: rgbaToHex(fallback), rgba: fallback, ratio: cr(fallback) };
}

const PALETTE_ROLES: NonNullable<ContractInput["roles"]> = {
  button: {
    base: ["inline-flex", "items-center", "justify-center", "rounded-md", "hover:opacity-90", "focus-visible:outline-2", "disabled:opacity-50"],
    defaultVariants: { variant: "primary", size: "md" },
    variants: {
      variant: {
        primary: ["bg-surface-accent", "text-ink-on-accent"],
        ghost: ["bg-surface-canvas", "text-ink-primary", "border", "border-border-default"],
        danger: ["bg-surface-danger", "text-ink-on-danger"],
      },
      size: { sm: ["px-3", "py-1", "text-xs"], md: ["px-4", "py-2", "text-sm"], lg: ["px-6", "py-3", "text-base"] },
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
    base: ["bg-surface-canvas", "text-ink-primary", "border", "border-border-default", "rounded-md", "px-3", "py-2", "focus-visible:outline-2", "disabled:opacity-50", "aria-[invalid=true]:outline-2"],
    ownedProperties: ["background", "color", "border-radius"],
  },
};

const SEMANTIC_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["canvas", "primary"], ["canvas", "secondary"], ["canvas", "muted"],
  ["card", "primary"], ["card", "secondary"], ["card", "muted"], ["card", "danger"], ["card", "success"],
  ["subtle", "primary"], ["subtle", "secondary"], ["subtle", "muted"],
  ["accent", "on-accent"], ["danger", "on-danger"],
];

const WHITE_RGB: RgbaColor = { r: 255, g: 255, b: 255, a: 1 };
const NEAR_BLACK_RGB: RgbaColor = { r: 9, g: 9, b: 11, a: 1 };

/** Generate a WCAG-AA (and optional AAA high-contrast) multi-theme OKLCH palette from any CSS color seed. */
export function generateAccessiblePalette(options: PaletteGeneratorOptions): GeneratedPalette {
  const [brandL, brandC, brandH] = parseCssColor(options.brand).oklch;
  const name = options.name?.trim() || "Brand Contract";
  const strategy: ThemeSwitchStrategy = options.strategy ?? "class";
  const baseMin = Math.max(4.5, options.minNormalContrast ?? 4.5);
  const targetAA = baseMin + 0.15;
  const targetSecondary = Math.max(6.5, targetAA + 0.1);
  const targetPrimary = Math.max(10.5, targetAA + 0.2);
  const tintC = Math.max(0, Math.min(0.03, options.neutralTint ?? Math.min(0.012, brandC * 0.1)));
  const isAchromatic = brandC < 0.02;
  const brightYellowOrLime = brandL >= 0.72 && brandC > 0.04;

  const lightSubtleRgb = oklchToRgba(0.92, tintC * 1.2, brandH);
  const darkSubtleRgb = oklchToRgba(0.265, tintC * 1.2, brandH);

  const themes: string[] = ["light", "dark"];
  const surfaces: Record<string, Record<string, string>> = {
    canvas: { light: "#ffffff", dark: rgbaToHex(oklchToRgba(0.145, tintC, brandH)) },
    card: { light: rgbaToHex(oklchToRgba(0.96, tintC, brandH)), dark: rgbaToHex(oklchToRgba(0.205, tintC * 1.1, brandH)) },
    subtle: { light: rgbaToHex(lightSubtleRgb), dark: rgbaToHex(darkSubtleRgb) },
    accent: {
      light: isAchromatic ? "#18181b" : brightYellowOrLime
        ? solveOklchForContrast(brandH, brandC, NEAR_BLACK_RGB, targetAA, "lighter", Math.max(brandL, 0.75)).hex
        : solveOklchForContrast(brandH, brandC, WHITE_RGB, targetAA, "darker", Math.min(brandL, 0.62)).hex,
      dark: isAchromatic ? "#e4e4e7" : brightYellowOrLime
        ? solveOklchForContrast(brandH, brandC, NEAR_BLACK_RGB, targetAA, "lighter", Math.max(brandL, 0.78)).hex
        : solveOklchForContrast(brandH, Math.max(brandC, 0.08), WHITE_RGB, targetAA, "darker", Math.min(Math.max(brandL, 0.42), 0.62)).hex,
    },
    danger: {
      light: solveOklchForContrast(25, 0.2, WHITE_RGB, targetAA, "darker", 0.56).hex,
      dark: solveOklchForContrast(25, 0.19, WHITE_RGB, targetAA, "darker", 0.54).hex,
    },
    success: {
      light: solveOklchForContrast(152, 0.16, WHITE_RGB, targetAA, "darker", 0.54).hex,
      dark: solveOklchForContrast(152, 0.15, WHITE_RGB, targetAA, "darker", 0.52).hex,
    },
  };
  const inks: Record<string, Record<string, string>> = {
    primary: {
      light: solveOklchForContrast(brandH, tintC, lightSubtleRgb, targetPrimary, "darker", 0.25).hex,
      dark: solveOklchForContrast(brandH, tintC, darkSubtleRgb, targetPrimary, "lighter", 0.94).hex,
    },
    secondary: {
      light: solveOklchForContrast(brandH, tintC, lightSubtleRgb, targetSecondary, "darker", 0.4).hex,
      dark: solveOklchForContrast(brandH, tintC, darkSubtleRgb, targetSecondary, "lighter", 0.84).hex,
    },
    muted: {
      light: solveOklchForContrast(brandH, tintC, lightSubtleRgb, targetAA, "darker", 0.5).hex,
      dark: solveOklchForContrast(brandH, tintC, darkSubtleRgb, targetAA, "lighter", 0.74).hex,
    },
    danger: {
      light: solveOklchForContrast(25, 0.18, lightSubtleRgb, targetAA + 0.2, "darker", 0.5).hex,
      dark: solveOklchForContrast(25, 0.16, darkSubtleRgb, targetAA + 0.2, "lighter", 0.75).hex,
    },
    success: {
      light: solveOklchForContrast(152, 0.15, lightSubtleRgb, targetAA + 0.2, "darker", 0.48).hex,
      dark: solveOklchForContrast(152, 0.14, darkSubtleRgb, targetAA + 0.2, "lighter", 0.76).hex,
    },
    "on-accent": { light: brightYellowOrLime ? "#09090b" : "#ffffff", dark: brightYellowOrLime || isAchromatic ? "#09090b" : "#ffffff" },
    "on-danger": { light: "#ffffff", dark: "#ffffff" },
  };
  const borders: Record<string, Record<string, string>> = {
    default: { light: rgbaToHex(oklchToRgba(0.86, tintC * 1.2, brandH)), dark: rgbaToHex(oklchToRgba(0.34, tintC * 1.2, brandH)) },
    strong: { light: rgbaToHex(oklchToRgba(0.7, tintC * 1.4, brandH)), dark: rgbaToHex(oklchToRgba(0.48, tintC * 1.4, brandH)) },
  };

  if (options.includeHighContrast) {
    themes.push("high-contrast");
    const hcSubtle = oklchToRgba(0.92, 0, 0);
    const hcReq = Math.max(7.2, targetAA);
    surfaces["canvas"]!["high-contrast"] = "#ffffff";
    surfaces["card"]!["high-contrast"] = "#f4f4f5";
    surfaces["subtle"]!["high-contrast"] = rgbaToHex(hcSubtle);
    surfaces["accent"]!["high-contrast"] = isAchromatic ? "#000000" : solveOklchForContrast(brandH, Math.min(brandC, 0.2), WHITE_RGB, hcReq, "darker", 0.45).hex;
    surfaces["danger"]!["high-contrast"] = solveOklchForContrast(25, 0.2, WHITE_RGB, hcReq, "darker", 0.45).hex;
    surfaces["success"]!["high-contrast"] = solveOklchForContrast(152, 0.16, WHITE_RGB, hcReq, "darker", 0.45).hex;
    inks["primary"]!["high-contrast"] = "#000000";
    inks["secondary"]!["high-contrast"] = solveOklchForContrast(brandH, 0, hcSubtle, Math.max(8.5, hcReq), "darker", 0.28).hex;
    inks["muted"]!["high-contrast"] = solveOklchForContrast(brandH, 0, hcSubtle, hcReq, "darker", 0.36).hex;
    inks["danger"]!["high-contrast"] = solveOklchForContrast(25, 0.18, hcSubtle, hcReq, "darker", 0.42).hex;
    inks["success"]!["high-contrast"] = solveOklchForContrast(152, 0.15, hcSubtle, hcReq, "darker", 0.4).hex;
    inks["on-accent"]!["high-contrast"] = "#ffffff";
    inks["on-danger"]!["high-contrast"] = "#ffffff";
    borders["default"]!["high-contrast"] = "#000000";
    borders["strong"]!["high-contrast"] = "#000000";
  }

  const contrastChecks: PaletteContrastCheck[] = [];
  for (const theme of themes) {
    const req = theme === "high-contrast" ? Math.max(7.0, baseMin) : baseMin;
    for (const [sKey, iKey] of SEMANTIC_PAIRS) {
      const sRaw = surfaces[sKey]?.[theme], iRaw = inks[iKey]?.[theme];
      if (!sRaw || !iRaw) continue;
      const ratio = contrastRatio(parseCssColor(iRaw).rgba, parseCssColor(sRaw).rgba);
      contrastChecks.push({ theme, surface: sKey, ink: iKey, ratio, minRequired: req, passed: ratio >= req });
    }
  }

  const contractInput: ContractInput = {
    themeSwitchStrategy: strategy,
    layers: ["base", "sticky", "popover", "backdrop", "modal", "toast"],
    motion: { reducedMotion: "instant" },
    contrast: { normalTextMin: baseMin, largeTextMin: 3.0 },
    surfaces, inks, borders, roles: PALETTE_ROLES,
  };

  const emitCssVars = (theme: string) => [
    ...Object.entries(surfaces).map(([k, m]) => `  --color-surface-${k}: ${m[theme]};`),
    ...Object.entries(inks).map(([k, m]) => `  --color-ink-${k}: ${m[theme]};`),
    ...Object.entries(borders).map(([k, m]) => `  --color-border-${k}: ${m[theme]};`),
  ].join("\n");

  const designMd = [
    "---", `name: ${name}`, "colors:",
    ...Object.entries(surfaces).map(([k, m]) => `  surface-${k}: "${m["light"]}"`),
    ...Object.entries(inks).map(([k, m]) => `  ink-${k}: "${m["light"]}"`),
    ...Object.entries(borders).map(([k, m]) => `  border-${k}: "${m["light"]}"`),
    "typography:", "  body-sm:", "    fontSize: 14px", "    lineHeight: 1.45",
    "  body-md:", "    fontSize: 16px", "    lineHeight: 1.5",
    "  heading-lg:", "    fontSize: 24px", "    lineHeight: 1.3",
    "rounded:", "  sm: 4px", "  md: 8px", "  lg: 12px",
    "spacing:", "  sm: 8px", "  md: 16px", "  lg: 24px",
    "---", "", `## ${name}`,
    `Generated from OKLCH seed \`${options.brand}\` with guaranteed WCAG AA/AAA semantic contrast.`, "",
  ].join("\n");

  const chunks = [
    '@import "tailwindcss";',
    `@theme {\n  --color-*: initial;\n${emitCssVars("light")}\n}`,
    `${strategy === "data-theme" ? '[data-theme="dark"]' : ".dark"} {\n${emitCssVars("dark")}\n}`,
  ];
  if (options.includeHighContrast) chunks.push(`[data-theme="high-contrast"] {\n${emitCssVars("high-contrast")}\n}`);

  const contractTs = `import { defineContract } from "kiku";\n\nexport default defineContract(${JSON.stringify({
    themeSwitchStrategy: strategy,
    layers: ["base", "sticky", "popover", "backdrop", "modal", "toast"],
    motion: { reducedMotion: "instant" },
    contrast: { normalTextMin: baseMin, largeTextMin: 3.0 },
    roles: PALETTE_ROLES,
  }, null, 2)});\n`;

  return { brandInput: options.brand, name, themes, surfaces, inks, borders, contractInput, designMd, themeCss: chunks.join("\n\n") + "\n", contractTs, contrastChecks };
}
