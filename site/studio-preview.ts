import { wrapClassSnippet } from "./studio-engine.ts";

const previewCss = `
  :root { --canvas:#f5f7f6; --card:#fff; --ink:#172220; --accent:#185044; }
  * { box-sizing:border-box; }
  body { margin:0; padding:16px; font:16px/1.5 system-ui,sans-serif; color:var(--ink); background:var(--canvas); }
  p { margin:0; }
  section, aside, nav, [data-preview-fragment] { border:1px solid #ccd4d1; border-radius:8px; padding:12px; }
  nav > span, [data-preview-fragment] > span { display:block; border:1px solid #ccd4d1; border-radius:4px; padding:4px 8px; }
  button, input { color:inherit; font:inherit; }
  button { background:var(--card); border:1px solid #a5b3ae; border-radius:6px; padding:6px 12px; }
  .relative { position:relative; } .absolute { position:absolute; } .fixed { position:fixed; }
  .block { display:block; } .flex { display:flex; } .grid { display:grid; }
  .inline-flex { display:inline-flex; } .items-center { align-items:center; } .justify-between { justify-content:space-between; }
  .gap-4 { gap:16px; } .p-4 { padding:16px; }
  .hover\\:flex:hover { display:flex; } .hover\\:grid:hover { display:grid; }
  .bg-ink-primary { background:var(--ink); }
  .bg-surface-canvas { background:var(--canvas); } .bg-surface-card { background:var(--card); }
  .bg-surface-accent { background:var(--accent); }
  .text-ink-primary { color:var(--ink); } .text-ink-on-accent { color:var(--card); }
  .text-surface-card { color:var(--card); }
  [class*="layer-"], [class*="z-"] { position:relative; }
  .absolute[class] { position:absolute; } .fixed[class] { position:fixed; }
  .preview-overlay { position:absolute; inset:12px auto auto 144px; background:var(--accent); color:var(--card); padding:4px 10px; border-radius:4px; }
  .layer-sticky { z-index:1; } .layer-popover { z-index:2; } .layer-modal { z-index:4; } .layer-toast { z-index:5; }
`;

const voidTags = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);

export function snippetPreview(code: string) {
  const template = document.createElement("template");
  const wrapped = wrapClassSnippet(code);
  template.innerHTML = wrapped
    .replace(/<[\w:-]+(?:[^"'<>]|"[^"]*"|'[^']*')*>/g, (opening) =>
      opening.replace(
        /(\s)(className|htmlFor)(\s*=\s*)(?:\{\s*(["'])(.*?)\4\s*\}|(["'])(.*?)\6)/gis,
        (_, space, name, equal, jsxQuote, jsxValue, htmlQuote, htmlValue) => {
          const attr = name.toLowerCase() === "classname" ? "class" : "for";
          const quote = jsxQuote ?? htmlQuote;
          return space + attr + equal + quote + (jsxValue ?? htmlValue) + quote;
        },
      ),
    )
    .replace(/<>\s*|\s*<\/>/g, "")
    .replace(/<([\w-]+)((?:[^"'<>]|"[^"]*"|'[^']*')*?)\s*\/>/g, (_, tag: string, attrs: string) =>
      voidTags.has(tag.toLowerCase()) ? `<${tag}${attrs}>` : `<${tag}${attrs}></${tag}>`,
    );
  if (wrapped !== code) {
    const demo = template.content.firstElementChild!;
    demo.setAttribute("data-preview-fragment", "");
    demo.innerHTML = "<span>01</span><span>02</span>";
  }
  for (const child of Array.from(template.content.children))
    if (child.tagName === "TEMPLATE") child.replaceWith((child as HTMLTemplateElement).content);
  for (const node of template.content.querySelectorAll("script, noscript, style, meta, link, base, iframe, object, embed, template"))
    node.remove();
  const rules = new Set<string>();
  for (const node of template.content.querySelectorAll("*")) {
    for (const attr of node.getAttributeNames())
      if (/^(?:on|formaction$|(?:.*:)?href$)/i.test(attr)) node.removeAttribute(attr);
    for (const token of node.classList) {
      const color = /^(bg|text)-\[(#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8}))\]$/i.exec(token);
      const layer = /^z-(\d+|\[-?\d+\])$/.exec(token);
      if (color) rules.add(`.${CSS.escape(token)}{${color[1] === "bg" ? "background" : "color"}:${color[2]}}`);
      if (layer) rules.add(`.${CSS.escape(token)}{z-index:${layer[1]!.replace(/[\[\]]/g, "")}}`);
    }
  }
  return `<!doctype html><html lang="${document.documentElement.lang}"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'">
    <style>${previewCss}${[...rules].join("")}</style><body>${template.innerHTML}</body></html>`;
}
