import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import pkg from "../package.json";
import { mcpRegistryExpectedSteps, workflowFindings } from "../scripts/audit/daily-security.ts";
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
  type Step = {
    name?: string;
    if?: unknown;
    shell?: unknown;
    "working-directory"?: unknown;
    "continue-on-error"?: unknown;
    uses?: string;
    run?: string;
    env?: Record<string, string>;
  };
  type Job = {
    if?: string;
    defaults?: unknown;
    env?: unknown;
    "continue-on-error"?: unknown;
    needs?: string[];
    permissions?: Record<string, string>;
    steps: Step[];
  };
  const raw = read(".github/workflows/publish-mcp-registry.yml");
  const wf = Bun.YAML.parse(raw) as {
    on: Record<string, unknown>;
    defaults?: unknown;
    env?: unknown;
    permissions: Record<string, string>;
    jobs: Record<string, Job>;
  };
  const activeLines = (text: string) =>
    text.split(/\r?\n/).map(line => line.trim()).filter(line => line.length > 0 && !line.startsWith("#"));
  const assertNoContinueOnError = (obj: { "continue-on-error"?: unknown }) => {
    expect(obj["continue-on-error"] === undefined || obj["continue-on-error"] === false).toBe(true);
  };
  const assertExactRunStep = (step: Step, expected: readonly string[], expectPinnedEnv: boolean) => {
    expect(step.uses).toBeUndefined();
    expect(step.if).toBeUndefined();
    expect(step.shell).toBeUndefined();
    expect(step["working-directory"]).toBeUndefined();
    assertNoContinueOnError(step);
    expect(activeLines(step.run ?? "")).toEqual([...expected]);
    if (expectPinnedEnv) {
      expect(Object.keys(step.env ?? {}).sort()).toEqual(["MCP_PUBLISHER_SHA256", "MCP_PUBLISHER_VERSION"]);
      expect(step.env?.MCP_PUBLISHER_VERSION).toMatch(/^v\d+\.\d+\.\d+$/);
      expect(step.env?.MCP_PUBLISHER_SHA256).toMatch(/^[a-f0-9]{64}$/);
    } else {
      expect(step.env).toBeUndefined();
    }
  };

  expect(workflowFindings(".github/workflows/publish-mcp-registry.yml", raw)).toEqual([]);
  expect(Object.keys(wf.on)).toEqual(["workflow_dispatch"]);
  expect(wf.defaults).toBeUndefined();
  expect(wf.env).toBeUndefined();
  expect(wf.permissions).toEqual({ contents: "read" });
  expect(Object.keys(wf.jobs).sort()).toEqual(["publish-mcp-registry", "validate"]);

  const validate = wf.jobs.validate!;
  const publish = wf.jobs["publish-mcp-registry"]!;
  for (const job of [validate, publish]) {
    expect(job.defaults).toBeUndefined();
    expect(job.env).toBeUndefined();
    assertNoContinueOnError(job);
    for (const step of job.steps) {
      expect(step.if).toBeUndefined();
      expect(step.shell).toBeUndefined();
      expect(step["working-directory"]).toBeUndefined();
      assertNoContinueOnError(step);
      if (step.uses) {
        expect(step.uses).toMatch(/@[a-f0-9]{40}$/);
        expect(step.run).toBeUndefined();
        expect(step.env).toBeUndefined();
      }
    }
  }
  expect(validate.if).toBeUndefined();
  expect(validate.permissions).toBeUndefined();
  expect(publish.if).toBe("github.ref == 'refs/heads/main'");
  expect(publish.needs).toEqual(["validate"]);
  expect(publish.permissions).toEqual({ contents: "read", "id-token": "write" });

  const validateRuns = validate.steps.filter(step => typeof step.run === "string");
  const publishRuns = publish.steps.filter(step => typeof step.run === "string");
  expect(validateRuns).toHaveLength(3);
  expect(publishRuns).toHaveLength(2);

  assertExactRunStep(validateRuns[0]!, mcpRegistryExpectedSteps.refGuard, false);
  assertExactRunStep(validateRuns[1]!, mcpRegistryExpectedSteps.npmVerify, false);
  assertExactRunStep(validateRuns[2]!, mcpRegistryExpectedSteps.validatePublisher, true);
  assertExactRunStep(publishRuns[0]!, mcpRegistryExpectedSteps.publishPublisher, true);
  assertExactRunStep(publishRuns[1]!, mcpRegistryExpectedSteps.readback, false);
  expect(publishRuns[0]!.env).toEqual(validateRuns[2]!.env);

  expect(validateRuns[1]!.run).toContain('execFileSync("npm", ["view"');
  expect(validateRuns[2]!.run).toContain("sha256sum -c -");
  expect(publishRuns[0]!.run).toContain("login github-oidc");
  expect(publishRuns[1]!.run).toContain("entry?.server?.name === server.name && entry?.server?.version === server.version");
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
