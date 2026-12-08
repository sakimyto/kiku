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

const xrayCss = `
  :where(section, nav, form, aside, main, .flex, .grid) {
    outline: 1px dotted #0f766e !important;
    outline-offset: -1px !important;
  }
  button, a, input, select, textarea, summary, [role="button"], [role="link"], [tabindex] {
    outline: 2px solid #0284c7 !important;
    outline-offset: 2px !important;
  }
  [tabindex]:not([tabindex="0"]):not([tabindex="-1"]) {
    outline: 3px dashed #d97706 !important;
    box-shadow: 0 0 0 4px rgba(217, 119, 6, 0.22) !important;
  }
  [aria-expanded="yes"], [aria-expanded="no"], [aria-hidden="1"], [aria-hidden="0"], [aria-selected="yes"] {
    outline: 3px dashed #dc2626 !important;
  }
`;

export function safeHighlightCss(selector?: string): string {
  if (!selector) return "";
  const trimmed = selector.trim();
  if (!trimmed || trimmed.length > 160) return "";
  if (trimmed.includes(">>>") || /[\r\n{}<@;"'\\]|\/\*|\*\//.test(trimmed)) return "";
  return `${trimmed}{outline:3px dashed #d97706 !important;outline-offset:2px !important;box-shadow:0 0 0 4px rgba(217,119,6,0.22) !important;}`;
}

export function snippetPreview(
  code: string,
  theme: "light" | "dark" = "light",
  highlightSelector?: string,
  xray = false,
) {
  const { html, extraCss } = sanitizeSnippet(code);
  const themeAttr = theme === "dark" ? ' data-theme="dark"' : "";
  const hiCss = safeHighlightCss(highlightSelector);
  return `<!doctype html><html lang="${document.documentElement.lang}"${themeAttr}><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'">
    <style>${previewCss}${extraCss}${xray ? xrayCss : ""}${hiCss}</style><body>${html}</body></html>`;
}

export interface MiniAppPaletteColors {
  readonly canvas: string;
  readonly card: string;
  readonly accent: string;
  readonly inkPrimary: string;
  readonly inkSecondary: string;
  readonly inkOnAccent: string;
  readonly border: string;
}

function safeCssHex(value: string, fallback: string): string {
  return /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(value.trim()) ? value.trim() : fallback;
}

/** Build a scriptless sandbox="" mini SaaS app preview styled live with generated brand tokens. */
export function paletteMiniAppPreview(colors: MiniAppPaletteColors, lang: "en" | "ja"): string {
  const c = {
    canvas: safeCssHex(colors.canvas, "#f5f7f6"),
    card: safeCssHex(colors.card, "#ffffff"),
    accent: safeCssHex(colors.accent, "#185044"),
    inkPrimary: safeCssHex(colors.inkPrimary, "#172220"),
    inkSecondary: safeCssHex(colors.inkSecondary, "#4a5954"),
    inkOnAccent: safeCssHex(colors.inkOnAccent, "#ffffff"),
    border: safeCssHex(colors.border, "#ccd4d1"),
  };
  const ja = lang === "ja";
  return `<!doctype html><html lang="${lang}"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'">
    <style>
      *{box-sizing:border-box}body{margin:0;padding:14px;background:${c.canvas};color:${c.inkPrimary};font:14px/1.45 system-ui,sans-serif}
      .bar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 14px;background:${c.card};border:1px solid ${c.border};border-radius:10px;margin-bottom:12px}
      .brand{font-weight:700;display:flex;align-items:center;gap:8px}.dot{width:10px;height:10px;border-radius:999px;background:${c.accent}}
      .nav{display:flex;gap:12px;color:${c.inkSecondary};font-size:13px}.nav b{color:${c.inkPrimary}}
      .btn-p{background:${c.accent};color:${c.inkOnAccent};border:1px solid ${c.accent};border-radius:6px;padding:6px 12px;font-weight:600;font-size:13px}
      .btn-s{background:${c.card};color:${c.inkPrimary};border:1px solid ${c.border};border-radius:6px;padding:6px 12px;font-size:13px}
      .grid{display:grid;grid-template-columns:1.2fr 1fr;gap:12px}@media(max-width:520px){.grid{grid-template-columns:1fr}}
      .panel{background:${c.card};border:1px solid ${c.border};border-radius:10px;padding:14px}
      h3{margin:0 0 6px;font-size:15px}p{margin:0 0 10px;color:${c.inkSecondary};font-size:13px}
      .field{display:block;width:100%;padding:7px 10px;border:1px solid ${c.border};border-radius:6px;background:${c.canvas};color:${c.inkPrimary};margin-bottom:10px;font:inherit}
      .row{display:flex;align-items:center;justify-content:space-between;padding:7px 0;border-top:1px solid ${c.border};font-size:13px}
      .pill{background:${c.accent};color:${c.inkOnAccent};padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600}
    </style><body>
      <header class="bar"><span class="brand"><span class="dot"></span>${ja ? "ワークスペース" : "Acme Console"}</span>
        <nav class="nav"><b>${ja ? "概要" : "Overview"}</b><span>${ja ? "トークン" : "Tokens"}</span><span>${ja ? "監査" : "Audits"}</span></nav>
        <span class="btn-p">${ja ? "デプロイ" : "Deploy"}</span>
      </header>
      <div class="grid">
        <section class="panel"><h3>${ja ? "プロジェクト設定" : "Project Settings"}</h3><p>${ja ? "生成したブランド配色をすべての UI コンポーネントへ即時適用したプレビューです。" : "Live preview of your generated brand tokens applied across surfaces, ink, inputs, and CTAs."}</p>
          <input class="field" aria-label="${ja ? "サイト名" : "Site name"}" value="kiku-app.example.com" readonly>
          <div style="display:flex;gap:8px"><span class="btn-p">${ja ? "保存する" : "Save changes"}</span><span class="btn-s">${ja ? "プレビュー" : "Preview"}</span></div>
        </section>
        <section class="panel"><h3>${ja ? "品質チェック" : "Quality Checks"}</h3><p>${ja ? "全コントラスト AA 検証済み" : "All surface/ink pairs verified AA"}</p>
          <div class="row"><span>${ja ? "コントラスト" : "Contrast"}</span><span class="pill">AA / AAA</span></div>
          <div class="row"><span>${ja ? "フォーカス順" : "Focus order"}</span><span class="pill">PASS</span></div>
          <div class="row"><span>${ja ? "レイアウト" : "Layout"}</span><span class="pill">0 errors</span></div>
        </section>
      </div>
    </body></html>`;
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
    <style>${previewCss}${extraCss}</style><body>${html}<script nonce="${nonce}">addEventListener("error",function(e){if(e.target&&e.target.tagName==="SCRIPT")parent.postMessage({type:"kiku-studio-audit",auditId:"${safeId}",error:true},"*")},true)</script><script nonce="${nonce}" src="${auditorUrl}" data-kiku-studio-audit="${safeId}"></script></body></html>`;
}
