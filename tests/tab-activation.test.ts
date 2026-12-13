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
        expect(first.partial).toBe(true);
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
    } finally {
      server.stop(true);
      await engine.close();
    }
  }, 35000);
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
