#!/usr/bin/env node
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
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
import { exportCssVariablesOnly, exportFigmaVariablesJson, exportTailwindV4ThemeCss, exportTypeScriptTokens } from "./exporters.ts";
import { formatFiles } from "./format-classes.ts";
import { formatMultiRoutePretty, formatMultiRouteSarif, formatOraclePretty, formatOracleSarif, formatStaticPretty, formatStaticSarif, type OutputFormat } from "./formatters.ts";
import { importDesignTokens, type TokenImportFormat } from "./importer.ts";
import { liftSourceFiles } from "./lift.ts";
import { generateAccessiblePalette } from "./palette.ts";
import { generatePlaygroundHtml } from "./playground.ts";
import { type KikuPresetName, scaffoldProject } from "./presets.ts";
import { generateAuditReportHtml } from "./report-html.ts";
import { generateContractJsonSchema, generateDtcgJsonSchema } from "./schema.ts";
import { runStaticCheck } from "./static-check.ts";
import { generateContractDts } from "./typegen.ts";
import type { CompileBackend } from "./types.ts";
import { watchKikuProject } from "./watch.ts";

const VALUE_FLAGS = new Set([
  "--preset", "--design", "--theme", "--contract", "--tokens", "--format", "--out", "--backend", "--dts",
  "--manifest", "--viewports", "--storage-state", "--target", "--mode", "--block-mutations", "--url",
  "--title", "--kind", "--scope", "--routes", "--max-css-bytes", "--max-minified-css-bytes",
  "--max-gzip-bytes", "--min-adoption", "--max-unused-tokens", "--brand", "--name", "--from",
  "--out-dir", "--report-html",
]);
const AI_RULE_TARGETS = new Set(["agents", "claude", "cursor", "copilot", "all"]);
const IMPORT_FORMATS = new Set(["auto", "figma-variables", "dtcg", "css-vars", "tailwind-v4", "tailwind-config"]);

const getFlag = (args: readonly string[], name: string): string | undefined => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const hasFlag = (args: readonly string[], name: string): boolean => args.includes(name);
const parseOutFmt = (args: readonly string[]): OutputFormat => {
  const f = getFlag(args, "--format");
  return f === "pretty" || f === "sarif" ? f : "json";
};

function getPositionals(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("-")) {
      if (VALUE_FLAGS.has(a) || (a === "--ai" && args[i + 1] && AI_RULE_TARGETS.has(args[i + 1]!))) i++;
      continue;
    }
    out.push(a);
  }
  return out;
}

function collectSourceFiles(target: string): string[] {
  const abs = resolve(target);
  if (!existsSync(abs)) return [];
  if (statSync(abs).isFile()) return [abs];
  const results: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (entry === "node_modules" || entry.startsWith(".")) continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(tsx|jsx|html|htm|astro|svelte|vue)$/i.test(entry)) results.push(full);
    }
  };
  walk(abs);
  return results;
}

async function loadContractFromFlags(args: readonly string[], cwd: string) {
  const tsC = join(cwd, "kiku.contract.ts"), jsonC = join(cwd, "kiku.contract.json");
  return parseContractBoundary({
    designMdPath: getFlag(args, "--design") ?? join(cwd, "DESIGN.md"),
    themeCssPath: getFlag(args, "--theme") ?? join(cwd, "theme.css"),
    contractPath: getFlag(args, "--contract") ?? (existsSync(tsC) ? tsC : existsSync(jsonC) ? jsonC : tsC),
    tokensJsonPath: getFlag(args, "--tokens") ?? join(cwd, "tokens.json"),
  });
}

function writeOut(outPath: string, content: string): string {
  const abs = resolve(outPath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  return abs;
}

const printJson = (v: unknown) => console.log(JSON.stringify(v, null, 2));

const HELP_TEXT = [
  "kiku (規矩) - Contract-driven UI CSS compiler & live state oracle", "",
  "Commands:",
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
].join("\n");

export async function runCli(argv: readonly string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "--help" || cmd === "-h") { console.log(HELP_TEXT); return 0; }

  try {
    const cwd = process.cwd();
    const pos = getPositionals(rest);

    const commands: Record<string, () => Promise<number>> = {
      async init() {
        const dir = resolve(pos[0] ?? ".");
        const presetArg = getFlag(rest, "--preset");
        if (presetArg && presetArg !== "minimal" && presetArg !== "editorial" && presetArg !== "industrial") {
          console.error(`Unknown preset "${presetArg}". Expected one of: minimal, editorial, industrial`);
          return 2;
        }
        const preset = presetArg as KikuPresetName | undefined;
        const brand = getFlag(rest, "--brand"), force = hasFlag(rest, "--force"), includeMcp = hasFlag(rest, "--mcp");
        const nextAi = getFlag(rest, "--ai");
        const aiTarget = hasFlag(rest, "--ai") ? ((nextAi && AI_RULE_TARGETS.has(nextAi) ? nextAi : "all") as AiRulesTarget | "all") : undefined;
        const sc = scaffoldProject(dir, { preset, brand, highContrast: hasFlag(rest, "--high-contrast"), mcp: includeMcp, ci: hasFlag(rest, "--ci"), force });
        const createdFiles = [...sc.createdFiles], skippedFiles = [...sc.skippedFiles];
        if (aiTarget) {
          const loaded = await parseContractBoundary({
            designMdPath: existsSync(join(dir, "DESIGN.md")) ? join(dir, "DESIGN.md") : undefined,
            themeCssPath: existsSync(join(dir, "theme.css")) ? join(dir, "theme.css") : undefined,
            contractPath: sc.contractPath,
          });
          const aiRes = writeAiRulesFiles(dir, loaded, aiTarget, { force });
          createdFiles.push(...aiRes.createdFiles);
          skippedFiles.push(...aiRes.skippedFiles);
        }
        printJson({
          status: "initialized", contractPath: sc.contractPath, createdFiles, skippedFiles,
          ...(preset ? { preset } : {}), ...(brand ? { brand } : {}), ...(aiTarget ? { ai: aiTarget } : {}),
          ...(includeMcp ? { mcpConfig: { mcpServers: { kiku: { command: "npx", args: ["kiku", "mcp"] } } } } : {}),
        });
        return 0;
      },

      async palette() {
        const brand = pos[0] ?? getFlag(rest, "--brand");
        if (!brand) { console.error("Usage: kiku palette <brandColor> [--name Brand] [--high-contrast] [--format summary|contract-json|contract-ts|design-md|dtcg|css|css-vars|figma-variables|tailwind-v4|ts] [--out path]"); return 2; }
        const fmt = getFlag(rest, "--format") ?? "summary";
        const pal = generateAccessiblePalette({ brand, name: getFlag(rest, "--name"), includeHighContrast: hasFlag(rest, "--high-contrast") });
        let content: string;
        if (fmt === "contract-ts") content = pal.contractTs;
        else if (fmt === "design-md") content = pal.designMd;
        else if (fmt === "tailwind-v4") content = pal.themeCss;
        else if (fmt === "contract-json") content = JSON.stringify(pal.contractInput, null, 2);
        else if (fmt === "dtcg" || fmt === "css" || fmt === "css-vars" || fmt === "figma-variables" || fmt === "ts") {
          const c = await parseContractBoundary({ contractInput: pal.contractInput });
          content = fmt === "dtcg" ? JSON.stringify(exportDtcgTokens(c), null, 2)
            : fmt === "css" ? emitContractCss(c, { backend: "kiku-native" }).css
            : fmt === "css-vars" ? exportCssVariablesOnly(c)
            : fmt === "figma-variables" ? JSON.stringify(exportFigmaVariablesJson(c), null, 2)
            : exportTypeScriptTokens(c);
        } else {
          content = JSON.stringify({ brandInput: pal.brandInput, name: pal.name, themes: pal.themes, surfaces: pal.surfaces, inks: pal.inks, borders: pal.borders, allContrastChecksPassed: pal.contrastChecks.every((c) => c.passed), contrastChecks: pal.contrastChecks }, null, 2);
        }
        const out = getFlag(rest, "--out");
        if (out) printJson({ generated: true, format: fmt, outPath: writeOut(out, content), bytes: Buffer.byteLength(content, "utf8") });
        else console.log(content);
        return 0;
      },

      async fmt() {
        const checkOnly = hasFlag(rest, "--check");
        const res = formatFiles({ files: collectSourceFiles(pos[0] ?? "."), cwd, write: hasFlag(rest, "--write") && !checkOnly });
        printJson(res);
        return checkOnly && res.filesChanged > 0 ? 1 : 0;
      },

      async import() {
        if (!pos[0]) { console.error("Usage: kiku import <file> [--from auto|figma-variables|dtcg|css-vars|tailwind-v4] [--out-dir <dir>] [--write]"); return 2; }
        const fromArg = (getFlag(rest, "--from") ?? "auto") as TokenImportFormat;
        if (!IMPORT_FORMATS.has(fromArg)) { console.error(`Unknown import format "${fromArg}". Expected: auto, figma-variables, dtcg, css-vars, tailwind-v4, tailwind-config`); return 2; }
        const imp = await importDesignTokens({ inputPath: resolve(pos[0]), format: fromArg, outDir: resolve(getFlag(rest, "--out-dir") ?? "."), write: hasFlag(rest, "--write") });
        printJson({ imported: true, detectedFormat: imp.detectedFormat, contractHash: imp.compiled.contractHash, themes: imp.themes, surfacesCount: imp.surfacesCount, inksCount: imp.inksCount, bordersCount: imp.bordersCount, failingRolesCount: imp.matrixAudit.failingRoles.length, writtenFiles: imp.writtenFiles });
        return 0;
      },

      async bundle() {
        const outDir = resolve(getFlag(rest, "--out-dir") ?? join(cwd, ".kiku", "bundle"));
        const contract = await loadContractFromFlags(rest, cwd);
        const usedSet = new Set<string>(), elSet = new Set<string>();
        if (pos[0]) {
          for (const fp of collectSourceFiles(pos[0])) {
            const tr = transformSource(readFileSync(fp, "utf8"), fp, contract, { devInstrumentation: false, cwd });
            tr.usedUtilities.forEach((u) => usedSet.add(u));
            tr.usedElements.forEach((e) => elSet.add(e));
          }
        }
        const b = generateStandaloneBundle({
          contract, usedUtilities: pos[0] ? Array.from(usedSet) : undefined, usedElements: pos[0] ? Array.from(elSet) : undefined,
          scope: getFlag(rest, "--scope"), treeShake: hasFlag(rest, "--tree-shake"), emitTypedProperties: hasFlag(rest, "--typed-properties"), outDir, write: true,
        });
        printJson({ bundled: true, version: b.version, contractHash: b.contractHash, outDir, files: b.files.map(({ filename, bytes, gzipBytes, integrity }) => ({ filename, bytes, gzipBytes, integrity })) });
        return 0;
      },

      async doctor() {
        const report = await runDoctor({
          cwd, designMdPath: getFlag(rest, "--design"), themeCssPath: getFlag(rest, "--theme"),
          contractPath: getFlag(rest, "--contract"), strict: hasFlag(rest, "--strict"), targetDir: pos[0] ?? getFlag(rest, "--target"),
        });
        printJson(report);
        return report.healthy ? 0 : 1;
      },

      async context() {
        const fmt = getFlag(rest, "--format") ?? "compact";
        if (fmt !== "compact" && fmt !== "agents" && fmt !== "claude" && fmt !== "cursor" && fmt !== "copilot") {
          console.error(`Unknown context format "${fmt}". Expected: compact, agents, claude, cursor, copilot`);
          return 2;
        }
        const contract = await loadContractFromFlags(rest, cwd);
        console.log(fmt === "compact" ? formatCompactContract(contract) : generateAiRules(contract, fmt));
        return 0;
      },

      async diff() {
        if (!pos[0] || !pos[1]) { console.error("Usage: kiku diff <before> <after> [--format json|pretty] [--fail-on-breaking]"); return 2; }
        const report = diffContracts(await loadContractFromPath(pos[0]), await loadContractFromPath(pos[1]));
        if (getFlag(rest, "--format") === "pretty") console.log(formatContractDiffPretty(report)); else printJson(report);
        return hasFlag(rest, "--fail-on-breaking") && !report.compatible ? 1 : 0;
      },

      async analyze() {
        const parseNum = (flag: string): number | undefined => {
          const raw = getFlag(rest, flag);
          if (raw === undefined) return undefined;
          const n = Number(raw);
          if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid numeric value for ${flag}: "${raw}"`);
          return n;
        };
        const budgets = {
          maxCssBytes: parseNum("--max-css-bytes"), maxMinifiedCssBytes: parseNum("--max-minified-css-bytes"),
          maxGzipBytes: parseNum("--max-gzip-bytes"), minAdoptionPct: parseNum("--min-adoption"), maxUnusedTokens: parseNum("--max-unused-tokens"),
        };
        const hasBudgets = Object.values(budgets).some((v) => v !== undefined);
        const report = analyzeProject({
          contract: await loadContractFromFlags(rest, cwd), files: collectSourceFiles(pos[0] ?? "."),
          cwd, treeShake: hasFlag(rest, "--tree-shake"), ...(hasBudgets ? { budgets } : {}),
        });
        if (getFlag(rest, "--format") === "pretty") console.log(formatAnalyzePretty(report)); else printJson(report);
        return report.budgets && !report.budgets.passed ? 1 : 0;
      },

      async schema() {
        const kind = getFlag(rest, "--kind") ?? "contract";
        if (kind !== "contract" && kind !== "dtcg") { console.error(`Unknown schema kind "${kind}". Expected: contract, dtcg`); return 2; }
        const content = JSON.stringify(kind === "dtcg" ? generateDtcgJsonSchema() : generateContractJsonSchema(), null, 2);
        const out = getFlag(rest, "--out");
        if (out) printJson({ generated: true, kind, outPath: writeOut(out, content), bytes: Buffer.byteLength(content, "utf8") });
        else console.log(content);
        return 0;
      },

      async export() {
        const c = await loadContractFromFlags(rest, cwd);
        const format = getFlag(rest, "--format") ?? "dtcg";
        const content =
          format === "css" ? emitContractCss(c, { backend: "kiku-native", minify: hasFlag(rest, "--minify"), scope: getFlag(rest, "--scope"), emitTypedProperties: hasFlag(rest, "--typed-properties") }).css
          : format === "css-vars" ? exportCssVariablesOnly(c)
          : format === "figma-variables" ? JSON.stringify(exportFigmaVariablesJson(c), null, 2)
          : format === "json" ? JSON.stringify(c, null, 2)
          : format === "tailwind-v4" ? exportTailwindV4ThemeCss(c)
          : format === "ts" ? exportTypeScriptTokens(c)
          : JSON.stringify(exportDtcgTokens(c), null, 2);
        const out = getFlag(rest, "--out");
        if (out) printJson({ exported: true, format, outPath: writeOut(out, content), bytes: Buffer.byteLength(content, "utf8") });
        else console.log(content);
        return 0;
      },

      async playground() {
        const c = await loadContractFromFlags(rest, cwd);
        const gen = generatePlaygroundHtml(c, { title: getFlag(rest, "--title") });
        const outPath = writeOut(getFlag(rest, "--out") ?? join(cwd, ".kiku", "playground.html"), gen.html);
        printJson({ generated: true, outPath, cssBytes: gen.cssBytes, matrixRows: gen.matrixRows, themes: gen.themes });
        return 0;
      },

      async typegen() {
        const c = await loadContractFromFlags(rest, cwd);
        const includeCustomElements = !hasFlag(rest, "--no-jsx");
        const dts = generateContractDts(c, { includeCustomElements });
        const outPath = writeOut(getFlag(rest, "--out") ?? join(cwd, ".kiku", "kiku.d.ts"), dts);
        printJson({ generated: true, outPath, contractHash: c.contractHash, roles: Object.keys(c.roles), includeCustomElements, bytes: Buffer.byteLength(dts, "utf8") });
        return 0;
      },

      async compile() {
        const target = pos[0] ?? ".";
        const backend: CompileBackend = getFlag(rest, "--backend") === "kiku-native" ? "kiku-native" : "tailwind-v4";
        const outCss = getFlag(rest, "--out"), minify = hasFlag(rest, "--minify"), treeShake = hasFlag(rest, "--tree-shake"), scope = getFlag(rest, "--scope");
        if (hasFlag(rest, "--watch")) {
          const ctrl = await watchKikuProject({
            targetDir: target, cwd, designMdPath: getFlag(rest, "--design"), themeCssPath: getFlag(rest, "--theme"), contractPath: getFlag(rest, "--contract"),
            backend, outCssPath: outCss ?? join(cwd, ".kiku", "kiku.css"), outDtsPath: getFlag(rest, "--dts"), minify, scope, treeShake,
            onRebuild: (r) => console.log(JSON.stringify({ event: "rebuilt", ...r })),
          });
          console.log(JSON.stringify({ event: "watching", ...ctrl.initial }));
          await new Promise<void>((r) => { const stop = () => { ctrl.stop(); r(); }; process.once("SIGINT", stop); process.once("SIGTERM", stop); });
          return 0;
        }
        const contract = await loadContractFromFlags(rest, cwd);
        const files = collectSourceFiles(target);
        const usedSet = new Set<string>(), elSet = new Set<string>();
        let staticFolds = 0, dynamicLookups = 0, instrumentedElements = 0;
        for (const fp of files) {
          const tr = transformSource(readFileSync(fp, "utf8"), fp, contract, { devInstrumentation: hasFlag(rest, "--dev"), cwd });
          staticFolds += tr.staticFolds; dynamicLookups += tr.dynamicLookups; instrumentedElements += tr.instrumentedElements;
          tr.usedUtilities.forEach((u) => usedSet.add(u));
          tr.usedElements.forEach((e) => elSet.add(e));
        }
        const emitted = emitContractCss(contract, { backend, usedUtilities: Array.from(usedSet), usedElements: Array.from(elSet), minify, scope, treeShake, emitTypedProperties: hasFlag(rest, "--typed-properties") });
        const outPath = outCss ? writeOut(outCss, emitted.css) : undefined;
        printJson({ backend: emitted.backend, minify, treeShaken: emitted.treeShaken, filesTransformed: files.length, staticFolds, dynamicLookups, instrumentedElements, cssBytes: emitted.bytes, cssGzipBytes: emitted.gzipBytes, emittedRoleRules: emitted.emittedRoleRules, emittedLayoutRules: emitted.emittedLayoutRules, ...(outPath ? { outPath } : {}) });
        return 0;
      },

      async lift() {
        printJson(liftSourceFiles({ files: collectSourceFiles(pos[0] ?? "."), contract: await loadContractFromFlags(rest, cwd), cwd, write: hasFlag(rest, "--write") }));
        return 0;
      },

      async check() {
        const manifestPath = getFlag(rest, "--manifest") ?? join(cwd, ".kiku", "manifest.json");
        const acceptBaseline = hasFlag(rest, "--accept-baseline"), format = parseOutFmt(rest);
        const fixWrite = hasFlag(rest, "--fix"), fixDryRun = hasFlag(rest, "--fix-dry-run");
        const contract = await loadContractFromFlags(rest, cwd);
        const files = collectSourceFiles(pos[0] ?? ".");
        let result = runStaticCheck({ contract, files, cwd, manifestPath, acceptBaseline });
        let fixResult: ReturnType<typeof applyStaticFixes> | undefined;
        if (fixWrite || fixDryRun) {
          fixResult = applyStaticFixes({ files, diagnostics: result.diagnostics, contract, cwd, write: fixWrite });
          if (fixWrite && fixResult.fixesApplied > 0) result = runStaticCheck({ contract, files, cwd, manifestPath, acceptBaseline });
        }
        const htmlPath = getFlag(rest, "--report-html");
        if (htmlPath) writeOut(htmlPath, generateAuditReportHtml({ contract, staticReport: result }).html);
        if (format === "pretty") console.log(formatStaticPretty(result));
        else if (format === "sarif") console.log(formatStaticSarif(result));
        else printJson(fixResult ? { ...result, autofix: fixResult } : result);
        return result.passed ? 0 : 1;
      },

      async verify() {
        const url = pos[0];
        if (!url) { console.error("Missing required <url> argument"); return 2; }
        const common = {
          viewports: getFlag(rest, "--viewports")?.split(","), manifestPath: getFlag(rest, "--manifest"),
          storageStatePath: getFlag(rest, "--storage-state"), targetSelector: getFlag(rest, "--target"),
          mode: (getFlag(rest, "--mode") === "component" ? "component" : "route") as "component" | "route",
          blockMutations: (getFlag(rest, "--block-mutations") === "always" ? "always" : "probe-only") as "always" | "probe-only",
          acceptBaseline: hasFlag(rest, "--accept-baseline"),
        };
        const format = parseOutFmt(rest), htmlPath = getFlag(rest, "--report-html"), routesArg = getFlag(rest, "--routes");
        const { KikuOracleEngine } = await import("./oracle.ts");
        const engine = new KikuOracleEngine();
        try {
          if (routesArg !== undefined) {
            const report = await engine.verifyRoutes(url, routesArg.split(",").map((r) => r.trim()).filter(Boolean), common);
            if (htmlPath) writeOut(htmlPath, generateAuditReportHtml({ multiRouteReport: report }).html);
            if (format === "pretty") console.log(formatMultiRoutePretty(report));
            else if (format === "sarif") console.log(formatMultiRouteSarif(report));
            else printJson(report);
            return report.summary.passed ? 0 : 1;
          }
          const report = await engine.verify({ url, ...common });
          if (htmlPath) writeOut(htmlPath, generateAuditReportHtml({ runtimeReport: report }).html);
          if (format === "pretty") console.log(formatOraclePretty(report));
          else if (format === "sarif") console.log(formatOracleSarif(report));
          else printJson(report);
          return report.summary.passed ? 0 : 1;
        } finally { await engine.close(); }
      },

      async audit() {
        const url = getFlag(rest, "--url");
        if (!url) { console.error("Missing required --url <url> flag for audit"); return 2; }
        const manifestPath = getFlag(rest, "--manifest") ?? join(cwd, ".kiku", "manifest.json");
        const acceptBaseline = hasFlag(rest, "--accept-baseline");
        const contract = await loadContractFromFlags(rest, cwd);
        const staticResult = runStaticCheck({ contract, files: collectSourceFiles(pos[0] ?? "."), cwd, manifestPath, acceptBaseline });
        const { KikuOracleEngine } = await import("./oracle.ts");
        const engine = new KikuOracleEngine();
        try {
          const runtimeReport = await engine.verify({
            url, viewports: getFlag(rest, "--viewports")?.split(","), manifestPath, contract,
            storageStatePath: getFlag(rest, "--storage-state"), acceptBaseline,
          });
          const htmlPath = getFlag(rest, "--report-html");
          if (htmlPath) writeOut(htmlPath, generateAuditReportHtml({ contract, staticReport: staticResult, runtimeReport }).html);
          const passed = staticResult.passed && runtimeReport.summary.passed;
          printJson({ passed, static: staticResult, runtime: runtimeReport });
          return passed ? 0 : 1;
        } finally { await engine.close(); }
      },

      async lsp() {
        const { startLspStdioServer } = await import("./lsp.ts");
        await startLspStdioServer({ cwd, designMdPath: getFlag(rest, "--design"), themeCssPath: getFlag(rest, "--theme"), contractPath: getFlag(rest, "--contract"), tokensJsonPath: getFlag(rest, "--tokens") });
        return 0;
      },

      async mcp() {
        const { startMcpStdioServer } = await import("./mcp.ts");
        await startMcpStdioServer();
        return 0;
      },
    };

    const handler = commands[cmd];
    if (!handler) { console.error(`Unknown command: ${cmd}`); return 2; }
    return await handler();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 2;
  }
}

const isDirectRun = (() => {
  if ((import.meta as { main?: boolean }).main) return true;
  const arg1 = process.argv[1];
  if (!arg1) return false;
  try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(arg1)); }
  catch { return fileURLToPath(import.meta.url) === resolve(arg1); }
})();

if (isDirectRun) process.exit(await runCli(process.argv.slice(2)));
