import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { parseContractBoundary } from "./contract.ts";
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
    trimmed.startsWith("[") ||
    lowerPath.endsWith(".json");
  if (isJsonLike) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (
        parsed["schema"] === "kiku.figma-variables.v1" ||
        "collections" in parsed ||
        "variables" in parsed ||
        trimmed.includes('"valuesByMode"')
      ) {
        return "figma-variables";
      }
      return "dtcg";
    } catch {
      // fall through to CSS heuristics
    }
  }
  if (/@theme\b/i.test(trimmed)) return "tailwind-v4";
  return "css-vars";
}

function classifyImportedColorName(
  tokenName: string
): { bucket: "surfaces" | "inks" | "borders"; key: string } {
  const clean = tokenName.replace(/^color-/, "");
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
  if (/(canvas|card|surface|overlay|accent|danger|neutral)/.test(clean)) {
    return { bucket: "surfaces", key: clean };
  }
  if (/(border|ring|outline|divider)/.test(clean)) {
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
  surfaces: Record<string, Record<string, string>>;
  inks: Record<string, Record<string, string>>;
  borders: Record<string, Record<string, string>>;
  spacing: Record<string, number>;
  radius: Record<string, number>;
  layers: string[];
  motionDurationsMs: Record<string, number>;
} {
  const clean = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
  const surfaces: Record<string, Record<string, string>> = {};
  const inks: Record<string, Record<string, string>> = {};
  const borders: Record<string, Record<string, string>> = {};
  const spacing: Record<string, number> = {};
  const radius: Record<string, number> = {};
  const layerPairs: { name: string; order: number }[] = [];
  const motionDurationsMs: Record<string, number> = {};
  const themesSet = new Set<string>(["light"]);

  const scanDeclBlock = (block: string, theme: string, collectPrimitives: boolean) => {
    themesSet.add(theme);
    const varRegex = /--([a-zA-Z0-9_-]+)\s*:\s*([^;]+);/g;
    let m: RegExpExecArray | null;
    while ((m = varRegex.exec(block)) !== null) {
      const name = m[1]!;
      const value = m[2]!.trim();
      if (!value || value === "initial") continue;

      if (name.startsWith("kiku-surface-")) {
        const k = name.slice("kiku-surface-".length);
        surfaces[k] ??= {};
        surfaces[k]![theme] = value;
      } else if (name.startsWith("kiku-ink-")) {
        const k = name.slice("kiku-ink-".length);
        inks[k] ??= {};
        inks[k]![theme] = value;
      } else if (name.startsWith("kiku-border-")) {
        const k = name.slice("kiku-border-".length);
        borders[k] ??= {};
        borders[k]![theme] = value;
      } else if (name.startsWith("color-")) {
        const { bucket, key } = classifyImportedColorName(name);
        const dest = bucket === "surfaces" ? surfaces : bucket === "inks" ? inks : borders;
        dest[key] ??= {};
        dest[key]![theme] = value;
      } else if (
        (name.startsWith("surface-") || name.startsWith("ink-") || name.startsWith("border-")) &&
        (/^(#|rgb|hsl|oklch|lab|lch|color)/i.test(value))
      ) {
        const { bucket, key } = classifyImportedColorName(name);
        const dest = bucket === "surfaces" ? surfaces : bucket === "inks" ? inks : borders;
        dest[key] ??= {};
        dest[key]![theme] = value;
      } else if (collectPrimitives && (name.startsWith("kiku-space-") || name.startsWith("spacing-"))) {
        const k = name.startsWith("kiku-space-")
          ? name.slice("kiku-space-".length)
          : name.slice("spacing-".length);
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

  for (const m of clean.matchAll(/@theme(?:\s+inline)?\s*\{([\s\S]*?)\}/g)) {
    scanDeclBlock(m[1]!, "light", true);
  }
  for (const m of clean.matchAll(/:root\s*\{([\s\S]*?)\}/g)) {
    scanDeclBlock(m[1]!, "light", true);
  }
  for (const m of clean.matchAll(
    /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{\s*:root\s*\{([\s\S]*?)\}\s*\}/g
  )) {
    scanDeclBlock(m[1]!, "dark", false);
  }
  for (const m of clean.matchAll(/(?:\.dark|\[data-theme=["']dark["']\])\s*\{([\s\S]*?)\}/g)) {
    scanDeclBlock(m[1]!, "dark", false);
  }
  for (const m of clean.matchAll(/\[data-theme=["']([^"']+)["']\]\s*\{([\s\S]*?)\}/g)) {
    const tName = m[1]!;
    if (tName === "light" || tName === "dark") continue;
    scanDeclBlock(m[2]!, tName, false);
  }
  for (const m of clean.matchAll(/\.theme-([a-zA-Z0-9_-]+)\s*\{([\s\S]*?)\}/g)) {
    const tName = m[1]!;
    if (tName === "light" || tName === "dark") continue;
    scanDeclBlock(m[2]!, tName, false);
  }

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
  const onAccentInkKey = "on-accent" in inks ? "on-accent" : primaryInkKey;
  const borderKey = "default" in borders ? "default" : bKeys[0];

  if (!canvasKey || !primaryInkKey) return undefined;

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
        variant: accentKey && onAccentInkKey ? "primary" : "ghost",
      },
      variants: {
        variant: {
          primary: [
            `bg-surface-${accentKey ?? canvasKey}`,
            `text-ink-${onAccentInkKey ?? primaryInkKey}`,
          ],
          ghost: [
            `bg-surface-${canvasKey}`,
            `text-ink-${primaryInkKey}`,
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
    rawContent = readFileSync(resolvedInput, "utf8");
  }

  const requested = options.format ?? "auto";
  const detectedFormat =
    requested === "auto" ? detectFormat(rawContent, options.inputPath) : requested;

  let surfaces: Record<string, Record<string, string>> = {};
  let inks: Record<string, Record<string, string>> = {};
  let borders: Record<string, Record<string, string>> = {};
  let layers: readonly string[] = [];
  let motionDurationsMs: Record<string, number> = {};
  let dtcgSpacing: Record<string, number> = {};
  let dtcgRadius: Record<string, number> = {};
  let detectedStrategy: ThemeSwitchStrategy = "data-theme";

  if (detectedFormat === "figma-variables") {
    const parsed = parseFigmaVariablesJson(rawContent);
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
  } else {
    const parsed = parseCssCustomProperties(rawContent);
    surfaces = parsed.surfaces;
    inks = parsed.inks;
    borders = parsed.borders;
    dtcgSpacing = parsed.spacing;
    dtcgRadius = parsed.radius;
    layers = parsed.layers;
    motionDurationsMs = parsed.motionDurationsMs;
  }

  const starterRoles = buildStarterRoles(surfaces, inks, borders);
  const motionTokens: Record<
    string,
    { durationMs: number; easing: [number, number, number, number]; properties: ["opacity", "transform"] }
  > = {};
  for (const [k, durationMs] of Object.entries(motionDurationsMs)) {
    motionTokens[k] = {
      durationMs,
      easing: [0.2, 0, 0, 1],
      properties: ["opacity", "transform"],
    };
  }

  const contractInput: ContractInput = {
    $schema: "https://kiku-ui.dev/schemas/kiku.contract.schema.json",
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
