import { expect, test } from "bun:test";
import { parseContractBoundary } from "../src/contract.ts";
import { KikuOracleEngine } from "../src/oracle.ts";

const mobile = "375x812";
const desktop = "1280x800";
const contract = await parseContractBoundary({
  contractInput: { inks: { body: { light: "#111", dark: "#eee" } } },
});

async function withPage(
  run: (engine: KikuOracleEngine, url: string, set: (html: string) => void) => Promise<void>,
  browser: "chromium" | "webkit" | "firefox" = "chromium"
) {
  let html = "";
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: () => new Response(html, { headers: { "Content-Type": "text/html" } }),
  });
  const engine = new KikuOracleEngine({ browser });
  try {
    await run(engine, server.url.href, value => { html = value; });
  } finally {
    await engine.close();
    server.stop(true);
  }
}

const drawer = `<button id="show" aria-controls="details" aria-expanded="false"
  onclick="details.hidden = !details.hidden; this.setAttribute('aria-expanded', !details.hidden)">Details</button>
  <section id="details" hidden><p id="price">Order total</p></section>`;

test("reordering widths cannot clear mobile dark contrast before or after opening a drawer", () =>
  withPage(async (engine, url, set) => {
    const page = `<!doctype html><style>
      body { color:#111; background:#fff }
      button { min-height:48px; min-width:80px }
      @media (max-width:600px) { .dark p { color:#eee } }
    </style><p id="summary">Order</p>${drawer}`;
    set(page);
    const verify = (viewports: string[]) => engine.verify({ url, viewports, contract, timeoutBudgetMs: 8000 });
    const first = await verify([mobile, desktop]);
    const broken = first.violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL");
    expect(broken.map(v => v.target.selector).sort()).toEqual(["#price", "#summary"]);
    expect(broken.find(v => v.target.selector === "#price")!.statePath.join(" ")).toContain("click(");
    for (const v of broken) {
      expect(v.statePath).toContain("theme:dark");
      expect(v.viewport).toBe(mobile);
    }
    const again = await verify([desktop, mobile]);
    expect(again.delta?.fixed).toEqual([]);
    for (const v of broken) expect(again.delta?.remaining).toContain(v.id);
    set(page.replace("#eee", "#111"));
    const fixed = await verify([desktop, mobile]);
    expect(fixed.delta?.fixed.slice().sort()).toEqual(broken.map(v => v.id).sort());
    expect(fixed.violations).toEqual([]);
  }), 30000);

test("the page can start in either explicit theme and the switch must remove the original class", () =>
  withPage(async (engine, url, set) => {
    for (const start of ["light", "dark"]) {
      const other = start === "dark" ? "light" : "dark";
      set(`<!doctype html><html class="app ${start}"><style>
        body { background:white; color:#111 }
        html.${other}:not(.${start}) #label { color:#eee }
      </style><p id="label">Cart total</p></html>`);
      const report = await engine.verify({ url: url + start, contract, viewports: [desktop] });
      const failure = report.violations.find(v => v.code === "COMPUTED_CONTRAST_FAIL");
      expect(failure?.statePath).toEqual(["initial", "theme:" + other]);
    }
  }), 15000);

test("hidden, disabled or unreachable text is not evidence of a theme repair", () =>
  withPage(async (engine, url, set) => {
    const page = `<!doctype html><style>
      body { color:#111; background:#fff }
      .dark p { color:#ddd }
    </style><p id="summary">Order</p>${drawer}`;
    const verify = () => engine.verify({ url, contract, viewports: [desktop], timeoutBudgetMs: 5000 });
    set(page);
    const first = await verify();
    const ids = first.violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL").map(v => v.id);
    expect(ids).toHaveLength(2);
    for (const change of [
      page + "<style>.dark #summary { display:none }</style>",
      page.replace('id="price"', 'id="price" aria-disabled="true"'),
      page.replace("onclick=", "data-was-click="),
      page.replace('id="price"', 'id="different"'),
    ]) {
      set(change);
      const unseen = await verify();
      expect(unseen.partialReasons).toContain("contrast-recheck-incomplete");
      expect(unseen.delta).toBeUndefined();
    }
    set(page.replace("#ddd", "#111"));
    expect((await verify()).delta?.fixed).toEqual(ids);
  }), 25000);

async function changesClient(engine: KikuOracleEngine, design?: typeof contract) {
  const { handleMcpRequest } = await import("../src/mcp.ts");
  return async function call(args: Record<string, unknown>) {
    const response = await handleMcpRequest(engine, { jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "kiku_verify", arguments: args } }, design);
    const result = response.result as { content: { text: string }[]; structuredContent: {
      findings?: { id: string; occurrences: number; fix?: { token: string; ratio: number } }[];
      recheck?: string; removed?: string[]; incomplete?: string[]; same?: boolean; errors?: number; warnings?: number;
    } };
    if (!result.structuredContent) throw Error(result.content[0]!.text);
    return result.structuredContent;
  };
}

test("one CSS variable clears the initial and revealed text in both themes through MCP", () =>
  withPage(async (engine, url, set) => {
    const css = `:root { --background:#fff; --foreground:#222; --muted-foreground:#767676 }
      [data-theme="dark"] { --background:#111; --foreground:#eee; --muted-foreground:#333 }
      body { color:var(--foreground); background:var(--background) }
      p { color:var(--background) }`;
    const design = await parseContractBoundary({ themeCssContent: css });
    const page = `<!doctype html><style>${css}</style><p id="summary">Order</p>${drawer}`;
    set(page);
    const call = await changesClient(engine, design);
    const first = await call({ url, format: "changes", viewports: [desktop] });
    expect(first.findings).toHaveLength(2);
    const ids = first.findings!.map(f => f.id);
    for (const f of first.findings!) {
      expect(f.occurrences).toBe(2);
      expect(f.fix?.token).toBe("var(--foreground)");
      expect(f.fix?.ratio).toBeGreaterThan(15);
    }
    expect(await call({ recheck: first.recheck })).toEqual({ same: true });
    const repaired = page.replace("p { color:var(--background)", "p { color:" + first.findings![0]!.fix!.token);
    set(repaired);
    const fixed = await call({ recheck: first.recheck });
    expect(fixed.removed?.slice().sort()).toEqual(ids.sort());
    expect(fixed.errors).toBe(0);
    expect(fixed.warnings).toBe(0);
    expect(await call({ recheck: fixed.recheck })).toEqual({ same: true });
    set(repaired.replace('id="price"', 'id="price" hidden'));
    const missing = await call({ recheck: first.recheck });
    expect(missing.incomplete).toContain("contrast-recheck-incomplete");
    expect(missing.removed).toBeUndefined();
  }), 30000);

test("incompatible backgrounds, transparent tokens and absent contracts cannot supply a patch", () =>
  withPage(async (engine, url, set) => {
    const { proposeRuntimeFixFromText } = await import("../src/propose-fix.ts");
    const palettes: (Record<string, string> | undefined)[] = [
      undefined,
      { primary: "transparent" },
      { day: "#111", night: "#eee" },
    ];
    for (const inks of palettes) {
      const design = inks && await parseContractBoundary({ contractInput: { inks } });
      set(`<!doctype html><style>body { background:white; color:#ccc }
        @media (max-width:600px) { body { background:black; color:#222 } }</style>
        <p id="label" class="text-slate-300">Cart total</p>`);
      const report = await engine.verify({ url, contract: design, viewports: [desktop, mobile] });
      const issue = report.violations.find(v => v.code === "COMPUTED_CONTRAST_FAIL")!;
      expect(issue.viewport).toBe([desktop, mobile].join(","));
      expect(issue.fixHint.suggestedActions.join(" ")).not.toContain("text-ink-");
      const proposed = proposeRuntimeFixFromText({ violation: issue, filePath: "cart.html", line: 1,
        sourceText: '<p id="label" class="text-slate-300">Cart total</p>' });
      expect(proposed.proposal.patchAvailable).toBe(false);
    }
  }), 15000);

test("a common token wins even when it is outside the first three choices for one theme", () =>
  withPage(async (engine, url, set) => {
    const design = await parseContractBoundary({ contractInput: { inks: {
      near1: { light: "#707070", dark: "#333" },
      near2: { light: "#666", dark: "#444" },
      near3: { light: "#555", dark: "#555" },
      joint: { light: "#222", dark: "#eee" },
    } } });
    set(`<!doctype html><style>body {background:white;color:#aaa} .dark body {background:black;color:#444}</style>
      <p id="copy">Pay now</p>`);
    const report = await engine.verify({ url, contract: design, viewports: [desktop] });
    const issue = report.violations.find(v => v.code === "COMPUTED_CONTRAST_FAIL")!;
    expect(issue.occurrences).toBe(2);
    expect(issue.fixHint.contrast?.token).toBe("text-ink-joint");
    expect(issue.fixHint.suggestedActions.join(" ")).not.toContain("near");
  }), 15000);

test("a split Tailwind repair uses a measured token for each theme", () =>
  withPage(async (engine, url, set) => {
    const design = await parseContractBoundary({ contractInput: { inks: {
      body: { light: "#111", dark: "#eee" }, muted: { light: "#aaa", dark: "#222" }
    } } });
    const tag = '<p id="copy" class="text-ink-faint text-sm">Pay now</p>';
    const style = String.raw`<!doctype html><style>
      body { background:white }
      .text-ink-faint { color:#aaa }
      .text-ink-body { color:#111 }
      .dark .text-ink-body { color:#eee }
      .dark .dark\:text-ink-muted { color:#222 }
    </style>`;
    set(style + tag);
    const verify = () => engine.verify({ url, contract: design, viewports: [desktop] });
    const report = await verify();
    const issue = report.violations.find(v => v.code === "COMPUTED_CONTRAST_FAIL")!;
    const { proposeRuntimeFixFromText } = await import("../src/propose-fix.ts");
    const fix = proposeRuntimeFixFromText({ violation: issue, filePath: "cart.html", line: 1, sourceText: tag });
    expect(fix.updatedSource).toBe(tag.replace("text-ink-faint", "text-ink-body dark:text-ink-muted"));
    set(style + fix.updatedSource);
    const fixed = await verify();
    expect(fixed.delta).toEqual({ fixed: [issue.id], remaining: [], newlyIntroduced: [] });
  }), 15000);

test("a CSS repair must work where the variable is consumed, including a mobile panel override", () =>
  withPage(async (engine, url, set) => {
    const css = `:root { --foreground:#555; --alt-foreground:#111 }
      .dark { --foreground:#444 }
      body { background:white; color:#111 } p { color:#eee }
      @media (max-width:600px) {
        .dark #price { --foreground:white }
        .dark #copy { --foreground:initial; --alt-foreground:white }
      }`;
    const design = await parseContractBoundary({ themeCssContent: css });
    const page = `<!doctype html><style>${css}</style><p id="copy">Cart</p>${drawer}`;
    const verify = () => engine.verify({ url, contract: design, viewports: [desktop, mobile] });
    set(page);
    const broken = await verify();
    const copy = broken.violations.find(v => v.target.selector === "#copy")!;
    const price = broken.violations.find(v => v.target.selector === "#price")!;
    expect(copy.occurrences).toBe(4);
    expect(copy.fixHint.contrast).toBeUndefined();
    expect(price.occurrences).toBe(4);
    expect(price.fixHint.contrast?.token).toBe("var(--alt-foreground)");
    expect(JSON.stringify(broken)).not.toContain("variableRatios");
    set(page + `<style>#price { color:${price.fixHint.contrast!.token} }</style>`);
    const after = await verify();
    expect(after.delta?.fixed).toEqual([price.id]);
    expect(after.delta?.remaining).toContain(copy.id);
  }), 20000);

test("a zero-config check must reopen the drawer before it can confirm a contrast repair", () =>
  withPage(async (engine, url, set) => {
    const page = '<!doctype html><style>body{background:white} #price{color:#ddd}</style>' + drawer;
    for (const targetSelector of [undefined, "#show"]) {
      const verify = () => engine.verify({ url, targetSelector, viewports: [mobile] });
      set(page);
      const first = await verify();
      const id = first.violations.find(v => v.target.selector === "#price")!.id;
      expect(first.partial).toBe(false);
      set(page.replace("onclick=", "data-no-click="));
      const missing = await verify();
      expect(missing.partialReasons).toContain("contrast-recheck-incomplete");
      expect(missing.delta).toBeUndefined();
      set(page.replace("#ddd", "#111"));
      expect((await verify()).delta?.fixed).toEqual([id]);
    }
  }), 15000);

test("Tailwind inline utilities check the variable used by the generated class on a narrow screen", () =>
  withPage(async (engine, url, set) => {
    const css = `:root { --foreground:#555; --card-foreground:#111; --hint:#eee }
      .dark { --foreground:#444 }
      body { background:white; color:#111 }
      @media (max-width:600px) { .dark #price { --foreground:#fff } }`;
    const design = await parseContractBoundary({ themeCssContent: `@theme inline {
      --color-foreground:var(--foreground);
      --color-card-foreground:var(--card-foreground);
    } ${css}` });
    // Output of Tailwind 4.1.17 for these inline aliases.
    const render = (token: string) => `<!doctype html><style>${css}
      .text-hint { color:var(--hint) }
      .text-foreground { color:var(--foreground) }
      .text-card-foreground { color:var(--card-foreground) }
      </style>${drawer.replace('id="price"', 'id="price" class="' + token + '"')}`;
    const verify = () => engine.verify({ url, contract: design, viewports: [desktop, mobile] });
    set(render("text-hint"));
    const broken = await verify();
    const issue = broken.violations.find(v => v.target.selector === "#price")!;
    expect(issue.occurrences).toBe(4);
    expect(issue.fixHint.contrast?.token).toBe("text-card-foreground");
    set(render(issue.fixHint.contrast!.token));
    expect((await verify()).delta).toEqual({ fixed: [issue.id], remaining: [], newlyIntroduced: [] });
  }), 15000);

test("rechecks follow the same trigger across discovery order changes and reject a replacement trigger", () =>
  withPage(async (engine, url, set) => {
    const broken = '<!doctype html><style>body{background:white} #price{color:#ddd}</style>' + drawer;
    const fixed = broken.replace("#ddd", "#111");
    const verify = () => engine.verify({ url, viewports: [desktop], timeoutBudgetMs: 5000 });
    set(broken);
    const issue = (await verify()).violations.find(v => v.target.selector === "#price")!;
    set(fixed.replace('id="show"', 'id="other"'));
    const replaced = await verify();
    expect(replaced.partialReasons).toContain("contrast-recheck-incomplete");
    expect(replaced.delta).toBeUndefined();
    set(fixed.replace("<button", '<details><summary>Shipping</summary><p>Express</p></details><button'));
    const after = await verify();
    expect(after.delta?.fixed).toContain(issue.id);
    expect(issue.statePath).toContain("click(#show)");
  }), 15000);

test("a mobile-only failure in both themes needs a readable mobile recheck", () =>
  withPage(async (engine, url, set) => {
    const html = (rule: string) => `<!doctype html><style>
      body { color:#111; background:white }
      @media(max-width:600px){ #price { ${rule} } }
    </style><p>Cart</p><p id="price">Order total</p>`;
    for (const design of [contract, undefined]) {
      const verify = () => engine.verify({ url, contract: design, viewports: [desktop, mobile] });
      set(html("color:#ddd"));
      const before = await verify();
      const price = before.violations.find(v => v.target.selector === "#price")!;
      expect(price.viewport).toBe(mobile);
      set(html("display:none"));
      const hidden = await verify();
      expect(hidden.partialReasons).toContain("contrast-recheck-incomplete");
      expect(hidden.delta).toBeUndefined();
      set(html("color:#111"));
      expect((await verify()).delta?.fixed).toContain(price.id);
    }
  }), 20000);

test("an anonymous trigger at the same position cannot attest another panel's text", () =>
  withPage(async (engine, url, set) => {
    const page = (panel: string, color: string) => `<!doctype html>
      <style>body {background:white} #price {color:${color}}</style>
      <button aria-expanded="false" aria-controls="${panel}"
        onclick="document.getElementById('${panel}').hidden=false;this.setAttribute('aria-expanded','true')">${panel}</button>
      <section id="${panel}" hidden><p id="price">Total</p></section>`;
    const call = await changesClient(engine);
    set(page("order", "#ddd"));
    const before = await call({ url, viewports: [desktop], format: "changes" });
    expect(before.findings).toHaveLength(1);
    set(page("shipping", "#111"));
    const changed = await call({ recheck: before.recheck });
    expect(changed.incomplete).toContain("contrast-recheck-incomplete");
    expect(changed.removed).toBeUndefined();
    expect(changed.recheck).toBeUndefined();
    set(page("order", "#111"));
    expect((await call({ recheck: before.recheck })).removed).toEqual([before.findings![0]!.id]);
  }), 15000);

test("prefixed theme classes drive the browser and start a separate comparison", () =>
  withPage(async (engine, url, set) => {
    const verify = async (name: string, initial: string) => {
      const css = `:root { --foreground:#111 } .${name} { --foreground:#eee }
        body { background:white; color:var(--foreground) }`;
      set(`<!doctype html><html class="app ${initial}"><style>${css}</style><p id="price">Total</p></html>`);
      const design = await parseContractBoundary({ themeCssContent: css });
      return engine.verify({ url, contract: design, viewports: [desktop] });
    };
    const standard = await verify("dark", "");
    const prefixed = await verify("theme-dark", "theme-light");
    expect(standard.violations).toHaveLength(1);
    expect(prefixed.violations).toHaveLength(1);
    expect(prefixed.delta).toBeUndefined();
    expect(prefixed.violations[0]!.statePath).toContain("theme:dark");
    const fromDark = await verify("theme-dark", "theme-dark");
    expect(fromDark.violations).toHaveLength(1);
    expect(fromDark.violations[0]!.statePath).toContain("theme:dark");
  }), 15000);

test("ordinary Tailwind utilities reject a local override that leaves the label unreadable", () =>
  withPage(async (engine, url, set) => {
    const design = await parseContractBoundary({ themeCssContent: "@theme { --color-foreground:#111 }" });
    const verify = () => engine.verify({ url, contract: design, viewports: [desktop] });
    const page = (override: string, cls: string) => `<!doctype html><style>
      :root { --color-foreground:#111 }
      body { background:white;color:#eee }
      #price { ${override} }
      .text-foreground { color:var(--color-foreground) }
    </style><p id="price" class="${cls}">Total</p>`;
    for (const cls of ["", "text-foreground"]) {
      set(page("--color-foreground:white", cls));
      const issue = (await verify()).violations[0]!;
      expect(issue.fixHint.contrast).toBeUndefined();
    }
    set(page("--color-foreground:initial", ""));
    expect((await verify()).violations[0]!.fixHint.contrast).toBeUndefined();
    set(page("", ""));
    const candidate = (await verify()).violations[0]!.fixHint.contrast!;
    expect(candidate.token).toBe("text-foreground");
    set(page("", candidate.token));
    expect((await verify()).violations).toEqual([]);
  }), 15000);

for (const browser of ["chromium", "firefox", "webkit"] as const) {
  if (browser !== "chromium" && process.env.CI_ALL_ENGINES !== "1") continue;

  test(`${browser} theme rechecks wait for text and background transitions on the page and in the panel`, () =>
    withPage(async (engine, url, set) => {
      const css = `:root { --foreground:#111 } .theme-dark { --foreground:#ddd }
        body { background:white; color:#111 }
        p { color:var(--foreground) }
        #summary { color:#111; background:white }
        .theme-dark #summary { background:#222 }`;
      const design = await parseContractBoundary({ themeCssContent: css });
      const render = (start: string, ms: number) => `<!doctype html><html class="${start}"><style>
        ${css} p { transition:color ${ms}ms, background-color ${ms}ms }
        </style><p id="summary">Cart</p>${drawer}</html>`;
      const verify = () => engine.verify({ url, contract: design, viewports: [mobile], timeoutBudgetMs: 6000 });
      set(render("theme-dark", 150));
      const initial = await verify();
      const ids = initial.violations.map(v => v.id).sort();
      expect(ids).toHaveLength(2);
      set(render("", 150));
      const unchanged = await verify();
      expect(unchanged.delta?.fixed).toEqual([]);
      expect(unchanged.delta?.remaining.slice().sort()).toEqual(ids);
      expect(unchanged.violations.every(v => v.statePath.includes("theme:dark"))).toBe(true);
      set(render("", 20000));
      const slow = await verify();
      expect(slow.partialReasons).toContain("theme-transition-incomplete");
      expect(slow.delta).toBeUndefined();
      set(render("", 150).replace("#ddd", "#111").replace("#222", "white"));
      expect((await verify()).delta?.fixed.slice().sort()).toEqual(ids);
    }, browser), 25000);

  test(`${browser} theme colors settle in keyframes and open shadow roots`, () =>
    withPage(async (engine, url, set) => {
      const render = (moving: boolean) => `<!doctype html><style>
        body { color:#111; background:white }
        .dark { --fg:#ddd }
        #summary { color:var(--fg, #111) }
        ${moving ? ".dark #summary { animation: fade 150ms linear } @keyframes fade { from {color:#111} to {color:#ddd} }" : ""}
        </style><p id="summary">Order</p><div id="host"></div>
        <script>
          document.querySelector("#host").attachShadow({mode:"open"}).innerHTML =
            '<style>p { color:var(--fg, #111); transition:color ${moving ? 150 : 0}ms }</style><p id="price">Total</p>';
        </script>`;
      const verify = () => engine.verify({ url, contract, viewports: [desktop] });
      set(render(false));
      const ids = (await verify()).violations.map(v => v.id).sort();
      expect(ids).toHaveLength(2);
      set(render(true));
      const after = await verify();
      expect(after.delta?.remaining.slice().sort()).toEqual(ids);
      expect(after.delta?.fixed).toEqual([]);
    }, browser), 15000);

  test(`${browser} contrast rechecks use settled font metrics and visibility`, () =>
    withPage(async (engine, url, set) => {
      const render = (duration: number, hide = false) => `<!doctype html><style>
        body { background:white; color:#111 }
        p { color:#888; font-size:32px; transition:font-size ${duration}ms, visibility ${duration}ms }
        .dark p { ${hide ? "visibility:hidden" : "font-size:16px"} }
        </style><p id="summary">Cart</p>${drawer}`;
      const call = await changesClient(engine, contract);
      set(render(0));
      const first = await call({ url, browser, viewports: [desktop], format: "changes" });
      expect(first.findings).toHaveLength(2);
      set(render(150));
      expect(await call({ recheck: first.recheck })).toEqual({ same: true });
      set(render(150, true));
      const hidden = await call({ recheck: first.recheck });
      expect(hidden.incomplete).toContain("contrast-recheck-incomplete");
      expect(hidden.removed).toBeUndefined();
      set(render(150).replace("#888", "#111"));
      expect((await call({ recheck: first.recheck })).removed?.slice().sort()).toEqual(first.findings!.map(v => v.id).sort());
    }, browser), 22000);

  test(`${browser} the starting theme and newly opened panels settle before contrast measurements`, () =>
    withPage(async (engine, url, set) => {
      for (const design of [contract, undefined]) {
        const render = (duration: number) => `<!doctype html><html class="dark"><style>
          body { color:#111; background:white }
          .dark p { color:#ddd; animation: reveal ${duration}ms steps(1,end) }
          @keyframes reveal { from {color:#111} to {color:#ddd} }
          </style>${design ? '<p id="summary">Order</p>' : ""}${drawer}</html>`;
        const verify = () => engine.verify({ url, contract: design, viewports: [desktop], timeoutBudgetMs: 6500 });
        set(render(0));
        const first = await verify();
        const ids = first.violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL").map(v => v.id).sort();
        expect(ids).toHaveLength(design ? 2 : 1);
        set(render(400));
        const stalledReport = await verify();
        expect(stalledReport.delta?.fixed).toEqual([]);
        expect(stalledReport.delta?.remaining.slice().sort()).toEqual(ids);
        set(render(400).replaceAll("#ddd", "#111"));
        expect((await verify()).delta?.fixed.slice().sort()).toEqual(ids);
      }
    }, browser), 30000);

  test(`${browser} a recheck waits for the first paint after the panel animation ends`, () =>
    withPage(async (engine, url, set) => {
      const page = (moving: boolean, ink: string) => `<!doctype html><style>
        body { background:white; color:#111 }
        #price { color:${moving ? "#111" : ink} }
      </style>${drawer}${moving ? `<script>
        document.getElementById("show").addEventListener("click", () => {
          const label = document.getElementById("price");
          const entrance = label.animate([{color:"#000"}, {color:"#111"}], {duration:200, easing:"steps(1,end)"});
          entrance.onfinish = () => requestAnimationFrame(() => requestAnimationFrame(() => {
            label.style.color = "${ink}";
          }));
        });
      </script>` : ""}`;
      const verify = () => engine.verify({ url, viewports: [desktop], timeoutBudgetMs: 6500 });
      set(page(false, "#ddd"));
      const first = await verify();
      const ids = first.violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL").map(v => v.id);
      expect(ids).toHaveLength(1);
      set(page(true, "#ddd"));
      const unchanged = await verify();
      expect(unchanged.delta?.fixed).toEqual([]);
      expect(unchanged.delta?.remaining).toEqual(ids);
      set(page(true, "#111"));
      expect((await verify()).delta?.fixed).toEqual(ids);
    }, browser), 18000);

  for (const change of ["replacement panel", "new shadow root"]) {
    test(`${browser} a recheck follows a second animation in a ${change}`, () =>
      withPage(async (engine, url, set) => {
        const verify = (duration: number, ink = "#ddd") => {
          set(`<!doctype html><style>body { background:white; color:#111 }</style>${drawer}<script>
            document.querySelector("#show").addEventListener("click", () => {
              const panel = document.querySelector("#details");
              const label = panel.querySelector("#price");
              function mount() {
                let price = label;
                if (${change === "replacement panel"}) {
                  const next = panel.cloneNode(true);
                  panel.replaceWith(next);
                  price = next.querySelector("#price");
                } else {
                  panel.attachShadow({mode:"open"}).append(label);
                }
                price.style.color = "${ink}";
                if (${duration}) price.animate([{color:"#111"}, {color:"${ink}"}],
                  {duration:${duration}, easing:"steps(1,end)"});
              }
              if (!${duration}) return mount();
              const entrance = label.animate([{color:"#000"}, {color:"#111"}], 200);
              entrance.onfinish = () => requestAnimationFrame(() => requestAnimationFrame(mount));
            });
          </script>`);
          return engine.verify({ url, viewports: [desktop], timeoutBudgetMs: 6500 });
        };
        const before = await verify(0);
        const ids = before.violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL").map(v => v.id);
        expect(ids).toHaveLength(1);
        const unchanged = await verify(120);
        expect(unchanged.delta?.fixed).toEqual([]);
        expect(unchanged.delta?.remaining).toEqual(ids);
        const slow = await verify(2000);
        expect(slow.partialReasons).toContain("theme-transition-incomplete");
        expect(slow.delta).toBeUndefined();
        expect((await verify(120, "#111")).delta?.fixed).toEqual(ids);
      }, browser), 22000);
  }

  test(`${browser} a stalled frame after a panel animation cannot confirm a repair`, () =>
    withPage(async (engine, url, set) => {
      const verify = () => engine.verify({ url, viewports: [desktop], timeoutBudgetMs: 6500 });
      set(`<!doctype html><style>#price { color:#ddd }</style>${drawer}`);
      expect((await verify()).violations.some(v => v.target.selector === "#price")).toBe(true);
      set(`<!doctype html><style>#price { color:#111 }</style>${drawer}<script>
        document.querySelector("#show").addEventListener("click", () => {
          const probe = window.__kikuProbe;
          const wait = probe.waitForContrast;
          probe.waitForContrast = async (...args) => {
            probe.waitForContrast = wait;
            document.querySelector("#price").animate([{color:"#ddd"}, {color:"#111"}], 80);
            const frame = window.requestAnimationFrame;
            window.requestAnimationFrame = () => 0;
            try { return await wait(...args); }
            finally { window.requestAnimationFrame = frame; }
          };
        });
      </script>`);
      const report = await verify();
      expect(report.partialReasons).toContain("theme-transition-incomplete");
      expect(report.delta).toBeUndefined();
    }, browser), 15000);

  for (const kind of ["aria-hidden", "slot", "ordinary slot"]) {
    test(`${browser} color transitions on ${kind} ancestors still affect visible text`, () =>
      withPage(async (engine, url, set) => {
        const label = (id: string) => {
          const text = `<span id="${id}">Total</span>`;
          return `<div class="host" aria-hidden="${kind === "aria-hidden"}">${kind === "ordinary slot" ? "<slot>" + text + "</slot>" : text}</div>`;
        };
        const page = (ms: number, color: string) => {
          const rule = `color:var(--ink); transition:color ${ms}ms steps(1,end)`;
          return `<!doctype html><style>
            body { color:#111; background:white; --ink:#111 }
            .dark body { --ink:${color} }
            ${kind === "slot" ? "" : ".host {" + rule + "}"}
          </style>${label("summary")}${drawer.replace(/<p.*?<\/p>/, label("price"))}
          ${kind === "slot" ? `<script>for (const host of document.querySelectorAll(".host")) {
            host.attachShadow({mode:"open"}).innerHTML = '<style>div {${rule}}</style><div><slot></slot></div>';
          }</script>` : ""}`;
        };
        const call = await changesClient(engine, contract);
        set(page(0, "#ddd"));
        const first = await call({ url, browser, viewports: [desktop], format: "changes" });
        expect(first.findings).toHaveLength(2);
        set(page(200, "#ddd"));
        expect(await call({ recheck: first.recheck })).toEqual({ same: true });
        set(page(200, "#111"));
        expect((await call({ recheck: first.recheck })).removed?.slice().sort()).toEqual(first.findings!.map(v => v.id).sort());
      }, browser), 18000);
  }

  test(`${browser} a generated box can resize a container and change its text contrast`, () =>
    withPage(async (engine, url, set) => {
      const label = (id: string) => `<div class="host"><div class="box"><span id="${id}">Total</span></div></div>`;
      const page = (ms: number, color: string) => `<!doctype html><style>
        body { background:white; color:#111 }
        .host { display:grid; width:260px; grid-template-columns:max-content 1fr }
        .host::before { content:""; display:block; width:1em; font-size:20px;
          transition:font-size ${ms}ms steps(1,end) }
        .dark .host::before { font-size:160px }
        .box { container-type:inline-size }
        @container (max-width:150px) { span { color:${color} } }
      </style>${label("summary")}${drawer.replace(/<p.*?<\/p>/, label("price"))}`;
      const call = await changesClient(engine, contract);
      set(page(0, "#ddd"));
      const first = await call({ url, browser, viewports: [desktop], format: "changes" });
      expect(first.findings).toHaveLength(2);
      set(page(250, "#ddd"));
      expect(await call({ recheck: first.recheck })).toEqual({ same: true });
      set(page(250, "#111"));
      expect((await call({ recheck: first.recheck })).removed?.slice().sort()).toEqual(first.findings!.map(v => v.id).sort());
    }, browser), 18000);

  for (const mode of ["transition", "keyframes", "animated CSS variable"]) {
    test(`${browser} wait for text when a generated box re-enters the grid via ${mode}`, () =>
      withPage(async (engine, url, set) => {
        const label = (id: string) => `<div class="host"><div class="box"><span id="${id}">Total</span></div></div>`;
        const page = (ms: number, color: string) => `<!doctype html><style>
          body { background:white; color:#111 }
          .host { display:grid; width:260px; grid-template-columns:max-content 1fr }
          .host::before { content:""; display:block; position:absolute; width:20px }
          .dark .host::before { position:static; width:160px }
          ${mode === "transition" ? `
            .host::before { transition:width ${ms}ms steps(1,end), position ${ms}ms steps(1,end) allow-discrete }` : `
            .dark .host::before { animation:enter ${ms}ms steps(1,end) }
            @keyframes enter {
              from { position:absolute; width:20px; ${mode === "animated CSS variable" ? "--placement:absolute" : ""} }
              to { position:static; width:160px; ${mode === "animated CSS variable" ? "--placement:static" : ""} }
            }`}
          ${mode === "animated CSS variable" ? `
            .host::before { position:var(--placement, fixed) !important }
            .dark .host::before { --placement:static }` : ""}
          .box { grid-column:2; container-type:inline-size }
          @container (max-width:150px) { span { color:${color} } }
        </style>${label("summary")}${drawer.replace(/<p.*?<\/p>/, label("price"))}`;
        const call = await changesClient(engine, contract);
        set(page(0, "#ddd"));
        const first = await call({ url, browser, viewports: [desktop], format: "changes", budgetMs: 6500 });
        expect(first.findings).toHaveLength(2);
        set(page(250, "#ddd"));
        expect(await call({ recheck: first.recheck })).toEqual({ same: true });
        set(page(250, "#111"));
        const fixed = await call({ recheck: first.recheck });
        expect(fixed.removed?.slice().sort()).toEqual(first.findings!.map(v => v.id).sort());
      }, browser), 24000);
  }

  test(`${browser} SVG metadata does not turn a spinning icon into animated text`, () =>
    withPage(async (engine, url, set) => {
      set(`<!doctype html><style>
        body { background:white; color:#111 }
        .dark #summary { color:#ddd }
        svg { animation:cycle 2s infinite }
        @keyframes cycle { from { fill:gray } to { fill:lightgray } }
      </style><svg aria-hidden="true" width="32" height="32">
        <title>Loading</title><desc>Progress</desc><metadata>Status</metadata>
        <circle cx="16" cy="16" r="14"/></svg><span id="summary">Cart</span>`);
      const report = await engine.verify({ url, contract, viewports: [desktop] });
      expect(report.partialReasons).toBeUndefined();
      expect(report.violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL").map(v => v.target.selector)).toEqual(["#summary"]);
    }, browser), 12000);

  test(`${browser} a panel entrance finishing just before the wait cannot supply a stale pass`, () =>
    withPage(async (engine, url, set) => {
      const base = `<!doctype html><style>body{background:white} #price{color:#ddd}</style>${drawer}`;
      const verify = () => engine.verify({ url, viewports: [desktop] });
      set(base);
      const before = await verify();
      const id = before.violations.find(v => v.target.selector === "#price")!.id;
      // Finish the animation between activation and the wait, independent of driver latency.
      set(base + `<script>
        document.querySelector("#show").addEventListener("click", () => {
          const ink = document.querySelector("#price").animate([{color:"#111"}, {color:"#ddd"}],
            { duration:10000, easing:"steps(1,end)", fill:"forwards" });
          const probe = window.__kikuProbe;
          const wait = probe.waitForContrast;
          probe.waitForContrast = (...args) => {
            ink.finish();
            return wait(...args);
          };
        });
      </script>`);
      const after = await verify();
      expect(after.delta?.remaining).toContain(id);
      expect(after.delta?.fixed).toEqual([]);
    }, browser), 12000);

  test(`${browser} a loading decoration does not delay contrast checks on its label`, () =>
    withPage(async (engine, url, set) => {
      set(`<!doctype html><style>
        body { background:white; color:#111 }
        .dark span { color:#ddd }
        .loader::before { content:""; display:block; width:60px; height:12px;
          background:grey; animation:pulse 2s alternate 4 }
        @keyframes pulse { from { opacity:0.4 } to { opacity:1 } }
        .loader::after { content:""; display:block; width:8px; height:8px;
          background:grey; animation:blink 2s infinite alternate }
        @keyframes blink { to { background-color:navy } }
      </style><div class="loader" role="status"><span>Loading projects</span></div>`);
      const report = await engine.verify({ url, contract, viewports: [desktop] });
      expect(report.partialReasons).toBeUndefined();
      expect(report.violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL")).toHaveLength(1);
    }, browser), 12000);

  test(`${browser} out-of-flow progress bars do not block initial or panel contrast checks`, () =>
    withPage(async (engine, url, set) => {
      const page = (animated: boolean, ink: string, locked = false) => `<!doctype html><style>
        body { background:white; color:#111 }
        .dark p { color:${ink} }
        p { position:relative; width:320px; height:40px }
        #summary::after, #price::before {
          content:""; left:0; bottom:0; height:3px; background:navy;
          animation:${animated ? "progress 2s infinite alternate" : "none"}
        }
        #summary::after { position:absolute ${locked ? "!important" : ""} }
        #price::before { position:fixed ${locked ? "!important" : ""} }
        @keyframes progress {
          from { width:10%; ${locked ? "position:relative" : ""} }
          to { width:90%; ${locked ? "position:absolute" : ""} }
        }
      </style><p id="summary">Loading projects</p>${drawer}`;
      const call = await changesClient(engine, contract);
      set(page(false, "#ddd"));
      const first = await call({ url, browser, viewports: [desktop], format: "changes" });
      expect(first.findings).toHaveLength(2);
      set(page(true, "#ddd"));
      const moving = await call({ recheck: first.recheck });
      expect(moving.incomplete).toBeUndefined();
      expect(moving.removed).toBeUndefined();
      // The progress bar still needs to respect the user's motion preference.
      expect(moving).toMatchObject({
        errors: 2, warnings: 1, upsert: [{ code: "REDUCED_MOTION_IGNORED", target: "#summary" }],
      });
      expect(await call({ recheck: moving.recheck })).toEqual({ same: true });
      set(page(true, "#111"));
      const fixed = await call({ recheck: moving.recheck });
      expect(fixed.removed?.slice().sort()).toEqual(first.findings!.map(v => v.id).sort());
      expect(fixed).toMatchObject({ errors: 0, warnings: 1 });
      // The cascade can keep a bar out of flow even when its keyframes say otherwise.
      set(page(true, "#ddd", true));
      expect(await call({ recheck: moving.recheck })).toEqual({ same: true });
      set(page(true, "#111", true));
      const locked = await call({ recheck: moving.recheck });
      expect(locked.removed?.slice().sort()).toEqual(first.findings!.map(v => v.id).sort());
      expect(locked).toMatchObject({ errors: 0, warnings: 1 });
    }, browser), 18000);

  test(`${browser} a long progress animation with a fixed placement leaves theme checks available`, () =>
    withPage(async (engine, url, set) => {
      set(`<!doctype html><style>
        body { color:#111; background:white }
        .dark p { color:#ddd }
        p::after { content:""; height:3px; position:absolute !important;
          background:navy; animation:progress 4s linear }
        @keyframes progress {
          from { width:10%; position:relative }
          to { width:90%; position:absolute }
        }
      </style><p id="summary">Loading</p>${drawer}`);
      const report = await engine.verify({ url, contract, viewports: [desktop], timeoutBudgetMs: 6500 });
      expect(report.partialReasons).toBeUndefined();
      expect(report.violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL")
        .map(v => v.target.selector).sort()).toEqual(["#price", "#summary"]);
    }, browser), 12000);

  test(`${browser} a label fade consumes part of the wait budget for simultaneous decorations`, () =>
    withPage(async (engine, url, set) => {
      const page = (ms: number, ink: string) => `<!doctype html><style>
        body { color:#111; background:white }
        .dark p { color:${ink}; animation:fade 300ms linear }
        @keyframes fade { from { opacity:0 } to { opacity:1 } }
        p::after { content:""; height:3px; position:absolute !important }
        .dark p::after { animation:progress ${ms}ms linear }
        @keyframes progress {
          from { width:10%; position:relative }
          to { width:90%; position:absolute }
        }
      </style><p id="summary">Loading</p>${drawer}`;
      const call = await changesClient(engine, contract);
      set(page(0, "#ddd"));
      const first = await call({ url, browser, viewports: [desktop], format: "changes", budgetMs: 6500 });
      expect(first.findings).toHaveLength(2);
      set(page(800, "#ddd"));
      expect(await call({ recheck: first.recheck })).toEqual({ same: true });
      set(page(800, "#111"));
      const fixed = await call({ recheck: first.recheck });
      expect(fixed.removed?.slice().sort()).toEqual(first.findings!.map(v => v.id).sort());
    }, browser), 24000);

  test(`${browser} paused decorations cannot prevent checking the alternate theme`, () =>
    withPage(async (engine, url, set) => {
      set(`<!doctype html><style>
        body { background:white; color:#111 }
        .dark p { color:#ddd }
        .dot { width:12px; height:12px; animation: pulse 800ms paused infinite }
        @keyframes pulse { to { background-color:navy } }
      </style><div aria-hidden="true" class="dot"></div><p id="summary">Order</p>${drawer}`);
      const report = await engine.verify({ url, contract, viewports: [desktop] });
      expect(report.partialReasons).toBeUndefined();
      expect(report.violations.map(v => v.target.selector).sort()).toEqual(["#price", "#summary"]);
    }, browser), 12000);

  test(`${browser} inline RGB candidates use the rendered byte channels at the AA threshold`, () =>
    withPage(async (engine, url, set) => {
      const source = "@theme inline { --color-foreground:rgb(var(--brand)) } :root { --brand:1 2 3 }";
      const design = await parseContractBoundary({ themeCssContent: source });
      const render = (n: number, cls: string) => `<!doctype html><style>
        body { background:white; color:#ddd }
        #price { --brand:${n} ${n} ${n} }
        .text-foreground { color:rgb(var(--brand)) }
      </style><p id="price" class="${cls}">Total</p>`;
      const verify = () => engine.verify({ url, contract: design, viewports: [mobile] });
      for (const n of [118.6, 600]) {
        set(render(n, ""));
        const before = (await verify()).violations[0]!;
        set(render(n, "text-foreground"));
        const after = (await verify()).violations[0]!;
        expect(after.measured.ratio).toBe(n === 600 ? 1 : 4.47);
        expect(before.fixHint.contrast).toBeUndefined();
        expect(after.fixHint.contrast).toBeUndefined();
      }
      set(render(118.4, ""));
      const valid = (await verify()).violations[0]!;
      expect(valid.fixHint.contrast?.token).toBe("text-foreground");
      set(render(118.4, "text-foreground"));
      expect((await verify()).delta?.fixed).toEqual([valid.id]);
    }, browser), 15000);

  test(`${browser} theme switches cannot credit a replacement panel with the original panel's repair`, () =>
    withPage(async (engine, url, set) => {
      const page = (change: boolean, fixed = false) => `<!doctype html><style>
        body { color:#111; background:white }
        .dark #details #price { color:${fixed ? "#111" : "#ddd"} }
        </style>${drawer}
        ${change ? `<script>
          new MutationObserver(() => {
            const open = document.querySelector('#details:not([hidden])');
            if (open && document.documentElement.classList.contains("dark")) {
              open.id = 'shipping';
              document.getElementById('show').setAttribute('aria-controls','shipping');
            }
          }).observe(document.documentElement, { attributes:true, attributeFilter:['class'] });
        </script>` : ""}`;
      const call = await changesClient(engine, contract);
      set(page(false));
      const first = await call({ url, browser, viewports: [mobile], format: "changes" });
      expect(first.findings).toHaveLength(1);
      set(page(true));
      const switched = await call({ recheck: first.recheck });
      expect(switched.incomplete).toContain("contrast-recheck-incomplete");
      expect(switched.removed).toBeUndefined();
      set(page(false, true));
      expect((await call({ recheck: first.recheck })).removed).toEqual([first.findings![0]!.id]);
    }, browser), 15000);
}

test("replacing the parent drawer invalidates the nested panel's contrast evidence", () =>
  withPage(async (engine, url, set) => {
    const markup = (swap: boolean, color: string) => `<!doctype html>
      <style>body { color:#111; background:white } .dark #order #price {color:${color}}</style>
      <button id="outer" aria-controls="order" aria-expanded="false"
        onclick="document.getElementById('order').hidden=false;this.setAttribute('aria-expanded','true')">Cart</button>
      <section id="order" hidden>${drawer}</section>
      ${swap ? `<script>
        new MutationObserver(() => {
          const order = document.getElementById("order");
          if (order && !document.getElementById("details").hidden && document.documentElement.classList.contains("dark")) {
            order.id = "shipping";
            document.getElementById("outer").setAttribute("aria-controls", "shipping");
          }
        }).observe(document.documentElement, {attributes:true, attributeFilter:["class"]});
      </script>` : ""}`;
    const verify = () => engine.verify({ url, contract, viewports: [desktop], timeoutBudgetMs: 6000 });
    set(markup(false, "#ddd"));
    const before = await verify();
    const price = before.violations.find(v => v.target.selector === "#price")!;
    expect(price.statePath).toEqual(["click(#outer)", "click(#show)", "theme:dark"]);
    set(markup(true, "#ddd"));
    const swapped = await verify();
    expect(swapped.partialReasons).toContain("contrast-recheck-incomplete");
    expect(swapped.delta).toBeUndefined();
    set(markup(false, "#111"));
    expect((await verify()).delta?.fixed).toContain(price.id);
  }), 15000);

test("inline Tailwind colors evaluate channel variables on the failing element", () =>
  withPage(async (engine, url, set) => {
    for (const [fn, dark, white] of [["hsl", "0 0% 10%", "0 0% 100%"], ["rgb", "1 2 3", "255 255 255"]]) {
      const css = `:root { --brand:${dark} } body { background:white;color:#ddd }`;
      const expression = `${fn}(var(--brand))`;
      const design = await parseContractBoundary({ themeCssContent:
        `@theme inline { --color-foreground:${expression}; } ${css}` });
      const render = (override: boolean, cls: string) => `<!doctype html><style>${css}
        .text-foreground { color:${expression} }
        ${override ? `@media (max-width:600px) { #price { --brand:${white} } }` : ""}
        </style><p id="price" class="${cls}">Total</p>`;
      const verify = () => engine.verify({ url, contract: design, viewports: [mobile, desktop] });
      for (const cls of ["", "text-foreground"]) {
        set(render(true, cls));
        const issue = (await verify()).violations[0]!;
        if (cls) expect(issue.measured.ratio).toBe(1);
        expect(issue.fixHint.contrast).toBeUndefined();
      }
      set(render(false, ""));
      const issue = (await verify()).violations[0]!;
      expect(issue.fixHint.contrast?.token).toBe("text-foreground");
      set(render(false, "text-foreground"));
      expect((await verify()).delta?.fixed).toEqual([issue.id]);
    }
  }), 20000);
