export const ORIGIN = "https://kiku.sakimyto.com";
export const REPO = "https://github.com/sakimyto/kiku";
export const LAB = "https://sakimyto.com/lab/kiku";
export const X_PROFILE = "https://x.com/sakimyto";
export const locales = ["en", "ja"] as const;
export type Locale = typeof locales[number];
export const pages = {
  home: { suffix: "", label: ["Home", "ホーム"], image: null },
  studio: { suffix: "studio/", label: ["Try Live", "Webで試す"], image: "studio" },
  lab: { suffix: "lab/", label: ["Bug Lab", "UIバグ図鑑"], image: "lab" },
  reference: { suffix: "design-system/", label: ["Components", "部品一覧"], image: "design-system" },
  docs: { suffix: "docs/", label: ["Docs", "使い方"], image: null },
  case: { suffix: "case/sakimyto-com/", label: ["Case study", "導入事例"], image: "case-sakimyto-com" },
  invariants: { suffix: "invariants/", label: ["Invariants", "不変条件"], image: null },
  report: { suffix: "report/", label: ["Self-audit", "自己検証"], image: null },
  faq: { suffix: "faq/", label: ["FAQ", "よくある質問"], image: null },
} as const;
export type PageId = keyof typeof pages;
export const headerPages = ["studio", "lab", "reference", "docs"] as const;
const pageIds = Object.keys(pages) as PageId[];
export const routePath = (page: PageId, lang: Locale) => `/${lang === "ja" ? "ja/" : ""}${pages[page].suffix}`;
export const label = (page: PageId, lang: Locale) => pages[page].label[lang === "ja" ? 1 : 0];
export const OG_NAMES = ["home-en", "home-ja", "studio", "lab", "design-system", "case-sakimyto-com"] as const;
export const indexable = pageIds.flatMap((page) => locales.map((lang) => {
  const path = routePath(page, lang);
  return { kind: "indexable" as const, page, lang, path,
    file: `${path.slice(1)}index.html`, markdown: `${path}index.md`,
    image: `/og/${pages[page].image ?? `home-${lang}`}.png`,
    alternates: { en: routePath(page, "en"), ja: routePath(page, "ja"), "x-default": routePath(page, "en") } };
}));
export type Route = typeof indexable[number];
export const downloadDir = "downloads/v0.1.18";
export const previousDownloadDirs = ["downloads/v0.1.0", "downloads/v0.1.1", "downloads/v0.1.2", "downloads/v0.1.3", "downloads/v0.1.4", "downloads/v0.1.5", "downloads/v0.1.6", "downloads/v0.1.7", "downloads/v0.1.8", "downloads/v0.1.9", "downloads/v0.1.10", "downloads/v0.1.11", "downloads/v0.1.12", "downloads/v0.1.13", "downloads/v0.1.14", "downloads/v0.1.15", "downloads/v0.1.16", "downloads/v0.1.17"] as const;
export const registry = [
  ...indexable,
  { kind: "404", path: "/404.html", file: "404.html" },
  { kind: "negative-demo", path: "/demo-broken.html", file: "demo-broken.html" },
  { kind: "audit", path: "/report/audit.html", file: "report/audit.html" },
  { kind: "audit", path: `/${downloadDir}/patterns.html`, file: `${downloadDir}/patterns.html` },
] as const;
