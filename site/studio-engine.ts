import { safeTokenKey } from "../src/token-keys.ts";
import { alphaComposite, contrastRatio, parseCssColor, relativeLuminance, rgbaToOklch } from "../src/color.ts";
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
    /^bg-(?:gradient|linear|radial|conic)-/.test(base) ||
    base === "bg-none" ||
    /^bg-\[(?:image:|(?:url|linear-gradient|radial-gradient|conic-gradient)\()/i.test(base)
  ) {
    return "background-image";
  }
  if (/^bg-(auto|cover|contain)$/.test(base)) return "background-size";
  if (/^bg-(bottom|center|left|left-bottom|left-top|right|right-bottom|right-top|top)$/.test(base)) {
    return "background-position";
  }
  if (/^bg-(repeat|no-repeat|repeat-x|repeat-y|repeat-round|repeat-space)$/.test(base)) {
    return "background-repeat";
  }
  if (/^bg-clip-(border|padding|content|text)$/.test(base)) return "background-clip";
  if (/^bg-origin-(border|padding|content)$/.test(base)) return "background-origin";
  if (/^bg-(fixed|local|scroll)$/.test(base)) return "background-attachment";
  if (/^bg-blend-/.test(base)) return "background-blend-mode";
  if (/^bg-/.test(base)) return "background";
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
    const match = raw.startsWith("{")
      ? /^(\{\s*)(["'])((?:\\[^\r\n]|(?!\2)[^\\\r\n])*)\2\s*\}$/.exec(raw)
      : /^()(["'])([\s\S]*)\2$/.exec(raw);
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
const classSnippet = /^\s*class(?:Name)?\s*=\s*(?:"[^"]*"|'[^']*'|\{\s*(?:"[^"]*"|'[^']*')\s*\})\s*$/;
const classPrefix = "<div ";
const classSuffix = "></div>";
export const wrapClassSnippet = (code: string) =>
  classSnippet.test(code) ? classPrefix + code + classSuffix : code;

function inspect(source: string, lang: "en" | "ja", fix: boolean) {
  const code = wrapClassSnippet(source);
  const roots = parseTemplateFile(code, "snippet.html").roots;
  const starts = [0];
  for (let i = 0; i < code.length; i++)
    if (code[i] === "\n") starts.push(i + 1);
  const diagnostics: StudioDiagnostic[] = [];
  const edits: { start: number; end: number; value: string }[] = [];
  const summary: string[] = [];
  let elementCount = 0,
    tokenCount = 0;
  const labels = new Set<string>();
  function collectLabels(node: TemplateElementNode) {
    const id = node.attrs.get("for") ?? node.attrs.get("htmlFor");
    if (node.tag === "label" && typeof id === "string" && id) labels.add(id);
    node.children.forEach(collectLabels);
  }
  roots.forEach(collectLabels);
  function visit(node: TemplateElementNode, parent: Context, wrapped = false) {
    elementCount++;
    const offset = starts[node.line - 1]! + node.col - 1;
    const attrs = attributeSpans(code, offset + node.tag.length + 1);
    const attr = attrs.get("className") ?? attrs.get("class");
    const editable = fix && attr?.literal;
    const raw = attr && code.slice(attr.valueStart, attr.valueEnd);
    const tokens = attr?.literal
      ? (raw!.match(/\S+/g) ?? [])
      : attrs.has("className") ? [] : [...node.classes];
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
      const own = displays.get(c.prefix);
      const isLayout = own
        ? layout.test(own.base) ||
          (!c.prefix &&
            own.base === "hidden" &&
            active.some((x) => x.prefix !== "" && layout.test(x.base)))
        : !c.prefix
          ? active.some((x) => layout.test(x.base))
          : layout.test(displays.get("")?.base ?? "");
      if (isLayout) continue;
      report("INERT_CSS", c.prefix + c.base);
      if (editable && !(own ? own.base === "hidden" : classes.some((x) => x.base === "hidden"))) {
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
      !wrapped && !labels.has(String(node.attrs.get("id") ?? "")) &&
      !named("aria-label", "aria-labelledby", "title", "placeholder")
    )
      report("MISSING_ACCESSIBLE_NAME");
    for (const child of node.children) visit(child, ctx, wrapped || node.tag === "label");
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
    updated: source === code ? updated : updated.slice(classPrefix.length, -classSuffix.length),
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
  spacingByTheme: Record<string, Record<string, number>>;
  radiusByTheme: Record<string, Record<string, number>>;
  motionDurationsMs: Record<string, number>;
};
function model(): Model {
  return {
    surfaces: Object.create(null),
    inks: Object.create(null),
    borders: Object.create(null),
    spacing: Object.create(null),
    radius: Object.create(null),
    spacingByTheme: Object.create(null),
    radiusByTheme: Object.create(null),
    motionDurationsMs: Object.create(null),
  };
}
function checkKey(key: string) {
  if (!safeTokenKey(key) || !/^[\w-]+$/.test(key)) throw Error("Unsupported token or theme name");
}
function addColor(m: Model, name: string, theme: string, value: string) {
  const match = /^(surface|bg|ink|text|border)-(.+)$/.exec(name);
  const key = match?.[2] ?? name;
  const bucket = /^(?:ink|text|foreground)(?:-|$)/.test(name)
    ? m.inks
    : /^(?:border|outline|divider)(?:-|$)/.test(name)
      ? m.borders
      : m.surfaces;
  checkKey(key);
  checkKey(theme);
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
    const modes = new Set<string>();
    for (const selector of block[1]!.split(",").map(s => s.trim())) {
      const attr = /\[data-(?:theme|mode)\s*=\s*(?:"([\w-]+)"|'([\w-]+)'|([\w-]+))\s*\]/.exec(selector);
      const named = attr?.[1] ?? attr?.[2] ?? attr?.[3] ??
        selector.match(/\.theme-([\w-]+)/)?.[1] ?? selector.match(/\.(dark|light)(?![\w-])/)?.[1];
      const mode = named ?? (/^(?::root|@theme|html|body)$/.test(selector) ? "light" : undefined);
      if (!mode) continue;
      checkKey(mode);
      modes.add(mode);
      if (!byMode.has(mode)) byMode.set(mode, new Map());
    }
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
      for (const mode of modes) byMode.get(mode)!.set(name!, value!);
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
        checkKey(duration[1]!);
        if (mode !== "light" && byMode.get("light")?.has(name)) continue;
        m.motionDurationsMs[duration[1]!] =
          Number(n[1]) * (n[2] === "s" ? 1000 : 1);
        continue;
      }
      const dim = /^(spacing|space|radius)-(.+)$/.exec(name);
      if (dim) {
        const n = /^(-?\d*\.?\d+)(px|rem)?$/.exec(value!);
        if (!n) throw Error("Unsupported dimension: " + value);
        const kind = dim[1] === "radius" ? "radius" : "spacing";
        const target = mode === "light" ? m[kind] :
          (m[kind === "radius" ? "radiusByTheme" : "spacingByTheme"][mode] ??= Object.create(null));
        checkKey(dim[2]!);
        target[dim[2]!] =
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
      checkKey(key);
      const baseMode = light === undefined ? entries[0]![0] : "light";
      const rgba = parseCssColor(modes[baseMode]!).rgba;
      tokens[key] = {
        $type: "color",
        $value: {
          colorSpace: "srgb",
          components: [rgba.r, rgba.g, rgba.b].map(v => Number((v / 255).toFixed(4))),
          ...(rgba.a < 1 ? { alpha: rgba.a } : {}),
          hex: rgbaToHex(rgba),
        },
        ...(Object.keys(other).length
          ? { $extensions: { "com.kiku": { modes: other, ...(baseMode !== "light" ? { baseMode } : {}) } } }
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
  const swiftDimensions: string[] = [];
  const composeDimensions: string[] = [];
  function dimensions(prefix: string, base: Record<string, number>, byTheme: Record<string, Record<string, number>>) {
    const byKey = new Map<string, Map<string, number>>();
    for (const [mode, values] of Object.entries({ light: base, ...byTheme })) {
      checkKey(mode);
      for (const [key, n] of Object.entries(values)) {
        checkKey(key);
        if (!byKey.has(key)) byKey.set(key, new Map());
        byKey.get(key)!.set(mode, n);
        emitCss(mode, prefix + "-" + key, n + "px");
        const id = [prefix, key, ...(mode === "light" ? [] : [mode])].join("-")
          .replace(/[-_]+(\w)/g, (_, c: string) => c.toUpperCase()).replace(/[-_]+$/, "");
        if (names.has(id)) throw Error("Native token name collision: " + id);
        names.add(id);
        swiftDimensions.push(`    public static let ${id}: CGFloat = ${n}`);
        composeDimensions.push(`val ${id} = ${n}.dp`);
      }
    }
    return Object.fromEntries(Array.from(byKey, ([key, values]) => {
      const [[baseMode, n], ...overrides] = [...values] as [[string, number], ...[string, number][]];
      const extension = { ...(baseMode !== "light" ? { baseMode } : {}),
        modes: Object.fromEntries(overrides.map(([mode, value]) => [mode, { value, unit: "px" }])) };
      return [key, { $type: "dimension", $value: { value: n, unit: "px" },
        ...(overrides.length || baseMode !== "light" ? { $extensions: { "com.kiku": extension } } : {}) }];
    }));
  }
  dtcg.dimension = {
    space: dimensions("spacing", m.spacing, m.spacingByTheme),
    radius: dimensions("radius", m.radius, m.radiusByTheme),
  };
  dtcg.duration = { motion: Object.fromEntries(Object.entries(m.motionDurationsMs).map(([key, value]) => {
    checkKey(key);
    emitCss("light", "duration-" + key, value + "ms");
    return [key, { $type: "duration", $value: { value, unit: "ms" } }];
  })) };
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
      "import SwiftUI\n\nextension Color {\n" + swift.join("\n") + "\n}\n" +
      (swiftDimensions.length ? "\npublic enum KikuDimensions {\n" + swiftDimensions.join("\n") + "\n}\n" : ""),
    compose:
      "import androidx.compose.ui.graphics.Color\n\n" +
      (composeDimensions.length ? "import androidx.compose.ui.unit.dp\n\n" : "") +
      [...compose, ...composeDimensions].join("\n") +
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
      (/^\s*\[/.test(input) && !/^\s*\[data-(?:theme|mode)/.test(input));
    if (formatHint === "css" || (formatHint === "auto" && !looksJson)) {
      m = readCss(input);
    } else {
      const data = JSON.parse(input);
      const figmaRoot = data?.meta && typeof data.meta === "object" &&
        (Object.hasOwn(data.meta, "variables") || Object.hasOwn(data.meta, "variableCollections"))
        ? data.meta : data;
      if (
        formatHint === "figma" ||
        (formatHint === "auto" &&
          figmaRoot && typeof figmaRoot === "object" &&
          ["variables", "collections", "variableCollections"].some(key => Object.hasOwn(figmaRoot, key)))
      ) {
        detectedFormat = "figma";
        const parsed = parseFigmaVariablesJson(figmaRoot);
        m = { ...m, ...parsed };
        for (const bucket of [m.surfaces, m.inks, m.borders])
          for (const modes of Object.values(bucket)) {
            for (const [key, val] of Object.entries(modes)) {
              const normalized =
                key === "default" ? "light" : key.toLowerCase();
              if (key !== normalized) {
                checkKey(normalized);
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
          spacingByTheme: parsed.spacingByTheme,
          radiusByTheme: parsed.radiusByTheme,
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
    const swatches: { name: string; theme: string; hex: string }[] = [];
    for (const [group, bucket] of [
      ["surface", m.surfaces],
      ["ink", m.inks],
      ["border", m.borders],
    ] as const) {
      for (const [key, themed] of Object.entries(bucket)) {
        for (const [theme, rawColor] of Object.entries(themed)) {
          try {
            swatches.push({
              name: `${group}-${key}`,
              theme,
              hex: rgbaToHex(parseCssColor(rawColor).rgba),
            });
          } catch {
            // Skip non-parseable color strings
          }
        }
      }
    }
    return {
      ok: true as const,
      detectedFormat,
      tokenCount: [m.surfaces, m.inks, m.borders, m.motionDurationsMs].reduce((n, bucket) => n + Object.keys(bucket).length, 0)
        + new Set([m.spacing, ...Object.values(m.spacingByTheme)].flatMap(Object.keys)).size
        + new Set([m.radius, ...Object.values(m.radiusByTheme)].flatMap(Object.keys)).size,
      outputs: files,
      swatches,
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

export type CvdMode = "none" | "protanopia" | "deuteranopia" | "tritanopia" | "achromatopsia";

const CVD_MATRICES: Readonly<Record<Exclude<CvdMode, "none">, readonly [number, number, number, number, number, number, number, number, number]>> = {
  // Viénot 1999 / Machado linear-RGB simulation matrices
  protanopia: [0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998],
  deuteranopia: [0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.011820, 0.042940, 0.968881],
  tritanopia: [1.255528, -0.076749, -0.178779, -0.078411, 0.930809, 0.147602, 0.004733, 0.691367, 0.303900],
  achromatopsia: [0.2126, 0.7152, 0.0722, 0.2126, 0.7152, 0.0722, 0.2126, 0.7152, 0.0722],
};

function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function linearToSrgbByte(l: number): number {
  const clamped = Math.max(0, Math.min(1, l));
  const s = clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * clamped ** (1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(255, s * 255)));
}

/** Simulate color-vision deficiency in linear sRGB space, returning a normalized #rrggbb hex string. */
export function simulateCvdHex(color: string, mode: CvdMode): string {
  const rgba = parseCssColor(color).rgba;
  if (mode === "none") return rgbaToHex(rgba);
  const r = srgbToLinear(rgba.r);
  const g = srgbToLinear(rgba.g);
  const b = srgbToLinear(rgba.b);
  const m = CVD_MATRICES[mode];
  const sr = linearToSrgbByte(m[0] * r + m[1] * g + m[2] * b);
  const sg = linearToSrgbByte(m[3] * r + m[4] * g + m[5] * b);
  const sb = linearToSrgbByte(m[6] * r + m[7] * g + m[8] * b);
  return rgbaToHex({ r: sr, g: sg, b: sb, a: 1 });
}

/** Compute APCA-W3 (0.0.98G-4g) perceptual Lightness Contrast magnitude (Lc 0..108). */
export function apcaLc(fgColor: string, bgColor: string): number {
  const fg = parseCssColor(fgColor).rgba;
  const bg = parseCssColor(bgColor).rgba;
  const yOf = (c: RgbaColor) =>
    0.2126729 * (c.r / 255) ** 2.4 + 0.7151522 * (c.g / 255) ** 2.4 + 0.072175 * (c.b / 255) ** 2.4;
  const softClamp = (y: number) => (y > 0.022 ? y : y + (0.022 - y) ** 1.414);
  const yTxt = softClamp(yOf(fg));
  const yBg = softClamp(yOf(bg));
  if (Math.abs(yBg - yTxt) < 0.0005) return 0;
  let sapc = 0;
  let out = 0;
  if (yBg > yTxt) {
    sapc = (yBg ** 0.56 - yTxt ** 0.57) * 1.14;
    out = sapc < 0.1 ? 0 : (sapc - 0.027) * 100;
  } else {
    sapc = (yBg ** 0.65 - yTxt ** 0.62) * 1.14;
    out = sapc > -0.1 ? 0 : (sapc + 0.027) * 100;
  }
  return Math.round(Math.abs(out) * 10) / 10;
}

export interface StudioHealthScore {
  readonly score: number;
  readonly grade: "A+" | "A" | "B" | "C" | "D" | "F";
  readonly tone: "success" | "warning" | "danger";
}

export function computeStudioHealthScore(
  staticErrors: number,
  staticWarnings: number,
  liveErrors: number,
): StudioHealthScore {
  const raw = Math.max(0, Math.min(100, 100 - staticErrors * 14 - liveErrors * 16 - staticWarnings * 5));
  const grade: StudioHealthScore["grade"] =
    raw === 100 ? "A+" : raw >= 90 ? "A" : raw >= 80 ? "B" : raw >= 65 ? "C" : raw >= 45 ? "D" : "F";
  const tone: StudioHealthScore["tone"] = raw >= 90 ? "success" : raw >= 65 ? "warning" : "danger";
  return { score: raw, grade, tone };
}

/** Generate a clean embeddable SVG shield badge for READMEs and PR descriptions. */
export function buildHealthBadgeSvg(health: StudioHealthScore): string {
  const fill = health.tone === "success" ? "#006a56" : health.tone === "warning" ? "#745b00" : "#ba1a1a";
  const rightText = `${health.score}/100 ${health.grade}`;
  const leftW = 62;
  const rightW = Math.max(76, rightText.length * 7 + 16);
  const totalW = leftW + rightW;
  const clipId = `kiku-r-${totalW}`;
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="20" role="img" aria-label="kiku UI: ${esc(rightText)}"><title>kiku UI: ${esc(rightText)}</title><clipPath id="${clipId}"><rect width="${totalW}" height="20" rx="3" fill="#fff"/></clipPath><g clip-path="url(#${clipId})"><rect width="${leftW}" height="20" fill="#1f2937"/><rect x="${leftW}" width="${rightW}" height="20" fill="${fill}"/></g><g fill="#fff" text-anchor="middle" font-family="system-ui,sans-serif" font-size="11" font-weight="600"><text x="${leftW / 2}" y="14">kiku UI</text><text x="${leftW + rightW / 2}" y="14">${esc(rightText)}</text></g></svg>`;
}

export interface LiveViolationSummary {
  readonly code: string;
  readonly selector: string;
  readonly measured: string;
  readonly threshold?: string;
  readonly fix?: string;
}

const STUDIO_ARIA_BOOL_ATTRS = new Set([
  "aria-expanded", "aria-hidden", "aria-disabled", "aria-selected", "aria-checked",
  "aria-pressed", "aria-busy", "aria-modal", "aria-readonly", "aria-required",
  "aria-multiline", "aria-multiselectable", "aria-atomic", "aria-current", "aria-invalid", "aria-haspopup",
]);

function normalizeStudioAria(attr: string, value: string): string | null {
  const lower = value.trim().toLowerCase();
  if (attr === "aria-live") {
    if (["normal", "on", "yes", "true"].includes(lower)) return "polite";
    if (["none", "no", "false"].includes(lower)) return "off";
    return null;
  }
  if (attr === "aria-orientation") {
    if (["row", "x"].includes(lower)) return "horizontal";
    if (["column", "col", "y"].includes(lower)) return "vertical";
    return null;
  }
  if (!STUDIO_ARIA_BOOL_ATTRS.has(attr)) return null;
  if (["yes", "1", "on", "active", "open", "expanded", "checked", "selected"].includes(lower)) return "true";
  if (["no", "0", "off", "inactive", "closed", "collapsed", "unchecked", "unselected"].includes(lower)) return "false";
  return null;
}

/** Quote- and JSX-brace-aware O(n) opening-tag rewriter for HTML/JSX snippets. */
function rewriteOpeningTags(
  source: string,
  allowedTags: ReadonlySet<string> | null,
  transform: (tag: string, attrs: string, selfClose: string, tagStart: number, afterCloseIndex: number) => string | null,
): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const lt = source.indexOf("<", i);
    if (lt < 0) {
      out += source.slice(i);
      break;
    }
    out += source.slice(i, lt);
    if (lt > 0 && /[\w$]/.test(source[lt - 1]!)) {
      out += "<";
      i = lt + 1;
      continue;
    }
    const nameMatch = /^<([a-zA-Z][a-zA-Z0-9-]*)(?=[\s/>])/.exec(source.slice(lt));
    if (!nameMatch) {
      out += "<";
      i = lt + 1;
      continue;
    }
    const tag = nameMatch[1]!;
    let j = lt + nameMatch[0].length;
    let quote: string | null = null;
    let braceDepth = 0;
    while (j < source.length) {
      const ch = source[j]!;
      if (quote) {
        if (ch === "\\" && j + 1 < source.length) {
          j += 2;
          continue;
        }
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
      } else if (ch === "{") {
        braceDepth++;
      } else if (ch === "}" && braceDepth > 0) {
        braceDepth--;
      } else if (ch === ">" && braceDepth === 0) {
        break;
      }
      j++;
    }
    if (j >= source.length) {
      out += source.slice(lt);
      break;
    }
    const end = j + 1;
    const raw = source.slice(lt, end);
    const inner = source.slice(lt + nameMatch[0].length, j);
    const selfClose = inner.endsWith("/") ? "/" : "";
    const attrs = selfClose ? inner.slice(0, -1) : inner;
    const replaced = (!allowedTags || allowedTags.has(tag.toLowerCase())) ? transform(tag, attrs, selfClose, lt, end) : null;
    out += replaced ?? raw;
    i = end;
  }
  return out;
}

interface ParsedTagAttr {
  readonly name: string;
  readonly lower: string;
  readonly start: number;
  readonly end: number;
  readonly quote: '"' | "'" | null;
  readonly value: string | null;
  readonly isDynamic: boolean;
}

/** Parse only top-level HTML/JSX attributes (never matching strings inside `{...}` expressions). */
function scanTopLevelAttrs(attrs: string): ParsedTagAttr[] {
  const result: ParsedTagAttr[] = [];
  let i = 0;
  const len = attrs.length;
  while (i < len) {
    while (i < len && /\s/.test(attrs[i]!)) i++;
    if (i >= len) break;
    // Skip JSX spread attributes `{...props}`
    if (attrs[i] === "{") {
      let depth = 1;
      let quote: string | null = null;
      i++;
      while (i < len && depth > 0) {
        const ch = attrs[i]!;
        if (quote) {
          if (ch === "\\" && i + 1 < len) { i += 2; continue; }
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'" || ch === "`") {
          quote = ch;
        } else if (ch === "{") {
          depth++;
        } else if (ch === "}") {
          depth--;
        }
        i++;
      }
      continue;
    }
    const start = i;
    while (i < len && /[a-zA-Z0-9_:-]/.test(attrs[i]!)) i++;
    if (i === start) { i++; continue; }
    const name = attrs.slice(start, i);
    const lower = name.toLowerCase();
    let j = i;
    while (j < len && /\s/.test(attrs[j]!)) j++;
    if (attrs[j] !== "=") {
      result.push({ name, lower, start, end: i, quote: null, value: "", isDynamic: false });
      i = j;
      continue;
    }
    j++;
    while (j < len && /\s/.test(attrs[j]!)) j++;
    if (j >= len) {
      result.push({ name, lower, start, end: j, quote: null, value: "", isDynamic: false });
      break;
    }
    const ch = attrs[j]!;
    if (ch === '"' || ch === "'") {
      const q = ch;
      const valStart = j + 1;
      j++;
      while (j < len && attrs[j] !== q) j++;
      const valEnd = j;
      if (j < len) j++;
      result.push({ name, lower, start, end: j, quote: q, value: attrs.slice(valStart, valEnd), isDynamic: false });
      i = j;
    } else if (ch === "{") {
      let depth = 1;
      let quote: string | null = null;
      j++;
      while (j < len && depth > 0) {
        const c = attrs[j]!;
        if (quote) {
          if (c === "\\" && j + 1 < len) { j += 2; continue; }
          if (c === quote) quote = null;
        } else if (c === '"' || c === "'" || c === "`") {
          quote = c;
        } else if (c === "{") {
          depth++;
        } else if (c === "}") {
          depth--;
        }
        j++;
      }
      result.push({ name, lower, start, end: j, quote: null, value: null, isDynamic: true });
      i = j;
    } else {
      const valStart = j;
      while (j < len && !/[\s/>]/.test(attrs[j]!)) j++;
      result.push({ name, lower, start, end: j, quote: null, value: attrs.slice(valStart, j), isDynamic: false });
      i = j;
    }
  }
  return result;
}

function findTopLevelAttr(parsed: readonly ParsedTagAttr[], lowerName: string): ParsedTagAttr | undefined {
  return parsed.find((a) => a.lower === lowerName);
}

/** Detect whether `tagStart` lies inside an unclosed wrapping `<label>...</label>`. */
function isInsideImplicitLabel(source: string, tagStart: number): boolean {
  const before = source.slice(0, tagStart);
  let depth = 0;
  for (const m of before.matchAll(/<(\/?)label(?=\s|>|\/)/gi)) {
    if (m[1] === "/") depth = Math.max(0, depth - 1);
    else depth++;
  }
  return depth > 0;
}

const INTERACTIVE_TAGS = new Set(["button", "a", "input"]);
const CONTRAST_TAGS = new Set([
  "p", "span", "a", "button", "label", "small", "strong", "em", "li", "div", "td", "th",
  "h1", "h2", "h3", "h4", "h5", "h6",
]);

export interface ContrastPairAnalysis {
  readonly ok: true;
  readonly fgHex: string;
  readonly bgHex: string;
  readonly ratio: number;
  readonly lc: number;
  readonly aa: boolean;
  readonly aaa: boolean;
  readonly solvedHex: string;
  readonly solvedRatio: number;
}

/** Measure any foreground/background pair (WCAG 2.1 + APCA Lc) and solve the closest OKLCH AA foreground. */
export function solvePairContrastHex(
  fgColor: string,
  bgColor: string,
  targetRatio = 4.5,
): ContrastPairAnalysis | { readonly ok: false; readonly error: string } {
  try {
    if (!Number.isFinite(targetRatio) || targetRatio < 1 || targetRatio > 21) {
      return { ok: false, error: "targetRatio must be between 1 and 21." };
    }
    const rawBg = alphaComposite(parseCssColor(bgColor).rgba, parseCssColor("#ffffff").rgba);
    const rawFg = alphaComposite(parseCssColor(fgColor).rgba, rawBg);
    const fgHex = rgbaToHex(rawFg);
    const bgHex = rgbaToHex(rawBg);
    // Measure WCAG contrast on the exact quantized 8-bit hex pair; contrastRatio already floors exactly to two decimals.
    const qFg = parseCssColor(fgHex).rgba;
    const qBg = parseCssColor(bgHex).rgba;
    const ratio = contrastRatio(qFg, qBg);
    const lc = apcaLc(fgHex, bgHex);
    let solvedHex = fgHex;
    let solvedRatio = ratio;
    if (ratio < targetRatio) {
      const [l, c, h] = rgbaToOklch(qFg);
      const preferred: "darker" | "lighter" = relativeLuminance(qBg) > 0.179 ? "darker" : "lighter";
      const alt: "darker" | "lighter" = preferred === "darker" ? "lighter" : "darker";
      let solved = solveOklchForContrast(h, c, qBg, targetRatio, preferred, l);
      if (solved.ratio < targetRatio) {
        const fallback = solveOklchForContrast(h, c, qBg, targetRatio, alt, l);
        if (fallback.ratio > solved.ratio) solved = fallback;
      }
      solvedHex = solved.hex;
      solvedRatio = solved.ratio;
    }
    return {
      ok: true,
      fgHex,
      bgHex,
      ratio,
      lc,
      aa: ratio >= 4.5,
      aaa: ratio >= 7,
      solvedHex,
      solvedRatio,
    };
  } catch (e) {
    return failure(e);
  }
}

/** Combine static autofixSnippet with deterministic real-browser live violation repairs. */
export function autofixWithLiveViolations(
  code: string,
  liveViolations: readonly LiveViolationSummary[],
): { code: string; fixesApplied: number; liveFixesApplied: number } {
  const base = autofixSnippet(code);
  let next = base.code;
  let liveFixes = 0;
  const isJsx = /(?<![\w-])(?:className|htmlFor|tabIndex|on[A-Z]\w*)\s*=/.test(next);
  const classAttr = isJsx ? "className" : "class";

  const codes = new Set(liveViolations.map((v) => v.code));

  if (codes.has("POSITIVE_TABINDEX")) {
    const afterJsx = next.replace(/(?<![\w-])tabIndex\s*=\s*\{\s*[+]?0*[1-9]\d*\s*\}/g, () => {
      liveFixes++;
      return "tabIndex={0}";
    });
    next = afterJsx.replace(/(?<![\w-])(tabindex)\s*=\s*(["'])\s*[+]?0*[1-9]\d*\s*\2/gi, (_, a: string, q: string) => {
      liveFixes++;
      return `${a}=${q}0${q}`;
    });
  }

  if (codes.has("INVALID_ARIA_STATE")) {
    next = next.replace(/(?<![\w-])(aria-[a-z]+)\s*=\s*(["'])([^"']+)\2/gi, (full, attr: string, q: string, val: string) => {
      const normalized = normalizeStudioAria(attr.toLowerCase(), val);
      if (!normalized || normalized === val) return full;
      liveFixes++;
      return `${attr}=${q}${normalized}${q}`;
    });
  }

  if (codes.has("TAP_TARGET_TOO_SMALL")) {
    const idTargets = new Set<string>();
    let hasUnscopedTap = false;
    for (const v of liveViolations) {
      if (v.code !== "TAP_TARGET_TOO_SMALL") continue;
      const m = /#([a-zA-Z_][\w-]*)$/.exec(v.selector.trim());
      if (m?.[1]) idTargets.add(m[1]);
      else hasUnscopedTap = true;
    }
    next = rewriteOpeningTags(next, INTERACTIVE_TAGS, (tag, attrs, selfClose) => {
      const parsedAttrs = scanTopLevelAttrs(attrs);
      if (tag.toLowerCase() === "input" && (findTopLevelAttr(parsedAttrs, "type")?.value ?? "").toLowerCase() === "hidden") {
        return null;
      }
      if (!hasUnscopedTap && idTargets.size > 0) {
        const idVal = findTopLevelAttr(parsedAttrs, "id")?.value;
        if (!idVal || !idTargets.has(idVal)) return null;
      }
      const clsAttr = findTopLevelAttr(parsedAttrs, "classname") ?? findTopLevelAttr(parsedAttrs, "class");
      if (clsAttr) {
        if (clsAttr.isDynamic || clsAttr.value === null) return null;
        const tokens = clsAttr.value.split(/\s+/).filter(Boolean);
        const add = ["min-h-11", "min-w-11"].filter((tok) => !tokens.includes(tok));
        if (!add.length) return null;
        liveFixes++;
        const q = clsAttr.quote ?? '"';
        const updatedAttrs =
          attrs.slice(0, clsAttr.start) +
          `${clsAttr.name}=${q}${[...tokens, ...add].join(" ")}${q}` +
          attrs.slice(clsAttr.end);
        return `<${tag}${updatedAttrs}${selfClose}>`;
      }
      liveFixes++;
      return `<${tag} ${classAttr}="min-h-11 min-w-11"${attrs}${selfClose}>`;
    });
  }

  if (codes.has("MISSING_ACCESSIBLE_NAME")) {
    const idTargets = new Set<string>();
    let hasUnscopedInput = false;
    let hasUnscopedNonInput = false;
    for (const v of liveViolations) {
      if (v.code !== "MISSING_ACCESSIBLE_NAME") continue;
      const sel = v.selector.trim();
      const m = /#([a-zA-Z_][\w-]*)$/.exec(sel);
      if (m?.[1]) {
        idTargets.add(m[1]);
      } else {
        const tail = sel.split(/[\s>+~]+/).filter(Boolean).pop() ?? "";
        if (/^input(?=$|[.:[#])/i.test(tail)) hasUnscopedInput = true;
        else hasUnscopedNonInput = true;
      }
    }
    const labeledIds = new Set<string>();
    for (const m of next.matchAll(/<label\b[^>]*?(?<![\w-])(?:for|htmlFor)\s*=\s*(["'])([^"']+)\1/gi)) {
      if (m[2]) labeledIds.add(m[2]);
    }
    const sourceSnapshot = next;
    next = rewriteOpeningTags(next, INTERACTIVE_TAGS, (tag, attrs, selfClose, tagStart, afterCloseIndex) => {
      const parsedAttrs = scanTopLevelAttrs(attrs);
      if (findTopLevelAttr(parsedAttrs, "aria-label") || findTopLevelAttr(parsedAttrs, "aria-labelledby")) return null;
      const lowerTag = tag.toLowerCase();
      const idVal = findTopLevelAttr(parsedAttrs, "id")?.value ?? null;
      if (lowerTag === "input") {
        const inputType = (findTopLevelAttr(parsedAttrs, "type")?.value ?? "text").toLowerCase();
        if (inputType === "hidden") return null;
        if (["submit", "button", "reset"].includes(inputType) && (findTopLevelAttr(parsedAttrs, "value")?.value ?? "").trim()) return null;
        if (inputType === "image" && (findTopLevelAttr(parsedAttrs, "alt")?.value ?? "").trim()) return null;
        if (idVal && labeledIds.has(idVal)) return null;
        if (isInsideImplicitLabel(sourceSnapshot, tagStart)) return null;
        if (!hasUnscopedInput) {
          if (!idVal || !idTargets.has(idVal)) return null;
        }
      } else {
        const isMatchedById = Boolean(idVal && idTargets.has(idVal));
        if (!isMatchedById) {
          if (!hasUnscopedNonInput) return null;
          const rest = sourceSnapshot.slice(afterCloseIndex);
          const emptyRe = new RegExp(`^\\s*<\\/${tag}\\s*>`, "i");
          if (!emptyRe.test(rest)) return null;
        }
      }
      const rawName = idVal ?? findTopLevelAttr(parsedAttrs, "name")?.value ?? findTopLevelAttr(parsedAttrs, "title")?.value ?? null;
      if (!rawName) return null;
      const label = rawName.replace(/[-_]+/g, " ").trim().replace(/\b\w/g, (c) => c.toUpperCase());
      if (!label) return null;
      liveFixes++;
      return `<${tag} aria-label="${label}"${attrs}${selfClose}>`;
    });
  }

  if (codes.has("COMPUTED_CONTRAST_FAIL")) {
    const idTargets = new Set<string>();
    const unscopedTags = new Set<string>();
    for (const v of liveViolations) {
      if (v.code !== "COMPUTED_CONTRAST_FAIL") continue;
      const tail = v.selector.trim().split(/[\s>+~]+/).filter(Boolean).pop() ?? "";
      const idMatch = /#([a-zA-Z_][\w-]*)(?=[.:[]|$)/.exec(tail);
      if (idMatch?.[1]) {
        idTargets.add(idMatch[1]);
      } else {
        const tagMatch = /^([a-z][a-z0-9-]*)(?=[.:[#]|$)/i.exec(tail);
        if (tagMatch?.[1]) unscopedTags.add(tagMatch[1].toLowerCase());
      }
    }
    const whiteRgba = parseCssColor("#ffffff").rgba;
    const lowNeutralTok = /^text-(?:gray|slate|zinc|neutral|stone)-(?:50|100|200|300|400|500)(?:\/\d+)?$/i;
    const darkBgTok = /^bg-(?:black|(?:gray|slate|zinc|neutral|stone)-(?:700|800|900|950)|surface-accent|ink-primary)$/i;
    const lightBgTok = /^bg-(?:white|(?:gray|slate|zinc|neutral|stone)-(?:50|100|200)|surface-canvas|surface-card)$/i;
    const classifySurfaceTokens = (tokens: readonly string[]): "dark" | "light" | null => {
      let surface: "dark" | "light" | null = null;
      for (const tok of tokens) {
        if (tok.startsWith("dark:")) continue;
        if (darkBgTok.test(tok)) { surface = "dark"; continue; }
        if (lightBgTok.test(tok)) { surface = "light"; continue; }
        const arbBg = /^bg-\[(#[0-9a-f]{3,8})\]$/i.exec(tok);
        if (arbBg?.[1]) {
          try {
            surface = relativeLuminance(parseCssColor(arbBg[1]).rgba) < 0.2 ? "dark" : "light";
          } catch {
            // ignore
          }
        }
      }
      return surface;
    };
    const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
    /** Walk open ancestor tags before `tagStart` to infer inherited dark/light background surface. */
    const inheritedSurfaceAt = (source: string, tagStart: number): "dark" | "light" => {
      const stack: { tag: string; surface: "dark" | "light" | null }[] = [];
      const prefix = source.slice(0, tagStart);
      let p = 0;
      while (p < prefix.length) {
        const lt = prefix.indexOf("<", p);
        if (lt < 0) break;
        if (prefix.startsWith("</", lt)) {
          const closeMatch = /^<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>/.exec(prefix.slice(lt));
          if (closeMatch) {
            const closeTag = closeMatch[1]!.toLowerCase();
            for (let k = stack.length - 1; k >= 0; k--) {
              if (stack[k]!.tag === closeTag) {
                stack.splice(k);
                break;
              }
            }
            p = lt + closeMatch[0].length;
            continue;
          }
        }
        const openMatch = /^<([a-zA-Z][a-zA-Z0-9-]*)(?=[\s/>])/.exec(prefix.slice(lt));
        if (!openMatch) { p = lt + 1; continue; }
        let q = lt + openMatch[0].length;
        let quote: string | null = null;
        let braceDepth = 0;
        while (q < prefix.length) {
          const ch = prefix[q]!;
          if (quote) {
            if (ch === "\\" && q + 1 < prefix.length) { q += 2; continue; }
            if (ch === quote) quote = null;
          } else if (ch === '"' || ch === "'" || ch === "`") quote = ch;
          else if (ch === "{") braceDepth++;
          else if (ch === "}" && braceDepth > 0) braceDepth--;
          else if (ch === ">" && braceDepth === 0) break;
          q++;
        }
        if (q >= prefix.length) break;
        const inner = prefix.slice(lt + openMatch[0].length, q);
        const isSelfClose = inner.trimEnd().endsWith("/") || VOID_TAGS.has(openMatch[1]!.toLowerCase());
        if (!isSelfClose) {
          const parsed = scanTopLevelAttrs(inner);
          const cls = findTopLevelAttr(parsed, "classname") ?? findTopLevelAttr(parsed, "class");
          const toks = cls && !cls.isDynamic && cls.value ? cls.value.split(/\s+/).filter(Boolean) : [];
          stack.push({ tag: openMatch[1]!.toLowerCase(), surface: classifySurfaceTokens(toks) });
        }
        p = q + 1;
      }
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k]!.surface) return stack[k]!.surface!;
      }
      return "light";
    };

    const sourceSnapshot = next;
    // Count occurrences of each tag so unscoped selectors only edit when that tag is unique in the snippet.
    const tagOccurrences = new Map<string, number>();
    rewriteOpeningTags(sourceSnapshot, CONTRAST_TAGS, (tag) => {
      const lower = tag.toLowerCase();
      tagOccurrences.set(lower, (tagOccurrences.get(lower) ?? 0) + 1);
      return null;
    });

    const isLowContrastTextToken = (tok: string, effectiveSurface: "dark" | "light"): boolean => {
      if (tok.startsWith("dark:")) return false;
      if (effectiveSurface === "dark") {
        // On a dark surface, dark/mid gray or dark hex text fails contrast.
        if (/^text-(?:black|(?:gray|slate|zinc|neutral|stone)-(?:500|600|700|800|900|950)|ink-primary)(?:\/\d+)?$/i.test(tok)) {
          return true;
        }
        const arb = /^text-\[(#[0-9a-f]{3,8})\]$/i.exec(tok);
        if (arb?.[1]) {
          try {
            return relativeLuminance(parseCssColor(arb[1]).rgba) < 0.25;
          } catch {
            return false;
          }
        }
        return false;
      }
      if (lowNeutralTok.test(tok)) return true;
      const arb = /^text-\[(#[0-9a-f]{3,8})\]$/i.exec(tok);
      if (arb?.[1]) {
        try {
          return contrastRatio(parseCssColor(arb[1]).rgba, whiteRgba) < 4.5;
        } catch {
          return false;
        }
      }
      return false;
    };

    next = rewriteOpeningTags(next, CONTRAST_TAGS, (tag, attrs, selfClose, tagStart) => {
      const parsedAttrs = scanTopLevelAttrs(attrs);
      const lowerTag = tag.toLowerCase();
      const idVal = findTopLevelAttr(parsedAttrs, "id")?.value;
      const matchedById = Boolean(idVal && idTargets.has(idVal));
      const matchedUniqueTag = !matchedById && unscopedTags.has(lowerTag) && tagOccurrences.get(lowerTag) === 1;
      if (!matchedById && !matchedUniqueTag) return null;
      const clsAttr = findTopLevelAttr(parsedAttrs, "classname") ?? findTopLevelAttr(parsedAttrs, "class");
      if (!clsAttr || clsAttr.isDynamic || clsAttr.value === null) return null;
      const tokens = clsAttr.value.split(/\s+/).filter(Boolean);
      const ownSurface = classifySurfaceTokens(tokens);
      const effectiveSurface = ownSurface ?? inheritedSurfaceAt(sourceSnapshot, tagStart);
      if (!tokens.some((tok) => isLowContrastTextToken(tok, effectiveSurface))) return null;
      const replacementTok = effectiveSurface === "dark" ? "text-white" : "text-ink-primary";
      let replaced = false;
      const nextTokens: string[] = [];
      for (const tok of tokens) {
        if (isLowContrastTextToken(tok, effectiveSurface)) {
          if (!replaced && !tokens.includes(replacementTok)) {
            nextTokens.push(replacementTok);
            replaced = true;
          }
          continue;
        }
        nextTokens.push(tok);
      }
      const nextVal = nextTokens.join(" ");
      if (nextVal === clsAttr.value) return null;
      liveFixes++;
      const q = clsAttr.quote ?? '"';
      const updatedAttrs =
        attrs.slice(0, clsAttr.start) +
        `${clsAttr.name}=${q}${nextVal}${q}` +
        attrs.slice(clsAttr.end);
      return `<${tag}${updatedAttrs}${selfClose}>`;
    });
  }

  if (codes.has("BROKEN_ARIA_REFERENCE")) {
    const definedIds = new Set<string>();
    rewriteOpeningTags(next, null, (_tag, attrs) => {
      const idAttr = findTopLevelAttr(scanTopLevelAttrs(attrs), "id");
      if (idAttr && !idAttr.isDynamic && idAttr.value?.trim()) {
        definedIds.add(idAttr.value.trim());
      }
      return null;
    });
    const idTargets = new Set<string>();
    let hasUnscopedRef = false;
    for (const v of liveViolations) {
      if (v.code !== "BROKEN_ARIA_REFERENCE") continue;
      const m = /#([a-zA-Z_][\w-]*)$/.exec(v.selector.trim());
      if (m?.[1]) idTargets.add(m[1]);
      else hasUnscopedRef = true;
    }
    const REF_ATTRS = new Set(["aria-describedby", "aria-controls", "aria-labelledby"]);
    next = rewriteOpeningTags(next, null, (tag, attrs, selfClose) => {
      const parsedAttrs = scanTopLevelAttrs(attrs);
      if (!hasUnscopedRef && idTargets.size > 0) {
        const idVal = findTopLevelAttr(parsedAttrs, "id")?.value;
        if (!idVal || !idTargets.has(idVal)) return null;
      }
      const edits: { start: number; end: number; replacement: string }[] = [];
      for (const attr of parsedAttrs) {
        if (!REF_ATTRS.has(attr.lower) || attr.isDynamic || attr.value === null) continue;
        const tokens = attr.value.trim().split(/\s+/).filter(Boolean);
        if (tokens.length === 0) continue;
        const kept = tokens.filter((id) => definedIds.has(id));
        if (kept.length === tokens.length) continue;
        if (kept.length === 0) {
          let delStart = attr.start;
          while (delStart > 0 && /\s/.test(attrs[delStart - 1]!)) delStart--;
          edits.push({ start: delStart, end: attr.end, replacement: "" });
        } else {
          const q = attr.quote ?? '"';
          edits.push({ start: attr.start, end: attr.end, replacement: `${attr.name}=${q}${kept.join(" ")}${q}` });
        }
      }
      if (edits.length === 0) return null;
      edits.sort((a, b) => b.start - a.start);
      let updatedAttrs = attrs;
      for (const e of edits) {
        updatedAttrs = updatedAttrs.slice(0, e.start) + e.replacement + updatedAttrs.slice(e.end);
      }
      liveFixes += edits.length;
      return `<${tag}${updatedAttrs}${selfClose}>`;
    });
  }

  if (codes.has("HORIZONTAL_OVERFLOW") || codes.has("VIEWPORT_CLIPPING")) {
    const idTargets = new Set<string>();
    let hasUnscopedOverflow = false;
    for (const v of liveViolations) {
      if (v.code !== "HORIZONTAL_OVERFLOW" && v.code !== "VIEWPORT_CLIPPING") continue;
      const m = /#([a-zA-Z_][\w-]*)$/.exec(v.selector.trim());
      if (m?.[1]) idTargets.add(m[1]);
      else hasUnscopedOverflow = true;
    }
    const hasWideInlineWidth = (styleVal: string): boolean => {
      const m = /(?:^|;)\s*width\s*:\s*(\d+(?:\.\d+)?)px\b/i.exec(styleVal);
      return Boolean(m?.[1] && Number(m[1]) > 320);
    };
    const hasWideClassWidth = (tokens: readonly string[]): boolean =>
      tokens.some((tok) => {
        if (tok === "w-screen") return true;
        const m = /^w-\[(\d+(?:\.\d+)?)px\]$/.exec(tok);
        return Boolean(m?.[1] && Number(m[1]) > 320);
      });
    next = rewriteOpeningTags(next, null, (tag, attrs, selfClose) => {
      const parsedAttrs = scanTopLevelAttrs(attrs);
      const idVal = findTopLevelAttr(parsedAttrs, "id")?.value;
      const matchedById = Boolean(idVal && idTargets.has(idVal));
      const styleAttr = findTopLevelAttr(parsedAttrs, "style");
      const clsAttr = findTopLevelAttr(parsedAttrs, "classname") ?? findTopLevelAttr(parsedAttrs, "class");
      const staticStyle = styleAttr && !styleAttr.isDynamic && styleAttr.value !== null ? styleAttr.value : null;
      const staticTokens =
        clsAttr && !clsAttr.isDynamic && clsAttr.value !== null ? clsAttr.value.split(/\s+/).filter(Boolean) : null;
      const wideStyle = Boolean(staticStyle && hasWideInlineWidth(staticStyle));
      const wideClass = Boolean(staticTokens && hasWideClassWidth(staticTokens));
      if (!matchedById && !(hasUnscopedOverflow && (wideStyle || wideClass))) return null;

      if (styleAttr && staticStyle !== null && wideStyle && !/(?:^|;)\s*max-width\s*:/i.test(staticStyle)) {
        const trimmed = staticStyle.trim();
        const sep = trimmed && !trimmed.endsWith(";") ? ";" : "";
        const extra = /(?:^|;)\s*box-sizing\s*:/i.test(trimmed)
          ? "max-width:100%"
          : "max-width:100%;box-sizing:border-box";
        const q = styleAttr.quote ?? '"';
        const updatedAttrs =
          attrs.slice(0, styleAttr.start) +
          `${styleAttr.name}=${q}${trimmed}${sep}${extra}${q}` +
          attrs.slice(styleAttr.end);
        liveFixes++;
        return `<${tag}${updatedAttrs}${selfClose}>`;
      }
      if (clsAttr) {
        if (!staticTokens || staticTokens.some((tok) => /^max-w-/.test(tok))) return null;
        const q = clsAttr.quote ?? '"';
        const updatedAttrs =
          attrs.slice(0, clsAttr.start) +
          `${clsAttr.name}=${q}${[...staticTokens, "max-w-full"].join(" ")}${q}` +
          attrs.slice(clsAttr.end);
        liveFixes++;
        return `<${tag}${updatedAttrs}${selfClose}>`;
      }
      if (matchedById) {
        liveFixes++;
        return `<${tag} ${classAttr}="max-w-full"${attrs}${selfClose}>`;
      }
      return null;
    });
  }

  if (codes.has("BROKEN_MEDIA")) {
    const distortViolations = liveViolations.filter(
      (v) => v.code === "BROKEN_MEDIA" && v.measured.includes("distortion"),
    );
    if (distortViolations.length > 0) {
      const idTargets = new Set<string>();
      let hasUnscopedMedia = false;
      for (const v of distortViolations) {
        const m = /#([a-zA-Z_][\w-]*)$/.exec(v.selector.trim());
        if (m?.[1]) idTargets.add(m[1]);
        else hasUnscopedMedia = true;
      }
      let imgCount = 0;
      rewriteOpeningTags(next, new Set(["img"]), () => {
        imgCount++;
        return null;
      });
      next = rewriteOpeningTags(next, new Set(["img"]), (tag, attrs, selfClose) => {
        const parsedAttrs = scanTopLevelAttrs(attrs);
        const idVal = findTopLevelAttr(parsedAttrs, "id")?.value;
        const matchedById = Boolean(idVal && idTargets.has(idVal));
        const matchedUniqueImg = !matchedById && hasUnscopedMedia && imgCount === 1;
        if (!matchedById && !matchedUniqueImg) return null;
        const clsAttr = findTopLevelAttr(parsedAttrs, "classname") ?? findTopLevelAttr(parsedAttrs, "class");
        if (clsAttr) {
          if (clsAttr.isDynamic || clsAttr.value === null) return null;
          const tokens = clsAttr.value.split(/\s+/).filter(Boolean);
          const kept = tokens.filter((tok) => tok !== "object-fill");
          if (!kept.some((tok) => /^object-(?:cover|contain|scale-down|none)$/.test(tok))) {
            kept.push("object-cover");
          }
          const nextVal = kept.join(" ");
          if (nextVal === clsAttr.value) return null;
          const q = clsAttr.quote ?? '"';
          const updatedAttrs =
            attrs.slice(0, clsAttr.start) +
            `${clsAttr.name}=${q}${nextVal}${q}` +
            attrs.slice(clsAttr.end);
          liveFixes++;
          return `<${tag}${updatedAttrs}${selfClose}>`;
        }
        liveFixes++;
        return `<${tag} ${classAttr}="object-cover"${attrs}${selfClose}>`;
      });
    }
  }

  return {
    code: next,
    fixesApplied: base.fixesApplied + liveFixes,
    liveFixesApplied: liveFixes,
  };
}

export type StudioLiveState = "pending" | "ready" | "unavailable";

export function buildStudioAuditMarkdown(options: {
  readonly code: string;
  readonly diagnostics: readonly StudioDiagnostic[];
  readonly liveState: StudioLiveState;
  readonly liveViolations: readonly LiveViolationSummary[];
  readonly viewportWidth: number;
  readonly theme: "light" | "dark";
  readonly lang: "en" | "ja";
}): string {
  const { code, diagnostics, liveState, liveViolations, viewportWidth, theme, lang } = options;
  const staticErrors = diagnostics.filter((d) => d.severity === "error").length;
  const staticWarnings = diagnostics.filter((d) => d.severity === "warning").length;
  const health = liveState === "ready"
    ? computeStudioHealthScore(staticErrors, staticWarnings, liveViolations.length)
    : undefined;
  const missing = liveState === "pending"
    ? (lang === "ja" ? "実測中" : "Measurement pending")
    : (lang === "ja" ? "実測不可" : "Measurement unavailable");
  const lines = [
    lang === "ja" ? "# Kiku Studio UI 監査レポート" : "# Kiku Studio UI Audit Report",
    "",
    ...(health ? [`- **Score**: ${health.score}/100 (${health.grade})`] : []),
    `- **Viewport / Theme**: ${viewportWidth}px · ${theme}`,
    `- **Static**: ${staticErrors} errors, ${staticWarnings} warnings`,
    `- **Live Browser**: ${health ? `${liveViolations.length} measured violations` : missing}`,
    "",
    lang === "ja" ? "## 静的チェック" : "## Static Diagnostics",
    ...(diagnostics.length
      ? diagnostics.map((d) => `- [${d.severity.toUpperCase()}] \`${d.code}\` (L${d.line}:${d.col}): ${d.message} — ${d.fixHint}`)
      : [lang === "ja" ? "- 指摘なし" : "- None"]),
    "",
    lang === "ja" ? "## 実ブラウザ測定" : "## Live Browser Measurements",
    ...(!health ? [`- ${missing}`] : liveViolations.length
      ? liveViolations.map((v) => `- [LIVE] \`${v.code}\` on \`${v.selector}\`: ${v.measured}${v.threshold ? ` (expected ${v.threshold})` : ""}${v.fix ? ` — ${v.fix}` : ""}`)
      : [lang === "ja" ? "- 実測違反なし" : "- None"]),
    "",
    lang === "ja" ? "## 対象コード" : "## Audited Snippet",
    code.includes("```") ? "````html" : "```html",
    code.trim(),
    code.includes("```") ? "````" : "```",
    "",
  ];
  return lines.join("\n");
}

/** Build a clean line-oriented LCS unified diff between before/after snippet strings. */
export function buildUnifiedSnippetDiff(before: string, after: string, fileLabel = "snippet.tsx"): string {
  const normA = before.replace(/\r\n/g, "\n");
  const normB = after.replace(/\r\n/g, "\n");
  if (normA === normB) return "";
  const toLines = (s: string) => {
    if (!s) return [];
    const trimmed = s.endsWith("\n") ? s.slice(0, -1) : s;
    return trimmed ? trimmed.split("\n") : [];
  };
  const a = toLines(normA);
  const b = toLines(normB);
  const out = [
    `--- a/${fileLabel}`,
    `+++ b/${fileLabel}`,
    `@@ -${a.length ? 1 : 0},${a.length} +${b.length ? 1 : 0},${b.length} @@`,
  ];
  const n = a.length;
  const m = b.length;
  if (n * m <= 250_000) {
    // Classic bottom-up LCS DP table (flat Uint32Array for low allocation overhead)
    const stride = m + 1;
    const dp = new Uint32Array((n + 1) * stride);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * stride + j] =
          a[i] === b[j]
            ? dp[(i + 1) * stride + (j + 1)]! + 1
            : Math.max(dp[(i + 1) * stride + j]!, dp[i * stride + (j + 1)]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[i] === b[j]) {
        out.push(` ${a[i]}`);
        i++;
        j++;
      } else if (i < n && (j === m || dp[(i + 1) * stride + j]! >= dp[i * stride + (j + 1)]!)) {
        out.push(`-${a[i]}`);
        i++;
      } else {
        out.push(`+${b[j]}`);
        j++;
      }
    }
    return out.join("\n") + "\n";
  }
  const max = Math.max(n, m);
  for (let i = 0; i < max; i++) {
    if (a[i] === b[i] && a[i] !== undefined) out.push(` ${a[i]}`);
    else {
      if (a[i] !== undefined) out.push(`-${a[i]}`);
      if (b[i] !== undefined) out.push(`+${b[i]}`);
    }
  }
  return out.join("\n") + "\n";
}

export const STUDIO_SAMPLES = {
  brokenModal:
    '<section class="fixed absolute z-50 bg-ink-primary gap-4"><button>Close</button></section>',
  contrastZIndex:
    '<div class="relative bg-[#ffffff] p-4"><p class="text-[#aaaaaa] z-[9999]">Account settings</p><span class="layer-toast preview-overlay">Saved</span></div>',
  conflictingFlex:
    "<nav className={'flex block hover:flex hover:grid'}><span>Projects</span><span>Archive</span></nav>",
  aiFormA11y:
    '<form class="p-4"><button id="close-modal" type="button" tabindex="5" aria-expanded="yes"></button><label for="email">Email</label><input id="email" type="email" aria-describedby="missing-help" /></form>',
  mobileTapOverflow:
    '<div class="p-4"><button id="tiny-close" type="button" style="width:24px;height:24px;padding:0">×</button><div style="width:900px;padding:8px;border:1px solid #ccc">Wide uncontained pricing comparison grid</div></div>',
  darkCardContrast:
    '<div class="bg-gray-800 p-4 rounded-lg"><p id="hint" class="text-gray-500">Inherited dark surface contrast check</p></div>',
  palette: [
    { name: "Kiku Jade", hex: "#006a56" },
    { name: "Cobalt", hex: "#154987" },
    { name: "Crimson", hex: "#ba1a1a" },
    { name: "Slate", hex: "#3f4945" },
    { name: "Ochre", hex: "#745b00" },
  ],
  cssVars:
    ":root { --surface-card: #fff; --ink-primary: #006a56; }\n.dark { --surface-card: #171d1b; --ink-primary: #dee4e0; }",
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
          valuesByMode: { light: "#006a56", dark: "#eee" },
        },
      ],
    },
    null,
    2,
  ),
} as const;
