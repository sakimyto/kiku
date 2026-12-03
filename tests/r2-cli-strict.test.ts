import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../src/cli.ts";

test("invalid invocations fail validation before command work", async () => {
  const errors = spyOn(console, "error").mockImplementation(() => {});
  const rejected = async (args: string[], diagnostic: string) => {
    errors.mockClear();
    expect(await runCli(args)).toBe(2);
    expect(errors.mock.lastCall?.[0]).toBe(diagnostic);
  };
  try {
    for (const [cmd, flag] of [
      ["doctor", "--theme"], ["check", "--design"], ["compile", "--tokens"], ["context", "--contract"],
      ["typegen", "--tokens"], ["verify", "--storage-state"], ["audit", "--storage-state"], ["compile", "--compare-css"],
    ] as const) {
      await rejected([cmd, flag, "missing-file"], `${flag} path does not exist: missing-file`);
    }
    await rejected(["compile", "--compare-css", import.meta.path, "--compare-html=missing-file"],
      "--compare-html path does not exist: missing-file");

    for (const cmd of ["version", "mcp", "lsp", "schema", "export", "playground", "diff", "init", "verify", "check", "audit", "compile", "context", "typegen", "doctor"]) {
      const args = ["version", "mcp", "lsp", "schema", "export", "playground"].includes(cmd) ? [] : cmd === "diff" ? [".", "."] : ["."];
      await rejected([cmd, ...args, "extra"], `Unexpected argument for ${cmd}: extra`);
    }
    for (const [flag, value] of [
      ["--viewports", "100"], ["--compare-url", "https://example.com"], ["--compare-html", import.meta.path],
      ["--compare-report-html", "report.html"], ["--browser", "chromium"], ["--allow-redirects", undefined],
    ] as const) {
      await rejected(["compile", flag, ...(value ? [value] : [])], `compile ${flag} requires --compare-css`);
    }
    await rejected(["compile", "--dts=a.d.ts"], "compile --dts requires --watch");
    for (const flag of ["--strict", "--audit"]) {
      await rejected(["compile", "--backend=tailwind-v4", flag], `compile ${flag} requires --backend kiku-native`);
    }
    await rejected(["check", "--format", "json", "--format", "sarif"], "Repeated flag for check: --format");
    await rejected(["compile", "--backend=kiku-native", "--backend=tailwind-v4"], "Repeated flag for compile: --backend");
    await rejected(["verify", "--budget", "1", "--timeout-budget-ms=2"], "--budget and --timeout-budget-ms cannot be used together");
  } finally {
    errors.mockRestore();
  }
});

test("valid compile, audit, and verify accept spaced and empty list entries", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "kiku-strict-"));
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("<main>Ready</main>", { headers: { "Content-Type": "text/html" } }) });
  async function run(...args: string[]) {
    const proc = Bun.spawn([process.execPath, join(import.meta.dir, "../src/cli.ts"), ...args], { cwd, stdout: "pipe", stderr: "pipe" });
    const [status, out, err] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    expect(err).toBe("");
    expect(status).toBe(0);
    return JSON.parse(out);
  }
  try {
    writeFileSync(join(cwd, "page.html"), "<main>Ready</main>");
    writeFileSync(join(cwd, "tokens.json"), "{}");
    const compile = ["compile", "page.html", "--backend=kiku-native", "--strict", "--tokens=tokens.json"];
    await run(...compile, "--audit");
    await run(...compile, "--out=base.css");
    const report = await run(...compile, "--compare-css=base.css", "--compare-html=page.html", "--viewports", "375x812, 1280x800");
    expect(report.parity.viewports).toEqual(["375x812", "1280x800"]);
    await run("audit", "page.html", "--url", server.url.href, "--viewports=375x812, , 1280x800");
    await run("verify", server.url.href, "--routes=/, , /about", "--viewports=375x812, 1280x800");
  } finally {
    await server.stop(true);
    rmSync(cwd, { recursive: true, force: true });
  }
}, 45000);
