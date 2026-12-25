import { accessSync, constants, existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { posix, win32 } from "node:path";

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
const normScript = (script: string) => script.replace(/\r\n/g, "\n").trim();
const mcpPublisherPrelude = [
  "set -euo pipefail",
  'tmp="$(mktemp -d)"',
  'trap \'rm -rf "$tmp"\' EXIT',
  'curl -fsSL "https://github.com/modelcontextprotocol/registry/releases/download/${MCP_PUBLISHER_VERSION}/mcp-publisher_linux_amd64.tar.gz" -o "$tmp/mcp-publisher.tar.gz"',
  'printf \'%s  %s\\n\' "$MCP_PUBLISHER_SHA256" "$tmp/mcp-publisher.tar.gz" | sha256sum -c -',
  'tar -xzf "$tmp/mcp-publisher.tar.gz" -C "$tmp" mcp-publisher',
  'test -x "$tmp/mcp-publisher"',
];

export const mcpRegistryExpected = {
  actions: {
    checkout: "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
    setupNode: "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce",
  },
  runs: {
    refGuard: [
      'test "$GITHUB_REF" = "refs/heads/main"',
      'test "$GITHUB_REF_NAME" = "main"',
    ].join("\n"),
    npmVerify: [
      "node -e '",
      '  const fs = require("node:fs");',
      '  const { execFileSync } = require("node:child_process");',
      '  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));',
      '  const server = JSON.parse(fs.readFileSync("server.json", "utf8"));',
      '  if (pkg.mcpName !== server.name) throw new Error("mcpName mismatch");',
      '  if (pkg.version !== server.version || server.packages?.[0]?.version !== pkg.version) {',
      '    throw new Error("server.json version mismatch");',
      "  }",
      '  const raw = execFileSync("npm", ["view", `${pkg.name}@${pkg.version}`, "version", "mcpName", "--json"], { encoding: "utf8" });',
      "  const published = JSON.parse(raw);",
      "  if (published.version !== pkg.version || published.mcpName !== pkg.mcpName) {",
      "    throw new Error(`Published npm metadata mismatch: ${raw}`);",
      "  }",
      "  console.log(`Verified npm ${pkg.name}@${published.version} mcpName=${published.mcpName}`);",
      "'",
    ].join("\n"),
    validatePublisher: [
      ...mcpPublisherPrelude,
      '"$tmp/mcp-publisher" validate',
    ].join("\n"),
    publishPublisher: [
      mcpPublisherPrelude[0],
      'test "$GITHUB_REF" = "refs/heads/main"',
      'test "$GITHUB_REF_NAME" = "main"',
      ...mcpPublisherPrelude.slice(1),
      '"$tmp/mcp-publisher" login github-oidc',
      '"$tmp/mcp-publisher" publish',
    ].join("\n"),
    readback: [
      "node -e '",
      '  const fs = require("node:fs");',
      '  const server = JSON.parse(fs.readFileSync("server.json", "utf8"));',
      "  const url = `https://registry.modelcontextprotocol.io/v0/servers?search=${encodeURIComponent(server.name)}`;",
      "  (async () => {",
      "    for (let attempt = 1; attempt <= 4; attempt++) {",
      "      const res = await fetch(url);",
      "      if (!res.ok) throw new Error(`Registry HTTP ${res.status}`);",
      "      const data = await res.json();",
      "      const hit = (data.servers ?? []).find(",
      "        (entry) => entry?.server?.name === server.name && entry?.server?.version === server.version,",
      "      );",
      "      if (hit) {",
      "        console.log(`Verified Official MCP Registry listing: ${hit.server.name}@${hit.server.version}`);",
      "        return;",
      "      }",
      "      if (attempt < 4) await new Promise((r) => setTimeout(r, 5000));",
      "    }",
      "    throw new Error(`Missing ${server.name}@${server.version} in Official MCP Registry`);",
      "  })().catch((err) => { console.error(err); process.exit(1); });",
      "'",
    ].join("\n"),
  },
} as const;

const onlyKeys = (obj: Record<string, unknown>, allowed: readonly string[]) =>
  Object.keys(obj).every(k => allowed.includes(k));
const exactKeys = (obj: Record<string, unknown>, expected: readonly string[]) =>
  Object.keys(obj).length === expected.length && expected.every(k => Object.hasOwn(obj, k));
const pinnedPublisherEnv = (step: Record<string, unknown>) => {
  if (!isRecord(step.env) || Object.keys(step.env).length !== 2) return null;
  const version = step.env.MCP_PUBLISHER_VERSION;
  const sha256 = step.env.MCP_PUBLISHER_SHA256;
  if (typeof version !== "string" || !/^v\d+\.\d+\.\d+$/.test(version)) return null;
  if (typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) return null;
  return { version, sha256 };
};
const checkUsesStep = (step: unknown, action: string, nodeVersion?: string) => {
  if (!isRecord(step) || step.uses !== action) return false;
  if (nodeVersion === undefined) return onlyKeys(step, ["name", "uses"]);
  return onlyKeys(step, ["name", "uses", "with"]) &&
    isRecord(step.with) &&
    exactKeys(step.with, ["node-version"]) &&
    step.with["node-version"] === nodeVersion;
};
const checkRunStep = (step: unknown, expectedRun: string, withPinnedEnv = false) => {
  if (!isRecord(step) || typeof step.run !== "string") return false;
  if (normScript(step.run) !== expectedRun) return false;
  return withPinnedEnv
    ? onlyKeys(step, ["name", "env", "run"]) && !!pinnedPublisherEnv(step)
    : onlyKeys(step, ["name", "run"]);
};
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
    const validateJob = isRecord(config.jobs.validate) ? config.jobs.validate : null;
    const validateSteps = validateJob && Array.isArray(validateJob.steps) ? validateJob.steps : null;
    const publishSteps = Array.isArray(job.steps) ? job.steps : null;
    const validateValid = !!validateJob &&
      onlyKeys(validateJob, ["timeout-minutes", "runs-on", "steps"]) &&
      validateJob["runs-on"] === "ubuntu-latest" &&
      !!validateSteps && validateSteps.length === 5 &&
      checkRunStep(validateSteps[0], mcpRegistryExpected.runs.refGuard) &&
      checkUsesStep(validateSteps[1], mcpRegistryExpected.actions.checkout) &&
      checkUsesStep(validateSteps[2], mcpRegistryExpected.actions.setupNode, "24") &&
      checkRunStep(validateSteps[3], mcpRegistryExpected.runs.npmVerify) &&
      checkRunStep(validateSteps[4], mcpRegistryExpected.runs.validatePublisher, true);
    const publishValid = onlyKeys(job, ["if", "needs", "timeout-minutes", "runs-on", "permissions", "steps"]) &&
      job["runs-on"] === "ubuntu-latest" &&
      !!publishSteps && publishSteps.length === 4 &&
      checkUsesStep(publishSteps[0], mcpRegistryExpected.actions.checkout) &&
      checkUsesStep(publishSteps[1], mcpRegistryExpected.actions.setupNode, "24") &&
      checkRunStep(publishSteps[2], mcpRegistryExpected.runs.publishPublisher, true) &&
      checkRunStep(publishSteps[3], mcpRegistryExpected.runs.readback);
    const validateEnv = validateValid ? pinnedPublisherEnv(validateSteps![4] as Record<string, unknown>) : null;
    const publishEnv = publishValid ? pinnedPublisherEnv(publishSteps![2] as Record<string, unknown>) : null;
    const mcpRegistryPublish = path === mcpRegistryPath &&
      onlyKeys(config, ["name", "on", "concurrency", "permissions", "jobs"]) &&
      exactKeys(config.jobs, ["validate", "publish-mcp-registry"]) &&
      events.length === 1 && events[0] === "workflow_dispatch" &&
      id === "publish-mcp-registry" &&
      job.if === "github.ref == 'refs/heads/main'" &&
      exactNeeds(["validate"]) &&
      !!validateEnv && !!publishEnv &&
      validateEnv.version === publishEnv.version &&
      validateEnv.sha256 === publishEnv.sha256 &&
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

const isExecutableFile = (path: string): boolean => {
  try {
    if (!statSync(path).isFile()) return false;
    if (process.platform !== "win32") accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

function detectGitCommonDir(): string | null {
  try {
    const result = run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (result.exitCode !== 0) return null;
    const dir = result.stdout.toString("utf8").trim();
    return dir || null;
  } catch {
    return null;
  }
}

export function resolveGitleaksBin(
  env: Record<string, string | undefined> = process.env,
  exists: (path: string) => boolean = existsSync,
  options?: { gitCommonDir?: string | null; cwd?: string; platform?: NodeJS.Platform },
): string {
  const explicit = env.GITLEAKS_BIN?.trim();
  if (explicit) return explicit;
  const platform = options?.platform ?? process.platform;
  const pathApi = platform === "win32" ? win32 : posix;
  const binName = platform === "win32" ? "gitleaks.exe" : "gitleaks";
  const pathValue = env.PATH ?? env.Path ?? "";
  for (const rawDir of pathValue.split(pathApi.delimiter)) {
    const dir = rawDir.trim();
    if (!dir) continue;
    const candidate = pathApi.join(dir, binName);
    if (exists(candidate)) return candidate;
  }
  const gitCommonDir = options?.gitCommonDir !== undefined ? options.gitCommonDir : detectGitCommonDir();
  const baseDir = gitCommonDir ?? options?.cwd ?? process.cwd();
  const fallbackCandidates = gitCommonDir
    ? [pathApi.resolve(baseDir, "../../_work/kiku-tools/bin", binName)]
    : [
        pathApi.resolve(baseDir, "../_work/kiku-tools/bin", binName),
        pathApi.resolve(baseDir, "../../_work/kiku-tools/bin", binName),
      ];
  if (platform !== "win32") {
    fallbackCandidates.push("/opt/homebrew/bin/gitleaks", "/usr/local/bin/gitleaks");
  }
  for (const candidate of fallbackCandidates) {
    if (exists(candidate)) return candidate;
  }
  return "gitleaks";
}

export function secrets(
  args: string[],
  stdin?: Buffer,
  env: Record<string, string | undefined> = process.env,
  exists: (path: string) => boolean = isExecutableFile,
  options?: { gitCommonDir?: string | null; cwd?: string; platform?: NodeJS.Platform },
): Status {
  if ([".gitleaks.toml", ".gitleaksignore"].some(existsSync)) return "unverified";
  const executable = resolveGitleaksBin(env, exists, options);
  const childEnv = { ...env };
  delete childEnv.GITLEAKS_CONFIG;
  delete childEnv.GITLEAKS_CONFIG_TOML;
  try {
    const result = run([executable, ...args, "--exit-code=23", "--redact=100", "--ignore-gitleaks-allow", "--no-banner", "--log-level=error"], { stdin, env: childEnv });
    return result.exitCode === 0 ? "clear" : result.exitCode === 23 ? "finding" : "unverified";
  } catch {
    return "unverified";
  }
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
