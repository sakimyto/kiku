import type { KikuOracleReport } from "./types.ts";

export interface ActionDetail {
  readonly action: string;
  readonly target: string;
  readonly viewport: string;
  readonly context?: string;
}

// The compact MCP client can revisit an older snapshot after other visits to
// this URL. Keep the evidence on the actual report, outside its wire payload.
export const reportChecks = new WeakMap<KikuOracleReport, {
  scope: string;
  failed: readonly string[];
  observed: ReadonlyMap<string, boolean>;
  actions: ReadonlyMap<string, ActionDetail>;
  omitted: ReadonlySet<string>;
}>();

export function incompleteRecheck(required: readonly string[] | undefined, observed: ReadonlyMap<string, boolean>) {
  const missing = required?.find(key => !observed.has(key));
  if (missing?.startsWith("contrast:")) return "contrast-recheck-incomplete";
  if (missing?.startsWith("focus:")) return "focus-recheck-incomplete";
  if (missing) return missing.startsWith("overlay:") ? "overlay-recheck-incomplete" : "modal-recheck-incomplete";
}

export function violationDelta(previous: readonly string[], current: readonly string[]) {
  const before = new Set(previous);
  const after = new Set(current);
  return {
    fixed: previous.filter(id => !after.has(id)),
    remaining: current.filter(id => before.has(id)),
    newlyIntroduced: current.filter(id => !before.has(id)),
  };
}
