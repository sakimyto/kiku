import { componentIndex } from "../design-system/patterns.ts";
import { BUG_MUSEUM } from "./bug-museum-data.ts";
import { componentGroups, componentHash, exhibitHash } from "./catalog-links.ts";
import { content, type Evidence } from "./content.ts";
import { indexable, label, routePath, type Locale } from "./routes.ts";

export type SearchGroup = "page" | "docs" | "component" | "bug";
export type SearchItem = [group: SearchGroup, title: string, hint: string, href: string, keywords: string];
export type SearchIndex = { v: 1; lang: Locale; items: SearchItem[] };

export function buildSearchIndex(lang: Locale, evidence: Evidence): SearchIndex {
  const pages: SearchItem[] = indexable.filter(route => route.lang === lang).map(({ page, path }) => {
    const { description } = content(page, lang, evidence);
    const hint = description.split(/(?<=\.) |(?<=。)/, 1)[0]!;
    return ["page", label(page, lang), hint, path, description];
  });
  const docs: SearchItem[] = content("docs", lang, evidence).sections.flatMap(({ id, title }, i) =>
    id ? [["docs", title, lang === "ja" ? `手順 ${i + 1}` : `Step ${i + 1}`, routePath("docs", lang) + "#" + id, id]] : []);
  const components: SearchItem[] = componentIndex.map(c => [
    "component", c.name, componentGroups[c.category][lang] + " · " + (c.layer === "zero-js" ? "Zero-JS" : lang === "ja" ? "JS 拡張" : "JS extension"),
    routePath("reference", lang) + componentHash(c.id),
    [c.id, c.ariaPattern, lang === "ja" ? c.descriptionJa : c.descriptionEn, c.category].join(" "),
  ]);
  const bugs: SearchItem[] = BUG_MUSEUM.map(b => [
    "bug", b.title[lang], b.category + " · " + b.code, routePath("lab", lang) + exhibitHash(b.id),
    [b.shortLabel[lang], b.whyMissed[lang], b.code].join(" "),
  ]);
  return { v: 1, lang, items: [...pages, ...docs, ...components, ...bugs] };
}
