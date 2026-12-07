import { button, card, tabs } from "../design-system/patterns.ts";

const inputClass = "k-input focus-visible:outline-2 disabled:border-dashed invalid:border-border-danger";
type Translate = (en: string, ja: string) => string;
const action = (id: string, label: string, primary = false) =>
  `<button type="button" class="${button(primary ? "primary" : "secondary")}" id="${id}">${label}</button>`;
const row = (...items: string[]) => `<div class="tool-row">${items.join("")}</div>`;
const slot = (id: string, classes = "stack stack-tight") => `<div id="${id}" class="${classes}"></div>`;
const editor = (id: string, label: string) =>
  `<label for="${id}">${label}</label><textarea id="${id}" spellcheck="false" class="${inputClass} tool-editor"></textarea>`;
const status = (id: string) => `<output id="${id}" aria-live="polite"></output>`;

export function studioPage(t: Translate) {
  const check = `<div class="studio-toolbar">
    ${row(action("brokenModal", t("Broken Modal", "壊れたモーダル")), action("contrastZIndex", t("Contrast & Z-Index", "色と重なり順")), action("conflictingFlex", t("Conflicting Flex", "競合する Flex")))}
    ${row(action("load-file", t("Load file", "ファイルを読み込む")),
      `<select id="studio-scenario" class="${inputClass}" aria-label="${t("More live scenarios", "追加シナリオ")}">
        <option value="">${t("More scenarios…", "追加シナリオ…")}</option>
        <option value="aiFormA11y">${t("AI Form A11y (4 live checks)", "フォーム A11y（実測4件）")}</option>
        <option value="mobileTapOverflow">${t("Mobile Tap & Overflow", "モバイル幅＆タップ領域")}</option>
        <option value="darkCardContrast">${t("Dark Card Contrast", "ダーク背景コントラスト")}</option>
      </select>`,
      `<input type="file" id="snippet-file" class="${inputClass}" accept=".html,.htm,.jsx,.tsx,.vue,.svelte,.astro,.txt" hidden>
      <p id="snippet-file-status" aria-live="polite"></p>`)}
    </div><div class="studio-split fix-split"><div class="studio-pane">
    ${editor("snippet", t("HTML or JSX", "HTML または JSX"))}
    ${row(
      action("fix", t("Fix all", "一括修正"), true),
      `<button type="button" class="${button("secondary")}" id="undo-fix" hidden>${t("Undo", "元に戻す")}</button>`,
      `<button type="button" class="${button("secondary")}" id="peek-before" aria-pressed="false" hidden>${t("Peek before", "修正前を見る")}</button>`,
      action("prompt", t("Copy AI prompt", "AI 指示をコピー")),
      action("share", t("Copy share URL", "共有 URL")),
      action("export-report", t("Report .md", "レポート保存")),
    )}
    </div><div class="studio-pane">
    <div class="card-head"><h2>${t("Live Preview", "ライブプレビュー")}</h2><div class="tool-row">${status("analysis")}${status("studio-health")}</div></div>
    <iframe id="studio-preview-frame" sandbox="" title="${t("Live snippet preview", "入力コードのプレビュー")}"></iframe>
    ${row(
      `<button type="button" class="${button("secondary", "sm")}" id="preview-mobile" aria-pressed="false">${t("375px", "375px")}</button>`,
      `<button type="button" class="${button("secondary", "sm")}" id="preview-dark" aria-pressed="false">${t("Dark", "ダーク")}</button>`,
      `<button type="button" class="${button("secondary", "sm")}" id="preview-xray" aria-pressed="false">${t("X-Ray", "X線")}</button>`,
      `<button type="button" class="${button("secondary", "sm")}" id="copy-badge">${t("Badge", "バッジ")}</button>`,
      status("live-analysis"),
    )}
    </div></div>${slot("changes")}${slot("findings", "findings-grid")}${slot("live-findings", "findings-grid")}<iframe id="studio-audit-frame" class="studio-audit-frame" sandbox="allow-scripts" inert aria-hidden="true" tabindex="-1" title="${t("Isolated live audit runner", "隔離されたライブ実測ランナー")}"></iframe>`;
  const palette = `${slot("brands")}${row(`<label for="brand">${t("Brand color", "ブランド色")}</label><input type="color" id="brand" class="${inputClass}"><label for="hex">Hex</label><input id="hex" class="${inputClass}" size="9" maxlength="7">`, action("copy-palette-css", t("Copy :root CSS", ":root CSS をコピー"), true), action("share-palette", t("Copy palette URL", "配色 URL をコピー")))}
    ${status("palette-status")}<div id="cvd-controls" class="tool-row" role="group" aria-label="${t("Color vision simulation", "色覚シミュレーション")}"></div>${slot("palette-preview")}<section id="palette-live-app" class="${card("default")} stack stack-tight" aria-label="${t("Live app preview", "実アプリプレビュー")}"></section>${slot("palette-matrix")}<section id="contrast-lab" class="${card("default")} stack stack-tight" aria-label="${t("Contrast pair solver", "コントラスト自動補正")}"></section>${slot("palette-files")}`;
  const convert = `<div class="studio-toolbar">
    ${row(action("cssVars", "CSS Variables"), action("dtcgJson", "W3C DTCG"), action("figmaJson", "Figma Variables"))}
    ${row(`<label for="format">${t("Source format", "入力形式")}</label><select class="${inputClass}" id="format">${["auto", "css", "dtcg", "figma"].map((v) => `<option value="${v}">${v.toUpperCase()}</option>`).join("")}</select>`, action("share-convert", t("Copy share URL", "共有 URL をコピー")))}
    </div><div class="studio-split convert-split"><div class="studio-pane">
    ${editor("tokens", t("Design tokens", "デザイントークン"))}
    </div><div class="studio-pane">
    ${status("convert-status")}${slot("convert-files", "convert-files")}
    </div></div>${slot("convert-alerts")}${slot("convert-swatches", "swatch-grid")}`;
  const live = `<section id="url-launchpad" class="${card("default")} stack stack-tight" aria-label="${t("Audit any URL launchpad", "URL 即時診断ランチパッド")}">
    <label for="audit-target-url">${t("Target URL (public page, staging, or localhost)", "検査したい URL（公開ページ・検証環境・localhost）")}</label>
    ${row(
      `<input type="url" id="audit-target-url" class="${inputClass}" value="http://localhost:3000" placeholder="https://example.com or http://localhost:3000">`,
      action("audit-url-run", t("Generate & Check URL", "URL 診断・コマンド生成")),
    )}
    ${status("audit-url-status")}
    ${slot("url-launchpad-files", "convert-files")}
  </section>
  ${row(
    action("audit-sample", t("Audit broken sample", "壊れた画面で実測を見る"), true),
    action("launch", t("Audit this page", "このページを検査")),
    `<a class="${button("secondary")} btn-link" href="#live-bookmarklet" draggable="true" id="live-bookmarklet">${t("⋮⋮ kiku Live Audit", "⋮⋮ kiku 実測")}</a>`,
  )}
    <p>${t("Drag kiku Live Audit to your bookmarks to inspect another page. Measurements run entirely in your browser. No page content or findings are sent to a server.", "別のページを調べるには「kiku 実測」をブックマークバーへドラッグしてください。測定はブラウザ内で完結し、ページ内容や結果をサーバーに送りません。")}</p>
    <iframe id="live-demo-frame" sandbox="allow-scripts" title="${t("Broken modal with Live Auditor", "ページ実測付きの壊れたモーダル")}" hidden></iframe>
    <details class="k-disclosure"><summary>${t("Or run from DevTools Console", "または開発者コンソールから実行")}</summary>${slot("console-snippets")}</details>`;
  const entries = [
    [t("Fix", "直す"), check],
    [t("Palette", "配色"), palette],
    [t("Convert", "変換"), convert],
    [t("Audit", "画面実測"), live],
  ] as const;
  return [
    t("Studio", "スタジオ"),
    t(
      "No account. Everything runs locally in your browser.",
      "登録不要。すべてブラウザ内で完結します。",
    ),
    `<div class="tool-workspace">${tabs(
      "studio",
      t("Free tools", "無料ツール"),
      entries.map(([name, panel]) => [name, `<div class="stack">${panel}</div>`]),
    )}</div>`,
    entries.map(([name], i) => `- [${name}](#tab=${["check", "palette", "convert", "live"][i]})`).join("\n"),
  ] as const;
}

export function labSections(t: Translate) {
  return [
    [
      undefined,
      t("20 AI UI bugs", "AI が見落とす20の UI バグ"),
      `<div class="tool-workspace stack">
    ${slot("lab-filters", "tool-row")}${slot("exhibits")}<div class="studio-split"><div class="${card("default")} lab-card lab-stage">
    ${row(action("broken", t("Broken", "修正前")), action("fixed", t("Fixed", "修正後")), status("metric"))}
    <iframe id="lab-preview-frame" sandbox="allow-scripts" title="${t("Interactive exhibit", "操作できる展示例")}"></iframe></div>
    <article class="${card("default")} lab-card lab-explanation" aria-labelledby="exhibit-title"><h3 id="exhibit-title"></h3><p id="exhibit-code"></p><p id="why"></p>${slot("diff")}${row(action("lab-prompt", t("Copy AI fix prompt", "修正指示をコピー")), `<a id="lab-studio" class="${button("secondary")} btn-link" hidden>${t("Open in Studio", "スタジオで試す")}</a>`)}</article></div></div>`,
    ],
    [
      "setup",
      t("60-second setup", "60秒で導入設定"),
      `<div class="tool-workspace stack">
        <div class="setup-controls">
          <div class="stack stack-tight"><h3>${t("Stack", "開発環境")}</h3>${slot("stacks")}</div>
          <div class="stack stack-tight"><h3>${t("Tool", "検査ツール")}</h3>${slot("tools")}</div>
        </div>
        ${status("setup-summary")}<div id="setup-cli" class="tool-row"></div>${slot("setup-files", "setup-grid")}
      </div>`,
    ],
  ] as const;
}
