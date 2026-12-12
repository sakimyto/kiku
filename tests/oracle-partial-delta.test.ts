import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KikuOracleEngine } from "../src/oracle.ts";

async function withFixture(run: (fixture: {
  open: () => KikuOracleEngine;
  url: string;
  opts: { viewports: string[]; manifestPath: string };
  html: (route: string, body: string) => void;
  snapshot: () => string | undefined;
}) => Promise<void>) {
  const scratch = mkdtempSync(join(tmpdir(), "kiku-partial-delta-"));
  const pages = new Map<string, string>();
  const engines: KikuOracleEngine[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: req =>
    new Response(pages.get(new URL(req.url).pathname) ?? "<div hidden>Not ready</div>", {
      headers: { "content-type": "text/html" },
    }) });
  const snapPath = join(scratch, "last-oracle.json");
  try {
    await run({
      open: () => { const engine = new KikuOracleEngine(); engines.push(engine); return engine; },
      url: server.url.origin,
      opts: { viewports: ["800x600"], manifestPath: join(scratch, "manifest.json") },
      html: (route, body) => { pages.set(route, body); },
      snapshot: () => existsSync(snapPath) ? readFileSync(snapPath, "utf8") : undefined,
    });
  } finally {
    await Promise.all(engines.map(engine => engine.close()));
    server.stop(true);
    rmSync(scratch, { recursive: true, force: true });
  }
}

const broken = '<main style="background:#fff;color:#aaa"><p id="faint">Too faint</p></main>';
const repaired = broken.replace("#aaa", "#111");

test("a partial route neither claims a repair nor replaces its complete delta baseline", () =>
  withFixture(async ({ open, opts, html, url, snapshot }) => {
    const engine = open();
    const check = () => engine.verify({ ...opts, url });
    html("/", broken);
    const baseline = await check();
    expect(baseline.partial).toBe(false);
    const id = baseline.violations.find(v => v.code === "COMPUTED_CONTRAST_FAIL")?.id;
    if (!id) throw new Error("Expected a computed contrast violation in the complete baseline");
    const saved = snapshot();
    expect(saved).toBeDefined();

    html("/", "<div hidden>Not ready</div>");
    const partial = await check();
    expect(partial.partialReasons).toEqual(["empty-document"]);
    expect(partial.delta).toBeUndefined();
    expect(snapshot()).toBe(saved);

    html("/", broken);
    expect((await check()).delta).toEqual({ fixed: [], remaining: [id], newlyIntroduced: [] });
    html("/", repaired);
    const fixed = await open().verify({ ...opts, url });
    expect(fixed.partial).toBe(false);
    expect(fixed.delta).toEqual({ fixed: [id], remaining: [], newlyIntroduced: [] });
  }), 20_000);

test("a first partial observation does not create a baseline on disk or in memory", () =>
  withFixture(async ({ open, opts, html, url, snapshot }) => {
    const engine = open();
    expect((await engine.verify({ ...opts, url })).partial).toBe(true);
    expect(snapshot()).toBeUndefined();
    html("/", broken);
    const complete = await engine.verify({ ...opts, url });
    expect(complete.partial).toBe(false);
    expect(complete.violations).not.toHaveLength(0);
    expect(complete.delta).toBeUndefined();
    expect(snapshot()).toBeDefined();
  }), 15_000);

test("the multi-route delta is absent until every route has comparable evidence", () =>
  withFixture(async ({ open, opts, html, url }) => {
    const engine = open();
    html("/", repaired);
    await engine.verify({ ...opts, url });
    const mixed = await engine.verifyRoutes(url, ["/", "/next"], opts);
    expect(mixed.partial).toBe(true);
    expect(mixed.routes[0]?.report.delta).toBeDefined();
    expect(mixed.delta).toBeUndefined();

    html("/next", repaired);
    const crawl = () => engine.crawlAndVerify(url, { ...opts, seedRoutes: ["/next"], maxRoutes: 2 });
    const first = await crawl();
    expect(first.partial).toBe(false);
    expect(first.routes).toHaveLength(2);
    expect(first.routes[1]?.report.delta).toBeUndefined();
    expect(first.delta).toBeUndefined();
    const second = await crawl();
    expect(second.delta).toEqual({ fixed: [], remaining: [], newlyIntroduced: [] });
  }), 20_000);

test("a finding pushed out of the compact report is still unresolved", () =>
  withFixture(async ({ open, opts, url, html, snapshot }) => {
    const engine = open();
    const check = () => engine.verify({ ...opts, url });
    const page = (more: number) => '<main style="color:#aaa;background:white">' +
      Array.from({ length: more }, (_, i) => `<div id="a${i}">Faint text ${i}</div>`).join("") +
      '<div id="z">Original faint text</div></main>';
    html("/", page(0));
    const id = (await check()).violations.find(v => v.target.selector === "#z")!.id;
    const saved = snapshot();
    html("/", page(28));
    const crowded = await check();
    expect(crowded.violations.some(v => v.id === id)).toBe(false);
    expect(crowded.partialReasons).toContain("delta-truncated");
    expect(crowded.delta).toBeUndefined();
    expect(snapshot()).toBe(saved);
    html("/", page(0));
    expect((await check()).delta?.remaining).toEqual([id]);
  }), 15_000);

test("a repair at just one width leaves the same finding outstanding, including across restarts", () =>
  withFixture(async ({ open, opts, url, html }) => {
    const viewports = ["800x600", "375x812"];
    const verify = (widths = viewports) => open().verify({ ...opts, url, viewports: widths, timeoutBudgetMs: 6000 });
    html("/", broken);
    const first = await verify();
    const issue = first.violations.find(v => v.code === "COMPUTED_CONTRAST_FAIL")!;
    expect(issue.viewport).toBe(viewports.join(","));
    html("/", broken + "<style>@media(min-width:600px){#faint{color:#111}}</style>");
    const second = await verify([...viewports].reverse());
    expect(second.violations[0]?.viewport).toBe("375x812");
    expect(second.delta).toEqual({ fixed: [], remaining: [issue.id], newlyIntroduced: [] });
    html("/", repaired);
    expect((await verify()).delta).toEqual({ fixed: [issue.id], remaining: [], newlyIntroduced: [] });
  }), 20_000);

test("switching scope cannot prove a repair in the previous screen or fragment", () =>
  withFixture(async ({ open, opts, url, html }) => {
    const engine = open();
    const target = url + "/#/account";
    for (const change of [{ viewports: ["375x812"] }, { url: url + "/#/help" }, { mode: "component" as const }]) {
      html("/", broken);
      const initial = await engine.verify({ ...opts, url: target });
      expect(initial.violations).not.toHaveLength(0);
      html("/", repaired);
      const other = await open().verify({ ...opts, url: target, ...change });
      expect(other.delta).toBeUndefined();
    }
  }), 25_000);
