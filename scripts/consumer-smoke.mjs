// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const temp = mkdtempSync(join(tmpdir(), "kiku-smoke-"));
const consumer = join(temp, "consumer");

function run(command, args, options = {}) {
  return execFileSync(command, args, { cwd: consumer, timeout: 120_000, encoding: "utf8", ...options });
}

function cli(...args) {
  return run("npx", ["--offline", "kiku", ...args]);
}

try {
  mkdirSync(consumer);
  const [pack] = JSON.parse(run("npm", ["pack", "--json", "--pack-destination", temp], { cwd: root }));
  run("npm", ["init", "-y"]);
  run("npm", ["install", "--no-audit", "--no-fund", join(temp, pack.filename)]);
  run(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { createRequire } from "node:module";
    const installed = createRequire(new URL("./node_modules/@sakimyto/kiku/dist/index.js", import.meta.url));
    assert.throws(() => installed.resolve("playwright-core"), { code: "MODULE_NOT_FOUND" });
    for (const entry of ["@sakimyto/kiku", "@sakimyto/kiku/ui", "@sakimyto/kiku/vite", "@sakimyto/kiku/oracle"]) {
      await import(entry);
    }
  `]);

  assert.equal(cli("--version").trim(), pkg.version);
  cli("init");
  writeFileSync(join(consumer, "index.html"), "<main>Hello Kiku</main>\n");
  cli("check");
  cli("compile", "--backend", "kiku-native", "--audit");
  cli("doctor");

  const uri = "kiku://components/item/popover";
  const requests = [
    { method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "smoke", version: "1" } } },
    { method: "ping" },
    { method: "tools/list" },
    { method: "resources/list" },
    { method: "resources/templates/list" },
    { method: "resources/read", params: { uri } },
    { method: "tools/call", params: { name: "kiku_check", arguments: { target: "index.html" } } },
  ];
  const input = requests.map((request, id) => JSON.stringify({ jsonrpc: "2.0", id, ...request })).join("\n") + "\n";
  const lines = run("npx", ["--offline", "kiku", "mcp"], { input, timeout: 30_000 }).trim().split("\n");
  assert.equal(lines.length, requests.length);
  const [init, ping, tools, resources, templates, read, check] = lines.map((line, id) => {
    const reply = JSON.parse(line);
    assert.equal(reply.jsonrpc, "2.0");
    assert.equal(reply.id, id);
    assert.ok(reply.result && !reply.result.isError, line);
    return reply.result;
  });
  assert.equal(init.serverInfo.version, pkg.version);
  assert.deepEqual(ping, {});
  assert.deepEqual(tools.tools.map(x => x.name).sort(), ["kiku_check", "kiku_inspect_violation", "kiku_probe_widget", "kiku_verify"]);
  assert.deepEqual(resources.resources.map(x => x.uri).sort(), [
    "kiku://components", "kiku://contract/compact", "kiku://contract/matrix", "kiku://contract/rules",
  ]);
  assert.ok(templates.resourceTemplates.some(x => x.uriTemplate === "kiku://components/item/{id}"));
  assert.equal(JSON.parse(read.contents[0].text).id, "popover");
  assert.equal(check.structuredContent.filesScanned, 1);
  assert.deepEqual(JSON.parse(check.content[0].text), check.structuredContent);
  console.log(`Consumer smoke passed for ${pkg.name}@${pkg.version} on Node ${process.version}`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
