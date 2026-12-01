import packageJson from "../package.json";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateStandaloneBundle } from "../src/bundle.ts";
import { emitContractCss } from "../src/compiler.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { KIKU_ELEMENT_TAGS, KIKU_ELEMENTS_RUNTIME_SCRIPT } from "../src/elements.ts";
import { importDesignTokens, parseTailwindV3Config } from "../src/importer.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { alertDialogAttrs, comboboxAttrs } from "../src/primitives.ts";
import { runStaticCheck } from "../src/static-check.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");
const CLI_PATH = join(ROOT, "src", "cli.ts");

let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";
let engine: KikuOracleEngine;
const routes: Record<string, { body: string; type: string }> = {};

beforeAll(async () => {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      const entry = routes[url.pathname];
      if (entry) {
        return new Response(entry.body, { headers: { "content-type": entry.type } });
      }
      return new Response("Not found", { status: 404 });
    },
  });
  baseUrl = `http://127.0.0.1:${server.port}`;
  engine = new KikuOracleEngine();
  await engine.ensureBrowser();
});

afterAll(async () => {
  await engine.close();
  server.stop(true);
});

describe("Phase 11 v1.0.0 Stable: Typed @property, Fluid clamp, CDN bundle + SRI, Tailwind v3 AST import & 12 Elements", () => {
  test("compiles @property typed colors, fluid clamp typography/spacing, backdrop:/popover-open:/supports-[...] & passes static-check cleanly", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-v1-css-"));
    try {
      const contract = await parseContractBoundary({
        designMdPath: join(FIXTURES, "DESIGN.md"),
        themeCssPath: join(FIXTURES, "theme.css"),
        contractPath: join(FIXTURES, "kiku.contract.ts"),
      });

      const emitted = emitContractCss(contract, {
        backend: "kiku-native",
        emitTypedProperties: true,
        usedUtilities: [
          "text-fluid-sm",
          "text-fluid-2xl",
          "text-fluid-4xl",
          "p-fluid",
          "px-fluid",
          "py-fluid",
          "gap-fluid",
          "overscroll-contain",
          "touch-manipulation",
          "isolate",
          "content-auto",
          "field-sizing-content",
          "interpolate-size",
          "backdrop:bg-surface-canvas/80",
          "popover-open:opacity-100",
          "supports-[display:grid]:grid",
        ],
      });

      expect(emitted.css).toContain("@property --kiku-surface-canvas {");
      expect(emitted.css).toContain('syntax: "<color>";');
      expect(emitted.css).toContain("initial-value: #ffffff;");
      expect(emitted.css).toContain("clamp(");
      expect(emitted.css).toContain("overscroll-behavior: contain;");
      expect(emitted.css).toContain("touch-action: manipulation;");
      expect(emitted.css).toContain("isolation: isolate;");
      expect(emitted.css).toContain("content-visibility: auto;");
      expect(emitted.css).toContain("field-sizing: content;");
      expect(emitted.css).toContain("interpolate-size: allow-keywords;");
      expect(emitted.css).toContain("::backdrop");
      expect(emitted.css).toContain(":popover-open");
      expect(emitted.css).toContain("@supports (display:grid)");

      const htmlFile = join(tmp, "FluidPage.html");
      writeFileSync(
        htmlFile,
        '<main class="bg-surface-canvas p-fluid"><h1 class="text-fluid-2xl text-ink-primary">Fluid Title</h1><p class="text-fluid-base text-ink-secondary">Body text</p></main>'
      );
      const staticRes = runStaticCheck({
        contract,
        files: [htmlFile],
        cwd: tmp,
      });
      expect(staticRes.passed).toBe(true);
      expect(staticRes.diagnostics.length).toBe(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("generateStandaloneBundle & kiku bundle emit SRI-hashed assets and run standalone in Chromium with 0 oracle violations", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-v1-bundle-"));
    try {
      const outDir = join(tmp, "cdn-dist");
      const cli = spawnSync(
        "bun",
        [
          "run",
          CLI_PATH,
          "bundle",
          "--design",
          join(FIXTURES, "DESIGN.md"),
          "--theme",
          join(FIXTURES, "theme.css"),
          "--contract",
          join(FIXTURES, "kiku.contract.ts"),
          "--typed-properties",
          "--out-dir",
          outDir,
        ],
        { cwd: ROOT, encoding: "utf8" }
      );
      expect(cli.status).toBe(0);
      const cliJson = JSON.parse(cli.stdout) as {
        bundled: boolean;
        version: string;
        files: Array<{ filename: string; bytes: number; gzipBytes: number; integrity: string }>;
      };
      expect(cliJson.bundled).toBe(true);
      expect(cliJson.version).toBe(packageJson.version);
      expect(cliJson.files.length).toBe(6);

      const manifest = JSON.parse(readFileSync(join(outDir, "kiku.manifest.json"), "utf8")) as {
        schema: string;
        files: Record<string, { bytes: number; gzipBytes: number; integrity: string }>;
      };
      expect(manifest.schema).toBe("kiku.bundle.v1");

      for (const fname of ["kiku.css", "kiku.min.css", "kiku-theme-init.js", "kiku-runtime.js", "kiku.tokens.json"]) {
        const diskPath = join(outDir, fname);
        expect(existsSync(diskPath)).toBe(true);
        const buf = readFileSync(diskPath);
        const expectedSri = `sha256-${createHash("sha256").update(buf).digest("base64")}`;
        expect(manifest.files[fname]?.integrity).toBe(expectedSri);
        expect(manifest.files[fname]?.bytes).toBe(buf.length);
      }

      // Serve standalone zero-build page using ONLY the generated bundle files
      routes["/cdn/kiku.min.css"] = { body: readFileSync(join(outDir, "kiku.min.css"), "utf8"), type: "text/css; charset=utf-8" };
      routes["/cdn/kiku-theme-init.js"] = { body: readFileSync(join(outDir, "kiku-theme-init.js"), "utf8"), type: "application/javascript; charset=utf-8" };
      routes["/cdn/kiku-runtime.js"] = { body: readFileSync(join(outDir, "kiku-runtime.js"), "utf8"), type: "application/javascript; charset=utf-8" };
      routes["/cdn/index.html"] = {
        type: "text/html; charset=utf-8",
        body: `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>kiku v1.0 CDN Bundle</title>
  <script src="/cdn/kiku-theme-init.js"></script>
  <link rel="stylesheet" href="/cdn/kiku.min.css" />
  <style>
    body { margin: 0; font-family: system-ui, sans-serif; background: var(--kiku-surface-canvas); color: var(--kiku-ink-primary); }
    main { max-width: 720px; margin: 0 auto; padding: 24px 16px; display: flex; flex-direction: column; gap: 16px; }
    h1 { margin: 0; font-size: 28px; }
  </style>
</head>
<body>
  <main>
    <h1>Standalone CDN Bundle</h1>
    <p>Zero bundler required.</p>
    <div>
      <button id="theme-btn" type="button" class="k-button k-button--variant-ghost k-button--size-md" onclick="window.kikuTheme.toggle()">Switch Theme</button>
    </div>
    <kiku-dialog id="cdn-dlg">
      <button data-slot="trigger">Open CDN Dialog</button>
      <div data-slot="backdrop"></div>
      <div data-slot="panel">
        <h2 data-slot="title">CDN Modal</h2>
        <button data-slot="close">Close</button>
      </div>
    </kiku-dialog>
  </main>
  <script src="/cdn/kiku-runtime.js"></script>
</body>
</html>`,
      };

      const contract = await parseContractBoundary({
        designMdPath: join(FIXTURES, "DESIGN.md"),
        themeCssPath: join(FIXTURES, "theme.css"),
        contractPath: join(FIXTURES, "kiku.contract.ts"),
      });
      const bundleMem = generateStandaloneBundle({ contract, treeShake: true, usedElements: ["kiku-dialog"] });
      expect(bundleMem.files.find((f) => f.filename === "kiku.min.css")!.content).not.toContain(".k-drawer-panel");

      const report = await engine.verify({
        url: `${baseUrl}/cdn/index.html`,
        viewports: ["1280x800", "375x812"],
        contract,
      });
      expect(report.summary.passed).toBe(true);
      expect(report.summary.errorCount).toBe(0);
      expect(report.summary.warningCount).toBe(0);

      // Verify window.kikuTheme.toggle() works in Chromium
      const browser = await engine.ensureBrowser();
      const page = await browser.newPage();
      try {
        await page.goto(`${baseUrl}/cdn/index.html`, { waitUntil: "load" });
        const beforeDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
        await page.click("#theme-btn");
        const afterDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
        expect(beforeDark).toBe(false);
        expect(afterDark).toBe(true);
      } finally {
        await page.close();
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 20000);

  test("AST-safe Tailwind v3 config importer parses tailwind.config.ts without code execution and audits contrast matrix", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-tw3-import-"));
    try {
      const twConfigSource = `
        // Untrusted code side-effect that MUST NOT be executed
        function boom() { throw new Error("MUST_NOT_EXECUTE"); }
        const config = {
          darkMode: ["selector", '[data-theme="dark"]'],
          theme: {
            extend: {
              colors: {
                background: "#ffffff",
                card: "#f4f4f5",
                primary: {
                  DEFAULT: "#1d4ed8",
                  foreground: "#ffffff",
                },
                foreground: "#09090b",
                muted: {
                  foreground: "#52525b",
                },
                border: "#e4e4e7",
                dynamicVar: "hsl(var(--ignored))",
              },
              spacing: {
                card: "20px",
              },
              borderRadius: {
                pill: "9999px",
              },
            },
          },
        } as const;
        export default config;
      `;

      const parsed = parseTailwindV3Config(twConfigSource);
      expect(parsed.themeSwitchStrategy).toBe("data-theme");
      expect(parsed.surfaces["canvas"]?.["light"]).toBe("#ffffff");
      expect(parsed.surfaces["card"]?.["light"]).toBe("#f4f4f5");
      expect(parsed.surfaces["accent"]?.["light"]).toBe("#1d4ed8");
      expect(parsed.inks["primary"]?.["light"]).toBe("#09090b");
      expect(parsed.inks["on-accent"]?.["light"]).toBe("#ffffff");
      expect(parsed.inks["muted"]?.["light"]).toBe("#52525b");
      expect(parsed.borders["default"]?.["light"]).toBe("#e4e4e7");
      expect(parsed.spacing["card"]).toBe(20);
      expect(parsed.radius["pill"]).toBe(9999);

      const cfgPath = join(tmp, "tailwind.config.ts");
      writeFileSync(cfgPath, twConfigSource);
      const outDir = join(tmp, "migrated");

      const imported = await importDesignTokens({
        inputPath: cfgPath,
        outDir,
        write: true,
      });
      expect(imported.detectedFormat).toBe("tailwind-config");
      expect(imported.matrixAudit.failingRoles.length).toBe(0);
      expect(existsSync(join(outDir, "kiku.contract.json"))).toBe(true);

      const cliRes = spawnSync(
        "bun",
        ["run", CLI_PATH, "import", cfgPath, "--out-dir", join(tmp, "cli-out"), "--write"],
        { cwd: ROOT, encoding: "utf8" }
      );
      expect(cliRes.status).toBe(0);
      const cliOut = JSON.parse(cliRes.stdout) as { detectedFormat: string; failingRolesCount: number };
      expect(cliOut.detectedFormat).toBe("tailwind-config");
      expect(cliOut.failingRolesCount).toBe(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 20000);

  test("12-element suite (<kiku-combobox> & <kiku-alert-dialog> + comboboxAttrs/alertDialogAttrs) works interactively and passes Chromium kiku verify", async () => {
    expect(KIKU_ELEMENT_TAGS.length).toBe(12);
    expect(KIKU_ELEMENT_TAGS).toContain("kiku-combobox");
    expect(KIKU_ELEMENT_TAGS).toContain("kiku-alert-dialog");

    const cbAttr = comboboxAttrs({ id: "city", label: "City", placeholder: "Search city..." });
    expect(cbAttr.input.role).toBe("combobox");
    expect(cbAttr.panel.role).toBe("listbox");

    const adAttr = alertDialogAttrs({ id: "del" });
    expect(adAttr.panel.role).toBe("alertdialog");
    expect(adAttr.cancel["data-slot"]).toBe("cancel");
    expect(adAttr.confirm["data-slot"]).toBe("confirm");

    const contract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });

    const shakenCss = emitContractCss(contract, {
      backend: "kiku-native",
      treeShake: true,
      usedUtilities: ["bg-surface-canvas", "text-ink-primary", "flex", "flex-col", "gap-4", "p-6"],
      usedElements: ["kiku-combobox", "kiku-alert-dialog"],
    });
    expect(shakenCss.css).toContain(".k-combobox-panel");
    expect(shakenCss.css).toContain(".k-alert-dialog-panel");
    expect(shakenCss.css).toContain(".k-button");
    expect(shakenCss.css).not.toContain(".k-drawer-panel");
    expect(shakenCss.css).not.toContain(".k-accordion-trigger");

    routes["/v1-widgets"] = {
      type: "text/html; charset=utf-8",
      body: `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>v1.0 Combobox & AlertDialog</title>
  <style>
    ${shakenCss.css}
    body { margin: 0; font-family: system-ui, sans-serif; }
    main { max-width: 680px; margin: 0 auto; }
    h1 { margin: 0; font-size: 28px; }
  </style>
</head>
<body class="bg-surface-canvas text-ink-primary">
  <main class="p-6 flex flex-col gap-4">
    <h1>v1.0 Enterprise Widgets</h1>
    <p>Interactive combobox filtering and WAI-ARIA alert dialog confirmation.</p>

    <div>
      <label for="cb-inp">Select Region</label>
      <kiku-combobox id="cb-el">
        <input id="cb-inp" data-slot="input" type="text" placeholder="Search city..." />
        <div data-slot="panel">
          <button data-slot="option" data-value="tokyo">Tokyo</button>
          <button data-slot="option" data-value="osaka">Osaka</button>
          <button data-slot="option" data-value="kyoto">Kyoto</button>
          <div data-slot="empty">No matching city</div>
        </div>
      </kiku-combobox>
    </div>

    <div>
      <kiku-alert-dialog id="ad-el">
        <button data-slot="trigger">Delete Project</button>
        <div data-slot="backdrop"></div>
        <div data-slot="panel">
          <h2 data-slot="title">Confirm Deletion</h2>
          <p data-slot="description">This action permanently deletes the workspace.</p>
          <div style="display:flex;gap:8px;margin-top:16px;">
            <button data-slot="cancel">Cancel</button>
            <button data-slot="confirm">Confirm Delete</button>
          </div>
        </div>
      </kiku-alert-dialog>
    </div>
  </main>
  <script>${KIKU_ELEMENTS_RUNTIME_SCRIPT}</script>
</body>
</html>`,
    };

    const verifyReport = await engine.verify({
      url: `${baseUrl}/v1-widgets`,
      viewports: ["1280x800", "375x812"],
      contract,
    });
    expect(verifyReport.summary.passed).toBe(true);
    expect(verifyReport.summary.errorCount).toBe(0);
    expect(verifyReport.summary.warningCount).toBe(0);

    // Interactive behavior checks in Chromium
    const browser = await engine.ensureBrowser();
    const page = await browser.newPage();
    try {
      await page.goto(`${baseUrl}/v1-widgets`, { waitUntil: "load" });

      // 1. Combobox live filter + empty state + keyboard select
      await page.fill("#cb-inp", "zzz");
      const emptyVisible = await page.evaluate(() => {
        const em = document.querySelector('#cb-el [data-slot="empty"]');
        return Boolean(em && !em.hasAttribute("hidden"));
      });
      expect(emptyVisible).toBe(true);

      await page.fill("#cb-inp", "kyo");
      const visibleAfterFilter = await page.evaluate(() =>
        Array.from(document.querySelectorAll('#cb-el [data-slot="option"]'))
          .filter((o) => !o.hasAttribute("hidden"))
          .map((o) => o.getAttribute("data-value"))
      );
      expect(visibleAfterFilter).toEqual(["tokyo", "kyoto"]);

      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      const selectedVal = await page.evaluate(() => ({
        hostVal: document.getElementById("cb-el")?.getAttribute("value"),
        inputVal: (document.getElementById("cb-inp") as HTMLInputElement | null)?.value,
        panelOpen: document.querySelector('#cb-el [data-slot="panel"]')?.hasAttribute("data-open"),
      }));
      expect(selectedVal).toEqual({
        hostVal: "kyoto",
        inputVal: "Kyoto",
        panelOpen: false,
      });

      // 2. AlertDialog: focuses cancel first, ignores backdrop click, confirms with event
      await page.evaluate(() => {
        (window as unknown as { __confirmed?: boolean }).__confirmed = false;
        document.getElementById("ad-el")?.addEventListener("kiku:confirm", () => {
          (window as unknown as { __confirmed?: boolean }).__confirmed = true;
        });
      });
      await page.click('#ad-el [data-slot="trigger"]');
      const activeSlotOnOpen = await page.evaluate(() =>
        document.activeElement?.getAttribute("data-slot")
      );
      expect(activeSlotOnOpen).toBe("cancel");

      // Backdrop click MUST NOT dismiss alertdialog
      await page.click('#ad-el [data-slot="backdrop"]', { position: { x: 4, y: 4 }, force: true });
      const stillOpenAfterBackdrop = await page.evaluate(() =>
        Boolean(document.querySelector('#ad-el [data-slot="panel"]')?.hasAttribute("data-open"))
      );
      expect(stillOpenAfterBackdrop).toBe(true);

      // Escape closes & restores focus to trigger
      await page.keyboard.press("Escape");
      const afterEscape = await page.evaluate(() => ({
        open: Boolean(document.querySelector('#ad-el [data-slot="panel"]')?.hasAttribute("data-open")),
        focusedSlot: document.activeElement?.getAttribute("data-slot"),
      }));
      expect(afterEscape).toEqual({ open: false, focusedSlot: "trigger" });

      // Reopen & confirm fires kiku:confirm
      await page.click('#ad-el [data-slot="trigger"]');
      await page.click('#ad-el [data-slot="confirm"]');
      const confirmed = await page.evaluate(
        () => (window as unknown as { __confirmed?: boolean }).__confirmed
      );
      expect(confirmed).toBe(true);
    } finally {
      await page.close();
    }
  }, 20000);
});
