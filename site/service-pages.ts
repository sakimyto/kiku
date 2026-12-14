import { button, card, componentIndex, tabs } from "../design-system/patterns.ts";
import { caseLinks, componentHash } from "./catalog-links.ts";
import { esc } from "./html.ts";
import { routePath, type Locale } from "./routes.ts";

const inputClass = "k-input focus-visible:outline-2 disabled:border-dashed invalid:border-border-danger";
type Translate = (en: string, ja: string) => string;
const action = (id: string, label: string, primary = false) =>
  `<button type="button" class="${button(primary ? "primary" : "secondary")}" id="${id}">${label}</button>`;
const row = (...items: string[]) => `<div class="tool-row">${items.join("")}</div>`;
const slot = (id: string, classes = "stack stack-tight", live = false) =>
  `<div id="${id}" class="${classes}"${live ? ' aria-live="polite"' : ""}></div>`;
const editor = (id: string, label: string) =>
  `<label for="${id}">${label}</label><textarea id="${id}" spellcheck="false" class="${inputClass} tool-editor"></textarea>`;
const status = (id: string) => `<output id="${id}" aria-live="polite"></output>`;

export function studioPage(t: Translate) {
  const check = `<div class="studio-toolbar">
    ${row(
      `<label for="studio-scenario">${t("Sample", "サンプル")}</label>`,
      `<select id="studio-scenario" class="${inputClass}">
        <option value="brokenModal">${t("Broken Modal (z-index & contrast)", "壊れたモーダル（重なり順・文字色）")}</option>
        <option value="contrastZIndex">${t("Low Contrast & Z-Index", "薄い文字色と重なり順")}</option>
        <option value="conflictingFlex">${t("Conflicting Flex / Block", "競合する Flex / Block")}</option>
        <option value="aiFormA11y">${t("Form Accessibility (4 bugs)", "フォームのラベル・ARIA不備")}</option>
        <option value="mobileTapOverflow">${t("Mobile Overflow & Small Tap", "スマホ幅はみ出し・小さいボタン")}</option>
        <option value="darkCardContrast">${t("Unreadable Dark Card", "ダーク背景での文字潰れ")}</option>
      </select>`,
    )}
    ${row(
      action("load-file", t("Load file", "ファイル読込")),
      `<input type="file" id="snippet-file" class="${inputClass}" accept=".html,.htm,.jsx,.tsx,.vue,.svelte,.astro,.txt" hidden>`,
      `<p id="snippet-file-status" aria-live="polite"></p>`,
    )}
    </div><div class="studio-split fix-split"><div class="studio-pane">
    ${editor("snippet", t("Paste HTML or JSX", "HTML・JSX コードを貼り付け"))}
    ${row(
      `<button type="button" class="${button("primary")}" id="fix" aria-disabled="true">${t("Auto-fix all", "一括で自動修正")}</button>`,
      `<button type="button" class="${button("secondary")}" id="undo-fix" hidden>${t("Undo", "元に戻す")}</button>`,
      action("prompt", t("Copy AI prompt", "AI修正指示をコピー")),
    )}
    </div><div class="studio-pane">
    <div class="card-head">${row(`<h2 id="preview-title" tabindex="-1">${t("Preview", "プレビュー")}</h2>`, `<span id="preview-size" class="mono-meta"></span>`)}<div class="tool-row">${status("analysis")}
      <button type="button" id="retry-live" class="${button("secondary", "sm")}" hidden>${t("Retry browser check", "実測を再試行")}</button>
      <output id="live-analysis" aria-live="polite" hidden></output><output id="studio-health" aria-live="polite" hidden></output></div></div>
    <iframe id="studio-preview-frame" sandbox="" title="${t("Preview", "プレビュー")}"></iframe>
    <div class="stack stack-tight"><div class="tool-row" id="repair-review" hidden>
      <button type="button" class="${button("secondary")}" id="peek-before" aria-controls="studio-preview-frame" aria-pressed="false">${t("Compare before fix", "修正前と比較")}</button>
      ${status("repair-proof")}
    </div>${row(
      `<button type="button" class="${button("secondary", "sm")}" id="preview-mobile" aria-pressed="false">${t("Mobile width", "スマホ幅")}</button>`,
      `<button type="button" class="${button("secondary", "sm")}" id="preview-dark" aria-pressed="false">${t("Dark mode", "ダーク表示")}</button>`,
      `<button type="button" class="${button("secondary", "sm")}" id="preview-xray" aria-pressed="false">${t("Focus order", "フォーカス順")}</button>`,
    )}</div>
    </div></div>${slot("changes")}${slot("findings", "findings-grid", true)}${slot("live-findings", "findings-grid", true)}
    <details class="k-disclosure" id="check-more-tools"><summary>${t("Share & export (URL, Markdown report, SVG badge)", "共有・書き出し（URL共有・レポート保存・バッジ）")}</summary>
      <p id="export-status" hidden></p>
      ${row(action("share", t("Copy share URL", "共有URLをコピー")),
        action("export-report", t("Download report (.md)", "レポート保存 (.md)")),
        `<button type="button" class="${button("secondary")}" id="copy-badge" aria-describedby="export-status" disabled>${t("Copy SVG badge", "SVGバッジをコピー")}</button>`)}
    </details><iframe id="studio-audit-frame" class="studio-audit-frame" sandbox="allow-scripts" inert aria-hidden="true" tabindex="-1" title="${t("Isolated live audit runner", "隔離されたライブ実測ランナー")}"></iframe>`;
  const live = `<section id="url-launchpad" class="${card("default")} stack stack-tight" aria-label="${t("Check any URL via CLI", "コマンド1行でURLを検査")}">
    <h2 class="spec-heading">${t("Option 1: Check any URL or localhost with 1 CLI command", "方法1：コマンド1行で URL・localhost を全自動検査")}</h2>
    <p class="prose muted">${t("Copy and run the CLI command in your terminal to check menus, dialogs, forms, and dark mode in Chromium.", "CLI コマンドをターミナルで実行すると、メニュー・ダイアログ・フォーム・ダークモードを Chromium で自動検査します。")}</p>
    <label for="audit-target-url">${t("Your URL", "検査したい URL")}</label>
    ${row(
      `<input type="url" id="audit-target-url" class="${inputClass}" value="http://localhost:3000" placeholder="https://example.com or http://localhost:3000">`,
      action("copy-audit-command", t("Copy CLI command", "CLI コマンドをコピー"), true),
    )}
    ${status("audit-url-status")}
    ${slot("url-launchpad-files", "convert-files")}
    <details class="k-disclosure" id="url-import-options"><summary>${t("Or import public HTML", "または公開 HTML を読み込む")}</summary><p>${t("Imports HTML into Check Code only if this browser can read it directly. This does not run the URL’s UI states.", "ブラウザから直接読める HTML を「コードを検査」に取り込みます。URL 上の画面操作は行いません。")}</p>${row(action("audit-url-run", t("Import HTML into Check Code", "HTML をコード検査に読み込む")))}${status("audit-import-status")}</details>
  </section>
  <section class="${card("default")} stack stack-tight" aria-label="${t("Inspect an open page in browser", "開いている画面をその場で検査")}">
    <h2 class="spec-heading">${t("Option 2: No install — inspect an open page in your browser", "方法2：インストール不要・開いている画面をその場で検査")}</h2>
    <p class="prose muted">${t("Try the live overlay on a broken sample, or drag the button to your bookmarks bar to inspect any site locally.", "壊れたサンプル画面で動きを試すか、ボタンをブックマークバーへドラッグして任意のサイトで使えます。")}</p>
    ${row(
      action("audit-sample", t("See demo on broken modal", "壊れたサンプル画面で試す"), true),
      `<a class="${button("secondary")} btn-link" href="#live-bookmarklet" draggable="true" id="live-bookmarklet">${t("⋮⋮ kiku Live Check", "⋮⋮ kiku 画面検査")}</a>`,
      action("launch", t("Check this page", "このページを検査")),
    )}
    <iframe id="live-demo-frame" sandbox="allow-scripts" title="${t("Broken modal with Live Auditor", "ページ実測付きの壊れたモーダル")}" hidden></iframe>
  </section>
  <details class="k-disclosure"><summary>${t("Or run the standalone script in DevTools Console", "または単体スクリプトを開発者コンソールで実行")}</summary>${slot("console-snippets")}</details>`;
  const palette = `${slot("brands")}${row(`<label for="brand">${t("Brand color", "ブランド色")}</label><input type="color" id="brand" class="${inputClass}"><label for="hex">Hex</label><input id="hex" class="${inputClass}" size="9" maxlength="7">`, action("copy-palette-css", t("Copy :root CSS", ":root CSS をコピー"), true), action("share-palette", t("Copy share URL", "共有URLをコピー")))}
    ${status("palette-status")}${slot("palette-preview")}<details class="k-disclosure" id="palette-advanced"><summary>${t("Advanced: color-blindness check, 2-color fixer & Tailwind / SwiftUI export", "詳細ツール：色覚確認・2色コントラスト補正・Tailwind / SwiftUI 出力")}</summary><div class="stack"><div id="cvd-controls" class="tool-row" role="group" aria-label="${t("Color vision simulation", "色覚シミュレーション")}"></div><section id="palette-live-app" class="stack stack-tight" aria-label="${t("Live app preview", "実アプリプレビュー")}"></section>${slot("palette-matrix")}<section id="contrast-lab" class="stack stack-tight" aria-label="${t("Contrast pair solver", "コントラスト自動補正")}"></section>${slot("palette-files")}</div></details>`;
  const convert = `<div class="studio-toolbar">
    ${row(action("cssVars", "CSS Variables"), action("dtcgJson", "W3C DTCG"), action("figmaJson", "Figma Variables"))}
    ${row(`<label for="format">${t("Source format", "入力形式")}</label><select class="${inputClass}" id="format">${["auto", "css", "dtcg", "figma"].map((v) => `<option value="${v}">${v.toUpperCase()}</option>`).join("")}</select>`, action("share-convert", t("Copy share URL", "共有URLをコピー")))}
    </div><div class="studio-split convert-split"><div class="studio-pane">
    ${editor("tokens", t("Design tokens", "デザイントークン"))}
    </div><div class="studio-pane">
    ${status("convert-status")}${slot("convert-files", "convert-files")}
    </div></div>${slot("convert-alerts")}${slot("convert-swatches", "swatch-grid")}`;
  const entries = [
    [t("1. Check Code", "1. コードを検査"), check],
    [t("2. Check a URL", "2. URLを検査"), live],
    [t("AA Palette", "AA配色を作成"), palette],
    [t("Convert Tokens", "トークン変換"), convert],
  ] as const;
  return [
    t("Try in Browser", "Webで試す"),
    t(
      "Check and fix HTML or JSX here, or get a CLI command for a URL.",
      "HTML・JSX をここで検査・修正。URL には CLI コマンドを作成。",
    ),
    `<div class="tool-workspace">${tabs(
      "studio",
      t("Browser tools", "ブラウザ検査ツール"),
      entries.map(([name, panel]) => [name, `<div class="stack">${panel}</div>`]),
    )}</div>`,
    entries.map(([name], i) => `- [${name}](#tab=${["check", "live", "palette", "convert"][i]})`).join("\n"),
  ] as const;
}

export function labSections(t: Translate, lang: Locale) {
  const cases = new Set(Object.values(caseLinks).flat());
  const related = [...cases].map(id => `<template data-related-case="${id}"><h4>${t("Try the reference components", "対応する部品を試す")}</h4><ul>${componentIndex
    .filter(entry => caseLinks[entry.id]?.includes(id))
    .map(entry => `<li><a class="k-nav-link" href="${routePath("reference", lang)}${esc(componentHash(entry.id))}">${esc(entry.name)}</a></li>`).join("")}</ul></template>`).join("");
  return [
    [
      undefined,
      t("Browse reproductions", "再現例を探す"),
      `<div class="side-layout lab-layout tool-workspace">
    <aside class="side-nav lab-side"><label class="k-native-field">${t("Search for a symptom or code", "症状・診断コードで検索")}<input id="lab-search" type="search" class="${inputClass}" placeholder="${t("Focus, clipping, ARIA…", "フォーカス、はみ出し、ARIA…")}"></label>
    <div id="lab-categories"></div>
    <nav id="exhibits" class="side-scroll lab-exhibit-list" aria-label="${t("Reproductions", "再現例")}"></nav>
    <a class="k-nav-link" href="${routePath("invariants", lang)}">${t("Rules and verification", "検査ルールと検証結果")}</a></aside>
    <div class="catalog-content stack lab-main"><header class="lab-stage-head">
      <div class="stack stack-tight"><p id="exhibit-code" class="mono-meta"></p><h3 id="exhibit-title" tabindex="-1"></h3></div>
      ${slot("lab-filters", "tool-row")}</header><p id="lab-empty" role="status" hidden>${t("No cases match. Try another term or switch check types.", "一致する再現例がありません。検索語や検査の種類を変えてください。")}</p>
    <div id="lab-case" class="stack"><div class="lab-workspace-detail"><div class="${card("default")} lab-card lab-stage">
    ${row(`<div class="seg" role="group" aria-label="${t("Version", "比較する版")}">
      <button type="button" id="broken" class="${button("ghost", "sm")}" aria-pressed="true">${t("Broken", "修正前")}</button>
      <button type="button" id="fixed" class="${button("ghost", "sm")}" aria-pressed="false">${t("Fixed", "修正後")}</button></div>`, status("metric"))}
    <iframe id="lab-preview-frame" sandbox="allow-scripts" title="${t("Interactive exhibit", "操作できる展示例")}"></iframe></div>
    <article class="stack lab-explanation" aria-labelledby="exhibit-title"><h4>${t("Why tests miss it", "テストで見逃す理由")}</h4><p id="why"></p>${slot("diff")}${row(action("lab-prompt", t("Copy AI fix prompt", "修正指示をコピー")), `<a id="lab-studio" class="${button("secondary")} btn-link" hidden>${t("Try in Browser", "Webで試す")}</a>`)}</article></div><section id="lab-related" class="catalog-related" hidden></section></div>${related}</div></div>`,
    ],
    [
      "setup",
      t("60-second setup", "60秒で導入設定"),
      `<div class="tool-workspace stack">
        <div class="setup-controls">
          <div class="stack stack-tight"><h3>${t("Stack", "開発環境")}</h3>${slot("stacks")}</div>
          <div class="stack stack-tight"><h3>${t("Tool", "検査ツール")}</h3>${slot("tools")}</div>
        </div>
        ${status("setup-summary")}<div id="setup-cli" class="tool-row"></div><p><a class="k-nav-link" href="${routePath("docs", lang)}#docs-install">${t("See install options in Docs →", "詳しいインストール手順を見る →")}</a></p>${slot("setup-files", "setup-grid")}
        <p><a class="k-nav-link" href="${routePath("home", lang)}#beta">${t("Share a beta test result →", "ベータ検証の結果を共有する →")}</a></p>
      </div>`,
    ],
  ] as const;
}
