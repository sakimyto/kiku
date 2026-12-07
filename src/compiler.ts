import { readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { gzipSync } from "node:zlib";
import ts from "typescript";
import { readCssWithLocalImports } from "./contract.ts";
import { computeLspLineStarts, offsetToLspLineCol } from "./line-col.ts";
import { isTemplateFile, parseTemplateFile } from "./template-parser.ts";
import { stockRoleDefaults } from "./role-defaults.ts";
import { __kikuLookup } from "./ui.ts";
import type {
  CompileBackend,
  CompiledContract,
  EmitCssResult,
  TransformResult,
} from "./types.ts";

export const LAYER_ORDER = [
  "kiku.reset",
  "kiku.tokens",
  "kiku.role.base",
  "kiku.role.variant",
  "kiku.layout",
  "kiku.state",
  "kiku.unsafe",
] as const;

const RESPONSIVE_PREFIXES: Readonly<Record<string, number>> = {
  sm: 640,
  md: 768,
  lg: 1024,
  xl: 1280,
  "2xl": 1536,
};

const CONTAINER_PREFIXES: Readonly<Record<string, number>> = {
  "@sm": 24,
  "@md": 28,
  "@lg": 32,
  "@xl": 36,
};

function splitCssSegments(raw: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "\\") i++;
    else if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "[" || ch === "(") depth++;
    else if ((ch === "]" || ch === ")") && depth > 0) depth--;
    else if (ch === separator && depth === 0) {
      parts.push(raw.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(raw.slice(start));
  return parts;
}

const splitVariantTokens = (raw: string): string[] => splitCssSegments(raw, ":");

const STATE_PSEUDO_MAP: Readonly<Record<string, string>> = {
  hover: ":hover",
  active: ":active",
  "focus-visible": ":focus-visible",
  focus: ":focus",
  disabled: ':disabled, &[aria-disabled="true"], &[data-disabled]',
  invalid: ':invalid, &[aria-invalid="true"], &[data-invalid]',
  open: '&[open], &:popover-open, &[data-open], &[data-state="open"]',
  "aria-expanded": '&[aria-expanded="true"], &[data-popup-open]',
  "aria-selected": '&[aria-selected="true"], &[data-selected], &[data-state="active"]',
};

function escapeCssIdent(cls: string): string {
  return cls.replace(/^(-?)([0-9])|[^a-zA-Z0-9_-]/g, (ch, sign, digit) =>
    digit ? `${sign}\\3${digit} ` : `\\${ch}`);
}

function resolveSpaceDecl(contract: CompiledContract, val: string): string | null {
  const negative = val.startsWith("-");
  const clean = negative ? val.slice(1) : val;
  if (clean === "auto" && !negative) return "auto";
  if (clean === "full") return negative ? "-100%" : "100%";
  if (clean === "px") return negative ? "-1px" : "1px";
  if (Object.hasOwn(contract.visual.space, clean)) {
    const px = contract.visual.space[clean]!;
    return `${negative ? -px : px}px`;
  }
  const num = Number(clean);
  if (Number.isFinite(num)) {
    const px = num * 4;
    return `${negative ? -px : px}px`;
  }
  return null;
}

function parseTokenWithAlpha(value: string): { key: string; alpha: number | null } {
  const slashIdx = value.indexOf("/");
  if (slashIdx === -1) return { key: value, alpha: null };
  const key = value.slice(0, slashIdx);
  const rawAlpha = value.slice(slashIdx + 1);
  if (!/^\d{1,3}$/.test(rawAlpha)) return { key: value, alpha: null };
  const alpha = Number(rawAlpha);
  if (alpha < 0 || alpha > 100) return { key: value, alpha: null };
  return { key, alpha };
}

function formatColorVar(
  bucket: "surface" | "ink" | "border",
  key: string,
  alpha: number | null
): string {
  const v = `var(--kiku-${bucket}-${key})`;
  if (alpha === null || alpha === 100) return v;
  return `color-mix(in oklab, ${v} ${alpha}%, transparent)`;
}

function utilityToDecls(base: string, contract: CompiledContract): string[] {
  const hasSurface = (k: string) => Object.hasOwn(contract.visual.surfaces, k);
  const hasInk = (k: string) => Object.hasOwn(contract.visual.inks, k);
  const hasBorder = (k: string) => Object.hasOwn(contract.visual.borders, k);
  if (base.startsWith("bg-surface-")) {
    const parsed = parseTokenWithAlpha(base.slice("bg-surface-".length));
    if (hasSurface(parsed.key)) {
      return [`background-color: ${formatColorVar("surface", parsed.key, parsed.alpha)};`];
    }
  }
  if (base.startsWith("text-ink-")) {
    const parsed = parseTokenWithAlpha(base.slice("text-ink-".length));
    if (hasInk(parsed.key)) {
      return [`color: ${formatColorVar("ink", parsed.key, parsed.alpha)};`];
    }
  }
  if (base.startsWith("border-border-")) {
    const parsed = parseTokenWithAlpha(base.slice("border-border-".length));
    if (hasBorder(parsed.key)) {
      return [`border-color: ${formatColorVar("border", parsed.key, parsed.alpha)};`];
    }
  }
  if (base.startsWith("ring-border-")) {
    const parsed = parseTokenWithAlpha(base.slice("ring-border-".length));
    if (hasBorder(parsed.key)) {
      return [`--kiku-ring-color: ${formatColorVar("border", parsed.key, parsed.alpha)};`];
    }
  }
  if (base.startsWith("ring-surface-")) {
    const parsed = parseTokenWithAlpha(base.slice("ring-surface-".length));
    if (hasSurface(parsed.key)) {
      return [`--kiku-ring-color: ${formatColorVar("surface", parsed.key, parsed.alpha)};`];
    }
  }
  if (base.startsWith("outline-surface-")) {
    const parsed = parseTokenWithAlpha(base.slice("outline-surface-".length));
    if (hasSurface(parsed.key)) {
      return [`outline-color: ${formatColorVar("surface", parsed.key, parsed.alpha)};`];
    }
  }
  if (base.startsWith("outline-border-")) {
    const parsed = parseTokenWithAlpha(base.slice("outline-border-".length));
    if (hasBorder(parsed.key)) {
      return [`outline-color: ${formatColorVar("border", parsed.key, parsed.alpha)};`];
    }
  }
  if (base.startsWith("divide-border-")) {
    const parsed = parseTokenWithAlpha(base.slice("divide-border-".length));
    if (hasBorder(parsed.key)) {
      return [`--kiku-divide-color: ${formatColorVar("border", parsed.key, parsed.alpha)};`];
    }
  }
  if (base.startsWith("accent-surface-")) {
    const parsed = parseTokenWithAlpha(base.slice("accent-surface-".length));
    if (hasSurface(parsed.key)) {
      return [`accent-color: ${formatColorVar("surface", parsed.key, parsed.alpha)};`];
    }
  }
  if (base.startsWith("from-surface-")) {
    const parsed = parseTokenWithAlpha(base.slice("from-surface-".length));
    if (hasSurface(parsed.key)) {
      return [`--kiku-grad-from: ${formatColorVar("surface", parsed.key, parsed.alpha)};`];
    }
  }
  if (base.startsWith("via-surface-")) {
    const parsed = parseTokenWithAlpha(base.slice("via-surface-".length));
    if (hasSurface(parsed.key)) {
      const mid = formatColorVar("surface", parsed.key, parsed.alpha);
      return [`--kiku-grad-stops: var(--kiku-grad-from, transparent), ${mid}, var(--kiku-grad-to, transparent);`];
    }
  }
  if (base.startsWith("to-surface-")) {
    const parsed = parseTokenWithAlpha(base.slice("to-surface-".length));
    if (hasSurface(parsed.key)) {
      return [`--kiku-grad-to: ${formatColorVar("surface", parsed.key, parsed.alpha)};`];
    }
  }
  if (base.startsWith("fill-ink-")) {
    const parsed = parseTokenWithAlpha(base.slice("fill-ink-".length));
    if (hasInk(parsed.key)) {
      return [`fill: ${formatColorVar("ink", parsed.key, parsed.alpha)};`];
    }
  }
  if (base.startsWith("fill-surface-")) {
    const parsed = parseTokenWithAlpha(base.slice("fill-surface-".length));
    if (hasSurface(parsed.key)) {
      return [`fill: ${formatColorVar("surface", parsed.key, parsed.alpha)};`];
    }
  }
  if (base.startsWith("stroke-ink-")) {
    const parsed = parseTokenWithAlpha(base.slice("stroke-ink-".length));
    if (hasInk(parsed.key)) {
      return [`stroke: ${formatColorVar("ink", parsed.key, parsed.alpha)};`];
    }
  }
  if (base.startsWith("stroke-border-")) {
    const parsed = parseTokenWithAlpha(base.slice("stroke-border-".length));
    if (hasBorder(parsed.key)) {
      return [`stroke: ${formatColorVar("border", parsed.key, parsed.alpha)};`];
    }
  }
  if (base.startsWith("caret-surface-")) {
    const parsed = parseTokenWithAlpha(base.slice("caret-surface-".length));
    if (hasSurface(parsed.key)) {
      return [`caret-color: ${formatColorVar("surface", parsed.key, parsed.alpha)};`];
    }
  }
  if (base.startsWith("caret-ink-")) {
    const parsed = parseTokenWithAlpha(base.slice("caret-ink-".length));
    if (hasInk(parsed.key)) {
      return [`caret-color: ${formatColorVar("ink", parsed.key, parsed.alpha)};`];
    }
  }
  if (base.startsWith("decoration-surface-")) {
    const parsed = parseTokenWithAlpha(base.slice("decoration-surface-".length));
    if (hasSurface(parsed.key)) {
      return [`text-decoration-color: ${formatColorVar("surface", parsed.key, parsed.alpha)};`];
    }
  }
  if (base.startsWith("decoration-border-")) {
    const parsed = parseTokenWithAlpha(base.slice("decoration-border-".length));
    if (hasBorder(parsed.key)) {
      return [`text-decoration-color: ${formatColorVar("border", parsed.key, parsed.alpha)};`];
    }
  }
  if (base.startsWith("decoration-ink-")) {
    const parsed = parseTokenWithAlpha(base.slice("decoration-ink-".length));
    if (hasInk(parsed.key)) {
      return [`text-decoration-color: ${formatColorVar("ink", parsed.key, parsed.alpha)};`];
    }
  }
  if (base === "border") return ["border-width: 1px;", "border-style: solid;"];
  if (base === "rounded-full") return ["border-radius: 9999px;"];
  if (base === "rounded-none") return ["border-radius: 0px;"];
  if (base.startsWith("rounded-t-")) {
    const key = base.slice("rounded-t-".length);
    const val = key === "full" ? 9999 : key === "none" ? 0 : Object.hasOwn(contract.visual.radius, key) ? contract.visual.radius[key] : undefined;
    if (val !== undefined) {
      return [`border-top-left-radius: ${val}px;`, `border-top-right-radius: ${val}px;`];
    }
  }
  if (base.startsWith("rounded-b-")) {
    const key = base.slice("rounded-b-".length);
    const val = key === "full" ? 9999 : key === "none" ? 0 : Object.hasOwn(contract.visual.radius, key) ? contract.visual.radius[key] : undefined;
    if (val !== undefined) {
      return [`border-bottom-left-radius: ${val}px;`, `border-bottom-right-radius: ${val}px;`];
    }
  }
  if (base.startsWith("rounded-")) {
    const key = base.slice("rounded-".length);
    const val = Object.hasOwn(contract.visual.radius, key) ? contract.visual.radius[key] : undefined;
    if (val !== undefined) return [`border-radius: var(--kiku-radius-${key}, ${val}px);`];
  }
  if (base === "rounded") {
    const val = contract.visual.radius["md"] ?? 8;
    return [`border-radius: var(--kiku-radius-md, ${val}px);`];
  }
  if (base.startsWith("layer-")) {
    const key = base.slice("layer-".length);
    if (contract.layers.order.includes(key as never)) {
      return [`z-index: var(--kiku-layer-${key});`];
    }
  }
  if (base.startsWith("motion-")) {
    const key = base.slice("motion-".length);
    const m = Object.hasOwn(contract.motion.tokens, key) ? contract.motion.tokens[key] : undefined;
    if (m) {
      return [
        `transition-property: ${m.properties.join(", ")};`,
        `transition-duration: var(--kiku-motion-${key}-duration);`,
        `transition-timing-function: var(--kiku-motion-${key}-easing);`,
      ];
    }
  }

  // Container query marker & named container query & View Transitions
  if (base === "@container") return ["container-type: inline-size;"];
  const namedContainerDef = base.match(/^@container\/([a-zA-Z_][a-zA-Z0-9_-]*)$/);
  if (namedContainerDef) {
    return ["container-type: inline-size;", `container-name: ${namedContainerDef[1]};`];
  }
  const viewTransMatch = base.match(/^view-transition-\[([a-zA-Z_][a-zA-Z0-9_-]*)\]$/);
  if (viewTransMatch) {
    return [`view-transition-name: ${viewTransMatch[1]};`];
  }

  // Grid columns, rows, spans (1..12), & Subgrid
  if (base === "grid-cols-subgrid") return ["grid-template-columns: subgrid;"];
  if (base === "grid-rows-subgrid") return ["grid-template-rows: subgrid;"];
  const gridColsMatch = base.match(/^grid-cols-(\d+)$/);
  if (gridColsMatch) {
    const cols = Number(gridColsMatch[1]);
    if (cols >= 1 && cols <= 12) {
      return [`grid-template-columns: repeat(${cols}, minmax(0, 1fr));`];
    }
  }
  const gridColsArbMatch = base.match(/^grid-cols-\[([0-9a-zA-Z._%(),\s-]+)\]$/);
  if (gridColsArbMatch) {
    const tracks = gridColsArbMatch[1]!.replace(/_/g, " ").trim();
    if (tracks) return [`grid-template-columns: ${tracks};`];
  }
  const gridRowsMatch = base.match(/^grid-rows-([1-6])$/);
  if (gridRowsMatch) {
    return [`grid-template-rows: repeat(${gridRowsMatch[1]}, minmax(0, 1fr));`];
  }
  const rowSpanMatch = base.match(/^row-span-([1-6])$/);
  if (rowSpanMatch) {
    return [`grid-row: span ${rowSpanMatch[1]} / span ${rowSpanMatch[1]};`];
  }
  if (base === "col-span-full") return ["grid-column: 1 / -1;"];
  const colSpanMatch = base.match(/^col-span-(\d+)$/);
  if (colSpanMatch) {
    const span = Number(colSpanMatch[1]);
    if (span >= 1 && span <= 12) {
      return [`grid-column: span ${span} / span ${span};`];
    }
  }

  // Spacing utilities (logical & scroll properties before physical shorthands)
  const spacePrefixes: ReadonlyArray<[string, string[]]> = [
    ["ps-", ["padding-inline-start"]],
    ["pe-", ["padding-inline-end"]],
    ["ms-", ["margin-inline-start"]],
    ["me-", ["margin-inline-end"]],
    ["scroll-mt-", ["scroll-margin-top"]],
    ["scroll-mb-", ["scroll-margin-bottom"]],
    ["scroll-pt-", ["scroll-padding-top"]],
    ["scroll-pb-", ["scroll-padding-bottom"]],
    ["px-", ["padding-left", "padding-right"]],
    ["py-", ["padding-top", "padding-bottom"]],
    ["pt-", ["padding-top"]],
    ["pr-", ["padding-right"]],
    ["pb-", ["padding-bottom"]],
    ["pl-", ["padding-left"]],
    ["p-", ["padding"]],
    ["mx-", ["margin-left", "margin-right"]],
    ["my-", ["margin-top", "margin-bottom"]],
    ["mt-", ["margin-top"]],
    ["mr-", ["margin-right"]],
    ["mb-", ["margin-bottom"]],
    ["ml-", ["margin-left"]],
    ["m-", ["margin"]],
    ["gap-x-", ["column-gap"]],
    ["gap-y-", ["row-gap"]],
    ["gap-", ["gap"]],
  ];
  for (const [pref, props] of spacePrefixes) {
    if (base.startsWith(pref)) {
      const val = resolveSpaceDecl(contract, base.slice(pref.length));
      if (val) return props.map((p) => `${p}: ${val};`);
    }
  }

  // Positioning offsets (physical + RTL-safe logical, including negative -top-2, -end-2 etc.)
  const offsetPrefixes: ReadonlyArray<[string, string]> = [
    ["start-", "inset-inline-start"],
    ["end-", "inset-inline-end"],
    ["top-", "top"],
    ["right-", "right"],
    ["bottom-", "bottom"],
    ["left-", "left"],
  ];
  const isNegOffset = base.startsWith("-");
  const cleanOffsetBase = isNegOffset ? base.slice(1) : base;
  for (const [pref, prop] of offsetPrefixes) {
    if (cleanOffsetBase.startsWith(pref)) {
      const val = resolveSpaceDecl(
        contract,
        (isNegOffset ? "-" : "") + cleanOffsetBase.slice(pref.length)
      );
      if (val) return [`${prop}: ${val};`];
    }
  }

  // Fractional & viewport sizing + safe arbitrary layout geometry (never arbitrary colors or z-index)
  if (base === "w-1/2") return ["width: 50%;"];
  if (base === "w-1/3") return ["width: 33.333333%;"];
  if (base === "w-2/3") return ["width: 66.666667%;"];
  if (base === "w-1/4") return ["width: 25%;"];
  if (base === "w-3/4") return ["width: 75%;"];
  if (base === "w-screen") return ["width: 100vw;"];
  if (base === "h-screen") return ["height: 100vh;"];
  if (base === "h-dvh") return ["height: 100dvh;"];
  if (base === "min-h-dvh") return ["min-height: 100dvh;"];
  if (base === "max-w-none") return ["max-width: none;"];
  if (base === "max-w-fit") return ["max-width: fit-content;"];

  const arbLayoutMatch = base.match(/^(w|h|min-w|max-w|min-h|max-h|gap|p)-\[([^\]]+)\]$/);
  if (arbLayoutMatch) {
    const prefix = arbLayoutMatch[1]!;
    const expr = arbLayoutMatch[2]!.replace(/_/g, " ").trim();
    if (/^(?:\d+(?:\.\d+)?(?:px|rem|em|%|vw|vh|dvh|ch)|calc\([^;{}]+\))$/.test(expr)) {
      const propMap: Readonly<Record<string, string>> = {
        w: "width",
        h: "height",
        "min-w": "min-width",
        "max-w": "max-width",
        "min-h": "min-height",
        "max-h": "max-height",
        gap: "gap",
        p: "padding",
      };
      return [`${propMap[prefix]!}: ${expr};`];
    }
  }

  // Sizing
  if (base === "w-full") return ["width: 100%;"];
  if (base === "w-auto") return ["width: auto;"];
  if (base === "w-fit") return ["width: fit-content;"];
  if (base === "h-full") return ["height: 100%;"];
  if (base === "h-auto") return ["height: auto;"];
  if (base === "h-fit") return ["height: fit-content;"];
  if (base === "min-h-screen") return ["min-height: 100vh;"];
  if (base === "min-h-0") return ["min-height: 0px;"];
  if (base === "min-w-0") return ["min-width: 0px;"];
  if (base.startsWith("size-")) {
    const v = resolveSpaceDecl(contract, base.slice(5));
    if (v) return [`width: ${v};`, `height: ${v};`];
  }
  if (base.startsWith("min-w-")) {
    const v = resolveSpaceDecl(contract, base.slice(6));
    if (v) return [`min-width: ${v};`];
  }
  if (base.startsWith("min-h-")) {
    const v = resolveSpaceDecl(contract, base.slice(6));
    if (v) return [`min-height: ${v};`];
  }
  if (base.startsWith("max-h-")) {
    const v = resolveSpaceDecl(contract, base.slice(6));
    if (v) return [`max-height: ${v};`];
  }
  if (base.startsWith("w-")) {
    const v = resolveSpaceDecl(contract, base.slice(2));
    if (v) return [`width: ${v};`];
  }
  if (base.startsWith("h-")) {
    const v = resolveSpaceDecl(contract, base.slice(2));
    if (v) return [`height: ${v};`];
  }
  if (base.startsWith("max-w-")) {
    const k = base.slice(6);
    const maxMap: Readonly<Record<string, string>> = {
      xs: "20rem",
      sm: "24rem",
      md: "28rem",
      lg: "32rem",
      xl: "36rem",
      "2xl": "42rem",
      full: "100%",
      prose: `${Math.floor(contract.aesthetics.maxProseLineWidthCh * 0.52)}em`,
      "screen-md": "768px",
      "screen-lg": "1024px",
      "screen-xl": "1280px",
    };
    if (Object.hasOwn(maxMap, k)) return [`max-width: ${maxMap[k]};`];
  }

  // Typography
  if (base.startsWith("text-")) {
    const typeKey = base.slice(5);
    const scale = Object.hasOwn(contract.visual.typeScale, typeKey)
      ? contract.visual.typeScale[typeKey]
      : undefined;
    if (scale) {
      return [`font-size: ${scale.fontSizePx}px;`, `line-height: ${scale.lineHeight};`];
    }
  }
  if (base === "font-normal") return ["font-weight: 400;"];
  if (base === "font-medium") return ["font-weight: 500;"];
  if (base === "font-semibold") return ["font-weight: 600;"];
  if (base === "font-bold") return ["font-weight: 700;"];
  if (base === "font-sans") return ["font-family: ui-sans-serif, system-ui, sans-serif;"];
  if (base === "font-mono") return ["font-family: ui-monospace, SFMono-Regular, monospace;"];
  if (base === "tracking-tight") return ["letter-spacing: -0.025em;"];
  if (base === "tracking-wide") return ["letter-spacing: 0.025em;"];
  if (base === "leading-none") return ["line-height: 1;"];
  if (base === "leading-tight") return ["line-height: 1.25;"];
  if (base === "leading-normal") return ["line-height: 1.5;"];
  if (base === "leading-relaxed") return ["line-height: 1.625;"];
  if (base === "tabular-nums") return ["font-variant-numeric: tabular-nums;"];
  if (base === "uppercase") return ["text-transform: uppercase;"];
  if (base === "capitalize") return ["text-transform: capitalize;"];
  if (base === "italic") return ["font-style: italic;"];
  if (base === "antialiased") return ["-webkit-font-smoothing: antialiased;", "-moz-osx-font-smoothing: grayscale;"];
  if (base === "truncate") {
    return ["overflow: hidden;", "text-overflow: ellipsis;", "white-space: nowrap;"];
  }

  // Display, flex/grid, position, overflow, shadows, a11y, interactive
  const staticMap: Readonly<Record<string, string[]>> = {
    block: ["display: block;"],
    inline: ["display: inline;"],
    "inline-block": ["display: inline-block;"],
    flex: ["display: flex;"],
    "inline-flex": ["display: inline-flex;"],
    grid: ["display: grid;"],
    "inline-grid": ["display: inline-grid;"],
    hidden: ["display: none;"],
    "flex-col": ["flex-direction: column;"],
    "flex-row": ["flex-direction: row;"],
    "flex-wrap": ["flex-wrap: wrap;"],
    "flex-1": ["flex: 1 1 0%;"],
    grow: ["flex-grow: 1;"],
    "shrink-0": ["flex-shrink: 0;"],
    "items-center": ["align-items: center;"],
    "items-start": ["align-items: flex-start;"],
    "items-end": ["align-items: flex-end;"],
    "justify-center": ["justify-content: center;"],
    "justify-between": ["justify-content: space-between;"],
    "justify-start": ["justify-content: flex-start;"],
    "justify-end": ["justify-content: flex-end;"],
    "place-items-center": ["place-items: center;"],
    "place-content-center": ["place-content: center;"],
    "self-start": ["align-self: flex-start;"],
    "self-center": ["align-self: center;"],
    "self-end": ["align-self: flex-end;"],
    "self-stretch": ["align-self: stretch;"],
    "justify-items-start": ["justify-items: start;"],
    "justify-items-center": ["justify-items: center;"],
    "justify-items-end": ["justify-items: end;"],
    "order-first": ["order: -9999;"],
    "order-last": ["order: 9999;"],
    "order-none": ["order: 0;"],
    static: ["position: static;"],
    relative: ["position: relative;"],
    absolute: ["position: absolute;"],
    fixed: ["position: fixed;"],
    sticky: ["position: sticky;"],
    "inset-0": ["inset: 0;"],
    "inset-x-0": ["left: 0;", "right: 0;"],
    "inset-y-0": ["top: 0;", "bottom: 0;"],
    "inset-inline-0": ["inset-inline: 0;"],
    "inset-block-0": ["inset-block: 0;"],
    "border-0": ["border-width: 0px;"],
    "border-2": ["border-width: 2px;", "border-style: solid;"],
    "border-t": ["border-top-width: 1px;", "border-top-style: solid;"],
    "border-b": ["border-bottom-width: 1px;", "border-bottom-style: solid;"],
    "border-l": ["border-left-width: 1px;", "border-left-style: solid;"],
    "border-r": ["border-right-width: 1px;", "border-right-style: solid;"],
    "border-s": ["border-inline-start-width: 1px;", "border-inline-start-style: solid;"],
    "border-e": ["border-inline-end-width: 1px;", "border-inline-end-style: solid;"],
    "ring-1": ["box-shadow: 0 0 0 1px var(--kiku-ring-color, currentColor);"],
    "ring-offset-2": ["outline-offset: 2px;"],
    "backdrop-blur-sm": ["backdrop-filter: blur(4px);"],
    "backdrop-blur-md": ["backdrop-filter: blur(12px);"],
    "backdrop-blur-lg": ["backdrop-filter: blur(16px);"],
    "blur-sm": ["filter: blur(4px);"],
    "blur-md": ["filter: blur(12px);"],
    "scale-95": ["transform: scale(0.95);"],
    "scale-100": ["transform: scale(1);"],
    "translate-y-0": ["transform: translateY(0px);"],
    "translate-y-1": ["transform: translateY(4px);"],
    "-translate-y-1": ["transform: translateY(-4px);"],
    "rotate-45": ["transform: rotate(45deg);"],
    "rotate-90": ["transform: rotate(90deg);"],
    "rotate-180": ["transform: rotate(180deg);"],
    "not-sr-only": [
      "position: static;",
      "width: auto;",
      "height: auto;",
      "padding: 0;",
      "margin: 0;",
      "overflow: visible;",
      "clip: auto;",
      "white-space: normal;",
    ],
    "overflow-hidden": ["overflow: hidden;"],
    "overflow-x-hidden": ["overflow-x: hidden;"],
    "overflow-y-hidden": ["overflow-y: hidden;"],
    "overflow-clip": ["overflow: clip;"],
    "overflow-auto": ["overflow: auto;"],
    "overflow-x-auto": ["overflow-x: auto;"],
    "overflow-y-auto": ["overflow-y: auto;"],
    "overscroll-contain": ["overscroll-behavior: contain;"],
    "touch-manipulation": ["touch-action: manipulation;"],
    "cursor-pointer": ["cursor: pointer;"],
    "outline-none": ["outline: 2px solid transparent;", "outline-offset: 2px;"],
    "outline-2": ["outline-style: solid;", "outline-width: 2px;", "outline-offset: 2px;"],
    "ring-2": ["box-shadow: 0 0 0 2px var(--kiku-ring-color, currentColor);"],
    "bg-gradient-to-r": [
      "background-image: linear-gradient(to right, var(--kiku-grad-stops, var(--kiku-grad-from, transparent), var(--kiku-grad-to, transparent)));",
    ],
    "bg-gradient-to-b": [
      "background-image: linear-gradient(to bottom, var(--kiku-grad-stops, var(--kiku-grad-from, transparent), var(--kiku-grad-to, transparent)));",
    ],
    "bg-gradient-to-br": [
      "background-image: linear-gradient(to bottom right, var(--kiku-grad-stops, var(--kiku-grad-from, transparent), var(--kiku-grad-to, transparent)));",
    ],
    "bg-gradient-to-t": [
      "background-image: linear-gradient(to top, var(--kiku-grad-stops, var(--kiku-grad-from, transparent), var(--kiku-grad-to, transparent)));",
    ],
    "animate-spin": ["animation: kiku-spin 1s linear infinite;"],
    "animate-pulse": ["animation: kiku-pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite;"],
    "animate-none": ["animation: none;"],
    "columns-2": ["columns: 2;"],
    "columns-3": ["columns: 3;"],
    "break-inside-avoid": ["break-inside: avoid;"],
    "shadow-sm": ["box-shadow: 0 1px 2px 0 rgba(0, 0, 0, 0.05);"],
    "shadow-md": [
      "box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -2px rgba(0, 0, 0, 0.1);",
    ],
    "shadow-lg": [
      "box-shadow: 0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -4px rgba(0, 0, 0, 0.1);",
    ],
    "sr-only": [
      "position: absolute;",
      "width: 1px;",
      "height: 1px;",
      "padding: 0;",
      "margin: -1px;",
      "overflow: hidden;",
      "clip: rect(0, 0, 0, 0);",
      "white-space: nowrap;",
      "border-width: 0;",
    ],
    "pointer-events-none": ["pointer-events: none;"],
    "pointer-events-auto": ["pointer-events: auto;"],
    "select-none": ["user-select: none;"],
    "whitespace-nowrap": ["white-space: nowrap;"],
    "break-words": ["overflow-wrap: break-word;"],
    "text-left": ["text-align: left;"],
    "text-center": ["text-align: center;"],
    "text-right": ["text-align: right;"],
    "text-start": ["text-align: start;"],
    "text-end": ["text-align: end;"],
    "text-balance": ["text-wrap: balance;"],
    "text-pretty": ["text-wrap: pretty;"],
    "auto-cols-fr": ["grid-auto-columns: minmax(0, 1fr);"],
    "auto-rows-fr": ["grid-auto-rows: minmax(0, 1fr);"],
    "grid-flow-row": ["grid-auto-flow: row;"],
    "grid-flow-col": ["grid-auto-flow: column;"],
    "grid-flow-dense": ["grid-auto-flow: dense;"],
    "flex-nowrap": ["flex-wrap: nowrap;"],
    shrink: ["flex-shrink: 1;"],
    "grow-0": ["flex-grow: 0;"],
    "basis-0": ["flex-basis: 0px;"],
    "basis-full": ["flex-basis: 100%;"],
    "basis-1/2": ["flex-basis: 50%;"],
    "inset-x-auto": ["left: auto;", "right: auto;"],
    "inset-y-auto": ["top: auto;", "bottom: auto;"],
    "top-1/2": ["top: 50%;"],
    "left-1/2": ["left: 50%;"],
    "right-1/2": ["right: 50%;"],
    "bottom-1/2": ["bottom: 50%;"],
    "translate-x-0": ["transform: translateX(0px);"],
    "translate-x-1/2": ["transform: translateX(50%);"],
    "-translate-x-1/2": ["transform: translateX(-50%);"],
    "translate-y-1/2": ["transform: translateY(50%);"],
    "-translate-y-1/2": ["transform: translateY(-50%);"],
    "border-dashed": ["border-style: dashed;"],
    "border-dotted": ["border-style: dotted;"],
    "border-transparent": ["border-color: transparent;"],
    "shadow-none": ["box-shadow: 0 0 #0000;"],
    "shadow-xl": [
      "box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1);",
    ],
    "whitespace-normal": ["white-space: normal;"],
    "whitespace-pre-wrap": ["white-space: pre-wrap;"],
    "break-all": ["word-break: break-all;"],
    "hyphens-auto": ["hyphens: auto;"],
    "line-through": ["text-decoration-line: line-through;"],
    "cursor-not-allowed": ["cursor: not-allowed;"],
    "cursor-default": ["cursor: default;"],
    "resize-none": ["resize: none;"],
    "resize-y": ["resize: vertical;"],
    "appearance-none": ["appearance: none;"],
    "accent-current": ["accent-color: currentColor;"],
    "snap-x": ["scroll-snap-type: x var(--kiku-snap-strictness, mandatory);"],
    "snap-y": ["scroll-snap-type: y var(--kiku-snap-strictness, mandatory);"],
    "snap-both": ["scroll-snap-type: both var(--kiku-snap-strictness, mandatory);"],
    "snap-mandatory": ["--kiku-snap-strictness: mandatory;"],
    "snap-proximity": ["--kiku-snap-strictness: proximity;"],
    "snap-start": ["scroll-snap-align: start;"],
    "snap-center": ["scroll-snap-align: center;"],
    "snap-end": ["scroll-snap-align: end;"],
    "snap-always": ["scroll-snap-stop: always;"],
    "scroll-smooth": ["scroll-behavior: smooth;"],
    "place-self-center": ["place-self: center;"],
    "content-start": ["align-content: flex-start;"],
    "content-center": ["align-content: center;"],
    "content-between": ["align-content: space-between;"],
    isolate: ["isolation: isolate;"],
    underline: ["text-decoration-line: underline;"],
    "no-underline": ["text-decoration-line: none;"],
    "bg-transparent": ["background-color: transparent;"],
    "text-inherit": ["color: inherit;"],
    "text-current": ["color: currentColor;"],
    "fill-current": ["fill: currentColor;"],
    "stroke-current": ["stroke: currentColor;"],
    "stroke-1": ["stroke-width: 1;"],
    "stroke-2": ["stroke-width: 2;"],
    "content-empty": ['content: "";'],
    "font-serif": ["font-family: ui-serif, Georgia, Cambria, Times New Roman, serif;"],
    "tracking-wider": ["letter-spacing: 0.05em;"],
    "tracking-widest": ["letter-spacing: 0.1em;"],
    "leading-snug": ["line-height: 1.375;"],
    "leading-loose": ["line-height: 2;"],
    "text-wrap": ["text-wrap: wrap;"],
    "text-nowrap": ["text-wrap: nowrap;"],
    "underline-offset-2": ["text-underline-offset: 2px;"],
    "underline-offset-4": ["text-underline-offset: 4px;"],
    "list-none": ["list-style-type: none;"],
    "list-disc": ["list-style-type: disc;"],
    "list-decimal": ["list-style-type: decimal;"],
    "list-inside": ["list-style-position: inside;"],
    "scrollbar-none": ["scrollbar-width: none;"],
    "scrollbar-thin": ["scrollbar-width: thin;"],
    "flex-row-reverse": ["flex-direction: row-reverse;"],
    "flex-col-reverse": ["flex-direction: column-reverse;"],
    "items-stretch": ["align-items: stretch;"],
    "items-baseline": ["align-items: baseline;"],
    "justify-around": ["justify-content: space-around;"],
    "justify-evenly": ["justify-content: space-evenly;"],
    "inset-auto": ["inset: auto;"],
  };
  if (staticMap[base]) return staticMap[base]!;

  // Aspect, object-fit, line-clamp, transition
  if (base === "aspect-square") return ["aspect-ratio: 1 / 1;"];
  if (base === "aspect-video") return ["aspect-ratio: 16 / 9;"];
  if (base === "aspect-auto") return ["aspect-ratio: auto;"];
  const aspectArbMatch = base.match(/^aspect-\[(\d+)\/(\d+)\]$/);
  if (aspectArbMatch) {
    return [`aspect-ratio: ${aspectArbMatch[1]} / ${aspectArbMatch[2]};`];
  }
  if (base === "object-cover") return ["object-fit: cover;"];
  if (base === "object-contain") return ["object-fit: contain;"];
  if (base === "object-center") return ["object-position: center;"];

  const lineClampMatch = base.match(/^line-clamp-([1-6])$/);
  if (lineClampMatch) {
    return [
      "overflow: hidden;",
      "display: -webkit-box;",
      "-webkit-box-orient: vertical;",
      `-webkit-line-clamp: ${lineClampMatch[1]};`,
    ];
  }

  if (base === "transition") {
    return [
      "transition-property: color, background-color, border-color, opacity, box-shadow, transform;",
      "transition-timing-function: cubic-bezier(0.4, 0, 0.2, 1);",
      "transition-duration: 150ms;",
    ];
  }
  if (base === "transition-colors") {
    return [
      "transition-property: color, background-color, border-color;",
      "transition-timing-function: cubic-bezier(0.4, 0, 0.2, 1);",
      "transition-duration: 150ms;",
    ];
  }
  if (base === "transition-opacity") {
    return [
      "transition-property: opacity;",
      "transition-timing-function: cubic-bezier(0.4, 0, 0.2, 1);",
      "transition-duration: 150ms;",
    ];
  }
  if (base === "transition-transform") {
    return [
      "transition-property: transform;",
      "transition-timing-function: cubic-bezier(0.4, 0, 0.2, 1);",
      "transition-duration: 150ms;",
    ];
  }
  if (base === "transition-all") {
    return [
      "transition-property: all;",
      "transition-timing-function: cubic-bezier(0.4, 0, 0.2, 1);",
      "transition-duration: 150ms;",
    ];
  }
  if (base === "duration-150") return ["transition-duration: 150ms;"];
  if (base === "duration-200") return ["transition-duration: 200ms;"];
  if (base === "duration-300") return ["transition-duration: 300ms;"];
  if (base === "ease-in") return ["transition-timing-function: cubic-bezier(0.4, 0, 1, 1);"];
  if (base === "ease-out") return ["transition-timing-function: cubic-bezier(0, 0, 0.2, 1);"];
  if (base === "ease-in-out") return ["transition-timing-function: cubic-bezier(0.4, 0, 0.2, 1);"];

  // Fluid responsive typography & spacing (clamp())
  if (base === "text-fluid-sm") {
    return ["font-size: clamp(0.875rem, 0.84rem + 0.18vw, 0.95rem);", "line-height: 1.45;"];
  }
  if (base === "text-fluid-base") {
    return ["font-size: clamp(1rem, 0.95rem + 0.25vw, 1.125rem);", "line-height: 1.55;"];
  }
  if (base === "text-fluid-lg") {
    return ["font-size: clamp(1.125rem, 1.02rem + 0.5vw, 1.375rem);", "line-height: 1.4;"];
  }
  if (base === "text-fluid-xl") {
    return ["font-size: clamp(1.25rem, 1.08rem + 0.85vw, 1.75rem);", "line-height: 1.3;"];
  }
  if (base === "text-fluid-2xl") {
    return ["font-size: clamp(1.5rem, 1.2rem + 1.5vw, 2.25rem);", "line-height: 1.2;"];
  }
  if (base === "text-fluid-3xl") {
    return ["font-size: clamp(1.875rem, 1.35rem + 2.2vw, 3rem);", "line-height: 1.15;"];
  }
  if (base === "text-fluid-4xl") {
    return ["font-size: clamp(2.25rem, 1.5rem + 3vw, 3.75rem);", "line-height: 1.1;"];
  }
  if (base === "p-fluid") return ["padding: clamp(1rem, 0.75rem + 1.5vw, 2rem);"];
  if (base === "px-fluid") return ["padding-inline: clamp(1rem, 0.75rem + 1.5vw, 2.5rem);"];
  if (base === "py-fluid") return ["padding-block: clamp(1.25rem, 0.9rem + 2vw, 3rem);"];
  if (base === "gap-fluid") return ["gap: clamp(0.75rem, 0.5rem + 1.2vw, 2rem);"];

  // Modern CSS platform utilities (overscroll, touch-action, isolation, content-visibility, field-sizing, interpolate-size)
  if (base === "overscroll-auto") return ["overscroll-behavior: auto;"];
  if (base === "overscroll-contain") return ["overscroll-behavior: contain;"];
  if (base === "overscroll-none") return ["overscroll-behavior: none;"];
  if (base === "overscroll-x-auto") return ["overscroll-behavior-x: auto;"];
  if (base === "overscroll-x-contain") return ["overscroll-behavior-x: contain;"];
  if (base === "overscroll-x-none") return ["overscroll-behavior-x: none;"];
  if (base === "overscroll-y-auto") return ["overscroll-behavior-y: auto;"];
  if (base === "overscroll-y-contain") return ["overscroll-behavior-y: contain;"];
  if (base === "overscroll-y-none") return ["overscroll-behavior-y: none;"];
  if (base === "touch-auto") return ["touch-action: auto;"];
  if (base === "touch-none") return ["touch-action: none;"];
  if (base === "touch-manipulation") return ["touch-action: manipulation;"];
  if (base === "touch-pan-x") return ["touch-action: pan-x;"];
  if (base === "touch-pan-y") return ["touch-action: pan-y;"];
  if (base === "isolate") return ["isolation: isolate;"];
  if (base === "isolation-auto") return ["isolation: auto;"];
  if (base === "content-auto") {
    return ["content-visibility: auto;", "contain-intrinsic-size: auto 400px;"];
  }
  if (base === "field-sizing-content") return ["field-sizing: content;"];
  if (base === "field-sizing-fixed") return ["field-sizing: fixed;"];
  if (base === "interpolate-size") return ["interpolate-size: allow-keywords;"];

  if (base.startsWith("opacity-")) {
    const n = Number(base.slice("opacity-".length));
    if (Number.isFinite(n)) return [`opacity: ${n / 100};`];
  }

  return [];
}

// Default CSS values from Tailwind CSS v4.3.0 (MIT), packages/tailwindcss/theme.css.
const NATIVE_COLORS = new Map<string, string>([["black", "#000"], ["white", "#fff"], ["transparent", "transparent"], ["current", "currentColor"], ["inherit", "inherit"]]);
const PALETTE_SHADES = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
for (const [family, values] of Object.entries({
  red: "97.1% 0.013 17.38|93.6% 0.032 17.717|88.5% 0.062 18.334|80.8% 0.114 19.571|70.4% 0.191 22.216|63.7% 0.237 25.331|57.7% 0.245 27.325|50.5% 0.213 27.518|44.4% 0.177 26.899|39.6% 0.141 25.723|25.8% 0.092 26.042",
  orange: "98% 0.016 73.684|95.4% 0.038 75.164|90.1% 0.076 70.697|83.7% 0.128 66.29|75% 0.183 55.934|70.5% 0.213 47.604|64.6% 0.222 41.116|55.3% 0.195 38.402|47% 0.157 37.304|40.8% 0.123 38.172|26.6% 0.079 36.259",
  amber: "98.7% 0.022 95.277|96.2% 0.059 95.617|92.4% 0.12 95.746|87.9% 0.169 91.605|82.8% 0.189 84.429|76.9% 0.188 70.08|66.6% 0.179 58.318|55.5% 0.163 48.998|47.3% 0.137 46.201|41.4% 0.112 45.904|27.9% 0.077 45.635",
  yellow: "98.7% 0.026 102.212|97.3% 0.071 103.193|94.5% 0.129 101.54|90.5% 0.182 98.111|85.2% 0.199 91.936|79.5% 0.184 86.047|68.1% 0.162 75.834|55.4% 0.135 66.442|47.6% 0.114 61.907|42.1% 0.095 57.708|28.6% 0.066 53.813",
  lime: "98.6% 0.031 120.757|96.7% 0.067 122.328|93.8% 0.127 124.321|89.7% 0.196 126.665|84.1% 0.238 128.85|76.8% 0.233 130.85|64.8% 0.2 131.684|53.2% 0.157 131.589|45.3% 0.124 130.933|40.5% 0.101 131.063|27.4% 0.072 132.109",
  green: "98.2% 0.018 155.826|96.2% 0.044 156.743|92.5% 0.084 155.995|87.1% 0.15 154.449|79.2% 0.209 151.711|72.3% 0.219 149.579|62.7% 0.194 149.214|52.7% 0.154 150.069|44.8% 0.119 151.328|39.3% 0.095 152.535|26.6% 0.065 152.934",
  emerald: "97.9% 0.021 166.113|95% 0.052 163.051|90.5% 0.093 164.15|84.5% 0.143 164.978|76.5% 0.177 163.223|69.6% 0.17 162.48|59.6% 0.145 163.225|50.8% 0.118 165.612|43.2% 0.095 166.913|37.8% 0.077 168.94|26.2% 0.051 172.552",
  teal: "98.4% 0.014 180.72|95.3% 0.051 180.801|91% 0.096 180.426|85.5% 0.138 181.071|77.7% 0.152 181.912|70.4% 0.14 182.503|60% 0.118 184.704|51.1% 0.096 186.391|43.7% 0.078 188.216|38.6% 0.063 188.416|27.7% 0.046 192.524",
  cyan: "98.4% 0.019 200.873|95.6% 0.045 203.388|91.7% 0.08 205.041|86.5% 0.127 207.078|78.9% 0.154 211.53|71.5% 0.143 215.221|60.9% 0.126 221.723|52% 0.105 223.128|45% 0.085 224.283|39.8% 0.07 227.392|30.2% 0.056 229.695",
  sky: "97.7% 0.013 236.62|95.1% 0.026 236.824|90.1% 0.058 230.902|82.8% 0.111 230.318|74.6% 0.16 232.661|68.5% 0.169 237.323|58.8% 0.158 241.966|50% 0.134 242.749|44.3% 0.11 240.79|39.1% 0.09 240.876|29.3% 0.066 243.157",
  blue: "97% 0.014 254.604|93.2% 0.032 255.585|88.2% 0.059 254.128|80.9% 0.105 251.813|70.7% 0.165 254.624|62.3% 0.214 259.815|54.6% 0.245 262.881|48.8% 0.243 264.376|42.4% 0.199 265.638|37.9% 0.146 265.522|28.2% 0.091 267.935",
  indigo: "96.2% 0.018 272.314|93% 0.034 272.788|87% 0.065 274.039|78.5% 0.115 274.713|67.3% 0.182 276.935|58.5% 0.233 277.117|51.1% 0.262 276.966|45.7% 0.24 277.023|39.8% 0.195 277.366|35.9% 0.144 278.697|25.7% 0.09 281.288",
  violet: "96.9% 0.016 293.756|94.3% 0.029 294.588|89.4% 0.057 293.283|81.1% 0.111 293.571|70.2% 0.183 293.541|60.6% 0.25 292.717|54.1% 0.281 293.009|49.1% 0.27 292.581|43.2% 0.232 292.759|38% 0.189 293.745|28.3% 0.141 291.089",
  purple: "97.7% 0.014 308.299|94.6% 0.033 307.174|90.2% 0.063 306.703|82.7% 0.119 306.383|71.4% 0.203 305.504|62.7% 0.265 303.9|55.8% 0.288 302.321|49.6% 0.265 301.924|43.8% 0.218 303.724|38.1% 0.176 304.987|29.1% 0.149 302.717",
  fuchsia: "97.7% 0.017 320.058|95.2% 0.037 318.852|90.3% 0.076 319.62|83.3% 0.145 321.434|74% 0.238 322.16|66.7% 0.295 322.15|59.1% 0.293 322.896|51.8% 0.253 323.949|45.2% 0.211 324.591|40.1% 0.17 325.612|29.3% 0.136 325.661",
  pink: "97.1% 0.014 343.198|94.8% 0.028 342.258|89.9% 0.061 343.231|82.3% 0.12 346.018|71.8% 0.202 349.761|65.6% 0.241 354.308|59.2% 0.249 0.584|52.5% 0.223 3.958|45.9% 0.187 3.815|40.8% 0.153 2.432|28.4% 0.109 3.907",
  rose: "96.9% 0.015 12.422|94.1% 0.03 12.58|89.2% 0.058 10.001|81% 0.117 11.638|71.2% 0.194 13.428|64.5% 0.246 16.439|58.6% 0.253 17.585|51.4% 0.222 16.935|45.5% 0.188 13.697|41% 0.159 10.272|27.1% 0.105 12.094",
  slate: "98.4% 0.003 247.858|96.8% 0.007 247.896|92.9% 0.013 255.508|86.9% 0.022 252.894|70.4% 0.04 256.788|55.4% 0.046 257.417|44.6% 0.043 257.281|37.2% 0.044 257.287|27.9% 0.041 260.031|20.8% 0.042 265.755|12.9% 0.042 264.695",
  gray: "98.5% 0.002 247.839|96.7% 0.003 264.542|92.8% 0.006 264.531|87.2% 0.01 258.338|70.7% 0.022 261.325|55.1% 0.027 264.364|44.6% 0.03 256.802|37.3% 0.034 259.733|27.8% 0.033 256.848|21% 0.034 264.665|13% 0.028 261.692",
  zinc: "98.5% 0 0|96.7% 0.001 286.375|92% 0.004 286.32|87.1% 0.006 286.286|70.5% 0.015 286.067|55.2% 0.016 285.938|44.2% 0.017 285.786|37% 0.013 285.805|27.4% 0.006 286.033|21% 0.006 285.885|14.1% 0.005 285.823",
  neutral: "98.5% 0 0|97% 0 0|92.2% 0 0|87% 0 0|70.8% 0 0|55.6% 0 0|43.9% 0 0|37.1% 0 0|26.9% 0 0|20.5% 0 0|14.5% 0 0",
  stone: "98.5% 0.001 106.423|97% 0.001 106.424|92.3% 0.003 48.717|86.9% 0.005 56.366|70.9% 0.01 56.259|55.3% 0.013 58.071|44.4% 0.011 73.639|37.4% 0.01 67.558|26.8% 0.007 34.298|21.6% 0.006 56.043|14.7% 0.004 49.25",
  mauve: "98.5% 0 0|96% 0.003 325.6|92.2% 0.005 325.62|86.5% 0.012 325.68|71.1% 0.019 323.02|54.2% 0.034 322.5|43.5% 0.029 321.78|36.4% 0.029 323.89|26.3% 0.024 320.12|21.2% 0.019 322.12|14.5% 0.008 326",
  olive: "98.8% 0.003 106.5|96.6% 0.005 106.5|93% 0.007 106.5|88% 0.011 106.6|73.7% 0.021 106.9|58% 0.031 107.3|46.6% 0.025 107.3|39.4% 0.023 107.4|28.6% 0.016 107.4|22.8% 0.013 107.4|15.3% 0.006 107.1",
  mist: "98.7% 0.002 197.1|96.3% 0.002 197.1|92.5% 0.005 214.3|87.2% 0.007 219.6|72.3% 0.014 214.4|56% 0.021 213.5|45% 0.017 213.2|37.8% 0.015 216|27.5% 0.011 216.9|21.8% 0.008 223.9|14.8% 0.004 228.8",
  taupe: "98.6% 0.002 67.8|96% 0.002 17.2|92.2% 0.005 34.3|86.8% 0.007 39.5|71.4% 0.014 41.2|54.7% 0.021 43.1|43.8% 0.017 39.3|36.7% 0.016 35.7|26.8% 0.011 36.5|21.4% 0.009 43.1|14.7% 0.004 49.3",
})) {
  values.split("|").forEach((value, i) => NATIVE_COLORS.set(`${family}-${PALETTE_SHADES[i]}`, `oklch(${value})`));
}

const NATIVE_DEFAULTS = new Map(Object.entries({
  "font-sans": "ui-sans-serif, system-ui, sans-serif, 'Apple Color Emoji', 'Segoe UI Emoji', 'Segoe UI Symbol', 'Noto Color Emoji'",
  "font-serif": "ui-serif, Georgia, Cambria, 'Times New Roman', Times, serif",
  "font-mono": "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace",
  "container-3xs": "16rem",
  "container-2xs": "18rem",
  "container-xs": "20rem",
  "container-sm": "24rem",
  "container-md": "28rem",
  "container-lg": "32rem",
  "container-xl": "36rem",
  "container-2xl": "42rem",
  "container-3xl": "48rem",
  "container-4xl": "56rem",
  "container-5xl": "64rem",
  "container-6xl": "72rem",
  "container-7xl": "80rem",
  "text-xs": "0.75rem",
  "text-xs--line-height": "calc(1 / 0.75)",
  "text-sm": "0.875rem",
  "text-sm--line-height": "calc(1.25 / 0.875)",
  "text-base": "1rem",
  "text-base--line-height": "calc(1.5 / 1)",
  "text-lg": "1.125rem",
  "text-lg--line-height": "calc(1.75 / 1.125)",
  "text-xl": "1.25rem",
  "text-xl--line-height": "calc(1.75 / 1.25)",
  "text-2xl": "1.5rem",
  "text-2xl--line-height": "calc(2 / 1.5)",
  "text-3xl": "1.875rem",
  "text-3xl--line-height": "calc(2.25 / 1.875)",
  "text-4xl": "2.25rem",
  "text-4xl--line-height": "calc(2.5 / 2.25)",
  "text-5xl": "3rem",
  "text-5xl--line-height": "1",
  "text-6xl": "3.75rem",
  "text-6xl--line-height": "1",
  "text-7xl": "4.5rem",
  "text-7xl--line-height": "1",
  "text-8xl": "6rem",
  "text-8xl--line-height": "1",
  "text-9xl": "8rem",
  "text-9xl--line-height": "1",
  "font-weight-thin": "100",
  "font-weight-extralight": "200",
  "font-weight-light": "300",
  "font-weight-normal": "400",
  "font-weight-medium": "500",
  "font-weight-semibold": "600",
  "font-weight-bold": "700",
  "font-weight-extrabold": "800",
  "font-weight-black": "900",
  "tracking-tighter": "-0.05em",
  "tracking-tight": "-0.025em",
  "tracking-normal": "0em",
  "tracking-wide": "0.025em",
  "tracking-wider": "0.05em",
  "tracking-widest": "0.1em",
  "leading-tight": "1.25",
  "leading-snug": "1.375",
  "leading-normal": "1.5",
  "leading-relaxed": "1.625",
  "leading-loose": "2",
  "radius-xs": "0.125rem",
  "radius-sm": "0.25rem",
  "radius-md": "0.375rem",
  "radius-lg": "0.5rem",
  "radius-xl": "0.75rem",
  "radius-2xl": "1rem",
  "radius-3xl": "1.5rem",
  "radius-4xl": "2rem",
  "shadow-2xs": "0 1px rgb(0 0 0 / 0.05)",
  "shadow-xs": "0 1px 2px 0 rgb(0 0 0 / 0.05)",
  "shadow-sm": "0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1)",
  "shadow-md": "0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)",
  "shadow-lg": "0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)",
  "shadow-xl": "0 20px 25px -5px rgb(0 0 0 / 0.1), 0 8px 10px -6px rgb(0 0 0 / 0.1)",
  "shadow-2xl": "0 25px 50px -12px rgb(0 0 0 / 0.25)",
  "drop-shadow-xs": "0 1px 1px rgb(0 0 0 / 0.05)",
  "drop-shadow-sm": "0 1px 2px rgb(0 0 0 / 0.15)",
  "drop-shadow-md": "0 3px 3px rgb(0 0 0 / 0.12)",
  "drop-shadow-lg": "0 4px 4px rgb(0 0 0 / 0.15)",
  "drop-shadow-xl": "0 9px 7px rgb(0 0 0 / 0.1)",
  "drop-shadow-2xl": "0 25px 25px rgb(0 0 0 / 0.15)",
  "text-shadow-2xs": "0px 1px 0px rgb(0 0 0 / 0.15)",
  "text-shadow-xs": "0px 1px 1px rgb(0 0 0 / 0.2)",
  "text-shadow-sm": "0px 1px 0px rgb(0 0 0 / 0.075), 0px 1px 1px rgb(0 0 0 / 0.075), 0px 2px 2px rgb(0 0 0 / 0.075)",
  "text-shadow-md": "0px 1px 1px rgb(0 0 0 / 0.1), 0px 1px 2px rgb(0 0 0 / 0.1), 0px 2px 4px rgb(0 0 0 / 0.1)",
  "text-shadow-lg": "0px 1px 2px rgb(0 0 0 / 0.1), 0px 3px 2px rgb(0 0 0 / 0.1), 0px 4px 8px rgb(0 0 0 / 0.1)",
  "ease-in": "cubic-bezier(0.4, 0, 1, 1)",
  "ease-out": "cubic-bezier(0, 0, 0.2, 1)",
  "ease-in-out": "cubic-bezier(0.4, 0, 0.2, 1)",
  "blur-xs": "4px",
  "blur-sm": "8px",
  "blur-md": "12px",
  "blur-lg": "16px",
  "blur-xl": "24px",
  "blur-2xl": "40px",
  "blur-3xl": "64px",
  "aspect-video": "16 / 9",
  "shadow-inner": "inset 0 2px 4px 0 rgb(0 0 0 / 0.05)",
}));

function matchUnescapedUrlOpen(value: string, start: number): number {
  let i = start;
  let ident = "";
  while (i < value.length && ident.length < 3) {
    if (value[i] === "\\") {
      const hex = /^\\([0-9a-f]{1,6})\s?/i.exec(value.slice(i));
      if (hex) {
        const cp = parseInt(hex[1]!, 16);
        ident += (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) ? "\uFFFD" : String.fromCodePoint(cp);
        i += hex[0].length;
      } else if (i + 1 < value.length) {
        ident += value[i + 1]!;
        i += 2;
      } else return -1;
    } else {
      ident += value[i]!;
      i++;
    }
  }
  return ident.toLowerCase() === "url" && value[i] === "(" ? i + 1 : -1;
}

function balancedCss(value: string): boolean {
  const delimiters: string[] = [];
  let quote = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (!quote) {
      const urlBody = matchUnescapedUrlOpen(value, i);
      if (urlBody !== -1) {
        let j = urlBody;
        while (j < value.length && /\s/.test(value[j]!)) j++;
        if (j < value.length && value[j] !== '"' && value[j] !== "'") {
          let closed = false;
          for (; j < value.length; j++) {
            const u = value[j]!;
            if (u === "\\") { if (++j === value.length) return false; continue; }
            if (u === ")") { closed = true; break; }
            if (/["'(){};\s]/.test(u)) return false;
          }
          if (!closed) return false;
          i = j;
          continue;
        }
        delimiters.push(")");
        i = urlBody - 1;
        continue;
      }
    }
    if (ch === "\\") {
      if (++i === value.length) return false;
    } else if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") delimiters.push(ch === "(" ? ")" : "]");
    else if ((ch === ")" || ch === "]") && delimiters.pop() !== ch) return false;
    else if ("{};".includes(ch) || (ch === "/" && value[i + 1] === "*")) return false;
  }
  return Boolean(value.trim()) && !quote && delimiters.length === 0;
}

function spaceMathOperators(value: string): string {
  let out = "";
  let i = 0;
  const stack: ("math" | "group" | "other")[] = [];
  const inMath = (): boolean => {
    for (let k = stack.length - 1; k >= 0; k--) {
      if (stack[k] !== "group") return stack[k] === "math";
    }
    return false;
  };
  while (i < value.length) {
    const rest = value.slice(i);
    const prevOut = out.length > 0 ? out[out.length - 1]! : "";
    const fnMatch = /^(calc|min|max|clamp)\(/i.exec(rest);
    if (fnMatch && (!prevOut || !/[a-zA-Z0-9_-]/.test(prevOut))) {
      out += fnMatch[0];
      i += fnMatch[0].length;
      stack.push("math");
      continue;
    }
    const ch = value[i]!;
    if (ch === "(") {
      const isNamedFn = /[a-zA-Z_][\w-]*$/.test(out);
      out += ch;
      i++;
      stack.push(isNamedFn ? "other" : "group");
      continue;
    }
    if (ch === ")") {
      out += ch;
      i++;
      stack.pop();
      continue;
    }
    if (inMath() && (ch === "+" || ch === "-")) {
      const prev = out;
      const next = value[i + 1] ?? "";
      const isDimension = /(?:^|[^a-zA-Z0-9_-])(?:\d+\.?\d*|\.\d+)[a-zA-Z]+$/.test(prev);
      const isSci = /(?:^|[^a-zA-Z0-9_-])(?:\d+\.?\d*|\.\d+)[eE]$/.test(prev) && /\d/.test(next);
      const isIdent = !isDimension && (/(?:^|[^a-zA-Z0-9_-])--[\w-]*$/.test(prev) || (/[a-zA-Z_]-?$/.test(prev) && /[a-zA-Z]/.test(next)));
      const afterValue = /[0-9%a-zA-Z)]$/.test(prev.trimEnd());
      const beforeOperand = /[0-9.(+-]|^(?:var|calc|min|max|clamp|env)\(/i.test(rest.slice(1).trimStart());
      const alreadySpacedBefore = /\s$/.test(prev);
      if (!isIdent && !isSci && afterValue && beforeOperand && !alreadySpacedBefore) {
        out += ` ${ch} `;
        i++;
        while (i < value.length && value[i] === " ") i++;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
}

function decodeArbitrary(value: string): string {
  const decoded = value.replace(/url\((?:\\.|[^)])*\)|(?:var\(\s*)?--[\w-]+|\\_|_/g, token =>
    token === "_" ? " " : token === "\\_" ? "_" : token);
  return /(?:calc|min|max|clamp)\(/i.test(decoded) ? spaceMathOperators(decoded) : decoded;
}

export function parseNativeTheme(path: string): NonNullable<CompiledContract["theme"]> {
  const css = readCssWithLocalImports(path).replace(/\/\*[\s\S]*?\*\//g, "");
  const tokens = new Map<string, { value: string; inline?: boolean }>();
  for (const [, flags = "", block = ""] of css.matchAll(/@theme\b([^{}]*)\{([^{}]*)\}/g)) {
    for (const [, key = "", raw = ""] of block.matchAll(/(?:^|;)\s*--([\w-]+\*?)\s*:\s*([^;]+)(?=;|$)/g)) {
      const value = raw.trim();
      // Keep concrete definitions when an inline reference only aliases itself.
      if (balancedCss(value) && value !== `var(--${key})`) {
        tokens.set(key, { value, inline: /\binline\b/.test(flags) });
      }
    }
  }
  const variants = new Map<string, string>();
  for (const [, name, selector] of css.matchAll(/@custom-variant\s+([\w-]+)\s+\(([^{};]+)\)\s*;/g)) {
    if (selector?.includes("&") && balancedCss(selector)) variants.set(name!, selector);
  }
  const safelist = [...css.matchAll(/@source\s+inline\(\s*(["'])(.*?)\1\s*\)\s*;/g)]
    .flatMap(match => match[2]!.trim().split(/\s+/)).filter(cls => cls && !/[{}]/.test(cls));
  return { tokens, variants, safelist };
}

function explicitThemeValue(contract: CompiledContract, key: string): string | null | undefined {
  const token = contract.theme?.tokens.get(key);
  if (token) return token.value === "initial" ? null : token.inline ? token.value : `var(--${key})`;
  if (contract.theme?.tokens.get("*")?.value === "initial") return null;
  for (let i = key.indexOf("-"); i !== -1; i = key.indexOf("-", i + 1)) {
    if (contract.theme?.tokens.get(key.slice(0, i + 1) + "*")?.value === "initial") return null;
  }
  return undefined;
}

function nativeThemeValue(contract: CompiledContract, key: string): string | undefined {
  const explicit = explicitThemeValue(contract, key);
  if (explicit !== undefined) return explicit ?? undefined;
  return NATIVE_DEFAULTS.get(key);
}

type Arbitrary = { value: string; hint?: string };

function arbitraryValue(raw: string): Arbitrary | undefined {
  const shorthand = raw.match(/^\((?:([a-z-]+):)?(--[\w-]+)\)$/);
  if (shorthand) return { value: `var(${shorthand[2]})`, hint: shorthand[1] };
  if (!raw.startsWith("[") || !raw.endsWith("]")) return;
  let value = decodeArbitrary(raw.slice(1, -1));
  const hint = value.match(/^([a-z-]+):/)?.[1];
  if (hint) value = value.slice(hint.length + 1);
  if (balancedCss(value)) return { value, hint };
}

const POSITIVE_NUMBER = /^(?:\d+\.?\d*|\.\d+)$/;
const INTEGER = /^\d+$/;
const LENGTH = /^(?:[+-]?(?:\d*\.)?\d+(?:%|[a-z]+)$|(?:calc|min|max|clamp)\()/i;

function splitModifier(value: string): [string, string?] {
  const [base, ...rest] = splitCssSegments(value, "/");
  return [base!, rest.length ? rest.join("/") : undefined];
}

function nativeColor(raw: string, contract: CompiledContract): string | undefined {
  const [key, modifier] = splitModifier(raw);
  const arbitrary = arbitraryValue(key);
  const token = contract.theme?.tokens.get(`color-${key}`);
  const palette = contract.theme?.tokens.get("color-*")?.value === "initial" || contract.theme?.tokens.get("*")?.value === "initial"
    ? undefined : NATIVE_COLORS.get(key);
  const normalized = key === "background" || key === "bg" ? ["surface", "canvas"] :
    key === "foreground" || key === "text" ? ["ink", "primary"] :
    key === "border" ? ["border", "default"] :
    Object.hasOwn(contract.visual.surfaces, key) ? ["surface", key] :
    Object.hasOwn(contract.visual.inks, key) ? ["ink", key] :
    Object.hasOwn(contract.visual.borders, key) ? ["border", key] : undefined;
  let color: string | undefined;
  if (arbitrary) {
    if (arbitrary.hint && arbitrary.hint !== "color") return;
    if (!arbitrary.hint && (LENGTH.test(arbitrary.value) || /^-?[\d.]+$/.test(arbitrary.value))) return;
    color = arbitrary.value;
  } else if (token) {
    if (token.value !== "initial") color = nativeThemeValue(contract, `color-${key}`);
  } else {
    if (normalized) {
      const [bucket, name] = normalized;
      const values = bucket === "surface" ? contract.visual.surfaces : bucket === "ink" ? contract.visual.inks : contract.visual.borders;
      if (Object.hasOwn(values, name!)) color = `var(--kiku-${bucket}-${name})`;
    }
    color ??= palette;
  }
  if (!color || modifier === undefined) return color;
  const alpha = POSITIVE_NUMBER.test(modifier) && Number(modifier) <= 100 ? `${modifier}%` : arbitraryValue(modifier)?.value;
  if (!alpha) return;
  const percent = POSITIVE_NUMBER.test(alpha) ? `${Number(alpha) * 100}%` : alpha;
  return `color-mix(in oklab, ${color} ${percent}, transparent)`;
}

const DIRECTIONS: Readonly<Record<string, string>> = {
  "": "", t: "-top", r: "-right", b: "-bottom", l: "-left", x: "-inline", y: "-block",
  s: "-inline-start", e: "-inline-end",
};
const CORNERS: Readonly<Record<string, string[]>> = {
  "": [""], t: ["top-left", "top-right"], r: ["top-right", "bottom-right"],
  b: ["bottom-left", "bottom-right"], l: ["top-left", "bottom-left"],
  tl: ["top-left"], tr: ["top-right"], bl: ["bottom-left"], br: ["bottom-right"],
  s: ["start-start", "end-start"], e: ["start-end", "end-end"],
  ss: ["start-start"], se: ["start-end"], es: ["end-start"], ee: ["end-end"],
};

const COLOR_PROPERTIES = new Map(Object.entries({
  bg: "background-color", text: "color", fill: "fill", stroke: "stroke", accent: "accent-color",
  outline: "outline-color", ring: "--kiku-ring-color", "ring-offset": "--kiku-ring-offset-color",
  shadow: "--kiku-shadow-color", "drop-shadow": "--kiku-drop-shadow-color", divide: "--kiku-divide-color",
  from: "--kiku-grad-from", via: "--kiku-grad-via", to: "--kiku-grad-to", decoration: "text-decoration-color",
  caret: "caret-color",
  ...Object.fromEntries(Object.entries(DIRECTIONS).map(([side, prop]) => [
    side ? `border-${side}` : "border", `border${prop}-color`,
  ])),
}));

const RING_OFFSET = "var(--kiku-ring-inset,) 0 0 0 var(--kiku-ring-offset-width, 0px) var(--kiku-ring-offset-color, #fff)";
const RING_SHADOW = "var(--kiku-ring-inset,) 0 0 0 calc(var(--kiku-ring-width, 0px) + var(--kiku-ring-offset-width, 0px)) var(--kiku-ring-color, currentColor)";
const BOX_SHADOW = `${RING_OFFSET}, ${RING_SHADOW}, var(--kiku-shadow, 0 0 #0000)`;
const FILTER_CHAIN = "var(--kiku-blur,) var(--kiku-brightness,) var(--kiku-drop-shadow,)";

function properties(names: string | string[], value: string): string[] {
  return (typeof names === "string" ? [names] : names).map(name => `${name}: ${value};`);
}

function negativeValue(value: string): string {
  if (/^0(?:[a-z%]*)$/.test(value)) return value;
  if (/^[\d.]+(?:[a-z%]*)$/.test(value)) return "-" + value;
  return `calc(${value} * -1)`;
}

function fraction(key: string): string | undefined {
  const [, numerator, denominator] = key.match(/^(\d+)\/(\d+)$/) ?? [];
  if (!numerator || !Number(denominator)) return;
  const percent = Number(numerator) / Number(denominator) * 100;
  return Number.isInteger(percent) ? `${percent}%` : `calc(${Number(numerator)} / ${Number(denominator)} * 100%)`;
}

function spacingValue(key: string, contract: CompiledContract): string | undefined {
  const token = nativeThemeValue(contract, `spacing-${key}`);
  if (token) return token;
  if (key === "px") return "1px";
  const base = nativeThemeValue(contract, "spacing");
  if (base && POSITIVE_NUMBER.test(key)) return `calc(${base} * ${key})`;
  if (POSITIVE_NUMBER.test(key) || Object.hasOwn(contract.visual.space, key)) return resolveSpaceDecl(contract, key) ?? undefined;
}

type Dimension = { props: string | string[]; negative?: boolean; size?: boolean; inset?: boolean; auto?: boolean };
const DIMENSIONS = new Map<string, Dimension>(Object.entries({
  p: { props: "padding" }, m: { props: "margin", negative: true, auto: true },
  ...Object.fromEntries(["p", "m"].flatMap(prefix => Object.entries(DIRECTIONS).filter(([side]) => side).map(([side, prop]) => [
    prefix + side, { props: (prefix === "p" ? "padding" : "margin") + prop, negative: prefix === "m", auto: prefix === "m" },
  ]))),
  gap: { props: "gap" }, "gap-x": { props: "column-gap" }, "gap-y": { props: "row-gap" },
  ...Object.fromEntries(Object.entries({
    w: "width", "min-w": "min-width", "max-w": "max-width",
    h: "height", "min-h": "min-height", "max-h": "max-height", basis: "flex-basis", size: ["width", "height"],
  }).map(([key, props]) => [key, { props, size: true, auto: true }])),
  ...Object.fromEntries(Object.entries({
    inset: "inset", "inset-x": "inset-inline", "inset-y": "inset-block", "inset-inline": "inset-inline", "inset-block": "inset-block",
    top: "top", right: "right", bottom: "bottom", left: "left", start: "inset-inline-start", end: "inset-inline-end",
  }).map(([key, props]) => [key, { props, inset: true, negative: true, auto: true }])),
  ...Object.fromEntries(["scroll-p", "scroll-m"].flatMap(prefix => Object.entries(DIRECTIONS).map(([side, prop]) => [
    prefix + side, { props: (prefix === "scroll-p" ? "scroll-padding" : "scroll-margin") + prop, negative: prefix === "scroll-m" },
  ]))),
}));
const SIZE_KEYWORDS = new Map(Object.entries({
  full: "100%", fit: "fit-content", min: "min-content", max: "max-content", prose: "65ch", none: "none",
}));
const NATIVE_ENUMS = new Map(Object.entries({
  overflow: ["overflow", "auto hidden clip visible scroll"],
  "overflow-x": ["overflow-x", "auto hidden clip visible scroll"],
  "overflow-y": ["overflow-y", "auto hidden clip visible scroll"],
  whitespace: ["white-space", "normal nowrap pre pre-line pre-wrap break-spaces"],
  cursor: ["cursor", "auto default pointer wait text move help not-allowed none context-menu progress cell crosshair vertical-text alias copy no-drop grab grabbing all-scroll col-resize row-resize n-resize e-resize s-resize w-resize ne-resize nw-resize se-resize sw-resize ew-resize ns-resize nesw-resize nwse-resize zoom-in zoom-out"],
  select: ["user-select", "none text all auto"],
  "pointer-events": ["pointer-events", "none auto"],
  "place-content": ["place-content", "center start end between around evenly baseline stretch normal"],
  "place-items": ["place-items", "start end center baseline stretch"],
  "place-self": ["place-self", "auto start end center stretch"],
  items: ["align-items", "start end center baseline stretch normal"],
  content: ["align-content", "normal start end center between around evenly baseline stretch"],
  self: ["align-self", "auto start end center stretch baseline"],
  justify: ["justify-content", "normal start end center between around evenly stretch"],
  "justify-items": ["justify-items", "start end center stretch normal"],
  "justify-self": ["justify-self", "auto start end center stretch"],
  wrap: ["overflow-wrap", "normal break-word anywhere"],
  scroll: ["scroll-behavior", "auto smooth"],
  hyphens: ["hyphens", "none manual auto"],
  "break-inside": ["break-inside", "auto avoid avoid-page avoid-column"],
  "break-before": ["break-before", "auto avoid all avoid-page page left right column"],
  "break-after": ["break-after", "auto avoid all avoid-page page left right column"],
  "bg-repeat": ["background-repeat", "round space"],
  "mix-blend": ["mix-blend-mode", "normal multiply screen overlay darken lighten color-dodge color-burn hard-light soft-light difference exclusion hue saturation color luminosity plus-darker plus-lighter"],
  "bg-blend": ["background-blend-mode", "normal multiply screen overlay darken lighten color-dodge color-burn hard-light soft-light difference exclusion hue saturation color luminosity"],
}));
const NATIVE_STATIC = new Map(Object.entries({
  "resize": "resize: both;", "resize-x": "resize: horizontal;", "resize-y": "resize: vertical;",
  "resize-none": "resize: none;", "snap-none": "scroll-snap-type: none;",
  "snap-align-none": "scroll-snap-align: none;", "snap-normal": "scroll-snap-stop: normal;",
  "object-fill": "object-fit: fill;", "object-none": "object-fit: none;", "object-scale-down": "object-fit: scale-down;",
  "break-normal": "overflow-wrap: normal; word-break: normal;", "break-keep": "word-break: keep-all;",
  "break-all": "word-break: break-all;", "text-ellipsis": "text-overflow: ellipsis;",
  "text-clip": "text-overflow: clip;", "no-wrap": "text-wrap: nowrap;",
  lowercase: "text-transform: lowercase;", "normal-case": "text-transform: none;",
  "not-italic": "font-style: normal;", "no-underline": "text-decoration-line: none;",
  visible: "visibility: visible;", invisible: "visibility: hidden;", collapse: "visibility: collapse;",
  "table": "display: table;", "table-row": "display: table-row;", "table-cell": "display: table-cell;",
  "table-row-group": "display: table-row-group;", "table-header-group": "display: table-header-group;", "table-footer-group": "display: table-footer-group;",
  "caption-top": "caption-side: top;", "caption-bottom": "caption-side: bottom;",
  "backface-hidden": "backface-visibility: hidden;", "backface-visible": "backface-visibility: visible;",
  "transform-3d": "transform-style: preserve-3d;", "transform-flat": "transform-style: flat;",
  "contents": "display: contents;", "flow-root": "display: flow-root;", "inline-table": "display: inline-table;",
  "table-auto": "table-layout: auto;", "table-fixed": "table-layout: fixed;",
  "flex-auto": "flex: auto;", "flex-none": "flex: none;", "flex-initial": "flex: 0 auto;",
  "flex-wrap-reverse": "flex-wrap: wrap-reverse;", "list-outside": "list-style-position: outside;",
  "bg-clip-border": "background-clip: border-box;", "bg-clip-padding": "background-clip: padding-box;",
  "bg-clip-content": "background-clip: content-box;", "bg-clip-text": "background-clip: text;",
  "bg-cover": "background-size: cover;", "bg-contain": "background-size: contain;",
  "bg-repeat": "background-repeat: repeat;", "bg-repeat-x": "background-repeat: repeat-x;",
  "bg-repeat-y": "background-repeat: repeat-y;", "bg-no-repeat": "background-repeat: no-repeat;",
  "bg-none": "background-image: none;", "bg-fixed": "background-attachment: fixed;",
  "bg-scroll": "background-attachment: scroll;", "bg-local": "background-attachment: local;",
  "animate-bounce": "animation: kiku-bounce 1s infinite;", "animate-ping": "animation: kiku-ping 1s cubic-bezier(0, 0, 0.2, 1) infinite;",
  "content-none": "content: none;", "transform-none": "transform: none;",
  "filter": `filter: ${FILTER_CHAIN};`, "filter-none": "filter: none;",
  "transform": "transform: skewX(var(--kiku-skew-x, 0deg)) skewY(var(--kiku-skew-y, 0deg));",
  "flex-shrink": "flex-shrink: 1;", "flex-shrink-0": "flex-shrink: 0;",
  "transition-discrete": "transition-behavior: allow-discrete;", "transition-normal": "transition-behavior: normal;",
  "@container-size": "container-type: size;", "@container-normal": "container-type: normal;",
}));

const UTILITY_FAMILIES = [...new Set([
  ...DIMENSIONS.keys(), ...COLOR_PROPERTIES.keys(), ...NATIVE_ENUMS.keys(),
  ...("rounded font leading tracking z col-start col-end row-start row-end col-span row-span col row grid-cols grid-rows auto-cols auto-rows grid-flow opacity aspect object line-clamp outline-offset duration delay ease transition blur backdrop-blur rotate scale scale-x scale-y skew skew-x skew-y translate translate-x translate-y transform placeholder origin perspective rotate-x rotate-y rotate-z brightness align space-x space-y divide-x divide-y underline-offset content order grow shrink flex decoration").split(" "),
])].sort((a, b) => b.length - a.length);

type NativeDeclarations = { decls: string[]; children?: true };
const CHILD_UTILITIES = ":not([hidden]) ~ :not([hidden])";

function nativeDeclarations(base: string, contract: CompiledContract): NativeDeclarations {
  const unadorned = base.replace(/^!|!$/g, "");
  const important = unadorned !== base;
  const signed = unadorned.startsWith("-");
  const name = signed ? unadorned.slice(1) : unadorned;
  const result = (decls: string[], children?: true): NativeDeclarations => ({
    decls: important ? decls.map(d => d.replace(/;$/, " !important;")) : decls, children,
  });
  const fallback = () => result(utilityToDecls(unadorned, contract));
  if (name.startsWith("[") && name.endsWith("]") && !signed) {
    const custom = name.slice(1, -1).match(/^((?:--|-)?[a-zA-Z][\w-]*):(.+)$/);
    if (custom) {
      const value = decodeArbitrary(custom[2]!);
      if (balancedCss(value)) return result(properties(custom[1]!, value));
    }
    return result([]);
  }
  if (name === "container" && !signed) return result(["width: 100%;"]);
  const direct = NATIVE_STATIC.get(name);
  if (direct && !signed) return result(direct.split(/(?<=;) /));
  const family = UTILITY_FAMILIES.find(prefix => name === prefix || name.startsWith(prefix + "-"));
  if (!family) return fallback();
  const raw = name.slice(family.length + 1);
  const arb = arbitraryValue(raw);
  const picked = arb?.value;
  const themed = (namespace: string, key = raw) => nativeThemeValue(contract, `${namespace}-${key}`);
  const numeric = (unit = "", pattern = POSITIVE_NUMBER) => picked ?? (pattern.test(raw) ? raw + unit : undefined);
  const decl = (prop: string | string[], value?: string, canNegate = false): NativeDeclarations =>
    result(value !== undefined && (!signed || canNegate) ? properties(prop, signed ? negativeValue(value) : value) : []);
  const dimension = DIMENSIONS.get(family);
  if (dimension) {
    const axis = family.endsWith("h") ? "h" : "w";
    const screen = raw === "screen" ? `100v${axis}` :
      /^(d|s|l)v(h|w)$/.test(raw) ? `100${raw}` :
      raw.startsWith("screen-") && RESPONSIVE_PREFIXES[raw.slice(7)] ? `${RESPONSIVE_PREFIXES[raw.slice(7)]}px` : undefined;
    const keyword = dimension.size ? (SIZE_KEYWORDS.get(raw) ?? screen ?? themed("container")) :
      dimension.inset && raw === "full" ? "100%" : undefined;
    const value = picked ?? (dimension.auto && raw === "auto" && !signed ? "auto" : undefined) ??
      keyword ?? ((dimension.size || dimension.inset) ? fraction(raw) : undefined) ?? spacingValue(raw, contract);
    return value === undefined ? fallback() : decl(dimension.props, value, dimension.negative);
  }
  if (family === "rounded") {
    const [side = "", key = "default"] = raw.match(/^(t[lr]?|b[lr]?|[lr]|[se][se]?)(?:-(.*))?$/)?.slice(1) ?? ["", raw || "default"];
    const map = CORNERS[side];
    const themeRadius = explicitThemeValue(contract, `radius-${key}`);
    const hasExplicitContractRadius = Boolean(contract.visual.explicitRadiusKeys?.includes(key));
    const contractRadius = Object.hasOwn(contract.visual.radius, key) ? contract.visual.radius[key] : undefined;
    const customContractRadius = hasExplicitContractRadius && contractRadius !== undefined ? `${contractRadius}px` : undefined;
    const value = arbitraryValue(key)?.value ?? (themeRadius === null ? undefined : themeRadius) ??
      customContractRadius ??
      (key === "none" ? "0px" : key === "full" ? "9999px" :
        key === "default" ? "0.25rem" : NATIVE_DEFAULTS.get(`radius-${key}`) ??
        (contractRadius === undefined ? undefined : `${contractRadius}px`));
    return map ? decl(map.map(corner => corner ? `border-${corner}-radius` : "border-radius"), value) : result([]);
  }
  if (family === "text") {
    const [key, modifier] = splitModifier(raw);
    const value = arbitraryValue(key);
    const themeSize = explicitThemeValue(contract, `text-${key}`);
    const hasExplicitContractType = Boolean(contract.visual.explicitTypeKeys?.includes(key));
    const contractType = hasExplicitContractType && Object.hasOwn(contract.visual.typeScale, key) ? contract.visual.typeScale[key] : undefined;
    const fontSize = (value?.hint === "length" || (value && !value.hint && LENGTH.test(value.value)))
      ? value.value
      : themeSize === null ? undefined : themeSize ?? (contractType ? `${contractType.fontSizePx}px` : NATIVE_DEFAULTS.get(`text-${key}`));
    if (fontSize && !signed) {
      const lineHeight = modifier
        ? (arbitraryValue(modifier)?.value ?? themed("leading", modifier) ?? spacingValue(modifier, contract))
        : (themeSize ? themed("text", `${key}--line-height`) : contractType ? String(contractType.lineHeight) : themed("text", `${key}--line-height`));
      if (modifier && !lineHeight) return result([]);
      return result([...properties("font-size", fontSize), ...(lineHeight ? properties("line-height", `var(--kiku-leading, ${lineHeight})`) : [])]);
    }
  }
  if (family === "leading") {
    const value = picked ?? themed("leading") ?? (raw === "none" ? "1" : undefined) ?? spacingValue(raw, contract);
    return value && !signed ? result(properties(["--kiku-leading", "line-height"], value)) : result([]);
  }
  if (family === "font") {
    const weight = themed("font-weight") ?? (arb?.hint === "number" || (picked && POSITIVE_NUMBER.test(picked)) ? picked : undefined);
    return weight ? decl("font-weight", weight) : decl("font-family", picked ?? themed("font"));
  }
  if (family === "tracking") return decl("letter-spacing", picked ?? themed("tracking"), true);
  if (family === "z" || family === "order") {
    if (raw === "auto" && family === "z") return decl("z-index", raw);
    const value = numeric("", INTEGER);
    return value === undefined ? fallback() : decl(family === "z" ? "z-index" : "order", value, true);
  }
  if (/^(?:col|row)(?:-start|-end|-span)?$/.test(family)) {
    const prop = family.replace(/^col(?=-|$)/, "column");
    if (prop.endsWith("-span")) return decl(`grid-${prop.slice(0, -5)}`, raw === "full" ? "1 / -1" :
      picked ?? (INTEGER.test(raw) && Number(raw) ? `span ${raw} / span ${raw}` : undefined));
    return decl(`grid-${prop}`, raw === "auto" ? raw : numeric("", INTEGER), /-(start|end)$/.test(prop));
  }
  if (/^(grid|auto)-(cols|rows)$/.test(family)) {
    const prop = `grid-${family.startsWith("grid") ? "template" : "auto"}-${family.endsWith("cols") ? "columns" : "rows"}`;
    const value = picked ?? (family.startsWith("grid") ?
      (raw === "subgrid" || raw === "none" ? raw : INTEGER.test(raw) && Number(raw) ? `repeat(${raw}, minmax(0, 1fr))` : undefined) :
      ({ auto: "auto", min: "min-content", max: "max-content", fr: "minmax(0, 1fr)" } as const)[raw as "auto"]);
    return decl(prop, value);
  }
  if (family === "grid-flow") return decl("grid-auto-flow", /^(row|col)(-dense)?$|^dense$/.test(raw) ? raw.replace("col", "column").replace("-", " ") : undefined);
  if (family === "opacity") return decl("opacity", picked ?? (POSITIVE_NUMBER.test(raw) ? String(Number(raw) / 100) : undefined));
  if (family === "aspect") return decl("aspect-ratio", picked ?? themed("aspect") ??
    (raw === "auto" ? raw : raw === "square" ? "1 / 1" : /^\d+\/\d+$/.test(raw) ? raw.replace("/", " / ") : undefined));
  if (family === "object" || family === "origin") {
    if (family === "object" && /^(contain|cover|fill|none|scale-down)$/.test(raw)) return decl("object-fit", raw);
    return decl(family === "object" ? "object-position" : "transform-origin", picked ??
      (/^(?:top|bottom|center|left|right)(?:-(?:top|bottom|left|right))?$/.test(raw) ? raw.replace("-", " ") : undefined));
  }
  if (family === "align") return decl("vertical-align", picked ?? (/^(baseline|top|middle|bottom|text-top|text-bottom|sub|super)$/.test(raw) ? raw : undefined));
  if (family === "perspective") return decl("perspective", picked ?? new Map([
    ["none", "none"], ["dramatic", "100px"], ["near", "300px"], ["normal", "500px"], ["midrange", "800px"], ["distant", "1200px"],
  ]).get(raw));
  if (family === "brightness") {
    const value = numeric("%");
    return value && !signed ? result([`--kiku-brightness: brightness(${value});`, `filter: ${FILTER_CHAIN};`]) : result([]);
  }
  if (/^rotate-[xyz]$/.test(family)) {
    const value = numeric("deg");
    return value ? result(properties("rotate", `${family.at(-1)} ${signed ? negativeValue(value) : value}`)) : result([]);
  }
  if (family === "placeholder") {
    const value = nativeColor(raw, contract);
    return value && !signed ? result(properties("color", value)) : result([]);
  }
  if (family === "line-clamp") {
    if (raw === "none") return result(["overflow: visible;", "display: block;", "-webkit-box-orient: horizontal;", "-webkit-line-clamp: unset;"]);
    const value = numeric("", INTEGER);
    return value && !signed ? result(["overflow: hidden;", "display: -webkit-box;", "-webkit-box-orient: vertical;", ...properties("-webkit-line-clamp", value)]) : result([]);
  }
  if (family === "outline-offset" || family === "underline-offset") return decl(family === "outline-offset" ? family : "text-underline-offset", raw === "auto" && family !== "outline-offset" ? raw : numeric("px"), true);
  if (family === "duration" || family === "delay" || family === "ease") {
    const prop = family === "ease" ? "timing-function" : family;
    const value = family === "ease" ? picked ?? themed("ease") ?? (raw === "linear" ? raw : undefined) : numeric("ms");
    return value && !signed ? result(properties([`--kiku-transition-${prop}`, `transition-${prop}`], value)) : result([]);
  }
  if (family === "transition") {
    const colors = "color, background-color, border-color, outline-color, text-decoration-color, fill, stroke";
    const transforms = "transform, translate, scale, rotate";
    const value = picked ?? new Map([
      ["", `${colors}, opacity, box-shadow, ${transforms}, filter, backdrop-filter, display, content-visibility, overlay, pointer-events`],
      ["all", "all"], ["none", "none"], ["colors", colors], ["opacity", "opacity"],
      ["transform", transforms], ["shadow", "box-shadow"],
    ]).get(raw);
    return value && !signed ? result([
      ...properties("transition-property", value),
      ...(value === "none" ? [] : ["transition-duration: var(--kiku-transition-duration, 150ms);", "transition-timing-function: var(--kiku-transition-timing-function, cubic-bezier(0.4, 0, 0.2, 1));"]),
    ]) : result([]);
  }
  if (/^(translate|rotate|scale|skew)(-[xy])?$/.test(family)) {
    const [mode, axis] = family.split("-");
    const value = mode === "translate" ? (picked ?? (raw === "full" ? "100%" : fraction(raw) ?? spacingValue(raw, contract))) :
      numeric(mode === "scale" ? "%" : "deg");
    if (raw === "none" && ["translate", "scale", "rotate"].includes(family)) return decl(family, raw);
    if (value === undefined) return result([]);
    const v = signed ? negativeValue(value) : value;
    if (mode === "rotate") return decl(mode, value, true);
    if ((mode === "translate" || mode === "scale") && !axis && arb) return decl(mode, value, true);
    const vars = axis ? [`--kiku-${mode}-${axis}`] : [`--kiku-${mode}-x`, `--kiku-${mode}-y`];
    const vector = (def: string) => `var(--kiku-${mode}-x, ${def}) var(--kiku-${mode}-y, ${def})`;
    return result([...properties(vars, v), ...(mode === "skew" ?
      ["transform: skewX(var(--kiku-skew-x, 0deg)) skewY(var(--kiku-skew-y, 0deg));"] :
      properties(mode!, vector(mode === "scale" ? "1" : "0px")))]);
  }
  if (family === "transform") return decl("transform", picked ?? (raw === "gpu" ? "translateZ(0)" : raw === "cpu" ? "none" : undefined));
  if (family === "grow" || family === "shrink" || family === "flex") {
    const value = raw === "" && family !== "flex" ? "1" : numeric() ?? fraction(raw);
    return value === undefined ? fallback() : decl(family === "flex" ? family : `flex-${family}`, value);
  }
  if (family === "content" && picked && !signed) return result(properties(["--kiku-content", "content"], picked));
  if (family.startsWith("space-") || family === "divide-x" || family === "divide-y") {
    const isSpace = family.startsWith("space-");
    const axis = family.endsWith("x") ? "inline" : "block";
    const reverse = `--kiku-${family}-reverse`;
    if (raw === "reverse" && !signed) return result(properties(reverse, "1"), true);
    const value = isSpace ? picked ?? spacingValue(raw, contract) : raw ? numeric("px") : "1px";
    if (value === undefined || (signed && !isSpace)) return result([]);
    const v = signed ? negativeValue(value) : value;
    const start = `calc(${v} * (1 - var(${reverse}, 0)))`;
    const end = `calc(${v} * var(${reverse}, 0))`;
    if (isSpace) return result([
      ...properties(axis === "block" ? "margin-top" : "margin-inline-start", start),
      ...properties(`margin-${axis}-end`, end),
    ], true);
    return result([
      ...(family === "divide-y" && !raw ?
        ["border-top: 1px solid var(--kiku-divide-color, var(--kiku-border-default, #e4e4e7));"] : []),
      ...properties(`border-${axis}-start-width`, start),
      ...properties(`border-${axis}-end-width`, end),
      ...properties(`border-${axis}-style`, "var(--kiku-divide-style, solid)"),
      ...properties(`border-${axis}-color`, "var(--kiku-divide-color, currentColor)"),
    ], true);
  }
  const border = /^border(?:-([trblxyse]))?$/.exec(family);
  const width = picked && (arb?.hint === "length" || (!arb?.hint && LENGTH.test(picked))) ? picked :
    POSITIVE_NUMBER.test(raw) ? `${raw}px` : undefined;
  const colorProperty = COLOR_PROPERTIES.get(family);
  const legacyColor = colorProperty && /^(?:surface|ink|border)-/.test(raw) ? utilityToDecls(unadorned, contract) : [];
  if (legacyColor.length) return result(legacyColor);
  if (border || family === "outline" || family === "divide") {
    const root = border ? `border${DIRECTIONS[border[1] ?? ""]}` : family;
    if (raw === "none" && family === "outline") return decl("outline-style", "none");
    if (raw === "hidden" && family === "outline") return result(["outline: 2px solid transparent;", "outline-offset: 2px;"]);
    if (/^(solid|dashed|dotted|double|hidden|none)$/.test(raw)) {
      return result(family === "divide" ? properties("--kiku-divide-style", raw) :
        [...properties(`--kiku-${root}-style`, raw), ...properties(`${root}-style`, raw)]);
    }
    if (family !== "divide" && !signed && (!raw || width)) {
      return result([...properties(`${root}-style`, `var(--kiku-${root}-style, var(--kiku-${family === "outline" ? "outline" : "border"}-style, solid))`),
        ...properties(`${root}-width`, width ?? "1px")]);
    }
  }
  if (family === "stroke" && (!arb || arb.hint === "number" || arb.hint === "length" || width || (picked && POSITIVE_NUMBER.test(picked)))) {
    const value = numeric();
    if (value !== undefined) return decl("stroke-width", value);
  }
  if (family === "decoration") {
    if (/^(solid|double|dotted|dashed|wavy)$/.test(raw)) return decl("text-decoration-style", raw);
    if (width || raw === "auto" || raw === "from-font") return decl("text-decoration-thickness", width ?? raw);
  }
  if (family === "ring" || family === "ring-offset") {
    const length = width ?? (!raw ? "1px" : undefined);
    if (family === "ring" && raw === "inset") return decl("--kiku-ring-inset", "inset");
    if (length && !signed) return result([...properties(`--kiku-${family}-width`, length),
      `box-shadow: ${BOX_SHADOW};`]);
  }
  if (family === "shadow" || family === "drop-shadow" || family === "blur" || family === "backdrop-blur") {
    const isShadow = family.endsWith("shadow");
    const isBackdrop = family === "backdrop-blur";
    const token = themed(isBackdrop ? "blur" : family, raw || "sm");
    const value = isShadow ? (arb?.hint === "color" || (picked && !/^(-?\d|inset |var\()/.test(picked)) ? undefined : picked) ?? token :
      picked ?? token;
    if (raw === "none") {
      if (family === "shadow") return result(["--kiku-shadow: 0 0 #0000;", `box-shadow: ${BOX_SHADOW};`]);
      if (isBackdrop) return decl("backdrop-filter", "none");
      return result([`--kiku-${family}: initial;`, `filter: ${FILTER_CHAIN};`]);
    }
    if (value && !signed) {
      const transform = (part: string) => part.replace(/(?:rgba?\([^()]*\)|#[a-f\d]{3,8}\b)/gi, color => `var(--kiku-${family}-color, ${color})`);
      const tokenValue = contract.theme?.tokens.get(`${family}-${raw || "sm"}`)?.value;
      const v = transform(tokenValue ?? value);
      if (family === "shadow") return result([`--kiku-shadow: ${v};`, `box-shadow: ${BOX_SHADOW};`]);
      if (family === "drop-shadow") {
        const parts = v.split(/,(?![^()]*\))/).map(part => `drop-shadow(${part.trim()})`).join(" ");
        return result([`--kiku-drop-shadow: ${parts};`, `filter: ${FILTER_CHAIN};`]);
      }
      if (isBackdrop) return decl("backdrop-filter", `blur(${value})`);
      return result([`--kiku-blur: blur(${value});`, `filter: ${FILTER_CHAIN};`]);
    }
  }
  if (family === "bg" && !signed) {
    const positions = /^(?:top|bottom|center|left|right)(?:-(?:top|bottom|left|right))?$/;
    if (positions.test(raw)) return decl("background-position", raw.replace("-", " "));
    if (arb && (arb.hint === "image" || /^(?:url|(?:repeating-)?(?:linear|radial|conic)-gradient|image-set)\(/.test(arb.value))) return decl("background-image", arb.value);
    if (arb?.hint === "position" || arb?.hint === "size" || arb?.hint === "length") return decl(arb.hint === "position" ? "background-position" : "background-size", arb.value);
    if (raw === "radial" || raw.startsWith("radial-")) {
      const shape = arbitraryValue(raw.slice(7))?.value;
      if (raw === "radial" || shape) return decl("background-image", `radial-gradient(${shape ? shape + ", " : ""}var(--kiku-grad-stops, var(--kiku-grad-from, transparent), var(--kiku-grad-to, transparent)))`);
    }
    const gradient = /^(?:linear|gradient)-to-(t|tr|r|br|b|bl|l|tl)$/.exec(raw);
    if (gradient) {
      const dir = [...gradient[1]!].map(x => ({ t: "top", b: "bottom", l: "left", r: "right" })[x]).join(" ");
      return decl("background-image", `linear-gradient(to ${dir}${raw.startsWith("linear-") ? " in oklab" : ""}, var(--kiku-grad-stops, var(--kiku-grad-from, transparent) var(--kiku-grad-from-position, 0%), var(--kiku-grad-to, transparent) var(--kiku-grad-to-position, 100%)))`);
    }
  }
  if (family === "from" || family === "via" || family === "to") {
    const position = /^(?:\d*\.)?\d+%$/.test(raw) ? raw : picked && LENGTH.test(picked) && arb?.hint !== "color" ? picked : undefined;
    if (position) return decl(`--kiku-grad-${family}-position`, position);
  }
  if (colorProperty && !signed) {
    if ((family === "fill" || family === "stroke") && raw === "none") return decl(colorProperty, raw);
    if (family === "accent" && raw === "auto") return decl(colorProperty, raw);
    const value = nativeColor(raw, contract);
    if (value) {
      if (family === "via") return result([
        `--kiku-grad-via: ${value};`,
        "--kiku-grad-stops: var(--kiku-grad-from, transparent) var(--kiku-grad-from-position, 0%), var(--kiku-grad-via) var(--kiku-grad-via-position, 50%), var(--kiku-grad-to, transparent) var(--kiku-grad-to-position, 100%);",
      ]);
      return decl(colorProperty, value);
    }
  }
  const enumSpec = NATIVE_ENUMS.get(family);
  if (enumSpec) {
    const [prop, choices] = enumSpec;
    const flexAlign = family === "items" || family === "content" || family === "self" || family === "justify";
    const mapped = ({
      between: "space-between",
      around: "space-around",
      evenly: "space-evenly",
      ...(flexAlign ? { start: "flex-start", end: "flex-end" } : {}),
    } as Record<string, string>)[raw];
    if (prop && choices?.split(" ").includes(raw)) return decl(prop, mapped ?? raw);
    if (picked && family === "cursor") return decl("cursor", picked);
  }
  return fallback();
}

const NATIVE_STATES = new Map(Object.entries({
  hover: ":hover", active: ":active", focus: ":focus", "focus-visible": ":focus-visible",
  "focus-within": ":focus-within", disabled: ":disabled", enabled: ":enabled", checked: ":checked",
  indeterminate: ":indeterminate", invalid: ":invalid", valid: ":valid", required: ":required",
  target: ":target", "placeholder-shown": ":placeholder-shown", "read-only": ":read-only",
  open: ":is([open], :popover-open, :open)", "popover-open": ":popover-open",
  first: ":first-child", last: ":last-child", only: ":only-child", odd: ":nth-child(odd)", even: ":nth-child(even)",
  "first-of-type": ":first-of-type", "last-of-type": ":last-of-type", "only-of-type": ":only-of-type",
  "not-first": ":not(:first-child)", "not-last": ":not(:last-child)", empty: ":empty", inert: "[inert]",
  "aria-current": ':is([aria-current="page"], [aria-current="true"])', "aria-page": '[aria-current="page"]',
  ...Object.fromEntries("selected pressed expanded checked disabled invalid busy hidden required".split(" ").map(k => [
    `aria-${k}`, `[aria-${k}="true"]`,
  ])),
}));
const ELEMENT_STATES = new Map(Object.entries({
  before: "::before", after: "::after", placeholder: "::placeholder", selection: "::selection",
  backdrop: "::backdrop", marker: "::marker", file: "::file-selector-button",
  "first-letter": "::first-letter", "first-line": "::first-line",
}));
const NATIVE_MEDIA = new Map(Object.entries({
  print: "@media print", "forced-colors": "@media (forced-colors: active)",
  "motion-safe": "@media (prefers-reduced-motion: no-preference)", "motion-reduce": "@media (prefers-reduced-motion: reduce)",
  "hover-device": "@media (hover: hover) and (pointer: fine)",
  portrait: "@media (orientation: portrait)", landscape: "@media (orientation: landscape)",
  "contrast-more": "@media (prefers-contrast: more)", "contrast-less": "@media (prefers-contrast: less)",
  starting: "@starting-style", "@starting-style": "@starting-style",
}));
const STATE_ORDER = [...NATIVE_STATES.keys()];
const THEME_VARIANTS = ["light", "dark"];

function higherWidth(value: string): number {
  const match = /^(\d+(?:\.\d+)?)(px|rem|em)$/.exec(value);
  return match ? Number(match[1]) * (match[2] === "px" ? 1 : 16) : 0;
}

function substituteSelector(template: string, selector: string): string {
  return template.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\\.|&/g, token => token === "&" ? selector : token);
}

function applySelectorTemplate(selectors: readonly string[], template: string): string[] {
  const branches = splitCssSegments(template, ",").map((b) => b.trim()).filter(Boolean);
  const hasAmp = branches.some((b) => b.includes("&"));
  const out: string[] = [];
  for (const branch of branches) {
    for (const sel of selectors) {
      if (branch.includes("&")) {
        out.push(substituteSelector(branch, sel));
      } else if (hasAmp) {
        out.push(`${sel} ${branch}`);
      } else if (branch.startsWith("::") || branch.startsWith(":") || branch.startsWith("[")) {
        out.push(`${sel}${branch}`);
      } else if (/^[>+~]/.test(branch)) {
        out.push(`${sel} ${branch}`);
      } else if (branch.includes("::")) {
        out.push(`${sel} ${branch}`);
      } else {
        out.push(`${sel}:is(${branch})`);
      }
    }
  }
  return out;
}

function quoteAttrSelector(type: string, value: string): string | undefined {
  const eq = /^([a-zA-Z][\w-]*)(\s*[*^$~|]?=)(.+)$/.exec(value);
  if (eq) {
    const [, attr, op, rawVal] = eq;
    const trimmed = rawVal!.trim();
    if (/^(["']).*\1(?:\s+[is])?$/i.test(trimmed)) return `[${type}${attr}${op!.trim()}${trimmed}]`;
    const flagMatch = /^(.*?)(\s+[is])$/i.exec(trimmed);
    const core = (flagMatch ? flagMatch[1]! : trimmed).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const flag = flagMatch ? flagMatch[2]! : "";
    return `[${type}${attr}${op!.trim()}"${core}"${flag}]`;
  }
  if (!/^[a-zA-Z][\w-]*$/.test(value)) return;
  return `[${type}${value}]`;
}

function nativeVariantSelector(selector: string, variants: string[], contract: CompiledContract) {
  const atRules: string[] = [];
  const order: number[] = [];
  const pseudoElements: string[] = [];
  let selectors = [selector];
  let state = false;
  for (const variant of variants) {
    const custom = contract.theme?.variants?.get(variant);
    if (custom) {
      selectors = applySelectorTemplate(selectors, custom);
      state = true;
      order.push(20000);
      continue;
    }
    const pseudo = NATIVE_STATES.get(variant);
    const element = ELEMENT_STATES.get(variant);
    const atRule = NATIVE_MEDIA.get(variant);
    const relation = /^(group|peer)-([\w-]+)(?:\/([\w-]+))?$/.exec(variant);
    const relationPseudo = relation && NATIVE_STATES.get(relation[2]!);
    const [containerVariant, containerName] = variant.split("/");
    const named = !containerName || /^[\w-]+$/.test(containerName);
    const [containerKey, breakpoint] = variant.startsWith("@") ? [containerVariant!.slice(1), undefined] :
      [undefined, variant.replace(/^(?:max|min)-/, "")];
    const containerWidth = containerKey ? nativeThemeValue(contract, `container-${containerKey}`) : undefined;
    const containerSize = containerKey ? contract.theme?.tokens.get(`container-${containerKey}`)?.value ?? containerWidth : undefined;
    const breakpointValue = breakpoint ? contract.theme?.tokens.get(`breakpoint-${breakpoint}`)?.value ??
      (Object.hasOwn(RESPONSIVE_PREFIXES, breakpoint) ? `${RESPONSIVE_PREFIXES[breakpoint]}px` : arbitraryValue(breakpoint)?.value) : undefined;
    if (breakpointValue && LENGTH.test(breakpointValue) && balancedCss(breakpointValue)) {
      const max = variant.startsWith("max-");
      atRules.push(max ? `@media (width < ${breakpointValue})` : `@media (min-width: ${breakpointValue})`);
      order.push(30000 + (max ? -1 : 1) * higherWidth(breakpointValue));
      continue;
    }
    if (containerSize && named && LENGTH.test(containerSize) && balancedCss(containerSize)) {
      atRules.push(`@container${containerName ? " " + containerName : ""} (min-width: ${containerSize})`);
      order.push(40000 + higherWidth(containerSize));
      continue;
    }
    state = true;
    if (pseudo) {
      selectors = selectors.map((s) => `${s}${pseudo}`);
      if (variant === "hover") atRules.push("@media (hover: hover)");
      order.push(100 + STATE_ORDER.indexOf(variant));
    } else if (element) {
      pseudoElements.push(element);
      order.push(50 + [...ELEMENT_STATES.keys()].indexOf(variant));
    } else if (atRule) {
      atRules.push(atRule);
      order.push(200 + [...NATIVE_MEDIA.keys()].indexOf(variant));
    } else if (THEME_VARIANTS.includes(variant)) {
      const strategy = contract.visual.themeSwitchStrategy;
      if (strategy === "media") atRules.push(`@media (prefers-color-scheme: ${variant})`);
      else if (strategy === "data-theme") selectors = selectors.map((s) => `${s}:where([data-theme="${variant}"], [data-theme="${variant}"] *)`);
      else selectors = selectors.map((s) => `.${variant} ${s}`);
      order.push(20000 + THEME_VARIANTS.indexOf(variant));
    } else if (variant === "rtl" || variant === "ltr") {
      selectors = selectors.map((s) => `[dir="${variant}"] ${s}`);
      order.push(250);
    } else if (relation && relationPseudo) {
      const marker = relation[3] ? `${relation[1]}/${relation[3]}` : relation[1]!;
      const comb = relation[1] === "peer" ? "~ " : "";
      selectors = selectors.map((s) => `.${escapeCssIdent(marker)}${relationPseudo} ${comb}${s}`);
      if (relation[2] === "hover") atRules.push("@media (hover: hover)");
      order.push(10 + STATE_ORDER.indexOf(relation[2]!));
    } else {
      const arbitrary = /^(data-|aria-|has-|supports-)?\[(.*)\]$/.exec(variant);
      const value = arbitrary && decodeArbitrary(arbitrary[2]!);
      if (value && balancedCss(value)) {
        const type = arbitrary[1];
        if (type === "data-" || type === "aria-") {
          const quoted = quoteAttrSelector(type, value);
          if (!quoted) return;
          selectors = selectors.map((s) => `${s}${quoted}`);
        } else if (type === "has-") {
          selectors = selectors.map((s) => `${s}:has(${value})`);
        } else if (type === "supports-") {
          atRules.push(`@supports ${value.startsWith("(") ? value : `(${value})`}`);
        } else if (value.startsWith("@") && /^@(media|supports|container)\b/.test(value)) {
          atRules.push(value);
        } else {
          selectors = applySelectorTemplate(selectors, value);
        }
        order.push(1000);
      } else if (/^data-[a-zA-Z][\w-]*$/.test(variant)) {
        selectors = selectors.map((s) => `${s}[${variant}]`);
        order.push(1000);
      } else if (variant === "*" || variant === "**") {
        const suffix = variant === "*" ? " > *" : " *";
        selectors = selectors.map((s) => `${s}${suffix}`);
        order.push(1);
      } else if (variant.startsWith("not-") && NATIVE_STATES.has(variant.slice(4))) {
        const notSel = `:not(${NATIVE_STATES.get(variant.slice(4))})`;
        selectors = selectors.map((s) => `${s}${notSel}`);
        order.push(300);
      } else {
        return;
      }
    }
  }
  const suffix = pseudoElements.join("");
  const finalSelectors = suffix ? selectors.map((s) => `${s}${suffix}`) : selectors;
  return { selector: finalSelectors.join(", "), selectors: finalSelectors, atRules, state, order: order.sort((a, b) => b - a), pseudoElements };
}

function resolveNativeCandidate(raw: string, contract: CompiledContract, selector = `.${escapeCssIdent(raw)}`) {
  const parts = splitVariantTokens(raw);
  const base = parts.pop()!;
  if (!raw || raw.startsWith("k-")) return;
  const { decls, children } = nativeDeclarations(base, contract);
  if (decls.length === 0) return;
  const variant = nativeVariantSelector(selector, parts, contract);
  if (!variant) return;
  let sels = variant.selectors;
  if (base.startsWith("placeholder-")) sels = sels.map((s) => `${s}::placeholder`);
  const needsContent = variant.pseudoElements.some((el) => el === "::before" || el === "::after");
  if (needsContent && !decls.some((d) => d.startsWith("content:"))) {
    decls.unshift('content: var(--kiku-content, "");');
  }
  if (children) sels = sels.map((s) => `${s} > ${CHILD_UTILITIES}`);
  return {
    ...variant,
    selector: sels.join(", "),
    decls,
    base,
  };
}

export interface UnresolvedClass {
  readonly file: string;
  readonly line: number;
  readonly reason: "depth-cap" | "cyclic-cap" | "dynamic-property-write" | "dynamic-fragment" | "external-import" | "unfollowed-import" | "opaque-call";
}

declare module "./types.ts" {
  interface TransformResult {
    readonly unresolved?: readonly UnresolvedClass[];
    readonly acknowledged?: readonly UnresolvedClass[];
    readonly configFiles?: readonly string[];
  }
}

export function analyzeNativeReadiness(utilities: readonly string[], contract: CompiledContract, unresolved: readonly UnresolvedClass[] = [], acknowledged: readonly UnresolvedClass[] = []) {
  const all = [...new Set(utilities)].sort();
  const markers: string[] = [];
  const unsupported: string[] = [];
  for (const raw of all) {
    if (resolveNativeCandidate(raw, contract)) continue;
    if (/^(group|peer)(?:\/[\w-]+)?$/.test(raw)) markers.push(raw);
    else unsupported.push(raw);
  }
  const supported = all.length - unsupported.length;
  const unresolvedByReason: Record<string, number> = {};
  for (const { reason } of unresolved) unresolvedByReason[reason] = (unresolvedByReason[reason] ?? 0) + 1;
  return { total: all.length, supported, coverage: all.length ? supported / all.length : 1, markers, unsupported, unresolved, acknowledged, unresolvedByReason, complete: unresolved.length === 0 };
}

function buildSelectorForState(
  baseSelector: string,
  variants: readonly string[],
  contract: CompiledContract
): {
  selector: string;
  atRules: readonly string[];
  hasStateVariant: boolean;
} {
  const atRules: string[] = [];
  const pseudoLists: string[][] = [];
  let hasStateVariant = false;
  let ancestorPrefix = "";

  for (const v of variants) {
    if (v === "dark") {
      hasStateVariant = true;
      if (contract.visual.themeSwitchStrategy === "media") {
        atRules.push("@media (prefers-color-scheme: dark)");
      } else if (contract.visual.themeSwitchStrategy === "data-theme") {
        ancestorPrefix += '[data-theme="dark"] ';
      } else {
        ancestorPrefix += ".dark ";
      }
    } else if (v === "light") {
      hasStateVariant = true;
      if (contract.visual.themeSwitchStrategy === "media") {
        atRules.push("@media (prefers-color-scheme: light)");
      } else if (contract.visual.themeSwitchStrategy === "data-theme") {
        ancestorPrefix += '[data-theme="light"] ';
      } else {
        ancestorPrefix += ".light ";
      }
    } else if (v === "rtl") {
      hasStateVariant = true;
      ancestorPrefix += '[dir="rtl"] ';
    } else if (v === "ltr") {
      hasStateVariant = true;
      ancestorPrefix += '[dir="ltr"] ';
    } else if (v === "print") {
      hasStateVariant = true;
      atRules.push("@media print");
    } else if (v === "forced-colors") {
      hasStateVariant = true;
      atRules.push("@media (forced-colors: active)");
    } else if (v === "motion-safe") {
      hasStateVariant = true;
      atRules.push("@media (prefers-reduced-motion: no-preference)");
    } else if (v === "motion-reduce") {
      hasStateVariant = true;
      atRules.push("@media (prefers-reduced-motion: reduce)");
    } else if (v === "checked") {
      hasStateVariant = true;
      pseudoLists.push([":checked"]);
    } else if (v === "aria-checked") {
      hasStateVariant = true;
      pseudoLists.push(['[aria-checked="true"]']);
    } else if (v === "placeholder") {
      hasStateVariant = true;
      pseudoLists.push(["::placeholder"]);
    } else if (v.startsWith("has-[") && v.endsWith("]")) {
      const inner = v.slice("has-[".length, -1).trim();
      if (/^[a-zA-Z0-9_.:[\]="\-\s>+~*]+$/.test(inner)) {
        hasStateVariant = true;
        pseudoLists.push([`:has(${inner})`]);
      }
    } else if (v === "group-hover") {
      hasStateVariant = true;
      ancestorPrefix += ".group:hover ";
    } else if (v === "group-focus-within") {
      hasStateVariant = true;
      ancestorPrefix += ".group:focus-within ";
    } else if (v === "peer-focus") {
      hasStateVariant = true;
      ancestorPrefix += ".peer:focus ~ ";
    } else if (v === "peer-checked") {
      hasStateVariant = true;
      ancestorPrefix += ".peer:checked ~ ";
    } else if (v === "starting") {
      hasStateVariant = true;
      atRules.push("@starting-style");
    } else if (v === "hover-device") {
      hasStateVariant = true;
      atRules.push("@media (hover: hover) and (pointer: fine)");
    } else if (v === "before") {
      hasStateVariant = true;
      pseudoLists.push(["::before"]);
    } else if (v === "after") {
      hasStateVariant = true;
      pseudoLists.push(["::after"]);
    } else if (v === "selection") {
      hasStateVariant = true;
      pseudoLists.push(["::selection"]);
    } else if (v === "backdrop") {
      hasStateVariant = true;
      pseudoLists.push(["::backdrop"]);
    } else if (v === "popover-open") {
      hasStateVariant = true;
      pseudoLists.push([":popover-open"]);
    } else if (v.startsWith("supports-[") && v.endsWith("]")) {
      const inner = v.slice("supports-[".length, -1).replace(/_/g, " ").trim();
      if (/^[a-zA-Z0-9_:()\-\s.%/'"]+$/.test(inner)) {
        const cond = inner.startsWith("(") ? inner : `(${inner})`;
        atRules.push(`@supports ${cond}`);
      }
    } else if (v === "aria-current") {
      hasStateVariant = true;
      pseudoLists.push(['[aria-current="page"]', '[aria-current="true"]']);
    } else if (v === "aria-busy") {
      hasStateVariant = true;
      pseudoLists.push(['[aria-busy="true"]']);
    } else if (v === "inert") {
      hasStateVariant = true;
      pseudoLists.push(["[inert]"]);
    } else if (v === "empty") {
      hasStateVariant = true;
      pseudoLists.push([":empty"]);
    } else if (v === "only") {
      hasStateVariant = true;
      pseudoLists.push([":only-child"]);
    } else if (v === "not-first") {
      hasStateVariant = true;
      pseudoLists.push([":not(:first-child)"]);
    } else if (Object.hasOwn(RESPONSIVE_PREFIXES, v)) {
      atRules.push(`@media (min-width: ${RESPONSIVE_PREFIXES[v]}px)`);
    } else if (/^(@sm|@md|@lg|@xl)\/([a-zA-Z_][a-zA-Z0-9_-]*)$/.test(v)) {
      const m = v.match(/^(@sm|@md|@lg|@xl)\/([a-zA-Z_][a-zA-Z0-9_-]*)$/)!;
      atRules.push(`@container ${m[2]} (min-width: ${CONTAINER_PREFIXES[m[1]!]!}rem)`);
    } else if (Object.hasOwn(CONTAINER_PREFIXES, v)) {
      atRules.push(`@container (min-width: ${CONTAINER_PREFIXES[v]}rem)`);
    } else if (v === "focus-within") {
      hasStateVariant = true;
      pseudoLists.push([":focus-within"]);
    } else if (v === "aria-disabled") {
      hasStateVariant = true;
      pseudoLists.push(['[aria-disabled="true"]']);
    } else if (v === "first") {
      hasStateVariant = true;
      pseudoLists.push([":first-child"]);
    } else if (v === "last") {
      hasStateVariant = true;
      pseudoLists.push([":last-child"]);
    } else if (v === "even") {
      hasStateVariant = true;
      pseudoLists.push([":nth-child(even)"]);
    } else if (v === "odd") {
      hasStateVariant = true;
      pseudoLists.push([":nth-child(odd)"]);
    } else if (v === "not-last") {
      hasStateVariant = true;
      pseudoLists.push([":not(:last-child)"]);
    } else if (Object.hasOwn(STATE_PSEUDO_MAP, v)) {
      hasStateVariant = true;
      pseudoLists.push(
        STATE_PSEUDO_MAP[v]!.split(",").map((s) => {
          const t = s.trim();
          return t.startsWith("&") ? t.slice(1) : t;
        })
      );
    } else if (v.startsWith("data-[")) {
      hasStateVariant = true;
      const inner = v.slice("data-[".length, -1);
      pseudoLists.push([`[data-${inner}]`]);
    } else if (v.startsWith("aria-[")) {
      hasStateVariant = true;
      const inner = v.slice("aria-[".length, -1);
      pseudoLists.push([`[aria-${inner}]`]);
    }
  }

  let selectors = [`${ancestorPrefix}${baseSelector}`];
  for (const list of pseudoLists) {
    const next: string[] = [];
    for (const sel of selectors) {
      for (const part of list) {
        next.push(`${sel}${part}`);
      }
    }
    selectors = next;
  }

  return { selector: selectors.join(", "), atRules, hasStateVariant };
}

function wrapAtRules(rule: string, atRules: readonly string[]): string {
  let out = rule;
  for (let i = atRules.length - 1; i >= 0; i--) {
    out = `${atRules[i]} {\n${out}\n}`;
  }
  return out;
}

function emitTokenVariables(contract: CompiledContract, scope?: string): string {
  const baseTheme: "light" | "dark" = contract.visual.defaultTheme ?? "light";
  const rootVars: string[] = [`  color-scheme: ${baseTheme};`];

  for (const [k, map] of Object.entries(contract.visual.surfaces)) {
    const val = map[baseTheme] ?? map["light"];
    if (val) rootVars.push(`  --kiku-surface-${k}: ${val.raw};`);
  }
  for (const [k, map] of Object.entries(contract.visual.inks)) {
    const val = map[baseTheme] ?? map["light"];
    if (val) rootVars.push(`  --kiku-ink-${k}: ${val.raw};`);
  }
  for (const [k, map] of Object.entries(contract.visual.borders)) {
    const val = map[baseTheme] ?? map["light"];
    if (val) rootVars.push(`  --kiku-border-${k}: ${val.raw};`);
  }
  for (const [k, px] of Object.entries(contract.visual.space)) {
    rootVars.push(`  --kiku-space-${k}: ${px}px;`);
  }
  for (const [k, px] of Object.entries(contract.visual.radius)) {
    rootVars.push(`  --kiku-radius-${k}: ${px}px;`);
  }
  contract.layers.order.forEach((layer, idx) => {
    rootVars.push(`  --kiku-layer-${layer}: ${(idx + 1) * 10};`);
  });
  for (const [k, m] of Object.entries(contract.motion.tokens)) {
    rootVars.push(`  --kiku-motion-${k}-duration: ${m.durationMs}ms;`);
    rootVars.push(`  --kiku-motion-${k}-easing: cubic-bezier(${m.easing.join(", ")});`);
  }

  const chunks: string[] = [];
  const rootSel = scope ?? ":root";
  const themeSelector = (selector: string) => scope
    ? `:is(${selector}) :is(${scope}), :is(${scope}):is(${selector})`
    : selector;
  chunks.push(`${rootSel} {\n${rootVars.join("\n")}\n}`);

  for (const theme of contract.visual.themes) {
    if (theme === baseTheme) continue;
    const themeVars: string[] = [];
    for (const [k, map] of Object.entries(contract.visual.surfaces)) {
      if (map[theme]) themeVars.push(`  --kiku-surface-${k}: ${map[theme]!.raw};`);
    }
    for (const [k, map] of Object.entries(contract.visual.inks)) {
      if (map[theme]) themeVars.push(`  --kiku-ink-${k}: ${map[theme]!.raw};`);
    }
    for (const [k, map] of Object.entries(contract.visual.borders)) {
      if (map[theme]) themeVars.push(`  --kiku-border-${k}: ${map[theme]!.raw};`);
    }
    if (themeVars.length === 0) continue;

    if (theme === "dark" || theme === "light") {
      const schemeVars = [`  color-scheme: ${theme};`, ...themeVars];
      if (contract.visual.themeSwitchStrategy === "media") {
        chunks.push(
          `@media (prefers-color-scheme: ${theme}) {\n  ${rootSel} {\n${schemeVars.map((l) => "  " + l).join("\n")}\n  }\n}`
        );
      } else if (contract.visual.themeSwitchStrategy === "data-theme") {
        chunks.push(`${themeSelector(`[data-theme="${theme}"]`)} {\n${schemeVars.join("\n")}\n}`);
      } else {
        chunks.push(`${themeSelector(`.${theme}`)} {\n${schemeVars.join("\n")}\n}`);
      }
    } else if (theme === "high-contrast" && contract.visual.themeSwitchStrategy === "media") {
      chunks.push(
        `@media (prefers-contrast: more) {\n  ${rootSel} {\n${themeVars.map((l) => "  " + l).join("\n")}\n  }\n}`
      );
    } else {
      chunks.push(`${themeSelector(`[data-theme="${theme}"], .theme-${theme}`)} {\n${themeVars.join("\n")}\n}`);
    }
  }

  return chunks.join("\n\n");
}

function collectClassRules(
  selector: string,
  classes: readonly string[],
  contract: CompiledContract,
  nativeParity: boolean,
): { baseRules: string[]; stateRules: string[] } {
  const baseDecls: string[] = [];
  const extraRules: string[] = [];
  const stateBuckets = new Map<string, { atRules: readonly string[]; sel: string; decls: string[] }>();

  for (const raw of classes) {
    const parts = splitVariantTokens(raw);
    const base = parts[parts.length - 1] ?? raw;
    const variants = parts.slice(0, -1);
    const decls = utilityToDecls(base, contract);
    if (decls.length === 0) {
      const target = nativeParity ? resolveNativeCandidate(raw, contract, selector) : undefined;
      if (target) extraRules.push(wrapAtRules(`${target.selector} {\n${target.decls.map(d => `  ${d}`).join("\n")}\n}`, target.atRules));
      continue;
    }

    if (variants.length === 0) {
      baseDecls.push(...decls);
    } else {
      const target = buildSelectorForState(selector, variants, contract);
      const key = `${target.atRules.join("&&")}||${target.selector}`;
      const existing = stateBuckets.get(key) ?? {
        atRules: target.atRules,
        sel: target.selector,
        decls: [],
      };
      existing.decls.push(...decls);
      stateBuckets.set(key, existing);
    }
  }

  const baseRules: string[] = extraRules;
  if (baseDecls.length > 0) {
    baseRules.push(`${selector} {\n${baseDecls.map((d) => `  ${d}`).join("\n")}\n}`);
  }

  const stateRules: string[] = [];
  for (const entry of stateBuckets.values()) {
    const rule = `${entry.sel} {\n${entry.decls.map((d) => `  ${d}`).join("\n")}\n}`;
    stateRules.push(wrapAtRules(rule, entry.atRules));
  }

  return { baseRules, stateRules };
}

/** Zero-dependency CSS minifier preserving `@layer`, `@media`, `@container`, `calc()` expressions, and quoted strings. */
export function minifyCss(css: string): string {
  // Single-pass scan: strip /* ... */ outside strings and record quoted string ranges so comments
  // can never split a sentinel or collide with restored placeholders.
  const strings: string[] = [];
  const chunks: string[] = [];
  const placeholders: number[] = [];
  let i = 0;
  let chunkStart = 0;
  const len = css.length;
  while (i < len) {
    const ch = css[i]!;
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "/" && css[i + 1] === "*") {
      if (i > chunkStart) chunks.push(css.slice(chunkStart, i));
      const close = css.indexOf("*/", i + 2);
      i = close === -1 ? len : close + 2;
      chunkStart = i;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (i > chunkStart) chunks.push(css.slice(chunkStart, i));
      const start = i;
      const q = ch;
      i++;
      while (i < len && css[i] !== q && css[i] !== "\n" && css[i] !== "\r") {
        if (css[i] === "\\") i += 2;
        else i++;
      }
      if (i < len && css[i] === q) i++;
      strings.push(css.slice(start, i));
      placeholders.push(chunks.length);
      chunks.push("");
      chunkStart = i;
      continue;
    }
    i++;
  }
  if (chunkStart < len) chunks.push(css.slice(chunkStart));

  const nonStringCss = chunks.join("");
  let nonce = 0;
  let sentinel = "__KIKU_STR_0_";
  while (nonStringCss.includes(sentinel)) {
    nonce++;
    sentinel = `__KIKU_STR_${nonce}_`;
  }
  for (let p = 0; p < placeholders.length; p++) {
    chunks[placeholders[p]!] = `${sentinel}${p}__`;
  }

  let out = chunks
    .join("")
    .replace(/\s+/g, " ")
    .replace(/\s*([{};,>~])\s*/g, "$1")
    .replace(/:\s+/g, ":")
    .replace(/;}/g, "}")
    .trim();

  if (strings.length > 0) {
    const restoreRe = new RegExp(`${sentinel}(\\d+)__`, "g");
    out = out.replace(restoreRe, (_, idx) => strings[Number(idx)] ?? "");
  }
  return out;
}

type BuiltinWidgetId =
  | "button"
  | "input"
  | "dialog"
  | "popover"
  | "menu"
  | "tabs"
  | "accordion"
  | "toast"
  | "switch"
  | "tooltip"
  | "drawer"
  | "select"
  | "combobox"
  | "alert-dialog";

interface BuiltinWidgetSpec {
  readonly id: BuiltinWidgetId;
  readonly inlineBlockTag?: string;
  readonly customElementTag?: string;
  readonly matchClass: (cls: string) => boolean;
  readonly alsoRequires?: readonly BuiltinWidgetId[];
  readonly baseRules: readonly string[];
  readonly openBlockSelectors?: readonly string[];
  readonly stateRules?: readonly string[];
  readonly focusRingSelectors?: readonly string[];
  readonly forcedColorsBorderSelectors: readonly string[];
  readonly forcedColorsFocusSelectors: readonly string[];
}

const BUILTIN_WIDGET_SPECS: readonly BuiltinWidgetSpec[] = [
  {
    id: "button",
    matchClass: (cls) => cls === "k-button" || cls.startsWith("k-button--"),
    baseRules: [
      `.k-button {\n  min-height: 44px;\n  min-width: 44px;\n  padding: 8px 16px;\n  border: 1px solid var(--kiku-border-default, transparent);\n  border-radius: var(--kiku-radius-md, 8px);\n  background-color: var(--kiku-surface-canvas, #ffffff);\n  color: var(--kiku-ink-primary, #09090b);\n  cursor: pointer;\n}`,
    ],
    focusRingSelectors: [".k-button:focus-visible"],
    forcedColorsBorderSelectors: [".k-button"],
    forcedColorsFocusSelectors: [".k-button:focus-visible"],
  },
  {
    id: "input",
    matchClass: (cls) => cls === "k-input" || cls.startsWith("k-input--"),
    baseRules: [
      `.k-input {\n  min-height: 44px;\n  width: 100%;\n  padding: 10px 12px;\n  border: 1px solid var(--kiku-border-default, #e4e4e7);\n  border-radius: var(--kiku-radius-md, 8px);\n  background-color: var(--kiku-surface-canvas, #ffffff);\n  color: var(--kiku-ink-primary, #09090b);\n}`,
    ],
    focusRingSelectors: [".k-input:focus-visible"],
    forcedColorsBorderSelectors: [".k-input"],
    forcedColorsFocusSelectors: [".k-input:focus-visible"],
  },
  {
    id: "dialog",
    inlineBlockTag: "kiku-dialog",
    customElementTag: "kiku-dialog",
    matchClass: (cls) => cls.startsWith("k-dialog-"),
    alsoRequires: ["button"],
    baseRules: [
      `.k-dialog-backdrop {\n  display: none;\n  position: fixed;\n  inset: 0;\n  z-index: var(--kiku-layer-backdrop, 40);\n  background-color: rgba(0, 0, 0, 0.45);\n}`,
      `.k-dialog-panel {\n  display: none;\n  position: fixed;\n  top: 80px;\n  left: 16px;\n  right: 16px;\n  max-width: 28rem;\n  margin: 0 auto;\n  z-index: var(--kiku-layer-modal, 50);\n  background-color: var(--kiku-surface-canvas, #ffffff);\n  color: var(--kiku-ink-primary, #09090b);\n  border: 1px solid var(--kiku-border-default, #e4e4e7);\n  border-radius: var(--kiku-radius-lg, 12px);\n  padding: var(--kiku-space-lg, 24px);\n}`,
    ],
    openBlockSelectors: [".k-dialog-backdrop[data-open]", ".k-dialog-panel[data-open]"],
    forcedColorsBorderSelectors: [".k-dialog-panel"],
    forcedColorsFocusSelectors: [],
  },
  {
    id: "popover",
    inlineBlockTag: "kiku-popover",
    customElementTag: "kiku-popover",
    matchClass: (cls) => cls.startsWith("k-popover-"),
    alsoRequires: ["button"],
    baseRules: [
      `.k-popover-positioner {\n  display: none;\n  position: fixed;\n  top: 180px;\n  left: 16px;\n  z-index: var(--kiku-layer-popover, 30);\n}`,
      `.k-popover-panel {\n  min-width: 14rem;\n  max-width: calc(100vw - 2rem);\n  background-color: var(--kiku-surface-canvas, #ffffff);\n  color: var(--kiku-ink-primary, #09090b);\n  border: 1px solid var(--kiku-border-default, #e4e4e7);\n  border-radius: var(--kiku-radius-md, 8px);\n  padding: 12px;\n  box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -2px rgba(0, 0, 0, 0.1);\n}`,
    ],
    openBlockSelectors: [".k-popover-positioner[data-open]"],
    forcedColorsBorderSelectors: [".k-popover-panel"],
    forcedColorsFocusSelectors: [],
  },
  {
    id: "menu",
    inlineBlockTag: "kiku-menu",
    customElementTag: "kiku-menu",
    matchClass: (cls) => cls.startsWith("k-menu-"),
    alsoRequires: ["button"],
    baseRules: [
      `.k-menu-panel {\n  display: none;\n  position: fixed;\n  top: 180px;\n  left: 16px;\n  min-width: 12rem;\n  max-width: calc(100vw - 2rem);\n  z-index: var(--kiku-layer-popover, 30);\n  background-color: var(--kiku-surface-canvas, #ffffff);\n  color: var(--kiku-ink-primary, #09090b);\n  border: 1px solid var(--kiku-border-default, #e4e4e7);\n  border-radius: var(--kiku-radius-md, 8px);\n  padding: 8px;\n  box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -2px rgba(0, 0, 0, 0.1);\n}`,
      `.k-menu-item {\n  display: flex;\n  align-items: center;\n  width: 100%;\n  min-height: 44px;\n  padding: 8px 12px;\n  border: none;\n  border-radius: var(--kiku-radius-sm, 4px);\n  background: transparent;\n  color: var(--kiku-ink-primary, #09090b);\n  text-align: left;\n  cursor: pointer;\n}`,
    ],
    openBlockSelectors: [".k-menu-panel[data-open]"],
    stateRules: [
      `.k-menu-item[data-highlighted], .k-menu-item:focus-visible {\n  background-color: var(--kiku-surface-card, #f4f4f5);\n  color: var(--kiku-ink-primary, #09090b);\n  outline: 2px solid var(--kiku-surface-accent, #1d4ed8);\n}`,
    ],
    forcedColorsBorderSelectors: [".k-menu-panel"],
    forcedColorsFocusSelectors: [".k-menu-item:focus-visible"],
  },
  {
    id: "tabs",
    customElementTag: "kiku-tabs",
    matchClass: (cls) => cls === "k-tab" || cls === "k-tablist" || cls === "k-tab-panel",
    baseRules: [
      `kiku-tabs {\n  display: block;\n}`,
      `.k-tablist {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 8px;\n  margin-bottom: 8px;\n}`,
      `.k-tab {\n  min-height: 44px;\n  min-width: 44px;\n  padding: 8px 12px;\n  border: 1px solid var(--kiku-border-default, #e4e4e7);\n  border-radius: var(--kiku-radius-md, 8px);\n  background-color: var(--kiku-surface-canvas, #ffffff);\n  color: var(--kiku-ink-primary, #09090b);\n  cursor: pointer;\n}`,
      `.k-tab-panel {\n  padding: 8px 0;\n  color: var(--kiku-ink-primary, #09090b);\n}`,
    ],
    stateRules: [
      `.k-tab[aria-selected="true"], .k-tab[data-selected] {\n  background-color: var(--kiku-surface-accent, #1d4ed8);\n  color: var(--kiku-ink-on-accent, #ffffff);\n  border-color: var(--kiku-surface-accent, #1d4ed8);\n}`,
    ],
    focusRingSelectors: [".k-tab:focus-visible"],
    forcedColorsBorderSelectors: [".k-tab"],
    forcedColorsFocusSelectors: [".k-tab:focus-visible"],
  },
  {
    id: "accordion",
    customElementTag: "kiku-accordion",
    matchClass: (cls) => cls.startsWith("k-accordion-"),
    baseRules: [
      `kiku-accordion {\n  display: block;\n  border: 1px solid var(--kiku-border-default, #e4e4e7);\n  border-radius: var(--kiku-radius-md, 8px);\n  background-color: var(--kiku-surface-card, #f4f4f5);\n}`,
      `kiku-accordion > [data-slot="item"] + [data-slot="item"] {\n  border-top: 1px solid var(--kiku-border-default, #e4e4e7);\n}`,
      `.k-accordion-trigger {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  width: 100%;\n  min-height: 44px;\n  min-width: 44px;\n  border: none;\n  background-color: var(--kiku-surface-card, #f4f4f5);\n  color: var(--kiku-ink-primary, #09090b);\n  padding: 12px 16px;\n  cursor: pointer;\n  text-align: left;\n}`,
      `.k-accordion-panel {\n  background-color: var(--kiku-surface-card, #f4f4f5);\n  color: var(--kiku-ink-secondary, #3f3f46);\n  padding: 12px 16px;\n}`,
      `.k-accordion-panel[hidden] {\n  display: none;\n}`,
    ],
    openBlockSelectors: [".k-accordion-panel[data-open]"],
    focusRingSelectors: [".k-accordion-trigger:focus-visible"],
    forcedColorsBorderSelectors: [],
    forcedColorsFocusSelectors: [".k-accordion-trigger:focus-visible"],
  },
  {
    id: "toast",
    inlineBlockTag: "kiku-toast",
    customElementTag: "kiku-toast",
    matchClass: (cls) => cls.startsWith("k-toast-"),
    alsoRequires: ["button"],
    baseRules: [
      `.k-toast-viewport {\n  position: fixed;\n  bottom: 16px;\n  right: 16px;\n  z-index: var(--kiku-layer-toast, 60);\n  max-width: calc(100vw - 2rem);\n}`,
      `.k-toast-item {\n  display: none;\n  align-items: center;\n  justify-content: space-between;\n  gap: 16px;\n  padding: 16px;\n  border: 1px solid var(--kiku-border-default, #e4e4e7);\n  border-radius: var(--kiku-radius-md, 8px);\n  background-color: var(--kiku-surface-card, #f4f4f5);\n  color: var(--kiku-ink-primary, #09090b);\n  box-shadow: 0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -4px rgba(0, 0, 0, 0.1);\n}`,
    ],
    stateRules: [`.k-toast-item[data-open] {\n  display: flex;\n}`],
    forcedColorsBorderSelectors: [".k-toast-item"],
    forcedColorsFocusSelectors: [],
  },
  {
    id: "switch",
    inlineBlockTag: "kiku-switch",
    customElementTag: "kiku-switch",
    matchClass: (cls) => cls === "k-switch" || cls === "k-switch-thumb",
    baseRules: [
      `.k-switch {\n  position: relative;\n  display: inline-flex;\n  align-items: center;\n  min-width: 56px;\n  min-height: 44px;\n  padding: 10px 4px;\n  border: none;\n  background: transparent;\n  cursor: pointer;\n}`,
      `.k-switch::before {\n  content: "";\n  display: block;\n  width: 48px;\n  height: 24px;\n  border-radius: 9999px;\n  background-color: var(--kiku-border-default, #e4e4e7);\n  border: 1px solid var(--kiku-ink-muted, #52525b);\n}`,
      `.k-switch-thumb {\n  position: absolute;\n  left: 7px;\n  top: 13px;\n  width: 18px;\n  height: 18px;\n  border-radius: 9999px;\n  background-color: var(--kiku-surface-canvas, #ffffff);\n  border: 1px solid var(--kiku-ink-muted, #52525b);\n  transition-property: transform;\n  transition-duration: var(--kiku-motion-snap-duration, 120ms);\n  transition-timing-function: var(--kiku-motion-snap-easing, cubic-bezier(0.2, 0, 0, 1));\n}`,
    ],
    stateRules: [
      `.k-switch[aria-checked="true"]::before, .k-switch[data-checked]::before {\n  background-color: var(--kiku-surface-accent, #1d4ed8);\n  border-color: var(--kiku-surface-accent, #1d4ed8);\n}`,
      `.k-switch[aria-checked="true"] .k-switch-thumb, .k-switch[data-checked] .k-switch-thumb {\n  transform: translateX(24px);\n  background-color: var(--kiku-ink-on-accent, #ffffff);\n  border-color: transparent;\n}`,
    ],
    focusRingSelectors: [".k-switch:focus-visible"],
    forcedColorsBorderSelectors: [".k-switch::before"],
    forcedColorsFocusSelectors: [".k-switch:focus-visible"],
  },
  {
    id: "tooltip",
    inlineBlockTag: "kiku-tooltip",
    customElementTag: "kiku-tooltip",
    matchClass: (cls) => cls.startsWith("k-tooltip-"),
    alsoRequires: ["button"],
    baseRules: [
      `.k-tooltip-panel {\n  display: none;\n  position: fixed;\n  z-index: var(--kiku-layer-popover, 30);\n  padding: 6px 10px;\n  border-radius: var(--kiku-radius-sm, 4px);\n  background-color: var(--kiku-ink-primary, #09090b);\n  color: var(--kiku-surface-canvas, #ffffff);\n  font-size: 12px;\n  line-height: 1.4;\n  max-width: 18rem;\n  pointer-events: none;\n}`,
    ],
    openBlockSelectors: [".k-tooltip-panel[data-open]"],
    forcedColorsBorderSelectors: [".k-tooltip-panel"],
    forcedColorsFocusSelectors: [],
  },
  {
    id: "drawer",
    inlineBlockTag: "kiku-drawer",
    customElementTag: "kiku-drawer",
    matchClass: (cls) => cls.startsWith("k-drawer-"),
    alsoRequires: ["button"],
    baseRules: [
      `.k-drawer-backdrop {\n  display: none;\n  position: fixed;\n  inset: 0;\n  z-index: var(--kiku-layer-backdrop, 40);\n  background-color: rgba(0, 0, 0, 0.45);\n}`,
      `.k-drawer-panel {\n  display: none;\n  position: fixed;\n  inset-block: 0;\n  inset-inline-end: 0;\n  width: 100%;\n  max-width: min(24rem, calc(100vw - 2rem));\n  z-index: var(--kiku-layer-modal, 50);\n  background-color: var(--kiku-surface-canvas, #ffffff);\n  color: var(--kiku-ink-primary, #09090b);\n  border-inline-start: 1px solid var(--kiku-border-default, #e4e4e7);\n  padding: var(--kiku-space-lg, 24px);\n  overflow-y: auto;\n}`,
      `.k-drawer-panel[data-side="left"] {\n  inset-inline-end: auto;\n  inset-inline-start: 0;\n  border-inline-start: none;\n  border-inline-end: 1px solid var(--kiku-border-default, #e4e4e7);\n}`,
    ],
    openBlockSelectors: [".k-drawer-backdrop[data-open]", ".k-drawer-panel[data-open]"],
    forcedColorsBorderSelectors: [".k-drawer-panel"],
    forcedColorsFocusSelectors: [],
  },
  {
    id: "select",
    inlineBlockTag: "kiku-select",
    customElementTag: "kiku-select",
    matchClass: (cls) => cls.startsWith("k-select-"),
    alsoRequires: ["button"],
    baseRules: [
      `.k-select-panel {\n  display: none;\n  position: fixed;\n  top: 180px;\n  left: 16px;\n  min-width: 12rem;\n  max-width: calc(100vw - 2rem);\n  max-height: 16rem;\n  overflow-y: auto;\n  z-index: var(--kiku-layer-popover, 30);\n  background-color: var(--kiku-surface-canvas, #ffffff);\n  color: var(--kiku-ink-primary, #09090b);\n  border: 1px solid var(--kiku-border-default, #e4e4e7);\n  border-radius: var(--kiku-radius-md, 8px);\n  padding: 6px;\n  box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -2px rgba(0, 0, 0, 0.1);\n}`,
      `.k-select-option {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  width: 100%;\n  min-height: 44px;\n  padding: 8px 12px;\n  border: none;\n  border-radius: var(--kiku-radius-sm, 4px);\n  background: transparent;\n  color: var(--kiku-ink-primary, #09090b);\n  text-align: start;\n  cursor: pointer;\n}`,
    ],
    openBlockSelectors: [".k-select-panel[data-open]"],
    stateRules: [
      `.k-select-option[aria-selected="true"], .k-select-option[data-selected] {\n  background-color: var(--kiku-surface-accent, #1d4ed8);\n  color: var(--kiku-ink-on-accent, #ffffff);\n  border-color: var(--kiku-surface-accent, #1d4ed8);\n}`,
      `.k-select-option[data-highlighted], .k-select-option:focus-visible {\n  background-color: var(--kiku-surface-card, #f4f4f5);\n  color: var(--kiku-ink-primary, #09090b);\n  outline: 2px solid var(--kiku-surface-accent, #1d4ed8);\n}`,
    ],
    forcedColorsBorderSelectors: [".k-select-panel"],
    forcedColorsFocusSelectors: [".k-select-option:focus-visible"],
  },
  {
    id: "combobox",
    inlineBlockTag: "kiku-combobox",
    customElementTag: "kiku-combobox",
    matchClass: (cls) => cls.startsWith("k-combobox-"),
    alsoRequires: ["input", "button"],
    baseRules: [
      `.k-combobox-input {\n  min-height: 44px;\n  width: 100%;\n  padding: 10px 12px;\n  border: 1px solid var(--kiku-border-default, #e4e4e7);\n  border-radius: var(--kiku-radius-md, 8px);\n  background-color: var(--kiku-surface-canvas, #ffffff);\n  color: var(--kiku-ink-primary, #09090b);\n}`,
      `.k-combobox-panel {\n  display: none;\n  position: fixed;\n  top: 180px;\n  left: 16px;\n  min-width: 14rem;\n  max-width: calc(100vw - 2rem);\n  max-height: 16rem;\n  overflow-y: auto;\n  z-index: var(--kiku-layer-popover, 30);\n  background-color: var(--kiku-surface-canvas, #ffffff);\n  color: var(--kiku-ink-primary, #09090b);\n  border: 1px solid var(--kiku-border-default, #e4e4e7);\n  border-radius: var(--kiku-radius-md, 8px);\n  padding: 6px;\n  box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -2px rgba(0, 0, 0, 0.1);\n}`,
      `.k-combobox-option {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  width: 100%;\n  min-height: 44px;\n  padding: 8px 12px;\n  border: none;\n  border-radius: var(--kiku-radius-sm, 4px);\n  background: transparent;\n  color: var(--kiku-ink-primary, #09090b);\n  text-align: start;\n  cursor: pointer;\n}`,
      `.k-combobox-option[hidden] {\n  display: none;\n}`,
      `.k-combobox-empty {\n  padding: 8px 12px;\n  font-size: 14px;\n  color: var(--kiku-ink-muted, #52525b);\n}`,
    ],
    openBlockSelectors: [".k-combobox-panel[data-open]"],
    stateRules: [
      `.k-combobox-option[aria-selected="true"], .k-combobox-option[data-selected] {\n  background-color: var(--kiku-surface-accent, #1d4ed8);\n  color: var(--kiku-ink-on-accent, #ffffff);\n  border-color: var(--kiku-surface-accent, #1d4ed8);\n}`,
      `.k-combobox-option[data-highlighted], .k-combobox-option:focus-visible {\n  background-color: var(--kiku-surface-card, #f4f4f5);\n  color: var(--kiku-ink-primary, #09090b);\n  outline: 2px solid var(--kiku-surface-accent, #1d4ed8);\n}`,
    ],
    focusRingSelectors: [".k-combobox-input:focus-visible"],
    forcedColorsBorderSelectors: [".k-combobox-input", ".k-combobox-panel"],
    forcedColorsFocusSelectors: [".k-combobox-input:focus-visible", ".k-combobox-option:focus-visible"],
  },
  {
    id: "alert-dialog",
    inlineBlockTag: "kiku-alert-dialog",
    customElementTag: "kiku-alert-dialog",
    matchClass: (cls) => cls.startsWith("k-alert-dialog-"),
    alsoRequires: ["button"],
    baseRules: [
      `.k-alert-dialog-backdrop {\n  display: none;\n  position: fixed;\n  inset: 0;\n  z-index: var(--kiku-layer-backdrop, 40);\n  background-color: rgba(0, 0, 0, 0.55);\n}`,
      `.k-alert-dialog-panel {\n  display: none;\n  position: fixed;\n  top: 80px;\n  left: 16px;\n  right: 16px;\n  max-width: 28rem;\n  margin: 0 auto;\n  z-index: var(--kiku-layer-modal, 50);\n  background-color: var(--kiku-surface-canvas, #ffffff);\n  color: var(--kiku-ink-primary, #09090b);\n  border: 1px solid var(--kiku-border-default, #e4e4e7);\n  border-radius: var(--kiku-radius-lg, 12px);\n  padding: var(--kiku-space-lg, 24px);\n}`,
    ],
    openBlockSelectors: [".k-alert-dialog-backdrop[data-open]", ".k-alert-dialog-panel[data-open]"],
    forcedColorsBorderSelectors: [".k-alert-dialog-panel"],
    forcedColorsFocusSelectors: [],
  },
];

const BUILTIN_BY_ID = new Map<BuiltinWidgetId, BuiltinWidgetSpec>(
  BUILTIN_WIDGET_SPECS.map((s) => [s.id, s])
);

function resolveActiveBuiltinsAndRoles(
  contract: CompiledContract,
  usedUtilities: readonly string[],
  usedElements: readonly string[]
): { activeBuiltins: Set<BuiltinWidgetId>; activeRoles: Set<string> } {
  const activeBuiltins = new Set<BuiltinWidgetId>();
  const activeRoles = new Set<string>();
  const roleNames = Object.keys(contract.roles);
  const elSet = new Set(usedElements.map((e) => e.toLowerCase()));

  for (const raw of usedUtilities) {
    const parts = splitVariantTokens(raw);
    const base = parts[parts.length - 1] ?? raw;
    for (const candidate of [raw, base]) {
      for (const spec of BUILTIN_WIDGET_SPECS) {
        if (spec.matchClass(candidate)) activeBuiltins.add(spec.id);
      }
      for (const role of roleNames) {
        if (candidate === `k-${role}` || candidate.startsWith(`k-${role}--`)) {
          activeRoles.add(role);
        }
      }
    }
  }

  for (const spec of BUILTIN_WIDGET_SPECS) {
    if (spec.customElementTag && elSet.has(spec.customElementTag)) {
      activeBuiltins.add(spec.id);
    }
  }
  for (const role of roleNames) {
    if (elSet.has(`kiku-${role}`)) activeRoles.add(role);
  }

  for (const role of activeRoles) {
    const recipe = contract.roles[role];
    if (!recipe) continue;
    const roleClasses = [
      ...recipe.base,
      ...Object.values(recipe.variants ?? {}).flatMap((v) => Object.values(v).flat()),
      ...(recipe.compoundVariants ?? []).flatMap((cv) => cv.classes),
    ];
    for (const cls of roleClasses) {
      for (const spec of BUILTIN_WIDGET_SPECS) {
        if (spec.matchClass(cls)) activeBuiltins.add(spec.id);
      }
    }
  }

  // Expand transitive builtin dependencies (e.g. <kiku-dialog> attaches .k-button at runtime)
  const queue = Array.from(activeBuiltins);
  while (queue.length > 0) {
    const id = queue.pop()!;
    const spec = BUILTIN_BY_ID.get(id);
    if (!spec?.alsoRequires) continue;
    for (const dep of spec.alsoRequires) {
      if (!activeBuiltins.has(dep)) {
        activeBuiltins.add(dep);
        queue.push(dep);
      }
    }
  }

  if (activeBuiltins.has("button") && "button" in contract.roles) activeRoles.add("button");
  if (activeBuiltins.has("input") && "input" in contract.roles) activeRoles.add("input");

  return { activeBuiltins, activeRoles };
}

function emitTypedColorProperties(contract: CompiledContract): string {
  const rules: string[] = [];
  const pushProp = (name: string, rawVal: string | undefined) => {
    if (!rawVal || rawVal.includes("var(")) return;
    rules.push(
      `@property ${name} {\n  syntax: "<color>";\n  inherits: true;\n  initial-value: ${rawVal};\n}`
    );
  };
  for (const [k, map] of Object.entries(contract.visual.surfaces)) {
    pushProp(`--kiku-surface-${k}`, map["light"]?.raw);
  }
  for (const [k, map] of Object.entries(contract.visual.inks)) {
    pushProp(`--kiku-ink-${k}`, map["light"]?.raw);
  }
  for (const [k, map] of Object.entries(contract.visual.borders)) {
    pushProp(`--kiku-border-${k}`, map["light"]?.raw);
  }
  return rules.join("\n\n");
}

export function emitContractCss(
  boundary: CompiledContract,
  options?: {
    backend?: CompileBackend;
    /** Match Tailwind v4 semantics instead of the contract-native utility policy. */
    nativeParity?: boolean;
    themeCssPath?: string;
    usedUtilities?: readonly string[];
    usedElements?: readonly string[];
    minify?: boolean;
    scope?: string;
    treeShake?: boolean;
    emitTypedProperties?: boolean;
  }
): EmitCssResult {
  const scope = options?.scope?.trim() || undefined;
  if (scope && /[{}]/.test(scope)) {
    throw new Error(`Invalid CSS @scope selector: "${scope}"`);
  }
  const backend: CompileBackend = options?.backend ?? "tailwind-v4";
  const nativeParity = backend === "kiku-native" && options?.nativeParity === true;
  const contract = nativeParity && options.themeCssPath
    ? { ...boundary, theme: parseNativeTheme(options.themeCssPath) }
    : boundary;
  const layerHeader = `@layer ${LAYER_ORDER.join(", ")};`;

  const shouldTreeShake = Boolean(
    options?.treeShake && (options.usedUtilities !== undefined || options.usedElements !== undefined)
  );
  const { activeBuiltins, activeRoles } = shouldTreeShake
    ? resolveActiveBuiltinsAndRoles(contract, options?.usedUtilities ?? [], options?.usedElements ?? [])
    : {
        activeBuiltins: new Set<BuiltinWidgetId>(BUILTIN_WIDGET_SPECS.map((s) => s.id)),
        activeRoles: new Set<string>(Object.keys(contract.roles)),
      };

  const roleBaseRules: string[] = [];
  const roleVariantRules: string[] = [];
  const stateRules: string[] = [];

  for (const [role, recipe] of Object.entries(contract.roles)) {
    if (!activeRoles.has(role)) continue;
    const baseSel = `.k-${role}`;
    const baseOut = collectClassRules(baseSel, recipe.base, contract, nativeParity);
    roleBaseRules.push(...baseOut.baseRules);
    stateRules.push(...baseOut.stateRules);

    if (recipe.variants) {
      for (const [vk, valMap] of Object.entries(recipe.variants)) {
        for (const [vv, classes] of Object.entries(valMap)) {
          const varSel = `.k-${role}--${vk}-${vv}`;
          const varOut = collectClassRules(varSel, classes, contract, nativeParity);
          roleVariantRules.push(...varOut.baseRules);
          stateRules.push(...varOut.stateRules);
        }
      }
    }

    if (recipe.compoundVariants) {
      for (const cv of recipe.compoundVariants) {
        const parts = Object.entries(cv.when)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([vk, vv]) => `.k-${role}--${vk}-${vv}`);
        if (parts.length === 0) continue;
        const compSel = `.k-${role}${parts.join("")}`;
        const compOut = collectClassRules(compSel, cv.classes, contract, nativeParity);
        roleVariantRules.push(...compOut.baseRules);
        stateRules.push(...compOut.stateRules);
      }
    }
  }

  // Built-in Layer-2 primitive & Web Component rules (filtered when treeShake=true)
  const activeSpecs = BUILTIN_WIDGET_SPECS.filter((s) => activeBuiltins.has(s.id));
  const inlineBlockTags = activeSpecs
    .map((s) => s.inlineBlockTag)
    .filter((t): t is string => Boolean(t));
  for (const tag of inlineBlockTags) {
    roleBaseRules.push(`${tag} {\n  display: inline-block;\n}`);
  }
  for (const spec of activeSpecs) {
    roleBaseRules.push(...spec.baseRules);
  }

  const openBlockSelectors = activeSpecs.flatMap((s) => s.openBlockSelectors ?? []);
  for (const sel of openBlockSelectors) {
    stateRules.push(`${sel} {\n  display: block;\n}`);
  }
  for (const spec of activeSpecs) {
    if (spec.stateRules) stateRules.push(...spec.stateRules);
  }
  const focusRingSelectors = activeSpecs.flatMap((s) => s.focusRingSelectors ?? []);
  for (const sel of focusRingSelectors) {
    stateRules.push(
      `${sel} {\n  outline: 2px solid var(--kiku-surface-accent, #1d4ed8);\n  outline-offset: 2px;\n  border-radius: var(--kiku-radius-md, 8px);\n}`
    );
  }
  const fcBorders = activeSpecs.flatMap((s) => s.forcedColorsBorderSelectors);
  const fcFocus = activeSpecs.flatMap((s) => s.forcedColorsFocusSelectors);
  if (fcBorders.length > 0 || fcFocus.length > 0) {
    const fcParts: string[] = [];
    if (fcBorders.length > 0) {
      fcParts.push(`  ${fcBorders.join(", ")} {\n    border: 1px solid CanvasText;\n  }`);
    }
    if (fcFocus.length > 0) {
      fcParts.push(
        `  ${fcFocus.join(", ")} {\n    outline: 2px solid Highlight;\n    outline-offset: 2px;\n  }`
      );
    }
    stateRules.push(`@media (forced-colors: active) {\n${fcParts.join("\n")}\n}`);
  }

  // Always enforce contract reducedMotion inside @layer kiku.state
  if (contract.motion.reducedMotion === "instant") {
    stateRules.push(
      `@media (prefers-reduced-motion: reduce) {\n  *, *::before, *::after {\n    transition-duration: 0ms !important;\n    animation-duration: 0ms !important;\n  }\n}`
    );
  } else {
    stateRules.push(
      `@media (prefers-reduced-motion: reduce) {\n  *, *::before, *::after {\n    transition-property: opacity !important;\n    animation-duration: 0ms !important;\n  }\n}`
    );
  }

  const layoutRules: string[] = [];
  if (nativeParity && options?.usedUtilities) {
    const SHORTHAND_PROPS = new Set([
      "padding", "margin", "inset", "gap", "overflow", "overscroll-behavior", "border", "border-width",
      "border-color", "border-style", "border-radius", "background", "outline", "scroll-margin",
      "scroll-padding", "place-content", "place-items", "place-self", "flex", "grid-area", "transition", "font",
    ]);
    const AXIS_PROPS = new Set([
      "padding-inline", "padding-block", "margin-inline", "margin-block", "inset-inline", "inset-block",
      "border-inline", "border-block", "border-inline-width", "border-block-width",
      "border-inline-color", "border-block-color", "border-inline-style", "border-block-style",
      "scroll-margin-inline", "scroll-margin-block", "scroll-padding-inline", "scroll-padding-block",
      "overflow-x", "overflow-y", "overscroll-behavior-x", "overscroll-behavior-y", "row-gap", "column-gap",
    ]);
    const breadthRank = (decls: readonly string[]): number => {
      const allProps = decls.map((d) => d.slice(0, d.indexOf(":")).trim());
      const hasScaleX = allProps.includes("--kiku-scale-x");
      const hasScaleY = allProps.includes("--kiku-scale-y");
      if (hasScaleX && hasScaleY) return 0;
      if (hasScaleX || hasScaleY) return 1;
      const nonAux = allProps.filter((p) => p !== "content" && !p.startsWith("--"));
      const hasBorderWidthOrColor = nonAux.some((p) => /^border-.*-(?:width|color)$/.test(p));
      const props = hasBorderWidthOrColor ? nonAux.filter((p) => !/^border-.*-style$/.test(p)) : nonAux;
      if (props.length === 0) return 0;
      if (props.some((p) => SHORTHAND_PROPS.has(p))) return 0;
      if (props.some((p) => AXIS_PROPS.has(p))) return 1;
      const radiusCorners = props.filter((p) => /^border-(?:top|bottom|start|end)-.*-radius$/.test(p));
      if (radiusCorners.length >= 2) return 1;
      const distinctSides = new Set(
        props.map((p) => /^(?:padding|margin|border|scroll-margin|scroll-padding)-(top|right|bottom|left|inline-start|inline-end|block-start|block-end)\b/.exec(p)?.[1] ??
          (/^(top|right|bottom|left)$/.test(p) ? p : undefined)).filter(Boolean),
      );
      if (distinctSides.size >= 2) return 1;
      return 2;
    };
    const candidates = [...new Set(options.usedUtilities)].flatMap(raw => {
      const candidate = resolveNativeCandidate(raw, contract);
      return candidate ? [candidate] : [];
    });
    candidates.sort((a, b) => {
      for (let i = 0; i < Math.max(a.order.length, b.order.length); i++) {
        const diff = (a.order[i] ?? 0) - (b.order[i] ?? 0);
        if (diff) return diff;
      }
      return breadthRank(a.decls) - breadthRank(b.decls) ||
        b.decls.length - a.decls.length ||
        a.base.localeCompare(b.base) ||
        a.selector.localeCompare(b.selector);
    });
    for (const { selector, decls, atRules, state, base } of candidates) {
      const rule = `${selector} {\n${decls.map(d => `  ${d}`).join("\n")}\n}`;
      const destination = state ? stateRules : layoutRules;
      destination.push(wrapAtRules(rule, atRules));
      if (base.replace(/^!|!$/g, "") === "container") {
        for (const [name, defaultWidth] of Object.entries(RESPONSIVE_PREFIXES)) {
          const width = contract.theme?.tokens.get(`breakpoint-${name}`)?.value ?? `${defaultWidth}px`;
          if (!LENGTH.test(width) || !balancedCss(width)) continue;
          const limit = `${selector} { max-width: ${width}${base.includes("!") ? " !important" : ""}; }`;
          destination.push(wrapAtRules(limit, [...atRules, `@media (min-width: ${width})`]));
        }
      }
    }
  } else if (backend === "kiku-native" && options?.usedUtilities) {
    const seen = new Set<string>();
    for (const raw of options.usedUtilities) {
      if (seen.has(raw) || raw.startsWith("k-")) continue;
      seen.add(raw);
      const parts = splitVariantTokens(raw);
      const base = parts[parts.length - 1] ?? raw;
      const variants = parts.slice(0, -1);

      if (base === "divide-y" || base === "divide-x") {
        const classSel = `.${escapeCssIdent(raw)}`;
        const built = buildSelectorForState(classSel, variants, contract);
        const childSel = built.selector
          .split(",")
          .map((s) => `${s.trim()} > :not([hidden]) ~ :not([hidden])`)
          .join(", ");
        const borderProp = base === "divide-y" ? "border-top" : "border-left";
        const rule = `${childSel} {\n  ${borderProp}: 1px solid var(--kiku-divide-color, var(--kiku-border-default, #e4e4e7));\n}`;
        const wrapped = wrapAtRules(rule, built.atRules);
        if (built.hasStateVariant) stateRules.push(wrapped);
        else layoutRules.push(wrapped);
        continue;
      }

      if (base.startsWith("space-y-") || base.startsWith("space-x-")) {
        const isY = base.startsWith("space-y-");
        const val = resolveSpaceDecl(contract, base.slice(8));
        if (val) {
          const classSel = `.${escapeCssIdent(raw)}`;
          const built = buildSelectorForState(classSel, variants, contract);
          const childSel = built.selector
            .split(",")
            .map((s) => `${s.trim()} > :not([hidden]) ~ :not([hidden])`)
            .join(", ");
          const prop = isY ? "margin-top" : "margin-left";
          const rule = `${childSel} {\n  ${prop}: ${val};\n}`;
          const wrapped = wrapAtRules(rule, built.atRules);
          if (built.hasStateVariant) stateRules.push(wrapped);
          else layoutRules.push(wrapped);
        }
        continue;
      }

      const decls = utilityToDecls(base, contract);
      if (decls.length === 0) continue;
      const classSel = `.${escapeCssIdent(raw)}`;
      const built = buildSelectorForState(classSel, variants, contract);
      const rule = `${built.selector} {\n${decls.map((d) => `  ${d}`).join("\n")}\n}`;
      const wrapped = wrapAtRules(rule, built.atRules);
      if (built.hasStateVariant) stateRules.push(wrapped);
      else layoutRules.push(wrapped);
    }
  }

  const combinedRuleText = [
    ...roleBaseRules,
    ...roleVariantRules,
    ...layoutRules,
    ...stateRules,
  ].join("\n");
  const keyframeBlocks: string[] = [];
  if (combinedRuleText.includes("kiku-spin")) {
    keyframeBlocks.push("@keyframes kiku-spin {\n  to { transform: rotate(360deg); }\n}");
  }
  if (combinedRuleText.includes("kiku-pulse")) {
    keyframeBlocks.push("@keyframes kiku-pulse {\n  50% { opacity: 0.5; }\n}");
  }

  if (combinedRuleText.includes("kiku-bounce")) {
    keyframeBlocks.push("@keyframes kiku-bounce { 0%, 100% { transform: translateY(-25%); animation-timing-function: cubic-bezier(0.8, 0, 1, 1); } 50% { transform: none; animation-timing-function: cubic-bezier(0, 0, 0.2, 1); } }");
  }
  if (combinedRuleText.includes("kiku-ping")) {
    keyframeBlocks.push("@keyframes kiku-ping { 75%, 100% { transform: scale(2); opacity: 0; } }");
  }

  const wrapLayerScope = (layerName: string, body: string): string => {
    if (!body.trim()) return `@layer ${layerName} {}`;
    if (scope) return `@layer ${layerName} {\n@scope (${scope}) {\n${body}\n}\n}`;
    return `@layer ${layerName} {\n${body}\n}`;
  };

  const renderStateLayer = (): string => {
    const body = stateRules.join("\n");
    const kf = keyframeBlocks.join("\n");
    if (!body.trim() && !kf) return `@layer kiku.state {}`;
    if (scope) {
      const inner: string[] = [];
      if (body.trim()) inner.push(`@scope (${scope}) {\n${body}\n}`);
      if (kf) inner.push(kf);
      return `@layer kiku.state {\n${inner.join("\n")}\n}`;
    }
    const inner = [body, kf].filter((p) => p.trim().length > 0);
    return `@layer kiku.state {\n${inner.join("\n")}\n}`;
  };

  const typedPropertiesBlock = options?.emitTypedProperties
    ? emitTypedColorProperties(contract)
    : "";

  const nativeThemeDeclarations = nativeParity && contract.theme
    ? [...contract.theme.tokens].filter(([key, token]) => !key.includes("*") && token.value !== "initial")
      .map(([key, token]) => `  --${key}: ${token.value};`).join("\n")
    : "";
  const nativeThemeBlock = nativeThemeDeclarations ? `\n${scope ?? ":root"} {\n${nativeThemeDeclarations}\n}` : "";

  const nativePropertyNames = new Set(
    (nativeParity ? [...roleBaseRules, ...roleVariantRules, ...layoutRules, ...stateRules] : []).flatMap(rule =>
      [...rule.matchAll(/^  (--kiku-(?:(?:grad|ring|transition|translate|scale|skew|shadow|drop-shadow)-[\w-]+|shadow|drop-shadow|leading|blur|brightness|content|(?:divide|space)-[xy]-reverse)):/gm)]
        .map(match => match[1]!)),
  );
  const nativeProperties = [...nativePropertyNames].sort().map(name => `@property ${name} { syntax: "*"; inherits: false; }`);

  const sections: string[] = [
    layerHeader,
    ...(typedPropertiesBlock ? [typedPropertiesBlock] : []),
    ...nativeProperties,
    wrapLayerScope("kiku.reset", "  *, *::before, *::after { box-sizing: border-box; }"),
    `@layer kiku.tokens {\n${emitTokenVariables(contract, scope)}${nativeThemeBlock}\n}`,
    wrapLayerScope("kiku.role.base", roleBaseRules.join("\n")),
    wrapLayerScope("kiku.role.variant", roleVariantRules.join("\n")),
    wrapLayerScope("kiku.layout", layoutRules.join("\n")),
    renderStateLayer(),
  ];

  const rawCss = sections.join("\n\n") + "\n";
  const css = options?.minify ? minifyCss(rawCss) + "\n" : rawCss;
  const gzipBytes = gzipSync(Buffer.from(css, "utf8"), { level: 9 }).length;

  return {
    css,
    backend,
    bytes: Buffer.byteLength(css, "utf8"),
    gzipBytes,
    treeShaken: shouldTreeShake,
    layerOrder: [...LAYER_ORDER],
    emittedRoleRules: roleBaseRules.length + roleVariantRules.length,
    emittedLayoutRules: layoutRules.length,
  };
}

function collectLiterals(expr: ts.Expression): string[] | null {
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return expr.text.split(/\s+/).filter(Boolean);
  }
  if (ts.isArrayLiteralExpression(expr)) {
    const out: string[] = [];
    for (const el of expr.elements) {
      if (!ts.isExpression(el)) return null;
      const sub = collectLiterals(el);
      if (!sub) return null;
      out.push(...sub);
    }
    return out;
  }
  return null;
}

function collectPossibleLiterals(expr: ts.Expression): string[] {
  if (ts.isParenthesizedExpression(expr)) {
    return collectPossibleLiterals(expr.expression);
  }
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return expr.text.split(/\s+/).filter(Boolean);
  }
  if (ts.isTemplateExpression(expr)) {
    const out = expr.head.text.split(/\s+/).filter(Boolean);
    for (const span of expr.templateSpans) {
      out.push(...collectPossibleLiterals(span.expression));
      out.push(...span.literal.text.split(/\s+/).filter(Boolean));
    }
    return out;
  }
  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
      return collectPossibleLiterals(expr.right);
    }
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
      return [...collectPossibleLiterals(expr.left), ...collectPossibleLiterals(expr.right)];
    }
  }
  if (ts.isObjectLiteralExpression(expr)) {
    const out: string[] = [];
    for (const prop of expr.properties) {
      if (ts.isPropertyAssignment(prop)) {
        if (ts.isStringLiteral(prop.name) || ts.isNoSubstitutionTemplateLiteral(prop.name)) {
          out.push(...prop.name.text.split(/\s+/).filter(Boolean));
        } else if (ts.isIdentifier(prop.name)) {
          out.push(prop.name.text);
        }
      }
    }
    return out;
  }
  if (ts.isArrayLiteralExpression(expr)) {
    const out: string[] = [];
    for (const el of expr.elements) {
      if (ts.isExpression(el)) out.push(...collectPossibleLiterals(el));
    }
    return out;
  }
  if (ts.isElementAccessExpression(expr) && ts.isArrayLiteralExpression(expr.expression)) {
    return collectPossibleLiterals(expr.expression);
  }
  if (ts.isConditionalExpression(expr)) {
    return [
      ...collectPossibleLiterals(expr.whenTrue),
      ...collectPossibleLiterals(expr.whenFalse),
    ];
  }
  if (ts.isCallExpression(expr)) {
    if (ts.isPropertyAccessExpression(expr.expression)) {
      const { name, expression } = expr.expression;
      if (name.text === "join" && expr.arguments.length === 1 &&
          ts.isStringLiteral(expr.arguments[0]!) && /^\s+$/.test(expr.arguments[0]!.text)) {
        return collectPossibleLiterals(expression);
      }
      if (name.text === "filter" && expr.arguments.length === 1 &&
          ts.isIdentifier(expr.arguments[0]!) && expr.arguments[0]!.text === "Boolean") {
        return collectPossibleLiterals(expression);
      }
      if (name.text === "trim" && expr.arguments.length === 0) return collectPossibleLiterals(expression);
    }
    if (ts.isIdentifier(expr.expression) && CLASS_HELPERS.has(expr.expression.text)) {
      return expr.arguments.flatMap(collectPossibleLiterals);
    }
    return expr.arguments.flatMap(collectExplicitClassProps);
  }
  return [];
}

const CLASS_HELPERS = new Set(["cn", "clsx", "cx", "twMerge", "classNames", "classnames"]);

function collectExplicitClassProps(expr: ts.Expression): string[] {
  if (!ts.isObjectLiteralExpression(expr)) return [];
  return expr.properties.flatMap(prop => {
    if (!ts.isPropertyAssignment(prop) || (!ts.isIdentifier(prop.name) && !ts.isStringLiteral(prop.name))) return [];
    return prop.name.text === "className" || prop.name.text === "class" ? collectPossibleLiterals(prop.initializer) : [];
  });
}

function unwrapClassExpression(expr: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) ||
      ts.isTypeAssertionExpression(expr) || ts.isSatisfiesExpression(expr) || ts.isNonNullExpression(expr)) {
    expr = expr.expression;
  }
  return expr;
}

function classProp(name: string): boolean {
  return name === "class" || name === "className" || name === "classList" || name === "classes" ||
    /(?:Classes|ClassNames?|Class|_CLASSES|_CLASS_NAMES?|_CLASS)$/.test(name) ||
    /^(?:CLASSES|CLASS_NAMES?|CLASS)$/.test(name);
}

function literalPropertyName(node: ts.Node | undefined): string | undefined {
  if (node && (ts.isIdentifier(node) || ts.isStringLiteralLike(node) || ts.isNumericLiteral(node))) return node.text;
  return undefined;
}

// Track values only from class sinks, following property/index paths back through local bindings.
type ConsumerPath = readonly (string | undefined)[];
type ModuleCollector = {
  exported(name: string, path: ConsumerPath): boolean;
  scan(): void;
};

type CachedTsConfig = {
  readonly options?: ts.CompilerOptions;
  readonly files: readonly string[];
};
type ConfigCache = Map<string, CachedTsConfig>;

function nearestCompilerOptions(dir: string, cache: ConfigCache): CachedTsConfig {
  const cached = cache.get(dir);
  if (cached) return cached;
  const config = resolve(dir, "tsconfig.json");
  let entry: CachedTsConfig = { files: [] };
  if (ts.sys.fileExists(config)) {
    const files = new Set<string>([config]);
    const readFile = (path: string, encoding?: string) => {
      files.add(resolve(path));
      return ts.sys.readFile(path, encoding);
    };
    const read = ts.readConfigFile(config, readFile);
    let options: ts.CompilerOptions | undefined;
    if (!read.error && read.config && typeof read.config === "object") {
      // Only options are needed. Avoid enumerating every source file in each project.
      try {
        const parsed = ts.parseJsonConfigFileContent(read.config, { ...ts.sys, readFile, readDirectory: () => [] }, dir, {}, config);
        if (parsed.errors.every(error => error.code === 18003 || error.code === 18002)) options = parsed.options;
      } catch {
        // TypeScript can throw for invalid config shapes such as references: [null].
      }
    }
    entry = { options, files: [...files] };
  } else if (dirname(dir) !== dir) {
    entry = nearestCompilerOptions(dirname(dir), cache);
  }
  cache.set(dir, entry);
  return entry;
}

function nativeModulePath(base: string, cwd: string): string | undefined {
  const extensions = [".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs", ".cts", ".cjs"];
  const candidates = [base, base.replace(/\.js$/, ".ts"), base.replace(/\.js$/, ".tsx"),
    base.replace(/\.jsx$/, ".tsx"), base.replace(/\.mjs$/, ".mts"), base.replace(/\.cjs$/, ".cts"),
    ...extensions.map(ext => base + ext), ...extensions.map(ext => resolve(base, "index" + ext))];
  for (const candidate of new Set(candidates)) {
    if (!/\.[cm]?[jt]sx?$/.test(candidate) || !ts.sys.fileExists(candidate)) continue;
    const actual = realpathSync(candidate);
    const rel = relative(realpathSync(cwd), actual);
    if (base.split(sep).includes("node_modules") || actual.split(sep).includes("node_modules")) return "external-import";
    if (!isAbsolute(rel) && rel.split(sep).every(part => part !== ".." && part !== "node_modules")) return actual;
  }
}

function resolveNativeImport(spec: string, importer: string, cwd: string, configs: ConfigCache): string {
  if (spec.startsWith(".")) return nativeModulePath(resolve(dirname(importer), spec), cwd) ?? "unfollowed-import";
  const { options } = nearestCompilerOptions(dirname(importer), configs);
  const paths = options?.paths ?? {};
  // TypeScript prefers exact matches, then the wildcard with the longest matching prefix.
  let pattern = Object.hasOwn(paths, spec) ? spec : undefined;
  let capture = "";
  if (!pattern) {
    let longest = -1;
    for (const key of Object.keys(paths)) {
      const star = key.indexOf("*");
      if (star <= longest || spec.length < key.length - 1 ||
          !spec.startsWith(key.slice(0, star)) || !spec.endsWith(key.slice(star + 1))) continue;
      longest = star;
      pattern = key;
      capture = spec.slice(star, spec.length - (key.length - star - 1));
    }
  }
  if (pattern) {
    // The config parser records where inherited paths were declared, even without baseUrl.
    const base = options?.baseUrl ?? options?.pathsBasePath;
    const targets = paths[pattern];
    if (typeof base === "string" && Array.isArray(targets)) {
      for (const target of targets) {
        if (typeof target !== "string") continue;
        const file = nativeModulePath(resolve(base, target.replace("*", () => capture)), cwd);
        if (file) return file;
      }
    }
    return "unfollowed-import";
  }
  if (options?.baseUrl && !isAbsolute(spec)) {
    const file = nativeModulePath(resolve(options.baseUrl, spec), cwd);
    if (file) return file;
  }
  return /^(?:@\/|~\/|#|\/)/.test(spec) ? "unfollowed-import" : "external-import";
}

// Match comment trivia only; an example directive inside a string is ordinary source text.
function dynamicOkLines(sf: ts.SourceFile) {
  const lines = new Set<number>();
  if (!sf.text.includes("kiku-dynamic-ok")) return lines;
  const lineStarts = computeLspLineStarts(sf.text);
  function visit(node: ts.Node) {
    const check = (start: number, end: number) => {
      if (/^\/\/\s*kiku-dynamic-ok\b/.test(sf.text.slice(start, end))) {
        lines.add(offsetToLspLineCol(lineStarts, start).line);
      }
    };
    ts.forEachLeadingCommentRange(sf.text, node.pos, check);
    ts.forEachTrailingCommentRange(sf.text, node.end, check);
    for (const child of node.getChildren(sf)) visit(child);
  }
  visit(sf);
  return lines;
}

function safeRealpath(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return resolve(target);
  }
}

function discoverNativeClasses(sf: ts.SourceFile, contract: CompiledContract, utilities: Set<string>, file: string, cwd: string, configs: ConfigCache) {
  const realCwd = safeRealpath(cwd);
  const unresolved = new Map<string, UnresolvedClass>();
  const acknowledged = new Map<string, UnresolvedClass>();
  const modules = new Map<string, ModuleCollector>();
  const pending: (() => void)[] = [];
  function moduleFor(path: string): ModuleCollector {
    const cached = modules.get(path);
    if (cached) return cached;
    const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
    const mod = createCollector(source, relative(realCwd, path).split(sep).join("/"), false, context);
    modules.set(path, mod);
    return mod;
  }
  const context = { moduleFor, contract, utilities, cwd, configs, pending, unresolved, acknowledged };
  const entry = createCollector(sf, file, true, context);
  modules.set(safeRealpath(resolve(cwd, sf.fileName)), entry);
  entry.scan();
  for (let i = 0; i < pending.length; i++) pending[i]!();
  const sorted = (items: Map<string, UnresolvedClass>) => [...items.values()].sort((a, b) =>
    a.file.localeCompare(b.file) || a.line - b.line || a.reason.localeCompare(b.reason));
  return { unresolved: sorted(unresolved), acknowledged: sorted(acknowledged) };
}

function createCollector(sf: ts.SourceFile, file: string, root: boolean, context: {
  moduleFor(path: string): ModuleCollector;
  contract: CompiledContract;
  utilities: Set<string>;
  cwd: string;
  configs: ConfigCache;
  pending: (() => void)[];
  unresolved: Map<string, UnresolvedClass>;
  acknowledged: Map<string, UnresolvedClass>;
}): ModuleCollector {
  const { moduleFor, contract, utilities, cwd, configs, pending, unresolved, acknowledged } = context;
  let okLines: Set<number> | undefined;
  let lineStarts: number[] | undefined;
  function record(node: ts.Node, reason: UnresolvedClass["reason"]) {
    lineStarts ??= computeLspLineStarts(sf.text);
    const line = offsetToLspLineCol(lineStarts, node.getStart(sf)).line;
    okLines ??= dynamicOkLines(sf);
    const target = okLines.has(line) || okLines.has(line - 1) ? acknowledged : unresolved;
    target.set(JSON.stringify([file, line, reason]), { file, line, reason });
  }
  const add = (value: string) => {
    for (const token of value.split(/\s+/)) if (token) utilities.add(token);
  };
  let checker: ts.TypeChecker | undefined;
  function symbol(node: ts.Identifier) {
    checker ??= ts.createProgram([sf.fileName], { allowJs: true, noResolve: true, noLib: true, types: [] }, {
      getSourceFile: name => name === sf.fileName ? sf : undefined,
      getDefaultLibFileName: () => "",
      writeFile: () => {},
      getCurrentDirectory: () => "",
      getDirectories: () => [],
      fileExists: name => name === sf.fileName,
      readFile: () => undefined,
      getCanonicalFileName: name => name,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => "\n",
    }).getTypeChecker();
    return ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
  }

  type Key = string | undefined; // undefined means any runtime key/index
  const MAX_PATH_DEPTH = 8;
  const MAX_PATHS_PER_SYMBOL = 32;
  const visited = new Map<ts.Node, Set<string>>();
  const visitedSymbols = new Map<ts.Symbol, Set<string>>();
  const activeSymbols = new Set<ts.Symbol>();
  const cyclicPathsBySymbol = new Map<ts.Symbol, Set<string>>();
  const mutations = new Map<ts.Symbol, ts.CallExpression[]>();
  const diagnosedWrites = new Set<ts.Expression>();
  const pathKey = (path: readonly Key[]) => path.map(k => (k === undefined ? "*" : JSON.stringify(k))).join(".");
  const writes: ts.BinaryExpression[] = [];
  type Write = { node: ts.BinaryExpression; keys: Key[] };
  let writesBySymbol: Map<ts.Symbol, Write[]> | undefined;
  function indexWrites() {
    const index = new Map<ts.Symbol, Write[]>();
    for (const node of writes) {
      const keys: Key[] = [];
      let target = unwrapClassExpression(node.left);
      while (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) {
        if (ts.isPropertyAccessExpression(target)) keys.unshift(target.name.text);
        else {
          const key = unwrapClassExpression(target.argumentExpression);
          keys.unshift(ts.isStringLiteralLike(key) || ts.isNumericLiteral(key) ? key.text : undefined);
        }
        target = unwrapClassExpression(target.expression);
      }
      if (!ts.isIdentifier(target)) continue;
      const ref = symbol(target);
      if (!ref) continue;
      const entries = index.get(ref) ?? [];
      entries.push({ node, keys });
      index.set(ref, entries);
    }
    return index;
  }

  // Only certify literal data and immutable local aliases on the right of a property write.
  function staticValue(expr: ts.Expression, active = new Set<ts.Symbol>()): boolean {
    expr = unwrapClassExpression(expr);
    if (ts.isLiteralExpression(expr) || expr.kind === ts.SyntaxKind.TrueKeyword ||
        expr.kind === ts.SyntaxKind.FalseKeyword || expr.kind === ts.SyntaxKind.NullKeyword) return true;
    if (ts.isConditionalExpression(expr)) return staticValue(expr.whenTrue, active) && staticValue(expr.whenFalse, active);
    if (ts.isArrayLiteralExpression(expr)) return expr.elements.every(el => staticValue(el, active));
    if (ts.isObjectLiteralExpression(expr)) return expr.properties.every(prop =>
      ts.isPropertyAssignment(prop) && literalPropertyName(prop.name) !== undefined && staticValue(prop.initializer, active));
    if (!ts.isIdentifier(expr)) return false;
    const ref = symbol(expr);
    const decl = ref?.valueDeclaration;
    if (!ref || active.has(ref) || !decl || !ts.isVariableDeclaration(decl) || !decl.initializer ||
        !(decl.parent.flags & ts.NodeFlags.Const)) return false;
    active.add(ref);
    const result = staticValue(decl.initializer, active);
    active.delete(ref);
    return result;
  }
  const sinks: (() => void)[] = [];
  const helperAliases = new Map<string, string>();
  const helper = (expr: ts.Expression): string | undefined => {
    if (!ts.isIdentifier(expr)) return undefined;
    return helperAliases.get(expr.text) ?? (CLASS_HELPERS.has(expr.text) || expr.text === "cva" ? expr.text : undefined);
  };

  function collect(expr: ts.Expression, path: readonly Key[] = []): void {
    if (path.length > MAX_PATH_DEPTH) return record(expr, "depth-cap");
    expr = unwrapClassExpression(expr);
    const key = pathKey(path);
    let seen = visited.get(expr);
    if (seen?.has(key)) return;
    if (!seen) {
      seen = new Set();
      visited.set(expr, seen);
    }
    seen.add(key);
    follow(expr, path);
  }

  function visitReturns(fn: ts.FunctionLikeDeclaration, visitValue: (expr: ts.Expression) => void) {
    if (!fn.body) return;
    if (!ts.isBlock(fn.body)) {
      visitValue(fn.body);
      return;
    }
    const walk = (node: ts.Node) => {
      if (ts.isReturnStatement(node)) {
        if (node.expression) visitValue(node.expression);
      } else if (!ts.isFunctionLike(node)) {
        ts.forEachChild(node, walk);
      }
    };
    walk(fn.body);
  }

  function collectReturns(fn: ts.FunctionLikeDeclaration, path: readonly Key[]) {
    visitReturns(fn, value => collect(value, path));
  }

  function collectBinding(binding: ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement, path: readonly Key[]) {
    if (binding.initializer) collect(binding.initializer, path);
    if (ts.isBindingElement(binding)) {
      if (binding.dotDotDotToken) return;
      const pattern = binding.parent;
      const key = ts.isArrayBindingPattern(pattern)
        ? String(pattern.elements.indexOf(binding))
        : literalPropertyName(binding.propertyName ?? binding.name);
      collectBinding(pattern.parent, [key, ...path]);
    } else if (ts.isParameter(binding)) {
      // An inline array callback's item comes from the receiver, even when destructured.
      const fn = binding.parent;
      const call = fn.parent;
      if (fn.parameters[0] === binding && ts.isCallExpression(call) && call.arguments[0] === fn &&
          ts.isPropertyAccessExpression(call.expression) &&
          /^(?:map|flatMap|filter|find|forEach|some|every)$/.test(call.expression.name.text)) {
        collect(call.expression.expression, [undefined, ...path]);
      }
    }
  }

  function collectCva(call: ts.CallExpression) {
    const [base, config] = call.arguments;
    if (base) collect(base);
    if (!config) return;
    collect(config, ["variants", undefined, undefined]);
    for (const key of ["class", "className"]) collect(config, ["compoundVariants", undefined, key]);
  }

  function startsWithClassSpace(expr: ts.Expression): boolean {
    expr = unwrapClassExpression(expr);
    if (ts.isStringLiteralLike(expr)) return /^\s/.test(expr.text);
    if (ts.isTemplateExpression(expr)) return /^\s/.test(expr.head.text);
    return ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken && startsWithClassSpace(expr.left);
  }

  function endsWithClassSpace(expr: ts.Expression): boolean {
    expr = unwrapClassExpression(expr);
    if (ts.isStringLiteralLike(expr)) return /\s$/.test(expr.text);
    if (ts.isTemplateExpression(expr)) return /\s$/.test(expr.templateSpans.at(-1)?.literal.text ?? "");
    return ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken && endsWithClassSpace(expr.right);
  }

  function followImport(decl: ts.ImportSpecifier | ts.ImportClause | ts.NamespaceImport, use: ts.Expression, path: ConsumerPath) {
    const clause = ts.isImportClause(decl) ? decl : ts.isNamespaceImport(decl) ? decl.parent : decl.parent.parent;
    const specifier = clause.parent.moduleSpecifier;
    if (clause.isTypeOnly || (ts.isImportSpecifier(decl) && decl.isTypeOnly) || !ts.isStringLiteral(specifier)) return;
    const spec = specifier.text;
    if (/\.(?:css|scss|sass|less|styl)(?:[?#].*)?$/i.test(spec)) return;
    const resolved = resolveNativeImport(spec, resolve(cwd, sf.fileName), cwd, configs);
    if (resolved === "external-import" || resolved === "unfollowed-import") return record(use, resolved);
    const namespace = ts.isNamespaceImport(decl);
    const name = namespace ? path[0] : ts.isImportSpecifier(decl) ? (decl.propertyName ?? decl.name).text : "default";
    if (!name || !moduleFor(resolved).exported(name, namespace ? path.slice(1) : path)) record(use, "unfollowed-import");
  }

  function follow(expr: ts.Expression, path: readonly Key[]): void {
    const [key, ...rest] = path;
    if (ts.isIdentifier(expr)) {
      const ref = symbol(expr);
      if (!ref) return;
      for (const decl of ref.declarations ?? []) {
        if (ts.isImportClause(decl) || ts.isImportSpecifier(decl) || ts.isNamespaceImport(decl)) {
          followImport(decl, expr, path);
          return;
        }
      }
      const key = pathKey(path);
      let seen = visitedSymbols.get(ref);
      if (seen?.has(key)) return;
      const isCyclic = activeSymbols.has(ref);
      if (isCyclic) {
        let cyclicSeen = cyclicPathsBySymbol.get(ref);
        const limit = MAX_PATHS_PER_SYMBOL - (key !== "" && !cyclicSeen?.has("") ? 1 : 0);
        if (cyclicSeen && cyclicSeen.size >= limit) return record(expr, "cyclic-cap");
        if (!cyclicSeen) {
          cyclicSeen = new Set();
          cyclicPathsBySymbol.set(ref, cyclicSeen);
        }
        cyclicSeen.add(key);
      }
      if (!seen) {
        seen = new Set();
        visitedSymbols.set(ref, seen);
      }
      seen.add(key);

      const expand = () => {
        activeSymbols.add(ref);
        try {
          for (const decl of ref.declarations ?? []) {
            if (ts.isFunctionDeclaration(decl)) collectReturns(decl, path);
            else if (ts.isVariableDeclaration(decl) || ts.isParameter(decl) || ts.isBindingElement(decl)) collectBinding(decl, path);
          }
          for (const call of mutations.get(ref) ?? []) {
            for (const arg of call.arguments) collect(ts.isSpreadElement(arg) ? arg.expression : arg, ts.isSpreadElement(arg) ? path : path.slice(1));
          }
          if (writes.length) {
            writesBySymbol ??= indexWrites();
            for (const { node, keys } of writesBySymbol.get(ref) ?? []) {
              if (!keys.length) {
                collect(node.right, path);
                continue;
              }
              if (keys.some((k, i) => i < path.length && k !== undefined && path[i] !== undefined && k !== path[i])) continue;
              if (keys.includes(undefined) || node.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
                  (path.length >= keys.length && !staticValue(node.right))) {
                record(node, "dynamic-property-write");
                diagnosedWrites.add(unwrapClassExpression(node.right));
              }
              if (keys.length <= path.length) collect(node.right, path.slice(keys.length));
              else if (keys.length === path.length + 1 && keys.at(-1) !== undefined) add(keys.at(-1)!);
            }
          }
        } finally {
          activeSymbols.delete(ref);
        }
      };

      if (isCyclic) {
        // Defer recursive back-edges in BFS order so all shallow keys (depth 1) run before deeper cyclic paths.
        pending.push(expand);
      } else {
        expand();
      }
    } else if (ts.isStringLiteralLike(expr) && !path.length) {
      add(expr.text);
    } else if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
      collectReturns(expr, path);
    } else if (ts.isTaggedTemplateExpression(expr)) {
      collect(expr.template, path);
    } else if (ts.isTemplateExpression(expr) && !path.length) {
      // Keep complete tokens; a dynamic fragment like bg-${color}-500 is not a literal class.
      add(expr.head.text.replace(/\S+$/, ""));
      let preceding = expr.head.text;
      for (const [i, span] of expr.templateSpans.entries()) {
        const following = span.literal.text;
        if ((i === 0 && !preceding || /\s$/.test(preceding)) && (ts.isTemplateTail(span.literal) && !following || /^\s/.test(following))) collect(span.expression);
        else record(expr, "dynamic-fragment");
        const complete = following.replace(/^\S+/, "");
        add(ts.isTemplateTail(span.literal) ? complete : complete.replace(/\S+$/, ""));
        preceding = following;
      }
    } else if (ts.isConditionalExpression(expr)) {
      collect(expr.whenTrue, path);
      collect(expr.whenFalse, path);
    } else if (ts.isBinaryExpression(expr)) {
      const op = expr.operatorToken.kind;
      if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
        collect(expr.left, path);
        collect(expr.right, path);
      } else if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.EqualsToken) {
        collect(expr.right, path);
      } else if (!path.length && op === ts.SyntaxKind.PlusToken) {
        const left = unwrapClassExpression(expr.left);
        const right = unwrapClassExpression(expr.right);
        if (ts.isStringLiteralLike(left) && ts.isStringLiteralLike(right)) add(left.text + right.text);
        else if (endsWithClassSpace(left) || startsWithClassSpace(right)) {
          collect(left);
          collect(right);
        } else record(expr, "dynamic-fragment");
      }
    } else if (ts.isPropertyAccessExpression(expr)) {
      collect(expr.expression, [expr.name.text, ...path]);
    } else if (ts.isElementAccessExpression(expr)) {
      const index = unwrapClassExpression(expr.argumentExpression);
      collect(expr.expression, [ts.isIdentifier(index) ? undefined : literalPropertyName(index), ...path]);
    } else if (ts.isArrayLiteralExpression(expr)) {
      for (const [i, el] of expr.elements.entries()) {
        if (ts.isSpreadElement(el)) collect(el.expression, path.length ? [undefined, ...rest] : path);
        else if (!path.length || key === undefined || key === String(i)) collect(el, rest);
      }
    } else if (ts.isObjectLiteralExpression(expr)) {
      for (const prop of expr.properties) {
        const name = literalPropertyName(prop.name);
        if (ts.isSpreadAssignment(prop)) collect(prop.expression, path);
        else if (path.length && (key === undefined || key === name)) {
          if (ts.isPropertyAssignment(prop)) collect(prop.initializer, rest);
          else if (ts.isShorthandPropertyAssignment(prop)) collect(prop.name, rest);
        } else if (!path.length && (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) && name) {
          // clsx object shorthand uses its keys, not its conditions or metadata values.
          add(name);
        }
      }
    } else if (ts.isCallExpression(expr)) {
      const callee = unwrapClassExpression(expr.expression);
      const kind = helper(callee);
      if (ts.isIdentifier(callee) && callee.text === "kiku") {
        for (const arg of expr.arguments.slice(2)) collect(arg);
      } else if (kind === "cva") collectCva(expr);
      else if (kind) {
        for (const arg of expr.arguments) collect(ts.isSpreadElement(arg) ? arg.expression : arg, path);
      } else if ((ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee)) &&
          ["useMemo", "useCallback"].includes(ts.isIdentifier(callee) ? callee.text : callee.name.text) &&
          expr.arguments[0] && (ts.isFunctionExpression(expr.arguments[0]) || ts.isArrowFunction(expr.arguments[0]))) {
        collectReturns(expr.arguments[0], path);
      } else if (ts.isIdentifier(callee)) {
        const declarations = symbol(callee)?.declarations ?? [];
        let handled = false;
        for (const decl of declarations) {
          if (ts.isImportClause(decl) || ts.isImportSpecifier(decl)) followImport(decl, expr, path);
          else if (ts.isFunctionDeclaration(decl) && decl.body) collectReturns(decl, path);
          else if (ts.isVariableDeclaration(decl) && decl.initializer &&
              (ts.isFunctionExpression(decl.initializer) || ts.isArrowFunction(decl.initializer) ||
              (ts.isCallExpression(decl.initializer) && ["cva", "useCallback"].includes(decl.initializer.expression.getText(sf))))) collect(decl.initializer, path);
          else if (!ts.isParameter(decl) && !ts.isBindingElement(decl)) continue;
          handled = true;
        }
        if (!handled && !diagnosedWrites.has(expr)) record(expr, "opaque-call");
      } else if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text;
        if (method === "assign" && ts.isIdentifier(callee.expression) && callee.expression.text === "Object") {
          for (const arg of expr.arguments) collect(arg, path);
          return;
        }
        if (method === "join" && expr.arguments[0] && ts.isStringLiteralLike(expr.arguments[0]) &&
            /^\s+$/.test(expr.arguments[0].text)) collect(callee.expression, path);
        else if (method === "trim" || method === "filter") collect(callee.expression, path);
        else if (method === "find" || method === "at") collect(callee.expression, [undefined, ...path]);
        else if ((method === "map" || method === "flatMap") && expr.arguments[0] &&
            (ts.isArrowFunction(expr.arguments[0]) || ts.isFunctionExpression(expr.arguments[0]))) {
          collectReturns(expr.arguments[0], path.length ? rest : path);
        } else if (/^(?:replace(?:All)?|slice|concat|pad(?:Start|End)|substring|substr|to(?:Locale)?(?:Lower|Upper)Case|repeat|split|trim(?:Start|End)|normalize|charAt|join)$/.test(method)) {
          record(expr, "dynamic-fragment");
        } else if (ts.isIdentifier(callee.expression) && symbol(callee.expression)?.declarations?.some(ts.isNamespaceImport)) {
          collect(callee, path);
        } else if (!diagnosedWrites.has(expr)) record(expr, "opaque-call");
      } else if (ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)) {
        collectReturns(callee, path);
      } else if (!diagnosedWrites.has(expr)) record(expr, "opaque-call");
    }
  }

  // Some modules export a style helper without calling it locally. Named variant
  // providers must return utility literals, never variant labels or other data.
  function exportedVariants(fn: ts.FunctionDeclaration) {
    const name = fn.name?.text;
    if (!name || !/(?:ClassNames?|Classes|Variants)$/.test(name)) return;
    const values: string[][] = [];
    const gather = (expr: ts.Expression) => {
      const value = unwrapClassExpression(expr);
      if (ts.isConditionalExpression(value)) {
        gather(value.whenTrue);
        gather(value.whenFalse);
      } else {
        values.push(ts.isStringLiteralLike(value) ? value.text.trim().split(/\s+/).filter(Boolean) : []);
      }
    };
    visitReturns(fn, gather);
    addValidatedUtilityLists(values);
  }

  function addValidatedUtilityLists(values: readonly string[][]) {
    const tokens = values.flat();
    if (tokens.length && values.every(value => value.length > 0) &&
        tokens.some(token => /[-:[\]]/.test(token)) &&
        tokens.every(token => resolveNativeCandidate(token, contract))) {
      for (const token of tokens) utilities.add(token);
    }
  }

  // Cross-module class maps may be consumed through aliases the file-local binder cannot
  // resolve. Only accept exported, typed string maps whose complete values resolve as utilities.
  function exportedUtilityMap(node: ts.VariableDeclaration): void {
    if (!node.type || !ts.isTypeReferenceNode(node.type) || !ts.isIdentifier(node.type.typeName) ||
        node.type.typeName.text !== "Record" || node.type.typeArguments?.[1]?.kind !== ts.SyntaxKind.StringKeyword ||
        !ts.isVariableStatement(node.parent.parent) ||
        !node.parent.parent.modifiers?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword) || !node.initializer) return;
    const init = unwrapClassExpression(node.initializer);
    if (!ts.isObjectLiteralExpression(init)) return;
    const values = init.properties.map(prop => ts.isPropertyAssignment(prop) && ts.isStringLiteralLike(prop.initializer)
      ? prop.initializer.text.trim().split(/\s+/).filter(Boolean) : []);
    addValidatedUtilityLists(values);
  }

  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node)) {
      const bindings = node.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const spec of bindings.elements) {
          const name = spec.propertyName?.text;
          if (name && (CLASS_HELPERS.has(name) || name === "cva")) helperAliases.set(spec.name.text, name);
        }
      }
      const name = node.importClause?.name;
      if (name && ts.isStringLiteral(node.moduleSpecifier) && CLASS_HELPERS.has(node.moduleSpecifier.text)) {
        helperAliases.set(name.text, node.moduleSpecifier.text);
      }
    } else if (ts.isFunctionDeclaration(node) && node.modifiers?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword)) {
      if (root) exportedVariants(node);
    } else if (ts.isExportDeclaration(node) && !node.moduleSpecifier && node.exportClause && ts.isNamedExports(node.exportClause)) {
      for (const spec of node.exportClause.elements) {
        const name = spec.propertyName ?? spec.name;
        if (!ts.isIdentifier(name) || !/(?:ClassNames?|Classes|Variants)$/.test(name.text)) continue;
        sinks.push(() => {
          symbol(name); // initialize the file-local binder
          for (const decl of checker?.getExportSpecifierLocalTargetSymbol(spec)?.declarations ?? []) {
            if (ts.isFunctionDeclaration(decl)) exportedVariants(decl);
          }
        });
      }
    } else if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression)) sinks.push(() => {
        if (helper(node.expression)) collect(node);
        else if (ts.isIdentifier(node.expression) && node.expression.text === "kiku") {
          for (const extra of node.arguments.slice(2)) collect(extra);
        }
      });
      else if (ts.isPropertyAccessExpression(node.expression)) {
        const { expression: receiver, name } = node.expression;
        if (ts.isIdentifier(receiver) && (name.text === "push" || name.text === "unshift")) {
          const ref = symbol(receiver);
          if (ref) {
            const calls = mutations.get(ref) ?? [];
            calls.push(node);
            mutations.set(ref, calls);
          }
        }
        if (ts.isPropertyAccessExpression(receiver) && receiver.name.text === "classList") {
          const count = name.text === "toggle" ? 1 : name.text === "replace" ? 2 :
            name.text === "add" || name.text === "remove" ? node.arguments.length : 0;
          for (const arg of node.arguments.slice(0, count)) sinks.push(() => collect(arg));
        }
      }
    } else if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && classProp(node.name.text)) {
      const init = node.initializer;
      if (init && ts.isStringLiteral(init)) { if (root) add(init.text); }
      else if (init && ts.isJsxExpression(init) && init.expression) {
        const expr = init.expression;
        sinks.push(() => collect(expr));
      }
    } else if (ts.isPropertyAssignment(node) && classProp(literalPropertyName(node.name) ?? "")) {
      sinks.push(() => collect(node.initializer));
    } else if (ts.isVariableDeclaration(node) && node.initializer) {
      const init = node.initializer;
      const name = node.name;
      if (ts.isIdentifier(name) && classProp(name.text)) sinks.push(() => {
        // Naming-based maps use their values; clsx's boolean tables use their keys.
        const value = unwrapClassExpression(init);
        const valueMap = ts.isObjectLiteralExpression(value) && (!value.properties.length ||
          value.properties.some(prop => ts.isPropertyAssignment(prop) && ts.isStringLiteralLike(unwrapClassExpression(prop.initializer))));
        collect(name, valueMap ? [undefined] : []);
      });
      if (root) exportedUtilityMap(node);
    } else if (ts.isBinaryExpression(node) && (node.operatorToken.kind === ts.SyntaxKind.EqualsToken ||
        (node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken && startsWithClassSpace(node.right)))) {
      writes.push(node);
      if (ts.isPropertyAccessExpression(node.left) && classProp(node.left.name.text)) sinks.push(() => collect(node.right));
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment && !ts.isIdentifier(node.left)) {
      writes.push(node);
    } else if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      // HTML-returning renderers also carry explicit class attributes in markup literals.
      for (const tag of node.text.matchAll(/<[a-z][\w-]*(\s+(?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi)) {
        const attrs = /\s+([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|[^\s>]+))?/g;
        for (const attr of tag[1]!.matchAll(attrs)) {
          if (root && attr[1] === "class") add(attr[2] ?? attr[3] ?? "");
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return {
    scan() { for (const sink of sinks) sink(); },
    exported(name, path) {
      for (const stmt of sf.statements) {
        if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier && !stmt.isTypeOnly &&
            stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
          const spec = stmt.exportClause.elements.find(spec => !spec.isTypeOnly && spec.name.text === name);
          if (spec) {
            const local = spec.propertyName ?? spec.name;
            if (!ts.isIdentifier(local)) continue;
            symbol(local);
            for (const decl of checker?.getExportSpecifierLocalTargetSymbol(spec)?.declarations ?? []) {
              if (ts.isFunctionDeclaration(decl)) { collectReturns(decl, path); return true; }
              if (ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name)) { collect(decl.name, path); return true; }
            }
          }
        }
        if (name === "default" && ts.isExportAssignment(stmt)) { collect(stmt.expression, path); return true; }
        if (!ts.canHaveModifiers(stmt) || !ts.getModifiers(stmt)?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword)) continue;
        if (ts.isFunctionDeclaration(stmt) && (stmt.modifiers?.some(mod => mod.kind === ts.SyntaxKind.DefaultKeyword) ? name === "default" : stmt.name?.text === name)) {
          collectReturns(stmt, path);
          return true;
        }
        if (ts.isVariableStatement(stmt)) for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && decl.name.text === name) { collect(decl.name, path); return true; }
        }
      }
      return false;
    },
  };
}

export function collectNativeModuleFiles(dir: string): string[] {
  return ts.sys.readDirectory(dir, [".ts", ".js", ".mts", ".mjs", ".cts", ".cjs"], [
    "**/.*", "**/node_modules/**", "**/*.d.ts", "**/*.d.mts", "**/*.d.cts",
    "**/*.test.*", "**/*.spec.*", "**/__tests__/**",
  ]);
}

interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export function transformSource(
  code: string,
  filePath: string,
  contract: CompiledContract,
  options?: { devInstrumentation?: boolean; cwd?: string; discoverClassHelpers?: boolean }
): TransformResult {
  return transformWithConfigs(code, filePath, contract, options, new Map());
}

function transformWithConfigs(
  code: string, filePath: string, contract: CompiledContract,
  options: Parameters<typeof transformSource>[3], configs: ConfigCache,
): TransformResult {
  if (isTemplateFile(filePath)) {
    const parsed = parseTemplateFile(code, filePath);
    return {
      code,
      staticFolds: 0,
      dynamicLookups: 0,
      instrumentedElements: 0,
      usedUtilities: parsed.allUtilities,
      usedElements: parsed.usedElements,
    };
  }

  const sf = ts.createSourceFile(
    filePath,
    code,
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith(".tsx") || filePath.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const transformLineStarts = computeLspLineStarts(code);

  let rawRel = options?.cwd ? relative(options.cwd, filePath) || filePath : filePath;
  if (options?.cwd && (rawRel === ".." || rawRel.startsWith(".." + sep) || isAbsolute(rawRel))) {
    const alt = relative(safeRealpath(options.cwd), safeRealpath(filePath));
    if (alt && alt !== ".." && !alt.startsWith(".." + sep) && !isAbsolute(alt)) rawRel = alt;
  }
  const relFile = rawRel.replaceAll("\\", "/");
  const devInstrumentation = Boolean(options?.devInstrumentation);

  const edits: TextEdit[] = [];
  const usedUtilities = new Set<string>();
  const usedElements = new Set<string>();
  let staticFolds = 0;
  let dynamicLookups = 0;
  let instrumentedElements = 0;
  let hasLookupImport = false;
  let kikuImportDecl: ts.ImportDeclaration | null = null;

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && stmt.importClause?.namedBindings && ts.isNamedImports(stmt.importClause.namedBindings)) {
      for (const el of stmt.importClause.namedBindings.elements) {
        if (el.name.text === "__kikuLookup") hasLookupImport = true;
        if (el.name.text === "kiku") kikuImportDecl = stmt;
      }
    }
  }

  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(sf).toLowerCase();
      if (tag.includes("-")) usedElements.add(tag);
    }

    // 1. Collect class utilities and transform kiku(...) calls
    if (!options?.discoverClassHelpers && ts.isJsxAttribute(node) && ts.isIdentifier(node.name)) {
      const attrName = node.name.text;
      if ((attrName === "className" || attrName === "class" || attrName === "classList") && node.initializer) {
        if (ts.isStringLiteral(node.initializer)) {
          for (const cls of node.initializer.text.split(/\s+/).filter(Boolean)) {
            usedUtilities.add(cls);
          }
        } else if (ts.isJsxExpression(node.initializer) && node.initializer.expression) {
          const expr = node.initializer.expression;
          if (!ts.isCallExpression(expr) || !ts.isIdentifier(expr.expression) || expr.expression.text !== "kiku") {
            for (const cls of collectPossibleLiterals(expr)) {
              usedUtilities.add(cls);
            }
          }
        }
      }
    }

    // 2. Transform kiku(...) calls anywhere
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "kiku") {
      const roleArg = node.arguments[0];
      const variantArg = node.arguments[1];
      const extraArgs = node.arguments.slice(2);

      // Do not change argument positions for tuple-spread calls.
      if (!roleArg || node.arguments.some(ts.isSpreadElement)) {
        ts.forEachChild(node, visit);
        return;
      }
      let canStaticFold = ts.isStringLiteral(roleArg);
      const roleName = roleArg && ts.isStringLiteral(roleArg) ? roleArg.text : "";
      if (roleName) {
        usedUtilities.add(`k-${roleName}`);
      } else if (roleArg) {
        for (const possibleRole of collectPossibleLiterals(roleArg)) {
          if (Object.hasOwn(contract.roles, possibleRole)) usedUtilities.add(`k-${possibleRole}`);
        }
      }

      const staticVariants: Record<string, string> = Object.create(null);
      if (variantArg) {
        if (ts.isIdentifier(variantArg) && variantArg.text === "undefined") {
          // treat explicit undefined same as omitted variants so defaultVariants still fold
        } else if (ts.isObjectLiteralExpression(variantArg)) {
          for (const prop of variantArg.properties) {
            if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && ts.isStringLiteral(prop.initializer)) {
              staticVariants[prop.name.text] = prop.initializer.text;
            } else {
              canStaticFold = false;
            }
          }
        } else {
          canStaticFold = false;
        }
      }

      const staticExtras: string[] = [];
      for (const extra of extraArgs) {
        const lits = collectLiterals(extra);
        if (lits) {
          staticExtras.push(...lits);
          for (const c of lits) usedUtilities.add(c);
        } else {
          canStaticFold = false;
          for (const c of collectPossibleLiterals(extra)) usedUtilities.add(c);
        }
      }

      const recipe = Object.hasOwn(contract.roles, roleName) ? contract.roles[roleName] : undefined;
      const defaults = recipe ? recipe.defaultVariants ?? {} : stockRoleDefaults(roleName) ?? {};
      if (canStaticFold) {
        const roleClasses = __kikuLookup(roleName, staticVariants, { defaultVariants: defaults });
        for (const cls of roleClasses.split(" ")) usedUtilities.add(cls);
        const classes = [roleClasses, ...staticExtras];
        edits.push({
          start: node.getStart(sf),
          end: node.getEnd(),
          text: JSON.stringify(classes.join(" ").trim()),
        });
        staticFolds++;
        return;
      } else {
        // Computed names preserve ordinary own keys (including "__proto__") in the emitted object.
        const variantObject = (variants: Readonly<Record<string, string | undefined>>) =>
          `{${Object.entries(variants).map(([axis, value]) => `[${JSON.stringify(axis)}]:${JSON.stringify(value)}`).join(",")}}`;
        const lookupDefaults = ts.isStringLiteral(roleArg)
          ? `{defaultVariants:${variantObject(defaults)}}`
          : `{defaultsByRole:{${Object.entries(contract.roles).map(([name, role]) =>
              `[${JSON.stringify(name)}]:${variantObject(role.defaultVariants ?? {})}`).join(",")}}}`;
        const at = (variantArg ?? roleArg).getEnd();
        edits.push({
          start: at,
          end: at,
          text: `${variantArg ? "" : ", undefined"}, ${lookupDefaults}`,
        });
        edits.push({
          start: node.expression.getStart(sf),
          end: node.expression.getEnd(),
          text: "__kikuLookup",
        });
        dynamicLookups++;
      }
    }

    // 3. Dev-only AST instrumentation: data-kiku-src="rel/path:line" (intrinsic HTML elements only; never React.Fragment/Providers)
    if (devInstrumentation && (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))) {
      const rawTag = node.tagName.getText(sf);
      const isIntrinsicHtmlTag =
        /^[a-z][a-z0-9-]*$/.test(rawTag) &&
        rawTag !== "html" &&
        rawTag !== "head" &&
        rawTag !== "meta" &&
        rawTag !== "title" &&
        rawTag !== "link" &&
        rawTag !== "script" &&
        rawTag !== "style";
      if (isIntrinsicHtmlTag) {
        let alreadyHasSrc = false;
        for (const prop of node.attributes.properties) {
          if (ts.isJsxAttribute(prop) && ts.isIdentifier(prop.name) && prop.name.text === "data-kiku-src") {
            alreadyHasSrc = true;
            break;
          }
        }
        if (!alreadyHasSrc) {
          const line = offsetToLspLineCol(transformLineStarts, node.getStart(sf)).line;
          const insertPos = node.tagName.getEnd();
          edits.push({
            start: insertPos,
            end: insertPos,
            text: ` data-kiku-src="${relFile}:${line}"`,
          });
          instrumentedElements++;
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);
  const diagnostics = options?.discoverClassHelpers ? discoverNativeClasses(sf, contract, usedUtilities, relFile, options.cwd ?? process.cwd(), configs) : undefined;

  // Inject __kikuLookup import only when dynamic lookups exist
  if (dynamicLookups > 0 && !hasLookupImport) {
    if (
      kikuImportDecl?.importClause?.namedBindings &&
      ts.isNamedImports(kikuImportDecl.importClause.namedBindings)
    ) {
      const elements = kikuImportDecl.importClause.namedBindings.elements;
      const last = elements[elements.length - 1];
      if (last) {
        edits.push({
          start: last.getEnd(),
          end: last.getEnd(),
          text: ", __kikuLookup",
        });
      }
    } else {
      edits.push({
        start: 0,
        end: 0,
        text: 'import { __kikuLookup } from "@sakimyto/kiku/ui";' + (code.includes("\r\n") ? "\r\n" : "\n"),
      });
    }
  }

  // Apply non-overlapping edits from end to start
  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let output = code;
  for (const edit of edits) {
    output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);
  }

  const configFiles = new Set<string>();
  for (const entry of configs.values()) {
    for (const file of entry.files) configFiles.add(file);
  }

  return {
    code: output,
    ...(diagnostics?.unresolved.length ? { unresolved: diagnostics.unresolved } : {}),
    ...(diagnostics?.acknowledged.length ? { acknowledged: diagnostics.acknowledged } : {}),
    ...(configFiles.size ? { configFiles: [...configFiles] } : {}),
    staticFolds,
    dynamicLookups,
    instrumentedElements,
    usedUtilities: Array.from(usedUtilities),
    usedElements: Array.from(usedElements),
  };
}

export type SourceCompilation = Omit<TransformResult, "code">;

/** Transform files in memory and aggregate the metadata used to emit contract CSS. */
export function compileSourceFiles(
  files: readonly string[],
  contract: CompiledContract,
  options?: Parameters<typeof transformSource>[3],
): SourceCompilation {
  const usedUtilities = new Set<string>();
  const usedElements = new Set<string>();
  let staticFolds = 0;
  let dynamicLookups = 0;
  let instrumentedElements = 0;
  const unresolved = new Map<string, UnresolvedClass>();
  const acknowledged = new Map<string, UnresolvedClass>();
  const configs: ConfigCache = new Map();
  for (const path of files) {
    const result = transformWithConfigs(readFileSync(path, "utf8"), path, contract, options, configs);
    for (const issue of result.unresolved ?? []) unresolved.set(JSON.stringify(issue), issue);
    for (const issue of result.acknowledged ?? []) acknowledged.set(JSON.stringify(issue), issue);
    staticFolds += result.staticFolds;
    dynamicLookups += result.dynamicLookups;
    instrumentedElements += result.instrumentedElements;
    for (const utility of result.usedUtilities) usedUtilities.add(utility);
    for (const element of result.usedElements) usedElements.add(element);
  }
  const configFiles = new Set<string>();
  for (const entry of configs.values()) {
    for (const file of entry.files) configFiles.add(file);
  }
  return {
    ...(unresolved.size ? { unresolved: [...unresolved.values()] } : {}),
    ...(acknowledged.size ? { acknowledged: [...acknowledged.values()] } : {}),
    ...(configFiles.size ? { configFiles: [...configFiles] } : {}),
    usedUtilities: [...usedUtilities], usedElements: [...usedElements], staticFolds, dynamicLookups, instrumentedElements,
  };
}
