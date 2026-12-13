import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("demo proves an unchanged failure and its repair using the same real browser session", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "kiku-demo-"));
  try {
    const invoke = async (...args: string[]) => {
      const cmd = Bun.spawn(
        [process.execPath, "--no-env-file", join(import.meta.dir, "../src/cli.ts"), "demo", ...args],
        { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" }
      );
      const [status, out, err] = await Promise.all([
        cmd.exited,
        new Response(cmd.stdout).text(),
        new Response(cmd.stderr).text(),
      ]);
      return { status, out, err };
    };
    for (const args of [["https://example.invalid"], ["--cmd", "echo nope"], ["--format", "sarif"]]) {
      expect((await invoke(...args)).status).toBe(2);
    }
    const result = await invoke("--format", "json");
    expect(result.status, result.err).toBe(0);
    const report = JSON.parse(result.out);
    expect(report.code).toBe("FOCUS_TRAP_ESCAPE");
    expect(report.id).toBeTruthy();
    expect(report.counts).toEqual([1, 1, 0]);
    expect(report.cosmetic).toEqual({ fixed: [], remaining: [report.id], newlyIntroduced: [] });
    expect(report.repaired).toEqual({ fixed: [report.id], remaining: [], newlyIntroduced: [] });
    expect(result.out).not.toContain("127.0.0.1");
    expect(readdirSync(cwd)).toEqual([]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 25000);
