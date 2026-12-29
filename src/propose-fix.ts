import ts from "typescript";
import { interactionRepair } from "./root-causes.ts";
import type { OracleViolation } from "./types.ts";

export interface RuntimeFixVerification {
  readonly verified: boolean;
  readonly rolledBack: boolean;
  readonly fixed: boolean;
  readonly partial: boolean;
  readonly remainingErrors: number;
  readonly newlyIntroduced: readonly string[];
}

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
  readonly verification?: RuntimeFixVerification;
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

function findTagClose(text: string, start: number): number {
  let j = start;
  let quote: string | null = null;
  let braceDepth = 0;
  while (j < text.length) {
    const ch = text[j]!;
    if (quote) {
      if (ch === "\\" && j + 1 < text.length) {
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
  return j;
}

/** Collect all lowercase HTML opening tags `<tag ...>` in a snippet (skipping TypeScript generics like `Array<Item>`). */
function scanHtmlOpeningTags(text: string): OpeningTagSpan[] {
  const tags: OpeningTagSpan[] = [];
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf("<", i);
    if (lt < 0) break;
    // Skip TypeScript generics like `Array<item>` when `<` follows an identifier char.
    if (lt > 0 && /[\w$]/.test(text[lt - 1]!)) {
      i = lt + 1;
      continue;
    }
    const nameMatch = /^<([a-z][a-z0-9-]*)(?=[\s/>])/.exec(text.slice(lt));
    if (!nameMatch) {
      i = lt + 1;
      continue;
    }
    const j = findTagClose(text, lt + nameMatch[0].length);
    if (j >= text.length) break;
    const end = j + 1;
    tags.push({
      tag: nameMatch[1]!,
      start: lt,
      end,
      nameEnd: lt + nameMatch[0].length,
      raw: text.slice(lt, end),
    });
    i = end;
  }
  return tags;
}

/**
 * Resolve the single unambiguous opening tag in `text` corresponding to `violation.target`.
 * Returns `null` when multiple opening tags exist and the violating element cannot be uniquely identified.
 */
function findTargetOpeningTag(text: string, violation: OracleViolation): OpeningTagSpan | null {
  const tags = scanHtmlOpeningTags(text);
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

const CLASS_HELPER_NAMES = new Set(["cn", "clsx", "twMerge", "classNames", "cx"]);

interface StaticArgSpan {
  readonly contentStart: number;
  readonly contentEnd: number;
  readonly tokens: readonly string[];
}

function findBalancedClose(text: string, openIdx: number, openChar: string, closeChar: string): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === "\\" && i + 1 < text.length) {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    } else if (ch === openChar) {
      depth++;
    } else if (ch === closeChar) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevelArgs(inner: string, baseOffset: number): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  let segStart = 0;
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  let quote: string | null = null;

  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (quote) {
      if (ch === "\\" && i + 1 < inner.length) {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "(") parenDepth++;
    else if (ch === ")" && parenDepth > 0) parenDepth--;
    else if (ch === "{") braceDepth++;
    else if (ch === "}" && braceDepth > 0) braceDepth--;
    else if (ch === "[") bracketDepth++;
    else if (ch === "]" && bracketDepth > 0) bracketDepth--;
    else if (ch === "," && parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
      spans.push({ start: baseOffset + segStart, end: baseOffset + i });
      segStart = i + 1;
    }
  }
  if (segStart <= inner.length) {
    spans.push({ start: baseOffset + segStart, end: baseOffset + inner.length });
  }
  return spans;
}

function parsePlainStringArg(
  fullText: string,
  argStart: number,
  argEnd: number
): StaticArgSpan | null {
  let s = argStart;
  let e = argEnd;
  while (s < e && /\s/.test(fullText[s]!)) s++;
  while (e > s && /\s/.test(fullText[e - 1]!)) e--;
  if (e - s < 2) return null;
  const open = fullText[s]!;
  const close = fullText[e - 1]!;
  if ((open !== '"' && open !== "'" && open !== "`") || open !== close) return null;
  const body = fullText.slice(s + 1, e - 1);
  // Reject template interpolations or escape sequences that could span/alter meaning.
  if (open === "`" && body.includes("${")) return null;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "\\") {
      i++;
      continue;
    }
    if (body[i] === open) return null;
  }
  return {
    contentStart: s + 1,
    contentEnd: e - 1,
    tokens: body.split(/\s+/).filter(Boolean),
  };
}

function rewriteClassHelperInTag(
  tagRaw: string,
  transform: (existing: readonly string[]) => readonly string[]
): string | null {
  const attrRe = /(?<![\w-])(className|class)\s*=\s*\{/g;
  const attrMatch = attrRe.exec(tagRaw);
  if (!attrMatch) return null;
  const openBrace = attrMatch.index + attrMatch[0].length - 1;
  const closeBrace = findBalancedClose(tagRaw, openBrace, "{", "}");
  if (closeBrace < 0) return null;

  const exprRaw = tagRaw.slice(openBrace + 1, closeBrace);
  const leadWs = exprRaw.length - exprRaw.trimStart().length;
  const exprStart = openBrace + 1 + leadWs;
  const trimmedExpr = exprRaw.trim();
  if (!trimmedExpr) return null;

  // Case A: Static template literal without interpolation: className={`p-1 text-slate-300`}
  if (trimmedExpr.startsWith("`") && trimmedExpr.endsWith("`") && !trimmedExpr.includes("${")) {
    const contentStart = exprStart + 1;
    const contentEnd = exprStart + trimmedExpr.length - 1;
    const existing = tagRaw.slice(contentStart, contentEnd).split(/\s+/).filter(Boolean);
    const next = transform(existing);
    const nextVal = next.join(" ");
    if (nextVal === existing.join(" ")) return null;
    return tagRaw.slice(0, contentStart) + nextVal + tagRaw.slice(contentEnd);
  }

  // Case B: Recognized class helper call: className={cn("p-1", active && "bg-blue-500")}
  const callMatch = /^([a-zA-Z_$][\w$]*)\s*\(/.exec(trimmedExpr);
  if (!callMatch?.[1] || !CLASS_HELPER_NAMES.has(callMatch[1])) return null;
  const openParen = exprStart + callMatch[0].length - 1;
  const closeParen = findBalancedClose(tagRaw, openParen, "(", ")");
  if (closeParen !== exprStart + trimmedExpr.length - 1) return null;

  const inner = tagRaw.slice(openParen + 1, closeParen);
  const argSpans = splitTopLevelArgs(inner, openParen + 1);
  const staticArgs: StaticArgSpan[] = [];
  for (const span of argSpans) {
    const parsed = parsePlainStringArg(tagRaw, span.start, span.end);
    if (parsed) staticArgs.push(parsed);
  }

  const combinedExisting = staticArgs.flatMap((a) => a.tokens);
  const nextAll = transform(combinedExisting);
  if (nextAll.join(" ") === combinedExisting.join(" ")) return null;

  if (staticArgs.length === 0) {
    // All arguments are conditional/dynamic: append as a trailing unconditional literal so Tailwind/twMerge
    // gives the fix precedence while leaving conditional expressions untouched.
    if (nextAll.length === 0) return null;
    const trimmedInner = inner.trimEnd();
    const trailingWs = inner.slice(trimmedInner.length);
    const insertPos = openParen + 1 + trimmedInner.length;
    const inserted =
      trimmedInner.length === 0
        ? `"${nextAll.join(" ")}"`
        : trimmedInner.endsWith(",")
          ? ` "${nextAll.join(" ")}"`
          : `, "${nextAll.join(" ")}"`;
    return tagRaw.slice(0, insertPos) + inserted + trailingWs + tagRaw.slice(closeParen);
  }

  if (staticArgs.length === 1) {
    const only = staticArgs[0]!;
    return tagRaw.slice(0, only.contentStart) + nextAll.join(" ") + tagRaw.slice(only.contentEnd);
  }

  // Multiple unconditional string-literal args: remove dropped tokens from their owning arg,
  // and place newly added tokens into the arg where a token was replaced (or the first static arg).
  const nextCounts = new Map<string, number>();
  for (const tok of nextAll) nextCounts.set(tok, (nextCounts.get(tok) ?? 0) + 1);
  const existingCounts = new Map<string, number>();
  for (const tok of combinedExisting) existingCounts.set(tok, (existingCounts.get(tok) ?? 0) + 1);

  const added: string[] = [];
  const tempExisting = new Map(existingCounts);
  for (const tok of nextAll) {
    const rem = tempExisting.get(tok) ?? 0;
    if (rem > 0) tempExisting.set(tok, rem - 1);
    else added.push(tok);
  }

  const perArgNext: string[][] = [];
  let firstModifiedArgIdx = -1;
  for (let i = 0; i < staticArgs.length; i++) {
    const kept: string[] = [];
    for (const tok of staticArgs[i]!.tokens) {
      const want = nextCounts.get(tok) ?? 0;
      if (want > 0) {
        kept.push(tok);
        nextCounts.set(tok, want - 1);
      } else if (firstModifiedArgIdx < 0) {
        firstModifiedArgIdx = i;
      }
    }
    perArgNext.push(kept);
  }

  const insertIdx = firstModifiedArgIdx >= 0 ? firstModifiedArgIdx : 0;
  perArgNext[insertIdx]!.push(...added);

  let out = tagRaw;
  for (let i = staticArgs.length - 1; i >= 0; i--) {
    const arg = staticArgs[i]!;
    const updated = perArgNext[i]!.join(" ");
    out = out.slice(0, arg.contentStart) + updated + out.slice(arg.contentEnd);
  }
  return out === tagRaw ? null : out;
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
  // Support className={cn(...)} / clsx(...) / twMerge(...) / static template literals safely.
  if (/(?<![\w-])(?:className|class)\s*=/.test(tagRaw)) {
    return rewriteClassHelperInTag(tagRaw, transform);
  }
  const next = transform([]);
  if (next.length === 0) return null;
  const attr = isJsx ? "className" : "class";
  return `${tagRaw.slice(0, nameLen)} ${attr}="${next.join(" ")}"${tagRaw.slice(nameLen)}`;
}

function insertClassTokensInTag(
  tagRaw: string,
  nameLen: number,
  tokens: readonly string[],
  isJsx: boolean
): string | null {
  return rewriteClassTokensInTag(
    tagRaw,
    nameLen,
    (existing) => [...existing, ...tokens.filter((tok) => !existing.includes(tok))],
    isJsx,
  );
}

function spliceTag(text: string, span: OpeningTagSpan, nextTagRaw: string): string {
  return text.slice(0, span.start) + nextTagRaw + text.slice(span.end);
}

// A source hint can point at the opener even when the finding targets its panel.
// Require the observed ID and a complete, static attribute list on one line.
function patchKeyboardTag(v: OracleViolation, text: string, tag: OpeningTagSpan, isJsx: boolean): string | null {
  if (/[\r\n]/.test(text) || text.slice(0, tag.start).trim() || !/^#[\w-]+$/.test(v.target.selector)) return null;
  const m = v.measured;
  const button = m.key === "Enter/Space";
  const listbox = m.key === "Tab" && m.role === "listbox" && m.inert === 1;
  if (!button && !listbox) return null;
  if (button) {
    if (tag.tag !== "div" && tag.tag !== "span") return null;
    if (m.tag && m.tag !== tag.tag) return null;
    if ((m.role && m.role !== "button") || (v.target.role && v.target.role !== "button")) return null;
  } else if (!["div", "ul", "ol"].includes(tag.tag)) return null;

  const attrs = new Map<string, string | undefined>();
  const attr = /\s+([\w-]+)(?:\s*=\s*("[^"<>{}]*"|'[^'<>{}]*'|\{[^{}]*\}))?/y;
  let offset = tag.nameEnd - tag.start;
  let remove: [number, number] | undefined;
  while (offset < tag.raw.length - 1) {
    attr.lastIndex = offset;
    const match = attr.exec(tag.raw);
    if (!match) return null;
    const name = match[1]!;
    const value = match[2];
    if (attrs.has(name)) return null;
    if (name === "inert" && listbox && value === undefined) {
      remove = [offset, attr.lastIndex];
    } else if (name === "onClick" && button && isJsx) {
      if (!value || !/^\{(?:[a-zA-Z_$][\w$]*|\(\s*\)\s*=>\s*[a-zA-Z_$][\w$]*\(\s*(?:true|false)?\s*\))\}$/.test(value)) return null;
    } else if (name === (isJsx ? "tabIndex" : "tabindex")) {
      if (value !== '"0"' && value !== "'0'" && !(isJsx && value === "{0}")) return null;
    } else {
      if (!["id", "role", "class", "className", "aria-label", "aria-controls", "aria-haspopup", "aria-expanded"].includes(name) ||
          !value || value.startsWith("{")) return null;
      if (name === "role" && button) remove = [offset, attr.lastIndex];
    }
    attrs.set(name, value?.slice(1, -1));
    offset = attr.lastIndex;
  }
  if (!remove || attrs.get("id") !== v.target.selector.slice(1) || attrs.get("role") !== (button ? "button" : "listbox")) return null;
  const opening = tag.raw.slice(0, remove[0]) + tag.raw.slice(remove[1]);
  const tail = text.slice(tag.end);
  if (listbox) return tail.trim() === "" ? spliceTag(text, tag, opening) : null;

  // Renaming only the opening tag would leave invalid HTML/JSX.
  const end = "</" + tag.tag + ">";
  if (!tail.trimEnd().endsWith(end) || /[<>{}]/.test(tail.trimEnd().slice(0, -end.length))) return null;
  return text.slice(0, tag.start) + '<button type="button"' + opening.slice(tag.tag.length + 1) +
    tail.replace(end, "</button>");
}

function safeHtmlContext(prefix: string, isButton: boolean): boolean {
  const ancestors: string[] = [];
  const rawTextTags = ["script", "style", "textarea", "title", "iframe", "xmp", "noembed", "noframes"];
  const tag = /<(\/?)([a-z][^\s/>]*)(?=[\s/>])/iy;
  const attribute = /[^\s"'=<>`/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?/y;
  let offset = 0;
  while ((offset = prefix.indexOf("<", offset)) !== -1) {
    if (prefix.startsWith("<!--", offset)) {
      if (prefix.startsWith("<!-->", offset)) {
        offset += 5;
      } else if (prefix.startsWith("<!--->", offset)) {
        offset += 6;
      } else {
        const end = /--!?>/g;
        end.lastIndex = offset + 4;
        if (!end.test(prefix)) return false;
        offset = end.lastIndex;
      }
      continue;
    }
    if (prefix.startsWith("<![CDATA[", offset)) return false;
    if (prefix.startsWith("<!", offset) || prefix.startsWith("<?", offset) ||
        (prefix.startsWith("</", offset) && !/[a-zA-Z]/.test(prefix[offset + 2] ?? ""))) {
      const end = prefix.indexOf(">", offset + 2);
      if (end < 0) return false;
      offset = end + 1;
      continue;
    }

    tag.lastIndex = offset;
    const match = tag.exec(prefix);
    if (!match) {
      offset++;
      continue;
    }
    const name = match[2]!.toLowerCase();
    offset = tag.lastIndex;
    // A slash can end an unquoted value. Even a separate slash never closes a non-void HTML element.
    while (offset < prefix.length && prefix[offset] !== ">") {
      if (/\s/.test(prefix[offset]!) || prefix[offset] === "/") {
        offset++;
        continue;
      }
      attribute.lastIndex = offset;
      if (!attribute.test(prefix)) return false;
      offset = attribute.lastIndex;
    }
    if (offset === prefix.length) return false;
    offset++;

    if (!match[1] && (name === "plaintext" || name === "noscript")) return false;
    if (name === "button" || name === "a" || (isButton && name.includes("-"))) {
      if (match[1]) {
        if (ancestors.pop() !== name) return false;
      } else {
        ancestors.push(name);
      }
    } else if (!match[1] && rawTextTags.includes(name)) {
      const close = new RegExp(`</${name}(?=[\\s/>])`, "ig");
      close.lastIndex = offset;
      const end = close.exec(prefix);
      if (!end) return false;
      // Let the tag scanner consume the end tag, including any quoted attributes.
      offset = end.index;
    }
  }
  return !isButton || ancestors.length === 0;
}

function safeKeyboardContext(
  sourceText: string, tagStart: number, tagEnd: number, isButton: boolean, filePath: string,
): boolean {
  if (/\.html?$/i.test(filePath)) return safeHtmlContext(sourceText.slice(0, tagStart), isButton);

  let kind: ts.ScriptKind;
  if (/\.tsx$/i.test(filePath)) kind = ts.ScriptKind.TSX;
  else if (/\.[cm]?ts$/i.test(filePath)) kind = ts.ScriptKind.TS;
  else if (/\.(?:[cm]?js|jsx)$/i.test(filePath)) kind = ts.ScriptKind.JSX;
  else return false;
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, kind);
  const diagnostics = (sf as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics;
  if ((diagnostics?.length ?? 0) > 0) return false;

  function findOpening(node: ts.Node): ts.JsxOpeningElement | undefined {
    if (node.pos > tagStart || node.end < tagEnd) return;
    if (ts.isJsxOpeningElement(node) && node.getStart(sf) === tagStart && node.getEnd() === tagEnd) return node;
    return ts.forEachChild(node, findOpening);
  }
  const opening = findOpening(sf);
  if (!opening) return false;
  if (!isButton) return true;
  for (let node: ts.Node = opening.parent.parent; node; node = node.parent) {
    const name = ts.isJsxElement(node)
      ? node.openingElement.tagName
      : ts.isJsxSelfClosingElement(node)
        ? node.tagName
        : undefined;
    if (!name) continue;
    if (!ts.isIdentifier(name) || !/^[a-z][a-z0-9]*$/.test(name.text) || name.text === "button" || name.text === "a") return false;
  }
  return true;
}

function patchLineForViolation(
  violation: OracleViolation,
  text: string,
  isJsx: boolean,
): { after: string; confidence: "high" | "medium"; keyboardTag?: OpeningTagSpan } | null {
  const targetTag = findTargetOpeningTag(text, violation);
  // Scope edits to the target opening tag whenever any `<` appears in the target block,
  // avoiding cross-element edits on multi-element lines.
  const hasMarkup = text.includes("<");
  if (hasMarkup && !targetTag) return null;
  const scope = targetTag ? targetTag.raw : text;
  const finish = (nextScope: string, confidence: "high" | "medium") =>
    nextScope !== scope
      ? { after: targetTag ? spliceTag(text, targetTag, nextScope) : nextScope, confidence }
      : null;

  switch (violation.code) {
    case "KEYBOARD_NAV_BROKEN": {
      if (!targetTag) return null;
      const after = patchKeyboardTag(violation, text, targetTag, isJsx);
      return after ? { after, confidence: "medium", keyboardTag: targetTag } : null;
    }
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
      const repair = violation.fixHint.contrast;
      const baseRecommended = repair?.token ?? inkMatch?.[1];
      const ink = /^text-ink-[a-zA-Z0-9_-]+$/;
      if (!baseRecommended || !ink.test(baseRecommended) || (repair?.darkToken && !ink.test(repair.darkToken))) return null;
      const isDarkState = repair ? repair.theme === "dark" : violation.statePath.includes("theme:dark");
      const recommended = [isDarkState ? `dark:${baseRecommended}` : baseRecommended];
      if (repair?.darkToken) recommended.push(`dark:${repair.darkToken}`);
      const isMatchingTextColorTok = (tok: string) => {
        if (isDarkState) {
          return /^dark:text-(?:ink-|\[#|white(?:\/\d+)?$|black(?:\/\d+)?$|[a-z]+-\d+(?:\/\d+)?$)/.test(tok);
        }
        if (repair?.theme === "light" && tok.startsWith("dark:")) return false;
        return /^(?:dark:)?text-(?:ink-|\[#|white(?:\/\d+)?$|black(?:\/\d+)?$|[a-z]+-\d+(?:\/\d+)?$)/.test(tok);
      };
      const transformContrast = (existing: readonly string[]): readonly string[] => {
        if (recommended.every(token => existing.includes(token))) return existing;
        let inserted = false;
        const nextTokens: string[] = [];
        for (const tok of existing) {
          if (isMatchingTextColorTok(tok)) {
            if (!inserted) {
              nextTokens.push(...recommended);
              inserted = true;
            }
            continue;
          }
          nextTokens.push(tok);
        }
        if (!inserted) nextTokens.push(...recommended);
        return nextTokens;
      };
      if (targetTag) {
        // Only patch contrast when the tag already has a class/className attribute (avoid inventing utility classes on CSS-styled tags).
        if (!/(?<![\w-])(?:className|class)\s*=/.test(targetTag.raw)) return null;
        const nameLen = targetTag.nameEnd - targetTag.start;
        const nextTag = rewriteClassTokensInTag(targetTag.raw, nameLen, transformContrast, isJsx);
        return nextTag ? finish(nextTag, "medium") : null;
      }
      // Fallback for non-markup attribute-only lines
      const nextScope = rewriteClassTokensInTag(scope, 0, transformContrast, isJsx);
      return nextScope ? finish(nextScope, "medium") : null;
    }
    case "OVERLAY_OCCLUDED": {
      const transformLayer = (existing: readonly string[]): readonly string[] => {
        const hasLayerModal = existing.includes("layer-modal");
        let changed = false;
        const nextTokens: string[] = [];
        for (const tok of existing) {
          if (/^-?z-(?:\[-?\d+\]|\d+)$/.test(tok)) {
            changed = true;
            if (!hasLayerModal && !nextTokens.includes("layer-modal")) {
              nextTokens.push("layer-modal");
            }
            continue;
          }
          nextTokens.push(tok);
        }
        return changed ? nextTokens : existing;
      };
      if (targetTag) {
        if (!/(?<![\w-])(?:className|class)\s*=/.test(targetTag.raw)) return null;
        const nameLen = targetTag.nameEnd - targetTag.start;
        const nextTag = rewriteClassTokensInTag(targetTag.raw, nameLen, transformLayer, isJsx);
        return nextTag ? finish(nextTag, "medium") : null;
      }
      const nextScope = rewriteClassTokensInTag(scope, 0, transformLayer, isJsx);
      return nextScope ? finish(nextScope, "medium") : null;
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
      const nextTag = insertClassTokensInTag(
        targetTag.raw,
        nameLen,
        ["motion-reduce:transition-none", "motion-reduce:animate-none"],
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

interface TargetBlockRange {
  readonly startIdx: number;
  readonly endIdx: number;
}

/**
 * Locate the minimal multi-line range covering the opening tag that starts on or spans `idx`.
 * Returns `null` if no unambiguous multi-line opening tag spans `idx`.
 */
function findMultilineOpeningTagRange(
  lines: readonly string[],
  idx: number,
  eol: string
): TargetBlockRange | null {
  const minStart = Math.max(0, idx - 10);
  const maxEnd = Math.min(lines.length - 1, idx + 24);

  for (let startIdx = idx; startIdx >= minStart; startIdx--) {
    const startLine = lines[startIdx]!;
    if (!/<[a-z][a-z0-9-]*(?:[\s/>]|$)/.test(startLine)) continue;

    const windowLines = lines.slice(startIdx, maxEnd + 1);
    const windowText = windowLines.join(eol);
    const tags = scanHtmlOpeningTags(windowText);
    if (tags.length === 0) continue;

    // Compute character offsets of each line in `windowText`.
    const lineStarts: number[] = [];
    let pos = 0;
    for (let k = 0; k < windowLines.length; k++) {
      lineStarts.push(pos);
      pos += windowLines[k]!.length + eol.length;
    }
    const targetRelIdx = idx - startIdx;
    const targetLineStart = lineStarts[targetRelIdx]!;
    const targetLineEnd = targetLineStart + windowLines[targetRelIdx]!.length;

    const spanning = tags.filter(
      (t) => t.start <= targetLineEnd && t.end > targetLineStart
    );
    if (spanning.length !== 1) continue;
    const tag = spanning[0]!;

    // Determine exact startIdx and endIdx covered by `tag`.
    let resolvedStartRel = 0;
    let resolvedEndRel = windowLines.length - 1;
    for (let k = 0; k < windowLines.length; k++) {
      const ls = lineStarts[k]!;
      const le = ls + windowLines[k]!.length;
      if (tag.start >= ls && tag.start <= le) resolvedStartRel = k;
      if (tag.end > ls && tag.end <= le + eol.length) {
        resolvedEndRel = k;
        break;
      }
    }
    const finalStart = startIdx + resolvedStartRel;
    const finalEnd = startIdx + resolvedEndRel;
    if (finalStart <= idx && finalEnd >= idx && finalEnd > finalStart) {
      return { startIdx: finalStart, endIdx: finalEnd };
    }
  }
  return null;
}

function buildUnifiedDiff(
  filePath: string,
  startLine: number,
  beforeLines: readonly string[],
  afterLines: readonly string[]
): string {
  // Trim unchanged leading/trailing lines inside a multi-line block for compact, readable diffs.
  let firstDiff = 0;
  while (
    firstDiff < beforeLines.length &&
    firstDiff < afterLines.length &&
    beforeLines[firstDiff] === afterLines[firstDiff]
  ) {
    firstDiff++;
  }
  let lastBefore = beforeLines.length - 1;
  let lastAfter = afterLines.length - 1;
  while (
    lastBefore > firstDiff &&
    lastAfter > firstDiff &&
    beforeLines[lastBefore] === afterLines[lastAfter]
  ) {
    lastBefore--;
    lastAfter--;
  }
  const hunkStart = startLine + firstDiff;
  const oldSlice = beforeLines.slice(firstDiff, lastBefore + 1);
  const newSlice = afterLines.slice(firstDiff, lastAfter + 1);
  return [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -${hunkStart},${oldSlice.length} +${hunkStart},${newSlice.length} @@`,
    ...oldSlice.map((l) => `-${l}`),
    ...newSlice.map((l) => `+${l}`),
  ].join("\n");
}

export function proposeRuntimeFixFromText(options: {
  readonly violation: OracleViolation;
  readonly filePath: string | null;
  readonly line: number | null;
  readonly sourceText: string | null;
}): { readonly proposal: RuntimeFixProposal; readonly updatedSource: string | null } {
  const { violation, filePath, line, sourceText } = options;
  const repair = interactionRepair(violation);
  const suggestedActions = repair ? [repair] : violation.fixHint.suggestedActions;
  const phone = violation.code === "MODAL_SCROLL_BLOCKED";
  const nextStep = repair
    ? `Compare with kiku verify <current-url> --before-url <base-url>${phone ? " --emulate-iphone" : ""} or run kiku_verify({ url, ${phone ? "emulateIPhone: true, " : ""}format: "changes" }) then repeat with only { recheck }.`
    : `Re-verify with kiku_probe_widget({ url, triggerSelector: ${JSON.stringify(violation.target.selector)} }) or kiku_verify.`;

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
        suggestedActions,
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
        suggestedActions,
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

  // 1. Try single-line opening tag patch first (fast path, preserves exact single-line behavior).
  let patchStartIdx = idx;
  let patchEndIdx = idx;
  let patched = patchLineForViolation(violation, beforeLine, isJsx);

  // 2. Fall back to multi-line opening tag span (e.g. formatted React/Next.js JSX across lines).
  if (!patched || patched.after === beforeLine) {
    const multiRange = findMultilineOpeningTagRange(lines, idx, eol);
    if (multiRange) {
      const multiBlock = lines.slice(multiRange.startIdx, multiRange.endIdx + 1).join(eol);
      const multiPatched = patchLineForViolation(violation, multiBlock, isJsx);
      if (multiPatched && multiPatched.after !== multiBlock) {
        patchStartIdx = multiRange.startIdx;
        patchEndIdx = multiRange.endIdx;
        patched = multiPatched;
      }
    }
  }

  let keyboardLineStart: number | undefined;
  if (patched && violation.code === "KEYBOARD_NAV_BROKEN") {
    keyboardLineStart = 0;
    for (let i = 0; i < patchStartIdx; i++) {
      keyboardLineStart = sourceText.indexOf("\n", keyboardLineStart) + 1;
    }
    const tag = patched.keyboardTag;
    if (!tag || !safeKeyboardContext(
      sourceText, keyboardLineStart + tag.start, keyboardLineStart + tag.end,
      violation.measured.key === "Enter/Space", filePath,
    )) patched = null;
  }

  if (!patched) {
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
        suggestedActions,
        nextStep,
      },
      updatedSource: null,
    };
  }

  const beforeSlice = lines.slice(patchStartIdx, patchEndIdx + 1);
  const afterSlice = patched.after.split(/\r?\n/);
  if (beforeSlice.join("\n") === afterSlice.join("\n")) {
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
        suggestedActions,
        nextStep,
      },
      updatedSource: null,
    };
  }

  const updatedSource = keyboardLineStart === undefined
    ? [...lines.slice(0, patchStartIdx), ...afterSlice, ...lines.slice(patchEndIdx + 1)].join(eol)
    : sourceText.slice(0, keyboardLineStart) + patched.after + sourceText.slice(keyboardLineStart + beforeLine.length);
  const unifiedDiff = buildUnifiedDiff(filePath, patchStartIdx + 1, beforeSlice, afterSlice);
  const firstChangedRel = beforeSlice.findIndex((l, i) => l !== afterSlice[i]);
  const reportedBefore = firstChangedRel >= 0 ? beforeSlice[firstChangedRel]! : beforeLine;
  const reportedAfter = firstChangedRel >= 0 ? (afterSlice[firstChangedRel] ?? patched.after) : patched.after;

  return {
    proposal: {
      violationId: violation.id,
      code: violation.code,
      file: filePath,
      line,
      confidence: patched.confidence,
      patchAvailable: true,
      applied: false,
      beforeLine: reportedBefore,
      afterLine: reportedAfter,
      unifiedDiff,
      context,
      suggestedActions,
      nextStep,
    },
    updatedSource,
  };
}
