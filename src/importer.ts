import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { contrastRatio, parseCssColor } from "./color.ts";
import { parseContractBoundary, readCssWithLocalImports } from "./contract.ts";
import { auditContractMatrix, type ContractMatrixAudit } from "./doctor.ts";
import { parseDtcgTokens } from "./dtcg.ts";
import { exportTailwindV4ThemeCss, parseFigmaVariablesJson } from "./exporters.ts";
import type { CompiledContract, ContractInput, ThemeSwitchStrategy } from "./types.ts";

export type TokenImportFormat = "auto" | "figma-variables" | "dtcg" | "css-vars" | "tailwind-v4" | "tailwind-config";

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

function detectFormat(content: string, hintPath?: string): Exclude<TokenImportFormat, "auto"> {
  const trimmed = content.trim(), lower = hintPath?.toLowerCase() ?? "";
  if (/tailwind\.config\.(?:js|cjs|mjs|ts|cts|mts)$/.test(lower) || (/(?:module\.exports|export\s+default)/.test(trimmed) && /\btheme\s*:/.test(trimmed))) {
    return "tailwind-config";
  }
  if (trimmed.startsWith("{") || trimmed.startsWith("[") || lower.endsWith(".json")) {
    try {
      const p = JSON.parse(trimmed) as Record<string, unknown>;
      if (p["schema"] === "kiku.figma-variables.v1" || "collections" in p || "variables" in p || trimmed.includes('"valuesByMode"')) return "figma-variables";
      return "dtcg";
    } catch { /* fall through */ }
  }
  return /@theme\b/i.test(trimmed) ? "tailwind-v4" : "css-vars";
}

const SEMANTIC_UNPREFIXED = new Set([
  "bg", "background", "surface", "card", "tint", "overlay", "accent", "accent-light", "accent-ink",
  "primary", "primary-foreground", "secondary", "secondary-foreground", "text", "fg", "foreground",
  "ink", "muted", "muted-foreground", "subtle", "border", "control-border", "ring", "focus", "divider",
  "success", "warning", "danger", "destructive",
]);

function classifyImportedColorName(tokenName: string): { bucket: "surfaces" | "inks" | "borders"; key: string } {
  const clean = tokenName.replace(/^color-/, "");
  const exact: Record<string, { bucket: "surfaces" | "inks" | "borders"; key: string }> = {
    bg: { bucket: "surfaces", key: "canvas" }, background: { bucket: "surfaces", key: "canvas" },
    surface: { bucket: "surfaces", key: "card" }, card: { bucket: "surfaces", key: "card" },
    text: { bucket: "inks", key: "primary" }, fg: { bucket: "inks", key: "primary" },
    foreground: { bucket: "inks", key: "primary" }, ink: { bucket: "inks", key: "primary" },
    "accent-ink": { bucket: "inks", key: "on-accent" }, "primary-foreground": { bucket: "inks", key: "on-accent" },
    "accent-foreground": { bucket: "inks", key: "on-accent" }, "muted-foreground": { bucket: "inks", key: "muted" },
    border: { bucket: "borders", key: "default" }, focus: { bucket: "borders", key: "focus" },
  };
  if (exact[clean]) return exact[clean]!;
  if (clean.startsWith("surface-")) return { bucket: "surfaces", key: clean.slice(8) };
  if (clean.startsWith("bg-")) return { bucket: "surfaces", key: clean.slice(3) };
  if (clean.startsWith("ink-")) return { bucket: "inks", key: clean.slice(4) };
  if (clean.startsWith("text-")) return { bucket: "inks", key: clean.slice(5) };
  if (clean.startsWith("border-")) return { bucket: "borders", key: clean.slice(7) };
  if (/(canvas|card|surface|overlay|tint|accent|danger|destructive|success|warning|neutral)/.test(clean)) return { bucket: "surfaces", key: clean };
  if (/(border|ring|focus|outline|divider)/.test(clean)) return { bucket: "borders", key: clean };
  return { bucket: "inks", key: clean };
}

function parsePxOrMs(raw: string, unit: "px" | "ms"): number | null {
  const s = raw.trim().replace(/^["']|["']$/g, "");
  const [cut, mul] = unit === "ms"
    ? (s.endsWith("ms") ? [2, 1] : s.endsWith("s") ? [1, 1000] : [0, 1])
    : (s.endsWith("px") ? [2, 1] : s.endsWith("rem") ? [3, 16] : [0, 1]);
  const n = Number(cut ? s.slice(0, -cut) : s);
  return Number.isFinite(n) ? (unit === "ms" && mul === 1000 ? Math.round(n * 1000) : n * mul!) : null;
}

function parseCssCustomProperties(cssText: string) {
  const clean = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
  const surfaces: Record<string, Record<string, string>> = {};
  const inks: Record<string, Record<string, string>> = {};
  const borders: Record<string, Record<string, string>> = {};
  const spacing: Record<string, number> = {};
  const radius: Record<string, number> = {};
  const layerPairs: { name: string; order: number }[] = [];
  const motionDurationsMs: Record<string, number> = {};
  const themesSet = new Set<string>(["light"]);
  const rawByTheme: Record<string, Record<string, string>> = {};

  const resolveVarRef = (theme: string, value: string, depth = 0): string => {
    if (depth > 4) return value;
    const m = value.match(/^var\(\s*--([a-zA-Z0-9_-]+)(?:\s*,\s*([^)]+))?\s*\)$/);
    if (!m) return value;
    const resolved = rawByTheme[theme]?.[m[1]!] ?? rawByTheme["__root"]?.[m[1]!] ?? rawByTheme["light"]?.[m[1]!] ?? m[2]?.trim();
    return resolved ? resolveVarRef(theme, resolved, depth + 1) : value;
  };
  const isColor = (v: string): boolean => {
    const s = v.trim().toLowerCase();
    return Boolean(s) && !s.includes("var(") && !s.includes("color-mix(") &&
      (s === "white" || s === "black" || s === "transparent" || /^#[0-9a-f]{3,8}$/.test(s) || /^(?:rgb|rgba|hsl|hsla|oklch)\(.+\)$/.test(s));
  };
  const putRole = (name: string, theme: string, val: string) => {
    const { bucket, key } = classifyImportedColorName(name);
    const dest = bucket === "surfaces" ? surfaces : bucket === "inks" ? inks : borders;
    (dest[key] ??= {})[theme] = val;
  };

  const scanBlock = (block: string, theme: string, collectPrims: boolean) => {
    if (theme !== "__root") themesSet.add(theme);
    const entries: Array<[string, string]> = [];
    const re = /--([a-zA-Z0-9_-]+)\s*:\s*([^;]+);/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(block)) !== null) {
      const name = m[1]!, value = m[2]!.trim();
      if (!value || value === "initial") continue;
      (rawByTheme[theme] ??= {})[name] = value;
      entries.push([name, value]);
    }
    for (const [name, rawVal] of entries) {
      const val = resolveVarRef(theme, rawVal);
      if (name.startsWith("kiku-surface-")) { if (isColor(val)) (surfaces[name.slice(13)] ??= {})[theme] = val; }
      else if (name.startsWith("kiku-ink-")) { if (isColor(val)) (inks[name.slice(9)] ??= {})[theme] = val; }
      else if (name.startsWith("kiku-border-")) { if (isColor(val)) (borders[name.slice(12)] ??= {})[theme] = val; }
      else if ((name.startsWith("color-") || name.startsWith("surface-") || name.startsWith("ink-") || name.startsWith("border-") || SEMANTIC_UNPREFIXED.has(name)) && isColor(val)) {
        putRole(name, theme, val);
      } else if (collectPrims) {
        if (name.startsWith("kiku-space-") || name.startsWith("spacing-") || name.startsWith("space-")) {
          const k = name.replace(/^(?:kiku-space|spacing|space)-/, "");
          const px = parsePxOrMs(val, "px"); if (px !== null) spacing[k] = px;
        } else if (name.startsWith("kiku-radius-") || name.startsWith("radius-")) {
          const k = name.replace(/^(?:kiku-radius|radius)-/, "");
          const px = parsePxOrMs(val, "px"); if (px !== null) radius[k] = px;
        } else if (name.startsWith("kiku-layer-")) {
          const n = Number(val); if (Number.isFinite(n)) layerPairs.push({ name: name.slice(11), order: n });
        } else if (name.startsWith("kiku-motion-") && name.endsWith("-duration")) {
          const ms = parsePxOrMs(val, "ms"); if (ms !== null) motionDurationsMs[name.slice(12, -9)] = ms;
        }
      }
    }
  };

  let hasClass = false, hasDataTheme = false, hasMedia = false, hasLight = false, hasDark = false;
  for (const m of clean.matchAll(/@theme(?:\s+(?:inline|static|reference|default))*\s*\{([\s\S]*?)\}/g)) scanBlock(m[1]!, "__root", true);
  for (const m of clean.matchAll(/:root\s*\{([\s\S]*?)\}/g)) scanBlock(m[1]!, "__root", true);
  for (const m of clean.matchAll(/@media\s*\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)\s*\{\s*:root\s*\{([\s\S]*?)\}\s*\}/g)) {
    hasMedia = true; if (m[1] === "light") hasLight = true; else hasDark = true; scanBlock(m[2]!, m[1]!, false);
  }
  for (const m of clean.matchAll(/(?:(?:html)?\.(light|dark)|\[data-theme=["'](light|dark)["']\])\s*\{([\s\S]*?)\}/g)) {
    const t = (m[1] ?? m[2])!;
    if (m[0].includes("data-theme")) hasDataTheme = true; else hasClass = true;
    if (t === "light") hasLight = true; else hasDark = true;
    scanBlock(m[3]!, t, false);
  }
  for (const [re, isData] of [[/\[data-theme=["']([^"']+)["']\]\s*\{([\s\S]*?)\}/g, true], [/\.theme-([a-zA-Z0-9_-]+)\s*\{([\s\S]*?)\}/g, false]] as const) {
    for (const m of clean.matchAll(re)) {
      if (m[1] === "light" || m[1] === "dark") continue;
      if (isData) hasDataTheme = true; else hasClass = true;
      scanBlock(m[2]!, m[1]!, false);
    }
  }

  const isDarkDefault = hasLight && !hasDark;
  const rootTarget = isDarkDefault ? "dark" : "light";
  if (isDarkDefault) themesSet.add("dark");
  for (const table of [surfaces, inks, borders]) {
    for (const map of Object.values(table)) {
      if (map["__root"] !== undefined) { map[rootTarget] ??= map["__root"]; delete map["__root"]; }
    }
  }

  layerPairs.sort((a, b) => a.order - b.order);
  const layers = Array.from(new Set(layerPairs.map((p) => p.name)));
  const themeSwitchStrategy: ThemeSwitchStrategy = hasDataTheme ? "data-theme" : hasClass ? "class" : hasMedia ? "media" : "data-theme";
  return { themes: Array.from(themesSet), defaultTheme: rootTarget as "light" | "dark", themeSwitchStrategy, surfaces, inks, borders, spacing, radius, layers, motionDurationsMs };
}

function formatDesignMdFromCompiled(contract: CompiledContract): string {
  const lines = [
    "---", "colors:",
    ...Object.entries(contract.visual.surfaces).flatMap(([k, m]) => (m["light"] ? [`  surface-${k}: "${m["light"].raw}"`] : [])),
    ...Object.entries(contract.visual.inks).flatMap(([k, m]) => (m["light"] ? [`  ink-${k}: "${m["light"].raw}"`] : [])),
    ...Object.entries(contract.visual.borders).flatMap(([k, m]) => (m["light"] ? [`  border-${k}: "${m["light"].raw}"`] : [])),
    "spacing:", ...Object.entries(contract.visual.space).map(([k, px]) => `  ${k}: ${px}px`),
    "radius:", ...Object.entries(contract.visual.radius).map(([k, px]) => `  ${k}: ${px}px`),
    "---", "", "# Design Contract (Imported by kiku)", "",
    `- Themes: ${contract.visual.themes.join(", ")}`,
    `- Layers: ${contract.layers.order.join(" < ")}`, "",
  ];
  return lines.join("\n");
}

function buildStarterRoles(
  surfaces: Record<string, Record<string, string>>,
  inks: Record<string, Record<string, string>>,
  borders: Record<string, Record<string, string>>
): ContractInput["roles"] {
  const canvasKey = "canvas" in surfaces ? "canvas" : Object.keys(surfaces)[0];
  const accentKey = "accent" in surfaces ? "accent" : canvasKey;
  const primaryInkKey = "primary" in inks ? "primary" : Object.keys(inks)[0];
  const borderKey = "default" in borders ? "default" : Object.keys(borders)[0];
  if (!canvasKey || !primaryInkKey) return undefined;

  const themes = Array.from(new Set([...Object.values(surfaces), ...Object.values(inks)].flatMap((m) => Object.keys(m))));
  if (themes.length === 0) themes.push("light");

  const minContrast = (sKey: string, iKey: string): number => {
    const sMap = surfaces[sKey], iMap = inks[iKey];
    const sFb = sMap?.["light"] ?? (sMap ? Object.values(sMap)[0] : undefined);
    const iFb = iMap?.["light"] ?? (iMap ? Object.values(iMap)[0] : undefined);
    if (!sMap || !iMap || !sFb || !iFb) return 0;
    let min = Infinity;
    for (const t of themes) {
      try { min = Math.min(min, contrastRatio(parseCssColor(iMap[t] ?? iFb).rgba, parseCssColor(sMap[t] ?? sFb).rgba)); }
      catch { return 0; }
    }
    return Number.isFinite(min) ? min : 0;
  };
  const bestInk = (sKey: string, pref: readonly string[]) => {
    for (const p of pref) if (p in inks) { const r = minContrast(sKey, p); if (r >= 4.5) return { key: p, ratio: r }; }
    let best = { key: primaryInkKey, ratio: -1 };
    for (const k of Object.keys(inks)) { const r = minContrast(sKey, k); if (r > best.ratio) best = { key: k, ratio: r }; }
    return best;
  };

  const ghostInk = bestInk(canvasKey, [primaryInkKey]);
  let primarySurface = canvasKey, primaryInk = ghostInk.key;
  if (accentKey) {
    const ab = bestInk(accentKey, ["on-accent", primaryInkKey]);
    if (ab.ratio >= 4.5) { primarySurface = accentKey; primaryInk = ab.key; }
  }
  return {
    button: {
      base: ["k-button", "text-sm", "font-medium", "rounded-md", "motion-snap", "focus-visible:outline-none"],
      defaultVariants: { variant: primarySurface === accentKey && accentKey !== canvasKey ? "primary" : "ghost" },
      variants: {
        variant: {
          primary: [`bg-surface-${primarySurface}`, `text-ink-${primaryInk}`],
          ghost: [`bg-surface-${canvasKey}`, `text-ink-${ghostInk.key}`, ...(borderKey ? [`border-border-${borderKey}`] : [])],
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

function unwrapObj(expr: ts.Expression): ts.ObjectLiteralExpression | null {
  let cur: ts.Expression = expr;
  while (true) {
    if (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur)) cur = cur.expression;
    else if (ts.isCallExpression(cur) && cur.arguments[0]) cur = cur.arguments[0];
    else break;
  }
  return ts.isObjectLiteralExpression(cur) ? cur : null;
}
const propName = (n: ts.PropertyName): string | null =>
  ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNumericLiteral(n) ? n.text : null;
const strVal = (e: ts.Expression): string | null =>
  ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e) ? e.text.trim() : null;

/** Statically parse a Tailwind CSS v3 `tailwind.config.{js,ts,mjs}` via TypeScript AST (zero code execution). */
export function parseTailwindV3Config(code: string): ParsedTailwindV3Config {
  const sf = ts.createSourceFile("tailwind.config.ts", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const surfaces: Record<string, Record<string, string>> = {};
  const inks: Record<string, Record<string, string>> = {};
  const borders: Record<string, Record<string, string>> = {};
  const spacing: Record<string, number> = {};
  const radius: Record<string, number> = {};
  let themeSwitchStrategy: ThemeSwitchStrategy = "class";

  let rootObj: ts.ObjectLiteralExpression | null = null;
  const varObjects = new Map<string, ts.ObjectLiteralExpression>();
  const resolveObj = (e: ts.Expression) => unwrapObj(e) ?? (ts.isIdentifier(e) ? varObjects.get(e.text) ?? null : null);

  for (const stmt of sf.statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const d of stmt.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.initializer) { const o = unwrapObj(d.initializer); if (o) varObjects.set(d.name.text, o); }
      }
    } else if (ts.isExportAssignment(stmt)) {
      rootObj = resolveObj(stmt.expression) ?? rootObj;
    } else if (ts.isExpressionStatement(stmt) && ts.isBinaryExpression(stmt.expression)) {
      const lhs = stmt.expression.left.getText(sf).trim();
      if (lhs === "module.exports" || lhs === "exports.default") rootObj = resolveObj(stmt.expression.right) ?? rootObj;
    }
  }
  if (!rootObj) return { themeSwitchStrategy, surfaces, inks, borders, spacing, radius };

  const getProp = (o: ts.ObjectLiteralExpression, key: string) =>
    o.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && propName(p.name) === key)?.initializer;

  const dm = getProp(rootObj, "darkMode");
  if (dm) {
    const s = strVal(dm);
    if (s === "media") themeSwitchStrategy = "media";
    else if (ts.isArrayLiteralExpression(dm)) {
      const sec = dm.elements[1] && ts.isExpression(dm.elements[1]) ? strVal(dm.elements[1]) : null;
      themeSwitchStrategy = sec?.includes("data-theme") ? "data-theme" : "class";
    }
  }

  const walkColors = (obj: ts.ObjectLiteralExpression, prefix: string[]) => {
    for (const p of obj.properties) {
      if (!ts.isPropertyAssignment(p)) continue;
      const k = propName(p.name); if (!k) continue;
      const s = strVal(p.initializer);
      if (s !== null) {
        if (!s || s.includes("var(") || !/^(#[0-9a-fA-F]{3,8}|(?:rgb|rgba|hsl|hsla|oklch|lab|lch)\(.+\))$/.test(s)) continue;
        const joined = [...prefix, k].filter((x) => x !== "DEFAULT").join("-").toLowerCase();
        if (!joined) continue;
        const twMap: Record<string, [Record<string, Record<string, string>>, string]> = {
          background: [surfaces, "canvas"], canvas: [surfaces, "canvas"], bg: [surfaces, "canvas"],
          card: [surfaces, "card"], surface: [surfaces, "card"], popover: [surfaces, "card"],
          primary: [surfaces, "accent"], accent: [surfaces, "accent"], brand: [surfaces, "accent"],
          foreground: [inks, "primary"], "muted-foreground": [inks, "muted"], "secondary-foreground": [inks, "secondary"],
          "primary-foreground": [inks, "on-accent"], "accent-foreground": [inks, "on-accent"], border: [borders, "default"],
        };
        const hit = twMap[joined];
        if (hit) hit[0][hit[1]] = { light: s };
        else {
          const { bucket, key } = classifyImportedColorName(joined);
          ((bucket === "surfaces" ? surfaces : bucket === "inks" ? inks : borders)[key] ??= {})["light"] = s;
        }
      } else { const sub = unwrapObj(p.initializer); if (sub) walkColors(sub, [...prefix, k]); }
    }
  };

  const extractDims = (obj: ts.ObjectLiteralExpression, dest: Record<string, number>) => {
    for (const p of obj.properties) {
      if (!ts.isPropertyAssignment(p)) continue;
      const k = propName(p.name); if (!k) continue;
      const s = strVal(p.initializer);
      if (s !== null) { const px = parsePxOrMs(s, "px"); if (px !== null) dest[k] = px; }
      else if (ts.isNumericLiteral(p.initializer)) dest[k] = Number(p.initializer.text);
    }
  };

  const processTheme = (obj: ts.ObjectLiteralExpression) => {
    const c = getProp(obj, "colors"); if (c) { const o = unwrapObj(c); if (o) walkColors(o, []); }
    const sp = getProp(obj, "spacing"); if (sp) { const o = unwrapObj(sp); if (o) extractDims(o, spacing); }
    const rd = getProp(obj, "borderRadius"); if (rd) { const o = unwrapObj(rd); if (o) extractDims(o, radius); }
  };

  const themeExpr = getProp(rootObj, "theme");
  const themeObj = themeExpr ? unwrapObj(themeExpr) : null;
  if (themeObj) {
    processTheme(themeObj);
    const ext = getProp(themeObj, "extend");
    const extObj = ext ? unwrapObj(ext) : null;
    if (extObj) processTheme(extObj);
  }
  return { themeSwitchStrategy, surfaces, inks, borders, spacing, radius };
}

/** Import Figma Variables JSON, W3C DTCG JSON, CSS custom properties, Tailwind v4 `@theme`, or Tailwind v3 `tailwind.config.*` into a kiku contract. */
export async function importDesignTokens(options: ImportTokensOptions): Promise<ImportTokensResult> {
  let rawContent = options.content;
  if (rawContent === undefined) {
    if (!options.inputPath) throw new Error("importDesignTokens requires either `inputPath` or `content`");
    const abs = resolve(options.inputPath);
    if (!existsSync(abs)) throw new Error(`Input token file not found: ${abs}`);
    rawContent = abs.toLowerCase().endsWith(".css") ? readCssWithLocalImports(abs) : readFileSync(abs, "utf8");
  }

  const detectedFormat = (options.format ?? "auto") === "auto" ? detectFormat(rawContent, options.inputPath) : options.format as Exclude<TokenImportFormat, "auto">;
  let surfaces: Record<string, Record<string, string>> = {};
  let inks: Record<string, Record<string, string>> = {};
  let borders: Record<string, Record<string, string>> = {};
  let layers: readonly string[] = [];
  let motionDurationsMs: Record<string, number> = {};
  let dtcgSpacing: Record<string, number> = {};
  let dtcgRadius: Record<string, number> = {};
  let detectedStrategy: ThemeSwitchStrategy = "data-theme";
  let detectedDefaultTheme: "light" | "dark" = "light";

  if (detectedFormat === "figma-variables") {
    const p = parseFigmaVariablesJson(rawContent);
    ({ surfaces, inks, borders, layers, motionDurationsMs, spacing: dtcgSpacing, radius: dtcgRadius } = p);
  } else if (detectedFormat === "tailwind-config") {
    const p = parseTailwindV3Config(rawContent);
    ({ surfaces, inks, borders, spacing: dtcgSpacing, radius: dtcgRadius, themeSwitchStrategy: detectedStrategy } = p);
  } else if (detectedFormat === "dtcg") {
    const p = parseDtcgTokens(rawContent);
    for (const [tn, map] of Object.entries(p.colorsByTheme)) {
      for (const [tok, val] of Object.entries(map)) {
        const { bucket, key } = classifyImportedColorName(tok);
        ((bucket === "surfaces" ? surfaces : bucket === "inks" ? inks : borders)[key] ??= {})[tn] = val;
      }
    }
    ({ spacing: dtcgSpacing, radius: dtcgRadius, motionDurationsMs } = p);
  } else {
    const p = parseCssCustomProperties(rawContent);
    ({ surfaces, inks, borders, spacing: dtcgSpacing, radius: dtcgRadius, layers, motionDurationsMs, themeSwitchStrategy: detectedStrategy, defaultTheme: detectedDefaultTheme } = p);
  }

  const starterRoles = buildStarterRoles(surfaces, inks, borders);
  const motionTokens = Object.fromEntries(
    Object.entries(motionDurationsMs).map(([k, durationMs]) => [k, { durationMs, easing: [0.2, 0, 0, 1] as [number, number, number, number], properties: ["opacity", "transform"] as ["opacity", "transform"] }])
  );
  const contractInput: ContractInput = {
    $schema: "https://kiku-ui.dev/schemas/kiku.contract.schema.json",
    ...(detectedDefaultTheme === "dark" ? { defaultTheme: "dark" as const } : {}),
    themeSwitchStrategy: detectedStrategy,
    ...(layers.length > 0 ? { layers } : {}),
    ...(Object.keys(motionTokens).length > 0 ? { motion: { tokens: motionTokens } } : {}),
    surfaces, inks, borders,
    ...(starterRoles ? { roles: starterRoles } : {}),
  };

  const designLines = [
    "---",
    ...(Object.keys(dtcgSpacing).length ? ["spacing:", ...Object.entries(dtcgSpacing).map(([k, px]) => `  ${k}: ${px}px`)] : []),
    ...(Object.keys(dtcgRadius).length ? ["radius:", ...Object.entries(dtcgRadius).map(([k, px]) => `  ${k}: ${px}px`)] : []),
    "---", "",
  ];
  const compiled = await parseContractBoundary({ contractInput, designMdContent: designLines.join("\n") });
  const matrixAudit = auditContractMatrix(compiled);
  const contractJson = JSON.stringify(contractInput, null, 2) + "\n";
  const designMd = formatDesignMdFromCompiled(compiled);
  const themeCss = exportTailwindV4ThemeCss(compiled);

  const writtenFiles: string[] = [];
  if (options.write && options.outDir) {
    const outDir = resolve(options.outDir);
    mkdirSync(outDir, { recursive: true });
    for (const [name, content] of [["kiku.contract.json", contractJson], ["DESIGN.md", designMd], ["theme.css", themeCss]] as const) {
      const p = join(outDir, name);
      writeFileSync(p, content);
      writtenFiles.push(p);
    }
  }

  return {
    detectedFormat, themes: compiled.visual.themes.map(String),
    surfacesCount: Object.keys(compiled.visual.surfaces).length,
    inksCount: Object.keys(compiled.visual.inks).length,
    bordersCount: Object.keys(compiled.visual.borders).length,
    contractInput, compiled, matrixAudit, contractJson, designMd, themeCss, writtenFiles,
  };
}
