// bun run scripts/audit/escape-timing-census.ts [runs] [parallel] [--background]
export {};
const args = process.argv.slice(2);
const background = args.at(-1) === "--background";
if (background) args.pop();
const runs = Number(args[0] ?? 1);
const parallel = Number(args[1] ?? 1);
if (args.length > 2 || ![runs, parallel].every(n => Number.isSafeInteger(n) && n > 0) ||
    parallel > 8 || (background && process.platform !== "darwin")) {
  throw new Error("Expected positive runs, 1..8 parallel loops and optional --background on macOS");
}

const cmd = [process.execPath, "test", "tests/motion-exit-oracle.test.ts", "-t", "chromium"];
if (background) cmd.unshift("taskpolicy", "-b");
const tests: Record<string, { runs: number; failures: number; retries: number }> = {};
let failedRuns = 0;
let incompleteRuns = 0;

async function loop(worker: number) {
  for (let i = worker; i < runs; i += parallel) {
    const child = Bun.spawn(cmd, {
      env: { ...process.env, NO_COLOR: "1", KIKU_ESCAPE_CENSUS: "1" },
      stdout: "ignore", stderr: "pipe",
    });
    const output = await new Response(child.stderr).text();
    let count = 0;
    let failures = 0;
    let retries = 0;
    for (const line of output.split("\n")) {
      // Bun repeats failed cases in its footer.
      if (/^\d+ tests? failed:$/.test(line)) break;
      if (line === "kiku-escape-retry") retries++;
      const match = /^\((pass|fail)\) (.+?)(?: \[[\d.]+ms\])?$/.exec(line);
      if (!match) continue;
      const stats = tests[match[2]!] ??= { runs: 0, failures: 0, retries: 0 };
      stats.runs++;
      stats.retries += retries;
      retries = 0;
      count++;
      if (match[1] === "fail") {
        stats.failures++;
        failures++;
      }
    }
    if (failures) failedRuns++;
    const exit = await child.exited;
    if (!count || !output.includes(`Ran ${count} test`) || (exit !== 0 && !failures)) {
      incompleteRuns++;
    }
    if (failures || exit !== 0 || !count) console.error(output);
  }
}

await Promise.all(Array.from({ length: parallel }, (_, i) => loop(i)));
console.log(JSON.stringify({ runs, parallel, background, failedRuns, incompleteRuns, tests }));
if (failedRuns || incompleteRuns || Object.values(tests).some(t => t.runs !== runs)) process.exitCode = 1;
