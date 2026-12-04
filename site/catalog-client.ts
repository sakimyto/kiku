import type { ComponentEntry } from "../design-system/patterns.ts";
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
  let activeEntry: ComponentEntry | null = null;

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

  function buildAiPrompt(entry: ComponentEntry) {
    const desc = lang === "ja" ? entry.descriptionJa : entry.descriptionEn;
    return [
      t(
        `Use Kiku's verified "${entry.name}" component (${entry.layer}, ${entry.ariaPattern}).`,
        `Kiku の検証済み「${entry.name}」コンポーネント（${entry.layer} / ${entry.ariaPattern}）を使ってください。`,
      ),
      t(
        `MCP lookup: kiku_find_component({ id: "${entry.id}" })`,
        `MCP 参照: kiku_find_component({ id: "${entry.id}" })`,
      ),
      desc,
      "",
      entry.snippet,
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
    headControls.append(themeBtn, closeBtn);
    head.append(titleGroup, headControls);

    const desc = el("p", lang === "ja" ? entry.descriptionJa : entry.descriptionEn, "muted");

    const frame = document.createElement("iframe");
    frame.id = "catalog-inspector-frame";
    frame.className = "catalog-inspector-frame";
    frame.setAttribute("sandbox", "allow-scripts");
    frame.title = `${entry.name} — ${t("Live preview", "ライブプレビュー")}`;
    frame.srcdoc = specimenDoc(entry, previewTheme, origin);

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

    const codePre = codeBlock(entry.snippet);

    const copyHtmlBtn = el(
      "button",
      t("Copy HTML", "HTML をコピー"),
      "k-button k-button--variant-primary k-button--size-md hover:underline focus-visible:outline-2 disabled:border-dashed",
    );
    copyHtmlBtn.type = "button";
    bindCopy(copyHtmlBtn, () => entry.snippet);

    const copyPromptBtn = el(
      "button",
      t("Copy AI prompt", "AI 指示をコピー"),
      "k-button k-button--variant-secondary k-button--size-md hover:underline focus-visible:outline-2 disabled:border-dashed",
    );
    copyPromptBtn.type = "button";
    bindCopy(copyPromptBtn, () => buildAiPrompt(entry));

    const actions = el("div", "", "tool-row");
    actions.append(copyHtmlBtn, copyPromptBtn);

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
    body.append(codePre, actions);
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
