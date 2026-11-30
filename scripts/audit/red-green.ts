// Red/green proof for every fixed bug: each bug's property must fail (as a property violation) on the
// pre-fix tree and pass on the current tree.
// usage: bun run scripts/audit/red-green.ts [--work <dir>] [--only BUG-07,BUG-08] [--src-override <sha>=<dir>]
//
// Historical trees are exported with `git archive <sha> src package.json` into <work>/<sha> and get a
// node_modules symlink to this repo's. Runs one `bun test` per tree with KIKU_SRC pointing at that tree
// and reads the per-test JSON records the harness writes (scripts/audit/pbt-harness.ts).
// Exit 1 when any row lacks a valid red or a green.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BUGS, NOT_REPRODUCIBLE } from "./bugs.ts";
import type { RunRecord } from "./pbt-harness.ts";

const ROOT = resolve(import.meta.dir, "../..");
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const WORK = resolve(arg("work") ?? join(tmpdir(), "kiku-red-green"));
const ONLY = arg("only")?.split(",");
const OVERRIDES = new Map(
  (arg("src-override") ?? "").split(",").filter(Boolean).map((kv) => kv.split("=") as [string, string])
);
const CURRENT = "current";
mkdirSync(WORK, { recursive: true });

const bugs = BUGS.filter((b) => !ONLY || ONLY.includes(b.id));
if (bugs.length === 0) {
  console.error("no bugs selected");
  process.exit(2);
}

function treeSrc(sha: string): string {
  if (sha === CURRENT) return join(ROOT, "src");
  const override = OVERRIDES.get(sha);
  if (override) return resolve(override);
  const dir = join(WORK, sha);
  if (!existsSync(join(dir, "src", "index.ts"))) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const archive = spawnSync("git", ["archive", sha, "src", "package.json"], { cwd: ROOT, maxBuffer: 1 << 28 });
    if (archive.status !== 0) throw new Error(`git archive ${sha} failed: ${archive.stderr}`);
    const tar = spawnSync("tar", ["-x", "-C", dir], { input: archive.stdout });
    if (tar.status !== 0) throw new Error(`tar for ${sha} failed: ${tar.stderr}`);
  }
  if (!existsSync(join(dir, "node_modules"))) symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
  return join(dir, "src");
}

interface TreeRun {
  records: Map<string, RunRecord>;
  stderrTail: string;
}

function runTree(sha: string, ids: string[]): TreeRun {
  const src = treeSrc(sha);
  const report = join(WORK, `report-${sha}.jsonl`);
  rmSync(report, { force: true });
  const filter = `^(${ids.map((id) => id.replace("-", "\\-")).join("|")}): `;
  const res = spawnSync("bun", ["test", "tests/bug-regressions.test.ts", "-t", filter, "--timeout", "120000"], {
    cwd: ROOT,
    env: { ...process.env, KIKU_SRC: src, KIKU_PBT_REPORT: report },
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });
  const records = new Map<string, RunRecord>();
  if (existsSync(report)) {
    for (const line of readFileSync(report, "utf8").split("\n").filter(Boolean)) {
      const rec = JSON.parse(line) as RunRecord;
      records.set(rec.id, rec);
    }
  }
  const out = `${res.stdout ?? ""}${res.stderr ?? ""}`;
  return { records, stderrTail: out.split("\n").filter((l) => /error|Error/.test(l)).slice(0, 3).join(" | ").slice(0, 200) };
}

const byTree = new Map<string, string[]>();
for (const b of bugs) byTree.set(b.preFix, [...(byTree.get(b.preFix) ?? []), b.id]);
byTree.set(CURRENT, bugs.map((b) => b.id));

const runs = new Map<string, TreeRun>();
for (const [sha, ids] of byTree) {
  process.stderr.write(`running ${ids.length} properties on ${sha}...\n`);
  runs.set(sha, runTree(sha, ids));
}

function label(rec: RunRecord | undefined, tree: TreeRun): string {
  if (!rec) return `not-run (${tree.stderrTail || "no record"})`;
  return rec.status;
}

const rows: string[] = [];
let bad = 0;
rows.push("| bug | fix | pre-fix tree | export | valid red | green | pre-fix counterexample / reason |");
rows.push("|---|---|---|---|---|---|---|");
for (const b of bugs) {
  const pre = runs.get(b.preFix)!;
  const cur = runs.get(CURRENT)!;
  const preRec = pre.records.get(b.id);
  const curRec = cur.records.get(b.id);
  const red = preRec?.status === "violation";
  const green = curRec?.status === "pass";
  if (!red || !green) bad++;
  const redCell = red ? "yes" : `no: ${label(preRec, pre)}`;
  const greenCell = green
    ? b.live ? `yes this run, but LIVE: ${b.live}` : "yes"
    : `no${b.live ? " (LIVE BUG)" : ""}: ${label(curRec, cur)}${curRec?.counterexample ? ` ${curRec.counterexample}` : ""}`;
  const why = red ? `${preRec!.counterexample ?? ""} -- ${(preRec!.message ?? "").slice(0, 90)}` : preRec?.message ?? "";
  const tree = b.treeNote ? `${b.preFix} (${b.treeNote})` : b.preFix;
  rows.push(`| ${b.id} | ${b.fix} | ${tree} | ${b.export} | ${redCell} | ${greenCell} | ${why.replaceAll("|", "\\|")} |`);
}
for (const n of NOT_REPRODUCIBLE.filter((n) => !ONLY || ONLY.includes(n.id))) {
  rows.push(`| ${n.id} | ${n.fix} | ${n.preFix} | - | not reproducible | - | ${n.claim}: ${n.tried} |`);
}
const table = rows.join("\n");
writeFileSync(join(WORK, "red-green.md"), table + "\n");
console.log(table);
console.log(`\n${bugs.length - bad}/${bugs.length} rows valid-red and green; table written to ${join(WORK, "red-green.md")}`);
process.exit(bad === 0 ? 0 : 1);
