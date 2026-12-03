// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

  const major = Number(process.versions.node.split(".")[0]);
  run(process.execPath, ["-e", `
    const assert = require("node:assert/strict");
    assert.equal(require("@sakimyto/kiku/package.json").version, ${JSON.stringify(pkg.version)});
    if (process.features.require_module || ${major} >= 22) {
      assert.equal(typeof require("@sakimyto/kiku/vite").kikuVitePlugin, "function");
    } else {
      assert.throws(() => require("@sakimyto/kiku/vite"), { code: "ERR_REQUIRE_ESM" });
    }
  `]);
  if (major === 20 && process.features.require_module) {
    run(process.execPath, ["--no-experimental-require-module", "-e",
      'require("node:assert/strict").throws(() => require("@sakimyto/kiku/vite"), { code: "ERR_REQUIRE_ESM" })']);
  }

  assert.equal(cli("--version").trim(), pkg.version);
  cli("init");
  writeFileSync(join(consumer, "index.html"), "<main>Hello Kiku</main>\n");
  cli("check");
  cli("compile", "--backend", "kiku-native", "--audit");
  cli("doctor");

  writeFileSync(join(consumer, "tokens.ts"), 'export const layer = "consumer-token";\n');
  writeFileSync(join(consumer, "parent.contract.json"), JSON.stringify({ roles: { consumerParent: { base: ["block"] } } }));
  writeFileSync(join(consumer, "kiku.contract.ts"), `
    import { layer } from "./tokens.ts";
    export default { extends: "./parent.contract.json", layers: [layer] };
  `);
  const context = cli("context");
  assert.match(context, /layer-consumer-token/);
  assert.match(context, /consumerParent/);

  if (major >= 22) {
    run("npm", ["install", "--no-audit", "--no-fund", "--save-dev", "vite@7"]);
    writeFileSync(join(consumer, "vite.config.mjs"), `
      import { kikuVitePlugin } from "@sakimyto/kiku/vite";
      export default { plugins: [kikuVitePlugin({ backend: "kiku-native" })] };
    `);
    writeFileSync(join(consumer, "index.html"), '<main class="mt-9">Kiku</main><script type="module" src="/main.js"></script>');
    writeFileSync(join(consumer, "main.js"), 'import "virtual:kiku.css";');
    run("npx", ["--offline", "vite", "build"]);
    const assets = join(consumer, "dist/assets");
    const css = readdirSync(assets).filter(f => f.endsWith(".css")).map(f => readFileSync(join(assets, f), "utf8")).join("\n");
    assert.match(css, /\.mt-9\s*\{/);
  }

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
