#!/usr/bin/env bun
import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseContractBoundary } from "./contract.ts";
import { startMcpStdioServer } from "./mcp.ts";
import { KikuOracleEngine } from "./oracle.ts";
import { runStaticCheck } from "./static-check.ts";

function getFlag(args: readonly string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

function hasFlag(args: readonly string[], name: string): boolean {
  return args.includes(name);
}

function collectSourceFiles(target: string): string[] {
  const abs = resolve(target);
  if (!existsSync(abs)) return [];
  const st = statSync(abs);
  if (st.isFile()) return [abs];
  const results: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (entry === "node_modules" || entry.startsWith(".")) continue;
      const full = join(dir, entry);
      const est = statSync(full);
      if (est.isDirectory()) walk(full);
      else if (/\.(tsx|jsx)$/.test(entry)) results.push(full);
    }
  };
  walk(abs);
  return results;
}

export async function runCli(argv: readonly string[]): Promise<number> {
  const cmd = argv[0];
  const rest = argv.slice(1);

  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(
      [
        "kiku (規矩) - Contract-driven UI compiler & live state verifier",
        "",
        "Commands:",
        "  kiku init [dir]             Generate starter kiku.contract.ts",
        "  kiku check [target]         Run static contextual/state contract checks",
        "  kiku verify <url>           Run zero-test state-crawl runtime oracle",
        "  kiku mcp                    Start JSON-RPC stdio MCP server",
      ].join("\n")
    );
    return 0;
  }

  try {
    if (cmd === "init") {
      const dir = resolve(rest[0] ?? ".");
      const outPath = join(dir, "kiku.contract.ts");
      if (!existsSync(outPath)) {
        writeFileSync(
          outPath,
          [
            'import { defineContract } from "kiku";',
            "",
            "export default defineContract({",
            '  layers: ["base", "sticky", "popover", "backdrop", "modal", "toast"],',
            '  motion: { reducedMotion: "instant" },',
            "});",
            "",
          ].join("\n")
        );
      }
      console.log(JSON.stringify({ status: "initialized", contractPath: outPath }));
      return 0;
    }

    if (cmd === "check") {
      const target = rest.find((a) => !a.startsWith("-")) ?? ".";
      const cwd = process.cwd();
      const designMdPath = getFlag(rest, "--design") ?? join(cwd, "DESIGN.md");
      const themeCssPath = getFlag(rest, "--theme");
      const contractPath = getFlag(rest, "--contract") ?? join(cwd, "kiku.contract.ts");
      const manifestPath = getFlag(rest, "--manifest") ?? join(cwd, ".kiku", "manifest.json");
      const acceptBaseline = hasFlag(rest, "--accept-baseline");

      const contract = await parseContractBoundary({
        designMdPath,
        themeCssPath,
        contractPath,
      });
      const files = collectSourceFiles(target);
      const result = runStaticCheck({
        contract,
        files,
        cwd,
        manifestPath,
        acceptBaseline,
      });

      console.log(JSON.stringify(result, null, 2));
      return result.passed ? 0 : 1;
    }

    if (cmd === "verify") {
      const url = rest.find((a) => !a.startsWith("-"));
      if (!url) {
        console.error("Missing required <url> argument");
        return 2;
      }
      const viewportsArg = getFlag(rest, "--viewports");
      const manifestPath = getFlag(rest, "--manifest");
      const storageStatePath = getFlag(rest, "--storage-state");
      const targetSelector = getFlag(rest, "--target");
      const mode = getFlag(rest, "--mode") === "component" ? "component" : "route";
      const blockMutations =
        getFlag(rest, "--block-mutations") === "always" ? "always" : "probe-only";
      const acceptBaseline = hasFlag(rest, "--accept-baseline");

      const engine = new KikuOracleEngine();
      try {
        const report = await engine.verify({
          url,
          viewports: viewportsArg ? viewportsArg.split(",") : undefined,
          manifestPath,
          storageStatePath,
          targetSelector,
          mode,
          blockMutations,
          acceptBaseline,
        });
        console.log(JSON.stringify(report, null, 2));
        return report.summary.passed ? 0 : 1;
      } finally {
        await engine.close();
      }
    }

    if (cmd === "mcp") {
      await startMcpStdioServer();
      return 0;
    }

    console.error(`Unknown command: ${cmd}`);
    return 2;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 2;
  }
}

if (import.meta.main) {
  const code = await runCli(process.argv.slice(2));
  process.exit(code);
}
