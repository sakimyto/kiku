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
export const starterFiles = ["README.md", "LICENSE", "kiku.contract.ts", "tokens.ts", "tokens.json", "kiku.css", "patterns.html", "patterns.js", "theme.js", "sha256sums.txt"] as const;
type Block = { html: string; md: string };
type Section = { title: string; blocks: Block[] };
export type Content = { title: string; description: string; eyebrow: string; lead?: Block; sections: Section[]; faq?: [string, string][] };
const p = (text: string): Block => ({ html: `<p class="prose">${esc(text)}</p>`, md: text });
const link = (title: string, url: string): Block => ({ html: `<p>${href(title, url)}</p>`, md: `[${title}](${url.startsWith("/") ? ORIGIN + url : url})` });
const pre = (text: string, lang = "sh"): Block => ({ html: code(esc(text)), md: `\`\`\`${lang}\n${text}\n\`\`\`` });
const custom = (html: string, md: string): Block => ({ html, md });
const s = (title: string, ...blocks: Block[]): Section => ({ title, blocks });
const textCell = (value: unknown) => esc(value).replace(/(^|[^&])#(?=[\da-f]{3,8}\b)/gi, "$1&#35;");
const grid = (title: string, heads: string[], rows: readonly (readonly (string | number)[])[]): Block =>
  ({ html: table(esc(title), heads.map(esc), rows.map((r) => r.map(textCell))),
    md: [`**${title}**`, "", `| ${heads.map(pipe).join(" | ")} |`, `| ${heads.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.map(pipe).join(" | ")} |`)].join("\n") });

export type Evidence = { demo?: KikuOracleReport; report?: MultiRouteVerifyReport; contrast: ReturnType<typeof auditContrast>; invariants: ReturnType<typeof invariantData> };
const githubInstall = `git clone ${REPO}.git\ncd kiku\nbun install --frozen-lockfile\nbun run build`;
const quickstart = 'bun run kiku check /path/to/your-app/src --format pretty\nbunx playwright-core install chromium\nbun run kiku verify http://localhost:5173 --routes /,/settings --budget 5000';

export function content(page: PageId, lang: Locale, data: Evidence): Content {
  const ja = lang === "ja";
  const t = (en: string, jp: string) => ja ? jp : en;
  const { earlier, latest } = caseData;
  const limits = t("kiku does not replace Tailwind, component libraries, business-logic tests, or manual accessibility testing. It probes recognized states and reports partial runs. It does not repair or rewrite your source.",
    "kiku は Tailwind、コンポーネントライブラリ、業務ロジックのテスト、手動アクセシビリティ検査を置き換えません。認識できる状態を検査し、未完了を報告します。ソースは書き換えません。");
  const install = t(`Start with the public GitHub repository. Use npm only after @sakimyto/kiku@${KIKU_VERSION} is listed in the registry. A version in this branch or in a download path does not mean it has been published.`,
    `まず公開 GitHub リポジトリから試せます。npm は @sakimyto/kiku@${KIKU_VERSION} がレジストリに掲載されてから利用してください。ブランチや配布パスのバージョン表記は公開済みを意味しません。`);
  const summary = (title: string, description: string, eyebrow: string, ...sections: Section[]): Content =>
    ({ title, description, eyebrow, sections });
  switch (page) {
    case "home": {
      const demo = data.demo ? { summary: data.demo.summary, partial: data.demo.partial,
        violations: data.demo.violations.map(({ code, severity, target, viewport }) => ({ code, severity, selector: target.selector, viewport })) } : undefined;
      const demoJson = demo ? JSON.stringify(demo, null, 2) : t("Verification pending.", "検証待ち。");
      const title = t("Screenshots pass. Opened states break.", "スクリーンショットは通る。開くと壊れる。");
      const description = t("kiku checks design contracts in source and probes opened UI states in a real browser, without hand-written test cases.", "kiku は設計契約をソースで点検し、手書きのテストケースなしに実ブラウザで開いた UI を検査します。");
      const metrics = [
        [`${latest.static.before} → ${latest.static.afterDiscovery}`, t("Static findings after discovery and test exclusion", "テーマ自動検出・テスト除外後の静的指摘")],
        [`${latest.live.beforeRange} → ${latest.live.after}`, t(`Live errors on ${latest.live.routes} pilot routes (partial)`, `パイロット ${latest.live.routes} ルートのライブエラー（未完了）`)],
        [`${benchmarks.detection.found}/${benchmarks.detection.total}`, t("Seeded benchmark defects detected", "ベンチマークで検出した既知の欠陥")],
      ];
      return summary(title, description, t("kiku · Live UI state oracle", "kiku · ライブ UI 状態検査"),
        s(t("See the bug a screenshot misses", "スクリーンショットで見えない不具合を試す"),
          custom(`<iframe src="/demo-broken.html" loading="lazy" title="${t("Intentionally broken dialog demo", "意図的に壊したダイアログのデモ")}"></iframe>`,
            `[${t("Open the deliberately broken demo", "意図的に壊したデモを開く")}](/demo-broken.html)`),
          custom(tabs("broken", t("Evidence views", "検査結果の表示"),
            [[t("What failed", "検出された不具合"), t("Open the demo. The panel clips on narrow screens, text loses contrast, and Tab moves outside the dialog.", "デモを開くと、狭い画面ではパネルがはみ出し、文字のコントラストが不足し、Tab がダイアログ外へ移動します。")],
              [t("Verify JSON", "検証 JSON"), t("The full build-time sample is below.", "下にビルド時の出力を掲載しています。")]]),
            t("The demo fails clipping, contrast, and focus containment checks.", "デモははみ出し、コントラスト、フォーカス閉じ込めの検査に失敗します。")),
          custom(disclosure(t("Read build-time kiku verify JSON", "ビルド時の kiku verify JSON を読む"), code(esc(demoJson))), pre(demoJson, "json").md),
          link(t("Download the full demo report", "デモの全検査結果"), "/report/demo.json")),
        s(t("Measured on real and seeded failures", "実サイトとベンチマークでの実測"),
          custom(`<div class="grid">${metrics.map(([n, l]) => `<div class="${card()}"><strong class="spec-title">${n}</strong><p>${l}</p></div>`).join("")}</div>`, metrics.map(([n, l]) => `- **${n}** — ${l}`).join("\n")),
          link(t("Pilot methods and measurements", "パイロットの方法と実測"), routePath("case", lang)),
          link(t("Benchmark data and commands", "ベンチマークのデータとコマンド"), "/data/benchmarks.json")),
        s(t("Quickstart", "クイックスタート"), p(install), link("GitHub", REPO),
          custom(dialog("quickstart", t("Open quickstart", "クイックスタートを開く"), t("Close", "閉じる"),
            `<p>${t("Build the GitHub source, then follow the guide.", "GitHub のソースをビルドし、ガイドに沿って試してください。")}</p><p>${href(t("Open the guide", "ガイドを開く"), routePath("docs", lang))}</p>`), pre(githubInstall + "\n" + quickstart).md),
          custom(disclosure(t("What kiku does NOT do", "kiku がしないこと"), esc(limits)), limits)));
    }
    case "reference": {
      const tokenRows = Object.entries(tokens).flatMap(([group, members]) => Object.entries(members)
        .map(([name, entry]) => [`${group}.${name}`, show(entry.light), show(entry.dark)]));
      const contrast = data.contrast;
      return summary("Kiku Reference",
        t("An MIT-licensed, zero-Tailwind reference design system with semantic tokens, all eleven roles, and audited light and dark palettes.",
          "セマンティックトークン、全11ロール、明暗別のコントラスト検査を備えた、Tailwind 不使用の MIT デザインシステム。"),
        t("Open-source design system", "オープンソースデザインシステム"),
        s(t("Try the live patterns", "実際のパターンを試す"),
          custom(`<div id="patterns">${showcase(ja)}</div>`, t("Patterns demonstrate button, nav-link, badge, card, callout, input, table, code-block, tabs, dialog and disclosure.", "button、nav-link、badge、card、callout、input、table、code-block、tabs、dialog、disclosure を試せます。")),
          p(t("Tabs support Left, Right, Home and End with roving focus. A native dialog loops Tab and Shift+Tab, closes with Escape and returns focus to its opener.", "タブは左右キー、Home、End で移動します。標準ダイアログは Tab と Shift+Tab を内部で循環し、Escape で閉じて開いたボタンへフォーカスを戻します。"))),
        s(t("Fluid type specimen", "流動タイポグラフィの見本"),
          custom(Object.keys(tokens.typography).map((n) => `<p class="spec-${n}">${n} · ${t("The interface responds", "画面に合わせて変わる文字")}</p>`).join(""), Object.keys(tokens.typography).join(", "))),
        s(t("Download the MIT starter", "MIT スターターをダウンロード"), p(t("Open patterns.html next to the downloaded CSS and scripts. The files are usable without npm. The degit command below needs a Git ref containing the starter.", "CSS とスクリプトを同じフォルダに置いて patterns.html を開けます。npm は不要です。下の degit コマンドにはスターターを含む Git ref が必要です。")),
          pre("npx degit sakimyto/kiku/design-system/starter\nsha256sum -c sha256sums.txt"),
          ...starterFiles.map((file) => link(file, `/${downloadDir}/${file}`))),
        s(t("All design tokens", "全デザイントークン"), grid(t("Theme values", "テーマごとの値"), ["Token", "Light", "Dark"], tokenRows)),
        s(t("WCAG contrast matrix", "WCAG コントラストマトリクス"),
          p(t(`${contrast.length} role/state/theme checks passed. Normal text ≥ 4.5:1, primary text ≥ 7:1, and meaningful indicators and boundaries ≥ 3:1.`, `ロール・状態・テーマの組み合わせ ${contrast.length} 件が通過。通常文字は 4.5:1、主要文字は 7:1、意味のある境界・状態表示は 3:1 以上。`)),
          grid(t("Audited token pairs", "検査したトークンの組"), ["Role", "State", "Theme", "FG", "BG", "Min", "Ratio"],
            contrast.map((r) => [r.role, r.state, r.theme, r.fgToken, r.bgToken, r.minRatio, r.ratio]))));
    }
    case "docs":
      return summary(t("Practical guide", "実践ガイド"), t("Run check and verify, adopt contracts alongside Tailwind v4, and connect the MCP server over stdio.", "check と verify を実行し、Tailwind v4 と契約を共存させ、stdio で MCP に接続します。"), "kiku CLI",
        s(t("Build and run", "ビルドと実行"), p(install), pre(githubInstall), pre(quickstart),
          p(t("Run the example from your app with the built CLI and replace localhost with a running site you control.", "ビルドした CLI をアプリのディレクトリから実行し、localhost は検査権限のある稼働中のサイトに置き換えます。"))),
        s("check", p(t("Without a contract, check reports source bugs, not policy-only findings. It auto-discovers Tailwind v4 @theme data from source CSS. Test files are excluded by default. Use --include-tests to include them, --strict-policy to enable policy checks, or --contract to load your rules.", "契約なしの check はソースのバグに絞ります。Tailwind v4 の @theme をソース CSS から自動検出し、既定ではテストを除外します。--include-tests でテストを含め、--strict-policy で方針検査を有効にし、--contract で契約を指定できます。")),
          pre("kiku check src --format json\nkiku check src --strict-policy --include-tests")),
        s("verify", p(t("Start the app first. --routes supplies a comma-separated list. --budget is milliseconds per route. Inspect partial and partialReasons for incomplete coverage. Errors take precedence over a partial result.", "先にアプリを起動します。--routes はカンマ区切り、--budget はルートごとのミリ秒です。未完了は partial と partialReasons で確認します。確定エラーは未完了より優先されます。")),
          pre("kiku verify http://localhost:5173 --routes /,/settings --budget 5000 --report-html audit.html"),
          grid(t("Exit codes", "終了コード"), [t("Code", "コード"), t("Meaning", "意味")], [
            [0, t("Success", "成功")], [1, t("Confirmed findings or a failed route", "確定指摘、またはルートの失敗")],
            [2, t("Invalid usage or command-level failure", "引数不正、またはコマンドの失敗")], [3, t("Incomplete, without a confirmed error", "確定エラーはないが未完了")]])),
        s(t("Design contract and Vite coexistence", "設計契約と Vite 共存"), p(t("Define semantic tokens and role recipes in kiku.contract.ts. Keep the existing Tailwind v4 pipeline. With @sakimyto/kiku/vite, use backend: 'tailwind-v4' and scope the emitted CSS to your pilot root.", "kiku.contract.ts にトークンとロールを定義します。既存の Tailwind v4 は維持し、@sakimyto/kiku/vite の backend: 'tailwind-v4' と scope で出力 CSS を試験領域に限定します。")),
          pre("import { kikuVitePlugin } from '@sakimyto/kiku/vite';\n// In vite.config.ts plugins:\nkikuVitePlugin({ backend: 'tailwind-v4', scope: '.kiku-pilot' })", "ts"), link("Kiku Reference", routePath("reference", lang))),
        s("MCP stdio", p(t("Configure an MCP client to spawn the built CLI over stdio. stdout carries JSON-RPC. Use an absolute executable path and run it from your project directory.", "MCP クライアントからビルド済み CLI を stdio で起動します。stdout は JSON-RPC 専用です。実行ファイルを絶対パスで指定し、対象プロジェクトを作業ディレクトリにします。")),
          pre(JSON.stringify({ mcpServers: { kiku: { command: "node", args: ["/path/to/kiku/dist/cli.js", "mcp"] } } }, null, 2), "json")));
    case "case":
      return summary(t("sakimyto.com pilot", "sakimyto.com 導入パイロット"),
        t("Two snapshots of a production Tailwind app show what static check, live verification, and scoped Vite coexistence measured.", "本番 Tailwind アプリへの静的検査、実ブラウザ検証、Vite の隔離共存を2時点の実測で比較します。"), t("Primary evidence and its limits", "一次記録とその限界"),
        s(t("Earlier pilot", "初回パイロット"), p(`${earlier.date} · ${earlier.targetCommit} · ${earlier.files} TSX`),
          grid("kiku check", ["Before", "After", "Policy noise", "Header hover", "Inert CSS"], [[earlier.static.before, earlier.static.after, earlier.static.policyNoise, earlier.static.realHover, earlier.static.inert]]),
          p(t("Conflicting light-mode hover utilities in Header.tsx remained visible after policy noise was removed. An inert inline label declaration in ClassicPrompt.tsx was the other finding.", "方針ノイズを除いた後も Header.tsx のライトモードで競合する hover ユーティリティと、ClassicPrompt.tsx の効果がないインライン指定が残りました。")),
          grid("kiku verify", ["Route", "Duration (ms)", "Widgets", "Errors", "Warnings", "Partial"], earlier.live.routes.map((r, i) => [r, earlier.live.durationMs[i]!, earlier.live.widgets[i]!, earlier.live.errors[i]!, earlier.live.warnings[i]!, String(earlier.live.partial[i])])),
          pre(earlier.commands.join("\n")), link(t("Original case study in kiku", "kiku の初回記録"), earlier.evidence)),
        s(t("Stage 1 hardening", "Stage 1 の改善"), p(`${latest.date} · ${latest.targetCommit} · ${latest.files} files · ${latest.productionFiles} non-test production files`),
          grid("kiku check", ["Baseline", "After theme discovery & test exclusion", "After fix (handoff)", "Changed lines (handoff)"],
            [[latest.static.before, latest.static.afterDiscovery, latest.static.afterFix, latest.static.fixLines]]),
          grid("kiku verify", ["Routes", "Widgets", "Errors before → after", "Warnings before → after", "Partial before / after"],
            [[latest.live.routes, latest.live.widgets, `${latest.live.before} → ${latest.live.after}`, `${latest.live.warningsBefore} → ${latest.live.warningsAfter}`, `${latest.live.partialBefore} / ${latest.live.partialAfter}`]]),
          p(t(`Baseline kiku ${latest.kikuBefore} vs ${latest.kikuAfter}. Both live runs exited with confirmed errors and were partial. Remaining mobile tab-key errors: ${latest.live.remaining}. After-run partial reason: ${latest.live.partialAfterReasons.join(", ")}.`,
            `kiku ${latest.kikuBefore} と ${latest.kikuAfter} の比較です。ライブ検査は両方とも確定エラーがあり未完了でした。残ったモバイルのタブキー操作エラーは ${latest.live.remaining}。改善後の未完了理由は ${latest.live.partialAfterReasons.join(", ")}。`)),
          pre(latest.commands.join("\n")), link(t("Stage 1 ledger", "Stage 1 台帳"), latest.evidence)),
        s(t("Coexistence, not replacement", "置き換えではなく共存"),
          p(t(`Tailwind ${earlier.native.tailwind}: ${earlier.native.supported} of ${earlier.native.total} generated utilities were compatible with kiku-native in the earlier sample (ceiling ${earlier.native.ceiling}%). Keep Tailwind for an existing app.`, `Tailwind ${earlier.native.tailwind} の初回サンプルでは、生成ユーティリティ ${earlier.native.total} 種中 ${earlier.native.supported} 種が kiku-native と互換（上限 ${earlier.native.ceiling}%）でした。既存アプリでは Tailwind を維持します。`)),
          p(t(`The first scoped Vite ${earlier.coexistence.viteMajor} build completed with ${earlier.coexistence.clientModules} client modules and ${earlier.coexistence.ssrModules} SSR modules. Its baseline and scoped app.css hashes matched.`,
            `初回の Vite ${earlier.coexistence.viteMajor} 隔離ビルドはクライアント ${earlier.coexistence.clientModules}、SSR ${earlier.coexistence.ssrModules} モジュールで成功し、app.css のハッシュが基点と一致しました。`)),
          p(t(`The latest handoff reports identical ${latest.coexistence.hashAlgorithm} app.css output, global style diff ${latest.coexistence.globalStyleDiff}, and design-ratchet violations=${latest.coexistence.ratchetViolations}. The zero static result after the ${latest.static.fixLines}-line fix is also a handoff result, not a rerun on this site.`,
            `最新の引き継ぎでは app.css の ${latest.coexistence.hashAlgorithm} が一致し、グローバルスタイル差分 ${latest.coexistence.globalStyleDiff}、design-ratchet は violations=${latest.coexistence.ratchetViolations} でした。${latest.static.fixLines} 行修正後の静的指摘ゼロも引き継ぎ値で、このサイトでの再測定ではありません。`)),
          p(t("The latest command examples are reproduction templates. The exact route list, command transcript, raw digest, and locations of the two static fixes were not available in the kiku repository.", "最新のコマンド例は再現用のひな形です。正確なルート一覧、実行ログ、SHA-256 の実値、静的修正2件の箇所は kiku リポジトリ内で確認できません。")),
          link(t("Machine-readable case data and provenance", "出典区分付きの事例データ"), "/data/case-sakimyto-com.json")));
    case "invariants": {
      const { totals, areas, source, nonPublic, publicSubpaths } = data.invariants;
      return summary(t("Invariants and counterexamples", "不変条件と反例"),
        t("Live ledger generated from repository invariant documents, with proven, sampled, and refuted properties separated.", "リポジトリの不変条件台帳から生成し、証明・標本テスト・反例を区別します。"), "kiku · Evidence",
        s(t("Current verdicts", "現行の判定"), grid(t("Totals by area", "領域ごとの合計"), ["Area", "Total", "Proved", "Tested", "Counterexample"],
          [...areas.map((a) => [a.area, a.rows, a.proved, a.tested, a.counterexample]), ["All", totals.rows, totals.proved, totals.tested, totals.counterexample]]),
          p(t("Proved combines deductive and exhaustive arguments. Tested means a sample passed. Counterexample means a known property fails.", "証明済みは演繹または全列挙、テスト済みは標本での成立、反例ありは性質が成立しない既知の例を指します。")),
          link(t("Source index", "原典の一覧"), source), link("invariants.json", "/data/invariants.json")),
        s(t("Public API and internal modules", "公開 API と内部モジュール"),
          p(t(`Public subpaths: ${publicSubpaths.join(", ")}. Disabled CLI: ${nonPublic.disabledCli.join(", ")}. Internal modules are not public subpaths even when included in the npm tarball or used by a public API.`, `公開サブパスは ${publicSubpaths.join(", ")}。無効な CLI は ${nonPublic.disabledCli.join(", ")}。npm に同梱されたり公開 API に使われたりしても、内部モジュールは公開サブパスではありません。`)),
          pre(nonPublic.modules.join(", "), "text")),
        ...areas.map((a) => s(a.area, link(t("Full source and evidence", "根拠と反例の原典"), a.source),
          grid(t("Invariant verdicts", "不変条件の判定"), ["ID", "Module", "Invariant", "Verdict", "Surface"],
            a.entries.map((r) => [r.id, r.module, r.invariant, r.verdict, r.surface])))));
    }
    case "report": {
      const { report } = data;
      return summary(t("Site self-audit", "サイトの自己検証"),
        t("The generated English and Japanese routes are checked in Chromium before publishing this report artifact.", "生成した日英ルートを Chromium で検査してから、このレポート成果物を作ります。"), "kiku verify",
        s(t("Two-pass verification", "2段階の検証"), p(t("The first pass checks every indexable route. After these tables are rendered, the final reports and design-system showcases are verified again in both themes. The starter is also probed.", "1段階目は全インデックス対象ルートを検査します。この表を公開形式に整えた後、レポートとデザインシステムの両言語ページを両テーマで再検査します。スターターも検査対象です。")),
          ...(report ? [grid(t("First pass by route", "初回のルート別結果"), ["Route", "Widgets", "Errors", "Warnings", "Partial"],
            report.routes.map((r) => [r.route, r.report?.summary.widgetsDiscovered ?? "—", r.report?.summary.errorCount ?? "—", r.report?.summary.warningCount ?? "—", String(r.report?.partial)]))] : []),
          link(t("Raw verification JSON", "全検査結果の JSON"), "/report/verify.json"), link(t("Standalone audit HTML", "単体で読める HTML 監査"), "/report/audit.html")),
        s(t("Scope", "検査範囲"), p(limits), link(t("Negative control JSON", "失敗する対照の JSON"), "/report/demo.json")));
    }
    case "faq": {
      const faq: [string, string][] = [
        [t("Do I have to replace Tailwind?", "Tailwind を置き換える必要はありますか？"), t("No. Keep Tailwind v4 and scope contract CSS with the Vite plugin. The native backend targets new static sites.", "いいえ。Tailwind v4 を維持し、Vite プラグインで契約 CSS の範囲を限定できます。native バックエンドは新規静的サイト向けです。")],
        [t("Is a clean report an accessibility guarantee?", "指摘ゼロならアクセシビリティは保証されますか？"), limits],
        [t("What does a partial verify report mean?", "verify の partial は何を意味しますか？"), t("The run could not finish all recognized checks. Inspect partialReasons and rerun with a suitable budget. Confirmed errors still exit with code 1.", "認識した検査を完了できなかった状態です。partialReasons を確認し、適切な予算で再実行してください。確定エラーがあれば終了コードは1です。")],
        [t("What did the benchmark detect?", "ベンチマークで何を検出しましたか？"), t(`It found ${benchmarks.detection.found}/${benchmarks.detection.total} seeded defects with ${benchmarks.detection.falsePositives} false positives on the healthy control. This is a bounded benchmark, not a population-wide claim.`, `既知の欠陥 ${benchmarks.detection.total} 件中 ${benchmarks.detection.found} 件を検出し、正常対照の誤検出は ${benchmarks.detection.falsePositives} 件でした。限定された試験の結果です。`)],
        [t("Where can I get kiku?", "kiku はどこから入手できますか？"), install],
      ];
      return { ...summary("FAQ", t("Answers about adopting kiku, verification scope, installation, and the benchmark evidence.", "導入、検証範囲、入手方法、ベンチマークの根拠について回答します。"), "kiku",
        ...faq.map(([question, answer]) => s(question, p(answer))), s(t("Evidence", "根拠"), link(t("Benchmarks and reproduction commands", "ベンチマークと再現コマンド"), "/data/benchmarks.json"),
          link(t("Pilot evidence", "パイロットの実測"), routePath("case", lang)))), faq };
    }
  }
}
const show = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);
export function renderBody(value: Content): string {
  return `<header class="stack"><p class="eyebrow">${esc(value.eyebrow)}</p><h1>${esc(value.title)}</h1><p class="lede">${esc(value.description)}</p>${value.lead?.html ?? ""}</header>` +
    value.sections.map(({ title, blocks }) => `<section class="stack"><h2>${esc(title)}</h2>${blocks.map((b) => b.html).join("\n")}</section>`).join("\n");
}
export function renderMarkdown(value: Content, path: string): string {
  return [`# ${value.title}`, `Source: ${ORIGIN}${path}`, value.description, value.lead?.md,
    ...value.sections.flatMap(({ title, blocks }) => [`## ${title}`, ...blocks.map((b) => b.md)])].filter(Boolean).join("\n\n") + "\n";
}
