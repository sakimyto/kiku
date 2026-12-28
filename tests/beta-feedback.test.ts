import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (path: string) => readFileSync(join(import.meta.dir, "..", path), "utf8");
type Field = {
  id?: string;
  type: string;
  attributes: { options?: (string | { required: boolean; label: string })[]; value?: string; default?: number };
  validations?: { required?: boolean };
};

test("the public beta form takes only categorical answers with explicit public consent", () => {
  const form = Bun.YAML.parse(read(".github/ISSUE_TEMPLATE/beta.yml")) as { body: Field[]; title: string };
  expect(form.title).toBe("[beta] UI interaction");
  expect(form.body.map(f => f.type)).toEqual(["markdown", "dropdown", "dropdown", "dropdown", "dropdown", "checkboxes"]);
  expect(form.body[0]?.attributes.value).toContain("security/advisories/new");
  for (const field of form.body.slice(1, -1)) {
    expect(field.attributes.default).toBeUndefined();
    expect(field.validations?.required).toBe(true);
    expect(field.attributes.options!.length).toBeGreaterThan(1);
  }
  const confirmations = form.body.at(-1)!.attributes.options!;
  expect(confirmations).toHaveLength(2);
  for (const option of confirmations) expect(option).toMatchObject({ required: true });
  expect(JSON.stringify(confirmations)).toContain("投稿者名");
  expect(JSON.stringify(confirmations)).toContain("username");
});

test("both beta entry points offer a local copy action, with no report data in the URL", async () => {
  const { betaFeedback } = await import("../site/beta-feedback.ts");
  const href = "https://github.com/sakimyto/kiku/issues/new?template=beta.yml";
  for (const lang of ["en", "ja"] as const) {
    const { html, prompt } = betaFeedback(lang);
    expect(html.match(/href="[^"]+"/g)).toEqual([`href="${href}"`]);
    expect(html).toContain("data-copy-text=");
    expect(html).not.toMatch(/<form|<script|onclick=|<input/);
    expect(html).toContain(lang === "ja" ? "投稿者名" : "username");
    expect(prompt).toContain(lang === "ja" ? "明示" : "explicit");
    expect(prompt).toContain(lang === "ja" ? "再送" : "retry");
    expect(prompt).toContain("sakimyto/kiku");
    expect(prompt).toContain(".github/ISSUE_TEMPLATE/beta.yml");
    expect(prompt).toContain("URL");
    expect(read(lang === "ja" ? "README.ja.md" : "README.md")).toContain(href);
  }
});

test("copying an AI request neither sends data nor includes page content", async () => {
  const { betaFeedback } = await import("../site/beta-feedback.ts");
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ headless: true });
  try {
    for (const lang of ["en", "ja"] as const) {
      const page = await browser.newPage();
      const { html, prompt } = betaFeedback(lang);
      const requests: string[] = [];
      await page.route("**/*", route => {
        requests.push(route.request().method());
        return route.abort();
      });
      await page.setContent('<div>private-fixture</div><textarea>private-input</textarea>' + html);
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", {
          value: { writeText: async (text: string) => { document.title = text; } },
        });
      });
      await page.addScriptTag({ content: read("design-system/starter/patterns.js") });
      await page.locator("#beta button").click();
      await page.locator('#beta [data-copy-state="copied"]').waitFor({ timeout: 1500 });
      expect(await page.title()).toBe(prompt);
      expect(prompt).not.toContain("private-");
      expect(requests).toEqual([]);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}, 15_000);

test("the demos use npm latest and keep the version check out of the public report prompt", async () => {
  const { betaFeedback } = await import("../site/beta-feedback.ts");
  const command = "npx -y @sakimyto/kiku@latest --version";
  for (const lang of ["en", "ja"] as const) {
    const { html, md, prompt } = betaFeedback(lang);
    const readme = read(lang === "ja" ? "README.ja.md" : "README.md");
    for (const surface of [html, md, readme]) {
      expect(surface).toContain(command);
      expect(surface).not.toMatch(/@sakimyto\/kiku@beta|0\.1\.11-beta\.0/);
    }
    expect(prompt).not.toContain(command);
  }
});

test("the stable demo copies the visible, pinned Chromium commands without executing or posting them", async () => {
  const { betaFeedback } = await import("../site/beta-feedback.ts");
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ headless: true });
  try {
    for (const lang of ["en", "ja"] as const) {
      const { html, md } = betaFeedback(lang);
      const page = await browser.newPage({ viewport: { width: 320, height: 812 } });
      const requests: string[] = [];
      await page.route("**/*", route => {
        requests.push(route.request().method());
        return route.abort();
      });
      await page.setContent(html);
      const demo = page.locator("#beta-demo");
      expect(await demo.count()).toBe(1);
      const commands = (await demo.locator("code").allTextContents()).join("\n");
      expect(commands).toBe("npx -y playwright-core@1.65.2 install chromium\nnpx -y --package=@sakimyto/kiku@latest --package=playwright-core@1.65.2 kiku verify https://kiku.sakimyto.com/demo-broken --block-mutations always --budget 6000 --format pretty");
      expect(await demo.innerText()).toContain("FOCUS_TRAP_ESCAPE");
      expect(md).toContain(commands);
      expect(read(lang === "ja" ? "README.ja.md" : "README.md")).toContain(commands);
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", {
          value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } },
        });
      });
      await page.addScriptTag({ content: read("design-system/starter/patterns.js") });
      await demo.getByRole("button").click();
      await demo.locator('[data-copy-state="copied"]').waitFor({ timeout: 1500 });
      expect(await page.locator("html").getAttribute("data-copied")).toBe(commands);
      const repair = page.locator("#beta-repair");
      const local = 'npx -y --package=@sakimyto/kiku@latest --package=playwright-core@1.65.2 --call "playwright-core install chromium && kiku demo"';
      expect(await repair.locator("code").textContent()).toBe(local);
      expect(await repair.innerText()).toContain("1 → 1 → 0");
      expect(await repair.innerText()).toContain(lang === "ja" ? "終了コードは 0" : "exit code 0");
      expect(md).toContain("1 → 1 → 0");
      expect(md).toContain(local);
      const readme = read(lang === "ja" ? "README.ja.md" : "README.md");
      expect(readme).toContain(local);
      expect(readme).toContain("1 → 1 → 0");
      await repair.getByRole("button").click();
      await repair.locator('[data-copy-state="copied"]').waitFor({ timeout: 1500 });
      expect(await page.locator("html").getAttribute("data-copied")).toBe(local);
      expect(requests).toEqual([]);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}, 15_000);
