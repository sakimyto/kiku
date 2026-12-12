import type { Browser, BrowserContext, Page } from "playwright-core";

export class Inconclusive extends Error {}

export function requireEvidence(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Inconclusive(reason);
}

export const recheckMs = 500;

export function parseViewport(spec: string): { width: number; height: number; label: string } {
  const match = /^([1-9]\d*)(?:x([1-9]\d*))?$/.exec(spec);
  const width = Number(match?.[1]);
  const height = match?.[2] ? Number(match[2]) : width <= 480 ? 812 : 800;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width > 16384 || height > 16384) {
    throw new Error(`Invalid viewport "${spec}"; expected WIDTH or WIDTHxHEIGHT (1–16384)`);
  }
  return { width, height, label: `${width}x${height}` };
}

type Options = { viewport?: { width: number; height: number }; allowHash?: boolean };

async function visit<T>(context: BrowserContext, url: string, deadline: number, observe: (page: Page) => Promise<T>, options: Options) {
  let blocked = false;
  await context.route("**/*", async route => {
    if (["GET", "HEAD", "OPTIONS"].includes(route.request().method())) return route.continue();
    blocked = true;
    await route.abort();
  });
  await context.routeWebSocket("**/*", socket => { blocked = true; socket.close(); });
  const page = await context.newPage();
  context.setDefaultTimeout(Math.max(1, deadline - performance.now()));
  const response = await page.goto(url, { waitUntil: "domcontentloaded" });
  requireEvidence(response?.ok() && page.url() === url, "target-page-unavailable");
  let navigated = false;
  page.on("framenavigated", frame => {
    if (frame === page.mainFrame() && (!options.allowHash || frame.url().split("#")[0] !== url.split("#")[0])) navigated = true;
  });
  page.on("popup", () => { navigated = true; });
  const result = await observe(page);
  requireEvidence(!navigated, "document-changed");
  requireEvidence(!blocked, "blocked-request");
  return result;
}

/** One isolated document per observation, with a shared deadline across any control runs. */
export async function withProbePage<T>(browser: Browser, url: string, deadline: number,
  observe: (page: Page) => Promise<T>, options: Options = {}) {
  requireEvidence(deadline - performance.now() >= recheckMs, "budget-exhausted");
  const context = await browser.newContext({ viewport: options.viewport ?? { width: 1280, height: 800 }, reducedMotion: "reduce", serviceWorkers: "block" });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const remaining = deadline - performance.now();
    requireEvidence(remaining >= recheckMs, "budget-exhausted");
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Inconclusive("budget-exhausted")), remaining);
    });
    return await Promise.race([visit(context, url, deadline, observe, options), timeout]);
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") throw new Inconclusive("budget-exhausted");
    if (error instanceof Error && /strict mode violation|element is not attached|execution context was destroyed/i.test(error.message)) {
      throw new Inconclusive("target-changed");
    }
    throw error;
  } finally {
    clearTimeout(timer);
    await context.close();
  }
}
