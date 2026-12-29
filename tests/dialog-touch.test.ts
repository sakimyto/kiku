import { expect, test } from "bun:test";
import { KikuOracleEngine } from "../src/oracle.ts";
import { prepareActionReview, reviewActions } from "../src/action-review.ts";
import { formatOraclePretty } from "../src/formatters.ts";
import { handleMcpRequest } from "../src/mcp.ts";
import { parseContractBoundary } from "../src/contract.ts";

function modal(mode: string, horizontal = false, extra = "", height = 350) {
  return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
  <style>button{min-width:90px;min-height:48px}dialog{position:fixed;width:260px;height:${height}px}
    #area{overflow:auto;height:210px}#content{${horizontal ? "width:1100px;height:144px" : "height:1100px"}}</style>
  <button id="open" type="button" aria-haspopup="dialog" aria-controls="sheet">Options</button>
  <dialog id="sheet" aria-label="Options"><button type="button" id="close">Close</button>
    <div id="area"><div id="content">private scroll text</div></div>
    ${extra}
  </dialog>
  <script>
    const mode = ${JSON.stringify(mode)}, sheet = document.getElementById("sheet");
    const area = document.getElementById("area");
    const content = document.getElementById("content");
    if(mode === "short") content.style.height = "100px";
    if(mode === "nested") content.innerHTML = '<div style="margin-top:120px;height:80px;overflow:auto"><div style="height:400px"></div></div>';
    if(mode === "multiple") {
      area.style.height = "170px";
      const another = document.createElement("div");
      another.style.cssText = "height:170px;overflow:auto";
      another.innerHTML = '<div style="height:900px"></div>';
      sheet.style.height = "420px";
      sheet.append(another);
    }
    if(mode === "busy") area.setAttribute("aria-busy","true");
    if(mode === "drag") content.setAttribute("draggable", "true");
    if(mode === "snap") area.style.scrollSnapType = "y mandatory";
    if(mode === "carousel") area.setAttribute("aria-roledescription", "carousel");
    if(mode === "diagonal") content.style.height = "900px";
    if(mode === "custom") area.style.touchAction = "pan-y";
    if(mode === "rtl") area.dir = "rtl";
    if(mode === "changed") area.id = "other";
    if(mode === "renamed") area.ontouchmove = () => area.id = "replacement";
    if(mode === "resize") area.ontouchmove = () => area.style.height = "175px";
    if(mode === "other") area.ontouchmove = () => content.remove();
    if(mode === "wheel") area.addEventListener("wheel", e=>e.preventDefault(), {passive:false});
    document.getElementById("open").onclick = () => sheet.showModal();
    document.getElementById("close").onclick = () => sheet.close();
    if(!["fixed", "changed"].includes(mode)) area.addEventListener("touchmove", e=>{
      if(navigator.platform === "iPhone" && navigator.maxTouchPoints > 0 && e.isTrusted) e.preventDefault();
    }, {passive:false});
  </script>`;
}

test("modal touch scrolling requires a trusted cancelled drag and a working wheel in the same scrollbox", async () => {
  let html = modal("broken");
  const serve = (source: () => string) => Bun.serve({ hostname: "127.0.0.1", port: 0,
    fetch: () => new Response(source(), { headers: { "Content-Type": "text/html" } }) });
  const server = serve(() => html);
  const previous = serve(() => modal("broken"));
  const engine = new KikuOracleEngine();
  const options = { url: server.url.href, emulateIPhone: true, targetSelector: "#open",
    viewports: ["390x760"], timeoutBudgetMs: 8000 };
  try {
    const first = await engine.verify(options);
    expect(first.partial).toBe(false);
    expect(first.violations.map(v => v.code)).toEqual(["MODAL_SCROLL_BLOCKED"]);
    expect(first.violations[0]!.fixHint.suggestedActions.join(" ")).toContain("touchmove");
    expect(JSON.stringify(first)).not.toContain("private scroll text");
    expect(first.deviceProfile).toBe("chromium-iphone");
    const id = first.violations[0]!.id;
    const desktop = await engine.verify({ ...options, emulateIPhone: false });
    expect(desktop.deviceProfile).toBeUndefined();
    expect(desktop.violations).toEqual([]);
    expect(desktop.delta).toBeUndefined();
    for (const mode of ["short", "busy", "drag", "snap", "changed", "other", "wheel", "renamed", "resize"]) {
      html = modal(mode);
      const unavailable = await engine.verify(options);
      expect(unavailable.violations.some(v => v.code === "MODAL_SCROLL_BLOCKED"), mode).toBe(false);
      expect(unavailable.partialReasons, mode).toContain("modal-recheck-incomplete");
      expect(unavailable.delta, mode).toBeUndefined();
    }
    html = modal("broken");
    expect((await engine.verify(options)).delta?.remaining).toEqual([id]);
    html = modal("fixed");
    const fixed = await engine.verify(options);
    expect(fixed.partial).toBe(false);
    expect(fixed.violations).toEqual([]);
    expect(fixed.delta).toEqual({ fixed: [id], remaining: [], newlyIntroduced: [] });
    const review = await reviewActions(engine, options, prepareActionReview(server.url.href, previous.url.href));
    expect(review.actionReview?.checks.filter(c => c.outcome === "fixed").map(c => c.action))
      .toEqual(["Touch scrolls dialog"]);
  } finally {
    await engine.close();
    server.stop(true);
    previous.stop(true);
  }
}, 65_000);

test("MCP remembers phone input for rechecks and rejects ambiguous requests before visiting", async () => {
  let html = modal("broken");
  let visits = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
    visits++;
    return new Response(html, { headers: { "Content-Type": "text/html" } });
  } });
  const engine = new KikuOracleEngine();
  const contract = await parseContractBoundary({ contractInput: { extends: "minimal" } });
  const call = async (args: Record<string, unknown>) => {
    const response = await handleMcpRequest(engine, { jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "kiku_verify", arguments: args } }, contract);
    const result = response.result as { isError?: boolean; content: { text: string }[]; structuredContent: {
      recheck?: string; base?: string; findings?: { id: string; code: string }[]; removed?: string[]; incomplete?: string[];
    } };
    if (result.isError) throw new Error(result.content[0]!.text);
    return result.structuredContent;
  };
  const phone = { url: server.url.href, emulateIPhone: true, format: "changes" };
  try {
    for (const extra of [{ browser: "webkit" }, { crawl: true }, { routes: ["/"] }]) {
      await expect(call({ ...phone, ...extra })).rejects.toThrow("emulateIPhone requires Chromium");
    }
    await expect(call({ ...phone, emulateIPhone: "yes" })).rejects.toThrow("emulateIPhone must be boolean");
    expect(visits).toBe(0);
    const initial = await call(phone);
    expect(initial.findings?.map(f => f.code)).toEqual(["MODAL_SCROLL_BLOCKED"]);
    expect(initial.recheck).toBeString();
    html = modal("short");
    const missed = await call({ recheck: initial.recheck });
    expect(missed.incomplete).toBeDefined();
    expect(missed.removed).toBeUndefined();
    html = modal("fixed");
    const repaired = await call({ recheck: initial.recheck });
    expect(repaired.base).toBe(initial.recheck);
    expect(repaired.removed).toEqual([initial.findings![0]!.id]);
  } finally {
    await engine.close();
    server.stop(true);
  }
}, 30_000);

test("a horizontal drag needs its own positive wheel control and a repair on the same axis", async () => {
  let html = modal("broken", true);
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0,
    fetch: () => new Response(html, { headers: { "Content-Type": "text/html" } }) });
  const engine = new KikuOracleEngine();
  const check = () => engine.verify({ url: server.url.href, emulateIPhone: true, targetSelector: "#open" });
  try {
    const first = await check();
    expect(first.partial).toBe(false);
    expect(first.violations.map(v => [v.code, v.measured.axis])).toEqual([["MODAL_SCROLL_BLOCKED", "x"]]);
    for (const mode of ["carousel", "diagonal", "custom", "wheel", "rtl", "other-axis"]) {
      html = mode === "other-axis" ? modal("fixed") : modal(mode, true);
      const result = await check();
      expect(result.violations.some(v => v.code === "MODAL_SCROLL_BLOCKED"), mode).toBe(false);
      expect(result.partialReasons, mode).toContain("modal-recheck-incomplete");
      expect(result.delta, mode).toBeUndefined();
    }
    html = modal("fixed", true);
    const fixed = await check();
    expect(fixed.violations).toEqual([]);
    expect(fixed.delta).toEqual({ fixed: [first.violations[0]!.id], remaining: [], newlyIntroduced: [] });
  } finally {
    await engine.close();
    server.stop(true);
  }
}, 50_000);

for (const timeoutBudgetMs of [1000, 300]) {
  test(`a ${timeoutBudgetMs}ms touch budget cannot silently pass a blocked modal`, async () => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0,
      fetch: () => new Response(modal("broken"), { headers: { "Content-Type": "text/html" } }) });
    const engine = new KikuOracleEngine();
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const report = await engine.verify({ url: server.url.href, emulateIPhone: true, targetSelector: "#open", timeoutBudgetMs });
        expect(report.partial).toBe(true);
        expect(report.partialReasons).toContain("budget-exhausted");
      }
    } finally {
      await engine.close();
      server.stop(true);
    }
  }, 10_000);
}

for (const [name, extra, height] of [
  ["small pre", `<pre style="overflow:auto">${"line".repeat(40)}</pre>`, 350],
  ["textarea", `<textarea aria-label="Notes" style="height:180px">${"row\n".repeat(40)}</textarea>`, 480],
  ["slight dialog overflow", "", 240],
  ["hidden scroller", '<div style="visibility:hidden;height:180px;overflow:auto"><div style="height:900px"></div></div>', 480],
  ["chip row", `<div style="height:44px;overflow:auto;white-space:nowrap">${"<span>Chip</span>".repeat(20)}</div>`, 350],
] as const) {
  test(`unrelated overflow from a ${name} preserves the primary touch scroll check`, async () => {
    let html = modal("broken", false, extra, height);
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0,
      fetch: () => new Response(html, { headers: { "Content-Type": "text/html" } }) });
    const engine = new KikuOracleEngine();
    const options = { url: server.url.href, emulateIPhone: true, targetSelector: "#open", viewports: ["390x760"] };
    try {
      const broken = await engine.verify(options);
      html = modal("fixed", false, extra, height);
      const fixed = await engine.verify(options);
      expect(broken.violations.map(v => v.code)).toEqual(["MODAL_SCROLL_BLOCKED"]);
      expect(broken.summary).not.toHaveProperty("skippedTouchModalCount");
      expect(fixed.violations).toEqual([]);
      expect(fixed.partial).toBe(false);
      expect(fixed.summary).not.toHaveProperty("skippedTouchModalCount");
    } finally {
      await engine.close();
      server.stop(true);
    }
  }, 20_000);
}

test("ambiguous touch scrolling appears in the report, pretty output and MCP", async () => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
    return new Response(modal(new URL(req.url).pathname.slice(1)), { headers: { "Content-Type": "text/html" } });
  } });
  const engine = new KikuOracleEngine();
  const options = { url: server.url.href + "multiple", emulateIPhone: true };
  try {
    const report = await engine.verify(options);
    expect(report.partial).toBe(false);
    expect(report.violations).toEqual([]);
    expect(report.summary.skippedTouchModalCount).toBe(1);
    expect(formatOraclePretty(report)).toContain("touch scroll skipped (1)");
    const contract = await parseContractBoundary({ contractInput: { extends: "minimal" } });
    const response = await handleMcpRequest(engine, { jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "kiku_verify", arguments: { ...options, format: "compact" } } }, contract);
    expect(response.result).toMatchObject({ structuredContent: { skippedTouchModals: 1 } });
    const nested = await engine.verify({ ...options, url: server.url.href + "nested" });
    expect(nested.summary.skippedTouchModalCount).toBe(1);
    expect(nested.violations).toEqual([]);
    for (const mode of ["short", "broken", "fixed"]) {
      const result = await engine.verify({ ...options, url: server.url.href + mode });
      expect(result.summary).not.toHaveProperty("skippedTouchModalCount");
    }
  } finally {
    await engine.close();
    server.stop(true);
  }
}, 20_000);

test("a short modal ignores incidental overflow but counts ambiguous gestures", async () => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
    const mode = new URL(req.url).pathname.slice(1);
    const html = mode === "diagonal" ? modal(mode, true) :
      modal("short", false, `<pre style="overflow:auto;${mode}">${"line".repeat(40)}</pre>`);
    return new Response(html, { headers: { "Content-Type": "text/html" } });
  } });
  const engine = new KikuOracleEngine();
  try {
    for (const mode of ["", "touch-action:manipulation", "diagonal", "scroll-snap-type:x", "touch-action:none", "scroll-behavior:smooth"]) {
      const result = await engine.verify({ url: server.url.href + mode, emulateIPhone: true,
        targetSelector: "#open", viewports: ["390x760"] });
      expect(result.partial, mode).toBe(false);
      expect(result.violations, mode).toEqual([]);
      expect(result.summary.skippedTouchModalCount, mode).toBe(mode && mode !== "touch-action:manipulation" ? 1 : undefined);
    }
  } finally {
    await engine.close();
    server.stop(true);
  }
}, 20_000);

for (const [name, css] of [
  ["vertical scroll with horizontal overflow", "#content{width:300px}"],
  ["140px vertical scrollbox", "#area{height:140px}"],
  ["100px vertical scroll range", "#content{height:310px}"],
  ["RTL horizontal scroll", "#area{direction:rtl}#content{width:1100px;height:144px}"],
  ["horizontal scroll with vertical overflow", "#content{width:1100px;height:240px}"],
]) {
  test(`touch reports a skipped modal for ${name}`, async () => {
    const html = modal("broken", false, `<style>${css}</style>`);
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0,
      fetch: () => new Response(html, { headers: { "Content-Type": "text/html" } }) });
    const engine = new KikuOracleEngine();
    try {
      const report = await engine.verify({ url: server.url.href, emulateIPhone: true,
        targetSelector: "#open", viewports: ["390x760"] });
      expect(report.partial).toBe(false);
      expect(report.violations).toEqual([]);
      expect(report.summary.skippedTouchModalCount).toBe(1);
    } finally {
      await engine.close();
      server.stop(true);
    }
  }, 10_000);
}
