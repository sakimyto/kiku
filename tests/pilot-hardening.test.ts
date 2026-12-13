import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseContractBoundary } from "../src/contract.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { collectSources } from "../src/source-walker.ts";

const cli = join(import.meta.dir, "../src/cli.ts");
const tokens = `@theme static {
  --text-body: 16px;
  --text-body--line-height: 1.75;
  --text-fluid: clamp(1rem, 2vw, 1.5rem);
  --text-2xl: var(--missing);
  --color-muted-foreground: #595959;
}`;

test("pilot: Tailwind entry discovery, numeric and fluid sizes, and CSS precedence", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "kiku-pilot-"));
  try {
    mkdirSync(join(cwd, "src/styles"), { recursive: true });
    const theme = join(cwd, "src/styles/app.css");
    writeFileSync(theme, '@import "tailwindcss";\n@import "./tokens.css";');
    writeFileSync(join(cwd, "src/styles/tokens.css"), tokens);
    writeFileSync(join(cwd, "src/view.tsx"), `
      <><span className="text-body text-muted-foreground"/>
      <span className="text-fluid/6 text-muted-foreground"/>
      <span className="text-red-500 text-blue-500"/></>`);
    const contract = await parseContractBoundary({ themeCssPath: theme });
    expect(contract.visual.typeScale.body?.lineHeight).toBe(1.75);
    expect(contract.visual.typeScale["2xl"]).toBeUndefined();
    function check(...args: string[]) {
      const run = spawnSync(process.execPath, [cli, "check", ".", "--manifest", "manifest.json", ...args], { cwd, encoding: "utf8" });
      expect(run.status).toBe(1);
      return { count: JSON.parse(run.stdout).diagnostics.length, stderr: run.stderr };
    }
    expect(check().count).toBe(1);
    const missingTheme = spawnSync(process.execPath, [cli, "check", ".", "--manifest", "manifest.json", "--theme", "missing.css"], { cwd, encoding: "utf8" });
    expect(missingTheme.status).toBe(2);
    expect(missingTheme.stderr).toContain("--theme path does not exist: missing.css");
    writeFileSync(join(cwd, "empty.css"), "");
    expect(check("--theme", "empty.css").count).toBe(3);
    writeFileSync(join(cwd, "src/styles/other.css"), "@import 'tailwindcss';");
    const ambiguous = spawnSync(process.execPath, [cli, "check", ".", "--manifest", "manifest.json"], { cwd, encoding: "utf8" });
    expect(ambiguous.status).toBe(2);
    expect(ambiguous.stderr).toMatch(/--theme[\s\S]*app\.css[\s\S]*other\.css/);
    writeFileSync(join(cwd, "theme.css"), tokens);
    expect(check()).toEqual({ count: 1, stderr: "" });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("pilot: source walk and check omit test files only when requested", () => {
  const cwd = mkdtempSync(join(tmpdir(), "kiku-pilot-walk-"));
  try {
    mkdirSync(join(cwd, "__tests__"));
    const paths = ["normal.tsx", "bad.TEST.tsx", "bad.spec.jsx", "__tests__/helper.tsx"].map(name => join(cwd, name));
    for (const path of paths) writeFileSync(path, '<div className="text-red-500 text-blue-500"/>');
    expect(collectSources([cwd])).toHaveLength(4);
    expect(collectSources([cwd], { excludeTests: true })).toEqual([paths[0]!]);
    for (const [args, filesScanned] of [[[], 1], [["--include-tests"], 4]] as const) {
      const run = spawnSync(process.execPath, [cli, "check", ".", "--manifest", "manifest.json", ...args], { cwd, encoding: "utf8" });
      expect(run.status).toBe(1);
      expect(JSON.parse(run.stdout).filesScanned).toBe(filesScanned);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

let html: string;
let server: ReturnType<typeof Bun.serve>;
let engine: KikuOracleEngine;
beforeAll(() => {
  server = Bun.serve({ port: 0, fetch: () => new Response(
    '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">' + html,
    { headers: { "content-type": "text/html" } }
  ) });
  engine = new KikuOracleEngine();
});
afterAll(async () => {
  await engine.close();
  server.stop(true);
});

function verify() {
  return engine.verify({ url: server.url.href, viewports: ["375x812"], timeoutBudgetMs: 3000 });
}

test("pilot: audit can opt back into the same test sources as check", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "kiku-pilot-audit-"));
  try {
    html = "<main>Audit</main>";
    writeFileSync(join(cwd, "normal.tsx"), "<div />");
    writeFileSync(join(cwd, "bad.test.tsx"), '<div className="text-red-500 text-blue-500"/>');
    for (const [args, scanned, status] of [[[], 1, 0], [["--include-tests"], 2, 1]] as const) {
      const proc = Bun.spawn([process.execPath, cli, "audit", ".", "--url", server.url.href,
        "--viewports", "375x812", "--manifest", "manifest.json", ...args], { cwd });
      const [exitCode, output] = await Promise.all([proc.exited, new Response(proc.stdout).json()]);
      expect(exitCode).toBe(status);
      expect(output.static.filesScanned).toBe(scanned);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

function tabsPage(query: boolean, panelCss = "") {
  return `<style>
    header {position:sticky;top:0;z-index:5;height:62px;background:white}
    [role=tabpanel] {height:1400px;background:white;${panelCss}}
    [role=tab] {height:44px}
  </style>
  <header>Sticky header</header>
  <div role="tablist">
    <button id="a" role="tab" aria-controls="pa" aria-selected="true">First</button>
    <button id="b" role="tab" aria-controls="pb" aria-selected="false">Second</button>
  </div>
  <div id="pa" role="tabpanel"></div><div id="pb" role="tabpanel" hidden></div>
  <script>
    function select(i) {
      ${query ? 'history.replaceState(null, "", "?tab=" + i);' : ""}
      a.setAttribute("aria-selected", i === 1);
      b.setAttribute("aria-selected", i === 2);
      pa.hidden = i !== 1;
      pb.hidden = i !== 2;
      (i === 1 ? pa : pb).scrollIntoView();
    }
    a.onclick = () => select(1);
    b.onclick = () => select(2);
    document.onkeydown = e => {
      if (e.key === "ArrowRight") { select(e.target === a ? 2 : 1); (e.target === a ? b : a).focus(); }
    };
  </script>`;
}

test("pilot: a normal tabpanel can scroll vertically under a sticky header", async () => {
  html = tabsPage(false);
  const report = await verify();
  expect(report.partial).toBe(false);
  expect(report.summary.statesExplored).toBeGreaterThanOrEqual(2);
  const codes = new Set(report.violations.map(v => v.code));
  expect(codes.has("VIEWPORT_CLIPPING")).toBe(false);
  expect(codes.has("OVERLAY_OCCLUDED")).toBe(false);
  expect(codes.has("KEYBOARD_NAV_BROKEN")).toBe(false);
});

test("pilot: query updates keep the same document and preserve horizontal tabpanel checks", async () => {
  html = tabsPage(true, "width:450px");
  const report = await verify();
  expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
  expect(report.partialReasons).toBeUndefined();
  // ArrowRight also scrolls this wide document. Both panel clicks must still run
  // under the sticky header, even after the selected tab updates the query.
  for (const panel of ["#pa", "#pb"]) {
    expect(report.violations.some(v => v.code === "VIEWPORT_CLIPPING" && v.target.selector === panel &&
      v.statePath.some(step => step.startsWith("click(")) &&
      Number(v.measured?.overflowRightPx) > 0 && v.measured?.overflowBottomPx === 0), panel).toBe(true);
  }
  expect(report.violations.some(v => v.code === "KEYBOARD_NAV_BROKEN")).toBe(false);
});

test("pilot: a second tab still covered after scrolling cannot count as inspected", async () => {
  html = tabsPage(true, "width:450px") + `<script>
    document.addEventListener("keydown", event => {
      if (event.key !== "ArrowRight") return;
      const cover = document.createElement("div");
      cover.style.cssText = "position:fixed;inset:0;z-index:10;background:white";
      document.body.append(cover);
    });
  </script>`;
  const report = await verify();
  expect(report.partialReasons).toContain("trigger-click-failed");
  expect(report.delta).toBeUndefined();
  const clipped = report.violations.filter(v => v.code === "VIEWPORT_CLIPPING").map(v => v.target.selector);
  expect(clipped).toContain("#pa");
  expect(clipped).not.toContain("#pb");
});

test("pilot: a fixed overlay still occludes a simulated modal", async () => {
  html = `<button id="trigger" aria-haspopup="dialog" aria-controls="panel" onclick="panel.hidden=false; banner.hidden=false">Open</button>
    <div id="panel" role="dialog" aria-modal="true" hidden style="position:fixed;top:100px;left:20px;width:250px;height:200px;background:white">
      <button>Close</button>
    </div>
    <div id="banner" hidden style="position:fixed;inset:0;z-index:9;background:white"></div>`;
  const report = await verify();
  expect(report.violations.some(v => v.code === "OVERLAY_OCCLUDED" && v.target.selector === "#panel")).toBe(true);
});

test("pilot: undersized targets with clearance warn, but crowded targets fail AA", async () => {
  html = `<style>a {display:block;width:90px;height:21px;color:#111} ul {margin-top:35px}</style>
    <a id="isolated" href="#a">Isolated</a>
    <details><summary>Closed</summary><a id="hidden" href="#h">Hidden</a></details>
    <ul><li><a id="crowded-a" href="#b">First</a></li><li><a id="crowded-b" href="#c">Second</a></li></ul>`;
  const report = await verify();
  const findings = report.violations.filter(v => v.code === "TAP_TARGET_TOO_SMALL" && v.statePath[0] === "initial");
  expect(findings.map(v => [v.target.selector, v.severity]).sort()).toEqual([
    ["#crowded-a", "error"], ["#crowded-b", "error"], ["#isolated", "warn"],
  ]);
});

test("pilot: a dialog trigger disabled at its first click is retried once, with an explicit timeout reason", async () => {
  const page = (delay?: number) => `
    <button id="trigger" aria-haspopup="dialog" aria-controls="panel" ${delay === undefined ? 'aria-busy="true"' : ''} disabled onclick="panel.hidden=false">Open</button>
    <div id="panel" role="dialog" hidden><button>Close</button></div>
    <script>${delay === undefined ? "" : `
      const observer = new MutationObserver(() => {
        if (!trigger.hasAttribute("data-kiku-wid")) return;
        observer.disconnect();
        const foundAt = performance.now();
        const timer = setInterval(() => {
          if (performance.now() - foundAt < ${delay}) return;
          clearInterval(timer);
          trigger.disabled = false;
        }, 10);
      });
      observer.observe(trigger, {attributes:true});
    `}</script>`;
  html = page(680);
  const retried = await verify();
  expect(retried.partial).toBe(false);
  expect(retried.summary.statesExplored).toBeGreaterThan(0);
  html = page();
  const timedOut = await verify();
  expect(timedOut.partial).toBe(true);
  expect(timedOut).toMatchObject({ partialReasons: ["disabled-trigger-timeout"] });
  expect(timedOut.delta).toBeUndefined();
}, 12000);
