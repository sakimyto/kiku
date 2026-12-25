import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { ORIGIN, indexable } from "../site/routes.ts";

const source = readFileSync(new URL("../site/analytics.js", import.meta.url), "utf8");

interface StubElement {
  id?: string;
  disabled?: boolean;
  attrs?: Record<string, string>;
  matches?: readonly string[];
  parentElement?: StubElement | null;
}

interface StubNode {
  id: string;
  disabled: boolean;
  parentElement: StubNode | null;
  getAttribute(name: string): string | null;
  closest(selector: string): StubNode | null;
}

function makeNode(spec: StubElement): StubNode {
  const attrs = spec.attrs ?? {};
  const matches = new Set(spec.matches ?? []);
  const node: StubNode = {
    id: spec.id ?? "",
    disabled: Boolean(spec.disabled),
    parentElement: null,
    getAttribute(name: string) {
      return Object.hasOwn(attrs, name) ? attrs[name]! : null;
    },
    closest(selector: string) {
      const parts = selector.split(",").map((part) => part.trim());
      if (parts.some((part) => matches.has(part))) return node;
      return node.parentElement ? node.parentElement.closest(selector) : null;
    },
  };
  if (spec.parentElement) node.parentElement = makeNode(spec.parentElement);
  return node;
}

function load(
  href: string,
  canonical: string,
  options: { gpc?: boolean; dnt?: string } = {},
) {
  const scripts: { src: string; referrerPolicy: string }[] = [];
  const clickListeners: {
    listener: (event: { target: unknown }) => void;
    opts: unknown;
  }[] = [];
  const window: {
    dataLayer: IArguments[];
    kikuAnalytics?: boolean;
    kikuTrack?: (eventName: unknown, params: unknown) => boolean;
  } = { dataLayer: [] };
  const context = {
    window,
    location: new URL(href),
    navigator: {
      globalPrivacyControl: Boolean(options.gpc),
      doNotTrack: options.dnt ?? null,
    },
    document: {
      querySelector: () => ({ href: canonical }),
      createElement: () => ({}),
      head: { append: (node: typeof scripts[number]) => scripts.push(node) },
      addEventListener: (
        type: string,
        listener: (event: { target: unknown }) => void,
        opts: unknown,
      ) => {
        if (type === "click") clickListeners.push({ listener, opts });
      },
    },
  };
  runInNewContext(source, context);
  runInNewContext(source, context);
  return {
    scripts,
    clickListeners,
    window,
    commands: () => window.dataLayer.map((args) => Array.from(args)),
    events: () => window.dataLayer.map((args) => Array.from(args)).filter(([action]) => action === "event"),
    click: (target: unknown) => {
      for (const { listener } of clickListeners) listener({ target });
    },
  };
}

test("each published route sends one canonical GA4 page view without URL inputs", () => {
  for (const route of indexable) {
    const canonical = ORIGIN + route.path;
    const { scripts, clickListeners, commands } = load(canonical, canonical);
    expect(scripts).toHaveLength(1);
    expect(clickListeners).toHaveLength(1);
    expect(clickListeners[0]?.opts).toEqual({ capture: true, passive: true });
    expect(scripts[0]?.src).toBe("https://www.googletagmanager.com/gtag/js?id=G-S4896C0F2J");
    expect(scripts[0]?.referrerPolicy).toBe("no-referrer");
    expect(commands().filter(([action]) => action === "config")).toEqual([
      ["config", "G-S4896C0F2J", expect.objectContaining({
        page_location: canonical,
        page_referrer: "",
        allow_google_signals: false,
        allow_ad_personalization_signals: false,
      })],
    ]);
    // Enhanced measurement can read search terms independently of page_location.
    for (const suffix of ["?q=private", "?utm_source=private", "#draft"]) {
      const blocked = load(canonical + suffix, canonical);
      expect(blocked.scripts).toHaveLength(0);
      expect(blocked.clickListeners).toHaveLength(0);
      expect(blocked.commands()).toEqual([]);
      expect(blocked.window.kikuTrack?.("copy_install", { surface: "home", target: "cli" })).toBe(false);
    }
  }
});

test("local builds, previews, unexpected paths, GPC and DNT load no tag and record no events", () => {
  for (const host of [
    "http://localhost",
    "http://127.0.0.1:4321",
    "https://kiku.sakimyto.com.example.org",
    "https://preview.workers.dev",
  ]) {
    const blocked = load(host + "/", ORIGIN + "/");
    expect(blocked.scripts).toHaveLength(0);
    expect(blocked.clickListeners).toHaveLength(0);
    expect(blocked.commands()).toEqual([]);
    expect(blocked.window.kikuTrack?.("copy_install", { surface: "home", target: "cli" })).toBe(false);
  }
  expect(load(ORIGIN + "/other/", ORIGIN + "/").scripts).toHaveLength(0);
  expect(load(ORIGIN + "/", ORIGIN + "/", { gpc: true }).scripts).toHaveLength(0);
  expect(load(ORIGIN + "/", ORIGIN + "/", { dnt: "1" }).scripts).toHaveLength(0);
  expect(load(ORIGIN + "/lab/#bug=focus-escape", ORIGIN + "/lab/").scripts).toHaveLength(0);
});

test("delegated clicks emit allowlisted funnel events without leaking IDs or clipboard text", () => {
  const lab = load(ORIGIN + "/lab/", ORIGIN + "/lab/");
  const rawCopyPayload = "claude mcp add kiku -- npx -y -p @sakimyto/kiku -p playwright-core kiku mcp";
  lab.click(makeNode({
    attrs: { "data-copy-text": rawCopyPayload, "data-copy-status": "copy-claude" },
    matches: ["[data-copy-text]"],
  }));
  lab.click(makeNode({
    attrs: { "data-key": "focus-escape" },
    matches: ["#exhibits button[data-key]"],
  }));
  lab.click(makeNode({
    id: "fixed",
    matches: ["#fixed"],
  }));
  lab.click(makeNode({
    attrs: { "data-lab-category": "runtime" },
    matches: ["[data-lab-category]"],
  }));
  lab.click(makeNode({
    id: "lab-next",
    matches: ["#lab-next"],
  }));
  lab.click(makeNode({
    id: "setup-copy-cli",
    matches: ["#setup-copy-cli"],
  }));

  expect(lab.events()).toEqual([
    ["event", "copy_install", { surface: "lab", target: "mcp" }],
    ["event", "try_lab", { surface: "lab", action: "select_exhibit" }],
    ["event", "try_lab", { surface: "lab", action: "toggle_state" }],
    ["event", "try_lab", { surface: "lab", action: "filter_category" }],
    ["event", "try_lab", { surface: "lab", action: "step_exhibit" }],
    ["event", "copy_install", { surface: "lab", target: "setup" }],
  ]);
  const serializedLab = JSON.stringify(lab.commands());
  expect(serializedLab).not.toContain("focus-escape");
  expect(serializedLab).not.toContain("claude mcp add");
  expect(serializedLab).not.toContain("runtime");

  const home = load(ORIGIN + "/ja/", ORIGIN + "/ja/");
  home.click(makeNode({
    attrs: { "data-copy-status": "quickstart-copy", "data-copy-text": "npm install -D @sakimyto/kiku" },
    matches: ["[data-copy-text]"],
  }));
  home.click(makeNode({
    attrs: { "data-copy-text": "npx @sakimyto/kiku init --harness claude" },
    matches: ["[data-copy-text]"],
  }));
  home.click(makeNode({
    attrs: { "data-copy-status": "beta-request", "data-copy-text": "Draft an issue for sakimyto/kiku" },
    matches: ["[data-copy-text]"],
  }));
  expect(home.events()).toEqual([
    ["event", "copy_install", { surface: "home", target: "quickstart" }],
    ["event", "copy_install", { surface: "home", target: "harness" }],
  ]);

  const docs = load(ORIGIN + "/docs/", ORIGIN + "/docs/");
  docs.click(makeNode({
    attrs: { "data-copy-text": "npx kiku check src --format pretty" },
    matches: ["[data-copy-text]"],
  }));
  expect(docs.events()).toEqual([
    ["event", "copy_install", { surface: "docs", target: "cli" }],
  ]);

  const studio = load(ORIGIN + "/studio/", ORIGIN + "/studio/");
  studio.click(makeNode({
    parentElement: { id: "copy-audit-command", matches: ["#copy-audit-command"] },
  }));
  studio.click(makeNode({
    id: "audit-sample",
    matches: ["#audit-sample"],
  }));
  studio.click(makeNode({
    id: "fix",
    attrs: { "aria-disabled": "true" },
    matches: ["#fix"],
  }));
  studio.click(makeNode({
    id: "fix",
    attrs: { "aria-disabled": "false" },
    matches: ["#fix"],
  }));
  expect(studio.events()).toEqual([
    ["event", "copy_install", { surface: "studio", target: "cli" }],
    ["event", "try_lab", { surface: "studio", action: "run_studio" }],
    ["event", "try_lab", { surface: "studio", action: "run_studio" }],
  ]);

  const other = load(ORIGIN + "/design-system/", ORIGIN + "/design-system/");
  other.click(makeNode({
    attrs: { "data-copy-text": "npx degit sakimyto/kiku/design-system/starter" },
    matches: ["[data-copy-text]"],
  }));
  expect(other.events()).toEqual([
    ["event", "copy_install", { surface: "other", target: "cli" }],
  ]);
});

test("window.kikuTrack enforces the frozen allowlist and rejects arbitrary payloads", () => {
  const ctx = load(ORIGIN + "/lab/", ORIGIN + "/lab/");
  const track = ctx.window.kikuTrack!;
  const before = ctx.commands().length;

  const inherited = Object.create({ surface: "lab", target: "mcp" });
  const customProto = Object.assign(Object.create({ extra: "bad" }), { surface: "lab", target: "mcp" });
  const withGetter = {};
  Object.defineProperty(withGetter, "surface", { enumerable: true, get: () => "lab" });
  Object.defineProperty(withGetter, "target", { enumerable: true, value: "mcp" });
  const withSymbol = { surface: "lab", target: "mcp", [Symbol("secret")]: "hidden" };
  const oversized: Record<string, string> = { surface: "lab", target: "mcp" };
  for (let i = 0; i < 64; i++) oversized[`k${i}`] = "x";

  const invalidCases: [unknown, unknown][] = [
    ["unknown_event", { surface: "lab", target: "mcp" }],
    ["toString", { surface: "lab", target: "mcp" }],
    ["__proto__", { surface: "lab", target: "mcp" }],
    ["copy_install", null],
    ["copy_install", []],
    ["copy_install", { surface: "lab" }],
    ["copy_install", { surface: "lab", target: "mcp", url: "https://secret.example" }],
    ["copy_install", { surface: "https://secret.example", target: "mcp" }],
    ["copy_install", { surface: "lab", target: "token=abc" }],
    ["try_lab", { surface: "home", action: "select_exhibit" }],
    ["try_lab", { surface: "lab", action: "focus-escape" }],
    ["copy_install", inherited],
    ["copy_install", customProto],
    ["copy_install", withGetter],
    ["copy_install", withSymbol],
    ["copy_install", oversized],
    ["copy_install", new Map([["surface", "lab"], ["target", "mcp"]])],
  ];

  for (const [eventName, params] of invalidCases) {
    expect(track(eventName, params)).toBe(false);
  }
  expect(ctx.commands()).toHaveLength(before);
  expect(JSON.stringify(ctx.commands())).not.toContain("secret.example");
  expect(JSON.stringify(ctx.commands())).not.toContain("token=abc");

  expect(track("copy_install", { surface: "lab", target: "mcp" })).toBe(true);
  expect(track("try_lab", Object.assign(Object.create(null), { surface: "studio", action: "run_studio" }))).toBe(true);
  expect(ctx.events()).toEqual([
    ["event", "copy_install", { surface: "lab", target: "mcp" }],
    ["event", "try_lab", { surface: "studio", action: "run_studio" }],
  ]);
});

test("real Chromium click delegation captures Lab and Studio clicks and stays silent on localhost", async () => {
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const externalRequests: string[] = [];
    const pages: Record<string, string> = {
      [ORIGIN + "/lab/"]: `<!doctype html><html><head>
        <link rel="canonical" href="${ORIGIN}/lab/" />
        <script src="/analytics.js" defer></script>
      </head><body>
        <button type="button" id="copy-mcp" data-copy-text="claude mcp add kiku -- npx -y -p @sakimyto/kiku -p playwright-core kiku mcp">Copy</button>
        <button type="button" id="copy-beta" data-copy-status="beta-request" data-copy-text="Draft an issue">Copy prompt</button>
        <div id="lab-categories"><button type="button" data-lab-category="runtime">Runtime</button></div>
        <nav id="exhibits"><button type="button" data-key="focus-escape"><span>Focus escape</span></button></nav>
        <button type="button" id="broken" aria-pressed="true">Broken</button>
        <button type="button" id="fixed" aria-pressed="false">Fixed</button>
        <button type="button" id="lab-prev">Prev</button>
        <button type="button" id="lab-next">Next</button>
        <script>
          document.querySelector('#exhibits button[data-key]').addEventListener('click', () => {
            history.pushState(null, '', '#bug=focus-escape');
            document.getElementById('exhibits').replaceChildren();
          });
        </script>
      </body></html>`,
      [ORIGIN + "/studio/"]: `<!doctype html><html><head>
        <link rel="canonical" href="${ORIGIN}/studio/" />
        <script src="/analytics.js" defer></script>
      </head><body>
        <button type="button" id="copy-audit-command"><span>Copy CLI command</span></button>
        <button type="button" id="fix" aria-disabled="false">Auto-fix all</button>
        <script>
          document.getElementById('fix').addEventListener('click', (e) => {
            e.currentTarget.setAttribute('aria-disabled', 'true');
          });
        </script>
      </body></html>`,
      "http://127.0.0.1:4321/": `<!doctype html><html><head>
        <link rel="canonical" href="${ORIGIN}/" />
        <script src="/analytics.js" defer></script>
      </head><body>
        <button type="button" id="local-copy" data-copy-text="npx kiku demo">Copy</button>
      </body></html>`,
    };
    await page.route("**/*", (route) => {
      const url = route.request().url();
      if (Object.hasOwn(pages, url)) {
        return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: pages[url]! });
      }
      if (url.endsWith("/analytics.js")) {
        return route.fulfill({ status: 200, contentType: "application/javascript", body: source });
      }
      externalRequests.push(url);
      return route.abort();
    });

    await page.goto(ORIGIN + "/lab/");
    await page.locator("#copy-mcp").click();
    await page.locator("#copy-beta").click();
    await page.locator('#exhibits button[data-key="focus-escape"] span').click();
    await page.locator("#fixed").click();
    await page.locator('[data-lab-category="runtime"]').click();
    await page.locator("#lab-prev").click();
    await page.locator("#lab-next").click();

    const readEvents = () =>
      page.evaluate(() =>
        ((window as unknown as { dataLayer?: IArguments[] }).dataLayer ?? [])
          .map((args) => Array.from(args))
          .filter(([action]) => action === "event"),
      );
    const fullLabLog = await page.evaluate(() =>
      JSON.stringify(((window as unknown as { dataLayer?: IArguments[] }).dataLayer ?? []).map((a) => Array.from(a))),
    );
    expect(await readEvents()).toEqual([
      ["event", "copy_install", { surface: "lab", target: "mcp" }],
      ["event", "try_lab", { surface: "lab", action: "select_exhibit" }],
      ["event", "try_lab", { surface: "lab", action: "toggle_state" }],
      ["event", "try_lab", { surface: "lab", action: "filter_category" }],
      ["event", "try_lab", { surface: "lab", action: "step_exhibit" }],
      ["event", "try_lab", { surface: "lab", action: "step_exhibit" }],
    ]);
    expect(fullLabLog).not.toContain("focus-escape");
    expect(fullLabLog).not.toContain("claude mcp add");

    await page.goto(ORIGIN + "/studio/");
    await page.locator("#copy-audit-command span").click();
    await page.locator("#fix").click();
    await page.locator("#fix").click({ force: true });
    expect(await readEvents()).toEqual([
      ["event", "copy_install", { surface: "studio", target: "cli" }],
      ["event", "try_lab", { surface: "studio", action: "run_studio" }],
    ]);

    const externalBeforeLocal = externalRequests.length;
    await page.goto("http://127.0.0.1:4321/");
    await page.locator("#local-copy").click();
    expect(externalRequests).toHaveLength(externalBeforeLocal);
    expect(await readEvents()).toEqual([]);
    expect(externalRequests).toEqual([
      "https://www.googletagmanager.com/gtag/js?id=G-S4896C0F2J",
      "https://www.googletagmanager.com/gtag/js?id=G-S4896C0F2J",
    ]);
    await page.close();
  } finally {
    await browser.close();
  }
}, 20_000);

test("every #id selector in site/analytics.js exists in tracked site/*.ts sources", () => {
  const { readdirSync } = require("node:fs") as typeof import("node:fs");
  const siteDir = new URL("../site/", import.meta.url);
  const siteSources = readdirSync(siteDir)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => readFileSync(new URL(f, siteDir), "utf8"))
    .join("\n");
  const selectorIds = [...source.matchAll(/#([a-z][a-z0-9-]*)/g)].map((m) => m[1]!);
  expect(selectorIds.length).toBeGreaterThan(0);
  const missing = selectorIds.filter(
    (id) => !siteSources.includes(`id="${id}"`) && !siteSources.includes(`"${id}"`),
  );
  expect(missing).toEqual([]);
});

test("CLI --help and front-door docs partition all 27 registered commands with zero gaps or overlaps", async () => {
  const {
    CORE_CLI_COMMANDS,
    DISABLED_CLI_COMMANDS,
    FROZEN_CLI_COMMANDS,
    REGISTERED_CLI_COMMANDS,
    runCli,
  } = await import("../src/cli.ts");
  const registered = [...REGISTERED_CLI_COMMANDS].sort();
  expect(registered).toHaveLength(27);

  const lines: string[] = [];
  const origLog = console.log;
  console.log = (...args: unknown[]) => lines.push(args.map(String).join(" "));
  try {
    expect(await runCli(["--help"])).toBe(0);
  } finally {
    console.log = origLog;
  }
  const helpText = lines.join("\n");
  const parseGroup = (heading: string): string[] => {
    const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = helpText.match(new RegExp(`${escaped}\\n  ([^\\n]+)`));
    if (!match) return [];
    return match[1]!.split(",").map((s) => s.trim()).filter(Boolean);
  };
  const core = parseGroup("Core commands (UI State Oracle & Design Contract):");
  const frozen = parseGroup("Frozen / compatibility commands (maintained, not expanded):");
  const disabled = parseGroup("Disabled commands (v0.1.0):");

  expect(core).toEqual([...CORE_CLI_COMMANDS]);
  expect(frozen).toEqual([...FROZEN_CLI_COMMANDS]);
  expect(disabled).toEqual([...DISABLED_CLI_COMMANDS]);
  expect(new Set([...core, ...frozen, ...disabled]).size).toBe(core.length + frozen.length + disabled.length);
  expect([...core, ...frozen, ...disabled].sort()).toEqual(registered);

  const cliSection = (doc: string, startHeading: string, endHeading: string): string => {
    const start = doc.indexOf(startHeading);
    const end = doc.indexOf(endHeading, start + 1);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    return doc.slice(start, end);
  };
  const agentsDoc = readFileSync(new URL("../AGENTS.md", import.meta.url), "utf8");
  expect(FROZEN_CLI_COMMANDS.filter((cmd) => !agentsDoc.includes(`\`${cmd}\``))).toEqual([]);
  expect(DISABLED_CLI_COMMANDS.filter((cmd) => !agentsDoc.includes(`\`${cmd}\``))).toEqual([]);

  const readmeCli = cliSection(
    readFileSync(new URL("../README.md", import.meta.url), "utf8"),
    "## CLI\n",
    "\n## Four public imports",
  );
  expect(registered.filter((cmd) => !readmeCli.includes(`\`${cmd}\``))).toEqual([]);

  const readmeJaCli = cliSection(
    readFileSync(new URL("../README.ja.md", import.meta.url), "utf8"),
    "## CLI と公開 API\n",
    "\n## kiku がしないこと",
  );
  expect(registered.filter((cmd) => !readmeJaCli.includes(`\`${cmd}\``))).toEqual([]);
});
