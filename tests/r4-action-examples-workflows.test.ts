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
interface Job { steps: Step[]; permissions?: Record<string, string>; needs?: string | string[]; if?: string; "timeout-minutes"?: number }
interface Workflow { permissions: Record<string, string>; jobs: Record<string, Job> }

test("action and workflows pin dependencies and limit input and permission scope", () => {
  const yaml = (path: string) => Bun.YAML.parse(read(join(root, path)));
  const action = yaml("action.yml") as { inputs: Record<string, unknown>; runs: { steps: Step[] } };
  const ci = yaml(".github/workflows/ci.yml") as Workflow;
  const release = yaml(".github/workflows/release.yml") as Workflow;
  const site = yaml(".github/workflows/deploy-site.yml") as Workflow;
  for (const workflow of [release, site]) expect(workflow.permissions).toEqual({ contents: "read" });
  for (const sharedJob of ["verify", "cross-engine", "consumer-smoke", "xplat-native"] as const) {
    const ciTimeout = ci.jobs[sharedJob]?.["timeout-minutes"];
    const releaseTimeout = release.jobs[sharedJob]?.["timeout-minutes"];
    expect(typeof ciTimeout).toBe("number");
    expect(typeof releaseTimeout).toBe("number");
    expect(releaseTimeout!).toBeGreaterThanOrEqual(ciTimeout!);
  }
  const publish = release.jobs.publish!;
  expect(publish.permissions).toEqual({ contents: "read", "id-token": "write" });
  const githubRelease = release.jobs["github-release"]!;
  expect(githubRelease.permissions).toEqual({ contents: "write" });
  expect(githubRelease.needs).toEqual(["verify", "publish"]);
  expect(githubRelease.if).toBe("needs.verify.outputs.npm_tag == 'latest'");
  expect(publish.needs).toEqual(["verify", "cross-engine", "consumer-smoke", "xplat-native"]);
  expect(site.jobs.deploy!.needs).toBe("verify-site");
  expect(site.jobs.deploy!.if).toBe("github.ref == 'refs/heads/main'");
  const jobs = [...Object.values(release.jobs), ...Object.values(site.jobs)];
  for (const job of jobs) if (job !== publish && job !== githubRelease) expect(job.permissions).toBeUndefined();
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
  const releasePlaywrightStep = releaseVerifySteps.find(step => step.name === "Install Playwright browsers")!;
  expect(releasePlaywrightStep.run).toContain("playwright-core install --with-deps chromium firefox webkit");
  const releaseCheckStep = releaseVerifySteps.find(step => step.run?.includes("invariants-summary.ts --check"))!;
  expect(releaseCheckStep.run).toContain("bun run scripts/sync-catalog.ts --check");
  const releaseNpmStep = publish.steps.find(step => step.name === "Publish verified tarball to npm via OIDC")!;
  expect(releaseNpmStep.env).toEqual({
    RELEASE_VERSION: "${{ needs.verify.outputs.version }}",
    NPM_TAG: "${{ needs.verify.outputs.npm_tag }}",
  });
  expect(releaseNpmStep.run).not.toMatch(/npm stage|NPM_TOKEN|NODE_AUTH_TOKEN/);
  expect(releaseNpmStep.run).not.toMatch(/\$\{\{/);
  const releaseGhStep = githubRelease.steps.find(step => step.name === "Publish GitHub Release")!;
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

test("release workflow calls only direct npm publish and fails closed without a release channel", () => {
  if (process.platform === "win32") return;
  const release = Bun.YAML.parse(read(join(root, ".github/workflows/release.yml"))) as Workflow;
  const npmStep = release.jobs.publish!.steps.find(step => step.name === "Publish verified tarball to npm via OIDC");
  expect(npmStep?.run).toBeDefined();

  const stub = [
    'npm() {',
    '  test -z "${NODE_AUTH_TOKEN+x}${NPM_TOKEN+x}${NPM_CONFIG_USERCONFIG+x}" || return 91',
    '  printf "%s\\n" "$@"',
    '  return "$STUB_EXIT"',
    '}',
  ].join("\n");
  const runPublish = (env: Record<string, string>, stubExit = 0) => spawnSync("bash", ["-c", stub + "\n" + npmStep!.run!], {
    cwd: temp,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", STUB_EXIT: String(stubExit), ...env },
  });
  for (const [version, tag] of [["0.1.8", "latest"], ["0.1.9-oidc.0", "oidc-smoke"], ["0.1.9-beta.0", "beta"]] as const) {
    const env = { RELEASE_VERSION: version, NPM_TAG: tag };
    const result = runPublish(env);
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split("\n")).toEqual([
      "publish", `.release/sakimyto-kiku-${version}.tgz`, "--provenance", "--access", "public",
      "--tag", tag, "--registry", "https://registry.npmjs.org/",
    ]);
    expect(runPublish(env, 19).status).toBe(19);
  }
  for (const env of [
    { RELEASE_VERSION: "0.1.8", NPM_TAG: "" },
    { RELEASE_VERSION: "0.1.8", NPM_TAG: "unexpected" },
    { RELEASE_VERSION: "0.1.9-beta.0", NPM_TAG: "latest" },
    { RELEASE_VERSION: "0.1.9-beta.0", NPM_TAG: "oidc-smoke" },
    { RELEASE_VERSION: "0.1.8", NPM_TAG: "beta" },
    { RELEASE_VERSION: "0.1.9-beta.0/other", NPM_TAG: "beta" },
    { RELEASE_VERSION: "0.1.8" },
    { NPM_TAG: "latest" },
  ] as Record<string, string>[]) {
    const result = runPublish(env);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
  }
});

test("Gate B3 exposes optional crawl and phone inputs with inert defaults", () => {
  const action = Bun.YAML.parse(read(join(root, "action.yml"))) as { inputs: Record<string, { default: string }> };
  expect(action.inputs).toMatchObject({
    "emulate-iphone": { default: "false" }, crawl: { default: "false" }, "max-routes": { default: "" }, "block-mutations": { default: "" },
  });
});

function runCrawlAction(mode: string, crawl: string, max: string, block: string, phone = "false") {
  mkdirSync(join(temp, "dist"));
  mkdirSync(join(temp, "node_modules/playwright-core"), { recursive: true });
  writeFileSync(join(temp, "node_modules/playwright-core/package.json"), "{}");
  cpSync(join(root, "package.json"), join(temp, "package.json"));
  writeFileSync(join(temp, "dist/cli.js"), 'console.log(JSON.stringify({runs:[],args:process.argv.slice(2)}))');
  return spawnSync("node", [runner], { cwd: temp, encoding: "utf8", env: {
    ...actionEnv(), INPUT_MODE: mode, INPUT_URL: "http://127.0.0.1:3000", INPUT_CRAWL: crawl,
    INPUT_MAX_ROUTES: max, INPUT_BLOCK_MUTATIONS: block, INPUT_EMULATE_IPHONE: phone,
  } });
}

for (const [mode, block] of [["verify", "always"], ["verify", "probe-only"], ["audit", ""]] as const) {
  test(`Gate B3 forwards crawl options for ${mode} ${block}`, () => {
    const result = runCrawlAction(mode, "true", "12", block);
    expect(result.status, result.stderr).toBe(0);
    const { args } = JSON.parse(read(join(temp, "kiku-results.sarif")));
    expect(args).not.toContain("--emulate-iphone");
    expect(args).toContain("--crawl");
    expect(args).toContain("--max-routes=12");
    if (block) expect(args).toContain("--block-mutations=" + block);
  });
}

for (const [mode, crawl, max, block] of [
  ["check", "true", "", ""], ["audit", "true", "1", "always"], ["verify", "false", "1", ""],
  ["verify", "yes", "", ""], ["verify", "true", "0", ""], ["audit", "true", "01", ""],
  ["verify", "true", "4 --help", ""], ["verify", "true", "", "never"],
] as const) {
  test(`Gate B3 rejects invalid Action inputs ${mode} ${crawl} ${max} ${block}`, () => {
    expect(runCrawlAction(mode, crawl, max, block).status).toBe(2);
    expect(existsSync(join(temp, "kiku-results.sarif"))).toBe(false);
  });
}

test("Action validates the phone input as a literal boolean", () => {
  const result = runCrawlAction("verify", "false", "", "", "true --crawl");
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("EMULATE_IPHONE");
  expect(existsSync(join(temp, "kiku-results.sarif"))).toBe(false);
});
