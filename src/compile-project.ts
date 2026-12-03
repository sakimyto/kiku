import { existsSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { collectNativeModuleFiles, compileSourceFiles, emitContractCss, parseNativeTheme } from "./compiler.ts";
import { parseContractBoundary } from "./contract.ts";
import { collectSources, isSourceDirectory } from "./source-walker.ts";
import type { CompileBackend } from "./types.ts";

export interface CompileProjectOptions {
  readonly targetDir: string;
  readonly cwd?: string;
  readonly designMdPath?: string;
  readonly themeCssPath?: string;
  readonly tokensJsonPath?: string;
  readonly contractPath?: string;
  readonly backend?: CompileBackend;
  readonly devInstrumentation?: boolean;
  readonly includeTests?: boolean;
  readonly emitTypedProperties?: boolean;
  readonly minify?: boolean;
  readonly scope?: string;
  readonly treeShake?: boolean;
}

export async function compileProject(options: CompileProjectOptions) {
  const cwd = resolve(options.cwd ?? process.cwd());
  const target = resolve(cwd, options.targetDir);
  const defaults = ["kiku.contract.ts", "kiku.contract.json"].map(name => resolve(cwd, name));
  const contractPath = options.contractPath ? resolve(cwd, options.contractPath) : defaults.find(path => existsSync(path));
  const themeCssPath = resolve(cwd, options.themeCssPath ?? "theme.css");
  const designMdPath = resolve(cwd, options.designMdPath ?? "DESIGN.md");
  const tokensJsonPath = resolve(cwd, options.tokensJsonPath ?? "tokens.json");
  const boundary = await parseContractBoundary({ contractPath, themeCssPath, designMdPath, tokensJsonPath });
  const backend = options.backend ?? "kiku-native";
  const native = backend === "kiku-native";
  const theme = native && existsSync(themeCssPath) ? parseNativeTheme(themeCssPath) : undefined;
  const contract = theme ? { ...boundary, theme } : boundary;
  const files = collectSources([target], { includeDist: true, allowAnyRootFile: true, excludeTests: !options.includeTests });
  if (native && isSourceDirectory(target)) {
    files.push(...collectNativeModuleFiles(target));
    if (options.includeTests) {
      files.push(...ts.sys.readDirectory(target, [".js", ".ts", ".mjs", ".mts", ".cjs", ".cts"],
        ["**/.*", "**/node_modules/**", "**/*.d.ts", "**/*.d.mts", "**/*.d.cts"],
        ["**/*.test.*", "**/*.spec.*", "**/__tests__/**/*"]));
    }
  }
  const usage = compileSourceFiles(files, contract, { cwd, discoverClassHelpers: native, devInstrumentation: options.devInstrumentation });
  const candidates = [...new Set([...usage.usedUtilities, ...(theme?.safelist ?? [])])];
  return {
    ...usage, files, contract, contractPath, candidates,
    inputs: [themeCssPath, designMdPath, tokensJsonPath, ...(options.contractPath ? [contractPath!] : defaults), ...(usage.configFiles ?? [])],
    emitCss: () => emitContractCss(contract, {
      backend, nativeParity: native, usedUtilities: candidates, usedElements: usage.usedElements,
      minify: options.minify, treeShake: options.treeShake, scope: options.scope, emitTypedProperties: options.emitTypedProperties,
    }),
  };
}
