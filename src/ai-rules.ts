import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { formatCompactContract } from "./contract.ts";
import type { CompiledContract } from "./types.ts";

export type AiRulesTarget = "agents" | "claude" | "cursor" | "copilot";

/** Generate ready-to-drop AI coding rules markdown (or Cursor `.mdc`) from a compiled contract. */
export function generateAiRules(contract: CompiledContract, target: AiRulesTarget): string {
  const headerByTarget: Readonly<Record<AiRulesTarget, string>> = {
    agents: "# AGENTS.md — Kiku UI Contract Rules",
    claude: "# CLAUDE.md — Kiku UI Contract Rules",
    cursor: "# Kiku UI Contract Rules",
    copilot: "# GitHub Copilot Instructions — Kiku UI Contract Rules",
  };

  const body = [
    headerByTarget[target],
    "",
    "Follow this project's compiled `kiku` UI contract. Do not guess styling tokens or z-index layers.",
    "",
    "## Mandatory UI Rules",
    "1. Use `kiku(role, variants, layout)` (or standard `<kiku-dialog>`, `<kiku-popover>`, `<kiku-tabs>`, `<kiku-menu>`, `<kiku-accordion>`, `<kiku-toast>` elements) instead of repeating visual utility strings.",
    "2. Never invent raw colors (`bg-[#...]`, `#hex`, `rgb(...)`) or raw `z-*` classes. Use contract `bg-surface-*`, `text-ink-*`, `border-border-*`, and `layer-*` tokens.",
    "3. Prefer RTL-safe logical spacing (`ps-*`, `pe-*`, `ms-*`, `me-*`, `start-*`, `end-*`, `text-start`) and `@layer kiku.layout` utilities for layout composition.",
    "4. Never add `data-kiku-ignore`, `data-allow-overflow`, or `unsafe-*` bypasses, and never delete interactive widgets to pass verification.",
    "5. Verify changes before finishing:",
    "   - Static check: `npx @sakimyto/kiku check src --format pretty`",
    "   - Live DOM state crawl: `npx -y -p @sakimyto/kiku -p playwright-core kiku verify <url> --crawl --viewports 1280x800,375x812`",
    "   - Contract changes: `npx @sakimyto/kiku diff <old> <new> --fail-on-breaking`",
    "   - MCP resources/tools: read `kiku://contract/compact`, then run `kiku_verify` (`{ url, crawl: true }` or `{ url }` with automatic session `delta`) / `kiku_probe_widget`",
    '   - For a page or widget repair, use format "changes" and repeat with only { recheck }. Keep open findings on same. Retry incomplete runs. Apply removed and upsert only to the matching base and check both errors and warnings.',
    "",
    "## Active Contract Cheatsheet",
    "```text",
    formatCompactContract(contract),
    "```",
    "",
  ].join("\n");

  if (target === "cursor") {
    return [
      "---",
      "description: Kiku UI design contract rules and WCAG/layout invariants",
      "globs:",
      '  - "**/*.tsx"',
      '  - "**/*.jsx"',
      '  - "**/*.html"',
      '  - "**/*.astro"',
      '  - "**/*.svelte"',
      '  - "**/*.vue"',
      "alwaysApply: true",
      "---",
      "",
      body,
    ].join("\n");
  }

  return body;
}

export interface WriteAiRulesResult {
  readonly createdFiles: readonly string[];
  readonly skippedFiles: readonly string[];
}

/** Write AI coding rules files (`AGENTS.md`, `CLAUDE.md`, `.cursor/rules/kiku.mdc`, `.github/copilot-instructions.md`). */
export function writeAiRulesFiles(
  dir: string,
  contract: CompiledContract,
  target: AiRulesTarget | "all",
  options: { readonly force?: boolean } = {}
): WriteAiRulesResult {
  const absDir = resolve(dir);
  const createdFiles: string[] = [];
  const skippedFiles: string[] = [];

  const targets: ReadonlyArray<readonly [string, AiRulesTarget]> =
    target === "all"
      ? [
          ["AGENTS.md", "agents"],
          [join(".cursor", "rules", "kiku.mdc"), "cursor"],
        ]
      : [
          [
            target === "agents"
              ? "AGENTS.md"
              : target === "claude"
                ? "CLAUDE.md"
                : target === "cursor"
                  ? join(".cursor", "rules", "kiku.mdc")
                  : join(".github", "copilot-instructions.md"),
            target,
          ],
        ];

  for (const [relPath, kind] of targets) {
    const outPath = join(absDir, relPath);
    if (existsSync(outPath) && !options.force) {
      skippedFiles.push(outPath);
      continue;
    }
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, generateAiRules(contract, kind));
    createdFiles.push(outPath);
  }

  return { createdFiles, skippedFiles };
}
