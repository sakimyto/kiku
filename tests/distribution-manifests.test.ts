import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import pkg from "../package.json";
import { mcpRegistryExpected, workflowFindings } from "../scripts/audit/daily-security.ts";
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
  type Step = Record<string, unknown> & {
    name?: string;
    uses?: string;
    with?: Record<string, unknown>;
    run?: string;
    env?: Record<string, string>;
  };
  type Job = Record<string, unknown> & {
    if?: string;
    "runs-on"?: string;
    needs?: string[];
    permissions?: Record<string, string>;
    steps: Step[];
  };
  const raw = read(".github/workflows/publish-mcp-registry.yml");
  const wf = Bun.YAML.parse(raw) as Record<string, unknown> & {
    on: Record<string, unknown>;
    permissions: Record<string, string>;
    jobs: Record<string, Job>;
  };
  const norm = (text: string) => text.replace(/\r\n/g, "\n").trim();
  const assertOnlyKeys = (obj: Record<string, unknown>, allowed: readonly string[]) => {
    expect(Object.keys(obj).every(key => allowed.includes(key))).toBe(true);
  };
  const assertExactRunStep = (step: Step, expectedRun: string, expectPinnedEnv: boolean) => {
    expect(typeof step.run).toBe("string");
    expect(norm(step.run ?? "")).toBe(expectedRun);
    if (expectPinnedEnv) {
      assertOnlyKeys(step, ["name", "env", "run"]);
      expect(Object.keys(step.env ?? {}).sort()).toEqual(["MCP_PUBLISHER_SHA256", "MCP_PUBLISHER_VERSION"]);
      expect(step.env?.MCP_PUBLISHER_VERSION).toMatch(/^v\d+\.\d+\.\d+$/);
      expect(step.env?.MCP_PUBLISHER_SHA256).toMatch(/^[a-f0-9]{64}$/);
    } else {
      assertOnlyKeys(step, ["name", "run"]);
    }
  };
  const assertCheckoutStep = (step: Step) => {
    assertOnlyKeys(step, ["name", "uses"]);
    expect(step.uses).toBe(mcpRegistryExpected.actions.checkout);
  };
  const assertSetupNodeStep = (step: Step) => {
    assertOnlyKeys(step, ["name", "uses", "with"]);
    expect(step.uses).toBe(mcpRegistryExpected.actions.setupNode);
    expect(step.with).toEqual({ "node-version": "24" });
  };

  expect(workflowFindings(".github/workflows/publish-mcp-registry.yml", raw)).toEqual([]);
  assertOnlyKeys(wf, ["name", "on", "concurrency", "permissions", "jobs"]);
  expect(Object.keys(wf.on)).toEqual(["workflow_dispatch"]);
  expect(wf.permissions).toEqual({ contents: "read" });
  expect(Object.keys(wf.jobs).sort()).toEqual(["publish-mcp-registry", "validate"]);

  const validate = wf.jobs.validate!;
  const publish = wf.jobs["publish-mcp-registry"]!;
  assertOnlyKeys(validate, ["timeout-minutes", "runs-on", "steps"]);
  expect(validate["runs-on"]).toBe("ubuntu-latest");
  expect(validate.steps).toHaveLength(5);

  assertExactRunStep(validate.steps[0]!, mcpRegistryExpected.runs.refGuard, false);
  assertCheckoutStep(validate.steps[1]!);
  assertSetupNodeStep(validate.steps[2]!);
  assertExactRunStep(validate.steps[3]!, mcpRegistryExpected.runs.npmVerify, false);
  assertExactRunStep(validate.steps[4]!, mcpRegistryExpected.runs.validatePublisher, true);

  assertOnlyKeys(publish, ["if", "needs", "timeout-minutes", "runs-on", "permissions", "steps"]);
  expect(publish.if).toBe("github.ref == 'refs/heads/main'");
  expect(publish.needs).toEqual(["validate"]);
  expect(publish["runs-on"]).toBe("ubuntu-latest");
  expect(publish.permissions).toEqual({ contents: "read", "id-token": "write" });
  expect(publish.steps).toHaveLength(4);

  assertCheckoutStep(publish.steps[0]!);
  assertSetupNodeStep(publish.steps[1]!);
  assertExactRunStep(publish.steps[2]!, mcpRegistryExpected.runs.publishPublisher, true);
  assertExactRunStep(publish.steps[3]!, mcpRegistryExpected.runs.readback, false);
  expect(publish.steps[2]!.env).toEqual(validate.steps[4]!.env);

  expect(validate.steps[3]!.run).toContain('execFileSync("npm", ["view"');
  expect(validate.steps[4]!.run).toContain("sha256sum -c -");
  expect(publish.steps[2]!.run).toContain("login github-oidc");
  expect(publish.steps[3]!.run).toContain("entry?.server?.name === server.name && entry?.server?.version === server.version");
});

for (const lang of ["en", "ja"] as const) {
  const file = lang === "en" ? "README.md" : "README.ja.md";
  test(`${file} connects agents and shows the measured comparison before the demos and feedback section`, () => {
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
    expect(readme.indexOf(lang === "en" ? "## Demos and feedback" : "## デモとフィードバック")).toBeGreaterThan(row);
  });
}
