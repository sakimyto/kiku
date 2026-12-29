// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { actionSummary, skippedTouchSummary } from "./action-summary.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const input = (name, fallback = "") => process.env["INPUT_" + name] || fallback;
const cwd = resolve(input("WORKING_DIRECTORY", "."));
const mode = input("MODE", "check");
const live = mode === "verify" || mode === "audit";

function choice(name, fallback, choices) {
  const value = input(name, fallback);
  if (!choices.includes(value)) throw new Error(name + " must be one of " + choices.join(", "));
  return value;
}

function playwright(cli) {
  try { return join(dirname(createRequire(cli).resolve("playwright-core/package.json")), "cli.js"); }
  catch { return undefined; }
}

// npm.cmd requires a shell on Windows. Start npm's JS entry point with Node instead.
function npmCli() {
  const dirs = [dirname(process.execPath), ...(process.env.PATH ?? "").split(delimiter)];
  for (const dir of dirs) {
    for (const path of [join(dir, "node_modules/npm/bin/npm-cli.js"), join(dir, "../lib/node_modules/npm/bin/npm-cli.js"), join(dir, "npm")]) {
      if (existsSync(path) && realpathSync(path).endsWith("npm-cli.js")) return realpathSync(path);
    }
  }
  throw new Error("Cannot locate npm-cli.js");
}

function matchesPackageVersion(cliPath) {
  const pkgFile = join(dirname(dirname(cliPath)), "package.json");
  if (!existsSync(pkgFile)) return false;
  try {
    const meta = JSON.parse(readFileSync(pkgFile, "utf8"));
    return meta.name === pkg.name && meta.version === pkg.version;
  } catch {
    return false;
  }
}

function resolveCli(needBrowser) {
  const localPkg = join(cwd, "package.json");
  const candidates = [join(root, "dist/cli.js"), join(cwd, "node_modules/@sakimyto/kiku/dist/cli.js")];
  if (existsSync(localPkg) && JSON.parse(readFileSync(localPkg, "utf8")).name === pkg.name) {
    candidates.unshift(join(cwd, "dist/cli.js"));
  }
  const existing = candidates.find(cli => existsSync(cli) && matchesPackageVersion(cli) && (!needBrowser || playwright(cli)));
  if (existing) return existing;

  // Ask npm exec to provision the tagged version. Only fixed commands and package
  // metadata reach npm. Consumer arguments go directly to the resolved JS file.
  const temp = mkdtempSync(join(tmpdir(), "kiku-action-"));
  try {
    writeFileSync(join(temp, "locate.cjs"), `
      const fs = require("node:fs"), path = require("node:path");
      const cli = process.env.PATH.split(path.delimiter)
        .map(dir => path.resolve(dir, "../@sakimyto/kiku/dist/cli.js")).find(fs.existsSync);
      if (!cli) throw Error("Cannot locate the provisioned kiku CLI");
      process.stdout.write(cli);
    `);
    const args = ["exec", "--yes", "--package=" + pkg.name + "@" + pkg.version];
    if (needBrowser) args.push("--package=playwright-core@" + pkg.peerDependencies["playwright-core"]);
    return execFileSync(process.execPath, [npmCli(), ...args, "--", "node", "locate.cjs"], {
      cwd: temp, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"],
    }).trim();
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

let reviewSummary = "";
const outputs = { passed: false, errors: 0, warnings: 0, "sarif-file": "", "report-html": "" };
try {
  choice("MODE", "check", ["check", "verify", "audit"]);
  const browser = choice("BROWSER", "chromium", ["chromium", "firefox", "webkit"]);
  const install = choice("INSTALL_BROWSER", "auto", ["auto", "true", "false"]);
  const crawl = choice("CRAWL", "false", ["true", "false"]) === "true";
  const emulateIphone = choice("EMULATE_IPHONE", "false", ["true", "false"]) === "true";
  if (emulateIphone && (mode !== "verify" || browser !== "chromium" || crawl || input("ROUTES"))) {
    throw new Error("emulate-iphone requires verify with Chromium and no crawl or routes");
  }
  const target = input("TARGET", ".");
  const url = input("URL");
  if (live && !/^https?:\/\//i.test(url)) throw new Error("Live checks require an HTTP(S) url");
  const args = [mode, mode === "verify" ? url : resolve(cwd, target), "--format=sarif"];
  const before = input("BEFORE_URL");
  const recording = input("COMPARE_ACTIONS");
  const viewports = input("VIEWPORTS");
  if ((before || recording || viewports) && mode !== "verify") throw new Error("Action comparison and viewports require verify");
  if (before && recording) throw new Error("Choose either before-url or compare-actions");
  if (emulateIphone) args.push("--emulate-iphone");
  if (before) args.push("--before-url=" + before);
  if (recording) args.push("--compare-actions=" + recording);
  if (viewports) args.push("--viewports=" + viewports);
  if (mode === "audit") args.push("--url=" + url);
  if (mode === "verify" && target !== ".") args.push("--target=" + target);
  if (input("ROUTES")) {
    if (mode === "verify") args.push("--routes=" + input("ROUTES"));
    if (mode === "audit") throw new Error("routes is supported by verify only");
  }
  const maxRoutes = input("MAX_ROUTES");
  const blockMutations = choice("BLOCK_MUTATIONS", "", ["", "probe-only", "always"]);
  if (crawl && !live) throw new Error("crawl requires verify or audit");
  if (maxRoutes && (!crawl || !/^[1-9]\d*$/.test(maxRoutes))) {
    throw new Error("max-routes requires crawl and a positive integer");
  }
  if (blockMutations && mode !== "verify") throw new Error("block-mutations requires verify");
  if (crawl) args.push("--crawl");
  if (maxRoutes) args.push("--max-routes=" + maxRoutes);
  if (blockMutations) args.push("--block-mutations=" + blockMutations);
  if (live) {
    args.push("--browser=" + browser, "--budget=" + input("BUDGET", "5000"));
    if (choice("ALLOW_REDIRECTS", "false", ["true", "false"]) === "true") args.push("--allow-redirects");
  }
  if (mode !== "verify" && choice("STRICT_POLICY", "false", ["true", "false"]) === "true") args.push("--strict-policy");
  const html = input("REPORT_HTML") && resolve(cwd, input("REPORT_HTML"));
  const sarif = resolve(cwd, input("SARIF_FILE", "kiku-results.sarif"));
  if ([html, sarif].some(path => /[\r\n]/.test(path))) throw new Error("Report paths must fit on one line");
  if (recording) {
    const baseline = statSync(resolve(cwd, recording));
    const output = statSync(sarif, { throwIfNoEntry: false });
    if (baseline.dev === output?.dev && baseline.ino === output.ino) throw new Error("Keep the recording separate from SARIF");
  }
  if (html === sarif) throw new Error("HTML and SARIF reports need separate paths");
  if (html) args.push("--report-html=" + html);

  const installBrowser = install === "true" || (install === "auto" && live);
  const cli = resolveCli(live || installBrowser);
  if (installBrowser) execFileSync(process.execPath, [playwright(cli), "install", browser], { cwd, stdio: "inherit" });
  let output;
  let status = 0;
  try {
    output = execFileSync(process.execPath, [cli, ...args], {
      cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"],
    });
  } catch (error) {
    if (!Number.isInteger(error.status)) throw error;
    status = error.status;
    output = error.stdout;
  }
  process.exitCode = status;
  const report = JSON.parse(output);
  const properties = report.runs[0]?.properties;
  if (before || recording) {
    const review = properties?.actionReview;
    reviewSummary = actionSummary(review, properties);
    if (review.status === "incomplete" && !status) process.exitCode = status = 3;
  } else if (emulateIphone) {
    reviewSummary = skippedTouchSummary(properties);
  }
  for (const run of report.runs) {
    for (const result of run.results ?? []) {
      if (result.level === "error") outputs.errors++;
      if (result.level === "warning") outputs.warnings++;
    }
  }
  mkdirSync(dirname(sarif), { recursive: true });
  writeFileSync(sarif, output);
  Object.assign(outputs, { passed: status === 0, "sarif-file": sarif, "report-html": html });
} catch (error) {
  console.error("Kiku action:", error.message);
  process.exitCode ||= 2;
} finally {
  const summary = `### Kiku ${outputs.passed ? "passed" : "failed"}\n\n${outputs.errors} errors, ${outputs.warnings} warnings.\n`;
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + reviewSummary);
  if (process.env.GITHUB_OUTPUT) {
    for (const [key, value] of Object.entries(outputs)) appendFileSync(process.env.GITHUB_OUTPUT, key + "=" + value + "\n");
  }
  console.log(summary);
}
