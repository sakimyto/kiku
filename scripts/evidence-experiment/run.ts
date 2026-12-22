// SPDX-License-Identifier: MIT
// usage: bun scripts/evidence-experiment/run.ts baseline | known [engine...] | published [engine...] | labelled | misread [engine...]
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
import { CLIPS, FADES, KNOWN, knownPage, MISREAD, MISREAD_CLIP, type Known } from "./pages.ts";
import {
  tracePanel,
  type Copy,
  type Film,
  type Painted,
  type PanelTrace,
  type Picture,
  type Stop,
  type Walk,
} from "./trace.ts";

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
const [ENTRY, TRAP, LATE, LOST] = CODES as [string, string, string, string];
type Case = Known & { name: Engine; trace: PanelTrace };
type Judge = typeof judge;
let failures = 0;
const fail = (...what: unknown[]) => {
  failures++;
  console.log("  FAIL", ...what);
};

/** Checks every rule by itself, so one open rule cannot hide a wrong answer in another. */
function grade(verdicts: Verdict[], want: string, open: Record<string, readonly string[]> = {}) {
  const wrong: string[] = [];
  let undecided = false;
  for (const code of CODES) {
    const bad = want.split(",").includes(code),
      v = verdicts.find(x => x.code === code);
    if (v?.state === "unknown") {
      undecided = true;
      if (!open[code]?.includes(v.reason!)) wrong.push(`${code} unknown ${v.reason}`);
    } else if (bad !== (v?.state === "violated")) {
      // Focus return is asked only once the panel is gone.
      const early = code === LOST && !v && verdicts.find(x => x.code === LATE)?.state === "unknown";
      if (!early) wrong.push(`${code} ${v?.state ?? "missing"}`);
    }
  }
  return { wrong, undecided };
}
/** Firefox and WebKit stream about 25 pictures a second, so there a page may leave more open. */
const openFor = (k: Known, name: Engine) =>
  Object.fromEntries(CODES.map(c => [c, [...(k.open?.[c] ?? []), ...((name !== "chromium" && k.slow?.[c]) || [])]]));

/** How many frames of an open panel arrived as a picture. */
const captured = (traces: PanelTrace[]) => {
  const open = traces.flatMap(t => t.film?.frames.filter(f => f.open) ?? []);
  return `${open.filter(f => f.pictures.length).length} of ${open.length}`;
};

async function known() {
  const server = serve(path => {
    const [, how, ms] = path.split("/");
    if (how === "wait") return Bun.sleep(Number(ms)).then(() => new Response("ok"));
    return how && ms ? page(knownPage(how, ms)) : undefined;
  });
  const measure = async (name: Engine) => {
    const browser = await launch(name);
    const timed = async <R>(workers: number, run: (k: Known, url: string) => Promise<R>) => {
      const start = performance.now();
      const got = await pool(KNOWN, workers, k => run(k, `${server.url}${k.how}/${k.ms}`));
      return [got, Math.round((performance.now() - start) / 1000)] as const;
    };
    const record = (k: Known, url: string) => tracePanel(browser, url, `${name} ${k.how} ${k.ms}`, [800, 600]);
    const [traces, seconds] = await timed(name === "firefox" ? 2 : 5, record);
    console.log(name, "pictures of an open panel", captured(traces));
    // A crowded computer can leave a rule open. Look again with nothing else running. A wrong answer gets no second look.
    for (const [i, k] of KNOWN.entries())
      for (let look = 0; look < 2; look++) {
        const { wrong } = grade(judge(traces[i]!), k.want, openFor(k, name));
        if (!wrong.length || !wrong.every(w => w.includes(" unknown "))) break;
        console.log("  recorded again", name, k.how, k.ms, wrong.join(", "));
        traces[i] = await record(k, `${server.url}${k.how}/${k.ms}`);
      }
    const clips = await pool(CLIPS, 2, async c => {
      const p = await browser.newPage();
      await p.setContent(c.html);
      const got = await measureClipping(p, "#m");
      await p.close();
      return got;
    });
    await browser.close();
    const spare = Array.from({ length: 3 }, () => new KikuOracleEngine({ browser: name }));
    const [current, currentSeconds] = await timed(spare.length, async (_, url) => {
      const engine = spare.pop()!;
      try {
        return await currentAnswer(engine, url);
      } finally {
        spare.push(engine);
      }
    });
    await Promise.all(spare.map(e => e.close()));

    const table: Record<string, object> = {};
    const add = (what: string, time: number, check: (k: Known, i: number) => ReturnType<typeof grade>) => {
      const count = { right: 0, wrong: 0, unknown: 0 };
      KNOWN.forEach((k, i) => {
        const { wrong, undecided } = check(k, i);
        count[wrong.length ? "wrong" : undecided ? "unknown" : "right"]++;
        // Only the new design must be right here. The errors of the current engine are findings.
        if (wrong.length) (what === "trace" ? fail : console.log)("  wrong", name, what, k.how, k.ms, wrong.join(", "));
      });
      table[what] = { ...count, seconds: time };
    };
    add("trace", seconds, (k, i) => grade(judge(traces[i]!), k.want, openFor(k, name)));
    add("current", currentSeconds, (k, i) => {
      const { codes, partial } = current[i]!;
      return {
        wrong: partial || codes === k.want ? [] : [`[${codes}] instead of [${k.want}]`],
        undecided: partial,
      };
    });
    CLIPS.forEach((c, i) => {
      const got = clips[i]!.status === "unknown" ? null : clips[i]!.lostPx;
      if (got !== c.lost) fail(name, "clipping", c.name, `expected ${c.lost} got ${got}`);
    });
    console.log(name, `${KNOWN.length} pages and ${CLIPS.length} clips`);
    console.table(table);
    return KNOWN.map((k, i) => ({ ...k, name, trace: traces[i]! })) as Case[];
  };
  const cases = (await Promise.all(engines.filter(e => e !== "firefox").map(measure))).flat();
  // Firefox is the slowest to record, so nothing else runs beside it.
  if (engines.includes("firefox")) cases.push(...(await measure("firefox")));
  server.stop(true);
  if (process.env.TRACES) writeFileSync(process.env.TRACES, JSON.stringify(cases));
  replay(cases);
  await mutants(cases);
}

async function currentAnswer(engine: KikuOracleEngine, url: string) {
  const report = await engine.verify({ url, targetSelector: "#o", viewports: ["800x600"], timeoutBudgetMs: 8000 });
  const codes = CODES.filter(c => report.violations.some(v => v.code === c)).join();
  return { codes, partial: !!report.partial };
}

type Take = (t: PanelTrace) => PanelTrace;
const film =
  (change: (f: Film) => Partial<Film>): Take =>
  t =>
    t.film ? { ...t, film: { ...t.film, ...change(t.film) } } : t;
const pictures = (which: (f: Painted, all: Film) => boolean, change: (p: Picture) => Picture | null) =>
  film(all => ({
    frames: all.frames.map(f => (which(f, all) ? { ...f, pictures: f.pictures.flatMap(p => change(p) ?? []) } : f)),
  }));
const walks =
  (change: (w: Walk) => Walk): Take =>
  t => ({ ...t, backward: t.backward && change(t.backward), forward: t.forward && change(t.forward) });
const stops = (change: (s: Stop) => Stop) => walks(w => ({ ...w, stops: w.stops.map(change) }));
const blank = (p: Picture) => ({ ...p, gone: 0, there: 0 });
/** When a copy closed for good. */
const closed = (c: Copy) =>
  c.escape.at(-1)!.open ? Infinity : c.escape.find((_, i, all) => all.slice(i).every(f => !f.open))!.t;
const closing = (c: Copy, t: number) => [c.escape[0]!, { ...c.escape.at(-1)!, t, early: 1 }];
const closes = (t: PanelTrace) => closed(t.film!);
const slowly = (t: PanelTrace) => closes(t) > 34;
/** Law 3: the evidence each verdict names. Without any one of them it must not be given. */
const NEEDS: readonly {
  what: string;
  code: string;
  state?: Verdict["state"];
  when?: (t: PanelTrace) => boolean;
  take: Take;
}[] = [
  { what: "a long look at the entry", code: ENTRY, take: t => ({ ...t, entryWatchedMs: 50 }) },
  { what: "a rest after the key", code: TRAP, take: stops(s => ({ ...s, restMs: 17 })) },
  { what: "the way back round", code: TRAP, state: "held", take: stops(s => ({ ...s, moved: "unseen" })) },
  { what: "the panel open in the document", code: TRAP, take: stops(s => ({ ...s, open: false })) },
  { what: "the panel in a picture", code: TRAP, take: walks(w => ({ ...w, end: { gone: 0, there: 0 } })) },
  { what: "both walks", code: TRAP, state: "held", take: t => ({ ...t, forward: null }) },
  ...[LATE, LOST].flatMap(code => [
    { what: "the copy without a stamp", code, take: (t: PanelTrace) => ({ ...t, plain: null }) },
    { what: "the copy with pictures", code, take: (t: PanelTrace) => ({ ...t, film: null }) },
    { what: "the whole watch", code, take: film(() => ({ watchedMs: 400 })) },
    {
      what: "a clear last picture",
      code,
      // A close after the deadline is late whatever comes next.
      when: (t: PanelTrace) => code === LOST || closes(t) < 350 || closes(t) === Infinity,
      take: pictures(f => f.t >= 500, blank),
    },
    {
      what: "a late picture",
      code,
      take: pictures(
        f => f.t >= 500,
        () => null,
      ),
    },
    {
      what: "the same answer from the document in both copies",
      code,
      take: (t: PanelTrace) =>
        closed(t.plain!) < Infinity
          ? { ...t, plain: { ...t.plain!, escape: t.plain!.escape.slice(0, 1) } }
          : {
              ...t,
              plain: {
                ...t.plain!,
                escape: [...t.plain!.escape, { t: 100, early: 1, open: false, focus: "trigger" as const }],
              },
            },
    },
  ]),
  {
    what: "a picture of the panel after the deadline",
    code: LATE,
    state: "violated",
    when: t => closes(t) > 350 && closes(t) < Infinity,
    take: pictures(f => f.t > 350 && !!f.open, blank),
  },
  {
    what: "pictures without the panel once it has closed",
    code: LATE,
    state: "held",
    take: pictures(
      f => f.t < 450,
      p => (p.gone >= 0.9 ? { ...p, gone: 0, there: 1 } : p),
    ),
  },
  ...(["plain", "film"] as const).map(copy => ({
    what: `a close on the same side of the deadline in the ${copy} copy`,
    code: LATE,
    when: (t: PanelTrace) => closes(t) < Infinity,
    take: (t: PanelTrace) => ({
      ...t,
      [copy]: { ...t[copy]!, escape: closing(t[copy]!, closes(t) < 350 ? 400 : 100) },
    }),
  })),
  {
    what: "the same focus in both copies",
    code: LOST,
    take: t => ({
      ...t,
      plain: {
        ...t.plain!,
        escape: t.plain!.escape.map(f => ({ ...f, focus: f.focus === "trigger" ? "chrome" : "trigger" })),
      },
    }),
  },
  {
    what: "every frame",
    code: LATE,
    state: "violated",
    when: t => closes(t) < 350,
    take: pictures(
      (f, all) => f === all.frames.find(x => x.open),
      () => null,
    ),
  },
  {
    what: "a picture of the close in the copy without a stamp",
    code: LATE,
    state: "violated",
    when: t => closes(t) < 350,
    take: t => ({ ...t, plain: { ...t.plain!, others: null } }),
  },
  {
    what: "silence in the copy without a stamp",
    code: LATE,
    state: "violated",
    when: t => closes(t) < 350,
    take: t => ({ ...t, plain: { ...t.plain!, others: 1 } }),
  },
  {
    what: "a change of the panel itself",
    code: LATE,
    state: "held",
    when: slowly,
    take: pictures(
      () => true,
      p => ({ ...p, inPanel: 0 }),
    ),
  },
  { what: "a page at rest", code: LATE, state: "held", when: slowly, take: film(() => ({ still: false })) },
  {
    what: "a change in a frame that the panel outlived",
    code: LATE,
    state: "held",
    when: slowly,
    take: film(f => ({ frames: f.frames.map(x => ({ ...x, stayed: false })) })),
  },
  { what: "an idle copy", code: LATE, state: "held", when: slowly, take: film(() => ({ idle: null })) },
  ...(
    [
      ["an idle copy that looks the same", { alike: false }],
      ["an idle copy at rest", { still: false }],
      ["an idle copy with enough pictures", { blindMs: 1000 }],
    ] as const
  ).map(([what, change]) => ({
    what,
    code: LATE,
    state: "held" as const,
    when: slowly,
    take: film(f => ({ idle: { ...f.idle!, ...change } })),
  })),
];

const CAPS = Array.from({ length: 100 }, (_, i) => 251 + 2 * i);
const decided = (v?: Verdict) => (v && v.state !== "unknown" ? v.state : null);
/** Everything that is wrong with one judge on one page. The real judge must return nothing, and each broken one something. */
function problems(check: Judge, k: Case, count?: Record<"right" | "wrong" | "undecided", number>): string[] {
  const { trace: t } = k,
    now = check(t),
    out = grade(now, k.want, openFor(k, k.name)).wrong,
    state = (verdicts: Verdict[], code: string) => decided(verdicts.find(v => v.code === code));
  if (JSON.stringify(check(t)) !== JSON.stringify(now)) out.push("law 1: two answers for one trace");
  if (k.how === "never" && check(t, 1000).find(v => v.code === LATE)?.reason !== "stopped-watching")
    out.push("law 2: an answer about a time that nobody watched");
  for (const { what, code, state: only, when, take } of NEEDS) {
    const was = state(now, code);
    if (!was || (only && was !== only) || (when && !when(t))) continue;
    if (state(check(take(t)), code)) out.push(`law 3: ${code} ${was} without ${what}`);
  }
  // Law 4: any time inside the interval gives the same verdict. In the film the panel was open until its last such frame.
  for (const part of [0.25, 0.5, 0.75, 1]) {
    const at = (c: Copy, least: number) =>
      c.escape.map(f => ({ ...f, early: 0, t: f.open ? f.t : Math.max(least, f.t - part * f.early) }));
    const least = Math.max(0, ...(t.film?.frames.filter(f => f.stayed).map(f => f.next) ?? []));
    const exact = check({
      ...t,
      plain: t.plain && { ...t.plain, escape: at(t.plain, 0) },
      film: t.film && { ...t.film, escape: at(t.film, least) },
    });
    for (const c of CODES) {
      const [a, b] = [state(now, c), state(exact, c)];
      if (a && b && a !== b) out.push(`law 4: ${c} ${a} becomes ${b} inside the interval`);
    }
  }
  const doubt = Math.max(0, ...[t.plain, t.film].flatMap(c => c?.escape.map(f => f.early) ?? []));
  // One recording answers any deadline. No deadline for closing changes another rule.
  for (const cap of CAPS) {
    const then = check(t, cap),
      v = state(then, LATE);
    for (const c of CODES)
      if (c !== LATE && state(then, c) !== state(now, c)) out.push(`${c} depends on the deadline ${cap}`);
    if (!(k.how in FADES)) continue;
    const right = (v === "violated") === k.ms > cap;
    count && count[!v ? "undecided" : right ? "right" : "wrong"]++;
    if (v && !right) out.push(`deadline ${cap}: ${v}`);
    // Chromium streams every frame, so there only a close near the deadline may stay open. A busy computer widens "near".
    if (!v && k.name === "chromium" && k.how !== "stall" && Math.abs(cap - k.ms) >= 100 + doubt)
      out.push(`deadline ${cap}: open`);
  }
  return out;
}

function replay(cases: Case[]) {
  const table: Record<string, object> = {};
  for (const name of engines) {
    const count = { right: 0, wrong: 0, undecided: 0 };
    for (const k of cases.filter(k => k.name === name))
      for (const what of problems(judge, k, count)) fail(name, k.how, k.ms, what);
    table[name] = count;
  }
  console.log("laws 1 to 4 checked", { traces: cases.length, "kinds of evidence taken away": NEEDS.length });
  console.log("100 deadlines replayed");
  console.table(table);
}

// A replay that cannot fail proves nothing, so replay broken judges too.
async function mutants(cases: Case[]) {
  const source = readFileSync(join(import.meta.dir, "judge.ts"), "utf8");
  const edits: [string, string, string][] = [
    ["deadline 200", "CAP = 350", "CAP = 200"],
    ["deadline 1000", "CAP = 350", "CAP = 1000"],
    ["page settles after 600 ms", "SETTLED = 500", "SETTLED = 600"],
    [
      "every deadline but one open",
      "const g = facts(tr, Math.max(SETTLED, CAP));",
      'if (CAP !== 350) return why("too-close-to-call");\n  const g = facts(tr, Math.max(SETTLED, CAP));',
    ],
    [
      "every Escape verdict open",
      "const g = facts(tr, Math.max(SETTLED, CAP));",
      'if (tr) return why("bogus");\n  const g = facts(tr, Math.max(SETTLED, CAP));',
    ],
    ["feedback not required", "if (to <= GRACE) return held;", "return held;"],
    ["uncertainty ignored", "closed.t - closed.early", "closed.t"],
    ["replaced panel ignored", "f.open === null)", "false)"],
    ["one copy is enough", "from: Math.min(a.from, b.from), to: Math.max(a.to, b.to)", "from: a.from, to: a.to"],
    ["focus in one copy is enough", 'if (at[0]!.last !== at[1]!.last) return why("copies-disagree");', ""],
    ["last picture not asked", "return present(last) ? violated", "return last ? violated"],
    ["last picture not asked about focus", " || !absent(g.last)", ""],
    ["anything counts as the panel", "p.there > 0.5 ||", "!absent(p) ||"],
    ["old pictures are enough", "if (!last || last.t < end)", "if (!last)"],
    ["pictures after the deadline not asked", "late.some(present)", "true"],
    ["panel on the screen after the close ignored", "pictures[shown]!.t > filmTo", "false"],
    [
      "pictures assumed complete",
      "f.open && f.pictures.length && f.pictures.every(same)",
      "f.open !== null && f.pictures.every(same)",
    ],
    ["copy without a stamp not asked", "tr.plain!.others === 0", "true"],
    ["idle copy not compared", "film.idle?.alike && film.idle.still", "film.idle"],
    ["short flashes trusted", "> film.idle.blindMs", "> 0"],
    ["moving page trusted", "film.still && film.idle", "film.idle"],
    ["frame of the close counts as feedback", "f.open && f.stayed", "f.open"],
    ["entry never checked", 'tr.entry === "inside" ? held : violated', "held"],
    ["a glance at the entry is enough", "tr.entryWatchedMs < SETTLED", "false"],
    ["focus trap never checked", "if (walks.some(w => present(w.end) && w.stops.some(left))) return violated;", ""],
    [
      "the browser's own controls count as an escape",
      '(s.focus === "outside" || s.focus === "trigger")',
      's.focus !== "inside" && s.focus !== "unclear"',
    ],
    [
      "focus that never moved counts as lost",
      'if (at.every(a => a.first === "outside" && a.last === "outside")) return null;',
      "",
    ],
    ["a glance after Tab is enough", "s.restMs >= SETTLED && (s.focus", "(s.focus"],
    ["screen not asked during the walk", "present(w.end) && w.stops", "w.stops"],
    ["a change anywhere counts as feedback", "p.inPanel >= MIN_PIXELS", "changed(p) >= MIN_PIXELS"],
    [
      "no way round needed",
      "walks.every(round) ? held",
      'walks.every(w => w.stops.every(s => s.focus === "inside")) ? held',
    ],
    ["focus return never checked", 'at[0]!.last === "trigger" ? held : violated', "held"],
    [
      "lost focus always open",
      'at[0]!.last === "trigger" ? held : violated',
      'at[0]!.last === "trigger" ? held : why("too-close-to-call")',
    ],
  ];
  const count = (check: Judge) => cases.filter(k => problems(check, k).length).length;
  const usual = count(judge),
    dir = mkdtempSync(join(tmpdir(), "kiku-judge-"));
  try {
    for (const [name, from, to] of edits) {
      if (source.split(from).length !== 2) throw new Error(`Mutant no longer applies: ${name}`);
      const file = join(dir, `${name.replaceAll(" ", "-")}.ts`);
      writeFileSync(file, source.replace(from, to));
      const n = count((await import(file)).judge) - usual;
      if (n <= 0) fail("broken judge not caught:", name);
      else console.log("caught", name, `by ${n} of ${cases.length} traces`);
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
        return tracePanel(browser, `${servers.get(j.pkg)!.url}${j.id}`, `${j.id} ${j.pkg}`, [800, 600]);
      });
      await browser.close();
      // Firefox and WebKit miss pictures, and Firefox can stamp one too early.
      const may = { [LATE]: ["paint-undersampled", ...(name === "chromium" ? [] : ["panel-unclear"])] };
      const graded = jobs.map((j, i) => ({ j, ...grade(judge(got[i]!), j.want, may) }));
      const score = (changes: boolean) => {
        const some = graded.filter(g => g.j.changes === changes);
        return `${some.filter(g => !g.wrong.length && !g.undecided).length}/${some.length}`;
      };
      console.log(name, { "releases that differ": score(true), "releases that must stay silent": score(false) });
      for (const g of graded.filter(g => g.wrong.length)) fail("wrong", name, g.j.id, g.j.pkg, g.wrong.join(", "));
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
    const record = () => pool(motion, 6, (r, i) => tracePanel(browser, url(i), r.id, size(r)));
    const [traces, seconds] = await timed(record);
    const again = await record();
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

    const differ: string[] = [],
      open: string[] = [],
      why: Record<string, number> = {};
    motion.forEach((r, i) => {
      const want = CODES.filter(c => r.violations.some((v: any) => v.code === c)).join(),
        verdicts = judge(traces[i]!),
        doubts = verdicts.filter(v => v.state === "unknown");
      const { wrong } = grade(verdicts, want, Object.fromEntries(doubts.map(v => [v.code, [v.reason!]])));
      if (wrong.length) differ.push(`${r.id} current=[${want}] trace: ${wrong.join(", ")}`);
      else if (doubts.length) {
        const reason = [...new Set(doubts.map(v => v.reason))].join("+");
        why[reason] = (why[reason] ?? 0) + 1;
        open.push(`${r.id} ${doubts.map(v => `${v.code} ${v.reason}`).join(", ")}`);
      }
    });
    const count = { agree: motion.length - differ.length - open.length, differ: differ.length, open: open.length };
    console.log("exit motion", { pages: motion.length, ...count, ...why, seconds }, { differ, open });
    console.log("pictures of an open panel", captured(traces));
    console.log("the current engine on the same pages", { seconds: currentSeconds, checks: "all of its checks" });
    const json = (x: unknown) => JSON.stringify(x);
    const flipped = motion.filter((_, i) =>
      judge(traces[i]!).some(v => {
        const w = judge(again[i]!).find(x => x.code === v.code);
        return w && v.state !== w.state && v.state !== "unknown" && w.state !== "unknown";
      }),
    );
    console.log("recorded twice", {
      pages: traces.length,
      "same verdicts": traces.filter((t, i) => json(judge(t)) === json(judge(again[i]!))).length,
      "opposite verdicts": flipped.length,
    });
    if (flipped.length) fail("opposite verdicts", flipped.map(r => r.id).join(", "));
    // A rule change reads the traces that were timed above from disk and judges them again.
    const saved = join(dir, "traces.json");
    writeFileSync(saved, json(traces));
    if (process.env.TRACES) writeFileSync(process.env.TRACES, json(traces));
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

/**
 * Records the pages of the fourth review that the prototype gets wrong, so the document's list can be checked. Some of them
 * depend on timing, so an entry fails only when no engine gives the listed answer any longer.
 */
async function misread() {
  const server = serve(path => {
    const p = path === "/" ? undefined : MISREAD[Number(path.slice(1))];
    return p && page(knownPage(p.how, String(p.ms)).replace("</script>", `;${p.add}</script>`));
  });
  const wrong = new Set<string>();
  const measure = async (name: Engine) => {
    const browser = await launch(name);
    const got = await pool(MISREAD, name === "firefox" ? 1 : 4, async (p, i) =>
      judge(await tracePanel(browser, `${server.url}${i}`, `${name} ${p.name}`, [800, 600])).find(
        v => v.code === p.code,
      ),
    );
    const tab = await browser.newPage();
    await tab.setContent(MISREAD_CLIP.html);
    const clip = await measureClipping(tab, "#m");
    await browser.close();
    for (const [i, p] of MISREAD.entries()) {
      const says = got[i]?.state ?? "";
      console.log(name, p.name, p.code, `says ${got[i]?.reason ?? (says || "nothing")}, truth ${p.truth}`);
      if (says === p.says) wrong.add(p.name);
    }
    console.log(name, "clipped pseudo-element", `says ${clip.lostPx} px lost, truth ${MISREAD_CLIP.lost}`);
    if (clip.lostPx === MISREAD_CLIP.says) wrong.add("clipped pseudo-element");
  };
  await Promise.all(engines.filter(e => e !== "firefox").map(measure));
  if (engines.includes("firefox")) await measure("firefox");
  server.stop(true);
  for (const name of [...MISREAD.map(p => p.name), "clipped pseudo-element"])
    if (!wrong.has(name)) fail(name, "is no longer misread, so correct the list");
}

const modes: Record<string, () => unknown> = { baseline, known, published, labelled, misread };
if (!mode || !modes[mode] || engines.some(e => !(e in ENGINES)))
  throw new Error(`Usage: run.ts ${Object.keys(modes).join(" | ")} [engine...]`);
await modes[mode]();
if (failures) console.log(`${failures} failed`);
process.exit(failures ? 1 : 0);
