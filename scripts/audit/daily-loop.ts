// Intentionally self-contained. A scheduled run can stream the pinned version from Git.
import { execFileSync } from "node:child_process";
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

type Data = Record<string, unknown>;
type Context = { root: string; date: string; base: string; files: string[] };
type PR = { number: number; head: string };
type Command = "inspect" | "claim" | "measure" | "check" | "record";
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
  return selection(focus, files);
}

const benchmarks = { mcp: "corpus-recheck", output: "size-history", browser: "upstream", supply: undefined } as const;
const evidenceKeys = { "corpus-recheck": "recheck", "size-history": "sizeHistory", upstream: "upstream" } as const;
type Selection = { focus: Focus; tests: string[]; benchmark?: keyof typeof evidenceKeys; unavailable?: string };
function selection(focus: Focus, files: string[]): Selection {
  const tests = suites[focus].map(name => `tests/${name}.test.ts`);
  const browser = ["menu-selection", "size-probe", "controlled-modal", "popup-keyboard", "upstream-coverage",
    "dialog-touch", "dialog-siblings", "menu-typeahead", "listbox-inert"];
  for (const name of focus === "mcp" ? ["mcp-compact"] : focus === "browser" ? browser : []) {
    const test = `tests/${name}.test.ts`;
    if (files.includes(test)) tests.push(test);
  }
  const name = benchmarks[focus];
  const ready = name === "upstream"
    ? files.includes("scripts/bench-upstream.ts") && files.includes("scripts/upstream-coverage.ts")
    : name && files.includes(`scripts/${name}-experiment.ts`);
  return { focus, tests, ...(ready ? { benchmark: name } : name ? { unavailable: name } : {}) };
}

const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();

function run(...args: string[]) {
  const result = Bun.spawnSync([process.execPath, "--no-env-file", ...args], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw Error("Check failed");
  return result.stdout.toString();
}

export function suiteCounts(xml: string, tests: string[]) {
  const suites = [...xml.matchAll(/<testsuite\s[^>]*>/g)].map(m => m[0]);
  return tests.map(file => {
    // Bun repeats the file on nested describe suites. Only the file-level record is authoritative.
    const found = suites.filter(s => s.includes(' name="' + file + '"') && s.includes(' file="' + file + '"') &&
      !s.includes(" line="));
    const suite = found.length === 1 ? found[0]! : "";
    if (!suite.includes('failures="0"') || !suite.includes('skipped="0"')) return 0;
    return Number(/\btests="(\d+)"/.exec(suite)?.[1] ?? 0);
  });
}

// The input is the fixed suite list from selection(), never a command in a draft or receipt.
function collect(dir: string, date: string, base: string, chosen: Selection) {
  const { tests, benchmark } = chosen;
  const summary: Data = { date, base, tests };
  const clean = () => git("rev-parse", "HEAD") === base && !git("status", "--porcelain");
  if (!clean() || git("rev-parse", "--show-prefix")) throw Error("Use the clean claimed base at its repository root");
  const xml = join(dir, "suite-" + randomUUID() + ".xml");
  try {
    // The scanner uses nonzero exits for both findings and gaps. Keep that distinction.
    const scan = Bun.spawnSync([process.execPath, "--no-env-file", "run", "scripts/audit/daily-security.ts"],
      { stdout: "pipe", stderr: "pipe" });
    const report: unknown = JSON.parse(scan.stdout.toString());
    if (object(report) && object(report.checks)) {
      summary.checks = Object.fromEntries(security.map(k => [k, (report.checks as Data)[k]]));
      if (scan.exitCode !== 0 && security.every(k => (report.checks as Data)[k] === "clear")) summary.checks = {};
    }
  } catch { summary.checks = {}; }
  let step = "build";
  try {
    run("run", "scripts/build.ts");
    summary.built = true;
    step = "tests";
    run("test", "--reporter=junit", "--reporter-outfile", xml, ...tests);
    summary.counts = suiteCounts(readFileSync(xml, "utf8"), tests);
    if (benchmark === "upstream") {
      step = benchmark;
      summary.upstream = upstreamReceipt(JSON.parse(run("run", "scripts/bench-upstream.ts", "chromium")));
    } else if (benchmark) {
      step = benchmark;
      const rows = run("run", "scripts/" + benchmark + "-experiment.ts").trim().split("\n").map(line => JSON.parse(line));
      if (benchmark === "corpus-recheck") {
        const cost = (arm: string) => rows.find(r => r.arm === arm).sixFixes.inputAndReply;
        summary.recheck = { pass: true, full: cost("full"), changes: cost("changes") };
      } else {
        const { baselineDecisions, sizeDecisions } = rows.at(-1);
        summary.sizeHistory = { pass: true, baselineDecisions, sizeDecisions };
      }
    }
  } catch { summary.failed = step; }
  finally { if (existsSync(xml)) unlinkSync(xml); }
  if (!clean()) summary.failed = "checkout-changed";
  return summary;
}

function rotationPassed(claim: Data, measured: Data) {
  const { counts } = measured;
  return measured.date === claim.date && measured.base === claim.base && measured.built === true &&
    !measured.failed && Array.isArray(counts) && Array.isArray(claim.tests) && claim.tests.length > 0 &&
    isDeepStrictEqual(measured.tests, claim.tests) && counts.length === claim.tests.length && counts.every(positive);
}

// Save only counts and public change IDs. Raw DOM observations, labels and
// browser diagnostics stay out of the resumable receipt.
export function upstreamReceipt(report: unknown) {
  if (!object(report) || report.browser !== "chromium" || !Array.isArray(report.rows) ||
      !Array.isArray(report.uncovered) || !Array.isArray(report.manualOnly) || !Array.isArray(report.notReproduced)) {
    throw Error("Missing replay evidence");
  }
  const { indexed, total, reproduced, verified, verifiedActions, pairs, replayedPairs, manualOnly, notReproduced } = report;
  // Older pinned bases have only the uncovered inventory. Never treat a
  // missing measurement as zero or save page text in a receipt.
  const { unverified, referenceOnly, reproducedPairs, verifiedPairs } = report;
  let coverage;
  if (["unverified", "referenceOnly", "reproducedPairs", "verifiedPairs"].some(key => key in report)) {
    if (!Array.isArray(unverified) || !Array.isArray(referenceOnly) || !positive(verifiedPairs) ||
        verifiedPairs + unverified.length !== pairs || new Set(referenceOnly).size !== referenceOnly.length ||
        referenceOnly.some(id => !manualOnly.includes(id) && !notReproduced.includes(id))) {
      throw Error("Invalid replay coverage");
    }
    const gaps = unverified.map(group => {
      if (!object(group) || !Array.isArray(group.ids) || !group.ids.length || !group.ids.every(positive) ||
          new Set(group.ids).size !== group.ids.length) throw Error("Invalid unverified group");
      return group.ids.filter(id => manualOnly.includes(id));
    });
    coverage = { reproducedPairs, verifiedPairs, nextUnverified: gaps.find(ids => ids.length) ?? [] };
  }
  const result = { pass: true, indexed, total, reproduced, verified, verifiedActions, pairs, replayedPairs, manualOnly,
    notReproduced, nextCandidates: report.uncovered.length ? report.uncovered[0]?.ids : [], ...coverage };
  const ids = new Set<number>();
  let actions = 0;
  for (const row of report.rows) {
    if (!object(row) || !positive(row.id) || ids.has(row.id) || !Array.isArray(row.fixedActions) ||
        !Array.isArray(row.observed)) throw Error("Invalid replay row");
    const expected = manualOnly.includes(row.id) ? "manual-only" : notReproduced.includes(row.id) ? "not-reproduced" : "verified-repair";
    if (row.status !== expected || !!row.fixedActions.length !== (expected === "verified-repair") ||
        !!row.observed.length !== !!row.fixedActions.length) throw Error("Inconsistent replay row");
    actions += row.fixedActions.length;
    ids.add(row.id);
  }
  if (!benchmarkPassed("upstream", result) || ids.size !== total || actions !== verifiedActions ||
      ![...manualOnly, ...notReproduced].every(id => ids.has(id)) ||
      !positive(replayedPairs) || pairs !== replayedPairs + report.uncovered.length ||
      result.nextCandidates.some((id: number) => ids.has(id))) throw Error("Invalid replay totals");
  return result;
}

function benchmarkPassed(name: unknown, evidence: unknown) {
  if (!object(evidence) || evidence.pass !== true) return false;
  if (name === "upstream") {
    const { indexed, total, reproduced, verified, verifiedActions, pairs, replayedPairs, manualOnly, notReproduced, nextCandidates } = evidence;
    if (!Array.isArray(manualOnly) || !Array.isArray(notReproduced) || !Array.isArray(nextCandidates)) return false;
    if ("verifiedPairs" in evidence || "reproducedPairs" in evidence || "nextUnverified" in evidence) {
      const { verifiedPairs, reproducedPairs, nextUnverified } = evidence;
      if (!positive(verifiedPairs) || !positive(reproducedPairs) || !positive(replayedPairs) ||
          !positive(verifiedActions) || verifiedPairs > verifiedActions || verifiedPairs > reproducedPairs ||
          reproducedPairs > replayedPairs || !Array.isArray(nextUnverified) ||
          nextUnverified.some(id => !manualOnly.includes(id)) || new Set(nextUnverified).size !== nextUnverified.length ||
          (verifiedPairs === pairs && nextUnverified.length)) return false;
    }
    const ids = [...manualOnly, ...notReproduced, ...nextCandidates];
    return ids.every(positive) && new Set(ids).size === ids.length &&
      positive(indexed) && positive(total) && total <= indexed && positive(reproduced) && total === reproduced + notReproduced.length &&
      positive(verified) && reproduced === verified + manualOnly.length && positive(verifiedActions) && verifiedActions >= verified &&
      positive(pairs) && positive(replayedPairs) && pairs >= replayedPairs &&
      (pairs === replayedPairs) === !nextCandidates.length && nextCandidates.length <= indexed - total;
  }
  if (name === "corpus-recheck") return positive(evidence.full) && positive(evidence.changes) &&
    evidence.changes * 100 <= evidence.full;
  return name === "size-history" && evidence.baselineDecisions === 0 && evidence.sizeDecisions === 2;
}

function measuredResult(claim: Data, measurement: Data, cached: boolean) {
  const { checks } = measurement;
  const key = evidenceKeys[claim.benchmark as keyof typeof evidenceKeys];
  const verified = rotationPassed(claim, measurement) && object(checks) && security.every(k => checks[k] === "clear") &&
    (!claim.benchmark || benchmarkPassed(claim.benchmark, measurement[key]));
  const status = object(checks) && Object.values(checks).includes("finding") ? "finding" : verified ? "clear" : "unverified";
  return { action: "measured", status, cached, measurement };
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

function grade(claim: Data, draft: Data, measured?: Data) {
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
  if (claim.version === 3) {
    if (!measured || !rotationPassed(claim, measured) || !isDeepStrictEqual(draft.checks, measured.checks))
      gaps.add("measurement");
    if (object(measured?.checks) && Object.values(measured.checks).includes("finding")) states.add("finding");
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
  if (typeof claim.benchmark === "string" && Object.hasOwn(evidenceKeys, claim.benchmark)) {
    const key = evidenceKeys[claim.benchmark as keyof typeof evidenceKeys];
    if ((claim.version === 3 && !isDeepStrictEqual(measured?.[key], tested[key])) ||
        !benchmarkPassed(claim.benchmark, tested[key])) gaps.add(claim.benchmark);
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
  return c.date === date && (c.version === 2 || c.version === 3) && oid(c.base) && c.branch === "fix/daily-oracle-" + date &&
    focuses.includes(c.focus as Focus) && Array.isArray(c.openPRs) && c.openPRs.every(isPR);
}

function measurement(dir: string): Data | undefined {
  const file = join(dir, "measurement.json");
  return existsSync(file) ? read(file) : undefined;
}

function latest(root: string, day: string): Data {
  const dir = join(root, day);
  if (!lstatSync(dir).isDirectory()) throw Error("Invalid claim directory");
  const c = read(join(dir, "claim.json"));
  const r = read(join(dir, "result.json"));
  if (c.date !== day || r.date !== day || !oid(c.base) || r.base !== c.base || c.branch !== r.branch ||
      typeof c.branch !== "string" || !Array.isArray(r.commits) || !r.commits.every(oid) || typeof r.next !== "string")
    throw Error("Receipt does not match claim");
  if (r.version === 2 || r.version === 3) {
    if (!validClaim(c, day) || c.version !== r.version || r.focus !== c.focus) throw Error("Invalid receipt");
    const measured = r.version === 3 ? measurement(dir) : undefined;
    if (!isDeepStrictEqual(r.measurement, measured)) throw Error("Measurement changed");
    const derived = grade(c, { ...r, status: r.requestedStatus }, measured);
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
    if (command !== "record" && command !== "check" && command !== "measure") return stop;
    if (!lstatSync(dir).isDirectory()) return stop;
    const claim = read(join(dir, "claim.json"));
    if (!validClaim(claim, date)) return stop;
    const measured = measurement(dir);
    const lock = join(dir, "measuring");
    if (existsSync(lock)) return stop;
    if (command === "measure") {
      if (claim.version !== 3 || claim.base !== base) return stop;
      const chosen = selection(claim.focus as Focus, files);
      if (!isDeepStrictEqual(chosen.tests, claim.tests) || chosen.benchmark !== claim.benchmark) return stop;
      if (measured) return measuredResult(claim, measured, true);
      try { mkdirSync(lock, { mode: 0o700 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") return stop; throw error; }
      try {
        const saved = measurement(dir);
        if (saved) return measuredResult(claim, saved, true);
        const result = collect(dir, date, base, chosen);
        return measuredResult(claim, publish(join(dir, "measurement.json"), result), false);
      } finally { rmdirSync(lock); }
    }
    const draft = read(join(dir, "draft.json"));
    if (claim.version === 3 && measured) {
      draft.checks ??= measured.checks;
      draft.tested = { rotation: rotationPassed(claim, measured) ? "pass" : "fail", recheck: measured.recheck,
        sizeHistory: measured.sizeHistory, upstream: measured.upstream, ...(object(draft.tested) ? draft.tested : {}) };
    }
    const verdict = grade(claim, draft, measured);
    if (command === "record") {
      publish(join(dir, "result.json"), { ...draft, ...claim, measurement: measured, requestedStatus: draft.status, ...verdict });
      latest(root, date);
    }
    return { action: command === "check" ? "preview" : "recorded", date, ...verdict };
  }
  let previous: Data = {};
  try { if (last) previous = latest(root, last); } catch { return { ...stop, blocked: last }; }
  const openPRs = previous.openPRs ?? [];
  if (last === date) return { action: "skip", date, status: previous.status, openPRs, unavailable: previous.unavailable };
  if (command !== "inspect" && command !== "claim") return stop;
  const claim = { version: 3, date, base, branch: "fix/daily-oracle-" + date, previous: last,
    openPRs, ...plan(previous, files) };
  if (command === "inspect") return { action: "ready", ...claim };
  mkdirSync(root, { recursive: true, mode: 0o700 });
  try { mkdirSync(dir, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") return stop; throw error; }
  return { action: "claimed", ...publish(join(dir, "claim.json"), claim) };
}

if (import.meta.main) {
  const mode = process.argv[2] ?? "inspect";
  if (!["inspect", "claim", "measure", "check", "record"].includes(mode)) throw Error("Expected inspect, claim, measure, check or record");
  const today = jstDate(new Date());
  const date = process.argv[3] ?? today;
  if (process.argv.length > 4 || date > today || (process.argv[3] && mode !== "check" && mode !== "record"))
    throw Error("Only check and record accept an existing JST claim date");
  const root = join(git("rev-parse", "--path-format=absolute", "--git-common-dir"), "kiku-daily");
  const base = git("rev-parse", "--verify", "refs/remotes/origin/main^{commit}");
  const files = git("ls-tree", "-r", "--name-only", base, "--", "scripts", "tests").split("\n");
  const result = daily(mode as Command, { root, date, base, files });
  console.log(JSON.stringify(result));
  if (result.action === "reconcile" || ["unverified", "ci-failed", "finding"].includes(String(result.status))) process.exitCode = 2;
}
