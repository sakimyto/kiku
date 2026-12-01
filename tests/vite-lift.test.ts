import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../src/cli.ts";
import { parseContractBoundary } from "../src/contract.ts";
import { liftSourceFiles } from "../src/lift.ts";
import { kikuVitePlugin, RESOLVED_VIRTUAL_CSS_ID, VIRTUAL_CSS_ID } from "../src/vite-plugin.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");

describe("kikuVitePlugin and kiku lift AST codemod", () => {
  test("kikuVitePlugin handles dev instrumentation, prod 0-byte folding, and virtual:kiku.css emission", async () => {
    const sampleTsx = `import { kiku } from "kiku/ui";
export function Card() {
  return (
    <section className="bg-surface-card p-6">
      <button className={kiku("button", { variant: "primary", size: "md" }, "md:w-auto")}>
        Save
      </button>
    </section>
  );
}`;

    // Dev server mode
    const devPlugin = kikuVitePlugin({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
      backend: "kiku-native",
    });
    devPlugin.configResolved({ command: "serve", root: ROOT });
    expect(devPlugin.resolveId(VIRTUAL_CSS_ID)).toBe(RESOLVED_VIRTUAL_CSS_ID);
    const devRes = await devPlugin.transform(sampleTsx, join(ROOT, "src/Card.tsx"));
    expect(devRes?.code).toContain('data-kiku-src="src/Card.tsx:');
    expect(devRes?.code).toContain('"k-button k-button--variant-primary k-button--size-md md:w-auto"');
    const devCss = await devPlugin.load(RESOLVED_VIRTUAL_CSS_ID);
    expect(devCss).toContain(".md\\:w-auto");
    expect(devCss).toContain(".k-button--variant-primary");

    // Production build mode (zero instrumentation)
    const prodPlugin = kikuVitePlugin({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });
    prodPlugin.configResolved({ command: "build", root: ROOT });
    const prodRes = await prodPlugin.transform(sampleTsx, join(ROOT, "src/Card.tsx"));
    expect(prodRes?.code).not.toContain("data-kiku-src");
    expect(prodRes?.code).toContain('"k-button k-button--variant-primary k-button--size-md md:w-auto"');
  });

  test("liftSourceFiles extracts cva() recipes and lifts verbose Tailwind buttons to kiku()", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-lift-"));
    try {
      const targetFile = join(tmp, "LegacyButton.tsx");
      writeFileSync(
        targetFile,
        `import { cva } from "class-variance-authority";

const badgeVariants = cva("inline-flex items-center rounded-md px-3 py-1 text-sm", {
  variants: {
    tone: {
      accent: "bg-surface-accent text-ink-on-accent",
      neutral: "bg-surface-card text-ink-primary",
    },
  },
});

export function LegacyActions() {
  return (
    <div>
      <button className="inline-flex items-center justify-center rounded-md bg-surface-accent text-ink-on-accent px-4 py-2 text-sm w-full md:w-auto">
        Publish
      </button>
    </div>
  );
}
`
      );

      const contract = await parseContractBoundary({
        designMdPath: join(FIXTURES, "DESIGN.md"),
        themeCssPath: join(FIXTURES, "theme.css"),
        contractPath: join(FIXTURES, "kiku.contract.ts"),
      });

      const original = readFileSync(targetFile, "utf8");
      for (const name of ["kiku/ui", "@sakimyto/kiku/ui"]) {
        const importLine = `import { kiku } from "${name}";`;
        writeFileSync(targetFile, importLine + "\n" + original);
        const existing = liftSourceFiles({ files: [targetFile], contract, cwd: tmp, write: true });
        expect(existing.elementsPromoted).toBe(1);
        const imports = readFileSync(targetFile, "utf8").match(/^import \{ kiku \} from .+;$/gm);
        expect(imports).toEqual([importLine]);
      }
      writeFileSync(targetFile, original);

      const dry = liftSourceFiles({
        files: [targetFile],
        contract,
        cwd: tmp,
        write: false,
      });
      expect(dry.write).toBe(false);
      expect(dry.cvaExtractedCount).toBe(1);
      expect(dry.cvaRecipes["badge"]?.variants?.["tone"]?.["accent"]).toEqual([
        "bg-surface-accent",
        "text-ink-on-accent",
      ]);
      expect(dry.elementsPromoted).toBe(1);
      expect(dry.tokenReductionPct).toBeGreaterThan(50);

      // CLI refuses writes; the internal codemod still works for development and invariant tests.
      const exitCode = await runCli([
        "lift",
        targetFile,
        "--write",
        "--design",
        join(FIXTURES, "DESIGN.md"),
        "--theme",
        join(FIXTURES, "theme.css"),
        "--contract",
        join(FIXTURES, "kiku.contract.ts"),
      ]);
      expect(exitCode).toBe(2);
      expect(readFileSync(targetFile, "utf8")).toBe(original);
      expect(liftSourceFiles({ files: [targetFile], contract, cwd: tmp, write: true }).elementsPromoted).toBe(1);

      const rewritten = readFileSync(targetFile, "utf8");
      expect(rewritten).toContain('import { kiku } from "@sakimyto/kiku/ui";');
      expect(rewritten).toContain(
        'className={kiku("button", { variant: "primary", size: "md" }, "w-full md:w-auto")}'
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
