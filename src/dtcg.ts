import { safeTokenKey } from "./token-keys.ts";
import type { CompiledContract } from "./types.ts";

export interface ParsedDtcgTokens {
  readonly colorsByTheme: Record<string, Record<string, string>>;
  readonly spacing: Record<string, number>;
  readonly radius: Record<string, number>;
  readonly spacingByTheme: Record<string, Record<string, number>>;
  readonly radiusByTheme: Record<string, Record<string, number>>;
  readonly motionDurationsMs: Record<string, number>;
  readonly motionEasings: Record<string, readonly [number, number, number, number]>;
  readonly cyclesDetected: readonly string[];
}

function parseDtcgPx(raw: unknown): number | null {
  if (isPlainObject(raw) && typeof raw.value === "number" && Number.isFinite(raw.value))
    return raw.unit === "px" ? raw.value : raw.unit === "rem" ? raw.value * 16 : null;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (s.endsWith("px")) {
    const n = Number(s.slice(0, -2));
    return Number.isFinite(n) ? n : null;
  }
  if (s.endsWith("rem")) {
    const n = Number(s.slice(0, -3));
    return Number.isFinite(n) ? n * 16 : null;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function parseDtcgColor(raw: unknown): string | null {
  if (typeof raw === "string") return raw;
  if (!isPlainObject(raw) || raw.colorSpace !== "srgb") return null;
  const { components, alpha = 1 } = raw;
  if (!Array.isArray(components) || components.length !== 3 ||
      !components.every(n => typeof n === "number" && n >= 0 && n <= 1) ||
      typeof alpha !== "number" || !(alpha >= 0 && alpha <= 1))
    throw Error("Invalid sRGB token");
  const bytes = components.map(n => Math.round(n * 255));
  return alpha === 1
    ? "#" + bytes.map(n => n.toString(16).padStart(2, "0")).join("")
    : `rgba(${bytes.join(", ")}, ${alpha})`;
}

function parseDtcgDurationMs(raw: unknown): number | null {
  if (isPlainObject(raw) && typeof raw.value === "number" && Number.isFinite(raw.value))
    return raw.unit === "ms" ? raw.value : raw.unit === "s" ? raw.value * 1000 : null;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (s.endsWith("ms")) {
    const n = Number(s.slice(0, -2));
    return Number.isFinite(n) ? n : null;
  }
  if (s.endsWith("s")) {
    const n = Number(s.slice(0, -1));
    return Number.isFinite(n) ? Math.round(n * 1000) : null;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Parse W3C Design Tokens Community Group (DTCG) JSON into multi-theme color, spacing, radius, and duration tokens. */
export function parseDtcgTokens(jsonText: string): ParsedDtcgTokens {
  const colorsByTheme: Record<string, Record<string, string>> = Object.create(null);
  colorsByTheme.light = Object.create(null);
  const spacingByTheme: ParsedDtcgTokens["spacingByTheme"] = Object.create(null);
  const radiusByTheme: ParsedDtcgTokens["radiusByTheme"] = Object.create(null);
  const spacing: Record<string, number> = Object.create(null);
  const radius: Record<string, number> = Object.create(null);
  const motionDurationsMs: Record<string, number> = Object.create(null);
  const motionEasings: Record<string, readonly [number, number, number, number]> = Object.create(null);
  const cyclesDetected: string[] = [];

  const cleanJson = jsonText.charCodeAt(0) === 0xfeff ? jsonText.slice(1) : jsonText;
  const parsed = JSON.parse(cleanJson) as unknown;
  if (!isPlainObject(parsed)) {
    return { colorsByTheme, spacing, radius, spacingByTheme, radiusByTheme, motionDurationsMs, motionEasings, cyclesDetected };
  }

  interface FlatEntry {
    readonly path: string[];
    readonly type?: string;
    readonly value: unknown;
    readonly extensions?: Record<string, unknown>;
  }

  const flatByDot = new Map<string, FlatEntry>();
  const walk = (node: Record<string, unknown>, path: string[], inheritedType?: string) => {
    const groupType = typeof node["$type"] === "string" ? node["$type"] : inheritedType;
    if ("$value" in node) {
      flatByDot.set(path.join("."), {
        path,
        type: groupType,
        value: node["$value"],
        extensions: isPlainObject(node["$extensions"]) ? node["$extensions"] : undefined,
      });
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      if (!safeTokenKey(k) || k.startsWith("$")) continue;
      if (isPlainObject(v)) {
        walk(v, [...path, k], groupType);
      }
    }
  };
  walk(parsed, []);

  const resolveValue = (
    raw: unknown,
    visited: Set<string>,
    depth = 0
  ): unknown => {
    if (typeof raw !== "string") return raw;
    const m = raw.trim().match(/^\{([^}]+)\}$/);
    if (!m) return raw;
    const refPath = m[1]!;
    if (visited.has(refPath) || depth >= 12) {
      cyclesDetected.push(refPath);
      return null;
    }
    const target = flatByDot.get(refPath);
    if (!target) return raw;
    const nextVisited = new Set(visited);
    nextVisited.add(refPath);
    return resolveValue(target.value, nextVisited, depth + 1);
  };

  for (const [dotPath, entry] of flatByDot.entries()) {
    const resolved = resolveValue(entry.value, new Set([dotPath]));
    if (resolved === null) continue;

    const p = entry.path;
    const inferredType =
      entry.type ??
      (p[0] === "color"
        ? "color"
        : p[0] === "duration"
          ? "duration"
          : p[0] === "cubicBezier"
            ? "cubicBezier"
            : p[0] === "dimension"
              ? "dimension"
              : undefined);

    const kikuExt = entry.extensions?.["com.kiku"];
    const modesObj = isPlainObject(kikuExt) && isPlainObject(kikuExt["modes"])
      ? kikuExt["modes"]
      : isPlainObject(entry.extensions?.["mode"])
        ? entry.extensions!["mode"]
        : undefined;
    const baseMode = isPlainObject(kikuExt) && typeof kikuExt.baseMode === "string"
      ? kikuExt.baseMode : "light";
    if (!safeTokenKey(baseMode)) continue;
    if (inferredType === "color") {
      const color = parseDtcgColor(resolved);
      if (color === null) continue;
      const roleParts = p[0] === "color" ? p.slice(1) : p;
      const tokenName = roleParts.join("-");
      if (!safeTokenKey(tokenName)) continue;
      colorsByTheme[baseMode] ??= Object.create(null);
      colorsByTheme[baseMode]![tokenName] = color;

      if (modesObj) {
        for (const [themeName, modeRaw] of Object.entries(modesObj)) {
          const modeResolved = resolveValue(modeRaw, new Set([`${dotPath}@${themeName}`]));
          const color = parseDtcgColor(modeResolved);
          if (color !== null && safeTokenKey(themeName)) {
            colorsByTheme[themeName] ??= Object.create(null);
            colorsByTheme[themeName]![tokenName] = color;
          }
        }
      }
    } else if (inferredType === "dimension") {
      const px = parseDtcgPx(resolved);
      if (px === null) continue;
      const key = p[p.length - 1]!;
      if (!key || !safeTokenKey(key)) continue;
      const groups = p.slice(0, -1);
      const rounded =
        groups.includes("space") || groups.includes("spacing")
          ? false
          : groups.includes("radius") || groups.includes("rounded")
            ? true
            : key === "radius" || key === "rounded";
      if (baseMode === "light") (rounded ? radius : spacing)[key] = px;
      const byTheme = rounded ? radiusByTheme : spacingByTheme;
      for (const [theme, value] of Object.entries({ ...modesObj, [baseMode]: resolved })) {
        if (theme === "light" || !safeTokenKey(theme)) continue;
        const n = parseDtcgPx(resolveValue(value, new Set([dotPath])));
        if (n !== null) {
          byTheme[theme] ??= Object.create(null);
          byTheme[theme]![key] = n;
        }
      }
    } else if (inferredType === "duration") {
      const ms = parseDtcgDurationMs(resolved);
      if (ms !== null) {
        const key = p[p.length - 1]!;
        if (key && safeTokenKey(key)) motionDurationsMs[key] = ms;
      }
    } else if (inferredType === "cubicBezier") {
      if (
        Array.isArray(resolved) &&
        resolved.length === 4 &&
        resolved.every((n): n is number => typeof n === "number" && Number.isFinite(n)) &&
        resolved[0]! >= 0 &&
        resolved[0]! <= 1 &&
        resolved[2]! >= 0 &&
        resolved[2]! <= 1
      ) {
        const key = p[p.length - 1]!;
        if (key && safeTokenKey(key)) {
          motionEasings[key] = [resolved[0]!, resolved[1]!, resolved[2]!, resolved[3]!];
        }
      }
    }
  }

  return { colorsByTheme, spacing, radius, spacingByTheme, radiusByTheme, motionDurationsMs, motionEasings, cyclesDetected };
}

/** Export a compiled kiku contract as W3C Design Tokens Community Group (DTCG) JSON. */
export function exportDtcgTokens(contract: CompiledContract): Record<string, unknown> {
  const buildColorGroup = (
    bucket: Readonly<Record<string, Readonly<Record<string, { readonly raw: string }>>>>
  ): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [key, themeMap] of Object.entries(bucket)) {
      const lightVal = themeMap["light"]?.raw ?? Object.values(themeMap)[0]?.raw;
      if (!lightVal) continue;
      const modes: Record<string, string> = {};
      for (const theme of contract.visual.themes) {
        if (theme === "light") continue;
        const val = themeMap[theme]?.raw;
        if (val) modes[theme] = val;
      }
      out[key] = {
        $type: "color",
        $value: lightVal,
        ...(Object.keys(modes).length > 0 ? { $extensions: { "com.kiku": { modes } } } : {}),
      };
    }
    return out;
  };

  const spaceOut: Record<string, unknown> = {};
  for (const [k, px] of Object.entries(contract.visual.space)) {
    spaceOut[k] = { $type: "dimension", $value: `${px}px` };
  }

  const radiusOut: Record<string, unknown> = {};
  for (const [k, px] of Object.entries(contract.visual.radius)) {
    radiusOut[k] = { $type: "dimension", $value: `${px}px` };
  }

  const durationOut: Record<string, unknown> = {};
  const bezierOut: Record<string, unknown> = {};
  for (const [k, m] of Object.entries(contract.motion.tokens)) {
    durationOut[k] = { $type: "duration", $value: `${m.durationMs}ms` };
    bezierOut[k] = { $type: "cubicBezier", $value: [...m.easing] };
  }

  return {
    $schema: "https://tr.designtokens.org/format/",
    color: {
      surface: buildColorGroup(contract.visual.surfaces),
      ink: buildColorGroup(contract.visual.inks),
      border: buildColorGroup(contract.visual.borders),
    },
    dimension: {
      space: spaceOut,
      radius: radiusOut,
    },
    duration: {
      motion: durationOut,
    },
    cubicBezier: {
      motion: bezierOut,
    },
  };
}
