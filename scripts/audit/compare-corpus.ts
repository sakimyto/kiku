// Old-vs-new on a real TSX corpus: are the outputs the same, and how much faster is it?
// usage: bun run scripts/audit/compare-corpus.ts <baseline checkout> <corpus dir> [--runs 7] [--limit N]
//
// Both trees run in one process and alternate (old, new, old, new ...) so drift hits both sides.
// Every timed call's result is compared, so a fast answer that is a different answer is reported.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const [baseArg, corpusArg] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const flag = (name: string, def: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? Number(process.argv[i + 1]) : def;
};
if (!baseArg || !corpusArg) {
  console.error("usage: compare-corpus.ts <baseline checkout> <corpus dir> [--runs 7] [--limit N]");
  process.exit(2);
}
const RUNS = flag("runs", 7);
const LIMIT = flag("limit", Infinity);
const ROOT = resolve(import.meta.dir, "../..");
const BASE = resolve(baseArg);
const CORPUS = resolve(corpusArg);

function collect(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".") || name === "dist" || name === "build") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) collect(full, out);
    else if (/\.(tsx|jsx)$/.test(name)) out.push(full);
  }
  return out;
}

const files = collect(CORPUS).sort().slice(0, LIMIT);
const sources = files.map((f) => readFileSync(f, "utf8"));
const bytes = sources.reduce((n, s) => n + s.length, 0);

async function load(tree: string) {
  const [contractMod, compiler, staticCheck, fmt] = await Promise.all([
    import(join(tree, "src/contract.ts")),
    import(join(tree, "src/compiler.ts")),
    import(join(tree, "src/static-check.ts")),
    import(join(tree, "src/format-classes.ts")),
  ]);
  const contract = await contractMod.parseContractBoundary({
    designMdPath: join(tree, "fixtures/DESIGN.md"),
    themeCssPath: join(tree, "fixtures/theme.css"),
    contractPath: join(tree, "fixtures/kiku.contract.ts"),
  });
  return { contract, compiler, staticCheck, fmt };
}

const oldT = await load(BASE);
const newT = await load(ROOT);
type Tree = typeof oldT;

const inMemoryFiles = new Map(files.map((f, i) => [f, sources[i]!]));
const work: Record<string, (t: Tree) => unknown> = {
  formatSourceClasses: (t) => files.map((f, i) => t.fmt.formatSourceClasses(sources[i]!, f)),
  transformSource: (t) => files.map((f, i) => t.compiler.transformSource(sources[i]!, f, t.contract, { cwd: CORPUS })),
  runStaticCheck: (t) => {
    const res = t.staticCheck.runStaticCheck({ contract: t.contract, files, cwd: CORPUS, inMemoryFiles });
    return { diagnostics: res.diagnostics, checkedFiles: res.checkedFiles };
  },
};

const stable = (v: unknown) =>
  JSON.stringify(v, (k, val) => (k === "durationMs" || k === "contractHash" ? undefined : val));
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

const report: Record<string, unknown> = { corpus: CORPUS, files: files.length, bytes, runs: RUNS };

// How often the hand-written scanner gives up and the TypeScript AST path runs instead.
const scanner = await import(join(ROOT, "src/jsx-scanner.ts")).catch(() => null);
if (scanner?.scanFastJsx) {
  const fellBack = files.filter((_, i) => scanner.scanFastJsx(sources[i]!) === null);
  report.scannerFallback = { files: fellBack.length, share: Number((fellBack.length / files.length).toFixed(3)) };
}

for (const [name, fn] of Object.entries(work)) {
  const oldMs: number[] = [];
  const newMs: number[] = [];
  let oldOut = "";
  let newOut = "";
  for (let i = 0; i < RUNS; i++) {
    let t0 = performance.now();
    const a = fn(oldT);
    oldMs.push(performance.now() - t0);
    t0 = performance.now();
    const b = fn(newT);
    newMs.push(performance.now() - t0);
    oldOut = stable(a);
    newOut = stable(b);
  }
  const perFileDiffs: string[] = [];
  if (oldOut !== newOut) {
    const a = JSON.parse(oldOut);
    const b = JSON.parse(newOut);
    if (Array.isArray(a)) {
      files.forEach((f, i) => {
        if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) perFileDiffs.push(f.slice(CORPUS.length + 1));
      });
    } else {
      const key = (d: { file: string; line: number; column?: number; code: string }) => `${d.file}:${d.line}:${d.column ?? 0} ${d.code}`;
      const A = new Set<string>(a.diagnostics.map(key));
      const B = new Set<string>(b.diagnostics.map(key));
      for (const k of A) if (!B.has(k)) perFileDiffs.push(`only old: ${k}`);
      for (const k of B) if (!A.has(k)) perFileDiffs.push(`only new: ${k}`);
      if (perFileDiffs.length === 0) perFileDiffs.push("same diagnostic keys, different payload");
    }
  }
  report[name] = {
    identical: oldOut === newOut,
    differing: perFileDiffs.length,
    sample: perFileDiffs.slice(0, 12),
    oldMs: { median: Number(median(oldMs).toFixed(2)), min: Number(Math.min(...oldMs).toFixed(2)), max: Number(Math.max(...oldMs).toFixed(2)), first: Number(oldMs[0]!.toFixed(2)) },
    newMs: { median: Number(median(newMs).toFixed(2)), min: Number(Math.min(...newMs).toFixed(2)), max: Number(Math.max(...newMs).toFixed(2)), first: Number(newMs[0]!.toFixed(2)) },
    speedupMedian: Number((median(oldMs) / median(newMs)).toFixed(1)),
    speedupFirstRun: Number((oldMs[0]! / newMs[0]!).toFixed(1)),
  };
}

console.log(JSON.stringify(report, null, 2));
process.exit(Object.values(report).some((v) => typeof v === "object" && v !== null && (v as { identical?: boolean }).identical === false) ? 1 : 0);
