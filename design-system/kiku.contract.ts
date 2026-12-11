// SPDX-License-Identifier: MIT
import { defineContract } from "../src/index.ts";
import { tokens } from "./tokens.ts";

const { surfaces, inks, borders, layers, motion } = tokens;
const containerTones = {
  info: ["bg-surface-info-container", "text-ink-on-info-container"],
  success: ["bg-surface-success-container", "text-ink-on-success-container"],
  warning: ["bg-surface-warning-container", "text-ink-on-warning-container"],
  danger: ["bg-surface-danger-container", "text-ink-on-danger-container"],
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
    maxCardBorderRadiusPx: 32,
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
          secondary: ["bg-surface-secondary-container", "text-ink-on-secondary-container"],
          ghost: ["bg-surface-raised", "text-ink-primary", "border-border-control"],
          danger: ["bg-surface-danger", "text-ink-on-danger"],
        },
        size: { sm: ["inline-flex"], md: ["inline-flex"], lg: ["inline-flex"] },
      },
      defaultVariants: { variant: "primary", size: "md" },
    },
    "nav-link": { ownedProperties: text, base: ["inline-flex", "items-center", "text-ink-primary"] },
    badge: {
      ownedProperties: surface,
      base: ["inline-flex", "items-center"],
      variants: {
        tone: {
          neutral: ["bg-surface-container-high", "text-ink-primary"],
          accent: ["bg-surface-accent-container", "text-ink-on-accent-container"],
          ...containerTones,
        },
      },
      defaultVariants: { tone: "neutral" },
    },
    card: {
      ownedProperties: surface,
      base: ["text-ink-primary"],
      variants: {
        variant: {
          default: ["bg-surface-card"], sunken: ["bg-surface-sunken"], raised: ["bg-surface-raised"],
        },
      },
      defaultVariants: { variant: "default" },
    },
    callout: { ownedProperties: surface, base: ["block"], variants: { tone: containerTones }, defaultVariants: { tone: "info" } },
    input: { ownedProperties: surface, base: ["bg-surface-raised", "text-ink-primary", "border-border-control"] },
    table: { ownedProperties: surface, base: ["bg-surface-card", "text-ink-primary"] },
    "code-block": { ownedProperties: surface, base: ["bg-surface-sunken", "text-ink-primary"] },
    tabs: { ownedProperties: surface, base: ["text-ink-primary"] },
    dialog: { ownedProperties: surface, base: ["bg-surface-raised", "text-ink-primary"] },
    disclosure: { ownedProperties: surface, base: ["bg-surface-card", "text-ink-primary"] },
  },
});
