import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import type { Browser } from "playwright-core";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import {
  KIKU_PACKAGE_NAME, KIKU_VERSION, parseContractBoundary, runStaticCheck,
  type KikuOracleReport, type MultiRouteVerifyReport,
} from "../src/index.ts";
import { KikuOracleEngine } from "../src/oracle-entry.ts";
import { referenceCss, starterArtifacts, utilities } from "../design-system/build.ts";
import { auditContrast } from "../design-system/contrast-pairs.ts";
import { tokens } from "../design-system/tokens.ts";
import { button, componentIndex, table } from "../design-system/patterns.ts";
import { verifyReferenceKeyboard } from "./keyboard.ts";
import { verifyPageLayout } from "./page-layout.ts";
import { verifyStudioLayout } from "./studio-layout.ts";
import { verifyStudioJourneys } from "./studio-journey.ts";
import { buildBrokenDemoHtml, brokenDemoScript } from "./negative-demo.ts";
import { exhibitScripts } from "./bug-museum-data.ts";
import { exhibitHash } from "./catalog-links.ts";
import { content, renderBody, renderMarkdown, starterDownload, type Content, type Evidence } from "./content.ts";
import { esc } from "./html.ts";
import { buildSearchIndex, type SearchIndex } from "./search-index.ts";
import { kikuFlowerSvg } from "./content.ts";
import { benchmarks, caseData, invariantData } from "./data.ts";
import { downloadDir, headerPages, indexable, label, LAB, locales, OG_NAMES, ORIGIN, previousDownloadDirs, registry, REPO, routePath, X_PROFILE, type PageId, type Route } from "./routes.ts";

const site = import.meta.dir;
const root = resolve(site, "..");
const defaultDist = join(site, "dist");
const viewports = ["375x812", "1280x800"] as const;
const person = "https://sakimyto.com/#person";
const npmUrl = `https://www.npmjs.com/package/${KIKU_PACKAGE_NAME}`;
const noRawHex = /#(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})\b/i;
const brandMarkSvg = readFileSync(join(root, "assets", "kiku-mark.svg"), "utf8").trim();
const brandMarkInner = /^<svg[^>]*viewBox="0 0 64 64"[^>]*>([\s\S]*)<\/svg>$/.exec(brandMarkSvg)?.[1];
if (!brandMarkInner || noRawHex.test(brandMarkInner) || /<mask\b|\bid\s*=/i.test(brandMarkInner))
  throw new Error("assets/kiku-mark.svg must be a single-color, zero-mask, id-free 64x64 SVG");
const brandMark = (cls = "brand-mark") =>
  `<svg class="${cls}" viewBox="0 0 64 64" fill="none" aria-hidden="true">${brandMarkInner}</svg>`;
const navIcons: Record<"studio" | "lab" | "reference" | "docs", string> = {
  studio: '<svg class="rail-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="4" width="18" height="14" rx="2"/><path d="m9 10 2 2 4-4"/><path d="M8 21h8"/></svg>',
  lab: '<svg class="rail-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="4" width="8" height="16" rx="2"/><rect x="13" y="4" width="8" height="16" rx="2"/></svg>',
  reference: '<svg class="rail-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="8" cy="8" r="3.5"/><rect x="13.5" y="4.5" width="6.5" height="6.5" rx="1.5"/><rect x="4.5" y="13.5" width="6.5" height="6.5" rx="1.5"/><path d="m17 13 3.5 7h-7z"/></svg>',
  docs: '<svg class="rail-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5a2.5 2.5 0 0 0-2.5 2.5Z"/><path d="M8 7h8"/><path d="M8 11h6"/></svg>',
};
const socialIcons = {
  github: '<svg class="social-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.41-2.7 5.38-5.26 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z"/></svg>',
  x: '<svg class="social-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.24 2.25h3.31l-7.23 8.26 8.5 11.24h-6.66l-5.21-6.82-5.97 6.82H1.67l7.73-8.84L1.25 2.25h6.83l4.71 6.23Zm-1.16 17.52h1.83L7.08 4.13H5.12Z"/></svg>',
} as const;
const themeIcons = '<svg class="theme-icon" data-theme-icon="moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M20.9 13.35A9 9 0 0 1 10.65 3.1a9 9 0 1 0 10.25 10.25Z"/></svg><svg class="theme-icon" data-theme-icon="sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42m0-14.14-1.42 1.42m-11.3 11.3-1.42 1.42"/></svg>';
const inlineThemeInit = readFileSync(join(root, "design-system", "starter", "theme.js"), "utf8")
  .replace(/^\/\/[^\n]*\n/, "")
  .trim()
  .replace(/<\/script/gi, "<\\/script");
const cspHash = (source: string) => `'sha256-${createHash("sha256").update(source).digest("base64")}'`;
// Every inline <script> shipped on a page or inherited into a sandboxed srcdoc
// preview is allowed by hash so script-src never needs 'unsafe-inline'.
const inlineScriptHashes = [
  `(()=>{${inlineThemeInit}})();`,
  brokenDemoScript,
  ...exhibitScripts,
].map(cspHash);
// ${origin} covers subresources loaded inside sandboxed opaque-origin srcdoc
// frames, where 'self' resolves to the opaque origin rather than the site.
// Static Cloudflare Pages has no per-request nonces, so script-src stays
// hash-only and deliberately omits 'unsafe-inline' (edge JS-detection loaders
// that inject per-request ray IDs will be refused if enabled on the zone).
const contentSecurityPolicy = (origin: string, frameAncestors: "'none'" | "'self'" = "'none'") => [
  "default-src 'self'",
  `script-src 'self' ${origin} https://www.googletagmanager.com ${inlineScriptHashes.join(" ")}`,
  `style-src 'self' ${origin} 'unsafe-inline'`,
  `img-src 'self' ${origin} data: https://*.google-analytics.com https://*.googletagmanager.com`,
  `font-src 'self' ${origin}`,
  "connect-src 'self' https:",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  `frame-ancestors ${frameAncestors}`,
].join("; ");

export function applyCloudflareHeaders(
  rulesText: string,
  pathname: string,
  originReplacement: string,
  baseHeaders: Record<string, string> = {},
): Record<string, string> {
  const result = new Map<string, [string, string]>();
  for (const [key, value] of Object.entries(baseHeaders)) {
    result.set(key.toLowerCase(), [key, value]);
  }
  let matched = false;
  for (const rawLine of rulesText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (!/^\s/.test(rawLine)) {
      const regexSource = "^" + trimmed.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*") + "$";
      matched = new RegExp(regexSource).test(pathname);
      continue;
    }
    if (!matched) continue;
    if (trimmed.startsWith("!")) {
      const target = trimmed.slice(1).trim().toLowerCase();
      if (target) result.delete(target);
      continue;
    }
    const colon = trimmed.indexOf(":");
    if (colon <= 0) continue;
    const name = trimmed.slice(0, colon).trim();
    const lower = name.toLowerCase();
    let value = trimmed.slice(colon + 1).trim();
    if (lower === "content-security-policy") {
      value = value.replaceAll(ORIGIN, originReplacement);
    }
    const existing = result.get(lower);
    result.set(lower, existing ? [existing[0], `${existing[1]}, ${value}`] : [name, value]);
  }
  return Object.fromEntries(result.values());
}
const head = `<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<link rel="icon" href="/favicon.svg" type="image/svg+xml" />
<link rel="preload" href="/fonts/roboto-flex-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin />
<link rel="stylesheet" href="/fonts.css" />
<link rel="stylesheet" href="/kiku.css" />
<link rel="stylesheet" href="/site.css" />
<script>(()=>{${inlineThemeInit}})();</script>
<script src="/patterns.js" defer></script>`;
const noindex = '<meta name="robots" content="noindex, nofollow" />';
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const filesIn = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const path = join(dir, entry.name);
  return entry.isDirectory() ? filesIn(path) : [path];
});
const printHtml = (body: string, title: string, extra = "") =>
  `<!doctype html><html lang="en"><head>${head}${noindex}<title>${title}</title></head><body><main class="shell site-main stack">${body}</main>${extra}</body></html>\n`;

function graph(route: Route, value: Content, date: string) {
  const url = ORIGIN + route.path;
  const creator = { "@type": "Person", "@id": person, name: "sakimyto", url: "https://sakimyto.com/" };
  const website = { "@id": `${ORIGIN}/#website` };
  const websiteNode = {
    "@type": "WebSite",
    ...website,
    url: ORIGIN + "/",
    name: "kiku",
    inLanguage: ["en", "ja"],
    isPartOf: LAB,
    creator,
    publisher: { "@id": person },
  };
  const build = route.page === "home" ? [
    websiteNode,
    { "@type": "SoftwareApplication", "@id": `${ORIGIN}/#application`, name: "kiku", url: ORIGIN + "/",
      softwareVersion: KIKU_VERSION, applicationCategory: "DeveloperApplication", operatingSystem: "Cross-platform",
      identifier: KIKU_PACKAGE_NAME, creator, author: creator, isPartOf: LAB, sameAs: [LAB, REPO, npmUrl],
      description: value.description, isAccessibleForFree: true },
    { "@type": "SoftwareSourceCode", "@id": `${ORIGIN}/#source`, name: "kiku source code", url: REPO, codeRepository: REPO,
      programmingLanguage: "TypeScript", license: `${REPO}/blob/main/LICENSE`, version: KIKU_VERSION, creator, author: creator,
      targetProduct: { "@id": `${ORIGIN}/#application` } },
    creator,
  ] : [
    websiteNode,
    creator,
    { "@type": "TechArticle", "@id": url + "#article", headline: value.title, description: value.description,
      url, inLanguage: route.lang, dateModified: date, creator, author: creator, isPartOf: website, image: ORIGIN + route.image },
    { "@type": "BreadcrumbList", "@id": url + "#breadcrumb", itemListElement: [
      { "@type": "ListItem", position: 1, name: label("home", route.lang), item: ORIGIN + routePath("home", route.lang) },
      { "@type": "ListItem", position: 2, name: label(route.page, route.lang), item: url },
    ] },
    ...(value.faq ? [{ "@type": "FAQPage", "@id": url + "#faq", inLanguage: route.lang, url,
      mainEntity: value.faq.map(([name, text]) => ({ "@type": "Question", name, acceptedAnswer: { "@type": "Answer", text } })) }] : []),
  ];
  return { "@context": "https://schema.org", "@graph": build };
}

function searchDialog({ items, lang }: SearchIndex) {
  const t = (en: string, ja: string) => lang === "ja" ? ja : en;
  const pages = items.filter(item => item[0] === "page");
  return `<dialog id="site-search" class="k-dialog open:block search-dialog" aria-labelledby="site-search-title">
  <div class="search-head"><h2 id="site-search-title" class="search-title">${t("Search kiku", "kiku 内を検索")}</h2>
  <form method="dialog"><button type="submit" class="${button("ghost", "sm")}">${t("Close", "閉じる")} <kbd class="kbd" aria-hidden="true">Esc</kbd></button></form></div>
  <div class="search-field" data-search-field hidden><label for="site-search-input">${t("Search pages, components and bugs", "ページ、コンポーネント、バグを検索")}</label>
  <input id="site-search-input" type="search" role="combobox" aria-expanded="false" aria-controls="site-search-list" aria-autocomplete="list" autocomplete="off" spellcheck="false" autofocus class="k-input focus-visible:outline-2 disabled:border-dashed invalid:border-border-danger" placeholder="${t("Dialog, focus trap, verify…", "ダイアログ、フォーカス、verify…")}"></div>
  <div id="site-search-list" class="search-results" role="listbox" aria-label="${t("Results", "検索結果")}" hidden>
  <div role="group" aria-labelledby="site-search-g-page"><div id="site-search-g-page" class="search-group-label mono-meta">${t("Pages", "ページ")}</div>
  ${pages.map(([, title, hint, href, keywords], i) => `<div role="option" id="site-search-p-${i}" aria-selected="false" data-href="${href}" data-keywords="${esc(keywords)}"><span class="search-opt-title">${esc(title)}</span><span class="search-opt-meta mono-meta">${esc(hint)}</span></div>`).join("")}</div></div>
  <p class="search-status mono-meta" aria-live="polite" data-search-status></p>
  <nav class="search-quick" aria-label="${t("Pages", "ページ")}"><ul role="list">${pages.map(([, title, , href]) => `<li><a class="k-nav-link" href="${href}">${esc(title)}</a></li>`).join("")}</ul></nav>
  <p class="search-hints mono-meta" aria-hidden="true">${t("↑↓ Navigate · Enter Open · Esc Close", "↑↓ 移動 · Enter 開く · Esc 閉じる")}</p></dialog>`;
}

function layout(route: Route, value: Content, date: string, searchIndex: SearchIndex): string {
  const ja = route.lang === "ja";
  const url = ORIGIN + route.path;
  const image = ORIGIN + route.image;
  const title = esc(value.title) + " — kiku";
  const evidencePages = ["case", "report", "invariants", "faq"] as const;
  const footerPageLink = (page: PageId) =>
    `<a class="k-nav-link" href="${routePath(page, route.lang)}"${page === route.page ? ' aria-current="page"' : ""}>${label(page, route.lang)}</a>`;
  const footerColumn = (title: string, links: readonly string[]) =>
    `<div class="footer-col"><p class="footer-col-title mono-meta">${esc(title)}</p>
    <ul class="footer-links" role="list">${links.map(link => `<li>${link}</li>`).join("\n")}</ul></div>`;
  return `<!doctype html>
<html lang="${route.lang}">
<head>
${head}
<script src="/search.js" defer></script>
<script src="/analytics.js" defer></script>
${route.page === "studio" || route.page === "lab" ? `<script src="/${route.page}.js" defer></script>` : route.page === "reference" ? `<script src="/catalog.js" defer></script>` : ""}
<title>${title}</title>
<meta name="description" content="${esc(value.description)}" />
<link rel="canonical" href="${url}" />
${Object.entries(route.alternates).map(([lang, path]) => `<link rel="alternate" hreflang="${lang}" href="${ORIGIN}${path}" />`).join("\n")}
<link rel="alternate" type="text/markdown" href="${ORIGIN}${route.markdown}" />
<meta property="og:site_name" content="kiku" />
<meta property="og:type" content="${route.page === "home" ? "website" : "article"}" />
<meta property="og:title" content="${title}" />
<meta property="og:description" content="${esc(value.description)}" />
<meta property="og:locale" content="${ja ? "ja_JP" : "en_US"}" />
<meta property="og:locale:alternate" content="${ja ? "en_US" : "ja_JP"}" />
<meta property="og:url" content="${url}" />
<meta property="og:image" content="${image}" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta property="og:image:alt" content="kiku" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${title}" />
<meta name="twitter:description" content="${esc(value.description)}" />
<meta name="twitter:image" content="${image}" />
<script type="application/ld+json">${JSON.stringify(graph(route, value, date)).replaceAll("<", "\\u003c")}</script>
</head>
<body>
<a class="skip" href="#main">${ja ? "本文へ移動" : "Skip to content"}</a>
<header class="site-header"><div class="shell header-bar">
  <a class="k-nav-link brand" href="${routePath("home", route.lang)}"${route.page === "home" ? ' aria-current="page"' : ""}>${brandMark()}<span>kiku</span></a>
  <nav class="nav-scroll" aria-label="${ja ? "主ナビゲーション" : "Main navigation"}">
    ${headerPages.map((page) =>
      `<a class="k-nav-link" href="${routePath(page, route.lang)}"${page === route.page ? ' aria-current="page"' : ""}><span class="rail-pill" aria-hidden="true">${navIcons[page]}</span><span class="rail-label">${label(page, route.lang)}</span></a>`).join("\n")}
  </nav>
  <div class="header-tools">
    <button type="button" id="site-search-trigger" data-search-trigger class="${button("ghost", "sm")} search-trigger" commandfor="site-search" command="show-modal" aria-haspopup="dialog" aria-controls="site-search" aria-keyshortcuts="Meta+K Control+K /" aria-label="${ja ? "検索" : "Search"}">
      <svg class="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/></svg>
      <span class="search-trigger-label">${ja ? "検索" : "Search"}</span><kbd class="kbd" aria-hidden="true" data-kbd-hint>⌘K</kbd>
    </button>
    <div class="header-social">
      <a class="k-nav-link icon-link" href="${REPO}" aria-label="${ja ? "GitHub リポジトリ" : "GitHub repository"}">${socialIcons.github}</a>
      <a class="k-nav-link icon-link" href="${X_PROFILE}" rel="me" aria-label="${ja ? "X（@sakimyto）" : "X (@sakimyto)"}">${socialIcons.x}</a>
    </div>
    <a class="${button("secondary", "sm")} btn-link" href="${ja ? route.alternates.en : route.alternates.ja}" hreflang="${ja ? "en" : "ja"}" lang="${ja ? "en" : "ja"}">${ja ? "EN" : "日本語"}</a>
    <button type="button" class="${button("secondary", "sm")} theme-toggle" data-theme-toggle aria-label="${ja ? "ダークモード" : "Dark mode"}" aria-pressed="false">${themeIcons}</button>
    ${route.page === "studio" ? '<span id="studio-language-status" class="mono-meta" role="status" hidden></span>' : ""}
  </div>
</div></header>
${searchDialog(searchIndex)}
<main id="main" tabindex="-1" class="shell site-main stack${route.page === "studio" ? " site-main--studio" : ""}">${renderBody(value)}</main>
<footer class="site-footer"><div class="shell footer-bar">
  <div class="footer-brand">
    <strong class="brand">${brandMark()}<span>kiku</span></strong>
    <span class="muted">${ja ? "MIT オープンソース · CSS 検査 ＋ デザインシステム" : "MIT Open Source · UI State Oracle & Design System"}</span>
    <p class="footer-status mono-meta">${ja ? "自己検証済み: 18/18 ルート · エラー 0 · ライト＆ダーク" : "Self-audited: 18/18 routes · 0 errors · Light &amp; Dark"}</p>
  </div>
  <div class="footer-columns">
    ${footerColumn(ja ? "プロダクト" : "Product", headerPages.map(footerPageLink))}
    ${footerColumn(ja ? "検証と根拠" : "Evidence", evidencePages.map(footerPageLink))}
    ${footerColumn(ja ? "ソースと AI" : "Source & AI", [
      `<a class="k-nav-link" href="${REPO}">GitHub</a>`,
      `<a class="k-nav-link" href="${X_PROFILE}" rel="me">X</a>`,
      `<a class="k-nav-link" href="${ja ? LAB : "https://sakimyto.com/en/lab/kiku"}">${ja ? "作者のラボ" : "Author’s lab (EN)"}</a>`,
      `<a class="k-nav-link" href="${route.markdown}">Markdown</a>`,
      '<a class="k-nav-link" href="/llms.txt">llms.txt</a>',
    ])}
  </div>
</div></footer>
</body></html>
`;
}

const lastmod = () => {
  const date = execFileSync("git", ["log", "-1", "--format=%cs", "--",
    "assets", "site", "design-system", "docs/invariants", "docs/invariants-and-proofs.md", "package.json"], { cwd: root, encoding: "utf8" }).trim();
  if (!/^\d{4}-\d\d-\d\d$/.test(date)) throw new Error("Missing git commit date for site discovery artifacts");
  return date;
};

function discovery(write: (file: string, data: string) => void, evidence: Evidence, date: string) {
  write("robots.txt", `User-agent: *\nAllow: /\nDisallow: /demo-broken\nSitemap: ${ORIGIN}/sitemap.xml\n`);
  write("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n`
    + indexable.map((r) => `  <url><loc>${ORIGIN}${r.path}</loc><lastmod>${date}</lastmod>${Object.entries(r.alternates)
      .map(([lang, path]) => `<xhtml:link rel="alternate" hreflang="${lang}" href="${ORIGIN}${path}" />`).join("")}</url>`).join("\n") + "\n</urlset>\n");
  const llms = `# kiku\n\n> ${KIKU_PACKAGE_NAME} checks keyboard focus, contrast and design contracts. It runs interactions in a real browser without hand-written tests.\n\n`
    + `Use kiku verify (CLI) or kiku_verify (MCP) on a disposable development build. A partial run leaves the repair unverified.\n\n`
    + `## Quick start\n\n- [npm: ${KIKU_PACKAGE_NAME}](${npmUrl})\n- [GitHub](${REPO})\n`
    + locales.map(lang => `- [${lang === "ja" ? "Tab でフォーカスがモーダルの外に移る" : "Tab escapes a modal"} (FOCUS_TRAP_ESCAPE)](${ORIGIN}${routePath("lab", lang)}${exhibitHash("focus-escape")})`).join("\n") + "\n\n"
    + locales.map((lang) => `## ${lang === "en" ? "English" : "日本語"}\n\n`
      + indexable.filter((r) => r.lang === lang).map((r) => `- [${label(r.page, r.lang)}](${ORIGIN}${r.markdown}): ${content(r.page, r.lang, evidence).description}`).join("\n")).join("\n\n")
    + `\n\n## Evidence\n\n${["case-sakimyto-com", "invariants", "benchmarks", "components"].map((name) => `- [${name}](${ORIGIN}/data/${name}.json)`).join("\n")}\n- [Complete English reference](${ORIGIN}/llms-full.txt)\n`;
  write("llms.txt", llms);
  write(".well-known/llms.txt", llms);
  write("llms-full.txt", indexable.filter((r) => r.lang === "en").map((r) => renderMarkdown(content(r.page, r.lang, evidence), r.path)).concat(
    Object.entries({ "case-sakimyto-com": caseData, benchmarks, invariants: evidence.invariants }).map(([name, data]) =>
      `# ${name} data\n\nSource: ${ORIGIN}/data/${name}.json\n\n${json(data)}`)
  ).join("\n---\n\n"));
  write("_headers", `/*
  Strict-Transport-Security: max-age=31536000; includeSubDomains
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), bluetooth=(), display-capture=(), serial=(), hid=()
  Content-Security-Policy: ${contentSecurityPolicy(ORIGIN)}
/kiku-auditor.js\n  Access-Control-Allow-Origin: *\n/badge/*\n  Access-Control-Allow-Origin: *\n  Cache-Control: public, max-age=86400\n/fonts/*\n  Cache-Control: public, max-age=86400\n/*.md\n  Content-Type: text/markdown; charset=utf-8\n/${downloadDir}/kiku.contract.ts\n  ! Content-Type\n  Content-Type: text/plain; charset=utf-8\n/${starterDownload("patterns.html")}\n  ! X-Content-Type-Options\n  Content-Disposition: attachment; filename="patterns.html"\n  X-Content-Type-Options: nosniff\n  Cache-Control: no-transform\n  X-Robots-Tag: noindex\n/demo-broken*\n  ! X-Frame-Options\n  X-Frame-Options: SAMEORIGIN\n  ! Content-Security-Policy\n  Content-Security-Policy: ${contentSecurityPolicy(ORIGIN, "'self'")}\n  X-Robots-Tag: noindex, nofollow\n`);
  const demo = `/${downloadDir}/patterns.html`;
  write("_redirects", [
    ...[downloadDir, ...previousDownloadDirs].flatMap(dir => [`/${dir} ${demo} 301`, `/${dir}/ ${demo} 301`]),
    ...previousDownloadDirs.map(dir => `/${dir}/* /${downloadDir}/:splat 301`),
  ].join("\n") + "\n");
  write("favicon.svg", `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><style>:root{color:${tokens.surfaces.accent.light}}@media(prefers-color-scheme:dark){:root{color:${tokens.surfaces.accent.dark}}}</style>${brandMarkInner}</svg>\n`);
  write("logo.svg", brandMarkSvg + "\n");
  write("badge/verified.svg", `<svg xmlns="http://www.w3.org/2000/svg" width="214" height="20" role="img" aria-label="kiku: 0 UI state bugs"><title>kiku: 0 UI state bugs</title><rect width="52" height="20" rx="3" fill="${tokens.inks.primary.light}"/><rect x="49" width="165" height="20" rx="3" fill="${tokens.surfaces.accent.light}"/><rect x="49" width="4" height="20" fill="${tokens.surfaces.accent.light}"/><g fill="${tokens.inks["on-accent"].light}" text-anchor="middle" font-family="ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif" font-size="11" font-weight="600"><text x="26" y="14">kiku</text><text x="132" y="14">0 UI state bugs &#10003;</text></g></svg>\n`);
}

function assertClean(report: KikuOracleReport, location: string, min = 0) {
  const { errorCount, warningCount, widgetsDiscovered } = report.summary;
  if (errorCount || warningCount || report.summary.skippedComplexBackgroundCount || report.partial || !report.summary.passed || widgetsDiscovered < min)
    throw Error(`verify ${location}: ${JSON.stringify({ summary: report.summary, partial: report.partialReasons,
      violations: report.violations.map((v) => [v.code, v.viewport, v.target.selector, v.measured]) })}`);
}

async function verifyNoCspViolations(browser: Browser, base: string) {
  const page = await browser.newPage();
  const violations: string[] = [];
  page.on("console", (message) => {
    if (/refused to|content security policy|violates the following/i.test(message.text()))
      violations.push(`${message.type()}: ${message.text()}`);
  });
  page.setDefaultTimeout(15000);
  try {
    for (const route of indexable) {
      await page.goto(base + route.path);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      if (route.page === "home") {
        const compareFrame = page.frameLocator("iframe.compare-frame");
        await compareFrame.locator("body").waitFor();
        await compareFrame.locator("#open-demo, button, h1").first().waitFor();
      } else if (route.page === "lab") {
        // Cycle every exhibit so each inline script hash is exercised.
        const count = await page.locator("#exhibits button[data-key]").count();
        for (let i = 0; i < count; i++) await page.locator("#lab-next").click();
      } else if (route.page === "reference") {
        await page.locator("a[data-inspect-id]").first().click();
        await page.waitForSelector("iframe#catalog-inspector-frame[srcdoc]");
        await page.waitForTimeout(400);
      } else if (route.page === "studio") {
        await page.waitForSelector('#analysis[data-live-state="ready"], #analysis[data-live-state="unavailable"]');
        // The live demo embeds the negative-control document in srcdoc.
        await page.locator("#studio-tab-1").click();
        await page.locator("#audit-sample").click();
        const demoFrame = page.frameLocator("iframe#live-demo-frame");
        // The external auditor script must load inside the sandboxed frame.
        await demoFrame.locator("#kiku-live-auditor-host").waitFor();
        // Toggling the dialog proves the allowlisted inline script executed.
        await demoFrame.locator("#close-demo").click();
        await demoFrame.locator('#open-demo[aria-expanded="false"]').waitFor();
      }
    }
  } finally {
    await page.close();
  }
  if (violations.length) throw Error(`CSP violations on the generated site:\n${violations.join("\n")}`);
}

const mime: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".png": "image/png", ".md": "text/markdown; charset=utf-8", ".svg": "image/svg+xml", ".ts": "text/plain; charset=utf-8",
  ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8",
};
const minimum = (page: PageId) => page === "home" ? 3 : page === "reference" ? 4 : 0;

export async function buildAndVerifySite(dist = defaultDist) {
  const write = (file: string, data: string | Uint8Array) => {
    const path = join(dist, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
  };
  const contrast = auditContrast();
  const date = lastmod();
  const evidence: Evidence = { contrast, invariants: invariantData(root) };
  const contract = await parseContractBoundary({ contractPath: join(site, "kiku.contract.ts") });
  const starter = starterArtifacts(contract, contrast);
  for (const [name, data] of Object.entries(starter))
    if (readFileSync(join(root, "design-system", "starter", name), "utf8") !== data)
      throw new Error(`Starter drift: ${name}. Run bun run design-system/build.ts`);
  if (dist === defaultDist) rmSync(dist, { recursive: true, force: true });
  const searchIndexes = Object.fromEntries(locales.map(lang => {
    const index = buildSearchIndex(lang, evidence);
    write(`data/search-${lang}.json`, JSON.stringify(index) + "\n");
    return [lang, index];
  })) as Record<SearchIndex["lang"], SearchIndex>;
  const render = (subset: readonly Route[] = indexable) => {
    for (const route of subset) {
      const value = content(route.page, route.lang, evidence);
      write(route.file, layout(route, value, date, searchIndexes[route.lang]));
      write(route.markdown.slice(1), renderMarkdown(value, route.path));
    }
  };
  render();
  discovery(write, evidence, date);
  write("data/case-sakimyto-com.json", json(caseData));
  write("data/invariants.json", json(evidence.invariants));
  write("data/benchmarks.json", json(benchmarks));
  write("data/components.json", json({
    total: componentIndex.length,
    zeroJs: componentIndex.filter((c) => c.layer === "zero-js").length,
    jsExtension: componentIndex.filter((c) => c.layer === "js-extension").length,
    components: componentIndex,
  }));
  for (const [name, data] of Object.entries(starter)) write(join(downloadDir, name), data);
  write(starterDownload("patterns.html"), starter["patterns.html"]!);
  for (const [entry, name] of [["search-client", "search"], ["studio-client", "studio"], ["lab-client", "lab"], ["catalog-client", "catalog"], ["live-auditor", "kiku-auditor"]] as const) {
    const bundle = await Bun.build({ entrypoints: [join(site, entry + ".ts")], target: "browser", format: "iife", minify: true,
      define: { KIKU_AUDITOR_STANDALONE: String(entry === "live-auditor") } });
    if (!bundle.success) throw new Error(bundle.logs.join("\n"));
    const js = await bundle.outputs[0]!.text();
    write(name + ".js", js);
    if (entry === "live-auditor") write(name + ".bookmarklet.txt", "javascript:" + encodeURIComponent(js));
  }
  write("analytics.js", readFileSync(join(site, "analytics.js"), "utf8"));
  write("theme.js", starter["theme.js"]!);
  write("patterns.js", starter["patterns.js"]!);
  write("fonts.css", readFileSync(join(site, "fonts.css"), "utf8"));
  for (const fontFile of filesIn(join(site, "assets", "fonts")))
    write(join("fonts", relative(join(site, "assets", "fonts"), fontFile)), readFileSync(fontFile));
  write("404.html", printHtml('<h1>Page not found</h1><p><a href="/">Home</a> · <a href="/ja/" lang="ja">日本語</a></p>', "Page not found — kiku"));
  write("demo-broken.html", buildBrokenDemoHtml());
  const layoutCss = readFileSync(join(site, "site.css"), "utf8");
  if (noRawHex.test(layoutCss) || /@(?:tailwind|apply)\b|tailwindcss/.test(layoutCss))
    throw new Error("Site CSS bypasses design tokens or imports Tailwind");
  for (const match of layoutCss.matchAll(/[{;]\s*((?:color|background|padding|margin|border|gap|outline|box-shadow|font|line-height|letter-spacing)[\w-]*)\s*:\s*([^;}]+)/g)) {
    const [, name, value] = match as unknown as [string, string, string];
    if (value.trim() === "auto" && name.startsWith("margin")) continue;
    if (!/var\(--(?:ds|kiku)-/.test(value) || /\d(?:px|rem|em|ch|ms)\b/.test(value))
      throw new Error(`Site declaration must use reference tokens: ${name}: ${value}`);
  }
  write("site.css", layoutCss);
  const classes = utilities(indexable.map((r) => readFileSync(join(dist, r.file), "utf8")));
  const css = referenceCss(contract, classes);
  write("kiku.css", css);

  const headersRules = readFileSync(join(dist, "_headers"), "utf8");
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(req): Response {
      const url = new URL(req.url);
      const pathname = decodeURIComponent(url.pathname);
      const file = resolve(dist, "." + pathname + (pathname.endsWith("/") ? "index.html" : ""));
      if (!file.startsWith(dist + sep)) return new Response("Forbidden", { status: 403 });
      try {
        const bytes = readFileSync(file);
        const type = extname(file);
        const body = type === ".html" && url.searchParams.get("verify-theme") === "dark"
          ? bytes.toString().replace(/<html(?=[ >])/, '<html data-theme="dark"') : bytes;
        const headers = applyCloudflareHeaders(headersRules, pathname, base, {
          "content-type": mime[type] ?? "application/octet-stream",
        });
        return new Response(body, { headers });
      } catch {
        return new Response("Not found", { status: 404 });
      }
    },
  });
  const base: string = `http://127.0.0.1:${server.port}`;
  const normalize = <T>(value: T): T => JSON.parse(JSON.stringify(value).replaceAll(base, ORIGIN).replaceAll("?verify-theme=dark", ""));
  const engine = new KikuOracleEngine();
  const options = { viewports, timeoutBudgetMs: 30000, contract };
  try {
    const browser = await engine.ensureBrowser();
    await verifyStudioJourneys(browser, base);
    for (const route of indexable.filter(r => r.page === "studio")) {
      for (const theme of ["light", "dark"] as const) await verifyStudioLayout(browser, base + route.path, theme);
    }
    const demoReport = normalize(await engine.verify({ ...options, url: base + "/demo-broken.html" }));
    const got = new Set(demoReport.violations.map((v) => v.code));
    if (demoReport.partial || demoReport.summary.errorCount < 4 ||
      !got.has("VIEWPORT_CLIPPING") || !got.has("COMPUTED_CONTRAST_FAIL") || !got.has("FOCUS_TRAP_ESCAPE"))
      throw Error("Broken demo no longer produces the expected complete negative control");
    evidence.demo = demoReport;
    write("report/demo.json", json(demoReport));
    render();

    const social = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1, colorScheme: "light" });
    try {
      await social.goto(base);
      mkdirSync(join(dist, "og"), { recursive: true });
      for (const name of OG_NAMES) {
        const value = content(name === "studio" || name === "lab" ? name : name === "design-system" ? "reference" : name === "case-sakimyto-com" ? "case" : "home",
          name === "home-ja" ? "ja" : "en", evidence);
        await social.setContent(`<!doctype html><html lang="${name === "home-ja" ? "ja" : "en"}"><head>
          <meta charset="utf-8"><link rel="stylesheet" href="${base}/fonts.css"><link rel="stylesheet" href="${base}/kiku.css"><link rel="stylesheet" href="${base}/site.css"></head>
          <body><main class="shell social-preview"><section class="og-card">
          <div class="og-copy">
            <div class="social-brand">${brandMark("brand-mark social-mark")}<span class="eyebrow">${esc(value.eyebrow)}</span></div>
            <div class="stack stack-tight"><h1>${esc(value.title)}</h1><p class="lede">${esc(value.description)}</p></div>
            <p class="mono-meta">kiku · Zero-test UI State Oracle · kiku.sakimyto.com</p>
          </div>
          <div class="og-art" aria-hidden="true">
            ${kikuFlowerSvg("og-flower")}
            <div class="og-art-badge">${brandMark("og-art-mark")}<span>TAB · ESC · DARK MODE</span></div>
          </div>
          </section></main></body></html>`, { waitUntil: "load" });
        await social.evaluate(() => document.fonts.ready.then(() => undefined));
        await social.screenshot({ path: join(dist, "og", `${name}.png`), animations: "disabled" });
      }
    } finally { await social.close(); }

    const siteReport = normalize(await engine.verifyRoutes(base, indexable.map((r) => r.path), options));
    if (siteReport.routes.length !== indexable.length || siteReport.routes.some((r) => r.error))
      throw Error(`Could not verify all site routes: ${JSON.stringify(siteReport.routes.filter((r) => r.error).map((r) => [r.route, r.error]))}`);
    for (const route of indexable) {
      const result = siteReport.routes.find((r) => r.route === route.path);
      if (!result) throw new Error(`Missing route in verify report: ${route.path}`);
      assertClean(result.report, route.path, minimum(route.page));
    }
    evidence.report = siteReport;
    render(indexable.filter((r) => r.page === "report"));
    discovery(write, evidence, date);
    await verifyPageLayout(browser, base);
    await verifyNoCspViolations(browser, base);
    const checks: { theme: "light" | "dark"; path: string; report: KikuOracleReport }[] = [];
    for (const theme of ["light", "dark"] as const) {
      for (const route of [...indexable, { page: "reference" as const, path: `/${downloadDir}/patterns.html` }]) {
        const routeOptions = route.page === "reference"
          ? options
          : { ...options, aesthetics: { ...contract.aesthetics, maxBadgesPerViewport: 3 } };
        const report = normalize(await engine.verify({ ...routeOptions, url: base + route.path + (theme === "dark" ? "?verify-theme=dark" : "") }));
        assertClean(report, `${route.path} (${theme})`, minimum(route.page));
        if (route.page === "reference") await verifyReferenceKeyboard(browser, base + route.path, theme);
        checks.push({ theme, path: route.path, report });
      }
    }
    write("report/verify.json", json({ ...siteReport, viewports, timeoutBudgetMs: options.timeoutBudgetMs, followup: checks }));
    write("report/audit.html", printHtml(`<h1>kiku build audit</h1><p><a href="/report/verify.json">Full oracle output</a></p>`
      + table("All localized routes", ["URL", "Errors", "Warnings", "Partial"],
        siteReport.routes.map((r) => [esc(r.url), r.report.summary.errorCount, r.report.summary.warningCount, String(r.report.partial)]))
      + table("Final pass and starter", ["Path", "Theme", "Widgets", "Errors", "Warnings", "Partial"], checks.map(({ theme, path, report }) =>
        [esc(path), theme, report.summary.widgetsDiscovered, report.summary.errorCount, report.summary.warningCount, String(report.partial)])), "Build audit — kiku"));

    const files = filesIn(dist).filter((f) => extname(f) === ".html");
    const expected = registry.map((r) => r.file).sort();
    const actual = files.map((f) => relative(dist, f)).sort();
    if (JSON.stringify(expected) !== JSON.stringify(actual)) throw Error(`HTML registry mismatch: ${actual.join(", ")}`);
    const scanned = files.filter((f) => relative(dist, f) !== "demo-broken.html");
    for (const f of scanned) {
      const html = readFileSync(f, "utf8");
      if (/\sstyle\s*=/i.test(html) || noRawHex.test(html)) throw Error(`Raw style: ${relative(dist, f)}`);
    }
    const staticReport = runStaticCheck({ contract, cwd: dist, files: scanned,
      manifestPath: join(dist, "report", "static-manifest.json") });
    const staticErrors = staticReport.diagnostics.filter((d) => d.severity === "error");
    if (staticErrors.length) throw Error(`kiku check: ${JSON.stringify(staticErrors.slice(0, 12))} (${staticErrors.length} total)`);
    write("report/check.json", json({ files: scanned.length, errors: staticErrors.length, diagnostics: staticReport.diagnostics }));
    return { distDir: dist, demoReport, siteReport, checks, staticErrors: staticErrors.length, contrast,
      artifacts: filesIn(dist).length, kikuCssBytes: Buffer.byteLength(css) };
  } finally {
    await engine.close();
    await server.stop(true);
  }
}

if (import.meta.main) {
  const result = await buildAndVerifySite();
  console.log(`kiku site: ${result.siteReport.routes.length} indexable routes, ${result.artifacts} artifacts, ${result.contrast.length} contrast checks, ${result.checks.length} follow-up probes, ${result.staticErrors} static errors`);
}
