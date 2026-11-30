import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { formatCompactContract } from "./contract.ts";
import type { CompiledContract } from "./types.ts";

export type AiRulesTarget = "agents" | "claude" | "cursor" | "copilot";

const TARGET_HEADER: Readonly<Record<AiRulesTarget, string>> = {
  agents: "# AGENTS.md — Kiku UI Contract Rules",
  claude: "# CLAUDE.md — Kiku UI Contract Rules",
  cursor: "# Kiku UI Contract Rules",
  copilot: "# GitHub Copilot Instructions — Kiku UI Contract Rules",
};

const TARGET_FILE: Readonly<Record<AiRulesTarget, string>> = {
  agents: "AGENTS.md",
  claude: "CLAUDE.md",
  cursor: join(".cursor", "rules", "kiku.mdc"),
  copilot: join(".github", "copilot-instructions.md"),
};

/** Generate ready-to-drop AI coding rules markdown (or Cursor `.mdc`) from a compiled contract. */
export function generateAiRules(contract: CompiledContract, target: AiRulesTarget): string {
  const body = `${TARGET_HEADER[target]}

Follow this project's compiled \`kiku\` UI contract. Do not guess styling tokens or z-index layers.

## Mandatory UI Rules
1. Use \`kiku(role, variants, layout)\` (or standard \`<kiku-dialog>\`, \`<kiku-popover>\`, \`<kiku-tabs>\`, \`<kiku-menu>\`, \`<kiku-accordion>\`, \`<kiku-toast>\` elements) instead of repeating visual utility strings.
2. Never invent raw colors (\`bg-[#...]\`, \`#hex\`, \`rgb(...)\`) or raw \`z-*\` classes. Use contract \`bg-surface-*\`, \`text-ink-*\`, \`border-border-*\`, and \`layer-*\` tokens.
3. Prefer RTL-safe logical spacing (\`ps-*\`, \`pe-*\`, \`ms-*\`, \`me-*\`, \`start-*\`, \`end-*\`, \`text-start\`) and \`@layer kiku.layout\` utilities for layout composition.
4. Never add \`data-kiku-ignore\`, \`data-allow-overflow\`, or \`unsafe-*\` bypasses, and never delete interactive widgets to pass verification.
5. Verify changes before finishing:
   - Static check: \`npx kiku check src --format pretty\`
   - Live DOM state crawl: \`npx kiku verify <url> --viewports 1280x800,375x812\`
   - Contract changes: \`npx kiku diff <old> <new> --fail-on-breaking\`
   - MCP resources/tools: read \`kiku://contract/compact\`, then run \`kiku_verify\` / \`kiku_probe_widget\`

## Active Contract Cheatsheet
\`\`\`text
${formatCompactContract(contract)}
\`\`\`
`;
  if (target !== "cursor") return body;
  return `---\ndescription: Kiku UI design contract rules and WCAG/layout invariants\nglobs:\n  - "**/*.tsx"\n  - "**/*.jsx"\n  - "**/*.html"\n  - "**/*.astro"\n  - "**/*.svelte"\n  - "**/*.vue"\nalwaysApply: true\n---\n\n${body}`;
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
  const kinds: readonly AiRulesTarget[] = target === "all" ? ["agents", "cursor"] : [target];
  for (const kind of kinds) {
    const outPath = join(absDir, TARGET_FILE[kind]);
    if (existsSync(outPath) && !options.force) { skippedFiles.push(outPath); continue; }
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, generateAiRules(contract, kind));
    createdFiles.push(outPath);
  }
  return { createdFiles, skippedFiles };
}
