import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "bun:test";
import { routeChanges } from "../src/compact-oracle-report.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { KikuOracleEngine } from "../src/oracle.ts";

const engine = new KikuOracleEngine();
afterAll(() => engine.close());

// A responsive toggle has no popup type and mounts its controlled element on demand.
type Fault = "entry" | "backward" | "forward" | "escape" | "none";
function drawer(fault: Fault, attributes = 'role="dialog" aria-modal="true"') {
  return `<!doctype html><html lang="en"><title>Navigation</title>
    <style>
      body { color: #111; background: white }
      button, summary { min-width: 80px; min-height: 48px }
      #panel { position: fixed; inset: 64px 0 0; background: white }
      @media (min-width: 800px) { #open { display: none } }
    </style>
    <header><button id="open" aria-controls="panel" aria-expanded="false">Explore</button></header>
    <main><button>Outside</button></main>
    <template>
      <nav id="panel" ${attributes}>
        <details><summary>First</summary><a href="/">Link</a></details>
        <details><summary>Last</summary></details>
      </nav>
    </template>
    <script>
      const trigger = document.querySelector('#open');
      trigger.onclick = () => {
        const panel = document.querySelector('template').content.firstElementChild.cloneNode(true);
        trigger.after(panel);
        trigger.setAttribute('aria-expanded', 'true');
        const [first, last] = panel.querySelectorAll('summary');
        const fault = '${fault}';
        if (fault !== 'entry') first.focus();
        document.onkeydown = e => {
          if (e.key === 'Escape' && fault !== 'escape') {
            document.onkeydown = null;
            panel.remove();
            trigger.setAttribute('aria-expanded', 'false');
            trigger.focus();
          }
          if (e.key !== 'Tab') return;
          const boundary = e.shiftKey ? first : last;
          if (document.activeElement !== boundary || fault === (e.shiftKey ? 'backward' : 'forward')) return;
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        };
      };
    </script></html>`;
}

async function run(html: string, targeted = true) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () =>
    new Response(html, { headers: { "content-type": "text/html" } }) });
  try {
    const result = await engine.verify({
      url: server.url.origin, timeoutBudgetMs: 4000,
      ...(targeted ? { targetSelector: "#open", viewports: ["375x812"] } : {}),
    });
    expect(result.partialReasons).toBeUndefined();
    expect(result.summary.widgetsDiscovered).toBeGreaterThan(0);
    expect(result.summary.statesExplored).toBeGreaterThan(0);
    return result.violations;
  } finally {
    server.stop(true);
  }
}

test("a mobile-only modal mounted after discovery must receive focus", async () => {
  const failures = await run(drawer("entry"), false);
  expect(failures.find(v => v.code === "FOCUS_NOT_MOVED_IN")).toMatchObject({
    viewport: "375x812", target: { selector: "#panel", role: "dialog" },
  });
});

for (const direction of ["backward", "forward"] as const) {
  test(`a controlled modal with only summaries traps ${direction} navigation`, async () => {
    const failures = await run(drawer(direction));
    expect(failures.filter(v => v.code === "FOCUS_TRAP_ESCAPE").map(v => v.measured.direction)).toEqual([direction]);
  });
}

test("Escape reports the actual modal role and a working drawer stays clean", async () => {
  expect((await run(drawer("escape"))).find(v => v.code === "ESCAPE_NOT_CLOSED")?.target.role).toBe("dialog");
  expect(await run(drawer("none"))).toEqual([]);
});

test("a non-modal dialog or an unrelated modal does not impose a focus trap", async () => {
  expect(await run(drawer("backward", 'role="dialog" aria-modal="false"'))).toEqual([]);
  const other = '<div role="dialog" aria-modal="true" data-state="open">Other</div>';
  for (const page of [drawer("entry", 'aria-label="Links"'), drawer("none")]) {
    expect(await run(page.replace("</main>", other + "</main>"))).toEqual([]);
  }
});

function delayed(html: string, ms: number) {
  return html.replace("trigger.onclick = () => {", `trigger.onclick = async () => {
    await new Promise(resolve => setTimeout(resolve, ${ms}));`);
}

function lateControls(html: string) {
  return html.replace(' aria-controls="panel"', "")
    .replace("trigger.after(panel);", 'trigger.after(panel); trigger.setAttribute("aria-controls", "panel");')
    .replace("panel.remove();", 'panel.remove(); trigger.removeAttribute("aria-controls");');
}

const faults = {
  entry: "FOCUS_NOT_MOVED_IN", backward: "FOCUS_TRAP_ESCAPE",
  forward: "FOCUS_TRAP_ESCAPE", escape: "ESCAPE_NOT_CLOSED",
} as const;
const variants = { unchanged: (html: string) => html, delayed: (html: string) => delayed(html, 120), lateControls };
const browsers = process.env.CI_ALL_ENGINES === "1" ? ["chromium", "firefox", "webkit"] as const : ["chromium"] as const;

for (const browser of browsers) {
  test(`${browser}: the same drawer fault survives a change of mount timing until its behavior is repaired`, async () => {
    const oracle = new KikuOracleEngine({ browser });
    let html = "";
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () =>
      new Response(html, { headers: { "content-type": "text/html", "cache-control": "no-store" } }) });
    try {
      for (const [name, vary] of Object.entries(variants)) {
        for (const fault of Object.keys(faults) as (keyof typeof faults)[]) {
          const url = server.url.origin + "/" + name + "/" + fault;
          const verify = async (body: string) => {
            html = body;
            return oracle.verify({ url, viewports: ["375x812"], timeoutBudgetMs: 7000 });
          };
          const initial = await verify(drawer(fault));
          const issue = initial.violations.find(v => v.code === faults[fault]);
          if (!issue || initial.partial) throw new Error(`No baseline for ${name}/${fault}`);
          const broken = await verify(vary(drawer(fault)));
          expect(broken.partial, url).toBe(false);
          expect(broken.delta, url).toEqual({ remaining: [issue.id], fixed: [], newlyIntroduced: [] });
          expect(broken.violations[0]?.target.role).toBe("dialog");
          if (fault === "backward" || fault === "forward") expect(broken.violations[0]?.measured.direction).toBe(fault);
          const repaired = await verify(vary(drawer("none")));
          expect(repaired.partial).toBe(false);
          expect(repaired.violations).toEqual([]);
          expect(repaired.delta).toEqual({ remaining: [], fixed: [issue.id], newlyIntroduced: [] });
        }
      }
    } finally {
      await oracle.close();
      server.stop(true);
    }
  }, 120_000);
}

test("a drawer that cannot be reached does not prove a fix, even across processes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kiku-drawer-"));
  const snapshot = () => readFileSync(join(dir, "last-oracle.json"), "utf8");
  let html = drawer("forward");
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () =>
    new Response(html, { headers: { "content-type": "text/html" } }) });
  const fresh = new KikuOracleEngine();
  try {
    const opts = { url: server.url.origin, viewports: ["375x812"], manifestPath: join(dir, "manifest.json") };
    const before = await engine.verify(opts);
    const id = before.violations.find(v => v.code === "FOCUS_TRAP_ESCAPE")!.id;
    const saved = snapshot();
    const undo = engine.getCachedViolationIds(opts.url);
    engine.restoreCachedViolationIds(opts.url, undefined);
    engine.restoreCachedViolationIds(opts.url, undo);
    for (const [instance, body] of [
      [engine, delayed(drawer("forward"), 2500)],
      [fresh, drawer("none").replaceAll("panel", "another")],
      [engine, drawer("backward")], // the backward leak prevents the forward probe
      [fresh, drawer("none").replace('id="open"', 'id="different"').replace("'#open'", "'#different'")],
      [engine, "<main>Only the header remains</main>"],
    ] as const) {
      html = body;
      const result = await instance.verify(opts);
      expect(result.partialReasons).toContain("modal-recheck-incomplete");
      // summary.passed describes confirmed errors. The CLI independently maps
      // partial with no confirmed errors to exit 3, never to a clean exit.
      expect(result.partial).toBe(true);
      expect(result.summary.passed && !result.partial).toBe(false);
      expect(result.delta).toBeUndefined();
      expect(snapshot()).toBe(saved);
    }
    html = drawer("none");
    const desktop = { ...opts, url: opts.url + "/", viewports: ["1280x800"] };
    const firstDesktop = await fresh.verify(desktop);
    expect(firstDesktop.partial).toBe(false);
    expect(firstDesktop.delta).toBeUndefined();
    const mobile = JSON.parse(saved);
    const both = JSON.parse(snapshot());
    for (const field of ["routes", "modalChecks", "deltaScopes"]) {
      expect(both[field][desktop.url]).toEqual(mobile[field][desktop.url]);
    }
    // Reopen both scopes from disk. A clean desktop cannot clear a mobile failure.
    expect((await engine.verify(desktop)).delta).toEqual({ fixed: [], remaining: [], newlyIntroduced: [] });
    const savedBoth = snapshot();
    html = "<main>Only the header remains</main>";
    const skipped = await fresh.verify(opts);
    expect(skipped.partial).toBe(true);
    expect(skipped.partialReasons).toContain("modal-recheck-incomplete");
    expect(skipped.delta).toBeUndefined();
    expect(snapshot()).toBe(savedBoth);
    html = drawer("none");
    expect((await fresh.verify(opts)).delta).toEqual({ fixed: [id], remaining: [], newlyIntroduced: [] });
  } finally {
    await fresh.close();
    server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}, 25_000);

test("a speculative expandable button cannot submit a form or borrow a nearby modal", async () => {
  const traps = '<form><button aria-expanded="false">Send</button></form>' +
    '<button type="reset" aria-expanded="false">Reset</button>' +
    '<button data-destructive aria-expanded="false">Delete</button>' +
    '<button aria-expanded="false" disabled>Disabled</button>';
  const page = drawer("none").replace("<header>", traps +
    '<script>for (const el of document.querySelectorAll("button")) el.onclick = () => {throw Error("unexpected activation")}</script><header>');
  expect(await run(page, false)).toEqual([]);
});

test("a declared dialog that no longer opens cannot confirm an Escape repair", async () => {
  const declared = (fault: Fault) => drawer(fault).replace('id="open"', 'id="open" aria-haspopup="dialog"');
  let html = declared("escape");
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () =>
    new Response(html, { headers: { "content-type": "text/html" } }) });
  const verify = () => engine.verify({ url: server.url.origin, viewports: ["375x812"], timeoutBudgetMs: 6000 });
  try {
    const first = await verify();
    const id = first.violations.find(v => v.code === "ESCAPE_NOT_CLOSED")!.id;
    html = "<main>Settings</main>";
    const missing = await verify();
    expect(missing.delta).toBeUndefined();
    expect(missing.partialReasons).toContain("modal-recheck-incomplete");
    html = declared("none");
    expect((await verify()).delta).toEqual({ fixed: [id], remaining: [], newlyIntroduced: [] });
  } finally {
    server.stop(true);
  }
}, 25_000);

test("removing a declared opener does not change the Escape action used for a repair", async () => {
  const declared = (fault: Fault) => drawer(fault).replace('id="open"', 'id="open" aria-haspopup="dialog"');
  let html = declared("escape");
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () =>
    new Response(html, { headers: { "content-type": "text/html" } }) });
  const verify = () => engine.verify({ url: server.url.origin, viewports: ["375x812"], timeoutBudgetMs: 6000 });
  try {
    const first = await verify();
    const id = first.violations.find(v => v.code === "ESCAPE_NOT_CLOSED")!.id;
    html = declared("escape").replace("trigger.after(panel);", "trigger.replaceWith(panel);");
    const broken = await verify();
    expect(broken.partialReasons).toBeUndefined();
    expect(broken.delta).toEqual({ fixed: [], remaining: [id], newlyIntroduced: [] });
    html = declared("escape").replace("trigger.after(panel);", "trigger.remove(); return;");
    const missing = await verify();
    expect(missing.partialReasons).toContain("widget-unavailable");
    expect(missing.delta).toBeUndefined();
    html = declared("none");
    expect((await verify()).delta).toEqual({ fixed: [id], remaining: [], newlyIntroduced: [] });
  } finally {
    server.stop(true);
  }
}, 30_000);

test("a saved route comparison still requires its own failed action after an intervening repair", async () => {
  const contract = await parseContractBoundary({ contractInput: { extends: "minimal" } });
  let html = drawer("escape");
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () =>
    new Response(html, { headers: { "content-type": "text/html" } }) });
  const check = () => engine.verifyRoutes(server.url.origin, ["/"], { viewports: ["375x812"], contract, timeoutBudgetMs: 6000 });
  try {
    const broken = routeChanges(await check(), contract);
    if (broken === "same" || !broken.baseline) throw new Error("Missing comparison handle");
    expect(broken.baseline.routes[0]?.ids).toHaveLength(1);
    html = drawer("none");
    expect((await check()).delta?.fixed).toHaveLength(1);
    html = "<main>No controls</main>";
    const missing = routeChanges(await check(), contract, broken.baseline);
    if (missing === "same") throw new Error("A missing action was mistaken for an unchanged screen");
    expect(missing.baseline).toBeUndefined();
    expect(missing.body).toMatchObject({ partial: true, passed: false, incomplete: ["modal-recheck-incomplete"] });
    html = drawer("none");
    const repaired = routeChanges(await check(), contract, broken.baseline);
    if (repaired === "same") throw new Error("Expected the verified change");
    expect(repaired.body).toMatchObject({ changedRoutes: [{ delta: { fixed: broken.baseline.routes[0]!.ids } }] });
  } finally {
    server.stop(true);
  }
}, 30_000);

test("saved IDs without their original comparison evidence cannot establish a repair", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kiku-proof-"));
  const snapshot = join(dir, "last-oracle.json");
  let html = drawer("escape");
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () =>
    new Response(html, { headers: { "content-type": "text/html" } }) });
  const opts = { url: server.url.origin, manifestPath: join(dir, "manifest.json"), viewports: ["375x812"], timeoutBudgetMs: 5000 };
  try {
    const initial = await engine.verify(opts);
    expect(initial.violations.some(v => v.code === "ESCAPE_NOT_CLOSED")).toBe(true);
    const saved = JSON.parse(readFileSync(snapshot, "utf8"));
    html = "<main>No dialog here</main>";
    for (const patch of [
      { modalChecks: undefined }, { modalChecks: { [opts.url + "/"]: [123] } },
      { deltaScopes: undefined },
      { modalChecks: undefined, deltaScopes: undefined },
    ]) {
      writeFileSync(snapshot, JSON.stringify({ ...saved, ...patch }));
      const fresh = new KikuOracleEngine();
      try {
        const next = await fresh.verify(opts);
        expect(next.partial).toBe(false);
        expect(next.delta).toBeUndefined();
      } finally {
        await fresh.close();
      }
    }
  } finally {
    server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}, 25_000);

test("an unlinked dialog opener checks the new sibling and leaves its parent open", async () => {
  const page = (broken: boolean) => `<!doctype html><html lang="en"><title>Two dialogs</title>
    <style>button { min-width: 80px; min-height: 48px }</style>
    <button id="open" aria-haspopup="dialog">Open</button>
    <dialog id="outer"><button id="next" aria-haspopup="dialog">Next</button></dialog>
    <dialog id="inner"><button>Done</button></dialog>
    <script>
      document.querySelector("#open").onclick = () => outer.showModal();
      document.querySelector("#next").onclick = () => inner.showModal();
      if (${broken}) inner.oncancel = e => e.preventDefault();
    </script></html>`;
  const broken = await run(page(true));
  expect(broken.find(v => v.code === "ESCAPE_NOT_CLOSED")).toMatchObject({
    target: { selector: "#inner" },
  });
  expect(await run(page(false))).toEqual([]);
}, 15_000);
