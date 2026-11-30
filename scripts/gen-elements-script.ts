// Generates src/elements-runtime-script.ts, the KIKU_ELEMENTS_RUNTIME_SCRIPT string literal, from the one implementation
// of the custom elements: the function kikuElementsBootstrap in src/elements.ts.
// usage: bun run gen:elements          (writes the file)
//        bun run gen:elements --check  (exit 1 when the committed file is stale)
//
// Inputs: the text of kikuElementsBootstrap and of KIKU_ELEMENT_TAGS in src/elements.ts, and the TypeScript compiler
// installed from bun.lock (typescript@5.9.3), whose transpileModule strips the types. The output does not depend on
// Bun, Node or any bundler, so the literal is the same from source and from dist.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";

const ROOT = resolve(import.meta.dirname, "..");
export const ELEMENTS_SOURCE = join(ROOT, "src", "elements.ts");
export const GENERATED_FILE = join(ROOT, "src", "elements-runtime-script.ts");

/** The runtime script: an IIFE that defines the elements once per window and keeps one id counter for the window. */
export function buildElementsRuntimeScript(elementsSource: string): string {
  const sf = ts.createSourceFile("elements.ts", elementsSource, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  let fn: ts.FunctionDeclaration | undefined;
  let tags: string[] | undefined;
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name?.text === "kikuElementsBootstrap") fn = st;
    if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) {
      if (!ts.isIdentifier(d.name) || d.name.text !== "KIKU_ELEMENT_TAGS" || !d.initializer) continue;
      const arr = ts.isAsExpression(d.initializer) ? d.initializer.expression : d.initializer;
      if (!ts.isArrayLiteralExpression(arr) || !arr.elements.every(ts.isStringLiteral)) throw new Error("KIKU_ELEMENT_TAGS must be an array of string literals");
      tags = arr.elements.map((e) => (e as ts.StringLiteral).text);
    }
  }
  if (!fn || !tags) throw new Error("src/elements.ts must declare function kikuElementsBootstrap and const KIKU_ELEMENT_TAGS");

  const fnText = fn.getText(sf);
  const js = eraseTypesAndComments(fnText);
  // The erasure must not change the program: the erased text parses to the same syntax tree as TypeScript's own emit of
  // the source (parentheses aside, which the tree's nesting already encodes).
  if (syntaxShape(js) !== syntaxShape(tsEmit(fnText))) throw new Error("type erasure changed kikuElementsBootstrap; extend eraseTypesAndComments");
  const newer = syntaxNewerThanEs2020(js);
  if (newer.length > 0) throw new Error(`kikuElementsBootstrap uses syntax newer than ES2020, which the script did not need before: ${newer.join(", ")}`);
  return `
(() => {
  if (window.__kikuDefineElements) {
    window.__kikuDefineElements();
    return;
  }
  const ids = { n: 0 };
${js}
  function defineAll() {
    if (typeof HTMLElement !== "function" || typeof customElements === "undefined") return;
    kikuElementsBootstrap(HTMLElement, customElements, ${JSON.stringify(tags)}, "script", ids);
  }
  window.__kikuDefineElements = defineAll;
  defineAll();
})();
`;
}

/** TypeScript's JavaScript emit of `src`, the reference the erasure is checked against. */
const tsEmit = (src: string) =>
  ts.transpileModule(src, { fileName: "bootstrap.ts", compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: true, useDefineForClassFields: true } }).outputText;

/** The syntax tree of JavaScript `src` as text: node kinds, token texts, and no parenthesized-expression nodes. */
export function syntaxShape(src: string): string {
  const sf = ts.createSourceFile("shape.js", src, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const out: string[] = [];
  const walk = (n: ts.Node): void => {
    if (ts.isParenthesizedExpression(n)) return walk(n.expression);
    const kids = n.getChildren(sf);
    if (kids.length === 0) { out.push(n.kind === ts.SyntaxKind.EndOfFileToken ? "<eof>" : n.getText(sf)); return; }
    out.push(`${ts.SyntaxKind[n.kind]}(`);
    for (const k of kids) walk(k);
    out.push(")");
  };
  walk(sf);
  return out.join(" ");
}

/**
 * Syntax in JavaScript `src` that an ES2020 browser cannot parse. The hand-written script this file replaces needed
 * nothing past optional chaining, so the generated one must not either: one class field would stop the whole script
 * from parsing in Safari 13.1 to 14.0. Assign fields in a constructor and declare their types with `declare`.
 */
export function syntaxNewerThanEs2020(src: string): string[] {
  const sf = ts.createSourceFile("floor.js", src, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const found = new Set<string>();
  const LOGICAL_ASSIGNMENT = new Set([ts.SyntaxKind.QuestionQuestionEqualsToken, ts.SyntaxKind.BarBarEqualsToken, ts.SyntaxKind.AmpersandAmpersandEqualsToken]);
  const walk = (n: ts.Node): void => {
    if (ts.isPropertyDeclaration(n)) found.add("class field");
    if (ts.isPrivateIdentifier(n)) found.add("#private name");
    if (ts.isClassStaticBlockDeclaration(n)) found.add("static block");
    if (ts.isBinaryExpression(n) && LOGICAL_ASSIGNMENT.has(n.operatorToken.kind)) found.add("logical assignment");
    if (ts.isNumericLiteral(n) && n.getText(sf).includes("_")) found.add("numeric separator");
    if (ts.isAwaitExpression(n) && !ts.findAncestor(n, ts.isFunctionLike)) found.add("top-level await");
    ts.forEachChild(n, walk);
  };
  walk(sf);
  return [...found].sort();
}

const ERASED_MODIFIERS = new Set([ts.SyntaxKind.PrivateKeyword, ts.SyntaxKind.ProtectedKeyword, ts.SyntaxKind.PublicKeyword, ts.SyntaxKind.ReadonlyKeyword, ts.SyntaxKind.AbstractKeyword, ts.SyntaxKind.OverrideKeyword]);

/**
 * The TypeScript text with its type syntax and comments cut out and everything else kept as written, so the script
 * reads like the source. Handles the constructs the bootstrap uses and throws on any other type-only syntax.
 */
export function eraseTypesAndComments(src: string): string {
  const sf = ts.createSourceFile("bootstrap.ts", src, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const cuts: [number, number][] = [];
  const cutAnnotation = (owner: ts.Node, type: ts.TypeNode, question?: ts.Node) => {
    let colon = type.getStart(sf) - 1;
    while (colon > owner.getStart(sf) && /\s/.test(src[colon]!)) colon--;
    if (src[colon] !== ":") throw new Error(`expected ':' before type at ${colon}`);
    cuts.push([question ? question.getStart(sf) : colon, type.end]);
  };
  const visit = (n: ts.Node): void => {
    if (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n) || ts.isEnumDeclaration(n) || ts.isTypeAssertionExpression(n) || ts.isHeritageClause(n) && n.token === ts.SyntaxKind.ImplementsKeyword) {
      throw new Error(`unsupported TypeScript syntax in kikuElementsBootstrap: ${ts.SyntaxKind[n.kind]}`);
    }
    if (ts.isPropertyDeclaration(n) && (ts.getModifiers(n) ?? []).some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) {
      // a type-only field: the whole declaration goes, with its line
      let a = n.getStart(sf), b = n.end;
      while (a > 0 && /[ \t]/.test(src[a - 1]!)) a--;
      if (src[b] === "\n") b++;
      cuts.push([a, b]);
      return;
    }
    if (ts.canHaveModifiers(n)) for (const m of ts.getModifiers(n) ?? []) {
      if (!ERASED_MODIFIERS.has(m.kind)) continue;
      let end = m.end;
      while (/[ \t]/.test(src[end]!)) end++;
      cuts.push([m.getStart(sf), end]);
    }
    if ((ts.isParameter(n) || ts.isVariableDeclaration(n) || ts.isPropertyDeclaration(n)) && n.type) {
      cutAnnotation(n, n.type, ts.isParameter(n) || ts.isPropertyDeclaration(n) ? n.questionToken : undefined);
    } else if ((ts.isPropertyDeclaration(n) || ts.isParameter(n)) && n.questionToken) cuts.push([n.questionToken.getStart(sf), n.questionToken.end]);
    if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isGetAccessor(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && n.type) cutAnnotation(n, n.type);
    if ((ts.isCallExpression(n) || ts.isNewExpression(n)) && n.typeArguments) {
      const lt = n.typeArguments.pos - 1, gt = n.typeArguments.end;
      if (src[lt] !== "<" || src[gt] !== ">") throw new Error(`unexpected type argument bounds at ${lt}`);
      cuts.push([lt, gt + 1]);
    }
    if ((ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isNonNullExpression(n)) ) cuts.push([n.expression.end, n.end]);
    if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isArrowFunction(n) || ts.isClassDeclaration(n)) && n.typeParameters) {
      throw new Error("type parameters are not supported in kikuElementsBootstrap");
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  // Comments: every leading and trailing comment range of every node and token. A comment alone on its line takes the line.
  const seen = new Set<number>();
  const addComment = (r: ts.CommentRange) => {
    if (seen.has(r.pos)) return;
    seen.add(r.pos);
    let a = r.pos, b = r.end;
    while (a > 0 && /[ \t]/.test(src[a - 1]!)) a--;
    const ownLine = a === 0 || src[a - 1] === "\n";
    if (ownLine && (src[b] === "\n" || b === src.length)) b++;
    cuts.push([a, b]);
  };
  const walkTokens = (n: ts.Node): void => {
    for (const r of ts.getLeadingCommentRanges(src, n.pos) ?? []) addComment(r);
    for (const r of ts.getTrailingCommentRanges(src, n.end) ?? []) addComment(r);
    for (const c of n.getChildren(sf)) walkTokens(c);
  };
  walkTokens(sf);
  // Apply the cuts; nested cuts (a comment inside a removed type) fold into the outer one.
  cuts.sort((x, y) => x[0] - y[0] || y[1] - x[1]);
  let out = "", at = 0;
  for (const [a, b] of cuts) {
    if (b <= at) continue;
    out += src.slice(at, Math.max(at, a));
    at = Math.max(at, b);
  }
  return out + src.slice(at);
}

/** The committed file: the script as one template literal with `\`, backtick and `${` escaped. The `string` annotation keeps
 *  the declaration emit at `string` instead of a 47K-character literal type in dist/elements-runtime-script.d.ts. */
export function renderGeneratedFile(script: string): string {
  const lit = script.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
  return `// Generated by scripts/gen-elements-script.ts from kikuElementsBootstrap in src/elements.ts. Do not edit.
// Regenerate with: bun run gen:elements

/**
 * Browser runtime script that registers the light-DOM \`<kiku-*>\` elements without a bundler. It is the text of
 * \`kikuElementsBootstrap\`, the function \`defineKikuElements()\` runs, called with \`path\` "script".
 */
export const KIKU_ELEMENTS_RUNTIME_SCRIPT: string = /* js */ \`${lit}\`;
`;
}

export function generatedFileFor(elementsSource: string): string {
  return renderGeneratedFile(buildElementsRuntimeScript(elementsSource));
}

if (import.meta.main) {
  const want = generatedFileFor(readFileSync(ELEMENTS_SOURCE, "utf8"));
  if (process.argv.includes("--check")) {
    let have = "";
    try { have = readFileSync(GENERATED_FILE, "utf8"); } catch { /* missing counts as stale */ }
    if (have !== want) {
      console.error("src/elements-runtime-script.ts is stale: run `bun run gen:elements`");
      process.exit(1);
    }
  } else {
    writeFileSync(GENERATED_FILE, want);
    console.log(`wrote ${GENERATED_FILE} (${buildElementsRuntimeScript(readFileSync(ELEMENTS_SOURCE, "utf8")).length} script chars)`);
  }
}
