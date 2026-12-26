import { contrastRatio, oklchDistance, parseCssColor } from "./color.ts";
import { resolveContrastTheme } from "./root-causes.ts";
import type { OracleViolation, VisualContract } from "./types.ts";

type Candidate = { token: string; ratio: number; distance: number };
type Candidates = Map<string, Candidate>;

// Intersect before ranking. The only shared token can be outside a state's top three.
function intersect(before: Candidates | undefined, after: Candidates): Candidates {
  if (!before) return after;
  const common: Candidates = new Map();
  for (const [token, a] of before) {
    const b = after.get(token);
    if (b) common.set(token, {
      token, ratio: Math.min(a.ratio, b.ratio), distance: Math.max(a.distance, b.distance),
    });
  }
  return common;
}

function rank(candidates: Candidates) {
  return [...candidates.values()].sort((a, b) =>
    a.distance - b.distance || b.ratio - a.ratio || (a.token < b.token ? -1 : a.token > b.token ? 1 : 0)
  );
}

export type VariableRatios = Readonly<Record<string, number>>;

export function contrastRepair(
  failures: readonly Pick<OracleViolation, "measured" | "statePath" | "fixHint">[], visual: VisualContract,
  ratios: WeakMap<OracleViolation["measured"], VariableRatios>,
): OracleViolation["fixHint"] | undefined {
  const byTheme = new Map<string, Candidates>();
  for (const { measured, statePath } of failures) {
    const { effectiveBg, color, required, backgroundKind } = measured;
    if (typeof effectiveBg !== "string" || typeof color !== "string" || typeof required !== "number" ||
        backgroundKind === "complex-pixel") return;
    const theme = resolveContrastTheme(statePath, visual.defaultTheme ?? "light");
    let bg, fg;
    try {
      bg = parseCssColor(effectiveBg);
      fg = parseCssColor(color);
    } catch {
      return;
    }
    const candidates: Candidates = new Map();
    for (const [key, inks] of Object.entries(visual.inks)) {
      const ink = inks[theme];
      if (!ink) continue;
      const token = ink.textToken ?? `text-ink-${key}`;
      const expected = contrastRatio(ink.rgba, bg.rgba);
      // Tailwind can omit an unused utility's property until the edit.
      // A direct var() reference, by contrast, must already resolve.
      const local = ratios.get(measured);
      const actual = ink.textVariable ? local?.[ink.textVariable] ?? 0
        : ink.themeVariable ? local?.[ink.themeVariable] ?? expected : expected;
      const ratio = Math.min(expected, actual);
      if (ratio >= required) candidates.set(token, { token, ratio, distance: oklchDistance(fg.oklch, ink.oklch) });
    }
    const viable = intersect(byTheme.get(theme), candidates);
    if (!viable.size) return;
    byTheme.set(theme, viable);
  }
  if (!byTheme.size) return;
  const cause = failures[0]!.fixHint.cause;
  const common = rank([...byTheme.values()].reduce(intersect));
  if (common.length) {
    const { token, ratio } = common[0]!;
    const choices = common.slice(0, 3).map(c => `${c.token} (${c.ratio}:1)`);
    return {
      cause, contrast: { token, ratio, ...(byTheme.size === 1 && { theme: [...byTheme.keys()][0] }) },
      suggestedActions: [`Switch text color to: ${choices.join(", ")}`],
    };
  }
  const light = byTheme.get("light");
  const dark = byTheme.get("dark");
  if (byTheme.size !== 2 || !light || !dark || visual.themeSwitchStrategy !== "class" || visual.themeClasses) return;
  const a = rank(light)[0]!;
  const b = rank(dark)[0]!;
  if (!a.token.startsWith("text-ink-") || !b.token.startsWith("text-ink-")) return;
  return {
    cause, contrast: { token: a.token, darkToken: b.token, ratio: Math.min(a.ratio, b.ratio) },
    suggestedActions: [`Use ${a.token} dark:${b.token} (light ${a.ratio}:1, dark ${b.ratio}:1)`],
  };
}
