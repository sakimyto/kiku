import { relative } from "node:path";
import { gzipSync } from "node:zlib";
import ts from "typescript";
import { extractFastClassesFromExpr, scanFastJsx, type FastJsxNode } from "./jsx-scanner.ts";
import { isTemplateFile, parseTemplateFile } from "./template-parser.ts";
import type { CompileBackend, CompiledContract, EmitCssResult, TransformResult } from "./types.ts";

export const LAYER_ORDER = [
  "kiku.reset", "kiku.tokens", "kiku.role.base", "kiku.role.variant",
  "kiku.layout", "kiku.state", "kiku.unsafe",
] as const;

const RESPONSIVE_PREFIXES: Readonly<Record<string, number>> = { sm: 640, md: 768, lg: 1024, xl: 1280, "2xl": 1536 };
const CONTAINER_PREFIXES: Readonly<Record<string, number>> = { "@sm": 24, "@md": 28, "@lg": 32, "@xl": 36 };

const STATE_PSEUDO_MAP: Readonly<Record<string, readonly string[]>> = {
  hover: [":hover"], active: [":active"], "focus-visible": [":focus-visible"], focus: [":focus"],
  "focus-within": [":focus-within"], checked: [":checked"],
  "aria-checked": ['[aria-checked="true"]'], "aria-disabled": ['[aria-disabled="true"]'],
  "aria-current": ['[aria-current="page"]', '[aria-current="true"]'], "aria-busy": ['[aria-busy="true"]'],
  inert: ["[inert]"], empty: [":empty"], only: [":only-child"], first: [":first-child"], last: [":last-child"],
  even: [":nth-child(even)"], odd: [":nth-child(odd)"],
  "not-first": [":not(:first-child)"], "not-last": [":not(:last-child)"],
  placeholder: ["::placeholder"], before: ["::before"], after: ["::after"], selection: ["::selection"],
  backdrop: ["::backdrop"], "popover-open": [":popover-open"],
  disabled: [":disabled", '[aria-disabled="true"]', "[data-disabled]"],
  invalid: [":invalid", '[aria-invalid="true"]', "[data-invalid]"],
  open: ["[open]", ":popover-open", "[data-open]", '[data-state="open"]'],
  "aria-expanded": ['[aria-expanded="true"]', "[data-popup-open]"],
  "aria-selected": ['[aria-selected="true"]', "[data-selected]", '[data-state="active"]'],
};

const ANCESTOR_VARIANTS: Readonly<Record<string, string>> = {
  rtl: '[dir="rtl"] ', ltr: '[dir="ltr"] ', "group-hover": ".group:hover ",
  "group-focus-within": ".group:focus-within ", "peer-focus": ".peer:focus ~ ", "peer-checked": ".peer:checked ~ ",
};

const MEDIA_VARIANTS: Readonly<Record<string, string>> = {
  print: "@media print", "forced-colors": "@media (forced-colors: active)",
  "motion-safe": "@media (prefers-reduced-motion: no-preference)",
  "motion-reduce": "@media (prefers-reduced-motion: reduce)",
  starting: "@starting-style", "hover-device": "@media (hover: hover) and (pointer: fine)",
};

const COLOR_PREFIXES: ReadonlyArray<readonly [string, "surface" | "ink" | "border", string]> = [
  ["bg-surface-", "surface", "background-color"], ["text-ink-", "ink", "color"],
  ["border-border-", "border", "border-color"], ["ring-border-", "border", "--kiku-ring-color"],
  ["ring-surface-", "surface", "--kiku-ring-color"], ["outline-surface-", "surface", "outline-color"],
  ["outline-border-", "border", "outline-color"], ["divide-border-", "border", "--kiku-divide-color"],
  ["accent-surface-", "surface", "accent-color"], ["from-surface-", "surface", "--kiku-grad-from"],
  ["to-surface-", "surface", "--kiku-grad-to"], ["fill-ink-", "ink", "fill"],
  ["fill-surface-", "surface", "fill"], ["stroke-ink-", "ink", "stroke"],
  ["stroke-border-", "border", "stroke"], ["caret-surface-", "surface", "caret-color"],
  ["caret-ink-", "ink", "caret-color"], ["decoration-surface-", "surface", "text-decoration-color"],
  ["decoration-border-", "border", "text-decoration-color"], ["decoration-ink-", "ink", "text-decoration-color"],
];

const SPACE_PREFIXES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["ps-", ["padding-inline-start"]], ["pe-", ["padding-inline-end"]],
  ["ms-", ["margin-inline-start"]], ["me-", ["margin-inline-end"]],
  ["scroll-mt-", ["scroll-margin-top"]], ["scroll-mb-", ["scroll-margin-bottom"]],
  ["scroll-pt-", ["scroll-padding-top"]], ["scroll-pb-", ["scroll-padding-bottom"]],
  ["px-", ["padding-left", "padding-right"]], ["py-", ["padding-top", "padding-bottom"]],
  ["pt-", ["padding-top"]], ["pr-", ["padding-right"]], ["pb-", ["padding-bottom"]], ["pl-", ["padding-left"]],
  ["p-", ["padding"]], ["mx-", ["margin-left", "margin-right"]], ["my-", ["margin-top", "margin-bottom"]],
  ["mt-", ["margin-top"]], ["mr-", ["margin-right"]], ["mb-", ["margin-bottom"]], ["ml-", ["margin-left"]],
  ["m-", ["margin"]], ["gap-x-", ["column-gap"]], ["gap-y-", ["row-gap"]], ["gap-", ["gap"]],
];

const OFFSET_PREFIXES: ReadonlyArray<readonly [string, string]> = [
  ["start-", "inset-inline-start"], ["end-", "inset-inline-end"],
  ["top-", "top"], ["right-", "right"], ["bottom-", "bottom"], ["left-", "left"],
];

const ARB_LAYOUT_PROPS: Readonly<Record<string, string>> = {
  w: "width", h: "height", "min-w": "min-width", "max-w": "max-width",
  "min-h": "min-height", "max-h": "max-height", gap: "gap", p: "padding",
};

const MAX_W_STATIC: Readonly<Record<string, string>> = {
  xs: "20rem", sm: "24rem", md: "28rem", lg: "32rem", xl: "36rem", "2xl": "42rem",
  full: "100%", "screen-md": "768px", "screen-lg": "1024px", "screen-xl": "1280px",
};

const TR = ";transition-timing-function: cubic-bezier(0.4, 0, 0.2, 1);transition-duration: 150ms";
const GS = "var(--kiku-grad-stops, var(--kiku-grad-from, transparent), var(--kiku-grad-to, transparent))";

// Compact declarative static utility table parsed once into a prototype-free Map
const STATIC_UTILITY_DECLS: ReadonlyMap<string, readonly string[]> = (() => {
  const m = new Map<string, readonly string[]>();
  const raw = `
border=border-width: 1px;border-style: solid|rounded-full=border-radius: 9999px|rounded-none=border-radius: 0px
@container=container-type: inline-size|grid-cols-subgrid=grid-template-columns: subgrid|grid-rows-subgrid=grid-template-rows: subgrid|col-span-full=grid-column: 1 / -1
w-1/2=width: 50%|w-1/3=width: 33.333333%|w-2/3=width: 66.666667%|w-1/4=width: 25%|w-3/4=width: 75%
w-screen=width: 100vw|h-screen=height: 100vh|h-dvh=height: 100dvh|min-h-dvh=min-height: 100dvh|max-w-none=max-width: none|max-w-fit=max-width: fit-content
w-full=width: 100%|w-auto=width: auto|w-fit=width: fit-content|h-full=height: 100%|h-auto=height: auto|h-fit=height: fit-content
min-h-screen=min-height: 100vh|min-h-0=min-height: 0px|min-w-0=min-width: 0px
font-normal=font-weight: 400|font-medium=font-weight: 500|font-semibold=font-weight: 600|font-bold=font-weight: 700
font-sans=font-family: ui-sans-serif, system-ui, sans-serif|font-mono=font-family: ui-monospace, SFMono-Regular, monospace|font-serif=font-family: ui-serif, Georgia, Cambria, Times New Roman, serif
tracking-tight=letter-spacing: -0.025em|tracking-wide=letter-spacing: 0.025em|tracking-wider=letter-spacing: 0.05em|tracking-widest=letter-spacing: 0.1em
leading-none=line-height: 1|leading-tight=line-height: 1.25|leading-snug=line-height: 1.375|leading-normal=line-height: 1.5|leading-relaxed=line-height: 1.625|leading-loose=line-height: 2
tabular-nums=font-variant-numeric: tabular-nums|uppercase=text-transform: uppercase|capitalize=text-transform: capitalize|italic=font-style: italic
antialiased=-webkit-font-smoothing: antialiased;-moz-osx-font-smoothing: grayscale|truncate=overflow: hidden;text-overflow: ellipsis;white-space: nowrap
block=display: block|inline=display: inline|inline-block=display: inline-block|flex=display: flex|inline-flex=display: inline-flex|grid=display: grid|inline-grid=display: inline-grid|hidden=display: none
flex-col=flex-direction: column|flex-row=flex-direction: row|flex-row-reverse=flex-direction: row-reverse|flex-col-reverse=flex-direction: column-reverse
flex-wrap=flex-wrap: wrap|flex-nowrap=flex-wrap: nowrap|flex-1=flex: 1 1 0%|grow=flex-grow: 1|grow-0=flex-grow: 0|shrink=flex-shrink: 1|shrink-0=flex-shrink: 0
basis-0=flex-basis: 0px|basis-full=flex-basis: 100%|basis-1/2=flex-basis: 50%
items-center=align-items: center|items-start=align-items: flex-start|items-end=align-items: flex-end|items-stretch=align-items: stretch|items-baseline=align-items: baseline
justify-center=justify-content: center|justify-between=justify-content: space-between|justify-start=justify-content: flex-start|justify-end=justify-content: flex-end|justify-around=justify-content: space-around|justify-evenly=justify-content: space-evenly
place-items-center=place-items: center|place-content-center=place-content: center|place-self-center=place-self: center
self-start=align-self: flex-start|self-center=align-self: center|self-end=align-self: flex-end|self-stretch=align-self: stretch
justify-items-start=justify-items: start|justify-items-center=justify-items: center|justify-items-end=justify-items: end
content-start=align-content: flex-start|content-center=align-content: center|content-between=align-content: space-between
order-first=order: -9999|order-last=order: 9999|order-none=order: 0
static=position: static|relative=position: relative|absolute=position: absolute|fixed=position: fixed|sticky=position: sticky
inset-0=inset: 0|inset-auto=inset: auto|inset-x-0=left: 0;right: 0|inset-y-0=top: 0;bottom: 0|inset-x-auto=left: auto;right: auto|inset-y-auto=top: auto;bottom: auto|inset-inline-0=inset-inline: 0|inset-block-0=inset-block: 0
top-1/2=top: 50%|left-1/2=left: 50%|right-1/2=right: 50%|bottom-1/2=bottom: 50%
border-0=border-width: 0px|border-2=border-width: 2px;border-style: solid|border-t=border-top-width: 1px;border-top-style: solid|border-b=border-bottom-width: 1px;border-bottom-style: solid
border-l=border-left-width: 1px;border-left-style: solid|border-r=border-right-width: 1px;border-right-style: solid|border-s=border-inline-start-width: 1px;border-inline-start-style: solid|border-e=border-inline-end-width: 1px;border-inline-end-style: solid
border-dashed=border-style: dashed|border-dotted=border-style: dotted|border-transparent=border-color: transparent
ring-1=box-shadow: 0 0 0 1px var(--kiku-ring-color, currentColor)|ring-2=box-shadow: 0 0 0 2px var(--kiku-ring-color, currentColor)|ring-offset-2=outline-offset: 2px
backdrop-blur-sm=backdrop-filter: blur(4px)|backdrop-blur-md=backdrop-filter: blur(12px)|backdrop-blur-lg=backdrop-filter: blur(16px)|blur-sm=filter: blur(4px)|blur-md=filter: blur(12px)
scale-95=transform: scale(0.95)|scale-100=transform: scale(1)|translate-x-0=transform: translateX(0px)|translate-x-1/2=transform: translateX(50%)|-translate-x-1/2=transform: translateX(-50%)
translate-y-0=transform: translateY(0px)|translate-y-1=transform: translateY(4px)|-translate-y-1=transform: translateY(-4px)|translate-y-1/2=transform: translateY(50%)|-translate-y-1/2=transform: translateY(-50%)
rotate-45=transform: rotate(45deg)|rotate-90=transform: rotate(90deg)|rotate-180=transform: rotate(180deg)
not-sr-only=position: static;width: auto;height: auto;padding: 0;margin: 0;overflow: visible;clip: auto;white-space: normal
sr-only=position: absolute;width: 1px;height: 1px;padding: 0;margin: -1px;overflow: hidden;clip: rect(0, 0, 0, 0);white-space: nowrap;border-width: 0
overflow-hidden=overflow: hidden|overflow-x-hidden=overflow-x: hidden|overflow-y-hidden=overflow-y: hidden|overflow-clip=overflow: clip|overflow-auto=overflow: auto|overflow-x-auto=overflow-x: auto|overflow-y-auto=overflow-y: auto
overscroll-auto=overscroll-behavior: auto|overscroll-contain=overscroll-behavior: contain|overscroll-none=overscroll-behavior: none
touch-auto=touch-action: auto|touch-none=touch-action: none|touch-manipulation=touch-action: manipulation|touch-pan-x=touch-action: pan-x|touch-pan-y=touch-action: pan-y
cursor-pointer=cursor: pointer|cursor-not-allowed=cursor: not-allowed|cursor-default=cursor: default
outline-none=outline: 2px solid transparent;outline-offset: 2px|outline-2=outline-style: solid;outline-width: 2px;outline-offset: 2px
bg-gradient-to-r=background-image: linear-gradient(to right, ${GS})|bg-gradient-to-b=background-image: linear-gradient(to bottom, ${GS})|bg-gradient-to-br=background-image: linear-gradient(to bottom right, ${GS})|bg-gradient-to-t=background-image: linear-gradient(to top, ${GS})
animate-spin=animation: kiku-spin 1s linear infinite|animate-pulse=animation: kiku-pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite|animate-none=animation: none
columns-2=columns: 2|columns-3=columns: 3|break-inside-avoid=break-inside: avoid
shadow-none=box-shadow: 0 0 #0000|shadow-sm=box-shadow: 0 1px 2px 0 rgba(0, 0, 0, 0.05)|shadow-md=box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -2px rgba(0, 0, 0, 0.1)|shadow-lg=box-shadow: 0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -4px rgba(0, 0, 0, 0.1)|shadow-xl=box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1)
pointer-events-none=pointer-events: none|pointer-events-auto=pointer-events: auto|select-none=user-select: none
whitespace-nowrap=white-space: nowrap|whitespace-normal=white-space: normal|whitespace-pre-wrap=white-space: pre-wrap
break-words=overflow-wrap: break-word|break-all=word-break: break-all|hyphens-auto=hyphens: auto
text-left=text-align: left|text-center=text-align: center|text-right=text-align: right|text-start=text-align: start|text-end=text-align: end
text-balance=text-wrap: balance|text-pretty=text-wrap: pretty|text-wrap=text-wrap: wrap|text-nowrap=text-wrap: nowrap
auto-cols-fr=grid-auto-columns: minmax(0, 1fr)|auto-rows-fr=grid-auto-rows: minmax(0, 1fr)|grid-flow-row=grid-auto-flow: row|grid-flow-col=grid-auto-flow: column|grid-flow-dense=grid-auto-flow: dense
line-through=text-decoration-line: line-through|underline=text-decoration-line: underline|no-underline=text-decoration-line: none|underline-offset-2=text-underline-offset: 2px|underline-offset-4=text-underline-offset: 4px
resize-none=resize: none|resize-y=resize: vertical|appearance-none=appearance: none|accent-current=accent-color: currentColor
snap-x=scroll-snap-type: x var(--kiku-snap-strictness, mandatory)|snap-y=scroll-snap-type: y var(--kiku-snap-strictness, mandatory)|snap-both=scroll-snap-type: both var(--kiku-snap-strictness, mandatory)
snap-mandatory=--kiku-snap-strictness: mandatory|snap-proximity=--kiku-snap-strictness: proximity|snap-start=scroll-snap-align: start|snap-center=scroll-snap-align: center|snap-end=scroll-snap-align: end|snap-always=scroll-snap-stop: always|scroll-smooth=scroll-behavior: smooth
isolate=isolation: isolate|isolation-auto=isolation: auto|bg-transparent=background-color: transparent|text-inherit=color: inherit|text-current=color: currentColor|fill-current=fill: currentColor|stroke-current=stroke: currentColor|stroke-1=stroke-width: 1|stroke-2=stroke-width: 2|content-empty=content: ""
list-none=list-style-type: none|list-disc=list-style-type: disc|list-decimal=list-style-type: decimal|list-inside=list-style-position: inside|scrollbar-none=scrollbar-width: none|scrollbar-thin=scrollbar-width: thin
aspect-square=aspect-ratio: 1 / 1|aspect-video=aspect-ratio: 16 / 9|aspect-auto=aspect-ratio: auto|object-cover=object-fit: cover|object-contain=object-fit: contain|object-center=object-position: center
transition=transition-property: color, background-color, border-color, opacity, box-shadow, transform${TR}|transition-colors=transition-property: color, background-color, border-color${TR}|transition-opacity=transition-property: opacity${TR}|transition-transform=transition-property: transform${TR}|transition-all=transition-property: all${TR}
duration-150=transition-duration: 150ms|duration-200=transition-duration: 200ms|duration-300=transition-duration: 300ms
ease-in=transition-timing-function: cubic-bezier(0.4, 0, 1, 1)|ease-out=transition-timing-function: cubic-bezier(0, 0, 0.2, 1)|ease-in-out=transition-timing-function: cubic-bezier(0.4, 0, 0.2, 1)
text-fluid-sm=font-size: clamp(0.875rem, 0.84rem + 0.18vw, 0.95rem);line-height: 1.45|text-fluid-base=font-size: clamp(1rem, 0.95rem + 0.25vw, 1.125rem);line-height: 1.55|text-fluid-lg=font-size: clamp(1.125rem, 1.02rem + 0.5vw, 1.375rem);line-height: 1.4
text-fluid-xl=font-size: clamp(1.25rem, 1.08rem + 0.85vw, 1.75rem);line-height: 1.3|text-fluid-2xl=font-size: clamp(1.5rem, 1.2rem + 1.5vw, 2.25rem);line-height: 1.2|text-fluid-3xl=font-size: clamp(1.875rem, 1.35rem + 2.2vw, 3rem);line-height: 1.15|text-fluid-4xl=font-size: clamp(2.25rem, 1.5rem + 3vw, 3.75rem);line-height: 1.1
p-fluid=padding: clamp(1rem, 0.75rem + 1.5vw, 2rem)|px-fluid=padding-inline: clamp(1rem, 0.75rem + 1.5vw, 2.5rem)|py-fluid=padding-block: clamp(1.25rem, 0.9rem + 2vw, 3rem)|gap-fluid=gap: clamp(0.75rem, 0.5rem + 1.2vw, 2rem)
content-auto=content-visibility: auto;contain-intrinsic-size: auto 400px|field-sizing-content=field-sizing: content|field-sizing-fixed=field-sizing: fixed|interpolate-size=interpolate-size: allow-keywords`;
  for (const entry of raw.trim().split(/[\n|]+/)) {
    const eq = entry.indexOf("=");
    if (eq > 0) m.set(entry.slice(0, eq), entry.slice(eq + 1).split(";").map((d) => `${d};`));
  }
  return m;
})();

const NON_INSTRUMENTED_TAGS = new Set(["html", "head", "meta", "title", "link", "script", "style"]);

function splitVariantTokens(raw: string): string[] {
  if (!raw.includes(":")) return [raw];
  const parts: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c === 91) depth++;
    else if (c === 93 && depth > 0) depth--;
    else if (c === 58 && depth === 0) { parts.push(raw.slice(start, i)); start = i + 1; }
  }
  parts.push(raw.slice(start));
  return parts;
}

const escapeCssIdent = (cls: string): string => cls.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);

function resolveSpaceDecl(contract: CompiledContract, val: string): string | null {
  const neg = val.charCodeAt(0) === 45;
  const clean = neg ? val.slice(1) : val;
  if (clean === "auto" && !neg) return "auto";
  if (clean === "full") return neg ? "-100%" : "100%";
  if (clean === "px") return neg ? "-1px" : "1px";
  if (clean in contract.visual.space) return `${neg ? -contract.visual.space[clean]! : contract.visual.space[clean]!}px`;
  const num = Number(clean);
  return Number.isFinite(num) && clean.length > 0 ? `${neg ? -(num * 4) : num * 4}px` : null;
}

function parseTokenWithAlpha(value: string): { key: string; alpha: number | null } {
  const idx = value.indexOf("/");
  if (idx === -1) return { key: value, alpha: null };
  const rawAlpha = value.slice(idx + 1);
  if (!/^\d{1,3}$/.test(rawAlpha)) return { key: value, alpha: null };
  const alpha = Number(rawAlpha);
  return alpha <= 100 ? { key: value.slice(0, idx), alpha } : { key: value, alpha: null };
}

const formatColorVar = (bucket: "surface" | "ink" | "border", key: string, alpha: number | null): string =>
  alpha === null || alpha === 100 ? `var(--kiku-${bucket}-${key})` : `color-mix(in oklab, var(--kiku-${bucket}-${key}) ${alpha}%, transparent)`;

const DECL_CACHE = new WeakMap<CompiledContract, Map<string, readonly string[]>>();

function utilityToDecls(base: string, contract: CompiledContract): readonly string[] {
  const staticHit = STATIC_UTILITY_DECLS.get(base);
  if (staticHit) return staticHit;
  let cMap = DECL_CACHE.get(contract);
  if (!cMap) { cMap = new Map(); DECL_CACHE.set(contract, cMap); }
  const cached = cMap.get(base);
  if (cached) return cached;
  const decls = computeUtilityDecls(base, contract);
  cMap.set(base, decls);
  return decls;
}

function computeUtilityDecls(base: string, contract: CompiledContract): readonly string[] {
  if (base.startsWith("via-surface-")) {
    const p = parseTokenWithAlpha(base.slice(12));
    if (contract.visual.surfaces[p.key]) return [`--kiku-grad-stops: var(--kiku-grad-from, transparent), ${formatColorVar("surface", p.key, p.alpha)}, var(--kiku-grad-to, transparent);`];
  }
  for (const [pref, bucket, cssProp] of COLOR_PREFIXES) {
    if (base.startsWith(pref)) {
      const p = parseTokenWithAlpha(base.slice(pref.length));
      const map = bucket === "surface" ? contract.visual.surfaces : bucket === "ink" ? contract.visual.inks : contract.visual.borders;
      if (map[p.key]) return [`${cssProp}: ${formatColorVar(bucket, p.key, p.alpha)};`];
    }
  }
  if (base === "rounded") return [`border-radius: var(--kiku-radius-md, ${contract.visual.radius["md"] ?? 8}px);`];
  if (base.startsWith("rounded-t-") || base.startsWith("rounded-b-")) {
    const top = base.charCodeAt(8) === 116, key = base.slice(10);
    const val = key === "full" ? 9999 : key === "none" ? 0 : contract.visual.radius[key];
    if (val !== undefined) return top ? [`border-top-left-radius: ${val}px;`, `border-top-right-radius: ${val}px;`] : [`border-bottom-left-radius: ${val}px;`, `border-bottom-right-radius: ${val}px;`];
  }
  if (base.startsWith("rounded-")) {
    const key = base.slice(8), val = contract.visual.radius[key];
    if (val !== undefined) return [`border-radius: var(--kiku-radius-${key}, ${val}px);`];
  }
  if (base.startsWith("layer-") && contract.layers.order.includes(base.slice(6) as never)) return [`z-index: var(--kiku-layer-${base.slice(6)});`];
  if (base.startsWith("motion-")) {
    const key = base.slice(7), m = contract.motion.tokens[key];
    if (m) return [`transition-property: ${m.properties.join(", ")};`, `transition-duration: var(--kiku-motion-${key}-duration);`, `transition-timing-function: var(--kiku-motion-${key}-easing);`];
  }

  let m: RegExpMatchArray | null;
  if ((m = base.match(/^@container\/([a-zA-Z_][a-zA-Z0-9_-]*)$/))) return ["container-type: inline-size;", `container-name: ${m[1]};`];
  if ((m = base.match(/^view-transition-\[([a-zA-Z_][a-zA-Z0-9_-]*)\]$/))) return [`view-transition-name: ${m[1]};`];
  if ((m = base.match(/^grid-cols-(\d+)$/)) && Number(m[1]) >= 1 && Number(m[1]) <= 12) return [`grid-template-columns: repeat(${m[1]}, minmax(0, 1fr));`];
  if ((m = base.match(/^grid-cols-\[([0-9a-zA-Z._%(),\s-]+)\]$/))) { const t = m[1]!.replace(/_/g, " ").trim(); if (t) return [`grid-template-columns: ${t};`]; }
  if ((m = base.match(/^grid-rows-([1-6])$/))) return [`grid-template-rows: repeat(${m[1]}, minmax(0, 1fr));`];
  if ((m = base.match(/^row-span-([1-6])$/))) return [`grid-row: span ${m[1]} / span ${m[1]};`];
  if ((m = base.match(/^col-span-(\d+)$/)) && Number(m[1]) >= 1 && Number(m[1]) <= 12) return [`grid-column: span ${m[1]} / span ${m[1]};`];

  for (const [pref, props] of SPACE_PREFIXES) {
    if (base.startsWith(pref)) { const val = resolveSpaceDecl(contract, base.slice(pref.length)); if (val) return props.map((p) => `${p}: ${val};`); }
  }
  const negOff = base.charCodeAt(0) === 45, offBase = negOff ? base.slice(1) : base;
  for (const [pref, prop] of OFFSET_PREFIXES) {
    if (offBase.startsWith(pref)) { const val = resolveSpaceDecl(contract, (negOff ? "-" : "") + offBase.slice(pref.length)); if (val) return [`${prop}: ${val};`]; }
  }
  if ((m = base.match(/^(w|h|min-w|max-w|min-h|max-h|gap|p)-\[([^\]]+)\]$/))) {
    const expr = m[2]!.replace(/_/g, " ").trim();
    if (/^(?:\d+(?:\.\d+)?(?:px|rem|em|%|vw|vh|dvh|ch)|calc\([^;{}]+\))$/.test(expr)) return [`${ARB_LAYOUT_PROPS[m[1]!]!}: ${expr};`];
  }
  if (base.startsWith("size-")) { const v = resolveSpaceDecl(contract, base.slice(5)); if (v) return [`width: ${v};`, `height: ${v};`]; }
  for (const [pref, prop] of [["min-w-", "min-width"], ["min-h-", "min-height"], ["max-h-", "max-height"], ["w-", "width"], ["h-", "height"]] as const) {
    if (base.startsWith(pref)) { const v = resolveSpaceDecl(contract, base.slice(pref.length)); if (v) return [`${prop}: ${v};`]; }
  }
  if (base.startsWith("max-w-")) {
    const k = base.slice(6);
    if (k === "prose") return [`max-width: ${Math.floor(contract.aesthetics.maxProseLineWidthCh * 0.52)}em;`];
    if (MAX_W_STATIC[k]) return [`max-width: ${MAX_W_STATIC[k]};`];
  }
  if (base.startsWith("text-")) {
    const s = contract.visual.typeScale[base.slice(5)];
    if (s) return [`font-size: ${s.fontSizePx}px;`, `line-height: ${s.lineHeight};`];
  }
  if ((m = base.match(/^aspect-\[(\d+)\/(\d+)\]$/))) return [`aspect-ratio: ${m[1]} / ${m[2]};`];
  if ((m = base.match(/^line-clamp-([1-6])$/))) return ["overflow: hidden;", "display: -webkit-box;", "-webkit-box-orient: vertical;", `-webkit-line-clamp: ${m[1]};`];
  if (base.startsWith("opacity-")) { const n = Number(base.slice(8)); if (Number.isFinite(n)) return [`opacity: ${n / 100};`]; }
  return [];
}

function buildSelectorForState(baseSelector: string, variants: readonly string[], contract: CompiledContract) {
  const atRules: string[] = [], pseudoLists: (readonly string[])[] = [];
  let hasStateVariant = false, ancestorPrefix = "";
  for (const v of variants) {
    if (v === "dark" || v === "light") {
      hasStateVariant = true;
      const strat = contract.visual.themeSwitchStrategy;
      if (strat === "media") atRules.push(`@media (prefers-color-scheme: ${v})`);
      else ancestorPrefix += strat === "data-theme" ? `[data-theme="${v}"] ` : `.${v} `;
    } else if (ANCESTOR_VARIANTS[v]) { hasStateVariant = true; ancestorPrefix += ANCESTOR_VARIANTS[v]!; }
    else if (MEDIA_VARIANTS[v]) { hasStateVariant = true; atRules.push(MEDIA_VARIANTS[v]!); }
    else if (STATE_PSEUDO_MAP[v]) { hasStateVariant = true; pseudoLists.push(STATE_PSEUDO_MAP[v]!); }
    else if (RESPONSIVE_PREFIXES[v]) atRules.push(`@media (min-width: ${RESPONSIVE_PREFIXES[v]}px)`);
    else if (CONTAINER_PREFIXES[v]) atRules.push(`@container (min-width: ${CONTAINER_PREFIXES[v]}rem)`);
    else if (v.startsWith("@")) {
      const m = v.match(/^(@sm|@md|@lg|@xl)\/([a-zA-Z_][a-zA-Z0-9_-]*)$/);
      if (m) atRules.push(`@container ${m[2]} (min-width: ${CONTAINER_PREFIXES[m[1]!]!}rem)`);
    } else if (v.startsWith("has-[") && v.endsWith("]")) {
      const inner = v.slice(5, -1).trim();
      if (/^[a-zA-Z0-9_.:[\]="\-\s>+~*]+$/.test(inner)) { hasStateVariant = true; pseudoLists.push([`:has(${inner})`]); }
    } else if (v.startsWith("supports-[") && v.endsWith("]")) {
      const inner = v.slice(10, -1).replace(/_/g, " ").trim();
      if (/^[a-zA-Z0-9_:()\-\s.%/'"]+$/.test(inner)) atRules.push(`@supports ${inner.startsWith("(") ? inner : `(${inner})`}`);
    } else if (v.startsWith("data-[")) { hasStateVariant = true; pseudoLists.push([`[data-${v.slice(6, -1)}]`]); }
    else if (v.startsWith("aria-[")) { hasStateVariant = true; pseudoLists.push([`[aria-${v.slice(6, -1)}]`]); }
  }
  let selectors = [`${ancestorPrefix}${baseSelector}`];
  for (const list of pseudoLists) {
    const next: string[] = [];
    for (const sel of selectors) for (const part of list) next.push(`${sel}${part}`);
    selectors = next;
  }
  return { selector: selectors.join(", "), atRules, hasStateVariant };
}

function wrapAtRules(rule: string, atRules: readonly string[]): string {
  let out = rule;
  for (let i = atRules.length - 1; i >= 0; i--) out = `${atRules[i]} {\n${out}\n}`;
  return out;
}

function emitTokenVariables(contract: CompiledContract, scope?: string): string {
  const baseTheme: "light" | "dark" = contract.visual.defaultTheme ?? "light";
  const rootVars: string[] = [`  color-scheme: ${baseTheme};`];
  const pushPalette = (out: string[], theme: string, fb?: string) => {
    for (const [pref, rec] of [["surface", contract.visual.surfaces], ["ink", contract.visual.inks], ["border", contract.visual.borders]] as const) {
      for (const [k, map] of Object.entries(rec)) { const v = map[theme] ?? (fb ? map[fb] : undefined); if (v) out.push(`  --kiku-${pref}-${k}: ${v.raw};`); }
    }
  };
  pushPalette(rootVars, baseTheme, "light");
  for (const [k, px] of Object.entries(contract.visual.space)) rootVars.push(`  --kiku-space-${k}: ${px}px;`);
  for (const [k, px] of Object.entries(contract.visual.radius)) rootVars.push(`  --kiku-radius-${k}: ${px}px;`);
  contract.layers.order.forEach((layer, idx) => rootVars.push(`  --kiku-layer-${layer}: ${(idx + 1) * 10};`));
  for (const [k, m] of Object.entries(contract.motion.tokens)) {
    rootVars.push(`  --kiku-motion-${k}-duration: ${m.durationMs}ms;`, `  --kiku-motion-${k}-easing: cubic-bezier(${m.easing.join(", ")});`);
  }

  const chunks: string[] = [`${scope ? `:root, ${scope}` : ":root"} {\n${rootVars.join("\n")}\n}`];
  for (const theme of contract.visual.themes) {
    if (theme === baseTheme) continue;
    const tv: string[] = [];
    pushPalette(tv, theme);
    if (tv.length === 0) continue;
    const strat = contract.visual.themeSwitchStrategy;
    if (theme === "dark" || theme === "light") {
      const sv = [`  color-scheme: ${theme};`, ...tv];
      if (strat === "media") chunks.push(`@media (prefers-color-scheme: ${theme}) {\n  :root {\n${sv.map((l) => `  ${l}`).join("\n")}\n  }\n}`);
      else chunks.push(`${strat === "data-theme" ? `[data-theme="${theme}"]` : `.${theme}`} {\n${sv.join("\n")}\n}`);
    } else if (theme === "high-contrast" && strat === "media") {
      chunks.push(`@media (prefers-contrast: more) {\n  :root {\n${tv.map((l) => `  ${l}`).join("\n")}\n  }\n}`);
    } else {
      chunks.push(`[data-theme="${theme}"], .theme-${theme} {\n${tv.join("\n")}\n}`);
    }
  }
  return chunks.join("\n\n");
}

function collectClassRules(selector: string, classes: readonly string[], contract: CompiledContract) {
  const baseDecls: string[] = [];
  const stateBuckets = new Map<string, { atRules: readonly string[]; sel: string; decls: string[] }>();
  for (const raw of classes) {
    const parts = splitVariantTokens(raw);
    const decls = utilityToDecls(parts[parts.length - 1] ?? raw, contract);
    if (decls.length === 0) continue;
    if (parts.length === 1) baseDecls.push(...decls);
    else {
      const target = buildSelectorForState(selector, parts.slice(0, -1), contract);
      const key = `${target.atRules.join("&&")}||${target.selector}`;
      const existing = stateBuckets.get(key) ?? { atRules: target.atRules, sel: target.selector, decls: [] };
      existing.decls.push(...decls);
      stateBuckets.set(key, existing);
    }
  }
  const baseRules = baseDecls.length > 0 ? [`${selector} {\n${baseDecls.map((d) => `  ${d}`).join("\n")}\n}`] : [];
  const stateRules = Array.from(stateBuckets.values(), (e) => wrapAtRules(`${e.sel} {\n${e.decls.map((d) => `  ${d}`).join("\n")}\n}`, e.atRules));
  return { baseRules, stateRules };
}

/** Zero-dependency CSS minifier preserving `@layer`, `@media`, `@container`, `calc()` expressions, and quoted strings. */
export function minifyCss(css: string): string {
  const strings: string[] = [];
  return css
    .replace(/(["'])(?:\\.|(?!\1)[^\\\r\n])*\1/g, (m) => { strings.push(m); return `__KIKU_STR_${strings.length - 1}__`; })
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*([{};,>~])\s*/g, "$1")
    .replace(/:\s+/g, ":")
    .replace(/;}/g, "}")
    .trim()
    .replace(/__KIKU_STR_(\d+)__/g, (_, idx) => strings[Number(idx)] ?? "");
}

type BuiltinWidgetId =
  | "button" | "input" | "dialog" | "popover" | "menu" | "tabs" | "accordion"
  | "toast" | "switch" | "tooltip" | "drawer" | "select" | "combobox" | "alert-dialog";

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

const SURFACE_BOX = "  background-color: var(--kiku-surface-canvas, #ffffff);\n  color: var(--kiku-ink-primary, #09090b);\n  border: 1px solid var(--kiku-border-default, #e4e4e7);";
const SHADOW_MD = "  box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -2px rgba(0, 0, 0, 0.1);";
const MODAL_BACKDROP = (cls: string, alpha: string) =>
  `${cls} {\n  display: none;\n  position: fixed;\n  inset: 0;\n  z-index: var(--kiku-layer-backdrop, 40);\n  background-color: rgba(0, 0, 0, ${alpha});\n}`;
const MODAL_PANEL = (cls: string) =>
  `${cls} {\n  display: none;\n  position: fixed;\n  top: 80px;\n  left: 16px;\n  right: 16px;\n  max-width: 28rem;\n  margin: 0 auto;\n  z-index: var(--kiku-layer-modal, 50);\n${SURFACE_BOX}\n  border-radius: var(--kiku-radius-lg, 12px);\n  padding: var(--kiku-space-lg, 24px);\n}`;
const INPUT_BOX = (cls: string) =>
  `${cls} {\n  min-height: 44px;\n  width: 100%;\n  padding: 10px 12px;\n${SURFACE_BOX}\n  border-radius: var(--kiku-radius-md, 8px);\n}`;
const LIST_PANEL = (cls: string, minW: string, pad: string, scroll: boolean) =>
  `${cls} {\n  display: none;\n  position: fixed;\n  top: 180px;\n  left: 16px;\n  min-width: ${minW};\n  max-width: calc(100vw - 2rem);\n${scroll ? "  max-height: 16rem;\n  overflow-y: auto;\n" : ""}  z-index: var(--kiku-layer-popover, 30);\n${SURFACE_BOX}\n  border-radius: var(--kiku-radius-md, 8px);\n  padding: ${pad};\n${SHADOW_MD}\n}`;
const LIST_ITEM = (cls: string, justify: boolean, align: string) =>
  `${cls} {\n  display: flex;\n  align-items: center;\n${justify ? "  justify-content: space-between;\n" : ""}  width: 100%;\n  min-height: 44px;\n  padding: 8px 12px;\n  border: none;\n  border-radius: var(--kiku-radius-sm, 4px);\n  background: transparent;\n  color: var(--kiku-ink-primary, #09090b);\n  text-align: ${align};\n  cursor: pointer;\n}`;
const OPT_SELECTED = (cls: string) =>
  `${cls}[aria-selected="true"], ${cls}[data-selected] {\n  background-color: var(--kiku-surface-accent, #1d4ed8);\n  color: var(--kiku-ink-on-accent, #ffffff);\n  border-color: var(--kiku-surface-accent, #1d4ed8);\n}`;
const OPT_HIGHLIGHT = (cls: string) =>
  `${cls}[data-highlighted], ${cls}:focus-visible {\n  background-color: var(--kiku-surface-card, #f4f4f5);\n  color: var(--kiku-ink-primary, #09090b);\n  outline: 2px solid var(--kiku-surface-accent, #1d4ed8);\n}`;

const wSpec = (
  id: BuiltinWidgetId,
  opts: Partial<Omit<BuiltinWidgetSpec, "id" | "baseRules">> & { baseRules: readonly string[]; inline?: boolean; ce?: boolean }
): BuiltinWidgetSpec => ({
  id,
  inlineBlockTag: opts.inline ? `kiku-${id}` : undefined,
  customElementTag: opts.ce !== false ? `kiku-${id}` : undefined,
  matchClass: opts.matchClass ?? ((c) => c.startsWith(`k-${id}-`)),
  alsoRequires: opts.alsoRequires,
  baseRules: opts.baseRules,
  openBlockSelectors: opts.openBlockSelectors,
  stateRules: opts.stateRules,
  focusRingSelectors: opts.focusRingSelectors,
  forcedColorsBorderSelectors: opts.forcedColorsBorderSelectors ?? [],
  forcedColorsFocusSelectors: opts.forcedColorsFocusSelectors ?? [],
});

const BUILTIN_WIDGET_SPECS: readonly BuiltinWidgetSpec[] = [
  wSpec("button", {
    ce: false, matchClass: (c) => c === "k-button" || c.startsWith("k-button--"),
    baseRules: [`.k-button {\n  min-height: 44px;\n  min-width: 44px;\n  padding: 8px 16px;\n  border: 1px solid var(--kiku-border-default, transparent);\n  border-radius: var(--kiku-radius-md, 8px);\n  background-color: var(--kiku-surface-canvas, #ffffff);\n  color: var(--kiku-ink-primary, #09090b);\n  cursor: pointer;\n}`],
    focusRingSelectors: [".k-button:focus-visible"], forcedColorsBorderSelectors: [".k-button"], forcedColorsFocusSelectors: [".k-button:focus-visible"],
  }),
  wSpec("input", {
    ce: false, matchClass: (c) => c === "k-input" || c.startsWith("k-input--"),
    baseRules: [INPUT_BOX(".k-input")],
    focusRingSelectors: [".k-input:focus-visible"], forcedColorsBorderSelectors: [".k-input"], forcedColorsFocusSelectors: [".k-input:focus-visible"],
  }),
  wSpec("dialog", {
    inline: true, alsoRequires: ["button"],
    baseRules: [MODAL_BACKDROP(".k-dialog-backdrop", "0.45"), MODAL_PANEL(".k-dialog-panel")],
    openBlockSelectors: [".k-dialog-backdrop[data-open]", ".k-dialog-panel[data-open]"], forcedColorsBorderSelectors: [".k-dialog-panel"],
  }),
  wSpec("popover", {
    inline: true, alsoRequires: ["button"],
    baseRules: [
      `.k-popover-positioner {\n  display: none;\n  position: fixed;\n  top: 180px;\n  left: 16px;\n  z-index: var(--kiku-layer-popover, 30);\n}`,
      `.k-popover-panel {\n  min-width: 14rem;\n  max-width: calc(100vw - 2rem);\n${SURFACE_BOX}\n  border-radius: var(--kiku-radius-md, 8px);\n  padding: 12px;\n${SHADOW_MD}\n}`,
    ],
    openBlockSelectors: [".k-popover-positioner[data-open]"], forcedColorsBorderSelectors: [".k-popover-panel"],
  }),
  wSpec("menu", {
    inline: true, alsoRequires: ["button"],
    baseRules: [LIST_PANEL(".k-menu-panel", "12rem", "8px", false), LIST_ITEM(".k-menu-item", false, "left")],
    openBlockSelectors: [".k-menu-panel[data-open]"], stateRules: [OPT_HIGHLIGHT(".k-menu-item")],
    forcedColorsBorderSelectors: [".k-menu-panel"], forcedColorsFocusSelectors: [".k-menu-item:focus-visible"],
  }),
  wSpec("tabs", {
    matchClass: (c) => c === "k-tab" || c === "k-tablist" || c === "k-tab-panel",
    baseRules: [
      `kiku-tabs {\n  display: block;\n}`,
      `.k-tablist {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 8px;\n  margin-bottom: 8px;\n}`,
      `.k-tab {\n  min-height: 44px;\n  min-width: 44px;\n  padding: 8px 12px;\n${SURFACE_BOX}\n  border-radius: var(--kiku-radius-md, 8px);\n  cursor: pointer;\n}`,
      `.k-tab-panel {\n  padding: 8px 0;\n  color: var(--kiku-ink-primary, #09090b);\n}`,
    ],
    stateRules: [OPT_SELECTED(".k-tab")], focusRingSelectors: [".k-tab:focus-visible"],
    forcedColorsBorderSelectors: [".k-tab"], forcedColorsFocusSelectors: [".k-tab:focus-visible"],
  }),
  wSpec("accordion", {
    baseRules: [
      `kiku-accordion {\n  display: block;\n  border: 1px solid var(--kiku-border-default, #e4e4e7);\n  border-radius: var(--kiku-radius-md, 8px);\n  background-color: var(--kiku-surface-card, #f4f4f5);\n}`,
      `kiku-accordion > [data-slot="item"] + [data-slot="item"] {\n  border-top: 1px solid var(--kiku-border-default, #e4e4e7);\n}`,
      `.k-accordion-trigger {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  width: 100%;\n  min-height: 44px;\n  min-width: 44px;\n  border: none;\n  background-color: var(--kiku-surface-card, #f4f4f5);\n  color: var(--kiku-ink-primary, #09090b);\n  padding: 12px 16px;\n  cursor: pointer;\n  text-align: left;\n}`,
      `.k-accordion-panel {\n  background-color: var(--kiku-surface-card, #f4f4f5);\n  color: var(--kiku-ink-secondary, #3f3f46);\n  padding: 12px 16px;\n}`,
      `.k-accordion-panel[hidden] {\n  display: none;\n}`,
    ],
    openBlockSelectors: [".k-accordion-panel[data-open]"], focusRingSelectors: [".k-accordion-trigger:focus-visible"],
    forcedColorsFocusSelectors: [".k-accordion-trigger:focus-visible"],
  }),
  wSpec("toast", {
    inline: true, alsoRequires: ["button"],
    baseRules: [
      `.k-toast-viewport {\n  position: fixed;\n  bottom: 16px;\n  right: 16px;\n  z-index: var(--kiku-layer-toast, 60);\n  max-width: calc(100vw - 2rem);\n}`,
      `.k-toast-item {\n  display: none;\n  align-items: center;\n  justify-content: space-between;\n  gap: 16px;\n  padding: 16px;\n  border: 1px solid var(--kiku-border-default, #e4e4e7);\n  border-radius: var(--kiku-radius-md, 8px);\n  background-color: var(--kiku-surface-card, #f4f4f5);\n  color: var(--kiku-ink-primary, #09090b);\n  box-shadow: 0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -4px rgba(0, 0, 0, 0.1);\n}`,
    ],
    stateRules: [`.k-toast-item[data-open] {\n  display: flex;\n}`], forcedColorsBorderSelectors: [".k-toast-item"],
  }),
  wSpec("switch", {
    inline: true, matchClass: (c) => c === "k-switch" || c === "k-switch-thumb",
    baseRules: [
      `.k-switch {\n  position: relative;\n  display: inline-flex;\n  align-items: center;\n  min-width: 56px;\n  min-height: 44px;\n  padding: 10px 4px;\n  border: none;\n  background: transparent;\n  cursor: pointer;\n}`,
      `.k-switch::before {\n  content: "";\n  display: block;\n  width: 48px;\n  height: 24px;\n  border-radius: 9999px;\n  background-color: var(--kiku-border-default, #e4e4e7);\n  border: 1px solid var(--kiku-ink-muted, #52525b);\n}`,
      `.k-switch-thumb {\n  position: absolute;\n  left: 7px;\n  top: 13px;\n  width: 18px;\n  height: 18px;\n  border-radius: 9999px;\n  background-color: var(--kiku-surface-canvas, #ffffff);\n  border: 1px solid var(--kiku-ink-muted, #52525b);\n  transition-property: transform;\n  transition-duration: var(--kiku-motion-snap-duration, 120ms);\n  transition-timing-function: var(--kiku-motion-snap-easing, cubic-bezier(0.2, 0, 0, 1));\n}`,
    ],
    stateRules: [
      `.k-switch[aria-checked="true"]::before, .k-switch[data-checked]::before {\n  background-color: var(--kiku-surface-accent, #1d4ed8);\n  border-color: var(--kiku-surface-accent, #1d4ed8);\n}`,
      `.k-switch[aria-checked="true"] .k-switch-thumb, .k-switch[data-checked] .k-switch-thumb {\n  transform: translateX(24px);\n  background-color: var(--kiku-ink-on-accent, #ffffff);\n  border-color: transparent;\n}`,
    ],
    focusRingSelectors: [".k-switch:focus-visible"], forcedColorsBorderSelectors: [".k-switch::before"], forcedColorsFocusSelectors: [".k-switch:focus-visible"],
  }),
  wSpec("tooltip", {
    inline: true, alsoRequires: ["button"],
    baseRules: [`.k-tooltip-panel {\n  display: none;\n  position: fixed;\n  z-index: var(--kiku-layer-popover, 30);\n  padding: 6px 10px;\n  border-radius: var(--kiku-radius-sm, 4px);\n  background-color: var(--kiku-ink-primary, #09090b);\n  color: var(--kiku-surface-canvas, #ffffff);\n  font-size: 12px;\n  line-height: 1.4;\n  max-width: 18rem;\n  pointer-events: none;\n}`],
    openBlockSelectors: [".k-tooltip-panel[data-open]"], forcedColorsBorderSelectors: [".k-tooltip-panel"],
  }),
  wSpec("drawer", {
    inline: true, alsoRequires: ["button"],
    baseRules: [
      MODAL_BACKDROP(".k-drawer-backdrop", "0.45"),
      `.k-drawer-panel {\n  display: none;\n  position: fixed;\n  inset-block: 0;\n  inset-inline-end: 0;\n  width: 100%;\n  max-width: min(24rem, calc(100vw - 2rem));\n  z-index: var(--kiku-layer-modal, 50);\n  background-color: var(--kiku-surface-canvas, #ffffff);\n  color: var(--kiku-ink-primary, #09090b);\n  border-inline-start: 1px solid var(--kiku-border-default, #e4e4e7);\n  padding: var(--kiku-space-lg, 24px);\n  overflow-y: auto;\n}`,
      `.k-drawer-panel[data-side="left"] {\n  inset-inline-end: auto;\n  inset-inline-start: 0;\n  border-inline-start: none;\n  border-inline-end: 1px solid var(--kiku-border-default, #e4e4e7);\n}`,
    ],
    openBlockSelectors: [".k-drawer-backdrop[data-open]", ".k-drawer-panel[data-open]"], forcedColorsBorderSelectors: [".k-drawer-panel"],
  }),
  wSpec("select", {
    inline: true, alsoRequires: ["button"],
    baseRules: [LIST_PANEL(".k-select-panel", "12rem", "6px", true), LIST_ITEM(".k-select-option", true, "start")],
    openBlockSelectors: [".k-select-panel[data-open]"], stateRules: [OPT_SELECTED(".k-select-option"), OPT_HIGHLIGHT(".k-select-option")],
    forcedColorsBorderSelectors: [".k-select-panel"], forcedColorsFocusSelectors: [".k-select-option:focus-visible"],
  }),
  wSpec("combobox", {
    inline: true, alsoRequires: ["input", "button"],
    baseRules: [
      INPUT_BOX(".k-combobox-input"), LIST_PANEL(".k-combobox-panel", "14rem", "6px", true), LIST_ITEM(".k-combobox-option", true, "start"),
      `.k-combobox-option[hidden] {\n  display: none;\n}`,
      `.k-combobox-empty {\n  padding: 8px 12px;\n  font-size: 14px;\n  color: var(--kiku-ink-muted, #52525b);\n}`,
    ],
    openBlockSelectors: [".k-combobox-panel[data-open]"], stateRules: [OPT_SELECTED(".k-combobox-option"), OPT_HIGHLIGHT(".k-combobox-option")],
    focusRingSelectors: [".k-combobox-input:focus-visible"],
    forcedColorsBorderSelectors: [".k-combobox-input", ".k-combobox-panel"],
    forcedColorsFocusSelectors: [".k-combobox-input:focus-visible", ".k-combobox-option:focus-visible"],
  }),
  wSpec("alert-dialog", {
    inline: true, alsoRequires: ["button"],
    baseRules: [MODAL_BACKDROP(".k-alert-dialog-backdrop", "0.55"), MODAL_PANEL(".k-alert-dialog-panel")],
    openBlockSelectors: [".k-alert-dialog-backdrop[data-open]", ".k-alert-dialog-panel[data-open]"], forcedColorsBorderSelectors: [".k-alert-dialog-panel"],
  }),
];

const BUILTIN_BY_ID = new Map<BuiltinWidgetId, BuiltinWidgetSpec>(BUILTIN_WIDGET_SPECS.map((s) => [s.id, s]));

function resolveActiveBuiltinsAndRoles(contract: CompiledContract, usedUtilities: readonly string[], usedElements: readonly string[]) {
  const activeBuiltins = new Set<BuiltinWidgetId>(), activeRoles = new Set<string>();
  const roleNames = Object.keys(contract.roles), elSet = new Set(usedElements.map((e) => e.toLowerCase()));
  for (const raw of usedUtilities) {
    const parts = splitVariantTokens(raw), base = parts[parts.length - 1] ?? raw;
    for (const c of [raw, base]) {
      for (const spec of BUILTIN_WIDGET_SPECS) if (spec.matchClass(c)) activeBuiltins.add(spec.id);
      for (const role of roleNames) if (c === `k-${role}` || c.startsWith(`k-${role}--`)) activeRoles.add(role);
    }
  }
  for (const spec of BUILTIN_WIDGET_SPECS) if (spec.customElementTag && elSet.has(spec.customElementTag)) activeBuiltins.add(spec.id);
  for (const role of roleNames) if (elSet.has(`kiku-${role}`)) activeRoles.add(role);
  for (const role of activeRoles) {
    const r = contract.roles[role];
    if (!r) continue;
    for (const cls of [...r.base, ...Object.values(r.variants ?? {}).flatMap((v) => Object.values(v).flat()), ...(r.compoundVariants ?? []).flatMap((cv) => cv.classes)]) {
      for (const spec of BUILTIN_WIDGET_SPECS) if (spec.matchClass(cls)) activeBuiltins.add(spec.id);
    }
  }
  const queue = Array.from(activeBuiltins);
  while (queue.length > 0) {
    for (const dep of BUILTIN_BY_ID.get(queue.pop()!)?.alsoRequires ?? []) {
      if (!activeBuiltins.has(dep)) { activeBuiltins.add(dep); queue.push(dep); }
    }
  }
  if (activeBuiltins.has("button") && "button" in contract.roles) activeRoles.add("button");
  if (activeBuiltins.has("input") && "input" in contract.roles) activeRoles.add("input");
  return { activeBuiltins, activeRoles };
}

function emitTypedColorProperties(contract: CompiledContract): string {
  const rules: string[] = [];
  for (const [pref, rec] of [["surface", contract.visual.surfaces], ["ink", contract.visual.inks], ["border", contract.visual.borders]] as const) {
    for (const [k, m] of Object.entries(rec)) {
      const rawVal = m["light"]?.raw;
      if (rawVal && !rawVal.includes("var(")) rules.push(`@property --kiku-${pref}-${k} {\n  syntax: "<color>";\n  inherits: true;\n  initial-value: ${rawVal};\n}`);
    }
  }
  return rules.join("\n\n");
}

const EMIT_CSS_CACHE = new Map<string, EmitCssResult>();

export function emitContractCss(
  contract: CompiledContract,
  options?: {
    backend?: CompileBackend;
    usedUtilities?: readonly string[];
    usedElements?: readonly string[];
    minify?: boolean;
    scope?: string;
    treeShake?: boolean;
    emitTypedProperties?: boolean;
  }
): EmitCssResult {
  const scope = options?.scope?.trim() || undefined;
  if (scope && /[{}]/.test(scope)) throw new Error(`Invalid CSS @scope selector: "${scope}"`);
  const backend: CompileBackend = options?.backend ?? "tailwind-v4";
  const shouldTreeShake = Boolean(options?.treeShake && (options.usedUtilities !== undefined || options.usedElements !== undefined));
  const cacheKey = `${contract.contractHash}|${backend}|${options?.minify ? 1 : 0}|${scope ?? ""}|${shouldTreeShake ? 1 : 0}|${options?.emitTypedProperties ? 1 : 0}|${options?.usedUtilities ? options.usedUtilities.join(" ") : ""}|${options?.usedElements ? options.usedElements.join(" ") : ""}`;
  const cached = EMIT_CSS_CACHE.get(cacheKey);
  if (cached) return cached;

  const { activeBuiltins, activeRoles } = shouldTreeShake
    ? resolveActiveBuiltinsAndRoles(contract, options?.usedUtilities ?? [], options?.usedElements ?? [])
    : { activeBuiltins: new Set<BuiltinWidgetId>(BUILTIN_WIDGET_SPECS.map((s) => s.id)), activeRoles: new Set<string>(Object.keys(contract.roles)) };

  const roleBaseRules: string[] = [], roleVariantRules: string[] = [], stateRules: string[] = [];
  for (const [role, recipe] of Object.entries(contract.roles)) {
    if (!activeRoles.has(role)) continue;
    const baseOut = collectClassRules(`.k-${role}`, recipe.base, contract);
    roleBaseRules.push(...baseOut.baseRules);
    stateRules.push(...baseOut.stateRules);
    for (const [vk, valMap] of Object.entries(recipe.variants ?? {})) {
      for (const [vv, classes] of Object.entries(valMap)) {
        const out = collectClassRules(`.k-${role}--${vk}-${vv}`, classes, contract);
        roleVariantRules.push(...out.baseRules);
        stateRules.push(...out.stateRules);
      }
    }
    for (const cv of recipe.compoundVariants ?? []) {
      const parts = Object.entries(cv.when).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([vk, vv]) => `.k-${role}--${vk}-${vv}`);
      if (parts.length === 0) continue;
      const out = collectClassRules(`.k-${role}${parts.join("")}`, cv.classes, contract);
      roleVariantRules.push(...out.baseRules);
      stateRules.push(...out.stateRules);
    }
  }

  const activeSpecs = BUILTIN_WIDGET_SPECS.filter((s) => activeBuiltins.has(s.id));
  const inlineTags = activeSpecs.map((s) => s.inlineBlockTag).filter((t): t is string => Boolean(t));
  if (inlineTags.length > 0) roleBaseRules.push(`${inlineTags.join(", ")} {\n  display: inline-block;\n}`);
  for (const spec of activeSpecs) roleBaseRules.push(...spec.baseRules);

  const openSels = activeSpecs.flatMap((s) => s.openBlockSelectors ?? []);
  if (openSels.length > 0) stateRules.push(`${openSels.join(", ")} {\n  display: block;\n}`);
  for (const spec of activeSpecs) if (spec.stateRules) stateRules.push(...spec.stateRules);

  const focusSels = activeSpecs.flatMap((s) => s.focusRingSelectors ?? []);
  if (focusSels.length > 0) stateRules.push(`${focusSels.join(", ")} {\n  outline: 2px solid var(--kiku-surface-accent, #1d4ed8);\n  outline-offset: 2px;\n  border-radius: var(--kiku-radius-md, 8px);\n}`);
  const fcBorders = activeSpecs.flatMap((s) => s.forcedColorsBorderSelectors);
  const fcFocus = activeSpecs.flatMap((s) => s.forcedColorsFocusSelectors);
  if (fcBorders.length > 0 || fcFocus.length > 0) {
    const fcParts = [
      ...(fcBorders.length > 0 ? [`  ${fcBorders.join(", ")} {\n    border: 1px solid CanvasText;\n  }`] : []),
      ...(fcFocus.length > 0 ? [`  ${fcFocus.join(", ")} {\n    outline: 2px solid Highlight;\n    outline-offset: 2px;\n  }`] : []),
    ];
    stateRules.push(`@media (forced-colors: active) {\n${fcParts.join("\n")}\n}`);
  }
  stateRules.push(`@media (prefers-reduced-motion: reduce) {\n  *, *::before, *::after {\n    ${contract.motion.reducedMotion === "instant" ? "transition-duration: 0ms !important;" : "transition-property: opacity !important;"}\n    animation-duration: 0ms !important;\n  }\n}`);

  const layoutRules: string[] = [];
  if (backend === "kiku-native" && options?.usedUtilities) {
    const seen = new Set<string>();
    for (const raw of options.usedUtilities) {
      if (seen.has(raw) || raw.startsWith("k-")) continue;
      seen.add(raw);
      const parts = splitVariantTokens(raw), base = parts[parts.length - 1] ?? raw, variants = parts.slice(0, -1);
      if (base === "divide-y" || base === "divide-x" || base.startsWith("space-y-") || base.startsWith("space-x-")) {
        const isDiv = base.startsWith("divide-");
        const val = isDiv ? "1px solid var(--kiku-divide-color, var(--kiku-border-default, #e4e4e7))" : resolveSpaceDecl(contract, base.slice(8));
        if (!val) continue;
        const built = buildSelectorForState(`.${escapeCssIdent(raw)}`, variants, contract);
        const childSel = built.selector.split(",").map((s) => `${s.trim()} > :not([hidden]) ~ :not([hidden])`).join(", ");
        const prop = isDiv ? (base === "divide-y" ? "border-top" : "border-left") : (base.startsWith("space-y-") ? "margin-top" : "margin-left");
        (built.hasStateVariant ? stateRules : layoutRules).push(wrapAtRules(`${childSel} {\n  ${prop}: ${val};\n}`, built.atRules));
        continue;
      }
      const decls = utilityToDecls(base, contract);
      if (decls.length === 0) continue;
      const built = buildSelectorForState(`.${escapeCssIdent(raw)}`, variants, contract);
      (built.hasStateVariant ? stateRules : layoutRules).push(wrapAtRules(`${built.selector} {\n${decls.map((d) => `  ${d}`).join("\n")}\n}`, built.atRules));
    }
  }

  const combinedText = [...roleBaseRules, ...roleVariantRules, ...layoutRules, ...stateRules].join("\n");
  const kf: string[] = [];
  if (combinedText.includes("kiku-spin")) kf.push("@keyframes kiku-spin {\n  to { transform: rotate(360deg); }\n}");
  if (combinedText.includes("kiku-pulse")) kf.push("@keyframes kiku-pulse {\n  50% { opacity: 0.5; }\n}");

  const wrapLayer = (name: string, body: string) =>
    !body.trim() ? `@layer ${name} {}` : scope ? `@layer ${name} {\n@scope (${scope}) {\n${body}\n}\n}` : `@layer ${name} {\n${body}\n}`;
  const stateBody = stateRules.join("\n"), kfStr = kf.join("\n");
  const stateLayer = !stateBody.trim() && !kfStr
    ? "@layer kiku.state {}"
    : `@layer kiku.state {\n${(scope ? [stateBody.trim() ? `@scope (${scope}) {\n${stateBody}\n}` : "", kfStr] : [stateBody, kfStr]).filter((p) => p.trim().length > 0).join("\n")}\n}`;

  const typedBlock = options?.emitTypedProperties ? emitTypedColorProperties(contract) : "";
  const rawCss = [
    `@layer ${LAYER_ORDER.join(", ")};`,
    ...(typedBlock ? [typedBlock] : []),
    wrapLayer("kiku.reset", "  *, *::before, *::after { box-sizing: border-box; }"),
    `@layer kiku.tokens {\n${emitTokenVariables(contract, scope)}\n}`,
    wrapLayer("kiku.role.base", roleBaseRules.join("\n")),
    wrapLayer("kiku.role.variant", roleVariantRules.join("\n")),
    wrapLayer("kiku.layout", layoutRules.join("\n")),
    stateLayer,
  ].join("\n\n") + "\n";

  const css = options?.minify ? `${minifyCss(rawCss)}\n` : rawCss;
  const result: EmitCssResult = {
    css, backend, bytes: Buffer.byteLength(css, "utf8"),
    gzipBytes: gzipSync(Buffer.from(css, "utf8"), { level: 6 }).length,
    treeShaken: shouldTreeShake, layerOrder: [...LAYER_ORDER],
    emittedRoleRules: roleBaseRules.length + roleVariantRules.length,
    emittedLayoutRules: layoutRules.length,
  };
  if (EMIT_CSS_CACHE.size >= 128) EMIT_CSS_CACHE.clear();
  EMIT_CSS_CACHE.set(cacheKey, result);
  return result;
}

function collectLiterals(expr: ts.Expression): string[] | null {
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text.split(/\s+/).filter(Boolean);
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
  if (ts.isParenthesizedExpression(expr)) return collectPossibleLiterals(expr.expression);
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text.split(/\s+/).filter(Boolean);
  if (ts.isTemplateExpression(expr)) return [...expr.head.text.split(/\s+/).filter(Boolean), ...expr.templateSpans.flatMap((s) => [...collectPossibleLiterals(s.expression), ...s.literal.text.split(/\s+/).filter(Boolean)])];
  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return collectPossibleLiterals(expr.right);
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) return [...collectPossibleLiterals(expr.left), ...collectPossibleLiterals(expr.right)];
  }
  if (ts.isObjectLiteralExpression(expr)) {
    return expr.properties.flatMap((p) => {
      if (!ts.isPropertyAssignment(p)) return [];
      if (ts.isStringLiteral(p.name) || ts.isNoSubstitutionTemplateLiteral(p.name)) return p.name.text.split(/\s+/).filter(Boolean);
      return ts.isIdentifier(p.name) ? [p.name.text] : [];
    });
  }
  if (ts.isArrayLiteralExpression(expr)) return expr.elements.flatMap((el) => (ts.isExpression(el) ? collectPossibleLiterals(el) : []));
  if (ts.isConditionalExpression(expr)) return [...collectPossibleLiterals(expr.whenTrue), ...collectPossibleLiterals(expr.whenFalse)];
  if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) && ["cn", "clsx", "cx", "twMerge", "classNames", "classnames"].includes(expr.expression.text)) {
    return expr.arguments.flatMap(collectPossibleLiterals);
  }
  return [];
}

interface TextEdit { readonly start: number; readonly end: number; readonly text: string; }

function applyEdits(code: string, edits: TextEdit[]): string {
  if (edits.length === 0) return code;
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  const chunks: string[] = [];
  let cursor = 0;
  for (const e of edits) {
    chunks.push(code.slice(cursor, e.start), e.text);
    cursor = e.end;
  }
  chunks.push(code.slice(cursor));
  return chunks.join("");
}

function tryFastTransformSource(code: string, relFile: string, contract: CompiledContract, devInstrumentation: boolean): TransformResult | null {
  const scanned = scanFastJsx(code, { collectKikuCalls: true });
  if (!scanned) return null;
  const edits: TextEdit[] = [], usedUtilities = new Set<string>(), usedElements = new Set<string>();
  let staticFolds = 0, instrumentedElements = 0, needsFallback = false;

  const walk = (nodes: readonly FastJsxNode[]) => {
    for (const node of nodes) {
      const lowerTag = node.tag.toLowerCase();
      if (lowerTag.includes("-")) usedElements.add(lowerTag);
      const clsAttr = node.attrs.get("className") ?? node.attrs.get("class");
      if (clsAttr?.kind === "str") {
        for (const cls of clsAttr.value.split(/\s+/)) if (cls) usedUtilities.add(cls);
      } else if (clsAttr?.kind === "expr") {
        const trimmed = clsAttr.value.trim();
        if (!trimmed.startsWith("kiku(")) {
          const parsed = extractFastClassesFromExpr(trimmed);
          if (!parsed) { needsFallback = true; return; }
          for (const cls of parsed.classes) usedUtilities.add(cls);
        }
      }
      if (devInstrumentation && /^[a-z][a-z0-9-]*$/.test(node.tag) && !NON_INSTRUMENTED_TAGS.has(node.tag) && !node.attrs.has("data-kiku-src")) {
        edits.push({ start: node.tagEnd, end: node.tagEnd, text: ` data-kiku-src="${relFile}:${node.line}"` });
        instrumentedElements++;
      }
      if (node.children.length > 0) { walk(node.children); if (needsFallback) return; }
    }
  };
  walk(scanned.roots);
  if (needsFallback) return null;

  for (const call of scanned.kikuCalls) {
    const merged: Record<string, string> = { ...(contract.roles[call.role]?.defaultVariants ?? {}), ...call.variants };
    const classes = [`k-${call.role}`];
    usedUtilities.add(`k-${call.role}`);
    for (const [vk, vv] of Object.entries(merged)) { const vc = `k-${call.role}--${vk}-${vv}`; classes.push(vc); usedUtilities.add(vc); }
    for (const ex of call.extras) { classes.push(ex); usedUtilities.add(ex); }
    edits.push({ start: call.start, end: call.end, text: JSON.stringify(classes.join(" ").trim()) });
    staticFolds++;
  }
  return { code: applyEdits(code, edits), staticFolds, dynamicLookups: 0, instrumentedElements, usedUtilities: Array.from(usedUtilities), usedElements: Array.from(usedElements) };
}

export function transformSource(
  code: string,
  filePath: string,
  contract: CompiledContract,
  options?: { devInstrumentation?: boolean; cwd?: string }
): TransformResult {
  if (isTemplateFile(filePath)) {
    const parsed = parseTemplateFile(code, filePath);
    return { code, staticFolds: 0, dynamicLookups: 0, instrumentedElements: 0, usedUtilities: parsed.allUtilities, usedElements: parsed.usedElements };
  }
  const relFile = options?.cwd ? relative(options.cwd, filePath) || filePath : filePath;
  const devInstrumentation = Boolean(options?.devInstrumentation);
  const fast = tryFastTransformSource(code, relFile, contract, devInstrumentation);
  if (fast) return fast;

  const sf = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true, filePath.endsWith(".tsx") || filePath.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const edits: TextEdit[] = [], usedUtilities = new Set<string>(), usedElements = new Set<string>();
  let staticFolds = 0, dynamicLookups = 0, instrumentedElements = 0, hasLookupImport = false;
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
      const rawTag = node.tagName.getText(sf), lowerTag = rawTag.toLowerCase();
      if (lowerTag.includes("-")) usedElements.add(lowerTag);
      if (devInstrumentation && /^[a-z][a-z0-9-]*$/.test(rawTag) && !NON_INSTRUMENTED_TAGS.has(rawTag) &&
          !node.attributes.properties.some((p) => ts.isJsxAttribute(p) && ts.isIdentifier(p.name) && p.name.text === "data-kiku-src")) {
        const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        edits.push({ start: node.tagName.getEnd(), end: node.tagName.getEnd(), text: ` data-kiku-src="${relFile}:${pos.line + 1}"` });
        instrumentedElements++;
      }
    }
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && (node.name.text === "className" || node.name.text === "class") && node.initializer) {
      if (ts.isStringLiteral(node.initializer)) {
        for (const cls of node.initializer.text.split(/\s+/).filter(Boolean)) usedUtilities.add(cls);
      } else if (ts.isJsxExpression(node.initializer) && node.initializer.expression) {
        const expr = node.initializer.expression;
        if (!ts.isCallExpression(expr) || !ts.isIdentifier(expr.expression) || expr.expression.text !== "kiku") {
          for (const cls of collectPossibleLiterals(expr)) usedUtilities.add(cls);
        }
      }
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "kiku") {
      const [roleArg, variantArg, ...extraArgs] = node.arguments;
      let canStaticFold = Boolean(roleArg && ts.isStringLiteral(roleArg));
      const roleName = roleArg && ts.isStringLiteral(roleArg) ? roleArg.text : "";
      if (roleName) usedUtilities.add(`k-${roleName}`);
      else if (roleArg) for (const r of collectPossibleLiterals(roleArg)) if (r in contract.roles) usedUtilities.add(`k-${r}`);

      const staticVariants: Record<string, string> = {};
      if (variantArg && !(ts.isIdentifier(variantArg) && variantArg.text === "undefined")) {
        if (ts.isObjectLiteralExpression(variantArg)) {
          for (const prop of variantArg.properties) {
            if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && ts.isStringLiteral(prop.initializer)) staticVariants[prop.name.text] = prop.initializer.text;
            else canStaticFold = false;
          }
        } else canStaticFold = false;
      }
      const staticExtras: string[] = [];
      for (const extra of extraArgs) {
        const lits = collectLiterals(extra);
        if (lits) { staticExtras.push(...lits); for (const c of lits) usedUtilities.add(c); }
        else { canStaticFold = false; for (const c of collectPossibleLiterals(extra)) usedUtilities.add(c); }
      }
      if (canStaticFold) {
        const merged: Record<string, string> = { ...(contract.roles[roleName]?.defaultVariants ?? {}), ...staticVariants };
        const classes = [`k-${roleName}`];
        for (const [vk, vv] of Object.entries(merged)) { const vc = `k-${roleName}--${vk}-${vv}`; classes.push(vc); usedUtilities.add(vc); }
        classes.push(...staticExtras);
        edits.push({ start: node.getStart(sf), end: node.getEnd(), text: JSON.stringify(classes.join(" ").trim()) });
        staticFolds++;
      } else {
        edits.push({ start: node.expression.getStart(sf), end: node.expression.getEnd(), text: "__kikuLookup" });
        dynamicLookups++;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  if (dynamicLookups > 0 && !hasLookupImport) {
    if (kikuImportDecl?.importClause?.namedBindings && ts.isNamedImports(kikuImportDecl.importClause.namedBindings)) {
      const last = kikuImportDecl.importClause.namedBindings.elements.at(-1);
      if (last) edits.push({ start: last.getEnd(), end: last.getEnd(), text: ", __kikuLookup" });
    } else edits.push({ start: 0, end: 0, text: 'import { __kikuLookup } from "kiku/ui";\n' });
  }
  return { code: applyEdits(code, edits), staticFolds, dynamicLookups, instrumentedElements, usedUtilities: Array.from(usedUtilities), usedElements: Array.from(usedElements) };
}
