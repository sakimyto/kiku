import { describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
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
  readHookStdin,
  validateLoopbackHarnessUrl,
  writeHarnessFiles,
} from "../src/harness.ts";
import { runStaticCheck } from "../src/static-check.ts";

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
              PostToolUse: [{ matcher: "Write", hooks: [{ type: "command", command: "prettier --write" }] }],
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

      const first = writeHarnessFiles(dir, "all");
      expect(first.updatedFiles).toHaveLength(3);
      expect(first.createdFiles).toHaveLength(0);

      const claudeCfg = JSON.parse(readFileSync(join(dir, ".claude", "settings.json"), "utf8"));
      expect(claudeCfg.permissions).toEqual({ allow: ["Read"] });
      expect(claudeCfg.hooks.PreToolUse).toHaveLength(1);
      expect(claudeCfg.hooks.PostToolUse).toHaveLength(2);
      expect(claudeCfg.hooks.PostToolUse[0].hooks[0].command).toBe("prettier --write");
      expect(claudeCfg.hooks.PostToolUse[1].hooks[0].command).toBe("npx -y @sakimyto/kiku hook claude post-edit");
      expect(claudeCfg.hooks.Stop).toHaveLength(1);

      const cursorCfg = JSON.parse(readFileSync(join(dir, ".cursor", "hooks.json"), "utf8"));
      expect(cursorCfg.version).toBe(1);
      expect(cursorCfg.hooks.beforeShellExecution).toEqual([{ command: "echo shell" }]);
      expect(cursorCfg.hooks.afterFileEdit).toHaveLength(2);
      expect(cursorCfg.hooks.afterFileEdit[0].command).toBe("npm run lint");
      expect(cursorCfg.hooks.stop).toHaveLength(2);
      expect(cursorCfg.hooks.stop[1].loop_limit).toBe(3);

      const codexCfg = JSON.parse(readFileSync(join(dir, ".codex", "hooks.json"), "utf8"));
      expect(codexCfg.hooks.PostToolUse).toHaveLength(1);
      expect(codexCfg.hooks.PostToolUse[0].matcher).toBe("apply_patch");
      expect(codexCfg.hooks.PostToolUse[0].hooks).toHaveLength(2);
      expect(codexCfg.hooks.PostToolUse[0].hooks[1].command).toBe("npx -y @sakimyto/kiku hook codex post-edit");

      // Idempotent second run changes nothing.
      const beforeText = readFileSync(join(dir, ".claude", "settings.json"), "utf8");
      const second = writeHarnessFiles(dir, "all");
      expect(second.createdFiles).toHaveLength(0);
      expect(second.updatedFiles).toHaveLength(0);
      expect(second.skippedFiles).toHaveLength(3);
      expect(readFileSync(join(dir, ".claude", "settings.json"), "utf8")).toBe(beforeText);

      // Upgrading with --url updates stop hook in-place without duplicates.
      const third = writeHarnessFiles(dir, "all", { url: "http://127.0.0.1:4173" });
      expect(third.updatedFiles).toHaveLength(3);
      const claudeWithUrl = JSON.parse(readFileSync(join(dir, ".claude", "settings.json"), "utf8"));
      expect(claudeWithUrl.hooks.Stop).toHaveLength(1);
      expect(claudeWithUrl.hooks.Stop[0].hooks[0].command).toContain('--url "http://127.0.0.1:4173"');

      // Malformed JSON and wrong Cursor version fail closed without --force, succeed with --force.
      writeFileSync(join(dir, ".claude", "settings.json"), "{broken");
      expect(() => writeHarnessFiles(dir, "claude")).toThrow(/Cannot safely merge kiku hooks/);
      const forcedClaude = writeHarnessFiles(dir, "claude", { force: true });
      expect(forcedClaude.updatedFiles).toEqual([join(dir, ".claude", "settings.json")]);

      writeFileSync(join(dir, ".cursor", "hooks.json"), JSON.stringify({ version: 2, hooks: {} }));
      expect(() => writeHarnessFiles(dir, "cursor")).toThrow(/Unsupported Cursor hooks version/);

      // Symlink escape refusal even with --force.
      const outsideDir = mkdtempSync(join(tmpdir(), "kiku-harness-outside-"));
      try {
        const outsideTarget = join(outsideDir, "secret.json");
        writeFileSync(outsideTarget, '{"doNotTouch":true}');
        if (process.platform !== "win32") {
          rmSync(join(dir, ".claude", "settings.json"));
          symlinkSync(outsideTarget, join(dir, ".claude", "settings.json"));
          const symRes = writeHarnessFiles(dir, "claude", { force: true });
          expect(symRes.skippedFiles).toEqual([join(dir, ".claude", "settings.json")]);
          expect(lstatSync(join(dir, ".claude", "settings.json")).isSymbolicLink()).toBe(true);
          expect(readFileSync(outsideTarget, "utf8")).toBe('{"doNotTouch":true}');
        }

        rmSync(join(dir, ".codex"), { recursive: true, force: true });
        symlinkSync(outsideDir, join(dir, ".codex"), "junction");
        const symDirRes = writeHarnessFiles(dir, "codex", { force: true });
        expect(symDirRes.skippedFiles).toEqual([join(dir, ".codex", "hooks.json")]);
        expect(existsSync(join(outsideDir, "hooks.json"))).toBe(false);
      } finally {
        rmSync(outsideDir, { recursive: true, force: true });
      }
    });
  });

  test("init --harness scaffolds contract, .mcp.json, rules, and hook configs with backwards-compatible key ordering", async () => {
    await withTempWorkspace((dir) => {
      const bare = runCliProc(CLI_TS, ["init", "app-all", "--harness"], { cwd: dir });
      expect(bare.status).toBe(0);
      expect(bare.stderr).toBe("");
      const parsed = JSON.parse(bare.stdout);
      expect(Object.keys(parsed).slice(0, 4)).toEqual(["status", "contractPath", "createdFiles", "skippedFiles"]);
      expect(parsed.harness).toBe("all");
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
      expect(singleJson.harnessUrl).toBe("http://localhost:3100");
      expect(existsSync(join(dir, "app-claude", ".claude", "settings.json"))).toBe(true);
      expect(existsSync(join(dir, "app-claude", ".cursor", "hooks.json"))).toBe(false);
      expect(existsSync(join(dir, "app-claude", ".codex", "hooks.json"))).toBe(false);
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

      // Verify Codex apply_patch extraction ignores deletes and preserves adds/updates/moves.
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

      // Workspace containment & symlink escape check.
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

      // Codex post-edit via apply_patch: detects src/Moved.tsx error cleanly.
      const codexEdit = await evaluateAgentHook({
        client: "codex",
        event: "post-edit",
        cwd: dir,
        payload: { tool_name: "apply_patch", tool_input: { patch } },
      });
      expect(codexEdit.blocked).toBe(true);
      expect(codexEdit.output.decision).toBe("block");
      expect(String(codexEdit.output.reason)).toContain("Moved.tsx");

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
  });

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
        const stopMissingPw = runCliProc(distPkgCli, ["hook", "claude", "stop", "--url", `http://127.0.0.1:${liveServer.port}`], {
          cwd: projectDir,
          input: JSON.stringify({ stop_hook_active: false }),
        });
        expect(stopMissingPw.status).toBe(0);
        expect(JSON.parse(stopMissingPw.stdout.trim())).toEqual({});
        expect(stopMissingPw.stderr).toContain("playwright-core");
      } finally {
        await liveServer.stop(true);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 20000);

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
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => new Response(currentHtml, { headers: { "content-type": "text/html; charset=utf-8" } }),
      });
      const url = `http://127.0.0.1:${server.port}`;

      try {
        const brokenStop = await runCliProcAsync(
          DIST_CLI,
          ["hook", "claude", "stop", "--url", url, "--browser", "chromium", "--budget", "8000"],
          { cwd: dir, input: JSON.stringify({ stop_hook_active: false }) }
        );
        expect(brokenStop.status).toBe(0);
        const blockedJson = JSON.parse(brokenStop.stdout.trim());
        expect(blockedJson.decision).toBe("block");
        expect(blockedJson.reason).toContain("FOCUS_TRAP_ESCAPE");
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
      expect(JSON.parse(offlineStop.stdout.trim())).toEqual({});
      expect(offlineStop.stderr).toContain("not reachable");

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
  }, 45000);

  test("negative mutant checks: security guards reject weakened loopback, loop-guard, and containment predicates", () => {
    // Mutant 1: permissive loopback check that uses `.includes("localhost")` would pass evil host below.
    const sneakyRemote = "http://localhost.evil.com:3000";
    const includesMutantPass = sneakyRemote.includes("localhost");
    expect(includesMutantPass).toBe(true);
    expect(() => validateLoopbackHarnessUrl(sneakyRemote)).toThrow();

    // Mutant 2: relative traversal candidate allowed when `!isWithin` check is removed.
    const root = resolve(ROOT, "fixtures", "clean-app");
    const traversal = ["../../src/cli.ts"];
    expect(traversal.map((p) => resolve(root, p))).toHaveLength(1);
    expect(filterWorkspaceUiFiles(root, traversal)).toEqual([]);

    // Mutant 3: naive extension check `.endsWith(".tsx")` without test exclusion would check tests.
    const testCandidate = ["src/App.test.tsx"];
    expect(testCandidate[0]!.endsWith(".tsx")).toBe(true);
    expect(filterWorkspaceUiFiles(ROOT, testCandidate)).toEqual([]);
  });
});
