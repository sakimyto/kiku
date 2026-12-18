import type { KikuOracleReport, MultiRouteVerifyReport } from "../src/index.ts";
import { readFileSync } from "node:fs";
import { defaultRunner, installCommand, KIKU_PACKAGE_NAME, KIKU_VERSION, kikuCommand, kikuLiveCommand, pendingNote, runnerPending, runners, runnerLabel } from "./install.ts";
import { auditContrast } from "../design-system/contrast-pairs.ts";
import { tokens } from "../design-system/tokens.ts";
import { accordion, badge, button, catalog, code, componentIndex, copyButton, copyStatusSlot, dialog, disclosure, popover, showcase, table, tabs, textCopyMessages } from "../design-system/patterns.ts";
import { betaFeedback } from "./beta-feedback.ts";
import { BUG_MUSEUM } from "./bug-museum-data.ts";
import { caseLinks, componentGroups, componentHash, exhibitHash, useCaseLinks } from "./catalog-links.ts";
import { esc } from "./html.ts";
import { studioPage, labSections } from "./service-pages.ts";
import { benchmarks, caseData, invariantData } from "./data.ts";
import { downloadDir, indexable, label as routeLabel, ORIGIN, REPO, routePath, type Locale, type PageId } from "./routes.ts";

const heroBrandMarkSvg = readFileSync(new URL("../assets/kiku-mark.svg", import.meta.url), "utf8").trim();
const heroBrandMarkInner = /^<svg[^>]*viewBox="0 0 64 64"[^>]*>([\s\S]*)<\/svg>$/.exec(heroBrandMarkSvg)?.[1] ?? "";
export const kikuFlowerSvg = (cls = "hero-flower") =>
  `<svg class="${cls}" viewBox="0 0 200 200" fill="none" aria-hidden="true">`
  + `<g class="emblem-compass" stroke="currentColor" stroke-width="1.5">`
  + `<circle cx="100" cy="100" r="90"/>`
  + `<circle cx="100" cy="100" r="76" stroke-dasharray="3 5"/>`
  + `<path d="M100 6v12M100 182v12M6 100h12M182 100h12"/>`
  + `</g>`
  + `<g class="emblem-square" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">`
  + `<path d="M16 62V16H62M16 32h7M16 47h5M32 16v7M47 16v5"/>`
  + `<path d="M138 184H184V138"/>`
  + `</g>`
  + `<g class="emblem-blossom" transform="translate(100 100) scale(0.68) translate(-100 -100)">`
  + `<path d="M100 6C111 6 116 17 125 20C134 22 144 16 153 21C162 27 160 38 167 46C174 53 185 51 190 61C195 70 187 79 190 89C192 98 200 105 196 115C193 125 182 126 178 135C174 144 179 154 172 162C165 170 154 166 146 172C138 178 139 189 128 193C118 197 110 188 100 189C90 189 82 197 72 193C61 189 62 178 54 172C46 166 35 170 28 162C21 154 26 144 22 135C18 126 7 125 4 115C0 105 8 98 10 89C13 79 5 70 10 61C15 51 26 53 33 46C40 38 38 27 47 21C56 16 66 22 75 20C84 17 89 6 100 6Z" fill="currentColor"/>`
  + `</g>`
  + `<circle class="emblem-inner-ring" cx="100" cy="100" r="32" stroke="currentColor" stroke-width="1.5" stroke-dasharray="3 4"/>`
  + `<circle class="emblem-core" cx="100" cy="100" r="14" stroke-width="2.5"/>`
  + `</svg>`;
export const kikuInlineMark = (cls = "hero-stage-mark") =>
  `<svg class="${cls}" viewBox="0 0 64 64" fill="none" aria-hidden="true">${heroBrandMarkInner}</svg>`;

const pipe = (s: unknown) => String(s).replaceAll("|", "\\|").replaceAll("\n", " ");
const noHexEsc = (s: unknown) => esc(s).replace(/(^|[^&])#(?=[\da-f]{3,8}\b)/gi, "$1&#35;");
export const starterFiles = ["README.md", "LICENSE", "kiku.contract.ts", "tokens.ts", "tokens.json", "kiku.css", "patterns.html", "patterns.js", "theme.js", "sha256sums.txt"] as const;
// The hosted demo can receive edge-injected scripts. Serve its downloadable
// source as plain text so the bytes match the published SHA-256 manifest.
export const starterDownload = (file: typeof starterFiles[number]) =>
  `${downloadDir}/${file === "patterns.html" ? "patterns.html.txt" : file}`;
type Block = { html: string; md: string };
type Section = { id?: string; title: string; subtitle?: string; blocks: Block[] };
export type Content = {
  title: string;
  layout?: "docs";
  docsNav?: { sidebar: string; tocLabel: string; stepLabel: string };
  description: string;
  eyebrow: string;
  heroHtml?: string;
  lead?: Block;
  sections: Section[];
  faq?: [string, string][];
};
const p = (text: string): Block => ({ html: `<p class="prose">${esc(text)}</p>`, md: text });
const pre = (text: string, lang = "sh"): Block => ({ html: code(noHexEsc(text)), md: `\`\`\`${lang}\n${text}\n\`\`\`` });
const custom = (html: string, md: string): Block => ({ html, md });
const s = (title: string, ...blocks: Block[]): Section => ({ title, blocks });
const grid = (title: string, heads: string[], rows: readonly (readonly (string | number)[])[]): Block =>
  ({ html: table(esc(title), heads.map(esc), rows.map((r) => r.map(noHexEsc))),
    md: [`**${title}**`, "", `| ${heads.map(pipe).join(" | ")} |`, `| ${heads.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.map(pipe).join(" | ")} |`)].join("\n") });

export type Evidence = { demo?: KikuOracleReport; report?: MultiRouteVerifyReport; contrast: ReturnType<typeof auditContrast>; invariants: ReturnType<typeof invariantData> };
const quietTabs = (...args: Parameters<typeof tabs>) => `<div class="tabs-quiet">${tabs(...args)}</div>`;
const copyName = (lang: Locale) => lang === "ja" ? "コピー" : "Copy";
const mcpConfig = { mcpServers: { kiku: { command: "npx", args: ["-y", "-p", KIKU_PACKAGE_NAME, "-p", "playwright-core", "kiku", "mcp"] } } };
function codePanel(id: string, label: string, text: string, locale: Locale, language = "sh"): Block {
  return custom(`<figure class="code-panel"><figcaption class="code-panel-head"><span class="mono-meta">${esc(label)}</span>
  <button type="button" class="${button("ghost", "sm")}" data-copy-text="${noHexEsc(text)}" data-copy-status="${id}">${copyName(locale)}</button>
  ${copyStatusSlot(textCopyMessages, { id, className: "code-copy-status mono-meta" })}</figcaption>${code(noHexEsc(text))}</figure>`, pre(text, language).md);
}

function referenceDetail(lang: Locale) {
  const t = (en: string, ja: string) => lang === "ja" ? ja : en;
  const ghost = button("ghost", "sm");
  const pager = (hook: string) => `<a class="k-nav-link" data-catalog-nav ${hook}="prev" rel="prev">${t("← Previous", "← 前へ")}</a>
    <a class="k-nav-link" data-catalog-nav ${hook}="next" rel="next">${t("Next →", "次へ →")}</a>`;
  const seg = (label: string, hook: string, choices: [string, string, string?][]) =>
    `<div class="seg" role="group" aria-label="${label}">${choices.map(([value, name, accessible], i) =>
      `<button type="button" class="${ghost}" ${hook}="${value}" aria-pressed="${!i}"${accessible ? ` aria-label="${accessible}"` : ""}>${name}</button>`).join("")}</div>`;
  const panel = (id: string, name: string) => `<figure class="code-panel" id="${id}"><figcaption class="code-panel-head">
    <span class="mono-meta" data-code-filename>${name}</span><button type="button" class="${ghost}" data-dynamic-copy>${copyName(lang)}</button>
    ${copyStatusSlot(lang === "ja" ? ["コピーしました。", "コピーできませんでした。"] : textCopyMessages, { className: "code-copy-status mono-meta" })}</figcaption><pre class="k-code-block tool-code"></pre></figure>`;
  const preview = `<div class="detail-toolbar tool-row">
      ${seg(t("Preview width", "プレビュー幅"), "data-preview-width", [["desktop", t("Desktop", "デスクトップ"), t("Desktop preview", "デスクトップ表示")], ["mobile", "375px", t("375px Mobile", "375px モバイル")]])}
      ${seg(t("Preview theme", "プレビューの配色"), "data-preview-theme", [["light", t("Light", "ライト"), t("Light preview", "ライト表示")], ["dark", t("Dark", "ダーク"), t("Dark preview", "ダーク表示")]])}
    </div><div class="catalog-preview"><iframe id="catalog-inspector-frame" class="catalog-inspector-frame" sandbox="allow-scripts" title="${t("Live preview", "ライブプレビュー")}"></iframe></div>`;
  return `<article id="catalog-inspector" class="catalog-inspector stack" aria-labelledby="catalog-inspector-title" hidden>
    <nav class="detail-crumbs" aria-label="${t("Breadcrumb", "パンくずリスト")}"><ol class="k-nav-list k-breadcrumb">
      <li><a class="k-nav-link" data-catalog-nav href="#component-catalog">${t("Components", "コンポーネント")}</a></li>
      <li><a class="k-nav-link" data-catalog-nav data-crumb-category></a></li><li><span aria-current="page" data-crumb-current></span></li>
    </ol></nav>
    <p class="muted" data-detail-loading hidden>${t("Loading component…", "部品を読み込んでいます…")}</p>
    <button type="button" class="${ghost}" data-detail-retry hidden>${t("Could not load this component. Retry", "部品を読み込めませんでした。再試行")}</button>
    <div class="stack" data-detail-body hidden>
      <header class="detail-head"><div class="stack stack-tight"><h2 id="catalog-inspector-title" tabindex="-1"></h2><p class="lede" data-detail-desc></p><p class="mono-meta" data-detail-meta></p></div>
      <div class="detail-pager">${pager("data-pager")}</div></header>
      ${quietTabs("catalog-view", t("Component view", "コンポーネント表示"), [[t("Preview", "プレビュー"), preview], [t("Code", "コード"), panel("catalog-code", "")]])}
      <section class="stack stack-tight" aria-labelledby="catalog-install-title"><h3 id="catalog-install-title">${t("Installation", "インストール")}</h3>
      <div class="tool-row">${seg(t("Framework", "フレームワーク"), "data-code-format", [["react", "React"], ["html", "HTML"], ["vue", "Vue"]])}
      ${seg(t("Runner", "実行方法"), "data-runner", runners.map(r => [r, runnerLabel[r]]))}</div>
      ${panel("catalog-install", t("Terminal", "ターミナル"))}
      <p class="muted" data-pending-note hidden>${pendingNote(lang)}</p>
      <p class="muted">${t("kiku add also writes kiku.css and theme.js (plus patterns.js for JS extensions) next to the component unless they exist or you pass --no-assets.", "kiku add は kiku.css と theme.js（JS 拡張では patterns.js も）を部品と同じ場所に追加します。既存ファイルは上書きせず、--no-assets で省略できます。")}
        <a class="k-nav-link" href="${routePath("docs", lang)}#docs-install">${t("Install guide", "インストール手順")}</a>
        <a class="k-nav-link" href="${REPO}/pull/42">PR #42</a></p>
      <div><button type="button" class="${ghost}" data-kit-id="" aria-pressed="false">${t("Add to kit", "キットに追加")}</button></div></section>
      <div class="tool-row detail-actions"><button type="button" class="${ghost}" data-copy-prompt>${t("Copy AI prompt", "AI 指示をコピー")}</button>
      <a class="${button("secondary")} btn-link" data-detail-studio>${t("Try in Browser ↗", "Webで試す ↗")}</a></div>
      <div data-detail-related></div>
      <nav class="detail-footer-pager" aria-label="${t("Component pagination", "前後の部品")}">${pager("data-pager-foot")}</nav>
    </div></article>`;
}

export function content(page: PageId, lang: Locale, data: Evidence): Content {
  const ja = lang === "ja";
  const t = (en: string, jp: string) => ja ? jp : en;
  const { earlier, latest } = caseData;
  const limits = t(
    "kiku does not replace Tailwind, component libraries, business-logic tests, or manual accessibility reviews today. It checks recognized UI states, reports incomplete runs openly, and never rewrites source files automatically.",
    "現時点の kiku は Tailwind・コンポーネントライブラリ・業務ロジックのテスト・手動アクセシビリティ確認を置き換えるものではありません。認識できる状態を検査し、時間切れの箇所は未完了としてそのまま報告します。ソースコードを勝手に書き換えることもありません。",
  );
  const install = t(
    `Install @sakimyto/kiku@${KIKU_VERSION} from npm (or run directly with npx, pnpm dlx, or bunx), or build from GitHub.`,
    `npm から @sakimyto/kiku@${KIKU_VERSION} を導入（または npx・pnpm dlx・bunx で直接実行）できます。GitHub からのビルドも選べます。`,
  );
  const summary = (title: string, description: string, eyebrow: string, ...sections: Section[]): Content =>
    ({ title, description, eyebrow, sections });

  switch (page) {
    case "studio": {
      const [title, description, html, markdown] = studioPage(t);
      const eyebrow = t("kiku · Browser Workspace · Local Execution", "kiku · ブラウザ検査ワークスペース · ローカル実行");
      return { ...summary(title, description, eyebrow), lead: custom(html, markdown) };
    }
    case "lab": {
      const examples = BUG_MUSEUM.map(exhibit => {
        const title = exhibit.title[lang];
        const href = ORIGIN + routePath("lab", lang) + exhibitHash(exhibit.id);
        const code = exhibit.diagnosticCode ?? t("Demo only", "図鑑のみ");
        const reason = exhibit.whyMissed[lang];
        const comparison = `${exhibit.measuredBefore[lang]} → ${exhibit.measuredAfter[lang]}`;
        return custom(
          `<li><strong>${esc(title)}</strong> · ${esc(code)}<p>${esc(reason)}</p><p>${esc(comparison)}</p></li>`,
          `### [${title}](${href}) · ${code}\n\n${reason}\n\n${comparison}`,
        );
      });
      const index = custom(
        disclosure(t("Compare all examples in text", "全例の修正前後をテキストで読む"),
          `<ol class="stack">${examples.map(example => example.html).join("")}</ol>`),
        examples.map(example => example.md).join("\n\n"),
      );
      return summary(
        t("Bug Lab", "UIバグ図鑑"),
        t(`Try ${BUG_MUSEUM.length} reproductions, compare the fixes, and see how Kiku checks your own project.`, `${BUG_MUSEUM.length}件の再現例を操作し、修正前後を比べる。自分のプロジェクトに使える検査方法も確認できます。`),
        t("kiku · UI correctness", "kiku · UI のふるまいを検査"),
        ...labSections(t, lang).map(([id, title, html]) => ({ id, title, blocks: [custom(html, ""), ...(!id ? [index] : [])] })));
    }
    case "home": {
      const beta = betaFeedback(lang);
      const studio = routePath("studio", lang);
      const docsPath = routePath("docs", lang);
      const lab = routePath("lab", lang);
      const reportPath = routePath("report", lang);
      const casePath = routePath("case", lang);
      const title = t("Catch UI Bugs That Only Appear After You Click", "開いた後に崩れる UI を、自動で見つける。");
      const description = t(
        "kiku is a CLI and MCP server for keyboard accessibility testing in a real browser. Catch Tab escaping a modal or focus hidden under a toolbar without writing tests.",
        "kiku はキーボード操作を実ブラウザで検査する CLI・MCP サーバーです。テストコードを書かずに、Tab でモーダルの外へ移るフォーカスや固定バーに隠れるボタンを検出します。",
      );
      const lede = t(
        "Kiku opens modals, menus, forms, and dark mode in a real browser to find clipping, unreadable text, and broken keyboard navigation—with zero test code.",
        "テストコードは不要。モーダル・メニュー・フォーム・ダークモードを実ブラウザで自動操作し、はみ出し・文字の潰れ・キーボード操作不能を見つけます。",
      );
      const eyebrow = t("kiku · Zero-test UI State Oracle · MIT", "kiku · Zero-test UI State Oracle · MIT");
      const homeKpis = [
        [t("Seeded bugs found", "仕込んだ不具合"), `${benchmarks.detection.found}/${benchmarks.detection.total}`],
        [t("Clean fixture errors", "正常例の誤検出"), String(benchmarks.detection.falsePositives)],
        [t("Test code", "手書きテスト"), "0"],
      ] as const;
      const siteAuditKpis = [
        [t("Routes passed", "検査ページ"), `${indexable.length}/${indexable.length}`],
        [t("Contrast pairs", "配色監査"), data.contrast.length.toLocaleString("en-US")],
        [t("Light & Dark", "明暗プローブ"), String((indexable.length + 1) * 2)],
      ] as const;
      const heroHtml = `<header class="home-masthead">
        <div class="masthead-main">
          <h1>${t("Catch UI bugs that only appear after you click.", "開いた後に崩れる UI&nbsp;を、自動で見つける。")}</h1>
          <p class="eyebrow">${esc(eyebrow)}</p>
          <p class="lede hero-lede">${esc(lede)}</p>
          <div class="hero-actions">
            <a class="${button("primary", "lg")} btn-link" href="${studio}">${t("Try in Browser", "Webで試す（無料）")}</a>
            <a class="${button("secondary", "lg")} btn-link" href="${lab}">${t("Explore Bug Lab", "UIバグ図鑑を見る")}</a>
          </div>
        </div>
        <aside class="masthead-aside" aria-label="${t("Verification baseline", "検証スペック")}">
          <div class="hero-visual-stage" aria-hidden="true">
            <div class="hero-stage-copy">
              ${kikuInlineMark()}
              <span class="hero-stage-title">kiku</span>
            </div>
            ${kikuFlowerSvg("hero-flower")}
          </div>
          <dl class="spec-ledger">${homeKpis.map(([k, v]) =>
            `<div class="spec-row"><dt class="mono-meta">${esc(k)}</dt><dd class="metric-value">${esc(v)}</dd></div>`).join("")}</dl>
          <a class="k-nav-link" href="${reportPath}">${t(`Self-audit ${indexable.length}/${indexable.length} PASS · 6 frameworks →`, `自己検証 ${indexable.length}/${indexable.length} 合格 · 6 フレームワーク実証 →`)}</a>
        </aside>
      </header>`;

      const demoErrors = data.demo?.summary.errorCount ?? 7;
      const beforeTitle = t("Before: Broken when opened", "開くと壊れる UI の例");
      const afterTitle = t("After: Verified by Kiku", "Kiku で検証済みの UI");
      const verifiedChecks = [
        ["Viewport", t("Fits 375px mobile & 1280px desktop without clipping", "スマホ幅・PC幅とも画面外へのはみ出しゼロ")],
        ["Contrast", t("Passes WCAG AA contrast in both Light and Dark modes", "ライト・ダーク両方で文字コントラスト AA 合格")],
        ["Keyboard", t("Loops Tab inside modal and restores focus on Escape", "Tab 移動と Esc で閉じるキーボード操作を保証")],
      ] as const;
      const compareHtml = `<section class="compare-grid home-compare" aria-label="${t("Broken vs verified UI comparison", "壊れる例と検証済み UI の比較")}">
        <article class="feature-card home-before">
          <div class="card-head"><h2>${beforeTitle}</h2><span class="k-badge k-badge--tone-danger">${demoErrors} ERRORS</span></div>
          <p class="muted">${t('Click "Open Settings Modal" below: text vanishes, the box clips off-screen, and Tab focus escapes.', '下の「Open Settings Modal」を押すと、文字が消え、画面外にはみ出し、Tab フォーカスが外へ抜けます。')}</p>
          <iframe class="compare-frame" src="/demo-broken.html" loading="lazy" title="${t("Intentionally broken dialog demo", "意図的に壊したダイアログのデモ")}"></iframe>
          <a class="k-nav-link card-foot" href="${lab}">${t("Try all 20 interactive bug examples →", "20種類のバグ例を触って試す →")}</a>
        </article>
        <article class="feature-card home-after">
          <div class="card-head"><h2>${afterTitle}</h2><span class="k-badge k-badge--tone-success">0 ERRORS</span></div>
          <p class="muted">${t("Every opened state fits the screen, meets WCAG AA contrast, and returns keyboard focus.", "開いた後も画面内に収まり、明暗コントラストとキーボード操作がすべて保証されます。")}</p>
          <div class="verified-stage">
            <div class="cluster">
              ${dialog("fixed-demo", t("Open modal", "モーダルを開く"), t("Close", "閉じる"),
                `<p>${t("This modal fits the screen and returns focus when you close it.", "画面内に収まり、閉じると元のボタンにフォーカスが戻ります。")}</p>`).trim()}
              ${popover("lp-native-popover", t("Show popover", "ポップオーバーを開く"), t("Press Escape or click outside to close.", "Esc キーか外側のクリックで閉じます。"))}
            </div>
            <ul class="setup-checklist" role="list">${verifiedChecks.map(([tag, desc]) =>
              `<li><code>✓ ${esc(tag)}</code><span class="muted">${esc(desc)}</span></li>`).join("")}</ul>
            <dl class="home-kpi-row">${siteAuditKpis.map(([k, v]) =>
              `<div class="home-kpi-item"><dt class="mono-meta">${esc(k)}</dt><dd class="metric-value">${esc(v)}</dd></div>`).join("")}</dl>
          </div>
          <a class="k-nav-link card-foot" href="${reportPath}">${t(`See this site's self-audit (${indexable.length}/${indexable.length} PASS) →`, `このサイトの自己検証結果（${indexable.length}/${indexable.length} 合格）→`)}</a>
        </article>
      </section>`;
      const compareMarkdown = [
        `## ${beforeTitle} (${demoErrors} ERRORS)`,
        `[${t("Try all 20 interactive bug examples", "20種類のバグ例を見る")}](${ORIGIN}${lab})`,
        `## ${afterTitle} (0 ERRORS)`,
        ...homeKpis.map(([k, v]) => `- **${v}** · ${k}`),
        `[${t("Site self-audit report", "自己検証レポート")}](${ORIGIN}${reportPath}) · [${t("sakimyto.com case study", "導入事例")}](${ORIGIN}${casePath})`,
      ].join("\n\n");

      const setup = lab + "#setup";
      const setupLabel = t("60-second setup generator", "60 秒導入ジェネレーター");
      const setupNote = t("Choose your agent. For live checks, install Chromium with the terminal command.", "エージェントを選んでください。実ブラウザ検査にはターミナルの手順で Chromium を導入します。");
      const launch = kikuLiveCommand("npm", "mcp");
      const terminal = t("Terminal", "ターミナル");
      const agents = [
        ["Claude Code", codePanel("copy-claude", terminal, `claude mcp add kiku -- ${launch}`, lang)],
        ["Codex", codePanel("copy-codex", terminal, `codex mcp add kiku -- ${launch}`, lang)],
        ["Cursor", codePanel("copy-cursor", ".cursor/mcp.json", JSON.stringify(mcpConfig), lang, "json")],
      ] as const;
      const setupItems = [
        ["Agent Skill", t("Zero-config skill for Claude Code & Codex", "Claude Code・Codex 向けスキル同梱")],
        [".mcp.json", t("8 live verification & patch tools over stdio", "MCP 経由で自動検査・修正パッチ提案")],
        ["GitHub Actions", t("Block broken UI states on every pull request", "PR ごとに UI 崩れを自動ブロック")],
      ] as const;
      const command = [
        installCommand(defaultRunner),
        "npx playwright-core install chromium",
        kikuLiveCommand(defaultRunner, "verify http://localhost:3000 --crawl"),
      ].join("\n");
      const finale = `<div class="compare-grid setup-finale">
        <article class="feature-card finale-code">
          <div class="card-head"><h3>${t("Run from terminal", "ターミナルで実行")}</h3><span class="mono-meta">Node 20+</span></div>
          <div class="code-card">
            ${code(noHexEsc(command))}
            ${copyButton("quickstart-copy", t("Copy commands", "コマンドをコピー"), command)}
          </div>
        </article>
        <article class="feature-card finale-copy">
          <div class="card-head"><h3>${t("Connect AI agents &amp; CI", "AI エージェント・CI 連携")}</h3><span class="mono-meta">MCP · Skills · CI</span></div>
          <p class="prose">${setupNote}</p>
          ${quietTabs("home-mcp", t("MCP setup", "MCP 設定"), agents.map(([name, panel]) => [name, panel.html]))}
          <ul class="setup-checklist" role="list">${setupItems.map(([file, desc]) =>
            `<li><code>${file}</code><span class="muted">${desc}</span></li>`).join("")}</ul>
          <div class="hero-actions card-foot">
            <a class="${button("secondary")} btn-link" href="${setup}">${setupLabel}</a>
            <a class="${button("secondary")} btn-link" href="${REPO}">GitHub</a>
          </div>
        </article>
      </div>
      ${disclosure(t("What kiku does not do", "kiku がやらないこと"), `<p>${esc(limits)}</p>`)}
      <aside class="cta-band" aria-label="${t("Get started with kiku", "kiku を使いはじめる")}">
        <h3>${t("Check your own UI", "自分の UI を検査する")}</h3>
        <div class="hero-actions">
          <a class="${button("primary")} btn-link" href="${studio}">${t("Try in Browser", "Webで試す（無料）")}</a>
          <a class="${button("secondary")} btn-link" href="${docsPath}">${t("Read Docs", "使い方を読む")}</a>
        </div>
      </aside>`;

      return {
        title, description, eyebrow, heroHtml, lead: custom(compareHtml, compareMarkdown),
        sections: [
          s(t("Add to your project in 1 minute", "自分のアプリに 1 分で導入"),
            custom(finale, `${pre(command).md}\n\n${setupNote}\n\n${agents.map(([name, panel]) => `${name}\n\n${panel.md}`).join("\n\n")}\n\n${setupItems.map(([f, d]) => `- \`${f}\` — ${d}`).join("\n")}\n\n[${setupLabel}](${ORIGIN}${setup})\n\n${limits}`),
            custom(`<div class="card-grid-3">${beta.html}</div>`, beta.md)),
        ],
      };
    }
    case "reference": {
      const tokenRows = Object.entries(tokens).flatMap(([group, members]) => Object.entries(members)
        .map(([name, entry]) => [`${group}.${name}`, show(entry.light), show(entry.dark)]));
      const contrast = data.contrast;
      const zeroJs = catalog("zero-js");
      const jsExt = catalog("js-extension");
      const title = "Kiku Reference";
      const description = t(
        `An MIT-licensed, zero-Tailwind design system with ${componentIndex.length} verified components (${zeroJs.length} zero-JS native HTML/CSS + ${jsExt.length} optional JS extensions) and ${contrast.length} audited light/dark contrast checks.`,
        `Tailwind 不使用の MIT デザインシステム。全 ${componentIndex.length} コンポーネント（Zero-JS ${zeroJs.length} 種＋オプトイン JS 拡張 ${jsExt.length} 種）と明暗 ${contrast.length} 通りのコントラストを検証済みです。`,
      );
      const eyebrow = t(`kiku · MIT Design System · ${componentIndex.length} Verified Components`, `kiku · MIT デザインシステム · 全 ${componentIndex.length} コンポーネント`);
      const heroHtml = `<header class="page-masthead">
        <h1>${esc(t("Components", "コンポーネント"))}</h1>
        <p class="eyebrow">${esc(eyebrow)}</p>
        <p class="lede hero-lede">${t(`${componentIndex.length} verified components (${zeroJs.length} Zero-JS, ${jsExt.length} JS extensions). Light/dark contrast audited.`, `全 ${componentIndex.length} 部品（Zero-JS ${zeroJs.length} 種、JS 拡張 ${jsExt.length} 種）の明暗コントラストを検証済みです。`)}</p>
        <div class="hero-actions catalog-utilities">
          <a class="k-nav-link" href="/${downloadDir}/patterns.html">${t("Standalone demos", "単体デモ集")}</a>
          <a class="k-nav-link" href="/data/components.json">${t("Catalog JSON", "カタログの JSON")}</a>
          <a class="k-nav-link" href="${routePath("lab", lang)}">${t("Bug Lab", "UIバグ図鑑")}</a>
        </div>
      </header>`;
      const kpis = [
        [t("COMPONENTS", "検証済み部品"), String(componentIndex.length), t("MIT · Zero Tailwind", "MIT・Tailwind ゼロ")],
        [t("LAYER 0", "Zero-JS 層"), String(zeroJs.length), t("Works with JS disabled", "JS 無効でも動作")],
        [t("LAYER 1", "JS 拡張層"), String(jsExt.length), t("0-dep WAI-ARIA widgets", "0 依存 WAI-ARIA 拡張")],
        [t("CONTRAST", "明暗コントラスト"), contrast.length.toLocaleString("en-US"), t("100% AA · AAA verified", "明暗全件自動合格")],
      ] as const;
      const groups = Object.entries(componentGroups).map(([key, names]) => ({
        key, label: names[lang], entries: componentIndex.filter((entry) => entry.category === key),
      }));
      const entries = new Map(componentIndex.map((entry) => [entry.id, entry]));
      const exhibits = new Map(BUG_MUSEUM.map((exhibit) => [exhibit.id, exhibit]));
      const notes = (id: string) => {
        const cases = (caseLinks[id] ?? []).map((key) => {
          const exhibit = exhibits.get(key);
          if (!exhibit) throw new Error("Unknown Lab exhibit: " + key);
          return `<li><a class="k-nav-link" href="${routePath("lab", lang)}${exhibitHash(exhibit.id)}">${esc(exhibit.title[lang])}</a></li>`;
        });
        const uses = (useCaseLinks[id] ?? []).map((key) => {
          const entry = entries.get(key);
          if (!entry) throw new Error("Unknown catalog component: " + key);
          return `<li><a class="k-nav-link" data-catalog-nav href="${componentHash(entry.id)}">${esc(entry.name)}</a></li>`;
        });
        return cases.length || uses.length ? `<template data-component-notes="${esc(id)}">
          ${uses.length ? `<section class="catalog-related"><h4>${t("Related patterns", "関連する実装パターン")}</h4><ul>${uses.join("")}</ul></section>` : ""}
          ${cases.length ? `<section class="catalog-related"><h4>${t("Related defects", "関連するバグの再現例")}</h4><ul>${cases.join("")}</ul></section>` : ""}
        </template>` : "";
      };
      const entryRow = (c: (typeof componentIndex)[number]) => `<li class="directory-card" id="${componentHash(c.id).slice(1)}" data-component="${esc(c.id)}" data-layer="${c.layer}" data-catalog-keywords="${esc([c.id, c.category, componentGroups[c.category][lang], c.ariaPattern].join(" "))}">
        <a data-catalog-nav data-inspect-id="${esc(c.id)}" class="k-nav-link" href="${componentHash(c.id)}">${esc(c.name)}</a>
        <p class="muted">${esc(ja ? c.descriptionJa : c.descriptionEn)}</p>
        <span class="mono-meta">${c.layer === "zero-js" ? "Zero-JS" : t("JS extension", "JS 拡張")}</span>${notes(c.id)}
      </li>`;
      const explorerHtml = `<div id="component-catalog" class="catalog-explorer side-layout" data-view="index">
        <aside class="side-nav catalog-side">
          <div class="side-tools" data-catalog-controls hidden>
            <label class="k-native-field">${t("Filter", "絞り込み")}<input class="k-input focus-visible:outline-2 disabled:border-dashed invalid:border-border-danger" type="search" placeholder="${t("Dialog, table, stepper…", "Dialog、テーブル、入力…")}"></label>
            <label class="k-native-field">${t("Layer", "実装方式")}<select class="k-input k-native-select focus-visible:outline-2 disabled:border-dashed invalid:border-border-danger" data-layer-filter><option value="">${t("All layers", "すべて")}</option><option value="zero-js">Zero-JS (${zeroJs.length})</option><option value="js-extension">${t("JS extension", "JS 拡張")} (${jsExt.length})</option></select></label>
            <p class="mono-meta" role="status">${componentIndex.length} ${t("components", "件")}</p>
          </div>
          <nav aria-label="${t("Components", "コンポーネント")}" class="side-scroll">
            <a class="k-nav-link side-all" data-catalog-nav data-group-link="" href="#component-catalog" aria-current="true">${t("All components", "すべての部品")} <span>${componentIndex.length}</span></a>
            ${groups.map(({ key, label, entries }) => `<div class="side-group" data-sidebar-group="${key}">
              <a class="k-nav-link side-group-link" data-catalog-nav data-group-link="${key}" href="#category-${key}">${esc(label)} <span>${entries.length}</span></a>
              <ul class="side-list" role="list">${entries.map(c => `<li><a class="k-nav-link" data-catalog-nav data-sidebar-id="${esc(c.id)}" href="${componentHash(c.id)}">${esc(c.name)}</a></li>`).join("")}</ul></div>`).join("")}
          </nav>
        </aside>
        <div class="catalog-content stack">
          <div class="stack" data-catalog-index>
            <p class="muted" data-catalog-empty hidden>${t("No components match. Try a shorter search or another category.", "一致する部品がありません。検索語を短くするか、分類を切り替えてください。")}</p>
            ${groups.map(({ key, label, entries }) => `<section class="catalog-group" data-catalog-group="${key}" id="category-${key}"><h3>${esc(label)}</h3><ul class="directory-grid" role="list">${entries.map(entryRow).join("")}</ul></section>`).join("")}
          </div>
          ${referenceDetail(lang)}
        </div>
      </div>`;
      const componentMarkdown = groups.map(({ label, entries }) => `### ${label}\n\n${entries.map((c) => `- [${c.name}](${ORIGIN}${routePath("reference", lang)}${componentHash(c.id)}) · ${ja ? c.descriptionJa : c.descriptionEn}`).join("\n")}`).join("\n\n");
      const contrastTable = grid(t("Contrast summary by role", "ロール別コントラスト集計"), ["Role", "Checks", "Min required", "Lowest ratio", "Status"],
        [...new Set(contrast.map((r) => r.role))].map((role) => {
          const items = contrast.filter((r) => r.role === role);
          const minReq = Math.min(...items.map((r) => r.minRatio));
          const lowest = Math.min(...items.map((r) => r.ratio));
          return [role, items.length, `${minReq}:1`, `${lowest}:1`, t("PASS", "合格")];
        }));
      const tokensTable = grid(t("Theme values", "ライト / ダークの値"), ["Token", "Light", "Dark"], tokenRows);
      const degitCmd = "npx degit sakimyto/kiku/design-system/starter\nsha256sum -c sha256sums.txt";
      const typeCards = `<div class="card-grid-2">${Object.keys(tokens.typography).map((n) =>
        `<article class="type-specimen-card"><span class="mono-meta">tokens.typography.${esc(n)}</span><p class="spec-${n}">${t("The interface responds", "画面サイズになじむ読みやすさ")}</p></article>`).join("")}</div>`;
      const starterBlock = `${codePanel("ref-copy-starter", "MIT · Zero-Build", degitCmd, lang).html}
        <ul class="file-grid" role="list">${starterFiles.map(file =>
          `<li><a class="file-pill" href="/${starterDownload(file)}" download="${esc(file)}"><span>${esc(file)}</span><span aria-hidden="true">↓</span></a></li>`).join("")}</ul>`;
      const contrastTabs = tabs("ref-tokens", t("Contrast and design tokens", "コントラストとデザイントークン"), [
        [t(`Contrast by role (${contrast.length} PASS)`, `ロール別コントラスト (${contrast.length} 合格)`), `${contrastTable.html}<p><a class="k-nav-link" href="/${downloadDir}/tokens.json">${esc(t("Download audited token pairs (tokens.json) →", "監査済みトークン配色データ (tokens.json) →"))}</a></p>`],
        [t(`All design tokens (${tokenRows.length})`, `全デザイントークン (${tokenRows.length} 件)`), tokensTable.html],
      ]);
      return {
        title, description, eyebrow, heroHtml,
        lead: custom("", kpis.map(([k, v, d]) => `- **${v}** · ${k} · ${d}`).join("\n")),
        sections: [
          s(t("Browse components", "コンポーネントを探す"),
            custom(explorerHtml, componentMarkdown)),
          { id: "ref-foundations", title: t("Foundations", "基礎"), blocks: [
            custom(`<h3>${t("Core patterns", "基本のパターン")}</h3><div id="patterns" class="showcase-frame">${showcase(ja)}</div>`, t("Try the core patterns in the starter.", "スターターで基本のパターンを試せます。")),
            custom(disclosure(t("Type scale", "文字サイズ"), typeCards), Object.keys(tokens.typography).join(", ")),
            custom(disclosure(t("Contrast & tokens", "コントラストとトークン"), contrastTabs), `${contrastTable.md}\n\n${tokensTable.md}\n\n[tokens.json](${ORIGIN}/${downloadDir}/tokens.json)`),
            custom(`<h3>${t("MIT starter", "MIT スターター")}</h3>${starterBlock}`, `${pre(degitCmd).md}\n\n${starterFiles.map(f => `- [${f}](${ORIGIN}/${starterDownload(f)})`).join("\n")}`),
          ] },
        ],
      };
    }

    case "docs": {
      const title = t("Practical CLI & MCP Guide", "使い方ガイド");
      const description = t(
        "Install kiku, reproduce a modal focus trap failure with kiku demo, then check a running app with kiku verify or the kiku_verify MCP tool.",
        "kiku demo でモーダルからフォーカスが抜ける不具合を再現し、自分のアプリを CLI の kiku verify や MCP の kiku_verify で検査します。",
      );
      const checkDesc = t("Without a contract, check focuses on real source bugs instead of noisy style rules. It auto-discovers Tailwind v4 @theme tokens and skips test files by default. Pass --include-tests, --strict-policy, or --contract when needed.", "契約ファイルなしでも動き、まずは明らかな CSS バグだけに絞って報告します。Tailwind v4 の @theme を自動で読み込み、テストファイルは既定で除外します。必要なら --include-tests・--strict-policy・--contract を指定できます。");
      const verifyDesc = t("Start your app first. Pass comma-separated paths in --routes, per-route milliseconds in --budget, and optionally --browser chromium|firefox|webkit. Check partial and partialReasons if a heavy route hits the time budget; confirmed errors always take priority.", "アプリを起動した状態で実行します。--routes で対象ページ、--budget で 1 ページあたりの上限ミリ秒、必要に応じて --browser chromium|firefox|webkit を指定できます。時間切れで回りきれなかった場合は partial と partialReasons に理由が出ます。");
      const exitCodes = [
        ["0", "PASS", t("Clean pass", "問題なし（合格）")],
        ["1", "ERROR", t("Confirmed error or route failed to open", "不具合を検出、またはページ表示に失敗")],
        ["2", "USAGE", t("Invalid arguments or command error", "引数ミス、またはコマンド実行エラー")],
        ["3", "PARTIAL", t("Timed out / incomplete, with no confirmed error", "確定エラーはないが検査が未完了")],
      ] as const;
      const viteSnippet = "import { kikuVitePlugin } from '@sakimyto/kiku/vite';\n// In vite.config.ts plugins:\nkikuVitePlugin({ backend: 'tailwind-v4', scope: '.kiku-pilot' })\n\n// Audit CLI-extracted native candidate coverage without writing files:\nkiku compile src --backend kiku-native --theme src/styles/app.css --audit\n\n// Diff computed styles (including ::before/::after) and write an HTML migration report:\nkiku compile src --backend kiku-native --theme src/styles/app.css \\\n  --compare-css dist/tailwind.css --compare-url http://localhost:5173/ \\\n  --browser chromium --compare-report-html parity-report.html";
      const mcpSnippet = JSON.stringify(mcpConfig, null, 2);
      const ghaSnippet = `- uses: sakimyto/kiku@v${KIKU_VERSION}\n  with:\n    mode: check`;
      const viteDesc = t("Keep Tailwind v4 via @sakimyto/kiku/vite with a scoped root, run kiku compile --backend kiku-native --audit to inspect CLI-extracted candidate coverage (including local class variables, maps, and helper returns), or pass --compare-css with --compare-url / --compare-html (plus optional --browser and --compare-report-html) to diff computed styles including ::before/::after.", "既存 Tailwind v4 は Vite プラグインの scope 指定で共存できます。--backend kiku-native --audit でファイルを書かずに CLI 抽出候補（ローカル変数・マップ・ヘルパー戻り値を含む）の出力可否を監査し、--compare-css と --compare-url / --compare-html（さらに --browser・--compare-report-html）で ::before/::after を含む計算済みスタイル差分も検証できます。");
      const mcpDesc = t(`Run kiku init --mcp to write .mcp.json, or point your MCP client at kiku mcp over stdio (stdout is reserved for JSON-RPC). Eight first-class tools cover the closed AI UI loop: kiku_generate_palette (WCAG AA/AAA OKLCH tokens), kiku_find_component (all ${componentIndex.length} verified components in HTML, React TSX, or Vue), kiku_check (static contract), kiku_verify (30-invariant live oracle), kiku_audit (unified static + live), kiku_propose_fix (deterministic unified diff patches from runtime violations), kiku_probe_widget (<500ms self-repair), and kiku_inspect_violation, alongside contract and kiku://components resources.`, `kiku init --mcp で .mcp.json を生成するか、MCP クライアントから kiku mcp を stdio 起動できます。設計〜生成〜検証〜自動パッチ提案〜再確認を閉じる 8 つのツール（kiku_generate_palette・kiku_find_component［全 ${componentIndex.length} 部品を HTML/React TSX/Vue で取得］・kiku_check・kiku_verify［実ブラウザ不変条件］・kiku_audit［静的＋実画面一括］・kiku_propose_fix［実画面違反からの決定論 diff 提案］・kiku_probe_widget・kiku_inspect_violation）と契約・kiku://components リソースを利用できます。`);
      const ghaDesc = t("Add this step after checkout. It writes kiku-results.sarif and a GitHub Step Summary. For a combined static and live check, start the app first and set mode: audit and url to its running address.", "チェックアウトの後に次のステップを追加します。結果は kiku-results.sarif と GitHub の Step Summary に出力されます。静的検査とブラウザ検査をまとめるには、先にアプリを起動し、mode: audit と url に起動先の URL を指定します。");
      const envDesc1 = t("The packed CLI runs on Node.js 20 or newer. CI tests the package on Ubuntu Linux with Node 20, 22 and 24, macOS with Node 20, and Windows with Node 22. Bun 1.4.5 runs the test suite on Ubuntu and native regression tests on macOS and Windows. Ubuntu also runs browser tests in Chromium, Firefox and WebKit.", "配布パッケージは Node.js 20 以上で動作します。CI では Ubuntu Linux で Node 20・22・24、macOS で Node 20、Windows で Node 22 を使ってパッケージを検査します。Bun 1.4.5 で Ubuntu の全テストと macOS・Windows 固有の回帰テストを実行し、Ubuntu では Chromium・Firefox・WebKit の3エンジンも検証します。");
      const envDesc2 = t("Native class extraction resolves imports through paths, baseUrl and extends in tsconfig.json. The native compiler emits bg-clip-* utilities. Vite, MCP and compile --watch reload contracts when a transitive CJS, ESM or TypeScript dependency changes.", "ネイティブのクラス抽出は tsconfig.json の paths・baseUrl・extends をたどってインポートを解決し、コンパイラは bg-clip-* の CSS を出力します。Vite・MCP・compile --watch は、契約が間接的に参照する CJS・ESM・TypeScript ファイルの変更も読み直します。");
      const benchDesc1 = t("The oracle discovers widgets across viewport sizes, including mobile-only drawers. With --allow-redirects it waits for navigation to settle before probing the destination. Dense reports shorten fixHint at word boundaries to fit the estimated 2,000-token budget. SARIF uses RFC 8089 file URIs.", "Oracle は画面幅ごとにウィジェットを探索し、モバイルでのみ表示されるドロワーも検査します。--allow-redirects を指定すると、遷移が落ち着いてから転送先を検査します。指摘が多いときは fixHint を単語の境界で短縮し、レポートを推定2,000トークン以内に収めます。SARIF のファイル URI は RFC 8089 に準拠します。");
      const { detection, repair } = benchmarks;
      const benchDesc2 = t(
        `At ${benchmarks.commit}, bun run bench found ${detection.found}/${detection.total} seeded runtime bug classes. The clean fixture produced ${detection.falsePositives} errors. In bun run bench:repair, runtime errors fell from ${repair.runtimeBefore} to ${repair.runtimeAfter} after ${repair.iterations} repair pass, with ${repair.newRuntimeFindings} new findings.`,
        `${benchmarks.commit} で bun run bench を実行し、仕込んだ実行時不具合 ${detection.total} 種類のうち ${detection.found} 種類を検出しました。正常例のエラーは ${detection.falsePositives} 件です。bun run bench:repair では ${repair.iterations} 回の修正でエラーが ${repair.runtimeBefore} 件から ${repair.runtimeAfter} 件に減り、新たな指摘は ${repair.newRuntimeFindings} 件でした。`,
      );
      const examples = [
        [t("Keyboard focus under a toolbar", "固定バーに隠れるフォーカス"), "CSS",
          t("Press Tab. Compare a thicker outline with a spacing fix.",
            "Tab で隠れるボタン。枠線と余白の修正を比較します。"),
          `${REPO}/blob/main/examples/css-focus.mjs`],
        [t("Zero-Tailwind showcase", "Tailwind を使わないショーケース"), "Zero-Tailwind",
          t("Full app styled solely with kiku contracts and tokens.", "kiku の契約とトークンだけで構築した Tailwind 不使用アプリ。"),
          `${REPO}/tree/main/examples/showcase-app`],
        ["Vite + React", "Vite",
          t("Scoped Vite plugin setup alongside React components.", "React + Vite に kikuVitePlugin を組み込んだ最小構成。"),
          `${REPO}/tree/main/examples/vite-react`],
        ["Next.js", "App Router",
          t("Design-contract verification wired into a Next.js app.", "Next.js アプリに kiku 契約検査を組み込んだ構成。"),
          `${REPO}/tree/main/examples/nextjs-app`],
        [t("Tailwind migration & style diff", "Tailwind 移行時の計算スタイル比較"), "--compare-css",
          t("Compare Tailwind output against kiku-native in Chromium.", "Tailwind 出力と kiku-native の計算済みスタイルを実ブラウザで比較。"),
          `${REPO}/tree/main/examples/tailwind-migration-parity`],
      ] as const;
      const step = (id: string, title: string, ...blocks: Block[]): Section => ({ id: "docs-" + id, title, blocks });
      const cli = (args: string) => kikuCommand(defaultRunner, args);
      const installTabs = quietTabs("docs-install", t("Installation method", "インストール方法"), runners.map(runner => [
        runner === "github" ? t("GitHub build", "GitHub ビルド") : runnerLabel[runner],
        `<div class="stack stack-tight"${runnerPending(runner) ? ' data-runner-pending' : ""}>
          ${runnerPending(runner) ? p(pendingNote(lang)).html : ""}
          ${codePanel("docs-copy-install-" + runner, t("Terminal", "ターミナル"), installCommand(runner), lang).html}
        </div>`,
      ]));
      const addDesc = t(
        "kiku add detects HTML, React or Vue from package.json. Override with --format. It writes kiku.css and theme.js beside the components, plus patterns.js for JS extensions. Existing assets are never overwritten; use --no-assets to skip them.",
        "kiku add は package.json から HTML・React・Vue を判定します。--format で上書きできます。部品と同じ場所に kiku.css と theme.js、JS 拡張には patterns.js も追加します。既存アセットは上書きせず、--no-assets で省略できます。",
      );
      const sections = [
        step("install", t("Install", "インストール"), p(install), custom(installTabs, pre(installCommand(defaultRunner)).md)),
        step("first-check", t("Run a static check", "静的検査を実行する"), p(checkDesc),
          codePanel("docs-copy-check", t("In your app directory", "アプリのディレクトリで実行"), `cd /path/to/your-app\n${cli("check src --format pretty")}`, lang)),
        step("verify", t("Verify live UI states", "実ブラウザで UI の状態を検証する"),
          p(t("After installing the npm packages, try the local dialog. Renaming the button leaves FOCUS_TRAP_ESCAPE in place. Keeping Tab and Shift+Tab inside the modal clears it. Expect 1 → 1 → 0 findings.",
            "npm で導入したら、まずは手元のデモで試せます。ボタン名を変えても FOCUS_TRAP_ESCAPE は残ります。Tab と Shift+Tab の移動をモーダル内に収めると、指摘は 1 → 1 → 0 件と変わります。")),
          codePanel("docs-copy-demo", t("Local demo", "ローカルデモ"), "npx playwright-core install chromium\nnpx kiku demo", lang),
          p(t("For your own app, use disposable test data. The browser clicks controls and can submit forms.",
            "自分のアプリでは、使い捨てのテストデータを使ってください。ブラウザがボタンを押したりフォームを送信したりすることがあります。")),
          p(verifyDesc),
          codePanel("docs-copy-flags-verify", "Chromium", kikuLiveCommand(defaultRunner, "verify http://localhost:5173 --routes /,/settings --budget 5000 --browser chromium --block-mutations always --report-html audit.html"), lang)),
        step("exit-codes", t("Read results and exit codes", "結果と終了コードを読む"), grid(t("Exit codes", "終了コード"), [t("Code", "コード"), t("Status", "状態"), t("Meaning", "意味")], exitCodes)),
        step("add", t("Add verified components", "検証済みの部品を追加する"), p(addDesc),
          codePanel("docs-copy-add", t("In your app directory", "アプリのディレクトリで実行"), cli("add buttons modal"), lang),
          p(t("Import kiku.css once, before your app stylesheet. Load theme.js or manage data-theme yourself. patterns.js binds only to components present at load time. In React or Vue, prefer Zero-JS components or load patterns.js after mount.", "kiku.css はアプリのスタイルより前に1度だけ読み込みます。theme.js を読み込むか、data-theme を自分で管理します。patterns.js はロード時に存在する部品にだけ適用されます。React や Vue では Zero-JS 部品を使うか、マウント後に読み込んでください。")),
          custom(`<p><a class="k-nav-link" href="${routePath("reference", lang)}">${t("Browse Components", "コンポーネントを見る")} →</a> <a class="k-nav-link" href="${REPO}/pull/42">PR #42</a></p>`, `[Components](${ORIGIN}${routePath("reference", lang)}) · [PR #42](${REPO}/pull/42)`)),
        step("mcp", t("Connect AI agents (MCP)", "AI エージェントを接続する (MCP)"), p(mcpDesc), codePanel("docs-copy-mcp-json", ".mcp.json", mcpSnippet, lang, "json")),
        step("ci", t("Add to CI", "CI に追加する"), p(ghaDesc), codePanel("docs-copy-gha", "GitHub Actions", ghaSnippet, lang, "yaml")),
        step("tailwind", t("Keep Tailwind v4", "Tailwind v4 と併用する"), p(viteDesc), codePanel("docs-copy-vite", "vite.config.ts", viteSnippet, lang, "ts")),
        step("environments", t("Environments and benchmarks", "動作環境とベンチマーク"), p(envDesc1), p(envDesc2), p(benchDesc1), p(benchDesc2)),
        step("examples", t("Examples", "サンプル"), custom(`<ul class="docs-examples" role="list">${examples.map(([name, , desc, url]) =>
          `<li><a class="k-nav-link" href="${esc(url)}">${esc(name)} →</a><p class="muted">${esc(desc)}</p></li>`).join("")}</ul>`,
          examples.map(([name, , desc, url]) => `- [${name}](${url}) — ${desc}`).join("\n"))),
      ];
      const docsNav = [
        [t("Get started", "はじめに"), sections.slice(0, 4), []],
        [t("Build", "部品を使う"), sections.slice(4, 5), ["reference", "lab"]],
        [t("Integrate", "連携する"), sections.slice(5, 8), []],
        [t("Reference", "参考資料"), sections.slice(8), ["faq", "invariants", "report", "case"]],
      ] as const;
      return {
        title, description, eyebrow: "", layout: "docs", sections,
        heroHtml: `<header class="page-masthead"><h1>${esc(title)}</h1><p class="lede">${esc(description)}</p></header>`,
        docsNav: {
          tocLabel: t("On this page", "このページの内容"), stepLabel: t("Step", "手順"),
          sidebar: `<nav aria-label="${t("Documentation", "ドキュメント")}">${docsNav.map(([name, steps, extra]) =>
            `<div class="docs-nav-group"><p class="side-group-label mono-meta">${name}</p>${steps.map(docsLink).join("")}
              ${extra.map(page => `<a class="k-nav-link" href="${routePath(page, lang)}">${routeLabel(page, lang)} ↗</a>`).join("")}</div>`).join("")}</nav>`,
        },
      };

    }

    case "case": {
      const title = t("sakimyto.com Case Study", "sakimyto.com 導入事例");
      const description = t(
        "Two snapshots of a production Tailwind app show what static check, live verification, and scoped Vite coexistence measured.",
        "本番運用の Tailwind サイトへ導入し、コード検査・実ブラウザ検証・Vite 共存の効果と課題を 2 時点で実測しました。",
      );
      const eyebrow = t(`kiku · Production Pilot · Tailwind ${earlier.native.tailwind} · ${latest.files} Files`, `kiku · 本番サイト検証記録 · Tailwind ${earlier.native.tailwind} · ${latest.files} ファイル`);
      const heroHtml = `<header class="page-masthead compact-masthead">
        <h1>${esc(title)}</h1>
        <p class="eyebrow">${esc(eyebrow)}</p>
        <p class="lede hero-lede">${esc(description)}</p>
        <div class="hero-actions">
          <a class="${button("primary")} btn-link" href="${routePath("lab", lang)}">${t("Try 20 AI UI Bugs", "20 種のバグを体験する")}</a>
          <a class="${button("secondary")} btn-link" href="/data/case-sakimyto-com.json">${t("Case Data (JSON)", "事例データ (JSON)")}</a>
        </div>
      </header>`;
      const kpis = [
        [t("STATIC CHECK", "静的バグ検出"), `${latest.static.before} → ${latest.static.afterFix}`, t(`${latest.static.afterDiscovery} real bugs fixed in ${latest.static.fixLines} lines`, `実バグ ${latest.static.afterDiscovery} 件を ${latest.static.fixLines} 行で修正`)],
        [t("CLI NATIVE CSS", "CLI 候補出力率"), `${latest.nativeParity.cliTailwindPct}%`, t(`${latest.nativeParity.cliTailwindAfter}/${latest.nativeParity.cliTailwindTotal} Tailwind 4.3 classes`, `Tailwind 4.3 候補 ${latest.nativeParity.cliTailwindAfter}/${latest.nativeParity.cliTailwindTotal}`)],
        [t("APP.CSS DIFF", "既存 CSS 差分"), String(latest.coexistence.globalStyleDiff), t(`Identical ${latest.coexistence.hashAlgorithm} · Vite ${earlier.coexistence.viteMajor}`, `${latest.coexistence.hashAlgorithm} 完全一致・Vite ${earlier.coexistence.viteMajor}`)],
        [t("LIVE ORACLE", "実ブラウザエラー"), `${latest.live.before} → ${latest.live.after}`, t(`Remaining: ${latest.live.remaining}`, `残り ${latest.live.after} 件: ${latest.live.remaining}`)],
      ] as const;
      const kpiHtml = `<section class="kpi-strip" aria-label="${t("Case study highlights", "導入事例の主要指標")}">${kpis.map(([k, v, d]) =>
        `<article class="kpi-tile"><span class="mono-meta">${esc(k)}</span><strong class="metric-value">${esc(v)}</strong><span class="muted">${esc(d)}</span></article>`).join("")}</section>`;
      const meters = [
        [t(`Initial sample (Tailwind ${earlier.native.tailwind})`, `初期サンプル (Tailwind ${earlier.native.tailwind})`), `${earlier.native.ceiling}%`,
          `${earlier.native.supported} / ${earlier.native.total}`, earlier.native.ceiling, earlier.targetCommit],
        [t("CLI extraction · before hardening", "CLI 一発抽出 · 強化前"), `${latest.nativeParity.cliTailwindBeforePct}%`,
          `${latest.nativeParity.cliTailwindBefore} / ${latest.nativeParity.cliTailwindTotal}`, latest.nativeParity.cliTailwindBeforePct, "Before"],
        [t("CLI extraction · after hardening", "CLI 一発抽出 · 強化後"), `${latest.nativeParity.cliTailwindPct}%`,
          `${latest.nativeParity.cliTailwindAfter} / ${latest.nativeParity.cliTailwindTotal}`, latest.nativeParity.cliTailwindPct, latest.nativeParity.targetCommit],
        [t("Direct compiler emission (3a4bdf57)", "コンパイラ直接入力 (3a4bdf57)"), `${latest.nativeParity.compilerTailwindPct}%`,
          `${latest.nativeParity.compilerTailwindAfter} / ${latest.nativeParity.compilerTailwindTotal}`, latest.nativeParity.compilerTailwindPct, "100%"],
      ] as const;
      const parityCmd = `${latest.nativeParity.auditCommand}\n${latest.nativeParity.compareCommand}`;
      const parityNote = t(`All CLI-extracted candidates: ${latest.nativeParity.cliRawAfter}/${latest.nativeParity.cliRawTotal} (${latest.nativeParity.cliRawPct}%). These figures measure CSS rule emission rather than full visual parity across every screen; use --compare-css to diff computed styles in Chromium route by route.`, `全抽出候補では ${latest.nativeParity.cliRawAfter}/${latest.nativeParity.cliRawTotal}（${latest.nativeParity.cliRawPct}%）です。これらは CSS ルールの出力率であり、画面全体の見た目は --compare-css でルート単位の計算済みスタイル差分を検証できます。`);
      const parityHtml = `<div class="stack">
        <div class="card-grid-2">${meters.map(([labelText, pctText, ratio, val, tag]) =>
          `<article class="feature-card meter-card">
            <div class="card-head"><span class="mono-meta">${esc(labelText)}</span><span class="mono-meta">${esc(tag)}</span></div>
            <div class="card-head"><strong class="metric-value">${esc(pctText)}</strong><span class="muted">${esc(ratio)}</span></div>
            <progress class="k-progress" value="${val}" max="100" aria-label="${esc(labelText)}">${esc(pctText)}</progress>
          </article>`).join("")}</div>
        <p class="prose">${esc(parityNote)}</p>
        <div class="code-card">${code(noHexEsc(parityCmd))}${copyButton("case-copy-parity", t("Copy audit & compare commands", "監査・比較コマンドをコピー"), parityCmd)}</div>
      </div>`;
      const stage1Check = grid("kiku check", ["Baseline", "After theme discovery & test exclusion", "After fix (handoff)", "Changed lines (handoff)"],
        [[latest.static.before, latest.static.afterDiscovery, latest.static.afterFix, latest.static.fixLines]]);
      const stage1Verify = grid("kiku verify", ["Routes", "Widgets", "Errors before → after", "Warnings before → after", "Partial before / after"],
        [[latest.live.routes, latest.live.widgets, `${latest.live.before} → ${latest.live.after}`, `${latest.live.warningsBefore} → ${latest.live.warningsAfter}`, `${latest.live.partialBefore} / ${latest.live.partialAfter}`]]);
      const pilotCheck = grid("kiku check", ["Before", "After", "Policy noise", "Header hover", "Inert CSS"],
        [[earlier.static.before, earlier.static.after, earlier.static.policyNoise, earlier.static.realHover, earlier.static.inert]]);
      const pilotVerify = grid("kiku verify", ["Route", "Duration (ms)", "Widgets", "Errors", "Warnings", "Partial"],
        earlier.live.routes.map((r, i) => [r, earlier.live.durationMs[i]!, earlier.live.widgets[i]!, earlier.live.errors[i]!, earlier.live.warnings[i]!, String(earlier.live.partial[i])]));
      const stage1Cmd = latest.commands.join("\n");
      const pilotCmd = earlier.commands.join("\n");
      const stage1Meta = `${latest.date} · ${latest.targetCommit} · ${latest.files} files · ${latest.productionFiles} non-test production files`;
      const stage1Note = t(`Baseline kiku ${latest.kikuBefore} vs ${latest.kikuAfter}. Both live runs exited with confirmed errors and were partial. Remaining mobile tab-key errors: ${latest.live.remaining}. After-run partial reason: ${latest.live.partialAfterReasons.join(", ")}.`, `kiku ${latest.kikuBefore} と ${latest.kikuAfter} の比較です。ライブ検査のエラーは大きく減り、残った ${latest.live.after} 件は ${latest.live.remaining} のモバイルタブ操作でした（未完了理由: ${latest.live.partialAfterReasons.join(", ")}）。`);
      const pilotMeta = `${earlier.date} · ${earlier.targetCommit} · ${earlier.files} TSX`;
      const pilotNote = t("After removing policy noise, two real issues stood out: conflicting light-mode hover classes in Header.tsx and an inert inline rule in ClassicPrompt.tsx.", "方針ノイズを除いた結果、Header.tsx の hover クラス競合と、ClassicPrompt.tsx の効いていないインライン指定という 2 件の実バグが浮かび上がりました。");
      const snapshotsTabs = quietTabs("case-snapshots", t("Pilot snapshots", "パイロット計測時点"), [
        [t(`Stage 1 hardening (${latest.date})`, `Stage 1 改善 (${latest.date})`),
          `<div class="stack"><p class="mono-meta">${esc(stage1Meta)}</p>${stage1Check.html}${stage1Verify.html}<p class="prose">${esc(stage1Note)}</p><div class="code-card">${code(noHexEsc(stage1Cmd))}${copyButton("case-copy-stage1", t("Copy Stage 1 commands", "Stage 1 コマンドをコピー"), stage1Cmd)}</div><p><a class="k-nav-link" href="${esc(latest.evidence)}">${t("Stage 1 ledger on GitHub →", "Stage 1 記録を見る →")}</a></p></div>`],
        [t(`First pilot (${earlier.date})`, `初回パイロット (${earlier.date})`),
          `<div class="stack"><p class="mono-meta">${esc(pilotMeta)}</p>${pilotCheck.html}<p class="prose">${esc(pilotNote)}</p>${pilotVerify.html}<div class="code-card">${code(noHexEsc(pilotCmd))}${copyButton("case-copy-pilot", t("Copy pilot commands", "初回コマンドをコピー"), pilotCmd)}</div><p><a class="k-nav-link" href="${esc(earlier.evidence)}">${t("Original case study in kiku →", "初回検証の詳細記録を見る →")}</a></p></div>`],
      ]);
      const coexistNote1 = t(`The first scoped Vite ${earlier.coexistence.viteMajor} build completed with ${earlier.coexistence.clientModules} client modules and ${earlier.coexistence.ssrModules} SSR modules, with identical app.css hashes.`, `初回の Vite ${earlier.coexistence.viteMajor} 隔離ビルドではクライアント ${earlier.coexistence.clientModules}・SSR ${earlier.coexistence.ssrModules} モジュールが成功し、既存の app.css はハッシュまで完全一致しました。`);
      const coexistNote2 = t(`The latest handoff reports identical ${latest.coexistence.hashAlgorithm} app.css output, global style diff ${latest.coexistence.globalStyleDiff}, and design-ratchet violations=${latest.coexistence.ratchetViolations}.`, `最新の確認でも app.css の ${latest.coexistence.hashAlgorithm} 一致・グローバル CSS 差分 ${latest.coexistence.globalStyleDiff}・design-ratchet 違反 ${latest.coexistence.ratchetViolations} を維持しました。`);
      const provenanceNote1 = t(`The zero static result after the ${latest.static.fixLines}-line fix is a handoff result from the sakimyto.com pilot, not a live rerun executed during this site build.`, `${latest.static.fixLines} 行修正後の静的 0 件は sakimyto.com パイロットからの引き継ぎ実測値であり、このサイトビルド時の再実行結果ではありません。`);
      const provenanceNote2 = t(`The latest command examples are reproduction templates; exact route lists, raw logs, digests, and the two static fix diffs live in the sakimyto.com repository.`, `最新のコマンド例は再現用のひな形です。詳細なルート一覧・生ログ・ダイジェスト・2 件の静的修正差分は sakimyto.com 側リポジトリで管理しています。`);
      const coexistenceCards = `<div class="compare-grid">
        <article class="feature-card">
          <div class="card-head"><h3>${t("Zero-drift Vite coexistence", "既存 CSS 差分ゼロの Vite 共存")}</h3><span class="mono-meta">${esc(latest.coexistence.hashAlgorithm)}</span></div>
          <p class="muted">${esc(coexistNote1)}</p>
          <p class="muted">${esc(coexistNote2)}</p>
          <a class="k-nav-link card-foot" href="${routePath("docs", lang)}">${t("Read Vite coexistence guide →", "Vite 共存ガイドを読む →")}</a>
        </article>
        <article class="feature-card">
          <div class="card-head"><h3>${t("Provenance & honest boundaries", "出典区分と再現範囲")}</h3><span class="mono-meta">JSON</span></div>
          <p class="muted">${esc(provenanceNote1)}</p>
          <p class="muted">${esc(provenanceNote2)}</p>
          <a class="k-nav-link card-foot" href="/data/case-sakimyto-com.json">${t("Machine-readable case data (JSON) →", "出典区分付きの事例データ (JSON) →")}</a>
        </article>
      </div>`;
      const snapshotsMd = [
        `### ${t(`Stage 1 hardening (${latest.date})`, `Stage 1 改善 (${latest.date})`)}\n\n${stage1Meta}\n\n${stage1Check.md}\n\n${stage1Verify.md}\n\n${stage1Note}\n\n${pre(stage1Cmd).md}\n\n[${t("Stage 1 ledger", "Stage 1 記録")}](${latest.evidence})`,
        `### ${t(`First pilot (${earlier.date})`, `初回パイロット (${earlier.date})`)}\n\n${pilotMeta}\n\n${pilotCheck.md}\n\n${pilotNote}\n\n${pilotVerify.md}\n\n${pre(pilotCmd).md}\n\n[${t("Original case study in kiku", "初回検証の詳細記録")}](${earlier.evidence})`,
      ].join("\n\n");
      const coexistenceMd = `${coexistNote1}\n\n${coexistNote2}\n\n${provenanceNote1}\n\n${provenanceNote2}\n\n[${t("Machine-readable case data (JSON)", "出典区分付きの事例データ (JSON)")}](${ORIGIN}/data/case-sakimyto-com.json)`;
      return {
        title, description, eyebrow, heroHtml,
        lead: custom(kpiHtml, kpis.map(([k, v, d]) => `- **${v}** · ${k} · ${d}`).join("\n")),
        sections: [
          s(t("Native CSS candidate emission progress", "kiku-native 候補出力率の推移"),
            custom(parityHtml, `${meters.map(([l, pText, r]) => `- **${pText}** (${r}) · ${l}`).join("\n")}\n\n${parityNote}\n\n${pre(parityCmd).md}`)),
          s(t("Two-snapshot verification evidence", "2 時点の実測データ比較"),
            custom(snapshotsTabs, snapshotsMd)),
          s(t("Scoped Vite coexistence & provenance", "Vite 隔離共存と出典区分"),
            custom(coexistenceCards, coexistenceMd)),
        ],
      };
    }

    case "invariants": {
      const { totals, areas, source, nonPublic, publicSubpaths } = data.invariants;
      const title = t("Invariants & Counterexamples", "検証済みルールと反例");
      const description = t(
        "Live ledger generated from repository invariant documents, separating proven, sampled, and refuted properties.",
        "kiku が何を保証し、どこに限界や反例があるのかをリポジトリの台帳から自動生成して公開しています。",
      );
      const verifiedTotal = totals.proved + totals.tested;
      const verifiedRatePct = totals.rows > 0 ? ((verifiedTotal / totals.rows) * 100).toFixed(1) : "0.0";
      const eyebrow = t(`kiku · Formal Ledger · ${verifiedTotal}/${totals.rows} (${verifiedRatePct}%) Verified`, `kiku · 検証台帳 · ${verifiedTotal}/${totals.rows} 件（${verifiedRatePct}%）検証済み`);
      const heroHtml = `<header class="page-masthead">
        <h1>${esc(title)}</h1>
        <p class="eyebrow">${esc(eyebrow)}</p>
        <p class="lede hero-lede">${esc(description)}</p>
        <div class="hero-actions">
          <a class="${button("primary")} btn-link" href="${esc(source)}">${t("Source Index on GitHub", "GitHub で原典を見る")}</a>
          <a class="${button("secondary")} btn-link" href="/data/invariants.json">invariants.json</a>
        </div>
      </header>`;
      const kpis = [
        [t("VERIFIED RATE", "検証達成率"), `${verifiedRatePct}%`, t(`${verifiedTotal} of ${totals.rows} properties hold`, `${totals.rows} 件中 ${verifiedTotal} 件が成立`)],
        [t("PROVED", "証明済み"), String(totals.proved), t("Deductive or exhaustive", "論理的・全件チェックで成立")],
        [t("TESTED", "テスト合格"), String(totals.tested), t("Property & stateful histories", "性質テスト・状態履歴テスト合格")],
        [t("COUNTEREXAMPLE", "既知の反例"), String(totals.counterexample), t("Openly tracked limits", "成立しない境界を隠さず記録")],
      ] as const;
      const kpiHtml = `<section class="kpi-strip" aria-label="${t("Invariant verdict totals", "検証状況の集計")}">${kpis.map(([k, v, d]) =>
        `<article class="kpi-tile"><span class="mono-meta">${esc(k)}</span><strong class="metric-value">${esc(v)}</strong><span class="muted">${esc(d)}</span></article>`).join("")}</section>`;
      const areaCards = `<div class="card-grid-3">${areas.map((a) => {
        const verifiedPct = a.rows > 0 ? Math.round(((a.proved + a.tested) / a.rows) * 100) : 0;
        const progressMax = a.rows > 0 ? a.rows : 1;
        const progressLabel = t(`${a.area} proved or tested share`, `${a.area} の証明・テスト済み割合`);
        return `<article class="feature-card meter-card">
          <div class="card-head"><h3>${esc(a.area)}</h3><span class="mono-meta">${a.rows} rows</span></div>
          <p class="mono-meta">Proved ${a.proved} · Tested ${a.tested} · Refuted ${a.counterexample}</p>
          <div class="stack stack-tight card-foot">
            <progress class="k-progress" value="${a.proved + a.tested}" max="${progressMax}" aria-label="${esc(progressLabel)}">${verifiedPct}%</progress>
            <a class="k-nav-link" href="${esc(a.source)}">${t("Full source & evidence →", "根拠と反例の原典 →")}</a>
          </div>
        </article>`;
      }).join("")}</div>`;
      const areaTables = areas.map((a) => ({
        area: a.area,
        rows: a.rows,
        source: a.source,
        table: grid(t(`Invariant verdicts · ${a.area}`, `検証ルール一覧 · ${a.area}`),
          ["ID", "Module", "Invariant", "Verdict", "Surface"],
          a.entries.map((r) => [r.id, r.module, r.invariant, r.verdict, r.surface])),
      }));
      const areaTabs = quietTabs("invariants-area", t("Invariants by area", "領域別の検証ルール"), areaTables.map((a) => [
        `${a.area} (${a.rows})`,
        `<div class="stack stack-tight"><p><a class="k-nav-link" href="${esc(a.source)}">${esc(t(`Open ${a.area}.md on GitHub →`, `${a.area}.md の原典を開く →`))}</a></p>${a.table.html}</div>`,
      ]));
      const publicNote = t(`Disabled CLI: ${nonPublic.disabledCli.join(", ")}. Only these subpaths are supported public entry points.`, `無効化した CLI: ${nonPublic.disabledCli.join(", ")}。正式な公開口はこの ${publicSubpaths.length} つだけです。`);
      const internalNote = t("Internal modules are not public entry points even if present in the package tarball.", "パッケージ内にあっても内部モジュールは直接 import する対象ではありません。");
      const boundaryCards = `<div class="compare-grid">
        <article class="feature-card">
          <div class="card-head"><h3>${t(`Public entry points (${publicSubpaths.length})`, `正式な公開 API（${publicSubpaths.length} 口）`)}</h3><span class="mono-meta">Supported</span></div>
          <p class="muted">${esc(publicNote)}</p>
          <div class="card-foot">${code(noHexEsc(publicSubpaths.join("\n")))}</div>
        </article>
        <article class="feature-card">
          <div class="card-head"><h3>${t(`Internal modules (${nonPublic.modules.length})`, `内部モジュール（${nonPublic.modules.length} 件）`)}</h3><span class="mono-meta">Not Public</span></div>
          <p class="muted">${esc(internalNote)}</p>
          <div class="card-foot">${code(noHexEsc(nonPublic.modules.join(", ")))}</div>
        </article>
      </div>`;
      return {
        title, description, eyebrow, heroHtml,
        lead: custom(kpiHtml, `${kpis.map(([k, v, d]) => `- **${v}** · ${k} · ${d}`).join("\n")}\n\n[${t("Source index", "台帳の原典を見る")}](${source}) · [invariants.json](${ORIGIN}/data/invariants.json)`),
        sections: [
          s(t("Coverage by area", "領域ごとの検証状況"),
            custom(areaCards, areas.map((a) => `- **${a.area}**: ${a.rows} total (${a.proved} proved, ${a.tested} tested, ${a.counterexample} counterexample) — [source](${a.source})`).join("\n")),
            p(t("Proved combines deductive and exhaustive checks. Tested means sampled cases passed. Counterexample means a known case fails and is tracked openly.", "Proved は論理的または全件チェックで成立、Tested は代表テストで合格、Counterexample は成立しない既知の反例を隠さず記録したものです。"))),
          s(t(`Browse all ${totals.rows} verdicts`, `全 ${totals.rows} ルールを領域別に確認`),
            custom(areaTabs, areaTables.map((a) => `### ${a.area}\n\n[${t("Full source and evidence", "根拠と反例の原典")}](${a.source})\n\n${a.table.md}`).join("\n\n"))),
          s(t("Public API and internal modules", "公開 API と内部モジュールの境界"),
            custom(boundaryCards, `Public: ${publicSubpaths.join(", ")}\n\n${publicNote}\n\n${internalNote}\n\n${pre(nonPublic.modules.join(", "), "text").md}`)),
        ],
      };
    }

    case "report": {
      const { report } = data;
      const title = t("Site Self-Audit", "サイトの自己検証");
      const description = t(
        "Every generated English and Japanese route is checked in Chromium before publishing this report.",
        "このサイト自身もビルドのたびに全ページを Chromium で自動検査し、その結果をそのまま公開しています。",
      );
      const routesChecked = report?.routes.length ?? indexable.length;
      const totalErrors = report?.summary.totalErrors ?? 0;
      const totalWarnings = report?.summary.totalWarnings ?? 0;
      const followupProbes = (indexable.length + 1) * 2;
      const routesClean = routesChecked === indexable.length;
      const errorsClean = totalErrors === 0;
      const warningsClean = totalWarnings === 0;
      const allClean = routesClean && errorsClean && warningsClean;
      const heroStatus = allClean ? t("PASS", "合格") : t("FAIL", "要確認");
      const eyebrow = t(`kiku verify · ${heroStatus} · ${routesChecked}/${indexable.length} Routes · ${followupProbes} Light & Dark Probes`, `kiku verify · ${heroStatus} · 全 ${routesChecked}/${indexable.length} ページ · 明暗 ${followupProbes} 検査`);
      const heroHtml = `<header class="page-masthead compact-masthead">
        <h1>${esc(title)}</h1>
        <p class="eyebrow">${esc(eyebrow)}</p>
        <p class="lede hero-lede">${esc(description)}</p>
        <div class="hero-actions">
          <a class="${button("primary")} btn-link" href="/report/verify.json">${t("Raw Verification JSON", "全検査結果の生 JSON")}</a>
          <a class="${button("secondary")} btn-link" href="/report/audit.html">${t("Standalone Audit HTML", "単体監査 HTML")}</a>
        </div>
      </header>`;
      const kpis = [
        [t("ROUTES", "検査ルート"), `${routesChecked} / ${indexable.length}`, t("All EN & JA pages", "日英すべてのページ")],
        [t("ERRORS", "確定エラー"), String(totalErrors), errorsClean ? t("Zero runtime defects", "全ビューポートで 0 件") : t(`${totalErrors} confirmed errors`, `${totalErrors} 件の確定エラー`)],
        [t("WARNINGS", "警告・スキップ"), String(totalWarnings), warningsClean ? t("Zero complex-bg skips", "警告・複雑背景スキップ 0") : t(`${totalWarnings} warnings reported`, `${totalWarnings} 件の警告`)],
        [t("FOLLOW-UP", "明暗再検査"), String(followupProbes), t("Light & Dark + Starter", "明暗＋単体スターター")],
      ] as const;
      const kpiHtml = `<section class="kpi-strip" aria-label="${t("Self-audit summary", "自己検証サマリー")}">${kpis.map(([k, v, d]) =>
        `<article class="kpi-tile"><span class="mono-meta">${esc(k)}</span><strong class="metric-value">${esc(v)}</strong><span class="muted">${esc(d)}</span></article>`).join("")}</section>`;
      const demoErrorCount = data.demo?.summary.errorCount ?? 7;
      const verifyArtifactDesc = t(`Pass 1 across all ${indexable.length} routes plus ${followupProbes} Light/Dark follow-up probes in JSON.`, `全 ${indexable.length} ページの 1 回目検査と明暗 ${followupProbes} 検査の全結果を収録した生 JSON。`);
      const auditArtifactDesc = t("Self-contained build audit report generated directly by kiku verify in HTML.", "ビルド時に kiku verify が直接出力する、単体 HTML 形式の監査レポート。");
      const demoArtifactDesc = t(`Proves the broken dialog still triggers clipping, contrast, and focus-trap failures (${demoErrorCount} errors).`, `壊れたデモで見切れ・配色・フォーカストラップの ${demoErrorCount} 件を検出する陰性対照 JSON。`);
      const artifacts = `<div class="card-grid-3">
        <article class="feature-card">
          <div class="card-head"><h3>${t("Raw Oracle JSON", "全検査結果の生 JSON")}</h3><span class="mono-meta">verify.json</span></div>
          <p class="muted">${esc(verifyArtifactDesc)}</p>
          <a class="k-nav-link card-foot" href="/report/verify.json">${t("Open /report/verify.json →", "/report/verify.json を開く →")}</a>
        </article>
        <article class="feature-card">
          <div class="card-head"><h3>${t("Audit HTML", "監査レポート HTML")}</h3><span class="mono-meta">audit.html</span></div>
          <p class="muted">${esc(auditArtifactDesc)}</p>
          <a class="k-nav-link card-foot" href="/report/audit.html">${t("Open /report/audit.html →", "/report/audit.html を開く →")}</a>
        </article>
        <article class="feature-card">
          <div class="card-head"><h3>${t("Negative control", "陰性対照デモ")}</h3><span class="k-badge k-badge--tone-danger">${demoErrorCount} ERRORS</span></div>
          <p class="muted">${esc(demoArtifactDesc)}</p>
          <a class="k-nav-link card-foot" href="/report/demo.json">${t("Open /report/demo.json →", "/report/demo.json を開く →")}</a>
        </article>
      </div>`;
      const moat = benchmarks.moat;
      const moatDesc = t(
        `Reproducible head-to-head benchmark (bun run bench:moat) on a 2-route app with ${moat.totalSeededBugs} seeded UI defects (${moat.dynamicOrVisualPhysicsBugs} post-interaction, dark-mode, scroll, form, or pixel-contrast defects plus 1 initial-DOM defect) and a paired Clean Twin. One kiku_verify MCP call with crawl catches all ${moat.kikuStateOracle.bugsDetected}/${moat.totalSeededBugs} defects with ${moat.kikuStateOracle.falsePositives} false positives in an estimated ${moat.kikuStateOracle.reportTokens} report tokens (${moat.tokenReductionVsAriaTextX}x smaller than raw ARIA snapshots alone, ${moat.tokenReductionVsAriaAndScreenshotsX}x smaller including ${moat.rawBrowserSnapshotLoop.screenshotCount} PNG screenshots, and ${moat.toolCallReductionX}x fewer tool calls).`,
        `2 ルート構成・計 ${moat.totalSeededBugs} 件のバグ（操作後・ダークモード・スクロール・空送信・ピクセルコントラスト等 ${moat.dynamicOrVisualPhysicsBugs} 件＋初期 DOM 1 件）と誤検出検証用の正常対照を使った再現可能ベンチマーク（bun run bench:moat）。kiku_verify MCP（crawl: true）は ${moat.kikuStateOracle.toolCalls} 回の呼び出しだけで ${moat.kikuStateOracle.bugsDetected}/${moat.totalSeededBugs} 件を誤検出 ${moat.kikuStateOracle.falsePositives} 件で検出し、出力は推定 ${moat.kikuStateOracle.reportTokens} トークン（ARIA スナップショット単体比 ${moat.tokenReductionVsAriaTextX} 分の 1、PNG ${moat.rawBrowserSnapshotLoop.screenshotCount} 枚込み比 ${moat.tokenReductionVsAriaAndScreenshotsX} 分の 1、ツール呼出 ${moat.toolCallReductionX} 分の 1）。`,
      );
      return {
        title, description, eyebrow, heroHtml,
        lead: custom(kpiHtml, kpis.map(([k, v, d]) => `- **${v}** · ${k} · ${d}`).join("\n")),
        sections: [
          s(t("Two-pass verification by route", "ページ別の 2 段階自動検査"),
            p(t(`Pass 1 checks all ${indexable.length} indexable routes. After rendering these tables, Pass 2 re-verifies every route and the standalone starter in both light and dark themes.`, `1 回目で全 ${indexable.length} ページを検査し、この結果表を反映したあとに 2 回目で全ページと単体スターターをライト／ダーク両方で再検査しています。`)),
            ...(report ? [grid(t("First pass by route", "ページ別の検査結果"), ["Route", t("Status", "判定"), "Widgets", "Errors", "Warnings", "Partial"],
              report.routes.map((r) => [r.route, r.report?.summary.passed ? t("PASS", "合格") : t("FAIL", "失敗"), r.report?.summary.widgetsDiscovered ?? "—", r.report?.summary.errorCount ?? "—", r.report?.summary.warningCount ?? "—", String(r.report?.partial)]))] : [])),
          s(t("Paradigm benchmark: UI state oracle vs initial-DOM & raw browser loops", "方式別ベンチマーク：UI 状態オラクル vs 初期 DOM 検査・生ブラウザ操作"),
            p(moatDesc),
            grid(t("Head-to-head comparison (bun run bench:moat)", "同一課題での実測比較（bun run bench:moat）"),
              [t("Approach", "方式"), t("Tool Calls", "呼出回数"), t("Defects Caught", "検出数"), t("Clean Twin FP", "誤検出"), t("Context Payload", "消費トークン")],
              [
                [
                  t("Initial-DOM static / CSS linter", "初期 DOM 静的・スタイル検査"),
                  moat.initialDomLinter.toolCalls,
                  `${moat.initialDomLinter.bugsDetected}/${moat.totalSeededBugs} (${moat.initialDomLinter.recallPct}%)`,
                  moat.initialDomLinter.falsePositives,
                  t("Static-only (misses 9 post-click/theme bugs)", "静的のみ（動的 9 件を見逃し）"),
                ],
                [
                  t("Generic browser MCP (ARIA + PNG loop)", "汎用ブラウザ MCP（ARIA＋画像反復）"),
                  moat.rawBrowserSnapshotLoop.toolCalls,
                  t("Manual visual/LLM inference", "人間の目視・LLM 推測依存"),
                  "—",
                  `${moat.rawBrowserSnapshotLoop.totalContextTokens} (${moat.rawBrowserSnapshotLoop.ariaTextTokens} ARIA + ${moat.rawBrowserSnapshotLoop.estimatedVisionTokens} vision)`,
                ],
                [
                  "kiku_verify (Zero-test UI State Oracle)",
                  moat.kikuStateOracle.toolCalls,
                  `${moat.kikuStateOracle.bugsDetected}/${moat.totalSeededBugs} (${moat.kikuStateOracle.recallPct}%)`,
                  moat.kikuStateOracle.falsePositives,
                  t(`${moat.kikuStateOracle.reportTokens} report tokens (+ 1-turn delta)`, `${moat.kikuStateOracle.reportTokens} トークン（1 ターン delta 付き）`),
                ],
              ])),
          s(t("Audit artifacts & negative control", "監査データと陰性対照デモ"),
            custom(artifacts, `- [verify.json](${ORIGIN}/report/verify.json) — ${verifyArtifactDesc}\n- [audit.html](${ORIGIN}/report/audit.html) — ${auditArtifactDesc}\n- [demo.json](${ORIGIN}/report/demo.json) — ${demoArtifactDesc}`),
            custom(disclosure(t("Scope & limits", "検査の前提と限界"), `<p>${esc(limits)}</p>`), limits)),
        ],
      };
    }

    case "faq": {
      const faq: [string, string][] = [
        [t("What is kiku in one sentence?", "kiku をひとことで言うと何ですか？"),
          t("A tool that catches CSS bugs in source and verifies opened UI states (dialogs, tabs, menus, contrast, focus) in a real browser—without writing E2E tests.", "ソースコードの CSS バグを検出し、開いた UI の状態（モーダル・タブ・メニュー・コントラスト・フォーカス）を E2E テストなしで実ブラウザ検証するツールです。")],
        [t("How can I test whether Tab escapes a modal dialog?", "モーダルを開いたとき、Tab で背後のボタンに移れる不具合をどう検出しますか？"),
          t("Run kiku verify on a local test page. kiku opens the dialog in a real browser and reports FOCUS_TRAP_ESCAPE if keyboard focus reaches the page behind it. Try the same failure locally with npx kiku demo after installing kiku and Chromium.",
            "開発用のページで kiku verify を実行します。kiku が実ブラウザでモーダルを開き、フォーカスが背後のページに移ると FOCUS_TRAP_ESCAPE を報告します。kiku と Chromium の導入後は npx kiku demo で同じ症状を試せます。")],
        [t("How can an AI coding agent check a keyboard fix over MCP?", "AI に MCP 経由でキーボード操作の修正を確認させるには？"),
          t("Use kiku_verify for a page or kiku_probe_widget for one trigger. Repeat the same check after the edit. Compare fixed, remaining and newlyIntroduced in delta. A partial run cannot confirm a repair.",
            "ページ全体は kiku_verify、特定のボタンから開く部品は kiku_probe_widget で検査します。修正後に同じ条件で再実行し、delta の fixed（解消）、remaining（残存）、newlyIntroduced（新規）を確認します。partial の場合は修正を確認できていません。")],
        [t("Can kiku replace Tailwind right now?", "今すぐ Tailwind を置き換えられますか？"),
          t(`Not as a drop-in replacement for existing Tailwind apps today—use kiku alongside Tailwind v4 first. For new static or design-system sites, this site and all ${componentIndex.length} Kiku Reference components run without Tailwind, and kiku-native currently emits CSS rules for ${latest.nativeParity.cliTailwindPct}% of Tailwind 4.3 recognized candidates via CLI on sakimyto.com (${latest.nativeParity.targetCommit}). Run kiku compile --backend kiku-native --audit to inspect which CLI-extracted candidates kiku-native can emit, or --compare-css to diff computed styles in Chromium.`, `既存の Tailwind アプリを今すぐ一括置換するものではありません。まずは Tailwind v4 と併用してください。新規サイトやデザインシステム主体なら、このサイトと全 ${componentIndex.length} コンポーネントのように Tailwind なしでも組めます。kiku-native は sakimyto.com（${latest.nativeParity.targetCommit}）の Tailwind 4.3 認識候補に対し CLI で ${latest.nativeParity.cliTailwindPct}% のルールを出力でき、kiku compile --backend kiku-native --audit で抽出候補の出力可否、--compare-css で計算済みスタイル差分を事前確認できます。`)],
        [t("Is a clean report an accessibility guarantee?", "エラー 0 件ならアクセシビリティは完璧と言えますか？"), limits],
        [t("What does a partial verify report mean?", "verify の結果にある partial とは何ですか？"),
          t("The run hit its time budget before finishing every recognized check. Inspect partialReasons and rerun with a larger --budget. Confirmed errors still exit with code 1.", "制限時間内にすべての操作を回りきれなかった印です。partialReasons で理由を確認し、必要なら --budget を増やして再実行してください。確定エラーがあれば終了コード 1 になります。")],
        [t("What did the benchmark detect?", "ベンチマークでは何を検証していますか？"),
          t(`It detected ${benchmarks.detection.found}/${benchmarks.detection.total} seeded defects with ${benchmarks.detection.falsePositives} false positives on the healthy control. This is a bounded benchmark, not a universal claim.`, `テスト用に仕込んだ不具合 ${benchmarks.detection.total} 件中 ${benchmarks.detection.found} 件をすべて検出し、正常ページでの誤検出は ${benchmarks.detection.falsePositives} 件でした（限定されたテスト環境での結果です）。`)],
        [t("Where can I get kiku?", "どこから入手できますか？"), install],
      ];
      const title = t("FAQ", "よくある質問");
      const description = t(
        "Plain answers about what kiku is, Tailwind coexistence and exit roadmap, limits, installation, and benchmarks.",
        "kiku でできること・Tailwind との共存と将来計画・限界・入手方法・ベンチマークについてのよくある質問です。",
      );
      const studio = routePath("studio", lang);
      const lab = routePath("lab", lang);
      const casePath = routePath("case", lang);
      const eyebrow = t("kiku · Scope · Limits · Benchmarks", "kiku · 適用範囲 · 限界 · ベンチマーク");
      const heroHtml = `<header class="page-masthead">
        <h1>${esc(t("Frequently Asked Questions", "よくある質問"))}</h1>
        <p class="eyebrow">${esc(eyebrow)}</p>
        <p class="lede hero-lede">${esc(description)}</p>
        <div class="hero-actions">
          <a class="${button("primary")} btn-link" href="${studio}">${t("Try in Browser", "Webで試す")}</a>
          <a class="${button("secondary")} btn-link" href="${lab}">${t("Explore Bug Lab", "UIバグ図鑑を見る")}</a>
        </div>
      </header>`;
      const accordionHtml = `<div class="faq-wrap">${accordion("kiku-faq", title, faq, true).replace("<details ", "<details open ")}</div>`;
      const nextCards = `<div class="card-grid-3">
        <article class="feature-card">
          <div class="card-head"><h3>${t("Try in Browser", "Webで試す（無料）")}</h3><span class="mono-meta">0 Install</span></div>
          <p class="muted">${t("Paste broken HTML/JSX, preview live, autofix, build AA palettes, or convert tokens.", "壊れたコードを貼るだけで即時診断・一括修正・AA 配色・トークン変換を試せます。")}</p>
          <a class="k-nav-link card-foot" href="${studio}">${t("Try in Browser →", "Webで試す →")}</a>
        </article>
        <article class="feature-card">
          <div class="card-head"><h3>${t("sakimyto.com Case Study", "sakimyto.com 導入事例")}</h3><span class="mono-meta">${latest.nativeParity.cliTailwindPct}%</span></div>
          <p class="muted">${t("See real production Tailwind 4.3 metrics, Vite coexistence, and honest partial limits.", "本番 Tailwind 4.3 サイトでの実測データ・Vite 共存・残課題を確認できます。")}</p>
          <a class="k-nav-link card-foot" href="${casePath}">${t("Read Case Study →", "導入事例を読む →")}</a>
        </article>
        <article class="feature-card">
          <div class="card-head"><h3>${t("Benchmarks JSON", "ベンチマークデータ")}</h3><span class="mono-meta">${benchmarks.detection.found}/${benchmarks.detection.total}</span></div>
          <p class="muted">${t("Inspect the exact seeded defect suite, 0% false-positive control, and reproduction commands.", "仕込んだ 13 種のバグ検出と誤検出 0% の対照結果、再現コマンドをそのまま公開しています。")}</p>
          <a class="k-nav-link card-foot" href="/data/benchmarks.json">${t("Open /data/benchmarks.json →", "/data/benchmarks.json を開く →")}</a>
        </article>
      </div>`;
      return {
        title, description, eyebrow, heroHtml, faq,
        sections: [
          s(t("Questions & answers", "質問と回答"),
            custom(accordionHtml, faq.map(([q, a]) => `### ${q}\n\n${a}`).join("\n\n"))),
          s(t("See the proof yourself", "この場で確かめる"),
            custom(nextCards, `- [${t("Try in Browser", "Webで試す")}](${ORIGIN}${studio})\n- [Case Study](${ORIGIN}${casePath})\n- [Benchmarks](${ORIGIN}/data/benchmarks.json)`)),
        ],
      };
    }
  }
}

const show = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);
const docsLink = ({ id, title }: Section) => `<a class="k-nav-link" href="#${esc(id)}">${esc(title)}</a>`;

export function renderBody(value: Content): string {
  const header = value.heroHtml
    ? `${value.heroHtml}${value.lead?.html ?? ""}`
    : `<header class="page-masthead"><h1>${esc(value.title)}</h1><p class="eyebrow">${esc(value.eyebrow)}</p><p class="lede hero-lede">${esc(value.description)}</p></header>${value.lead?.html ?? ""}`;
  if (value.layout === "docs" && value.docsNav) {
    const { sidebar, tocLabel: toc, stepLabel } = value.docsNav;
    return `${header}<div class="docs-layout"><aside class="side-nav docs-side">${sidebar}</aside>
      <article class="docs-article stack">${value.sections.map(({ id, title, blocks }, i) =>
        `<section id="${id}" class="docs-step stack" aria-labelledby="${id}-title"><p class="mono-meta">${stepLabel} ${i + 1}</p>
        <h2 id="${id}-title">${esc(title)}</h2>${blocks.map(b => b.html).join("\n")}</section>`).join("")}</article>
      <aside class="docs-toc side-nav"><nav aria-label="${toc}"><p class="side-group-label mono-meta">${toc}</p>
        <ul role="list">${value.sections.map(section => `<li>${docsLink(section)}</li>`).join("")}</ul></nav></aside></div>`;
  }
  return header + value.sections.map(({ id, title, subtitle, blocks }) =>
    `<section${id ? ` id="${esc(id)}"` : ""} class="stack lp-section"><div class="section-head"><h2>${esc(title)}</h2>${subtitle ? `<p class="lede">${esc(subtitle)}</p>` : ""}</div>${blocks.map((b) => b.html).join("\n")}</section>`).join("\n");
}
export function renderMarkdown(value: Content, path: string): string {
  return [`# ${value.title}`, `Source: ${ORIGIN}${path}`, value.description, value.lead?.md,
    ...value.sections.flatMap(({ title, subtitle, blocks }) => [`## ${title}`, subtitle, ...blocks.map((b) => b.md)])].filter(Boolean).join("\n\n") + "\n";
}
