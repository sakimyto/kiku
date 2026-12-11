import type { Browser, Page, Route } from "playwright-core";

const expect = (condition: unknown, message: string) => {
  if (!condition) throw Error(`Studio journey: ${message}`);
};
const language = (page: Page) => page.locator(".site-header .header-tools a[hreflang]");
const tab = (page: Page, index: number) => page.locator(`#studio-tab-${index}`);

export async function verifyStudioPhone(page: Page, url: string) {
  await page.setViewportSize({ width: 320, height: 667 });
  await page.goto(url);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const expectEditorEntry = async (layout: string) => {
    const visible = await page.locator("#snippet").evaluate(el => innerHeight - el.getBoundingClientRect().top);
    expect(visible >= 44, `${layout} leaves only ${Math.round(visible)}px of the editor visible on the first screen`);
  };
  await expectEditorEntry("320px viewport");
  // Overlay scrollbars in CI don't reserve the 15px measured in the real desktop browser.
  const reserve = await page.evaluate(() => Math.max(0, 15 - (innerWidth - document.documentElement.clientWidth)));
  if (reserve > 0) await page.addStyleTag({ content: `body { margin-inline-end: ${reserve}px; }` });
  await expectEditorEntry("320px viewport with a scrollbar gutter");
  expect(await page.getByRole("tab").evaluateAll(tabs => tabs.every(tab => tab.getBoundingClientRect().height >= 44)),
    "compact Studio tabs lost their 44px touch targets");
  await page.locator("#preview-dark").focus();
  // Replay the scroll position that hid 33px of the 44px control on returning with Shift+Tab.
  await page.locator("#preview-mobile").evaluate(el => {
    const headerHeight = document.querySelector(".site-header")!.getBoundingClientRect().height;
    const target = el.getBoundingClientRect();
    window.scrollTo({ top: scrollY + target.top - (headerHeight - target.height - 6), behavior: "instant" });
  });
  const reverseTab = page.context().browser()?.browserType().name() === "webkit" && process.platform === "darwin"
    ? "Shift+Alt+Tab" : "Shift+Tab";
  await page.keyboard.press(reverseTab);
  const preview = page.locator("#preview-mobile");
  expect(await preview.evaluate(el => document.activeElement === el && el.matches(":focus-visible")),
    "reverse keyboard navigation did not reach the previous preview mode");
  expect(await preview.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const x = (rect.left + rect.right) / 2;
    return rect.top >= 0 && rect.bottom <= innerHeight &&
      [rect.top + 2, rect.bottom - 2].every(y => el.contains(document.elementFromPoint(x, y)));
  }), "scroll → Shift+Tab leaves the focused preview mode partly covered");
}

export async function verifyStudioLanguageDraft(page: Page, url: string) {
  await page.goto(url);
  const code = "<p>studio journey draft 日本語</p>", tokens = ":root { --draft-journey: #226655; }";
  await page.locator("#snippet").fill(code);
  await page.locator("#preview-dark").click();
  await tab(page, 3).click();
  await page.locator("#tokens").fill(tokens);
  const dest = new URL(url).pathname.startsWith("/ja/") ? "/studio/" : "/ja/studio/";
  await language(page).press("Enter");
  await page.waitForURL(current => current.pathname === dest);
  expect(await page.locator("#snippet").inputValue() === code, "language switch lost the HTML draft");
  expect(await page.locator("#tokens").inputValue() === tokens && await tab(page, 3).getAttribute("aria-selected") === "true",
    "language switch lost the token draft or active tool");
  expect(await page.locator("#preview-dark").getAttribute("aria-pressed") === "true", "language switch reset the preview theme");
  expect(!new URLSearchParams(new URL(page.url()).hash.slice(1)).has("s"), "language switch encoded a draft in the URL");
  await page.reload();
  expect(await page.locator("#snippet").inputValue() !== code, "a consumed transfer resurfaced on reload");

  await page.goto(url);
  await page.locator("#snippet").fill(code);
  await page.evaluate(() => {
    Storage.prototype.setItem = () => { throw new DOMException("test", "QuotaExceededError"); };
  });
  await language(page).press("Enter");
  await page.locator("#studio-language-status").waitFor();
  expect(new URL(page.url()).pathname === new URL(url).pathname && await page.locator("#snippet").inputValue() === code,
    "an unavailable handoff navigated away from the draft");
}

export async function verifyStudioUrlJourney(page: Page, url: string) {
  await page.goto(url);
  const requests: string[] = [];
  page.on("request", request => requests.push(request.url()));
  await tab(page, 1).click();
  const copy = page.locator("#copy-audit-command");
  expect(await copy.count() === 1, "URL tool lacks a dedicated CLI copy action");
  const command = await page.locator("#url-launchpad-files pre").textContent();
  await copy.click();
  await page.locator('#copy-audit-command[data-copy-state="copied"]').waitFor();
  expect(await page.evaluate(() => navigator.clipboard.readText()) === command && command?.includes("localhost:3000"),
    "primary action did not copy the displayed localhost CLI command");
  expect(!requests.some(request => new URL(request).hostname === "localhost"), "copy contacted the target URL");
  const draft = await page.locator("#snippet").inputValue();
  const input = page.locator("#audit-target-url"), importer = page.locator("#audit-url-run");
  await page.locator("#url-import-options > summary").click();
  await input.fill("not a URL");
  expect(await copy.isDisabled() && await importer.isDisabled(), "invalid URL allows an action");

  const pendingUrl = new URL("/studio-journey-pending-import", url).href;
  let intercepted!: (route: Route) => void;
  const held = new Promise<Route>(resolve => { intercepted = resolve; });
  await page.route(pendingUrl, intercepted);
  await input.fill(pendingUrl);
  const requested = page.waitForRequest(pendingUrl);
  await importer.click();
  await requested;
  const pending = await held;
  const cancelled = page.waitForEvent("requestfailed", { predicate: request => request.url() === pendingUrl, timeout: 2500 });
  await input.fill(new URL("/demo-broken.html", url).href);
  await cancelled;
  await pending.abort().catch(() => {});
  await page.unroute(pendingUrl);
  expect(await page.locator("#snippet").inputValue() === draft && await tab(page, 1).getAttribute("aria-selected") === "true",
    "a cancelled import disturbed the draft or the active tool");
  await importer.click();
  await page.locator('#studio-tab-0[aria-selected="true"]').waitFor();
  expect(await page.locator("#snippet").inputValue() !== draft, "the imported HTML never reached the editor");
  await page.locator("#undo-fix").click();
  expect(await page.locator("#snippet").inputValue() === draft, "import cannot undo replacement of the previous draft");
}

export async function verifyStudioJourneys(browser: Browser, base: string) {
  const page = await browser.newPage({ permissions: ["clipboard-read", "clipboard-write"] });
  page.setDefaultTimeout(5000);
  try {
    for (const route of ["/studio/", "/ja/studio/"]) {
      await verifyStudioPhone(page, base + route);
      await verifyStudioLanguageDraft(page, base + route);
      await verifyStudioUrlJourney(page, base + route);
    }
  } finally {
    await page.close();
  }
}
