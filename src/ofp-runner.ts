// SPDX-License-Identifier: MIT
import { once } from "node:events";
import { createServer } from "node:http";
import type { Browser, Page } from "playwright-core";
import { KikuOracleEngine } from "./oracle.ts";
import {
  classifyOfpReplayOutcome, compareOfpReplayToRegistry, describeOfpCapsule, OfpControlError, parseOfpCapsule, renderOfpCapsuleHtml,
  type OfpCapsuleV1, type OfpExpectation, type OfpPackResult, type OfpStep,
} from "./ofp.ts";

async function execute(page: Page, step: OfpStep, engine: OfpCapsuleV1["env"]["engine"]) {
  switch (step.op) {
    case "focus": return page.locator("#" + step.target).focus();
    case "click": return page.locator("#" + step.target).click();
    case "dom-click": return page.locator("#" + step.target).evaluate((el: HTMLElement) => el.click());
    case "press": {
      const key = engine === "webkit" && process.platform === "darwin"
        ? step.key.replace("Tab", "Alt+Tab") : step.key;
      return page.keyboard.press(key);
    }
    case "setCaret":
      return page.locator("#" + step.target).evaluate((input: HTMLInputElement, position) => {
        input.setSelectionRange(position, position);
      }, step.position);
    case "wait":
      if (step.until === "150ms") return page.waitForTimeout(150);
      return page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  }
}

async function matches(page: Page, check: OfpExpectation["checks"][number]) {
  const target = page.locator("#" + check.target);
  switch (check.kind) {
    case "visible": return await target.isVisible() === check.value;
    case "focus": return target.evaluate(el => el === document.activeElement);
    case "caret": return await target.evaluate((el: HTMLInputElement) => el.selectionStart) === check.position;
    case "active":
      return await target.getAttribute("aria-activedescendant") === check.item &&
        await target.locator("#" + check.item).isVisible();
  }
}

export async function replay(browser: Browser, url: string, { env, capsule }: OfpCapsuleV1) {
  const [width, height] = env.viewport.split("x").map(Number);
  const page = await browser.newPage({ viewport: { width: width!, height: height! } });
  page.setDefaultTimeout(3000);
  let failed = false;
  page.on("pageerror", () => { failed = true; });
  try {
    const response = await page.goto(url, { timeout: 10_000 });
    if (!response?.ok()) throw new Error("Could not load OFP fixture");
    let matched = true;
    for (const [index, step] of capsule.steps.entries()) {
      await execute(page, step, env.engine);
      for (const check of capsule.expected.checks) {
        if (check.after === index + 1 && !await matches(page, check)) matched = false;
      }
    }
    if (failed) throw new Error("OFP fixture failed");
    return matched;
  } finally {
    await page.close();
  }
}

export async function packOfpCapsule(raw: unknown): Promise<OfpPackResult> {
  const value = parseOfpCapsule(raw);
  if ("kind" in value) {
    throw new Error("OFP local --replay supports built-in presets only; package capsules are validated locally without installing packages");
  }
  const pages = new Map([
    ["/faulty", renderOfpCapsuleHtml(value, "faulty")],
    ["/repaired", renderOfpCapsuleHtml(value, "repaired")],
  ]);
  const server = createServer((request, response) => {
    const html = pages.get(request.url ?? "");
    if (request.method !== "GET" || !html) return response.writeHead(404).end();
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'self' 'unsafe-inline'; connect-src 'none'; form-action 'none'",
    });
    response.end(html);
  });
  const engine = new KikuOracleEngine({ browser: value.env.engine });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Could not start OFP server");
    const base = `http://127.0.0.1:${address.port}`;
    const browser = await engine.ensureBrowser<Browser>();
    const faultyMatchedExpectation = await replay(browser, base + "/faulty", value);
    const repairedMatchedExpectation = await replay(browser, base + "/repaired", value);
    const observe = async (url: string) => {
      const report = await engine.verify({
        url, viewports: [value.env.viewport], blockMutations: "always", timeoutBudgetMs: 6500,
      });
      if (report.partial || report.summary.pageErrors?.length || report.httpStatus !== 200) {
        throw new Error("Incomplete OFP observation");
      }
      return { violations: report.violations.length, codes: report.violations.map(v => v.code).sort() };
    };
    const observedByTool = await observe(base + "/faulty");
    const repairedByTool = await observe(base + "/repaired");
    if (!repairedMatchedExpectation) throw new OfpControlError(value, process.platform, observedByTool, repairedByTool);
    const outcome = classifyOfpReplayOutcome({
      preset: value.preset,
      engine: value.env.engine,
      faultyMatchedExpectation,
      repairedMatchedExpectation,
      observedByTool,
      repairedByTool,
    });
    const described = describeOfpCapsule(value);
    return {
      ...described,
      replayed: true,
      independentCheck: { faultyMatchedExpectation, repairedMatchedExpectation },
      observedByTool, repairedByTool,
      outcome,
      registry: compareOfpReplayToRegistry(described.known, { outcome, codes: observedByTool.codes }),
    };
  } finally {
    server.close();
    await engine.close();
  }
}
