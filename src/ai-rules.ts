import { existsSync, lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { formatCompactContract } from "./contract.ts";
import type { CompiledContract } from "./types.ts";

export type AiRulesTarget = "agents" | "claude" | "cursor" | "copilot";

export type InitContractMode = "contract" | "oracle-only";

export function generateAiRules(
  contract: CompiledContract,
  target: AiRulesTarget,
  options: { readonly mode?: InitContractMode } = {}
): string {
  const oracleOnly = options.mode === "oracle-only";
  const title = oracleOnly ? "Kiku UI Verification Rules" : "Kiku UI Contract Rules";
  const headerByTarget: Readonly<Record<AiRulesTarget, string>> = {
    agents: `# AGENTS.md — ${title}`,
    claude: `# CLAUDE.md — ${title}`,
    cursor: `# ${title}`,
    copilot: `# GitHub Copilot Instructions — ${title}`,
  };

  const touchReview = "For modal touch scroll, use `--emulate-iphone` on both builds or recordings (MCP `emulateIPhone: true`).";
  const body = oracleOnly ? [
    headerByTarget[target],
    "",
    "Keep Tab and Shift+Tab inside modals. Escape closes the modal and returns focus to the opener.",
    "Keep focus visible and unobscured, prevent overlay clipping, and meet WCAG AA contrast.",
    "Never bypass checks with `data-kiku-ignore` or `unsafe-*`.",
    "",
    'Verify in a real browser with `kiku_verify` (MCP, `format: "changes"`). Repeat with only `{ recheck }`.',
    "Or run `kiku verify <url> --block-mutations always --crawl` on a local build.",
    "Compare one page with `--before-url` or `--save-actions` then `--compare-actions`. " + touchReview,
    "Treat `partial: true` (exit 3) as incomplete. Rerun before claiming a fix.",
    "",
  ].join("\n") : [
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
    "   - Live DOM state crawl: `npx -y -p @sakimyto/kiku -p playwright-core kiku verify <url> --block-mutations always --crawl --viewports 1280x800,375x812`",
    "   - Recheck the same interaction on disposable local builds. With both running, use `npx kiku verify <current-url> --before-url <base-url> --format json` on the same route at different ports.",
    "   - With one server, use `--save-actions <new-local-file>` before editing, then `--compare-actions <same-file>` at the exact same URL. Keep the original recording local.",
    "   - " + touchReview,
    "   - Report the action, target and viewport from actionReview. Only claim a repair for a compared, fixed check. Treat partial, missing, first observations and skipped actions as unverified. Recheck any remaining or new failure.",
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
      oracleOnly ? "description: Kiku UI verification rules" : "description: Kiku UI design contract rules and WCAG/layout invariants",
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
  target: AiRulesTarget | "all" | "default",
  options: { readonly force?: boolean; readonly mode?: InitContractMode } = {}
): WriteAiRulesResult {
  const absDir = resolve(dir);
  const createdFiles: string[] = [];
  const skippedFiles: string[] = [];

  const files: Record<AiRulesTarget, string> = {
    agents: "AGENTS.md",
    cursor: join(".cursor", "rules", "kiku.mdc"),
    claude: "CLAUDE.md",
    copilot: join(".github", "copilot-instructions.md"),
  };
  // Preserve the original bare --ai selection. Only explicit "all" opts
  // into creating the additional client files.
  const targets: AiRulesTarget[] = target === "all" ? ["agents", "cursor", "claude", "copilot"]
    : target === "default" ? ["agents", "cursor"] : [target];

  for (const kind of targets) {
    const relPath = files[kind];
    const outPath = join(absDir, relPath);
    let linked = false;
    for (let path = outPath; path !== absDir; path = dirname(path)) {
      if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
        linked = true;
        break;
      }
    }
    if (linked || (existsSync(outPath) && !options.force)) {
      skippedFiles.push(outPath);
      continue;
    }
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, generateAiRules(contract, kind, options), { flag: options.force ? "w" : "wx" });
    createdFiles.push(outPath);
  }

  return { createdFiles, skippedFiles };
}
