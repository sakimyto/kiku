// Browser suites (run last, sequentially): the oracle on the fixture apps and the showcase, and
// interaction traces of the two rewritten runtime scripts in a real Chromium page.
// The probe script (BROWSER_PROBE_SCRIPT) is internal and is exercised only through KikuOracleEngine.verify.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Case, type Env, type Suite, type Tree } from "./diff-core.ts";
import { contractOf } from "./diff-suite-values.ts";

interface Page { readonly name: string; readonly html: (t: Tree) => Promise<string> }

const fixturePage = (app: string): Page => ({ name: app, html: async (t) => readFileSync(join(t.root, "fixtures", app, "index.html"), "utf8") });

function renderAttrs(attrs: Record<string, unknown>): string {
  return Object.entries(attrs).filter(([, v]) => v !== undefined && v !== false && typeof v !== "function" && typeof v !== "object")
    .map(([k, v]) => (v === true ? (k === "className" ? "class" : k) : `${k === "className" ? "class" : k}="${String(v).replace(/"/g, "&quot;")}"`)).join(" ");
}

/** A page built from one tree's own primitives attrs, CSS and runtime script. */
async function primitivesPage(t: Tree): Promise<string> {
  const c = await contractOf(t, "fixture");
  const css = t.idx.emitContractCss(c).css;
  const d = t.idx.dialogAttrs({ id: "dlg", closeLabel: "Close" }), p = t.idx.popoverAttrs({ id: "pop" }), m = t.idx.menuAttrs({ id: "mnu" }), tb = t.idx.tabsAttrs({ id: "tbs" }), sw = t.idx.switchAttrs({ id: "sw", label: "Wi-Fi" }), acc = t.idx.accordionAttrs({ id: "acc" });
  const el = (tag: string, a: any, inner = "") => `<${tag} ${renderAttrs(a ?? {})}>${inner}</${tag}>`;
  const tabs = (tb.tab ? [0, 1].map((i: number) => el("button", tb.tab(i), `Tab ${i}`)).join("") : "") + (tb.panel ? [0, 1].map((i: number) => el("div", tb.panel(i), `Panel ${i}`)).join("") : "");
  const accItems = acc.item ? [0, 1].map((i: number) => el("div", acc.item(i), el("button", acc.trigger?.(i), `Item ${i}`) + el("div", acc.panel?.(i), `Body ${i}`))).join("") : "";
  return `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body class="bg-surface-canvas text-ink-primary">
${el("div", d.root, el("button", d.trigger, "Open dialog") + el("div", d.backdrop) + el("div", d.panel, `<h2>Dialog</h2><input aria-label="name">${el("button", d.close, "Close")}`))}
${el("div", p.root, el("button", p.trigger, "Popover") + el("div", p.panel, "<a href='#'>Link</a>"))}
${el("div", m.root, el("button", m.trigger, "Menu") + el("div", m.panel, (m.item ? [0, 1, 2].map((i: number) => el("button", m.item(i), `Item ${i}`)).join("") : "")))}
${el("div", tb.root, el("div", tb.list, tabs))}
${el("div", sw.root, el("button", sw.control ?? sw.button ?? sw.trigger, "Switch"))}
${el("div", acc.root, accItems)}
<script>${t.idx.KIKU_PRIMITIVES_RUNTIME_SCRIPT}</script></body></html>`;
}

/** Light-DOM custom elements page using one tree's elements runtime script. */
async function elementsPage(t: Tree): Promise<string> {
  const c = await contractOf(t, "fixture");
  const body = (t.idx.KIKU_ELEMENT_TAGS as string[]).map((tag) => `<${tag} id="${tag}-x"><button data-slot="trigger">Open ${tag}</button><div data-slot="panel"><button data-slot="close">Close</button><a href="#">Link</a></div></${tag}>`).join("\n");
  return `<!doctype html><html><head><meta charset="utf-8"><style>${t.idx.emitContractCss(c).css}</style></head><body>${body}<script>${t.idx.KIKU_ELEMENTS_RUNTIME_SCRIPT}</script></body></html>`;
}

async function showcasePage(t: Tree): Promise<string> {
  const { buildShowcaseHtml } = await t.mod("examples/showcase-app/build-showcase.ts");
  return buildShowcaseHtml(await contractOf(t, "fixture")).html;
}

const PAGES: Page[] = [fixturePage("broken-app"), fixturePage("clean-app"), fixturePage("anti-hack-app"), { name: "showcase", html: showcasePage }, { name: "primitives-runtime", html: primitivesPage }, { name: "elements-runtime", html: elementsPage }];

// One HTTP server for both trees: /<side>/<page> serves that tree's page.
const pageHtml = new Map<string, string>();
let server: ReturnType<typeof Bun.serve> | null = null;
function serve(): string {
  server ??= Bun.serve({ port: 0, fetch(req) {
    const u = new URL(req.url);
    if (req.method === "POST") return Response.json({ ok: true });
    const html = pageHtml.get(u.pathname);
    return html ? new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } }) : new Response("Not found", { status: 404 });
  } });
  return `http://127.0.0.1:${server.port}`;
}

const engines = new Map<string, any>();
async function engineFor(t: Tree): Promise<any> {
  let e = engines.get(t.root);
  if (!e) { e = new t.idx.KikuOracleEngine(); await e.ensureBrowser(); engines.set(t.root, e); }
  return e;
}

/** Oracle verdict reduced to what should be stable across runs: codes, counts and targets. */
function reduceReport(rep: any): unknown {
  // A finding seen in several viewports lists them in completion order, which varies run to run on the same tree
  // (INV-ORACLE-ID-DETERMINISTIC in tests/invariants-runtime.test.ts). Sort the list so that race is not reported as old-vs-new.
  const viewports = (x: any) => String(x.viewport ?? "").split(",").sort().join(",");
  const v = (rep.violations ?? []).map((x: any) => `${x.severity} ${x.code} ${viewports(x)} ${x.target?.selector ?? ""}`.replace(/kiku-panel-[a-z0-9]{6}/g, "kiku-panel-*")).sort();
  return { passed: rep.summary?.passed, errorCount: rep.summary?.errorCount, warningCount: rep.summary?.warningCount, widgetsDiscovered: rep.summary?.widgetsDiscovered, codes: [...new Set((rep.violations ?? []).map((x: any) => x.code))].sort(), violations: v, partial: rep.partial };
}

async function interactionTrace(t: Tree, url: string): Promise<unknown> {
  const engine = await engineFor(t);
  const browser = await engine.ensureBrowser();
  const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
  const errors: string[] = [];
  page.on("pageerror", (e: Error) => errors.push(e.message));
  try {
    await page.goto(url);
    await page.waitForTimeout(100);
    const snap = async (step: string) => ({ step, ...(await page.evaluate(() => {
      const a = document.activeElement as HTMLElement | null;
      const attrs = [...document.querySelectorAll("[aria-expanded],[data-open],[data-state],[aria-selected],[aria-checked],[hidden],[open],[aria-hidden],[inert]")].map((el) => {
        const o: Record<string, string> = { tag: el.tagName.toLowerCase(), id: el.id };
        for (const n of ["aria-expanded", "data-open", "data-state", "aria-selected", "aria-checked", "hidden", "open", "aria-hidden", "inert", "tabindex"]) { const v = el.getAttribute(n); if (v !== null) o[n] = v; }
        o.visible = String((el as HTMLElement).offsetParent !== null || getComputedStyle(el).position === "fixed");
        return JSON.stringify(o);
      });
      return { active: a ? `${a.tagName.toLowerCase()}#${a.id}.${a.getAttribute("data-slot") ?? ""}:${(a.textContent ?? "").trim().slice(0, 20)}` : null, attrs };
    })) });
    const trace: unknown[] = [await snap("load")];
    const triggers = await page.$$("[data-slot=trigger], [role=tab], [role=switch], button[aria-controls]");
    for (let i = 0; i < triggers.length; i++) {
      await triggers[i]!.click().catch((e: Error) => errors.push(`click ${i}: ${e.message.split("\n")[0]}`));
      await page.waitForTimeout(60);
      trace.push(await snap(`click ${i}`));
      for (const key of ["Tab", "ArrowDown", "ArrowRight", "End", "Home", "Escape"]) { await page.keyboard.press(key); await page.waitForTimeout(30); trace.push(await snap(`click ${i} + ${key}`)); }
    }
    const changed = trace.filter((x: any) => JSON.stringify({ ...x, step: "" }) !== JSON.stringify({ ...(trace[0] as any), step: "" })).length;
    return { meta: { triggers: triggers.length, changedSnapshots: changed, errors: errors.length }, trace, errors };
  } finally { await page.close(); }
}

async function browserCases(env: Env, trees: { old: Tree; new: Tree }): Promise<Case[]> {
  const base = serve();
  for (const t of [trees.old, trees.new]) for (const p of PAGES) pageHtml.set(`/${t === trees.old ? "old" : "new"}/${p.name}`, await p.html(t));
  const urlFor = (t: Tree, page: string) => `${base}/${t.side === "new" ? "new" : "old"}/${page}`;
  const cases: Case[] = [];
  for (const p of PAGES) {
    for (const withContract of [true, false]) {
      cases.push({
        exp: "KikuOracleEngine", label: `verify ${p.name}${withContract ? " +contract" : ""}`, input: { page: p.name, withContract }, tags: { kind: "oracle" }, control: true,
        run: async (t) => reduceReport(await (await engineFor(t)).verify({ url: urlFor(t, p.name), viewports: ["1280x800", "375x812"], timeoutBudgetMs: 60000, ...(withContract ? { contract: await contractOf(t, "fixture") } : {}) })),
      });
    }
  }
  // violation code sets only (what the brief asks to compare), more stable than full targets
  for (const p of PAGES.slice(0, 4)) cases.push({ exp: "KikuOracleEngine", label: `verify codes ${p.name}`, input: { page: p.name, codesOnly: true }, tags: { kind: "oracle" }, control: true,
    run: async (t) => { const rep = await (await engineFor(t)).verify({ url: urlFor(t, p.name), viewports: ["1280x800", "375x812"], timeoutBudgetMs: 60000, contract: await contractOf(t, "fixture") }); return { codes: [...new Set(rep.violations.map((v: any) => v.code))].sort(), passed: rep.summary.passed }; } });
  cases.push({ exp: "KikuOracleEngine", label: "verifyRoutes fixtures", input: null, tags: { kind: "oracle" }, control: true, run: async (t) => {
    const rep = await (await engineFor(t)).verifyRoutes(`${base}/${t.side === "new" ? "new" : "old"}`, ["/broken-app", "/clean-app"], { viewports: ["1280x800"], timeoutBudgetMs: 60000 });
    return { passed: rep.summary.passed, routesChecked: rep.summary.routesChecked, routesFailed: rep.summary.routesFailed, routes: rep.routes.map((r: any) => ({ route: r.route, ...(reduceReport(r.report) as object) })) };
  } });
  // runtime scripts: the same interaction sequence on each tree's own page
  for (const [exp, page] of [["KIKU_PRIMITIVES_RUNTIME_SCRIPT", "primitives-runtime"], ["KIKU_PRIMITIVES_RUNTIME_SCRIPT", "showcase"], ["KIKU_ELEMENTS_RUNTIME_SCRIPT", "elements-runtime"]] as const) {
    cases.push({ exp, label: `interaction trace ${page}`, input: page, tags: { kind: "browser" }, control: true, run: (t) => interactionTrace(t, urlFor(t, page)) });
  }
  // formatters on real oracle reports produced by the OLD engine (shared input, so only the formatter varies)
  const oldEngine = await engineFor(trees.old);
  const real = await oldEngine.verify({ url: urlFor(trees.old, "broken-app"), viewports: ["1280x800"], contract: await contractOf(trees.old, "fixture"), timeoutBudgetMs: 60000 });
  const multi = await oldEngine.verifyRoutes(`${base}/old`, ["/broken-app", "/clean-app"], { viewports: ["1280x800"], timeoutBudgetMs: 60000 });
  const fix = (x: any) => JSON.parse(JSON.stringify(x).replace(/"durationMs":[\d.]+/g, '"durationMs":1'));
  const R = fix(real), M = fix(multi);
  cases.push({ exp: "formatOraclePretty", label: "formatOraclePretty real report", input: "broken-app", run: (t) => t.idx.formatOraclePretty(structuredClone(R)) });
  cases.push({ exp: "formatOracleSarif", label: "formatOracleSarif real report", input: "broken-app", run: (t) => t.idx.formatOracleSarif(structuredClone(R), "1.0.0") });
  cases.push({ exp: "formatMultiRoutePretty", label: "formatMultiRoutePretty real report", input: "routes", run: (t) => t.idx.formatMultiRoutePretty(structuredClone(M)) });
  cases.push({ exp: "formatMultiRouteSarif", label: "formatMultiRouteSarif real report", input: "routes", run: (t) => t.idx.formatMultiRouteSarif(structuredClone(M)) });
  cases.push({ exp: "generateAuditReportHtml", label: "generateAuditReportHtml real runtime report", input: "broken-app", run: (t) => t.idx.generateAuditReportHtml({ runtimeReport: structuredClone(R), multiRouteReport: structuredClone(M) }) });
  // closes engines and server after the last browser case
  cases.push({ exp: "KikuOracleEngine", label: "KikuOracleEngine close (teardown)", input: null, control: false, run: async (t) => {
    const e = engines.get(t.root);
    if (e) { await e.close(); engines.delete(t.root); }
    if (engines.size === 0) { server?.stop(true); server = null; }
    return "closed";
  } });
  return cases;
}

export const browserSuites: Suite[] = [(env, trees) => browserCases(env, trees)];
