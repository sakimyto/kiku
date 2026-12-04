// SPDX-License-Identifier: MIT
export type ComponentCodeFormat = "html" | "react" | "vue";

const VOID_HTML_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);

const NON_TEXT_INPUT_TYPES = new Set([
  "radio", "checkbox", "hidden", "submit", "button", "reset", "image",
]);

const BOOLEAN_HTML_ATTRS = new Set([
  "disabled", "open", "required", "readonly", "checked", "multiple", "hidden", "autofocus", "novalidate",
  "formnovalidate", "selected", "reversed", "controls", "autoplay", "loop", "muted", "playsinline",
]);

const NUMERIC_JSX_ATTRS = new Set([
  "tabIndex", "colSpan", "rowSpan", "maxLength", "minLength", "rows", "cols", "size", "start",
  "low", "high", "optimum",
]);

const JSX_ATTR_MAP: Readonly<Record<string, string>> = {
  class: "className",
  for: "htmlFor",
  tabindex: "tabIndex",
  readonly: "readOnly",
  maxlength: "maxLength",
  minlength: "minLength",
  autocomplete: "autoComplete",
  autofocus: "autoFocus",
  novalidate: "noValidate",
  formnovalidate: "formNoValidate",
  colspan: "colSpan",
  rowspan: "rowSpan",
  contenteditable: "contentEditable",
  spellcheck: "spellCheck",
  crossorigin: "crossOrigin",
  datetime: "dateTime",
  inputmode: "inputMode",
  enterkeyhint: "enterKeyHint",
  popovertarget: "popoverTarget",
  popovertargetaction: "popoverTargetAction",
  srcset: "srcSet",
  referrerpolicy: "referrerPolicy",
  viewbox: "viewBox",
  preserveaspectratio: "preserveAspectRatio",
  "stroke-width": "strokeWidth",
  "stroke-linecap": "strokeLinecap",
  "stroke-linejoin": "strokeLinejoin",
  "stroke-dasharray": "strokeDasharray",
  "stroke-dashoffset": "strokeDashoffset",
  "stroke-opacity": "strokeOpacity",
  "fill-rule": "fillRule",
  "fill-opacity": "fillOpacity",
  "clip-rule": "clipRule",
  "clip-path": "clipPath",
  "xlink:href": "xlinkHref",
};

export function toPascalComponentName(id: string): string {
  const stem = id
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase() + part.slice(1).toLowerCase())
    .join("");
  return `Kiku${stem || "Component"}`;
}

export function componentFileName(id: string, format: ComponentCodeFormat): string {
  const safeId = id.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "component";
  if (format === "html") return `kiku-${safeId}.html`;
  if (format === "vue") return `${toPascalComponentName(safeId)}.vue`;
  return `${toPascalComponentName(safeId)}.tsx`;
}

function escapeJsxText(text: string): string {
  return text.replace(/[{}<>]/g, (ch) => `{"${ch}"}`);
}

function styleStringToJsxObject(raw: string): string {
  const entries: string[] = [];
  for (const decl of raw.split(";")) {
    const colon = decl.indexOf(":");
    if (colon < 0) continue;
    const prop = decl.slice(0, colon).trim();
    const val = decl.slice(colon + 1).trim();
    if (!prop || !val) continue;
    const key = prop.startsWith("--")
      ? JSON.stringify(prop)
      : prop.replace(/-([a-z])/gi, (_, ch: string) => ch.toUpperCase());
    entries.push(`${key}: ${JSON.stringify(val)}`);
  }
  return `{{ ${entries.join(", ")} }}`;
}

export function htmlToJsx(html: string): string {
  let out = "";
  let i = 0;
  while (i < html.length) {
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      if (end < 0) {
        const rest = html.slice(i + 4).trim().replace(/\*\//g, "*\\/");
        out += `{/* ${rest} */}`;
        break;
      }
      const comment = html.slice(i + 4, end).trim().replace(/\*\//g, "*\\/");
      out += `{/* ${comment} */}`;
      i = end + 3;
      continue;
    }
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      out += escapeJsxText(html.slice(i));
      break;
    }
    if (lt > i) {
      out += escapeJsxText(html.slice(i, lt));
      i = lt;
      continue;
    }
    const nextChar = html[lt + 1];
    if (!nextChar || !/[a-zA-Z/!]/.test(nextChar)) {
      out += '{"<"}';
      i = lt + 1;
      continue;
    }
    let j = lt + 1;
    let quote: string | null = null;
    while (j < html.length) {
      const ch = html[j]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      j++;
    }
    if (j >= html.length) {
      out += escapeJsxText(html.slice(lt));
      break;
    }
    const rawTag = html.slice(lt, j + 1);
    i = j + 1;
    if (rawTag.startsWith("</") || rawTag.startsWith("<!")) {
      out += rawTag;
      continue;
    }
    const openMatch = /^<([a-zA-Z][\w:-]*)([\s\S]*?)(\/?)>$/.exec(rawTag);
    if (!openMatch) {
      out += rawTag;
      continue;
    }
    const tag = openMatch[1]!;
    const lowerTag = tag.toLowerCase();
    let attrs = openMatch[2]!;
    let selfClose = openMatch[3]!;
    const typeMatch = /(?:^|\s)type\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(attrs);
    const inputType = (typeMatch?.[1] ?? typeMatch?.[2] ?? typeMatch?.[3] ?? "text").toLowerCase();

    attrs = attrs.replace(
      /(\s+)([a-zA-Z_:][\w:.-]*)(?:(\s*=\s*)("([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g,
      (_m, space: string, attrName: string, eq?: string, rawVal?: string, dq?: string, sq?: string, bare?: string) => {
        const lower = attrName.toLowerCase();
        let mapped = JSX_ATTR_MAP[lower] ?? attrName;
        if (lowerTag === "input" && lower === "checked") mapped = "defaultChecked";
        if (
          lower === "value" &&
          (lowerTag === "textarea" || (lowerTag === "input" && !NON_TEXT_INPUT_TYPES.has(inputType)))
        ) {
          mapped = "defaultValue";
        }
        if (eq === undefined) return `${space}${mapped}`;
        const val = dq ?? sq ?? bare ?? "";
        if (lower === "style") {
          return `${space}style=${styleStringToJsxObject(val)}`;
        }
        if (BOOLEAN_HTML_ATTRS.has(lower)) {
          return `${space}${mapped}`;
        }
        if (NUMERIC_JSX_ATTRS.has(mapped) && /^-?\d+(?:\.\d+)?$/.test(val.trim())) {
          return `${space}${mapped}={${val.trim()}}`;
        }
        if (bare !== undefined) {
          return `${space}${mapped}=${JSON.stringify(bare)}`;
        }
        return `${space}${mapped}${eq}${rawVal}`;
      },
    );
    if (VOID_HTML_TAGS.has(lowerTag) && !selfClose) selfClose = " /";
    out += `<${tag}${attrs}${selfClose}>`;
  }
  return out;
}

export function formatComponentCode(
  entry: Readonly<{ id: string; name: string; layer: "zero-js" | "js-extension"; html: string }>,
  format: ComponentCodeFormat,
): string {
  if (format === "html") return entry.html;
  const note =
    entry.layer === "js-extension"
      ? "Requires Kiku Reference patterns.js for progressive WAI-ARIA keyboard behavior."
      : "Zero-JS native HTML/CSS component (works without client JavaScript).";
  if (format === "vue") {
    return `<!-- Kiku Reference: ${entry.name} (${entry.id}) — ${note} -->\n<template>\n${entry.html.trim()}\n</template>\n`;
  }
  const compName = toPascalComponentName(entry.id);
  const jsx = htmlToJsx(entry.html.trim());
  return `// Kiku Reference: ${entry.name} (${entry.id}) — ${note}\nexport function ${compName}() {\n  return (\n    <>\n${jsx}\n    </>\n  );\n}\n`;
}
