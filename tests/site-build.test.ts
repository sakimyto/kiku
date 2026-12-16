import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { auditContrast, validateThemes } from "../design-system/contrast-pairs.ts";
import reference from "../design-system/kiku.contract.ts";
import { tokens } from "../design-system/tokens.ts";
import { utilities } from "../design-system/build.ts";
import { applyCloudflareHeaders, buildAndVerifySite } from "../site/build.ts";
import { componentIndex } from "../design-system/patterns.ts";
import { BUG_MUSEUM } from "../site/bug-museum-data.ts";
import { componentHash, exhibitHash } from "../site/catalog-links.ts";
import { esc } from "../site/html.ts";
import { KIKU_PACKAGE_NAME, KIKU_VERSION, NPM_PUBLISHED, defaultRunner, installCommand, kikuCommand, kikuLiveCommand } from "../site/install.ts";
import type { SearchIndex } from "../site/search-index.ts";
import * as version from "../src/version.ts";
import { starterFiles } from "../site/content.ts";
import { downloadDir, indexable, LAB, OG_NAMES, ORIGIN, previousDownloadDirs, registry, REPO, routePath, X_PROFILE } from "../site/routes.ts";
import type { KikuOracleReport, RoleRecipe } from "../src/index.ts";

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    return e.isDirectory() ? walk(path) : [path];
  });
}
const clean = (r: KikuOracleReport) => {
  expect(r.partial).toBe(false);
  expect(r.summary).toMatchObject({ passed: true, errorCount: 0, warningCount: 0, skippedComplexBackgroundCount: 0 });
};
const HEX = /#(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})\b/i;

function unmarkedRegistryCommands(html: string) {
  const stack: { tag: string; pending: boolean }[] = [];
  const errors: string[] = [];
  for (const token of html.matchAll(/<\/?([a-z][\w-]*)\b(?:"[^"]*"|'[^']*'|[^'">])*>|[^<]+/gi)) {
    const [fragment, tag] = token;
    if (tag && fragment.startsWith("</")) {
      const i = stack.map(node => node.tag).lastIndexOf(tag);
      if (i >= 0) stack.length = i;
    }
    const pending = tag === "script" || /\sdata-runner-pending(?=[\s=>])/.test(fragment) || stack.some(node => node.pending);
    if (!pending) errors.push(...fragment.match(/(?:npx|pnpm dlx|bunx) @sakimyto\/kiku/g) ?? []);
    if (tag && !fragment.startsWith("</") && !/^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(tag) && !fragment.endsWith("/>"))
      stack.push({ tag, pending });
  }
  return errors;
}

function liveRegistryCommandsMissingPlaywright(text: string) {
  return [...text.matchAll(/\b(?:npx|pnpm dlx|bunx)\b[^\n<"`']*@sakimyto\/kiku[^\n<"`']*\b(?:verify|audit|mcp)\b/g)]
    .map(m => m[0])
    .filter(cmd => !cmd.includes("playwright-core"));
}

test("release examples and both READMEs pin the shipped CLI and action", () => {
  const read = (path: string) => readFileSync(join(import.meta.dir, "..", path), "utf8");
  const { KIKU_PACKAGE_NAME: name, KIKU_VERSION: release } = version;
  for (const path of ["README.md", "README.ja.md", "docs/css-focus.md", "docs/action-review.md"]) {
    const doc = read(path);
    expect(doc, path).toContain(`npm install --ignore-scripts ${name}@${release} playwright-core@`);
    if (path.startsWith("README")) {
      expect(doc.split(/\r?\n/), path).toContain(`- uses: sakimyto/kiku@v${release}`);
      expect(doc).toContain(ORIGIN + routePath("lab", path === "README.ja.md" ? "ja" : "en") + exhibitHash("focus-escape"));
    }
  }
  for (const example of ["nextjs-app", "tailwind-migration-parity", "vite-react"]) {
    const pkg = JSON.parse(read(`examples/${example}/package.json`));
    expect({ ...pkg.dependencies, ...pkg.devDependencies }[name], example).toBe(release);
  }
});

test("browser install metadata matches the CLI and live npm commands include playwright-core", () => {
  expect(KIKU_PACKAGE_NAME).toBe(version.KIKU_PACKAGE_NAME);
  expect(KIKU_VERSION).toBe(version.KIKU_VERSION);
  expect(downloadDir).toBe(`downloads/v${KIKU_VERSION}`);
  expect(previousDownloadDirs).not.toContain(downloadDir as typeof previousDownloadDirs[number]);
  const changelogVersions = [...readFileSync(join(import.meta.dir, "../CHANGELOG.md"), "utf8").matchAll(/^## \[(\d+\.\d+\.\d+)\]/gm)]
    .map(match => match[1]!);
  expect(changelogVersions).toContain(KIKU_VERSION);
  for (const released of changelogVersions) {
    if (released !== KIKU_VERSION) {
      expect(previousDownloadDirs).toContain(`downloads/v${released}` as typeof previousDownloadDirs[number]);
    }
  }
  expect(NPM_PUBLISHED).toBe(true);
  expect(defaultRunner).toBe("npm");
  expect(kikuCommand(defaultRunner, "version")).toBe("npx @sakimyto/kiku version");
  expect(kikuLiveCommand(defaultRunner, "verify http://localhost:3000")).toBe(
    "npx -y -p @sakimyto/kiku -p playwright-core kiku verify http://localhost:3000",
  );
  for (const runner of ["npm", "pnpm", "bun"] as const) {
    expect(installCommand(runner)).toContain("@sakimyto/kiku playwright-core");
  }
  expect(unmarkedRegistryCommands('<p><span data-runner-pending>npx @sakimyto/kiku</span> bunx @sakimyto/kiku</p>'))
    .toEqual(["bunx @sakimyto/kiku"]);
  expect(liveRegistryCommandsMissingPlaywright(
    "npx @sakimyto/kiku verify http://localhost:3000\n"
    + "npx -p @sakimyto/kiku kiku verify http://localhost:3000\n"
    + "pnpm dlx @sakimyto/kiku verify http://localhost:3000\n"
    + "bunx @sakimyto/kiku mcp\n"
    + "npx -y -p @sakimyto/kiku -p playwright-core kiku verify http://localhost:3000",
  )).toEqual([
    "npx @sakimyto/kiku verify",
    "npx -p @sakimyto/kiku kiku verify",
    "pnpm dlx @sakimyto/kiku verify",
    "bunx @sakimyto/kiku mcp",
  ]);
  for (const doc of ["README.md", "README.ja.md", "docs/migration-from-tailwind.md", "site/studio-client.ts", "skills/kiku/SKILL.md", "src/ai-rules.ts"]) {
    expect(liveRegistryCommandsMissingPlaywright(readFileSync(join(import.meta.dir, "..", doc), "utf8"))).toEqual([]);
  }
});

describe("Kiku Reference and bilingual website", () => {
  const tonalAudit = (ink: string, surface: string) => auditContrast({
    ...tokens,
    inks: { ...tokens.inks, primary: { ...tokens.inks.primary, light: ink } },
    surfaces: { ...tokens.surfaces, "container-high": { ...tokens.surfaces["container-high"], light: surface } },
  });

  test("contrast audit rejects identical ink and surface", () => {
    expect(() => tonalAudit("#ffffff", "#ffffff")).toThrow(/Contrast 1: .*"state":"primary on container-high"/);
  });

  test("contrast audit rejects 6.998:1 instead of rounding it into a 7:1 pass", () => {
    expect(() => tonalAudit("#515b5c", "#ffffff")).toThrow(/Contrast 6\.99: .*"minRatio":7/);
  });

  test("contrast audit rejects non-opaque background tokens", () => {
    expect(() => tonalAudit("#000000", "#ffffff80")).toThrow("Expected an opaque color: surfaces.container-high.light");
  });

  test("all eleven recipes have a contrast audit in both themes; missing themes are rejected", () => {
    const rows = auditContrast();
    expect(new Set(rows.map((row) => JSON.stringify(row))).size).toBe(rows.length);
    const roles = Object.keys(reference.roles);
    expect(roles).toHaveLength(11);
    for (const theme of ["light", "dark"] as const) {
      const sub = rows.filter((r) => r.theme === theme);
      expect(sub).toHaveLength(rows.length / 2);
      expect(sub.filter((r) => r.ratio < r.minRatio)).toEqual([]);
      for (const role of roles) expect(sub.some((r) => r.role === role)).toBe(true);
    }
    expect(() => validateThemes({ synthetic: { omitted: { light: "value" } } })).toThrow("synthetic.omitted.dark");
    expect(utilities(['<p class="k-card text-ink-primary">', '<p class="text-ink-primary k-disclosure">']))
      .toEqual(["k-card", "k-disclosure", "text-ink-primary"]);
  });

  test("emits and verifies every localized, special, and distributable artifact", async () => {
    const scratch = join(import.meta.dir, "../.kiku");
    mkdirSync(scratch, { recursive: true });
    const dist = mkdtempSync(join(scratch, "site-test-"));
    try {
      const result = await buildAndVerifySite(dist);
      const read = (path: string) => readFileSync(join(result.distDir, path), "utf8");
      const binary = (path: string) => readFileSync(join(result.distDir, path));
      expect(result.kikuCssBytes).toBeGreaterThan(500);
      expect(result.demoReport.partial).toBe(false);
      expect(result.demoReport.summary.errorCount).toBeGreaterThanOrEqual(4);
      const codes = result.demoReport.violations.map((v) => v.code);
      for (const id of ["VIEWPORT_CLIPPING", "COMPUTED_CONTRAST_FAIL", "FOCUS_TRAP_ESCAPE"])
        expect(codes).toContain(id as typeof codes[number]);
      expect(JSON.parse(read("report/check.json"))).toMatchObject({ errors: 0, files: registry.length - 1 });
      expect(result.siteReport.summary).toMatchObject({ passed: true, routesChecked: 18, totalErrors: 0, totalWarnings: 0 });
      expect(result.siteReport.partial).toBe(false);
      expect(result.staticErrors).toBe(0);
      expect(result.checks).toHaveLength(38);
      for (const theme of ["light", "dark"] as const)
        expect(result.checks.filter(check => check.theme === theme).map(check => check.path))
          .toEqual([...indexable.map(route => route.path), "/" + downloadDir + "/patterns.html"]);
      for (const check of result.checks) {
        clean(check.report);
        if (check.path.includes("design-system") || check.path.endsWith("patterns.html"))
          expect(check.report.summary.widgetsDiscovered).toBeGreaterThanOrEqual(4);
      }
      const prodHtml = walk(result.distDir).filter((p) => p.endsWith(".html")).map((p) => relative(result.distDir, p)).sort();
      expect(prodHtml).toEqual(registry.map((r) => r.file).sort());
      const packageJson = JSON.parse(readFileSync(join(import.meta.dir, "../package.json"), "utf8"));
      expect(Object.keys(packageJson.exports)).toEqual([".", "./ui", "./vite", "./oracle", "./package.json"]);
      for (const dep of [...Object.keys(packageJson.dependencies), ...Object.keys(packageJson.devDependencies)])
        expect(dep).not.toContain("tailwindcss");
      expect(read("site.css")).not.toMatch(HEX);
      for (const stylesheet of ["site.css", "kiku.css", `${downloadDir}/kiku.css`])
        expect(read(stylesheet)).not.toMatch(/tailwindcss|@tailwind\b|@apply\b/i);
      const css = read("kiku.css");
      expect(css).toContain("--kiku-surface-canvas:");
      for (const [, name] of read("site.css").matchAll(/var\((--(?:kiku|ds)-[\w-]+)\)/g))
        expect(css).toContain(`${name}:`);
      for (const route of indexable) {
        const r = result.siteReport.routes.find((r) => r.route === route.path)!;
        clean(r.report);
        if (route.page === "home" || route.page === "reference")
          expect(r.report.summary.widgetsDiscovered).toBeGreaterThanOrEqual(route.page === "home" ? 3 : 4);
        const html = read(route.file);
        expect(html.split('src="/analytics.js"')).toHaveLength(2);
        expect(html).not.toMatch(/規矩|菊|コンパス × 曲尺|Compass · Square/);
        expect(read(route.markdown.slice(1))).not.toMatch(/規矩|菊/);
        expect(html.match(/<dialog id="site-search"/g)).toHaveLength(1);
        expect(html.match(/<script src="\/search\.js" defer><\/script>/g)).toHaveLength(1);
        const headHtml = /<head>([\s\S]*?)<\/head>/i.exec(html)?.[1] ?? "";
        expect(headHtml).toContain('matchMedia("(prefers-color-scheme: dark)")');
        expect(headHtml).not.toMatch(/<script(?![^>]*(?:\bdefer\b|\basync\b|\btype=["']?module\b))[^>]*\bsrc=/i);
        expect(html.match(/id="site-search-p-\d+"/g)).toHaveLength(9);
        const tools = /<div class="header-tools">([\s\S]*?)<\/div>/.exec(html)![1]!;
        expect(tools.match(/<button[^>]*data-search-trigger[^>]*>/)?.[0]).toContain("k-button--variant-ghost");
        if (!NPM_PUBLISHED) expect(unmarkedRegistryCommands(html)).toEqual([]);
        expect(liveRegistryCommandsMissingPlaywright(html)).toEqual([]);
        if (route.page === "reference") {
          expect(html.indexOf('id="patterns"')).toBeGreaterThan(-1);
          expect(html.indexOf('id="patterns"')).toBeLessThan(html.indexOf("<details"));
          expect(html.match(/data-inspect-id="buttons"/g)).toHaveLength(1);
          expect(html.match(/data-sidebar-id="buttons"/g)).toHaveLength(1);
        }
        const nav = /<nav class="nav-scroll"[^>]*>([\s\S]*?)<\/nav>/.exec(html)![1]!;
        expect(nav).not.toContain("data-search-trigger");
        expect([...nav.matchAll(/href="([^"]+)"/g)].map(match => match[1]))
          .toEqual((["studio", "lab", "reference", "docs"] as const).map(page => routePath(page, route.lang)));
        const footer = /<footer class="site-footer">([\s\S]*?)<\/footer>/.exec(html)![1]!;
        expect([...footer.matchAll(/href="([^"]+)"/g)].map(match => match[1])).toEqual([
          ...(["studio", "lab", "reference", "docs", "case", "report", "invariants", "faq"] as const)
            .map(page => routePath(page, route.lang)),
          REPO,
          X_PROFILE,
          route.lang === "ja" ? LAB : "https://sakimyto.com/en/lab/kiku",
          route.markdown,
          "/llms.txt",
        ]);
        expect([...footer.matchAll(/href="([^"]+)" aria-current="page"/g)].map(match => match[1]))
          .toEqual(route.page === "home" ? [] : [route.path]);
        for (const page of ["studio", "lab"]) {
          expect(html.includes(`<script src="/${page}.js" defer></script>`)).toBe(route.page === page);
        }
        expect(html.includes('<script src="/catalog.js" defer></script>')).toBe(route.page === "reference");
        expect(html).toContain(`<html lang="${route.lang}">`);
        expect(html).toContain(`<link rel="canonical" href="${ORIGIN}${route.path}" />`);
        expect(html).toContain(`<link rel="alternate" type="text/markdown" href="${ORIGIN}${route.markdown}" />`);
        expect(read(route.markdown.slice(1))).toContain(`Source: ${ORIGIN}${route.path}`);
        expect(html).not.toMatch(/<[a-z][^<>]*\s(?:style|data-kiku-ignore|data-allow-overflow)(?:\s*=|[\s>])/i);
        expect(html).not.toMatch(/hero-centered|hero-pill|accent-text/);
        expect(html).not.toMatch(HEX);
        expect(html).toContain(LAB);
        for (const [lang, path] of Object.entries(route.alternates)) {
          expect(html).toContain(`<link rel="alternate" hreflang="${lang}" href="${ORIGIN}${path}" />`);
          expect(indexable.some((r) => r.path === path && r.alternates[route.lang] === route.path)).toBe(true);
        }
        expect(html).toContain(`<meta property="og:image" content="${ORIGIN}${route.image}" />`);
        expect(html).toContain(`<meta name="twitter:image" content="${ORIGIN}${route.image}" />`);
        const ld = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/.exec(html)![1]!);
        expect(ld["@context"]).toBe("https://schema.org");
        const nodes = Object.fromEntries(ld["@graph"].map((n: Record<string, unknown>) => [n["@type"], n]));
        expect(nodes.Person).toMatchObject({ "@type": "Person", "@id": "https://sakimyto.com/#person", name: "sakimyto", url: "https://sakimyto.com/" });
        expect(nodes.Person.isPartOf).toBeUndefined();
        expect(nodes.Person.sameAs).toBeUndefined();
        expect(nodes.WebSite).toMatchObject({ "@id": `${ORIGIN}/#website`, isPartOf: LAB });
        if (route.page === "home") {
          const description = route.lang === "ja"
            ? "kiku はキーボード操作を実ブラウザで検査する CLI・MCP サーバーです。テストコードを書かずに、Tab でモーダルの外へ移るフォーカスや固定バーに隠れるボタンを検出します。"
            : "kiku is a CLI and MCP server for keyboard accessibility testing in a real browser. Catch Tab escaping a modal or focus hidden under a toolbar without writing tests.";
          expect(nodes.SoftwareApplication.description).toBe(description);
          expect(html).toContain(`<meta name="description" content="${description}"`);
          expect(html).toContain(`<meta name="twitter:description" content="${description}"`);
          expect(read("llms.txt")).toContain(description);
          expect(html).not.toContain("ec781648");
          for (const type of ["SoftwareApplication", "SoftwareSourceCode", "WebSite", "Person"]) expect(nodes[type]).toBeDefined();
          expect(nodes.SoftwareApplication).toMatchObject({
            creator: { "@type": "Person", "@id": "https://sakimyto.com/#person" },
            isPartOf: LAB,
            identifier: KIKU_PACKAGE_NAME,
            sameAs: [LAB, REPO, `https://www.npmjs.com/package/${KIKU_PACKAGE_NAME}`],
          });
          expect(nodes.SoftwareSourceCode).toMatchObject({
            codeRepository: REPO,
            creator: { "@type": "Person", "@id": "https://sakimyto.com/#person" },
          });
        } else {
          expect(nodes.TechArticle).toMatchObject({
            url: ORIGIN + route.path,
            inLanguage: route.lang,
            creator: { "@type": "Person", "@id": "https://sakimyto.com/#person" },
          });
          expect(nodes.BreadcrumbList.itemListElement).toHaveLength(2);
          if (route.page === "faq") {
            const answers = nodes.FAQPage.mainEntity.map((q: { acceptedAnswer: { text: string } }) => q.acceptedAnswer.text);
            expect(answers.length).toBeGreaterThan(0);
            for (const term of ["FOCUS_TRAP_ESCAPE", "kiku_verify", "partial"]) {
              const answer = answers.find((a: string) => a.includes(term));
              expect(answer).toBeDefined();
              expect(html.split("<body>")[1]).toContain(esc(answer));
              expect(read(route.markdown.slice(1))).toContain(answer);
            }
          }
        }
      }
      for (const lang of ["en", "ja"] as const) {
        const search: SearchIndex = JSON.parse(read(`data/search-${lang}.json`));
        const labPath = routePath("lab", lang);
        const lab = read(labPath.slice(1) + "index.html");
        const markdown = read(labPath.slice(1) + "index.md");
        for (const example of BUG_MUSEUM) {
          expect(markdown).toContain(`[${example.title[lang]}](${ORIGIN}${labPath}${exhibitHash(example.id)})`);
          if (example.diagnosticCode) expect(markdown).toContain(example.diagnosticCode);
          else expect(markdown).not.toContain(example.code);
          for (const text of [example.whyMissed[lang], example.measuredBefore[lang], example.measuredAfter[lang]]) {
            expect(lab).toContain(esc(text));
            expect(markdown).toContain(text);
          }
        }
        expect(read("llms.txt")).toContain(ORIGIN + labPath + exhibitHash("focus-escape"));
        const docs = read(routePath("docs", lang).slice(1) + "index.html");
        expect(docs).toContain("npx kiku demo");
        expect(read(routePath("docs", lang).slice(1) + "index.md")).toContain("npx kiku demo");
        const steps = [...docs.matchAll(/<section id="([^"]+)" class="docs-step/g)].map(match => match[1]!);
        expect(steps).toHaveLength(10);
        for (const id of steps) {
          expect(id).toMatch(/^docs-/);
          const toc = /<aside class="docs-toc[^"]*">([\s\S]*?)<\/aside>/.exec(docs)![1]!;
          expect(toc).toContain(`href="#${id}"`);
        }
        expect(search).toMatchObject({ v: 1, lang });
        const routes = new Set(indexable.filter(route => route.lang === lang).map(route => route.path));
        expect(new Set(search.items.map(item => item[3])).size).toBe(search.items.length);
        const expected = {
          page: [...routes],
          docs: steps.map(id => routePath("docs", lang) + "#" + id),
          component: componentIndex.map(c => routePath("reference", lang) + componentHash(c.id)),
          bug: BUG_MUSEUM.map(b => routePath("lab", lang) + exhibitHash(b.id)),
        };
        for (const group of ["page", "docs", "component", "bug"] as const)
          expect(search.items.filter(item => item[0] === group).map(item => item[3])).toEqual(expected[group]);
      }
      for (const path of ["404.html", "demo-broken.html", "report/audit.html", `${downloadDir}/patterns.html`])
        expect(read(path)).not.toMatch(/src="\/(?:search|analytics)\.js"/);
      for (const asset of ["analytics.js", "search.js", "studio.js", "lab.js", "catalog.js", "kiku-auditor.js", "kiku-auditor.bookmarklet.txt"]) {
        expect(read(asset).length).toBeGreaterThan(100);
        expect(read(asset)).not.toMatch(/(?:from|import|require)\s*[(]?["']node:/);
      }
      for (const name of OG_NAMES) {
        const png = binary(`og/${name}.png`);
        expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
        expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
      }
      const brandSource = readFileSync(join(import.meta.dir, "../assets/kiku-mark.svg"), "utf8").trim();
      const brandInner = /^<svg[^>]*viewBox="0 0 64 64"[^>]*>([\s\S]*)<\/svg>$/.exec(brandSource)?.[1];
      expect(brandInner).toBeTruthy();
      expect(brandSource).not.toMatch(/<mask\b|\bid\s*=/i);
      expect(read("logo.svg").trim()).toBe(brandSource);
      const verifiedBadge = read("badge/verified.svg");
      expect(verifiedBadge).toContain("0 UI state bugs");
      expect(read("_headers")).toContain("/badge/*\n  Access-Control-Allow-Origin: *");
      expect(read("index.html")).toContain('class="compare-grid home-compare"');
      expect(read("ja/index.html")).toContain('class="compare-grid home-compare"');
      expect(read("index.html")).not.toContain('id="sponsors"');
      expect(read("ja/index.html")).not.toContain('id="sponsors"');
      const favicon = read("favicon.svg");
      expect(favicon).toContain(brandInner!);
      expect(favicon).toContain("prefers-color-scheme:dark");
      expect(read("index.html")).toContain(brandInner!);
      const sitemap = read("sitemap.xml");
      expect([...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1])).toEqual(indexable.map((r) => ORIGIN + r.path));
      expect(sitemap).not.toMatch(/404|demo-broken|patterns.html|audit.html/);
      expect(sitemap.match(/<lastmod>\d{4}-\d\d-\d\d<\/lastmod>/g)).toHaveLength(indexable.length);
      expect(sitemap.match(/<xhtml:link rel="alternate"/g)).toHaveLength(indexable.length * 3);
      for (const path of ["404.html", "demo-broken.html"]) expect(read(path)).toContain('content="noindex, nofollow"');
      expect(read("llms.txt")).toBe(read(".well-known/llms.txt"));
      for (const term of [KIKU_PACKAGE_NAME, REPO, "kiku_verify", "FOCUS_TRAP_ESCAPE", "partial"]) {
        expect(read("llms.txt")).toContain(term);
        expect(read("llms-full.txt")).toContain(term);
      }
      expect(read("llms-full.txt")).toContain(`${ORIGIN}/data/benchmarks.json`);
      expect(read("_headers")).toContain("X-Robots-Tag: noindex, nofollow");
      expect(read("_headers")).toContain(`/${downloadDir}/kiku.contract.ts\n  ! Content-Type\n  Content-Type: text/plain; charset=utf-8`);
      const headers = read("_headers");
      for (const line of headers.split(/\r?\n/)) {
        expect(line.length).toBeLessThan(2000);
      }
      const rootRule = /^\/\*\n([\s\S]*?)(?=^\/)/m.exec(headers);
      expect(rootRule).toBeTruthy();
      for (const header of [
        "Strict-Transport-Security: max-age=31536000; includeSubDomains",
        "X-Content-Type-Options: nosniff",
        "X-Frame-Options: DENY",
        "Referrer-Policy: strict-origin-when-cross-origin",
        "Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), bluetooth=(), display-capture=(), serial=(), hid=()",
      ]) expect(rootRule![1]).toContain(header);
      expect(rootRule![1]).not.toContain("preload");
      const csp = /Content-Security-Policy: ([^\n]+)/.exec(rootRule![1]!)![1]!;
      const cspDirectives = Object.fromEntries(
        csp.split(";").map((part) => {
          const [name, ...values] = part.trim().split(/\s+/);
          return [name!, values];
        }),
      );
      expect(cspDirectives["object-src"]).toEqual(["'none'"]);
      expect(cspDirectives["base-uri"]).toEqual(["'self'"]);
      expect(cspDirectives["frame-ancestors"]).toEqual(["'none'"]);
      expect(cspDirectives["script-src"]).toContain("'self'");
      expect(cspDirectives["script-src"]).toContain(ORIGIN);
      expect(cspDirectives["script-src"]).toContain("https://www.googletagmanager.com");
      expect(cspDirectives["script-src"]!.some((token) => token.startsWith("'sha256-"))).toBe(true);
      expect(cspDirectives["script-src"]).not.toContain("'unsafe-inline'");
      expect(cspDirectives["script-src"]).not.toContain("'unsafe-eval'");
      expect(cspDirectives["img-src"]).toContain("https://*.google-analytics.com");
      expect(cspDirectives["img-src"]).toContain("https://*.googletagmanager.com");
      expect(cspDirectives["connect-src"]).toContain("'self'");
      expect(cspDirectives["connect-src"]).toContain("https:");
      expect(cspDirectives["connect-src"]).not.toContain("http:");
      expect(csp.split(/[;\s]+/)).not.toContain("*");
      expect(headers).toContain("/kiku-auditor.js\n  Access-Control-Allow-Origin: *");
      expect(headers).toContain(
        "/demo-broken*\n  ! X-Frame-Options\n  X-Frame-Options: SAMEORIGIN\n  ! Content-Security-Policy\n  Content-Security-Policy:",
      );
      const rootApplied = applyCloudflareHeaders(headers, "/", ORIGIN, { "content-type": "text/html" });
      expect(rootApplied["X-Frame-Options"]).toBe("DENY");
      expect(rootApplied["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
      const demoApplied = applyCloudflareHeaders(headers, "/demo-broken.html", ORIGIN, { "content-type": "text/html" });
      expect(demoApplied["X-Frame-Options"]).toBe("SAMEORIGIN");
      expect(demoApplied["Content-Security-Policy"]).toContain("frame-ancestors 'self'");
      expect(demoApplied["Content-Security-Policy"]).not.toContain("frame-ancestors 'none'");
      expect(demoApplied["X-Robots-Tag"]).toBe("noindex, nofollow");
      const redirects = read("_redirects");
      for (const dir of [downloadDir, ...previousDownloadDirs]) {
        for (const suffix of ["", "/"]) {
          expect(redirects.split("\n")).toContain(`/${dir}${suffix} /${downloadDir}/patterns.html 301`);
        }
      }
      for (const oldDir of previousDownloadDirs) {
        expect(redirects).toContain(`/${oldDir} /${downloadDir}/patterns.html 301`);
        expect(redirects).toContain(`/${oldDir}/* /${downloadDir}/:splat 301`);
      }
      for (const builtAsset of [`${downloadDir}/patterns.html`, "data/components.json", "lab.js", "catalog.js", "studio.js"]) {
        expect(liveRegistryCommandsMissingPlaywright(read(builtAsset))).toEqual([]);
      }
      const verify = read("report/verify.json");
      const report = JSON.parse(verify);
      expect(report.baseUrl).toBe(ORIGIN);
      expect(report.viewports).toEqual(["375x812", "1280x800"]);
      expect(report.followup).toEqual(result.checks);
      expect(report.timeoutBudgetMs).toBe(30000);
      expect(verify + read("report/audit.html")).not.toMatch(/https?:\/\/127\.0\.0\.1/);
      const data = JSON.parse(read("data/invariants.json"));
      expect(data.totals.rows).toBe(data.totals.proved + data.totals.tested + data.totals.counterexample);
      expect(data.totals.rows).toBe(data.areas.reduce((n: number, a: { entries: unknown[] }) => n + a.entries.length, 0));
      const starterContract = read(`${downloadDir}/kiku.contract.ts`);
      expect(starterContract).toContain('from "@sakimyto/kiku"');
      expect(starterContract).not.toMatch(/from\s+["']\.\.?\//);
      const starterCss = read(`${downloadDir}/kiku.css`);
      const recipes: Readonly<Record<string, RoleRecipe>> = reference.roles;
      for (const [name, recipe] of Object.entries(recipes)) {
        expect(starterCss).toContain(`.k-${name} `);
        const variants = recipe.variants ?? {};
        for (const [axis, values] of Object.entries(variants))
          for (const value of Object.keys(values)) expect(starterCss).toContain(`.k-${name}--${axis}-${value} `);
      }
      const source = `${downloadDir}/patterns.html.txt`;
      expect(read("_headers")).toContain(`/${source}\n  ! X-Content-Type-Options\n  Content-Disposition: attachment; filename="patterns.html"\n  X-Content-Type-Options: nosniff`);
      const sourceApplied = applyCloudflareHeaders(headers, `/${source}`, ORIGIN, { "content-type": "text/plain" });
      expect(sourceApplied["X-Content-Type-Options"]).toBe("nosniff");
      expect(binary(source)).toEqual(binary(`${downloadDir}/patterns.html`));
      for (const prefix of ["", "ja/"]) {
        const html = read(`${prefix}design-system/index.html`);
        const md = read(`${prefix}design-system/index.md`);
        expect(html).toContain(`href="/${downloadDir}/patterns.html"`);
        for (const file of starterFiles) {
          const path = file === "patterns.html" ? source : `${downloadDir}/${file}`;
          expect(html).toContain(`href="/${path}" download="${file}"`);
          expect(md).toContain(`[${file}](${ORIGIN}/${path})`);
        }
      }
      const sums = read(`${downloadDir}/sha256sums.txt`);
      for (const name of starterFiles.filter((f) => f !== "sha256sums.txt"))
        expect(sums).toContain(`${createHash("sha256").update(binary(`${downloadDir}/${name}`)).digest("hex")}  ${name}\n`);
    } finally { rmSync(dist, { recursive: true, force: true }); }
  // This outer harness deadline includes 18 routes, 38 light/dark probes and OGP rendering.
  // Keep the assertions and the 30s individual oracle budget unchanged. CI run 48689504270
  // exhausted the old 120s aggregate deadline before completing the build.
  }, 240_000);
});
