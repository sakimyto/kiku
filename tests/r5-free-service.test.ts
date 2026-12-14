import { benchmarks } from "../site/data.ts";
import { defaultRunner, kikuCommand } from "../site/install.ts";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { KikuOracleEngine } from "../src/oracle-entry.ts";
import { buildAndVerifySite } from "../site/build.ts";
import { expectLatestCopyResult } from "./copy-feedback-fixture.ts";
import {
  analyzeSnippet,
  apcaLc,
  autofixSnippet,
  autofixWithLiveViolations,
  buildAiFixPrompt,
  buildHealthBadgeSvg,
  buildStudioAuditMarkdown,
  buildUnifiedSnippetDiff,
  computeStudioHealthScore,
  convertDesignTokens,
  decodeShareState,
  encodeShareState,
  generateStudioPalette,
  simulateCvdHex,
  solvePairContrastHex,
  STUDIO_SAMPLES as samples,
} from "../site/studio-engine.ts";
import { contrastRatio, parseCssColor } from "../src/color.ts";
import { parseDtcgTokens } from "../src/dtcg.ts";
import { parseFigmaVariablesJson } from "../src/exporters.ts";
import { safeHighlightCss } from "../site/studio-preview.ts";
import { BUG_MUSEUM, studioSpecimenFor } from "../site/bug-museum-data.ts";
import { caseLinks, useCaseLinks } from "../site/catalog-links.ts";
import { componentIndex } from "../design-system/patterns.ts";
import { auditContrast } from "../design-system/contrast-pairs.ts";
import { generateSetupKit } from "../site/setup-generator.ts";

test("both READMEs identify the same measured run as the public benchmark data", () => {
  const { kikuStateOracle, rawBrowserSnapshotLoop } = benchmarks.moat;
  for (const file of ["README.md", "README.ja.md"]) {
    const readme = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    expect(readme).toContain(benchmarks.evidence);
    expect(readme).toContain(benchmarks.commit);
    for (const count of [kikuStateOracle.reportBytes, kikuStateOracle.reportTokens, rawBrowserSnapshotLoop.totalContextTokens]) {
      expect(readme).toContain("`" + count.toLocaleString("en-US") + "`");
    }
  }
});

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

test("20 numbered bilingual exhibits and 40 localized setup combinations", () => {
  expect(new Set(BUG_MUSEUM.map((b) => b.id)).size).toBe(20);
  expect(BUG_MUSEUM.map((b) => b.number)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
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
        const quickstart = kit.files.find((f) => f.id === "quickstart")!;
        expect(quickstart.content).toContain("npx -y -p @sakimyto/kiku -p playwright-core kiku verify");
        if (tool === "github-actions") {
          const parsed = Bun.YAML.parse(kit.files.find((f) => f.id === "workflow")!.content) as {
            jobs: Record<string, { steps: Record<string, unknown>[] }>;
          };
          expect(Object.keys(parsed.jobs).sort()).toEqual(["check", "verify"]);
          for (const job of Object.values(parsed.jobs)) {
            expect(Array.isArray(job.steps)).toBe(true);
            expect(job.steps.every((step) => step && typeof step === "object" && !Array.isArray(step))).toBe(true);
          }
        } else {
          const mcpFile = kit.files.find((f) => f.id === "mcp")!;
          if (tool === "codex") {
            const parsed = Bun.TOML.parse(mcpFile.content) as {
              mcp_servers: { kiku: { command: string; args: string[] } };
            };
            expect(parsed.mcp_servers.kiku.command).toBe("npx");
            expect(parsed.mcp_servers.kiku.args).toEqual(["-y", "-p", "@sakimyto/kiku", "-p", "playwright-core", "kiku", "mcp"]);
          } else {
            const parsed = JSON.parse(mcpFile.content) as { mcpServers: { kiku: { command: string; args: string[] } } };
            expect(parsed.mcpServers.kiku.command).toBe("npx");
            expect(parsed.mcpServers.kiku.args).toEqual(["-y", "-p", "@sakimyto/kiku", "-p", "playwright-core", "kiku", "mcp"]);
          }
        }
      }
});

test("catalog relationships point to existing entries and reproductions", () => {
  const components = new Set(componentIndex.map(entry => entry.id));
  const exhibits = new Set(BUG_MUSEUM.map(entry => entry.id));
  for (const [links, targets] of [[caseLinks, exhibits], [useCaseLinks, components]] as const) {
    for (const [component, ids] of Object.entries(links)) {
      expect(components.has(component)).toBe(true);
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) expect(targets.has(id)).toBe(true);
    }
  }
});

async function expectCopyFeedback(page: Page, button: Locator, waitForCopy: () => Promise<unknown>, stable?: Locator) {
  await button.scrollIntoViewIfNeeded();
  await button.hover();
  const layout = async () => {
    const { width, height } = (await button.boundingBox())!;
    return { width, height, stable: stable && await stable.boundingBox() };
  };
  const expectCopyMotion = async () => {
    const property = () => button.evaluate(el => getComputedStyle(el).transitionProperty);
    expect(await property()).toBe("none");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    expect(await property()).toBe("transform");
    await page.emulateMedia({ reducedMotion: "reduce" });
  };
  await expectCopyMotion();
  const before = await layout();
  const border = await button.evaluate(el => getComputedStyle(el).borderTopColor);
  // The old confirmation is still visible on the second click. Wait for the new
  // clipboard promise to settle before advancing the virtual clock.
  await button.evaluate(el => {
    let completions = 0;
    const observer = new MutationObserver(() => {
      if (el.getAttribute("data-copy-state") === "copied")
        el.setAttribute("data-test-copy-completions", String(++completions));
    });
    observer.observe(el, { attributeFilter: ["data-copy-state"] });
  });
  const click = async (completion: number) => {
    await button.click();
    await button.and(page.locator(`[data-test-copy-completions="${completion}"]`)).waitFor();
    await waitForCopy();
    expect(await button.getAttribute("data-copy-state")).toBe("copied");
  };
  await click(1);
  await expectCopyMotion();
  expect(await layout()).toEqual(before);
  expect(await button.evaluate(el => getComputedStyle(el).borderTopColor)).not.toBe(border);
  await page.clock.runFor(1000);
  await click(2);
  await page.clock.runFor(800);
  expect(await button.getAttribute("data-copy-state")).toBe("copied");
  expect(await layout()).toEqual(before);
  await page.clock.runFor(999);
  expect(await button.getAttribute("data-copy-state")).toBe("copied");
  await page.clock.runFor(1);
  expect(await button.getAttribute("data-copy-state")).toBeNull();
  await expectCopyMotion();
  expect(await layout()).toEqual(before);
}

describe("verified site workspaces", () => {
  let dist: string | undefined;
  // Match site-build.test.ts's deadline for the full audit. A slow build must not
  // consume time from the separate workspace interaction test.
  beforeAll(async () => {
    const parent = resolve(import.meta.dir, "../.kiku");
    mkdirSync(parent, { recursive: true });
    dist = mkdtempSync(join(parent, "service-e2e-"));
    await buildAndVerifySite(dist);
  }, 240_000);
  afterAll(() => {
    if (dist) rmSync(dist, { recursive: true, force: true });
  });
  test("built English and Japanese workspaces run locally in Chromium", async () => {
    if (!dist) throw new Error("Missing verified site fixture");
    await verifyBuiltWorkspaces(dist);
  }, 180_000);
});

async function verifyBuiltWorkspaces(dist: string) {
  const engine = new KikuOracleEngine();
  let server: ReturnType<typeof Bun.serve> | undefined;
  try {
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
      await page.goto(base + prefix + "/");
      const nav = page.getByRole("navigation");
      const navPaths = await nav.getByRole("link").evaluateAll(links => links.map(link => (link as HTMLAnchorElement).pathname));
      expect(navPaths).toEqual(["/studio/", "/lab/", "/design-system/", "/docs/"].map(path => prefix + path));
      expect(await nav.getByRole("link").allTextContents()).toEqual(
        prefix ? ["Webで試す", "UIバグ図鑑", "部品一覧", "使い方"] : ["Try Live", "Bug Lab", "Components", "Docs"],
      );
      const social = page.locator(".site-header .header-social").getByRole("link");
      const socialTargets = async () => social.evaluateAll(links => links.map(link => {
        const { width, height, right } = link.getBoundingClientRect();
        return [(link as HTMLAnchorElement).href, link.getAttribute("aria-label"), width >= 44 && height >= 44 && right <= innerWidth];
      }));
      const expectedSocial = [
        ["https://github.com/sakimyto/kiku", prefix ? "GitHub リポジトリ" : "GitHub repository", true],
        ["https://x.com/sakimyto", prefix ? "X（@sakimyto）" : "X (@sakimyto)", true],
      ];
      // Phones hide the header icons (no room beside language and theme); the footer keeps both destinations.
      expect(await social.first().isVisible()).toBe(false);
      const footerSocial = page.locator('footer a[href="https://github.com/sakimyto/kiku"], footer a[href="https://x.com/sakimyto"]');
      expect(await footerSocial.count()).toBe(2);
      const [footerGitHub, footerX] = await footerSocial.evaluateAll(links => links.map(link => {
        const { top, bottom, left } = link.getBoundingClientRect();
        return { top, bottom, left };
      }));
      expect(footerGitHub!.left).toBe(footerX!.left);
      expect(footerGitHub!.bottom).toBeLessThanOrEqual(footerX!.top);
      for (const width of [480, 768, 1280]) {
        await page.setViewportSize({ width, height: 812 });
        expect(await socialTargets()).toEqual(expectedSocial);
        const [github, x] = await social.evaluateAll(links => links.map(el => {
          const { top, bottom, left, right } = el.getBoundingClientRect();
          return { top, bottom, left, right };
        }));
        if (width === 1280) {
          expect(github!.left).toBe(x!.left);
          expect(github!.bottom).toBeLessThanOrEqual(x!.top);
          expect(await page.locator(".search-trigger-label").isVisible()).toBe(true);
          expect(await page.locator("[data-kbd-hint]").isVisible()).toBe(true);
        } else {
          expect(github!.top).toBe(x!.top);
          expect(github!.right).toBeLessThanOrEqual(x!.left);
          expect((await page.locator(".site-header").boundingBox())!.height).toBeLessThanOrEqual(132);
        }
      }
      for (const width of [320, 768]) {
        await page.setViewportSize({ width, height: 812 });
        const numbers = page.locator(".home-kpi-row dd");
        expect(await numbers.evaluateAll(items => items.map(el => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return range.getClientRects().length;
        }))).toEqual([1, 1, 1]);
      }
      await page.setViewportSize({ width: 375, height: 812 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      const theme = page.getByRole("button", { name: prefix ? "ダークモード" : "Dark mode", exact: true });
      const icon = (name: "moon" | "sun") => theme.locator(`[data-theme-icon="${name}"]`);
      const expectTheme = async (dark: boolean) => {
        await page.waitForFunction(value => document.querySelector("[data-theme-toggle]")?.getAttribute("aria-pressed") === String(value), dark);
        expect(await page.locator("html").getAttribute("data-theme")).toBe(dark ? "dark" : "light");
        expect(await icon(dark ? "sun" : "moon").isVisible()).toBe(true);
        expect(await icon(dark ? "moon" : "sun").isVisible()).toBe(false);
        expect(await theme.textContent()).toBe("");
      };
      await page.emulateMedia({ colorScheme: "light" });
      await expectTheme(false);
      await theme.focus();
      await theme.press("Space");
      await expectTheme(true);
      expect(await theme.evaluate(el => el === document.activeElement)).toBe(true);
      await theme.click();
      await expectTheme(false);
      await page.emulateMedia({ colorScheme: "dark" });
      await expectTheme(true);
      await page.emulateMedia({ colorScheme: "light" });
      await expectTheme(false);
      const hero = page.locator("main > header");
      expect((await hero.getByRole("heading", { level: 1 }).innerText()).replace(/\s+/g, " "))
        .toBe(prefix ? "開いた後に崩れる UI を、自動で見つける。" : "Catch UI bugs that only appear after you click.");
      expect(await hero.getByRole("link").evaluateAll(links => links.map(link => (link as HTMLAnchorElement).pathname)))
        .toEqual(["/studio/", "/lab/", "/report/"].map(path => prefix + path));
      expect(await hero.locator("input, button, select, details, pre, [role=menu]").count()).toBe(0);
      expect(await hero.locator(".spec-ledger .metric-value").allTextContents()).toEqual(["13/13", "0", "0"]);
      expect(await hero.locator(".spec-ledger dt").allTextContents()).toEqual(prefix
        ? ["仕込んだ不具合", "正常例の誤検出", "手書きテスト"]
        : ["Seeded bugs found", "Clean fixture errors", "Test code"]);
      expect(await page.locator("main > section").count()).toBe(2);
      const beta = page.locator("main > section #beta");
      expect(await beta.locator("a").getAttribute("href")).toBe("https://github.com/sakimyto/kiku/issues/new?template=beta.yml");
      expect(await beta.locator("button").getAttribute("data-copy-text")).toContain("sakimyto/kiku");
      const compare = page.locator("main > .home-compare");
      expect(await compare.locator(".home-before iframe").getAttribute("src")).toBe("/demo-broken.html");
      const expectedContrastCount = auditContrast().length;
      expect(expectedContrastCount).toBeGreaterThanOrEqual(1414);
      expect(await compare.locator(".home-kpi-row .metric-value").allTextContents()).toEqual(["18/18", expectedContrastCount.toLocaleString("en-US"), "38"]);

      const modalTrigger = compare.getByRole("button", { name: prefix ? "モーダルを開く" : "Open modal", exact: true });
      await modalTrigger.click();
      const modal = compare.getByRole("dialog", { name: prefix ? "モーダルを開く" : "Open modal" });
      await modal.getByRole("button", { name: prefix ? "閉じる" : "Close", exact: true }).click();
      await modal.waitFor({ state: "hidden" });
      expect(await modalTrigger.evaluate(node => document.activeElement === node)).toBe(true);
      await compare.getByRole("button", { name: prefix ? "ポップオーバーを開く" : "Show popover", exact: true }).click();
      const popover = compare.getByText(prefix ? "Esc キーか外側のクリックで閉じます。" : "Press Escape or click outside to close.", { exact: true });
      await popover.waitFor();
      await page.keyboard.press("Escape");
      await popover.waitFor({ state: "hidden" });

      for (const [index, tab] of ["check", "live", "palette", "convert"].entries()) {
        await page.goto(`${base}${prefix}/studio/#tab=${tab}`);
        await page.waitForFunction(id => document.querySelector('[role=tab][aria-selected=true]')?.id === id,
          "studio-tab-" + index);
        expect(new URL(page.url()).pathname + new URL(page.url()).hash).toBe(prefix + "/studio/#tab=" + tab);
      }
      await page.goto(base + prefix + "/");
      await page.getByRole("button", { name: prefix ? "コマンドをコピー" : "Copy commands", exact: true }).click();
      await page.waitForFunction(() => document.getElementById("quickstart-copy")?.textContent === "Copied to clipboard.");
      expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("verify http://localhost:3000 --crawl");
      await page.getByRole("link", { name: prefix ? "60 秒導入ジェネレーター" : "60-second setup generator", exact: true }).click();
      expect(new URL(page.url()).pathname + new URL(page.url()).hash).toBe(prefix + "/lab/#setup");
      await page.locator("#setup #setup-summary").waitFor();
      await page.waitForFunction(() => {
        const heading = document.querySelector("#setup h2")!.getBoundingClientRect();
        return heading.top >= document.querySelector(".site-header")!.getBoundingClientRect().bottom && heading.bottom < innerHeight;
      });

      await page.goto(base + prefix + "/studio/");
      const snippet = page.locator("#snippet");
      const preview = page.frameLocator("#studio-preview-frame");
      expect(await page.getByRole("tab").allTextContents()).toEqual(prefix
        ? ["1. コードを検査", "2. URLを検査", "AA配色を作成", "トークン変換"]
        : ["1. Check Code", "2. Check a URL", "AA Palette", "Convert Tokens"]);
      const panel = preview.locator("section");
      const startColor = await panel.evaluate(el => getComputedStyle(el).backgroundColor);
      expect(await panel.evaluate(el => getComputedStyle(el).zIndex)).toBe("50");
      expect(await page.locator("#findings .finding-item").first().innerText()).toMatch(/ERROR\s+L1:1\s+[A-Z_]+/);
      const beforeCodeErrors = Number(await page.locator("#analysis").getAttribute("data-errors"));
      expect(beforeCodeErrors).toBeGreaterThan(0);
      await click("fix");
      await preview.locator(".layer-modal").waitFor();
      expect(await panel.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe(startColor);
      expect(await panel.evaluate(el => getComputedStyle(el).zIndex)).not.toBe("50");
      expect(await page.locator("#changes output").innerText()).toBe(prefix
        ? `コード検査のエラー ${beforeCodeErrors} → 0 件` : `Code errors: ${beforeCodeErrors} → 0`);
      expect(await page.locator("#analysis").getAttribute("data-errors")).toBe("0");
      const code = await page.locator("#snippet").inputValue();
      await page.locator("#check-more-tools > summary").click();
      await click("share");
      expect(page.url()).toContain("#s=");
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
      await page.reload();
      expect(await page.locator("#snippet").inputValue()).toBe(code);
      const local = "<><nav className={'flex block'}><span>Local preview</span></nav><script>document.body.dataset.executed = 'yes'</script></>";
      const [chooser] = await Promise.all([page.waitForEvent("filechooser"), click("load-file")]);
      await chooser.setFiles({ name: "local.tsx", mimeType: "text/plain", buffer: Buffer.from(local) });
      await preview.getByText("Local preview").waitFor();
      expect(await snippet.inputValue()).toBe(local);
      expect(await preview.locator("body").getAttribute("data-executed")).toBeNull();
      expect(await preview.locator("nav").evaluate(el => getComputedStyle(el).display)).toBe("flex");
      await click("fix");
      await preview.locator('nav[class="block"]').waitFor();
      expect(await preview.locator("nav").evaluate(el => getComputedStyle(el).display)).toBe("block");
      const fixedLocal = await snippet.inputValue();
      expect(await page.locator("#studio-preview-frame").getAttribute("sandbox")).toBe("");
      await page.locator("#snippet-file").setInputFiles({ name: "large.txt", mimeType: "text/plain", buffer: Buffer.alloc(100_001, 65) });
      expect(await page.locator("#snippet-file-status").innerText()).toContain("100 KB");
      expect(await snippet.inputValue()).toBe(fixedLocal);
      await page.locator("#snippet-file").setInputFiles({ name: "bin.png", mimeType: "application/octet-stream", buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]) });
      await page.waitForFunction(() => Boolean(document.querySelector("#snippet-file-status")?.textContent?.trim()));
      expect(await page.locator("#snippet-file-status").innerText()).toMatch(/UTF-8/);
      expect(await snippet.inputValue()).toBe(fixedLocal);
      await snippet.fill('<template><label htmlFor="name" className="flex">Name<br />Line</label><noscript><style></noscript><img src=x onerror="alert(1)"></template>');
      await preview.locator('label[for="name"].flex').waitFor();
      expect(await preview.locator('label[for="name"]').evaluate(el => getComputedStyle(el).display)).toBe("flex");
      expect(await preview.locator("br").count()).toBe(1);
      expect(await preview.locator("[onerror], noscript").count()).toBe(0);
      expect(await preview.locator("style").count()).toBe(1);
      await page.locator("#studio-scenario").selectOption("contrastZIndex");
      const text = preview.getByText("Account settings");
      await text.waitFor();
      const start = await text.evaluate(el => ({ color: getComputedStyle(el).color, layer: getComputedStyle(el).zIndex }));
      expect(start.layer).toBe("9999");
      await click("fix");
      await preview.locator("p.layer-toast").waitFor();
      const repaired = await text.evaluate(el => ({ color: getComputedStyle(el).color, layer: getComputedStyle(el).zIndex }));
      expect(repaired.layer).not.toBe(start.layer);
      expect(repaired.color).not.toBe(start.color);
      // Studio 4.2: aiFormA11y & mobileTapOverflow scenarios reach 0 live errors & Score 100/100 (A+) in 1 click
      if (!prefix) {
        for (const scenario of ["aiFormA11y", "mobileTapOverflow"] as const) {
          await page.locator("#studio-scenario").selectOption(scenario);
          await page.waitForFunction(() => Number(document.querySelector("#live-analysis")?.getAttribute("data-errors") || "0") > 0);
          await click("fix");
          await page.waitForFunction(() => document.querySelector("#live-analysis")?.getAttribute("data-errors") === "0");
          expect(await page.locator("#studio-health").getAttribute("data-score")).toBe("100");
        }
      }
      await click("studio-tab-2");
      await page.locator("#hex").fill("#764322");
      expect(await page.locator("#palette-status").textContent()).toContain("AA ✓");
      for (const siteTheme of ["light", "dark"]) {
        await page.evaluate(theme => document.documentElement.dataset.theme = theme, siteTheme);
        for (const theme of ["light", "dark"]) {
          const card = page.locator('[data-palette-theme="' + theme + '"]');
          const pairs = await card.locator("h3, h4, p, .palette-cta, .palette-accent").evaluateAll(nodes =>
            nodes.map(node => {
              const { color, backgroundColor } = getComputedStyle(node);
              return { text: node.textContent!, color, backgroundColor };
            }),
          );
          expect(pairs).toHaveLength(5);
          for (const { text, color, backgroundColor } of pairs) {
            const ratio = contrastRatio(parseCssColor(color).rgba, parseCssColor(backgroundColor).rgba);
            expect(ratio).toBeGreaterThanOrEqual(4.5);
            expect(text).toEndWith(ratio.toFixed(2) + ":1 · " + (ratio >= 7 ? "AAA" : "AA"));
          }
        }
      }
      await click("share-palette");
      await page.waitForFunction(() => /Copied|コピーしました/.test(document.querySelector("#share-palette")!.textContent!));
      const paletteUrl = await page.evaluate(() => navigator.clipboard.readText());
      expect(paletteUrl).toBe(page.url());
      expect(decodeShareState(new URL(paletteUrl).hash.slice(3))).toEqual({ tab: "palette", brand: "#764322" });
      await page.reload();
      expect(page.url()).toBe(paletteUrl);
      expect(await page.locator("#hex").inputValue()).toBe("#764322");
      expect(await page.locator("#studio-tab-2").getAttribute("aria-selected")).toBe("true");
      await page.locator("#palette-advanced > summary").click();
      const cvdVisual = await page.locator("#cvd-controls").evaluate(group => {
        const pressed = group.querySelector<HTMLElement>('button[aria-pressed="true"]')!;
        const unpressed = group.querySelector<HTMLElement>('button[aria-pressed="false"]')!;
        return {
          before: getComputedStyle(pressed, "::before").content,
          pressedWeight: Number(getComputedStyle(pressed).fontWeight),
          unpressedWeight: Number(getComputedStyle(unpressed).fontWeight),
        };
      });
      expect(cvdVisual.before).toContain("✓");
      expect(cvdVisual.pressedWeight).toBeGreaterThan(cvdVisual.unpressedWeight);
      await page.locator("#palette-files select").selectOption("swiftUi");
      expect(await page.locator("#palette-files pre").textContent()).toContain("SwiftUI");
      await click("studio-tab-3");
      await click("figmaJson");
      expect(await page.locator("#convert-status").textContent()).toContain("FIGMA · 2");
      for (const [key, marker] of [
        ["swiftUi", "SwiftUI"],
        ["tailwindV4Css", "@theme"],
      ] as const) {
        await page.locator("#convert-files select").selectOption(key);
        expect(await page.locator("#convert-files pre").textContent()).toContain(marker);
      }
      await click("studio-tab-1");
      await page.locator('#live-bookmarklet[href^="javascript:"]').waitFor();
      const bookmarklet = page.locator("#live-bookmarklet");
      expect(await bookmarklet.innerText()).toBe(prefix ? "⋮⋮ kiku 画面検査" : "⋮⋮ kiku Live Check");
      expect(await bookmarklet.evaluate(node => getComputedStyle(node).cursor)).toBe("grab");
      expect(await bookmarklet.getAttribute("draggable")).toBe("true");
      const consoleButtons = page.locator("#console-snippets").getByRole("button");
      expect(await consoleButtons.count()).toBe(0);
      await page.locator("details:has(#console-snippets) summary").click();
      expect(await consoleButtons.count()).toBe(1);
      await consoleButtons.first().click();
      await consoleButtons.first().getByText(/Copied|コピーしました/).waitFor();
      const bookmarkletUrl = (await bookmarklet.getAttribute("href"))!;
      const standalone = await (await page.request.get(base + "/kiku-auditor.js")).text();
      expect(decodeURIComponent(bookmarkletUrl.slice("javascript:".length))).toBe(standalone);
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(standalone);
      const launchpadFormat = page.locator("#url-launchpad-files select");
      await launchpadFormat.selectOption("console");
      expect(await page.locator("#url-launchpad-files pre").textContent()).toBe(standalone);
      await launchpadFormat.selectOption("cli");
      expect(await page.locator("#live-demo-frame").isVisible()).toBe(false);
      await click("audit-sample");
      const hud = page.frameLocator("#live-demo-frame").locator("#kiku-live-auditor-host");
      await hud.locator(".ring span").first().waitFor();
      expect(await hud.locator(".ring span").first().innerText()).toMatch(/^\d+$/);
      expect(await hud.locator("ol").innerText()).toContain("COMPUTED_CONTRAST_FAIL");
      await hud.getByRole("button", { name: "Copy AI Fix Prompt" }).click();
      await hud.getByText(/Copied|Select and copy the text below/).waitFor();
      const manualPrompt = hud.locator("textarea");
      if (await manualPrompt.count())
        expect(await manualPrompt.inputValue()).toContain("COMPUTED_CONTRAST_FAIL");
      expect(await page.locator("#kiku-live-auditor-host").count()).toBe(0);
      await click("live-bookmarklet");
      await page.locator("#kiku-live-auditor-host .card").waitFor({state: "visible"});
      expect(await page.locator("#kiku-live-auditor-host .card").isVisible()).toBe(true);
      await page.keyboard.press("Escape");
      await click("launch");
      expect(await page.locator("#kiku-live-auditor-host .card").isVisible()).toBe(true);
      await page.keyboard.press("Escape");
      expect(await page.locator("#kiku-live-auditor-host").count()).toBe(0);
      await page.locator("#audit-target-url").fill("https://example.com/app'x?q=$(whoami)");
      expect(await page.locator("#url-launchpad-files pre").textContent()).toContain(
        "npx -y -p @sakimyto/kiku -p playwright-core kiku verify 'https://example.com/app'\\''x?q=$(whoami)'"
      );
      await page.locator("#audit-target-url").fill("javascript:alert(1)");
      expect(await page.locator("#url-launchpad-files pre").count()).toBe(0);
      await page.locator("#audit-target-url").fill(base + "/demo-broken.html");
      await page.locator("#url-import-options > summary").click();
      await click("audit-url-run");
      await page.waitForFunction(() => (document.querySelector("#snippet-file-status")?.textContent || "").includes("127.0.0.1"));
      await page.goto(base + prefix + "/lab/");
      expect(await page.locator('#setup a[href$="#beta"]').getAttribute("href")).toBe(prefix + "/#beta");
      const groupedExhibits = [...BUG_MUSEUM].sort((a, b) => Number(a.category === "static") - Number(b.category === "static") || a.number - b.number);
      expect(await page.locator("#exhibits button").allTextContents()).toEqual(groupedExhibits.map(b => b.shortLabel[prefix ? "ja" : "en"]));
      expect(await page.locator("#exhibits .side-group-label").allTextContents()).toEqual(prefix ? ["実行時 · 16", "静的検査 · 4"] : ["Runtime · 16", "Static · 4"]);
      expect(await page.locator("#lab-prompt").evaluate(node =>
        node.getBoundingClientRect().width < node.parentElement!.getBoundingClientRect().width,
      )).toBe(true);
      const studioLink = page.locator("#lab-studio");
      expect(await studioLink.isVisible()).toBe(true);
      expect(await studioLink.getAttribute("href")).toContain(prefix + "/studio/#s=");
      for (const i of [0, 1, 18, 19, 10]) {
        const b = BUG_MUSEUM[i]!;
        await page.locator(`#exhibits [data-key="${b.id}"]`).click();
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
      await studioLink.click();
      await page.waitForURL(url => url.pathname === prefix + "/studio/" && new URLSearchParams(url.hash.slice(1)).has("s"));
      await page.waitForFunction(expected => document.querySelector<HTMLTextAreaElement>("#snippet")?.value === expected,
        BUG_MUSEUM[10]!.diffBefore);
      await click("fix");
      expect(await page.locator("#analysis").getAttribute("data-errors")).toBe("0");
      expect(await snippet.inputValue()).not.toBe(BUG_MUSEUM[10]!.diffBefore);
    }
    const alignedPair = async (left: string, right: string, desktop: boolean) => {
      const [a, b] = await Promise.all([left, right].map(async selector => {
        const locator = page.locator(selector);
        await locator.waitFor();
        const bounds = await locator.boundingBox();
        if (!bounds) throw Error(`No bounds for ${selector}`);
        return bounds;
      }));
      const context = `${new URL(page.url()).pathname} ${left} / ${right}`;
      if (desktop) {
        expect(a!.x + a!.width, context).toBeLessThan(b!.x);
        expect(Math.abs(a!.y - b!.y), context).toBeLessThanOrEqual(2);
        expect(Math.abs(a!.height - b!.height), context).toBeLessThanOrEqual(2);
      } else {
        expect(a!.y + a!.height, context).toBeLessThan(b!.y);
        expect(Math.abs(a!.x - b!.x), context).toBeLessThanOrEqual(2);
        expect(Math.abs(a!.width - b!.width), context).toBeLessThanOrEqual(2);
      }
      return [a!, b!] as const;
    };
    for (const desktop of [true, false]) {
      await page.setViewportSize(desktop ? { width: 1280, height: 800 } : { width: 375, height: 812 });
      for (const prefix of ["", "/ja"]) {
        for (const theme of ["light", "dark"] as const) {
          await page.emulateMedia({ colorScheme: theme });
          const alignedRows = async (selector: string, perRow: number, label: string) => {
            const boxes = await page.locator(selector).evaluateAll(els => els.map(el => {
              const r = el.getBoundingClientRect();
              return { top: r.top, height: r.height };
            }));
            expect(boxes.length, label).toBeGreaterThanOrEqual(2);
            for (let i = 0; i < boxes.length; i += perRow) {
              const row = boxes.slice(i, i + perRow);
              if (row.length < 2) continue;
              expect(Math.max(...row.map(b => b.top)) - Math.min(...row.map(b => b.top)), `${label} row ${i} top`).toBeLessThanOrEqual(2);
              expect(Math.max(...row.map(b => b.height)) - Math.min(...row.map(b => b.height)), `${label} row ${i} height`).toBeLessThanOrEqual(2);
            }
          };
          const open = async (path: string, hash = "") => {
            await page.goto(`${base}${prefix}${path}${hash}`);
            expect(await page.locator("html").getAttribute("data-theme")).toBe(theme);
          };

          await open("/");
          if (desktop) await alignedRows(".card-grid-3 > .feature-card", 3, `${prefix}/ demo cards`);
          expect(await page.locator(".home-compare > .feature-card").count()).toBe(2);
          await alignedPair(".home-compare > .home-before", ".home-compare > .home-after", desktop);
          await alignedPair(".setup-finale .finale-code", ".setup-finale .finale-copy", desktop);
          if (desktop) {
            const nav = page.getByRole("navigation");
            expect(await nav.evaluate(node => [...node.children].every(link => {
              const bounds = node.getBoundingClientRect();
              const rect = link.getBoundingClientRect();
              return rect.left >= bounds.left && rect.right <= bounds.right;
            }))).toBe(true);
            const [beforeFoot, afterFoot] = await Promise.all(
              [".home-before .card-foot", ".home-after .card-foot"].map(selector => page.locator(selector).boundingBox()),
            );
            expect(Math.abs(beforeFoot!.y - afterFoot!.y)).toBeLessThanOrEqual(2);
            expect(Math.abs(beforeFoot!.y + beforeFoot!.height - afterFoot!.y - afterFoot!.height)).toBeLessThanOrEqual(2);
            const [actions, copy] = await Promise.all(
              [".finale-copy .hero-actions", '[data-copy-status="quickstart-copy"]'].map(selector => page.locator(selector).boundingBox()),
            );
            expect(Math.abs(actions!.y - copy!.y)).toBeLessThanOrEqual(2);
            expect(Math.abs(actions!.y + actions!.height - copy!.y - copy!.height)).toBeLessThanOrEqual(2);
            if (theme === "light") {
              await page.emulateMedia({ forcedColors: "active" });
              const checklistCodeBorder = await page.locator(".setup-checklist code").first().evaluate((node) => {
                const s = getComputedStyle(node);
                return { width: parseFloat(s.borderTopWidth), style: s.borderTopStyle };
              });
              expect(checklistCodeBorder.width).toBeGreaterThanOrEqual(1);
              expect(checklistCodeBorder.style).toBe("solid");
              await page.emulateMedia({ forcedColors: "none" });
            }
          }

          await open("/studio/");
          const [, preview] = await alignedPair("#snippet", "#studio-preview-frame", desktop);
          if (desktop) {
            expect(preview.y + preview.height).toBeLessThan(800);
            const fix = (await page.locator("#fix").boundingBox())!;
            expect(fix.y + fix.height).toBeLessThan(800);
            const toolbar = await Promise.all(
              ["#studio-scenario", "#load-file"].map(selector => page.locator(selector).boundingBox()),
            );
            expect(toolbar.every(box => Math.abs(box!.y - toolbar[0]!.y) <= 2)).toBe(true);
            await alignedPair("#findings > :first-child", "#findings > :nth-child(2)", true);
            if (theme === "light") {
              const previewChip = page.locator("#preview-mobile");
              const restChip = await previewChip.evaluate((node) => {
                const s = getComputedStyle(node);
                return { borderTopColor: s.borderTopColor, backgroundColor: s.backgroundColor, boxShadow: s.boxShadow };
              });
              await previewChip.hover();
              await page.waitForFunction(({ borderTopColor, boxShadow }) => {
                const el = document.querySelector<HTMLElement>("#preview-mobile");
                if (!el) return false;
                const s = getComputedStyle(el);
                return s.borderTopColor !== borderTopColor && s.boxShadow !== boxShadow && !s.boxShadow.startsWith("rgba(0, 0, 0, 0)");
              }, restChip);
              const hoveredChip = await previewChip.evaluate((node) => {
                const s = getComputedStyle(node);
                return { borderTopColor: s.borderTopColor, backgroundColor: s.backgroundColor, boxShadow: s.boxShadow };
              });
              expect(hoveredChip.borderTopColor).not.toBe(restChip.borderTopColor);
              expect(hoveredChip.backgroundColor).not.toBe(restChip.backgroundColor);
              expect(hoveredChip.boxShadow).not.toBe(restChip.boxShadow);
            }
          }

          await open("/studio/", "#tab=live");
          await page.locator("#url-launchpad").waitFor();
          expect(await page.getByRole("heading", { level: 2 }).count()).toBe(2);
          await open("/studio/", "#tab=palette");
          await alignedPair('[data-palette-theme="light"]', '[data-palette-theme="dark"]', desktop);

          await open("/studio/", "#tab=convert");
          const [, output] = await alignedPair("#tokens", "#convert-files", desktop);
          if (desktop) expect(output.y + output.height).toBeLessThan(800);
          const format = (await page.locator("#format").boundingBox())!;
          expect(format.width).toBeLessThan(output.width / 2);
          await page.locator("#convert-files select").waitFor();
          expect(await page.locator("#convert-files pre").innerText()).not.toBe("");

          await open("/lab/");
          await alignedPair(".lab-stage", ".lab-explanation", desktop);
          const activeColors = await page.locator('#exhibits [aria-pressed="true"]').evaluate(node => {
            const { color, backgroundColor, textDecorationLine } = getComputedStyle(node);
            return { color, backgroundColor, textDecorationLine };
          });
          const foreground = parseCssColor(activeColors.color).rgba;
          const background = parseCssColor(activeColors.backgroundColor).rgba;
          expect(background.a).toBe(1);
          expect(contrastRatio(foreground, background)).toBeGreaterThanOrEqual(4.5);
          expect(activeColors.textDecorationLine).toBe("none");
          if (desktop && theme === "light") {
            const activeSeg = page.locator('#lab-categories button[aria-pressed="true"]');
            const restSeg = await activeSeg.evaluate((node) => {
              const s = getComputedStyle(node);
              return { color: s.color, backgroundColor: s.backgroundColor, borderTopColor: s.borderTopColor };
            });
            await activeSeg.hover();
            const hoveredSeg = await activeSeg.evaluate((node) => {
              const s = getComputedStyle(node);
              return { color: s.color, backgroundColor: s.backgroundColor, borderTopColor: s.borderTopColor };
            });
            expect(hoveredSeg).toEqual(restSeg);

            await page.emulateMedia({ forcedColors: "active" });
            expect(await page.locator('#exhibits [aria-pressed="true"]').evaluate(node => getComputedStyle(node).textDecorationLine)).toContain("underline");
            await page.emulateMedia({ forcedColors: "none" });
          }
          await page.locator('#exhibits [data-key="conflicting-utilities"]').click();
          await page.locator("#lab-studio").waitFor();
          await alignedPair(".lab-stage", ".lab-explanation", desktop);
          await alignedPair(".setup-controls > :first-child", ".setup-controls > :last-child", desktop);
          await alignedPair(".setup-file:first-child", ".setup-file:nth-child(2)", desktop);
          if (desktop)
            await alignedPair(".setup-file:first-child .tool-row", ".setup-file:nth-child(2) .tool-row", true);

          const noOverflow = async (label: string) => {
            const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
            expect(overflow, label).toBeLessThanOrEqual(0);
          };
          const index = page.locator("main details").filter({ hasText: "FOCUS_TRAP_ESCAPE" });
          await index.locator("summary").press("Enter");
          expect(await index.locator("ol li:visible").count()).toBe(BUG_MUSEUM.length);
          await noOverflow(`${prefix}/lab/ text examples`);
          await index.locator("summary").press("Enter");
          const checkTabSwitch = async (tabPrefix: string) => {
            await page.locator(`#${tabPrefix}-tab-1`).click();
            expect(await page.locator(`#${tabPrefix}-tab-1`).getAttribute("aria-selected")).toBe("true");
            expect(await page.locator(`#${tabPrefix}-tab-0`).getAttribute("aria-selected")).toBe("false");
            expect(await page.locator(`#${tabPrefix}-panel-1`).isVisible()).toBe(true);
            expect(await page.locator(`#${tabPrefix}-panel-0`).isVisible()).toBe(false);
          };

          await open("/design-system/");
          await noOverflow(`${prefix}/design-system/`);
          const [patternsBox, catalogBox] = await Promise.all(["#patterns", "#component-catalog"].map(s => page.locator(s).boundingBox()));
          expect(catalogBox!.y).toBeLessThan(patternsBox!.y);
          await page.locator('[data-group-link="overlays"]').press("Enter");
          expect(await page.locator('[data-group-link="overlays"]').getAttribute("aria-current")).toBe("true");
          expect(await page.locator('[data-group-link="overlays"]').evaluate(el => document.activeElement === el)).toBe(true);
          expect(await page.locator('[data-catalog-group="controls"]').isVisible()).toBe(false);
          expect(await page.locator('[data-catalog-group="overlays"]').isVisible()).toBe(true);

          await open("/docs/");
          await noOverflow(`${prefix}/docs/`);
          if (theme === "light") {
            await page.emulateMedia({ forcedColors: "active" });
            const forcedNav = await page.evaluate((isDesktop) => {
              const current = document.querySelector<HTMLElement>('.site-header nav a[aria-current="page"]');
              const inactive = document.querySelector<HTMLElement>('.site-header nav a:not([aria-current="page"])');
              if (!current || !inactive) throw new Error("Missing main nav links on /docs/");
              if (isDesktop) {
                const curPill = getComputedStyle(current.querySelector(".rail-pill")!);
                const inactPill = getComputedStyle(inactive.querySelector(".rail-pill")!);
                const curLabel = getComputedStyle(current.querySelector(".rail-label")!);
                const inactLabel = getComputedStyle(inactive.querySelector(".rail-label")!);
                return {
                  currentBorder: parseFloat(curPill.borderTopWidth),
                  inactiveBorder: parseFloat(inactPill.borderTopWidth),
                  currentDecoration: curLabel.textDecorationLine,
                  inactiveDecoration: inactLabel.textDecorationLine,
                };
              }
              const curStyle = getComputedStyle(current);
              const inactStyle = getComputedStyle(inactive);
              return {
                currentBorder: parseFloat(curStyle.borderTopWidth),
                inactiveBorder: parseFloat(inactStyle.borderTopWidth),
                currentDecoration: curStyle.textDecorationLine,
                inactiveDecoration: inactStyle.textDecorationLine,
              };
            }, desktop);
            expect(forcedNav.currentBorder, `${prefix}/docs/ forced-colors active border`).toBeGreaterThanOrEqual(2);
            expect(forcedNav.inactiveBorder, `${prefix}/docs/ forced-colors inactive border`).toBe(0);
            expect(forcedNav.currentDecoration, `${prefix}/docs/ forced-colors active underline`).toContain("underline");
            expect(forcedNav.inactiveDecoration, `${prefix}/docs/ forced-colors inactive underline`).toBe("none");

            const currentNavLink = page.locator('.site-header nav a[aria-current="page"]');
            let reachedByTab = false;
            for (let step = 0; step < 12; step++) {
              await page.keyboard.press("Tab");
              if (await currentNavLink.evaluate((node) => document.activeElement === node)) {
                reachedByTab = true;
                break;
              }
            }
            expect(reachedByTab, `${prefix}/docs/ forced-colors reached current nav by Tab`).toBe(true);
            const focusBox = await page.evaluate((isDesktop) => {
              const header = document.querySelector<HTMLElement>(".site-header")!;
              const nav = document.querySelector<HTMLElement>(".site-header nav")!;
              const current = document.querySelector<HTMLElement>('.site-header nav a[aria-current="page"]')!;
              const cs = getComputedStyle(current);
              const ns = getComputedStyle(nav);
              const clipHost = ns.overflowX !== "visible" || ns.overflowY !== "visible" ? nav : header;
              const nr = clipHost.getBoundingClientRect();
              const cr = current.getBoundingClientRect();
              const outlineWidth = parseFloat(cs.outlineWidth) || 0;
              const outlineOffset = parseFloat(cs.outlineOffset) || 0;
              const halo = outlineWidth + Math.max(0, outlineOffset);
              const clipLeft = clipHost.clientLeft;
              const clipRight = clipLeft + clipHost.clientWidth;
              const clipTop = clipHost.clientTop;
              const clipBottom = clipTop + clipHost.clientHeight;
              return {
                isDesktop,
                outlineStyle: cs.outlineStyle,
                outlineWidth,
                halo,
                scrollWidth: nav.scrollWidth,
                clientWidth: nav.clientWidth,
                clipLeft: cr.left - halo < nr.left + clipLeft - 0.5,
                clipRight: cr.right + halo > nr.left + clipRight + 0.5,
                clipTop: cr.top - halo < nr.top + clipTop - 0.5,
                clipBottom: cr.bottom + halo > nr.top + clipBottom + 0.5,
                clipViewport: cr.right + halo > window.innerWidth,
              };
            }, desktop);
            expect(focusBox.outlineStyle, `${prefix}/docs/ forced-colors outlineStyle`).not.toBe("none");
            expect(focusBox.outlineWidth, `${prefix}/docs/ forced-colors outlineWidth`).toBeGreaterThanOrEqual(2);
            expect(focusBox.clipLeft, `${prefix}/docs/ focus clipped left`).toBe(false);
            expect(focusBox.clipRight, `${prefix}/docs/ focus clipped right`).toBe(false);
            expect(focusBox.clipTop, `${prefix}/docs/ focus clipped top`).toBe(false);
            expect(focusBox.clipBottom, `${prefix}/docs/ focus clipped bottom`).toBe(false);
            expect(focusBox.clipViewport, `${prefix}/docs/ focus clipped viewport`).toBe(false);
            if (!desktop) {
              expect(focusBox.scrollWidth, `${prefix}/docs/ mobile nav fits without horizontal clipping`).toBeLessThanOrEqual(focusBox.clientWidth + 1);
            }
            await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
            await page.emulateMedia({ forcedColors: "none" });
          }
          if (desktop) {
            const columns = await Promise.all([".docs-side", ".docs-article", ".docs-toc"]
              .map(selector => page.locator(selector).boundingBox()));
            for (const [a, b] of [[columns[0]!, columns[1]!], [columns[1]!, columns[2]!]] as const) {
              expect(a.x + a.width).toBeLessThan(b.x);
              expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(2);
            }
            await page.locator('#docs-mcp').evaluate(step => step.scrollIntoView());
            await page.waitForFunction(() => document.querySelector('.docs-toc a[href="#docs-mcp"]')?.getAttribute("aria-current") === "location");
          } else expect(await page.locator(".docs-toc").isVisible()).toBe(false);
          await checkTabSwitch("docs-install");
          await page.locator("#docs-install-tab-0").click();
          expect(await page.locator('[data-copy-status="docs-copy-check"]').count()).toBe(1);

          const measureTitle = () => page.locator("#main > header h1").evaluate(async el => {
            await document.fonts.ready;
            const range = document.createRange();
            range.selectNodeContents(el);
            const text = range.getBoundingClientRect();
            const masthead = el.parentElement!.getBoundingClientRect();
            return {
              lines: range.getClientRects().length,
              remaining: (masthead.right - text.right) - (text.left - masthead.left),
              width: masthead.width,
            };
          });
          await open("/case/sakimyto-com/");
          await noOverflow(`${prefix}/case/sakimyto-com/`);
          if (desktop) await alignedRows(".kpi-strip > .kpi-tile", 4, `${prefix}/case/ kpi`);
          else {
            // Near-fit widths differ across CJK fallback fonts. Measure the text, not its CSS alignment.
            for (const width of [320, 462, 375]) {
              await page.setViewportSize({ width, height: 812 });
              const heading = await measureTitle();
              expect(heading.remaining, `${prefix}/case/ at ${width}px`).toBeGreaterThanOrEqual(16);
            }
          }
          expect(await page.locator(".meter-card progress").evaluateAll(els => els.map(el => Number((el as HTMLProgressElement).value))))
            .toEqual([28.19, 87.64, 98.09, 100]);
          await checkTabSwitch("case-snapshots");

          await open("/report/");
          await noOverflow(`${prefix}/report/`);
          if (!desktop && prefix) {
            const heading = await measureTitle();
            // A mobile report title is a compact utility heading, not a full-width hero.
            // Leave a visibly larger inline-end gap even with wide CJK fallback glyphs.
            expect(heading.lines).toBe(1);
            expect(heading.remaining / heading.width).toBeGreaterThanOrEqual(0.18);
          }
          if (desktop) {
            await alignedRows(".kpi-strip > .kpi-tile", 4, `${prefix}/report/ kpi`);
            await alignedRows(".card-grid-3 > .feature-card", 3, `${prefix}/report/ artifacts`);
          }

          await open("/invariants/");
          await noOverflow(`${prefix}/invariants/`);
          if (desktop) {
            await alignedRows(".kpi-strip > .kpi-tile", 4, `${prefix}/invariants/ kpi`);
            await alignedRows(".card-grid-3 > .feature-card", 3, `${prefix}/invariants/ areas`);
            await alignedRows(".card-grid-3 progress", 3, `${prefix}/invariants/ progress`);
          }
          await checkTabSwitch("invariants-area");

          await open("/faq/");
          await noOverflow(`${prefix}/faq/`);
          if (desktop) await alignedRows(".card-grid-3 > .feature-card", 3, `${prefix}/faq/ next`);
          expect(await page.locator(".faq-wrap details").first().evaluate(el => (el as HTMLDetailsElement).open)).toBe(true);
          await page.locator(".faq-wrap details summary").nth(1).click();
          expect(await page.locator(".faq-wrap details").nth(1).evaluate(el => (el as HTMLDetailsElement).open)).toBe(true);
          expect(await page.locator(".faq-wrap details").first().evaluate(el => (el as HTMLDetailsElement).open)).toBe(false);
        }
      }
    }
    const docsMd = readFileSync(join(dist, "docs", "index.md"), "utf8");
    for (const token of ["kiku_check", "kiku://components", "--compare-css", "bench:repair", "RFC 8089"])
      expect(docsMd).toContain(token);
    const caseMd = readFileSync(join(dist, "case", "sakimyto-com", "index.md"), "utf8");
    for (const token of ["Header.tsx", "ClassicPrompt.tsx", "/lab/odekake", "handoff result", "SHA-256", "93.08%"])
      expect(caseMd).toContain(token);
    const invMd = readFileSync(join(dist, "invariants", "index.md"), "utf8");
    expect(invMd).toContain("docs/invariants/core.md");
    expect(invMd).toContain("Internal modules are not public entry points");
    const reportMd = readFileSync(join(dist, "report", "index.md"), "utf8");
    expect(reportMd).toContain("demo.json");
    expect(reportMd).toContain("focus-trap failures");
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
    expect(rows.some(row => row.includes("BROKEN_ARIA_REFERENCE") && row.includes("#shell >>> #inner >>> #small"))).toBe(true);
    expect(rows.some(row => row.includes("OCCLUDED_CONTROL"))).toBe(false);
    // Verify Live Page Auditor accessible-name accuracy: <svg><title> is recognized (0 FP), aria/CSS-hidden descendants & unlabeled select/link are caught
    await page.goto(base + "/demo-broken.html");
    await page.setContent(`<!doctype html><html lang="en"><body><main>
      <button id="ok-svg-btn" type="button" style="width:48px;height:48px"><svg width="16" height="16"><title>Close dialog</title></svg></button>
      <button id="bad-svg-btn" type="button" style="width:48px;height:48px"><svg aria-hidden="true" width="16" height="16"><title>Hidden title</title></svg></button>
      <button id="bad-css-svg-btn" type="button" style="width:48px;height:48px"><svg style="display:none" width="16" height="16"><title>CSS hidden title</title></svg></button>
      <button id="bad-css-label-btn" type="button" style="width:48px;height:48px"><span style="visibility:hidden" aria-label="Hidden span"></span></button>
      <label for="ok-sel">Plan</label><select id="ok-sel" style="min-height:48px"><option>Free</option></select>
      <select id="bad-sel" style="min-height:48px"><option>Unlabeled option text</option></select>
      <a id="bad-link" href="/go" style="display:inline-block;width:48px;height:48px"><svg aria-hidden="true" width="16" height="16"></svg></a>
    </main></body></html>`);
    await page.addScriptTag({ url: base + "/kiku-auditor.js" });
    const nameRows = await page.locator("#kiku-live-auditor-host li").allTextContents();
    expect(nameRows.some(row => row.includes("MISSING_ACCESSIBLE_NAME") && row.includes("#ok-svg-btn"))).toBe(false);
    expect(nameRows.some(row => row.includes("MISSING_ACCESSIBLE_NAME") && row.includes("#ok-sel"))).toBe(false);
    expect(nameRows.some(row => row.includes("MISSING_ACCESSIBLE_NAME") && row.includes("#bad-svg-btn"))).toBe(true);
    expect(nameRows.some(row => row.includes("MISSING_ACCESSIBLE_NAME") && row.includes("#bad-css-svg-btn"))).toBe(true);
    expect(nameRows.some(row => row.includes("MISSING_ACCESSIBLE_NAME") && row.includes("#bad-css-label-btn"))).toBe(true);
    expect(nameRows.some(row => row.includes("MISSING_ACCESSIBLE_NAME") && row.includes("#bad-sel"))).toBe(true);
    expect(nameRows.some(row => row.includes("MISSING_ACCESSIBLE_NAME") && row.includes("#bad-link"))).toBe(true);
    // Verify Wave 5 + Wave 9 Live Page Auditor checks (14 checks: BROKEN_MEDIA, NESTED_INTERACTIVE, INVALID_ARIA_STATE, POSITIVE_TABINDEX, DUPLICATE_ID + HUD Score/Filter/Markdown)
    await page.goto(base + "/demo-broken.html");
    await page.setContent(`<!doctype html><html lang="en"><body><main>
      <a href="#plan"><button type="button" aria-expanded="yes" tabindex="3">Nested</button></a>
      <details><summary>Help <a id="summary-doc-link" href="/docs">Documentation</a></summary><p>Info</p></details>
      <img src="data:image/svg+xml,not-an-svg" alt="bad" />
      <div id="dup-item">First</div><div id="dup-item">Second</div>
    </main></body></html>`);
    await page.addScriptTag({ url: base + "/kiku-auditor.js" });
    const w5Rows = await page.locator("#kiku-live-auditor-host li").allTextContents();
    for (const code of ["NESTED_INTERACTIVE", "INVALID_ARIA_STATE", "BROKEN_MEDIA", "POSITIVE_TABINDEX", "DUPLICATE_ID"]) {
      expect(w5Rows.some(row => row.includes(code))).toBe(true);
    }
    expect(w5Rows.some(row => row.includes("NESTED_INTERACTIVE") && row.includes("summary-doc-link"))).toBe(false);
    expect(await page.locator("#kiku-live-auditor-host .status").textContent()).toContain("/100 (");
    await page.locator('#kiku-live-auditor-host [data-filter="DUPLICATE_ID"]').click();
    expect(await page.locator("#kiku-live-auditor-host li").count()).toBe(1);
    await page.locator('#kiku-live-auditor-host [data-do="md"]').click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("| # | Code | Selector |");
    // Wave 10: Live Auditor Watch mode auto-rescans DOM mutations + j/k keyboard stepping
    await page.locator('#kiku-live-auditor-host [data-filter="all"]').click();
    await page.locator('#kiku-live-auditor-host [data-do="watch"]').click();
    expect(await page.locator('#kiku-live-auditor-host [data-do="watch"]').getAttribute("aria-pressed")).toBe("true");
    await page.evaluate(() => {
      const b = document.createElement("button");
      b.type = "button";
      b.setAttribute("tabindex", "9");
      b.textContent = "Injected";
      document.querySelector("main")!.append(b);
    });
    await page.waitForFunction(() =>
      Array.from(document.querySelector("#kiku-live-auditor-host")?.shadowRoot?.querySelectorAll("li") ?? []).some(
        (li) => li.textContent?.includes('tabindex="9"'),
      ),
    );
    await page.keyboard.press("j");
    await page.locator("#kiku-live-auditor-host .ring.active").waitFor();
    expect(await page.locator("#kiku-live-auditor-host .ring.active").count()).toBe(1);
    expect(await page.locator("#kiku-live-auditor-host .hint").count()).toBe(1);
    // Wave 12: Live Auditor X-Ray mode (Tab-Order + Landmarks overlay, including radio group single tab-stop)
    await page.evaluate(() => {
      const form = document.createElement("form");
      form.innerHTML =
        '<label><input type="radio" name="plan" value="a">A</label>' +
        '<label><input type="radio" name="plan" value="b" checked>B</label>' +
        '<label><input type="radio" name="plan" value="c">C</label>' +
        '<button type="button" id="after-radios">Continue</button>';
      document.querySelector("main")!.append(form);
    });
    await page.locator('#kiku-live-auditor-host [data-do="xray"]').click();
    expect(await page.locator("#kiku-live-auditor-host .xray-landmark").count()).toBeGreaterThanOrEqual(1);
    expect(await page.locator("#kiku-live-auditor-host .xray-tab-pos").count()).toBeGreaterThanOrEqual(1);
    const xrayTabLabels = await page.locator("#kiku-live-auditor-host .xray-tab").allTextContents();
    // 3 existing zero-tabindex focusables (<a>, <summary>, <a#summary-doc-link>) + 1 radio group stop + 1 button = 5
    expect(xrayTabLabels).toHaveLength(5);
    await page.locator('#kiku-live-auditor-host [data-do="xray"]').click();
    await page.locator('#kiku-live-auditor-host [data-do="watch"]').click();
    // Verify Studio 2.0 Live Real-Browser Audit + Mobile/Dark preview toggles + DOM-clobbering defense
    await page.goto(base + "/studio/");
    expect(await page.locator("#studio-audit-frame").getAttribute("inert")).not.toBeNull();
    await page.locator("#snippet").fill('<form name="currentScript"></form><button type="button" aria-expanded="yes"></button>');
    await page.waitForFunction(() => Number(document.querySelector("#live-analysis")?.getAttribute("data-errors") || "0") >= 2);
    const liveTexts = await page.locator("#live-findings .finding-item").allTextContents();
    expect(liveTexts.some(t => t.includes("INVALID_ARIA_STATE"))).toBe(true);
    expect(liveTexts.some(t => t.includes("MISSING_ACCESSIBLE_NAME"))).toBe(true);
    await page.locator("#preview-mobile").click();
    expect(await page.locator("#studio-preview-frame").getAttribute("data-viewport")).toBe("mobile");
    const syncedWidths = await page.evaluate(() => ({
      preview: document.getElementById("studio-preview-frame")!.clientWidth,
      audit: document.getElementById("studio-audit-frame")!.clientWidth,
    }));
    expect(syncedWidths.audit).toBe(syncedWidths.preview);
    await page.locator("#preview-dark").click();
    expect(await page.locator("#preview-dark").getAttribute("aria-pressed")).toBe("true");
    await page.waitForFunction(() => Number(document.querySelector("#live-analysis")?.getAttribute("data-errors") || "0") >= 2);
    await page.locator("#prompt").click();
    const mergedPrompt = await page.evaluate(() => navigator.clipboard.readText());
    expect(mergedPrompt).toContain("INVALID_ARIA_STATE");
    expect(mergedPrompt).toContain(`(${syncedWidths.preview}px, dark theme)`);
    expect(mergedPrompt).toContain("dark");

    // Wave 8 Studio 3.0: live highlight, live-aware Fix all -> Undo, Health Score, CVD + APCA, Swatch Grid
    const firstHiBtn = page.locator("#live-findings .finding-item button").first();
    await firstHiBtn.click();
    expect(await page.locator('#live-findings .finding-item[data-highlighted="true"]').count()).toBe(1);
    const beforeLiveFix = await page.locator("#snippet").inputValue();
    await page.locator("#fix").click();
    const afterLiveFix = await page.locator("#snippet").inputValue();
    expect(afterLiveFix).toContain('aria-expanded="true"');
    expect(afterLiveFix).not.toBe(beforeLiveFix);
    await page.locator("#copy-diff").waitFor({ state: "visible" });
    await page.locator("#peek-before").waitFor({ state: "visible" });
    await page.locator("#peek-before").click();
    expect(await page.locator("#peek-before").getAttribute("aria-pressed")).toBe("true");
    await page.locator("#peek-before").click();
    await page.locator("#undo-fix").waitFor({ state: "visible" });
    await page.locator("#undo-fix").click();
    expect(await page.locator("#snippet").inputValue()).toBe(beforeLiveFix);
    expect(Number(await page.locator("#studio-health").getAttribute("data-score"))).toBeLessThanOrEqual(100);
    // Wave 10+12: Studio scenario selector + A11y X-Ray toggle + Badge SVG copy
    await page.locator("#preview-xray").click();
    expect(await page.locator("#studio-preview-frame").getAttribute("data-xray")).toBe("true");
    await page.locator("#check-more-tools > summary").click();
    await page.locator("#copy-badge").click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("<svg");
    await page.locator("#studio-scenario").selectOption("darkCardContrast");
    await page.waitForFunction(() => (document.querySelector("#snippet") as HTMLTextAreaElement)?.value.includes("bg-gray-800"));
    // Regression test for PR #38 Codex P2: unified #analysis badge propagates pending & unavailable live audit states (never false green)
    await page.locator("#snippet").fill('<button type="button" class="min-h-11 min-w-11">Clean control</button>');
    await page.waitForFunction(() => document.querySelector("#analysis")?.getAttribute("data-live-state") === "ready");
    expect(await page.locator("#analysis").textContent()).toBe("0 issues ✓");
    await page.route("**/kiku-auditor.js", (route) => route.abort());
    try {
      await page.locator("#snippet").fill('<button type="button" class="min-h-11 min-w-11">Offline control</button>');
      await page.waitForFunction(() => document.querySelector("#analysis")?.getAttribute("data-live-state") === "unavailable");
      expect(await page.locator("#analysis").textContent()).toBe("Live check unavailable");
      expect(await page.locator("#analysis").getAttribute("class")).toContain("k-badge--tone-warning");
    } finally {
      await page.unroute("**/kiku-auditor.js");
    }

    // Palette Studio 2.0 + 2.1 + 3.0: CVD simulation + APCA Lc + Live App Preview + OKLCH Contrast Pair Solver
    await page.locator("#studio-tab-2").click();
    await page.locator("#palette-advanced > summary").click();
    await page.locator('#cvd-controls [data-cvd-mode="deuteranopia"]').click();
    expect(await page.locator('[data-palette-theme="light"]').getAttribute("data-cvd-mode")).toBe("deuteranopia");
    expect(await page.locator('[data-palette-theme="light"]').innerText()).toContain("Lc ");
    expect(await page.locator("#palette-app-frame").getAttribute("srcdoc")).toContain("Acme Console");
    await page.locator("#palette-app-theme").click();
    expect(await page.locator("#palette-app-frame").getAttribute("data-theme")).toBe("dark");
    await page.locator("#pair-fail-sample").click();
    expect(await page.locator("#pair-status").innerText()).toContain("FAIL");
    await page.locator("#pair-autofix").click();
    expect(await page.locator("#pair-status").innerText()).toContain("AA ✓");

    // Token Converter 2.0: live swatch grid
    await page.locator("#studio-tab-3").click();
    expect(await page.locator("#convert-swatches .swatch-chip").count()).toBeGreaterThanOrEqual(2);

    // Bug Lab 2.0: category filter + Next + Open in Studio unlocked for runtime exhibits
    await page.goto(base + "/lab/");
    await page.locator('#lab-categories [data-lab-category="runtime"]').click();
    expect(await page.locator("#lab-studio").isVisible()).toBe(true);
    expect(await page.locator("#lab-studio").getAttribute("href")).toContain("/studio/#s=");
    await page.locator("#lab-next").click();
    expect(await page.locator("#lab-filters .k-badge").innerText()).toContain("2 / 20");

    // Verify interactive 100-component explorer & Live Specimen/Code Inspector on /design-system/
    await page.goto(base + "/design-system/");
    const explorer = page.locator(".catalog-explorer");
    expect(await explorer.getByRole("status").textContent()).toBe("100 components");
    await explorer.locator("select[data-layer-filter]").selectOption("js-extension");
    expect(await explorer.getByRole("status").textContent()).toBe("35 components");
    await explorer.locator('input[type="search"]').fill("stepper");
    expect(await explorer.getByRole("status").textContent()).toBe("2 components");
    await explorer.locator("select[data-layer-filter]").selectOption("");
    await explorer.locator('input[type="search"]').fill("live");
    expect(Number((await explorer.getByRole("status").textContent())!.split(" ")[0])).toBeLessThan(20);
    await explorer.locator('input[type="search"]').fill("listbox");
    expect(await explorer.getByRole("status").textContent()).toBe("3 components");
    await explorer.locator('input[type="search"]').fill("overlays");
    expect(await explorer.getByRole("status").textContent()).toBe("12 components");
    await explorer.locator('input[type="search"]').fill("button");
    await explorer.locator('[data-inspect-id="buttons"]').click();
    const inspector = page.locator("#catalog-inspector");
    await inspector.waitFor({ state: "visible" });
    await inspector.getByRole("heading", { name: "Button", exact: true }).waitFor();
    expect(new URL(page.url()).hash).toBe("#component-buttons");
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("catalog-inspector-title");
    await inspector.locator('[data-kit-id="buttons"]').click();
    await page.locator("#catalog-kit-bar").waitFor({ state: "visible" });
    expect(await page.locator("#catalog-kit-bar code").textContent()).toBe(kikuCommand(defaultRunner, "add buttons --format react"));
    expect(await inspector.locator("#catalog-code pre").textContent()).toContain("k-button");
    await inspector.locator('[data-code-format="react"]').click();
    expect(await inspector.locator("#catalog-code pre").textContent()).toContain("export function KikuButtons()");
    expect(await inspector.locator("#catalog-code pre").textContent()).toContain("className=");
    await inspector.getByRole("button", { name: "375px Mobile" }).click();
    expect(await inspector.locator("#catalog-inspector-frame").getAttribute("data-viewport")).toBe("mobile");
    const entriesBeforePreview = await page.evaluate(() => history.length);
    await inspector.getByRole("button", { name: "Dark preview" }).click();
    await inspector.frameLocator("iframe").getByRole("button", { name: "Primary", exact: true }).waitFor();
    expect(await page.evaluate(() => history.length)).toBe(entriesBeforePreview);
    await inspector.locator('[data-code-format="vue"]').click();
    expect(await inspector.locator("#catalog-code pre").textContent()).toContain("<template>");
    await inspector.locator("#catalog-view-tab-1").click();
    expect(await inspector.locator("#catalog-code pre").isVisible()).toBe(true);
    await inspector.locator("#catalog-code [data-dynamic-copy]").click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("<template>");
    await inspector.locator("[data-runner=npm]").click();
    expect(await inspector.locator("#catalog-install pre").textContent()).toBe(kikuCommand("npm", "add buttons --format vue"));
    expect(await inspector.locator("#catalog-install").getAttribute("data-runner-pending")).toBeNull();
    expect(await page.locator("#catalog-kit-bar code").textContent()).toBe(kikuCommand("npm", "add buttons --format vue"));
    expect(await page.locator("#catalog-kit-bar").getAttribute("data-runner-pending")).toBeNull();
    await inspector.locator("[data-runner=pnpm]").click();
    expect(await inspector.locator("#catalog-install pre").textContent()).toBe(kikuCommand("pnpm", "add buttons --format vue"));
    expect(await page.locator("#catalog-kit-bar code").textContent()).toBe(kikuCommand("pnpm", "add buttons --format vue"));
    await inspector.locator("[data-runner=github]").click();
    expect(await inspector.locator("#catalog-install pre").textContent()).toBe(kikuCommand("github", "add buttons --format vue"));
    await inspector.locator("[data-runner=npm]").click();
    expect(await inspector.locator('a[href*="/studio/#s="]').count()).toBe(1);
    await inspector.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Components" }).click();
    await inspector.waitFor({ state: "hidden" });
    expect(await explorer.locator('input[type="search"]').inputValue()).toBe("button");
    expect(await page.evaluate(() => (document.activeElement as HTMLElement)?.dataset.inspectId)).toBe("buttons");

    await page.goto(base + "/design-system/#category-overlays");
    await page.locator('a[href="#roles"]').press("Enter");
    await page.waitForURL("**/#roles");
    await explorer.locator('input[type="search"]').fill("modal");
    expect(await page.locator('[data-group-link="overlays"]').getAttribute("aria-current")).toBe("true");
    expect(await page.locator('[data-catalog-group="controls"]').isVisible()).toBe(false);
    await explorer.locator('[data-inspect-id="modal"]').click();
    await inspector.getByRole("heading", { name: "Invoker modal", exact: true }).waitFor();
    await page.goto(base + "/design-system/#category-overlays");
    await explorer.locator('[data-inspect-id="modal"]').click();
    await inspector.getByRole("heading", { name: "Invoker modal", exact: true }).waitFor();
    await page.goBack();
    await page.waitForFunction(() => (document.activeElement as HTMLElement)?.dataset.inspectId === "modal");

    // Static links must still reach the list when the catalog client can't run.
    const staticPage = await browser.newPage({ javaScriptEnabled: false });
    try {
      await staticPage.goto(base + "/design-system/#component-modal");
      expect(await staticPage.locator('[data-component="modal"]:target').isVisible()).toBe(true);
    } finally {
      await staticPage.close();
    }

    // Start a fresh document so a same-page hash change cannot reuse the loaded catalog.
    await page.goto("about:blank");
    // Hold the catalog response until the user has already skipped to the main content.
    for (const fail of [false, true]) {
      const resume = Promise.withResolvers<void>();
      const catalog = "**/data/components.json";
      await page.route(catalog, async route => {
        await resume.promise;
        if (fail) await route.fulfill({ status: 503, body: "Unavailable" });
        else await route.continue();
      });
      try {
        await page.goto(base + (fail ? "/ja" : "") + "/design-system/#component-modal");
        await inspector.locator("[data-detail-loading]").waitFor();
        await page.locator('a.skip[href="#main"]').press("Enter");
        await page.waitForURL("**/#main");
        expect(await page.evaluate(() => document.activeElement?.id)).toBe("main");
        resume.resolve();
        await inspector.locator(fail ? "[data-detail-retry]" : "#catalog-inspector-title").waitFor();
        expect(await page.evaluate(() => document.activeElement?.id)).toBe("main");
      } finally {
        resume.resolve();
        await page.unroute(catalog);
      }
    }

    // Shared hashes open the actual specimen and survive round-trips in either locale.
    for (const prefix of ["", "/ja"]) {
      await page.goto(base + prefix + "/design-system/#component-modal");
      await inspector.getByRole("heading", { name: "Invoker modal", exact: true }).waitFor();
      expect(await page.locator('[data-component="modal"]:target').count()).toBe(0);
      await page.locator('a.skip[href="#main"]').press("Enter");
      await page.waitForURL("**/#main");
      expect(await inspector.isVisible()).toBe(true);
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("main");
      await page.goBack();
      await inspector.getByRole("heading", { name: "Invoker modal", exact: true }).waitFor();
      await inspector.locator('[data-code-format="html"]').click();
      const specimen = inspector.frameLocator("iframe");
      const trigger = specimen.getByRole("button", { name: "Open modal", exact: true });
      await trigger.press("Enter");
      await specimen.getByRole("dialog").waitFor({ state: "visible" });
      await page.keyboard.press("Escape");
      await specimen.getByRole("dialog").waitFor({ state: "hidden" });
      await inspector.locator('[data-detail-related] a[href="#component-alert-dialog"]').click();
      await inspector.getByRole("heading", { name: "Alert dialog", exact: true }).waitFor();
      await page.goBack();
      await inspector.getByRole("heading", { name: "Invoker modal", exact: true }).waitFor();
      await inspector.locator('a[href$="/lab/#bug=focus-escape"]').click();
      expect(await page.locator('#exhibits [data-key="focus-escape"]').getAttribute("aria-pressed")).toBe("true");
      expect(await page.locator("#lab-preview-frame").getAttribute("srcdoc")).toBe(BUG_MUSEUM.find(item => item.id === "focus-escape")!.brokenDoc);
      await page.locator("#lab-search").fill("unknown case");
      expect(await page.locator("#lab-empty").isVisible()).toBe(true);
      expect(await page.locator("#lab-case").isVisible()).toBe(false);
      await page.locator("#lab-search").fill("FOCUS_TRAP_ESCAPE");
      expect(await page.locator("#exhibits button").count()).toBe(1);
      await page.locator('#lab-related a[href$="/design-system/#component-modal"]').click();
      await inspector.getByRole("heading", { name: "Invoker modal", exact: true }).waitFor();
      expect(new URL(page.url()).pathname).toBe(prefix + "/design-system/");

      await page.goto(base + prefix + "/lab/#bug=focus-escape");
      await page.locator('a.skip[href="#main"]').press("Enter");
      await page.waitForURL("**/#main");
      expect(await page.locator('#exhibits [data-key="focus-escape"]').getAttribute("aria-pressed")).toBe("true");
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("main");
      const entriesBeforeFilters = await page.evaluate(() => history.length);
      await page.locator("#lab-search").fill("TAP_TARGET_TOO_SMALL");
      expect(new URL(page.url()).hash).toBe("#bug=tap-target");
      expect(await page.locator('#exhibits [data-key="tap-target"]').getAttribute("aria-pressed")).toBe("true");
      await page.locator("#lab-search").fill("no matching exhibit");
      expect(await page.locator("#lab-empty").isVisible()).toBe(true);
      expect(new URL(page.url()).hash).toBe("#bug=tap-target");
      await page.locator("#lab-search").fill("");
      await page.locator('#lab-categories [data-lab-category="static"]').click();
      expect(new URL(page.url()).hash).toBe("#bug=zindex-arms-race");
      await page.locator("#fixed").click();
      await page.frameLocator("#lab-preview-frame").locator("body").waitFor();
      expect(await page.evaluate(() => history.length)).toBe(entriesBeforeFilters);
      await page.reload();
      expect(await page.locator('#exhibits [data-key="zindex-arms-race"]').getAttribute("aria-pressed")).toBe("true");
    }

    // The skip link queues a hashchange; a search in the same task replaces the URL first.
    for (const [path, ready, selector, value, hash] of [
      ["/design-system/#component-modal", "#catalog-inspector-title", '.catalog-explorer input[type="search"]', "pop", "#main"],
      ["/lab/#bug=focus-escape", "#exhibits [aria-pressed=true]", "#lab-search", "TAP_TARGET_TOO_SMALL", "#bug=tap-target"],
    ] as const) {
      await page.goto(base + path);
      await page.locator(ready).waitFor();
      const afterEvent = await page.evaluate(({ selector, value }) => new Promise(resolve => {
        const search = document.querySelector<HTMLInputElement>(selector)!;
        window.addEventListener("hashchange", () => resolve({
          value: search.value, focused: document.activeElement === search, hash: location.hash,
        }), { once: true });
        document.querySelector<HTMLAnchorElement>('a.skip[href="#main"]')!.click();
        search.focus();
        search.value = value;
        search.dispatchEvent(new Event("input", { bubbles: true }));
      }), { selector, value });
      expect(afterEvent).toEqual({ value, focused: true, hash });
      if (path.startsWith("/design-system")) {
        expect(await inspector.isVisible()).toBe(true);
        expect(await page.locator('[data-sidebar-id="popover"]').isVisible()).toBe(true);
      }
    }
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 812 });
      for (const prefix of ["", "/ja"]) {
        await page.goto(base + prefix + "/");
        const trigger = page.locator("[data-search-trigger]");
        const input = page.locator("#site-search-input");
        await trigger.focus();
        await page.keyboard.press("Control+k");
        await page.locator("#site-search:modal").waitFor();
        await input.press("ArrowDown");
        expect(await input.getAttribute("aria-expanded")).toBe("true");
        await input.press("Escape");
        expect(await page.locator("#site-search:modal").isVisible()).toBe(true);
        expect(await input.getAttribute("aria-expanded")).toBe("false");
        expect(await input.getAttribute("aria-activedescendant")).toBeNull();
        await input.press("Escape");
        await page.locator("#site-search:modal").waitFor({ state: "hidden" });
        expect(await trigger.evaluate(el => document.activeElement === el)).toBe(true);
        await page.keyboard.press("/");
        await input.fill("ｍｏｄａｌ");
        await page.locator('[role="option"][data-href$="#component-modal"]').waitFor();
        const modalId = await page.locator('[role="option"][data-href$="#component-modal"]').getAttribute("id");
        expect(await page.locator("#site-search-g-component + [role=option]").getAttribute("id")).toBe(modalId);
        const before = await input.getAttribute("aria-activedescendant");
        await input.press("ArrowDown");
        expect(await input.getAttribute("aria-activedescendant")).not.toBe(before);
        expect(await page.locator('#site-search-list [aria-selected="true"]').count()).toBe(1);
        const options = page.locator('#site-search-list [role="option"]');
        for (let i = 0; i < await options.count() && await input.getAttribute("aria-activedescendant") !== modalId; i++)
          await input.press("ArrowDown");
        expect(await input.getAttribute("aria-activedescendant")).toBe(modalId);
        if (prefix) {
          await input.dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
          expect(await page.locator("#site-search:modal").isVisible()).toBe(true);
        }
        await input.press("Enter");
        await page.waitForURL(base + prefix + "/design-system/#component-modal");
        await page.locator("#catalog-inspector-title").filter({ hasText: "Invoker modal" }).waitFor();
        if (width === 1280) {
          await page.locator('[data-sidebar-id="drawer"]').click();
          await page.waitForFunction(() => document.querySelector("#catalog-inspector-title")?.textContent !== "Invoker modal");
          expect(await page.locator('[data-sidebar-id="drawer"]').getAttribute("aria-current")).toBe("true");
          expect(await page.locator('[data-catalog-index]').isVisible()).toBe(false);
          await page.keyboard.press("Control+k");
          await input.fill("modal");
          await page.locator('[role="option"][data-href$="#component-modal"]').click();
          await page.waitForURL(base + prefix + "/design-system/#component-modal");
          await page.locator("#catalog-inspector-title").filter({ hasText: "Invoker modal" }).waitFor();
          expect(await page.locator("#site-search").isVisible()).toBe(false);
        }
        await page.goto(base + prefix + "/lab/");
        await page.locator("#lab-search").press("/");
        expect(await page.locator("#site-search:modal").isVisible()).toBe(false);
      }
    }
    await page.setViewportSize({ width: 375, height: 812 });
    await page.route("**/data/search-*.json", route => route.abort());
    await page.goto(base + "/");
    await page.locator("[data-search-trigger]").click();
    const offlineInput = page.locator("#site-search-input");
    await offlineInput.press("ArrowDown");
    expect(await offlineInput.getAttribute("aria-activedescendant")).toBe("site-search-p-0");
    await offlineInput.press("ArrowUp");
    expect(await offlineInput.getAttribute("aria-activedescendant")).toBe("site-search-p-8");
    await offlineInput.press("ArrowDown");
    expect(await offlineInput.getAttribute("aria-activedescendant")).toBe("site-search-p-0");
    await page.unroute("**/data/search-*.json");

    await page.setViewportSize({ width: 1280, height: 800 });
    for (const hook of ["data-pager", "data-pager-foot"]) {
      await page.goto(base + "/design-system/#component-buttons");
      await page.locator("#catalog-inspector-title").waitFor();
      const next = await page.locator('[data-sidebar-id="buttons"]').evaluate(el =>
        el.parentElement?.nextElementSibling?.querySelector("a")?.getAttribute("href"));
      expect(next).toBeTruthy();
      await page.locator(`[${hook}="next"]`).click();
      expect(new URL(page.url()).hash).toBe(next!);
    }
    expect(errors).toEqual([]);
    // Run clock-controlled checks after the live Workspace checks so their new
    // tab cannot leave the live auditor page in the background.
    const feedbackPage = await context.newPage();
    try {
      const time = new Date("2026-01-01T00:00:00Z");
      await feedbackPage.clock.install({ time });
      await feedbackPage.clock.pauseAt(new Date(time.getTime() + 1000));
      const documentBox = (locator: Locator) => locator.evaluate(el => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return { x: x + scrollX, y: y + scrollY, width, height };
      });
      for (const prefix of ["", "/ja"]) {
        await feedbackPage.emulateMedia({ reducedMotion: "reduce", colorScheme: prefix ? "dark" : "light" });
        await feedbackPage.goto(base + prefix + "/");
        const footer = feedbackPage.locator("footer.site-footer");
        const columns = footer.locator(".footer-columns > .footer-col");
        expect(await columns.count()).toBe(3);
        expect(await columns.locator(".footer-col-title").allTextContents()).toEqual(prefix
          ? ["プロダクト", "検証と根拠", "ソースと AI"] : ["Product", "Evidence", "Source & AI"]);
        expect(await columns.locator('ul[role="list"]').evaluateAll(lists => lists.map(list => list.children.length))).toEqual([4, 4, 5]);
        expect(await footer.locator("nav").count()).toBe(0);
        expect(await footer.locator(".footer-status .k-badge, .footer-status.k-badge").count()).toBe(0);
        expect(await footer.locator(".footer-status").innerText()).toBe(prefix
          ? "自己検証済み: 18/18 ルート · エラー 0 · ライト＆ダーク" : "Self-audited: 18/18 routes · 0 errors · Light & Dark");
        for (const width of [375, 1280]) {
          await feedbackPage.setViewportSize({ width, height: 812 });
          const row = await columns.evaluateAll(cols => cols.map(col => col.getBoundingClientRect().top));
          expect(new Set(row).size).toBe(1);
          expect(await footer.getByRole("link").evaluateAll(links => links.every(link => {
            const { left, right, width, height } = link.getBoundingClientRect();
            return left >= 0 && right <= innerWidth && width >= 44 && height >= 44;
          }))).toBe(true);
        }
        const cta = feedbackPage.locator("main aside.cta-band");
        expect(await cta.count()).toBe(1);
        expect(await feedbackPage.locator("main > section").count()).toBe(2);
        expect(await cta.getByRole("link").evaluateAll(links => links.map(link => (link as HTMLAnchorElement).pathname)))
          .toEqual([prefix + "/studio/", prefix + "/docs/"]);
        expect(await cta.getByRole("link").allTextContents()).toEqual(prefix
          ? ["Webで試す（無料）", "使い方を読む"] : ["Try in Browser", "Read Docs"]);
        const quickstart = feedbackPage.locator('[data-copy-status="quickstart-copy"]');
        await expectCopyFeedback(feedbackPage, quickstart, () => feedbackPage.locator("#quickstart-copy")
          .filter({ hasText: "Copied to clipboard." }).waitFor(), cta);
        for (const selector of [".k-disclosure > summary", ".feature-card"]) {
          expect(await feedbackPage.locator(selector).first().evaluate(el => getComputedStyle(el).transitionProperty)).toBe("none");
        }

        await expectLatestCopyResult(quickstart, "#quickstart-copy", "Copied to clipboard.", "Could not copy to clipboard.");
        const [desktopCopy, desktopActions] = await Promise.all([
          documentBox(quickstart), documentBox(feedbackPage.locator(".finale-copy .hero-actions")),
        ]);
        expect(Math.abs(desktopCopy.y + desktopCopy.height - desktopActions.y - desktopActions.height)).toBeLessThanOrEqual(2);
        await feedbackPage.emulateMedia({ reducedMotion: "no-preference" });
        expect(await feedbackPage.locator(".feature-card").first().evaluate(el => getComputedStyle(el).transitionDuration)).toBe("0s");
        await feedbackPage.emulateMedia({ reducedMotion: "reduce" });

        await feedbackPage.setViewportSize({ width: 320, height: 812 });
        await feedbackPage.reload();
        const zoom = await feedbackPage.addStyleTag({ content: "html { font-size: 200%; }" });
        const status = feedbackPage.locator("#quickstart-copy");
        expect(await status.textContent()).toBe("");
        const positions = () => Promise.all([quickstart, cta].map(documentBox));
        const initial = await positions();
        await quickstart.click();
        await status.filter({ hasText: "Copied to clipboard." }).waitFor();
        expect(await status.textContent()).toBe("Copied to clipboard.");
        expect(await quickstart.getAttribute("data-copy-state")).toBe("copied");
        expect(await positions()).toEqual(initial);
        await feedbackPage.evaluate(() => {
          Object.defineProperty(navigator.clipboard, "writeText", {
            configurable: true, value: () => Promise.reject(new Error("Clipboard denied")),
          });
        });
        await quickstart.click();
        await status.filter({ hasText: "Could not copy to clipboard." }).waitFor();
        expect(await status.textContent()).toBe("Could not copy to clipboard.");
        expect(await quickstart.getAttribute("data-copy-state")).toBeNull();
        expect(await positions()).toEqual(initial);
        await feedbackPage.evaluate(() => Reflect.deleteProperty(navigator.clipboard, "writeText"));

        if (!prefix) {
          const checkFooter = async () => {
            const boxes = await columns.evaluateAll(cols => cols.map(col => {
              const bounds = col.getBoundingClientRect();
              const range = document.createRange();
              range.selectNodeContents(col.querySelector(".footer-col-title")!);
              return {
                top: bounds.top, bottom: bounds.bottom, left: bounds.left, right: bounds.right,
                title: [...range.getClientRects()].map(rect => ({ left: rect.left, right: rect.right })),
              };
            }));
            expect(boxes).toHaveLength(3);
            expect(boxes.every((box, i) => box.left >= 0 && box.right <= 320 &&
              box.title.every(rect => rect.left >= box.left && rect.right <= box.right) &&
              (i === 0 || boxes[i - 1]!.bottom <= box.top))).toBe(true);
          };
          await checkFooter();
          await zoom.evaluate(el => el.parentNode?.removeChild(el));
          await feedbackPage.addStyleTag({ content: "body { font-size: 200%; }" });
          await checkFooter();
        }

        await feedbackPage.setViewportSize({ width: 375, height: 812 });
        await feedbackPage.goto(base + prefix + "/design-system/");
        expect(await feedbackPage.locator(".directory-card").first().evaluate(el => getComputedStyle(el).transitionProperty)).toBe("none");
        await feedbackPage.locator('[data-inspect-id="buttons"]').click();
        await feedbackPage.locator("#catalog-view-tab-1").click();
        const catalogCopy = feedbackPage.locator("#catalog-code [data-dynamic-copy]");
        await expectCopyFeedback(feedbackPage, catalogCopy, () => feedbackPage.locator("#catalog-code [aria-live]")
          .filter({ hasText: prefix ? "コピーしました。" : "Copied to clipboard." }).waitFor(), feedbackPage.locator("#catalog-code pre"));

        await feedbackPage.emulateMedia({ reducedMotion: "no-preference" });
        expect(await feedbackPage.locator(".directory-card").first().evaluate(el => getComputedStyle(el).transitionDuration)).toBe("0s");
        await feedbackPage.emulateMedia({ reducedMotion: "reduce" });
        if (!prefix) {
          await feedbackPage.setViewportSize({ width: 1280, height: 812 });
          const install = feedbackPage.locator("#catalog-install [data-dynamic-copy]");
          const prompt = feedbackPage.locator("[data-copy-prompt]");
          const buttons = [catalogCopy, install, prompt];
          const statusText = feedbackPage.locator("#catalog-code [aria-live], #catalog-install [aria-live]");
          const copyAll = async () => {
            for (const button of buttons) {
              await button.click();
              await button.and(feedbackPage.locator('[data-copy-state="copied"]')).waitFor();
            }
          };
          const expectCleared = async () => {
            for (const button of buttons) expect(await button.getAttribute("data-copy-state")).toBeNull();
            expect(await prompt.textContent()).toBe("Copy AI prompt");
            expect(await statusText.allTextContents()).toEqual(["", ""]);
          };
          await copyAll();
          await feedbackPage.locator('[data-sidebar-id="fields"]').click();
          await feedbackPage.locator("#catalog-code [data-code-filename]").filter({ hasText: /fields/i }).waitFor();
          await expectCleared();
          await copyAll();
          await feedbackPage.locator('[data-code-format="vue"]').click();
          await expectCleared();
          await copyAll();
          await feedbackPage.locator('[data-runner="pnpm"]').click();
          await expectCleared();

          // A clipboard write that started on the old target must not announce
          // success when it resolves after the selected component has changed.
          await feedbackPage.evaluate(() => {
            Object.defineProperty(navigator.clipboard, "writeText", {
              configurable: true, value: () => new Promise<void>(resolve => setTimeout(resolve, 600)),
            });
          });
          await catalogCopy.click();
          await prompt.click();
          await feedbackPage.locator('[data-sidebar-id="buttons"]').click();
          await feedbackPage.locator("#catalog-code [data-code-filename]").filter({ hasText: /buttons/i }).waitFor();
          await feedbackPage.clock.runFor(600);
          await expectCleared();
          await feedbackPage.evaluate(() => Reflect.deleteProperty(navigator.clipboard, "writeText"));
          await copyAll();
          await feedbackPage.clock.runFor(1799);
          for (const button of buttons) expect(await button.getAttribute("data-copy-state")).toBe("copied");
          await feedbackPage.clock.runFor(1);
          for (const button of buttons) expect(await button.getAttribute("data-copy-state")).toBeNull();
          expect(await prompt.textContent()).toBe("Copy AI prompt");
        }

        await feedbackPage.goto(base + prefix + "/studio/");
        await feedbackPage.locator("#check-more-tools summary").click();
        const share = feedbackPage.locator("#share");
        await expectCopyFeedback(feedbackPage, share, () => share
          .filter({ hasText: prefix ? "コピーしました" : "Copied" }).waitFor());
      }
    } finally {
      await feedbackPage.close();
    }
  } finally {
    await engine.close();
    server?.stop(true);
  }
}

test("Studio reports only score a completed measurement and exclude stale browser findings", () => {
  const finding = { code: "POSITIVE_TABINDEX", selector: "#go", measured: "5" };
  for (const lang of ["en", "ja"] as const) {
    for (const liveState of ["pending", "unavailable", "ready"] as const) {
      for (const liveViolations of [[], [finding]]) {
        const report = buildStudioAuditMarkdown({
          code: "<button>Hi</button>", diagnostics: [], liveState, liveViolations, viewportWidth: 320, theme: "dark", lang,
        });
        const measured = liveState === "ready";
        expect(report.includes("**Score**")).toBe(measured);
        expect(report.includes("measured violations")).toBe(measured);
        expect(report.includes(finding.code)).toBe(measured && liveViolations.length === 1);
        const liveSection = report.split(lang === "ja" ? "## 実ブラウザ測定" : "## Live Browser Measurements")[1]!;
        expect(liveSection.includes(lang === "ja" ? "実測違反なし" : "- None")).toBe(measured && !liveViolations.length);
      }
    }
  }
});

test("Wave 8 pure studio-engine helpers: APCA Lc, CVD simulation, Health Score, live autofix, and Markdown report", () => {
  expect(apcaLc("#000000", "#ffffff")).toBeGreaterThan(100);
  expect(apcaLc("#ffffff", "#ffffff")).toBe(0);
  expect(simulateCvdHex("#ff0000", "none")).toBe("#ff0000");
  expect(simulateCvdHex("#ff0000", "protanopia")).not.toBe("#ff0000");
  expect(simulateCvdHex("#185044", "achromatopsia")).toMatch(/^#([0-9a-f]{2})\1\1$/);
  expect(computeStudioHealthScore(0, 0, 0)).toEqual({ score: 100, grade: "A+", tone: "success" });
  expect(computeStudioHealthScore(3, 1, 2).grade).toBe("F");
  const liveFixed = autofixWithLiveViolations(
    '<button id="go" tabindex="5" aria-expanded="yes"></button>',
    [
      { code: "POSITIVE_TABINDEX", selector: "#go", measured: "5" },
      { code: "INVALID_ARIA_STATE", selector: "#go", measured: "yes" },
      { code: "TAP_TARGET_TOO_SMALL", selector: "#go", measured: "20x20" },
      { code: "MISSING_ACCESSIBLE_NAME", selector: "#go", measured: "empty" },
    ],
  );
  expect(liveFixed.code).toContain('tabindex="0"');
  expect(liveFixed.code).toContain('aria-expanded="true"');
  expect(liveFixed.code).toContain("min-h-11 min-w-11");
  expect(liveFixed.code).toContain('aria-label="Go"');
  const md = buildStudioAuditMarkdown({
    code: "<button>Hi</button>",
    diagnostics: [],
    liveState: "ready",
    liveViolations: [],
    viewportWidth: 333,
    theme: "light",
    lang: "en",
  });
  expect(md).toContain("Score**: 100/100 (A+)");
  expect(md).toContain("**Viewport / Theme**: 333px · light");

  // Regression tests for Wave 8 review findings (safeHighlightCss + JSX arrow expressions + accessible inputs)
  expect(safeHighlightCss("main > button:nth-of-type(2)")).toContain("main > button:nth-of-type(2){");
  expect(safeHighlightCss("div >>> button")).toBe("");
  expect(safeHighlightCss("div</style><script>alert(1)</script>")).toBe("");
  const arrowTap = autofixWithLiveViolations(
    '<button onClick={() => save()} className="px-2 py-1">Save</button><input type="hidden" name="csrf" />',
    [{ code: "TAP_TARGET_TOO_SMALL", selector: "button", measured: "20x20" }],
  );
  expect(arrowTap.code).toBe('<button onClick={() => save()} className="px-2 py-1 min-h-11 min-w-11">Save</button><input type="hidden" name="csrf" />');
  const arrowJsxNoClass = autofixWithLiveViolations(
    '<button onClick={() => save()}>Go</button>',
    [{ code: "TAP_TARGET_TOO_SMALL", selector: "button", measured: "20x20" }],
  );
  expect(arrowJsxNoClass.code).toBe('<button className="min-h-11 min-w-11" onClick={() => save()}>Go</button>');
  const preserveInputs = autofixWithLiveViolations(
    '<label for="email_in">Work Email</label><input id="email_in" /><input type="submit" id="sub" value="Create" /><input type="hidden" name="tok" /><input id="q" onChange={(e) => setQ(e.target.value)} aria-label="Search" />',
    [{ code: "MISSING_ACCESSIBLE_NAME", selector: "form > button", measured: "empty" }],
  );
  expect(preserveInputs.liveFixesApplied).toBe(0);
  expect(preserveInputs.code).not.toContain('aria-label="Email In"');
  expect(preserveInputs.code).not.toContain('aria-label="Sub"');
  expect(preserveInputs.code).not.toContain('aria-label="Tok"');

  // Regression tests for Codex PR #17 P2 findings:
  // 1. Implicit wrapping <label> is preserved when repairing an unnamed sibling input
  const implicitLabel = autofixWithLiveViolations(
    '<label>Work Email <input name="email"></label><input name="search">',
    [{ code: "MISSING_ACCESSIBLE_NAME", selector: "input:nth-of-type(2)", measured: "empty" }],
  );
  expect(implicitLabel.code).toBe('<label>Work Email <input name="email"></label><input aria-label="Search" name="search">');
  // 2. Strings inside JSX handler expressions (e.g. save('class="x"')) are never treated as real class attributes
  const handlerString = autofixWithLiveViolations(
    `<button onClick={() => save('class="x"')}>Go</button>`,
    [{ code: "TAP_TARGET_TOO_SMALL", selector: "button", measured: "20x20" }],
  );
  expect(handlerString.code).toBe(`<button className="min-h-11 min-w-11" onClick={() => save('class="x"')}>Go</button>`);
  // 3. Runtime exhibits exposed to Studio carry runnable HTML specimens (never bare CSS/JS fragments)
  const tapExhibit = BUG_MUSEUM.find((e) => e.id === "tap-target")!;
  expect(studioSpecimenFor(tapExhibit)).toContain("<button");
  const focusExhibit = BUG_MUSEUM.find((e) => e.id === "focus-escape")!;
  expect(studioSpecimenFor(focusExhibit)).toBeNull();
  // Wave 9: OKLCH Contrast Pair Solver + COMPUTED_CONTRAST_FAIL live autofix
  const solvedPair = solvePairContrastHex("#8e9a96", "#ffffff", 4.5);
  expect(solvedPair.ok).toBe(true);
  if (solvedPair.ok) {
    expect(solvedPair.aa).toBe(false);
    expect(solvedPair.solvedRatio).toBeGreaterThanOrEqual(4.5);
  }
  const contrastFixed = autofixWithLiveViolations(
    '<section class="p-4"><p id="hint" class="text-gray-400 dark:text-gray-300">Low contrast</p><p class="text-[#185044]">Good</p><span class="text-gray-100">Other</span></section>',
    [{ code: "COMPUTED_CONTRAST_FAIL", selector: "p#hint.muted", measured: "2.1:1" }],
  );
  expect(contrastFixed.code).toContain('id="hint" class="text-ink-primary dark:text-gray-300"');
  expect(contrastFixed.code).toContain('class="text-[#185044]"');
  expect(contrastFixed.code).toContain('class="text-gray-100"');
  // Never round up contrast in [4.495, 4.5) to falsely pass AA, and never double-floor IEEE-754 hundredths (e.g. 4.6 -> 4.59)
  expect(solvePairContrastHex("#757575", "#ffffff", 4.5)).toMatchObject({ ok: true, ratio: 4.6, solvedRatio: 4.6, aa: true });
  expect(solvePairContrastHex("#f19dd8", "#699bb9", 1.51)).toMatchObject({ ok: true, ratio: 1.5 });
  expect(solvePairContrastHex("#7afbe0", "#8f0511", 7.6)).toMatchObject({ ok: true, ratio: 7.6, solvedRatio: 7.6, aaa: true });
  expect(solvePairContrastHex("#767676", "#ffffff", 4.5).ok).toBe(true);
  expect(solvePairContrastHex("#777777", "#ffffff", 4.5)).toMatchObject({ ok: true, aa: false });
  expect(solvePairContrastHex("#185044", "#ffffff", 99)).toMatchObject({ ok: false });
  // Regression tests for Codex PR #18 P2 findings:
  // 1. Unscoped structural selector refuses to clobber multiple <p> elements (including one on bg-black)
  const multiP = autofixWithLiveViolations(
    '<section><p class="text-gray-400">Light</p></section><div class="bg-black"><p class="text-gray-400">Dark</p></div>',
    [{ code: "COMPUTED_CONTRAST_FAIL", selector: "section:nth-child(1) > p:nth-child(1)", measured: "2.5:1" }],
  );
  expect(multiP.liveFixesApplied).toBe(0);
  // 2. Inherited dark ancestor surface chooses text-white instead of dark text-ink-primary
  const darkAncestor = autofixWithLiveViolations(
    '<div class="bg-gray-800"><p id="hint" class="text-gray-500">Hint</p></div>',
    [{ code: "COMPUTED_CONTRAST_FAIL", selector: "#hint", measured: "3.07:1" }],
  );
  expect(darkAncestor.code).toBe('<div class="bg-gray-800"><p id="hint" class="text-white">Hint</p></div>');
  // Wave 10: Unified snippet diff helper (LCS line insertion + CRLF normalization + empty input)
  const diff = buildUnifiedSnippetDiff('<p class="a">Hi</p>', '<p class="b">Hi</p>');
  expect(diff).toContain("--- a/snippet.tsx");
  expect(diff).toContain('-<p class="a">Hi</p>');
  expect(diff).toContain('+<p class="b">Hi</p>');
  expect(buildUnifiedSnippetDiff("a\r\nb", "a\nb")).toBe("");
  const inserted = buildUnifiedSnippetDiff("<div>\n  <input />\n</div>", "<div>\n  <label>Email</label>\n  <input />\n</div>");
  expect(inserted).toContain(" <div>\n+  <label>Email</label>\n   <input />\n </div>");
  expect(buildUnifiedSnippetDiff("", "<p>New</p>")).toBe("--- a/snippet.tsx\n+++ b/snippet.tsx\n@@ -0,0 +1,1 @@\n+<p>New</p>\n");
  // Wave 12: Embeddable Health Badge SVG
  const badgeSvg = buildHealthBadgeSvg({ score: 100, grade: "A+", tone: "success" });
  expect(badgeSvg).toContain("kiku UI");
  expect(badgeSvg).toContain("100/100 A+");

  // Studio 4.2 live autofixes: BROKEN_ARIA_REFERENCE, HORIZONTAL_OVERFLOW / VIEWPORT_CLIPPING, BROKEN_MEDIA (distortion only)
  const fixedRef = autofixWithLiveViolations(
    '<p id="valid-help">Help</p><input id="email" aria-describedby="valid-help missing-help" /><input id="note" aria-describedby="ghost" />',
    [
      { code: "BROKEN_ARIA_REFERENCE", selector: "#email", measured: "aria-describedby=missing-help" },
      { code: "BROKEN_ARIA_REFERENCE", selector: "#note", measured: "aria-describedby=ghost" },
    ],
  );
  expect(fixedRef.code).toBe('<p id="valid-help">Help</p><input id="email" aria-describedby="valid-help" /><input id="note" />');
  const fixedOverflow = autofixWithLiveViolations(
    samples.mobileTapOverflow,
    [
      { code: "TAP_TARGET_TOO_SMALL", selector: "#tiny-close", measured: "24x24" },
      { code: "HORIZONTAL_OVERFLOW", selector: "div:nth-child(1) > div:nth-child(2)", measured: "0…900px" },
    ],
  );
  expect(fixedOverflow.code).toContain('class="min-h-11 min-w-11"');
  expect(fixedOverflow.code).toContain("max-width:100%;box-sizing:border-box");
  const fixedDistort = autofixWithLiveViolations(
    '<img id="hero" src="/a.png" class="w-full h-40 object-fill" alt="Hero" /><img id="broken" src="/404.png" class="w-full" alt="404" />',
    [
      { code: "BROKEN_MEDIA", selector: "#hero", measured: "1.90x distortion" },
      { code: "BROKEN_MEDIA", selector: "#broken", measured: "naturalWidth = 0" },
    ],
  );
  expect(fixedDistort.code).toContain('id="hero" src="/a.png" class="w-full h-40 object-cover"');
  expect(fixedDistort.code).toContain('id="broken" src="/404.png" class="w-full"');
  // Unscoped positional BROKEN_MEDIA with multiple images refuses to rewrite unrelated images; single image still repairs
  const ambiguousMedia = autofixWithLiveViolations(
    '<div><img src="/a.png" class="object-fill" alt="A" /><img src="/b.png" class="object-fill" alt="B" /></div>',
    [{ code: "BROKEN_MEDIA", selector: "div > img:nth-child(1)", measured: "1.90x distortion" }],
  );
  expect(ambiguousMedia.liveFixesApplied).toBe(0);
  expect(ambiguousMedia.code).toContain('src="/b.png" class="object-fill"');
  const singleUnscopedMedia = autofixWithLiveViolations(
    '<div><img src="/a.png" class="object-fill" alt="A" /></div>',
    [{ code: "BROKEN_MEDIA", selector: "div > img:nth-child(1)", measured: "1.90x distortion" }],
  );
  expect(singleUnscopedMedia.code).toContain('src="/a.png" class="object-cover"');
});
