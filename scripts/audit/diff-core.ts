// Core of the old-vs-new differential harness: tree loading, outcome capture, normalisation, leaf diffs.
import { mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export type Side = "old" | "new" | "old2" | "new2";

export interface Tree {
  readonly side: Side;
  readonly root: string;
  /** "." entry module, the union of every public export. */
  readonly idx: Record<string, any>;
  readonly entries: Record<string, Record<string, any>>;
  /** Import any file of the tree by repo-relative path (internal modules, test helpers). */
  readonly mod: (rel: string) => Promise<Record<string, any>>;
}

export interface RunCtx {
  readonly side: Side;
  /** A fresh empty directory unique to this case and side. */
  readonly work: () => string;
}

export interface Case {
  readonly exp: string;
  readonly label: string;
  /** JSON-able description of the input, printed for repros. */
  readonly input: unknown;
  readonly run: (t: Tree, ctx: RunCtx) => unknown | Promise<unknown>;
  /** Rebuild the case from a smaller input (enables shrinking). */
  readonly remake?: (input: any) => Case;
  readonly tags?: Readonly<Record<string, unknown>>;
  /** Run the old tree twice and treat old-vs-old disagreement as noise, not a difference. */
  readonly control?: boolean;
}

export type Outcome =
  | { readonly ok: true; readonly value: unknown; readonly logs: readonly string[] }
  | { readonly ok: false; readonly error: string; readonly logs: readonly string[] };

export interface LeafDiff {
  readonly path: string;
  readonly old: unknown;
  readonly new: unknown;
}

export interface Env {
  readonly rng: Rng;
  readonly seed: number;
  readonly scale: number;
  readonly root: string;
  readonly base: string;
  readonly runDir: string;
  readonly corpus?: string;
  readonly noBrowser: boolean;
  readonly noCli: boolean;
  readonly selfCheck: boolean;
}

export type Suite = (env: Env, trees: { readonly old: Tree; readonly new: Tree }) => Promise<Case[]> | Case[];

// ---------- seeded PRNG ----------
export class Rng {
  private s: number;
  constructor(seed: number) { this.s = seed >>> 0; }
  next(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(lo: number, hi: number): number { return lo + Math.floor(this.next() * (hi - lo + 1)); }
  bool(p = 0.5): boolean { return this.next() < p; }
  pick<T>(xs: readonly T[]): T { return xs[Math.floor(this.next() * xs.length)]!; }
  some<T>(xs: readonly T[], lo = 0, hi = xs.length): T[] {
    return this.shuffle(xs).slice(0, this.int(lo, Math.min(hi, xs.length)));
  }
  shuffle<T>(xs: readonly T[]): T[] {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(this.next() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; }
    return a;
  }
  fork(): Rng { return new Rng(Math.floor(this.next() * 2 ** 32)); }
}

// ---------- trees ----------
const ENTRY_FILES: Record<string, string> = {
  ".": "src/index.ts", "./ui": "src/ui.ts", "./primitives": "src/primitives.ts", "./elements": "src/elements.ts",
  "./theme": "src/theme.ts", "./vite": "src/vite-plugin.ts", "./esbuild": "src/esbuild-plugin.ts",
  "./oracle": "src/oracle-entry.ts", "./postcss": "src/postcss-plugin.ts", "./next": "src/next-plugin.ts",
};

/** Entry -> src file, derived from package.json `exports` (dist/x.js -> src/x.ts) and cross-checked with the table above. */
export function entryFiles(root: string): Record<string, string> {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { exports: Record<string, { import: string }> };
  const out: Record<string, string> = {};
  for (const [entry, spec] of Object.entries(pkg.exports)) {
    const derived = spec.import.replace(/^\.\/dist\//, "src/").replace(/\.js$/, ".ts");
    if (ENTRY_FILES[entry] !== derived) throw new Error(`entry ${entry}: package.json says ${derived}, harness expects ${ENTRY_FILES[entry]}`);
    out[entry] = derived;
  }
  return out;
}

export async function loadTree(root: string, side: Side): Promise<Tree> {
  const files = entryFiles(root);
  const entries: Record<string, Record<string, any>> = {};
  for (const [entry, file] of Object.entries(files)) entries[entry] = { ...(await import(join(root, file))) };
  return { side, root, idx: entries["."]!, entries, mod: async (rel) => import(join(root, rel)) };
}

/** Every `entry:name` pair of the public surface of a tree. */
export function surfaceOf(t: Tree): { entry: string; name: string; type: string }[] {
  const out: { entry: string; name: string; type: string }[] = [];
  for (const [entry, mod] of Object.entries(t.entries)) {
    for (const name of Object.keys(mod).sort()) out.push({ entry, name, type: typeof mod[name] });
  }
  return out;
}

// ---------- normalisation ----------
export interface NormCtx { readonly roots: readonly [string, string][] }
let NORM: NormCtx = { roots: [] };
export function setNormRoots(roots: [string, string][]): void {
  NORM = { roots: [...roots].sort((a, b) => b[0].length - a[0].length) };
}

const VOLATILE_KEYS = new Set(["durationMs", "waitedMs", "elapsedMs"]);

export function normString(s: string): string {
  let out = s;
  for (const [from, to] of NORM.roots) if (from) out = out.split(from).join(to);
  return out.replace(/<WORK>\/c\d+\/(?:old2?|new)-\d+/g, "<WORK>/case");
}

export function normalize(v: unknown, seen = new WeakSet<object>(), depth = 0): unknown {
  if (depth > 60) return "<deep>";
  if (v === undefined) return "<undefined>";
  if (v === null || typeof v === "boolean") return v;
  if (typeof v === "number") {
    if (Number.isNaN(v)) return "<NaN>";
    if (!Number.isFinite(v)) return v > 0 ? "<Infinity>" : "<-Infinity>";
    return Object.is(v, -0) ? 0 : v;
  }
  if (typeof v === "bigint") return `<bigint ${v}>`;
  if (typeof v === "string") return normString(v);
  if (typeof v === "symbol") return `<symbol ${String(v.description)}>`;
  if (typeof v === "function") return `<fn ${v.name || "anonymous"}/${v.length}>`;
  if (typeof v !== "object") return String(v);
  if (seen.has(v)) return "<cycle>";
  seen.add(v);
  try {
    if (v instanceof Uint8Array) return `<bytes ${Buffer.from(v).toString("base64")}>`;
    if (v instanceof Error) return { $error: normString(v.message) };
    if (v instanceof Map) return { $map: [...v.entries()].map(([k, x]) => [normalize(k, seen, depth + 1), normalize(x, seen, depth + 1)]) };
    if (v instanceof Set) return { $set: [...v].map((x) => normalize(x, seen, depth + 1)) };
    if (v instanceof RegExp) return `<re ${v.source}/${v.flags}>`;
    if (Array.isArray(v)) return v.map((x) => normalize(x, seen, depth + 1));
    const out: Record<string, unknown> = {};
    const proto = Object.getPrototypeOf(v);
    if (proto && proto !== Object.prototype && proto.constructor?.name) out.$class = proto.constructor.name;
    for (const k of Object.keys(v)) {
      if (VOLATILE_KEYS.has(k)) continue;
      out[normString(k)] = normalize((v as Record<string, unknown>)[k], seen, depth + 1);
    }
    return out;
  } finally {
    seen.delete(v);
  }
}

// ---------- capture ----------
export async function capture(fn: () => unknown): Promise<Outcome> {
  const logs: string[] = [];
  const orig = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  const grab = (kind: string) => (...a: unknown[]) => { logs.push(normString(`${kind}: ${a.map((x) => (typeof x === "string" ? x : safeJson(x))).join(" ")}`)); };
  console.log = grab("log"); console.warn = grab("warn"); console.error = grab("error"); console.info = grab("info");
  try {
    const value = await fn();
    return { ok: true, value: normalize(value), logs };
  } catch (e) {
    // Engine TypeErrors quote the failing source expression; local renames change that text, not the failure.
    const msg = normString(e instanceof Error ? e.message : String(e)).replace(/\(evaluating '[^']*'\)/g, "(evaluating <expr>)");
    return { ok: false, error: msg, logs };
  } finally {
    Object.assign(console, orig);
  }
}

function safeJson(x: unknown): string {
  try { return JSON.stringify(normalize(x)); } catch { return String(x); }
}

// ---------- diff ----------
export function leafDiffs(a: unknown, b: unknown, path = "$", out: LeafDiff[] = [], limit = 400): LeafDiff[] {
  if (out.length >= limit) return out;
  if (a === b) return out;
  const isObj = (x: unknown) => typeof x === "object" && x !== null;
  if (Array.isArray(a) && Array.isArray(b)) {
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) {
      if (i >= a.length) out.push({ path: `${path}[${i}]`, old: "<absent>", new: b[i] });
      else if (i >= b.length) out.push({ path: `${path}[${i}]`, old: a[i], new: "<absent>" });
      else leafDiffs(a[i], b[i], `${path}[${i}]`, out, limit);
    }
    return out;
  }
  if (isObj(a) && isObj(b) && !Array.isArray(a) && !Array.isArray(b)) {
    const A = a as Record<string, unknown>, B = b as Record<string, unknown>;
    for (const k of new Set([...Object.keys(A), ...Object.keys(B)])) {
      const p = `${path}.${k}`;
      if (!(k in A)) out.push({ path: p, old: "<absent>", new: B[k] });
      else if (!(k in B)) out.push({ path: p, old: A[k], new: "<absent>" });
      else leafDiffs(A[k], B[k], p, out, limit);
    }
    const ka = Object.keys(A).filter((k) => k in B), kb = Object.keys(B).filter((k) => k in A);
    if (out.length === 0 && ka.join("\0") !== kb.join("\0")) out.push({ path: `${path}.<keyorder>`, old: ka, new: kb });
    return out;
  }
  out.push({ path, old: a, new: b });
  return out;
}

export function outcomeDiffs(o: Outcome, n: Outcome): LeafDiff[] {
  if (o.ok && n.ok) {
    const d = leafDiffs(o.value, n.value, "$");
    const l = leafDiffs(o.logs, n.logs, "$logs");
    return [...d, ...l];
  }
  if (!o.ok && !n.ok) {
    const out: LeafDiff[] = [];
    if (o.error !== n.error) out.push({ path: "$throw", old: o.error, new: n.error });
    return [...out, ...leafDiffs(o.logs, n.logs, "$logs")];
  }
  return [{ path: "$outcome", old: o.ok ? { returned: o.value } : { threw: o.error }, new: n.ok ? { returned: n.value } : { threw: n.error } }];
}

/** A stable shape for a diff: array indices collapsed, so one cause maps to one class. */
export function diffShape(d: LeafDiff): string {
  return d.path.replace(/\[\d+\]/g, "[]").replace(/\.(k-|--|\.)[^.\[]*/g, ".*");
}

// ---------- contracts and hash pairing ----------
/** old contractHash -> new contractHash, for contracts both trees compiled from the same source. */
export const HASH_PAIRS = new Map<string, string>();
/** old text -> new text of an embedded runtime script whose source text is expected to differ.
 * The script itself is compared for syntax here and for behavior in the browser suite. */
export const SCRIPT_PAIRS: [string, string][] = [];
/** Functions of the new tree a predicate may call to check that a new value agrees with the new tree's own
 * output for a canonical spelling of the same input. differential.ts fills it in. */
export const ORACLE: { parseNew?: (css: string) => unknown; sortOld?: (classes: string) => string; sortNew?: (classes: string) => string } = {};
const CONTRACT_CACHE = new Map<string, Promise<any>>();
const HASH_BY_SPEC = new Map<string, { old?: string; new?: string }>();

export interface Sources { readonly designMd?: string; readonly themeCss?: string; readonly input?: unknown; readonly paths?: Record<string, string> }

/** Compile a contract in tree `t` from in-memory sources (cached per tree and spec). */
export function contractFor(t: Tree, spec: Sources, specKey?: string): Promise<any> {
  const key = specKey ?? JSON.stringify(spec);
  const ck = `${t.root}\0${key}`;
  let p: Promise<any> | undefined = CONTRACT_CACHE.get(ck);
  if (!p) {
    const compiled: Promise<any> = t.idx.parseContractBoundary({
      ...(spec.designMd !== undefined ? { designMdContent: spec.designMd } : {}),
      ...(spec.themeCss !== undefined ? { themeCssContent: spec.themeCss } : {}),
      ...(spec.input !== undefined ? { contractInput: structuredClone(spec.input) } : {}),
      ...(spec.paths ?? {}),
    });
    CONTRACT_CACHE.set(ck, compiled);
    p = compiled;
  }
  return p.then((c: any) => { pairHash(key, t.side, c.contractHash); return c; });
}

export function pairHash(key: string, side: Side, hash: string): void {
  const rec = HASH_BY_SPEC.get(key) ?? {};
  if (side === "new") rec.new = hash; else rec.old = hash;
  HASH_BY_SPEC.set(key, rec);
  if (rec.old && rec.new && rec.old !== rec.new) HASH_PAIRS.set(rec.old, rec.new);
}

/** A coarse description of how two values differ, to split unexplained classes by cause. */
export function diffNature(d: LeafDiff): string {
  const a = d.old, b = d.new;
  if (typeof a === "string" && typeof b === "string") {
    if (/\.code$/.test(d.path)) {
      // source rewrites: what happened to the first differing line
      const A = a.split("\n"), B = b.split("\n");
      if (A.length !== B.length) return "code-line-count";
      let i = 0;
      while (A[i] === B[i]) i++;
      const toks = (l: string) => l.trim().split(/\s+/).sort().join(" ");
      if (toks(A[i]!) !== toks(B[i]!)) return "code-tokens";
      return A[i]!.replace(/\s+/g, " ") === B[i]!.replace(/\s+/g, " ") ? "code-whitespace" : "code-order";
    }
    const ws = (x: string) => x.replace(/>\s+</g, "><").replace(/\s+/g, " ").trim();
    if (ws(a) === ws(b)) return "whitespace-only";
    const lines = (x: string) => x.split("\n").map((l) => l.trim().replace(/;$/, "")).sort().join("\n");
    if (lines(a) === lines(b)) return "line-reorder";
    const decl = (x: string) => x.split(/[;{}\n]/).map((l) => l.trim()).filter(Boolean).sort().join("\n");
    if (decl(a) === decl(b)) return "declaration-reorder";
    return "text";
  }
  if (typeof a === "number" && typeof b === "number") return "number";
  if (a === "<absent>" || b === "<absent>") return a === "<absent>" ? "added" : "removed";
  return typeof a === typeof b ? "value" : "kind";
}

// ---------- scratch ----------
export function scratchDir(arg: string | undefined): string {
  const dir = resolve(arg ?? process.env.KIKU_DIFF_SCRATCH ?? join(tmpdir(), "kiku-differential"));
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** For two long strings, the window around their first difference (what a reader needs to see). */
export function diffWindow(a: unknown, b: unknown, ctx = 70): [string, string] | null {
  if (typeof a !== "string" || typeof b !== "string" || (a.length < 200 && b.length < 200)) return null;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let ea = a.length, eb = b.length;
  while (ea > i && eb > i && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const s = Math.max(0, i - ctx);
  const cut = (x: string, e: number) => JSON.stringify(`${s > 0 ? "…" : ""}${x.slice(s, Math.min(e + ctx, s + 2 * ctx + 240))}${e + ctx < x.length ? "…" : ""}`).replace(/\u2028/g, "\\u2028");
  return [`@${i}/${a.length} ${cut(a, ea)}`, `@${i}/${b.length} ${cut(b, eb)}`];
}

export function short(v: unknown, n = 160): string {
  // strings with control characters are JSON-quoted, so a lone \r cannot overwrite the terminal line
  const raw = typeof v === "string" ? (/[\x00-\x08\x0b-\x1f]/.test(v) ? JSON.stringify(v) : v) : JSON.stringify(v);
  if (raw === undefined) return String(v);
  const s = raw.replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029").replace(/\uFEFF/g, "\\uFEFF");
  return s.length > n ? `${s.slice(0, n)}…(${s.length})` : s;
}
