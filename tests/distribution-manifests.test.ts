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
