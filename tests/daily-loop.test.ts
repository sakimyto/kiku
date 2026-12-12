import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daily, jstDate, suiteCounts } from "../scripts/audit/daily-loop.ts";

const base = "a".repeat(40);
const head = "b".repeat(40);
const checks = { workflows: "clear", dependencies: "clear", committedSecrets: "clear", stagedSecrets: "clear" };
const passed = { passed: 12, pending: 0, failed: [] };
const green = { number: 85, head, state: "open", checks: passed };
const patch = {
  status: "complete", checks, security: { stagedPatch: checks }, commits: [head],
  tested: { rotation: "pass", requiredLocalGates: "pass", moat: { detected: 10, seeded: 10, cleanTwinFalsePositives: 0 },
    counterexample: { id: "tab-axis", before: "fail", after: "pass", cleanFalsePositives: 0 } },
  pullRequest: "https://github.com/sakimyto/kiku/pull/85", pullRequestHead: head, verifiedRemoteHead: head,
  pullRequestReadback: { state: "open", ciAtReadback: passed }, next: "Check the next interaction.",
};
const quiet = { status: "no-candidate", checks, commits: [], tested: { rotation: "pass" }, next: "Review output." };
let root: string;
const date = "2026-12-13";
const previous = "2026-12-12";
const config = (day = date, files: string[] = []) => ({ root, date: day, base, files });
const write = (day: string, file: string, value: unknown) =>
  writeFileSync(join(root, day, file + ".json"), JSON.stringify(value));
const read = (day: string) => JSON.parse(readFileSync(join(root, day, "result.json"), "utf8"));
function baseline(day = date, extra = {}) {
  const claim = JSON.parse(readFileSync(join(root, day, "claim.json"), "utf8"));
  write(day, "measurement", { date: day, base, tests: claim.tests, counts: claim.tests.map(() => 1), checks, built: true, ...extra });
}
function legacy() {
  mkdirSync(join(root, previous));
  write(previous, "claim", { date: previous, base, branch: "fix/daily" });
  // The first scheduled receipt called publication complete while all checks were pending.
  write(previous, "result", { ...patch, date: previous, base, branch: "fix/daily",
    pullRequestReadback: { state: "open", ciAtReadback: { passed: 0, pending: 12, failed: [] } } });
}
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "kiku-daily-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("one JST claim, no automatic resumption or overwrite, even after the base advances", () => {
  expect(jstDate(new Date("2026-12-12T14:59:59Z"))).toBe(previous);
  expect(jstDate(new Date("2026-12-12T15:00:00Z"))).toBe(date);
  expect(daily("inspect", config()).action).toBe("ready");
  expect(existsSync(join(root, date))).toBe(false);
  expect(daily("claim", config()).action).toBe("claimed");
  expect(daily("claim", config()).action).toBe("reconcile");
  expect(daily("claim", config("2026-12-14")).action).toBe("reconcile");
  expect(daily("record", config("2026-12-14")).action).toBe("reconcile");
  baseline();
  write(date, "draft", quiet);
  expect(daily("record", config()).status).toBe("no-candidate");
  write(date, "draft", patch);
  expect(daily("record", config()).action).toBe("skip");
  expect(daily("claim", { ...config(), base: head }).action).toBe("skip");
  expect(read(date).status).toBe("no-candidate");
});

test("carry pending checks across quiet days and retire only a matching terminal PR", () => {
  legacy();
  expect(daily("inspect", config(previous))).toMatchObject({ action: "skip", status: "pending-ci" });
  const claim = daily("claim", config());
  expect(claim).toMatchObject({ action: "claimed", focus: "mcp", openPRs: [{ number: 85, head }] });
  expect(read(previous).status).toBe("complete");
  baseline();
  write(date, "draft", quiet);
  expect(daily("check", config()).status).toBe("unverified");
  write(date, "draft", { ...quiet, reviews: [{ ...green, head: base, state: "merged" }] });
  expect(daily("check", config()).status).toBe("unverified");
  write(date, "draft", { ...quiet, reviews: [green] });
  expect(daily("record", config()).status).toBe("no-candidate");
  const tomorrow = config("2026-12-14");
  expect(daily("claim", tomorrow)).toMatchObject({ focus: "output", openPRs: [{ number: 85, head }] });
  baseline(tomorrow.date);
  write(tomorrow.date, "draft", { ...quiet, reviews: [{ ...green, state: "merged" }] });
  expect(daily("record", tomorrow)).toMatchObject({ openPRs: [] });
});

test("classify CI and security separately from successful publication", () => {
  daily("claim", config());
  baseline();
  for (const [ci, status] of [
    [passed, "complete"], [{ ...passed, pending: 1 }, "pending-ci"], [{ ...passed, failed: ["linux"] }, "ci-failed"],
    [{ ...passed, incomplete: true }, "unverified"], [{ ...passed, passed: 0 }, "unverified"], [null, "unverified"],
  ] as const) {
    write(date, "draft", { ...patch, pullRequestReadback: { state: "open", ciAtReadback: ci } });
    expect(daily("check", config()).status).toBe(status);
  }
  for (const gap of [{ tested: { ...patch.tested, counterexample: { ...patch.tested.counterexample, before: "pass" } } },
    { tested: { ...patch.tested, counterexample: { ...patch.tested.counterexample, cleanFalsePositives: 1 } } },
    { verifiedRemoteHead: base }, { tested: {} }, { security: {} }, { checks: {} },
    { tested: { ...patch.tested, moat: { detected: 10, seeded: 10, cleanTwinFalsePositives: 1 } } },
    { checks: { ...checks, dependencies: "unverified" } }]) {
    write(date, "draft", { ...patch, ...gap });
    expect(daily("check", config()).status).toBe("unverified");
  }
  expect(existsSync(join(root, date, "result.json"))).toBe(false);
  write(date, "draft", { ...patch, checks: { ...checks, dependencies: "finding" } });
  expect(daily("record", config()).status).toBe("finding");
});

test("require available benchmark evidence and distinguish missing base capabilities", () => {
  const context = config(date, ["scripts/corpus-recheck-experiment.ts"]);
  const claim = daily("claim", context);
  expect(claim).toMatchObject({ focus: "mcp", benchmark: "corpus-recheck" });
  write(date, "draft", quiet);
  expect(daily("check", context).status).toBe("unverified");
  for (const [changes, status] of [[101, "unverified"], [100, "no-candidate"]] as const) {
    baseline(date, { recheck: { full: 10000, changes, pass: true } });
    write(date, "draft", { ...quiet, tested: { ...quiet.tested, recheck: { full: 10000, changes, pass: true } } });
    expect(daily("check", context).status).toBe(status);
  }
  daily("record", context);
  expect(daily("claim", config("2026-12-14"))).toMatchObject({ focus: "output", unavailable: "size-history" });
});

test("reject mismatched and corrupt receipts without allocating a new day", () => {
  legacy();
  write(previous, "result", { ...read(previous), base: head });
  expect(daily("claim", config()).action).toBe("reconcile");
  writeFileSync(join(root, previous, "result.json"), "{");
  expect(daily("claim", config()).action).toBe("reconcile");
  expect(existsSync(join(root, date))).toBe(false);
});

test("a modified success receipt cannot drop a previously pending PR", () => {
  daily("claim", config());
  baseline();
  write(date, "draft", patch);
  expect(daily("record", config()).status).toBe("complete");
  write(date, "result", { ...read(date), openPRs: [] });
  expect(daily("claim", config("2026-12-14")).action).toBe("reconcile");
});

test("failed tests and incomplete real-change measurements cannot be reported as verified", () => {
  daily("claim", config());
  baseline();
  write(date, "draft", { ...patch, tested: { ...patch.tested, failed: 1 } });
  expect(daily("check", config()).status).toBe("unverified");
  write(date, "draft", quiet);
  daily("record", config());
  const next = config("2026-12-14", ["scripts/size-history-experiment.ts"]);
  expect(daily("claim", next).benchmark).toBe("size-history");
  for (const [count, status] of [[1, "unverified"], [2, "no-candidate"]] as const) {
    baseline(next.date, { sizeHistory: { pass: true, sizeDecisions: count, baselineDecisions: 0 } });
    write(next.date, "draft", { ...quiet, tested: { ...quiet.tested,
      sizeHistory: { pass: true, sizeDecisions: count, baselineDecisions: 0 } } });
    expect(daily("check", next).status).toBe(status);
  }
});

test("two simultaneous streamed invocations share one real Git claim", async () => {
  const git = (...args: string[]) => {
    const p = Bun.spawnSync(["git", ...args], { cwd: root });
    expect(p.exitCode).toBe(0);
  };
  git("init", "-q");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgSign=false",
    "commit", "--allow-empty", "-m", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const claim = async () => {
    const proc = Bun.spawn([process.execPath, "--no-env-file", "run", "-", "claim"], {
      cwd: root, stdin: Bun.file(join(import.meta.dir, "../scripts/audit/daily-loop.ts")), stdout: "pipe", stderr: "pipe",
    });
    const result = JSON.parse(await new Response(proc.stdout).text());
    return [result.action, await proc.exited];
  };
  expect((await Promise.all([claim(), claim()])).sort()).toEqual([["claimed", 0], ["reconcile", 2]]);
});

test("an unresolved publication cannot be sealed as a quiet day or advance the cursor", () => {
  daily("claim", config());
  write(date, "pending", { operation: "push", head });
  write(date, "draft", quiet);
  expect(daily("record", config()).action).toBe("reconcile");
  expect(existsSync(join(root, date, "result.json"))).toBe(false);
  expect(daily("claim", config("2026-12-14")).action).toBe("reconcile");
});

test("handwritten pass cannot replace the claimed checkout's measurements", () => {
  const c = daily("claim", config());
  write(date, "draft", quiet);
  expect(daily("check", config()).status).toBe("unverified");
  const measured = { date, base, tests: c.tests, counts: [4, 5], checks, built: true };
  write(date, "measurement", { ...measured, base: head });
  expect(daily("check", config()).status).toBe("unverified");
  write(date, "measurement", { ...measured, counts: [4, 0] });
  expect(daily("check", config()).status).toBe("unverified");
  write(date, "measurement", { ...measured, checks: { ...checks, dependencies: "finding" } });
  expect(daily("check", config()).status).toBe("finding");
  write(date, "measurement", measured);
  write(date, "draft", { commits: [], status: "no-candidate", next: quiet.next });
  expect(daily("record", config()).status).toBe("no-candidate");
  expect(read(date).checks).toEqual(checks);
  expect(read(date).tested.rotation).toBe("pass");
  write(date, "measurement", { ...measured, counts: [4, 1] });
  expect(daily("claim", config("2026-12-14")).action).toBe("reconcile");
});

test("Bun JUnit counts each file once, including nested describe groups", () => {
  const file = "tests/cli-mcp.test.ts";
  const xml = `<testsuites tests="38">
    <testsuite name="${file}" file="${file}" tests="38" failures="0" skipped="0">
      <testsuite name="onboarding" file="${file}" line="36" tests="28" failures="0" skipped="0"></testsuite>
      <testsuite name="protocol" file="${file}" line="290" tests="10" failures="0" skipped="0"></testsuite>
    </testsuite>
  </testsuites>`;
  expect(suiteCounts(xml, [file, "tests/missing.ts"])).toEqual([38, 0]);
  expect(suiteCounts(xml.replace('skipped="0"', 'skipped="1"'), [file])).toEqual([0]);
  expect(suiteCounts(xml.replace('failures="0"', 'failures="1"'), [file])).toEqual([0]);
  expect(suiteCounts(xml + xml, [file])).toEqual([0]);
});

test("streamed measure refuses the wrong checkout and reports the failed step without raw output", () => {
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
      "-c", "commit.gpgSign=false", ...args], { cwd: root });
    expect(result.exitCode).toBe(0);
  };
  const run = (mode: string) => Bun.spawnSync([process.execPath, "--no-env-file", "run", "-", mode], {
    cwd: root, stdin: Bun.file(join(import.meta.dir, "../scripts/audit/daily-loop.ts")), stdout: "pipe", stderr: "pipe",
  });
  git("init", "-q");
  mkdirSync(join(root, "scripts/audit"), { recursive: true });
  writeFileSync(join(root, "scripts/audit/daily-security.ts"), `console.log(JSON.stringify({checks:${JSON.stringify(checks)}}));`);
  writeFileSync(join(root, "scripts/build.ts"), 'throw Error("private build diagnostic")');
  git("add", "scripts");
  git("commit", "-m", "baseline");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  expect(run("claim").exitCode).toBe(0);
  git("commit", "--allow-empty", "-m", "different checkout");
  expect(run("measure").exitCode).not.toBe(0);
  git("switch", "--detach", "refs/remotes/origin/main");
  const measured = run("measure");
  expect(measured.exitCode).toBe(2);
  expect(JSON.parse(measured.stdout.toString())).toMatchObject({
    action: "measured", status: "unverified", measurement: { failed: "build", checks },
  });
  expect(measured.stdout.toString() + measured.stderr.toString()).not.toContain("private build diagnostic");
  expect(JSON.parse(run("measure").stdout.toString())).toMatchObject({ cached: true, status: "unverified" });
});

test("the browser rotation includes controlled modal regressions only on bases that carry them", () => {
  for (const day of [date, "2026-12-14", "2026-12-15"]) {
    daily("claim", config(day));
    baseline(day);
    write(day, "draft", quiet);
    expect(daily("record", config(day)).status).toBe("no-candidate");
  }
  const file = "tests/controlled-modal.test.ts";
  const day = "2026-12-16";
  const prior = daily("inspect", config(day));
  expect(prior.focus).toBe("browser");
  expect(prior.tests).not.toContain(file);
  expect(daily("claim", config(day, [file])).tests).toEqual([...(prior.tests as string[]), file]);
});
