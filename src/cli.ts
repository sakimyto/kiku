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
import { generateAiRules, writeAiRulesFiles, type AiRulesTarget } from "./ai-rules.ts";
import { analyzeProject, formatAnalyzePretty } from "./analyze.ts";
import { applyStaticFixes } from "./autofix.ts";
import { generateStandaloneBundle } from "./bundle.ts";
import { emitContractCss, transformSource } from "./compiler.ts";
import { formatCompactContract, parseContractBoundary } from "./contract.ts";
import { diffContracts, formatContractDiffPretty, loadContractFromPath } from "./contract-diff.ts";
import { runDoctor } from "./doctor.ts";
import { exportDtcgTokens } from "./dtcg.ts";
import {
  exportCssVariablesOnly,
  exportFigmaVariablesJson,
  exportTailwindV4ThemeCss,
  exportTypeScriptTokens,
} from "./exporters.ts";
import { formatFiles } from "./format-classes.ts";
import { importDesignTokens, type TokenImportFormat } from "./importer.ts";
import { generateAccessiblePalette } from "./palette.ts";
import {
  formatMultiRoutePretty,
  formatMultiRouteSarif,
  formatOraclePretty,
  formatOracleSarif,
  formatStaticPretty,
  formatStaticSarif,
  type OutputFormat,
} from "./formatters.ts";
import { liftSourceFiles } from "./lift.ts";
import { generatePlaygroundHtml } from "./playground.ts";
import { type KikuPresetName, scaffoldProject } from "./presets.ts";
import { generateAuditReportHtml } from "./report-html.ts";
import { generateContractJsonSchema, generateDtcgJsonSchema } from "./schema.ts";
import { runStaticCheck } from "./static-check.ts";
import { generateContractDts } from "./typegen.ts";
import type { CompileBackend } from "./types.ts";
import { watchKikuProject } from "./watch.ts";
import { KIKU_PACKAGE_NAME, KIKU_VERSION } from "./version.ts";

function getFlag(args: readonly string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

function hasFlag(args: readonly string[], name: string): boolean {
  return args.includes(name);
}

function verificationExitCode(passed: boolean, partial: boolean): number {
  if (!passed) return 1;
  return partial ? 3 : 0;
}

const VALUE_FLAGS = new Set([
  "--preset",
  "--design",
  "--theme",
  "--contract",
  "--tokens",
  "--format",
  "--out",
  "--backend",
  "--dts",
  "--manifest",
  "--viewports",
  "--storage-state",
  "--target",
  "--mode",
  "--block-mutations",
  "--url",
  "--title",
  "--kind",
  "--scope",
  "--routes",
  "--max-css-bytes",
  "--max-minified-css-bytes",
  "--max-gzip-bytes",
  "--min-adoption",
  "--max-unused-tokens",
  "--brand",
  "--name",
  "--from",
  "--out-dir",
  "--report-html",
]);

const AI_RULE_TARGETS = new Set(["agents", "claude", "cursor", "copilot", "all"]);

function getPositionals(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("-")) {
      if (VALUE_FLAGS.has(a)) i++;
      else if (a === "--ai" && args[i + 1] && AI_RULE_TARGETS.has(args[i + 1]!)) i++;
      continue;
    }
    out.push(a);
  }
  return out;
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
  const explicitContract = getFlag(args, "--contract");
  const tsContract = join(cwd, "kiku.contract.ts");
  const jsonContract = join(cwd, "kiku.contract.json");
  const contractPath =
    explicitContract ?? (existsSync(tsContract) ? tsContract : existsSync(jsonContract) ? jsonContract : tsContract);
  const tokensJsonPath = getFlag(args, "--tokens") ?? join(cwd, "tokens.json");
  return parseContractBoundary({
    designMdPath,
    themeCssPath,
    contractPath,
    tokensJsonPath,
  });
}

export async function runCli(argv: readonly string[]): Promise<number> {
  const cmd = argv[0];
  const rest = argv.slice(1);

  if (cmd === "--version" || cmd === "-v" || cmd === "version") {
    console.log(KIKU_VERSION);
    return 0;
  }

  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(
      [
        "kiku (規矩) - Contract-driven UI CSS compiler & live state oracle",
        "",
        "Commands:",
        "  kiku --version, -v, version               Print the installed version",
        "  kiku init [dir] [--preset] [--brand #hex] [--high-contrast] [--ci] [--mcp] [--ai] Generate contract, CI, MCP & AI rules",
        "  kiku palette <brandColor> [--high-contrast] [--format summary|css-vars|figma-variables|...] Generate AA/AAA OKLCH palette",
        "  kiku fmt [target] [--write] [--check]     Sort className & kiku() classes by 7-layer cascade order",
        "  kiku import <file> [--from auto|figma-variables|dtcg|css-vars|tailwind-v4|tailwind-config] [--out-dir dir] [--write] Import tokens to contract",
        "  kiku bundle [target] [--out-dir .kiku/bundle] [--tree-shake] [--typed-properties] [--scope] Build CDN-ready CSS/JS/SRI asset bundle",
        "  kiku context [--format compact|agents|claude|cursor|copilot] Print contract cheatsheet or AI rules",
        "  kiku doctor [target] [--strict]           Audit runtime, contract AA matrix, typegen & oracle",
        "  kiku analyze [target] [--format json|pretty] [--tree-shake] [--max-css-bytes N] [--max-gzip-bytes N] [--min-adoption N] [--max-unused-tokens N] Inspect adoption, coverage & CI budgets",
        "  kiku diff <before> <after> [--fail-on-breaking] Compare two contracts & catch contrast regressions",
        "  kiku typegen [--out .kiku/kiku.d.ts] [--no-jsx] Generate strict TS & JSX definitions from contract",
        "  kiku schema [--kind contract|dtcg] [--out] Emit JSON Schema (Draft 2020-12) for contracts/tokens",
        "  kiku export [--format dtcg|css|css-vars|figma-variables|json|tailwind-v4|ts] [--scope] [--typed-properties] Export tokens or CSS",
        "  kiku playground [--out .kiku/playground.html] Generate zero-server interactive playground",
        "  kiku check [target] [--fix] [--report-html path] Run static contextual/state contract checks",
        "  kiku compile [target] [--minify] [--tree-shake] [--typed-properties] [--scope] [--watch] Fold kiku() & emit 7-layer CSS",
        "  kiku lift [target] [--write]              Extract cva() and lift verbose classes to kiku()",
        "  kiku verify <url> [--routes /,/settings] [--report-html path] Run zero-test state-crawl runtime oracle",
        "  kiku audit [target] --url <url> [--report-html path] Run check + manifest handoff + verify end-to-end",
        "  kiku lsp                                  Start Language Server Protocol (stdio) for live diagnostics",
        "  kiku mcp                                  Start JSON-RPC stdio MCP server",
      ].join("\n")
    );
    return 0;
  }

  try {
    const cwd = process.cwd();

    if (cmd === "init") {
      const positionals = getPositionals(rest);
      const targetDirArg = positionals[0] ?? ".";
      const dir = resolve(targetDirArg);
      const presetArg = getFlag(rest, "--preset");
      if (
        presetArg &&
        presetArg !== "minimal" &&
        presetArg !== "editorial" &&
        presetArg !== "industrial"
      ) {
        console.error(
          `Unknown preset "${presetArg}". Expected one of: minimal, editorial, industrial`
        );
        return 2;
      }
      const preset = presetArg as KikuPresetName | undefined;
      const brand = getFlag(rest, "--brand");
      const highContrast = hasFlag(rest, "--high-contrast");
      const includeMcp = hasFlag(rest, "--mcp");
      const includeCi = hasFlag(rest, "--ci");
      const force = hasFlag(rest, "--force");

      let aiTarget: AiRulesTarget | "all" | undefined;
      if (hasFlag(rest, "--ai")) {
        const nextAfterAi = getFlag(rest, "--ai");
        if (nextAfterAi && AI_RULE_TARGETS.has(nextAfterAi)) {
          aiTarget = nextAfterAi as AiRulesTarget | "all";
        } else {
          aiTarget = "all";
        }
      }

      const scaffolded = scaffoldProject(dir, {
        preset,
        brand,
        highContrast,
        mcp: includeMcp,
        ci: includeCi,
        force,
      });

      const createdFiles = [...scaffolded.createdFiles];
      const skippedFiles = [...scaffolded.skippedFiles];

      if (aiTarget) {
        const loadedContract = await parseContractBoundary({
          designMdPath: existsSync(join(dir, "DESIGN.md")) ? join(dir, "DESIGN.md") : undefined,
          themeCssPath: existsSync(join(dir, "theme.css")) ? join(dir, "theme.css") : undefined,
          contractPath: scaffolded.contractPath,
        });
        const aiRes = writeAiRulesFiles(dir, loadedContract, aiTarget, { force });
        createdFiles.push(...aiRes.createdFiles);
        skippedFiles.push(...aiRes.skippedFiles);
      }

      console.log(
        JSON.stringify(
          {
            status: "initialized",
            contractPath: scaffolded.contractPath,
            createdFiles,
            skippedFiles,
            ...(preset ? { preset } : {}),
            ...(brand ? { brand } : {}),
            ...(aiTarget ? { ai: aiTarget } : {}),
            ...(includeMcp
              ? {
                  mcpConfig: {
                    mcpServers: {
                      kiku: { command: "npx", args: ["-p", KIKU_PACKAGE_NAME, "kiku", "mcp"] },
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

    if (cmd === "palette") {
      const brand = getPositionals(rest)[0] ?? getFlag(rest, "--brand");
      if (!brand) {
        console.error("Usage: kiku palette <brandColor> [--name Brand] [--high-contrast] [--format summary|contract-json|contract-ts|design-md|dtcg|css|css-vars|figma-variables|tailwind-v4|ts] [--out path]");
        return 2;
      }
      const name = getFlag(rest, "--name");
      const highContrast = hasFlag(rest, "--high-contrast");
      const fmt = getFlag(rest, "--format") ?? "summary";
      const outPath = getFlag(rest, "--out");
      const pal = generateAccessiblePalette({
        brand,
        name,
        includeHighContrast: highContrast,
      });

      let content: string;
      if (fmt === "contract-ts") {
        content = pal.contractTs;
      } else if (fmt === "design-md") {
        content = pal.designMd;
      } else if (fmt === "tailwind-v4") {
        content = pal.themeCss;
      } else if (fmt === "contract-json") {
        content = JSON.stringify(pal.contractInput, null, 2);
      } else if (
        fmt === "dtcg" ||
        fmt === "css" ||
        fmt === "css-vars" ||
        fmt === "figma-variables" ||
        fmt === "ts"
      ) {
        const compiled = await parseContractBoundary({ contractInput: pal.contractInput });
        if (fmt === "dtcg") content = JSON.stringify(exportDtcgTokens(compiled), null, 2);
        else if (fmt === "css") content = emitContractCss(compiled, { backend: "kiku-native" }).css;
        else if (fmt === "css-vars") content = exportCssVariablesOnly(compiled);
        else if (fmt === "figma-variables") content = JSON.stringify(exportFigmaVariablesJson(compiled), null, 2);
        else content = exportTypeScriptTokens(compiled);
      } else {
        content = JSON.stringify(
          {
            brandInput: pal.brandInput,
            name: pal.name,
            themes: pal.themes,
            surfaces: pal.surfaces,
            inks: pal.inks,
            borders: pal.borders,
            allContrastChecksPassed: pal.contrastChecks.every((c) => c.passed),
            contrastChecks: pal.contrastChecks,
          },
          null,
          2
        );
      }

      if (outPath) {
        const resolvedOut = resolve(outPath);
        mkdirSync(dirname(resolvedOut), { recursive: true });
        writeFileSync(resolvedOut, content);
        console.log(
          JSON.stringify(
            {
              generated: true,
              format: fmt,
              outPath: resolvedOut,
              bytes: Buffer.byteLength(content, "utf8"),
            },
            null,
            2
          )
        );
      } else {
        console.log(content);
      }
      return 0;
    }

    if (cmd === "fmt") {
      const target = getPositionals(rest)[0] ?? ".";
      const checkOnly = hasFlag(rest, "--check");
      const write = hasFlag(rest, "--write") && !checkOnly;
      const files = collectSourceFiles(target);
      const res = formatFiles({ files, cwd, write });
      console.log(JSON.stringify(res, null, 2));
      if (checkOnly && res.filesChanged > 0) return 1;
      return 0;
    }

    if (cmd === "import") {
      const inputPath = getPositionals(rest)[0];
      if (!inputPath) {
        console.error(
          "Usage: kiku import <file> [--from auto|figma-variables|dtcg|css-vars|tailwind-v4] [--out-dir <dir>] [--write]"
        );
        return 2;
      }
      const fromArg = (getFlag(rest, "--from") ?? "auto") as TokenImportFormat;
      if (
        fromArg !== "auto" &&
        fromArg !== "figma-variables" &&
        fromArg !== "dtcg" &&
        fromArg !== "css-vars" &&
        fromArg !== "tailwind-v4" &&
        fromArg !== "tailwind-config"
      ) {
        console.error(
          `Unknown import format "${fromArg}". Expected: auto, figma-variables, dtcg, css-vars, tailwind-v4, tailwind-config`
        );
        return 2;
      }
      const outDir = getFlag(rest, "--out-dir") ?? ".";
      const write = hasFlag(rest, "--write");
      const imported = await importDesignTokens({
        inputPath: resolve(inputPath),
        format: fromArg,
        outDir: resolve(outDir),
        write,
      });
      console.log(
        JSON.stringify(
          {
            imported: true,
            detectedFormat: imported.detectedFormat,
            contractHash: imported.compiled.contractHash,
            themes: imported.themes,
            surfacesCount: imported.surfacesCount,
            inksCount: imported.inksCount,
            bordersCount: imported.bordersCount,
            failingRolesCount: imported.matrixAudit.failingRoles.length,
            writtenFiles: imported.writtenFiles,
          },
          null,
          2
        )
      );
      return 0;
    }

    if (cmd === "bundle") {
      const targetArg = getPositionals(rest)[0];
      const outDir = resolve(getFlag(rest, "--out-dir") ?? join(cwd, ".kiku", "bundle"));
      const treeShake = hasFlag(rest, "--tree-shake");
      const emitTypedProperties = hasFlag(rest, "--typed-properties");
      const scope = getFlag(rest, "--scope");
      const contract = await loadContractFromFlags(rest, cwd);

      const usedSet = new Set<string>();
      const usedElementSet = new Set<string>();
      if (targetArg) {
        for (const filePath of collectSourceFiles(targetArg)) {
          const src = readFileSync(filePath, "utf8");
          const tr = transformSource(src, filePath, contract, { devInstrumentation: false, cwd });
          for (const u of tr.usedUtilities) usedSet.add(u);
          for (const el of tr.usedElements) usedElementSet.add(el);
        }
      }

      const bundled = generateStandaloneBundle({
        contract,
        usedUtilities: targetArg ? Array.from(usedSet) : undefined,
        usedElements: targetArg ? Array.from(usedElementSet) : undefined,
        scope,
        treeShake,
        emitTypedProperties,
        outDir,
        write: true,
      });

      console.log(
        JSON.stringify(
          {
            bundled: true,
            version: bundled.version,
            contractHash: bundled.contractHash,
            outDir,
            files: bundled.files.map((f) => ({
              filename: f.filename,
              bytes: f.bytes,
              gzipBytes: f.gzipBytes,
              integrity: f.integrity,
            })),
          },
          null,
          2
        )
      );
      return 0;
    }

    if (cmd === "doctor") {
      const strict = hasFlag(rest, "--strict");
      const targetDir = getPositionals(rest)[0] ?? getFlag(rest, "--target");
      const report = await runDoctor({
        cwd,
        designMdPath: getFlag(rest, "--design"),
        themeCssPath: getFlag(rest, "--theme"),
        contractPath: getFlag(rest, "--contract"),
        strict,
        targetDir,
      });
      console.log(JSON.stringify(report, null, 2));
      return report.healthy ? 0 : 1;
    }

    if (cmd === "context") {
      const fmt = getFlag(rest, "--format") ?? "compact";
      if (fmt !== "compact" && fmt !== "agents" && fmt !== "claude" && fmt !== "cursor" && fmt !== "copilot") {
        console.error(`Unknown context format "${fmt}". Expected: compact, agents, claude, cursor, copilot`);
        return 2;
      }
      const contract = await loadContractFromFlags(rest, cwd);
      if (fmt === "compact") {
        console.log(formatCompactContract(contract));
      } else {
        console.log(generateAiRules(contract, fmt));
      }
      return 0;
    }

    if (cmd === "diff") {
      const positionals = getPositionals(rest);
      const beforePath = positionals[0];
      const afterPath = positionals[1];
      if (!beforePath || !afterPath) {
        console.error("Usage: kiku diff <before> <after> [--format json|pretty] [--fail-on-breaking]");
        return 2;
      }
      const beforeContract = await loadContractFromPath(beforePath);
      const afterContract = await loadContractFromPath(afterPath);
      const report = diffContracts(beforeContract, afterContract);
      const fmt = getFlag(rest, "--format") ?? "json";
      if (fmt === "pretty") {
        console.log(formatContractDiffPretty(report));
      } else {
        console.log(JSON.stringify(report, null, 2));
      }
      if (hasFlag(rest, "--fail-on-breaking") && !report.compatible) {
        return 1;
      }
      return 0;
    }

    if (cmd === "analyze") {
      const positionals = getPositionals(rest);
      const target = positionals[0] ?? ".";
      const parseBudgetFlag = (flag: string): number | undefined => {
        const raw = getFlag(rest, flag);
        if (raw === undefined) return undefined;
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0) {
          throw new Error(`Invalid numeric value for ${flag}: "${raw}"`);
        }
        return n;
      };
      const maxCssBytes = parseBudgetFlag("--max-css-bytes");
      const maxMinifiedCssBytes = parseBudgetFlag("--max-minified-css-bytes");
      const maxGzipBytes = parseBudgetFlag("--max-gzip-bytes");
      const minAdoptionPct = parseBudgetFlag("--min-adoption");
      const maxUnusedTokens = parseBudgetFlag("--max-unused-tokens");
      const treeShake = hasFlag(rest, "--tree-shake");
      const hasBudgets =
        maxCssBytes !== undefined ||
        maxMinifiedCssBytes !== undefined ||
        maxGzipBytes !== undefined ||
        minAdoptionPct !== undefined ||
        maxUnusedTokens !== undefined;

      const contract = await loadContractFromFlags(rest, cwd);
      const files = collectSourceFiles(target);
      const report = analyzeProject({
        contract,
        files,
        cwd,
        treeShake,
        ...(hasBudgets
          ? {
              budgets: {
                maxCssBytes,
                maxMinifiedCssBytes,
                maxGzipBytes,
                minAdoptionPct,
                maxUnusedTokens,
              },
            }
          : {}),
      });
      const fmt = getFlag(rest, "--format") ?? "json";
      if (fmt === "pretty") {
        console.log(formatAnalyzePretty(report));
      } else {
        console.log(JSON.stringify(report, null, 2));
      }
      return report.budgets && !report.budgets.passed ? 1 : 0;
    }

    if (cmd === "schema") {
      const kind = getFlag(rest, "--kind") ?? "contract";
      if (kind !== "contract" && kind !== "dtcg") {
        console.error(`Unknown schema kind "${kind}". Expected: contract, dtcg`);
        return 2;
      }
      const schemaObj =
        kind === "dtcg" ? generateDtcgJsonSchema() : generateContractJsonSchema();
      const content = JSON.stringify(schemaObj, null, 2);
      const outPath = getFlag(rest, "--out");
      if (outPath) {
        const resolvedOut = resolve(outPath);
        mkdirSync(dirname(resolvedOut), { recursive: true });
        writeFileSync(resolvedOut, content);
        console.log(
          JSON.stringify(
            {
              generated: true,
              kind,
              outPath: resolvedOut,
              bytes: Buffer.byteLength(content, "utf8"),
            },
            null,
            2
          )
        );
      } else {
        console.log(content);
      }
      return 0;
    }

    if (cmd === "export") {
      const contract = await loadContractFromFlags(rest, cwd);
      const format = getFlag(rest, "--format") ?? "dtcg";
      const outPath = getFlag(rest, "--out");
      const minify = hasFlag(rest, "--minify");
      const scope = getFlag(rest, "--scope");
      const emitTypedProperties = hasFlag(rest, "--typed-properties");

      let content: string;
      if (format === "css") {
        content = emitContractCss(contract, {
          backend: "kiku-native",
          minify,
          scope,
          emitTypedProperties,
        }).css;
      } else if (format === "css-vars") {
        content = exportCssVariablesOnly(contract);
      } else if (format === "figma-variables") {
        content = JSON.stringify(exportFigmaVariablesJson(contract), null, 2);
      } else if (format === "json") {
        content = JSON.stringify(contract, null, 2);
      } else if (format === "tailwind-v4") {
        content = exportTailwindV4ThemeCss(contract);
      } else if (format === "ts") {
        content = exportTypeScriptTokens(contract);
      } else {
        content = JSON.stringify(exportDtcgTokens(contract), null, 2);
      }

      if (outPath) {
        const resolvedOut = resolve(outPath);
        mkdirSync(dirname(resolvedOut), { recursive: true });
        writeFileSync(resolvedOut, content);
        console.log(
          JSON.stringify(
            {
              exported: true,
              format,
              outPath: resolvedOut,
              bytes: Buffer.byteLength(content, "utf8"),
            },
            null,
            2
          )
        );
      } else {
        console.log(content);
      }
      return 0;
    }

    if (cmd === "playground") {
      const contract = await loadContractFromFlags(rest, cwd);
      const outPath = resolve(getFlag(rest, "--out") ?? join(cwd, ".kiku", "playground.html"));
      const generated = generatePlaygroundHtml(contract, { title: getFlag(rest, "--title") });
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, generated.html);
      console.log(
        JSON.stringify(
          {
            generated: true,
            outPath,
            cssBytes: generated.cssBytes,
            matrixRows: generated.matrixRows,
            themes: generated.themes,
          },
          null,
          2
        )
      );
      return 0;
    }

    if (cmd === "typegen") {
      const contract = await loadContractFromFlags(rest, cwd);
      const outPath = resolve(getFlag(rest, "--out") ?? join(cwd, ".kiku", "kiku.d.ts"));
      const includeCustomElements = !hasFlag(rest, "--no-jsx");
      const dts = generateContractDts(contract, { includeCustomElements });
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, dts);
      console.log(
        JSON.stringify(
          {
            generated: true,
            outPath,
            contractHash: contract.contractHash,
            roles: Object.keys(contract.roles),
            includeCustomElements,
            bytes: Buffer.byteLength(dts, "utf8"),
          },
          null,
          2
        )
      );
      return 0;
    }

    if (cmd === "compile") {
      const target = getPositionals(rest)[0] ?? ".";
      const backendArg = getFlag(rest, "--backend");
      const backend: CompileBackend =
        backendArg === "kiku-native" ? "kiku-native" : "tailwind-v4";
      const outCssPath = getFlag(rest, "--out");
      const devInstrumentation = hasFlag(rest, "--dev");
      const minify = hasFlag(rest, "--minify");
      const treeShake = hasFlag(rest, "--tree-shake");
      const emitTypedProperties = hasFlag(rest, "--typed-properties");
      const scope = getFlag(rest, "--scope");
      const watchMode = hasFlag(rest, "--watch");

      if (watchMode) {
        const controller = await watchKikuProject({
          targetDir: target,
          cwd,
          designMdPath: getFlag(rest, "--design"),
          themeCssPath: getFlag(rest, "--theme"),
          contractPath: getFlag(rest, "--contract"),
          backend,
          outCssPath: outCssPath ?? join(cwd, ".kiku", "kiku.css"),
          outDtsPath: getFlag(rest, "--dts"),
          minify,
          scope,
          treeShake,
          onRebuild(res) {
            console.log(JSON.stringify({ event: "rebuilt", ...res }));
          },
        });
        console.log(JSON.stringify({ event: "watching", ...controller.initial }));
        await new Promise<void>((resPromise) => {
          const shutdown = () => {
            controller.stop();
            resPromise();
          };
          process.once("SIGINT", shutdown);
          process.once("SIGTERM", shutdown);
        });
        return 0;
      }

      const contract = await loadContractFromFlags(rest, cwd);
      const files = collectSourceFiles(target);
      const usedSet = new Set<string>();
      const usedElementSet = new Set<string>();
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
        for (const el of tr.usedElements) usedElementSet.add(el);
      }

      const emitted = emitContractCss(contract, {
        backend,
        usedUtilities: Array.from(usedSet),
        usedElements: Array.from(usedElementSet),
        minify,
        scope,
        treeShake,
        emitTypedProperties,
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
            treeShaken: emitted.treeShaken,
            filesTransformed: files.length,
            staticFolds,
            dynamicLookups,
            instrumentedElements,
            cssBytes: emitted.bytes,
            cssGzipBytes: emitted.gzipBytes,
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
      const target = getPositionals(rest)[0] ?? ".";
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
      const target = getPositionals(rest)[0] ?? ".";
      const manifestPath = getFlag(rest, "--manifest") ?? join(cwd, ".kiku", "manifest.json");
      const acceptBaseline = hasFlag(rest, "--accept-baseline");
      const format = parseOutputFormat(rest);
      const fixWrite = hasFlag(rest, "--fix");
      const fixDryRun = hasFlag(rest, "--fix-dry-run");
      const reportHtmlPath = getFlag(rest, "--report-html");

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

      if (reportHtmlPath) {
        const resolvedReport = resolve(reportHtmlPath);
        const rendered = generateAuditReportHtml({ contract, staticReport: result });
        mkdirSync(dirname(resolvedReport), { recursive: true });
        writeFileSync(resolvedReport, rendered.html);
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
      const url = getPositionals(rest)[0];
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
      const routesArg = getFlag(rest, "--routes");
      const reportHtmlPath = getFlag(rest, "--report-html");
      const format = parseOutputFormat(rest);

      const { KikuOracleEngine } = await import("./oracle.ts");
      const engine = new KikuOracleEngine();
      try {
        if (routesArg !== undefined) {
          const routes = routesArg
            .split(",")
            .map((r) => r.trim())
            .filter(Boolean);
          const report = await engine.verifyRoutes(url, routes, {
            viewports: viewportsArg ? viewportsArg.split(",") : undefined,
            manifestPath,
            storageStatePath,
            targetSelector,
            mode,
            blockMutations,
            acceptBaseline,
          });
          if (reportHtmlPath) {
            const resolvedReport = resolve(reportHtmlPath);
            const rendered = generateAuditReportHtml({ multiRouteReport: report });
            mkdirSync(dirname(resolvedReport), { recursive: true });
            writeFileSync(resolvedReport, rendered.html);
          }
          if (format === "pretty") {
            console.log(formatMultiRoutePretty(report));
          } else if (format === "sarif") {
            console.log(formatMultiRouteSarif(report));
          } else {
            console.log(JSON.stringify(report, null, 2));
          }
          return verificationExitCode(report.summary.passed, report.routes.some(entry => entry.report.partial));
        }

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
        if (reportHtmlPath) {
          const resolvedReport = resolve(reportHtmlPath);
          const rendered = generateAuditReportHtml({ runtimeReport: report });
          mkdirSync(dirname(resolvedReport), { recursive: true });
          writeFileSync(resolvedReport, rendered.html);
        }
        if (format === "pretty") {
          console.log(formatOraclePretty(report));
        } else if (format === "sarif") {
          console.log(formatOracleSarif(report));
        } else {
          console.log(JSON.stringify(report, null, 2));
        }
        return verificationExitCode(report.summary.passed, report.partial);
      } finally {
        await engine.close();
      }
    }

    if (cmd === "audit") {
      const target = getPositionals(rest)[0] ?? ".";
      const url = getFlag(rest, "--url");
      if (!url) {
        console.error("Missing required --url <url> flag for audit");
        return 2;
      }
      const manifestPath = getFlag(rest, "--manifest") ?? join(cwd, ".kiku", "manifest.json");
      const viewportsArg = getFlag(rest, "--viewports");
      const storageStatePath = getFlag(rest, "--storage-state");
      const acceptBaseline = hasFlag(rest, "--accept-baseline");
      const reportHtmlPath = getFlag(rest, "--report-html");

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
        if (reportHtmlPath) {
          const resolvedReport = resolve(reportHtmlPath);
          const rendered = generateAuditReportHtml({
            contract,
            staticReport: staticResult,
            runtimeReport,
          });
          mkdirSync(dirname(resolvedReport), { recursive: true });
          writeFileSync(resolvedReport, rendered.html);
        }
        const passed = staticResult.passed && runtimeReport.summary.passed;
        console.log(
          JSON.stringify(
            {
              passed: passed && !runtimeReport.partial,
              static: staticResult,
              runtime: runtimeReport,
            },
            null,
            2
          )
        );
        return verificationExitCode(passed, runtimeReport.partial);
      } finally {
        await engine.close();
      }
    }

    if (cmd === "lsp") {
      const { startLspStdioServer } = await import("./lsp.ts");
      await startLspStdioServer({
        cwd,
        designMdPath: getFlag(rest, "--design"),
        themeCssPath: getFlag(rest, "--theme"),
        contractPath: getFlag(rest, "--contract"),
        tokensJsonPath: getFlag(rest, "--tokens"),
      });
      return 0;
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
