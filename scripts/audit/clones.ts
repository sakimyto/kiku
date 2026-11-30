// How much of the tree is exact duplication that a refactor could remove without touching behavior?
// usage: bun run scripts/audit/clones.ts <dir> [--window 40] [--top 15]
//
// Slides a window over each file's token stream (identifiers and literals kept verbatim, so only exact
// copies match) and reports the share of tokens that sit inside a window seen more than once. This is an
// upper bound on what mechanical de-duplication can delete: the first copy of each clone has to stay.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";

const dir = resolve(process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "src");
const num = (name: string, def: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? Number(process.argv[i + 1]) : def;
};
const WINDOW = num("window", 40);
const TOP = num("top", 15);

function tsFiles(d: string): string[] {
  return readdirSync(d)
    .flatMap((name) => {
      const full = join(d, name);
      if (statSync(full).isDirectory()) return tsFiles(full);
      return /\.tsx?$/.test(name) ? [full] : [];
    })
    .sort();
}

type Tok = { text: string; line: number };
function tokensOf(path: string): Tok[] {
  const text = readFileSync(path, "utf8");
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const out: Tok[] = [];
  const visit = (node: ts.Node) => {
    if (node.kind === ts.SyntaxKind.EndOfFileToken || ts.isJSDoc(node)) return;
    const children = node.getChildren(sf);
    if (children.length === 0) {
      out.push({ text: node.getText(sf), line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });
      return;
    }
    for (const child of children) visit(child);
  };
  visit(sf);
  return out;
}

const files = tsFiles(dir).map((path) => ({ path: path.slice(dir.length + 1), toks: tokensOf(path) }));
const seen = new Map<string, { file: number; at: number }[]>();
files.forEach((f, fi) => {
  for (let i = 0; i + WINDOW <= f.toks.length; i++) {
    const key = f.toks.slice(i, i + WINDOW).map((t) => t.text).join("\u0001");
    const list = seen.get(key);
    if (list) list.push({ file: fi, at: i });
    else seen.set(key, [{ file: fi, at: i }]);
  }
});

const covered = files.map((f) => new Uint8Array(f.toks.length));
const removable = files.map((f) => new Uint8Array(f.toks.length));
const pairs = new Map<string, number>();
for (const hits of seen.values()) {
  if (hits.length < 2) continue;
  hits.forEach((h, n) => {
    covered[h.file]!.fill(1, h.at, h.at + WINDOW);
    if (n > 0) removable[h.file]!.fill(1, h.at, h.at + WINDOW);
  });
  const names = [...new Set(hits.map((h) => files[h.file]!.path))].sort();
  const label = names.length === 1 ? `${names[0]} (within file)` : names.join(" + ");
  pairs.set(label, (pairs.get(label) ?? 0) + 1);
}

const sum = (xs: Uint8Array[]) => xs.reduce((n, a) => n + a.reduce((m, v) => m + v, 0), 0);
const total = files.reduce((n, f) => n + f.toks.length, 0);
const share = (n: number) => `${((100 * n) / total).toFixed(1)}%`;
console.log(
  JSON.stringify(
    {
      dir,
      window: WINDOW,
      tokens: total,
      tokensInsideAnyClone: sum(covered),
      shareInsideAnyClone: share(sum(covered)),
      tokensRemovableAtMost: sum(removable),
      shareRemovableAtMost: share(sum(removable)),
      topCloneGroups: [...pairs.entries()].sort((a, b) => b[1] - a[1]).slice(0, TOP).map(([where, windows]) => ({ where, windows })),
    },
    null,
    2,
  ),
);
