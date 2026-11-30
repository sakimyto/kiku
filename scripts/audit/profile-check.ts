// Where does `kiku check` spend its time on a real TSX corpus?
// usage: bun run scripts/audit/profile-check.ts <corpus dir> [--runs 9]
//
// Splits one in-process static check into the TypeScript parse it cannot avoid and everything kiku does on top,
// then times the CLI as a subprocess so process start and module load are counted too.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { transformSource } from "../../src/compiler.ts";
import { parseContractBoundary } from "../../src/contract.ts";
import { formatSourceClasses } from "../../src/format-classes.ts";
import { runStaticCheck } from "../../src/static-check.ts";

const ROOT = resolve(import.meta.dir, "../..");
const corpusArg = process.argv.slice(2).find((a) => !a.startsWith("--"));
if (!corpusArg) {
  console.error("usage: profile-check.ts <corpus dir> [--runs 9]");
  process.exit(2);
}
const CORPUS = resolve(corpusArg);
const runsAt = process.argv.indexOf("--runs");
const RUNS = runsAt >= 0 ? Number(process.argv[runsAt + 1]) : 9;

function collect(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".") || name === "dist" || name === "build") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) collect(full, out);
    else if (/\.(tsx|jsx)$/.test(name)) out.push(full);
  }
  return out;
}

const files = collect(CORPUS).sort();
const sources = files.map((f) => readFileSync(f, "utf8"));
const inMemoryFiles = new Map(files.map((f, i) => [f, sources[i]!]));
const contract = await parseContractBoundary({
  designMdPath: join(ROOT, "fixtures/DESIGN.md"),
  themeCssPath: join(ROOT, "fixtures/theme.css"),
  contractPath: join(ROOT, "fixtures/kiku.contract.ts"),
});

function time(fn: () => unknown) {
  const ms: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    fn();
    ms.push(performance.now() - t0);
  }
  ms.sort((a, b) => a - b);
  return { median: Number(ms[Math.floor(ms.length / 2)]!.toFixed(1)), min: Number(ms[0]!.toFixed(1)), max: Number(ms[ms.length - 1]!.toFixed(1)) };
}

const parseOnly = time(() => {
  for (let i = 0; i < files.length; i++) ts.createSourceFile(files[i]!, sources[i]!, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
});
let diagnostics = 0;
const check = time(() => {
  diagnostics = runStaticCheck({ contract, files, cwd: CORPUS, inMemoryFiles }).diagnostics.length;
});
const transform = time(() => {
  for (let i = 0; i < files.length; i++) transformSource(sources[i]!, files[i]!, contract, { cwd: CORPUS });
});
const format = time(() => {
  for (let i = 0; i < files.length; i++) formatSourceClasses(sources[i]!, files[i]!);
});
const readFiles = time(() => {
  for (const f of files) readFileSync(f, "utf8");
});

function cli(args: string[]) {
  const ms: number[] = [];
  let status: number | null = null;
  for (let i = 0; i < Math.min(RUNS, 5); i++) {
    const t0 = performance.now();
    const res = spawnSync(process.execPath, [join(ROOT, "src/cli.ts"), ...args], { cwd: ROOT, encoding: "utf8" });
    ms.push(performance.now() - t0);
    status = res.status;
  }
  ms.sort((a, b) => a - b);
  return { median: Number(ms[Math.floor(ms.length / 2)]!.toFixed(1)), min: Number(ms[0]!.toFixed(1)), max: Number(ms[ms.length - 1]!.toFixed(1)), exit: status };
}

const share = (part: number, whole: number) => `${((100 * part) / whole).toFixed(0)}%`;
console.log(
  JSON.stringify(
    {
      corpus: CORPUS,
      files: files.length,
      bytes: sources.reduce((n, s) => n + s.length, 0),
      runs: RUNS,
      diagnostics,
      inProcessMs: { readFiles, typescriptParseOnly: parseOnly, runStaticCheck: check, transformSource: transform, formatSourceClasses: format },
      parseShare: { ofStaticCheck: share(parseOnly.median, check.median), ofTransform: share(parseOnly.median, transform.median) },
      cliMs: {
        help: cli(["--help"]),
        checkFixtureFile: cli(["check", "fixtures/clean-app/CleanPage.tsx", "--contract", "fixtures/kiku.contract.ts"]),
      },
    },
    null,
    2,
  ),
);
