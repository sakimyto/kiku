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
export const actionMenu = (id: string, label: string, items: readonly Choice[], context = false) =>
  `<div data-reference-menu${context ? " data-context-menu" : ""} data-menu-output="${id}-result"><button type="button" class="${button()}" aria-haspopup="menu" aria-controls="${id}" aria-expanded="false">${escape(label)}</button>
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
/** Reserve the wrapped size of each message without exposing it to the live region. */
export const copyStatusSlot = (messages: readonly string[],
  { id, role, className }: { id?: string; role?: "status"; className?: string } = {}) =>
  `<div class="k-copy-status-slot${className ? " " + escape(className) : ""}">
<p${id ? ` id="${escape(id)}"` : ""}${role ? ` role="${role}"` : ""} aria-live="polite"></p>
${messages.map(message => `<p aria-hidden="true" data-copy-message="${escape(message)}"></p>`).join("")}</div>`;
export const textCopyMessages = ["Copied to clipboard.", "Could not copy to clipboard."] as const;
export const copyButton = (id: string, label: string, text: string) =>
  `<div><button type="button" class="${button("secondary")}" data-copy-text="${escape(text)}" data-copy-status="${id}">${escape(label)}</button>
${copyStatusSlot(textCopyMessages, { id })}</div>`;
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
  native("native-select", "Native select", "controls", "Label / select", "Choose one option with the built-in picker.", "標準の選択欄で項目を 1 つ選びます。",
    `<label class="k-native-field">Release channel
<select class="k-input k-native-select ${inputStates}" name="channel"><option value="stable">Stable</option><option value="preview">Preview</option></select></label>`),
  native("date-time-input", "Date and time input", "controls", "Label / native date and time inputs", "Enter a date and time with the built-in fields.", "標準の入力欄で日付と時刻を指定します。",
    `<div class="k-date-time"><label class="k-native-field">Release date<input class="k-input ${inputStates}" type="date" name="release-date"></label>
<label class="k-native-field">Release time<input class="k-input ${inputStates}" type="time" name="release-time"></label></div>`),
  native("color-swatch-picker", "Color swatch picker", "controls", "Labelled radio group", "Choose a semantic color by name or swatch.", "名前と色見本でセマンティックカラーを選びます。",
    `<fieldset class="k-fieldset"><legend>Label color</legend><div class="k-choice-list k-swatches">
${(["Accent", "Info", "Warning", "Danger"] as const).map((label, i) => `<label class="k-choice k-swatch k-swatch--${label.toLowerCase()}"><input class="${inputStates}" type="radio" name="label-color" value="${label.toLowerCase()}"${i ? "" : " checked"}>${label}</label>`).join("")}
</div></fieldset>`),
  native("star-rating", "Star rating", "controls", "Labelled radio group", "Use arrow keys or select a star to set the rating.", "矢印キーまたは星を選んで評価を設定します。",
    `<fieldset class="k-fieldset"><legend>Review rating</legend><div class="k-choice-list k-stars">
${[1, 2, 3, 4, 5].map((stars) => `<label class="k-choice k-star"><input class="${inputStates}" type="radio" name="review-rating" value="${stars}" aria-label="${stars} ${stars === 1 ? "star" : "stars"}"><span aria-hidden="true"></span></label>`).join("")}
</div></fieldset>`),
  native("meter-gauge", "Meter gauge", "data", "Label / meter", "Show a scalar measurement within a known range.", "決まった範囲内の測定値を示します。",
    `<div><label for="storage-meter">Storage used</label> <strong>72 GB of 100 GB</strong>
<meter id="storage-meter" class="k-meter" min="0" max="100" value="72">72 GB of 100 GB</meter></div>`),
  native("split-button", "Split button", "controls", "Button and native auto popover", "Run the main action or open a list of related destinations.", "主操作を実行するか、関連する行き先を開きます。",
    `<div><div class="k-split-button">
<button class="${button()}" type="button" commandfor="split-draft-preview" command="show-modal" aria-haspopup="dialog">Preview draft</button>
<button class="${button("secondary", "sm")} k-popover-trigger aria-expanded:underline" type="button" popovertarget="draft-destinations" aria-label="More draft actions">▾</button>
<div class="k-popover open:block" id="draft-destinations" popover="auto"><ul>
<li><a href="#example-stepper">Publishing steps</a></li><li><a href="#example-fields">Draft fields</a></li></ul></div>
</div><dialog class="k-dialog open:block" id="split-draft-preview" aria-labelledby="split-draft-title">
<h2 id="split-draft-title">Draft preview</h2><p>The release notes are ready to review.</p>
<button class="${button("secondary")}" type="button" commandfor="split-draft-preview" command="close" autofocus>Close preview</button></dialog></div>`),
  native("hover-card", "Hover card", "overlays", "Interest invoker / hint popover", "Hover, focus or activate the trigger to preview a profile.", "ホバー、フォーカス、またはボタン操作でプロフィールを確認します。",
    `<div><button class="${button("secondary")} aria-expanded:underline" type="button" interestfor="editor-preview" popovertarget="editor-preview" popovertargetaction="show">About the editor</button>
<div class="k-popover open:block" id="editor-preview" popover="hint"><strong>Rin Hayashi</strong><p>Editor for the Kiku release notes.</p></div></div>`),
  native("bottom-sheet", "Bottom sheet", "overlays", "Native modal dialog / invoker commands", "Open a modal from the bottom edge and return focus on close.", "画面下端のモーダルを開き、閉じると操作元にフォーカスが戻ります。",
    `<button class="${button()}" type="button" commandfor="release-sheet" command="show-modal" aria-haspopup="dialog">Open bottom sheet</button>
<dialog class="k-dialog k-bottom-sheet open:block" id="release-sheet" aria-labelledby="release-sheet-title">
<h2 id="release-sheet-title">Release summary</h2><p>Two drafts are ready for review.</p>
<button class="${button("secondary")}" type="button" commandfor="release-sheet" command="close" autofocus>Close bottom sheet</button></dialog>`),
  native("tree-view", "Tree view", "navigation", "Nested details and lists", "Expand one branch at a time with native disclosures.", "標準の開閉要素で枝ごとに階層を表示します。",
    `<ul class="k-tree"><li><details class="k-disclosure"><summary>Workspace</summary>
<ul><li>README</li><li><details class="k-disclosure"><summary>Release notes</summary><ul><li>December notes</li></ul></details></li></ul>
</details></li></ul>`),
  native("timeline", "Timeline", "data", "Ordered list / time", "Read dated changes in order.", "日付の付いた変更を順に読みます。",
    `<ol class="k-timeline"><li><time datetime="2026-11-28">Nov 28</time><strong>Drafted</strong><p>The first release notes were written.</p></li>
<li><time datetime="2026-12-01">Dec 1</time><strong>Reviewed</strong><p>The team approved the release notes.</p></li></ol>`),
  native("kpi-stat-card", "KPI stat card", "data", "Description list / trend text", "Read a metric and its trend at a glance.", "指標の値と増減をひと目で読み取れます。",
    `<dl class="${card()} k-kpi"><dt>Drafts reviewed</dt><dd class="k-kpi-value">128</dd><dd>${badge("Up 12% this week", "success")}</dd></dl>`),
  native("empty-state", "Empty state", "feedback", "Heading and action links", "Explain why a list is empty and offer useful next steps.", "一覧に項目がないことを説明し、次の操作を案内します。",
    `<div class="${card("raised")} k-empty-state">${badge("No drafts")}<h4>No drafts yet</h4><p>Start with a title or check the publishing steps.</p>
<div class="cluster"><a class="k-empty-primary" href="#example-fields">Start a draft</a><a href="#example-stepper">View the steps</a></div></div>`),
  native("banner-strip", "Banner strip", "feedback", "Native details / summary", "Show a brief announcement with optional details.", "短いお知らせを表示し、必要なときだけ詳細を開けます。",
    `<div class="k-banner-strip">${disclosure("Scheduled maintenance", "<p>Draft review will be read-only during the next sync.</p>")}</div>`),
  native("bento-grid", "Bento grid", "surfaces", "Named section / container queries", "Rearrange content tiles when their container has more room.", "コンテナーの幅に合わせてタイルの配置を変えます。",
    `<div class="k-card-container"><section class="k-bento" aria-label="Release overview">
<article class="${card("raised")} k-bento-feature"><h4>Release notes</h4><p>Read the changes queued for the next release.</p></article>
<article class="${card()}"><h4>Checklist</h4><p>Two items are ready.</p></article>
<article class="${card("sunken")}"><h4>Schedule</h4><p>The next review is Friday.</p></article></section></div>`),
  native("kbd-shortcut", "Keyboard shortcut", "controls", "Keyboard input / key chord", "Show the keys in a keyboard chord.", "ショートカットのキーを表示します。",
    `<ul class="k-example-list" aria-label="Example shortcuts"><li>Search <kbd class="k-chord"><kbd>Cmd</kbd> + <kbd>K</kbd></kbd></li>
<li>Previous control <kbd class="k-chord"><kbd>Shift</kbd> + <kbd>Tab</kbd></kbd></li></ul>`),
  native("description-list", "Description list", "data", "Description list / term and value", "Pair service settings with their values.", "サービスの設定名と値を並べます。",
    `<dl class="k-metadata"><dt>Environment</dt><dd>Production</dd><dt>API version</dt><dd>2026-12</dd><dt>Region</dt><dd>Tokyo</dd></dl>`),
  native("diff-view", "Unified diff", "data", "Insertion / deletion", "Mark added and removed lines in a configuration change.", "設定の追加行と削除行を区別します。",
    `<pre class="k-diff"><code><span>  service: search</span>
<del>- retries: 1</del>
<ins>+ retries: 3</ins></code></pre>`),
  native("status-dot", "Status dots", "feedback", "Text / decorative shape", "Tell service states apart by shape and text.", "形とテキストでサービス状態を区別します。",
    `<ul class="cluster k-example-list" aria-label="Service states">${([
      ["Online", "●", "success"], ["Degraded", "▲", "warning"],
      ["Offline", "■", "danger"], ["Maintenance", "◆", "info"],
    ] as const).map(([label, shape, tone]) => `<li class="k-badge k-badge--tone-${tone}"><span aria-hidden="true">${shape}</span> ${label}</li>`).join("")}</ul>`),
  native("sticky-action-bar", "Sticky action bar", "controls", "Scrollable region / form actions", "Keep Discard and Save at the bottom while settings scroll.", "設定をスクロールしても破棄と保存を下端に表示します。",
    `<form action="#example-sticky-action-bar" class="k-settings-scroll" tabindex="0" aria-label="Workspace settings">
<div class="k-settings-content stack"><label class="k-native-field">Workspace name<input class="k-input ${inputStates}" name="workspace" value="Kiku"></label>
<label class="k-native-field">Workspace description<textarea class="k-input ${inputStates}" name="description" rows="4">Design system releases and reviews.</textarea></label></div>
<div class="cluster k-sticky-actions"><button type="reset" class="${button("secondary")}">Discard</button>
<button type="submit" class="${button()}">Save settings</button></div></form>`),
  native("aspect-media-card", "Aspect-ratio media card", "surfaces", "Figure / caption", "Reserve media space with a fixed aspect ratio.", "縦横比を指定し、メディアの表示領域を確保します。",
    `<figure class="${card()} k-media-card"><svg viewBox="0 0 160 90" role="img" aria-label="Sun above hills" xmlns="http://www.w3.org/2000/svg">
<rect width="160" height="90" fill="var(--kiku-surface-sunken)"/><circle cx="116" cy="27" r="11" fill="var(--kiku-surface-warning)"/>
<path d="M0 85 47 34 78 64 103 52 160 81V90H0Z" fill="var(--kiku-surface-accent)"/></svg><figcaption>Morning over the hills</figcaption></figure>`),
  native("floating-label-input", "Floating label input", "controls", "Label / text field", "Keep the label visible while entering or reviewing a value.", "入力中も入力後もラベルを表示します。",
    `<div class="k-floating-field"><input class="k-input ${inputStates}" id="floating-project-name" name="project-name" placeholder=" ">
<label for="floating-project-name">Project display name</label></div>`),
  native("masonry-columns", "Masonry columns", "surfaces", "Articles / CSS multi-column", "Fit cards of different heights into responsive columns.", "高さの異なるカードを画面幅に応じて複数列に並べます。",
    `<div class="k-masonry">${([
      ["Drafts", "Two drafts are ready."], ["Review", "Check permissions before inviting people to a shared workspace."],
      ["Release", "Publish on Friday."], ["Follow-up", "Collect feedback and bring unresolved questions to the next review."],
      ["Archive", "Keep the release notes."], ["Ownership", "Confirm who maintains the workspace."],
    ] as const).map(([title, body]) => `<article class="${card()} stack"><h4>${title}</h4><p>${body}</p></article>`).join("")}</div>`),
  native("avatar-group", "Avatar group", "data", "Named group / overlapping monograms", "Display collaborators compactly with full accessible names and an overflow counter.", "共同編集者をイニシャル群と超過人数で簡潔に示します。",
    `<div class="k-avatar-group" role="group" aria-label="Workspace members">${avatar("Aki Sato", "AS")}${avatar("Ren Mori", "RM")}${avatar("Yui Ito", "YI")}<span class="k-avatar k-avatar-more" aria-label="3 more members">+3</span></div>`),
  native("pricing-card", "Pricing card", "surfaces", "Article / list / CTA link", "Present a plan tier, billing figure, and feature list with balanced hierarchy.", "料金プラン・金額・含まれる機能を明確な階層で提示します。",
    `<article class="${card("raised")} k-pricing-card stack"><div class="cluster">${badge("Team", "accent")}<span>Monthly</span></div><h4>Studio Plan</h4><p class="k-price"><strong>$24</strong> <span>/ seat / month</span></p><ul class="k-check-list"><li>Unlimited browser verifications</li><li>Shared token contracts</li><li>CI gate artifacts</li></ul><a class="k-empty-primary" href="#example-fields">Choose Studio Plan</a></article>`),
  native("testimonial-card", "Testimonial card", "surfaces", "Figure / blockquote / figcaption", "Attribute a user quote with semantic blockquote markup and author details.", "引用文と著者情報を blockquote と figcaption で構造化します。",
    `<figure class="${card()} k-testimonial stack"><blockquote><p>Kiku caught a dark-mode contrast regression inside an opened popover before release.</p></blockquote><figcaption class="cluster">${avatar("Mika Tanaka", "MT")}<div><strong>Mika Tanaka</strong><p>Design Systems Lead</p></div></figcaption></figure>`),
  native("chat-bubble", "Chat message thread", "feedback", "Ordered list / time / incoming & outgoing", "Distinguish incoming and outgoing messages with semantic surfaces and timestamps.", "受信・送信メッセージを背景トークンと時刻で区別します。",
    `<ol class="k-chat-thread" aria-label="Review conversation"><li class="k-chat-row"><div class="k-chat-bubble k-chat-in"><p>Contrast audit passed on both themes.</p><time datetime="2026-12-04T09:15">09:15</time></div></li><li class="k-chat-row k-chat-row--self"><div class="k-chat-bubble k-chat-out"><p>Great, shipping the starter bundle now.</p><time datetime="2026-12-04T09:16">09:16</time></div></li></ol>`),
  native("metric-sparkline", "Metric sparkline", "data", "Article / labelled SVG chart", "Pair a headline metric with a lightweight token-colored trend sparkline.", "主要指標にトークン配色の軽量スパークラインを添えます。",
    `<article class="${card()} k-sparkline-card stack"><div class="k-sparkline-head"><h4>Weekly checks</h4>${badge("+18%", "success")}</div><p class="k-kpi-value">1,420</p><svg class="k-sparkline" viewBox="0 0 180 48" role="img" aria-label="Weekly checks rising from 920 to 1,420 over seven days" xmlns="http://www.w3.org/2000/svg"><polyline fill="none" stroke="var(--kiku-surface-accent)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" points="4,40 32,34 60,36 88,24 116,20 144,14 176,6"/></svg></article>`),
  native("notification-item", "Notification item", "feedback", "Article / unread marker / action link", "Highlight unread activity with shape, timestamp, and a full-size destination link.", "未読の更新を記号・時刻・操作リンクで分かりやすく表示します。",
    `<article class="${card()} k-notification"><div class="k-notification-body"><div class="cluster">${badge("Unread", "info")}<time datetime="2026-12-04T10:00">2m ago</time></div><h4>Contract audit completed</h4><p>All 18 routes passed with zero layout or contrast errors.</p></div><a class="k-nav-link" href="#example-data-table">View report</a></article>`),
  native("feature-comparison", "Feature comparison", "data", "Table / row & column scopes", "Compare capabilities across tiers using text labels alongside symbols.", "プラン別の機能対応を記号と文字ラベルの両方で比較します。",
    `<div class="k-table" tabindex="0" role="region" aria-label="Plan comparison"><table><caption>Plan comparison</caption><thead><tr><th scope="col">Capability</th><th scope="col">Starter</th><th scope="col">Team</th></tr></thead><tbody><tr><th scope="row">Static CSS check</th><td>✓ Included</td><td>✓ Included</td></tr><tr><th scope="row">Browser state crawl</th><td>✓ Included</td><td>✓ Included</td></tr><tr><th scope="row">Shared CI baseline</th><td>— Not included</td><td>✓ Included</td></tr></tbody></table></div>`),
  native("callout-checklist", "Checklist callout", "feedback", "Named aside / list with text status", "Track release readiness items with explicit text status labels.", "公開前チェック項目を完了・未完了のラベル付きで整理します。",
    `<aside class="${card("sunken")} k-checklist-callout stack" aria-label="Release checklist"><h4>Before release</h4><ul class="k-check-list"><li>${badge("Done", "success")} Verify light and dark themes</li><li>${badge("Done", "success")} Run keyboard navigation audit</li><li>${badge("Pending", "warning")} Publish release notes</li></ul></aside>`),
  native("segmented-progress", "Segmented progress", "feedback", "Figure / proportional bar / legend", "Show how a quota splits across categories with token-colored segments and a legend.", "容量の内訳をセマンティック配色のバーと凡例で可視化します。",
    `<figure class="${card()} k-seg-progress stack"><figcaption><strong>Storage breakdown</strong> (78% used)</figcaption><div class="k-seg-track" aria-hidden="true"><span class="k-seg-bar k-seg-accent"></span><span class="k-seg-bar k-seg-info"></span><span class="k-seg-bar k-seg-warning"></span></div><dl class="k-seg-legend"><div><dt>Assets</dt><dd>45%</dd></div><div><dt>Snapshots</dt><dd>21%</dd></div><div><dt>Logs</dt><dd>12%</dd></div></dl></figure>`),
  native("search-bar", "Search bar", "controls", "Form role=search / labelled input / submit", "Combine a labelled search input and submit button without touch crowding.", "ラベル付き検索欄と送信ボタンを適切な間隔で配置します。",
    `<form role="search" action="#example-search-bar" class="k-search-bar"><label class="k-native-field k-search-field">Search documentation<input class="k-input ${inputStates}" type="search" name="q" placeholder="Tokens, oracle, MCP…"></label><button type="submit" class="${button("secondary")}">Search</button></form>`),
  native("key-value-bar", "Key-value summary bar", "data", "Description list / responsive strip", "Summarize environment metadata in a compact wrapping horizontal bar.", "環境やビルドの要約情報を折り返し対応の横帯で表示します。",
    `<dl class="${card("sunken")} k-kv-bar"><div><dt>Status</dt><dd>Operational</dd></div><div><dt>Version</dt><dd>v1.0.0</dd></div><div><dt>Region</dt><dd>Global Edge</dd></div></dl>`),
  native("sidebar-nav", "Sidebar navigation", "navigation", "Named nav / grouped lists / aria-current", "Organize application routes into labelled vertical groups with 44px hit targets.", "アプリ内の移動先をグループ見出しと 44px 以上のリンクで構成します。",
    `<nav class="${card()} k-sidebar-nav stack" aria-label="Workspace sections"><h4>Workspace</h4><ul class="k-example-list"><li>${navLink(["Overview", "#zero-js", true])}</li><li>${navLink(["Contracts", "#example-cards"])}</li><li>${navLink(["Audit logs", "#example-timeline"])}</li></ul></nav>`),
  native("footer-links", "Footer link columns", "navigation", "Named nav / responsive link columns", "Group footer destinations into balanced columns that stack cleanly on mobile.", "フッターの案内リンクをモバイルでも崩れない複数列に整理します。",
    `<nav class="${card("sunken")} k-footer-links" aria-label="Footer navigation"><div><h4>Product</h4><ul class="k-example-list"><li>${navLink(["Reference", "#patterns"])}</li><li>${navLink(["Zero-JS", "#zero-js"])}</li></ul></div><div><h4>Resources</h4><ul class="k-example-list"><li>${navLink(["JS Extensions", "#js-extension"])}</li><li>${navLink(["Tables", "#example-data-table"])}</li></ul></div></nav>`),
  native("hero-banner", "Hero banner", "surfaces", "Section / eyebrow / headline / action links", "Introduce a product or milestone with clear hierarchy and paired links.", "見出し・概要・主要導線を明確な余白と階層でまとめたヒーロー枠です。",
    `<section class="${card("raised")} k-hero-banner stack" aria-labelledby="hero-banner-title"><div>${badge("Verified", "accent")}</div><h4 id="hero-banner-title">Ship interfaces you can prove</h4><p>Verify layout geometry, contrast, and opened-state accessibility in a real browser before merge.</p><div class="cluster"><a class="k-empty-primary" href="#zero-js">Explore Zero-JS</a><a class="k-nav-link" href="#js-extension">View JS extensions</a></div></section>`),
  native("file-attachment", "File attachment card", "data", "Article / file metadata / download link", "Present a downloadable document with format badge, size, and action link.", "ファイル形式・サイズ・ダウンロード導線をまとめた添付カードです。",
    `<article class="${card()} k-attachment"><div class="cluster">${badge("JSON", "info")}<div><h4>kiku.contract.json</h4><p>4.2 KB · Verified contract</p></div></div><a class="k-nav-link" href="#example-code-block">Inspect file</a></article>`),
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
  extension("otp-pin-input", "OTP / PIN input", "controls", "Group of labelled text inputs", "Type or paste a six-digit verification code.", "6 桁の確認コードを入力または貼り付けます。",
    `<fieldset class="k-fieldset" data-otp-pin><legend>Verification code</legend><div class="k-otp">
${[1, 2, 3, 4, 5, 6].map((digit) => `<input class="k-input ${inputStates}" type="text" inputmode="numeric" autocomplete="${digit === 1 ? "one-time-code" : "off"}" aria-label="Digit ${digit}">`).join("")}
</div></fieldset>`),
  extension("tag-input", "Tag input", "controls", "Label / removable tags / status", "Add a tag with Enter or a comma and remove it by keyboard.", "Enter またはカンマでタグを追加し、キーボードで削除できます。",
    `<div class="k-widget-stack" data-tag-input><ul class="k-widget-items" aria-label="Added tags"></ul>
<label class="k-native-field">Add a tag<input class="k-input ${inputStates}" type="text" autocomplete="off" aria-describedby="tag-help"></label>
<p id="tag-help">Press Enter or comma to add. Press Backspace in an empty field to remove the last tag.</p><p role="status"></p></div>`),
  extension("multi-select-chips", "Multi-select chips", "controls", "Popover / multi-select listbox / status", "Filter a checklist of topics and remove selections from the chip list.", "トピックを検索して選択し、チップ一覧から削除できます。",
    `<div class="k-widget-stack" data-multi-chips><ul class="k-widget-items" aria-label="Selected topics"></ul><p role="status">0 selected</p>
<button class="${button("secondary")} aria-expanded:underline" type="button" popovertarget="multi-topic-picker" aria-controls="multi-topic-picker" aria-expanded="false">Choose topics</button>
<div class="k-popover open:block" id="multi-topic-picker" popover="auto"><label class="k-native-field">Filter topics<input class="k-input ${inputStates}" type="search" autofocus></label>
<div class="k-widget-stack" role="listbox" aria-label="Available topics" aria-multiselectable="true">
${["Design", "Documentation", "Testing"].map((topic) => `<div class="k-menuitem k-multi-option" role="option" tabindex="-1" aria-selected="false">${topic}</div>`).join("")}</div>
<p data-no-options hidden>No matching topics.</p></div></div>`),
  extension("resizable-split-pane", "Resizable split pane", "surfaces", "Focusable vertical separator", "Resize adjacent panes by dragging or pressing arrow keys.", "ドラッグや矢印キーで隣り合うペインの幅を変えます。",
    `<div class="k-resizable-split" data-resizable-split><section class="k-split-panel" id="split-source"><h4 id="split-source-title">Source</h4><p>Draft text</p></section>
<div class="k-split-handle" role="separator" tabindex="0" aria-labelledby="split-source-title" aria-controls="split-source" aria-orientation="vertical" aria-valuemin="25" aria-valuemax="75" aria-valuenow="50"></div>
<section class="k-split-panel"><h4>Preview</h4><p>Rendered text</p></section></div>`),
  extension("context-menu", "Context menu", "overlays", "Menu button / menu / status", "Right-click the trigger or press Shift+F10 for draft commands.", "ボタンを右クリックするか Shift+F10 を押して操作を開きます。",
    actionMenu("item-context-menu", "Release draft actions", [["Rename draft", "Rename requested"], ["Copy draft link", "Draft link copied"], ["Move draft", "Move requested"]], true)),
  extension("inline-edit", "Inline edit", "controls", "Edit button / labelled input", "Edit a value in place, commit with Enter or cancel with Escape.", "その場で値を編集し、Enter で確定、Escape で取り消します。",
    `<div class="k-widget-stack" data-inline-edit><button class="${button("ghost")}" type="button">Edit title: <span>Release draft</span></button>
<label class="k-native-field" hidden>New title<input class="k-input ${inputStates}" type="text" value="Release draft" required></label><p role="status"></p></div>`),
  extension("file-dropzone", "File dropzone", "controls", "Native file input / removable file list", "Choose or drop files and remove them before submission.", "ファイルを選ぶかドロップし、送信前に削除できます。",
    `<div class="k-widget-stack" data-file-dropzone><label class="k-drop-area k-native-field">Choose or drop attachments<input class="k-input ${inputStates}" name="attachments" type="file" multiple></label>
<ul class="k-widget-items" aria-label="Attachments"></ul><p role="status">0 files</p></div>`),
  extension("stepper-wizard", "Stepper wizard", "navigation", "Form / aria-current=step", "Validate each step before continuing to the next.", "入力を確認してから次の段階へ進みます。",
    `<form class="k-widget-stack" data-stepper-wizard novalidate>${stepper("Setup progress", ["Project", "Contact", "Review"], 0)}
<section class="k-widget-stack" data-wizard-step><h4 tabindex="-1">Name the project</h4><label class="k-native-field">Project name<input class="k-input ${inputStates}" name="project" required></label></section>
<section class="k-widget-stack" data-wizard-step hidden><h4 tabindex="-1">Add a contact</h4><label class="k-native-field">Contact email<input class="k-input ${inputStates}" name="contact" type="email" required></label></section>
<section class="k-widget-stack" data-wizard-step hidden><h4 tabindex="-1">Review setup</h4><p>Finish when your project and contact are ready.</p></section>
<div class="cluster" data-wizard-actions><button class="${button("secondary")}" type="button" data-wizard-back hidden>Back</button>
<button class="${button()}" type="submit">Next</button></div>
<p role="status" tabindex="-1"></p></form>`),
  extension("data-table-filter", "Data table filter", "data", "Search / select / table / status", "Filter services by name and status.", "サービスを名前と状態で絞り込みます。",
    `<div class="stack" data-table-filter><div class="k-date-time"><label class="k-native-field">Search services<input class="k-input ${inputStates}" type="search"></label>
<label class="k-native-field">Service status<select class="k-input k-native-select ${inputStates}"><option value="">All statuses</option><option>Online</option><option>Degraded</option></select></label></div>
<p role="status">3 services</p><div class="k-table"><table><caption>Services</caption><thead><tr><th scope="col">Service</th><th scope="col">Status</th></tr></thead>
<tbody><tr data-status="Online"><th scope="row">Kiku Search</th><td>Online</td></tr><tr data-status="Degraded"><th scope="row">Kiku Sync</th><td>Degraded</td></tr>
<tr data-status="Online"><th scope="row">Mint API</th><td>Online</td></tr><tr data-empty-row hidden><td colspan="2">No services match.</td></tr></tbody></table></div></div>`),
  extension("confirm-dialog", "Typed confirmation dialog", "overlays", "Modal / confirmation field / status", "Require an exact phrase before confirming deletion.", "指定された語句が入力されるまで削除を確定できないようにします。",
    `<div data-confirm-dialog><button type="button" class="${button("danger")}" aria-haspopup="dialog" aria-controls="delete-workspace" commandfor="delete-workspace" command="show-modal">Delete workspace</button>
<dialog id="delete-workspace" class="k-dialog open:block" aria-labelledby="delete-workspace-title"><h2 id="delete-workspace-title">Confirm workspace deletion</h2>
<p id="delete-workspace-help">Type <strong>DELETE</strong> to confirm. This example does not delete any data.</p>
<form method="dialog" class="stack" data-confirm-phrase="DELETE"><label class="k-native-field">Confirmation phrase<input class="k-input ${inputStates}" autocomplete="off" aria-describedby="delete-workspace-help"></label>
<div class="cluster"><button type="button" class="${button("secondary")}" command="close" commandfor="delete-workspace" autofocus>Cancel deletion</button>
<button type="submit" class="${button("danger")}" value="confirmed" disabled>Confirm deletion</button></div></form></dialog>
<p role="status"></p></div>`),
  extension("date-range-presets", "Date range presets", "controls", "Constrained date inputs / status", "Choose dates or apply a preset to set both ends.", "開始日と終了日を入力するか、期間をまとめて設定します。",
    `<div class="stack" data-date-range><div class="k-date-time"><label class="k-native-field">Start date<input class="k-input ${inputStates}" type="date" data-start-date></label>
<label class="k-native-field">End date<input class="k-input ${inputStates}" type="date" data-end-date></label></div>
<div class="cluster">${([["7", "Last 7 days"], ["30", "Last 30 days"], ["quarter", "Quarter"]] as const).map(([value, label]) => `<button type="button" class="${button("secondary")}" data-date-preset="${value}">${label}</button>`).join("")}</div>
<p role="status">Choose a start and end date.</p></div>`),
  extension("password-toggle", "Password visibility toggle", "controls", "Password field / toggle button", "Show or hide a password without moving focus.", "フォーカスを移さず、パスワードの表示を切り替えます。",
    `<div class="k-widget-stack" data-password-toggle><label class="k-native-field">Workspace password<input id="workspace-password" class="k-input ${inputStates}" type="password" autocomplete="new-password"></label>
<button class="${button("secondary")}" type="button" aria-pressed="false" aria-controls="workspace-password">Show password</button></div>`),
  extension("character-counter", "Character counter", "feedback", "Limited textarea / polite live region", "Count remaining characters and warn near the limit.", "残り文字数を示し、上限が近づいたら知らせます。",
    `<div class="stack" data-character-counter><label class="k-native-field">Release summary<textarea class="k-input ${inputStates}" maxlength="140" rows="3" aria-describedby="summary-count"></textarea></label>
<p class="k-count" id="summary-count" aria-live="polite">140 characters remaining</p></div>`),
  extension("hotkey-help-dialog", "Keyboard shortcut help", "overlays", "Modal dialog / keyboard shortcut", "Open shortcut help with a button or the question mark key.", "ボタンまたは疑問符キーでショートカット一覧を開きます。",
    `<div data-hotkey-help>${dialog("keyboard-help", "Open shortcut help", "Close shortcut help", `<dl class="k-metadata"><dt><kbd class="k-chord"><kbd>?</kbd></kbd></dt><dd>Open shortcut help</dd>
<dt><kbd class="k-chord"><kbd>Esc</kbd></kbd></dt><dd>Close this dialog</dd></dl>`, "dialog", "Keyboard shortcuts")}</div>`),
  extension("tree-keyboard", "Keyboard tree", "navigation", "Tree / treeitem / group", "Navigate nested folders with arrows and select with Enter or Space.", "矢印キーで階層を移動し、Enter または Space で選びます。",
    `<div class="stack"><ul class="k-keyboard-tree" role="tree" aria-label="Workspace folders" data-keyboard-tree>
<li role="treeitem" aria-labelledby="tree-projects" aria-expanded="false" aria-selected="false" tabindex="0"><span id="tree-projects">Projects</span>
<ul role="group" hidden><li role="treeitem" aria-selected="false" tabindex="-1"><span>Kiku</span></li>
<li role="treeitem" aria-selected="false" tabindex="-1"><span>Mint</span></li></ul></li>
<li role="treeitem" aria-selected="false" tabindex="-1"><span>Archive</span></li></ul><p role="status">No folder selected.</p></div>`),
  extension("master-detail-list", "Master-detail list", "navigation", "Roving buttons / current item / live detail", "Move between items and open their details without losing list focus.", "一覧のフォーカスを保ちながら、選んだ項目の詳細を表示します。",
    `<div class="k-master-detail" data-master-detail><ul class="stack k-example-list" aria-label="Release sections">${([
      ["Overview", "Read the release summary."], ["Review", "Check the outstanding feedback."], ["Schedule", "Publish on Friday."],
    ] as const).map(([name, detail], i) => `<li><button type="button" class="${button("secondary")}" tabindex="${i ? -1 : 0}"${i ? "" : ' aria-current="true"'} aria-controls="release-detail" data-detail="${detail}">${name}</button></li>`).join("")}</ul>
<section class="${card()} stack" id="release-detail" aria-labelledby="release-detail-title"><h4 id="release-detail-title" aria-live="polite">Overview</h4><p>Read the release summary.</p></section></div>`),
  extension("number-stepper", "Number stepper", "controls", "Numeric input / decrement & increment buttons / live status", "Adjust a bounded numeric value by step buttons or direct typing.", "増減ボタンまたは直接入力で上限・下限付きの数値を調整します。",
    `<div class="k-widget-stack" data-number-stepper data-unit-singular="seat" data-unit-plural="seats"><label for="seat-count">Team seats</label><div class="k-stepper-control"><button type="button" class="${button("secondary")}" data-step-dec aria-label="Decrease team seats">−</button><input id="seat-count" class="k-input ${inputStates}" type="number" min="1" max="10" step="1" value="3"><button type="button" class="${button("secondary")}" data-step-inc aria-label="Increase team seats">+</button></div><p role="status">3 seats selected</p></div>`),
  extension("collapsible-sidebar", "Collapsible sidebar", "navigation", "Toggle button / aria-expanded / controlled nav", "Expand or collapse a workspace sidebar while announcing state changes.", "サイドバーの開閉状態を aria-expanded と通知で同期します。",
    `<div class="k-collapsible-shell" data-collapsible-sidebar><div class="cluster"><button type="button" class="${button("secondary")}" aria-expanded="true" aria-controls="collapsible-nav-panel">Toggle sidebar</button><p role="status">Sidebar expanded</p></div><nav id="collapsible-nav-panel" class="${card()} k-collapsible-nav" aria-label="Collapsible workspace navigation"><ul class="k-example-list"><li>${navLink(["Dashboard", "#patterns", true])}</li><li>${navLink(["Components", "#zero-js"])}</li><li>${navLink(["Extensions", "#js-extension"])}</li></ul></nav></div>`),
  extension("undo-toast", "Undo action toast", "feedback", "Action button / polite undo banner / focus restoration", "Let users safely archive an item and immediately undo before committing.", "項目を一時アーカイブし、即座に元へ戻せる安全な確認バーを表示します。",
    `<div class="stack" data-undo-toast><article class="${card()} k-undo-item" data-undo-item><div><h4>Q4 Design Audit</h4><p>Ready for archiving.</p></div><button type="button" class="${button("secondary")}" data-undo-archive>Archive item</button></article><div class="${card("raised")} k-undo-bar" data-undo-bar hidden><span>Q4 Design Audit moved to archive.</span><button type="button" class="${button("secondary")}" data-undo-restore>Undo</button></div><p role="status" aria-live="polite"></p></div>`),
  extension("reading-progress", "Reading progress bar", "feedback", "Scrollable article / live progressbar", "Reflect scroll position inside a long reading container with a synchronized progress bar.", "スクロール領域の読了位置をプログレスバーと数値に連動させます。",
    `<div class="stack" data-reading-progress><div class="k-reading-head"><label for="article-progress">Reading progress</label><output id="article-progress-value" for="article-progress" aria-live="off">0%</output></div><progress id="article-progress" class="k-progress" value="0" max="100">0%</progress><article class="${card()} k-reading-scroll" tabindex="0" aria-label="Sample specification excerpt" data-reading-scroll><h4>Verification contract</h4><p>Every interface starts from explicit surface, ink, and border tokens so contrast is guaranteed in both light and dark themes.</p><p>Once the document renders in Chromium, Kiku inspects layout geometry, overflow clipping, touch clearance, and heading hierarchy across desktop and mobile viewports.</p><p>Interactive widgets are opened with real clicks and keyboard events to prove focus moves inside panels and returns cleanly on Escape.</p><p>Finally, stateful model-based sequences verify that repeated opens, closes, and DOM reconnects never leak listeners or break ARIA invariants.</p></article></div>`),
  extension("copy-code-block", "Code block with copy", "data", "Preformatted code / copy action / polite status", "Pair a language-labelled code block with a one-click clipboard copy button.", "言語ラベル付きのコード枠にクリップボードコピーと通知を備えます。",
    `<div class="k-copy-code" data-copy-code-block><div class="k-copy-code-head"><span>bash</span><button type="button" class="${button("secondary")}" data-copy-code-btn>Copy snippet</button></div><pre class="k-code-block"><code data-copy-code-src>npx -y -p @sakimyto/kiku -p playwright-core kiku verify http://127.0.0.1:4173</code></pre>${copyStatusSlot(["Copied snippet", "Copy unavailable"], { role: "status" })}</div>`),
];

export const catalog = (layer?: ComponentEntry["layer"]) =>
  layer ? componentIndex.filter((item) => item.layer === layer) : componentIndex;

export const gallery = () => (["zero-js", "js-extension"] as const).map((layer) => `
<section id="${layer}" class="stack" aria-labelledby="${layer}-title">
<h2 id="${layer}-title">${layer === "zero-js" ? "Layer 0 · Native HTML and CSS" : "Layer 1 · Optional JavaScript"}</h2>
${catalog(layer).map(({ id, name, descriptionEn, snippet }) => `<section class="k-specimen" id="example-${id}">
<h3>${name}</h3><p>${descriptionEn}</p>${snippet}</section>`).join("\n")}
</section>`).join("\n");
