import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const root = join(import.meta.dir, "..");
const runner = join(root, "scripts/action-run.mjs");
const cli = join(root, "dist/cli.js");
let temp: string;
beforeEach(() => { temp = mkdtempSync(join(tmpdir(), "kiku-action-test-")); });
afterEach(() => rmSync(temp, { recursive: true, force: true, maxRetries: 5 }));
const read = (path: string) => readFileSync(path, "utf8");
function actionEnv() {
  return { ...process.env, INPUT_WORKING_DIRECTORY: temp, INPUT_INSTALL_BROWSER: "false",
    GITHUB_OUTPUT: join(temp, "outputs"), GITHUB_STEP_SUMMARY: join(temp, "summary") };
}

for (const pass of [true, false]) {
  test(`check writes findings and Actions metadata (passed=${pass})`, () => {
    const target = "card $(echo evaluated); sample.tsx";
    writeFileSync(join(temp, target), pass ? "export default () => <main>Hello</main>;" :
      'export default () => <div className="bg-ink-primary">Hello</div>;');
    const result = spawnSync("node", [runner], { cwd: temp, encoding: "utf8", env: {
      ...actionEnv(), INPUT_MODE: "check", INPUT_TARGET: target, INPUT_STRICT_POLICY: "true",
      INPUT_SARIF_FILE: "reports/static.sarif", INPUT_REPORT_HTML: "reports/static.html",
    } });
    expect(result.status).toBe(pass ? 0 : 1);
    const sarif = join(temp, "reports/static.sarif");
    const html = join(temp, "reports/static.html");
    const report = JSON.parse(read(sarif));
    const findings: { level: string }[] = report.runs[0].results;
    const errors = findings.filter(result => result.level === "error").length;
    const warnings = findings.filter(result => result.level === "warning").length;
    expect(errors === 0).toBe(pass);
    expect(report.version).toBe("2.1.0");
    expect(read(html)).toMatch(/<!doctype html/i);
    const outputs = Object.fromEntries(read(join(temp, "outputs")).trim().split(/\r?\n/).map(line => line.split("=")));
    expect(outputs).toEqual({ passed: String(pass), errors: String(errors), warnings: String(warnings),
      "sarif-file": sarif, "report-html": html });
    expect(read(join(temp, "summary"))).toContain(`### Kiku ${pass ? "passed" : "failed"}`);
  });
}

test("verify receives a route containing shell punctuation literally", async () => {
  const route = "/$(echo-literal);end";
  const paths = new Set<string>();
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
    paths.add(new URL(req.url).pathname);
    return new Response("<main>Trail guide</main>", { headers: { "Content-Type": "text/html" } });
  } });
  try {
    const child = Bun.spawn(["node", runner], { env: { ...actionEnv(), INPUT_MODE: "verify",
      INPUT_URL: server.url.href, INPUT_ROUTES: route }, stdout: "ignore", stderr: "inherit" });
    expect(await child.exited).toBe(0);
    expect(paths.has(route)).toBe(true);
    expect(existsSync(join(temp, "kiku-results.sarif"))).toBe(true);
  } finally { await server.stop(true); }
}, 30_000);

for (const name of ["vite-react", "nextjs-app", "tailwind-migration-parity"]) {
  test(`${name} runs against the built CLI`, () => {
    cpSync(join(root, "examples", name), temp, { recursive: true });
    const run = (...args: string[]) => JSON.parse(execFileSync("node", [cli, ...args], { cwd: temp, encoding: "utf8" }));
    const check = run("check", "--format", "json");
    expect(check.passed).toBe(true);
    expect(check.filesScanned).toBeGreaterThan(0);
    expect(check.diagnostics).toEqual([]);
    if (name === "vite-react") {
      const result = run("compile", "src", "--backend", "kiku-native", "--strict", "--out", "build.css");
      expect(result.filesTransformed).toBeGreaterThan(0);
      expect(read(join(temp, "build.css"))).toContain(".k-panel");
    }
    if (name === "tailwind-migration-parity") {
      const { parity } = run("compile", "src/Card.tsx", "--backend", "kiku-native", "--compare-css",
        "baseline.css", "--compare-html", "fixture.html", "--viewports", "375x812");
      expect(parity.propertiesChecked).toBeGreaterThan(0);
      expect(parity).toMatchObject({ parityPct: 100, mismatchedProperties: 0, viewports: ["375x812"] });
    }
  }, 20_000);
}

interface Step { id?: string; name?: string; uses?: string; run?: string; env?: Record<string, string>; if?: string }
interface Job { steps: Step[]; permissions?: Record<string, string>; needs?: string | string[]; if?: string }
interface Workflow { permissions: Record<string, string>; jobs: Record<string, Job> }

test("action and workflows pin dependencies and limit input and permission scope", () => {
  const yaml = (path: string) => Bun.YAML.parse(read(join(root, path)));
  const action = yaml("action.yml") as { inputs: Record<string, unknown>; runs: { steps: Step[] } };
  const release = yaml(".github/workflows/release.yml") as Workflow;
  const site = yaml(".github/workflows/deploy-site.yml") as Workflow;
  for (const workflow of [release, site]) expect(workflow.permissions).toEqual({ contents: "read" });
  const publish = release.jobs.publish!;
  expect(publish.permissions).toEqual({ contents: "write", "id-token": "write" });
  expect(publish.needs).toEqual(["verify", "cross-engine", "consumer-smoke", "xplat-native"]);
  expect(site.jobs.deploy!.needs).toBe("verify-site");
  expect(site.jobs.deploy!.if).toBe("github.ref == 'refs/heads/main'");
  const jobs = [...Object.values(release.jobs), ...Object.values(site.jobs)];
  for (const job of jobs) if (job !== publish) expect(job.permissions).toBeUndefined();
  for (const step of [...action.runs.steps, ...jobs.flatMap(job => job.steps)]) {
    if (step.uses) expect(step.uses).toMatch(/@[a-f0-9]{40}$/);
    if (step.run) expect(step.run).not.toMatch(/\$\{\{\s*inputs\b/);
  }
  expect(action.runs.steps[0]?.uses).toBe("actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce");
  const env = action.runs.steps.find(step => step.run?.includes("action-run.mjs"))!.env!;
  for (const key of Object.keys(action.inputs)) {
    expect(env["INPUT_" + key.toUpperCase().replaceAll("-", "_")]).toBe("${{ inputs." + key + " }}");
  }
  const uploadStep = site.jobs["verify-site"]!.steps.find(step => step.uses?.startsWith("actions/upload-artifact@")) as { with?: Record<string, unknown> } | undefined;
  expect(uploadStep?.with?.["include-hidden-files"]).toBe(true);

  const verifyEvidenceStep = site.jobs["verify-site"]!.steps.find(step => step.name === "Verify generated pages and audit evidence")!;
  expect(verifyEvidenceStep.run).not.toMatch(/test -s[^\n]*&&/);

  const deploySteps = site.jobs.deploy!.steps;
  const configStep = deploySteps.find(step => step.id === "config")!;
  expect(configStep.env).toEqual({
    TOKEN: "${{ secrets.CLOUDFLARE_API_TOKEN }}",
    ACCOUNT_ID: "${{ vars.CLOUDFLARE_ACCOUNT_ID }}",
    REPOSITORY: "${{ github.repository }}",
  });
  expect(configStep.run).not.toMatch(/\$\{\{/);

  const deployStep = deploySteps.find(step => step.id === "deploy")!;
  expect(deployStep.if).toBe("steps.config.outputs.enabled == 'true'");
  expect(deployStep.run).toContain("WRANGLER_OUTPUT_FILE_PATH=");
  expect(deployStep.run).toContain("version_id=");
  expect(deployStep.run).not.toMatch(/\$\{\{/);

  const verifyLiveStep = deploySteps.find(step => step.name === "Verify live deployment")!;
  expect(verifyLiveStep.if).toBe("steps.config.outputs.enabled == 'true'");
  expect(verifyLiveStep.env?.EXPECTED_VERSION_ID).toBe("${{ steps.deploy.outputs.version_id }}");
  expect(verifyLiveStep.run).toContain("wrangler deployments list --json");
  expect(verifyLiveStep.run).toContain("v.percentage === 100");
  expect(verifyLiveStep.run).not.toMatch(/\$\{\{/);

  const releaseVerifySteps = release.jobs.verify!.steps;
  const releasePlaywrightStep = releaseVerifySteps.find(step => step.name === "Install Playwright Chromium")!;
  expect(releasePlaywrightStep.run).toContain("playwright-core install --with-deps chromium");
  const releaseCheckStep = releaseVerifySteps.find(step => step.run?.includes("invariants-summary.ts --check"))!;
  expect(releaseCheckStep.run).toContain("bun run scripts/sync-catalog.ts --check");
  const releaseNpmStep = publish.steps.find(step => step.name === "Stage or publish to npm with provenance")!;
  expect(releaseNpmStep.env).toEqual({
    NPM_TOKEN: "${{ secrets.NPM_TOKEN }}",
    RELEASE_TAG: "${{ github.ref_name }}",
  });
  expect(releaseNpmStep.run).not.toMatch(/\$\{\{/);
  const [tokenBranch, oidcBranch] = releaseNpmStep.run!.split(/\n\s*else\s*\n/);
  expect(tokenBranch).toContain("npm publish .release/*.tgz --provenance --access public");
  expect(oidcBranch).toContain("npm >= 11.15.0");
  expect(oidcBranch).toContain("npm stage publish .release/*.tgz --provenance --access public");
  expect(oidcBranch).toContain("GITHUB_STEP_SUMMARY");
  const releaseGhStep = publish.steps.find(step => step.name === "Publish GitHub Release")!;
  expect(releaseGhStep.run).toContain("gh release edit \"$RELEASE_TAG\"");
  expect(releaseGhStep.run).toContain("--notes-file CHANGELOG.md");
  expect(releaseGhStep.run).toContain("--verify-tag");
  const [editBranch, createBranch] = releaseGhStep.run!.split("else");
  expect(editBranch).toContain("--title \"@sakimyto/kiku ${RELEASE_TAG}\"");
  expect(editBranch).toContain("--notes-file CHANGELOG.md");
  expect(editBranch).toContain("--draft=false");
  expect(editBranch).toContain("--latest");
  expect(editBranch).toContain("--verify-tag");
  expect(createBranch).toContain("--title \"@sakimyto/kiku ${RELEASE_TAG}\"");
  expect(createBranch).toContain("--notes-file CHANGELOG.md");
  expect(createBranch).toContain("--latest");
  expect(createBranch).toContain("--verify-tag");
});

test("deploy-site workflow verifies artifacts, fails closed on missing config, and validates 100% rollout", () => {
  if (process.platform === "win32") return;
  const site = Bun.YAML.parse(read(join(root, ".github/workflows/deploy-site.yml"))) as Workflow;
  const verifyEvidenceStep = site.jobs["verify-site"]!.steps.find(step => step.name === "Verify generated pages and audit evidence")!;
  const deploySteps = site.jobs.deploy!.steps;
  const configStep = deploySteps.find(step => step.id === "config")!;
  const deployStep = deploySteps.find(step => step.id === "deploy")!;
  const verifyLiveStep = deploySteps.find(step => step.name === "Verify live deployment")!;

  const runEvidenceCheck = (omit?: string) => {
    const dir = mkdtempSync(join(temp, "evidence-"));
    const files: Record<string, string> = {
      "site/dist/index.html": "<!doctype html><main>kiku</main>",
      "site/dist/report/audit.html": "<!doctype html><main>audit</main>",
      "site/dist/.well-known/llms.txt": "# kiku\n",
      "site/dist/report/check.json": JSON.stringify({ errors: 0 }),
      "site/dist/report/verify.json": JSON.stringify({ routes: [{ route: "/" }] }),
    };
    for (const [rel, body] of Object.entries(files)) {
      if (rel === omit) continue;
      const full = join(dir, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, body);
    }
    return spawnSync("bash", ["-e", "-c", verifyEvidenceStep.run!], { cwd: dir, encoding: "utf8" });
  };
  expect(runEvidenceCheck().status).toBe(0);
  for (const requiredFile of ["site/dist/index.html", "site/dist/report/audit.html", "site/dist/.well-known/llms.txt"]) {
    expect(runEvidenceCheck(requiredFile).status).not.toBe(0);
  }

  const runConfigCheck = (overrides: Record<string, string>) => {
    const outPath = join(temp, `github-output-${Math.random().toString(36).slice(2)}`);
    writeFileSync(outPath, "");
    const res = spawnSync("bash", ["-c", configStep.run!], {
      cwd: temp,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", GITHUB_OUTPUT: outPath, ...overrides },
    });
    return { status: res.status, stdout: res.stdout, output: read(outPath).trim() };
  };
  const missingToken = runConfigCheck({ REPOSITORY: "sakimyto/kiku", TOKEN: "", ACCOUNT_ID: "acct" });
  expect(missingToken.status).toBe(1);
  expect(missingToken.stdout).toContain("::error::");
  expect(missingToken.stdout).toContain("secrets.CLOUDFLARE_API_TOKEN");

  const missingAccount = runConfigCheck({ REPOSITORY: "sakimyto/kiku", TOKEN: "tok", ACCOUNT_ID: "" });
  expect(missingAccount.status).toBe(1);
  expect(missingAccount.stdout).toContain("::error::");
  expect(missingAccount.stdout).toContain("vars.CLOUDFLARE_ACCOUNT_ID");

  const forkSkip = runConfigCheck({ REPOSITORY: "contributor/kiku", TOKEN: "", ACCOUNT_ID: "" });
  expect(forkSkip.status).toBe(0);
  expect(forkSkip.stdout).toContain("::notice::Skipping site deployment");
  expect(forkSkip.output).toBe("");

  const configured = runConfigCheck({ REPOSITORY: "sakimyto/kiku", TOKEN: "tok", ACCOUNT_ID: "acct" });
  expect(configured.status).toBe(0);
  expect(configured.output).toBe("enabled=true");

  const runStubbedStep = (script: string, npmStubBody: string, extraEnv: Record<string, string> = {}) => {
    const caseDir = mkdtempSync(join(temp, "deploy-step-"));
    const binDir = join(caseDir, "bin");
    const runnerTemp = join(caseDir, "runner-temp");
    const outPath = join(caseDir, "github-output");
    mkdirSync(binDir, { recursive: true });
    mkdirSync(runnerTemp, { recursive: true });
    writeFileSync(outPath, "");
    const stubPath = join(binDir, "npm");
    writeFileSync(stubPath, `#!/usr/bin/env bash\nset -euo pipefail\n${npmStubBody}\n`);
    chmodSync(stubPath, 0o755);
    const res = spawnSync("bash", ["-c", script], {
      cwd: caseDir,
      encoding: "utf8",
      env: {
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
        RUNNER_TEMP: runnerTemp,
        GITHUB_OUTPUT: outPath,
        DEPLOY_VERIFY_DELAY_SECONDS: "0",
        ...extraEnv,
      },
    });
    return { status: res.status, stdout: res.stdout, stderr: res.stderr, output: read(outPath).trim() };
  };

  const validUuid = "5b6a5839-b0d5-439d-920f-78423766b86a";
  const otherUuid = "9d8a1aa9-4b6a-49ac-b661-89f1e21e221f";

  const deployOk = runStubbedStep(
    deployStep.run!,
    `printf '%s\n' '{"type":"wrangler-session","version":1}' '{"type":"deploy","version":1,"worker_name":"kiku-site","version_id":"${validUuid}"}' > "$WRANGLER_OUTPUT_FILE_PATH"`,
  );
  expect(deployOk.status).toBe(0);
  expect(deployOk.output).toBe(`version_id=${validUuid}`);

  for (const badPayload of [
    `{"type":"deploy","version":1,"worker_name":"kiku-site","version_id":"-"}`,
    `{"type":"deploy","version":1,"worker_name":"kiku-site","version_id":null}`,
    `{"type":"deploy","version":1,"worker_name":"other-worker","version_id":"${validUuid}"}`,
    `{"type":"wrangler-session","version":1}`,
  ]) {
    const deployBad = runStubbedStep(deployStep.run!, `printf '%s\n' '${badPayload}' > "$WRANGLER_OUTPUT_FILE_PATH"`);
    expect(deployBad.status).toBe(1);
    expect(deployBad.stderr).toContain("::error::");
    expect(deployBad.output).toBe("");
  }

  const deployCliFail = runStubbedStep(
    deployStep.run!,
    `printf '%s\n' '{"type":"deploy","version":1,"worker_name":"kiku-site","version_id":"${validUuid}"}' > "$WRANGLER_OUTPUT_FILE_PATH"\nexit 1`,
  );
  expect(deployCliFail.status).toBe(1);
  expect(deployCliFail.output).toBe("");

  const verifyLiveOk = runStubbedStep(
    verifyLiveStep.run!,
    `printf '%s' '${JSON.stringify([
      { created_on: "2026-12-09T03:00:00Z", versions: [{ version_id: otherUuid, percentage: 100 }] },
      { created_on: "2026-12-09T04:11:31.329205Z", versions: [{ version_id: validUuid, percentage: 100 }] },
    ])}'`,
    { EXPECTED_VERSION_ID: validUuid },
  );
  expect(verifyLiveOk.status).toBe(0);
  expect(verifyLiveOk.stdout).toContain(`Verified live deployment 100%: ${validUuid}`);

  const verifyRolledBack = runStubbedStep(
    verifyLiveStep.run!,
    `printf '%s' '${JSON.stringify([
      { created_on: "2026-12-09T04:11:31Z", versions: [{ version_id: validUuid, percentage: 100 }] },
      { created_on: "2026-12-09T04:12:00Z", versions: [{ version_id: otherUuid, percentage: 100 }] },
    ])}'`,
    { EXPECTED_VERSION_ID: validUuid },
  );
  expect(verifyRolledBack.status).toBe(1);
  expect(verifyRolledBack.stdout).toContain("::error::");

  const verifyPartialPct = runStubbedStep(
    verifyLiveStep.run!,
    `printf '%s' '${JSON.stringify([
      { created_on: "2026-12-09T04:11:31Z", versions: [{ version_id: validUuid, percentage: 99 }, { version_id: otherUuid, percentage: 1 }] },
    ])}'`,
    { EXPECTED_VERSION_ID: validUuid },
  );
  expect(verifyPartialPct.status).toBe(1);
  expect(verifyPartialPct.stdout).toContain("::error::");

  const verifyRetrySuccess = runStubbedStep(
    verifyLiveStep.run!,
    `count_file="$RUNNER_TEMP/attempts"
n=$(cat "$count_file" 2>/dev/null || echo 0)
n=$((n + 1))
printf '%s' "$n" > "$count_file"
if (( n == 1 )); then exit 1; fi
printf '%s' '${JSON.stringify({ deployments: [{ created_on: "2026-12-09T04:11:31Z", versions: [{ version_id: validUuid, percentage: 100 }] }] })}'`,
    { EXPECTED_VERSION_ID: validUuid },
  );
  expect(verifyRetrySuccess.status).toBe(0);
  expect(verifyRetrySuccess.stdout).toContain(`Verified live deployment 100%: ${validUuid}`);
}, 20_000);

test("release workflow stages via OIDC without NPM_TOKEN, enforces npm >= 11.15.0, and supports token fallback", () => {
  if (process.platform === "win32") return;
  const release = Bun.YAML.parse(read(join(root, ".github/workflows/release.yml"))) as Workflow;
  const npmStep = release.jobs.publish!.steps.find(step => step.name === "Stage or publish to npm with provenance")!;

  const runPublish = (npmVersion: string, token: string) => {
    const caseDir = mkdtempSync(join(temp, "release-npm-"));
    const binDir = join(caseDir, "bin");
    const runnerTemp = join(caseDir, "runner-temp");
    const summaryPath = join(caseDir, "summary.md");
    const logPath = join(caseDir, "npm-calls.log");
    mkdirSync(binDir, { recursive: true });
    mkdirSync(runnerTemp, { recursive: true });
    mkdirSync(join(caseDir, ".release"), { recursive: true });
    writeFileSync(join(caseDir, ".release", "sakimyto-kiku-0.1.3.tgz"), "stub");
    writeFileSync(summaryPath, "");
    writeFileSync(logPath, "");
    const stubPath = join(binDir, "npm");
    writeFileSync(
      stubPath,
      `#!/usr/bin/env bash
set -euo pipefail
if [[ "\${1:-}" == "--version" ]]; then echo "${npmVersion}"; exit 0; fi
printf '%s\\n' "$*" >> "${logPath}"
`,
    );
    chmodSync(stubPath, 0o755);
    const res = spawnSync("bash", ["-c", npmStep.run!], {
      cwd: caseDir,
      encoding: "utf8",
      env: {
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
        RUNNER_TEMP: runnerTemp,
        GITHUB_STEP_SUMMARY: summaryPath,
        NPM_TOKEN: token,
        RELEASE_TAG: "v0.1.3",
      },
    });
    return {
      status: res.status,
      stderr: res.stderr,
      calls: read(logPath).trim(),
      summary: read(summaryPath),
      npmrcExists: existsSync(join(runnerTemp, "kiku-publish.npmrc")),
    };
  };

  const oidcOk = runPublish("11.19.1", "");
  expect(oidcOk.status).toBe(0);
  expect(oidcOk.calls).toBe("stage publish .release/sakimyto-kiku-0.1.3.tgz --provenance --access public");
  expect(oidcOk.npmrcExists).toBe(false);
  expect(oidcOk.summary).toContain("npm Staged Release (v0.1.3)");
  expect(oidcOk.summary).toContain("https://www.npmjs.com/package/@sakimyto/kiku");

  for (const oldVer of ["11.14.1", "11.5.1", "10.99.99"]) {
    const oidcOldNpm = runPublish(oldVer, "");
    expect(oidcOldNpm.status).toBe(1);
    expect(oidcOldNpm.stderr).toContain("npm >= 11.15.0");
    expect(oidcOldNpm.calls).toBe("");
  }

  for (const badVer of ["garbage", "11.15.0-beta.0", ""]) {
    const oidcBadNpm = runPublish(badVer, "");
    expect(oidcBadNpm.status).toBe(1);
    expect(oidcBadNpm.stderr).toContain("Unrecognized npm version");
    expect(oidcBadNpm.calls).toBe("");
  }

  const oidcMinOk = runPublish("11.15.0", "");
  expect(oidcMinOk.status).toBe(0);
  expect(oidcMinOk.calls).toBe("stage publish .release/sakimyto-kiku-0.1.3.tgz --provenance --access public");

  const oidcMajorOk = runPublish("12.0.0", "");
  expect(oidcMajorOk.status).toBe(0);
  expect(oidcMajorOk.calls).toBe("stage publish .release/sakimyto-kiku-0.1.3.tgz --provenance --access public");

  const tokenFallback = runPublish("11.19.1", "dummy-token");
  expect(tokenFallback.status).toBe(0);
  expect(tokenFallback.calls).toBe("publish .release/sakimyto-kiku-0.1.3.tgz --provenance --access public");
  expect(tokenFallback.npmrcExists).toBe(true);
  expect(tokenFallback.summary).toBe("");
}, 20_000);
