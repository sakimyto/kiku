import { describe, expect, test } from "bun:test";
import {
  createSourceRootContext,
  extractSourceMappingUrl,
  normalizeSourceHint,
  parseInlineSourceMap,
  resolveSourceMapPosition,
  resolveStackSourceHint,
  type CachedSourceMapEntry,
  type SourceMapV3,
} from "../src/source-attribution.ts";

describe("normalizeSourceHint", () => {
  const posixCtx = createSourceRootContext("/Users/alice/work/my-app");
  const winCtx = createSourceRootContext("C:\\Users\\alice\\work\\my-app");

  test("preserves clean relative source hints and strips column numbers", () => {
    expect(normalizeSourceHint("Table.tsx:18", posixCtx)).toBe("Table.tsx:18");
    expect(normalizeSourceHint("./src/components/Card.tsx:42:11", posixCtx)).toBe("src/components/Card.tsx:42");
    expect(normalizeSourceHint("src/components/Drawer.vue", posixCtx)).toBe("src/components/Drawer.vue");
  });

  test("normalizes absolute workspace paths on POSIX and Windows without leaking home directories", () => {
    expect(normalizeSourceHint("/Users/alice/work/my-app/src/Card.tsx:42", posixCtx)).toBe("src/Card.tsx:42");
    expect(normalizeSourceHint("file:///Users/alice/work/my-app/src/Modal.tsx:55:9", posixCtx)).toBe("src/Modal.tsx:55");
    expect(normalizeSourceHint("C:\\Users\\alice\\work\\my-app\\src\\Card.tsx:42", winCtx)).toBe("src/Card.tsx:42");
    expect(normalizeSourceHint("file:///C:/Users/alice/work/my-app/src/Card.tsx:42:3", winCtx)).toBe("src/Card.tsx:42");
    // Outside cwd: strips personal home directory prefix while preserving non-colliding project context
    expect(normalizeSourceHint("/Users/alice/other-repo/src/Card.tsx:12", posixCtx)).toBe("other-repo/src/Card.tsx:12");
    expect(normalizeSourceHint("/Users/alice/other-repo/src/Card.tsx:12", posixCtx)).not.toContain("alice");
  });

  test("unwraps Vite, Next.js Webpack, Turbopack, and RSC dev-server URLs cleanly", () => {
    expect(
      normalizeSourceHint("http://localhost:5173/src/components/Card.tsx?t=1733552100:42:11", posixCtx)
    ).toBe("src/components/Card.tsx:42");
    expect(
      normalizeSourceHint("http://localhost:5173/@fs/Users/alice/work/my-app/src/Card.tsx?import:42:5", posixCtx)
    ).toBe("src/Card.tsx:42");
    expect(
      normalizeSourceHint(
        "webpack-internal:///(app-pages-browser)/./src/app/(marketing)/page.tsx:88:12",
        posixCtx
      )
    ).toBe("src/app/(marketing)/page.tsx:88");
    expect(
      normalizeSourceHint("turbopack:///[project]/src/app/[id]/page.tsx:31:7", posixCtx)
    ).toBe("src/app/[id]/page.tsx:31");
    expect(
      normalizeSourceHint(
        "rsc://React/Server/webpack-internal:///(rsc)/./src/app/page.tsx:19:3",
        posixCtx
      )
    ).toBe("src/app/page.tsx:19");
    expect(
      normalizeSourceHint("http://localhost:3000/src/app/%5Bid%5D/page.tsx:10:2", posixCtx)
    ).toBe("src/app/[id]/page.tsx:10");
  });

  test("rejects vendor modules, traversal, secret dotfiles, bare origins, and unsafe schemes", () => {
    expect(normalizeSourceHint("http://localhost:5173/node_modules/.vite/deps/react-dom.js:999:1", posixCtx)).toBeNull();
    expect(normalizeSourceHint("http://localhost:5173/@vite/client:10:2", posixCtx)).toBeNull();
    expect(normalizeSourceHint("http://localhost:5173/@react-refresh:1:1", posixCtx)).toBeNull();
    expect(normalizeSourceHint("http://localhost:5173", posixCtx)).toBeNull();
    expect(normalizeSourceHint("../../etc/passwd:1", posixCtx)).toBeNull();
    expect(normalizeSourceHint("/Users/alice/work/my-app/.env:1", posixCtx)).toBeNull();
    expect(normalizeSourceHint("/Users/alice/work/my-app/.git/config:3", posixCtx)).toBeNull();
    expect(normalizeSourceHint("/etc/passwd:1", posixCtx)).toBeNull();
    expect(normalizeSourceHint("javascript:alert(1)", posixCtx)).toBeNull();
    expect(normalizeSourceHint("chrome-extension://abcdef/content.js:5", posixCtx)).toBeNull();
    expect(normalizeSourceHint("", posixCtx)).toBeNull();
    expect(normalizeSourceHint(null, posixCtx)).toBeNull();
  });

  test("degrades raw stack: hints to file-only synchronously and resolves generated coordinates through source maps", async () => {
    // Synchronous fallback MUST NOT present generated line 7 as original TSX line 7
    expect(
      normalizeSourceHint("stack:http://localhost:5173/src/components/IconButton.tsx?t=123:7:12", posixCtx)
    ).toBe("src/components/IconButton.tsx");
    expect(
      normalizeSourceHint("stack:webpack-internal:///(app-pages-browser)/./src/app/(admin)/DeleteModal.tsx:30:9", posixCtx)
    ).toBe("src/app/(admin)/DeleteModal.tsx");

    // Source Map v3 VLQ: generated line 7 col 12 (0-based 6, 11) -> original line 2 col 5 (0-based 1, 4)
    const map: SourceMapV3 = {
      version: 3,
      sources: ["IconButton.tsx"],
      mappings: ";;;;;;WACI",
    };
    expect(resolveSourceMapPosition(map, 7, 12)).toEqual({
      source: "IconButton.tsx",
      line: 2,
      column: 5,
    });
    // Position before first mapped segment on line 7 (unmapped generated preamble) returns null
    expect(resolveSourceMapPosition(map, 7, 4)).toBeNull();

    // Indexed source map (sections)
    const indexedMap: SourceMapV3 = {
      version: 3,
      sections: [
        { offset: { line: 0, column: 0 }, map: { version: 3, sources: ["Header.tsx"], mappings: "AAAA" } },
        { offset: { line: 5, column: 0 }, map: { version: 3, sources: ["IconButton.tsx"], mappings: ";WACI" } },
      ],
    };
    expect(resolveSourceMapPosition(indexedMap, 7, 12)).toEqual({
      source: "IconButton.tsx",
      line: 2,
      column: 5,
    });

    // Inline base64 data URI extraction + parsing
    const inlineUri = `data:application/json;charset=utf-8;base64,${Buffer.from(JSON.stringify(map)).toString("base64")}`;
    const transformedJs = `import { jsxDEV } from "react/jsx-dev-runtime";\nexport function IconButton() {}\n//# sourceMappingURL=${inlineUri}\n`;
    const directive = extractSourceMappingUrl(transformedJs);
    expect(directive).toBe(inlineUri);
    expect(parseInlineSourceMap(directive!)).toEqual(map);

    // End-to-end resolveStackSourceHint with inline map resolves generated line 7 -> original line 2
    const mapCache = new Map<string, CachedSourceMapEntry | null>();
    const resolvedInline = await resolveStackSourceHint(
      "stack:http://localhost:5173/src/components/IconButton.tsx?t=123:7:12",
      {
        rootCtx: posixCtx,
        allowedOrigins: new Set(["http://localhost:5173"]),
        mapCache,
        fetchModule: async (url) =>
          url === "http://localhost:5173/src/components/IconButton.tsx?t=123"
            ? { text: transformedJs, sourceMapHeader: null }
            : null,
      }
    );
    expect(resolvedInline).toBe("src/components/IconButton.tsx:2");

    // External .map file via SourceMap response header
    const externalCache = new Map<string, CachedSourceMapEntry | null>();
    const resolvedExternal = await resolveStackSourceHint(
      "stack:http://localhost:5173/src/components/IconButton.tsx:7:12",
      {
        rootCtx: posixCtx,
        allowedOrigins: new Set(["http://localhost:5173"]),
        mapCache: externalCache,
        fetchModule: async (url) => {
          if (url === "http://localhost:5173/src/components/IconButton.tsx") {
            return { text: "export function IconButton() {}", sourceMapHeader: "IconButton.tsx.map" };
          }
          if (url === "http://localhost:5173/src/components/IconButton.tsx.map") {
            return { text: JSON.stringify(map), sourceMapHeader: null };
          }
          return null;
        },
      }
    );
    expect(resolvedExternal).toBe("src/components/IconButton.tsx:2");

    // Cross-origin or missing source map degrades strictly to file-only attribution (never emits generated line 7)
    const unmapped = await resolveStackSourceHint(
      "stack:http://evil.example/src/components/IconButton.tsx:7:12",
      {
        rootCtx: posixCtx,
        allowedOrigins: new Set(["http://localhost:5173"]),
        mapCache: new Map(),
        fetchModule: async () => {
          throw new Error("cross-origin URL must never be fetched");
        },
      }
    );
    expect(unmapped).toBe("src/components/IconButton.tsx");
  });
});
