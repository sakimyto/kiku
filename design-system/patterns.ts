// SPDX-License-Identifier: MIT
import { createKiku } from "../src/ui.ts";
import contract from "./kiku.contract.ts";

const role = createKiku(contract);
type ButtonVariant = keyof typeof contract.roles.button.variants.variant;
type CardVariant = keyof typeof contract.roles.card.variants.variant;
const focus = "focus-visible:outline-2";
const disabled = "disabled:border-dashed";
export const button = (variant: ButtonVariant = "primary") =>
  role("button", { variant, size: "md" }, "hover:underline", focus, disabled);
export const card = (variant: CardVariant = "default") => role("card", { variant });
export const code = (html: string) => `<pre class="k-code-block"><code>${html}</code></pre>`;
export const dialog = (id: string, label: string, close: string, content: string) => `
<button type="button" class="${button()}" aria-haspopup="dialog" aria-controls="${id}">${label}</button>
<dialog id="${id}" class="k-dialog open:block" aria-labelledby="${id}-title">
  <h2 id="${id}-title">${label}</h2>
  ${content}
  <form method="dialog"><button class="${button("secondary")}" autofocus>${close}</button></form>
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
      <input id="reference-search" type="search" class="k-input ${focus} ${disabled} invalid:border-border-danger" placeholder="${t("Type to try the field", "入力して試す")}" /></div>
    ${table(t("Sample data table", "データ表の例"), [t("Part", "要素"), t("Token", "トークン")], [["Header", "surfaces.sunken"], ["Cell", "inks.primary"]]).trimStart()}
    ${code("bun run site:build")}
    ${tabs("specimen", t("Sample tabs", "タブの例"), [[t("Contract", "契約"), t("Declare roles once.", "ロールを一度だけ定義します。")], [t("Browser", "ブラウザ"), t("Check actual states.", "ブラウザで実際の状態を検査します。")]]).trimStart()}
    ${dialog("reference-dialog", t("Try dialog", "ダイアログを試す"), t("Close", "閉じる"), `<p>${t("Escape closes it. Focus returns to the opener.", "Escape で閉じ、開いたボタンへフォーカスが戻ります。")}</p><a href="#patterns">${t("Back to examples", "例へ戻る")}</a>`).trimStart()}
    ${disclosure(t("What does the starter include?", "スターターに何が入っていますか？"), t("A contract, tokens, CSS, and native HTML patterns.", "契約、トークン、CSS、標準 HTML のパターンです。"))}
    ${disclosure(t("How do I use dark mode?", "ダークモードはどう使いますか？"), t("It follows your operating system preference.", "OS の配色設定に従います。"))}
  </div>`;
}
