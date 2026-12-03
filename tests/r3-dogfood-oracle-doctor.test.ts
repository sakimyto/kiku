import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { chromium } from "playwright-core";
import { runDoctor } from "../src/doctor.ts";
import { KikuOracleEngine, resolveBrowserExecutable } from "../src/oracle.ts";

test("normal hints remain complete and dense reports shorten at word boundaries", async () => {
  const cause = "Interactive tap target on mobile is below recommended 44x44px";
  const action = "Increase interactive hit area to at least 44x44px (minimum 24x24px) on mobile";
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const count = new URL(req.url).pathname === "/dense" ? 30 : 5;
      const buttons = Array.from({ length: count }, (_, i) => `<button id="target-${i}">x</button>`).join("");
      return new Response(`<style>button { width:32px; height:32px }</style>${buttons}`, {
        headers: { "Content-Type": "text/html" },
      });
    },
  });
  const engine = new KikuOracleEngine();
  try {
    for (const path of ["normal", "dense"]) {
      const report = await engine.verify({ url: new URL(path, server.url).href, viewports: ["375x812"] });
      const taps = report.violations.filter(v => v.code === "TAP_TARGET_TOO_SMALL");
      expect(JSON.stringify(report).length).toBeLessThanOrEqual(7880);
      if (path === "normal") {
        expect(taps).toHaveLength(5);
        for (const v of taps) expect(v.fixHint).toEqual({ cause, suggestedActions: [action] });
      } else {
        expect(taps.length).toBeGreaterThan(5);
        for (const v of taps) {
          for (const [short, original] of [[v.fixHint.cause, cause], [v.fixHint.suggestedActions[0]!, action]] as const) {
            expect(short).toMatch(/\S\.\.\.$/);
            expect(original.startsWith(short.slice(0, -3) + " ")).toBe(true);
          }
        }
      }
    }
  } finally {
    await engine.close();
    server.stop(true);
  }
}, 30000);

test("a mobile-only drawer is counted in either viewport order", async () => {
  const server = Bun.serve({
    port: 0,
    fetch: () => new Response(`<style>@media(min-width:600px){button{display:none}}</style>
      <main>Navigation<button aria-controls="drawer" aria-expanded="false" onclick="drawer.hidden = !drawer.hidden; this.setAttribute('aria-expanded', !drawer.hidden)">Menu</button>
      <nav id="drawer" hidden>Links</nav></main>`, { headers: { "Content-Type": "text/html" } }),
  });
  const engine = new KikuOracleEngine();
  try {
    for (const viewports of [["1280x800", "375x812"], ["375x812", "1280x800"]]) {
      const report = await engine.verify({ url: server.url.href, viewports });
      expect(report.summary.widgetsDiscovered).toBe(1);
    }
  } finally {
    await engine.close();
    server.stop(true);
  }
}, 30000);

test("browser discovery prefers the pinned browser or its shell and excludes non-executables", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "kiku-discovery-"));
  const cache = join(tmp, ".local-browsers");
  const parts = chromium.executablePath().split(sep);
  const revisionIndex = parts.findIndex(part => /^chromium-\d+$/.test(part));
  const revision = Number(parts[revisionIndex]!.split("-")[1]);
  const pinned = join(cache, ...parts.slice(revisionIndex));
  const suffix = process.platform === "win32" ? "win64/chrome-headless-shell.exe"
    : process.platform === "darwin" ? `mac-${process.arch}/chrome-headless-shell`
    : `linux${process.arch === "arm64" ? "-arm64" : "64"}/chrome-headless-shell`;
  const shell = (revision: number) => join(cache, `chromium_headless_shell-${revision}`, "chrome-headless-shell-" + suffix);
  const saved = process.env.PLAYWRIGHT_BROWSERS_PATH;
  process.env.PLAYWRIGHT_BROWSERS_PATH = cache;
  try {
    mkdirSync(pinned, { recursive: true });
    mkdirSync(shell(revision), { recursive: true });
    expect(resolveBrowserExecutable("chromium", pinned)).toBeUndefined();
    expect((await runDoctor({ cwd: tmp })).oracle.ready).toBe(false);
    for (const file of [shell(revision + 1), pinned, shell(revision)]) {
      rmSync(file, { recursive: true, force: true });
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "", { mode: 0o755 });
      expect(resolveBrowserExecutable("chromium", pinned)).toBe(file);
      expect((await runDoctor({ cwd: tmp })).oracle).toMatchObject({ ready: true, chromiumExecutablePath: file });
    }
    if (process.platform !== "win32") {
      chmodSync(shell(revision), 0o644);
      expect(resolveBrowserExecutable("chromium", pinned)).toBe(pinned);
    }
  } finally {
    if (saved === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH;
    else process.env.PLAYWRIGHT_BROWSERS_PATH = saved;
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("oversized pageErrors stay within MAX_REPORT_CHARS budget even with long URLs", async () => {
  const huge = "boom ".repeat(2000);
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response(`<!doctype html><html><body><main><h1>Err</h1></main><script>throw new Error(${JSON.stringify(huge)});</script></body></html>`, {
      headers: { "content-type": "text/html" },
    }),
  });
  const engine = new KikuOracleEngine();
  try {
    const report = await engine.verify({ url: server.url.href, viewports: ["375x812"] });
    expect(report.partialReasons).toContain("page-error");
    expect(report.summary.pageErrors?.length).toBeGreaterThan(0);
    expect(JSON.stringify(report).length).toBeLessThanOrEqual(7880);

    const longUrl = `${server.url.href}?q=${"a".repeat(3700)}`;
    const tightReport = await engine.verify({ url: longUrl, viewports: ["375x812"] });
    expect(tightReport.partialReasons).toContain("page-error");
    expect(JSON.stringify(tightReport).length).toBeLessThanOrEqual(7880);
  } finally {
    await engine.close();
    server.stop(true);
  }
}, 20000);
