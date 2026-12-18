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
    jobs: Record<string, { if?: string; needs?: string[]; permissions?: Record<string, string>; steps: Array<{ name?: string; uses?: string; run?: string; env?: Record<string, string> }> }>;
  };
  const assertOrdered = (text: string, tokens: string[]) => {
    let cursor = -1;
    for (const token of tokens) {
      const next = text.indexOf(token, cursor + 1);
      expect(next).toBeGreaterThan(cursor);
      cursor = next;
    }
  };
  expect(Object.keys(wf.on)).toEqual(["workflow_dispatch"]);
  expect(wf.permissions).toEqual({ contents: "read" });
  const validate = wf.jobs.validate!;
  const publish = wf.jobs["publish-mcp-registry"]!;
  expect(validate.permissions).toBeUndefined();
  expect(publish.if).toBe("github.ref == 'refs/heads/main'");
  expect(publish.needs).toEqual(["validate"]);
  expect(publish.permissions).toEqual({ contents: "read", "id-token": "write" });
  for (const job of Object.values(wf.jobs)) {
    for (const step of job.steps) {
      if (step.uses) expect(step.uses).toMatch(/@[a-f0-9]{40}$/);
    }
  }
  const refGuardStep = validate.steps.find(step => step.run?.includes('test "$GITHUB_REF" = "refs/heads/main"'));
  expect(refGuardStep?.run).toContain('test "$GITHUB_REF_NAME" = "main"');

  const validatePublisher = validate.steps.find(step => step.env?.MCP_PUBLISHER_SHA256)!;
  const publishPublisher = publish.steps.find(step => step.env?.MCP_PUBLISHER_SHA256)!;
  expect(validatePublisher.env?.MCP_PUBLISHER_VERSION).toMatch(/^v\d+\.\d+\.\d+$/);
  expect(validatePublisher.env?.MCP_PUBLISHER_SHA256).toMatch(/^[a-f0-9]{64}$/);
  expect(publishPublisher.env).toEqual(validatePublisher.env);

  assertOrdered(validatePublisher.run!, [
    "https://github.com/modelcontextprotocol/registry/releases/download/${MCP_PUBLISHER_VERSION}/mcp-publisher_linux_amd64.tar.gz",
    "sha256sum -c -",
    "tar -xzf \"$tmp/mcp-publisher.tar.gz\" -C \"$tmp\" mcp-publisher",
    "\"$tmp/mcp-publisher\" validate",
  ]);
  assertOrdered(publishPublisher.run!, [
    'test "$GITHUB_REF" = "refs/heads/main"',
    'test "$GITHUB_REF_NAME" = "main"',
    "https://github.com/modelcontextprotocol/registry/releases/download/${MCP_PUBLISHER_VERSION}/mcp-publisher_linux_amd64.tar.gz",
    "sha256sum -c -",
    "tar -xzf \"$tmp/mcp-publisher.tar.gz\" -C \"$tmp\" mcp-publisher",
    "\"$tmp/mcp-publisher\" login github-oidc",
    "\"$tmp/mcp-publisher\" publish",
  ]);
  const readback = publish.steps.find(step => step.run?.includes("registry.modelcontextprotocol.io/v0/servers"));
  expect(readback?.run).toContain("entry?.server?.name === server.name && entry?.server?.version === server.version");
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
