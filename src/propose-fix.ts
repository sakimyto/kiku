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

/** Find a lowercase HTML element opening tag (avoiding TypeScript generics like `Array<Item>`). */
function findHtmlOpeningTag(line: string, preferredTag?: string): RegExpExecArray | null {
  if (preferredTag && /^[a-z][a-z0-9-]*$/.test(preferredTag)) {
    const exact = new RegExp(`(?<![\\w$])<${escapeRegExp(preferredTag)}(?=[\\s/>])`).exec(line);
    if (exact) return exact;
  }
  return /(?<![\w$])<([a-z][a-z0-9-]*)(?=[\s/>])/.exec(line);
}

function insertClassTokens(line: string, tokens: readonly string[], isJsx: boolean, preferredTag?: string): string | null {
  const attrPattern = /(?<![\w-])(className|class)\s*=\s*(["'])([^"']*)\2/;
  const match = attrPattern.exec(line);
  if (match) {
    const existing = match[3]!.split(/\s+/).filter(Boolean);
    const missing = tokens.filter((tok) => !existing.includes(tok));
    if (missing.length === 0) return null;
    const nextVal = [...existing, ...missing].join(" ");
    return (
      line.slice(0, match.index) +
      `${match[1]}=${match[2]}${nextVal}${match[2]}` +
      line.slice(match.index + match[0].length)
    );
  }
  // Never emit a duplicate className/class attribute when the element uses a dynamic JSX expression.
  if (/(?<![\w-])(?:className|class)\s*=/.test(line)) return null;
  const tagMatch = findHtmlOpeningTag(line, preferredTag);
  if (!tagMatch) return null;
  const insertAt = tagMatch.index + tagMatch[0].length;
  const attr = isJsx ? "className" : "class";
  return `${line.slice(0, insertAt)} ${attr}="${tokens.join(" ")}"${line.slice(insertAt)}`;
}

function patchLineForViolation(
  violation: OracleViolation,
  line: string,
  isJsx: boolean,
): { after: string; confidence: "high" | "medium" } | null {
  const role = violation.target.role ?? "";
  const preferredTag = /^[a-z][a-z0-9-]*$/.test(role) ? role : undefined;
  switch (violation.code) {
    case "POSITIVE_TABINDEX": {
      const jsxReplaced = line.replace(/(?<![\w-])tabIndex\s*=\s*\{\s*[+]?0*[1-9]\d*\s*\}/, "tabIndex={0}");
      if (jsxReplaced !== line) return { after: jsxReplaced, confidence: "high" };
      const htmlReplaced = line.replace(/(?<![\w-])(tabindex)\s*=\s*(["'])\s*[+]?0*[1-9]\d*\s*\2/i, "$1=$20$2");
      if (htmlReplaced !== line) return { after: htmlReplaced, confidence: "high" };
      return null;
    }
    case "INVALID_ARIA_STATE": {
      const attr = typeof violation.measured["attribute"] === "string" ? violation.measured["attribute"] : "";
      const badVal = typeof violation.measured["value"] === "string" ? violation.measured["value"] : "";
      if (!attr || !badVal) return null;
      const fixedVal = normalizeInvalidAriaValue(attr, badVal);
      if (!fixedVal) return null;
      const re = new RegExp(`(?<![\\w-])(${escapeRegExp(attr)}\\s*=\\s*)(["'])\\s*${escapeRegExp(badVal)}\\s*\\2`);
      const replaced = line.replace(re, `$1$2${fixedVal}$2`);
      return replaced !== line ? { after: replaced, confidence: "high" } : null;
    }
    case "MISSING_ACCESSIBLE_NAME": {
      if (/(?<![\w-])aria-label\s*=/.test(line)) return null;
      const tagMatch = findHtmlOpeningTag(line, preferredTag);
      if (!tagMatch) return null;
      const idMatch = /(?<![\w-])(?:id|name|title)\s*=\s*(["'])([^"']+)\1/.exec(line);
      if (!idMatch?.[2]) return null;
      const label = idMatch[2].replace(/[-_]+/g, " ").trim().replace(/\b\w/g, (c) => c.toUpperCase());
      if (!label) return null;
      const insertAt = tagMatch.index + tagMatch[0].length;
      const after = `${line.slice(0, insertAt)} aria-label="${label}"${line.slice(insertAt)}`;
      return { after, confidence: "medium" };
    }
    case "TAP_TARGET_TOO_SMALL": {
      const after = insertClassTokens(line, ["min-h-11", "min-w-11"], isJsx, preferredTag);
      return after ? { after, confidence: "medium" } : null;
    }
    case "COMPUTED_CONTRAST_FAIL": {
      const joined = violation.fixHint.suggestedActions.join(" ");
      const inkMatch = /\b(text-ink-[a-z0-9-]+)\b/.exec(joined);
      const recommended = inkMatch?.[1];
      if (!recommended) return null;
      const attrPattern = /(?<![\w-])(className|class)\s*=\s*(["'])([^"']*)\2/;
      const match = attrPattern.exec(line);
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
      const after =
        line.slice(0, match.index) +
        `${match[1]}=${match[2]}${nextVal}${match[2]}` +
        line.slice(match.index + match[0].length);
      return { after, confidence: "medium" };
    }
    case "OVERLAY_OCCLUDED": {
      const attrPattern = /(?<![\w-])(className|class)\s*=\s*(["'])([^"']*)\2/;
      const match = attrPattern.exec(line);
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
      const after =
        line.slice(0, match.index) +
        `${match[1]}=${match[2]}${nextTokens.join(" ")}${match[2]}` +
        line.slice(match.index + match[0].length);
      return { after, confidence: "medium" };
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
