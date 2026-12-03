import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { canonicalPath, collectSources, isSourceDirectory } from "./source-walker.ts";

interface ProjectSources {
  designMdPath?: string;
  themeCssPath?: string;
  contractPath?: string;
  tokensJsonPath?: string;
}

export function resolveProjectSources({ cwd, target = ".", explicit = {} }: {
  cwd: string;
  target?: string;
  explicit?: ProjectSources;
}): ProjectSources {
  function locate(option: keyof ProjectSources, ...defaults: string[]) {
    if (explicit[option] !== undefined) {
      const path = resolve(cwd, explicit[option]);
      if (!existsSync(path)) throw new Error("kiku: " + option + " does not exist: " + path);
      return path;
    }
    return defaults.map(name => resolve(cwd, name)).find(path => existsSync(path));
  }

  const designMdPath = locate("designMdPath", "DESIGN.md");
  const contractPath = locate("contractPath", "kiku.contract.ts", "kiku.contract.json");
  const tokensJsonPath = locate("tokensJsonPath", "tokens.json");
  let themeCssPath = locate("themeCssPath", "theme.css");
  if (!themeCssPath) {
    const path = resolve(cwd, target);
    const root = canonicalPath(path) === canonicalPath(cwd) ? join(path, "src") : isSourceDirectory(path) ? path : dirname(path);
    const entries = collectSources([root], { cssOnly: true }).filter(file =>
      /(?:^|[;{}])\s*@import\s+(["'])tailwindcss\1(?=\s|;|$)/m.test(
        readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "")
      )
    ).sort();
    if (entries.length > 1) throw new Error("Multiple Tailwind CSS entries found. Select one with --theme or themeCssPath:\n  " + entries.join("\n  "));
    themeCssPath = entries[0];
  }
  return { designMdPath, contractPath, tokensJsonPath, themeCssPath };
}
