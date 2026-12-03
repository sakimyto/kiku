import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import * as nodeModule from "node:module";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { parseCssColor } from "./color.ts";
import { parseDtcgTokens } from "./dtcg.ts";
import { parseFigmaVariablesJson } from "./exporters.ts";
import { KIKU_PRESETS, type KikuPresetName } from "./presets.ts";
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

export function parseDesignMd(markdown: string): DesignMdTokens {
  const colors: Record<string, string> = {};
  const spacing: Record<string, number> = {};
  const radius: Record<string, number> = {};
  const typography: Record<string, { fontSizePx: number; lineHeight: number }> = {};

  const fmMatch = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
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

export function readCssWithLocalImports(absPath: string, visited = new Set<string>()): string {
  const resolved = resolve(absPath);
  if (visited.has(resolved) || !existsSync(resolved)) return "";
  visited.add(resolved);
  const raw = readFileSync(resolved, "utf8");
  const dir = dirname(resolved);
  return raw.replace(
    /@import\s+(?:url\(\s*)?["'](\.[^"']+)["']\s*\)?[^;]*;/g,
    (full, relTarget: string) => {
      const targetPath = resolve(dir, relTarget);
      if (!existsSync(targetPath)) return full;
      return `\n${readCssWithLocalImports(targetPath, visited)}\n`;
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

  const themeBlocks = clean.matchAll(
    /@theme(?:\s+(?:inline|static|reference|default))*\s*\{([\s\S]*?)\}/g
  );
  for (const m of themeBlocks) {
    extractVars(m[1]!, rootColors, true, "__root");
  }

  const rootBlocks = clean.matchAll(/:root\s*\{([\s\S]*?)\}/g);
  for (const m of rootBlocks) {
    extractVars(m[1]!, rootColors, true, "__root");
  }

  const lightBlocks = clean.matchAll(
    /(?:(?:html)?\.light|\[data-theme=["']light["']\])\s*\{([\s\S]*?)\}/g
  );
  for (const m of lightBlocks) {
    extractVars(m[1]!, explicitLightColors, false, "light");
  }

  const darkBlocks = clean.matchAll(
    /(?:(?:html)?\.dark|\[data-theme=["']dark["']\])\s*\{([\s\S]*?)\}/g
  );
  for (const m of darkBlocks) {
    extractVars(m[1]!, darkColors, false, "dark");
  }

  const attrThemeBlocks = clean.matchAll(/\[data-theme=["']([^"']+)["']\]\s*\{([\s\S]*?)\}/g);
  for (const m of attrThemeBlocks) {
    const tName = m[1]!;
    if (tName === "light" || tName === "dark") continue;
    extraThemeColors[tName] ??= {};
    extractVars(m[1] ? m[2]! : "", extraThemeColors[tName]!, false, tName);
  }

  const classThemeBlocks = clean.matchAll(/\.theme-([a-zA-Z0-9_-]+)\s*\{([\s\S]*?)\}/g);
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

function transpileContractModule(source: ts.SourceFile, standalone: boolean): string {
  let code = source.text;
  // Scaffolded contracts can load before the consumer installs kiku. Only the identity helper is inlined.
  for (const stmt of [...source.statements].reverse()) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const module = stmt.moduleSpecifier;
    if (!standalone && module.text !== "@sakimyto/kiku" && module.text !== "kiku") continue;
    const bindings = stmt.importClause?.namedBindings;
    if (stmt.importClause?.name || !bindings || !ts.isNamedImports(bindings) || bindings.elements.length !== 1) continue;
    const helper = bindings.elements[0]!;
    if ((helper.propertyName ?? helper.name).text !== "defineContract") continue;
    const replacement = JSON.stringify("data:text/javascript,export const defineContract = x => x");
    code = code.slice(0, module.getStart(source)) + replacement + code.slice(module.end);
  }
  return ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

let contractReloadSeq = 0;
const contractDepsByPath = new Map<string, Set<string>>();

function stripUrlQuery(url: string): string {
  const idx = url.indexOf("?");
  return idx === -1 ? url : url.slice(0, idx);
}

function recordContractDeps(absPath: string, realPath: string, fileUrls: Iterable<string>): void {
  const deps = new Set<string>([absPath, realPath]);
  for (const raw of fileUrls) {
    if (!raw.startsWith("file:")) continue;
    try {
      const p = fileURLToPath(stripUrlQuery(raw));
      deps.add(p);
      if (existsSync(p)) deps.add(realpathSync(p));
    } catch {
      // ignore invalid URL
    }
  }
  contractDepsByPath.set(absPath, deps);
  contractDepsByPath.set(realPath, deps);
}

export function getContractDependencies(contractPath: string): readonly string[] {
  const found = new Set<string>();
  const direct = contractDepsByPath.get(contractPath);
  if (direct) for (const p of direct) found.add(p);
  try {
    const real = realpathSync(contractPath);
    const byReal = contractDepsByPath.get(real);
    if (byReal) for (const p of byReal) found.add(p);
  } catch {
    // ignore missing path
  }
  return [...found];
}

async function parseContractTsText(tsText: string, absPath?: string): Promise<ContractInput> {
  const source = ts.createSourceFile(absPath ?? "contract.ts", tsText, ts.ScriptTarget.Latest);
  let output = transpileContractModule(source, true);
  const localUrls: string[] = [];
  if (absPath) {
    // A data URL has no directory. Resolve the emitted module specifiers against the original file.
    const require = nodeModule.createRequire(absPath);
    for (const ref of ts.preProcessFile(output, true, true).importedFiles.reverse()) {
      const spec = ref.fileName;
      const resolved = spec.startsWith(".") ? new URL(spec, pathToFileURL(absPath)).href :
        spec.includes(":") ? spec : require.resolve(spec);
      const url = isAbsolute(resolved) ? pathToFileURL(resolved).href : resolved;
      if (spec.startsWith(".") && url.startsWith("file:")) localUrls.push(url);
      output = output.slice(0, ref.pos) + JSON.stringify(url) + output.slice(ref.end + 2);
    }
    const realPath = existsSync(absPath) ? realpathSync(absPath) : absPath;
    recordContractDeps(absPath, realPath, localUrls);
  }
  const dataUrl = "data:text/javascript;base64," + Buffer.from(output, "utf8").toString("base64");
  const mod = await import(dataUrl);
  return (mod.default ?? mod.contract ?? {}) as ContractInput;
}

async function loadSingleContractInput(absPath: string): Promise<ContractInput> {
  const lower = absPath.toLowerCase();
  const realPath = existsSync(absPath) ? realpathSync(absPath) : absPath;
  if (lower.endsWith(".json")) {
    recordContractDeps(absPath, realPath, []);
    return JSON.parse(readFileSync(absPath, "utf8")) as ContractInput;
  }
  const bareUrl = pathToFileURL(realPath).href;
  const origUrl = pathToFileURL(absPath).href;
  if (lower.endsWith(".ts") && !process.versions.bun && typeof nodeModule.registerHooks === "function") {
    // Seed both original and canonical file URLs (symlinks like /tmp -> /private/tmp on macOS)
    // and version local specifiers so edits to the contract or its relative imports reload fresh.
    const tag = `?kiku_v=${++contractReloadSeq}`;
    const local = new Set([bareUrl, origUrl]);
    const hook = nodeModule.registerHooks({
      resolve(specifier, context, next) {
        const result = next(specifier, context);
        const parentBare = context.parentURL ? stripUrlQuery(context.parentURL) : undefined;
        if (parentBare && local.has(parentBare) && specifier.startsWith(".") && result.url.startsWith("file:")) {
          const rBare = stripUrlQuery(result.url);
          local.add(rBare);
          try {
            local.add(pathToFileURL(realpathSync(fileURLToPath(rBare))).href);
          } catch {
            // ignore unresolvable realpath
          }
          return { ...result, url: rBare + tag };
        }
        return result;
      },
      load(id, context, next) {
        const bareId = stripUrlQuery(id);
        if (!local.has(bareId) || !/\.[jt]s$/.test(bareId)) return next(id, context);
        const source = ts.createSourceFile(bareId, readFileSync(new URL(bareId), "utf8"), ts.ScriptTarget.Latest);
        if (!ts.isExternalModule(source)) return next(id, context);
        return { format: "module", shortCircuit: true, source: transpileContractModule(source, false) };
      },
    });
    try {
      const mod = await import(bareUrl + tag);
      return (mod.default ?? mod.contract ?? {}) as ContractInput;
    } finally {
      hook.deregister();
      recordContractDeps(absPath, realPath, local);
    }
  }
  if (lower.endsWith(".ts")) {
    try {
      return await parseContractTsText(readFileSync(realPath, "utf8"), realPath);
    } catch {
      const mod = await import(bareUrl);
      return (mod.default ?? mod.contract ?? {}) as ContractInput;
    }
  }
  try {
    const mod = await import(bareUrl);
    return (mod.default ?? mod.contract ?? {}) as ContractInput;
  } catch {
    return parseContractTsText(readFileSync(realPath, "utf8"), realPath);
  }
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
  presetAssets: PresetInheritedAssets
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
      if (visited.has(absPath)) {
        throw new Error(`Cyclic contract extends detected: ${absPath}`);
      }
      visited.add(absPath);
      try {
        const loaded = await loadSingleContractInput(absPath);
        const resolved = await resolveContractExtends(loaded, dirname(absPath), visited, presetAssets);
        acc = mergeContractInputs(acc, resolved);
      } finally {
        visited.delete(absPath);
      }
    } else if (entry && typeof entry === "object") {
      const resolved = await resolveContractExtends(
        entry as ContractInput,
        baseDir,
        visited,
        presetAssets
      );
      acc = mergeContractInputs(acc, resolved);
    }
  }

  const { extends: _ignoredExtends, $schema: _ignoredSchema, ...own } = input;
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

export async function parseContractBoundary(
  sources: BoundarySources
): Promise<CompiledContract> {
  const designMdText =
    sources.designMdContent ??
    (sources.designMdPath && existsSync(sources.designMdPath)
      ? readFileSync(sources.designMdPath, "utf8")
      : "");

  const themeCssText =
    sources.themeCssContent ??
    (sources.themeCssPath && existsSync(sources.themeCssPath)
      ? readCssWithLocalImports(sources.themeCssPath)
      : "");

  const presetAssets: PresetInheritedAssets = { designMds: [], themeCssList: [] };
  const visited = new Set<string>();
  let baseDir = process.cwd();
  let rawContractInput: ContractInput = sources.contractInput ?? {};

  if (!sources.contractInput && sources.contractPath && existsSync(sources.contractPath)) {
    const absContractPath = resolve(sources.contractPath);
    baseDir = dirname(absContractPath);
    visited.add(absContractPath);
    rawContractInput = await loadSingleContractInput(absContractPath);
  }

  const contractInput = await resolveContractExtends(
    rawContractInput,
    baseDir,
    visited,
    presetAssets
  );

  const design = parseDesignMd(designMdText);
  const presetDesigns = presetAssets.designMds.map(parseDesignMd);
  const tokensJsonText =
    sources.tokensJsonContent ??
    (sources.tokensJsonPath && existsSync(sources.tokensJsonPath)
      ? readFileSync(sources.tokensJsonPath, "utf8")
      : "");
  const dtcg = tokensJsonText ? parseDtcgTokens(tokensJsonText) : null;
  const figmaText =
    sources.figmaVariablesContent ??
    (sources.figmaVariablesPath && existsSync(sources.figmaVariablesPath)
      ? readFileSync(sources.figmaVariablesPath, "utf8")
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
      const fallback = entries["light"] ?? Object.values(entries)[0];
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
          lineHeight: tokens.textLineHeights[key] ?? 1.4,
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

  const dtcgMotion: Record<string, MotionSpec> = {};
  const motionDurationsSource: Record<string, number> = {
    ...(dtcg?.motionDurationsMs ?? {}),
    ...(figma?.motionDurationsMs ?? {}),
  };
  for (const [k, ms] of Object.entries(motionDurationsSource)) {
    const existing = DEFAULT_MOTION_TOKENS[k];
    dtcgMotion[k] = {
      durationMs: ms,
      easing: existing?.easing ?? [0.2, 0, 0, 1],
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
  };

  const hashPayload = JSON.stringify({
    themes,
    ...(defaultTheme === "dark" ? { defaultTheme } : {}),
    themeSwitchStrategy,
    surfaces,
    inks,
    borders,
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
  const lines: string[] = [];
  lines.push(`# kiku compact contract (${contract.contractHash})`);
  lines.push(`themes: ${contract.visual.themes.join(",")} (${contract.visual.themeSwitchStrategy})`);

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
