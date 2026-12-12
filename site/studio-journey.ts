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

export async function verifyStudioRepairJourney(page: Page, url: string, phone: boolean) {
  const ja = new URL(url).pathname.startsWith("/ja/");
  await page.setViewportSize(phone ? { width: 320, height: 667 } : { width: 1280, height: 900 });
  await page.goto(url);
  const edit = page.locator("#snippet"), fix = page.locator("#fix");
  const analysis = page.locator("#analysis"), preview = page.locator("#studio-preview-frame");
  const compare = page.locator("#peek-before"), proof = page.locator("#repair-proof");
  const ready = () => page.locator('#analysis[data-live-state="ready"]').waitFor();
  const badge = page.locator("#copy-badge");
  const downloadReport = async () => {
    const received = page.waitForEvent("download");
    await page.locator("#export-report").click();
    const download = await received;
    try {
      return await Bun.file(await download.path()).text();
    } finally {
      await download.delete();
    }
  };
  await ready();
  const before = await edit.inputValue();
  const beforeDoc = await preview.getAttribute("srcdoc");
  const beforeLive = Number(await page.locator("#live-analysis").getAttribute("data-errors"));
  expect(beforeLive > 0, "broken sample did not produce browser findings");
  await fix.click();
  expect(await compare.isVisible(), "comparing the repair requires opening Share & export");
  expect(await compare.evaluate(el => el.getBoundingClientRect().height >= 44),
    "the comparison toggle is smaller than 44px");
  const after = await edit.inputValue();
  expect(after !== before, "fix did not change the broken sample");
  await ready();
  const afterLive = Number(await page.locator("#live-analysis").getAttribute("data-errors"));
  expect(afterLive === 0 && (await proof.textContent())?.includes(`${beforeLive} → ${afterLive}`),
    "repair evidence does not show the actual browser counts");
  const size = await preview.evaluate(el => `${el.clientWidth} × ${el.clientHeight}px`);
  expect((await proof.textContent())?.includes(size), "repair evidence omitted the measured preview dimensions");
  const afterDoc = await preview.getAttribute("srcdoc");
  await compare.press("Space");
  expect(await compare.getAttribute("aria-pressed") === "true" && await compare.evaluate(el => document.activeElement === el),
    "keyboard comparison did not expose its state or retain focus");
  expect(await preview.getAttribute("srcdoc") === beforeDoc && await edit.inputValue() === after,
    "comparison did not show earlier code independently of the editor");
  expect(await analysis.getAttribute("class") !== null && !(await analysis.getAttribute("class"))?.includes("tone-success"),
    "the broken before preview still shows the green after badge");
  await compare.press("Space");
  expect(await preview.getAttribute("srcdoc") === afterDoc, "leaving comparison did not return to the repaired preview");

  // A repair must not compare audit counts from different preview environments.
  await page.locator("#preview-dark").click();
  await ready();
  expect(!(await proof.textContent())?.includes("→"), "repair evidence compared separate themes");
  await page.locator("#preview-dark").click();
  await ready();
  expect((await proof.textContent())?.includes(`${beforeLive} → ${afterLive}`), "returning to the measured theme lost matching evidence");
  if (!phone) {
    await page.locator("#preview-mobile").click();
    await ready();
    expect(!(await proof.textContent())?.includes("→"), "repair evidence compared different viewport widths");
    await page.locator("#preview-mobile").click();
    await ready();
    expect((await proof.textContent())?.includes(`${beforeLive} → ${afterLive}`), "returning to the measured width lost matching evidence");
  }
  await edit.fill("<p>New draft</p>");
  expect(!(await compare.isVisible()) && !(await proof.isVisible()), "manual edits retained evidence from the previous repair");
  await ready();

  // Hold the exact before/after audit requests rather than relying on a timing race.
  const pattern = "**/kiku-auditor.js";
  const intercept = () => {
    let receive!: (route: Route) => void;
    const held = new Promise<Route>(resolve => { receive = resolve; });
    return { held, handler: (route: Route) => receive(route) };
  };
  const first = intercept();
  await page.route(pattern, first.handler, { times: 1 });
  const firstRequest = page.waitForRequest(pattern);
  await edit.fill(before);
  await firstRequest;
  const beforeAudit = await first.held;
  try {
    expect(await fix.isDisabled(), "one-click repair can run before the current audit completes");
    await edit.press("Control+Enter");
    expect(await edit.inputValue() === before, "the shortcut applied an incomplete repair");
  } finally {
    await beforeAudit.continue();
  }
  await ready();
  await page.clock.install();
  await page.locator("#check-more-tools > summary").click();
  const second = intercept();
  await page.route(pattern, second.handler, { times: 1 });
  const secondRequest = page.waitForRequest(pattern);
  await fix.click();
  await secondRequest;
  const afterAudit = await second.held;
  try {
    expect(await proof.isVisible() && !(await proof.textContent())?.includes("→"),
      "the pending after-audit appears as a finished comparison");
    expect(!(await analysis.getAttribute("class"))?.includes("tone-success"), "pending recheck appears green");
    const pending = await downloadReport();
    expect(!pending.includes("**Score**") && !pending.includes("0 measured violations") &&
      pending.includes(ja ? "実測中" : "Measurement pending"), "pending report presents unmeasured results as verified");
    expect(await badge.isDisabled() && await page.locator("#studio-health").getAttribute("data-score") === null,
      "a pending check produced a score");
    await page.clock.fastForward(5100);
    await page.locator('#analysis[data-live-state="unavailable"]').waitFor();
    expect(!(await proof.textContent())?.includes("→"), "the unavailable after-audit appears as a finished comparison");
    const unavailable = await downloadReport();
    expect(!unavailable.includes("**Score**") && !unavailable.includes("0 measured violations") &&
      unavailable.includes(ja ? "実測不可" : "Measurement unavailable") && await badge.isDisabled(),
      "unavailable browser measurement produced a score or clean report");
  } finally {
    await afterAudit.abort();
  }
  const codeBeforeRetry = await edit.inputValue();
  const retry = page.locator("#retry-live");
  expect(await retry.evaluate(el => el.getBoundingClientRect().height >= 44 &&
    el.getBoundingClientRect().right <= document.documentElement.clientWidth), "retry is clipped or too small");
  await retry.press("Enter");
  await ready();
  expect(await page.locator("#preview-title").evaluate(el => document.activeElement === el),
    "keyboard focus was lost when the retry control disappeared");
  expect(await edit.inputValue() === codeBeforeRetry && (await proof.textContent())?.includes(`${beforeLive} → 0`) &&
    await badge.isEnabled() && (await downloadReport()).includes("100/100"), "retry did not verify the same repair");

  // Undo starts a new measurement. Hide the preview before it completes, even
  // when the returning panel will have exactly the same dimensions.
  const undo = intercept();
  await page.route(pattern, undo.handler, { times: 1 });
  const undoRequest = page.waitForRequest(pattern);
  await page.locator("#undo-fix").click();
  await undoRequest;
  const undoAudit = await undo.held;
  try {
    await tab(page, 1).click();
    await page.clock.fastForward(5100);
  } finally {
    await undoAudit.continue();
  }
  await tab(page, 0).click();
  await ready();
  expect(Number(await page.locator("#live-analysis").getAttribute("data-errors")) === beforeLive &&
    (await downloadReport()).includes("[LIVE]"), "the restored draft lost its browser findings during a tab switch");
  expect(await edit.inputValue() === before && !(await compare.isVisible()), "undo did not clear the repair comparison");
}

export async function verifyStudioJourneys(browser: Browser, base: string) {
  const page = await browser.newPage({ permissions: ["clipboard-read", "clipboard-write"] });
  page.setDefaultTimeout(5000);
  try {
    for (const route of ["/studio/", "/ja/studio/"]) {
      await verifyStudioPhone(page, base + route);
      await verifyStudioLanguageDraft(page, base + route);
      await verifyStudioUrlJourney(page, base + route);
      await verifyStudioRepairJourney(page, base + route, route.startsWith("/ja/"));
    }
  } finally {
    await page.close();
  }
}
