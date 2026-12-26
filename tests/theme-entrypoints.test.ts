import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleMcpRequest } from "../src/mcp.ts";
import { KikuOracleEngine } from "../src/oracle.ts";

const palette = ":root{--foreground:#111;--background:white} [data-theme=dark]{--foreground:white;--background:black}";

async function project(run: (cwd: string, url: string, color: (value: string) => void) => Promise<void>) {
  const cwd = mkdtempSync(join(tmpdir(), "kiku-theme-"));
  let color = "#111";
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: () => new Response(`<!doctype html><style>${palette}
      body { background:var(--background); color:${color} }</style><p id="copy">Cart</p>`,
      { headers: { "Content-Type": "text/html" } }),
  });
  try {
    writeFileSync(join(cwd, "theme.css"), '@import "./colors.css";');
    writeFileSync(join(cwd, "colors.css"), palette);
    await run(cwd, server.url.href, value => { color = value; });
  } finally {
    server.stop(true);
    rmSync(cwd, { recursive: true, force: true });
  }
}

function command(cwd: string, url: string) {
  const cli = join(import.meta.dir, "../src/cli.ts");
  return async (args: string[], exit: number) => {
    const child = Bun.spawn([process.execPath, cli, "verify", url, "--viewports=800x600",
      "--format=compact", "--block-mutations=always", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
    const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect(code, err || out).toBe(exit);
    return JSON.parse(out);
  };
}

test("verify takes explicit design inputs on one route, named routes and a crawl without loading unrequested code", () =>
  project(async (cwd, url) => {
    writeFileSync(join(cwd, "kiku.contract.ts"), 'throw new Error("unexpected execution")');
    const verify = command(cwd, url);
    expect((await verify([], 0)).passed).toBe(true);
    for (const extra of [[], ["--routes", "/,/cart"], ["--crawl"]]) {
      const result = await verify(["--theme", "theme.css", ...extra], 1);
      expect(result.passed).toBe(false);
      const routes = result.routes ?? [result];
      expect(routes).toHaveLength(extra[0] === "--routes" ? 2 : 1);
      for (const route of routes) {
        expect(route.findings).toHaveLength(1);
        expect(route.findings[0]).toMatchObject({
          code: "COMPUTED_CONTRAST_FAIL", target: "#copy", steps: ["initial", "theme:dark"],
          fix: { token: "var(--foreground)", ratio: 21, theme: "dark" },
        });
      }
    }
    writeFileSync(join(cwd, "explicit.json"), JSON.stringify({ themeSwitchStrategy: "class" }));
    expect((await verify(["--theme", "theme.css", "--contract", "explicit.json"], 0)).passed).toBe(true);
  }), 30000);

test("verify rejects every missing explicit input before starting a server or loading a contract", () =>
  project(async (cwd, url) => {
    const cli = join(import.meta.dir, "../src/cli.ts");
    writeFileSync(join(cwd, "trap.ts"), 'throw new Error("unexpected execution")');
    for (const [flag, path] of [["--theme", "missing.css"], ["--design", "absent.md"],
      ["--tokens", "unknown.json"], ["--contract", "missing.ts"], ["--theme", "."]] as const) {
      const args = flag === "--contract" ? [flag + "=" + path] : ["--contract", "trap.ts", flag, path];
      const child = Bun.spawn([process.execPath, cli, "verify", url, "--cmd", "should-not-start", ...args],
        { cwd, stdout: "pipe", stderr: "pipe" });
      const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      expect(code).toBe(2);
      expect(out).toBe("");
      expect(err).toContain(flag);
      expect(err).toContain(path);
      expect(err).not.toContain("unexpected execution");
    }
  }), 15000);

test("MCP replays a changed nested CSS import without reusing stale evidence", () =>
  project(async (cwd, url) => {
    const engine = new KikuOracleEngine();
    const previous = process.cwd();
    try {
      process.chdir(cwd);
      writeFileSync("colors.css", '@import "./palette.css";');
      writeFileSync("palette.css", palette);
      async function call(args: Record<string, unknown>) {
        const res = await handleMcpRequest(engine, { jsonrpc: "2.0", method: "tools/call", id: 1,
          params: { name: "kiku_verify", arguments: args } });
        const result = res.result as { isError?: boolean; content: {text:string}[]; structuredContent?: {
          recheck?: string; base?: string; findings?: { fix?: {ratio: number} }[]; same?: boolean;
        } };
        if (!result.structuredContent) throw Error(result.content[0]!.text);
        return result.structuredContent;
      }
      const first = await call({ url, format: "changes", viewports: ["800x600"] });
      expect(first.findings?.[0]?.fix?.ratio).toBe(21);
      expect(await call({ recheck: first.recheck })).toEqual({ same: true });
      writeFileSync("palette.css", palette.replace("--foreground:white", "--foreground:#1010FF"));
      const second = await call({ recheck: first.recheck });
      expect(second.same).toBeUndefined();
      expect(second.base).toBeUndefined();
      expect(second.findings).toHaveLength(1);
      expect(second.findings![0]?.fix).toBeUndefined();
    } finally {
      process.chdir(previous);
      await engine.close();
    }
  }), 20000);

test("independent CLI processes retain the last complete check and start fresh after a palette edit", () =>
  project(async (cwd, url, color) => {
    const verify = command(cwd, url);
    const args = ["--theme", "theme.css", "--manifest", ".kiku/manifest.json"];
    const broken = await verify(args, 1);
    const [issue] = broken.findings;
    expect((await verify(args, 1)).delta.remaining).toEqual([issue.id]);
    color(issue.fix.token);
    expect((await verify(args, 0)).delta.fixed).toEqual([issue.id]);
    writeFileSync(join(cwd, "colors.css"), palette.replace("#111", "#222"));
    expect((await verify(args, 0)).delta).toBeUndefined();
  }), 30000);

test("verify takes both DESIGN.md and DTCG foreground colors as explicit inputs", () =>
  project(async (cwd, url, color) => {
    color("#eee");
    const verify = command(cwd, url);
    writeFileSync(join(cwd, "DESIGN.md"), '---\ncolors:\n  ink-heading: "#111"\n---\n');
    writeFileSync(join(cwd, "tokens.json"), JSON.stringify({
      color: { ink: { caption: { $type: "color", $value: "#222" } } },
    }));
    const design = await verify(["--design", "DESIGN.md"], 1);
    expect(design.findings[0].fix.token).toBe("text-ink-heading");
    const dtcg = await verify(["--tokens", "tokens.json"], 1);
    expect(dtcg.findings[0].fix.token).toBe("text-ink-caption");
  }), 15000);
