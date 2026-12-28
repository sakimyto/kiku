import { expect, test } from "bun:test";
import { parseContractBoundary } from "../src/contract.ts";
import { handleMcpRequest } from "../src/mcp.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { reportChecks } from "../src/oracle-delta.ts";
import type { CompiledContract, KikuOracleReport, OracleViolation } from "../src/types.ts";

const url = "http://localhost/menu";
const violation: OracleViolation = {
  id: "v-1", severity: "error", code: "FOCUS_NOT_RESTORED", invariantId: "escape-closes-and-restores-focus",
  viewport: "1280x800", statePath: ["click(#show)", "Escape"], target: { selector: "#show", role: "button",
    textPreview: "Show", sourceHint: "menu.ts:11", classes: [] }, measured: { observationWindowMs: 500 },
  occurrences: 1, fixHint: { cause: "Focus remained on the sibling", suggestedActions: ["Focus the opener"] },
};
const report: KikuOracleReport = {
  schemaVersion: "1.0", url, mode: "route", durationMs: 100, partial: false, httpStatus: 200,
  summary: { passed: false, errorCount: 1, warningCount: 0, widgetsDiscovered: 1, manifestWidgetsExpected: null,
    statesExplored: 1, suppressedCount: 0, skippedComplexBackgroundCount: 0 },
  violations: [violation], delta: { fixed: [], remaining: ["v-1"], newlyIntroduced: [] },
};

test("a receipt only acknowledges the same complete decision from a fresh verification", async () => {
  let current = report, runs = 0;
  const engine = new class extends KikuOracleEngine {
    override async verify() { runs++; return current; }
  }();
  async function call(args: Record<string, unknown>, name = "kiku_verify") {
    const response = await handleMcpRequest(engine, {
      jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { url, ...args } },
    });
    const result = response.result as { content: { text: string }[]; structuredContent?: unknown; isError?: boolean };
    return { ...result, text: result.content[0]!.text };
  }
  const first = await call({ format: "compact" });
  expect(first.isError).toBeUndefined();
  const { receipt, findings } = JSON.parse(first.text);
  expect(receipt).toMatch(/^[\w-]{22}$/);
  expect(findings[0].source).toBe("menu.ts:11");
  expect(findings[0].viewport).toBe("1280x800");
  const request = { format: "compact", ifMatch: receipt };
  expect((await call(request)).text).toBe("same");
  expect(runs).toBe(2);
  for (const change of [
    { violations: [{ ...violation, measured: { observationWindowMs: 900 } }] },
    { violations: [{ ...violation, fixHint: { ...violation.fixHint, cause: "different cause" } }] },
    { summary: { ...report.summary, statesExplored: 2 } },
    { summary: { ...report.summary, skippedComplexBackgroundCount: 1 } },
    { finalUrl: url + "/redirect" }, { partial: true, partialReasons: ["budget-exhausted"], delta: undefined },
    { delta: { fixed: ["v-2"], remaining: ["v-1"], newlyIntroduced: [] } },
  ]) {
    current = { ...report, ...change };
    const reply = JSON.parse((await call(request)).text);
    if (current.partial) {
      expect(reply.incomplete).toContain("budget-exhausted");
      expect(reply.receipt).toBeUndefined();
    } else expect(reply.findings[0].id).toBe("v-1");
  }
  current = report;
  for (const extra of [{ url: url + "?other" }, { browser: "webkit" }, { viewports: ["375x812"] }]) {
    expect(JSON.parse((await call({ ...request, ...extra })).text).receipt).not.toBe(receipt);
  }
  expect(JSON.parse((await call({ ...request, triggerSelector: "#show" }, "kiku_probe_widget")).text).receipt).not.toBe(receipt);
  expect(JSON.parse((await call({})).text)).toEqual(report);
  expect((await call({ ifMatch: receipt })).isError).toBe(true);
  expect((await call({ format: "compact", ifMatch: "x" })).isError).toBe(true);
});

test("crawl and explicit routes require complete evidence for every entry", async () => {
  const entry = { route: "/menu", url, report };
  let multi: import("../src/types.ts").MultiRouteVerifyReport = {
    schemaVersion: "1.0", baseUrl: url, durationMs: 123, partial: false,
    summary: { passed: false, partial: false, routesChecked: 1, routesFailed: 1, totalErrors: 1,
      totalWarnings: 0, totalWidgetsDiscovered: 1 }, routes: [entry], delta: report.delta,
  };
  const engine = new class extends KikuOracleEngine {
    override async verifyRoutes() { return multi; }
    override async crawlAndVerify() { return multi; }
  }();
  async function call(args: Record<string, unknown>) {
    const res = await handleMcpRequest(engine, { id: 1, jsonrpc: "2.0", method: "tools/call",
      params: { name: "kiku_verify", arguments: { url, format: "compact", ...args } } });
    const reply = res.result as { content: { text: string }[]; structuredContent: Record<string, unknown> };
    return reply.content[0]!.text;
  }
  const routes = ["/menu"];
  const first = JSON.parse(await call({ routes }));
  expect(first.routes[0].scope).toBe("/menu");
  expect(first.routes[0].delta.remaining).toBe("all");
  expect(await call({ routes, ifMatch: first.receipt })).toBe("same");
  const crawl = JSON.parse(await call({ crawl: true, ifMatch: first.receipt }));
  expect(crawl.receipt).not.toBe(first.receipt);
  multi = { ...multi, partial: true, routes: [{ ...entry, error: { message: "unavailable" } }], delta: undefined };
  const incomplete = JSON.parse(await call({ crawl: true, ifMatch: crawl.receipt }));
  expect(incomplete.incomplete).toBeDefined();
  expect(incomplete.routes[0].error).toBe("unavailable");
  expect(incomplete.receipt).toBeUndefined();
});

test("a multi-route handle requires action evidence for every visit", async () => {
  const { engine } = changeSession();
  const complete = await engine.crawlAndVerify();
  const second = complete.routes[1]!;
  second.report = { ...second.report };
  engine.crawlAndVerify = async () => complete;
  for (const format of ["changes", "compact"]) {
    const args = { url, crawl: true, format, ...(format === "compact" && { remember: true }) };
    const reply = await handleMcpRequest(engine, { jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "kiku_verify", arguments: args } });
    const result = reply.result as { isError?: boolean; content: { text: string }[]; structuredContent?: Changes };
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("missing route evidence");
    expect(result.structuredContent?.recheck).toBeUndefined();
  }
});

test("receipt-only rechecks replay the original inputs in the issuing session and tool", async () => {
  let calls = 0, partial = false;
  let received: unknown;
  class Engine extends KikuOracleEngine {
    override async verify(options: Parameters<KikuOracleEngine["verify"]>[0]) {
      calls++;
      received = options;
      return partial ? { ...report, partial: true, partialReasons: ["budget-exhausted"], delta: undefined } : report;
    }
  }
  const engine = new Engine();
  async function call(args: Record<string, unknown>, e = engine, name = "kiku_verify") {
    const response = await handleMcpRequest(e, {
      jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
    });
    return response.result as { isError?: boolean; content: { text: string }[]; structuredContent: { recheck?: string; receipt?: string; same?: boolean; incomplete?: string[] } };
  }
  const viewports = ["375x812"];
  const first = await call({ format: "compact", remember: true, url, viewports, budgetMs: 1234 });
  const recheck = first.structuredContent.recheck!;
  const original = structuredClone(received);
  viewports.push("1280x800");
  const repeat = await call({ recheck });
  expect(repeat.content[0]!.text).toBe("same");
  expect(received).toEqual(original);
  partial = true;
  expect((await call({ recheck })).structuredContent.incomplete).toContain("budget-exhausted");
  partial = false;
  expect((await call({ recheck })).structuredContent.same).toBe(true);
  expect((await call({ recheck }, new Engine())).isError).toBe(true);
  expect((await call({ recheck }, engine, "kiku_probe_widget")).isError).toBe(true);
  expect((await call({ recheck, url })).isError).toBe(true);
  expect((await call({ recheck, budgetMs: 10 })).isError).toBe(true);
  expect(calls).toBe(4);
  const widget = await call({ url, triggerSelector: "#only", format: "compact", remember: true }, engine, "kiku_probe_widget");
  expect((await call({ recheck: widget.structuredContent.recheck }, engine, "kiku_probe_widget")).structuredContent.same).toBe(true);
  expect(received).toMatchObject({ targetSelector: "#only" });
});

test("conditional registration works without prior server state; old handles expire without a visit", async () => {
  let calls = 0;
  const engine = new class extends KikuOracleEngine {
    override async verify() { calls++; return report; }
  }();
  async function call(args: Record<string, unknown>) {
    const res = await handleMcpRequest(engine, { id: 1, jsonrpc: "2.0", method: "tools/call",
      params: { name: "kiku_verify", arguments: args } });
    return res.result as { isError?: boolean; structuredContent: { receipt?: string; recheck?: string; same?: boolean } };
  }
  const input = { url, format: "compact" };
  const first = (await call(input)).structuredContent;
  expect(first.recheck).toBeUndefined();
  const registered = (await call({ ...input, ifMatch: first.receipt, remember: true })).structuredContent;
  expect(registered.receipt).toBe(first.receipt);
  expect(registered.recheck).toMatch(/^\d{1,20}$/);
  for (let i = 0; i < 64; i++) await call({ url: url + "?n=" + i, format: "compact", remember: true });
  expect((await call({ recheck: registered.recheck })).isError).toBe(true);
  expect(calls).toBe(66);
  const again = (await call({ ...input, ifMatch: first.receipt, remember: true })).structuredContent;
  expect(again.receipt).toBe(first.receipt);
  expect((await call({ recheck: again.recheck })).structuredContent.same).toBe(true);
});

for (const name of ["kiku_verify", "kiku_probe_widget"]) {
  test(name + " compact rechecks require the saved panel even after a successful repair", async () => {
    const engine = new KikuOracleEngine();
    const menu = await Bun.file(new URL("../fixtures/menu-repair/index.html", import.meta.url)).text();
    const broken = menu.replace('data-return="account"', 'data-return="files"');
    let html = broken;
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () =>
      new Response(html, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }) });
    async function check(recheck?: string) {
      const args = recheck ? { recheck } : { url: server.url.href, format: "compact", remember: true, budgetMs: 6000,
        ...(name === "kiku_probe_widget" ? { triggerSelector: "#account" } : { viewports: ["1280x800"] }) };
      const reply = await handleMcpRequest(engine, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
      const result = reply.result as { isError?: boolean; structuredContent: {
        recheck?: string; receipt?: string; findings?: { id: string; code: string }[];
        delta?: { fixed?: string[]; newlyIntroduced?: string }; incomplete?: string[]; same?: boolean;
      } };
      expect(result.isError).toBeUndefined();
      return result.structuredContent;
    }
    try {
      const first = await check();
      expect(first.findings?.map(v => v.code)).toEqual(["FOCUS_NOT_RESTORED"]);
      const id = first.findings![0]!.id;
      expect(first.recheck).toBeDefined();
      html = menu;
      const clean = await check(first.recheck);
      expect(clean.findings).toBeUndefined();
      expect(clean.delta?.fixed).toEqual([id]);
      expect(clean.recheck).toBeDefined();

      html = menu.replaceAll("account-menu", "other-menu");
      const missing = await check(first.recheck);
      expect(missing.incomplete).toEqual(["overlay-recheck-incomplete"]);
      expect(missing.delta).toBeUndefined();
      expect(missing.receipt).toBeUndefined();
      expect(missing.recheck).toBeUndefined();

      html = menu;
      expect((await check(first.recheck)).delta?.fixed).toEqual([id]);
      html = broken;
      expect(await check(first.recheck)).toEqual({ same: true });
      expect((await check(clean.recheck)).delta?.newlyIntroduced).toBe("all");
    } finally { await engine.close(); await server.stop(true); }
  }, 30_000);
}

for (const [label, name, modeArgs] of [
  ["kiku_verify routes", "kiku_verify", { routes: ["/about", "/menu"] }],
  ["kiku_audit crawl", "kiku_audit", { crawl: true, target: "fixtures/clean-app/CleanPage.tsx" }],
] as const) {
  test(label + " compact rechecks preserve per-route panel evidence across interleaved repairs", async () => {
    const engine = new KikuOracleEngine();
    const menu = await Bun.file(new URL("../fixtures/menu-repair/index.html", import.meta.url)).text();
    const broken = menu.replace('data-return="account"', 'data-return="files"');
    const about = `<!doctype html><html lang="en"><meta charset="utf-8"><title>About</title>
      <style>body{background:white;color:black;padding:2rem;font:18px system-ui}
      a{display:inline-flex;align-items:center;min-height:48px;min-width:48px;color:black}
      a:focus-visible{outline:3px solid navy;outline-offset:2px}</style>
      <main><a href="/menu">Menus</a></main></html>`;
    let html = broken;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        const body = path === "/about" ? about : html;
        return new Response(body, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } });
      },
    });
    type MultiReply = {
      recheck?: string;
      receipt?: string;
      incomplete?: string[];
      same?: boolean;
      routes?: RouteView[];
      delta?: { fixed?: string[]; newlyIntroduced?: string[] };
      runtime?: { routes?: RouteView[]; delta?: { fixed?: string[]; newlyIntroduced?: string[] } };
    };
    async function check(recheck?: string) {
      const args = recheck
        ? { recheck }
        : { url: `${server.url.origin}/about`, format: "compact", remember: true, viewports: ["1280x800"], budgetMs: 6000, ...modeArgs };
      const reply = await handleMcpRequest(engine, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
      const result = reply.result as { isError?: boolean; content: { text: string }[]; structuredContent: MultiReply };
      expect(result.isError).toBeUndefined();
      return { raw: result.content[0]!.text, body: result.structuredContent, args };
    }
    const viewRoutes = (b: MultiReply) => (b.runtime?.routes ?? b.routes)!;
    const viewDelta = (b: MultiReply) => b.runtime?.delta ?? b.delta;
    try {
      const first = await check();
      const firstRoutes = viewRoutes(first.body);
      expect(firstRoutes[0]!.findings).toBeUndefined();
      expect(firstRoutes[1]!.findings?.map(v => v.code as string)).toEqual(["FOCUS_NOT_RESTORED"]);
      const id = firstRoutes[1]!.findings![0]!.id;
      expect(first.body.recheck).toBeDefined();

      html = menu;
      const clean = await check(first.body.recheck);
      expect(viewRoutes(clean.body).every(r => r.findings === undefined)).toBe(true);
      expect(viewRoutes(clean.body)[1]!.delta?.fixed).toEqual([id]);
      expect(viewDelta(clean.body)?.fixed).toEqual([id]);
      expect(clean.body.recheck).toBeDefined();

      html = menu.replaceAll("account-menu", "other-menu");
      const missing = await check(first.body.recheck);
      expect(missing.body.incomplete).toEqual(["overlay-recheck-incomplete"]);
      expect(missing.body.receipt).toBeUndefined();
      expect(missing.body.recheck).toBeUndefined();

      html = menu;
      const retried = await check(first.body.recheck);
      expect(viewRoutes(retried.body)[1]!.delta?.fixed).toEqual([id]);
      expect(viewDelta(retried.body)?.fixed).toEqual([id]);

      html = broken;
      const unchanged = await check(first.body.recheck);
      expect(unchanged.body).toEqual({ same: true });
      expect(unchanged.raw).toBe("same");

      const regressed = await check(clean.body.recheck);
      expect(viewRoutes(regressed.body)[1]!.delta?.newlyIntroduced).toBe("all");
    } finally {
      await engine.close();
      await server.stop(true);
    }
  }, 45_000);
}

for (const name of ["kiku_verify", "kiku_audit"]) {
  for (const format of ["compact", "changes"]) {
    test(`${name} ${format} keeps separate evidence for repeated visits to one URL`, async () => {
      const menu = await Bun.file(new URL("../fixtures/menu-repair/index.html", import.meta.url)).text();
      const broken = menu.replace('data-return="account"', 'data-return="files"');
      const missing = menu.replaceAll("account-menu", "other-menu");
      let html = menu;
      const server = Bun.serve({
        hostname: "127.0.0.1", port: 0,
        fetch: () => new Response(html, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
      });
      const visits: string[] = [];
      const engine = new class extends KikuOracleEngine {
        override verify(...args: Parameters<KikuOracleEngine["verify"]>) {
          html = visits.shift()!;
          return super.verify(...args);
        }
      }();
      async function check(pages: string[], request: string[] | string) {
        visits.push(...pages);
        const args = typeof request === "string" ? { recheck: request } : {
          url: server.url.origin, routes: request, format, budgetMs: 6000, viewports: ["1280x800"],
          ...(format === "compact" && { remember: true }),
          ...(name === "kiku_audit" && { target: "fixtures/clean-app/CleanPage.tsx" }),
        };
        const reply = await handleMcpRequest(engine, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
        const result = reply.result as { isError?: boolean; structuredContent: Changes & { runtime?: Changes; receipt?: string } };
        expect(result.isError).toBeUndefined();
        expect(visits).toHaveLength(0);
        return result.structuredContent;
      }
      try {
        const routes = ["/a", "/a"];
        const first = await check([broken, menu], routes);
        expect((first.runtime ?? first).routes![0]!.findings?.map(f => f.code)).toEqual(["FOCUS_NOT_RESTORED"]);
        expect(first.recheck).toBeDefined();
        await check([broken], ["/a"]);
        const retry = await check([missing, menu], first.recheck!);
        expect(retry.incomplete).toEqual(["overlay-recheck-incomplete"]);
        expect(retry.receipt).toBeUndefined();
        expect(retry.recheck).toBeUndefined();

        const aliases = ["/a", "a"];
        const reversed = await check([menu, broken], aliases);
        expect(reversed.recheck).toBeDefined();
        expect(await check([menu, broken], reversed.recheck!)).toEqual({ same: true });
      } finally {
        await engine.close();
        await server.stop(true);
      }
    }, 45_000);
  }
}

test("multi-route changes rechecks enforce post-paint focus confirmation and isolate clean handles from discarded branches", async () => {
  const engine = new KikuOracleEngine();
  let state: "broken" | "fixed" | "late" | "clean" | "extra" = "clean";
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/ok") {
        return new Response(
          `<!doctype html><html lang="en"><title>OK</title><style>body{background:white;color:black;padding:12px}</style><main>OK</main></html>`,
          { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } },
        );
      }
      return new Response(
        `<!doctype html><html lang="en"><title>Cart</title>
        <style>body{margin:0;background:white;color:black;padding:12px}
        button{width:100px;height:44px;background:white;color:black}
        button:focus-visible{outline:3px solid navy}
        .ready header{position:fixed;inset:0 0 auto;height:72px;background:navy;z-index:1}</style>
        <body class="${state === "broken" || state === "extra" ? "ready" : ""}">
        <main>${state === "extra" ? '<button id="new">New</button><p>Cart</p>' : state === "clean" ? "<p>Cart</p>" : '<button id="buy">Buy</button>'}</main><header id="toolbar"></header>
        ${state === "late" ? '<script>document.addEventListener("focusin",()=>requestAnimationFrame(()=>document.body.classList.add("ready")))</script>' : ""}
        </body></html>`,
        { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } },
      );
    },
  });
  async function verify(recheck?: string) {
    const args = recheck
      ? { recheck }
      : { url: server.url.origin, routes: ["/cart", "/ok"], viewports: ["800x600"], budgetMs: 6000, format: "changes" };
    const reply = await handleMcpRequest(engine, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "kiku_verify", arguments: args } });
    const res = reply.result as { isError?: boolean; structuredContent: Changes };
    expect(res.isError).toBeUndefined();
    return res.structuredContent;
  }
  try {
    const clean = await verify();
    expect(clean.recheck).toBeDefined();
    expect(clean.routes!.every(r => r.findings === undefined)).toBe(true);

    state = "broken";
    const first = await verify();
    expect(first.routes![0]!.findings?.map(f => f.code)).toEqual(["FOCUS_OBSCURED"]);
    const id = first.routes![0]!.findings![0]!.id;
    expect(first.routes![1]!.findings).toBeUndefined();

    state = "fixed";
    const repaired = await verify(first.recheck);
    expect(repaired.changedRoutes?.[0]?.delta?.fixed).toEqual([id]);
    expect(repaired.totalErrors).toBe(0);

    state = "late";
    const unstable = await verify(first.recheck);
    if (unstable.same) {
      expect(unstable).toEqual({ same: true });
    } else {
      expect(unstable.incomplete).toEqual(["focus-recheck-incomplete"]);
      expect(unstable.partial).toBe(true);
      expect(unstable.passed).toBe(false);
      expect(unstable.changedRoutes).toBeUndefined();
      expect(unstable.recheck).toBeUndefined();
      expect(unstable.base).toBeUndefined();
    }

    // Pin the URL baseline to the obscured Buy button, regardless of when the late update painted.
    state = "broken";
    expect(await verify(first.recheck)).toEqual({ same: true });

    state = "extra";
    const branched = await verify(clean.recheck);
    expect(branched.base).toBe(clean.recheck);
    expect(branched.changedRoutes).toHaveLength(1);
    expect(branched.changedRoutes![0]!.findings?.map(f => f.code)).toEqual(["FOCUS_OBSCURED"]);
    expect(branched.recheck).toBeDefined();
    state = "clean";
    expect((await verify(branched.recheck)).incomplete).toEqual(["focus-recheck-incomplete"]);
    expect(await verify(clean.recheck)).toEqual({ same: true });
    expect((await verify(branched.recheck)).incomplete).toEqual(["focus-recheck-incomplete"]);
  } finally {
    await engine.close();
    await server.stop(true);
  }
}, 45_000);

type RouteView = {
  scope: string;
  findings?: { id: string; code?: string; measured: Record<string, number> }[];
  delta?: { fixed?: string[]; newlyIntroduced?: string[] | "all" };
};
type Changes = {
  routes?: RouteView[]; changedRoutes?: RouteView[]; base?: string; recheck?: string;
  restored?: number[]; errors?: number; warnings?: number;
  same?: boolean; incomplete?: string[]; totalErrors?: number; passed?: boolean; partial?: boolean;
};

function changeSession() {
  const engine = new class extends KikuOracleEngine {
    states = [0, 0];
    partial = false;
    statesExplored = 1;
    override async crawlAndVerify() {
      const routes = this.states.map((state, i) => {
        const route = "/" + i;
        const severity: OracleViolation["severity"] = state < 0 ? "warn" : "error";
        const violations = state ? [{ ...violation, id: "v-" + i, severity, measured: { pixels: state } }] : [];
        // The session-wide delta may reflect an unrelated verification on the same URL.
        const delta = { newlyIntroduced: [], remaining: [], fixed: ["unrelated"] };
        const partial = this.partial && i === 0;
        const visit = { ...report, url: url + route, violations, partial,
          summary: { ...report.summary, statesExplored: this.statesExplored, passed: state <= 0,
            errorCount: Number(state > 0), warningCount: Number(state < 0) }, delta,
          partialReasons: partial ? ["budget-exhausted"] : undefined };
        if (!partial) reportChecks.set(visit, { scope: route, failed: [], observed: new Map(), actions: new Map(), omitted: new Set() });
        return { route, url: url + route, report: visit };
      });
      const errors = this.states.filter(value => value > 0).length;
      const warnings = this.states.filter(value => value < 0).length;
      return { schemaVersion: "1.0" as const, baseUrl: url, durationMs: 20, partial: this.partial, routes,
        summary: { passed: !errors, partial: this.partial, routesChecked: routes.length, routesFailed: errors,
          totalErrors: errors, totalWarnings: warnings, totalWidgetsDiscovered: routes.length } };
    }
  }();
  async function check(recheck?: string, contract?: CompiledContract) {
    const args = recheck ? { recheck } : { url, format: "changes", crawl: true };
    const response = await handleMcpRequest(engine, { id: 1, jsonrpc: "2.0", method: "tools/call",
      params: { name: "kiku_verify", arguments: args } }, contract);
    const res = response.result as { isError?: boolean; content: { text: string }[]; structuredContent: Changes };
    if (res.isError) throw new Error(res.content[0]!.text);
    return res.structuredContent;
  }
  return { engine, check };
}

test("route changes reconstruct all two-route states, even when rechecking an older handle", async () => {
  const { engine, check } = changeSession();
  for (const before of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
    engine.states = before;
    const start = await check();
    expect(start.routes).toHaveLength(2);
    expect(start.recheck).toBeDefined();
    for (const after of [[0, 0], [0, 1], [1, 0], [1, 1], [2, 1]]) {
      engine.states = after;
      const result = await check(start.recheck);
      const expected = after.flatMap((v, i) => v === before[i] ? [] : ["/" + i]);
      if (!expected.length) {
        expect(result).toEqual({ same: true });
        continue;
      }
      expect(result.base).toBe(start.recheck);
      expect(result.changedRoutes!.map(e => e.scope)).toEqual(expected);
      expect(result.routes).toBeUndefined();
      expect(result.totalErrors).toBe(after.filter(Boolean).length);
      const restored = start.routes!.map((entry, i) => {
        const change = result.changedRoutes!.find(e => e.scope === entry.scope);
        if (change) {
          expect(change.delta?.fixed ?? []).toEqual(before[i] && !after[i] ? ["v-" + i] : []);
          expect(change.delta?.newlyIntroduced).toBe(!before[i] && after[i] ? "all" : undefined);
        }
        return (change ?? entry).findings?.[0]?.measured.pixels ?? 0;
      });
      expect(restored).toEqual(after);
    }
  }
});

test("an incomplete crawl preserves the handle, and a changed route set replaces the snapshot", async () => {
  const { engine, check } = changeSession();
  engine.states = [1, 1];
  const start = await check();
  engine.states = [0, 1];
  engine.partial = true;
  const partial = await check(start.recheck);
  expect(partial.incomplete).toBeDefined();
  expect(partial.passed).toBe(false);
  expect(partial.changedRoutes).toBeUndefined();
  expect(partial.recheck).toBeUndefined();
  expect(partial.routes!.every(r => !r.delta)).toBe(true);
  engine.partial = false;
  const fixed = await check(start.recheck);
  expect(fixed.changedRoutes![0]!.delta?.fixed).toEqual(["v-0"]);
  engine.states = [0];
  const smaller = await check(fixed.recheck);
  expect(smaller.routes).toHaveLength(1);
  expect(smaller.routes![0]!.delta).toBeUndefined();
  expect(smaller.changedRoutes).toBeUndefined();
  expect(await check(smaller.recheck)).toEqual({ same: true });
});

test("a changed design contract forces a full snapshot even with identical findings", async () => {
  const { check } = changeSession();
  const light = await parseContractBoundary({ contractInput: { extends: "minimal" } });
  const dark = await parseContractBoundary({ contractInput: { extends: "minimal", defaultTheme: "dark" } });
  const first = await check(undefined, light);
  const replacement = await check(first.recheck, dark);
  expect(replacement.routes).toHaveLength(2);
  expect(replacement.changedRoutes).toBeUndefined();
  expect(replacement.recheck).not.toBe(first.recheck);
  expect(await check(replacement.recheck, dark)).toEqual({ same: true });
});

test("restoration requires matching the initial clean evidence and covers only the fixes in this call", async () => {
  const { engine, check } = changeSession();
  const clean = await check();
  engine.states = [1, 1];
  const broken = await check(clean.recheck);
  engine.states = [0, 1];
  const left = await check(broken.recheck);
  expect(left.restored).toEqual([0]);
  expect(left.errors).toBe(1);
  expect(left.warnings).toBeUndefined();
  engine.states = [0, 0];
  expect((await check(left.recheck)).restored).toEqual([1]);
  expect((await check(broken.recheck)).restored).toEqual([0, 1]);
  engine.statesExplored = 2;
  const changed = await check(broken.recheck);
  expect(changed.restored).toBeUndefined();
  expect(changed.changedRoutes).toHaveLength(2);
  engine.statesExplored = 1;
  engine.states = [2, 0];
  const mixed = await check(broken.recheck);
  expect(mixed.restored).toBeUndefined();
  expect(mixed.changedRoutes!.map(entry => entry.scope)).toEqual(["/0", "/1"]);
  engine.states = [1, -1];
  const warned = await check(clean.recheck);
  engine.states = [0, -1];
  const warningLeft = await check(warned.recheck);
  expect(warningLeft.restored).toEqual([0]);
  expect(warningLeft.errors).toBe(0);
  expect(warningLeft.warnings).toBe(1);
});
