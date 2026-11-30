// Property-based test harness for tests/bug-regressions.test.ts. No dependencies.
//
// Classification is done here, not by parsing bun output:
//   - check() / mustNotThrow() throw Violation: the property is false for this input.
//   - any other throw escaping a predicate is a crash (API drift, fixture error, browser failure).
//   - need() throws MissingExport when the tree under test lacks an export.
// bugTest() writes one JSON line per run to $KIKU_PBT_REPORT, so a test.failing row is recorded as
// a violation even though bun counts it as passing.
import { appendFileSync } from "node:fs";
import { test } from "bun:test";
import { BUGS } from "./bugs.ts";

export class Violation extends Error {
  override name = "Violation";
}
export class MissingExport extends Error {
  override name = "MissingExport";
}
export class PropertyFailure extends Error {
  override name = "PropertyFailure";
  constructor(
    readonly counterexample: unknown,
    readonly cause: string,
    readonly run: number,
    readonly shrunk: boolean
  ) {
    super(`property failed on run ${run} (${shrunk ? "shrunk" : "unshrunk"}): ${show(counterexample)}\ncause: ${cause}`);
  }
}
export class Crash extends Error {
  override name = "Crash";
}

export function check(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Violation(msg);
}

/** A control proves the fixture is meaningful on this tree; its failure is a crash, never a red. */
export function control(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`control failed: ${msg}`);
}

/** The bug is a throw: convert a throw of the call under test into a violation. */
export async function mustNotThrow<T>(what: string, fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw new Violation(`${what} threw: ${errMsg(err)}`);
  }
}

export function need<T>(mod: Record<string, unknown>, name: string): T {
  const v = mod[name];
  if (v === undefined) throw new MissingExport(`export ${name} is missing in the tree under test`);
  return v as T;
}

export class Rng {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0 || 1;
  }
  next(): number {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x >>> 0;
    return this.state / 0x100000000;
  }
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }
  float(min: number, max: number): number {
    return min + this.next() * (max - min);
  }
  pick<T>(items: readonly T[]): T {
    return items[this.int(0, items.length - 1)]!;
  }
  bool(p = 0.5): boolean {
    return this.next() < p;
  }
  shuffle<T>(items: readonly T[]): T[] {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  }
  ident(min = 2, max = 8, alphabet = "abcdefghijklmnopqrstuvwxyz"): string {
    let s = "";
    const n = this.int(min, max);
    for (let i = 0; i < n; i++) s += alphabet[this.int(0, alphabet.length - 1)];
    return s;
  }
  hex(): string {
    return "#" + [0, 0, 0].map(() => this.int(0, 255).toString(16).padStart(2, "0")).join("");
  }
}

export interface Arb<T> {
  gen: (rng: Rng) => T;
  shrink?: (val: T) => T[];
}

type Outcome = { kind: "pass" } | { kind: "violation"; message: string } | { kind: "crash"; error: unknown };

async function attempt<T>(pred: (v: T) => unknown, sample: T): Promise<Outcome> {
  try {
    const res = await pred(sample);
    return res === false ? { kind: "violation", message: "predicate returned false" } : { kind: "pass" };
  } catch (err) {
    return err instanceof Violation ? { kind: "violation", message: err.message } : { kind: "crash", error: err };
  }
}

export async function forAll<T>(
  arb: Arb<T>,
  pred: (v: T) => unknown,
  opts: { runs: number; seed: number; maxShrinks?: number }
): Promise<void> {
  const rng = new Rng(opts.seed);
  for (let i = 0; i < opts.runs; i++) {
    const sample = arb.gen(rng);
    const out = await attempt(pred, sample);
    if (out.kind === "pass") continue;
    if (out.kind === "crash") {
      if (out.error instanceof MissingExport) throw out.error;
      throw new Crash(`crash on run ${i + 1} with ${show(sample)}: ${errMsg(out.error)}`);
    }
    let minimal = sample;
    let cause = out.message;
    let shrunk = false;
    let budget = opts.maxShrinks ?? 200;
    let improved = Boolean(arb.shrink);
    while (improved && budget > 0) {
      improved = false;
      for (const cand of arb.shrink!(minimal)) {
        if (budget-- <= 0) break;
        const c = await attempt(pred, cand);
        if (c.kind === "violation") {
          minimal = cand;
          cause = c.message;
          shrunk = true;
          improved = true;
          break;
        }
      }
    }
    throw new PropertyFailure(minimal, cause, i + 1, shrunk);
  }
}

// ---------------------------------------------------------------------------
// Shrinkers
// ---------------------------------------------------------------------------
export function shrinkArray<T>(xs: readonly T[], min = 1): T[][] {
  const out: T[][] = [];
  if (xs.length > min) {
    const half = xs.slice(0, Math.max(min, Math.floor(xs.length / 2)));
    if (half.length < xs.length) out.push(half);
    for (let i = 0; i < xs.length; i++) out.push([...xs.slice(0, i), ...xs.slice(i + 1)]);
  }
  return out;
}

export function shrinkString(s: string, min = 0): string[] {
  const out: string[] = [];
  for (let i = 0; i < s.length && s.length > min; i++) out.push(s.slice(0, i) + s.slice(i + 1));
  return out;
}

// ---------------------------------------------------------------------------
// Recording
// ---------------------------------------------------------------------------
export interface RunRecord {
  id: string;
  src: string;
  status: "pass" | "violation" | "crash" | "missing-export";
  counterexample?: string;
  message?: string;
}

export const SRC_UNDER_TEST = process.env.KIKU_SRC ?? "../src";

export function bugTest(
  id: string,
  body: () => Promise<void>,
  opts: { failing?: string; timeout?: number } = {}
): void {
  const meta = BUGS.find((b) => b.id === id);
  if (!meta) throw new Error(`${id} is not in scripts/audit/bugs.ts`);
  const run = opts.failing ? test.failing : test;
  run(
    `${id}: ${meta.property}`,
    async () => {
      let rec: RunRecord = { id, src: SRC_UNDER_TEST, status: "pass" };
      try {
        await body();
      } catch (err) {
        rec = classify(id, err);
        throw err;
      } finally {
        const path = process.env.KIKU_PBT_REPORT;
        if (path) appendFileSync(path, JSON.stringify(rec) + "\n");
      }
    },
    opts.timeout ?? 30_000
  );
}

function classify(id: string, err: unknown): RunRecord {
  const base = { id, src: SRC_UNDER_TEST };
  if (err instanceof PropertyFailure)
    return { ...base, status: "violation", counterexample: clip(show(err.counterexample)) + (err.shrunk ? "" : " (unshrunk)"), message: clip(err.cause) };
  if (err instanceof MissingExport) return { ...base, status: "missing-export", message: err.message };
  return { ...base, status: "crash", message: clip(errMsg(err)) };
}

function show(v: unknown): string {
  return typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v, (_k, x) => (x instanceof Set ? [...x] : x));
}
function errMsg(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}
function clip(s: string, n = 240): string {
  return s.length > n ? s.slice(0, n) + "..." : s;
}
