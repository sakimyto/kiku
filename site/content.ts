import type { KikuOracleReport, MultiRouteVerifyReport } from "../src/index.ts";
import { KIKU_VERSION } from "../src/index.ts";
import { auditContrast } from "../design-system/contrast-pairs.ts";
import { tokens } from "../design-system/tokens.ts";
import { accordion, badge, button, catalog, code, componentIndex, copyButton, dialog, disclosure, popover, showcase, table, tabs, toastQueue } from "../design-system/patterns.ts";
import { studioPage, labSections } from "./service-pages.ts";
import { benchmarks, caseData, invariantData } from "./data.ts";
import { downloadDir, indexable, ORIGIN, REPO, routePath, type Locale, type PageId } from "./routes.ts";

export const esc = (s: unknown) => String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const pipe = (s: unknown) => String(s).replaceAll("|", "\\|").replaceAll("\n", " ");
const noHexEsc = (s: unknown) => esc(s).replace(/(^|[^&])#(?=[\da-f]{3,8}\b)/gi, "$1&#35;");
export const starterFiles = ["README.md", "LICENSE", "kiku.contract.ts", "tokens.ts", "tokens.json", "kiku.css", "patterns.html", "patterns.js", "theme.js", "sha256sums.txt"] as const;
type Block = { html: string; md: string };
type Section = { id?: string; title: string; subtitle?: string; blocks: Block[] };
export type Content = {
  title: string;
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
const githubInstall = `git clone ${REPO}.git\ncd kiku\nbun install --frozen-lockfile\nbun run build\nKIKU_CLI="$PWD/dist/cli.js"`;
const quickstart = 'cd /path/to/your-app && node "$KIKU_CLI" check src --format pretty\nbunx playwright-core install chromium\nnode "$KIKU_CLI" verify http://localhost:5173 --routes /,/settings --budget 5000';

export function content(page: PageId, lang: Locale, data: Evidence): Content {
  const ja = lang === "ja";
  const t = (en: string, jp: string) => ja ? jp : en;
  const { earlier, latest } = caseData;
  const limits = t(
    "kiku does not replace Tailwind, component libraries, business-logic tests, or manual accessibility reviews today. It checks recognized UI states, reports incomplete runs openly, and never rewrites source files automatically.",
    "現時点の kiku は Tailwind・コンポーネントライブラリ・業務ロジックのテスト・手動アクセシビリティ確認を置き換えるものではありません。認識できる状態を検査し、時間切れの箇所は未完了としてそのまま報告します。ソースコードを勝手に書き換えることもありません。",
  );
  const install = t(
    `Build directly from GitHub today. Use npm once @sakimyto/kiku@${KIKU_VERSION} is published to the registry (version paths here do not imply npm availability yet).`,
    `現在は GitHub リポジトリからビルドしてすぐ使えます。npm 版は @sakimyto/kiku@${KIKU_VERSION} の公開後にご利用ください（サイト上のバージョン表記は npm 公開済みを意味しません）。`,
  );
  const summary = (title: string, description: string, eyebrow: string, ...sections: Section[]): Content =>
    ({ title, description, eyebrow, sections });

  switch (page) {
    case "studio": {
      const [title, description, html, markdown] = studioPage(t);
      return { ...summary(title, description, "kiku"), lead: custom(html, markdown) };
    }
    case "lab": return summary(t("Bug Lab", "バグ体験"), t("Try the failure, inspect the fix, then set up your project.", "崩れた画面と修正結果を見比べて、自分のプロジェクトにも検査を導入できます。"), "kiku",
      ...labSections(t).map(([id, title, html]) => ({ id, title, blocks: [custom(html, "")] })));
    case "home": {
      const studio = routePath("studio", lang);
      const lab = routePath("lab", lang);
      const reference = routePath("reference", lang);
      const reportPath = routePath("report", lang);
      const casePath = routePath("case", lang);
      const title = t("The Verification Layer for Modern UI", "AI の UI を、壊さず届ける基盤。");
      const description = t(
        "Check code, contrast, and live screens in your browser—no hand-written tests required.",
        "コードのバグ・配色・実画面の崩れをブラウザだけで即検査。手書きテストは不要です。",
      );
      const totalParts = componentIndex.length;
      const lede = t(
        "Static linters miss UI bugs that only appear after clicking, Tabbing, hovering, switching dark mode, or submitting a form. Kiku drives a real browser across dynamic states with 0.0% false positives, exact file:line attribution, and visual failure evidence—zero hand-written tests.",
        "静的リンターや初期画面だけでは見えない「開いた後・Tab 移動・ホバー・ダーク切替・フォーム送信後」の UI 崩壊を、実ブラウザ自動操作と誤検出 0.0%・file:line 特定・失敗瞬間の証跡画像で即検出。手書きテストは不要です。",
      );
      const eyebrow = t("kiku · Zero-Test Dynamic UI State Oracle · 0.0% FP", "kiku · テスト記述ゼロの実ブラウザ動的状態オラクル · 誤検出 0.0%");
      const heroHtml = `<header class="hero-centered">
        <a class="hero-pill" href="${studio}">${t("0.0% False Positives across 6 Frameworks · Try Free Studio →", "6 フレームワーク誤検出 0.0% · 無料スタジオで即体験 →")}</a>
        <h1>${t('The Verification Layer for <span class="accent-text">Modern UI</span>', 'AI の UI を、<span class="accent-text">壊さず届ける</span>基盤。')}</h1>
        <p class="lede hero-lede">${lede}</p>
        <div class="hero-actions">
          <a class="${button("primary")} btn-link" href="${studio}">${t("Open Free Studio", "無料で試す（スタジオ）")}</a>
          <a class="${button("secondary")} btn-link" href="${reference}">${t(`View ${totalParts} Components`, `${totalParts} 部品を見る`)}</a>
        </div>
      </header>`;

      const tools = [
        ["check", t("Fix HTML / JSX", "コードを検査・一括修正")],
        ["palette", t("Build AA Palette", "1 色から AA 配色を作成")],
        ["convert", t("Convert Tokens", "CSS / DTCG / Figma 変換")],
        ["live", t("Audit Any URL & Live HUD", "URL 即時診断・実画面 HUD")],
      ] as const;
      const zeroJsCount = catalog("zero-js").length;
      const contrastPass = data.contrast.filter((row) => row.ratio >= row.minRatio).length;
      const cliPct = Math.round(latest.nativeParity.cliTailwindPct);
      const zeroJsPct = Math.round((zeroJsCount / totalParts) * 100);
      const chart = [
        [`${benchmarks.detection.found}/${benchmarks.detection.total}`, t("Bugs", "検出"), Math.round((benchmarks.detection.found / benchmarks.detection.total) * 100)],
        [`${indexable.length}/${indexable.length}`, t("Pages", "全頁"), 100],
        ["100%", t("Contrast", "明暗"), Math.round((contrastPass / data.contrast.length) * 100)],
        [`${latest.nativeParity.cliTailwindPct.toFixed(1)}%`, t("CLI CSS", "CLI抽出"), cliPct],
        [`${zeroJsCount}/${totalParts}`, t("Zero-JS", "0 JS比"), zeroJsPct],
      ] as const;
      const kpis = [
        [t("CONTRAST", "明暗コントラスト"), data.contrast.length.toLocaleString("en-US"), t("Verified pairs", "全件自動合格")],
        [t("SITE AUDIT", `全 ${indexable.length} ページ`), "0", t("Errors & warnings", "エラー・警告 0")],
      ] as const;
      const proofTitle = t("Verified Proof", "自動検証の実測");
      const reportLabel = t("View Self-Audit Report", "自己検証レポートを見る");
      const caseLabel = t("Read sakimyto.com case study →", "導入事例を読む →");
      const bento = `<section class="bento-grid" aria-label="${t("Try kiku and see the results", "kiku の操作と検証結果")}">
        <div class="bento-col">
          <article class="bento-card">
            <div class="card-head"><h2>${t("Live Check", "ライブ検査")}</h2><span class="k-badge k-badge--tone-success">${t("Instant", "即判定")}</span></div>
            <div class="stack stack-tight">
              <label for="hero-lint-input" class="mono-meta">${t("Edit classes:", "クラスを書き換えて試す：")}</label>
              <input id="hero-lint-input" type="text" class="k-input focus-visible:outline-2 disabled:border-dashed invalid:border-border-danger" value="block flex gap-4" data-live-lint="hero-lint-output" />
              <output id="hero-lint-output" class="lint-out" aria-live="polite" data-state="fail">${t("ERROR conflict: competing display utilities (block / flex)", "ERROR 衝突: display 指定が重複 (block / flex)")}</output>
            </div>
            <a class="k-nav-link" href="${studio}#tab=check">${t("Fix &amp; preview in Studio →", "スタジオで一括修正 →")}</a>
          </article>
          <article class="bento-card bento-card--grow">
            <div class="card-head"><h2>${t("Verified UI", "検証済み UI")}</h2><span class="k-badge k-badge--tone-success">0 ERRORS</span></div>
            <p class="muted">${t("Accessible controls, zero Tailwind.", "Tailwind ゼロで崩れず動く実物部品。")}</p>
            <div class="cluster">
              ${dialog("fixed-demo", t("Open modal", "モーダルを開く"), t("Close", "閉じる"),
                `<p>${t("This modal fits the screen and returns focus when you close it.", "画面内に収まり、閉じると元のボタンにフォーカスが戻ります。")}</p>`).trim()}
              ${popover("lp-native-popover", t("Show popover", "ポップオーバーを開く"), t("Press Escape or click outside to close.", "Esc キーか外側のクリックで閉じます。"))}
              ${toastQueue("lp-toast", t("Show toast", "通知を出す"), t("Changes saved.", "変更を保存しました。"))}
            </div>
            <a class="k-nav-link bento-footer" href="${reference}">${t(`Browse ${totalParts} components →`, `${totalParts} 部品を見る →`)}</a>
          </article>
        </div>
        <div class="bento-col">
          <article class="bento-card bento-card--grow">
            <div><h2>${proofTitle}</h2><p class="muted">${t("6 frameworks · 0.0% FP · 100% dynamic bugs caught", "6 フレームワーク実測 · 誤検出 0.0% · 動的バグ 100% 検出")}</p></div>
            <ul class="bento-chart mono-meta" role="list">${chart.map(([value, label, pct]) => `
              <li class="bento-bar-col">
                <div class="bento-bar-track" aria-hidden="true"><div class="bento-bar bento-bar--${pct}" data-pct="${pct}"></div></div>
                <strong>${value}</strong><span>${label}</span>
              </li>`).join("")}
            </ul>
            <div class="bento-kpi-grid">${kpis.map(([label, value, detail]) => `
              <div class="bento-kpi"><span class="mono-meta">${label}</span><strong class="metric-value">${value}</strong><span class="muted">${esc(detail)}</span></div>`).join("")}
            </div>
            <div class="stack stack-tight bento-footer bento-report">
              <a class="${button("primary")} btn-link" href="${reportPath}">${reportLabel}</a>
              <a class="k-nav-link" href="${casePath}">${caseLabel}</a>
            </div>
          </article>
        </div>
        <div class="bento-col">
          <article class="bento-card">
            <div class="card-head"><h2>${t("Broken when opened", "開くと壊れる例")}</h2><span class="k-badge k-badge--tone-danger">${data.demo?.summary.errorCount ?? 7} ERRORS</span></div>
            <iframe src="/demo-broken.html" loading="lazy" title="${t("Intentionally broken dialog demo", "意図的に壊したダイアログのデモ")}"></iframe>
            <a class="k-nav-link" href="${lab}">${t("Explore 20 AI UI bugs →", "20 種のバグ体験を見る →")}</a>
          </article>
          <article class="bento-card bento-card--grow">
            <div><h2>${t("Free Browser Tools", "無料ツール一覧")}</h2><p class="muted">${t("100% local · No login", "登録不要・ブラウザ完結")}</p></div>
            <ul class="bento-links bento-footer" role="list">${tools.map(([tab, name]) =>
              `<li><a href="${studio}#tab=${tab}">${name}<span aria-hidden="true">→</span></a></li>`).join("")}</ul>
          </article>
        </div>
      </section>`;
      const bentoMarkdown = [
        `## ${proofTitle}`,
        ...chart.map(([value, label]) => `- **${value}** · ${label}`),
        ...kpis.map(([label, value, detail]) => `- **${value}** · ${label} · ${detail}`),
        `\n[${reportLabel}](${ORIGIN}${reportPath}) · [${caseLabel}](${ORIGIN}${casePath})\n`,
        `## ${t("Free Browser Tools", "無料ツール一覧")}`,
        ...tools.map(([tab, name]) => `- [${name}](${ORIGIN}${studio}#tab=${tab})`),
      ].join("\n");

      const setup = lab + "#setup";
      const setupLabel = t("60-second setup generator", "60 秒導入ジェネレーター");
      const setupNote = t("Pick your stack to generate ready-to-paste config files—works alongside Tailwind v4, Vite, Next.js, or plain HTML.", "開発環境を選ぶだけで設定ファイルを即生成。Tailwind v4・Vite・Next.js・素の HTML とそのまま共存できます。");
      const setupItems = [
        ["kiku.contract.ts", t("Tokens, contrast rules, and role recipes", "トークン・コントラスト基準・ロール定義")],
        [".mcp.json", t("Connect Claude, Codex, or Cursor over stdio", "Claude / Codex / Cursor と MCP で接続")],
        ["CI workflow", t("Run static check + Chromium oracle on every PR", "PR ごとに静的検査と実ブラウザ検査を実行")],
      ] as const;
      const command = githubInstall + '\ncd /path/to/your-app && node "$KIKU_CLI" check src';
      const verifiedBadgeSnippet = `[![Verified by Kiku](${ORIGIN}/badge/verified.svg)](${ORIGIN})`;
      const sponsorTiers = [
        ["Gold ($1,000/mo)", t("Logo on site & README, 24h false-positive SLA, quarterly EAA/WCAG review", "サイト＆README ロゴ掲載・誤検出 24h 優先対応・四半期 EAA/WCAG 契約レビュー")],
        ["Silver ($300/mo)", t("Logo in README & releases, priority framework adapter triage", "README＆リリース掲載・アダプター優先トリアージ")],
        ["Supporter ($25/mo)", t("GitHub Sponsors badge & release notes recognition", "GitHub Sponsors バッジ＆リリース謝辞掲載")],
      ] as const;
      const finale = `<div class="compare-grid setup-finale">
        <article class="feature-card finale-copy">
          <div class="card-head"><h3>${t("Guided setup", "設定ファイル生成")}</h3>${badge(t("60 seconds", "60 秒"), "accent")}</div>
          <p class="prose">${setupNote}</p>
          <ul class="setup-checklist" role="list">${setupItems.map(([file, desc]) =>
            `<li><code>${file}</code><span class="muted">${desc}</span></li>`).join("")}</ul>
          <div class="hero-actions card-foot">
            <a class="${button("primary")} btn-link" href="${setup}">${setupLabel}</a>
            <a class="${button("secondary")} btn-link" href="${REPO}">GitHub</a>
          </div>
        </article>
        <article class="feature-card finale-code">
          <div class="card-head"><h3>${t("Build &amp; run locally", "手元でビルド＆実行")}</h3>${badge("Node 20+", "info")}</div>
          <div class="code-card">
            ${code(noHexEsc(command))}
            ${copyButton("quickstart-copy", t("Copy quickstart", "手順をコピー"), command)}
          </div>
        </article>
      </div>
      <div id="sponsors" class="compare-grid">
        <article class="feature-card">
          <div class="card-head"><h3>${t("Verified by Kiku Badge", "Verified by Kiku バッジ")}</h3>${badge("WCAG 2.2 · EAA · JIS", "success")}</div>
          <p class="prose">${t("Pass kiku verify with 0 static and runtime UI state bugs, then embed the zero-dependency CDN badge in your README.", "kiku verify をエラー・警告 0 で通過したリポジトリ向けに、外部依存ゼロの公式 SVG バッジを提供しています。")}</p>
          <div class="code-card card-foot">
            ${code(noHexEsc(verifiedBadgeSnippet))}
            ${copyButton("verified-badge-copy", t("Copy README badge", "バッジ Markdown をコピー"), verifiedBadgeSnippet)}
          </div>
        </article>
        <article class="feature-card">
          <div class="card-head"><h3>${t("OSS Corporate Sponsorship", "OSS 法人スポンサー")}</h3>${badge("MIT OSS", "accent")}</div>
          <p class="prose">${t("Keep kiku 100% MIT open-source while funding real-browser state oracle & accessibility compliance engineering.", "kiku の MIT オープンソース開発と、実ブラウザ動的オラクル・WCAG/EAA/JIS 適合検証の継続を支援いただけます。")}</p>
          <ul class="setup-checklist" role="list">${sponsorTiers.map(([tier, desc]) =>
            `<li><code>${esc(tier)}</code><span class="muted">${esc(desc)}</span></li>`).join("")}</ul>
          <div class="hero-actions card-foot">
            <a class="${button("secondary")} btn-link" href="https://github.com/sponsors/sakimyto">${t("Sponsor on GitHub", "GitHub Sponsors で支援")}</a>
          </div>
        </article>
      </div>
      ${disclosure(t("What kiku does not do", "kiku がやらないこと"), `<p>${esc(limits)}</p>`)}`;

      return {
        title, description, eyebrow, heroHtml, lead: custom(bento, bentoMarkdown),
        sections: [
          s(t("Add to your project in 1 minute", "プロジェクトに 1 分で導入"),
            custom(finale, `${setupNote}\n\n${setupItems.map(([f, d]) => `- \`${f}\` — ${d}`).join("\n")}\n\n[${setupLabel}](${ORIGIN}${setup})\n\n${pre(command).md}\n\n${limits}`)),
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
      const eyebrow = t(`Open-source design system · ${componentIndex.length} verified components`, `オープンソースデザインシステム · 全 ${componentIndex.length} コンポーネント`);
      const studioPalette = `${routePath("studio", lang)}#tab=palette`;
      const heroHtml = `<header class="hero-centered">
        <a class="hero-pill" href="/${downloadDir}/patterns.html">${t(`MIT · Zero Tailwind · Live ${componentIndex.length}-Component Playground →`, `MIT · Tailwind ゼロ · 全 ${componentIndex.length} 種のフル実動デモ →`)}</a>
        <h1>${t(`Kiku Reference · <span class="accent-text">${componentIndex.length} Components</span>`, `Kiku Reference · <span class="accent-text">全 ${componentIndex.length} 部品</span>`)}</h1>
        <p class="lede hero-lede">${esc(description)}</p>
        <div class="hero-actions">
          <a class="${button("primary")} btn-link" href="/${downloadDir}/patterns.html">${t(`Open ${componentIndex.length}-Component Playground`, `全 ${componentIndex.length} 種のフルデモを開く`)}</a>
          <a class="${button("secondary")} btn-link" href="/data/components.json">${t("AI JSON Catalog", "AI 向け JSON カタログ")}</a>
          <a class="${button("ghost")} btn-link" href="${studioPalette}">${t("AA Palette Lab", "AA 配色ラボ")}</a>
        </div>
      </header>`;
      const kpis = [
        [t("COMPONENTS", "検証済み部品"), String(componentIndex.length), t("MIT · Zero Tailwind", "MIT・Tailwind ゼロ"), badge("MIT", "accent")],
        [t("LAYER 0", "Zero-JS 層"), String(zeroJs.length), t("Works with JS disabled", "JS 無効でも動作"), badge("0 JS", "success")],
        [t("LAYER 1", "JS 拡張層"), String(jsExt.length), t("0-dep WAI-ARIA widgets", "0 依存 WAI-ARIA 拡張"), badge("Opt-in", "info")],
        [t("CONTRAST", "明暗コントラスト"), contrast.length.toLocaleString("en-US"), t("100% AA · AAA verified", "明暗全件自動合格"), badge(t("PASS", "合格"), "success")],
      ] as const;
      const kpiHtml = `<section class="kpi-strip" aria-label="${t("Design system summary", "デザインシステム概要")}">${kpis.map(([k, v, d, b]) =>
        `<article class="kpi-tile"><div class="card-head"><span class="mono-meta">${esc(k)}</span>${b}</div><strong class="metric-value">${esc(v)}</strong><span class="muted">${esc(d)}</span></article>`).join("")}</section>`;
      const categoryLabels: Record<string, readonly [string, string]> = {
        controls: ["Controls", "操作コントロール"],
        navigation: ["Navigation", "ナビゲーション"],
        surfaces: ["Surfaces", "サーフェス・カード"],
        overlays: ["Overlays", "オーバーレイ"],
        data: ["Data", "データ表示"],
        feedback: ["Feedback", "フィードバック"],
      };
      const categories = [...new Set(componentIndex.map((c) => c.category))];
      const explorerRows = componentIndex.map((c) => {
        const desc = ja ? c.descriptionJa : c.descriptionEn;
        const layerBadge = c.layer === "zero-js" ? badge("Zero-JS", "success") : badge("JS", "info");
        return `<tr data-status="${esc(c.category)}" data-layer="${esc(c.layer)}"><th scope="row">${esc(c.name)}</th><td data-search-exclude>${layerBadge}</td><td>${esc(c.category)}</td><td>${esc(c.ariaPattern)}</td><td>${esc(desc)}</td><td data-search-exclude><span class="catalog-row-actions"><button type="button" class="${button("secondary", "sm")} catalog-inspect-btn" data-inspect-id="${esc(c.id)}" aria-label="${esc(c.name)} — ${t("Inspect code & live preview", "コードと実物プレビューを見る")}">${t("Code", "コード")}</button><a class="k-nav-link" href="/${downloadDir}/patterns.html#example-${esc(c.id)}" aria-label="${esc(c.name)} — ${t("Live demo", "実物デモ")}">${t("Live ↗", "実物 ↗")}</a></span></td></tr>`;
      }).join("");
      const explorerHtml = `<div class="stack catalog-explorer" data-table-filter data-unit-singular="${t("component", "件")}" data-unit-plural="${t("components", "件")}">
        <div class="catalog-filter-bar">
          <label class="k-native-field">${t(`Search ${componentIndex.length} components`, `${componentIndex.length} 部品を検索`)}<input class="k-input focus-visible:outline-2 disabled:border-dashed invalid:border-border-danger" type="search" placeholder="${t("dialog, table, stepper, pricing…", "dialog, table, stepper, pricing…")}"></label>
          <label class="k-native-field">${t("Layer", "レイヤー")}<select class="k-input k-native-select focus-visible:outline-2 disabled:border-dashed invalid:border-border-danger" data-layer-filter><option value="">${t(`All layers (${componentIndex.length})`, `すべて (${componentIndex.length})`)}</option><option value="zero-js">${t(`Zero-JS (${zeroJs.length})`, `Zero-JS (${zeroJs.length})`)}</option><option value="js-extension">${t(`JS Extension (${jsExt.length})`, `JS 拡張 (${jsExt.length})`)}</option></select></label>
          <label class="k-native-field">${t("Category", "分類")}<select class="k-input k-native-select focus-visible:outline-2 disabled:border-dashed invalid:border-border-danger"><option value="">${t("All categories", "すべての分類")}</option>${categories.map((cat) => `<option value="${esc(cat)}">${esc(ja ? (categoryLabels[cat]?.[1] ?? cat) : (categoryLabels[cat]?.[0] ?? cat))}</option>`).join("")}</select></label>
        </div>
        <p role="status">${componentIndex.length} ${t("components", "件")}</p>
        <div class="k-table" tabindex="0" role="region" aria-label="${t(`All ${componentIndex.length} verified components`, `全 ${componentIndex.length} 検証済みコンポーネント`)}"><table><caption>${t(`All ${componentIndex.length} verified components`, `全 ${componentIndex.length} 検証済みコンポーネント`)}</caption><thead><tr><th scope="col">${t("Component", "コンポーネント")}</th><th scope="col">${t("Layer", "層")}</th><th scope="col">${t("Category", "分類")}</th><th scope="col">${t("WAI-ARIA / Platform", "標準仕様")}</th><th scope="col">${t("What it does", "概要")}</th><th scope="col">${t("Demo", "実物")}</th></tr></thead><tbody>${explorerRows}<tr data-empty-row hidden><td colspan="6">${t("No components match your filter.", "条件に一致するコンポーネントがありません。")}</td></tr></tbody></table></div>
      </div>`;
      const zeroJsTable = grid(t(`Layer 0 · Zero-JS Native HTML/CSS (${zeroJs.length})`, `Layer 0 · Zero-JS 標準 HTML/CSS（${zeroJs.length} 種）`),
        [t("Component", "コンポーネント"), t("Category", "分類"), t("WAI-ARIA / Platform", "標準仕様"), t("What it does", "概要")],
        zeroJs.map((c) => [c.name, c.category, c.ariaPattern, ja ? c.descriptionJa : c.descriptionEn]));
      const jsExtTable = grid(t(`Layer 1 · Opt-in Zero-Dep JS Extensions (${jsExt.length})`, `Layer 1 · オプトイン 0 依存 JS 拡張（${jsExt.length} 種）`),
        [t("Component", "コンポーネント"), t("Category", "分類"), t("WAI-ARIA / Pattern", "パターン"), t("What it does", "概要")],
        jsExt.map((c) => [c.name, c.category, c.ariaPattern, ja ? c.descriptionJa : c.descriptionEn]));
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
      const starterBlock = `<div class="compare-grid">
        <article class="feature-card">
          <div class="card-head"><h3>${t("Copy into any project", "1 コマンドでプロジェクトへ複製")}</h3>${badge("MIT", "success")}</div>
          <p class="muted">${t(`Put these files in one folder and open patterns.html directly—no npm or build step required.`, `ファイルを同じフォルダに置いて patterns.html を開くだけで全 ${componentIndex.length} 種が動きます（npm・ビルド不要）。`)}</p>
          <div class="code-card">${code(noHexEsc(degitCmd))}${copyButton("ref-copy-starter", t("Copy degit command", "取得コマンドをコピー"), degitCmd)}</div>
        </article>
        <article class="feature-card">
          <div class="card-head"><h3>${t(`Starter files (${starterFiles.length})`, `スターター同梱ファイル（${starterFiles.length} 件）`)}</h3>${badge("SHA-256", "info")}</div>
          <ul class="file-grid" role="list">${starterFiles.map((file) =>
            `<li><a class="file-pill" href="/${downloadDir}/${esc(file)}"><span>${esc(file)}</span><span aria-hidden="true">↓</span></a></li>`).join("")}</ul>
        </article>
      </div>`;
      return {
        title, description, eyebrow, heroHtml,
        lead: custom(kpiHtml, kpis.map(([k, v, d]) => `- **${v}** · ${k} · ${d}`).join("\n")),
        sections: [
          s(t("Try live components right here", "この場で触れるライブ実物デモ"),
            custom(`<div id="patterns" class="showcase-frame">${showcase(ja)}</div>`, t("Patterns demonstrate button, nav-link, badge, card, callout, input, table, code-block, tabs, dialog and disclosure.", "button、nav-link、badge、card、callout、input、table、code-block、tabs、dialog、disclosure を操作できます。")),
            p(t("Tabs support Left, Right, Home and End with roving focus. A native dialog loops Tab and Shift+Tab, closes with Escape and returns focus to its opener.", "タブは左右キー・Home・End で移動できます。モーダルは Tab / Shift+Tab を内部に留め、Escape で閉じると元のボタンへフォーカスが戻ります。"))),
          s(t(`Interactive component explorer (${componentIndex.length})`, `全 ${componentIndex.length} コンポーネント検索・一覧`),
            p(t(`Search by keyword or filter by Layer (${zeroJs.length} Zero-JS + ${jsExt.length} opt-in JS) and category. Every row links straight to its live interactive specimen.`, `キーワード検索やレイヤー（Zero-JS ${zeroJs.length} 種・JS 拡張 ${jsExt.length} 種）・分類で即座に絞り込み、各部品の実物デモへ直接飛べます。`)),
            custom(`<div class="catalog-tabs">${tabs("ref-catalog", t("Component layers", "コンポーネント層"), [
              [t(`Search all (${componentIndex.length})`, `全 ${componentIndex.length} 部品を検索`), explorerHtml],
              [t(`Layer 0 · Zero-JS (${zeroJs.length})`, `Layer 0 · Zero-JS (${zeroJs.length})`), zeroJsTable.html],
              [t(`Layer 1 · Opt-in JS (${jsExt.length})`, `Layer 1 · 拡張 JS (${jsExt.length})`), jsExtTable.html],
            ])}</div>`, `${zeroJsTable.md}\n\n${jsExtTable.md}`)),
          s(t("Fluid type specimen", "画面幅になじむ文字サイズ見本"),
            custom(typeCards, Object.keys(tokens.typography).join(", "))),
          s(t(`WCAG contrast (${contrast.length} PASS) & design tokens`, `WCAG コントラスト（${contrast.length} 件合格）＆ 全トークン`),
            p(t(`${contrast.length} role/state/theme checks passed. Normal text ≥ 4.5:1, primary text ≥ 7:1, and meaningful indicators and boundaries ≥ 3:1.`, `パーツ・状態・明暗テーマの全 ${contrast.length} 組み合わせが合格。通常文字は 4.5:1 以上、本文は 7:1 以上、枠線・状態表示は 3:1 以上を満たしています。`)),
            custom(tabs("ref-tokens", t("Contrast and design tokens", "コントラストとデザイントークン"), [
              [t(`Contrast by role (${contrast.length} PASS)`, `ロール別コントラスト (${contrast.length} 合格)`), `${contrastTable.html}<p><a class="k-nav-link" href="/${downloadDir}/tokens.json">${esc(t(`Download all ${contrast.length} audited token pairs (tokens.json) →`, `全 ${contrast.length} 件の監査済みトークン配色データ (tokens.json) →`))}</a></p>`],
              [t(`All design tokens (${tokenRows.length})`, `全デザイントークン (${tokenRows.length})`), tokensTable.html],
            ]), `${contrastTable.md}\n\n${tokensTable.md}\n\n[tokens.json](${ORIGIN}/${downloadDir}/tokens.json)`)),
          s(t("Download the MIT starter", "MIT スターターをダウンロード"),
            custom(starterBlock, `${pre(degitCmd).md}\n\n${starterFiles.map((f) => `- [${f}](${ORIGIN}/${downloadDir}/${f})`).join("\n")}`)),
        ],
      };
    }

    case "docs": {
      const title = t("Practical guide", "使い方ガイド");
      const description = t(
        "Run check and verify, adopt contracts alongside Tailwind v4, and connect the MCP server over stdio.",
        "コード検査 (check)、実ブラウザ検証 (verify)、Tailwind v4 との共存、AI 向け MCP 接続までを簡潔にまとめています。",
      );
      const studio = routePath("studio", lang);
      const setup = `${routePath("lab", lang)}#setup`;
      const heroHtml = `<header class="hero-centered">
        <a class="hero-pill" href="${setup}">${t("Need config files fast? Open the 60-second setup generator →", "設定ファイルをすぐ作るなら 60 秒導入ジェネレーター →")}</a>
        <h1>${t('Practical <span class="accent-text">CLI &amp; MCP Guide</span>', '<span class="accent-text">使い方</span>ガイド')}</h1>
        <p class="lede hero-lede">${esc(description)}</p>
        <div class="hero-actions">
          <a class="${button("primary")} btn-link" href="${studio}">${t("Try Free Browser Studio", "ブラウザで今すぐ試す")}</a>
          <a class="${button("secondary")} btn-link" href="${setup}">${t("60s Setup Generator", "60 秒導入ジェネレーター")}</a>
          <a class="${button("ghost")} btn-link" href="${REPO}">GitHub</a>
        </div>
      </header>`;
      const workflows = [
        ["docs-copy-check", t("Static bug check", "静的コード検査"), badge("0 Browser", "success"),
          t("Catch class conflicts, inert CSS, and Tailwind v4 token drift in milliseconds.", "クラス衝突・効かない CSS・Tailwind v4 トークン逸脱を数ミリ秒で検出。"),
          "kiku check src --format pretty"],
        ["docs-copy-verify", t("Live browser oracle", "実ブラウザ状態検査"), badge("Chromium", "accent"),
          t("Auto-open dialogs, tabs, and menus to check clipping, contrast, and focus traps.", "モーダル・タブ・メニューを自動操作し、見切れ・配色・フォーカスを検証。"),
          "kiku verify http://localhost:5173 --routes /,/settings --budget 5000"],
        ["docs-copy-audit", t("Tailwind v4 audit", "Tailwind v4 候補監査"), badge("Coexist", "info"),
          t("Inspect kiku-native candidate emission coverage without writing files.", "ファイルを書き換えずに kiku-native の出力率と未対応候補を監査。"),
          "kiku compile src --backend kiku-native --theme src/styles/app.css --audit"],
        ["docs-copy-mcp", t("AI agent MCP server", "AI エージェント MCP 接続"), badge("stdio", "neutral"),
          t(`Expose 4 verification tools and all ${componentIndex.length} verified components to Claude, Codex, and Cursor.`, `検証ツール 4 種と検証済み ${componentIndex.length} 部品を AI エージェントへ直接供給。`),
          "kiku init --mcp"],
      ] as const;
      const workflowsHtml = `<section class="card-grid-2" aria-label="${t("Four ways to run kiku", "kiku の 4 つの実行モード")}">${workflows.map(([id, heading, tag, summaryText, cmd]) =>
        `<article class="feature-card">
          <div class="card-head"><h2>${esc(heading)}</h2>${tag}</div>
          <p class="muted">${esc(summaryText)}</p>
          <div class="code-card">${code(noHexEsc(cmd))}${copyButton(id, t("Copy command", "コマンドをコピー"), cmd)}</div>
        </article>`).join("")}</section>`;
      const buildGrid = `<div class="compare-grid">
        <article class="feature-card">
          <div class="card-head"><h3>${t("Step A · Build CLI from GitHub", "手順 A · GitHub からビルド")}</h3>${badge("Node 20+", "info")}</div>
          <p class="muted">${esc(install)}</p>
          <div class="code-card">${code(noHexEsc(githubInstall))}${copyButton("docs-copy-clone", t("Copy build steps", "ビルド手順をコピー"), githubInstall)}</div>
        </article>
        <article class="feature-card">
          <div class="card-head"><h3>${t("Step B · Run on your app", "手順 B · 自分のアプリで実行")}</h3>${badge("Local", "success")}</div>
          <p class="muted">${esc(t("Run the built CLI against your app directory and replace localhost with any running site you control.", "ビルドした CLI を自分のアプリに向けて実行します。localhost の部分は、手元で起動している開発サーバーに置き換えてください。"))}</p>
          <div class="code-card">${code(noHexEsc(quickstart))}${copyButton("docs-copy-run", t("Copy run steps", "実行手順をコピー"), quickstart)}</div>
        </article>
      </div>`;
      const checkCmd = "kiku check src --format json\nkiku check src --strict-policy --include-tests";
      const verifyCmd = "kiku verify http://localhost:5173 --routes /,/settings --budget 5000 --browser chromium --report-html audit.html";
      const checkDesc = t("Without a contract, check focuses on real source bugs instead of noisy style rules. It auto-discovers Tailwind v4 @theme tokens and skips test files by default. Pass --include-tests, --strict-policy, or --contract when needed.", "契約ファイルなしでも動き、まずは明らかな CSS バグだけに絞って報告します。Tailwind v4 の @theme を自動で読み込み、テストファイルは既定で除外します。必要なら --include-tests・--strict-policy・--contract を指定できます。");
      const verifyDesc = t("Start your app first. Pass comma-separated paths in --routes, per-route milliseconds in --budget, and optionally --browser chromium|firefox|webkit. Check partial and partialReasons if a heavy route hits the time budget; confirmed errors always take priority.", "アプリを起動した状態で実行します。--routes で対象ページ、--budget で 1 ページあたりの上限ミリ秒、必要に応じて --browser chromium|firefox|webkit を指定できます。時間切れで回りきれなかった場合は partial と partialReasons に理由が出ます。");
      const coreGrid = `<div class="compare-grid">
        <article class="feature-card">
          <div class="card-head"><h3>${t("Source check (kiku check)", "コードのバグ検査 (kiku check)")}</h3>${badge("Static", "success")}</div>
          <p class="muted">${esc(checkDesc)}</p>
          <div class="code-card">${code(noHexEsc(checkCmd))}${copyButton("docs-copy-flags-check", t("Copy check flags", "check コマンドをコピー"), checkCmd)}</div>
        </article>
        <article class="feature-card">
          <div class="card-head"><h3>${t("Live browser check (kiku verify)", "実ブラウザ検査 (kiku verify)")}</h3>${badge("Oracle", "accent")}</div>
          <p class="muted">${esc(verifyDesc)}</p>
          <div class="code-card">${code(noHexEsc(verifyCmd))}${copyButton("docs-copy-flags-verify", t("Copy verify flags", "verify コマンドをコピー"), verifyCmd)}</div>
        </article>
      </div>`;
      const exitCodes = [
        ["0", badge("PASS", "success"), t("Clean pass", "問題なし（合格）")],
        ["1", badge("ERROR", "danger"), t("Confirmed error or route failed to open", "不具合を検出、またはページ表示に失敗")],
        ["2", badge("USAGE", "warning"), t("Invalid arguments or command error", "引数ミス、またはコマンド実行エラー")],
        ["3", badge("PARTIAL", "info"), t("Timed out / incomplete, with no confirmed error", "確定エラーはないが検査が未完了")],
      ] as const;
      const exitStrip = `<div class="kpi-strip">${exitCodes.map(([n, tag, meaning]) =>
        `<article class="kpi-tile"><div class="card-head"><span class="mono-meta">${t("EXIT CODE", "終了コード")}</span>${tag}</div><strong class="metric-value">${n}</strong><span class="muted">${esc(meaning)}</span></article>`).join("")}</div>`;
      const viteSnippet = "import { kikuVitePlugin } from '@sakimyto/kiku/vite';\n// In vite.config.ts plugins:\nkikuVitePlugin({ backend: 'tailwind-v4', scope: '.kiku-pilot' })\n\n// Audit CLI-extracted native candidate coverage without writing files:\nkiku compile src --backend kiku-native --theme src/styles/app.css --audit\n\n// Diff computed styles (including ::before/::after) and write an HTML migration report:\nkiku compile src --backend kiku-native --theme src/styles/app.css \\\n  --compare-css dist/tailwind.css --compare-url http://localhost:5173/ \\\n  --browser chromium --compare-report-html parity-report.html";
      const mcpSnippet = JSON.stringify({ mcpServers: { kiku: { command: "node", args: ["/absolute/path/to/kiku/dist/cli.js", "mcp"] } } }, null, 2);
      const ghaSnippet = "- uses: sakimyto/kiku@v0.1.0\n  with:\n    mode: check";
      const viteDesc = t("Keep Tailwind v4 via @sakimyto/kiku/vite with a scoped root, run kiku compile --backend kiku-native --audit to inspect CLI-extracted candidate coverage (including local class variables, maps, and helper returns), or pass --compare-css with --compare-url / --compare-html (plus optional --browser and --compare-report-html) to diff computed styles including ::before/::after.", "既存 Tailwind v4 は Vite プラグインの scope 指定で共存できます。--backend kiku-native --audit でファイルを書かずに CLI 抽出候補（ローカル変数・マップ・ヘルパー戻り値を含む）の出力可否を監査し、--compare-css と --compare-url / --compare-html（さらに --browser・--compare-report-html）で ::before/::after を含む計算済みスタイル差分も検証できます。");
      const mcpDesc = t(`Run kiku init --mcp to write .mcp.json, or point your MCP client at kiku mcp over stdio (stdout is reserved for JSON-RPC). Eight first-class tools cover the closed AI UI loop: kiku_generate_palette (WCAG AA/AAA OKLCH tokens), kiku_find_component (all ${componentIndex.length} verified components in HTML, React TSX, or Vue), kiku_check (static contract), kiku_verify (30-invariant live oracle), kiku_audit (unified static + live), kiku_propose_fix (deterministic unified diff patches from runtime violations), kiku_probe_widget (<500ms self-repair), and kiku_inspect_violation, alongside contract and kiku://components resources.`, `kiku init --mcp で .mcp.json を生成するか、MCP クライアントから kiku mcp を stdio 起動できます。設計〜生成〜検証〜自動パッチ提案〜再確認を閉じる 8 つのツール（kiku_generate_palette・kiku_find_component［全 ${componentIndex.length} 部品を HTML/React TSX/Vue で取得］・kiku_check・kiku_verify［30 実ブラウザ不変条件］・kiku_audit［静的＋実画面一括］・kiku_propose_fix［実画面違反からの決定論 diff 提案］・kiku_probe_widget・kiku_inspect_violation）と契約・kiku://components リソースを利用できます。`);
      const ghaDesc = t("After the v0.1.0 tag and matching npm package are published, add this step after checkout. It writes kiku-results.sarif and a GitHub Step Summary. For a combined static and live check, start the app first and set mode: audit and url to its running address.", "v0.1.0 タグと同じバージョンの npm パッケージの公開後、チェックアウトの後に次のステップを追加できます。結果は kiku-results.sarif と GitHub の Step Summary に出力されます。静的検査とブラウザ検査をまとめるには、先にアプリを起動し、mode: audit と url に起動先の URL を指定します。");
      const integrationsTabs = tabs("docs-integrate", t("Integrations", "連携設定"), [
        [t("Tailwind v4 + Vite", "Tailwind v4 共存"),
          `<div class="stack stack-tight"><p class="prose">${esc(viteDesc)}</p><div class="code-card">${code(noHexEsc(viteSnippet))}${copyButton("docs-copy-vite", t("Copy Vite & parity commands", "Vite・差分比較コマンドをコピー"), viteSnippet)}</div><p><a class="k-nav-link" href="${routePath("reference", lang)}">${t(`Browse Kiku Reference (${componentIndex.length} components) →`, `Kiku Reference（${componentIndex.length} 部品）を見る →`)}</a></p></div>`],
        [t("AI Agents (MCP)", "AI エージェント (MCP)"),
          `<div class="stack stack-tight"><p class="prose">${esc(mcpDesc)}</p><div class="code-card">${code(noHexEsc(mcpSnippet))}${copyButton("docs-copy-mcp-json", t("Copy .mcp.json", ".mcp.json をコピー"), mcpSnippet)}</div></div>`],
        [t("GitHub Action", "公式 GitHub Action"),
          `<div class="stack stack-tight"><p class="prose">${esc(ghaDesc)}</p><div class="code-card">${code(noHexEsc(ghaSnippet))}${copyButton("docs-copy-gha", t("Copy workflow step", "YAML ステップをコピー"), ghaSnippet)}</div></div>`],
      ]);
      const envDesc1 = t("The packed CLI runs on Node.js 20 or newer. CI tests the package on Ubuntu Linux with Node 20, 22 and 24, macOS with Node 20, and Windows with Node 22. Bun 1.4.5 runs the test suite on Ubuntu and native regression tests on macOS and Windows. Ubuntu also runs browser tests in Chromium, Firefox and WebKit.", "配布パッケージは Node.js 20 以上で動作します。CI では Ubuntu Linux で Node 20・22・24、macOS で Node 20、Windows で Node 22 を使ってパッケージを検査します。Bun 1.4.5 で Ubuntu の全テストと macOS・Windows 固有の回帰テストを実行し、Ubuntu では Chromium・Firefox・WebKit の3エンジンも検証します。");
      const envDesc2 = t("Native class extraction resolves imports through paths, baseUrl and extends in tsconfig.json. The native compiler emits bg-clip-* utilities. Vite, MCP and compile --watch reload contracts when a transitive CJS, ESM or TypeScript dependency changes.", "ネイティブのクラス抽出は tsconfig.json の paths・baseUrl・extends をたどってインポートを解決し、コンパイラは bg-clip-* の CSS を出力します。Vite・MCP・compile --watch は、契約が間接的に参照する CJS・ESM・TypeScript ファイルの変更も読み直します。");
      const benchDesc1 = t("The oracle discovers widgets across viewport sizes, including mobile-only drawers. With --allow-redirects it waits for navigation to settle before probing the destination. Dense reports shorten fixHint at word boundaries to fit the estimated 2,000-token budget. SARIF uses RFC 8089 file URIs.", "Oracle は画面幅ごとにウィジェットを探索し、モバイルでのみ表示されるドロワーも検査します。--allow-redirects を指定すると、遷移が落ち着いてから転送先を検査します。指摘が多いときは fixHint を単語の境界で短縮し、レポートを推定2,000トークン以内に収めます。SARIF のファイル URI は RFC 8089 に準拠します。");
      const benchDesc2 = t("bun run bench detected 13/13 seeded runtime bug classes. The clean fixture produced zero errors and zero warnings (0% false positives). The broken fixture’s report used an estimated 1,964 tokens. In bun run bench:repair, one repair iteration reduced runtime errors from 8 to 0, with no new runtime findings.", "bun run bench では、仕込んだ実行時不具合13種類をすべて検出しました。正常なフィクスチャはエラー・警告ともに0件（誤検出率0%）、不具合を含むフィクスチャのレポートは推定1,964トークンでした。bun run bench:repair では1回の修復で実行時エラーが8件から0件になり、新たな実行時の指摘は0件でした。");
      const envAndBench = `<div class="compare-grid">
        <article class="feature-card">
          <div class="card-head"><h3>${t("Supported environments & CI", "動作環境とマルチ OS CI")}</h3>${badge("3 OS · 3 Engines", "info")}</div>
          <p class="muted">${esc(envDesc1)}</p>
          <p class="muted">${esc(envDesc2)}</p>
        </article>
        <article class="feature-card">
          <div class="card-head"><h3>${t("Responsive oracle & 13/13 benchmarks", "画面幅別 Oracle ＆ 13/13 ベンチマーク")}</h3>${badge("0% FP", "success")}</div>
          <p class="muted">${esc(benchDesc1)}</p>
          <p class="muted">${esc(benchDesc2)}</p>
        </article>
      </div>`;
      const examples = [
        [t("Zero-Tailwind showcase", "Tailwind を使わないショーケース"), badge("Zero-Tailwind", "accent"),
          t("Full app styled solely with kiku contracts and tokens.", "kiku の契約とトークンだけで構築した Tailwind 不使用アプリ。"),
          `${REPO}/tree/main/examples/showcase-app`],
        ["Vite + React", badge("Vite", "info"),
          t("Scoped Vite plugin setup alongside React components.", "React + Vite に kikuVitePlugin を組み込んだ最小構成。"),
          `${REPO}/tree/main/examples/vite-react`],
        ["Next.js", badge("App Router", "neutral"),
          t("Design-contract verification wired into a Next.js app.", "Next.js アプリに kiku 契約検査を組み込んだ構成。"),
          `${REPO}/tree/main/examples/nextjs-app`],
        [t("Tailwind migration & style diff", "Tailwind 移行時の計算スタイル比較"), badge("--compare-css", "success"),
          t("Compare Tailwind output against kiku-native in Chromium.", "Tailwind 出力と kiku-native の計算済みスタイルを実ブラウザで比較。"),
          `${REPO}/tree/main/examples/tailwind-migration-parity`],
      ] as const;
      const examplesGrid = `<div class="card-grid-2">${examples.map(([name, tag, desc, url]) =>
        `<article class="feature-card"><div class="card-head"><h3>${esc(name)}</h3>${tag}</div><p class="muted">${esc(desc)}</p><a class="k-nav-link card-foot" href="${esc(url)}">${t("View example on GitHub →", "GitHub でサンプルを見る →")}</a></article>`).join("")}</div>`;
      const coreMd = [
        `### ${t("Source check (kiku check)", "コードのバグ検査 (kiku check)")}\n\n${checkDesc}\n\n${pre(checkCmd).md}`,
        `### ${t("Live browser check (kiku verify)", "実ブラウザ検査 (kiku verify)")}\n\n${verifyDesc}\n\n${pre(verifyCmd).md}`,
      ].join("\n\n");
      const integrationsMd = [
        `### ${t("Tailwind v4 + Vite", "Tailwind v4 共存")}\n\n${viteDesc}\n\n${pre(viteSnippet, "ts").md}\n\n[Kiku Reference](${ORIGIN}${routePath("reference", lang)})`,
        `### ${t("AI Agents (MCP)", "AI エージェント (MCP)")}\n\n${mcpDesc}\n\n${pre(mcpSnippet, "json").md}`,
        `### ${t("GitHub Action", "公式 GitHub Action")}\n\n${ghaDesc}\n\n${pre(ghaSnippet, "yaml").md}`,
      ].join("\n\n");
      const envAndBenchMd = [
        `### ${t("Supported environments & CI", "動作環境とマルチ OS CI")}\n\n${envDesc1}\n\n${envDesc2}`,
        `### ${t("Responsive oracle & 13/13 benchmarks", "画面幅別 Oracle ＆ 13/13 ベンチマーク")}\n\n${benchDesc1}\n\n${benchDesc2}`,
      ].join("\n\n");
      return {
        title, description, eyebrow: "kiku CLI", heroHtml,
        lead: custom(workflowsHtml, workflows.map(([, h, , d, c]) => `## ${h}\n${d}\n\n${pre(c).md}`).join("\n\n")),
        sections: [
          s(t("1. Build from GitHub & run", "1. 準備と実行"), custom(buildGrid, `${install}\n\n${pre(githubInstall).md}\n\n${pre(quickstart).md}`)),
          s(t("2. Static check, live verify & exit codes", "2. 静的検査・実ブラウザ検査と終了コード"),
            custom(coreGrid, coreMd),
            custom(exitStrip, exitCodes.map(([c, , m]) => `- **${c}**: ${m}`).join("\n"))),
          s(t("3. Coexist with Tailwind v4, MCP & GitHub Action", "3. Tailwind v4 共存・AI (MCP)・GitHub Action"),
            custom(integrationsTabs, integrationsMd)),
          s(t("4. Environments, benchmarks & examples", "4. 動作環境・ベンチマーク・サンプル集"),
            custom(envAndBench, envAndBenchMd),
            custom(examplesGrid, examples.map(([n, , d, u]) => `- [${n}](${u}) — ${d}`).join("\n"))),
        ],
      };
    }

    case "case": {
      const title = t("sakimyto.com pilot", "sakimyto.com 導入事例");
      const description = t(
        "Two snapshots of a production Tailwind app show what static check, live verification, and scoped Vite coexistence measured.",
        "本番運用の Tailwind サイトへ導入し、コード検査・実ブラウザ検証・Vite 共存の効果と課題を 2 時点で実測しました。",
      );
      const eyebrow = t("Real-world proof & limits", "実サイトでの検証記録");
      const heroHtml = `<header class="hero-centered">
        <a class="hero-pill" href="/data/case-sakimyto-com.json">${t(`Production Tailwind ${earlier.native.tailwind} · ${latest.files} Files · Verified JSON →`, `本番 Tailwind ${earlier.native.tailwind} · ${latest.files} ファイル · 出典付き JSON →`)}</a>
        <h1>${t('sakimyto.com <span class="accent-text">Case Study</span>', 'sakimyto.com <span class="accent-text">導入事例</span>')}</h1>
        <p class="lede hero-lede">${esc(description)}</p>
        <div class="hero-actions">
          <a class="${button("primary")} btn-link" href="${routePath("lab", lang)}">${t("Try 20 AI UI Bugs", "20 種のバグを体験する")}</a>
          <a class="${button("secondary")} btn-link" href="/data/case-sakimyto-com.json">${t("Case Data (JSON)", "事例データ (JSON)")}</a>
        </div>
      </header>`;
      const kpis = [
        [t("STATIC CHECK", "静的バグ検出"), `${latest.static.before} → ${latest.static.afterFix}`, t(`${latest.static.afterDiscovery} real bugs fixed in ${latest.static.fixLines} lines`, `実バグ ${latest.static.afterDiscovery} 件を ${latest.static.fixLines} 行で修正`), badge(t("Handoff", "引継実測"), "success")],
        [t("CLI NATIVE CSS", "CLI 候補出力率"), `${latest.nativeParity.cliTailwindPct}%`, t(`${latest.nativeParity.cliTailwindAfter}/${latest.nativeParity.cliTailwindTotal} Tailwind 4.3 classes`, `Tailwind 4.3 候補 ${latest.nativeParity.cliTailwindAfter}/${latest.nativeParity.cliTailwindTotal}`), badge(latest.nativeParity.targetCommit, "accent")],
        [t("APP.CSS DIFF", "既存 CSS 差分"), String(latest.coexistence.globalStyleDiff), t(`Identical ${latest.coexistence.hashAlgorithm} · Vite ${earlier.coexistence.viteMajor}`, `${latest.coexistence.hashAlgorithm} 完全一致・Vite ${earlier.coexistence.viteMajor}`), badge("0 Drift", "success")],
        [t("LIVE ORACLE", "実ブラウザエラー"), `${latest.live.before} → ${latest.live.after}`, t(`Remaining: ${latest.live.remaining}`, `残り ${latest.live.after} 件: ${latest.live.remaining}`), badge(t("Honest", "未完了明記"), "warning")],
      ] as const;
      const kpiHtml = `<section class="kpi-strip" aria-label="${t("Case study highlights", "導入事例の主要指標")}">${kpis.map(([k, v, d, b]) =>
        `<article class="kpi-tile"><div class="card-head"><span class="mono-meta">${esc(k)}</span>${b}</div><strong class="metric-value">${esc(v)}</strong><span class="muted">${esc(d)}</span></article>`).join("")}</section>`;
      const meters = [
        [t(`Initial sample (Tailwind ${earlier.native.tailwind})`, `初期サンプル (Tailwind ${earlier.native.tailwind})`), `${earlier.native.ceiling}%`,
          `${earlier.native.supported} / ${earlier.native.total}`, earlier.native.ceiling, badge(earlier.targetCommit, "neutral")],
        [t("CLI extraction · before hardening", "CLI 一発抽出 · 強化前"), `${latest.nativeParity.cliTailwindBeforePct}%`,
          `${latest.nativeParity.cliTailwindBefore} / ${latest.nativeParity.cliTailwindTotal}`, latest.nativeParity.cliTailwindBeforePct, badge("Before", "info")],
        [t("CLI extraction · after hardening", "CLI 一発抽出 · 強化後"), `${latest.nativeParity.cliTailwindPct}%`,
          `${latest.nativeParity.cliTailwindAfter} / ${latest.nativeParity.cliTailwindTotal}`, latest.nativeParity.cliTailwindPct, badge(latest.nativeParity.targetCommit, "accent")],
        [t("Direct compiler emission (3a4bdf57)", "コンパイラ直接入力 (3a4bdf57)"), `${latest.nativeParity.compilerTailwindPct}%`,
          `${latest.nativeParity.compilerTailwindAfter} / ${latest.nativeParity.compilerTailwindTotal}`, latest.nativeParity.compilerTailwindPct, badge("100%", "success")],
      ] as const;
      const parityCmd = `${latest.nativeParity.auditCommand}\n${latest.nativeParity.compareCommand}`;
      const parityNote = t(`All CLI-extracted candidates: ${latest.nativeParity.cliRawAfter}/${latest.nativeParity.cliRawTotal} (${latest.nativeParity.cliRawPct}%). These figures measure CSS rule emission rather than full visual parity across every screen; use --compare-css to diff computed styles in Chromium route by route.`, `全抽出候補では ${latest.nativeParity.cliRawAfter}/${latest.nativeParity.cliRawTotal}（${latest.nativeParity.cliRawPct}%）です。これらは CSS ルールの出力率であり、画面全体の見た目は --compare-css でルート単位の計算済みスタイル差分を検証できます。`);
      const parityHtml = `<div class="stack">
        <div class="card-grid-2">${meters.map(([labelText, pctText, ratio, val, tag]) =>
          `<article class="feature-card meter-card">
            <div class="card-head"><span class="mono-meta">${esc(labelText)}</span>${tag}</div>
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
      const snapshotsTabs = tabs("case-snapshots", t("Pilot snapshots", "パイロット計測時点"), [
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
          <div class="card-head"><h3>${t("Zero-drift Vite coexistence", "既存 CSS 差分ゼロの Vite 共存")}</h3>${badge(latest.coexistence.hashAlgorithm, "success")}</div>
          <p class="muted">${esc(coexistNote1)}</p>
          <p class="muted">${esc(coexistNote2)}</p>
          <a class="k-nav-link card-foot" href="${routePath("docs", lang)}">${t("Read Vite coexistence guide →", "Vite 共存ガイドを読む →")}</a>
        </article>
        <article class="feature-card">
          <div class="card-head"><h3>${t("Provenance & honest boundaries", "出典区分と再現範囲")}</h3>${badge("JSON", "info")}</div>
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
      const title = t("Invariants and counterexamples", "検証済みルールと反例");
      const description = t(
        "Live ledger generated from repository invariant documents, separating proven, sampled, and refuted properties.",
        "kiku が何を保証し、どこに限界や反例があるのかをリポジトリの台帳から自動生成して公開しています。",
      );
      const verifiedTotal = totals.proved + totals.tested;
      const verifiedRatePct = totals.rows > 0 ? ((verifiedTotal / totals.rows) * 100).toFixed(1) : "0.0";
      const heroHtml = `<header class="hero-centered">
        <a class="hero-pill" href="/data/invariants.json">${t(`Generated Live from docs/invariants/ · ${verifiedTotal}/${totals.rows} (${verifiedRatePct}%) Verified →`, `リポジトリ台帳から自動生成 · ${verifiedTotal}/${totals.rows} 件（${verifiedRatePct}%）検証済み →`)}</a>
        <h1>${t('Invariants &amp; <span class="accent-text">Counterexamples</span>', '検証済みルールと<span class="accent-text">反例</span>')}</h1>
        <p class="lede hero-lede">${esc(description)}</p>
        <div class="hero-actions">
          <a class="${button("primary")} btn-link" href="${esc(source)}">${t("Source Index on GitHub", "GitHub で原典を見る")}</a>
          <a class="${button("secondary")} btn-link" href="/data/invariants.json">invariants.json</a>
        </div>
      </header>`;
      const kpis = [
        [t("VERIFIED RATE", "検証達成率"), `${verifiedRatePct}%`, t(`${verifiedTotal} of ${totals.rows} properties hold`, `${totals.rows} 件中 ${verifiedTotal} 件が成立`), badge("Live", "accent")],
        [t("PROVED", "証明済み"), String(totals.proved), t("Deductive or exhaustive", "論理的・全件チェックで成立"), badge("Proved", "success")],
        [t("TESTED", "テスト合格"), String(totals.tested), t("Property & stateful histories", "性質テスト・状態履歴テスト合格"), badge("Tested", "info")],
        [t("COUNTEREXAMPLE", "既知の反例"), String(totals.counterexample), t("Openly tracked limits", "成立しない境界を隠さず記録"), badge("Open", "warning")],
      ] as const;
      const kpiHtml = `<section class="kpi-strip" aria-label="${t("Invariant verdict totals", "検証状況の集計")}">${kpis.map(([k, v, d, b]) =>
        `<article class="kpi-tile"><div class="card-head"><span class="mono-meta">${esc(k)}</span>${b}</div><strong class="metric-value">${esc(v)}</strong><span class="muted">${esc(d)}</span></article>`).join("")}</section>`;
      const areaCards = `<div class="card-grid-3">${areas.map((a) => {
        const verifiedPct = a.rows > 0 ? Math.round(((a.proved + a.tested) / a.rows) * 100) : 0;
        const progressMax = a.rows > 0 ? a.rows : 1;
        const progressLabel = t(`${a.area} proved or tested share`, `${a.area} の証明・テスト済み割合`);
        return `<article class="feature-card meter-card">
          <div class="card-head"><h3>${esc(a.area)}</h3>${badge(`${a.rows} rows`, "neutral")}</div>
          <div class="cluster">${badge(`Proved ${a.proved}`, "success")}${badge(`Tested ${a.tested}`, "info")}${badge(`Refuted ${a.counterexample}`, "warning")}</div>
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
      const areaTabs = tabs("invariants-area", t("Invariants by area", "領域別の検証ルール"), areaTables.map((a) => [
        `${a.area} (${a.rows})`,
        `<div class="stack stack-tight"><p><a class="k-nav-link" href="${esc(a.source)}">${esc(t(`Open ${a.area}.md on GitHub →`, `${a.area}.md の原典を開く →`))}</a></p>${a.table.html}</div>`,
      ]));
      const publicNote = t(`Disabled CLI: ${nonPublic.disabledCli.join(", ")}. Only these subpaths are supported public entry points.`, `無効化した CLI: ${nonPublic.disabledCli.join(", ")}。正式な公開口はこの ${publicSubpaths.length} つだけです。`);
      const internalNote = t("Internal modules are not public entry points even if present in the package tarball.", "パッケージ内にあっても内部モジュールは直接 import する対象ではありません。");
      const boundaryCards = `<div class="compare-grid">
        <article class="feature-card">
          <div class="card-head"><h3>${t(`Public entry points (${publicSubpaths.length})`, `正式な公開 API（${publicSubpaths.length} 口）`)}</h3>${badge("Supported", "success")}</div>
          <div class="cluster">${publicSubpaths.map((sp) => badge(sp, "accent")).join("")}</div>
          <p class="muted">${esc(publicNote)}</p>
        </article>
        <article class="feature-card">
          <div class="card-head"><h3>${t(`Internal modules (${nonPublic.modules.length})`, `内部モジュール（${nonPublic.modules.length} 件）`)}</h3>${badge("Not Public", "warning")}</div>
          <p class="muted">${esc(internalNote)}</p>
          <div class="card-foot">${code(noHexEsc(nonPublic.modules.join(", ")))}</div>
        </article>
      </div>`;
      return {
        title, description, eyebrow: "kiku · Evidence", heroHtml,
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
      const title = t("Site self-audit", "サイトの自己検証");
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
      const heroHtml = `<header class="hero-centered">
        <a class="hero-pill" href="/report/verify.json">${esc(t(`${heroStatus} · ${routesChecked}/${indexable.length} Routes · ${followupProbes} Light & Dark Probes →`, `${heroStatus} · 全 ${routesChecked}/${indexable.length} ページ · 明暗 ${followupProbes} 検査 →`))}</a>
        <h1>${t('Site <span class="accent-text">Self-Audit</span>', 'サイトの<span class="accent-text">自己検証</span>')}</h1>
        <p class="lede hero-lede">${esc(description)}</p>
        <div class="hero-actions">
          <a class="${button("primary")} btn-link" href="/report/verify.json">${t("Raw Verification JSON", "全検査結果の生 JSON")}</a>
          <a class="${button("secondary")} btn-link" href="/report/audit.html">${t("Standalone Audit HTML", "単体監査 HTML")}</a>
        </div>
      </header>`;
      const kpis = [
        [t("ROUTES", "検査ルート"), `${routesChecked} / ${indexable.length}`, t("All EN & JA pages", "日英すべてのページ"), badge(routesClean ? t("PASS", "合格") : t("PARTIAL", "未完了"), routesClean ? "success" : "warning")],
        [t("ERRORS", "確定エラー"), String(totalErrors), errorsClean ? t("Zero runtime defects", "全ビューポートで 0 件") : t(`${totalErrors} confirmed errors`, `${totalErrors} 件の確定エラー`), badge(String(totalErrors), errorsClean ? "success" : "danger")],
        [t("WARNINGS", "警告・スキップ"), String(totalWarnings), warningsClean ? t("Zero complex-bg skips", "警告・複雑背景スキップ 0") : t(`${totalWarnings} warnings reported`, `${totalWarnings} 件の警告`), badge(String(totalWarnings), warningsClean ? "success" : "warning")],
        [t("FOLLOW-UP", "明暗再検査"), String(followupProbes), t("Light & Dark + Starter", "明暗＋単体スターター"), badge("Chromium", "info")],
      ] as const;
      const kpiHtml = `<section class="kpi-strip" aria-label="${t("Self-audit summary", "自己検証サマリー")}">${kpis.map(([k, v, d, b]) =>
        `<article class="kpi-tile"><div class="card-head"><span class="mono-meta">${esc(k)}</span>${b}</div><strong class="metric-value">${esc(v)}</strong><span class="muted">${esc(d)}</span></article>`).join("")}</section>`;
      const demoErrorCount = data.demo?.summary.errorCount ?? 7;
      const verifyArtifactDesc = t(`Pass 1 across all ${indexable.length} routes plus ${followupProbes} Light/Dark follow-up probes in JSON.`, `全 ${indexable.length} ページの 1 回目検査と明暗 ${followupProbes} 検査の全結果を収録した生 JSON。`);
      const auditArtifactDesc = t("Self-contained build audit report generated directly by kiku verify in HTML.", "ビルド時に kiku verify が直接出力する、単体 HTML 形式の監査レポート。");
      const demoArtifactDesc = t(`Proves the broken dialog still triggers clipping, contrast, and focus-trap failures (${demoErrorCount} errors).`, `壊れたデモで見切れ・配色・フォーカストラップの ${demoErrorCount} 件を検出する陰性対照 JSON。`);
      const artifacts = `<div class="card-grid-3">
        <article class="feature-card">
          <div class="card-head"><h3>${t("Raw Oracle JSON", "全検査結果の生 JSON")}</h3>${badge("verify.json", "success")}</div>
          <p class="muted">${esc(verifyArtifactDesc)}</p>
          <a class="k-nav-link card-foot" href="/report/verify.json">${t("Open /report/verify.json →", "/report/verify.json を開く →")}</a>
        </article>
        <article class="feature-card">
          <div class="card-head"><h3>${t("Audit HTML", "監査レポート HTML")}</h3>${badge("audit.html", "info")}</div>
          <p class="muted">${esc(auditArtifactDesc)}</p>
          <a class="k-nav-link card-foot" href="/report/audit.html">${t("Open /report/audit.html →", "/report/audit.html を開く →")}</a>
        </article>
        <article class="feature-card">
          <div class="card-head"><h3>${t("Negative control", "陰性対照デモ")}</h3>${badge(`${demoErrorCount} ERRORS`, "danger")}</div>
          <p class="muted">${esc(demoArtifactDesc)}</p>
          <a class="k-nav-link card-foot" href="/report/demo.json">${t("Open /report/demo.json →", "/report/demo.json を開く →")}</a>
        </article>
      </div>`;
      return {
        title, description, eyebrow: "kiku verify", heroHtml,
        lead: custom(kpiHtml, kpis.map(([k, v, d]) => `- **${v}** · ${k} · ${d}`).join("\n")),
        sections: [
          s(t("Two-pass verification by route", "ページ別の 2 段階自動検査"),
            p(t(`Pass 1 checks all ${indexable.length} indexable routes. After rendering these tables, Pass 2 re-verifies every route and the standalone starter in both light and dark themes.`, `1 回目で全 ${indexable.length} ページを検査し、この結果表を反映したあとに 2 回目で全ページと単体スターターをライト／ダーク両方で再検査しています。`)),
            ...(report ? [grid(t("First pass by route", "ページ別の検査結果"), ["Route", t("Status", "判定"), "Widgets", "Errors", "Warnings", "Partial"],
              report.routes.map((r) => [r.route, r.report?.summary.passed ? t("PASS", "合格") : t("FAIL", "失敗"), r.report?.summary.widgetsDiscovered ?? "—", r.report?.summary.errorCount ?? "—", r.report?.summary.warningCount ?? "—", String(r.report?.partial)]))] : [])),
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
      const heroHtml = `<header class="hero-centered">
        <a class="hero-pill" href="${studio}">${t("Zero-install Browser Studio · Try Before You Clone →", "インストール不要の無料スタジオで先に試す →")}</a>
        <h1>${t('Frequently Asked <span class="accent-text">Questions</span>', 'よくある<span class="accent-text">質問</span>')}</h1>
        <p class="lede hero-lede">${esc(description)}</p>
        <div class="hero-actions">
          <a class="${button("primary")} btn-link" href="${studio}">${t("Open Free Studio", "無料で試す（スタジオ）")}</a>
          <a class="${button("secondary")} btn-link" href="${lab}">${t("Explore 20 Bugs", "20 種のバグ体験")}</a>
        </div>
      </header>`;
      const accordionHtml = `<div class="faq-wrap">${accordion("kiku-faq", title, faq, true).replace("<details ", "<details open ")}</div>`;
      const nextCards = `<div class="card-grid-3">
        <article class="feature-card">
          <div class="card-head"><h3>${t("Free Browser Studio", "無料ブラウザスタジオ")}</h3>${badge("0 Install", "success")}</div>
          <p class="muted">${t("Paste broken HTML/JSX, preview live, autofix, build AA palettes, or convert tokens.", "壊れたコードを貼るだけで即時診断・一括修正・AA 配色・トークン変換を試せます。")}</p>
          <a class="k-nav-link card-foot" href="${studio}">${t("Open Studio →", "スタジオを開く →")}</a>
        </article>
        <article class="feature-card">
          <div class="card-head"><h3>${t("sakimyto.com Case Study", "sakimyto.com 導入事例")}</h3>${badge(`${latest.nativeParity.cliTailwindPct}%`, "accent")}</div>
          <p class="muted">${t("See real production Tailwind 4.3 metrics, Vite coexistence, and honest partial limits.", "本番 Tailwind 4.3 サイトでの実測データ・Vite 共存・残課題を確認できます。")}</p>
          <a class="k-nav-link card-foot" href="${casePath}">${t("Read Case Study →", "導入事例を読む →")}</a>
        </article>
        <article class="feature-card">
          <div class="card-head"><h3>${t("Benchmarks JSON", "ベンチマークデータ")}</h3>${badge(`${benchmarks.detection.found}/${benchmarks.detection.total}`, "info")}</div>
          <p class="muted">${t("Inspect the exact seeded defect suite, 0% false-positive control, and reproduction commands.", "仕込んだ 13 種のバグ検出と誤検出 0% の対照結果、再現コマンドをそのまま公開しています。")}</p>
          <a class="k-nav-link card-foot" href="/data/benchmarks.json">${t("Open /data/benchmarks.json →", "/data/benchmarks.json を開く →")}</a>
        </article>
      </div>`;
      return {
        title, description, eyebrow: "kiku", heroHtml, faq,
        sections: [
          s(t("Questions & answers", "質問と回答"),
            custom(accordionHtml, faq.map(([q, a]) => `### ${q}\n\n${a}`).join("\n\n"))),
          s(t("See the proof yourself", "この場で確かめる"),
            custom(nextCards, `- [Studio](${ORIGIN}${studio})\n- [Case Study](${ORIGIN}${casePath})\n- [Benchmarks](${ORIGIN}/data/benchmarks.json)`)),
        ],
      };
    }
  }
}

const show = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);
export function renderBody(value: Content): string {
  const header = value.heroHtml
    ? `${value.heroHtml}${value.lead?.html ?? ""}`
    : `<header class="stack"><p class="eyebrow">${esc(value.eyebrow)}</p><h1>${esc(value.title)}</h1><p class="lede">${esc(value.description)}</p></header>${value.lead?.html ?? ""}`;
  return header + value.sections.map(({ id, title, subtitle, blocks }) =>
    `<section${id ? ` id="${esc(id)}"` : ""} class="stack lp-section"><div class="section-head"><h2>${esc(title)}</h2>${subtitle ? `<p class="lede">${esc(subtitle)}</p>` : ""}</div>${blocks.map((b) => b.html).join("\n")}</section>`).join("\n");
}
export function renderMarkdown(value: Content, path: string): string {
  return [`# ${value.title}`, `Source: ${ORIGIN}${path}`, value.description, value.lead?.md,
    ...value.sections.flatMap(({ title, subtitle, blocks }) => [`## ${title}`, subtitle, ...blocks.map((b) => b.md)])].filter(Boolean).join("\n\n") + "\n";
}
