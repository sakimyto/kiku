import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emitContractCss } from "../src/compiler.ts";
import { parseContractBoundary } from "../src/contract.ts";

test("native compilation recognizes every Tailwind palette family and shade", async () => {
  const families = "slate gray zinc neutral stone red orange amber yellow lime green emerald teal cyan sky blue indigo violet purple fuchsia pink rose".split(" ");
  const usedUtilities = families.flatMap(family => [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950]
    .map(shade => `bg-${family}-${shade}`));
  const css = emitContractCss(await parseContractBoundary({}), { backend: "kiku-native", nativeParity: true, usedUtilities }).css;
  expect(css.match(/\.bg-[a-z]+-\d+ \{\s+background-color: oklch\(/g)).toHaveLength(242);
  expect(css).toContain("background-color: oklch(76.9% 0.188 70.08)");
});

test("native variants compose and unsupported variants do not silently widen selectors", async () => {
  const css = emitContractCss(await parseContractBoundary({ contractInput: { themeSwitchStrategy: "data-theme" } }), {
    backend: "kiku-native", nativeParity: true,
    usedUtilities: ["md:hover:bg-amber-500/30", "light:accent-black/60", "@lg:peer-invalid:aria-pressed:text-[10px]",
      "data-[state=open]:odd:before:opacity-50", "[&_a:hover]:underline", "unrecognized:flex"],
  }).css;
  expect(css).toContain("@media (min-width: 768px)");
  expect(css).toContain(":hover {\n  background-color: color-mix(in oklab, oklch(76.9% 0.188 70.08) 30%, transparent);");
  expect(css).toContain('[data-theme="light"]');
  expect(css).toContain("accent-color: color-mix(in oklab, #000 60%, transparent)");
  expect(css).toContain("@container (min-width: 32rem)");
  expect(css).toContain(".peer:invalid ~ ");
  expect(css).toContain('[aria-pressed="true"] {\n  font-size: 10px;');
  expect(css).toContain('[data-state=open]:nth-child(odd)::before');
  expect(css).toContain(" a:hover {");
  expect(css).not.toContain("unrecognized");
});

test("native utility families resolve dimensional, fractional, negative and arbitrary values", async () => {
  const css = emitContractCss(await parseContractBoundary({}), {
    backend: "kiku-native", nativeParity: true,
    usedUtilities: ["border-[0.5px]", "rounded-b-[3px]", "inset-[30%]", "-z-10", "-outline-offset-4",
      "max-h-(--mobile-nav-max-height)", "bg-(--var)", "text-(--var)", "[scrollbar-gutter:stable]",
      "-translate-x-2/3", "translate-y-4", "-rotate-90", "scale-105", "text-9xl", "grid-rows-8", "w-3/7"],
  }).css;
  for (const value of ["border-width: 0.5px;", "border-bottom-right-radius: 3px;", "inset: 30%;", "z-index: -10;",
    "outline-offset: -4px;", "max-height: var(--mobile-nav-max-height);", "background-color: var(--var);",
    "color: var(--var);", "scrollbar-gutter: stable;", "translate: var(--kiku-translate-x",
    "rotate: -90deg;", "scale: 105%;", "font-size: 8rem;", "grid-template-rows: repeat(8, minmax(0, 1fr));",
    "width: calc(3 / 7 * 100%);"]) expect(css).toContain(value);
});

test("compile audit reads imported @theme tokens, reports unsupported candidates and writes nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "kiku-tailwind-parity-"));
  try {
    writeFileSync(join(dir, "app.css"), '@import "./tokens.css";');
    writeFileSync(join(dir, "tokens.css"), '@theme { --color-card: #abc; --font-serif: Georgia; --spacing-fluid: 1vw; }');
    writeFileSync(join(dir, "page.tsx"), '<div className="bg-card font-serif p-fluid unknown-state:grid product-card" />');
    const cli = join(import.meta.dir, "../src/cli.ts");
    const base = [process.execPath, cli, "compile", "page.tsx", "--backend", "kiku-native", "--theme", "app.css", "--out", "native.css"];
    const audit = Bun.spawnSync([...base, "--audit"], { cwd: dir });
    expect(audit.exitCode).toBe(0);
    expect(JSON.parse(audit.stdout.toString()).nativeReadiness).toMatchObject({
      total: 5, supported: 3, unsupported: ["product-card", "unknown-state:grid"],
    });
    expect(Bun.spawnSync(base, { cwd: dir }).exitCode).toBe(0);
    expect(audit.stdout.toString()).not.toContain("outPath");
    const css = readFileSync(join(dir, "native.css"), "utf8");
    for (const value of ["--color-card: #abc", "background-color: var(--color-card)",
      "font-family: var(--font-serif)", "padding: var(--spacing-fluid)"]) expect(css).toContain(value);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("native compile discovers class arrays and CVA literal variants without treating metadata as classes", () => {
  const dir = mkdtempSync(join(tmpdir(), "kiku-native-source-"));
  try {
    writeFileSync(join(dir, "classes.ts"), `export const button = cva("font-serif", {
      variants: { glyph: { active: "text-rose-600" } },
      defaultVariants: { glyph: "active" },
      compoundVariants: [{ glyph: "active", className: "border-b-2" }]
    });`);
    writeFileSync(join(dir, "page.tsx"), '<div className={["flex", active && "aria-pressed:opacity-25"].filter(Boolean).join(" ")} />');
    const cli = join(import.meta.dir, "../src/cli.ts");
    const audit = Bun.spawnSync([process.execPath, cli, "compile", ".", "--backend", "kiku-native", "--audit"], { cwd: dir });
    expect(audit.exitCode).toBe(0);
    expect(JSON.parse(audit.stdout.toString()).nativeReadiness).toMatchObject({
      total: 5, supported: 5, unsupported: [],
    });
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("native CSS composes in Chromium without inheriting utility implementation variables", async () => {
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ headless: true });
  try {
    const contract = await parseContractBoundary({});
    const parent = "translate-x-4 translate-y-2 rotate-45 w-12 md:w-16 2xl:w-32 border-2 border-t-red-500";
    const child = "translate-y-1 shadow-lg ring-2 ring-offset-2 ring-cyan-500";
    const css = emitContractCss(contract, {
      backend: "kiku-native", nativeParity: true, treeShake: true, minify: true,
      usedUtilities: [...parent.split(" "), ...child.split(" ")],
    }).css;
    const page = await browser.newPage({ viewport: { width: 1600, height: 720 } });
    await page.setContent(`<style>${css}</style><div id="parent" class="${parent}"><div id="child" class="${child}"></div></div>`);
    const styles = await page.evaluate(() => {
      const p = getComputedStyle(document.getElementById("parent")!);
      const c = getComputedStyle(document.getElementById("child")!);
      return { width: p.width, translate: p.translate, rotate: p.rotate, border: p.borderTopWidth, childTranslate: c.translate, shadow: c.boxShadow };
    });
    expect(styles).toMatchObject({ width: "128px", translate: "16px 8px", rotate: "45deg", border: "2px", childTranslate: "0px 4px" });
    expect(styles.shadow).toContain("0px 0px 0px 2px");
    expect(styles.shadow).toContain("0px 0px 0px 4px");
    expect(styles.shadow).toContain("0px 10px 15px -3px");
  } finally {
    await browser.close();
  }
});
