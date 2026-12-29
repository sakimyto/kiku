import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkJunitZeroSkips } from "../scripts/audit/verify-zero-skips.ts";

const nested = '<testsuite file="a.test.ts" line="5" tests="2" skipped="0" failures="0"/>';
const file = `<testsuite file="a.test.ts" tests="3" skipped="0" failures="0">${nested}</testsuite>`;
const other = '<testsuite file="b.test.ts" tests="1" skipped="0" failures="0" errors="0"/>';
const xml = `<testsuites>${file}${other}</testsuites>`;

test("only file suites contribute to the test count", () => {
  expect(checkJunitZeroSkips(xml, ["a.test.ts", "b.test.ts"])).toEqual({
    ok: true, files: 2, tests: 4, skipped: 0, failures: 0, errors: 0, reasons: [],
  });
});

test("missing, empty and duplicate expected file suites fail closed", () => {
  for (const report of ["<testsuites/>", nested, file.replace('tests="3"', 'tests="0"'),
    file.replace('skipped="0"', ""), file.replace(nested, nested.replace('skipped="0"', ""))]) {
    expect(checkJunitZeroSkips(report).ok).toBe(false);
  }
  expect(checkJunitZeroSkips(file, ["b.test.ts"]).ok).toBe(false);
  expect(checkJunitZeroSkips(file + file, ["a.test.ts"]).ok).toBe(false);
});

for (const key of ["skipped", "failures", "errors"] as const) {
  test(`rejects ${key} at either depth without counting rollups twice`, () => {
    const bad = (tag: string) => tag
      .replace(` ${key}="0"`, "").replace("<testsuite ", `<testsuite ${key}="1" `);
    for (const report of [bad(file), file.replace(nested, bad(nested)), bad(file.replace(nested, bad(nested)))]) {
      expect(checkJunitZeroSkips(report)).toMatchObject({ ok: false, [key]: 1 });
    }
  });
}

test("skip elements override incomplete suite totals, including across files", () => {
  const report = file.replace(nested, "<skipped/><skipped />") + other.replace('skipped="0"', 'skipped="1"');
  expect(checkJunitZeroSkips(report)).toMatchObject({ ok: false, skipped: 3 });
});

test("the CLI rejects a real Bun skip and accepts a passing run", () => {
  const dir = mkdtempSync(join(tmpdir(), "kiku-junit-test-"));
  try {
    const path = join(dir, "sample.test.ts");
    const run = (...args: string[]) => {
      const child = Bun.spawnSync([process.execPath, "--no-env-file", "run", "scripts/audit/verify-zero-skips.ts", ...args]);
      return { code: child.exitCode, ...JSON.parse(child.stdout.toString().trim().split("\n").at(-1)!) };
    };
    writeFileSync(path, 'import { test } from "bun:test"; test.skip("skipped", () => {});');
    expect(run(path)).toMatchObject({ code: 1, ok: false, skipped: 1 });
    writeFileSync(path, 'import { test } from "bun:test"; test("passes", () => {});');
    expect(run(path)).toMatchObject({ code: 0, ok: true, tests: 1, skipped: 0 });
    const report = join(dir, "report.xml");
    writeFileSync(report, xml);
    expect(run("--check-xml", report)).toMatchObject({ code: 0, ok: true, tests: 4 });
    writeFileSync(report, file + "<skipped/>");
    expect(run("--check-xml", report)).toMatchObject({ code: 1, ok: false, skipped: 1 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const gate = "CI_ALL_ENGINES=1 bun run scripts/audit/verify-zero-skips.ts";

test("CI keeps browser replays and site verification off the full suite's time budget", () => {
  const source = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  type Job = { steps: { run?: string; if?: string; "continue-on-error"?: boolean }[] };
  const { jobs } = Bun.YAML.parse(source) as { jobs: Record<string, Job> };
  const commands = (job: string) => jobs[job]!.steps
    .filter(step => !step.if && !step["continue-on-error"])
    .flatMap(step => step.run?.split("\n") ?? []);
  const browser = commands("cross-engine");
  const verify = commands("verify");
  const build = browser.indexOf("bun run build");
  const install = browser.indexOf("npm ci --prefix fixtures/headlessui --ignore-scripts --no-audit --no-fund");
  expect(build).toBeGreaterThanOrEqual(0);
  expect(install).toBeGreaterThan(build);
  for (const command of ["bun run bench:upstream", "bun run bench:upstream firefox", "bun run bench:upstream webkit",
    "bun run bench:tabs", "bun run site:build"]) {
    expect(browser.indexOf(command), command).toBeGreaterThan(install);
    expect(verify).not.toContain(command);
  }
});

for (const workflow of ["ci", "release"]) {
  test(`${workflow} verifies the full suite with all engines and no skips`, () => {
    const source = readFileSync(new URL(`../.github/workflows/${workflow}.yml`, import.meta.url), "utf8");
    type Job = { "timeout-minutes"?: number; steps: { run?: string }[] };
    const { jobs } = Bun.YAML.parse(source) as { jobs: Record<string, Job> };
    const commands = (job: string) => jobs[job]!.steps.flatMap(step => step.run?.split(/ && |\n/) ?? []);
    // The all-engine suite alone took 59 minutes before benchmarks and site checks.
    expect(jobs.verify!["timeout-minutes"]).toBeGreaterThanOrEqual(90);
    const verify = commands("verify");
    const install = verify.indexOf("bunx playwright-core install --with-deps chromium firefox webkit");
    expect(install).toBeGreaterThanOrEqual(0);
    expect(verify.indexOf(gate)).toBeGreaterThan(install);
    const native = commands("xplat-native");
    expect(native).toContain("bunx playwright-core install webkit firefox");
    expect(native).toContain(`${gate} tests/cross-engine.test.ts`);
    expect(native).toContain(`${gate} tests/motion-exit-oracle.test.ts`);
  });
}
