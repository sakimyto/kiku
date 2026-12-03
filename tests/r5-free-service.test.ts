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
import { parseDtcgTokens } from "../src/dtcg.ts";
import { parseFigmaVariablesJson } from "../src/exporters.ts";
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

function converted(input: string, hint?: Parameters<typeof convertDesignTokens>[1]) {
  const result = convertDesignTokens(input, hint);
  if (!result.ok) throw Error(result.error);
  return result;
}

test("responsive containers and hidden elements retain their display semantics", () => {
  for (const display of ["md:flex", "sm:grid", "lg:inline-flex", "md:inline-grid"]) {
    const html = `<div class="hidden ${display} gap-4"></div>`;
    expect(analyzeSnippet(html).diagnostics).toEqual([]);
    expect(autofixSnippet(html).code).toBe(html);
  }
  const hidden = '<div class="hidden gap-4"></div>';
  expect(analyzeSnippet(hidden).diagnostics.map(d => d.code)).toEqual(["INERT_CSS"]);
  expect(autofixSnippet(hidden).code).toBe(hidden);
  const brokenMd = '<div class="flex md:block md:gap-4"></div>';
  expect(analyzeSnippet(brokenMd).diagnostics.map(d => d.code)).toEqual(["INERT_CSS"]);
  const fixedMd = autofixSnippet(brokenMd);
  expect(fixedMd.code).toBe('<div class="flex md:flex md:gap-4"></div>');
  expect(autofixSnippet(fixedMd.code).fixesApplied).toBe(0);
  const hiddenMd = '<div class="flex md:hidden md:gap-4"></div>';
  expect(analyzeSnippet(hiddenMd).diagnostics.map(d => d.code)).toEqual(["INERT_CSS"]);
  expect(autofixSnippet(hiddenMd).code).toBe(hiddenMd);
});

test("conditional JSX class expressions are opaque to literal analysis and fixes", () => {
  const jsx = "<div className={'prefix ' + (on ? ' flex ' : ' grid ') + ' suffix'} />";
  expect(analyzeSnippet(jsx).diagnostics).toEqual([]);
  expect(autofixSnippet(jsx)).toMatchObject({ code: jsx, fixesApplied: 0 });
  expect(autofixSnippet("<div className={ 'flex grid' } />").code).toBe("<div className={ 'grid' } />");
});

test("background utilities conflict only when they set the same property", () => {
  for (const utilities of ["bg-white bg-left bg-no-repeat", "bg-red-500 bg-fixed", "bg-white bg-repeat-x",
    "bg-white bg-none bg-cover bg-center bg-repeat-round bg-clip-text bg-origin-border bg-scroll bg-blend-screen"]) {
    const html = `<div class="${utilities}"></div>`;
    expect(analyzeSnippet(html).diagnostics).toEqual([]);
    expect(autofixSnippet(html).code).toBe(html);
  }
  expect(autofixSnippet('<p class="bg-cover bg-auto"/>').code).toBe('<p class="bg-auto"/>');
});

test("inputs require a naming attribute or an associated label", () => {
  for (const html of ['<input id="email">', '<label for="Email">Email</label><input id="email">'])
    expect(analyzeSnippet(html).diagnostics.map(d => d.code)).toEqual(["MISSING_ACCESSIBLE_NAME"]);
  for (const html of ['<input id="email"><label for="email">Email</label>', '<label>Email <span><input /></span></label>',
    '<input aria-label="Email">', '<input title="Email">', '<input placeholder="Email">', '<input aria-labelledby="name">'])
    expect(analyzeSnippet(html).diagnostics).toEqual([]);
});

test("Figma REST envelope maps collection mode IDs in direct and Studio imports", () => {
  const rest = { status: 200, error: false, meta: {
    variableCollections: { c: { modes: [{ modeId: "1:2", name: "Dark" }] } },
    variables: { v: { name: "surface/card", resolvedType: "COLOR", valuesByMode: { "1:2": "#123456" } } },
  } };
  expect(parseFigmaVariablesJson(rest).surfaces.card).toEqual({ Dark: "#123456" });
  for (const hint of ["auto", "figma"] as const) {
    const result = converted(JSON.stringify(rest), hint);
    expect(result.detectedFormat).toBe("figma");
    expect(result.outputs.tailwindV4Css).toContain('[data-theme="dark"]');
  }
});

test("token maps enforce reserved key boundaries on normalized keys and themes", () => {
  for (const key of ["__proto__", "prototype", "constructor"]) {
    const variables = ["surface/", "color/ink/", "border/", "spacing/", "radius/", "motion/"].map(
      (prefix, i) => ({ name: prefix + key, valuesByMode: { light: i < 3 ? "#fff" : 8 } }));
    const figma = { variables: [...variables, { name: "surface/toString", valuesByMode: { light: "#abc", [key]: "#def" } }] };
    const parsed = parseFigmaVariablesJson(figma);
    for (const bucket of [parsed.surfaces, parsed.inks, parsed.borders, parsed.spacing, parsed.radius, parsed.motionDurationsMs])
      expect(Object.hasOwn(bucket, key)).toBe(false);
    expect(parsed.surfaces["toString"]).toEqual({ light: "#abc" });
    expect(converted(JSON.stringify(figma)).tokenCount).toBe(1);
    for (const prefix of ["color-surface-", "spacing-", "radius-", "duration-"])
      expect(convertDesignTokens(`:root { --${prefix}${key}: ${prefix.startsWith("color") ? "#fff" : prefix === "duration-" ? "1ms" : "1px"}; }`).ok).toBe(false);
    expect(convertDesignTokens(`[data-mode="${key}"] { --color-surface-card: #fff; }`).ok).toBe(false);
    const dtcg = { color: { surface: { [key]: { $value: "#fff" }, card: { $value: "#abc", $extensions: { "com.kiku": { modes: { [key]: "#def" } } } } } } };
    expect(converted(JSON.stringify(dtcg)).tokenCount).toBe(1);
    expect(Object.hasOwn(parseDtcgTokens(JSON.stringify(dtcg)).colorsByTheme, key)).toBe(false);
    expect(Reflect.get({}, "polluted")).toBeUndefined();
  }
});

test("named CSS themes preserve color and dimension overrides, including through DTCG", () => {
  const result = converted(`:root { --spacing-card: 8px; --radius-box: 4px; --surface-card: #123456; }
    [data-theme="dark"], [data-mode="sepia"] { --spacing-card: 16px; --radius-box: 2px; --surface-card: #abcdef; }
    .theme-paper { --spacing-card: 12px; } .unrelated { --spacing-card: 99px; }`);
  const css = result.outputs.tailwindV4Css;
  expect(css.match(/@theme \{[^}]+/s)?.[0]).toContain("--spacing-card: 8px");
  for (const theme of ["dark", "sepia"]) {
    const block = css.split(`[data-theme="${theme}"] {`)[1]?.split("}")[0];
    for (const prop of ["--spacing-card: 16px", "--radius-box: 2px", "--color-surface-card: #abcdef"])
      expect(block).toContain(prop);
  }
  expect(css).toContain('[data-theme="paper"]');
  expect(css).not.toContain("99px");
  const round = converted(result.outputs.dtcgJson);
  expect(round.outputs.dtcgJson).toBe(result.outputs.dtcgJson);
  const native = converted(":root { --spacing-card: 8px; --radius-box: 4px; }").outputs;
  expect(native.swiftUi).toContain("public static let spacingCard: CGFloat = 8");
  expect(native.swiftUi).toContain("public static let radiusBox: CGFloat = 4");
  expect(native.compose).toContain("val spacingCard = 8.dp");
  expect(native.compose).toContain("val radiusBox = 4.dp");
});

test("structured DTCG preserves alpha and dimensions alongside legacy syntax", () => {
  const outputs = converted(":root { --ink-test: rgba(51, 102, 170, 0.5); --radius-test: 1rem; }").outputs;
  const json = JSON.parse(outputs.dtcgJson);
  expect(json.color.ink.test.$value).toEqual({ colorSpace: "srgb", components: [0.2, 0.4, 0.6667], alpha: 0.5, hex: "#3366aa" });
  expect(json.dimension.radius.test.$value).toEqual({ value: 16, unit: "px" });
  expect(parseDtcgTokens(outputs.dtcgJson)).toMatchObject({ radius: { test: 16 }, colorsByTheme: { light: { "ink-test": "rgba(51, 102, 170, 0.5)" } } });
  expect(converted(outputs.dtcgJson).outputs).toEqual(outputs);
  json.color.ink.test.$value = "#fff";
  json.dimension.radius.test.$value = "12px";
  expect(parseDtcgTokens(JSON.stringify(json))).toMatchObject({ radius: { test: 12 }, colorsByTheme: { light: { "ink-test": "#fff" } } });
  const spaceRadius = converted(':root { --spacing-radius: 8px; } [data-theme="dark"] { --spacing-radius: 16px; }');
  expect(spaceRadius.outputs.tailwindV4Css).toContain("--spacing-radius: 8px");
  expect(spaceRadius.outputs.tailwindV4Css).toContain("--spacing-radius: 16px");
  const roundSpaceRadius = converted(spaceRadius.outputs.dtcgJson);
  expect(roundSpaceRadius.outputs.tailwindV4Css).toContain("--spacing-radius: 8px");
  expect(roundSpaceRadius.outputs.tailwindV4Css).toContain("--spacing-radius: 16px");
  expect(roundSpaceRadius.outputs.tailwindV4Css).not.toContain("--radius-radius");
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
    await page.goto(base + '/demo-broken.html');
    await page.setContent('<main id="shell"><span id="other-root">Outer label</span></main>');
    await page.evaluate(() => {
      const root = document.querySelector("#shell")!.attachShadow({ mode: "open" });
      const inner = document.createElement("section");
      inner.id = "inner";
      root.append(inner);
      inner.attachShadow({ mode: "open" }).innerHTML = `
        <button id="small" aria-labelledby="other-root" style="width:18px;height:18px"></button>
        <label for="email">Email</label><input id="email">
        <span id="name">Save</span><button id="save" aria-labelledby="name"></button>`;
    });
    await page.addScriptTag({ url: base + "/kiku-auditor.js" });
    const rows = await page.locator("#kiku-live-auditor-host li").allTextContents();
    for (const code of ["TAP_TARGET_TOO_SMALL", "MISSING_ACCESSIBLE_NAME"])
      expect(rows.some(row => row.includes(code) && row.includes("#shell >>> #inner >>> #small"))).toBe(true);
    expect(rows.filter(row => row.includes("MISSING_ACCESSIBLE_NAME"))).toHaveLength(1);
    expect(rows.some(row => row.includes("OCCLUDED_CONTROL"))).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    await engine.close();
    server?.stop(true);
    rmSync(dist, { recursive: true, force: true });
  }
}, 180_000);
