import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { parseCssColor } from "./color.ts";
import { parseDtcgTokens } from "./dtcg.ts";
import { parseFigmaVariablesJson } from "./exporters.ts";
import { getPresetContractInput, KIKU_PRESETS, type KikuPresetName } from "./presets.ts";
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
  "base", "sticky", "popover", "backdrop", "modal", "toast",
] as LayerName[];

export const DEFAULT_MOTION_TOKENS: Readonly<Record<string, MotionSpec>> = {
  snap: { durationMs: 120, easing: [0.2, 0, 0, 1], properties: ["opacity", "transform", "background-color", "color"] },
  overlay: { durationMs: 180, easing: [0.2, 0, 0, 1], properties: ["opacity", "transform"] },
};

export const DEFAULT_INTERACTIONS: Readonly<Record<InteractionRole, InteractionSpec>> = {
  button: {
    role: "button", states: ["default", "hover", "active", "focus-visible", "disabled", "loading"],
    transitions: { default: ["hover", "focus-visible", "disabled", "loading"], hover: ["default", "active"], active: ["hover", "default"] },
    slots: { root: { required: true, requiredStyleStates: ["default", "hover", "focus-visible", "disabled"] } },
    invariants: ["tap-target-min-size", "computed-contrast-aa", "focus-ring-visible", "no-text-clip", "no-anti-hack-regression"],
  },
  input: {
    role: "input", states: ["default", "focus-visible", "disabled", "invalid"],
    transitions: { default: ["focus-visible", "disabled", "invalid"], "focus-visible": ["default", "invalid"] },
    slots: { root: { required: true, requiredStyleStates: ["default", "focus-visible", "disabled", "invalid"] } },
    invariants: ["tap-target-min-size", "computed-contrast-aa", "focus-ring-visible", "no-unintended-overlap", "no-anti-hack-regression"],
  },
  dialog: {
    role: "dialog", states: ["closed", "opening", "open", "closing"],
    transitions: { closed: ["opening", "open"], opening: ["open"], open: ["closing", "closed"], closing: ["closed"] },
    slots: {
      trigger: { required: true, requiredStyleStates: ["focus-visible"] },
      backdrop: { required: false, requiredStyleStates: ["open"], requiredLayer: "backdrop" },
      panel: { required: true, requiredStyleStates: ["open", "closing"], requiredLayer: "modal" },
      title: { required: true, requiredStyleStates: ["default"] },
      close: { required: false, requiredStyleStates: ["focus-visible"] },
    },
    invariants: ["panel-within-viewport", "panel-above-backdrop-layer", "focus-moves-inside-panel-on-open", "escape-closes-and-restores-focus", "reduced-motion-respected", "no-anti-hack-regression"],
  },
  popover: {
    role: "popover", states: ["closed", "open"], transitions: { closed: ["open"], open: ["closed"] },
    slots: {
      trigger: { required: true, requiredStyleStates: ["expanded", "focus-visible"] },
      panel: { required: true, requiredStyleStates: ["open"], requiredLayer: "popover", forbiddenAncestorOverflowHidden: true },
    },
    invariants: ["panel-within-viewport", "panel-not-clipped-by-ancestor-overflow", "escape-closes-and-restores-focus", "reduced-motion-respected", "no-anti-hack-regression"],
  },
  tabs: {
    role: "tabs", states: ["default", "selected", "disabled"], transitions: { default: ["selected", "disabled"], selected: ["default"] },
    slots: {
      list: { required: true, requiredStyleStates: ["default"] },
      tab: { required: true, requiredStyleStates: ["selected", "focus-visible", "disabled"] },
      panel: { required: true, requiredStyleStates: ["selected"] },
    },
    invariants: ["tap-target-min-size", "computed-contrast-aa", "no-horizontal-scroll", "no-anti-hack-regression"],
  },
  menu: {
    role: "menu", states: ["closed", "open", "highlighted", "disabled"], transitions: { closed: ["open"], open: ["closed", "highlighted"] },
    slots: {
      trigger: { required: true, requiredStyleStates: ["expanded", "focus-visible"] },
      panel: { required: true, requiredStyleStates: ["open"], requiredLayer: "popover", forbiddenAncestorOverflowHidden: true },
      item: { required: true, requiredStyleStates: ["highlighted", "disabled"] },
    },
    invariants: ["panel-within-viewport", "panel-not-clipped-by-ancestor-overflow", "escape-closes-and-restores-focus", "tap-target-min-size", "no-anti-hack-regression"],
  },
};

export const DEFAULT_DOM_ADAPTERS: Readonly<Record<DomAdapterKind, Readonly<Partial<Record<CanonicalState, string>>>>> = {
  native: { open: "[open], :popover-open", opening: "@starting-style", expanded: '[aria-expanded="true"]', selected: '[aria-selected="true"]', highlighted: ":focus-visible", invalid: ':invalid, [aria-invalid="true"]', disabled: ':disabled, [aria-disabled="true"]', "focus-visible": ":focus-visible" },
  "base-ui": { open: "[data-open]", opening: "[data-starting-style]", closing: "[data-ending-style]", expanded: "[data-popup-open]", selected: "[data-selected]", highlighted: "[data-highlighted]", invalid: "[data-invalid]", disabled: "[data-disabled]", "focus-visible": ":focus-visible" },
  radix: { open: '[data-state="open"]', opening: '[data-state="open"]', closing: '[data-state="closed"]', expanded: '[data-state="open"], [aria-expanded="true"]', selected: '[data-state="active"], [aria-selected="true"]', highlighted: "[data-highlighted]", invalid: '[data-invalid], [aria-invalid="true"]', disabled: "[data-disabled], :disabled", "focus-visible": ":focus-visible" },
  "ark-zag": { open: '[data-state="open"]', opening: '[data-state="open"]', closing: '[data-state="closed"]', expanded: '[data-state="open"], [aria-expanded="true"]', selected: '[data-state="checked"], [aria-selected="true"]', highlighted: "[data-highlighted]", invalid: '[data-invalid], [aria-invalid="true"]', disabled: "[data-disabled], :disabled", "focus-visible": ":focus-visible" },
};

export interface DesignMdTokens {
  readonly colors: Record<string, string>;
  readonly spacing: Record<string, number>;
  readonly radius: Record<string, number>;
  readonly typography: Record<string, { fontSizePx: number; lineHeight: number }>;
}

/** Deterministic order-invariant canonical JSON serializer (recursively sorts object keys by ASCII). */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const parts: string[] = [];
  for (const k of keys) {
    if (rec[k] !== undefined) parts.push(`${JSON.stringify(k)}:${canonicalJson(rec[k])}`);
  }
  return "{" + parts.join(",") + "}";
}

function parsePxValue(raw: string): number | null {
  const s = raw.trim().replace(/^["']|["']$/g, "");
  if (s.endsWith("px")) return Number(s.slice(0, -2));
  if (s.endsWith("rem")) return Number(s.slice(0, -3)) * 16;
  const num = Number(s);
  return Number.isFinite(num) ? num : null;
}

export function parseDesignMd(markdown: string): DesignMdTokens {
  const colors: Record<string, string> = {};
  const spacing: Record<string, number> = {};
  const radius: Record<string, number> = {};
  const typography: Record<string, { fontSizePx: number; lineHeight: number }> = {};
  const fmMatch = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fmMatch) return { colors, spacing, radius, typography };

  let section: string | null = null;
  let subKey: string | null = null;
  for (const line of fmMatch[1]!.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx === -1) continue;
    const indent = line.length - line.trimStart().length;
    const key = trimmed.slice(0, colonIdx).trim();
    const val = trimmed.slice(colonIdx + 1).trim().replace(/^["']|["']$/g, "");

    if (indent === 0) { section = key; subKey = null; }
    else if (indent === 2) {
      if (section === "colors" && val) colors[key] = val;
      else if (section === "spacing" && val) { const px = parsePxValue(val); if (px !== null) spacing[key] = px; }
      else if ((section === "rounded" || section === "radius") && val) { const px = parsePxValue(val); if (px !== null) radius[key] = px; }
      else if (section === "typography") { subKey = key; typography[key] = { fontSizePx: 16, lineHeight: 1.5 }; }
    } else if (indent >= 4 && section === "typography" && subKey && typography[subKey]) {
      if (key === "fontSize") { const px = parsePxValue(val); if (px !== null) typography[subKey]!.fontSizePx = px; }
      else if (key === "lineHeight") { const n = Number(val); if (Number.isFinite(n)) typography[subKey]!.lineHeight = n; }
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
  readonly detectedDefaultTheme?: "light" | "dark";
}

export function readCssWithLocalImports(absPath: string, visited = new Set<string>()): string {
  const resolved = resolve(absPath);
  if (visited.has(resolved) || !existsSync(resolved)) return "";
  visited.add(resolved);
  const raw = readFileSync(resolved, "utf8");
  const dir = dirname(resolved);
  return raw.replace(/@import\s+(?:url\(\s*)?["'](\.[^"']+)["']\s*\)?[^;]*;/g, (full, relTarget: string) => {
    const targetPath = resolve(dir, relTarget);
    return existsSync(targetPath) ? `\n${readCssWithLocalImports(targetPath, visited)}\n` : full;
  });
}

export function parseTailwindThemeCss(css: string): ThemeCssTokens {
  const rootColors: Record<string, string> = {};
  const explicitLightColors: Record<string, string> = {};
  const darkColors: Record<string, string> = {};
  const extraThemeColors: Record<string, Record<string, string>> = {};
  const spacing: Record<string, number> = {};
  const radius: Record<string, number> = {};
  const textSizes: Record<string, number> = {};
  const rawVarsByScope: Record<string, Record<string, string>> = {};
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");

  const isConcreteColor = (v: string): boolean => {
    const s = v.trim().toLowerCase();
    return Boolean(s) && !s.includes("var(") && !s.includes("color-mix(") &&
      (s === "white" || s === "black" || s === "transparent" || /^#[0-9a-f]{3,8}$/.test(s) || /^(?:rgb|rgba|hsl|hsla|oklch)\(.+\)$/.test(s));
  };

  const resolveVar = (scope: string, val: string, selfName?: string, depth = 0): string => {
    if (depth > 5) return val;
    const m = val.match(/^var\(\s*--([a-zA-Z0-9_-]+)(?:\s*,\s*([^)]+))?\s*\)$/);
    if (!m || m[1] === selfName) return val;
    const found = rawVarsByScope[scope]?.[m[1]!] ?? rawVarsByScope["__root"]?.[m[1]!] ?? m[2]?.trim();
    return found ? resolveVar(scope, found, m[1]!, depth + 1) : val;
  };

  const extractVars = (block: string, targetColors: Record<string, string>, collectPrimitives: boolean, scope: string) => {
    rawVarsByScope[scope] ??= {};
    const entries: Array<[string, string]> = [];
    const re = /--([a-zA-Z0-9_-]+)\s*:\s*([^;]+);/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(block)) !== null) {
      const name = m[1]!, value = m[2]!.trim();
      if (value === "initial") continue;
      if (value !== `var(--${name})`) rawVarsByScope[scope]![name] = value;
      entries.push([name, value]);
    }
    for (const [name, rawVal] of entries) {
      const val = resolveVar(scope, rawVal, name);
      if (name.startsWith("color-")) {
        if (isConcreteColor(val)) targetColors[name.slice(6)] = val;
      } else if (collectPrimitives) {
        if (name.startsWith("spacing-")) { const px = parsePxValue(val); if (px !== null) spacing[name.slice(8)] = px; }
        else if (name.startsWith("radius-")) { const px = parsePxValue(val); if (px !== null) radius[name.slice(7)] = px; }
        else if (name.startsWith("text-") && !name.includes("--")) { const px = parsePxValue(val); if (px !== null) textSizes[name.slice(5)] = px; }
      }
    }
  };

  for (const m of clean.matchAll(/@theme(?:\s+(?:inline|static|reference|default))*\s*\{([\s\S]*?)\}/g)) extractVars(m[1]!, rootColors, true, "__root");
  for (const m of clean.matchAll(/:root\s*\{([\s\S]*?)\}/g)) extractVars(m[1]!, rootColors, true, "__root");
  for (const m of clean.matchAll(/(?:(?:html)?\.light|\[data-theme=["']light["']\])\s*\{([\s\S]*?)\}/g)) extractVars(m[1]!, explicitLightColors, false, "light");
  for (const m of clean.matchAll(/(?:(?:html)?\.dark|\[data-theme=["']dark["']\])\s*\{([\s\S]*?)\}/g)) extractVars(m[1]!, darkColors, false, "dark");
  for (const re of [/\[data-theme=["']([^"']+)["']\]\s*\{([\s\S]*?)\}/g, /\.theme-([a-zA-Z0-9_-]+)\s*\{([\s\S]*?)\}/g]) {
    for (const m of clean.matchAll(re)) {
      const t = m[1]!;
      if (t !== "light" && t !== "dark") { extraThemeColors[t] ??= {}; extractVars(m[2]!, extraThemeColors[t]!, false, t); }
    }
  }

  const isDarkDefault = Object.keys(explicitLightColors).length > 0 && Object.keys(darkColors).length === 0 && Object.keys(rootColors).length > 0;
  return isDarkDefault
    ? { lightColors: explicitLightColors, darkColors: rootColors, extraThemeColors, spacing, radius, textSizes, detectedDefaultTheme: "dark" }
    : { lightColors: { ...rootColors, ...explicitLightColors }, darkColors, extraThemeColors, spacing, radius, textSizes, detectedDefaultTheme: "light" };
}

function classifyColorRole(tokenName: string): { bucket: "surfaces" | "inks" | "borders"; key: string } {
  if (tokenName === "bg" || tokenName === "background") return { bucket: "surfaces", key: "canvas" };
  if (tokenName === "surface") return { bucket: "surfaces", key: "card" };
  if (tokenName === "text" || tokenName === "foreground") return { bucket: "inks", key: "primary" };
  if (tokenName === "border") return { bucket: "borders", key: "default" };
  if (tokenName.startsWith("surface-")) return { bucket: "surfaces", key: tokenName.slice(8) };
  if (tokenName.startsWith("bg-")) return { bucket: "surfaces", key: tokenName.slice(3) };
  if (tokenName.startsWith("ink-")) return { bucket: "inks", key: tokenName.slice(4) };
  if (tokenName.startsWith("text-")) return { bucket: "inks", key: tokenName.slice(5) };
  if (tokenName.startsWith("border-")) return { bucket: "borders", key: tokenName.slice(7) };
  if (/(canvas|card|surface|overlay|accent|danger|neutral)/.test(tokenName)) return { bucket: "surfaces", key: tokenName };
  if (/(border|ring|outline|divider)/.test(tokenName)) return { bucket: "borders", key: tokenName };
  return { bucket: "inks", key: tokenName };
}

async function parseContractTsText(tsText: string): Promise<ContractInput> {
  const stripped = tsText.replace(/^\s*import\s+[^;]*\bdefineContract\b[^;]*from\s+["'][^"']+["'];?\s*$/gm, "");
  const transpiled = ts.transpileModule(stripped, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
  const jsCode = `const defineContract = (x) => x;\n${transpiled.outputText}`;
  const mod = await import(`data:text/javascript;base64,${Buffer.from(jsCode, "utf8").toString("base64")}`);
  return (mod.default ?? mod.contract ?? {}) as ContractInput;
}

async function loadSingleContractInput(absPath: string): Promise<ContractInput> {
  if (absPath.toLowerCase().endsWith(".json")) return JSON.parse(readFileSync(absPath, "utf8")) as ContractInput;
  try {
    const mod = await import(pathToFileURL(absPath).href);
    return (mod.default ?? mod.contract ?? {}) as ContractInput;
  } catch {
    return parseContractTsText(readFileSync(absPath, "utf8"));
  }
}

function mergeColorRoleInputs(
  baseMap?: Readonly<Record<string, string | Readonly<Record<string, string>>>>,
  overMap?: Readonly<Record<string, string | Readonly<Record<string, string>>>>
): Readonly<Record<string, string | Readonly<Record<string, string>>>> | undefined {
  if (!baseMap && !overMap) return undefined;
  const out: Record<string, string | Readonly<Record<string, string>>> = { ...(baseMap ?? {}) };
  for (const [k, v] of Object.entries(overMap ?? {})) {
    const prev = out[k];
    out[k] = prev && typeof prev === "object" && typeof v === "object" ? { ...prev, ...v } : v;
  }
  return out;
}

function mergeContractInputs(parent: ContractInput, child: ContractInput): ContractInput {
  return {
    defaultTheme: child.defaultTheme ?? parent.defaultTheme,
    themeSwitchStrategy: child.themeSwitchStrategy ?? parent.themeSwitchStrategy,
    layers: child.layers?.length ? child.layers : parent.layers,
    motion: parent.motion || child.motion
      ? { tokens: { ...(parent.motion?.tokens ?? {}), ...(child.motion?.tokens ?? {}) }, reducedMotion: child.motion?.reducedMotion ?? parent.motion?.reducedMotion }
      : undefined,
    aesthetics: parent.aesthetics || child.aesthetics ? { ...(parent.aesthetics ?? {}), ...(child.aesthetics ?? {}) } : undefined,
    contrast: parent.contrast || child.contrast ? { ...(parent.contrast ?? {}), ...(child.contrast ?? {}) } : undefined,
    surfaces: mergeColorRoleInputs(parent.surfaces, child.surfaces),
    inks: mergeColorRoleInputs(parent.inks, child.inks),
    borders: mergeColorRoleInputs(parent.borders, child.borders),
    interactions: parent.interactions || child.interactions ? { ...(parent.interactions ?? {}), ...(child.interactions ?? {}) } : undefined,
    roles: parent.roles || child.roles ? { ...(parent.roles ?? {}), ...(child.roles ?? {}) } : undefined,
  };
}

function resolvePresetName(spec: string): KikuPresetName | null {
  const clean = spec.startsWith("kiku/presets/") ? spec.slice(13) : spec;
  return clean === "minimal" || clean === "editorial" || clean === "industrial" ? clean : null;
}

async function resolveContractExtends(
  input: ContractInput,
  baseDir: string,
  visited: Set<string>,
  presetAssets: { designMds: string[]; themeCssList: string[] }
): Promise<ContractInput> {
  if (!input.extends) return input;
  let acc: ContractInput = {};
  for (const entry of Array.isArray(input.extends) ? input.extends : [input.extends]) {
    if (typeof entry === "string") {
      const presetName = resolvePresetName(entry);
      if (presetName) {
        const b = KIKU_PRESETS[presetName];
        presetAssets.designMds.push(b.designMd);
        presetAssets.themeCssList.push(b.themeCss);
        acc = mergeContractInputs(acc, getPresetContractInput());
        continue;
      }
      const absPath = resolve(baseDir, entry);
      if (!existsSync(absPath)) throw new Error(`Extended contract file not found: ${absPath}`);
      if (visited.has(absPath)) throw new Error(`Cyclic contract extends detected: ${absPath}`);
      visited.add(absPath);
      try { acc = mergeContractInputs(acc, await resolveContractExtends(await loadSingleContractInput(absPath), dirname(absPath), visited, presetAssets)); }
      finally { visited.delete(absPath); }
    } else if (entry && typeof entry === "object") {
      acc = mergeContractInputs(acc, await resolveContractExtends(entry as ContractInput, baseDir, visited, presetAssets));
    }
  }
  const { extends: _e, $schema: _s, ...own } = input;
  return mergeContractInputs(acc, own);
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
}

export async function parseContractBoundary(sources: BoundarySources): Promise<CompiledContract> {
  const readOpt = (content: string | undefined, p: string | undefined, css = false): string =>
    content ?? (p && existsSync(p) ? (css ? readCssWithLocalImports(p) : readFileSync(p, "utf8")) : "");

  const presetAssets = { designMds: [] as string[], themeCssList: [] as string[] };
  const visited = new Set<string>();
  let baseDir = process.cwd();
  let rawInput: ContractInput = sources.contractInput ?? {};
  if (!sources.contractInput && sources.contractPath && existsSync(sources.contractPath)) {
    const abs = resolve(sources.contractPath);
    baseDir = dirname(abs);
    visited.add(abs);
    rawInput = await loadSingleContractInput(abs);
  }
  const contractInput = await resolveContractExtends(rawInput, baseDir, visited, presetAssets);

  const design = parseDesignMd(readOpt(sources.designMdContent, sources.designMdPath));
  const presetDesigns = presetAssets.designMds.map(parseDesignMd);
  const tokensText = readOpt(sources.tokensJsonContent, sources.tokensJsonPath);
  const dtcg = tokensText ? parseDtcgTokens(tokensText) : null;
  const figmaText = readOpt(sources.figmaVariablesContent, sources.figmaVariablesPath);
  const figma = figmaText ? parseFigmaVariablesJson(figmaText) : null;
  const themeCss = parseTailwindThemeCss(readOpt(sources.themeCssContent, sources.themeCssPath, true));
  const presetThemeCssList = presetAssets.themeCssList.map(parseTailwindThemeCss);

  const surfaces: Record<string, Record<string, NormalizedColor>> = {};
  const inks: Record<string, Record<string, NormalizedColor>> = {};
  const borders: Record<string, Record<string, NormalizedColor>> = {};
  const themeSet = new Set<string>(["light"]);

  const putColor = (bucket: "surfaces" | "inks" | "borders", key: string, theme: string, rawColor: string) => {
    themeSet.add(theme);
    const target = bucket === "surfaces" ? surfaces : bucket === "inks" ? inks : borders;
    (target[key] ??= {})[theme] = parseCssColor(rawColor);
  };
  const putClassified = (map: Record<string, string>, theme: string) => {
    for (const [k, v] of Object.entries(map)) { const { bucket, key } = classifyColorRole(k); putColor(bucket, key, theme, v); }
  };
  const putThemeCss = (tc: ThemeCssTokens) => {
    putClassified(tc.lightColors, "light");
    putClassified(tc.darkColors, "dark");
    for (const [tn, m] of Object.entries(tc.extraThemeColors)) putClassified(m, tn);
  };

  for (const pd of presetDesigns) putClassified(pd.colors, "light");
  for (const ptc of presetThemeCssList) putThemeCss(ptc);
  putClassified(design.colors, "light");
  if (dtcg) for (const [tn, m] of Object.entries(dtcg.colorsByTheme)) putClassified(m, tn);
  if (figma) {
    for (const [b, src] of [["surfaces", figma.surfaces], ["inks", figma.inks], ["borders", figma.borders]] as const) {
      for (const [k, tm] of Object.entries(src)) for (const [tn, v] of Object.entries(tm)) putColor(b, k, tn, v);
    }
  }
  putThemeCss(themeCss);

  for (const [b, m] of [["surfaces", contractInput.surfaces], ["inks", contractInput.inks], ["borders", contractInput.borders]] as const) {
    for (const [k, val] of Object.entries(m ?? {})) {
      if (typeof val === "string") putColor(b, k, "light", val);
      else for (const [tn, raw] of Object.entries(val)) putColor(b, k, tn, raw);
    }
  }

  const themes = Array.from(themeSet) as ThemeId[];
  for (const table of [surfaces, inks, borders]) {
    for (const key of Object.keys(table)) {
      const entries = table[key]!;
      const fallback = entries["light"] ?? Object.values(entries)[0];
      if (!fallback) continue;
      const ordered: Record<string, NormalizedColor> = {};
      for (const theme of themes) ordered[theme] = entries[theme] ?? fallback;
      table[key] = ordered;
    }
  }

  const space: Record<string, number> = Object.assign(
    { "0": 0, "1": 4, "2": 8, "3": 12, "4": 16, "6": 24, "8": 32, "12": 48 },
    ...presetDesigns.map((d) => d.spacing), ...presetThemeCssList.map((t) => t.spacing),
    design.spacing, dtcg?.spacing ?? {}, figma?.spacing ?? {}, themeCss.spacing
  );
  const radius: Record<string, number> = Object.assign(
    { none: 0, sm: 4, md: 8, lg: 12, full: 9999 },
    ...presetDesigns.map((d) => d.radius), ...presetThemeCssList.map((t) => t.radius),
    design.radius, dtcg?.radius ?? {}, figma?.radius ?? {}, themeCss.radius
  );

  const typeScale: Record<string, { fontSizePx: number; lineHeight: number; isLargeText: boolean }> = {
    xs: { fontSizePx: 12, lineHeight: 1.4, isLargeText: false },
    sm: { fontSizePx: 14, lineHeight: 1.45, isLargeText: false },
    base: { fontSizePx: 16, lineHeight: 1.5, isLargeText: false },
    lg: { fontSizePx: 18, lineHeight: 1.5, isLargeText: false },
    xl: { fontSizePx: 20, lineHeight: 1.4, isLargeText: false },
    "2xl": { fontSizePx: 24, lineHeight: 1.3, isLargeText: true },
  };
  for (const d of [...presetDesigns, design]) {
    for (const [k, v] of Object.entries(d.typography)) typeScale[k] = { fontSizePx: v.fontSizePx, lineHeight: v.lineHeight, isLargeText: v.fontSizePx >= 24 };
  }
  for (const tc of [...presetThemeCssList, themeCss]) {
    for (const [k, px] of Object.entries(tc.textSizes)) typeScale[k] = { fontSizePx: px, lineHeight: 1.4, isLargeText: px >= 24 };
  }

  const layers: readonly LayerName[] = contractInput.layers?.length
    ? (contractInput.layers as LayerName[])
    : figma?.layers.length ? (figma.layers as LayerName[]) : DEFAULT_LAYERS;

  const dtcgMotion: Record<string, MotionSpec> = {};
  for (const [k, ms] of Object.entries({ ...(dtcg?.motionDurationsMs ?? {}), ...(figma?.motionDurationsMs ?? {}) })) {
    const ex = DEFAULT_MOTION_TOKENS[k];
    dtcgMotion[k] = { durationMs: ms, easing: ex?.easing ?? [0.2, 0, 0, 1], properties: ex?.properties ?? ["opacity", "transform"] };
  }
  const motion = {
    tokens: { ...DEFAULT_MOTION_TOKENS, ...dtcgMotion, ...(contractInput.motion?.tokens ?? {}) },
    reducedMotion: contractInput.motion?.reducedMotion ?? ("instant" as const),
  };

  const interactions = { ...DEFAULT_INTERACTIONS } as Record<InteractionRole, InteractionSpec>;
  for (const [rk, ov] of Object.entries(contractInput.interactions ?? {})) {
    const role = rk as InteractionRole;
    if (ov && interactions[role]) interactions[role] = { ...interactions[role], ...ov, slots: { ...interactions[role].slots, ...(ov.slots ?? {}) } };
  }

  const defaultTheme: "light" | "dark" = contractInput.defaultTheme ?? themeCss.detectedDefaultTheme ?? "light";
  const themeSwitchStrategy: ThemeSwitchStrategy = contractInput.themeSwitchStrategy ?? "class";
  const aesthetics: AestheticsContract = {
    enabled: contractInput.aesthetics?.enabled ?? true,
    maxSurfaceNestingDepth: contractInput.aesthetics?.maxSurfaceNestingDepth ?? 2,
    maxPrimaryCtaPerViewport: contractInput.aesthetics?.maxPrimaryCtaPerViewport ?? 2,
    minHeadingBodyRatio: contractInput.aesthetics?.minHeadingBodyRatio ?? 1.25,
    maxProseLineWidthCh: contractInput.aesthetics?.maxProseLineWidthCh ?? 75,
  };

  // Canonical key-sorted JSON ensures contractHash is mathematically invariant to input key ordering (INV-CONTRACT-HASH-ORDER)
  const hashPayload = canonicalJson({
    themes: [...themes].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    ...(defaultTheme === "dark" ? { defaultTheme } : {}),
    themeSwitchStrategy, surfaces, inks, borders, layers, motion, aesthetics, interactions,
    roles: contractInput.roles ?? {},
  });
  const contractHash = createHash("sha256").update(hashPayload).digest("hex").slice(0, 12);

  return {
    version: 1,
    contractHash,
    visual: {
      themes, defaultTheme, themeSwitchStrategy, surfaces, inks, borders, space, radius, typeScale,
      contrast: {
        normalTextMin: contractInput.contrast?.normalTextMin ?? 4.5,
        largeTextMin: contractInput.contrast?.largeTextMin ?? 3.0,
        uiComponentMin: contractInput.contrast?.uiComponentMin ?? 3.0,
      },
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
  const lines = [
    `# kiku compact contract (${contract.contractHash})`,
    `themes: ${contract.visual.themes.join(",")} (${contract.visual.themeSwitchStrategy})`,
  ];
  const surf = Object.keys(contract.visual.surfaces).map((k) => `bg-surface-${k}`);
  const inks = Object.keys(contract.visual.inks).map((k) => `text-ink-${k}`);
  const borders = Object.keys(contract.visual.borders).map((k) => `border-border-${k}`);
  if (surf.length) lines.push(`surfaces: ${surf.join(", ")}`);
  if (inks.length) lines.push(`inks: ${inks.join(", ")}`);
  if (borders.length) lines.push(`borders: ${borders.join(", ")}`);
  lines.push(
    `layers: ${contract.layers.order.map((l) => `layer-${l}`).join(" < ")}`,
    `motion: ${Object.entries(contract.motion.tokens).map(([k, m]) => `motion-${k}(${m.durationMs}ms)`).join(", ")} | reduced=${contract.motion.reducedMotion}`
  );
  const roleSummaries = Object.entries(contract.roles).map(([role, r]) =>
    `kiku("${role}",{${r.variants ? Object.entries(r.variants).map(([vk, vals]) => `${vk}:${Object.keys(vals).join("|")}`).join(",") : "none"}})`
  );
  if (roleSummaries.length) lines.push(`roles: ${roleSummaries.join("; ")}`);
  lines.push(
    `aesthetics(enabled=${contract.aesthetics.enabled}): maxCardNest=${contract.aesthetics.maxSurfaceNestingDepth}, maxPrimaryCTA=${contract.aesthetics.maxPrimaryCtaPerViewport}, minHeadingRatio=${contract.aesthetics.minHeadingBodyRatio}, maxProseCh=${contract.aesthetics.maxProseLineWidthCh}`,
    `contrast: normal>=${contract.visual.contrast.normalTextMin}, large>=${contract.visual.contrast.largeTextMin}`
  );
  const out = lines.join("\n");
  return out.length <= 1200 ? out : out.slice(0, 1197) + "...";
}
