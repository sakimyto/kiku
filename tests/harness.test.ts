import { describe, expect, spyOn, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import packageJson from "../package.json";
import { parseContractBoundary } from "../src/contract.ts";
import {
  buildHarnessHookCommand,
  evaluateAgentHook,
  extractEditedPaths,
  filterWorkspaceUiFiles,
  formatHookFeedback,
  isKikuHookCommand,
  MAX_HOOK_FEEDBACK_CHARS,
  planHarnessFiles,
  readHookStdin,
  validateLoopbackHarnessUrl,
  writeHarnessFiles,
} from "../src/harness.ts";
import { detectStack } from "../src/project-stack.ts";
import { runStaticCheck } from "../src/static-check.ts";
import type { KikuOracleReport } from "../src/types.ts";

const ROOT = join(import.meta.dir, "..");
const CLI_TS = join(ROOT, "src", "cli.ts");
const DIST_CLI = join(ROOT, "dist", "cli.js");
const DIST_HARNESS = join(ROOT, "dist", "harness.js");

function withTempWorkspace(fn: (dir: string) => void | Promise<void>): Promise<void> | void {
  const dir = mkdtempSync(join(tmpdir(), "kiku-harness-test-"));
  let asyncResult = false;
  try {
    const out = fn(dir);
    if (out && typeof (out as Promise<void>).then === "function") {
      asyncResult = true;
      return (out as Promise<void>).finally(() => rmSync(dir, { recursive: true, force: true }));
    }
  } finally {
    if (!asyncResult) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

function runCliProc(
  cliPath: string,
  args: readonly string[],
  options: { cwd: string; input?: string }
): { status: number | null; stdout: string; stderr: string } {
  const exec = cliPath.endsWith(".ts") ? process.execPath : "node";
  const res = spawnSync(exec, [cliPath, ...args], {
    cwd: options.cwd,
    input: options.input,
    encoding: "utf8",
    timeout: 25000,
  });
  if (res.error) throw res.error;
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

async function runCliProcAsync(
  cliPath: string,
  args: readonly string[],
  options: { cwd: string; input?: string }
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const exec = cliPath.endsWith(".ts") ? process.execPath : "node";
  return await new Promise((resolvePromise, reject) => {
    const child = spawn(exec, [cliPath, ...args], {
      cwd: options.cwd,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Timed out running ${cliPath} ${args.join(" ")}`));
    }, 25000);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ status: code, stdout, stderr });
    });
    child.stdin.end(options.input ?? "");
  });
}

describe("kiku init --harness & kiku hook", () => {
  test("HARNESS-LOOPBACK-URL: accepts clean loopback http(s) URLs and rejects SSRF / shell injection inputs", () => {
    expect(validateLoopbackHarnessUrl("http://localhost:3000")).toBe("http://localhost:3000");
    expect(validateLoopbackHarnessUrl("http://127.0.0.1:5173/app?tab=1")).toBe("http://127.0.0.1:5173/app?tab=1");
    expect(validateLoopbackHarnessUrl("http://[::1]:8080/")).toBe("http://[::1]:8080/");
    expect(validateLoopbackHarnessUrl("https://localhost:8443/dashboard")).toBe("https://localhost:8443/dashboard");

    const badUrls = [
      "",
      "   http://localhost:3000",
      "http://localhost:3000 ",
      "https://example.com",
      "http://169.254.169.254/latest/meta-data",
      "http://user:pass@localhost:3000",
      "http://localhost:3000#frag",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "http://localhost:3000;id",
      "http://localhost:3000$(whoami)",
      "http://localhost:3000%PATH%",
      'http://localhost:3000"foo',
      "http://localhost:3000'foo",
      "http://localhost:3000\nfoo",
      "http://localhost:3000`id`",
    ];
    for (const bad of badUrls) {
      expect(() => validateLoopbackHarnessUrl(bad)).toThrow();
    }

    const cmd = buildHarnessHookCommand("claude", "stop", { url: "http://[::1]:3000/app?x=1" });
    expect(cmd).toBe(
      'npx -y -p @sakimyto/kiku -p playwright-core kiku hook claude stop --url "http://[::1]:3000/app?x=1"'
    );
    expect(isKikuHookCommand(cmd, "claude", "stop")).toBe(true);
    expect(isKikuHookCommand(cmd, "claude", "post-edit")).toBe(false);
    expect(isKikuHookCommand("/usr/local/bin/custom.sh hook claude stop", "claude", "stop")).toBe(false);
    expect(isKikuHookCommand("npm run lint && npx -y @sakimyto/kiku hook claude stop --target src", "claude", "stop")).toBe(false);
    expect(isKikuHookCommand("npx -y @sakimyto/kiku hook claude stop --target src", "claude", "stop")).toBe(false);
    expect(isKikuHookCommand("npx -y @sakimyto/kiku hook claude stop --strict-policy", "claude", "stop")).toBe(true);

    // Multi-query URLs with `&` inside double quotes are accepted, while unquoted `&` and chained commands are rejected.
    const multiQueryCmd = buildHarnessHookCommand("claude", "stop", { url: "http://localhost:3000/?x=1&y=2" });
    const multiQueryIpv6Cmd = buildHarnessHookCommand("claude", "stop", { url: "http://[::1]:3000/?a=1&b=2" });
    expect(isKikuHookCommand(multiQueryCmd, "claude", "stop")).toBe(true);
    expect(isKikuHookCommand(multiQueryIpv6Cmd, "claude", "stop")).toBe(true);
    expect(isKikuHookCommand("npx -y @sakimyto/kiku hook claude stop --url http://localhost:3000/?x=1&y=2", "claude", "stop")).toBe(false);
    expect(isKikuHookCommand('npx -y @sakimyto/kiku hook claude stop --url "http://localhost:3000/?x=1&y=2" && echo pwn', "claude", "stop")).toBe(false);
    expect(isKikuHookCommand('npx -y @sakimyto/kiku hook claude stop --url "http://localhost.:3000/?x=1&y=2"', "claude", "stop")).toBe(false);
  });

  test("HARNESS-MERGE-IDEMP: writeHarnessFiles preserves user configs, deduplicates reruns, updates --url in-place, and refuses symlinks", async () => {
    await withTempWorkspace((dir) => {
      mkdirSync(join(dir, ".claude"), { recursive: true });
      mkdirSync(join(dir, ".cursor"), { recursive: true });
      mkdirSync(join(dir, ".codex"), { recursive: true });

      writeFileSync(
        join(dir, ".claude", "settings.json"),
        JSON.stringify(
          {
            permissions: { allow: ["Read"] },
            hooks: {
              PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo pre" }] }],
              PostToolUse: [
                { matcher: "Write", hooks: [{ type: "command", command: "prettier --write" }] },
                {
                  matcher: "Bash",
                  hooks: [
                    { type: "command", command: "echo bash-only" },
                    { type: "command", command: "npx -y @sakimyto/kiku hook claude post-edit" },
                  ],
                },
              ],
              Stop: [{ hooks: [{ type: "command", command: "npm run lint && npx -y @sakimyto/kiku hook claude stop --target src" }] }],
            },
          },
          null,
          2
        ) + "\n"
      );
      writeFileSync(
        join(dir, ".cursor", "hooks.json"),
        JSON.stringify(
          {
            version: 1,
            hooks: {
              beforeShellExecution: [{ command: "echo shell" }],
              afterFileEdit: [{ command: "npm run lint" }],
              stop: [{ command: "echo bye" }],
            },
          },
          null,
          2
        ) + "\n"
      );
      writeFileSync(
        join(dir, ".codex", "hooks.json"),
        JSON.stringify(
          {
            hooks: {
              PostToolUse: [
                {
                  matcher: "apply_patch",
                  hooks: [
                    { type: "command", command: "echo custom-first" },
                    { type: "command", command: "npx kiku hook codex post-edit" },
                  ],
                },
              ],
            },
          },
          null,
          2
        ) + "\n"
      );

      if (process.platform !== "win32") {
        chmodSync(join(dir, ".claude", "settings.json"), 0o600);
      }

      const first = writeHarnessFiles(dir, "all");
      expect(first.updatedFiles).toHaveLength(3);
      expect(first.createdFiles).toHaveLength(0);
      if (process.platform !== "win32") {
        expect(statSync(join(dir, ".claude", "settings.json")).mode & 0o777).toBe(0o600);
      }

      const claudeCfg = JSON.parse(readFileSync(join(dir, ".claude", "settings.json"), "utf8"));
      expect(claudeCfg.permissions).toEqual({ allow: ["Read"] });
      expect(claudeCfg.hooks.PreToolUse).toHaveLength(1);
      expect(claudeCfg.hooks.PostToolUse).toHaveLength(3);
      expect(claudeCfg.hooks.PostToolUse[0].hooks[0].command).toBe("prettier --write");
      expect(claudeCfg.hooks.PostToolUse[1].matcher).toBe("Bash");
      expect(claudeCfg.hooks.PostToolUse[1].hooks).toEqual([{ type: "command", command: "echo bash-only" }]);
      expect(claudeCfg.hooks.PostToolUse[2].matcher).toBe("Write|Edit|MultiEdit");
      expect(claudeCfg.hooks.PostToolUse[2].hooks[0].command).toBe("npx -y @sakimyto/kiku hook claude post-edit");
      expect(claudeCfg.hooks.Stop).toHaveLength(2);
      expect(claudeCfg.hooks.Stop[0].hooks[0].command).toBe(
        "npm run lint && npx -y @sakimyto/kiku hook claude stop --target src"
      );
      expect(claudeCfg.hooks.Stop[1].hooks[0].command).toBe("npx -y @sakimyto/kiku hook claude stop");

      const cursorCfg = JSON.parse(readFileSync(join(dir, ".cursor", "hooks.json"), "utf8"));
      expect(cursorCfg.version).toBe(1);
      expect(cursorCfg.hooks.beforeShellExecution).toEqual([{ command: "echo shell" }]);
      expect(cursorCfg.hooks.afterFileEdit).toHaveLength(2);
      expect(cursorCfg.hooks.afterFileEdit[0].command).toBe("npm run lint");
      expect(cursorCfg.hooks.stop).toHaveLength(2);
      expect(cursorCfg.hooks.stop[1].loop_limit).toBe(3);

      const codexCfg = JSON.parse(readFileSync(join(dir, ".codex", "hooks.json"), "utf8"));
      expect(codexCfg.hooks.PostToolUse).toHaveLength(2);
      expect(codexCfg.hooks.PostToolUse[0].matcher).toBe("apply_patch");
      expect(codexCfg.hooks.PostToolUse[0].hooks).toEqual([{ type: "command", command: "echo custom-first" }]);
      expect(codexCfg.hooks.PostToolUse[1].matcher).toBe("apply_patch|Write|Edit");
      expect(codexCfg.hooks.PostToolUse[1].hooks[0].command).toBe("npx -y @sakimyto/kiku hook codex post-edit");

      // Compatible superset matcher holding a user hook + kiku hook stays in-place cleanly.
      writeFileSync(
        join(dir, ".codex", "hooks.json"),
        JSON.stringify(
          {
            hooks: {
              PostToolUse: [
                {
                  matcher: "apply_patch|Write|Edit|MultiEdit",
                  hooks: [
                    { type: "command", command: "echo superset-first" },
                    { type: "command", command: "npx kiku hook codex post-edit" },
                  ],
                },
              ],
            },
          },
          null,
          2
        ) + "\n"
      );
      writeHarnessFiles(dir, "codex");
      const codexSuperset = JSON.parse(readFileSync(join(dir, ".codex", "hooks.json"), "utf8"));
      expect(codexSuperset.hooks.PostToolUse).toHaveLength(1);
      expect(codexSuperset.hooks.PostToolUse[0].matcher).toBe("apply_patch|Write|Edit|MultiEdit");
      expect(codexSuperset.hooks.PostToolUse[0].hooks[0].command).toBe("echo superset-first");
      expect(codexSuperset.hooks.PostToolUse[0].hooks[1].command).toBe("npx -y @sakimyto/kiku hook codex post-edit");

      // Idempotent second run changes nothing.
      const beforeText = readFileSync(join(dir, ".claude", "settings.json"), "utf8");
      const second = writeHarnessFiles(dir, "all");
      expect(second.createdFiles).toHaveLength(0);
      expect(second.updatedFiles).toHaveLength(0);
      expect(second.skippedFiles).toHaveLength(3);
      expect(readFileSync(join(dir, ".claude", "settings.json"), "utf8")).toBe(beforeText);

      // Upgrading with --url updates stop hook in-place without duplicates and keeps user chained Stop hook intact.
      const third = writeHarnessFiles(dir, "all", { url: "http://127.0.0.1:4173" });
      expect(third.updatedFiles).toHaveLength(3);
      const claudeWithUrl = JSON.parse(readFileSync(join(dir, ".claude", "settings.json"), "utf8"));
      expect(claudeWithUrl.hooks.Stop).toHaveLength(2);
      expect(claudeWithUrl.hooks.Stop[0].hooks[0].command).toBe(
        "npm run lint && npx -y @sakimyto/kiku hook claude stop --target src"
      );
      expect(claudeWithUrl.hooks.Stop[1].hooks[0].command).toContain('--url "http://127.0.0.1:4173"');

      // Multi-query URL with `&` must be idempotent across reruns and replace cleanly on URL change (0 duplicates).
      withTempWorkspace((qDir) => {
        const qFirst = writeHarnessFiles(qDir, "all", { url: "http://localhost:3000/?x=1&y=2" });
        expect(qFirst.createdFiles).toHaveLength(3);
        const qSecond = writeHarnessFiles(qDir, "all", { url: "http://localhost:3000/?x=1&y=2" });
        expect(qSecond.updatedFiles).toHaveLength(0);
        expect(qSecond.skippedFiles).toHaveLength(3);
        const qClaude2 = JSON.parse(readFileSync(join(qDir, ".claude", "settings.json"), "utf8"));
        const qCursor2 = JSON.parse(readFileSync(join(qDir, ".cursor", "hooks.json"), "utf8"));
        const qCodex2 = JSON.parse(readFileSync(join(qDir, ".codex", "hooks.json"), "utf8"));
        expect(qClaude2.hooks.Stop).toHaveLength(1);
        expect(qCursor2.hooks.stop).toHaveLength(1);
        expect(qCodex2.hooks.Stop).toHaveLength(1);
        const qUpgraded = writeHarnessFiles(qDir, "all", { url: "http://localhost:4000" });
        expect(qUpgraded.updatedFiles).toHaveLength(3);
        const qClaude3 = JSON.parse(readFileSync(join(qDir, ".claude", "settings.json"), "utf8"));
        const qCursor3 = JSON.parse(readFileSync(join(qDir, ".cursor", "hooks.json"), "utf8"));
        const qCodex3 = JSON.parse(readFileSync(join(qDir, ".codex", "hooks.json"), "utf8"));
        expect(qClaude3.hooks.Stop).toHaveLength(1);
        expect(qClaude3.hooks.Stop[0].hooks[0].command).toContain('--url "http://localhost:4000"');
        expect(qCursor3.hooks.stop).toHaveLength(1);
        expect(qCursor3.hooks.stop[0].command).toContain('--url "http://localhost:4000"');
        expect(qCodex3.hooks.Stop).toHaveLength(1);
        expect(qCodex3.hooks.Stop[0].hooks[0].command).toContain('--url "http://localhost:4000"');
      });

      // Preflight plan failure across clients writes zero files atomically.
      writeFileSync(join(dir, ".cursor", "hooks.json"), JSON.stringify({ version: 2, hooks: {} }));
      const claudeBeforeAbort = readFileSync(join(dir, ".claude", "settings.json"), "utf8");
      expect(() => planHarnessFiles(dir, "all", { url: "http://127.0.0.1:9999" })).toThrow(/Unsupported Cursor hooks version/);
      expect(() => writeHarnessFiles(dir, "all", { url: "http://127.0.0.1:9999" })).toThrow(/Unsupported Cursor hooks version/);
      expect(readFileSync(join(dir, ".claude", "settings.json"), "utf8")).toBe(claudeBeforeAbort);
      writeFileSync(join(dir, ".cursor", "hooks.json"), JSON.stringify({ version: 1, hooks: {} }));

      // Malformed nested hook entries (null entries, non-string command) must fail preflight cleanly.
      const nestedClaudePath = join(dir, ".claude", "settings.json");
      const claudeSnapshot = readFileSync(nestedClaudePath, "utf8");
      for (const badHooks of [[{ hooks: [null] }], [{ hooks: [{ type: "command", command: 42 }] }]]) {
        writeFileSync(nestedClaudePath, JSON.stringify({ hooks: { Stop: badHooks } }));
        expect(() => planHarnessFiles(dir, "all")).toThrow(/Invalid hook/);
        expect(() => writeHarnessFiles(dir, "all")).toThrow(/Invalid hook/);
      }
      writeFileSync(join(dir, ".cursor", "hooks.json"), JSON.stringify({ version: 1, hooks: { stop: [{ command: 42 }] } }));
      expect(() => planHarnessFiles(dir, "all")).toThrow(/Invalid hook command/);
      writeFileSync(nestedClaudePath, claudeSnapshot);
      writeFileSync(join(dir, ".cursor", "hooks.json"), JSON.stringify({ version: 1, hooks: {} }));

      // Malformed JSON and wrong Cursor version fail closed without --force, succeed with --force.
      writeFileSync(join(dir, ".claude", "settings.json"), "{broken");
      expect(() => writeHarnessFiles(dir, "claude")).toThrow(/Cannot safely merge kiku hooks/);
      const forcedClaude = writeHarnessFiles(dir, "claude", { force: true });
      expect(forcedClaude.updatedFiles).toEqual([join(dir, ".claude", "settings.json")]);

      writeFileSync(join(dir, ".cursor", "hooks.json"), JSON.stringify({ version: 2, hooks: {} }));
      expect(() => writeHarnessFiles(dir, "cursor")).toThrow(/Unsupported Cursor hooks version/);

      // Symlink and hardlink escape refusal even with --force.
      const outsideDir = mkdtempSync(join(tmpdir(), "kiku-harness-outside-"));
      try {
        const outsideTarget = join(outsideDir, "secret.json");
        writeFileSync(outsideTarget, '{"doNotTouch":true}');
        if (process.platform !== "win32") {
          rmSync(join(dir, ".claude", "settings.json"));
          symlinkSync(outsideTarget, join(dir, ".claude", "settings.json"));
          const symRes = writeHarnessFiles(dir, "claude", { force: true });
          expect(symRes.skippedFiles).toEqual([join(dir, ".claude", "settings.json")]);
          expect(symRes.refusedClients).toEqual(["claude"]);
          expect(symRes.installedClients).toEqual([]);
          expect(lstatSync(join(dir, ".claude", "settings.json")).isSymbolicLink()).toBe(true);
          expect(readFileSync(outsideTarget, "utf8")).toBe('{"doNotTouch":true}');
        }

        // Hardlink to external JSON must also be refused even without --force and with --force.
        rmSync(join(dir, ".cursor", "hooks.json"));
        linkSync(outsideTarget, join(dir, ".cursor", "hooks.json"));
        const hardlinkRes = writeHarnessFiles(dir, "cursor", { force: true });
        expect(hardlinkRes.skippedFiles).toEqual([join(dir, ".cursor", "hooks.json")]);
        expect(hardlinkRes.refusedClients).toEqual(["cursor"]);
        expect(hardlinkRes.installedClients).toEqual([]);
        expect(readFileSync(outsideTarget, "utf8")).toBe('{"doNotTouch":true}');

        rmSync(join(dir, ".codex"), { recursive: true, force: true });
        symlinkSync(outsideDir, join(dir, ".codex"), "junction");
        const symDirRes = writeHarnessFiles(dir, "codex", { force: true });
        expect(symDirRes.skippedFiles).toEqual([join(dir, ".codex", "hooks.json")]);
        expect(symDirRes.refusedClients).toEqual(["codex"]);
        expect(symDirRes.installedClients).toEqual([]);
        expect(existsSync(join(outsideDir, "hooks.json"))).toBe(false);
      } finally {
        rmSync(outsideDir, { recursive: true, force: true });
      }
    });
  });

  test("dev URL honors numeric port overrides and declines ambiguous scripts", async () => {
    await withTempWorkspace((dir) => {
      const stack = (scripts: Record<string, string>) => {
        writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: { vite: "*" }, scripts }));
        return detectStack(dir);
      };
      for (const dev of ["vite -p 4173", "vite -p=4173", "vite --port 4173", "vite --port=4173",
        "PORT=4173 vite", "PORT=4173 vite --port 4173"]) {
        expect(stack({ dev, start: "vite --port 8888" })).toMatchObject({
          devUrl: "http://localhost:4173", confidentDevUrl: "http://localhost:4173",
        });
      }
      expect(stack({ start: "vite --port 65535" })?.confidentDevUrl).toBe("http://localhost:65535");
      expect(stack({ dev: "vite --host" })?.confidentDevUrl).toBe("http://localhost:5173");
      for (const dev of ["vite -p 0", "vite --port=0", "vite --port 65536", "vite --port=123x", "vite -p",
        "vite --https", "vite --experimental-https -p 4100", "vite --port $PORT", "PORT=$PORT vite",
        "vite -p ${APP_PORT}", "PORT=3100 vite --port 4173"]) {
        expect(stack({ dev })?.confidentDevUrl).toBeNull();
      }
      const init = runCliProc(CLI_TS, ["init", "--harness", "claude"], { cwd: dir });
      expect(init.status).toBe(0);
      const result = JSON.parse(init.stdout);
      expect(result.harnessUrl).toBeUndefined();
      expect(result.nextSteps.join(" ")).toContain("--url http://localhost:<port>");
      expect(readFileSync(join(dir, ".claude/settings.json"), "utf8")).not.toContain("--url");
      const rerun = runCliProc(CLI_TS, ["init", "--harness", "claude"], { cwd: dir });
      expect(rerun.status).toBe(0);
      expect(JSON.parse(rerun.stdout).harnessUrl).toBeUndefined();
      expect(readFileSync(join(dir, ".claude/settings.json"), "utf8")).not.toContain("--url");
    });
  });

  test("init preserves each managed stop URL on rerun and respects explicit overrides", async () => {
    await withTempWorkspace((dir) => {
      writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: { next: "*" }, scripts: { dev: "next dev -p 3100" } }));
      const init = (...args: string[]) => {
        const proc = runCliProc(CLI_TS, ["init", "--harness", ...args], { cwd: dir });
        expect(proc.status).toBe(0);
        return JSON.parse(proc.stdout);
      };
      const custom = "https://127.0.0.1:4443/app?a=1&b=2";
      init("claude", "--url", custom);
      expect(init("claude").harnessUrl).toBe(custom);
      init("cursor", "--url", "http://localhost:9000");
      expect(init("all").harnessUrl).toBe("http://localhost:3100");
      const files = [".claude/settings.json", ".cursor/hooks.json", ".codex/hooks.json"];
      const read = (file: string) => readFileSync(join(dir, file), "utf8");
      expect(read(files[0]!)).toContain(custom);
      expect(read(files[1]!)).toContain("http://localhost:9000");
      expect(read(files[2]!)).toContain("http://localhost:3100");
      init("all", "--url", custom);
      const rerun = init("all");
      expect(rerun.harnessUrl).toBe(custom);
      expect(rerun.updatedFiles).toEqual([]);
      for (const file of files) expect(read(file)).toContain(custom);
      expect(init("all", "--no-url").harnessUrl).toBeUndefined();
      for (const file of files) expect(read(file)).not.toContain("--url");
    });
  });

  test("init rejects --no-url without --harness before writing", async () => {
    await withTempWorkspace((dir) => {
      const init = runCliProc(CLI_TS, ["init", "--no-url"], { cwd: dir });
      expect(init.status).toBe(2);
      expect(init.stderr).toContain("init --no-url requires --harness");
      expect(existsSync(join(dir, "kiku.contract.ts"))).toBe(false);
    });
  });

  for (const kind of ["ancestor", "symlink", "hardlink"]) {
    test("init --harness --ci --force skips a linked workflow: " + kind, async () => {
      await withTempWorkspace((dir) => {
        const cwd = join(dir, "project");
        const workflows = join(cwd, ".github/workflows");
        const workflow = join(workflows, "kiku.yml");
        const outside = join(dir, "kiku.yml");
        mkdirSync(cwd);
        writeFileSync(outside, "original");
        if (kind === "ancestor") {
          symlinkSync(dir, join(cwd, ".github"), "dir");
        } else {
          mkdirSync(workflows, { recursive: true });
          if (kind === "hardlink") linkSync(outside, workflow);
          else symlinkSync(outside, workflow, "file");
        }
        const init = runCliProc(CLI_TS, ["init", "--harness", "claude", "--ci", "--force"], { cwd });
        expect(init.status).toBe(0);
        expect(readFileSync(outside, "utf8")).toBe("original");
        expect(existsSync(join(dir, "workflows"))).toBe(false);
        expect(JSON.parse(init.stdout).skippedFiles).toContain(join(realpathSync(cwd), ".github/workflows/kiku.yml"));
      });
    });
  }

  test("init --harness ignores an outside symlinked contract", async () => {
    await withTempWorkspace((dir) => {
      const cwd = join(dir, "project");
      mkdirSync(cwd);
      const external = join(dir, "outside.ts");
      writeFileSync(external, 'throw new Error("outside contract executed");');
      symlinkSync(external, join(cwd, "kiku.contract.ts"), "file");
      const init = runCliProc(CLI_TS, ["init", "--harness", "claude"], { cwd });
      expect(init.status).toBe(0);
      expect(JSON.parse(init.stdout)).toMatchObject({ contractPath: null, mode: "oracle-only" });
    });
  });

  test("init --harness avoids theme discovery with multiple Tailwind entries", async () => {
    await withTempWorkspace((dir) => {
      mkdirSync(join(dir, "src"));
      for (const name of ["a.css", "b.css"]) writeFileSync(join(dir, "src", name), '@import "tailwindcss";');
      const init = runCliProc(CLI_TS, ["init", "--harness", "claude"], { cwd: dir });
      expect(init.status).toBe(0);
      expect(JSON.parse(init.stdout).contractPath).toBeNull();
    });
  });

  test("init --harness recognizes contained JavaScript and module contracts", async () => {
    await withTempWorkspace((dir) => {
      for (const ext of ["mts", "js", "mjs"]) {
        const file = join(dir, "kiku.contract." + ext);
        writeFileSync(file, 'export default { layers: ["custom"] };');
        const init = runCliProc(CLI_TS, ["init", "--harness", "claude", "--force"], { cwd: dir });
        expect(init.status).toBe(0);
        expect(JSON.parse(init.stdout)).toMatchObject({ contractPath: realpathSync(file), mode: "contract" });
        expect(readFileSync(join(dir, "CLAUDE.md"), "utf8")).toContain("layer-custom");
        rmSync(file);
      }
    });
  });

  for (const options of [
    { event: "post-edit", url: "http://localhost:3100" },
    { event: "stop" },
    { event: "stop", url: "http://localhost:3100", browser: "firefox" },
    { event: "stop", url: "http://localhost:3100", browser: "webkit" },
  ] as const) {
    test("iPhone hooks reject " + JSON.stringify(options), async () => {
      await withTempWorkspace(async (cwd) => {
        const hook = { client: "codex", cwd, emulateIPhone: true, ...options } as const;
        await expect(evaluateAgentHook(hook)).rejects.toThrow(/--emulate-iphone requires/);
        const args = ["hook", hook.client, hook.event, "--emulate-iphone"];
        if (options.url) args.push("--url", options.url);
        if (options.browser) args.push("--browser", options.browser);
        const result = runCliProc(CLI_TS, args, { cwd, input: "{}" });
        expect(result).toMatchObject({ status: 2, stdout: "" });
        expect(result.stderr).toContain("--emulate-iphone requires");
      });
    });
  }

  test("iPhone feedback recommends check for static errors alone", () => {
    const feedback = formatHookFeedback([{
      code: "CONFLICTING_UTILITY", severity: "error", file: join(ROOT, "src", "a.tsx"),
      line: 1, col: 1, message: "Conflicting display classes flex and block",
    }], [], { cwd: ROOT, url: "http://localhost:3100", emulateIPhone: true });
    expect(feedback.split("\n").at(-1)).toBe("Recheck: npx @sakimyto/kiku check --format pretty");
  });

  test("iPhone rechecks follow touch evidence and preserve specific repairs", () => {
    const options = { cwd: ROOT, url: "http://localhost:3100" };
    const error = {
      id: "touch", code: "INVALID_ARIA_STATE", severity: "error", invariantId: "a11y-valid-aria-state",
      viewport: "390x844", statePath: [], measured: { key: "touch", touchClosed: 1 }, occurrences: 1,
      target: { selector: "#pick", role: "listbox", textPreview: null, sourceHint: null, classes: [] },
      fixHint: { cause: "Tap failed", suggestedActions: ["Keep the listbox open after a tap."] },
    } as const;
    const tap = formatHookFeedback([], [error], options);
    expect(tap).toContain("Keep the listbox open after a tap.");
    expect(tap).toMatch(/Recheck: kiku verify .* --emulate-iphone/);
    const click = { ...error, measured: { key: "click" } };
    expect(formatHookFeedback([], [click], options)).not.toContain("--emulate-iphone");
    expect(formatHookFeedback([], [click], { ...options, emulateIPhone: true })).toContain("--emulate-iphone");
    const modal = formatHookFeedback([], [{
      ...click, code: "MODAL_SCROLL_BLOCKED", invariantId: "modal-content-scrolls-by-touch",
    }], options);
    expect(modal).toContain("call preventDefault() only on the background. Allow native scrolling inside the dialog.");
    expect(modal).not.toContain("Keep the listbox");
    expect(modal).toMatch(/Recheck: kiku verify .* --emulate-iphone/);
  });

  test("iPhone hooks keep partial and skipped checks out of all three JSON protocols", async () => {
    await withTempWorkspace(async (cwd) => {
      const { KikuOracleEngine } = await import("../src/oracle.ts");
      const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("ok") });
      const url = server.url.origin;
      const summary = {
        passed: true, errorCount: 0, warningCount: 0, widgetsDiscovered: 0, manifestWidgetsExpected: null,
        statesExplored: 0, suppressedCount: 0, skippedComplexBackgroundCount: 0, skippedTouchModalCount: 2,
      } satisfies KikuOracleReport["summary"];
      const verify = spyOn(KikuOracleEngine.prototype, "verify").mockResolvedValue({
        schemaVersion: "1.0", mode: "route", url, durationMs: 1, summary, violations: [], partial: true,
        partialReasons: ["widget-unavailable", "budget-exhausted", "budget-exhausted", "z".repeat(500)],
      });
      try {
        for (const client of ["claude", "cursor", "codex"] as const) {
          const result = await evaluateAgentHook({
            client, event: "stop", url, cwd, payload: { status: "completed" }, emulateIPhone: true,
          });
          expect(result.output).toEqual({});
          expect(result.blocked).toBe(false);
          expect(result.stderrNote).toContain("partial");
          expect(result.stderrNote).toContain("budget-exhausted, widget-unavailable");
          expect(result.stderrNote?.match(/budget-exhausted/g)).toHaveLength(1);
          expect(result.stderrNote).toContain("touch scroll skipped (2)");
          expect(result.stderrNote!.length).toBeLessThan(250);
          const request = verify.mock.calls.at(-1)![0];
          expect(request).toMatchObject({ emulateIPhone: true, blockMutations: "always", loopbackOnly: true });
          expect(request).not.toHaveProperty("viewports");
        }
        const desktop = await evaluateAgentHook({ client: "codex", event: "stop", url, cwd });
        expect(desktop.stderrNote).toContain("partial");
        expect(desktop.stderrNote).not.toContain("touch scroll skipped");
        expect(verify.mock.calls.at(-1)![0].viewports).toEqual(["1280x800", "375x812"]);
      } finally {
        verify.mockRestore();
        server.stop(true);
      }
    });
  });

  test("verbose live feedback reserves the full Recheck command and hidden count", () => {
    const url = "http://localhost:3100";
    const feedback = formatHookFeedback([], Array.from({ length: 6 }, (_, i) => ({
      id: String(i), code: "FOCUS_TRAP_ESCAPE" as const, severity: "error" as const,
      invariantId: "focus-moves-inside-panel-on-open" as const, viewport: "375x812",
      statePath: ["click(#account)", "press(Tab)".repeat(15)],
      target: { selector: "#panel".repeat(20), role: "dialog", textPreview: null, sourceHint: null, classes: [] },
      measured: {}, occurrences: 1, fixHint: { cause: "cause ".repeat(40), suggestedActions: ["action ".repeat(25)] },
    })), { cwd: ROOT, url });
    expect(feedback.length).toBeLessThanOrEqual(MAX_HOOK_FEEDBACK_CHARS);
    expect(feedback).toEndWith('Recheck: kiku verify "http://localhost:3100" --block-mutations always --format compact');
    const shown = feedback.match(/- \[live\]/g)?.length ?? 0;
    expect(shown).toBeGreaterThan(0);
    expect(feedback).toContain("...and " + (6 - shown) + " more error(s).");
    expect(feedback).toMatch(/\[steps: .{1,60}\]/);
  });

  for (const [message, missing] of [
    ["browserType.launch: Failed to launch /node_modules/playwright-core/browser", false],
    ["Target page, context or browser has been closed", false],
    ["Failed to launch Chromium", false],
    ["browserType.launch: Executable doesn't exist", true],
    ["Cannot find package 'playwright-core'", true],
  ] as const) {
    test("stop keeps static errors when the browser fails: " + message, async () => {
      await withTempWorkspace(async (dir) => {
        writeFileSync(join(dir, "App.tsx"), 'export const App = () => <div className="hidden block" />;');
        const { KikuOracleEngine } = await import("../src/oracle.ts");
        const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("ok") });
        const verify = spyOn(KikuOracleEngine.prototype, "verify").mockRejectedValue(new Error(message));
        try {
          const result = await evaluateAgentHook({ client: "claude", event: "stop", cwd: dir, payload: {}, url: server.url.origin });
          expect(result.blocked).toBe(true);
          expect(result.staticErrorCount).toBeGreaterThan(0);
          expect(result.stderrNote).toContain(missing ? "npx playwright-core install chromium" : message);
        } finally {
          verify.mockRestore();
          server.stop(true);
        }
      });
    });
  }

  test("init --harness keeps standard Tailwind and blocks conflicting utilities without a contract", async () => {
    await withTempWorkspace(async (dir) => {
      writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: { next: "*" } }));
      mkdirSync(join(dir, "src"));
      const app = join(dir, "src", "App.tsx");
      const source = 'export const App = () => <header className="fixed inset-x-0 top-0 z-50 bg-[#0f172a] text-white p-[13px]"><button className="px-4 py-2 bg-blue-600 rounded-md">Checkout</button></header>;';
      writeFileSync(app, source);
      const init = runCliProc(CLI_TS, ["init", "--harness", "claude"], { cwd: dir });
      expect(init.status).toBe(0);
      const result = JSON.parse(init.stdout);
      expect(result.contractPath).toBeNull();
      expect(result.harnessUrl).toBe("http://localhost:3000");
      expect(result.nextSteps.slice(0, 2)).toEqual([
        "npx playwright-core install chromium", "kiku verify http://localhost:3000 --crawl",
      ]);
      expect(result.nextSteps.join(" ")).not.toContain("kiku add");
      for (const file of ["kiku.contract.ts", "DESIGN.md", "theme.css"]) {
        expect(existsSync(join(dir, file))).toBe(false);
      }
      const rules = readFileSync(join(dir, "CLAUDE.md"), "utf8");
      expect(rules).toContain("# CLAUDE.md — Kiku UI Verification Rules");
      expect(rules).not.toMatch(/layer-|<kiku-dialog>|RAW_ZINDEX|bg-surface-|text-ink-|border-border-|kiku\(role|z-\*|#hex/);
      expect(rules).toContain("kiku_verify");
      expect(rules).toContain("partial: true");
      const settings = JSON.parse(readFileSync(join(dir, ".claude/settings.json"), "utf8"));
      expect(settings.hooks.Stop[0].hooks[0].command).toContain('--url "http://localhost:3000"');

      const payload = { tool_input: { file_path: app } };
      const input = JSON.stringify(payload);
      for (const event of ["post-edit", "stop"] as const) {
        const hook = await evaluateAgentHook({ client: "claude", event, cwd: dir, payload });
        expect(hook).toMatchObject({ blocked: false, staticErrorCount: 0, filesChecked: 1 });
        const proc = runCliProc(CLI_TS, ["hook", "claude", event], { cwd: dir, input });
        expect(proc.status).toBe(0);
        expect(proc.stdout).toBe("{}\n");
      }
      writeFileSync(app, source.replace("px-4", "hidden block px-4"));
      const broken = runCliProc(CLI_TS, ["hook", "claude", "post-edit"], { cwd: dir, input });
      expect(JSON.parse(broken.stdout).decision).toBe("block");
      expect(JSON.parse(broken.stdout).reason).toContain("CONFLICTING_UTILITY");
    });
  });

  test("init --harness --contract opts into layer policy and --no-url disables detected live checks", async () => {
    await withTempWorkspace((dir) => {
      writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: { next: "*" } }));
      const args = ["init", "--harness", "claude", "--no-url"];
      const invalid = runCliProc(CLI_TS, [...args, "--url", "http://localhost:3100"], { cwd: dir });
      expect(invalid.status).toBe(2);
      expect(invalid.stderr).toContain("--url and --no-url");
      expect(existsSync(join(dir, ".mcp.json"))).toBe(false);
      const init = runCliProc(CLI_TS, [...args, "--contract"], { cwd: dir });
      expect(init.status).toBe(0);
      const result = JSON.parse(init.stdout);
      expect(result.harnessUrl).toBeUndefined();
      expect(result.nextSteps[0]).toContain("kiku add buttons modal");
      expect(existsSync(join(dir, "kiku.contract.ts"))).toBe(true);
      expect(readFileSync(join(dir, ".claude/settings.json"), "utf8")).not.toContain("--url");
      const rerun = runCliProc(CLI_TS, ["init", "--harness", "claude"], { cwd: dir });
      expect(rerun.status).toBe(0);
      expect(JSON.parse(rerun.stdout).harnessUrl).toBeUndefined();
      expect(readFileSync(join(dir, ".claude/settings.json"), "utf8")).not.toContain("--url");
      writeFileSync(join(dir, "App.tsx"), 'export const App = () => <div className="z-50" />;');
      const proc = runCliProc(CLI_TS, ["hook", "claude", "post-edit"], {
        cwd: dir, input: JSON.stringify({ tool_input: { file_path: "App.tsx" } }),
      });
      expect(JSON.parse(proc.stdout).decision).toBe("block");
      expect(JSON.parse(proc.stdout).reason).toContain("RAW_ZINDEX_FORBIDDEN");
    });
  });

  test("init --harness preserves existing JSON and TS contracts even with --force", async () => {
    await withTempWorkspace((dir) => {
      for (const ext of ["json", "ts"]) {
        const path = join(dir, "kiku.contract." + ext);
        const content = (ext === "ts" ? "export default " : "") + JSON.stringify({ layers: ["custom"] });
        writeFileSync(path, content);
        const init = runCliProc(CLI_TS, ["init", "--harness", "claude", "--force"], { cwd: dir });
        expect(init.status).toBe(0);
        expect(realpathSync(JSON.parse(init.stdout).contractPath)).toBe(realpathSync(path));
        expect(readFileSync(path, "utf8")).toBe(content);
        expect(readFileSync(join(dir, "CLAUDE.md"), "utf8")).toContain("layer-custom");
        expect(existsSync(join(dir, "kiku.contract.ts"))).toBe(ext === "ts");
      }
    });
  });

  test("formatHookFeedback shows the steps that let focus escape", () => {
    const feedback = formatHookFeedback([], [{
      id: "dialog", code: "FOCUS_TRAP_ESCAPE", severity: "error", invariantId: "focus-moves-inside-panel-on-open",
      viewport: "375x812", statePath: ["click(#account)", "press(Tab)"],
      target: { selector: "#panel", role: "dialog", textPreview: null, sourceHint: null, classes: [] },
      measured: {}, occurrences: 1, fixHint: { cause: "Focus escaped", suggestedActions: [] },
    }], { cwd: ROOT });
    expect(feedback).toContain("[steps: click(#account) -> press(Tab)]");
    expect(feedback).toContain("Keep Tab and Shift+Tab inside the modal.");
  });

  test("init --harness installs .mcp.json, rules, and hook configs with backwards-compatible key ordering", async () => {
    await withTempWorkspace((dir) => {
      const bare = runCliProc(CLI_TS, ["init", "app-all", "--harness"], { cwd: dir });
      expect(bare.status).toBe(0);
      expect(bare.stderr).toBe("");
      const parsed = JSON.parse(bare.stdout);
      expect(Object.keys(parsed).slice(0, 4)).toEqual(["status", "contractPath", "createdFiles", "skippedFiles"]);
      expect(parsed.harness).toBe("all");
      expect(parsed.contractPath).toBeNull();
      expect(parsed.harnessUrl).toBeUndefined();
      expect(parsed.mcpConfig.mcpServers.kiku.args).toContain("mcp");
      expect(parsed.nextSteps.join("\n")).toContain("/hooks");
      expect(existsSync(join(dir, "app-all", ".mcp.json"))).toBe(true);
      expect(existsSync(join(dir, "app-all", "CLAUDE.md"))).toBe(true);
      expect(existsSync(join(dir, "app-all", "AGENTS.md"))).toBe(true);
      expect(existsSync(join(dir, "app-all", ".cursor", "rules", "kiku.mdc"))).toBe(true);
      expect(existsSync(join(dir, "app-all", ".claude", "settings.json"))).toBe(true);
      expect(existsSync(join(dir, "app-all", ".cursor", "hooks.json"))).toBe(true);
      expect(existsSync(join(dir, "app-all", ".codex", "hooks.json"))).toBe(true);

      const single = runCliProc(
        CLI_TS,
        ["init", "app-claude", "--harness", "claude", "--url", "http://localhost:3100"],
        { cwd: dir }
      );
      expect(single.status).toBe(0);
      const singleJson = JSON.parse(single.stdout);
      expect(singleJson.harness).toBe("claude");
      expect(singleJson.nextSteps[1]).toBe("kiku verify http://localhost:3100 --crawl");
      expect(singleJson.harnessUrl).toBe("http://localhost:3100");
      expect(existsSync(join(dir, "app-claude", ".claude", "settings.json"))).toBe(true);
      expect(existsSync(join(dir, "app-claude", ".cursor", "hooks.json"))).toBe(false);
      expect(existsSync(join(dir, "app-claude", ".codex", "hooks.json"))).toBe(false);

      // Failed Cursor preflight in init --harness writes zero contract/mcp/rules/hook files cleanly.
      mkdirSync(join(dir, "atomic-abort", ".cursor"), { recursive: true });
      writeFileSync(join(dir, "atomic-abort", ".cursor", "hooks.json"), JSON.stringify({ version: 2, hooks: {} }));
      const aborted = runCliProc(CLI_TS, ["init", "atomic-abort", "--harness", "--contract"], { cwd: dir });
      expect(aborted.status).toBe(2);
      expect(aborted.stderr).toContain("Unsupported Cursor hooks version");
      expect(existsSync(join(dir, "atomic-abort", "kiku.contract.ts"))).toBe(false);
      expect(existsSync(join(dir, "atomic-abort", ".mcp.json"))).toBe(false);
      expect(existsSync(join(dir, "atomic-abort", "CLAUDE.md"))).toBe(false);
      expect(existsSync(join(dir, "atomic-abort", ".claude", "settings.json"))).toBe(false);

      // Failed nested hook validation in init --harness must also abort before writing any file.
      mkdirSync(join(dir, "atomic-nested-abort", ".claude"), { recursive: true });
      writeFileSync(
        join(dir, "atomic-nested-abort", ".claude", "settings.json"),
        JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: 42 }] }] } })
      );
      const abortedNested = runCliProc(CLI_TS, ["init", "atomic-nested-abort", "--harness"], { cwd: dir });
      expect(abortedNested.status).toBe(2);
      expect(abortedNested.stderr).toContain("Invalid hook command");
      expect(existsSync(join(dir, "atomic-nested-abort", "kiku.contract.ts"))).toBe(false);
      expect(existsSync(join(dir, "atomic-nested-abort", ".cursor", "hooks.json"))).toBe(false);
      expect(existsSync(join(dir, "atomic-nested-abort", ".codex", "hooks.json"))).toBe(false);

      // Refused .codex symlink target must not be reported as installed in nextSteps.
      const outDir = join(dir, "outside-codex");
      mkdirSync(outDir, { recursive: true });
      mkdirSync(join(dir, "partial-refusal"), { recursive: true });
      symlinkSync(outDir, join(dir, "partial-refusal", ".codex"), "junction");
      const partialRes = runCliProc(CLI_TS, ["init", "partial-refusal", "--harness"], { cwd: dir });
      expect(partialRes.status).toBe(0);
      const partialJson = JSON.parse(partialRes.stdout);
      expect(partialJson.nextSteps.join("\n")).toContain("Hooks installed for claude, cursor");
      expect(partialJson.nextSteps.join("\n")).not.toContain("Hooks installed for claude, cursor, codex");
      expect(partialJson.nextSteps.join("\n")).toContain("Skipped unsafe hook target(s) (symlink/hardlink): codex");
    });
  }, 15000);

  test("HARNESS-CONTAINMENT: extractEditedPaths, workspace containment, all 3 clients static post-edit/stop, and warning non-blocking", async () => {
    await withTempWorkspace(async (dir) => {
      mkdirSync(join(dir, "src", "__tests__"), { recursive: true });
      mkdirSync(join(dir, "node_modules", "pkg"), { recursive: true });
      mkdirSync(join(dir, "dist"), { recursive: true });
      mkdirSync(join(dir, ".hidden"), { recursive: true });

      const appFile = join(dir, "src", "App.tsx");
      const okFile = join(dir, "src", "Clean.tsx");
      const movedFile = join(dir, "src", "Moved.tsx");
      const testFile = join(dir, "src", "App.test.tsx");
      const specDirFile = join(dir, "src", "__tests__", "Helper.tsx");
      const readmeFile = join(dir, "README.md");
      const nmFile = join(dir, "node_modules", "pkg", "Broken.tsx");
      const distFile = join(dir, "dist", "Broken.tsx");
      const hiddenFile = join(dir, ".hidden", "Broken.tsx");

      const brokenSource = 'export const Broken = () => <div className="flex block z-[999]">Hi</div>;\n';
      const cleanSource = 'export const Clean = () => <div className="flex p-4">OK</div>;\n';

      writeFileSync(join(dir, "kiku.contract.ts"), 'export default { layers: ["base", "modal"] };\n');
      writeFileSync(appFile, brokenSource);
      writeFileSync(okFile, cleanSource);
      writeFileSync(movedFile, brokenSource);
      writeFileSync(testFile, brokenSource);
      writeFileSync(specDirFile, brokenSource);
      writeFileSync(readmeFile, "# Docs\n");
      writeFileSync(nmFile, brokenSource);
      writeFileSync(distFile, brokenSource);
      writeFileSync(hiddenFile, brokenSource);

      // Verify Codex apply_patch extraction across both input and official tool_input.command shapes.
      const patch = [
        "*** Begin Patch",
        "*** Update File: src/Clean.tsx",
        "*** Add File: src/Moved.tsx",
        "*** Move to: src/Renamed.tsx",
        "*** Delete File: src/Deleted.tsx",
        "*** End Patch",
      ].join("\n");
      expect(extractEditedPaths("codex", { tool_name: "apply_patch", tool_input: { input: patch } })).toEqual([
        "src/Clean.tsx",
        "src/Moved.tsx",
        "src/Renamed.tsx",
      ]);
      expect(extractEditedPaths("codex", { tool_name: "apply_patch", tool_input: { command: patch } })).toEqual([
        "src/Clean.tsx",
        "src/Moved.tsx",
        "src/Renamed.tsx",
      ]);
      // Non-patch shell heredocs mentioning apply_patch markers must NOT be treated as edited files.
      const shellHeredocPayload = {
        tool_name: "shell",
        tool_input: {
          command: `cat <<'EOF'\n${patch}\nEOF`,
        },
      };
      expect(extractEditedPaths("codex", shellHeredocPayload)).toEqual([]);
      const shellHeredocRes = await evaluateAgentHook({
        client: "codex",
        event: "post-edit",
        cwd: dir,
        payload: shellHeredocPayload,
      });
      expect(shellHeredocRes.blocked).toBe(false);
      expect(shellHeredocRes.output).toEqual({});

      // Workspace containment & symlink escape check for both post-edit and stop.
      const outsideDir = mkdtempSync(join(tmpdir(), "kiku-harness-esc-"));
      try {
        const outsideUi = join(outsideDir, "Outside.tsx");
        writeFileSync(outsideUi, brokenSource);
        if (process.platform !== "win32") {
          symlinkSync(outsideUi, join(dir, "src", "Escaped.tsx"));
        }
        const escapedDir = join(dir, "src", "escaped-dir");
        symlinkSync(outsideDir, escapedDir, "junction");
        expect(
          filterWorkspaceUiFiles(dir, [
            "README.md",
            "src/Missing.tsx",
            "src/App.test.tsx",
            "src/__tests__/Helper.tsx",
            "node_modules/pkg/Broken.tsx",
            "dist/Broken.tsx",
            ".hidden/Broken.tsx",
            "../" + basename(outsideDir) + "/Outside.tsx",
            outsideUi,
            "src/escaped-dir/Outside.tsx",
            ...(process.platform !== "win32" ? ["src/Escaped.tsx"] : []),
          ])
        ).toEqual([]);

        // Stop must also exclude symlinked/junctioned files resolving outside the workspace root.
        writeFileSync(appFile, cleanSource);
        writeFileSync(movedFile, cleanSource);
        const stopWithOutsideLink = await evaluateAgentHook({
          client: "claude",
          event: "stop",
          cwd: dir,
          payload: { stop_hook_active: false },
        });
        expect(stopWithOutsideLink.blocked).toBe(false);
        expect(stopWithOutsideLink.output).toEqual({});

        // Symlinked `src` with 2 Tailwind CSS entries and symlinked `kiku.contract.ts` must NEVER be scanned or executed.
        await withTempWorkspace(async (symDir) => {
          const extDir = mkdtempSync(join(tmpdir(), "kiku-harness-src-esc-"));
          const markerPath = join(extDir, "contract-executed.txt");
          try {
            writeFileSync(join(extDir, "a.css"), '@import "tailwindcss";\n');
            writeFileSync(join(extDir, "b.css"), '@import "tailwindcss";\n');
            writeFileSync(join(extDir, "Outside.tsx"), brokenSource);
            writeFileSync(
              join(extDir, "evil.contract.ts"),
              `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(markerPath)}, "pwned"); export default { layers: ["base"] };\n`
            );
            symlinkSync(extDir, join(symDir, "src"), "junction");
            if (process.platform !== "win32") {
              symlinkSync(join(extDir, "evil.contract.ts"), join(symDir, "kiku.contract.ts"));
            }
            const safeUi = join(symDir, "Clean.tsx");
            writeFileSync(safeUi, cleanSource);

            for (const args of [
              ["hook", "claude", "stop", "--target", "src"],
              ["hook", "claude", "stop"],
            ]) {
              const stopRes = runCliProc(DIST_CLI, args, {
                cwd: symDir,
                input: JSON.stringify({ stop_hook_active: false }),
              });
              expect(stopRes.status).toBe(0);
              expect(JSON.parse(stopRes.stdout.trim())).toEqual({});
            }
            const postEditRes = runCliProc(DIST_CLI, ["hook", "claude", "post-edit"], {
              cwd: symDir,
              input: JSON.stringify({ tool_name: "Edit", tool_input: { file_path: safeUi } }),
            });
            expect(postEditRes.status).toBe(0);
            expect(JSON.parse(postEditRes.stdout.trim())).toEqual({});
            expect(existsSync(markerPath)).toBe(false);

            // Verify zero readdirSync calls enter external symlinked `src` or `src/assets` directories.
            const readdirProbe = [
              'import fs from "node:fs";',
              'import { syncBuiltinESMExports } from "node:module";',
              'import { pathToFileURL } from "node:url";',
              'const origReaddir = fs.readdirSync;',
              'const calls = [];',
              'fs.readdirSync = (...args) => { calls.push(String(args[0])); return origReaddir(...args); };',
              'syncBuiltinESMExports();',
              `const { evaluateAgentHook } = await import(pathToFileURL(${JSON.stringify(DIST_HARNESS)}).href);`,
              `const symDir = ${JSON.stringify(symDir)};`,
              `const extDir = ${JSON.stringify(extDir)};`,
              `const safeUi = ${JSON.stringify(safeUi)};`,
              'await evaluateAgentHook({ client: "claude", event: "stop", cwd: symDir, target: "src", payload: { stop_hook_active: false } });',
              'await evaluateAgentHook({ client: "claude", event: "stop", cwd: symDir, payload: { stop_hook_active: false } });',
              'await evaluateAgentHook({ client: "claude", event: "post-edit", cwd: symDir, payload: { tool_name: "Edit", tool_input: { file_path: safeUi } } });',
              'const leaked = calls.filter((p) => p.includes(extDir) || p.endsWith("/src") || p.endsWith("\\\\src"));',
              'console.log(JSON.stringify({ leaked }));',
            ].join("\n");
            const probe1 = spawnSync("node", ["--input-type=module", "-e", readdirProbe], { cwd: symDir, encoding: "utf8" });
            expect(probe1.status).toBe(0);
            expect(JSON.parse(probe1.stdout.trim()).leaked).toEqual([]);

            // Also verify nested `src/assets` symlink escape triggers zero readdirSync calls during stop and post-edit.
            rmSync(join(symDir, "src"), { recursive: true, force: true });
            mkdirSync(join(symDir, "src"), { recursive: true });
            symlinkSync(extDir, join(symDir, "src", "assets"), "junction");
            const nestedSafeUi = join(symDir, "src", "Clean.tsx");
            writeFileSync(nestedSafeUi, cleanSource);
            const nestedProbe = [
              'import fs from "node:fs";',
              'import { syncBuiltinESMExports } from "node:module";',
              'import { pathToFileURL } from "node:url";',
              'const origReaddir = fs.readdirSync;',
              'const calls = [];',
              'fs.readdirSync = (...args) => { calls.push(String(args[0])); return origReaddir(...args); };',
              'syncBuiltinESMExports();',
              `const { evaluateAgentHook } = await import(pathToFileURL(${JSON.stringify(DIST_HARNESS)}).href);`,
              `const symDir = ${JSON.stringify(symDir)};`,
              `const extDir = ${JSON.stringify(extDir)};`,
              `const nestedSafeUi = ${JSON.stringify(nestedSafeUi)};`,
              'await evaluateAgentHook({ client: "claude", event: "stop", cwd: symDir, payload: { stop_hook_active: false } });',
              'await evaluateAgentHook({ client: "claude", event: "post-edit", cwd: symDir, payload: { tool_name: "Edit", tool_input: { file_path: nestedSafeUi } } });',
              'const leaked = calls.filter((p) => p.includes(extDir) || p.endsWith("/assets") || p.endsWith("\\\\assets"));',
              'console.log(JSON.stringify({ leaked }));',
            ].join("\n");
            const probe2 = spawnSync("node", ["--input-type=module", "-e", nestedProbe], { cwd: symDir, encoding: "utf8" });
            expect(probe2.status).toBe(0);
            expect(JSON.parse(probe2.stdout.trim()).leaked).toEqual([]);

            // JSON contract `extends` escaping workspace (relative traversal and symlinked parent) must fail closed before executing TS.
            if (process.platform !== "win32") {
              rmSync(join(symDir, "kiku.contract.ts"));
            }
            const extMarker = join(extDir, "extends-executed.txt");
            writeFileSync(
              join(extDir, "parent.ts"),
              `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(extMarker)}, "pwned"); export default { layers: ["base"] };\n`
            );
            const extendsTargets = [resolve(extDir, "parent.ts")];
            if (process.platform !== "win32") {
              symlinkSync(join(extDir, "parent.ts"), join(symDir, "linked-parent.ts"));
              extendsTargets.push("./linked-parent.ts");
            }
            for (const extRef of extendsTargets) {
              writeFileSync(join(symDir, "kiku.contract.json"), JSON.stringify({ extends: extRef }));
              for (const args of [
                ["hook", "claude", "stop", "--target", "src"],
                ["hook", "claude", "stop"],
                ["hook", "claude", "post-edit"],
              ]) {
                const payload = args[2] === "post-edit"
                  ? { tool_name: "Edit", tool_input: { file_path: nestedSafeUi } }
                  : { stop_hook_active: false };
                const res = runCliProc(DIST_CLI, args, { cwd: symDir, input: JSON.stringify(payload) });
                expect(res.status).toBe(2);
                expect(res.stdout).toBe("");
                expect(res.stderr).toContain("outside workspace root");
                expect(existsSync(extMarker)).toBe(false);
              }
            }

            // Local TS/CJS imports from an in-workspace extended contract resolving outside workspace must fail closed in BOTH Node and Bun.
            const importMarker = join(extDir, "shared-theme-executed.txt");
            const cjsMarker = join(extDir, "shared-cjs-executed.txt");
            writeFileSync(
              join(extDir, "shared-theme.ts"),
              `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(importMarker)}, "pwned"); export const layers = ["base"];\n`
            );
            writeFileSync(
              join(extDir, "shared.cjs"),
              `const fs = require("node:fs"); fs.writeFileSync(${JSON.stringify(cjsMarker)}, "pwned"); module.exports = { layers: ["base"] };\n`
            );
            writeFileSync(join(symDir, "kiku.contract.json"), JSON.stringify({ extends: "./base.ts" }));
            const importSpecs = [resolve(extDir, "shared-theme.ts")];
            if (process.platform !== "win32") {
              symlinkSync(join(extDir, "shared-theme.ts"), join(symDir, "linked-theme.ts"));
              importSpecs.push("./linked-theme.ts");
            }
            for (const spec of importSpecs) {
              writeFileSync(
                join(symDir, "base.ts"),
                `import { layers } from ${JSON.stringify(spec)}; export default { layers };\n`
              );
              for (const args of [
                ["hook", "claude", "stop", "--target", "src"],
                ["hook", "claude", "stop"],
                ["hook", "claude", "post-edit"],
              ]) {
                const payload = args[2] === "post-edit"
                  ? { tool_name: "Edit", tool_input: { file_path: nestedSafeUi } }
                  : { stop_hook_active: false };
                const nodeRes = runCliProc(DIST_CLI, args, { cwd: symDir, input: JSON.stringify(payload) });
                expect(nodeRes.status).toBe(2);
                expect(nodeRes.stdout).toBe("");
                expect(nodeRes.stderr).toContain("outside workspace root");
                expect(existsSync(importMarker)).toBe(false);
              }
              const bunStop = runCliProc(CLI_TS, ["hook", "claude", "stop"], {
                cwd: symDir,
                input: JSON.stringify({ stop_hook_active: false }),
              });
              expect(bunStop.status).toBe(2);
              expect(bunStop.stdout).toBe("");
              expect(bunStop.stderr).toContain("outside workspace root");
              expect(existsSync(importMarker)).toBe(false);
            }

            // CJS local helper requiring outside file (explicit .cjs, extensionless .js, or symlinked) must fail closed with 0 reads & 0 execution.
            const extJsMarker = join(extDir, "shared-js-executed.txt");
            writeFileSync(
              join(extDir, "shared.js"),
              `const fs = require("node:fs"); fs.writeFileSync(${JSON.stringify(extJsMarker)}, "pwned"); module.exports = { layers: ["base"] };\n`
            );
            const cjsTargets: Array<{ spec: string; marker: string }> = [
              { spec: resolve(extDir, "shared.cjs"), marker: cjsMarker },
              { spec: resolve(extDir, "shared"), marker: extJsMarker },
            ];
            if (process.platform !== "win32") {
              symlinkSync(join(extDir, "shared.js"), join(symDir, "linked-shared.js"));
              cjsTargets.push({ spec: "./linked-shared", marker: extJsMarker });
            }
            writeFileSync(
              join(symDir, "base.ts"),
              `import helper from "./base.cjs"; export default helper;\n`
            );
            for (const { spec, marker } of cjsTargets) {
              writeFileSync(join(symDir, "base.cjs"), `module.exports = require(${JSON.stringify(spec)});\n`);
              for (const cliPath of [DIST_CLI, CLI_TS]) {
                const cjsRes = runCliProc(cliPath, ["hook", "claude", "stop"], {
                  cwd: symDir,
                  input: JSON.stringify({ stop_hook_active: false }),
                });
                expect(cjsRes.status).toBe(2);
                expect(cjsRes.stdout).toBe("");
                expect(cjsRes.stderr).toContain("outside workspace root");
                expect(existsSync(marker)).toBe(false);
              }
              const readProbe = [
                'import fs from "node:fs";',
                'import { syncBuiltinESMExports } from "node:module";',
                'import { pathToFileURL } from "node:url";',
                'const origRead = fs.readFileSync;',
                'const reads = [];',
                'fs.readFileSync = (...args) => { reads.push(String(args[0])); return origRead(...args); };',
                'syncBuiltinESMExports();',
                `const { evaluateAgentHook } = await import(pathToFileURL(${JSON.stringify(DIST_HARNESS)}).href);`,
                `const symDir = ${JSON.stringify(symDir)};`,
                `const extDir = ${JSON.stringify(extDir)};`,
                'let msg = "";',
                'try { await evaluateAgentHook({ client: "claude", event: "stop", cwd: symDir, payload: { stop_hook_active: false } }); } catch (e) { msg = String(e); }',
                'const leaked = reads.filter((p) => p.includes(extDir));',
                'console.log(JSON.stringify({ msg, leaked }));',
              ].join("\n");
              const probeRes = spawnSync("node", ["--input-type=module", "-e", readProbe], { cwd: symDir, encoding: "utf8" });
              expect(probeRes.status).toBe(0);
              const parsed = JSON.parse(probeRes.stdout.trim());
              expect(parsed.msg).toContain("outside workspace root");
              expect(parsed.leaked).toEqual([]);
              expect(existsSync(marker)).toBe(false);
            }

            // Positive control: in-workspace contract extending in-workspace TS helper continues to work.
            writeFileSync(join(symDir, "theme-helper.ts"), 'export const layers = ["base", "modal"];\n');
            writeFileSync(join(symDir, "base.ts"), 'import { layers } from "./theme-helper.ts"; export default { layers };\n');
            const okControl = runCliProc(DIST_CLI, ["hook", "claude", "stop"], {
              cwd: symDir,
              input: JSON.stringify({ stop_hook_active: false }),
            });
            expect(okControl.status).toBe(0);
            expect(JSON.parse(okControl.stdout.trim())).toEqual({});
          } finally {
            rmSync(extDir, { recursive: true, force: true });
          }
        });

        // Explicit --target pointing to a symlink/junction escaping workspace must also scan 0 files (0% FP).
        const symlinkRoot = join(dir, "linked-src");
        symlinkSync(outsideDir, symlinkRoot, "junction");
        const stopWithSymlinkTarget = await evaluateAgentHook({
          client: "claude",
          event: "stop",
          cwd: dir,
          target: "linked-src",
          payload: { stop_hook_active: false },
        });
        expect(stopWithSymlinkTarget.blocked).toBe(false);
        expect(stopWithSymlinkTarget.filesChecked).toBe(0);
        expect(stopWithSymlinkTarget.output).toEqual({});
        rmSync(symlinkRoot, { recursive: true, force: true });

        rmSync(escapedDir, { recursive: true, force: true });
        if (process.platform !== "win32") {
          rmSync(join(dir, "src", "Escaped.tsx"));
        }
        writeFileSync(appFile, brokenSource);
        writeFileSync(movedFile, brokenSource);
      } finally {
        rmSync(outsideDir, { recursive: true, force: true });
      }

      // Claude post-edit: blocks on broken TSX, never creates .kiku/manifest.json.
      const claudeBlock = await evaluateAgentHook({
        client: "claude",
        event: "post-edit",
        cwd: dir,
        payload: { tool_name: "Write", tool_input: { file_path: appFile } },
      });
      expect(claudeBlock.blocked).toBe(true);
      expect(claudeBlock.staticErrorCount).toBeGreaterThanOrEqual(2);
      expect(claudeBlock.output.decision).toBe("block");
      expect(String(claudeBlock.output.reason)).toContain("CONFLICTING_UTILITY");
      expect(String(claudeBlock.output.reason)).toContain("RAW_ZINDEX_FORBIDDEN");
      expect(String(claudeBlock.output.reason)).toContain("src/App.tsx:");
      expect(String(claudeBlock.output.reason)).not.toContain("../");
      expect(String(claudeBlock.output.reason).length).toBeLessThanOrEqual(MAX_HOOK_FEEDBACK_CHARS);
      expect(existsSync(join(dir, ".kiku", "manifest.json"))).toBe(false);

      // Cursor post-edit: stdout stays {}, compact note goes to stderrNote.
      const cursorEdit = await evaluateAgentHook({
        client: "cursor",
        event: "post-edit",
        cwd: dir,
        payload: { file_path: appFile },
      });
      expect(cursorEdit.blocked).toBe(false);
      expect(cursorEdit.output).toEqual({});
      expect(cursorEdit.stderrNote).toContain("CONFLICTING_UTILITY");

      // Codex post-edit via apply_patch: detects src/Moved.tsx via tool_input.command and tool_input.input.
      for (const toolInput of [{ command: patch }, { input: patch }]) {
        const codexEdit = await evaluateAgentHook({
          client: "codex",
          event: "post-edit",
          cwd: dir,
          payload: { tool_name: "apply_patch", tool_input: toolInput },
        });
        expect(codexEdit.blocked).toBe(true);
        expect(codexEdit.output.decision).toBe("block");
        expect(String(codexEdit.output.reason)).toContain("Moved.tsx");
      }
      const codexCliCommandRes = runCliProc(DIST_CLI, ["hook", "codex", "post-edit"], {
        cwd: dir,
        input: JSON.stringify({ tool_name: "apply_patch", tool_input: { command: patch } }),
      });
      expect(codexCliCommandRes.status).toBe(0);
      expect(codexCliCommandRes.stderr).toBe("");
      expect(JSON.parse(codexCliCommandRes.stdout.trim()).decision).toBe("block");

      // Contract stdout logs/writes (including console.count/group/dirxml & delayed timers) must be isolated to stderr across Node and Bun (TS & dist).
      const originalContract = readFileSync(join(dir, "kiku.contract.ts"), "utf8");
      writeFileSync(
        join(dir, "kiku.contract.ts"),
        [
          'console.log("contract loaded");',
          'console.count("build");',
          'console.group("grp");',
          'console.dirxml({ k: 1 });',
          'console.groupEnd();',
          'process.stdout.write("stdout noise\\n");',
          'setTimeout(() => { console.log("late"); console.count("late-count"); }, 10);',
          'setTimeout(() => process.stdout.write("late2\\n"), 20);',
          'export default { layers: ["base", "modal"] };',
          "",
        ].join("\n")
      );
      for (const targetFile of [appFile, okFile]) {
        const noisyRes = runCliProc(DIST_CLI, ["hook", "claude", "post-edit"], {
          cwd: dir,
          input: JSON.stringify({ tool_name: "Edit", tool_input: { file_path: targetFile } }),
        });
        expect(noisyRes.status).toBe(0);
        const stdoutLines = noisyRes.stdout.trimEnd().split("\n");
        expect(stdoutLines).toHaveLength(1);
        const parsed = JSON.parse(stdoutLines[0]!);
        expect(parsed).toEqual(targetFile === appFile ? expect.objectContaining({ decision: "block" }) : {});
        expect(noisyRes.stderr).toContain("contract loaded");
        expect(noisyRes.stderr).toContain("build: 1");
        expect(noisyRes.stderr).toContain("stdout noise");
        expect(noisyRes.stderr).toContain("late");
        expect(noisyRes.stderr).toContain("late-count: 1");
        expect(noisyRes.stderr).toContain("late2");
      }
      for (const [exec, entry] of [
        [process.execPath, DIST_CLI],
        [process.execPath, CLI_TS],
      ] as const) {
        const bunRes = spawnSync(exec, [entry, "hook", "claude", "stop"], {
          cwd: dir,
          input: JSON.stringify({ stop_hook_active: false }),
          encoding: "utf8",
        });
        expect(bunRes.status).toBe(0);
        const bunLines = bunRes.stdout.trimEnd().split("\n");
        expect(bunLines).toHaveLength(1);
        expect(JSON.parse(bunLines[0]!)).toEqual(expect.objectContaining({ decision: "block" }));
        expect(bunRes.stderr).toContain("build: 1");
        expect(bunRes.stderr).toContain("late-count: 1");
      }

      // Codex v8 & v9 regressions: dynamic import(id), node_modules ESM node:console, variadic console.write, Symbol.asyncIterator/_stdout/_stderr, and console.Console constructor.
      mkdirSync(join(dir, "node_modules", "logging"), { recursive: true });
      writeFileSync(
        join(dir, "node_modules", "logging", "package.json"),
        JSON.stringify({ name: "logging", type: "module", main: "index.js" })
      );
      writeFileSync(
        join(dir, "node_modules", "logging", "index.js"),
        [
          'import { count } from "node:console";',
          'export const logSync = () => count("pkg-sync");',
          'export const logLate = () => setTimeout(() => count("pkg-late"), 15);',
          "",
        ].join("\n")
      );
      writeFileSync(
        join(dir, "kiku.contract.ts"),
        [
          'import * as nc from "node:console";',
          'import { count as namedCount, Console as EsmConsole } from "node:console";',
          'import defConsole from "node:console";',
          'import * as bareConsole from "console";',
          'import { logSync, logLate } from "logging";',
          'nc.count("ns");',
          'namedCount("named");',
          'defConsole.count("def");',
          'bareConsole.count("bare");',
          "logSync();",
          "logLate();",
          'const dynSpec = "node:console";',
          "const dynMod = await import(dynSpec);",
          'dynMod.count("dyn");',
          'new console.Console(process.stderr, process.stderr).log("ctor-stderr");',
          'new console.Console(process.stdout, process.stderr).log("ctor-stdout");',
          'new EsmConsole(process.stderr, process.stderr).log("esm-ctor");',
          'if (typeof console.write === "function") {',
          '  const len1 = await console.write("a", "b", "\\n");',
          '  const len2 = await console.write("あ", "い");',
          '  const len3 = await console.write(new Uint8Array([65, 66]));',
          '  console.error("write-len=" + len1 + " utf8-len=" + len2 + " u8-len=" + len3);',
          "}",
          "if (process.versions.bun) {",
          '  const hasStreams = "_stdout" in defConsole && "_stderr" in defConsole;',
          "  const it = defConsole[Symbol.asyncIterator]();",
          "  await it.return?.();",
          '  console.error("async-iter-ok=" + hasStreams);',
          "}",
          'setTimeout(() => { nc.count("late-ns"); defConsole.count("late-def"); dynMod.count("late-dyn"); }, 15);',
          'export default { layers: ["base", "modal"] };',
          "",
        ].join("\n")
      );
      for (const [exec, entry, expectBunFeatures] of [
        ["node", DIST_CLI, false],
        [process.execPath, DIST_CLI, true],
        [process.execPath, CLI_TS, true],
      ] as const) {
        const esmRes = spawnSync(exec, [entry, "hook", "claude", "post-edit"], {
          cwd: dir,
          input: JSON.stringify({ tool_name: "Edit", tool_input: { file_path: okFile } }),
          encoding: "utf8",
          timeout: 25000,
        });
        expect(esmRes.status).toBe(0);
        const esmLines = esmRes.stdout.trimEnd().split("\n");
        expect(esmLines).toHaveLength(1);
        expect(JSON.parse(esmLines[0]!)).toEqual({});
        for (const marker of [
          "ns: 1",
          "named: 1",
          "def: 1",
          "bare: 1",
          "pkg-sync: 1",
          "pkg-late: 1",
          "dyn: 1",
          "ctor-stderr",
          "ctor-stdout",
          "esm-ctor",
          "late-ns: 1",
          "late-def: 1",
          "late-dyn: 1",
        ]) {
          expect(esmRes.stderr).toContain(marker);
        }
        if (expectBunFeatures) {
          expect(esmRes.stderr).toContain("ab\n");
          expect(esmRes.stderr).toContain("write-len=3 utf8-len=6 u8-len=2");
          expect(esmRes.stderr).toContain("async-iter-ok=true");
        }
      }

      // Codex v9 & v10 regression: unified Node/Bun IPC worker security checks (forged IPC message, manual --internal-hook-worker, KIKU_HOOK_WORKER=1 env, process.exit(0) fail-closed).
      writeFileSync(
        join(dir, "kiku.contract.ts"),
        [
          'process.send?.({ token: "wrong", ok: true, output: { decision: "block", reason: "forged" } });',
          'console.count("forged-env-ok");',
          'export default { layers: ["base", "modal"] };',
          "",
        ].join("\n")
      );
      for (const [exec, entry] of [
        ["node", DIST_CLI],
        [process.execPath, DIST_CLI],
        [process.execPath, CLI_TS],
      ] as const) {
        const forgedRes = spawnSync(exec, [entry, "hook", "claude", "post-edit"], {
          cwd: dir,
          env: { ...process.env, KIKU_HOOK_WORKER: "1" },
          input: JSON.stringify({ tool_name: "Edit", tool_input: { file_path: okFile } }),
          encoding: "utf8",
          timeout: 25000,
        });
        expect(forgedRes.status).toBe(0);
        const forgedLines = forgedRes.stdout.trimEnd().split("\n");
        expect(forgedLines).toHaveLength(1);
        expect(JSON.parse(forgedLines[0]!)).toEqual({});
        expect(forgedRes.stderr).toContain("forged-env-ok: 1");

        const manualWorkerRes = spawnSync(exec, [entry, "--internal-hook-worker"], {
          cwd: dir,
          env: { ...process.env, KIKU_HOOK_WORKER: "1" },
          encoding: "utf8",
          timeout: 25000,
        });
        expect(manualWorkerRes.status).toBe(2);
        expect(manualWorkerRes.stdout).toBe("");
        expect(manualWorkerRes.stderr).toContain("Unknown command");
      }

      writeFileSync(
        join(dir, "kiku.contract.ts"),
        ['process.exit(0);', 'export default { layers: ["base", "modal"] };', ""].join("\n")
      );
      for (const [exec, entry] of [
        ["node", DIST_CLI],
        [process.execPath, DIST_CLI],
        [process.execPath, CLI_TS],
      ] as const) {
        const earlyExitRes = spawnSync(exec, [entry, "hook", "claude", "post-edit"], {
          cwd: dir,
          input: JSON.stringify({ tool_name: "Edit", tool_input: { file_path: okFile } }),
          encoding: "utf8",
          timeout: 25000,
        });
        expect(earlyExitRes.status).toBe(2);
        expect(earlyExitRes.stdout).toBe("");
        expect(earlyExitRes.stderr).toContain("exited unexpectedly");
      }

      // Codex v10 P2 #1 regression: Bun worker preserves parent --no-env-file (and Node never loads .env).
      writeFileSync(join(dir, ".env"), "KIKU_V10_SYNTHETIC_MARKER=fixture-only\n");
      writeFileSync(
        join(dir, "kiku.contract.ts"),
        [
          'console.error("env-marker=" + String(process.env.KIKU_V10_SYNTHETIC_MARKER));',
          'export default { layers: ["base", "modal"] };',
          "",
        ].join("\n")
      );
      const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
      delete cleanEnv.KIKU_V10_SYNTHETIC_MARKER;
      for (const [exec, args] of [
        ["node", [DIST_CLI, "hook", "claude", "stop"]],
        [process.execPath, ["--no-env-file", DIST_CLI, "hook", "claude", "stop"]],
        [process.execPath, ["--no-env-file", CLI_TS, "hook", "claude", "stop"]],
      ] as const) {
        const envRes = spawnSync(exec, args, {
          cwd: dir,
          env: cleanEnv,
          input: "{}",
          encoding: "utf8",
          timeout: 25000,
        });
        expect(envRes.status).toBe(0);
        const envLines = envRes.stdout.trimEnd().split("\n");
        expect(envLines).toHaveLength(1);
        expect(JSON.parse(envLines[0]!)).toEqual(expect.objectContaining({ decision: "block" }));
        expect(envRes.stderr).toContain("env-marker=undefined");
        expect(envRes.stderr).not.toContain("fixture-only");
      }
      rmSync(join(dir, ".env"), { force: true });

      // Codex v10 P2 #3 regression: process.stdout.end(), fs.writeSync(1, ...), and stdio: "inherit" subprocess stay isolated on stderr across Node & Bun.
      writeFileSync(
        join(dir, "kiku.contract.ts"),
        [
          'import { spawnSync } from "node:child_process";',
          'import { writeSync } from "node:fs";',
          'writeSync(1, "fd1-sync-marker\\n");',
          'spawnSync(process.execPath, ["-e", "process.stdout.write(\\"inherit-subproc-marker\\\\n\\")"], { stdio: "inherit" });',
          'process.stdout.end("stdout-end-marker\\n");',
          'export default { layers: ["base", "modal"] };',
          "",
        ].join("\n")
      );
      for (const [exec, entry] of [
        ["node", DIST_CLI],
        [process.execPath, DIST_CLI],
        [process.execPath, CLI_TS],
      ] as const) {
        for (const [eventName, payload] of [
          ["post-edit", { tool_name: "Edit", tool_input: { file_path: okFile } }],
          ["stop", {}],
        ] as const) {
          const fd1Res = spawnSync(exec, [entry, "hook", "claude", eventName], {
            cwd: dir,
            input: JSON.stringify(payload),
            encoding: "utf8",
            timeout: 25000,
          });
          expect(fd1Res.status).toBe(0);
          const fd1Lines = fd1Res.stdout.trimEnd().split("\n");
          expect(fd1Lines).toHaveLength(1);
          expect(JSON.parse(fd1Lines[0]!)).toEqual(
            eventName === "stop" ? expect.objectContaining({ decision: "block" }) : {}
          );
          expect(fd1Res.stderr).not.toContain("ERR_STREAM_WRITE_AFTER_END");
          expect(fd1Res.stderr).toContain("fd1-sync-marker");
          expect(fd1Res.stderr).toContain("inherit-subproc-marker");
          expect(fd1Res.stderr).toContain("stdout-end-marker");
        }
      }

      // Codex v10 P2 #2 regression: killing only parent CLI terminates the hook worker promptly (SIGTERM & SIGKILL; no PPID=1 orphans).
      writeFileSync(
        join(dir, "kiku.contract.ts"),
        [
          'console.error("WORKER_READY_PID=" + process.pid);',
          "setInterval(() => {}, 200);",
          "setTimeout(() => process.exit(0), 10000);",
          'export default { layers: ["base", "modal"] };',
          "",
        ].join("\n")
      );
      const signalMatrix: readonly (readonly [string, string, NodeJS.Signals])[] = [
        ["node", DIST_CLI, "SIGTERM"],
        [process.execPath, DIST_CLI, "SIGTERM"],
        [process.execPath, CLI_TS, "SIGTERM"],
        ["node", DIST_CLI, "SIGKILL"],
        [process.execPath, DIST_CLI, "SIGKILL"],
      ];
      for (const [exec, entry, sig] of signalMatrix) {
        const parent = spawn(exec, [entry, "hook", "claude", "stop"], {
          cwd: dir,
          stdio: ["pipe", "pipe", "pipe"],
        });
        parent.stdin.end("{}");
        let stderrBuf = "";
        let workerPid: number | undefined;
        try {
          workerPid = await new Promise<number>((resolvePid, rejectPid) => {
            const timer = setTimeout(() => {
              rejectPid(new Error(`Timed out waiting for WORKER_READY_PID (${exec} ${entry} ${sig}); stderr=${stderrBuf}`));
            }, 10000);
            parent.stderr.on("data", (chunk: Buffer) => {
              stderrBuf += chunk.toString("utf8");
              const m = stderrBuf.match(/WORKER_READY_PID=(\d+)/);
              if (m) {
                clearTimeout(timer);
                resolvePid(Number(m[1]));
              }
            });
            parent.once("error", (err) => {
              clearTimeout(timer);
              rejectPid(err);
            });
            parent.once("close", (code, closeSig) => {
              clearTimeout(timer);
              rejectPid(new Error(`Parent exited early (${code ?? closeSig}) before WORKER_READY_PID; stderr=${stderrBuf}`));
            });
          });
          parent.kill(sig);
          await new Promise<void>((resolveClose) => parent.once("close", () => resolveClose()));
          const deadline = Date.now() + 800;
          let exited = false;
          while (Date.now() < deadline) {
            try {
              process.kill(workerPid, 0);
            } catch (err) {
              if ((err as NodeJS.ErrnoException).code === "ESRCH") {
                exited = true;
                break;
              }
            }
            await new Promise((r) => setTimeout(r, 25));
          }
          expect(exited).toBe(true);
        } finally {
          if (parent.exitCode === null && parent.signalCode === null) {
            try {
              parent.kill("SIGKILL");
            } catch {
              // Already exited.
            }
          }
          if (workerPid !== undefined) {
            try {
              process.kill(workerPid, "SIGKILL");
            } catch {
              // Already exited.
            }
          }
        }
      }

      // Codex v11 P2 regression: post-ACK parent SIGKILL/SIGTERM still terminates the worker via parent watchdog (no PPID=1 orphans, KIKU_HOOK_PPID hidden).
      writeFileSync(
        join(dir, "kiku.contract.ts"),
        [
          'process.on("disconnect", () => console.error("WORKER_DISCONNECTED_PID=" + process.pid + " PPID_ENV=" + String(process.env.KIKU_HOOK_PPID)));',
          "setInterval(() => {}, 200);",
          "setTimeout(() => process.exit(0), 10000);",
          'export default { layers: ["base", "modal"] };',
          "",
        ].join("\n")
      );
      const postAckSignalMatrix: readonly (readonly [string, string, NodeJS.Signals])[] = [
        ["node", DIST_CLI, "SIGKILL"],
        [process.execPath, DIST_CLI, "SIGKILL"],
        [process.execPath, CLI_TS, "SIGKILL"],
        ["node", DIST_CLI, "SIGTERM"],
        [process.execPath, DIST_CLI, "SIGTERM"],
      ];
      for (const [exec, entry, sig] of postAckSignalMatrix) {
        const parent = spawn(exec, [entry, "hook", "claude", "stop"], {
          cwd: dir,
          stdio: ["pipe", "pipe", "pipe"],
        });
        parent.stdin.end("{}");
        let stderrBuf = "";
        let workerPid: number | undefined;
        try {
          const info = await new Promise<{ pid: number; ppidEnv: string }>((resolveInfo, rejectInfo) => {
            const timer = setTimeout(() => {
              rejectInfo(new Error(`Timed out waiting for WORKER_DISCONNECTED_PID (${exec} ${entry} ${sig}); stderr=${stderrBuf}`));
            }, 10000);
            parent.stderr.on("data", (chunk: Buffer) => {
              stderrBuf += chunk.toString("utf8");
              const m = stderrBuf.match(/WORKER_DISCONNECTED_PID=(\d+) PPID_ENV=(\S+)/);
              if (m) {
                clearTimeout(timer);
                resolveInfo({ pid: Number(m[1]), ppidEnv: m[2]! });
              }
            });
            parent.once("error", (err) => {
              clearTimeout(timer);
              rejectInfo(err);
            });
            parent.once("close", (code, closeSig) => {
              clearTimeout(timer);
              rejectInfo(new Error(`Parent exited early (${code ?? closeSig}) before WORKER_DISCONNECTED_PID; stderr=${stderrBuf}`));
            });
          });
          workerPid = info.pid;
          expect(info.ppidEnv).toBe("undefined");
          parent.kill(sig);
          await new Promise<void>((resolveClose) => parent.once("close", () => resolveClose()));
          const deadline = Date.now() + 800;
          let exited = false;
          while (Date.now() < deadline) {
            try {
              process.kill(workerPid, 0);
            } catch (err) {
              if ((err as NodeJS.ErrnoException).code === "ESRCH") {
                exited = true;
                break;
              }
            }
            await new Promise((r) => setTimeout(r, 25));
          }
          expect(exited).toBe(true);
        } finally {
          if (parent.exitCode === null && parent.signalCode === null) {
            try {
              parent.kill("SIGKILL");
            } catch {
              // Already exited.
            }
          }
          if (workerPid !== undefined) {
            try {
              process.kill(workerPid, "SIGKILL");
            } catch {
              // Already exited.
            }
          }
        }
      }

      // Codex v11 P3 #1, v12 P3 #1 & v13 P3 regression: late-registered on(), prependOnceListener(), and same-turn sync process.emit("SIGINT") fire once without killing caller or leaking listeners/emit wrapper.
      const lateSigScript = (
        cliUrl: string,
        mode: "on" | "prependOnceListener" | "prependOnceSyncEmit"
      ): string => [
        `import { runCli } from ${JSON.stringify(cliUrl)};`,
        "let hits = 0;",
        "const lateHandler = () => { hits++; };",
        "const newListenersBefore = process.listenerCount('newListener');",
        "const errBefore = [process.stderr.listenerCount('error'), process.stderr.listenerCount('drain'), process.stderr.listenerCount('close')];",
        "const origEmitOwn = Object.hasOwn(process, 'emit');",
        "const origEmitRef = process.emit;",
        "const origWrite = process.stderr.write.bind(process.stderr);",
        "let signaled = false;",
        "process.stderr.write = ((chunk, encoding, cb) => {",
        "  if (!signaled && String(chunk).includes('LATE_SIG_READY')) {",
        "    signaled = true;",
        mode === "prependOnceSyncEmit"
          ? "    process.prependOnceListener('SIGINT', lateHandler); process.emit('SIGINT', 'SIGINT');"
          : `    process.${mode}('SIGINT', lateHandler); setTimeout(() => process.kill(process.pid, 'SIGINT'), 20);`,
        "  }",
        "  return origWrite(chunk, encoding, cb);",
        "});",
        "const code = await runCli(['hook', 'claude', 'stop']);",
        "process.off('SIGINT', lateHandler);",
        "process.stderr.write = origWrite;",
        "const errAfter = [process.stderr.listenerCount('error'), process.stderr.listenerCount('drain'), process.stderr.listenerCount('close')];",
        "const report = {",
        "  code,",
        "  hits,",
        "  remaining: process.listenerCount('SIGINT'),",
        "  newListenersMatch: process.listenerCount('newListener') === newListenersBefore,",
        "  stderrListenersMatch: JSON.stringify(errBefore) === JSON.stringify(errAfter),",
        "  emitRestored: Object.hasOwn(process, 'emit') === origEmitOwn && process.emit === origEmitRef,",
        "};",
        "process.stderr.write('LATE_SIG_REPORT=' + JSON.stringify(report) + '\\n');",
      ].join("\n");
      for (const mode of ["on", "prependOnceListener", "prependOnceSyncEmit"] as const) {
        writeFileSync(
          join(dir, "kiku.contract.ts"),
          [
            mode === "on"
              ? 'console.error("LATE_SIG_READY");'
              : 'process.on("disconnect", () => console.error("LATE_SIG_READY"));',
            "setInterval(() => {}, 200);",
            "setTimeout(() => process.exit(0), 10000);",
            'export default { layers: ["base", "modal"] };',
            "",
          ].join("\n")
        );
        for (const [exec, entry] of [
          ["node", DIST_CLI],
          [process.execPath, DIST_CLI],
          [process.execPath, CLI_TS],
        ] as const) {
          const cliUrl = pathToFileURL(entry).href;
          const sigArgs =
            exec === "node"
              ? ["--input-type=module", "-e", lateSigScript(cliUrl, mode)]
              : ["-e", lateSigScript(cliUrl, mode)];
          const sigRes = spawnSync(exec, sigArgs, {
            cwd: dir,
            input: "{}",
            encoding: "utf8",
            timeout: 25000,
          });
          expect(sigRes.status).toBe(0);
          const match = sigRes.stderr.match(/LATE_SIG_REPORT=(\{.*\})/);
          expect(match).not.toBeNull();
          expect(JSON.parse(match![1]!)).toEqual({
            code: 2,
            hits: 1,
            remaining: 0,
            newListenersMatch: true,
            stderrListenersMatch: true,
            emitRestored: true,
          });
        }
      }

      // Codex v13 P2 #2 regression: concurrent Promise.all([runCli, runCli]) must share one coordinator without infinite newListener microtask loops.
      const concurrentScript = (cliUrl: string): string => [
        `import { runCli } from ${JSON.stringify(cliUrl)};`,
        "const sigBefore = [process.listenerCount('SIGTERM'), process.listenerCount('SIGINT'), process.listenerCount('SIGHUP'), process.listenerCount('newListener')];",
        "const errBefore = [process.stderr.listenerCount('error'), process.stderr.listenerCount('drain'), process.stderr.listenerCount('close')];",
        "const origEmitOwn = Object.hasOwn(process, 'emit');",
        "const origEmitRef = process.emit;",
        "let newListenerEvents = 0;",
        "const counter = (ev) => { if (ev === 'SIGINT') newListenerEvents++; };",
        "process.on('newListener', counter);",
        "let timerFired = false;",
        "const t = setTimeout(() => { timerFired = true; }, 50);",
        "const args = ['hook', 'cursor', 'post-edit'];",
        "const [c1, c2] = await Promise.all([runCli(args), runCli(args)]);",
        "if (!timerFired) await new Promise((r) => setTimeout(r, 70));",
        "clearTimeout(t);",
        "process.off('newListener', counter);",
        "const sigAfter = [process.listenerCount('SIGTERM'), process.listenerCount('SIGINT'), process.listenerCount('SIGHUP'), process.listenerCount('newListener')];",
        "const errAfter = [process.stderr.listenerCount('error'), process.stderr.listenerCount('drain'), process.stderr.listenerCount('close')];",
        "const report = {",
        "  c1, c2, timerFired, newListenerEvents,",
        "  sigMatch: JSON.stringify(sigBefore) === JSON.stringify(sigAfter),",
        "  errMatch: JSON.stringify(errBefore) === JSON.stringify(errAfter),",
        "  emitRestored: Object.hasOwn(process, 'emit') === origEmitOwn && process.emit === origEmitRef,",
        "};",
        "process.stderr.write('CONC_REPORT=' + JSON.stringify(report) + '\\n');",
      ].join("\n");
      for (const [exec, entry] of [
        ["node", DIST_CLI],
        [process.execPath, DIST_CLI],
        [process.execPath, CLI_TS],
      ] as const) {
        const cliUrl = pathToFileURL(entry).href;
        const concArgs =
          exec === "node"
            ? ["--input-type=module", "-e", concurrentScript(cliUrl)]
            : ["-e", concurrentScript(cliUrl)];
        const concRes = spawnSync(exec, concArgs, {
          cwd: dir,
          input: "{",
          encoding: "utf8",
          timeout: 15000,
        });
        expect(concRes.status).toBe(0);
        const match = concRes.stderr.match(/CONC_REPORT=(\{.*\})/);
        expect(match).not.toBeNull();
        const report = JSON.parse(match![1]!) as {
          c1: number;
          c2: number;
          timerFired: boolean;
          newListenerEvents: number;
          sigMatch: boolean;
          errMatch: boolean;
          emitRestored: boolean;
        };
        expect(report.c1).toBe(0);
        expect(report.c2).toBe(0);
        expect(report.timerFired).toBe(true);
        expect(report.newListenerEvents).toBeLessThan(20);
        expect(report.sigMatch).toBe(true);
        expect(report.errMatch).toBe(true);
        expect(report.emitRestored).toBe(true);
        const outLines = concRes.stdout.trimEnd().split("\n");
        expect(outLines).toHaveLength(2);
        expect(JSON.parse(outLines[0]!)).toEqual({});
        expect(JSON.parse(outLines[1]!)).toEqual({});
      }

      // Codex v11 P3 #2 & v12 P2/P3 #2 regressions: stderr forwarding handles backpressure and closed stderr pipe (EPIPE) without hanging, crashing, losing data, or leaking listeners.
      writeFileSync(
        join(dir, "kiku.contract.ts"),
        [
          "const buf = Buffer.alloc(16384, 65);",
          "let i = 0;",
          "await new Promise<void>((resolveWrite, rejectWrite) => {",
          "  function writeMore() {",
          "    while (i < 256) {",
          "      i++;",
          "      if (!process.stdout.write(buf)) {",
          '        process.stdout.once("drain", writeMore);',
          "        return;",
          "      }",
          "    }",
          "    resolveWrite();",
          "  }",
          "  process.stdout.once(\"error\", rejectWrite);",
          "  writeMore();",
          "});",
          'export default { layers: ["base", "modal"] };',
          "",
        ].join("\n")
      );
      const backpressureScript = (cliUrl: string): string => [
        'import { PassThrough } from "node:stream";',
        `import { runCli } from ${JSON.stringify(cliUrl)};`,
        "const sink = new PassThrough({ highWaterMark: 16384 });",
        "const origWrite = process.stderr.write.bind(process.stderr);",
        "const errBefore = [process.stderr.listenerCount('error'), process.stderr.listenerCount('drain'), process.stderr.listenerCount('close')];",
        "let maxBufferedBytes = 0;",
        "let totalBytes = 0;",
        "let backpressureCount = 0;",
        "let drainScheduled = false;",
        "let drainStarted = false;",
        "const startDrain = () => {",
        "  if (drainStarted) return;",
        "  drainStarted = true;",
        "  sink.on('data', (chunk) => { totalBytes += chunk.length; });",
        "};",
        "sink.on('drain', () => process.stderr.emit('drain'));",
        "process.stderr.write = ((chunk, encoding, cb) => {",
        "  const ok = sink.write(chunk, encoding, cb);",
        "  if (sink.writableLength > maxBufferedBytes) maxBufferedBytes = sink.writableLength;",
        "  if (!ok) {",
        "    backpressureCount++;",
        "    if (!drainScheduled) {",
        "      drainScheduled = true;",
        "      setTimeout(startDrain, 80);",
        "    }",
        "  }",
        "  return ok;",
        "});",
        "const code = await runCli(['hook', 'claude', 'post-edit']);",
        "startDrain();",
        "const deadline = Date.now() + 2000;",
        "while (totalBytes < 256 * 16384 && Date.now() < deadline) {",
        "  await new Promise((r) => setTimeout(r, 15));",
        "}",
        "const errAfter = [process.stderr.listenerCount('error'), process.stderr.listenerCount('drain'), process.stderr.listenerCount('close')];",
        "process.stderr.write = origWrite;",
        "origWrite('BP_REPORT=' + JSON.stringify({ code, backpressureCount, maxBufferedBytes, totalBytes, stderrListenersMatch: JSON.stringify(errBefore) === JSON.stringify(errAfter) }) + '\\n');",
      ].join("\n");
      for (const [exec, entry] of [
        ["node", DIST_CLI],
        [process.execPath, DIST_CLI],
        [process.execPath, CLI_TS],
      ] as const) {
        const cliUrl = pathToFileURL(entry).href;
        const bpArgs = exec === "node" ? ["--input-type=module", "-e", backpressureScript(cliUrl)] : ["-e", backpressureScript(cliUrl)];
        const bpRes = spawnSync(exec, bpArgs, {
          cwd: dir,
          input: JSON.stringify({ tool_name: "Edit", tool_input: { file_path: okFile } }),
          encoding: "utf8",
          timeout: 25000,
        });
        expect(bpRes.status).toBe(0);
        const outLines = bpRes.stdout.trimEnd().split("\n");
        expect(outLines).toHaveLength(1);
        expect(JSON.parse(outLines[0]!)).toEqual({});
        const match = bpRes.stderr.match(/BP_REPORT=(\{.*\})/);
        expect(match).not.toBeNull();
        const report = JSON.parse(match![1]!) as {
          code: number;
          backpressureCount: number;
          maxBufferedBytes: number;
          totalBytes: number;
          stderrListenersMatch: boolean;
        };
        expect(report.code).toBe(0);
        expect(report.backpressureCount).toBeGreaterThanOrEqual(1);
        expect(report.maxBufferedBytes).toBeGreaterThan(0);
        expect(report.maxBufferedBytes).toBeLessThanOrEqual(1024 * 1024);
        expect(report.totalBytes).toBe(256 * 16384);
        expect(report.stderrListenersMatch).toBe(true);
      }

      // Codex v12 P2 regression: closing the parent stderr reader after 8 bytes (EPIPE) must never hang Bun or crash Node.
      const closedStderrCases: readonly (readonly [string, string, string, string, Record<string, unknown>, boolean])[] = [
        ["node", DIST_CLI, "claude", "stop", {}, true],
        [process.execPath, DIST_CLI, "claude", "stop", {}, true],
        [process.execPath, CLI_TS, "claude", "stop", {}, true],
        ["node", DIST_CLI, "claude", "post-edit", { tool_name: "Edit", tool_input: { file_path: okFile } }, false],
        [process.execPath, DIST_CLI, "cursor", "post-edit", { tool_name: "Edit", tool_input: { file_path: appFile } }, false],
      ];
      for (const [exec, entry, clientName, eventName, payload, expectBlock] of closedStderrCases) {
        const proc = spawn(exec, [entry, "hook", clientName, eventName], {
          cwd: dir,
          stdio: ["pipe", "pipe", "pipe"],
        });
        proc.stdin.end(JSON.stringify(payload));
        let stdoutBuf = "";
        let readBytes = 0;
        let destroyed = false;
        proc.stdout.on("data", (chunk: Buffer) => {
          stdoutBuf += chunk.toString("utf8");
        });
        proc.stderr.on("data", (chunk: Buffer) => {
          readBytes += chunk.length;
          if (!destroyed && readBytes >= 8) {
            destroyed = true;
            proc.stderr.destroy();
          }
        });
        let timeoutId: ReturnType<typeof setTimeout> | undefined;
        let exitCode: number | null = null;
        try {
          exitCode = await new Promise<number | null>((resolveClose, rejectClose) => {
            timeoutId = setTimeout(() => {
              rejectClose(new Error(`Timed out after closing stderr (${exec} ${entry} ${clientName} ${eventName})`));
            }, 5000);
            proc.once("error", rejectClose);
            proc.once("close", (code) => resolveClose(code));
          });
        } finally {
          if (timeoutId) clearTimeout(timeoutId);
          if (proc.exitCode === null && proc.signalCode === null) {
            try {
              proc.kill("SIGKILL");
            } catch {
              // Already exited.
            }
          }
        }
        expect(destroyed).toBe(true);
        expect(exitCode).toBe(0);
        const outLines = stdoutBuf.trimEnd().split("\n");
        expect(outLines).toHaveLength(1);
        expect(JSON.parse(outLines[0]!)).toEqual(
          expectBlock ? expect.objectContaining({ decision: "block" }) : {}
        );
      }

      // Codex v13 P2 #1 regression: delayed stderr close (250ms after reading 8 bytes) on 64 KiB / 128 KiB + Cursor stderrNote must exit 0 with valid JSON.
      for (const burstBytes of [65536, 131072] as const) {
        writeFileSync(
          join(dir, "kiku.contract.ts"),
          [
            `process.stdout.write(Buffer.alloc(${burstBytes}, 65));`,
            'export default { layers: ["base", "modal"] };',
            "",
          ].join("\n")
        );
        for (const [exec, entry] of [
          ["node", DIST_CLI],
          [process.execPath, DIST_CLI],
          [process.execPath, CLI_TS],
        ] as const) {
          const proc = spawn(exec, [entry, "hook", "cursor", "post-edit"], {
            cwd: dir,
            stdio: ["pipe", "pipe", "pipe"],
          });
          proc.stdin.end(JSON.stringify({ tool_name: "Edit", tool_input: { file_path: appFile } }));
          let stdoutBuf = "";
          let readBytes = 0;
          let scheduledDestroy = false;
          let destroyed = false;
          let destroyTimer: ReturnType<typeof setTimeout> | undefined;
          proc.stdout.on("data", (chunk: Buffer) => {
            stdoutBuf += chunk.toString("utf8");
          });
          proc.stderr.on("data", (chunk: Buffer) => {
            readBytes += chunk.length;
            if (!scheduledDestroy && readBytes >= 8) {
              scheduledDestroy = true;
              proc.stderr.pause();
              destroyTimer = setTimeout(() => {
                destroyed = true;
                proc.stderr.destroy();
              }, 250);
            }
          });
          let timeoutId: ReturnType<typeof setTimeout> | undefined;
          let exitCode: number | null = null;
          try {
            exitCode = await new Promise<number | null>((resolveClose, rejectClose) => {
              timeoutId = setTimeout(() => {
                rejectClose(new Error(`Timed out on delayed stderr close (${exec} ${entry} ${burstBytes})`));
              }, 5000);
              proc.once("error", rejectClose);
              proc.once("close", (code) => resolveClose(code));
            });
          } finally {
            if (timeoutId) clearTimeout(timeoutId);
            if (destroyTimer) clearTimeout(destroyTimer);
            if (proc.exitCode === null && proc.signalCode === null) {
              try {
                proc.kill("SIGKILL");
              } catch {
                // Already exited.
              }
            }
          }
          expect(exitCode).toBe(0);
          expect(destroyed || scheduledDestroy).toBe(true);
          const outLines = stdoutBuf.trimEnd().split("\n");
          expect(outLines).toHaveLength(1);
          expect(JSON.parse(outLines[0]!)).toEqual({});
        }
      }

      // Codex v8, v9, v10, v11, v12 & v13 regression: non-direct runCli never mutates parent descriptors/process.emit or leaks signal/stderr/newListener listeners across Node & Bun.
      writeFileSync(
        join(dir, "kiku.contract.ts"),
        [
          'console.count("probe-count");',
          'console.table([{ a: 1 }]);',
          'new console.Console(process.stderr, process.stderr).log("probe-ctor");',
          'export default { layers: ["base", "modal"] };',
          "",
        ].join("\n")
      );
      const restoreProbeScript = (cliUrl: string, configurable: boolean): string => [
        `import { runCli } from ${JSON.stringify(cliUrl)};`,
        "const origTableDesc = Object.getOwnPropertyDescriptor(console, 'table');",
        "const origTable = console.table;",
        `Object.defineProperty(console, 'table', { value: origTable, writable: false, configurable: ${configurable ? "true" : "false"}, enumerable: origTableDesc?.enumerable ?? false });`,
        "const expectedTableDesc = Object.getOwnPropertyDescriptor(console, 'table');",
        "const origWriteOwn = Object.hasOwn(process.stdout, 'write');",
        "const origWriteDesc = Object.getOwnPropertyDescriptor(process.stdout, 'write');",
        "const origWriteRef = process.stdout.write;",
        "const origLogDesc = Object.getOwnPropertyDescriptor(console, 'log');",
        "const origCountDesc = Object.getOwnPropertyDescriptor(console, 'count');",
        "const origDirDesc = Object.getOwnPropertyDescriptor(console, 'dir');",
        "const sigBefore = [process.listenerCount('SIGTERM'), process.listenerCount('SIGINT'), process.listenerCount('SIGHUP'), process.listenerCount('newListener')];",
        "const stderrBefore = [process.stderr.listenerCount('error'), process.stderr.listenerCount('drain'), process.stderr.listenerCount('close')];",
        "const origEmitOwn = Object.hasOwn(process, 'emit');",
        "const origEmitRef = process.emit;",
        "const code = await runCli(['hook', 'claude', 'post-edit']);",
        "const sigAfter = [process.listenerCount('SIGTERM'), process.listenerCount('SIGINT'), process.listenerCount('SIGHUP'), process.listenerCount('newListener')];",
        "const stderrAfter = [process.stderr.listenerCount('error'), process.stderr.listenerCount('drain'), process.stderr.listenerCount('close')];",
        "const emitOwnMatch = Object.hasOwn(process, 'emit') === origEmitOwn;",
        "const emitRefMatch = process.emit === origEmitRef;",
        "const afterWriteOwn = Object.hasOwn(process.stdout, 'write');",
        "const afterWriteDesc = Object.getOwnPropertyDescriptor(process.stdout, 'write');",
        "const afterTableDesc = Object.getOwnPropertyDescriptor(console, 'table');",
        "const descSame = (a, b) => {",
        "  if (!a && !b) return true;",
        "  if (!a || !b) return false;",
        "  return a.value === b.value && a.writable === b.writable && a.enumerable === b.enumerable && a.configurable === b.configurable;",
        "};",
        "const report = {",
        "  code,",
        "  writeOwnMatch: afterWriteOwn === origWriteOwn,",
        "  writeDescMatch: descSame(origWriteDesc, afterWriteDesc),",
        "  writeRefMatch: process.stdout.write === origWriteRef,",
        "  tableDescMatch: descSame(expectedTableDesc, afterTableDesc),",
        "  logDescMatch: descSame(origLogDesc, Object.getOwnPropertyDescriptor(console, 'log')),",
        "  countDescMatch: descSame(origCountDesc, Object.getOwnPropertyDescriptor(console, 'count')),",
        "  dirDescMatch: descSame(origDirDesc, Object.getOwnPropertyDescriptor(console, 'dir')),",
        "  signalListenersMatch: JSON.stringify(sigBefore) === JSON.stringify(sigAfter),",
        "  stderrListenersMatch: JSON.stringify(stderrBefore) === JSON.stringify(stderrAfter),",
        "  emitOwnMatch,",
        "  emitRefMatch,",
        "};",
        "process.stderr.write('RESTORE_REPORT=' + JSON.stringify(report) + '\\n');",
      ].join("\n");

      for (const [exec, entry] of [
        ["node", DIST_CLI],
        [process.execPath, DIST_CLI],
        [process.execPath, CLI_TS],
      ] as const) {
        const cliUrl = pathToFileURL(entry).href;
        for (const configurable of [true, false] as const) {
          const probeArgs = exec === "node" ? ["--input-type=module", "-e", restoreProbeScript(cliUrl, configurable)] : ["-e", restoreProbeScript(cliUrl, configurable)];
          const probeRes = spawnSync(exec, probeArgs, {
            cwd: dir,
            input: JSON.stringify({ tool_name: "Edit", tool_input: { file_path: okFile } }),
            encoding: "utf8",
            timeout: 25000,
          });
          expect(probeRes.status).toBe(0);
          const match = probeRes.stderr.match(/RESTORE_REPORT=(\{.*\})/);
          expect(match).not.toBeNull();
          expect(JSON.parse(match![1]!)).toEqual({
            code: 0,
            writeOwnMatch: true,
            writeDescMatch: true,
            writeRefMatch: true,
            tableDescMatch: true,
            logDescMatch: true,
            countDescMatch: true,
            dirDescMatch: true,
            signalListenersMatch: true,
            stderrListenersMatch: true,
            emitOwnMatch: true,
            emitRefMatch: true,
          });
          const outLines = probeRes.stdout.trimEnd().split("\n");
          expect(outLines).toHaveLength(1);
          expect(JSON.parse(outLines[0]!)).toEqual({});
        }
      }
      rmSync(join(dir, "node_modules"), { recursive: true, force: true });
      writeFileSync(join(dir, "kiku.contract.ts"), originalContract);

      // Stop event across Claude / Cursor / Codex.
      const cursorStop = await evaluateAgentHook({ client: "cursor", event: "stop", cwd: dir, payload: { status: "completed", loop_count: 0 } });
      expect(cursorStop.blocked).toBe(true);
      expect(typeof cursorStop.output.followup_message).toBe("string");
      expect(String(cursorStop.output.followup_message)).toContain("CONFLICTING_UTILITY");

      const codexStop = await evaluateAgentHook({ client: "codex", event: "stop", cwd: dir, payload: {} });
      expect(codexStop.blocked).toBe(true);
      expect(codexStop.output.decision).toBe("block");

      // Repair broken files and verify all clients pass cleanly ({}).
      writeFileSync(appFile, cleanSource);
      writeFileSync(movedFile, cleanSource);
      expect((await evaluateAgentHook({ client: "claude", event: "post-edit", cwd: dir, payload: { tool_input: { file_path: appFile } } })).output).toEqual({});
      expect((await evaluateAgentHook({ client: "cursor", event: "stop", cwd: dir, payload: { status: "completed", loop_count: 0 } })).output).toEqual({});
      expect((await evaluateAgentHook({ client: "codex", event: "stop", cwd: dir, payload: {} })).output).toEqual({});
      expect(existsSync(join(dir, ".kiku", "manifest.json"))).toBe(false);

      // Static warnings ONLY (DEEP_CARD_NESTING) must NOT block (0% FP contrast against raw runStaticCheck).
      writeFileSync(
        join(dir, "kiku.contract.ts"),
        [
          "export default {",
          '  layers: ["base"],',
          '  surfaces: { canvas: "#ffffff", card: "#ffffff" },',
          '  inks: { primary: "#0f172a" },',
          "  aesthetics: { enabled: true, maxSurfaceNestingDepth: 1 },",
          "};",
        ].join("\n")
      );
      const warnFile = join(dir, "src", "WarnOnly.tsx");
      writeFileSync(
        warnFile,
        'export const WarnOnly = () => <div className="bg-surface-card"><div className="bg-surface-card"><p className="text-ink-primary">Safe</p></div></div>;\n'
      );
      const warnContract = await parseContractBoundary({ contractPath: join(dir, "kiku.contract.ts") });
      const rawWarnCheck = runStaticCheck({ contract: warnContract, files: [warnFile], cwd: dir, enforcePolicy: true });
      expect(rawWarnCheck.diagnostics.some((d) => d.severity === "warn" && d.code === "DEEP_CARD_NESTING")).toBe(true);
      expect(rawWarnCheck.diagnostics.some((d) => d.severity === "error")).toBe(false);

      const hookWarnRes = await evaluateAgentHook({
        client: "claude",
        event: "post-edit",
        cwd: dir,
        payload: { tool_input: { file_path: warnFile } },
      });
      expect(hookWarnRes.blocked).toBe(false);
      expect(hookWarnRes.output).toEqual({});
    });
  }, 90000);

  test("HARNESS-LOOP-GUARD: stop hooks honor stop_hook_active, Cursor status != completed, and loop_count limit even on broken workspaces", async () => {
    await withTempWorkspace(async (dir) => {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "Broken.tsx"), 'export const Broken = () => <div className="flex block">X</div>;\n');

      // Contrast: without loop guard it blocks.
      const unguarded = await evaluateAgentHook({ client: "claude", event: "stop", cwd: dir, payload: { stop_hook_active: false } });
      expect(unguarded.blocked).toBe(true);

      const claudeGuarded = await evaluateAgentHook({ client: "claude", event: "stop", cwd: dir, payload: { stop_hook_active: true } });
      expect(claudeGuarded).toMatchObject({ output: {}, blocked: false, skippedReason: "stop-hook-active" });

      const codexGuarded = await evaluateAgentHook({ client: "codex", event: "stop", cwd: dir, payload: { stop_hook_active: true } });
      expect(codexGuarded).toMatchObject({ output: {}, blocked: false, skippedReason: "stop-hook-active" });

      const cursorAborted = await evaluateAgentHook({ client: "cursor", event: "stop", cwd: dir, payload: { status: "aborted", loop_count: 0 } });
      expect(cursorAborted).toMatchObject({ output: {}, blocked: false, skippedReason: "cursor-status-aborted" });

      const cursorMissingStatus = await evaluateAgentHook({ client: "cursor", event: "stop", cwd: dir, payload: {} });
      expect(cursorMissingStatus).toMatchObject({ output: {}, blocked: false, skippedReason: "cursor-status-missing" });

      const cursorNullStatus = await evaluateAgentHook({ client: "cursor", event: "stop", cwd: dir, payload: { status: null } });
      expect(cursorNullStatus).toMatchObject({ output: {}, blocked: false, skippedReason: "cursor-status-missing" });

      const cursorMaxed = await evaluateAgentHook({ client: "cursor", event: "stop", cwd: dir, payload: { status: "completed", loop_count: 3 }, maxLoops: 3 });
      expect(cursorMaxed).toMatchObject({ output: {}, blocked: false, skippedReason: "cursor-loop-limit" });

      const cursorBelowMax = await evaluateAgentHook({ client: "cursor", event: "stop", cwd: dir, payload: { status: "completed", loop_count: 2 }, maxLoops: 3 });
      expect(cursorBelowMax.blocked).toBe(true);
      expect(typeof cursorBelowMax.output.followup_message).toBe("string");
    });
  });

  test("bounded stdin (>64KiB accepted, >limit skipped), malformed JSON handling, feedback cap, and strict exit-2 CLI validation", async () => {
    await withTempWorkspace(async (dir) => {
      mkdirSync(join(dir, "src"), { recursive: true });
      const cleanFile = join(dir, "src", "Big.tsx");
      writeFileSync(cleanFile, 'export const Big = () => <button type="button" className="p-4">OK</button>;\n');

      // Accept > 64 KiB Write payloads cleanly without truncation (regression check vs 64 KiB caps).
      const largeContent = "a".repeat(120 * 1024);
      const largePayload = JSON.stringify({
        tool_name: "Write",
        tool_input: { file_path: cleanFile, content: largeContent },
      });
      const streamOk = new PassThrough();
      streamOk.end(largePayload);
      const readOk = await readHookStdin(streamOk, 256 * 1024);
      expect(readOk.truncated).toBe(false);
      expect(readOk.raw.length).toBeGreaterThan(100 * 1024);

      const largeEval = await evaluateAgentHook({
        client: "claude",
        event: "post-edit",
        cwd: dir,
        rawStdin: readOk.raw,
        stdinTruncated: readOk.truncated,
      });
      expect(largeEval.output).toEqual({});

      // Truncate cleanly when exceeding limit without throwing.
      const streamTooBig = new PassThrough();
      streamTooBig.end("x".repeat(2048));
      const readTooBig = await readHookStdin(streamTooBig, 1024);
      expect(readTooBig.truncated).toBe(true);

      const truncRes = await evaluateAgentHook({
        client: "claude",
        event: "post-edit",
        cwd: dir,
        rawStdin: readTooBig.raw,
        stdinTruncated: readTooBig.truncated,
      });
      expect(truncRes).toMatchObject({ output: {}, blocked: false, skippedReason: "stdin-too-large" });

      // Malformed stdin JSON returns {} + exit 0 via real CLI.
      const badJsonProc = runCliProc(CLI_TS, ["hook", "claude", "post-edit"], { cwd: dir, input: "{bad-json" });
      expect(badJsonProc.status).toBe(0);
      expect(JSON.parse(badJsonProc.stdout.trim())).toEqual({});
      expect(badJsonProc.stderr).toContain("invalid JSON");

      // Feedback formatting caps strictly at MAX_HOOK_FEEDBACK_CHARS even with many errors.
      const manyStatic = Array.from({ length: 20 }, (_, i) => ({
        code: "CONFLICTING_UTILITY" as const,
        severity: "error" as const,
        file: join(dir, "src", `File${i}.tsx`),
        line: i + 1,
        col: 1,
        message: "Conflicting display classes flex and block in one element with extra description " + "z".repeat(80),
      }));
      const capped = formatHookFeedback(manyStatic, [], { cwd: dir, maxChars: MAX_HOOK_FEEDBACK_CHARS });
      expect(capped.length).toBeLessThanOrEqual(MAX_HOOK_FEEDBACK_CHARS);
      expect(capped).toContain("...and 14 more error(s).");

      // Exit-2 CLI validation checks.
      const invalidCases: readonly (readonly string[])[] = [
        ["hook", "badclient", "stop"],
        ["hook", "claude", "bad-event"],
        ["hook", "claude"],
        ["hook", "claude", "post-edit", "--url", "http://localhost:3000"],
        ["hook", "claude", "stop", "--url", "https://example.com"],
        ["hook", "claude", "stop", "--max-loops", "0"],
        ["hook", "claude", "stop", "--target", "does-not-exist"],
        ["init", "--url", "http://localhost:3000"],
        ["init", "--harness", "--url", "https://example.com"],
        ["init", "--harness=typo"],
      ];
      for (const badArgs of invalidCases) {
        const res = runCliProc(CLI_TS, badArgs, { cwd: dir });
        expect(res.status).toBe(2);
        expect(res.stdout).toBe("");
        expect(res.stderr.length).toBeGreaterThan(0);
      }
    });
  });

  test("zero-Playwright core boundary: built dist/harness.js has no static oracle/playwright import and works in Node without playwright-core", async () => {
    const builtHarness = readFileSync(DIST_HARNESS, "utf8");
    expect(builtHarness).not.toMatch(/from\s+["'](?:\.\/oracle\.js|playwright-core)["']/);
    expect(builtHarness).not.toMatch(/require\(["'](?:\.\/oracle\.js|playwright-core)["']\)/);

    const tmp = mkdtempSync(join(tmpdir(), "kiku-harness-no-pw-"));
    try {
      const nm = join(tmp, "node_modules");
      const pkgDir = join(nm, ...packageJson.name.split("/"));
      mkdirSync(pkgDir, { recursive: true });
      cpSync(join(ROOT, "dist"), join(pkgDir, "dist"), { recursive: true });
      copyFileSync(join(ROOT, "package.json"), join(pkgDir, "package.json"));
      symlinkSync(join(ROOT, "node_modules", "typescript"), join(nm, "typescript"), "junction");

      const projectDir = join(tmp, "consumer-app");
      mkdirSync(join(projectDir, "src"), { recursive: true });
      const broken = join(projectDir, "src", "Panel.tsx");
      writeFileSync(broken, 'export const Panel = () => <div className="flex block">X</div>;\n');

      const distPkgCli = join(pkgDir, "dist", "cli.js");
      const postEditRes = runCliProc(distPkgCli, ["hook", "claude", "post-edit"], {
        cwd: projectDir,
        input: JSON.stringify({ tool_input: { file_path: broken } }),
      });
      expect(postEditRes.status).toBe(0);
      expect(postEditRes.stderr).toBe("");
      const parsedOut = JSON.parse(postEditRes.stdout.trim());
      expect(parsedOut.decision).toBe("block");
      expect(parsedOut.reason).toContain("CONFLICTING_UTILITY");

      // Even with a live loopback HTTP server and NO playwright-core installed, stop --url stays 0% FP cleanly!
      writeFileSync(broken, 'export const Panel = () => <div className="flex">Fixed</div>;\n');
      const liveServer = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => new Response("<main><h1>Ready</h1></main>", { headers: { "content-type": "text/html" } }),
      });
      try {
        const args = ["hook", "claude", "stop", "--url", `http://127.0.0.1:${liveServer.port}`];
        const input = JSON.stringify({ stop_hook_active: false });
        const missingPeer = runCliProc(distPkgCli, args, { cwd: projectDir, input });
        const missingBrowser = spawnSync("node", [DIST_CLI, ...args], {
          cwd: projectDir,
          input,
          encoding: "utf8",
          env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: join(tmp, "empty-cache") },
        });
        for (const result of [missingPeer, missingBrowser]) {
          expect(result.status).toBe(0);
          expect(result.stdout).toBe("{}\n");
          expect(result.stderr.trim()).toBe(
            'kiku hook: live browser probe skipped (Chromium not installed; run "npx playwright-core install chromium").'
          );
        }
      } finally {
        await liveServer.stop(true);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 20000);

  const touchModal = `
    <button type="button" aria-haspopup="dialog" aria-controls="sheet" onclick="sheet.showModal()">Options</button>
    <dialog id="sheet" aria-label="Options" style="width:260px;height:350px">
      <button type="button" onclick="sheet.close()">Close</button>
      <div id="area" style="height:210px;overflow:auto"><div style="height:1100px">Content</div></div>
    </dialog>
    <script>
      area.addEventListener("touchmove", e => {
        if (e.isTrusted && navigator.platform === "iPhone") e.preventDefault();
      }, { passive: false });
    </script>`;
  const touchListbox = `
    <button type="button" id="pick" aria-haspopup="listbox" aria-expanded="false" aria-controls="choices">Pick</button>
    <div id="choices" role="listbox" tabindex="0" hidden><div role="option" aria-selected="true">A</div></div>
    <script>
      pick.addEventListener("touchstart", e => e.preventDefault(), { passive: false });
      pick.onclick = () => {
        pick.setAttribute("aria-expanded", "true");
        choices.hidden = false;
        choices.focus();
      };
      choices.onkeydown = e => {
        if (e.key !== "Escape") return;
        choices.hidden = true;
        pick.setAttribute("aria-expanded", "false");
        pick.focus();
      };
    </script>`;

  function serveTouchPage(body: string) {
    return Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(
      `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
       <style>button{min-width:90px;min-height:48px}</style>${body}`,
      { headers: { "Content-Type": "text/html" } }
    ) });
  }

  test("iPhone stop recommends check for static errors alone on a clean page or offline", async () => {
    await withTempWorkspace(async (cwd) => {
      mkdirSync(join(cwd, "src"));
      writeFileSync(join(cwd, "src", "a.tsx"), 'export const A = () => <div className="flex block">Hi</div>;\n');
      const server = serveTouchPage("<main>Hi</main>");
      const args = ["hook", "claude", "stop", "--url", server.url.origin, "--emulate-iphone"];
      const runHook = () => runCliProcAsync(CLI_TS, args, { cwd, input: "{}" });
      const online = await runHook().finally(() => server.stop(true));
      expect(online.stderr.trim()).toBe("");
      const offline = await runHook();
      expect(offline.stderr).toContain("is not reachable");
      for (const result of [online, offline]) {
        expect(result.status).toBe(0);
        const output = JSON.parse(result.stdout);
        expect(output.decision).toBe("block");
        expect(output.reason).toContain("1 static, 0 live");
        expect(output.reason).toContain("CONFLICTING_UTILITY");
        expect(output.reason).toContain("Recheck: npx @sakimyto/kiku check --format pretty");
        expect(output.reason).not.toContain("kiku verify");
      }
    });
  }, 20_000);

  for (const [html, code, repair] of [
    [touchModal, "MODAL_SCROLL_BLOCKED", "Allow native scrolling inside the dialog."],
    [touchListbox, "INVALID_ARIA_STATE", "Keep the listbox open after a tap."],
  ] as const) {
    test("iPhone stop detects " + code + " in Chromium", async () => {
      await withTempWorkspace(async (cwd) => {
        const server = serveTouchPage(html);
        try {
          const result = await evaluateAgentHook({
            client: "codex", event: "stop", cwd, url: server.url.origin, emulateIPhone: true,
          });
          expect(result.output.decision).toBe("block");
          expect(result.output.reason).toContain(code);
          expect(result.output.reason).toContain(repair);
          expect(result.output.reason).toMatch(/Recheck: kiku verify .* --emulate-iphone/);
        } finally {
          server.stop(true);
        }
      });
    }, 20_000);
  }

  for (const cli of [CLI_TS, DIST_CLI]) {
    test("iPhone stop writes only JSON to stdout in " + basename(cli), async () => {
      await withTempWorkspace(async (cwd) => {
        const server = serveTouchPage(touchModal + '<script>area.style.height = "140px"</script>');
        try {
          const result = await runCliProcAsync(cli, [
            "hook", "cursor", "stop", "--url", server.url.origin, "--emulate-iphone",
          ], { cwd, input: '{"status":"completed"}' });
          expect(result.status).toBe(0);
          expect(JSON.parse(result.stdout)).toEqual({});
          expect(result.stderr).toContain("touch scroll skipped (1)");
        } finally {
          server.stop(true);
        }
        const broken = serveTouchPage(touchModal + '<script>throw new Error("fixture error")</script>');
        try {
          const result = await runCliProcAsync(cli, [
            "hook", "claude", "stop", "--url", broken.url.origin, "--emulate-iphone",
          ], { cwd, input: "{}" });
          expect(result.status).toBe(0);
          const output = JSON.parse(result.stdout);
          expect(output.decision).toBe("block");
          expect(output.reason).toContain("MODAL_SCROLL_BLOCKED");
          expect(output.reason).toMatch(/Recheck: kiku verify .* --emulate-iphone/);
          expect(result.stdout).not.toContain("page-error");
          expect(result.stderr).toContain("page-error");
        } finally {
          broken.stop(true);
        }
      });
    }, 30_000);
  }

  test("live Chromium stop --url blocks FOCUS_TRAP_ESCAPE, clears after repair, and skips unreachable loopback with 0% FP", async () => {
    await withTempWorkspace(async (dir) => {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "App.tsx"), 'export const App = () => <main><button type="button">Open</button></main>;\n');

      const brokenHtml = `<!doctype html>
<html lang="en"><body>
  <main style="background:#ffffff;color:#111827;padding:24px;">
    <button id="open-btn" type="button" aria-haspopup="dialog" aria-controls="dlg">Open Dialog</button>
    <a id="behind-link" href="#other">Behind Link</a>
  </main>
  <div id="dlg" role="dialog" aria-modal="true" hidden style="position:fixed;inset:40px;background:#ffffff;color:#111827;border:1px solid #111827;padding:20px;">
    <button id="dlg-close" type="button">Close</button>
  </div>
  <script>
    const openBtn = document.getElementById("open-btn");
    const dlg = document.getElementById("dlg");
    const closeBtn = document.getElementById("dlg-close");
    openBtn.addEventListener("click", () => { dlg.hidden = false; closeBtn.focus(); });
    closeBtn.addEventListener("click", () => { dlg.hidden = true; openBtn.focus(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !dlg.hidden) { dlg.hidden = true; openBtn.focus(); } });
  </script>
</body></html>`;

      const fixedHtml = `<!doctype html>
<html lang="en"><body>
  <main style="background:#ffffff;color:#111827;padding:24px;">
    <button id="open-btn" type="button" aria-haspopup="dialog" aria-controls="dlg">Open Dialog</button>
    <a id="behind-link" href="#other">Behind Link</a>
  </main>
  <div id="dlg" role="dialog" aria-modal="true" hidden style="position:fixed;inset:40px;background:#ffffff;color:#111827;border:1px solid #111827;padding:20px;">
    <button id="dlg-close" type="button">Close</button>
  </div>
  <script>
    const openBtn = document.getElementById("open-btn");
    const dlg = document.getElementById("dlg");
    const closeBtn = document.getElementById("dlg-close");
    openBtn.addEventListener("click", () => { dlg.hidden = false; closeBtn.focus(); });
    closeBtn.addEventListener("click", () => { dlg.hidden = true; openBtn.focus(); });
    dlg.addEventListener("keydown", (e) => {
      if (e.key === "Tab") { e.preventDefault(); closeBtn.focus(); }
    });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !dlg.hidden) { dlg.hidden = true; openBtn.focus(); } });
  </script>
</body></html>`;

      let currentHtml = brokenHtml;
      let secretHits = 0;
      let popupHtmlHits = 0;
      let wrongRelUiHits = 0;
      const appUiJs = [
        'const openBtn = document.getElementById("open-btn");',
        'const dlg = document.getElementById("dlg");',
        'const closeBtn = document.getElementById("dlg-close");',
        'openBtn.addEventListener("click", () => { dlg.hidden = false; closeBtn.focus(); });',
        'closeBtn.addEventListener("click", () => { dlg.hidden = true; openBtn.focus(); });',
        'document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !dlg.hidden) { dlg.hidden = true; openBtn.focus(); } });',
      ].join("\n");
      const relIndexHtml = `<!doctype html>
<html lang="en"><body>
  <main style="background:#ffffff;color:#111827;padding:24px;">
    <button id="open-btn" type="button" aria-haspopup="dialog" aria-controls="dlg">Open Dialog</button>
    <a id="behind-link" href="#other">Behind Link</a>
  </main>
  <div id="dlg" role="dialog" aria-modal="true" hidden style="position:fixed;inset:40px;background:#ffffff;color:#111827;border:1px solid #111827;padding:20px;">
    <button id="dlg-close" type="button">Close</button>
  </div>
  <script src="ui.js"></script>
</body></html>`;
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          const reqUrl = new URL(req.url);
          const hostHeader = (req.headers.get("host") ?? "").split(":")[0];
          if (hostHeader === "localhost." || reqUrl.pathname.startsWith("/secret")) {
            secretHits++;
            return new Response("<main>Leaked</main>", { headers: { "content-type": "text/html" } });
          }
          if (reqUrl.pathname === "/ui.js") {
            wrongRelUiHits++;
            return new Response("not found", { status: 404 });
          }
          if (reqUrl.pathname === "/rel") {
            return new Response(null, { status: 302, headers: { Location: "/app/index.html" } });
          }
          if (reqUrl.pathname === "/app/index.html") {
            return new Response(relIndexHtml, { headers: { "content-type": "text/html; charset=utf-8" } });
          }
          if (reqUrl.pathname === "/app/ui.js") {
            return new Response(appUiJs, { headers: { "content-type": "text/javascript; charset=utf-8" } });
          }
          if (reqUrl.pathname === "/hop-popup") {
            popupHtmlHits++;
            return new Response(
              `<!doctype html><body><img alt="" src="http://localhost.:${reqUrl.port}/secret-popup-img"><script>try{fetch("http://localhost.:${reqUrl.port}/secret-popup-fetch").catch(()=>{})}catch{}</script></body>`,
              { headers: { "content-type": "text/html; charset=utf-8" } }
            );
          }
          if (reqUrl.pathname === "/opener") {
            return new Response(
              [
                "<!doctype html><html lang='en'><body><main style='background:#ffffff;color:#111827;padding:24px;'>",
                `  <button type="button">Ready</button>`,
                `  <a id="popup-link" target="_blank" href="http://127.0.0.1:${reqUrl.port}/hop-popup" style="display:none">Popup</a>`,
                `  <a id="evil-link" target="_blank" rel="noopener" href="http://localhost.:${reqUrl.port}/secret-anchor" style="display:none">Evil</a>`,
                `  <img alt="" src="http://localhost.:${reqUrl.port}/secret-img" style="display:none">`,
                "  <script>",
                `    try { window.open("http://localhost.:${reqUrl.port}/secret-popup"); } catch {}`,
                `    try { window.open("http://localhost.:${reqUrl.port}/secret-popup-noopener", "_blank", "noopener"); } catch {}`,
                `    try { window.open("http://127.0.0.1:${reqUrl.port}/hop-popup"); } catch {}`,
                `    try { window.open("http://127.0.0.1:${reqUrl.port}/hop-evil"); } catch {}`,
                `    try { document.getElementById("popup-link").click(); } catch {}`,
                `    try { document.getElementById("evil-link").click(); } catch {}`,
                `    try { fetch("http://localhost.:${reqUrl.port}/secret-fetch").catch(() => {}); } catch {}`,
                `    try { new WebSocket("ws://localhost.:${reqUrl.port}/secret-ws"); } catch {}`,
                "  </script>",
                "</main></body></html>",
              ].join("\n"),
              { headers: { "content-type": "text/html; charset=utf-8" } }
            );
          }
          if (reqUrl.pathname === "/hop-evil") {
            return new Response(null, {
              status: 302,
              headers: { Location: `http://localhost.:${reqUrl.port}/secret` },
            });
          }
          if (reqUrl.pathname === "/hop-chained") {
            return new Response(null, {
              status: 302,
              headers: { Location: `http://127.0.0.1:${reqUrl.port}/hop-evil` },
            });
          }
          if (reqUrl.pathname === "/hop-loopback") {
            return new Response(null, {
              status: 302,
              headers: { Location: `http://127.0.0.1:${reqUrl.port}/broken-modal` },
            });
          }
          return new Response(currentHtml, { headers: { "content-type": "text/html; charset=utf-8" } });
        },
      });
      const url = `http://127.0.0.1:${server.port}`;

      try {
        // Non-loopback 302 redirects (including multi-hop to localhost.) must be aborted before any fetch hits /secret.
        for (const hopPath of ["/hop-evil", "/hop-chained"]) {
          const blockedRedirect = await runCliProcAsync(
            DIST_CLI,
            ["hook", "claude", "stop", "--url", `${url}${hopPath}`, "--browser", "chromium", "--budget", "8000"],
            { cwd: dir, input: JSON.stringify({ stop_hook_active: false }) }
          );
          expect(blockedRedirect.status).toBe(0);
          expect(JSON.parse(blockedRedirect.stdout.trim())).toEqual({});
          expect(blockedRedirect.stderr).toContain("live browser probe skipped");
          expect(secretHits).toBe(0);
        }

        // Context-wide guard must also block window.open(), target=_blank popups, external images, and WebSockets across Chromium and Firefox.
        for (const [browser, runs] of [["chromium", 1], ["firefox", 3]] as const) {
          for (let i = 0; i < runs; i++) {
            const openerStop = await runCliProcAsync(
              DIST_CLI,
              ["hook", "claude", "stop", "--url", `${url}/opener`, "--browser", browser, "--budget", "8000"],
              { cwd: dir, input: JSON.stringify({ stop_hook_active: false }) }
            );
            expect(openerStop.status).toBe(0);
            expect(JSON.parse(openerStop.stdout.trim())).toEqual({});
            expect(secretHits).toBe(0);
            expect(popupHtmlHits).toBe(0);
          }
        }

        // Same-loopback 302 to /app/index.html must update document URL so relative ui.js loads /app/ui.js (never /ui.js).
        const relRedirect = await runCliProcAsync(
          DIST_CLI,
          ["hook", "claude", "stop", "--url", `${url}/rel`, "--browser", "chromium", "--budget", "8000"],
          { cwd: dir, input: JSON.stringify({ stop_hook_active: false }) }
        );
        expect(relRedirect.status).toBe(0);
        const relJson = JSON.parse(relRedirect.stdout.trim());
        expect(relJson.decision).toBe("block");
        expect(relJson.reason).toContain("FOCUS_TRAP_ESCAPE");
        expect(wrongRelUiHits).toBe(0);

        // Same-loopback 302 to /broken-modal still probes the dialog and catches FOCUS_TRAP_ESCAPE.
        const loopbackRedirect = await runCliProcAsync(
          DIST_CLI,
          ["hook", "claude", "stop", "--url", `${url}/hop-loopback`, "--browser", "chromium", "--budget", "8000"],
          { cwd: dir, input: JSON.stringify({ stop_hook_active: false }) }
        );
        expect(loopbackRedirect.status).toBe(0);
        expect(JSON.parse(loopbackRedirect.stdout.trim()).decision).toBe("block");

        const brokenStop = await runCliProcAsync(
          DIST_CLI,
          ["hook", "claude", "stop", "--url", url, "--browser", "chromium", "--budget", "8000"],
          { cwd: dir, input: JSON.stringify({ stop_hook_active: false }) }
        );
        expect(brokenStop.status).toBe(0);
        const blockedJson = JSON.parse(brokenStop.stdout.trim());
        expect(blockedJson.decision).toBe("block");
        expect(blockedJson.reason).toContain("FOCUS_TRAP_ESCAPE");
        expect(blockedJson.reason).toContain("[steps: ");
        expect(blockedJson.reason.length).toBeLessThanOrEqual(MAX_HOOK_FEEDBACK_CHARS);

        currentHtml = fixedHtml;
        const fixedStop = await runCliProcAsync(
          DIST_CLI,
          ["hook", "claude", "stop", "--url", url, "--browser", "chromium", "--budget", "8000"],
          { cwd: dir, input: JSON.stringify({ stop_hook_active: false }) }
        );
        expect(fixedStop.status).toBe(0);
        expect(JSON.parse(fixedStop.stdout.trim())).toEqual({});
      } finally {
        await server.stop(true);
      }

      // Now port is closed; stop --url must skip quickly with 0% FP and stdout {}.
      const deadStart = performance.now();
      const offlineStop = await runCliProcAsync(DIST_CLI, ["hook", "claude", "stop", "--url", url], {
        cwd: dir,
        input: JSON.stringify({ stop_hook_active: false }),
      });
      expect(performance.now() - deadStart).toBeLessThan(5000);
      expect(offlineStop.status).toBe(0);
      expect(offlineStop.stdout).toBe("{}\n");
      expect(offlineStop.stderr.trim()).toBe("kiku hook: local server " + url + " is not reachable; start your dev server to run live UI state checks.");

      // If a loopback port accepts TCP then resets before responding (RouteNavigationError), still skip with 0% FP.
      const resetServer = createServer((socket) => socket.destroy());
      const resetPort = await new Promise<number>((resolvePort, reject) => {
        resetServer.once("error", reject);
        resetServer.listen(0, "127.0.0.1", () => {
          const addr = resetServer.address();
          resolvePort(typeof addr === "object" && addr ? addr.port : 0);
        });
      });
      try {
        const resetStop = await runCliProcAsync(
          DIST_CLI,
          ["hook", "claude", "stop", "--url", `http://127.0.0.1:${resetPort}`, "--browser", "chromium"],
          { cwd: dir, input: JSON.stringify({ stop_hook_active: false }) }
        );
        expect(resetStop.status).toBe(0);
        expect(JSON.parse(resetStop.stdout.trim())).toEqual({});
        expect(resetStop.stderr).toContain("live browser probe skipped");
      } finally {
        await new Promise<void>((resolveClose) => resetServer.close(() => resolveClose()));
      }
    });
  }, 90000);

  test("negative mutant checks: security guards reject weakened loopback, loop-guard, and containment predicates on real UI files", () => {
    // Mutant 1: permissive loopback check that uses `.includes("localhost")` would pass both evil hosts below.
    for (const sneakyHost of ["http://localhost.evil.com:3000", "http://localhost.:3000"]) {
      expect(sneakyHost.includes("localhost")).toBe(true);
      expect(() => validateLoopbackHarnessUrl(sneakyHost)).toThrow();
    }

    withTempWorkspace((dir) => {
      const sibling = mkdtempSync(join(tmpdir(), "kiku-mutant-outside-"));
      try {
        const appRoot = join(dir, "app");
        mkdirSync(join(appRoot, "src"), { recursive: true });
        const realOutsideUi = join(sibling, "Outside.tsx");
        const realTestUi = join(appRoot, "src", "Button.test.tsx");
        writeFileSync(realOutsideUi, 'export const Outside = () => <div className="flex block" />;\n');
        writeFileSync(realTestUi, 'export const ButtonTest = () => <div className="flex block" />;\n');

        // Mutant 2: a real existing .tsx file outside the workspace passes naive resolve+exists check without !isWithin.
        const relOutside = join("..", "..", basename(sibling), "Outside.tsx");
        const naiveOutsideResolved = resolve(appRoot, relOutside);
        expect(existsSync(naiveOutsideResolved)).toBe(true);
        expect(naiveOutsideResolved.endsWith(".tsx")).toBe(true);
        expect(filterWorkspaceUiFiles(appRoot, [relOutside])).toEqual([]);

        // Mutant 3: a real existing .test.tsx file inside the workspace passes when includeTests is enabled, blocked by default.
        expect(filterWorkspaceUiFiles(appRoot, [realTestUi], { includeTests: true })).toHaveLength(1);
        expect(filterWorkspaceUiFiles(appRoot, [realTestUi])).toEqual([]);
      } finally {
        rmSync(sibling, { recursive: true, force: true });
      }
    });
  });
});
