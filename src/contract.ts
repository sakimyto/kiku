import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import * as nodeModule from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { parseCssColor } from "./color.ts";
import { parseDtcgTokens } from "./dtcg.ts";
import { parseFigmaVariablesJson } from "./exporters.ts";
import { KIKU_PRESETS, type KikuPresetName } from "./presets.ts";
import { canonicalPath, isWithin } from "./source-walker.ts";
import type {
  AestheticsContract,
  CanonicalState,
  CompiledContract,
  ContractInput,
  DomAdapterKind,
  InteractionRole,
  InteractionSpec,
  LayerName,
  MotionSpec,
  NormalizedColor,
  ThemeId,
  ThemeSwitchStrategy,
} from "./types.ts";

export const DEFAULT_LAYERS: readonly LayerName[] = [
  "base",
  "sticky",
  "popover",
  "backdrop",
  "modal",
  "toast",
] as LayerName[];

export const DEFAULT_MOTION_TOKENS: Readonly<Record<string, MotionSpec>> = {
  snap: {
    durationMs: 120,
    easing: [0.2, 0, 0, 1],
    properties: ["opacity", "transform", "background-color", "color"],
  },
  overlay: {
    durationMs: 180,
    easing: [0.2, 0, 0, 1],
    properties: ["opacity", "transform"],
  },
};

export const DEFAULT_INTERACTIONS: Readonly<Record<InteractionRole, InteractionSpec>> = {
  button: {
    role: "button",
    states: ["default", "hover", "active", "focus-visible", "disabled", "loading"],
    transitions: {
      default: ["hover", "focus-visible", "disabled", "loading"],
      hover: ["default", "active"],
      active: ["hover", "default"],
    },
    slots: {
      root: {
        required: true,
        requiredStyleStates: ["default", "hover", "focus-visible", "disabled"],
      },
    },
    invariants: [
      "tap-target-min-size",
      "computed-contrast-aa",
      "focus-ring-visible",
      "no-text-clip",
      "no-anti-hack-regression",
    ],
  },
  input: {
    role: "input",
    states: ["default", "focus-visible", "disabled", "invalid"],
    transitions: {
      default: ["focus-visible", "disabled", "invalid"],
      "focus-visible": ["default", "invalid"],
    },
    slots: {
      root: {
        required: true,
        requiredStyleStates: ["default", "focus-visible", "disabled", "invalid"],
      },
    },
    invariants: [
      "tap-target-min-size",
      "computed-contrast-aa",
      "focus-ring-visible",
      "no-unintended-overlap",
      "no-anti-hack-regression",
    ],
  },
  dialog: {
    role: "dialog",
    states: ["closed", "opening", "open", "closing"],
    transitions: {
      closed: ["opening", "open"],
      opening: ["open"],
      open: ["closing", "closed"],
      closing: ["closed"],
    },
    slots: {
      trigger: { required: true, requiredStyleStates: ["focus-visible"] },
      backdrop: { required: false, requiredStyleStates: ["open"], requiredLayer: "backdrop" },
      panel: {
        required: true,
        requiredStyleStates: ["open", "closing"],
        requiredLayer: "modal",
      },
      title: { required: true, requiredStyleStates: ["default"] },
      close: { required: false, requiredStyleStates: ["focus-visible"] },
    },
    invariants: [
      "panel-within-viewport",
      "panel-above-backdrop-layer",
      "focus-moves-inside-panel-on-open",
      "escape-closes-and-restores-focus",
      "reduced-motion-respected",
      "no-anti-hack-regression",
    ],
  },
  popover: {
    role: "popover",
    states: ["closed", "open"],
    transitions: { closed: ["open"], open: ["closed"] },
    slots: {
      trigger: { required: true, requiredStyleStates: ["expanded", "focus-visible"] },
      panel: {
        required: true,
        requiredStyleStates: ["open"],
        requiredLayer: "popover",
        forbiddenAncestorOverflowHidden: true,
      },
    },
    invariants: [
      "panel-within-viewport",
      "panel-not-clipped-by-ancestor-overflow",
      "escape-closes-and-restores-focus",
      "reduced-motion-respected",
      "no-anti-hack-regression",
    ],
  },
  tabs: {
    role: "tabs",
    states: ["default", "selected", "disabled"],
    transitions: { default: ["selected", "disabled"], selected: ["default"] },
    slots: {
      list: { required: true, requiredStyleStates: ["default"] },
      tab: { required: true, requiredStyleStates: ["selected", "focus-visible", "disabled"] },
      panel: { required: true, requiredStyleStates: ["selected"] },
    },
    invariants: [
      "tap-target-min-size",
      "computed-contrast-aa",
      "no-horizontal-scroll",
      "no-anti-hack-regression",
    ],
  },
  menu: {
    role: "menu",
    states: ["closed", "open", "highlighted", "disabled"],
    transitions: { closed: ["open"], open: ["closed", "highlighted"] },
    slots: {
      trigger: { required: true, requiredStyleStates: ["expanded", "focus-visible"] },
      panel: {
        required: true,
        requiredStyleStates: ["open"],
        requiredLayer: "popover",
        forbiddenAncestorOverflowHidden: true,
      },
      item: { required: true, requiredStyleStates: ["highlighted", "disabled"] },
    },
    invariants: [
      "panel-within-viewport",
      "panel-not-clipped-by-ancestor-overflow",
      "escape-closes-and-restores-focus",
      "tap-target-min-size",
      "no-anti-hack-regression",
    ],
  },
};

export const DEFAULT_DOM_ADAPTERS: Readonly<
  Record<DomAdapterKind, Readonly<Partial<Record<CanonicalState, string>>>>
> = {
  native: {
    open: "[open], :popover-open",
    opening: "@starting-style",
    expanded: '[aria-expanded="true"]',
    selected: '[aria-selected="true"]',
    highlighted: ":focus-visible",
    invalid: ':invalid, [aria-invalid="true"]',
    disabled: ':disabled, [aria-disabled="true"]',
    "focus-visible": ":focus-visible",
  },
  "base-ui": {
    open: "[data-open]",
    opening: "[data-starting-style]",
    closing: "[data-ending-style]",
    expanded: "[data-popup-open]",
    selected: "[data-selected]",
    highlighted: "[data-highlighted]",
    invalid: "[data-invalid]",
    disabled: "[data-disabled]",
    "focus-visible": ":focus-visible",
  },
  radix: {
    open: '[data-state="open"]',
    opening: '[data-state="open"]',
    closing: '[data-state="closed"]',
    expanded: '[data-state="open"], [aria-expanded="true"]',
    selected: '[data-state="active"], [aria-selected="true"]',
    highlighted: "[data-highlighted]",
    invalid: '[data-invalid], [aria-invalid="true"]',
    disabled: "[data-disabled], :disabled",
    "focus-visible": ":focus-visible",
  },
  "ark-zag": {
    open: '[data-state="open"]',
    opening: '[data-state="open"]',
    closing: '[data-state="closed"]',
    expanded: '[data-state="open"], [aria-expanded="true"]',
    selected: '[data-state="checked"], [aria-selected="true"]',
    highlighted: "[data-highlighted]",
    invalid: '[data-invalid], [aria-invalid="true"]',
    disabled: "[data-disabled], :disabled",
    "focus-visible": ":focus-visible",
  },
};

export interface DesignMdTokens {
  readonly colors: Record<string, string>;
  readonly spacing: Record<string, number>;
  readonly radius: Record<string, number>;
  readonly typography: Record<string, { fontSizePx: number; lineHeight: number }>;
}

function parsePxValue(raw: string): number | null {
  const s = raw.trim().replace(/^["']|["']$/g, "");
  if (s.endsWith("px")) return Number(s.slice(0, -2));
  if (s.endsWith("rem")) return Number(s.slice(0, -3)) * 16;
  const num = Number(s);
  return Number.isFinite(num) ? num : null;
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function readTextFile(filePath: string): string {
  return stripBom(readFileSync(filePath, "utf8"));
}

export function parseDesignMd(markdown: string): DesignMdTokens {
  const colors: Record<string, string> = {};
  const spacing: Record<string, number> = {};
  const radius: Record<string, number> = {};
  const typography: Record<string, { fontSizePx: number; lineHeight: number }> = {};

  const fmMatch = stripBom(markdown).match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fmMatch) return { colors, spacing, radius, typography };

  const lines = fmMatch[1]!.split(/\r?\n/);
  let section: string | null = null;
  let subKey: string | null = null;

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const indent = line.match(/^(\s*)/)?.[1]?.length ?? 0;
    const trimmed = line.trim();
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx === -1) continue;

    const key = trimmed.slice(0, colonIdx).trim();
    const val = trimmed.slice(colonIdx + 1).trim().replace(/^["']|["']$/g, "");

    if (indent === 0) {
      section = key;
      subKey = null;
      continue;
    }

    if (indent === 2) {
      if (section === "colors" && val) {
        colors[key] = val;
      } else if (section === "spacing" && val) {
        const px = parsePxValue(val);
        if (px !== null) spacing[key] = px;
      } else if ((section === "rounded" || section === "radius") && val) {
        const px = parsePxValue(val);
        if (px !== null) radius[key] = px;
      } else if (section === "typography") {
        subKey = key;
        typography[key] = { fontSizePx: 16, lineHeight: 1.5 };
      }
      continue;
    }

    if (indent >= 4 && section === "typography" && subKey && typography[subKey]) {
      if (key === "fontSize") {
        const px = parsePxValue(val);
        if (px !== null) typography[subKey]!.fontSizePx = px;
      } else if (key === "lineHeight") {
        const num = Number(val);
        if (Number.isFinite(num)) typography[subKey]!.lineHeight = num;
      }
    }
  }

  return { colors, spacing, radius, typography };
}

export interface ThemeCssTokens {
  readonly lightColors: Record<string, string>;
  readonly darkColors: Record<string, string>;
  readonly extraThemeColors: Record<string, Record<string, string>>;
  readonly spacing: Record<string, number>;
  readonly radius: Record<string, number>;
  readonly textSizes: Record<string, number>;
  readonly textSizeNames: readonly string[];
  readonly textLineHeights: Record<string, number>;
  readonly detectedDefaultTheme?: "light" | "dark";
}

export function readCssWithLocalImports(
  absPath: string,
  visited = new Set<string>(),
  dependencies?: Set<string>,
  containmentRoot?: string
): string {
  const resolved = resolve(absPath);
  dependencies?.add(resolved);
  if (!existsSync(resolved)) return "";
  const canonical = realpathSync(resolved);
  const canonBoundary = containmentRoot ? canonicalPath(containmentRoot) : undefined;
  if (canonBoundary && !isWithin(canonBoundary, canonical)) return "";
  if (visited.has(canonical)) return "";
  visited.add(canonical);
  const raw = readTextFile(resolved);
  const dir = dirname(resolved);
  return raw.replace(
    /@import\s+(?:url\(\s*)?["'](\.[^"']+)["']\s*\)?[^;]*;/g,
    (full, relTarget: string) => {
      const targetPath = resolve(dir, relTarget);
      dependencies?.add(targetPath);
      if (!existsSync(targetPath)) return full;
      if (canonBoundary && !isWithin(canonBoundary, canonicalPath(targetPath))) return "";
      return `\n${readCssWithLocalImports(targetPath, visited, dependencies, containmentRoot)}\n`;
    }
  );
}

export function parseTailwindThemeCss(css: string): ThemeCssTokens {
  const rootColors: Record<string, string> = {};
  const explicitLightColors: Record<string, string> = {};
  const darkColors: Record<string, string> = {};
  const extraThemeColors: Record<string, Record<string, string>> = {};
  const spacing: Record<string, number> = {};
  const radius: Record<string, number> = {};
  const textSizes: Record<string, number> = Object.create(null);
  const textSizeNames = new Set<string>();
  const textLineHeights: Record<string, number> = Object.create(null);
  const rawVarsByScope: Record<string, Record<string, string>> = {};

  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");

  const isConcreteColor = (v: string): boolean => {
    const s = v.trim().toLowerCase();
    if (!s || s.includes("var(") || s.includes("color-mix(")) return false;
    return (
      s === "white" ||
      s === "black" ||
      s === "transparent" ||
      /^#[0-9a-f]{3,8}$/.test(s) ||
      /^(?:rgb|rgba|hsl|hsla|oklch)\(.+\)$/.test(s)
    );
  };

  const resolveVar = (scope: string, val: string, selfName?: string, depth = 0): string => {
    if (depth > 5) return val;
    const m = val.match(/^var\(\s*--([a-zA-Z0-9_-]+)(?:\s*,\s*([^)]+))?\s*\)$/);
    if (!m) return val;
    const ref = m[1]!;
    if (ref === selfName) return val;
    const found =
      rawVarsByScope[scope]?.[ref] ??
      rawVarsByScope["__root"]?.[ref] ??
      m[2]?.trim();
    return found ? resolveVar(scope, found, ref, depth + 1) : val;
  };

  const extractVars = (
    block: string,
    targetColors: Record<string, string>,
    collectPrimitives: boolean,
    scope: string
  ) => {
    rawVarsByScope[scope] ??= {};
    const varRegex = /--([a-zA-Z0-9_-]+)\s*:\s*([^;]+)(?:;|$)/g;
    const entries: Array<[string, string]> = [];
    let m: RegExpExecArray | null;
    while ((m = varRegex.exec(block)) !== null) {
      const name = m[1]!;
      const value = m[2]!.trim();
      if (value === "initial") continue;
      // Avoid overwriting concrete var with self-referential `@theme inline reference` alias
      if (value !== `var(--${name})`) {
        rawVarsByScope[scope]![name] = value;
      }
      entries.push([name, value]);
    }
    for (const [name, rawValue] of entries) {
      const value = resolveVar(scope, rawValue, name);
      if (name.startsWith("color-")) {
        if (!isConcreteColor(value)) continue;
        targetColors[name.slice("color-".length)] = value;
      } else if (collectPrimitives && name.startsWith("spacing-")) {
        const px = parsePxValue(value);
        if (px !== null) spacing[name.slice("spacing-".length)] = px;
      } else if (collectPrimitives && name.startsWith("radius-")) {
        const px = parsePxValue(value);
        if (px !== null) radius[name.slice("radius-".length)] = px;
      } else if (collectPrimitives && name.startsWith("text-") && !name.startsWith("text-shadow-")) {
        const [key, suffix] = name.slice("text-".length).split("--");
        if (!key) continue;
        if (suffix === undefined) {
          textSizeNames.add(key);
          const px = parsePxValue(value);
          if (px !== null && Number.isFinite(px)) textSizes[key] = px;
          else delete textSizes[key];
        } else if (suffix === "line-height") {
          const height = Number(value);
          if (Number.isFinite(height) && height >= 0) textLineHeights[key] = height;
          else delete textLineHeights[key];
        }
      }
    }
  };

  // String-aware brace matcher (`clean` already stripped CSS block comments).
  const findMatchingBrace = (css: string, openIdx: number): number => {
    let depth = 1;
    let i = openIdx + 1;
    const n = css.length;
    while (i < n && depth > 0) {
      const ch = css[i]!;
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"' || ch === "'") {
        const q = ch;
        i++;
        while (i < n && css[i] !== q) {
          if (css[i] === "\\") i += 2;
          else i++;
        }
        if (i < n) i++;
        continue;
      }
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
      i++;
    }
    return depth === 0 ? i - 1 : -1;
  };

  const hasBareRootSelector = (selectorList: string): boolean => {
    let part = "";
    let parenDepth = 0;
    let bracketDepth = 0;
    let quote: string | null = null;
    const parts: string[] = [];
    for (let i = 0; i < selectorList.length; i++) {
      const ch = selectorList[i]!;
      if (quote) {
        part += ch;
        if (ch === "\\") {
          if (i + 1 < selectorList.length) part += selectorList[++i]!;
        } else if (ch === quote) {
          quote = null;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        part += ch;
      } else if (ch === "(") {
        parenDepth++;
        part += ch;
      } else if (ch === ")" && parenDepth > 0) {
        parenDepth--;
        part += ch;
      } else if (ch === "[") {
        bracketDepth++;
        part += ch;
      } else if (ch === "]" && bracketDepth > 0) {
        bracketDepth--;
        part += ch;
      } else if (ch === "," && parenDepth === 0 && bracketDepth === 0) {
        parts.push(part.trim());
        part = "";
      } else {
        part += ch;
      }
    }
    if (part.trim()) parts.push(part.trim());
    return parts.some((sel) => sel.toLowerCase() === ":root");
  };

  const extractMediaRootBlocks = (
    innerCss: string,
    target: Record<string, string>,
    scheme: string
  ) => {
    let i = 0;
    const n = innerCss.length;
    let stmtStart = 0;
    while (i < n) {
      const ch = innerCss[i]!;
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"' || ch === "'") {
        const q = ch;
        i++;
        while (i < n && innerCss[i] !== q) {
          if (innerCss[i] === "\\") i += 2;
          else i++;
        }
        if (i < n) i++;
        continue;
      }
      if (ch === ";") {
        stmtStart = i + 1;
        i++;
        continue;
      }
      if (ch === "{") {
        const closeIdx = findMatchingBrace(innerCss, i);
        if (closeIdx === -1) break;
        const prelude = innerCss.slice(stmtStart, i).trim();
        const body = innerCss.slice(i + 1, closeIdx);
        if (hasBareRootSelector(prelude)) {
          extractVars(body, target, false, scheme);
        }
        i = closeIdx + 1;
        stmtStart = i;
        continue;
      }
      i++;
    }
  };

  // Extract `@media ... (prefers-color-scheme: light|dark) ... { :root { ... } }` first and mask them out
  // so nested `:root` blocks are never mistaken for top-level default-theme `:root` declarations.
  let cleanWithoutMedia = clean;
  const mediaHeaderRe = /@media\b[^{};]*\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)[^{};]*\{/gi;
  const mediaSpans: Array<[number, number]> = [];
  let mm: RegExpExecArray | null;
  while ((mm = mediaHeaderRe.exec(clean)) !== null) {
    const scheme = mm[1]!.toLowerCase();
    const openBraceIdx = mm.index + mm[0].length - 1;
    const closeBraceIdx = findMatchingBrace(clean, openBraceIdx);
    if (closeBraceIdx !== -1) {
      const inner = clean.slice(openBraceIdx + 1, closeBraceIdx);
      const target = scheme === "dark" ? darkColors : explicitLightColors;
      extractMediaRootBlocks(inner, target, scheme);
      mediaSpans.push([mm.index, closeBraceIdx + 1]);
      mediaHeaderRe.lastIndex = closeBraceIdx + 1;
    }
  }
  if (mediaSpans.length > 0) {
    let masked = "";
    let cursor = 0;
    for (const [s, e] of mediaSpans) {
      masked += clean.slice(cursor, s) + " ".repeat(e - s);
      cursor = e;
    }
    masked += clean.slice(cursor);
    cleanWithoutMedia = masked;
  }

  const themeBlocks = cleanWithoutMedia.matchAll(
    /@theme(?:\s+(?:inline|static|reference|default))*\s*\{([\s\S]*?)\}/g
  );
  for (const m of themeBlocks) {
    extractVars(m[1]!, rootColors, true, "__root");
  }

  const rootBlocks = cleanWithoutMedia.matchAll(/:root\s*\{([\s\S]*?)\}/g);
  for (const m of rootBlocks) {
    extractVars(m[1]!, rootColors, true, "__root");
  }

  const lightBlocks = cleanWithoutMedia.matchAll(
    /(?:(?:html)?\.light|\[data-theme=["']light["']\])\s*\{([\s\S]*?)\}/g
  );
  for (const m of lightBlocks) {
    extractVars(m[1]!, explicitLightColors, false, "light");
  }

  const darkBlocks = cleanWithoutMedia.matchAll(
    /(?:(?:html)?\.dark|\[data-theme=["']dark["']\])\s*\{([\s\S]*?)\}/g
  );
  for (const m of darkBlocks) {
    extractVars(m[1]!, darkColors, false, "dark");
  }

  const attrThemeBlocks = cleanWithoutMedia.matchAll(/\[data-theme=["']([^"']+)["']\]\s*\{([\s\S]*?)\}/g);
  for (const m of attrThemeBlocks) {
    const tName = m[1]!;
    if (tName === "light" || tName === "dark") continue;
    extraThemeColors[tName] ??= {};
    extractVars(m[1] ? m[2]! : "", extraThemeColors[tName]!, false, tName);
  }

  const classThemeBlocks = cleanWithoutMedia.matchAll(/\.theme-([a-zA-Z0-9_-]+)\s*\{([\s\S]*?)\}/g);
  for (const m of classThemeBlocks) {
    const tName = m[1]!;
    if (tName === "light" || tName === "dark") continue;
    extraThemeColors[tName] ??= {};
    extractVars(m[2]!, extraThemeColors[tName]!, false, tName);
  }

  const hasExplicitLight = Object.keys(explicitLightColors).length > 0;
  const hasExplicitDark = Object.keys(darkColors).length > 0;
  const isDarkDefault = hasExplicitLight && !hasExplicitDark && Object.keys(rootColors).length > 0;

  if (isDarkDefault) {
    return {
      lightColors: explicitLightColors,
      darkColors: rootColors,
      extraThemeColors,
      spacing,
      radius,
      textSizes,
      textSizeNames: [...textSizeNames],
      textLineHeights,
      detectedDefaultTheme: "dark",
    };
  }

  const lightColors: Record<string, string> = { ...rootColors, ...explicitLightColors };
  return {
    lightColors,
    darkColors,
    extraThemeColors,
    spacing,
    radius,
    textSizes,
    textSizeNames: [...textSizeNames],
    textLineHeights,
    detectedDefaultTheme: "light",
  };
}

function classifyColorRole(
  tokenName: string
): { bucket: "surfaces" | "inks" | "borders"; key: string } {
  if (tokenName === "bg" || tokenName === "background") {
    return { bucket: "surfaces", key: "canvas" };
  }
  if (tokenName === "surface") {
    return { bucket: "surfaces", key: "card" };
  }
  if (tokenName === "text" || tokenName === "foreground") {
    return { bucket: "inks", key: "primary" };
  }
  if (tokenName === "border") {
    return { bucket: "borders", key: "default" };
  }
  if (tokenName.startsWith("surface-")) {
    return { bucket: "surfaces", key: tokenName.slice("surface-".length) };
  }
  if (tokenName.startsWith("bg-")) {
    return { bucket: "surfaces", key: tokenName.slice("bg-".length) };
  }
  if (tokenName.startsWith("ink-")) {
    return { bucket: "inks", key: tokenName.slice("ink-".length) };
  }
  if (tokenName.startsWith("text-")) {
    return { bucket: "inks", key: tokenName.slice("text-".length) };
  }
  if (tokenName.startsWith("border-")) {
    return { bucket: "borders", key: tokenName.slice("border-".length) };
  }
  if (/(canvas|card|surface|overlay|accent|danger|neutral)/.test(tokenName)) {
    return { bucket: "surfaces", key: tokenName };
  }
  if (/(border|ring|outline|divider)/.test(tokenName)) {
    return { bucket: "borders", key: tokenName };
  }
  return { bucket: "inks", key: tokenName };
}

const contractDepsByPath = new Map<string, Set<string>>();
let reloadId = 0;
const KIKU_SELF_DIR = dirname(fileURLToPath(import.meta.url));
const KIKU_SELF_ENTRYPOINTS = new Set(
  ["index.ts", "index.js", "contract.ts", "contract.js", "types.ts", "types.js"]
    .map(name => resolve(KIKU_SELF_DIR, name))
    .flatMap(p => existsSync(p) ? [p, realpathSync(p)] : [p]),
);

export function getContractDependencies(contractPath: string): readonly string[] {
  const path = resolve(contractPath);
  const deps = contractDepsByPath.get(path) ?? (existsSync(path) ? contractDepsByPath.get(realpathSync(path)) : undefined);
  return deps ? [...deps] : [];
}

function isLocalSpecifier(spec: string): boolean {
  return spec.startsWith(".") || spec.startsWith("file:") || isAbsolute(spec);
}

function localModulePath(spec: string, parent: string): string {
  return isAbsolute(spec) ? spec : fileURLToPath(new URL(spec, pathToFileURL(parent)));
}

class ContractContainmentError extends Error {}

const cjsRequire = nodeModule.createRequire(import.meta.url);
function collectLocalCjsGraph(
  entryPath: string,
  seen = new Set<string>(),
  canonBoundary?: string
): Set<string> {
  const canonical = existsSync(entryPath) ? realpathSync(entryPath) : canonicalPath(entryPath);
  if (canonBoundary && !isWithin(canonBoundary, canonical)) {
    throw new ContractContainmentError(`Contract import resolves outside workspace root: ${entryPath}`);
  }
  if (seen.has(canonical)) return seen;
  seen.add(canonical);
  for (const key of [entryPath, canonical]) {
    const cached = cjsRequire.cache[key];
    if (cached?.children) {
      for (const child of cached.children) {
        if (child?.filename && !child.filename.split(sep).includes("node_modules")) {
          collectLocalCjsGraph(child.filename, seen, canonBoundary);
        }
      }
    }
  }
  if (/\.(?:cjs|js)$/i.test(canonical) && existsSync(canonical)) {
    try {
      const sf = ts.createSourceFile(canonical, readFileSync(canonical, "utf8"), ts.ScriptTarget.ES2022, true);
      const visit = (node: ts.Node) => {
        if (
          ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "require" &&
          node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0]!)
        ) {
          const spec = node.arguments[0]!.text;
          if (isLocalSpecifier(spec)) {
            const rawTarget = localModulePath(spec, canonical);
            if (canonBoundary && !isWithin(canonBoundary, canonicalPath(rawTarget))) {
              throw new ContractContainmentError(`Contract import resolves outside workspace root: ${spec}`);
            }
            try {
              let dep: string;
              try {
                dep = nodeModule.createRequire(canonical).resolve(spec);
              } catch {
                dep = resolveLocalModule(rawTarget);
              }
              const depCanonical = existsSync(dep) ? realpathSync(dep) : canonicalPath(dep);
              if (canonBoundary && !isWithin(canonBoundary, depCanonical)) {
                throw new ContractContainmentError(`Contract import resolves outside workspace root: ${spec}`);
              }
              if (!depCanonical.split(sep).includes("node_modules")) {
                collectLocalCjsGraph(depCanonical, seen, canonBoundary);
              }
            } catch (err) {
              if (err instanceof ContractContainmentError) throw err;
              // Dynamic or missing optional require target; runtime decides.
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    } catch (err) {
      if (err instanceof ContractContainmentError) throw err;
      // Unreadable or non-JS CJS entry.
    }
  }
  return seen;
}

function freshCjsUrl(
  path: string,
  tag: string,
  dependencies?: Set<string>,
  cjsEntries?: Set<string>,
  containmentRoot?: string
): string {
  const canonical = existsSync(path) ? realpathSync(path) : path;
  const canonBoundary = containmentRoot ? canonicalPath(containmentRoot) : undefined;
  if (canonBoundary && !isWithin(canonBoundary, canonical)) {
    throw new ContractContainmentError(`Contract import resolves outside workspace root: ${path}`);
  }
  const graph = collectLocalCjsGraph(canonical, new Set(), canonBoundary);
  for (const file of graph) {
    delete cjsRequire.cache[file];
    dependencies?.add(file);
  }
  delete cjsRequire.cache[canonical];
  // Load via pure CommonJS (avoiding Node registerHooks' ESM-CJS re-export stub bug)
  // so transitive require("./b.cjs") executes fresh and populates require.cache.children.
  const loaded = cjsRequire(canonical);
  for (const file of collectLocalCjsGraph(canonical, new Set(), canonBoundary)) {
    dependencies?.add(file);
  }
  cjsEntries?.add(canonical);
  // Use ES2022 string-literal export aliases so valid CJS keys like `interface`, `public`,
  // or `default` never produce SyntaxError in ESM strict mode.
  const keys = loaded && (typeof loaded === "object" || typeof loaded === "function")
    ? Object.keys(loaded).filter(k => k !== "default" && k !== "__esModule")
    : [];
  const lines = [
    'import { createRequire as __kikuCr } from "node:module";',
    `const __kikuMod = __kikuCr(${JSON.stringify(pathToFileURL(canonical).href)})(${JSON.stringify(canonical)});`,
    "export default __kikuMod;",
    ...keys.map((k, i) => `const __kikuE${i} = __kikuMod[${JSON.stringify(k)}]; export { __kikuE${i} as ${JSON.stringify(k)} };`),
    `// ${tag} ${encodeURIComponent(canonical)}`,
  ];
  return "data:text/javascript;base64," + Buffer.from(lines.join("\n")).toString("base64");
}

function resolveLocalModule(path: string): string {
  const candidates = [
    path, path + ".ts", path + ".mts",
    ...(path.endsWith(".js") ? [path.slice(0, -3) + ".ts", path.slice(0, -3) + ".mts"] : []),
    path + ".js", path + ".mjs", path + ".cjs", path + ".json",
    resolve(path, "index.ts"), resolve(path, "index.mts"), resolve(path, "index.mjs"), resolve(path, "index.js"),
    resolve(path, "index.cjs"), resolve(path, "index.json"),
  ];
  const file = candidates.find(candidate => statSync(candidate, { throwIfNoEntry: false })?.isFile());
  if (!file) throw new Error(`Contract import does not exist: ${path}`);
  return file;
}

function stripUrlQuery(url: string): string {
  const idx = url.indexOf("?");
  return idx === -1 ? url : url.slice(0, idx);
}

function isDefineContractOnlyImport(node: ts.Node): boolean {
  if (!ts.isImportDeclaration(node) || node.importClause?.name) return false;
  const bindings = node.importClause?.namedBindings;
  return Boolean(
    bindings && ts.isNamedImports(bindings) && bindings.elements.length > 0
    && bindings.elements.every(e => (e.propertyName ?? e.name).text === "defineContract")
  );
}

function transpileAndCheckContract(source: string, file: string): string {
  const emitted = ts.transpileModule(source, {
    fileName: file, reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  const error = emitted.diagnostics?.[0];
  if (error) {
    const pos = error.file?.getLineAndCharacterOfPosition(error.start ?? 0);
    const message = ts.flattenDiagnosticMessageText(error.messageText, "\n");
    throw new Error(`Contract syntax error at ${file}:${(pos?.line ?? 0) + 1}:${(pos?.character ?? 0) + 1}: ${message}`);
  }
  return emitted.outputText;
}

function rewriteDefineContractImports(code: string, real: string): string {
  const js = ts.createSourceFile("contract.js", code, ts.ScriptTarget.ES2022, true);
  const edits: { start: number; end: number; text: string }[] = [];
  function visit(node: ts.Node) {
    if (isDefineContractOnlyImport(node) && ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      let isKiku = spec === "@sakimyto/kiku" || spec === "kiku";
      if (!isKiku && isLocalSpecifier(spec)) {
        try {
          const resolved = resolveLocalModule(localModulePath(spec, real));
          isKiku = KIKU_SELF_ENTRYPOINTS.has(realpathSync(resolved));
        } catch {
          isKiku = /(?:^|[\\/])src[\\/](?:index|types|contract)\.ts$/.test(spec);
        }
      }
      if (isKiku) {
        edits.push({
          start: node.moduleSpecifier.getStart(js),
          end: node.moduleSpecifier.end,
          text: JSON.stringify("data:text/javascript,export const defineContract = x => x"),
        });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(js);
  let out = code;
  for (const edit of edits.reverse()) {
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  }
  return out;
}

function pickEsmExportTarget(entry: unknown): string | undefined {
  if (typeof entry === "string") return entry;
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return undefined;
  const obj = entry as Record<string, unknown>;
  for (const key of ["import", "node", "default"]) {
    if (key in obj) {
      const found = pickEsmExportTarget(obj[key]);
      if (found) return found;
    }
  }
  return undefined;
}

function resolveBareSpecifierForDataLoader(spec: string, fromFile: string): string {
  if (nodeModule.isBuiltin(spec)) return spec.startsWith("node:") ? spec : "node:" + spec;
  // Walk up node_modules to honor ESM-only and dual "exports" ("import" before "require").
  const parts = spec.startsWith("@") ? spec.split("/").slice(0, 2) : [spec.split("/")[0]!];
  const pkgName = parts.join("/");
  const subpath = spec.length > pkgName.length ? "." + spec.slice(pkgName.length) : ".";
  let dir = dirname(fromFile);
  while (true) {
    const pkgDir = join(dir, "node_modules", pkgName);
    const pkgJsonPath = join(pkgDir, "package.json");
    if (existsSync(pkgJsonPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
          exports?: unknown;
          module?: string;
          main?: string;
        };
        if (pkg.exports !== undefined) {
          let target: string | undefined;
          if (typeof pkg.exports === "string") {
            target = subpath === "." ? pkg.exports : undefined;
          } else if (pkg.exports && typeof pkg.exports === "object") {
            const ex = pkg.exports as Record<string, unknown>;
            if (subpath in ex) target = pickEsmExportTarget(ex[subpath]);
            else if (subpath === ".") target = pickEsmExportTarget(ex);
          }
          if (target) {
            const full = resolve(pkgDir, target);
            if (statSync(full, { throwIfNoEntry: false })?.isFile()) return pathToFileURL(full).href;
          }
        }
      } catch {
        // fall through to createRequire
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const resolved = nodeModule.createRequire(fromFile).resolve(spec);
  return isAbsolute(resolved) ? pathToFileURL(resolved).href : "node:" + resolved;
}

function isEsmSource(filePath: string, sourceText: string): boolean {
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.ES2022, false);
  return ts.isExternalModule(sf);
}

function findCyclePath(edges: Map<string, Set<string>>, from: string, target: string): string[] | null {
  const visited = new Set<string>();
  const path: string[] = [];
  function dfs(node: string): boolean {
    if (node === target) {
      path.push(node);
      return true;
    }
    if (visited.has(node)) return false;
    visited.add(node);
    path.push(node);
    for (const next of edges.get(node) ?? []) {
      if (dfs(next)) return true;
    }
    path.pop();
    return false;
  }
  return dfs(from) ? path : null;
}

async function loadContractWithNodeHooks(
  absPath: string,
  dependencies: Set<string>,
  containmentRoot?: string
): Promise<ContractInput> {
  const realPath = existsSync(absPath) ? realpathSync(absPath) : absPath;
  const canonBoundary = containmentRoot ? canonicalPath(containmentRoot) : undefined;
  if (canonBoundary && !isWithin(canonBoundary, realPath)) {
    throw new Error(`Contract resolves outside workspace root: ${absPath}`);
  }
  const bareRoot = pathToFileURL(realPath).href;
  const origRoot = pathToFileURL(absPath).href;
  const tag = `?kiku_v=${++reloadId}`;
  const local = new Set<string>([bareRoot, origRoot]);
  const edges = new Map<string, Set<string>>();
  const cjsEntries = new Set<string>();
  dependencies.add(absPath);
  dependencies.add(realPath);

  const hook = nodeModule.registerHooks({
    resolve(specifier, context, next) {
      if (context.conditions?.includes("require")) return next(specifier, context);
      const parentBare = context.parentURL ? stripUrlQuery(context.parentURL) : undefined;
      if (parentBare && !parentBare.toLowerCase().endsWith(".cjs") && local.has(parentBare)
        && isLocalSpecifier(specifier)) {
        const parentFile = fileURLToPath(parentBare);
        const parentReal = existsSync(parentFile) ? realpathSync(parentFile) : parentFile;
        const dep = resolveLocalModule(localModulePath(specifier, parentReal));
        const canonical = realpathSync(dep);
        if (KIKU_SELF_ENTRYPOINTS.has(canonical)) {
          return next(specifier, context);
        }
        if (canonBoundary && !isWithin(canonBoundary, canonical)) {
          throw new Error(`Contract import resolves outside workspace root: ${specifier}`);
        }
        dependencies.add(dep);
        dependencies.add(canonical);
        const original = resolve(dirname(parentFile), relative(dirname(parentReal), dep));
        const sourcePath = existsSync(original) && realpathSync(original) === canonical ? original : dep;
        dependencies.add(sourcePath);

        const lowerDep = canonical.toLowerCase();
        const isCjsFile = lowerDep.endsWith(".cjs") || (lowerDep.endsWith(".js") && !isEsmSource(canonical, readFileSync(canonical, "utf8")));
        if (!isCjsFile && !lowerDep.endsWith(".json")) {
          if (canonical === parentReal) {
            throw new Error(`Cyclic contract import: ${parentReal} -> ${canonical}`);
          }
          const backPath = findCyclePath(edges, canonical, parentReal);
          if (backPath) {
            throw new Error(`Cyclic contract import: ${[parentReal, ...backPath].join(" -> ")}`);
          }
          let children = edges.get(parentReal);
          if (!children) {
            children = new Set();
            edges.set(parentReal, children);
          }
          children.add(canonical);
        }

        const canonicalUrl = pathToFileURL(canonical).href;
        if (!isCjsFile && !lowerDep.endsWith(".json")) {
          local.add(canonicalUrl);
          local.add(pathToFileURL(dep).href);
        }
        return {
          url: isCjsFile ? freshCjsUrl(canonical, tag, dependencies, cjsEntries, containmentRoot) : canonicalUrl + tag,
          shortCircuit: true,
        };
      }
      return next(specifier, context);
    },
    load(id, context, next) {
      if (context.format === "commonjs") return next(id, context);
      const bareId = stripUrlQuery(id);
      if (!local.has(bareId)) return next(id, context);
      const lower = bareId.toLowerCase();
      if (lower.endsWith(".json") || lower.endsWith(".cjs")) return next(id, context);
      if (!/\.(ts|mts|js|mjs)$/.test(lower)) return next(id, context);
      const filePath = fileURLToPath(bareId);
      const sourceText = readFileSync(filePath, "utf8");
      if (lower.endsWith(".js") && !isEsmSource(filePath, sourceText)) {
        return next(id, context);
      }
      const transpiled = transpileAndCheckContract(sourceText, filePath);
      const rewritten = rewriteDefineContractImports(transpiled, filePath);
      return { format: "module", shortCircuit: true, source: rewritten };
    },
  });
  try {
    const mod = await import(bareRoot + tag);
    return (mod.default ?? mod.contract ?? {}) as ContractInput;
  } finally {
    for (const entry of cjsEntries) {
      for (const file of collectLocalCjsGraph(entry)) dependencies.add(file);
    }
    hook.deregister();
  }
}

async function parseContractTsText(
  text: string,
  path = resolve("preset.ts"),
  dependencies = new Set<string>(),
  containmentRoot?: string,
  redirectConsoleToStderr?: boolean
): Promise<ContractInput> {
  const urls = new Map<string, string>();
  const cjsEntries = new Set<string>();
  const generation = ++reloadId;
  const canonBoundary = containmentRoot ? canonicalPath(containmentRoot) : undefined;
  let consoleShimUrl: string | undefined;
  if (redirectConsoleToStderr) {
    const nativeConsoleMod = await import("node:console");
    const keepNative = new Set(["Console", "context", "createTask"]);
    const keys = Object.keys(nativeConsoleMod).filter((k) => k !== "default");
    const shimLines = [
      'import * as __kikuNative from "node:console";',
      "const __kikuGlobal = globalThis.console;",
      ...keys.map((k, i) => {
        const keyJson = JSON.stringify(k);
        const expr = keepNative.has(k)
          ? `__kikuNative[${keyJson}]`
          : `(typeof __kikuGlobal[${keyJson}] === "function" ? __kikuGlobal[${keyJson}] : __kikuNative[${keyJson}])`;
        return `const __kikuE${i} = ${expr}; export { __kikuE${i} as ${keyJson} };`;
      }),
      "const __kikuDefault = Object.create(Object.getPrototypeOf(__kikuGlobal));",
      ...keys.map((k, i) => `__kikuDefault[${JSON.stringify(k)}] = __kikuE${i};`),
      "export default __kikuDefault;",
      `// ${generation} kiku-console-shim`,
    ];
    consoleShimUrl = "data:text/javascript;base64," + Buffer.from(shimLines.join("\n")).toString("base64");
  }

  function moduleUrl(source: string, file: string, real: string, stack: readonly string[]): string {
    const emittedText = transpileAndCheckContract(source, file);
    const js = ts.createSourceFile("contract.js", emittedText, ts.ScriptTarget.ES2022, true);
    const edits: { start: number; end: number; text: string }[] = [];
    let needsMetaShim = false;
    function visit(node: ts.Node) {
      if (ts.isPropertyAccessExpression(node) && ts.isMetaProperty(node.expression)
        && node.expression.keywordToken === ts.SyntaxKind.ImportKeyword
        && node.expression.name.text === "meta") {
        if (node.name.text === "url") {
          needsMetaShim = true;
          edits.push({ start: node.getStart(js), end: node.end, text: "__kiku_meta_url" });
          return;
        }
        if (node.name.text === "dirname") {
          needsMetaShim = true;
          edits.push({ start: node.getStart(js), end: node.end, text: "__kiku_meta_dirname" });
          return;
        }
        if (node.name.text === "filename") {
          needsMetaShim = true;
          edits.push({ start: node.getStart(js), end: node.end, text: "__kiku_meta_filename" });
          return;
        }
      }
      const ref = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
        : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined;
      if (ref && ts.isStringLiteralLike(ref)) {
        const spec = ref.text;
        let url = spec;
        let stripAttributes = false;
        const isDefineContractOnly = isDefineContractOnlyImport(node);
        if (isDefineContractOnly && (spec === "@sakimyto/kiku" || spec === "kiku")) {
          url = "data:text/javascript,export const defineContract = x => x";
        } else if (consoleShimUrl && (spec === "node:console" || spec === "console")) {
          url = consoleShimUrl;
        } else if (isLocalSpecifier(spec)) {
          let dep: string;
          try {
            dep = resolveLocalModule(localModulePath(spec, real));
          } catch (err) {
            if (isDefineContractOnly && /(?:^|[\\/])src[\\/](?:index|types|contract)\.ts$/.test(spec)) {
              url = "data:text/javascript,export const defineContract = x => x";
              edits.push({ start: ref.getStart(js), end: ref.end, text: JSON.stringify(url) });
              return;
            }
            throw err;
          }
          const canonical = realpathSync(dep);
          if (isDefineContractOnly && KIKU_SELF_ENTRYPOINTS.has(canonical)) {
            url = "data:text/javascript,export const defineContract = x => x";
          } else {
            if (canonBoundary && !isWithin(canonBoundary, canonical)) {
              throw new Error(`Contract import resolves outside workspace root: ${spec}`);
            }
            dependencies.add(dep);
            dependencies.add(canonical);
            const original = resolve(dirname(file), relative(dirname(real), dep));
            const sourcePath = existsSync(original) && realpathSync(original) === canonical ? original : dep;
            dependencies.add(sourcePath);
            if (stack.includes(canonical)) {
              throw new Error(`Cyclic contract import: ${[...stack, canonical].join(" -> ")}`);
            }
            const lowerDep = canonical.toLowerCase();
            if (lowerDep.endsWith(".json")) {
              const parsed = JSON.parse(readTextFile(dep));
              url = "data:text/javascript;base64," + Buffer.from(`export default ${JSON.stringify(parsed)};\n// ${generation} ${encodeURIComponent(canonical)}`).toString("base64");
              stripAttributes = true;
            } else if (lowerDep.endsWith(".cjs")) {
              url = freshCjsUrl(canonical, "?kiku_v=" + generation, dependencies, cjsEntries, containmentRoot);
            } else if (lowerDep.endsWith(".js") && !isEsmSource(dep, readFileSync(dep, "utf8"))) {
              url = freshCjsUrl(canonical, "?kiku_v=" + generation, dependencies, cjsEntries, containmentRoot);
            } else {
              url = urls.get(canonical) ?? moduleUrl(
                readFileSync(dep, "utf8"), sourcePath, canonical, [...stack, canonical],
              );
              urls.set(canonical, url);
            }
          }
        } else if (!spec.includes(":")) {
          url = resolveBareSpecifierForDataLoader(spec, real);
        }
        if (stripAttributes && ts.isImportDeclaration(node) && node.attributes) {
          edits.push({ start: ref.getStart(js), end: node.attributes.end, text: JSON.stringify(url) });
        } else {
          edits.push({ start: ref.getStart(js), end: ref.end, text: JSON.stringify(url) });
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(js);
    edits.sort((a, b) => b.start - a.start);
    let code = emittedText;
    for (const edit of edits) {
      code = code.slice(0, edit.start) + edit.text + code.slice(edit.end);
    }
    const header = needsMetaShim
      ? `const __kiku_meta_url = ${JSON.stringify(pathToFileURL(real).href)};\nconst __kiku_meta_dirname = ${JSON.stringify(dirname(real))};\nconst __kiku_meta_filename = ${JSON.stringify(real)};\n`
      : "";
    return "data:text/javascript;base64," + Buffer.from(header + code + "\n// " + generation + " " + encodeURIComponent(real)).toString("base64");
  }

  const real = existsSync(path) ? realpathSync(path) : path;
  try {
    const mod = await import(moduleUrl(text, path, real, [real]));
    return (mod.default ?? mod.contract ?? {}) as ContractInput;
  } finally {
    for (const entry of cjsEntries) {
      for (const file of collectLocalCjsGraph(entry)) dependencies.add(file);
    }
  }
}

async function loadSingleContractInput(
  path: string,
  deps: Set<string>,
  containmentRoot?: string,
  redirectConsoleToStderr?: boolean
): Promise<ContractInput> {
  deps.add(path);
  deps.add(realpathSync(path));
  const lower = path.toLowerCase();
  if (lower.endsWith(".json")) {
    return JSON.parse(readTextFile(path));
  }
  if (!process.versions.bun && typeof nodeModule.registerHooks === "function") {
    return loadContractWithNodeHooks(path, deps, containmentRoot);
  }
  const source = readFileSync(path, "utf8");
  return parseContractTsText(source, path, deps, containmentRoot, redirectConsoleToStderr);
}

function mergeColorRoleInputs(
  baseMap?: Readonly<Record<string, string | Readonly<Record<string, string>>>>,
  overMap?: Readonly<Record<string, string | Readonly<Record<string, string>>>>
): Readonly<Record<string, string | Readonly<Record<string, string>>>> | undefined {
  if (!baseMap && !overMap) return undefined;
  const out: Record<string, string | Readonly<Record<string, string>>> = { ...(baseMap ?? {}) };
  if (overMap) {
    for (const [k, v] of Object.entries(overMap)) {
      const prev = out[k];
      if (prev && typeof prev === "object" && typeof v === "object") {
        out[k] = { ...prev, ...v };
      } else {
        out[k] = v;
      }
    }
  }
  return out;
}

function mergeContractInputs(parent: ContractInput, child: ContractInput): ContractInput {
  const mergedMotion =
    parent.motion || child.motion
      ? {
          tokens: { ...(parent.motion?.tokens ?? {}), ...(child.motion?.tokens ?? {}) },
          reducedMotion: child.motion?.reducedMotion ?? parent.motion?.reducedMotion,
        }
      : undefined;

  const mergedInteractions =
    parent.interactions || child.interactions
      ? { ...(parent.interactions ?? {}), ...(child.interactions ?? {}) }
      : undefined;

  return {
    defaultTheme: child.defaultTheme ?? parent.defaultTheme,
    themeSwitchStrategy: child.themeSwitchStrategy ?? parent.themeSwitchStrategy,
    layers: child.layers && child.layers.length > 0 ? child.layers : parent.layers,
    motion: mergedMotion,
    aesthetics:
      parent.aesthetics || child.aesthetics
        ? { ...(parent.aesthetics ?? {}), ...(child.aesthetics ?? {}) }
        : undefined,
    contrast:
      parent.contrast || child.contrast
        ? { ...(parent.contrast ?? {}), ...(child.contrast ?? {}) }
        : undefined,
    surfaces: mergeColorRoleInputs(parent.surfaces, child.surfaces),
    inks: mergeColorRoleInputs(parent.inks, child.inks),
    borders: mergeColorRoleInputs(parent.borders, child.borders),
    interactions: mergedInteractions,
    roles:
      parent.roles || child.roles
        ? { ...(parent.roles ?? {}), ...(child.roles ?? {}) }
        : undefined,
  };
}

interface PresetInheritedAssets {
  designMds: string[];
  themeCssList: string[];
}

function resolvePresetName(spec: string): KikuPresetName | null {
  const clean = spec.startsWith("kiku/presets/") ? spec.slice("kiku/presets/".length) : spec;
  if (clean === "minimal" || clean === "editorial" || clean === "industrial") {
    return clean;
  }
  return null;
}

async function resolveContractExtends(
  input: ContractInput,
  baseDir: string,
  visited: Set<string>,
  presetAssets: PresetInheritedAssets,
  deps: Set<string>,
  containmentRoot?: string,
  redirectConsoleToStderr?: boolean
): Promise<ContractInput> {
  if (!input.extends) return input;
  const entries = Array.isArray(input.extends) ? input.extends : [input.extends];
  let acc: ContractInput = {};

  for (const entry of entries) {
    if (typeof entry === "string") {
      const presetName = resolvePresetName(entry);
      if (presetName) {
        const bundle = KIKU_PRESETS[presetName];
        presetAssets.designMds.push(bundle.designMd);
        presetAssets.themeCssList.push(bundle.themeCss);
        const presetContract = await parseContractTsText(bundle.contractTs);
        acc = mergeContractInputs(acc, presetContract);
        continue;
      }

      const absPath = resolve(baseDir, entry);
      if (!existsSync(absPath)) {
        throw new Error(`Extended contract file not found: ${absPath}`);
      }
      if (containmentRoot && !isWithin(canonicalPath(containmentRoot), canonicalPath(absPath))) {
        throw new Error(`Extended contract resolves outside workspace root: ${entry}`);
      }
      const parent = await loadExtendedContract(absPath, visited, presetAssets, containmentRoot, redirectConsoleToStderr);
      for (const path of parent.deps) deps.add(path);
      acc = mergeContractInputs(acc, parent.input);
    } else if (entry && typeof entry === "object") {
      const resolved = await resolveContractExtends(
        entry as ContractInput,
        baseDir,
        visited,
        presetAssets,
        deps,
        containmentRoot,
        redirectConsoleToStderr
      );
      acc = mergeContractInputs(acc, resolved);
    }
  }

  const { extends: _ignoredExtends, $schema: _ignoredSchema, ...own } = input;
  return mergeContractInputs(acc, own);
}

async function loadExtendedContract(
  path: string,
  visited: Set<string>,
  assets: PresetInheritedAssets,
  containmentRoot?: string,
  redirectConsoleToStderr?: boolean
) {
  const real = realpathSync(path);
  if (containmentRoot && !isWithin(canonicalPath(containmentRoot), real)) {
    throw new Error(`Contract resolves outside workspace root: ${path}`);
  }
  if (visited.has(real)) throw new Error(`Cyclic contract extends detected: ${path}`);
  visited.add(real);
  try {
    const deps = new Set<string>();
    const raw = await loadSingleContractInput(path, deps, containmentRoot, redirectConsoleToStderr);
    const input = await resolveContractExtends(raw, dirname(path), visited, assets, deps, containmentRoot, redirectConsoleToStderr);
    contractDepsByPath.set(path, deps);
    contractDepsByPath.set(real, deps);
    return { input, deps };
  } finally {
    visited.delete(real);
  }
}

export interface BoundarySources {
  readonly designMdPath?: string;
  readonly themeCssPath?: string;
  readonly contractPath?: string;
  readonly tokensJsonPath?: string;
  readonly figmaVariablesPath?: string;
  readonly designMdContent?: string;
  readonly themeCssContent?: string;
  readonly tokensJsonContent?: string;
  readonly figmaVariablesContent?: string;
  readonly contractInput?: ContractInput;
  readonly containmentRoot?: string;
  readonly redirectConsoleToStderr?: boolean;
}

export function validateAntiSlopOptions(aesthetics: Partial<AestheticsContract> | undefined): void {
  if (!aesthetics) return;
  for (const key of ["disallowSplitColorHeading", "disallowCenteredHero"] as const) {
    const value = aesthetics[key];
    if (value !== undefined && typeof value !== "boolean") {
      throw new Error(`aesthetics.${key} must be a boolean`);
    }
  }
  const { maxBadgesPerViewport, maxCardBorderRadiusPx } = aesthetics;
  if (maxBadgesPerViewport !== undefined && (!Number.isInteger(maxBadgesPerViewport) || maxBadgesPerViewport < 0)) {
    throw new Error("aesthetics.maxBadgesPerViewport must be a non-negative integer");
  }
  if (maxCardBorderRadiusPx !== undefined && (!Number.isFinite(maxCardBorderRadiusPx) || maxCardBorderRadiusPx < 0)) {
    throw new Error("aesthetics.maxCardBorderRadiusPx must be a finite non-negative number");
  }
}

export async function parseContractBoundary(
  sources: BoundarySources
): Promise<CompiledContract> {
  const canonBoundary = sources.containmentRoot ? canonicalPath(sources.containmentRoot) : undefined;
  const withinBoundary = (p: string): boolean => !canonBoundary || isWithin(canonBoundary, canonicalPath(p));

  const designMdText =
    sources.designMdContent ??
    (sources.designMdPath && existsSync(sources.designMdPath) && withinBoundary(sources.designMdPath)
      ? readTextFile(sources.designMdPath)
      : "");

  const themeCssText =
    sources.themeCssContent ??
    (sources.themeCssPath && existsSync(sources.themeCssPath)
      ? readCssWithLocalImports(sources.themeCssPath, new Set(), undefined, sources.containmentRoot)
      : "");

  const presetAssets: PresetInheritedAssets = { designMds: [], themeCssList: [] };
  const visited = new Set<string>();
  const contractInput = !sources.contractInput && sources.contractPath && existsSync(sources.contractPath)
    ? (await loadExtendedContract(resolve(sources.contractPath), visited, presetAssets, sources.containmentRoot, sources.redirectConsoleToStderr)).input
    : await resolveContractExtends(
        sources.contractInput ?? {},
        sources.containmentRoot ?? process.cwd(),
        visited,
        presetAssets,
        new Set(),
        sources.containmentRoot,
        sources.redirectConsoleToStderr
      );

  validateAntiSlopOptions(contractInput.aesthetics);
  const design = parseDesignMd(designMdText);
  const presetDesigns = presetAssets.designMds.map(parseDesignMd);
  const tokensJsonText =
    sources.tokensJsonContent ??
    (sources.tokensJsonPath && existsSync(sources.tokensJsonPath) && withinBoundary(sources.tokensJsonPath)
      ? readTextFile(sources.tokensJsonPath)
      : "");
  const dtcg = tokensJsonText ? parseDtcgTokens(tokensJsonText) : null;
  const figmaText =
    sources.figmaVariablesContent ??
    (sources.figmaVariablesPath && existsSync(sources.figmaVariablesPath) && withinBoundary(sources.figmaVariablesPath)
      ? readTextFile(sources.figmaVariablesPath)
      : "");
  const figma = figmaText ? parseFigmaVariablesJson(figmaText) : null;
  const themeCss = parseTailwindThemeCss(themeCssText);
  const presetThemeCssList = presetAssets.themeCssList.map(parseTailwindThemeCss);

  const surfaces: Record<string, Record<string, NormalizedColor>> = {};
  const inks: Record<string, Record<string, NormalizedColor>> = {};
  const borders: Record<string, Record<string, NormalizedColor>> = {};
  const themeSet = new Set<string>(["light"]);

  const putColor = (
    bucket: "surfaces" | "inks" | "borders",
    key: string,
    theme: string,
    rawColor: string
  ) => {
    themeSet.add(theme);
    const target = bucket === "surfaces" ? surfaces : bucket === "inks" ? inks : borders;
    target[key] ??= {};
    target[key]![theme] = parseCssColor(rawColor);
  };

  for (const pd of presetDesigns) {
    for (const [k, v] of Object.entries(pd.colors)) {
      const { bucket, key } = classifyColorRole(k);
      putColor(bucket, key, "light", v);
    }
  }
  for (const ptc of presetThemeCssList) {
    for (const [k, v] of Object.entries(ptc.lightColors)) {
      const { bucket, key } = classifyColorRole(k);
      putColor(bucket, key, "light", v);
    }
    for (const [k, v] of Object.entries(ptc.darkColors)) {
      const { bucket, key } = classifyColorRole(k);
      putColor(bucket, key, "dark", v);
    }
    for (const [themeName, colorMap] of Object.entries(ptc.extraThemeColors)) {
      for (const [k, v] of Object.entries(colorMap)) {
        const { bucket, key } = classifyColorRole(k);
        putColor(bucket, key, themeName, v);
      }
    }
  }

  for (const [k, v] of Object.entries(design.colors)) {
    const { bucket, key } = classifyColorRole(k);
    putColor(bucket, key, "light", v);
  }

  if (dtcg) {
    for (const [themeName, colorMap] of Object.entries(dtcg.colorsByTheme)) {
      for (const [k, v] of Object.entries(colorMap)) {
        const { bucket, key } = classifyColorRole(k);
        putColor(bucket, key, themeName, v);
      }
    }
  }

  if (figma) {
    for (const [k, themeMap] of Object.entries(figma.surfaces)) {
      for (const [themeName, v] of Object.entries(themeMap)) {
        putColor("surfaces", k, themeName, v);
      }
    }
    for (const [k, themeMap] of Object.entries(figma.inks)) {
      for (const [themeName, v] of Object.entries(themeMap)) {
        putColor("inks", k, themeName, v);
      }
    }
    for (const [k, themeMap] of Object.entries(figma.borders)) {
      for (const [themeName, v] of Object.entries(themeMap)) {
        putColor("borders", k, themeName, v);
      }
    }
  }

  for (const [k, v] of Object.entries(themeCss.lightColors)) {
    const { bucket, key } = classifyColorRole(k);
    putColor(bucket, key, "light", v);
  }

  for (const [k, v] of Object.entries(themeCss.darkColors)) {
    const { bucket, key } = classifyColorRole(k);
    putColor(bucket, key, "dark", v);
  }

  for (const [themeName, colorMap] of Object.entries(themeCss.extraThemeColors)) {
    for (const [k, v] of Object.entries(colorMap)) {
      const { bucket, key } = classifyColorRole(k);
      putColor(bucket, key, themeName, v);
    }
  }

  const applyColorMap = (
    bucket: "surfaces" | "inks" | "borders",
    map?: Readonly<Record<string, string | Readonly<Record<string, string>>>>
  ) => {
    if (!map) return;
    for (const [key, val] of Object.entries(map)) {
      if (typeof val === "string") {
        putColor(bucket, key, "light", val);
      } else {
        for (const [theme, rawColor] of Object.entries(val)) {
          putColor(bucket, key, theme, rawColor);
        }
      }
    }
  };

  applyColorMap("surfaces", contractInput.surfaces);
  applyColorMap("inks", contractInput.inks);
  applyColorMap("borders", contractInput.borders);

  const themes = Array.from(themeSet) as ThemeId[];

  // Fill missing theme entries in canonical theme order so contractHash is deterministic across sources
  for (const table of [surfaces, inks, borders]) {
    for (const key of Object.keys(table)) {
      const entries = table[key]!;
      const fallback = entries["light"] ?? entries[Object.keys(entries).sort()[0]!];
      if (!fallback) continue;
      const ordered: Record<string, NormalizedColor> = {};
      for (const theme of themes) {
        ordered[theme] = entries[theme] ?? fallback;
      }
      table[key] = ordered;
    }
  }

  const presetSpacing = Object.assign({}, ...presetDesigns.map((d) => d.spacing), ...presetThemeCssList.map((t) => t.spacing));
  const presetRadius = Object.assign({}, ...presetDesigns.map((d) => d.radius), ...presetThemeCssList.map((t) => t.radius));

  const space: Record<string, number> = {
    "0": 0,
    "1": 4,
    "2": 8,
    "3": 12,
    "4": 16,
    "6": 24,
    "8": 32,
    "12": 48,
    ...presetSpacing,
    ...design.spacing,
    ...(dtcg?.spacing ?? {}),
    ...(figma?.spacing ?? {}),
    ...themeCss.spacing,
  };

  const explicitRadiusKeys = new Set<string>([
    ...Object.keys(presetRadius),
    ...Object.keys(design.radius),
    ...Object.keys(dtcg?.radius ?? {}),
    ...Object.keys(figma?.radius ?? {}),
    ...Object.keys(themeCss.radius),
  ]);
  const radius: Record<string, number> = {
    none: 0,
    sm: 4,
    md: 8,
    lg: 12,
    full: 9999,
    ...presetRadius,
    ...design.radius,
    ...(dtcg?.radius ?? {}),
    ...(figma?.radius ?? {}),
    ...themeCss.radius,
  };

  const typeScale: Record<
    string,
    { fontSizePx: number; lineHeight: number; isLargeText: boolean }
  > = {
    xs: { fontSizePx: 12, lineHeight: 1.4, isLargeText: false },
    sm: { fontSizePx: 14, lineHeight: 1.45, isLargeText: false },
    base: { fontSizePx: 16, lineHeight: 1.5, isLargeText: false },
    lg: { fontSizePx: 18, lineHeight: 1.5, isLargeText: false },
    xl: { fontSizePx: 20, lineHeight: 1.4, isLargeText: false },
    "2xl": { fontSizePx: 24, lineHeight: 1.3, isLargeText: true },
  };

  const explicitTypeKeys = new Set<string>();
  const unresolvedTextSizes = new Set<string>();
  const addTypography = (typography: DesignMdTokens["typography"]) => {
    for (const [key, value] of Object.entries(typography)) {
      typeScale[key] = { ...value, isLargeText: value.fontSizePx >= 24 };
      explicitTypeKeys.add(key);
      unresolvedTextSizes.delete(key);
    }
  };
  const addThemeTypography = (tokens: ThemeCssTokens) => {
    for (const key of tokens.textSizeNames) {
      const px = tokens.textSizes[key];
      if (px === undefined) {
        delete typeScale[key];
        explicitTypeKeys.delete(key);
        unresolvedTextSizes.add(key);
      } else {
        typeScale[key] = {
          fontSizePx: px,
          lineHeight:
            (Object.hasOwn(tokens.textLineHeights, key) ? tokens.textLineHeights[key] : undefined) ??
            (Object.hasOwn(typeScale, key) ? typeScale[key]!.lineHeight : 1.4),
          isLargeText: px >= 24,
        };
        explicitTypeKeys.add(key);
        unresolvedTextSizes.delete(key);
      }
    }
  };
  for (const preset of presetDesigns) addTypography(preset.typography);
  for (const preset of presetThemeCssList) addThemeTypography(preset);
  addTypography(design.typography);
  addThemeTypography(themeCss);

  const layers: readonly LayerName[] =
    contractInput.layers && contractInput.layers.length > 0
      ? (contractInput.layers as LayerName[])
      : figma && figma.layers.length > 0
        ? (figma.layers as LayerName[])
        : DEFAULT_LAYERS;

  const dtcgMotion: Record<string, MotionSpec> = Object.create(null);
  const motionDurationsSource: Record<string, number> = {
    ...(dtcg?.motionDurationsMs ?? {}),
    ...(figma?.motionDurationsMs ?? {}),
  };
  const motionKeys = new Set([
    ...Object.keys(motionDurationsSource),
    ...Object.keys(dtcg?.motionEasings ?? {}),
  ]);
  for (const k of motionKeys) {
    if (!k || k === "__proto__" || k === "constructor" || k === "prototype") continue;
    const existing = Object.hasOwn(DEFAULT_MOTION_TOKENS, k) ? DEFAULT_MOTION_TOKENS[k] : undefined;
    const durationMs = Object.hasOwn(motionDurationsSource, k) ? motionDurationsSource[k] : undefined;
    const dtcgEasing =
      dtcg?.motionEasings && Object.hasOwn(dtcg.motionEasings, k) ? dtcg.motionEasings[k] : undefined;
    dtcgMotion[k] = {
      durationMs: durationMs ?? existing?.durationMs ?? 150,
      easing: dtcgEasing ?? existing?.easing ?? [0.2, 0, 0, 1],
      properties: existing?.properties ?? ["opacity", "transform"],
    };
  }

  const motion = {
    tokens: {
      ...DEFAULT_MOTION_TOKENS,
      ...dtcgMotion,
      ...(contractInput.motion?.tokens ?? {}),
    },
    reducedMotion: contractInput.motion?.reducedMotion ?? ("instant" as const),
  };

  const interactions = { ...DEFAULT_INTERACTIONS } as Record<InteractionRole, InteractionSpec>;
  if (contractInput.interactions) {
    for (const [roleKey, override] of Object.entries(contractInput.interactions)) {
      const role = roleKey as InteractionRole;
      if (override && interactions[role]) {
        interactions[role] = {
          ...interactions[role],
          ...override,
          slots: { ...interactions[role].slots, ...(override.slots ?? {}) },
        };
      }
    }
  }

  const defaultTheme: "light" | "dark" =
    contractInput.defaultTheme ?? themeCss.detectedDefaultTheme ?? "light";

  const themeSwitchStrategy: ThemeSwitchStrategy =
    contractInput.themeSwitchStrategy ?? "class";

  const aesthetics: AestheticsContract = {
    enabled: contractInput.aesthetics?.enabled ?? true,
    maxSurfaceNestingDepth: contractInput.aesthetics?.maxSurfaceNestingDepth ?? 2,
    maxPrimaryCtaPerViewport: contractInput.aesthetics?.maxPrimaryCtaPerViewport ?? 2,
    minHeadingBodyRatio: contractInput.aesthetics?.minHeadingBodyRatio ?? 1.25,
    maxProseLineWidthCh: contractInput.aesthetics?.maxProseLineWidthCh ?? 75,
    ...(contractInput.aesthetics?.disallowSplitColorHeading !== undefined
      ? { disallowSplitColorHeading: contractInput.aesthetics.disallowSplitColorHeading }
      : {}),
    ...(contractInput.aesthetics?.disallowCenteredHero !== undefined
      ? { disallowCenteredHero: contractInput.aesthetics.disallowCenteredHero }
      : {}),
    ...(contractInput.aesthetics?.maxBadgesPerViewport !== undefined
      ? { maxBadgesPerViewport: contractInput.aesthetics.maxBadgesPerViewport }
      : {}),
    ...(contractInput.aesthetics?.maxCardBorderRadiusPx !== undefined
      ? { maxCardBorderRadiusPx: contractInput.aesthetics.maxCardBorderRadiusPx }
      : {}),
  };

  const contrast = {
    normalTextMin: contractInput.contrast?.normalTextMin ?? 4.5,
    largeTextMin: contractInput.contrast?.largeTextMin ?? 3.0,
    uiComponentMin: contractInput.contrast?.uiComponentMin ?? 3.0,
  };

  const hashPayload = JSON.stringify({
    themes,
    ...(defaultTheme === "dark" ? { defaultTheme } : {}),
    themeSwitchStrategy,
    surfaces,
    inks,
    borders,
    space,
    radius,
    typeScale,
    contrast,
    layers,
    motion,
    aesthetics,
    interactions,
    roles: contractInput.roles ?? {},
  });
  const contractHash = createHash("sha256").update(hashPayload).digest("hex").slice(0, 12);

  return {
    version: 1,
    contractHash,
    visual: {
      themes,
      defaultTheme,
      themeSwitchStrategy,
      surfaces,
      inks,
      borders,
      space,
      radius,
      typeScale,
      ...(explicitRadiusKeys.size ? { explicitRadiusKeys: [...explicitRadiusKeys] } : {}),
      ...(explicitTypeKeys.size ? { explicitTypeKeys: [...explicitTypeKeys] } : {}),
      ...(unresolvedTextSizes.size ? { unresolvedTextSizes: [...unresolvedTextSizes] } : {}),
      contrast,
    },
    layers: { order: layers },
    motion,
    aesthetics,
    interactions,
    domAdapters: DEFAULT_DOM_ADAPTERS,
    roles: contractInput.roles ?? {},
  };
}

/** Format a compact <=1200 char contract cheatsheet for AI context resources. */
export function formatCompactContract(contract: CompiledContract): string {
  const lines: string[] = [];
  lines.push(`# kiku compact contract (${contract.contractHash})`);
  lines.push(`themes: ${contract.visual.themes.join(",")} (${contract.visual.themeSwitchStrategy})`);

  const antiSlop = [
    "disallowSplitColorHeading", "disallowCenteredHero", "maxBadgesPerViewport", "maxCardBorderRadiusPx",
  ] as const;
  const limits = antiSlop.flatMap(key => contract.aesthetics[key] === undefined
    ? [] : [`${key}=${contract.aesthetics[key]}`]);
  if (limits.length) lines.push(`anti-slop: ${limits.join(", ")}`);

  const surf = Object.keys(contract.visual.surfaces).map((k) => `bg-surface-${k}`);
  const inks = Object.keys(contract.visual.inks).map((k) => `text-ink-${k}`);
  const borders = Object.keys(contract.visual.borders).map((k) => `border-border-${k}`);
  if (surf.length) lines.push(`surfaces: ${surf.join(", ")}`);
  if (inks.length) lines.push(`inks: ${inks.join(", ")}`);
  if (borders.length) lines.push(`borders: ${borders.join(", ")}`);

  lines.push(`layers: ${contract.layers.order.map((l) => `layer-${l}`).join(" < ")}`);
  lines.push(
    `motion: ${Object.entries(contract.motion.tokens)
      .map(([k, m]) => `motion-${k}(${m.durationMs}ms)`)
      .join(", ")} | reduced=${contract.motion.reducedMotion}`
  );

  const roleSummaries: string[] = [];
  for (const [role, recipe] of Object.entries(contract.roles)) {
    const vars = recipe.variants
      ? Object.entries(recipe.variants)
          .map(([vk, vals]) => `${vk}:${Object.keys(vals).join("|")}`)
          .join(",")
      : "none";
    roleSummaries.push(`kiku("${role}",{${vars}})`);
  }
  if (roleSummaries.length) lines.push(`roles: ${roleSummaries.join("; ")}`);

  lines.push(
    `aesthetics(enabled=${contract.aesthetics.enabled}): maxCardNest=${contract.aesthetics.maxSurfaceNestingDepth}, maxPrimaryCTA=${contract.aesthetics.maxPrimaryCtaPerViewport}, minHeadingRatio=${contract.aesthetics.minHeadingBodyRatio}, maxProseCh=${contract.aesthetics.maxProseLineWidthCh}`
  );
  lines.push(
    `contrast: normal>=${contract.visual.contrast.normalTextMin}, large>=${contract.visual.contrast.largeTextMin}`
  );

  const out = lines.join("\n");
  return out.length <= 1200 ? out : out.slice(0, 1197) + "...";
}
