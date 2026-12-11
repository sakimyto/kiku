import { expect, test } from "bun:test";
import { handleMcpRequest } from "../src/mcp.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import type { KikuOracleReport, OracleViolation } from "../src/types.ts";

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
