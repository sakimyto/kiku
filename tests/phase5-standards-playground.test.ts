import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emitContractCss } from "../src/compiler.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { runDoctor } from "../src/doctor.ts";
import { exportDtcgTokens, parseDtcgTokens } from "../src/dtcg.ts";
import { handleMcpRequest } from "../src/mcp.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { generatePlaygroundHtml } from "../src/playground.ts";
import { runStaticCheck } from "../src/static-check.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");
const DIST_CLI = join(ROOT, "dist", "cli.js");

let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";
let engine: KikuOracleEngine;
let servedHtml = "";

beforeAll(async () => {
  server = Bun.serve({
    port: 0,
    fetch() {
      return new Response(servedHtml, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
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

describe("Phase 5: W3C DTCG interop, multi-theme CSS, self-verified playground, and CLI/MCP", () => {
  test("parses W3C DTCG tokens.json with alias chains, cycle protection, and round-trips exportDtcgTokens", async () => {
    const dtcgInput = JSON.stringify({
      palette: {
        baseDark: { $type: "color", $value: "#09090b" },
        brightWhite: { $type: "color", $value: "#ffffff" },
      },
      color: {
        $type: "color",
        surface: {
          canvas: {
            $value: "{palette.brightWhite}",
            $extensions: { "com.kiku": { modes: { dark: "{palette.baseDark}", "high-contrast": "#000000" } } },
          },
          card: {
            $value: "#f4f4f5",
            $extensions: { "com.kiku": { modes: { dark: "#18181b", "high-contrast": "#111111" } } },
          },
          accent: { $value: "#1d4ed8" },
        },
        ink: {
          primary: {
            $value: "{palette.baseDark}",
            $extensions: { "com.kiku": { modes: { dark: "#fafafa", "high-contrast": "#ffffff" } } },
          },
          onAccent: { $value: "#ffffff" },
        },
        border: {
          default: { $value: "#e4e4e7" },
        },
        loopA: { $value: "{color.loopB}" },
        loopB: { $value: "{color.loopA}" },
      },
      dimension: {
        $type: "dimension",
        space: { panel: { $value: "20px" } },
        radius: { modal: { $value: "16px" } },
      },
      duration: {
        motion: {
          snap: { $type: "duration", $value: "95ms" },
        },
      },
    });

    const parsed = parseDtcgTokens(dtcgInput);
    expect(parsed.colorsByTheme["light"]!["surface-canvas"]).toBe("#ffffff");
    expect(parsed.colorsByTheme["dark"]!["surface-canvas"]).toBe("#09090b");
    expect(parsed.colorsByTheme["high-contrast"]!["surface-canvas"]).toBe("#000000");
    expect(parsed.spacing["panel"]).toBe(20);
    expect(parsed.radius["modal"]).toBe(16);
    expect(parsed.motionDurationsMs["snap"]).toBe(95);
    expect(parsed.cyclesDetected.length).toBeGreaterThan(0);

    const contract = await parseContractBoundary({ tokensJsonContent: dtcgInput });
    expect(contract.visual.themes.map(String)).toContain("high-contrast");
    expect(contract.visual.surfaces["canvas"]!["light"]!.raw).toBe("#ffffff");
    expect(contract.visual.surfaces["canvas"]!["high-contrast"]!.raw).toBe("#000000");
    expect(contract.motion.tokens["snap"]!.durationMs).toBe(95);

    const exported = exportDtcgTokens(contract);
    const reparsed = parseDtcgTokens(JSON.stringify(exported));
    expect(reparsed.colorsByTheme["light"]!["surface-canvas"]).toBe("#ffffff");
    expect(reparsed.colorsByTheme["dark"]!["surface-canvas"]).toBe("#09090b");
    expect(reparsed.colorsByTheme["high-contrast"]!["ink-primary"]).toBe("#ffffff");
    expect(reparsed.spacing["panel"]).toBe(20);
    expect(reparsed.radius["modal"]).toBe(16);
    expect(reparsed.motionDurationsMs["snap"]).toBe(95);
  });

  test("multi-theme engine emits custom themes and detects contrast failures unique to a third theme", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-multitheme-"));
    try {
      const themeCss = `
@theme {
  --color-surface-canvas: #ffffff;
  --color-surface-card: #f4f4f5;
  --color-ink-primary: #09090b;
  --color-ink-custom: #3f3f46;
}
.dark {
  --color-surface-canvas: #09090b;
  --color-surface-card: #18181b;
  --color-ink-primary: #fafafa;
  --color-ink-custom: #e4e4e7;
}
[data-theme="high-contrast"] {
  --color-surface-canvas: #000000;
  --color-surface-card: #0a0a0a;
  --color-ink-primary: #ffffff;
  --color-ink-custom: #18181b;
}
`;
      const contract = await parseContractBoundary({ themeCssContent: themeCss });
      expect(contract.visual.themes.map(String)).toEqual(["light", "dark", "high-contrast"]);

      const emitted = emitContractCss(contract, { backend: "kiku-native", usedUtilities: [] });
      expect(emitted.css).toContain('.dark {');
      expect(emitted.css).toContain('[data-theme="high-contrast"], .theme-high-contrast {');

      const tsxFile = join(tmp, "View.tsx");
      writeFileSync(
        tsxFile,
        `export function View() { return <section className="bg-surface-card p-4"><p className="text-ink-custom">Multi</p></section>; }`
      );
      const staticRes = runStaticCheck({ contract, files: [tsxFile], cwd: tmp });
      const hcFail = staticRes.diagnostics.find(
        (d) => d.code === "TREE_CONTRAST_FAIL" && d.theme === "high-contrast"
      );
      expect(hcFail).toBeDefined();
      expect(staticRes.diagnostics.some((d) => d.theme === "light")).toBe(false);
      expect(staticRes.diagnostics.some((d) => d.theme === "dark")).toBe(false);

      writeFileSync(join(tmp, "theme.css"), themeCss);
      const doc = await runDoctor({ cwd: tmp });
      expect(doc.contract.themes).toEqual(["light", "dark", "high-contrast"]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("playground serializes theme names safely in inline JavaScript without changing their values", async () => {
    const contract = await parseContractBoundary({
      themeCssContent: '[data-theme="a<b"] { --color-ink-primary: #123456; }',
    });
    const { html, themes } = generatePlaygroundHtml(contract);
    expect(themes).toContain("a<b");
    const literal = html.match(/^    const kikuThemes = (.+);$/m)?.[1] ?? "";
    expect(literal).not.toContain("<");
    expect(JSON.parse(literal)).toEqual(themes);
  });

  test("generatePlaygroundHtml passes Chromium kiku verify with 0 errors and 0 warnings across desktop, mobile, and dark mode", async () => {
    const contract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });
    const pg = generatePlaygroundHtml(contract, { title: `A 'quote' & a "<tag>"` });
    expect(pg.html).toContain("<title>A &#39;quote&#39; &amp; a &quot;&lt;tag&gt;&quot;</title>");
    expect(pg.matrixRows).toBeGreaterThanOrEqual(10);
    expect(pg.html).not.toContain("data-kiku-ignore");

    servedHtml = pg.html;
    const report = await engine.verify({
      url: `${baseUrl}/`,
      viewports: ["1280x800", "375x812"],
      contract,
    });
    expect(report.summary.passed).toBe(true);
    expect(report.summary.errorCount).toBe(0);
    expect(report.summary.warningCount).toBe(0);
    expect(report.summary.widgetsDiscovered).toBeGreaterThanOrEqual(4);
  });

  test("node dist/cli.js executes doctor, init --preset --ci, export --format dtcg, playground, and MCP matrix resource", async () => {
    const build = spawnSync("bun", ["run", "scripts/build.ts"], { cwd: ROOT, encoding: "utf8" });
    expect(build.status).toBe(0);

    const tmp = mkdtempSync(join(tmpdir(), "kiku-phase5-cli-"));
    try {
      const initRes = spawnSync(
        "node",
        [DIST_CLI, "init", tmp, "--preset", "industrial", "--ci", "--mcp"],
        { cwd: ROOT, encoding: "utf8" }
      );
      expect(initRes.status).toBe(0);
      expect(existsSync(join(tmp, "DESIGN.md"))).toBe(true);
      expect(existsSync(join(tmp, ".github", "workflows", "kiku.yml"))).toBe(true);

      const doctorRes = spawnSync("node", [DIST_CLI, "doctor"], { cwd: tmp, encoding: "utf8" });
      expect(doctorRes.status).toBe(0);
      const docParsed = JSON.parse(doctorRes.stdout) as { healthy: boolean; contract: { failingRoles: unknown[] } };
      expect(docParsed.healthy).toBe(true);
      expect(docParsed.contract.failingRoles).toEqual([]);

      const tokensOut = join(tmp, "exported.tokens.json");
      const exportRes = spawnSync(
        "node",
        [DIST_CLI, "export", "--format", "dtcg", "--out", tokensOut],
        { cwd: tmp, encoding: "utf8" }
      );
      expect(exportRes.status).toBe(0);
      const dtcgJson = JSON.parse(readFileSync(tokensOut, "utf8")) as { color?: { surface?: unknown } };
      expect(dtcgJson.color?.surface).toBeDefined();

      const pgOut = join(tmp, "playground.html");
      const pgRes = spawnSync("node", [DIST_CLI, "playground", "--out", pgOut], {
        cwd: tmp,
        encoding: "utf8",
      });
      expect(pgRes.status).toBe(0);
      expect(readFileSync(pgOut, "utf8")).toContain("WCAG Contrast Matrix");

      const contract = await parseContractBoundary({
        designMdPath: join(tmp, "DESIGN.md"),
        themeCssPath: join(tmp, "theme.css"),
        contractPath: join(tmp, "kiku.contract.ts"),
      });
      const matrixRes = await handleMcpRequest(
        engine,
        { jsonrpc: "2.0", id: 9, method: "resources/read", params: { uri: "kiku://contract/matrix" } },
        contract
      );
      expect(matrixRes.error).toBeUndefined();
      const matrixJson = JSON.parse(
        (matrixRes.result as { contents: { text: string }[] }).contents[0]!.text
      ) as { failingRoles: unknown[] };
      expect(matrixJson.failingRoles).toEqual([]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 15000);
});
