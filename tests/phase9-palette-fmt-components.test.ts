import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emitContractCss } from "../src/compiler.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { auditContractMatrix, runDoctor } from "../src/doctor.ts";
import {
  KIKU_ELEMENT_TAGS,
  KIKU_ELEMENTS_RUNTIME_SCRIPT,
} from "../src/elements.ts";
import {
  exportCssVariablesOnly,
  exportFigmaVariablesJson,
} from "../src/exporters.ts";
import { formatSourceClasses, sortKikuClasses } from "../src/format-classes.ts";
import { filePathToLspUri, handleLspMessage, KikuLspSession } from "../src/lsp.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { generateAccessiblePalette } from "../src/palette.ts";
import { scaffoldProject } from "../src/presets.ts";
import { drawerAttrs, selectAttrs, toHtmlAttrs } from "../src/primitives.ts";
import { runStaticCheck } from "../src/static-check.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");
const DIST_CLI = join(ROOT, "dist", "cli.js");

function renderHtmlAttrs(attrs: Readonly<Record<string, string | boolean | undefined>>): string {
  return Object.entries(attrs)
    .filter(([, v]) => v !== undefined && v !== false)
    .map(([k, v]) => (v === true ? k : `${k}="${String(v).replace(/"/g, "&quot;")}"`))
    .join(" ");
}

async function loadFixtureContract() {
  return parseContractBoundary({
    designMdPath: join(FIXTURES, "DESIGN.md"),
    themeCssPath: join(FIXTURES, "theme.css"),
    contractPath: join(FIXTURES, "kiku.contract.ts"),
  });
}

describe("Phase 9: OKLCH accessible palette, 7-layer formatter + LSP, exporters, & 10 Web Components", () => {
  test("generateAccessiblePalette produces WCAG AA/AAA multi-theme contracts for diverse seeds and passes auditContractMatrix + kiku doctor", async () => {
    const seeds = ["#2563eb", "#fde047", "#059669", "#000000", "oklch(0.62 0.21 350)"];
    for (const seed of seeds) {
      const pal = generateAccessiblePalette({
        brand: seed,
        name: `Seed ${seed}`,
        includeHighContrast: true,
      });
      expect(pal.themes).toEqual(["light", "dark", "high-contrast"]);
      expect(pal.contrastChecks.every((c) => c.passed)).toBe(true);

      const compiled = await parseContractBoundary({ contractInput: pal.contractInput });
      const audit = auditContractMatrix(compiled);
      expect(audit.failingRoles).toEqual([]);
    }

    const tmp = mkdtempSync(join(tmpdir(), "kiku-brand-scaffold-"));
    try {
      const scaffolded = scaffoldProject(tmp, { brand: "#7c3aed", highContrast: true });
      expect(scaffolded.brand).toBe("#7c3aed");
      expect(existsSync(join(tmp, "DESIGN.md"))).toBe(true);
      expect(existsSync(join(tmp, "theme.css"))).toBe(true);
      expect(existsSync(join(tmp, "kiku.contract.ts"))).toBe(true);

      const doc = await runDoctor({ cwd: tmp });
      expect(doc.contract.themes).toEqual(["light", "dark", "high-contrast"]);
      expect(doc.contract.failingRoles).toEqual([]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }

    if (existsSync(DIST_CLI)) {
      const figRes = spawnSync(
        "node",
        [DIST_CLI, "palette", "#7c3aed", "--high-contrast", "--format", "figma-variables"],
        { cwd: ROOT, encoding: "utf8" }
      );
      expect(figRes.status).toBe(0);
      const figJson = JSON.parse(figRes.stdout) as {
        schema: string;
        collections: {
          colors: { modes: string[]; variables: Record<string, unknown> };
          primitives: { variables: Record<string, unknown> };
        };
      };
      expect(figJson.schema).toBe("kiku.figma-variables.v1");
      expect(figJson.collections.colors.modes).toEqual(["light", "dark", "high-contrast"]);
      expect(figJson.collections.colors.variables["surface/accent"]).toBeDefined();
      expect(figJson.collections.primitives.variables["layer/modal"]).toBeDefined();
    }
  });

  test("7-layer class formatter sorts TSX, kiku() extras, templates, LSP formatting, and CLI --check/--write cleanly", async () => {
    expect(
      sortKikuClasses("unsafe-custom hover:opacity-90 text-sm bg-surface-card mt-4 relative flex k-button flex")
    ).toBe("k-button flex relative mt-4 bg-surface-card text-sm hover:opacity-90 unsafe-custom");

    const dirtyTsx = [
      'import { kiku } from "kiku/ui";',
      "export function Demo() {",
      "  return (",
      '    <section className="text-ink-primary p-6 bg-surface-card flex flex">',
      '      <button className={kiku("button", { variant: "primary" }, "mt-4 flex")}>Save</button>',
      "    </section>",
      "  );",
      "}",
    ].join("\n");

    const tsxFormatted = formatSourceClasses(dirtyTsx, "Demo.tsx");
    expect(tsxFormatted.changed).toBe(true);
    expect(tsxFormatted.formattedAttributes).toBe(2);
    expect(tsxFormatted.code).toContain('className="flex p-6 bg-surface-card text-ink-primary"');
    expect(tsxFormatted.code).toContain('kiku("button", { variant: "primary" }, "flex mt-4")');

    // Templates preserve dynamic interpolations while sorting static attributes
    const dirtyHtml = [
      '<div class="hover:bg-surface-accent p-4 flex bg-surface-card">',
      '  <span class="{dynamic ? \'a\' : \'b\'}">Keep dynamic</span>',
      "</div>",
    ].join("\n");
    const htmlFormatted = formatSourceClasses(dirtyHtml, "View.svelte");
    expect(htmlFormatted.changed).toBe(true);
    expect(htmlFormatted.code).toContain('class="flex p-4 bg-surface-card hover:bg-surface-accent"');
    expect(htmlFormatted.code).toContain('class="{dynamic ? \'a\' : \'b\'}"');

    // LSP textDocument/formatting
    const contract = await loadFixtureContract();
    const tmp = mkdtempSync(join(tmpdir(), "kiku-fmt-lsp-"));
    try {
      const f = join(tmp, "Messy.tsx");
      writeFileSync(f, dirtyTsx);
      const uri = filePathToLspUri(f);
      const session = new KikuLspSession({ cwd: tmp, contract });
      const init = await handleLspMessage(session, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {},
      });
      expect(
        (init[0]!.result as { capabilities: { documentFormattingProvider?: boolean } }).capabilities
          .documentFormattingProvider
      ).toBe(true);

      await handleLspMessage(session, {
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri, version: 1, text: dirtyTsx } },
      });
      const fmtReplies = await handleLspMessage(session, {
        jsonrpc: "2.0",
        id: 2,
        method: "textDocument/formatting",
        params: { textDocument: { uri }, options: { tabSize: 2, insertSpaces: true } },
      });
      const edits = fmtReplies[0]!.result as Array<{ newText: string }>;
      expect(edits.length).toBe(1);
      expect(edits[0]!.newText).toBe(tsxFormatted.code);

      if (existsSync(DIST_CLI)) {
        const chk1 = spawnSync("node", [DIST_CLI, "fmt", f, "--check"], {
          cwd: ROOT,
          encoding: "utf8",
        });
        expect(chk1.status).toBe(1);

        const wr = spawnSync("node", [DIST_CLI, "fmt", f, "--write"], {
          cwd: ROOT,
          encoding: "utf8",
        });
        expect(wr.status).toBe(0);
        expect(readFileSync(f, "utf8")).toBe(tsxFormatted.code);

        const chk2 = spawnSync("node", [DIST_CLI, "fmt", f, "--check"], {
          cwd: ROOT,
          encoding: "utf8",
        });
        expect(chk2.status).toBe(0);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("compiles named container queries, SVG/form tokens, View Transitions, and exports css-vars + Figma Variables", async () => {
    const contract = await loadFixtureContract();
    const emitted = emitContractCss(contract, {
      backend: "kiku-native",
      usedUtilities: [
        "@container/sidebar",
        "@md/sidebar:grid-cols-2",
        "fill-ink-primary",
        "stroke-border-default/60",
        "caret-surface-accent",
        "decoration-surface-accent",
        "view-transition-[hero]",
        "before:content-empty",
        "after:block",
        "selection:bg-surface-accent",
        "aria-current:font-bold",
        "hover-device:bg-surface-card",
        "scrollbar-none",
        "list-disc",
      ],
    });

    expect(emitted.css).toContain("container-name: sidebar;");
    expect(emitted.css).toContain("@container sidebar (min-width: 28rem)");
    expect(emitted.css).toContain("fill: var(--kiku-ink-primary);");
    expect(emitted.css).toContain("color-mix(in oklab, var(--kiku-border-default) 60%, transparent)");
    expect(emitted.css).toContain("caret-color: var(--kiku-surface-accent);");
    expect(emitted.css).toContain("text-decoration-color: var(--kiku-surface-accent);");
    expect(emitted.css).toContain("view-transition-name: hero;");
    expect(emitted.css).toContain('content: "";');
    expect(emitted.css).toContain("::selection");
    expect(emitted.css).toContain('[aria-current="page"]');
    expect(emitted.css).toContain("@media (hover: hover) and (pointer: fine)");
    expect(emitted.css).toContain("scrollbar-width: none;");
    expect(emitted.css).toContain("list-style-type: disc;");

    const varsOnly = exportCssVariablesOnly(contract);
    expect(varsOnly).toContain("color-scheme: light;");
    expect(varsOnly).toContain("--kiku-surface-accent:");
    expect(varsOnly).not.toContain(".k-button");

    const figma = exportFigmaVariablesJson(contract) as {
      schema: string;
      collections: {
        colors: {
          modes: string[];
          variables: Record<
            string,
            { resolvedType: string; valuesByMode: Record<string, { r: number; hex: string }> }
          >;
        };
      };
    };
    expect(figma.schema).toBe("kiku.figma-variables.v1");
    expect(figma.collections.colors.modes).toEqual(["light", "dark"]);
    const accentLight = figma.collections.colors.variables["surface/accent"]!.valuesByMode["light"]!;
    expect(accentLight.r).toBeGreaterThanOrEqual(0);
    expect(accentLight.r).toBeLessThanOrEqual(1);
    expect(accentLight.hex).toMatch(/^#/);
  });

  test(
    "10-element suite (<kiku-drawer> & <kiku-select> + drawerAttrs/selectAttrs) passes static-check, interactive keyboard/mouse, and Chromium kiku verify",
    async () => {
      expect(KIKU_ELEMENT_TAGS.length).toBeGreaterThanOrEqual(10);
      expect(KIKU_ELEMENT_TAGS).toContain("kiku-drawer");
      expect(KIKU_ELEMENT_TAGS).toContain("kiku-select");

      const contract = await loadFixtureContract();
      const tmp = mkdtempSync(join(tmpdir(), "kiku-phase9-el-"));
      try {
        const tsxFile = join(tmp, "DrawerSelect.tsx");
        writeFileSync(
          tsxFile,
          [
            "export function DrawerSelect() {",
            "  return (",
            '    <main className="bg-surface-canvas text-ink-primary p-6">',
            '      <kiku-drawer side="left">',
            '        <button type="button" data-slot="trigger">Open Drawer</button>',
            '        <div data-slot="backdrop" />',
            '        <section data-slot="panel" className="bg-surface-canvas text-ink-primary p-6">',
            '          <h2 data-slot="title" className="text-lg font-semibold">Navigation</h2>',
            '          <button type="button" data-slot="close">Close</button>',
            "        </section>",
            "      </kiku-drawer>",
            '      <kiku-select value="pro">',
            '        <button type="button" data-slot="trigger">Plan: <span data-slot="value">Pro</span></button>',
            '        <div data-slot="panel" className="bg-surface-canvas text-ink-primary">',
            '          <button type="button" data-slot="item" data-value="free">Free</button>',
            '          <button type="button" data-slot="item" data-value="pro">Pro</button>',
            '          <button type="button" data-slot="item" data-value="team">Team</button>',
            "        </div>",
            "      </kiku-select>",
            "    </main>",
            "  );",
            "}",
          ].join("\n")
        );
        const staticRes = runStaticCheck({ contract, files: [tsxFile], cwd: tmp });
        expect(staticRes.passed).toBe(true);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }

      const dAttrs = drawerAttrs({ id: "nav", side: "left" });
      const sAttrs = selectAttrs({ id: "tier", label: "Plan tier" });
      expect(toHtmlAttrs(dAttrs.panel)["data-side"]).toBe("left");
      expect(toHtmlAttrs(sAttrs.trigger)["aria-haspopup"]).toBe("listbox");

      const css = emitContractCss(contract, {
        backend: "kiku-native",
        usedUtilities: [
          "bg-surface-canvas",
          "text-ink-primary",
          "p-6",
          "space-y-4",
          "text-2xl",
          "font-bold",
          "text-base",
          "flex",
          "gap-4",
        ],
      }).css;

      const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Phase 9 Elements</title>
  <style>${css}</style>
</head>
<body class="bg-surface-canvas text-ink-primary">
  <main class="p-6 space-y-4">
    <h1 class="text-2xl font-bold">Drawer and Select Elements</h1>
    <p class="text-base">Zero-dependency accessible Light-DOM custom elements verified live.</p>
    <div class="flex gap-4">
      <kiku-drawer id="drawer-el" side="left">
        <button data-slot="trigger">Open Drawer</button>
        <div data-slot="backdrop"></div>
        <section data-slot="panel">
          <h2 data-slot="title">Workspace Navigation</h2>
          <p>Drawer content rendered with AA contrast.</p>
          <button data-slot="close">Done</button>
        </section>
      </kiku-drawer>

      <kiku-select id="select-el" value="pro">
        <button data-slot="trigger">Plan: <span data-slot="value">Pro</span></button>
        <div data-slot="panel">
          <button data-slot="item" data-value="free">Free</button>
          <button data-slot="item" data-value="pro">Pro</button>
          <button data-slot="item" data-value="team">Team</button>
        </div>
      </kiku-select>

      <div ${renderHtmlAttrs(toHtmlAttrs(dAttrs.root))}>
        <button ${renderHtmlAttrs(toHtmlAttrs(dAttrs.trigger))}>Attr Drawer</button>
        <div ${renderHtmlAttrs(toHtmlAttrs(dAttrs.backdrop))}></div>
        <section ${renderHtmlAttrs(toHtmlAttrs(dAttrs.panel))}>
          <h2 ${renderHtmlAttrs(toHtmlAttrs(dAttrs.title))}>Attr Panel</h2>
          <button ${renderHtmlAttrs(toHtmlAttrs(dAttrs.close))}>Close</button>
        </section>
      </div>
    </div>
  </main>
  <script>${KIKU_ELEMENTS_RUNTIME_SCRIPT}</script>
</body>
</html>`;

      const server = createServer((_req, res) => {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(html);
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const port = (server.address() as { port: number }).port;
      const url = `http://127.0.0.1:${port}/`;

      const engine = new KikuOracleEngine();
      try {
        const browser = await engine.ensureBrowser();
        const context = await browser.newContext();
        const page = await context.newPage();
        await page.goto(url, { waitUntil: "domcontentloaded" });

        // Test interactive drawer open + Escape close + focus restore
        await page.click('#drawer-el [data-slot="trigger"]');
        expect(
          await page.getAttribute('#drawer-el [data-slot="panel"]', "data-open")
        ).not.toBeNull();
        expect(
          await page.getAttribute('#drawer-el [data-slot="panel"]', "data-side")
        ).toBe("left");
        await page.keyboard.press("Escape");
        expect(
          await page.getAttribute('#drawer-el [data-slot="panel"]', "data-open")
        ).toBeNull();

        // Test interactive select open + ArrowDown + Enter -> updates value
        await page.evaluate(() => {
          (window as unknown as { __selChanges?: unknown[] }).__selChanges = [];
          document
            .getElementById("select-el")!
            .addEventListener("kiku:change", (e) => {
              (window as unknown as { __selChanges: unknown[] }).__selChanges.push(
                (e as CustomEvent).detail
              );
            });
        });
        await page.click('#select-el [data-slot="trigger"]');
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Enter");
        const selState = await page.evaluate(() => ({
          valueAttr: document.getElementById("select-el")?.getAttribute("value"),
          valText: document.querySelector('#select-el [data-slot="value"]')?.textContent,
          events: (window as unknown as { __selChanges: unknown[] }).__selChanges,
        }));
        expect(selState.valueAttr).toBe("team");
        expect(selState.valText).toBe("Team");
        expect(selState.events).toEqual([
          { role: "select", open: true },
          { role: "select", open: false },
          { role: "select", value: "team" },
        ]);
        await context.close();

        // Full zero-test Chromium state-crawl oracle verification across viewports + dark mode
        const report = await engine.verify({
          url,
          contract,
          viewports: ["1280x800", "375x812"],
        });
        expect(report.summary.passed).toBe(true);
        expect(report.summary.errorCount).toBe(0);
        expect(report.summary.warningCount).toBe(0);
      } finally {
        await engine.close();
        server.close();
      }
    },
    25000
  );
});
