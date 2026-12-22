// SPDX-License-Identifier: MIT
// usage: bun scripts/evidence-experiment/run.ts baseline | known [engine...] | faults [engine] | published [engine...] | labelled
// Reruns the measurements in docs/target-architecture.md. Nothing here ships in the package.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, firefox, webkit, type Browser } from "playwright-core";
import ts from "typescript";
import { BROWSER_PROBE_SCRIPT } from "../../src/browser-probe.ts";
import { KikuOracleEngine } from "../../src/oracle.ts";
import { measureClipping } from "./clip.ts";
import * as rules from "./judge.ts";
import type { Verdict } from "./judge.ts";
import { CLIPS, FADES, KNOWN, knownPage, type Known } from "./pages.ts";
import { CLOCK, tracePanel, type Clock, type PanelTrace } from "./trace.ts";

const ROOT = join(import.meta.dir, "../..");
const ENGINES = { chromium, firefox, webkit };
type Engine = keyof typeof ENGINES;
const [mode, ...rest] = process.argv.slice(2);
const engines = (rest.length ? rest : ["chromium", "firefox", "webkit"]) as Engine[];
const launch = (name: Engine): Promise<Browser> =>
  ENGINES[name].launch({ args: name === "chromium" ? ["--disable-gpu"] : [] });
type Judge = typeof rules;
const { judge } = rules;
const answer = (verdicts: Verdict[]) => {
  const open = verdicts.find(v => v.state === "unknown");
  if (open) return `unknown ${open.reason}`;
  return verdicts
    .filter(v => v.state === "violated")
    .map(v => v.code)
    .join();
};
const page = (html: string) => new Response(html, { headers: { "content-type": "text/html" } });
const serve = (respond: (path: string) => Response | Promise<Response> | undefined) =>
  Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: q => respond(new URL(q.url).pathname) ?? new Response("", { status: 404 }),
  });

async function pool<T, R>(
  items: readonly T[],
  workers: number,
  run: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await run(items[i]!, i);
      }
    }),
  );
  return out;
}

const CODES = ["FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE", "ESCAPE_NOT_CLOSED", "FOCUS_NOT_RESTORED"];
const LATE = "ESCAPE_NOT_CLOSED";
type Traces = { real: PanelTrace; owned: PanelTrace };
type Case = Known & Traces & { name: Engine };
/** Three ways to answer from traces: the browser's own clock, the owned clock, and the first backed by the second. */
const METHODS: Record<string, (t: Traces, judged?: Judge, cap?: number) => Verdict[]> = {
  real: (t, j = rules, cap) => j.judge(t.real, cap),
  owned: (t, j = rules, cap) => j.judge(t.owned, cap),
  both: (t, j = rules, cap) => j.combine(t.real, t.owned, cap),
};
let failures = 0;
const fail = (...what: unknown[]) => {
  failures++;
  console.log("  FAIL", ...what);
};
const knownServer = () =>
  serve(path => {
    const [, how, ms] = path.split("/");
    if (how === "wait") return Bun.sleep(Number(ms)).then(() => new Response("ok"));
    return how && ms ? page(knownPage(how, ms)) : undefined;
  });

async function known() {
  const server = knownServer();
  const cases = (
    await Promise.all(
      engines.map(async name => {
        const browser = await launch(name),
          seconds: Record<string, number> = {};
        const timed = async <R>(what: string, workers: number, run: (k: Known, url: string) => Promise<R>) => {
          const start = performance.now();
          const got = await pool(KNOWN, workers, k => run(k, `${server.url}${k.how}/${k.ms}`));
          seconds[what] = Math.round((performance.now() - start) / 1000);
          return got;
        };
        const id = (k: Known) => `${name} ${k.how} ${k.ms}`;
        // Four busy pages were too many for Firefox.
        const workers = name === "firefox" ? 3 : 5;
        const real = await timed("real", workers, (k, url) => tracePanel(browser, url, id(k), [800, 600], "real"));
        const owned = await timed("owned", workers, (k, url) => tracePanel(browser, url, id(k), [800, 600], "owned"));
        const clips = await pool(CLIPS, 2, async c => {
          const p = await browser.newPage();
          await p.setContent(c.html);
          const got = await measureClipping(p, "#m");
          await p.close();
          return got;
        });
        await browser.close();
        const spare = Array.from({ length: 3 }, () => new KikuOracleEngine({ browser: name }));
        const current = await timed("current", spare.length, async (_, url) => {
          const engine = spare.pop()!;
          try {
            return await currentAnswer(engine, url);
          } finally {
            spare.push(engine);
          }
        });
        await Promise.all(spare.map(e => e.close()));

        const rows = KNOWN.map((k, i) => ({ ...k, name, real: real[i]!, owned: owned[i]! }));
        const table: Record<string, object> = {};
        const add = (what: string, answers: string[], strict: boolean) => {
          const bad: string[] = [];
          let right = 0,
            unknown = 0;
          answers.forEach((a, i) => {
            const k = KNOWN[i]!;
            if (a === k.want) right++;
            else if (a.startsWith("unknown")) unknown++;
            else bad.push(`${k.how} ${k.ms}: expected [${k.want}] got [${a}]`);
          });
          table[what] = { right, wrong: bad.length, unknown, seconds: seconds[what] ?? "" };
          for (const b of bad) strict ? fail(name, what, b) : console.log("  wrong", name, what, b);
        };
        for (const m of Object.keys(METHODS))
          add(
            m,
            rows.map(r => answer(METHODS[m]!(r))),
            true,
          );
        add("current", current, false);
        // An "unknown" for the wrong reason is luck, so the owned clock must name the right one.
        for (const r of rows) {
          const got = answer(judge(r.owned));
          if (r.owned.unknown === null && r.want !== got && got !== `unknown ${r.reason}`)
            fail(name, "owned", r.how, r.ms, `expected unknown ${r.reason} got ${got}`);
          if (r.owned.unknown) fail(name, "owned", r.how, r.ms, r.owned.unknown);
        }
        CLIPS.forEach((c, i) => {
          const got = clips[i]!.status === "unknown" ? null : clips[i]!.lostPx;
          if (got !== c.lost) fail(name, "clipping", c.name, `expected ${c.lost} got ${got}`);
        });
        console.log(name, `${KNOWN.length} pages and ${CLIPS.length} clips`);
        console.table(table);
        return rows as Case[];
      }),
    )
  ).flat();
  server.stop(true);
  if (process.env.TRACES) writeFileSync(process.env.TRACES, JSON.stringify(cases));
  deadlines(cases);
  laws(cases);
  await mutants(cases);
}

// The owned clock imitates the browser, so it can be wrong. Break it on purpose and count the wrong answers that get through.
async function faults() {
  const broken: [string, string, string][] = [
    ["cancelled frames still run", "    running.delete(id);\n  };", "  };"],
    ["blocked time not noticed", "return ms >= 50 ? ms : 0;", "return 0;"],
    ["timers 20% late", "Math.max(0, Number(ms) || 0), fn", "Math.max(0, Number(ms) || 0) * 1.2, fn"],
    ["animations 20% fast", "+ dt * (a.playbackRate || 0)", "+ dt * 1.2 * (a.playbackRate || 0)"],
    ["CSS animations left to real time", "for (const a of document.getAnimations()) {", "for (const a of []) {"],
  ];
  const server = knownServer(),
    name = engines[0]!,
    browser = await launch(name);
  const record = (clock: Clock, source?: string) =>
    pool(KNOWN, 5, k => tracePanel(browser, `${server.url}${k.how}/${k.ms}`, k.how, [800, 600], clock, { source }));
  const real = await record("real");
  const table: Record<string, object> = {};
  for (const [what, from, to] of broken) {
    if (!CLOCK.includes(from)) throw new Error(`Fault no longer applies: ${what}`);
    const owned = await record("owned", CLOCK.replace(from, to));
    const wrong = (method: string) =>
      KNOWN.filter((k, i) => {
        const got = answer(METHODS[method]!({ real: real[i]!, owned: owned[i]! }));
        if (got === k.want || got.startsWith("unknown")) return false;
        if (method === "both") fail(what, k.how, k.ms, `expected [${k.want}] got [${got}]`);
        return true;
      }).length;
    table[what] = { "wrong with the owned clock alone": wrong("owned"), "wrong with both": wrong("both") };
  }
  await browser.close();
  server.stop(true);
  console.log(name, `${KNOWN.length} pages per broken clock`);
  console.table(table);
}

async function currentAnswer(engine: KikuOracleEngine, url: string) {
  const report = await engine.verify({ url, targetSelector: "#o", viewports: ["800x600"], timeoutBudgetMs: 8000 });
  const codes = CODES.filter(c => report.violations.some(v => v.code === c)).join();
  return report.partial ? `unknown ${report.partialReasons?.join()}` : codes;
}

// One recording answers any deadline, so ask it 100 of them.
function deadlines(cases: Case[]) {
  const table: Record<string, object> = {};
  for (const [method, ask] of Object.entries(METHODS)) {
    let right = 0,
      wrong = 0,
      undecided = 0;
    const start = performance.now();
    for (let cap = 251; cap <= 449; cap += 2)
      for (const k of cases.filter(k => k.how in FADES)) {
        const v = ask(k, rules, cap).find(x => x.code === LATE)!;
        if (v.state === "unknown") undecided++;
        else if ((v.state === "violated") === k.ms > cap) right++;
        else wrong++;
      }
    table[method] = { right, wrong, undecided, ms: +(performance.now() - start).toFixed(1) };
  }
  console.log("100 deadlines replayed");
  console.table(table);
}

function laws(cases: Case[]) {
  const frozen = (x: any): any => (x && typeof x === "object" && Object.values(x).forEach(frozen), Object.freeze(x));
  for (const k of cases)
    for (const [method, ask] of Object.entries(METHODS)) {
      const t = frozen(structuredClone({ real: k.real, owned: k.owned }));
      if (JSON.stringify(ask(t)) !== JSON.stringify(ask(t))) fail("law 1", method, k.how);
    }
  // Law 2: a deadline beyond what the recorder watched has no answer.
  for (const k of cases.filter(k => k.how === "never"))
    for (const t of [k.real, k.owned]) {
      const v = judge(t, 1000).find(x => x.code === LATE)!;
      if (v.reason !== "stopped-watching") fail("law 2", k.name, t.clock, v);
    }
  // Law 3: taking evidence away may lose an answer. It must never change one.
  const less: Record<string, (t: PanelTrace) => PanelTrace> = {
    "no keys": t => ({ ...t, backward: [], forward: [] }),
    "no pictures": t => ({ ...t, paint: { status: "none", samples: [] } }),
    "stopped early": t => ({ ...t, escape: t.escape.slice(0, 1), watchedMs: 0 }),
    failed: t => ({ ...t, unknown: "test" }),
  };
  let compared = 0;
  for (const k of cases)
    for (const t of [k.real, k.owned])
      for (const [what, take] of Object.entries(less)) {
        const before = judge(t);
        for (const v of judge(take(t))) {
          const was = before.find(x => x.code === v.code);
          compared++;
          if (v.state !== "unknown" && was && was.state !== "unknown" && was.state !== v.state)
            fail("law 3", what, k.name, k.how, k.ms, t.clock, `${v.code} ${was.state} -> ${v.state}`);
        }
      }
  console.log("laws 1 to 3 checked", { traces: cases.length * 2, weakened: compared });
}

// A replay that cannot fail proves nothing, so replay broken judges too.
async function mutants(cases: Case[]) {
  const source = readFileSync(join(import.meta.dir, "judge.ts"), "utf8");
  const edits: [string, string, string][] = [
    ["deadline 200", "CAP = 350): Verdict[] {\n  const codes", "CAP = 200): Verdict[] {\n  const codes"],
    ["deadline 1000", "CAP = 350): Verdict[] {\n  const codes", "CAP = 1000): Verdict[] {\n  const codes"],
    ["feedback not required", "if (to <= GRACE) return true;", "return true;"],
    ["network ignored", 'tr.clock === "owned" && tr.requests', "false"],
    ["blocked time ignored", "f.t + f.later", "f.t"],
    ["replaced panel ignored", "f.open === null)", "false)"],
    ["pictures assumed complete", 'status !== "all"', "false"],
    ["initial focus never checked", 'tr.entry !== "inside")', "false)"],
    ["focus trap never checked", 'steps.some(f => f !== "inside")', "false"],
    ["focus return never checked", 'say("FOCUS_NOT_RESTORED", true)', 'say("FOCUS_NOT_RESTORED", false)'],
    [
      "return of the panel ignored",
      "f.open === false ? (closed ?? f) : null",
      "closed ?? (f.open === false ? f : null)",
    ],
    ["focus deadline 1000", "FOCUS_CAP = 500", "FOCUS_CAP = 1000"],
  ];
  // Compare the reasons as well: a verdict that is unknown for another reason is another verdict.
  const same = (j: Judge) => cases.filter(k => answer(j.judge(k.owned)) === answer(judge(k.owned))).length;
  const dir = mkdtempSync(join(tmpdir(), "kiku-judge-"));
  try {
    for (const [name, from, to] of edits) {
      if (!source.includes(from)) throw new Error(`Mutant no longer applies: ${name}`);
      const file = join(dir, `${name.replaceAll(" ", "-")}.ts`);
      writeFileSync(file, source.replace(from, to));
      const n = same(await import(file));
      if (n === cases.length) fail("broken judge not caught:", name);
      else console.log("caught", name, `on ${cases.length - n} of ${cases.length} pages`);
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
}

// Published Headless UI releases on each side of a fix.
async function published() {
  const here = join(ROOT, "fixtures/headlessui"),
    entry = join(here, "comparison.jsx"),
    source = readFileSync(join(here, "app.jsx"), "utf8");
  const pairs = [
    [2172, "ui177", "ui178", "FOCUS_TRAP_ESCAPE"],
    [3704, "ui222", "ui223", "FOCUS_NOT_RESTORED"],
    [3389, "ui227", "ui228", "FOCUS_TRAP_ESCAPE"],
    // These fixes need an action this prototype does not perform, so they only show that it stays silent.
    [1424, "ui161", "ui162", ""],
    [3766, "ui226", "ui227", ""],
    [3768, "ui226", "ui227", ""],
  ] as const;
  const jobs = pairs.flatMap(([id, before, after, code]) => [
    { id, pkg: before as string, want: code as string, changes: !!code },
    { id, pkg: after as string, want: "", changes: !!code },
  ]);
  const js = new Map<string, string>();
  for (const pkg of new Set(jobs.map(j => j.pkg))) {
    const built = await Bun.build({
      entrypoints: [entry],
      files: { [entry]: source.replace("@headlessui/react", pkg) },
      target: "browser",
      minify: true,
      define: { "process.env.NODE_ENV": '"production"' },
    });
    if (!built.success) throw new Error("Run npm ci --prefix fixtures/headlessui --ignore-scripts first");
    js.set(pkg, await built.outputs[0]!.text());
  }
  const shell =
    '<!doctype html><html lang="en"><title>t</title><style>body{margin:0}button{min-height:44px;min-width:80px}</style><div id="root"></div><script type="module" src="/app.js"></script></html>';
  const servers = new Map(
    [...js].map(([pkg, code]) => [
      pkg,
      serve(path =>
        path === "/app.js" ? new Response(code, { headers: { "content-type": "text/javascript" } }) : page(shell),
      ),
    ]),
  );
  await Promise.all(
    engines.map(async name => {
      const browser = await launch(name);
      const got = await pool(jobs, 2, async j => {
        const url = `${servers.get(j.pkg)!.url}${j.id}`,
          record = (clock: Clock) => tracePanel(browser, url, `${j.id} ${j.pkg}`, [800, 600], clock);
        return { real: await record("real"), owned: await record("owned") };
      });
      await browser.close();
      for (const [method, ask] of Object.entries(METHODS)) {
        const bad = jobs.filter((j, i) => answer(ask(got[i]!)) !== j.want);
        const score = (some: typeof jobs) => `${some.filter(j => !bad.includes(j)).length}/${some.length}`;
        console.log(name, method, {
          "releases that differ": score(jobs.filter(j => j.changes)),
          "releases that must stay silent": score(jobs.filter(j => !j.changes)),
        });
        for (const j of bad) {
          const got_ = answer(ask(got[jobs.indexOf(j)]!)),
            line = `${j.id} ${j.pkg}: expected [${j.want}] got [${got_}]`;
          got_.startsWith("unknown") ? console.log("  undecided", line) : fail(name, method, line);
        }
      }
    }),
  );
  for (const s of servers.values()) s.stop(true);
}

// Every page the ancestor-clipping and exit-motion tests verify, with the current engine's findings as labels.
async function labelled() {
  const dir = mkdtempSync(join(tmpdir(), "kiku-labels-"));
  const read = async (test: string) => {
    const out = join(dir, test.replaceAll("/", "-") + ".jsonl");
    const run = Bun.spawn(
      ["bun", "--no-env-file", "test", "--preload", join(import.meta.dir, "harvest.ts"), "-t", "chromium", test],
      { cwd: ROOT, env: { ...process.env, HARVEST_OUT: out }, stdout: "ignore", stderr: "ignore" },
    );
    if (await run.exited) throw new Error(`${test} failed, so its labels cannot be used`);
    const rows = readFileSync(out, "utf8")
      .trim()
      .split("\n")
      .map(l => JSON.parse(l))
      .filter(r => r.html && r.engine === "chromium" && !r.partial);
    return [...new Map(rows.map(r => [r.id + r.options.targetSelector + r.options.viewports?.[0], r])).values()];
  };
  const size = (r: any) => (r.options.viewports?.[0] ?? "1280x800").split("x").map(Number) as [number, number];
  const browser = await launch("chromium");
  try {
    const [exits, clips] = await Promise.all(
      ["tests/motion-exit-oracle.test.ts", "tests/ancestor-clipping.test.ts"].map(read),
    );
    const motion = exits!.filter(r => r.widgets > 0),
      clipping = clips!.filter(r => r.options.targetSelector);
    console.log("pages collected from the tests", { exits: motion.length, clipping: clipping.length });
    const rows = [...motion, ...clipping];
    const server = serve(path => {
      const r = rows[Number(path.slice(1))];
      return r && path !== "/" ? page(r.html) : undefined;
    });
    const url = (i: number) => `${server.url}${i}`;
    const timed = async <T>(run: () => Promise<T>) => {
      const start = performance.now();
      return [await run(), +((performance.now() - start) / 1000).toFixed(1)] as const;
    };
    const record = (clock: Clock) => () => pool(motion, 6, (r, i) => tracePanel(browser, url(i), r.id, size(r), clock));
    const [real, realSeconds] = await timed(record("real"));
    const open = motion.flatMap((_, i) => (judge(real[i]!).some(v => v.state === "unknown") ? [i] : []));
    // What the owned clock adds in practice: only the pages that real time left open.
    const [, backupSeconds] = await timed(() =>
      pool(open, 6, i => tracePanel(browser, url(i), motion[i]!.id, size(motion[i]), "owned")),
    );
    const [owned, ownedSeconds] = await timed(record("owned"));
    const again = await record("owned")();
    const spare = Array.from({ length: 6 }, () => new KikuOracleEngine({ browser: "chromium" }));
    await Promise.all(spare.map(e => e.ensureBrowser()));
    const [, currentSeconds] = await timed(async () => {
      let next = 0;
      await Promise.all(
        spare.map(async e => {
          for (let i; (i = next++) < motion.length; ) {
            const { targetSelector, viewports } = motion[i]!.options;
            await e.verify({ url: url(i), targetSelector, viewports, timeoutBudgetMs: 8000 });
          }
        }),
      );
    });
    await Promise.all(spare.map(e => e.close()));

    const traces = motion.map((_, i) => ({ real: real[i]!, owned: owned[i]! }));
    const seconds = {
      real: realSeconds,
      owned: ownedSeconds,
      both: +(realSeconds + backupSeconds).toFixed(1),
    };
    for (const [method, ask] of Object.entries(METHODS)) {
      const differ: string[] = [],
        undecided: string[] = [];
      motion.forEach((r, i) => {
        const want = CODES.filter(c => r.violations.some((v: any) => v.code === c)).join(),
          got = answer(ask(traces[i]!));
        if (got.startsWith("unknown")) undecided.push(`${r.id} current=[${want}] ${got}`);
        else if (got !== want) differ.push(`${r.id} current=[${want}] trace=[${got}]`);
      });
      console.log(
        "exit motion",
        method,
        {
          pages: motion.length,
          agree: motion.length - differ.length - undecided.length,
          differ: differ.length,
          undecided: undecided.length,
          seconds: seconds[method as Clock],
        },
        differ,
        undecided,
      );
    }
    console.log("the current engine on the same pages", { seconds: currentSeconds, checks: "all of its checks" });
    const json = (x: unknown) => JSON.stringify(x);
    console.log("owned clock recorded twice", {
      pages: owned.length,
      "same trace": owned.filter((t, i) => json(t) === json(again[i])).length,
      "same verdicts": owned.filter((t, i) => json(judge(t)) === json(judge(again[i]!))).length,
    });
    // A rule change reads the saved traces from disk and judges them again.
    const saved = join(dir, "traces.json");
    writeFileSync(saved, JSON.stringify(traces));
    const start = performance.now();
    const loaded = JSON.parse(readFileSync(saved, "utf8")) as Traces[];
    for (const t of loaded) rules.combine(t.real, t.owned);
    console.log("saved traces read and judged again", {
      ms: +(performance.now() - start).toFixed(2),
      bytes: readFileSync(saved).length,
    });

    const pixels = await pool(clipping, 5, async (r, i) => {
      const [width, height] = size(r),
        ctx = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce" });
      try {
        const p = await ctx.newPage();
        await p.goto(`${server.url}${motion.length + i}`);
        const at = await p.evaluate((s: string) => {
          const e = document.querySelector(s)!;
          e.scrollIntoView({ block: "nearest", behavior: "instant" });
          const b = e.getBoundingClientRect();
          return [b.x + b.width / 2, b.y + b.height / 2] as const;
        }, r.options.targetSelector);
        await p.mouse.click(at[0], at[1]);
        const panel = await p.evaluate((s: string) => {
          const o = document.querySelector(s)!,
            id = o.getAttribute("aria-controls") ?? o.getAttribute("popovertarget") ?? o.getAttribute("commandfor");
          const el = id ? document.getElementById(id) : o.closest("details");
          return el && el.getBoundingClientRect().height ? (el.id ? `#${CSS.escape(el.id)}` : "details") : null;
        }, r.options.targetSelector);
        const ev = panel ? await measureClipping(p, panel) : null;
        return !ev || ev.status === "unknown" ? null : ev.lostPx;
      } catch {
        return null;
      } finally {
        await ctx.close();
      }
    });
    const clipDiffer = clipping.flatMap((r, i) => {
      const old = r.violations.find((v: any) => v.code === "ANCESTOR_CLIPPING"),
        px = pixels[i];
      return px != null && !!old !== px > 2
        ? [`${r.id} current=${old?.measured.clippedByPx ?? 0}px painted=${px}px`]
        : [];
    });
    const clipUnknown = pixels.filter(p => p == null).length;
    console.log(
      "ancestor clipping",
      {
        pages: clipping.length,
        agree: clipping.length - clipDiffer.length - clipUnknown,
        differ: clipDiffer.length,
        unknown: clipUnknown,
      },
      clipDiffer,
    );
    server.stop(true);
  } finally {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// Static size of the hand-written paint model, and what the oracle's fixes were about.
function baseline() {
  const sf = ts.createSourceFile("probe.js", BROWSER_PROBE_SCRIPT, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const PAINT =
    /clip|paint|shadow|overflow|polygon|raster|opaci|radius|radii|corner|backdrop|filter|gradient|pixel|scanline|ink|blur|coverage|occlu|visibleTo|transform|matrix|quad|inset|outline|border|easing|keyframe/i;
  const line = (at: number) => sf.getLineAndCharacterOfPosition(at).line;
  let functions = 0,
    lines = 0;
  const walk = (n: ts.Node, inside: boolean): void => {
    const fn = ts.isFunctionDeclaration(n)
      ? n.name?.text
      : ts.isVariableDeclaration(n) &&
          n.initializer &&
          (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer)) &&
          ts.isIdentifier(n.name)
        ? n.name.text
        : undefined;
    if (fn && !inside && PAINT.test(fn)) {
      functions++;
      lines += line(n.end) - line(n.getStart()) + 1;
      inside = true;
    }
    ts.forEachChild(n, c => walk(c, inside));
  };
  walk(sf, false);
  console.log("in-page probe", {
    lines: sf.getLineStarts().length,
    paintModelFunctions: functions,
    paintModelLines: lines,
  });

  const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: ROOT }).stdout.toString();
  const RULES: Record<string, RegExp> = {
    time: /\bEscape\b.*\b(deadlines?|cap|settle|delivery|grace|observation|timeline|screenshots|checks|motion|exits?|handlers|timing)\b|\b[23]\d0ms\b|\bdeadlines?\b|\bwarm\w*|\bsettles?\b|\blate\b|\bdelayed\b|\btimers?\b|\bstall\w*|\bpoll\w*|\bstartup\b|\bbudget\b|\bvisit time\b|\basync\b|\bpersistent background\b|\bloading tabs\b|\bready\b|\breadiness\b|\bwindow before\b|\banimation frame\b|\bfocus races?\b|\brequire a full\b/i,
    isolation:
      /\bisolat|\brestor|session|cookie|\bleaks?\b|logout|\bstorage\b|\breload|navigat|speculative|\breplay|\broute\b|worker|redirect|parallel|serialize|foreground|bringToFront|\brecover|new document|optional (button|dialog)|\bdocument a\b|unmarked buttons|left the page|source page|actual page/i,
    paint:
      /clip|shadow|\bpaint|pseudo|opacity|display:contents|overflow|polygon|transform|contrast|gradient|easing|no-op|linear\(|backdrop|\binset\b|scroll shift|\bSVG\b|scanline|cutoff|rotat|subpixel|cascade layer|anonymous @layer|child-shift|box dims|raster|LayoutUnit|focus indicators|child shape|\bink\b|glyph|card|badge|\bcovers?\b|outline|radii|line-box|baseline, Canvas|text rect|visible text|border|discrete transitions|scan steps|pointer-events|stationary|heading (evidence|runs|checks)|negative delay|remaining delay|text-transform|surface/i,
  };
  const other =
    /^\w+\((harness|cli|contract|audit|security|playground|review|tests|types|site|importer|static-check|release)\)/;
  const fixes = new Set(
    git("log", "--format=%H", "HEAD", "--", "src/browser-probe.ts", "src/oracle.ts")
      .trim()
      .split("\n")
      .flatMap(h => {
        const body = git("show", "-s", "--format=%B", h).split("\n"),
          squashed = body.flatMap(l => (/^\* (fix|perf|revert)[(:]/.test(l) ? [l.slice(2).trim()] : []));
        return squashed.length ? squashed : /^(fix|perf|revert)[(:]/.test(body[0]!) ? [body[0]!.trim()] : [];
      })
      .filter(l => !other.test(l)),
  );
  // One title can match two causes, so report how far the split moves when the order changes.
  for (const order of [
    ["time", "isolation", "paint"],
    ["isolation", "time", "paint"],
    ["paint", "time", "isolation"],
    ["paint", "isolation", "time"],
  ]) {
    const count: Record<string, number> = { paint: 0, time: 0, isolation: 0, other: 0 };
    for (const f of fixes) count[order.find(k => RULES[k]!.test(f)) ?? "other"]!++;
    console.log("fix titles, first match wins in", order.join(" > "), { total: fixes.size, ...count });
  }
}

const modes: Record<string, () => unknown> = { baseline, known, faults, published, labelled };
if (!mode || !modes[mode] || engines.some(e => !(e in ENGINES)))
  throw new Error(`Usage: run.ts ${Object.keys(modes).join(" | ")} [engine...]`);
await modes[mode]();
if (failures) console.log(`${failures} failed`);
process.exit(failures ? 1 : 0);
