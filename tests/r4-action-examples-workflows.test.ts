import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
  expect(deployStep.run).toContain("version_id=");
  expect(deployStep.run).not.toMatch(/\$\{\{/);

  const verifyLiveStep = deploySteps.find(step => step.name === "Verify live deployment")!;
  expect(verifyLiveStep.if).toBe("steps.config.outputs.enabled == 'true'");
  expect(verifyLiveStep.env?.EXPECTED_VERSION_ID).toBe("${{ steps.deploy.outputs.version_id }}");
  expect(verifyLiveStep.run).toContain("wrangler deployments list --json");
  expect(verifyLiveStep.run).toContain("v.percentage === 100");
  expect(verifyLiveStep.run).not.toMatch(/\$\{\{/);

  if (process.platform !== "win32") {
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
  }
});
