import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import pkg from "../package.json";
import { generateSetupKit } from "../site/setup-generator.ts";

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("MCP Registry launches the npm release with kiku mcp over stdio", () => {
  const server = JSON.parse(read("server.json"));
  expect(pkg.mcpName).toBe("io.github.sakimyto/kiku");
  expect(server).toMatchObject({
    $schema: "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
    name: pkg.mcpName,
    title: "kiku",
    websiteUrl: pkg.homepage,
    repository: { url: "https://github.com/sakimyto/kiku", source: "github" },
    version: pkg.version,
  });
  expect(server.description).toBeString();
  expect(server.description.trim().length).toBeGreaterThan(0);
  expect(server.description.length).toBeLessThanOrEqual(100);
  expect(server.packages[0]).toMatchObject({
    registryType: "npm",
    identifier: pkg.name,
    version: pkg.version,
    runtimeHint: "npx",
    packageArguments: [{ type: "positional", value: "mcp" }],
    transport: { type: "stdio" },
  });
});

test("the GitHub Action uses a green check-circle in Marketplace", () => {
  expect(Bun.YAML.parse(read("action.yml"))).toMatchObject({
    branding: { icon: "check-circle", color: "green" },
  });
});

test("MCP Registry publish workflow uses checksum-pinned mcp-publisher and GitHub OIDC on main only", () => {
  const raw = read(".github/workflows/publish-mcp-registry.yml");
  const wf = Bun.YAML.parse(raw) as {
    on: Record<string, unknown>;
    permissions: Record<string, string>;
    jobs: Record<string, { if?: string; "continue-on-error"?: unknown; needs?: string[]; permissions?: Record<string, string>; steps: Array<{ name?: string; if?: unknown; shell?: unknown; "continue-on-error"?: unknown; uses?: string; run?: string; env?: Record<string, string> }> }>;
  };
  const activeLines = (text: string) =>
    text.split(/\r?\n/).map(line => line.trim()).filter(line => line.length > 0 && !line.startsWith("#"));
  const assertExactLines = (
    step: { if?: unknown; shell?: unknown; "continue-on-error"?: unknown; run?: string },
    expected: string[],
  ) => {
    expect(step.if).toBeUndefined();
    expect(step.shell).toBeUndefined();
    expect(step["continue-on-error"] === undefined || step["continue-on-error"] === false).toBe(true);
    expect(activeLines(step.run ?? "")).toEqual(expected);
  };
  const downloadLine =
    'curl -fsSL "https://github.com/modelcontextprotocol/registry/releases/download/${MCP_PUBLISHER_VERSION}/mcp-publisher_linux_amd64.tar.gz" -o "$tmp/mcp-publisher.tar.gz"';
  const checksumLine = 'printf \'%s  %s\\n\' "$MCP_PUBLISHER_SHA256" "$tmp/mcp-publisher.tar.gz" | sha256sum -c -';
  const extractLine = 'tar -xzf "$tmp/mcp-publisher.tar.gz" -C "$tmp" mcp-publisher';

  expect(Object.keys(wf.on)).toEqual(["workflow_dispatch"]);
  expect(wf.permissions).toEqual({ contents: "read" });
  const validate = wf.jobs.validate!;
  const publish = wf.jobs["publish-mcp-registry"]!;
  expect(validate.if).toBeUndefined();
  expect(validate.permissions).toBeUndefined();
  expect(validate["continue-on-error"] === undefined || validate["continue-on-error"] === false).toBe(true);
  expect(publish.if).toBe("github.ref == 'refs/heads/main'");
  expect(publish.needs).toEqual(["validate"]);
  expect(publish.permissions).toEqual({ contents: "read", "id-token": "write" });
  expect(publish["continue-on-error"] === undefined || publish["continue-on-error"] === false).toBe(true);
  for (const job of Object.values(wf.jobs)) {
    for (const step of job.steps) {
      if (step.uses) expect(step.uses).toMatch(/@[a-f0-9]{40}$/);
    }
  }
  const refGuardStep = validate.steps.find(step => step.name === "Verify exact refs/heads/main ref")!;
  assertExactLines(refGuardStep, [
    'test "$GITHUB_REF" = "refs/heads/main"',
    'test "$GITHUB_REF_NAME" = "main"',
  ]);

  const validatePublisher = validate.steps.find(step => step.env?.MCP_PUBLISHER_SHA256)!;
  const publishPublisher = publish.steps.find(step => step.env?.MCP_PUBLISHER_SHA256)!;
  expect(validatePublisher.env?.MCP_PUBLISHER_VERSION).toMatch(/^v\d+\.\d+\.\d+$/);
  expect(validatePublisher.env?.MCP_PUBLISHER_SHA256).toMatch(/^[a-f0-9]{64}$/);
  expect(publishPublisher.env).toEqual(validatePublisher.env);

  assertExactLines(validatePublisher, [
    "set -euo pipefail",
    'tmp="$(mktemp -d)"',
    'trap \'rm -rf "$tmp"\' EXIT',
    downloadLine,
    checksumLine,
    extractLine,
    'test -x "$tmp/mcp-publisher"',
    '"$tmp/mcp-publisher" validate',
  ]);
  assertExactLines(publishPublisher, [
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
  ]);
  const readback = publish.steps.find(step => step.run?.includes("registry.modelcontextprotocol.io/v0/servers"))!;
  expect(readback.if).toBeUndefined();
  expect(readback["continue-on-error"] === undefined || readback["continue-on-error"] === false).toBe(true);
  expect(readback.run).toContain("entry?.server?.name === server.name && entry?.server?.version === server.version");
});

for (const lang of ["en", "ja"] as const) {
  const file = lang === "en" ? "README.md" : "README.ja.md";
  test(`${file} connects agents and shows the measured comparison before beta feedback`, () => {
    const readme = read(file);
    const kit = generateSetupKit({ stack: "html", tool: "cursor", lang });
    const config = JSON.parse(kit.files.find(f => f.id === "mcp")!.content);
    const { command, args } = config.mcpServers.kiku;
    for (const cli of ["claude", "codex"]) {
      expect(readme).toContain(`${cli} mcp add kiku -- ${command} ${args.join(" ")}`);
    }
    const snippet = (path: string) => {
      const section = readme.split(`\`${path}\``)[1]!;
      return JSON.parse(section.split("```json")[1]!.split("```")[0]!);
    };
    expect(snippet(".cursor/mcp.json")).toEqual(config);
    expect(snippet(".vscode/mcp.json")).toEqual({ servers: { kiku: { type: "stdio", command, args } } });
    const row = readme.search(/^\|.*`kiku_verify`.*`10 \/ 10`/m);
    expect(row).toBeGreaterThanOrEqual(0);
    expect(readme.indexOf(lang === "en" ? "## Beta and feedback" : "## ベータ版とフィードバック")).toBeGreaterThan(row);
  });
}
