import type { ComponentEntry } from "../design-system/patterns.ts";
import { formatComponentCode, type ComponentCodeFormat } from "../src/catalog-format.ts";
import { encodeShareState } from "./studio-engine.ts";
import { bindCopy, codeBlock, el, lang, t } from "./service-ui.ts";

interface ComponentsPayload {
  total: number;
  zeroJs: number;
  jsExtension: number;
  components: ComponentEntry[];
}

function extractClasses(html: string): string[] {
  const seen = new Set<string>();
  for (const match of html.matchAll(/\bclass="([^"]+)"/g)) {
    for (const token of match[1]!.split(/\s+/)) {
      if (token) seen.add(token);
    }
  }
  return [...seen];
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
  const explorer = document.querySelector(".catalog-explorer");
  if (!explorer) return;

  let cachePromise: Promise<Map<string, ComponentEntry>> | null = null;
  let dialog: HTMLDialogElement | null = null;
  let opener: HTMLElement | null = null;
  let openSeq = 0;
  let previewTheme: "light" | "dark" =
    document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  let previewMobile = false;
  let codeFormat: ComponentCodeFormat = "html";
  let activeEntry: ComponentEntry | null = null;
  const kitIds = new Set<string>();
  const kitRowButtons = new Map<string, HTMLButtonElement>();

  // Progressive Kit Builder bar right above the catalog table (hidden when empty)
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

  const tableWrap = explorer.querySelector(".k-table");
  if (tableWrap?.parentElement) {
    tableWrap.parentElement.insertBefore(kitBar, tableWrap);
  }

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
    if (!id || !inspectBtn.parentElement) continue;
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
    inspectBtn.parentElement.append(addBtn);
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

  function ensureDialog() {
    if (dialog) return dialog;
    const dlg = document.createElement("dialog");
    dlg.id = "catalog-inspector-dialog";
    dlg.className = "k-dialog catalog-inspector-dialog";
    dlg.setAttribute("aria-labelledby", "catalog-inspector-title");
    dlg.addEventListener("click", (event) => {
      if (event.target !== dlg) return;
      if (event.clientX === 0 && event.clientY === 0) return;
      const rect = dlg.getBoundingClientRect();
      const outside =
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom;
      if (outside) dlg.close();
    });
    dlg.addEventListener("close", () => {
      opener?.focus();
    });
    document.body.append(dlg);
    dialog = dlg;
    return dlg;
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

  function renderDialog(entry: ComponentEntry) {
    activeEntry = entry;
    const dlg = ensureDialog();
    const origin = location.origin;
    const title = el("h2", entry.name);
    title.id = "catalog-inspector-title";

    const layerBadge = el(
      "span",
      entry.layer === "zero-js" ? "Zero-JS" : t("JS Extension", "JS 拡張"),
      "k-badge k-badge--tone-" + (entry.layer === "zero-js" ? "success" : "info"),
    );
    const ariaBadge = el("span", entry.ariaPattern, "k-badge k-badge--tone-neutral");

    const mobileBtn = el(
      "button",
      t("375px Mobile", "375px モバイル"),
      "k-button k-button--variant-secondary k-button--size-sm hover:underline focus-visible:outline-2 disabled:border-dashed",
    );
    mobileBtn.type = "button";
    mobileBtn.setAttribute("aria-pressed", String(previewMobile));

    const themeBtn = el(
      "button",
      t("Dark preview", "ダーク表示"),
      "k-button k-button--variant-secondary k-button--size-sm hover:underline focus-visible:outline-2 disabled:border-dashed",
    );
    themeBtn.type = "button";
    themeBtn.setAttribute("aria-pressed", String(previewTheme === "dark"));

    const closeBtn = el(
      "button",
      t("Close", "閉じる"),
      "k-button k-button--variant-secondary k-button--size-sm hover:underline focus-visible:outline-2 disabled:border-dashed",
    );
    closeBtn.type = "button";
    closeBtn.onclick = () => dlg.close();

    const head = el("div", "", "card-head");
    const titleGroup = el("div", "", "tool-row");
    titleGroup.append(title, layerBadge, ariaBadge);
    const headControls = el("div", "", "tool-row");
    headControls.append(mobileBtn, themeBtn, closeBtn);
    head.append(titleGroup, headControls);

    const desc = el("p", lang === "ja" ? entry.descriptionJa : entry.descriptionEn, "muted");

    const frame = document.createElement("iframe");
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
      if (activeEntry) frame.srcdoc = specimenDoc(activeEntry, previewTheme, origin);
    };

    const classes = extractClasses(entry.snippet);
    const classRow = el("div", "", "tool-row");
    for (const cls of classes.slice(0, 10)) {
      classRow.append(el("code", `.${cls}`));
    }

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
      t("Open in Studio ↗", "スタジオで試す ↗"),
      "k-button k-button--variant-secondary k-button--size-md btn-link hover:underline focus-visible:outline-2",
    );
    studioLink.href = studioHref;
    actions.append(studioLink);

    const body = el("div", "", "stack");
    body.append(head, desc, frame);
    if (classes.length) body.append(classRow);
    body.append(formatBar, codePre, actions);
    dlg.replaceChildren(body);
    if (!dlg.open) dlg.showModal();
    closeBtn.focus();
  }

  explorer.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-inspect-id]") : null;
    if (!target) return;
    const id = target.dataset.inspectId;
    if (!id) return;
    opener = target;
    const seq = ++openSeq;
    void loadCatalog()
      .then((map) => {
        if (seq !== openSeq) return;
        const entry = map.get(id);
        if (entry) renderDialog(entry);
      })
      .catch(() => {
        // Transient fetch error cleared cachePromise so the user can retry.
      });
  });
});
