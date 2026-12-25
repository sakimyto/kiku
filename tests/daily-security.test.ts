import { expect, test } from "bun:test";
import { auditStatus, mcpRegistryExpected, resolveGitleaksBin, secrets, workflowFindings } from "../scripts/audit/daily-security.ts";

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
  const checksumLine =
    'printf \'%s  %s\\n\' "$MCP_PUBLISHER_SHA256" "$tmp/mcp-publisher.tar.gz" | sha256sum -c -';
  const baseRefGuard = mcpRegistryExpected.runs.refGuard;
  const baseNpmVerify = mcpRegistryExpected.runs.npmVerify;
  const baseValidate = mcpRegistryExpected.runs.validatePublisher;
  const basePublish = mcpRegistryExpected.runs.publishPublisher;
  const baseReadback = mcpRegistryExpected.runs.readback;
  const setupNode = mcpRegistryExpected.actions.setupNode;
  const checkout = mcpRegistryExpected.actions.checkout;
  const defaultSha = "3d76bc8282264915d92b5a6ca4b9936f30ab4198224934252e1ca7938b10cde4";
  const indentRun = (text: string) => text.split("\n").map(line => `          ${line}`).join("\n");
  const mcpJob = (opts?: {
    guard?: string;
    grants?: string;
    events?: string;
    needs?: string;
    workflowExtra?: string;
    validateJobExtra?: string;
    publishJobExtra?: string;
    validateCheckoutExtra?: string;
    publishCheckoutExtra?: string;
    setupNodeWith?: string;
    swapPublishUses?: boolean;
    refGuardRun?: string;
    npmVerifyRun?: string;
    validateStepExtra?: string;
    publishStepExtra?: string;
    validateRun?: string;
    publishRun?: string;
    readbackRun?: string;
    validateEnvExtra?: string;
    publishSha256?: string;
    extraJob?: string;
    extraPublishStep?: string;
  }) => {
    const guard = opts?.guard ?? "github.ref == 'refs/heads/main'";
    const grants = opts?.grants ?? "contents: read, id-token: write";
    const events = opts?.events ?? "workflow_dispatch";
    const needs = opts?.needs ?? "[validate]";
    const nodeWith = opts?.setupNodeWith ?? 'node-version: "24"';
    const validateEnv = `        env:
          MCP_PUBLISHER_VERSION: v1.8.36
          MCP_PUBLISHER_SHA256: ${defaultSha}${opts?.validateEnvExtra ? `\n          ${opts.validateEnvExtra}` : ""}`;
    const publishEnv = `        env:
          MCP_PUBLISHER_VERSION: v1.8.36
          MCP_PUBLISHER_SHA256: ${opts?.publishSha256 ?? defaultSha}`;
    const publishCheckout = `      - uses: ${checkout}${opts?.publishCheckoutExtra ? `\n        ${opts.publishCheckoutExtra}` : ""}`;
    const publishSetup = `      - uses: ${setupNode}\n        with:\n          ${nodeWith}`;
    const publishFirstSteps = opts?.swapPublishUses
      ? `${publishSetup}\n${publishCheckout}`
      : `${publishCheckout}\n${publishSetup}`;
    return `
on: ${events}
permissions: { contents: read }
${opts?.workflowExtra ? `${opts.workflowExtra}\n` : ""}jobs:
  validate:
    runs-on: ubuntu-latest
${opts?.validateJobExtra ? `    ${opts.validateJobExtra}\n` : ""}    steps:
      - run: |
${indentRun(opts?.refGuardRun ?? baseRefGuard)}
      - uses: ${checkout}${opts?.validateCheckoutExtra ? `\n        ${opts.validateCheckoutExtra}` : ""}
      - uses: ${setupNode}
        with:
          ${nodeWith}
      - run: |
${indentRun(opts?.npmVerifyRun ?? baseNpmVerify)}
      - ${opts?.validateStepExtra ? `${opts.validateStepExtra}\n        ` : ""}run: |
${indentRun(opts?.validateRun ?? baseValidate)}
${validateEnv}
  publish-mcp-registry:
    if: ${guard}
    needs: ${needs}
    runs-on: ubuntu-latest
    permissions: { ${grants} }
${opts?.publishJobExtra ? `    ${opts.publishJobExtra}\n` : ""}    steps:
${publishFirstSteps}
      - ${opts?.publishStepExtra ? `${opts.publishStepExtra}\n        ` : ""}run: |
${indentRun(opts?.publishRun ?? basePublish)}
${publishEnv}
      - run: |
${indentRun(opts?.readbackRun ?? baseReadback)}${opts?.extraPublishStep ? `\n      - ${opts.extraPublishStep}` : ""}${opts?.extraJob ? `\n${opts.extraJob}` : ""}
`;
  };
  const err = "job-permissions:publish-mcp-registry";
  expect(workflowFindings(mcpPath, mcpJob())).toEqual([]);
  expect(workflowFindings(mcpPath, mcpJob({ guard: "always()" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ grants: "contents: write, id-token: write" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ events: "[push, workflow_dispatch]" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ needs: "[]" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ validateStepExtra: "if: false" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ validateStepExtra: "continue-on-error: true" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ validateStepExtra: "continue-on-error: '${{ true }}'" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ validateStepExtra: "shell: sh" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ validateJobExtra: "continue-on-error: '${{ true }}'" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ publishStepExtra: "if: false" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ publishStepExtra: "continue-on-error: '${{ true }}'" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ publishStepExtra: "shell: sh" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ workflowExtra: "defaults:\n  run:\n    shell: bash -n {0}" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ workflowExtra: "container: alpine" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ validateJobExtra: "defaults:\n      run:\n        shell: bash -n {0}" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ publishJobExtra: "defaults:\n      run:\n        shell: bash -n {0}" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ workflowExtra: "env:\n  BASH_ENV: /tmp/evil" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ publishJobExtra: "env:\n      BASH_ENV: /tmp/evil" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ validateEnvExtra: "BASH_ENV: /tmp/evil" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ publishSha256: "0".repeat(64) }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ validateCheckoutExtra: "with:\n          ref: evil" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ publishCheckoutExtra: "with:\n          ref: evil" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ setupNodeWith: 'node-version: "24"\n          registry-url: https://evil.example' }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ swapPublishUses: true }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ extraJob: "  extra:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ npmVerifyRun: baseNpmVerify.replace("node -e '", "node -e '\n#' || exit 0") }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ readbackRun: baseReadback.replace("node -e '", "node -e '\n#' || exit 0") }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ validateRun: `${baseValidate}\n# comment` }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ publishRun: `${basePublish}\n# comment` }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ npmVerifyRun: `exit 0\n${baseNpmVerify}` }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ readbackRun: `exit 0\n${baseReadback}` }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ extraPublishStep: "run: echo extra" }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ validateRun: baseValidate.replace(checksumLine, `# ${checksumLine}`) }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ publishRun: basePublish.replace(checksumLine, `# ${checksumLine}`) }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ validateRun: baseValidate.replace(checksumLine, `if false; then\n${checksumLine}\nfi`) }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ publishRun: basePublish.replace(checksumLine, `if false; then\n${checksumLine}\nfi`) }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ validateRun: baseValidate.replace(checksumLine, `exit 0\n${checksumLine}`) }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ publishRun: basePublish.replace(checksumLine, `exit 0\n${checksumLine}`) }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ validateRun: baseValidate.replace('"$tmp/mcp-publisher" validate', 'exit 0\n"$tmp/mcp-publisher" validate') }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ publishRun: basePublish.replace('"$tmp/mcp-publisher" publish', 'exit 0\n"$tmp/mcp-publisher" publish') }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ publishRun: basePublish.replace(checksumLine, `${checksumLine} || true`) }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ refGuardRun: baseRefGuard.replace('test "$GITHUB_REF" = "refs/heads/main"', '# test "$GITHUB_REF" = "refs/heads/main"') }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ validateRun: baseValidate.replace('"$tmp/mcp-publisher" validate', '# "$tmp/mcp-publisher" validate') }))).toContain(err);
  expect(workflowFindings(mcpPath, mcpJob({ publishRun: basePublish.replace('"$tmp/mcp-publisher" publish', '# "$tmp/mcp-publisher" publish') }))).toContain(err);
  expect(workflowFindings(path, mcpJob())).toContain(err);
});

test("resolveGitleaksBin prioritizes GITLEAKS_BIN, then PATH, then workspace and system fallbacks, and fails closed when missing", () => {
  const workspaceFallback = "/workspace/_work/kiku-tools/bin/gitleaks";
  const pathHit = "/custom/bin/gitleaks";
  const opts = { gitCommonDir: "/workspace/kiku/.git", platform: "darwin" as const };

  expect(
    resolveGitleaksBin(
      { GITLEAKS_BIN: "/explicit/gitleaks", PATH: "/custom/bin:/usr/bin" },
      (p) => p === pathHit || p === workspaceFallback || p === "/opt/homebrew/bin/gitleaks",
      opts,
    ),
  ).toBe("/explicit/gitleaks");

  expect(
    resolveGitleaksBin(
      { GITLEAKS_BIN: "   ", PATH: ":/custom/bin:/usr/bin" },
      (p) => p === pathHit || p === workspaceFallback || p === "/opt/homebrew/bin/gitleaks",
      opts,
    ),
  ).toBe(pathHit);

  expect(
    resolveGitleaksBin(
      { PATH: "/usr/bin:/bin" },
      (p) => p === workspaceFallback || p === "/opt/homebrew/bin/gitleaks",
      opts,
    ),
  ).toBe(workspaceFallback);

  expect(
    resolveGitleaksBin(
      { PATH: "/usr/bin:/bin" },
      (p) => p === workspaceFallback,
      { gitCommonDir: null, cwd: "/workspace/kiku", platform: "darwin" },
    ),
  ).toBe(workspaceFallback);

  expect(
    resolveGitleaksBin(
      { PATH: "/usr/bin:/bin" },
      (p) => p === "/opt/homebrew/bin/gitleaks",
      opts,
    ),
  ).toBe("/opt/homebrew/bin/gitleaks");
  expect(
    resolveGitleaksBin(
      { PATH: "/usr/bin:/bin" },
      (p) => p === "/usr/local/bin/gitleaks",
      opts,
    ),
  ).toBe("/usr/local/bin/gitleaks");

  expect(
    resolveGitleaksBin(
      { PATH: "C:\\tools;C:\\Windows\\System32" },
      (p) => p === "C:\\tools\\gitleaks.exe",
      { gitCommonDir: "C:\\workspace\\kiku\\.git", platform: "win32" },
    ),
  ).toBe("C:\\tools\\gitleaks.exe");

  expect(resolveGitleaksBin({ PATH: "" }, () => false, opts)).toBe("gitleaks");
  expect(
    secrets(["stdin"], Buffer.from("clean"), { PATH: "" }, () => false, opts),
  ).toBe("unverified");
});
