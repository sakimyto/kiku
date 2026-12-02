import type { Browser } from "playwright-core";

// Exercise the native theme preference and keyboard paths beyond the generic oracle probes.
export async function verifyReferenceKeyboard(browser: Browser, url: string, theme: "light" | "dark") {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 }, colorScheme: theme });
  page.setDefaultTimeout(5000);
  const expect = (condition: unknown, message: string) => {
    if (!condition) throw new Error(`Keyboard verification ${url} (${theme}): ${message}`);
  };
  try {
    await page.goto(url);
    expect(await page.locator("html").getAttribute("data-theme") === theme, "OS color preference was not applied");
    const first = page.locator("#specimen-tab-0");
    const last = page.locator("#specimen-tab-1");
    const selected = async (id: number) => page.evaluate((i) => {
      const tab = document.getElementById(`specimen-tab-${i}`);
      const panel = document.getElementById(`specimen-panel-${i}`);
      const other = document.getElementById(`specimen-panel-${1 - i}`);
      return document.activeElement === tab && tab?.getAttribute("aria-selected") === "true" &&
        tab.tabIndex === 0 && panel?.hidden === false && other?.hidden === true;
    }, id);
    await first.focus();
    await first.press("End");
    expect(await selected(1), "End did not activate the last tab and its panel");
    await last.press("ArrowRight");
    expect(await selected(0), "Right did not wrap to the first tab");
    await first.press("ArrowLeft");
    expect(await selected(1), "Left did not wrap to the last tab");
    await last.press("Home");
    expect(await selected(0), "Home did not activate the first tab");
    const opener = page.locator('[aria-controls="reference-dialog"]');
    await opener.focus();
    await page.keyboard.press("Enter");
    const modal = page.locator("#reference-dialog");
    expect(await modal.evaluate((el) => el.matches(":modal")), "Enter did not open the native modal");
    const inside = () => modal.evaluate((el) => el.contains(document.activeElement));
    for (const key of ["Tab", "Tab", "Shift+Tab", "Shift+Tab"]) {
      await page.keyboard.press(key);
      expect(await inside(), `${key} moved focus outside the modal`);
    }
    await page.keyboard.press("Escape");
    await modal.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-controls") === "reference-dialog");
    const summary = page.locator("details summary").first();
    await summary.focus();
    await page.keyboard.press("Enter");
    expect(await summary.evaluate((el) => el.parentElement?.matches("details[open]")), "Enter did not open native details");
    await summary.press("Space");
    await page.waitForFunction(() => document.activeElement?.closest("details:not([open])") !== null);
    expect(await summary.evaluate((el) => el.parentElement?.matches("details:not([open])")), "Space did not close native details");
  } finally {
    await page.close();
  }
}
