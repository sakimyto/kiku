// The generated KIKU_ELEMENTS_RUNTIME_SCRIPT literal (src/elements-runtime-script.ts) against its generator.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { KIKU_ELEMENTS_RUNTIME_SCRIPT } from "../src/elements.ts";
import { buildElementsRuntimeScript, eraseTypesAndComments, generatedFileFor, syntaxShape } from "../scripts/gen-elements-script.ts";

const ROOT = join(import.meta.dir, "..");
const source = readFileSync(join(ROOT, "src/elements.ts"), "utf8");

describe("generated elements runtime script", () => {
  test("the committed file equals a regeneration from src/elements.ts", () => {
    expect(readFileSync(join(ROOT, "src/elements-runtime-script.ts"), "utf8")).toBe(generatedFileFor(source));
  });

  test("the exported string equals the generated script (escaping round-trips)", () => {
    expect(KIKU_ELEMENTS_RUNTIME_SCRIPT).toBe(buildElementsRuntimeScript(source));
  });

  test("a change to kikuElementsBootstrap makes the committed file stale (mutant)", () => {
    const mutant = source.replace('e.key === "End" && this.items.length > 0', 'e.key === "PageDown" && this.items.length > 0');
    expect(mutant).not.toBe(source);
    expect(generatedFileFor(mutant)).not.toBe(generatedFileFor(source));
  });

  test("the script keeps the source layout and drops only types and comments", () => {
    expect(KIKU_ELEMENTS_RUNTIME_SCRIPT).toContain('      } else if (e.key === "Tab") trapTab(e, pn);');
    expect(KIKU_ELEMENTS_RUNTIME_SCRIPT).not.toMatch(/\/\/|\/\*|: HTMLElement|<HTMLElement>|\bprivate\b|\bprotected\b|\babstract\b/);
  });

  test("the declaration emit types the export as string, not as the script text", () => {
    const dts = ts.transpileDeclaration(readFileSync(join(ROOT, "src/elements-runtime-script.ts"), "utf8"), { fileName: "elements-runtime-script.ts" }).outputText;
    expect(dts).toContain("export declare const KIKU_ELEMENTS_RUNTIME_SCRIPT: string;");
    expect(dts.length).toBeLessThan(1000);
  });

  test("escaping: backslash, backtick and ${ survive the template literal", () => {
    const src = 'export const KIKU_ELEMENT_TAGS = ["kiku-dialog"] as const;\nfunction kikuElementsBootstrap(a: string) { return `${a}\\\\` + "`" + "${x}"; }\n';
    const script = buildElementsRuntimeScript(src);
    const file = generatedFileFor(src);
    const lit = file.slice(file.indexOf("/* js */ `") + "/* js */ ".length, file.lastIndexOf(";"));
    expect(new Function(`return ${lit};`)()).toBe(script);
  });

  test("erasure keeps the syntax tree of TypeScript's own emit", () => {
    const ts = "function f(a: number, b?: string): number { const x = (a as number)!; return g<string>(x, b ?? ''); }";
    expect(syntaxShape(eraseTypesAndComments(ts))).toBe(syntaxShape("function f(a, b) { const x = a; return g(x, b ?? ''); }"));
  });

  test("unsupported type syntax inside the bootstrap is rejected, not passed through", () => {
    const src = 'export const KIKU_ELEMENT_TAGS = ["kiku-dialog"] as const;\nfunction kikuElementsBootstrap() { interface X { a: 1 } return 1; }\n';
    expect(() => buildElementsRuntimeScript(src)).toThrow(/unsupported TypeScript syntax/);
  });
});
