// SPDX-License-Identifier: MIT
import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { catalog } from "../design-system/patterns.ts";
import { getCatalogComponents, type CatalogComponent } from "../src/catalog.ts";
import type { McpResponse } from "../src/mcp.ts";

const root = join(import.meta.dir, "..");
const base = "kiku://components";
const uris = [
  base,
  `${base}/zero-js`,
  `${base}/js-extension`,
  `${base}/search/dialog`,
  `${base}/search/date%20picker`,
  `${base}/search/TOP%2DLayer%20PANEL`,
  `${base}/search/no-match-000`,
  `${base}/item/popover`,
  `${base}/popover`,
  `${base}/item/no-such-component`,
  `${base}/no-such-component`,
  `${base}/search/%ZZ`,
];

const requests = [
  { id: 0, method: "resources/templates/list" },
  ...uris.map((uri, i) => ({ id: i + 1, method: "resources/read", params: { uri } })),
];
const source = catalog();

describe("MCP component catalog", () => {
  test("discovers and reads verified snippets over stdio outside the checkout", () => {
    const run = Bun.spawnSync([process.execPath, join(root, "src/cli.ts"), "mcp"], {
      cwd: tmpdir(),
      stdin: Buffer.from(requests.map((request) => JSON.stringify({ jsonrpc: "2.0", ...request })).join("\n") + "\n"),
    });
    expect(run.exitCode, run.stderr.toString()).toBe(0);
    const responses = run.stdout.toString().trim().split("\n").map((line) => JSON.parse(line) as McpResponse);
    expect(responses.map(({ id }) => id)).toEqual(requests.map(({ id }) => id));
    const templates = responses[0]?.result as { resourceTemplates: { uriTemplate: string; mimeType: string }[] };
    expect(templates.resourceTemplates.map(({ uriTemplate }) => uriTemplate)).toEqual([
      base,
      `${base}/{layer}`,
      `${base}/search/{query}`,
      `${base}/item/{id}`,
    ]);
    expect(templates.resourceTemplates.every(({ mimeType }) => mimeType === "application/json")).toBe(true);

    function read<T>(uri: string): T {
      const response = responses[uris.indexOf(uri) + 1];
      expect(response?.error).toBeUndefined();
      const { contents } = response?.result as { contents: { uri: string; mimeType: string; text: string }[] };
      expect(contents).toHaveLength(1);
      const content = contents[0]!;
      expect(content.uri).toBe(uri);
      expect(content.mimeType).toBe("application/json");
      return JSON.parse(content.text) as T;
    }

    type IndexEntry = Omit<CatalogComponent, "html">;
    const index = read<{
      total: number;
      zeroJs: number;
      jsExtension: number;
      categories: string[];
      ids: string[];
      components: IndexEntry[];
    }>(base);
    expect(index.total).toBe(source.length);
    expect(index.zeroJs).toBe(catalog("zero-js").length);
    expect(index.jsExtension).toBe(catalog("js-extension").length);
    expect(index.categories).toEqual([...new Set(source.map(({ category }) => category))]);
    expect(index.ids).toEqual(source.map(({ id }) => id));
    expect(index.components.map(({ id }) => id)).toEqual(index.ids);
    expect(index.components.every((entry) => !("html" in entry))).toBe(true);

    for (const layer of ["zero-js", "js-extension"] as const) {
      const layerIndex = read<{ layer: string; total: number; components: IndexEntry[] }>(`${base}/${layer}`);
      expect(layerIndex).toEqual({
        layer,
        total: catalog(layer).length,
        components: index.components.filter((entry) => entry.layer === layer),
      });
    }

    type SearchResult = { query: string; total: number; components: CatalogComponent[] };
    const dates = read<SearchResult>(`${base}/search/date%20picker`);
    expect(dates.components.map(entry => entry.id)).toEqual(expect.arrayContaining(["date-time-input", "date-range-presets"]));
    expect(dates.components.map(entry => entry.id)).not.toContain("color-swatch-picker");
    const dialog = read<SearchResult>(`${base}/search/dialog`);
    expect(dialog.total).toBe(dialog.components.length);
    const dialogExtension = dialog.components.find(({ id }) => id === "dialog-enhancement");
    expect(dialogExtension).toMatchObject({
      html: source.find(({ id }) => id === "dialog-enhancement")?.snippet,
      zeroJs: false,
      jsBehavior: expect.stringContaining("focus restoration"),
    });
    const encoded = read<SearchResult>(`${base}/search/TOP%2DLayer%20PANEL`);
    expect(encoded.query).toBe("TOP-Layer PANEL");
    expect(encoded.components.map(({ id }) => id)).toContain("popover");
    expect(read<SearchResult>(`${base}/search/no-match-000`).components).toEqual([]);

    const popover = read<CatalogComponent>(`${base}/item/popover`);
    expect(popover).toMatchObject({
      id: "popover",
      layer: "zero-js",
      zeroJs: true,
      jsBehavior: null,
      html: source.find(({ id }) => id === "popover")?.snippet,
    });
    for (const className of ["k-popover", "k-popover-trigger", "k-button"]) {
      expect(popover.classes).toContain(className);
    }
    expect(popover.classes).not.toContain("open:block");
    expect(new Set(popover.classes).size).toBe(popover.classes.length);
    expect(read(`${base}/popover`)).toEqual(popover);
    for (const path of ["item/no-such-component", "no-such-component", "search/%ZZ"]) {
      expect(responses[uris.indexOf(`${base}/${path}`) + 1]?.error?.code).toBe(-32602);
    }
  });

  test("ships every current reference entry without changing its HTML", () => {
    const check = Bun.spawnSync([process.execPath, "run", "scripts/sync-catalog.ts", "--check"], { cwd: root });
    expect(check.exitCode, "Generated catalog or reference assets are out of date.\n" + check.stderr.toString()).toBe(0);
    const entries = getCatalogComponents();
    expect(entries.map(({ id }) => id)).toEqual(source.map(({ id }) => id));
    for (const [i, entry] of source.entries()) {
      expect(entries[i], entry.id).toMatchObject({
        name: entry.name,
        layer: entry.layer,
        category: entry.category,
        summary: entry.descriptionEn,
        html: entry.snippet,
      });
    }
  });

  test("combines case-insensitive category and keyword filters with layer", () => {
    const results = getCatalogComponents({ layer: "js-extension", category: "OVERLAYS", query: "MODAL DIALOG" });
    expect(results.map(({ id }) => id)).toContain("dialog-enhancement");
    expect(results.every(({ category, layer }) => category === "overlays" && layer === "js-extension")).toBe(true);
  });
});
