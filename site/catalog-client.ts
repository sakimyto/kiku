import { componentGroups, componentHash } from "./catalog-links.ts";
import type { ComponentEntry } from "../design-system/patterns.ts";
import { formatComponentCode, type ComponentCodeFormat } from "../src/catalog-format.ts";
import { encodeShareState } from "./studio-engine.ts";
import { bindCopy, codeBlock, el, lang, replacePreview, t } from "./service-ui.ts";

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

document.addEventListener("DOMContentLoaded", () => {
  const root = document.querySelector<HTMLElement>(".catalog-explorer");
  if (!root) return;
  const explorer = root;

  let cachePromise: Promise<Map<string, ComponentEntry>> | null = null;
  let previewTheme: "light" | "dark" =
    document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  let previewMobile = false;
  let codeFormat: ComponentCodeFormat = "html";
  const index = explorer.querySelector<HTMLElement>("[data-catalog-index]")!;
  const inspector = explorer.querySelector<HTMLElement>("#catalog-inspector")!;
  const controls = explorer.querySelector<HTMLElement>("[data-catalog-controls]")!;
  const search = controls.querySelector<HTMLInputElement>('input[type="search"]')!;
  const layer = controls.querySelector<HTMLSelectElement>("[data-layer-filter]")!;
  const groups = [...index.querySelectorAll<HTMLElement>("[data-catalog-group]")];
  const rows = [...index.querySelectorAll<HTMLElement>("[data-component]")];
  const rowsByHash = new Map(rows.map(row => [componentHash(row.dataset.component!), row]));
  const searchText = new Map(rows.map(row => [
    row, [row.querySelector(".catalog-row-copy")!.textContent, row.dataset.catalogKeywords]
      .join(" ").normalize("NFKC").toLowerCase(),
  ]));
  const categoryLinks = [...explorer.querySelectorAll<HTMLAnchorElement>("[data-group-link]")];
  const categoryLinksByHash = new Map(categoryLinks.map(link => [link.hash, link]));
  const status = index.querySelector<HTMLElement>('[role="status"]')!;
  const empty = index.querySelector<HTMLElement>("[data-catalog-empty]")!;
  controls.hidden = false;
  const kitIds = new Set<string>();
  const kitRowButtons = new Map<string, HTMLButtonElement>();

  // Keep the selected kit available in both views.
  const kitBar = el("div", "", "catalog-kit-bar");
  kitBar.id = "catalog-kit-bar";
  kitBar.setAttribute("role", "region");
  kitBar.setAttribute("aria-label", t("Component kit builder", "コンポーネント一括追加キット"));
  kitBar.hidden = true;
  const kitCount = el("span", "", "k-badge k-badge--tone-info");
  const kitCmd = el("code", "", "mono-meta");
  const kitFormatSelect = document.createElement("select");
  kitFormatSelect.className = "k-input";
  kitFormatSelect.id = "catalog-kit-format";
  kitFormatSelect.style.inlineSize = "auto";
  kitFormatSelect.setAttribute("aria-label", t("Kit output format", "キット出力形式"));
  for (const [val, labelText] of [
    ["react", "React (TSX)"],
    ["html", "HTML"],
    ["vue", "Vue"],
  ] as const) {
    const opt = el("option", labelText);
    opt.value = val;
    kitFormatSelect.append(opt);
  }
  let kitFormat: ComponentCodeFormat = "react";
  const currentKitCli = () =>
    `npx @sakimyto/kiku add ${[...kitIds].join(" ")} --format ${kitFormat}`;
  const kitCopyBtn = el(
    "button",
    t("Copy CLI", "CLI をコピー"),
    "k-button k-button--variant-primary k-button--size-sm hover:underline focus-visible:outline-2 disabled:border-dashed",
  );
  kitCopyBtn.type = "button";
  kitCopyBtn.id = "catalog-kit-copy";
  bindCopy(kitCopyBtn, currentKitCli);
  const kitClearBtn = el(
    "button",
    t("Clear", "クリア"),
    "k-button k-button--variant-secondary k-button--size-sm hover:underline focus-visible:outline-2 disabled:border-dashed",
  );
  kitClearBtn.type = "button";
  kitClearBtn.id = "catalog-kit-clear";
  kitBar.append(kitCount, kitFormatSelect, kitCmd, kitCopyBtn, kitClearBtn);

  index.before(kitBar);

  function syncKitUi() {
    const count = kitIds.size;
    kitBar.hidden = count === 0;
    kitCount.textContent = t(`${count} in kit`, `${count} 件選択中`);
    kitCmd.textContent = count > 0 ? currentKitCli() : "";
    for (const [id, btn] of kitRowButtons) {
      const active = kitIds.has(id);
      btn.setAttribute("aria-pressed", String(active));
      btn.textContent = active ? t("✓ In Kit", "✓ 追加済") : t("+ Kit", "+ キット");
    }
  }

  function toggleKitId(id: string) {
    if (!/^[a-z0-9][a-z0-9-]*$/i.test(id)) return;
    if (kitIds.has(id)) kitIds.delete(id);
    else kitIds.add(id);
    syncKitUi();
  }

  kitFormatSelect.onchange = () => {
    const val = kitFormatSelect.value;
    kitFormat = val === "html" || val === "vue" ? val : "react";
    syncKitUi();
  };
  kitClearBtn.onclick = () => {
    kitIds.clear();
    syncKitUi();
  };

  for (const inspectBtn of explorer.querySelectorAll<HTMLElement>("[data-inspect-id]")) {
    const id = inspectBtn.dataset.inspectId;
    const actions = inspectBtn.closest("[data-component]")?.querySelector(".catalog-row-actions");
    if (!id || !actions) continue;
    const addBtn = el(
      "button",
      t("+ Kit", "+ キット"),
      "k-button k-button--variant-secondary k-button--size-sm catalog-inspect-btn hover:underline focus-visible:outline-2 disabled:border-dashed",
    );
    addBtn.type = "button";
    addBtn.dataset.kitId = id;
    addBtn.setAttribute("aria-pressed", "false");
    addBtn.onclick = () => toggleKitId(id);
    kitRowButtons.set(id, addBtn);
    actions.append(addBtn);
  }

  function loadCatalog() {
    if (!cachePromise) {
      cachePromise = fetch("/data/components.json")
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json() as Promise<ComponentsPayload>;
        })
        .then((payload) => new Map(payload.components.map((entry) => [entry.id, entry])))
        .catch((err) => {
          cachePromise = null;
          throw err;
        });
    }
    return cachePromise;
  }

  function formattedCode(entry: ComponentEntry, format: ComponentCodeFormat) {
    return formatComponentCode(
      { id: entry.id, name: entry.name, layer: entry.layer, html: entry.snippet },
      format,
    );
  }

  function buildAiPrompt(entry: ComponentEntry, format: ComponentCodeFormat) {
    const desc = lang === "ja" ? entry.descriptionJa : entry.descriptionEn;
    return [
      t(
        `Use Kiku's verified "${entry.name}" component (${entry.layer}, ${entry.ariaPattern}, ${format.toUpperCase()}).`,
        `Kiku の検証済み「${entry.name}」コンポーネント（${entry.layer} / ${entry.ariaPattern} / ${format.toUpperCase()}）を使ってください。`,
      ),
      t(
        `MCP lookup: kiku_find_component({ id: "${entry.id}", format: "${format}" })`,
        `MCP 参照: kiku_find_component({ id: "${entry.id}", format: "${format}" })`,
      ),
      `CLI: npx @sakimyto/kiku add ${entry.id} --format ${format}`,
      desc,
      "",
      formattedCode(entry, format),
    ].join("\n");
  }

  function renderDetail(entry: ComponentEntry, row: HTMLElement) {
    const origin = location.origin;
    const title = el("h3", entry.name);
    title.id = "catalog-inspector-title";
    title.tabIndex = -1;

    const meta = el("p", [
      componentGroups[entry.category][lang],
      entry.layer === "zero-js" ? "Zero-JS" : t("JS extension", "JS 拡張"),
      entry.ariaPattern,
    ].join(" / "), "mono-meta");

    const back = el("a", t("Back to components", "部品一覧に戻る"), "k-nav-link");
    const group = row.closest<HTMLElement>("[data-catalog-group]");
    back.href = group ? "#" + group.id : "#component-catalog";
    back.dataset.catalogNav = "";
    const mobileBtn = el("button", "375px",
      "k-button k-button--variant-secondary k-button--size-sm hover:underline focus-visible:outline-2 disabled:border-dashed");
    mobileBtn.type = "button";
    mobileBtn.setAttribute("aria-label", t("375px Mobile", "375px モバイル"));
    mobileBtn.setAttribute("aria-pressed", String(previewMobile));

    const themeBtn = el("button", t("Dark", "ダーク"),
      "k-button k-button--variant-secondary k-button--size-sm hover:underline focus-visible:outline-2 disabled:border-dashed");
    themeBtn.type = "button";
    themeBtn.setAttribute("aria-label", t("Dark preview", "ダーク表示"));
    themeBtn.setAttribute("aria-pressed", String(previewTheme === "dark"));

    const head = el("header", "", "catalog-detail-heading");
    head.append(back, meta, title);

    const desc = el("p", lang === "ja" ? entry.descriptionJa : entry.descriptionEn, "muted");

    let frame = document.createElement("iframe");
    frame.id = "catalog-inspector-frame";
    frame.className = "catalog-inspector-frame";
    frame.dataset.viewport = previewMobile ? "mobile" : "desktop";
    frame.setAttribute("sandbox", "allow-scripts");
    frame.title = `${entry.name} — ${t("Live preview", "ライブプレビュー")}`;
    frame.srcdoc = specimenDoc(entry, previewTheme, origin);

    mobileBtn.onclick = () => {
      previewMobile = !previewMobile;
      mobileBtn.setAttribute("aria-pressed", String(previewMobile));
      frame.dataset.viewport = previewMobile ? "mobile" : "desktop";
    };

    themeBtn.onclick = () => {
      previewTheme = previewTheme === "dark" ? "light" : "dark";
      themeBtn.setAttribute("aria-pressed", String(previewTheme === "dark"));
      frame = replacePreview(frame, specimenDoc(entry, previewTheme, origin));
    };

    const formatBar = el("div", "", "tool-row");
    formatBar.setAttribute("role", "group");
    formatBar.setAttribute("aria-label", t("Code format", "コード形式"));
    const formats: readonly (readonly [ComponentCodeFormat, string])[] = [
      ["html", "HTML"],
      ["react", "React (TSX)"],
      ["vue", "Vue"],
    ];
    const formatBtns = new Map<ComponentCodeFormat, HTMLButtonElement>();
    const cliCommand = el("code", `npx @sakimyto/kiku add ${entry.id} --format ${codeFormat}`, "mono-meta");
    const codePre = codeBlock(formattedCode(entry, codeFormat));
    const copyLabelFor = (fmt: ComponentCodeFormat) =>
      fmt === "react"
        ? t("Copy TSX", "TSX をコピー")
        : fmt === "vue"
          ? t("Copy Vue", "Vue をコピー")
          : t("Copy HTML", "HTML をコピー");

    const copyHtmlBtn = el(
      "button",
      copyLabelFor(codeFormat),
      "k-button k-button--variant-primary k-button--size-md hover:underline focus-visible:outline-2 disabled:border-dashed",
    );
    copyHtmlBtn.type = "button";
    bindCopy(copyHtmlBtn, () => formattedCode(entry, codeFormat));

    for (const [fmt, labelText] of formats) {
      const btn = el(
        "button",
        labelText,
        "k-button k-button--variant-secondary k-button--size-sm hover:underline focus-visible:outline-2 disabled:border-dashed",
      );
      btn.type = "button";
      btn.dataset.codeFormat = fmt;
      btn.setAttribute("aria-pressed", String(codeFormat === fmt));
      btn.onclick = () => {
        codeFormat = fmt;
        for (const [otherFmt, otherBtn] of formatBtns) {
          otherBtn.setAttribute("aria-pressed", String(otherFmt === fmt));
        }
        codePre.textContent = formattedCode(entry, fmt);
        cliCommand.textContent = `npx @sakimyto/kiku add ${entry.id} --format ${fmt}`;
        const nextLabel = copyLabelFor(fmt);
        copyHtmlBtn.textContent = nextLabel;
        copyHtmlBtn.dataset.label = nextLabel;
      };
      formatBtns.set(fmt, btn);
      formatBar.append(btn);
    }
    const copyCliBtn = el(
      "button",
      t("Copy CLI", "CLI をコピー"),
      "k-button k-button--variant-secondary k-button--size-sm hover:underline focus-visible:outline-2 disabled:border-dashed",
    );
    copyCliBtn.type = "button";
    bindCopy(copyCliBtn, () => `npx @sakimyto/kiku add ${entry.id} --format ${codeFormat}`);
    formatBar.append(cliCommand, copyCliBtn);

    const copyPromptBtn = el(
      "button",
      t("Copy AI prompt", "AI 指示をコピー"),
      "k-button k-button--variant-secondary k-button--size-md hover:underline focus-visible:outline-2 disabled:border-dashed",
    );
    copyPromptBtn.type = "button";
    bindCopy(copyPromptBtn, () => buildAiPrompt(entry, codeFormat));

    const toggleKitBtn = el(
      "button",
      kitIds.has(entry.id) ? t("✓ In Kit", "✓ キットに追加済み") : t("+ Add to Kit", "+ キットに追加"),
      "k-button k-button--variant-secondary k-button--size-md hover:underline focus-visible:outline-2 disabled:border-dashed",
    );
    toggleKitBtn.type = "button";
    toggleKitBtn.setAttribute("aria-pressed", String(kitIds.has(entry.id)));
    toggleKitBtn.onclick = () => {
      toggleKitId(entry.id);
      const active = kitIds.has(entry.id);
      toggleKitBtn.setAttribute("aria-pressed", String(active));
      toggleKitBtn.textContent = active ? t("✓ In Kit", "✓ キットに追加済み") : t("+ Add to Kit", "+ キットに追加");
    };

    const actions = el("div", "", "tool-row");
    actions.append(copyHtmlBtn, copyPromptBtn, toggleKitBtn);

    const encoded = encodeShareState({ tab: "check", code: entry.snippet });
    const studioHref = (lang === "ja" ? "/ja/studio/" : "/studio/") + (encoded ? `#s=${encoded}` : "");
    const studioLink = el(
      "a",
      t("Try in Browser ↗", "Webで試す ↗"),
      "k-button k-button--variant-secondary k-button--size-md btn-link hover:underline focus-visible:outline-2",
    );
    studioLink.href = studioHref;
    actions.append(studioLink);

    const preview = el("section", "", "catalog-preview stack");
    const previewBar = el("div", "", "tool-row");
    previewBar.append(el("h4", t("Live preview", "ライブプレビュー")), mobileBtn, themeBtn);
    preview.append(previewBar, frame);
    const codeSection = el("section", "", "stack");
    codeSection.append(el("h4", t("Use this component", "この部品を使う")), formatBar, codePre, actions);
    const related = row.querySelector<HTMLTemplateElement>("[data-component-notes]");
    inspector.replaceChildren(head, desc, preview, codeSection);
    if (related) inspector.append(related.content.cloneNode(true));
  }

  let selectedGroup = "";
  let openRow: HTMLElement | undefined;

  function filterIndex() {
    const query = search.value.trim().normalize("NFKC").toLowerCase().split(/\s+/);
    let count = 0;
    for (const group of groups) {
      let groupCount = 0;
      for (const row of group.querySelectorAll<HTMLElement>("[data-component]")) {
        const match = (!selectedGroup || selectedGroup === group.dataset.catalogGroup) &&
          (!layer.value || layer.value === row.dataset.layer) &&
          query.every(word => searchText.get(row)!.includes(word));
        row.hidden = !match;
        if (match) groupCount++;
      }
      group.hidden = groupCount === 0;
      count += groupCount;
    }
    for (const link of categoryLinks) {
      const active = link.dataset.groupLink === selectedGroup;
      if (active) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
    status.textContent = t(count === 1 ? "1 component" : count + " components", count + " 件");
    empty.hidden = count !== 0;
  }

  let viewSequence = 0;
  function showLocation(hash: string, focus = false, sidebarLink?: HTMLAnchorElement) {
    const sequence = ++viewSequence;
    const previousRow = openRow;
    const row = openRow = rowsByHash.get(hash);
    if (!row) {
      const categoryLink = categoryLinksByHash.get(hash);
      selectedGroup = categoryLink?.dataset.groupLink ?? "";
      inspector.hidden = true;
      inspector.replaceChildren();
      index.hidden = false;
      filterIndex();
      if (focus) {
        const origin = previousRow?.querySelector<HTMLAnchorElement>("[data-inspect-id]");
        if (!sidebarLink && origin && !origin.closest("[hidden]")) {
          origin.focus();
        } else {
          explorer.scrollIntoView({ block: "start" });
          (sidebarLink ?? categoryLink ?? categoryLinks[0])?.focus({ preventScroll: true });
        }
      }
      return;
    }
    const category = row.closest<HTMLElement>("[data-catalog-group]")?.dataset.catalogGroup;
    for (const link of categoryLinks) {
      if (link.dataset.groupLink === category) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
    index.hidden = true;
    inspector.hidden = false;
    inspector.replaceChildren(el("p", t("Loading component…", "部品を読み込んでいます…"), "muted"));
    void loadCatalog().then(map => {
      if (sequence !== viewSequence) return;
      const entry = map.get(row.dataset.component!);
      if (!entry) throw new Error("Missing catalog entry");
      renderDetail(entry, row);
      inspector.scrollIntoView({ block: "start" });
      if (focus) inspector.querySelector<HTMLElement>("h3")!.focus({ preventScroll: true });
    }).catch(() => {
      if (sequence !== viewSequence) return;
      const retry = el("button", t("Retry", "再試行"),
        "k-button k-button--variant-secondary k-button--size-sm hover:underline focus-visible:outline-2 disabled:border-dashed");
      retry.type = "button";
      retry.onclick = () => showLocation(hash, true);
      inspector.replaceChildren(el("p", t("Could not load this component.", "部品を読み込めませんでした。")), retry);
    });
  }

  function browse() {
    if (openRow) {
      history.replaceState(null, "", "#component-catalog");
      showLocation("#component-catalog");
    } else {
      filterIndex();
    }
  }

  search.addEventListener("input", browse);
  layer.addEventListener("change", browse);
  window.addEventListener("hashchange", ({ newURL }) => {
    if (newURL !== location.href) return;
    const hash = new URL(newURL).hash;
    if (!hash || rowsByHash.has(hash) || categoryLinksByHash.has(hash)) showLocation(hash, true);
  });
  explorer.addEventListener("click", (event) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[data-catalog-nav]") : null;
    if (!link) return;
    event.preventDefault();
    if (location.hash !== link.hash) history.pushState(null, "", link.hash);
    showLocation(link.hash, true, link.hasAttribute("data-group-link") ? link : undefined);
  });
  showLocation(location.hash);
});
