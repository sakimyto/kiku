import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContextOptions, Locator, Page } from "playwright-core";
import { auditContrast } from "../design-system/contrast-pairs.ts";
import { catalog } from "../design-system/patterns.ts";
import { contrastRatio, parseCssColor } from "../src/color.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { decodePngRgba } from "../src/pixel-contrast.ts";
import { runStaticCheck } from "../src/static-check.ts";
import type { Action, ComponentCase } from "../scripts/component-evidence.ts";
import { expectLatestCopyResult } from "./copy-feedback-fixture.ts";

const root = join(import.meta.dir, "../design-system");
const built = (name: string) => readFileSync(join(root, "starter", name), "utf8");
const html = built("patterns.html");
const engine = new KikuOracleEngine();
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
const url = (query = "") => new URL(`/patterns.html${query}`, server.url).href;
const specimen = (page: Page, id: string) => page.locator(`#example-${id}`);
const focused = (locator: Locator) => locator.evaluate((node) => node === document.activeElement);

const declared: ComponentCase[] = [];
const passed: ComponentCase[] = [];

function componentTest(coverage: Record<string, Action[]>, name: string, run: () => Promise<void>, timeout?: number) {
  const cases = Object.entries(coverage).map(([id, actions]) => ({ id, actions, test: name }));
  declared.push(...cases);
  test(name, async () => {
    await run();
    passed.push(...cases);
  }, timeout);
}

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
  if (process.env.KIKU_COMPONENT_REPORT === "1") console.log("KIKU_COMPONENTS=" + JSON.stringify(passed));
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
  test("every catalog entry has one named browser case with explicit actions or a display assertion", () => {
    expect(declared.map(c => c.id).sort()).toEqual(catalog().map(c => c.id).sort());
    for (const { actions } of declared) {
      expect(actions.length).toBeGreaterThan(0);
      if (actions.includes("display")) expect(actions).toEqual(["display"]);
    }
  });

  const links = [
    ["nav-link", 0, "#zero-js"],
    ["breadcrumb", 0, "#patterns"],
    ["pricing-card", 0, "#example-fields"],
    ["notification-item", 0, "#example-data-table"],
    ["sidebar-nav", 1, "#example-cards"],
    ["footer-links", 3, "#example-data-table"],
    ["hero-banner", 0, "#zero-js"],
    ["file-attachment", 0, "#example-code-block"],
  ] as const;
  componentTest({
    ...Object.fromEntries(links.map(([id]) => [id, ["Enter"]])),
    "search-bar": ["input", "Enter"],
  }, "native links and search navigate by keyboard", () =>
    withPage({ javaScriptEnabled: false }, async (page) => {
      for (const [id, index, hash] of links) {
        const link = specimen(page, id).getByRole("link").nth(index);
        await link.press("Enter");
        await page.waitForURL(url(hash));
        expect(await page.locator(hash).isVisible()).toBe(true);
      }
      const search = specimen(page, "search-bar").getByRole("searchbox");
      await search.fill("kiku");
      await search.press("Enter");
      await page.waitForURL(url("?q=kiku#example-search-bar"));
    }), 15_000);

  const display = [
    ["stepper", '[aria-current="step"]', ["Review"]],
    ["badge-tag", "span", ["Neutral", "Accent", "Info", "Success", "Warning", "Danger"]],
    ["cards", "article h3", ["default", "sunken", "raised"]],
    ["callouts", "aside strong", ["Info", "Success", "Warning", "Danger"]],
    ["data-table", "caption, th[scope=col]", ["Project inventory", "Project", "Items"]],
    ["code-block", "pre code", ["bun run design-system/build.ts"]],
    ["avatar", '[role=img][aria-label="Aki Sato"]', ["AS"]],
    ["avatar-group", "[role=img]", ["AS", "RM", "YI"]],
    ["testimonial-card", "blockquote + figcaption strong", ["Mika Tanaka"]],
    ["chat-bubble", "time", ["09:15", "09:16"]],
    ["metric-sparkline", 'svg[role=img][aria-label*="920 to 1,420"] polyline', [""]],
    ["feature-comparison", "th[scope=row]", ["Static CSS check", "Browser state crawl", "Shared CI baseline"]],
    ["callout-checklist", "li span", ["Done", "Done", "Pending"]],
    ["segmented-progress", "dd", ["45%", "21%", "12%"]],
    ["key-value-bar", "dd", ["Operational", "v1.0.0", "Global Edge"]],
  ] as const;
  componentTest(Object.fromEntries(display.map(([id]) => [id, ["display"]])), "read-only samples expose visible values and roles", () =>
    withPage({ javaScriptEnabled: false }, async (page) => {
      for (const [id, selector, values] of display) {
        const elements = specimen(page, id).locator(selector);
        expect(await elements.allTextContents(), id).toEqual([...values]);
        for (const element of await elements.all()) expect(await element.isVisible(), id).toBe(true);
      }
    }), 15_000);

  test("catalog matches the two layers of real markup and preserves token-only HTML/CSS", () => {
    expect(catalog()).toHaveLength(100);
    expect(catalog("zero-js")).toHaveLength(65);
    expect(catalog("js-extension")).toHaveLength(35);
    const ids = catalog().map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const { id, snippet } of catalog()) {
      expect(html).toContain(`id="example-${id}"`);
      expect(html).toContain(snippet);
    }
    expect(html).not.toMatch(/<[a-z][^<>]*\s(?:style|data-kiku-ignore|data-allow-overflow)(?:\s*=|[\s>])/i);
    for (const source of [html, built("kiku.css"), ...["patterns.ts", "reference.css"].map((name) => readFileSync(join(root, name), "utf8"))]) {
      expect(source).not.toMatch(/<[a-z][^<>]*\sstyle\s*=/i);
      expect(source).not.toMatch(/#(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})\b/i);
    }
  });

  componentTest({
    "buttons": ["Tab"],
    "pagination": ["click"],
    "fields": ["input", "Tab"],
    "checks": ["Space", "arrows"],
    "switch": ["Space"],
    "segmented": ["arrows"],
    "chips": ["click"],
    "css-tabs": ["arrows"],
  }, "native navigation, form controls, segmented options and radio panels do not need JavaScript", () =>
    withPage({ javaScriptEnabled: false }, async (page) => {
      await page.getByRole("navigation", { name: "Example pages" }).getByRole("link", { name: "2" }).click();
      expect(new URL(page.url()).hash).toBe("#js-extension");
      const buttons = specimen(page, "buttons").getByRole("button");
      await buttons.first().press("Tab");
      expect(await focused(buttons.nth(1))).toBe(true);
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

  componentTest({
    "disclosure": ["Space"],
    "accordion": ["click", "Enter"],
    "popover": ["click", "Escape"],
    "tooltip": ["hover"],
    "modal": ["Enter", "click"],
    "alert-dialog": ["Enter", "click"],
    "drawer": ["Enter", "click"],
    "carousel": ["arrows"],
    "progress": ["display"],
    "skeleton": ["display"],
    "responsive-card": ["display"],
  }, "native disclosure, accordion, popover, tooltip, dialogs and carousel work with scripts blocked", () =>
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

  componentTest({
    "aria-tabs": ["arrows"],
    "action-menu": ["arrows", "Home", "End", "Enter", "Escape", "Tab", "Shift+Tab"],
    "combobox": ["input", "arrows", "Enter", "Escape"],
    "custom-select": ["arrows", "Home", "End", "Enter"],
    "command-palette": ["Enter", "input", "arrows", "Escape"],
  }, "ARIA tabs, action menu, listbox, combobox and command palette support keyboard workflows", () =>
    withPage({}, async (page) => {
      const tab = page.locator("#specimen-tab-0");
      await tab.press("ArrowRight");
      expect(await page.locator("#specimen-tab-1").getAttribute("aria-selected")).toBe("true");
      expect(await page.locator("#specimen-panel-1").isVisible()).toBe(true);
      expect(await tab.getAttribute("tabindex")).toBe("-1");

      const actionMenu = page.getByRole("button", { name: "Draft actions", exact: true });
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

      await actionMenu.press("ArrowDown");
      expect(await actionMenu.getAttribute("aria-expanded")).toBe("true");
      await page.keyboard.press("Tab");
      expect(await actionMenu.getAttribute("aria-expanded")).toBe("false");

      expect(await focused(page.getByRole("combobox", { name: "Find a project" }))).toBe(true);
      await actionMenu.press("ArrowUp");
      await page.keyboard.press("Shift+Tab");
      expect(await focused(actionMenu)).toBe(true);
      expect(await actionMenu.getAttribute("aria-expanded")).toBe("false");

      const combo = page.getByRole("combobox", { name: "Find a project" });
      await combo.fill("in");
      expect(await page.getByRole("listbox", { name: "Find a project" }).getByRole("option").allTextContents()).toEqual(["Mint", "Pine"]);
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
      expect(await page.getByRole("listbox", { name: "Filter commands" }).getByRole("option").allTextContents()).toEqual(["Publish draft"]);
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

  test("overflowing fallback option lists reveal the active option without scrolling the page", () =>
    withPage({}, async (page) => {
      const verifyActive = async (list: Locator, id: string | null) => {
        expect(id).not.toBeNull();
        const state = await list.evaluate((el, id) => {
          const option = document.getElementById(id ?? "");
          const rect = el.getBoundingClientRect();
          const activeRect = option?.getBoundingClientRect();
          const top = rect.top + el.clientTop;
          return {
            overflow: el.scrollHeight > el.clientHeight,
            visible: !!activeRect && activeRect.top >= top - 1 && activeRect.bottom <= top + el.clientHeight + 1,
            scrollTop: el.scrollTop,
          };
        }, id);
        expect(state.overflow).toBe(true);
        expect(state.visible, `The active option ${id} is clipped at scrollTop=${state.scrollTop}`).toBe(true);
        return state.scrollTop;
      };

      const select = page.locator("#priority-trigger");
      const options = page.locator("#priority-list");
      await select.press("ArrowDown");
      expect(await options.getAttribute("aria-activedescendant")).toBe("priority-list-row-0");
      expect(await verifyActive(options, await options.getAttribute("aria-activedescendant"))).toBe(0);
      const selectPageY = await page.evaluate(() => window.scrollY);
      await page.keyboard.press("End");
      expect(await options.getAttribute("aria-activedescendant")).toBe("priority-list-row-23");
      expect(await verifyActive(options, await options.getAttribute("aria-activedescendant"))).toBeGreaterThan(0);
      await page.keyboard.press("Home");
      expect(await options.getAttribute("aria-activedescendant")).toBe("priority-list-row-0");
      await verifyActive(options, await options.getAttribute("aria-activedescendant"));
      expect(await page.evaluate(() => window.scrollY)).toBe(selectPageY);
      await page.keyboard.press("Escape");

      const combo = page.locator("#project-input");
      const results = page.locator("#project-list");
      await combo.press("ArrowDown");
      expect(await combo.getAttribute("aria-activedescendant")).toBe("project-list-row-0");
      expect(await verifyActive(results, await combo.getAttribute("aria-activedescendant"))).toBe(0);
      const comboPageY = await page.evaluate(() => window.scrollY);
      await page.keyboard.press("ArrowUp");
      expect(await combo.getAttribute("aria-activedescendant")).toBe("project-list-row-23");
      expect(await verifyActive(results, await combo.getAttribute("aria-activedescendant"))).toBeGreaterThan(0);
      await page.keyboard.press("ArrowDown");
      expect(await combo.getAttribute("aria-activedescendant")).toBe("project-list-row-0");
      await verifyActive(results, await combo.getAttribute("aria-activedescendant"));
      expect(await focused(combo)).toBe(true);
      expect(await page.evaluate(() => window.scrollY)).toBe(comboPageY);
    }, () => {
      document.addEventListener("readystatechange", () => {
        for (const id of ["priority-list", "project-list"]) {
          const list = document.getElementById(id)!;
          list.removeAttribute("popover");
          list.replaceChildren(...Array.from({ length: 24 }, (_, i) => {
            const option = document.createElement("div");
            option.className = "k-menuitem";
            option.id = `${id}-row-${i}`;
            option.setAttribute("role", "option");
            option.setAttribute("aria-selected", "false");
            option.textContent = `Option ${i + 1}`;
            return option;
          }));
        }
      }, { once: true });
    }), 15_000);

  componentTest({
    "dialog-enhancement": ["Enter", "Tab", "Shift+Tab", "Escape"],
  }, "dialog fallback, focus loop, and Escape restore focus without stealing it", () =>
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
      const next = page.getByRole("button", { name: "Draft actions", exact: true });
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

  componentTest({
    "accordion-keys": ["arrows", "Home", "End"],
    "toasts": ["click", "Enter"],
    "sort-table": ["click"],
    "copy": ["click"],
    "range": ["arrows"],
    "document-switch": ["Space"],
    "live-lint": ["input"],
    "theme-toggle": ["Enter"],
  }, "accordion enhancement, toast queue, sorting, real clipboard, range and legacy handlers", () =>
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

  test("all 58 added patterns have passing contrast pairs in both themes", () => {
    const ids = [
      "native-select", "date-time-input", "color-swatch-picker", "star-rating", "meter-gauge", "split-button",
      "hover-card", "bottom-sheet", "tree-view", "timeline", "kpi-stat-card", "empty-state", "banner-strip", "bento-grid",
      "otp-pin-input", "tag-input", "multi-select-chips", "resizable-split-pane", "context-menu", "inline-edit",
      "file-dropzone", "stepper-wizard",
      "kbd-shortcut", "description-list", "diff-view", "status-dot", "sticky-action-bar", "aspect-media-card",
      "floating-label-input", "masonry-columns", "data-table-filter", "confirm-dialog", "date-range-presets",
      "password-toggle", "character-counter", "hotkey-help-dialog", "tree-keyboard", "master-detail-list",
      "avatar-group", "pricing-card", "testimonial-card", "chat-bubble", "metric-sparkline", "notification-item",
      "feature-comparison", "callout-checklist", "segmented-progress", "search-bar", "key-value-bar",
      "sidebar-nav", "footer-links", "hero-banner", "file-attachment",
      "number-stepper", "collapsible-sidebar", "undo-toast", "reading-progress", "copy-code-block",
    ];
    const rows = auditContrast();
    expect(new Set(rows.map((row) => JSON.stringify(row))).size).toBe(rows.length);
    for (const id of ids) {
      expect(catalog().some((entry) => entry.id === id)).toBe(true);
      const themes = rows.filter((row) => row.role === id);
      expect(new Set(themes.map((row) => row.theme))).toEqual(new Set(["light", "dark"]));
      expect(themes.every((row) => row.ratio >= row.minRatio)).toBe(true);
    }
  });

  componentTest({
    "native-select": ["Space", "End", "Enter"],
    "date-time-input": ["input"],
    "color-swatch-picker": ["arrows", "click"],
    "star-rating": ["Space", "arrows"],
    "meter-gauge": ["display"],
  }, "native select, date and time, swatches, stars and meter work without scripts", () =>
    withPage({ javaScriptEnabled: false }, async (page) => {
      const select = page.getByRole("combobox", { name: "Release channel" });
      await select.press("Space");
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      expect(await select.inputValue()).toBe("preview");
      expect(await select.evaluate((node) => getComputedStyle(node).appearance)).toBe("base-select");
      for (const [label, value] of [["Release date", "2026-12-03"], ["Release time", "14:35"]] as const) {
        const input = page.getByLabel(label);
        await input.fill(value);
        expect(await input.inputValue()).toBe(value);
        expect(await input.evaluate((node: HTMLInputElement) => node.validity.valid)).toBe(true);
      }
      const colors = page.getByRole("group", { name: "Label color" });
      await colors.getByRole("radio", { name: "Accent" }).press("ArrowRight");
      const info = colors.getByRole("radio", { name: "Info" });
      expect(await info.isChecked()).toBe(true);
      expect(await info.evaluate((node) => {
        const label = node.parentElement!;
        const swatch = getComputedStyle(label, "::before").backgroundColor;
        const token = getComputedStyle(label).getPropertyValue("--kiku-surface-info");
        const context = document.createElement("canvas").getContext("2d")!;
        context.fillStyle = swatch;
        const rendered = context.fillStyle;
        context.fillStyle = token;
        return [getComputedStyle(label).textDecorationLine, rendered === context.fillStyle];
      })).toEqual(["underline", true]);
      await colors.getByText("Warning").click();
      expect(await colors.getByRole("radio", { name: "Warning" }).isChecked()).toBe(true);
      const rating = page.getByRole("group", { name: "Review rating" });
      const third = rating.getByRole("radio", { name: "3 stars" });
      await rating.getByRole("radio", { name: "2 stars" }).press("Space");
      await page.keyboard.press("ArrowRight");
      expect(await third.isChecked()).toBe(true);
      expect(await focused(third)).toBe(true);
      const rendered = await rating.locator("label span").evaluateAll((nodes) =>
        nodes.map((node) => getComputedStyle(node, "::before").content.replaceAll('"', "")));
      expect(rendered).toEqual(["★", "★", "★", "☆", "☆"]);
      const gauge = page.getByRole("meter", { name: "Storage used" });
      expect(await gauge.evaluate((node: HTMLMeterElement) => [node.min, node.value, node.max])).toEqual([0, 72, 100]);
      expect(await gauge.isVisible()).toBe(true);
    }), 15_000);

  componentTest({
    "split-button": ["Enter", "Tab", "Escape"],
    "hover-card": ["hover", "Escape", "Enter"],
    "bottom-sheet": ["Enter"],
  }, "split button, hover card and bottom sheet use native overlays without scripts", () =>
    withPage({ javaScriptEnabled: false }, async (page) => {
      const split = specimen(page, "split-button");
      const dropdown = split.getByRole("button", { name: "More draft actions" });
      await dropdown.press("Enter");
      const destinations = split.getByRole("link", { name: "Publishing steps" });
      expect(await destinations.isVisible()).toBe(true);
      await page.keyboard.press("Tab");
      expect(await focused(destinations)).toBe(true);
      await page.keyboard.press("Escape");
      await destinations.waitFor({ state: "hidden" });
      expect(await focused(dropdown)).toBe(true);
      const primary = split.getByRole("button", { name: "Preview draft" });
      await primary.press("Enter");
      const preview = split.getByRole("dialog", { name: "Draft preview" });
      await preview.getByRole("button", { name: "Close preview" }).press("Enter");
      await preview.waitFor({ state: "hidden" });
      expect(await focused(primary)).toBe(true);

      const hover = specimen(page, "hover-card");
      const invoker = hover.getByRole("button", { name: "About the editor" });
      const profile = hover.getByText("Rin Hayashi");
      await invoker.hover();
      await profile.waitFor();
      await page.keyboard.press("Escape");
      await profile.waitFor({ state: "hidden" });
      await page.mouse.move(0, 0);
      await invoker.press("Enter");
      await profile.waitFor();
      await page.keyboard.press("Escape");
      await profile.waitFor({ state: "hidden" });

      const sheet = specimen(page, "bottom-sheet");
      const trigger = sheet.getByRole("button", { name: "Open bottom sheet" });
      const panel = sheet.getByRole("dialog", { name: "Release summary" });
      for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
        await page.setViewportSize(viewport);
        await trigger.press("Enter");
        expect(await panel.evaluate((node) => node.matches(":modal"))).toBe(true);
        expect((await panel.boundingBox())!.width).toBe(Math.min(viewport.width, 480));
        expect(await panel.evaluate((node) => node.getBoundingClientRect().bottom)).toBe(viewport.height);
        const close = panel.getByRole("button", { name: "Close bottom sheet" });
        expect(await focused(close)).toBe(true);
        await close.press("Enter");
        await panel.waitFor({ state: "hidden" });
        expect(await focused(trigger)).toBe(true);
      }
    }), 15_000);

  componentTest({
    "tree-view": ["Enter", "Space"],
    "timeline": ["display"],
    "kpi-stat-card": ["display"],
    "bento-grid": ["display"],
    "empty-state": ["Enter"],
    "banner-strip": ["Enter"],
  }, "tree, timeline, KPI, empty state, banner and bento render and respond without scripts", () =>
    withPage({ javaScriptEnabled: false }, async (page) => {
      const tree = specimen(page, "tree-view");
      const leaf = tree.getByText("December notes", { exact: true });
      expect(await leaf.isVisible()).toBe(false);
      await tree.getByText("Workspace", { exact: true }).press("Enter");
      await tree.getByText("Release notes", { exact: true }).press("Space");
      expect(await leaf.isVisible()).toBe(true);
      await tree.getByText("Workspace", { exact: true }).press("Space");
      expect(await leaf.isVisible()).toBe(false);
      const timeline = specimen(page, "timeline").getByRole("listitem");
      expect(await timeline.count()).toBe(2);
      expect(await timeline.locator("time").allTextContents()).toEqual(["Nov 28", "Dec 1"]);
      const kpi = specimen(page, "kpi-stat-card");
      expect(await kpi.getByText("128", { exact: true }).evaluate((node) => getComputedStyle(node).fontVariantNumeric)).toBe("tabular-nums");
      expect(await kpi.getByText("Up 12% this week").isVisible()).toBe(true);
      const empty = specimen(page, "empty-state");
      for (const [label, hash] of [["Start a draft", "#example-fields"], ["View the steps", "#example-stepper"]] as const) {
        await empty.getByRole("link", { name: label }).press("Enter");
        expect(new URL(page.url()).hash).toBe(hash);
      }
      const banner = specimen(page, "banner-strip");
      const details = banner.getByText("Draft review will be read-only during the next sync.");
      expect(await details.isVisible()).toBe(false);
      await banner.getByText("Scheduled maintenance").press("Enter");
      expect(await details.isVisible()).toBe(true);

      const grid = page.getByRole("region", { name: "Release overview" });
      const lead = grid.getByRole("article").first();
      const side = grid.getByRole("article").nth(1);
      expect((await side.boundingBox())!.y).toBeGreaterThan((await lead.boundingBox())!.y);
      await page.setViewportSize({ width: 1280, height: 800 });
      const feature = (await lead.boundingBox())!;
      const checklist = (await side.boundingBox())!;
      expect(checklist.y).toBe(feature.y);
      expect(checklist.x).toBeGreaterThan(feature.x);
      expect(feature.width).toBeGreaterThan(checklist.width * 2);
    }), 15_000);

  test("paragraphs remain within 75ch even in a wide layout with a DejaVu Sans font stack", () =>
    withPage({ javaScriptEnabled: false, viewport: { width: 1920, height: 1080 } }, async (page) => {
      const overlong = await page.locator(".pattern-shell p").evaluateAll((paragraphs) => {
        const stack = document.querySelector<HTMLElement>(".pattern-shell")!;
        stack.style.fontFamily = '"DejaVu Sans", Arial, sans-serif';
        const probe = document.createElement("span");
        probe.style.cssText = "position:absolute;visibility:hidden;display:block;inline-size:75ch";
        document.body.append(probe);
        const overflowing = paragraphs.filter((p) => {
          if (!p.getClientRects().length) return false;
          const { fontFamily, fontSize, fontWeight, fontVariantNumeric } = getComputedStyle(p);
          Object.assign(probe.style, { fontFamily, fontSize, fontWeight, fontVariantNumeric });
          return p.getBoundingClientRect().width > probe.getBoundingClientRect().width + 0.5;
        }).map((p) => p.textContent);
        probe.remove();
        return overflowing;
      });
      expect(overlong).toEqual([]);
    }));

  componentTest({
    "otp-pin-input": ["input", "Backspace"],
  }, "OTP accepts digits, moves focus, handles Backspace and pastes a full clipboard code", () =>
    withPage({ permissions: ["clipboard-read", "clipboard-write"] }, async (page) => {
      const slots = specimen(page, "otp-pin-input").getByRole("textbox");
      expect(await slots.count()).toBe(6);
      const first = slots.nth(0);
      const second = slots.nth(1);
      await first.press("x");
      expect(await first.inputValue()).toBe("");
      await first.press("1");
      expect(await first.inputValue()).toBe("1");
      expect(await focused(second)).toBe(true);
      await second.press("Backspace");
      expect(await focused(first)).toBe(true);
      expect(await first.inputValue()).toBe("");
      await page.evaluate(() => navigator.clipboard.writeText("123-456"));
      await second.press(process.platform === "darwin" ? "Meta+v" : "Control+v");
      expect(await slots.evaluateAll((nodes: HTMLInputElement[]) => nodes.map((node) => node.value))).toEqual(["1", "2", "3", "4", "5", "6"]);
      expect(await focused(slots.last())).toBe(true);
    }));

  componentTest({
    "tag-input": ["input", "Enter", "Backspace"],
  }, "tag input adds by Enter and comma, guards duplicates and restores focus after removal", () =>
    withPage({}, async (page) => {
      const tags = specimen(page, "tag-input");
      const input = tags.getByRole("textbox", { name: "Add a tag" });
      await input.fill(" Design ");
      await input.press("Enter");
      await input.fill("Release");
      await input.press(",");
      const list = tags.getByRole("list", { name: "Added tags" });
      expect(await list.getByRole("listitem").count()).toBe(2);
      await input.fill("design");
      await input.press("Enter");
      expect(await list.getByRole("listitem").count()).toBe(2);
      expect(await tags.getByRole("status").textContent()).toContain("already added");
      await input.fill("");
      await input.press("Backspace");
      expect(await list.getByRole("button", { name: "Remove Release" }).count()).toBe(0);
      await list.getByRole("button", { name: "Remove Design" }).press("Enter");
      expect(await list.getByRole("listitem").count()).toBe(0);
      expect(await focused(input)).toBe(true);
    }));

  componentTest({
    "multi-select-chips": ["Enter", "input", "arrows", "End", "Escape", "Space"],
  }, "multi-select filters and toggles choices, synchronizing chips and the live count", () =>
    withPage({}, async (page) => {
      const multi = specimen(page, "multi-select-chips");
      const trigger = multi.getByRole("button", { name: "Choose topics" });
      const search = multi.getByRole("searchbox", { name: "Filter topics" });
      const options = multi.getByRole("option");
      await trigger.press("Enter");
      expect(await focused(search)).toBe(true);
      await search.fill("no match");
      expect(await options.count()).toBe(0);
      expect(await multi.getByText("No matching topics.").isVisible()).toBe(true);
      await search.fill("d");
      expect(await options.allTextContents()).toEqual(["Design", "Documentation"]);
      await search.press("ArrowDown");
      expect(await focused(options.first())).toBe(true);
      await page.keyboard.press("Space");
      await page.keyboard.press("End");
      expect(await focused(options.last())).toBe(true);
      await page.keyboard.press("Enter");
      expect(await multi.getByRole("option", { selected: true }).count()).toBe(2);
      await page.keyboard.press("Escape");
      await search.waitFor({ state: "hidden" });
      expect(await focused(trigger)).toBe(true);
      expect(await multi.getByRole("status").textContent()).toBe("2 selected");
      await multi.getByRole("button", { name: "Remove Design" }).press("Enter");
      expect(await focused(trigger)).toBe(true);
      expect(await multi.getByRole("status").textContent()).toBe("1 selected");
      await trigger.press("Enter");
      expect(await multi.getByRole("option", { selected: true }).allTextContents()).toEqual(["Documentation"]);
    }));

  componentTest({
    "resizable-split-pane": ["arrows", "Home", "End", "drag"],
  }, "split pane applies keyboard limits and resizes both panes during a pointer drag", () =>
    withPage({}, async (page) => {
      const split = specimen(page, "resizable-split-pane");
      const handle = split.getByRole("separator", { name: "Source" });
      const source = split.locator("#split-source");
      const width = async () => (await source.boundingBox())!.width;
      const initial = await width();
      expect(await handle.getAttribute("aria-valuenow")).toBe("50");
      await handle.press("ArrowRight");
      expect(await handle.getAttribute("aria-valuenow")).toBe("55");
      expect(await width()).toBeGreaterThan(initial);
      await handle.press("ArrowLeft");
      expect(await width()).toBeCloseTo(initial);
      await handle.press("Home");
      expect(await handle.getAttribute("aria-valuenow")).toBe("25");
      await handle.press("ArrowLeft");
      expect(await handle.getAttribute("aria-valuenow")).toBe("25");
      await handle.press("End");
      expect(await handle.getAttribute("aria-valuenow")).toBe("75");
      await handle.scrollIntoViewIfNeeded();
      const box = (await handle.boundingBox())!;
      const sourceBox = (await source.boundingBox())!;
      const y = box.y + box.height / 2;
      await page.mouse.move(box.x + box.width / 2, y);
      await page.mouse.down();
      await page.mouse.move(sourceBox.x + initial + box.width / 2, y, { steps: 5 });
      await page.mouse.up();
      expect(await handle.getAttribute("aria-valuenow")).toBe("50");
      expect(await width()).toBeCloseTo(initial);
      expect(await focused(handle)).toBe(true);
    }));

  componentTest({
    "context-menu": ["right-click", "Shift+F10", "arrows", "Home", "End", "Escape", "Enter", "Tab", "Shift+Tab"],
  }, "context menu supports right-click and Shift+F10, navigation, Escape and focus restoration", () =>
    withPage({}, async (page) => {
      const section = specimen(page, "context-menu");
      const trigger = section.getByRole("button", { name: "Release draft actions" });
      const menu = section.getByRole("menu");
      const items = menu.getByRole("menuitem");
      await trigger.click({ button: "right" });
      expect(await focused(items.first())).toBe(true);
      await page.keyboard.press("ArrowUp");
      expect(await focused(items.last())).toBe(true);
      await page.keyboard.press("ArrowDown");
      expect(await focused(items.first())).toBe(true);
      await page.keyboard.press("End");
      expect(await focused(items.last())).toBe(true);
      await page.keyboard.press("Home");
      expect(await focused(items.first())).toBe(true);
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      expect(await focused(trigger)).toBe(true);
      await trigger.press("Shift+F10");
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      expect(await section.getByRole("status").textContent()).toBe("Move requested");
      expect(await focused(trigger)).toBe(true);
      for (const key of ["Tab", "Shift+Tab"]) {
        await trigger.press("Shift+F10");
        expect(await focused(items.first())).toBe(true);
        await page.keyboard.press(key);
        expect(await focused(trigger)).toBe(key === "Shift+Tab");
        expect(await trigger.getAttribute("aria-expanded")).toBe("false");
        expect(await menu.isVisible()).toBe(false);
      }
    }));

  componentTest({
    "inline-edit": ["click", "input", "Enter", "Escape"],
  }, "inline edit validates and commits on Enter and reverts on Escape", () =>
    withPage({}, async (page) => {
      const edit = specimen(page, "inline-edit");
      const button = edit.getByRole("button");
      const field = edit.getByRole("textbox", { name: "New title" });
      await button.click();
      expect(await focused(field)).toBe(true);
      await field.fill(" ");
      await field.press("Enter");
      expect(await field.isVisible()).toBe(true);
      await field.fill("Canceled title");
      await field.press("Escape");
      expect(await focused(button)).toBe(true);
      expect(await button.textContent()).toBe("Edit title: Release draft");
      await button.press("Enter");
      await field.fill("December release");
      await field.press("Enter");
      expect(await button.textContent()).toBe("Edit title: December release");
      expect(await focused(button)).toBe(true);
    }));

  componentTest({
    "file-dropzone": ["input", "drag", "Space"],
  }, "file dropzone accepts files, reflects drag state and restores focus after removal", () =>
    withPage({}, async (page) => {
      const zone = specimen(page, "file-dropzone");
      const field = zone.getByLabel("Choose or drop attachments");
      const area = zone.locator("label");
      const files = () => field.evaluate((node: HTMLInputElement) => [...node.files!].map((file) => file.name));
      await field.setInputFiles({ name: "brief.txt", mimeType: "text/plain", buffer: Buffer.from("brief") });
      expect(await files()).toEqual(["brief.txt"]);
      const transfer = await page.evaluateHandle(() => {
        const data = new DataTransfer();
        data.items.add(new File(["notes"], "notes.txt", { type: "text/plain" }));
        return data;
      });
      const idleBorder = await area.evaluate((node) => getComputedStyle(node).borderTopStyle);
      await area.dispatchEvent("dragenter", { dataTransfer: transfer });
      expect(await area.evaluate((node) => getComputedStyle(node).borderTopStyle)).toBe("solid");
      await area.dispatchEvent("dragleave", { dataTransfer: transfer });
      expect(await area.evaluate((node) => getComputedStyle(node).borderTopStyle)).toBe(idleBorder);
      await area.dispatchEvent("dragenter", { dataTransfer: transfer });
      await area.dispatchEvent("dragover", { dataTransfer: transfer });
      await area.dispatchEvent("drop", { dataTransfer: transfer });
      expect(await area.evaluate((node) => getComputedStyle(node).borderTopStyle)).toBe(idleBorder);
      expect(await files()).toEqual(["brief.txt", "notes.txt"]);
      expect(await zone.getByRole("status").textContent()).toBe("2 files");
      await zone.getByRole("button", { name: "Remove notes.txt" }).press("Space");
      expect(await files()).toEqual(["brief.txt"]);
      expect(await zone.getByRole("status").textContent()).toBe("1 file");
      expect(await focused(field)).toBe(true);
      await transfer.dispose();
    }));

  componentTest({
    "stepper-wizard": ["Enter", "input", "click"],
  }, "wizard validates current fields, keeps entered values on Back and moves focus through completion", () =>
    withPage({}, async (page) => {
      const wizard = specimen(page, "stepper-wizard");
      const next = wizard.getByRole("button", { name: "Next" });
      const project = wizard.getByRole("textbox", { name: "Project name" });
      const contact = wizard.getByRole("textbox", { name: "Contact email" });
      const current = wizard.locator('[aria-current="step"]');
      await next.press("Enter");
      expect(await current.textContent()).toBe("Project");
      expect(await focused(project)).toBe(true);
      await project.fill("Kiku");
      await project.press("Enter");
      expect(await current.textContent()).toBe("Contact");
      expect(await focused(wizard.getByRole("heading", { name: "Add a contact" }))).toBe(true);
      await contact.fill("invalid");
      await next.click();
      expect(await current.textContent()).toBe("Contact");
      expect(await focused(contact)).toBe(true);
      await contact.fill("team@example.test");
      await wizard.getByRole("button", { name: "Back" }).press("Enter");
      expect(await project.inputValue()).toBe("Kiku");
      expect(await focused(wizard.getByRole("heading", { name: "Name the project" }))).toBe(true);
      await next.press("Enter");
      expect(await contact.inputValue()).toBe("team@example.test");
      await next.press("Enter");
      expect(await current.textContent()).toBe("Review");
      expect(await focused(wizard.getByRole("heading", { name: "Review setup" }))).toBe(true);
      await wizard.getByRole("button", { name: "Finish" }).press("Enter");
      const status = wizard.getByRole("status");
      expect(await status.textContent()).toBe("Setup complete.");
      expect(await focused(status)).toBe(true);
    }));

  test("the built starter has no static errors and all required native state classes", async () => {
    const contract = await parseContractBoundary({ contractPath: join(root, "kiku.contract.ts") });
    const result = runStaticCheck({
      contract, files: [join(root, "starter/patterns.html")], cwd: join(root, ".."), enforcePolicy: true,
    });
    expect(result.filesScanned).toBe(1);
    expect(result.diagnostics.filter(({ severity }) => severity === "error")).toEqual([]);
    for (const [tag] of html.matchAll(/<(?:input|select|textarea)\b[^<>]*>/g)) {
      expect(tag.match(/class="([^"]*)"/)?.[1]?.split(/\s+/)).toEqual(expect.arrayContaining([
        "focus-visible:outline-2", "disabled:border-dashed", "invalid:border-border-danger",
      ]));
    }
    for (const [tag] of html.matchAll(/<button\b[^<>]*\spopovertarget="[^"]+"[^<>]*>/g)) {
      expect(tag.match(/class="([^"]*)"/)?.[1]?.split(/\s+/)).toContain("aria-expanded:underline");
    }
  });

  componentTest({
    "kbd-shortcut": ["display"],
    "description-list": ["display"],
    "diff-view": ["display"],
    "status-dot": ["display"],
  }, "shortcut chords, metadata, a diff and shaped statuses render without scripts", () =>
    withPage({ javaScriptEnabled: false }, async (page) => {
      const shortcuts = specimen(page, "kbd-shortcut");
      expect(await shortcuts.locator("kbd > kbd:visible").allTextContents()).toEqual(["Cmd", "K", "Shift", "Tab"]);
      expect(await shortcuts.getByText("Cmd + K").isVisible()).toBe(true);

      const metadata = specimen(page, "description-list").locator("dl");
      expect(await metadata.locator("dt + dd").allTextContents()).toEqual(["Production", "2026-12", "Tokyo"]);
      const [term, value] = await Promise.all([metadata.locator("dt").first().boundingBox(), metadata.locator("dd").first().boundingBox()]);
      expect(value!.x).toBeGreaterThan(term!.x);
      expect(value!.y).toBe(term!.y);

      const diff = specimen(page, "diff-view");
      const removed = diff.locator("del:visible");
      const added = diff.locator("ins:visible");
      expect(await removed.textContent()).toBe("- retries: 1");
      expect(await added.textContent()).toBe("+ retries: 3");
      const background = (node: Element) => getComputedStyle(node).backgroundColor;
      expect(await removed.evaluate(background)).not.toBe(await added.evaluate(background));

      const states = specimen(page, "status-dot");
      expect(await states.getByRole("listitem").count()).toBe(4);
      for (const label of ["Online", "Degraded", "Offline", "Maintenance"]) {
        expect(await states.getByText(label).isVisible()).toBe(true);
      }
      const shapes = await states.locator('li > [aria-hidden="true"]').allTextContents();
      expect(new Set(shapes).size).toBe(4);
    }));

  componentTest({
    "sticky-action-bar": ["scroll", "input", "Enter"],
  }, "sticky actions stay visible inside a keyboard-scrollable form and Discard resets the field without scripts", () =>
    withPage({ javaScriptEnabled: false }, async (page) => {
      const settings = specimen(page, "sticky-action-bar").getByRole("form", { name: "Workspace settings" });
      const save = settings.getByRole("button", { name: "Save settings" });
      const name = settings.getByRole("textbox", { name: "Workspace name" });
      await settings.scrollIntoViewIfNeeded();
      await settings.focus();
      const before = await save.boundingBox();
      expect(await focused(settings)).toBe(true);
      const scrollTop = () => settings.evaluate((node) => node.scrollTop);
      expect(await scrollTop()).toBe(0);
      await page.keyboard.press("PageDown");
      const deadline = performance.now() + 1500;
      let offset = await scrollTop();
      while (offset === 0 && performance.now() < deadline) {
        await Bun.sleep(25);
        offset = await scrollTop();
      }
      expect(offset).toBeGreaterThan(0);
      const after = await save.boundingBox();
      const scrollport = await settings.boundingBox();
      expect(Math.abs(after!.y - before!.y)).toBeLessThan(2);
      expect(after!.y + after!.height).toBeLessThanOrEqual(scrollport!.y + scrollport!.height);
      await name.fill("Mint");
      await settings.getByRole("button", { name: "Discard" }).press("Enter");
      expect(await name.inputValue()).toBe("Kiku");
      await name.fill("Mint");
      await Promise.all([
        page.waitForURL((url) => url.searchParams.get("workspace") === "Mint" && url.hash === "#example-sticky-action-bar"),
        save.press("Enter"),
      ]);
    }));

  componentTest({
    "aspect-media-card": ["display"],
    "masonry-columns": ["display"],
  }, "aspect-ratio artwork and responsive masonry fit mobile and desktop without scripts", () =>
    withPage({ javaScriptEnabled: false, viewport: { width: 375, height: 812 } }, async (page) => {
      const media = specimen(page, "aspect-media-card");
      const artwork = media.getByRole("img", { name: "Sun above hills" });
      const verifyArtwork = async () => {
        const box = (await artwork.boundingBox())!;
        expect(box.width / box.height).toBeCloseTo(16 / 9, 2);
        expect(await media.locator("figcaption").textContent()).toBe("Morning over the hills");
        return box.width;
      };
      const cards = specimen(page, "masonry-columns").getByRole("article");
      const columns = () => cards.evaluateAll((nodes) => new Set(nodes.map((card) => Math.round(card.getBoundingClientRect().x))).size);
      const narrow = await verifyArtwork();
      expect(await cards.count()).toBe(6);
      expect(await columns()).toBe(1);
      await page.setViewportSize({ width: 1280, height: 800 });
      expect(await verifyArtwork()).toBeGreaterThan(narrow);
      expect(await columns()).toBe(3);
      expect(await cards.evaluateAll((nodes) => nodes.every((card) => getComputedStyle(card).breakInside === "avoid"))).toBe(true);
    }));

  componentTest({
    "floating-label-input": ["click", "Tab", "input"],
  }, "floating label responds to focus and retains its elevated position only with a value, without scripts", () =>
    withPage({ javaScriptEnabled: false }, async (page) => {
      const widget = specimen(page, "floating-label-input");
      const input = widget.getByRole("textbox", { name: "Project display name" });
      await input.scrollIntoViewIfNeeded();
      const labelOffset = async () => (await widget.locator("label").boundingBox())!.y - (await input.boundingBox())!.y;
      const resting = await labelOffset();
      await widget.getByText("Project display name").click();
      expect(await focused(input)).toBe(true);
      const elevated = await labelOffset();
      expect(elevated).toBeLessThan(resting);
      await input.pressSequentially("Kiku");
      await input.press("Tab");
      expect(await labelOffset()).toBeCloseTo(elevated, 1);
      await input.fill("");
      await input.press("Tab");
      expect(await labelOffset()).toBeCloseTo(resting, 1);
    }));

  componentTest({
    "data-table-filter": ["input", "Tab"],
  }, "data table combines keyboard search with a status filter and announces the empty state", () =>
    withPage({}, async (page) => {
      const widget = specimen(page, "data-table-filter");
      const search = widget.getByRole("searchbox", { name: "Search services" });
      const status = widget.getByRole("status");
      await search.pressSequentially("kiku");
      expect(await status.textContent()).toBe("2 services");
      expect(await widget.getByRole("rowheader").allTextContents()).toEqual(["Kiku Search", "Kiku Sync"]);
      await search.press("Tab");
      const select = widget.getByRole("combobox", { name: "Service status" });
      expect(await focused(select)).toBe(true);
      await select.selectOption("Degraded");
      expect(await status.textContent()).toBe("1 service");
      expect(await widget.getByRole("rowheader").allTextContents()).toEqual(["Kiku Sync"]);
      await search.fill("mint");
      expect(await status.textContent()).toBe("0 services");
      expect(await widget.getByRole("cell", { name: "No services match." }).isVisible()).toBe(true);
      await select.selectOption("");
      expect(await widget.getByRole("rowheader").allTextContents()).toEqual(["Mint API"]);
    }));

  componentTest({
    "confirm-dialog": ["click", "Enter", "Escape", "input", "Space"],
  }, "destructive confirmation requires the exact phrase, resets on Escape and restores focus", () =>
    withPage({}, async (page) => {
      const widget = specimen(page, "confirm-dialog");
      const trigger = widget.getByRole("button", { name: "Delete workspace" });
      const dialog = widget.getByRole("dialog", { name: "Confirm workspace deletion" });
      await trigger.click();
      const cancel = dialog.getByRole("button", { name: "Cancel deletion" });
      expect(await focused(cancel)).toBe(true);
      const field = dialog.getByRole("textbox", { name: "Confirmation phrase" });
      const confirm = dialog.getByRole("button", { name: "Confirm deletion" });
      await field.pressSequentially("delete");
      expect(await confirm.isDisabled()).toBe(true);
      await field.press("Enter");
      expect(await dialog.isVisible()).toBe(true);
      await field.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      expect(await focused(trigger)).toBe(true);
      await trigger.press("Enter");
      expect(await field.inputValue()).toBe("");
      await field.fill("DELETE");
      expect(await confirm.isEnabled()).toBe(true);
      await field.fill("DELETE ");
      expect(await confirm.isDisabled()).toBe(true);
      await field.fill("DELETE");
      await confirm.press("Space");
      await dialog.waitFor({ state: "hidden" });
      await widget.getByText("Deletion confirmed in this example.").waitFor();
      expect(await focused(trigger)).toBe(true);
    }));

  componentTest({
    "date-range-presets": ["Enter", "input"],
  }, "date presets use the local calendar and manual dates constrain one another", () =>
    withPage({ timezoneId: "Asia/Tokyo" }, async (page) => {
      await page.clock.setFixedTime(new Date("2026-04-03T22:00:00Z"));
      const widget = specimen(page, "date-range-presets");
      const start = widget.getByLabel("Start date");
      const end = widget.getByLabel("End date");
      const status = widget.getByRole("status");
      for (const [name, first, last] of [
        ["Last 7 days", "2026-03-29", "2026-04-04"],
        ["Last 30 days", "2026-03-06", "2026-04-04"],
        ["Quarter", "2026-04-01", "2026-06-30"],
      ] as const) {
        const preset = widget.getByRole("button", { name, exact: true });
        await preset.press("Enter");
        expect(await focused(preset)).toBe(true);
        expect(await start.inputValue()).toBe(first);
        expect(await end.inputValue()).toBe(last);
        expect(await start.getAttribute("max")).toBe(last);
        expect(await end.getAttribute("min")).toBe(first);
        expect(await status.textContent()).toBe(`${first} to ${last}`);
      }
      await end.fill("2026-03-31");
      expect(await end.evaluate((input: HTMLInputElement) => input.validity.rangeUnderflow)).toBe(true);
      expect(await status.textContent()).toBe("Start date must be on or before end date.");
      await start.fill("2026-03-30");
      expect(await end.evaluate((input: HTMLInputElement) => input.validity.valid)).toBe(true);
      expect(await status.textContent()).toBe("2026-03-30 to 2026-03-31");
      await start.fill("");
      expect(await end.getAttribute("min")).toBe("");
      expect(await status.textContent()).toBe("Choose a start and end date.");
    }));

  componentTest({
    "password-toggle": ["Tab", "Space", "click"],
  }, "password visibility preserves the value and the toggle retains keyboard focus", () =>
    withPage({}, async (page) => {
      const widget = specimen(page, "password-toggle");
      const input = widget.getByLabel("Workspace password");
      const toggle = widget.getByRole("button", { name: "Show password" });
      await input.fill("demo-password");
      await input.press("Tab");
      expect(await focused(toggle)).toBe(true);
      await page.keyboard.press("Space");
      expect(await input.getAttribute("type")).toBe("text");
      expect(await toggle.getAttribute("aria-pressed")).toBe("true");
      expect(await focused(toggle)).toBe(true);
      await toggle.click();
      expect(await input.getAttribute("type")).toBe("password");
      expect(await input.inputValue()).toBe("demo-password");
      expect(await toggle.getAttribute("aria-pressed")).toBe("false");
    }));

  componentTest({
    "character-counter": ["input", "End"],
  }, "character counter updates politely, warns at 20 remaining and respects maxlength during typing", () =>
    withPage({}, async (page) => {
      const widget = specimen(page, "character-counter");
      const input = widget.getByRole("textbox", { name: "Release summary" });
      const status = widget.locator('[aria-live="polite"]');
      const background = () => status.evaluate((node) => getComputedStyle(node).backgroundColor);
      const normal = await background();
      expect(await status.textContent()).toBe("140 characters remaining");
      await input.fill("x".repeat(119));
      expect(await background()).toBe(normal);
      await input.press("End");
      await input.pressSequentially("y");
      expect(await status.textContent()).toBe("20 characters remaining");
      expect(await background()).not.toBe(normal);
      await input.pressSequentially("z".repeat(21));
      expect((await input.inputValue()).length).toBe(140);
      expect(await status.textContent()).toBe("0 characters remaining");
      expect(await focused(input)).toBe(true);
      await input.fill("");
      expect(await background()).toBe(normal);
    }));

  componentTest({
    "hotkey-help-dialog": ["?", "Escape", "click"],
  }, "question mark opens keyboard help outside editable controls and Escape restores the invoker", () =>
    withPage({}, async (page) => {
      const help = specimen(page, "hotkey-help-dialog");
      const dialog = help.getByRole("dialog", { name: "Keyboard shortcuts" });
      const search = specimen(page, "data-table-filter").getByRole("searchbox");
      const summary = specimen(page, "character-counter").getByRole("textbox");
      const select = specimen(page, "data-table-filter").getByRole("combobox");
      const editable = page.locator("[data-test-editable]");
      await page.evaluate(() => {
        const field = document.createElement("div");
        field.contentEditable = "true";
        field.setAttribute("data-test-editable", "");
        document.querySelector("#example-hotkey-help-dialog")!.append(field);
      });
      for (const field of [search, summary, select, editable]) {
        await field.press("?");
        expect(await dialog.isVisible()).toBe(false);
        expect(await focused(field)).toBe(true);
      }
      expect(await search.inputValue()).toBe("?");
      expect(await summary.inputValue()).toBe("?");
      expect(await editable.textContent()).toBe("?");
      const otherButton = specimen(page, "password-toggle").getByRole("button");
      await otherButton.press("?");
      expect(await dialog.isVisible()).toBe(true);
      expect(await focused(dialog.getByRole("button", { name: "Close shortcut help" }))).toBe(true);
      await page.keyboard.press("Escape");
      expect(await dialog.isVisible()).toBe(false);
      expect(await focused(otherButton)).toBe(true);
      const trigger = help.getByRole("button", { name: "Open shortcut help" });
      await trigger.click();
      await dialog.getByRole("button", { name: "Close shortcut help" }).click();
      expect(await dialog.isVisible()).toBe(false);
      expect(await focused(trigger)).toBe(true);
    }));

  componentTest({
    "tree-keyboard": ["arrows", "Home", "End", "Space", "Enter", "click"],
  }, "tree uses visible items for roving focus, supports nested arrows and selects by keyboard and pointer", () =>
    withPage({}, async (page) => {
      const widget = specimen(page, "tree-keyboard");
      const tree = widget.getByRole("tree", { name: "Workspace folders" });
      const projects = tree.getByRole("treeitem", { name: "Projects" });
      const kiku = tree.getByRole("treeitem", { name: "Kiku" });
      const mint = tree.getByRole("treeitem", { name: "Mint" });
      const archive = tree.getByRole("treeitem", { name: "Archive" });
      await projects.press("ArrowDown");
      expect(await focused(archive)).toBe(true);
      await page.keyboard.press("Home");
      expect(await focused(projects)).toBe(true);
      await page.keyboard.press("ArrowRight");
      expect(await projects.getAttribute("aria-expanded")).toBe("true");
      expect(await focused(projects)).toBe(true);
      await page.keyboard.press("ArrowRight");
      expect(await focused(kiku)).toBe(true);
      await page.keyboard.press("ArrowDown");
      expect(await focused(mint)).toBe(true);
      await page.keyboard.press("Space");
      expect(await mint.getAttribute("aria-selected")).toBe("true");
      expect(await widget.getByRole("status").textContent()).toBe("Selected: Mint");
      await page.keyboard.press("ArrowLeft");
      expect(await focused(projects)).toBe(true);
      await page.keyboard.press("ArrowLeft");
      expect(await projects.getAttribute("aria-expanded")).toBe("false");
      expect(await mint.count()).toBe(0);
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      expect(await focused(archive)).toBe(true);
      expect(await archive.getAttribute("aria-selected")).toBe("true");
      expect(await tree.locator('[tabindex="0"]').count()).toBe(1);
      await page.keyboard.press("ArrowUp");
      expect(await focused(projects)).toBe(true);
      await projects.getByText("Projects", { exact: true }).click();
      expect(await projects.getAttribute("aria-expanded")).toBe("true");
      expect(await projects.getAttribute("aria-selected")).toBe("true");
      expect(await archive.getAttribute("aria-selected")).toBe("false");
    }));

  componentTest({
    "master-detail-list": ["arrows", "Home", "End", "Space", "click"],
  }, "master-detail roves focus independently of selection and announces the active detail heading", () =>
    withPage({}, async (page) => {
      const widget = specimen(page, "master-detail-list");
      const overview = widget.getByRole("button", { name: "Overview" });
      const review = widget.getByRole("button", { name: "Review" });
      const schedule = widget.getByRole("button", { name: "Schedule" });
      const heading = widget.locator('h4[aria-live="polite"]');
      await overview.press("End");
      expect(await focused(schedule)).toBe(true);
      expect(await overview.getAttribute("aria-current")).toBe("true");
      expect(await heading.textContent()).toBe("Overview");
      await page.keyboard.press("Space");
      expect(await schedule.getAttribute("aria-current")).toBe("true");
      expect(await overview.getAttribute("aria-current")).toBeNull();
      expect(await heading.textContent()).toBe("Schedule");
      expect(await widget.getByText("Publish on Friday.").isVisible()).toBe(true);
      expect(await focused(schedule)).toBe(true);
      await page.keyboard.press("ArrowUp");
      expect(await focused(review)).toBe(true);
      await page.keyboard.press("Home");
      await page.keyboard.press("ArrowDown");
      expect(await focused(review)).toBe(true);
      await review.click();
      expect(await review.getAttribute("aria-current")).toBe("true");
      expect(await heading.textContent()).toBe("Review");
      expect(await widget.locator('button[tabindex="0"]').count()).toBe(1);
    }));

  componentTest({
    "number-stepper": ["click", "input"],
  }, "number stepper clamps bounds, updates disabled states, and announces selected count", () =>
    withPage({}, async (page) => {
      const widget = specimen(page, "number-stepper");
      const input = widget.getByRole("spinbutton", { name: "Team seats" });
      const dec = widget.getByRole("button", { name: "Decrease team seats" });
      const inc = widget.getByRole("button", { name: "Increase team seats" });
      const status = widget.getByRole("status");
      expect(await input.inputValue()).toBe("3");
      await dec.click();
      await dec.click();
      expect(await input.inputValue()).toBe("1");
      expect(await dec.isDisabled()).toBe(true);
      expect(await status.textContent()).toBe("1 seat selected");
      await inc.click();
      expect(await input.inputValue()).toBe("2");
      expect(await dec.isDisabled()).toBe(false);
      await input.fill("99");
      await input.dispatchEvent("change");
      expect(await input.inputValue()).toBe("10");
      expect(await inc.isDisabled()).toBe(true);
      expect(await status.textContent()).toBe("10 seats selected");
    }));

  componentTest({
    "collapsible-sidebar": ["click"],
  }, "collapsible sidebar toggles aria-expanded, panel visibility, and live status", () =>
    withPage({}, async (page) => {
      const widget = specimen(page, "collapsible-sidebar");
      const toggle = widget.getByRole("button", { name: "Toggle sidebar" });
      const nav = widget.locator("#collapsible-nav-panel");
      const status = widget.getByRole("status");
      expect(await toggle.getAttribute("aria-expanded")).toBe("true");
      expect(await nav.isVisible()).toBe(true);
      await toggle.click();
      expect(await toggle.getAttribute("aria-expanded")).toBe("false");
      expect(await nav.isHidden()).toBe(true);
      expect(await status.textContent()).toBe("Sidebar collapsed");
      await toggle.click();
      expect(await toggle.getAttribute("aria-expanded")).toBe("true");
      expect(await nav.isVisible()).toBe(true);
      expect(await status.textContent()).toBe("Sidebar expanded");
    }));

  componentTest({
    "undo-toast": ["click"],
  }, "undo toast archives safely, moves focus to Undo, and restores both item and focus", () =>
    withPage({}, async (page) => {
      const widget = specimen(page, "undo-toast");
      const item = widget.locator("[data-undo-item]");
      const archive = widget.getByRole("button", { name: "Archive item" });
      const bar = widget.locator("[data-undo-bar]");
      const undo = widget.getByRole("button", { name: "Undo" });
      const status = widget.getByRole("status");
      await archive.click();
      expect(await item.isHidden()).toBe(true);
      expect(await bar.isVisible()).toBe(true);
      expect(await focused(undo)).toBe(true);
      expect(await status.textContent()).toBe("Item archived.");
      await undo.click();
      expect(await bar.isHidden()).toBe(true);
      expect(await item.isVisible()).toBe(true);
      expect(await focused(archive)).toBe(true);
    }));

  componentTest({
    "reading-progress": ["scroll"],
  }, "reading progress synchronizes progressbar and percentage output on scroll", () =>
    withPage({}, async (page) => {
      const widget = specimen(page, "reading-progress");
      const scroller = widget.locator("[data-reading-scroll]");
      const bar = widget.locator("progress");
      const output = widget.locator("output");
      expect(await output.textContent()).toBe("0%");
      await scroller.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        el.dispatchEvent(new Event("scroll"));
      });
      expect(await output.textContent()).toBe("100%");
      expect(await bar.getAttribute("value")).toBe("100");
    }));

  test("reduced motion disables transitions for open dialogs, drawer, backdrop and disclosure", () =>
    withPage({}, async (page) => {
      for (const id of ["modal", "drawer", "bottom-sheet"]) {
        const dialog = specimen(page, id).locator("dialog");
        await dialog.evaluate(el => (el as HTMLDialogElement).showModal());
        expect(await dialog.evaluate(el => [
          getComputedStyle(el).transitionProperty,
          getComputedStyle(el, "::backdrop").transitionProperty,
        ])).toEqual(["none", "none"]);
        await dialog.evaluate(el => (el as HTMLDialogElement).close());
      }
      expect(await page.locator(".k-disclosure > summary").first()
        .evaluate(el => getComputedStyle(el).transitionProperty)).toBe("none");
    }));

  test("entry transitions use only opacity and transform, with no animated disclosure border", () =>
    withPage({ reducedMotion: "no-preference" }, async (page) => {
      for (const [id, expected] of [["modal", "opacity, transform"], ["drawer", "opacity"]]) {
        const dialog = specimen(page, id!).locator("dialog");
        await dialog.evaluate(el => (el as HTMLDialogElement).showModal());
        expect(await dialog.evaluate(el => [
          getComputedStyle(el).transitionProperty,
          getComputedStyle(el, "::backdrop").transitionProperty,
        ])).toEqual([expected!, "opacity"]);
        await dialog.evaluate(el => (el as HTMLDialogElement).close());
      }
      expect(await page.locator(".k-disclosure > summary").first()
        .evaluate(el => getComputedStyle(el).transitionDuration)).toBe("0s");
    }));

  componentTest({
    "copy-code-block": ["click"],
  }, "copy code block copies snippet to clipboard and announces confirmation", () =>
    withPage({ permissions: ["clipboard-read", "clipboard-write"] }, async (page) => {
      const widget = specimen(page, "copy-code-block");
      const btn = widget.getByRole("button", { name: "Copy snippet" });
      const status = widget.getByRole("status");
      await btn.scrollIntoViewIfNeeded();
      const measure = async () => Promise.all([widget, btn].map(async node => {
        const { width, height } = (await node.boundingBox())!;
        return { width, height };
      }));
      const before = await measure();
      await btn.click();
      await status.filter({ hasText: "Copied snippet" }).waitFor();
      expect(await status.textContent()).toBe("Copied snippet");
      expect(await btn.getAttribute("data-copy-state")).toBe("copied");
      expect(await measure()).toEqual(before);
      const clip = await page.evaluate(() => navigator.clipboard.readText());
      expect(clip).toContain("npx -y -p @sakimyto/kiku -p playwright-core kiku verify");
    }));

  test("copy-code-block ignores stale clipboard successes and failures", () =>
    withPage({}, page => expectLatestCopyResult(
      specimen(page, "copy-code-block").locator("[data-copy-code-btn]"),
      '#example-copy-code-block [role="status"]', "Copied snippet", "Copy unavailable",
    )));

  test("starter copy paint changes are immediate before, during and after feedback", () =>
    withPage({ reducedMotion: "no-preference", permissions: ["clipboard-read", "clipboard-write"] }, async page => {
      const time = new Date("2026-01-01T00:00:00Z");
      await page.clock.install({ time });
      await page.clock.pauseAt(new Date(time.getTime() + 1000));
      for (const [id, selector] of [["copy", "[data-copy-text]"], ["copy-code-block", "[data-copy-code-btn]"]] as const) {
        const button = specimen(page, id).locator(selector);
        const transition = () => button.evaluate(el => getComputedStyle(el).transitionProperty);
        const expectMotion = async () => {
          expect(await transition()).toBe("transform");
          await page.emulateMedia({ reducedMotion: "reduce" });
          expect(await transition()).toBe("none");
          await page.emulateMedia({ reducedMotion: "no-preference" });
        };
        await expectMotion();
        await button.click();
        await button.and(page.locator('[data-copy-state="copied"]')).waitFor();
        await expectMotion();
        await page.clock.runFor(1800);
        expect(await button.getAttribute("data-copy-state")).toBeNull();
        await expectMotion();
      }
    }));

  test("failed clipboard writes clear success immediately without resizing the starter widgets", () =>
    withPage({ viewport: { width: 320, height: 812 }, permissions: ["clipboard-read", "clipboard-write"] }, async (page) => {
      await page.addStyleTag({ content: "html { font-size: 200%; }" });
      const time = new Date("2026-01-01T00:00:00Z");
      await page.clock.install({ time });
      await page.clock.pauseAt(new Date(time.getTime() + 1000));
      for (const [id, buttonSelector, statusSelector, success, failure] of [
        ["copy", "[data-copy-text]", "#copy-status", "Copied to clipboard.", "Could not copy to clipboard."],
        ["copy-code-block", "[data-copy-code-btn]", '[role="status"]', "Copied snippet", "Copy unavailable"],
      ] as const) {
        const widget = specimen(page, id);
        const button = widget.locator(buttonSelector);
        const status = widget.locator(statusSelector);
        const height = () => widget.evaluate(el => el.getBoundingClientRect().height);
        const before = await height();
        expect(await status.textContent()).toBe("");
        await button.click();
        await status.filter({ hasText: success }).waitFor();
        expect(await status.textContent()).toBe(success);
        expect(await button.getAttribute("data-copy-state")).toBe("copied");
        expect(await height()).toBe(before);
        await page.evaluate(() => {
          Object.defineProperty(navigator.clipboard, "writeText", {
            configurable: true, value: () => Promise.reject(new Error("Clipboard denied")),
          });
        });
        await button.click();
        await status.filter({ hasText: failure }).waitFor();
        expect(await status.textContent()).toBe(failure);
        expect(await button.getAttribute("data-copy-state")).toBeNull();
        expect(await height()).toBe(before);
        await page.evaluate(() => Reflect.deleteProperty(navigator.clipboard, "writeText"));
      }
    }));

  for (const theme of ["light", "dark"] as const) {
    test(`rendered audited borders meet >= 3:1 contrast in ${theme} theme`, async () => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, reducedMotion: "reduce" });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(2500);
        await page.goto(url(`?theme=${theme}`));

        const assertBorderContrast = async (selector: string, edge: "top" | "left" = "top", innerSelector?: string) => {
          const measured = await page.evaluate(({ selector, edge, innerSelector }) => {
            const el = document.querySelector<HTMLElement>(selector);
            if (!el) throw new Error(`Missing element: ${selector}`);
            const style = getComputedStyle(el);
            const borderWidth = parseFloat(edge === "top" ? style.borderTopWidth : style.borderLeftWidth);
            const borderColor = edge === "top" ? style.borderTopColor : style.borderLeftColor;
            const findOpaqueBg = (start: Element | null): string => {
              for (let cur: Element | null = start; cur; cur = cur.parentElement) {
                const bg = getComputedStyle(cur).backgroundColor;
                if (!bg || bg === "transparent" || bg === "rgba(0, 0, 0, 0)") continue;
                const rgbaMatch = bg.match(/rgba\([^)]+,\s*([0-9.]+)\)/);
                if (rgbaMatch && parseFloat(rgbaMatch[1]!) < 0.99) continue;
                return bg;
              }
              return getComputedStyle(document.body).backgroundColor;
            };
            const innerTarget = innerSelector ? el.querySelector(innerSelector) : el;
            return {
              borderWidth,
              borderColor,
              innerBg: findOpaqueBg(innerTarget),
              outerBg: findOpaqueBg(el.parentElement),
            };
          }, { selector, edge, innerSelector });
          expect(measured.borderWidth, `${theme} ${selector} borderWidth`).toBeGreaterThanOrEqual(1);
          const borderRgba = parseCssColor(measured.borderColor).rgba;
          const innerRatio = contrastRatio(borderRgba, parseCssColor(measured.innerBg).rgba);
          const outerRatio = contrastRatio(borderRgba, parseCssColor(measured.outerBg).rgba);
          expect(innerRatio, `${theme} ${selector} inner border contrast`).toBeGreaterThanOrEqual(3);
          expect(outerRatio, `${theme} ${selector} outer border contrast`).toBeGreaterThanOrEqual(3);
        };

        await assertBorderContrast("#example-carousel .k-carousel", "top", ".k-slide");
        await assertBorderContrast("#example-resizable-split-pane .k-split-panel");
        await assertBorderContrast("#example-sticky-action-bar .k-settings-scroll");
        await assertBorderContrast("#example-sticky-action-bar .k-sticky-actions");
        await assertBorderContrast("#example-diff-view .k-diff");
        await assertBorderContrast("#example-kbd-shortcut .k-chord > kbd");
        await assertBorderContrast("#example-timeline .k-timeline", "left");

        await page.locator("#example-split-button [popovertarget]").click();
        await page.locator("#example-split-button .k-popover:popover-open").waitFor();
        await assertBorderContrast("#example-split-button .k-popover");
        await page.keyboard.press("Escape");

        await page.locator('#example-action-menu button[aria-haspopup="menu"]').click();
        await page.locator("#example-action-menu .k-menu").waitFor({ state: "visible" });
        await assertBorderContrast("#example-action-menu .k-menu");
        await page.keyboard.press("Escape");

        await page.locator('#example-dialog-enhancement button[command="show-modal"]').click();
        const dialogLoc = page.locator("#example-dialog-enhancement .k-dialog[open]");
        await dialogLoc.waitFor({ state: "visible" });
        await assertBorderContrast("#example-dialog-enhancement .k-dialog");

        const dialogInfo = await dialogLoc.evaluate((el) => {
          const s = getComputedStyle(el);
          const bd = getComputedStyle(el, "::backdrop");
          const bodyBg = getComputedStyle(document.body).backgroundColor;
          const r = el.getBoundingClientRect();
          return {
            borderColor: s.borderTopColor,
            backdropColor: bd.backgroundColor,
            bodyBg,
            rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
          };
        });
        const dialogBorder = parseCssColor(dialogInfo.borderColor).rgba;
        const backdropFg = parseCssColor(dialogInfo.backdropColor).rgba;
        const backdropBg = parseCssColor(dialogInfo.bodyBg).rgba;
        const compositedBackdrop = {
          r: backdropFg.r * backdropFg.a + backdropBg.r * (1 - backdropFg.a),
          g: backdropFg.g * backdropFg.a + backdropBg.g * (1 - backdropFg.a),
          b: backdropFg.b * backdropFg.a + backdropBg.b * (1 - backdropFg.a),
          a: 1,
        };
        expect(
          contrastRatio(dialogBorder, compositedBackdrop),
          `${theme} .k-dialog border vs composited ::backdrop`,
        ).toBeGreaterThanOrEqual(3);

        const decoded = decodePngRgba(new Uint8Array(await page.screenshot({ animations: "disabled" })));
        expect(decoded).not.toBeNull();
        const px = (x: number, y: number) => {
          const ix = Math.min(decoded!.width - 1, Math.max(0, Math.round(x)));
          const iy = Math.min(decoded!.height - 1, Math.max(0, Math.round(y)));
          const off = (iy * decoded!.width + ix) * 4;
          return { r: decoded!.rgba[off]!, g: decoded!.rgba[off + 1]!, b: decoded!.rgba[off + 2]!, a: 1 };
        };
        const { rect } = dialogInfo;
        const midX = rect.left + rect.width / 2;
        const midY = rect.top + rect.height / 2;
        const edges = [
          ["top", px(midX, rect.top + 4), px(midX, rect.top - 2)],
          ["right", px(rect.right - 4, midY), px(rect.right + 2, midY)],
          ["bottom", px(midX, rect.bottom - 4), px(midX, rect.bottom + 2)],
          ["left", px(rect.left + 4, midY), px(rect.left - 2, midY)],
        ] as const;
        for (const [edgeName, innerPixel, outerPixel] of edges) {
          expect(contrastRatio(dialogBorder, innerPixel), `${theme} .k-dialog ${edgeName} inner pixel contrast`).toBeGreaterThanOrEqual(3);
          expect(contrastRatio(dialogBorder, outerPixel), `${theme} .k-dialog ${edgeName} outer pixel contrast`).toBeGreaterThanOrEqual(3);
        }
        await page.keyboard.press("Escape");
      } finally {
        await context.close();
      }
    });
  }

  for (const theme of ["light", "dark"] as const) {
    for (const viewport of ["375x812", "1280x800"] as const) {
      test(`oracle verifies the built starter in ${theme} at ${viewport}`, async () => {
        const contract = await parseContractBoundary({ contractPath: join(root, "kiku.contract.ts") });
        const report = await engine.verify({
          url: url(`?theme=${theme}`), contract, viewports: [viewport], timeoutBudgetMs: 15000,
        });
        expect(report.violations).toEqual([]);
        expect(report.partial).toBe(false);
        expect(report.summary).toMatchObject({ passed: true, errorCount: 0, warningCount: 0, skippedComplexBackgroundCount: 0 });
      }, 20_000);
    }
  }
});
