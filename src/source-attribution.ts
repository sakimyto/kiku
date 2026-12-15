import { realpathSync } from "node:fs";
import { posix, resolve } from "node:path";

const INTERNAL_OR_VENDOR_RE =
  /(?:^|\/)node_modules\/|(?:^|\/)@vite\/|(?:^|\/)@id\/|(?:^|\/)@react-refresh|react-dom|jsx-dev-runtime|jsx-runtime|react_jsx|(?:^|\/)scheduler\/|webpack\/runtime\/|next\/dist\/|<anonymous>|native code/i;

const SECRET_DOTFILE_RE =
  /(?:^|\/)\.(?:env|git|ssh|npmrc|pypirc|netrc|aws|kube|docker|htpasswd)(?:[./-]|$)/i;

const UI_SOURCE_EXT_RE = /\.(?:[cm]?[jt]sx?|html?|vue|svelte|astro|mdx?|css|scss|less)$/i;

const TRAVERSAL_RE = /(?:^|\/)\.\.(?:\/|$)/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:\//;
const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const MAX_SOURCEMAP_BYTES = 5 * 1024 * 1024;

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_LOOKUP = new Uint8Array(128).fill(255);
for (let i = 0; i < BASE64_CHARS.length; i++) {
  BASE64_LOOKUP[BASE64_CHARS.charCodeAt(i)] = i;
}

function toPosixPath(input: string): string {
  return input.replace(/\\/g, "/");
}

function safeDecode(input: string): string {
  try {
    return decodeURIComponent(input);
  } catch {
    return input;
  }
}

function stripTrailingLineCol(raw: string): { head: string; line: number | null; column: number | null } {
  const match = /^(.*?):(\d+)(?::(\d+))?$/.exec(raw);
  if (!match?.[1] || !match[2]) return { head: raw, line: null, column: null };
  const head = match[1];
  // Never confuse URL port (`http://localhost:5173`) with `:line`.
  const schemeMatch = SCHEME_RE.exec(head);
  if (schemeMatch && !head.slice(schemeMatch[0].length).includes("/")) {
    return { head: raw, line: null, column: null };
  }
  const line = Number.parseInt(match[2], 10);
  if (!Number.isInteger(line) || line < 1) return { head, line: null, column: null };
  const col = match[3] ? Number.parseInt(match[3], 10) : null;
  return { head, line, column: col !== null && Number.isInteger(col) && col >= 1 ? col : null };
}

function unwrapBundlerAndUrlPrefixes(input: string): string | null {
  let cur = input.trim();
  for (let i = 0; i < 4; i++) {
    if (/^rsc:\/\/React\/(?:Server|Client)\//i.test(cur)) {
      cur = cur.replace(/^rsc:\/\/React\/(?:Server|Client)\//i, "");
      continue;
    }
    if (/^webpack-internal:\/\//i.test(cur)) {
      cur = cur.replace(/^webpack-internal:\/\/\/(?:\([^/]+\)\/)?(?:\.\/)?/i, "");
      continue;
    }
    if (/^webpack:\/\//i.test(cur)) {
      cur = cur.replace(/^webpack:\/\/[^/]*\/(?:\.\/)?/i, "");
      continue;
    }
    if (/^turbopack:\/\//i.test(cur)) {
      cur = cur.replace(/^turbopack:\/\/\/(?:\[project\]\/)?/i, "");
      continue;
    }
    if (/^file:\/\//i.test(cur)) {
      let filePath = safeDecode(cur.replace(/^file:\/\//i, ""));
      if (/^\/[a-zA-Z]:\//.test(filePath)) filePath = filePath.slice(1);
      cur = filePath;
      break;
    }
    if (/^https?:\/\//i.test(cur)) {
      try {
        const parsed = new URL(cur);
        const decoded = safeDecode(parsed.pathname);
        if (decoded.startsWith("/@fs/")) {
          const fsPart = decoded.slice("/@fs/".length);
          cur = WINDOWS_DRIVE_RE.test(fsPart) ? fsPart : `/${fsPart}`;
        } else {
          cur = decoded.replace(/^\/+/, "");
        }
      } catch {
        return null;
      }
      break;
    }
    if (SCHEME_RE.test(cur)) {
      // Unknown non-source URL scheme (chrome-extension://, data://, blob://, etc.)
      return null;
    }
    if (cur.startsWith("/@fs/")) {
      const fsPart = safeDecode(cur.slice("/@fs/".length));
      cur = WINDOWS_DRIVE_RE.test(fsPart) ? fsPart : `/${fsPart}`;
      continue;
    }
    if (cur.startsWith("[project]/")) {
      cur = cur.slice("[project]/".length);
      continue;
    }
    break;
  }
  return cur;
}

function relativeToRoot(absPath: string, root: string): string | null {
  const normRoot = toPosixPath(root).replace(/\/+$/, "");
  const normAbs = toPosixPath(absPath);
  const isWin = WINDOWS_DRIVE_RE.test(normRoot) || WINDOWS_DRIVE_RE.test(normAbs);
  const cmpRoot = isWin ? normRoot.toLowerCase() : normRoot;
  const cmpAbs = isWin ? normAbs.toLowerCase() : normAbs;
  if (cmpAbs === cmpRoot) return null;
  const prefix = `${cmpRoot}/`;
  if (!cmpAbs.startsWith(prefix)) return null;
  const rel = normAbs.slice(prefix.length);
  return rel.length > 0 ? rel : null;
}

export interface SourceRootContext {
  readonly roots: readonly string[];
}

export function createSourceRootContext(cwd = process.cwd()): SourceRootContext {
  const roots = new Set<string>();
  const posixCwd = toPosixPath(cwd);
  const resolved = WINDOWS_DRIVE_RE.test(posixCwd)
    ? `${posixCwd.slice(0, 2)}${posix.normalize(posixCwd.slice(2))}`
    : toPosixPath(resolve(cwd));
  roots.add(resolved);
  if (!WINDOWS_DRIVE_RE.test(posixCwd) || process.platform === "win32") {
    try {
      const real = toPosixPath(realpathSync(cwd));
      if (real) roots.add(real);
    } catch {
      // ignore missing or synthetic cwd in unit tests
    }
  }
  return { roots: Array.from(roots) };
}

/**
 * Normalize a raw browser/framework source hint (React 18 `_debugSource`, Vue 3 `__file`,
 * Astro `data-astro-source-file`, Svelte `__svelte_meta`, Vite/Next/Webpack/Turbopack URLs,
 * or explicit `data-kiku-src`) into a clean, safe, workspace-relative `file` or `file:line`.
 *
 * Raw `stack:` hints from JS stack traces are degraded to file-only attribution here unless
 * resolved through a source map via `resolveStackSourceHint`.
 */
export function normalizeSourceHint(
  raw: string | null | undefined,
  cwdOrContext: string | SourceRootContext = process.cwd()
): string | null {
  if (!raw || typeof raw !== "string") return null;
  let trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512 || CONTROL_CHAR_RE.test(trimmed)) return null;

  let dropLine = false;
  if (trimmed.startsWith("stack:")) {
    trimmed = trimmed.slice("stack:".length).trim();
    dropLine = true;
    if (!trimmed) return null;
  }

  if (/^(?:javascript|data|blob|about|chrome-extension|moz-extension|safari-extension):/i.test(trimmed)) {
    return null;
  }

  const { head, line: parsedLine } = stripTrailingLineCol(trimmed);
  const line = dropLine ? null : parsedLine;
  const noHash = head.split("#")[0] ?? "";
  const noQuery = noHash.split("?")[0] ?? "";
  const unwrapped = unwrapBundlerAndUrlPrefixes(noQuery);
  if (!unwrapped) return null;

  let pathStr = toPosixPath(safeDecode(unwrapped)).trim();
  if (!pathStr || CONTROL_CHAR_RE.test(pathStr)) return null;

  const isAbsolute = pathStr.startsWith("/") || WINDOWS_DRIVE_RE.test(pathStr);
  if (isAbsolute) {
    if (WINDOWS_DRIVE_RE.test(pathStr)) {
      const drive = pathStr.slice(0, 2);
      pathStr = `${drive}${posix.normalize(pathStr.slice(2))}`;
    } else {
      pathStr = posix.normalize(pathStr);
    }
  } else {
    pathStr = pathStr.replace(/^(?:\.\/)+/, "");
  }

  if (
    !pathStr ||
    pathStr === "." ||
    pathStr === "/" ||
    TRAVERSAL_RE.test(pathStr) ||
    INTERNAL_OR_VENDOR_RE.test(pathStr) ||
    SECRET_DOTFILE_RE.test(pathStr)
  ) {
    return null;
  }

  if (isAbsolute) {
    const ctx = typeof cwdOrContext === "string" ? createSourceRootContext(cwdOrContext) : cwdOrContext;
    let rel: string | null = null;
    for (const root of ctx.roots) {
      rel = relativeToRoot(pathStr, root);
      if (rel) break;
    }
    if (rel) {
      pathStr = rel;
    } else {
      // Outside current workspace: allow only recognizable UI source files and never leak personal home dirs.
      if (!UI_SOURCE_EXT_RE.test(pathStr)) return null;
      pathStr = pathStr
        .replace(/^\/(?:Users|home)\/[^/]+\//i, "")
        .replace(/^[a-zA-Z]:\/Users\/[^/]+\//i, "")
        .replace(/^[a-zA-Z]:\//, "")
        .replace(/^\/+/, "");
    }
  }

  if (
    !pathStr ||
    pathStr.length > 300 ||
    pathStr.startsWith("/") ||
    pathStr.includes("://") ||
    TRAVERSAL_RE.test(pathStr) ||
    INTERNAL_OR_VENDOR_RE.test(pathStr) ||
    SECRET_DOTFILE_RE.test(pathStr)
  ) {
    return null;
  }

  return line !== null ? `${pathStr}:${line}` : pathStr;
}

export interface SourceMapV3 {
  readonly version: 3;
  readonly sources?: readonly (string | null)[];
  readonly sourceRoot?: string;
  readonly mappings?: string;
  readonly sections?: readonly {
    readonly offset: { readonly line: number; readonly column: number };
    readonly map?: SourceMapV3;
  }[];
}

export interface ResolvedSourcePosition {
  readonly source: string;
  readonly line: number;
  readonly column: number;
}

function decodeVlq(input: string, pos: number): { value: number; next: number } | null {
  let result = 0;
  let shift = 0;
  let idx = pos;
  while (idx < input.length) {
    const code = input.charCodeAt(idx++);
    if (code >= 128) return null;
    const digit = BASE64_LOOKUP[code]!;
    if (digit === 255) return null;
    const continuation = digit & 32;
    if (shift > 30) return null;
    result += (digit & 31) << shift;
    shift += 5;
    if (!continuation) {
      const value = (result & 1) === 1 ? -(result >>> 1) : result >>> 1;
      return { value, next: idx };
    }
  }
  return null;
}

function combineSourcePath(sourceRoot: string | undefined, rawSource: string): string {
  if (!sourceRoot || SCHEME_RE.test(rawSource) || rawSource.startsWith("/") || WINDOWS_DRIVE_RE.test(rawSource)) {
    return rawSource;
  }
  const cleanRoot = sourceRoot.endsWith("/") ? sourceRoot : `${sourceRoot}/`;
  return `${cleanRoot}${rawSource.replace(/^\.\//, "")}`;
}

/**
 * Resolve a 1-based generated `(genLine, genCol)` position through an ECMA-426 Source Map v3
 * (standard `mappings` or indexed `sections`) into a 1-based original `{ source, line, column }`.
 */
export function resolveSourceMapPosition(
  map: SourceMapV3 | null | undefined,
  genLine: number,
  genCol: number | null,
  depth = 0
): ResolvedSourcePosition | null {
  if (!map || map.version !== 3 || depth > 4 || !Number.isInteger(genLine) || genLine < 1) return null;
  const targetLine = genLine - 1;
  const targetCol = genCol !== null && Number.isInteger(genCol) && genCol >= 1 ? genCol - 1 : null;

  if (Array.isArray(map.sections) && map.sections.length > 0) {
    let chosen: NonNullable<SourceMapV3["sections"]>[number] | null = null;
    for (const section of map.sections) {
      const off = section?.offset;
      if (!off || typeof off.line !== "number" || typeof off.column !== "number") continue;
      if (off.line < targetLine || (off.line === targetLine && (targetCol === null || off.column <= targetCol))) {
        chosen = section;
      } else {
        break;
      }
    }
    if (!chosen?.map) return null;
    const relLine = targetLine - chosen.offset.line;
    const relCol =
      targetCol === null ? null : relLine === 0 ? Math.max(0, targetCol - chosen.offset.column) : targetCol;
    return resolveSourceMapPosition(
      chosen.map,
      relLine + 1,
      relCol === null ? null : relCol + 1,
      depth + 1
    );
  }

  if (typeof map.mappings !== "string" || !Array.isArray(map.sources)) return null;

  const mappings = map.mappings;
  let curLine = 0;
  let sourceIdx = 0;
  let origLine = 0;
  let origCol = 0;
  let idx = 0;

  type Seg = { genCol: number; mapped: boolean; sourceIdx: number; origLine: number; origCol: number };
  let bestBefore: Seg | null = null;
  let uniqueLineTarget: { sourceIdx: number; origLine: number; origCol: number } | null | "ambiguous" = null;

  while (idx <= mappings.length && curLine <= targetLine) {
    let segGenCol = 0;
    while (idx < mappings.length) {
      const ch = mappings.charCodeAt(idx);
      if (ch === 59 /* ; */) {
        idx++;
        break;
      }
      if (ch === 44 /* , */) {
        idx++;
        continue;
      }
      const dGenCol = decodeVlq(mappings, idx);
      if (!dGenCol) return null;
      idx = dGenCol.next;
      segGenCol += dGenCol.value;

      let mapped = false;
      if (idx < mappings.length && mappings.charCodeAt(idx) !== 44 && mappings.charCodeAt(idx) !== 59) {
        const dSrc = decodeVlq(mappings, idx);
        if (!dSrc) return null;
        idx = dSrc.next;
        const dOrigLine = decodeVlq(mappings, idx);
        if (!dOrigLine) return null;
        idx = dOrigLine.next;
        const dOrigCol = decodeVlq(mappings, idx);
        if (!dOrigCol) return null;
        idx = dOrigCol.next;
        sourceIdx += dSrc.value;
        origLine += dOrigLine.value;
        origCol += dOrigCol.value;
        mapped = true;
        // Optional name index delta
        if (idx < mappings.length && mappings.charCodeAt(idx) !== 44 && mappings.charCodeAt(idx) !== 59) {
          const dName = decodeVlq(mappings, idx);
          if (!dName) return null;
          idx = dName.next;
        }
      }

      if (curLine === targetLine) {
        const seg: Seg = { genCol: segGenCol, mapped, sourceIdx, origLine, origCol };
        if (targetCol !== null && segGenCol <= targetCol) {
          bestBefore = seg;
        }
        if (targetCol === null && mapped) {
          if (uniqueLineTarget === null) {
            uniqueLineTarget = { sourceIdx, origLine, origCol };
          } else if (
            uniqueLineTarget !== "ambiguous" &&
            (uniqueLineTarget.sourceIdx !== sourceIdx || uniqueLineTarget.origLine !== origLine)
          ) {
            uniqueLineTarget = "ambiguous";
          }
        }
      }

      if (idx < mappings.length && mappings.charCodeAt(idx) === 44) {
        idx++;
      }
    }
    if (curLine === targetLine) break;
    curLine++;
    if (idx === mappings.length) break;
  }

  let matched: { sourceIdx: number; origLine: number; origCol: number } | null = null;
  if (targetCol !== null) {
    if (bestBefore?.mapped) matched = bestBefore;
  } else if (uniqueLineTarget && uniqueLineTarget !== "ambiguous") {
    matched = uniqueLineTarget;
  }
  if (!matched || matched.origLine < 0 || matched.sourceIdx < 0) return null;

  const rawSource = map.sources[matched.sourceIdx];
  if (typeof rawSource !== "string" || !rawSource.trim() || CONTROL_CHAR_RE.test(rawSource)) return null;
  if (map.sourceRoot != null && typeof map.sourceRoot !== "string") return null;
  return {
    source: combineSourcePath(map.sourceRoot, rawSource.trim()),
    line: matched.origLine + 1,
    column: matched.origCol + 1,
  };
}

/** Extract the final `//# sourceMappingURL=...` (or `/*# sourceMappingURL=... *\/`) directive from JS text. */
export function extractSourceMappingUrl(jsText: string): string | null {
  if (!jsText) return null;
  const lines = jsText.split(/\r?\n/);
  let inspected = 0;
  for (let i = lines.length - 1; i >= 0 && inspected < 12; i--) {
    const line = lines[i]?.trim();
    if (!line) continue;
    inspected++;
    const lineMatch = /^\/\/[#@]\s*sourceMappingURL=(\S+)$/.exec(line);
    if (lineMatch?.[1]) return lineMatch[1];
    const blockMatch = /^\/\*[#@]\s*sourceMappingURL=(\S+?)\s*\*\/$/.exec(line);
    if (blockMatch?.[1]) return blockMatch[1];
  }
  return null;
}

/** Parse an inline `data:application/json[;charset=...][;base64],...` source map URI. */
export function parseInlineSourceMap(dataUri: string): SourceMapV3 | null {
  const uri = dataUri.trim();
  const comma = uri.indexOf(",");
  if (comma === -1 || uri.length - comma - 1 > 3 * MAX_SOURCEMAP_BYTES) return null;
  const match = /^data:application\/json(?:;charset=[^;,]+)?(;base64)?$/i.exec(uri.slice(0, comma));
  if (!match) return null;
  const encoded = uri.slice(comma + 1);
  try {
    let payload: string;
    if (match[1]) {
      const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
      if (Math.floor(encoded.length * 3 / 4) - padding > MAX_SOURCEMAP_BYTES) return null;
      payload = Buffer.from(encoded, "base64").toString("utf8");
    } else {
      payload = decodeURIComponent(encoded);
      if (Buffer.byteLength(payload, "utf8") > MAX_SOURCEMAP_BYTES) return null;
    }
    const parsed = JSON.parse(payload) as Partial<SourceMapV3>;
    return parsed && parsed.version === 3 ? (parsed as SourceMapV3) : null;
  } catch {
    return null;
  }
}

export interface CachedSourceMapEntry {
  readonly map: SourceMapV3;
  readonly mapBaseUrl: string;
}

export interface StackSourceResolveOptions {
  readonly rootCtx: SourceRootContext;
  readonly allowedOrigins: ReadonlySet<string>;
  readonly fetchModule: (url: string) => Promise<{ text: string; sourceMapHeader: string | null } | null>;
  readonly mapCache: Map<string, CachedSourceMapEntry | null>;
}

function httpUrl(input: string, base?: string): URL | null {
  if (CONTROL_CHAR_RE.test(input)) return null;
  try {
    const url = new URL(input, base);
    if (url.protocol === "http:" || url.protocol === "https:") return url;
  } catch {
    // Malformed URLs cannot be fetched or used to attribute a source.
  }
  return null;
}

function escapesSourceRoot(path: string, mapBase: URL, rootCtx: SourceRootContext): boolean {
  if (!TRAVERSAL_RE.test(path)) return false;
  // Rooted map entries may denote either a filesystem path or a dev-server path.
  if (path.startsWith("/") || URL_SCHEME_RE.test(path)) return true;

  const base = toPosixPath(safeDecode(mapBase.pathname));
  // Ordinary URL resolution already clamps relative paths at the origin root.
  if (!base.startsWith("/@fs/")) return false;
  const fsPath = base.slice("/@fs/".length);
  const fileBase = WINDOWS_DRIVE_RE.test(fsPath) ? fsPath : `/${fsPath}`;
  const relative = rootCtx.roots.map((root) => relativeToRoot(fileBase, root)).find((rel) => rel !== null);
  if (!relative) return true;
  let depth = posix.dirname(relative).split("/").filter((part) => part && part !== ".").length;
  for (const part of path.split("/")) {
    if (part === "..") {
      if (depth === 0) return true;
      depth--;
    } else if (part && part !== ".") {
      depth++;
    }
  }
  return false;
}

function resolveMappedSourceAgainstBase(
  mappedSource: string,
  mapBaseUrl: string,
  rootCtx: SourceRootContext
): string | null {
  const trimmed = mappedSource.trim();
  const base = httpUrl(mapBaseUrl);
  if (!base || CONTROL_CHAR_RE.test(trimmed)) return null;
  const path = toPosixPath(safeDecode(trimmed.split(/[?#]/, 1)[0]!));
  // URL unwrapping and source normalization can each decode percent escapes.
  for (const candidate of [path, toPosixPath(safeDecode(path))]) {
    if (CONTROL_CHAR_RE.test(candidate) || escapesSourceRoot(candidate, base, rootCtx)) return null;
  }
  if (WINDOWS_DRIVE_RE.test(path)) return toPosixPath(trimmed);
  // Bundler and file URLs are source labels understood by normalizeSourceHint; they are never fetched.
  if (SCHEME_RE.test(trimmed) && !/^https?:/i.test(trimmed)) return trimmed;
  if (path.startsWith("/") && rootCtx.roots.some((root) => relativeToRoot(path, root))) return trimmed;
  return httpUrl(trimmed, base.href)?.href ?? null;
}

async function loadSourceMapForModule(
  moduleUrl: string,
  opts: StackSourceResolveOptions
): Promise<CachedSourceMapEntry | null> {
  if (opts.mapCache.has(moduleUrl)) return opts.mapCache.get(moduleUrl) ?? null;

  const parsedModule = httpUrl(moduleUrl);
  if (!parsedModule || !opts.allowedOrigins.has(parsedModule.origin)) {
    opts.mapCache.set(moduleUrl, null);
    return null;
  }

  const fetched = await opts.fetchModule(moduleUrl).catch(() => null);
  if (!fetched) {
    opts.mapCache.set(moduleUrl, null);
    return null;
  }

  const directive = extractSourceMappingUrl(fetched.text) ?? fetched.sourceMapHeader;
  if (!directive) {
    opts.mapCache.set(moduleUrl, null);
    return null;
  }

  if (/^data:/i.test(directive)) {
    const map = parseInlineSourceMap(directive);
    const entry = map ? { map, mapBaseUrl: moduleUrl } : null;
    opts.mapCache.set(moduleUrl, entry);
    return entry;
  }

  const mapUrl = httpUrl(directive, parsedModule.href);
  if (!mapUrl || !opts.allowedOrigins.has(mapUrl.origin)) {
    opts.mapCache.set(moduleUrl, null);
    return null;
  }

  const mapResp = await opts.fetchModule(mapUrl.href).catch(() => null);
  if (!mapResp) {
    opts.mapCache.set(moduleUrl, null);
    return null;
  }

  try {
    const parsed = JSON.parse(mapResp.text) as Partial<SourceMapV3>;
    const entry = parsed && parsed.version === 3 ? { map: parsed as SourceMapV3, mapBaseUrl: mapUrl.href } : null;
    opts.mapCache.set(moduleUrl, entry);
    return entry;
  } catch {
    opts.mapCache.set(moduleUrl, null);
    return null;
  }
}

/**
 * Resolve a `stack:<url>:<genLine>[:<genCol>]` hint through its same-origin dev-server source map.
 * If a valid source map maps the generated position to original source coordinates, returns workspace-relative
 * `file:line`; otherwise degrades strictly to file-only attribution (`file`) so generated JS line numbers
 * are never misrepresented as original source lines.
 */
export async function resolveStackSourceHint(
  rawStackHint: string,
  opts: StackSourceResolveOptions
): Promise<string | null> {
  const trimmed = rawStackHint.trim();
  const withoutPrefix = trimmed.startsWith("stack:") ? trimmed.slice("stack:".length).trim() : trimmed;
  if (!withoutPrefix) return null;

  const { head: rawUrl, line: genLine, column: genCol } = stripTrailingLineCol(withoutPrefix);
  const fileOnlyFallback = normalizeSourceHint(`stack:${withoutPrefix}`, opts.rootCtx);

  if (genLine === null || !/^https?:\/\//i.test(rawUrl)) {
    return fileOnlyFallback;
  }

  const entry = await loadSourceMapForModule(rawUrl, opts);
  if (!entry) return fileOnlyFallback;

  const resolved = resolveSourceMapPosition(entry.map, genLine, genCol);
  if (!resolved) return fileOnlyFallback;

  const absOrUrlSource = resolveMappedSourceAgainstBase(resolved.source, entry.mapBaseUrl, opts.rootCtx);
  if (!absOrUrlSource) return fileOnlyFallback;
  const normalized = normalizeSourceHint(`${absOrUrlSource}:${resolved.line}`, opts.rootCtx);
  return normalized ?? fileOnlyFallback;
}
