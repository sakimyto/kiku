import { expect, test } from "bun:test";
import { parseContractBoundary } from "../src/contract.ts";
import { KikuOracleEngine } from "../src/oracle.ts";

const mobile = "375x812";
const desktop = "1280x800";
const contract = await parseContractBoundary({
  contractInput: { inks: { body: { light: "#111", dark: "#eee" } } },
});

async function withPage(run: (engine: KikuOracleEngine, url: string, set: (html: string) => void) => Promise<void>) {
  let html = "";
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: () => new Response(html, { headers: { "Content-Type": "text/html" } }),
  });
  const engine = new KikuOracleEngine();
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
