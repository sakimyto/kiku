import { existsSync, realpathSync, readFileSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { isWithin } from "./source-walker.ts";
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
  const root = realpathSync(options.cwd);
  for (const abs of options.files) {
    const resolvedAbs = resolve(options.cwd, abs);
    if (!existsSync(resolvedAbs)) continue;
    const target = realpathSync(resolvedAbs);
    if (!isWithin(root, target)) continue;
    fileByRelOrAbs.set(resolvedAbs, target);
    if (isWithin(options.cwd, resolvedAbs)) fileByRelOrAbs.set(relative(options.cwd, resolvedAbs), target);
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
    const lines = original.split(/(\r?\n)/);
    let modifiedFile = false;

    // Group CONFLICTING_UTILITY diagnostics on the same element, CSS property group, and variant
    // prefix so 3+ or repeated conflicting utilities converge to the last winner in one pass
    // without merging unrelated variant states or splitting colons inside arbitrary values.
    const extractVariantPrefix = (tok: string): string => {
      let depth = 0;
      let lastColon = -1;
      for (let i = 0; i < tok.length; i++) {
        const ch = tok[i];
        if (ch === "[") depth++;
        else if (ch === "]" && depth > 0) depth--;
        else if (ch === ":" && depth === 0) lastColon = i;
      }
      return lastColon >= 0 ? tok.slice(0, lastColon + 1) : "";
    };
    const conflictKey = (d: StaticDiagnostic): string => {
      const prop =
        typeof d.context?.["group"] === "string"
          ? d.context["group"]
          : (d.message.match(/Conflicting utilities for "([^"]+)"/)?.[1] ?? "");
      const first = typeof d.context?.["first"] === "string" ? d.context["first"] : "";
      return `${d.line}:${d.col}:${prop}:${extractVariantPrefix(first)}`;
    };
    const conflictSets = new Map<string, Set<string>>();
    for (const d of diags) {
      if (d.code !== "CONFLICTING_UTILITY") continue;
      const key = conflictKey(d);
      const set = conflictSets.get(key) ?? new Set<string>();
      for (const tok of [d.context?.["first"], d.context?.["second"]]) {
        if (typeof tok === "string") set.add(tok);
      }
      conflictSets.set(key, set);
    }

    const sortedDiags = [...diags].sort((a, b) => a.line - b.line || b.col - a.col);
    for (const d of sortedDiags) {
      const idx = (d.line - 1) * 2;
      if (idx < 0 || idx >= lines.length) continue;
      const lineBefore = lines[idx]!;
      // Diagnostics identify an element. Preserve offsets to its left and never
      // consume a matching utility from a different element on the same line.
      const elementStart = Math.max(0, d.col - 1);
      const element = lineBefore.slice(elementStart);
      // Skip quoted values of preceding attributes, even if they contain
      // text resembling markup. Never rewrite an expression or element text.
      const tokens = /(?:\sclass(?:Name)?\s*=\s*(?:\{\s*)?)(["'])(.*?)\1|"(?:[^"]*)"|'(?:[^']*)'|[<>]/g;
      let start = -1;
      let end = -1;
      for (const match of element.matchAll(tokens)) {
        if (match[1]) {
          end = elementStart + match.index! + match[0].length;
          start = end - match[2]!.length - 2;
          break;
        }
        if (match[0] === ">" || (match[0] === "<" && match.index !== 0)) break;
      }
      if (start < 0) continue;
      const segment = lineBefore.slice(start, end);
      let lineAfter = segment;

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
              new RegExp(`(?<=["'\\s])${escapeRegExp(currentInkToken)}(?=["'\\s])`),
              replacement
            );
          } else if (!currentInkToken) {
            lineAfter = lineAfter.replace(/(?<=["'\s])text-ink-[a-z0-9-]+(?=["'\s])/, replacement);
          }
        }
      } else if (d.code === "RAW_ZINDEX_FORBIDDEN") {
        const m = d.message.match(/Raw z-index "([^"]+)"/);
        const rawTok = m?.[1];
        if (rawTok) {
          const layerToken = mapRawZIndexToLayer(rawTok, options.contract.layers.order);
          lineAfter = lineAfter.replace(
            new RegExp(`(?<=["'\\s])${escapeRegExp(rawTok)}(?=["'\\s])`),
            layerToken
          );
        }
      } else if (d.code === "CONFLICTING_UTILITY") {
        const groupSet = conflictSets.get(conflictKey(d));
        const targetSet =
          groupSet && groupSet.size > 1
            ? groupSet
            : new Set(
                [d.context?.["first"], d.context?.["second"]].filter(
                  (t): t is string => typeof t === "string"
                )
              );
        if (targetSet.size > 1) {
          const quote = lineAfter[0]!;
          const inner = lineAfter.slice(1, -1);
          const classTokens = inner.trim() ? inner.trim().split(/\s+/) : [];
          let lastWinnerIdx = -1;
          for (let i = 0; i < classTokens.length; i++) {
            if (targetSet.has(classTokens[i]!)) lastWinnerIdx = i;
          }
          if (lastWinnerIdx >= 0) {
            const leading = inner.match(/^\s*/)?.[0] ?? "";
            const trailing = inner.match(/\s*$/)?.[0] ?? "";
            const kept = classTokens.filter((tok, i) => !targetSet.has(tok) || i === lastWinnerIdx);
            if (kept.length !== classTokens.length) {
              lineAfter = `${quote}${leading}${kept.join(" ")}${trailing}${quote}`;
            }
          }
        }
      }

      if (lineAfter !== segment) {
        lineAfter = lineBefore.slice(0, start) + lineAfter + lineBefore.slice(end);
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
        writeFileSync(absFile, lines.join(""));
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
