// Intentionally self-contained. A scheduled run can stream the pinned version from Git.
import { execFileSync } from "node:child_process";
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

type Data = Record<string, unknown>;
type Context = { root: string; date: string; base: string; files: string[] };
type PR = { number: number; head: string };
type Command = "inspect" | "claim" | "check" | "record";
const object = (v: unknown): v is Data => !!v && typeof v === "object" && !Array.isArray(v);
const oid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{40}$/.test(v);
const positive = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const isPR = (v: unknown): v is PR => object(v) && positive(v.number) && oid(v.head);
const security = ["workflows", "dependencies", "committedSecrets", "stagedSecrets"];
const focuses = ["mcp", "output", "supply", "browser"] as const;
type Focus = typeof focuses[number];
const suites = {
  mcp: ["r2-mcp-doctor", "cli-mcp"],
  output: ["api-surface", "cli-hardening"],
  supply: ["daily-security", "r4-action-examples-workflows"],
  browser: ["prod-oracle-hardening", "oracle-partial-delta"],
};
export const jstDate = (now: Date) => new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);

function plan(previous: Data, files: string[]) {
  const last = focuses.indexOf(previous.focus as Focus);
  const retry = previous.status === "unverified" || previous.status === "finding";
  const focus: Focus = focuses[last < 0 ? 0 : (last + (retry ? 0 : 1)) % focuses.length]!;
  const tests = suites[focus].map(name => `tests/${name}.test.ts`);
  for (const name of focus === "mcp" ? ["mcp-compact"] : focus === "browser" ? ["menu-selection", "size-probe"] : []) {
    const test = `tests/${name}.test.ts`;
    if (files.includes(test)) tests.push(test);
  }
  const name = focus === "mcp" ? "corpus-recheck" : focus === "output" ? "size-history" : undefined;
  const ready = name && files.includes(`scripts/${name}-experiment.ts`);
  return { focus, tests, ...(ready ? { benchmark: name } : name ? { unavailable: name } : {}) };
}

function ciStatus(ci: unknown) {
  if (!object(ci) || !Array.isArray(ci.failed)) return "unverified";
  if (ci.failed.length) return "ci-failed";
  if (ci.incomplete || !Number.isSafeInteger(ci.pending)) return "unverified";
  if (positive(ci.pending)) return "pending-ci";
  return ci.pending === 0 && positive(ci.passed) ? "green" : "unverified";
}

function published(r: Data): PR | undefined {
  const number = typeof r.pullRequest === "string"
    ? Number(/^https:\/\/github\.com\/sakimyto\/kiku\/pull\/([1-9]\d*)$/.exec(r.pullRequest)?.[1]) : NaN;
  if (positive(number) && oid(r.pullRequestHead)) return { number, head: r.pullRequestHead };
}

function grade(claim: Data, draft: Data) {
  if (!Array.isArray(draft.commits) || !draft.commits.every(oid) || typeof draft.next !== "string" || !draft.next.trim())
    throw Error("Draft requires commits and next");
  const gaps = new Set<string>();
  const openPRs: PR[] = [];
  const states = new Set<string>();
  const observe = (pr: PR, state: unknown, ci: unknown) => {
    if (state === "closed" || state === "merged") return;
    if (!openPRs.some(other => other.number === pr.number && other.head === pr.head)) openPRs.push(pr);
    states.add(state === "open" ? ciStatus(ci) : "unverified");
  };
  const reviews = Array.isArray(draft.reviews) ? draft.reviews : [];
  for (const pr of claim.openPRs as PR[]) {
    const matches = reviews.filter(r => isPR(r) && r.number === pr.number && r.head === pr.head);
    const review = matches.length === 1 ? matches[0] : undefined;
    observe(pr, review?.state, review?.checks);
  }
  const patch = draft.commits.length > 0;
  const pr = published(draft);
  if (pr) {
    const readback = object(draft.pullRequestReadback) ? draft.pullRequestReadback : {};
    observe(pr, readback.state, readback.ciAtReadback);
    if (readback.state !== "open" || pr.head !== draft.verifiedRemoteHead || pr.head !== draft.commits.at(-1))
      gaps.add("head-readback");
  }
  if (patch !== !!pr || (!pr && draft.pullRequest !== undefined)) gaps.add("publication");
  for (const checks of [draft.checks, ...(patch ? [object(draft.security) && draft.security.stagedPatch] : [])]) {
    if (!object(checks) || security.some(k => checks[k] !== "clear")) gaps.add("security");
    if (object(checks) && Object.values(checks).includes("finding")) states.add("finding");
  }
  const tested = object(draft.tested) ? draft.tested : {};
  if (tested.rotation !== "pass" || (tested.failed !== undefined && tested.failed !== 0)) gaps.add("rotation");
  if (patch) {
    const example = tested.counterexample;
    if (!object(example) || typeof example.id !== "string" || !example.id.trim() || example.before !== "fail" ||
        example.after !== "pass" || example.cleanFalsePositives !== 0) gaps.add("counterexample");
    const moat = tested.moat;
    if (tested.requiredLocalGates !== "pass" || !object(moat) || !positive(moat.seeded) || moat.seeded < 10 ||
      moat.detected !== moat.seeded || moat.cleanTwinFalsePositives !== 0) gaps.add("oracle");
  }
  if (claim.benchmark === "corpus-recheck") {
    const r = tested.recheck;
    if (!object(r) || r.pass !== true || !positive(r.full) || !positive(r.changes) || r.changes * 100 > r.full)
      gaps.add("corpus-recheck");
  }
  if (claim.benchmark === "size-history") {
    const h = tested.sizeHistory;
    if (!object(h) || h.pass !== true || h.baselineDecisions !== 0 || h.sizeDecisions !== 2) gaps.add("size-history");
  }
  if (draft.status === "finding") states.add("finding");
  if (draft.status !== (patch ? "complete" : "no-candidate")) gaps.add("outcome");
  if (gaps.size) states.add("unverified");
  const status = ["finding", "ci-failed", "unverified", "pending-ci"].find(s => states.has(s)) ?? draft.status;
  return { status, openPRs, gaps: [...gaps] };
}

function read(path: string): Data {
  const info = lstatSync(path);
  if (!info.isFile() || info.size > 128 * 1024) throw Error("Invalid daily file");
  let value: unknown;
  try { value = JSON.parse(readFileSync(path, "utf8")); } catch { throw Error("Unreadable daily data"); }
  if (!object(value)) throw Error("Invalid daily data");
  return value;
}

// link, unlike rename, cannot replace another run's receipt.
function publish(path: string, value: Data) {
  const tmp = path + "." + randomUUID();
  writeFileSync(tmp, JSON.stringify(value) + "\n", { flag: "wx", mode: 0o600 });
  try { linkSync(tmp, path); } finally { unlinkSync(tmp); }
  return read(path);
}

function validClaim(c: Data, date: string) {
  return c.date === date && c.version === 2 && oid(c.base) && c.branch === "fix/daily-oracle-" + date &&
    focuses.includes(c.focus as Focus) && Array.isArray(c.openPRs) && c.openPRs.every(isPR);
}

function latest(root: string, day: string): Data {
  const dir = join(root, day);
  if (!lstatSync(dir).isDirectory()) throw Error("Invalid claim directory");
  const c = read(join(dir, "claim.json"));
  const r = read(join(dir, "result.json"));
  if (c.date !== day || r.date !== day || !oid(c.base) || r.base !== c.base || c.branch !== r.branch ||
      typeof c.branch !== "string" || !Array.isArray(r.commits) || !r.commits.every(oid) || typeof r.next !== "string")
    throw Error("Receipt does not match claim");
  if (r.version === 2) {
    if (!validClaim(c, day) || r.focus !== c.focus) throw Error("Invalid receipt");
    const derived = grade(c, { ...r, status: r.requestedStatus });
    if (derived.status !== r.status || !isDeepStrictEqual(derived.openPRs, r.openPRs) ||
        !isDeepStrictEqual(derived.gaps, r.gaps)) throw Error("Inconsistent receipt");
    return r;
  }
  // The bootstrap and the first scheduled run predate the CI handoff. Never rewrite them.
  if (day === "2026-12-11" && object(r.mergeAndProduction) && oid(r.mergeAndProduction.mergedSha))
    return { ...r, openPRs: [] };
  const pr = published(r);
  if (day !== "2026-12-12" || !pr || pr.head !== r.verifiedRemoteHead || pr.head !== r.commits.at(-1))
    throw Error("Unrecognized legacy receipt");
  const ci = ciStatus(object(r.pullRequestReadback) && r.pullRequestReadback.ciAtReadback);
  return { ...r, status: ci === "green" ? r.status : ci, openPRs: [pr] };
}

export function daily(command: Command, { root, date, base, files }: Context): Data {
  if (!oid(base) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error("Invalid run key");
  const dir = join(root, date);
  const stop = { action: "reconcile", date };
  if (existsSync(root) && !lstatSync(root).isDirectory()) return stop;
  const prior = existsSync(root) ? readdirSync(root).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort() : [];
  const last = prior.at(-1);
  if (last && (last > date || existsSync(join(root, last, "pending.json")))) return { ...stop, blocked: last };
  if (last === date && !existsSync(join(dir, "result.json"))) {
    if (command !== "record" && command !== "check") return stop;
    if (!lstatSync(dir).isDirectory()) return stop;
    const claim = read(join(dir, "claim.json"));
    if (!validClaim(claim, date)) return stop;
    const draft = read(join(dir, "draft.json"));
    const verdict = grade(claim, draft);
    if (command === "record") {
      publish(join(dir, "result.json"), { ...draft, ...claim, requestedStatus: draft.status, ...verdict });
      latest(root, date);
    }
    return { action: command === "check" ? "preview" : "recorded", date, ...verdict };
  }
  let previous: Data = {};
  try { if (last) previous = latest(root, last); } catch { return { ...stop, blocked: last }; }
  const openPRs = previous.openPRs ?? [];
  if (last === date) return { action: "skip", date, status: previous.status, openPRs, unavailable: previous.unavailable };
  if (command !== "inspect" && command !== "claim") return stop;
  const claim = { version: 2, date, base, branch: "fix/daily-oracle-" + date, previous: last,
    openPRs, ...plan(previous, files) };
  if (command === "inspect") return { action: "ready", ...claim };
  mkdirSync(root, { recursive: true, mode: 0o700 });
  try { mkdirSync(dir, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") return stop; throw error; }
  return { action: "claimed", ...publish(join(dir, "claim.json"), claim) };
}

if (import.meta.main) {
  const mode = process.argv[2] ?? "inspect";
  if (!["inspect", "claim", "check", "record"].includes(mode)) throw Error("Expected inspect, claim, check or record");
  const today = jstDate(new Date());
  const date = process.argv[3] ?? today;
  if (process.argv.length > 4 || date > today || (process.argv[3] && mode !== "check" && mode !== "record"))
    throw Error("Only check and record accept an existing JST claim date");
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
  const root = join(git("rev-parse", "--path-format=absolute", "--git-common-dir"), "kiku-daily");
  const base = git("rev-parse", "--verify", "refs/remotes/origin/main^{commit}");
  const files = git("ls-tree", "-r", "--name-only", base, "--", "scripts", "tests").split("\n");
  const result = daily(mode as Command, { root, date, base, files });
  console.log(JSON.stringify(result));
  if (result.action === "reconcile" || ["unverified", "ci-failed", "finding"].includes(String(result.status))) process.exitCode = 2;
}
