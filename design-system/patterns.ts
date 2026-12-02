// SPDX-License-Identifier: MIT
import { createKiku } from "../src/ui.ts";
import contract from "./kiku.contract.ts";

const role = createKiku(contract);
type ButtonVariant = keyof typeof contract.roles.button.variants.variant;
type CardVariant = keyof typeof contract.roles.card.variants.variant;
const focus = "focus-visible:outline-2";
const disabled = "disabled:border-dashed";
const inputStates = `${focus} ${disabled} invalid:border-border-danger`;
const buttonStates = `hover:underline ${focus} ${disabled}`;
export const button = (variant: ButtonVariant = "primary", size: "sm" | "md" | "lg" = "md") =>
  role("button", { variant, size }, buttonStates);
export const card = (variant: CardVariant = "default") => role("card", { variant });
export const code = (html: string) => `<pre class="k-code-block"><code>${html}</code></pre>`;
export const dialog = (
  id: string, label: string, close: string, content: string,
  kind: "dialog" | "alertdialog" | "drawer" = "dialog", title = label, focusClose = true,
) => `
<button type="button" class="${button()}" aria-haspopup="dialog" aria-controls="${id}" commandfor="${id}" command="show-modal">${label}</button>
<dialog id="${id}" class="k-dialog open:block${kind === "drawer" ? " k-drawer" : ""}" aria-labelledby="${id}-title"${kind === "alertdialog" ? ` role="alertdialog" aria-describedby="${id}-message"` : ""}>
  <h2 id="${id}-title">${title}</h2>
  ${kind === "alertdialog" ? `<div id="${id}-message">${content}</div>` : content}
  <form method="dialog"><button type="submit" class="${button("secondary")}"${focusClose ? " autofocus" : ""}>${close}</button></form>
</dialog>`;
export const disclosure = (title: string, content: string) =>
  `<details class="k-disclosure"><summary>${title}</summary><div>${content}</div></details>`;
export const tabs = (id: string, label: string, entries: readonly (readonly [string, string])[]) => `
<div class="k-tabs" data-reference-tabs>
  <div role="tablist" aria-label="${label}">
    ${entries.map(([name], i) => `<button type="button" id="${id}-tab-${i}" role="tab" class="hover:underline ${focus} ${disabled} aria-selected:underline" aria-selected="${i === 0}" aria-controls="${id}-panel-${i}" tabindex="${i === 0 ? 0 : -1}">${name}</button>`).join("")}
  </div>
  ${entries.map(([, html], i) => `<div id="${id}-panel-${i}" role="tabpanel" aria-labelledby="${id}-tab-${i}" tabindex="0"${i ? " hidden" : ""}>${html}</div>`).join("")}
</div>`;
export const table = (label: string, headers: readonly string[], rows: readonly (readonly (string | number)[])[]) => `
<div class="k-table" tabindex="0" role="region" aria-label="${label}">
<table><caption>${label}</caption><thead><tr>${headers.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead>
<tbody>${rows.map((row) => `<tr>${row.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table>
</div>`;

const tones = ["neutral", "accent", "info", "success", "warning", "danger"] as const;
export function showcase(ja: boolean) {
  const t = (en: string, jp: string) => ja ? jp : en;
  const labels = ja ? ["中立", "強調", "情報", "成功", "注意", "危険"] : ["Neutral", "Accent", "Info", "Success", "Warning", "Danger"];
  return `
  <div class="stack">
    <div class="cluster"><a class="k-nav-link" href="#patterns" aria-current="page">${t("Overview", "概要")}</a>
      <a class="k-nav-link" href="#roles">${t("Role examples", "ロールの例")}</a></div>
    <div class="cluster" id="roles">${(["primary", "secondary", "ghost", "danger"] as const).map((v, i) =>
      `<button type="button" class="${button(v)}"${i === 3 ? " disabled" : ""}>${ja ? ["主要", "補助", "控えめ", "危険（無効）"][i] : i === 3 ? "Danger (disabled)" : v}</button>`).join("")}</div>
    <div class="cluster">${tones.map((tone, i) => `<span class="k-badge k-badge--tone-${tone}">${labels[i]}</span>`).join("")}</div>
    <div class="grid">${(["default", "sunken", "raised"] as const).map((v, i) => `<article class="${card(v)}"><strong>${ja ? ["標準", "くぼみ", "浮き上がり"][i] : v}</strong><p>${t("Semantic surface and readable ink.", "意味を持つ面と読みやすい文字色。")}</p></article>`).join("")}</div>
    <div class="grid">${tones.slice(2).map((tone, i) => `<aside class="k-callout k-callout--tone-${tone}"><strong>${labels[i + 2]}</strong><p>${ja ?
      ["同期は毎晩実行されます。", "設定を保存しました。", "変更を確認してください。", "接続を確認してください。"][i] :
      ["Sync runs nightly.", "Settings saved.", "Review changes first.", "Check the connection."][i]}</p></aside>`).join("")}</div>
    <div><label for="reference-search">${t("Search preview", "検索欄のプレビュー")}</label>
      <input id="reference-search" type="search" class="k-input ${inputStates}" placeholder="${t("Type to try the field", "入力して試す")}" /></div>
    ${table(t("Sample data table", "データ表の例"), [t("Part", "要素"), t("Token", "トークン")], [["Header", "surfaces.sunken"], ["Cell", "inks.primary"]]).trimStart()}
    ${code("bun run site:build")}
    ${tabs("specimen", t("Sample tabs", "タブの例"), [[t("Contract", "契約"), t("Declare roles once.", "ロールを一度だけ定義します。")], [t("Browser", "ブラウザ"), t("Check actual states.", "ブラウザで実際の状態を検査します。")]]).trimStart()}
    ${dialog("reference-dialog", t("Try dialog", "ダイアログを試す"), t("Close", "閉じる"), `<p>${t("Escape closes it. Focus returns to the opener.", "Escape で閉じ、開いたボタンへフォーカスが戻ります。")}</p><a href="#patterns">${t("Back to examples", "例へ戻る")}</a>`).trimStart()}
    ${disclosure(t("What does the starter include?", "スターターに何が入っていますか？"), t("A contract, tokens, CSS, and native HTML patterns.", "契約、トークン、CSS、標準 HTML のパターンです。"))}
    ${disclosure(t("How do I use dark mode?", "ダークモードはどう使いますか？"), t("It follows your operating system preference.", "OS の配色設定に従います。"))}
  </div>`;
}

type Choice = readonly [label: string, value: string];
type NavItem = readonly [label: string, href: string, current?: boolean];
const escape = (value: string | number) => String(value).replace(/[&<>"']/g, (char) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
export const buttonElement = (
  label: string, variant?: ButtonVariant, size?: Parameters<typeof button>[1], isDisabled = false,
) => `<button type="button" class="${button(variant, size)}"${isDisabled ? " disabled" : ""}>${escape(label)}</button>`;
export const navLink = ([label, href, current]: NavItem) =>
  `<a class="k-nav-link" href="${escape(href)}"${current ? ' aria-current="page"' : ""}>${escape(label)}</a>`;
const navigation = (kind: "breadcrumb" | "pagination", label: string, items: readonly NavItem[]) =>
  `<nav aria-label="${escape(label)}"><ol class="k-nav-list k-${kind}">${items.map((item) =>
    `<li>${navLink(item)}</li>`).join("")}</ol></nav>`;
export const breadcrumb = (label: string, items: readonly NavItem[]) => navigation("breadcrumb", label, items);
export const pagination = (label: string, items: readonly NavItem[]) => navigation("pagination", label, items);
export const stepper = (label: string, steps: readonly string[], current: number) =>
  `<ol class="k-stepper" aria-label="${escape(label)}">${steps.map((step, i) =>
    `<li${i === current ? ' aria-current="step"' : ""}>${escape(step)}</li>`).join("")}</ol>`;
export const badge = (label: string, tone: typeof tones[number] = "neutral") =>
  `<span class="k-badge k-badge--tone-${tone}">${escape(label)}</span>`;
export const callout = (label: string, content: string, tone: Exclude<typeof tones[number], "neutral" | "accent"> = "info") =>
  `<aside class="k-callout k-callout--tone-${tone}" aria-label="${escape(label)}"><strong>${escape(label)}</strong><p>${escape(content)}</p></aside>`;
export const fields = (id: string, label: string, email = "Email", notes = "Notes") =>
  `<fieldset class="k-fieldset"><legend>${escape(label)}</legend>
<label for="${id}-email">${escape(email)}</label><input id="${id}-email" name="email" type="email" required class="k-input ${inputStates}">
<label for="${id}-notes">${escape(notes)}</label><textarea id="${id}-notes" name="notes" class="k-input ${inputStates}"></textarea>
</fieldset>`;
export const checkbox = (name: string, label: string, checked = false) =>
  `<label class="k-choice"><input class="${inputStates}" type="checkbox" name="${name}"${checked ? " checked" : ""}>${escape(label)}</label>`;
const fieldChoices = (name: string, label: string, items: readonly Choice[], kind: "radio" | "segmented" | "chips") =>
  `<fieldset class="k-fieldset"><legend>${escape(label)}</legend><div class="k-choice-list${kind === "radio" ? "" : " k-toggle-choices"}">
${items.map(([text, value], i) => `<label class="k-choice"><input class="${inputStates}" type="${kind === "chips" ? "checkbox" : "radio"}" name="${name}" value="${escape(value)}"${i === 0 && kind !== "chips" ? " checked" : ""}>${escape(text)}</label>`).join("")}
</div></fieldset>`;
export const radioGroup = (name: string, label: string, items: readonly Choice[]) => fieldChoices(name, label, items, "radio");
export const segmentedControl = (name: string, label: string, items: readonly Choice[]) => fieldChoices(name, label, items, "segmented");
export const filterChips = (name: string, label: string, items: readonly Choice[]) => fieldChoices(name, label, items, "chips");
export const cssSwitch = (name: string, label: string, checked = false) =>
  `<label class="k-choice k-css-switch"><input class="${inputStates}" type="checkbox" role="switch" name="${name}"${checked ? " checked" : ""}><span class="k-switch-track" aria-hidden="true"></span>${escape(label)}</label>`;
export const cssTabs = (id: string, label: string, items: readonly Choice[]) =>
  `<fieldset class="k-fieldset k-css-tabs"><legend>${escape(label)}</legend>
${items.map(([title, text], i) => `<label class="k-choice"><input class="${inputStates}" type="radio" name="${id}" value="${i}"${i === 0 ? " checked" : ""}>${escape(title)}</label>
<div class="k-css-panel"><p>${escape(text)}</p></div>`).join("")}</fieldset>`;
export const accordion = (name: string, label: string, items: readonly Choice[], enhance = false) =>
  `<div class="k-accordion" role="group" aria-label="${escape(label)}"${enhance ? " data-reference-accordion" : ""}>
${items.map(([title, text]) => disclosure(escape(title), `<p>${escape(text)}</p>`).replace("<details ", `<details name="${name}" `)).join("")}</div>`;
export const popover = (id: string, label: string, message: string) =>
  `<div><button type="button" class="${button("secondary")} k-popover-trigger aria-expanded:underline" popovertarget="${id}">${escape(label)}</button>
<div class="k-popover open:block" id="${id}" popover="auto"><p>${escape(message)}</p></div></div>`;
export const tooltip = (id: string, label: string, message: string) =>
  `<div class="k-tooltip"><button type="button" class="${button("ghost")}" interestfor="${id}" aria-describedby="${id}">${escape(label)}</button>
<span class="k-popover open:block" id="${id}" role="tooltip" popover="hint">${escape(message)}</span>
<span class="k-tooltip-fallback" aria-hidden="true">${escape(message)}</span></div>`;
export const alertDialog = (id: string, label: string, title: string, message: string) =>
  dialog(id, escape(label), "Cancel", `<p>${escape(message)}</p><button type="button" class="${button("danger")}" commandfor="${id}" command="close" value="confirm">Confirm</button>`, "alertdialog", escape(title));
export const drawer = (id: string, label: string, content: string) =>
  dialog(id, escape(label), "Close drawer", content, "drawer");
export const carousel = (label: string, items: readonly Choice[]) =>
  `<div class="k-carousel" role="region" aria-label="${escape(label)}" tabindex="0">
${items.map(([title, text]) => `<article class="k-slide"><h3>${escape(title)}</h3><p>${escape(text)}</p></article>`).join("")}</div>`;
export const progressBar = (label: string, value: number, max = 100) =>
  `<div><label>${escape(label)} <progress role="progressbar" class="k-progress" value="${value}" max="${max}">${value} / ${max}</progress></label></div>`;
export const skeleton = (label: string) =>
  `<div class="k-skeleton" role="status"><span>${escape(label)}</span></div>`;
export const avatar = (name: string, monogram: string) =>
  `<span class="k-avatar" role="img" aria-label="${escape(name)}">${escape(monogram)}</span>`;
export const responsiveCard = (title: string, text: string) =>
  `<div class="k-card-container"><article class="${card("raised")} k-responsive-card">
<h3>${escape(title)}</h3><p>${escape(text)}</p></article></div>`;

const options = (id: string, items: readonly Choice[]) => items.map(([label, value], i) =>
  `<div class="k-menuitem" id="${id}-option-${i}" role="option" aria-selected="false" data-value="${escape(value)}">${escape(label)}</div>`).join("");
export const actionMenu = (id: string, label: string, items: readonly Choice[]) =>
  `<div data-reference-menu data-menu-output="${id}-result"><button type="button" class="${button()}" aria-haspopup="menu" aria-controls="${id}" aria-expanded="false">${escape(label)}</button>
<div class="k-menu open:block" id="${id}" role="menu" aria-label="${escape(label)}" hidden>${items.map(([title, result]) =>
    `<button type="button" class="k-menuitem ${buttonStates}" role="menuitem" tabindex="-1" data-result="${escape(result)}">${escape(title)}</button>`).join("")}</div>
<p id="${id}-result" role="status"></p></div>`;
export const combobox = (id: string, label: string, items: readonly Choice[], autofocus = false) =>
  `<div data-reference-combobox><label for="${id}-input">${escape(label)}</label>
<input class="k-input ${inputStates}" id="${id}-input" role="combobox"${autofocus ? " autofocus" : ""} aria-expanded="false" aria-autocomplete="list" aria-controls="${id}-list" autocomplete="off">
<div class="k-menu k-choice-popup open:block" id="${id}-list" popover="manual" role="listbox" aria-label="${escape(label)}" hidden>${options(id, items)}</div>
<p data-choice-status role="status"></p></div>`;
export const customSelect = (id: string, label: string, items: readonly Choice[]) =>
  `<div data-reference-select><span id="${id}-label">${escape(label)}</span>
<button type="button" class="${button("secondary")}" id="${id}-trigger" aria-labelledby="${id}-label ${id}-trigger" aria-haspopup="listbox" aria-controls="${id}-list" aria-expanded="false">Choose an option</button>
<div class="k-menu k-choice-popup open:block" id="${id}-list" popover="manual" role="listbox" aria-labelledby="${id}-label" tabindex="-1" hidden>${options(id, items)}</div>
<input class="${inputStates}" type="hidden" name="${id}" data-choice-value></div>`;
export const commandPalette = (id: string, label: string, items: readonly Choice[]) =>
  `<div data-reference-command>${dialog(id, escape(label), "Close command palette", combobox(`${id}-search`, "Filter commands", items, true), "dialog", escape(label), false)}
<p id="${id}-result" data-command-result role="status"></p></div>`;
export const toastQueue = (id: string, label: string, message: string) =>
  `<div><button type="button" class="${button()}" data-toast-trigger="${id}" data-toast-message="${escape(message)}">${escape(label)}</button>
<div id="${id}" data-toast-region role="status" aria-live="polite" aria-relevant="additions text"></div></div>`;
type SortColumn = readonly [label: string, type: "text" | "number"];
export const sortableTable = (label: string, columns: readonly SortColumn[], rows: readonly (readonly (string | number)[])[]) =>
  `<div class="k-table" tabindex="0" role="region" aria-label="${escape(label)}"><table data-sortable-table>
<caption>${escape(label)}</caption><thead><tr>${columns.map(([text, type]) =>
    `<th scope="col"><button type="button" class="${button("ghost")}" data-sort-type="${type}">${escape(text)}</button></th>`).join("")}</tr></thead>
<tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${escape(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
export const copyButton = (id: string, label: string, text: string) =>
  `<div><button type="button" class="${button("secondary")}" data-copy-text="${escape(text)}" data-copy-status="${id}">${escape(label)}</button>
<p aria-live="polite" id="${id}"></p></div>`;
export const rangeSlider = (id: string, label: string, min: number, max: number, value: number) =>
  `<div class="k-range-field"><label for="${id}">${escape(label)}</label>
<input type="range" class="k-range ${inputStates}" id="${id}" min="${min}" max="${max}" value="${value}" data-range-output="${id}-value">
<output id="${id}-value" for="${id}">${value}</output></div>`;

export type ComponentEntry = Readonly<{
  id: string;
  name: string;
  layer: "zero-js" | "js-extension";
  category: "controls" | "navigation" | "surfaces" | "overlays" | "data" | "feedback";
  ariaPattern: string;
  descriptionEn: string;
  descriptionJa: string;
  snippet: string;
}>;
const entry = (layer: ComponentEntry["layer"]) => (
  id: string, name: string, category: ComponentEntry["category"],
  ariaPattern: string, descriptionEn: string, descriptionJa: string, snippet: string,
): ComponentEntry => ({ id, name, layer, category, ariaPattern, descriptionEn, descriptionJa, snippet });
const native = entry("zero-js");
const extension = entry("js-extension");
const choiceExample = [["Compact", "compact"], ["Detailed", "detailed"]] as const;
const sections = [["Overview", "Start with the contract."], ["Details", "Check the rendered result."]] as const;
const steps = ["Draft", "Review", "Publish"] as const;
const toneLabels = ["Neutral", "Accent", "Info", "Success", "Warning", "Danger"] as const;
const surfaces = ["default", "sunken", "raised"] as const;
const projects = [["Kiku", 24], ["Mint", 7], ["Pine", 12]] as const;

export const componentIndex: readonly ComponentEntry[] = [
  native("buttons", "Button", "controls", "Native button", "Four variants, three sizes and native disabled behavior.", "4 種の外観、3 種のサイズ、標準の無効状態。", `<div class="cluster">${buttonElement("Primary", "primary", "lg")}${buttonElement("Secondary", "secondary", "md")}${buttonElement("Ghost", "ghost", "sm")}${buttonElement("Delete", "danger")}${buttonElement("Unavailable", "danger", "md", true)}</div>`),
  native("nav-link", "Nav link", "navigation", "Link / aria-current", "Mark the current destination without changing link semantics.", "リンクの意味を保ったまま、現在の行き先を示します。", navLink(["Native examples", "#zero-js", true])),
  native("breadcrumb", "Breadcrumb", "navigation", "Named navigation / ordered list", "Show where the current page sits in a hierarchy.", "階層の中で今いるページを示します。", breadcrumb("Breadcrumb", [["Reference", "#patterns"], ["Patterns", "#zero-js", true]])),
  native("pagination", "Pagination", "navigation", "Named navigation / aria-current=page", "Link to pages and identify the current one.", "各ページへのリンクと現在のページを示します。", pagination("Example pages", [["1", "#zero-js", true], ["2", "#js-extension"]])),
  native("stepper", "Stepper", "navigation", "Ordered list / aria-current=step", "Show the active step in an ordered process.", "順序のある手順で現在の段階を示します。", stepper("Publishing steps", steps, 1)),
  native("badge-tag", "Badge / tag", "feedback", "Text", "Give status labels six tones without relying on color alone.", "文字ラベルと 6 種の配色で状態を伝えます。", `<div class="cluster">${tones.map((tone, i) => badge(toneLabels[i]!, tone)).join("")}</div>`),
  native("cards", "Card", "surfaces", "Article", "Choose a default, sunken or raised surface.", "標準、くぼみ、浮き上がりの面を選べます。", `<div class="grid">${surfaces.map((variant) => `<article class="${card(variant)}"><h3>${variant}</h3><p>Semantic surface and ink.</p></article>`).join("")}</div>`),
  native("callouts", "Callout / banner alert", "feedback", "Named aside", "Separate information, success, warnings and danger from the main content.", "情報、成功、注意、危険を本文と区別します。", `<div class="grid">${(["info", "success", "warning", "danger"] as const).map((tone, i) => callout(toneLabels[i + 2]!, ["Sync runs nightly.", "Settings saved.", "Review changes.", "Check the connection."][i]!, tone)).join("")}</div>`),
  native("fields", "Input / textarea / fieldset", "controls", "Label / fieldset / legend", "Use native constraints and style invalid fields after interaction.", "標準の入力制約を使い、操作後に無効な項目を示します。", fields("profile", "Profile fields")),
  native("checks", "Checkbox / radio group", "controls", "Native checkbox and radio group", "Keep form semantics and full-size label targets.", "フォームの意味を保ち、ラベル全体を操作できます。", `${checkbox("digest", "Send a digest")}${radioGroup("density", "Reading density", choiceExample)}`),
  native("switch", "CSS switch", "controls", "Checkbox with role=switch", "Toggle a setting with a native checkbox.", "標準のチェックボックスで設定を切り替えます。", cssSwitch("offline", "Available offline")),
  native("segmented", "CSS segmented control", "controls", "Native radio group", "Choose one segment with native arrow-key navigation.", "標準の矢印キー操作で選択肢を 1 つ選びます。", segmentedControl("layout", "Reading layout", choiceExample)),
  native("chips", "CSS filter chips", "controls", "Checkbox group", "Select independent filters and submit their values with a form.", "独立した絞り込み条件を選び、フォームで値を送れます。", filterChips("topics", "Topics", [["Design", "design"], ["Code", "code"]])),
  native("css-tabs", "CSS tabs", "navigation", "Radio group and adjacent panels", "Switch visible panels with radios. Use ARIA tabs if true tab semantics are required.", "ラジオボタンで表示パネルを切り替えます。タブの意味が必要なら ARIA タブを使います。", cssTabs("guide-view", "Guide view", sections)),
  native("disclosure", "Disclosure", "controls", "Native details / summary", "Reveal optional content with a native disclosure.", "標準の開閉要素で補足を表示します。", disclosure("What is Kiku?", "<p>A design contract and a browser oracle.</p>")),
  native("accordion", "Exclusive accordion", "controls", "Named native details group", "Opening one section closes the other sections in the group.", "1 項目を開くと、同じグループの他の項目が閉じます。", accordion("native-notes", "Native accordion", sections)),
  native("popover", "Popover", "overlays", "Native auto popover", "Open a top-layer panel with Escape and light dismiss.", "最前面のパネルを開き、Escape または外側の操作で閉じます。", popover("preview-popover", "Open popover", "Click outside or press Escape to close.")),
  native("tooltip", "Tooltip", "overlays", "Tooltip / aria-describedby", "Show supplementary text on focus or hover, with a CSS fallback.", "フォーカスやホバーで補足を表示し、CSS の代替表示も備えます。", tooltip("token-tooltip", "About token names", "Token names describe how a value is used.")),
  native("modal", "Invoker modal", "overlays", "Native modal dialog", "Open with an HTML command and close with a dialog form.", "HTML のコマンドで開き、ダイアログのフォームで閉じます。", dialog("native-modal", "Open modal", "Close modal", "<p>Focus stays within the modal.</p>")),
  native("alert-dialog", "Alert dialog", "overlays", "Alert dialog / labelled message", "Interrupt for an explicit confirmation and focus the safe choice first.", "確認が必要な場面で、最初に安全な選択へフォーカスします。", alertDialog("confirm-archive", "Archive draft", "Archive this draft?", "The draft will move out of the active list.")),
  native("drawer", "Side drawer / sheet", "overlays", "Native modal dialog", "Use a modal dialog positioned at the end edge.", "終端側に配置したモーダルダイアログです。", drawer("notes-drawer", "Open drawer", "<p>Review notes stay in this sheet.</p>")),
  native("carousel", "Scroll-snap carousel", "navigation", "Named scrollable region", "Browse slides by touch or keyboard without autoplay.", "自動再生なしで、タッチやキーボードでスライドを閲覧できます。", carousel("Project slides", [["First slide", "Draft the contract."], ["Second slide", "Verify the interface."], ["Third slide", "Publish the evidence."]])),
  native("data-table", "Data table", "data", "Native table / caption / headers", "Keep caption and header associations in a scrollable region.", "スクロール領域でも表題と見出しの関連を保ちます。", table("Project inventory", ["Project", "Items"], projects)),
  native("code-block", "Code block", "data", "Preformatted code", "Wrap long examples at narrow widths.", "狭い幅でも長いコードを折り返します。", code("bun run design-system/build.ts")),
  native("progress", "Progress bar", "feedback", "Native progressbar", "Expose a named progress value without a script.", "スクリプトなしで進捗の名前と値を伝えます。", progressBar("Import progress", 64)),
  native("skeleton", "Skeleton loader", "feedback", "Status / decorative placeholder", "Keep a visible loading label and respect reduced motion.", "読み込みラベルを表示し、動きを減らす設定に従います。", skeleton("Loading projects…")),
  native("avatar", "Avatar monogram", "data", "Named image", "Provide a monogram with the person's full accessible name.", "イニシャルを表示し、読み上げには氏名を使います。", avatar("Aki Sato", "AS")),
  native("responsive-card", "Container-query card", "surfaces", "Article / inline-size container", "Adapt the content layout to its container, not the viewport.", "画面幅ではなく、カードの親要素の幅に合わせて配置を変えます。", responsiveCard("Release check", "This card changes layout with the space its container provides.")),
  extension("aria-tabs", "ARIA tabs", "navigation", "Tablist / tab / tabpanel", "Move the active tab with roving focus and arrow keys.", "矢印キーでフォーカスと選択を切り替えます。", tabs("specimen", "Reference tabs", sections)),
  extension("dialog-enhancement", "Dialog enhancement", "overlays", "Modal dialog", "Extend native dialogs with a focus loop, focus restoration and invoker fallback.", "標準のダイアログにフォーカス循環・復元と起動の代替処理を追加します。", dialog("reference-dialog", "Try dialog", "Close", '<a href="#patterns">Back to examples</a>')),
  extension("action-menu", "Action menu", "controls", "Menu button / menuitem", "Choose an action with arrows, Home, End or Enter.", "矢印、Home、End、Enter でアクションを選びます。", actionMenu("draft-menu", "Draft actions", [["Duplicate", "Draft duplicated"], ["Archive", "Draft archived"]])),
  extension("combobox", "Combobox / autocomplete", "controls", "Editable combobox / listbox", "Filter suggestions and choose while focus stays in the input.", "入力欄にフォーカスを保ったまま、候補を絞り込んで選びます。", combobox("project", "Find a project", [["Kiku", "kiku"], ["Mint", "mint"], ["Pine", "pine"]])),
  extension("custom-select", "Custom select", "controls", "Listbox popup / option", "Pick one option and submit its value in a form.", "項目を 1 つ選び、フォームの値として送ります。", customSelect("priority", "Priority", [["Low", "low"], ["Normal", "normal"], ["High", "high"]])),
  extension("command-palette", "Command palette", "overlays", "Modal dialog / editable combobox", "Filter available actions and run one with Enter.", "アクションを絞り込み、Enter で実行します。", commandPalette("command-search", "Open command palette", [["New draft", "new"], ["Publish draft", "publish"], ["Open settings", "settings"]])),
  extension("accordion-keys", "Accordion keys", "controls", "Native summary focus navigation", "Move between headers without changing which section is open.", "開閉状態を変えず、各見出しへフォーカスを移します。", accordion("enhanced-notes", "Keyboard accordion", sections, true)),
  extension("toasts", "Toast queue", "feedback", "Polite live status", "Queue dismissible notifications without interrupting focus.", "フォーカスを奪わず、閉じられる通知を順に並べます。", toastQueue("notice-queue", "Show toast", "Draft saved.")),
  extension("sort-table", "Sortable table", "data", "Table with aria-sort", "Sort numbers as numbers and update the active header.", "数値を数値として並べ替え、対象の列見出しに状態を示します。", sortableTable("Sortable projects", [["Project", "text"], ["Items", "number"]], projects)),
  extension("copy", "Copy button", "controls", "Button / polite live region", "Copy text and announce success or failure.", "テキストをコピーし、成功または失敗を伝えます。", copyButton("copy-status", "Copy build command", "bun run design-system/build.ts")),
  extension("range", "Live range slider", "controls", "Native range input / output", "Keep the visible numeric output in sync with the native input.", "標準のスライダーと数値表示を同期します。", rangeSlider("density-range", "Density", 1, 10, 4)),
  extension("document-switch", "Document switch", "controls", "Switch / aria-checked", "Toggle a document attribute while keeping state in sync.", "状態を同期しながら文書の属性を切り替えます。", `<button type="button" class="k-toggle ${buttonStates}" role="switch" aria-checked="false" data-html-attr="data-compact" data-status-target="compact-state">Compact mode</button><p role="status" id="compact-state"></p>`),
  extension("live-lint", "Live utility lint", "feedback", "Input / polite live region", "Report common utility conflicts as the user types.", "入力に合わせて代表的なユーティリティの衝突を報告します。", `<label for="inspect-utilities">Utility classes</label><input class="k-input ${inputStates}" id="inspect-utilities" data-live-lint="lint-result"><p id="lint-result" aria-live="polite"></p>`),
  extension("theme-toggle", "Theme toggle", "controls", "Toggle button / aria-pressed", "Switch the document between the light and dark token sets.", "文書の明色・暗色トークンを切り替えます。", `<button type="button" class="${button("secondary")}" data-theme-toggle aria-pressed="false">Dark theme</button>`),
];

export const catalog = (layer?: ComponentEntry["layer"]) =>
  layer ? componentIndex.filter((item) => item.layer === layer) : componentIndex;

export const gallery = () => (["zero-js", "js-extension"] as const).map((layer) => `
<section id="${layer}" class="stack" aria-labelledby="${layer}-title">
<h2 id="${layer}-title">${layer === "zero-js" ? "Layer 0 · Native HTML and CSS" : "Layer 1 · Optional JavaScript"}</h2>
${catalog(layer).map(({ id, name, descriptionEn, snippet }) => `<section class="k-specimen" id="example-${id}">
<h3>${name}</h3><p>${descriptionEn}</p>${snippet}</section>`).join("\n")}
</section>`).join("\n");
