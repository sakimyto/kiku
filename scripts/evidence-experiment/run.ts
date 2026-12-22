// SPDX-License-Identifier: MIT
// usage: bun scripts/evidence-experiment/run.ts baseline | known [engine...] | published [engine...] | labelled
// Reruns the measurements in docs/target-architecture.md. Nothing here ships in the package.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, firefox, webkit, type Browser } from "playwright-core";
import ts from "typescript";
import { BROWSER_PROBE_SCRIPT } from "../../src/browser-probe.ts";
import { measureClipping } from "./clip.ts";
import { judge } from "./judge.ts";
import { tracePanel, type PanelTrace } from "./trace.ts";

const ROOT = join(import.meta.dir, "../..");
const ENGINES = { chromium, firefox, webkit };
type Engine = keyof typeof ENGINES;
const [mode, ...rest] = process.argv.slice(2);
const engines = (rest.length ? rest : ["chromium", "firefox", "webkit"]) as Engine[];
const launch = (name: Engine): Promise<Browser> =>
  ENGINES[name].launch({ args: name === "chromium" ? ["--disable-gpu"] : [] });
const answer = (tr: PanelTrace, check = judge) => {
  const verdicts = check(tr);
  return verdicts.some(v => v.state === "unknown") ? "unknown" : violated(tr, check);
};
const violated = (tr: PanelTrace, check = judge) =>
  check(tr)
    .filter(v => v.state === "violated")
    .map(v => v.code)
    .join();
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

// Panels whose behavior is written in the page, so the right answer needs no oracle.
const LATE = "ESCAPE_NOT_CLOSED";
const FADES: Record<string, string> = {
  transitionend: "m.addEventListener('transitionend',shut,{once:true});m.style.opacity='0'",
  animationend: "m.addEventListener('animationend',shut,{once:true});m.classList.add('bye')",
  onfinish: "m.animate([{opacity:1},{opacity:0}],D).onfinish=shut",
  finished: "m.animate([{opacity:1},{opacity:0}],D).finished.then(shut)",
  timer: "m.style.opacity='0';setTimeout(shut,D)",
  // Closes early but blocks the page for 100 ms, so nobody can see the close before D.
  stall: "m.style.opacity='0';setTimeout(()=>{shut();const e=performance.now()+100;while(performance.now()<e);},D-100)",
};
const OTHERS: Record<string, string> = {
  silent: "setTimeout(shut,D)",
  lost: "m.style.opacity='0';setTimeout(()=>{m.hidden=true},D)",
  leak: "shut()",
  trap: "shut()",
  stay: "shut()",
  // Both spend real time where the owned clock cannot see it, so the only right answer is "unknown".
  burn: "const t=()=>new Event('x').timeStamp,s=t();while(t()-s<D);shut()",
  network: "m.style.opacity='0.5';fetch('/wait/'+D).then(shut)",
};
const KNOWN = [
  ...Object.keys(FADES).flatMap(how => [200, 320, 345, 356, 400].map(ms => ({ how, ms, want: ms > 350 ? LATE : "" }))),
  { how: "silent", ms: 200, want: LATE },
  { how: "lost", ms: 200, want: "FOCUS_NOT_RESTORED" },
  { how: "leak", ms: 0, want: "FOCUS_TRAP_ESCAPE" },
  { how: "trap", ms: 0, want: "" },
  { how: "stay", ms: 0, want: "FOCUS_NOT_MOVED_IN" },
  { how: "burn", ms: 600, want: "unknown" },
  { how: "network", ms: 200, want: "unknown" },
];
const knownPage = (how: string, ms: string) => {
  const modal = ["leak", "trap", "stay"].includes(how);
  return `<!doctype html><html lang="en"><title>t</title><style>body{margin:0;font:16px sans-serif}button{min-width:80px;min-height:44px}
#m{position:absolute;top:60px;left:8px;width:200px;background:#fff;border:1px solid #111;padding:8px;transition:opacity ${ms}ms linear}#m[hidden]{display:none}@keyframes bye{to{opacity:0}}.bye{animation:bye ${ms}ms linear forwards}</style>
<button id="o" aria-haspopup="${modal ? "dialog" : "menu"}" aria-controls="m">Open</button><div id="m" ${modal ? 'role="dialog" aria-modal="true"' : 'role="menu"'} hidden><button${modal ? "" : ' role="menuitem"'}>One</button></div><button>After</button>
<script>const D=${ms},o=document.getElementById('o'),m=document.getElementById('m'),shut=()=>{m.hidden=true;o.focus()};o.onclick=()=>{m.hidden=false;${how === "stay" ? "" : "m.firstChild.focus()"}};
${how === "stay" ? "o" : "m"}.onkeydown=e=>{if(e.key==='Escape'){${FADES[how] ?? OTHERS[how]}}${how === "trap" ? "if(e.key==='Tab')e.preventDefault()" : ""}}</script></html>`;
};

async function known() {
  const server = serve(path => {
    const [, how, ms] = path.split("/");
    if (how === "wait") return Bun.sleep(Number(ms)).then(() => new Response("ok"));
    return how && ms ? page(knownPage(how, ms)) : undefined;
  });
  const all: { trace: PanelTrace; how: string; ms: number; want: string }[] = [];
  for (const name of engines) {
    const browser = await launch(name);
    const got = await pool(KNOWN, 2, async k => ({
      ...k,
      trace: await tracePanel(browser, `${server.url}${k.how}/${k.ms}`, `${name} ${k.how} ${k.ms}`, [800, 600]),
    }));
    await browser.close();
    all.push(...got);
    const unknown = got.filter(k => answer(k.trace) === "unknown" && k.want !== "unknown").length;
    const wrong = got.filter(k => ![k.want, "unknown"].includes(answer(k.trace)));
    console.log(name, { pages: got.length, right: got.length - unknown - wrong.length, wrong: wrong.length, unknown });
    for (const k of wrong) console.log(" ", k.how, k.ms, `expected [${k.want}] got [${answer(k.trace)}]`);
  }
  server.stop(true);

  const fades = all.filter(k => k.how in FADES);
  let right = 0,
    wrong = 0,
    undecided = 0;
  const start = performance.now();
  for (let cap = 251; cap <= 449; cap += 2)
    for (const k of fades) {
      const v = judge(k.trace, cap).find(x => x.code === LATE)!;
      if (v.state === "unknown") undecided++;
      else if ((v.state === "violated") === k.ms > cap) right++;
      else wrong++;
    }
  const ms = +(performance.now() - start).toFixed(1);
  console.log("replayed 100 deadlines", { verdicts: right + wrong + undecided, right, wrong, undecided, ms });
  await mutants(all);
}

// A replay that cannot fail proves nothing, so replay broken judges too.
async function mutants(cases: { trace: PanelTrace; want: string }[]) {
  const source = readFileSync(join(import.meta.dir, "judge.ts"), "utf8");
  const edits: [string, string, string][] = [
    ["deadline 200", "CAP = 350", "CAP = 200"],
    ["deadline 1000", "CAP = 350", "CAP = 1000"],
    ["feedback not required", "closed.t > GRACE && !visible", "false"],
    ["network ignored", "tr.requests && closed?.t !== 0", "false"],
    ["blocked time ignored", "closed.t + tr.blockedMs > CAP", "false"],
    ["initial focus never checked", 'tr.entry !== "inside")', "false)"],
    ["focus trap never checked", 'steps.some(f => f !== "inside")', "false"],
    ["focus return never checked", '!tr.escape.some(f => f.focus === "trigger")', "false"],
  ];
  const agree = (check: typeof judge) => cases.filter(c => answer(c.trace, check) === c.want).length;
  const base = agree(judge),
    dir = mkdtempSync(join(tmpdir(), "kiku-judge-"));
  try {
    for (const [name, from, to] of edits) {
      if (!source.includes(from)) throw new Error(`Mutant no longer applies: ${name}`);
      const file = join(dir, `${name.replaceAll(" ", "-")}.ts`);
      writeFileSync(file, source.replace(from, to));
      const n = agree((await import(file)).judge);
      console.log(n < base ? "caught" : "MISSED", name, `${n}/${cases.length} (unbroken ${base})`);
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
    [1424, "ui161", "ui162", ""],
    [3766, "ui226", "ui227", ""],
    [3768, "ui226", "ui227", ""],
  ] as const;
  const jobs = pairs.flatMap(([id, before, after, code]) => [
    { id, pkg: before as string, want: code as string },
    { id, pkg: after as string, want: "" },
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
  for (const name of engines) {
    const browser = await launch(name);
    const got = await pool(jobs, 3, j =>
      tracePanel(browser, `${servers.get(j.pkg)!.url}${j.id}`, `${j.id} ${j.pkg}`, [800, 600]),
    );
    await browser.close();
    const bad = jobs.flatMap((j, i) => (answer(got[i]!) === j.want ? [] : [`${j.id} ${j.pkg}: ${answer(got[i]!)}`]));
    console.log(name, `${jobs.length - bad.length}/${jobs.length}`, bad.join("; "));
  }
  for (const s of servers.values()) s.stop(true);
}

// Every page the ancestor-clipping and exit-motion tests verify, with the current engine's findings as labels.
async function labelled() {
  const dir = mkdtempSync(join(tmpdir(), "kiku-labels-"));
  const read = async (test: string) => {
    const out = join(dir, "pages.jsonl");
    rmSync(out, { force: true });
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
    const motion = (await read("tests/motion-exit-oracle.test.ts")).filter(r => r.widgets > 0);
    const clipping = (await read("tests/ancestor-clipping.test.ts")).filter(r => r.options.targetSelector);
    const rows = [...motion, ...clipping];
    const server = serve(path => {
      const r = rows[Number(path.slice(1))];
      return r && path !== "/" ? page(r.html) : undefined;
    });
    const codes = ["FOCUS_NOT_MOVED_IN", "FOCUS_TRAP_ESCAPE", "ESCAPE_NOT_CLOSED", "FOCUS_NOT_RESTORED"];
    const start = performance.now();
    const traces = await pool(motion, 6, (r, i) => tracePanel(browser, `${server.url}${i}`, r.id, size(r)));
    const seconds = Math.round((performance.now() - start) / 1000);
    const again = await pool(motion, 6, (r, i) => tracePanel(browser, `${server.url}${i}`, r.id, size(r)));
    const changed = traces.flatMap((t, i) =>
      JSON.stringify(t) === JSON.stringify(again[i])
        ? []
        : [`${t.page} ${JSON.stringify(t)} -> ${JSON.stringify(again[i])}`],
    );
    console.log("recorded twice", { pages: traces.length, identical: traces.length - changed.length }, changed);
    const differ: string[] = [],
      undecided: string[] = [];
    motion.forEach((r, i) => {
      const want = codes.filter(c => r.violations.some((v: any) => v.code === c)).join(),
        verdicts = judge(traces[i]!),
        got = answer(traces[i]!);
      if (got === "unknown")
        undecided.push(`${r.id} current=[${want}] ${verdicts.find(v => v.state === "unknown")!.reason}`);
      else if (got !== want) differ.push(`${r.id} current=[${want}] trace=[${got}]`);
    });
    const unknown = undecided.length;
    console.log(
      "exit motion",
      {
        pages: motion.length,
        agree: motion.length - differ.length - unknown,
        differ: differ.length,
        unknown,
        seconds,
      },
      differ,
      "undecided",
      undecided,
    );
    const t = performance.now();
    for (const tr of traces) judge(tr);
    console.log("one replay of those traces", +(performance.now() - t).toFixed(3), "ms");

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
process.exit(0);
