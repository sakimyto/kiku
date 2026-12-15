import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { ORIGIN, indexable } from "../site/routes.ts";

const source = readFileSync(new URL("../site/analytics.js", import.meta.url), "utf8");

function load(href: string, canonical: string, privacy = false) {
  const scripts: { src: string; referrerPolicy: string }[] = [];
  const window = { dataLayer: [] as IArguments[] };
  const context = {
    window, location: new URL(href), navigator: { globalPrivacyControl: privacy },
    document: {
      querySelector: () => ({ href: canonical }),
      createElement: () => ({}),
      head: { append: (node: typeof scripts[number]) => scripts.push(node) },
    },
  };
  runInNewContext(source, context);
  runInNewContext(source, context);
  return { scripts, commands: window.dataLayer.map(args => Array.from(args)) };
}

test("each published route sends one canonical GA4 page view without URL inputs", () => {
  for (const route of indexable) {
    const canonical = ORIGIN + route.path;
    const { scripts, commands } = load(canonical, canonical);
    expect(scripts).toHaveLength(1);
    expect(scripts[0]?.src).toBe("https://www.googletagmanager.com/gtag/js?id=G-S4896C0F2J");
    expect(scripts[0]?.referrerPolicy).toBe("no-referrer");
    expect(commands.filter(([action]) => action === "config")).toEqual([
      ["config", "G-S4896C0F2J", expect.objectContaining({
        page_location: canonical, page_referrer: "", allow_google_signals: false, allow_ad_personalization_signals: false,
      })],
    ]);
    // Enhanced measurement can read search terms independently of page_location.
    for (const suffix of ["?q=private", "?utm_source=private", "#draft"])
      expect(load(canonical + suffix, canonical).scripts).toHaveLength(0);
  }
});

test("local builds, previews, unexpected paths and privacy opt-outs load no tag", () => {
  for (const host of ["http://localhost", "https://kiku.sakimyto.com.example.org", "https://preview.workers.dev"])
    expect(load(host + "/", ORIGIN + "/").scripts).toHaveLength(0);
  expect(load(ORIGIN + "/other/", ORIGIN + "/").scripts).toHaveLength(0);
  expect(load(ORIGIN + "/", ORIGIN + "/", true).scripts).toHaveLength(0);
});
