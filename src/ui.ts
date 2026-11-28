import type { CompiledContract, ContractInput, RoleRecipe } from "./types.ts";

export type VariantMap = Readonly<Record<string, string | undefined>>;

/** Augmentable interface populated by `kiku typegen` (.kiku/kiku.d.ts). */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface KikuContractRegistry {}

type RegisteredRoles = KikuContractRegistry extends { roles: infer R }
  ? R extends Readonly<Record<string, unknown>>
    ? R
    : never
  : never;

export type RoleVariantsOf<R> = R extends {
  variants: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
}
  ? { [K in keyof R["variants"]]?: keyof R["variants"][K] & string }
  : Record<string, never>;

export type ContractRoleMap<T extends ContractInput> = T["roles"] extends Readonly<
  Record<string, RoleRecipe>
>
  ? T["roles"]
  : Record<string, RoleRecipe>;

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

export function kiku<
  R extends [RegisteredRoles] extends [never] ? string : keyof RegisteredRoles & string
>(
  role: R,
  variants?: [RegisteredRoles] extends [never]
    ? VariantMap
    : R extends keyof RegisteredRoles
      ? RegisteredRoles[R] extends Readonly<Record<string, string>>
        ? { [K in keyof RegisteredRoles[R]]?: RegisteredRoles[R][K] }
        : VariantMap
      : VariantMap,
  ...layoutClasses: (string | false | null | undefined)[]
): string {
  return __kikuLookup(role, variants as VariantMap, ...layoutClasses);
}

/** Create a strictly typed zero-runtime `kiku()` helper scoped directly to a `defineContract()` value. */
export function createKiku<const T extends ContractInput>(_contract?: T) {
  type Roles = T["roles"] extends Readonly<Record<string, RoleRecipe>> ? T["roles"] : never;
  return function typedKiku<
    R extends [Roles] extends [never] ? string : keyof Roles & string
  >(
    role: R,
    variants?: [Roles] extends [never]
      ? VariantMap
      : R extends keyof Roles
        ? RoleVariantsOf<Roles[R]>
        : VariantMap,
    ...layoutClasses: (string | false | null | undefined)[]
  ): string {
    return __kikuLookup(role, variants as VariantMap, ...layoutClasses);
  };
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
