import type { OracleViolation } from "./types.ts";

export interface RuntimeFixProposal {
  readonly violationId: string;
  readonly code: OracleViolation["code"];
  readonly file: string | null;
  readonly line: number | null;
  readonly confidence: "high" | "medium" | "manual";
  readonly patchAvailable: boolean;
  readonly applied: boolean;
  readonly beforeLine: string | null;
  readonly afterLine: string | null;
  readonly unifiedDiff: string | null;
  readonly context: string | null;
  readonly suggestedActions: readonly string[];
  readonly nextStep: string;
}

export interface ParsedSourceHint {
  readonly file: string;
  readonly line: number;
}

/** Parse `path/to/file.tsx:42` or `path/to/file.tsx:42:7` (rejecting URLs like `http://localhost:3000`). */
export function parseSourceHint(sourceHint: string | null | undefined): ParsedSourceHint | null {
  if (!sourceHint || !sourceHint.trim()) return null;
  const trimmed = sourceHint.trim();
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) return null;
  const match = /^(.*?):(\d+)(?::\d+)?$/.exec(trimmed);
  if (!match?.[1] || !match[2]) return null;
  const line = Number.parseInt(match[2], 10);
  if (!Number.isInteger(line) || line < 1) return null;
  return { file: match[1], line };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const ARIA_BOOL_LIKE_ATTRS = new Set([
  "aria-expanded",
  "aria-hidden",
  "aria-disabled",
  "aria-selected",
  "aria-checked",
  "aria-pressed",
  "aria-busy",
  "aria-modal",
  "aria-readonly",
  "aria-required",
  "aria-multiline",
  "aria-multiselectable",
  "aria-atomic",
  "aria-current",
  "aria-invalid",
  "aria-haspopup",
]);

function normalizeInvalidAriaValue(attr: string, rawVal: string): string | null {
  const lower = rawVal.trim().toLowerCase();
  if (attr === "aria-live") {
    if (lower === "normal" || lower === "on" || lower === "yes" || lower === "true") return "polite";
    if (lower === "none" || lower === "no" || lower === "false") return "off";
    return null;
  }
  if (attr === "aria-orientation") {
    if (lower === "row" || lower === "x") return "horizontal";
    if (lower === "column" || lower === "col" || lower === "y") return "vertical";
    return null;
  }
  if (!ARIA_BOOL_LIKE_ATTRS.has(attr)) return null;
  if (["yes", "1", "on", "active", "open", "expanded", "checked", "selected"].includes(lower)) return "true";
  if (["no", "0", "off", "inactive", "closed", "collapsed", "unchecked", "unselected"].includes(lower)) return "false";
  return null;
}

interface OpeningTagSpan {
  readonly tag: string;
  readonly start: number;
  readonly end: number;
  readonly nameEnd: number;
  readonly raw: string;
}

/** Collect all lowercase HTML opening tags `<tag ...>` on a line (skipping TypeScript generics like `Array<Item>`). */
function scanHtmlOpeningTags(line: string): OpeningTagSpan[] {
  const tags: OpeningTagSpan[] = [];
  let i = 0;
  while (i < line.length) {
    const lt = line.indexOf("<", i);
    if (lt < 0) break;
    // Skip TypeScript generics like `Array<item>` when `<` follows an identifier char.
    if (lt > 0 && /[\w$]/.test(line[lt - 1]!)) {
      i = lt + 1;
      continue;
    }
    const nameMatch = /^<([a-z][a-z0-9-]*)(?=[\s/>])/.exec(line.slice(lt));
    if (!nameMatch) {
      i = lt + 1;
      continue;
    }
    let j = lt + nameMatch[0].length;
    let quote: string | null = null;
    let braceDepth = 0;
    while (j < line.length) {
      const ch = line[j]!;
      if (quote) {
        if (ch === "\\" && j + 1 < line.length) {
          j += 2;
          continue;
        }
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
      } else if (ch === "{") {
        braceDepth++;
      } else if (ch === "}" && braceDepth > 0) {
        braceDepth--;
      } else if (ch === ">" && braceDepth === 0) {
        break;
      }
      j++;
    }
    if (j >= line.length) break;
    const end = j + 1;
    tags.push({
      tag: nameMatch[1]!,
      start: lt,
      end,
      nameEnd: lt + nameMatch[0].length,
      raw: line.slice(lt, end),
    });
    i = end;
  }
  return tags;
}

/**
 * Resolve the single unambiguous opening tag on `line` corresponding to `violation.target`.
 * Returns `null` when multiple opening tags exist and the violating element cannot be uniquely identified.
 */
function findTargetOpeningTag(line: string, violation: OracleViolation): OpeningTagSpan | null {
  const tags = scanHtmlOpeningTags(line);
  if (tags.length === 0) return null;
  if (tags.length === 1) return tags[0]!;

  // 1. Try matching by the final `#id` segment in the selector (e.g. `form #save`).
  const selector = violation.target.selector ?? "";
  const idMatches = [...selector.matchAll(/#([a-zA-Z_][\w-]*)/g)];
  const targetId = idMatches.length > 0 ? idMatches[idMatches.length - 1]![1] : undefined;
  if (targetId) {
    const idRe = new RegExp(`(?<![\\w-])id\\s*=\\s*(["'])${escapeRegExp(targetId)}\\1`);
    const byId = tags.filter((t) => idRe.test(t.raw));
    return byId.length === 1 ? byId[0]! : null;
  }

  // 2. Try matching by explicit tag name from the final selector segment or ARIA role.
  const role = violation.target.role ?? "";
  const lastSegment = selector.split(/[\s>+~]+/).filter(Boolean).pop() ?? "";
  const selectorTagMatch = /^([a-z][a-z0-9-]*)/.exec(lastSegment);
  const preferredTag =
    selectorTagMatch?.[1] ?? (/^[a-z][a-z0-9-]*$/.test(role) ? role : undefined);
  if (preferredTag) {
    const byTag = tags.filter((t) => t.tag === preferredTag);
    if (byTag.length === 1) return byTag[0]!;
  }

  return null;
}

function rewriteClassTokensInTag(
  tagRaw: string,
  nameLen: number,
  transform: (existing: readonly string[]) => readonly string[],
  isJsx: boolean,
): string | null {
  const attrPattern = /(?<![\w-])(className|class)\s*=\s*(["'])([^"']*)\2/;
  const match = attrPattern.exec(tagRaw);
  if (match) {
    const existing = match[3]!.split(/\s+/).filter(Boolean);
    const next = transform(existing);
    const nextVal = next.join(" ");
    if (nextVal === existing.join(" ")) return null;
    return (
      tagRaw.slice(0, match.index) +
      `${match[1]}=${match[2]}${nextVal}${match[2]}` +
      tagRaw.slice(match.index + match[0].length)
    );
  }
  // Never emit a duplicate className/class attribute when the element uses a dynamic JSX expression.
  if (/(?<![\w-])(?:className|class)\s*=/.test(tagRaw)) return null;
  const next = transform([]);
  if (next.length === 0) return null;
  const attr = isJsx ? "className" : "class";
  return `${tagRaw.slice(0, nameLen)} ${attr}="${next.join(" ")}"${tagRaw.slice(nameLen)}`;
}

function insertClassTokensInTag(tagRaw: string, nameLen: number, tokens: readonly string[], isJsx: boolean): string | null {
  return rewriteClassTokensInTag(
    tagRaw,
    nameLen,
    (existing) => [...existing, ...tokens.filter((tok) => !existing.includes(tok))],
    isJsx,
  );
}

function spliceTag(line: string, span: OpeningTagSpan, nextTagRaw: string): string {
  return line.slice(0, span.start) + nextTagRaw + line.slice(span.end);
}

function patchLineForViolation(
  violation: OracleViolation,
  line: string,
  isJsx: boolean,
): { after: string; confidence: "high" | "medium" } | null {
  const targetTag = findTargetOpeningTag(line, violation);
  // Scope edits to the target opening tag whenever any `<` appears on the line,
  // avoiding cross-element edits on multi-element lines.
  const hasMarkup = line.includes("<");
  if (hasMarkup && !targetTag) return null;
  const scope = targetTag ? targetTag.raw : line;
  const finish = (nextScope: string, confidence: "high" | "medium") =>
    nextScope !== scope
      ? { after: targetTag ? spliceTag(line, targetTag, nextScope) : nextScope, confidence }
      : null;

  switch (violation.code) {
    case "POSITIVE_TABINDEX": {
      const jsxReplaced = scope.replace(/(?<![\w-])tabIndex\s*=\s*\{\s*[+]?0*[1-9]\d*\s*\}/, "tabIndex={0}");
      if (jsxReplaced !== scope) return finish(jsxReplaced, "high");
      const htmlReplaced = scope.replace(/(?<![\w-])(tabindex)\s*=\s*(["'])\s*[+]?0*[1-9]\d*\s*\2/i, "$1=$20$2");
      if (htmlReplaced !== scope) return finish(htmlReplaced, "high");
      return null;
    }
    case "INVALID_ARIA_STATE": {
      const attr = typeof violation.measured["attribute"] === "string" ? violation.measured["attribute"] : "";
      const badVal = typeof violation.measured["value"] === "string" ? violation.measured["value"] : "";
      if (!attr || !badVal) return null;
      const fixedVal = normalizeInvalidAriaValue(attr, badVal);
      if (!fixedVal) return null;
      const re = new RegExp(`(?<![\\w-])(${escapeRegExp(attr)}\\s*=\\s*)(["'])\\s*${escapeRegExp(badVal)}\\s*\\2`);
      const replaced = scope.replace(re, `$1$2${fixedVal}$2`);
      return finish(replaced, "high");
    }
    case "MISSING_ACCESSIBLE_NAME": {
      if (!targetTag) return null;
      if (/(?<![\w-])aria-label\s*=/.test(targetTag.raw)) return null;
      const idMatch = /(?<![\w-])(?:id|name|title)\s*=\s*(["'])([^"']+)\1/.exec(targetTag.raw);
      if (!idMatch?.[2]) return null;
      const label = idMatch[2].replace(/[-_]+/g, " ").trim().replace(/\b\w/g, (c) => c.toUpperCase());
      if (!label) return null;
      const nameLen = targetTag.nameEnd - targetTag.start;
      const nextTag = `${targetTag.raw.slice(0, nameLen)} aria-label="${label}"${targetTag.raw.slice(nameLen)}`;
      return finish(nextTag, "medium");
    }
    case "TAP_TARGET_TOO_SMALL": {
      if (!targetTag) return null;
      const nameLen = targetTag.nameEnd - targetTag.start;
      const nextTag = insertClassTokensInTag(targetTag.raw, nameLen, ["min-h-11", "min-w-11"], isJsx);
      return nextTag ? finish(nextTag, "medium") : null;
    }
    case "COMPUTED_CONTRAST_FAIL": {
      const joined = violation.fixHint.suggestedActions.join(" ");
      const inkMatch = /\b(text-ink-[a-z0-9-]+)\b/.exec(joined);
      const recommended = inkMatch?.[1];
      if (!recommended) return null;
      const attrPattern = /(?<![\w-])(className|class)\s*=\s*(["'])([^"']*)\2/;
      const match = attrPattern.exec(scope);
      if (!match) return null;
      const tokens = match[3]!.split(/\s+/).filter(Boolean);
      if (tokens.includes(recommended)) return null;
      const isTextColorTok = (tok: string) =>
        /^(?:dark:)?text-(?:ink-|\[#|white(?:\/\d+)?$|black(?:\/\d+)?$|[a-z]+-\d+(?:\/\d+)?$)/.test(tok);
      let inserted = false;
      const nextTokens: string[] = [];
      for (const tok of tokens) {
        if (isTextColorTok(tok)) {
          if (!inserted) {
            nextTokens.push(recommended);
            inserted = true;
          }
          continue;
        }
        nextTokens.push(tok);
      }
      if (!inserted) nextTokens.push(recommended);
      const nextVal = nextTokens.join(" ");
      if (nextVal === match[3]) return null;
      const nextScope =
        scope.slice(0, match.index) +
        `${match[1]}=${match[2]}${nextVal}${match[2]}` +
        scope.slice(match.index + match[0].length);
      return finish(nextScope, "medium");
    }
    case "OVERLAY_OCCLUDED": {
      const attrPattern = /(?<![\w-])(className|class)\s*=\s*(["'])([^"']*)\2/;
      const match = attrPattern.exec(scope);
      if (!match) return null;
      const tokens = match[3]!.split(/\s+/).filter(Boolean);
      const hasLayerModal = tokens.includes("layer-modal");
      let changed = false;
      const nextTokens: string[] = [];
      for (const tok of tokens) {
        if (/^-?z-(?:\[-?\d+\]|\d+)$/.test(tok)) {
          changed = true;
          if (!hasLayerModal && !nextTokens.includes("layer-modal")) {
            nextTokens.push("layer-modal");
          }
          continue;
        }
        nextTokens.push(tok);
      }
      if (!changed) return null;
      const nextScope =
        scope.slice(0, match.index) +
        `${match[1]}=${match[2]}${nextTokens.join(" ")}${match[2]}` +
        scope.slice(match.index + match[0].length);
      return finish(nextScope, "medium");
    }
    case "FOCUS_RING_INVISIBLE": {
      if (!targetTag) return null;
      const nameLen = targetTag.nameEnd - targetTag.start;
      const isSuppressOutline = (tok: string) =>
        /^(?:(?:focus|focus-visible):)?outline-(?:none|0)$/.test(tok);
      const nextTag = rewriteClassTokensInTag(
        targetTag.raw,
        nameLen,
        (existing) => {
          const kept = existing.filter((tok) => !isSuppressOutline(tok));
          if (!kept.some((tok) => /^focus-visible:(?:outline|ring)-/.test(tok))) {
            kept.push("focus-visible:outline-2");
          }
          return kept;
        },
        isJsx,
      );
      return nextTag ? finish(nextTag, "medium") : null;
    }
    case "REDUCED_MOTION_IGNORED": {
      if (!targetTag) return null;
      const nameLen = targetTag.nameEnd - targetTag.start;
      const nextTag = rewriteClassTokensInTag(
        targetTag.raw,
        nameLen,
        (existing) => {
          const hasAnim = existing.some((tok) => /^animate-/.test(tok));
          const hasTrans = existing.some((tok) => /^transition(?:$|-)/.test(tok));
          const add: string[] = [];
          if (hasTrans || !hasAnim) add.push("motion-reduce:transition-none");
          if (hasAnim || !hasTrans) add.push("motion-reduce:animate-none");
          return [...existing, ...add.filter((tok) => !existing.includes(tok))];
        },
        isJsx,
      );
      return nextTag ? finish(nextTag, "medium") : null;
    }
    case "BROKEN_MEDIA": {
      if (!targetTag || targetTag.tag !== "img") return null;
      if (violation.measured["reason"] !== "aspect-ratio-distortion") return null;
      const nameLen = targetTag.nameEnd - targetTag.start;
      const nextTag = rewriteClassTokensInTag(
        targetTag.raw,
        nameLen,
        (existing) => {
          const kept = existing.filter((tok) => tok !== "object-fill");
          if (!kept.some((tok) => /^object-(?:cover|contain|scale-down|none)$/.test(tok))) {
            kept.push("object-cover");
          }
          return kept;
        },
        isJsx,
      );
      return nextTag ? finish(nextTag, "medium") : null;
    }
    case "HORIZONTAL_SCROLL":
    case "VIEWPORT_CLIPPING": {
      if (!targetTag) return null;
      const nameLen = targetTag.nameEnd - targetTag.start;
      const nextTag = rewriteClassTokensInTag(
        targetTag.raw,
        nameLen,
        (existing) =>
          existing.some((tok) => /^max-w-/.test(tok)) ? existing : [...existing, "max-w-full"],
        isJsx,
      );
      return nextTag ? finish(nextTag, "medium") : null;
    }
    default:
      return null;
  }
}

export function proposeRuntimeFixFromText(options: {
  readonly violation: OracleViolation;
  readonly filePath: string | null;
  readonly line: number | null;
  readonly sourceText: string | null;
}): { readonly proposal: RuntimeFixProposal; readonly updatedSource: string | null } {
  const { violation, filePath, line, sourceText } = options;
  const nextStep = `Re-verify with kiku_probe_widget({ url, triggerSelector: ${JSON.stringify(violation.target.selector)} }) or kiku_verify.`;

  if (!filePath || !line || sourceText === null) {
    return {
      proposal: {
        violationId: violation.id,
        code: violation.code,
        file: filePath,
        line,
        confidence: "manual",
        patchAvailable: false,
        applied: false,
        beforeLine: null,
        afterLine: null,
        unifiedDiff: null,
        context: null,
        suggestedActions: violation.fixHint.suggestedActions,
        nextStep,
      },
      updatedSource: null,
    };
  }

  const eol = sourceText.includes("\r\n") ? "\r\n" : "\n";
  const lines = sourceText.split(/\r?\n/);
  const idx = line - 1;
  if (idx < 0 || idx >= lines.length) {
    return {
      proposal: {
        violationId: violation.id,
        code: violation.code,
        file: filePath,
        line,
        confidence: "manual",
        patchAvailable: false,
        applied: false,
        beforeLine: null,
        afterLine: null,
        unifiedDiff: null,
        context: null,
        suggestedActions: violation.fixHint.suggestedActions,
        nextStep,
      },
      updatedSource: null,
    };
  }

  const start = Math.max(0, idx - 2);
  const end = Math.min(lines.length, idx + 3);
  const context = lines
    .slice(start, end)
    .map((text, offset) => `${start + offset + 1}: ${text}`)
    .join("\n");

  const beforeLine = lines[idx]!;
  const isJsx = /\.[jt]sx$/i.test(filePath);
  const patched = patchLineForViolation(violation, beforeLine, isJsx);
  if (!patched || patched.after === beforeLine) {
    return {
      proposal: {
        violationId: violation.id,
        code: violation.code,
        file: filePath,
        line,
        confidence: "manual",
        patchAvailable: false,
        applied: false,
        beforeLine,
        afterLine: null,
        unifiedDiff: null,
        context,
        suggestedActions: violation.fixHint.suggestedActions,
        nextStep,
      },
      updatedSource: null,
    };
  }

  const nextLines = [...lines];
  nextLines[idx] = patched.after;
  const updatedSource = nextLines.join(eol);
  const unifiedDiff = [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -${line},1 +${line},1 @@`,
    `-${beforeLine}`,
    `+${patched.after}`,
  ].join("\n");

  return {
    proposal: {
      violationId: violation.id,
      code: violation.code,
      file: filePath,
      line,
      confidence: patched.confidence,
      patchAvailable: true,
      applied: false,
      beforeLine,
      afterLine: patched.after,
      unifiedDiff,
      context,
      suggestedActions: violation.fixHint.suggestedActions,
      nextStep,
    },
    updatedSource,
  };
}
