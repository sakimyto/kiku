import { runners } from "./install.ts";
import type { SearchGroup, SearchIndex, SearchItem } from "./search-index.ts";
import { byId, el, ghostClass, lang, runnerPref, t } from "./service-ui.ts";

const dialog = byId<HTMLDialogElement>("site-search");
const trigger = byId<HTMLButtonElement>("site-search-trigger");
const input = byId<HTMLInputElement>("site-search-input");
const list = byId("site-search-list");
const status = dialog.querySelector<HTMLElement>("[data-search-status]")!;
const labels = { page: t("Pages", "ページ"), docs: t("Docs", "使い方"), component: t("Components", "コンポーネント"), bug: t("Bug Lab", "UIバグ図鑑") };
const groups = Object.keys(labels) as SearchGroup[];
const pageGroup = byId("site-search-g-page").parentElement!;
const pageOptions = [...pageGroup.querySelectorAll<HTMLElement>("[role=option]")];
const pages: SearchItem[] = pageOptions.map(node => [
  "page", node.firstElementChild!.textContent!, node.lastElementChild!.textContent!, node.dataset.href!, node.dataset.keywords!,
]);
const retry = el("button", t("Retry", "再試行"), ghostClass);
retry.type = "button";
retry.onclick = () => { input.focus(); load(); };
trigger.querySelector("[data-kbd-hint]")!.textContent = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? "⌘K" : "Ctrl K";
dialog.querySelector<HTMLElement>("[data-search-field]")!.hidden = false;
dialog.querySelector<HTMLElement>(".search-quick")!.hidden = true;
let request: Promise<void> | undefined;
let items = pages;
let options: HTMLElement[] = [];
let active = -1;
let failed = false;

function load() {
  request ??= fetch(`/data/search-${lang}.json`).then(async res => {
    if (!res.ok) throw new Error(String(res.status));
    const payload = await res.json() as SearchIndex;
    if (payload.v !== 1 || payload.lang !== lang || !Array.isArray(payload.items)) throw new Error("Invalid search index");
    items = payload.items;
    failed = false;
    if (dialog.open && input.value && !list.hidden) render();
    else if (dialog.open && input.value && status.dataset.noResults === "true") render();
    else if (dialog.open && list.hidden) setStatus();
  }).catch(() => {
    request = undefined;
    failed = true;
    if (dialog.open) setStatus(list.hidden ? undefined : options.length);
  });
}

function setStatus(count?: number) {
  status.dataset.noResults = String(count === 0);
  status.textContent = count === undefined ? "" : count ? t(`${count} results`, `${count} 件`)
    : t(`No results for “${input.value.trim()}”`, `「${input.value.trim()}」に一致する結果はありません`);
  if (failed) status.append(document.createTextNode(t(" Search unavailable. ", " 検索データを取得できません。 ")), retry);
}

function highlight(i: number, scroll = true) {
  active = i;
  options.forEach((node, index) => {
    node.setAttribute("aria-selected", String(i === index));
    node.toggleAttribute("data-highlighted", i === index);
  });
  const node = options[i];
  if (!node) return input.removeAttribute("aria-activedescendant");
  input.setAttribute("aria-activedescendant", node.id);
  if (!scroll) return;
  const outer = list.getBoundingClientRect(), inner = node.getBoundingClientRect();
  if (inner.bottom > outer.bottom) list.scrollTop += inner.bottom - outer.bottom;
  else if (inner.top < outer.top) list.scrollTop -= outer.top - inner.top;
}

function collapse() {
  highlight(-1);
  list.hidden = true;
  input.setAttribute("aria-expanded", "false");
  setStatus();
}

const normalize = (s: string) => s.normalize("NFKC").toLowerCase();
function render() {
  const query = normalize(input.value).trim();
  const tokens = query ? query.split(/\s+/) : [];
  highlight(-1);
  options = [];
  if (!query) {
    list.replaceChildren(pageGroup);
    options = pageOptions;
  } else {
    const ranked = items.flatMap((item, i) => {
      const [, title, hint, , keywords] = item;
      const name = normalize(title);
      const field = normalize([title, hint, keywords].join(" "));
      if (!tokens.every(token => field.includes(token))) return [];
      return [{ item, i, score: name.startsWith(query) ? 4
        : [...name.matchAll(/[\p{L}\p{N}]+/gu)].some(word => name.startsWith(query, word.index)) ? 3 : name.includes(query) ? 2 : 1 }];
    }).sort((a, b) => b.score - a.score || a.i - b.i);
    list.replaceChildren(...groups.flatMap(group => {
      const matches = ranked.filter(({ item }) => item[0] === group).slice(0, 6);
      if (!matches.length) return [];
      const container = el("div");
      const heading = el("div", labels[group], "search-group-label mono-meta");
      heading.id = "site-search-g-" + group;
      container.setAttribute("role", "group");
      container.setAttribute("aria-labelledby", heading.id);
      container.append(heading);
      for (const { item: [, title, hint, href], i } of matches) {
        const node = el("div");
        node.id = "site-search-o-" + i;
        node.setAttribute("role", "option");
        node.dataset.href = href;
        node.append(el("span", title, "search-opt-title"), el("span", hint, "search-opt-meta mono-meta"));
        options.push(node);
        container.append(node);
      }
      return [container];
    }));
  }
  list.hidden = !options.length;
  input.setAttribute("aria-expanded", String(!list.hidden));
  list.scrollTop = 0;
  highlight(options.length ? 0 : -1);
  setStatus(options.length);
}

function navigate(node: HTMLElement) {
  const url = new URL(node.dataset.href!, location.href);
  if (url.origin !== location.origin) return;
  dialog.close();
  if (url.pathname !== location.pathname) location.assign(url);
  else if (url.hash === location.hash && url.hash) document.getElementById(url.hash.slice(1))?.scrollIntoView();
  else location.hash = url.hash;
}

trigger.addEventListener("pointerenter", load);
trigger.addEventListener("focus", load);
dialog.addEventListener("toggle", () => { if (dialog.open) { load(); if (failed) setStatus(); } });
dialog.addEventListener("close", () => { if (!dialog.open) { input.value = ""; collapse(); } });
input.addEventListener("input", render);
input.addEventListener("click", () => { if (list.hidden) render(); });
dialog.addEventListener("keydown", event => {
  if (event.isComposing) return;
  if (event.key === "Escape" && !list.hidden) {
    event.preventDefault();
    collapse();
  } else if (event.target === input && ["ArrowDown", "ArrowUp"].includes(event.key)) {
    event.preventDefault();
    const delta = event.key === "ArrowDown" ? 1 : -1;
    if (list.hidden) { render(); if (delta < 0 && options.length) highlight(options.length - 1); }
    else if (options.length) highlight((active + delta + options.length) % options.length);
  } else if (event.key === "Enter" && event.target === input && !list.hidden && options[active]) {
    event.preventDefault();
    navigate(options[active]!);
  }
});
const optionAt = (event: MouseEvent) => event.target instanceof Element
  ? event.target.closest<HTMLElement>("[role=option]") : null;
list.addEventListener("pointermove", event => { const node = optionAt(event); if (node) highlight(options.indexOf(node), false); });
list.addEventListener("mousedown", event => { if (optionAt(event)) event.preventDefault(); });
list.addEventListener("click", event => { const node = optionAt(event); if (node) navigate(node); });
window.addEventListener("keydown", event => {
  if (event.defaultPrevented || event.isComposing || event.repeat) return;
  const command = event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
  const slash = event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey &&
    !(event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]"));
  if (!command && (!slash || dialog.open)) return;
  if (!dialog.open && document.querySelector("dialog:modal")) return;
  event.preventDefault();
  if (dialog.open) dialog.close();
  else { dialog.showModal(); load(); }
});

const toc = document.querySelector(".docs-toc");
if (toc) {
  const installTabs = runners.map((runner, i) => [runner, byId<HTMLButtonElement>(`docs-install-tab-${i}`)] as const);
  const stored = runnerPref.get();
  for (const [runner, tab] of installTabs) {
    const active = runner === stored;
    tab.tabIndex = active ? 0 : -1;
    tab.setAttribute("aria-selected", String(active));
    byId(tab.getAttribute("aria-controls")!).hidden = !active;
  }
  const selection = new MutationObserver(() => {
    const active = installTabs.find(([, tab]) => tab.getAttribute("aria-selected") === "true");
    if (active) runnerPref.set(active[0]);
  });
  for (const [, tab] of installTabs) selection.observe(tab, { attributeFilter: ["aria-selected"] });
  const steps = [...document.querySelectorAll<HTMLElement>(".docs-step")];
  const links = document.querySelectorAll<HTMLAnchorElement>('.docs-layout a[href^="#docs-"]');
  function sync() {
    const padding = parseFloat(getComputedStyle(document.documentElement).scrollPaddingBlockStart) || 0;
    const margin = steps[0] ? parseFloat(getComputedStyle(steps[0]).scrollMarginBlockStart) || 0 : 0;
    const line = padding + margin + 2;
    let id = steps[0]?.id;
    for (const step of steps) if (step.getBoundingClientRect().top <= line) id = step.id;
    if (steps.length && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2) {
      id = steps[steps.length - 1]!.id;
    }
    for (const link of links) {
      if (link.hash === "#" + id) link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
    }
  }
  const observer = new IntersectionObserver(sync, { rootMargin: "-10% 0px -70% 0px" });
  for (const step of steps) observer.observe(step);
  let tick = 0;
  window.addEventListener("scroll", () => {
    if (!tick) tick = requestAnimationFrame(() => { tick = 0; sync(); });
  }, { passive: true });
  sync();
}
