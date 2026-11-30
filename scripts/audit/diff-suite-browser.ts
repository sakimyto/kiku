// Browser suites (run last, sequentially): the oracle on the fixture apps and the showcase, and
// interaction traces of the two rewritten runtime scripts in a real Chromium page.
// The probe script (BROWSER_PROBE_SCRIPT) is internal and is exercised only through KikuOracleEngine.verify.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { Rng, capture, outcomeDiffs, type Case, type Env, type LeafDiff, type Outcome, type Suite, type Tree } from "./diff-core.ts";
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

// One HTTP server for both trees: /<side>/<page> serves that tree's page, and `scripts` serves JavaScript modules.
const pageHtml = new Map<string, string>();
const scripts = new Map<string, string>();
let server: ReturnType<typeof Bun.serve> | null = null;
export function serve(): string {
  server ??= Bun.serve({ port: 0, fetch(req) {
    const u = new URL(req.url);
    if (req.method === "POST") return Response.json({ ok: true });
    const js = scripts.get(u.pathname);
    if (js !== undefined) return new Response(js, { headers: { "content-type": "text/javascript; charset=utf-8" } });
    const nav = navigationTarget(u);
    if (nav) return nav;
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

// ---------- oracle: triggers that navigate ----------
// The same pages on both trees. Each holds the broken dialog #bd (focus stays on its trigger, Tab leaves it, Escape does
// not close it) and a trigger A that navigates. For every kind but the deferred ones the new oracle must report what
// d0333f1 did. A deferred navigation (a timer, a meta refresh, armed for the next click) is where the new oracle may
// report more: the case also verifies the page without A, which the classifier compares against (oracle-deferred-nav).
const navPanel = (id: string, top: number) => `<div id="${id}" role="dialog" aria-modal="true" hidden style="position:fixed;left:200px;top:${top}px;width:300px;background:#fff"><button>a ${id}</button><button>b ${id}</button></div>`;
const navOpens = (id: string) => `var d=document.getElementById('${id}');if(d){d.hidden=false;this.setAttribute('aria-expanded','true')}`;
const NAV_B = `<button type="button" id="tb" aria-haspopup="dialog" aria-controls="bd" aria-expanded="false" style="min-height:44px;padding:0 12px" onclick="${navOpens("bd")}">open bd</button>${navPanel("bd", 100)}`;
const NAV_VEIL = "var v=document.createElement('div');v.textContent='Loading';v.style.cssText='position:fixed;inset:0;background:#fff;z-index:99';document.body.appendChild(v);";
const navDoc = (body: string) => `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:24px;background:#fff;color:#111;font-family:sans-serif}</style></head><body><main><h1>Navigation</h1>${body}</main></body></html>`;
/** A that changes the page and then navigates away by its own click. */
const navSelf = (fx: string, nav: string) => `<button type="button" class="na" aria-haspopup="dialog" style="min-height:44px" onclick="${fx}${nav}">A</button>`;
/** A that opens its own broken dialog #ad: `tag` and `attrs` decide how its click navigates. */
const navOpener = (tag: "a" | "button", attrs: string) => `<${tag} id="ta" ${attrs} aria-haspopup="dialog" aria-controls="ad" aria-expanded="false" style="min-height:44px" onclick="${navOpens("ad")}">A</${tag}>${navPanel("ad", 300)}`;
const REMOVE_B = "document.getElementById('bd').remove();";
type NavAt = "plain" | "fragment" | "query-fragment" | "redirect" | "redirect-plain";
interface NavPage { readonly name: string; readonly body: string; readonly at: NavAt; readonly deferred?: boolean }
const NAV_PAGES: NavPage[] = [
  // defect 1: the reload after a self-navigating trigger, at every URL form
  ...(["plain", "fragment", "query-fragment", "redirect"] as const).map((at): NavPage => ({ name: `self-remove-${at}`, body: navSelf(REMOVE_B, "location.href='/elsewhere'") + NAV_B, at })),
  { name: "self-veil-reload-fragment", body: navSelf(NAV_VEIL, "location.reload()") + NAV_B, at: "fragment" },
  { name: "self-form-get-fragment", body: `<form method="get" action="/elsewhere">${navOpener("button", "")}</form>${NAV_B}`, at: "fragment" },
  // defect 2: clicks that leave the document in place
  { name: "stays-mailto", body: navOpener("a", `href="mailto:someone@example.com"`) + NAV_B, at: "plain" },
  { name: "stays-tel", body: NAV_B + navOpener("a", `href="tel:+10000000000"`), at: "fragment" },
  { name: "stays-download", body: navOpener("a", `href="/file.bin" download`) + NAV_B, at: "plain" },
  { name: "stays-attachment", body: navOpener("a", `href="/nav-attachment"`) + NAV_B, at: "query-fragment" },
  { name: "stays-no-content", body: navOpener("a", `href="/nav-no-content"`) + NAV_B, at: "plain" },
  { name: "stays-octet-stream", body: navOpener("a", `href="/nav-octet"`) + NAV_B, at: "plain" },
  { name: "stays-tiff", body: NAV_B + navOpener("a", `href="/nav-scan.tiff"`), at: "fragment" },
  { name: "stays-form-post", body: `<form method="post" action="/submit">${navOpener("button", "")}</form>${NAV_B}`, at: "plain" },
  { name: "stays-page-cancels", body: `<script>navigation.addEventListener("navigate", function (e) { if (e.destination.url.indexOf("/cancelled") >= 0) e.preventDefault(); });</script>${navOpener("a", `href="/cancelled"`)}${NAV_B}`, at: "plain" },
  // kinds the two trees already handled alike
  { name: "same-javascript-href", body: navOpener("a", `href="javascript:void(0)"`) + NAV_B, at: "plain" },
  { name: "same-target-blank", body: navOpener("a", `href="/elsewhere" target="_blank"`) + NAV_B, at: "plain" },
  { name: "same-iframe", body: `<iframe id="fr" src="about:blank" title="frame"></iframe><button type="button" id="ta" aria-haspopup="dialog" aria-controls="ad" aria-expanded="false" style="min-height:44px" onclick="document.getElementById('fr').src='/elsewhere';${navOpens("ad")}">A</button>${navPanel("ad", 300)}${NAV_B}`, at: "plain" },
  { name: "same-hash", body: `<button type="button" id="ta" aria-haspopup="dialog" aria-controls="ad" aria-expanded="false" style="min-height:44px" onclick="location.hash='moved';${navOpens("ad")}">A</button>${navPanel("ad", 300)}${NAV_B}`, at: "plain" },
  { name: "same-intercept", body: `<script>navigation.addEventListener("navigate", function (e) { if (e.canIntercept && e.destination.url.indexOf("/spa") >= 0) e.intercept({ handler: function () {} }); });</script>${navOpener("a", `href="/spa"`)}${NAV_B}`, at: "plain" },
  { name: "same-start-redirect", body: navOpener("button", `type="button"`) + NAV_B, at: "redirect-plain" },
  { name: "same-no-navigation", body: navOpener("button", `type="button"`) + NAV_B, at: "fragment" },
  // defect 3: the navigation lands later
  { name: "later-timer-0", body: navSelf("", "setTimeout(function(){location.href='/elsewhere'},0)") + NAV_B, at: "plain", deferred: true },
  { name: "later-reload-30", body: navSelf("", "setTimeout(function(){location.reload()},30)") + NAV_B, at: "fragment", deferred: true },
  { name: "later-veil-30", body: navSelf(NAV_VEIL, "setTimeout(function(){location.href='/elsewhere'},30)") + NAV_B, at: "plain", deferred: true },
  { name: "later-armed-veil", body: navSelf("", `document.addEventListener('click',function f(){document.removeEventListener('click',f,true);${NAV_VEIL}setTimeout(function(){location.href='/elsewhere'},0)},true);`) + NAV_B, at: "query-fragment", deferred: true },
  { name: "later-meta-refresh", body: navSelf(`var m=document.createElement('meta');m.httpEquiv='refresh';m.content='0;url=/elsewhere';document.head.appendChild(m);${NAV_VEIL}`, "") + NAV_B, at: "plain", deferred: true },
];
/** Targets the navigation pages send requests to, and the redirect in front of a page. */
function navigationTarget(u: URL): Response | null {
  if (u.pathname.startsWith("/nav-r/")) return new Response(null, { status: 302, headers: { location: u.pathname.slice("/nav-r".length) + u.search } });
  if (u.pathname === "/nav-attachment") return new Response("a,b\n", { headers: { "content-type": "text/csv", "content-disposition": "attachment; filename=a.csv" } });
  if (u.pathname === "/nav-no-content") return new Response(null, { status: 204 });
  if (u.pathname === "/nav-octet") return new Response("bin", { headers: { "content-type": "application/octet-stream" } });
  if (u.pathname === "/nav-scan.tiff") return new Response("II*", { headers: { "content-type": "image/tiff" } });
  return null;
}
function navUrl(base: string, t: Tree, name: string, at: NavAt): string {
  const path = `/${t.side === "new" ? "new" : "old"}/nav-${name}`;
  return base + { plain: path, fragment: `${path}#top`, "query-fragment": `${path}?x=1#/route`, redirect: `/nav-r${path}#top`, "redirect-plain": `/nav-r${path}` }[at];
}
async function navReport(t: Tree, url: string): Promise<unknown> {
  return reduceReport(await (await engineFor(t)).verify({ url, viewports: ["1280x800"], timeoutBudgetMs: 60000 }));
}
/** A deferred page: its report (a throw is part of the value, so both trees return one) and the page without A. */
export async function deferredNavigationValue(base: string, t: Tree, p: NavPage): Promise<{ report: unknown; withoutTrigger: unknown }> {
  const report = await navReport(t, navUrl(base, t, p.name, p.at)).catch((e: Error) => ({ threw: String(e?.message ?? e).split("\n")[0] }));
  return { report, withoutTrigger: await navReport(t, navUrl(base, t, `${p.name}-without`, p.at)) };
}
function navigationCases(base: string): Case[] {
  for (const side of ["old", "new"]) for (const p of NAV_PAGES) {
    pageHtml.set(`/${side}/nav-${p.name}`, navDoc(p.body));
    if (p.deferred) pageHtml.set(`/${side}/nav-${p.name}-without`, navDoc(NAV_B));
  }
  return NAV_PAGES.map((p): Case => p.deferred
    // old throws or loses findings at random, so its rerun is no control; the classifier checks the case as a whole
    ? { exp: "KikuOracleEngine", label: `verify navigation ${p.name}`, input: { page: p.name, at: p.at }, tags: { kind: "oracle-navigation", deferred: true }, control: false, run: (t) => deferredNavigationValue(base, t, p) }
    : { exp: "KikuOracleEngine", label: `verify navigation ${p.name}`, input: { page: p.name, at: p.at }, tags: { kind: "oracle-navigation" }, control: true, run: (t) => navReport(t, navUrl(base, t, p.name, p.at)) });
}
/** --self-check for oracle-deferred-nav: the real old and new values of the page whose veil hides #bd, which d0333f1 misses. */
export async function navigationSelfCheckValues(oldT: Tree, newT: Tree): Promise<{ old: unknown; new: unknown; page: string }> {
  const base = serve();
  navigationCases(base);
  const p = NAV_PAGES.find((x) => x.name === "later-veil-30")!;
  return { old: await deferredNavigationValue(base, oldT, p), new: await deferredNavigationValue(base, newT, p), page: p.name };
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
  cases.push(...navigationCases(base));
  // runtime scripts: the same interaction sequence on each tree's own page
  for (const [exp, page] of [["KIKU_PRIMITIVES_RUNTIME_SCRIPT", "primitives-runtime"], ["KIKU_PRIMITIVES_RUNTIME_SCRIPT", "showcase"], ["KIKU_ELEMENTS_RUNTIME_SCRIPT", "elements-runtime"]] as const) {
    cases.push({ exp, label: `interaction trace ${page}`, input: page, tags: { kind: "browser" }, control: true, run: (t) => interactionTrace(t, urlFor(t, page)) });
  }
  cases.push(...(await elementsPathCases(env, trees, base)));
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

// ---------- custom elements: old module vs new module, old script vs new script ----------
// Each tree's `src/elements.ts` is bundled for the browser (Bun.build, in memory) for the module path, and the tree's
// KIKU_ELEMENTS_RUNTIME_SCRIPT is inlined for the script path. Every case drives one seeded sequence of clicks, hovers,
// keys, typed text and public method calls through a fresh page and records, after each step, the light DOM, the
// focused element, input values and selection, host `value` getters, and the events dispatched (kiku:change,
// kiku:confirm, change, input, focusin, and each keydown with its defaultPrevented and whether it bubbled to window).

type ElPath = "module" | "script";
type Act =
  | { readonly k: "click" | "hover"; readonly n: number }
  | { readonly k: "sel"; readonly sel: string }
  | { readonly k: "key"; readonly key: string }
  | { readonly k: "type"; readonly text: string }
  | { readonly k: "outside" }
  | { readonly k: "api"; readonly n: number; readonly m: number }
  | { readonly k: "apiAll" }
  | { readonly k: "names" };
/** module: "plain" calls defineKikuElements() once, "split" defines kiku-dialog through one call and the rest through a second.
 *  script: "plain" loads the runtime script once, "split" loads it, inserts more widgets, and loads it again. */
type Boot = "plain" | "split";

const EL_CSS = `<style>
body{margin:0;font:14px/1.4 sans-serif}#root{padding:8px;width:520px}.edge{position:absolute;right:4px;top:320px}.wide{width:320px}
kiku-dialog [data-slot=panel]:not([data-open]),kiku-drawer [data-slot=panel]:not([data-open]),kiku-alert-dialog [data-slot=panel]:not([data-open]),[data-slot=backdrop]:not([data-open]),kiku-popover [data-slot=positioner]:not([data-open]),kiku-popover [data-slot=panel]:not([data-open]),kiku-menu [data-slot=panel]:not([data-open]),kiku-select [data-slot=panel]:not([data-open]),kiku-combobox [data-slot=panel]:not([data-open]),kiku-tooltip [data-slot=panel]:not([data-open]){display:none}
[data-slot=backdrop][data-open]{position:fixed;inset:0;background:#0003;z-index:1}
kiku-dialog [data-slot=panel][data-open],kiku-drawer [data-slot=panel][data-open],kiku-alert-dialog [data-slot=panel][data-open]{position:fixed;left:120px;top:80px;width:300px;background:#fff;z-index:2;padding:8px}
kiku-popover [data-slot=positioner],kiku-menu [data-slot=panel],.edge [data-slot=panel]{position:absolute;background:#fff;z-index:3}
kiku-select [data-slot=panel],kiku-combobox [data-slot=panel],kiku-tooltip [data-slot=panel]{position:fixed;background:#fff;z-index:3}
</style>`;

const EL_FIXTURES: Record<string, string> = {
  "kiku-dialog": `<kiku-dialog id="h"><button data-slot="trigger">Open dialog</button><div data-slot="backdrop"></div><div data-slot="panel"><h2 data-slot="title">Title</h2><input aria-label="name"><button>Save</button><button data-slot="close">x</button></div></kiku-dialog><kiku-dialog id="h2"><button data-slot="trigger">Bare</button><div data-slot="panel"><p>nothing to focus</p></div></kiku-dialog>`,
  "kiku-popover": `<kiku-popover id="h"><button data-slot="trigger">Pop</button><div data-slot="positioner"><div data-slot="panel"><a href="#x">Link</a><button>In</button></div></div></kiku-popover><div class="edge"><kiku-popover id="h2"><button data-slot="trigger">Edge</button><div data-slot="panel" class="wide">edge <button>b</button></div></kiku-popover></div>`,
  "kiku-tabs": `<kiku-tabs id="h"><div data-slot="list"><button data-slot="tab">a</button><button data-slot="tab">b</button><button data-slot="tab">c</button></div><div data-slot="panel">pa</div><div data-slot="panel">pb <button>in b</button></div><div data-slot="panel">pc</div></kiku-tabs><kiku-tabs id="h2" default-index="2"><div role="tablist"><button role="tab">x</button><button role="tab" aria-selected="true">y</button></div><div role="tabpanel">px</div><div role="tabpanel">py</div></kiku-tabs>`,
  "kiku-menu": `<kiku-menu id="h"><button data-slot="trigger">Menu</button><div data-slot="panel"><button data-slot="item">One</button><button data-slot="item" disabled>Two</button><button data-slot="item">Three</button><a role="menuitem" href="#f">Four</a></div></kiku-menu><div class="edge"><kiku-menu id="h2"><button data-slot="trigger">Edge</button><div data-slot="panel" class="wide"><button data-slot="item">E1</button><button data-slot="item">E2</button></div></kiku-menu></div>`,
  "kiku-accordion": `<kiku-accordion id="h" open-index="1"><button data-slot="trigger">A</button><div data-slot="panel">pa</div><button data-slot="trigger">B</button><div data-slot="panel">pb</div><div data-slot="trigger" tabindex="0">C</div><div data-slot="panel">pc</div></kiku-accordion>`,
  "kiku-toast": `<kiku-toast id="h" open><div data-slot="viewport"><div data-slot="item">Saved <button data-slot="close">x</button></div></div></kiku-toast><kiku-toast id="h2"><div data-slot="item">Later <button data-slot="close" aria-label="Hide">x</button></div></kiku-toast>`,
  "kiku-switch": `<kiku-switch id="h" aria-label="Wifi"></kiku-switch><kiku-switch id="h2" checked>Bluetooth</kiku-switch><kiku-switch id="h3"><span role="switch" aria-label="Span switch"></span></kiku-switch><kiku-switch id="h4" disabled aria-label="Off"></kiku-switch>`,
  "kiku-tooltip": `<kiku-tooltip id="h"><button data-slot="anchor">Help</button><div data-slot="panel">Tip text</div></kiku-tooltip><kiku-tooltip id="h2"><a href="#t" data-slot="anchor">Link tip</a><div data-slot="panel">Second</div></kiku-tooltip>`,
  "kiku-drawer": `<kiku-drawer id="h" side="left"><button data-slot="trigger">Drawer</button><div data-slot="backdrop"></div><div data-slot="panel"><h2 data-slot="title">Nav</h2><a href="#a">A</a><button data-slot="close">x</button></div></kiku-drawer><kiku-drawer id="h2"><button data-slot="trigger">Bare</button><div data-slot="panel">text</div></kiku-drawer>`,
  "kiku-select": `<kiku-select id="h"><button data-slot="trigger"><span data-slot="value">Pick</span></button><div data-slot="panel"><button data-slot="item">One</button><button data-slot="item" data-value="two">Two</button><div role="option" data-value="">None</div><button data-slot="item">Three</button></div></kiku-select><kiku-select id="h2" value="b"><button data-slot="trigger"></button><div data-slot="panel"><button data-slot="item" data-value="a">A</button><button data-slot="item" data-value="b">B</button></div></kiku-select>`,
  "kiku-combobox": `<kiku-combobox id="h"><input data-slot="input" aria-label="fruit"><div data-slot="panel"><div data-slot="option">alpha</div><div data-slot="option" data-value="b">beta</div><div data-slot="option" data-value="">none</div><div data-slot="option">gamma</div><div data-slot="empty">No match</div></div></kiku-combobox>`,
  "kiku-alert-dialog": `<kiku-alert-dialog id="h"><button data-slot="trigger">Delete</button><div data-slot="backdrop"></div><div data-slot="panel"><h2 data-slot="title">Sure?</h2><p data-slot="description">Gone forever</p><button data-slot="cancel">Cancel</button><button data-slot="confirm">Delete</button></div></kiku-alert-dialog>`,
};
const ALL_WIDGETS = Object.values(EL_FIXTURES).join("\n");
const BARE_WIDGETS = Object.keys(EL_FIXTURES).map((tag, i) => `<${tag} id="e${i}"></${tag}>`).join("");

const click = (sel: string): Act => ({ k: "sel", sel });
const key = (k: string): Act => ({ k: "key", key: k });
interface Scenario { readonly name: string; readonly html: string; readonly acts: readonly Act[]; readonly boot?: Boot; readonly exception?: "missing-slots" | "names" }
/** Every place where the two implementations at d0333f1 disagreed, plus the two allowed exceptions. Each runs on both paths. */
const EL_SCENARIOS: Scenario[] = [
  { name: "menu Home and End", html: EL_FIXTURES["kiku-menu"]!, acts: [click("#h [data-slot=trigger]"), key("End"), key("Home"), key("ArrowDown"), key("End"), key("ArrowUp"), key("Home")] },
  { name: "select option with data-value empty", html: `<kiku-select id="h"><button data-slot="trigger">Pick</button><div data-slot="panel"><button data-slot="item" data-value="">Nothing</button><button data-slot="item">Some</button></div></kiku-select>`, acts: [click("#h [data-slot=trigger]"), click('#h [data-value=""]'), click("#h [data-slot=trigger]"), key("ArrowDown"), key("ArrowUp"), key("Enter")] },
  { name: "select value getter with data-value empty", html: `<kiku-select id="h" data-value="" value="x"><button data-slot="trigger">Pick</button><div data-slot="panel"><button data-slot="item" data-value="a">A</button></div></kiku-select>`, acts: [key("Tab")] },
  { name: "combobox initial value empty", html: `<kiku-combobox id="h" value=""><input data-slot="input" aria-label="c"><div data-slot="panel"><div data-slot="option" data-value="">none</div><div data-slot="option">alpha</div></div></kiku-combobox>`, acts: [click("#h input")] },
  { name: "combobox choose option with data-value empty", html: `<kiku-combobox id="h"><input data-slot="input" aria-label="c"><div data-slot="panel"><div data-slot="option">alpha</div><div data-slot="option" data-value="">none</div></div></kiku-combobox>`, acts: [click("#h input"), click('#h [data-value=""]'), click("#h input"), key("ArrowDown"), key("Enter")] },
  { name: "combobox ArrowUp with no visible option", html: EL_FIXTURES["kiku-combobox"]!, acts: [click("#h input"), { k: "type", text: "zzz" }, key("ArrowUp"), key("ArrowDown"), key("ArrowUp")] },
  { name: "switch with empty aria-label", html: `<kiku-switch id="h" aria-label="">Wifi</kiku-switch><kiku-switch id="h2">Plain</kiku-switch>`, acts: [click("#h [role=switch]")] },
  { name: "tabs default-index Infinity", html: `<kiku-tabs id="h" default-index="Infinity"><div data-slot="list"><button data-slot="tab">a</button><button data-slot="tab">b</button><button data-slot="tab">c</button></div><div data-slot="panel">pa</div><div data-slot="panel">pb</div><div data-slot="panel">pc</div></kiku-tabs><kiku-tabs id="h2" default-index="-Infinity"><div data-slot="list"><button data-slot="tab">x</button><button data-slot="tab">y</button></div></kiku-tabs>`, acts: [key("Tab"), key("ArrowRight")] },
  { name: "tabs list lookup with tablist before list slot", html: `<kiku-tabs id="h"><div role="tablist"><button role="tab">r1</button><button role="tab">r2</button></div><div data-slot="list"><button data-slot="tab">s1</button><button data-slot="tab">s2</button></div><div data-slot="panel">p1</div><div data-slot="panel">p2</div></kiku-tabs>`, acts: [key("Tab"), key("ArrowRight"), key("End")] },
  { name: "mount flag with a non-1 value", html: `<kiku-dialog id="h" data-kiku-el-mounted="yes"><button data-slot="trigger">Open</button><div data-slot="panel"><button>A</button></div></kiku-dialog><kiku-switch id="h2" data-kiku-el-mounted="1" aria-label="s"></kiku-switch>`, acts: [click("#h [data-slot=trigger]"), key("Escape")] },
  { name: "dialog title when the panel has aria-labelledby", html: `<kiku-dialog id="h"><button data-slot="trigger">Open</button><div data-slot="panel" aria-labelledby="mine"><h2 data-slot="title">T</h2><button>A</button></div></kiku-dialog><span id="mine">Mine</span><kiku-drawer id="h3"><button data-slot="trigger">D</button><div data-slot="panel" aria-labelledby="mine"><h2 data-slot="title">DT</h2></div></kiku-drawer><kiku-popover id="h2"><button data-slot="trigger">P</button><div data-slot="panel">x</div></kiku-popover>`, acts: [click("#h [data-slot=trigger]")] },
  { name: "id counter across definitions", html: `<kiku-dialog id="h"><button data-slot="trigger">Open</button><div data-slot="panel"><button>A</button></div></kiku-dialog><kiku-popover id="h2"><button data-slot="trigger">P</button><div data-slot="panel">x</div></kiku-popover>`, boot: "split", acts: [click("#h [data-slot=trigger]"), key("Escape")] },
  { name: "popover clamped at the viewport edge", html: EL_FIXTURES["kiku-popover"]!, acts: [click("#h2 [data-slot=trigger]"), click("#h [data-slot=trigger]")] },
  { name: "open close toggle with missing slots", html: BARE_WIDGETS, acts: [{ k: "apiAll" }], exception: "missing-slots" },
  { name: "instance property and method names", html: ALL_WIDGETS, acts: [{ k: "names" }], exception: "names" },
];

const EL_KEYS = ["Home", "End", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Escape", "Tab", "Shift+Tab", "Enter", "Space"];
function genActs(rng: Rng, n: number): Act[] {
  const acts: Act[] = [{ k: "click", n: 0 }];
  while (acts.length < n) {
    const r = rng.next();
    if (r < 0.3) acts.push({ k: "click", n: rng.int(0, 40) });
    else if (r < 0.75) acts.push({ k: "key", key: rng.pick(EL_KEYS) });
    else if (r < 0.83) acts.push({ k: "type", text: rng.pick(["a", "al", "b", "e", "ta", "zz"]) });
    else if (r < 0.88) acts.push({ k: "hover", n: rng.int(0, 40) });
    else if (r < 0.92) acts.push({ k: "outside" });
    else acts.push({ k: "api", n: rng.int(0, 8), m: rng.int(0, 40) });
  }
  return acts;
}

// Installed before kiku loads, so every listener below runs before any kiku listener on the same event.
const RECORDER = `<script>(() => {
  const d = (el) => !el || !el.tagName ? String(el && el.nodeName) : el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (el.getAttribute("data-slot") ? "[" + el.getAttribute("data-slot") + "]" : "") + ":" + (el.textContent || "").trim().slice(0, 16);
  window.__desc = d; window.__log = [];
  for (const t of ["kiku:change", "kiku:confirm", "change", "input", "focusin"]) document.addEventListener(t, (e) => window.__log.push([t, d(e.target), e.detail === undefined ? null : JSON.stringify(e.detail)]), true);
  let cur = null;
  window.addEventListener("keydown", (e) => { const r = cur = { keydown: e.key, target: d(e.target), bubbled: false, prevented: null }; window.__log.push(r); setTimeout(() => { r.prevented = e.defaultPrevented; }, 0); }, true);
  window.addEventListener("keydown", () => { if (cur) cur.bubbled = true; });
})();</script>`;

const noClose = (s: string) => s.replace(/<\/script/gi, "<\\/script");
function bootHtml(path: ElPath, boot: Boot, moduleUrl: string, script: string): string {
  if (path === "module") {
    const call = boot === "split"
      ? `const only = (tag) => ({ get: (t) => (t === tag ? undefined : true), define: (t, c) => customElements.define(t, c) }); defineKikuElements(only("kiku-dialog")); defineKikuElements();`
      : "defineKikuElements();";
    return `<script type="module">import { defineKikuElements } from "${moduleUrl}"; ${call} window.__kikuReady = 1;</script>`;
  }
  const tag = `<script>${noClose(script)}</script>`;
  return boot === "split"
    ? `${tag}<script>document.getElementById("root").insertAdjacentHTML("beforeend", '<kiku-popover id="late"><button data-slot="trigger">Late</button><div data-slot="panel">l</div></kiku-popover>');</script>${tag}<script>window.__kikuReady = 1;</script>`
    : `${tag}<script>window.__kikuReady = 1;</script>`;
}
const elPage = (html: string, bootTag: string) => `<!doctype html><html><head><meta charset="utf-8">${EL_CSS}${RECORDER}</head><body><div id="root">${html}</div>${bootTag}</body></html>`;

/** Bundle a tree's src/elements.ts for the browser in memory (no outdir, so nothing is written into either checkout). */
async function bunBundle(root: string, mutate?: (src: string) => string): Promise<string> {
  const plugins: Bun.BunPlugin[] = mutate ? [{ name: "mutant", setup(b) { b.onLoad({ filter: /[\\/]src[\\/]elements\.ts$/ }, async (a) => ({ contents: mutate(await Bun.file(a.path).text()), loader: "ts" })); } }] : [];
  const res = await Bun.build({ entrypoints: [join(root, "src", "elements.ts")], target: "browser", format: "esm", plugins });
  if (!res.success || res.outputs.length !== 1) throw new Error(`Bun.build failed for ${root}: ${res.logs.join("; ")}`);
  return res.outputs[0]!.text();
}
/** The same modules transpiled one by one by TypeScript (type erasure only, imports rewritten to .js), served as native ESM. */
function tscModules(root: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of readdirSync(join(root, "src")).filter((f) => /^elements[\w.-]*\.ts$/.test(f) && !f.endsWith(".d.ts"))) {
    const js = ts.transpileModule(readFileSync(join(root, "src", f), "utf8"), { fileName: f, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, rewriteRelativeImportExtensions: true } }).outputText;
    out.set(f.replace(/\.ts$/, ".js"), js);
  }
  return out;
}

const PICK = (n: number) => {
  const c = [...document.querySelectorAll<HTMLElement>("#root *")].filter((e) => e.checkVisibility() && e.getBoundingClientRect().width > 0 && e.matches("button,input,a,[data-slot],[role=option],[role=tab],[role=menuitem],[role=switch]"));
  if (!c.length) return null;
  const e = c[n % c.length]!, r = e.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, d: (window as any).__desc(e) as string };
};
const PICK_SEL = (sel: string) => {
  const e = document.querySelector<HTMLElement>(sel);
  if (!e || !e.checkVisibility()) return null;
  const r = e.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, d: (window as any).__desc(e) as string };
};
const API_CALLS: [string, unknown?][] = [["open"], ["close"], ["toggle"], ["close", true], ["selectTab", 1], ["selectTab", 0], ["toggleItem", 0], ["toggleItem", 1], ["setChecked", true], ["setChecked", false], ["selectValue", "two"], ["selectValue", ""], ["=value", "Three"], ["=value", ""]];
const API = ([n, m, calls]: [number, number, [string, unknown?][]]) => {
  const hosts = [...document.querySelectorAll<HTMLElement>("#root *")].filter((e) => e.tagName.startsWith("KIKU-"));
  const h = hosts[n % hosts.length] as any;
  if (!h) return "no host";
  const [name, arg] = calls[m % calls.length]!;
  const label = `${h.id}.${name}`;
  try {
    if (name === "=value") { if (!("value" in h)) return `${label}:absent`; h.value = arg; return `${label}:ok`; }
    if (typeof h[name] !== "function") return `${label}:absent`;
    h[name](arg); return `${label}:ok`;
  } catch (e) { return `${label}:threw ${(e as Error).constructor.name}`; }
};
const API_ALL = () => [...document.querySelectorAll<HTMLElement>("#root *")].filter((e) => e.tagName.startsWith("KIKU-")).flatMap((h: any) => ["open", "close", "toggle"].map((m) => {
  if (typeof h[m] !== "function") return `${h.id}.${m}:absent`;
  try { h[m](); return `${h.id}.${m}:ok`; } catch (e) { return `${h.id}.${m}:threw ${(e as Error).constructor.name}`; }
})).join(", ");
const NAMES = () => [...document.querySelectorAll<HTMLElement>("#root *")].filter((e) => e.tagName.startsWith("KIKU-")).map((h) => {
  const names = new Set(Object.getOwnPropertyNames(h));
  for (let p = Object.getPrototypeOf(h); p && p !== HTMLElement.prototype; p = Object.getPrototypeOf(p)) for (const n of Object.getOwnPropertyNames(p)) names.add(n);
  return `${h.id}:${h.constructor.name}:${[...names].sort().join(",")}`;
}).join(" ");
const SNAP = () => {
  const root = document.getElementById("root")!;
  return {
    html: root.innerHTML,
    active: (window as any).__desc(document.activeElement) as string,
    inputs: [...root.querySelectorAll("input")].map((i) => `${i.value}|${i.selectionStart}|${i.selectionEnd}`),
    values: [...root.querySelectorAll<HTMLElement>("*")].filter((e) => e.tagName.startsWith("KIKU-") && "value" in e).map((e) => `${e.id}=${JSON.stringify((e as any).value)}`),
    log: ((window as any).__log as unknown[]).splice(0),
  };
};

const actLabel = (a: Act) => (a.k === "key" ? a.key : a.k === "type" ? `type ${a.text}` : a.k === "sel" ? `click ${a.sel}` : a.k === "click" || a.k === "hover" ? `${a.k} #${a.n}` : a.k === "api" ? `api ${a.n}/${a.m}` : a.k);

export async function elementsTrace(t: Tree, url: string, acts: readonly Act[]): Promise<unknown> {
  const browser = await (await engineFor(t)).ensureBrowser();
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  const errors: string[] = [];
  page.on("pageerror", (e: Error) => errors.push(e.message));
  try {
    await page.goto(url);
    await page.waitForFunction(() => (window as any).__kikuReady === 1, null, { timeout: 60000 });
    // Two animation frames include a rendering update, where Chromium blurs a focused element that became display:none
    // ("focus fixup"). A plain timer can run before that update, which made focus differ between runs of one tree.
    const settle = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 0)))));
    await settle();
    const steps: unknown[] = [{ act: "load", ...(await page.evaluate(SNAP)) }];
    for (const a of acts) {
      let note = "";
      if (a.k === "click" || a.k === "hover" || a.k === "sel") {
        const p = a.k === "sel" ? await page.evaluate(PICK_SEL, a.sel) : await page.evaluate(PICK, a.n);
        if (!p) note = "nothing to pick";
        else { note = p.d; if (a.k === "hover") await page.mouse.move(p.x, p.y); else await page.mouse.click(p.x, p.y); }
      } else if (a.k === "key") await page.keyboard.press(a.key);
      else if (a.k === "type") await page.keyboard.type(a.text);
      else if (a.k === "outside") await page.mouse.click(790, 590);
      else if (a.k === "api") note = await page.evaluate(API, [a.n, a.m, API_CALLS] as [number, number, [string, unknown?][]]);
      else if (a.k === "apiAll") note = await page.evaluate(API_ALL);
      else note = await page.evaluate(NAMES);
      await settle();
      steps.push({ act: actLabel(a), note, ...(await page.evaluate(SNAP)) });
    }
    return { steps, errors };
  } finally { await page.close(); }
}

interface ElCase { readonly path: ElPath; readonly name: string; readonly html: string; readonly acts: readonly Act[]; readonly boot: Boot; readonly exception?: string }

/** Pages for one tree under `prefix`: the module page loads `<prefix>/bun/elements.js`, the script page inlines `script`. */
export async function registerElementPages(prefix: string, t: Tree, list: readonly ElCase[], mutate?: (src: string) => string): Promise<void> {
  scripts.set(`${prefix}/bun/elements.js`, await bunBundle(t.root, mutate));
  for (const [f, js] of tscModules(t.root)) scripts.set(`${prefix}/tsc/${f}`, js);
  const script = String(t.idx.KIKU_ELEMENTS_RUNTIME_SCRIPT);
  list.forEach((c, i) => {
    pageHtml.set(`${prefix}/el/${i}`, elPage(c.html, bootHtml(c.path, c.boot, `${prefix}/bun/elements.js`, script)));
    if (c.path === "module") pageHtml.set(`${prefix}/el-tsc/${i}`, elPage(c.html, bootHtml("module", c.boot, `${prefix}/tsc/elements.js`, script)));
  });
}

export function elementsCaseList(env: Env): ElCase[] {
  const list: ElCase[] = [];
  const seeds = Math.max(1, Math.round(3 * env.scale));
  for (const path of ["module", "script"] as const) {
    for (const [ti, tag] of Object.keys(EL_FIXTURES).entries()) {
      for (let s = 0; s < seeds; s++) {
        // same seed on both paths, so the module and the script cases of a tag replay the same sequence
        list.push({ path, name: `${tag} seq ${s}`, html: EL_FIXTURES[tag]!, acts: genActs(new Rng((env.seed ^ (ti * 7919 + s * 104729)) >>> 0), 22), boot: "plain" });
      }
    }
    for (const sc of EL_SCENARIOS) list.push({ path, name: sc.name, html: sc.html, acts: sc.acts, boot: sc.boot ?? "plain", ...(sc.exception ? { exception: sc.exception } : {}) });
  }
  return list;
}

async function elementsPathCases(env: Env, trees: { old: Tree; new: Tree }, base: string): Promise<Case[]> {
  const list = elementsCaseList(env);
  for (const t of [trees.old, trees.new]) await registerElementPages(`/${t.side}`, t, list);
  const url = (t: Tree, kind: "el" | "el-tsc", i: number) => `${base}/${t.side === "new" ? "new" : "old"}/${kind}/${i}`;
  const cases: Case[] = list.map((c, i) => ({
    exp: c.path === "module" ? "defineKikuElements" : "KIKU_ELEMENTS_RUNTIME_SCRIPT",
    label: `elements ${c.path} ${c.name}`, input: { path: c.path, name: c.name, boot: c.boot, acts: c.acts.map(actLabel) },
    tags: { kind: "elements", path: c.path, ...(c.exception ? { exception: c.exception } : {}) }, control: true,
    run: (t) => elementsTrace(t, url(t, "el", i), c.acts),
  }));
  // Bundling check: the Bun.build bundle and the one-file-at-a-time TypeScript transpile of the same tree must give the
  // same trace. Any mismatch is reported in the value, and differential.ts fails the run on it.
  const parity = list.map((c, i) => [c, i] as const).filter(([c]) => c.path === "module" && (c.name.endsWith("seq 0") || EL_SCENARIOS.some((s) => s.name === c.name)));
  cases.push({
    exp: "defineKikuElements", label: "elements module bundle parity (Bun.build vs tsc transpile)", input: parity.map(([c]) => c.name),
    tags: { kind: "elements-parity" }, control: false,
    run: async (t) => {
      const mismatches: string[] = [];
      for (const [c, i] of parity) {
        const a = await capture(() => elementsTrace(t, url(t, "el", i), c.acts)), b = await capture(() => elementsTrace(t, url(t, "el-tsc", i), c.acts));
        const d = outcomeDiffs(a, b);
        if (d.length) mismatches.push(`${c.name}: ${d[0]!.path}`);
      }
      return { checked: parity.length, mismatches };
    },
  });
  return cases;
}

/** --self-check for the element comparison: the menu Home/End scenario on the module path must be identical old vs new,
 *  and must differ once `mutate` removes End handling from the new tree's source. Returns the two leaf-diff counts. */
export async function elementsSelfCheck(oldT: Tree, newT: Tree, mutate: (src: string) => string): Promise<{ clean: number; perturbed: number; mutantApplied: boolean }> {
  const base = serve();
  const sc = EL_SCENARIOS.find((s) => s.name === "menu Home and End")!;
  const list: ElCase[] = [{ path: "module", name: sc.name, html: sc.html, acts: sc.acts, boot: "plain" }];
  const src = readFileSync(join(newT.root, "src", "elements.ts"), "utf8");
  const mutantApplied = mutate(src) !== src;
  await registerElementPages("/sc-old", oldT, list);
  await registerElementPages("/sc-new", newT, list);
  await registerElementPages("/sc-mut", newT, list, mutate);
  try {
    const run = (prefix: string, t: Tree) => capture(() => elementsTrace(t, `${base}${prefix}/el/0`, sc.acts));
    const o: Outcome = await run("/sc-old", oldT), n = await run("/sc-new", newT), m = await run("/sc-mut", newT);
    const diffs = (x: Outcome, y: Outcome): LeafDiff[] => outcomeDiffs(x, y);
    return { clean: diffs(o, n).length, perturbed: diffs(o, m).length, mutantApplied };
  } finally {
    for (const t of [oldT, newT]) { const e = engines.get(t.root); if (e) { await e.close(); engines.delete(t.root); } }
    server?.stop(true); server = null;
  }
}

export const browserSuites: Suite[] = [(env, trees) => browserCases(env, trees)];
