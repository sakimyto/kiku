// SPDX-License-Identifier: MIT
import { defineContract } from "../src/index.ts";
import { tokens } from "./tokens.ts";

const { surfaces, inks, borders, layers, motion } = tokens;
const tones = {
  info: ["bg-surface-info", "text-ink-on-info"],
  success: ["bg-surface-success", "text-ink-on-success"],
  warning: ["bg-surface-warning", "text-ink-on-warning"],
  danger: ["bg-surface-danger", "text-ink-on-danger"],
} as const;
const text = ["color"] as const;
const surface = ["background", "color", "border-radius"] as const;
const accent = ["bg-surface-accent", "text-ink-on-accent"] as const;

export default defineContract({
  defaultTheme: "light",
  themeSwitchStrategy: "data-theme",
  surfaces, inks, borders,
  layers: layers.order.light,
  motion: { tokens: { snap: motion.snap.light, overlay: motion.overlay.light }, reducedMotion: motion.reducedMotion.light },
  aesthetics: {
    enabled: true,
    maxSurfaceNestingDepth: 2,
    maxPrimaryCtaPerViewport: 2,
    minHeadingBodyRatio: 1.35,
    maxProseLineWidthCh: 75,
    disallowSplitColorHeading: true,
    disallowCenteredHero: true,
    maxCardBorderRadiusPx: 6,
  },
  interactions: {
    // Native dialog closes immediately; there is no animated closing state.
    dialog: { slots: { panel: { required: true, requiredStyleStates: ["open"] } } },
  },
  roles: {
    button: {
      ownedProperties: surface,
      base: ["inline-flex", "items-center", "justify-center"],
      variants: {
        variant: {
          primary: accent,
          secondary: ["bg-surface-sunken", "text-ink-primary", "border-border-control"],
          ghost: ["bg-surface-card", "text-ink-primary", "border-border-control"],
          danger: tones.danger,
        },
        size: { sm: ["inline-flex"], md: ["inline-flex"], lg: ["inline-flex"] },
      },
      defaultVariants: { variant: "primary", size: "md" },
    },
    "nav-link": { ownedProperties: text, base: ["inline-flex", "items-center", "text-ink-primary"] },
    badge: {
      ownedProperties: surface,
      base: ["inline-flex", "items-center"],
      variants: { tone: { neutral: ["bg-surface-sunken", "text-ink-primary"], accent, ...tones } },
      defaultVariants: { tone: "neutral" },
    },
    card: {
      ownedProperties: surface,
      base: ["text-ink-primary"],
      variants: { variant: {
        default: ["bg-surface-card"], sunken: ["bg-surface-sunken"], raised: ["bg-surface-raised"],
      } },
      defaultVariants: { variant: "default" },
    },
    callout: { ownedProperties: surface, base: ["block"], variants: { tone: tones }, defaultVariants: { tone: "info" } },
    input: { ownedProperties: surface, base: ["bg-surface-card", "text-ink-primary", "border-border-control"] },
    table: { ownedProperties: surface, base: ["bg-surface-card", "text-ink-primary"] },
    "code-block": { ownedProperties: surface, base: ["bg-surface-sunken", "text-ink-primary"] },
    tabs: { ownedProperties: surface, base: ["text-ink-primary"] },
    dialog: { ownedProperties: surface, base: ["bg-surface-card", "text-ink-primary"] },
    disclosure: { ownedProperties: surface, base: ["bg-surface-card", "text-ink-primary"] },
  },
});
