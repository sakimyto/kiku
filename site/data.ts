import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { countArea } from "../scripts/audit/invariants-summary.ts";
import { REPO } from "./routes.ts";

export const caseData = {
  target: "https://sakimyto.com",
  earlier: {
    targetCommit: "c0ae4448f",
    date: "2026-12-01",
    dateBasis: "date of the first kiku case-study commit",
    commands: ["kiku check src --format json", "kiku verify https://sakimyto.com --routes /,/blog,/lab --budget 5000"],
    files: 336,
    static: { before: 1010, after: 4, policyNoise: 979, realHover: 3, inert: 1 },
    live: { routes: ["/", "/blog", "/lab"], viewports: ["375x812", "1280x800"], durationMs: [2333, 2139, 930], widgets: [1, 3, 3], errors: [0, 0, 0], warnings: [5, 5, 5], partial: [false, false, false] },
    native: { supported: 541, total: 1919, ceiling: 28.19, tailwind: "4.3.0" },
    coexistence: { viteMajor: 7, clientModules: 1255, ssrModules: 1320, sameAppCssHash: true },
    evidence: `${REPO}/blob/ac1dae9/site/build.ts`,
  },
  latest: {
    targetCommit: "977c5de9e",
    date: "2026-12-02",
    dateBasis: "date of the kiku Stage 1 ledger and handoff",
    kikuBefore: "13f09a1",
    kikuAfter: "cff2e91",
    commands: ["kiku check src --format json", 'kiku verify https://sakimyto.com --routes "$PILOT_ROUTES" --budget 5000', "sha256sum <baseline-app.css> <scoped-app.css>", "git diff --exit-code -- <global-style-files>"],
    files: 585,
    productionFiles: 474,
    static: { before: 269, afterDiscovery: 2, afterFix: 0, fixLines: 2 },
    live: { routes: 10, widgets: 30, before: 20, beforeRange: "17–20", after: 2, warningsBefore: 58, warningsAfter: 78, partialBefore: true, partialAfter: true, partialAfterReasons: ["startup-incomplete (/about, /en)"], remaining: "/lab/odekake" },
    coexistence: { hashAlgorithm: "SHA-256", sameAppCssHash: true, hash: "961ca24b4eb5cceb253a1812dab349a302a63825de3d66cfc805f909d469177c", globalStyleDiff: 0, ratchetViolations: 0 },
    nativeParity: {
      targetCommit: "ec781648",
      theme: "src/styles/app.css",
      cliRawBefore: 1840,
      cliRawAfter: 2059,
      cliRawTotal: 2212,
      cliRawPct: 93.08,
      cliTailwindBefore: 1837,
      cliTailwindAfter: 2056,
      cliTailwindTotal: 2096,
      cliTailwindBeforePct: 87.64,
      cliTailwindPct: 98.09,
      compilerTailwindBefore: 934,
      compilerTailwindAfter: 2087,
      compilerTailwindTotal: 2087,
      compilerTailwindPct: 100,
      auditCommand: "kiku compile src --backend kiku-native --theme src/styles/app.css --audit",
      compareCommand: "kiku compile src --backend kiku-native --theme src/styles/app.css --compare-css dist/tailwind.css --compare-url http://localhost:5173/",
    },
    fixCommit: "898dabf0c",
    evidence: `${REPO}/blob/cff2e91/docs/request-ledger.md#依頼一覧`,
    provenance: {
      recordedInKiku: ["static.before", "static.afterDiscovery", "live", "nativeParity"],
      verifiedInSakimytocomPilot: ["targetCommit", "files", "productionFiles", "static.afterFix", "static.fixLines", "fixCommit", "coexistence"],
      unavailable: ["public PR link (sakimytocom is a private repo)"],
    },
  },
} as const;

export const benchmarks = {
  commit: "588f695",
  evidence: `${REPO}/blob/588f6953721ceb371aeeedc6682e98c10293fb4f/scripts/moat-benchmark.ts`,
  commands: ["bun install --frozen-lockfile", "bunx playwright-core install chromium", "bun run bench", "bun run bench:repair", "bun run bench:moat"],
  detection: { found: 13, total: 13, falsePositives: 0 },
  repair: { staticBefore: 18, staticAfter: 14, runtimeBefore: 12, runtimeAfter: 0, iterations: 1, newRuntimeFindings: 0 },
  moat: {
    command: "bun run bench:moat",
    routesCrawled: 2,
    totalSeededBugs: 10,
    dynamicOrVisualPhysicsBugs: 9,
    initialDomLinter: {
      toolCalls: 2,
      bugsDetected: 1,
      recallPct: 10,
      missedDynamicAndVisualBugs: 9,
      falsePositives: 0,
    },
    rawBrowserSnapshotLoop: {
      toolCalls: 40,
      ariaSnapshotBytes: 19664,
      ariaTextTokens: 4916,
      screenshotCount: 10,
      screenshotBytes: 643092,
      estimatedVisionTokens: 7650,
      totalContextTokens: 12566,
      builtInDeterministicOracle: false,
    },
    kikuStateOracle: {
      toolCalls: 1,
      routesChecked: 2,
      bugsDetected: 10,
      recallPct: 100,
      falsePositives: 0,
      reportBytes: 8378,
      reportTokens: 2095,
      convergenceSecondCallErrors: 0,
      deltaFixedCount: 11,
      deltaNewlyIntroducedCount: 0,
      leakedWriteMutations: 0,
    },
    tokenReductionVsAriaTextX: 2.3,
    tokenReductionVsAriaAndScreenshotsX: 6,
    toolCallReductionX: 40,
  },
} as const;

const internalModules = new Set([
  "ai-rules", "analyze", "autofix", "bundle", "contract-diff", "dtcg", "elements", "esbuild-plugin",
  "exporters", "format-classes", "html-style", "importer", "lift", "lsp", "next-plugin", "palette",
  "playground", "postcss-plugin", "primitives", "theme", "watch",
]);
export function invariantData(root: string) {
  const dir = join(root, "docs", "invariants");
  const files = readdirSync(dir).filter((name) => name.endsWith(".md")).sort();
  const areas = files.map((name) => {
    const area = name.slice(0, -3);
    const markdown = readFileSync(join(dir, name), "utf8");
    const source = `${REPO}/blob/main/docs/invariants/${name}`;
    const rows = markdown.split("\n").flatMap((line) => {
      const match = /^\| ([^|]+) \| ([^|]+) \| ([^|]+) \| ([^|]*\b(?:deductive|exhaustive|tested|counterexample)\b[^|]*) \|(.*)\|$/i.exec(line);
      if (!match) return [];
      const [, id, module, invariant, verdict, record] = match as unknown as [string, string, string, string, string, string];
      const mod = /([\w-]+)\.ts/.exec(module)?.[1] ?? /^[` ]*([\w-]+)/.exec(module)?.[1];
      return [{ id, module, invariant, verdict, evidence: record.trim(),
        surface: /^(AUTOFIX|LIFT|INV-EL|INV-PRIM)/.test(id) || mod && internalModules.has(mod)
          ? "internal-not-public" : "public-or-supporting", source }];
    });
    const counts = countArea(area, markdown);
    if (counts.rows !== rows.length) throw new Error(`Cannot parse every invariant in ${name}: ${rows.length}/${counts.rows}`);
    return { ...counts, source, entries: rows };
  });
  const totals = areas.reduce((t, a) => ({ rows: t.rows + a.rows, proved: t.proved + a.proved,
    tested: t.tested + a.tested, counterexample: t.counterexample + a.counterexample }), { rows: 0, proved: 0, tested: 0, counterexample: 0 });
  return {
    source: `${REPO}/blob/main/docs/invariants-and-proofs.md`,
    publicSubpaths: [".", "./ui", "./vite", "./oracle"],
    nonPublic: { modules: [...internalModules], disabledCli: ["check --fix", "lift"] },
    totals, areas,
  };
}
