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

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function mapRawZIndexToLayer(rawToken: string, layers: readonly string[]): string {
  const m = rawToken.match(/^z-(?:\[(\d+)\]|(\d+))$/);
  const numeric = m ? Number(m[1] ?? m[2]) : 20;
  const preferred =
    numeric <= 10
      ? "base"
      : numeric <= 20
        ? "sticky"
        : numeric <= 30
          ? "popover"
          : numeric <= 40
            ? "backdrop"
            : numeric <= 50
              ? "modal"
              : "toast";
  if (layers.includes(preferred)) return `layer-${preferred}`;
  const fallback = layers[Math.min(layers.length - 1, 2)] ?? layers[0] ?? "base";
  return `layer-${fallback}`;
}

/** Deterministically apply safe single-line fixes for mechanical static violations (never adds ignore bypasses). */
export function applyStaticFixes(options: {
  readonly files: readonly string[];
  readonly diagnostics: readonly StaticDiagnostic[];
  readonly contract: CompiledContract;
  readonly cwd: string;
  readonly write: boolean;
}): StaticFixResult {
  const fileByRelOrAbs = new Map<string, string>();
  for (const abs of options.files) {
    const resolvedAbs = resolve(abs);
    fileByRelOrAbs.set(resolvedAbs, resolvedAbs);
    const rel = resolvedAbs.startsWith(resolve(options.cwd) + "/")
      ? resolvedAbs.slice(resolve(options.cwd).length + 1)
      : abs;
    fileByRelOrAbs.set(rel, resolvedAbs);
  }

  const diagsByAbsFile = new Map<string, StaticDiagnostic[]>();
  for (const d of options.diagnostics) {
    if (d.code === "ANTI_HACK_REGRESSION") continue;
    if (
      d.code !== "TREE_CONTRAST_FAIL" &&
      d.code !== "RAW_ZINDEX_FORBIDDEN" &&
      d.code !== "CONFLICTING_UTILITY"
    ) {
      continue;
    }
    const targetAbs = fileByRelOrAbs.get(d.file) ?? fileByRelOrAbs.get(resolve(options.cwd, d.file));
    if (!targetAbs || !existsSync(targetAbs)) continue;
    const list = diagsByAbsFile.get(targetAbs) ?? [];
    list.push(d);
    diagsByAbsFile.set(targetAbs, list);
  }

  const patches: AppliedFixPatch[] = [];
  let filesModified = 0;

  for (const [absFile, diags] of diagsByAbsFile.entries()) {
    const original = readFileSync(absFile, "utf8");
    const lines = original.split("\n");
    let modifiedFile = false;

    const sortedDiags = [...diags].sort((a, b) => a.line - b.line);
    for (const d of sortedDiags) {
      const idx = d.line - 1;
      if (idx < 0 || idx >= lines.length) continue;
      const lineBefore = lines[idx]!;
      let lineAfter = lineBefore;

      if (d.code === "TREE_CONTRAST_FAIL") {
        const replacement = d.allowedReplacements?.[0]?.token;
        const inkRaw = d.context?.["ink"];
        let currentInkToken: string | null = null;
        if (typeof inkRaw === "string" && inkRaw.startsWith("ink.")) {
          currentInkToken = `text-ink-${inkRaw.slice("ink.".length).split(" ")[0]}`;
        }
        if (replacement) {
          if (currentInkToken && lineAfter.includes(currentInkToken)) {
            lineAfter = lineAfter.replace(
              new RegExp(`(?<![\\w-])${escapeRegExp(currentInkToken)}(?![\\w-])`),
              replacement
            );
          } else {
            lineAfter = lineAfter.replace(/(?<![\w-])text-ink-[a-z0-9-]+(?![\w-])/, replacement);
          }
        }
      } else if (d.code === "RAW_ZINDEX_FORBIDDEN") {
        const m = d.message.match(/Raw z-index "([^"]+)"/);
        const rawTok = m?.[1];
        if (rawTok && lineAfter.includes(rawTok)) {
          const layerToken = mapRawZIndexToLayer(rawTok, options.contract.layers.order);
          lineAfter = lineAfter.replace(
            new RegExp(`(?<![\\w-])${escapeRegExp(rawTok)}(?![\\w-])`),
            layerToken
          );
        }
      } else if (d.code === "CONFLICTING_UTILITY") {
        const firstTok = d.context?.["first"];
        if (typeof firstTok === "string") {
          const escaped = escapeRegExp(firstTok);
          const pat = new RegExp(`(?:(?<=["'\\s])${escaped}\\s+|\\s+${escaped}(?=["'\\s]))`);
          if (pat.test(lineAfter)) {
            lineAfter = lineAfter.replace(pat, "");
          }
        }
      }

      if (lineAfter !== lineBefore) {
        lines[idx] = lineAfter;
        modifiedFile = true;
        patches.push({
          file: d.file,
          line: d.line,
          code: d.code,
          before: lineBefore.trim(),
          after: lineAfter.trim(),
        });
      }
    }

    if (modifiedFile) {
      filesModified++;
      if (options.write) {
        writeFileSync(absFile, lines.join("\n"));
      }
    }
  }

  return {
    write: options.write,
    filesModified,
    fixesApplied: patches.length,
    patches,
  };
}
