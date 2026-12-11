import type { Browser } from "playwright-core";

// The general oracle does not measure editor usability or the sandboxed preview's viewport.
export async function verifyStudioLayout(browser: Browser, url: string, theme: "light" | "dark") {
  const page = await browser.newPage({ colorScheme: theme });
  page.setDefaultTimeout(5000);
  try {
    for (const width of [320, 768, 1280]) {
      const expect = (condition: unknown, message: string) => {
        if (!condition) throw Error(`Studio layout ${url} (${theme}, ${width}px): ${message}`);
      };
      await page.setViewportSize({ width, height: 900 });
      await page.goto(url);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      expect(await page.locator("html").getAttribute("data-theme") === theme, "theme did not apply");
      const language = page.locator(".site-header .header-tools a[hreflang]");
      const utility = await language.evaluate((el) => {
        const themeToggle = document.querySelector("[data-theme-toggle]")!;
        const header = el.closest("header")!;
        const { width, height } = el.getBoundingClientRect();
        return { width, height, languageSurface: getComputedStyle(el).backgroundColor,
          themeSurface: getComputedStyle(themeToggle).backgroundColor, headerSurface: getComputedStyle(header).backgroundColor };
      });
      expect(utility.languageSurface === utility.themeSurface && utility.languageSurface !== utility.headerSurface &&
        utility.languageSurface !== "rgba(0, 0, 0, 0)",
        `language switch surface ${utility.languageSurface} must match the separate theme control surface ${utility.themeSurface}`);
      expect(utility.width >= 44 && utility.height >= 44, "language switch is smaller than the 44px header target");
      await language.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      expect(await language.evaluate(el => el === document.activeElement && el.matches(":focus-visible") &&
        getComputedStyle(el).outlineStyle !== "none" && parseFloat(getComputedStyle(el).outlineWidth) > 0),
        "keyboard focus on language switch is not visible");
      const tab = (index: number) => page.locator(`#studio-tab-${index}`);
      const inBounds = async () => page.evaluate(() => {
        const root = document.documentElement;
        if (root.scrollWidth > root.clientWidth) return "page has horizontal overflow";
        const workspace = document.querySelector(".tool-workspace")!.getBoundingClientRect();
        const controls = document.querySelectorAll('[role="tab"], [role="tabpanel"] :is(button, select, input, textarea, summary, iframe):not(#studio-audit-frame)');
        for (const control of controls) {
          const rect = control.getBoundingClientRect();
          if (rect.width && (rect.left < workspace.left - 1 || rect.right > workspace.right + 1)) {
            return `${control.id || control.tagName} crosses the workspace`;
          }
          if (control.matches('[role="tab"]') && control.scrollWidth > control.clientWidth) {
            return `${control.id} has a clipped label`;
          }
        }
        return "";
      });
      const usableEditor = async (id: string) => {
        const editor = (await page.locator(`#${id}`).boundingBox())!;
        expect(editor.height >= 240, `#${id} is only ${editor.height}px tall`);
        return editor;
      };
      const editor = await usableEditor("snippet");
      const preview = page.locator("#studio-preview-frame");
      const previewBox = (await preview.boundingBox())!;
      if (width < 1280) {
        expect(previewBox.y > editor.y + editor.height, "editor and preview must stack at this width");
      } else {
        expect(previewBox.x > editor.x + editor.width && Math.abs(previewBox.y - editor.y) <= 1 &&
          Math.abs(previewBox.height - editor.height) <= 1, "editor and preview must align side-by-side");
      }
      if (width === 320) {
        const boxes = await Promise.all([0, 1, 2, 3].map(async index => (await tab(index).boundingBox())!));
        expect(boxes[0]!.y === boxes[1]!.y && boxes[2]!.y === boxes[3]!.y && boxes[2]!.y > boxes[0]!.y,
          "phone tabs must fit in two rows");
      }
      const expectPreview = async (mobile: boolean) => {
        const viewport = (selector: string) => page.frameLocator(selector).locator("html").evaluate(() => [innerWidth, innerHeight]);
        const [previewWidth, previewHeight] = await viewport("#studio-preview-frame");
        const [auditWidth, auditHeight] = await viewport("#studio-audit-frame");
        expect(await page.locator("#preview-size").textContent() === `${previewWidth}px`, "displayed width differs from preview");
        expect(auditWidth === previewWidth && auditHeight === previewHeight,
          `audit is ${auditWidth}×${auditHeight} but preview is ${previewWidth}×${previewHeight}`);
        if (mobile && width > 320) expect(previewWidth === 375, `mobile preview is ${previewWidth}px instead of 375px`);
      };
      await expectPreview(false);
      await page.locator("#preview-mobile").click();
      await expectPreview(true);
      await page.locator("#preview-dark").click();
      await page.locator("#preview-xray").click();
      await page.locator("#studio-scenario").selectOption("mobileTapOverflow");
      await expectPreview(true);
      await page.locator("#check-more-tools summary").click();
      const checkOverflow = async () => {
        const overflow = await inBounds();
        expect(!overflow, overflow);
      };
      await checkOverflow();

      await tab(0).focus();
      for (const index of [1, 2, 3, 0]) {
        await page.keyboard.press("ArrowRight");
        expect(await tab(index).getAttribute("aria-selected") === "true", `keyboard did not select tab ${index}`);
        const panel = page.locator(`[role="tabpanel"]:visible`);
        expect(await panel.count() === 1 && await panel.getAttribute("id") === `studio-panel-${index}`,
          `wrong panel visible after selecting tab ${index}`);
        if (index === 2) await page.locator("#palette-advanced > summary").click();
        if (index === 3) {
          await usableEditor("tokens");
          await page.locator("#figmaJson").click();
          await page.locator("#convert-files pre").waitFor();
        }
        await checkOverflow();
        await tab(index).focus();
      }
      if (width === 320) {
        await page.setViewportSize({ width: 768, height: 900 });
        await page.getByText("375px", { exact: true }).waitFor();
        await page.locator('#analysis[data-live-state="ready"]').waitFor();
        await expectPreview(true);
      }
      if (width === 1280) {
        const target = new URL(url).pathname.startsWith("/ja/") ? "/studio/" : "/ja/studio/";
        expect(await language.getAttribute("href") === target, "language switch does not preserve the Studio route");
        await language.press("Enter");
        await page.waitForURL(current => current.origin === new URL(url).origin && current.pathname === target);
      }
    }
  } finally {
    await page.close();
  }
}
