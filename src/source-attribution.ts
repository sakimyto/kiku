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

function stripTrailingLineCol(raw: string): { head: string; line: number | null } {
  const match = /^(.*?):(\d+)(?::(\d+))?$/.exec(raw);
  if (!match?.[1] || !match[2]) return { head: raw, line: null };
  const head = match[1];
  // Never confuse URL port (`http://localhost:5173`) with `:line`.
  const schemeMatch = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.exec(head);
  if (schemeMatch && !head.slice(schemeMatch[0].length).includes("/")) {
    return { head: raw, line: null };
  }
  const line = Number.parseInt(match[2], 10);
  if (!Number.isInteger(line) || line < 1) return { head, line: null };
  return { head, line };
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
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(cur)) {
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
 * Normalize a raw browser/framework source hint (React 18 `_debugSource`, React 19 `_debugStack`,
 * Vue 3 `__file`, Astro `data-astro-source-file`, Svelte `__svelte_meta`, Vite/Next/Webpack/Turbopack URLs,
 * or explicit `data-kiku-src`) into a clean, safe, workspace-relative `file` or `file:line`.
 */
export function normalizeSourceHint(
  raw: string | null | undefined,
  cwdOrContext: string | SourceRootContext = process.cwd()
): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512 || CONTROL_CHAR_RE.test(trimmed)) return null;
  if (/^(?:javascript|data|blob|about|chrome-extension|moz-extension|safari-extension):/i.test(trimmed)) {
    return null;
  }

  const { head, line } = stripTrailingLineCol(trimmed);
  const noHash = head.split("#")[0] ?? "";
  const noQuery = noHash.split("?")[0] ?? "";
  const unwrapped = unwrapBundlerAndUrlPrefixes(noQuery);
  if (!unwrapped) return null;

  let pathStr = toPosixPath(safeDecode(unwrapped)).trim();
  if (!pathStr || CONTROL_CHAR_RE.test(pathStr)) return null;

  const isAbsolute = pathStr.startsWith("/") || WINDOWS_DRIVE_RE.test(pathStr);
  if (isAbsolute) {
    // Preserve drive prefix when normalizing segments with posix.normalize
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
