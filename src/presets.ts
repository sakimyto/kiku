import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { generateAccessiblePalette } from "./palette.ts";
import type { ContractInput } from "./types.ts";

export type KikuPresetName = "minimal" | "editorial" | "industrial";

export interface KikuPresetBundle {
  readonly designMd: string;
  readonly themeCss: string;
  readonly contractTs: string;
}

const SHARED_ROLES_INPUT: ContractInput = {
  layers: ["base", "sticky", "popover", "backdrop", "modal", "toast"],
  motion: { reducedMotion: "instant" },
  roles: {
    button: {
      base: ["inline-flex", "items-center", "justify-center", "rounded-md", "hover:opacity-90", "focus-visible:outline-2", "disabled:opacity-50"],
      variants: {
        variant: {
          primary: ["bg-surface-accent", "text-ink-on-accent"],
          ghost: ["bg-surface-canvas", "text-ink-primary", "border", "border-border-default"],
        },
        size: { md: ["px-4", "py-2", "text-sm"] },
      },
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
      base: ["bg-surface-canvas", "text-ink-primary", "border", "border-border-default", "rounded-md", "px-3", "py-2", "focus-visible:outline-2", "disabled:opacity-50", "aria-[invalid=true]:outline-2"],
      ownedProperties: ["background", "color", "border-radius"],
    },
  },
};

const SHARED_CONTRACT_TS = `import { defineContract } from "kiku";\n\nexport default defineContract(${JSON.stringify(SHARED_ROLES_INPUT, null, 2).replace(
  /\[\n\s+"base",[\s\S]*?"toast"\n\s+\]/,
  '["base", "sticky", "popover", "backdrop", "modal", "toast"]'
)});\n`;

const COLOR_KEYS = [
  "surface-canvas", "surface-card", "surface-accent",
  "ink-primary", "ink-secondary", "ink-muted", "ink-on-accent", "border-default",
] as const;

function makePreset(cfg: {
  title: string; heading: string; desc: string;
  light: readonly string[]; dark: readonly string[];
  lh: readonly [number, number, number]; hSize: number; rad: readonly [number, number, number];
}): KikuPresetBundle {
  const mdColors = COLOR_KEYS.map((k, i) => `  ${k}: "${cfg.light[i]}"`).join("\n");
  const lightCss = COLOR_KEYS.map((k, i) => `  --color-${k}: ${cfg.light[i]};`).join("\n");
  const darkCss = COLOR_KEYS.map((k, i) => `  --color-${k}: ${cfg.dark[i]};`).join("\n");
  return {
    designMd: `---\nname: ${cfg.title}\ncolors:\n${mdColors}\ntypography:\n  body-sm:\n    fontSize: 14px\n    lineHeight: ${cfg.lh[0]}\n  body-md:\n    fontSize: 16px\n    lineHeight: ${cfg.lh[1]}\n  heading-lg:\n    fontSize: ${cfg.hSize}px\n    lineHeight: ${cfg.lh[2]}\nrounded:\n  sm: ${cfg.rad[0]}px\n  md: ${cfg.rad[1]}px\n  lg: ${cfg.rad[2]}px\nspacing:\n  sm: 8px\n  md: 16px\n  lg: 24px\n---\n\n## ${cfg.heading}\n${cfg.desc}\n`,
    themeCss: `@import "tailwindcss";\n\n@theme {\n  --color-*: initial;\n${lightCss}\n}\n\n.dark {\n${darkCss}\n}\n`,
    contractTs: SHARED_CONTRACT_TS,
  };
}

export const KIKU_PRESETS: Readonly<Record<KikuPresetName, KikuPresetBundle>> = {
  minimal: makePreset({
    title: "Minimal Contract", heading: "Minimal Utilitarian",
    desc: "Crisp monochrome surfaces paired with a high-contrast cobalt primary accent.",
    light: ["#ffffff", "#f4f4f5", "#1d4ed8", "#09090b", "#3f3f46", "#52525b", "#ffffff", "#e4e4e7"],
    dark: ["#09090b", "#18181b", "#1d4ed8", "#fafafa", "#d4d4d8", "#a1a1aa", "#ffffff", "#27272a"],
    lh: [1.45, 1.5, 1.3], hSize: 24, rad: [4, 8, 12],
  }),
  editorial: makePreset({
    title: "Editorial Contract", heading: "Editorial Warm Paper",
    desc: "Warm unbleached paper surfaces with deep ink blacks and terracotta accents.",
    light: ["#faf8f5", "#f2ede4", "#7c2d12", "#1c1917", "#44403c", "#57534e", "#faf8f5", "#d6d0c4"],
    dark: ["#141210", "#1f1c18", "#9a3412", "#faf8f5", "#e7e5e4", "#a8a29e", "#ffffff", "#332e28"],
    lh: [1.5, 1.6, 1.25], hSize: 28, rad: [2, 4, 8],
  }),
  industrial: makePreset({
    title: "Industrial Contract", heading: "Industrial Precision",
    desc: "Cool technical slate palette with high-clarity teal interactive accents.",
    light: ["#f8fafc", "#e2e8f0", "#0f766e", "#0f172a", "#334155", "#475569", "#ffffff", "#cbd5e1"],
    dark: ["#020617", "#0f172a", "#0f766e", "#f8fafc", "#cbd5e1", "#94a3b8", "#ffffff", "#1e293b"],
    lh: [1.4, 1.5, 1.25], hSize: 24, rad: [2, 6, 8],
  }),
};

/** Fast in-memory contract object for built-in presets (avoids TS transpilation on `extends: "minimal"`). */
export function getPresetContractInput(): ContractInput {
  return SHARED_ROLES_INPUT;
}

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
      - run: npx kiku check src --format sarif > kiku.sarif
        continue-on-error: true
      - uses: github/codeql-action/upload-sarif@v3
        if: always()
        with:
          sarif_file: kiku.sarif
      - run: npx kiku check src --format pretty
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
  options: { readonly preset?: KikuPresetName; readonly brand?: string; readonly highContrast?: boolean; readonly mcp?: boolean; readonly ci?: boolean; readonly force?: boolean } = {}
): ScaffoldResult {
  const absDir = resolve(dir);
  mkdirSync(absDir, { recursive: true });
  const createdFiles: string[] = [];
  const skippedFiles: string[] = [];
  const maybeWrite = (path: string, content: string) => {
    if (existsSync(path) && !options.force) { skippedFiles.push(path); return; }
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
    createdFiles.push(path);
  };

  const contractPath = join(absDir, "kiku.contract.ts");
  if (options.brand) {
    const pal = generateAccessiblePalette({ brand: options.brand, includeHighContrast: options.highContrast });
    maybeWrite(join(absDir, "DESIGN.md"), pal.designMd);
    maybeWrite(join(absDir, "theme.css"), pal.themeCss);
    maybeWrite(contractPath, pal.contractTs);
  } else if (options.preset) {
    const b = KIKU_PRESETS[options.preset];
    maybeWrite(join(absDir, "DESIGN.md"), b.designMd);
    maybeWrite(join(absDir, "theme.css"), b.themeCss);
    maybeWrite(contractPath, b.contractTs);
  } else {
    maybeWrite(contractPath, 'import { defineContract } from "kiku";\n\nexport default defineContract({\n  layers: ["base", "sticky", "popover", "backdrop", "modal", "toast"],\n  motion: { reducedMotion: "instant" },\n});\n');
  }

  if (options.ci) maybeWrite(join(absDir, ".github", "workflows", "kiku.yml"), generateGithubCiWorkflow());
  return { contractPath, createdFiles, skippedFiles, ...(options.preset ? { preset: options.preset } : {}), ...(options.brand ? { brand: options.brand } : {}) };
}
