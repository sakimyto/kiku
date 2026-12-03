import type { KikuOracleReport, MultiRouteVerifyReport } from "../src/index.ts";
import { KIKU_VERSION } from "../src/index.ts";
import { auditContrast } from "../design-system/contrast-pairs.ts";
import { tokens } from "../design-system/tokens.ts";
import { accordion, button, card, catalog, code, commandPalette, componentIndex, cssSwitch, dialog, disclosure, popover, showcase, table, tabs, toastQueue } from "../design-system/patterns.ts";
import { studioPage, labSections } from "./service-pages.ts";
import { benchmarks, caseData, invariantData } from "./data.ts";
import { downloadDir, ORIGIN, REPO, routePath, type Locale, type PageId } from "./routes.ts";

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
const lp = (id: string, title: string, subtitle: string, ...blocks: Block[]): Section =>
  ({ id, title, subtitle, blocks });
const grid = (title: string, heads: string[], rows: readonly (readonly (string | number)[])[]): Block =>
  ({ html: table(esc(title), heads.map(esc), rows.map((r) => r.map(noHexEsc))),
    md: [`**${title}**`, "", `| ${heads.map(pipe).join(" | ")} |`, `| ${heads.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.map(pipe).join(" | ")} |`)].join("\n") });

export type Evidence = { demo?: KikuOracleReport; report?: MultiRouteVerifyReport; contrast: ReturnType<typeof auditContrast>; invariants: ReturnType<typeof invariantData> };
const githubInstall = `git clone ${REPO}.git\ncd kiku\nbun install --frozen-lockfile\nbun run build\nKIKU_CLI="$PWD/dist/cli.js"`;
const quickstart = 'cd /path/to/your-app\nnode "$KIKU_CLI" check src --format pretty\nbunx playwright-core install chromium\nnode "$KIKU_CLI" verify http://localhost:5173 --routes /,/settings --budget 5000';

const comparePair = (
  beforeLabel: string, beforeTitle: string, beforeCode: string, beforeNote: string,
  afterLabel: string, afterTitle: string, afterCode: string, afterNote: string,
) => `<div class="compare-grid">
  <div class="diff-col diff-before">
    <span class="diff-label">${esc(beforeLabel)}</span>
    <h3>${esc(beforeTitle)}</h3>
    ${code(noHexEsc(beforeCode))}
    <p class="muted">${esc(beforeNote)}</p>
  </div>
  <div class="diff-col diff-after">
    <span class="diff-label">${esc(afterLabel)}</span>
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
      ...labSections(t).map(([title, html]) => s(title, custom(html, ""))));
    case "home": {
      const demo = data.demo ? { summary: data.demo.summary, partial: data.demo.partial,
        violations: data.demo.violations.map(({ code, severity, target, viewport }) => ({ code, severity, selector: target.selector, viewport })) } : undefined;
      const demoJson = demo ? JSON.stringify(demo, null, 2) : t("Verification pending.", "検証待ち。");
      const zeroJsCount = catalog("zero-js").length;
      const jsExtCount = catalog("js-extension").length;
      const totalComponents = componentIndex.length;
      const parity = latest.nativeParity;
      const title = t("Catch broken UI—and drop Tailwind when ready.", "UI の崩れを自動検出し、Tailwind すら剥がせる。");
      const heroTitleHtml = ja
        ? `UI の崩れを防ぎ、<span class="accent-text">Tailwind ゼロ</span>へ。`
        : `Catch broken UI—<span class="accent-text">drop Tailwind</span> when ready.`;
      const description = t(
        `kiku pairs a real-browser UI verifier with ${totalComponents} verified components (${zeroJsCount} zero-JS native HTML/CSS in Chromium + ${jsExtCount} optional JS extensions) and a native compiler emitting rules for ${parity.cliTailwindPct}% of production Tailwind 4.3 recognized candidates via CLI on sakimyto.com (${parity.targetCommit}).`,
        `kiku（規矩）は、実ブラウザ自動検証・${totalComponents} 種の検証済みコンポーネント（Chromium で JS 無効動作する ${zeroJsCount} 種＋オプトイン JS ${jsExtCount} 種）・ネイティブ CSS コンパイラ（sakimyto.com ${parity.targetCommit} の Tailwind 4.3 認識候補に対する CLI 出力率 ${parity.cliTailwindPct}% 実測）を 1 つにした AI 時代の CSS 基盤です。`,
      );
      const lede = t(
        "Find UI bugs in a real browser. Use verified components and compile your utilities without Tailwind.",
        "実ブラウザで UI の崩れを見つけます。検証済みの部品を使い、Tailwind なしで CSS を生成できます。",
      );
      const eyebrow = t(`kiku v${KIKU_VERSION} · ${totalComponents} Verified Components · Zero-JS First`, `規矩 · kiku v${KIKU_VERSION} · ${totalComponents} 検証済みコンポーネント`);

      const heroHtml = `<header class="hero-open blueprint-target">
        <div class="hero-grid">
          <div class="hero-copy">
            <p class="eyebrow">${esc(eyebrow)}</p>
            <h1>${heroTitleHtml}</h1>
            <p class="lede">${esc(lede)}</p>
            <div class="hero-actions">
              <a class="${button("primary")} btn-link" href="${routePath("studio", lang)}">${t("Try Free Studio", "無料スタジオを開く")}</a>
              <a class="${button("secondary")} btn-link" href="${routePath("lab", lang)}">${t("13 AI Bugs & Setup", "13種のバグ体験・導入")}</a>
            </div>
            <div class="hero-footnote">
              <span>MIT License</span>
              <span>${t(`${zeroJsCount} Zero-JS + ${jsExtCount} Opt-in JS`, `Zero-JS ${zeroJsCount}種 ＋ JS拡張 ${jsExtCount}種`)}</span>
              <span>${t(`Native candidate emit: ${parity.cliTailwindPct}% CLI`, `ネイティブ候補出力率: CLI ${parity.cliTailwindPct}%`)} · <code>${esc(parity.targetCommit)}</code></span>
            </div>
          </div>

          <aside class="console-frame blueprint-target" aria-label="${t("Interactive kiku playground", "その場で試せる kiku 検査盤")}">
            <div class="console-head">
              <strong class="mono-meta">${t("LIVE CHECK · TRY EDITING CLASSES", "ライブ検査 · クラスを書き換えて試す")}</strong>
              <span class="k-badge k-badge--tone-success">0 Tailwind</span>
            </div>
            <div class="stack stack-tight">
              <label for="hero-lint-input" class="mono-meta">${t("Type Tailwind / CSS classes below:", "クラス名を入力（例: block flex gap-4 / z-[9999] / k-card）")}</label>
              <input id="hero-lint-input" type="text" class="k-input focus-visible:outline-2 disabled:border-dashed invalid:border-border-danger" value="block flex gap-4" data-live-lint="hero-lint-output" />
              <output id="hero-lint-output" class="lint-out" aria-live="polite" data-state="fail">${t("ERROR conflict: competing display utilities (block / flex)", "ERROR 衝突: display 指定が重複 (block / flex)")}</output>
            </div>
            <div class="stack stack-tight" data-reference-menu data-menu-cmd="hero-cmd-out" data-menu-output="hero-preset-note">
              <div class="card-head">
                <button type="button" class="${button("secondary")}" aria-haspopup="menu" aria-expanded="false" aria-controls="hero-preset-menu">${t("Switch workflow preset ▾", "検証モードを切替 ▾")}</button>
                <span id="hero-preset-note" class="mono-meta" aria-live="polite">${t("Coexist with Tailwind v4", "Tailwind v4 共存モード")}</span>
              </div>
              <div id="hero-preset-menu" role="menu" class="k-menu" hidden>
                <button type="button" role="menuitem" class="k-menuitem hover:underline focus-visible:outline-2 disabled:border-dashed" tabindex="-1" data-cmd="$ kiku check src --format pretty" data-result="${t("Coexist with Tailwind v4", "Tailwind v4 共存モード")}"><span>${t("Static bug check (zero config)", "コードのバグ検査（設定なし）")}</span><span class="mono-meta">check</span></button>
                <button type="button" role="menuitem" class="k-menuitem hover:underline focus-visible:outline-2 disabled:border-dashed" tabindex="-1" data-cmd="$ kiku verify http://localhost:5173 --routes /,/settings" data-result="${t("Live Chromium probe", "実ブラウザ自動操作")}"><span>${t("Real-browser UI probe", "開いた UI を実ブラウザ検査")}</span><span class="mono-meta">verify</span></button>
                <button type="button" role="menuitem" class="k-menuitem hover:underline focus-visible:outline-2 disabled:border-dashed" tabindex="-1" data-cmd="$ kiku compile src --backend kiku-native --theme src/styles/app.css --audit" data-result="${t("Audit extracted native candidates (read-only)", "抽出候補のネイティブ出力可否を監査（書込なし）")}"><span>${t("Audit native candidate coverage", "ネイティブ出力できる候補を監査")}</span><span class="mono-meta">compile --audit</span></button>
              </div>
              <div id="hero-cmd-out" class="console-cmd">$ kiku check src --format pretty</div>
            </div>
            <div class="switch-row">
              <button type="button" role="switch" aria-checked="false" class="k-toggle hover:underline focus-visible:outline-2 disabled:border-dashed" data-html-attr="data-blueprint" data-html-value="on" data-status-target="sw-bp-state" data-on-text="ON" data-off-text="OFF"><span>${t("Blueprint lines", "設計線を表示")}</span><span id="sw-bp-state" class="mono-meta">OFF</span></button>
              <button type="button" role="switch" aria-checked="false" class="k-toggle hover:underline focus-visible:outline-2 disabled:border-dashed" data-html-attr="data-density" data-html-value="compact" data-status-target="sw-dn-state" data-on-text="ON" data-off-text="OFF"><span>${t("Compact density", "コンパクト密度")}</span><span id="sw-dn-state" class="mono-meta">OFF</span></button>
            </div>
          </aside>
        </div>
      </header>`;

      const ledgerItems = [
        [`Layer 0 · Zero-JS (${zeroJsCount})`, t("Native HTML/CSS interactions", `JS ゼロの標準 HTML/CSS ${zeroJsCount} 種`), t("Popover, Invoker Modal, Bottom Sheet, Hover Card, Split Button, Exclusive Accordion, Tree View, CSS Tabs, Star Rating, Swatches, Meter, Bento Grid, and :user-invalid forms—0 bytes of JS.", "Popover・Invoker Modal・Bottom Sheet・Hover Card・Split Button・排他アコーディオン・Tree View・CSS タブ・Star Rating・Swatches・Meter・Bento Grid まで 0 KB JS で動作します。")],
        [`Layer 1 · Opt-in JS (${jsExtCount})`, t("Zero-dep WAI-ARIA state machines", `0 依存の JS 拡張 ${jsExtCount} 種`), t("Command Palette, Combobox, Multi-Select Chips, OTP PIN Input, Tag Input, Resizable Split Pane, Context Menu, Inline Edit, File Dropzone, Stepper Wizard, and Toast Queue—opt in only where HTML needs help.", "Command Palette・Combobox・Multi-Select・OTP 入力・Tag 入力・Resizable Split Pane・Context Menu・Inline Edit・File Dropzone・Stepper Wizard など、HTML だけでは届かない操作だけ拡張で提供します。")],
        ["Layer 2 · Compiler & Oracle", t(`${parity.cliTailwindPct}% CLI extraction + Chromium diff`, `CLI 抽出 ${parity.cliTailwindPct}% ＋ 実ブラウザ差分検査`), t(`kiku-native emits CSS rules for ${parity.cliTailwindAfter}/${parity.cliTailwindTotal} Tailwind 4.3 recognized candidates via CLI (${parity.targetCommit}), compares computed styles via --compare-css, and probes recognized opened states in Chromium.`, `kiku-native が本番の Tailwind 4.3 認識候補に対し CLI で ${parity.cliTailwindPct}%（${parity.targetCommit}）のルールを出力し、--compare-css での計算スタイル差分検証と Chromium 状態検査まで実行できます。`)],
      ] as const;

      const leadHtml = `<div class="ledger-grid blueprint-target">
        ${ledgerItems.map(([k, h, body]) => `<div class="ledger-cell">
          <span class="eyebrow">${esc(k)}</span>
          <h3>${esc(h)}</h3>
          <p class="muted">${esc(body)}</p>
        </div>`).join("")}
      </div>`;
      const leadMd = ledgerItems.map(([k, h, body]) => `- **${k} (${h})**: ${body}`).join("\n");

      const compareEntries: readonly (readonly [string, string])[] = [
        [
          t("Conflicting CSS", "衝突・効かない CSS"),
          comparePair(
            t("Before · Plain Tailwind", "Before · 既存 Tailwind のみ"),
            t("Silent layout conflicts reach production", "効かないクラスがあってもビルドが通る"),
            `<nav class="block flex gap-4">\n  <a href="/blog">${t("All posts", "記事一覧")}</a>\n</nav>\n<!-- ${t("block & flex conflict; gap-4 does nothing", "block と flex が衝突し gap-4 も効かない")} -->`,
            t("Build, TypeScript, and static screenshots stay green while layout classes cancel each other out.", "ビルドも型検査もエラーを出さないため、レビューで見落とすとそのまま本番に残ります。"),
            t("After · kiku check", "After · kiku check を通す"),
            t("Isolated 2 real bugs across 474 files", "本番 474 ファイルから実バグ 2 件だけ抽出"),
            `$ kiku check src\nERROR conflicting-display: block / flex (LaserMaze.tsx:466)\nERROR inert-css: gap-4 on non-flex (blog.$slug.tsx:344)`,
            t("Tested on production sakimyto.com: 269 noisy alerts narrowed to 2 real bugs, then fixed to 0.", "本番サイト sakimyto.com でノイズを取り除き、実際に隠れていた 2 件を特定・修正しました。"),
          ),
        ],
        [
          t("Opened UI breaks", "開くと壊れる UI"),
          comparePair(
            t("Before · Static screenshots", "Before · スクショ目視のみ"),
            t("Closed UI looks fine; opened modal breaks", "閉じた状態は綺麗でも、開くとスマホで崩れる"),
            `.broken-modal {\n  position: fixed; left: 260px; width: 320px;\n  color: #9ca3af; background: #e5e7eb;\n}`,
            t("Screenshots never press buttons, so narrow-screen clipping, low contrast, and Tab leaks ship unnoticed.", "初期画面のスクショでは操作後の状態が映らず、モーダル崩れや Tab 迷子を見落とします。"),
            t("After · kiku verify", "After · kiku verify で自動操作"),
            t("Real browser clicks and verifies recognized states", "テスト 0 行で実ブラウザが押して検証"),
            `$ kiku verify http://localhost:5173 --routes /,/settings\nERROR VIEWPORT_CLIPPING (375x812)\nERROR COMPUTED_CONTRAST_FAIL\nERROR FOCUS_TRAP_ESCAPE`,
            t("Probes mobile and desktop automatically and prints exact selectors and measured violations.", "スマホ・PC 両幅で実際に開いて計測し、崩れた箇所と原因をそのまま報告します。"),
          ),
        ],
        [
          t("Dark mode contrast", "明暗コントラスト事故"),
          comparePair(
            t("Before · Ad-hoc palette classes", "Before · 都度カラー指定"),
            t("Low-contrast combinations slip in over time", "ダーク切替や薄いグレーで読めない箇所が混入"),
            `<p class="text-gray-400 bg-gray-200">\n  ${t("Workspace settings", "ワークスペース設定")}\n</p>\n<!-- ${t("Contrast ~2.1:1 (fails WCAG 4.5:1)", "コントラスト比 約 2.1:1 で基準未満")} -->`,
            t("Checking light and dark contrast by eye breaks down as soon as a product grows past a few pages.", "画面や状態が増えるほど、ライト・ダーク両方の視認性を目視だけで守り切るのは困難です。"),
            t("After · Semantic token contract", "After · 契約トークン ＋ 全件検査"),
            t(`${data.contrast.length} light & dark contrast checks audited`, `明暗 ${data.contrast.length} 件のコントラストをビルド時に自動チェック`),
            `.k-card {\n  background: var(--kiku-surface-card);\n  color: var(--kiku-ink-primary);\n}`,
            t("Switch Dark/Light in the header right now—every audited token pair stays above WCAG contrast thresholds.", "右上の「ダーク」ボタンで今すぐ切り替えられます。監査済みの全トークン配色は基準値を満たします。"),
          ),
        ],
        [
          t("AI CSS drift", "AI のスタイル逸脱"),
          comparePair(
            t("Before · Unconstrained AI edits", "Before · ルールなしの AI 実装"),
            t("One-off hex colors and z-[9999] pile up", "プロンプトのたびに独自値や z-[9999] が増殖"),
            `<div class="z-[9999] bg-[#f7f7f7] p-[13px]">\n  ${t("New ad-hoc styles every turn", "毎回ちがう色・余白が混ざる")}\n</div>`,
            t("AI writes UI quickly, but without a machine-checked contract your design system erodes within days.", "AI は速い反面、機械的に縛る契約がないと数日で全体の統一感が崩れてしまいます。"),
            t("After · Contract + Vite + MCP", "After · 契約 ＋ Vite ＋ MCP"),
            t("Guard Tailwind today, migrate off it over time", "今は Tailwind と共存、将来は完全移行へ"),
            `kikuVitePlugin({ backend: "tailwind-v4", scope: ".kiku-pilot" })\n// ${t("Plus stdio MCP server so AI checks before finishing", "MCP 経由で AI 自身が変更前に契約チェック")}`,
            t("Existing app.css stays byte-identical while new areas adopt contract-verified components.", "既存の app.css は 1 バイトも壊さず、新しい領域から段階的に契約 UI へ移行できます。"),
          ),
        ],
      ];

      const compareMd = [
        t("- **Conflicting CSS**: Plain Tailwind lets `block flex gap-4` pass silently; `kiku check` catches conflicting display and inert CSS.", "- **衝突・効かない CSS**: 既存 Tailwind では `block flex gap-4` が通過。`kiku check` が衝突・無効指定を検出。"),
        t("- **Opened UI breaks**: Screenshots miss opened modals; `kiku verify` clicks interactive controls in Chromium without hand-written tests.", "- **開くと壊れる UI**: スクショでは見えないモーダル崩れを `kiku verify` が実ブラウザ操作で検出。"),
        t(`- **Dark mode contrast**: Ad-hoc colors fail contrast; Kiku Reference runs ${data.contrast.length} light/dark contrast checks at build time.`, `- **明暗コントラスト事故**: ベタ書き配色の事故を、トークン契約と明暗 ${data.contrast.length} 件の自動検査で防止。`),
        t("- **AI CSS drift**: Unconstrained AI adds arbitrary styles; kiku shares contracts over CLI & MCP while coexisting with Tailwind v4.", "- **AI のスタイル逸脱**: 既存 Tailwind v4 と共存しながら、契約と MCP で逸脱を自動防止。"),
      ].join("\n");

      const workbenchHtml = `<div class="stage-band stack blueprint-target">
        <div class="compare-grid">
          <article class="${card("default")} stack stack-tight">
            <div class="card-head">
              <span class="diff-label">${t("PLAIN CSS FAILURE", "壊れた既存 CSS の例")}</span>
              <span class="k-badge k-badge--tone-danger">7 ERRORS</span>
            </div>
            <h3>${t("Clean screenshot. Broken when opened.", "閉じた画面は綺麗。開くと 3 箇所が壊れる")}</h3>
            <p class="muted">${t("Press the button inside: the opened modal clips on mobile, loses contrast, and lets Tab escape.", "中のボタンを押すと、狭い画面ではみ出し・低コントラスト・Tab 抜けが同時に起きます。")}</p>
            <iframe src="/demo-broken.html" loading="lazy" title="${t("Intentionally broken dialog demo", "意図的に壊したダイアログのデモ")}"></iframe>
          </article>

          <article class="${card("raised")} stack stack-tight">
            <div class="card-head">
              <span class="diff-label">${t(`ZERO-TAILWIND KIKU UI (${totalComponents} COMPONENTS)`, `Tailwind ゼロの実動 UI（${totalComponents} 種）`)}</span>
              <span class="k-badge k-badge--tone-success">0 ERRORS</span>
            </div>
            <h3>${t("Zero-JS Popover, Accordion & Switch + Opt-in Command Palette & Toast", "Zero-JS の Popover・排他アコーディオン ＋ 拡張 Command Palette・Toast")}</h3>
            <p class="muted">${t("Zero Tailwind, zero React. Native HTML handles Popover, Accordion, Switch, and Invoker Modal; opt-in JS powers Command Palette and Toasts.", "Tailwind も React もゼロ。Popover・排他アコーディオン・Switch は JS ゼロで動き、Command Palette や Toast は 0 依存 JS 拡張で動きます。")}</p>
            <div class="cluster">
              ${dialog("fixed-demo", t("Open modal", "モーダルを開く"), t("Close", "閉じる"),
                `<p>${t("Stays inside 375px and 1280px viewports, passes light/dark contrast, traps Tab cleanly, and restores focus to its opener on Escape.", "スマホ・PC 両幅に収まり、明暗コントラストを満たし、Tab を内部に留めて Esc で元のボタンへフォーカスを戻します。")}</p>
                 <p><a href="${routePath("reference", lang)}">${t(`Inspect all ${totalComponents} components`, `全 ${totalComponents} コンポーネントを見る`)}</a></p>`).trim()}
              ${popover("lp-native-popover", t("Zero-JS Popover", "Zero-JS ポップオーバー"), t("Opened with native popover=\"auto\"—0 bytes of JS. Press Escape or click outside to dismiss.", "HTML 標準の popover=\"auto\" で 0 KB JS 動作。Esc か外側クリックで閉じます。"))}
              ${toastQueue("lp-toast", t("Show Toast", "通知を出す"), t("Verified zero-Tailwind toast queued.", "Tailwind ゼロの通知を表示しました。"))}
            </div>
            <div class="cluster">
              ${cssSwitch("lp-zero-js-switch", t("Zero-JS native switch", "JS ゼロの標準スイッチ"))}
              ${commandPalette("lp-cmd", t("Command Palette", "コマンドパレット"), [
                [t("Run kiku check", "kiku check を実行"), "check"],
                [t("Run kiku verify", "kiku verify を実行"), "verify"],
                [t("Audit native candidates", "ネイティブ候補を監査"), "audit"],
              ])}
            </div>
            ${accordion("lp-native-acc", t("Zero-JS exclusive accordion", "JS ゼロの排他アコーディオン"), [
              [t(`Zero-JS Layer 0 (${zeroJsCount} patterns)`, `Layer 0 · Zero-JS（${zeroJsCount} 種）`), t("Popover, Invoker Modal, Bottom Sheet, Hover Card, Split Button, Exclusive Accordion, Tree View, CSS Tabs, Segmented Control, Star Rating, Swatches, Meter, Bento Grid, and :user-invalid forms run with javaScriptEnabled: false.", "Popover・Modal・Bottom Sheet・Hover Card・Split Button・排他アコーディオン・Tree View・CSS タブ・Star Rating・Swatches・Meter・Bento Grid などはブラウザの JS オフでも動作します。")],
              [t(`Opt-in Layer 1 (${jsExtCount} extensions)`, `Layer 1 · オプトイン JS（${jsExtCount} 種）`), t("Command Palette, Combobox, Multi-Select Chips, OTP PIN Input, Tag Input, Resizable Split Pane, Context Menu, Inline Edit, File Dropzone, Stepper Wizard, Action Menu, and Toast Queue load only when needed.", "Command Palette・Combobox・Multi-Select・OTP 入力・Tag 入力・Resizable Split Pane・Context Menu・Inline Edit・File Dropzone・Stepper Wizard など高度な操作だけを 0 依存 JS 拡張として分離しています。")],
            ])}
            <div class="cluster">
              <a class="k-nav-link" href="${routePath("reference", lang)}">${t(`Browse all ${totalComponents} components →`, `全 ${totalComponents} コンポーネント一覧 →`)}</a>
              <a class="k-nav-link" href="/${downloadDir}/patterns.html">${t(`Open live ${totalComponents}-widget playground →`, `${totalComponents} 種フル実動デモを開く →`)}</a>
            </div>
          </article>
        </div>
        ${disclosure(t("Inspect the build-time kiku verify JSON from the broken modal", "左の壊れたデモを kiku verify で検査した生 JSON を開く"), code(esc(demoJson)))}
        <div class="cluster">${href(t("Download full demo report (JSON)", "デモの全検査結果 (JSON)"), "/report/demo.json")} ${href(t("Site self-audit report", "このサイトの自己検証レポート"), routePath("report", lang))}</div>
      </div>`;

      const meters = [
        [t("Static CSS bug detection & live Chromium oracle", "コード検査 ＆ 実ブラウザ自動検証"), "100%", "bar-fill--100", t(`Shipped · 0 errors / 0 warnings on 18 routes + ${totalComponents}-widget starter (${data.contrast.length} contrast checks)`, `実装済み · 全 18 ページ＋${totalComponents} コンポーネント（${data.contrast.length} コントラスト検査）を Chromium 実測合格`)],
        [t("Zero-JS native HTML/CSS + Opt-in JS component catalog (HTTP + MCP)", "検証済みコンポーネントカタログ（Zero-JS ＋ JS 拡張 · HTTP ＆ MCP 配信）"), `${totalComponents} (${zeroJsCount} + ${jsExtCount})`, "bar-fill--100", t(`Shipped · ${zeroJsCount} verified with JS disabled + ${jsExtCount} zero-dep JS extensions served via /data/components.json & kiku mcp`, `実装済み · JS 無効で動く ${zeroJsCount} 種 ＋ 0 依存 JS 拡張 ${jsExtCount} 種を /data/components.json と kiku mcp でオフライン配信`)],
        [t("Single-command CLI candidate extraction & emission (kiku compile --audit)", "CLI 一発抽出＆出力率（kiku compile --audit）"), `${parity.cliTailwindPct}% (${parity.cliTailwindAfter}/${parity.cliTailwindTotal})`, "bar-fill--98", t(`Against Tailwind 4.3 recognized candidates on sakimyto.com ${parity.targetCommit} (up from ${parity.cliTailwindBeforePct}%; 100% direct compiler on 3a4bdf57)`, `sakimyto.com ${parity.targetCommit} の Tailwind 4.3 認識候補比（${parity.cliTailwindBeforePct}% から向上。直接入力は 3a4bdf57 で 100%）`)],
        [t("Route-by-route computed-style parity diff & cross-engine oracle", "ルート別 計算スタイル差分 ＋ マルチブラウザ検証"), t("SHIPPED", "実装済み"), "bar-fill--100", t("Shipped in 0.1.0 · --browser chromium|firefox|webkit, ::before/::after diff, and --compare-report-html", "0.1.0 実装済み · --browser chromium|firefox|webkit・擬似要素差分・--compare-report-html 出力")],
      ] as const;

      const phases = [
        [
          "Stage 1",
          t("IN 0.1.0", "0.1.0 実装済み"),
          true,
          t("Static Check + Cross-Engine Oracle", "静的検査 ＋ 3 エンジン自動検証"),
          t("Contract-free bug detection, WCAG contrast auditing, and zero-test state probing via --browser chromium|firefox|webkit.", "契約なしの CSS バグ検出、WCAG コントラスト監査、--browser chromium|firefox|webkit によるテスト不要な状態自動検証。"),
        ],
        [
          "Stage 2",
          t("IN 0.1.0", "0.1.0 実装済み"),
          true,
          t(`${totalComponents} Widgets + ${parity.cliTailwindPct}% Extractor + MCP`, `${totalComponents} 検証UI ＋ ${parity.cliTailwindPct}% 抽出 ＋ MCP`),
          t(`Shipped ${zeroJsCount} Zero-JS + ${jsExtCount} JS-extension components (${data.contrast.length} contrast checks), ${parity.cliTailwindPct}% CLI candidate extraction on production TSX (${parity.targetCommit}), and offline kiku://components catalog over kiku mcp.`, `Zero-JS ${zeroJsCount} 種＋JS 拡張 ${jsExtCount} 種（${data.contrast.length} 件の配色監査）、本番 TSX（${parity.targetCommit}）の CLI 抽出 ${parity.cliTailwindPct}%、kiku mcp からのオフラインカタログ配信を実装済み。`),
        ],
        [
          "Stage 3",
          t("IN 0.1.0", "0.1.0 実装済み"),
          true,
          t("Parity Diff + Pseudo-Elements + HTML Report", "計算スタイル差分 ＋ 擬似要素 ＋ 移行レポート"),
          t("Compare baseline Tailwind CSS against kiku-native across elements and ::before/::after via --compare-css and export an escaped HTML report via --compare-report-html.", "kiku compile --compare-css で要素と ::before/::after の計算済みスタイルを比較し、--compare-report-html で移行判断用の HTML レポートを出力できます。"),
        ],
        [
          "v1.0",
          t("TARGET", "到達点"),
          false,
          t("npm Publish & Guided Route Migration", "npm 正式公開 ＆ 自動段階移行"),
          t("Publish @sakimyto/kiku to npm, and automate guided route-by-route Tailwind removal.", "npm 正式公開、既存アプリ向けの対話的な段階移行ワークフローを完成させます。"),
        ],
      ] as const;

      const roadmapHtml = `<div class="stack blueprint-target">
        <div class="chart-frame">
          <div class="card-head">
            <h3>${t("Measured capabilities today vs. v1.0 target", "現在地（実測済み機能）と v1.0 到達点")}</h3>
            <span class="mono-meta">${t("Honest baseline · Planned milestone", "実測値と未実装計画を明確に分離")}</span>
          </div>
          <ul class="meter-list">
            ${meters.map(([name, pct, cls, note]) => `<li class="meter-row">
              <div class="meter-head"><strong>${esc(name)}</strong><span class="mono-meta">${esc(pct)}</span></div>
              <div class="bar-track" aria-hidden="true"><div class="bar-fill ${cls}"></div></div>
              <span class="mono-meta">${esc(note)}</span>
            </li>`).join("")}
          </ul>
        </div>
        <div class="roadmap-grid">
          ${phases.map(([ver, state, now, heading, body]) => `<article class="roadmap-phase${now ? " roadmap-phase--now" : ""}">
            <div class="card-head">
              <strong class="eyebrow">${esc(ver)}</strong>
              <span class="k-badge ${now ? "k-badge--tone-success" : "k-badge--tone-neutral"}">${esc(state)}</span>
            </div>
            <h3>${esc(heading)}</h3>
            <p class="muted">${esc(body)}</p>
          </article>`).join("")}
        </div>
      </div>`;

      const roadmapMd = [
        ...meters.map(([n, pct, , note]) => `- **${n}**: ${pct} (${note})`),
        "",
        ...phases.map(([ver, state, , h, b]) => `- **${ver} [${state}] ${h}**: ${b}`),
      ].join("\n");

      const metrics = [
        [t("Static check (474 prod files)", "静的検査（本番 474 ファイル）"), `${latest.static.before} → ${latest.static.afterDiscovery}`, t("Removed noise on sakimyto.com to isolate 2 real bugs—then fixed both to reach 0.", "sakimyto.com のノイズを除去し、実バグ 2 件を特定・修正して 0 件へ。")],
        [t(`Live verify (${latest.live.routes} routes)`, `実ブラウザ検証（本番 ${latest.live.routes} ページ）`), `${latest.live.beforeRange} → ${latest.live.after}`, t("Cut live errors dramatically on production routes (partial timeout reported openly).", "実サイトのライブエラーを大幅削減（未完了理由もそのまま公開）。")],
        [t("Seeded defect benchmark", "ベンチマーク検出率"), `${benchmarks.detection.found} / ${benchmarks.detection.total}`, t(`Caught all ${benchmarks.detection.total} UI defects with ${benchmarks.detection.falsePositives} false positives on healthy controls.`, `既知の UI 不具合 ${benchmarks.detection.total} 件を誤検出 ${benchmarks.detection.falsePositives} 件で全検出。`)],
      ] as const;

      const quickSteps = [
        ["01", t("Clone & build", "取得してビルド"), t("Clone from GitHub and build once with Bun.", "GitHub からクローンし、Bun で一度ビルドします。")],
        ["02", t("Check your source", "コードのバグを検査"), t("Run kiku check src—no contract file needed.", "設定ファイルなしで kiku check src を実行。")],
        ["03", t("Verify opened UI", "実ブラウザで開いて検査"), t("Point kiku verify at localhost to probe modals, tabs, and contrast.", "ローカル URL を渡すだけでモーダルや配色を自動検査。")],
      ] as const;

      const quickHtml = `<div class="compare-grid">
        <div class="stack">
          <ol class="step-list">
            ${quickSteps.map(([n, h, b]) => `<li class="step-item"><span class="eyebrow">${esc(n)}</span><div class="stack stack-tight"><strong>${esc(h)}</strong><span class="muted">${esc(b)}</span></div></li>`).join("")}
          </ol>
          <p class="muted">${esc(install)}</p>
          <div class="hero-actions">
            ${dialog("quickstart-dialog", t("Open setup notes", "導入メモを開く"), t("Close", "閉じる"),
              `<p>${t("Clone and build the GitHub repo, run kiku check on your src folder, then point kiku verify at your local dev server.", "GitHub からビルドしたら、まず kiku check src でコードのバグを確認し、次にローカルサーバーへ kiku verify を当ててください。")}</p>
               <p><a href="${routePath("docs", lang)}">${t("Read the full practical guide", "詳しい使い方ガイドを開く")}</a></p>`).trim()}
            <a class="${button("secondary")} btn-link" href="${REPO}">GitHub</a>
            <a class="${button("ghost")} btn-link" href="${routePath("docs", lang)}">${t("Docs", "使い方ガイド")}</a>
          </div>
        </div>
        <div class="stack stack-tight">
          <span class="mono-meta">TERMINAL · QUICKSTART</span>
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
          s(t("Free tools", "無料ツール"), custom(`<div class="ledger-grid">${[
            ["check", t("Check & fix a snippet", "コードを検査・修正")],
            ["palette", t("Generate an AA palette", "AA 配色を作成")],
            ["live", t("Audit a live page", "ページを実測")],
          ].map(([tab, name]) => `<a class="ledger-cell" href="${routePath("studio", lang)}#tab=${tab}">${name}</a>`).join("")}</div>`, routePath("studio", lang)),
            link(t("Explore the Bug Lab", "バグ体験と導入設定へ"), routePath("lab", lang))),
          lp("compare",
            t("Plain CSS vs. kiku", "既存 CSS だけだとこう → kiku ならこう"),
            t("Keep Tailwind today. Compare what slips past plain CSS with what kiku catches.", "既存 CSS が見落としやすい 4 つの罠を、タブで比較できます。"),
            custom(tabs("compare", t("Plain CSS vs. kiku comparisons", "既存 CSS と kiku の比較"), compareEntries), compareMd)),
          lp("workbench",
            t("Zero-Tailwind interaction lab", "Tailwind ゼロでここまで動く：実動インタラクション"),
            t("Compare a broken plain-CSS modal against components built strictly with Kiku Reference.", "壊れた既存 CSS モーダルと、Tailwind 不使用の kiku パーツを触り比べられます。"),
            custom(workbenchHtml, `[${t("Open the deliberately broken demo", "壊れたデモを開く")}](/demo-broken.html)\n\n${pre(demoJson, "json").md}`)),
          lp("roadmap",
            t("Native candidate coverage & roadmap", "ネイティブ候補出力率の実測と将来計画"),
            t(`kiku-native now emits CSS rules for ${parity.cliTailwindPct}% of production Tailwind 4.3 recognized candidates via CLI on sakimyto.com (${parity.targetCommit}) alongside ${totalComponents} verified zero-Tailwind components.`, `kiku-native は本番 sakimyto.com（${parity.targetCommit}）の Tailwind 4.3 認識候補に対し CLI で ${parity.cliTailwindPct}% のルールを出力し、${totalComponents} 種の検証済み UI を標準装備しました。`),
            custom(roadmapHtml, roadmapMd)),
          lp("proof",
            t("Measured on production sakimyto.com", "本番サイトでの実測"),
            t("Every figure below comes from real production scans and bounded benchmarks—no synthetic hype.", "サンプルだけでなく、本番運用の Tailwind サイト sakimyto.com で実測した数値です。"),
            custom(`<div class="ledger-grid blueprint-target">${metrics.map(([labelText, val, desc]) => `<div class="ledger-cell">
              <span class="mono-meta">${esc(labelText)}</span>
              <strong class="metric-value">${esc(val)}</strong>
              <p class="muted">${esc(desc)}</p>
            </div>`).join("")}</div>`,
              metrics.map(([h, n, l]) => `- **${n} (${h})** — ${l}`).join("\n")),
            custom(`<div class="cluster">${href(t("Read the sakimyto.com case study", "sakimyto.com 導入事例を読む"), routePath("case", lang))} ${href(t("Historical benchmark (JSON)", "過去のベンチマーク (JSON)"), "/data/benchmarks.json")}</div>`,
              `[${t("Read the sakimyto.com case study", "sakimyto.com 導入事例を読む")}](${ORIGIN}${routePath("case", lang)}) · [${t("Historical benchmark (JSON)", "過去のベンチマーク (JSON)")}](${ORIGIN}/data/benchmarks.json)`)),
          lp("quickstart",
            t("Try kiku in 30 seconds", "30 秒で試す"),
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
    `<section${id ? ` id="${esc(id)}"` : ""} class="stack lp-section blueprint-target"><div class="section-head"><h2>${esc(title)}</h2>${subtitle ? `<p class="lede">${esc(subtitle)}</p>` : ""}</div>${blocks.map((b) => b.html).join("\n")}</section>`).join("\n");
}
export function renderMarkdown(value: Content, path: string): string {
  return [`# ${value.title}`, `Source: ${ORIGIN}${path}`, value.description, value.lead?.md,
    ...value.sections.flatMap(({ title, subtitle, blocks }) => [`## ${title}`, subtitle, ...blocks.map((b) => b.md)])].filter(Boolean).join("\n\n") + "\n";
}
