// SPDX-License-Identifier: MIT
import { catalogData } from "./catalog-data.ts";

export type CatalogComponent = Readonly<{
  id: string;
  name: string;
  layer: "zero-js" | "js-extension";
  category: string;
  summary: string;
  zeroJs: boolean;
  jsBehavior: string | null;
  classes: readonly string[];
  html: string;
}>;

export function getCatalogComponents(filter?: {
  layer?: CatalogComponent["layer"];
  category?: string;
  query?: string;
}): CatalogComponent[] {
  const category = filter?.category?.toLowerCase();
  const query = filter?.query?.trim().toLowerCase();
  return catalogData.filter((entry) =>
    (filter?.layer === undefined || entry.layer === filter.layer) &&
    (category === undefined || entry.category.toLowerCase() === category) &&
    (!query || [entry.id, entry.name, entry.category, entry.summary, String(entry.zeroJs), entry.jsBehavior]
      .some((field) => field?.toLowerCase().includes(query))),
  );
}

export function getCatalogComponentById(id: string): CatalogComponent | undefined {
  return catalogData.find((entry) => entry.id === id);
}

export function getCatalogSummary() {
  const zeroJs = getCatalogComponents({ layer: "zero-js" }).length;
  return {
    total: catalogData.length,
    zeroJs,
    jsExtension: catalogData.length - zeroJs,
    categories: [...new Set(catalogData.map(({ category }) => category))],
    ids: catalogData.map(({ id }) => id),
  };
}
