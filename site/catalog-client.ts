import { componentGroups, componentHash } from "./catalog-links.ts";
import type { ComponentEntry } from "../design-system/patterns.ts";
import { componentFileName, formatComponentCode, type ComponentCodeFormat } from "../src/catalog-format.ts";
import { encodeShareState } from "./studio-engine.ts";
import { bindCopy, clearCopyFeedback, copyWithFeedback, el, ghostClass, lang, preference, replacePreview, runnerPref, syncPressed, t } from "./service-ui.ts";

import { kikuCommand, runnerPending } from "./install.ts";
import { routePath } from "./routes.ts";

interface ComponentsPayload {
  total: number;
  zeroJs: number;
  jsExtension: number;
  components: ComponentEntry[];
}

function specimenDoc(entry: ComponentEntry, theme: "light" | "dark", origin: string) {
  const themeAttr = theme === "dark" ? ' data-theme="dark"' : "";
  return `<!doctype html><html lang="${document.documentElement.lang}"${themeAttr}><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${origin} 'unsafe-inline'; script-src ${origin}; img-src data: ${origin}; form-action 'none'">
<link rel="stylesheet" href="${origin}/kiku.css">
<style>body{margin:0;padding:20px;background:var(--kiku-surface-canvas);color:var(--kiku-ink-primary);font-family:var(--ds-support-sans);}</style>
<script src="${origin}/patterns.js" defer></script>
</head><body><main class="stack">${entry.snippet}</main></body></html>`;
}

const explorer = document.querySelector<HTMLElement>(".catalog-explorer")!;
const index = explorer.querySelector<HTMLElement>("[data-catalog-index]")!;
const control = <E extends HTMLElement = HTMLElement>(selector: string) => explorer.querySelector<E>(selector)!;
const search = control<HTMLInputElement>('input[type="search"]');
const layer = control<HTMLSelectElement>("[data-layer-filter]");
const status = control('[role="status"]');
const groups = [...index.querySelectorAll<HTMLElement>("[data-catalog-group]")];
const categoryLinks = [...explorer.querySelectorAll<HTMLAnchorElement>("[data-group-link]")];
const sideLinks = [...explorer.querySelectorAll<HTMLAnchorElement>("[data-sidebar-id]")];
const sidebar = control(".side-scroll");
const foundations = document.getElementById("ref-foundations")!;
const rows = [...index.querySelectorAll<HTMLElement>("[data-component]")];
const rowsByHash = new Map(rows.map(row => [componentHash(row.dataset.component!), row]));
const searchText = new Map(rows.map(row => [row,
  [row.querySelector("a")!.textContent, row.querySelector("p")!.textContent, row.dataset.catalogKeywords]
    .join(" ").normalize("NFKC").toLowerCase(),
]));
const categoryLinksByHash = new Map(categoryLinks.map(link => [link.hash, link]));
const inspector = control("#catalog-inspector");
const detailBody = control("[data-detail-body]");
const title = control("#catalog-inspector-title");
const loading = control("[data-detail-loading]");
const retry = control<HTMLButtonElement>("[data-detail-retry]");
let frame = control<HTMLIFrameElement>("#catalog-inspector-frame");

const formatPref = preference<ComponentCodeFormat>("kiku.format", ["react", "html", "vue"], "react");
const state = {
  group: "",
  row: undefined as HTMLElement | undefined,
  entry: undefined as ComponentEntry | undefined,
  previewTheme: document.documentElement.dataset.theme === "dark" ? "dark" as const : "light" as const,
  previewWidth: "desktop" as "desktop" | "mobile",
  format: formatPref.get(),
  runner: runnerPref.get(),
  kit: new Set<string>(),
};
let cache: Promise<Map<string, ComponentEntry>> | undefined;

function loadCatalog() {
  return cache ??= fetch("/data/components.json").then(async res => {
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json() as ComponentsPayload;
    return new Map(data.components.map(entry => [entry.id, entry]));
  }).catch(error => { cache = undefined; throw error; });
}

const makeButton = (text: string) => {
  const b = el("button", text, ghostClass);
  b.type = "button";
  return b;
};
const command = (ids: string) => kikuCommand(state.runner, `add ${ids} --format ${state.format}`);
const kitCommand = () => command([...state.kit].join(" "));
const kitBar = el("div", "", "catalog-kit-bar");
kitBar.id = "catalog-kit-bar";
kitBar.setAttribute("role", "region");
kitBar.setAttribute("aria-label", t("Component kit builder", "コンポーネント一括追加キット"));
const kitCount = el("span", "", "mono-meta");
const kitCode = el("code", "", "mono-meta");
const kitCopy = makeButton(t("Copy CLI", "CLI をコピー"));
const kitClear = makeButton(t("Clear", "クリア"));
const kitNote = el("p", control("[data-pending-note]").textContent!, "muted");
kitBar.append(kitCount, kitCode, kitCopy, kitClear, kitNote);
index.before(kitBar);
bindCopy(kitCopy, kitCommand);
kitClear.onclick = () => { state.kit.clear(); syncKit(); };
const kitToggle = control<HTMLButtonElement>("[data-kit-id]");
kitToggle.onclick = () => {
  const entry = state.entry;
  if (!entry) return;
  if (state.kit.has(entry.id)) state.kit.delete(entry.id);
  else state.kit.add(entry.id);
  syncKit();
};

function syncKit() {
  const count = state.kit.size;
  kitBar.hidden = count === 0;
  kitCount.textContent = t(`${count} in kit`, `${count} 件選択中`);
  kitCode.textContent = count ? kitCommand() : "";
  kitBar.toggleAttribute("data-runner-pending", runnerPending(state.runner));
  kitNote.hidden = !runnerPending(state.runner);
  const active = state.kit.has(kitToggle.dataset.kitId!);
  kitToggle.setAttribute("aria-pressed", String(active));
  kitToggle.textContent = active ? t("✓ In kit", "✓ キットに追加済み") : t("Add to kit", "キットに追加");
}

function setupSegment<T extends string>(attr: string, get: () => T, select: (value: T) => void) {
  const buttons = [...inspector.querySelectorAll<HTMLButtonElement>(`[${attr}]`)];
  const sync = () => syncPressed(buttons, buttons.find(button => button.getAttribute(attr) === get()));
  for (const button of buttons) button.onclick = () => { select(button.getAttribute(attr) as T); sync(); };
  sync();
}

function renderPreview(entry: ComponentEntry) {
  frame.title = `${entry.name} — ${t("Live preview", "ライブプレビュー")}`;
  frame.dataset.viewport = state.previewWidth;
  frame = replacePreview(frame, specimenDoc(entry, state.previewTheme, location.origin));
}

const codePre = control("#catalog-code pre");
const commandPre = control("#catalog-install pre");
const codeCopyTargets = ([["catalog-code", codePre], ["catalog-install", commandPre]] as const).map(([id, pre]) => ({
  pre,
  button: control<HTMLButtonElement>(`#${id} [data-dynamic-copy]`),
  status: control(`#${id} [aria-live]`),
}));
const promptCopy = control<HTMLButtonElement>("[data-copy-prompt]");
function resetDetailCopy() {
  for (const { button, status } of codeCopyTargets) {
    clearCopyFeedback(button);
    status.textContent = "";
  }
  clearCopyFeedback(promptCopy);
}
function renderCode(entry: ComponentEntry) {
  resetDetailCopy();
  codePre.textContent = formatComponentCode({ id: entry.id, name: entry.name, layer: entry.layer, html: entry.snippet }, state.format);
  control("#catalog-code [data-code-filename]").textContent = componentFileName(entry.id, state.format);
  commandPre.textContent = command(entry.id);
  control("#catalog-install").toggleAttribute("data-runner-pending", runnerPending(state.runner));
  control("[data-pending-note]").hidden = !runnerPending(state.runner);
  syncKit();
}

setupSegment("data-preview-width", () => state.previewWidth, value => {
  state.previewWidth = value;
  frame.dataset.viewport = value;
});
setupSegment("data-preview-theme", () => state.previewTheme, value => {
  state.previewTheme = value;
  if (state.entry) renderPreview(state.entry);
});
setupSegment("data-code-format", () => state.format, value => {
  state.format = value;
  formatPref.set(value);
  if (state.entry) renderCode(state.entry);
});
setupSegment("data-runner", () => state.runner, value => {
  state.runner = value;
  runnerPref.set(value);
  if (state.entry) renderCode(state.entry);
});

for (const { pre, button, status } of codeCopyTargets) {
  button.onclick = () => {
    void copyWithFeedback(button, pre.textContent ?? "", copied => {
      status.textContent = copied ? t("Copied to clipboard.", "コピーしました。")
        : t("Could not copy to clipboard.", "コピーできませんでした。");
    });
  };
}
bindCopy(promptCopy, () => {
  const entry = state.entry;
  if (!entry) return "";
  return [
    t(`Use Kiku's verified "${entry.name}" component (${entry.layer}, ${entry.ariaPattern}, ${state.format.toUpperCase()}).`,
      `Kiku の検証済み「${entry.name}」コンポーネント（${entry.layer} / ${entry.ariaPattern} / ${state.format.toUpperCase()}）を使ってください。`),
    `MCP: kiku_find_component({ id: "${entry.id}", format: "${state.format}" })`,
    `CLI: ${command(entry.id)}`,
    ...(runnerPending(state.runner) ? [control("[data-pending-note]").textContent ?? ""] : []),
    lang === "ja" ? entry.descriptionJa : entry.descriptionEn,
    "",
    codePre.textContent,
  ].join("\n");
});

function renderDetail(entry: ComponentEntry, row: HTMLElement) {
  title.textContent = entry.name;
  control("[data-detail-desc]").textContent = lang === "ja" ? entry.descriptionJa : entry.descriptionEn;
  control("[data-detail-meta]").textContent = [
    componentGroups[entry.category][lang], entry.layer === "zero-js" ? "Zero-JS" : t("JS extension", "JS 拡張"), entry.ariaPattern,
  ].join(" · ");
  control("[data-crumb-current]").textContent = entry.name;
  const crumb = control<HTMLAnchorElement>("[data-crumb-category]");
  crumb.textContent = componentGroups[entry.category][lang];
  crumb.href = "#category-" + entry.category;
  const i = sideLinks.findIndex(link => link.dataset.sidebarId === entry.id);
  for (const [direction, offset] of [["prev", -1], ["next", 1]] as const) {
    const target = sideLinks[i + offset];
    for (const key of ["data-pager", "data-pager-foot"]) {
      const link = control<HTMLAnchorElement>(`[${key}="${direction}"]`);
      link.hidden = !target;
      if (target) link.href = target.hash;
      else link.removeAttribute("href");
    }
  }
  const related = row.querySelector<HTMLTemplateElement>("[data-component-notes]");
  control("[data-detail-related]").replaceChildren(...(related ? [related.content.cloneNode(true)] : []));
  control<HTMLAnchorElement>("[data-detail-studio]").href = routePath("studio", lang) +
    "#s=" + encodeShareState({ tab: "check", code: entry.snippet });
  kitToggle.dataset.kitId = entry.id;
  renderCode(entry);
  renderPreview(entry);
}

function filter() {
  const tokens = search.value.trim().normalize("NFKC").toLowerCase().split(/\s+/);
  const matches = new Set(rows.filter(row => (!layer.value || layer.value === row.dataset.layer) &&
    tokens.every(token => searchText.get(row)!.includes(token))));
  let count = 0;
  for (const group of groups) {
    let visible = 0;
    for (const row of group.querySelectorAll<HTMLElement>("[data-component]")) {
      row.hidden = !matches.has(row) || (!!state.group && state.group !== group.dataset.catalogGroup);
      if (!row.hidden) visible++;
    }
    group.hidden = visible === 0;
    count += visible;
  }
  for (const link of sideLinks) link.parentElement!.hidden = !matches.has(rowsByHash.get(link.hash)!);
  const filtered = Boolean(search.value.trim() || layer.value);
  explorer.dataset.filtered = String(filtered);
  for (const sideGroup of explorer.querySelectorAll<HTMLElement>("[data-sidebar-group]")) {
    sideGroup.hidden = filtered && !sideGroup.querySelector("li:not([hidden])");
  }
  status.textContent = t(count === 1 ? "1 component" : `${count} components`, `${count} 件`);
  control("[data-catalog-empty]").hidden = count > 0;
}

let sequence = 0;
async function showLocation(hash: string, focus = false, sidebarLink?: HTMLAnchorElement) {
  const version = ++sequence;
  const previous = state.row;
  const row = state.row = rowsByHash.get(hash);
  if (previous !== row) resetDetailCopy();
  const categoryLink = categoryLinksByHash.get(hash);
  const category = row?.closest<HTMLElement>("[data-catalog-group]")?.dataset.catalogGroup;
  state.group = row ? "" : categoryLink?.dataset.groupLink ?? "";
  explorer.dataset.view = row ? "detail" : "index";
  inspector.hidden = !row;
  foundations.hidden = index.hidden = !!row;
  for (const link of [...categoryLinks, ...sideLinks]) {
    if (link.dataset.groupLink === (category ?? state.group) || (row && link.hash === hash)) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
  }
  filter();
  if (!row) {
    state.entry = undefined;
    const previewTab = control<HTMLButtonElement>("#catalog-view-tab-0");
    const codeTab = control<HTMLButtonElement>("#catalog-view-tab-1");
    previewTab.setAttribute("aria-selected", "true");
    previewTab.tabIndex = 0;
    codeTab.setAttribute("aria-selected", "false");
    codeTab.tabIndex = -1;
    control("#catalog-view-panel-0").hidden = false;
    control("#catalog-view-panel-1").hidden = true;
    if (focus) {
      const origin = previous?.querySelector<HTMLElement>("[data-inspect-id]");
      if (!sidebarLink && origin && !origin.closest("[hidden]")) origin.focus();
      else (sidebarLink ?? categoryLink ?? categoryLinks[0])?.focus();
    }
    return;
  }
  const selected = sideLinks.find(link => link.hash === hash);
  if (selected?.getClientRects().length) {
    const inner = selected.getBoundingClientRect(), outer = sidebar.getBoundingClientRect();
    if (inner.bottom > outer.bottom) sidebar.scrollTop += inner.bottom - outer.bottom;
    else if (inner.top < outer.top) sidebar.scrollTop += inner.top - outer.top;
  }
  if (!state.entry) {
    loading.hidden = false;
    detailBody.hidden = true;
  }
  retry.hidden = true;
  retry.onclick = () => { void showLocation(hash, true); };
  // A skip link can move focus without closing the inspector while the request is pending.
  const startHash = location.hash;
  const startFocus = document.activeElement;
  const shouldFocus = () => focus && location.hash === startHash &&
    (document.activeElement === startFocus || document.activeElement === document.body);
  try {
    const map = await loadCatalog();
    if (version !== sequence) return;
    const entry = map.get(row.dataset.component!);
    if (!entry) throw new Error("Missing catalog entry");
    state.entry = entry;
    renderDetail(entry, row);
    loading.hidden = true;
    detailBody.hidden = false;
    if (shouldFocus()) {
      inspector.scrollIntoView({ block: "start" });
      title.focus({ preventScroll: true });
    }
  } catch {
    if (version !== sequence) return;
    state.entry = undefined;
    loading.hidden = detailBody.hidden = true;
    retry.hidden = false;
    if (shouldFocus()) retry.focus();
  }
}

control("[data-catalog-controls]").hidden = false;
syncKit();
search.addEventListener("input", filter);
layer.addEventListener("change", filter);
window.addEventListener("hashchange", ({ newURL }) => {
  if (newURL !== location.href) return;
  const hash = new URL(newURL).hash;
  if (!hash || rowsByHash.has(hash) || categoryLinksByHash.has(hash)) void showLocation(hash, true);
});
explorer.addEventListener("click", event => {
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[data-catalog-nav][href]") : null;
  if (!link) return;
  event.preventDefault();
  if (location.hash !== link.hash) history.pushState(null, "", link.hash);
  void showLocation(link.hash, true, link.hasAttribute("data-group-link") ? link : undefined);
});
// The static list needs fragment targets without JS. Once the inspector handles
// these hashes, a late native jump to a hidden row can blur the user's next target.
for (const row of rows) row.removeAttribute("id");
void showLocation(location.hash, rowsByHash.has(location.hash));
