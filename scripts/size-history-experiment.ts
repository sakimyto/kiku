import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { Browser } from "playwright-core";
import { KikuOracleEngine } from "../src/oracle.ts";
import { parseViewport } from "../src/probe-page.ts";
import { probeSize } from "../src/size-probe.ts";

const copyFix = "8d534af8e8de1c02ec7c7e0151a69be46fba10b3";
const studioFix = "157b9f95732be1039d030d0bef40fcadb90486a9";
const root = resolve(import.meta.dir, "..");
mkdirSync(join(root, ".kiku"), { recursive: true });
const temp = mkdtempSync(join(root, ".kiku", "size-"));

function extract(ref: string, ...paths: string[]) {
  const dir = join(temp, ref, paths[0]!);
  mkdirSync(dir, { recursive: true });
  const input = execFileSync("git", ["archive", ref, "--", ...paths], { cwd: root, maxBuffer: 32 << 20 });
  execFileSync("tar", ["-xf", "-", "-C", dir], { input });
  return dir;
}

async function studio(ref: string) {
  const dir = extract(ref, "site", "design-system", "src", "LICENSE", "assets/kiku-mark.svg", "package.json",
    "scripts/audit/invariants-summary.ts", "docs/invariants");
  // Use the original renderer and bundles. Stop before the snapshot's own browser suite.
  const file = join(dir, "site/build.ts");
  const source = readFileSync(file, "utf8");
  const end = source.indexOf("  const server = Bun.serve(");
  assert(source.slice(0, end).includes('write("kiku.css", css);') && end > 0);
  const date = execFileSync("git", ["log", "-1", "--format=%cs", ref, "--", "assets", "site", "design-system",
    "docs/invariants", "docs/invariants-and-proofs.md", "package.json"], { cwd: root, encoding: "utf8" }).trim();
  // The extracted renderer has no Git history relative to its temporary path.
  writeFileSync(file, source.slice(0, end).replace("const date = lastmod();", "const date = " + JSON.stringify(date) + ";") + "}\n");
  const { buildAndVerifySite } = await import(pathToFileURL(file).href);
  const dist = join(dir, "site/dist");
  await buildAndVerifySite(dist);
  return dist;
}

function serve(dir: string) {
  return Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const path = new URL(req.url).pathname;
    const name = resolve(dir, "." + path, path.endsWith("/") ? "index.html" : "");
    const file = Bun.file(name);
    if (!name.startsWith(dir + sep) || !await file.exists()) return new Response(null, { status: 404 });
    // Exercise the failed-copy announcement without touching the host clipboard.
    return new Response(file, { headers: { "Permissions-Policy": "clipboard-write=()" } });
  }});
}

const cases = [
  { id: 62, fix: copyFix, route: "/patterns.html", target: "#example-copy [data-copy-text]", observe: "#example-copy" },
  { id: 78, fix: studioFix, route: "/studio/", target: "#studio-tab-3", observe: "#tokens", minHeight: 240 },
];
const viewport = "320x900";
const engine = new KikuOracleEngine();
let baseline: KikuOracleEngine | undefined;
try {
  const old = extract(studioFix, "src", "package.json");
  const previous: typeof import("../src/oracle.ts") = await import(pathToFileURL(join(old, "src/oracle.ts")).href);
  baseline = new previous.KikuOracleEngine();
  const browser = await engine.ensureBrowser<Browser>();
  const baselineSignals = new Set<number>();
  const confirmed = new Set<number>();
  for (const { id, fix, route, target, observe, minHeight } of cases) {
    for (const ref of [fix + "^", fix]) {
      const dir = fix === copyFix
        ? join(extract(ref, "design-system/starter"), "design-system/starter") : await studio(ref);
      const server = serve(dir);
      try {
        const url = new URL(route, server.url).href;
        const options = { url, viewports: [viewport], blockMutations: "always", timeoutBudgetMs: 30_000 } as const;
        const full = await baseline.verify(options);
        const scoped = await baseline.verify({ ...options, targetSelector: target });
        assert(!full.partial && full.summary.statesExplored > 0);
        if (fix === copyFix) assert.deepEqual(scoped.partialReasons, ["widget-unavailable"]);
        else assert(!scoped.partial && scoped.summary.statesExplored > 0);
        for (const report of [full, scoped]) {
          assert.equal(report.httpStatus, 200);
          if (report.violations.length) baselineSignals.add(id);
        }
        const result = await probeSize(browser, url, { target, observe, minHeight, viewport: parseViewport(viewport) });
        console.log(JSON.stringify({ id, ref, fullStates: full.summary.statesExplored,
          scopedStates: scoped.summary.statesExplored, scopedIncomplete: scoped.partialReasons, result }));
        assert(result.verdict !== "inconclusive");
        assert.equal(result.verdict, ref === fix ? "met" : "violated");
        if (fix === copyFix) {
          assert.equal(result.signal, "announcement");
          assert(result.before);
          assert.equal(result.before.width, result.after.width);
          if (ref === fix) assert.equal(result.before.height, result.after.height);
          else assert(result.after.height > result.before.height);
        } else {
          assert.equal(result.signal, "revealed");
          assert.equal(result.before, null);
          assert.equal(result.after.height >= 240, ref === fix);
        }
      } finally {
        server.stop(true);
      }
    }
    // The unit is a distinct change with both sides confirmed, never a visit.
    confirmed.add(id);
  }
  // Absence of any finding precludes a before/after decision. If that changes,
  // require attribution rather than crediting unrelated findings automatically.
  assert.equal(baselineSignals.size, 0, "Review baseline findings before scoring changes");
  assert.equal(confirmed.size, cases.length);
  console.log(JSON.stringify({ baseline: studioFix, viewport, baselineDecisions: baselineSignals.size, sizeDecisions: confirmed.size }));
} finally {
  try {
    await Promise.all([baseline?.close(), engine.close()]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
