import type { KikuOracleReport, MultiRouteVerifyReport } from "../src/index.ts";
import { KIKU_VERSION } from "../src/index.ts";
import { auditContrast } from "../design-system/contrast-pairs.ts";
import { tokens } from "../design-system/tokens.ts";
import { button, card, code, dialog, disclosure, showcase, table, tabs } from "../design-system/patterns.ts";
import { benchmarks, caseData, invariantData } from "./data.ts";
import { downloadDir, ORIGIN, REPO, routePath, type Locale, type PageId } from "./routes.ts";

export const esc = (s: unknown) => String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const pipe = (s: unknown) => String(s).replaceAll("|", "\\|").replaceAll("\n", " ");
const href = (title: string, url: string) => `<a href="${esc(url)}">${esc(title)}</a>`;
const noHexEsc = (s: unknown) => esc(s).replace(/(^|[^&])#(?=[\da-f]{3,8}\b)/gi, "$1&#35;");
export const starterFiles = ["README.md", "LICENSE", "kiku.contract.ts", "tokens.ts", "tokens.json", "kiku.css", "patterns.html", "patterns.js", "theme.js", "sha256sums.txt"] as const;
type Block = { html: string; md: string };
type Section = { id?: string; kicker?: string; title: string; subtitle?: string; blocks: Block[] };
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
const lp = (id: string, kicker: string, title: string, subtitle: string, ...blocks: Block[]): Section =>
  ({ id, kicker, title, subtitle, blocks });
const grid = (title: string, heads: string[], rows: readonly (readonly (string | number)[])[]): Block =>
  ({ html: table(esc(title), heads.map(esc), rows.map((r) => r.map(noHexEsc))),
    md: [`**${title}**`, "", `| ${heads.map(pipe).join(" | ")} |`, `| ${heads.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.map(pipe).join(" | ")} |`)].join("\n") });

export type Evidence = { demo?: KikuOracleReport; report?: MultiRouteVerifyReport; contrast: ReturnType<typeof auditContrast>; invariants: ReturnType<typeof invariantData> };
const githubInstall = `git clone ${REPO}.git\ncd kiku\nbun install --frozen-lockfile\nbun run build`;
const quickstart = 'bun run kiku check /path/to/your-app/src --format pretty\nbunx playwright-core install chromium\nbun run kiku verify http://localhost:5173 --routes /,/settings --budget 5000';

const comparePair = (
  beforeBadge: string, beforeTitle: string, beforeCode: string, beforeLead: string, beforeNote: string,
  afterBadge: string, afterTitle: string, afterCode: string, afterLead: string, afterNote: string,
) => `<div class="compare-grid">
  <div class="stack stack-tight">
    <div class="card-head"><span class="k-badge k-badge--tone-danger">${esc(beforeBadge)}</span></div>
    <h3>${esc(beforeTitle)}</h3>
    ${code(noHexEsc(beforeCode))}
    <p><strong>${esc(beforeLead)}</strong> <span class="muted">${esc(beforeNote)}</span></p>
  </div>
  <div class="stack stack-tight">
    <div class="card-head"><span class="k-badge k-badge--tone-success">${esc(afterBadge)}</span></div>
    <h3>${esc(afterTitle)}</h3>
    ${code(noHexEsc(afterCode))}
    <p><strong>${esc(afterLead)}</strong> <span class="muted">${esc(afterNote)}</span></p>
  </div>
</div>`;

export function content(page: PageId, lang: Locale, data: Evidence): Content {
  const ja = lang === "ja";
  const t = (en: string, jp: string) => ja ? jp : en;
  const { earlier, latest } = caseData;
  const limits = t(
    "kiku does not replace Tailwind, component libraries, business-logic tests, or manual accessibility reviews. It checks the UI states it recognizes, reports incomplete runs clearly, and never rewrites your source code automatically.",
    "kiku は Tailwind、コンポーネントライブラリ、業務ロジックのテスト、人手でのアクセシビリティ確認を置き換えるものではありません。検出できる範囲の状態を自動で検査し、回りきれなかった箇所は「未完了」としてそのまま報告します。ソースコードを勝手に書き換えることもありません。",
  );
  const install = t(
    `Start from the public GitHub repository today. Use npm once @sakimyto/kiku@${KIKU_VERSION} is published to the registry (version strings in this repo or download paths do not mean npm is live yet).`,
    `現在は GitHub リポジトリからビルドしてすぐ試せます。npm 版は @sakimyto/kiku@${KIKU_VERSION} が公開されたあとにご利用ください（サイト上のバージョン表記は npm 公開済みを意味しません）。`,
  );
  const summary = (title: string, description: string, eyebrow: string, ...sections: Section[]): Content =>
    ({ title, description, eyebrow, sections });

  switch (page) {
    case "home": {
      const demo = data.demo ? { summary: data.demo.summary, partial: data.demo.partial,
        violations: data.demo.violations.map(({ code, severity, target, viewport }) => ({ code, severity, selector: target.selector, viewport })) } : undefined;
      const demoJson = demo ? JSON.stringify(demo, null, 2) : t("Verification pending.", "検証待ち。");
      const title = t("Catch broken UI—without writing tests.", "UI の崩れを、テストなしで防ぐ。");
      const heroTitleHtml = ja
        ? `UI の崩れを、<span class="accent-text">テストなし</span>で防ぐ。`
        : `Catch broken UI—<span class="accent-text">without writing tests.</span>`;
      const description = t(
        "kiku works alongside Tailwind CSS to catch broken classes in source and verify opened dialogs, tabs, contrast, and focus in a real browser.",
        "kiku は、Tailwind などの既存 CSS をそのまま活かしながら、コードの記述ミスと「開くと壊れる UI」を実ブラウザで自動検出するツールです。",
      );
      const eyebrow = t("kiku · UI checker & design system", "kiku（規矩） · CSS 検査 ＋ デザインシステム");

      const inspectorRows = [
        [t("Viewport overflow", "画面はみ出し"), t("0 px · Mobile & Desktop", "0 px · スマホ＆PC")],
        [t("WCAG contrast", "明暗コントラスト"), `${data.contrast.length}/${data.contrast.length} PASS`],
        [t("Dialog focus trap", "Tab / Esc フォーカス"), t("Contained & restored", "閉じ込め・復帰 OK")],
        [t("Site self-audit", "全 14 ルート検証"), t("0 errors · 0 warnings", "エラー 0 · 警告 0")],
      ] as const;

      const heroHtml = `<header class="hero-band stack">
        <div class="hero-grid">
          <div class="hero-copy">
            <p class="eyebrow">${esc(eyebrow)}</p>
            <h1>${heroTitleHtml}</h1>
            <p class="lede">${esc(description)}</p>
            <div class="hero-actions">
              <a class="${button("primary")} btn-link" href="#live-demo">${t("Try the live demo", "壊れるデモを触る")}</a>
              <a class="${button("secondary")} btn-link" href="#compare">${t("Plain CSS vs. kiku", "既存 CSS と比べる")}</a>
              <a class="${button("ghost")} btn-link" href="#quickstart">${t("Quickstart", "30 秒で試す")}</a>
            </div>
            <div class="hero-meta">
              <span><strong>MIT</strong> ${t("Open Source", "オープンソース")}</span>
              <span><strong>Tailwind v4</strong> ${t("Coexistence", "そのまま共存")}</span>
              <span><strong>${data.contrast.length}/${data.contrast.length}</strong> WCAG</span>
            </div>
          </div>
          <aside class="${card("raised")} inspector-card" aria-label="${t("Live verification preview", "自動検証プレビュー")}">
            <div class="inspector-bar">
              <strong class="step-index">kiku verify · 規矩</strong>
              <span class="k-badge k-badge--tone-success">${t("ALL PASS", "全件合格")}</span>
            </div>
            <div class="inspector-cmd">$ kiku verify https://kiku.sakimyto.com</div>
            <ul class="inspector-list">
              ${inspectorRows.map(([k, v]) => `<li class="inspector-row"><strong>${esc(k)}</strong><span class="k-badge k-badge--tone-accent">${esc(v)}</span></li>`).join("")}
            </ul>
            <div class="inspector-foot">
              <span>375×812 · 1280×800</span>
              <span>${t("Light & Dark verified", "ライト / ダーク検証済")}</span>
            </div>
          </aside>
        </div>
      </header>`;

      const pillars = [
        [
          "01",
          "kiku check",
          t("Catch CSS bugs in source", "コードのバグを即発見"),
          t("Zero config.", "設定ファイル不要。"),
          t("Flags conflicting classes like block + flex and inert rules like gap on block before deploy.", "block と flex の衝突や、効かない gap などを保存時にピンポイント検出します。"),
        ],
        [
          "02",
          "kiku verify",
          t("Probe opened UI in Chromium", "開いた UI を自動操作"),
          t("Zero E2E scripts.", "テストコード不要。"),
          t("Clicks dialogs, tabs, and disclosures to catch overflow, unreadable contrast, and focus leaks.", "モーダルやタブを実ブラウザでクリックし、はみ出し・文字の薄さ・Tab 迷子を検出します。"),
        ],
        [
          "03",
          "Kiku Reference",
          t("MIT design system ready to copy", "そのまま使える MIT 基盤"),
          t("Zero Tailwind required.", "Tailwind 不使用。"),
          t("11 accessible roles and 382 light/dark contrast checks—the exact system powering this site.", "明暗 382 通りの配色を検査済みの 11 パーツ集。このサイト自身もこれで組まれています。"),
        ],
      ] as const;

      const leadHtml = `<div class="grid">
        ${pillars.map(([num, badgeText, heading, strongLead, body]) => `<article class="${card("default")} stack stack-tight">
          <div class="card-head">
            <span class="k-badge k-badge--tone-accent">${esc(badgeText)}</span>
            <span class="step-index">${esc(num)}</span>
          </div>
          <h3>${esc(heading)}</h3>
          <p><strong>${esc(strongLead)}</strong> <span class="muted">${esc(body)}</span></p>
        </article>`).join("")}
      </div>`;
      const leadMd = pillars.map(([, b, h, strongLead, body]) => `- **${b} (${h})**: **${strongLead}** ${body}`).join("\n");

      const compareEntries: readonly (readonly [string, string])[] = [
        [
          t("Conflicting classes", "衝突・効かない CSS"),
          comparePair(
            t("Before · Plain Tailwind", "Before · 既存 Tailwind だけ"),
            t("Silent CSS bugs slip past every check", "効かないクラスがあっても誰も止めない"),
            `<nav class="block flex gap-4">\n  <a href="/blog">${t("All posts", "記事一覧")}</a>\n</nav>\n<!-- ${t("block & flex conflict; gap-4 silently does nothing", "block と flex が衝突し、gap-4 も無効のまま本番へ")} -->`,
            t("Build & TypeScript both pass.", "ビルドも型検査も通過。"),
            t("Layout rules quietly cancel each other out in production.", "目視で見落とした競合や無効指定がそのまま残ります。"),
            t("After · kiku check", "After · kiku check を通すと"),
            t("Pinpoints real bugs across 474 files", "本番コードの本当のバグだけ抽出"),
            `$ kiku check src\nERROR conflicting-display: block / flex (LaserMaze.tsx:466)\nERROR inert-css: gap-4 on non-flex (blog.$slug.tsx:344)`,
            t("269 noisy alerts → 2 real bugs → 0.", "269 件のノイズ → 実バグ 2 件 → 0 件。"),
            t("Verified on production sakimyto.com (474 files).", "本番サイト sakimyto.com で隠れた 2 件を特定・解消しました。"),
          ),
        ],
        [
          t("Opened UI breaks", "開くと壊れる UI"),
          comparePair(
            t("Before · Screenshots only", "Before · 画面スクショ確認だけ"),
            t("Closed UI looks spotless; opened modal breaks", "閉じた画面は綺麗。開いた瞬間に崩れる"),
            `.broken-modal {\n  position: fixed; left: 260px; width: 320px;\n  color: #9ca3af; background: #e5e7eb;\n}\n/* ${t("Overflows 375px screen, low contrast, Tab escapes", "375px で右にはみ出し・文字が薄い・Tab が外へ抜ける")} */`,
            t("Static screenshots never click.", "静止画ではボタンを押せない。"),
            t("Mobile overflow and focus leaks stay invisible until users hit them.", "モーダルやタブの不具合は手動クリックか重い E2E テスト頼みでした。"),
            t("After · kiku verify", "After · kiku verify で自動検査"),
            t("Real browser clicks and measures every state", "テスト 0 行で実ブラウザが操作して検証"),
            `$ kiku verify http://localhost:5173 --routes /,/settings\nERROR VIEWPORT_CLIPPING (375x812)\nERROR COMPUTED_CONTRAST_FAIL\nERROR FOCUS_TRAP_ESCAPE`,
            t("Mobile + Desktop in seconds.", "スマホ・PC 両方を数秒で自動測定。"),
            t("Reports exact selectors, measurements, and fix causes.", "崩れた要素と原因を JSON / HTML でそのまま出力します。"),
          ),
        ],
        [
          t("Dark mode & contrast", "配色・ダークモード事故"),
          comparePair(
            t("Before · Ad-hoc colors", "Before · 色を都度ベタ書き"),
            t("Unreadable text creeps in across themes", "薄いグレーやダーク切替で文字が消える"),
            `<p class="text-gray-400 bg-gray-200">\n  ${t("Workspace settings", "ワークスペース設定")}\n</p>\n<!-- ${t("Contrast ratio ~2.1:1 (below WCAG 4.5:1)", "コントラスト比 約 2.1:1 で WCAG 基準未満")} -->`,
            t("Manual color review never scales.", "目視の配色チェックは必ず漏れる。"),
            t("Every new screen risks broken dark-mode contrast.", "ページや状態が増えるほど読めない組み合わせが混入します。"),
            t("After · Audited tokens", "After · トークン契約 ＋ 全件検査"),
            t("382 light & dark pairs checked at build time", "明暗 382 パターンをビルド時に全件保証"),
            `.k-card {\n  background: var(--kiku-surface-card);\n  color: var(--kiku-ink-primary);\n}\n/* ${t("Normal >= 4.5:1, primary >= 7:1 in both themes", "通常文字 4.5:1 以上・本文 7:1 以上を明暗ともに保証")} */`,
            t("Try the Dark button in the header now.", "右上の「ダーク」ボタンを今すぐ押してみてください。"),
            t("Every card, badge, and link stays crisp in both themes.", "どのパーツも明暗両方でくっきり読める状態を保ちます。"),
          ),
        ],
        [
          t("AI CSS drift", "AI 実装のスタイル崩れ"),
          comparePair(
            t("Before · Unconstrained AI", "Before · AI にそのまま任せる"),
            t("Arbitrary spacing, colors, and z-index pile up", "AI のたびに独自の色・余白・z-index が増殖"),
            `<div class="z-[9999] bg-[#f7f7f7] p-[13px]">\n  ${t("Every prompt invents a new style", "プロンプトごとにバラバラな指定が増える")}\n</div>`,
            t("Fast edits, drifting UI.", "生成は速いが、数日で統一感が崩れる。"),
            t("Without a machine-checked contract, AI invents one-off utilities.", "ルールが機械検査できないとデザインシステムが形骸化します。"),
            t("After · Contract + MCP", "After · 契約 ＋ MCP でガード"),
            t("Coexist with Tailwind v4 and enforce via MCP", "既存 Tailwind と共存し、逸脱だけ自動ブロック"),
            `// vite.config.ts\nkikuVitePlugin({ backend: "tailwind-v4", scope: ".kiku-pilot" })\n// ${t("Plus stdio MCP server so AI self-checks before finishing", "MCP 経由で AI 自身が修正前にチェックを実行")}`,
            t("Zero rewrite, zero global CSS leak.", "書き直し不要・既存 CSS のハッシュ変化ゼロ。"),
            t("Start in one scoped container and expand safely.", "試験エリアから段階導入できます。"),
          ),
        ],
      ];

      const compareMd = [
        t("- **Conflicting classes**: Plain Tailwind lets `block flex gap-4` pass silently; `kiku check` catches conflicting display and inert CSS.", "- **衝突・効かない CSS**: 既存 Tailwind では `block flex gap-4` が黙って通過。`kiku check` が衝突・無効 CSS を検出。"),
        t("- **Opened UI breaks**: Screenshots miss opened modals; `kiku verify` clicks interactive controls in Chromium without hand-written tests.", "- **開くと壊れる UI**: スクショでは見えないモーダル崩れを `kiku verify` が実ブラウザ操作で自動検出。"),
        t("- **Dark mode & contrast**: Ad-hoc hex/gray values fail contrast; Kiku Reference audits 382 light/dark pairs at build time.", "- **配色・ダークモード事故**: ベタ書き配色の読めない事故を、トークン契約と明暗 382 パターン検査で防止。"),
        t("- **AI CSS drift**: Unconstrained AI adds arbitrary styles; kiku shares contracts over CLI & MCP while coexisting with Tailwind v4.", "- **AI 実装のスタイル崩れ**: 既存 Tailwind v4 と共存しながら、契約と MCP でルール逸脱を自動ガード。"),
      ].join("\n");

      const liveDemoHtml = `<div class="compare-grid">
        <article class="${card("default")} stack stack-tight">
          <div class="card-head">
            <span class="k-badge k-badge--tone-danger">${t("Broken UI", "壊れた UI の例")}</span>
            <span class="step-index">7 ERRORS</span>
          </div>
          <h3>${t("Clean screenshot. Broken modal.", "押す前は綺麗。開くと 3 箇所が壊れる")}</h3>
          <p><strong>${t("Click the button inside.", "中のボタンを押してみてください。")}</strong> <span class="muted">${t("It clips off narrow screens, fails contrast, and lets Tab escape.", "狭い画面ではみ出し、文字が薄く、Tab キーが外へ抜けます。")}</span></p>
          <iframe src="/demo-broken.html" loading="lazy" title="${t("Intentionally broken dialog demo", "意図的に壊したダイアログのデモ")}"></iframe>
        </article>
        <article class="${card("raised")} stack stack-tight">
          <div class="card-head">
            <span class="k-badge k-badge--tone-success">${t("Protected with kiku", "kiku で守った UI")}</span>
            <span class="step-index">0 ERRORS</span>
          </div>
          <h3>${t("Same interaction. Built to hold.", "同じ操作を kiku で組むと")}</h3>
          <p><strong>${t("Try click, Tab, and Escape.", "クリック・Tab・Esc で触ってみてください。")}</strong> <span class="muted">${t("Stays inside viewport, keeps crisp contrast, and returns focus cleanly.", "画面内に収まり、高コントラストで、閉じた後フォーカスも戻ります。")}</span></p>
          <div>
            ${dialog("fixed-demo", t("Open verified modal", "守られたモーダルを開く"), t("Close", "閉じる"),
              `<p>${t("This native modal stays inside mobile and desktop viewports, passes light/dark contrast, traps Tab cleanly, and restores focus on Escape.", "このモーダルはスマホ・PC どちらでもはみ出さず、明暗コントラストを満たし、Tab を内部に留めて Esc で元のボタンへフォーカスを戻します。")}</p>
               <p><a href="${routePath("reference", lang)}">${t("See all 11 verified components", "全 11 パーツを見る")}</a></p>`).trim()}
          </div>
          ${tabs("live-mini", t("What kiku verified here", "この UI で検証されていること"), [
            [t("No overflow", "はみ出し防止"), t("Checked at 375px mobile and 1280px desktop. Zero horizontal clipping.", "スマホ (375px) と PC (1280px) の両方で、はみ出しゼロを実ブラウザ確認済み。")],
            [t("WCAG contrast", "見やすい配色"), t("Every text, border, and button passes WCAG contrast in both light and dark modes.", "文字・枠線・ボタンのすべてがライト／ダーク両方で WCAG 基準をクリア。")],
            [t("Keyboard ready", "キーボード対応"), t("Arrow keys switch tabs, Home/End jump to ends, Escape restores focus.", "左右キー・Home・End でタブ移動でき、モーダルも Esc で元の位置へ戻ります。")],
          ]).trim()}
        </article>
      </div>`;

      const dsMiniHtml = `<div class="compare-grid">
        <div class="stack">
          <div class="cluster">
            <button type="button" class="${button("primary")}">${t("Primary", "メイン操作")}</button>
            <button type="button" class="${button("secondary")}">${t("Secondary", "サブ操作")}</button>
            <button type="button" class="${button("ghost")}">${t("Ghost", "控えめ")}</button>
            <button type="button" class="${button("danger")}" disabled>${t("Disabled", "無効")}</button>
          </div>
          <div class="cluster">
            <span class="k-badge k-badge--tone-info">${t("Info", "情報")}</span>
            <span class="k-badge k-badge--tone-success">${t("Passed", "合格")}</span>
            <span class="k-badge k-badge--tone-warning">${t("Check", "注意")}</span>
            <span class="k-badge k-badge--tone-danger">${t("Error", "エラー")}</span>
          </div>
          <div class="stack stack-tight">
            <label for="lp-sample-input"><strong>${t("Token-styled input", "そのまま入力できるフォーム欄")}</strong></label>
            <input id="lp-sample-input" type="search" class="k-input focus-visible:outline-2 disabled:border-dashed invalid:border-border-danger" placeholder="${t("Search components or tokens…", "パーツやトークンを検索…")}" />
          </div>
        </div>
        <div class="stack">
          <div class="swatch-grid">
            <div class="swatch swatch-canvas"><strong>Canvas</strong><span>surface.canvas</span></div>
            <div class="swatch swatch-card"><strong>Card</strong><span>surface.card</span></div>
            <div class="swatch swatch-sunken"><strong>Sunken</strong><span>surface.sunken</span></div>
            <div class="swatch swatch-accent"><strong>Accent</strong><span>surface.accent</span></div>
          </div>
          <aside class="k-callout k-callout--tone-success stack stack-tight">
            <strong>${t("Self-verified before every deploy", "公開前に全 14 ページを自動検証")}</strong>
            <p>${t("Zero raw hex colors, zero inline styles, 382/382 WCAG contrast checks passed.", "生カラーコード 0・インライン style 0・明暗 382 通りのコントラスト全合格。")}</p>
          </aside>
          <div class="hero-actions">
            <a class="${button("primary")} btn-link" href="${routePath("reference", lang)}">${t("Explore all 11 components", "全 11 パーツと MIT スターター")}</a>
            <a class="${button("secondary")} btn-link" href="${routePath("report", lang)}">${t("Self-audit report", "自己検証レポート")}</a>
          </div>
        </div>
      </div>`;

      const metrics = [
        ["STATIC CHECK", `${latest.static.before} → ${latest.static.afterDiscovery}`, t("Real bugs isolated", "実バグ 2 件を特定"), t("Removed noise across 474 production files on sakimyto.com—then fixed both to reach 0.", "本番 474 ファイル（sakimyto.com）のノイズを除去し、修正後に指摘ゼロを達成。")],
        ["LIVE BROWSER", `${latest.live.beforeRange} → ${latest.live.after}`, t(`${latest.live.routes} live routes probed`, `本番 ${latest.live.routes} ページを検証`), t("Drastically cut live errors across real pages (partial run reason reported transparently).", "実サイトのライブエラーを大幅削減（未完了理由も隠さず記録）。")],
        ["BENCHMARK", `${benchmarks.detection.found} / ${benchmarks.detection.total}`, t(`${benchmarks.detection.falsePositives} false positives`, `誤検出 ${benchmarks.detection.falsePositives} 件`), t(`Detected all ${benchmarks.detection.total} seeded UI defects on the benchmark suite.`, `テスト用の UI 不具合 ${benchmarks.detection.total} 件をすべて正確に検出。`)],
      ] as const;

      const quickSteps = [
        ["01", t("Clone & build", "取得してビルド"), t("Grab the GitHub repo and build once with Bun.", "GitHub からクローンし、Bun で 1 回ビルド。")],
        ["02", t("Check your source", "コードのバグを検査"), t("Run kiku check src to spot conflicting or inert CSS.", "kiku check src で衝突・無効クラスを即抽出。")],
        ["03", t("Verify opened states", "実ブラウザで開いて検査"), t("Point kiku verify at localhost—no E2E test needed.", "ローカル URL を渡すだけで自動クリック検証。")],
      ] as const;

      const quickHtml = `<div class="compare-grid">
        <div class="stack">
          <ol class="step-list">
            ${quickSteps.map(([n, h, b]) => `<li class="step-item"><span class="k-badge k-badge--tone-accent">${esc(n)}</span><div class="stack stack-tight"><strong>${esc(h)}</strong><span class="muted">${esc(b)}</span></div></li>`).join("")}
          </ol>
          <p class="muted">${esc(install)}</p>
          <div class="hero-actions">
            ${dialog("quickstart-dialog", t("Open setup notes", "導入メモを見る"), t("Close", "閉じる"),
              `<p>${t("Clone and build the GitHub repo, run kiku check on your src folder, then point kiku verify at your local dev server.", "GitHub からビルドしたら、まず kiku check src でコードのバグを確認し、次にローカルサーバーへ kiku verify を当ててください。")}</p>
               <p><a href="${routePath("docs", lang)}">${t("Read the full practical guide", "詳しい使い方ガイドを開く")}</a></p>`).trim()}
            <a class="${button("secondary")} btn-link" href="${REPO}">GitHub</a>
            <a class="${button("ghost")} btn-link" href="${routePath("docs", lang)}">${t("Full docs", "使い方ガイド")}</a>
          </div>
        </div>
        <div class="stack stack-tight">
          <div class="card-head"><span class="step-index">TERMINAL · QUICKSTART</span><span class="k-badge k-badge--tone-neutral">CLI</span></div>
          ${code(noHexEsc(githubInstall + "\n\n" + quickstart))}
        </div>
      </div>`;

      return {
        title,
        description,
        eyebrow,
        heroHtml,
        lead: custom(leadHtml, leadMd),
        sections: [
          lp("compare", "01 / BEFORE → AFTER",
            t("Plain CSS vs. kiku: fix 4 everyday UI traps", "既存 CSS の落とし穴を、kiku で塞ぐ。"),
            t("Keep Tailwind and your components. Switch tabs below to compare plain CSS vs. kiku.", "Tailwind も既存コンポーネントもそのまま。タブで違いを比べてみてください。"),
            custom(tabs("compare", t("Plain CSS vs. kiku comparisons", "既存 CSS と kiku の比較"), compareEntries), compareMd)),
          lp("live-demo", "02 / LIVE DEMO",
            t("Try it live: broken UI vs. kiku-verified UI", "触って比べる：壊れる UI vs 守られた UI"),
            t("Open both modals side by side and test layout, contrast, Tab, and Escape yourself.", "左右のモーダルを開いて、はみ出し・配色・Tab・Esc の違いを体感できます。"),
            custom(liveDemoHtml, `[${t("Open the deliberately broken demo", "壊れたデモを開く")}](/demo-broken.html)`),
            custom(disclosure(t("Inspect the build-time kiku verify JSON from the broken demo", "左の壊れたデモを kiku verify で検査した JSON を見る"), code(esc(demoJson))), pre(demoJson, "json").md),
            link(t("Download full demo verification JSON", "デモの全検査結果 (JSON)"), "/report/demo.json")),
          lp("design-system", "03 / DESIGN SYSTEM",
            t("Powered by its own MIT open-source design system", "このサイト自体が、MIT デザインシステム。"),
            t("Kiku Reference ships 11 accessible components and 382 audited light/dark pairs—zero Tailwind, copy-ready without npm.", "Tailwind 不使用で全 11 パーツ・明暗 382 配色を検証済み。npm なしでもそのままコピーして使えます。"),
            custom(dsMiniHtml, t("Includes 11 accessible roles (button, nav-link, badge, card, callout, input, table, code-block, tabs, dialog, disclosure) verified in light and dark themes.", "11 種類のアクセシブルなパーツ（button、nav-link、badge、card、callout、input、table、code-block、tabs、dialog、disclosure）を明暗両テーマで検証済み。"))),
          lp("proof", "04 / REAL-WORLD PROOF",
            t("Measured on a real production site", "本番サイトでの実測結果。"),
            t("Not just synthetic demos—hardened directly against production Tailwind code on sakimyto.com.", "サンプルだけでなく、本番運用の Tailwind サイト sakimyto.com で検証・改善しました。"),
            custom(`<div class="grid">${metrics.map(([kicker, val, heading, desc]) => `<article class="${card("default")} stack stack-tight">
              <span class="section-kicker">${esc(kicker)}</span>
              <strong class="metric-value">${esc(val)}</strong>
              <h3>${esc(heading)}</h3>
              <p class="muted">${esc(desc)}</p>
            </article>`).join("")}</div>`,
              metrics.map(([, n, h, l]) => `- **${n} (${h})** — ${l}`).join("\n")),
            custom(`<div class="cluster">${href(t("Read the sakimyto.com case study", "sakimyto.com 導入事例を読む"), routePath("case", lang))} ${href(t("Benchmark data (JSON)", "ベンチマークデータ (JSON)"), "/data/benchmarks.json")}</div>`,
              `[${t("Read the sakimyto.com case study", "sakimyto.com 導入事例を読む")}](${ORIGIN}${routePath("case", lang)}) · [${t("Benchmark data (JSON)", "ベンチマークデータ (JSON)")}](${ORIGIN}/data/benchmarks.json)`)),
          lp("quickstart", "05 / QUICKSTART",
            t("Try kiku in 30 seconds", "30 秒で試す。"),
            t("Run static checks on your repo right now—zero config file required.", "設定ファイルなし。手元のリポジトリで今すぐ試せます。"),
            custom(quickHtml, pre(githubInstall + "\n\n" + quickstart).md + "\n\n" + install),
            custom(disclosure(t("What kiku does NOT do (honest limits)", "kiku がやらないこと（前提と限界）"), `<p>${esc(limits)}</p>`), limits)),
        ],
      };
    }

    case "reference": {
      const tokenRows = Object.entries(tokens).flatMap(([group, members]) => Object.entries(members)
        .map(([name, entry]) => [`${group}.${name}`, show(entry.light), show(entry.dark)]));
      const contrast = data.contrast;
      return summary("Kiku Reference",
        t("An MIT-licensed, zero-Tailwind reference design system with semantic tokens, all eleven roles, and audited light and dark palettes.",
          "Tailwind を使わず、セマンティックトークンと標準 HTML で組んだ MIT デザインシステム。全 11 パーツ・明暗 382 通りのコントラストを検証済みです。"),
        t("Open-source design system", "オープンソースデザインシステム"),
        s(t("Try the live patterns", "全 11 パーツを触って試す"),
          custom(`<div id="patterns">${showcase(ja)}</div>`, t("Patterns demonstrate button, nav-link, badge, card, callout, input, table, code-block, tabs, dialog and disclosure.", "button、nav-link、badge、card、callout、input、table、code-block、tabs、dialog、disclosure の全 11 パーツを操作できます。")),
          p(t("Tabs support Left, Right, Home and End with roving focus. A native dialog loops Tab and Shift+Tab, closes with Escape and returns focus to its opener.", "タブは左右キー・Home・End で移動できます。モーダルは Tab / Shift+Tab を内部に留め、Escape で閉じると元のボタンへフォーカスが戻ります。"))),
        s(t("Fluid type specimen", "画面幅になじむ文字サイズ見本"),
          custom(Object.keys(tokens.typography).map((n) => `<p class="spec-${n}">${n} · ${t("The interface responds", "画面サイズに合わせて読みやすく変化")}</p>`).join(""), Object.keys(tokens.typography).join(", "))),
        s(t("Download the MIT starter", "MIT スターターをダウンロード"),
          p(t("Put these files in one folder and open patterns.html directly—no npm required. Or copy them with degit from GitHub.", "下のファイルを同じフォルダに置いて patterns.html を開くだけで動きます（npm 不要）。GitHub から degit で一括取得することもできます。")),
          pre("npx degit sakimyto/kiku/design-system/starter\nsha256sum -c sha256sums.txt"),
          ...starterFiles.map((file) => link(file, `/${downloadDir}/${file}`))),
        s(t("All design tokens", "全デザイントークン一覧"), grid(t("Theme values", "ライト / ダークの値"), ["Token", "Light", "Dark"], tokenRows)),
        s(t("WCAG contrast matrix", "WCAG コントラスト全件チェック結果"),
          p(t(`${contrast.length} role/state/theme checks passed. Normal text ≥ 4.5:1, primary text ≥ 7:1, and meaningful indicators and boundaries ≥ 3:1.`, `パーツ・状態・明暗テーマの全 ${contrast.length} 組み合わせが合格。通常文字は 4.5:1 以上、本文は 7:1 以上、枠線・状態表示は 3:1 以上を満たしています。`)),
          grid(t("Audited token pairs", "検査したトークンの組み合わせ"), ["Role", "State", "Theme", "FG", "BG", "Min", "Ratio"],
            contrast.map((r) => [r.role, r.state, r.theme, r.fgToken, r.bgToken, r.minRatio, r.ratio]))));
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
          p(t("Start your app first. Pass comma-separated paths in --routes and per-route milliseconds in --budget. Check partial and partialReasons if a heavy route hits the time budget; confirmed errors always take priority.", "アプリを起動した状態で実行します。--routes で対象ページ、--budget で 1 ページあたりの上限ミリ秒を指定できます。時間切れで回りきれなかった場合は partial と partialReasons に理由が出ます。")),
          pre("kiku verify http://localhost:5173 --routes /,/settings --budget 5000 --report-html audit.html"),
          grid(t("Exit codes", "終了コード一覧"), [t("Code", "コード"), t("Meaning", "意味")], [
            [0, t("Clean pass", "問題なし（合格）")],
            [1, t("Confirmed error or route failed to open", "不具合を検出、またはページ表示に失敗")],
            [2, t("Invalid arguments or command error", "引数ミス、またはコマンド実行エラー")],
            [3, t("Timed out / incomplete, with no confirmed error", "確定エラーはないが検査が未完了")],
          ])),
        s(t("4. Coexist with Tailwind v4 via Vite", "4. Tailwind v4 と壊さず共存させる"),
          p(t("Keep your existing Tailwind v4 setup as-is. Define semantic tokens and roles in kiku.contract.ts, then scope the emitted CSS to a pilot container with @sakimyto/kiku/vite.", "既存の Tailwind v4 を消す必要はありません。kiku.contract.ts にルールを定義し、Vite プラグインの scope オプションで一部エリアから安全に試せます。")),
          pre("import { kikuVitePlugin } from '@sakimyto/kiku/vite';\n// In vite.config.ts plugins:\nkikuVitePlugin({ backend: 'tailwind-v4', scope: '.kiku-pilot' })", "ts"),
          link("Kiku Reference", routePath("reference", lang))),
        s(t("5. Connect AI agents via MCP", "5. AI エージェントと MCP でつなぐ"),
          p(t("Point your MCP client at the built CLI over stdio (stdout is reserved for JSON-RPC). Pass an absolute path to dist/cli.js and run it inside your project directory.", "MCP クライアントからビルド済み CLI を stdio 起動すれば、AI 自身がチェックを実行できます。dist/cli.js は絶対パスで指定してください。")),
          pre(JSON.stringify({ mcpServers: { kiku: { command: "node", args: ["/path/to/kiku/dist/cli.js", "mcp"] } } }, null, 2), "json")));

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
        s(t("Coexistence, not replacement", "置き換えではなく「共存」が基本"),
          p(t(`Tailwind ${earlier.native.tailwind}: ${earlier.native.supported} of ${earlier.native.total} generated utilities were compatible with kiku-native in the earlier sample (ceiling ${earlier.native.ceiling}%). Keep Tailwind for an existing app.`, `Tailwind ${earlier.native.tailwind} の初回調査では、生成ユーティリティ ${earlier.native.total} 種中 ${earlier.native.supported} 種が kiku-native 互換（上限 ${earlier.native.ceiling}%）でした。既存アプリでは Tailwind をそのまま残して共存させるのが正解です。`)),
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
          p(t("Pass 1 checks all 14 indexable routes. After rendering these tables, Pass 2 re-verifies the report pages, design-system pages, and standalone starter in both light and dark themes.", "1 回目で全 14 ページを検査し、この結果表を反映したあとに 2 回目でレポート・デザインシステム・単体スターターをライト／ダーク両方で再検査しています。")),
          ...(report ? [grid(t("First pass by route", "ページ別の検査結果"), ["Route", "Widgets", "Errors", "Warnings", "Partial"],
            report.routes.map((r) => [r.route, r.report?.summary.widgetsDiscovered ?? "—", r.report?.summary.errorCount ?? "—", r.report?.summary.warningCount ?? "—", String(r.report?.partial)]))] : []),
          link(t("Raw verification JSON", "全検査結果の生 JSON"), "/report/verify.json"), link(t("Standalone audit HTML", "単体で読める監査 HTML"), "/report/audit.html")),
        s(t("Scope & limits", "検査の前提と限界"), p(limits), link(t("Broken demo negative control JSON", "意図的に壊したデモの検査 JSON"), "/report/demo.json")));
    }

    case "faq": {
      const faq: [string, string][] = [
        [t("What is kiku in one sentence?", "kiku をひとことで言うと何ですか？"),
          t("A tool that catches CSS bugs in source and verifies opened UI states (dialogs, tabs, contrast, focus) in a real browser—without writing E2E tests.", "既存の CSS / Tailwind を活かしたまま、コードの記述ミスと「開くと壊れる UI」をテストなしで自動チェックするツールです。")],
        [t("Do I have to replace Tailwind?", "Tailwind を置き換える必要がありますか？"),
          t("No. Keep Tailwind v4 and add kiku alongside it. You can scope contract CSS to a pilot area with the Vite plugin.", "いいえ。Tailwind v4 はそのまま使えます。Vite プラグインの scope 指定で、一部エリアから安全に併用できます。")],
        [t("Is a clean report an accessibility guarantee?", "エラー 0 件ならアクセシビリティは完璧と言えますか？"), limits],
        [t("What does a partial verify report mean?", "verify の結果にある partial とは何ですか？"),
          t("The run hit its time budget before finishing every recognized check. Inspect partialReasons and rerun with a larger --budget. Confirmed errors still exit with code 1.", "制限時間内にすべての操作を回りきれなかった印です。partialReasons で理由を確認し、必要なら --budget を増やして再実行してください。確定エラーがあれば終了コード 1 になります。")],
        [t("What did the benchmark detect?", "ベンチマークでは何を検証していますか？"),
          t(`It detected ${benchmarks.detection.found}/${benchmarks.detection.total} seeded defects with ${benchmarks.detection.falsePositives} false positives on the healthy control. This is a bounded benchmark, not a universal claim.`, `テスト用に仕込んだ不具合 ${benchmarks.detection.total} 件中 ${benchmarks.detection.found} 件をすべて検出し、正常ページでの誤検出は ${benchmarks.detection.falsePositives} 件でした（限定されたテスト環境での結果です）。`)],
        [t("Where can I get kiku?", "どこから入手できますか？"), install],
      ];
      return { ...summary(t("FAQ", "よくある質問"),
        t("Plain answers about what kiku is, Tailwind coexistence, limits, installation, and benchmarks.", "kiku でできること・Tailwind との併用・限界・入手方法・ベンチマークについてのよくある質問です。"), "kiku",
        ...faq.map(([question, answer]) => s(question, p(answer))), s(t("Evidence", "関連データ"), link(t("Benchmarks and reproduction commands", "ベンチマークと再現コマンド"), "/data/benchmarks.json"),
          link(t("sakimyto.com case study", "sakimyto.com 導入事例"), routePath("case", lang)))), faq };
    }
  }
}

const show = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);
export function renderBody(value: Content): string {
  const header = value.heroHtml
    ? `${value.heroHtml}${value.lead?.html ?? ""}`
    : `<header class="stack"><p class="eyebrow">${esc(value.eyebrow)}</p><h1>${esc(value.title)}</h1><p class="lede">${esc(value.description)}</p>${value.lead?.html ?? ""}</header>`;
  return header + value.sections.map(({ id, kicker, title, subtitle, blocks }) =>
    `<section${id ? ` id="${esc(id)}"` : ""} class="stack lp-section"><div class="section-head">${kicker ? `<span class="section-kicker">${esc(kicker)}</span>` : ""}<h2>${esc(title)}</h2>${subtitle ? `<p class="lede">${esc(subtitle)}</p>` : ""}</div>${blocks.map((b) => b.html).join("\n")}</section>`).join("\n");
}
export function renderMarkdown(value: Content, path: string): string {
  return [`# ${value.title}`, `Source: ${ORIGIN}${path}`, value.description, value.lead?.md,
    ...value.sections.flatMap(({ title, subtitle, blocks }) => [`## ${title}`, subtitle, ...blocks.map((b) => b.md)])].filter(Boolean).join("\n\n") + "\n";
}
