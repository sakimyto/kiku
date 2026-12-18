import { expect, test } from "bun:test";
import { auditStatus, workflowFindings } from "../scripts/audit/daily-security.ts";

const workflow = (uses: string, permissions = "contents: read", event = "pull_request") => `
on: ${event}
permissions: { ${permissions} }
jobs:
  verify:
    steps:
      - uses: ${uses}
`;
const path = ".github/workflows/ci.yml";
const sha = "0123456789abcdef0123456789abcdef01234567";

test("audit only passes on a successful, shaped and empty advisory response", () => {
  expect([
    auditStatus(0, "{}"),
    auditStatus(0, "[]"),
    auditStatus(0, ""),
    auditStatus(1, "{}"),
    auditStatus(0, '{"error":"registry unavailable"}'),
    auditStatus(1, '{"example":[{"severity":"high"}]}'),
    auditStatus(0, '{"example":[{"severity":"moderate"}]}'),
  ]).toEqual(["clear", "unverified", "unverified", "unverified", "unverified", "finding", "finding"]);
});

test("only pinned actions and read-only PR workflows meet the policy", () => {
  expect(workflowFindings(path, workflow(`actions/checkout@${sha}`))).toEqual([]);
  expect(workflowFindings(path, workflow("./.github/actions/example"))).toEqual([]);
  expect(workflowFindings(path, workflow("actions/checkout@v7"))).toContain("unpinned-uses");
  expect(workflowFindings(path, workflow("docker://example:v1"))).toContain("unpinned-uses");
  expect(workflowFindings(path, workflow(`actions/checkout@${sha}`, "contents: write"))).toContain("workflow-permissions");
  expect(workflowFindings(path, workflow(`actions/checkout@${sha}`, "contents: read", "pull_request_target"))).toContain("elevated-trigger");
  expect(workflowFindings("action.yml", "runs: { steps: [{ uses: 'owner/action@main' }] }")).toContain("unpinned-uses");
});

test("the two release jobs cannot share write permissions or bypass their verification dependencies", () => {
  const release = ".github/workflows/release.yml";
  const guard = "startsWith(github.ref, 'refs/tags/v')";
  const githubGuard = "needs.verify.outputs.npm_tag == 'latest'";
  const publish = (guard: string, grants = "contents: read, id-token: write", events = "[push, workflow_dispatch]",
    needs = "[verify, cross-engine, consumer-smoke, xplat-native]") => `
on: ${events}
permissions: { contents: read }
jobs:
  publish:
    if: ${guard}
    needs: ${needs}
    permissions: { ${grants} }
`;
  const githubRelease = (guard: string, grants = "contents: write", needs = "[verify, publish]") => `
on: [push, workflow_dispatch]
permissions: { contents: read }
jobs:
  github-release:
    if: ${guard}
    needs: ${needs}
    permissions: { ${grants} }
`;
  expect(workflowFindings(release, publish(guard))).toEqual([]);
  expect(workflowFindings(release, publish("always()"))).toContain("job-permissions:publish");
  expect(workflowFindings(release, publish(guard, "contents: write, id-token: write"))).toContain("job-permissions:publish");
  expect(workflowFindings(release, publish(guard, undefined, "[push, pull_request]"))).toContain("job-permissions:publish");
  expect(workflowFindings(release, publish(guard, undefined, undefined, "[verify]"))).toContain("job-permissions:publish");
  expect(workflowFindings(path, publish(guard))).toContain("job-permissions:publish");
  expect(workflowFindings(release, githubRelease(githubGuard))).toEqual([]);
  expect(workflowFindings(release, githubRelease("always()"))).toContain("job-permissions:github-release");
  expect(workflowFindings(release, githubRelease(githubGuard, "contents: write, id-token: write"))).toContain("job-permissions:github-release");
  expect(workflowFindings(release, githubRelease(githubGuard, undefined, "[verify]"))).toContain("job-permissions:github-release");
});

test("public reports and comments cannot trigger workflows even with read-only permissions", () => {
  for (const event of ["issues", "[push, issue_comment]", "{ issues: { types: [edited] } }"]) {
    expect(workflowFindings(path, workflow(`actions/checkout@${sha}`, "contents: read", event)))
      .toContain("issue-trigger");
  }
});

test("MCP Registry OIDC publish is manual, main-only, validated, and strictly id-token scoped", () => {
  const mcpPath = ".github/workflows/publish-mcp-registry.yml";
  const downloadLine =
    'curl -fsSL "https://github.com/modelcontextprotocol/registry/releases/download/${MCP_PUBLISHER_VERSION}/mcp-publisher_linux_amd64.tar.gz" -o "$tmp/mcp-publisher.tar.gz"';
  const checksumLine = 'printf \'%s  %s\\n\' "$MCP_PUBLISHER_SHA256" "$tmp/mcp-publisher.tar.gz" | sha256sum -c -';
  const extractLine = 'tar -xzf "$tmp/mcp-publisher.tar.gz" -C "$tmp" mcp-publisher';
  const baseRefGuard = [
    'test "$GITHUB_REF" = "refs/heads/main"',
    'test "$GITHUB_REF_NAME" = "main"',
  ].join("\n");
  const baseValidate = [
    "set -euo pipefail",
    'tmp="$(mktemp -d)"',
    'trap \'rm -rf "$tmp"\' EXIT',
    downloadLine,
    checksumLine,
    extractLine,
    'test -x "$tmp/mcp-publisher"',
    '"$tmp/mcp-publisher" validate',
  ].join("\n");
  const basePublish = [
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
  ].join("\n");
  const mcpJob = (opts?: {
    guard?: string;
    grants?: string;
    events?: string;
    needs?: string;
    validateJobExtra?: string;
    refGuardRun?: string;
    validateStepExtra?: string;
    publishStepExtra?: string;
    validateRun?: string;
    publishRun?: string;
  }) => {
    const guard = opts?.guard ?? "github.ref == 'refs/heads/main'";
    const grants = opts?.grants ?? "contents: read, id-token: write";
    const events = opts?.events ?? "workflow_dispatch";
    const needs = opts?.needs ?? "[validate]";
    const refGuardRun = opts?.refGuardRun ?? baseRefGuard;
    const validateRun = opts?.validateRun ?? baseValidate;
    const publishRun = opts?.publishRun ?? basePublish;
    const pinnedEnv = `        env:
          MCP_PUBLISHER_VERSION: v1.8.36
          MCP_PUBLISHER_SHA256: 3d76bc8282264915d92b5a6ca4b9936f30ab4198224934252e1ca7938b10cde4`;
    return `
on: ${events}
permissions: { contents: read }
jobs:
  validate:
${opts?.validateJobExtra ? `    ${opts.validateJobExtra}\n` : ""}    steps:
      - uses: actions/checkout@${sha}
      - run: |
${refGuardRun.split("\n").map(line => `          ${line}`).join("\n")}
      - ${opts?.validateStepExtra ? `${opts.validateStepExtra}\n        ` : ""}run: |
${validateRun.split("\n").map(line => `          ${line}`).join("\n")}
${pinnedEnv}
  publish-mcp-registry:
    if: ${guard}
    needs: ${needs}
    permissions: { ${grants} }
    steps:
      - uses: actions/checkout@${sha}
      - ${opts?.publishStepExtra ? `${opts.publishStepExtra}\n        ` : ""}run: |
${publishRun.split("\n").map(line => `          ${line}`).join("\n")}
${pinnedEnv}
`;
  };
  expect(workflowFindings(mcpPath, mcpJob())).toEqual([]);
  expect(workflowFindings(mcpPath, mcpJob({ guard: "always()" }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ grants: "contents: write, id-token: write" }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ events: "[push, workflow_dispatch]" }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ needs: "[]" }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ validateStepExtra: "if: false" }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ validateStepExtra: "continue-on-error: true" }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ validateStepExtra: "continue-on-error: '${{ true }}'" }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ validateStepExtra: "shell: sh" }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ validateJobExtra: "continue-on-error: '${{ true }}'" }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ publishStepExtra: "if: false" }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ publishStepExtra: "continue-on-error: '${{ true }}'" }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ publishStepExtra: "shell: sh" }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ validateRun: baseValidate.replace(checksumLine, `# ${checksumLine}`) }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ publishRun: basePublish.replace(checksumLine, `# ${checksumLine}`) }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ validateRun: baseValidate.replace(checksumLine, `if false; then\n${checksumLine}\nfi`) }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ publishRun: basePublish.replace(checksumLine, `if false; then\n${checksumLine}\nfi`) }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ validateRun: baseValidate.replace(checksumLine, `exit 0\n${checksumLine}`) }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ publishRun: basePublish.replace(checksumLine, `exit 0\n${checksumLine}`) }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ validateRun: baseValidate.replace('"$tmp/mcp-publisher" validate', 'exit 0\n"$tmp/mcp-publisher" validate') }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ publishRun: basePublish.replace('"$tmp/mcp-publisher" publish', 'exit 0\n"$tmp/mcp-publisher" publish') }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ publishRun: basePublish.replace(checksumLine, `${checksumLine} || true`) }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ refGuardRun: baseRefGuard.replace('test "$GITHUB_REF" = "refs/heads/main"', '# test "$GITHUB_REF" = "refs/heads/main"') }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ validateRun: baseValidate.replace('"$tmp/mcp-publisher" validate', '# "$tmp/mcp-publisher" validate') }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob({ publishRun: basePublish.replace('"$tmp/mcp-publisher" publish', '# "$tmp/mcp-publisher" publish') }))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(path, mcpJob())).toContain("job-permissions:publish-mcp-registry");
});
