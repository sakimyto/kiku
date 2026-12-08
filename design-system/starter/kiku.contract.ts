// SPDX-License-Identifier: MIT
import { defineContract } from "@sakimyto/kiku";
const tokens = {
  "surfaces": {
    "canvas": {
      "light": "#f4f1e9",
      "dark": "#101815"
    },
    "card": {
      "light": "#fffcf5",
      "dark": "#18231e"
    },
    "sunken": {
      "light": "#eae5da",
      "dark": "#111b17"
    },
    "raised": {
      "light": "#ffffff",
      "dark": "#233128"
    },
    "accent": {
      "light": "#185044",
      "dark": "#a8e2c9"
    },
    "info": {
      "light": "#183d70",
      "dark": "#c9deff"
    },
    "success": {
      "light": "#185138",
      "dark": "#c4eacb"
    },
    "warning": {
      "light": "#553704",
      "dark": "#ffe0a0"
    },
    "danger": {
      "light": "#792a3a",
      "dark": "#ffd0d7"
    }
  },
  "inks": {
    "primary": {
      "light": "#172720",
      "dark": "#f7f5e9"
    },
    "secondary": {
      "light": "#424d45",
      "dark": "#d4dbcd"
    },
    "on-accent": {
      "light": "#ffffff",
      "dark": "#102a21"
    },
    "on-info": {
      "light": "#ffffff",
      "dark": "#152846"
    },
    "on-success": {
      "light": "#ffffff",
      "dark": "#122a1b"
    },
    "on-warning": {
      "light": "#ffffff",
      "dark": "#322106"
    },
    "on-danger": {
      "light": "#ffffff",
      "dark": "#400f1c"
    }
  },
  "borders": {
    "subtle": {
      "light": "#72766b",
      "dark": "#82937f"
    },
    "default": {
      "light": "#646a60",
      "dark": "#909f89"
    },
    "control": {
      "light": "#3e5446",
      "dark": "#b8c9b5"
    },
    "info": {
      "light": "#37598a",
      "dark": "#a9c7f5"
    },
    "success": {
      "light": "#38604a",
      "dark": "#abdbb7"
    },
    "warning": {
      "light": "#70551d",
      "dark": "#dfbf7d"
    },
    "danger": {
      "light": "#914054",
      "dark": "#e4a6b1"
    }
  },
  "layers": {
    "order": {
      "light": [
        "base",
        "sticky",
        "popover",
        "backdrop",
        "modal",
        "toast"
      ],
      "dark": [
        "base",
        "sticky",
        "popover",
        "backdrop",
        "modal",
        "toast"
      ]
    }
  },
  "motion": {
    "snap": {
      "light": {
        "durationMs": 120,
        "easing": [
          0.2,
          0,
          0,
          1
        ],
        "properties": [
          "border-color",
          "color"
        ]
      },
      "dark": {
        "durationMs": 120,
        "easing": [
          0.2,
          0,
          0,
          1
        ],
        "properties": [
          "border-color",
          "color"
        ]
      }
    },
    "overlay": {
      "light": {
        "durationMs": 180,
        "easing": [
          0.2,
          0,
          0,
          1
        ],
        "properties": [
          "opacity"
        ]
      },
      "dark": {
        "durationMs": 180,
        "easing": [
          0.2,
          0,
          0,
          1
        ],
        "properties": [
          "opacity"
        ]
      }
    },
    "reducedMotion": {
      "light": "instant",
      "dark": "instant"
    }
  }
} as const;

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
