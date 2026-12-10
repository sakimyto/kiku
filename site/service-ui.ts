import { defaultRunner, runners, type Runner } from "./install.ts";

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
const copyTimers = new WeakMap<HTMLElement, { timer: ReturnType<typeof setTimeout>; restore?: () => void }>();
const copyRequests = new WeakMap<HTMLElement, object>();
const copiedLabel = t("Copied", "コピーしました");
const copyErrorLabel = t("Clipboard unavailable", "コピーできませんでした");

export function clearCopyFeedback(button: HTMLElement) {
  copyRequests.delete(button);
  const entry = copyTimers.get(button);
  if (entry) {
    clearTimeout(entry.timer);
    copyTimers.delete(button);
  }
  delete button.dataset.copyState;
  entry?.restore?.();
}

export async function copyWithFeedback(button: HTMLElement, text: string,
  announce: (copied: boolean) => void, restore?: () => void) {
  button.dataset.copyFeedback = "";
  clearCopyFeedback(button);
  const request = {};
  copyRequests.set(button, request);
  let copied = false;
  try {
    await navigator.clipboard.writeText(text);
    copied = true;
  } catch { /* Announce the failure through the caller's existing label or live region. */ }
  // A new write or a change of copy target invalidates an unfinished write.
  if (copyRequests.get(button) !== request) return;
  copyRequests.delete(button);
  if (copied) button.dataset.copyState = "copied";
  announce(copied);
  if (copied || restore) {
    const timer = setTimeout(() => clearCopyFeedback(button), 1800);
    copyTimers.set(button, { timer, restore });
  }
}

export function bindCopy(button: HTMLElement, get: () => string) {
  button.dataset.copyFeedback = "";
  const original = button.textContent ?? "";
  // All three labels share a grid cell and reserve their full size before clicking.
  const labels = el("span", "", "copy-labels");
  const label = el("span", original);
  labels.append(label);
  for (const value of [original, copiedLabel, copyErrorLabel]) {
    const sizer = el("span");
    sizer.dataset.copySizing = value;
    sizer.setAttribute("aria-hidden", "true");
    labels.append(sizer);
  }
  button.replaceChildren(labels);
  button.onclick = () => {
    const text = get();
    if (!text) return;
    void copyWithFeedback(button, text, copied => {
      label.textContent = copied ? copiedLabel : copyErrorLabel;
    }, () => { label.textContent = original; });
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

export const ghostClass = "k-button k-button--variant-ghost k-button--size-sm hover:underline focus-visible:outline-2 disabled:border-dashed";


export function preference<T extends string>(key: string, values: readonly T[], fallback: T) {
  return {
    get(): T {
      try { return values.find(value => value === localStorage.getItem(key)) ?? fallback; }
      catch { return fallback; }
    },
    set(value: T) {
      try { localStorage.setItem(key, value); } catch {}
    },
  };
}
export const runnerPref = preference<Runner>("kiku.runner", runners, defaultRunner);

export function syncPressed(buttons: Iterable<HTMLButtonElement>, active: HTMLButtonElement | undefined) {
  for (const button of buttons) button.setAttribute("aria-pressed", String(button === active));
}
export function segmented<T extends string>(
  group: HTMLElement,
  label: string,
  items: readonly (readonly [T, string])[],
  onSelect: (key: T) => void,
) {
  group.classList.add("seg");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", label);
  const buttons = new Map<T, HTMLButtonElement>();
  for (const [key, text] of items) {
    const button = el("button", text, ghostClass);
    button.type = "button";
    button.onclick = () => { syncPressed(buttons.values(), button); onSelect(key); };
    buttons.set(key, button);
    group.append(button);
  }
  syncPressed(buttons.values(), buttons.values().next().value);
  return buttons;
}
