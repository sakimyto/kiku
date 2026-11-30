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
export function createKiku<const T extends ContractInput>(contract?: T) {
  type Roles = T["roles"] extends Readonly<Record<string, RoleRecipe>> ? T["roles"] : never;
  const roleDefs = contract?.roles;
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
    const defaults = roleDefs?.[role]?.defaultVariants;
    const merged: Record<string, string | undefined> = { ...(defaults ?? {}) };
    if (variants) {
      for (const [k, v] of Object.entries(variants as VariantMap)) {
        if (v !== undefined) merged[k] = v;
      }
    }
    return __kikuLookup(role, merged, ...layoutClasses);
  };
}

/** Own-property read, so a name like "toString" never resolves to an Object.prototype member. */
function own<T>(rec: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

/** Expand contract role recipe tokens directly (Tailwind v4 utility fallback / inspection). */
export function createKikuUi(contract: CompiledContract) {
  return function kikuRecipe(
    role: string,
    variants: VariantMap = {},
    ...layoutClasses: (string | false | null | undefined)[]
  ): string {
    const recipe = own(contract.roles, role);
    const out: string[] = [];

    if (recipe) {
      const resolved: Record<string, string> = { ...(recipe.defaultVariants ?? {}) };
      for (const [k, v] of Object.entries(variants)) {
        if (v !== undefined) resolved[k] = v;
      }
      out.push(...recipe.base);
      if (recipe.variants) {
        for (const [k, v] of Object.entries(resolved)) {
          const options = own(recipe.variants, k);
          const classes = options && own(options, v);
          if (classes) out.push(...classes);
        }
      }
      if (recipe.compoundVariants) {
        for (const cv of recipe.compoundVariants) {
          const matches = Object.entries(cv.when).every(([k, v]) => resolved[k] === v);
          if (matches) out.push(...cv.classes);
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
