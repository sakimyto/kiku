import { join } from "node:path";
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as playwright from "playwright-core";
import { KikuOracleEngine } from "../src/oracle.ts";

function tabs(key: string, response: string, orientation = "horizontal", second = "id=b") {
  return `<!doctype html><style>button{width:100px;height:50px}</style>
  <main><div role="tablist" aria-label="Panels" aria-orientation="${orientation}">
  <button role="tab" aria-selected="true" id=a>Alpha</button>
  <button role="tab" aria-selected="false" tabindex="-1" ${second}>Bravo</button></div>
  <button id=other>Outside</button></main>
  <script>
  const first=document.querySelector("#a"), next=first.nextElementSibling;
  first.onkeydown=e=>{if(e.key==="${key}"){e.preventDefault(); ${response}}};
  </script>`;
}

for (const browser of ["chromium", "firefox", "webkit"] as const) {
  if (
    browser !== "chromium" &&
    !existsSync(playwright[browser].executablePath()) &&
    process.env.CI_ALL_ENGINES !== "1"
  )
    continue;
  test(`${browser}: only a comparable tab movement can clear a failed arrow key`, async () => {
    const engine = new KikuOracleEngine({ browser });
    let html = "";
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(html, { headers: { "Content-Type": "text/html" } }),
    });
    const inspect = (body: string, path = "/") => {
      html = body;
      return engine.verify({
        url: server.url.origin + path,
        targetSelector: "#a",
        viewports: ["900x700"],
        timeoutBudgetMs: 6000,
      });
    };
    const move = "first.tabIndex=-1; next.tabIndex=0; next.focus()";
    try {
      for (const [orientation, key] of [
        ["horizontal", "ArrowRight"],
        ["vertical", "ArrowDown"],
      ] as const) {
        const check = (handler: string) => inspect(tabs(key, handler, orientation), "/" + orientation);
        // No prior failure is available to trigger the recheck safeguard.
        const first = await check("setTimeout(() => {}, 800)");
        expect(first.partial, JSON.stringify({
          browser, orientation, reasons: first.partialReasons, states: first.summary.statesExplored,
          elapsed: first.durationMs, findings: first.violations.map(v => v.code),
        })).toBe(true);
        expect(first.partialReasons).toContain("tab-navigation-incomplete");
        expect(first.violations).toEqual([]);
        expect(first.delta).toBeUndefined();
        const broken = await check("");
        expect(broken.delta).toBeUndefined();
        expect(broken.partial).toBe(false);
        expect(broken.violations.map((v) => [v.code, v.measured.key])).toEqual([
          ["KEYBOARD_NAV_BROKEN", key],
        ]);
        const id = broken.violations[0]!.id;
        for (const unavailable of [
          tabs(key, "", orientation, "id=b disabled"),
          tabs(key, "", orientation, 'id=b aria-disabled="true"'),
          tabs(key, "", orientation, "id=b hidden"),
          tabs(key, "next.remove()", orientation),
          tabs(key, "setTimeout(()=>next.focus(), 800)", orientation),
          tabs(key, move, orientation).replace("<main>", '<main dir="rtl">'),
          orientation === "horizontal" ? tabs("ArrowDown", move, "vertical") : tabs("ArrowRight", move),
        ]) {
          const skipped = await inspect(unavailable, "/" + orientation);
          expect(skipped.partialReasons).toContain("overlay-recheck-incomplete");
          expect(skipped.delta).toBeUndefined();
          expect(skipped.violations.filter((v) => v.code === "KEYBOARD_NAV_BROKEN")).toEqual([]);
        }
        const outside = await check('document.getElementById("other").focus()');
        expect(outside.delta?.remaining).toEqual([id]);
        const fixed = await check(`setTimeout(()=>{ ${move} }, 50)`);
        expect(fixed.violations).toEqual([]);
        expect(fixed.delta).toEqual({ fixed: [id], remaining: [], newlyIntroduced: [] });
      }
      const covered = tabs("ArrowRight", move) + '<div style="position:fixed;inset:0;z-index:10;background:#888"></div>';
      const blocked = await inspect(covered, "/covered");
      expect(blocked.partialReasons).toEqual(["trigger-click-failed"]);
      expect(blocked.violations).toEqual([]);
      const visible = await inspect(tabs("ArrowRight", move), "/covered");
      expect(visible.partial).toBe(false);
      expect(visible.violations).toEqual([]);
      expect(visible.delta).toBeUndefined();
    } finally {
      server.stop(true);
      await engine.close();
    }
  }, 35000);
}

for (const browser of ["firefox", "webkit"] as const) {
  if (!existsSync(playwright[browser].executablePath()) && process.env.CI_ALL_ENGINES !== "1") continue;
  test(`${browser}: a missed click or arrow cannot certify a tab`, async () => {
    const engine = new KikuOracleEngine({ browser });
    let handler = "setTimeout(() => {}, 800)";
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch: req => new Response(new URL(req.url).pathname === "/combo"
        ? '<!doctype html><input id=a role="combobox" aria-expanded="false" aria-autocomplete="list" value="abc">'
        : tabs("ArrowRight", handler), { headers: { "Content-Type": "text/html" } }),
    });
    let attempts = 0;
    let mode = "";
    try {
      const driver = await engine.ensureBrowser<playwright.Browser>();
      const newContext = driver.newContext.bind(driver);
      driver.newContext = async options => {
        const context = await newContext(options);
        context.on("page", page => {
          const locate = page.locator.bind(page);
          page.locator = (selector, options) => {
            const locator = locate(selector, options);
            const first = locator.first.bind(locator);
            locator.first = () => {
              const target = first();
              const click = target.click.bind(target);
              target.click = async options => {
                attempts++;
                if (mode === "pointer") await target.dispatchEvent("mousedown", { button: 0 });
                if (mode === "replaced") await target.evaluate(el => el.replaceWith(el.cloneNode(true)));
                if (["timeout", "pointer", "replaced"].includes(mode) || (mode === "cold" && attempts === 1)) {
                  throw Object.assign(new Error("Controlled driver timeout"), { name: "TimeoutError" });
                }
                return click(options);
              };
              return target;
            };
            return locator;
          };
          const press = page.keyboard.press.bind(page.keyboard);
          page.keyboard.press = async (key, options) => {
            if (mode === "lost" && key === "ArrowRight") return;
            return press(key, options);
          };
        });
        return context;
      };
      const check = async (nextMode: string, path = "/") => {
        attempts = 0;
        mode = nextMode;
        return engine.verify({
          url: server.url.origin + path, targetSelector: "#a", viewports: ["900x700"], timeoutBudgetMs: 6000,
        });
      };
      const combo = await check("cold", "/combo");
      expect({ attempts, partial: combo.partial, states: combo.summary.statesExplored }).toEqual({
        attempts: 2, partial: false, states: 1,
      });
      const cold = await check("cold");
      expect({ attempts, reasons: cold.partialReasons, findings: cold.violations }).toEqual({
        attempts: 2, reasons: ["tab-navigation-incomplete"], findings: [],
      });
      handler = "";
      const lost = await check("lost");
      expect(lost.partialReasons).toEqual(["tab-navigation-incomplete"]);
      expect(lost.violations).toEqual([]);
      const broken = await check("normal");
      expect(broken.delta).toBeUndefined();
      expect(broken.violations.map(v => v.code)).toEqual(["KEYBOARD_NAV_BROKEN"]);
      handler = "next.focus()";
      for (const [step, count] of [["timeout", 2], ["pointer", 1], ["replaced", 1], ["lost", 1]] as const) {
        const result = await check(step);
        expect(attempts, step).toBe(count);
        expect(result.partialReasons, step).toEqual([step === "lost" ? "overlay-recheck-incomplete" : "trigger-click-failed"]);
        expect(result.delta, step).toBeUndefined();
        expect(result.violations, step).toEqual([]);
      }
      expect((await check("normal")).delta?.fixed).toEqual([broken.violations[0]!.id]);
    } finally {
      await engine.close();
      server.stop(true);
    }
  }, 25000);
}

test("focus and tab repairs on the same page require independent evidence", async () => {
  const engine = new KikuOracleEngine();
  let html = "";
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(html, { headers: { "Content-Type": "text/html" } }),
  });
  const inspect = (response: string, style: string) => {
    html = tabs("ArrowRight", response).replace("<main>", `<style>
      main{margin-top:180px} #buy{position:absolute;top:14px;left:40px}
      #bar{position:fixed;inset:0 0 auto;height:72px;background:#163928;z-index:4}
      ${style}</style><button id="buy">Pay</button><div id="bar"></div><main>`) +
      `<script>next.onkeydown=e=>{if(e.key==="ArrowRight"){e.preventDefault(); first.focus()}}</script>`;
    return engine.verify({ url: server.url.href, viewports: ["900x700"], timeoutBudgetMs: 6000 });
  };
  try {
    const before = await inspect("", "");
    const focus = before.violations.find(v => v.code === "FOCUS_OBSCURED")!.id;
    const tab = before.violations.find(v => v.code === "KEYBOARD_NAV_BROKEN")!.id;
    expect(before.violations).toHaveLength(2);
    const hidden = await inspect("next.focus()", "#buy{display:none}");
    expect(hidden.partialReasons).toContain("focus-recheck-incomplete");
    expect(hidden.delta).toBeUndefined();
    const visible = "#buy{top:90px}";
    const pending = await inspect("setTimeout(() => {}, 800)", visible);
    expect(pending.partialReasons).toContain("overlay-recheck-incomplete");
    expect(pending.delta).toBeUndefined();
    expect((await inspect("", visible)).delta).toEqual({ fixed: [focus], remaining: [tab], newlyIntroduced: [] });
    expect((await inspect("next.focus()", visible)).delta).toEqual({ fixed: [tab], remaining: [], newlyIntroduced: [] });
  } finally {
    server.stop(true);
    await engine.close();
  }
}, 30000);

test("fresh CLI verification exits 3 when tab navigation remains pending", async () => {
  const html = tabs("ArrowRight", "setTimeout(() => {}, 800)");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(html, { headers: { "Content-Type": "text/html" } }),
  });
  const cwd = mkdtempSync(join(tmpdir(), "kiku-tab-cli-"));
  try {
    const cli = Bun.spawn(
      [
        process.execPath,
        "--no-env-file",
        join(import.meta.dir, "../src/cli.ts"),
        "verify",
        server.url.href,
        "--manifest",
        join(cwd, "kiku.manifest.json"),
        "--target",
        "#a",
        "--viewports",
        "900x700",
        "--budget",
        "6000",
        "--format",
        "json",
      ],
      { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" }
    );
    const [status, out, err] = await Promise.all([
      cli.exited,
      new Response(cli.stdout).text(),
      new Response(cli.stderr).text(),
    ]);
    expect(status, err).toBe(3);
    expect(existsSync(join(cwd, "last-oracle.json"))).toBe(false);
    expect(JSON.parse(out)).toMatchObject({
      partial: true,
      partialReasons: ["tab-navigation-incomplete"],
      violations: [],
    });
  } finally {
    server.stop(true);
    rmSync(cwd, { recursive: true, force: true });
  }
}, 15000);
