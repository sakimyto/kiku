import { stockRoleDefaults } from "./role-defaults.ts";
import type { CompiledContract, ContractInput, RoleRecipe } from "./types.ts";

export type VariantMap = Readonly<Record<string, string | undefined>>;

/** Augmentable interface populated by `kiku typegen` (.kiku/kiku.d.ts). */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface KikuContractRegistry {}

type RegisteredRoles = KikuContractRegistry extends { roles: infer R }
  ? keyof R extends never
    ? never
    : R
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

type LayoutClass = string | false | null | undefined;
type LookupDefaults = { readonly defaultVariants: VariantMap }
  | { readonly defaultsByRole: Readonly<Record<string, VariantMap>> };

/** Closed-set lookup helper also used by the compiler for dynamic calls. */
export function __kikuLookup(
  role: string,
  variants: VariantMap = {},
  ...args: [LookupDefaults, ...LayoutClass[]] | LayoutClass[]
): string {
  const first = args[0];
  const options = first && typeof first === "object" ? first : undefined;
  const defaults = options && ("defaultVariants" in options
    ? options.defaultVariants
    : own(options.defaultsByRole, role) ?? stockRoleDefaults(role));
  const merged = new Map(Object.entries(defaults ?? {}));
  for (const [key, value] of Object.entries(variants)) {
    if (value !== undefined) merged.set(key, value);
  }
  const out = [`k-${role}`];
  for (const [key, value] of merged) {
    if (value) out.push(`k-${role}--${key}-${value}`);
  }
  for (let i = options ? 1 : 0; i < args.length; i++) {
    const extra = args[i];
    if (extra) out.push(extra as string);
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
      ? keyof RegisteredRoles[R] extends never
        ? Record<string, never>
        : { [K in keyof RegisteredRoles[R]]?: RegisteredRoles[R][K] }
      : VariantMap,
  ...layoutClasses: (string | false | null | undefined)[]
): string {
  return __kikuLookup(role, variants as VariantMap, { defaultVariants: stockRoleDefaults(role) ?? {} }, ...layoutClasses);
}

/** Resolve browser-safe object inheritance with the compiler's parent-then-child role precedence. */
function collectRoleDefaults(contract: ContractInput, roles: Map<string, VariantMap>, active: Set<ContractInput>) {
  if (active.has(contract)) throw new Error("Cyclic contract extends detected");
  active.add(contract);
  const parents = Array.isArray(contract.extends) ? contract.extends : [contract.extends];
  for (const parent of parents) {
    if (typeof parent === "string") {
      throw new Error("createKiku requires object extends. Pass a compiled contract or import the parent contract as an object.");
    }
    if (parent) collectRoleDefaults(parent, roles, active);
  }
  for (const [name, recipe] of Object.entries(contract.roles ?? {})) {
    roles.set(name, recipe.defaultVariants ?? {});
  }
  active.delete(contract);
}

/** Create a typed helper using explicit contract defaults, without global registration. */
export function createKiku<const T extends Pick<ContractInput, "roles" | "extends">>(contract?: T) {
  type Roles = T["roles"] extends Readonly<Record<string, RoleRecipe>> ? T["roles"] : never;
  const roleDefaults = new Map<string, VariantMap>();
  if (contract) collectRoleDefaults(contract, roleDefaults, new Set());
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
    return __kikuLookup(role, variants as VariantMap, {
      defaultVariants: roleDefaults.get(role) ?? stockRoleDefaults(role) ?? {},
    }, ...layoutClasses);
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
