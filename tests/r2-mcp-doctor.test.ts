import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseContractBoundary } from "../src/contract.ts";
import { runDoctor } from "../src/doctor.ts";
import { handleMcpRequest } from "../src/mcp.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { resolveProjectSources } from "../src/project-sources.ts";

const cli = join(import.meta.dir, "..", "src", "cli.ts");
const engine = new KikuOracleEngine();
let dir: string;
let previous: string;
beforeEach(() => {
  previous = process.cwd();
  dir = mkdtempSync(join(tmpdir(), "kiku-mcp-doctor-"));
  process.chdir(dir);
});
afterEach(() => {
  process.chdir(previous);
  rmSync(dir, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown> = {}) {
  const reply = await handleMcpRequest(engine, {
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
  });
  return reply.result as { isError?: boolean; content: { text: string }[];
    structuredContent?: { manifest: { contractHash: string } } };
}
async function checkHash() {
  const reply = await call("kiku_check");
  expect(reply.isError).toBeUndefined();
  return reply.structuredContent!.manifest.contractHash;
}

test("Tailwind detection gives typegen, strict doctor and MCP the same hash", async () => {
  mkdirSync("src");
  writeFileSync("src/app.css", '@import "tailwindcss";\n@theme { --color-surface-ledger: #246810; }');
  const sources = resolveProjectSources({ cwd: dir });
  expect(sources.themeCssPath).toBe(join(dir, "src", "app.css"));
  const compiled = await parseContractBoundary(sources);
  expect(compiled.visual.surfaces.ledger?.light?.raw).toBe("#246810");
  expect((await runDoctor({ cwd: dir })).contract.hash).toBe(compiled.contractHash);
  expect(await checkHash()).toBe(compiled.contractHash);
  const invoke = (...args: string[]) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { cwd: dir, encoding: "utf8" }));
  expect(invoke("typegen").contractHash).toBe(compiled.contractHash);
  expect(invoke("doctor", "--strict")).toMatchObject({ healthy: true, typegen: { upToDate: true } });
});

test("ambiguous Tailwind entries require explicit selection", () => {
  mkdirSync("src");
  for (const name of ["a.css", "b.css"]) writeFileSync(join("src", name), '@import "tailwindcss";');
  expect(() => resolveProjectSources({ cwd: dir })).toThrow("Multiple Tailwind CSS entries");
  expect(resolveProjectSources({ cwd: dir, explicit: { themeCssPath: "src/b.css" } }).themeCssPath).toBe(join(dir, "src/b.css"));
  writeFileSync("theme.css", "");
  expect(resolveProjectSources({ cwd: dir }).themeCssPath).toBe(join(dir, "theme.css"));
});

test("MCP invalidates on helper, TS parent, JSON ancestor and DTCG edits", async () => {
  const parent = (color: string) => 'import {helper} from "./helper"; export default {extends:"./grand.json", surfaces:{ helper, parent:"' + color + '"}}';
  writeFileSync("kiku.contract.ts", 'export default {extends:"./parent.ts"}');
  writeFileSync("parent.ts", parent("#123456"));
  writeFileSync("grand.json", '{"inks":{"base":"#222222"}}');
  writeFileSync("helper.ts", 'export const helper = "#654321"');
  writeFileSync("tokens.json", "{}");
  let previousHash = await checkHash();
  for (const [file, text] of [
    ["helper.ts", 'export const helper = "#eeeeee"'],
    ["parent.ts", parent("#ffffff")],
    ["grand.json", '{"inks":{"base":"#333333"}}'],
    ["tokens.json", '{"color":{"surface-other":{"$type":"color","$value":"#ababab"}}}'],
  ] as const) {
    writeFileSync(file, text);
    utimesSync(file, 100, 100);
    const hash = await checkHash();
    expect(hash).not.toBe(previousHash);
    previousHash = hash;
  }
});

test("MCP validates arguments against tool schemas", async () => {
  for (const [name, args, message] of [
    ["kiku_verify", { mode: "wrong" }, "mode must be one of route, component"],
    ["kiku_verify", { viewports: "small" }, "viewports must be an array"],
    ["kiku_verify", { viewports: [768] }, "viewports items must be string"],
    ["kiku_verify", { blockMutations: false }, "blockMutations must be string"],
    ["kiku_verify", { blockMutations: "never" }, "blockMutations must be one of"],
    ["kiku_verify", { bogus: true }, "Unknown argument: bogus"],
    ["kiku_verify", { budgetMs: 0 }, "budgetMs must be a positive integer"],
    ["kiku_verify", { budgetMs: 1.5 }, "budgetMs must be a positive integer"],
    ["kiku_verify", { maxRoutes: 0 }, "maxRoutes must be an integer between 1 and 100"],
    ["kiku_verify", { maxRoutes: 101 }, "maxRoutes must be an integer between 1 and 100"],
    ["kiku_verify", { browser: "safari" }, "browser must be one of chromium, firefox, webkit"],
    ["kiku_verify", { crawl: "yes" }, "crawl must be boolean"],
    ["kiku_verify", { routes: [123] }, "routes items must be string"],
    ["kiku_audit", { budgetMs: -1 }, "budgetMs must be a positive integer"],
    ["kiku_probe_widget", { triggerSelector: "button", viewport: 768 }, "viewport must be string"],
    ["kiku_probe_widget", { triggerSelector: "button", budgetMs: 0 }, "budgetMs must be a positive integer"],
  ] as const) {
    const result = await call(name, { url: "http://localhost", ...args });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain(message);
  }
});

test("MCP formats missing targets and skips dangling links in a directory", async () => {
  symlinkSync("missing", "dangling");
  for (const target of ["missing", "dangling"]) {
    expect((await call("kiku_check", { target })).content[0]!.text).toBe("Path does not exist: " + target);
  }
  expect(await checkHash()).toBeTruthy();
});

test("doctor never reports a cache directory as the Chromium executable", async () => {
  const saved = process.env.PLAYWRIGHT_BROWSERS_PATH;
  process.env.PLAYWRIGHT_BROWSERS_PATH = dir;
  try {
    mkdirSync("chromium-1234");
    const report = await runDoctor({ cwd: dir });
    expect(report.oracle).toMatchObject({ ready: false, chromiumExecutablePath: null });
    expect(report.oracle.hint).toContain("playwright-core install chromium");
    expect(report.healthy).toBe(true);
  } finally {
    if (saved === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH;
    else process.env.PLAYWRIGHT_BROWSERS_PATH = saved;
  }
});
