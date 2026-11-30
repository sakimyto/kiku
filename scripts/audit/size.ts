// Formatting-independent size of a TypeScript tree.
// usage: bun run scripts/audit/size.ts <dir> [<dir> ...]   (prints one JSON object per dir)
//
// lines / bytes  : raw, so line packing shows up as a gap against the numbers below
// tokens         : AST leaf tokens (comments and whitespace are not tokens)
// codeChars      : summed token text, so a 10 KB template literal counts as 10 KB, not 1 token
// printedLines   : lines after the TypeScript printer re-emits each file without comments
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

function tsFiles(dir: string): string[] {
  return readdirSync(dir)
    .flatMap((name) => {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) return tsFiles(full);
      return /\.tsx?$/.test(name) ? [full] : [];
    })
    .sort();
}

export function measureFile(path: string) {
  const text = readFileSync(path, "utf8");
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  let tokens = 0;
  let codeChars = 0;
  const visit = (node: ts.Node) => {
    if (node.kind === ts.SyntaxKind.EndOfFileToken || ts.isJSDoc(node)) return;
    const children = node.getChildren(sf);
    if (children.length === 0) {
      tokens++;
      codeChars += node.getEnd() - node.getStart(sf);
      return;
    }
    for (const child of children) visit(child);
  };
  visit(sf);
  const printed = ts.createPrinter({ removeComments: true }).printFile(sf);
  return {
    lines: text.split("\n").length - (text.endsWith("\n") ? 1 : 0),
    bytes: Buffer.byteLength(text),
    tokens,
    codeChars,
    printedLines: printed.split("\n").filter((l) => l.trim() !== "").length,
  };
}

export function measureDir(dir: string) {
  const total = { files: 0, lines: 0, bytes: 0, tokens: 0, codeChars: 0, printedLines: 0 };
  const perFile: Record<string, ReturnType<typeof measureFile>> = {};
  for (const file of tsFiles(dir)) {
    const m = measureFile(file);
    perFile[file.slice(dir.length + 1)] = m;
    total.files++;
    for (const k of ["lines", "bytes", "tokens", "codeChars", "printedLines"] as const) total[k] += m[k];
  }
  return { dir, total, perFile };
}

if (import.meta.main) {
  const dirs = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const verbose = process.argv.includes("--per-file");
  for (const dir of dirs) {
    const { total, perFile } = measureDir(dir);
    console.log(JSON.stringify(verbose ? { dir, total, perFile } : { dir, total }));
  }
}
