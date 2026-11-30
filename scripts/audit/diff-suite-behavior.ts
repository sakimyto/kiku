// Behavioural suites: exports that are classes, servers, watchers, plugins or CLI commands. Each case
// drives the export through a fixed interaction and returns the observable trace for comparison.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type Case, type Env, type Suite, type Tree, Rng } from "./diff-core.ts";
import { contractOf, makeProject, projectSnapshot, readTreeText, writeTree } from "./diff-suite-values.ts";
import * as G from "./diff-gen.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const contractPaths = (d: string) => ({ designMdPath: join(d, "DESIGN.md"), themeCssPath: join(d, "theme.css"), contractPath: join(d, "kiku.contract.ts") });

// ---------- LSP ----------
function lspSuite(env: Env): Case[] {
  const r = env.rng.fork();
  const cases: Case[] = [];
  for (let i = 0; i < Math.max(2, Math.round(10 * env.scale)); i++) {
    const docs = [G.tsxFile(r.fork(), { roles: ["button"] }), G.tsxFile(r.fork(), { roles: ["button"] })];
    const edit = G.mutateTsx(r.fork(), docs[0]!);
    const pos = Array.from({ length: 4 }, () => ({ line: r.int(0, 8), character: r.int(0, 40) }));
    cases.push({
      exp: "handleLspMessage", label: "LSP session sequence", input: { docs, edit, pos }, tags: { kind: "sequence" },
      run: async (t, ctx) => {
        const d = makeProject(t, ctx);
        const session = new t.idx.KikuLspSession({ cwd: d, ...contractPaths(d) });
        const uri = (k: number) => pathToFileURL(join(d, `src/Doc${k}.tsx`)).href;
        const msgs: any[] = [
          { jsonrpc: "2.0", id: 1, method: "initialize", params: { rootUri: pathToFileURL(d).href, capabilities: {} } },
          { jsonrpc: "2.0", method: "initialized", params: {} },
          ...docs.map((text, k) => ({ jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri: uri(k), languageId: "typescriptreact", version: 1, text } } })),
          ...pos.map((p, k) => ({ jsonrpc: "2.0", id: 10 + k, method: k % 2 ? "textDocument/hover" : "textDocument/completion", params: { textDocument: { uri: uri(0) }, position: p } })),
          { jsonrpc: "2.0", id: 20, method: "textDocument/codeAction", params: { textDocument: { uri: uri(0) }, range: { start: { line: 0, character: 0 }, end: { line: 99, character: 0 } }, context: { diagnostics: [] } } },
          { jsonrpc: "2.0", id: 21, method: "textDocument/formatting", params: { textDocument: { uri: uri(1) }, options: { tabSize: 2, insertSpaces: true } } },
          { jsonrpc: "2.0", method: "textDocument/didChange", params: { textDocument: { uri: uri(0), version: 2 }, contentChanges: [{ text: edit }] } },
          { jsonrpc: "2.0", method: "textDocument/didSave", params: { textDocument: { uri: pathToFileURL(join(d, "DESIGN.md")).href } } },
          { jsonrpc: "2.0", method: "textDocument/didClose", params: { textDocument: { uri: uri(1) } } },
          { jsonrpc: "2.0", id: 30, method: "kiku/unknown", params: {} },
          { jsonrpc: "2.0", id: 31, method: "shutdown" },
        ];
        const out: unknown[] = [];
        for (const m of msgs) out.push({ method: m.method, replies: await t.idx.handleLspMessage(session, m) });
        return out;
      },
    });
  }
  cases.push({ exp: "KikuLspSession", label: "KikuLspSession contract + diagnose", input: null, run: async (t, ctx) => {
    const d = makeProject(t, ctx);
    const s = new t.idx.KikuLspSession({ cwd: d });
    const c = await s.ensureContract();
    const diag = await s.diagnoseDocument({ uri: pathToFileURL(join(d, "src/Settings.tsx")).href, filePath: join(d, "src/Settings.tsx"), text: readFileSync(join(d, "src/Settings.tsx"), "utf8"), version: 1 });
    s.invalidateContract();
    return { hash: c.contractHash, roles: Object.keys(c.roles), diag, own: Object.getOwnPropertyNames(Object.getPrototypeOf(s)).sort() };
  } });
  // framing
  const payloads = [{ jsonrpc: "2.0", id: 1, result: "ascii" }, { jsonrpc: "2.0", method: "x", params: { text: "日本語 😀 émoji" } }, { jsonrpc: "2.0", id: 2, result: null }];
  cases.push({ exp: "encodeLspMessage", label: "encodeLspMessage", input: payloads, run: (t) => payloads.map((p) => t.idx.encodeLspMessage(p).toString("utf8")) });
  for (const split of [1, 3, 7, 64, 9999]) cases.push({ exp: "createLspStreamParser", label: `createLspStreamParser split ${split}`, input: { split }, run: (t) => {
    const got: unknown[] = [];
    const feed = t.idx.createLspStreamParser((m: unknown) => got.push(m));
    const bytes = Buffer.concat([...payloads.map((p) => t.idx.encodeLspMessage(p)), Buffer.from("Content-Length: 5\r\n\r\nnot{}"), Buffer.from("Content-Type: x\r\nContent-Length: 2\r\n\r\n{}")]);
    for (let i = 0; i < bytes.length; i += split) { try { feed(bytes.subarray(i, i + split)); } catch (e) { got.push(`throws ${(e as Error).message}`); } }
    return got;
  } });
  for (const p of ["/a/b c.tsx", "/日本/x.tsx", "C:\\Users\\me\\a.tsx", "relative/x.tsx", "/a/#hash?.tsx", "/a/%20.tsx"]) cases.push({ exp: "filePathToLspUri", label: "filePathToLspUri", input: p, run: (t) => t.idx.filePathToLspUri(p) });
  return cases;
}

// ---------- MCP (non-browser tools and resources) ----------
function mcpSuite(): Case[] {
  const reqs: unknown[] = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {} } },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { jsonrpc: "2.0", id: 3, method: "resources/list" },
    { jsonrpc: "2.0", id: 4, method: "resources/read", params: { uri: "kiku://contract/compact" } },
    { jsonrpc: "2.0", id: 5, method: "resources/read", params: { uri: "kiku://contract/matrix" } },
    { jsonrpc: "2.0", id: 6, method: "resources/read", params: { uri: "kiku://contract/rules" } },
    { jsonrpc: "2.0", id: 7, method: "resources/read", params: { uri: "kiku://nope" } },
    { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "kiku_inspect_violation", arguments: { code: "COMPUTED_CONTRAST_FAIL" } } },
    { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "kiku_inspect_violation", arguments: { code: "NOPE" } } },
    { jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "kiku_nope", arguments: {} } },
    { jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "kiku_verify", arguments: {} } },
    { jsonrpc: "2.0", id: 12, method: "nope/method" },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 13, method: "ping" },
  ];
  return [false, true].flatMap((withContract) => reqs.map((req): Case => ({
    exp: "handleMcpRequest", label: `handleMcpRequest ${(req as any).method}${withContract ? " +contract" : ""}`, input: { req, withContract },
    run: async (t) => {
      const engine = new t.idx.KikuOracleEngine();
      try { return await t.idx.handleMcpRequest(engine, structuredClone(req), withContract ? await contractOf(t, "fixture") : undefined); }
      finally { await engine.close(); }
    },
  })));
}

// ---------- build plugins ----------
function pluginSuite(env: Env): Case[] {
  const r = env.rng.fork();
  const cases: Case[] = [];
  const srcs = Array.from({ length: Math.max(3, Math.round(12 * env.scale)) }, () => G.tsxFile(r.fork(), { roles: ["button"] }));
  for (const opts of [{}, { backend: "kiku-native", treeShake: true }, { devInstrumentation: true, scope: ".app" }]) {
    cases.push({ exp: "kikuVitePlugin", label: `kikuVitePlugin hooks ${JSON.stringify(opts)}`, input: { opts, srcs }, tags: { kind: "hooks" }, run: async (t, ctx) => {
      const d = makeProject(t, ctx);
      const p = t.idx.kikuVitePlugin({ ...contractPaths(d), ...opts });
      const trace: unknown[] = [p.name, p.enforce];
      p.configResolved({ command: "serve", root: d });
      for (const id of [t.idx.VIRTUAL_CSS_ID, "virtual:kiku.css?inline", "./x.css", t.idx.RESOLVED_VIRTUAL_CSS_ID]) trace.push(["resolveId", id, p.resolveId(id)]);
      for (const [k, src] of srcs.entries()) trace.push(["transform", await p.transform(src, join(d, `src/V${k}.tsx`))]);
      trace.push(["transform-css", await p.transform("a{}", join(d, "x.css"))], ["transform-node_modules", await p.transform(srcs[0]!, join(d, "node_modules/x/y.tsx"))]);
      trace.push(["load", await p.load(t.idx.RESOLVED_VIRTUAL_CSS_ID)], ["load-other", await p.load("x")]);
      const invalidated: unknown[] = [];
      const hot = p.handleHotUpdate({ file: join(d, "DESIGN.md"), server: { moduleGraph: { getModuleById: (id: string) => ({ id }), invalidateModule: (m: unknown) => invalidated.push(m) } } });
      trace.push(["hot", hot, invalidated, p.handleHotUpdate({ file: join(d, "src/V0.tsx") })]);
      writeFileSync(join(d, "DESIGN.md"), readFileSync(join(d, "DESIGN.md"), "utf8").replace("md: 16px", "md: 18px"));
      p.handleHotUpdate({ file: join(d, "DESIGN.md"), server: { moduleGraph: { getModuleById: (id: string) => ({ id }), invalidateModule: () => {} } } });
      trace.push(["load-after-edit", await p.load(t.idx.RESOLVED_VIRTUAL_CSS_ID)]);
      return trace;
    } });
    cases.push({ exp: "kikuEsbuildPlugin", label: `kikuEsbuildPlugin hooks ${JSON.stringify(opts)}`, input: { opts, srcs }, tags: { kind: "hooks" }, run: async (t, ctx) => {
      const d = makeProject(t, ctx);
      writeTree(d, Object.fromEntries(srcs.map((s, k) => [`src/E${k}.tsx`, s])));
      const p = t.idx.kikuEsbuildPlugin({ rootDir: d, ...contractPaths(d), ...opts, dev: Boolean((opts as any).devInstrumentation) });
      const resolvers: [any, Function][] = [], loaders: [any, Function][] = [], starts: Function[] = [], ends: Function[] = [];
      const build = { initialOptions: { absWorkingDir: d }, onResolve: (o: any, cb: Function) => resolvers.push([o, cb]), onLoad: (o: any, cb: Function) => loaders.push([o, cb]), onStart: (cb: Function) => starts.push(cb), onEnd: (cb: Function) => ends.push(cb) };
      await p.setup(build);
      const trace: unknown[] = [p.name, resolvers.map(([o]) => String(o.filter)), loaders.map(([o]) => [String(o.filter), o.namespace])];
      for (const cb of starts) trace.push(["start", await cb()]);
      for (const [o, cb] of resolvers) for (const path of [t.idx.KIKU_ESBUILD_VIRTUAL_CSS_ID, "./E0.tsx"]) if (o.filter.test(path)) trace.push(["resolve", path, await cb({ path, importer: join(d, "src/E0.tsx"), namespace: "file", resolveDir: join(d, "src"), kind: "import-statement" })]);
      for (const [o, cb] of loaders) {
        if (o.namespace && o.namespace !== "file") trace.push(["load-virtual", await cb({ path: t.idx.KIKU_ESBUILD_VIRTUAL_CSS_ID, namespace: o.namespace })]);
        else for (let k = 0; k < srcs.length; k++) { const path = join(d, `src/E${k}.tsx`); if (o.filter.test(path)) trace.push(["load", k, await cb({ path, namespace: "file" })]); }
      }
      for (const cb of ends) trace.push(["end", await cb({ errors: [], warnings: [] })]);
      return trace;
    } });
  }
  for (const input of ["/* app */\n@kiku;\n.custom { color: inherit; }", ".a{}", "@kiku;\n@kiku;"]) for (const opts of [{}, { backend: "kiku-native", minify: true, treeShake: true }]) {
    cases.push({ exp: "processCssWithKiku", label: "processCssWithKiku", input: { input, opts }, run: async (t, ctx) => { const d = makeProject(t, ctx); return t.idx.processCssWithKiku(input, { rootDir: d, content: ["src/**/*.tsx"], ...contractPaths(d), ...opts }); } });
  }
  cases.push({ exp: "kikuPostcssPlugin", label: "kikuPostcssPlugin Once on a fake root", input: null, tags: { kind: "hooks" }, run: async (t, ctx) => {
    const d = makeProject(t, ctx);
    const p = t.idx.kikuPostcssPlugin({ rootDir: d, content: ["src/**/*.tsx"], ...contractPaths(d) });
    const trace: unknown[] = [p.postcssPlugin, p.postcss];
    for (const atRules of [1, 0]) {
      const ops: unknown[] = [];
      const root = { walkAtRules: (name: string, cb: Function) => { for (let k = 0; k < atRules; k++) cb({ name, replaceWith: (x: unknown) => ops.push(["replaceWith", x]) }); }, prepend: (x: unknown) => ops.push(["prepend", x]) };
      await p.Once(root, { postcss: { parse: (css: string) => ({ parsed: css }) } });
      trace.push(ops);
    }
    return trace;
  } });
  for (const cfg of [undefined, { reactStrictMode: true }, { webpack: "user" }]) {
    cases.push({ exp: "withKiku", label: `withKiku ${JSON.stringify(cfg)}`, input: cfg ?? null, tags: { kind: "hooks" }, run: async (t, ctx) => {
      const d = makeProject(t, ctx);
      const userCalls: unknown[] = [];
      const input = cfg?.webpack ? { webpack: (c: any, x: unknown) => { userCalls.push(x); return { ...c, user: true }; } } : cfg;
      const out = t.idx.withKiku(input, { rootDir: d, ...contractPaths(d), outCssPath: join(d, "app/kiku.css") });
      const taps: Record<string, Function[]> = {};
      const compiler = { hooks: { beforeCompile: { tapPromise: (_n: string, f: Function) => (taps.beforeCompile ??= []).push(f) }, watchRun: { tapPromise: (_n: string, f: Function) => (taps.watchRun ??= []).push(f) } } };
      const wp = out.webpack({ plugins: [] }, { dev: true });
      for (const pl of wp.plugins) pl.apply(compiler);
      for (const f of taps.beforeCompile ?? []) await f();
      return { keys: Object.keys(out).sort(), wp: { ...wp, plugins: wp.plugins.length }, taps: Object.fromEntries(Object.entries(taps).map(([k, v]) => [k, v.length])), userCalls, files: projectSnapshot(t, d) };
    } });
  }
  for (const opts of [{}, { minify: true, backend: "kiku-native" }, { scope: ".app", outDtsPath: "types/kiku.d.ts" }]) {
    // relative out paths resolve against process.cwd(), not rootDir, so the harness passes them absolute
    cases.push({ exp: "prepareKikuNextAssets", label: `prepareKikuNextAssets ${JSON.stringify(opts)}`, input: opts, tags: { kind: "files" }, run: async (t, ctx) => { const d = makeProject(t, ctx); const o: Record<string, unknown> = { ...opts }; if (typeof o.outDtsPath === "string") o.outDtsPath = join(d, o.outDtsPath); const res = await t.idx.prepareKikuNextAssets({ rootDir: d, ...o }); return { res, files: projectSnapshot(t, d) }; } });
  }
  return cases;
}

// ---------- watcher ----------
function watchSuite(env: Env): Case[] {
  const edits: [string, (s: string) => string][] = [
    ["DESIGN.md", (s) => s.replace("md: 16px", "md: 20px")], // outside the contract hash payload
    ["theme.css", (s) => s.replace("--color-surface-card: #f4f4f5;", "--color-surface-card: #eeeeee;")],
    ["src/Clean.tsx", (s) => s.replace("</", '<span className="p-2 layer-modal" /></')],
  ];
  return [{
    exp: "watchKikuProject", label: "watchKikuProject edit sequence", input: edits.map(([f]) => f), tags: { kind: "watch" }, control: true,
    run: async (t, ctx) => {
      const d = makeProject(t, ctx);
      const builds: any[] = [];
      const w = await t.idx.watchKikuProject({ targetDir: join(d, "src"), cwd: d, ...contractPaths(d), outCssPath: join(d, ".kiku/kiku.css"), outDtsPath: join(d, ".kiku/kiku.d.ts"), debounceMs: 30, onRebuild: (res: any) => builds.push(res) });
      const snaps: unknown[] = [];
      const settle = async (want: number) => { for (let k = 0; k < 150 && builds.length < want; k++) await sleep(40); await sleep(150); };
      await settle(1);
      snaps.push({ built: builds.length > 0, css: readTreeText(join(d, ".kiku")) });
      for (const [f, fn] of edits) {
        const before = builds.length;
        writeFileSync(join(d, f), fn(readFileSync(join(d, f), "utf8")));
        await settle(before + 1);
        snaps.push({ file: f, rebuilt: builds.length > before, out: readTreeText(join(d, ".kiku")) });
      }
      w.stop?.();
      await w.close?.();
      return { snaps, last: builds.at(-1) ? { ...builds.at(-1), durationMs: undefined } : null };
    },
  }];
}

// ---------- theme controller and elements (fake DOM) ----------
function domSuite(): Case[] {
  const cases: Case[] = [];
  const fakeTarget = () => {
    const ops: unknown[] = [];
    const cls = new Set<string>();
    const classList: any = { add: (...x: string[]) => { x.forEach((c) => cls.add(c)); ops.push(["add", ...x]); }, remove: (...x: string[]) => { x.forEach((c) => cls.delete(c)); ops.push(["remove", ...x]); } };
    Object.defineProperty(classList, "length", { get: () => cls.size });
    return { ops, cls, el: { classList, setAttribute: (k: string, v: string) => ops.push(["set", k, v]), removeAttribute: (k: string) => ops.push(["rm", k]), style: {} as Record<string, string> } };
  };
  for (const opts of [{}, { strategy: "data-theme" }, { strategy: "attribute", baseTheme: "dark", themes: ["light", "dark", "dim"] }, { strategy: "media", defaultTheme: "dark", storageKey: "k" }, { strategy: "class", defaultTheme: "system" }]) {
    cases.push({ exp: "createThemeController", label: `createThemeController ${JSON.stringify(opts)}`, input: opts, tags: { kind: "fake-dom" }, run: (t) => {
      const store = new Map<string, string>();
      const g = globalThis as any;
      const saved = { localStorage: g.localStorage, window: g.window };
      g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) };
      const listeners: Function[] = [];
      g.window = { matchMedia: () => ({ matches: true, addEventListener: (_: string, f: Function) => listeners.push(f), removeEventListener: () => {} }), addEventListener: () => {}, removeEventListener: () => {} };
      try {
        const tg = fakeTarget();
        const c = t.idx.createThemeController({ ...opts, target: tg.el });
        const seen: unknown[] = [];
        const unsub = c.subscribe((s: unknown) => seen.push(s));
        const trace: unknown[] = [c.getTheme(), c.getResolvedTheme(), c.getState()];
        for (const m of ["dark", "light", "system", "dim", "bogus"]) { try { trace.push(c.setTheme(m)); } catch (e) { trace.push(`throws ${(e as Error).message}`); } }
        trace.push(c.cycleTheme(), c.cycleTheme(), c.cycleTheme());
        for (const f of listeners) f({ matches: false });
        unsub();
        trace.push(c.setTheme("dark"));
        c.destroy();
        return { trace, seen, ops: tg.ops, cls: [...tg.cls].sort(), style: tg.el.style, store: [...store] };
      } finally { g.localStorage = saved.localStorage; g.window = saved.window; }
    } });
  }
  cases.push({ exp: "createThemeController", label: "createThemeController SSR (no DOM)", input: null, run: (t) => { const c = t.idx.createThemeController(); return [c.getTheme(), c.getResolvedTheme(), c.getState(), c.setTheme("dark"), c.cycleTheme()]; } });
  cases.push({ exp: "defineKikuElements", label: "defineKikuElements SSR", input: null, run: (t) => t.idx.defineKikuElements() });
  cases.push({ exp: "defineKikuElements", label: "defineKikuElements fake registry", input: null, tags: { kind: "fake-dom" }, run: (t) => {
    const g = globalThis as any;
    const saved = g.HTMLElement;
    g.HTMLElement = class {};
    try {
      const defined = new Map<string, any>([["kiku-tabs", class {}]]);
      const reg = { get: (n: string) => defined.get(n), define: (n: string, c: any) => defined.set(n, c) };
      const res = t.idx.defineKikuElements(reg);
      const again = t.idx.defineKikuElements(reg);
      return { res, again, defined: [...defined.keys()].sort(), observed: [...defined].map(([n, c]) => [n, c.observedAttributes ?? null, Object.getOwnPropertyNames(c.prototype ?? {}).sort()]) };
    } finally { g.HTMLElement = saved; }
  } });
  cases.push({ exp: "getPresetContractInput", label: "getPresetContractInput (new-only export)", input: null, run: (t) => (typeof t.idx.getPresetContractInput === "function" ? t.idx.getPresetContractInput() : "<not exported>") });
  return cases;
}

// ---------- CLI subcommands and stdio servers, as subprocesses of each tree ----------
function cli(t: Tree, cwd: string, args: string[], stdin?: string, timeoutMs = 90000) {
  const res = spawnSync(process.execPath, [join(t.root, "src/cli.ts"), ...args], { cwd, input: stdin, encoding: "utf8", timeout: timeoutMs, env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0", CI: "1" } });
  const norm = (s: string) => (s ?? "").split(join(t.root, "src/types.ts")).join("<kiku>/types.ts").replace(/\b\d+(\.\d+)?\s?ms\b/g, "<n>ms").replace(/"(durationMs|waitedMs)": ?[\d.]+/g, '"$1": <n>');
  return { status: res.status, signal: res.signal, stdout: norm(res.stdout), stderr: norm(res.stderr) };
}

function cliSuite(env: Env): Case[] {
  if (env.noCli) return [];
  const commands: string[][] = [
    ["--help"], ["nope-command"], ["palette", "#2563eb"], ["palette", "#2563eb", "--high-contrast"], ["palette", "#dc2626", "--format", "css-vars"], ["palette", "#dc2626", "--format", "figma-variables"], ["palette"],
    ["fmt", "src"], ["fmt", "src", "--check"], ["fmt", "src", "--write"], ["import", "tokens.json", "--from", "dtcg"], ["import", "tokens.json", "--write", "--out-dir", "imported"], ["import", "missing.json"],
    ["bundle", "src", "--tree-shake"], ["context"], ["context", "--format", "claude"], ["doctor", "src"], ["doctor", "src", "--strict"], ["analyze", "src", "--format", "json"], ["analyze", "src", "--format", "pretty", "--max-css-bytes", "100"],
    ["diff", "DESIGN.md", "other/DESIGN.md"], ["diff", "DESIGN.md", "other/DESIGN.md", "--fail-on-breaking"], ["typegen"], ["typegen", "--no-jsx", "--out", "t.d.ts"], ["schema", "--kind", "contract"], ["schema", "--kind", "dtcg"],
    ["export", "--format", "dtcg"], ["export", "--format", "css"], ["export", "--format", "css-vars"], ["export", "--format", "tailwind-v4"], ["export", "--format", "ts"], ["export", "--format", "figma-variables"], ["playground"],
    ["check", "src"], ["check", "src", "--report-html", "report.html"], ["check", "src", "--fix"], ["compile", "src", "--minify", "--tree-shake"], ["compile", "src"], ["lift", "src"], ["lift", "src", "--write"], ["verify"], ["audit", "src"],
  ];
  const cases: Case[] = commands.map((args): Case => ({
    exp: "<cli>", label: `kiku ${args.join(" ")}`, input: args, tags: { kind: "cli" },
    run: (t, ctx) => {
      const d = makeProject(t, ctx, { "tokens.json": G.dtcgJson(new Rng(7)), "other/DESIGN.md": readFileSync(join(t.root, "fixtures/DESIGN.md"), "utf8").replace('ink-muted: "#52525B"', 'ink-muted: "#A1A1AA"'), "src/Fmt.tsx": 'export const F = () => <div className="p-4 flex m-2 items-center\n  gap-2" />;\n' });
      const res = cli(t, d, args);
      // the HTML report prints how long the check took
      const files = Object.fromEntries(Object.entries(projectSnapshot(t, d)).map(([k, v]) => [k, k.endsWith(".html") ? v.replace(/\b\d+(\.\d+)?\s?ms\b/g, "<n>ms") : v]));
      return { ...res, files };
    },
  }));
  for (const dir of [["init"], ["init", "app", "--preset", "editorial", "--ci", "--mcp", "--ai"], ["init", "x", "--preset", "industrial"], ["init", ".", "--brand", "#16a34a", "--high-contrast"]]) {
    cases.push({ exp: "scaffoldProject", label: `kiku ${dir.join(" ")}`, input: dir, tags: { kind: "cli" }, run: (t, ctx) => { const d = ctx.work(); return { ...cli(t, d, dir), files: readTreeText(d) }; } });
  }
  // LSP over stdio
  const enc = (m: unknown) => { const b = Buffer.from(JSON.stringify(m), "utf8"); return `Content-Length: ${b.length}\r\n\r\n${b.toString("utf8")}`; };
  cases.push({ exp: "startLspStdioServer", label: "kiku lsp over stdio", input: null, tags: { kind: "cli" }, run: (t, ctx) => {
    const d = makeProject(t, ctx);
    const uri = pathToFileURL(join(d, "src/Settings.tsx")).href;
    const text = readFileSync(join(d, "src/Settings.tsx"), "utf8");
    const stdin = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { rootUri: pathToFileURL(d).href } }, { jsonrpc: "2.0", method: "initialized", params: {} },
      { jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri, languageId: "typescriptreact", version: 1, text } } },
      { jsonrpc: "2.0", id: 2, method: "textDocument/hover", params: { textDocument: { uri }, position: { line: 5, character: 20 } } },
      { jsonrpc: "2.0", id: 3, method: "textDocument/formatting", params: { textDocument: { uri }, options: {} } },
      { jsonrpc: "2.0", id: 4, method: "shutdown" }, { jsonrpc: "2.0", method: "exit" },
    ].map(enc).join("");
    const res = cli(t, d, ["lsp"], stdin, 60000);
    const frames: unknown[] = [];
    let rest = res.stdout;
    for (let m; (m = /Content-Length: (\d+)\r\n\r\n/.exec(rest)); ) { const start = m.index + m[0].length; const body = Buffer.from(rest.slice(start), "utf8").subarray(0, Number(m[1])).toString("utf8"); frames.push(JSON.parse(body)); rest = rest.slice(start + body.length); }
    return { status: res.status, frames, trailing: rest, stderr: res.stderr };
  } });
  cases.push({ exp: "startMcpStdioServer", label: "kiku mcp over stdio", input: null, tags: { kind: "cli" }, run: (t, ctx) => {
    const d = makeProject(t, ctx);
    const stdin = [{ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, { jsonrpc: "2.0", id: 2, method: "tools/list" }, { jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "kiku://contract/compact" } }, "{not json"].map((m) => (typeof m === "string" ? m : JSON.stringify(m))).join("\n") + "\n";
    const res = spawnSync(process.execPath, ["-e", `process.stdin.on("end",()=>setTimeout(()=>process.exit(0),1500));const m=await import(${JSON.stringify(join(t.root, "src/mcp.ts"))});await m.startMcpStdioServer();`], { cwd: d, input: stdin, encoding: "utf8", timeout: 60000 });
    return { status: res.status, lines: (res.stdout ?? "").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return l; } }), stderr: (res.stderr ?? "").split(t.root).join("<TREE>") };
  } });
  return cases;
}

export const behaviorSuites: Suite[] = [
  (env) => lspSuite(env),
  () => mcpSuite(),
  (env) => pluginSuite(env),
  (env) => watchSuite(env),
  () => domSuite(),
  (env) => cliSuite(env),
];
