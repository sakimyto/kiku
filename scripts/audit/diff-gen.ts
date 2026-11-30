// Seeded input generators for the differential harness. Effort goes where the rewrite is riskiest:
// the hand-written TSX scanner, class ordering, colour parsing and contract hashing.
import type { Rng } from "./diff-core.ts";

// ---------- class tokens ----------
const BASE_UTILS = [
  "p-2", "p-4", "px-2", "py-1", "m-2", "mt-4", "-mt-2", "gap-2", "flex", "inline-flex", "grid", "block", "hidden", "inline-block",
  "items-center", "justify-between", "w-full", "h-10", "min-h-11", "min-w-11", "max-w-prose", "w-[calc(100%-2rem)]", "size-11",
  "rounded-md", "rounded-lg", "rounded-sm", "border", "border-2", "border-border-default", "shadow", "overflow-hidden", "truncate",
  "bg-surface-canvas", "bg-surface-card", "bg-surface-accent", "text-ink-primary", "text-ink-secondary", "text-ink-muted",
  "text-ink-faint", "text-ink-on-accent", "bg-white", "bg-black", "text-gray-400", "bg-red-500", "text-[#777777]", "bg-[#ffffff]",
  "bg-[rgb(1,2,3)]", "text-[13px]", "text-sm", "text-lg", "font-bold", "leading-tight", "opacity-50", "opacity-90",
  "absolute", "relative", "fixed", "sticky", "top-0", "inset-0", "z-10", "z-50", "z-[999]", "layer-modal", "layer-popover",
  "transition", "duration-200", "duration-[1200ms]", "ease-out", "animate-spin", "outline-none", "outline-2", "ring-2",
  "!p-2", "!bg-red-500", "k-button", "k-button--variant-primary", "sr-only", "cursor-pointer", "select-none", "space-y-2",
  "grid-cols-2", "col-span-2", "aspect-square", "object-cover", "whitespace-nowrap", "line-clamp-2", "underline", "uppercase",
  "kiku-ignore", "kiku-allow-overflow", "text-ink-primary/80", "bg-surface-card/50", "[mask:none]", "group", "peer",
];
const VARIANTS = [
  "hover:", "focus:", "focus-visible:", "active:", "disabled:", "dark:", "light:", "md:", "sm:", "lg:", "xl:", "2xl:",
  "group-hover:", "peer-checked:", "aria-expanded:", "data-[state=open]:", "motion-safe:", "motion-reduce:", "rtl:", "ltr:",
  "[&_li]:", "[&_li>span]:", "[&>*]:", "[&:hover]:", "first:", "last:", "odd:", "placeholder:", "before:", "after:",
  "open:", "print:", "supports-[display:grid]:", "max-md:", "min-[600px]:", "*:", "has-[:checked]:",
];

export function classToken(r: Rng): string {
  let t = r.pick(BASE_UTILS);
  const nv = r.pick([0, 0, 0, 1, 1, 2, 3]);
  for (let i = 0; i < nv; i++) t = r.pick(VARIANTS) + t;
  if (r.bool(0.04)) t = t.toUpperCase();
  return t;
}

export function classList(r: Rng, lo = 1, hi = 9): string {
  const n = r.int(lo, hi);
  const toks = Array.from({ length: n }, () => classToken(r));
  if (r.bool(0.2) && toks.length) toks.push(toks[0]!);
  const sep = () => r.pick([" ", " ", " ", "  ", "\t", "\n", "\n    ", "\r\n"]);
  return (r.bool(0.15) ? sep() : "") + toks.join(sep()) + (r.bool(0.15) ? sep() : "");
}

// ---------- CSS colours ----------
const NAMED = ["red", "white", "black", "transparent", "rebeccapurple", "currentcolor", "Navy", "  teal  ", "notacolor"];
export function cssColor(r: Rng): string {
  const num = (lo: number, hi: number) => (r.bool(0.85) ? r.int(lo, hi) : r.pick([-1, 300, 1.5, 0.5, 1e3, -30, 720, 255.5]));
  const pct = () => `${num(0, 100)}%`;
  const alpha = () => r.pick(["", ` / ${r.pick(["0.5", "50%", "1", "0", "1.5", "-0.2", ".25"])}`]);
  const hue = () => `${r.pick(["", "-"])}${num(0, 360)}${r.pick(["", "", "deg", "rad", "turn", "grad"])}`;
  const hex = () => "#" + Array.from({ length: r.pick([3, 4, 6, 8, 5, 6]) }, () => r.pick([..."0123456789abcdefABCDEF", "g", "z"])).join("");
  switch (r.int(0, 9)) {
    case 0: case 1: return hex();
    case 2: return `rgb(${num(0, 255)}, ${num(0, 255)}, ${num(0, 255)})`;
    case 3: return `rgba(${num(0, 255)},${num(0, 255)},${num(0, 255)},${r.pick(["0.5", "1", "2", "-1", "1..2", "50%"])})`;
    case 4: return `rgb(${num(0, 255)} ${num(0, 255)} ${num(0, 255)}${alpha()})`;
    case 5: return `hsl(${hue()}, ${pct()}, ${pct()})`;
    case 6: return `hsla(${hue()} ${pct()} ${pct()}${alpha()})`;
    case 7: return `oklch(${r.pick(["0.5", "0.98", "1.5", "50%", "0", "1"])} ${r.pick(["0.2", "0", "0.4", "-0.1"])} ${hue()}${alpha()})`;
    case 8: return r.pick(NAMED);
    default: return r.pick(["rgb(1..2, 0, 0)", "hsl(1..2, 50%, 50%)", "#gggggg", "", "rgb(0,0,0", "oklch(0.5 0.2 -30)", "rgb(300, 0, 0)", "oklch(1.5 0.2 720)", "rgb(100, 123, 125)", "color(srgb 1 0 0)", "lab(50% 20 30)", "var(--x)"]);
  }
}

export function rgba(r: Rng): { r: number; g: number; b: number; a: number } {
  const ch = () => (r.bool(0.9) ? r.int(0, 255) : r.pick([-30, 300, 255.4, 0.5]));
  return { r: ch(), g: ch(), b: ch(), a: r.bool(0.7) ? 1 : r.pick([0, 0.5, 0.25, 1.5, -0.5, 0.999]) };
}

// ---------- contracts ----------
const SURFACES = ["canvas", "card", "accent", "raised", "sunken", "danger"];
const INKS = ["primary", "secondary", "muted", "faint", "on-accent", "danger"];
const PALETTE_LIGHT = ["#ffffff", "#f4f4f5", "#1d4ed8", "#fafafa", "#e4e4e7", "#b91c1c", "#777777", "#0f172a"];
const PALETTE_INK = ["#09090b", "#3f3f46", "#52525b", "#a1a1aa", "#ffffff", "#991b1b", "#777777", "#6b7280"];

export interface ContractSpec {
  readonly designMd?: string;
  readonly themeCss?: string;
  readonly input?: Record<string, unknown>;
}

function permute<T extends Record<string, unknown>>(r: Rng, o: T): T {
  return Object.fromEntries(r.shuffle(Object.entries(o))) as T;
}

export function contractInput(r: Rng): Record<string, unknown> {
  const surfaces: Record<string, unknown> = {};
  for (const s of r.some(SURFACES, 1, 4)) surfaces[s] = r.bool(0.8) ? r.pick(PALETTE_LIGHT) : { light: r.pick(PALETTE_LIGHT), dark: r.pick(PALETTE_INK) };
  const inks: Record<string, unknown> = {};
  for (const s of r.some(INKS, 1, 4)) inks[s] = r.bool(0.8) ? r.pick(PALETTE_INK) : { light: r.pick(PALETTE_INK), dark: r.pick(PALETTE_LIGHT) };
  const roles: Record<string, unknown> = {};
  for (const role of r.some(["button", "card", "badge", "toolbar", "constructor", "toString", "x-y"], 1, 3)) {
    const variants: Record<string, Record<string, string[]>> = {};
    for (const vk of r.some(["variant", "size", "tone"], 0, 2)) {
      variants[vk] = {};
      for (const vv of r.some(["primary", "ghost", "md", "sm", "neutral", "valueOf"], 1, 3)) variants[vk]![vv] = classList(r, 1, 3).trim().split(/\s+/);
    }
    const recipe: Record<string, unknown> = { base: classList(r, 1, 5).trim().split(/\s+/) };
    if (Object.keys(variants).length) recipe.variants = variants;
    if (Object.keys(variants).length && r.bool(0.5)) {
      const vk = Object.keys(variants)[0]!;
      recipe.defaultVariants = { [vk]: Object.keys(variants[vk]!)[0]! };
    }
    if (r.bool(0.3)) recipe.ownedProperties = r.some(["background", "color", "border-radius", "layer", "motion", "padding"], 1, 3);
    roles[role] = recipe;
  }
  const out: Record<string, unknown> = { surfaces: permute(r, surfaces), inks: permute(r, inks), roles: permute(r, roles) };
  if (r.bool(0.3)) out.borders = { default: r.pick(PALETTE_LIGHT) };
  if (r.bool(0.3)) out.defaultTheme = r.pick(["light", "dark"]);
  if (r.bool(0.25)) out.themeSwitchStrategy = r.pick(["class", "attribute", "media"]);
  if (r.bool(0.25)) out.layers = r.pick([["base", "sticky", "popover", "modal", "toast"], ["base", "modal"]]);
  if (r.bool(0.2)) out.motion = { reducedMotion: r.pick(["instant", "opacity-only"]) };
  if (r.bool(0.2)) out.contrast = { normalTextMin: r.pick([4.5, 7]) };
  if (r.bool(0.2)) out.aesthetics = { enabled: r.bool(), maxPrimaryCtaPerViewport: r.int(1, 3) };
  return permute(r, out);
}

export function designMd(r: Rng): string {
  const colors = [
    `  surface-canvas: "${r.pick(PALETTE_LIGHT)}"`, `  surface-card: "${r.pick(PALETTE_LIGHT)}"`, `  ink-primary: "${r.pick(PALETTE_INK)}"`,
    `  ink-muted: "${r.pick(PALETTE_INK)}"`, `  border-default: "${r.pick(PALETTE_LIGHT)}"`,
  ];
  const sp = r.some(["  sm: 8px", "  md: 16px", "  lg: 24px", "  xl: 40px"], 1, 4);
  const rd = r.some(["  sm: 4px", "  md: 8px", "  lg: 12px"], 0, 3);
  return [
    "---", `name: Gen ${r.int(0, 999)}`, "colors:", ...r.shuffle(colors).slice(0, r.int(2, 5)),
    "typography:", "  body-md:", `    fontSize: ${r.pick(["14px", "16px"])}`, "    lineHeight: 1.5",
    ...(rd.length ? ["rounded:", ...rd] : []), "spacing:", ...sp, "---", "", "## Overview", "Generated.",
  ].join(r.bool(0.1) ? "\r\n" : "\n");
}

export function themeCss(r: Rng): string {
  const decl = (k: string, pal: string[]) => `  --color-${k}: ${r.pick(pal)};`;
  const light = [decl("surface-canvas", PALETTE_LIGHT), decl("surface-card", PALETTE_LIGHT), decl("ink-primary", PALETTE_INK), decl("ink-secondary", PALETTE_INK)];
  const dark = [decl("surface-canvas", PALETTE_INK), decl("ink-primary", PALETTE_LIGHT)];
  const radius = r.bool(0.5) ? [`  --radius-md: ${r.pick(["6px", "8px", "10px"])};`] : [];
  const spacing = r.bool(0.4) ? [`  --spacing: ${r.pick(["0.25rem", "4px"])};`] : [];
  const darkSel = r.pick([".dark", '[data-theme="dark"]', "@media (prefers-color-scheme: dark) { :root", ":root.dark"]);
  const darkBlock = darkSel.startsWith("@media") ? `${darkSel} {\n${dark.join("\n")}\n} }` : `${darkSel} {\n${dark.join("\n")}\n}`;
  return [`@import "tailwindcss";`, "", "@theme {", ...(r.bool(0.5) ? ["  --color-*: initial;"] : []), ...r.shuffle(light), ...radius, ...spacing, "}", "", ...(r.bool(0.7) ? [darkBlock] : [])].join("\n");
}

export function contractSpec(r: Rng): ContractSpec {
  const kind = r.int(0, 3);
  if (kind === 0) return { input: contractInput(r) };
  if (kind === 1) return { designMd: designMd(r), input: contractInput(r) };
  if (kind === 2) return { themeCss: themeCss(r), input: contractInput(r) };
  return { designMd: designMd(r), themeCss: themeCss(r), input: r.bool(0.5) ? contractInput(r) : undefined };
}

// ---------- TSX: aimed at the hand-written scanner ----------
export interface TsxOpts { readonly roles: readonly string[] }

const TAGS = ["div", "span", "button", "a", "p", "label", "section", "ul", "li", "nav", "header", "Foo", "Foo.Bar", "kiku-dialog", "svg", "input", "img"];
const VOID = new Set(["input", "img"]);

function q(r: Rng, s: string): string {
  return r.bool(0.8) ? `"${s.replace(/"/g, "'")}"` : `'${s.replace(/'/g, '"')}'`;
}

function classAttrValue(r: Rng, o: TsxOpts): string {
  const cls = () => classList(r, 1, 6);
  switch (r.int(0, 15)) {
    case 0: case 1: case 2: return q(r, cls().replace(/[\r\n]+\s*/g, " "));
    case 3: return q(r, cls()); // may be multi-line
    case 4: return `"${classToken(r)}\n  ${classToken(r)} ${classToken(r)}"`;
    case 5: return `{"${classToken(r)} ${classToken(r)}"}`;
    case 6: return `{\`${cls().replace(/`/g, "")}\`}`;
    case 7: return `{\`${classToken(r)} \${${r.pick(["active", "isOpen"])} ? "${classToken(r)}" : "${classToken(r)}"} ${classToken(r)}\`}`;
    case 8: return `{${r.pick(["cn", "clsx", "twMerge", "cx", "classNames"])}(${helperArgs(r)})}`;
    case 9: return `{${kikuCall(r, o)}}`;
    case 10: return `"${classToken(r)}\\${r.pick(["n", "t", '"', "\\", ""])}${classToken(r)}"`; // backslash in JSX attr string
    case 11: return `"${classToken(r)} &amp; ${classToken(r)} &#x27;"`;
    case 12: return `{active ? "${classToken(r)}" : "${classToken(r)}"}`;
    case 13: return `{"${classToken(r)}" + " " + extra}`;
    case 14: return `{props.className}`;
    default: return `"${classToken(r)}\r\n${classToken(r)}"`;
  }
}

function helperArgs(r: Rng): string {
  const parts: string[] = [];
  for (let i = 0, n = r.int(1, 4); i < n; i++) {
    switch (r.int(0, 6)) {
      case 0: parts.push(q(r, classList(r, 1, 3).replace(/\s+/g, " ").trim())); break;
      case 1: parts.push(`${r.pick(["active", "isOpen", "props.on"])} && "${classToken(r)}"`); break;
      case 2: parts.push(`${r.pick(["active", "x > 1"])} ? "${classToken(r)}" : "${classToken(r)}"`); break;
      case 3: parts.push(`{ "${classToken(r)}": ${r.pick(["active", "true", "!isOpen"])}, ${q(r, classToken(r))}: false }`); break;
      case 4: parts.push(`[${q(r, classToken(r))}, ${q(r, classToken(r))}]`); break;
      case 5: parts.push(r.pick(["className", "props.className", "undefined", "null", "false"])); break;
      default: parts.push(`\`${classToken(r)} \${v}\``);
    }
  }
  return parts.join(r.pick([", ", ",\n    ", ","]));
}

export function kikuCall(r: Rng, o: TsxOpts): string {
  const role = r.bool(0.85) ? r.pick(o.roles) : r.pick(["missing", "constructor", "toString"]);
  const roleArg = r.bool(0.9) ? q(r, role) : "role";
  const vals = ["primary", "ghost", "md", "sm", "neutral", "nope"];
  let variants = "";
  switch (r.int(0, 5)) {
    case 0: break;
    case 1: variants = `, {}`; break;
    case 2: variants = `, { variant: ${q(r, r.pick(vals))} }`; break;
    case 3: variants = `, { variant: ${q(r, r.pick(vals))}, size: ${q(r, r.pick(vals))} }`; break;
    case 4: variants = `, { variant: ${r.pick(["v", "props.variant", "active ? \"primary\" : \"ghost\""])} }`; break;
    default: variants = `, { "variant": ${q(r, r.pick(vals))}, }`;
  }
  let extras = "";
  if (r.bool(0.5)) extras = (variants ? "" : ", {}") + `, ${q(r, classToken(r))}` + (r.bool(0.3) ? `, ${r.pick([`"${classToken(r)}"`, "active && \"p-2\"", "extra", "`m-2`", "false"])}` : "");
  return `kiku(${roleArg}${variants}${extras}${r.bool(0.1) ? " /* c */" : ""})`;
}

function attrs(r: Rng, o: TsxOpts, tag: string): string {
  const out: string[] = [];
  if (r.bool(0.85)) out.push(`${r.bool(0.92) ? "className" : "class"}=${classAttrValue(r, o)}`);
  if (r.bool(0.2)) out.push(`style={{ ${r.pick(["color: \"red\"", "padding: 4, margin: \"0 auto\"", "zIndex: 9999", "backgroundColor: \"#777\"", "...s", "position: \"fixed\", top: 0", "fontSize: `${n}px`"])} }}`);
  if (r.bool(0.15)) out.push(`{...${r.pick(["props", "rest"])}}`);
  if (tag === "button" || r.bool(0.1)) out.push(r.pick(["onClick={() => { if (a) { b({ c: 1 }); } }}", 'type="button"', "disabled", "aria-label=\"Close\"", "onClick={() => setOpen((v) => !v)}"]));
  if (r.bool(0.15)) out.push(r.pick(['role="dialog"', 'aria-haspopup="menu"', 'aria-expanded={open}', 'data-kiku-src="X.tsx:1"', 'href="#"', 'id="a-b"', 'title="C:\\"', 'data-x="a > b"', "tabIndex={-1}"]));
  if (r.bool(0.05)) out.push("{/* <div className=\"fake\"> */}");
  const sep = () => r.pick([" ", " ", "\n      ", "\r\n  "]);
  return out.length ? sep() + out.join(sep()) : "";
}

function jsxText(r: Rng): string {
  return r.pick(["Hello", "Don't stop", "a > b", "&nbsp;Tom &amp; Jerry&lt;div&gt;", "5 &gt; 3", "line one\n      line two", "😀 émoji", "http://x.y/z", "it's \"quoted\"", ""]);
}

export function jsx(r: Rng, o: TsxOpts, depth = 0): string {
  if (r.bool(0.06)) return `<>${jsxChildren(r, o, depth)}</>`;
  const tag = r.pick(TAGS);
  const a = attrs(r, o, tag);
  if (VOID.has(tag) || r.bool(0.15)) return `<${tag}${a}${r.pick([" />", "/>"])}`;
  return `<${tag}${a}>${jsxChildren(r, o, depth)}</${tag}>`;
}

function jsxChildren(r: Rng, o: TsxOpts, depth: number): string {
  const kids: string[] = [];
  for (let i = 0, n = depth > 2 ? r.int(0, 1) : r.int(0, 3); i < n; i++) {
    switch (r.int(0, 9)) {
      case 0: case 1: case 2: case 3: kids.push(jsx(r, o, depth + 1)); break;
      case 4: kids.push(jsxText(r)); break;
      case 5: kids.push(r.pick(["{label}", "{count > 1 ? \"many\" : \"one\"}", "{\"} brace in string\"}", "{`tpl ${\"}\"}`}", "{/* comment */}", "{cond && \"x\"}", "{fn({ a: { b: 1 } })}"])); break;
      case 6: kids.push(r.pick(["{items.map((i) => <li key={i}>{i}</li>)}", "{cond ? <b className=\"p-2\" /> : null}", "{/* <div className=\"p-9\"> */}"])); break;
      case 7: kids.push(`{${kikuCall(r, o)}}`); break;
      default: kids.push("\n      ");
    }
  }
  return kids.join(r.pick(["", "\n      ", " "]));
}

const TOP_NOISE = [
  `const id = <T,>(x: T): T => x;`,
  `function g<T>(x: T): T { return x; }`,
  `type P<T> = { a: T; b: Array<string> };`,
  `if (a < b && c > d) { void 0; }`,
  `const s = "<div className=\\"fake-string\\">";`,
  `const t = \`<span className="fake-tpl">\${ { a: 1 }.a }</span>\`;`,
  `// <div className="in-line-comment">`,
  `/* <section className="in-block-comment"> */`,
  `const re = /'/g;`,
  `const re2 = "x" + /'/.source + "y";`,
  `const n = 10 / 2 / 1;`,
  `const shifted = 1 << 2;`,
  `const html = \`\${cond ? "a" : "b"} \${\`nested \${1}\`}\`;`,
  `const tagged = css\`color: red;\`;`,
  `export const C = () => <div className="p-2 m-2" />;`,
  `const v = <T extends unknown>(x: T) => x;`,
  `let x: Record<string, number> = {};`,
  `const el = cond ? <span className="flex" /> : <span className="grid" />;`,
  `const arr = [<i key="1" className="p-1" />, <i key="2" className="p-2" />];`,
  `const kk = kiku("button", { variant: "primary" });`,
  `const dyn = kiku(role, { variant: v });`,
  `const tplJsx = \`\${(<b className="tpl-jsx" />)}\`;`,
  `const lineSep = "a\u2028b";`,
  `// lone carriage return follows\r`,
  `const obj = { "a": "}", b: '{' };`,
  `const a2 = b2 >= c2 ? 1 : 2;`,
];

export function tsxFile(r: Rng, o: TsxOpts): string {
  const lines: string[] = [];
  if (r.bool(0.6)) lines.push(r.pick([`import { kiku } from "kiku/ui";`, `import React from "react";`, `import { cn } from "./cn";`]));
  for (const t of r.some(TOP_NOISE, 0, 3)) lines.push(t);
  const comps = r.int(1, 2);
  for (let c = 0; c < comps; c++) {
    const body = jsx(r, o);
    switch (r.int(0, 3)) {
      case 0: lines.push(`export default function Page${c}({ active, isOpen, label, v, role, extra, className }: any) {\n  return (\n    ${body}\n  );\n}`); break;
      case 1: lines.push(`export const C${c} = (props: any) => ${body};`); break;
      case 2: lines.push(`export function W${c}<T,>(props: { a: T }) {\n  const open = true;\n  return ${body};\n}`); break;
      default: lines.push(`export const D${c} = () => {\n  if (x) return null;\n  return <section className="p-4">\n    ${body}\n  </section>;\n};`);
    }
    for (const t of r.some(TOP_NOISE, 0, 1)) lines.push(t);
  }
  let src = lines.join("\n") + "\n";
  const nl = r.int(0, 9);
  if (nl === 0) src = src.replace(/\r?\n/g, "\r\n");
  else if (nl === 1) src = src.replace(/\n/, "\r");
  else if (nl === 2) src = "\uFEFF" + src;
  return src;
}

/** Small mutations of a real file that keep it parseable but poke at the scanner. */
export function mutateTsx(r: Rng, src: string): string {
  const ops: ((s: string) => string)[] = [
    (s) => s.replace(/\r?\n/g, "\r\n"),
    (s) => s.replace(/className="([^"]*)"/, (_m, c: string) => `className="${c.split(" ").join("\n    ")}"`),
    (s) => s.replace(/className="([^"]*) ([^"]*)"/, 'className="$1\\t$2"'),
    (s) => s.replace(/className="/, 'title="C:\\" className="'),
    (s) => s.replace(/className="([^"]*)"/, "className={`$1`}"),
    (s) => s.replace(/className="([^"]*)"/, 'className={cn("$1", active && "p-2")}'),
    (s) => `const re = "x" + /'/.source;\n${s}`,
    (s) => `// lone CR\r${s}`,
    (s) => s.replace(/\n/, "\n/* <div className=\"fake\"> */\n"),
    (s) => s.replace(/className="([^"]*)"/, 'className="$1 dark:bg-surface-card light:bg-surface-canvas [&_li>span]:p-2 [&_li]:p-1"'),
    (s) => s.replace(/<div/, '<div style={{ zIndex: 9999, position: "fixed" }}'),
    (s) => s.replace(/className="([^"]*)"/, 'className="$1 &amp;"'),
  ];
  let out = src;
  for (let i = 0, n = r.int(1, 2); i < n; i++) out = r.pick(ops)(out);
  return out;
}

// ---------- template files ----------
export function templateFile(r: Rng, o: TsxOpts): { path: string; src: string } {
  const ext = r.pick(["html", "vue", "svelte", "astro", "htm"]);
  const cls = () => classList(r, 1, 5).replace(/[\r\n]+\s*/g, " ");
  const body = Array.from({ length: r.int(1, 4) }, () => {
    const tag = r.pick(["div", "button", "span", "section", "kiku-dialog", "img"]);
    const attr = r.pick([`class="${cls()}"`, `class='${cls()}'`, `:class="{ 'p-2': on }"`, `class:active={on}`, `class={\`${cls()}\`}`, `class="${cls()}" style="z-index: 9999"`, `className="${cls()}"`]);
    return tag === "img" ? `<${tag} ${attr} />` : `<${tag} ${attr}>${r.pick(["x", "<!-- <div class=\"fake\"> -->", "{{ a < b }}", ""])}</${tag}>`;
  }).join("\n  ");
  const wrap = ext === "vue" ? `<template>\n  ${body}\n</template>\n<script setup>const a = "<div class='fake'>";</script>\n<style>.x{color:red}</style>`
    : ext === "svelte" ? `<script>let on = true; const s = "<b class='fake'>";</script>\n${body}\n<style>.x { color: red; }</style>`
    : ext === "astro" ? `---\nconst a = "<div class='fake'>";\n---\n${body}` : `<!doctype html>\n<html><body>\n  ${body}\n<script>const s = "<i class='fake'>";</script></body></html>`;
  return { path: `src/Gen.${ext}`, src: wrap };
}

// ---------- importer inputs ----------
export function dtcgJson(r: Rng): string {
  const color = (v: string) => ({ $type: "color", $value: v });
  const tok: Record<string, unknown> = {
    color: {
      surface: { canvas: color(r.pick(PALETTE_LIGHT)), card: color(r.pick(PALETTE_LIGHT)) },
      ink: { primary: color(r.pick(PALETTE_INK)), muted: color(r.pick(PALETTE_INK)) },
      ...(r.bool(0.3) ? { brand: { $value: "{color.surface.canvas}", $type: "color" } } : {}),
      ...(r.bool(0.2) ? { cyc: { a: { $value: "{color.cyc.b}" }, b: { $value: "{color.cyc.a}" } } } : {}),
    },
  };
  if (r.bool(0.4)) tok.spacing = { sm: { $type: "dimension", $value: r.pick(["8px", { value: 8, unit: "px" }]) } };
  if (r.bool(0.3)) tok.radius = { md: { $type: "dimension", $value: "8px" } };
  if (r.bool(0.2)) (tok.color as Record<string, unknown>).bad = color(r.pick(["#gggggg", "rgb(300,0,0)", "notacolor"]));
  if (r.bool(0.1)) return "{ not json";
  return JSON.stringify(permute(r, tok), null, r.pick([0, 2]));
}

export function figmaJson(r: Rng): unknown {
  const v = (name: string, rgb: [number, number, number], mode = "m1") => ({ id: name, name, resolvedType: "COLOR", valuesByMode: { [mode]: { r: rgb[0], g: rgb[1], b: rgb[2], a: 1 }, ...(r.bool(0.4) ? { m2: { r: 1 - rgb[0], g: 1 - rgb[1], b: 1 - rgb[2], a: 1 } } : {}) } });
  const vars = [v("surface/canvas", [1, 1, 1]), v("surface/card", [0.96, 0.96, 0.96]), v("ink/primary", [0.04, 0.04, 0.04]), v(r.pick(["ink/muted", "ink/secondary", "text/body"]), [0.3, 0.3, 0.3])];
  if (r.bool(0.3)) vars.push({ id: "sp", name: "spacing/md", resolvedType: "FLOAT", valuesByMode: { m1: 16 } } as never);
  const shape = r.int(0, 2);
  const modes = [{ modeId: "m1", name: r.pick(["Light", "light", "Default"]) }, { modeId: "m2", name: r.pick(["Dark", "dark"]) }];
  if (shape === 0) return { variables: r.shuffle(vars), variableCollections: [{ id: "c", name: "Tokens", modes }] };
  if (shape === 1) return { meta: { variables: Object.fromEntries(vars.map((x) => [x.id, x])), variableCollections: { c: { id: "c", name: "Tokens", modes } } } };
  return r.pick([null, [], { variables: "nope" }, { meta: {} }]);
}

export function tailwindV3Config(r: Rng): string {
  const colors = r.some([`'surface-canvas': '#ffffff'`, `'ink-primary': '#09090b'`, `surface: { card: '#f4f4f5', DEFAULT: '#fff' }`, `ink: { muted: "#52525b" }`, `brand: colors.blue[700]`], 1, 4);
  const extend = r.bool(0.5);
  const body = `colors: { ${colors.join(", ")} }${r.bool(0.4) ? `, spacing: { sm: '8px', md: "16px" }` : ""}${r.bool(0.3) ? `, borderRadius: { md: '8px' }` : ""}`;
  const head = r.pick(["module.exports = ", "export default ", "const config = ", "/** @type {import('tailwindcss').Config} */\nmodule.exports = "]);
  return `${r.bool(0.3) ? "const colors = require('tailwindcss/colors');\n" : ""}${head}{\n  content: ["./src/**/*.tsx"],\n  darkMode: ${r.pick(["'class'", "'media'", "['class', '.dark']"])},\n  theme: { ${extend ? `extend: { ${body} }` : body} },\n};\n${head === "const config = " ? "export default config;\n" : ""}`;
}

export function cssVarsFile(r: Rng): string {
  const pick = () => r.pick([...PALETTE_LIGHT, ...PALETTE_INK, "var(--base)", "var(--cyc-a)", "oklch(0.5 0.2 -30)", "rgb(300 0 0)", "hsl(220 50% 50%)"]);
  const root = [`--base: ${r.pick(PALETTE_LIGHT)};`, `--background: ${pick()};`, `--foreground: ${pick()};`, `--surface-card: ${pick()};`, `--ink-muted: ${pick()};`, `--primary: ${pick()};`, `--cyc-a: var(--cyc-b);`, `--cyc-b: var(--cyc-a);`, `--radius: 0.5rem;`];
  const dark = [`--background: ${pick()};`, `--foreground: ${pick()};`];
  return `:root {\n  ${r.some(root, 2, root.length).join("\n  ")}\n}\n${r.bool(0.6) ? `${r.pick([".dark", "[data-theme=dark]", "@media (prefers-color-scheme: dark) { :root"])} {\n  ${dark.join("\n  ")}\n}${r.bool(0.2) ? "}" : ""}\n` : ""}${r.bool(0.2) ? "@import \"./missing.css\";\n" : ""}`;
}
