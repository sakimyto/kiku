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
      const first = await check();
      expect(first.partial).toBe(false);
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
        expect((await check()).delta?.remaining.slice().sort()).toEqual([...ids].sort());
        html = fixture('if(e.key==="End")e.preventDefault()');
        const half = await check();
        const idFor = (key: string) => first.violations.filter((v) => v.measured.key === key).map((v) => v.id);
        expect(half.delta).toEqual({ fixed: idFor("Home"), remaining: idFor("End"), newlyIntroduced: [] });
        html = fixture("");
        expect((await check()).delta).toEqual({ fixed: idFor("End"), remaining: [], newlyIntroduced: [] });
      }
      for (const [i, control] of [
        fixture(""),
        fixture(stuck, 'value=""'),
        fixture(stuck, 'value="text" readonly'),
        fixture(stuck, 'value="text" type="password"'),
        fixture(stuck).replace('aria-autocomplete="list"', 'aria-autocomplete="inline"'),
        fixture('e.preventDefault();input.setAttribute("aria-expanded","true")'),
        fixture('e.preventDefault();input.value="updated"'),
        fixture(
          'e.preventDefault();setTimeout(()=>{const n=e.key==="Home"?0:input.value.length;input.setSelectionRange(n,n)},55)'
        ),
      ].entries()) {
        html = control;
        const result = await check("/control" + i);
        expect(
          result.violations.filter((v) => v.code === "KEYBOARD_NAV_BROKEN"),
          "control " + i
        ).toEqual([]);
      }
    } finally {
      await engine.close();
      server.stop(true);
    }
  }, 60_000);
}
