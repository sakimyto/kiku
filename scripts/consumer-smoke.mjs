// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const nodeDir = dirname(process.execPath);
const pathKey = Object.keys(process.env).find(key => key.toUpperCase() === "PATH") ?? "PATH";
const pathDirs = (process.env[pathKey] ?? "").split(delimiter).filter(Boolean);
const prefix = process.env.npm_config_prefix;
const npmCli = [
  join(nodeDir, "node_modules/npm/bin/npm-cli.js"),
  join(nodeDir, "../lib/node_modules/npm/bin/npm-cli.js"),
  ...(prefix ? [join(prefix, "node_modules/npm/bin/npm-cli.js"), join(prefix, "lib/node_modules/npm/bin/npm-cli.js")] : []),
  ...[nodeDir, ...pathDirs].map(dir => join(dir, "npm")).filter(existsSync).map(path => realpathSync(path)),
].find(path => path.endsWith("npm-cli.js") && existsSync(path));
assert.ok(npmCli, "Could not locate npm-cli.js");
const bunFreeDirs = pathDirs.filter(dir => !["bun", "bun.exe"].some(name => existsSync(join(dir, name))));
const env = { ...process.env, [pathKey]: [...new Set([nodeDir, ...bunFreeDirs])].join(delimiter) };
const temp = mkdtempSync(join(tmpdir(), "kiku smoke "));
const consumer = join(temp, "consumer");

function run(command, args, options = {}) {
  return execFileSync(command, args, { cwd: consumer, env, timeout: 120_000, encoding: "utf8", ...options });
}

function npm(args, options) {
  return run(process.execPath, [npmCli, ...args], options);
}

const cliFile = join(consumer, "node_modules/@sakimyto/kiku/dist/cli.js");
function cli(...args) {
  return run(process.execPath, [cliFile, ...args]);
}

try {
  mkdirSync(consumer);
  const probe = spawnSync("bun", ["--version"], { cwd: consumer, env });
  assert.equal(probe.error?.code, "ENOENT", "Bun must be unavailable in the consumer environment");
  const published = process.argv[2] === "--published";
  assert.deepEqual(process.argv.slice(2), published ? ["--published"] : [], "Usage: node scripts/consumer-smoke.mjs [--published]");
  npm(["init", "-y"]);
  if (published) {
    env.npm_config_ignore_scripts = "true";
    const { checkPublishedEvidence } = await import("./published-evidence.mjs");
    const commit = run("git", ["rev-parse", "--verify", `refs/tags/v${pkg.version}^{commit}`], { cwd: root }).trim();
    const registry = "--registry=https://registry.npmjs.org/";
    npm(["install", "--prefer-online", "--ignore-scripts", "--no-audit", "--no-fund", "--save-exact", registry, "@sakimyto/kiku@latest"]);
    const lock = JSON.parse(readFileSync(join(consumer, "package-lock.json"), "utf8"));
    const audit = JSON.parse(npm(["audit", "signatures", "--json", "--include-attestations", registry]));
    checkPublishedEvidence({ audit, installed: lock.packages["node_modules/@sakimyto/kiku"], version: pkg.version, commit });
    console.log(`Verified npm latest, registry signatures and SLSA provenance for v${pkg.version} at ${commit}`);
  } else {
    const [pack] = JSON.parse(npm(["pack", "--json", "--pack-destination", temp], { cwd: root }));
    npm(["install", "--no-audit", "--no-fund", join(temp, pack.filename)]);
  }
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
    if (process.features.require_module) {
      assert.equal(typeof require("@sakimyto/kiku/vite").kikuVitePlugin, "function");
    } else {
      assert.throws(() => require("@sakimyto/kiku/vite"), { code: "ERR_REQUIRE_ESM" });
    }
  `]);
  if (major === 20 && process.features.require_module) {
    run(process.execPath, ["--no-experimental-require-module", "-e",
      'require("node:assert/strict").throws(() => require("@sakimyto/kiku/vite"), { code: "ERR_REQUIRE_ESM" })']);
  }

  assert.equal(npm(["exec", "--offline", "--", "kiku", "--version"]).trim(), pkg.version);
  assert.equal(cli("--version").trim(), pkg.version);
  cli("init");
  // Run the lazy asset import from the installed tarball without the source checkout or Bun.
  const scaffold = JSON.parse(cli("add", "buttons", "aria-tabs", "--out", "reference"));
  assert.equal(scaffold.format, "html");
  assert.equal(scaffold.formatSource, "detected");
  assert.deepEqual(scaffold.assets.map(({ name, status }) => [name, status]), [
    ["kiku.css", "written"], ["theme.js", "written"], ["patterns.js", "written"],
  ]);
  for (const { name, path } of scaffold.assets) {
    assert.equal(readFileSync(path, "utf8"), readFileSync(join(root, "design-system/starter", name), "utf8"));
  }
  rmSync(join(consumer, "reference"), { recursive: true });
  writeFileSync(join(consumer, "index.html"), "<main>Hello Kiku</main>\n");
  cli("check");
  cli("compile", "--backend", "kiku-native", "--audit");
  cli("doctor");

  writeFileSync(join(consumer, "tokens.ts"), 'export const layer = "consumer-token";\n');
  writeFileSync(join(consumer, "parent.contract.json"), "\uFEFF" + JSON.stringify({ roles: { consumerParent: { base: ["block"] } } }));
  writeFileSync(join(consumer, "imported.json"), "\uFEFF" + JSON.stringify({ roles: { consumerImported: { base: ["flex"] } } }));
  writeFileSync(join(consumer, "tokens.json"), "\uFEFF" + JSON.stringify({ color: { surface: { canvas: { $type: "color", $value: "#ffffff" } } } }));
  writeFileSync(join(consumer, "DESIGN.md"), "\uFEFF---\ncolors:\n  surface-paper: '#fafafa'\n---\n");
  writeFileSync(join(consumer, "kiku.contract.ts"), `
    import { layer } from "./tokens.ts";
    import imported from "./imported.json" with { type: "json" };
    export default { extends: "./parent.contract.json", layers: [layer], roles: imported.roles };
  `);
  const context = cli("context", "--design", "DESIGN.md", "--tokens", "tokens.json");
  assert.match(context, /layer-consumer-token/);
  assert.match(context, /consumerParent/);
  assert.match(context, /consumerImported/);

  // Exercise compile --watch under real Node (including nested directory recreate)
  const watchSrc = join(consumer, "watch-src");
  const watchNested = join(watchSrc, "nested");
  const watchOut = join(consumer, "watch-out.css");
  mkdirSync(watchNested, { recursive: true });
  writeFileSync(join(watchNested, "app.html"), '<main class="mt-12">Init</main>\n');
  const watcher = spawn(process.execPath, [cliFile, "compile", "--backend", "kiku-native", "--watch", "watch-src", "--out", "watch-out.css"], {
    cwd: consumer,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let watchBuf = "";
  let watchErr = "";
  const watchEvents = [];
  watcher.stdout.setEncoding("utf8");
  watcher.stderr.setEncoding("utf8");
  watcher.stdout.on("data", chunk => {
    watchBuf += chunk;
    const parts = watchBuf.split(/\r?\n/);
    watchBuf = parts.pop() ?? "";
    for (const line of parts) {
      if (!line.trim()) continue;
      try { watchEvents.push(JSON.parse(line)); } catch { /* ignore non-JSON */ }
    }
  });
  watcher.stderr.on("data", chunk => { watchErr += chunk; });
  async function waitWatch(pred, label) {
    const deadline = Date.now() + 15_000;
    while (!pred()) {
      if (watcher.exitCode !== null) throw new Error(`Watcher exited early (${watcher.exitCode}) waiting for ${label}: ${watchErr}`);
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}; events=${JSON.stringify(watchEvents)}; stderr=${watchErr}`);
      await new Promise(r => setTimeout(r, 40));
    }
  }
  try {
    await waitWatch(() => watchEvents.some(e => e.event === "watching") && existsSync(watchOut) && readFileSync(watchOut, "utf8").includes(".mt-12 {"), "watching");
    const beforeEdit = watchEvents.filter(e => e.event === "rebuilt").length;
    writeFileSync(join(watchNested, "app.html"), '<main class="p-16">Edited</main>\n');
    await waitWatch(() => watchEvents.filter(e => e.event === "rebuilt").length > beforeEdit && readFileSync(watchOut, "utf8").includes(".p-16 {"), "edit rebuild");
    const beforeRecreate = watchEvents.filter(e => e.event === "rebuilt").length;
    rmSync(watchNested, { recursive: true, force: true });
    mkdirSync(watchNested, { recursive: true });
    writeFileSync(join(watchNested, "app.html"), '<main class="p-24">Recreated</main>\n');
    await waitWatch(() => watchEvents.filter(e => e.event === "rebuilt").length > beforeRecreate && readFileSync(watchOut, "utf8").includes(".p-24 {"), "recreate rebuild");
  } finally {
    if (watcher.exitCode === null) watcher.kill();
    await new Promise(resolveExit => {
      if (watcher.exitCode !== null) return resolveExit();
      watcher.once("close", resolveExit);
      setTimeout(() => watcher.kill("SIGKILL"), 5000).unref();
    });
  }

  if (major >= 22) {
    npm(["install", "--no-audit", "--no-fund", "--save-dev", "vite@7"]);
    writeFileSync(join(consumer, "vite.config.mjs"), `
      import { kikuVitePlugin } from "@sakimyto/kiku/vite";
      export default { plugins: [kikuVitePlugin({ backend: "kiku-native" })] };
    `);
    writeFileSync(join(consumer, "index.html"), '<main class="mt-9">Kiku</main><script type="module" src="/main.js"></script>');
    writeFileSync(join(consumer, "main.js"), 'import "virtual:kiku.css";');
    npm(["exec", "--offline", "--", "vite", "build"]);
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
  const input = requests.map((request, id) =>
    JSON.stringify({ jsonrpc: "2.0", id, ...request }) + (id % 2 ? "\r\n" : "\n")
  ).join("");
  const lines = run(process.execPath, [cliFile, "mcp"], { input, timeout: 30_000 }).trim().split("\n");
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
  assert.deepEqual(tools.tools.map(x => x.name).sort(), [
    "kiku_audit", "kiku_check", "kiku_find_component", "kiku_generate_palette",
    "kiku_inspect_violation", "kiku_probe_widget", "kiku_propose_fix", "kiku_verify",
  ]);
  assert.deepEqual(resources.resources.map(x => x.uri).sort(), [
    "kiku://components", "kiku://contract/compact", "kiku://contract/matrix", "kiku://contract/rules",
  ]);
  assert.ok(templates.resourceTemplates.some(x => x.uriTemplate === "kiku://components/item/{id}"));
  assert.equal(JSON.parse(read.contents[0].text).id, "popover");
  assert.equal(check.structuredContent.filesScanned, 1);
  assert.deepEqual(JSON.parse(check.content[0].text), check.structuredContent);
  console.log(`Consumer smoke passed for ${pkg.name}@${pkg.version} on Node ${process.version}`);
} finally {
  try {
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch (error) {
    console.error("Consumer smoke cleanup failed", error);
  }
}
