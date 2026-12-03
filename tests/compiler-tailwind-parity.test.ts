import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectNativeModuleFiles, emitContractCss, parseNativeTheme, transformSource } from "../src/compiler.ts";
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
  expect(css).toContain('[data-state="open"]:nth-child(odd)::before');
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
    "rotate: -90deg;", "--kiku-scale-x: 105%;", "--kiku-scale-y: 105%;", "scale: var(--kiku-scale-x", "font-size: 8rem;", "grid-template-rows: repeat(8, minmax(0, 1fr));",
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
    writeFileSync(join(dir, "page.test.tsx"), '<div className="bg-fuchsia-950" />');
    writeFileSync(join(dir, "helpers.spec.ts"), 'const wrapperClass = "bg-stone-950";');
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

test("native discovery follows class values and lexical bindings without scraping unrelated strings", async () => {
  const contract = await parseContractBoundary({});
  const source = `
    import { clsx as joinClasses } from "clsx";
    const chip = "shadow-sm";
    const labels = { sm: "keep this copy out of CSS" };
    const sizes: Record<string, string> = { sm: "px-2", lg: "px-8" };
    const row = { title: "last chance to order", color: "text-red-800" };
    const rows = [row, { title: "wide range of products", color: "text-blue-800" }] as const;
    const flags = { "font-bold": enabled, truncate: short };
    const pickClass = (mode: string) => {
      switch (mode) {
        case "disabled": return "opacity-50";
        default: return active ? "p-3" : pickClass(mode);
      }
    };
    const recipe = {
      variants: { tone: { warning: "bg-yellow-100" } },
      defaultVariants: { tone: "not-a-class" },
      compoundVariants: [{ tone: "also-not-a-class", class: "underline" }],
    } as const;
    const badge = cva(["rounded-lg"], recipe);
    export const FOCUS_CLASS = "focus-visible:ring-2";
    export const WORDS: Record<string, string> = { a: "some prose here", b: "order now" };
    export const SPACING: Record<"compact", string> = { compact: "gap-4" };
    function cardVariants() { return wide ? "max-w-md" : "max-w-sm"; }
    export { cardVariants };
    let surface = "border-2";
    if (active) surface = "border-red-500";
    surface += \` ring-4 \${sizes[size]}\`;
    const heading = "this headline should not be scanned";
    const payload = { label: "do not collect this either", panelClassName: "flex-wrap" };
    <Widget heading={heading} decorationClass="text-sm" classes={["flex", "items-center"]}
      className={joinClasses(chip, flags, sizes[size], surface, pickClass(mode),
        ["sr-only", ...(active ? ["text-lg"] : [])].filter(Boolean).join(" "),
        \`inline-grid bg-\${color}-500 \${pickClass(mode)} justify-center\`,
        kiku("button", undefined, "tracking-wide"))} />;
    rows.map(({ color, title }) => <span className={color}>{title}</span>);
    <div className={rows[0].color} />;
    const { color: accent } = row;
    <div className={accent} />;
    function nested() {
      const chip = "block";
      return <p className={chip}>{labels.sm}</p>;
    }
    <p className={kiku(currentRole)} />;
    const render = () => '<div title="this label stays prose" class="overflow-x-auto">Copy</div>';
  `;
  const plain = transformSource(source, "fixture.tsx", contract);
  const native = transformSource(source, "fixture.tsx", contract, { discoverClassHelpers: true });
  expect(native.code).toBe(plain.code);
  expect(native.staticFolds).toBe(1);
  expect(native.dynamicLookups).toBe(1);
  for (const token of [
    "shadow-sm", "px-2", "px-8", "text-red-800", "text-blue-800", "font-bold", "truncate",
    "opacity-50", "p-3", "bg-yellow-100", "underline", "rounded-lg", "focus-visible:ring-2",
    "gap-4", "max-w-md", "max-w-sm", "border-2", "border-red-500", "ring-4", "flex-wrap",
    "text-sm", "flex", "items-center", "sr-only", "text-lg", "inline-grid", "justify-center",
    "tracking-wide", "block", "overflow-x-auto",
  ]) expect(native.usedUtilities).toContain(token);
  for (const token of [
    "keep", "last", "chance", "wide", "products", "warning", "not-a-class", "also-not-a-class",
    "order", "now", "headline", "label", "this", "bg-", "-500",
  ]) expect(native.usedUtilities).not.toContain(token);
  expect(plain.usedUtilities).not.toContain("shadow-sm");
});

test("native CSS composes in Chromium without inheriting utility implementation variables", async () => {
  const { KikuOracleEngine } = await import("../src/oracle.ts");
  const engine = new KikuOracleEngine();
  const browser = await engine.ensureBrowser();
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
    await engine.close();
  }
});

test("B1/B2/B3 & hardening regressions: breadth order, comma variants, contract precedence, quoting, calc, url breakout, and test exclusion", async () => {
  // B1: shorthand -> axis -> side ordering in real Chromium
  const { KikuOracleEngine } = await import("../src/oracle.ts");
  const engine = new KikuOracleEngine();
  const browser = await engine.ensureBrowser();
  try {
    const baseContract = await parseContractBoundary({});
    const themeCss = `@custom-variant hocus (&:hover, &:focus);`;
    const dir = mkdtempSync(join(tmpdir(), "kiku-b123-"));
    try {
      const themePath = join(dir, "theme.css");
      writeFileSync(themePath, themeCss);
      const designMdPath = join(dir, "DESIGN.md");
      writeFileSync(designMdPath, "---\nrounded:\n  lg: 20px\ntypography:\n  sm:\n    fontSize: 15px\n    lineHeight: 1.6\n---\n");
      const themedContract = await parseContractBoundary({ designMdPath, themeCssPath: themePath });
      // Attach native theme variants
      const nativeTheme = parseNativeTheme(themePath);
      const fullContract = { ...themedContract, theme: nativeTheme };

      const utilities = [
        "px-3", "pl-9", "py-8", "pt-4", "rounded-lg", "rounded-t-none",
        "[&_p,li]:mt-8", "[p,li]:mt-4", "[&::before,&::after]:opacity-50",
        "hocus:first:underline", "text-sm", "data-[size=2]:p-2", "w-[calc(100%-1rem)]",
        "bg-[url(a');}body{display:none}x')]",
      ];
      const css = emitContractCss(fullContract, {
        backend: "kiku-native", nativeParity: true, treeShake: true, usedUtilities: utilities,
      }).css;

      // B2: no global li leak, no :is() wrapping pseudo-elements, custom variant applies :first-child to both branches
      expect(css).not.toMatch(/(?<!\\),\s*li\b/);
      expect(css).toContain('.\\[\\&_p\\,li\\]\\:mt-8 p, .\\[\\&_p\\,li\\]\\:mt-8 li');
      expect(css).not.toMatch(/:is\([^)]*::/);
      expect(css).toContain("::before");
      expect(css).toContain("::after");
      expect(css).toMatch(/:hover:first-child[\s\S]*:focus:first-child/);
      // Hardening: quoted attr selector, spaced calc(), rejected unquoted url() CSS breakout
      expect(css).toContain('[data-size="2"]');
      expect(css).toContain("calc(100% - 1rem)");
      expect(css).not.toContain("body{display:none}");
      // N3: arbitrary [&::before]:p-2 must NOT inject content: ""
      const arbPseudoCss = emitContractCss(baseContract, {
        backend: "kiku-native", nativeParity: true, treeShake: true,
        usedUtilities: [
          "[&::before]:p-2", "before:px-3", "before:pl-9", "before:py-8", "before:pt-4",
          "border-x-2", "border-l-8", "border-y-4", "border-t-0",
          "rounded-sm", "rounded-md", "rounded-lg", "rounded-xl", "rounded-2xl",
          "overscroll-none", "overscroll-x-auto", "scale-50", "scale-x-75", "scale-[1.1_0.9]", "scale-[1.7]",
          "flex", "flex-row-reverse", "flex-wrap-reverse", "justify-start", "justify-end", "items-end",
          "self-start", "self-end", "content-start", "content-end", "justify-items-start", "w-[500px]", "w-[20px]", "h-[20px]", "h-40",
          "w-[calc(100%-var(--x))]", "w-[calc((100%-1rem)/2)]", "w-[calc(100%-(1rem+2px))]", "w-[calc(100%+-1rem)]",
          "h-[calc(100vh-var(--header-height))]", "w-[calc(10rem+var(--x))]", "w-[calc(100px-var(--x))]", "w-[calc(100vw-calc(1rem+2px))]",
          "bg-[\\75rl(a');}body{display:none}x')]", "bg-[u\\72l(a');}body{display:none}x')]",
          "w-[\\ffffff]", "content-['\\ffffff']",
        ],
      }).css;
      expect(arbPseudoCss).not.toContain("body{display:none}");
      expect(arbPseudoCss).toContain("calc(100% - var(--x))");
      expect(arbPseudoCss).toContain("calc((100% - 1rem)/2)");
      expect(arbPseudoCss).toContain("calc(100% - (1rem + 2px))");
      expect(arbPseudoCss).toContain("calc(100% + -1rem)");
      expect(arbPseudoCss).toContain("calc(100vh - var(--header-height))");
      expect(arbPseudoCss).toContain("calc(10rem + var(--x))");
      expect(arbPseudoCss).toContain("calc(100px - var(--x))");
      expect(arbPseudoCss).toContain("calc(100vw - calc(1rem + 2px))");
      expect(arbPseudoCss).toContain("justify-content: flex-start;");
      expect(arbPseudoCss).toContain("justify-content: flex-end;");
      expect(arbPseudoCss).toContain("align-items: flex-end;");
      expect(arbPseudoCss).toContain("align-self: flex-start;");
      expect(arbPseudoCss).toContain("align-self: flex-end;");
      expect(arbPseudoCss).toContain("align-content: flex-start;");
      expect(arbPseudoCss).toContain("align-content: flex-end;");
      expect(arbPseudoCss).toContain("justify-items: start;");

      // B3: explicit DESIGN.md contract values beat built-in Tailwind defaults (including when equal to contract.ts defaults!)
      expect(css).toContain("20px");
      expect(css).toContain("15px");
      const eqDesignPath = join(dir, "DESIGN-eq.md");
      writeFileSync(eqDesignPath, "---\nrounded:\n  lg: 12px\ntypography:\n  sm:\n    fontSize: 14px\n    lineHeight: 1.45\n---\n");
      const eqContract = await parseContractBoundary({ designMdPath: eqDesignPath });
      const eqCss = emitContractCss(eqContract, {
        backend: "kiku-native", nativeParity: true, treeShake: true, usedUtilities: ["rounded-lg", "text-sm"],
      }).css;
      expect(eqCss).toContain("border-radius: 12px;");
      expect(eqCss).toContain("var(--kiku-leading, 1.45)");

      // Chromium computed-style verification for B1 + B2 + B3 (custom DESIGN.md)
      const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
      await page.setContent(`
        <style>${css}</style>
        <div id="pad" class="px-3 pl-9 py-8 pt-4 rounded-lg rounded-t-none text-sm"></div>
        <div id="rad" class="rounded-lg"></div>
        <div id="scope" class="[&_p,li]:mt-8"><p id="in-p">in</p><li id="in-li">in</li></div>
        <ul id="outside"><li id="out-li">out</li></ul>
        <div id="attr" class="data-[size=2]:p-2" data-size="2"></div>
        <div id="calc" class="w-[calc(100%-1rem)]"></div>
        <div id="pseudo" class="[&::before,&::after]:opacity-50"></div>
      `);
      const measured = await page.evaluate(() => {
        const pad = getComputedStyle(document.getElementById("pad")!);
        const rad = getComputedStyle(document.getElementById("rad")!);
        const inP = getComputedStyle(document.getElementById("in-p")!);
        const inLi = getComputedStyle(document.getElementById("in-li")!);
        const outLi = getComputedStyle(document.getElementById("out-li")!);
        const attr = getComputedStyle(document.getElementById("attr")!);
        const calc = getComputedStyle(document.getElementById("calc")!);
        return {
          pl: pad.paddingLeft,
          pt: pad.paddingTop,
          tlr: pad.borderTopLeftRadius,
          blr: pad.borderBottomLeftRadius,
          fontSize: pad.fontSize,
          customLg: rad.borderTopLeftRadius,
          inPMt: inP.marginTop,
          inLiMt: inLi.marginTop,
          outLiMt: outLi.marginTop,
          attrP: attr.paddingTop,
          calcW: calc.width,
        };
      });
      expect(measured).toMatchObject({
        pl: "36px",
        pt: "16px",
        tlr: "0px",
        blr: "20px",
        fontSize: "15px",
        customLg: "20px",
        inPMt: "32px",
        inLiMt: "32px",
        outLiMt: "0px",
        attrP: "8px",
      });
      expect(parseFloat(measured.calcW)).toBeGreaterThan(700);

      // F1 + F2 + N1 + N3 + N6 on uncustomized baseContract (separate stylesheet so defaults do not shadow custom DESIGN.md)
      await page.setContent(`
        <style>${arbPseudoCss}</style>
        <div id="r-sm" class="rounded-sm"></div>
        <div id="r-md" class="rounded-md"></div>
        <div id="r-lg" class="rounded-lg"></div>
        <div id="r-xl" class="rounded-xl"></div>
        <div id="r-2xl" class="rounded-2xl"></div>
        <div id="calc-var" style="--x: 100px" class="w-[calc(100%-var(--x))]"></div>
        <div id="arb-before" class="[&::before]:p-2"></div>
        <div id="b-pad" class="before:px-3 before:pl-9 before:py-8 before:pt-4"></div>
        <div id="b-width" class="border-x-2 border-l-8 border-y-4 border-t-0"></div>
        <div id="os" class="overscroll-none overscroll-x-auto"></div>
        <div id="sc" class="scale-50 scale-x-75"></div>
        <div id="sc-pair" class="scale-[1.1_0.9]"></div>
        <div id="sc-arb" class="scale-[1.7] scale-x-75"></div>
        <div id="calc-vh" style="--header-height: 60px" class="h-[calc(100vh-var(--header-height))]"></div>
        <div id="rev-end" class="flex flex-row-reverse justify-end w-[500px]"><div id="rev-end-c" class="w-[20px] h-[20px]"></div></div>
        <div id="rev-start" class="flex flex-row-reverse justify-start w-[500px]"><div id="rev-start-c" class="w-[20px] h-[20px]"></div></div>
        <div id="wrap-end" class="flex flex-wrap-reverse items-end h-40 w-[500px]"><div id="wrap-end-c" class="w-[20px] h-[20px]"></div></div>
      `);
      const defaultChecks = await page.evaluate(() => {
        const calcVar = getComputedStyle(document.getElementById("calc-var")!);
        const calcVh = getComputedStyle(document.getElementById("calc-vh")!);
        const arbBefore = getComputedStyle(document.getElementById("arb-before")!, "::before");
        const bPad = getComputedStyle(document.getElementById("b-pad")!, "::before");
        const bWidth = getComputedStyle(document.getElementById("b-width")!);
        const os = getComputedStyle(document.getElementById("os")!);
        const sc = getComputedStyle(document.getElementById("sc")!);
        const scPair = getComputedStyle(document.getElementById("sc-pair")!);
        const scArb = getComputedStyle(document.getElementById("sc-arb")!);
        const relX = (pId: string, cId: string) => Math.round(document.getElementById(cId)!.getBoundingClientRect().left - document.getElementById(pId)!.getBoundingClientRect().left);
        const relY = (pId: string, cId: string) => Math.round(document.getElementById(cId)!.getBoundingClientRect().top - document.getElementById(pId)!.getBoundingClientRect().top);
        return {
          sm: getComputedStyle(document.getElementById("r-sm")!).borderTopLeftRadius,
          md: getComputedStyle(document.getElementById("r-md")!).borderTopLeftRadius,
          lg: getComputedStyle(document.getElementById("r-lg")!).borderTopLeftRadius,
          xl: getComputedStyle(document.getElementById("r-xl")!).borderTopLeftRadius,
          "2xl": getComputedStyle(document.getElementById("r-2xl")!).borderTopLeftRadius,
          calcVarW: calcVar.width,
          calcVhH: calcVh.height,
          arbBeforeContent: arbBefore.content,
          bPadL: bPad.paddingLeft,
          bPadT: bPad.paddingTop,
          bLeftW: bWidth.borderLeftWidth,
          bTopW: bWidth.borderTopWidth,
          osX: os.overscrollBehaviorX,
          osY: os.overscrollBehaviorY,
          scale: sc.scale,
          scalePair: scPair.scale,
          scaleArb: scArb.scale,
          revEndX: relX("rev-end", "rev-end-c"),
          revStartX: relX("rev-start", "rev-start-c"),
          wrapEndY: relY("wrap-end", "wrap-end-c"),
        };
      });
      expect(defaultChecks).toMatchObject({
        sm: "4px",
        md: "6px",
        lg: "8px",
        xl: "12px",
        "2xl": "16px",
        calcVhH: "540px",
        arbBeforeContent: "none",
        bPadL: "36px",
        bPadT: "16px",
        bLeftW: "8px",
        bTopW: "0px",
        osX: "auto",
        osY: "none",
        scale: "0.75 0.5",
        scalePair: "1.1 0.9",
        scaleArb: "1.7",
        revEndX: 0,
        revStartX: 480,
        wrapEndY: 0,
      });
      expect(parseFloat(defaultChecks.calcVarW)).toBeGreaterThan(600);
      expect(parseFloat(defaultChecks.calcVarW)).toBeLessThan(710);

      // Out-of-range CSS escape must never abort CLI compile or --audit
      const badEscPath = join(dir, "bad-escape.tsx");
      writeFileSync(badEscPath, '<div className="w-[\\ffffff] content-[\'\\ffffff\'] flex" />');
      const cli = join(import.meta.dir, "../src/cli.ts");
      expect(Bun.spawnSync([process.execPath, cli, "compile", badEscPath, "--backend", "kiku-native", "--audit"], { cwd: dir }).exitCode).toBe(0);
      expect(Bun.spawnSync([process.execPath, cli, "compile", badEscPath, "--backend", "kiku-native", "--out", "esc.css"], { cwd: dir }).exitCode).toBe(0);

      // Test-file exclusion in collectNativeModuleFiles
      writeFileSync(join(dir, "real.ts"), 'export const cls = "p-4";');
      writeFileSync(join(dir, "real.test.ts"), 'export const fake = "not-a-real-utility";');
      const found = collectNativeModuleFiles(dir);
      expect(found.some((f) => f.endsWith("real.ts"))).toBe(true);
      expect(found.some((f) => f.endsWith("real.test.ts"))).toBe(false);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  } finally {
    await engine.close();
  }
});

test("B1 regression: native class discovery stays linear on self-referencing writes, mutual writes, and DAG chains", async () => {
  const contract = await parseContractBoundary({});
  const selfWrites = Array.from({ length: 16 }, (_, i) => `if (p.f${i}) cls = cn(cls, "p-${i + 1}");`).join("\n");
  const mutualWrites = Array.from({ length: 10 }, (_, i) => `if (p.m${i}) { a = b + " mt-${i + 1}"; b = a + " mb-${i + 1}"; }`).join("\n");
  const dagLinks = Array.from({ length: 24 }, (_, i) => `const d${i + 1} = cn(d${i}, d${i}, "gap-${(i % 4) + 1}");`).join("\n");
  const source = `
    export function Card(p: Record<string, boolean>) {
      let cls = "flex";
      ${selfWrites}
      let a = "grid", b = "block";
      ${mutualWrites}
      const d0 = "text-sm";
      ${dagLinks}
      return <div className={cn(cls, a, b, d24)} />;
    }
  `;
  const start = performance.now();
  const res = transformSource(source, "perf.tsx", contract, { discoverClassHelpers: true });
  const elapsedMs = performance.now() - start;
  expect(elapsedMs).toBeLessThan(1000);
  expect(res.usedUtilities).toContain("flex");
  expect(res.usedUtilities).toContain("p-16");
  expect(res.usedUtilities).toContain("mt-10");
  expect(res.usedUtilities).toContain("mb-10");
  expect(res.usedUtilities).toContain("text-sm");
  expect(res.usedUtilities).toContain("gap-4");
});

test("native class discovery bounds branching property paths from 12 self-writes", async () => {
  const contract = await parseContractBoundary({});
  const selfWrites = Array.from({ length: 12 }, (_, i) => `x = x.k${i + 1};`).join("\n");
  const source = `
    let x = { k12: "flex" };
    ${selfWrites}
    const other = { card: "grid" };
    export const card = <div className={cn(x, other.card)} />;
  `;
  const start = performance.now();
  const result = transformSource(source, "branching.tsx", contract, { discoverClassHelpers: true });
  expect(performance.now() - start).toBeLessThan(100);
  expect(result.usedUtilities).toContain("flex");
  expect(result.usedUtilities).toContain("grid");
});

test("native class discovery never drops keys from large static or reassigned style maps (>32 keys)", async () => {
  const contract = await parseContractBoundary({});
  const padEntries = Array.from({ length: 60 }, (_, i) => `k${i}: "p-[${i + 1}px]"`).join(", ");
  const marEntries = Array.from({ length: 60 }, (_, i) => `k${i}: "m-[${i + 1}px]"`).join(", ");
  const topEntries = Array.from({ length: 45 }, (_, i) => `k${i}: "top-[${i + 1}px]"`).join(", ");
  const uses = Array.from({ length: 60 }, (_, i) => `<i className={s.k${i}} />`).join("\n");
  const branchWrites = Array.from({ length: 45 }, (_, i) => `if (p.b${i}) cls = topMap.k${i};`).join("\n");
  const source = `
    const light = { ${padEntries} };
    const dark = { ${marEntries} };
    const topMap = { ${topEntries} };
    const selfInit = () => {
      var x: any = x.k0 || x.k1 || x.k2 || x.k3 || x.k4 || x.k5 || "flex";
      return <span className={x} />;
    };
    export function MapGrid(p: Record<string, boolean>) {
      let s = light;
      if (p.isDark) s = dark;
      let cls = "";
      ${branchWrites}
      return <div className={cls}>${uses}</div>;
    }
  `;
  const start = performance.now();
  const result = transformSource(source, "large-map.tsx", contract, { discoverClassHelpers: true });
  expect(performance.now() - start).toBeLessThan(200);
  for (let i = 0; i < 60; i++) {
    expect(result.usedUtilities).toContain(`p-[${i + 1}px]`);
    expect(result.usedUtilities).toContain(`m-[${i + 1}px]`);
  }
  for (let i = 0; i < 45; i++) {
    expect(result.usedUtilities).toContain(`top-[${i + 1}px]`);
  }
  expect(result.usedUtilities).toContain("flex");
});

test("native readiness identifies truncated paths and property writes at their source lines", () => {
  const cwd = mkdtempSync(join(tmpdir(), "kiku-unresolved-"));
  try {
    const source = [
      "const deep = {};",
      "cn(deep.a.b.c.d.e.f.g.h.i);",
      "let loop = {};",
      Array.from({ length: 36 }, (_, i) => `loop = loop.k${i};`).join(" "),
      "cn(loop);",
      "const map = {};",
      'map.a = "p-4";',
      "map[k] = loadClass();",
      "map.b = fromServer();",
      "cn(map[selected]);",
      'const metadata = {}; metadata[k] = "unrelated";',
    ].join("\n");
    writeFileSync(join(cwd, "page.tsx"), source);
    const base = [process.execPath, join(import.meta.dir, "../src/cli.ts"), "compile", "page.tsx", "--backend=kiku-native"];
    const audit = Bun.spawnSync([...base, "--audit"], { cwd });
    expect(audit.exitCode).toBe(0);
    expect(audit.stderr.toString()).toContain("extraction is incomplete");
    expect(JSON.parse(audit.stdout.toString()).nativeReadiness).toMatchObject({
      total: 1, supported: 1, complete: false, unresolved: [
        { file: "page.tsx", line: 2, reason: "depth-cap" },
        { file: "page.tsx", line: 4, reason: "cyclic-cap" },
        { file: "page.tsx", line: 8, reason: "dynamic-property-write" },
        { file: "page.tsx", line: 9, reason: "dynamic-property-write" },
      ],
    });
    for (const flags of [["--strict", "--audit"], ["--strict", "--out=app.css"]]) {
      const result = Bun.spawnSync([...base, ...flags], { cwd });
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain("extraction is incomplete");
      expect(JSON.parse(result.stdout.toString()).backend).toBe("kiku-native");
    }
    expect(readFileSync(join(cwd, "app.css"), "utf8")).toContain(".p-4");
    writeFileSync(join(cwd, "page.tsx"), 'const map = {}; map.a = "p-4"; map.b = loadClass(); cn(map.a);');
    const complete = Bun.spawnSync([...base, "--strict", "--audit"], { cwd });
    expect(complete.stderr.toString()).toBe("");
    expect(complete.exitCode).toBe(0);
    expect(JSON.parse(complete.stdout.toString()).nativeReadiness).toMatchObject({ complete: true, unresolved: [], total: 1 });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
