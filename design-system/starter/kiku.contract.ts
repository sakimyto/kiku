// SPDX-License-Identifier: MIT
import { defineContract } from "@sakimyto/kiku";
const tokens = {
  "surfaces": {
    "canvas": {
      "light": "#f7fbf8",
      "dark": "#0d1411"
    },
    "card": {
      "light": "#edf4ef",
      "dark": "#151d19"
    },
    "sunken": {
      "light": "#e4ede7",
      "dark": "#1b2420"
    },
    "raised": {
      "light": "#ffffff",
      "dark": "#232e29"
    },
    "container-high": {
      "light": "#dce7e0",
      "dark": "#232e29"
    },
    "container-highest": {
      "light": "#d2dfd7",
      "dark": "#2e3a34"
    },
    "accent": {
      "light": "#006a56",
      "dark": "#7cd8be"
    },
    "accent-container": {
      "light": "#a6f2db",
      "dark": "#005141"
    },
    "secondary-container": {
      "light": "#cbe9de",
      "dark": "#314c44"
    },
    "tertiary-container": {
      "light": "#ffe086",
      "dark": "#584400"
    },
    "info": {
      "light": "#154987",
      "dark": "#94c6ff"
    },
    "info-container": {
      "light": "#d6e3ff",
      "dark": "#18365c"
    },
    "success": {
      "light": "#0f5a3e",
      "dark": "#7ee8bc"
    },
    "success-container": {
      "light": "#c4f0d5",
      "dark": "#0d442b"
    },
    "warning": {
      "light": "#745b00",
      "dark": "#e8c352"
    },
    "warning-container": {
      "light": "#ffe086",
      "dark": "#584400"
    },
    "danger": {
      "light": "#ba1a1a",
      "dark": "#ffb4ab"
    },
    "danger-container": {
      "light": "#ffdad6",
      "dark": "#63080d"
    }
  },
  "inks": {
    "primary": {
      "light": "#171d1b",
      "dark": "#dee4e0"
    },
    "secondary": {
      "light": "#3f4945",
      "dark": "#bfc9c4"
    },
    "on-accent": {
      "light": "#ffffff",
      "dark": "#00382c"
    },
    "on-accent-container": {
      "light": "#002019",
      "dark": "#a6f2db"
    },
    "on-secondary-container": {
      "light": "#052019",
      "dark": "#cbe9de"
    },
    "on-tertiary-container": {
      "light": "#241a00",
      "dark": "#ffe086"
    },
    "on-info": {
      "light": "#ffffff",
      "dark": "#00315f"
    },
    "on-info-container": {
      "light": "#001b3e",
      "dark": "#d6e3ff"
    },
    "on-success": {
      "light": "#ffffff",
      "dark": "#003824"
    },
    "on-success-container": {
      "light": "#002111",
      "dark": "#c4f0d5"
    },
    "on-warning": {
      "light": "#ffffff",
      "dark": "#3d2e00"
    },
    "on-warning-container": {
      "light": "#241a00",
      "dark": "#ffe086"
    },
    "on-danger": {
      "light": "#ffffff",
      "dark": "#5c0005"
    },
    "on-danger-container": {
      "light": "#410002",
      "dark": "#ffdad6"
    }
  },
  "borders": {
    "subtle": {
      "light": "#5c6763",
      "dark": "#89938e"
    },
    "default": {
      "light": "#525e59",
      "dark": "#95a09a"
    },
    "control": {
      "light": "#3f4945",
      "dark": "#bfc9c4"
    },
    "hairline": {
      "light": "#bfc9c4",
      "dark": "#3f4945"
    },
    "info": {
      "light": "#154987",
      "dark": "#94c6ff"
    },
    "success": {
      "light": "#0f5a3e",
      "dark": "#7ee8bc"
    },
    "warning": {
      "light": "#745b00",
      "dark": "#e8c352"
    },
    "danger": {
      "light": "#ba1a1a",
      "dark": "#ffb4ab"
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
        "durationMs": 200,
        "easing": [
          0.34,
          1.4,
          0.64,
          1
        ],
        "properties": [
          "transform",
          "border-color"
        ]
      },
      "dark": {
        "durationMs": 200,
        "easing": [
          0.34,
          1.4,
          0.64,
          1
        ],
        "properties": [
          "transform",
          "border-color"
        ]
      }
    },
    "overlay": {
      "light": {
        "durationMs": 220,
        "easing": [
          0.2,
          0,
          0,
          1
        ],
        "properties": [
          "opacity",
          "transform"
        ]
      },
      "dark": {
        "durationMs": 220,
        "easing": [
          0.2,
          0,
          0,
          1
        ],
        "properties": [
          "opacity",
          "transform"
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
