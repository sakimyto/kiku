import type { Browser } from "playwright-core";
import { KikuOracleEngine, requireHttpUrl, validateStorageState } from "./oracle.ts";
import { RouteVisit } from "./browser-probe.ts";
import type { BrowserEngine } from "./types.ts";

type CssParityPage = { url: string; html?: never } | { html: string; url?: never };

export type CssParityOptions = CssParityPage & {
  baselineCss: string;
  candidateCss: string;
  browser?: BrowserEngine;
  allowRedirects?: boolean;
  storageStatePath?: string;
  includePseudoElements?: boolean;
  viewports?: readonly string[];
  properties?: readonly string[];
  /** Limit the details returned, without limiting any of the counters. */
  maxDiffs?: number;
};

export interface CssParityDiff {
  viewport: string;
  selector: string;
  property: string;
  baseline: string;
  candidate: string;
}

export interface CssParityReport {
  browser: BrowserEngine;
  parityPct: number;
  elementsChecked: number;
  /** Number of element/property comparisons, summed across viewports. */
  propertiesChecked: number;
  matchedProperties: number;
  mismatchedProperties: number;
  viewports: string[];
  diffs: CssParityDiff[];
}

const SIDES = ["top", "right", "bottom", "left"];
const LAYOUT_LENGTHS = new Set([
  "width", "min-width", "max-width", "height", "min-height", "max-height", "row-gap", "column-gap",
  ...SIDES.flatMap(side => [side, `padding-${side}`, `margin-${side}`]),
]);
const DEFAULT_PROPERTIES = [
  "display", "visibility", "box-sizing", "position", "z-index", "overflow-x", "overflow-y",
  "flex-direction", "flex-grow", "flex-shrink", "flex-basis", "flex-wrap", "order",
  "justify-content", "justify-items", "justify-self", "align-content", "align-items", "align-self",
  "grid-template-columns", "grid-template-rows", "grid-auto-columns", "grid-auto-rows",
  "grid-auto-flow", "grid-column-start", "grid-column-end", "grid-row-start", "grid-row-end",
  ...LAYOUT_LENGTHS,
  "font-family", "font-size", "font-weight", "font-style", "letter-spacing", "line-height", "text-align",
  "text-decoration-line", "text-transform", "white-space", "color", "background-color", "background-image",
  "background-size", "box-shadow", "outline-width", "outline-style", "outline-color", "filter", "fill", "stroke",
  ...SIDES.flatMap(side => [`border-${side}-width`, `border-${side}-style`, `border-${side}-color`]),
  ...["top-left", "top-right", "bottom-right", "bottom-left"].map(corner => `border-${corner}-radius`),
  "opacity", "transform", "translate", "scale", "rotate",
];

function parseViewports(viewports: readonly string[] = ["375x812", "1280x800"]) {
  if (!viewports.length) throw new Error("CSS parity requires at least one viewport");
  return [...new Set(viewports)].map(label => {
    const match = /^([1-9]\d*)x([1-9]\d*)$/.exec(label);
    const width = Number(match?.[1]);
    const height = Number(match?.[2]);
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width > 16384 || height > 16384) {
      throw new Error(`Invalid CSS parity viewport "${label}"; expected WIDTHxHEIGHT (1–16384)`);
    }
    return { label, viewport: { width, height } };
  });
}

function matches(property: string, baseline: string, candidate: string): boolean {
  if (baseline === candidate) return true;
  // Apply tolerance only to scalar layout lengths, not authored colors, borders or transforms.
  if (!LAYOUT_LENGTHS.has(property) || !/^-?[\d.]+px$/.test(baseline) || !/^-?[\d.]+px$/.test(candidate)) return false;
  return Math.abs(parseFloat(baseline) - parseFloat(candidate)) <= 0.5;
}

interface ElementSnapshot {
  visible: boolean;
  values: string[];
}

async function takeSnapshot(
  browser: Browser,
  viewport: { width: number; height: number },
  source: CssParityOptions,
  css: string,
  properties: string[],
  includePseudoElements: boolean,
  comparePseudoContent: boolean,
) {
  // Each snapshot gets independent cookies, caches, local storage and stylesheets.
  const context = await browser.newContext({ viewport, storageState: source.storageStatePath, bypassCSP: true, serviceWorkers: "block", reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    const deadline = performance.now() + 10000;
    const visit = source.url === undefined ? undefined : new RouteVisit(page, source.url, !!source.allowRedirects, () => deadline - performance.now());
    let opened = false;
    while (true) {
      try {
        if (visit) {
          if (!opened) {
            opened = true;
            await visit.open();
          }
          await visit.settle();
          const status = visit.response?.status();
          if (status && status >= 400) throw new Error(`CSS parity route returned HTTP ${status}`);
          await visit.waitForRefresh();
          const startUrl = page.url();
          const hasScripts = await page.evaluate(() => document.scripts.length > 0);
          // A startup timer can navigate after network idle. For scripted pages
          // observe the first second as well, ending immediately on a new route.
          await Promise.all([
            page.waitForLoadState("networkidle", { timeout: 1000 }).catch(() => {}),
            hasScripts && page.waitForURL(url => url.href !== startUrl, {
              waitUntil: "commit", timeout: Math.max(1, Math.min(1000, deadline - performance.now())),
            }).catch(() => {}),
          ]);
          await visit.settle();
        } else if (source.html !== undefined) {
          await page.setContent(source.html, { waitUntil: "load" });
        }
        if (source.url !== undefined) {
          // Replace the live route's author sheets, preserving style attributes and DOM.
          await page.evaluate(() => {
            for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) sheet.disabled = true;
          });
        }
        // Disable transitions and CSS animations before injecting author CSS so we sample settled values, not t=0 pre-style frames.
        await page.addStyleTag({
          content: "*, *::before, *::after { transition: none !important; transition-duration: 0s !important; animation: none !important; animation-duration: 0s !important; }",
        });
        if (css.trim()) await page.addStyleTag({ content: css });
        const { values, finalUrl } = await page.evaluate(async ({ names, includePseudoElements, comparePseudoContent }) => {
          await document.fonts.ready;
          const elements = [...document.querySelectorAll("*")].filter(el => !el.matches("head, head *, script, style, template, link, meta"));
          const idCounts = new Map<string, number>();
          for (const el of document.querySelectorAll("[id]")) idCounts.set(el.id, (idCounts.get(el.id) ?? 0) + 1);
          const selectors = new Map<Element, string>();
          function selector(el: Element): string {
            const cached = selectors.get(el);
            if (cached) return cached;
            let value: string;
            if (el.id && idCounts.get(el.id) === 1) value = "#" + CSS.escape(el.id);
            else {
              const tag = CSS.escape(el.localName);
              let n = 1;
              for (let sibling = el.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
                if (sibling.localName === el.localName && sibling.namespaceURI === el.namespaceURI) n++;
              }
              value = el.parentElement ? `${selector(el.parentElement)} > ${tag}:nth-of-type(${n})` : tag;
            }
            selectors.set(el, value);
            return value;
          }

          // Force styles to settle and fast-forward any remaining animations to their final state.
          document.documentElement.getBoundingClientRect();
          for (const animation of document.getAnimations()) {
            try {
              animation.finish();
            } catch {
              animation.pause();
            }
          }
          const snapshots: Array<[string, ElementSnapshot]> = [];
          for (const el of elements) {
            const computed = getComputedStyle(el);
            const visible = el.getClientRects().length > 0 &&
              el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
            const label = selector(el);
            snapshots.push([label, { visible, values: names.map(name => computed.getPropertyValue(name).trim()) }]);
            if (!visible || !includePseudoElements) continue;
            for (const pseudo of ["::before", "::after"]) {
              const style = getComputedStyle(el, pseudo);
              if (!style.content || style.content === "none" || style.content === "normal") continue;
              const values = names.map(name => style.getPropertyValue(name).trim());
              if (comparePseudoContent) values.push(style.content);
              snapshots.push([label + pseudo, { visible: true, values }]);
            }
          }
          return { values: snapshots, finalUrl: location.href };
        }, { names: properties, includePseudoElements, comparePseudoContent });
        await visit?.settle();
        return { snapshot: new Map(values), finalUrl };
      } catch (cause) {
        if (!visit) throw cause;
        const change = await visit.classify(cause);
        if (change.reason === "restart") continue;
        if (change.reason === "redirected") throw new Error(`CSS parity route redirected from ${source.url} to ${page.url()}`);
        throw new Error(`CSS parity route could not settle at ${page.url()}: ${change.reason}`);
      }
    }
  } finally {
    await context.close();
  }
}

/** Compare author CSS on the main document at each viewport, in DOM and property order.
 * HTML fixtures retain their shared inline styles. For URLs, each input replaces the
 * route's document stylesheets. This is a computed-style comparison, not a pixel diff.
 */
export async function compareCssParity(options: CssParityOptions): Promise<CssParityReport> {
  if ((options.url === undefined) === (options.html === undefined)) {
    throw new Error("CSS parity requires exactly one of url or html");
  }
  if (options.url !== undefined) requireHttpUrl(options.url);
  validateStorageState(options.storageStatePath);
  const viewports = parseViewports(options.viewports);
  const properties = [...new Set(options.properties ?? DEFAULT_PROPERTIES)];
  if (!properties.length || properties.some(p => !/^(?:--[\w-]+|[a-z][a-z0-9-]*)$/.test(p))) {
    throw new Error("CSS parity requires valid CSS property names");
  }
  const maxDiffs = options.maxDiffs ?? 100;
  if (!Number.isSafeInteger(maxDiffs) || maxDiffs < 0) throw new Error("CSS parity maxDiffs must be a non-negative integer");

  const browserName = options.browser ?? "chromium";
  const includePseudoElements = options.includePseudoElements ?? true;
  const comparePseudoContent = includePseudoElements && options.properties === undefined;
  const pseudoProperties = comparePseudoContent ? [...properties, "content"] : properties;
  const engine = new KikuOracleEngine({ browser: browserName });
  const browser = await engine.ensureBrowser();
  const report: CssParityReport = {
    browser: browserName, parityPct: 100, elementsChecked: 0, propertiesChecked: 0, matchedProperties: 0,
    mismatchedProperties: 0, viewports: viewports.map(({ label }) => label), diffs: [],
  };
  try {
    for (const { label, viewport } of viewports) {
      const { snapshot: baseline, finalUrl: beforeUrl } = await takeSnapshot(browser, viewport, options, options.baselineCss, properties, includePseudoElements, comparePseudoContent);
      const { snapshot: candidate, finalUrl: afterUrl } = await takeSnapshot(browser, viewport, options, options.candidateCss, properties, includePseudoElements, comparePseudoContent);
      if (beforeUrl !== afterUrl) throw new Error(`CSS parity route is unstable (baseline at ${beforeUrl}, candidate at ${afterUrl})`);
      const compare = (selector: string, property: string, before: string, after: string) => {
        report.propertiesChecked++;
        if (matches(property, before, after)) {
          report.matchedProperties++;
        } else {
          report.mismatchedProperties++;
          if (report.diffs.length < maxDiffs) {
            report.diffs.push({ viewport: label, selector, property, baseline: before, candidate: after });
          }
        }
      };
      for (const selector of new Set([...baseline.keys(), ...candidate.keys()])) {
        const before = baseline.get(selector);
        const after = candidate.get(selector);
        if (!before?.visible && !after?.visible) continue;
        report.elementsChecked++;
        const previousMismatches = report.mismatchedProperties;
        const names = selector.endsWith("::before") || selector.endsWith("::after") ? pseudoProperties : properties;
        for (const [i, property] of names.entries()) {
          compare(selector, property, before?.values[i] ?? "<absent>", after?.values[i] ?? "<absent>");
        }
        if (report.mismatchedProperties === previousMismatches && before?.visible !== after?.visible) {
          // A hidden ancestor can hide an element without changing any of its own sampled properties.
          compare(selector, "(rendered)", String(before?.visible ?? false), String(after?.visible ?? false));
        }
      }
    }
  } finally {
    await engine.close();
  }
  if (report.propertiesChecked === 0) {
    throw new Error("CSS parity checked 0 visible elements; nothing to compare");
  }
  report.parityPct = report.matchedProperties / report.propertiesChecked * 100;
  return report;
}

export function generateParityReportHtml(report: CssParityReport, options?: { title?: string }): string {
  const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const escape = (value: string | number) => String(value).replace(/[&<>"']/g, char => entities[char]!);
  const title = escape(options?.title ?? "CSS parity migration report");
  const rows = report.diffs.map(diff => `<tr><td>${escape(diff.viewport)}</td>${
    [diff.selector, diff.property, diff.baseline, diff.candidate]
      .map(value => `<td><code>${escape(value)}</code></td>`).join("")
  }</tr>`).join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  :root { color-scheme: light dark; font: 100%/1.5 system-ui, sans-serif; }
  body { max-width: 80rem; margin: 2rem auto; padding: 0 1rem; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: .25rem 1rem; }
  dd { margin: 0; overflow-wrap: anywhere; }
  .table-scroll { overflow-x: auto; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border-bottom: 1px solid GrayText; padding: .5rem .75rem; text-align: left; vertical-align: top; }
  code { white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
</head>
<body>
<main>
  <h1>${title}</h1>
  <dl>
    <dt>Parity</dt><dd>${escape(report.parityPct.toFixed(2))}%</dd>
    <dt>Browser engine</dt><dd>${escape(report.browser)}</dd>
    <dt>Viewports</dt><dd>${escape(report.viewports.join(", "))}</dd>
    <dt>Elements checked</dt><dd>${escape(report.elementsChecked)}</dd>
    <dt>Properties checked</dt><dd>${escape(report.propertiesChecked)}</dd>
    <dt>Matched properties</dt><dd>${escape(report.matchedProperties)}</dd>
    <dt>Mismatched properties</dt><dd>${escape(report.mismatchedProperties)}</dd>
  </dl>
  <h2>Computed style differences</h2>
  <p>Showing ${escape(report.diffs.length)} of ${escape(report.mismatchedProperties)} differences.</p>
  <div class="table-scroll">
    <table>
      <thead><tr><th scope="col">Viewport</th><th scope="col">Selector</th><th scope="col">Property</th><th scope="col">Baseline</th><th scope="col">Candidate</th></tr></thead>
      <tbody>
${rows}
      </tbody>
    </table>
  </div>
</main>
</body>
</html>`;
}
