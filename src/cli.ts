#!/usr/bin/env node
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { applyStaticFixes } from "./autofix.ts";
import { emitContractCss, transformSource } from "./compiler.ts";
import { formatCompactContract, parseContractBoundary } from "./contract.ts";
import {
  formatOraclePretty,
  formatOracleSarif,
  formatStaticPretty,
  formatStaticSarif,
  type OutputFormat,
} from "./formatters.ts";
import { liftSourceFiles } from "./lift.ts";
import { runStaticCheck } from "./static-check.ts";
import { generateContractDts } from "./typegen.ts";
import type { CompileBackend } from "./types.ts";

function getFlag(args: readonly string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

function hasFlag(args: readonly string[], name: string): boolean {
  return args.includes(name);
}

function parseOutputFormat(args: readonly string[]): OutputFormat {
  const f = getFlag(args, "--format");
  if (f === "pretty" || f === "sarif") return f;
  return "json";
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
      else if (/\.(tsx|jsx|html|htm|astro|svelte|vue)$/i.test(entry)) results.push(full);
    }
  };
  walk(abs);
  return results;
}

async function loadContractFromFlags(args: readonly string[], cwd: string) {
  const designMdPath = getFlag(args, "--design") ?? join(cwd, "DESIGN.md");
  const themeCssPath = getFlag(args, "--theme") ?? join(cwd, "theme.css");
  const contractPath = getFlag(args, "--contract") ?? join(cwd, "kiku.contract.ts");
  return parseContractBoundary({
    designMdPath,
    themeCssPath,
    contractPath,
  });
}

export async function runCli(argv: readonly string[]): Promise<number> {
  const cmd = argv[0];
  const rest = argv.slice(1);

  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(
      [
        "kiku (規矩) - Contract-driven UI CSS compiler & live state oracle",
        "",
        "Commands:",
        "  kiku init [dir] [--mcp]           Generate kiku.contract.ts (and MCP snippet)",
        "  kiku context                      Print compact <=300-token contract cheatsheet",
        "  kiku typegen [--out .kiku/kiku.d.ts] Generate strict TS definitions from contract",
        "  kiku check [target] [--fix]       Run static contextual/state contract checks",
        "  kiku compile [target] [--minify]  Fold kiku() calls and emit 7-layer CSS",
        "  kiku lift [target] [--write]      Extract cva() and lift verbose classes to kiku()",
        "  kiku verify <url>                 Run zero-test state-crawl runtime oracle",
        "  kiku audit [target] --url <url>   Run check + manifest handoff + verify end-to-end",
        "  kiku mcp                          Start JSON-RPC stdio MCP server",
      ].join("\n")
    );
    return 0;
  }

  try {
    const cwd = process.cwd();

    if (cmd === "init") {
      const targetDirArg = rest.find((a) => !a.startsWith("-")) ?? ".";
      const dir = resolve(targetDirArg);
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
      const includeMcp = hasFlag(rest, "--mcp");
      console.log(
        JSON.stringify(
          {
            status: "initialized",
            contractPath: outPath,
            ...(includeMcp
              ? {
                  mcpConfig: {
                    mcpServers: {
                      kiku: { command: "npx", args: ["kiku", "mcp"] },
                    },
                  },
                }
              : {}),
          },
          null,
          2
        )
      );
      return 0;
    }

    if (cmd === "context") {
      const contract = await loadContractFromFlags(rest, cwd);
      console.log(formatCompactContract(contract));
      return 0;
    }

    if (cmd === "typegen") {
      const contract = await loadContractFromFlags(rest, cwd);
      const outPath = resolve(getFlag(rest, "--out") ?? join(cwd, ".kiku", "kiku.d.ts"));
      const dts = generateContractDts(contract);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, dts);
      console.log(
        JSON.stringify(
          {
            generated: true,
            outPath,
            contractHash: contract.contractHash,
            roles: Object.keys(contract.roles),
            bytes: Buffer.byteLength(dts, "utf8"),
          },
          null,
          2
        )
      );
      return 0;
    }

    if (cmd === "compile") {
      const target = rest.find((a) => !a.startsWith("-")) ?? ".";
      const backendArg = getFlag(rest, "--backend");
      const backend: CompileBackend =
        backendArg === "kiku-native" ? "kiku-native" : "tailwind-v4";
      const outCssPath = getFlag(rest, "--out");
      const devInstrumentation = hasFlag(rest, "--dev");
      const minify = hasFlag(rest, "--minify");

      const contract = await loadContractFromFlags(rest, cwd);
      const files = collectSourceFiles(target);
      const usedSet = new Set<string>();
      let staticFolds = 0;
      let dynamicLookups = 0;
      let instrumentedElements = 0;

      for (const filePath of files) {
        const src = readFileSync(filePath, "utf8");
        const tr = transformSource(src, filePath, contract, { devInstrumentation, cwd });
        staticFolds += tr.staticFolds;
        dynamicLookups += tr.dynamicLookups;
        instrumentedElements += tr.instrumentedElements;
        for (const u of tr.usedUtilities) usedSet.add(u);
      }

      const emitted = emitContractCss(contract, {
        backend,
        usedUtilities: Array.from(usedSet),
        minify,
      });

      if (outCssPath) {
        mkdirSync(dirname(resolve(outCssPath)), { recursive: true });
        writeFileSync(resolve(outCssPath), emitted.css);
      }

      console.log(
        JSON.stringify(
          {
            backend: emitted.backend,
            minify,
            filesTransformed: files.length,
            staticFolds,
            dynamicLookups,
            instrumentedElements,
            cssBytes: emitted.bytes,
            emittedRoleRules: emitted.emittedRoleRules,
            emittedLayoutRules: emitted.emittedLayoutRules,
            ...(outCssPath ? { outPath: resolve(outCssPath) } : {}),
          },
          null,
          2
        )
      );
      return 0;
    }

    if (cmd === "lift") {
      const target = rest.find((a) => !a.startsWith("-")) ?? ".";
      const write = hasFlag(rest, "--write");
      const contract = await loadContractFromFlags(rest, cwd);
      const files = collectSourceFiles(target);
      const result = liftSourceFiles({
        files,
        contract,
        cwd,
        write,
      });
      console.log(JSON.stringify(result, null, 2));
      return 0;
    }

    if (cmd === "check") {
      const target = rest.find((a) => !a.startsWith("-")) ?? ".";
      const manifestPath = getFlag(rest, "--manifest") ?? join(cwd, ".kiku", "manifest.json");
      const acceptBaseline = hasFlag(rest, "--accept-baseline");
      const format = parseOutputFormat(rest);
      const fixWrite = hasFlag(rest, "--fix");
      const fixDryRun = hasFlag(rest, "--fix-dry-run");

      const contract = await loadContractFromFlags(rest, cwd);
      const files = collectSourceFiles(target);
      let result = runStaticCheck({
        contract,
        files,
        cwd,
        manifestPath,
        acceptBaseline,
      });

      let fixResult: ReturnType<typeof applyStaticFixes> | undefined;
      if (fixWrite || fixDryRun) {
        fixResult = applyStaticFixes({
          files,
          diagnostics: result.diagnostics,
          contract,
          cwd,
          write: fixWrite,
        });
        if (fixWrite && fixResult.fixesApplied > 0) {
          result = runStaticCheck({
            contract,
            files,
            cwd,
            manifestPath,
            acceptBaseline,
          });
        }
      }

      if (format === "pretty") {
        console.log(formatStaticPretty(result));
      } else if (format === "sarif") {
        console.log(formatStaticSarif(result));
      } else {
        console.log(
          JSON.stringify(
            fixResult ? { ...result, autofix: fixResult } : result,
            null,
            2
          )
        );
      }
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
      const format = parseOutputFormat(rest);

      const { KikuOracleEngine } = await import("./oracle.ts");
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
        if (format === "pretty") {
          console.log(formatOraclePretty(report));
        } else if (format === "sarif") {
          console.log(formatOracleSarif(report));
        } else {
          console.log(JSON.stringify(report, null, 2));
        }
        return report.summary.passed ? 0 : 1;
      } finally {
        await engine.close();
      }
    }

    if (cmd === "audit") {
      const target = rest.find((a) => !a.startsWith("-")) ?? ".";
      const url = getFlag(rest, "--url");
      if (!url) {
        console.error("Missing required --url <url> flag for audit");
        return 2;
      }
      const manifestPath = getFlag(rest, "--manifest") ?? join(cwd, ".kiku", "manifest.json");
      const viewportsArg = getFlag(rest, "--viewports");
      const storageStatePath = getFlag(rest, "--storage-state");
      const acceptBaseline = hasFlag(rest, "--accept-baseline");

      const contract = await loadContractFromFlags(rest, cwd);
      const files = collectSourceFiles(target);
      const staticResult = runStaticCheck({
        contract,
        files,
        cwd,
        manifestPath,
        acceptBaseline,
      });

      const { KikuOracleEngine } = await import("./oracle.ts");
      const engine = new KikuOracleEngine();
      try {
        const runtimeReport = await engine.verify({
          url,
          viewports: viewportsArg ? viewportsArg.split(",") : undefined,
          manifestPath,
          contract,
          storageStatePath,
          acceptBaseline,
        });
        const passed = staticResult.passed && runtimeReport.summary.passed;
        console.log(
          JSON.stringify(
            {
              passed,
              static: staticResult,
              runtime: runtimeReport,
            },
            null,
            2
          )
        );
        return passed ? 0 : 1;
      } finally {
        await engine.close();
      }
    }

    if (cmd === "mcp") {
      const { startMcpStdioServer } = await import("./mcp.ts");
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

const isDirectRun = (() => {
  if ((import.meta as { main?: boolean }).main) return true;
  const arg1 = process.argv[1];
  if (!arg1) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(arg1));
  } catch {
    return fileURLToPath(import.meta.url) === resolve(arg1);
  }
})();

if (isDirectRun) {
  const code = await runCli(process.argv.slice(2));
  process.exit(code);
}
