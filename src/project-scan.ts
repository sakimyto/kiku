import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { transformSource } from "./compiler.ts";
import { parseContractBoundary } from "./contract.ts";
import type { CompiledContract } from "./types.ts";

export const UI_FILE_RE = /\.(tsx|jsx|html|htm|astro|svelte|vue)$/i;

export interface ProjectContractPaths {
  readonly rootDir?: string;
  readonly designMdPath?: string;
  readonly themeCssPath?: string;
  readonly contractPath?: string;
  readonly tokensJsonPath?: string;
}

export function loadProjectContract(opts: ProjectContractPaths = {}): Promise<CompiledContract> {
  const rootDir = resolve(opts.rootDir ?? process.cwd());
  const designMdPath = opts.designMdPath ?? join(rootDir, "DESIGN.md");
  const themeCssPath = opts.themeCssPath ?? join(rootDir, "theme.css");
  const tsC = join(rootDir, "kiku.contract.ts");
  const jsonC = join(rootDir, "kiku.contract.json");
  const contractPath = opts.contractPath ?? (existsSync(tsC) ? tsC : existsSync(jsonC) ? jsonC : tsC);
  const tokensJsonPath = opts.tokensJsonPath ?? join(rootDir, "tokens.json");
  return parseContractBoundary({
    designMdPath: existsSync(designMdPath) ? designMdPath : undefined,
    themeCssPath: existsSync(themeCssPath) ? themeCssPath : undefined,
    contractPath: existsSync(contractPath) ? contractPath : undefined,
    tokensJsonPath: opts.tokensJsonPath && existsSync(tokensJsonPath) ? tokensJsonPath : undefined,
  });
}

export function collectUiSourceFiles(roots: readonly string[]): string[] {
  const out: string[] = [];
  const walk = (p: string) => {
    if (!existsSync(p)) return;
    const st = statSync(p);
    if (st.isFile()) {
      if (UI_FILE_RE.test(p)) out.push(p);
      return;
    }
    for (const entry of readdirSync(p)) {
      if (entry === "node_modules" || entry.startsWith(".") || entry === "dist") continue;
      walk(join(p, entry));
    }
  };
  for (const r of roots) walk(resolve(r));
  return out;
}

export function scanProjectUsage(
  roots: readonly string[],
  contract: CompiledContract,
  cwd: string
): { readonly files: readonly string[]; readonly usedUtilities: readonly string[]; readonly usedElements: readonly string[] } {
  const files = collectUiSourceFiles(roots);
  const used = new Set<string>();
  const elements = new Set<string>();
  for (const f of files) {
    const tr = transformSource(readFileSync(f, "utf8"), f, contract, { devInstrumentation: false, cwd });
    for (const u of tr.usedUtilities) used.add(u);
    for (const el of tr.usedElements) elements.add(el);
  }
  return { files, usedUtilities: Array.from(used), usedElements: Array.from(elements) };
}
