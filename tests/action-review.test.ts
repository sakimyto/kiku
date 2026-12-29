// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
let cwd: string;
beforeEach(() => { cwd = mkdtempSync(join(tmpdir(), "kiku-review-")); });
afterEach(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 5 }));

const checkout = (top: number, id = "buy") => `<!doctype html><html lang="en"><title>Shop</title>
<style>body{margin:0;background:white;color:black}
button{position:absolute;top:${top}px;left:20px;width:120px;height:44px;background:white;color:black}
button:focus-visible{outline:3px solid navy;outline-offset:2px}
body:focus-within header{position:fixed;inset:0 0 auto;height:72px;background:navy;z-index:4}</style>
<button id="${id}">Private label</button><header></header></html>`;

function app(html: () => string) {
  return Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
    return new Response(html(), { headers: { "Content-Type": "text/html" } });
  } });
}
async function run(cmd: string[], env = {}) {
  const child = Bun.spawn(cmd, { cwd, env: { ...process.env, ...env }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [status, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { status, out, err };
}
const verify = (url: string, ...args: string[]) => run(["node", join(root, "dist/cli.js"),
  "verify", url, "--budget", "6000", ...args]);

test("phone and desktop action recordings stay distinct at the same viewport", async () => {
  const server = app(() => checkout(12));
  try {
    const url = server.url.href;
    const path = join(cwd, "phone.json");
    const phone = ["--emulate-iphone", "--viewports", "390x760"];
    const saved = await verify(url, ...phone, "--save-actions", path);
    expect(JSON.parse(saved.out).deviceProfile, saved.err).toBe("chromium-iphone");
    expect(JSON.parse(saved.out).actionReview.status).toBe("saved");
    const other = await verify(url, "--viewports", "390x760", "--compare-actions", path);
    expect(JSON.parse(other.out).actionReview.reason).toBe("scope-changed");
    for (const args of [["--browser", "firefox"], ["--crawl"], ["--routes", "/"]]) {
      const invalid = await verify(url, ...phone, ...args);
      expect(invalid.status).toBe(2);
      expect(invalid.err + invalid.out).toContain("--emulate-iphone requires Chromium");
    }
  } finally {
    server.stop(true);
  }
}, 30_000);

test("replay a local recording across processes, including removal and wrong scope", async () => {
  let html = checkout(12);
  const server = app(() => html);
  try {
    const url = server.url.href + "?private=value";
    const record = join(cwd, "review.json");
    const first = await verify(url, "--save-actions", record);
    expect(first.status, first.err).toBe(1);
    const snapshot = readFileSync(record, "utf8");
    expect(snapshot).not.toMatch(/127\.0\.0\.1|private|Private label|buy|header/);
    expect(JSON.parse(first.out).actionReview.status).toBe("saved");
    const replay = async (expected: number, ...args: string[]) => {
      const result = await verify(url, "--compare-actions", record, ...args);
      expect(result.status, result.err || result.out.slice(0, 320)).toBe(expected);
      expect(readFileSync(record, "utf8")).toBe(snapshot);
      return JSON.parse(result.out);
    };
    html = checkout(12).replace("3px solid", "5px solid");
    expect((await replay(1)).actionReview.checks).toMatchObject([
      { action: "Tab visibility", target: "#buy", outcome: "remaining" },
    ]);
    html = checkout(88);
    expect((await replay(0)).actionReview.checks).toMatchObject([{ outcome: "fixed" }]);
    expect((await replay(3, "--viewports", "800x600")).actionReview.reason).toBe("scope-changed");
    expect((await verify(url, "--save-actions", record)).status).toBe(2);
    const actionEnv = {
      INPUT_MODE: "verify", INPUT_URL: url, INPUT_COMPARE_ACTIONS: "review.json",
      INPUT_INSTALL_BROWSER: "false", INPUT_BUDGET: "6000", GITHUB_STEP_SUMMARY: join(cwd, "summary"),
      INPUT_WORKING_DIRECTORY: cwd, GITHUB_OUTPUT: join(cwd, "outputs"),
    };
    const action = ["node", join(root, "scripts/action-run.mjs")];
    linkSync(record, join(cwd, "alias.json"));
    const collision = await run(action, { ...actionEnv, INPUT_SARIF_FILE: "alias.json" });
    expect(collision.status).toBe(2);
    expect(collision.err).toContain("separate from SARIF");
    html = checkout(88, "replacement");
    const unverified = await run(action, actionEnv);
    expect(unverified.status, unverified.err).toBe(3);
    expect(readFileSync(join(cwd, "outputs"), "utf8")).toContain("passed=false");
    expect(readFileSync(join(cwd, "summary"), "utf8")).toContain("No repair verified");
    const absent = await replay(3);
    expect(absent.partial).toBe(true);
    expect(absent.actionReview.checks[0].outcome).toBe("missing");
    expect(absent.actionReview.status).toBe("incomplete");
    expect(absent.actionReview.checks.some((c: { outcome: string }) => c.outcome === "fixed")).toBe(false);
    const modified = JSON.parse(snapshot);
    modified.checks[0].failed = false;
    writeFileSync(record, JSON.stringify(modified));
    expect((await verify(url, "--compare-actions", record)).status).toBe(2);
  } finally { await server.stop(true); }
}, 60_000);

test("compare two builds and publish the same observed changes to SARIF and the job summary", async () => {
  let old = checkout(88), next = checkout(12);
  const before = app(() => old), after = app(() => next);
  try {
    const compare = (...args: string[]) => verify(after.url.href, "--before-url", before.url.href, ...args);
    const regression = await compare();
    expect(regression.status, regression.err).toBe(1);
    expect(JSON.parse(regression.out).actionReview.checks[0].outcome).toBe("newlyIntroduced");
    next = old;
    expect((await compare("--format", "pretty")).out).toContain("passed");
    old = checkout(12);
    const summary = join(cwd, "summary");
    const action = await run(["node", join(root, "scripts/action-run.mjs")], {
      INPUT_MODE: "verify", INPUT_URL: after.url.href, INPUT_BEFORE_URL: before.url.href,
      INPUT_INSTALL_BROWSER: "false", INPUT_BUDGET: "6000", GITHUB_STEP_SUMMARY: summary,
      INPUT_WORKING_DIRECTORY: cwd, GITHUB_OUTPUT: join(cwd, "outputs"),
    });
    expect(action.status, action.err).toBe(0);
    const body = readFileSync(summary, "utf8");
    expect(body).toContain("Tab visibility");
    expect(body).toContain("fixed");
    expect(body).not.toMatch(/Private label|127\.0\.0\.1/);
    const sarif = JSON.parse(readFileSync(join(cwd, "kiku-results.sarif"), "utf8"));
    expect(sarif.runs[0].properties.actionReview.checks[0].outcome).toBe("fixed");
    old = "<h1>No keyboard actions</h1>";
    const empty = await compare();
    expect(empty.status).toBe(3);
    expect(JSON.parse(empty.out).actionReview.status).toBe("incomplete");
    next = old;
    const incomplete = await verify(after.url.href, "--save-actions", "empty.json");
    expect(incomplete.status).toBe(3);
    expect(existsSync(join(cwd, "empty.json"))).toBe(false);
  } finally { await before.stop(true); await after.stop(true); }
}, 60_000);

test("reject ambiguous comparisons before starting a server", async () => {
  const base = "http://127.0.0.1:4401/cart";
  for (const args of [["--before-url", base], ["--before-url", "http://127.0.0.1:4402/other"],
    ["--before-url", "https://example.org/cart"], ["--save-actions", "a", "--crawl"],
    ["--save-actions", "a", "--compare-actions", "b"], ["--save-actions", "a", "--block-mutations", "probe-only"],
    ["--save-actions", "a", "--routes", "/"], ["--save-actions", "a", "--manifest", "other"]]) {
    const result = await verify(base, ...args);
    expect(result.status, args.join(" ")).toBe(2);
    expect(result.err).not.toContain("Unknown flag");
  }
}, 20_000);

test("init --ai all teaches all four clients to recheck and preserves existing rules", async () => {
  const init = () => run(["node", join(root, "dist/cli.js"), "init", ".", "--ai", "all"]);
  expect((await init()).status).toBe(0);
  for (const path of ["AGENTS.md", "CLAUDE.md", ".cursor/rules/kiku.mdc", ".github/copilot-instructions.md"]) {
    const text = readFileSync(join(cwd, path), "utf8");
    for (const flag of ["--before-url", "--save-actions", "--compare-actions"]) expect(text).toContain(flag);
    expect(text).toContain("unverified");
  }
  writeFileSync(join(cwd, "CLAUDE.md"), "project instructions");
  expect((await init()).status).toBe(0);
  expect(readFileSync(join(cwd, "CLAUDE.md"), "utf8")).toBe("project instructions");
});

test("bare --ai keeps its original clients and all skips linked destinations", async () => {
  const init = (...args: string[]) => run(["node", join(root, "dist/cli.js"), "init", ".", "--ai", ...args]);
  expect((await init()).status).toBe(0);
  expect(existsSync(join(cwd, "CLAUDE.md"))).toBe(false);
  expect(existsSync(join(cwd, ".github"))).toBe(false);
  const external = join(cwd, "other");
  mkdirSync(external);
  symlinkSync(external, join(cwd, ".github"), process.platform === "win32" ? "junction" : "dir");
  expect((await init("all", "--force")).status).toBe(0);
  expect(existsSync(join(external, "copilot-instructions.md"))).toBe(false);
});

test("a failed visit on either side never attests a repair or writes a recording", async () => {
  const broken = app(() => checkout(12) + "<script>throw Error('incomplete')</script>");
  const good = app(() => checkout(88));
  try {
    for (const [a, b] of [[broken, good], [good, broken]] as const) {
      const pair = await verify(b.url.href, "--before-url", a.url.href);
      expect(pair.status).not.toBe(0);
      const review = JSON.parse(pair.out).actionReview;
      expect(review.status).toBe("incomplete");
      expect(review.checks).toEqual([]);
    }
    expect((await verify(broken.url.href, "--save-actions", "snapshot")).status).not.toBe(0);
    expect(existsSync(join(cwd, "snapshot"))).toBe(false);
  } finally { await broken.stop(true); await good.stop(true); }
}, 30_000);

test("the summary limits rows, prioritizes failures and never interpolates raw page markup", async () => {
  const { actionSummary } = await import(join(root, "scripts/action-summary.mjs"));
  const row = { id: "a".repeat(64), outcome: "passed", viewport: "800x600", action: "Tab visibility", target: "#buy" };
  const markup = "#buy|<img src=x>\n::warning::untrusted";
  const body = actionSummary({ status: "compared", checks: [
    ...Array(25).fill(row),
    { ...row, outcome: "newlyIntroduced", target: markup, action: markup, viewport: markup },
  ] });
  expect(body).not.toMatch(/<img|::warning|untrusted/);
  expect(body).toContain("6 more checks");
  expect(body.indexOf("| newlyIntroduced |")).toBeLessThan(body.indexOf("| passed |"));
  expect(() => actionSummary(undefined)).toThrow();
  expect(() => actionSummary({ status: "compared", checks: [] })).toThrow();
});

test("a toolbar appearing on the next paint cannot establish a visible Tab stop", async () => {
  const before = app(() => checkout(12));
  const after = app(() => checkout(12) + `<style>body:not(.ready) header{display:none}</style>
    <script>document.addEventListener("focusin", () => requestAnimationFrame(() =>
      document.body.classList.add("ready")))</script>`);
  try {
    const result = await verify(after.url.href, "--before-url", before.url.href);
    const review = JSON.parse(result.out).actionReview;
    expect(review.checks.some((c: { outcome: string }) => c.outcome === "fixed")).toBe(false);
    expect([1, 3]).toContain(result.status);
  } finally { await before.stop(true); await after.stop(true); }
}, 20_000);
