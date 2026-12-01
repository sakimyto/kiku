import { defineContract } from "../src/types.ts";

export default defineContract({
  defaultTheme: "light",
  themeSwitchStrategy: "class",
  layers: ["base", "sticky", "popover", "backdrop", "modal", "toast"],
  motion: {
    reducedMotion: "instant",
  },
  surfaces: {
    canvas: { light: "#FAF9F6", dark: "#0B0F17" },
    card: { light: "#FFFFFF", dark: "#121826" },
    muted: { light: "#F1EFEA", dark: "#1A2233" },
    accent: { light: "#1E3A8A", dark: "#93C5FD" },
    danger: { light: "#991B1B", dark: "#FCA5A5" },
    ok: { light: "#065F46", dark: "#6EE7B7" },
  },
  inks: {
    primary: { light: "#111827", dark: "#F3F4F6" },
    secondary: { light: "#374151", dark: "#D1D5DB" },
    "on-accent": { light: "#FFFFFF", dark: "#0B1220" },
    "on-danger": { light: "#FFFFFF", dark: "#1F0707" },
    "on-ok": { light: "#FFFFFF", dark: "#052E16" },
  },
  borders: {
    default: { light: "#D1D5DB", dark: "#2A3447" },
    subtle: { light: "#E5E7EB", dark: "#1E293B" },
  },
  roles: {
    button: {
      base: [
        "inline-flex",
        "items-center",
        "justify-center",
        "rounded-md",
        "font-semibold",
        "hover:opacity-90",
        "focus-visible:outline-2",
        "disabled:opacity-50",
      ],
      variants: {
        variant: {
          primary: ["bg-surface-accent", "text-ink-on-accent"],
          ghost: ["bg-surface-card", "text-ink-primary", "border", "border-border-default"],
        },
        size: {
          md: ["px-4", "py-3", "text-sm"],
        },
      },
      defaultVariants: {
        variant: "primary",
        size: "md",
      },
      ownedProperties: ["background", "color", "border-radius", "layer", "motion"],
    },
    card: {
      base: ["bg-surface-card", "text-ink-primary", "border", "border-border-default", "rounded-lg", "p-4"],
      ownedProperties: ["background", "color", "border-radius"],
    },
  },
});
