// SPDX-License-Identifier: MIT
export const themes = ["light", "dark"] as const;
export type Theme = typeof themes[number];
export type Themed<T> = Readonly<Record<Theme, T>>;
const pair = <T>(light: T, dark: T): Themed<T> => ({ light, dark });
// Theme-invariant by design, but both values are present in the emitted token model.
const both = <T>(value: T): Themed<T> => pair(value, value);
const type = (size: string, lineHeight: string, letterSpacing: string, fontWeight: number) =>
  both({ size, lineHeight, letterSpacing, fontWeight });

export const tokens = {
  surfaces: {
    canvas: pair("#f4f1e9", "#101815"),
    card: pair("#fffcf5", "#18231e"),
    sunken: pair("#eae5da", "#111b17"),
    raised: pair("#ffffff", "#233128"),
    accent: pair("#185044", "#a8e2c9"),
    info: pair("#183d70", "#c9deff"),
    success: pair("#185138", "#c4eacb"),
    warning: pair("#553704", "#ffe0a0"),
    danger: pair("#792a3a", "#ffd0d7"),
  },
  inks: {
    primary: pair("#172720", "#f7f5e9"),
    secondary: pair("#424d45", "#d4dbcd"),
    "on-accent": pair("#ffffff", "#102a21"),
    "on-info": pair("#ffffff", "#152846"),
    "on-success": pair("#ffffff", "#122a1b"),
    "on-warning": pair("#ffffff", "#322106"),
    "on-danger": pair("#ffffff", "#400f1c"),
  },
  borders: {
    subtle: pair("#72766b", "#82937f"),
    default: pair("#646a60", "#909f89"),
    control: pair("#3e5446", "#b8c9b5"),
    info: pair("#37598a", "#a9c7f5"),
    success: pair("#38604a", "#abdbb7"),
    warning: pair("#70551d", "#dfbf7d"),
    danger: pair("#914054", "#e4a6b1"),
  },
  focus: { ring: pair("#254a86", "#ffdd9a"), offset: pair("#fffcf5", "#101815") },
  typography: {
    caption: type("clamp(0.875rem, 0.85rem + 0.12vw, 1rem)", "1.5", "0.025em", 500),
    body: type("clamp(1rem, 0.95rem + 0.25vw, 1.125rem)", "1.65", "0em", 400),
    lead: type("clamp(1.25rem, 1.13rem + 0.5vw, 1.5rem)", "1.45", "0em", 500),
    heading: type("clamp(1.563rem, 1.35rem + 1vw, 1.953rem)", "1.25", "-0.022em", 650),
    title: type("clamp(1.953rem, 1.65rem + 1.4vw, 2.441rem)", "1.15", "-0.03em", 700),
    display: type("clamp(2.441rem, 1.55rem + 4vw, 4.768rem)", "1.08", "-0.048em", 750),
  },
  spacing: {
    0: both("0"), 1: both("0.25rem"), 2: both("0.5rem"), 3: both("0.75rem"), 4: both("1rem"),
    5: both("1.25rem"), 6: both("1.5rem"), 8: both("2rem"), 10: both("2.5rem"),
    12: both("3rem"), 16: both("4rem"),
  },
  radii: { none: both("0"), sm: both("0.25rem"), md: both("0.5rem"), lg: both("1rem"), full: both("999rem") },
  elevation: {
    flat: both("none"),
    raised: pair("0 0.25rem 1rem rgb(16 24 21 / 12%)", "0 0.25rem 1rem rgb(0 0 0 / 36%)"),
    overlay: pair("0 1rem 3rem rgb(16 24 21 / 26%)", "0 1rem 3rem rgb(0 0 0 / 55%)"),
  },
  motion: {
    snap: both({ durationMs: 120, easing: [0.2, 0, 0, 1], properties: ["border-color", "color"] } as const),
    overlay: both({ durationMs: 180, easing: [0.2, 0, 0, 1], properties: ["opacity"] } as const),
    reducedMotion: both("instant" as const),
  },
  layers: { order: both(["base", "sticky", "popover", "backdrop", "modal", "toast"] as const) },
  support: {
    borderWidth: both("1px"), ringWidth: both("2px"), target: both("2.75rem"), indicator: both("0.1875rem"),
    measure: both("min(66ch, 40em)"), shell: both("72rem"), dialog: both("30rem"), column: both("18rem"),
    demoHeight: both("18rem"), instant: both("0ms"),
    backdrop: pair("rgb(16 24 21 / 65%)", "rgb(0 0 0 / 75%)"),
    sans: both('system-ui, -apple-system, "Segoe UI", "Hiragino Sans", Meiryo, sans-serif'),
    mono: both('ui-monospace, "SFMono-Regular", Consolas, monospace'),
  },
} as const;
