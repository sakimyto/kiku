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
  const tokens = filter?.query?.trim().toLowerCase().split(/\s+/) ?? [];
  return catalogData.filter(entry => {
    if (filter?.layer !== undefined && entry.layer !== filter.layer) return false;
    if (category !== undefined && entry.category.toLowerCase() !== category) return false;
    if (!tokens[0]) return true;
    const fields = [entry.id, entry.name, entry.category, entry.summary, entry.zeroJs, entry.jsBehavior, ...entry.classes];
    // Native date inputs expose the platform date picker.
    if (entry.classes.some(name => name === "k-date-time")) fields.push("picker");
    const text = fields.join(" ").toLowerCase();
    return tokens.every(token => text.includes(token));
  });
}

export function getCatalogComponentById(id: string): CatalogComponent | undefined {
  return catalogData.find((entry) => entry.id === id);
}

export {
  componentFileName,
  formatComponentCode,
  htmlToJsx,
  toPascalComponentName,
  type ComponentCodeFormat,
} from "./catalog-format.ts";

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
