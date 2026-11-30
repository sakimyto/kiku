import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { relative } from "node:path";
import ts from "typescript";
import type { CompiledContract, RoleRecipe } from "./types.ts";

export interface LiftFileDiff {
  readonly file: string;
  readonly promotedCount: number;
  readonly cvaExtracted: readonly string[];
  readonly classesBefore: number;
  readonly classesAfter: number;
}

export interface LiftResult {
  readonly write: boolean;
  readonly filesScanned: number;
  readonly filesModified: number;
  readonly cvaExtractedCount: number;
  readonly cvaRecipes: Readonly<Record<string, RoleRecipe>>;
  readonly elementsPromoted: number;
  readonly classesBefore: number;
  readonly classesAfter: number;
  readonly tokenReductionPct: number;
  readonly diffs: readonly LiftFileDiff[];
}

function inferOwnedProperties(classes: readonly string[]): string[] {
  const props = new Set<string>();
  for (const raw of classes) {
    const b = raw.split(":").pop() ?? raw;
    if (b.startsWith("bg-")) props.add("background");
    if (/^text-(ink-|surface-|border-|#|[a-z]+-\d)/.test(b)) props.add("color");
    if (b.startsWith("rounded")) props.add("border-radius");
    if (b.startsWith("z-") || b.startsWith("layer-")) props.add("layer");
    if (/^(duration-|ease-|transition|motion-)/.test(b)) props.add("motion");
  }
  return Array.from(props);
}

function extractCvaRecipes(sf: ts.SourceFile): Record<string, RoleRecipe> {
  const recipes: Record<string, RoleRecipe> = {};
  const isStr = (n: ts.Node): n is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral =>
    ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);

  const visit = (node: ts.Node, varName: string | null) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      ts.forEachChild(node, (c) => visit(c, node.name.getText(sf)));
      return;
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "cva") {
      const [baseArg, optArg] = node.arguments;
      const base = baseArg && isStr(baseArg) ? baseArg.text.split(/\s+/).filter(Boolean) : [];
      const variants: Record<string, Record<string, string[]>> = {};
      const allVar: string[] = [];
      if (optArg && ts.isObjectLiteralExpression(optArg)) {
        for (const p of optArg.properties) {
          if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === "variants" && ts.isObjectLiteralExpression(p.initializer)) {
            for (const g of p.initializer.properties) {
              if (!ts.isPropertyAssignment(g) || !ts.isIdentifier(g.name) || !ts.isObjectLiteralExpression(g.initializer)) continue;
              const valMap: Record<string, string[]> = {};
              for (const e of g.initializer.properties) {
                if (ts.isPropertyAssignment(e) && (ts.isIdentifier(e.name) || ts.isStringLiteral(e.name)) && isStr(e.initializer)) {
                  const list = e.initializer.text.split(/\s+/).filter(Boolean);
                  valMap[e.name.text] = list;
                  allVar.push(...list);
                }
              }
              variants[g.name.text] = valMap;
            }
          }
        }
      }
      const roleName = (varName ?? "component").replace(/Variants?$/i, "").toLowerCase() || "component";
      recipes[roleName] = {
        base,
        ...(Object.keys(variants).length > 0 ? { variants } : {}),
        ownedProperties: inferOwnedProperties([...base, ...allVar]),
      };
      return;
    }
    ts.forEachChild(node, (c) => visit(c, varName));
  };
  visit(sf, null);
  return recipes;
}

export function liftSourceFiles(options: {
  readonly files: readonly string[];
  readonly contract: CompiledContract;
  readonly cwd: string;
  readonly write?: boolean;
}): LiftResult {
  const write = Boolean(options.write);
  const allCvaRecipes: Record<string, RoleRecipe> = {};
  const diffs: LiftFileDiff[] = [];
  let filesModified = 0, elementsPromoted = 0, totalBefore = 0, totalAfter = 0;

  for (const filePath of options.files) {
    if (!existsSync(filePath)) continue;
    const code = readFileSync(filePath, "utf8");
    const relFile = relative(options.cwd, filePath) || filePath;
    const sf = ts.createSourceFile(
      filePath, code, ts.ScriptTarget.Latest, true,
      filePath.endsWith(".tsx") || filePath.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );
    const extracted = extractCvaRecipes(sf);
    Object.assign(allCvaRecipes, extracted);

    const edits: { start: number; end: number; text: string }[] = [];
    const hasKikuImport = sf.statements.some(
      (s) => ts.isImportDeclaration(s) && s.importClause?.namedBindings && ts.isNamedImports(s.importClause.namedBindings) &&
        s.importClause.namedBindings.elements.some((el) => el.name.text === "kiku")
    );
    let promoted = 0, beforeCls = 0, afterCls = 0;

    const visit = (node: ts.Node) => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = node.tagName.getText(sf);
        let role: string | null = null;
        let clsAttr: ts.JsxAttribute | null = null;
        for (const p of node.attributes.properties) {
          if (!ts.isJsxAttribute(p) || !ts.isIdentifier(p.name) || !p.initializer || !ts.isStringLiteral(p.initializer)) continue;
          if (p.name.text === "data-role") role = p.initializer.text;
          else if (p.name.text === "className" || p.name.text === "class") clsAttr = p;
        }
        if (!role && (tag === "button" || tag === "input")) role = tag;
        const recipe = role ? options.contract.roles[role] : undefined;
        if (role && recipe && clsAttr?.initializer && ts.isStringLiteral(clsAttr.initializer)) {
          const classes = clsAttr.initializer.text.split(/\s+/).filter(Boolean);
          if (classes.length >= 5) {
            const set = new Set(classes);
            const matched: Record<string, string> = {};
            const consumed = new Set<string>();
            let baseHits = 0;
            for (const b of recipe.base) if (set.has(b)) { consumed.add(b); baseHits++; }
            for (const [vk, vMap] of Object.entries(recipe.variants ?? {})) {
              for (const [vv, vCls] of Object.entries(vMap)) {
                if (vCls.length > 0 && vCls.every((c) => set.has(c))) {
                  matched[vk] = vv;
                  for (const c of vCls) consumed.add(c);
                  break;
                }
              }
            }
            if (Object.keys(matched).length > 0 || baseHits >= 3) {
              const rem = classes.filter((c) => !consumed.has(c));
              const vp = Object.entries(matched).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(", ");
              const args = [JSON.stringify(role)];
              if (vp) args.push(`{ ${vp} }`);
              else if (rem.length > 0) args.push(`{}`);
              if (rem.length > 0) args.push(JSON.stringify(rem.join(" ")));
              edits.push({ start: clsAttr.initializer.getStart(sf), end: clsAttr.initializer.getEnd(), text: `{kiku(${args.join(", ")})}` });
              promoted++; elementsPromoted++; beforeCls += classes.length; afterCls += rem.length + 1;
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);

    totalBefore += beforeCls; totalAfter += afterCls;
    if (promoted > 0) {
      if (!hasKikuImport) edits.push({ start: 0, end: 0, text: 'import { kiku } from "kiku/ui";\n' });
      edits.sort((a, b) => b.start - a.start || b.end - a.end);
      let out = code;
      for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
      if (write) writeFileSync(filePath, out);
      filesModified++;
    }
    if (promoted > 0 || Object.keys(extracted).length > 0) {
      diffs.push({ file: relFile, promotedCount: promoted, cvaExtracted: Object.keys(extracted), classesBefore: beforeCls, classesAfter: afterCls });
    }
  }

  return {
    write,
    filesScanned: options.files.length,
    filesModified,
    cvaExtractedCount: Object.keys(allCvaRecipes).length,
    cvaRecipes: allCvaRecipes,
    elementsPromoted,
    classesBefore: totalBefore,
    classesAfter: totalAfter,
    tokenReductionPct: totalBefore > 0 ? Number((((totalBefore - totalAfter) / totalBefore) * 100).toFixed(1)) : 0,
    diffs,
  };
}
