import { expect, test } from "bun:test";
import ts from "typescript";
import { BROWSER_PROBE_SCRIPT } from "../src/browser-probe.ts";

// The script is a string, so the compiler does not see a second function that silently replaces the first.
test("the browser probe declares no function twice in one scope", () => {
  const repeated: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isSourceFile(node) || ts.isBlock(node)) {
      const names = node.statements.filter(ts.isFunctionDeclaration).map(declared => declared.name!.text);
      repeated.push(...names.filter((name, index) => names.indexOf(name) !== index));
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("browser-probe.js", BROWSER_PROBE_SCRIPT, ts.ScriptTarget.Latest, true));
  expect(repeated).toEqual([]);
});
