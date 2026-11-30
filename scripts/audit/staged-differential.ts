// Old-versus-new differential, one change at a time: each step compares two commits with only that step's
// change classes allowed to explain a difference, so one fix's predicate cannot hide another fix's damage.
// usage: bun run scripts/audit/staged-differential.ts --work <dir> [--corpus DIR] [--steps FILE] [--only-step N]
//
// Steps come from scripts/audit/staged-steps.json: { from, to, intended[], what }. Each commit is exported
// with `git archive` into <work>/<sha> and gets a node_modules symlink to this repo's. The harness of this
// checkout drives both trees (differential.ts <from> --new <to> --intended <ids> --no-browser).
// Exit 0 when every step reports no unexplained difference.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const workArg = arg("work");
if (!workArg) {
  console.error("usage: staged-differential.ts --work <dir> [--corpus DIR] [--steps FILE] [--only-step N]");
  process.exit(2);
}
const WORK = resolve(workArg);
const CORPUS = arg("corpus");
const ONLY_STEP = arg("only-step") ? Number(arg("only-step")) : undefined;

interface Step { readonly from: string; readonly to: string; readonly intended: readonly string[]; readonly what: string }
const steps: Step[] = JSON.parse(readFileSync(resolve(arg("steps") ?? join(import.meta.dir, "staged-steps.json")), "utf8"));
mkdirSync(WORK, { recursive: true });

function exportTree(sha: string): string {
  const dir = join(WORK, sha);
  if (!existsSync(join(dir, "src", "index.ts"))) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const archive = spawnSync("git", ["archive", sha], { cwd: ROOT, maxBuffer: 1 << 29 });
    if (archive.status !== 0) throw new Error(`git archive ${sha} failed: ${archive.stderr}`);
    const tar = spawnSync("tar", ["-x", "-C", dir], { input: archive.stdout });
    if (tar.status !== 0) throw new Error(`tar for ${sha} failed: ${tar.stderr}`);
  }
  if (!existsSync(join(dir, "node_modules"))) symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
  return dir;
}

let failed = 0;
steps.forEach((step, i) => {
  if (ONLY_STEP !== undefined && ONLY_STEP !== i + 1) return;
  const from = exportTree(step.from), to = exportTree(step.to);
  const args = [
    "run", join(ROOT, "scripts/audit/differential.ts"), from, "--new", to,
    "--intended", step.intended.length > 0 ? step.intended.join(",") : "none",
    "--no-browser", "--scratch", join(WORK, `scratch-${i + 1}`),
    ...(CORPUS ? ["--corpus", resolve(CORPUS)] : []),
  ];
  const res = spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 29 });
  const out = res.stdout ?? "";
  const cases = /cases=(\d+)/.exec(out)?.[1] ?? "?";
  const hits = out.split("\n").filter((l) => /^ {2}[a-z-]+ +[1-9]\d* /.test(l)).map((l) => l.trim().split(/\s+/).slice(0, 2).join("=")).join(" ");
  const unexplained = /unexplained difference classes: (\d+)/.exec(out)?.[1] ?? "?";
  const ok = res.status === 0;
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  step ${String(i + 1).padStart(2)}  ${step.from}..${step.to}  allowed=[${step.intended.join(",") || "none"}]  cases=${cases}  intended: ${hits || "none"}  unexplained classes: ${unexplained}  -- ${step.what}`);
  if (!ok) {
    const at = out.indexOf("unexplained difference classes:");
    console.log((at >= 0 ? out.slice(at) : out + (res.stderr ?? "")).split("\n").slice(0, 60).map((l) => `      ${l.slice(0, 300)}`).join("\n"));
  }
});
console.log(failed === 0 ? "every step: no unexplained difference" : `${failed} step(s) with unexplained differences`);
process.exit(failed === 0 ? 0 : 1);
