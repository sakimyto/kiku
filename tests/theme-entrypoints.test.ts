import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleMcpRequest } from "../src/mcp.ts";
import { KikuOracleEngine } from "../src/oracle.ts";

const palette = ":root{--foreground:#111;--background:white} [data-theme=dark]{--foreground:white;--background:black}";

async function project(run: (cwd: string, url: string) => Promise<void>) {
  const cwd = mkdtempSync(join(tmpdir(), "kiku-theme-"));
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: () => new Response(`<!doctype html><style>${palette}
      body { background:var(--background); color:#111 }</style><p id="copy">Cart</p>`,
      { headers: { "Content-Type": "text/html" } }),
  });
  try {
    writeFileSync(join(cwd, "theme.css"), '@import "./colors.css";');
    writeFileSync(join(cwd, "colors.css"), palette);
    await run(cwd, server.url.href);
  } finally {
    server.stop(true);
    rmSync(cwd, { recursive: true, force: true });
  }
}

test("verify takes explicit design inputs on one route, named routes and a crawl without loading unrequested code", () =>
  project(async (cwd, url) => {
    writeFileSync(join(cwd, "kiku.contract.ts"), 'throw new Error("unexpected execution")');
    const cli = join(import.meta.dir, "../src/cli.ts");
    const verify = async (args: string[], exit: number) => {
      const child = Bun.spawn([process.execPath, cli, "verify", url, "--viewports=800x600",
        "--format=compact", "--block-mutations=always", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
      const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      expect(code, err || out).toBe(exit);
      return JSON.parse(out);
    };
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
