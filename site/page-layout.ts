import type { Browser } from "playwright-core";
import { indexable } from "./routes.ts";

// A single route can pass the oracle while its title jumps on the next navigation.
export async function verifyPageLayout(browser: Browser, base: string) {
  const page = await browser.newPage({ reducedMotion: "reduce" });
  const starts = new Map<number, { x: number; y: number }>();
  try {
    for (const route of indexable) {
      await page.goto(base + route.path);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      for (const width of [320, 768, 1680]) {
        await page.setViewportSize({ width, height: 900 });
        const metrics = await page.evaluate(() => {
          const root = document.documentElement;
          const main = document.querySelector("main")!.getBoundingClientRect();
          const nav = document.querySelector(".nav-scroll")!;
          const title = document.querySelector("main h1")!.getBoundingClientRect();
          const rail = parseFloat(getComputedStyle(document.body).paddingInlineStart);
          return {
            width: main.width, available: root.clientWidth - rail, left: main.x - rail,
            x: title.x, y: title.y + scrollY, overflow: root.scrollWidth - root.clientWidth,
            navOverflow: nav.scrollWidth - nav.clientWidth,
          };
        });
        const expected = starts.get(width) ?? metrics;
        starts.set(width, expected);
        const target = Math.min(metrics.available, 1408);
        if (metrics.overflow > 0 || metrics.navOverflow > 1 || Math.abs(metrics.width - target) > 0.5 ||
          Math.abs(metrics.left - (metrics.available - target) / 2) > 0.5 ||
          Math.abs(metrics.x - expected.x) > 0.5 || Math.abs(metrics.y - expected.y) > 0.5)
          throw Error(`Page layout ${route.path} at ${width}px: expected a centered ${target}px main and title at (${expected.x}, ${expected.y}), got ${JSON.stringify(metrics)}`);
      }
    }
  } finally {
    await page.close();
  }
}
