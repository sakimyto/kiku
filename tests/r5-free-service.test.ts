import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { Browser } from "playwright-core";
import { KikuOracleEngine } from "../src/oracle-entry.ts";
import { buildAndVerifySite } from "../site/build.ts";
import {
  analyzeSnippet,
  autofixSnippet,
  buildAiFixPrompt,
  convertDesignTokens,
  decodeShareState,
  encodeShareState,
  generateStudioPalette,
  STUDIO_SAMPLES as samples,
} from "../site/studio-engine.ts";
import { BUG_MUSEUM } from "../site/bug-museum-data.ts";
import { generateSetupKit } from "../site/setup-generator.ts";

test("one fix pass resolves conflict chains, layers, inert layout and hex contrast", () => {
  for (const source of [
    samples.brokenModal,
    samples.conflictingFlex,
    samples.contrastZIndex,
    '<div class="relative fixed absolute block grid block gap-2 z-10 z-[100]"></div>',
  ]) {
    const before = analyzeSnippet(source);
    const fixed = autofixSnippet(source);
    const after = analyzeSnippet(fixed.code);
    expect(before.errors).toBeGreaterThan(after.errors);
    expect(after.diagnostics).toEqual([]);
    expect(autofixSnippet(fixed.code)).toMatchObject({ code: fixed.code, fixesApplied: 0 });
    expect(buildAiFixPrompt(before.diagnostics, source)).toContain(before.diagnostics[0]!.code);
  }
  const state = { tab: "check", code: "<p>規矩 🪵</p>" };
  expect(decodeShareState(encodeShareState(state))).toEqual(state);
  expect(decodeShareState("invalid!")).toBeNull();
  expect(encodeShareState({ tab: "check", code: "界".repeat(5000) })).toBe("");
});

test("palette pairs meet AA and each input format exports five files", () => {
  for (const { hex } of samples.palette) {
    const p = generateStudioPalette(hex);
    if (!p.ok) throw Error(p.error);
    expect(p.themes).toEqual(["light", "dark"]);
    expect(p.minRatio).toBeGreaterThanOrEqual(4.5);
    expect(p.checks.every((c) => c.passed)).toBe(true);
    expect(Object.keys(p.outputs)).toHaveLength(5);
  }
  for (const [format, input] of [
    ["css", samples.cssVars],
    ["dtcg", samples.dtcgJson],
    ["figma", samples.figmaJson],
  ] as const) {
    for (const hint of [format, "auto"] as const) {
      const c = convertDesignTokens(input, hint);
      if (!c.ok) throw Error(c.error);
      expect(c.detectedFormat).toBe(format);
      expect(c.tokenCount).toBe(2);
      expect(c.contrast.pairsChecked).toBeGreaterThan(0);
      expect(Object.values(c.outputs)).toHaveLength(5);
      expect(Object.values(c.outputs).every((v) => v.trim())).toBe(true);
    }
  }
  expect(convertDesignTokens("{", "auto").ok).toBe(false);
});

test("13 numbered bilingual exhibits and 40 localized setup combinations", () => {
  expect(new Set(BUG_MUSEUM.map((b) => b.id)).size).toBe(13);
  expect(BUG_MUSEUM.map((b) => b.number)).toEqual(Array.from({ length: 13 }, (_, i) => i + 1));
  for (const b of BUG_MUSEUM) {
    expect(b.brokenDoc).not.toBe(b.fixedDoc);
    for (const field of [b.title, b.whyMissed, b.measuredBefore, b.measuredAfter, b.aiFixPrompt]) {
      expect(field.en.length).toBeGreaterThan(0);
      expect(field.ja).toMatch(/[ぁ-龯]/u);
    }
  }
  for (const lang of ["en", "ja"] as const)
    for (const stack of ["nextjs", "vite", "astro", "vue-svelte", "html"] as const)
      for (const tool of ["claude-code", "codex", "cursor", "github-actions"] as const) {
        const kit = generateSetupKit({ stack, tool, lang });
        expect(kit.files.find((f) => f.id === "badge")?.content).toBe(kit.badgeMarkdown);
        expect(kit.files.find((f) => f.id === "contract")?.content).toBe(kit.kikuContract);
        expect(kit.files.some((f) => f.id === (tool === "github-actions" ? "workflow" : "mcp"))).toBe(
          true,
        );
        expect(kit.files.every((f) => f.content && f.note && f.filename)).toBe(true);
      }
});

test("built English and Japanese workspaces run locally in Chromium", async () => {
  const parent = resolve(import.meta.dir, "../.kiku");
  mkdirSync(parent, { recursive: true });
  const dist = mkdtempSync(join(parent, "service-e2e-"));
  const engine = new KikuOracleEngine();
  let server: ReturnType<typeof Bun.serve> | undefined;
  try {
    await buildAndVerifySite(dist);
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const path = new URL(req.url).pathname;
        const file = resolve(dist, "." + path + (path.endsWith("/") ? "index.html" : ""));
        if (!file.startsWith(dist + sep)) return new Response(null, { status: 403 });
        const body = Bun.file(file);
        return (await body.exists()) ? new Response(body) : new Response(null, { status: 404 });
      },
    });
    const base = server.url.origin;
    const browser = await engine.ensureBrowser<Browser>();
    const context = await browser.newContext({
      viewport: { width: 375, height: 812 },
      permissions: ["clipboard-read", "clipboard-write"],
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const click = (id: string) => page.locator("#" + id).click();
    for (const prefix of ["", "/ja"]) {
      await page.goto(base + prefix + "/studio/");
      expect(Number(await page.locator("#analysis").getAttribute("data-errors"))).toBeGreaterThan(0);
      await click("fix");
      expect(await page.locator("#analysis").getAttribute("data-errors")).toBe("0");
      const code = await page.locator("#snippet").inputValue();
      await click("share");
      expect(page.url()).toContain("#s=");
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
      await page.reload();
      expect(await page.locator("#snippet").inputValue()).toBe(code);
      await click("studio-tab-1");
      await page.locator("#hex").fill("#764322");
      expect(await page.locator("#palette-status").textContent()).toContain("AA ✓");
      await page.locator("#palette-files select").selectOption("swiftUi");
      expect(await page.locator("#palette-files pre").textContent()).toContain("SwiftUI");
      await click("studio-tab-2");
      await click("figmaJson");
      expect(await page.locator("#convert-status").textContent()).toContain("FIGMA · 2");
      for (const [key, marker] of [
        ["swiftUi", "SwiftUI"],
        ["tailwindV4Css", "@theme"],
      ] as const) {
        await page.locator("#convert-files select").selectOption(key);
        expect(await page.locator("#convert-files pre").textContent()).toContain(marker);
      }
      await click("studio-tab-3");
      expect(await page.locator("#live-bookmarklet").getAttribute("href")).toStartWith("javascript:");
      expect(await page.locator("#kiku-live-auditor-host").count()).toBe(0);
      await click("live-bookmarklet");
      await page.locator("#kiku-live-auditor-host .card").waitFor({state: "visible"});
      expect(await page.locator("#kiku-live-auditor-host .card").isVisible()).toBe(true);
      await page.keyboard.press("Escape");
      await click("launch");
      expect(await page.locator("#kiku-live-auditor-host .card").isVisible()).toBe(true);
      await page.keyboard.press("Escape");
      expect(await page.locator("#kiku-live-auditor-host").count()).toBe(0);
      await page.goto(base + prefix + "/lab/");
      for (const i of [0, 1, 10]) {
        const b = BUG_MUSEUM[i]!;
        await page.locator("#exhibits button").nth(i).click();
        expect(await page.locator("#lab-preview-frame").getAttribute("srcdoc")).toBe(b.brokenDoc);
        expect(await page.locator("#metric").textContent()).toBe(b.measuredBefore[prefix ? "ja" : "en"]);
        await click("fixed");
        expect(await page.locator("#lab-preview-frame").getAttribute("srcdoc")).toBe(b.fixedDoc);
        expect(await page.locator("#metric").textContent()).toBe(b.measuredAfter[prefix ? "ja" : "en"]);
      }
      await page.locator('[data-key="astro"]').click();
      await page.locator('[data-key="github-actions"]').click();
      expect(await page.locator("#setup-summary").textContent()).toContain("Astro");
      expect(await page.locator("#setup-files").textContent()).toContain(".github/workflows/kiku.yml");
      expect(await page.locator("#setup-files").textContent()).toContain("4321");
    }
    await page.goto(base + "/demo-broken.html");
    await click("open-demo");
    await page.addScriptTag({ url: base + "/kiku-auditor.js" });
    const list = await page.locator("#kiku-live-auditor-host ol").innerText();
    expect(list).toContain("COMPUTED_CONTRAST_FAIL");
    expect(list).toContain("VIEWPORT_CLIPPING");
    expect(errors).toEqual([]);
  } finally {
    await engine.close();
    server?.stop(true);
    rmSync(dist, { recursive: true, force: true });
  }
}, 180_000);
