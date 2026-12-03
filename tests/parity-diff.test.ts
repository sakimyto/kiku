import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareCssParity, generateParityReportHtml, type CssParityReport } from "../src/oracle.ts";

test("CSS parity compares isolated HTML at the default viewports and tolerates layout noise", async () => {
  const options = {
    html: '<style>#card { display: block }</style><main id="card">Card</main><script>document.body.dataset.loaded = "true"</script>',
    baselineCss: "#card { color: red; width: 100px }",
    candidateCss: "#card { color: rgb(255 0 0); width: 100.25px }",
    properties: ["display", "color", "width"],
  };
  const report = await compareCssParity(options);
  expect(report).toEqual({
    browser: "chromium", parityPct: 100, elementsChecked: 6, propertiesChecked: 18, matchedProperties: 18,
    mismatchedProperties: 0, viewports: ["375x812", "1280x800"], diffs: [],
  });
}, 15_000);

test("CSS parity compares active pseudo-elements and can opt out", async () => {
  const options = {
    html: '<main id="card">Card</main><div id="hidden" style="display:none"></div>',
    baselineCss: '#card::before { content: "old" } #card::after { content: ""; color: red } #hidden::before { content: "hidden" }',
    candidateCss: '#card::before { content: "new" } #card::after { content: none }',
    viewports: ["375x812"],
  };
  const report = await compareCssParity(options);
  expect(report.elementsChecked).toBe(5);
  expect(report.diffs).toContainEqual({
    viewport: "375x812", selector: "#card::before", property: "content", baseline: '"old"', candidate: '"new"',
  });
  expect(report.diffs).toContainEqual({
    viewport: "375x812", selector: "#card::after", property: "color", baseline: "rgb(255, 0, 0)", candidate: "<absent>",
  });
  expect(report.diffs.some(diff => diff.selector.startsWith("#hidden"))).toBe(false);
  expect(await compareCssParity({ ...options, includePseudoElements: false })).toMatchObject({
    elementsChecked: 3, parityPct: 100, diffs: [],
  });
}, 15_000);

test("CSS parity HTML report escapes every field that can contain markup", () => {
  const hostile = '</style></title><script>alert("x\'&")</script><img src=x onerror=alert(1)>';
  const escaped = "&lt;/style&gt;&lt;/title&gt;&lt;script&gt;alert(&quot;x&#39;&amp;&quot;)&lt;/script&gt;&lt;img src=x onerror=alert(1)&gt;";
  const html = generateParityReportHtml({
    browser: "webkit", parityPct: 75, viewports: [hostile], elementsChecked: 2,
    propertiesChecked: 4, matchedProperties: 3, mismatchedProperties: 1,
    diffs: [{ viewport: hostile, selector: hostile, property: hostile, baseline: hostile, candidate: hostile }],
  }, { title: hostile });
  expect(html).toContain("<dd>75.00%</dd>");
  expect(html).toContain("<dd>webkit</dd>");
  expect(html).toContain("Showing 1 of 1 differences.");
  expect(html).toContain(`<title>${escaped}</title>`);
  expect(html.split(escaped)).toHaveLength(9);
  expect(html).not.toMatch(/<script\b|<img\b/);
  expect(html.match(/<\/style>/g)).toHaveLength(1);
});

test("CSS parity reports exact differences by viewport and counts diffs beyond the cap", async () => {
  const report = await compareCssParity({
    html: '<main id="card">Card</main><div id="off" style="display:none">Hidden</div>',
    baselineCss: "#card { background: red } #off { background: yellow }",
    candidateCss: "#card { background: red } @media (min-width: 800px) { #card { background: blue; width: 25px } } #off { background: green }",
    viewports: ["1280x800", "375x812"],
    properties: ["background-color", "width"],
    maxDiffs: 1,
  });
  expect(report).toMatchObject({
    elementsChecked: 6, propertiesChecked: 12, matchedProperties: 10, mismatchedProperties: 2, parityPct: 100 * (10 / 12),
  });
  expect(report.diffs).toEqual([
    { viewport: "1280x800", selector: "#card", property: "background-color", baseline: "rgb(255, 0, 0)", candidate: "rgb(0, 0, 255)" },
  ]);
}, 15_000);

test("CSS parity replaces original route stylesheets, and reports disappearing elements", async () => {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      if (new URL(req.url).pathname === "/route.css") {
        return new Response("#card { display: none !important }", { headers: { "Content-Type": "text/css" } });
      }
      return new Response('<link rel="stylesheet" href="/route.css"><style>#card { display: none !important }</style><main id="card">Card</main>', {
        headers: { "Content-Type": "text/html" },
      });
    },
  });
  try {
    const report = await compareCssParity({
      url: server.url.href,
      baselineCss: "#card { display: block }",
      candidateCss: "#card { display: none }",
      properties: ["display"],
      viewports: ["375x812"],
    });
    expect(report.mismatchedProperties).toBe(1);
    expect(report.diffs).toEqual([
      { viewport: "375x812", selector: "#card", property: "display", baseline: "block", candidate: "none" },
    ]);
  } finally {
    await server.stop(true);
  }
}, 15_000);

test("compile --compare-css emits JSON, distinguishes parity from errors, and only writes explicit output", () => {
  const dir = mkdtempSync(join(tmpdir(), "kiku-css-parity-"));
  try {
    writeFileSync(join(dir, "source.tsx"), '<main id="card" className="grid w-8 text-red-500">Card</main>');
    writeFileSync(join(dir, "fixture.html"), '<!doctype html><main id="card" class="grid w-8 text-red-500">Card</main>');
    const cli = join(import.meta.dir, "../src/cli.ts");
    const compile = [process.execPath, cli, "compile", "source.tsx", "--backend", "kiku-native"];
    const generated = Bun.spawnSync([...compile, "--out", "baseline.css"], { cwd: dir });
    expect(generated.stderr.toString()).toBe("");
    expect(generated.exitCode).toBe(0);
    const flags = ["--compare-css", "baseline.css", "--compare-html", "fixture.html", "--viewports", "375x812"];
    const pass = Bun.spawnSync([...compile, ...flags, "--browser", "chromium", "--minify=false", "--watch=false", "--audit=false"], { cwd: dir, timeout: 15_000 });
    expect(pass.stderr.toString()).toBe("");
    expect(pass.exitCode).toBe(0);
    expect(JSON.parse(pass.stdout.toString())).toMatchObject({
      nativeReadiness: { total: 3, supported: 3, unsupported: [] },
      parity: { browser: "chromium", parityPct: 100, mismatchedProperties: 0, viewports: ["375x812"] },
    });
    expect(existsSync(join(dir, ".kiku"))).toBe(false);

    writeFileSync(join(dir, "baseline.css"), "#card { display: flex }");
    const fail = Bun.spawnSync([
      ...compile, ...flags, "--out", "candidate.css", "--compare-report-html", "reports/migration.html",
    ], { cwd: dir });
    expect(fail.stderr.toString()).toBe("");
    expect(fail.exitCode).toBe(1);
    const report: CssParityReport = JSON.parse(fail.stdout.toString()).parity;
    expect(report.mismatchedProperties).toBeGreaterThan(0);
    expect(report.diffs).toContainEqual({ viewport: "375x812", selector: "#card", property: "display", baseline: "flex", candidate: "grid" });
    expect(existsSync(join(dir, "candidate.css"))).toBe(true);
    expect(readFileSync(join(dir, "reports/migration.html"), "utf8")).toBe(generateParityReportHtml(report));

    // --flag=value equals syntax must work identically to space-separated flags
    writeFileSync(join(dir, "empty.css"), "");
    const eqPass = Bun.spawnSync([
      ...compile, "--compare-css=baseline.css", "--compare-html=fixture.html", "--viewports=375x812",
      "--compare-report-html=reports/equals.html",
    ], { cwd: dir });
    expect(eqPass.exitCode).toBe(1);
    expect(existsSync(join(dir, "reports/equals.html"))).toBe(true);
    const emptyCssRun = Bun.spawnSync([...compile, "--compare-css=empty.css", "--compare-html=fixture.html", "--viewports=375x812"], { cwd: dir });
    expect(emptyCssRun.exitCode).toBe(1);
    expect(emptyCssRun.stderr.toString()).toBe("");

    for (const invalid of [
      ["--compare-css", "baseline.css"],
      [...flags, "--compare-url", "http://localhost/"],
      [...flags, "--watch"],
      [...flags, "--audit"],
      ["--compare-css", "baseline.css", "--compare-html"],
      ["--compare-css", "baseline.css", "--compare-html", "fixture.html", "--viewports", "wrong"],
      ["--compare-css", "baseline.css", "--compare-url", "file:///tmp/fixture.html"],
      ["--compare-report-html", "reports/invalid.html"],
      [...flags, "--compare-report-html"],
      [...flags, "--compare-report-html= "],
      [...flags, "--compare-report-html=first.html", "--compare-report-html", "second.html"],
    ]) {
      const result = Bun.spawnSync([...compile, ...invalid], { cwd: dir });
      expect(result.exitCode).toBe(2);
      expect(result.stdout.toString()).toBe("");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

test("compile boolean flags honor explicit true and false", () => {
  const dir = mkdtempSync(join(tmpdir(), "kiku-compile-flags-"));
  try {
    writeFileSync(join(dir, "source.tsx"), '<main className="grid">Card</main>');
    for (const enabled of [false, true]) {
      const result = Bun.spawnSync([
        process.execPath, join(import.meta.dir, "../src/cli.ts"), "compile", "source.tsx", "--backend=kiku-native",
        `--minify=${enabled}`, `--tree-shake=${enabled}`, `--out=${enabled}.css`,
      ], { cwd: dir });
      expect(result.stderr.toString()).toBe("");
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout.toString())).toMatchObject({ minify: enabled, treeShaken: enabled });
      expect(readFileSync(join(dir, `${enabled}.css`), "utf8").includes("\n  ")).toBe(!enabled);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("B2 regression: CSS transitions sample settled final values, and 0 visible elements rejects vacuous pass", async () => {
  // Different colors with transition must be detected (not frozen at pre-CSS t=0)
  const diffWithTransition = await compareCssParity({
    html: '<button id="btn">Save</button>',
    baselineCss: "#btn { transition: color 200ms, background-color 200ms; background-color: red; color: white; }",
    candidateCss: "#btn { transition: color 200ms, background-color 200ms; background-color: blue; color: white; }",
    viewports: ["375x812"],
  });
  expect(diffWithTransition.mismatchedProperties).toBeGreaterThan(0);
  expect(diffWithTransition.diffs).toContainEqual({
    viewport: "375x812",
    selector: "#btn",
    property: "background-color",
    baseline: "rgb(255, 0, 0)",
    candidate: "rgb(0, 0, 255)",
  });

  // Baseline without prefers-reduced-motion vs kiku CSS with reduced-motion must still match on transition-colors
  const reducedMotionParity = await compareCssParity({
    html: '<button id="btn">Save</button>',
    baselineCss: "#btn { transition: color 150ms, background-color 150ms; background-color: rgb(37, 99, 235); color: rgb(255, 255, 255); }",
    candidateCss: "@media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition-duration: 0ms !important; } } #btn { transition: color 150ms, background-color 150ms; background-color: rgb(37, 99, 235); color: rgb(255, 255, 255); }",
    viewports: ["375x812"],
  });
  expect(reducedMotionParity.parityPct).toBe(100);
  expect(reducedMotionParity.mismatchedProperties).toBe(0);

  // Empty CSS string must not crash Playwright
  const emptyVsStyled = await compareCssParity({
    html: '<div id="box">Hi</div>',
    baselineCss: "",
    candidateCss: "#box { text-transform: uppercase; }",
    viewports: ["375x812"],
  });
  expect(emptyVsStyled.diffs).toContainEqual({
    viewport: "375x812",
    selector: "#box",
    property: "text-transform",
    baseline: "none",
    candidate: "uppercase",
  });

  // Zero visible elements must throw rather than return vacuous 100%
  // Avoid passing a live Playwright promise directly to expect().rejects in Bun,
  // which stalls CDP round-trips by ~1s each; await rejection explicitly instead.
  const zeroVisibleError = await compareCssParity({
    html: '<div id="hidden">Ghost</div>',
    baselineCss: "html { opacity: 0; }",
    candidateCss: "html { opacity: 0; }",
    viewports: ["375x812"],
  }).then(() => null, (err: unknown) => err);
  expect(zeroVisibleError).toBeInstanceOf(Error);
  expect((zeroVisibleError as Error).message).toContain("0 visible elements");
}, 30_000);
