import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { contrastRatio, parseCssColor } from "./color.ts";
import { parseContractBoundary, readCssWithLocalImports } from "./contract.ts";
import { auditContractMatrix, type ContractMatrixAudit } from "./doctor.ts";
import { parseDtcgTokens } from "./dtcg.ts";
import { exportTailwindV4ThemeCss, parseFigmaVariablesJson } from "./exporters.ts";
import type { CompiledContract, ContractInput, ThemeSwitchStrategy } from "./types.ts";

export type TokenImportFormat =
  | "auto"
  | "figma-variables"
  | "dtcg"
  | "css-vars"
  | "tailwind-v4"
  | "tailwind-config";

export interface ImportTokensOptions {
  readonly inputPath?: string;
  readonly content?: string;
  readonly format?: TokenImportFormat;
  readonly outDir?: string;
  readonly write?: boolean;
}

export interface ImportTokensResult {
  readonly detectedFormat: Exclude<TokenImportFormat, "auto">;
  readonly themes: readonly string[];
  readonly surfacesCount: number;
  readonly inksCount: number;
  readonly bordersCount: number;
  readonly contractInput: ContractInput;
  readonly compiled: CompiledContract;
  readonly matrixAudit: ContractMatrixAudit;
  readonly contractJson: string;
  readonly designMd: string;
  readonly themeCss: string;
  readonly writtenFiles: readonly string[];
}

function detectFormat(
  content: string,
  hintPath?: string
): Exclude<TokenImportFormat, "auto"> {
  const trimmed = content.trim();
  const lowerPath = hintPath?.toLowerCase() ?? "";
  if (
    /tailwind\.config\.(?:js|cjs|mjs|ts|cts|mts)$/.test(lowerPath) ||
    (/(?:module\.exports|export\s+default)/.test(trimmed) && /\btheme\s*:/.test(trimmed))
  ) {
    return "tailwind-config";
  }
  const isJsonLike =
    trimmed.startsWith("{") ||
    /^\[\s*(?:[\[{"\]\d-]|true\b|false\b|null\b)/.test(trimmed) ||
    lowerPath.endsWith(".json");
  if (isJsonLike) {
    const parsed: unknown = JSON.parse(trimmed);
    if (!isRecord(parsed)) throw new Error("Expected a JSON token object");
    if (parsed.schema === "kiku.figma-variables.v1" || "collections" in parsed ||
        "variables" in parsed || (isRecord(parsed.meta) && "variables" in parsed.meta)) {
      return "figma-variables";
    }
    return "dtcg";
  }
  const css = trimmed.replace(/\/\*[\s\S]*?\*\//g, " ");
  if (/@theme\b|@import\s+["']tailwindcss["']/i.test(css)) return "tailwind-v4";
  return "css-vars";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Resolve aliases before handing the normalized variables to the shared Figma decoder.
function importFigmaVariables(content: string) {
  const payload: unknown = JSON.parse(content);
  if (!isRecord(payload)) throw new Error("Expected a Figma Variables object");
  const root = isRecord(payload.meta) ? payload.meta : payload;
  interface Variable {
    name: string;
    type: unknown;
    values: Record<string, unknown>;
    defaultMode?: string;
  }
  const variables: Variable[] = [];
  const byId = new Map<string, Variable>();
  const modes = new Map<string, string>();
  const defaults = new Map<string, string>();
  function addModes(raw: unknown) {
    if (Array.isArray(raw)) {
      for (const mode of raw) {
        if (isRecord(mode) && typeof mode.name === "string") {
          modes.set(String(mode.modeId ?? mode.id ?? mode.name), mode.name);
        }
      }
    } else if (isRecord(raw)) {
      for (const [id, name] of Object.entries(raw)) if (typeof name === "string") modes.set(id, name);
    }
  }
  function addVariables(raw: unknown, defaultMode?: string) {
    if (!isRecord(raw) && !Array.isArray(raw)) return;
    for (const [key, entry] of Object.entries(raw)) {
      if (!isRecord(entry)) throw new Error("Invalid Figma variable: " + key);
      const name = typeof entry.name === "string" ? entry.name : key;
      const values = entry.valuesByMode ?? entry.values;
      if (!isRecord(values) || !Object.keys(values).length) throw new Error("Missing Figma modes for " + name);
      const id = typeof entry.id === "string" ? entry.id : Array.isArray(raw) ? name : key;
      const variable = { name, type: entry.resolvedType, values,
        defaultMode: defaults.get(String(entry.variableCollectionId)) ?? defaultMode };
      variables.push(variable);
      byId.set(id, variable);
    }
  }
  addModes(root.modes);
  const collections = root.collections ?? root.variableCollections;
  if (isRecord(collections) || Array.isArray(collections)) {
    for (const [key, collection] of Object.entries(collections)) {
      if (!isRecord(collection)) continue;
      addModes(collection.modes);
      const mode = typeof collection.defaultModeId === "string" ? collection.defaultModeId : undefined;
      if (mode) defaults.set(String(collection.id ?? key), mode);
      addVariables(collection.variables, mode);
    }
  }
  addVariables(root.variables);
  if (!variables.length) throw new Error("No Figma variables found");

  function resolveValue(value: unknown, mode: string): unknown {
    const seen = new Set<string>();
    while (isRecord(value) && value.type === "VARIABLE_ALIAS") {
      const id = value.id;
      const target = typeof id === "string" ? byId.get(id) : undefined;
      if (!target) throw new Error("Unknown Figma variable alias: " + String(id));
      const keys = Object.keys(target.values);
      const theme = modes.get(mode) ?? mode;
      mode = keys.find(k => k === mode) ?? keys.find(k => (modes.get(k) ?? k) === theme)
        ?? target.defaultMode ?? (keys.includes("default") ? "default" : keys[0]!);
      const key = JSON.stringify([id, mode]);
      if (seen.has(key)) throw new Error("Cyclic Figma variable alias: " + id);
      seen.add(key);
      value = target.values[mode];
    }
    return value;
  }

  const entries = [];
  for (const { name, type, values } of variables) {
    const valuesByMode: Record<string, unknown> = Object.create(null);
    for (const [mode, raw] of Object.entries(values)) {
      const theme = modes.get(mode) ?? mode;
      // The shared decoder builds plain records indexed by token and mode names.
      if (theme in Object.prototype || name.split(/[/.]/).some(part => part in Object.prototype)) {
        throw new Error("Invalid Figma token or mode name: " + name);
      }
      const value = resolveValue(raw, mode);
      if (type === "COLOR") {
        if (typeof value === "string") parseCssColor(value);
        else if (isRecord(value) && typeof value.hex === "string") parseCssColor(value.hex);
        else if (!isRecord(value) || !["r", "g", "b"].every(k => Number.isFinite(value[k])) ||
            (value.a !== undefined && !Number.isFinite(value.a))) throw new Error("Invalid Figma color: " + name);
      } else if (type === "FLOAT" && !Number.isFinite(value)) throw new Error("Invalid Figma float: " + name);
      valuesByMode[theme] = value;
    }
    entries.push({ name, resolvedType: type, valuesByMode });
  }
  return parseFigmaVariablesJson({ variables: entries });
}

const SEMANTIC_UNPREFIXED_COLOR_VARS = new Set([
  "bg",
  "background",
  "surface",
  "card",
  "tint",
  "overlay",
  "accent",
  "accent-light",
  "accent-ink",
  "primary",
  "primary-foreground",
  "secondary",
  "secondary-foreground",
  "text",
  "fg",
  "foreground",
  "ink",
  "muted",
  "muted-foreground",
  "subtle",
  "border",
  "control-border",
  "ring",
  "focus",
  "divider",
  "success",
  "warning",
  "danger",
  "destructive",
]);

function classifyImportedColorName(
  tokenName: string
): { bucket: "surfaces" | "inks" | "borders"; key: string } {
  const clean = tokenName.replace(/^color-/, "");
  if (clean === "bg" || clean === "background") {
    return { bucket: "surfaces", key: "canvas" };
  }
  if (clean === "surface" || clean === "card") {
    return { bucket: "surfaces", key: "card" };
  }
  if (clean === "text" || clean === "fg" || clean === "foreground" || clean === "ink") {
    return { bucket: "inks", key: "primary" };
  }
  if (clean === "accent-ink" || clean === "primary-foreground" || clean === "accent-foreground") {
    return { bucket: "inks", key: "on-accent" };
  }
  if (clean === "muted-foreground") {
    return { bucket: "inks", key: "muted" };
  }
  if (clean === "border") {
    return { bucket: "borders", key: "default" };
  }
  if (clean === "focus") {
    return { bucket: "borders", key: "focus" };
  }
  if (clean.startsWith("surface-")) {
    return { bucket: "surfaces", key: clean.slice("surface-".length) };
  }
  if (clean.startsWith("bg-")) {
    return { bucket: "surfaces", key: clean.slice("bg-".length) };
  }
  if (clean.startsWith("ink-")) {
    return { bucket: "inks", key: clean.slice("ink-".length) };
  }
  if (clean.startsWith("text-")) {
    return { bucket: "inks", key: clean.slice("text-".length) };
  }
  if (clean.startsWith("border-")) {
    return { bucket: "borders", key: clean.slice("border-".length) };
  }
  if (/(canvas|card|surface|overlay|tint|accent|danger|destructive|success|warning|neutral)/.test(clean)) {
    return { bucket: "surfaces", key: clean };
  }
  if (/(border|ring|focus|outline|divider)/.test(clean)) {
    return { bucket: "borders", key: clean };
  }
  return { bucket: "inks", key: clean };
}

function parsePxOrMs(raw: string, unit: "px" | "ms"): number | null {
  const s = raw.trim().replace(/^["']|["']$/g, "");
  if (unit === "ms") {
    if (s.endsWith("ms")) {
      const n = Number(s.slice(0, -2));
      return Number.isFinite(n) ? n : null;
    }
    if (s.endsWith("s")) {
      const n = Number(s.slice(0, -1));
      return Number.isFinite(n) ? Math.round(n * 1000) : null;
    }
  } else {
    if (s.endsWith("px")) {
      const n = Number(s.slice(0, -2));
      return Number.isFinite(n) ? n : null;
    }
    if (s.endsWith("rem")) {
      const n = Number(s.slice(0, -3));
      return Number.isFinite(n) ? n * 16 : null;
    }
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function parseCssCustomProperties(cssText: string): {
  themes: string[];
  defaultTheme: "light" | "dark";
  themeSwitchStrategy: ThemeSwitchStrategy;
  surfaces: Record<string, Record<string, string>>;
  inks: Record<string, Record<string, string>>;
  borders: Record<string, Record<string, string>>;
  spacing: Record<string, number>;
  radius: Record<string, number>;
  layers: string[];
  motionDurationsMs: Record<string, number>;
} {
  const clean = cssText.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\//gs,
    token => token.startsWith("/*") ? " " : token);
  const surfaces: Record<string, Record<string, string>> = Object.create(null);
  const inks: Record<string, Record<string, string>> = Object.create(null);
  const borders: Record<string, Record<string, string>> = Object.create(null);
  const spacing: Record<string, number> = Object.create(null);
  const radius: Record<string, number> = Object.create(null);
  const layerPairs: { name: string; order: number }[] = [];
  const motionDurationsMs: Record<string, number> = Object.create(null);
  const themesSet = new Set<string>(["light"]);

  const rawByTheme: Record<string, Record<string, string>> = Object.create(null);
  const recordRaw = (theme: string, name: string, value: string) => {
    rawByTheme[theme] ??= Object.create(null);
    rawByTheme[theme]![name] = value;
  };
  const resolveVarRef = (theme: string, value: string): string => {
    const seen = new Set<string>();
    while (true) {
      const match = value.match(/^var\(\s*--([\w-]+)\s*(?:,\s*([\s\S]+))?\)$/);
      if (!match || seen.has(match[1]!)) return value;
      const name = match[1]!;
      seen.add(name);
      const resolved = rawByTheme[theme]?.[name] ?? rawByTheme["__root"]?.[name] ?? match[2]?.trim();
      if (!resolved) return value;
      value = resolved;
    }
  };

  const isParseableColorValue = (v: string): boolean => {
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

  const pending: Array<{ theme: string; name: string; rawVal: string; collectPrimitives: boolean }> = [];
  function declaration(text: string, theme: string) {
    const match = text.trim().match(/^--([\w-]+)\s*:\s*([\s\S]+)$/);
    if (!match) return;
    const name = match[1]!;
    const rawVal = match[2]!.trim().replace(/\s+/g, " ");
    if (!rawVal || rawVal === "initial") return;
    recordRaw(theme, name, rawVal);
    pending.push({ theme, name, rawVal, collectPrimitives: theme === "__root" });
  }

  const assignDeclarations = () => {
    for (const { theme, name, rawVal, collectPrimitives } of pending) {
      const value = resolveVarRef(theme, rawVal);

      if (name.startsWith("kiku-surface-")) {
        if (!isParseableColorValue(value)) continue;
        const k = name.slice("kiku-surface-".length);
        surfaces[k] ??= {};
        surfaces[k]![theme] = value;
      } else if (name.startsWith("kiku-ink-")) {
        if (!isParseableColorValue(value)) continue;
        const k = name.slice("kiku-ink-".length);
        inks[k] ??= {};
        inks[k]![theme] = value;
      } else if (name.startsWith("kiku-border-")) {
        if (!isParseableColorValue(value)) continue;
        const k = name.slice("kiku-border-".length);
        borders[k] ??= {};
        borders[k]![theme] = value;
      } else if (name.startsWith("color-")) {
        if (!isParseableColorValue(value)) continue;
        const { bucket, key } = classifyImportedColorName(name);
        const dest = bucket === "surfaces" ? surfaces : bucket === "inks" ? inks : borders;
        dest[key] ??= {};
        dest[key]![theme] = value;
      } else if (
        (name.startsWith("surface-") ||
          name.startsWith("ink-") ||
          name.startsWith("border-") ||
          SEMANTIC_UNPREFIXED_COLOR_VARS.has(name)) &&
        isParseableColorValue(value)
      ) {
        const { bucket, key } = classifyImportedColorName(name);
        const dest = bucket === "surfaces" ? surfaces : bucket === "inks" ? inks : borders;
        dest[key] ??= {};
        dest[key]![theme] = value;
      } else if (
        collectPrimitives &&
        (name.startsWith("kiku-space-") || name.startsWith("spacing-") || name.startsWith("space-"))
      ) {
        const k = name.startsWith("kiku-space-")
          ? name.slice("kiku-space-".length)
          : name.startsWith("spacing-")
            ? name.slice("spacing-".length)
            : name.slice("space-".length);
        const px = parsePxOrMs(value, "px");
        if (px !== null) spacing[k] = px;
      } else if (collectPrimitives && (name.startsWith("kiku-radius-") || name.startsWith("radius-"))) {
        const k = name.startsWith("kiku-radius-")
          ? name.slice("kiku-radius-".length)
          : name.slice("radius-".length);
        const px = parsePxOrMs(value, "px");
        if (px !== null) radius[k] = px;
      } else if (collectPrimitives && name.startsWith("kiku-layer-")) {
        const k = name.slice("kiku-layer-".length);
        const n = Number(value);
        if (Number.isFinite(n)) layerPairs.push({ name: k, order: n });
      } else if (collectPrimitives && /^kiku-motion-(.+)-duration$/.test(name)) {
        const k = name.match(/^kiku-motion-(.+)-duration$/)![1]!;
        const ms = parsePxOrMs(value, "ms");
        if (ms !== null) motionDurationsMs[k] = ms;
      }
    }
  };

  let hasClassSwitch = false;
  let hasDataThemeSwitch = false;
  let hasMediaSwitch = false;
  let hasExplicitLightBlock = false;
  let hasExplicitDarkBlock = false;

  // Read block boundaries outside strings and functions, including nested @media
  // and @keyframes. Only direct declarations belong to the selected theme.
  type Block = { media?: string; themes?: string[] };
  const stack: Block[] = [{}];
  let start = 0;
  let parens = 0;
  for (const token of clean.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\\.|[(){};]/gs)) {
    const symbol = token[0];
    if (symbol === "(") { parens++; continue; }
    if (symbol === ")") { parens = Math.max(0, parens - 1); continue; }
    if (parens || !["{", ";", "}"].includes(symbol)) continue;
    const current = stack[stack.length - 1]!;
    const statement = clean.slice(start, token.index).trim();
    start = token.index! + 1;
    if (symbol !== "{") {
      if (current.themes?.length) {
        for (const theme of current.themes) declaration(statement, theme);
      }
      if (symbol === "}" && stack.length > 1) stack.pop();
      continue;
    }

    const media = statement.match(/^@media\s*\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)$/i)?.[1];
    const block: Block = { media: media ?? current.media };
    if (/^@theme(?:\s|$)/.test(statement)) block.themes = ["__root"];
    else if (statement === ":root") {
      block.themes = [block.media ?? "__root"];
      if (block.media) hasMediaSwitch = true;
    } else {
      const matched: string[] = [];
      for (const selector of statement.split(",").map(s => s.trim()).filter(Boolean)) {
        const data = selector.match(/^(?:[a-z][\w-]*|:root)?\[data-theme\s*=\s*["']?([\w-]+)["']?\]$/i);
        const cls = selector.match(/^(?:[a-z][\w-]*|:root)?\.(?:theme-([\w-]+)|(light|dark))$/i);
        const theme = data?.[1] ?? cls?.[1] ?? cls?.[2];
        if (!theme) continue;
        if (theme in Object.prototype) throw new Error("Invalid CSS theme: " + theme);
        if (!matched.includes(theme)) matched.push(theme);
        if (data) hasDataThemeSwitch = true;
        else if (cls) hasClassSwitch = true;
      }
      if (matched.length) block.themes = matched;
    }
    for (const theme of block.themes ?? []) {
      if (theme === "__root") continue;
      themesSet.add(theme);
      if (theme === "dark") hasExplicitDarkBlock = true;
      if (theme === "light") hasExplicitLightBlock = true;
    }
    stack.push(block);
  }

  assignDeclarations();
  const isDarkDefault = hasExplicitLightBlock && !hasExplicitDarkBlock;
  const rootThemeTarget = isDarkDefault ? "dark" : "light";
  if (isDarkDefault) themesSet.add("dark");

  for (const table of [surfaces, inks, borders]) {
    for (const key of Object.keys(table)) {
      const map = table[key]!;
      if (map["__root"] !== undefined) {
        map[rootThemeTarget] ??= map["__root"];
        delete map["__root"];
      }
    }
  }

  const themeSwitchStrategy: ThemeSwitchStrategy = hasDataThemeSwitch
    ? "data-theme"
    : hasClassSwitch
      ? "class"
      : hasMediaSwitch
        ? "media"
        : "data-theme";

  layerPairs.sort((a, b) => a.order - b.order);
  const seenLayers = new Set<string>();
  const layers: string[] = [];
  for (const p of layerPairs) {
    if (!seenLayers.has(p.name)) {
      seenLayers.add(p.name);
      layers.push(p.name);
    }
  }

  return {
    themes: Array.from(themesSet),
    defaultTheme: isDarkDefault ? "dark" : "light",
    themeSwitchStrategy,
    surfaces,
    inks,
    borders,
    spacing,
    radius,
    layers,
    motionDurationsMs,
  };
}

function formatDesignMdFromCompiled(contract: CompiledContract): string {
  const lines: string[] = ["---", "colors:"];
  for (const [k, map] of Object.entries(contract.visual.surfaces)) {
    if (map["light"]) lines.push(`  surface-${k}: "${map["light"].raw}"`);
  }
  for (const [k, map] of Object.entries(contract.visual.inks)) {
    if (map["light"]) lines.push(`  ink-${k}: "${map["light"].raw}"`);
  }
  for (const [k, map] of Object.entries(contract.visual.borders)) {
    if (map["light"]) lines.push(`  border-${k}: "${map["light"].raw}"`);
  }
  lines.push("spacing:");
  for (const [k, px] of Object.entries(contract.visual.space)) {
    lines.push(`  ${k}: ${px}px`);
  }
  lines.push("radius:");
  for (const [k, px] of Object.entries(contract.visual.radius)) {
    lines.push(`  ${k}: ${px}px`);
  }
  lines.push(
    "---",
    "",
    "# Design Contract (Imported by kiku)",
    "",
    `- Themes: ${contract.visual.themes.join(", ")}`,
    `- Layers: ${contract.layers.order.join(" < ")}`,
    ""
  );
  return lines.join("\n");
}

function buildStarterRoles(
  surfaces: Record<string, Record<string, string>>,
  inks: Record<string, Record<string, string>>,
  borders: Record<string, Record<string, string>>
): ContractInput["roles"] {
  const sKeys = Object.keys(surfaces);
  const iKeys = Object.keys(inks);
  const bKeys = Object.keys(borders);

  const canvasKey = "canvas" in surfaces ? "canvas" : sKeys[0];
  const accentKey = "accent" in surfaces ? "accent" : canvasKey;
  const primaryInkKey = "primary" in inks ? "primary" : iKeys[0];
  const borderKey = "default" in borders ? "default" : bKeys[0];

  if (!canvasKey || !primaryInkKey) return undefined;

  const allThemes = Array.from(
    new Set([
      ...Object.values(surfaces).flatMap((m) => Object.keys(m)),
      ...Object.values(inks).flatMap((m) => Object.keys(m)),
    ])
  );
  if (allThemes.length === 0) allThemes.push("light");

  const minContrastForPair = (sKey: string, iKey: string): number => {
    const sMap = surfaces[sKey];
    const iMap = inks[iKey];
    if (!sMap || !iMap) return 0;
    const sFallback = sMap["light"] ?? Object.values(sMap)[0];
    const iFallback = iMap["light"] ?? Object.values(iMap)[0];
    if (!sFallback || !iFallback) return 0;
    let minRatio = Infinity;
    for (const theme of allThemes) {
      const sRaw = sMap[theme] ?? sFallback;
      const iRaw = iMap[theme] ?? iFallback;
      try {
        const sColor = parseCssColor(sRaw);
        const iColor = parseCssColor(iRaw);
        const r = contrastRatio(iColor.rgba, sColor.rgba);
        if (r < minRatio) minRatio = r;
      } catch {
        return 0;
      }
    }
    return Number.isFinite(minRatio) ? minRatio : 0;
  };

  const findBestInk = (sKey: string, preferred: readonly string[]): { key: string; ratio: number } => {
    for (const p of preferred) {
      if (p in inks) {
        const r = minContrastForPair(sKey, p);
        if (r >= 4.5) return { key: p, ratio: r };
      }
    }
    let bestKey = primaryInkKey;
    let bestRatio = -1;
    for (const k of iKeys) {
      const r = minContrastForPair(sKey, k);
      if (r > bestRatio) {
        bestRatio = r;
        bestKey = k;
      }
    }
    return { key: bestKey, ratio: bestRatio };
  };

  const ghostInk = findBestInk(canvasKey, [primaryInkKey]);
  let primarySurface = canvasKey;
  let primaryInk = ghostInk.key;
  if (accentKey) {
    const accentBest = findBestInk(accentKey, ["on-accent", primaryInkKey]);
    if (accentBest.ratio >= 4.5) {
      primarySurface = accentKey;
      primaryInk = accentBest.key;
    }
  }

  return {
    button: {
      base: [
        "k-button",
        "text-sm",
        "font-medium",
        "rounded-md",
        "motion-snap",
        "focus-visible:outline-none",
      ],
      defaultVariants: {
        variant: primarySurface === accentKey && accentKey !== canvasKey ? "primary" : "ghost",
      },
      variants: {
        variant: {
          primary: [
            `bg-surface-${primarySurface}`,
            `text-ink-${primaryInk}`,
          ],
          ghost: [
            `bg-surface-${canvasKey}`,
            `text-ink-${ghostInk.key}`,
            ...(borderKey ? [`border-border-${borderKey}`] : []),
          ],
        },
      },
      ownedProperties: ["backgroundColor", "color", "borderRadius"],
    },
  };
}

export interface ParsedTailwindV3Config {
  readonly themeSwitchStrategy: ThemeSwitchStrategy;
  readonly surfaces: Record<string, Record<string, string>>;
  readonly inks: Record<string, Record<string, string>>;
  readonly borders: Record<string, Record<string, string>>;
  readonly spacing: Record<string, number>;
  readonly radius: Record<string, number>;
}

function unwrapObjectLiteral(expr: ts.Expression): ts.ObjectLiteralExpression | null {
  let cur: ts.Expression = expr;
  while (true) {
    if (ts.isParenthesizedExpression(cur)) cur = cur.expression;
    else if (ts.isAsExpression(cur)) cur = cur.expression;
    else if (ts.isSatisfiesExpression(cur)) cur = cur.expression;
    else if (ts.isCallExpression(cur) && cur.arguments[0]) cur = cur.arguments[0];
    else break;
  }
  return ts.isObjectLiteralExpression(cur) ? cur : null;
}

function getPropName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return null;
}

function getStringVal(expr: ts.Expression): string | null {
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return expr.text.trim();
  }
  return null;
}

function isConcreteCssColor(val: string): boolean {
  const v = val.trim();
  if (!v || v.includes("var(")) return false;
  return /^(#[0-9a-fA-F]{3,8}|(?:rgb|rgba|hsl|hsla|oklch|lab|lch)\(.+\))$/.test(v);
}

/** Statically parse a Tailwind CSS v3 `tailwind.config.{js,ts,mjs}` via TypeScript AST (zero code execution). */
export function parseTailwindV3Config(code: string): ParsedTailwindV3Config {
  const sf = ts.createSourceFile("tailwind.config.ts", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

  const surfaces: Record<string, Record<string, string>> = {};
  const inks: Record<string, Record<string, string>> = {};
  const borders: Record<string, Record<string, string>> = {};
  const spacing: Record<string, number> = {};
  const radius: Record<string, number> = {};
  let themeSwitchStrategy: ThemeSwitchStrategy = "class";

  // Find root config object literal (`export default { ... }`, `module.exports = { ... }`, or `const config = { ... }`)
  let rootObj: ts.ObjectLiteralExpression | null = null;
  const varObjects = new Map<string, ts.ObjectLiteralExpression>();

  for (const stmt of sf.statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer) {
          const obj = unwrapObjectLiteral(decl.initializer);
          if (obj) varObjects.set(decl.name.text, obj);
        }
      }
    }
    if (ts.isExportAssignment(stmt)) {
      const obj = unwrapObjectLiteral(stmt.expression);
      if (obj) rootObj = obj;
      else if (ts.isIdentifier(stmt.expression) && varObjects.has(stmt.expression.text)) {
        rootObj = varObjects.get(stmt.expression.text)!;
      }
    }
    if (ts.isExpressionStatement(stmt) && ts.isBinaryExpression(stmt.expression)) {
      const lhs = stmt.expression.left.getText(sf).trim();
      if (lhs === "module.exports" || lhs === "exports.default") {
        const obj = unwrapObjectLiteral(stmt.expression.right);
        if (obj) rootObj = obj;
        else if (ts.isIdentifier(stmt.expression.right) && varObjects.has(stmt.expression.right.text)) {
          rootObj = varObjects.get(stmt.expression.right.text)!;
        }
      }
    }
  }

  if (!rootObj) {
    return { themeSwitchStrategy, surfaces, inks, borders, spacing, radius };
  }

  const findObjProp = (
    obj: ts.ObjectLiteralExpression,
    key: string
  ): ts.Expression | undefined => {
    for (const prop of obj.properties) {
      if (ts.isPropertyAssignment(prop) && getPropName(prop.name) === key) {
        return prop.initializer;
      }
    }
    return undefined;
  };

  const darkModeExpr = findObjProp(rootObj, "darkMode");
  if (darkModeExpr) {
    const dmStr = getStringVal(darkModeExpr);
    if (dmStr === "media") themeSwitchStrategy = "media";
    else if (dmStr === "class") themeSwitchStrategy = "class";
    else if (dmStr === "selector") themeSwitchStrategy = "class";
    else if (ts.isArrayLiteralExpression(darkModeExpr)) {
      const second = darkModeExpr.elements[1];
      const secondStr = second && ts.isExpression(second) ? getStringVal(second) : null;
      if (secondStr?.includes("data-theme")) themeSwitchStrategy = "data-theme";
      else themeSwitchStrategy = "class";
    }
  }

  const assignTailwindColor = (pathSegs: string[], rawColor: string) => {
    if (!isConcreteCssColor(rawColor)) return;
    const cleaned = pathSegs.filter((s) => s !== "DEFAULT");
    const joined = cleaned.join("-").toLowerCase();
    if (!joined) return;

    if (joined === "background" || joined === "canvas" || joined === "bg") {
      surfaces["canvas"] = { light: rawColor };
    } else if (joined === "card" || joined === "surface" || joined === "popover") {
      surfaces["card"] = { light: rawColor };
    } else if (joined === "primary" || joined === "accent" || joined === "brand") {
      surfaces["accent"] = { light: rawColor };
    } else if (joined === "foreground") {
      inks["primary"] = { light: rawColor };
    } else if (joined === "muted-foreground") {
      inks["muted"] = { light: rawColor };
    } else if (joined === "secondary-foreground") {
      inks["secondary"] = { light: rawColor };
    } else if (joined === "primary-foreground" || joined === "accent-foreground") {
      inks["on-accent"] = { light: rawColor };
    } else if (joined === "border") {
      borders["default"] = { light: rawColor };
    } else {
      const { bucket, key } = classifyImportedColorName(joined);
      const dest = bucket === "surfaces" ? surfaces : bucket === "inks" ? inks : borders;
      dest[key] ??= {};
      dest[key]!["light"] = rawColor;
    }
  };

  const walkColorObj = (obj: ts.ObjectLiteralExpression, prefix: string[]) => {
    for (const prop of obj.properties) {
      if (!ts.isPropertyAssignment(prop)) continue;
      const k = getPropName(prop.name);
      if (!k) continue;
      const str = getStringVal(prop.initializer);
      if (str !== null) {
        assignTailwindColor([...prefix, k], str);
      } else {
        const sub = unwrapObjectLiteral(prop.initializer);
        if (sub) walkColorObj(sub, [...prefix, k]);
      }
    }
  };

  const extractDimensionObj = (
    obj: ts.ObjectLiteralExpression,
    dest: Record<string, number>
  ) => {
    for (const prop of obj.properties) {
      if (!ts.isPropertyAssignment(prop)) continue;
      const k = getPropName(prop.name);
      if (!k) continue;
      const str = getStringVal(prop.initializer);
      if (str !== null) {
        const px = parsePxOrMs(str, "px");
        if (px !== null) dest[k] = px;
      } else if (ts.isNumericLiteral(prop.initializer)) {
        dest[k] = Number(prop.initializer.text);
      }
    }
  };

  const processThemeSection = (themeObj: ts.ObjectLiteralExpression) => {
    const colorsExpr = findObjProp(themeObj, "colors");
    if (colorsExpr) {
      const cObj = unwrapObjectLiteral(colorsExpr);
      if (cObj) walkColorObj(cObj, []);
    }
    const spacingExpr = findObjProp(themeObj, "spacing");
    if (spacingExpr) {
      const sObj = unwrapObjectLiteral(spacingExpr);
      if (sObj) extractDimensionObj(sObj, spacing);
    }
    const radiusExpr = findObjProp(themeObj, "borderRadius");
    if (radiusExpr) {
      const rObj = unwrapObjectLiteral(radiusExpr);
      if (rObj) extractDimensionObj(rObj, radius);
    }
  };

  const themeExpr = findObjProp(rootObj, "theme");
  if (themeExpr) {
    const themeObj = unwrapObjectLiteral(themeExpr);
    if (themeObj) {
      processThemeSection(themeObj);
      const extendExpr = findObjProp(themeObj, "extend");
      if (extendExpr) {
        const extObj = unwrapObjectLiteral(extendExpr);
        if (extObj) processThemeSection(extObj);
      }
    }
  }

  return { themeSwitchStrategy, surfaces, inks, borders, spacing, radius };
}

/** Import Figma Variables JSON, W3C DTCG JSON, CSS custom properties, Tailwind v4 `@theme`, or Tailwind v3 `tailwind.config.*` into a kiku contract. */
export async function importDesignTokens(
  options: ImportTokensOptions
): Promise<ImportTokensResult> {
  let rawContent = options.content;
  if (rawContent === undefined) {
    if (!options.inputPath) {
      throw new Error("importDesignTokens requires either `inputPath` or `content`");
    }
    const resolvedInput = resolve(options.inputPath);
    if (!existsSync(resolvedInput)) {
      throw new Error(`Input token file not found: ${resolvedInput}`);
    }
    rawContent = resolvedInput.toLowerCase().endsWith(".css")
      ? readCssWithLocalImports(resolvedInput)
      : readFileSync(resolvedInput, "utf8");
  }

  const requested = options.format ?? "auto";
  const detectedFormat =
    requested === "auto" ? detectFormat(rawContent, options.inputPath) : requested;

  let surfaces: Record<string, Record<string, string>> = {};
  let inks: Record<string, Record<string, string>> = {};
  let borders: Record<string, Record<string, string>> = {};
  let layers: readonly string[] = [];
  let motionDurationsMs: Record<string, number> = {};
  let motionEasings: Record<string, readonly [number, number, number, number]> = {};
  let dtcgSpacing: Record<string, number> = {};
  let dtcgRadius: Record<string, number> = {};
  let detectedStrategy: ThemeSwitchStrategy = "data-theme";
  let detectedDefaultTheme: "light" | "dark" = "light";

  if (detectedFormat === "figma-variables") {
    const parsed = importFigmaVariables(rawContent);
    surfaces = parsed.surfaces;
    inks = parsed.inks;
    borders = parsed.borders;
    layers = parsed.layers;
    motionDurationsMs = parsed.motionDurationsMs;
    dtcgSpacing = parsed.spacing;
    dtcgRadius = parsed.radius;
  } else if (detectedFormat === "tailwind-config") {
    const parsed = parseTailwindV3Config(rawContent);
    surfaces = parsed.surfaces;
    inks = parsed.inks;
    borders = parsed.borders;
    dtcgSpacing = parsed.spacing;
    dtcgRadius = parsed.radius;
    detectedStrategy = parsed.themeSwitchStrategy;
  } else if (detectedFormat === "dtcg") {
    const parsed = parseDtcgTokens(rawContent);
    for (const [themeName, map] of Object.entries(parsed.colorsByTheme)) {
      for (const [token, val] of Object.entries(map)) {
        const { bucket, key } = classifyImportedColorName(token);
        const dest = bucket === "surfaces" ? surfaces : bucket === "inks" ? inks : borders;
        dest[key] ??= {};
        dest[key]![themeName] = val;
      }
    }
    dtcgSpacing = parsed.spacing;
    dtcgRadius = parsed.radius;
    motionDurationsMs = parsed.motionDurationsMs;
    motionEasings = parsed.motionEasings;
  } else {
    const parsed = parseCssCustomProperties(rawContent);
    surfaces = parsed.surfaces;
    inks = parsed.inks;
    borders = parsed.borders;
    dtcgSpacing = parsed.spacing;
    dtcgRadius = parsed.radius;
    layers = parsed.layers;
    motionDurationsMs = parsed.motionDurationsMs;
    detectedStrategy = parsed.themeSwitchStrategy;
    detectedDefaultTheme = parsed.defaultTheme;
  }

  const starterRoles = buildStarterRoles(surfaces, inks, borders);
  const motionTokens: Record<
    string,
    { durationMs: number; easing: [number, number, number, number]; properties: ["opacity", "transform"] }
  > = {};
  for (const [k, durationMs] of Object.entries(motionDurationsMs)) {
    if (!k || k === "__proto__" || k === "constructor" || k === "prototype") continue;
    const easing = Object.hasOwn(motionEasings, k) ? motionEasings[k] : undefined;
    motionTokens[k] = {
      durationMs,
      easing: easing ? [easing[0], easing[1], easing[2], easing[3]] : [0.2, 0, 0, 1],
      properties: ["opacity", "transform"],
    };
  }

  const contractInput: ContractInput = {
    $schema: "https://kiku.dev/schemas/kiku.contract.schema.json",
    ...(detectedDefaultTheme === "dark" ? { defaultTheme: "dark" as const } : {}),
    themeSwitchStrategy: detectedStrategy,
    ...(layers.length > 0 ? { layers } : {}),
    ...(Object.keys(motionTokens).length > 0 ? { motion: { tokens: motionTokens } } : {}),
    surfaces,
    inks,
    borders,
    ...(starterRoles ? { roles: starterRoles } : {}),
  };

  const designLines = ["---"];
  if (Object.keys(dtcgSpacing).length > 0) {
    designLines.push("spacing:");
    for (const [k, px] of Object.entries(dtcgSpacing)) {
      designLines.push(`  ${k}: ${px}px`);
    }
  }
  if (Object.keys(dtcgRadius).length > 0) {
    designLines.push("radius:");
    for (const [k, px] of Object.entries(dtcgRadius)) {
      designLines.push(`  ${k}: ${px}px`);
    }
  }
  designLines.push("---", "");

  const compiled = await parseContractBoundary({
    contractInput,
    designMdContent: designLines.join("\n"),
  });

  const matrixAudit = auditContractMatrix(compiled);
  const contractJson = JSON.stringify(contractInput, null, 2) + "\n";
  const designMd = formatDesignMdFromCompiled(compiled);
  const themeCss = exportTailwindV4ThemeCss(compiled);

  const writtenFiles: string[] = [];
  if (options.write && options.outDir) {
    const outDir = resolve(options.outDir);
    mkdirSync(outDir, { recursive: true });
    const contractJsonPath = join(outDir, "kiku.contract.json");
    const designMdPath = join(outDir, "DESIGN.md");
    const themeCssPath = join(outDir, "theme.css");
    writeFileSync(contractJsonPath, contractJson);
    writeFileSync(designMdPath, designMd);
    writeFileSync(themeCssPath, themeCss);
    writtenFiles.push(contractJsonPath, designMdPath, themeCssPath);
  }

  return {
    detectedFormat,
    themes: compiled.visual.themes.map(String),
    surfacesCount: Object.keys(compiled.visual.surfaces).length,
    inksCount: Object.keys(compiled.visual.inks).length,
    bordersCount: Object.keys(compiled.visual.borders).length,
    contractInput,
    compiled,
    matrixAudit,
    contractJson,
    designMd,
    themeCss,
    writtenFiles,
  };
}
