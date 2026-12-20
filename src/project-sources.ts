import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { canonicalPath, collectSources, isSourceDirectory, isWithin } from "./source-walker.ts";

interface ProjectSources {
  designMdPath?: string;
  themeCssPath?: string;
  contractPath?: string;
  tokensJsonPath?: string;
}

export function findContainedContract(cwd: string): string | undefined {
  const root = canonicalPath(cwd);
  return ["ts", "mts", "js", "mjs", "json"]
    .map(ext => resolve(cwd, "kiku.contract." + ext))
    .find(file => isWithin(root, canonicalPath(file)) && statSync(file, { throwIfNoEntry: false })?.isFile());
}

export function resolveProjectSources({ cwd, target = ".", explicit = {}, containWithinCwd = false }: {
  cwd: string;
  target?: string;
  explicit?: ProjectSources;
  containWithinCwd?: boolean;
}): ProjectSources {
  const canonCwd = canonicalPath(cwd);
  const withinCwd = (p: string): boolean => !containWithinCwd || isWithin(canonCwd, canonicalPath(p));

  function locate(option: keyof ProjectSources, ...defaults: string[]) {
    if (explicit[option] !== undefined) {
      const path = resolve(cwd, explicit[option]);
      if (!existsSync(path)) throw new Error("kiku: " + option + " does not exist: " + path);
      if (!withinCwd(path)) {
        throw new Error("kiku: " + option + " resolves outside workspace root: " + path);
      }
      return path;
    }
    return defaults.map(name => resolve(cwd, name)).find(path => existsSync(path) && withinCwd(path));
  }

  const designMdPath = locate("designMdPath", "DESIGN.md");
  const contractPath = containWithinCwd && explicit.contractPath === undefined
    ? findContainedContract(cwd)
    : locate("contractPath", "kiku.contract.ts", "kiku.contract.json");
  const tokensJsonPath = locate("tokensJsonPath", "tokens.json");
  let themeCssPath = locate("themeCssPath", "theme.css");
  if (!themeCssPath) {
    const path = resolve(cwd, target);
    if (withinCwd(path)) {
      const canonTarget = canonicalPath(path);
      const root = canonTarget === canonCwd ? join(path, "src") : isSourceDirectory(path) ? path : dirname(path);
      if (withinCwd(root)) {
        const entries = collectSources([root], {
          cssOnly: true,
          ...(containWithinCwd ? { containmentRoot: canonCwd } : {}),
        })
          .filter(file => withinCwd(file))
          .filter(file =>
            /(?:^|[;{}])\s*@import\s+(["'])tailwindcss\1(?=\s|;|$)/m.test(
              readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "")
            )
          )
          .sort();
        if (entries.length > 1) throw new Error("Multiple Tailwind CSS entries found. Select one with --theme or themeCssPath:\n  " + entries.join("\n  "));
        themeCssPath = entries[0];
      }
    }
  }
  return { designMdPath, contractPath, tokensJsonPath, themeCssPath };
}
