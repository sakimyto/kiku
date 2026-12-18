import { existsSync, lstatSync, readFileSync } from "node:fs";

type Status = "clear" | "finding" | "unverified";
const isRecord = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

export function auditStatus(code: number, output: string): Status {
  try {
    const data: unknown = JSON.parse(output);
    if (!isRecord(data)) return "unverified";
    const groups = Object.values(data);
    if (groups.some(xs => !Array.isArray(xs) || xs.length === 0 || xs.some(x =>
      !isRecord(x) || typeof x.severity !== "string" || !/^(info|low|moderate|high|critical)$/.test(x.severity),
    ))) return "unverified";
    if (groups.length > 0) return "finding";
    return code === 0 ? "clear" : "unverified";
  } catch {
    return "unverified";
  }
}

const releasePath = ".github/workflows/release.yml";
const mcpRegistryPath = ".github/workflows/publish-mcp-registry.yml";
const readOnly = (value: unknown) => value === "read-all" ||
  (isRecord(value) && Object.values(value).every(level => level === "read" || level === "none"));
const pinned = (ref: unknown) => typeof ref === "string" && (
  ref.startsWith("./") || /^docker:\/\/[^\s]+@sha256:[a-f0-9]{64}$/i.test(ref) ||
  /^[^\s@/]+\/[^\s@]+@[a-f0-9]{40}$/i.test(ref)
);

export function workflowFindings(path: string, contents: string): string[] {
  const config: unknown = Bun.YAML.parse(contents);
  if (!isRecord(config)) throw new Error("Configuration must be a mapping");
  const findings = new Set<string>();
  function checkUses(value: unknown) {
    if (isRecord(value) && Object.hasOwn(value, "uses") && !pinned(value.uses)) findings.add("unpinned-uses");
  }
  function checkSteps(value: unknown) {
    if (Array.isArray(value)) value.forEach(checkUses);
  }
  if (!path.startsWith(".github/workflows/")) {
    if (!isRecord(config.runs)) throw new Error("Missing action runs");
    checkSteps(config.runs.steps);
    return [...findings];
  }
  if (!isRecord(config.jobs)) throw new Error("Missing workflow jobs");
  const events = typeof config.on === "string" ? [config.on] : Array.isArray(config.on) ? config.on :
    isRecord(config.on) ? Object.keys(config.on) : [];
  if (!events.length || events.some(event => typeof event !== "string")) throw new Error("Missing workflow events");
  if (events.includes("issues") || events.includes("issue_comment")) findings.add("issue-trigger");
  if (events.includes("pull_request_target") || events.includes("workflow_run")) findings.add("elevated-trigger");
  if (!readOnly(config.permissions)) findings.add("workflow-permissions");
  for (const [id, job] of Object.entries(config.jobs)) {
    if (!isRecord(job)) throw new Error("Invalid workflow job");
    checkUses(job);
    checkSteps(job.steps);
    if (!Object.hasOwn(job, "permissions") || readOnly(job.permissions)) continue;
    const grants = job.permissions;
    const releaseEvent = path === releasePath && events.every(event => event === "push" || event === "workflow_dispatch");
    const needs = job.needs;
    const exactNeeds = (expected: string[]) => Array.isArray(needs) &&
      needs.length === expected.length && expected.every(id => needs.includes(id));
    const releasePublish = releaseEvent && id === "publish" &&
      job.if === "startsWith(github.ref, 'refs/tags/v')" &&
      exactNeeds(["verify", "cross-engine", "consumer-smoke", "xplat-native"]) &&
      isRecord(grants) && Object.keys(grants).length === 2 &&
      grants.contents === "read" && grants["id-token"] === "write";
    const githubRelease = releaseEvent && id === "github-release" &&
      job.if === "needs.verify.outputs.npm_tag == 'latest'" &&
      exactNeeds(["verify", "publish"]) &&
      isRecord(grants) && Object.keys(grants).length === 1 && grants.contents === "write";
    const activeLines = (run: string) =>
      run.split(/\r?\n/).map(line => line.trim()).filter(line => line.length > 0 && !line.startsWith("#"));
    const noContinueOnError = (obj: Record<string, unknown>) =>
      !Object.hasOwn(obj, "continue-on-error") || obj["continue-on-error"] === false;
    const hasPinnedPublisherEnv = (step: Record<string, unknown>) =>
      isRecord(step.env) &&
      typeof step.env.MCP_PUBLISHER_VERSION === "string" &&
      /^v\d+\.\d+\.\d+$/.test(step.env.MCP_PUBLISHER_VERSION) &&
      typeof step.env.MCP_PUBLISHER_SHA256 === "string" &&
      /^[a-f0-9]{64}$/.test(step.env.MCP_PUBLISHER_SHA256);
    const hasExactLines = (steps: unknown, expected: string[], requirePinnedEnv = false) =>
      Array.isArray(steps) && steps.some(step => {
        if (!isRecord(step) || typeof step.run !== "string") return false;
        if (Object.hasOwn(step, "if") || Object.hasOwn(step, "shell") || !noContinueOnError(step)) return false;
        if (requirePinnedEnv && !hasPinnedPublisherEnv(step)) return false;
        const lines = activeLines(step.run);
        return lines.length === expected.length && lines.every((line, index) => line === expected[index]);
      });
    const validateJob = isRecord(config.jobs.validate) ? config.jobs.validate : null;
    const downloadLine =
      'curl -fsSL "https://github.com/modelcontextprotocol/registry/releases/download/${MCP_PUBLISHER_VERSION}/mcp-publisher_linux_amd64.tar.gz" -o "$tmp/mcp-publisher.tar.gz"';
    const checksumLine = 'printf \'%s  %s\\n\' "$MCP_PUBLISHER_SHA256" "$tmp/mcp-publisher.tar.gz" | sha256sum -c -';
    const extractLine = 'tar -xzf "$tmp/mcp-publisher.tar.gz" -C "$tmp" mcp-publisher';
    const mcpRegistryValidated = !!validateJob &&
      !Object.hasOwn(validateJob, "if") &&
      noContinueOnError(validateJob) &&
      hasExactLines(validateJob.steps, [
        'test "$GITHUB_REF" = "refs/heads/main"',
        'test "$GITHUB_REF_NAME" = "main"',
      ]) &&
      hasExactLines(validateJob.steps, [
        "set -euo pipefail",
        'tmp="$(mktemp -d)"',
        'trap \'rm -rf "$tmp"\' EXIT',
        downloadLine,
        checksumLine,
        extractLine,
        'test -x "$tmp/mcp-publisher"',
        '"$tmp/mcp-publisher" validate',
      ], true);
    const mcpRegistryPublished = noContinueOnError(job) && hasExactLines(job.steps, [
      "set -euo pipefail",
      'test "$GITHUB_REF" = "refs/heads/main"',
      'test "$GITHUB_REF_NAME" = "main"',
      'tmp="$(mktemp -d)"',
      'trap \'rm -rf "$tmp"\' EXIT',
      downloadLine,
      checksumLine,
      extractLine,
      'test -x "$tmp/mcp-publisher"',
      '"$tmp/mcp-publisher" login github-oidc',
      '"$tmp/mcp-publisher" publish',
    ], true);
    const mcpRegistryPublish = path === mcpRegistryPath &&
      events.length === 1 && events[0] === "workflow_dispatch" &&
      id === "publish-mcp-registry" &&
      job.if === "github.ref == 'refs/heads/main'" &&
      exactNeeds(["validate"]) &&
      mcpRegistryValidated && mcpRegistryPublished &&
      isRecord(grants) && Object.keys(grants).length === 2 &&
      grants.contents === "read" && grants["id-token"] === "write";
    if (!releasePublish && !githubRelease && !mcpRegistryPublish) findings.add(`job-permissions:${id}`);
  }
  return [...findings];
}

function run(args: string[], options?: { stdin?: Buffer; env?: Record<string, string | undefined> }) {
  return Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe", timeout: 90_000, ...options });
}

const listedPaths = (output: Buffer) => output.toString("utf8").split("\0").filter(Boolean);
function inspectWorkflows(): { status: Status; files: number; findings: string[] } {
  const source = run(["git", "ls-files", "--deduplicate", "-z", "--", ".github/workflows", ":(glob)**/action.yml", ":(glob)**/action.yaml"]);
  if (source.exitCode !== 0) throw new Error("Cannot enumerate workflows");
  const paths = listedPaths(source.stdout).filter(path => /\.ya?ml$/.test(path));
  if (!paths.some(path => path.startsWith(".github/workflows/"))) throw new Error("No workflow coverage");
  const findings = paths.flatMap(path => {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 512_000) throw new Error("Unsupported workflow source");
    return workflowFindings(path, readFileSync(path, "utf8")).map(reason => `${path}: ${reason}`);
  });
  return { status: findings.length ? "finding" : "clear", files: paths.length, findings };
}

function secrets(args: string[], stdin?: Buffer): Status {
  if ([".gitleaks.toml", ".gitleaksignore"].some(existsSync)) return "unverified";
  const executable = process.env.GITLEAKS_BIN ?? "gitleaks";
  const env = { ...process.env };
  delete env.GITLEAKS_CONFIG;
  delete env.GITLEAKS_CONFIG_TOML;
  const result = run([executable, ...args, "--exit-code=23", "--redact=100", "--ignore-gitleaks-allow", "--no-banner", "--log-level=error"], { stdin, env });
  return result.exitCode === 0 ? "clear" : result.exitCode === 23 ? "finding" : "unverified";
}

function check(fn: () => Status): Status {
  try { return fn(); } catch { return "unverified"; }
}

if (import.meta.main) {
  const workflowOnly = process.argv.includes("--workflow-only");
  const workflows = (() => {
    try { return inspectWorkflows(); }
    catch { return { status: "unverified" as const, files: 0, findings: [] }; }
  })();
  const checks: Record<string, Status> = { workflows: workflows.status };
  if (!workflowOnly) {
    checks.dependencies = check(() => {
      if (!lstatSync("bun.lock").isFile()) return "unverified";
      const result = run([process.execPath, "audit", "--json"]);
      return auditStatus(result.exitCode, result.stdout.toString("utf8"));
    });
    checks.committedSecrets = check(() => secrets(["git", "--log-opts=HEAD", "."]));
    checks.stagedSecrets = check(() => {
      const diff = run(["git", "diff", "--cached", "--no-ext-diff", "--no-textconv", "--"]);
      return diff.exitCode === 0 ? secrets(["stdin"], diff.stdout) : "unverified";
    });
  }
  console.log(JSON.stringify({ checks, workflowsScanned: workflows.files, workflowFindings: workflows.findings }));
  process.exitCode = Object.values(checks).includes("unverified") ? 2 : Object.values(checks).includes("finding") ? 1 : 0;
}
