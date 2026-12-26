import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseContractBoundary } from "../src/contract.ts";

const FIXTURES = join(import.meta.dir, "..", "fixtures");

describe("parseContractBoundary", () => {
  test("unifies DESIGN.md, Tailwind v4 @theme CSS, and kiku.contract.ts", async () => {
    const contract = await parseContractBoundary({
      designMdPath: join(FIXTURES, "DESIGN.md"),
      themeCssPath: join(FIXTURES, "theme.css"),
      contractPath: join(FIXTURES, "kiku.contract.ts"),
    });

    expect(contract.version).toBe(1);
    expect([...contract.visual.themes] as string[]).toContain("light");
    expect([...contract.visual.themes] as string[]).toContain("dark");
    expect(contract.visual.surfaces["card"]?.["light"]?.raw).toBe("#f4f4f5");
    expect(contract.visual.surfaces["card"]?.["dark"]?.raw).toBe("#18181b");
    expect(contract.visual.inks["faint"]?.["dark"]?.raw).toBe("#52525b");
    expect([...contract.layers.order] as string[]).toEqual([
      "base",
      "sticky",
      "popover",
      "backdrop",
      "modal",
      "toast",
    ]);
    expect(contract.interactions.menu.slots["panel"]?.requiredLayer).toBe("popover");
    expect(contract.roles["button"]?.ownedProperties).toContain("background");
  });
});

describe("existing project themes", () => {
  const aliases = `@theme inline {
    --color-background: var(--background);
    --color-foreground: var(--foreground);
    --color-muted-foreground: var(--muted-foreground);
  }`;
  const base = `:root {
    --background: #fff; --foreground: var(--base); --muted-foreground: #555;
  } :root { --base: #111 }`;
  const dark = "--background: #090909; --base: #eee; --muted-foreground: #ccc";

  for (const [strategy, override] of [
    ["class", `.dark { ${dark} }`],
    ["data-theme", `:root[data-theme=dark] { ${dark} }`],
    ["media", `@media screen and (prefers-color-scheme: dark) { :root { ${dark} } }`],
  ] as const) {
    test(`resolves forward aliases independently for the ${strategy} switch`, async () => {
      for (const css of [aliases + base + override, base + override + aliases, base + override]) {
        const { visual } = await parseContractBoundary({ themeCssContent: css });
        expect(visual.themeSwitchStrategy).toBe(strategy);
        expect(visual.surfaces.canvas?.light?.raw).toBe("#fff");
        expect(visual.surfaces.canvas?.dark?.raw).toBe("#090909");
        expect(visual.inks.primary?.light?.raw).toBe("#111");
        expect(visual.inks.primary?.dark?.raw).toBe("#eee");
        expect(visual.inks["muted-foreground"]?.dark?.raw).toBe("#ccc");
      }
    });
  }

  test("ignores local overrides, quoted declarations and cycles, and honors explicit contract settings", async () => {
    const themeCssContent = `
      :root { --foreground: #111; --text-sm: 14px; --private: #aaa; --cycle:var(--loop);
        --loop:var(--cycle); --color-ink-invalid:var(--cycle); --caption:"; --color-ink-stray: #000;" }
      .card.dark { --color-ink-primary: #bad; }
      [data-theme="dark"] { --foreground: #eee }
      .example { content: ":root { --color-ink-primary: #bbb }" }
    `;
    const { visual } = await parseContractBoundary({ themeCssContent, contractInput: {
      themeSwitchStrategy: "media", inks: { primary: { dark: "#eee" } }
    } });
    expect(visual.themeSwitchStrategy).toBe("media");
    expect(visual.inks.primary?.light?.raw).toBe("#111");
    expect(Object.keys(visual.inks)).toEqual(["primary"]);
    expect(visual.typeScale.sm?.fontSizePx).toBe(14);
  });
});

test("the same color retains its CSS or Tailwind spelling and participates in recheck scope", async () => {
  const css = await parseContractBoundary({ themeCssContent: ":root { --foreground: #123 }" });
  const tw = await parseContractBoundary({ themeCssContent:
    "@theme inline { --color-foreground: var(--foreground) } :root { --foreground: #123 }" });
  expect(css.visual.inks.primary?.light?.textToken).toBe("var(--foreground)");
  expect(tw.visual.inks.primary?.light?.textToken).toBe("text-foreground");
  expect(tw.contractHash).not.toBe(css.contractHash);
});

test("nested selectors and conditional overrides never become the global theme", async () => {
  const { visual } = await parseContractBoundary({ themeCssContent: `
    @layer base {
      :root { --foreground:#123 }
      @media (prefers-color-scheme: dark) { :root { --foreground:#eee } }
    }
    @media (min-width:2000px) { :root { --foreground:#f00 } }
    @media print and (prefers-color-scheme: dark) { :root { --foreground:#222 } }
    @container sidebar (max-width:500px) { .dark { --foreground:#333 } }
    .preview { .dark { --foreground:#444 } }
  ` });
  expect(visual.inks.primary?.light?.raw).toBe("#123");
  expect(visual.inks.primary?.dark?.raw).toBe("#eee");
  expect(visual.themeSwitchStrategy).toBe("media");
});

test("CSS color functions with channel variables do not discard the rest of the palette", async () => {
  const { visual } = await parseContractBoundary({ themeCssContent: `:root {
    --brand:220 20% 30%; --color-brand:hsl(var(--brand));
    --rgb:1 2 3; --color-ink-subtle:rgb(var(--rgb));
    --color-ink-missing:hsl(var(--missing)); --color-ink-main:#111;
  }` });
  expect(visual.inks.main?.light?.raw).toBe("#111");
  expect(visual.inks.brand?.light?.raw).toBe("hsl(220 20% 30%)");
  expect(visual.inks.subtle?.light?.rgba).toEqual({ r: 1, g: 2, b: 3, a: 1 });
  expect(visual.inks.missing).toBeUndefined();
});
