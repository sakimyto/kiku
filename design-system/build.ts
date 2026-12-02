// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { emitContractCss, parseContractBoundary, type CompiledContract } from "../src/index.ts";
import { parseCssColor } from "../src/color.ts";
import { auditContrast } from "./contrast-pairs.ts";
import { gallery } from "./patterns.ts";
import { themes, tokens, type Theme } from "./tokens.ts";

const dir = import.meta.dir;
const source = (file: string) => readFileSync(join(dir, file), "utf8");
type TokenGroup = Record<string, Record<Theme, unknown>>;
const groups = Object.entries(tokens) as [string, TokenGroup][];
const prefix = (group: string) => group === "typography" ? "type" : group;
const projected = new Set(["surfaces", "inks", "borders", "layers", "motion"]);
const colorGroups = new Set(["surfaces", "inks", "borders", "focus"]);

export function utilities(html: Iterable<string>): string[] {
  return [...new Set([...html].flatMap((page) => [...page.matchAll(/\sclass="([^"]*)"/g)]
    .flatMap((match) => match[1]!.trim().split(/\s+/).filter(Boolean))))].sort();
}

function extensions(theme: Theme): string {
  const vars = groups.filter(([group]) => !projected.has(group)).flatMap(([group, entries]) =>
    Object.entries(entries).flatMap(([key, value]) => {
      const name = `--ds-${prefix(group)}-${key}`;
      const v = value[theme];
      if (theme === "dark" && v === value.light) return [];
      if (group === "typography")
        return Object.entries(v as Record<string, string>).map(([property, css]) => `  ${name}-${property}: ${css};`);
      return [`  ${name}: ${v};`];
    }));
  return `${theme === "light" ? ":root" : '[data-theme="dark"]'} {\n${vars.join("\n")}\n}\n`;
}

export function referenceCss(contract: CompiledContract, usedUtilities: readonly string[]): string {
  const compiled = emitContractCss(contract, { backend: "kiku-native", treeShake: true, usedUtilities });
  const css = compiled.css + "\n" + themes.map(extensions).join("\n");
  const normalizedColors = css.replace(/#[0-9a-f]{6}\b/gi, (hex) => {
    const { r, g, b } = parseCssColor(hex).rgba;
    return `rgb(${r} ${g} ${b})`;
  });
  return normalizedColors + source("reference.css");
}

function tokenJson(contrast: ReturnType<typeof auditContrast>) {
  const exportEntry = (value: unknown, color: boolean) => {
    if (color) {
      const { r, g, b, a } = parseCssColor(String(value)).rgba;
      return { $type: "color", $value: { colorSpace: "srgb", components: [r / 255, g / 255, b / 255], alpha: a, hex: value } };
    }
    if (typeof value === "number") return { $type: "number", $value: value };
    if (typeof value === "string" && /^\d+(\.\d+)?(px|rem)$/.test(value)) {
      const unit = value.endsWith("rem") ? "rem" : "px";
      return { $type: "dimension", $value: { value: parseFloat(value), unit } };
    }
    return { $value: value };
  };
  return JSON.stringify({
    $description: "Kiku Reference semantic tokens. CSS-native expressions and the WCAG audit use a vendor extension where DTCG has no direct representation.",
    ...Object.fromEntries(themes.map((theme) => [theme, Object.fromEntries(groups.map(([group, members]) =>
      [group, Object.fromEntries(Object.entries(members).map(([key, values]) => [key, exportEntry(values[theme], colorGroups.has(group))]))]))])),
    $extensions: { "com.sakimyto.kiku": { contrast } },
  }, null, 2) + "\n";
}

const patternsPage = () => `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, follow">
<title>Kiku Reference starter patterns</title>
<link rel="stylesheet" href="./kiku.css">
<script src="./theme.js"></script><script src="./patterns.js" defer></script>
</head><body><main id="patterns" class="pattern-shell stack"><h1>Kiku Reference</h1>
<p>Native HTML and CSS first. Add the optional script for behaviors that need it.</p>
<nav aria-label="Example layers" class="cluster"><a href="#zero-js">Zero-JS examples</a><a href="#js-extension">JS extensions</a></nav>
${gallery()}
</main></body></html>
`;

export function starterArtifacts(contract: CompiledContract, contrast: ReturnType<typeof auditContrast>): Record<string, string> {
  const patterns = patternsPage();
  const allRoleClasses = Object.entries(contract.roles).flatMap(([role, recipe]) => [
    `k-${role}`, ...Object.entries(recipe.variants ?? {}).flatMap(([axis, choices]) =>
      Object.keys(choices).map((choice) => `k-${role}--${axis}-${choice}`)),
  ]);
  const starterTokens = {
    surfaces: tokens.surfaces,
    inks: tokens.inks,
    borders: tokens.borders,
    layers: tokens.layers,
    motion: tokens.motion,
  };
  const standaloneContract = source("kiku.contract.ts")
    .replace('"../src/index.ts"', '"@sakimyto/kiku"')
    .replace('import { tokens } from "./tokens.ts";', `const tokens = ${JSON.stringify(starterTokens, null, 2)} as const;`);
  const files = {
    "README.md": source("starter/README.md"),
    LICENSE: source("../LICENSE"),
    "kiku.contract.ts": standaloneContract,
    "tokens.ts": source("tokens.ts"),
    "tokens.json": tokenJson(contrast),
    "kiku.css": referenceCss(contract, [...new Set([...allRoleClasses, ...utilities([patterns])])]),
    "patterns.html": patterns,
    "patterns.js": source("patterns.js"),
    "theme.js": source("theme.js"),
  };
  return { ...files, "sha256sums.txt": Object.entries(files).sort(([a], [b]) => a < b ? -1 : 1)
    .map(([name, body]) => `${createHash("sha256").update(body).digest("hex")}  ${name}\n`).join("") };
}

if (import.meta.main) {
  const contrast = auditContrast();
  const contract = await parseContractBoundary({ contractPath: join(dir, "kiku.contract.ts") });
  for (const [name, text] of Object.entries(starterArtifacts(contract, contrast)))
    writeFileSync(join(dir, "starter", name), text);
}
