import type { CompiledContract } from "./types.ts";

export type VariantMap = Readonly<Record<string, string | undefined>>;

/** Zero-overhead closed-set lookup helper used when variants are dynamic. */
export function __kikuLookup(
  role: string,
  variants: VariantMap = {},
  ...layoutClasses: (string | false | null | undefined)[]
): string {
  const out = [`k-${role}`];
  for (const [k, v] of Object.entries(variants)) {
    if (v) out.push(`k-${role}--${k}-${v}`);
  }
  for (const extra of layoutClasses) {
    if (extra) out.push(extra);
  }
  return out.join(" ").trim();
}

export function kiku(
  role: string,
  variants: VariantMap = {},
  ...layoutClasses: (string | false | null | undefined)[]
): string {
  return __kikuLookup(role, variants, ...layoutClasses);
}

/** Expand contract role recipe tokens directly (Tailwind v4 utility fallback / inspection). */
export function createKikuUi(contract: CompiledContract) {
  return function kikuRecipe(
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
      out.push(`k-${role}`);
      for (const [k, v] of Object.entries(variants)) {
        if (v) out.push(`k-${role}--${k}-${v}`);
      }
    }

    for (const extra of layoutClasses) {
      if (extra) out.push(extra);
    }

    return out.join(" ").trim();
  };
}
