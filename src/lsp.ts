import { existsSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { contrastRatio } from "./color.ts";
import { parseContractBoundary } from "./contract.ts";
import { formatSourceClasses } from "./format-classes.ts";
import { runStaticCheck } from "./static-check.ts";
import type { CompiledContract, ReplacementHint, StaticDiagnostic } from "./types.ts";

export interface LspPosition { readonly line: number; readonly character: number; }
export interface LspRange { readonly start: LspPosition; readonly end: LspPosition; }
export interface LspDiagnostic {
  readonly range: LspRange;
  readonly severity: 1 | 2 | 3 | 4;
  readonly code: string;
  readonly source: "kiku";
  readonly message: string;
  readonly data?: { readonly allowedReplacements?: readonly ReplacementHint[]; readonly offendingToken?: string | null };
}
export interface LspCompletionItem {
  readonly label: string;
  readonly kind: number;
  readonly detail?: string;
  readonly documentation?: { readonly kind: "markdown"; readonly value: string };
  readonly insertText?: string;
}
export interface LspCodeAction {
  readonly title: string;
  readonly kind: "quickfix";
  readonly isPreferred?: boolean;
  readonly diagnostics: readonly LspDiagnostic[];
  readonly edit: { readonly changes: Record<string, ReadonlyArray<{ readonly range: LspRange; readonly newText: string }>> };
}
export interface LspMessage {
  readonly jsonrpc: "2.0";
  readonly id?: string | number | null;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}
export interface OpenDocument { readonly uri: string; readonly filePath: string; text: string; version: number; }
export interface KikuLspSessionOptions {
  readonly cwd?: string;
  readonly contract?: CompiledContract;
  readonly designMdPath?: string;
  readonly themeCssPath?: string;
  readonly contractPath?: string;
  readonly tokensJsonPath?: string;
}

const CONTRACT_FILENAMES = new Set(["DESIGN.md", "theme.css", "kiku.contract.ts", "kiku.contract.json", "tokens.json"]);
const PREFIXED_ENABLERS = new Set(["inline-block", "flex", "grid", "relative"]);

function uriToFilePath(uri: string, fallbackCwd: string): string {
  if (uri.startsWith("file://")) {
    try { return fileURLToPath(uri); } catch { return resolve(fallbackCwd, uri.slice(7)); }
  }
  return resolve(fallbackCwd, uri.replace(/^[a-zA-Z0-9+.-]+:/, "").replace(/^\/+/, "") || "untitled.tsx");
}

function splitVariantPrefix(raw: string): { prefix: string; base: string } {
  let depth = 0, lastColon = -1;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c === 91) depth++;
    else if (c === 93 && depth > 0) depth--;
    else if (c === 58 && depth === 0) lastColon = i;
  }
  return lastColon === -1 ? { prefix: "", base: raw } : { prefix: raw.slice(0, lastColon + 1), base: raw.slice(lastColon + 1) };
}

function parseColorAlpha(raw: string, prefix: string): { key: string; alpha: number } | null {
  if (!raw.startsWith(prefix)) return null;
  const rest = raw.slice(prefix.length), s = rest.indexOf("/");
  if (s === -1) return { key: rest, alpha: 100 };
  const ra = rest.slice(s + 1);
  if (!/^\d{1,3}$/.test(ra)) return { key: rest, alpha: 100 };
  const a = Number(ra);
  return a <= 100 ? { key: rest.slice(0, s), alpha: a } : { key: rest, alpha: 100 };
}

function extractTokenAtPosition(text: string, pos: LspPosition): { token: string; range: LspRange } | null {
  const lineText = text.split("\n")[pos.line];
  if (lineText === undefined) return null;
  const delim = /[\s"'`<>(){}[\]=,;]/;
  const isTok = (idx: number) => { const ch = lineText[idx]; return Boolean(ch && (ch === "[" || ch === "]" || !delim.test(ch))); };
  let start = Math.max(0, Math.min(pos.character, lineText.length));
  if (start === lineText.length && start > 0) start--;
  if (!isTok(start) && start > 0 && isTok(start - 1)) start--;
  if (!isTok(start)) return null;
  let left = start, right = start + 1;
  while (left > 0 && isTok(left - 1)) left--;
  while (right < lineText.length && isTok(right)) right++;
  const token = lineText.slice(left, right);
  return token ? { token, range: { start: { line: pos.line, character: left }, end: { line: pos.line, character: right } } } : null;
}

function extractOffendingToken(diag: StaticDiagnostic, lineText: string): string | null {
  if (diag.code === "TREE_CONTRAST_FAIL") {
    const m = diag.message.match(/\bfor\s+(text-ink-[a-zA-Z0-9_-]+(?:\/\d{1,3})?)/);
    if (m?.[1] && lineText.includes(m[1])) return m[1];
  }
  if (diag.code === "CONFLICTING_UTILITY") {
    for (const k of ["second", "first"] as const) {
      const v = diag.context?.[k];
      if (typeof v === "string" && lineText.includes(v)) return v;
    }
  }
  const q = diag.message.match(/"([^"]+)"/)?.[1];
  return q && lineText.includes(q) ? q : null;
}

const findTokenCol = (line: string, tok: string, prefer: number): number => {
  const i = line.indexOf(tok, Math.max(0, prefer));
  return i !== -1 ? i : line.indexOf(tok);
};

const rangesOverlap = (a: LspRange, b: LspRange): boolean =>
  !(a.end.line < b.start.line || a.start.line > b.end.line ||
    (a.end.line === b.start.line && a.end.character < b.start.character) ||
    (a.start.line === b.end.line && a.start.character > b.end.character));

function toLspDiagnostic(diag: StaticDiagnostic, text: string): LspDiagnostic {
  const zeroLine = Math.max(0, diag.line - 1), zeroCol = Math.max(0, diag.col - 1);
  const lineText = text.split("\n")[zeroLine] ?? "";
  const offendingToken = extractOffendingToken(diag, lineText);
  let startChar = Math.min(zeroCol, lineText.length), endChar = lineText.length;
  if (offendingToken) {
    const col = findTokenCol(lineText, offendingToken, zeroCol);
    if (col !== -1) { startChar = col; endChar = col + offendingToken.length; }
  }
  return {
    range: { start: { line: zeroLine, character: startChar }, end: { line: zeroLine, character: endChar } },
    severity: diag.severity === "error" ? 1 : 2, code: diag.code, source: "kiku",
    message: diag.theme ? `[${diag.theme}] ${diag.message}` : diag.message,
    data: { ...(diag.allowedReplacements ? { allowedReplacements: diag.allowedReplacements } : {}), offendingToken },
  };
}

/** Stateful LSP session holding open documents, cached contract, and published diagnostics. */
export class KikuLspSession {
  cwd: string;
  private pinnedContract: CompiledContract | null;
  private cachedContract: CompiledContract | null = null;
  private readonly options: KikuLspSessionOptions;
  readonly documents = new Map<string, OpenDocument>();
  readonly diagnosticsByUri = new Map<string, LspDiagnostic[]>();
  shutdownRequested = false;

  constructor(options: KikuLspSessionOptions = {}) {
    this.cwd = resolve(options.cwd ?? process.cwd());
    this.options = options;
    this.pinnedContract = options.contract ?? null;
    this.cachedContract = options.contract ?? null;
  }

  invalidateContract(): void { if (!this.pinnedContract) this.cachedContract = null; }

  async ensureContract(): Promise<CompiledContract> {
    if (this.cachedContract) return this.cachedContract;
    const tsC = join(this.cwd, "kiku.contract.ts"), jsonC = join(this.cwd, "kiku.contract.json");
    this.cachedContract = await parseContractBoundary({
      designMdPath: this.options.designMdPath ?? join(this.cwd, "DESIGN.md"),
      themeCssPath: this.options.themeCssPath ?? join(this.cwd, "theme.css"),
      contractPath: this.options.contractPath ?? (existsSync(tsC) ? tsC : existsSync(jsonC) ? jsonC : tsC),
      tokensJsonPath: this.options.tokensJsonPath ?? join(this.cwd, "tokens.json"),
    });
    return this.cachedContract;
  }

  async diagnoseDocument(doc: OpenDocument): Promise<LspDiagnostic[]> {
    const res = runStaticCheck({ contract: await this.ensureContract(), files: [doc.filePath], cwd: this.cwd, inMemoryFiles: new Map([[doc.filePath, doc.text]]) });
    const converted = res.diagnostics.map((d) => toLspDiagnostic(d, doc.text));
    this.diagnosticsByUri.set(doc.uri, converted);
    return converted;
  }
}

function buildCompletionItems(contract: CompiledContract, text: string, pos: LspPosition): LspCompletionItem[] {
  const before = (text.split("\n")[pos.line] ?? "").slice(0, Math.max(0, pos.character));

  const roleM = before.match(/kiku\(\s*["']([a-zA-Z0-9_-]*)$/);
  if (roleM) {
    return Object.entries(contract.roles).filter(([n]) => n.startsWith(roleM[1] ?? "")).map(([name, r]) => ({
      label: name, kind: 13, detail: `kiku role (${r.base.join(" ")})`,
      documentation: { kind: "markdown", value: `**Role \`${name}\`**\n- Base: \`${r.base.join(" ")}\`${r.variants ? `\n- Variants: \`${Object.keys(r.variants).join("`, `")}\`` : ""}` },
    }));
  }
  const valM = before.match(/kiku\(\s*["']([a-zA-Z0-9_-]+)["']\s*,\s*\{[^}]*\b([a-zA-Z0-9_-]+)\s*:\s*["']([a-zA-Z0-9_-]*)$/);
  if (valM) {
    const vm = contract.roles[valM[1]!]?.variants?.[valM[2]!];
    if (vm) return Object.entries(vm).filter(([v]) => v.startsWith(valM[3] ?? "")).map(([v, cls]) => ({ label: v, kind: 20, detail: cls.join(" ") }));
  }
  const keyM = before.match(/kiku\(\s*["']([a-zA-Z0-9_-]+)["']\s*,\s*\{([^}]*)$/);
  if (keyM) {
    const vars = contract.roles[keyM[1]!]?.variants;
    const pref = (keyM[2] ?? "").match(/([a-zA-Z0-9_-]*)$/)?.[1] ?? "";
    if (vars) return Object.entries(vars).filter(([vk]) => vk.startsWith(pref)).map(([vk, vals]) => ({ label: vk, kind: 5, detail: `values: ${Object.keys(vals).join(" | ")}` }));
  }

  const rawToken = before.match(/([a-zA-Z0-9_@/:.\-\[\]]*)$/)?.[1] ?? "";
  const { prefix: vp, base: bp } = splitVariantPrefix(rawToken);
  const items: LspCompletionItem[] = [];
  const push = (token: string, kind: number, detail: string, withPrefix = true) => {
    if (bp && !token.startsWith(bp)) return;
    items.push(withPrefix ? { label: `${vp}${token}`, kind, detail, insertText: token } : { label: token, kind, detail });
  };
  const pushColor = (token: string, lbl: string, map: Readonly<Record<string, { raw: string }>>) =>
    push(token, 16, `${lbl} (${Object.entries(map).map(([t, c]) => `${t}:${c.raw}`).join(" | ")})`);

  for (const [k, map] of Object.entries(contract.visual.surfaces)) {
    for (const [p, l] of [["bg", "surface bg"], ["from", "gradient from"], ["via", "gradient via"], ["to", "gradient to"], ["ring", "ring color"], ["outline", "outline color"], ["accent", "accent color"]] as const) {
      pushColor(`${p}-surface-${k}`, l, map);
    }
  }
  for (const [k, map] of Object.entries(contract.visual.inks)) pushColor(`text-ink-${k}`, "ink text", map);
  for (const [k, map] of Object.entries(contract.visual.borders)) {
    for (const [p, l] of [["border", "border color"], ["ring", "ring border"], ["divide", "divide color"]] as const) pushColor(`${p}-border-${k}`, l, map);
  }
  contract.layers.order.forEach((l, i) => push(`layer-${l}`, 21, `z-index: ${(i + 1) * 10}`));
  for (const [k, m] of Object.entries(contract.motion.tokens)) push(`motion-${k}`, 12, `${m.durationMs}ms cubic-bezier(${m.easing.join(", ")})`);
  for (const [k, px] of Object.entries(contract.visual.radius)) push(`rounded-${k}`, 12, `border-radius: ${px}px`);
  for (const r of Object.keys(contract.roles)) push(`k-${r}`, 13, `kiku role .k-${r}`, false);
  return items;
}

function buildHoverMarkdown(contract: CompiledContract, token: string): string | null {
  const { base } = splitVariantPrefix(token);
  const minN = contract.visual.contrast.normalTextMin, t0 = contract.visual.themes[0] ?? "light";
  const fmtColorLines = (hdr: string, map: Readonly<Record<string, { raw: string; oklch: readonly number[] }>>) => [
    hdr, ...Object.entries(map).map(([t, c]) => `- **${t}**: \`${c.raw}\` (\`oklch(${c.oklch.slice(0, 3).join(" ")})\`)`),
  ];

  const surf = parseColorAlpha(base, "bg-surface-");
  if (surf && contract.visual.surfaces[surf.key]) {
    const tm = contract.visual.surfaces[surf.key]!;
    const lines = fmtColorLines(`**kiku surface: \`${surf.key}\`${surf.alpha < 100 ? ` (${surf.alpha}% alpha)` : ""}**`, tm);
    const bg = tm[t0];
    if (bg && surf.alpha === 100) {
      lines.push("", `| Ink (${t0}) | Ratio | AA (${minN}:1) |`, "|---|---|---|");
      for (const [ik, im] of Object.entries(contract.visual.inks)) {
        if (im[t0]) { const r = contrastRatio(im[t0]!.rgba, bg.rgba); lines.push(`| \`text-ink-${ik}\` | ${r}:1 | ${r >= minN ? "PASS" : "FAIL"} |`); }
      }
    }
    return lines.join("\n");
  }
  const ink = parseColorAlpha(base, "text-ink-");
  if (ink && contract.visual.inks[ink.key]) {
    const tm = contract.visual.inks[ink.key]!;
    const lines = fmtColorLines(`**kiku ink: \`${ink.key}\`${ink.alpha < 100 ? ` (${ink.alpha}% alpha)` : ""}**`, tm);
    const fg = tm[t0];
    if (fg) {
      const eff = ink.alpha < 100 ? { ...fg.rgba, a: fg.rgba.a * (ink.alpha / 100) } : fg.rgba;
      lines.push("", `| Surface (${t0}) | Ratio | AA (${minN}:1) |`, "|---|---|---|");
      for (const [sk, sm] of Object.entries(contract.visual.surfaces)) {
        if (sm[t0]) { const r = contrastRatio(eff, sm[t0]!.rgba); lines.push(`| \`bg-surface-${sk}\` | ${r}:1 | ${r >= minN ? "PASS" : "FAIL"} |`); }
      }
    }
    return lines.join("\n");
  }
  const border = parseColorAlpha(base, "border-border-") ?? parseColorAlpha(base, "ring-border-") ?? parseColorAlpha(base, "divide-border-") ?? parseColorAlpha(base, "outline-border-");
  if (border && contract.visual.borders[border.key]) return fmtColorLines(`**kiku border: \`${border.key}\`**`, contract.visual.borders[border.key]!).join("\n");
  if (base.startsWith("layer-")) {
    const l = base.slice(6), idx = contract.layers.order.indexOf(l as never);
    if (idx !== -1) return `**kiku layer: \`${l}\`**\n- Stack order: ${idx + 1}/${contract.layers.order.length}\n- \`z-index: ${(idx + 1) * 10}\``;
  }
  if (base.startsWith("motion-")) {
    const k = base.slice(7), m = contract.motion.tokens[k];
    if (m) return `**kiku motion: \`${k}\`**\n- Duration: \`${m.durationMs}ms\`\n- Easing: \`cubic-bezier(${m.easing.join(", ")})\`\n- Properties: \`${m.properties.join(", ")}\``;
  }
  const rk = base.startsWith("k-") ? base.slice(2) : base, rec = contract.roles[rk];
  if (rec) {
    return [
      `**kiku role: \`${rk}\`**`, `- Base: \`${rec.base.join(" ")}\``, `- Owned properties: \`${rec.ownedProperties.join(", ")}\``,
      ...Object.entries(rec.variants ?? {}).map(([vk, vm]) => `- Variant \`${vk}\`: \`${Object.keys(vm).join(" | ")}\``),
      ...(rec.defaultVariants ? [`- Defaults: ${Object.entries(rec.defaultVariants).map(([k, v]) => `\`${k}=${v}\``).join(", ")}`] : []),
    ].join("\n");
  }
  return null;
}

function buildCodeActions(doc: OpenDocument, diagnostics: readonly LspDiagnostic[], reqRange: LspRange): LspCodeAction[] {
  const actions: LspCodeAction[] = [], lines = doc.text.split("\n");
  for (const diag of diagnostics) {
    if (!rangesOverlap(diag.range, reqRange) || !diag.data?.allowedReplacements?.length) continue;
    const offending = diag.data.offendingToken ?? null;
    let editRange = diag.range;
    if (offending) {
      const col = findTokenCol(lines[diag.range.start.line] ?? "", offending, diag.range.start.character);
      if (col !== -1) editRange = { start: { line: diag.range.start.line, character: col }, end: { line: diag.range.start.line, character: col + offending.length } };
    }
    diag.data.allowedReplacements.forEach((rep, i) => {
      const isPref = diag.code === "INVALID_CSS_INERT_PROP" && PREFIXED_ENABLERS.has(rep.token) && offending;
      actions.push({
        title: isPref ? `kiku: add "${rep.token}" before "${offending}"` : `kiku: replace with "${rep.token}"${rep.ratio !== undefined ? ` (${rep.ratio}:1)` : ""}`,
        kind: "quickfix", isPreferred: i === 0, diagnostics: [diag],
        edit: { changes: { [doc.uri]: [{ range: editRange, newText: isPref ? `${rep.token} ${offending}` : rep.token }] } },
      });
    });
  }
  return actions;
}

const pubDiag = (uri: string, diagnostics: LspDiagnostic[], version?: number): LspMessage => ({
  jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri, ...(version !== undefined ? { version } : {}), diagnostics },
});

/** Handle a single LSP JSON-RPC request or notification and return zero or more outgoing messages. */
export async function handleLspMessage(session: KikuLspSession, msg: LspMessage): Promise<LspMessage[]> {
  const id = msg.id ?? null, method = msg.method ?? "", params = msg.params ?? {};
  const td = params["textDocument"] as { uri?: string; text?: string; version?: number } | undefined;

  if (method === "initialize") {
    const rootUri = typeof params["rootUri"] === "string" ? params["rootUri"] : undefined;
    const rootPath = typeof params["rootPath"] === "string" ? params["rootPath"] : undefined;
    if (rootUri?.startsWith("file://")) session.cwd = uriToFilePath(rootUri, session.cwd);
    else if (rootPath) session.cwd = resolve(rootPath);
    return [{
      jsonrpc: "2.0", id,
      result: {
        serverInfo: { name: "kiku-lsp", version: "1.1.0" },
        capabilities: {
          textDocumentSync: { openClose: true, change: 1, save: { includeText: true } },
          completionProvider: { resolveProvider: false, triggerCharacters: ["-", ":", '"', "'", "/", " "] },
          hoverProvider: true, codeActionProvider: { codeActionKinds: ["quickfix"] }, documentFormattingProvider: true,
        },
      },
    }];
  }
  if (method === "initialized" || method === "exit") return [];
  if (method === "shutdown") { session.shutdownRequested = true; return [{ jsonrpc: "2.0", id, result: null }]; }

  if (method === "textDocument/didOpen" && td?.uri && typeof td.text === "string") {
    const doc: OpenDocument = { uri: td.uri, filePath: uriToFilePath(td.uri, session.cwd), text: td.text, version: td.version ?? 1 };
    session.documents.set(td.uri, doc);
    return [pubDiag(doc.uri, await session.diagnoseDocument(doc), doc.version)];
  }
  if (method === "textDocument/didChange" && td?.uri) {
    const changes = params["contentChanges"] as ReadonlyArray<{ text?: string }> | undefined;
    const latest = changes?.[changes.length - 1]?.text;
    if (typeof latest !== "string") return [];
    const ex = session.documents.get(td.uri);
    const doc: OpenDocument = ex
      ? { ...ex, text: latest, version: td.version ?? ex.version + 1 }
      : { uri: td.uri, filePath: uriToFilePath(td.uri, session.cwd), text: latest, version: td.version ?? 1 };
    session.documents.set(td.uri, doc);
    return [pubDiag(doc.uri, await session.diagnoseDocument(doc), doc.version)];
  }
  if (method === "textDocument/didSave" && td?.uri) {
    if (CONTRACT_FILENAMES.has(basename(uriToFilePath(td.uri, session.cwd)))) {
      session.invalidateContract();
      const out: LspMessage[] = [];
      for (const doc of session.documents.values()) out.push(pubDiag(doc.uri, await session.diagnoseDocument(doc), doc.version));
      return out;
    }
    const doc = session.documents.get(td.uri);
    if (!doc) return [];
    if (typeof params["text"] === "string") doc.text = params["text"];
    return [pubDiag(doc.uri, await session.diagnoseDocument(doc), doc.version)];
  }
  if (method === "textDocument/didClose" && td?.uri) {
    session.documents.delete(td.uri);
    session.diagnosticsByUri.delete(td.uri);
    return [pubDiag(td.uri, [])];
  }
  if (method === "textDocument/completion") {
    const doc = td?.uri ? session.documents.get(td.uri) : undefined;
    const pos = params["position"] as LspPosition | undefined;
    if (!doc || !pos) return [{ jsonrpc: "2.0", id, result: [] }];
    return [{ jsonrpc: "2.0", id, result: { isIncomplete: false, items: buildCompletionItems(await session.ensureContract(), doc.text, pos) } }];
  }
  if (method === "textDocument/hover") {
    const doc = td?.uri ? session.documents.get(td.uri) : undefined;
    const pos = params["position"] as LspPosition | undefined;
    const found = doc && pos ? extractTokenAtPosition(doc.text, pos) : null;
    const md = found ? buildHoverMarkdown(await session.ensureContract(), found.token) : null;
    return [{ jsonrpc: "2.0", id, result: md && found ? { contents: { kind: "markdown", value: md }, range: found.range } : null }];
  }
  if (method === "textDocument/codeAction") {
    const doc = td?.uri ? session.documents.get(td.uri) : undefined;
    const range = params["range"] as LspRange | undefined;
    const diags = td?.uri ? session.diagnosticsByUri.get(td.uri) ?? [] : [];
    return [{ jsonrpc: "2.0", id, result: doc && range && diags.length ? buildCodeActions(doc, diags, range) : [] }];
  }
  if (method === "textDocument/formatting") {
    const doc = td?.uri ? session.documents.get(td.uri) : undefined;
    if (!doc) return [{ jsonrpc: "2.0", id, result: [] }];
    const fmt = formatSourceClasses(doc.text, doc.filePath);
    if (!fmt.changed) return [{ jsonrpc: "2.0", id, result: [] }];
    const lines = doc.text.split("\n"), lastLine = Math.max(0, lines.length - 1);
    return [{ jsonrpc: "2.0", id, result: [{ range: { start: { line: 0, character: 0 }, end: { line: lastLine, character: (lines[lastLine] ?? "").length } }, newText: fmt.code }] }];
  }
  if (msg.id !== undefined && msg.id !== null) {
    return [{ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } }];
  }
  return [];
}

/** Encode an LSP JSON-RPC payload with standard Content-Length framing. */
export function encodeLspMessage(msg: LspMessage): Buffer {
  const body = Buffer.from(JSON.stringify(msg), "utf8");
  return Buffer.concat([Buffer.from(`Content-Length: ${body.byteLength}\r\n\r\n`, "ascii"), body]);
}

/** Incremental Content-Length stream parser supporting chunk splits and multi-byte UTF-8 payloads. */
export function createLspStreamParser(onMessage: (msg: LspMessage) => void): (chunk: Buffer) => void {
  let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  return (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (true) {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) break;
      const lenMatch = buffer.subarray(0, headerEnd).toString("ascii").match(/content-length\s*:\s*(\d+)/i);
      if (!lenMatch) { buffer = buffer.subarray(headerEnd + 4); continue; }
      const start = headerEnd + 4, end = start + Number(lenMatch[1]);
      if (buffer.length < end) break;
      const bodyStr = buffer.subarray(start, end).toString("utf8");
      buffer = buffer.subarray(end);
      try { onMessage(JSON.parse(bodyStr) as LspMessage); } catch { /* ignore malformed frame */ }
    }
  };
}

/** Start a Content-Length stdio LSP server until exit notification or stdin EOF. */
export async function startLspStdioServer(options: KikuLspSessionOptions = {}): Promise<void> {
  const session = new KikuLspSession(options);
  let queue = Promise.resolve();
  await new Promise<void>((resolveDone) => {
    let settled = false;
    const finish = () => { if (!settled) { settled = true; resolveDone(); } };
    const feed = createLspStreamParser((msg) => {
      queue = queue.then(async () => {
        if (msg.method === "exit") { finish(); return; }
        try {
          for (const reply of await handleLspMessage(session, msg)) process.stdout.write(encodeLspMessage(reply));
        } catch (err) {
          if (msg.id !== undefined && msg.id !== null) {
            process.stdout.write(encodeLspMessage({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: err instanceof Error ? err.message : String(err) } }));
          }
        }
      });
    });
    process.stdin.on("data", (chunk: Buffer | string) => feed(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk));
    process.stdin.on("end", () => queue.finally(finish));
    process.stdin.resume();
  });
}

export function filePathToLspUri(filePath: string): string {
  return pathToFileURL(filePath).toString();
}
