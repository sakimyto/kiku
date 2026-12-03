import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeNativeReadiness, emitContractCss, transformSource } from "../src/compiler.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { kikuVitePlugin, RESOLVED_VIRTUAL_CSS_ID } from "../src/vite-plugin.ts";

const contract = await parseContractBoundary({});
async function fixture(run: (cwd: string) => Promise<void> | void) {
  const cwd = mkdtempSync(join(tmpdir(), "kiku-r2-native-"));
  try { await run(cwd); } finally { rmSync(cwd, { recursive: true, force: true }); }
}

function analyze(cwd: string, source: string) {
  const result = transformSource(source, join(cwd, "page.tsx"), contract, { cwd, discoverClassHelpers: true });
  const readiness = analyzeNativeReadiness(result.usedUtilities, contract, result.unresolved, result.acknowledged);
  return { result, readiness };
}

function cli(cwd: string, ...args: string[]) {
  return Bun.spawnSync([process.execPath, join(import.meta.dir, "../src/cli.ts"), "compile", "page.tsx", "--backend", "kiku-native", ...args], { cwd });
}

const imports = [
  ["getClass(size)", 'import { getClass } from "./styles.js"', "styles.ts", 'export function getClass(size) { return size ? "mt-7" : "mt-9" }'],
  ["sizes[size]", 'import { sizes } from "./sizes"', "sizes.mts", 'export const sizes = {small:"mt-7", large:"mt-9"}'],
  ["BASE", 'import { BASE } from "./consts"', "consts/index.ts", 'export const BASE = "mt-7 mt-9"'],
  ["theme.box", 'import theme from "./theme"', "theme.jsx", 'const theme = {box: "mt-7 mt-9", unused: "mt-11"}; export default theme'],
] as const;
for (const [expression, binding, file, body] of imports) {
  test(`CLI and Vite follow ${expression} outside the input file`, () => fixture(async cwd => {
    mkdirSync(join(cwd, "consts"));
    writeFileSync(join(cwd, file), body);
    const source = binding + ";\nconst view = <div className={" + expression + "} />";
    writeFileSync(join(cwd, "page.tsx"), source);
    expect(analyze(cwd, source).readiness.complete).toBe(true);
    const run = cli(cwd, "--strict", "--out", "app.css");
    expect(run.exitCode).toBe(0);
    const plugin = kikuVitePlugin({backend: "kiku-native"});
    plugin.configResolved({ root: cwd, command: "build" });
    const css = await plugin.load(RESOLVED_VIRTUAL_CSS_ID);
    for (const output of [readFileSync(join(cwd, "app.css"), "utf8"), css]) {
      expect(output).toContain(".mt-7");
      expect(output).toContain(".mt-9");
      expect(output).not.toContain(".mt-11");
    }
  }));
}

for (const [setup, expression] of [
  ["", 'Object.assign({}, { sm: "mt-7" }, { lg: "mt-9" })[size]'],
  ['const c=["mt-7"]; c.push("mt-9");', 'c.join(" ")'],
  ['const c=["mt-7"]; c.unshift("mt-9");', 'c.join(" ")'],
  ["", 'useMemo(() => on ? "mt-7" : "mt-9", [on])'],
  ["", 'useCallback(() => on ? "mt-7" : "mt-9", [on])'],
  ["", 'tw`mt-7 mt-9`'],
] as const) {
  test(`extract ${expression} ${setup}`, () => fixture(cwd => {
    const { result, readiness } = analyze(cwd, setup + "const view=<div className={" + expression + "}/>");
    expect(readiness.complete).toBe(true);
    expect(emitContractCss(contract, { backend: "kiku-native", nativeParity: true, usedUtilities: result.usedUtilities }).css).toContain(".mt-9");
  }));
}

for (const [expression, reason, binding] of [
  ['`mt-${n}`', "dynamic-fragment", ""],
  ['"mt-" + n', "dynamic-fragment", ""],
  ['`text-${cond ? "xs" : "lg"}`', "dynamic-fragment", ""],
  ['"mt-X".replace("X", n)', "dynamic-fragment", ""],
  ["buttonVariants()", "external-import", 'import { buttonVariants } from "lib"'],
  ["unknown()", "opaque-call", ""],
  ["getClass()", "unfollowed-import", 'import { getClass } from "./absent"'],
  ["theme.box", "unfollowed-import", 'import theme from "@/theme"'],
] as const) {
  test(`strict audit handles ${expression} as ${reason}`, () => fixture(cwd => {
    const sink = "const view=<div className={" + expression + "}/>";
    for (const [i, line] of [sink, "// kiku-dynamic-ok\n" + sink, sink + " // kiku-dynamic-ok"].entries()) {
      const source = binding + "\n" + line;
      writeFileSync(join(cwd, "page.tsx"), source);
      const run = cli(cwd, "--audit", "--strict");
      expect(run.exitCode).toBe(i ? 0 : 1);
      const report = JSON.parse(run.stdout.toString()).nativeReadiness;
      expect(report.complete).toBe(i > 0);
      expect(report.unresolvedByReason).toEqual(i ? {} : { [reason]: 1 });
      const readiness = analyze(cwd, source).readiness;
      expect(i ? readiness.acknowledged : readiness.unresolved).toEqual([{file: "page.tsx", line: i === 1 ? 3 : 2, reason}]);
    }
  }));
}

test("the thirteen static and caller-supplied patterns stay quiet", () => fixture(cwd => {
  writeFileSync(join(cwd, "lib.ts"), 'export const sizes: Record<string,string> = {lg:"mt-9"}; export const button = cva("mt-9", {})');
  for (const [setup, sink] of [
    ["", '"mt-9"'], ["", 'on ? "mt-9" : "mt-7"'], ["", '`mt-7 ${on ? "mt-9" : ""}`'],
    ["", 'cn("mt-7", on && "mt-9")'], ["", 'clsx({"mt-9": on})'],
    ['const map={lg:"mt-9"};', "map[size]"], ['function local() { return "mt-9" }', "local()"],
    ['const button = cva("mt-9", {});', "button({})"],
    ['import { button } from "./lib";', "button({})"],
    ['import { sizes } from "./lib";', "sizes[size]"],
    ["", "props.className"], ['import styles from "./app.module.css";', "styles.box"],
    ["", '"mt-9" } {...props'],
  ]) {
    const source = setup + "\nfunction View(props) { return <div className={" + sink + "}/> }";
    expect(analyze(cwd, source).readiness.unresolved).toEqual([]);
  }
}));

test("a directive applies only to its location and must be a comment", () => fixture(cwd => {
  const source = [
    'import { base } from "package";',
    'cn(base); // kiku-dynamic-ok',
    'const text = "// kiku-dynamic-ok";',
    'cn(base);',
  ].join("\n");
  const { readiness } = analyze(cwd, source);
  expect(readiness.acknowledged.map(x => x.line)).toEqual([2]);
  expect(readiness.unresolved.map(x => x.line)).toEqual([4]);
}));
