import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import * as playwright from "playwright-core";
import { KikuOracleEngine } from "../src/oracle.ts";

function fixture(handler: string, attrs = 'value="private-fixture"') {
  return `<!doctype html><style>input{width:250px;height:50px}</style>
    <main><input id="search" aria-label="Search" role="combobox" aria-autocomplete="list"
      aria-expanded="false" ${attrs}></main>
    <script>
      const input = document.querySelector("#search");
      input.onkeydown = e => {
        if (e.key !== "Home" && e.key !== "End") return;
        ${handler}
      };
    </script>`;
}

for (const browser of ["chromium", "firefox", "webkit"] as const) {
  if (
    browser !== "chromium" &&
    !existsSync(playwright[browser].executablePath()) &&
    process.env.CI_ALL_ENGINES !== "1"
  )
    continue;
  test(`${browser}: closed combobox editing follows the native caret and only observed keys can prove repair`, async () => {
    const engine = new KikuOracleEngine({ browser });
    const stuck = "e.preventDefault()";
    let html = fixture(stuck);
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(html, { headers: { "content-type": "text/html" } }),
    });
    const check = (path = "/") =>
      engine.verify({
        url: server.url.origin + path,
        targetSelector: "#search",
        viewports: ["900x700"],
        timeoutBudgetMs: 6000,
      });
    const checkComplete = async (step: string, path = "/") => {
      const result = await check(path);
      const { partialReasons, durationMs, summary } = result;
      const diagnostics = JSON.stringify({
        browser, step, partialReasons, durationMs, statesExplored: summary.statesExplored,
      });
      expect(result.partial, diagnostics).toBe(false);
      expect(summary.statesExplored, diagnostics).toBeGreaterThan(0);
      return result;
    };
    try {
      // Use a separate, uninstrumented native input as the reference on this platform.
      const native = await (await engine.ensureBrowser()).newPage();
      await native.setContent('<input value="xyz">');
      const supported: string[] = [];
      for (const key of ["Home", "End"]) {
        await native.locator("input").evaluate((el: HTMLInputElement) => {
          el.focus();
          el.setSelectionRange(1, 1);
        });
        await native.keyboard.press(key);
        if (
          (await native.evaluate(() => document.querySelector("input")!.selectionStart)) === (key === "Home" ? 0 : 3)
        )
          supported.push(key);
      }
      await native.close();
      if (browser === "chromium") expect(supported).toEqual(["Home", "End"]);
      const first = await checkComplete("blocked keys");
      expect(first.violations.map((v) => v.measured.key).sort()).toEqual([...supported].sort());
      expect(JSON.stringify(first)).not.toContain("private-fixture");
      for (const v of first.violations) {
        expect(v.code).toBe("KEYBOARD_NAV_BROKEN");
        expect(v.fixHint.suggestedActions.join(" ")).toContain(String(v.measured.key));
      }
      const ids = first.violations.map((v) => v.id);
      expect(new Set(ids).size).toBe(supported.length);
      if (ids.length) {
        for (html of [fixture("", 'value=""'), fixture("e.preventDefault();setTimeout(()=>input.select(),700)")]) {
          const skipped = await check();
          expect(skipped.partialReasons).toContain("overlay-recheck-incomplete");
          expect(skipped.delta).toBeUndefined();
        }
        html = fixture(stuck).replace("Search", "Updated label");
        expect((await checkComplete("updated label")).delta?.remaining.slice().sort()).toEqual([...ids].sort());
        html = fixture('if(e.key==="End")e.preventDefault()');
        const half = await checkComplete("Home repaired");
        const idFor = (key: string) => first.violations.filter((v) => v.measured.key === key).map((v) => v.id);
        expect(half.delta).toEqual({ fixed: idFor("Home"), remaining: idFor("End"), newlyIntroduced: [] });
        html = fixture("");
        expect((await checkComplete("both repaired")).delta).toEqual({ fixed: idFor("End"), remaining: [], newlyIntroduced: [] });
      }
      // A readonly combobox is excluded at discovery, so it cannot prove a clean interaction.
      html = fixture(stuck, 'value="text" readonly');
      const readonly = await check("/readonly");
      expect(readonly.partial).toBe(true);
      expect(readonly.partialReasons).toEqual(["widget-unavailable"]);
      expect(readonly.violations.filter(v => v.code === "KEYBOARD_NAV_BROKEN")).toEqual([]);

      for (const [name, control] of Object.entries({
        native: fixture(""),
        empty: fixture(stuck, 'value=""'),
        password: fixture(stuck, 'value="text" type="password"'),
        inline: fixture(stuck).replace('aria-autocomplete="list"', 'aria-autocomplete="inline"'),
        expanded: fixture('e.preventDefault();input.setAttribute("aria-expanded","true")'),
        changed: fixture('e.preventDefault();input.value="updated"'),
        delayed: fixture(
          'e.preventDefault();setTimeout(()=>{const n=e.key==="Home"?0:input.value.length;input.setSelectionRange(n,n)},55)'
        ),
      })) {
        html = control;
        const result = await checkComplete(name, "/" + name);
        expect(result.violations.filter(v => v.code === "KEYBOARD_NAV_BROKEN"), name).toEqual([]);
      }
    } finally {
      await engine.close();
      server.stop(true);
    }
  }, 60_000);
}
