import { alphaComposite, contrastRatio, parseCssColor } from "../src/color.ts";
import {
  generateAccessiblePalette,
  rgbaToHex,
  solveOklchForContrast,
} from "../src/palette.ts";
import {
  parseTemplateFile,
  type TemplateElementNode,
} from "../src/template-parser.ts";
import { parseDtcgTokens } from "../src/dtcg.ts";
import { parseFigmaVariablesJson } from "../src/exporters.ts";
import type { ContractInput, RgbaColor } from "../src/types.ts";

export interface StudioDiagnostic {
  line: number;
  col: number;
  code: string;
  severity: "error" | "warning";
  token?: string;
  message: string;
  fixHint: string;
}

const rules = {
  CONFLICTING_UTILITY: [
    "Conflicting utilities",
    "Keep the last declaration.",
    "ユーティリティが競合しています",
    "最後の指定を残してください。",
  ],
  RAW_ZINDEX_FORBIDDEN: [
    "Numeric z-index",
    "Use a semantic layer.",
    "数値での重なり順指定",
    "用途に合う layer を使ってください。",
  ],
  COLOR_ROLE_MISUSE: [
    "Wrong color role",
    "Use surface for backgrounds and ink for text.",
    "色の役割が不一致です",
    "背景には surface、文字には ink を使ってください。",
  ],
  INERT_CSS: [
    "Missing layout container",
    "Add flex or grid.",
    "レイアウトコンテナがありません",
    "flex または grid を指定してください。",
  ],
  UNSAFE_ESCAPE_HATCH: [
    "Unsafe override",
    "Remove the override.",
    "強制上書きがあります",
    "強制指定を取り除いてください。",
  ],
  TREE_CONTRAST_FAIL: [
    "Insufficient text contrast",
    "Adjust text lightness.",
    "文字のコントラストが不足しています",
    "文字色の明度を調整してください。",
  ],
  MISSING_ACCESSIBLE_NAME: [
    "Missing accessible name",
    "Add a descriptive label.",
    "アクセシブルな名前がありません",
    "操作内容を示すラベルを追加してください。",
  ],
} as const;

function splitVariant(token: string) {
  let depth = 0,
    boundary = 0;
  for (let i = 0; i < token.length; i++) {
    if (token[i] === "\\") i++;
    else if (token[i] === "[") depth++;
    else if (token[i] === "]") depth--;
    else if (!depth && token[i] === ":") boundary = i + 1;
  }
  return { prefix: token.slice(0, boundary), base: token.slice(boundary) };
}

const layout = /^(?:inline-)?(?:flex|grid)$/;
const display =
  /^(?:inline|inline-block|block|hidden|contents|table|flow-root)$/;
const numericZ = /^(-?)z-(?:([0-9]+)|\[(-?\d+)\])$/;
const inert =
  /^(?:gap(?:-[xy])?-|items-|justify-(?!items-|self-)|content-(?!\[))/;
function group(base: string) {
  if (layout.test(base) || display.test(base)) return "display";
  if (/^(?:relative|absolute|fixed|static|sticky)$/.test(base))
    return "position";
  if (numericZ.test(base) || /^layer-/.test(base)) return "z-index";
  if (/^text-(?:left|right|center|justify|start|end)$/.test(base))
    return "text-align";
  if (
    /^bg-(?:\[(?:url\(|image:|(?:linear|radial|conic)-gradient\()|(?:gradient|linear|radial|conic)-|none$)/.test(
      base,
    )
  )
    return "background-image";
  if (/^bg-(?!cover$|contain$|center$|no-repeat$|clip-|origin-)/.test(base))
    return "background";
  return base.match(/^-?([pm][xytrblse]?)-/)?.[1];
}

const colors: Record<string, string> = {
  white: "#fff",
  black: "#000",
  "gray-100": "#f3f4f6",
  "gray-300": "#d1d5db",
  "gray-400": "#9ca3af",
  "slate-100": "#f1f5f9",
  "slate-300": "#cbd5e1",
  "slate-400": "#94a3b8",
};
function utilityColor(base: string, prefix: string) {
  if (!base.startsWith(prefix)) return;
  const name = base.slice(prefix.length);
  const hex = name.match(/^\[(#[\da-f]{3,8})\]$/i)?.[1] ?? colors[name];
  try {
    if (hex) return parseCssColor(hex);
  } catch {
    /* Incomplete hex while typing. */
  }
}

// Walk attribute boundaries so a string inside another prop cannot become an edit target.
function attributeSpans(code: string, start: number) {
  const spans = new Map<
    string,
    {
      start: number;
      end: number;
      valueStart: number;
      valueEnd: number;
      literal: boolean;
    }
  >();
  let i = start;
  while (i < code.length) {
    const begin = i;
    while (/\s/.test(code[i] ?? "")) i++;
    const name = /^[^\s=/>]+/.exec(code.slice(i))?.[0];
    if (!name) break;
    i += name.length;
    const eq = /^\s*=\s*/.exec(code.slice(i));
    if (eq) i += eq[0].length;
    const rawStart = i;
    if (eq) {
      let quote = "",
        braces = 0;
      while (i < code.length) {
        const c = code[i]!;
        if (quote) {
          if (c === "\\") {
            i += 2;
            continue;
          }
          if (c === quote) quote = "";
        } else if (/["'`]/.test(c)) quote = c;
        else if (c === "{") braces++;
        else if (c === "}") braces--;
        else if (!braces && /[\s/>]/.test(c)) break;
        i++;
        if (!quote && !braces && /[}"'`]/.test(c)) break;
      }
    }
    const raw = code.slice(rawStart, i);
    const match = /^(\{\s*)?(["'])([\s\S]*?)\2(?:\s*\})?$/.exec(raw);
    const valueStart = rawStart + (match?.[1]?.length ?? 0) + (match ? 1 : 0);
    spans.set(name, {
      start: begin,
      end: i,
      valueStart,
      valueEnd: valueStart + (match?.[3]?.length ?? raw.length),
      literal: !!match && !/[{}]/.test(match[3]!),
    });
  }
  return spans;
}

type Ink = ReturnType<typeof parseCssColor>;
interface Context {
  bg?: RgbaColor;
  ink?: Ink;
  size?: string;
  bold?: boolean;
}
function inspect(code: string, lang: "en" | "ja", fix: boolean) {
  const roots = parseTemplateFile(code, "snippet.html").roots;
  const starts = [0];
  for (let i = 0; i < code.length; i++)
    if (code[i] === "\n") starts.push(i + 1);
  const diagnostics: StudioDiagnostic[] = [];
  const edits: { start: number; end: number; value: string }[] = [];
  const summary: string[] = [];
  let elementCount = 0,
    tokenCount = 0;
  function visit(node: TemplateElementNode, parent: Context) {
    elementCount++;
    const offset = starts[node.line - 1]! + node.col - 1;
    const attrs = attributeSpans(code, offset + node.tag.length + 1);
    const attr = attrs.get("className") ?? attrs.get("class");
    const editable = fix && attr?.literal;
    const raw = attr && code.slice(attr.valueStart, attr.valueEnd);
    const tokens = attr?.literal
      ? (raw!.match(/\S+/g) ?? [])
      : [...node.classes];
    tokenCount += tokens.length;
    const report = (rule: keyof typeof rules, token?: string, detail = "") => {
      const msg = rules[rule],
        k = lang === "ja" ? 2 : 0;
      diagnostics.push({
        line: node.line,
        col: node.col,
        code: rule,
        severity: rule === "INERT_CSS" ? "warning" : "error",
        token,
        message: msg[k] + detail,
        fixHint: msg[k + 1]!,
      });
    };
    const ignore = attrs.get("data-kiku-ignore");
    if (ignore) {
      report("UNSAFE_ESCAPE_HATCH", "data-kiku-ignore");
      if (fix) {
        edits.push({ ...ignore, value: "" });
        summary.push("Removed data-kiku-ignore");
      }
    }
    const classes = tokens.map((token) => {
      let { prefix, base } = splitVariant(token);
      const z = numericZ.exec(base);
      if (z) {
        report("RAW_ZINDEX_FORBIDDEN", token);
        const n = Number(z[2] ?? z[3]) * (z[1] ? -1 : 1);
        if (editable)
          base =
            "layer-" +
            (n <= 10
              ? "sticky"
              : n <= 40
                ? "popover"
                : n <= 99
                  ? "modal"
                  : "toast");
      }
      if (/^(?:bg-(?:ink|border)|(?:text|border)-surface)-/.test(base)) {
        report("COLOR_ROLE_MISUSE", token);
        if (editable)
          base = base.startsWith("text")
            ? "text-ink-primary"
            : base.startsWith("border")
              ? "border-border-subtle"
              : "bg-surface-card";
      }
      if (/^(?:unsafe-|!(?:z|text)-)/.test(base))
        report("UNSAFE_ESCAPE_HATCH", token);
      if (prefix + base !== token) summary.push(token + " → " + prefix + base);
      return { prefix, base, removed: false };
    });
    const winners = new Map<string, number>();
    classes.forEach((cls, i) => {
      const prop = group(cls.base);
      if (!prop) return;
      const key = cls.prefix + prop,
        prev = winners.get(key);
      if (prev !== undefined) {
        report("CONFLICTING_UTILITY", tokens[i]);
        if (editable) {
          classes[prev]!.removed = true;
          summary.push("Removed " + tokens[prev]);
        }
      }
      winners.set(key, i);
    });
    const active = classes.filter((c) => !c.removed);
    const displays = new Map(
      active
        .filter((c) => group(c.base) === "display")
        .map((c) => [c.prefix, c]),
    );
    for (const c of active.filter((c) => inert.test(c.base))) {
      const d = displays.get(c.prefix) ?? displays.get("");
      if (d && layout.test(d.base)) continue;
      report("INERT_CSS", c.prefix + c.base);
      if (editable) {
        const own = displays.get(c.prefix);
        if (own) own.base = "flex";
        else {
          const container = { prefix: c.prefix, base: "flex", removed: false };
          active.unshift(container);
          displays.set(c.prefix, container);
        }
        summary.push("Added " + c.prefix + "flex layout");
      }
    }
    const ctx = { ...parent };
    let inkClass: (typeof active)[number] | undefined;
    for (const c of active.filter((c) => !c.prefix)) {
      if (group(c.base) === "background") {
        const bg = utilityColor(c.base, "bg-")?.rgba;
        ctx.bg =
          bg && alphaComposite(bg, parent.bg ?? parseCssColor("white").rgba);
      }
      const ink = utilityColor(c.base, "text-");
      if (ink || /^text-ink-/.test(c.base)) {
        ctx.ink = ink;
        inkClass = c;
      }
      if (/^text-(?:xs|sm|base|lg|xl|\dxl)$/.test(c.base)) ctx.size = c.base;
      if (/^font-(?:bold|normal)$/.test(c.base))
        ctx.bold = c.base === "font-bold";
    }
    const min =
      /^text-[2-9]xl$/.test(ctx.size ?? "") ||
      (ctx.size === "text-xl" && ctx.bold)
        ? 3
        : 4.5;
    if (
      ctx.bg &&
      ctx.ink &&
      (inkClass ||
        ctx.bg !== parent.bg ||
        ctx.size !== parent.size ||
        ctx.bold !== parent.bold)
    ) {
      const ratio = contrastRatio(ctx.ink.rgba, ctx.bg);
      if (ratio < min) {
        report(
          "TREE_CONTRAST_FAIL",
          inkClass?.base,
          ` (${ratio}:1 < ${min}:1)`,
        );
        if (
          editable &&
          (inkClass?.base.startsWith("text-[#") ||
            (!inkClass && ctx.ink.raw.startsWith("#")))
        ) {
          const [l, c, h] = ctx.ink.oklch;
          const dir =
            contrastRatio(parseCssColor("black").rgba, ctx.bg) >=
            contrastRatio(parseCssColor("white").rgba, ctx.bg)
              ? "darker"
              : "lighter";
          let hex = rgbaToHex(
            solveOklchForContrast(h, c, ctx.bg, min + 0.03, dir, l).rgba,
          );
          if (contrastRatio(parseCssColor(hex).rgba, ctx.bg) < min)
            hex = dir === "darker" ? "#000000" : "#ffffff";
          const base = `text-[${hex}]`;
          if (inkClass) inkClass.base = base;
          else active.push({ prefix: "", base, removed: false });
          ctx.ink = parseCssColor(hex);
          summary.push("Adjusted text contrast");
        }
      }
    }
    if (editable && attr) {
      const updated = active.map((c) => c.prefix + c.base);
      if (updated.join(" ") !== tokens.join(" "))
        edits.push({
          start: attr.valueStart,
          end: attr.valueEnd,
          value: updated.join(" "),
        });
    }
    const named = (...keys: string[]) =>
      keys.some(
        (k) =>
          typeof node.attrs.get(k) === "string" &&
          String(node.attrs.get(k)).trim(),
      );
    if (
      node.tag === "button" &&
      !named("aria-label", "aria-labelledby", "title")
    ) {
      const end = Math.max(
        offset + node.tag.length + 1,
        ...Array.from(attrs.values(), (a) => a.end),
      );
      const openEnd = code.indexOf(">", end);
      const close = code.indexOf("</button", openEnd);
      const text = /\/\s*>$/.test(code.slice(offset, openEnd + 1))
        ? ""
        : code
            .slice(openEnd + 1, close < 0 ? undefined : close)
            .replace(/<!--[\s\S]*?-->|<[^>]*>/g, "")
            .trim();
      if (!text) report("MISSING_ACCESSIBLE_NAME");
    }
    if (
      node.tag === "input" &&
      node.attrs.get("type") !== "hidden" &&
      !named("aria-label", "id", "placeholder")
    )
      report("MISSING_ACCESSIBLE_NAME");
    for (const child of node.children) visit(child, ctx);
  }
  for (const root of roots) visit(root, {});
  let updated = code;
  for (const e of edits.sort((a, b) => b.start - a.start))
    updated = updated.slice(0, e.start) + e.value + updated.slice(e.end);
  const errors = diagnostics.filter((d) => d.severity === "error").length;
  return {
    diagnostics,
    errors,
    warnings: diagnostics.length - errors,
    tokenCount,
    elementCount,
    updated,
    summary,
  };
}

export function analyzeSnippet(code: string, lang: "en" | "ja" = "en") {
  const { diagnostics, errors, warnings, tokenCount, elementCount } = inspect(
    code,
    lang,
    false,
  );
  return { diagnostics, errors, warnings, tokenCount, elementCount };
}
export function autofixSnippet(code: string) {
  const { updated, summary } = inspect(code, "en", true);
  if (
    updated === code ||
    analyzeSnippet(updated).errors > analyzeSnippet(code).errors
  )
    return { code, fixesApplied: 0, summary: [] };
  return { code: updated, fixesApplied: summary.length, summary };
}
export function buildAiFixPrompt(
  diagnostics: readonly StudioDiagnostic[],
  code: string,
  lang: "en" | "ja" = "en",
) {
  return [
    lang === "ja"
      ? "動作を保ちながら以下の指摘を修正し、差分を返してください。"
      : "Fix these findings, preserve behavior and return a minimal diff.",
    ...diagnostics.map(
      (d) =>
        `L${d.line}:${d.col} ${d.code} ${d.token ?? ""} — ${d.message}. ${d.fixHint}`,
    ),
    "",
    code,
  ].join("\n");
}

type ShareState = {
  tab: string;
  code?: string;
  brand?: string;
  tokens?: string;
};
const maxBytes = 12 * 1024;
export function encodeShareState(state: ShareState): string {
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(state));
    return bytes.length <= maxBytes
      ? btoa(String.fromCharCode(...bytes))
          .replaceAll("+", "-")
          .replaceAll("/", "_")
          .replace(/=+$/, "")
      : "";
  } catch {
    return "";
  }
}
export function decodeShareState(hash: string): Partial<ShareState> | null {
  try {
    const raw = hash.replace(/^#/, "");
    if (raw.length > (maxBytes * 4) / 3 || !/^[A-Za-z0-9_-]+$/.test(raw))
      return null;
    const bytes = Uint8Array.from(
      atob(raw.replaceAll("-", "+").replaceAll("_", "/")),
      (c) => c.charCodeAt(0),
    );
    const state = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
    if (
      !state ||
      Array.isArray(state) ||
      typeof state.tab !== "string" ||
      Object.entries(state).some(
        ([k, v]) =>
          !["tab", "code", "brand", "tokens"].includes(k) ||
          typeof v !== "string",
      )
    )
      return null;
    return state;
  } catch {
    return null;
  }
}

type Bucket = Record<string, Record<string, string>>;
type Model = {
  surfaces: Bucket;
  inks: Bucket;
  borders: Bucket;
  spacing: Record<string, number>;
  radius: Record<string, number>;
  motionDurationsMs: Record<string, number>;
};
function model(): Model {
  return {
    surfaces: Object.create(null),
    inks: Object.create(null),
    borders: Object.create(null),
    spacing: Object.create(null),
    radius: Object.create(null),
    motionDurationsMs: Object.create(null),
  };
}
function addColor(m: Model, name: string, theme: string, value: string) {
  const match = /^(surface|bg|ink|text|border)-(.+)$/.exec(name);
  const key = match?.[2] ?? name;
  const bucket = /^(?:ink|text|foreground)(?:-|$)/.test(name)
    ? m.inks
    : /^(?:border|outline|divider)(?:-|$)/.test(name)
      ? m.borders
      : m.surfaces;
  bucket[key] ??= Object.create(null);
  bucket[key]![theme] = value;
}
function readCss(input: string) {
  const m = model(),
    css = input.replace(/\/\*[\s\S]*?\*\//g, "");
  const byMode = new Map<string, Map<string, string>>();
  let end = 0;
  for (const block of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    if (css.slice(end, block.index).trim()) throw Error("Invalid CSS block");
    end = block.index! + block[0].length;
    const dark = /(?:\.dark\b|data-theme\s*=\s*["']?dark\b)/.test(block[1]!);
    const mode = dark ? "dark" : "light";
    if (!byMode.has(mode)) byMode.set(mode, new Map());
    for (const decl of block[2]!.split(";")) {
      if (!decl.trim() || /^\s*--color-\*\s*:\s*initial\s*$/.test(decl))
        continue;
      const match = /^\s*--([\w-]+)\s*:\s*(.+?)\s*$/s.exec(decl);
      if (!match) {
        if (decl.trimStart().startsWith("--"))
          throw Error("Invalid custom property");
        continue;
      }
      const [, name, value] = match;
      byMode.get(mode)!.set(name!, value!);
    }
  }
  if (css.slice(end).trim()) throw Error("Invalid CSS block");
  for (const [mode, declarations] of byMode) {
    const values = new Map([...(byMode.get("light") ?? []), ...declarations]);
    for (const [name, raw] of values) {
      let value = raw;
      const seen = new Set<string>([name]);
      while (true) {
        const ref = /^var\(\s*--([\w-]+)\s*\)$/.exec(value)?.[1];
        if (!ref) break;
        if (seen.has(ref) || !values.has(ref))
          throw Error("Unresolved CSS variable: " + ref);
        seen.add(ref);
        value = values.get(ref)!;
      }
      const duration = /^duration-(.+)$/.exec(name);
      if (duration) {
        const n = /^(\d*\.?\d+)(ms|s)$/.exec(value);
        if (!n) throw Error("Invalid duration: " + value);
        m.motionDurationsMs[duration[1]!] =
          Number(n[1]) * (n[2] === "s" ? 1000 : 1);
        continue;
      }
      const dim = /^(spacing|space|radius)-(.+)$/.exec(name);
      if (dim) {
        const n = /^(-?\d*\.?\d+)(px|rem)?$/.exec(value!);
        if (!n) throw Error("Unsupported dimension: " + value);
        m[dim[1] === "radius" ? "radius" : "spacing"][dim[2]!] =
          Number(n[1]) * (n[2] === "rem" ? 16 : 1);
      } else addColor(m, name!.replace(/^color-/, ""), mode, value);
    }
  }
  return m;
}

function outputs(m: Model) {
  const css = new Map<string, string[]>(),
    swift: string[] = [],
    compose: string[] = [];
  const dtcg: Record<string, unknown> = {};
  const names = new Set<string>();
  const emitCss = (mode: string, prop: string, value: string) => {
    if (!css.has(mode)) css.set(mode, []);
    css.get(mode)!.push(`  --${prop}: ${value};`);
  };
  const color: Record<string, unknown> = {};
  for (const [role, bucket] of [
    ["surface", m.surfaces],
    ["ink", m.inks],
    ["border", m.borders],
  ] as const) {
    const tokens: Record<string, unknown> = Object.create(null);
    color[role] = tokens;
    for (const [key, modes] of Object.entries(bucket)) {
      const entries = Object.entries(modes);
      if (!entries.length) throw Error("Empty color token: " + key);
      const { light, ...other } = modes;
      tokens[key] = {
        $type: "color",
        $value: light ?? entries[0]![1],
        ...(Object.keys(other).length
          ? { $extensions: { "com.kiku": { modes: other } } }
          : {}),
      };
      for (const [mode, value] of entries) {
        if (!/^[\w-]+$/.test(key) || !/^[\w-]+$/.test(mode))
          throw Error("Unsupported token or theme name");
        const { r, g, b, a } = parseCssColor(value).rgba;
        emitCss(mode, `color-${role}-${key}`, value);
        const id = ("kiku-" + role + "-" + key + "-" + mode)
          .replace(/[-_]+(\w)/g, (_, c: string) => c.toUpperCase())
          .replace(/[-_]+$/, "");
        if (names.has(id)) throw Error("Native token name collision: " + id);
        names.add(id);
        const channel = (v: number) => Number((v / 255).toFixed(6));
        swift.push(
          `    static let ${id} = Color(.sRGB, red: ${channel(r)}, green: ${channel(g)}, blue: ${channel(b)}, opacity: ${a})`,
        );
        const argb =
          Math.round(a * 255)
            .toString(16)
            .padStart(2, "0") + rgbaToHex({ r, g, b, a }).slice(1);
        compose.push(
          `val Color.Companion.${id}: Color get() = Color(0x${argb.toUpperCase()})`,
        );
      }
    }
  }
  dtcg.color = color;
  function primitive(
    values: Record<string, number>,
    prefix: string,
    type: string,
    unit: string,
  ) {
    return Object.fromEntries(
      Object.entries(values).map(([key, n]) => {
        if (!/^[\w-]+$/.test(key) || !Number.isFinite(n))
          throw Error("Invalid token: " + key);
        emitCss("light", prefix + "-" + key, n + unit);
        return [key, { $type: type, $value: n + unit }];
      }),
    );
  }
  dtcg.dimension = {
    space: primitive(m.spacing, "spacing", "dimension", "px"),
    radius: primitive(m.radius, "radius", "dimension", "px"),
  };
  dtcg.duration = {
    motion: primitive(m.motionDurationsMs, "duration", "duration", "ms"),
  };
  if (!css.size) throw Error("No supported design tokens found");
  const contract: ContractInput = {
    themeSwitchStrategy: "data-theme",
    surfaces: m.surfaces,
    inks: m.inks,
    borders: m.borders,
    motion: {
      reducedMotion: "instant",
      tokens: Object.fromEntries(
        Object.entries(m.motionDurationsMs).map(([k, durationMs]) => [
          k,
          { durationMs, easing: [0, 0, 1, 1], properties: [] },
        ]),
      ),
    },
  };
  return {
    contractTs:
      'import { defineContract } from "@sakimyto/kiku";\n\nexport default defineContract(' +
      JSON.stringify(contract, null, 2) +
      ");\n",
    tailwindV4Css: [
      '@import "tailwindcss";',
      ...Array.from(css)
        .sort(([a], [b]) =>
          a === "light" ? -1 : b === "light" ? 1 : a.localeCompare(b),
        )
        .map(
          ([mode, vars]) =>
            (mode === "light" ? "@theme" : `[data-theme="${mode}"]`) +
            " {\n" +
            vars.join("\n") +
            "\n}",
        ),
    ].join("\n\n"),
    dtcgJson: JSON.stringify(dtcg, null, 2),
    swiftUi:
      "import SwiftUI\n\nextension Color {\n" + swift.join("\n") + "\n}\n",
    compose:
      "import androidx.compose.ui.graphics.Color\n\n" +
      compose.join("\n") +
      "\n",
  };
}

function failure(e: unknown) {
  return {
    ok: false as const,
    error: e instanceof Error ? e.message : "Invalid input",
  };
}

export function generateStudioPalette(
  brand: string,
  options?: { name?: string; minNormalContrast?: number },
) {
  try {
    if (
      options?.minNormalContrast !== undefined &&
      (!Number.isFinite(options.minNormalContrast) ||
        options.minNormalContrast < 1 ||
        options.minNormalContrast > 21)
    )
      throw Error("Contrast must be between 1 and 21.");
    const brandHex = rgbaToHex(parseCssColor(brand).rgba);
    const palette = generateAccessiblePalette({
      brand,
      name: options?.name ?? "brand",
      minNormalContrast: options?.minNormalContrast ?? 4.5,
    });
    const {
      themes,
      surfaces,
      inks,
      borders,
      contrastChecks: checks,
      themeCss,
    } = palette;
    const contractTs =
      'import { defineContract } from "@sakimyto/kiku";\n\nexport default defineContract(' +
      JSON.stringify(palette.contractInput, null, 2) +
      ");\n";
    const { dtcgJson, swiftUi, compose } = outputs({
      ...model(),
      surfaces,
      inks,
      borders,
    });
    return {
      ok: true as const,
      brandHex,
      themes,
      surfaces,
      inks,
      borders,
      checks,
      allPassed: checks.every((c) => c.passed),
      minRatio: Math.min(...checks.map((c) => c.ratio)),
      outputs: { themeCss, contractTs, dtcgJson, swiftUi, compose },
    };
  } catch (e) {
    return failure(e);
  }
}
export function convertDesignTokens(
  input: string,
  formatHint: "auto" | "css" | "dtcg" | "figma" = "auto",
) {
  try {
    let m = model();
    let detectedFormat: "css" | "dtcg" | "figma" = "css";
    const looksJson =
      /^\s*\{/.test(input) ||
      (/^\s*\[/.test(input) && !/^\s*\[data-theme/.test(input));
    if (formatHint === "css" || (formatHint === "auto" && !looksJson)) {
      m = readCss(input);
    } else {
      // The shared importers use ordinary objects for their dictionaries.
      const data = JSON.parse(input, (key, value: unknown) => {
        const unsafe = (s: string) =>
          s
            .split(/[./-]/)
            .some(
              (p) => Object.hasOwn(Object.prototype, p) || p === "prototype",
            );
        if (unsafe(key) || (typeof value === "string" && unsafe(value)))
          throw Error("Reserved token name");
        if (key === "$value" && value && typeof value === "object") {
          if (
            "colorSpace" in value &&
            value.colorSpace === "srgb" &&
            "components" in value &&
            Array.isArray(value.components)
          ) {
            if (
              value.components.length !== 3 ||
              !value.components.every(
                (n) =>
                  typeof n === "number" &&
                  Number.isFinite(n) &&
                  n >= 0 &&
                  n <= 1,
              )
            )
              throw Error("Invalid sRGB token");
            const alpha = "alpha" in value ? value.alpha : 1;
            if (
              typeof alpha !== "number" ||
              !Number.isFinite(alpha) ||
              alpha < 0 ||
              alpha > 1
            )
              throw Error("Invalid color alpha");
            const [r, g, b] = value.components.map((n) => Math.round(n * 255));
            return `rgba(${r}, ${g}, ${b}, ${alpha})`;
          }
          if (
            "unit" in value &&
            "value" in value &&
            typeof value.value === "number" &&
            ["px", "rem", "ms", "s"].includes(String(value.unit))
          )
            return String(value.value) + value.unit;
        }
        return value;
      });
      if (
        formatHint === "figma" ||
        (formatHint === "auto" &&
          data &&
          ("variables" in data || "collections" in data))
      ) {
        detectedFormat = "figma";
        const parsed = parseFigmaVariablesJson(data);
        m = { ...parsed };
        for (const bucket of [m.surfaces, m.inks, m.borders])
          for (const modes of Object.values(bucket)) {
            for (const [key, val] of Object.entries(modes)) {
              const normalized =
                key === "default" ? "light" : key.toLowerCase();
              if (key !== normalized) {
                modes[normalized] = val;
                delete modes[key];
              }
            }
          }
      } else {
        detectedFormat = "dtcg";
        const parsed = parseDtcgTokens(JSON.stringify(data));
        if (parsed.cyclesDetected.length)
          throw Error("Circular token reference");
        Object.assign(m, {
          spacing: parsed.spacing,
          radius: parsed.radius,
          motionDurationsMs: parsed.motionDurationsMs,
        });
        for (const [theme, values] of Object.entries(parsed.colorsByTheme))
          for (const [key, value] of Object.entries(values))
            addColor(m, key, theme, value);
      }
    }
    const files = outputs(m);
    const pairs = [];
    const themes = new Set(
      Object.values(m.surfaces)
        .concat(Object.values(m.inks))
        .flatMap(Object.keys),
    );
    for (const theme of themes)
      for (const [surface, bgs] of Object.entries(m.surfaces))
        for (const [ink, fgs] of Object.entries(m.inks)) {
          const fg = fgs[theme] ?? fgs.light,
            bg = bgs[theme] ?? bgs.light;
          if (fg && bg)
            pairs.push({
              theme,
              surface,
              ink,
              ratio: contrastRatio(
                parseCssColor(fg).rgba,
                alphaComposite(
                  parseCssColor(bg).rgba,
                  parseCssColor("white").rgba,
                ),
              ),
            });
        }
    const failingPairs = pairs.filter((p) => p.ratio < 4.5);
    return {
      ok: true as const,
      detectedFormat,
      tokenCount: [m.surfaces, m.inks, m.borders, m.spacing, m.radius, m.motionDurationsMs].reduce((n, bucket) => n + Object.keys(bucket).length, 0),
      outputs: files,
      contrast: {
        pairsChecked: pairs.length,
        passed: pairs.length - failingPairs.length,
        failingPairs,
      },
    };
  } catch (e) {
    return failure(e);
  }
}

export const STUDIO_SAMPLES = {
  brokenModal:
    '<section class="fixed absolute z-50 bg-ink-primary gap-4"><button>Close</button></section>',
  contrastZIndex:
    '<div class="bg-[#ffffff]"><p class="text-[#aaaaaa] z-[9999]">Account settings</p></div>',
  conflictingFlex:
    "<nav className={'flex block hover:flex hover:grid'}>Projects</nav>",
  palette: [
    { name: "Forest", hex: "#185044" },
    { name: "Cobalt", hex: "#1d4ed8" },
    { name: "Vermilion", hex: "#b91c1c" },
    { name: "Slate", hex: "#334155" },
    { name: "Plum", hex: "#6d28d9" },
  ],
  cssVars:
    ":root { --surface-card: #fff; --ink-primary: #185044; }\n.dark { --surface-card: #172220; --ink-primary: #deeae4; }",
  dtcgJson: JSON.stringify(
    {
      color: {
        surface: { card: { $type: "color", $value: "#fff" } },
        ink: { primary: { $type: "color", $value: "#334155" } },
      },
    },
    null,
    2,
  ),
  figmaJson: JSON.stringify(
    {
      variables: [
        {
          name: "surface/card",
          resolvedType: "COLOR",
          valuesByMode: { light: "#fff", dark: "#222" },
        },
        {
          name: "ink/primary",
          resolvedType: "COLOR",
          valuesByMode: { light: "#185044", dark: "#eee" },
        },
      ],
    },
    null,
    2,
  ),
} as const;
