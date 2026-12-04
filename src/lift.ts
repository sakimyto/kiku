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

interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

function inferOwnedProperties(classes: readonly string[]): string[] {
  const props = new Set<string>();
  for (const raw of classes) {
    const base = raw.split(":").pop() ?? raw;
    if (/^bg-/.test(base)) props.add("background");
    if (/^text-(ink-|surface-|border-|#|[a-z]+-\d)/.test(base)) props.add("color");
    if (/^rounded/.test(base)) props.add("border-radius");
    if (/^(z-|layer-)/.test(base)) props.add("layer");
    if (/^(duration-|ease-|transition|motion-)/.test(base)) props.add("motion");
  }
  return Array.from(props);
}

function extractCvaRecipes(sf: ts.SourceFile): Record<string, RoleRecipe> {
  const recipes: Record<string, RoleRecipe> = {};

  const visit = (node: ts.Node, currentVarName: string | null) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      ts.forEachChild(node, (child) => visit(child, node.name.getText(sf)));
      return;
    }

    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "cva"
    ) {
      const baseArg = node.arguments[0];
      const optArg = node.arguments[1];
      const baseClasses =
        baseArg && (ts.isStringLiteral(baseArg) || ts.isNoSubstitutionTemplateLiteral(baseArg))
          ? baseArg.text.split(/\s+/).filter(Boolean)
          : [];
      const variants: Record<string, Record<string, string[]>> = {};
      const allVariantClasses: string[] = [];

      if (optArg && ts.isObjectLiteralExpression(optArg)) {
        for (const prop of optArg.properties) {
          if (
            ts.isPropertyAssignment(prop) &&
            ts.isIdentifier(prop.name) &&
            prop.name.text === "variants" &&
            ts.isObjectLiteralExpression(prop.initializer)
          ) {
            for (const vGroup of prop.initializer.properties) {
              if (
                ts.isPropertyAssignment(vGroup) &&
                ts.isIdentifier(vGroup.name) &&
                ts.isObjectLiteralExpression(vGroup.initializer)
              ) {
                const valMap: Record<string, string[]> = {};
                for (const vEntry of vGroup.initializer.properties) {
                  if (
                    ts.isPropertyAssignment(vEntry) &&
                    (ts.isIdentifier(vEntry.name) || ts.isStringLiteral(vEntry.name)) &&
                    (ts.isStringLiteral(vEntry.initializer) ||
                      ts.isNoSubstitutionTemplateLiteral(vEntry.initializer))
                  ) {
                    const key = ts.isIdentifier(vEntry.name)
                      ? vEntry.name.text
                      : vEntry.name.text;
                    const clsList = vEntry.initializer.text.split(/\s+/).filter(Boolean);
                    valMap[key] = clsList;
                    allVariantClasses.push(...clsList);
                  }
                }
                variants[vGroup.name.text] = valMap;
              }
            }
          }
        }
      }

      const rawName = (currentVarName ?? "component").replace(/Variants?$/i, "").toLowerCase();
      const roleName = rawName || "component";
      recipes[roleName] = {
        base: baseClasses,
        ...(Object.keys(variants).length > 0 ? { variants } : {}),
        ownedProperties: inferOwnedProperties([...baseClasses, ...allVariantClasses]),
      };
      return;
    }

    ts.forEachChild(node, (child) => visit(child, currentVarName));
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

  let filesModified = 0;
  let elementsPromoted = 0;
  let totalClassesBefore = 0;
  let totalClassesAfter = 0;

  for (const filePath of options.files) {
    if (!existsSync(filePath)) continue;
    const code = readFileSync(filePath, "utf8");
    const relFile = relative(options.cwd, filePath) || filePath;
    const sf = ts.createSourceFile(
      filePath,
      code,
      ts.ScriptTarget.Latest,
      true,
      filePath.endsWith(".tsx") || filePath.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );

    const extractedHere = extractCvaRecipes(sf);
    for (const [rk, rv] of Object.entries(extractedHere)) {
      allCvaRecipes[rk] = rv;
    }

    const edits: TextEdit[] = [];
    let hasKikuImport = false;
    let promotedInFile = 0;
    let fileClassesBefore = 0;
    let fileClassesAfter = 0;

    for (const stmt of sf.statements) {
      if (
        ts.isImportDeclaration(stmt) &&
        stmt.importClause?.namedBindings &&
        ts.isNamedImports(stmt.importClause.namedBindings)
      ) {
        for (const el of stmt.importClause.namedBindings.elements) {
          if (el.name.text === "kiku") hasKikuImport = true;
        }
      }
    }

    const visit = (node: ts.Node) => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = node.tagName.getText(sf);
        let roleCandidate: string | null = null;

        for (const prop of node.attributes.properties) {
          if (
            ts.isJsxAttribute(prop) &&
            ts.isIdentifier(prop.name) &&
            prop.name.text === "data-role" &&
            prop.initializer &&
            ts.isStringLiteral(prop.initializer)
          ) {
            roleCandidate = prop.initializer.text;
          }
        }
        if (!roleCandidate && (tag === "button" || tag === "input")) {
          roleCandidate = tag;
        }

        const recipe =
          roleCandidate && Object.hasOwn(options.contract.roles, roleCandidate)
            ? options.contract.roles[roleCandidate]
            : undefined;
        if (roleCandidate && recipe) {
          for (const prop of node.attributes.properties) {
            if (
              ts.isJsxAttribute(prop) &&
              ts.isIdentifier(prop.name) &&
              (prop.name.text === "className" || prop.name.text === "class") &&
              prop.initializer &&
              ts.isStringLiteral(prop.initializer)
            ) {
              const classes = prop.initializer.text.split(/\s+/).filter(Boolean);
              if (classes.length >= 5) {
                const classSet = new Set(classes);
                const matchedVariants: Record<string, string> = {};
                const consumed = new Set<string>();

                let matchedBaseCount = 0;
                for (const b of recipe.base) {
                  if (classSet.has(b)) {
                    consumed.add(b);
                    matchedBaseCount++;
                  }
                }
                const hasVariantPrefix = (cls: string): boolean => {
                  let bracketDepth = 0;
                  for (let i = 0; i < cls.length; i++) {
                    const ch = cls[i]!;
                    if (ch === "[") bracketDepth++;
                    else if (ch === "]" && bracketDepth > 0) bracketDepth--;
                    else if (ch === ":" && bracketDepth === 0) return true;
                  }
                  return false;
                };
                const allRestingBasePresent = recipe.base.every(
                  (b) => hasVariantPrefix(b) || classSet.has(b)
                );

                if (recipe.variants) {
                  for (const [vk, vMap] of Object.entries(recipe.variants)) {
                    for (const [vv, vClasses] of Object.entries(vMap)) {
                      if (vClasses.length > 0 && vClasses.every((c) => classSet.has(c))) {
                        matchedVariants[vk] = vv;
                        for (const c of vClasses) consumed.add(c);
                        break;
                      }
                    }
                  }
                }

                if (
                  allRestingBasePresent &&
                  (Object.keys(matchedVariants).length > 0 || matchedBaseCount >= 3)
                ) {
                  const remaining = classes.filter((c) => !consumed.has(c));
                  const varPairs = Object.entries(matchedVariants)
                    .map(([k, v]) => {
                      const keyText = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k)
                        ? k
                        : JSON.stringify(k);
                      return `${keyText}: ${JSON.stringify(v)}`;
                    })
                    .join(", ");
                  const args: string[] = [JSON.stringify(roleCandidate)];
                  if (varPairs.length > 0) args.push(`{ ${varPairs} }`);
                  else if (remaining.length > 0) args.push(`{}`);
                  if (remaining.length > 0) args.push(JSON.stringify(remaining.join(" ")));

                  const replacement = `{kiku(${args.join(", ")})}`;
                  edits.push({
                    start: prop.initializer.getStart(sf),
                    end: prop.initializer.getEnd(),
                    text: replacement,
                  });

                  promotedInFile++;
                  elementsPromoted++;
                  fileClassesBefore += classes.length;
                  fileClassesAfter += remaining.length + 1;
                }
              }
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };

    visit(sf);

    totalClassesBefore += fileClassesBefore;
    totalClassesAfter += fileClassesAfter;

    if (promotedInFile > 0) {
      if (!hasKikuImport) {
        // Insert after any leading shebang and directive prologues (e.g. `"use client";`, `"use server";`).
        let insertPos = 0;
        if (code.startsWith("#!")) {
          const nl = code.indexOf("\n");
          const cr = code.indexOf("\r");
          if (nl === -1 && cr === -1) insertPos = code.length;
          else if (cr !== -1 && (nl === -1 || cr < nl)) insertPos = code[cr + 1] === "\n" ? cr + 2 : cr + 1;
          else insertPos = nl + 1;
        }
        for (const stmt of sf.statements) {
          if (ts.isExpressionStatement(stmt) && ts.isStringLiteral(stmt.expression)) {
            let end = stmt.getEnd();
            while (end < code.length && (code[end] === " " || code[end] === "\t")) end++;
            if (code[end] === "/" && code[end + 1] === "/") {
              while (end < code.length && code[end] !== "\n" && code[end] !== "\r") end++;
            }
            if (code[end] === "\r" && code[end + 1] === "\n") end += 2;
            else if (code[end] === "\n" || code[end] === "\r") end += 1;
            insertPos = end;
          } else {
            break;
          }
        }
        const prefix = insertPos > 0 && code[insertPos - 1] !== "\n" && code[insertPos - 1] !== "\r" ? "\n" : "";
        edits.push({
          start: insertPos,
          end: insertPos,
          text: `${prefix}import { kiku } from "@sakimyto/kiku/ui";\n`,
        });
      }
      edits.sort((a, b) => b.start - a.start || b.end - a.end);
      let out = code;
      for (const e of edits) {
        out = out.slice(0, e.start) + e.text + out.slice(e.end);
      }
      if (write) {
        writeFileSync(filePath, out);
      }
      filesModified++;
    }

    if (promotedInFile > 0 || Object.keys(extractedHere).length > 0) {
      diffs.push({
        file: relFile,
        promotedCount: promotedInFile,
        cvaExtracted: Object.keys(extractedHere),
        classesBefore: fileClassesBefore,
        classesAfter: fileClassesAfter,
      });
    }
  }

  const tokenReductionPct =
    totalClassesBefore > 0
      ? Number((((totalClassesBefore - totalClassesAfter) / totalClassesBefore) * 100).toFixed(1))
      : 0;

  return {
    write,
    filesScanned: options.files.length,
    filesModified,
    cvaExtractedCount: Object.keys(allCvaRecipes).length,
    cvaRecipes: allCvaRecipes,
    elementsPromoted,
    classesBefore: totalClassesBefore,
    classesAfter: totalClassesAfter,
    tokenReductionPct,
    diffs,
  };
}
