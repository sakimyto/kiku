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
  const mcpJob = (
    guard = "github.ref == 'refs/heads/main'",
    grants = "contents: read, id-token: write",
    events = "workflow_dispatch",
    needs = "[validate]",
  ) => `
on: ${events}
permissions: { contents: read }
jobs:
  validate:
    steps:
      - uses: actions/checkout@${sha}
  publish-mcp-registry:
    if: ${guard}
    needs: ${needs}
    permissions: { ${grants} }
    steps:
      - uses: actions/checkout@${sha}
`;
  expect(workflowFindings(mcpPath, mcpJob())).toEqual([]);
  expect(workflowFindings(mcpPath, mcpJob("always()"))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob(undefined, "contents: write, id-token: write"))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob(undefined, undefined, "[push, workflow_dispatch]"))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(mcpPath, mcpJob(undefined, undefined, undefined, "[]"))).toContain("job-permissions:publish-mcp-registry");
  expect(workflowFindings(path, mcpJob())).toContain("job-permissions:publish-mcp-registry");
});
