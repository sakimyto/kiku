// Replay a published component change at its immutable Storybook and documentation previews.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import type { Browser, Locator } from "playwright-core";
import { KikuOracleEngine } from "../src/oracle.ts";
import { compact } from "../src/compact-oracle-report.ts";

const upstream = "https://reactspectrum.blob.core.windows.net";
const revisions = {
  base: "a8903d3b8c462b85cc34e8565e1a1084827d0a29",
  head: "1366819afd967fd071fb4ef47adc6f78727a7b5f",
};
const previews = [
  {
    name: "storybook",
    path: "storybook/iframe.html?id=menutrigger--multiple-default-selected-key-uncontrolled-static&viewMode=story",
    trigger: 'button[aria-haspopup="true"]',
  },
  {
    name: "application",
    path: "docs/react-spectrum/Menu.html",
    trigger: '#example-6 button[aria-haspopup="true"]',
  },
] as const;

type Asset = { body: ArrayBuffer; contentType: string; status: number };
function servePreviews() {
  const assets = new Map<string, Promise<Asset>>();
  const prefixes = Object.values(revisions).map(sha => `/reactspectrum/${sha}/`);
  return Bun.serve({
    hostname: "127.0.0.1", port: 0, idleTimeout: 60,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (req.method !== "GET" || !prefixes.some(prefix => pathname.startsWith(prefix))) {
        return new Response(null, { status: 404 });
      }
      // Azure serves static blobs. Storybook gets the story ID from the browser's query string.
      let asset = assets.get(pathname);
      if (!asset) {
        asset = fetch(upstream + pathname, { redirect: "error", signal: AbortSignal.timeout(45_000) }).then(async res => ({
          body: await res.arrayBuffer(), contentType: res.headers.get("content-type") ?? "application/octet-stream", status: res.status,
        }));
        assets.set(pathname, asset);
      }
      try {
        const { body, contentType, status } = await asset;
        return new Response(body, { status, headers: {
          "content-type": contentType,
          "content-security-policy": "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; form-action 'none'; object-src 'none'",
        } });
      } catch {
        assets.delete(pathname);
        return new Response("Preview asset unavailable", { status: 502 });
      }
    },
  });
}

async function selected(menu: Locator) {
  const items = menu.getByRole("menuitemcheckbox");
  assert(await items.count() > 0, "No checkbox items in this menu");
  const keys = await items.evaluateAll(nodes => nodes.map(el => ({
    label: el.textContent?.trim(), checked: el.getAttribute("aria-checked"),
  })));
  assert(keys.every(k => k.label && ["true", "false"].includes(k.checked ?? "")));
  assert.equal(new Set(keys.map(k => k.label)).size, keys.length, "Ambiguous option labels");
  return keys.filter(k => k.checked === "true").map(k => k.label!).sort();
}

// Independent observation for the change under review. Both previews run this same sequence.
async function observeMenu(browser: Browser, url: string, selector: string, key: "Escape" | "Tab", changeSelection = true) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
  try {
    page.setDefaultTimeout(15_000);
    const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
    assert.equal(res?.status(), 200);
    const trigger = page.locator(selector);
    await trigger.waitFor({ state: "visible" });
    await trigger.click();
    const menu = page.getByRole("menu");
    await menu.waitFor({ state: "visible" });
    // Exercise an actual selection change on both surfaces (defaults alone can be restored on remount).
    const initial = await selected(menu);
    if (changeSelection) {
      const unchecked = menu.locator('[role="menuitemcheckbox"][aria-checked="false"]:not([aria-disabled="true"])').first();
      const added = (await unchecked.innerText()).trim();
      await unchecked.click();
      if (!await menu.isVisible()) await trigger.click();
      assert(!initial.includes(added) && (await selected(menu)).includes(added), "Selection did not take effect");
      await page.keyboard.press("ArrowDown");
      assert(await menu.evaluate(el => el.contains(document.activeElement)));
    }
    const before = await selected(menu);
    const timing = await trigger.evaluateHandle((el, key) => {
      const sample = { keyAt: null as number | null, focusReturnMs: null as number | null };
      window.addEventListener("keydown", e => {
        if (e.isTrusted && e.key === key) {
          sample.keyAt = performance.now();
          if (document.activeElement === el) sample.focusReturnMs = 0;
        }
      }, { capture: true, once: true });
      window.addEventListener("focusin", e => {
        if (e.target === el && sample.keyAt !== null && sample.focusReturnMs === null) {
          sample.focusReturnMs = Math.round(performance.now() - sample.keyAt);
        }
      }, true);
      return sample;
    }, key);
    await page.keyboard.press(key);
    await menu.waitFor({ state: "hidden" });
    const restored = await trigger.evaluate(async el => {
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      return document.activeElement === el;
    });
    const { keyAt, focusReturnMs } = await timing.jsonValue();
    assert(keyAt !== null, "Expected a trusted dismissal key");
    await trigger.click();
    await menu.waitFor({ state: "visible" });
    return { key, closed: true, restored, focusReturnMs, before, after: await selected(menu) };
  } finally {
    await page.close();
  }
}

const server = servePreviews();
const engine = new KikuOracleEngine();
try {
  const browser = await engine.ensureBrowser<Browser>();
  const focusGaps: string[] = [];
  for (const [revision, sha] of Object.entries(revisions)) {
    for (const preview of previews) {
      const url = new URL(`/reactspectrum/${sha}/${preview.path}`, server.url).href;
      const observation = await observeMenu(browser, url, preview.trigger, "Escape");
      const control = await observeMenu(browser, url, preview.trigger, "Tab");
      const direct = await observeMenu(browser, url, preview.trigger, "Escape", false);
      const options = { url, viewports: ["1280x800"], timeoutBudgetMs: 12_000, blockMutations: "always" as const };
      const report = await engine.verify({ ...options, targetSelector: preview.trigger });
      const widget = compact(preview.trigger, report);
      const focusReturnMs = report.summary.maxFocusReturnMs;
      const route = preview.name === "application" ? compact("route", await engine.verify(options)) : undefined;
      // Tab is a dismissal control. If it also resets selection, the visible state cannot
      // isolate an Escape-specific regression on this surface.
      assert.deepEqual(observation.before, control.before, "Dismissals must start from the same selection");
      const selection = !isDeepStrictEqual(control.before, control.after) ? "inconclusive"
        : isDeepStrictEqual(observation.before, observation.after) ? "retained" : "lost";
      const expected = preview.name === "storybook" ? "inconclusive" : revision === "base" ? "lost" : "retained";
      assert.equal(selection, expected, `${revision} ${preview.name} reference`);
      const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
      const proc = Bun.spawn([process.execPath, cli, "probe-menu", url, "--target", preview.trigger, "--budget", "20000"], {
        stdout: "pipe", stderr: "pipe",
      });
      const [out, err, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      assert.equal(err, "");
      assert.equal(exit, { retained: 0, lost: 1, inconclusive: 2 }[selection], `${revision} ${preview.name}: ${out}`);
      const probe = JSON.parse(out);
      assert.equal(probe.verdict, selection, `${revision} ${preview.name}: ${JSON.stringify(probe)}`);
      if (probe.verdict === "inconclusive") {
        assert.equal(probe.reason, "tab-reset-selection");
      } else {
        assert.equal(probe.before, observation.before.length);
        assert.equal(probe.tab, control.after.length);
        assert.equal(probe.escape, observation.after.length);
        assert.deepEqual(probe.lost, observation.before.filter(name => !observation.after.includes(name)));
      }
      assert(direct.closed && direct.restored && observation.restored, "Expected the opening button to regain focus");

      const focusFinding = widget.findings?.some(f => f.code === "FOCUS_NOT_RESTORED" || f.code === "ESCAPE_NOT_CLOSED");
      const focusCheck = widget.incomplete || !widget.states ? "unverified"
        : focusFinding ? "disagrees-with-browser" : focusReturnMs === undefined ? "unverified" : "restored";
      if (focusCheck !== "restored") focusGaps.push(`${revision}/${preview.name}: ${focusCheck}`);
      console.log(JSON.stringify({
        revision, sha, preview: preview.name, selection, probe, observation, control, direct, focusCheck, focusReturnMs, widget,
        route: route && {
          states: route.states, incomplete: route.incomplete, findings: route.findings?.map(f => f.code) ?? [],
        },
      }));
    }
  }
  console.log(JSON.stringify({ referenceComparisons: 2, focusGaps }));
  if (process.argv.includes("--check-focus")) assert.equal(focusGaps.length, 0, focusGaps.join(", "));
} finally {
  try { await engine.close(); } finally { server.stop(true); }
}
