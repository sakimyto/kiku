import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyzeNativeReadiness, emitContractCss, transformSource } from "../src/compiler.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { formatStaticSarif } from "../src/formatters.ts";
import { runStaticCheck } from "../src/static-check.ts";

const contract = await parseContractBoundary({});
const dirs: string[] = [];
function project(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "kiku-r3-"));
  dirs.push(dir);
  for (const [file, source] of Object.entries(files)) {
    const path = join(dir, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, source);
  }
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function extract(cwd: string, spec: string) {
  return transformSource(`import { base } from "${spec}";\nconst view = <div className={base}/>;`,
    join(cwd, "app", "view.tsx"), contract, { cwd, discoverClassHelpers: true });
}

test("nearest config inherits paths relative to their declaration and tries substitutes in order", () => {
  const cwd = project({
    "tsconfig.json": "{}",
    "app/tsconfig.json": '{"extends":"../config/base.json"}',
    "config/base.json": JSON.stringify({ compilerOptions: { paths: {
      "~/*": ["./missing/*", "../shared/*"], "@/*": ["../shared/*"], "pkg/*": ["../node_modules/*"],
    } } }),
    "shared/button.tsx": 'export const base = "p-4"',
    "shared/card/index.mts": 'export const base = "mt-2"',
    "node_modules/vendor/index.mjs": 'export const base = "mb-9"',
  });
  for (const [spec, utility] of [["~/button.js", "p-4"], ["@/card", "mt-2"]] as const) {
    const result = extract(cwd, spec);
    expect(result.unresolved ?? []).toEqual([]);
    expect(result.usedUtilities).toContain(utility);
  }
  for (const [spec, reason] of [["pkg/vendor", "external-import"], ["pkg/missing", "unfollowed-import"]] as const) {
    const result = extract(cwd, spec);
    expect(result.unresolved?.map(issue => issue.reason)).toEqual([reason]);
    expect(result.usedUtilities).not.toContain("mb-9");
  }
});

test("baseUrl follows project modules and malformed configs leave imports unresolved", () => {
  const cwd = project({
    "app/tsconfig.json": '{"compilerOptions":{"baseUrl":"../lib"}}',
    "lib/theme.jsx": 'export const base = "mt-1"',
  });
  expect(extract(cwd, "theme").usedUtilities).toContain("mt-1");
  for (const invalid of ["{", '{"references":[null]}']) {
    writeFileSync(join(cwd, "app", "tsconfig.json"), invalid);
    expect(extract(cwd, "~/theme").unresolved?.[0]?.reason).toBe("unfollowed-import");
  }
});

test("all four background clip utilities have native CSS and complete readiness", () => {
  const clips = { border: "border-box", padding: "padding-box", content: "content-box", text: "text" };
  const utilities = Object.keys(clips).map(key => "bg-clip-" + key);
  expect(analyzeNativeReadiness(utilities, contract).complete).toBe(true);
  const { css } = emitContractCss(contract, { backend: "kiku-native", nativeParity: true, usedUtilities: utilities });
  for (const [key, value] of Object.entries(clips)) {
    expect(css).toMatch(new RegExp(`\\.bg-clip-${key}\\s*\\{\\s*background-clip: ${value};`));
  }
});

test("dynamic lookup import preserves CRLF and source hints use forward slashes", () => {
  const result = transformSource("const view = <div className={kiku(role)}/>;\r\n", "src\\view.tsx",
    contract, { devInstrumentation: true });
  expect(result.dynamicLookups).toBe(1);
  expect(result.code).toStartWith('import { __kikuLookup } from "@sakimyto/kiku/ui";\r\n');
  expect(result.code).not.toMatch(/(?<!\r)\n/);
  expect(result.code).toContain('data-kiku-src="src/view.tsx:1"');
});

test("tsconfig paths resolve .cjs specifiers to .cts modules and return configFiles", () => {
  const cwd = project({
    "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "#/*": ["./src/*"] } } }),
    "src/colors.cts": 'export const base = "mt-16";',
    "src/view.tsx": 'import { base } from "#/colors.cjs"; export const V = () => <div className={base} />;',
  });
  const res = transformSource(
    'import { base } from "#/colors.cjs"; export const V = () => <div className={base} />;',
    join(cwd, "src/view.tsx"),
    contract,
    { cwd, discoverClassHelpers: true },
  );
  expect(res.usedUtilities).toContain("mt-16");
  expect(res.unresolved ?? []).toHaveLength(0);
  expect(res.configFiles).toContain(join(cwd, "tsconfig.json"));
});

test("SARIF encodes relative, absolute and UNC paths while preserving HTTP URLs", () => {
  const cases = [
    ["src\\a b/#v.tsx", "src/a%20b/%23v.tsx"],
    ["/src/a #.tsx", "file:///src/a%20%23.tsx"],
    ["C:\\src\\a #.tsx", "file:///C:/src/a%20%23.tsx"],
    ["C:/src/a.ts", "file:///C:/src/a.ts"],
    ["\\\\server\\share\\a #.tsx", "file://server/share/a%20%23.tsx"],
    ["https://example.com/a%20b#c", "https://example.com/a%20b#c"],
  ] as const;
  for (const [file, expected] of cases) {
    const sarif = formatStaticSarif({ ...runStaticCheck({ contract, files: [] }), diagnostics: [
      { file, line: 1, col: 1, code: "STATIC_CLIP_RISK", severity: "warn", message: "example" },
    ] });
    expect(JSON.parse(sarif).runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri).toBe(expected);
  }
});

test("CLI prints the audit hint only when the unresolved report was not requested", () => {
  const cwd = project({ "page.tsx": 'const view = <div className={unknown()}/>;' });
  const args = [process.execPath, join(import.meta.dir, "../src/cli.ts"), "compile", "page.tsx", "--backend", "kiku-native"];
  const audit = Bun.spawnSync([...args, "--audit", "--strict"], { cwd });
  expect(audit.exitCode).toBe(1);
  expect(JSON.parse(audit.stdout.toString()).nativeReadiness.unresolved[0].reason).toBe("opaque-call");
  expect(audit.stderr.toString()).toContain("Native class extraction is incomplete at 1 location(s).");
  expect(audit.stderr.toString()).not.toContain("Run compile --backend kiku-native --audit");
  const normal = Bun.spawnSync([...args, "--out", "style.css"], { cwd });
  expect(normal.exitCode).toBe(0);
  expect(normal.stderr.toString()).toContain("Run compile --backend kiku-native --audit");
});
