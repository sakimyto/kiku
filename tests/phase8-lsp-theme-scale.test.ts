import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeProject } from "../src/analyze.ts";
import { emitContractCss } from "../src/compiler.ts";
import { parseContractBoundary } from "../src/contract.ts";
import {
  createLspStreamParser,
  encodeLspMessage,
  filePathToLspUri,
  handleLspMessage,
  KikuLspSession,
  type LspCodeAction,
  type LspDiagnostic,
  type LspMessage,
} from "../src/lsp.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { runStaticCheck } from "../src/static-check.ts";
import { createThemeController, getThemeInitScript } from "../src/theme.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");
const DIST_CLI = join(ROOT, "dist", "cli.js");

async function loadFixtureContract() {
  return parseContractBoundary({
    designMdPath: join(FIXTURES, "DESIGN.md"),
    themeCssPath: join(FIXTURES, "theme.css"),
    contractPath: join(FIXTURES, "kiku.contract.ts"),
  });
}

describe("Phase 8: modern CSS color-mix, theme runtime, zero-dep LSP, multi-route oracle & CI budgets", () => {
  test("emits color-scheme, color-mix() opacity utilities, contract gradients, ring/accent vars, and tree-shaken @keyframes", async () => {
    const contract = await loadFixtureContract();

    // Without animations, zero @keyframes bytes emitted
    const baseEmitted = emitContractCss(contract, {
      backend: "kiku-native",
      usedUtilities: [
        "bg-surface-accent/10",
        "text-ink-primary/80",
        "border-border-default/50",
        "ring-2",
        "ring-surface-accent",
        "outline-surface-accent",
        "divide-y",
        "divide-border-default",
        "accent-surface-accent",
        "bg-gradient-to-r",
        "from-surface-canvas",
        "via-surface-accent/10",
        "to-surface-card",
        "group-focus-within:opacity-100",
        "peer-checked:bg-surface-accent",
        "columns-2",
        "overscroll-contain",
      ],
    });

    expect(baseEmitted.css).toContain("color-scheme: light;");
    expect(baseEmitted.css).toContain("color-scheme: dark;");
    expect(baseEmitted.css).toContain(
      "background-color: color-mix(in oklab, var(--kiku-surface-accent) 10%, transparent);"
    );
    expect(baseEmitted.css).toContain(
      "color: color-mix(in oklab, var(--kiku-ink-primary) 80%, transparent);"
    );
    expect(baseEmitted.css).toContain(
      "border-color: color-mix(in oklab, var(--kiku-border-default) 50%, transparent);"
    );
    expect(baseEmitted.css).toContain("--kiku-ring-color: var(--kiku-surface-accent);");
    expect(baseEmitted.css).toContain("box-shadow: 0 0 0 2px var(--kiku-ring-color, currentColor);");
    expect(baseEmitted.css).toContain("outline-color: var(--kiku-surface-accent);");
    expect(baseEmitted.css).toContain("--kiku-divide-color: var(--kiku-border-default);");
    expect(baseEmitted.css).toContain("accent-color: var(--kiku-surface-accent);");
    expect(baseEmitted.css).toContain("--kiku-grad-from: var(--kiku-surface-canvas);");
    expect(baseEmitted.css).toContain("--kiku-grad-to: var(--kiku-surface-card);");
    expect(baseEmitted.css).toContain("linear-gradient(to right,");
    expect(baseEmitted.css).toContain(".group:focus-within");
    expect(baseEmitted.css).toContain(".peer:checked ~");
    expect(baseEmitted.css).toContain("columns: 2;");
    expect(baseEmitted.css).toContain("overscroll-behavior: contain;");
    expect(baseEmitted.css).not.toContain("@keyframes kiku-spin");
    expect(baseEmitted.css).not.toContain("@keyframes kiku-pulse");

    // With animate-spin + animate-pulse + @scope, keyframes appear inside @layer kiku.state outside @scope
    const animEmitted = emitContractCss(contract, {
      backend: "kiku-native",
      usedUtilities: ["animate-spin", "animate-pulse"],
      scope: ".kiku-root",
    });
    expect(animEmitted.css).toContain("animation: kiku-spin 1s linear infinite;");
    expect(animEmitted.css).toContain("@keyframes kiku-spin");
    expect(animEmitted.css).toContain("@keyframes kiku-pulse");
    const stateStart = animEmitted.css.indexOf("@layer kiku.state {");
    const spinPos = animEmitted.css.indexOf("@keyframes kiku-spin", stateStart);
    const scopeBlockStart = animEmitted.css.indexOf("@scope (.kiku-root)", stateStart);
    expect(spinPos).toBeGreaterThan(scopeBlockStart);
  });

  test("static-check composites text alpha contrast, flags forbidden gradient stops, and avoids false positives on bg-surface/alpha + gradients", async () => {
    const contract = await loadFixtureContract();
    const tmp = mkdtempSync(join(tmpdir(), "kiku-alpha-check-"));
    try {
      const f = join(tmp, "AlphaCheck.tsx");
      const content = [
        "export function AlphaCheck() {",
        "  return (",
        '    <main className="bg-surface-canvas">',
        '      <p className="text-ink-primary/20">Too translucent</p>',
        '      <div className="bg-surface-accent/10"><span className="text-ink-primary">Tinted banner</span></div>',
        '      <div className="bg-surface-card bg-gradient-to-r from-[#ff0000] to-surface-accent" />',
        "    </main>",
        "  );",
        "}",
      ].join("\n");
      writeFileSync(f, content);

      const res = runStaticCheck({ contract, files: [f], cwd: tmp });
      expect(res.passed).toBe(false);
      expect(
        res.diagnostics.some(
          (d) => d.code === "TREE_CONTRAST_FAIL" && d.message.includes("text-ink-primary/20")
        )
      ).toBe(true);
      expect(
        res.diagnostics.some(
          (d) => d.code === "COLOR_ROLE_MISUSE" && d.message.includes("from-[#ff0000]")
        )
      ).toBe(true);
      // bg-surface-card + bg-gradient-to-r must not conflict
      expect(res.diagnostics.some((d) => d.code === "CONFLICTING_UTILITY")).toBe(false);
      // bg-surface-accent/10 hands off cleanly as dynamic-surface instead of false-positiving
      expect(
        res.manifest.staticUnknownContrastNodes.some((n) => n.reason === "dynamic-surface")
      ).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test(
    "kiku/theme controller is SSR-safe and getThemeInitScript eliminates pre-paint dark FOUC in real Chromium",
    async () => {
      // 1. SSR + mock DOM target safety
      const script = getThemeInitScript({
        strategy: "data-theme",
        storageKey: "kiku-test-theme",
        defaultTheme: "light",
      });
      expect(Buffer.byteLength(script, "utf8")).toBeLessThan(600);
      expect(script).not.toContain("</script>");

      const classSet = new Set<string>();
      const attrs = new Map<string, string>();
      const mockTarget = {
        classList: {
          add: (...t: string[]) => t.forEach((x) => classSet.add(x)),
          remove: (...t: string[]) => t.forEach((x) => classSet.delete(x)),
        },
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        removeAttribute: (k: string) => attrs.delete(k),
        style: { colorScheme: "" },
      };

      const ctrl = createThemeController({
        strategy: "class",
        themes: ["light", "dark", "brand"],
        defaultTheme: "light",
        target: mockTarget,
      });
      const events: string[] = [];
      ctrl.subscribe((s) => events.push(s.resolvedTheme));
      expect(ctrl.getResolvedTheme()).toBe("light");
      ctrl.cycleTheme();
      expect(ctrl.getResolvedTheme()).toBe("dark");
      expect(classSet.has("dark")).toBe(true);
      expect(mockTarget.style.colorScheme).toBe("dark");
      ctrl.cycleTheme();
      expect(ctrl.getResolvedTheme()).toBe("brand");
      expect(classSet.has("theme-brand")).toBe(true);
      expect(attrs.get("data-theme")).toBe("brand");
      expect(events).toEqual(["dark", "brand"]);
      ctrl.destroy();

      // 2. Real Chromium zero-FOUC verification with live local HTTP page & transpiled theme module
      const contract = await loadFixtureContract();
      const css = emitContractCss({
        ...contract,
        visual: { ...contract.visual, themeSwitchStrategy: "data-theme" },
      }).css;
      const themeTs = readFileSync(join(ROOT, "src", "theme.ts"), "utf8");
      const themeJs = new Bun.Transpiler({ loader: "ts" }).transformSync(themeTs);

      const server = createServer((req, res) => {
        if (req.url === "/theme.js") {
          res.writeHead(200, { "Content-Type": "application/javascript" });
          res.end(themeJs);
          return;
        }
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <script>${script}</script>
  <style>${css}</style>
</head>
<body class="bg-surface-canvas text-ink-primary">
  <button id="toggle" class="k-button">Switch Theme</button>
  <script type="module">
    import { createThemeController } from "/theme.js";
    window.__kikuThemeCtrl = createThemeController({ strategy: "data-theme", storageKey: "kiku-test-theme", defaultTheme: "light" });
    document.getElementById("toggle").addEventListener("click", () => window.__kikuThemeCtrl.cycleTheme());
  </script>
</body>
</html>`);
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const port = (server.address() as { port: number }).port;
      const engine = new KikuOracleEngine();
      try {
        const browser = await engine.ensureBrowser();
        const context = await browser.newContext();
        const page = await context.newPage();
        await page.addInitScript(() => {
          localStorage.setItem("kiku-test-theme", "dark");
        });
        await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "domcontentloaded" });

        // Immediately on initial parse, data-theme="dark" and colorScheme="dark" without flash
        const initial = await page.evaluate(() => ({
          dataTheme: document.documentElement.getAttribute("data-theme"),
          colorScheme: document.documentElement.style.colorScheme,
        }));
        expect(initial.dataTheme).toBe("dark");
        expect(initial.colorScheme).toBe("dark");

        // Wait for module load then click toggle to cycle back to light
        await page.waitForFunction(() => Boolean((window as unknown as { __kikuThemeCtrl?: unknown }).__kikuThemeCtrl));
        await page.click("#toggle");
        const afterClick = await page.evaluate(() => ({
          dataTheme: document.documentElement.getAttribute("data-theme"),
          stored: localStorage.getItem("kiku-test-theme"),
        }));
        expect(afterClick.dataTheme).toBe("light");
        expect(afterClick.stored).toBe("light");
        await context.close();
      } finally {
        await engine.close();
        server.close();
      }
    },
    20000
  );

  test("LSP framing + full session handles initialize, live diagnostics, completion, WCAG hover table, and codeAction quick-fix", async () => {
    // 1. Chunked framing round-trip with multi-byte UTF-8 characters
    const received: LspMessage[] = [];
    const feed = createLspStreamParser((m) => received.push(m));
    const frameA = encodeLspMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { label: "規矩日本語" } });
    const frameB = encodeLspMessage({ jsonrpc: "2.0", id: 2, method: "shutdown" });
    const joined = Buffer.concat([frameA, frameB]);
    // Split every 5 bytes across UTF-8 and header boundaries
    for (let i = 0; i < joined.length; i += 5) {
      feed(joined.subarray(i, i + 5));
    }
    expect(received.length).toBe(2);
    expect((received[0]!.params as { label: string }).label).toBe("規矩日本語");
    expect(received[1]!.method).toBe("shutdown");

    // 2. Full LSP session lifecycle
    const contract = await loadFixtureContract();
    const tmp = mkdtempSync(join(tmpdir(), "kiku-lsp-"));
    try {
      const filePath = join(tmp, "LspDemo.tsx");
      const uri = filePathToLspUri(filePath);
      const session = new KikuLspSession({ cwd: tmp, contract });

      const initReplies = await handleLspMessage(session, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { rootUri: filePathToLspUri(tmp) },
      });
      const initRes = initReplies[0]!.result as {
        serverInfo: { name: string; version: string };
        capabilities: Record<string, unknown>;
      };
      expect(initRes.serverInfo.name).toBe("kiku-lsp");
      expect(initRes.capabilities["hoverProvider"]).toBe(true);

      const brokenText = [
        'import { kiku } from "kiku/ui";',
        "export function LspDemo() {",
        "  return (",
        '    <section className="bg-surface-card p-4">',
        '      <p className="text-ink-faint text-sm">Low contrast</p>',
        '      <div className="relative z-50" />',
        '      <button className={kiku("',
        "    </section>",
        "  );",
        "}",
      ].join("\n");

      const openReplies = await handleLspMessage(session, {
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: {
          textDocument: { uri, version: 1, text: brokenText },
        },
      });
      const diagNotif = openReplies[0]!;
      expect(diagNotif.method).toBe("textDocument/publishDiagnostics");
      const diags = (diagNotif.params as { diagnostics: LspDiagnostic[] }).diagnostics;
      expect(diags.some((d) => d.code === "TREE_CONTRAST_FAIL")).toBe(true);
      expect(diags.some((d) => d.code === "RAW_ZINDEX_FORBIDDEN")).toBe(true);

      // Completions inside kiku("
      const roleLine = brokenText.split("\n")[6]!;
      const roleCompReplies = await handleLspMessage(session, {
        jsonrpc: "2.0",
        id: 2,
        method: "textDocument/completion",
        params: {
          textDocument: { uri },
          position: { line: 6, character: roleLine.length },
        },
      });
      const roleItems = (roleCompReplies[0]!.result as { items: Array<{ label: string }> }).items;
      expect(roleItems.some((i) => i.label === "button")).toBe(true);

      // Completions inside utility class
      const tokCompReplies = await handleLspMessage(session, {
        jsonrpc: "2.0",
        id: 3,
        method: "textDocument/completion",
        params: {
          textDocument: { uri },
          position: { line: 3, character: 26 },
        },
      });
      const tokItems = (tokCompReplies[0]!.result as { items: Array<{ label: string }> }).items;
      expect(tokItems.some((i) => i.label === "bg-surface-card")).toBe(true);

      // Hover on text-ink-faint displays WCAG contrast table
      const hoverReplies = await handleLspMessage(session, {
        jsonrpc: "2.0",
        id: 4,
        method: "textDocument/hover",
        params: {
          textDocument: { uri },
          position: { line: 4, character: 24 },
        },
      });
      const hoverVal = (hoverReplies[0]!.result as { contents: { value: string } }).contents.value;
      expect(hoverVal).toContain("kiku ink: `faint`");
      expect(hoverVal).toContain("| Surface (");
      expect(hoverVal).toContain("FAIL");

      // CodeAction quick-fix for TREE_CONTRAST_FAIL on line 4
      const contrastDiag = diags.find((d) => d.code === "TREE_CONTRAST_FAIL")!;
      const actionReplies = await handleLspMessage(session, {
        jsonrpc: "2.0",
        id: 5,
        method: "textDocument/codeAction",
        params: {
          textDocument: { uri },
          range: contrastDiag.range,
        },
      });
      const actions = actionReplies[0]!.result as LspCodeAction[];
      expect(actions.length).toBeGreaterThan(0);
      expect(actions[0]!.kind).toBe("quickfix");
      const edit = actions[0]!.edit.changes[uri]![0]!;
      expect(edit.newText).toMatch(/^text-ink-/);

      // Apply both fixes via didChange and verify 0 diagnostics
      const line4 = brokenText.split("\n")[4]!;
      const fixedLine4 =
        line4.slice(0, edit.range.start.character) +
        edit.newText +
        line4.slice(edit.range.end.character);
      const fixedLines = brokenText.split("\n");
      fixedLines[4] = fixedLine4;
      fixedLines[5] = '      <div className="relative layer-modal" />';
      fixedLines[6] = '      <button type="button" className={kiku("button", { variant: "primary", size: "md" })}>Save</button>';

      const changeReplies = await handleLspMessage(session, {
        jsonrpc: "2.0",
        method: "textDocument/didChange",
        params: {
          textDocument: { uri, version: 2 },
          contentChanges: [{ text: fixedLines.join("\n") }],
        },
      });
      const cleanDiags = (changeReplies[0]!.params as { diagnostics: LspDiagnostic[] }).diagnostics;
      expect(cleanDiags.length).toBe(0);

      const shutReplies = await handleLspMessage(session, {
        jsonrpc: "2.0",
        id: 6,
        method: "shutdown",
      });
      expect(shutReplies[0]!.result).toBeNull();

      // 3. Real Node CLI stdio pipe (`node dist/cli.js lsp`) when dist is built
      if (existsSync(DIST_CLI)) {
        const proc = Bun.spawn(["node", DIST_CLI, "lsp"], {
          cwd: ROOT,
          stdin: "pipe",
          stdout: "pipe",
          stderr: "pipe",
        });
        const initFrame = encodeLspMessage({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { rootUri: filePathToLspUri(FIXTURES) },
        });
        const openFrame = encodeLspMessage({
          jsonrpc: "2.0",
          method: "textDocument/didOpen",
          params: {
            textDocument: { uri, version: 1, text: brokenText },
          },
        });
        const exitFrame = encodeLspMessage({ jsonrpc: "2.0", method: "exit" });
        proc.stdin.write(initFrame);
        proc.stdin.write(openFrame);
        proc.stdin.write(encodeLspMessage({ jsonrpc: "2.0", id: 2, method: "shutdown" }));
        proc.stdin.write(exitFrame);
        proc.stdin.end();

        const [outBuf, exitCode] = await Promise.all([
          new Response(proc.stdout).arrayBuffer(),
          proc.exited,
        ]);
        expect(exitCode).toBe(0);
        const stdioMsgs: LspMessage[] = [];
        createLspStreamParser((m) => stdioMsgs.push(m))(Buffer.from(outBuf));
        expect(stdioMsgs.some((m) => m.id === 1)).toBe(true);
        expect(
          stdioMsgs.some(
            (m) =>
              m.method === "textDocument/publishDiagnostics" &&
              Array.isArray((m.params as { diagnostics?: unknown[] }).diagnostics) &&
              (m.params as { diagnostics: unknown[] }).diagnostics.length > 0
          )
        ).toBe(true);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test(
    "multi-route warm-browser verification and CI bundle/adoption budgets work in API & Node CLI",
    async () => {
      const contract = await loadFixtureContract();
      const server = createServer((req, res) => {
        res.writeHead(200, { "Content-Type": "text/html" });
        if (req.url === "/broken") {
          res.end(`<!doctype html><html><body style="background:#ffffff;margin:0;padding:16px">
            <p style="color:#d4d4d8;font-size:14px">Faint unreadable copy</p>
          </body></html>`);
          return;
        }
        res.end(`<!doctype html><html><body style="background:#ffffff;color:#09090b;margin:0;padding:16px">
          <main><h1>Clean Route</h1><button type="button" style="min-height:44px;min-width:44px;padding:8px 16px;background:#1d4ed8;color:#ffffff">Action</button></main>
        </body></html>`);
      });

      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const port = (server.address() as { port: number }).port;
      const baseUrl = `http://127.0.0.1:${port}`;

      const engine = new KikuOracleEngine();
      try {
        const multi = await engine.verifyRoutes(baseUrl, ["/clean", "/broken"], {
          viewports: ["1280x800"],
        });
        expect(multi.summary.routesChecked).toBe(2);
        expect(multi.summary.routesFailed).toBe(1);
        expect(multi.summary.passed).toBe(false);
        expect(multi.routes[0]!.report.summary.passed).toBe(true);
        expect(multi.routes[1]!.report.summary.passed).toBe(false);

        if (existsSync(DIST_CLI)) {
          const runAsyncNode = async (args: string[]) => {
            const proc = Bun.spawn(["node", DIST_CLI, ...args], {
              cwd: ROOT,
              stdout: "pipe",
              stderr: "pipe",
            });
            const [stdout, stderr, status] = await Promise.all([
              new Response(proc.stdout).text(),
              new Response(proc.stderr).text(),
              proc.exited,
            ]);
            return { status, stdout, stderr };
          };

          const okCli = await runAsyncNode([
            "verify",
            baseUrl,
            "--routes",
            "/clean",
            "--viewports",
            "1280x800",
            "--format",
            "pretty",
          ]);
          expect(okCli.status).toBe(0);
          expect(okCli.stdout).toContain("kiku verify --routes: PASSED");

          const failSarif = await runAsyncNode([
            "verify",
            baseUrl,
            "--routes",
            "/clean,/broken",
            "--viewports",
            "1280x800",
            "--format",
            "sarif",
          ]);
          expect(failSarif.status).toBe(1);
          const sarif = JSON.parse(failSarif.stdout) as {
            version: string;
            runs: { results: Array<{ properties?: { route?: string } }> }[];
          };
          expect(sarif.version).toBe("2.1.0");
          expect(sarif.runs[0]!.results.some((r) => r.properties?.route === "/broken")).toBe(true);
        }
      } finally {
        await engine.close();
        server.close();
      }

      // Analyze CI budget enforcement & modern token counting
      const tmp = mkdtempSync(join(tmpdir(), "kiku-analyze-budget-"));
      try {
        const page = join(tmp, "Page.tsx");
        writeFileSync(
          page,
          [
            'import { kiku } from "kiku/ui";',
            "export function Page() {",
            '  return <main className="bg-surface-accent/10 border-border-default from-surface-canvas to-surface-card"><button className={kiku("button", { variant: "primary" })}>Go</button></main>;',
            "}",
          ].join("\n")
        );

        const passRep = analyzeProject({
          contract,
          files: [page],
          cwd: tmp,
          budgets: { maxCssBytes: 100000, minAdoptionPct: 25 },
        });
        expect(passRep.tokens.usedSurfaces).toContain("accent");
        expect(passRep.tokens.usedSurfaces).toContain("canvas");
        expect(passRep.tokens.usedSurfaces).toContain("card");
        expect(passRep.tokens.usedBorders).toContain("default");
        expect(passRep.budgets?.passed).toBe(true);

        const failRep = analyzeProject({
          contract,
          files: [page],
          cwd: tmp,
          budgets: { maxCssBytes: 100, minAdoptionPct: 99, maxUnusedTokens: 0 },
        });
        expect(failRep.budgets?.passed).toBe(false);
        expect(failRep.budgets?.failures.length).toBeGreaterThanOrEqual(2);

        if (existsSync(DIST_CLI)) {
          const cliFail = spawnSync(
            "node",
            [
              DIST_CLI,
              "analyze",
              page,
              "--design",
              join(FIXTURES, "DESIGN.md"),
              "--theme",
              join(FIXTURES, "theme.css"),
              "--contract",
              join(FIXTURES, "kiku.contract.ts"),
              "--max-css-bytes",
              "100",
              "--format",
              "pretty",
            ],
            { cwd: ROOT, encoding: "utf8" }
          );
          expect(cliFail.status).toBe(1);
          expect(cliFail.stdout).toContain("Budgets:  FAILED");
        }
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    },
    25000
  );
});
