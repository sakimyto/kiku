import type { CompiledContract } from "./types.ts";

export interface ParsedDtcgTokens {
  readonly colorsByTheme: Record<string, Record<string, string>>;
  readonly spacing: Record<string, number>;
  readonly radius: Record<string, number>;
  readonly motionDurationsMs: Record<string, number>;
  readonly cyclesDetected: readonly string[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function parseUnit(raw: unknown, mode: "px" | "ms"): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  const mul = mode === "px"
    ? (s.endsWith("rem") ? [3, 16] : s.endsWith("px") ? [2, 1] : [0, 1])
    : (s.endsWith("ms") ? [2, 1] : s.endsWith("s") ? [1, 1000] : [0, 1]);
  const n = Number(mul[0] ? s.slice(0, -mul[0]) : s);
  return Number.isFinite(n) ? (mode === "ms" && mul[1] === 1000 ? Math.round(n * 1000) : n * mul[1]!) : null;
}

/** Parse W3C Design Tokens Community Group (DTCG) JSON into multi-theme color, spacing, radius, and duration tokens. */
export function parseDtcgTokens(jsonText: string): ParsedDtcgTokens {
  const colorsByTheme: Record<string, Record<string, string>> = { light: {} };
  const spacing: Record<string, number> = {};
  const radius: Record<string, number> = {};
  const motionDurationsMs: Record<string, number> = {};
  const cyclesDetected: string[] = [];

  const parsed = JSON.parse(jsonText) as unknown;
  if (!isObj(parsed)) return { colorsByTheme, spacing, radius, motionDurationsMs, cyclesDetected };

  const flat = new Map<string, { path: string[]; type?: string; value: unknown; extensions?: Record<string, unknown> }>();
  const walk = (node: Record<string, unknown>, path: string[], inh?: string) => {
    const gt = typeof node["$type"] === "string" ? node["$type"] : inh;
    if ("$value" in node) {
      flat.set(path.join("."), { path, type: gt, value: node["$value"], extensions: isObj(node["$extensions"]) ? node["$extensions"] : undefined });
      return;
    }
    for (const [k, v] of Object.entries(node)) if (!k.startsWith("$") && isObj(v)) walk(v, [...path, k], gt);
  };
  walk(parsed, []);

  const resolveVal = (raw: unknown, visited: Set<string>, depth = 0): unknown => {
    if (typeof raw !== "string") return raw;
    const m = raw.trim().match(/^\{([^}]+)\}$/);
    if (!m) return raw;
    const ref = m[1]!;
    if (visited.has(ref) || depth >= 12) { cyclesDetected.push(ref); return null; }
    const target = flat.get(ref);
    if (!target) return raw;
    const next = new Set(visited);
    next.add(ref);
    return resolveVal(target.value, next, depth + 1);
  };

  for (const [dotPath, entry] of flat) {
    const resolved = resolveVal(entry.value, new Set([dotPath]));
    if (resolved === null) continue;
    const p = entry.path;
    const type = entry.type ?? (p[0] === "color" || p[0] === "duration" || p[0] === "dimension" ? p[0] : undefined);

    if (type === "color" && typeof resolved === "string") {
      const name = (p[0] === "color" ? p.slice(1) : p).join("-");
      colorsByTheme["light"]![name] = resolved;
      const kikuExt = entry.extensions?.["com.kiku"];
      const modes = isObj(kikuExt) && isObj(kikuExt["modes"]) ? kikuExt["modes"] : isObj(entry.extensions?.["mode"]) ? entry.extensions!["mode"] : undefined;
      if (modes) {
        for (const [t, mr] of Object.entries(modes)) {
          const mv = resolveVal(mr, new Set([`${dotPath}@${t}`]));
          if (typeof mv === "string") (colorsByTheme[t] ??= {})[name] = mv;
        }
      }
    } else if (type === "dimension") {
      const px = parseUnit(resolved, "px");
      if (px !== null) (p.includes("radius") || p.includes("rounded") ? radius : spacing)[p[p.length - 1]!] = px;
    } else if (type === "duration") {
      const ms = parseUnit(resolved, "ms");
      if (ms !== null) motionDurationsMs[p[p.length - 1]!] = ms;
    }
  }

  return { colorsByTheme, spacing, radius, motionDurationsMs, cyclesDetected };
}

/** Export a compiled kiku contract as W3C Design Tokens Community Group (DTCG) JSON. */
export function exportDtcgTokens(contract: CompiledContract): Record<string, unknown> {
  const buildColors = (bucket: Readonly<Record<string, Readonly<Record<string, { readonly raw: string }>>>>) => {
    const out: Record<string, unknown> = {};
    for (const [k, tm] of Object.entries(bucket)) {
      const light = tm["light"]?.raw ?? Object.values(tm)[0]?.raw;
      if (!light) continue;
      const modes: Record<string, string> = {};
      for (const t of contract.visual.themes) if (t !== "light" && tm[t]) modes[t] = tm[t]!.raw;
      out[k] = { $type: "color", $value: light, ...(Object.keys(modes).length ? { $extensions: { "com.kiku": { modes } } } : {}) };
    }
    return out;
  };
  const dim = (rec: Readonly<Record<string, number>>) =>
    Object.fromEntries(Object.entries(rec).map(([k, px]) => [k, { $type: "dimension", $value: `${px}px` }]));

  return {
    $schema: "https://tr.designtokens.org/format/",
    color: { surface: buildColors(contract.visual.surfaces), ink: buildColors(contract.visual.inks), border: buildColors(contract.visual.borders) },
    dimension: { space: dim(contract.visual.space), radius: dim(contract.visual.radius) },
    duration: { motion: Object.fromEntries(Object.entries(contract.motion.tokens).map(([k, m]) => [k, { $type: "duration", $value: `${m.durationMs}ms` }])) },
    cubicBezier: { motion: Object.fromEntries(Object.entries(contract.motion.tokens).map(([k, m]) => [k, { $type: "cubicBezier", $value: [...m.easing] }])) },
  };
}
