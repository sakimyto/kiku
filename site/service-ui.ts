export const lang = document.documentElement.lang === "ja" ? "ja" : "en";
export const t = (en: string, ja: string) => (lang === "ja" ? ja : en);
export const byId = <E extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as E;
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
export function control(label: string, run: () => void) {
  const b = el("button", label, "k-button k-button--variant-secondary");
  b.type = "button";
  b.onclick = run;
  return b;
}
export function codeBlock(value: string) {
  const pre = el("pre", value, "k-code-block tool-code");
  return pre;
}
export function replacePreview(frame: HTMLIFrameElement, document: string): HTMLIFrameElement {
  if (frame.srcdoc === document) return frame;
  // A new browsing context keeps preview changes out of the page's Back history.
  const next = frame.cloneNode(false) as HTMLIFrameElement;
  next.srcdoc = document;
  frame.replaceWith(next);
  return next;
}
export async function copy(text: string, button: HTMLElement) {
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = t("Copied", "コピーしました");
  } catch {
    button.textContent = t("Clipboard unavailable", "コピーできませんでした");
  }
  const label = button.dataset.label;
  if (label)
    setTimeout(() => {
      button.textContent = label;
    }, 1500);
}
export function bindCopy(button: HTMLElement, get: () => string) {
  button.dataset.label = button.textContent ?? "";
  button.onclick = () => {
    const text = get();
    if (text) void copy(text, button);
  };
}
export function fileActions(filename: () => string, content: () => string) {
  const row = el("div", "", "tool-row");
  const clip = control(t("Copy", "コピー"), () => {});
  bindCopy(clip, content);
  row.append(
    clip,
    control(t("Download file", "ダウンロード"), () => {
      const url = URL.createObjectURL(new Blob([content()], { type: "text/plain;charset=utf-8" }));
      const link = el("a");
      link.href = url;
      link.download = filename().split("/").pop()!;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }),
  );
  return row;
}
export function choices<T extends string>(
  id: string,
  options: readonly (readonly [T, string])[],
  select: (key: T) => void,
) {
  const row = byId(id);
  row.className = "tool-row";
  for (const [key, label] of options) {
    const b = control(label, () => {
      for (const sibling of row.children) sibling.setAttribute("aria-pressed", String(sibling === b));
      select(key);
    });
    b.dataset.key = key;
    b.setAttribute("aria-pressed", String(!row.children.length));
    row.append(b);
  }
}
