import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { generateAccessiblePalette } from "./palette.ts";
import { stockRoleDefaults } from "./role-defaults.ts";

export type KikuPresetName = "minimal" | "editorial" | "industrial";

export interface KikuPresetBundle {
  readonly designMd: string;
  readonly themeCss: string;
  readonly contractTs: string;
}

const SHARED_ROLES_BLOCK = `  layers: ["base", "sticky", "popover", "backdrop", "modal", "toast"],
  motion: { reducedMotion: "instant" },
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
          ghost: ["bg-surface-canvas", "text-ink-primary", "border", "border-border-default"],
        },
        size: {
          md: ["px-4", "py-2", "text-sm"],
        },
      },
      defaultVariants: ${JSON.stringify(stockRoleDefaults("button"))},
      ownedProperties: ["background", "color", "border-radius", "layer", "motion"],
    },
    card: {
      base: ["bg-surface-card", "text-ink-primary", "border", "border-border-default", "rounded-lg", "p-6"],
      ownedProperties: ["background", "color", "border-radius"],
    },
    badge: {
      base: ["inline-flex", "items-center", "rounded-md", "px-3", "py-1", "text-sm"],
      variants: {
        tone: {
          accent: ["bg-surface-accent", "text-ink-on-accent"],
          neutral: ["bg-surface-card", "text-ink-secondary"],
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
  },`;

export const KIKU_PRESETS: Readonly<Record<KikuPresetName, KikuPresetBundle>> = {
  minimal: {
    designMd: `---
name: Minimal Contract
colors:
  surface-canvas: "#ffffff"
  surface-card: "#f4f4f5"
  surface-accent: "#1d4ed8"
  ink-primary: "#09090b"
  ink-secondary: "#3f3f46"
  ink-muted: "#52525b"
  ink-on-accent: "#ffffff"
  border-default: "#e4e4e7"
typography:
  body-sm:
    fontSize: 14px
    lineHeight: 1.45
  body-md:
    fontSize: 16px
    lineHeight: 1.5
  heading-lg:
    fontSize: 24px
    lineHeight: 1.3
rounded:
  sm: 4px
  md: 8px
  lg: 12px
spacing:
  sm: 8px
  md: 16px
  lg: 24px
---

## Minimal Utilitarian
Crisp monochrome surfaces paired with a high-contrast cobalt primary accent.
`,
    themeCss: `@import "tailwindcss";

@theme {
  --color-*: initial;
  --color-surface-canvas: #ffffff;
  --color-surface-card: #f4f4f5;
  --color-surface-accent: #1d4ed8;
  --color-ink-primary: #09090b;
  --color-ink-secondary: #3f3f46;
  --color-ink-muted: #52525b;
  --color-ink-on-accent: #ffffff;
  --color-border-default: #e4e4e7;
}

.dark {
  --color-surface-canvas: #09090b;
  --color-surface-card: #18181b;
  --color-surface-accent: #1d4ed8;
  --color-ink-primary: #fafafa;
  --color-ink-secondary: #d4d4d8;
  --color-ink-muted: #a1a1aa;
  --color-ink-on-accent: #ffffff;
  --color-border-default: #27272a;
}
`,
    contractTs: `import { defineContract } from "@sakimyto/kiku";

export default defineContract({
${SHARED_ROLES_BLOCK}
});
`,
  },

  editorial: {
    designMd: `---
name: Editorial Contract
colors:
  surface-canvas: "#faf8f5"
  surface-card: "#f2ede4"
  surface-accent: "#7c2d12"
  ink-primary: "#1c1917"
  ink-secondary: "#44403c"
  ink-muted: "#57534e"
  ink-on-accent: "#faf8f5"
  border-default: "#d6d0c4"
typography:
  body-sm:
    fontSize: 14px
    lineHeight: 1.5
  body-md:
    fontSize: 16px
    lineHeight: 1.6
  heading-lg:
    fontSize: 28px
    lineHeight: 1.25
rounded:
  sm: 2px
  md: 4px
  lg: 8px
spacing:
  sm: 8px
  md: 16px
  lg: 24px
---

## Editorial Warm Paper
Warm unbleached paper surfaces with deep ink blacks and terracotta accents.
`,
    themeCss: `@import "tailwindcss";

@theme {
  --color-*: initial;
  --color-surface-canvas: #faf8f5;
  --color-surface-card: #f2ede4;
  --color-surface-accent: #7c2d12;
  --color-ink-primary: #1c1917;
  --color-ink-secondary: #44403c;
  --color-ink-muted: #57534e;
  --color-ink-on-accent: #faf8f5;
  --color-border-default: #d6d0c4;
}

.dark {
  --color-surface-canvas: #141210;
  --color-surface-card: #1f1c18;
  --color-surface-accent: #9a3412;
  --color-ink-primary: #faf8f5;
  --color-ink-secondary: #e7e5e4;
  --color-ink-muted: #a8a29e;
  --color-ink-on-accent: #ffffff;
  --color-border-default: #332e28;
}
`,
    contractTs: `import { defineContract } from "@sakimyto/kiku";

export default defineContract({
${SHARED_ROLES_BLOCK}
});
`,
  },

  industrial: {
    designMd: `---
name: Industrial Contract
colors:
  surface-canvas: "#f8fafc"
  surface-card: "#e2e8f0"
  surface-accent: "#0f766e"
  ink-primary: "#0f172a"
  ink-secondary: "#334155"
  ink-muted: "#475569"
  ink-on-accent: "#ffffff"
  border-default: "#cbd5e1"
typography:
  body-sm:
    fontSize: 14px
    lineHeight: 1.4
  body-md:
    fontSize: 16px
    lineHeight: 1.5
  heading-lg:
    fontSize: 24px
    lineHeight: 1.25
rounded:
  sm: 2px
  md: 6px
  lg: 8px
spacing:
  sm: 8px
  md: 16px
  lg: 24px
---

## Industrial Precision
Cool technical slate palette with high-clarity teal interactive accents.
`,
    themeCss: `@import "tailwindcss";

@theme {
  --color-*: initial;
  --color-surface-canvas: #f8fafc;
  --color-surface-card: #e2e8f0;
  --color-surface-accent: #0f766e;
  --color-ink-primary: #0f172a;
  --color-ink-secondary: #334155;
  --color-ink-muted: #475569;
  --color-ink-on-accent: #ffffff;
  --color-border-default: #cbd5e1;
}

.dark {
  --color-surface-canvas: #020617;
  --color-surface-card: #0f172a;
  --color-surface-accent: #0f766e;
  --color-ink-primary: #f8fafc;
  --color-ink-secondary: #cbd5e1;
  --color-ink-muted: #94a3b8;
  --color-ink-on-accent: #ffffff;
  --color-border-default: #1e293b;
}
`,
    contractTs: `import { defineContract } from "@sakimyto/kiku";

export default defineContract({
${SHARED_ROLES_BLOCK}
});
`,
  },
};

export function generateGithubCiWorkflow(): string {
  return `name: kiku-ui-contract

on:
  pull_request:
  push:
    branches: [main]

jobs:
  kiku-check:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      security-events: write
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "22"
      - run: npm ci
      - run: npx @sakimyto/kiku check src --format sarif > kiku.sarif
        continue-on-error: true
      - uses: github/codeql-action/upload-sarif@v3
        if: always()
        with:
          sarif_file: kiku.sarif
      - run: npx @sakimyto/kiku check src --format pretty
`;
}

export interface ScaffoldResult {
  readonly contractPath: string;
  readonly createdFiles: readonly string[];
  readonly skippedFiles: readonly string[];
  readonly preset?: KikuPresetName;
  readonly brand?: string;
}

/** Scaffold contract files (`kiku.contract.ts`, optional preset or `--brand` OKLCH `DESIGN.md` + `theme.css`, and optional GitHub CI workflow). */
export function scaffoldProject(
  dir: string,
  options: {
    readonly preset?: KikuPresetName;
    readonly brand?: string;
    readonly highContrast?: boolean;
    readonly mcp?: boolean;
    readonly ci?: boolean;
    readonly force?: boolean;
  } = {}
): ScaffoldResult {
  const absDir = resolve(dir);
  mkdirSync(absDir, { recursive: true });
  const createdFiles: string[] = [];
  const skippedFiles: string[] = [];

  const maybeWrite = (path: string, content: string) => {
    if (existsSync(path) && !options.force) {
      skippedFiles.push(path);
      return;
    }
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
    createdFiles.push(path);
  };

  const contractPath = join(absDir, "kiku.contract.ts");
  if (options.brand) {
    const pal = generateAccessiblePalette({
      brand: options.brand,
      includeHighContrast: options.highContrast,
    });
    maybeWrite(join(absDir, "DESIGN.md"), pal.designMd);
    maybeWrite(join(absDir, "theme.css"), pal.themeCss);
    maybeWrite(contractPath, pal.contractTs);
  } else if (options.preset) {
    const bundle = KIKU_PRESETS[options.preset];
    maybeWrite(join(absDir, "DESIGN.md"), bundle.designMd);
    maybeWrite(join(absDir, "theme.css"), bundle.themeCss);
    maybeWrite(contractPath, bundle.contractTs);
  } else {
    maybeWrite(
      contractPath,
      [
        'import { defineContract } from "@sakimyto/kiku";',
        "",
        "export default defineContract({",
        '  layers: ["base", "sticky", "popover", "backdrop", "modal", "toast"],',
        '  motion: { reducedMotion: "instant" },',
        "});",
        "",
      ].join("\n")
    );
  }

  if (options.ci) {
    maybeWrite(join(absDir, ".github", "workflows", "kiku.yml"), generateGithubCiWorkflow());
  }

  return {
    contractPath,
    createdFiles,
    skippedFiles,
    ...(options.preset ? { preset: options.preset } : {}),
    ...(options.brand ? { brand: options.brand } : {}),
  };
}
