import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const DIST_DIR = join(ROOT, "dist");
const TSC_BIN = join(ROOT, "node_modules", ".bin", "tsc");

// dist ships the committed KIKU_ELEMENTS_RUNTIME_SCRIPT literal, so refuse to build when it lags src/elements.ts.
const genRes = spawnSync(process.execPath, [join(ROOT, "scripts", "gen-elements-script.ts"), "--check"], { cwd: ROOT, stdio: "inherit" });
if (genRes.status !== 0) {
  process.exit(genRes.status ?? 1);
}

if (existsSync(DIST_DIR)) {
  rmSync(DIST_DIR, { recursive: true, force: true });
}

const tscRes = spawnSync(TSC_BIN, ["-p", join(ROOT, "tsconfig.build.json")], {
  cwd: ROOT,
  stdio: "inherit",
});
if (tscRes.status !== 0) {
  process.exit(tscRes.status ?? 1);
}

const cliPath = join(DIST_DIR, "cli.js");
if (!existsSync(cliPath)) {
  console.error("Build failed: dist/cli.js not generated");
  process.exit(1);
}

const cliHead = readFileSync(cliPath, "utf8").split("\n")[0] ?? "";
if (!cliHead.startsWith("#!/usr/bin/env node")) {
  console.error(`Expected dist/cli.js shebang #!/usr/bin/env node, got: ${cliHead}`);
  process.exit(1);
}
chmodSync(cliPath, 0o755);

const files = readdirSync(DIST_DIR);
let totalBytes = 0;
for (const f of files) {
  const full = join(DIST_DIR, f);
  totalBytes += statSync(full).size;
}

console.log(
  JSON.stringify(
    {
      built: true,
      outDir: "dist",
      fileCount: files.length,
      totalBytes,
      jsFiles: files.filter((f) => f.endsWith(".js")).length,
      dtsFiles: files.filter((f) => f.endsWith(".d.ts")).length,
    },
    null,
    2
  )
);
