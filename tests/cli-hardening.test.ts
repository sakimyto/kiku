import { expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../src/cli.ts";

const cli = join(import.meta.dir, "../src/cli.ts");

test("per-command flags fail before scanning files, writing output or opening a browser", async () => {
  const stderr = spyOn(console, "error").mockImplementation(() => {});
  const stdout = spyOn(console, "log").mockImplementation(() => {});
  try {
    for (const [args, diagnostic] of [
      [["compile", "--backend", "nope"], "--backend"],
      [["check", "--format", "xml"], "--format"],
      [["verify", "--format=xml"], "--format"],
      [["audit", "--format=compact"], "--format"],
      [["context", "--format=json"], "--format"],
      [["compile", "--minify=maybe"], "--minify"],
      [["compile", "--minify="], "--minify"],
      [["compile", "--minify=1"], "--minify"],
      [["compile", "--audit=0"], "--audit"],
      [["verify", "--mode", "compnent"], "--mode"],
      [["verify", "--block-mutations=never"], "--block-mutations"],
      [["init", "--preset=typo"], "--preset"],
      [["init", "--ai", "typo"], "--ai"],
      [["check", "--nope"], "--nope"],
      [["verify", "--bogus"], "--bogus"],
      [["probe-size", "https://example.com", "--target", "button"], "--observe"],
      [["probe-size", "https://example.com", "--target", "button", "--observe", "main", "--min-height=0"], "--min-height"],
      [["probe-size", "https://example.com", "--target", "button", "--observe", "main", "--viewport=320x0"], "Invalid viewport"],
      [["probe-size", "file:///private", "--target", "button", "--observe", "main"], "HTTP or HTTPS"],
      [["compile", "--out"], "--out"],
      [["compile", "--out="], "--out"],
      [["compile", "--out", "--minify"], "--out"],
      [["compile", "--browser", "firefox"], "--compare-css"],
      [["compile", "--allow-redirects"], "--compare-css"],
      [["audit", "--browser"], "--browser"],
      [["audit", "--browser=invalid"], "--browser"],
      ...["check", "compile", "audit"].map(command =>
        [[command, "does-not-exist"], "does-not-exist"] as const),
    ] as const) {
      expect(await runCli(args)).toBe(2);
      expect(stderr.mock.lastCall?.[0]).toContain(diagnostic);
    }
    expect(stdout).not.toHaveBeenCalled();
  } finally {
    stderr.mockRestore();
    stdout.mockRestore();
  }
});

test("init writes the reported MCP configuration once, even across forced scaffolds", () => {
  const cwd = mkdtempSync(join(tmpdir(), "kiku-mcp-config-"));
  try {
    const file = join(cwd, "project", ".mcp.json");
    const args = [process.execPath, cli, "init", "project", "--mcp"];
    const init = Bun.spawnSync(args, { cwd });
    expect(init.exitCode).toBe(0);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(JSON.parse(init.stdout.toString()).mcpConfig);
    writeFileSync(file, '{"existing":true}');
    expect(Bun.spawnSync([...args, "--force"], { cwd }).exitCode).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{"existing":true}');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("Node loads a typeless TypeScript contract and its relative helper without warnings", () => {
  const cwd = mkdtempSync(join(tmpdir(), "kiku-typeless-"));
  try {
    writeFileSync(join(cwd, "package.json"), '{"name":"consumer","version":"1.0.0"}');
    writeFileSync(join(cwd, "themes.mjs"), 'export const strategy = "data-theme";');
    writeFileSync(join(cwd, "kiku.contract.ts"), [
      'import { strategy } from "./themes.mjs";',
      'import { defineContract } from "@sakimyto/kiku";',
      'export default defineContract({ themeSwitchStrategy: strategy as "data-theme" });',
    ].join("\n"));
    const result = spawnSync("node", [join(import.meta.dir, "../dist/cli.js"), "context"], { cwd, encoding: "utf8" });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("(data-theme)");

    // Symlinked directory path (like macOS /tmp -> /private/tmp) must also load cleanly with empty stderr.
    const realSub = join(cwd, "real-sub");
    const symSub = join(cwd, "sym-sub");
    mkdirSync(realSub);
    symlinkSync(realSub, symSub);
    writeFileSync(join(realSub, "package.json"), '{"name":"sym-consumer","version":"1.0.0"}');
    writeFileSync(join(realSub, "kiku.contract.ts"), [
      'import { defineContract } from "@sakimyto/kiku";',
      'export default defineContract({ themeSwitchStrategy: "data-theme" });',
    ].join("\n"));
    const symCtx = spawnSync("node", [join(import.meta.dir, "../dist/cli.js"), "context", "--contract", join(symSub, "kiku.contract.ts")], { cwd: symSub, encoding: "utf8" });
    expect(symCtx.stderr).toBe("");
    expect(symCtx.status).toBe(0);
    expect(symCtx.stdout).toContain("(data-theme)");

    const symInit = spawnSync("node", [join(import.meta.dir, "../dist/cli.js"), "init", join(symSub, "scaffold"), "--ai", "all"], { cwd, encoding: "utf8" });
    expect(symInit.stderr).toBe("");
    expect(symInit.status).toBe(0);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("subcommand --help exits 0", async () => {
  const stdout = spyOn(console, "log").mockImplementation(() => {});
  try {
    expect(await runCli(["check", "--help"])).toBe(0);
    expect(await runCli(["init", "-h"])).toBe(0);
  } finally {
    stdout.mockRestore();
  }
});

test("audit honors the browser and emits both static and live reports in pretty and SARIF formats", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "kiku-audit-format-"));
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () =>
    new Response("<main>Ready</main>", { headers: { "Content-Type": "text/html" } }) });
  try {
    for (const format of ["pretty", "sarif"]) {
      const child = Bun.spawn([process.execPath, cli, "audit", ".", "--url", server.url.href, "--browser=chromium",
        "--format", format, "--viewports=375x812", "--allow-redirects=false"], { cwd, stdout: "pipe", stderr: "pipe" });
      const [status, output, errors] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      expect(errors).toBe("");
      expect(status).toBe(0);
      if (format === "pretty") {
        expect(output).toContain("kiku check: PASSED");
        expect(output).toContain("kiku verify: PASSED");
      } else {
        expect(JSON.parse(output).runs).toHaveLength(2);
      }
    }
  } finally {
    await server.stop(true);
    rmSync(cwd, { recursive: true, force: true });
  }
}, 20000);
