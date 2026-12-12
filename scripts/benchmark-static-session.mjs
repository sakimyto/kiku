// Run after building. All edits stay in memory. CLI output goes to a temporary directory.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createStaticCheckSession, parseContractBoundary, runStaticCheck } from "../dist/index.js";
import { resolveProjectSources } from "../dist/project-sources.js";
import { collectSources } from "../dist/source-walker.js";

const cwd = process.cwd();
const target = resolve(process.argv[2] ?? "fixtures/broken-app");
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const sources = resolveProjectSources({ cwd, target });
const contract = await parseContractBoundary(sources);
const files = collectSources([target], { allowAnyRootFile: true, excludeTests: true });
const texts = new Map(files.map(file => [file, readFileSync(file, "utf8")]));
assert(files.length, "No source files to check");
const options = { contract, files, cwd, enforcePolicy: !!sources.contractPath, inMemoryFiles: texts };
const check = createStaticCheckSession();
const tmp = mkdtempSync(join(tmpdir(), "kiku-bench-"));
const manifestPath = join(tmp, "manifest.json");
const cliTimes = [], sessionTimes = [], fullTimes = [];
function compare(actual, expected) {
  assert.deepEqual({ ...actual, durationMs: 0 }, { ...expected, durationMs: 0 });
}
function stats(times) {
  times.sort((a, b) => a - b);
  return { count: times.length, median: times[Math.floor(times.length / 2)], p95: times[Math.ceil(times.length * .95) - 1] };
}
try {
  const initial = check({ ...options, manifestPath });
  for (let i = 0; i < 12; i++) {
    let stdout;
    const start = performance.now();
    try {
      stdout = execFileSync(process.execPath, [cli, "check", target, "--manifest", manifestPath], { maxBuffer: 64 * 1024 * 1024 });
    } catch (error) {
      if (error.status !== 1) throw error;
      stdout = error.stdout;
    }
    if (i) cliTimes.push(performance.now() - start);
    compare(JSON.parse(stdout), initial);
  }
  // Change one file at a time, preserving the preceding edits. Exclude setup and reference verification.
  for (let i = 0; i < 105; i++) {
    const file = files[Math.floor((i % 100) * files.length / 100)];
    texts.set(file, "\n" + texts.get(file));
    const start = performance.now();
    const result = check({ ...options, manifestPath });
    JSON.stringify(result, null, 2);
    const elapsed = performance.now() - start;
    const referenceStart = performance.now();
    const expected = runStaticCheck(options);
    const full = performance.now() - referenceStart;
    compare(result, expected);
    if (i >= 5) {
      sessionTimes.push(elapsed);
      fullTimes.push(full);
    }
  }
  const cliMs = stats(cliTimes), sessionMs = stats(sessionTimes);
  console.log(JSON.stringify({ files: files.length, cliMs, fullInMemoryMs: stats(fullTimes), sessionMs,
    medianSpeedupVsCli: cliMs.median / sessionMs.median }, null, 2));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
