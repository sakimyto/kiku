// SPDX-License-Identifier: MIT
// usage: bun scripts/evidence-experiment/run.ts baseline | known [engine...] | published [engine...] | labelled
// Reruns the measurements in docs/target-architecture.md. Nothing here ships in the package.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, firefox, webkit, type Browser } from "playwright-core";
import ts from "typescript";
import { BROWSER_PROBE_SCRIPT } from "../../src/browser-probe.ts";
import { KikuOracleEngine } from "../../src/oracle.ts";
import { measureClipping } from "./clip.ts";
import { judge, type Verdict } from "./judge.ts";
import { CLIPS, FADES, KNOWN, knownPage, type Known } from "./pages.ts";
import { tracePanel, type Clock, type PanelTrace } from "./trace.ts";

const ROOT = join(import.meta.dir, "../..");
const ENGINES = { chromium, firefox, webkit };
type Engine = keyof typeof ENGINES;
const [mode, ...rest] = process.argv.slice(2);
const engines = (rest.length ? rest : ["chromium", "firefox", "webkit"]) as Engine[];
const launch = (name: Engine): Promise<Browser> =>
  ENGINES[name].launch({ args: name === "chromium" ? ["--disable-gpu"] : [] });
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
const CLOCKS = ["real", "owned"] as const;
type Traces = Record<Clock, PanelTrace>;
type Case = Known & { name: Engine; traces: Traces };
let failures = 0;
const fail = (...what: unknown[]) => {
  failures++;
  console.log("  FAIL", ...what);
};

/** Checks every rule by itself, so one open rule cannot hide a wrong answer in another. */
function grade(verdicts: Verdict[], want: string, allowed: readonly string[] = []) {
  const wrong: string[] = [];
  let open = false;
  for (const code of CODES) {
    const bad = want.split(",").includes(code),
      v = verdicts.find(x => x.code === code);
    if (v?.state === "unknown") {
      open = true;
      if (!allowed.includes(v.reason!)) wrong.push(`${code} unknown ${v.reason}`);
    } else if (bad !== (v?.state === "violated") && !(code === "FOCUS_NOT_RESTORED" && !v && open))
      wrong.push(`${code} ${v?.state ?? "missing"}`);
  }
  return { wrong, open };
}

async function known() {
  const server = serve(path => {
    const [, how, ms] = path.split("/");
    if (how === "wait") return Bun.sleep(Number(ms)).then(() => new Response("ok"));
    return how && ms ? page(knownPage(how, ms)) : undefined;
  });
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
        const one = (clock: Clock) => (k: Known, url: string) =>
          tracePanel(browser, url, `${name} ${k.how} ${k.ms}`, [800, 600], clock);
        // Four busy pages were too many for Firefox.
        const workers = name === "firefox" ? 3 : 5;
        const real = await timed("real", workers, one("real"));
        // Chromium streams every frame, so there a missed picture is not a reason to leave a rule open.
        const allowed = (k: Known) => k.real?.filter(r => name !== "chromium" || r !== "paint-undersampled");
        // A crowded computer can leave a rule open. Look again with nothing else running. A wrong answer gets no second look.
        for (const [i, k] of KNOWN.entries())
          for (let look = 0; look < 2; look++) {
            const { wrong } = grade(judge(real[i]!), k.want, allowed(k));
            if (!wrong.length || !wrong.every(w => w.includes(" unknown "))) break;
            console.log("  recorded again", name, k.how, k.ms, wrong.join(", "));
            real[i] = await one("real")(k, `${server.url}${k.how}/${k.ms}`);
          }
        const owned = await timed("owned", workers, one("owned"));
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

        const table: Record<string, object> = {};
        const add = (what: string, strict: boolean, check: (k: Known, i: number) => ReturnType<typeof grade>) => {
          const count = { right: 0, wrong: 0, unknown: 0 };
          KNOWN.forEach((k, i) => {
            const { wrong, open } = check(k, i);
            count[wrong.length ? "wrong" : open ? "unknown" : "right"]++;
            if (wrong.length) (strict ? fail : console.log)("  wrong", name, what, k.how, k.ms, wrong.join(", "));
          });
          table[what] = { ...count, seconds: seconds[what] };
        };
        // Only the browser's own clock gives verdicts in this design, so only its errors fail the run.
        add("real", true, (k, i) => grade(judge(real[i]!), k.want, allowed(k)));
        add("owned", false, (k, i) => grade(judge(owned[i]!), k.want, k.owned));
        add("current", false, (k, i) => {
          const { codes, partial } = current[i]!;
          return { wrong: partial || codes === k.want ? [] : [`[${codes}] instead of [${k.want}]`], open: partial };
        });
        CLIPS.forEach((c, i) => {
          const got = clips[i]!.status === "unknown" ? null : clips[i]!.lostPx;
          if (got !== c.lost) fail(name, "clipping", c.name, `expected ${c.lost} got ${got}`);
        });
        console.log(name, `${KNOWN.length} pages and ${CLIPS.length} clips`);
        console.table(table);
        return KNOWN.map((k, i) => ({ ...k, name, traces: { real: real[i]!, owned: owned[i]! } })) as Case[];
      }),
    )
  ).flat();
  server.stop(true);
  if (process.env.TRACES) writeFileSync(process.env.TRACES, JSON.stringify(cases));
  deadlines(cases);
  laws(cases);
  await mutants(cases);
}

async function currentAnswer(engine: KikuOracleEngine, url: string) {
  const report = await engine.verify({ url, targetSelector: "#o", viewports: ["800x600"], timeoutBudgetMs: 8000 });
  const codes = CODES.filter(c => report.violations.some(v => v.code === c)).join();
  return { codes, partial: !!report.partial };
}

// One recording answers any deadline, so ask it 100 of them.
function deadlines(cases: Case[]) {
  const table: Record<string, object> = {};
  for (const clock of CLOCKS) {
    let right = 0,
      wrong = 0,
      undecided = 0;
    const start = performance.now();
    for (let cap = 251; cap <= 449; cap += 2)
      for (const k of cases.filter(k => k.how in FADES)) {
        const v = judge(k.traces[clock], cap).find(x => x.code === LATE)!;
        if (v.state === "unknown") undecided++;
        else if ((v.state === "violated") === k.ms > cap) right++;
        else wrong++;
      }
    table[clock] = { right, wrong, undecided, ms: +(performance.now() - start).toFixed(1) };
    if (wrong && clock === "real") fail("deadlines", clock, wrong);
  }
  console.log("100 deadlines replayed");
  console.table(table);
}

// Law 3: taking evidence away may lose an answer. It must never give another one.
const WEAKER: Record<string, (t: PanelTrace) => PanelTrace> = {
  "no keys": t => ({ ...t, backward: [], forward: [] }),
  "one key": t => ({ ...t, backward: t.backward.slice(0, 1), forward: t.forward.slice(0, 1) }),
  "a glance at the entry": t => ({ ...t, entry: "outside", entryWatchedMs: 50 }),
  "no pictures": t => ({ ...t, end: null, paint: { status: "none", samples: [] } }),
  "stopped at once": t => ({ ...t, escape: t.escape.slice(0, 1), watchedMs: 0 }),
  "stopped after 150 ms": t => ({ ...t, escape: t.escape.filter(f => f.t <= 150), watchedMs: 150 }),
  failed: t => ({ ...t, unknown: "test" }),
};
function weakened(check: typeof judge, t: PanelTrace) {
  const before = check(t);
  return Object.entries(WEAKER).flatMap(([what, take]) =>
    check(take(t)).flatMap(v => {
      const was = before.find(x => x.code === v.code)?.state;
      return v.state !== "unknown" && v.state !== was ? [`${what}: ${v.code} ${was} -> ${v.state}`] : [];
    }),
  );
}

function laws(cases: Case[]) {
  const frozen = (x: any): any => (x && typeof x === "object" && Object.values(x).forEach(frozen), Object.freeze(x));
  const traces = cases.flatMap(k => CLOCKS.map(clock => ({ k, clock, t: k.traces[clock] })));
  for (const { k, clock, t } of traces) {
    const copy = frozen(structuredClone(t));
    if (JSON.stringify(judge(copy)) !== JSON.stringify(judge(copy))) fail("law 1", clock, k.how);
  }
  // Law 2: a deadline beyond what the recorder watched has no answer.
  for (const { k, clock, t } of traces.filter(x => x.k.how === "never")) {
    const v = judge(t, 1000).find(x => x.code === LATE)!;
    if (v.reason !== "stopped-watching") fail("law 2", k.name, clock, v);
  }
  for (const { k, clock, t } of traces)
    for (const what of weakened(judge, t)) fail("law 3", k.name, k.how, k.ms, clock, what);
  console.log("laws 1 to 3 checked", { traces: traces.length, "ways to weaken each": Object.keys(WEAKER).length });
}

// A replay that cannot fail proves nothing, so replay broken judges too. Each must break an expectation written in the pages.
async function mutants(cases: Case[]) {
  const source = readFileSync(join(import.meta.dir, "judge.ts"), "utf8");
  const edits: [string, string, string][] = [
    ["deadline 200", "CAP = 350", "CAP = 200"],
    ["deadline 1000", "CAP = 350", "CAP = 1000"],
    ["feedback not required", "if (to <= GRACE) return true;", "return true;"],
    ["network ignored", 'tr.clock === "owned" && tr.requests', "false"],
    ["blocked time ignored", "f.t + f.later", "f.t"],
    ["uncertainty ignored", "f.t - f.early", "f.t"],
    ["replaced panel ignored", "f.open === null)", "false)"],
    ["screen not asked", "] > 0.5)", "] > 1)"],
    ["pictures assumed complete", 'status !== "all"', "false"],
    ["every Escape verdict open", "const close = (() => {", 'const close = (() => {\n    if (tr) return "bogus";'],
    [
      "return of the panel ignored",
      "f.open === false ? (closed ?? f) : null",
      "closed ?? (f.open === false ? f : null)",
    ],
    [
      "initial focus never checked",
      'say("FOCUS_NOT_MOVED_IN", tr.entry !== "inside")',
      'say("FOCUS_NOT_MOVED_IN", false)',
    ],
    ["a glance at the entry is enough", "tr.entryWatchedMs < SETTLED", "false"],
    ["focus trap never checked", '.some(f => f !== "inside"))', ".some(() => false))"],
    ["one step is enough", "<= tr.focusables", "< 1"],
    ["focus return never checked", "!back(last))", "false)"],
    ["any earlier focus counts", "!back(last))", "!tr.escape.some(back))"],
    ["page settles after 600 ms", "SETTLED = 500", "SETTLED = 600"],
  ];
  const errors = (check: typeof judge) =>
    cases.flatMap(k =>
      CLOCKS.filter(c => grade(check(k.traces[c]), k.want, k[c]).wrong.length || weakened(check, k.traces[c]).length),
    ).length;
  const usual = errors(judge);
  const dir = mkdtempSync(join(tmpdir(), "kiku-judge-"));
  try {
    for (const [name, from, to] of edits) {
      if (!source.includes(from)) throw new Error(`Mutant no longer applies: ${name}`);
      const file = join(dir, `${name.replaceAll(" ", "-")}.ts`);
      writeFileSync(file, source.replace(from, to));
      const n = errors((await import(file)).judge) - usual;
      if (n <= 0) fail("broken judge not caught:", name);
      else console.log("caught", name, `by ${n} of ${cases.length * 2} traces`);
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
      for (const clock of CLOCKS) {
        const graded = jobs.map((j, i) => ({ j, ...grade(judge(got[i]![clock]), j.want, ["paint-undersampled"]) }));
        const score = (changes: boolean) => {
          const some = graded.filter(g => g.j.changes === changes);
          return `${some.filter(g => !g.wrong.length && !g.open).length}/${some.length}`;
        };
        console.log(name, clock, {
          "releases that differ": score(true),
          "releases that must stay silent": score(false),
        });
        for (const g of graded.filter(g => g.wrong.length))
          (clock === "real" ? fail : console.log)("  wrong", name, clock, g.j.id, g.j.pkg, g.wrong.join(", "));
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
    const [owned, ownedSeconds] = await timed(record("owned"));
    const again = await record("real")();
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

    const compare = (clock: Clock, traces: PanelTrace[], seconds: number) => {
      const differ: string[] = [],
        why: Record<string, number> = {};
      motion.forEach((r, i) => {
        const want = CODES.filter(c => r.violations.some((v: any) => v.code === c)).join(),
          verdicts = judge(traces[i]!),
          open = verdicts.filter(v => v.state === "unknown");
        for (const v of open) why[v.reason!] = (why[v.reason!] ?? 0) + 1;
        const { wrong } = grade(
          verdicts,
          want,
          open.map(v => v.reason!),
        );
        if (wrong.length) differ.push(`${r.id} current=[${want}] trace: ${wrong.join(", ")}`);
        else if (!open.length) why.agree = (why.agree ?? 0) + 1;
      });
      console.log("exit motion", clock, { pages: motion.length, differ: differ.length, ...why, seconds }, differ);
    };
    compare("real", real, realSeconds);
    compare("owned", owned, ownedSeconds);
    console.log("the current engine on the same pages", { seconds: currentSeconds, checks: "all of its checks" });
    const json = (x: unknown) => JSON.stringify(x);
    const flipped = motion.filter((_, i) =>
      judge(real[i]!).some(v => {
        const w = judge(again[i]!).find(x => x.code === v.code);
        return w && v.state !== w.state && v.state !== "unknown" && w.state !== "unknown";
      }),
    );
    console.log("own clock of the browser recorded twice", {
      pages: real.length,
      "same verdicts": real.filter((t, i) => json(judge(t)) === json(judge(again[i]!))).length,
      "opposite verdicts": flipped.length,
    });
    if (flipped.length) fail("opposite verdicts", flipped.map(r => r.id).join(", "));
    // A rule change reads the traces that were timed above from disk and judges them again.
    const saved = join(dir, "traces.json");
    writeFileSync(saved, json(real));
    const start = performance.now();
    const loaded = JSON.parse(readFileSync(saved, "utf8")) as PanelTrace[];
    for (const t of loaded) judge(t);
    console.log("those traces read from disk and judged again", {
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

const modes: Record<string, () => unknown> = { baseline, known, published, labelled };
if (!mode || !modes[mode] || engines.some(e => !(e in ENGINES)))
  throw new Error(`Usage: run.ts ${Object.keys(modes).join(" | ")} [engine...]`);
await modes[mode]();
if (failures) console.log(`${failures} failed`);
process.exit(failures ? 1 : 0);
