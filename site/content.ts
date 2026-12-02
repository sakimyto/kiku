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
type Section = { id?: string; title: string; blocks: Block[] };
export type Content = { title: string; description: string; eyebrow: string; lead?: Block; sections: Section[]; faq?: [string, string][] };
const p = (text: string): Block => ({ html: `<p class="prose">${esc(text)}</p>`, md: text });
const link = (title: string, url: string): Block => ({ html: `<p>${href(title, url)}</p>`, md: `[${title}](${url.startsWith("/") ? ORIGIN + url : url})` });
const pre = (text: string, lang = "sh"): Block => ({ html: code(noHexEsc(text)), md: `\`\`\`${lang}\n${text}\n\`\`\`` });
const custom = (html: string, md: string): Block => ({ html, md });
const s = (title: string, ...blocks: Block[]): Section => ({ title, blocks });
const sid = (id: string, title: string, ...blocks: Block[]): Section => ({ id, title, blocks });
const grid = (title: string, heads: string[], rows: readonly (readonly (string | number)[])[]): Block =>
  ({ html: table(esc(title), heads.map(esc), rows.map((r) => r.map(noHexEsc))),
    md: [`**${title}**`, "", `| ${heads.map(pipe).join(" | ")} |`, `| ${heads.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.map(pipe).join(" | ")} |`)].join("\n") });

export type Evidence = { demo?: KikuOracleReport; report?: MultiRouteVerifyReport; contrast: ReturnType<typeof auditContrast>; invariants: ReturnType<typeof invariantData> };
const githubInstall = `git clone ${REPO}.git\ncd kiku\nbun install --frozen-lockfile\nbun run build`;
const quickstart = 'bun run kiku check /path/to/your-app/src --format pretty\nbunx playwright-core install chromium\nbun run kiku verify http://localhost:5173 --routes /,/settings --budget 5000';

const comparePair = (
  beforeBadge: string, beforeTitle: string, beforeCode: string, beforeNote: string,
  afterBadge: string, afterTitle: string, afterCode: string, afterNote: string,
) => `<div class="compare-grid">
  <div class="stack stack-tight">
    <div class="card-head"><span class="k-badge k-badge--tone-danger">${esc(beforeBadge)}</span></div>
    <h3>${esc(beforeTitle)}</h3>
    ${code(noHexEsc(beforeCode))}
    <p class="muted">${esc(beforeNote)}</p>
  </div>
  <div class="stack stack-tight">
    <div class="card-head"><span class="k-badge k-badge--tone-success">${esc(afterBadge)}</span></div>
    <h3>${esc(afterTitle)}</h3>
    ${code(noHexEsc(afterCode))}
    <p>${esc(afterNote)}</p>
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
    `現在は GitHub リポジトリからビルドしてすぐ試せます。npm 版は @sakimyto/kiku@${KIKU_VERSION} がレジストリに公開されたあとにご利用ください（このサイト上のバージョン表記は npm 公開済みを意味しません）。`,
  );
  const summary = (title: string, description: string, eyebrow: string, ...sections: Section[]): Content =>
    ({ title, description, eyebrow, sections });

  switch (page) {
    case "home": {
      const demo = data.demo ? { summary: data.demo.summary, partial: data.demo.partial,
        violations: data.demo.violations.map(({ code, severity, target, viewport }) => ({ code, severity, selector: target.selector, viewport })) } : undefined;
      const demoJson = demo ? JSON.stringify(demo, null, 2) : t("Verification pending.", "検証待ち。");
      const title = t("Catch broken UI states—without writing tests.", "UI の崩れを、テストなしで自動で見つける。");
      const description = t(
        "kiku works alongside Tailwind CSS to catch broken classes in source and verify opened dialogs, tabs, contrast, and focus in a real browser.",
        "kiku は、Tailwind などの既存 CSS を活かしたまま、コードの記述ミスと「開いた瞬間に壊れる UI」を実ブラウザで自動チェックするツールです。",
      );
      const pillars = [
        [
          "kiku check",
          t("Source CSS checker", "コードのバグを即発見"),
          t("Catches conflicting classes (block + flex) and inert rules (gap on block) with zero config.", "block と flex の衝突や効かない gap などを検出。設定ファイルなしでもすぐ動きます。"),
        ],
        [
          "kiku verify",
          t("Real-browser UI oracle", "開いて崩れる UI を自動検査"),
          t("Clicks dialogs, tabs, and disclosures in Chromium to catch clipping, low contrast, and focus leaks—no E2E script needed.", "モーダルやタブを実ブラウザで自動クリックし、はみ出し・文字の見えにくさ・Tab 迷子を検出。テストコード不要。"),
        ],
        [
          "Kiku Reference",
          t("MIT design system included", "そのまま使える MIT デザイン基盤"),
          t("11 semantic roles and 382 audited light/dark contrast pairs, built with zero Tailwind and ready to copy.", "明暗 382 通りのコントラストを検証済みの 11 パーツ集。このサイト自身もこれで作られています。"),
        ],
      ] as const;

      const leadHtml = `<div class="stack">
        <div class="hero-actions">
          <a class="${button("primary")} btn-link" href="#live-demo">${t("Try the broken vs. fixed demo", "壊れるデモを触ってみる")}</a>
          <a class="${button("secondary")} btn-link" href="#compare">${t("Plain CSS vs. kiku", "既存 CSS と比べる")}</a>
          <a class="${button("ghost")} btn-link" href="#quickstart">${t("30-second quickstart", "30 秒で試す")}</a>
        </div>
        <div class="grid">
          ${pillars.map(([badgeText, heading, body]) => `<article class="${card("default")} stack stack-tight">
            <div><span class="k-badge k-badge--tone-accent">${esc(badgeText)}</span></div>
            <h3>${esc(heading)}</h3>
            <p class="muted">${esc(body)}</p>
          </article>`).join("")}
        </div>
      </div>`;
      const leadMd = pillars.map(([b, h, body]) => `- **${b} (${h})**: ${body}`).join("\n");

      const compareEntries: readonly (readonly [string, string])[] = [
        [
          t("Conflicting classes", "効かない・衝突クラス"),
          comparePair(
            t("Before · Plain Tailwind", "Before · 既存 Tailwind だけ"),
            t("Silent bugs pass build & typecheck", "効かないクラスがあってもエラーにならない"),
            `<nav class="block flex gap-4">\n  <a href="/blog">${t("All posts", "記事一覧")}</a>\n</nav>\n<!-- ${t("block & flex conflict; gap-4 silently does nothing", "block と flex が衝突し、gap-4 も効かないまま本番へ")} -->`,
            t("Build, TypeScript, and screenshots all look fine while layout rules silently cancel each other out.", "ビルドも TypeScript も通るため、目視で見落とすとそのまま本番に残ります。"),
            t("After · With kiku check", "After · kiku check を通すと"),
            t("Pinpoints real bugs across your codebase", "本番コードから本当のバグだけをピンポイント検出"),
            `$ kiku check src\nERROR conflicting-display: block / flex (LaserMaze.tsx:466)\nERROR inert-css: gap-4 on non-flex container (blog.$slug.tsx:344)`,
            t("On sakimyto.com (474 production files), kiku check isolated 2 real silent bugs and dropped noise to 0 after fixing them.", "本番サイト sakimyto.com（474 ファイル）では、ノイズを除いて隠れていた実バグ 2 件を特定・解消できました。"),
          ),
        ],
        [
          t("Opened UI breaks", "開くと壊れる UI"),
          comparePair(
            t("Before · Screenshot checks only", "Before · 画面スクショ確認だけ"),
            t("Closed UI looks clean; opened modal breaks", "閉じた状態は綺麗でも、開くとスマホで崩れる"),
            `.broken-modal {\n  position: fixed; left: 260px; width: 320px;\n  color: #9ca3af; background: #e5e7eb;\n}\n/* ${t("Clips past 375px screen, low contrast, Tab escapes", "375px 画面で右にはみ出し・文字が薄い・Tab が背景へ抜ける")} */`,
            t("Static screenshots never click buttons, so modal overflow, unreadable colors, and broken focus slip through.", "初期表示のスクショではボタンが押されないため、モーダルやタブを開いた瞬間の崩れに気づけません。"),
            t("After · With kiku verify", "After · kiku verify で自動クリック"),
            t("Probes opened states automatically in Chromium", "テスト未記述のまま実ブラウザが操作して検証"),
            `$ kiku verify http://localhost:5173 --routes /,/settings\nERROR VIEWPORT_CLIPPING (375x812)\nERROR COMPUTED_CONTRAST_FAIL\nERROR FOCUS_TRAP_ESCAPE`,
            t("kiku opens dialogs, tabs, and disclosures on mobile & desktop and reports exact selectors and causes.", "スマホ・PC 両サイズで実際に開いて計測し、崩れた要素と原因を JSON / HTML で報告します。"),
          ),
        ],
        [
          t("Dark mode & contrast", "配色・ダークモード事故"),
          comparePair(
            t("Before · Ad-hoc color classes", "Before · 色を都度ベタ書き"),
            t("Low-contrast text creeps in as pages grow", "ダークモード切替や薄いグレーで文字が読めない"),
            `<p class="text-gray-400 bg-gray-200">\n  ${t("Workspace settings", "ワークスペース設定")}\n</p>\n<!-- ${t("Contrast ratio ~2.1:1 (fails WCAG 4.5:1)", "コントラスト比 約 2.1:1 で WCAG 基準未満")} -->`,
            t("Manually checking every state in both light and dark mode breaks down as soon as you ship more screens.", "ページや状態が増えるほど、ライト・ダーク両方の視認性を目視で守り切るのは難しくなります。"),
            t("After · Contract tokens + audit", "After · トークン契約 ＋ 全件検査"),
            t("382 light & dark pairs audited at build time", "明暗 382 パターンをビルド時に全件自動チェック"),
            `.k-card {\n  background: var(--kiku-surface-card);\n  color: var(--kiku-ink-primary);\n}\n/* ${t("Normal text >= 4.5:1, primary >= 7:1 in both themes", "通常文字 4.5:1 以上・本文 7:1 以上を明暗ともに保証")} */`,
            t("Try the Dark/Light mode button in the top navigation right now—every surface and ink stays readable.", "ページ右上の「ダーク表示」ボタンを今すぐ押してみてください。どのパーツも視認性を保ちます。"),
          ),
        ],
        [
          t("AI-generated CSS drift", "AI 実装のスタイル崩れ"),
          comparePair(
            t("Before · Unconstrained AI edits", "Before · AI にそのまま任せる"),
            t("Arbitrary spacing, colors, and z-index pile up", "ページごとに勝手な色・余白・z-index が増殖"),
            `<div class="z-[9999] bg-[#f7f7f7] p-[13px]">\n  ${t("Every prompt invents a new style", "プロンプトのたびに独自スタイルが増える")}\n</div>`,
            t("AI agents move fast, but without a machine-readable design contract they drift away from your system.", "AI は速く書けますが、ルールが機械的に検証できないと数日で画面の統一感が崩れます。"),
            t("After · Design contract + MCP", "After · 契約 ＋ MCP でルールを共有"),
            t("Keep Tailwind v4 and enforce rules via CLI & MCP", "既存 Tailwind は消さずに共存し、逸脱だけ防ぐ"),
            `// vite.config.ts\nkikuVitePlugin({ backend: "tailwind-v4", scope: ".kiku-pilot" })\n// ${t("Plus stdio MCP server so AI agents check before finishing", "さらに MCP 経由で AI 自身が修正前にチェック")}`,
            t("Adopt gradually alongside existing Tailwind v4 without rewriting your app or leaking global CSS.", "既存アプリを書き直さず、試験エリアから段階導入できます。既存 CSS のハッシュ変化もゼロ。"),
          ),
        ],
      ];

      const compareMd = [
        t("- **Conflicting classes**: Plain Tailwind lets `block flex gap-4` pass silently; `kiku check` catches conflicting display and inert CSS.", "- **効かない・衝突クラス**: 既存 Tailwind では `block flex gap-4` が黙って通過。`kiku check` が衝突・無効 CSS を検出。"),
        t("- **Opened UI breaks**: Screenshots miss opened modals; `kiku verify` clicks interactive controls in Chromium without hand-written tests.", "- **開くと壊れる UI**: スクショでは見えないモーダル崩れを `kiku verify` が実ブラウザ操作で自動検出。"),
        t("- **Dark mode & contrast**: Ad-hoc hex/gray values fail contrast; Kiku Reference audits 382 light/dark pairs at build time.", "- **配色・ダークモード事故**: ベタ書き配色の読めない事故を、トークン契約と明暗 382 パターン検査で防止。"),
        t("- **AI-generated CSS drift**: Unconstrained AI adds arbitrary styles; kiku shares contracts over CLI & MCP while coexisting with Tailwind v4.", "- **AI 実装のスタイル崩れ**: 既存 Tailwind v4 と共存しながら、契約と MCP でルール逸脱を自動ガード。"),
      ].join("\n");

      const liveDemoHtml = `<div class="compare-grid">
        <article class="${card("default")} stack stack-tight">
          <div class="card-head"><span class="k-badge k-badge--tone-danger">${t("Broken example", "壊れた UI の例")}</span></div>
          <h3>${t("Looks fine—until you click", "押す前は綺麗。開くと 3 箇所が壊れる")}</h3>
          <p class="muted">${t("Click the button inside the frame. On narrow screens it clips off-screen, text fails contrast, and Tab escapes outside.", "中のボタンを押してみてください。狭い画面ではみ出し、文字が薄く、Tab キーが外へ抜けます。")}</p>
          <iframe src="/demo-broken.html" loading="lazy" title="${t("Intentionally broken dialog demo", "意図的に壊したダイアログのデモ")}"></iframe>
        </article>
        <article class="${card("raised")} stack stack-tight">
          <div class="card-head"><span class="k-badge k-badge--tone-success">${t("Protected with kiku", "kiku で守った UI")}</span></div>
          <h3>${t("Same interaction—built to hold", "同じ操作を kiku で組むと")}</h3>
          <p class="muted">${t("Try clicking, Tab, Shift+Tab, and Escape below. Layout stays inside the viewport, contrast stays crisp, and focus returns to the trigger.", "クリック・Tab・Esc で実際に触ってみてください。画面内に収まり、高コントラストで、閉じた後フォーカスも戻ります。")}</p>
          <div>
            ${dialog("fixed-demo", t("Open kiku-verified modal", "守られたモーダルを開く"), t("Close", "閉じる"),
              `<p>${t("This native modal stays inside mobile and desktop viewports, passes light/dark contrast, traps Tab cleanly, and restores focus on Escape.", "このモーダルはスマホ・PC どちらでもはみ出さず、明暗コントラストを満たし、Tab を内部に留めて Esc で元のボタンへフォーカスを戻します。")}</p>
               <p><a href="${routePath("reference", lang)}">${t("See all 11 verified components", "全 11 パーツを見る")}</a></p>`).trim()}
          </div>
          ${tabs("live-mini", t("What kiku verified here", "この UI で検証されていること"), [
            [t("No overflow", "はみ出し防止"), t("Checked at 375px mobile and 1280px desktop. No horizontal clipping or hidden controls.", "スマホ (375px) と PC (1280px) の両方で、はみ出しや切れがないことを実ブラウザで確認済み。")],
            [t("Readable contrast", "見やすい配色"), t("Every text, border, and button state passes WCAG contrast in both light and dark themes.", "文字・枠線・ボタンのすべてがライト／ダーク両方で WCAG 基準をクリア。")],
            [t("Keyboard ready", "キーボード対応"), t("Arrow keys move across these tabs, Home/End jump to the edges, and Escape returns focus cleanly.", "左右キー・Home・End でタブ移動でき、モーダルも Esc で閉じてフォーカスが迷子になりません。")],
          ]).trim()}
        </article>
      </div>`;

      const dsMiniHtml = `<div class="stack">
        <div class="cluster">
          <button type="button" class="${button("primary")}">${t("Primary", "メイン操作")}</button>
          <button type="button" class="${button("secondary")}">${t("Secondary", "サブ操作")}</button>
          <button type="button" class="${button("ghost")}">${t("Ghost", "控えめ")}</button>
          <button type="button" class="${button("danger")}" disabled>${t("Disabled", "無効状態")}</button>
        </div>
        <div class="cluster">
          <span class="k-badge k-badge--tone-info">${t("Info", "情報")}</span>
          <span class="k-badge k-badge--tone-success">${t("Passed", "合格")}</span>
          <span class="k-badge k-badge--tone-warning">${t("Check", "注意")}</span>
          <span class="k-badge k-badge--tone-danger">${t("Error", "エラー")}</span>
        </div>
        <div class="compare-grid">
          <div class="stack stack-tight">
            <label for="lp-sample-input">${t("Try typing in a token-styled input", "入力欄をそのまま試せます")}</label>
            <input id="lp-sample-input" type="search" class="k-input focus-visible:outline-2 disabled:border-dashed invalid:border-border-danger" placeholder="${t("Search components or tokens…", "パーツやトークンを検索…")}" />
          </div>
          <aside class="k-callout k-callout--tone-info stack stack-tight">
            <strong>${t("Self-verified on every build", "このサイト自体が毎回テスト合格")}</strong>
            <p>${t("All 14 English & Japanese routes are verified in Chromium before deploy with 0 errors and 0 warnings.", "公開前に全 14 ページを Chromium で自動検査し、エラー 0・警告 0 を確認してからデプロイしています。")}</p>
          </aside>
        </div>
        <div class="hero-actions">
          <a class="${button("primary")} btn-link" href="${routePath("reference", lang)}">${t("Explore Kiku Reference (MIT)", "全 11 パーツと MIT スターターを見る")}</a>
          <a class="${button("secondary")} btn-link" href="${routePath("report", lang)}">${t("View live self-audit", "自己検証レポートを見る")}</a>
        </div>
      </div>`;

      const metrics = [
        [`${latest.static.before} → ${latest.static.afterDiscovery}`, t("Noise removed on sakimyto.com (474 prod files), isolating 2 real bugs", "本番サイト sakimyto.com（474 ファイル）のノイズを除去し、実バグ 2 件を特定")],
        [`${latest.live.beforeRange} → ${latest.live.after}`, t(`Live errors across ${latest.live.routes} real routes (partial run included)`, `実サイト ${latest.live.routes} ページのライブエラーを大幅削減（一部未完了あり）`)],
        [`${benchmarks.detection.found} / ${benchmarks.detection.total}`, t(`Seeded UI defects caught with ${benchmarks.detection.falsePositives} false positives on the healthy control`, `ベンチマーク用の UI 不具合 ${benchmarks.detection.total} 件を誤検出 ${benchmarks.detection.falsePositives} 件ですべて検出`)],
      ];

      return {
        title,
        description,
        eyebrow: t("kiku · UI checker & design system", "kiku（規矩） · CSS 検査 ＋ デザインシステム"),
        lead: custom(leadHtml, leadMd),
        sections: [
          sid("compare", t("Plain CSS vs. kiku: solve 4 everyday UI headaches", "既存 CSS だけだとこう → kiku を足すとこう"),
            p(t("You do not have to throw away Tailwind or your components. Switch tabs below to see how kiku fills the gaps plain CSS frameworks miss.", "Tailwind や既存コンポーネントを捨てる必要はありません。既存 CSS が見落としやすい 4 つの落とし穴を、タブを切り替えて比べてみてください。")),
            custom(tabs("compare", t("Plain CSS vs. kiku comparisons", "既存 CSS と kiku の比較"), compareEntries), compareMd)),
          sid("live-demo", t("Try it live: broken UI vs. kiku-verified UI", "触って体感：壊れた UI vs kiku で守った UI"),
            p(t("Click both modals side by side. The left one passes a static screenshot yet breaks as soon as a user opens it; the right one is built with Kiku Reference.", "左右のモーダルをどちらも開いて比べてみてください。左はスクショでは綺麗に見えても開くと崩れ、右は kiku のルールで崩れないように組まれています。")),
            custom(liveDemoHtml, `[${t("Open the deliberately broken demo", "壊れたデモを開く")}](/demo-broken.html)`),
            custom(disclosure(t("Inspect the build-time kiku verify JSON from the broken demo", "左の壊れたデモを kiku verify で検査した JSON を見る"), code(esc(demoJson))), pre(demoJson, "json").md),
            link(t("Download full demo verification JSON", "デモの全検査結果 (JSON)"), "/report/demo.json")),
          sid("design-system", t("Built with its own MIT open-source design system", "このサイト自体が、そのまま使える MIT デザインシステム"),
            p(t("Kiku Reference is a zero-Tailwind design system with 11 accessible components and 382 audited light/dark contrast pairs. Copy the starter files directly—even without npm.", "Tailwind を使わず、kiku のトークンと標準 HTML だけで作ったデザインシステム「Kiku Reference」を MIT ライセンスで公開しています。npm なしでもそのままコピーして使えます。")),
            custom(dsMiniHtml, t("Includes 11 accessible roles (button, nav-link, badge, card, callout, input, table, code-block, tabs, dialog, disclosure) verified in light and dark themes.", "11 種類のアクセシブルなパーツ（button、nav-link、badge、card、callout、input、table、code-block、tabs、dialog、disclosure）を明暗両テーマで検証済み。"))),
          sid("proof", t("Measured on a real production app", "本番サイトとベンチマークでの実測"),
            custom(`<div class="grid">${metrics.map(([n, l]) => `<article class="${card("default")} stack stack-tight"><strong class="metric-value">${esc(n)}</strong><p>${esc(l)}</p></article>`).join("")}</div>`,
              metrics.map(([n, l]) => `- **${n}** — ${l}`).join("\n")),
            custom(`<div class="cluster">${href(t("Read the sakimyto.com case study", "sakimyto.com 導入事例を読む"), routePath("case", lang))} ${href(t("Benchmark data (JSON)", "ベンチマークデータ (JSON)"), "/data/benchmarks.json")}</div>`,
              `[${t("Read the sakimyto.com case study", "sakimyto.com 導入事例を読む")}](${ORIGIN}${routePath("case", lang)}) · [${t("Benchmark data (JSON)", "ベンチマークデータ (JSON)")}](${ORIGIN}/data/benchmarks.json)`)),
          sid("quickstart", t("Try kiku in 30 seconds", "30 秒で試す"),
            p(install),
            pre(githubInstall + "\n\n" + quickstart),
            custom(`<div class="hero-actions">
              ${dialog("quickstart-dialog", t("Open step-by-step guide", "導入ステップを見る"), t("Close", "閉じる"),
                `<p>${t("Clone and build the GitHub repo, run kiku check on your src folder, then point kiku verify at your local dev server.", "GitHub からビルドしたら、まず kiku check src でコードのバグを確認し、次にローカルサーバーへ kiku verify を当ててください。")}</p>
                 <p><a href="${routePath("docs", lang)}">${t("Read the full practical guide", "詳しい使い方ガイドを開く")}</a></p>`).trim()}
              <a class="${button("secondary")} btn-link" href="${REPO}">GitHub</a>
              <a class="${button("ghost")} btn-link" href="${routePath("docs", lang)}">${t("Docs", "使い方ガイド")}</a>
            </div>`, `[GitHub](${REPO}) · [${t("Docs", "使い方ガイド")}](${ORIGIN}${routePath("docs", lang)})`),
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
  return `<header class="stack hero"><p class="eyebrow">${esc(value.eyebrow)}</p><h1>${esc(value.title)}</h1><p class="lede">${esc(value.description)}</p>${value.lead?.html ?? ""}</header>` +
    value.sections.map(({ id, title, blocks }) =>
      `<section${id ? ` id="${esc(id)}"` : ""} class="stack lp-section"><h2>${esc(title)}</h2>${blocks.map((b) => b.html).join("\n")}</section>`).join("\n");
}
export function renderMarkdown(value: Content, path: string): string {
  return [`# ${value.title}`, `Source: ${ORIGIN}${path}`, value.description, value.lead?.md,
    ...value.sections.flatMap(({ title, blocks }) => [`## ${title}`, ...blocks.map((b) => b.md)])].filter(Boolean).join("\n\n") + "\n";
}
