import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const counters = ["skipped", "failures", "errors"] as const;
const zero = () => ({ skipped: 0, failures: 0, errors: 0 });

export function checkJunitZeroSkips(xml: string, expectedFiles?: readonly string[]) {
  const reasons: string[] = [];
  const files: string[] = [];
  let tests = 0;
  const totals = zero();
  const stack: { reported: ReturnType<typeof zero>; children: ReturnType<typeof zero> }[] = [];

  // Bun rolls up each describe into its parent. Count sibling issues separately,
  // and retain the larger of the reported and observed counts at each level.
  function closeSuite() {
    const suite = stack.pop();
    if (!suite) {
      reasons.push("Unexpected </testsuite>");
      return;
    }
    const parent = stack.at(-1)?.children ?? totals;
    for (const key of counters) parent[key] += Math.max(suite.reported[key], suite.children[key]);
  }

  for (const [tag] of xml.matchAll(/<\/?testsuite(?=[\s/>])[^>]*>|<skipped(?:\s|>|\/>)/g)) {
    if (tag.startsWith("<skipped")) {
      (stack.at(-1)?.children ?? totals).skipped++;
      continue;
    }
    if (tag.startsWith("</")) {
      closeSuite();
      continue;
    }
    const attr = (key: string) => new RegExp(`\\s${key}="([^"]*)"`).exec(tag)?.[1];
    const file = attr("file");
    const label = file || attr("name") || "testsuite";
    // A nested describe can lack a line number in Bun's JUnit output.
    if (file && attr("line") === undefined && !stack.length) {
      files.push(file);
      const count = Number(attr("tests"));
      if (!Number.isSafeInteger(count) || count <= 0) reasons.push(`${file}: expected tests > 0`);
      else tests += count;
    }
    const reported = zero();
    for (const key of counters) {
      const raw = attr(key);
      if (raw === undefined && key === "errors") continue;
      if (!raw || !/^\d+$/.test(raw)) {
        reasons.push(`${label}: missing or invalid ${key}`);
        continue;
      }
      reported[key] = Number(raw);
      if (reported[key]) reasons.push(`${label}: ${key}=${raw}`);
    }
    stack.push({ reported, children: zero() });
    if (tag.endsWith("/>")) closeSuite();
  }
  if (stack.length) {
    reasons.push("Unclosed testsuite");
    while (stack.length) closeSuite();
  }
  if (!files.length) reasons.push("No file testsuites");
  for (const file of expectedFiles ?? []) {
    const count = files.filter(name => name === file).length;
    if (count !== 1) reasons.push(`${file}: expected one file suite, found ${count}`);
  }
  if (/<skipped(?:\s|>|\/>)/.test(xml)) reasons.push("Found <skipped> element");
  return { ok: !reasons.length, files: files.length, tests, ...totals, reasons };
}

function run(args: string[]) {
  let dir: string | undefined;
  try {
    if (args[0] === "--check-xml") {
      if (args.length !== 2) throw new Error("Expected --check-xml <path>");
      return checkJunitZeroSkips(readFileSync(args[1]!, "utf8"));
    }
    dir = mkdtempSync(join(tmpdir(), "kiku-zero-skips-"));
    const xmlPath = join(dir, "report.xml");
    const child = Bun.spawnSync([
      process.execPath, "--no-env-file", "test", "--reporter=junit", "--reporter-outfile", xmlPath, ...args,
    ], { cwd: process.cwd(), env: process.env, stdout: "inherit", stderr: "inherit" });
    const result = checkJunitZeroSkips(readFileSync(xmlPath, "utf8"));
    if (child.exitCode !== 0) {
      result.ok = false;
      result.reasons.push(`bun test exited ${child.exitCode}`);
    }
    return result;
  } catch (error) {
    return { ok: false, files: 0, tests: 0, ...zero(), reasons: [String(error)] };
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const summary = run(process.argv.slice(2));
  console.log(JSON.stringify(summary));
  process.exitCode = summary.ok ? 0 : 1;
}
