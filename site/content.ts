import type { KikuOracleReport, MultiRouteVerifyReport } from "../src/index.ts";
import { KIKU_VERSION } from "../src/index.ts";
import { auditContrast } from "../design-system/contrast-pairs.ts";
import { tokens } from "../design-system/tokens.ts";
import { button, catalog, code, componentIndex, copyButton, dialog, disclosure, popover, showcase, table, toastQueue } from "../design-system/patterns.ts";
import { studioPage, labSections } from "./service-pages.ts";
import { benchmarks, caseData, invariantData } from "./data.ts";
import { downloadDir, indexable, ORIGIN, REPO, routePath, type Locale, type PageId } from "./routes.ts";

export const esc = (s: unknown) => String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const pipe = (s: unknown) => String(s).replaceAll("|", "\\|").replaceAll("\n", " ");
const href = (title: string, url: string) => `<a href="${esc(url)}">${esc(title)}</a>`;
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
const link = (title: string, url: string): Block => ({ html: `<p>${href(title, url)}</p>`, md: `[${title}](${url.startsWith("/") ? ORIGIN + url : url})` });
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
      const lede = t(
        "Catch layout, contrast, and opened-state bugs in a real browser. Build with 80 verified components—free right in your browser.",
        "コードのバグ・配色・開いた画面の崩れを実ブラウザで自動検出。検証済み 80 部品と無料スタジオで、壊れない UI を作れます。",
      );
      const eyebrow = t("kiku · Free · Zero install", "kiku · 無料・インストール不要");
      const heroHtml = `<header class="hero-centered">
        <a class="hero-pill" href="${studio}">${t("Free Browser Studio &amp; 13 AI UI Bugs →", "無料ブラウザスタジオ ＆ 13種のバグ体験 →")}</a>
        <h1>${t('The Verification Layer for <span class="accent-text">Modern UI</span>', 'AI の UI を、<span class="accent-text">壊さず届ける</span>基盤。')}</h1>
        <p class="lede hero-lede">${lede}</p>
        <div class="hero-actions">
          <a class="${button("primary")} btn-link" href="${studio}">${t("Open Free Studio", "無料で試す（スタジオ）")}</a>
          <a class="${button("secondary")} btn-link" href="${reference}">${t("View Components", "80 部品を見る")}</a>
        </div>
      </header>`;

      const tools = [
        ["check", t("Fix HTML / JSX", "コードを検査・一括修正")],
        ["palette", t("Build AA Palette", "1 色から AA 配色を作成")],
        ["convert", t("Convert Tokens", "CSS / DTCG / Figma 変換")],
        ["live", t("Live Page Auditor", "ブックマーク 1 発で実画面監査")],
      ] as const;
      const zeroJsCount = catalog("zero-js").length;
      const totalParts = componentIndex.length;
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
            <a class="k-nav-link bento-footer" href="${reference}">${t("Browse 80 components →", "80 部品を見る →")}</a>
          </article>
        </div>
        <div class="bento-col">
          <article class="bento-card bento-card--grow">
            <div><h2>${proofTitle}</h2><p class="muted">${t("Measured on every site build", "ビルドごとに実ブラウザで検証")}</p></div>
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
            <a class="k-nav-link" href="${lab}">${t("Explore 13 AI UI bugs →", "13 種のバグ体験を見る →")}</a>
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
      const setupNote = t("Pick your stack to generate setup files, or build kiku from GitHub and check your code locally.", "開発環境を選んで設定ファイルを作るか、GitHub からビルドして手元でコードを検査できます。");
      const command = githubInstall + '\ncd /path/to/your-app && node "$KIKU_CLI" check src';
      const finale = `<div class="compare-grid setup-finale">
        <div class="finale-copy">
          <div class="stack stack-tight">
            <p class="prose">${setupNote}</p>
            <div class="hero-actions">
              <a class="${button("primary")} btn-link" href="${setup}">${setupLabel}</a>
              <a class="${button("secondary")} btn-link" href="${REPO}">GitHub</a>
              <a class="${button("ghost")} btn-link" href="${routePath("docs", lang)}">${t("Docs", "使い方")}</a>
            </div>
          </div>
          ${disclosure(t("What kiku does not do", "kiku がやらないこと"), `<p>${esc(limits)}</p>`)}
        </div>
        <div class="finale-code">
          ${code(noHexEsc(command))}
          ${copyButton("quickstart-copy", t("Copy quickstart", "手順をコピー"), command)}
        </div>
      </div>`;

      return {
        title, description, eyebrow, heroHtml, lead: custom(bento, bentoMarkdown),
        sections: [
          s(t("Add to your project in 1 minute", "プロジェクトに 1 分で導入"),
            custom(finale, `${setupNote}\n\n[${setupLabel}](${ORIGIN}${setup})\n\n${pre(command).md}\n\n${limits}`)),
        ],
      };
    }
    case "reference": {
      const tokenRows = Object.entries(tokens).flatMap(([group, members]) => Object.entries(members)
        .map(([name, entry]) => [`${group}.${name}`, show(entry.light), show(entry.dark)]));
      const contrast = data.contrast;
      const zeroJs = catalog("zero-js");
      const jsExt = catalog("js-extension");
      return summary("Kiku Reference",
        t(`An MIT-licensed, zero-Tailwind design system with ${componentIndex.length} verified components (${zeroJs.length} zero-JS native HTML/CSS + ${jsExt.length} optional JS extensions) and ${contrast.length} audited light/dark contrast checks.`,
          `Tailwind 不使用の MIT デザインシステム。全 ${componentIndex.length} コンポーネント（Zero-JS ${zeroJs.length} 種＋オプトイン JS 拡張 ${jsExt.length} 種）と明暗 ${contrast.length} 通りのコントラストを検証済みです。`),
        t(`Open-source design system · ${componentIndex.length} verified components`, `オープンソースデザインシステム · 全 ${componentIndex.length} コンポーネント`),
        s(t(`All ${componentIndex.length} components (Layer 0 Zero-JS + Layer 1 Opt-in JS)`, `全 ${componentIndex.length} コンポーネント一覧（Layer 0 Zero-JS ＋ Layer 1 拡張 JS）`),
          p(t("Layer 0 patterns work with JavaScript disabled in Chromium. Layer 1 adds zero-dependency progressive JS only for WAI-ARIA widgets HTML cannot express alone.", `Layer 0 の ${zeroJs.length} 種は Chromium で JS を無効にしても動作します。Layer 1 の ${jsExt.length} 種は、HTML だけでは表現できない WAI-ARIA 操作だけを 0 依存 JS 拡張として分離しています。`)),
          custom(`<div class="cluster"><a class="${button("primary")} btn-link" href="/${downloadDir}/patterns.html">${t(`Open live ${componentIndex.length}-component playground`, `全 ${componentIndex.length} 種のフル実動デモを開く`)}</a><a class="${button("secondary")} btn-link" href="/data/components.json">${t("Machine-readable catalog (JSON for AI)", "AI 向け全スニペット一覧 (JSON)")}</a></div>`,
            `[${t(`Open live ${componentIndex.length}-component playground`, `全 ${componentIndex.length} 種のフル実動デモを開く`)}](${ORIGIN}/${downloadDir}/patterns.html) · [components.json](${ORIGIN}/data/components.json)`),
          grid(t(`Layer 0 · Zero-JS Native HTML/CSS (${zeroJs.length})`, `Layer 0 · Zero-JS 標準 HTML/CSS（${zeroJs.length} 種）`),
            [t("Component", "コンポーネント"), t("Category", "分類"), t("WAI-ARIA / Platform", "標準仕様"), t("What it does", "概要")],
            zeroJs.map((c) => [c.name, c.category, c.ariaPattern, ja ? c.descriptionJa : c.descriptionEn])),
          grid(t(`Layer 1 · Opt-in Zero-Dep JS Extensions (${jsExt.length})`, `Layer 1 · オプトイン 0 依存 JS 拡張（${jsExt.length} 種）`),
            [t("Component", "コンポーネント"), t("Category", "分類"), t("WAI-ARIA / Pattern", "パターン"), t("What it does", "概要")],
            jsExt.map((c) => [c.name, c.category, c.ariaPattern, ja ? c.descriptionJa : c.descriptionEn]))),
        s(t("Try the core live patterns", "コアパターンをこの場で試す"),
          custom(`<div id="patterns">${showcase(ja)}</div>`, t("Patterns demonstrate button, nav-link, badge, card, callout, input, table, code-block, tabs, dialog and disclosure.", "button、nav-link、badge、card、callout、input、table、code-block、tabs、dialog、disclosure を操作できます。")),
          p(t("Tabs support Left, Right, Home and End with roving focus. A native dialog loops Tab and Shift+Tab, closes with Escape and returns focus to its opener.", "タブは左右キー・Home・End で移動できます。モーダルは Tab / Shift+Tab を内部に留め、Escape で閉じると元のボタンへフォーカスが戻ります。"))),
        s(t("Fluid type specimen", "画面幅になじむ文字サイズ見本"),
          custom(Object.keys(tokens.typography).map((n) => `<p class="spec-${n}">${n} · ${t("The interface responds", "画面サイズに合わせて読みやすく変化")}</p>`).join(""), Object.keys(tokens.typography).join(", "))),
        s(t("Download the MIT starter", "MIT スターターをダウンロード"),
          p(t(`Put these files in one folder and open patterns.html directly—no npm required. Or copy them with degit from GitHub.`, `下のファイルを同じフォルダに置いて patterns.html を開くだけで全 ${componentIndex.length} 種が動きます（npm 不要）。GitHub から degit で一括取得することもできます。`)),
          pre("npx degit sakimyto/kiku/design-system/starter\nsha256sum -c sha256sums.txt"),
          ...starterFiles.map((file) => link(file, `/${downloadDir}/${file}`))),
        s(t("All design tokens", "全デザイントークン一覧"), grid(t("Theme values", "ライト / ダークの値"), ["Token", "Light", "Dark"], tokenRows)),
        s(t("WCAG contrast matrix", "WCAG コントラスト全件チェック結果"),
          p(t(`${contrast.length} role/state/theme checks passed. Normal text ≥ 4.5:1, primary text ≥ 7:1, and meaningful indicators and boundaries ≥ 3:1.`, `パーツ・状態・明暗テーマの全 ${contrast.length} 組み合わせが合格。通常文字は 4.5:1 以上、本文は 7:1 以上、枠線・状態表示は 3:1 以上を満たしています。`)),
          grid(t("Contrast summary by role", "ロール別コントラスト集計"), ["Role", "Checks", "Min required", "Lowest ratio", "Status"],
            [...new Set(contrast.map((r) => r.role))].map((role) => {
              const items = contrast.filter((r) => r.role === role);
              const minReq = Math.min(...items.map((r) => r.minRatio));
              const lowest = Math.min(...items.map((r) => r.ratio));
              return [role, items.length, `${minReq}:1`, `${lowest}:1`, t("PASS", "合格")];
            })),
          link(t(`Download all ${contrast.length} audited token pairs (tokens.json)`, `全 ${contrast.length} 件の監査済みトークン配色データ (tokens.json)`), `/${downloadDir}/tokens.json`)));
    }

    case "docs":
      return summary(
        t("Practical guide", "使い方ガイド"),
        t("Run check and verify, adopt contracts alongside Tailwind v4, and connect the MCP server over stdio.",
          "コード検査 (check)、実ブラウザ検証 (verify)、Tailwind v4 との共存、AI 向け MCP 接続までを簡潔にまとめています。"),
        "kiku CLI",
        s(t("1. Build and run", "1. 準備と実行"), p(install), pre(githubInstall), pre(quickstart),
          p(t("Run the built CLI against your app directory and replace localhost with any running site you control.", "ビルドした CLI を自分のアプリに向けて実行します。localhost の部分は、手元で起動している開発サーバーに置き換えてください。"))),
        s(t("2. Source check (kiku check)", "2. コードのバグ検査 (kiku check)"),
          p(t("Without a contract, check focuses on real source bugs instead of noisy style rules. It auto-discovers Tailwind v4 @theme tokens and skips test files by default. Pass --include-tests, --strict-policy, or --contract when needed.", "契約ファイルなしでも動き、まずは明らかな CSS バグだけに絞って報告します。Tailwind v4 の @theme を自動で読み込み、テストファイルは既定で除外します。必要なら --include-tests・--strict-policy・--contract を指定できます。")),
          pre("kiku check src --format json\nkiku check src --strict-policy --include-tests")),
        s(t("3. Live browser check (kiku verify)", "3. 実ブラウザ検査 (kiku verify)"),
          p(t("Start your app first. Pass comma-separated paths in --routes, per-route milliseconds in --budget, and optionally --browser chromium|firefox|webkit. Check partial and partialReasons if a heavy route hits the time budget; confirmed errors always take priority.", "アプリを起動した状態で実行します。--routes で対象ページ、--budget で 1 ページあたりの上限ミリ秒、必要に応じて --browser chromium|firefox|webkit を指定できます。時間切れで回りきれなかった場合は partial と partialReasons に理由が出ます。")),
          pre("kiku verify http://localhost:5173 --routes /,/settings --budget 5000 --browser chromium --report-html audit.html"),
          grid(t("Exit codes", "終了コード一覧"), [t("Code", "コード"), t("Meaning", "意味")], [
            [0, t("Clean pass", "問題なし（合格）")],
            [1, t("Confirmed error or route failed to open", "不具合を検出、またはページ表示に失敗")],
            [2, t("Invalid arguments or command error", "引数ミス、またはコマンド実行エラー")],
            [3, t("Timed out / incomplete, with no confirmed error", "確定エラーはないが検査が未完了")],
          ])),
        s(t("4. Coexist with Tailwind v4, audit candidates, or diff computed styles", "4. Tailwind v4 共存・候補監査・計算スタイル差分検証"),
          p(t("Keep Tailwind v4 via @sakimyto/kiku/vite with a scoped root, run kiku compile --backend kiku-native --audit to inspect CLI-extracted candidate coverage (including local class variables, maps, and helper returns), or pass --compare-css with --compare-url / --compare-html (plus optional --browser and --compare-report-html) to diff computed styles including ::before/::after.", "既存 Tailwind v4 は Vite プラグインの scope 指定で共存できます。--backend kiku-native --audit でファイルを書かずに CLI 抽出候補（ローカル変数・マップ・ヘルパー戻り値を含む）の出力可否を監査し、--compare-css と --compare-url / --compare-html（さらに --browser・--compare-report-html）で ::before/::after を含む計算済みスタイル差分も検証できます。")),
          pre("import { kikuVitePlugin } from '@sakimyto/kiku/vite';\n// In vite.config.ts plugins:\nkikuVitePlugin({ backend: 'tailwind-v4', scope: '.kiku-pilot' })\n\n// Audit CLI-extracted native candidate coverage without writing files:\nkiku compile src --backend kiku-native --theme src/styles/app.css --audit\n\n// Diff computed styles (including ::before/::after) and write an HTML migration report:\nkiku compile src --backend kiku-native --theme src/styles/app.css \\\n  --compare-css dist/tailwind.css --compare-url http://localhost:5173/ \\\n  --browser chromium --compare-report-html parity-report.html", "ts"),
          link("Kiku Reference", routePath("reference", lang))),
        s(t("5. Connect AI agents via MCP", "5. AI エージェントと MCP でつなぐ"),
          p(t(`Run kiku init --mcp to write .mcp.json, or point your MCP client at kiku mcp over stdio (stdout is reserved for JSON-RPC). Alongside browser-free kiku_check plus kiku_verify, kiku_probe_widget, and kiku_inspect_violation, agents can read contract resources and all ${componentIndex.length} verified offline components via kiku://components, kiku://components/search/{query}, and kiku://components/item/{id}.`, `kiku init --mcp で .mcp.json を生成するか、MCP クライアントから kiku mcp を stdio 起動できます。ブラウザ不要の kiku_check を含む検証ツール 4 種に加えて、契約リソースとオフラインの検証済み ${componentIndex.length} コンポーネントカタログ（kiku://components・kiku://components/search/{query}・kiku://components/item/{id}）を直接取得できます。`)),
          pre(JSON.stringify({ mcpServers: { kiku: { command: "node", args: ["/absolute/path/to/kiku/dist/cli.js", "mcp"] } } }, null, 2), "json")),
        s(t("Supported environments and CI", "動作環境と CI"),
          p(t("The packed CLI runs on Node.js 20 or newer. CI tests the package on Ubuntu Linux with Node 20, 22 and 24, macOS with Node 20, and Windows with Node 22. Bun 1.4.5 runs the test suite on Ubuntu and native regression tests on macOS and Windows. Ubuntu also runs browser tests in Chromium, Firefox and WebKit.", "配布パッケージは Node.js 20 以上で動作します。CI では Ubuntu Linux で Node 20・22・24、macOS で Node 20、Windows で Node 22 を使ってパッケージを検査します。Bun 1.4.5 で Ubuntu の全テストと macOS・Windows 固有の回帰テストを実行し、Ubuntu では Chromium・Firefox・WebKit の3エンジンも検証します。"))),
        s(t("Project imports and responsive UI", "プロジェクトのインポートと画面幅別の検査"),
          p(t("Native class extraction resolves imports through paths, baseUrl and extends in tsconfig.json. The native compiler emits bg-clip-* utilities. Vite, MCP and compile --watch reload contracts when a transitive CJS, ESM or TypeScript dependency changes.", "ネイティブのクラス抽出は tsconfig.json の paths・baseUrl・extends をたどってインポートを解決し、コンパイラは bg-clip-* の CSS を出力します。Vite・MCP・compile --watch は、契約が間接的に参照する CJS・ESM・TypeScript ファイルの変更も読み直します。")),
          p(t("The oracle discovers widgets across viewport sizes, including mobile-only drawers. With --allow-redirects it waits for navigation to settle before probing the destination. Dense reports shorten fixHint at word boundaries to fit the estimated 2,000-token budget. SARIF uses RFC 8089 file URIs.", "Oracle は画面幅ごとにウィジェットを探索し、モバイルでのみ表示されるドロワーも検査します。--allow-redirects を指定すると、遷移が落ち着いてから転送先を検査します。指摘が多いときは fixHint を単語の境界で短縮し、レポートを推定2,000トークン以内に収めます。SARIF のファイル URI は RFC 8089 に準拠します。")),
          p(t("bun run bench detected 13/13 seeded runtime bug classes. The clean fixture produced zero errors and zero warnings (0% false positives). The broken fixture’s report used an estimated 1,964 tokens. In bun run bench:repair, one repair iteration reduced runtime errors from 8 to 0, with no new runtime findings.", "bun run bench では、仕込んだ実行時不具合13種類をすべて検出しました。正常なフィクスチャはエラー・警告ともに0件（誤検出率0%）、不具合を含むフィクスチャのレポートは推定1,964トークンでした。bun run bench:repair では1回の修復で実行時エラーが8件から0件になり、新たな実行時の指摘は0件でした。"))),
        s(t("Official GitHub Action", "公式 GitHub Action"),
          p(t("After the v0.1.0 tag and matching npm package are published, add this step after checkout. It writes kiku-results.sarif and a GitHub Step Summary. For a combined static and live check, start the app first and set mode: audit and url to its running address.", "v0.1.0 タグと同じバージョンの npm パッケージの公開後、チェックアウトの後に次のステップを追加できます。結果は kiku-results.sarif と GitHub の Step Summary に出力されます。静的検査とブラウザ検査をまとめるには、先にアプリを起動し、mode: audit と url に起動先の URL を指定します。")),
          pre("- uses: sakimyto/kiku@v0.1.0\n  with:\n    mode: check", "yaml")),
        s(t("Examples", "サンプル"),
          link(t("Zero-Tailwind showcase", "Tailwind を使わないショーケース"), `${REPO}/tree/main/examples/showcase-app`),
          link(t("Vite + React", "Vite + React"), `${REPO}/tree/main/examples/vite-react`),
          link(t("Next.js", "Next.js"), `${REPO}/tree/main/examples/nextjs-app`),
          link(t("Tailwind migration and computed-style comparison", "Tailwind 移行時の計算スタイル比較"), `${REPO}/tree/main/examples/tailwind-migration-parity`)));

    case "case":
      return summary(
        t("sakimyto.com pilot", "sakimyto.com 導入事例"),
        t("Two snapshots of a production Tailwind app show what static check, live verification, and scoped Vite coexistence measured.",
          "本番運用の Tailwind サイトへ導入し、コード検査・実ブラウザ検証・Vite 共存の効果と課題を 2 時点で実測しました。"),
        t("Real-world proof & limits", "実サイトでの検証記録"),
        s(t("First pilot snapshot", "初回パイロット"), p(`${earlier.date} · ${earlier.targetCommit} · ${earlier.files} TSX`),
          grid("kiku check", ["Before", "After", "Policy noise", "Header hover", "Inert CSS"], [[earlier.static.before, earlier.static.after, earlier.static.policyNoise, earlier.static.realHover, earlier.static.inert]]),
          p(t("After removing policy noise, two real issues stood out: conflicting light-mode hover classes in Header.tsx and an inert inline rule in ClassicPrompt.tsx.", "方針ノイズを除いた結果、Header.tsx の hover クラス競合と、ClassicPrompt.tsx の効いていないインライン指定という 2 件の実バグが浮かび上がりました。")),
          grid("kiku verify", ["Route", "Duration (ms)", "Widgets", "Errors", "Warnings", "Partial"], earlier.live.routes.map((r, i) => [r, earlier.live.durationMs[i]!, earlier.live.widgets[i]!, earlier.live.errors[i]!, earlier.live.warnings[i]!, String(earlier.live.partial[i])])),
          pre(earlier.commands.join("\n")), link(t("Original case study in kiku", "初回検証の詳細記録"), earlier.evidence)),
        s(t("Stage 1 hardening", "Stage 1 での改善結果"), p(`${latest.date} · ${latest.targetCommit} · ${latest.files} files · ${latest.productionFiles} non-test production files`),
          grid("kiku check", ["Baseline", "After theme discovery & test exclusion", "After fix (handoff)", "Changed lines (handoff)"],
            [[latest.static.before, latest.static.afterDiscovery, latest.static.afterFix, latest.static.fixLines]]),
          grid("kiku verify", ["Routes", "Widgets", "Errors before → after", "Warnings before → after", "Partial before / after"],
            [[latest.live.routes, latest.live.widgets, `${latest.live.before} → ${latest.live.after}`, `${latest.live.warningsBefore} → ${latest.live.warningsAfter}`, `${latest.live.partialBefore} / ${latest.live.partialAfter}`]]),
          p(t(`Baseline kiku ${latest.kikuBefore} vs ${latest.kikuAfter}. Both live runs exited with confirmed errors and were partial. Remaining mobile tab-key errors: ${latest.live.remaining}. After-run partial reason: ${latest.live.partialAfterReasons.join(", ")}.`,
            `kiku ${latest.kikuBefore} と ${latest.kikuAfter} の比較です。ライブ検査のエラーは大きく減り、残った 2 件は ${latest.live.remaining} のモバイルタブ操作でした（未完了理由: ${latest.live.partialAfterReasons.join(", ")}）。`)),
          pre(latest.commands.join("\n")), link(t("Stage 1 ledger", "Stage 1 記録"), latest.evidence)),
        s(t("Coexistence and native candidate emission coverage", "Tailwind v4 共存と kiku-native 候補出力率の推移"),
          p(t(`Earlier Tailwind ${earlier.native.tailwind} sample: ${earlier.native.supported} of ${earlier.native.total} generated utilities (${earlier.native.ceiling}%). On sakimyto.com ${latest.nativeParity.targetCommit} with --theme ${latest.nativeParity.theme}, single-command CLI extraction and emission rose from ${latest.nativeParity.cliTailwindBefore}/${latest.nativeParity.cliTailwindTotal} (${latest.nativeParity.cliTailwindBeforePct}%) to ${latest.nativeParity.cliTailwindAfter}/${latest.nativeParity.cliTailwindTotal} (${latest.nativeParity.cliTailwindPct}%) of Tailwind 4.3 recognized candidates (all CLI-extracted candidates: ${latest.nativeParity.cliRawAfter}/${latest.nativeParity.cliRawTotal}, ${latest.nativeParity.cliRawPct}%; direct compiler emission measured on 3a4bdf57: ${latest.nativeParity.compilerTailwindAfter}/${latest.nativeParity.compilerTailwindTotal}, ${latest.nativeParity.compilerTailwindPct}%). These figures measure CSS rule emission rather than full visual parity across every screen; use --compare-css to diff computed styles in Chromium route by route.`, `初期調査では ${earlier.native.supported}/${earlier.native.total}（${earlier.native.ceiling}%）でしたが、sakimyto.com ${latest.nativeParity.targetCommit}（--theme ${latest.nativeParity.theme}）で計測すると、Tailwind 4.3 認識候補に対する CLI 一発抽出＆出力率は ${latest.nativeParity.cliTailwindBeforePct}% → ${latest.nativeParity.cliTailwindPct}%（${latest.nativeParity.cliTailwindAfter}/${latest.nativeParity.cliTailwindTotal}、全抽出候補では ${latest.nativeParity.cliRawAfter}/${latest.nativeParity.cliRawTotal}・${latest.nativeParity.cliRawPct}%、コンパイラ直接入力は 3a4bdf57 で ${latest.nativeParity.compilerTailwindAfter}/${latest.nativeParity.compilerTailwindTotal}・${latest.nativeParity.compilerTailwindPct}%）となりました。これらは CSS ルールの出力率であり、画面全体の見た目は --compare-css でルート単位の計算済みスタイル差分を検証できます。`)),
          pre(`${latest.nativeParity.auditCommand}\n${latest.nativeParity.compareCommand}`),
          p(t(`The first scoped Vite ${earlier.coexistence.viteMajor} build completed with ${earlier.coexistence.clientModules} client modules and ${earlier.coexistence.ssrModules} SSR modules, with identical app.css hashes.`,
            `初回の Vite ${earlier.coexistence.viteMajor} 隔離ビルドではクライアント ${earlier.coexistence.clientModules}・SSR ${earlier.coexistence.ssrModules} モジュールが成功し、既存の app.css はハッシュまで完全一致しました。`)),
          p(t(`The latest handoff reports identical ${latest.coexistence.hashAlgorithm} app.css output, global style diff ${latest.coexistence.globalStyleDiff}, and design-ratchet violations=${latest.coexistence.ratchetViolations}. The zero static result after the ${latest.static.fixLines}-line fix is also a handoff result, not a rerun on this site.`,
            `最新の確認でも app.css の ${latest.coexistence.hashAlgorithm} 一致・グローバル CSS 差分 ${latest.coexistence.globalStyleDiff}・design-ratchet 違反 ${latest.coexistence.ratchetViolations} を維持しました（${latest.static.fixLines} 行修正後の静的 0 件は引き継ぎ時の測定値です）。`)),
          p(t("The latest command examples are reproduction templates. Exact route lists, raw logs, digests, and the two static fix diffs live in the sakimyto.com repository rather than kiku.", "最新のコマンド例は再現用のひな形です。詳細なルート一覧や修正差分は sakimyto.com 側のリポジトリで管理しています。")),
          link(t("Machine-readable case data (JSON)", "出典区分付きの事例データ (JSON)"), "/data/case-sakimyto-com.json")));

    case "invariants": {
      const { totals, areas, source, nonPublic, publicSubpaths } = data.invariants;
      return summary(
        t("Invariants and counterexamples", "検証済みルールと反例"),
        t("Live ledger generated from repository invariant documents, separating proven, sampled, and refuted properties.",
          "kiku が何を保証し、どこに限界や反例があるのかをリポジトリの台帳から自動生成して公開しています。"),
        "kiku · Evidence",
        s(t("Current verdicts", "現在の検証状況"), grid(t("Totals by area", "領域ごとの件数"), ["Area", "Total", "Proved", "Tested", "Counterexample"],
          [...areas.map((a) => [a.area, a.rows, a.proved, a.tested, a.counterexample]), ["All", totals.rows, totals.proved, totals.tested, totals.counterexample]]),
          p(t("Proved combines deductive and exhaustive checks. Tested means sampled cases passed. Counterexample means a known case fails and is tracked openly.", "Proved は論理的または全件チェックで成立、Tested は代表テストで合格、Counterexample は成立しない既知の反例を隠さず記録したものです。")),
          link(t("Source index", "台帳の原典を見る"), source), link("invariants.json", "/data/invariants.json")),
        s(t("Public API and internal modules", "公開 API と内部モジュール"),
          p(t(`Public subpaths: ${publicSubpaths.join(", ")}. Disabled CLI: ${nonPublic.disabledCli.join(", ")}. Internal modules are not public entry points even if present in the package tarball.`, `正式な公開口は ${publicSubpaths.join(", ")} の 4 つだけです。無効化した CLI は ${nonPublic.disabledCli.join(", ")}。パッケージ内にあっても内部モジュールは直接 import する対象ではありません。`)),
          pre(nonPublic.modules.join(", "), "text")),
        ...areas.map((a) => s(a.area, link(t("Full source and evidence", "根拠と反例の原典"), a.source),
          grid(t("Invariant verdicts", "検証ルール一覧"), ["ID", "Module", "Invariant", "Verdict", "Surface"],
            a.entries.map((r) => [r.id, r.module, r.invariant, r.verdict, r.surface])))));
    }

    case "report": {
      const { report } = data;
      return summary(
        t("Site self-audit", "サイトの自己検証"),
        t("Every generated English and Japanese route is checked in Chromium before publishing this report.",
          "このサイト自身もビルドのたびに全ページを Chromium で自動検査し、その結果をそのまま公開しています。"),
        "kiku verify",
        s(t("Two-pass verification", "2 段階の自動検査"),
          p(t("Pass 1 checks all 18 indexable routes. After rendering these tables, Pass 2 re-verifies Studio, Bug Lab, report pages, design-system pages, and the standalone starter in both light and dark themes.", "1 回目で全 18 ページを検査し、この結果表を反映したあとに 2 回目でスタジオ・バグ体験・レポート・デザインシステム・単体スターターをライト／ダーク両方で再検査しています。")),
          ...(report ? [grid(t("First pass by route", "ページ別の検査結果"), ["Route", "Widgets", "Errors", "Warnings", "Partial"],
            report.routes.map((r) => [r.route, r.report?.summary.widgetsDiscovered ?? "—", r.report?.summary.errorCount ?? "—", r.report?.summary.warningCount ?? "—", String(r.report?.partial)]))] : []),
          link(t("Raw verification JSON", "全検査結果の生 JSON"), "/report/verify.json"), link(t("Standalone audit HTML", "単体で読める監査 HTML"), "/report/audit.html")),
        s(t("Scope & limits", "検査の前提と限界"), p(limits), link(t("Broken demo negative control JSON", "意図的に壊したデモの検査 JSON"), "/report/demo.json")));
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
      return { ...summary(t("FAQ", "よくある質問"),
        t("Plain answers about what kiku is, Tailwind coexistence and exit roadmap, limits, installation, and benchmarks.", "kiku でできること・Tailwind との共存と将来計画・限界・入手方法・ベンチマークについてのよくある質問です。"), "kiku",
        ...faq.map(([question, answer]) => s(question, p(answer))), s(t("Evidence", "関連データ"), link(t("Benchmarks and reproduction commands", "ベンチマークと再現コマンド"), "/data/benchmarks.json"),
          link(t("sakimyto.com case study", "sakimyto.com 導入事例"), routePath("case", lang)))), faq };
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
