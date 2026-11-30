import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CompiledContract, StaticDiagnostic } from "./types.ts";

export interface AppliedFixPatch {
  readonly file: string;
  readonly line: number;
  readonly code: StaticDiagnostic["code"];
  readonly before: string;
  readonly after: string;
}

export interface StaticFixResult {
  readonly write: boolean;
  readonly filesModified: number;
  readonly fixesApplied: number;
  readonly patches: readonly AppliedFixPatch[];
}

const escRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function mapRawZIndexToLayer(rawToken: string, layers: readonly string[]): string {
  const m = rawToken.match(/^z-(?:\[(\d+)\]|(\d+))$/);
  const n = m ? Number(m[1] ?? m[2]) : 20;
  const pref = n <= 10 ? "base" : n <= 20 ? "sticky" : n <= 30 ? "popover" : n <= 40 ? "backdrop" : n <= 50 ? "modal" : "toast";
  return `layer-${layers.includes(pref) ? pref : (layers[Math.min(layers.length - 1, 2)] ?? layers[0] ?? "base")}`;
}

/** Deterministically apply safe single-line fixes for mechanical static violations (never adds ignore bypasses). */
export function applyStaticFixes(options: {
  readonly files: readonly string[];
  readonly diagnostics: readonly StaticDiagnostic[];
  readonly contract: CompiledContract;
  readonly cwd: string;
  readonly write: boolean;
}): StaticFixResult {
  const absCwd = resolve(options.cwd);
  const fileMap = new Map<string, string>();
  for (const abs of options.files) {
    const r = resolve(abs);
    fileMap.set(r, r);
    fileMap.set(r.startsWith(absCwd + "/") ? r.slice(absCwd.length + 1) : abs, r);
  }

  const diagsByFile = new Map<string, StaticDiagnostic[]>();
  for (const d of options.diagnostics) {
    if (d.code !== "TREE_CONTRAST_FAIL" && d.code !== "RAW_ZINDEX_FORBIDDEN" && d.code !== "CONFLICTING_UTILITY") continue;
    const target = fileMap.get(d.file) ?? fileMap.get(resolve(absCwd, d.file));
    if (!target || !existsSync(target)) continue;
    const list = diagsByFile.get(target) ?? [];
    list.push(d);
    diagsByFile.set(target, list);
  }

  const patches: AppliedFixPatch[] = [];
  let filesModified = 0;

  for (const [absFile, diags] of diagsByFile) {
    const lines = readFileSync(absFile, "utf8").split("\n");
    let modified = false;

    for (const d of [...diags].sort((a, b) => a.line - b.line)) {
      const idx = d.line - 1;
      if (idx < 0 || idx >= lines.length) continue;
      const before = lines[idx]!;
      let after = before;

      if (d.code === "TREE_CONTRAST_FAIL") {
        const rep = d.allowedReplacements?.[0]?.token;
        const inkRaw = d.context?.["ink"];
        const curInk = typeof inkRaw === "string" && inkRaw.startsWith("ink.") ? `text-ink-${inkRaw.slice(4).split(" ")[0]}` : null;
        if (rep) {
          after = curInk && after.includes(curInk)
            ? after.replace(new RegExp(`(?<![\\w-])${escRe(curInk)}(?![\\w-])`), rep)
            : after.replace(/(?<![\w-])text-ink-[a-z0-9-]+(?![\w-])/, rep);
        }
      } else if (d.code === "RAW_ZINDEX_FORBIDDEN") {
        const tok = d.message.match(/Raw z-index "([^"]+)"/)?.[1];
        if (tok && after.includes(tok)) {
          after = after.replace(new RegExp(`(?<![\\w-])${escRe(tok)}(?![\\w-])`), mapRawZIndexToLayer(tok, options.contract.layers.order));
        }
      } else if (d.code === "CONFLICTING_UTILITY") {
        const firstTok = d.context?.["first"];
        if (typeof firstTok === "string") {
          const e = escRe(firstTok);
          after = after.replace(new RegExp(`(?:(?<=["'\\s])${e}\\s+|\\s+${e}(?=["'\\s]))`), "");
        }
      }

      if (after !== before) {
        lines[idx] = after;
        modified = true;
        patches.push({ file: d.file, line: d.line, code: d.code, before: before.trim(), after: after.trim() });
      }
    }

    if (modified) {
      filesModified++;
      if (options.write) writeFileSync(absFile, lines.join("\n"));
    }
  }

  return { write: options.write, filesModified, fixesApplied: patches.length, patches };
}
