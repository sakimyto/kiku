import type { CompiledContract } from "./types.ts";

export type VariantMap = Readonly<Record<string, string | undefined>>;

export function createKikuUi(contract: CompiledContract) {
  return function kiku(
    role: string,
    variants: VariantMap = {},
    ...layoutClasses: (string | false | null | undefined)[]
  ): string {
    const recipe = contract.roles[role];
    const out: string[] = [];

    if (recipe) {
      out.push(...recipe.base);
      if (recipe.variants) {
        for (const [k, v] of Object.entries(variants)) {
          if (!v) continue;
          const classes = recipe.variants[k]?.[v];
          if (classes) out.push(...classes);
        }
      }
    } else {
      out.push(`kiku-${role}`);
      for (const [k, v] of Object.entries(variants)) {
        if (v) out.push(`kiku-${k}-${v}`);
      }
    }

    for (const extra of layoutClasses) {
      if (extra) out.push(extra);
    }

    return out.join(" ").trim();
  };
}

export function kiku(
  role: string,
  variants: VariantMap = {},
  ...layoutClasses: (string | false | null | undefined)[]
): string {
  const out = [`kiku-${role}`];
  for (const [k, v] of Object.entries(variants)) {
    if (v) out.push(`kiku-${k}-${v}`);
  }
  for (const extra of layoutClasses) {
    if (extra) out.push(extra);
  }
  return out.join(" ").trim();
}
