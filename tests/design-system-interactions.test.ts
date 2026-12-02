import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import { catalog } from "../design-system/patterns.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { KikuOracleEngine } from "../src/oracle.ts";

const root = join(import.meta.dir, "../design-system");
const built = (name: string) => readFileSync(join(root, "starter", name), "utf8");
const html = built("patterns.html");
const engine = new KikuOracleEngine();
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
const url = (query = "") => new URL(`/patterns.html${query}`, server.url).href;

beforeAll(async () => {
  server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request) {
      const { pathname, searchParams } = new URL(request.url);
      switch (pathname) {
        case "/patterns.html":
          return new Response(searchParams.get("theme") === "dark" ? html.replace('<html lang="en">', '<html lang="en" data-theme="dark">') : html,
            { headers: { "content-type": "text/html; charset=utf-8" } });
        case "/kiku.css": return new Response(built("kiku.css"), { headers: { "content-type": "text/css" } });
        case "/patterns.js":
        case "/theme.js": return new Response(built(pathname.slice(1)), { headers: { "content-type": "text/javascript" } });
        default: return new Response(null, { status: 404 });
      }
    },
  });
  browser = await engine.ensureBrowser();
});
afterAll(async () => {
  await engine.close();
  server?.stop(true);
});

async function withPage(options: BrowserContextOptions, run: (page: Page) => Promise<void>, init?: () => void) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce", ...options });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(2500);
    if (init) await page.addInitScript(init);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(url());
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}

describe("Kiku Reference compiled starter", () => {
  test("catalog matches the two layers of real markup and preserves token-only HTML/CSS", () => {
    expect(catalog("zero-js")).toHaveLength(28);
    expect(catalog("js-extension")).toHaveLength(14);
    const ids = catalog().map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const { id, snippet } of catalog()) {
      expect(html).toContain(`id="example-${id}"`);
      expect(html).toContain(snippet);
    }
    expect(html).not.toMatch(/<[a-z][^<>]*\s(?:style|data-kiku-ignore|data-allow-overflow)(?:\s*=|[\s>])/i);
    expect(html + readFileSync(join(root, "reference.css"), "utf8")).not.toMatch(/#(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})\b/i);
  });

  test("native navigation, form controls, segmented options and radio panels do not need JavaScript", () =>
    withPage({ javaScriptEnabled: false }, async (page) => {
      await page.getByRole("navigation", { name: "Example pages" }).getByRole("link", { name: "2" }).click();
      expect(new URL(page.url()).hash).toBe("#js-extension");
      const email = page.getByRole("textbox", { name: "Email" });
      expect(await email.evaluate((node) => node.matches(":user-invalid"))).toBe(false);
      await email.fill("not-an-email");
      await email.press("Tab");
      expect(await email.evaluate((node) => node.matches(":user-invalid"))).toBe(true);
      await email.fill("kiku@example.test");
      expect(await email.evaluate((node) => node.matches(":invalid"))).toBe(false);
      await page.getByLabel("Send a digest").press("Space");
      expect(await page.getByLabel("Send a digest").isChecked()).toBe(true);
      for (const name of ["Reading density", "Reading layout"]) {
        const group = page.getByRole("group", { name, exact: true });
        await group.getByRole("radio", { name: "Compact" }).press("ArrowRight");
        expect(await group.getByRole("radio", { name: "Detailed" }).isChecked()).toBe(true);
      }
      await page.getByRole("switch", { name: "Available offline" }).press("Space");
      expect(await page.getByRole("switch", { name: "Available offline" }).isChecked()).toBe(true);
      const chips = page.getByRole("group", { name: "Topics" });
      await chips.getByRole("checkbox", { name: "Design" }).check();
      await chips.getByRole("checkbox", { name: "Code" }).check();
      expect(await chips.getByRole("checkbox", { checked: true }).count()).toBe(2);
      const tabs = page.getByRole("group", { name: "Guide view" });
      await tabs.getByRole("radio", { name: "Overview" }).press("ArrowRight");
      expect(await tabs.getByText("Check the rendered result.").isVisible()).toBe(true);
      expect(await tabs.getByText("Start with the contract.").isVisible()).toBe(false);
      expect(await page.getByRole("button", { name: "Unavailable" }).isDisabled()).toBe(true);
      const targets = await page.locator('#zero-js :is(button, a, summary, input, textarea, .k-choice)').evaluateAll((nodes) =>
        nodes.filter((node) => node.getClientRects().length).filter((node) => {
          const { height, width } = node.getBoundingClientRect();
          return height < 44 || width < 44;
        }).map((node) => node.outerHTML.slice(0, 120)));
      expect(targets).toEqual([]);
    }), 15_000);

  test("native disclosure, accordion, popover, tooltip, dialogs and carousel work with scripts blocked", () =>
    withPage({ javaScriptEnabled: false }, async (page) => {
      const summary = page.locator("details summary").first();
      await summary.press("Space");
      expect(await summary.evaluate((node) => node.parentElement?.matches("[open]"))).toBe(true);
      const accordion = page.getByRole("group", { name: "Native accordion" });
      await accordion.getByText("Overview").click();
      await accordion.getByText("Details", { exact: true }).press("Enter");
      expect(await accordion.locator("details[open] > summary").allTextContents()).toEqual(["Details"]);

      const popover = page.locator("#preview-popover");
      await page.getByRole("button", { name: "Open popover" }).click();
      expect(await popover.evaluate((node) => node.matches(":popover-open"))).toBe(true);
      await page.keyboard.press("Escape");
      await popover.waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "Open popover" }).click();
      await page.locator("#example-popover h3").click();
      await popover.waitFor({ state: "hidden" });
      const tip = page.getByRole("button", { name: "About token names" });
      await tip.hover();
      await page.locator("#token-tooltip:visible, .k-tooltip-fallback:visible").waitFor();
      expect(await tip.getAttribute("aria-describedby")).toBe("token-tooltip");

      for (const [opener, panelId, closer] of [
        ["Open modal", "native-modal", "Close modal"],
        ["Archive draft", "confirm-archive", "Confirm"],
        ["Open drawer", "notes-drawer", "Close drawer"],
      ] as const) {
        const trigger = page.getByRole("button", { name: opener, exact: true });
        await trigger.press("Enter");
        const panel = page.locator(`#${panelId}`);
        expect(await panel.evaluate((node) => node.matches("dialog:modal"))).toBe(true);
        if (panelId === "confirm-archive") {
          expect(await panel.getByRole("button", { name: "Cancel" }).evaluate((node) => node === document.activeElement)).toBe(true);
        }
        if (panelId === "notes-drawer") {
          expect(await panel.evaluate((node) => Math.round(node.getBoundingClientRect().right))).toBe(390);
        }
        await panel.getByRole("button", { name: closer }).click();
        await panel.waitFor({ state: "hidden" });
        expect(await trigger.evaluate((node) => node === document.activeElement)).toBe(true);
      }
      const carousel = page.getByRole("region", { name: "Project slides" });
      await carousel.press("ArrowRight");
      const snapOffset = () => carousel.evaluate((node) => Math.abs(node.scrollLeft - node.clientWidth));
      const deadline = performance.now() + 1500;
      let offset = await snapOffset();
      while (offset >= 2 && performance.now() < deadline) {
        await Bun.sleep(25);
        offset = await snapOffset();
      }
      expect(offset).toBeLessThan(2);
      expect(await carousel.evaluate((node) => getComputedStyle(node).scrollSnapType)).toBe("x mandatory");
      expect(await page.getByRole("progressbar", { name: "Import progress" }).getAttribute("value")).toBe("64");
      expect(await page.locator(".k-skeleton").evaluate((node) => getComputedStyle(node, "::before").animationName)).toBe("none");
      expect(await page.locator(".k-responsive-card").evaluate((node) => getComputedStyle(node).gridTemplateColumns.split(" ").length)).toBe(1);
      await page.setViewportSize({ width: 1280, height: 800 });
      expect(await page.locator(".k-responsive-card").evaluate((node) => getComputedStyle(node).gridTemplateColumns.split(" ").length)).toBe(2);
    }), 15_000);

  test("ARIA tabs, action menu, listbox, combobox and command palette support keyboard workflows", () =>
    withPage({}, async (page) => {
      const tab = page.locator("#specimen-tab-0");
      await tab.press("ArrowRight");
      expect(await page.locator("#specimen-tab-1").getAttribute("aria-selected")).toBe("true");
      expect(await page.locator("#specimen-panel-1").isVisible()).toBe(true);
      expect(await tab.getAttribute("tabindex")).toBe("-1");

      const actionMenu = page.getByRole("button", { name: "Draft actions" });
      await actionMenu.press("ArrowDown");
      await page.keyboard.press("End");
      expect(await page.getByRole("menuitem", { name: "Archive" }).getAttribute("data-highlighted")).toBe("true");
      await page.keyboard.press("Home");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("Enter");
      expect(await page.locator("#draft-menu-result").textContent()).toBe("Draft duplicated");
      await actionMenu.press("ArrowUp");
      await page.keyboard.press("Escape");
      expect(await actionMenu.getAttribute("aria-expanded")).toBe("false");

      const combo = page.getByRole("combobox", { name: "Find a project" });
      await combo.fill("in");
      expect(await page.getByRole("option").allTextContents()).toEqual(["Mint", "Pine"]);
      await combo.press("ArrowDown");
      await combo.press("ArrowDown");
      expect(await combo.getAttribute("aria-activedescendant")).toBe("project-option-2");
      await combo.press("Enter");
      expect(await combo.inputValue()).toBe("Pine");
      expect(await combo.getAttribute("aria-expanded")).toBe("false");
      await combo.fill("no matching project");
      expect(await page.getByText("No matching options.").isVisible()).toBe(true);
      await combo.fill("mi");
      await combo.press("Escape");
      expect(await combo.getAttribute("aria-activedescendant")).toBeNull();

      const select = page.getByRole("button", { name: /^Priority/ });
      await select.press("ArrowDown");
      await page.keyboard.press("End");
      await page.keyboard.press("Home");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      expect(await select.textContent()).toBe("High");
      expect(await page.locator("[data-choice-value]").inputValue()).toBe("high");
      await select.press("Enter");
      await page.keyboard.press("Escape");
      expect(await select.evaluate((node) => node === document.activeElement)).toBe(true);

      await page.getByRole("button", { name: "Open command palette" }).press("Enter");
      const filter = page.getByRole("combobox", { name: "Filter commands" });
      expect(await filter.evaluate((node) => node === document.activeElement)).toBe(true);
      await filter.fill("publish");
      expect(await page.getByRole("option").allTextContents()).toEqual(["Publish draft"]);
      await filter.press("Enter");
      expect(await page.locator("[data-command-result]").textContent()).toBe("Ran: Publish draft");
      await page.getByRole("button", { name: "Open command palette" }).press("Enter");
      expect(await filter.inputValue()).toBe("");
      await filter.fill("draft");
      await filter.press("ArrowDown");
      expect(await filter.getAttribute("aria-activedescendant")).toBe("command-search-search-option-1");
      await filter.press("ArrowUp");
      expect(await filter.getAttribute("aria-activedescendant")).toBe("command-search-search-option-0");
      await filter.press("Escape");
      expect(await filter.getAttribute("aria-expanded")).toBe("false");
      await filter.press("Escape");
      await page.getByRole("dialog", { name: "Open command palette" }).waitFor({ state: "hidden" });
    }), 15_000);

  test("dialog fallback, focus loop, and Escape restore focus without stealing it", () =>
    withPage({}, async (page) => {
      const trigger = page.getByRole("button", { name: "Try dialog" });
      await trigger.press("Enter");
      const panel = page.getByRole("dialog", { name: "Try dialog" });
      const close = panel.getByRole("button", { name: "Close" });
      const link = panel.getByRole("link", { name: "Back to examples" });
      expect(await close.evaluate((node) => node === document.activeElement)).toBe(true);
      await page.keyboard.press("Tab");
      expect(await link.evaluate((node) => node === document.activeElement)).toBe(true);
      await page.keyboard.press("Shift+Tab");
      expect(await close.evaluate((node) => node === document.activeElement)).toBe(true);
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden" });
      expect(await trigger.evaluate((node) => node === document.activeElement)).toBe(true);
      await trigger.press("Enter");
      const next = page.getByRole("button", { name: "Draft actions" });
      await page.evaluate(async () => {
        const dialog = document.querySelector<HTMLDialogElement>("#reference-dialog")!;
        const closed = new Promise<void>((resolve) => dialog.addEventListener("close", () => resolve(), { once: true }));
        dialog.close();
        document.querySelector<HTMLElement>('[aria-controls="draft-menu"]')?.focus();
        await closed;
      });
      expect(await next.evaluate((node) => node === document.activeElement)).toBe(true);
      const archive = page.getByRole("button", { name: "Archive draft", exact: true });
      await archive.press("Enter");
      await page.getByRole("alertdialog").getByRole("button", { name: "Confirm" }).click();
      expect(await page.locator("#confirm-archive").evaluate((node: HTMLDialogElement) => node.returnValue)).toBe("confirm");
    }, () => { Reflect.deleteProperty(HTMLButtonElement.prototype, "commandForElement"); }), 15_000);

  test("accordion enhancement, toast queue, sorting, real clipboard, range and legacy handlers", () =>
    withPage({ permissions: ["clipboard-read", "clipboard-write"] }, async (page) => {
      const accordion = page.getByRole("group", { name: "Keyboard accordion" });
      const headers = accordion.locator("summary");
      await headers.first().press("End");
      expect(await headers.last().evaluate((node) => node === document.activeElement)).toBe(true);
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("Home");
      expect(await headers.first().evaluate((node) => node === document.activeElement)).toBe(true);
      expect(await accordion.locator("details[open]").count()).toBe(0);

      const addToast = page.getByRole("button", { name: "Show toast" });
      await addToast.click();
      await addToast.click();
      const dismiss = page.getByRole("button", { name: "Dismiss notification: Draft saved." });
      expect(await dismiss.count()).toBe(2);
      await dismiss.first().press("Enter");
      expect(await dismiss.count()).toBe(1);
      await dismiss.first().press("Enter");
      expect(await dismiss.count()).toBe(0);
      expect(await addToast.evaluate((node) => node === document.activeElement)).toBe(true);

      const table = page.getByRole("table", { name: "Sortable projects" });
      const sort = table.getByRole("button", { name: "Items" });
      await sort.click();
      expect(await table.locator("th[aria-sort]").getAttribute("aria-sort")).toBe("ascending");
      expect(await table.locator("tbody tr td:first-child").allTextContents()).toEqual(["Mint", "Pine", "Kiku"]);
      await sort.click();
      expect(await table.locator("th[aria-sort]").getAttribute("aria-sort")).toBe("descending");
      expect(await table.locator("tbody tr td:first-child").allTextContents()).toEqual(["Kiku", "Pine", "Mint"]);

      await page.getByRole("button", { name: "Copy build command" }).click();
      await page.getByText("Copied to clipboard.").waitFor();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("bun run design-system/build.ts");
      await page.getByRole("slider", { name: "Density" }).press("ArrowRight");
      expect(await page.locator("#density-range-value").textContent()).toBe("5");

      await page.getByRole("switch", { name: "Compact mode" }).press("Space");
      expect(await page.locator("html").getAttribute("data-compact")).toBe("on");
      await page.getByRole("textbox", { name: "Utility classes" }).fill("block flex");
      expect(await page.locator("#lint-result").getAttribute("data-state")).toBe("fail");
      await page.getByRole("button", { name: "Dark theme" }).press("Enter");
      expect(await page.locator("html").getAttribute("data-theme")).toBe("dark");
    }), 15_000);

  for (const theme of ["light", "dark"] as const) {
    test(`oracle verifies the built starter in ${theme} at mobile and desktop sizes`, async () => {
      const contract = await parseContractBoundary({ contractPath: join(root, "kiku.contract.ts") });
      const report = await engine.verify({
        url: url(`?theme=${theme}`), contract, viewports: ["375x812", "1280x800"], timeoutBudgetMs: 15000,
      });
      expect(report.violations).toEqual([]);
      expect(report.partial).toBe(false);
      expect(report.summary).toMatchObject({ passed: true, errorCount: 0, warningCount: 0, skippedComplexBackgroundCount: 0 });
    }, 20_000);
  }
});
