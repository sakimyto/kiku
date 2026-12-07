import { describe, expect, test } from "bun:test";
import { createSourceRootContext, normalizeSourceHint } from "../src/source-attribution.ts";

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
});
