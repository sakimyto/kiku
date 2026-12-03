#!/usr/bin/env node
import { collectSources, isSourceDirectory } from "./source-walker.ts";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generateAiRules, writeAiRulesFiles, type AiRulesTarget } from "./ai-rules.ts";
import { analyzeProject, formatAnalyzePretty } from "./analyze.ts";
import { applyStaticFixes } from "./autofix.ts";
import { generateStandaloneBundle } from "./bundle.ts";
import { analyzeNativeReadiness, collectNativeModuleFiles, compileSourceFiles, emitContractCss, parseNativeTheme, transformSource } from "./compiler.ts";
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
import { compareCssParity, generateParityReportHtml } from "./parity.ts";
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
import { generatePlaygroundHtml } from "./playground.ts";
import { type KikuPresetName, scaffoldProject } from "./presets.ts";
import { generateAuditReportHtml } from "./report-html.ts";
import { generateContractJsonSchema, generateDtcgJsonSchema } from "./schema.ts";
import { runStaticCheck } from "./static-check.ts";
import { generateContractDts } from "./typegen.ts";
import type { BrowserEngine, CompileBackend } from "./types.ts";
import { watchKikuProject } from "./watch.ts";
import { KIKU_PACKAGE_NAME, KIKU_VERSION } from "./version.ts";

function getFlag(args: readonly string[], name: string): string | undefined {
  const prefix = `${name}=`;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === name) return args[i + 1];
    if (arg.startsWith(prefix)) return arg.slice(prefix.length);
  }
  return undefined;
}

function hasFlag(args: readonly string[], name: string): boolean {
  return args.some(arg => arg === name || arg === `${name}=true`);
}

function valueFlagMatches(args: readonly string[], name: string): string[] {
  return args.filter(arg => arg === name || arg.startsWith(`${name}=`));
}

function getBrowserFlag(args: readonly string[]): BrowserEngine | undefined {
  const matches = valueFlagMatches(args, "--browser");
  if (matches.length === 0) return undefined;
  const value = getFlag(args, "--browser");
  if (matches.length === 1 && (value === "chromium" || value === "firefox" || value === "webkit")) return value;
  throw new Error("--browser requires one engine: chromium, firefox, or webkit");
}

function verificationExitCode(passed: boolean, partial: boolean): number {
  if (!passed) return 1;
  return partial ? 3 : 0;
}

type FlagSpec = "boolean" | "value" | readonly string[];
type CommandFlags = Readonly<Record<string, FlagSpec>>;
const bool = "boolean";
const value = "value";
const contractFlags = { design: value, theme: value, contract: value, tokens: value } as const;
const reportFlags = { manifest: value, "accept-baseline": bool, "report-html": value, format: ["json", "pretty", "sarif"] } as const;
const liveFlags = {
  browser: ["chromium", "firefox", "webkit"], "allow-redirects": bool,
  viewports: value, "storage-state": value, budget: value, "timeout-budget-ms": value,
} as const;
const staticFlags = { ...contractFlags, "include-tests": bool, "strict-policy": bool } as const;
const cssFlags = { scope: value, "typed-properties": bool, "tree-shake": bool } as const;
const aiTargets = ["agents", "claude", "cursor", "copilot"] as const;
const commands: Readonly<Record<string, CommandFlags>> = {
  version: {}, "-v": {}, "--version": {}, "-h": {}, "--help": {},
  init: { preset: ["minimal", "editorial", "industrial"], brand: value, "high-contrast": bool, mcp: bool, ci: bool, force: bool, ai: [...aiTargets, "all"] },
  palette: { brand: value, name: value, "high-contrast": bool, out: value,
    format: ["summary", "contract-json", "contract-ts", "design-md", "dtcg", "css", "css-vars", "figma-variables", "tailwind-v4", "ts"] },
  fmt: { check: bool, write: bool },
  import: { from: ["auto", "figma-variables", "dtcg", "css-vars", "tailwind-v4", "tailwind-config"], "out-dir": value, write: bool },
  bundle: { ...contractFlags, ...cssFlags, "out-dir": value },
  doctor: { design: value, theme: value, contract: value, strict: bool, target: value },
  context: { ...contractFlags, format: ["compact", ...aiTargets] },
  diff: { format: ["json", "pretty"], "fail-on-breaking": bool },
  analyze: { ...contractFlags, format: ["json", "pretty"], "tree-shake": bool, "max-css-bytes": value,
    "max-minified-css-bytes": value, "max-gzip-bytes": value, "min-adoption": value, "max-unused-tokens": value },
  schema: { kind: ["contract", "dtcg"], out: value },
  export: { ...contractFlags, format: ["dtcg", "css", "css-vars", "figma-variables", "json", "tailwind-v4", "ts"],
    scope: value, "typed-properties": bool, minify: bool, out: value },
  playground: { ...contractFlags, title: value, out: value },
  typegen: { ...contractFlags, out: value, "no-jsx": bool },
  compile: { ...contractFlags, ...cssFlags, backend: ["tailwind-v4", "kiku-native"], out: value, dev: bool,
    minify: bool, watch: bool, audit: bool, strict: bool, dts: value, "compare-css": value,
    "compare-url": value, "compare-html": value, "compare-report-html": value, viewports: value,
    browser: liveFlags.browser, "allow-redirects": bool },
  lift: { write: bool }, check: { ...staticFlags, ...reportFlags, fix: bool, "fix-dry-run": bool },
  verify: { ...reportFlags, ...liveFlags, target: value, mode: ["route", "component"],
    "block-mutations": ["probe-only", "always"], routes: value },
  audit: { ...staticFlags, ...reportFlags, ...liveFlags, url: value },
  lsp: contractFlags, mcp: {},
};

function validateArguments(cmd: string, args: readonly string[]): string[] {
  const positionals: string[] = [];
  const flags = commands[cmd]!;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }
    const equals = arg.indexOf("=");
    const flag = equals < 0 ? arg : arg.slice(0, equals);
    const name = flag.slice(2);
    if (!flag.startsWith("--") || !Object.hasOwn(flags, name)) throw new Error(`Unknown flag for ${cmd}: ${flag}`);
    const spec = flags[name];
    let raw = equals < 0 ? undefined : arg.slice(equals + 1);
    if (spec === "boolean") {
      if (raw !== undefined && raw !== "true" && raw !== "false") throw new Error(`${flag} expects true or false`);
      continue;
    }
    if (raw === undefined) {
      const next = args[i + 1];
      if (name === "ai" && (!next || next.startsWith("-"))) continue;
      if (next !== undefined && !next.startsWith("-")) raw = args[++i];
    }
    if (!raw?.trim()) {
      if (name === "budget" || name === "timeout-budget-ms") throw new Error(`${flag} requires a positive integer in milliseconds`);
      throw new Error(`${flag} requires a value`);
    }
    if (Array.isArray(spec) && !spec.includes(raw)) {
      if (name === "browser") throw new Error("--browser requires one engine: chromium, firefox, or webkit");
      throw new Error(`Invalid ${flag}: ${raw}. Expected ${spec.join(", ")}`);
    }
  }
  if (cmd === "compile" && !valueFlagMatches(args, "--compare-css").length) {
    for (const flag of ["--browser", "--allow-redirects"]) {
      if (valueFlagMatches(args, flag).length) throw new Error(`compile ${flag} requires --compare-css`);
    }
  }
  const pathCommands = ["check", "compile", "audit", "fmt", "import", "bundle", "context", "typegen", "doctor", "analyze", "diff"];
  if (pathCommands.includes(cmd)) {
    const targets = cmd === "diff" ? positionals.slice(0, 2) : [positionals[0] ?? (cmd === "doctor" ? getFlag(args, "--target") : undefined)];
    for (const target of targets) {
      if (target !== undefined && !existsSync(target)) throw new Error(`Target does not exist: ${target}`);
    }
  }
  return positionals;
}

function parseOutputFormat(args: readonly string[]): OutputFormat {
  const f = getFlag(args, "--format");
  if (f === "pretty" || f === "sarif") return f;
  return "json";
}

function collectSourceFiles(target: string, options: { excludeTests?: boolean } = {}): string[] {
  return collectSources([target], { includeDist: true, allowAnyRootFile: true, ...options });
}

function findContractFile(args: readonly string[], cwd: string): string | undefined {
  const explicit = getFlag(args, "--contract");
  if (valueFlagMatches(args, "--contract").length && (!explicit || explicit.startsWith("--") || !existsSync(explicit))) {
    throw new Error("--contract requires the path to an existing contract file");
  }
  return explicit ?? ["kiku.contract.ts", "kiku.contract.json"]
    .map(name => join(cwd, name)).find(path => existsSync(path));
}

function findThemeCss(args: readonly string[], cwd: string, target?: string): string | undefined {
  const explicit = getFlag(args, "--theme");
  if (valueFlagMatches(args, "--theme").length) {
    if (!explicit || explicit.startsWith("--")) throw new Error("--theme requires a CSS file path");
    return explicit;
  }
  const conventional = join(cwd, "theme.css");
  if (existsSync(conventional) || target === undefined) return conventional;
  const path = resolve(cwd, target);
  const root = path === cwd ? join(cwd, "src") : isSourceDirectory(path) ? path : dirname(path);
  const candidates = collectSources([root], { cssOnly: true }).filter(file =>
    /(?:^|[;{}])\s*@import\s+(["'])tailwindcss\1(?=\s|;|$)/m.test(
      readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "")
    )
  ).sort();
  if (candidates.length > 1) {
    console.error("Multiple Tailwind CSS entries found. Select one with --theme <path>:\n  " + candidates.join("\n  "));
  }
  return candidates.length === 1 ? candidates[0] : undefined;
}

async function loadContractFromFlags(
  args: readonly string[], cwd: string, contractPath = findContractFile(args, cwd), target?: string,
  themeCssPath = findThemeCss(args, cwd, target)
) {
  const designMdPath = getFlag(args, "--design") ?? join(cwd, "DESIGN.md");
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

  if (!cmd || cmd === "--help" || cmd === "-h" || (Object.hasOwn(commands, cmd) && (rest.includes("--help") || rest.includes("-h")))) {
    console.log(
      [
        "kiku (規矩) - Zero-test live UI state oracle & design-contract checker",
        "",
        "Commands:",
        "  kiku init [dir] [--preset minimal|editorial|industrial]  Scaffold a project contract",
        "  kiku check [target] [--contract path] [--strict-policy] [--include-tests] [--format json|pretty|sarif]  Check source",
        "  kiku verify <url> [--routes /,/settings] [--budget <ms>] [--browser chromium|firefox|webkit] [--allow-redirects] [--report-html path]  Probe live UI states",
        "  kiku audit [target] --url <url> [--include-tests] [--browser chromium|firefox|webkit] [--allow-redirects] [--format json|pretty|sarif] [--report-html path]  Run static and live checks together",
        "  kiku compile [target] [--backend tailwind-v4|kiku-native] [--out path] [--scope selector] [--minify] [--tree-shake] [--typed-properties] [--audit] [--strict]  Emit contract CSS or audit native candidates",
        "    compile --backend kiku-native --compare-css baseline.css (--compare-url url | --compare-html file) [--viewports 375x812,1280x800] [--browser chromium|firefox|webkit] [--allow-redirects] [--compare-report-html path]",
        "  kiku typegen [target] [--out path] [--no-jsx]  Generate TypeScript declarations",
        "  kiku context [target] [--format compact|agents|claude|cursor|copilot]  Print contract context",
        "  kiku mcp  Start the JSON-RPC stdio MCP server",
        "  kiku doctor [target] [--strict]  Check the environment and contract",
        "  kiku version (also --version, -v)  Print the installed version",
      ].join("\n")
    );
    return 0;
  }

  let positionals: string[] = [];
  try {
    if (cmd && Object.hasOwn(commands, cmd)) positionals = validateArguments(cmd, rest);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 2;
  }

  if (cmd === "--version" || cmd === "-v" || cmd === "version") {
    console.log(KIKU_VERSION);
    return 0;
  }

  try {
    const cwd = process.cwd();

    if (cmd === "init") {
      const targetDirArg = positionals[0] ?? ".";
      const dir = resolve(targetDirArg);
      const presetArg = getFlag(rest, "--preset");
      const preset = presetArg as KikuPresetName | undefined;
      const brand = getFlag(rest, "--brand");
      const highContrast = hasFlag(rest, "--high-contrast");
      const includeMcp = hasFlag(rest, "--mcp");
      const includeCi = hasFlag(rest, "--ci");
      const force = hasFlag(rest, "--force");

      const aiValue = getFlag(rest, "--ai");
      const aiTarget = valueFlagMatches(rest, "--ai").length
        ? (!aiValue || aiValue.startsWith("-") ? "all" : aiValue as AiRulesTarget | "all")
        : undefined;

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

      const mcpConfig = { mcpServers: { kiku: { command: "npx", args: ["-p", KIKU_PACKAGE_NAME, "kiku", "mcp"] } } };
      if (includeMcp) {
        const file = join(dir, ".mcp.json");
        try {
          writeFileSync(file, JSON.stringify(mcpConfig, null, 2) + "\n", { flag: "wx" });
          createdFiles.push(file);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
          skippedFiles.push(file);
        }
      }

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
            ...(includeMcp ? { mcpConfig } : {}),
          },
          null,
          2
        )
      );
      return 0;
    }

    if (cmd === "palette") {
      const brand = positionals[0] ?? getFlag(rest, "--brand");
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
      const target = positionals[0] ?? ".";
      const checkOnly = hasFlag(rest, "--check");
      const write = hasFlag(rest, "--write") && !checkOnly;
      const files = collectSourceFiles(target);
      const res = formatFiles({ files, cwd, write });
      console.log(JSON.stringify(res, null, 2));
      if (checkOnly && res.filesChanged > 0) return 1;
      return 0;
    }

    if (cmd === "import") {
      const inputPath = positionals[0];
      if (!inputPath) {
        console.error(
          "Usage: kiku import <file> [--from auto|figma-variables|dtcg|css-vars|tailwind-v4] [--out-dir <dir>] [--write]"
        );
        return 2;
      }
      const fromArg = (getFlag(rest, "--from") ?? "auto") as TokenImportFormat;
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
      const targetArg = positionals[0];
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
      const targetDir = positionals[0] ?? getFlag(rest, "--target");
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
      const contract = await loadContractFromFlags(rest, cwd, undefined, positionals[0] ?? ".");
      if (fmt === "compact") {
        console.log(formatCompactContract(contract));
      } else {
        console.log(generateAiRules(contract, fmt as AiRulesTarget));
      }
      return 0;
    }

    if (cmd === "diff") {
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
      const contract = await loadContractFromFlags(rest, cwd, undefined, positionals[0] ?? ".");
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
      const target = positionals[0] ?? ".";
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

      const audit = hasFlag(rest, "--audit");
      if (audit && (backend !== "kiku-native" || watchMode)) {
        throw new Error("compile --audit requires --backend kiku-native and cannot be used with --watch");
      }
      const compareFlags = ["--compare-css", "--compare-url", "--compare-html", "--compare-report-html"] as const;
      const compare = compareFlags.some(flag => valueFlagMatches(rest, flag).length > 0);
      const browser = getBrowserFlag(rest);
      if (valueFlagMatches(rest, "--compare-report-html").length && !valueFlagMatches(rest, "--compare-css").length) {
        throw new Error("compile --compare-report-html requires --compare-css");
      }
      const compareArg = (flag: string) => {
        const matches = valueFlagMatches(rest, flag);
        if (!compare || matches.length === 0) return undefined;
        const value = getFlag(rest, flag);
        if (!value?.trim() || value.startsWith("--") || matches.length !== 1) {
          throw new Error(`compile ${flag} requires one value`);
        }
        return value;
      };
      const [baselinePath, compareUrl, compareHtml, compareReportHtml] = compareFlags.map(compareArg);
      const compareViewports = compareArg("--viewports");
      compareArg("--out");
      if (compare && (!baselinePath || (compareUrl === undefined) === (compareHtml === undefined) ||
          backend !== "kiku-native" || audit || watchMode)) {
        throw new Error("compile --compare-css requires --backend kiku-native and exactly one of --compare-url or --compare-html, without --watch or --audit");
      }
      const themePath = findThemeCss(rest, cwd, target);

      if (watchMode) {
        const controller = await watchKikuProject({
          targetDir: target,
          cwd,
          designMdPath: getFlag(rest, "--design"),
          themeCssPath: themePath,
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

      const boundary = await loadContractFromFlags(rest, cwd, undefined, target, themePath);
      const theme = backend === "kiku-native" && themePath ? parseNativeTheme(themePath) : undefined;
      const contract = theme ? { ...boundary, theme } : boundary;
      const discoverClassHelpers = backend === "kiku-native";
      const files = collectSourceFiles(target, { excludeTests: discoverClassHelpers });
      if (discoverClassHelpers && isSourceDirectory(target)) {
        files.push(...collectNativeModuleFiles(resolve(cwd, target)));
      }
      const { usedUtilities, usedElements, unresolved = [], staticFolds, dynamicLookups, instrumentedElements } =
        compileSourceFiles(files, contract, { devInstrumentation, cwd, discoverClassHelpers });

      const candidates = [...new Set([...usedUtilities, ...(theme?.safelist ?? [])])];
      if (unresolved.length) console.error(`Native class extraction is incomplete at ${unresolved.length} location(s). Run compile --backend kiku-native --audit for details.`);
      const nativeExit = unresolved.length && hasFlag(rest, "--strict") ? 1 : 0;
      if (audit) {
        console.log(JSON.stringify({
          backend, filesTransformed: files.length,
          nativeReadiness: analyzeNativeReadiness(candidates, contract, unresolved),
        }, null, 2));
        return nativeExit;
      }

      const emitted = emitContractCss(contract, {
        backend,
        nativeParity: backend === "kiku-native",
        usedUtilities: candidates,
        usedElements,
        minify,
        scope,
        treeShake,
        emitTypedProperties,
      });

      const parity = baselinePath === undefined ? undefined : await compareCssParity({
        baselineCss: readFileSync(resolve(baselinePath), "utf8"),
        candidateCss: emitted.css,
        browser,
        allowRedirects: hasFlag(rest, "--allow-redirects"),
        viewports: compareViewports?.split(",").map(value => value.trim()),
        ...(compareUrl !== undefined ? { url: compareUrl } : { html: readFileSync(resolve(compareHtml!), "utf8") }),
      });

      if (outCssPath) {
        mkdirSync(dirname(resolve(outCssPath)), { recursive: true });
        writeFileSync(resolve(outCssPath), emitted.css);
      }

      if (parity) {
        if (compareReportHtml) {
          const path = resolve(compareReportHtml);
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, generateParityReportHtml(parity));
        }
        console.log(JSON.stringify({ nativeReadiness: analyzeNativeReadiness(candidates, contract, unresolved), parity }, null, 2));
        return parity.mismatchedProperties === 0 ? nativeExit : 1;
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
      return nativeExit;
    }

    if (cmd === "lift") {
      console.error("The lift codemod is disabled in v0.1.0 to avoid unsafe TSX rewrites.");
      return 2;
    }

    if (cmd === "check") {
      if (hasFlag(rest, "--fix")) {
        console.error("--fix is disabled in v0.1.0 to avoid unsafe TSX rewrites; run kiku check --format json and apply fixes explicitly");
        return 2;
      }
      const target = positionals[0] ?? ".";
      const manifestPath = getFlag(rest, "--manifest") ?? join(cwd, ".kiku", "manifest.json");
      const acceptBaseline = hasFlag(rest, "--accept-baseline");
      const format = parseOutputFormat(rest);
      const fixDryRun = hasFlag(rest, "--fix-dry-run");
      const reportHtmlPath = getFlag(rest, "--report-html");

      const contractPath = findContractFile(rest, cwd);
      const contract = await loadContractFromFlags(rest, cwd, contractPath, target);
      const files = collectSourceFiles(target, { excludeTests: !hasFlag(rest, "--include-tests") });
      const result = runStaticCheck({
        contract,
        files,
        cwd,
        manifestPath,
        acceptBaseline,
        enforcePolicy: contractPath !== undefined || hasFlag(rest, "--strict-policy"),
      });

      const fixResult = fixDryRun ? applyStaticFixes({
        files,
        diagnostics: result.diagnostics,
        contract,
        cwd,
        write: false,
      }) : undefined;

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
      const browser = getBrowserFlag(rest);
      let timeoutBudgetMs: number | undefined;
      for (const flag of ["--budget", "--timeout-budget-ms"]) {
        if (!valueFlagMatches(rest, flag).length) continue;
        const inlineArg = rest.find(arg => arg.startsWith(`${flag}=`));
        const raw = inlineArg !== undefined ? inlineArg.slice(flag.length + 1) : getFlag(rest, flag);
        const trimmed = raw?.trim() ?? "";
        const value = /^[1-9]\d*$/.test(trimmed) ? Number(trimmed) : Number.NaN;
        if (!Number.isSafeInteger(value) || value <= 0) {
          throw new Error(`${flag} requires a positive integer in milliseconds`);
        }
        timeoutBudgetMs ??= value;
      }
      const url = positionals[0];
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
      const engine = new KikuOracleEngine({ browser });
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
            allowRedirects: hasFlag(rest, "--allow-redirects"),
            timeoutBudgetMs,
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
          return verificationExitCode(report.summary.passed, report.partial);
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
          allowRedirects: hasFlag(rest, "--allow-redirects"),
          timeoutBudgetMs,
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
      const target = positionals[0] ?? ".";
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

      const contractPath = findContractFile(rest, cwd);
      const contract = await loadContractFromFlags(rest, cwd, contractPath, target);
      const files = collectSourceFiles(target, { excludeTests: !hasFlag(rest, "--include-tests") });
      const staticResult = runStaticCheck({
        contract,
        files,
        cwd,
        manifestPath,
        acceptBaseline,
        enforcePolicy: contractPath !== undefined || hasFlag(rest, "--strict-policy"),
      });

      let timeoutBudgetMs: number | undefined;
      for (const flag of ["--budget", "--timeout-budget-ms"]) {
        if (!valueFlagMatches(rest, flag).length) continue;
        const inlineArg = rest.find(arg => arg.startsWith(`${flag}=`));
        const raw = inlineArg !== undefined ? inlineArg.slice(flag.length + 1) : getFlag(rest, flag);
        const trimmed = raw?.trim() ?? "";
        const value = /^[1-9]\d*$/.test(trimmed) ? Number(trimmed) : Number.NaN;
        if (!Number.isSafeInteger(value) || value <= 0) {
          throw new Error(`${flag} requires a positive integer in milliseconds`);
        }
        timeoutBudgetMs ??= value;
      }

      const { KikuOracleEngine } = await import("./oracle.ts");
      const engine = new KikuOracleEngine({ browser: getBrowserFlag(rest) });
      try {
        const runtimeReport = await engine.verify({
          url,
          viewports: viewportsArg ? viewportsArg.split(",") : undefined,
          manifestPath,
          contract,
          storageStatePath,
          acceptBaseline,
          allowRedirects: hasFlag(rest, "--allow-redirects"),
          timeoutBudgetMs,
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
        const format = parseOutputFormat(rest);
        if (format === "pretty") {
          console.log(formatStaticPretty(staticResult) + "\n" + formatOraclePretty(runtimeReport));
        } else if (format === "sarif") {
          const sarif = JSON.parse(formatStaticSarif(staticResult));
          sarif.runs.push(...JSON.parse(formatOracleSarif(runtimeReport)).runs);
          console.log(JSON.stringify(sarif, null, 2));
        } else {
          console.log(JSON.stringify({ passed: passed && !runtimeReport.partial, static: staticResult, runtime: runtimeReport }, null, 2));
        }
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
  // Let Node drain piped stdout before exiting, including large JSON reports.
  process.exitCode = await runCli(process.argv.slice(2));
}
