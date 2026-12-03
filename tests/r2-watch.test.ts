import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";

test("native watch matches compile, detects sibling inputs and recovers after a contract error", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "kiku-watch-"));
  const put = (name: string, text: string) => writeFileSync(join(cwd, name), text);
  const css = () => readFileSync(join(cwd, "watch.css"), "utf8");
  const args = [join(import.meta.dir, "../src/cli.ts"), "compile", "src", "--backend=kiku-native", "--contract=settings/project.json",
    "--theme=settings/theme.css", "--tokens=settings/custom.json", "--typed-properties", "--tree-shake", "--minify"];
  let stop: (() => Promise<void>) | undefined;
  try {
    mkdirSync(join(cwd, "src/nested"), { recursive: true });
    mkdirSync(join(cwd, "settings"));
    mkdirSync(join(cwd, "shared"));
    put("src/page.html", '<main class="text-brand"></main>');
    put("src/page.test.tsx", '<main className="p-24" />');
    put("src/nested/classes.mjs", 'cn("p-4")');
    put("shared/base.contract.ts", 'export default { surfaces: { canvas: "#101112" } };\n');
    put("settings/project.json", JSON.stringify({ extends: "../shared/base.contract.ts" }));
    put("settings/custom.json", "{}");
    put("settings/theme.css", '@import "tailwindcss"; @theme { --color-brand: #c04; } @source inline("gap-8");');
    function compile(...flags: string[]) {
      const result = Bun.spawnSync([process.execPath, ...args, "--out=once.css", ...flags], { cwd });
      expect(result.stderr.toString()).toBe("");
      expect(result.exitCode).toBe(0);
      return readFileSync(join(cwd, "once.css"), "utf8");
    }
    expect(compile("--include-tests")).toContain(".p-24");
    const expected = compile();
    expect(expected).not.toContain(".p-24");
    expect(expected).toContain(".gap-8");
    expect(expected).toContain(".p-4");
    expect(expected).toContain("#101112");

    const proc = spawn(process.execPath, [...args, "--watch", "--out=watch.css", "--dts=types.d.ts"], { cwd, stdio: ["ignore", "pipe", "pipe"] });
    const closed = once(proc, "close");
    stop = async () => { proc.kill(); await closed; };
    // Buffer events so quick filesystem notifications cannot race the test subscription.
    const stdout = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
    const stderr = createInterface({ input: proc.stderr })[Symbol.asyncIterator]();
    async function event(stream: typeof stdout, name: string) {
      const line = await stream.next();
      expect(line.done).toBeFalsy();
      const data = JSON.parse(line.value!);
      expect(data.event).toBe(name);
      return data;
    }
    await event(stdout, "watching");
    expect(css()).toBe(expected);
    put("shared/base.contract.ts", 'export default { surfaces: { canvas: "#202122" } };\n');
    await event(stdout, "rebuilt");
    expect(css()).toContain("#202122");
    put("src/nested/classes.mjs", 'cn("p-8")');
    await event(stdout, "rebuilt");
    expect(css()).toContain(".p-8");
    put("settings/theme.css", '@import "tailwindcss"; @source inline("gap-10");');
    await event(stdout, "rebuilt");
    expect(css()).toContain(".gap-10");
    put("settings/project.json", "{");
    expect((await event(stderr, "error")).message.length).toBeGreaterThan(0);
    put("settings/project.json", JSON.stringify({ extends: "../shared/base.contract.ts" }));
    await event(stdout, "rebuilt");
    expect(css()).toBe(compile());
  } finally {
    await stop?.();
    rmSync(cwd, { recursive: true, force: true });
  }
}, 20000);
