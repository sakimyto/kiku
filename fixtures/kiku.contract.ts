import { defineContract } from "../src/types.ts";

export default defineContract({
  layers: ["base", "sticky", "popover", "backdrop", "modal", "toast"],
  motion: {
    reducedMotion: "instant",
  },
  roles: {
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
      variants: {
        variant: {
          primary: ["bg-surface-accent", "text-ink-on-accent"],
          ghost: ["bg-surface-canvas", "text-ink-primary"],
        },
        size: {
          md: ["px-4", "py-2", "text-sm"],
        },
      },
      ownedProperties: ["background", "color", "border-radius", "layer", "motion"],
    },
  },
});
