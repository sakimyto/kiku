import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStaticCheckSession, parseContractBoundary, runStaticCheck, type StaticCheckOptions } from "../src/index.ts";

test("incremental checks equal fresh checks across edits, removals, order and policy changes", async () => {
  const check = createStaticCheckSession();
  const contract = await parseContractBoundary({});
  const a = "/app/a.tsx", b = "/app/b.html";
  const sources = new Map([[a, 'import * as Dialog from "@radix-ui/react-dialog"; export const x=<button className="top-2">A</button>'], [b, '<button data-kiku-ignore>Hi</button>']]);
  const compare = (options: Partial<StaticCheckOptions> = {}) => {
    const input = { contract, files: [...sources.keys()], cwd: "/app", inMemoryFiles: sources, ...options };
    const result = check(input);
    expect({ ...result, durationMs: 0 }).toEqual({ ...runStaticCheck(input), durationMs: 0 });
    return result;
  };
  const first = compare();
  expect(first.diagnostics.length).toBeGreaterThan(0);
  Object.assign(first.diagnostics[0]!, { message: "caller mutation" });
  compare({ files: [b, a] });
  sources.set(a, "export const x=<div/>");
  compare();
  sources.delete(b);
  compare();
  sources.set(b, "<button>Back</button>");
  compare({ cwd: "/" });
  compare({ enforcePolicy: false });
  compare({ contract: await parseContractBoundary({ designMdPath: join(import.meta.dir, "../fixtures/DESIGN.md") }) });
  sources.clear();
  compare();
});

test("disk changes, overlay removal and persisted regression baselines survive reuse", async () => {
  const root = mkdtempSync(join(tmpdir(), "kiku-session-"));
  try {
    const check = createStaticCheckSession();
    const file = join(root, "a.tsx");
    const manifestPath = join(root, "manifest.json");
    const options = { files: [file], contract: await parseContractBoundary({}), manifestPath };
    writeFileSync(file, "export const x=<button>A</button>");
    expect(check(options).manifest.interactiveTargets).toHaveLength(1);
    const baseline = JSON.parse(readFileSync(manifestPath, "utf8")).antiHackBaseline;
    const empty = "export const x=<span>B</span>";
    const overlay = new Map([[file, empty]]);
    expect(check({ ...options, inMemoryFiles: overlay }).diagnostics.map(d => d.code)).toContain("ANTI_HACK_REGRESSION");
    expect(check(options).manifest.interactiveTargets).toHaveLength(1);
    writeFileSync(file, empty);
    expect(check(options).diagnostics.map(d => d.code)).toContain("ANTI_HACK_REGRESSION");
    expect(JSON.parse(readFileSync(manifestPath, "utf8")).antiHackBaseline).toEqual(baseline);
    check({ ...options, acceptBaseline: true });
    expect(check(options).diagnostics.map(d => d.code)).not.toContain("ANTI_HACK_REGRESSION");
    rmSync(file);
    expect(check(options).manifest.interactiveTargets).toHaveLength(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("unchanged sources skip analysis, while a new contract or policy triggers it", async () => {
  const check = createStaticCheckSession();
  const base = await parseContractBoundary({});
  let reads = 0;
  const instrument = () => ({
    ...base,
    get visual() {
      reads++;
      return base.visual;
    },
  });
  const file = "/app/demo.tsx";
  const input = {
    files: [file],
    contract: instrument(),
    inMemoryFiles: new Map([[file, 'export const x=<div className="z-10"/>']]),
  };
  check(input);
  expect(reads).toBeGreaterThan(0);
  reads = 0;
  check(input);
  expect(reads).toBe(0);
  const replacement = { ...input, contract: instrument() };
  const strict = check(replacement);
  expect(reads).toBeGreaterThan(0);
  const relaxed = check({ ...replacement, enforcePolicy: false });
  expect(strict.diagnostics.length).toBeGreaterThan(relaxed.diagnostics.length);
});
