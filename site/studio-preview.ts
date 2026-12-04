import { wrapClassSnippet } from "./studio-engine.ts";

const previewCss = `
  :root { --canvas:#f5f7f6; --card:#fff; --ink:#172220; --accent:#185044; --line:#ccd4d1; --btn-line:#a5b3ae; }
  :root[data-theme="dark"] { --canvas:#121716; --card:#1b2321; --ink:#ecf1ef; --accent:#5cc4ae; --line:#31403c; --btn-line:#4c615b; }
  * { box-sizing:border-box; }
  body { margin:0; padding:16px; font:16px/1.5 system-ui,sans-serif; color:var(--ink); background:var(--canvas); }
  p { margin:0; }
  section, aside, nav, [data-preview-fragment] { border:1px solid var(--line); border-radius:8px; padding:12px; }
  nav > span, [data-preview-fragment] > span { display:block; border:1px solid var(--line); border-radius:4px; padding:4px 8px; }
  button, input { color:inherit; font:inherit; }
  button { background:var(--card); border:1px solid var(--btn-line); border-radius:6px; padding:6px 12px; }
  .relative { position:relative; } .absolute { position:absolute; } .fixed { position:fixed; }
  .block { display:block; } .flex { display:flex; } .grid { display:grid; }
  .inline-flex { display:inline-flex; } .items-center { align-items:center; } .justify-between { justify-content:space-between; }
  .gap-2 { gap:8px; } .gap-4 { gap:16px; } .p-2 { padding:8px; } .p-4 { padding:16px; }
  .px-3 { padding-inline:12px; } .py-2 { padding-block:8px; }
  .min-h-11 { min-height:44px; } .min-w-11 { min-width:44px; }
  .w-full { width:100%; } .h-full { height:100%; }
  .rounded { border-radius:4px; } .rounded-md { border-radius:6px; } .rounded-lg { border-radius:8px; } .rounded-full { border-radius:9999px; }
  .text-xs { font-size:12px; } .text-sm { font-size:14px; } .text-base { font-size:16px; } .text-lg { font-size:18px; } .text-xl { font-size:20px; }
  .font-medium { font-weight:500; } .font-semibold { font-weight:600; } .font-bold { font-weight:700; }
  .bg-white { background:#ffffff; } .bg-black { background:#000000; }
  .text-white { color:#ffffff; } .text-black { color:#000000; }
  .text-gray-400, .text-slate-400 { color:#94a3b8; } .text-gray-500, .text-slate-500 { color:#64748b; } .text-gray-600, .text-slate-600 { color:#475569; }
  .bg-gray-100, .bg-slate-100 { background:#f1f5f9; } .bg-gray-800, .bg-slate-800 { background:#1e293b; } .bg-gray-900, .bg-slate-900 { background:#0f172a; }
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

function sanitizeSnippet(code: string) {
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
  return { html: template.innerHTML, extraCss: [...rules].join("") };
}

export function safeHighlightCss(selector?: string): string {
  if (!selector) return "";
  const trimmed = selector.trim();
  if (!trimmed || trimmed.length > 160) return "";
  if (trimmed.includes(">>>") || /[\r\n{}<@;"'\\]|\/\*|\*\//.test(trimmed)) return "";
  return `${trimmed}{outline:3px dashed #d97706 !important;outline-offset:2px !important;box-shadow:0 0 0 4px rgba(217,119,6,0.22) !important;}`;
}

export function snippetPreview(code: string, theme: "light" | "dark" = "light", highlightSelector?: string) {
  const { html, extraCss } = sanitizeSnippet(code);
  const themeAttr = theme === "dark" ? ' data-theme="dark"' : "";
  const hiCss = safeHighlightCss(highlightSelector);
  return `<!doctype html><html lang="${document.documentElement.lang}"${themeAttr}><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'">
    <style>${previewCss}${extraCss}${hiCss}</style><body>${html}</body></html>`;
}

function randomNonce(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function snippetAuditPreview(
  code: string,
  theme: "light" | "dark",
  auditorUrl: string,
  auditId: string,
) {
  const { html, extraCss } = sanitizeSnippet(code);
  const themeAttr = theme === "dark" ? ' data-theme="dark"' : "";
  const safeId = auditId.replace(/[^a-z0-9-]/gi, "");
  const nonce = randomNonce();
  return `<!doctype html><html lang="${document.documentElement.lang}"${themeAttr}><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; form-action 'none'">
    <style>${previewCss}${extraCss}</style><body>${html}<script nonce="${nonce}" src="${auditorUrl}" data-kiku-studio-audit="${safeId}"></script></body></html>`;
}
